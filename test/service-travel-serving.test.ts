// The serving Mac's travel: the travel's Chrome, its model and the routing of the remote scopes (C11 and C12, the travel; the
// Mac profiles design, 6.8 and 6.12), with fakes (no Mac here): part 2's kit of mac-kit.ts and the registry, the real
// ServingTravels on a kept live travel, a fake carrier, fake shims on the travel's own link socket and a fake `open`. Nothing
// runs open, osascript, tmutil, a Chrome or a network call; every host, cookie, scope and key is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import { PROFILE_NOT_READY } from "../src/relay/endpoint.ts";
import { NOT_READY } from "../src/relay/model.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { SharedPackageFolder } from "../src/service/blanket/package-folder.ts";
import { BlanketTemplate } from "../src/service/blanket/template.ts";
import { checkRequest } from "../src/service/control.ts";
import type { TimeMachine } from "../src/service/jobs/store.ts";
import { RemoteMcp } from "../src/service/mcp/remote.ts";
import type { McpHandler } from "../src/service/mcp/port.ts";
import { AGENT_VERSION, RECEIVER_ID } from "../src/service/package/pins.ts";
import { sessionFiles, sweepProfiles } from "../src/service/profiles/chrome.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import { macProfileKit, MacProfilesFolder, type MacKit } from "../src/service/profiles/mac-kit.ts";
import { PROFILE_TEXT, RECEIVER_REPO_SCOPES, RECEIVER_TRAVEL_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT, Profiles } from "../src/service/profiles/registry.ts";
import { boxCause, RepoProfilesPart, type LocalScope } from "../src/service/profiles/wiring.ts";
import { Stage1a } from "../src/service/service.ts";
import { publicRaw } from "../src/service/signins/seal.ts";
import type { HeldAnswer } from "../src/service/starts-held.ts";
import type { Outcome } from "../src/service/travel/carrier.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { TravelPart } from "../src/service/travel/part.ts";
import { byRoute, removeTravelMark, sweepTravelMarks, travelItemsPart, travelScope } from "../src/service/travel/routing.ts";
import { LEASE_FILE, ServingTravels, TRAVEL_DIR, travelPaths, type ServingLease } from "../src/service/travel/serving.ts";
import { SERVING_TEXT } from "../src/service/travel/texts.ts";
import { BLANKET_PACKAGE_FOLDER, GiveBackSet, type MacStart } from "../src/service/unit/mac-chrome.ts";
import { UnitPart } from "../src/service/unit/part.ts";
import { Owner } from "../src/service/unit/owner.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { FakeReceiver, harness, raw, transportOf, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const APP = "/Applications/Google Chrome.app";
const VERSION = "158.0.8127.37";
const CONFIG = { enabled: true, chromeBin: "", chromeArgs: ["--force-dark-mode"], displaySize: "1280x900", lang: "en-US", timezone: "" };
const A = "acme.web", C = "other.tool", D = "third.repo";
const TRAVEL = "t-0123456789abcdef", TRAVEL2 = "t-fedcba9876543210";
const BOX = "mac1";
const S1 = `${BOX}/s1`, S2 = `${BOX}/s2`, S3 = `${BOX}/s3`;
const SHIM_PID = 4242;
const NAMES = ["box.example"];
const SECRETS = ["VAL-cookie-77", "STORE-SECRET-12", "PW-SECRET-3"];
const ORIGIN_PAIR = (() => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; })();
const PEER = ORIGIN_PAIR.pub.toString("base64");
const TOKEN = "tok-travel-made-up-1";
const FINGERPRINT = createHash("sha256").update(TOKEN).digest("hex");
const waitFor = async (f: () => boolean, what: string) => {
  const end = Date.now() + 10_000;
  while (!f()) { if (Date.now() > end) throw new Error(`waited too long for ${what}`); await new Promise((r) => setTimeout(r, 5)); }
};
const MIN = 60_000;

function writeLoad(profile: string, pkg: string, mark = "CD"): void {
  mkdirSync(join(profile, "Default"), { recursive: true });
  const secure = { extensions: { settings: { [RECEIVER_ID]: { path: pkg, location: 4, incognito: true } }, ui: { developer_mode: true } }, protection: { super_mac: mark } };
  writeFileSync(join(profile, "Default", "Secure Preferences"), JSON.stringify(secure));
}

class FakeTm implements TimeMachine {
  readonly excluded = new Set<string>();
  async isExcluded(folder: string) { return this.excluded.has(folder); }
  async addExclusion(folder: string) { this.excluded.add(folder); }
}

/** A request of channel main that a shim got: its op and, for a set_scopes, its scopes' values and `exclude`. */
type Seen = { op: string; scopes?: Record<string, unknown>; exclude?: unknown; scope?: unknown };

/** A receiver on a link socket: its hello lists `features`, and each request of channel main gets ok. */
function shim(path: string, features: string[], seen: Seen[]): Socket {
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
      seen.push({ op: q.op, ...(q.op === "set_scopes" ? { scopes: q.scopes, exclude: q.exclude } : {}), ...(q.op === "end_scope" ? { scope: q.scope } : {}) });
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : {} })}\n`);
    }
  });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: AGENT_VERSION, channels: ["main"], features: ["scopes", ...features] })}\n`));
  return s;
}

type Rig = Awaited<ReturnType<typeof rig>>;

/**
 * The serving Mac: part 2's kit and registry with a cap, the real ServingTravels over a fake carrier, and a Stage1a with the
 * parts of the service's wiring (service.ts): the travel items first, the repo profiles' part, the travel part. `receiver`:
 * the features of every shim's hello.
 */
async function rig(t: { after: (f: () => Promise<void> | void) => void }, o: { max?: number; receiver?: string[]; shared?: boolean; useWaitMs?: number; noShim?: boolean } = {}) {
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
  const giveBack = new GiveBackSet({ state, log });
  giveBack.start();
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
    state, procs: w.procs, launch: (p, e) => u.macBlanketLaunch(p, e), open: (b, a, how) => mac.open(b, a, how), pkg, proxy: { start: async () => 41_000, stop: async () => {}, listening: () => false },
    log, kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), foldCase: false, pollMs: 1, settleMs: 1,
  });
  mkdirSync(pkgDir, { recursive: true });
  writeLoad(template.profile, pkgDir, "OLD");
  writeFileSync(join(template.profile, "Default", "Preferences"), "{}");
  writeFileSync(join(template.profile, "Last Version"), `${VERSION}\n`);
  assert.ok(template.refresh());
  const tm = new FakeTm();
  const folder = new MacProfilesFolder({ state, uid: w.uid, tm, log });
  const travelFolder = new MacProfilesFolder({ state, uid: w.uid, tm, log, folder: join(state, TRAVEL_DIR) });
  const peer = { pid: SHIM_PID, parent: 0 };
  const reader: PeerReader = {
    form: "mac", peer: () => ({ pid: peer.pid, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === peer.pid ? { ppid: peer.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const jobsSessions = sessionFiles({ key: JOBS, paths: profilePaths(state, JOBS, linkSocket), procs: w.procs, log });
  const kits = new Map<string, MacKit>();
  const asked: string[] = [];
  const endScopes: [string, string][] = [];
  const make = macProfileKit({
    state, linkSocket, procs: w.procs, reader, shim: {}, launch: (p, e, q) => u.macBlanketLaunch(p, e, q), open: (b, a) => mac.open(b, a), guard: (b) => mac.guard(b),
    template, pkg, giveBack, folder, travelFolder, held: () => null, names: () => NAMES,
    seeds: { first: () => false, read: async () => {}, write: async () => {} }, seedHostsOf: () => [], seedTarget: () => ({ import: async () => ({ cookies_set: 0 }), clear: async () => {} }),
    model: (key) => { asked.push(key); return { notReady: () => null, named: () => true }; }, jobsSessions, update: () => null, log, disk: () => null,
    tcp: () => () => [],
    chrome: { kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), watchMs: 5 },
  });
  let now = 0;
  const uses = new Set<string>();
  let part!: RepoProfilesPart;
  const registry = new Profiles({
    make: (key) => {
      const k = make(key);
      const end = k.port.endScope.bind(k.port);
      k.port.endScope = (scope: string) => { endScopes.push([key, scope]); end(scope); };
      kits.set(key, k);
      return k;
    }, max: o.max ?? 3, log,
    boxCheck: () => folder.ensure(), boxCause: () => boxCause(state, run, w.uid) ?? folder.cause(), takes: () => part.takes(), held: () => gate,
    use: (key) => ({ inUse: uses.has(key), quietFor: uses.has(key) ? 0 : Infinity }),
    clock: () => now, sleep: async (ms) => { now += ms; await new Promise((r) => setTimeout(r, 1)); },
    idle: { ms: () => 600_000, everyMs: 3_600_000 }, ...(o.useWaitMs !== undefined ? { useWaitMs: o.useWaitMs } : {}),
  });
  let gate: HeldAnswer | null = null;
  // The serving box.
  const key = new TravelKey();
  const file = key.make();
  assert.ok(!("error" in file));
  key.take(file);
  const c = { now: 5_000_000, uptime: 400_000, boot: "BOOT-1" };
  const clock = { now: () => c.now, uptime: () => c.uptime, boot: () => c.boot };
  const sends: { box: string; kind: string; body: Record<string, unknown> }[] = [];
  const ctl = { start: { outcome: "unreachable" } as Outcome, shared: o.shared === true, listed: true, items: [] as { scope: string; box: string; travel: string | null }[] };
  const carrier = new TravelCarrier({ log });
  const serving: ServingTravels = new ServingTravels({
    state, linkSocket, clock, key, carrier: { send: async (box, kind, body) => { sends.push({ box, kind, body: structuredClone(body) }); return kind === "start" ? ctl.start : { outcome: "ok", data: {}, peer_key: null }; }, until: (f) => f() },
    chromes: registry.travelChromes(() => null), folder: travelFolder, keepAwake: { hold: () => {}, release: () => {} },
    repoMode: () => !ctl.shared, held: () => gate, idleMinutes: () => 15,
    send: { check: () => ({ error: "no" }), importTo: async () => ({ error: "no" }) }, signIns: () => {},
    emit: (row) => travelPart.changed(row), scopesChanged: () => part.setSessions(), log, sleep: () => new Promise(() => {}),
    listed: () => ctl.listed,
    forgotten: (travel) => { void registry.forget(travel); kits.delete(travel); removeTravelMark(state, travel); },
  });
  const travelPart = new TravelPart({ key, carrier, origin: null, serving, feature: true, log });
  let scopes: LocalScope[] = [];
  part = new RepoProfilesPart({
    profiles: registry, feature: true, log, scopes: () => scopes, modeChanged: () => {}, stopShared: async () => {},
    shared: { start: (req) => unitPart.ops.start(req), stop: (req) => unitPart.ops.stop(req) },
    port: (k) => (registry.has(k) ? kits.get(k)?.port ?? null : null),
    readyFacts: () => ({ chrome_version: VERSION, extension_version: AGENT_VERSION, endpoint: null }),
    travelScopes: () => serving.scopes().map((x) => ({ key: x.key, scopes: x.scopes.map((scope) => ({ scope, roots: [] })) })),
  });
  const items: ConstructorParameters<typeof Stage1a>[0]["parts"] = [
    travelItemsPart(serving),
    part.front, part, travelPart,
  ];
  const stage = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: items, repoProfiles: () => part.on(), keepRemote: () => true, log });
  const events: Record<string, unknown>[] = [];
  stage.attach((ev) => { events.push(ev); });
  const shims = new Map<string, { pid: number; s: Socket }>();
  const seen = new Map<string, Seen[]>();
  const host = setInterval(() => {
    if (o.noShim) return;
    for (const [k, kit] of kits) {
      const main = [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${kit.paths.profile}`) && !p.argv.some((a) => a.startsWith("--type=")));
      const had = shims.get(k);
      if (main && had?.pid !== main.pid && kit.chrome.chromeId()?.pid === main.pid) {
        had?.s.destroy();
        peer.parent = main.pid;
        if (!seen.has(k)) seen.set(k, []);
        shims.set(k, { pid: main.pid, s: shim(kit.paths.socket, o.receiver ?? ["scopes", RECEIVER_REPO_SCOPES, RECEIVER_TRAVEL_SCOPES], seen.get(k)!) });
      } else if (!main && had) { had.s.destroy(); shims.delete(k); }
    }
  }, 5);
  const config = async (keys: Record<string, unknown>) => { await stage.handle({ t: "req", id: "c", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, ...keys } as never); await part.settled(); };
  const sessions = (remote: { scope: string; travel?: string | null }[], local: { scope: string; key: string }[] = []) => {
    ctl.items = remote.map((x) => ({ scope: x.scope, box: x.scope.slice(0, x.scope.indexOf("/")), travel: x.travel ?? null }));
    scopes = local.map((x) => ({ scope: x.scope, roots: [], key: x.key }));
    return stage.handle({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], box: { hosts: [], cookie_names: [] },
      remote: remote.map((x) => ({ scope: x.scope, box: x.scope.slice(0, x.scope.indexOf("/")), list: "acme.web", mcp_token: FINGERPRINT, ...(x.travel !== undefined ? { travel: x.travel } : {}) })) } as never);
  };
  /** A travel that the service keeps (restore): its folder with the lease of a live travel, scopes `names`. */
  const keep = async (travel: string, names: string[], over: Partial<ServingLease> = {}) => {
    const p = travelPaths(state, travel, linkSocket);
    mkdirSync(join(state, TRAVEL_DIR), { recursive: true, mode: 0o700 });
    chmodSync(join(state, TRAVEL_DIR), 0o700);
    for (const d of [p.dir, p.profile, p.home]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
    const lease: ServingLease = { v: 1, travel, origin: BOX, repo: A, peer_key: PEER, scopes: names, state: "live", end_ms: c.now + 30 * MIN, boot: c.boot, origin_idle_minutes: 10, back_at_ms: null, back_note: null, ...over };
    writeFileSync(p.lease, JSON.stringify(lease), { mode: 0o600 });
    await serving.restore();
  };
  const pidOn = (k: string, paths: { profile: string }) => [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${paths.profile}`))?.pid ?? null;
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
    w, logs, state, run, linkSocket, opens, giveBack, kits, registry, part, stage, events, uses, config, sessions, keep, serving, sends, ctl, c, asked, endScopes, pidOn, folder, travelFolder, tm,
    seen: (k: string) => seen.get(k) ?? [], gate: (g: HeldAnswer | null) => { gate = g; }, advance: (ms: number) => { now += ms; },
    paths: (travel: string) => travelPaths(state, travel, linkSocket),
  };
}

const status = (r: Rig) => r.stage.status() as Record<string, any>;
const startArgs = (r: Rig, travel: string) => r.opens.filter((x) => x.args.includes(`--user-data-dir=${r.paths(travel).profile}`));

test("a remote item with no travel in repo mode: its first tool call asks (the start goes to its box, with its session) and, with the origin unreachable, gets the refusal's text with Retry-After 60 and no Chrome", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1 }]);
  assert.equal(r.serving.travelOf(S1), null, "no travel yet");
  const a = await r.serving.ask(S1, BOX);
  assert.deepEqual(a, { text: SERVING_TEXT.refused("unreachable"), retryAfter: 60 });
  assert.deepEqual(r.sends.map((s) => [s.box, s.kind, s.body]), [[BOX, "start", { session: "s1" }]]);
  assert.deepEqual(r.opens, [], "no Chrome starts for a refused start");
  assert.deepEqual(status(r).profiles, [], "no row of profiles");
});

test("a live travel: a call of its scope runs in the travel's Chrome, which starts with open -n -g on <state>/travel.noindex/t-.../profile, with its own proxy, its pid in the watcher's set and a share of the cap; it counts no row of `profiles`, and `travels` has its row", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(r.serving.travelOf(S1), TRAVEL);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  const starts = startArgs(r, TRAVEL);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].bundle, APP);
  assert.equal(starts[0].args[0], `--user-data-dir=${join(r.state, "travel.noindex", TRAVEL, "profile")}`);
  assert.ok(starts[0].args.some((a) => a.startsWith("--proxy-server=")), "its own address proxy");
  assert.ok(starts[0].args.includes("--no-startup-window"), "a quiet start");
  assert.deepEqual(r.sends, [], "a call of a live travel asks nothing of the origin");
  assert.deepEqual([...new Set(r.asked)], [TRAVEL], "its model is the travel's");
  const pid = r.pidOn(TRAVEL, r.paths(TRAVEL))!;
  assert.ok(pid > 0);
  assert.deepEqual(r.giveBack.agents().map((x) => x.pid), [pid], "the watcher's set holds the pid");
  assert.equal(r.registry.has(TRAVEL)!.counts(), true, "a use counts for the cap");
  const st = status(r);
  assert.deepEqual(st.profiles, [], "profiles leaves the travel's key out");
  assert.deepEqual((st.travels as { travel: string; role: string; state: string; scopes: string[] }[]).map((x) => [x.travel, x.role, x.state, x.scopes]), [[TRAVEL, "serving", "live", [S1]]]);
  assert.deepEqual(r.events.filter((e) => e.profile === TRAVEL), [], "no profile event of a travel's key");
  assert.ok(!r.logs.some((l) => l.includes("travel.noindex") && /cookie|secret/i.test(l)));
  const file = readFileSync(r.paths(TRAVEL).lease, "utf8");
  for (const s of SECRETS) assert.ok(!file.includes(s) && !r.logs.join("\n").includes(s), s);
  assert.ok(!r.logs.join("\n").includes(PEER), "no log line holds the origin's key");
});

test("the travel's set_scopes names its remote scopes with \"*\" and the box's names in `exclude`; a local scope of a repo profile is never on its link, and a remote scope never on a repo profile's", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }, { scope: S2, travel: TRAVEL }], [{ scope: "a1", key: A }]);
  await r.keep(TRAVEL, [S1, S2]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  await waitFor(() => r.seen(TRAVEL).some((x) => x.op === "set_scopes"), "the travel's set_scopes");
  const set = r.seen(TRAVEL).filter((x) => x.op === "set_scopes").at(-1)!;
  assert.deepEqual(set.scopes, { [S1]: "*", [S2]: "*" });
  assert.deepEqual(set.exclude, NAMES);
  await waitFor(() => r.seen(A).some((x) => x.op === "set_scopes"), "the repo profile's set_scopes");
  for (const x of r.seen(A).filter((y) => y.op === "set_scopes")) assert.deepEqual(Object.keys(x.scopes ?? {}), ["a1"], "no remote scope on a repo profile's link");
  for (const x of r.seen(TRAVEL).filter((y) => y.op === "set_scopes")) assert.ok(!("a1" in (x.scopes ?? {})), "no local scope on a travel's link");
});

// C11, the first call: a call while the travel comes gets the getting-ready 503; the use's bound (a seam of 5 s here)
// never admits a call to a travel's Chrome whose start still runs.
test("a live travel's use whose start (no first start) runs past the use's bound gets the getting-ready 503 with Retry-After 60, not an admit; the start goes on", async (t) => {
  const r = await rig(t, { useWaitMs: 5_000, noShim: true });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: SERVING_TEXT.gettingReady, retryAfter: 60 });
  assert.equal(r.registry.has(TRAVEL)?.chromeRunning(), true, "the start goes on");
});

test("a live travel's use whose bound passes in the cap's stop of an idle repo profile, before its own start, gets the getting-ready 503, not an admit", async (t) => {
  const r = await rig(t, { useWaitMs: 5_000, max: 1 });
  await r.config({ enabled: true, control: true, max_profiles: 1 });
  await r.sessions([{ scope: S1, travel: TRAVEL }], [{ scope: "a1", key: A }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  const chrome = r.kits.get(A)!.chrome, stop = chrome.stop.bind(chrome);
  let stopped: () => void = () => {};
  const slow = new Promise<void>((resolve) => { stopped = resolve; });
  chrome.stop = async (why) => { await slow; return stop(why); };
  try {
    assert.deepEqual(await r.serving.ask(S1, BOX), { text: SERVING_TEXT.gettingReady, retryAfter: 60 });
    assert.equal(r.registry.has(TRAVEL)?.chromeRunning(), false, "the travel's start has not begun");
  } finally { stopped(); }
});

test("a live travel's use whose start ends within the use's bound is admitted", async (t) => {
  const r = await rig(t, { useWaitMs: 20_000 });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
});

test("a receiver with no travel_scopes is not ready for a travel's link: the start fails with the too-old text and the Chrome stops", async (t) => {
  const r = await rig(t, { receiver: ["scopes", RECEIVER_REPO_SCOPES] });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  const a = await r.serving.ask(S1, BOX);
  assert.deepEqual(a, { text: PROFILE_NOT_READY.old, retryAfter: 60 });
  assert.ok(r.logs.some((l) => l.includes(PROFILE_TEXT.tooOld)), r.logs.join("\n"));
  assert.equal(r.registry.has(TRAVEL)!.chromeRunning(), false);
  // A receiver with repo_scopes alone is ready for a repo profile.
  r.sessions([], [{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
});

test("the shared way takes no travel: a call gets the shared_mode text with Retry-After 60, sends nothing and starts no Chrome", async (t) => {
  const r = await rig(t, { shared: true });
  await r.config({ enabled: true, control: true });
  await r.sessions([{ scope: S1 }]);
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: SERVING_TEXT.sharedMode, retryAfter: 60 });
  assert.deepEqual([r.sends, r.opens], [[], []]);
});

test("starts_held and the cap refuse a new travel's start before anything is sent; a live travel's use is the same as a repo profile's, in the cap of 3 with the profiles and jobs", async (t) => {
  const r = await rig(t, { max: 3 });
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1 }, { scope: S2, travel: TRAVEL }], [{ scope: "a1", key: A }]);
  const held: HeldAnswer = { text: "The agent browser starts no browser in a quiet window; try again later.", retryAfter: 60 };
  r.gate(held);
  assert.deepEqual(await r.serving.ask(S1, BOX), held);
  assert.deepEqual(r.sends, []);
  r.gate(null);
  // A, jobs and a live travel fill the cap of 3, each in use.
  await r.keep(TRAVEL, [S2]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(JOBS, { agent: true }), null, r.logs.join("\n"));
  assert.equal(await r.serving.ask(S2, BOX), null, r.logs.join("\n"));
  for (const k of [A, JOBS, TRAVEL]) r.uses.add(k);
  assert.deepEqual([A, JOBS, TRAVEL].map((k) => r.registry.has(k)!.counts()), [true, true, true], "the travel counts with the profiles and jobs");
  assert.equal(await r.registry.wake(C, { agent: true }), CAP_TEXT, "a fourth profile is refused");
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: CAP_TEXT, retryAfter: CAP_RETRY_AFTER_S }, "a new travel is refused");
  assert.deepEqual(r.sends, [], "nothing is sent");
  // An idle profile makes room for a repo profile's start: the travel in use stays.
  r.uses.delete(A);
  assert.equal(await r.registry.wake(C, { agent: true }), null, r.logs.join("\n"));
  assert.equal(r.registry.has(TRAVEL)!.counts(), true);
});

test("an idle travel Chrome is the oldest idle one at the cap: a repo profile's start stops it (cap) and its next call starts it again", async (t) => {
  const r = await rig(t, { max: 1 });
  await r.config({ enabled: true, control: true, max_profiles: 1 });
  await r.sessions([{ scope: S1, travel: TRAVEL }], [{ scope: "a1", key: A }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.equal(r.registry.has(TRAVEL)!.counts(), false, "the travel's Chrome stopped for the cap");
  assert.equal(r.serving.travelOf(S1), TRAVEL, "the travel stays; its folder stays");
  assert.ok(existsSync(r.paths(TRAVEL).lease));
  r.uses.add(A);
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: CAP_TEXT, retryAfter: 60 }, "no room while the profile is in use");
});

test("a dropped remote item ends its scope in the travel: end_scope goes to the travel's link, its next set_scopes leaves it out, and the travel's lease drops it; session_ended does the same", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }, { scope: S2, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1, S2]);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  await waitFor(() => r.seen(TRAVEL).some((x) => x.op === "set_scopes" && Object.keys(x.scopes ?? {}).length === 2), "both scopes on the link");
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await waitFor(() => r.endScopes.some(([k, x]) => k === TRAVEL && x === S2), "end_scope");
  await waitFor(() => r.seen(TRAVEL).filter((x) => x.op === "set_scopes").at(-1)!.scopes?.[S2] === undefined, "the next set_scopes");
  assert.deepEqual(r.serving.scopes(), [{ key: TRAVEL, scopes: [S1] }]);
  assert.deepEqual((JSON.parse(readFileSync(r.paths(TRAVEL).lease, "utf8")) as ServingLease).scopes, [S1]);
  await r.stage.handle({ t: "req", id: "e", op: "session_ended", by: { kind: "daemon", user: "ann", via: "daemon" }, scope: S1 } as never);
  await waitFor(() => r.endScopes.some(([k, x]) => k === TRAVEL && x === S1), "end_scope of the last scope");
  assert.deepEqual(r.endScopes, [[TRAVEL, S2], [TRAVEL, S1]], "only the travel's link got them");
  assert.deepEqual(r.serving.scopes(), [{ key: TRAVEL, scopes: [] }]);
});

test("a remote item that names a travel the service holds joins it; one that names an unknown key reads as no travel; a scope of one box never joins a travel of another box's key by name alone", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.keep(TRAVEL, [S1]);
  await r.sessions([{ scope: S1, travel: TRAVEL }, { scope: S2, travel: TRAVEL }, { scope: S3, travel: TRAVEL2 }, { scope: "mac2/s9", travel: TRAVEL }]);
  assert.deepEqual([r.serving.travelOf(S1), r.serving.travelOf(S2), r.serving.travelOf(S3), r.serving.travelOf("mac2/s9")], [TRAVEL, TRAVEL, null, null], "another box's scope never joins by the key alone");
  assert.deepEqual(r.serving.scopes(), [{ key: TRAVEL, scopes: [S1, S2] }]);
  assert.deepEqual(status(r).remote ?? null, null, "no remote_scopes feature in this hello: no remote key");
  // The status of a remote item has its travel with the feature (the hello's remote_scopes).
  const withFeature = new Stage1a({ agentDoor: { url: () => "x", state: () => ({ form: "pidfd" }) }, parts: [{ ops: {}, features: () => ["remote_scopes"] }], keepRemote: () => true });
  await withFeature.handle({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], box: { hosts: [], cookie_names: [] },
    remote: [{ scope: S1, box: BOX, list: A, mcp_token: FINGERPRINT, travel: TRAVEL }, { scope: S2, box: BOX, list: A, mcp_token: FINGERPRINT }] } as never);
  assert.deepEqual((withFeature.status() as any).remote, [{ scope: S1, box: BOX, list: A, mcp_token: true, travel: TRAVEL }, { scope: S2, box: BOX, list: A, mcp_token: true }]);
});

test("the shape of `remote[].travel`: a travel's key or none; any other form is a bad request, only for a service with the feature travel", async () => {
  const item = (extra: Record<string, unknown>) => ({ scope: S1, box: BOX, list: A, mcp_token: FINGERPRINT, ...extra });
  const req = (remote: unknown[]) => ({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], remote, box: { hosts: [], cookie_names: [] } });
  const withTravel = (op: string) => op === "set_sessions" || op === "travel_key";
  const without = (op: string) => op === "set_sessions";
  assert.equal(checkRequest(req([item({ travel: TRAVEL })]), withTravel), null);
  assert.equal(checkRequest(req([item({})]), withTravel), null);
  for (const bad of ["T-0123456789abcdef", "t-0123456789ABCDEF", "t-0123456789abcde", "", 5, null, { k: 1 }, ["t-0123456789abcdef"]]) {
    assert.equal(checkRequest(req([item({ travel: bad })]), withTravel), "bad request", JSON.stringify(bad));
  }
  assert.equal(checkRequest(req([item({ travel: 5 })]), without), null, "a service without the feature reads the field as no field");
});

test("a remote scope reaches no model of the main, a repo profile or the blanket: with no travel it has none (503, never the main model's), in the shared way too; with a travel it reaches the travel's model only, whose line gives it \"*\"", async () => {
  const fakes: Record<string, FakeReceiver> = { [A]: new FakeReceiver(), [TRAVEL]: new FakeReceiver() };
  const travelsOf: Record<string, string> = {};
  const made: string[] = [];
  const h = await harness({ profiles: { of: (s: string) => travelsOf[s] ?? null, transport: (k: string) => transportOf(fakes[k]), made: (k: string) => made.push(k), travelOnly: (s: string) => s.includes("/") }, remoteScopes: true } as any);
  try {
    await h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a", [S1]: "a" }, default: null });
    // The main line names the remote scope with a list, as the old way did: it still reaches no main model.
    const none = await raw(h.url(S1));
    assert.deepEqual([none.status, none.body], [503, NOT_READY.noList], "no travel: no model");
    assert.equal(made.length, 0, "no profile model was made for it");
    // A local scope keeps the main model.
    const local = await raw(h.url("s1"));
    assert.ok(local.ws, "a local scope reaches the main model");
    local.ws?.close();
    // With a travel: the travel's model, made at the first use of its key.
    travelsOf[S1] = TRAVEL;
    const line = (scopes: string[]) => ({ t: "allowlist", lists: {}, scopes: Object.fromEntries(scopes.map((s) => [s, "*"])), default: null, operator: "*", exclude: NAMES });
    fakes[TRAVEL].line({ t: "link", up: true, version: "0.3.23" });
    fakes[TRAVEL].line(line([S1]));
    const first = await raw(h.url(S1));
    assert.ok(made.includes(TRAVEL), JSON.stringify([first.status, first.body]));
    await until(() => h.relay.profileModel(TRAVEL)!.notReady() === null, "the travel's model to be ready");
    const travel = h.relay.profileModel(TRAVEL)!;
    assert.equal(travel.named(S1), true);
    assert.equal(travel.noList(S1), false, "the travel's line gives the remote scope \"*\"");
    assert.equal(h.relay.model.named(S1), true, "the main line names it, as the old way did");
    assert.equal(h.relay.profileModel(TRAVEL) !== h.relay.model, true);
    // A repo profile's line never gives a remote scope "*": the model of a repo profile parses it as no list.
    fakes[A].line({ t: "link", up: true, version: "0.3.23" });
    fakes[A].line(line([S1]));
    await until(() => h.relay.profileModel(A) !== null, "the repo profile's model");
    assert.equal(h.relay.profileModel(A)!.noList(S1), true, "a repo profile's model gives a remote scope no list");
    // A hook that throws reads as a remote scope with no model.
    delete travelsOf[S1];
  } finally { for (const f of Object.values(fakes)) f.input.end(); await h.close(); }
});

test("each 503 of the remote path carries Retry-After: 60 (also the readiness's, and a wake that gets the text of a refusal); a wake's own Retry-After stays", async (t) => {
  const handler = { request: async (_req: unknown, res: { writeHead(n: number): { end(b: string): void } }, _scope: string, browser?: (tool: string) => Promise<boolean>) => { if (browser && !(await browser("browser_tabs"))) return; res.writeHead(200).end("ran"); }, endSessions: () => {} } as unknown as McpHandler;
  let readiness: { controlOff: boolean; notReady: string | null; sites: number | null } = { controlOff: false, notReady: NOT_READY.link, sites: null };
  let wake: string | HeldAnswer | null = "The agent browser is getting ready: this repo's browser state travels to this box now; try again in a minute.";
  const remote = new RemoteMcp({ handler, readiness: () => readiness, use: { refusal: () => null, wake: async () => wake }, log: () => {} });
  remote.setSessions({ t: "req", id: "s", op: "set_sessions", remote: [{ scope: S1, box: BOX, list: A, mcp_token: FINGERPRINT }] } as never);
  const server = createServer((req, res) => remote.request(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); });
  const post = () => new Promise<{ status: number; body: string; retry: string | undefined }>((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } });
    httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: `/mcp/${S1}`, method: "POST", agent: false,
      headers: { Host: "localhost", Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d)).on("end", () => resolve({ status: res.statusCode ?? 0, body: text, retry: res.headers["retry-after"] as string | undefined }));
    }).on("error", reject).end(body);
  });
  const got = await post();
  assert.deepEqual([got.status, got.body, got.retry], [503, wake, "60"], "a wake's text with no wait of its own");
  wake = { text: "held", retryAfter: 17 };
  assert.deepEqual((await post()).retry, "17", "a wake's own Retry-After stays");
  wake = null;
  assert.deepEqual([(await post()).status, (await post()).retry], [503, "60"], "the readiness's 503 after a wake that gave null");
  readiness = { controlOff: true, notReady: null, sites: null };
  assert.deepEqual([(await post()).status, (await post()).retry], [503, "60"], "control off");
});

test("the service's start stops a Chrome of an earlier run on a travel folder (the sweep), never one on another path; the kept travel's folder stays", async (t) => {
  const r = await rig(t);
  const p = r.paths(TRAVEL);
  const left = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${p.profile}`, "--no-first-run"] });
  const near = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${p.profile}-x`] });
  const odd = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${join(r.state, "travel.noindex", "not-a-travel", "profile")}`] });
  const deep = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${join(p.dir, "x", "profile")}`] });
  const n = await sweepProfiles({ state: r.state, procs: r.w.procs, log: (l) => r.logs.push(l), sessions: sessionFiles({ key: JOBS, paths: profilePaths(r.state, JOBS, r.linkSocket), procs: r.w.procs, log: () => {} }), kill: (pid, sig) => r.w.kill(pid, sig), clock: () => r.w.now, sleep: (ms) => r.w.sleep(ms) });
  assert.equal(n, 1);
  assert.ok(!r.w.alive(left.pid));
  for (const x of [near, odd, deep]) assert.ok(r.w.alive(x.pid), x.argv.join(" "));
  await r.keep(TRAVEL, [S1]);
  assert.deepEqual(r.serving.rows().map((x) => [x.travel, x.state]), [[TRAVEL, "live"]]);
  for (const s of SECRETS) assert.ok(!r.logs.join("\n").includes(s));
  assert.ok(existsSync(join(p.dir, LEASE_FILE)));
});

test("the Chrome that a travel's import started quietly (no use, no share of the cap) is the first call's Chrome: the call adopts it with no new start, and it counts for the cap from then on", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.registry.travelChromes(() => null).wake(TRAVEL, { quiet: true }), null, r.logs.join("\n"));
  assert.equal(r.opens.length, 1);
  assert.deepEqual([r.registry.has(TRAVEL)!.chromeRunning(), r.registry.has(TRAVEL)!.counts()], [true, false], "quiet: no share of the cap");
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  assert.equal(r.opens.length, 1, "the same Chrome");
  assert.equal(r.registry.has(TRAVEL)!.counts(), true);
  assert.deepEqual(r.events, [], "no event for a travel's Chrome");
  await r.registry.travelChromes(() => null).stop(TRAVEL);
  assert.equal(r.registry.has(TRAVEL)!.chromeRunning(), false);
});

test("C12, the stops on a Mac: the registry's stop of a travel's Chrome waits for its last use; one just before the folder goes (a travel's end) does not wait, and it ends a wait that runs", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  const chromes = r.registry.travelChromes(() => null);
  assert.equal(await chromes.wake(TRAVEL, { quiet: true }), null, r.logs.join("\n"));
  const waits = (from: number) => r.logs.slice(from).filter((l) => l.startsWith(`profile ${TRAVEL}: the stop waits `)).length;
  // A use, then the way back's stop: it waits.
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  let from = r.logs.length;
  await chromes.stop(TRAVEL);
  assert.deepEqual([waits(from), r.registry.has(TRAVEL)!.chromeRunning()], [1, false], "the stop waited, then the Chrome stopped");
  // A use, then the stop before the folder goes: no wait.
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  from = r.logs.length;
  await chromes.stop(TRAVEL, { folderGoes: true });
  assert.deepEqual([waits(from), r.registry.has(TRAVEL)!.chromeRunning()], [0, false], "no wait");
  // A use, then a stop that waits and, right after it, the stop before the folder goes: the first one waits no more.
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  from = r.logs.length;
  await Promise.all([chromes.stop(TRAVEL), chromes.stop(TRAVEL, { folderGoes: true })]);
  assert.deepEqual([waits(from), r.registry.has(TRAVEL)!.chromeRunning()], [0, false], "the stop before the folder goes ended the wait");
});

// ------------------------------------------------------------------ the review's round

test("travelScope: with the serving role each remote scope but a job's is a travel's, whatever its liveness; byRoute never runs the main branch for it", () => {
  for (const scope of [S1, "box-9/session.2", "mac2/x"]) assert.equal(travelScope(scope, true), true, scope);
  for (const scope of ["jobs/pdf", "s1", "a.b", "jobs/x"]) assert.equal(travelScope(scope, true), false, scope);
  assert.equal(travelScope(S1, false), false, "no serving role: the old way");
  let main = 0;
  assert.equal(byRoute(true, () => "travel", () => { main++; return "main"; }), "travel");
  assert.equal(main, 0);
  assert.equal(byRoute(false, () => "travel", () => { main++; return "main"; }), "main");
});

test("service.ts: each hook that has a main branch (the sign-in act, type_secret, PageFetch, payment, the press and hold, readiness, the profile, the relay's travelOnly) asks travelRouted first, so a remote scope that is listed, not live or ended never falls through", () => {
  const src = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  const body = (anchor: string, len = 700) => { const i = src.indexOf(anchor); assert.ok(i >= 0, anchor); return src.slice(i, i + len); };
  assert.match(src, /const travelRouted = \(scope: string\): boolean => travelScope\(scope, serving !== null\);/, "no liveness in the test");
  for (const anchor of ["const payOf = ", "const actOf = ", "type: (c: Parameters<TypeSecret", "const fetchOf = ", "      hold: (scope) => {", "      readiness: (scope) => {", "const profileOf = ", "const mcpRefusal = ", "const mcpWake = "]) {
    assert.ok(body(anchor).includes("travelRouted("), anchor);
  }
  assert.ok(src.includes("travelOnly: travelRouted"));
  assert.ok(src.includes("if (travelRouted(scope)) return travelWake("), "the door's wake");
});

test("service.ts: a travel's model reports each committed main frame to the serving box's origins.json of the travel, and a repo profile's to its own", () => {
  const src = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  assert.ok(src.includes("if (travel) m.onCommitted((url) => serving?.committed(key, url));"));
  assert.ok(src.includes("m.onCommitted((url) => origins.committed(url));"));
});

test("service.ts: the serving box stops with the service and at a failed start, which zero its incoming parts", () => {
  const src = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  assert.ok(src.includes("} catch (e) { state.stopParts(); travelSignIns.clearAll(); serving?.stop();"), "the failed start");
  assert.ok(src.includes("      travelSignIns.clearAll();\n      serving?.stop();"), "the service's stop");
});

test("a travel's Chrome that the import started quietly and a first use that the cap refuses (the cap filled during the import): the quiet Chrome stops, the travel waits and its folder stays; the next use, with room, starts it", async (t) => {
  const r = await rig(t, { max: 1 });
  await r.config({ enabled: true, control: true, max_profiles: 1 });
  await r.sessions([{ scope: S1, travel: TRAVEL }], [{ scope: "a1", key: A }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.registry.travelChromes(() => null).wake(TRAVEL, { quiet: true }), null, r.logs.join("\n"));
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  r.uses.add(A);
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: CAP_TEXT, retryAfter: 60 });
  assert.equal(r.registry.has(TRAVEL)!.chromeRunning(), false, "no quiet Chrome runs uncounted");
  assert.ok(existsSync(r.paths(TRAVEL).lease), "the travel waits");
  r.uses.delete(A);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  assert.equal(r.registry.has(TRAVEL)!.counts(), true);
});

test("a repo profile's quiet Chrome (a travel's export at its origin) is adopted by a use too: no new start, and it counts from then on", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  r.sessions([], [{ scope: "a1", key: A }]);
  assert.equal(await r.registry.wake(A, { quiet: true }), null, r.logs.join("\n"));
  assert.deepEqual([r.opens.length, r.registry.has(A)!.counts()], [1, false]);
  assert.equal(await r.registry.wake(A, { agent: true }), null, r.logs.join("\n"));
  assert.deepEqual([r.opens.length, r.registry.has(A)!.counts()], [1, true]);
});

test("a scope that is no longer listed when the origin answers joins no travel: a new travel starts with no scope, a joined one gains none, and the call gets the getting-ready text", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1 }]);
  r.ctl.listed = false;
  r.ctl.start = { outcome: "ok", data: { travel: TRAVEL, repo: A, joined: false }, peer_key: PEER };
  assert.deepEqual(await r.serving.ask(S1, BOX), { text: SERVING_TEXT.gettingReady, retryAfter: 60 });
  assert.equal(r.serving.travelOf(S1), null);
  assert.deepEqual(r.serving.scopes(), [{ key: TRAVEL, scopes: [] }]);
  r.ctl.start = { outcome: "ok", data: { travel: TRAVEL, repo: A, joined: true }, peer_key: PEER };
  r.serving.ask(S2, BOX).catch(() => {});
  await waitFor(() => r.sends.filter((s) => s.kind === "start").length === 2, "the second start");
  await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual(r.serving.scopes(), [{ key: TRAVEL, scopes: [] }], "the joined travel gained no scope");
});

test("Stage1a keeps a remote item's travel only as a travel's key: any other value reads as none and is never echoed", async () => {
  const stage = new Stage1a({ agentDoor: { url: () => "x", state: () => ({ form: "pidfd" }) }, parts: [{ ops: {}, features: () => ["remote_scopes"] }], keepRemote: () => true });
  const item = (scope: string, travel: unknown) => ({ scope, box: BOX, list: A, mcp_token: FINGERPRINT, travel });
  await stage.handle({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], box: { hosts: [], cookie_names: [] },
    remote: [item(S1, 5), item(S2, { x: "VAL-cookie-77" }), item(S3, "t-0123456789ABCDEF"), item("mac1/s4", TRAVEL)] } as never);
  assert.deepEqual((stage.status() as any).remote.map((x: any) => x.travel), [undefined, undefined, undefined, TRAVEL]);
  assert.ok(!JSON.stringify(stage.status()).includes("VAL-cookie-77"));
});

test("a travel's end drops its part, its kit and its left mark (a sweep at the start takes those of travels with no folder); the relay forgets its model", async (t) => {
  const r = await rig(t);
  await r.config({ enabled: true, control: true, max_profiles: 3 });
  await r.sessions([{ scope: S1, travel: TRAVEL }]);
  await r.keep(TRAVEL, [S1]);
  assert.equal(await r.serving.ask(S1, BOX), null, r.logs.join("\n"));
  const mark = (k: string) => join(r.state, `sessions-mark-${k}.json`);
  writeFileSync(mark(TRAVEL), "{}");
  assert.ok(r.registry.has(TRAVEL) && r.kits.has(TRAVEL));
  r.serving.end({ travel: TRAVEL, mode: "drop" } as never);
  await waitFor(() => !existsSync(r.paths(TRAVEL).dir), "the folder to go");
  await waitFor(() => r.registry.has(TRAVEL) === null && !r.kits.has(TRAVEL) && !existsSync(mark(TRAVEL)), "the part, kit and mark to go");
  assert.equal(r.w.live.size === 0 || ![...r.w.live.values()].some((p) => p.argv.includes(`--user-data-dir=${r.paths(TRAVEL).profile}`)), true, "no Chrome on it");
  // The sweep at the start: a mark with no folder goes, one with a folder stays, others stay.
  writeFileSync(mark(TRAVEL), "{}");
  writeFileSync(mark(TRAVEL2), "{}");
  writeFileSync(join(r.state, "sessions-mark-acme.web.json"), "{}");
  writeFileSync(join(r.state, "sessions-mark.json"), "{}");
  assert.equal(sweepTravelMarks(r.state, [TRAVEL], (l) => r.logs.push(l)), 1);
  assert.deepEqual([existsSync(mark(TRAVEL)), existsSync(mark(TRAVEL2)), existsSync(join(r.state, "sessions-mark-acme.web.json")), existsSync(join(r.state, "sessions-mark.json"))], [true, false, true, true]);
  // The relay's model of a travel goes at its end and is made again for the same key only at a new use.
  const fake = new FakeReceiver();
  const h = await harness({ profiles: { of: () => null, transport: () => transportOf(fake), made: () => {} } } as any);
  try {
    const a = h.relay.profileModel(TRAVEL)!;
    assert.equal(h.relay.profileModel(TRAVEL), a);
    h.relay.forgetProfile(TRAVEL);
    assert.notEqual(h.relay.profileModel(TRAVEL), a);
  } finally { fake.input.end(); await h.close(); }
});
