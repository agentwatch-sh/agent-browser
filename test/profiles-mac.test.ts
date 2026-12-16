// The repo profiles in the Mac's service (C12, the repo profiles on the Mac; the Mac profiles design, sections 5.1 to 5.8),
// with fakes (no Mac here): the kit of mac-kit.ts through part 1's registry and RepoProfilesPart, the world of
// test/fake-unit-world.ts, a fake `open`, fake shims on the profiles' real link sockets, a fake Time Machine. Nothing runs
// open, osascript, tmutil or a Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { blanketPaths, BlanketChrome, type BlanketProxy } from "../src/service/blanket/chrome.ts";
import { SharedPackageFolder } from "../src/service/blanket/package-folder.ts";
import { BlanketPart, type BlanketPort } from "../src/service/blanket/part.ts";
import { BlanketTemplate, TEMPLATE_START, TEMPLATE_TEXT } from "../src/service/blanket/template.ts";
import type { TimeMachine } from "../src/service/jobs/store.ts";
import { WHY } from "../src/service/link/peer.ts";
import { AGENT_VERSION, RECEIVER_ID } from "../src/service/package/pins.ts";
import { sessionFiles, sweepProfiles } from "../src/service/profiles/chrome.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import { MAC_FOLDER_RETRY_MS, MAC_FOLDER_TEXT, macProfileKit, MacProfilesFolder, type MacKit, type MacKitOptions } from "../src/service/profiles/mac-kit.ts";
import { PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_LATE_MS, PROFILE_SESSION_SET_MS_MAC, PROGRAM_KEEP_SHUTDOWN_MS_MAC, RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT, Profiles } from "../src/service/profiles/registry.ts";
import { ProfileSeeds, readSeedFile, readShared, type CdpCookie, type SeedTarget } from "../src/service/profiles/seed.ts";
import { sessionCookieCalls, SESSION_COOKIES_FEATURE } from "../src/service/profiles/session-cookies.ts";
import { BOX_FAILED_TEXT, boxCause, boxFailedOperator, RepoProfilesPart, type LocalScope } from "../src/service/profiles/wiring.ts";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import { remoteRefusedText, Stage1a } from "../src/service/service.ts";
import type { HeldAnswer } from "../src/service/starts-held.ts";
import { AGENTS_FILE } from "../src/watchback.ts";
import { BLANKET_PACKAGE_FOLDER, GiveBackSet, type MacStart } from "../src/service/unit/mac-chrome.ts";
import { UnitPart, useFailed } from "../src/service/unit/part.ts";
import { Owner } from "../src/service/unit/owner.ts";
import { stateFolderRefusal, stopAll } from "../src/service/unit/stop-all.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { FakeTools, World } from "./fake-unit-world.ts";

const APP = "/Applications/Google Chrome.app";
const VERSION = "158.0.8127.37";
const CONFIG = { enabled: true, chromeBin: "", chromeArgs: ["--force-dark-mode"], displaySize: "1280x900", lang: "en-US", timezone: "" };
const A = "acme.web", C = "other.tool", D = "third.repo", E = "fourth.repo";
const SHIM_PID = 4242;
const BY = { kind: "operator", user: "ann", via: "web" };
const QUIET: HeldAnswer = { text: "The agent browser starts no browser in a quiet window; try again later.", retryAfter: 60 };
const waitFor = async (f: () => boolean, what: string) => {
  const end = Date.now() + 10_000;
  while (!f()) { if (Date.now() > end) throw new Error(`waited too long for ${what}`); await new Promise((r) => setTimeout(r, 5)); }
};

/** Chrome's write of the receiver's load into a profile (the operator's Load unpacked and 'Allow in Incognito'). */
function writeLoad(profile: string, pkg: string, mark = "CD"): void {
  mkdirSync(join(profile, "Default"), { recursive: true });
  const secure = { extensions: { settings: { [RECEIVER_ID]: { path: pkg, location: 4, incognito: true } }, ui: { developer_mode: true } }, protection: { super_mac: mark } };
  writeFileSync(join(profile, "Default", "Secure Preferences"), JSON.stringify(secure));
}

class FakeTm implements TimeMachine {
  readonly excluded = new Set<string>();
  readonly calls: string[] = [];
  fail: string | null = null;
  async isExcluded(folder: string) { this.calls.push("isexcluded"); if (this.fail) throw new Error(this.fail); return this.excluded.has(folder); }
  async addExclusion(folder: string) { this.calls.push("addexclusion"); if (this.fail) throw new Error(this.fail); this.excluded.add(folder); }
}

/** A Time Machine whose tmutil runs end only at release(): on a Mac a first run can take seconds (its limit is 30 s). */
class SlowTm extends FakeTm {
  hold = true;
  private readonly waiting: (() => void)[] = [];
  private async turn(): Promise<void> { if (this.hold) await new Promise<void>((r) => this.waiting.push(r)); }
  override async isExcluded(folder: string) { this.calls.push("isexcluded"); await this.turn(); return this.excluded.has(folder); }
  override async addExclusion(folder: string) { this.calls.push("addexclusion"); await this.turn(); this.excluded.add(folder); }
  release(): void { this.hold = false; for (const r of this.waiting.splice(0)) r(); }
}

/** A request of channel main that a shim got: its op, the scopes of a set_scopes, the domain and cookie names of an import. */
type Seen = { op: string; scopes?: string[]; domain?: string; cookies?: string[] };

/** A receiver on a profile's link socket: its hello lists repo_scopes, and each request of channel main gets ok. */
function shim(path: string, seen: Seen[] = []): Socket {
  const s = connect(path);
  s.on("error", () => {});
  let buf = "";
  const open = new Map<string, Buffer[]>();
  s.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const p = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (p.ch === "bridge" || p.b64 === undefined) continue;
      const key = String(p.id);
      const parts = open.get(key) ?? []; parts.push(Buffer.from(p.b64, "base64")); open.set(key, parts);
      if (parts.length < p.n) continue;
      open.delete(key);
      const q = JSON.parse(Buffer.concat(parts).toString("utf8"));
      seen.push(q.op === "set_scopes" ? { op: q.op, scopes: Object.keys(q.scopes ?? {}) } : q.op === "import" ? { op: q.op, domain: q.state.domain, cookies: q.state.cookies.map((c: CdpCookie) => c.name) } : { op: q.op });
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "import" ? { cookies_set: q.state.cookies.length, errors: [] } : {};
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data })}\n`);
    }
  });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: AGENT_VERSION, channels: ["main"], features: ["scopes", RECEIVER_REPO_SCOPES] })}\n`));
  return s;
}

class BlanketFakePort implements BlanketPort {
  attach(_e: ReceiverEvents) {}
  isUp() { return false; }
  features() { return new Set<string>(); }
  async request(): Promise<Record<string, unknown>> { return {}; }
  allowlist(_l: AllowlistLine) {}
  endScope() {}
}

class FakeProxy implements BlanketProxy {
  private on = false;
  async start() { this.on = true; return 41_000; }
  async stop() { this.on = false; }
  listening() { return this.on; }
}

type Rig = Awaited<ReturnType<typeof rig>>;

/** The shared profile's cookies: two of example.com (host-only and domain), one of a host under it, one of another site. */
const SHARED: CdpCookie[] = [
  { name: "host", value: "v1", domain: "example.com", path: "/", secure: true, session: true },
  { name: "dom", value: "v2", domain: ".example.com", path: "/", expires: 2_000_000_000 },
  { name: "login", value: "v3", domain: "login.example.com", path: "/" },
  { name: "other", value: "v4", domain: "other.example.org", path: "/" },
];

/**
 * `seed`: a real ProfileSeeds whose copy's Chrome is the unit part's shared profile Chrome (as the service's), its
 * receiver a fake whose private window needs the 'Allow in Incognito' in the shared profile's Secure Preferences; the
 * read waits for `gate` while that Chrome runs. The unit part is in the stage, with its loops.
 */
async function rig(t: { after: (f: () => Promise<void> | void) => void }, o: { ready?: boolean; tm?: FakeTm; max?: number; noShim?: boolean; seed?: { hosts: Record<string, string[]>; incognito: boolean; gate?: Promise<void> };
  sessionCookies?: MacKitOptions["sessionCookies"] } = {}) {
  const w = new World();
  const logs = w.logs, log = (l: string) => { logs.push(l); };
  const run = join(w.dir, "run");
  mkdirSync(run, { mode: 0o700 });
  const linkSocket = join(run, "link.sock"), state = w.paths.state;
  const opens: { bundle: string; args: string[]; front: boolean }[] = [];
  const mac: MacStart = {
    app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: VERSION, google: !bin }),
    open: async (bundle, args, how) => {
      opens.push({ bundle, args, front: how?.front === true });
      w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 });
      const profile = args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length);
      if (how?.front) writeLoad(profile, pkgDir, "NEW");
      return 0;
    },
    guard: async () => ({ finish: async () => {} }),
  };
  const giveBack = new GiveBackSet({ state, log });
  giveBack.start();
  // The service's unit part: the shared profile's Chrome (the copy's Chrome of a seed) and the "agent" member of the set.
  const unitPart: UnitPart = new UnitPart({
    paths: w.paths, procs: w.procs, tools: new FakeTools(), owner: new Owner(async () => ({ active: "active", sub: "running", mainPid: process.pid }), () => {}), log,
    endpoint: () => ({ form: "mac" }), sessionsComplete: () => true, clock: () => w.now,
    unit: w.deps(new FakeTools(), { mac, nap: (ms) => w.sleep(ms) }),
    mac: { watcher: giveBack.member("agent", () => unitPart.unit.macApp()?.bundle ?? null), versions: () => ({ agent: null, operator: null }), disk: () => null },
    watchMs: 5, superviseMs: 3_600_000, firstCheckMs: 3_600_000,
  });
  const u = unitPart.unit;
  u.config = { ...CONFIG };
  const pkgDir = join(state, BLANKET_PACKAGE_FOLDER);
  const pkg = new SharedPackageFolder({
    write: () => { mkdirSync(pkgDir, { recursive: true }); return { folder: pkgDir, version: AGENT_VERSION, written: false }; },
    differs: () => ({ version: AGENT_VERSION, differs: false }), log,
  });
  const template = new BlanketTemplate({
    state, procs: w.procs, launch: (p, e) => u.macBlanketLaunch(p, e), open: (b, a, how) => mac.open(b, a, how), pkg, proxy: new FakeProxy(),
    log, kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), foldCase: false, pollMs: 1, settleMs: 1,
  });
  const setUp = (mark = "OLD") => {
    mkdirSync(pkgDir, { recursive: true });
    writeLoad(template.profile, pkgDir, mark);
    writeFileSync(join(template.profile, "Default", "Preferences"), "{}");
    writeFileSync(join(template.profile, "Last Version"), `${VERSION}\n`);
    assert.ok(template.refresh());
  };
  if (o.ready !== false) setUp();
  const tm = o.tm ?? new FakeTm();
  let folderNow = 0;
  const folder = new MacProfilesFolder({ state, uid: w.uid, tm, log, clock: () => folderNow });
  // The peer of each accept: the latest shim, whose parent is the Chrome that the host loop saw last.
  const peer = { pid: SHIM_PID, parent: 0 };
  const reader: PeerReader = {
    form: "mac", peer: () => ({ pid: peer.pid, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === peer.pid ? { ppid: peer.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const jobsSessions = sessionFiles({ key: JOBS, paths: profilePaths(state, JOBS, linkSocket), procs: w.procs, log });
  let gate: HeldAnswer | null = null;
  let disk: string | null = null;
  const roots = new Map<string, () => { pid: number; start: number | null } | null>();
  const kits = new Map<string, MacKit>();
  let registry!: Profiles;
  // The copy: what each read saw while the copy's Chrome ran, and each clear of a profile's cookies.
  const copies: { pid: number | null; agents: { pid: number; start: number | null }[]; counted: string[] }[] = [];
  const clears: string[] = [];
  const sharedCall = async (op: string, args: unknown[]): Promise<any> => {
    if (op === "windows.create") {
      copies.push({ pid: unitPart.unit.chromePid(), agents: giveBack.agents(), counted: [...kits.keys()].filter((k) => registry.has(k)?.counts()) });
      assert.deepEqual(args, [{ url: "about:blank", focused: false, incognito: true }, "seed", "fetch"]);
      await o.seed?.gate;
      if (!unitPart.unit.running()) throw new Error("the shared profile's Chrome is gone");
      const secure = JSON.parse(readFileSync(join(w.paths.profile, "Default", "Secure Preferences"), "utf8"));
      if (secure.extensions?.settings?.[RECEIVER_ID]?.incognito !== true) throw new Error("the extension may not open an incognito window");
      return { id: 9, incognito: true, tabs: [{ id: 91 }] };
    }
    if (op === "debugger.sendCommand") return { cookies: SHARED.map((c) => ({ ...c })) };
    return {};
  };
  const seeds = o.seed ? new ProfileSeeds({
    dir: (key) => profilePaths(state, key, linkSocket).dir, log, result: (key, res) => { registry.has(key)?.setSeed(res); },
    source: {
      exists: () => existsSync(w.paths.profile),
      read: (signal, deadline) => readShared({
        running: () => unitPart.unit.running(), start: () => unitPart.startForCopy(), stop: () => unitPart.stopAfterCopy(),
        ready: () => unitPart.unit.running(), call: sharedCall, hide: () => {}, fetchEnd: async () => {},
        sleep: () => new Promise((r) => setTimeout(r, 1)), clock: () => performance.now(),
      }, signal, deadline),
    },
  }) : { first: () => false, read: async () => {}, write: async () => {} };
  if (o.seed) {
    // The shared profile as the operator's Chrome left it: the receiver loaded from agent-package, with or without the allow.
    mkdirSync(join(w.paths.profile, "Default"), { recursive: true });
    const entry = { path: join(state, "agent-package"), location: 4, ...(o.seed.incognito ? { incognito: true } : {}) };
    writeFileSync(join(w.paths.profile, "Default", "Secure Preferences"), JSON.stringify({ extensions: { settings: { [RECEIVER_ID]: entry }, ui: { developer_mode: true } } }));
    writeFileSync(join(w.paths.profile, "Default", "Preferences"), JSON.stringify({ profile: { name: "Shared" } }));
  }
  const seedTarget = (key: string): SeedTarget => ({
    import: async (payload, ms) => { const res = await kits.get(key)!.port.request("import", { state: payload }, ms); return { cookies_set: res.cookies_set as number }; },
    clear: async () => { clears.push(key); },
  });
  const make = macProfileKit({
    state, linkSocket, procs: w.procs, reader, shim: {}, launch: (p, e, q) => u.macBlanketLaunch(p, e, q), open: (b, a) => mac.open(b, a), guard: (b) => mac.guard(b),
    template, pkg, giveBack, folder, held: () => gate?.text ?? null, names: () => ["box.example"],
    seeds, seedHostsOf: (key) => o.seed?.hosts[key] ?? [], seedTarget,
    model: () => ({ notReady: () => null, named: () => true }), jobsSessions, update: () => null, log, disk: () => disk,
    tcp: (root) => { roots.set(`${roots.size}`, root); return () => []; },
    chrome: { kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), watchMs: 5 },
    ...(o.sessionCookies ? { sessionCookies: o.sessionCookies } : {}),
  });
  let now = 0;
  const uses = new Set<string>();
  let part!: RepoProfilesPart;
  registry = new Profiles({
    make: (key) => { const k = make(key); kits.set(key, k); return k; }, max: o.max ?? 3, log,
    boxCheck: () => folder.ensure(), boxCause: () => boxCause(state, run, w.uid) ?? folder.cause(), takes: () => part.takes(), held: () => gate,
    use: (key) => ({ inUse: uses.has(key), quietFor: uses.has(key) ? 0 : Infinity }),
    clock: () => now, sleep: async (ms) => { now += ms; await new Promise((r) => setTimeout(r, 1)); },
    idle: { ms: () => 600_000, everyMs: 3_600_000 },
  });
  let scopes: LocalScope[] = [];
  part = new RepoProfilesPart({
    profiles: registry, feature: true, log, scopes: () => scopes, modeChanged: () => {}, stopShared: async () => {},
    shared: { start: (req) => unitPart.ops.start(req), stop: (req) => unitPart.ops.stop(req) },
    port: (key) => (registry.has(key) ? kits.get(key)?.port ?? null : null),
    readyFacts: () => ({ chrome_version: VERSION, extension_version: AGENT_VERSION, endpoint: null }),
  });
  const blanket = new BlanketPart({
    chrome: { running: () => false, paths: { profile: "/nonexistent" } } as unknown as BlanketChrome, port: new BlanketFakePort(), model: () => null, removeCopy: () => {}, log,
    template, repoMode: () => part.on(), packageWaits: () => pkg.waiting(),
  });
  const stage = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part.front, blanket, unitPart, part], repoProfiles: () => part.on() });
  const events: Record<string, unknown>[] = [];
  stage.attach((ev) => { events.push(ev); });
  // The host loop: each new Chrome on a profile gets a shim on that profile's link.
  const shims = new Map<string, { pid: number; s: Socket }>();
  const seen = new Map<string, Seen[]>();
  const host = setInterval(() => {
    if (o.noShim) return;
    for (const [key, k] of kits) {
      const main = [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${k.paths.profile}`) && !p.argv.some((a) => a.startsWith("--type=")));
      const had = shims.get(key);
      if (main && had?.pid !== main.pid && k.chrome.chromeId()?.pid === main.pid) {
        had?.s.destroy();
        peer.parent = main.pid;
        if (!seen.has(key)) seen.set(key, []);
        shims.set(key, { pid: main.pid, s: shim(k.paths.socket, seen.get(key)) });
      } else if (!main && had) { had.s.destroy(); shims.delete(key); }
    }
  }, 5);
  const config = async (keys: Record<string, unknown>) => { await stage.handle({ t: "req", id: "c", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, ...keys } as never); await part.settled(); };
  const sessions = (list: { scope: string; key: string }[]) => { scopes = list.map((x) => ({ scope: x.scope, roots: [], key: x.key })); part.setSessions(); };
  const pidOn = (key: string) => [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${profilePaths(state, key, linkSocket).profile}`))?.pid ?? null;
  await unitPart.begin();
  t.after(async () => {
    clearInterval(host);
    for (const x of shims.values()) x.s.destroy();
    await registry.shutdown();
    await unitPart.stop();
    giveBack.close();
    w.close();
  });
  return {
    w, logs, state, run, linkSocket, opens, mac, u, unitPart, pkg, pkgDir, template, setUp, tm, folder, giveBack, peer, reader, kits, registry, part, blanket, stage, events, uses, config, sessions, pidOn,
    copies, clears, seen: (key: string) => seen.get(key) ?? [],
    gate: (g: HeldAnswer | null) => { gate = g; }, disk: (d: string | null) => { disk = d; }, roots, advanceFolder: (ms: number) => { folderNow += ms; }, advance: (ms: number) => { now += ms; }, now: () => now,
  };
}

const status = (r: Rig) => r.stage.status() as Record<string, any>;

test("two repos' scopes start two Chromes through open -n -g, each on its own profile and proxy; their rows have display null and their own pid; the watcher's set holds both pids", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(C, { agent: true }), null);
  assert.equal(r.opens.length, 2);
  const a = r.kits.get(A)!, c = r.kits.get(C)!;
  for (const [i, k] of [[0, a], [1, c]] as const) {
    assert.equal(r.opens[i].bundle, APP);
    assert.equal(r.opens[i].args[0], `--user-data-dir=${join(r.state, "profiles", k.chrome.key, "profile")}`);
    assert.ok(r.opens[i].args.includes("--no-startup-window"), "a new copy of the template with its receiver loaded: a quiet start");
  }
  const portOf = (args: string[]) => args.find((x) => x.startsWith("--proxy-server="));
  assert.ok(portOf(r.opens[0].args) && portOf(r.opens[0].args) !== portOf(r.opens[1].args), "an address proxy of its own");
  const rows = status(r).profiles as Record<string, unknown>[];
  assert.deepEqual(rows.map((x) => [x.key, x.state, x.display, x.pid]), [[A, "ready", null, r.pidOn(A)], [C, "ready", null, r.pidOn(C)]]);
  // The give-back watcher's one set: both Chromes, in the file too (mode 0600).
  const want = [{ pid: r.pidOn(A), start: a.chrome.chromeId()!.start }, { pid: r.pidOn(C), start: c.chrome.chromeId()!.start }];
  assert.deepEqual(r.giveBack.agents(), want);
  const file = join(r.state, AGENTS_FILE);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { v: 1, agents: want });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  // Each proxy reads the sockets of its own Chrome's tree.
  assert.deepEqual([...r.roots.values()].map((f) => f()?.pid), [r.pidOn(A), r.pidOn(C)]);
  // The stop: the pid leaves the set, the folder stays.
  await r.registry.of(A).stopFor("idle");
  assert.deepEqual(r.giveBack.agents(), [want[1]]);
  assert.ok(existsSync(join(r.state, "profiles", A, "profile", "Default", "Secure Preferences")));
});

test("each profile's address proxy on the Mac names its own profile in its log lines (profile <key>: the address proxy ...), never blanket:", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(JOBS), null, r.logs.join("\n"));
  const portOf = (args: string[]) => { const f = args.find((x) => x.startsWith("--proxy-server=socks5://127.0.0.1:"))!; return Number(f.slice(f.lastIndexOf(":") + 1)); };
  for (const [i, key] of [[0, A], [1, JOBS]] as const) assert.ok(r.logs.includes(`profile ${key}: the address proxy listens on 127.0.0.1:${portOf(r.opens[i].args)}`), r.logs.join("\n"));
  await r.registry.of(A).stopFor("idle");
  await r.registry.of(JOBS).stopFor("idle");
  for (const key of [A, JOBS]) assert.ok(r.logs.includes(`profile ${key}: the address proxy stopped (0 connection(s) passed, 0 refused)`), r.logs.join("\n"));
  const proxyLines = r.logs.filter((l) => l.includes("the address proxy"));
  assert.deepEqual(proxyLines.filter((l) => !l.startsWith(`profile ${A}: `) && !l.startsWith(`profile ${JOBS}: `)), [], proxyLines.join("\n"));
});

test("the cap of 3: a fourth repo's use stops the profile idle the longest (cap); with three in use it gets the cap's text and Retry-After 60", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }, { scope: "d1", key: D }, { scope: "e1", key: E }]);
  for (const k of [A, C, D]) { assert.equal(await r.registry.wake(k, { agent: true }), null, k); r.advance(1000); }
  assert.equal(await r.registry.wake(E, { agent: true }), null);
  assert.deepEqual([A, C, D, E].map((k) => r.registry.has(k)!.counts()), [false, true, true, true]);
  assert.ok(r.events.some((e) => e.ev === "stopped" && e.reason === "cap" && e.profile === A));
  for (const k of [C, D, E]) r.uses.add(k);
  assert.equal(await r.registry.wake(A, { agent: true }), CAP_TEXT);
  assert.equal(CAP_RETRY_AFTER_S, 60);
  assert.equal(r.opens.length, 4, "no start at the cap");
});

test("with the template not ready each use gets the template's 503; repo mode stays on and the operator's sentence shows; after the set-up the next use starts", async (t) => {
  const r = await rig(t, { ready: false });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  const why = await r.registry.wake(A, { agent: true });
  assert.equal(why, useFailed(TEMPLATE_START.profile));
  assert.equal(why, "The agent browser could not get ready: this Mac's agent template is not set up; the Browser pane gives the steps.");
  assert.deepEqual(r.opens, [], "no open");
  assert.equal(r.part.on(), true, "repo mode stays on");
  const st = status(r);
  assert.equal(st.max_profiles, 3);
  assert.ok(st.operator_text.includes(TEMPLATE_TEXT.none(r.pkgDir)), st.operator_text);
  // The operator's set-up: the next use (after the failed start's 10 s) starts.
  r.template.setup(async () => {});
  await r.template.running();
  assert.equal(r.template.state(), "ready", r.logs.join("\n"));
  r.advance(10_001);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.ok(!status(r).operator_text.includes("agent template is not set up"));
});

test("the link of a.b admits only a shim of a.b's Chrome by pid, start time and --user-data-dir (the Mac's reader)", async (t) => {
  const r = await rig(t, { noShim: true });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  const a = r.registry.of(A) && r.kits.get(A)!, c = r.registry.of(C) && r.kits.get(C)!;
  await a.chrome.start();
  await c.chrome.start();
  const socket = { _handle: { fd: 7 } } as unknown as Socket;
  r.peer.parent = r.pidOn(A)!;
  assert.deepEqual(await a.link.peer(socket), { ok: true, pid: SHIM_PID });
  assert.deepEqual(await c.link.peer(socket), { ok: false, reason: WHY.parent });
  r.peer.parent = r.pidOn(C)!;
  assert.deepEqual(await c.link.peer(socket), { ok: true, pid: SHIM_PID });
  assert.deepEqual(await a.link.peer(socket), { ok: false, reason: WHY.parent });
  // a.b's Chrome ends: no Chrome of the service, so no shim passes.
  await a.chrome.stop("idle");
  r.peer.parent = SHIM_PID - 1;
  assert.deepEqual(await a.link.peer(socket), { ok: false, reason: WHY.noChrome });
  await c.chrome.stop("idle");
});

test("the first make of <state>/profiles writes .metadata_never_index (0600) and adds the Time Machine exclusion; an exclusion that cannot be added is the box's cause, and no profile starts", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  const dir = join(r.state, "profiles"), never = join(dir, ".metadata_never_index");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.ok(lstatSync(never).isFile());
  assert.equal(statSync(never).mode & 0o777, 0o600);
  assert.deepEqual([...r.tm.excluded], [dir]);
  assert.deepEqual(r.tm.calls, ["isexcluded", "addexclusion", "isexcluded"]);
  assert.equal(await r.registry.wake(C, { agent: true }), null);
  assert.equal(r.tm.calls.length, 3, "the folder's exclusion is read once");

  // A Time Machine that takes no exclusion: the box's cause, before any open.
  const tm = new FakeTm();
  tm.fail = "tmutil addexclusion failed (1)";
  const y = await rig(t, { tm });
  await y.config({ enabled: true, control: true, max_profiles: 3 });
  y.sessions([{ scope: "a1", key: A }]);
  const cause = MAC_FOLDER_TEXT.exclusion("tmutil addexclusion failed (1)");
  assert.equal(await y.registry.wake(A, { agent: true }), useFailed(cause));
  assert.deepEqual(y.opens, [], "no Chrome started");
  assert.equal(y.registry.boxCauseNow(), cause);
  const st = status(y);
  assert.deepEqual([st.state, st.agent_text.startsWith(BOX_FAILED_TEXT), st.operator_text.includes(boxFailedOperator(cause))], ["failed closed", true, true], st.operator_text);
  // The box's failed_closed on is the one notice: no start of the profile failed.
  assert.deepEqual(y.events.filter((e) => e.ev === "failed_closed" || e.ev === "stopped"), [{ t: "ev", ev: "failed_closed", state: "on" }]);
  assert.deepEqual((st.profiles as Record<string, unknown>[]).map((x) => [x.key, x.state]), [[A, "stopped"]], "no failed row");
  assert.ok(!st.operator_text.includes("The last start of the profile"), st.operator_text);
  const calls = y.tm.calls.length;
  assert.equal(await y.registry.wake(A, { agent: true }), useFailed(cause), "the next use: at once");
  assert.equal(y.tm.calls.length, calls, "no new read before the retry's time");
  // Mended: after the retry's time the folder is read again, and the next use starts.
  tm.fail = null;
  y.advanceFolder(MAC_FOLDER_RETRY_MS);
  assert.equal(y.folder.cause(), cause, "the read runs after this answer");
  await waitFor(() => y.folder.cause() === null, "the folder's new read");
  y.advance(10_001);
  assert.equal(await y.registry.wake(A, { agent: true }), null, y.logs.join("\n"));
  assert.equal(y.opens.length, 1);
  assert.ok(y.events.some((e) => e.ev === "failed_closed" && e.state === "off"));
  const mended = status(y);
  assert.equal(mended.state, "ready");
  assert.ok(!mended.operator_text.includes("The last start of the profile"), mended.operator_text);
  assert.deepEqual(y.events.filter((e) => e.ev === "stopped"), [], "no stopped of the profile at all");
});

test("the trace: a stopped profile's first use waits, with no log line, for the folder's first Time Machine read; its start and the template's copy come after it", async (t) => {
  const tm = new SlowTm();
  const r = await rig(t, { tm });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  const from = r.logs.length;
  let done = false;
  const use = r.registry.wake(A, { agent: true }).finally(() => { done = true; });
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(done, false, "the use waits for tmutil");
  assert.deepEqual(tm.calls, ["isexcluded"], "one read: a use during it joins it");
  assert.deepEqual(r.opens, []);
  assert.deepEqual(r.logs.slice(from), [], "no log line while it waits");
  tm.release();
  assert.equal(await use, null, r.logs.join("\n"));
  assert.deepEqual(tm.calls, ["isexcluded", "addexclusion", "isexcluded"]);
  assert.equal(r.opens.length, 1);
  assert.ok(r.logs.slice(from).includes(`profile ${A}: the profile starts with a copy of the agent template's preference files`), r.logs.join("\n"));
});

test("repo mode's start reads the folder's Time Machine exclusion, not the first use: that use runs no tmutil", async (t) => {
  const tm = new SlowTm();
  const r = await rig(t, { tm });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  assert.deepEqual(tm.calls, ["isexcluded"], "the switch began the read");
  tm.release();
  assert.equal(await r.folder.ensure(), null);
  assert.deepEqual(tm.calls, ["isexcluded", "addexclusion", "isexcluded"]);
  // From here a tmutil run would hold the use.
  tm.hold = true;
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(C, { agent: true }), null);
  assert.equal(tm.calls.length, 3, "no use ran tmutil");
  assert.equal(r.opens.length, 2);
});

test("a cause that repo mode's start finds in the folder: failed_closed and the status before any use; a use gets the same 503 with no start and no new read", async (t) => {
  const tm = new FakeTm();
  tm.fail = "tmutil isexcluded failed (1)";
  const r = await rig(t, { tm });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  const cause = MAC_FOLDER_TEXT.exclusion("tmutil isexcluded failed (1)");
  await waitFor(() => r.events.some((e) => e.ev === "failed_closed" && e.state === "on"), "the failed_closed of the switch's read");
  assert.equal(r.registry.boxCauseNow(), cause);
  assert.ok(r.logs.includes(`profiles: ${cause}; no profile starts`), r.logs.join("\n"));
  const st = status(r);
  assert.deepEqual([st.state, st.agent_text.startsWith(BOX_FAILED_TEXT), st.operator_text.includes(boxFailedOperator(cause))], ["failed closed", true, true], st.operator_text);
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), useFailed(cause));
  assert.deepEqual(r.opens, [], "no Chrome started");
  assert.deepEqual(tm.calls, ["isexcluded"], "no new read before the retry's time");
  assert.deepEqual(r.events.filter((e) => e.ev === "failed_closed" || e.ev === "stopped"), [{ t: "ev", ev: "failed_closed", state: "on" }]);
});

test("the kit: the restarts of an agent's start ask the unit part's gate; newerVersion by the repo's Chrome's macApp and chromeId", async (t) => {
  const r = await rig(t, { noShim: true });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  const a = r.registry.of(A) && r.kits.get(A)!;
  await a.chrome.start();
  const pid = a.chrome.chromeId()!.pid;
  r.gate(QUIET);
  await a.chrome.windowRestart({ gated: true });
  assert.equal(a.chrome.chromeId()?.pid, pid);
  assert.ok(r.logs.includes(`profile ${A}: a gate holds the starts, so its Chrome with no window does not start again with its window`));
  r.gate(null);
  // The version stop: the operator's Chrome and the app on disk are newer.
  assert.equal(a.newerVersion!(), null);
  const helper = (v: string) => `${APP}/Contents/Frameworks/Google Chrome Framework.framework/Versions/${v}/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper`;
  r.w.add({ argv: [helper(VERSION), "--type=renderer"], ppid: pid });
  const operator = r.w.add({ argv: [CHROME_STABLE_BIN], ppid: 1 });
  r.w.add({ argv: [helper("159.0.1.1"), "--type=gpu-process"], ppid: operator.pid });
  r.disk("159.0.1.1");
  assert.equal(a.newerVersion!(), `the operator's Chrome runs 159.0.1.1 and 159.0.1.1 is on disk, newer than the repo's Chrome's ${VERSION}`);
  await a.chrome.stop("idle");
  assert.equal(a.newerVersion!(), null, "no Chrome runs");
});

test("the daemon's stop, enabled false and the switch stop each profile's Chrome and keep the folders; the service's start stops a Chrome left on a profile folder and adopts none; a remote item is still refused", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }]);
  const both = async () => { for (const k of [A, C]) { r.advance(10_001); assert.equal(await r.registry.wake(k, { agent: true }), null, k); } assert.ok(r.pidOn(A) && r.pidOn(C)); };
  const none = (what: string) => {
    assert.deepEqual([r.pidOn(A), r.pidOn(C)], [null, null], what);
    for (const k of [A, C]) assert.ok(existsSync(join(r.state, "profiles", k, "profile", "Default", "Secure Preferences")), `${what}: the folder stays`);
    assert.deepEqual(r.giveBack.agents(), [], `${what}: the watcher's set is empty`);
  };
  await both();
  assert.deepEqual(await r.stage.handle({ t: "req", id: "s", op: "stop", by: BY } as never), { data: {} });
  none("the daemon's stop");
  assert.deepEqual(r.events.filter((e) => e.ev === "stopped").map((e) => [e.profile, e.reason, e.by]), [[A, "stop", BY], [C, "stop", BY]]);
  await both();
  await r.config({ enabled: false, control: true, max_profiles: 3 });
  await waitFor(() => r.pidOn(A) === null && r.pidOn(C) === null && r.giveBack.agents().length === 0, "the stops of enabled false");
  none("enabled false");
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await both();
  await r.config({ enabled: true, control: true, max_profiles: null });
  none("the switch");
  // The service's start: a Chrome left on a profile folder stops; the registry holds none.
  const left = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${join(r.state, "profiles", A, "profile")}`], ppid: 1 });
  const n = await sweepProfiles({ state: r.state, procs: r.w.procs, log: (l) => r.logs.push(l), sessions: sessionFiles({ key: JOBS, paths: profilePaths(r.state, JOBS, r.linkSocket), procs: r.w.procs, log: () => {} }), kill: (p, s) => r.w.kill(p, s), clock: () => r.w.now, sleep: (ms) => r.w.sleep(ms) });
  assert.equal(n, 1);
  assert.ok(!r.w.alive(left.pid));
  assert.equal(r.kits.get(A)!.chrome.running(), false, "no adoption");
  // A remote item in repo mode gets no browser.
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.stage.handle({ t: "req", id: "ss", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], remote: [{ scope: "box2/r1", box: "box2", list: "owner.repo", mcp_token: null }], box: { hosts: [], cookie_names: [] } } as never);
  assert.ok(status(r).operator_text.includes(remoteRefusedText("box2/r1")));
});

test("a blanket_setup, or a template that goes at an off read, while a.b and c.d run stops neither; only the next first start or re-seat copies the new template", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }, { scope: "d1", key: D }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  assert.equal(await r.registry.wake(C, { agent: true }), null);
  const pids = [r.pidOn(A), r.pidOn(C)];
  const secure = (key: string) => JSON.parse(readFileSync(join(r.state, "profiles", key, "profile", "Default", "Secure Preferences"), "utf8")).protection.super_mac;
  assert.deepEqual([secure(A), secure(C)], ["OLD", "OLD"]);
  // The operator's set-up: a new template (the fake load marks it NEW).
  r.template.setup(async () => {});
  await r.template.running();
  assert.equal(r.template.state(), "ready", r.logs.join("\n"));
  assert.deepEqual([r.pidOn(A), r.pidOn(C)], pids, "neither stops");
  assert.deepEqual([secure(A), secure(C)], ["OLD", "OLD"], "the running profiles keep their copies");
  // The next first start copies the new template.
  assert.equal(await r.registry.wake(D, { agent: true }), null, r.logs.join("\n"));
  assert.equal(secure(D), "NEW");
  // The template goes at an off read: the running Chromes run on; a new first start fails with the template's text.
  r.template.markOff();
  assert.deepEqual([r.pidOn(A), r.pidOn(C)], pids);
  r.uses.add(A); r.uses.add(C); r.uses.add(D);
  await r.registry.idleCheck();
  assert.deepEqual([r.pidOn(A), r.pidOn(C)], pids, "an idle check stops none of them");
  await r.registry.of(D).stopFor("idle");
  r.uses.delete(D);
  r.advance(10_001);
  assert.equal(await r.registry.wake(D, { agent: true }), useFailed(TEMPLATE_START.profile));
});

test("`service stop --all` on a Mac state folder with agent-package-blanket and no unit record stops each Chrome on <state>/profiles/<key>/profile and keeps the folders", async () => {
  const w = new World();
  try {
    const state = w.paths.state;
    mkdirSync(join(state, BLANKET_PACKAGE_FOLDER));
    assert.equal(stateFolderRefusal(state, w.uid, "darwin"), null);
    const chromes = [A, C].map((k) => {
      const profile = join(state, "profiles", k, "profile");
      mkdirSync(join(profile, "Default"), { recursive: true });
      const main = w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${profile}`], ppid: 1 });
      w.add({ argv: [`${APP}/Contents/Frameworks/x/Helpers/Google Chrome Helper`, "--type=renderer", `--user-data-dir=${profile}`], ppid: main.pid });
      return main;
    });
    const other = w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${join(w.dir, "elsewhere")}`], ppid: 1 });
    const stopped = await stopAll({ paths: w.paths, procs: w.procs, kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), platform: "darwin" });
    assert.deepEqual(stopped.map(([, p]) => p).sort(), chromes.map((c) => c.pid).sort());
    assert.ok(chromes.every((c) => !w.alive(c.pid)) && w.alive(other.pid));
    for (const k of [A, C]) assert.ok(existsSync(join(state, "profiles", k, "profile", "Default")), "the folder stays");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ the jobs profile and the seed on the Mac (the design, 5.7 and 5.8)

const prefsOf = (profile: string) => JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"));
const JOB_SCOPE = "jobs/linkedin.profile-pdf";

test("the profile jobs starts from the agent template; before each start its Preferences gets history.saving_disabled true and history() is off; each repo profile keeps the operator's history setting", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(JOBS), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  const j = r.kits.get(JOBS)!, a = r.kits.get(A)!;
  assert.equal(r.opens[0].args[0], `--user-data-dir=${join(r.state, "profiles", JOBS, "profile")}`);
  assert.deepEqual(readFileSync(join(j.paths.profile, "Default", "Secure Preferences")), readFileSync(join(r.template.profile, "Default", "Secure Preferences")), "the agent template's copy");
  assert.equal(prefsOf(j.paths.profile).history.saving_disabled, true);
  assert.equal(prefsOf(j.paths.profile).extensions, undefined, "no extension key");
  assert.equal(prefsOf(a.paths.profile).history, undefined, "no history key in a repo profile");
  // Chrome or the operator turns history saving on in both profiles: the next start of jobs turns it off again, a repo profile keeps it.
  for (const k of [j, a]) {
    await r.registry.of(k.chrome.key).stopFor("idle");
    writeFileSync(join(k.paths.profile, "Default", "Preferences"), JSON.stringify({ ...prefsOf(k.paths.profile), history: { saving_disabled: false } }));
  }
  assert.equal(await r.registry.wake(JOBS), null);
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  assert.equal(prefsOf(j.paths.profile).history.saving_disabled, true);
  assert.deepEqual(prefsOf(a.paths.profile).history, { saving_disabled: false }, "the operator's setting stays");
});

test("the profile jobs: its mark is sessions-mark-jobs.json, and the removal runs after its Chrome's end as on Linux (a stop, and an end by itself)", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  const mark = join(r.state, "sessions-mark-jobs.json");
  const filesOf = (profile: string) => [join(profile, "Default", "Sessions", "Session_1"), join(profile, "Default", "Cache", "Cache_Data", "data_0")];
  const put = (profile: string) => { for (const f of filesOf(profile)) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, "x"); } };
  for (const end of ["stop", "by itself"] as const) {
    assert.equal(await r.registry.wake(JOBS), null, r.logs.join("\n"));
    const j = r.kits.get(JOBS)!, a = r.kits.get(A)!;
    // A job's tab ran on the profile jobs.
    j.chrome.markSessions();
    assert.ok(existsSync(mark), end);
    put(j.paths.profile);
    put(a.paths.profile);
    const lines = r.logs.length;
    if (end === "stop") await r.registry.of(JOBS).stopFor("idle");
    else {
      r.w.end(j.chrome.chromeId()!.pid);
      await waitFor(() => !existsSync(mark), "the removal after the end by itself");
    }
    assert.ok(filesOf(j.paths.profile).every((f) => !existsSync(f)) && !existsSync(mark), end);
    assert.ok(r.logs.slice(lines).includes("profile jobs: the session files and the HTTP cache of the profile are removed after a triggered job's tab (2 files)"), r.logs.slice(lines).join("\n"));
    assert.ok(filesOf(a.paths.profile).every((f) => existsSync(f)), `${end}: a repo profile's files stay`);
  }
});

test("a job's scope goes only into the object of the profile jobs, never into a repo profile's; the jobs Chrome counts to the cap", async (t) => {
  const r = await rig(t, { max: 2 });
  await r.config({ enabled: true, control: true, max_profiles: 2 });
  r.sessions([{ scope: "a1", key: A }, { scope: "c1", key: C }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null);
  assert.equal(await r.registry.wake(JOBS), null);
  await r.part.jobScopes.jobStarts("tj_made_up", JOB_SCOPE, ["linkedin.com"]);
  const scopesOf = (key: string) => r.seen(key).filter((q) => q.op === "set_scopes").map((q) => q.scopes!);
  assert.deepEqual(scopesOf(JOBS).at(-1), [JOB_SCOPE], "the job's scope in the object of the profile jobs");
  assert.ok(scopesOf(A).length > 0 && scopesOf(A).every((s) => !s.includes(JOB_SCOPE)), "never in a repo profile's");
  // The cap: jobs runs a job and a.b is in use, so c.d gets the cap's text.
  r.uses.add(JOBS); r.uses.add(A);
  assert.deepEqual([r.registry.has(JOBS)!.counts(), r.registry.has(A)!.counts()], [true, true]);
  assert.equal(await r.registry.wake(C, { agent: true }), CAP_TEXT);
  r.part.jobScopes.jobEnds("tj_made_up");
  r.uses.delete(JOBS);
  // With no job, the cap stops jobs for c.d.
  assert.equal(await r.registry.wake(C, { agent: true }), null);
  assert.ok(r.events.some((e) => e.ev === "stopped" && e.reason === "cap" && e.profile === JOBS));
});

test("the seed on the Mac: at a profile's first start the shared profile's Chrome starts for the copy only through open -n -g (about:blank, behind the front app), with no write into its Preferences; the cookies of the seed_hosts entry go through the new profile's receiver import; the copy's Chrome stops after it, is in the watcher's set only while it runs, and does not count to the cap", async (t) => {
  const r = await rig(t, { max: 1, seed: { hosts: { [A]: ["example.com"] }, incognito: true } });
  await r.config({ enabled: true, control: true, max_profiles: 1 });
  r.sessions([{ scope: "a1", key: A }]);
  const shared = r.w.paths.profile;
  const before = ["Preferences", "Secure Preferences"].map((f) => readFileSync(join(shared, "Default", f)));
  // C12's starts_held: a held agent use starts no copy's Chrome.
  r.gate(QUIET);
  assert.deepEqual(await r.registry.wake(A, { agent: true }), QUIET);
  assert.equal(r.opens.length, 0, "no Chrome opened while held");
  r.gate(null);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  // Two opens: the copy's Chrome on the shared profile, then the profile's own.
  assert.deepEqual(r.opens.map((x) => x.args[0]), [`--user-data-dir=${shared}`, `--user-data-dir=${join(r.state, "profiles", A, "profile")}`]);
  const copy = r.opens[0];
  assert.deepEqual([copy.args.at(-1), copy.args.includes("--no-startup-window"), copy.front], ["about:blank", false, false], "its window, behind the front app");
  assert.deepEqual(["Preferences", "Secure Preferences"].map((f) => readFileSync(join(shared, "Default", f))), before, "no write into the shared profile");
  // While it ran: in the watcher's set, and only a.b counted to the cap of 1.
  assert.equal(r.copies.length, 1);
  const { pid: copyPid, agents, counted } = r.copies[0];
  assert.ok(copyPid !== null && agents.some((x) => x.pid === copyPid), JSON.stringify(agents));
  assert.deepEqual(counted, [A]);
  // After it: stopped, out of the set; a.b's Chrome runs.
  assert.ok(!r.w.alive(copyPid!), "the copy's Chrome stopped");
  assert.deepEqual(r.giveBack.agents(), [r.kits.get(A)!.chrome.chromeId()]);
  // The import before the set_scopes, with the cookies that Chrome would send to example.com or a host under it.
  const ops = r.seen(A);
  assert.deepEqual(ops.map((q) => q.op), ["import", "set_scopes"]);
  assert.deepEqual([ops[0].domain, ops[0].cookies!.sort()], ["example.com", ["dom", "host", "login"]]);
  assert.deepEqual(readSeedFile(join(r.state, "profiles", A)), { state: "done", hosts: ["example.com"] });
  assert.deepEqual((status(r).profiles as Record<string, any>[]).find((x) => x.key === A)!.seed, { state: "done", hosts: ["example.com"] });
  assert.deepEqual(r.clears, []);
  assert.deepEqual(r.events.filter((e) => e.ev === "stopped" || (e.profile === undefined && ["ready", "chrome"].includes(e.ev as string))), [], "the copy's Chrome sends no event");
});

test("a shared profile with no incognito allow: the copy fails, the row's seed is failed with its hosts, and the profile starts empty", async (t) => {
  const r = await rig(t, { seed: { hosts: { [A]: ["example.com", "login.example.com"] }, incognito: false } });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(r.copies.length, 1, "the copy's Chrome ran");
  assert.ok(!r.w.alive(r.copies[0].pid!), "and stopped");
  assert.deepEqual(r.clears, [A], "the profile's cookies are cleared");
  assert.deepEqual(r.seen(A).map((q) => q.op), ["set_scopes"], "no import");
  const failed = { state: "failed", hosts: ["example.com", "login.example.com"] };
  assert.deepEqual(readSeedFile(join(r.state, "profiles", A)), failed);
  assert.deepEqual((status(r).profiles as Record<string, any>[]).find((x) => x.key === A)!.seed, failed);
  assert.ok(r.logs.some((l) => l.startsWith(`profile ${A}: the copy of its first cookies could not read the shared profile (`)), r.logs.join("\n"));
  assert.equal(r.kits.get(A)!.chrome.running(), true, "the profile starts");
  assert.deepEqual(r.giveBack.agents(), [r.kits.get(A)!.chrome.chromeId()]);
});

test("repo mode runs no blanket Chrome; shared mode's blanket start still copies the template", async (t) => {
  const r = await rig(t);
  const daemon = { kind: "daemon", user: "ann", via: "daemon" };
  const bl = { scope: "bl", repo: "other/tool", roots: [], cgroup: null, lifetime_id: null, mcp_token: null, blanket: true };
  const setSessions = () => r.stage.handle({ t: "req", id: "ss", op: "set_sessions", by: daemon, sessions: [bl], box: { hosts: [], cookie_names: [] } } as never);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await setSessions();
  assert.equal(r.blanket.holder(), null, "repo mode: no scope has the blanket Chrome");
  await r.config({ enabled: true, control: true, max_profiles: null });
  await setSessions();
  assert.equal(r.blanket.holder(), "bl", "shared mode: the blanket approval holds");
  const B = blanketPaths(r.state, r.linkSocket);
  const chrome: BlanketChrome = new BlanketChrome({
    paths: B, procs: r.w.procs, log: (l) => r.logs.push(l), launch: () => null, proxy: new FakeProxy(), hostFiles: () => {}, kill: (p, s) => r.w.kill(p, s), clock: () => r.w.now, sleep: (ms) => r.w.sleep(ms),
    mac: { launch: (p, e) => r.u.macBlanketLaunch(p, e), open: (b, a) => r.mac.open(b, a), guard: (b) => r.mac.guard(b), template: r.template, pkg: r.pkg, watcher: r.giveBack.member("blanket", () => chrome.macApp()?.bundle ?? null) },
  });
  await chrome.start("bl");
  assert.deepEqual(readFileSync(join(B.profile, "Default", "Secure Preferences")), readFileSync(join(r.template.profile, "Default", "Secure Preferences")), "the template's copy");
  assert.equal(r.opens.at(-1)!.args[0], `--user-data-dir=${B.profile}`);
  await chrome.end();
});

test("the daemon's stop during a seed's copy on the Mac stops the copy's Chrome with no event of its own, and its pid leaves the watcher's set at that stop", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  t.after(() => release());
  const r = await rig(t, { seed: { hosts: { [A]: ["example.com"] }, incognito: true, gate } });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  const wake = r.registry.wake(A, { agent: true });
  await waitFor(() => r.copies.length === 1, "the copy's read");
  const copyPid = r.copies[0].pid!;
  assert.ok(r.giveBack.agents().some((x) => x.pid === copyPid));
  r.events.length = 0;
  // The profile's stop waits for its start, whose read waits for the gate.
  const stop = r.stage.handle({ t: "req", id: "s", op: "stop", by: BY } as never);
  await waitFor(() => !r.w.alive(copyPid), "the stop of the copy's Chrome");
  assert.deepEqual(r.giveBack.agents(), [], "out of the set at the stop");
  release();
  assert.deepEqual(await stop, { data: {} });
  await wake;
  await waitFor(() => !r.unitPart.copying, "the copy's end");
  assert.deepEqual(r.events.filter((e) => e.profile === undefined && ["stopped", "ready", "chrome"].includes(e.ev as string)), [], "no event of the copy's Chrome");
});

test("the Mac's folder takes a folder of its own (the serving box's travel.noindex): made 0700 with .metadata_never_index (0600) and one sticky exclusion; its causes name that folder, and <state>/profiles is not made", async () => {
  const w = new World();
  try {
    const tm = new FakeTm();
    const logs: string[] = [];
    const folder = new MacProfilesFolder({ state: w.paths.state, uid: w.uid, tm, log: (l) => logs.push(l), folder: join(w.paths.state, "travel.noindex") });
    assert.equal(await folder.ensure(), null);
    const dir = join(w.paths.state, "travel.noindex");
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(join(dir, ".metadata_never_index")).mode & 0o777, 0o600);
    assert.deepEqual([...tm.excluded], [dir]);
    assert.equal(existsSync(join(w.paths.state, "profiles")), false);
    assert.equal(await folder.ensure(), null);
    assert.equal(tm.calls.length, 3, "the exclusion is read once");

    const w2 = new World();
    try {
      const tm2 = new FakeTm();
      tm2.fail = "tmutil addexclusion failed (1)";
      const f2 = new MacProfilesFolder({ state: w2.paths.state, uid: w2.uid, tm: tm2, log: (l) => logs.push(l), folder: join(w2.paths.state, "travel.noindex") });
      const cause = await f2.ensure();
      assert.ok(cause !== null && cause.includes("travel.noindex") && !cause.includes("profiles"), String(cause));
      assert.ok(logs.some((l) => l.includes(cause) && l.endsWith("no travel starts")), logs.join("\n"));
    } finally { w2.close(); }
  } finally { w.close(); }
});

test("the session cookies across a stop on the Mac: the kit gives a repo profile the Mac's bounds, 8 s for the read and 10 s for the set: a read that answers after 3 s is kept, and a set that answers after 6 s is in time", async (t) => {
  // Names and values are made up.
  const SESSION: CdpCookie = { name: "made-up-mac-sid", value: "made-up-mac-sid-value", domain: "example.com", path: "/", secure: true, session: true };
  const calls: [string, string, number][] = [];
  // The answer after `ms` on the registry's clock, which the part's own waits move.
  const after = (ms: number) => new Promise<void>((res, rej) => {
    const end = r.now() + ms;
    let n = 0;
    const tick = () => (r.now() >= end ? res() : ++n > 20_000 ? rej(new Error("the clock did not move")) : setTimeout(tick, 1));
    tick();
  });
  const r: Rig = await rig(t, { sessionCookies: (key) => ({
    read: async (ms) => { calls.push(["read", key, ms]); await after(3_000); return [{ ...SESSION }]; },
    set: async (_cookies, ms) => { calls.push(["set", key, ms]); await after(6_000); },
  }) });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  await r.registry.stopAll("stop");
  assert.ok(r.logs.includes(`profile ${A}: kept 1 session cookies in memory for its next start`), r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.ok(r.logs.includes(`profile ${A}: set the 1 session cookies kept from its last stop`), r.logs.join("\n"));
  assert.deepEqual(calls, [["read", A, PROFILE_SESSION_READ_MS_MAC], ["set", A, PROFILE_SESSION_SET_MS_MAC + PROFILE_SESSION_SET_LATE_MS]]);
  assert.deepEqual([PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_MS_MAC], [8_000, 10_000]);
  assert.ok(!r.logs.some((l) => l.includes(SESSION.name) || l.includes(SESSION.value)), "no log line names the cookie");
});

test("the session cookies across a stop on the Mac with the receiver's ops: the Mac kit gives the ops its bounds, 8 s for the read and 10 s for the set (its own bound covers the hold), and no own-tab command runs", async (t) => {
  // Names and values are made up.
  const SESSION = { name: "made-up-mac-op-sid", value: "made-up-mac-op-sid-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: false, sameSite: "lax", session: true };
  const ops: { op: string; body: any; wait: number }[] = [], tab: string[] = [];
  const own = { call: async (op: string): Promise<any> => { tab.push(op); throw new Error("no own tab in this test"); }, fetchEnd: async () => { tab.push("fetch_end"); return {}; } };
  const port = {
    features: () => new Set([SESSION_COOKIES_FEATURE]),
    request: async (op: string, body: Record<string, unknown>, wait: number) => {
      ops.push({ op, body: structuredClone(body), wait });
      return op === "session_cookies_read" ? { cookies: [{ ...SESSION }] } : { set: (body.cookies as unknown[]).length, failed: 0 };
    },
  };
  const r: Rig = await rig(t, { sessionCookies: () => sessionCookieCalls(() => own, () => port, true) });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  await r.registry.stopAll("stop");
  assert.ok(r.logs.includes(`profile ${A}: kept 1 session cookies in memory for its next start`), r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.ok(r.logs.includes(`profile ${A}: set the 1 session cookies kept from its last stop`), r.logs.join("\n"));
  assert.deepEqual(ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set"]);
  assert.ok(ops[0].wait > PROFILE_SESSION_READ_MS_MAC - 100 && ops[0].wait <= PROFILE_SESSION_READ_MS_MAC, `the read's bound: ${ops[0].wait}`);
  const setMs = PROFILE_SESSION_SET_MS_MAC + PROFILE_SESSION_SET_LATE_MS;
  assert.ok(ops[1].wait > setMs - 100 && ops[1].wait <= setMs, `the set's bound: ${ops[1].wait}`);
  assert.deepEqual(ops[1].body, { cookies: [SESSION] }, "C2's form, no expirationDate");
  assert.deepEqual(tab, [], "no own-tab command: no fetch window on the Mac");
  assert.ok(!r.logs.some((l) => l.includes(SESSION.name) || l.includes(SESSION.value)), "no log line names the cookie");
});

test("the session cookies across a stop on the Mac: the kit of the profile jobs, and of a travel, has no session-cookie calls (no read at a stop, no set at a start, no own-tab or op call), while a repo profile's kit has them", async (t) => {
  // Names and values are made up.
  const SESSION = { name: "made-up-mac-jobs-sid", value: "made-up-mac-jobs-sid-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: false, sameSite: "lax", session: true };
  const TRAVEL = "t-0123456789abcdef";
  const made: string[] = [], calls: [string, string][] = [];
  const r: Rig = await rig(t, { sessionCookies: (key) => {
    made.push(key);
    const own = { call: async (op: string): Promise<any> => { calls.push([key, op]); throw new Error("no own tab in this test"); }, fetchEnd: async () => { calls.push([key, "fetch_end"]); return {}; } };
    const port = {
      features: () => new Set([SESSION_COOKIES_FEATURE]),
      request: async (op: string, body: Record<string, unknown>) => {
        calls.push([key, op]);
        return op === "session_cookies_read" ? { cookies: [{ ...SESSION }] } : { set: (body.cookies as unknown[]).length, failed: 0 };
      },
    };
    return sessionCookieCalls(() => own, () => port, true);
  } });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(JOBS), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  await r.registry.stopAll("stop");
  assert.equal(await r.registry.wake(JOBS), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.deepEqual(calls, [[A, "session_cookies_read"], [A, "session_cookies_set"]], "only the repo profile reads and sets");
  assert.ok(r.logs.includes(`profile ${A}: kept 1 session cookies in memory for its next start`), r.logs.join("\n"));
  assert.ok(!r.logs.some((l) => l.startsWith(`profile ${JOBS}: `) && l.includes("session cookies")), r.logs.join("\n"));
  // A travel's kit, made but not started.
  r.registry.of(TRAVEL);
  assert.deepEqual([JOBS, TRAVEL, A].map((key) => "sessionCookies" in r.kits.get(key)!), [false, false, true]);
  assert.deepEqual(made, [A], "the kit asks for the calls only for the repo profile");
  // A program's write at the service's stop (C12): launchd stops the service 20 s after its SIGTERM.
  assert.equal(r.kits.get(A)!.sessionCookies!.shutdownMs, PROGRAM_KEEP_SHUTDOWN_MS_MAC);
});
