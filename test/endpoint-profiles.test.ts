// The relay's repo profiles (C11, the repo profiles; the per-repo profiles plan, task 3): a model for each profile, on
// that profile's own link; each scope reaches its profile's model and no other; the repo shape of a profile's line gives
// each of its local scopes "*" (the public host class minus `exclude`), with layer 1's repo text and no allow prompt; each
// profile model has its own input lock and its own traffic; a crash of one profile's link ends only its connections; the
// gate admits a scope only by its own profile's line; the MCP's use per profile.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { parseScopes, PUBLIC as STAR } from "../src/relay/scopes.ts";
import { BLANKET_TEXT, REPO_TEXT, TEXT } from "../src/relay/policy.ts";
import { PROFILE_NOT_READY } from "../src/relay/endpoint.ts";
import { CLOSE, NOT_READY } from "../src/relay/model.ts";
import { PeerGate, sessionRefusal } from "../src/relay/peer.ts";
import { CDPConnection } from "../src/cdp.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { McpTransport } from "../src/service/mcp/transport.ts";
import { FakeReceiver, harness, raw, transportOf, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const A = "acme.web", B = "other.tool";
const EXCLUDE = ["mybox", "mybox.example.net"];
/** A repo profile's line (C11, the receiver's part): `lists` {}, `default` null, `operator` "*", each local scope "*". */
const repoLine = (scopes: string[], roots?: Record<string, { pid: number; start: number }[]>) =>
  ({ t: "allowlist", lists: {}, scopes: Object.fromEntries(scopes.map((s) => [s, "*"])), default: null, operator: "*", exclude: EXCLUDE, ...(roots ? { roots } : {}) });
const creates = (f: FakeReceiver) => f.sent("windows.create").length + f.sent("tabs.create").length;
const refusal = (p: Promise<unknown>) => p.then(() => "no refusal", (e: Error) => e.message);

async function rig(extra: object = {}) {
  const fakes: Record<string, FakeReceiver> = { [A]: new FakeReceiver(), [B]: new FakeReceiver() };
  const of: Record<string, string> = { a1: A, a2: A, b1: B };
  const made: string[] = [];
  const checked: string[] = [];
  const addressCheck = async (host: string) => { checked.push(host); return host === "rebind.example.org" ? "rebind.example.org has a private address" : null; };
  const h = await harness({ profiles: { of: (s: string) => of[s] ?? null, transport: (k: string) => transportOf(fakes[k]), made: (k: string) => made.push(k), addressCheck }, ...extra } as any);
  const up = async (key: string, line: object) => {
    fakes[key].line({ t: "link", up: true, version: "0.3.18" });
    fakes[key].line(line);
    await until(() => h.relay.profileModel(key)!.notReady() === null, `the model of ${key} to be ready`);
  };
  const conns: CDPConnection[] = [];
  const connect = async (scope: string) => { const c = await CDPConnection.connect(h.url(scope)); conns.push(c); return c; };
  return { h, fakes, of, made, checked, up, connect, close: async () => { for (const c of conns) await c.close().catch(() => {}); for (const f of Object.values(fakes)) f.input.end(); await h.close(); } };
}

test("the relay's parse: the repo shape (a good exclude among its fields) gives each local scope \"*\" only with the option repo (a receiver with repo_scopes); without it, or in another shape, each \"*\" counts 1 and applies as null", () => {
  const line = repoLine(["a1", "a2"]);
  const set = parseScopes(line, { namedOnly: true, repo: true });
  assert.deepEqual([set.listOf("a1"), set.listOf("a2"), set.listOf("b1")], [STAR, STAR, null]);
  assert.equal(set.refused, 0);
  assert.equal(set.entriesOf("a1"), null, "the parse gives \"*\" no entries: only a profile's model gives it the class");
  // The main model's parse (no option) mirrors a receiver with no repo_scopes: two "*" scopes are no blanket shape.
  const plain = parseScopes(line, { namedOnly: true });
  assert.deepEqual([plain.listOf("a1"), plain.listOf("a2"), plain.refused], [null, null, 2]);
  for (const [why, m] of [
    ["a list", { ...line, lists: { l: ["a.example"] } }], ["a default", { ...line, default: "l" }], ["no operator", { ...line, operator: null }],
    ["a scope with a list name", { ...line, scopes: { a1: "*", a2: "l" } }], ["a bad exclude", { ...line, exclude: ["Bad Name"] }], ["a name that is no local scope", { ...line, scopes: { a1: "*", "box/s": "*" } }],
    ["no exclude", Object.fromEntries(Object.entries(line).filter(([k]) => k !== "exclude"))],
  ] as const) {
    const bad = parseScopes(m, { namedOnly: true, repo: true });
    assert.notEqual(bad.listOf("a1"), STAR, why);
  }
  // A remote scope never gets "*", also in the repo shape.
  assert.equal(parseScopes({ ...line, scopes: { a1: "*", "box/s": "*" } }, { namedOnly: true, remote: true, repo: true }).listOf("box/s"), null);
  // The blanket shape keeps its own rule with the option.
  assert.equal(parseScopes({ lists: {}, scopes: { bl: "*" }, default: null, operator: null }, { namedOnly: true, repo: true }).listOf("bl"), STAR);
});

test("the repo text of layer 1 is C11's (the repo profiles, the access)", () => {
  const c11 = readFileSync(new URL("../docs/contracts/C11.md", import.meta.url), "utf8");
  assert.equal(REPO_TEXT.notPublic("<host>"), "Not allowed: <host> is not a public host name. The agent browser opens public host names only: no IP address, no localhost, no single-label name, no name under .local, .internal, .home.arpa or .localdomain, and no name of this box.");
  assert.ok(c11.includes(REPO_TEXT.notPublic("<host>")));
  assert.ok(c11.includes(PROFILE_NOT_READY.old));
  assert.equal(REPO_TEXT.grantNoOrigin, "Not available in the agent browser: a permission grant with no origin in a repo's browser; give the origin of the site.");
  assert.ok(c11.includes(`\`${REPO_TEXT.grantNoOrigin}\``), "C11 names the refusal of a grant with no origin");
});

test("the endpoint's modelOf gives each scope its profile's model and no other: two profiles' scopes reach only their own Chrome's bridge, a scope of no profile reaches the main model, and a forged name in another profile's line reaches nothing there", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a" }, default: null });
    // A profile's model is made at the first use of its key, before its link is up; its scope's step 4 waits for the link.
    const before = await raw(r.h.url("a1"));
    assert.deepEqual([before.status, before.body], [503, NOT_READY.link]);
    assert.deepEqual(r.made, [A]);
    await r.up(A, repoLine(["a1", "a2"]));
    // B's line names a1 too (a forged name): a1 still reaches only A's model.
    await r.up(B, repoLine(["b1", "a1"]));
    const ma = r.h.relay.profileModel(A)!, mb = r.h.relay.profileModel(B)!;
    assert.ok(ma !== mb && ma !== r.h.relay.model && r.h.relay.profileModel(A) === ma, "one model for each profile");
    assert.deepEqual(r.made, [A, B]);
    const a1 = await r.connect("a1"), b1 = await r.connect("b1"), s1 = await r.connect("s1");
    assert.deepEqual([ma.connectionCount, mb.connectionCount, r.h.relay.model.connectionCount], [1, 1, 1]);
    const main0 = creates(r.h.fake);
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.deepEqual([creates(r.fakes[A]), creates(r.fakes[B]), creates(r.h.fake)], [1, 0, main0], "a1's tab is in A's Chrome only");
    await b1.send("Target.createTarget", { url: "https://shop.example.com/" });
    assert.deepEqual([creates(r.fakes[A]), creates(r.fakes[B]), creates(r.h.fake)], [1, 1, main0], "b1's tab is in B's Chrome only");
    // b1 sees only B's tabs: A's tab is no target of b1.
    const targets = (await b1.send("Target.getTargets")) as { targetInfos: { url: string }[] };
    assert.ok(!targets.targetInfos.some((t) => t.url.includes("news.example.org")), JSON.stringify(targets));
    // s1 keeps the main model and its list.
    assert.match(await refusal(s1.send("Target.createTarget", { url: "https://news.example.org/" })), /news\.example\.org is not on the allowlist/);
  } finally { await r.close(); }
});

test("a scope that moves to another profile: the old profile's line leaves it out, so its connection there closes; its next connection reaches the new profile's model once that line names it", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.up(A, repoLine(["a1", "a2"]));
    await r.up(B, repoLine(["b1"]));
    const old = await raw(r.h.url("a2"));
    assert.ok(old.ws, "a2 connects to A");
    r.of.a2 = B;
    r.fakes[A].line(repoLine(["a1"]));
    assert.deepEqual(await old.closed, [...CLOSE.noList]);
    const early = await raw(r.h.url("a2"));
    assert.deepEqual([early.status, early.body], [503, NOT_READY.noList], "B's line does not name a2 yet");
    r.fakes[B].line(repoLine(["b1", "a2"]));
    await until(() => r.h.relay.profileModel(B)!.named("a2"), "B's line to name a2");
    const a2 = await r.connect("a2");
    await a2.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.deepEqual([creates(r.fakes[A]), creates(r.fakes[B])], [0, 1]);
  } finally { await r.close(); }
});

test("a scope's addresses in a profile's line (C4; C11, the repo profiles): the class check passes each listed address of the scope with no address check, also loopback; another scope of the profile, another IP host and a profile model of the old path keep the repo text", { timeout: 30_000 }, async () => {
  const r = await rig({ addresses: true });
  try {
    await r.up(A, { ...repoLine(["a1", "a2"]), addresses: { a1: ["127.0.0.1", "::1"] } });
    const a1 = await r.connect("a1"), a2 = await r.connect("a2");
    for (const url of ["http://127.0.0.1:3000/", "https://127.0.0.1/", "http://[::1]:8080/x", "http://0x7f.1/"]) await a1.send("Target.createTarget", { url });
    assert.equal(creates(r.fakes[A]), 4, "each listed address opens");
    assert.ok(!r.checked.some((h) => h.includes("127.0.0.1") || h.includes("::1")), `no address check of a listed address: ${r.checked.join(" ")}`);
    for (const [c, url, host] of [[a1, "http://127.0.0.2/", "127.0.0.2"], [a1, "http://localhost/", "localhost"], [a2, "http://127.0.0.1:3000/", "127.0.0.1"], [a2, "http://[::1]/", "[::1]"]] as const) {
      const m = await refusal(c.send("Target.createTarget", { url }));
      assert.ok(m.endsWith(REPO_TEXT.notPublic(host)), `${url}: ${m}`);
    }
    assert.equal(creates(r.fakes[A]), 4, "no refusal reached the profile's Chrome");
    // A public name still goes through the address check.
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.ok(r.checked.includes("news.example.org"));
  } finally { await r.close(); }
  const old = await rig();
  try {
    await old.up(A, { ...repoLine(["a1"]), addresses: { a1: ["127.0.0.1"] } });
    const a1 = await old.connect("a1");
    assert.ok((await refusal(a1.send("Target.createTarget", { url: "http://127.0.0.1/" }))).endsWith(REPO_TEXT.notPublic("127.0.0.1")), "a relay without the option ignores the key");
  } finally { await old.close(); }
});

test("a scope of a profile opens a public host; layer 1 refuses localhost, an IP literal, a name of the box and a name with a private address with the repo text, with no prompt; the blanket texts do not apply", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.up(A, repoLine(["a1"]));
    const a1 = await r.connect("a1");
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.equal(creates(r.fakes[A]), 1);
    for (const [url, host] of [["http://localhost:3000/", "localhost"], ["http://127.0.0.1/", "127.0.0.1"], ["http://10.0.0.2/x", "10.0.0.2"], ["http://[::1]:8080/", "[::1]"],
      ["https://mybox.example.net/", "mybox.example.net"], ["http://mybox/", "mybox"], ["http://printer.local/", "printer.local"], ["https://rebind.example.org/", "rebind.example.org"]]) {
      const m = await refusal(a1.send("Target.createTarget", { url }));
      assert.ok(m.endsWith(REPO_TEXT.notPublic(host)), `${url}: ${m}`);
    }
    // Another call that loads a URL, on any frame (outsideClass), also gets the repo text.
    const tab = (await a1.send("Target.getTargets")) as { targetInfos: { targetId: string }[] };
    assert.ok(tab.targetInfos.length >= 1);
    assert.equal(creates(r.fakes[A]), 1, "no refusal reached the profile's Chrome");
    assert.equal(r.fakes[A].daemonRequests.filter((x) => x.op === "daemon.blocked").length, 0, "no prompt");
    assert.ok(r.checked.includes("news.example.org") && r.checked.includes("rebind.example.org"), r.checked.join(" "));
    // A grant with an origin of the class passes (the blanket's refusal of every grant is not here).
    await a1.send("Browser.grantPermissions", { permissions: ["geolocation"], origin: "https://news.example.org" });
    assert.ok(r.fakes[A].sent("contentSettings.set").length >= 1);
    assert.ok((await refusal(a1.send("Browser.grantPermissions", { permissions: ["geolocation"], origin: "http://localhost" }))).endsWith(TEXT.notAllowed("localhost")));
    // A grant with no origin names no host of the class: C11's refusal, and nothing is set.
    const sets = r.fakes[A].sent("contentSettings.set").length;
    assert.ok((await refusal(a1.send("Browser.grantPermissions", { permissions: ["geolocation"] }))).endsWith(REPO_TEXT.grantNoOrigin));
    assert.equal(r.fakes[A].sent("contentSettings.set").length, sets);
    // The stored sign-ins are not refused with the blanket text: the model has no sign-in act here.
    const m = await refusal(a1.send("AgentBrowser.signIns", {}));
    assert.ok(!m.endsWith(BLANKET_TEXT.signIns) && m.endsWith(TEXT.generic("AgentBrowser.signIns")), m);
  } finally { await r.close(); }
});

test("each profile's model has its own input lock (its own display, pointer and clipboard), never the main model's", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    const ma = r.h.relay.profileModel(A)!, mb = r.h.relay.profileModel(B)!;
    assert.ok(ma.stageLock !== null && mb.stageLock !== null && r.h.relay.model.stageLock !== null);
    assert.ok(ma.stageLock !== r.h.relay.model.stageLock && mb.stageLock !== r.h.relay.model.stageLock && ma.stageLock !== mb.stageLock);
  } finally { await r.close(); }
});

test("each profile's traffic is its own: its agent's open connection and its messages count in profileTraffic of its key only, never in traffic() or another profile's; profileUseAt gives the time of the last such message on the box's clock", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a" }, default: null });
    await r.up(A, repoLine(["a1"]));
    await r.up(B, repoLine(["b1"]));
    assert.deepEqual(r.h.relay.profileTraffic(A), { agents: 0, busy: 0, quietFor: Infinity });
    assert.equal(r.h.relay.profileUseAt(A), null, "no message yet");
    const a1 = await r.connect("a1");
    assert.deepEqual([r.h.relay.profileTraffic(A).agents, r.h.relay.profileTraffic(B).agents, r.h.relay.traffic().agents], [1, 0, 0]);
    r.fakes[A].op = ({ op }) => (op === "windows.create" || op === "tabs.create" ? new Promise(() => {}) : undefined);
    const before = Date.now();
    void a1.send("Target.createTarget", { url: "https://news.example.org/" }).catch(() => {});
    await until(() => r.h.relay.profileTraffic(A).busy === 1, "a1's message that runs");
    assert.ok(r.h.relay.profileTraffic(A).quietFor < 5_000);
    // The time of the use that quietFor counts, on the box's clock (C12, a row's last_use).
    const at = r.h.relay.profileUseAt(A);
    assert.ok(at !== null && at >= before && at <= Date.now(), String(at));
    assert.deepEqual([r.h.relay.profileUseAt(B), r.h.relay.profileUseAt("no.such")], [null, null]);
    assert.deepEqual(r.h.relay.traffic(), { agents: 0, busy: 0, quietFor: Infinity });
    assert.deepEqual(r.h.relay.profileTraffic(B), { agents: 0, busy: 0, quietFor: Infinity });
    assert.deepEqual(r.h.relay.profileTraffic("no.such"), { agents: 0, busy: 0, quietFor: Infinity });
    // The scope's own uses count as before (scope_uses).
    assert.equal(r.h.relay.scopeUses().get("a1")?.cdp, 1);
  } finally { await r.close(); }
});

test("a crash of one profile's Chrome (its link goes down) ends only that profile's connections; another profile's connection goes on", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.up(A, repoLine(["a1"]));
    await r.up(B, repoLine(["b1"]));
    const a1 = await raw(r.h.url("a1"));
    const b1 = await r.connect("b1");
    assert.ok(a1.ws);
    r.fakes[A].line({ t: "link", up: false });
    assert.deepEqual(await a1.closed, [...CLOSE.linkDown]);
    await b1.send("Target.createTarget", { url: "https://shop.example.com/" });
    assert.equal(r.h.relay.profileModel(B)!.connectionCount, 1);
    const again = await raw(r.h.url("a1"));
    assert.deepEqual([again.status, again.body], [503, NOT_READY.link], "the next use of a1 waits for its profile's Chrome again");
  } finally { await r.close(); }
});

test("the lease and agent control close the connections of every profile's model too", { timeout: 30_000 }, async () => {
  const r = await rig();
  try {
    await r.up(A, repoLine(["a1"]));
    await r.up(B, repoLine(["b1"]));
    const a1 = await raw(r.h.url("a1")), b1 = await raw(r.h.url("b1"));
    assert.equal(r.h.relay.closeForLease("b1", Date.now() + 60_000), 1, "the lease closes each other scope's connection, in each profile");
    assert.equal((await a1.closed)[0], 1008);
    assert.equal(r.h.relay.closeForControlOff(), 1);
    assert.deepEqual(await b1.closed, [...CLOSE.controlOff]);
  } finally { await r.close(); }
});

test("the gate admits a scope of a profile only by the roots of its own profile's line: another profile's line that names it gives it no root", { timeout: 30_000 }, async () => {
  const uid = process.getuid!();
  const procs: Record<number, { ppid: number; start: number; state: string }> = { 3102: { ppid: 3100, start: 6100, state: "S" }, 3100: { ppid: 1, start: 6000, state: "S" }, 1: { ppid: 0, start: 1, state: "S" } };
  const reader = { form: "stat", peer: () => ({ pid: 3102, uid, pidfd: null, start: 6100 }), proc: (pid: number) => procs[pid] ?? null, cgroup: () => null, poll: () => 0, fdinfoPid: () => 0, close: () => {} } as any;
  const r = await rig({ peerCheck: new PeerGate({ reader, uid }) });
  try {
    await r.h.ready({ t: "allowlist", lists: {}, scopes: {}, default: null, roots: {} });
    // A's line gives a1 the root 3100; B's line names b1 with another root.
    await r.up(A, repoLine(["a1"], { a1: [{ pid: 3100, start: 6000 }] }));
    await r.up(B, repoLine(["b1"], { b1: [{ pid: 4100, start: 7000 }] }));
    const ok = await raw(r.h.url("a1"));
    assert.ok(ok.ws, `a1 is admitted: ${ok.status} ${ok.body}`);
    ok.ws!.close();
    const forged = await raw(r.h.url("b1"));
    assert.deepEqual([forged.status, forged.body], [403, sessionRefusal(3102)], "a process of a1's session that names b1");
    // B's line names a1 with a1's root, and A's line gives it none: a1 gets no root from B.
    r.fakes[B].line(repoLine(["b1", "a1"], { b1: [{ pid: 4100, start: 7000 }], a1: [{ pid: 3100, start: 6000 }] }));
    r.fakes[A].line(repoLine(["a1"], {}));
    await until(() => r.h.relay.profileModel(A)!.named("a1") && r.h.relay.profileModel(B)!.named("a1"), "both lines");
    await new Promise((res) => setTimeout(res, 20));
    const none = await raw(r.h.url("a1"));
    assert.deepEqual([none.status, none.body], [403, sessionRefusal(3102)]);
  } finally { await r.close(); }
});

test("the MCP's use per profile: a tool call counts for its scope's profile at its start (activity({ profile })), never for the main Chrome or another profile; profileUseAt gives the time of the call's start and end on the box's clock", { timeout: 60_000 }, async () => {
  const dir = tempDir("mcp-profiles-");
  const of: Record<string, string> = { a1: A, b1: B };
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, profile: (scope) => of[scope] ?? null, worker: { heapMb: 64, entry: new URL("./fixtures/mcp-answer-worker.ts", import.meta.url) } });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "none";
    void Promise.resolve((t.request as any)(req, res, scope, async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500, { "Content-Length": Buffer.byteLength(MCP_FAILED) }).end(MCP_FAILED); });
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/`;
  const post = async (url: string, body: unknown, sid?: string) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, sid: res.headers.get("mcp-session-id"), body: parsed, text };
  };
  const wait = async (ok: () => boolean, what: string) => { for (let i = 0; i < 500 && !ok(); i++) await new Promise((res) => setTimeout(res, 10)); assert.ok(ok(), what); };
  try {
    const open = async (scope: string) => {
      const res = await post(base + scope, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } });
      assert.equal(res.status, 200, res.text);
      await post(base + scope, { jsonrpc: "2.0", method: "notifications/initialized" }, res.sid!);
      return res.sid!;
    };
    const a1 = await open("a1"), s1 = await open("s1");
    assert.equal(t.profileUseAt(A), null, "an MCP session is no use");
    const before = Date.now();
    const call = post(base + "a1", { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "browser_wait_for", arguments: { time: 30 } } }, a1);
    await wait(() => t.activity({ profile: A }).calls === 1, "a1's call runs");
    // The time of the call's start on the box's clock, as activity's quietFor counts it (C12, a row's last_use).
    const started = t.profileUseAt(A);
    assert.ok(started !== null && started >= before && started <= Date.now(), String(started));
    assert.equal(t.profileUseAt(B), null);
    assert.deepEqual(t.activity(), { calls: 0, quietFor: Infinity }, "no use of the main Chrome");
    assert.deepEqual(t.activity({ profile: B }), { calls: 0, quietFor: Infinity });
    const other = post(base + "s1", { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "browser_wait_for", arguments: { time: 30 } } }, s1);
    await wait(() => t.activity().calls === 1, "s1's call runs");
    assert.equal(t.activity({ profile: A }).calls, 1);
    await post(base + "a1", { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 5 } }, a1);
    await wait(() => t.activity({ profile: A }).calls === 0, "a1's call ends");
    assert.ok(t.activity({ profile: A }).quietFor < 5_000);
    const ended = t.profileUseAt(A);
    assert.ok(ended !== null && ended >= started! && ended <= Date.now(), "the call's end");
    await post(base + "s1", { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 6 } }, s1);
    await wait(() => t.activity().calls === 0, "s1's call ends");
    await Promise.all([call, other]);
  } finally {
    await new Promise<void>((res) => { server.closeAllConnections(); server.close(() => res()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a throw of the profiles' hooks never escapes the upgrade or a plain request: `of`, `transport`, its `bind` and `made` that throw give the no-list 503, reach no other model, and a model whose `made` threw is not kept; `made` comes after the bind", { timeout: 30_000 }, async () => {
  const fa = new FakeReceiver();
  let ofThrows = false, transportThrows = true, madeThrows = true, bindThrows = true;
  const made: string[] = [];
  const h = await harness({ profiles: {
    of: (s: string) => { if (ofThrows) throw new Error("no profile"); return s === "a1" ? A : null; },
    transport: () => {
      if (transportThrows) throw new Error("no link");
      const t = transportOf(fa);
      return { send: t.send, bind: (to: Parameters<typeof t.bind>[0]) => { if (bindThrows) throw new Error("no carrier"); t.bind(to); } };
    },
    made: (k: string) => { if (madeThrows) throw new Error("no folder"); made.push(k); },
  } } as any);
  try {
    await h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a", a1: "a" }, default: null });
    const noList = [503, NOT_READY.noList];
    let got = await raw(h.url("a1"));
    assert.deepEqual([got.status, got.body], noList, "the transport threw: not the main model, though its line names a1");
    transportThrows = false;
    got = await raw(h.url("a1"));
    assert.deepEqual([got.status, got.body], noList, "the bind threw");
    assert.equal(h.relay.profileModel(A), null, "a model whose bind threw is not kept");
    assert.deepEqual(made, [], "made never ran for a model whose bind threw");
    bindThrows = false;
    got = await raw(h.url("a1"));
    assert.deepEqual([got.status, got.body], noList, "made threw");
    assert.equal(h.relay.profileModel(A), null, "a model whose made threw is not kept");
    madeThrows = false;
    got = await raw(h.url("a1"));
    assert.deepEqual([got.status, got.body], [503, NOT_READY.link], "the profile's own model now");
    assert.deepEqual(made, [A]);
    ofThrows = true;
    got = await raw(h.url("s1"));
    assert.deepEqual([got.status, got.body], noList, "of threw: no model");
    const p = await new Promise<number>((res) => { const req = httpRequest({ socketPath: h.socket, path: "/devtools/browser/s1" }, (r2) => { r2.resume(); res(r2.statusCode ?? 0); }); req.end(); });
    assert.equal(p, 503, "a plain request gets the answer too");
    ofThrows = false;
    const s1 = await raw(h.url("s1"));
    assert.ok(s1.ws, "the relay serves on");
    s1.ws!.close();
  } finally { fa.input.end(); await h.close(); }
});
