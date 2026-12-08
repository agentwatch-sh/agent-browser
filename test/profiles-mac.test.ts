// The repo profiles in the Mac's service (C12, the repo profiles on the Mac; the Mac profiles design, sections 5.1 to 5.8),
// with fakes (no Mac here): the kit of mac-kit.ts through part 1's registry and RepoProfilesPart, the world of
// test/fake-unit-world.ts, a fake `open`, fake shims on the profiles' real link sockets, a fake Time Machine. Nothing runs
// open, osascript, tmutil or a Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import type { BlanketChrome, BlanketProxy } from "../src/service/blanket/chrome.ts";
import { SharedPackageFolder } from "../src/service/blanket/package-folder.ts";
import { BlanketPart, type BlanketPort } from "../src/service/blanket/part.ts";
import { BlanketTemplate, TEMPLATE_START, TEMPLATE_TEXT } from "../src/service/blanket/template.ts";
import type { TimeMachine } from "../src/service/jobs/store.ts";
import { WHY } from "../src/service/link/peer.ts";
import { AGENT_VERSION, RECEIVER_ID } from "../src/service/package/pins.ts";
import { sessionFiles, sweepProfiles } from "../src/service/profiles/chrome.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import { MAC_FOLDER_RETRY_MS, MAC_FOLDER_TEXT, macProfileKit, MacProfilesFolder, type MacKit } from "../src/service/profiles/mac-kit.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT, Profiles } from "../src/service/profiles/registry.ts";
import { BOX_FAILED_TEXT, boxCause, boxFailedOperator, RepoProfilesPart, type LocalScope } from "../src/service/profiles/wiring.ts";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import { remoteRefusedText, Stage1a } from "../src/service/service.ts";
import type { HeldAnswer } from "../src/service/starts-held.ts";
import { AGENTS_FILE } from "../src/watchback.ts";
import { BLANKET_PACKAGE_FOLDER, GiveBackSet, type MacStart } from "../src/service/unit/mac-chrome.ts";
import { useFailed } from "../src/service/unit/part.ts";
import { stateFolderRefusal, stopAll } from "../src/service/unit/stop-all.ts";
import { ChromeUnit } from "../src/service/unit/unit.ts";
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

/** A receiver on a profile's link socket: its hello lists repo_scopes, and each request of channel main gets ok. */
function shim(path: string): Socket {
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
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : {};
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

async function rig(t: { after: (f: () => Promise<void> | void) => void }, o: { ready?: boolean; tm?: FakeTm; max?: number; noShim?: boolean } = {}) {
  const w = new World();
  const logs = w.logs, log = (l: string) => { logs.push(l); };
  const run = join(w.dir, "run");
  mkdirSync(run, { mode: 0o700 });
  const linkSocket = join(run, "link.sock"), state = w.paths.state;
  const opens: { bundle: string; args: string[] }[] = [];
  const mac: MacStart = {
    app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: VERSION, google: !bin }),
    open: async (bundle, args, how) => {
      opens.push({ bundle, args });
      w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 });
      const profile = args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length);
      if (how?.front) writeLoad(profile, pkgDir, "NEW");
      return 0;
    },
    guard: async () => ({ finish: async () => {} }),
  };
  const u = new ChromeUnit(w.deps(new FakeTools(), { mac }));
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
  const giveBack = new GiveBackSet({ state, log });
  giveBack.start();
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
  const make = macProfileKit({
    state, linkSocket, procs: w.procs, reader, shim: {}, launch: (p, e, q) => u.macBlanketLaunch(p, e, q), open: (b, a) => mac.open(b, a), guard: (b) => mac.guard(b),
    template, pkg, giveBack, folder, held: () => gate?.text ?? null, names: () => ["box.example"],
    seeds: { first: () => false, read: async () => {}, write: async () => {} }, seedHostsOf: () => [], seedTarget: () => ({ import: async () => ({ cookies_set: 0 }), clear: async () => {} }),
    model: () => ({ notReady: () => null, named: () => true }), jobsSessions, update: () => null, log, disk: () => disk,
    tcp: (root) => { roots.set(`${roots.size}`, root); return () => []; },
    chrome: { kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), watchMs: 5 },
  });
  let now = 0;
  const uses = new Set<string>();
  let part!: RepoProfilesPart;
  const registry = new Profiles({
    make: (key) => { const k = make(key); kits.set(key, k); return k; }, max: o.max ?? 3, log,
    boxCheck: () => folder.ensure(), boxCause: () => boxCause(state, run, w.uid) ?? folder.cause(), takes: () => part.takes(), held: () => gate,
    use: (key) => ({ inUse: uses.has(key), quietFor: uses.has(key) ? 0 : Infinity }),
    clock: () => now, sleep: async (ms) => { now += ms; await new Promise((r) => setTimeout(r, 1)); },
    idle: { ms: () => 600_000, everyMs: 3_600_000 },
  });
  let scopes: LocalScope[] = [];
  part = new RepoProfilesPart({
    profiles: registry, feature: true, log, scopes: () => scopes, modeChanged: () => {}, stopShared: async () => {},
    shared: { start: async () => ({ data: {} }), stop: async () => ({ data: {} }) },
    port: (key) => (registry.has(key) ? kits.get(key)?.port ?? null : null),
    readyFacts: () => ({ chrome_version: VERSION, extension_version: AGENT_VERSION, endpoint: null }),
  });
  const blanket = new BlanketPart({
    chrome: { running: () => false, paths: { profile: "/nonexistent" } } as unknown as BlanketChrome, port: new BlanketFakePort(), model: () => null, removeCopy: () => {}, log,
    template, repoMode: () => part.on(), packageWaits: () => pkg.waiting(),
  });
  const stage = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part.front, blanket, part], repoProfiles: () => part.on() });
  const events: Record<string, unknown>[] = [];
  stage.attach((ev) => { events.push(ev); });
  // The host loop: each new Chrome on a profile gets a shim on that profile's link.
  const shims = new Map<string, { pid: number; s: Socket }>();
  const host = setInterval(() => {
    if (o.noShim) return;
    for (const [key, k] of kits) {
      const main = [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${k.paths.profile}`) && !p.argv.some((a) => a.startsWith("--type=")));
      const had = shims.get(key);
      if (main && had?.pid !== main.pid && k.chrome.chromeId()?.pid === main.pid) {
        had?.s.destroy();
        peer.parent = main.pid;
        shims.set(key, { pid: main.pid, s: shim(k.paths.socket) });
      } else if (!main && had) { had.s.destroy(); shims.delete(key); }
    }
  }, 5);
  const config = async (keys: Record<string, unknown>) => { await stage.handle({ t: "req", id: "c", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, ...keys } as never); await part.settled(); };
  const sessions = (list: { scope: string; key: string }[]) => { scopes = list.map((x) => ({ scope: x.scope, roots: [], key: x.key })); part.setSessions(); };
  const pidOn = (key: string) => [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${profilePaths(state, key, linkSocket).profile}`))?.pid ?? null;
  t.after(async () => {
    clearInterval(host);
    for (const x of shims.values()) x.s.destroy();
    await registry.shutdown();
    giveBack.close();
    w.close();
  });
  return {
    w, logs, state, run, linkSocket, opens, u, pkg, pkgDir, template, setUp, tm, folder, giveBack, peer, reader, kits, registry, part, stage, events, uses, config, sessions, pidOn,
    gate: (g: HeldAnswer | null) => { gate = g; }, disk: (d: string | null) => { disk = d; }, roots, advanceFolder: (ms: number) => { folderNow += ms; }, advance: (ms: number) => { now += ms; },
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
    assert.ok(r.opens[i].args.includes("--no-startup-window"), "the template's Last Version: a quiet start");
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
