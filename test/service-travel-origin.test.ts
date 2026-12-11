// The lease at the origin through the real service (C12, the travel: "The lease at the origin"; C11, "The away 503 at the
// origin"): the service on the fake unit world with the repo profiles, the MCP path and fake shims. While a repo profile is
// away, an upgrade, an MCP tool call and PageFetch get the away 503 with Retry-After 60 and no Chrome starts; no seed runs;
// a send gets its sentence; the row and `travels` show the travel; a lease on disk holds from the service's start. No real
// Chrome or Xvfb runs; every host, key and value is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { startService, type ServiceOptions } from "../src/service/service.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { FETCH_FEATURE } from "../src/service/fetch/page-fetch.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { AWAY_RETRY_AFTER_S, TRAVEL_FILE } from "../src/service/travel/origin.ts";
import { hhmmUtc, ORIGIN_TEXT } from "../src/service/travel/texts.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { generateKeyPairSync } from "node:crypto";
import { eventFeature } from "../src/service/control.ts";
import { orderHash } from "../src/service/pay/order.ts";
import { publicRaw } from "../src/service/signins/seal.ts";
import { openCard } from "../src/service/travel/card-seal.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import { FakeReceiver, raw, until } from "./fake-bridge.ts";
import { approvalSeal, OP as OPERATOR, ORIGIN as PAY_ORIGIN, withCard, type PayWorld } from "./pay-fakes.ts";
import { TEST_CARDS } from "./pay-test-cards.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const [TOK] = control.testTokens;
const IMPORT = (control.repoProfiles.imports as any[]).find((x) => x.req.id === "rpi1").req;
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const A = "acme.web", B = "other.tool";
const BOX = "mac1";
const fresh = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const SHIM_PID = 4242;
const PEER = Buffer.alloc(32, 9).toString("base64");
const startOf = () => { const st = readFileSync("/proc/self/stat", "latin1"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]); };
const me = () => [{ pid: process.pid, start: startOf() }];
const item = (scope: string, repo: string, roots = me(), extra: object = {}) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null, ...extra });
const mcpItem = (scope: string, repo: string) => item(scope, repo, me(), { lifetime_id: "lt-1", mcp_token: TOK.fingerprint });
const AWAY_RE = /^The agent browser of this repo is on another box now \(mac1\); it comes back by \d\d:\d\d UTC\.$/;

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
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : {};
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr };
}

async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: { feature?: boolean; pay?: boolean; before?: (w: World, stateOf: (key: string) => string) => void } = {}) {
  const w = new World();
  const dir = tempDir("travel-origin-svc-");
  mkdirSync(join(dir, "lists"));
  writeFileSync(join(dir, "lists", `${A}.json`), JSON.stringify({ allow: ["a.example"], repo: "acme/web" }));
  writeFileSync(join(dir, "lists", `${B}.json`), JSON.stringify({ allow: ["b.example"], repo: "other/tool" }));
  o.before?.(w, (key) => join(w.paths.state, "profiles", key));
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
    mcp: { listen: { port: 0 } },
    travel: { feature: o.feature !== false },
    // The card side of a travelled payment (C12, `--card-pay`): the stored sign-ins' part with the payment requests.
    ...(o.pay ? { signIns: { protections: () => null }, payAct: {} } : {}),
  } as ServiceOptions;
  const s = await startService(opts);
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const shims = new Map<string, ReturnType<typeof shimOn>[]>();
  const pids = new Map<string, number>();
  const watched = () => [["main", w.paths.profile, join(dir, "link.sock")], ...[A, B].map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])];
  const host = setInterval(() => {
    for (const [key, profile, sock] of watched()) {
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
  const status = () => s.state.status() as any;
  return Object.assign(s, { w, dir, logs, events, onProfile, profileOf, config, sessions, status, chromes: () => w.named("chromium").length, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}` });
}
type Svc = Awaited<ReturnType<typeof svc>>;

async function mcpPost(x: Svc, scope: string, body: object, sid?: string | null) {
  const r = await fetch(`http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/${scope}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${TOK.token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  return { status: r.status, sid: r.headers.get("mcp-session-id"), retryAfter: r.headers.get("retry-after"), text: await r.text() };
}
const MCP_INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
const toolCall = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: name === "PageFetch" ? { url: "http://192.0.2.1/" } : { action: "list" } } });

/** The origin's travel request, as the control door gives it to the role: a `start` of the session a1 from the box mac1. */
const startReq = (session: string, id = "r1") => ({ t: "req", id, op: "travel_take", by: DAEMON, box: BOX, kind: "start", session, scope: "m1", peer_key: PEER } as any);

test("while a repo profile is away, an upgrade, an MCP tool call and PageFetch get the away 503 with Retry-After 60 at once, no Chrome starts and no seed runs; the sign-in send gets its sentence; the row and travels show the travel", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  assert.ok(x.travel?.origin, "the origin role runs with the feature");
  const key = x.travel!.key;
  const file = new TravelKey().make();
  assert.ok(!("error" in file));
  key.take(file);
  await x.config({ max_profiles: 4, seed_hosts: { [A]: ["example.com"] } });
  await x.sessions([mcpItem("a1", "acme/web")]);
  const init = await mcpPost(x, "a1", MCP_INIT);
  assert.equal(init.status, 200, init.text);

  const a = await x.travel!.origin!.take(startReq("a1"));
  assert.ok("data" in a, JSON.stringify(a));
  const travel = a.data.travel as string;
  assert.deepEqual(a.data, { travel, repo: A, joined: false });
  const lease = join(x.w.paths.state, "profiles", A, TRAVEL_FILE);
  assert.equal(existsSync(lease), true);
  assert.equal(statSync(lease).mode & 0o777, 0o600);
  const backBy = x.travel!.origin!.away(A)!.backByMs;
  const text = ORIGIN_TEXT.away(BOX, hhmmUtc(backBy));
  assert.match(text, AWAY_RE);

  const at = Date.now();
  const up = await raw(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`);
  up.ws?.close();
  assert.deepEqual([up.status, up.body, up.headers?.["retry-after"]], [503, text, String(AWAY_RETRY_AFTER_S)], "the upgrade");
  assert.equal(AWAY_RETRY_AFTER_S, 60);
  for (const [i, tool] of [[2, "browser_tabs"], [3, "PageFetch"]] as const) {
    const call = await mcpPost(x, "a1", toolCall(i, tool), init.sid);
    assert.deepEqual([call.status, call.text, call.retryAfter], [503, text, "60"], tool);
  }
  assert.ok(Date.now() - at < 5000, "at once");
  assert.equal(x.chromes(), 0, "no Chrome started");
  assert.equal(x.w.named("Xvfb").length, 0, "no Xvfb");
  assert.deepEqual(x.status().uses, {}, "the away 503 is no use");
  assert.deepEqual(x.events.filter((e) => e.ev === "stopped" || e.ev === "ready"), [], "no event of a start");
  assert.equal(existsSync(join(x.w.paths.state, "profiles", A, "profile", "seed.json")), false);
  assert.equal(existsSync(join(x.w.paths.state, "profiles", A, "seed.json")), false, "no seed ran");

  // The operator's send to the profile: its sentence, and no start.
  const sent = await x.state.handle({ t: "req", id: "imp", op: "import", by: { kind: "operator", user: "ann", via: "send" }, profiles: [A], payload: IMPORT.payload } as any);
  assert.ok("data" in sent, JSON.stringify(sent));
  const domain = IMPORT.payload.domain;
  assert.deepEqual((sent as any).data.profiles, [{ key: A, ok: false, error: `The sign-in for ${domain} was not sent: this repo's browser is on another box now (${BOX}).` }]);
  assert.equal(x.chromes(), 0);

  // The row and the travels.
  const st = x.status();
  const row = st.profiles.find((r: any) => r.key === A);
  assert.deepEqual([row.state, row.agent_text, row.travel, row.pid], ["stopped", text, travel, null]);
  assert.equal(st.profiles.find((r: any) => r.key === B)?.travel ?? null, null);
  assert.equal(st.travels.length, 1);
  assert.ok(Number.isInteger(st.travels[0].back_by_ms) && Math.abs(st.travels[0].back_by_ms - backBy) <= 20, "whole ms");
  assert.ok(Number.isInteger(st.travels[0].since) && st.travels[0].since <= st.travels[0].back_by_ms, "since is the trip's start in whole ms");
  assert.deepEqual(st.travels[0], { travel, role: "origin", box: BOX, repo: A, state: "away", parts: { done: 0, all: 0 }, back_by_ms: st.travels[0].back_by_ms, since: st.travels[0].since, at: st.travels[0].at });
  assert.deepEqual(st.travel_key, { state: "ok", public: file.public });
});

test("a lease on disk holds from the service's start: the profile is away for a whole lease with no start of a travel; a gone ends it as a loss with the operator's sentence, and the next use starts the Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const TRAVEL = "t-0123456789abcdef";
  const started = new Date(Date.now() - 20 * 60_000).toISOString();
  const x = await svc(t, { before: (_w, dirOf) => {
    mkdirSync(dirOf(A), { recursive: true, mode: 0o700 });
    writeFileSync(join(dirOf(A), TRAVEL_FILE), JSON.stringify({ v: 1, travel: TRAVEL, box: BOX, peer_key: PEER, state: "away", out_seal: 0, started_at: started }), { mode: 0o600 });
  } });
  await x.config({ max_profiles: 4 });
  await x.sessions([mcpItem("a1", "acme/web")]);
  const away = x.travel!.origin!.away(A)!;
  assert.equal(away.box, BOX);
  assert.ok(Math.abs(away.backByMs - (Date.now() + 30 * 60_000)) < 5000, "a whole lease from the service's start");
  const text = ORIGIN_TEXT.away(BOX, hhmmUtc(away.backByMs));
  const up = await raw(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`);
  up.ws?.close();
  assert.deepEqual([up.status, up.body, up.headers?.["retry-after"]], [503, text, "60"]);
  assert.equal(x.chromes(), 0);
  assert.equal(x.status().profiles.find((r: any) => r.key === A).travel, TRAVEL);
  assert.equal(x.status().travels[0].state, "away");

  // A message of the Mac: it is gone. The profile is as it left, and the operator's sentence says so.
  const gone = await x.travel!.origin!.take({ t: "req", id: "g", op: "travel_take", by: DAEMON, box: BOX, kind: "gone", travel: TRAVEL, reason: "end_passed" } as any);
  assert.deepEqual(gone, { data: {} });
  assert.equal(existsSync(join(x.w.paths.state, "profiles", A, TRAVEL_FILE)), false);
  const st = x.status();
  assert.ok(st.operator_text.includes(ORIGIN_TEXT.lost(A, BOX, hhmmUtc(Date.parse(started)))), st.operator_text);
  assert.equal(st.travels[0].state, "lost");
  assert.equal(st.profiles.find((r: any) => r.key === A).travel, null);
  const conn = await CDPConnection.connect(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`, 30_000);
  try {
    await until(() => x.onProfile(x.profileOf(A)), "A's Chrome starts at the next use");
  } finally { await conn.close().catch(() => {}); }
});

test("the lease and the quiet wake stay inside the feature: with no feature travel the service has no origin, no travels key and no travel in a row", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { feature: false });
  assert.equal(x.travel?.origin ?? null, null);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const st = x.status();
  assert.ok(!Object.hasOwn(st, "travels") && !Object.hasOwn(st, "travel_key"));
  for (const r of st.profiles) assert.ok(!Object.hasOwn(r, "travel"));
  assert.ok(!(x.state.hello.features as string[]).includes("travel"));
});

test("the service's stop zeroes the travelled sign-ins of every travel", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const book = x.travel!.signIns;
  const rec = (id: string) => ({ fields: { v: 1, id, gen: 1, name: id, origin: "http://login.localhost:8080", path: "/login", send_to: [], repos: [A], by: "operator", approved: true }, username: `user-${id}`, password: `pass-${id}` });
  book.hook("t-0123456789abcdef", A, [rec("c-0000000a")]);
  book.hook("t-fedcba9876543210", A, [rec("c-0000000b")]);
  const bufs = ["t-0123456789abcdef", "t-fedcba9876543210"].flatMap((k) => (book.of(k, A) as any).held.flatMap((h: { username: Buffer; password: Buffer }) => [h.username, h.password]));
  assert.ok(bufs.length === 4 && bufs.every((b) => b.some((v: number) => v !== 0)));
  await x.stop();
  assert.ok(bufs.every((b: Buffer) => b.every((v) => v === 0)), "each buffer is zeros after the stop");
  assert.equal(book.has("t-0123456789abcdef"), false);
});

// ---------------------------------------------------------------- the card payment through the travel (C12, C11)

const PAY_TRAVEL = "t-0123456789abcdef";
const PAY_BOX_KEY = fresh();
const PAY_KEY = fresh();

test("the origin of a travelled payment through the real service: the hello lists travel_pay with the card side and the travel (and not without the travel); pay_ask through travel_take, the operator's approval, the real seal to the pinned pay key (it opens with the Mac's keys and holds the test card), pay_done, and the keep; browser_pay_status passes the away 503", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const started = new Date(Date.now() - 5 * 60_000).toISOString();
  const off = await svc(t, { pay: true, feature: false });
  assert.ok(!(off.state.hello.features as string[]).includes("travel_pay"), "no travel_pay without the travel");
  assert.ok((off.state.hello.features as string[]).includes("card_pay"));
  const x = await svc(t, { pay: true, before: (_w, dirOf) => {
    mkdirSync(dirOf(A), { recursive: true, mode: 0o700 });
    writeFileSync(join(dirOf(A), TRAVEL_FILE), JSON.stringify({ v: 1, travel: PAY_TRAVEL, box: BOX, peer_key: PAY_BOX_KEY.pub.toString("base64"), state: "away", out_seal: 1, started_at: started, pay_key: PAY_KEY.pub.toString("base64") }), { mode: 0o600 });
  } });
  assert.ok(["travel", "card_pay", "travel_pay"].every((f) => (x.state.hello.features as string[]).includes(f)), JSON.stringify(x.state.hello.features));
  const key = x.travel!.key, file = new TravelKey().make();
  assert.ok(!("error" in file));
  key.take(file);
  await x.config({ max_profiles: 4 });
  await x.sessions([mcpItem("a1", "acme/web")]);
  // The daemon's connection: it listed travel and travel_pay, and got the travel key.
  const sends: Record<string, unknown>[] = [];
  const peer = { features: ["travel", "travel_pay"], closed: new Promise<void>(() => {}) };
  const part = x.travel!.part;
  part.onHello((ev) => { sends.push(ev); }, peer);
  assert.ok("data" in (await part.ops.travel_key({ t: "req", id: "k", op: "travel_key", by: DAEMON, key: file } as any, peer)));
  // The store with one test card, through the part's own ops.
  const signIns = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p);
  let n = 0;
  const world = { part: signIns, clock: { t: Date.now() }, ask: async (op: string, fields: object = {}, by: object = op === "sign_ins" ? DAEMON : OPERATOR) => { const r = await signIns.ops[op]({ t: "req", id: `p${++n}`, op, by, ...fields }); await new Promise((res) => setImmediate(res)); return r; } } as unknown as PayWorld;
  await withCard(world);
  const take = (id: string, kind: string, body: Record<string, unknown>) => part.ops.travel_take({ t: "req", id, op: "travel_take", by: DAEMON, box: BOX, kind, ...body } as any, peer);
  const REQUEST = "00ff00ff00ff00ff";
  const ASK = { travel: PAY_TRAVEL, request: REQUEST, scope: "a1", origin: PAY_ORIGIN, card: "travel", amount: "51.00", currency: "USD", description: "Two adult zoo tickets for Saturday", order: { lines: ["Zoo entry – adult × 2: 48.00", "Service fee: 3.00"], total: "51.00", currency: "USD" } };
  assert.deepEqual(await take("ask0", "pay_ask", { ...ASK, scope: "zz-9" }), { error: "pay_refused", refusal: { reason: "session_gone" } });
  assert.deepEqual(await take("ask1", "pay_ask", ASK), { data: {} });
  const ev = x.events.find((e) => e.ev === "pay_request")!;
  assert.deepEqual([ev.id, ev.scope, ev.box, ev.travel, ev.origin], [REQUEST, "a1", BOX, PAY_TRAVEL, PAY_ORIGIN]);
  assert.equal(eventFeature(ev), "travel_pay");
  // The away 503 passes browser_pay_status alone: it reads only the keep.
  const init = await mcpPost(x, "a1", MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const away = await mcpPost(x, "a1", toolCall(2, "browser_tabs"), init.sid);
  assert.equal(away.status, 503);
  const statusCall = await mcpPost(x, "a1", { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_pay_status", arguments: {} } }, init.sid);
  assert.equal(statusCall.status, 200, statusCall.text);
  assert.deepEqual(JSON.parse(JSON.parse(statusCall.text).result.content[0].text), { results: [] });
  assert.equal(x.chromes(), 0, "no Chrome started");
  // The operator's approval: the origin seals the card to the pinned pay key and the carrier gets pay_card.
  const approved = await x.state.handle({ t: "req", id: "ap", op: "pay_approve", by: OPERATOR, request: REQUEST, sealed: approvalSeal(world, ev, "approve") } as any);
  assert.deepEqual(approved, { data: {} });
  await until(() => sends.some((e) => e.kind === "pay_card"), "pay_card on the carrier");
  const line = sends.find((e) => e.kind === "pay_card")!;
  assert.deepEqual(Object.keys(line).sort(), ["box", "ev", "kind", "request", "sealed", "send", "t", "travel"]);
  assert.equal(line.box, BOX);
  const binding = { travel: PAY_TRAVEL, repo: A, request: REQUEST, origin: PAY_ORIGIN, amount: "51.00", currency: "USD", card: "travel", order: orderHash(ASK.order), originKey: key.me()!.pub, servingKey: PAY_BOX_KEY.pub };
  const opened = openCard(binding, line.sealed as string, PAY_KEY, key.me()!.pub);
  assert.equal(opened.number.toString(), TEST_CARDS.visa);
  assert.throws(() => openCard({ ...binding, amount: "52.00" }, line.sealed as string, PAY_KEY, key.me()!.pub), /does not open/);
  assert.ok(!JSON.stringify([x.events, x.logs]).includes(TEST_CARDS.visa), "no card number in an event or a log");
  // The Mac's pay_done ends the request; the keep and the status give the result.
  assert.deepEqual(await take("done1", "pay_done", { travel: PAY_TRAVEL, request: REQUEST, state: "paid", code: "paid", value: "SHOP-1001", at: "2026-12-09T14:00:00Z", alert: false }), { data: {} });
  const result = x.events.find((e) => e.ev === "pay_result")!;
  assert.deepEqual([result.state, result.text, result.alert, result.box, result.travel], ["paid", `Paid: 51.00 USD to ${PAY_ORIGIN}, order SHOP-1001`, false, BOX, PAY_TRAVEL]);
  const after = await mcpPost(x, "a1", { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browser_pay_status", arguments: {} } }, init.sid);
  assert.deepEqual(JSON.parse(JSON.parse(after.text).result.content[0].text).results.map((r: any) => r.state), ["paid"]);
});
