// The repo profiles through the real service (C12 and C11, the repo profiles; the per-repo profiles plan, task 4): the
// service on the fake unit world, with a host that gives each fake profile Chrome a shim on its own link
// (link-<key>.sock), each shim with a fake receiver behind it. With `max_profiles` in config each local scope reaches
// only its repo's profile Chrome (by its upgrade, an MCP ticket, a forged scope name); a scope of unread-repo starts
// none; a scope's move closes its tabs in the old profile; the stops, the switch, status, the events, the remote items,
// the blanket field and the seed's hosts follow C12. No real Chrome or Xvfb runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { NOT_READY } from "../src/relay/model.ts";
import { PROFILE_NOT_READY } from "../src/relay/endpoint.ts";
import { sessionRefusal, type PeerReader } from "../src/relay/peer.ts";
import { startService, type ServiceOptions } from "../src/service/service.ts";
import { STATE_TEXTS } from "../src/service/unit/part.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_TEXT } from "../src/service/profiles/registry.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import { markSessions, SESSIONS_RETRY_MS, sessionsMark } from "../src/service/unit/sessions.ts";
import { boxCause, START_NONE_TEXT, UNREAD_FETCH_TEXT, UNREAD_TEXT } from "../src/service/profiles/wiring.ts";
import { CONTEXT_ROOTS_FEATURE, ControlDoor, REPO_PROFILES_FEATURE } from "../src/service/control.ts";
import { AGENT_REPO_SCOPES } from "../src/service/package/pins.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { FakeReceiver, raw, until } from "./fake-bridge.ts";
import { DAEMON_HELLO, daemonClient } from "./fake-daemon.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";
import { procReader, type McpReader } from "../src/service/mcp/proc.ts";
import { FETCH_FEATURE } from "../src/service/fetch/page-fetch.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { PAY_ACT_LIMITS, PayActWindow } from "../src/service/pay/act.ts";
import { TEST_CARD_VALUES, TEST_CARDS } from "./pay-test-cards.ts";
import { ActRefusal, SignInAct } from "../src/service/signins/act.ts";
import { ACT_TEXT } from "../src/service/signins/act-rules.ts";
import { FETCH_LIMITS, FetchRefusal, PageFetch } from "../src/service/fetch/page-fetch.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { ActWorld } from "./act-fakes.ts";
import { FAKE_BUNDLE, FetchWorld } from "./fetch-fakes.ts";

const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const TOKEN_BY = { kind: "token", user: "ann", via: "cli" };
const SHIM_PID = 4242;
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const A = "acme.web", B = "other.tool", NO = "no-repo";
const V = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8")).repoProfiles;

const startOf = (pid: number | "self") => {
  const st = readFileSync(`/proc/${pid}/stat`, "latin1");
  return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]);
};
const me = () => [{ pid: process.pid, start: startOf("self") }];
const GONE = [{ pid: 999_999, start: 1 }];
/** A session's item: `repo` null for no-repo, a string that is no owner/repo for a repo that cannot be read yet. */
const item = (scope: string, repo: string | null, roots = me(), extra: object = {}) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null, ...extra });

/** A shim on `path` for a fake Chrome: its hello with `features`, a fake receiver behind its bridge, set_scopes answered ok. */
function shimOn(path: string, features: string[]) {
  const fr = new FakeReceiver();
  const s = connect(path);
  const main: any[] = [];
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
      main.push(q);
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : {} })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr, main, scopes: () => main.filter((q) => q.op === "set_scopes") };
}

type Shim = ReturnType<typeof shimOn>;

async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: { features?: string[]; repoScopes?: boolean; mcp?: ServiceOptions["mcp"]; pageFetch?: ServiceOptions["pageFetch"]; before?: (w: World) => void; xdotool?: string; payAct?: boolean; noShim?: Set<string>; useWaitMs?: number } = {}) {
  const w = new World();
  const dir = tempDir("repo-profiles-svc-");
  mkdirSync(join(dir, "lists"));
  // acme/web's list file holds no site: with repo profiles no list decides a site of a repo profile.
  writeFileSync(join(dir, "lists", `${A}.json`), JSON.stringify({ allow: [], repo: "acme/web" }));
  o.before?.(w);
  const tools = new FakeTools();
  const logs: string[] = [];
  // Each profile link's REAL peer check (link/peer.ts) over a reader of the fake world: each shim is SHIM_PID, whose parent
  // is the profile Chrome that the host made the shim for last (the tests start one profile at a time).
  const peerOf = { parent: 0 };
  const peerReader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM_PID ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: o.xdotool ?? null, peer: async () => ({ ok: true as const, pid: SHIM_PID }) },
    blanket: { chrome: seams, addressCheck: async () => null, peerReader },
    profiles: { repoScopes: o.repoScopes ?? true, chrome: seams, peerReader, addressCheck: async () => null, ...(o.useWaitMs !== undefined ? { useWaitMs: o.useWaitMs } : {}) },
    ...(o.mcp ? { mcp: o.mcp } : {}), ...(o.pageFetch ? { pageFetch: o.pageFetch } : {}),
    ...(o.payAct ? { signIns: { protections: () => null }, payAct: {} } : {}),
  });
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const shims = new Map<string, Shim[]>();
  const pids = new Map<string, number>();
  const watched = () => [["main", w.paths.profile, join(dir, "link.sock")], ...[A, B, NO].map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])];
  const host = setInterval(() => {
    for (const [key, profile, sock] of watched()) {
      if (o.noShim?.has(key)) continue;
      const c = onProfile(profile), had = pids.get(key) ?? 0, list = shims.get(key) ?? [];
      if (c && c.pid !== had) {
        pids.set(key, c.pid);
        if (key !== "main") peerOf.parent = c.pid;
        list.at(-1)?.s.destroy();
        list.push(shimOn(sock, key === "main" ? ["scopes"] : o.features ?? ["scopes", RECEIVER_REPO_SCOPES]));
        shims.set(key, list);
      } else if (!c && had !== 0) { pids.set(key, 0); list.at(-1)?.s.destroy(); }
    }
  }, 5);
  const events: Record<string, any>[] = [];
  s.state.attach((ev) => { events.push(ev); });
  t.after(async () => { clearInterval(host); for (const l of shims.values()) for (const x of l) x.s.destroy(); await s.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); });
  const config = async (extra: Record<string, unknown> = {}) => { await s.state.handle({ ...CONFIG, ...extra } as any); await s.profiles?.part.settled(); };
  const sessions = async (items: any[], remote: any[] = []) => { await s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: items, remote, box: { hosts: ["box.example"], cookie_names: [] } } as any); };
  return Object.assign(s, { w, dir, logs, shims, events, onProfile, profileOf, config, sessions, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}`, shim: (key: string) => shims.get(key)?.at(-1) });
}

const opens = (sh: Shim | undefined) => (sh ? sh.fr.sent("windows.create").length + sh.fr.sent("tabs.create").length : 0);

test("the pinned receiver has repo_scopes, so the service's hello lists repo_profiles and context_roots, and a config with no max_profiles keeps the shared profile; a service whose pinned receiver had none lists no repo_profiles, and config's max_profiles changes nothing", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  assert.equal(AGENT_REPO_SCOPES, true);
  const x = await svc(t, { repoScopes: AGENT_REPO_SCOPES });
  const features = x.state.hello.features as string[];
  assert.ok(features.includes(REPO_PROFILES_FEATURE) && features.includes(CONTEXT_ROOTS_FEATURE), features.join());
  await x.config();
  assert.equal(x.profiles!.part.on(), false);
  const shared = x.state.status() as any;
  assert.deepEqual([shared.max_profiles, shared.profiles, shared.hold_off_until], [null, null, null], "the shared profile, with no hold-off");
  const old = await svc(t, { repoScopes: false });
  assert.ok(!(old.state.hello.features as string[]).includes(REPO_PROFILES_FEATURE));
  await old.config({ max_profiles: 4 });
  assert.equal(old.profiles!.part.on(), false);
  const st = old.state.status() as any;
  assert.ok(!Object.hasOwn(st, "max_profiles") && !Object.hasOwn(st, "profiles"), "no keys of the feature");
});

test("with max_profiles, two repos' scopes reach two profile Chromes and never each other (an upgrade, a forged scope name); the hello lists repo_profiles; a scope opens a public host with no prompt although its list file has no site; status has profiles and null per-Chrome keys; each event carries profile", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  assert.ok((x.state.hello.features as string[]).includes(REPO_PROFILES_FEATURE));
  await x.config({ max_profiles: 4 });
  assert.equal(x.profiles!.part.on(), true);
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const conns: CDPConnection[] = [];
  try {
    const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
    conns.push(a1);
    assert.ok(x.onProfile(x.profileOf(A)), "A's Chrome");
    assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome of B");
    assert.equal(x.onProfile(x.w.paths.profile), undefined, "no main Chrome");
    const aShim = x.shim(A)!;
    assert.deepEqual(aShim.scopes().map((q) => [q.scopes, q.lists, q.default, q.operator, Array.isArray(q.exclude)]), [[{ a1: "*" }, {}, null, "*", true]], "the repo-shaped object of A's scopes only");
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.equal(opens(aShim), 1, "a public host opens with no prompt");
    const local = await a1.send("Target.createTarget", { url: "http://localhost:8080/" }).then(() => "no refusal", (e: Error) => e.message);
    assert.match(local, /localhost is not a public host name/);
    // A forged scope name: this process (a1's session) names b1. The session check refuses it, and no Chrome of B starts.
    const forged = await raw(x.url("b1"));
    assert.deepEqual([forged.status, forged.body], [403, sessionRefusal(process.pid)]);
    assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome starts for a forged scope");
    // b1 is this process's session now: it reaches B's Chrome only.
    await x.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
    const b1 = await CDPConnection.connect(x.url("b1"), 60_000);
    conns.push(b1);
    const bShim = x.shim(B)!;
    assert.deepEqual(bShim.scopes().at(-1)!.scopes, { b1: "*" });
    const aBefore = aShim.fr.requests.length;
    await b1.send("Target.createTarget", { url: "https://other.example.org/" });
    assert.equal(opens(bShim), 1);
    assert.equal(aShim.fr.requests.length, aBefore, "b1 never reaches A's Chrome");
    for (const q of aShim.scopes()) assert.ok(!Object.hasOwn(q.scopes, "b1"), "A's objects never name b1");
    assert.equal(x.agent.relay.profileModel(B)!.connectionCount, 1);
    assert.equal(x.agent.relay.model.connectionCount, 0, "the main model has none");
    // status: the rows, the cap, and the per-Chrome keys of the top level null; no prompt. The main Chrome's part is in
    // its hold-off after a fail-closed stop: the top level's hold_off_until is null all the same.
    const main = x.part as any;
    main.failClosedAt = main.clock();
    main.lastStop = { reason: "receiver_missing", at: "2026-12-06T10:00:00Z", by: null };
    assert.equal(typeof x.part!.holdOffUntil(), "string", "the main part's hold-off");
    const st = x.state.status() as any;
    assert.equal(st.max_profiles, 4);
    assert.deepEqual(st.profiles.map((r: any) => [r.key, r.repo, r.state, r.scopes, r.hold_off_until]), [[A, "acme/web", "ready", ["a1"], null], [B, "other/tool", "ready", ["b1"], null]]);
    assert.deepEqual([st.state, st.agent_text.startsWith(STATE_TEXTS.ready.agent_text), st.chrome_pid, st.last_stop, st.hold_off_until, st.receiver_off, st.cookie_loss, st.prompts], ["ready", true, null, null, null, null, null, []]);
    assert.equal(typeof st.profiles[0].pid, "number");
    assert.equal(st.profiles[0].display, x.w.named("Xvfb").find((p) => p.argv.includes(join(x.w.paths.state, "profiles", A, "xauth")))!.display);
    // The events: one ready for each profile, each with its profile and C12's keys.
    const ready = x.events.filter((e) => e.ev === "ready");
    assert.deepEqual(ready.map((e) => e.profile), [A, B]);
    assert.deepEqual(Object.keys(ready[0]).sort(), ["chrome_pid", "chrome_version", "endpoint", "ev", "extension_version", "profile", "t"]);
    for (const e of x.events.filter((e) => ["ready", "stopped", "chrome", "receiver_off"].includes(e.ev))) assert.ok(typeof e.profile === "string", JSON.stringify(e));
    // Each scope's list copy reads "*".
    for (const scope of ["a1", "b1"]) assert.deepEqual(JSON.parse(readFileSync(join(x.w.paths.state, "session-lists", scope, "allowlist.json"), "utf8")), { allow: ["*"] });
  } finally { for (const c of conns) await c.close().catch(() => {}); }
});

test("a repo profile's row: an agent's later use through the agent door on the ready Chrome (no start) moves last_use to that use's time; a status read alone does not", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const rowA = () => (x.state.status() as any).profiles.find((r: any) => r.key === A);
  const first = await CDPConnection.connect(x.url("a1"), 60_000);
  await first.close();
  const started = rowA().last_use as string, pid = rowA().pid as number;
  assert.equal(typeof started, "string", "the start at a use");
  // The row's time has whole seconds: the second use comes in a later second.
  const next = Math.floor(Date.now() / 1000) * 1000 + 1000;
  while (Date.now() < next) await new Promise((r) => setTimeout(r, 20));
  const before = new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
  const again = await CDPConnection.connect(x.url("a1"), 60_000);
  try { await again.send("Target.createTarget", { url: "https://news.example.org/" }); } finally { await again.close(); }
  const after = new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
  assert.deepEqual([rowA().state, rowA().pid, x.events.filter((e) => e.ev === "ready").length], ["ready", pid, 1], "the same Chrome: no start");
  const used = rowA().last_use as string;
  assert.ok(used > started && used >= before && used <= after, `${started} ${before} ${used} ${after}`);
  assert.equal(rowA().last_use, used, "a status read moves nothing");
});

test("a repo profile's address proxy names its profile in each log line (profile <key>: the address proxy ...), never blanket:, from its listen through a refusal to its stop", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  await a1.close();
  const flag = x.onProfile(x.profileOf(A))!.argv.find((a) => a.startsWith("--proxy-server=socks5://127.0.0.1:"))!;
  const port = Number(flag.slice(flag.lastIndexOf(":") + 1));
  assert.ok(x.logs.includes(`profile ${A}: the address proxy listens on 127.0.0.1:${port}`), x.logs.join("\n"));
  // A client of the service's uid with no SOCKS5 greeting: one refusal.
  const s = connect(port, "127.0.0.1");
  s.on("error", () => {});
  s.once("connect", () => s.write(Buffer.from([4, 1, 0])));
  try { await until(() => x.logs.includes(`profile ${A}: the address proxy refused a malformed request: it is no SOCKS5 greeting`), "the refusal's line", 10_000); }
  finally { s.destroy(); }
  assert.deepEqual(await x.state.handle({ t: "req", id: "sp", op: "stop", by: TOKEN_BY } as any), { data: {} });
  await until(() => x.logs.includes(`profile ${A}: the address proxy stopped (0 connection(s) passed, 1 refused)`), "the proxy's stop line", 20_000);
  const proxyLines = x.logs.filter((l) => l.includes("the address proxy"));
  assert.deepEqual(proxyLines.filter((l) => !l.startsWith(`profile ${A}: `)), [], proxyLines.join("\n"));
});

// C11, the start at a use: the upgrade waits at most the use's bound in all (here a seam of 400 ms in place of 60 s).
test("an upgrade whose repo profile's start is no first start and whose receiver never says hello gets the 503 of that moment at the bound of the use's wait; the start goes on", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { noShim: new Set([A]), useWaitMs: 400, before: (w) => {
    const dir = join(w.paths.state, "profiles", A);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, "seed.json"), JSON.stringify({ state: "none", hosts: [] }), { mode: 0o600 });
  } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const t0 = Date.now();
  const r = await raw(x.url("a1"));
  const took = Date.now() - t0;
  assert.deepEqual([r.status, r.body], [503, NOT_READY.link]);
  assert.ok(took >= 400 && took < 10_000, `answered after ${took} ms`);
  assert.ok(x.onProfile(x.profileOf(A)), "the start goes on: A's Chrome runs");
  assert.equal((x.state.status() as any).profiles.find((row: any) => row.key === A).state, "starting");
});

test("a repo profile records its tabs' committed origins in <state>/profiles/<key>/origins.json (0600, newest first, no path, no query), and no other profile's; after the profile's stop the file holds its last commit", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    const fr = x.shim(A)!.fr, tab = [...fr.tabs.values()].at(-1)!;
    const seen: string[] = [];
    x.agent.relay.profileModel(A)!.onCommitted((url) => seen.push(url));
    const commit = (url: string) => fr.emit("tabs.onUpdated", { tabId: tab.id, changeInfo: { url }, tab: { ...fr.chromeTab(tab), url } });
    const file = join(x.w.paths.state, "profiles", A, "origins.json");
    commit("https://news.example.org/story/1?ref=feed#top");
    await until(() => existsSync(file), "A's origins.json", 20_000);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { v: 1, origins: ["https://news.example.org"] });
    assert.equal(statSync(file).mode & 0o777, 0o600);
    commit("https://docs.example.com/guide?page=2");
    await until(() => seen.includes("https://docs.example.com/guide?page=2"), "the second commit");
    assert.deepEqual(await x.state.handle({ t: "req", id: "sp", op: "stop", by: TOKEN_BY } as any), { data: {} });
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { v: 1, origins: ["https://docs.example.com", "https://news.example.org"] });
    assert.ok(!existsSync(join(x.w.paths.state, "profiles", B, "origins.json")), "no record of B");
  } finally { await a1.close().catch(() => {}); }
});

test("the profile jobs records no origins (it never travels: C13): a commit in its model writes no origins.json, while the same commit in a repo profile's model writes one", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  const dirOf = (key: string) => join(x.w.paths.state, "profiles", key);
  // No Chrome runs: the models get the receiver's lines straight, and the folders are there as a start would make them.
  for (const key of [JOBS, A]) mkdirSync(dirOf(key), { recursive: true, mode: 0o700 });
  const commit = (key: string, url: string) => {
    const m = x.agent.relay.profileModel(key)!;
    m.onDaemon({ t: "ev", ch: "bridge", ev: "bridge.tabScope", tabId: 7, scope: "j1" });
    m.onDaemon({ t: "ev", ch: "bridge", ev: "tabs.onUpdated", tabId: 7, changeInfo: { url }, tab: { id: 7, windowId: 1, url } });
  };
  commit(JOBS, "https://jobs.example/x");
  commit(A, "https://repo.example/x");
  assert.deepEqual(JSON.parse(readFileSync(join(dirOf(A), "origins.json"), "utf8")), { v: 1, origins: ["https://repo.example"] });
  assert.ok(!existsSync(join(dirOf(JOBS), "origins.json")), "no record of jobs");
  await x.stop();
  assert.ok(!existsSync(join(dirOf(JOBS), "origins.json")), "not at the service's stop either");
  assert.deepEqual(x.logs.filter((l) => l.includes("origins.json")), []);
});

test("an MCP ticket of a scope reaches its profile's model only; a ticket of another scope gets the session's 403 and starts no Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mcp: { listen: { port: 0 } } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool")]);
  const conns: CDPConnection[] = [];
  try {
    const wrong = await raw(`${x.url("b1")}?ticket=${x.mcp!.tickets.mint("a1")}`);
    assert.deepEqual([wrong.status, wrong.body], [403, sessionRefusal(process.pid)]);
    assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome of B");
    const a1 = await CDPConnection.connect(`${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`, 60_000);
    conns.push(a1);
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    assert.equal(opens(x.shim(A)), 1);
    assert.equal(x.agent.relay.profileModel(A)!.connectionCount, 1);
    assert.equal(x.onProfile(x.profileOf(B)), undefined);
  } finally { for (const c of conns) await c.close().catch(() => {}); }
});

test("a scope of unread-repo starts no Chrome and gets C11's 503 at once; a scope moved from no-repo to its repo leaves the old profile's object (its tabs there close) and its next use starts the new profile", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("u1", "not a repo yet")]);
  const u = await raw(x.url("u1"));
  assert.deepEqual([u.status, u.body], [503, UNREAD_TEXT]);
  assert.deepEqual(x.w.named("chromium"), [], "no Chrome starts for unread-repo");
  assert.deepEqual((x.state.status() as any).profiles, [], "no profile row for it");
  await x.sessions([item("m1", null)]);
  const m1 = await CDPConnection.connect(x.url("m1"), 60_000);
  const closed = m1.closedPromise;
  try {
    const noShim = x.shim(NO)!;
    assert.deepEqual(noShim.scopes().at(-1)!.scopes, { m1: "*" });
    await x.sessions([item("m1", "acme/web")]);
    await until(() => Object.keys(noShim.scopes().at(-1)!.scopes).length === 0, "the no-repo object without m1", 20_000);
    await closed;
    const again = await CDPConnection.connect(x.url("m1"), 60_000);
    await again.close();
    assert.ok(x.onProfile(x.profileOf(A)), "the new profile's Chrome");
    assert.deepEqual(x.shim(A)!.scopes().at(-1)!.scopes, { m1: "*" });
  } finally { await m1.close().catch(() => {}); }
});

test("the daemon's stop, enabled false and the switch off stop every profile's Chrome and keep the folders; start starts none; a remote item is refused while repo profiles run, and a live one ends at the switch", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config();
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)], [{ scope: "box1/r1", box: "box1", list: "owner.repo", mcp_token: "a".repeat(64) }]);
  assert.equal(x.state.liveScope("box1/r1"), true, "the shared way keeps the remote item");
  await x.config({ max_profiles: 4 });
  assert.equal(x.state.liveScope("box1/r1"), false, "the switch ends it");
  assert.ok(x.state.ended.has("box1/r1"));
  const sentence = V.texts.operatorRemote.replace("<scope>", "box1/r1");
  assert.ok((x.state.status() as any).operator_text.includes(sentence));
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)], [{ scope: "box1/r2", box: "box1", list: "owner.repo", mcp_token: "a".repeat(64) }]);
  assert.equal(x.state.liveScope("box1/r2"), false);
  assert.ok((x.state.status() as any).operator_text.includes(V.texts.operatorRemote.replace("<scope>", "box1/r2")));
  // Two profiles run.
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  await a1.close();
  await x.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
  const b1 = await CDPConnection.connect(x.url("b1"), 60_000);
  await b1.close();
  assert.ok(x.onProfile(x.profileOf(A)) && x.onProfile(x.profileOf(B)));
  const profileXvfbs = () => x.w.named("Xvfb").filter((p) => p.argv.some((a) => a.startsWith(join(x.w.paths.state, "profiles") + "/")));
  assert.equal(profileXvfbs().length, 2, "each running profile has its own Xvfb");
  assert.deepEqual(await x.state.handle({ t: "req", id: "st", op: "start", by: TOKEN_BY } as any), { error: START_NONE_TEXT });
  const before = x.events.length;
  assert.deepEqual(await x.state.handle({ t: "req", id: "sp", op: "stop", by: TOKEN_BY } as any), { data: {} });
  assert.deepEqual(x.w.named("chromium"), []);
  assert.deepEqual(profileXvfbs(), [], "the stop stops each profile's Xvfb too");
  assert.deepEqual(x.events.slice(before).filter((e) => e.ev === "stopped").map((e) => [e.profile, e.reason, e.by]).sort(), [[A, "stop", TOKEN_BY], [B, "stop", TOKEN_BY]]);
  for (const k of [A, B]) assert.ok(existsSync(x.profileOf(k)), `the folder of ${k} stays`);
  // enabled false: no event.
  const b2 = await CDPConnection.connect(x.url("b1"), 60_000);
  await b2.close();
  const mark = x.events.length;
  await x.config({ max_profiles: 4, enabled: false });
  await until(() => x.w.named("chromium").length === 0, "the stop at enabled false", 20_000);
  assert.deepEqual(x.events.slice(mark).filter((e) => e.ev === "stopped"), []);
  // The switch off: no event, the folder stays, and the next use starts the main Chrome.
  await x.config({ max_profiles: 4 });
  const b3 = await CDPConnection.connect(x.url("b1"), 60_000);
  await b3.close();
  const mark2 = x.events.length;
  await x.config();
  await until(() => !x.onProfile(x.profileOf(B)), "the switch's stop", 20_000);
  assert.deepEqual(x.events.slice(mark2).filter((e) => e.ev === "stopped"), []);
  assert.ok(existsSync(x.profileOf(B)));
  const st = x.state.status() as any;
  assert.deepEqual([st.max_profiles, st.profiles], [null, null]);
});

test("a profile whose receiver's hello has no repo_scopes: the use gets C11's too-old 503 and the Chrome stops; an item's \"blanket\": true uses its repo's profile and starts no blanket Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { features: ["scopes"] });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const old = await raw(x.url("a1"));
  assert.deepEqual([old.status, old.body], [503, PROFILE_NOT_READY.old]);
  await until(() => !x.onProfile(x.profileOf(A)), "the stop of the Chrome", 20_000);
  assert.equal(x.shim(A)!.scopes().length, 0, "no \"*\" goes to an older receiver");

  const y = await svc(t);
  await y.config({ max_profiles: 4 });
  await y.sessions([item("bl", "other/tool", undefined, { blanket: true })]);
  const bl = await CDPConnection.connect(y.url("bl"), 60_000);
  await bl.close();
  assert.ok(y.onProfile(y.profileOf(B)), "its repo's profile");
  assert.equal(y.onProfile(join(y.w.paths.state, "blanket", "profile")), undefined, "no blanket Chrome");
  assert.equal(y.blanket!.part.holder(), null);
});

test("the service's start stops a profile Chrome and Xvfb of an earlier run and adopts none, before any config (also in the shared way)", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  let chrome = 0, xvfb = 0, later = 0;
  const x = await svc(t, { before: (w) => {
    chrome = w.spawn(["/usr/bin/chromium", `--user-data-dir=${join(w.paths.state, "profiles", A, "profile")}`], {}).pid;
    xvfb = w.spawn(["/usr/bin/Xvfb", ":177", "-auth", join(w.paths.state, "profiles", A, "xauth")], {}).pid;
    // An -auth of a profile behind an earlier argument that names another profile's X auth file with no -auth.
    later = w.spawn(["/usr/bin/Xvfb", ":178", join(w.paths.state, "profiles", A, "xauth"), "-auth", join(w.paths.state, "profiles", B, "xauth")], {}).pid;
  } });
  assert.equal(x.w.alive(chrome), false);
  assert.equal(x.w.alive(xvfb), false);
  assert.equal(x.w.alive(later), false, "each -auth counts");
  assert.ok(x.logs.some((l) => l.includes(`the service's start stopped a Chrome on the profile ${A} of an earlier run`)), x.logs.join("\n"));
});

test("C13's O25: a throw in the service's start after its sweep closes the profile jobs' session files: the sweep's busy line, and no retry after the start's end, also once the process on the profile ends; the mark and the files stay for the next start", { skip: process.platform !== "linux", timeout: 60_000 }, async () => {
  const w = new World();
  const dir = tempDir("repo-profiles-svc-");
  try {
    mkdirSync(join(dir, "lists"));
    const paths = profilePaths(w.paths.state, JOBS, join(dir, "link.sock")), mark = sessionsMark(w.paths.state, JOBS), sessions = join(paths.profile, "Default", "Sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "Session_1"), "https://www.linkedin.com/in/example-person");
    markSessions(mark);
    // A live process of this user in the profile's lock: no argument names the profile, so the sweep stops nothing.
    const holder = w.add({ argv: ["/usr/bin/chromium"] });
    symlinkSync(`box-${holder.pid}`, join(paths.profile, "SingletonLock"));
    const tools = new FakeTools();
    const logs: string[] = [];
    const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    const peerReader: PeerReader = {
      form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }), proc: (pid) => w.procs.stat(pid),
      cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
    };
    await assert.rejects(startService({
      agentDoor: join(dir, "no-such-folder", "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
      lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
      unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
      link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true as const, pid: SHIM_PID }) },
      blanket: { chrome: seams, addressCheck: async () => null, peerReader },
      profiles: { repoScopes: true, chrome: seams, peerReader, addressCheck: async () => null },
    }));
    const busy = () => logs.filter((l) => l.startsWith("profile jobs: a process still runs on the profile")).length;
    assert.equal(busy(), 1, logs.join("\n"));
    w.end(holder.pid);
    await new Promise((r) => setTimeout(r, SESSIONS_RETRY_MS + 1_000));
    assert.deepEqual(readdirSync(sessions), ["Session_1"]);
    assert.equal(existsSync(mark), true);
    assert.deepEqual([busy(), logs.filter((l) => l.includes("session files and the HTTP cache of the profile are removed")).length], [1, 0]);
  } finally { rmSync(dir, { recursive: true, force: true }); w.close(); }
});

test("C13's O25: the service's stop removes a repo profile's session files with its own mark: the profile's Chrome stops before its session files close", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  await a1.close();
  assert.ok(x.onProfile(x.profileOf(A)));
  const sessions = join(x.profileOf(A), "Default", "Sessions"), mark = sessionsMark(x.w.paths.state, A);
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "Session_1"), "https://www.linkedin.com/in/example-person");
  x.profiles!.kit(A)!.chrome.markSessions();
  await x.stop();
  assert.equal(x.onProfile(x.profileOf(A)), undefined);
  assert.deepEqual(readdirSync(sessions), []);
  assert.equal(existsSync(mark), false);
  assert.ok(x.logs.includes(`profile ${A}: the session files and the HTTP cache of the profile are removed after a triggered job's tab (1 file)`), x.logs.join("\n"));
});

test("seed_hosts by C12's rule (the vectors' repoProfiles.seedHosts): each profile's entry after a config; the shared way reads none", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  for (const c of V.seedHosts) {
    await x.config({ max_profiles: 4, ...(c.absent ? {} : { seed_hosts: c.value }) });
    const keys = new Set([...Object.keys(c.entries), A, B, NO, "jobs", "r-aa4919f0029415b0"]);
    for (const k of keys) assert.deepEqual(x.profiles!.part.seedHostsOf(k), c.entries[k] ?? [], `${c.note}: ${k}`);
  }
  await x.config({ seed_hosts: { [A]: ["example.com"] } });
  assert.deepEqual(x.profiles!.part.seedHostsOf(A), [], "the shared way reads no seed_hosts");
});

function mcpPost(port: number, scope: string, token: string, body: unknown, sid?: string): { done: Promise<{ status: number; sid: string | null; text: string }>; abort: () => void } {
  const data = JSON.stringify(body);
  let req!: ReturnType<typeof request>;
  const done = new Promise<{ status: number; sid: string | null; text: string }>((resolve, reject) => {
    req = request({ host: "127.0.0.1", port, path: `/mcp/${scope}`, method: "POST", agent: false, headers: {
      "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, Connection: "close",
      "Content-Length": Buffer.byteLength(data), ...(sid ? { "Mcp-Session-Id": sid } : {}),
    } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d)).on("end", () => resolve({ status: res.statusCode ?? 0, sid: (res.headers["mcp-session-id"] as string | undefined) ?? null, text }));
    });
    req.on("error", reject);
    req.end(data);
  });
  return { done, abort: () => req.destroy() };
}

test("a PageFetch of a scope starts and uses only its scope's profile: its Chrome starts, its own receiver gets the fetch window, and no other Chrome starts", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // The MCP port's reader: the real /proc for the TCP lines and their holders, and a made-up root above this process, so
  // that the connection walks to a1's root. No real process has that pid.
  const ROOT = { pid: 900_001, start: 1 };
  const real = procReader();
  const reader: McpReader = {
    tcp: () => real.tcp(), holders: (i) => real.holders(i), cgroup: () => null,
    proc: (pid) => {
      if (pid === ROOT.pid) return { ppid: 1, start: ROOT.start, state: "S" };
      const p = real.proc(pid);
      return p && pid === process.pid ? { ...p, ppid: ROOT.pid } : p;
    },
  };
  const x = await svc(t, { features: ["scopes", RECEIVER_REPO_SCOPES, FETCH_FEATURE], mcp: { listen: { port: 0 }, port: { reader } }, pageFetch: { admit: (u) => u.hostname === "pages.example.test" } });
  await x.config({ max_profiles: 4 });
  const token = "abt1_" + Buffer.from("test, not a token: a1", "latin1").toString("base64url");
  await x.sessions([item("a1", "acme/web", [ROOT], { mcp_token: createHash("sha256").update(token, "latin1").digest("hex") }), item("b1", "other/tool", GONE)]);
  const port = x.mcp!.mcpPort!.port;
  const init = await mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } }).done;
  assert.equal(init.status, 200, init.text);
  await mcpPost(port, "a1", token, { jsonrpc: "2.0", method: "notifications/initialized" }, init.sid!).done;
  const call = mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://pages.example.test/" } } }, init.sid!);
  call.done.catch(() => {});
  try {
    await until(() => x.onProfile(x.profileOf(A)), "A's Chrome starts for the call", 30_000);
    await until(() => opens(x.shim(A)) >= 1, "the fetch window in A's Chrome", 30_000);
    assert.deepEqual(x.shim(A)!.fr.sent("windows.create").slice(0, 1).map((r) => [r.args[0]?.incognito, r.args[1], r.args[2]]), [[true, "a1", "fetch"]], "PageFetch's private window of a1");
    assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome of B");
    assert.equal(x.onProfile(x.w.paths.profile), undefined, "no main Chrome");
    assert.equal(x.shims.get("main"), undefined, "no main link");
  } finally { call.abort(); }
});

test("C11, a scope with no profile: its PageFetch check makes steps 1 to 3 on the main PageFetch, with no read on from that memory and no rate, then gets the unavailable text of unread-repo", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { mcp: { listen: { port: 0 } } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("u1", "not a repo yet")]);
  const host = (x.mcp as any).transport.o.fetch();
  assert.ok(host, "the service has PageFetch");
  const caller = { scope: "u1", admission: "local" as const };
  const failure = (args: Record<string, unknown>) => host.checkCall(caller, args).then(() => null, (e: unknown) => e);
  // The main PageFetch: the one whose old entries go at the check's start.
  const proto = PageFetch.prototype as any;
  const prune = proto.prune;
  const seen = new Set<any>();
  proto.prune = function (this: PageFetch) { seen.add(this); return prune.call(this); };
  try {
    const no = await failure({});
    assert.ok(no instanceof FetchRefusal && no.message === "Not fetched (refused): Give the URL of a page as the argument url.", String(no));
  } finally { proto.prune = prune; }
  assert.equal(seen.size, 1, "one PageFetch made the check");
  const [main] = seen;
  // TEST-NET-1 (RFC 5737): the address rule passes it with no lookup. A read on of u1 in the main PageFetch's memory (a
  // fetch before the switch to repo profiles), and u1's full rate there.
  const URL = "http://192.0.2.1/";
  main.memory.set("u1", [{ key: `main ${URL}`, at: Date.now(), result: { url: URL, title: "T", status: 200, kind: "html", whole: false, fallback: false, markdown: "m".repeat(500), cut: false, downloads: 0, checkPage: false, consentLayer: false, blocked: null } }]);
  main.rates.set("u1", Array.from({ length: FETCH_LIMITS.rate }, () => Date.now()));
  for (const args of [{ url: URL, offset: 100 }, { url: `${URL}other` }]) {
    const e = await failure(args);
    assert.ok(e instanceof FetchRefusal && e.message === `Not fetched (unavailable): ${UNREAD_FETCH_TEXT}`, `${JSON.stringify(args)}: ${String(e)}`);
  }
  const lines = x.logs.filter((l) => l.startsWith("page-fetch: scope u1,"));
  assert.ok(lines.length === 1 && lines[0].includes("result refused"), `only the refusal of step 1 has a log line: ${lines.join("\n")}`);
});

test("the cap: with every running profile in use, another repo's use gets C11's refusal at once with Retry-After: 60 and starts no Chrome; the operator's sentence names it", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 1 });
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    await x.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
    const b1 = await raw(x.url("b1"));
      assert.deepEqual([b1.status, b1.body, b1.headers?.["retry-after"]], [503, CAP_TEXT, "60"]);
    assert.equal(x.onProfile(x.profileOf(B)), undefined, "no Chrome of B");
    assert.ok(x.onProfile(x.profileOf(A)), "A's Chrome runs on");
    assert.ok((x.state.status() as any).operator_text.includes(V.texts.operatorCap.replace("<key>", B).replace("<count>", "1").replace("<max>", "1")));
  } finally { await a1.close().catch(() => {}); }
});

// C12, the status with repo profiles: a cause of the whole box gives `failed closed`. Each use of a repo profile checks
// the causes (a CDP connection, an MCP tool call), also while its Chrome runs, and the first detection stops each running
// profile's Chrome; the state ends when the cause is gone.
test("a cause of the whole box: <state>/profiles/ not the service user's with mode 0700, or a socket folder that takes no new socket, gives failed closed with C12's agent text and the cause in operator_text; the running profile's Chrome stops with its stopped failed_closed after the event failed_closed on; a CDP connection and an MCP tool call get the 503 of a failed start with the cause and start no Chrome; once the cause is gone the state is ready, failed_closed off goes once, and a use starts the profile", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 120_000 }, async (t) => {
  // The MCP port's reader, as in the PageFetch test: a made-up root above this process.
  const ROOT = { pid: 900_001, start: 1 };
  const real = procReader();
  const reader: McpReader = {
    tcp: () => real.tcp(), holders: (i) => real.holders(i), cgroup: () => null,
    proc: (pid) => {
      if (pid === ROOT.pid) return { ppid: 1, start: ROOT.start, state: "S" };
      const p = real.proc(pid);
      return p && pid === process.pid ? { ...p, ppid: ROOT.pid } : p;
    },
  };
  const x = await svc(t, { features: ["scopes", RECEIVER_REPO_SCOPES, FETCH_FEATURE], mcp: { listen: { port: 0 }, port: { reader } }, pageFetch: { admit: (u) => u.hostname === "pages.example.test" } });
  await x.config({ max_profiles: 4 });
  const token = "abt1_" + Buffer.from("test, not a token: a1", "latin1").toString("base64url");
  await x.sessions([item("a1", "acme/web", [ROOT], { mcp_token: createHash("sha256").update(token, "latin1").digest("hex") })]);
  const ticketUrl = () => `${x.url("a1")}?ticket=${x.mcp!.tickets.mint("a1")}`;
  const port = x.mcp!.mcpPort!.port;
  const init = await mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } }).done;
  assert.equal(init.status, 200, init.text);
  await mcpPost(port, "a1", token, { jsonrpc: "2.0", method: "notifications/initialized" }, init.sid!).done;
  // A ready profile with an open connection.
  const first = await CDPConnection.connect(ticketUrl(), 60_000);
  t.after(() => first.close().catch(() => {}));
  assert.ok(x.onProfile(x.profileOf(A)), "A's Chrome runs");
  assert.equal((x.state.status() as any).state, "ready");
  const folder = join(x.w.paths.state, "profiles");
  const causes: [string, () => void, () => void][] = [
    ["the folder profiles in the state folder is not the service user's with mode 0700", () => chmodSync(folder, 0o755), () => chmodSync(folder, 0o700)],
    ["the folder of link.sock takes no new socket (EACCES)", () => chmodSync(x.dir, 0o500), () => chmodSync(x.dir, 0o700)],
  ];
  const boxEvents = (from: number) => x.events.slice(from).filter((e) => e.ev === "failed_closed" || (e.ev === "stopped" && e.reason === "failed_closed"));
  for (const [cause, make, mend] of causes) {
    const from = x.events.length;
    make();
    try {
      const use = await raw(ticketUrl());
      assert.deepEqual([use.status, use.body], [503, `The agent browser could not get ready: ${cause}.`], `${cause}: a CDP connection`);
      await until(() => !x.onProfile(x.profileOf(A)), `${cause}: the stop of the running Chrome`, 20_000);
      await until(() => boxEvents(from).length === 2, `${cause}: the events`, 20_000);
      assert.deepEqual(boxEvents(from), [{ t: "ev", ev: "failed_closed", state: "on" }, { t: "ev", ev: "stopped", reason: "failed_closed", profile: A }], `${cause}: the state's start, and the stop of the running profile`);
      const st = x.state.status() as any;
      assert.equal(st.state, "failed closed", cause);
      assert.ok(st.agent_text.startsWith(V.texts.boxFailed), st.agent_text);
      assert.ok(st.operator_text.includes(cause), st.operator_text);
      const call = await mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://pages.example.test/" } } }, init.sid!).done;
      assert.deepEqual([call.status, call.text], [503, `The agent browser could not get ready: ${cause}.`], `${cause}: an MCP tool call`);
      assert.equal(x.onProfile(x.profileOf(A)), undefined, "no profile starts");
    } finally { mend(); }
    assert.equal((x.state.status() as any).state, "ready", `${cause}: it ends when the cause is gone`);
    assert.deepEqual(boxEvents(from).slice(2), [{ t: "ev", ev: "failed_closed", state: "off" }], `${cause}: one off, and no repeat while the state held`);
    const again = await CDPConnection.connect(ticketUrl(), 60_000);
    await again.close();
    assert.ok(x.onProfile(x.profileOf(A)), `${cause}: the next use starts the profile`);
  }
});

// C12, a cause of the whole box: a tool call that waits for a profile's start gets the cause when the cause's first
// detection stops that start, as a CDP connection does.
test("an MCP tool call that waits for a profile's start gets the 503 of a failed start with the cause when a cause of the whole box stops that start", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 120_000 }, async (t) => {
  const ROOT = { pid: 900_001, start: 1 };
  const real = procReader();
  const reader: McpReader = {
    tcp: () => real.tcp(), holders: (i) => real.holders(i), cgroup: () => null,
    proc: (pid) => {
      if (pid === ROOT.pid) return { ppid: 1, start: ROOT.start, state: "S" };
      const p = real.proc(pid);
      return p && pid === process.pid ? { ...p, ppid: ROOT.pid } : p;
    },
  };
  const noShim = new Set([A]);
  const x = await svc(t, { features: ["scopes", RECEIVER_REPO_SCOPES, FETCH_FEATURE], mcp: { listen: { port: 0 }, port: { reader } }, pageFetch: { admit: (u) => u.hostname === "pages.example.test" }, noShim });
  await x.config({ max_profiles: 4 });
  const token = "abt1_" + Buffer.from("test, not a token: a1", "latin1").toString("base64url");
  await x.sessions([item("a1", "acme/web", [ROOT], { mcp_token: createHash("sha256").update(token, "latin1").digest("hex") })]);
  const port = x.mcp!.mcpPort!.port;
  const init = await mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } }).done;
  assert.equal(init.status, 200, init.text);
  await mcpPost(port, "a1", token, { jsonrpc: "2.0", method: "notifications/initialized" }, init.sid!).done;
  const call = mcpPost(port, "a1", token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://pages.example.test/" } } }, init.sid!).done;
  await until(() => !!x.onProfile(x.profileOf(A)), "the start's Chrome, which waits for its receiver", 20_000);
  const folder = join(x.w.paths.state, "profiles"), cause = "the folder profiles in the state folder is not the service user's with mode 0700";
  chmodSync(folder, 0o755);
  try {
    assert.equal((x.state.status() as any).state, "failed closed");
    const r = await call;
    assert.deepEqual([r.status, r.text], [503, `The agent browser could not get ready: ${cause}.`]);
  } finally { chmodSync(folder, 0o700); }
});

// C12, the event failed_closed: each config runs the check, so a config that stops or starts the uses moves the state
// with its own answer, not at the next 15 s check.
test("the box's failed closed state follows each config at once: with a cause held, a config that starts the uses gives on, and enabled false, control false and the switch to the shared profile each give off with no 15 s wait", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const folder = join(x.w.paths.state, "profiles");
  mkdirSync(folder, { mode: 0o700 });
  chmodSync(folder, 0o755);
  const states = () => x.events.filter((e) => e.ev === "failed_closed").map((e) => e.state);
  await x.config({ max_profiles: 4, enabled: false });
  assert.deepEqual(states(), [], "no uses: no failed closed state");
  const steps: [Record<string, unknown>, string[]][] = [
    [{ max_profiles: 4 }, ["on"]], [{ max_profiles: 4, enabled: false }, ["on", "off"]],
    [{ max_profiles: 4 }, ["on", "off", "on"]], [{ max_profiles: 4, control: false }, ["on", "off", "on", "off"]],
    [{ max_profiles: 4 }, ["on", "off", "on", "off", "on"]], [{}, ["on", "off", "on", "off", "on", "off"]],
  ];
  for (const [keys, want] of steps) {
    await x.config(keys);
    assert.deepEqual(states(), want, `config ${JSON.stringify(keys)}`);
  }
  assert.equal((x.state.status() as any).state, "off", "the shared profile with no Chrome");
});

// C12, the event failed_closed: a daemon that connects while the state holds (a restart, a reconnect) learns it from
// its own connection; no other connection gets a repeat.
test("a control-door connection that opens while the box's failed closed state holds gets failed_closed on once, after its hello, and the other connection no repeat; with no cause a new connection gets none", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const folder = join(x.w.paths.state, "profiles");
  mkdirSync(folder, { mode: 0o700 });
  await x.config({ max_profiles: 4 });
  chmodSync(folder, 0o755);
  assert.equal((x.state.status() as any).state, "failed closed");
  const door = await ControlDoor.open({ path: join(x.dir, "door.sock"), handler: x.state, log: () => {}, admit: async () => ({ ok: true }) });
  const clients: Awaited<ReturnType<typeof daemonClient>>[] = [];
  const open = async () => {
    const c = await daemonClient(door.path);
    clients.push(c);
    await c.next();
    c.send(DAEMON_HELLO);
    c.send({ t: "req", id: "st", op: "status", by: DAEMON });
    await c.answer("st");
    return c;
  };
  const marks = (c: { lines: any[] }) => c.lines.filter((l) => l.t === "ev" && l.ev === "failed_closed").map((l) => l.state);
  try {
    const first = await open();
    assert.equal(first.lines[0].t, "hello");
    assert.deepEqual(marks(first), ["on"], "on once, after the hello");
    assert.ok(first.lines.findIndex((l) => l.ev === "failed_closed") < first.lines.findIndex((l) => l.t === "res"), "before the answer of its first request");
    const second = await open();
    assert.deepEqual([marks(first), marks(second)], [["on"], ["on"]], "the new connection's on goes to it alone");
    chmodSync(folder, 0o700);
    assert.equal((x.state.status() as any).state, "ready");
    await until(() => marks(first).length === 2 && marks(second).length === 2, "the off on each connection", 5_000);
    const third = await open();
    assert.deepEqual([marks(first), marks(second), marks(third)], [["on", "off"], ["on", "off"], []]);
  } finally {
    for (const c of clients) c.socket.destroy();
    await door.stop();
  }
});

test("boxCause, a read only: no <state>/profiles/ in a state folder that takes a new folder is no cause, and the read makes none; a state folder that takes none, a file in its place, another owner or mode, and a socket folder that is missing, no folder or not writable are causes; else null", { skip: process.platform !== "linux" || process.getuid?.() === 0 }, () => {
  const dir = tempDir("repo-profiles-box-");
  try {
    const state = join(dir, "state"), sockets = join(dir, "run");
    mkdirSync(state, { mode: 0o700 });
    mkdirSync(sockets, { mode: 0o700 });
    const uid = process.getuid!();
    assert.equal(boxCause(state, sockets, uid), null);
    assert.equal(existsSync(join(state, "profiles")), false, "the read makes no folder");
    chmodSync(state, 0o500);
    try { assert.equal(boxCause(state, sockets, uid), "the folder profiles in the state folder cannot be made (EACCES)"); } finally { chmodSync(state, 0o700); }
    mkdirSync(join(state, "profiles"), { mode: 0o700 });
    assert.equal(boxCause(state, sockets, uid), null);
    assert.equal(boxCause(state, sockets, uid + 1), "the folder profiles in the state folder is not the service user's with mode 0700");
    rmSync(join(state, "profiles"), { recursive: true });
    writeFileSync(join(state, "profiles"), "");
    assert.equal(boxCause(state, sockets, uid), "the folder profiles in the state folder cannot be made (another file is in its place)");
    rmSync(join(state, "profiles"));
    assert.equal(boxCause(join(dir, "none", "state"), sockets, uid), "the folder profiles in the state folder cannot be made (ENOENT)");
    assert.equal(boxCause(state, join(dir, "gone"), uid), "the folder of link.sock takes no new socket (ENOENT)");
    writeFileSync(join(dir, "file"), "");
    assert.equal(boxCause(state, join(dir, "file"), uid), "the folder of link.sock takes no new socket (ENOTDIR)");
    chmodSync(sockets, 0o500);
    assert.equal(boxCause(state, sockets, uid), "the folder of link.sock takes no new socket (EACCES)");
    chmodSync(sockets, 0o700);
    assert.equal(boxCause(state, sockets, uid), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// C11, the repo profiles (the input stage): each profile's model has its own X pointer, on its own display. The model's
// probe at each link up (daemon.pointerAt) reaches a stand-in xdotool with only that profile's DISPLAY and XAUTHORITY.
test("the X pointer of each profile: the model's daemon.pointerAt runs xdotool on that profile's own display and X auth file only, so the pointer paths are on in each profile with its display's size; no call goes to another profile's display", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const tools = tempDir("repo-profiles-xdo-");
  t.after(() => rmSync(tools, { recursive: true, force: true }));
  const calls = join(tools, "calls");
  const xdotool = join(tools, "xdotool");
  writeFileSync(xdotool, `#!/bin/sh\necho "$DISPLAY $XAUTHORITY $1" >> ${calls}\n[ "$1" = "-" ] && cat > /dev/null\necho "x:12 y:34 screen:0 window:1"\n`, { mode: 0o755 });
  const x = await svc(t, { xdotool });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web"), item("b1", "other/tool", GONE)]);
  const conns: CDPConnection[] = [];
  try {
    conns.push(await CDPConnection.connect(x.url("a1"), 60_000));
    await x.sessions([item("a1", "acme/web", GONE), item("b1", "other/tool")]);
    conns.push(await CDPConnection.connect(x.url("b1"), 60_000));
    const seen = new Map<string, { display: string; xauth: string }>();
    for (const key of [A, B]) {
      const d = x.profiles!.kit(key)!.chrome.xDisplay()!;
      seen.set(key, { display: `:${d.display}`, xauth: d.xauth });
      await until(() => x.agent.relay.profileModel(key)!.pointerState().paths === "on", `the pointer paths of ${key}`, 20_000);
      assert.deepEqual(x.agent.relay.profileModel(key)!.pointerState().display, { width: d.size[0], height: d.size[1] }, key);
    }
    assert.notEqual(seen.get(A)!.display, seen.get(B)!.display, "two displays");
    const lines = readFileSync(calls, "utf8").trim().split("\n").map((l) => l.split(" "));
    const own = new Set([...seen.values()].map((v) => `${v.display} ${v.xauth}`));
    for (const [display, xauth, op] of lines) assert.ok(own.has(`${display} ${xauth}`) && op === "getmouselocation", `${display} ${xauth} ${op}`);
    for (const v of seen.values()) assert.ok(lines.some(([d, a]) => d === v.display && a === v.xauth), `a read on ${v.display}`);
    assert.equal(x.agent.relay.model.pointerState().paths, "unknown", "the main model has no pointer read");
    // The input lock and the clipboard of each profile's stage are its own.
    const [ma, mb, main] = [x.agent.relay.profileModel(A)!, x.agent.relay.profileModel(B)!, x.agent.relay.model];
    assert.ok(ma.stageLock && mb.stageLock && ma.stageLock !== mb.stageLock && ma.stageLock !== main.stageLock && mb.stageLock !== main.stageLock, "an input lock for each profile");
    assert.ok(ma.stageClipboard && mb.stageClipboard && ma.stageClipboard !== mb.stageClipboard, "a clipboard for each profile");
  } finally { for (const c of conns) await c.close().catch(() => {}); }
});

// C11, the repo profiles: a scope of a repo profile keeps the card payment, and its checks 1, 5 and 6 read that scope's
// profile model (the shared model is not ready here: no shared Chrome runs).
test("the card payment of a repo profile's scope: check 1 reads the profile's model, check 5 its list \"*\" (a public host passes, localhost does not), check 6 its tabs; a request goes on to the store's check", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { payAct: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    await a1.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
    const pay = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p).pay;
    const world = pay.o.world;
    assert.notEqual(x.agent.relay.model.notReady(), null, "the shared model is not ready");
    assert.equal(world.notReady("a1"), null, "check 1: the profile's model");
    assert.equal(world.covers("a1", "shop.example.com"), true, "check 5: a public host of the class");
    assert.equal(world.covers("a1", "localhost"), false);
    for (const end = Date.now() + 10_000; (await world.tabs("a1")).length !== 1;) { assert.ok(Date.now() < end, "the scope's tab"); await new Promise((r) => setTimeout(r, 20)); }
    const read = await world.tabs("a1");
    assert.ok(read.every((t: { read?: unknown }) => typeof t.read === "object"), "each tab has the service's key of the read");
    assert.deepEqual(read.map(({ read: _key, ...t }: { read?: unknown }) => t), await x.agent.relay.profileModel(A)!.actPort().tabs("a1"), "check 6: the profile's tabs");
    assert.deepEqual(await x.agent.relay.model.actPort().tabs("a1"), [], "the shared model has none");
    const r = await pay.open({ card: "travel", origin: "https://shop.example.com", amount: "1.00", currency: "USD", description: "a test" }, { scope: "a1", admission: "local" });
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.locked], "past check 1 to the store's check");
  } finally { await a1.close().catch(() => {}); }
});

// C11, one Chrome for each profile: the service's routing of a payment (payOf, payBound). A repo scope's preparation runs
// on its profile's model and receiver, its act on the kit of its preparation (a move of the scope to another repo stops
// it), and one checkout at a time holds across a repo scope and the shared scope.
test("the card payment's routing in the service: a repo scope's preparation goes to its profile's receiver, the shared scope's preparation waits for the box's checkout turn, and the act runs on the profile of the preparation; after the scope moved to another repo the act stops with the lost window's text before it opens the card", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { payAct: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  t.after(() => a1.close().catch(() => {}));
  await a1.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
  const o = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p).pay.o;
  let tabs: { id: number; url: string }[] = [];
  for (const end = Date.now() + 10_000; (tabs = await o.world.tabs("a1")).length !== 1;) { assert.ok(Date.now() < end, "the scope's tab"); await new Promise((r) => setTimeout(r, 20)); }
  const view = { id: "0123456789abcdef", scope: "a1", origin: "https://shop.example.com", amount: "1.00", currency: "USD", card: "travel", description: "a test", button: null, tab: { id: tabs[0].id, url: tabs[0].url } };
  const card = () => ({ number: Buffer.from("4242424242424242"), expiry: Buffer.from("1230") });
  // A's receiver holds each bridge request until the gate opens: the repo scope's preparation holds the checkout.
  const aShim = x.shim(A)!;
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const mark = aShim.fr.requests.length;
  aShim.fr.op = async () => { await gate; return undefined; };
  const order: string[] = [];
  const repo = o.prepare(view, card(), new AbortController().signal).then((r: any) => { order.push("repo"); return r; });
  await until(() => aShim.fr.requests.slice(mark).some((q) => JSON.stringify(q.args).includes(String(view.tab.id))), "the preparation's request to A's receiver", 10_000);
  // A scope with no session of the last set_sessions is no repo profile's: the shared kit, whose model has no link here.
  const shared = o.prepare({ ...view, id: "fedcba9876543210", scope: "s9" }, card(), new AbortController().signal).then((r: any) => { order.push("shared"); return r; });
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual(order, [], "the shared scope's checkout waits for the box's turn");
  aShim.fr.op = () => undefined;
  open();
  const [r1, r2] = await Promise.all([repo, shared]);
  assert.deepEqual(order, ["repo", "shared"], "one checkout at a time for the whole box");
  assert.ok("stop" in r1 && "stop" in r2, JSON.stringify([r1, r2]));
  assert.equal(x.shims.get("main"), undefined, "no shared Chrome: the repo scope's preparation used A's receiver only");
  const listeners = (m: any) => (m.actListeners as Set<unknown>).size;
  const ma = x.agent.relay.profileModel(A)!, main = x.agent.relay.model;
  const base = [listeners(ma), listeners(main)];
  const act = async () => {
    let seen: number[] | null = null;
    const end = await o.act({
      request: view, prepared: new PayActWindow({ model: ma.actPort() } as any, {} as any, view, new AbortController().signal), order: "made-up", approval: { at: 0, until: 0 },
      openCard: () => { seen = [listeners(ma), listeners(main)]; return { stop: "a made-up stop" }; }, keepUnknown: () => false, pay: () => {}, signal: new AbortController().signal,
    });
    return [end.state, end.text, seen];
  };
  assert.deepEqual(await act(), ["stopped", "a made-up stop", [base[0] + 1, base[1]]], "the act listens on A's model, not the shared one");
  await x.sessions([item("a1", "other/tool")]);
  assert.deepEqual(await act(), ["stopped", PAY_TEXT.lostBefore, null], "after the move the act stops before it opens the card");
});

// C11, one Chrome for each profile: the payment runs in the Chrome of the scope's profile, and a tab id and a link number
// are each of one model.
test("the card payment of a scope that moves to another repo between check 6 and the preparation stops with the lost window's text, and no op of the preparation reaches profile A or the new profile", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { payAct: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  t.after(() => a1.close().catch(() => {}));
  await a1.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
  const o = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p).pay.o;
  let tabs: { id: number; url: string; link: number }[] = [];
  for (const end = Date.now() + 10_000; (tabs = await o.world.tabs("a1")).length !== 1;) { assert.ok(Date.now() < end, "the scope's tab"); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(tabs[0].link, x.agent.relay.profileModel(A)!.actPort().link(), "check 6 reads A's model");
  const view = { id: "0123456789abcdef", scope: "a1", origin: "https://shop.example.com", amount: "1.00", currency: "USD", card: "travel", description: "a test", button: null, tab: tabs[0] };
  const card = () => ({ number: Buffer.from("4242424242424242"), expiry: Buffer.from("1230") });
  const ofPrep = (key: string, from: number) => (x.shim(key)?.fr.requests ?? []).slice(from).filter((q) =>
    (q.op === "windows.create" && q.args[2] === "act") || (q.op === "debugger.sendCommand" && q.args[0]?.tabId === view.tab.id && q.args[1] === "Page.getFrameTree"));
  const before = x.shim(A)!.fr.requests.length;
  assert.ok("stop" in (await o.prepare({ ...view, id: "fedcba9876543210" }, card(), new AbortController().signal)));
  assert.ok(ofPrep(A, before).length > 0, "before the move the preparation goes to A's receiver");
  await x.sessions([item("a1", "other/tool")]);
  const marks = { [A]: x.shim(A)?.fr.requests.length ?? 0, [B]: x.shim(B)?.fr.requests.length ?? 0 };
  assert.deepEqual(await o.prepare(view, card(), new AbortController().signal), { stop: PAY_TEXT.lostBefore });
  assert.deepEqual([ofPrep(A, marks[A]), ofPrep(B, marks[B])], [[], []], "no op of the preparation on A or on the new profile");
});

// C11, one Chrome for each profile, and check 8: the box's checkout turn waits up to 60 s.
test("the card payment of a scope that moves to another repo while its preparation waits for the box's checkout turn stops with the lost window's text, and no op of the preparation reaches profile A after the move", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { payAct: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  t.after(() => a1.close().catch(() => {}));
  for (let i = 0; i < 2; i++) await a1.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
  const o = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p).pay.o;
  let tabs: { id: number; url: string; link: number }[] = [];
  for (const end = Date.now() + 10_000; (tabs = await o.world.tabs("a1")).length !== 2;) { assert.ok(Date.now() < end, "the scope's tabs"); await new Promise((r) => setTimeout(r, 20)); }
  const base = { scope: "a1", origin: "https://shop.example.com", amount: "1.00", currency: "USD", card: "travel", description: "a test", button: null };
  const view = { ...base, id: "0123456789abcdef", tab: tabs[0] }, holder = { ...base, id: "fedcba9876543210", tab: tabs[1] };
  const card = () => ({ number: Buffer.from("4242424242424242"), expiry: Buffer.from("1230") });
  const aShim = x.shim(A)!;
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  let held = false;
  aShim.fr.op = async ({ op, args }) => {
    if (op === "debugger.sendCommand" && args[0]?.tabId === holder.tab.id && args[1] === "Page.getFrameTree") { held = true; await gate; }
    return undefined;
  };
  const first = o.prepare(holder, card(), new AbortController().signal);
  await until(() => held, "the first preparation holds the checkout turn", 10_000);
  let settled = false;
  const late = o.prepare(view, card(), new AbortController().signal).then((r: any) => { settled = true; return r; });
  await x.sessions([item("a1", "other/tool")]);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(settled, false, "the second preparation waits for the turn");
  const mark = aShim.fr.requests.length;
  open();
  const [r1, r2] = await Promise.all([first, late]);
  assert.ok("stop" in r1, JSON.stringify(r1));
  const ofView = aShim.fr.requests.slice(mark).filter((q) => (q.op === "windows.create" && q.args[2] === "act") || (q.op === "debugger.sendCommand" && q.args[0]?.tabId === view.tab.id));
  assert.deepEqual(ofView, [], "no op of the preparation on A after the move");
  assert.equal(r2.stop, PAY_TEXT.lostBefore, JSON.stringify(r2));
  // A scope of no session of the last set_sessions has the shared kit, whose model has no link here.
  const at = Date.now();
  const r3 = await o.prepare({ ...view, id: "00112233445566aa", scope: "s9", tab: { id: view.tab.id, url: view.tab.url } }, card(), new AbortController().signal);
  assert.ok("stop" in r3 && r3.stop !== PAY_TEXT.busy && Date.now() - at < 10_000, `the stop released the checkout turn: ${JSON.stringify(r3)}`);
});

// C11, one Chrome for each profile: a stop and a new start of a repo profile give its model a new link, and the new
// Chrome gives the tab ids of the old one again.
test("a repo profile's restart between the preparation and the act: the act stops with the lost window's text, and no op of the act reaches the new Chrome, whose tabs and windows have the ids of the old agent tab, act tab and act window", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { payAct: true });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  await a1.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
  const o = (x.state as any).parts.find((p: any) => "pay" in p && "store" in p).pay.o;
  let tabs: { id: number; url: string }[] = [];
  for (const end = Date.now() + 10_000; (tabs = await o.world.tabs("a1")).length !== 1;) { assert.ok(Date.now() < end, "the scope's tab"); await new Promise((r) => setTimeout(r, 20)); }
  const view = { id: "0123456789abcdef", scope: "a1", origin: "https://shop.example.com", amount: "1.00", currency: "USD", card: "travel", description: "a test", button: null, tab: { id: tabs[0].id, url: tabs[0].url } };
  // The service's preparation binds the request to A's kit; here it stops at the fake receiver's page, which has no domain.
  const prep = await o.prepare(view, { number: Buffer.from(TEST_CARDS.visa), expiry: Buffer.from("1234") }, new AbortController().signal);
  assert.ok("stop" in prep, JSON.stringify(prep));
  // The act window of a preparation in A's first Chrome, over A's model.
  const ap = x.agent.relay.profileModel(A)!.actPort();
  const win = await ap.call("windows.create", [{ url: "about:blank", focused: false, incognito: true }, "a1", "act"]);
  ap.hide(win.tabs[0].id);
  const w = new PayActWindow({ model: ap } as any, PAY_ACT_LIMITS, view, new AbortController().signal);
  w.window = win.id; w.tab = win.tabs[0].id; w.frame = `F${w.tab}`;
  const old = x.shim(A)!;
  await a1.close();
  assert.deepEqual(await x.state.handle({ t: "req", id: "sp", op: "stop", by: TOKEN_BY } as any), { data: {} });
  await until(() => ap.notReady() !== null, "the end of A's link", 20_000);
  const a2 = await CDPConnection.connect(x.url("a1"), 60_000);
  t.after(() => a2.close().catch(() => {}));
  await a2.send("Target.createTarget", { url: "https://shop.example.com/checkout" });
  await a2.send("Target.createTarget", { url: "https://shop.example.com/other" });
  const fresh = x.shim(A)!;
  assert.notEqual(fresh, old, "a new Chrome with a new receiver");
  assert.ok(fresh.fr.tabs.has(view.tab.id) && fresh.fr.tabs.has(w.tab!) && fresh.fr.tabs.get(w.tab!)!.windowId === w.window, "the new Chrome's tabs have the old ids");
  const mark = fresh.fr.requests.length;
  const end = await o.act({
    request: view, prepared: w, order: "made-up", approval: { at: 0, until: 0 },
    openCard: () => ({ values: { holder: Buffer.from(TEST_CARD_VALUES.holder), number: Buffer.from(TEST_CARDS.visa), expiry: Buffer.from(TEST_CARD_VALUES.expiry), csc: Buffer.from(TEST_CARD_VALUES.csc), postal: Buffer.from(TEST_CARD_VALUES.postal) } }),
    keepUnknown: () => false, pay: () => {}, signal: new AbortController().signal,
  });
  assert.deepEqual([end.state, end.text], ["stopped", PAY_TEXT.lostBefore]);
  const ofAct = fresh.fr.requests.slice(mark).filter((q) => (q.op === "debugger.sendCommand" && [w.tab, view.tab.id].includes(q.args[0]?.tabId)) || (q.op.startsWith("windows.") && q.args[0] === w.window));
  assert.deepEqual(ofAct, [], "no op of the act on the new link");
});

/**
 * A repo profile's restart for the sign-in act's and PageFetch's tests: the stop of A's Chrome (its link ends), then a new
 * start by a new connection, whose receiver gives its next tab the id `tab`, and a page there that its client holds.
 */
async function restartA(x: Awaited<ReturnType<typeof svc>>, t: { after: (f: () => Promise<void> | void) => void }, a1: CDPConnection, tab: number): Promise<{ shim: Shim; mark: number }> {
  const ap = x.agent.relay.profileModel(A)!.actPort();
  await a1.close();
  assert.deepEqual(await x.state.handle({ t: "req", id: "sp", op: "stop", by: TOKEN_BY } as any), { data: {} });
  await until(() => ap.notReady() !== null, "the end of A's link", 20_000);
  const a2 = await CDPConnection.connect(x.url("a1"), 60_000);
  t.after(() => a2.close().catch(() => {}));
  const fresh = x.shim(A)!;
  (fresh.fr as any).nextTab = tab;
  await a2.send("Target.createTarget", { url: "https://shop.example.com/account" });
  assert.ok(fresh.fr.tabs.has(tab), "the new Chrome's tab has the old tab's id");
  // The mark after the relay's own ops of that page: the act or the fetch waits for this restart, so none of its ops is before it.
  for (let n = -1; n !== fresh.fr.requests.length;) { n = fresh.fr.requests.length; await new Promise((r) => setTimeout(r, 150)); }
  return { shim: fresh, mark: fresh.fr.requests.length };
}
/** The ops of the act's or the fetch's own window and tab that reached a receiver after `mark`. */
const ownOps = (r: { requests: { op: string; args: any[] }[] }, mark: number, window: number, tab: number) => r.requests.slice(mark).filter((q) =>
  (q.op === "debugger.sendCommand" && q.args[0]?.tabId === tab) || (["debugger.attach", "tabs.get"].includes(q.op) && q.args[0] === tab) || (q.op.startsWith("windows.") && q.args[0] === window));

// C11, one Chrome for each profile: a stop and a new start of a repo profile give its model a new link, and the new
// Chrome gives the tab ids of the old one again.
test("a repo profile's restart while the receiver confirms the sign-in act's rules: the act ends `lost` with the lost act tab's text, no op of the act reaches the new Chrome, whose tab has the act tab's id, and the new receiver gets only act_end", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  const ap = x.agent.relay.profileModel(A)!.actPort();
  const old = x.shim(A)!;
  // The act's page in A's first Chrome: the act fakes' world (act window 30, act tab 31) behind the first receiver.
  const world = new ActWorld();
  world.model.listen((ev) => { if (x.shim(A) === old) old.fr.line(ev); });
  old.fr.op = async ({ op, args }) => (["windows.create", "windows.get", "tabs.get", "debugger.attach", "debugger.sendCommand"].includes(op) ? (await world.model.call(op, args).catch((e) => ({ error: (e as Error).message }))) ?? null : undefined);
  const st: { fresh: { shim: Shim; mark: number } | null } = { fresh: null };
  world.rulesAnswer = () => restartA(x, t, a1, 31).then((s) => { st.fresh = s; return { rules: [10, 11, 12, 13, 14, 15] }; });
  const later: string[] = [];
  const act = new SignInAct({
    // The profile's list holds the public class; the act's test origin is a name of the box.
    model: { ...ap, entries: () => ["login.localhost"] },
    receiver: { features: () => world.features, request: (op, body, ms) => (st.fresh ? (later.push(op), Promise.resolve({ closed: 1 })) : world.receiver.request(op, body, ms)) },
    store: world.store, screen: world.screen, move: { move: async () => true }, emit: () => {}, log: () => {}, repoOf: () => "acme/web",
    limits: { busyMs: 1000, outcomeMs: 5000, settleMs: 40, receiverMs: 60_000, queueMs: 200, popupMs: 300 },
  });
  await assert.rejects(act.signIn({ scope: "a1", admission: "local" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "lost" && e.message === `Not signed in: ${ACT_TEXT.lost}`);
  assert.ok(st.fresh, "A restarted");
  assert.deepEqual(ownOps(st.fresh.shim.fr, st.fresh.mark, 30, 31), [], "no op of the act on the new link");
  assert.deepEqual(later, ["act_end"]);
});

test("a repo profile's restart while PageFetch moves its window off the screen: the fetch ends with the lost window's text, no op of the fetch reaches the new Chrome, whose tab has the fetch tab's id, and the new receiver gets only fetch_end", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  const ap = x.agent.relay.profileModel(A)!.actPort();
  const old = x.shim(A)!;
  // The fetch's page in A's first Chrome: the fetch fakes' world (fetch window 50, fetch tab 51) behind the first receiver.
  const world = new FetchWorld();
  (world as any).emit = (ev: Record<string, any>) => { if (x.shim(A) !== old) return; const { ev: name, ...fields } = ev; old.fr.emit(name, fields); };
  old.fr.op = async ({ op, args }) => (["windows.create", "windows.get", "debugger.attach", "debugger.sendCommand"].includes(op) ? (await world.model().call(op, args).catch((e) => ({ error: (e as Error).message }))) ?? null : undefined);
  const st: { fresh: { shim: Shim; mark: number } | null } = { fresh: null };
  const later: string[] = [];
  const f = new PageFetch({
    model: ap, receiver: { features: () => world.features, request: (op) => (st.fresh ? (later.push(op), Promise.resolve({ closed: 1 })) : world.receiver().request(op)) }, lock: new WindowLock(), log: () => {},
    screen: { size: () => ({ width: 1280, height: 800 }), moveOff: async () => { st.fresh ??= await restartA(x, t, a1, 51); return 1; } },
    resolve: async () => ["203.0.113.10"], bundle: () => FAKE_BUNDLE,
    limits: { readyMs: 3000, wholeMs: 60_000, settleMs: 40, quietMs: 10, endMs: 2000, receiverMs: 1000, moveMs: 1000, goneMs: 150 },
  });
  const e = await f.fetch({ scope: "a1", admission: "local" }, { url: "https://pages.example.test/docs/a-page" }).then(() => null, (x) => x);
  assert.ok(e instanceof FetchRefusal, String(e));
  assert.equal(e.message, "Not fetched (unavailable): The agent browser lost its fetch window before the page was ready.");
  assert.ok(st.fresh, "A restarted");
  assert.deepEqual(ownOps(st.fresh.shim.fr, st.fresh.mark, 50, 51), [], "no op of the fetch on the new link");
  assert.deepEqual(later, ["fetch_end"]);
});

// C11, the repo profiles: a repo profile's address proxy on Linux takes the addresses of its list (`listed`), read at each
// connection: a CONNECT to a listed loopback literal passes to a local server, an unlisted one is refused.
test("a repo profile's address proxy on Linux passes an IP literal of its list's addresses (also loopback), read at each connection, and refuses one that the list does not hold or while a live session of the profile is marked", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const { createServer } = await import("node:net");
  const server = createServer((c) => { c.on("error", () => {}); c.end("hello"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const local = (server.address() as { port: number }).port;
  const x = await svc(t);
  writeFileSync(join(x.dir, "lists", `${A}.json`), JSON.stringify({ allow: [], addresses: ["127.0.0.1"], repo: "acme/web" }));
  await x.config({ max_profiles: 4 });
  await x.sessions([item("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  await a1.close();
  const flag = x.onProfile(x.profileOf(A))!.argv.find((a) => a.startsWith("--proxy-server=socks5://127.0.0.1:"))!;
  const port = Number(flag.slice(flag.lastIndexOf(":") + 1));
  const via = (ip: number[]) => new Promise<number[]>((resolve) => {
    const s = connect(port, "127.0.0.1");
    let got = Buffer.alloc(0);
    s.on("error", () => resolve([...got]));
    const timer = setTimeout(() => s.destroy(), 10_000);
    s.on("data", (d: Buffer) => { got = Buffer.concat([got, d]); });
    s.on("close", () => { clearTimeout(timer); resolve([...got]); });
    s.once("connect", () => s.write(Buffer.from([5, 1, 0, 5, 1, 0, 1, ...ip, local >> 8, local & 255])));
  });
  const ok = await via([127, 0, 0, 1]);
  assert.deepEqual(ok.slice(0, 4), [5, 0, 5, 0], `the listed literal passes: ${ok}`);
  assert.equal(Buffer.from(ok.slice(12)).toString(), "hello");
  const no = await via([127, 0, 0, 2]);
  assert.deepEqual(no.slice(0, 4), [5, 0, 5, 2], `an unlisted loopback literal is refused: ${no}`);
  // C12, the mark: a live marked session of the profile takes the listed address from the whole profile's proxy at once,
  // and its end gives it back.
  await x.sessions([item("a1", "acme/web"), item("m1", "acme/web", GONE, { addresses: false })]);
  const marked = await via([127, 0, 0, 1]);
  assert.deepEqual(marked.slice(0, 4), [5, 0, 5, 2], `with a marked session of the profile the listed literal is refused: ${marked}`);
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "m1" } as any);
  const back = await via([127, 0, 0, 1]);
  assert.deepEqual(back.slice(0, 4), [5, 0, 5, 0], `after the marked session's end it passes again: ${back}`);
  writeFileSync(join(x.dir, "lists", `${A}.json`), JSON.stringify({ allow: [], repo: "acme/web" }));
  const gone = await via([127, 0, 0, 1]);
  assert.deepEqual(gone.slice(0, 4), [5, 0, 5, 2], `the list change applies at the next connection: ${gone}`);
  assert.ok(x.logs.includes(`profile ${A}: the address proxy refused a connection to an IPv4 address: it is a loopback address`), x.logs.filter((l) => l.includes("address proxy")).join("\n"));
});

// C12, the mark: the service cannot build the Mac kit on Linux, so the source holds both call sites of the profiles' proxy
// to stage 1c's profileAddresses (none while a live session of the profile is marked), and none to listAddresses.
test("the service's proxy wiring reads the profile's addresses with the mark: the Linux proxy's listed and the Mac kit's addresses call profileAddresses, and no call site reads listAddresses", () => {
  const src = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  const count = (s: string) => src.split(s).length - 1;
  const block = (from: string, to: string) => { const i = src.indexOf(from); assert.ok(i >= 0, from); return src.slice(i, src.indexOf(to, i)); };
  const linux = block("proxy: new AddressProxy({ log: o.log, prefix: `profile ${key}`", "\n");
  assert.ok(linux.includes("listed: (address: string) => lists.profileAddresses(key).includes(address)"), `the Linux proxy's listed: ${linux}`);
  const mac = block("macProfileKit({", "}) : null;");
  assert.ok(mac.includes("addresses: (key) => lists.profileAddresses(key),"), "the Mac kit's addresses");
  assert.equal(count("lists.listAddresses("), 0, "no call site of listAddresses");
});
