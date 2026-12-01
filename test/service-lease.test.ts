// The recording lease: C12, "The recording lease" and the row `set_lease`; C11, the refusals, step 8 and "When a
// connection ends". The relay's checks and closes run against test/vectors/endpoint.json in relay-peer.test.ts and
// relay-scopes.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { leaseCloseReason, leaseRefusal, leaseRefusalText, leaseTime, retryAfter } from "../src/relay/lease.ts";
import { CLOSE } from "../src/relay/model.ts";
import { checkRequest, ERR, OPS, type Req } from "../src/service/control.ts";
import { FakeService, FAKE_FEATURES } from "../src/service/fake.ts";
import { LEASE_ERR, LEASE_MAX_MS, LeasePart, RECORDING_LEASE_FEATURE } from "../src/service/lease.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { McpTransport } from "../src/service/mcp/transport.ts";
import { serviceFeatures } from "../src/service/main.ts";
import { Stage1a, startService } from "../src/service/service.ts";
import type { Clock } from "../src/service/stage1c.ts";
import { tempDir } from "./temp-dirs.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flat = (t: string) => t.replace(/\s+/g, " ");
const C11 = flat(read("docs/contracts/C11.md")), C12 = flat(read("docs/contracts/C12.md"));
const endpointV = JSON.parse(read("test/vectors/endpoint.json"));

const BY = { kind: "daemon", user: "agentwatch", via: "daemon" } as const;
let n = 0;
const req = (op: string, fields: Record<string, unknown> = {}, by: Record<string, string> = BY): Req => ({ t: "req", id: `r${++n}`, op, by: { ...by } as Req["by"], ...fields });
const NOW = 1796064000500;
const session = (scope: string, pid: number) => ({ scope, repo: null, roots: [{ pid, start: 6000 }], cgroup: null, lifetime_id: null, mcp_token: null });
const SESSIONS = req("set_sessions", {
  sessions: [session("md-lead", 3100), session("md-worker", 3200)],
  remote: [{ scope: "box1/web-9", box: "box1", list: "md", mcp_token: "a".repeat(64) }],
  box: { hosts: [], cookie_names: [] },
});

function fakeClock(start: number) {
  let now = start, next = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout: (f, ms) => { timers.set(++next, { at: now + ms, f }); return next; },
    clearTimeout: (h) => { timers.delete(h as number); },
  };
  const to = (t: number, fire = true) => {
    now = t;
    if (fire) for (const [id, x] of [...timers]) if (x.at <= now) { timers.delete(id); x.f(); }
  };
  const fire = () => { for (const [id, x] of [...timers]) { timers.delete(id); x.f(); } };
  return { clock, to, fire, timers };
}

function leased(start = NOW) {
  const c = fakeClock(start);
  const logs: string[] = [], closes: [string, number][] = [];
  let state!: Stage1a;
  const lease = new LeasePart({ live: (scope) => state.liveScope(scope), close: (holder, untilMs) => { closes.push([holder, untilMs]); return 2; }, log: (l) => logs.push(l), clock: c.clock });
  state = new Stage1a({ agentDoor: { url: (x) => x, state: () => ({ form: "pidfd" }) }, parts: [lease] });
  state.handle(SESSIONS);
  const set = (scope: string | null, untilMs?: number) => state.handle(req("set_lease", untilMs === undefined ? { scope } : { scope, until_ms: untilMs }));
  const status = () => (state.handle(req("status")) as { data: Record<string, unknown> }).data.lease;
  return { c, logs, closes, state, lease, set, status };
}

test("set_lease's shape step: a bad scope, a bad until_ms or a missing field is a bad request; a null scope may omit until_ms; only the daemon's kind", () => {
  const has = () => true;
  const check = (fields: Record<string, unknown>, by?: Record<string, string>) => checkRequest(req("set_lease", fields, by), has);
  assert.deepEqual(OPS.set_lease, { fields: ["scope", "until_ms"], kinds: ["daemon"] });
  for (const scope of ["md-lead", "box1/web-9", "A.b_c-1"]) assert.equal(check({ scope, until_ms: NOW }), null, scope);
  for (const scope of ["-x", "a/b/c", "box1/", "", 5, true, ["md-lead"], {}]) assert.equal(check({ scope, until_ms: NOW }), ERR.bad, `scope ${JSON.stringify(scope)}`);
  for (const until of [-1, 1.5, "1796064000500", null, 2 ** 53, Number.NaN, Infinity]) assert.equal(check({ scope: "md-lead", until_ms: until }), ERR.bad, `until_ms ${String(until)}`);
  assert.equal(check({ scope: "md-lead", until_ms: 0 }), null, "0 is a non-negative integer");
  assert.equal(check({ scope: "md-lead", until_ms: 2 ** 53 - 1 }), null, "2^53 - 1");
  assert.equal(check({ until_ms: NOW }), ERR.bad, "no scope");
  assert.equal(check({ scope: "md-lead" }), ERR.bad, "a scope with no until_ms");
  assert.equal(check({ scope: null }), null, "null with no until_ms");
  assert.equal(check({ scope: null, until_ms: NOW }), null, "null with an until_ms");
  assert.equal(check({ scope: null, until_ms: -1 }), ERR.bad, "null with a bad until_ms");
  for (const kind of ["operator", "token"]) assert.equal(check({ scope: "md-lead", until_ms: NOW }, { ...BY, kind }), ERR.bad, kind);
});

test("set_lease's errors: no such session, lease ends in the past, lease longer than 30 minutes; each leaves the last lease", () => {
  const t = leased();
  assert.deepEqual(t.set("md-lead", NOW + 600_000), { data: {} });
  const held = { scope: "md-lead", until_ms: NOW + 600_000 };
  assert.deepEqual(t.status(), held);
  assert.deepEqual(t.closes, [["md-lead", NOW + 600_000]]);
  const errors: [string, number, string][] = [
    ["md-gone", NOW + 60_000, ERR.noSession], ["box1/web-8", NOW + 60_000, ERR.noSession],
    ["md-worker", NOW, LEASE_ERR.past], ["md-worker", NOW - 1, LEASE_ERR.past],
    ["md-worker", NOW + LEASE_MAX_MS + 1, LEASE_ERR.long],
    ["md-gone", NOW, ERR.noSession], ["md-gone", NOW + LEASE_MAX_MS + 1, ERR.noSession],
  ];
  for (const [scope, until, error] of errors) {
    assert.deepEqual(t.set(scope, until), { error }, `${scope} ${until - NOW}`);
    assert.deepEqual(t.status(), held, `${scope}: the last lease stays`);
  }
  assert.deepEqual([ERR.noSession, LEASE_ERR.past, LEASE_ERR.long], ["no such session", "lease ends in the past", "lease longer than 30 minutes"]);
  assert.equal(t.closes.length, 1, "an error closes nothing");
  t.state.handle(req("session_ended", { scope: "md-worker" }));
  assert.deepEqual(t.set("md-worker", NOW + 60_000), { error: ERR.noSession });
  assert.deepEqual(t.set("md-lead", NOW + LEASE_MAX_MS), { data: {} });
  assert.equal(LEASE_MAX_MS, 1_805_000);
  assert.deepEqual(t.set("box1/web-9", NOW + 60_000), { data: {} });
  assert.deepEqual(t.status(), { scope: "box1/web-9", until_ms: NOW + 60_000 }, "each set_lease replaces the last one");
  assert.ok(t.logs.some((l) => l.includes("box1/web-9") && l.includes(String(NOW + 60_000)) && l.includes("closed 2 connection(s)")), "the start's log line");
});

test("the lease ends at until_ms by its own timer with no request, and from until_ms it holds no more, also before the timer", () => {
  const t = leased();
  t.set("md-lead", NOW + 60_000);
  t.c.to(NOW + 59_999);
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 });
  assert.notEqual(leaseRefusal(t.lease, "md-worker"), null);
  t.c.to(NOW + 60_000, false);
  assert.equal(t.status(), null, "before the timer");
  assert.equal(leaseRefusal(t.lease, "md-worker"), null);
  t.c.to(NOW + 60_000);
  assert.equal(t.c.timers.size, 0);
  assert.equal(t.status(), null);
  assert.ok(t.logs.at(-1)!.includes("md-lead") && t.logs.at(-1)!.endsWith("ended (time); it closed 0 connection(s) of other scopes"), String(t.logs.at(-1)));
  // A replaced lease's timer does not end the new one.
  t.set("md-lead", NOW + 120_000);
  t.set("md-worker", NOW + 300_000);
  t.c.to(NOW + 200_000);
  assert.deepEqual(t.status(), { scope: "md-worker", until_ms: NOW + 300_000 });
  assert.equal(t.c.timers.size, 1);
});

test("a timer that fires while the wall clock is before until_ms arms again for the rest of the time", () => {
  const t = leased();
  t.set("md-lead", NOW + 60_000);
  t.c.to(NOW - 30_000, false);
  t.c.fire();
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 });
  assert.equal(t.c.timers.size, 1);
  assert.equal(t.logs.filter((l) => l.includes("ended (")).length, 0);
  t.c.to(NOW + 59_999);
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 });
  t.c.to(NOW + 60_000);
  assert.equal(t.status(), null);
  assert.equal(t.logs.filter((l) => l.includes("ended (")).length, 1);
});

test("after a backward jump of the wall clock of more than 2^31 - 1 ms, the timer arms for at most 2^31 - 1 ms, not for 1 ms again and again", () => {
  const t = leased();
  t.set("md-lead", NOW + 60_000);
  const back = NOW - 30 * 24 * 3_600_000;
  t.c.to(back, false);
  t.c.fire();
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 });
  const [timer] = [...t.c.timers.values()];
  assert.equal(timer.at - back, 2_147_483_647);
  t.c.to(back + 2_147_483_647);
  assert.equal(t.c.timers.size, 1, "it arms again for the rest");
  assert.equal([...t.c.timers.values()][0].at, NOW + 60_000);
  t.c.to(NOW + 60_000);
  assert.equal(t.status(), null);
  assert.equal(t.logs.filter((l) => l.includes("ended (time)")).length, 1);
});

test("the lease ends at set_lease null, at the holder's session_ended, and at a set_sessions without the holder; a set_sessions that names it keeps it", () => {
  const t = leased();
  const ends = () => t.logs.filter((l) => l.includes("ended ("));
  t.set("md-lead", NOW + 60_000);
  assert.deepEqual(t.set(null), { data: {} });
  assert.equal(t.status(), null);
  assert.equal(t.c.timers.size, 0, "its timer stops");
  assert.deepEqual(t.set(null, NOW), { data: {} }, "null with no lease");
  t.set("md-lead", NOW + 60_000);
  t.state.handle(req("session_ended", { scope: "md-worker" }));
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 }, "another scope's end keeps it");
  t.state.handle(req("session_ended", { scope: "md-lead" }));
  assert.equal(t.status(), null);
  t.state.handle(SESSIONS);
  t.set("md-lead", NOW + 60_000);
  t.state.handle(SESSIONS);
  assert.deepEqual(t.status(), { scope: "md-lead", until_ms: NOW + 60_000 }, "a snapshot that names the holder keeps it");
  t.state.handle(req("set_sessions", { ...SESSIONS, id: "s2", sessions: [session("md-worker", 3200)] }));
  assert.equal(t.status(), null);
  t.state.handle(SESSIONS);
  t.set("box1/web-9", NOW + 60_000);
  t.state.handle(req("set_sessions", { ...SESSIONS, id: "s3", remote: [] }));
  assert.equal(t.status(), null, "a remote holder that the snapshot drops");
  assert.deepEqual(ends().map((l) => /ended \((.+)\); it closed 0 connection\(s\) of other scopes$/.exec(l)![1]), ["null", "session_ended", "set_sessions", "set_sessions"]);
  assert.equal(t.closes.length, 4, "an end closes nothing");
});

test("the service: the hello on the control door lists recording_lease (not --hello), status gives lease, and a lease closes the relay's connections of every other scope", async () => {
  const dir = tempDir("ab-lease-");
  const logs: string[] = [];
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null });
  try {
    assert.ok((s.state.hello.features as string[]).includes(RECORDING_LEASE_FEATURE));
    assert.equal(RECORDING_LEASE_FEATURE, "recording_lease");
    for (const p of ["linux", "darwin"] as const) assert.ok(!serviceFeatures(p, false).includes(RECORDING_LEASE_FEATURE), `--hello on ${p}`);
    const status = () => (s.state.handle(req("status")) as { data: Record<string, unknown> }).data;
    assert.equal(status().lease, null);
    s.state.handle(SESSIONS);
    const closed: Record<string, [number, string][]> = { "md-lead": [], "md-worker": [], "box1/web-9": [] };
    for (const scope of Object.keys(closed)) s.agent.relay.model.open(scope, { send: () => {}, close: (code, reason) => { closed[scope].push([code, reason]); } });
    const until = Date.now() + 600_000;
    assert.deepEqual(s.state.handle(req("set_lease", { scope: "md-lead", until_ms: until })), { data: {} });
    assert.deepEqual(status().lease, { scope: "md-lead", until_ms: until });
    const close: [number, string] = [1008, leaseCloseReason(until)];
    assert.deepEqual(closed, { "md-lead": [], "md-worker": [close], "box1/web-9": [close] });
    assert.equal(s.agent.relay.model.connectionCount, 1);
    assert.ok(logs.some((l) => l.includes(`md-lead holds the agent browser until ${until}`) && l.includes("closed 2 connection(s)")), "the start's log line");
    assert.deepEqual(s.state.handle(req("set_lease", { scope: null })), { data: {} });
    assert.equal(status().lease, null);
  } finally { await s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the service: a config that sets control false closes the lease holder's connections too, with the control-off close; the lease stays", async () => {
  const dir = tempDir("lease-off-");
  const logs: string[] = [];
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null });
  try {
    s.state.handle(SESSIONS);
    const closed: Record<string, [number, string][]> = { "md-lead": [], "md-worker": [] };
    for (const scope of Object.keys(closed)) s.agent.relay.model.open(scope, { send: () => {}, close: (code, reason) => { closed[scope].push([code, reason]); } });
    const until = Date.now() + 600_000;
    assert.deepEqual(s.state.handle(req("set_lease", { scope: "md-lead", until_ms: until })), { data: {} });
    assert.deepEqual(closed, { "md-lead": [], "md-worker": [[1008, leaseCloseReason(until)]] });
    const config = (control: boolean) => s.state.handle(req("config", { enabled: true, control, chrome_bin: null, chrome_args: [] }, { ...BY, via: "config" }));
    await config(false);
    assert.deepEqual(closed, { "md-lead": [[...CLOSE.controlOff]], "md-worker": [[1008, leaseCloseReason(until)]] });
    assert.equal(s.agent.relay.model.connectionCount, 0);
    assert.ok(logs.includes("service: control is off: 1 connection(s) of the agent door closed"), logs.join(" | "));
    assert.deepEqual((s.state.handle(req("status")) as { data: Record<string, unknown> }).data.lease, { scope: "md-lead", until_ms: until }, "the lease stays");
  } finally { await s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("an MCP tool call of another scope fails at once with the lease's text, also a call of the service's own tools; the holder's call goes on", { timeout: 90_000 }, async () => {
  const dir = tempDir("ab-lease-mcp-");
  const calls: string[] = [], gates: string[] = [];
  const text = leaseRefusalText(NOW + 600_000);
  const pf = { fetch: async () => { calls.push("fetch"); return "URL: https://x.example/"; } };
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, fetch: () => pf as any, lease: (scope) => (scope === "md-lead" ? null : text) });
  const server = createServer((r: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(r.url ?? "")?.[1] ?? "none";
    void Promise.resolve((t.request as any)(r, res, scope, async () => { gates.push(scope); return true; }, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/`;
  const post = async (scope: string, body: unknown, sid?: string) => {
    const r = await fetch(base + scope, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const raw = await r.text();
    return { status: r.status, sid: r.headers.get("mcp-session-id"), body: raw ? JSON.parse(raw) : null };
  };
  try {
    const open = async (scope: string) => {
      const r = await post(scope, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } });
      assert.equal(r.status, 200, "initialize needs no browser and is no tool call");
      await post(scope, { jsonrpc: "2.0", method: "notifications/initialized" }, r.sid!);
      return r.sid!;
    };
    const other = await open("md-worker"), holder = await open("md-lead");
    let id = 10;
    for (const params of [{ name: "browser_navigate", arguments: { url: "https://a.example/" } }, { name: "browser_snapshot" }, { name: "PageFetch", arguments: { url: "https://a.example/" } }]) {
      const r = await post("md-worker", { jsonrpc: "2.0", id: ++id, method: "tools/call", params }, other);
      assert.deepEqual(r.body, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } }, params.name);
    }
    assert.deepEqual([calls, gates], [[], []], "no part ran and no browser gate");
    assert.equal(t.activity().calls, 0);
    const r = await post("md-lead", { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://a.example/" } } }, holder);
    assert.ok(r.body.result && r.body.result.isError !== true && JSON.stringify(r.body.result).includes("URL: https://x.example/"), JSON.stringify(r.body));
    assert.deepEqual([calls, gates], [["fetch"], ["md-lead"]]);
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the fake: set_lease by its rules and its errors, no lease kept, no key lease and no feature recording_lease", () => {
  const fake = new FakeService({ now: () => new Date(NOW) });
  assert.ok(!(FAKE_FEATURES as readonly string[]).includes(RECORDING_LEASE_FEATURE));
  assert.ok(fake.has("set_lease"), "the fake has every op of the requests' table");
  fake.handle(SESSIONS);
  assert.deepEqual(fake.handle(req("set_lease", { scope: "md-lead", until_ms: NOW + 60_000 })), { data: {} });
  assert.deepEqual(fake.handle(req("set_lease", { scope: "box1/web-9", until_ms: NOW + 60_000 })), { data: {} });
  assert.deepEqual(fake.handle(req("set_lease", { scope: "md-gone", until_ms: NOW + 60_000 })), { error: ERR.noSession });
  assert.deepEqual(fake.handle(req("set_lease", { scope: "md-lead", until_ms: NOW })), { error: LEASE_ERR.past });
  assert.deepEqual(fake.handle(req("set_lease", { scope: "md-lead", until_ms: NOW + LEASE_MAX_MS + 1 })), { error: LEASE_ERR.long });
  assert.deepEqual(fake.handle(req("set_lease", { scope: null })), { data: {} });
  assert.ok(!Object.hasOwn((fake.handle(req("status")) as { data: object }).data, "lease"));
});

test("the lease's texts: the relay's 503, Retry-After and close are C11's and the vectors', and C12 and C11 hold the lease's text", () => {
  const until = 1796065200500;
  assert.equal(leaseTime(until), "2026-11-30T19:00:01Z", "rounded up to the second");
  assert.equal(leaseTime(1796065200000), "2026-11-30T19:00:00Z");
  assert.deepEqual([retryAfter(until, until - 1_200_000), retryAfter(until, until - 1), retryAfter(until, until + 400), retryAfter(until, until + 5_000)], [1201, 1, 1, 1]);
  const answer = endpointV.upgradeAnswers.find((a: any) => a.id === "lease"), close = endpointV.closes.find((c: any) => c.id === "lease");
  assert.deepEqual([answer.status, answer.body.replace("<time>", leaseTime(until))], [503, leaseRefusalText(until)]);
  assert.deepEqual([close.code, close.reason.replace("<time>", leaseTime(until))], [1008, leaseCloseReason(until)]);
  assert.ok(Buffer.byteLength(leaseCloseReason(until)) <= 123, "a WebSocket close reason");
  for (const t of [
    "- While another scope holds the recording lease (C12, `set_lease`): 503 `The agent browser is held by another session's recording until <time>. Connect again after that time.` `<time>` is the lease's `until_ms` in UTC, `YYYY-MM-DDTHH:MM:SSZ` (rounded up to the second). The answer has the header `Retry-After` with the whole seconds until that time (at least 1).",
    "8. While another scope holds the recording lease: the lease's 503. The holder's scope passes. A lease whose `until_ms` has passed holds no more, also before its timer has run. 9. A request that passes steps 1 to 8 and is no WebSocket upgrade",
    "- A recording lease (C12, `set_lease`): at the lease's start the relay closes each connection of every other scope with 1008, `The agent browser is held by another session's recording until <time>` (the same `<time>`). It is a close like the close of the no-list: the relay detaches the connection's targets as at any close, and the scope's tabs stay.",
  ]) assert.ok(C11.includes(flat(t)), `C11: ${t.slice(0, 80)}`);
  for (const t of [
    "`recording_lease` (the op `set_lease` and the key `lease` of `status`: the recording lease, below),",
    "`mcp_token`, `remote_scopes`, `blanket_scope`, `blanket_setup`, `context_roots`, `recording_lease`, `start_needs_sites`, `start_hold` and `scope_uses` come only in the hello on the control door",
    "- `scope` of `set_lease` is `null` or matches C11's scope pattern or C11's remote scope pattern.",
    "- `until_ms` is a non-negative integer of at most 2^53 - 1: a time in milliseconds since 1970-01-01T00:00:00Z, read on the clock of the box (the daemon and the service run on one box). With `\"scope\": null` it may be omitted.",
    "| `set_lease` | `scope` (the holder's scope, or `null`), `until_ms` | Sets or ends the recording lease (the recording lease, below). With a scope, the lease holds until `until_ms`; each `set_lease` replaces the last one. With `null`, the lease ends at once. Errors: `no such session` for a scope that the service does not have (no session and no `remote` item of the last `set_sessions` has it, or it ended); `lease ends in the past` when `until_ms` is not later than the service's clock; `lease longer than 30 minutes` when `until_ms` is more than 30 minutes and 5 seconds after the service's clock. An error leaves the last lease as it was. Only to a service whose hello lists `recording_lease`. `data`: `{}`. |",
    "- `status` gets the key `lease` (with the feature `recording_lease` only): `null`, or `{\"scope\",\"until_ms\"}` while a lease holds",
    "**The recording lease.** agentwatch gives one session at a time a recording lease of at most 30 minutes: while it holds, only that session's programs drive the agent browser. agentwatch keeps the lease, the order of the sessions that wait and its own commands' wait. The service only enforces the lease for CDP:",
    "- While a lease holds, the relay closes each open connection of every other scope (local or remote, in the agent profile's relay and in the blanket profile's relay), and refuses each new one (C11, the recording lease), also while Chrome does not run: a request that the lease refuses starts no Chrome (C11, the start at a use). The MCP path's connections and the remote MCP path's connections are relay connections, so they close too, and an MCP tool call of another scope fails at once with the lease's text. The holder's connections stay open.",
    "- The lease ends at `until_ms` by the service's own timer, with no request; at a `set_lease` with `null`; at the holder's `session_ended`; and at a `set_sessions` that no longer names the holder's scope. From its end each scope connects again under the usual checks.",
    "- A lease changes no list, closes no tab and stops no Chrome. A scope whose connection closed keeps its tabs.",
    "- The service keeps the lease in memory only. After a restart it has no lease: while a lease holds, the daemon sends `set_lease` again right after its first `set_sessions`, never before (the service refuses a scope that is not in the last `set_sessions`). A later `set_sessions` that names the holder keeps the lease.",
    "- The lease never touches the operator: the operator's own live view (the operator's tabs), the operator's sign-in send and the Browser page's controls work as before while a lease holds.",
    "- The service writes a log line at each start and end of a lease, with the holder's scope, `until_ms`, the end's cause (time, `null`, `session_ended`, `set_sessions`) and the count of connections that it closed.",
  ]) assert.ok(C12.includes(flat(t)), `C12: ${t.slice(0, 80)}`);
});
