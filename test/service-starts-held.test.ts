// C12, the starts that a gate holds (the Mac profiles design, 5.6), and C11's 503 of starts_held: while the last config
// has starts_held, each start that the start hold holds is held, except the operator's start and send. The unit part on
// the fake world of test/fake-unit-world.ts, and the real service on it with its link, the MCP path, the blanket Chrome
// and the repo profiles (fake shims, no real Chrome or Xvfb).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { ControlDoor } from "../src/service/control.ts";
import { FAKE_FEATURES, FakeService } from "../src/service/fake.ts";
import { Stage1a, startService, type ServiceOptions } from "../src/service/service.ts";
import { heldAnswer, STARTS_HELD_FEATURE, type StartsHeld } from "../src/service/starts-held.ts";
import { Owner, type UnitState } from "../src/service/unit/owner.ts";
import { STATE_TEXTS, UnitPart } from "../src/service/unit/part.ts";
import { writeJsonDurable } from "../src/service/unit/record.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_PROGRAMS_TEXT, CAP_RETRY_AFTER_S } from "../src/service/profiles/registry.ts";
import { FETCH_FEATURE } from "../src/service/fetch/page-fetch.ts";
import { RemoteMcp } from "../src/service/mcp/remote.ts";
import type { McpHandler } from "../src/service/mcp/port.ts";
import { NOT_READY } from "../src/relay/model.ts";
import { FakeReceiver, raw, until } from "./fake-bridge.ts";
import { DAEMON_HELLO, daemonClient, sleep, type DaemonClient } from "./fake-daemon.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const V = control.startsHeld;
const TOKEN_BY = { kind: "token", user: "ann", via: "cli" };
const OPERATOR_BY = { kind: "operator", user: "ann", via: "web" };
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const BY_CONFIG = { kind: "daemon", user: "ann", via: "config" };
const CONFIG = { t: "req", id: "cfg", op: "config", by: BY_CONFIG, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const QUIET: StartsHeld = { gate: "quiet", until_ms: Date.now() + 30 * 60_000 };
const BATTERY: StartsHeld = { gate: "battery", until_ms: null };
const QUIET_TEXT = heldAnswer(QUIET, 0).text, BATTERY_TEXT = heldAnswer(BATTERY, 0).text;
const keysOf = (req: Record<string, unknown>) => { const { t, id, op, by, ...keys } = req; return keys; };

// ------------------------------------------------------------------ the unit part on the fake world

type Rig = { w: World; part: UnitPart; tools: FakeTools; logs: string[]; c: DaemonClient; close: () => Promise<void> };
async function rig(o: { before?: (w: World, tools: FakeTools) => void; early?: Record<string, unknown>; owner?: Owner } = {}): Promise<Rig> {
  const w = new World();
  const tools = new FakeTools();
  o.before?.(w, tools);
  const logs: string[] = [];
  let handler!: Stage1a;
  const part = new UnitPart({
    paths: w.paths, procs: w.procs, tools, log: (l) => logs.push(l),
    owner: o.owner ?? new Owner(async () => ACTIVE, (l) => logs.push(l)),
    endpoint: () => ({ form: "pidfd" }), sessionsComplete: () => handler.sessionsComplete,
    unit: { ...w.deps(tools, { displays: { first: 173, last: 175 } }) },
    clock: () => w.now, wall: () => Date.now(),
    superviseMs: 10, watchMs: 5, watchLimitMs: 100 * 3_600_000, firstCheckMs: 100 * 3_600_000,
    use: { now: () => [], quietFor: () => Infinity }, usePollMs: 2,
  });
  handler = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part] });
  const dir = tempDir("starts-held-part-");
  const door = await ControlDoor.open({ path: join(dir, "control.sock"), admit: async () => ({ ok: true }), handler, log: (l) => logs.push(l) });
  if (o.early) await handler.handle({ ...CONFIG, ...o.early } as any);
  await part.begin();
  const c = await daemonClient(door.path);
  await c.next();
  c.send(DAEMON_HELLO);
  return { w, part, tools, logs, c, close: async () => { c.end(); await part.stop(); await door.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); } };
}
let n = 0;
const req = (c: DaemonClient, op: string, by: object, fields: object = {}) => { const id = `q${++n}`; c.send({ t: "req", id, op, by, ...fields }); return c.answer(id, 10_000); };
const status = async (c: DaemonClient) => (await req(c, "status", DAEMON)).data;
const config = async (r: Rig, fields: object = {}) => { r.c.send({ ...CONFIG, id: `cfg${++n}`, ...fields }); await r.c.answer(`cfg${n}`); };
const stoppedEvents = (c: DaemonClient) => c.lines.filter((l) => l.t === "ev" && l.ev === "stopped");

test("the vectors' configs through the unit part and the fake: status's starts_held is each line's hold, and a line of another form logs one line with no value", async () => {
  const r = await rig();
  try {
    for (const v of V.configs) {
      const before = r.logs.length;
      await config(r, keysOf(v.req));
      const s = await status(r.c);
      assert.deepEqual(s.starts_held, v.held, v.note);
      const lines = r.logs.slice(before).filter((l) => l.includes("starts_held"));
      if (v.bad) {
        assert.equal(lines.filter((l) => l.includes("is neither null nor")).length, 1, `${v.note}: ${lines.join(" | ")}`);
        for (const l of lines) assert.ok(!l.includes(JSON.stringify(v.req.starts_held)) && !l.includes("sleep") && !l.includes("-1"), `${v.note}: no value: ${l}`);
      }
    }
  } finally { await r.close(); }
  const fake = new FakeService({});
  for (const v of V.configs) {
    assert.deepEqual(await fake.handle(v.req), { data: {} }, v.note);
    assert.deepEqual(((await fake.handle({ t: "req", id: "st", op: "status", by: DAEMON } as any)) as any).data.starts_held, v.held, `the fake: ${v.note}`);
  }
});

test("the hello lists starts_held: the unit part (Linux and the Mac) and the fake; --hello lists it not", async () => {
  const r = await rig();
  try { assert.ok(r.part.features().includes(STARTS_HELD_FEATURE), r.part.features().join()); } finally { await r.close(); }
  assert.ok((FAKE_FEATURES as readonly string[]).includes(STARTS_HELD_FEATURE));
  assert.ok(((new FakeService({}) as any).hello.features as string[]).includes(STARTS_HELD_FEATURE));
  const { serviceFeatures } = await import("../src/service/main.ts");
  for (const p of ["linux", "darwin"] as const) assert.ok(!serviceFeatures(p, true).includes(STARTS_HELD_FEATURE), `--hello on ${p}`);
});

test("the ops while a gate holds: a token start gets the gate's text and starts nothing; the operator's start starts Chrome; the hold stops no running Chrome; the state is off with the key starts_held; no stopped event", async () => {
  const r = await rig();
  try {
    for (const s of V.starts) {
      await config(r, { starts_held: s.held });
      const a = await req(r.c, "start", s.req.by);
      assert.deepEqual([a.ok, a.error], [s.res.ok, s.res.error], s.note);
      if (s.res.ok) await req(r.c, "stop", OPERATOR_BY);
    }
    await config(r, { starts_held: QUIET });
    assert.deepEqual(await req(r.c, "start", TOKEN_BY), { t: "res", id: `q${n}`, ok: false, error: QUIET_TEXT });
    assert.deepEqual(r.w.named("chromium"), [], "the token start started nothing");
    let s = await status(r.c);
    assert.deepEqual([s.state, s.agent_text, s.starts_held, s.hold_off_until], ["off", STATE_TEXTS.off.agent_text, QUIET, null]);
    assert.equal(r.part.startsAtUse(), true, "a use now would start Chrome");
    assert.equal((await req(r.c, "start", OPERATOR_BY)).ok, true, "the operator's start");
    const pid = r.w.named("chromium")[0]?.pid;
    assert.ok(pid, "Chrome runs");
    assert.equal(r.part.startsAtUse(), false, "a use now finds Chrome running");
    await config(r, { starts_held: BATTERY });
    await sleep(40);
    assert.deepEqual([r.w.alive(pid), r.part.unit.running()], [true, true], "the hold stops no running Chrome");
    assert.deepEqual(await req(r.c, "start", TOKEN_BY), { t: "res", id: `q${n}`, ok: false, error: BATTERY_TEXT }, "also while Chrome runs");
    s = await status(r.c);
    assert.deepEqual([s.state, s.starts_held], ["ready", BATTERY]);
    await req(r.c, "stop", OPERATOR_BY);
    const told = stoppedEvents(r.c).length;
    await config(r, { starts_held: QUIET });
    await sleep(40);
    assert.equal(stoppedEvents(r.c).length, told, "a hold sends no stopped event");
    await config(r, {});
    assert.equal((await status(r.c)).starts_held, null, "a config with no key holds nothing");
    assert.deepEqual(await req(r.c, "start", TOKEN_BY), { t: "res", id: `q${n}`, ok: true, data: {} }, "no hold: a token start works");
    // With both holds the start hold's text comes first.
    await req(r.c, "stop", OPERATOR_BY);
    await config(r, { control: false, starts_held: QUIET });
    assert.equal((await req(r.c, "start", TOKEN_BY)).error, "The agent browser is off: the operator turned agent control off.");
  } finally { await r.close(); }
});

test("a wanted Chrome while a gate holds: the record's wish starts nothing at a config with starts_held, also when that config came before the part's begin; the state is off; a config with null starts it", async () => {
  const wanted = (w: World) => { writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: 99999, chrome_pid: 99998, chrome: { kind: "chromium", version: "" }, chrome_bin: "/usr/bin/chromium" }); };
  for (const early of [false, true]) {
    const r = await rig({ before: wanted, ...(early ? { early: { starts_held: QUIET } } : {}) });
    try {
      if (!early) await config(r, { starts_held: QUIET });
      await sleep(40);
      assert.equal(r.w.named("chromium").length, 0, `no start while the gate holds (early ${early})`);
      assert.equal((await status(r.c)).state, "off", `the state while the gate keeps Chrome off (early ${early})`);
      assert.ok(r.logs.some((l) => l.startsWith("unit: the unit record wants the agent browser; starts_held keeps it off")), r.logs.join("\n"));
      await config(r, { starts_held: null });
      await r.c.next((l) => l.t === "ev" && l.ev === "ready", 10_000);
      assert.equal(r.w.named("chromium").length, 1, `the start from the hold's end (early ${early})`);
    } finally { await r.close(); }
  }
});

test("the supervisor while a gate holds: a Chrome that crashes is not started again, the state is off, and a config with no key lets the supervisor start it", async () => {
  const r = await rig();
  try {
    await config(r);
    await req(r.c, "start", OPERATOR_BY);
    const first = r.w.named("chromium")[0].pid;
    await config(r, { starts_held: BATTERY });
    r.w.end(first);
    await sleep(2500);
    assert.deepEqual(r.w.named("chromium"), [], "no restart while the gate holds");
    const s = await status(r.c);
    assert.deepEqual([s.state, s.starts_held], ["off", BATTERY]);
    assert.ok(r.w.logs.includes(`unit: Chromium (pid ${first}) is gone; it starts again when a config ends starts_held`), r.w.logs.join("\n"));
    assert.equal(r.part.startsAtUse(), true, "a use now would start Chrome: the supervisor's start is held");
    await config(r, {});
    await until(() => r.w.named("chromium").length === 1, "the supervisor's start after the hold", 10_000);
  } finally { await r.close(); }
});

test("a gate holds no triggered job and no send: their wake starts a Chrome that crashed while the gate holds the supervisor's start", async () => {
  for (const send of [false, true]) {
    const r = await rig();
    try {
      await config(r);
      await req(r.c, "start", OPERATOR_BY);
      const first = r.w.named("chromium")[0].pid;
      await config(r, { starts_held: QUIET });
      r.w.end(first);
      await sleep(200);
      assert.deepEqual(r.w.named("chromium"), [], "no restart by the supervisor");
      // The part's clock is the fake world's: a wait for the held supervisor would never end.
      const woke = await Promise.race([r.part.wake(() => r.part.unit.running(), send ? { send: true } : {}), sleep(10_000).then(() => "no start in 10 s")]);
      assert.equal(woke, null, `no wait for the held supervisor (send ${send})`);
      assert.equal(r.w.named("chromium").length, 1, `the wake's start (send ${send})`);
      assert.notEqual(r.w.named("chromium")[0].pid, first);
    } finally { await r.close(); }
  }
});

/** A use's wake on the fake world's clock never ends by its limit: the race gives the test its own. */
const within = <T>(p: Promise<T>, ms = 10_000) => Promise.race([p, sleep(ms).then(() => "still waiting" as const)]);

test("a use that waits on a running Chrome that crashes while a gate holds the supervisor gets the gate's answer at once, and no Chrome starts", async () => {
  const r = await rig();
  try {
    await config(r);
    await req(r.c, "start", OPERATOR_BY);
    const a = r.w.named("chromium")[0].pid;
    await config(r, { starts_held: QUIET });
    const waits = r.part.wake(() => r.part.unit.running() && r.part.unit.chromePid() !== a, { use: true });
    await sleep(20);
    r.w.end(a);
    assert.deepEqual(await within(waits), heldAnswer(QUIET, Date.now()));
    await sleep(40);
    assert.deepEqual(r.w.named("chromium"), [], "no start inside the hold");
  } finally { await r.close(); }
});

test("a use that passes because a start runs, and then finds Chrome down when that start fails, gets the gate's answer and starts no Chrome of its own", async () => {
  let release!: (yes: boolean) => void, asked = false;
  const answer = new Promise<boolean>((res) => { release = res; });
  const owner = { check: async (what: string) => { if (what === "a Chrome start" && !asked) { asked = true; return answer; } return true; } } as unknown as Owner;
  const r = await rig({ owner });
  try {
    await config(r);
    const op = r.part.startBrowser({ kind: "operator", user: "ann", via: "web" });
    await until(() => asked, "the op start's owner check");
    await config(r, { starts_held: BATTERY });
    assert.equal(r.part.startsAtUse(), false, "a start runs: the service's check lets the use pass");
    const waits = r.part.wake(() => r.part.unit.running(), { use: true });
    await sleep(20);
    release(false);
    assert.ok("error" in (await op), "the op start failed");
    assert.deepEqual(await within(waits), heldAnswer(BATTERY, 0));
    assert.deepEqual(r.w.named("chromium"), [], "no start of the use's own");
  } finally { await r.close(); }
});

test("the update move while a gate holds: no move starts, and from a config with no hold the move comes (the part's mover)", async () => {
  const OLD = "157.0.7000.1-1", NEW = "158.0.7100.1-1";
  const r = await rig({ before: (w, tools) => { tools.versions = [OLD]; for (const v of [OLD, NEW]) w.programs[tools.copy(v).binary] = tools.copy(v).binary; } });
  const google = { chrome_bin: null, idle_stop_minutes: 1440 };
  try {
    await config(r, google);
    assert.equal((await req(r.c, "start", OPERATOR_BY)).ok, true);
    r.part.updater.noteGood(OLD);
    r.tools.versions.push(NEW);
    (r.part.updater as any).ready = NEW;
    r.w.now += 3_600_000;
    await config(r, { ...google, starts_held: BATTERY });
    r.part.mover.tick(true);
    assert.equal(r.part.mover.moving, false, "no move while the gate holds");
    assert.equal(r.part.unit.chromeFacts()!.version, OLD);
    await config(r, google);
    r.part.mover.tick(true);
    assert.equal(r.part.mover.moving, true, "the move from the hold's end");
    await until(() => !r.part.mover.moving, "the move's end", 10_000);
    assert.equal(r.part.unit.chromeFacts()!.version, NEW);
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ the real service, shared and repo mode

const A = "acme.web", B = "other.tool";
const SHIM_PID = 4242;
const startOf = () => { const st = readFileSync("/proc/self/stat", "latin1"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]); };
const me = () => [{ pid: process.pid, start: startOf() }];
const GONE = [{ pid: 999_999, start: 1 }];
const [TOK] = control.testTokens;
const item = (scope: string, repo: string, roots = me(), extra: object = {}) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null, ...extra });
const mcpItem = (scope: string, repo: string) => item(scope, repo, me(), { lifetime_id: "lt-1", mcp_token: TOK.fingerprint });

function shimOn(path: string, features: string[]) {
  const fr = new FakeReceiver();
  const s = connect(path);
  s.on("error", () => {});
  let buf = "";
  const open = new Map<string, Buffer[]>();
  s.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const p = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const key = `${p.ch ?? "main"} ${p.id}`;
      const parts = open.get(key) ?? []; parts.push(Buffer.from(p.b64, "base64")); open.set(key, parts);
      if (parts.length < p.n) continue;
      open.delete(key);
      const q = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (p.ch === "bridge") { fr.output.write(`${JSON.stringify(q)}\n`); continue; }
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "import" ? { cookies_set: 0, errors: [] } : {};
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr };
}

async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: { mcp?: boolean; noShim?: Set<string> } = {}) {
  const w = new World();
  const dir = tempDir("starts-held-svc-");
  mkdirSync(join(dir, "lists"));
  writeFileSync(join(dir, "lists", `${A}.json`), JSON.stringify({ allow: ["a.example"], repo: "acme/web" }));
  writeFileSync(join(dir, "lists", `${B}.json`), JSON.stringify({ allow: ["b.example"], repo: "other/tool" }));
  const tools = new FakeTools();
  const logs: string[] = [];
  const peerOf = { parent: 0 };
  const peerReader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM_PID ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
  const opts: ServiceOptions = {
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true as const, pid: SHIM_PID }) },
    blanket: { chrome: seams, addressCheck: async () => null, peerReader },
    profiles: { repoScopes: true, chrome: seams, peerReader, addressCheck: async () => null },
    ...(o.mcp ? { mcp: { listen: { port: 0 } } } : {}),
  };
  const s = await startService(opts);
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const shims = new Map<string, ReturnType<typeof shimOn>[]>();
  const pids = new Map<string, number>();
  const blanketProfile = join(w.paths.state, "blanket", "profile");
  const watched = () => [["main", w.paths.profile, join(dir, "link.sock")], ...[A, B].map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])];
  const host = setInterval(() => {
    for (const [key, profile, sock] of watched()) {
      if (o.noShim?.has(key)) continue;
      const c = onProfile(profile), had = pids.get(key) ?? 0, list = shims.get(key) ?? [];
      if (c && c.pid !== had) {
        pids.set(key, c.pid);
        if (key !== "main") peerOf.parent = c.pid;
        list.at(-1)?.s.destroy();
        list.push(shimOn(sock, key === "main" ? ["scopes"] : ["scopes", RECEIVER_REPO_SCOPES, FETCH_FEATURE]));
        shims.set(key, list);
      } else if (!c && had !== 0) { pids.set(key, 0); list.at(-1)?.s.destroy(); }
    }
  }, 5);
  const events: Record<string, any>[] = [];
  s.state.attach((ev) => { events.push(ev); });
  t.after(async () => { clearInterval(host); for (const l of shims.values()) for (const x of l) x.s.destroy(); await s.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); });
  const config = async (extra: Record<string, unknown> = {}) => { await s.state.handle({ ...CONFIG, ...extra } as any); await s.profiles?.part.settled(); };
  const sessions = async (items: any[]) => { await s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: items, remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any); };
  const chromes = () => w.named("chromium").length;
  return Object.assign(s, { w, dir, logs, events, onProfile, profileOf, blanketProfile, config, sessions, chromes, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}` });
}
type Svc = Awaited<ReturnType<typeof svc>>;

async function mcpPost(x: Svc, scope: string, body: object, sid?: string | null) {
  const r = await fetch(`http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/${scope}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOK.token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  return { status: r.status, sid: r.headers.get("mcp-session-id"), retryAfter: r.headers.get("retry-after"), text: await r.text() };
}
const MCP_INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
const toolCall = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: name === "PageFetch" ? { url: "http://192.0.2.1/" } : { action: "list" } } });
const retryOf = (h: { headers?: Record<string, unknown> }) => Number(h.headers?.["retry-after"]);
const heldNow = (h: StartsHeld) => heldAnswer(h, Date.now());

/** The gate's 503 at once on each door: an upgrade, an MCP tool call and a PageFetch call, with no Chrome start and no use. */
async function heldOnEachDoor(x: Svc, scope: string, what: string) {
  const init = await mcpPost(x, scope, MCP_INIT);
  assert.equal(init.status, 200, `${what}: ${init.text}`);
  for (const [h, text] of [[QUIET, QUIET_TEXT], [BATTERY, BATTERY_TEXT]] as const) {
    await x.config({ ...(what === "repo" ? { max_profiles: 4 } : {}), starts_held: h });
    const at = Date.now();
    // The service runs in this process, so its upgrade is the MCP's own: it needs a ticket.
    const up = await raw(`${x.url(scope)}?ticket=${x.mcp!.tickets.mint(scope)}`);
    up.ws?.close();
    assert.deepEqual([up.status, up.body], [503, text], `${what}: the upgrade`);
    const want = heldNow(h).retryAfter;
    assert.ok(Math.abs(retryOf(up) - want) <= 2, `${what}: Retry-After ${String(up.headers?.["retry-after"])}, about ${want}`);
    for (const [i, tool] of [[2, "browser_tabs"], [3, "PageFetch"]] as const) {
      const call = await mcpPost(x, scope, toolCall(i, tool), init.sid);
      assert.deepEqual([call.status, call.text], [503, text], `${what}: ${tool}`);
      assert.ok(Math.abs(Number(call.retryAfter) - want) <= 2, `${what}: ${tool}'s Retry-After ${call.retryAfter}`);
    }
    assert.ok(Date.now() - at < 5000, `${what}: at once`);
  }
  assert.deepEqual([x.chromes(), x.w.named("Xvfb").length], [0, 0], `${what}: no Chrome and no Xvfb started`);
  assert.deepEqual((x.state.status() as { uses: object }).uses, {}, `${what}: no use`);
  assert.deepEqual(x.events.filter((e) => e.ev === "stopped"), [], `${what}: no stopped event`);
}

test("shared mode: a held start at a use gets the gate's 503 with Retry-After at once and starts no Chrome (an upgrade, an MCP tool call, PageFetch); no use, no failed start, no hold-off; a config with null ends the hold and the next use starts at once", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: true });
  await x.config();
  await x.sessions([mcpItem("web-1", "acme/web")]);
  await heldOnEachDoor(x, "web-1", "shared");
  const st = x.state.status() as any;
  assert.deepEqual([st.state, st.starts_held, st.last_stop, st.hold_off_until], ["off", BATTERY, null, null]);
  assert.ok(!st.operator_text.includes("The last start at an agent's use failed"), "no failed start");
  await x.config({ starts_held: null });
  const at = Date.now();
  const conn = await CDPConnection.connect(`${x.url("web-1")}?ticket=${x.mcp!.tickets.mint("web-1")}`, 30_000);
  await conn.close();
  assert.ok(Date.now() - at < 20_000, "the next use starts at once");
  assert.equal(x.chromes(), 1);
});

test("repo mode: a held start at a use gets the gate's 503 with Retry-After at once and starts no profile Chrome (an upgrade, an MCP tool call, PageFetch); a config with no key ends the hold and the next use starts at once", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([mcpItem("a1", "acme/web")]);
  await heldOnEachDoor(x, "a1", "repo");
  const st = x.state.status() as any;
  assert.deepEqual(st.starts_held, BATTERY);
  for (const r of st.profiles) assert.deepEqual([r.key, r.state, r.last_stop, r.hold_off_until], [r.key, "stopped", null, null], "a row that the gate keeps off: stopped, with no stop and no hold-off");
  await x.config({ max_profiles: 4 });
  const conn = await CDPConnection.connect(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`, 30_000);
  await conn.close();
  assert.ok(x.onProfile(x.profileOf(A)), "A's Chrome starts at the next use");
});

test("a request whose Chrome runs passes while a gate holds, and no connection closes; a hold that comes while a start at a use waits for its hello lets that start finish, and a new start meanwhile gets the 503", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // Shared mode: the running Chrome's connection stays, and a new connection of the same Chrome passes.
  const x = await svc(t);
  await x.config();
  await x.sessions([item("web-1", "acme/web")]);
  const first = await CDPConnection.connect(x.url("web-1"), 30_000);
  let closed = false;
  first.closedPromise.then(() => { closed = true; }, () => { closed = true; });
  await x.config({ starts_held: QUIET });
  const second = await CDPConnection.connect(x.url("web-1"), 30_000);
  await second.send("Target.getTargets", {});
  await first.send("Target.getTargets", {});
  assert.equal(closed, false, "the open connection stays");
  await second.close();
  await first.close();

  // Repo mode: A's start waits for its hello when the hold comes; it finishes, and B's new start gets the 503.
  const noShim = new Set([A]);
  const y = await svc(t, { noShim });
  await y.config({ max_profiles: 4 });
  await y.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const a1 = CDPConnection.connect(y.url("a1"), 60_000);
  await until(() => y.onProfile(y.profileOf(A)), "A's Chrome to start", 20_000);
  await y.config({ max_profiles: 4, starts_held: BATTERY });
  await y.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
  const b = await raw(y.url("b1"));
  b.ws?.close();
  assert.deepEqual([b.status, b.body], [503, BATTERY_TEXT], "B's new start");
  assert.equal(y.onProfile(y.profileOf(B)), undefined, "no Chrome of B");
  await y.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  noShim.delete(A);
  const conn = await a1;
  await conn.send("Target.getTargets", {});
  await conn.close();
  assert.equal(y.events.filter((e) => e.ev === "stopped").length, 0, "no stopped event");
});

test("the operator's start and a send start Chrome while a gate holds, in shared mode and in repo mode; a use of the blanket scope is held", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ starts_held: QUIET });
  await x.sessions([item("web-1", "acme/web"), item("bl-1", "other/tool", GONE, { blanket: true })]);
  const bl = await raw(x.url("bl-1"));
  bl.ws?.close();
  assert.equal(bl.status, 403, "a use of another session's process is refused before the hold");
  await x.sessions([item("web-1", "acme/web", GONE), item("bl-1", "other/tool", me(), { blanket: true })]);
  assert.equal(x.blanket!.part.holder(), "bl-1");
  const held = await raw(x.url("bl-1"));
  held.ws?.close();
  assert.deepEqual([held.status, held.body], [503, QUIET_TEXT], "the blanket scope's use");
  assert.equal(x.w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${x.blanketProfile}`)), undefined, "no blanket Chrome");
  assert.deepEqual(await x.state.handle({ t: "req", id: "st", op: "start", by: OPERATOR_BY } as any), { data: {} });
  assert.ok(x.onProfile(x.w.paths.profile), "the operator's start");
  await x.state.handle({ t: "req", id: "sp", op: "stop", by: OPERATOR_BY } as any);
  assert.equal(x.chromes(), 0);
  const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
  const sent = await x.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any) as any;
  assert.ok(sent.data, JSON.stringify(sent));
  assert.ok(x.onProfile(x.w.paths.profile), "the send started the main Chrome");

  const y = await svc(t);
  await y.config({ max_profiles: 4, starts_held: BATTERY });
  await y.sessions([item("a1", "acme/web")]);
  const r = await y.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload, profiles: [A] } as any) as any;
  assert.ok(r.data?.profiles?.[0]?.ok, JSON.stringify(r));
  const a1 = await raw(y.url("a1"));
  a1.ws?.close();
  assert.equal(a1.status, 503, "a use of a Chrome that the send stopped again");
});

test("repo mode: a tool call whose profile's Chrome runs at the service's check, but whose idle stop waits in its queue, gets the registry's gate: the 503 with Retry-After when the stop ends, and no Chrome starts", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([mcpItem("a1", "acme/web")]);
  const init = await mcpPost(x, "a1", MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const first = await mcpPost(x, "a1", toolCall(2, "browser_tabs"), init.sid);
  assert.equal(first.status, 200, first.text);
  const pid = x.onProfile(x.profileOf(A))!.pid;
  // The stop of A's Chrome waits until the test lets it go, so it waits in the part's queue while the Chrome runs.
  const kit = x.profiles!.kit(A)!, part = x.profiles!.registry.has(A)!;
  let go!: () => void;
  const hold = new Promise<void>((res) => { go = res; });
  const stopNow = kit.chrome.stop.bind(kit.chrome);
  kit.chrome.stop = async (why: string) => { await hold; return stopNow(why); };
  await x.config({ max_profiles: 4, starts_held: QUIET });
  const stopping = part.stopFor("idle");
  assert.deepEqual([kit.chrome.running(), part.ready()], [true, false], "the Chrome runs, and the profile is not ready");
  const call = mcpPost(x, "a1", toolCall(3, "browser_tabs"), init.sid);
  await until(() => part.state() === "starting", "the use's wait in the queue", 20_000);
  go();
  await stopping;
  const got = await call;
  assert.deepEqual([got.status, got.text], [503, QUIET_TEXT]);
  assert.ok(Math.abs(Number(got.retryAfter) - heldNow(QUIET).retryAfter) <= 2, `Retry-After ${got.retryAfter}`);
  await sleep(100);
  assert.ok(!x.w.alive(pid));
  assert.equal(x.onProfile(x.profileOf(A)), undefined, "no Chrome starts inside the hold");
  assert.deepEqual(x.events.filter((e) => e.ev === "stopped").map((e) => e.reason), ["idle"]);
});

test("repo mode: when a gate holds and every profile is in use at the cap, a use gets the gate's 503 with its Retry-After before the cap's; with no hold, the cap's with 60", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 1 });
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const a = await CDPConnection.connect(x.url("a1"), 30_000);
  await a.close();
  // The cap's rule reads A's use; this process is the peer of both sessions, so the test holds A in use.
  (x.profiles!.registry.has(A)! as { inUse: () => boolean }).inUse = () => true;
  await x.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
  await x.config({ max_profiles: 1, starts_held: QUIET });
  const held = await raw(x.url("b1"));
  held.ws?.close();
  assert.deepEqual([held.status, held.body], [503, QUIET_TEXT]);
  assert.ok(Math.abs(retryOf(held) - heldNow(QUIET).retryAfter) <= 2, `Retry-After ${String(held.headers?.["retry-after"])}`);
  await x.config({ max_profiles: 1, starts_held: null });
  const cap = await raw(x.url("b1"));
  cap.ws?.close();
  // The hello lists programs beside repo_profiles, so the cap's refusal names programs (C12, the programs: the cap).
  assert.deepEqual([cap.status, cap.body, retryOf(cap)], [503, CAP_PROGRAMS_TEXT, CAP_RETRY_AFTER_S]);
  assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome of B");
  assert.ok(x.onProfile(x.profileOf(A)), "A's Chrome runs on");
});

test("repo mode: the agent door's upgrade, an MCP tool call and PageFetch wake a profile as an agent's use; the operator's send does not", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([mcpItem("a1", "acme/web")]);
  const reg = x.profiles!.registry;
  const calls: [string, object][] = [];
  const wake = reg.wake.bind(reg) as (key: string, o?: object) => Promise<unknown>;
  (reg as unknown as { wake: (key: string, o?: object) => Promise<unknown> }).wake = (key, o) => { calls.push([key, o ?? {}]); return wake(key, o); };
  const conn = await CDPConnection.connect(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`, 30_000);
  await conn.close();
  assert.deepEqual(calls, [[A, { agent: true }]], "the upgrade");
  const stopA = async () => { await reg.has(A)!.stopFor("idle"); await until(() => !x.onProfile(x.profileOf(A)), "A's stop", 20_000); };
  await stopA();
  const init = await mcpPost(x, "a1", MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const tabs = await mcpPost(x, "a1", toolCall(2, "browser_tabs"), init.sid);
  assert.equal(tabs.status, 200, tabs.text);
  assert.deepEqual(calls.slice(1), [[A, { agent: true }]], "the MCP tool call");
  await stopA();
  // PageFetch: only its wake counts here; the call ends at the abort.
  const ac = new AbortController();
  const fetchCall = fetch(`http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/a1`, { method: "POST", signal: ac.signal,
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOK.token}`, "Mcp-Session-Id": init.sid! }, body: JSON.stringify(toolCall(3, "PageFetch")) }).catch(() => null);
  await until(() => calls.length === 3, "PageFetch's wake", 20_000);
  ac.abort();
  await fetchCall;
  assert.deepEqual(calls[2], [A, { agent: true }], "PageFetch");
  const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
  await x.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload, profiles: [A] } as any);
  assert.deepEqual(calls.at(-1), [A, { use: false }], "the send");
});

test("the blanket scope on the MCP path: a tool call whose blanket Chrome would start gets the gate's 503 with Retry-After, and no blanket Chrome starts", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: true });
  await x.config({ starts_held: QUIET });
  await x.sessions([item("bl-1", "other/tool", me(), { blanket: true, lifetime_id: "lt-1", mcp_token: TOK.fingerprint })]);
  assert.equal(x.blanket!.part.holder(), "bl-1");
  const init = await mcpPost(x, "bl-1", MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const call = await mcpPost(x, "bl-1", toolCall(2, "browser_tabs"), init.sid);
  assert.deepEqual([call.status, call.text], [503, QUIET_TEXT]);
  assert.ok(Math.abs(Number(call.retryAfter) - heldNow(QUIET).retryAfter) <= 2, `Retry-After ${call.retryAfter}`);
  assert.equal(x.w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${x.blanketProfile}`)), undefined, "no blanket Chrome");
});

test("shared mode: a hold that comes while a start at a use waits for its hello lets that start finish, and a use meanwhile waits on that start and passes; a Chrome that ends during such a wait gives the waiting upgrade the gate's 503 with Retry-After", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const noShim = new Set(["main"]);
  const x = await svc(t, { noShim });
  await x.config();
  await x.sessions([item("web-1", "acme/web")]);
  const first = CDPConnection.connect(x.url("web-1"), 60_000);
  await until(() => x.onProfile(x.w.paths.profile), "the start's Chrome", 20_000);
  await x.config({ starts_held: QUIET });
  const second = CDPConnection.connect(x.url("web-1"), 60_000);
  await sleep(100);
  noShim.delete("main");
  for (const c of [await first, await second]) { await c.send("Target.getTargets", {}); await c.close(); }
  assert.equal(x.chromes(), 1, "one Chrome");

  const hold = new Set(["main"]);
  const y = await svc(t, { noShim: hold });
  await y.config();
  await y.sessions([item("web-1", "acme/web")]);
  const waiting = raw(y.url("web-1"));
  const chrome = await until(() => y.onProfile(y.w.paths.profile), "the start's Chrome", 20_000);
  await until(() => y.part!.unit.running() && !y.part!.startHolds && !y.part!.unit.starting, "the start's end: the upgrade waits for the hello", 20_000);
  await y.config({ starts_held: QUIET });
  y.w.end(chrome.pid);
  const got = await waiting;
  got.ws?.close();
  assert.deepEqual([got.status, got.body], [503, QUIET_TEXT]);
  assert.ok(Math.abs(retryOf(got) - heldNow(QUIET).retryAfter) <= 2, `Retry-After ${String(got.headers?.["retry-after"])}`);
  await sleep(100);
  assert.equal(y.chromes(), 0, "no start inside the hold");
});

test("the remote MCP path (RemoteMcp): a tool call whose start the gate holds gets the 503 with the Retry-After of the same answer", async (t) => {
  const answer = heldAnswer(QUIET, Date.now());
  const handler = {
    request: async (_req: unknown, res: { writeHead(n: number): { end(b: string): void } }, _scope: string, browser?: (tool: string) => Promise<boolean>) => {
      if (browser && !(await browser("browser_tabs"))) return;
      res.writeHead(200).end("ran");
    },
    endSessions: () => {},
  } as unknown as McpHandler;
  const remote = new RemoteMcp({ handler, readiness: () => ({ controlOff: false, notReady: NOT_READY.link, sites: null }), use: { refusal: () => null, wake: async () => answer }, log: () => {} });
  remote.setSessions({ t: "req", id: "s", op: "set_sessions", remote: [{ scope: "box1/r1", box: "box1", list: "owner.repo", mcp_token: TOK.fingerprint }] } as never);
  const server = createServer((req, res) => remote.request(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); });
  const got = await new Promise<{ status: number; body: string; retry: string | undefined }>((resolve, reject) => {
    const body = JSON.stringify(toolCall(2, "browser_tabs"));
    httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/mcp/box1/r1", method: "POST", agent: false,
      headers: { Host: "localhost", Authorization: `Bearer ${TOK.token}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d)).on("end", () => resolve({ status: res.statusCode ?? 0, body: text, retry: res.headers["retry-after"] as string | undefined }));
    }).on("error", reject).end(body);
  });
  assert.deepEqual(got, { status: 503, body: answer.text, retry: String(answer.retryAfter) });
});
