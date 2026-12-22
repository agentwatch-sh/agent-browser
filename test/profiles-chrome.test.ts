// The Chrome of a repo profile (C12 and C11, the repo profiles): its persistent folder, its own Xvfb and X auth file, its
// own address proxy, the Preferences, the sweep at the service's start; and the unit's parts of its start (unit.ts:
// profilePlan, startOwnedXvfb, profileLaunch). The fake world of test/fake-unit-world.ts: no real Xvfb or Chrome runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { ProfileChrome, sessionFiles, sweepProfiles, type ProfileChromeDeps } from "../src/service/profiles/chrome.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import type { BlanketProxy } from "../src/service/blanket/chrome.ts";
import { blanketPaths } from "../src/service/blanket/chrome.ts";
import { proxyFlags, proxySwitchRefusal } from "../src/service/blanket/proxy.ts";
import { ChromeUnit, DEFAULT_CONFIG, StartError } from "../src/service/unit/unit.ts";
import { writeJsonDurable } from "../src/service/unit/record.ts";
import { markSessions, sessionsMark } from "../src/service/unit/sessions.ts";
import { AGENT_ARGS } from "../src/agent.ts";
import { RECEIVER_ID } from "../src/service/package/pins.ts";
import { World, FakeTools } from "./fake-unit-world.ts";

const LINK = "/run/ab/link.sock";
/** The session files of the profile jobs that the service shares with the sweep (C13's O25). */
const jobsFiles = (w: World, everyMs?: number) => sessionFiles({ key: JOBS, paths: profilePaths(w.paths.state, JOBS, LINK), procs: w.procs, log: (l) => w.logs.push(l), ...(everyMs !== undefined ? { everyMs } : {}) });

class FakeProxy implements BlanketProxy {
  on = false;
  port = 0;
  fail = false;
  private readonly events: string[];
  private readonly name: string;
  private static next = 42_000;
  constructor(events: string[], name: string) { this.events = events; this.name = name; }
  async start() {
    if (this.fail) throw Object.assign(new Error("no"), { code: "EADDRINUSE" });
    if (!this.on) { this.on = true; this.port = FakeProxy.next++; this.events.push(`${this.name} proxy start ${this.port}`); }
    return this.port;
  }
  async stop() { if (this.on) this.events.push(`${this.name} proxy stop`); this.on = false; }
  listening() { return this.on; }
}

function rig(chromeArgs: string[] = ["--force-dark-mode"], extra: { tools?: FakeTools; prepare?: { run: (c: { version: string }) => string; lastFile: () => null } } = {}) {
  const w = new World();
  const tools = extra.tools ?? new FakeTools();
  const events: string[] = [];
  // `late.on`: an Xvfb opens its display's socket one turn after its spawn, as a real one does after a while.
  const late = { on: false };
  // The unit spawns each profile's Xvfb: its -auth file names the profile.
  const unitSpawn = (argv: string[], env: Record<string, string>) => {
    events.push(`${basename(dirname(argv[argv.indexOf("-auth") + 1]))} spawn Xvfb`);
    if (!late.on || !argv[0].endsWith("Xvfb")) return w.spawn(argv, env);
    w.behave.Xvfb = ["nosocket"];
    const p = w.spawn(argv, env);
    setImmediate(() => writeFileSync(join(w.xRoot, ".X11-unix", `X${argv[1].slice(1)}`), ""));
    return p;
  };
  const u = new ChromeUnit(w.deps(tools, { displays: { first: 173, last: 176 }, spawn: unitSpawn, ...(extra.prepare ? { prepare: extra.prepare } : {}) }));
  u.config = extra.tools ? { ...DEFAULT_CONFIG, chromeArgs } : { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium", chromeArgs };
  const hostFiles: string[] = [];
  const mk = (key: string, over: Partial<ProfileChromeDeps> = {}) => {
    const paths = profilePaths(w.paths.state, key, LINK);
    const proxy = new FakeProxy(events, key);
    const chrome = new ProfileChrome({
      key, paths, procs: w.procs, plan: () => u.profilePlan(), display: (xauth) => u.startOwnedXvfb(xauth), launch: (plan, o) => u.profileLaunch(plan, o),
      proxy, hostFiles: () => { hostFiles.push(key); }, log: (l) => w.logs.push(l), watchMs: 5,
      spawn: (argv, env) => { events.push(`${key} spawn chrome`); return w.spawn(argv, env); },
      kill: (pid, sig) => w.kill(pid, sig), clock: () => w.now, sleep: (ms) => w.sleep(ms), ...over,
    });
    return { chrome, paths, proxy };
  };
  return { w, u, tools, events, hostFiles, mk, late };
}

const chromeOf = (w: World, profile: string) => [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${profile}`) && !p.argv[0].endsWith("Xvfb"));
const xvfbOf = (w: World, xauth: string) => w.named("Xvfb").find((p) => p.argv.includes(xauth));
const until = async (f: () => boolean) => { const end = Date.now() + 2_000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); };

test("two profiles get two folders, two displays with their own Xvfb and X auth file, and two sockets; each Chrome has the main Chrome's binary and flags with its own user-data-dir, HOME and proxy flags", async () => {
  const { w, u, events, hostFiles, mk } = rig();
  try {
    const a = mk("acme.web"), b = mk("no-repo");
    await a.chrome.start();
    await b.chrome.start();
    const ca = chromeOf(w, a.paths.profile)!, cb = chromeOf(w, b.paths.profile)!;
    const xa = xvfbOf(w, a.paths.xauth)!, xb = xvfbOf(w, b.paths.xauth)!;
    assert.deepEqual([a.chrome.display(), b.chrome.display()], [173, 174]);
    assert.deepEqual(xa.argv.slice(1), [":173", "-nolisten", "tcp", "-auth", a.paths.xauth, "-screen", "0", "1280x900x24"]);
    assert.deepEqual(xb.argv.slice(1, 6), [":174", "-nolisten", "tcp", "-auth", b.paths.xauth]);
    for (const p of [a.paths, b.paths]) assert.equal(statSync(p.xauth).mode & 0o777, 0o600, "an X auth file of its own");
    assert.notEqual(readFileSync(a.paths.xauth).toString("hex"), readFileSync(b.paths.xauth).toString("hex"), "a cookie of its own");
    assert.deepEqual([ca.env!.DISPLAY, ca.env!.XAUTHORITY, ca.env!.HOME], [":173", a.paths.xauth, a.paths.home]);
    assert.deepEqual([cb.env!.DISPLAY, cb.env!.XAUTHORITY, cb.env!.HOME], [":174", b.paths.xauth, b.paths.home]);
    assert.equal(ca.env!.AGENTWATCH_TOKEN, undefined, "no token reaches it");
    // The main Chrome's argv (unit.ts, chromeLaunch) with the profile's user-data-dir and its own proxy's flags before the chrome_args.
    const fa = proxyFlags(a.proxy.port), fb = proxyFlags(b.proxy.port);
    assert.notEqual(a.proxy.port, b.proxy.port);
    assert.deepEqual(ca.argv, ["/usr/bin/chromium", `--user-data-dir=${a.paths.profile}`, ...AGENT_ARGS, "--password-store=basic", "--silent-debugger-extension-api", "--enable-unsafe-swiftshader",
      "--lang=en-US", "--window-position=0,0", "--window-size=1280,900", ...fa, "--force-dark-mode", "about:blank"]);
    assert.ok(cb.argv.includes(`--user-data-dir=${b.paths.profile}`) && fb.every((f) => cb.argv.includes(f)) && !cb.argv.includes(fa[0]));
    assert.deepEqual(events, ["acme.web spawn Xvfb", `acme.web proxy start ${a.proxy.port}`, "acme.web spawn chrome", "no-repo spawn Xvfb", `no-repo proxy start ${b.proxy.port}`, "no-repo spawn chrome"],
      "the proxy right before its Chrome, after its Xvfb");
    assert.notEqual(a.paths.socket, b.paths.socket);
    assert.deepEqual([a.paths.socket, b.paths.socket], ["/run/ab/link-acme.web.sock", "/run/ab/link-no-repo.sock"]);
    assert.deepEqual(hostFiles, ["acme.web", "no-repo"]);
    for (const p of [a.paths, b.paths]) {
      for (const d of [join(w.paths.state, "profiles"), p.dir, p.profile, p.home, join(p.home, "Downloads")]) assert.equal(statSync(d).mode & 0o777, 0o700, d);
      const prefs = JSON.parse(readFileSync(join(p.profile, "Default", "Preferences"), "utf8"));
      assert.equal(prefs.download.default_directory, join(p.home, "Downloads"));
      assert.equal(prefs.credentials_enable_service, false);
      assert.equal(prefs.profile.password_manager_enabled, false);
      assert.equal(prefs.autofill.enabled, false);
      assert.deepEqual(prefs.extensions.settings[RECEIVER_ID], { incognito: true, newAllowFileAccess: true });
      assert.equal(prefs.history, undefined, "no history key in a repo's profile");
    }
    assert.deepEqual(a.chrome.chromeId(), { pid: ca.pid, start: ca.start });
    assert.deepEqual(b.chrome.chromeId(), { pid: cb.pid, start: cb.start });
    assert.ok(a.chrome.running() && b.chrome.running());
    // The unit holds neither display: no main Chrome, no unit record, no unit display.
    assert.deepEqual([u.running(), u.xDisplay(), existsSync(w.paths.unitFile)], [false, null, false]);
    await a.chrome.start();
    assert.equal(w.named("Xvfb").length, 2, "a start while it runs starts nothing");
  } finally { w.close(); }
});

test("the folder stays after a stop; the Chrome, its Xvfb and its proxy stop; the next start reuses the folder on a new display and a new proxy", async () => {
  const { w, events, mk } = rig();
  try {
    const a = mk("acme.web");
    await a.chrome.start();
    const ca = chromeOf(w, a.paths.profile)!, xa = xvfbOf(w, a.paths.xauth)!;
    writeFileSync(join(a.paths.profile, "Default", "Cookies"), "the repo's cookies");
    writeFileSync(join(a.paths.home, "Downloads", "file.pdf"), "x");
    assert.equal(await a.chrome.stop("idle"), true);
    assert.deepEqual([w.alive(ca.pid), w.alive(xa.pid), a.proxy.listening()], [false, false, false]);
    assert.ok(w.signals.some(([p, s]) => Math.abs(p) === ca.pid && s === "SIGTERM"));
    assert.deepEqual([a.chrome.running(), a.chrome.chromeId(), a.chrome.display()], [false, null, null]);
    assert.deepEqual(events.slice(-1), ["acme.web proxy stop"]);
    assert.ok(w.logs.includes("profile acme.web: the Chrome stopped (idle)"));
    assert.ok(existsSync(join(a.paths.profile, "Default", "Cookies")) && existsSync(join(a.paths.home, "Downloads", "file.pdf")), "the folder stays");
    const port = a.proxy.port;
    await a.chrome.start();
    assert.equal(readFileSync(join(a.paths.profile, "Default", "Cookies"), "utf8"), "the repo's cookies", "the next start reuses the folder");
    assert.ok(a.proxy.listening() && a.proxy.port !== port);
    assert.notEqual(chromeOf(w, a.paths.profile)!.pid, ca.pid);
    assert.equal(await a.chrome.stop("stop"), true);
    assert.equal(await a.chrome.stop("stop"), false, "nothing ran");
    assert.ok(existsSync(a.paths.dir));
  } finally { w.close(); }
});

test("historyPrefs only for jobs: the jobs profile gets history saving off at each start; a repo's profile keeps the operator's history setting and gets no history key", async () => {
  const { w, mk } = rig();
  try {
    const jobs = mk(JOBS), repo = mk("acme.web"), bare = mk("no-repo");
    await jobs.chrome.start();
    const jp = join(jobs.paths.profile, "Default", "Preferences");
    assert.equal(JSON.parse(readFileSync(jp, "utf8")).history.saving_disabled, true);
    await jobs.chrome.stop("idle");
    writeFileSync(jp, JSON.stringify({ history: { saving_disabled: false }, keep: 1 }));
    await jobs.chrome.start();
    assert.deepEqual([JSON.parse(readFileSync(jp, "utf8")).history.saving_disabled, JSON.parse(readFileSync(jp, "utf8")).keep], [true, 1], "each start writes it again");
    mkdirSync(join(repo.paths.profile, "Default"), { recursive: true, mode: 0o700 });
    const rp = join(repo.paths.profile, "Default", "Preferences");
    writeFileSync(rp, JSON.stringify({ history: { saving_disabled: false }, session: { restore_on_startup: 1 } }));
    await repo.chrome.start();
    const r = JSON.parse(readFileSync(rp, "utf8"));
    assert.deepEqual([r.history, r.session], [{ saving_disabled: false }, { restore_on_startup: 1 }], "the operator's keys stay");
    assert.equal(r.credentials_enable_service, false, "with the agent Preferences");
    await bare.chrome.start();
    assert.equal(JSON.parse(readFileSync(join(bare.paths.profile, "Default", "Preferences"), "utf8")).history, undefined);
    assert.equal(existsSync(join(w.paths.state, "history-pref.json")), false, "the kept value stays the shared profile's");
  } finally { w.close(); }
});

test("the service's start stops each leftover Chrome on a profile folder and its Xvfb (the sweep by --user-data-dir), never another Chrome, and adopts none", async () => {
  const { w, mk } = rig();
  try {
    const a = profilePaths(w.paths.state, "acme.web", LINK), j = profilePaths(w.paths.state, JOBS, LINK);
    const left = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${a.profile}`, "--no-first-run"] });
    const child = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${a.profile}`], ppid: left.pid, pgrp: left.pid });
    const leftJobs = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${j.profile}`] });
    const leftX = w.add({ argv: ["/usr/bin/Xvfb", ":175", "-nolisten", "tcp", "-auth", a.xauth, "-screen", "0", "1280x900x24"], display: 175 });
    const main = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`] });
    const blanket = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${blanketPaths(w.paths.state, LINK).profile}`] });
    const near = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${a.profile}-x`] });
    const deep = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${join(a.dir, "x", "profile")}`] });
    const unread = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${join(w.paths.state, "profiles", "unread-repo", "profile")}`] });
    const mainX = w.add({ argv: ["/usr/bin/Xvfb", ":176", "-nolisten", "tcp", "-auth", w.paths.xauth], display: 176 });
    const stranger = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${a.profile}`], uid: w.uid + 1 });
    // The real kill's group form (unit.ts, signalGroup): a leader's signal ends its group.
    const group = (p: number, s: string) => w.kill(w.procs.stat(p)?.pgrp === p ? -p : p, s);
    const n = await sweepProfiles({ state: w.paths.state, procs: w.procs, log: (l) => w.logs.push(l), sessions: jobsFiles(w), kill: group, clock: () => w.now, sleep: (ms) => w.sleep(ms) });
    assert.equal(n, 3, "two Chromes and one Xvfb");
    for (const p of [left, child, leftJobs, leftX]) assert.ok(!w.alive(p.pid), p.argv.join(" "));
    for (const p of [main, blanket, near, deep, unread, mainX, stranger]) assert.ok(w.alive(p.pid), `never signalled: ${p.argv.join(" ")}`);
    assert.ok(!w.signals.some(([p]) => Math.abs(p) === child.pid), "one signal to the tree's root and its group");
    assert.ok(w.logs.includes(`profiles: the service's start stopped a Chrome on the profile acme.web of an earlier run (pid ${left.pid})`));
    assert.ok(w.logs.includes(`profiles: the service's start stopped an Xvfb of the profile acme.web of an earlier run (pid ${leftX.pid})`));
    // Nothing is adopted: a new ProfileChrome holds no Chrome, and its start starts a new one.
    const fresh = mk("acme.web");
    assert.deepEqual([fresh.chrome.running(), fresh.chrome.chromeId(), fresh.chrome.display()], [false, null, null]);
    await fresh.chrome.start();
    assert.ok(fresh.chrome.running() && fresh.chrome.chromeId()!.pid !== left.pid);
    // A start stops a Chrome on its own profile that it does not hold (a leftover would take the start's arguments and exit).
    await fresh.chrome.stop("idle");
    const again = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${a.profile}`] });
    const againX = w.add({ argv: ["/usr/bin/Xvfb", ":175", "-auth", a.xauth], display: 175 });
    await fresh.chrome.start();
    assert.ok(!w.alive(again.pid) && !w.alive(againX.pid));
    assert.ok(w.logs.includes(`profile acme.web: stopped a Chrome on the profile that the service did not hold (pid ${again.pid})`));
    assert.ok(fresh.chrome.running());
  } finally { w.close(); }
});

test("each start runs behind an address proxy of its own: the proxy stops with its Chrome at a failed start and at an exit by itself (with its Xvfb); a proxy that cannot start starts no Chrome", async () => {
  const { w, events, mk } = rig();
  try {
    const a = mk("acme.web"), b = mk("no-repo");
    await b.chrome.start();
    // A Chrome that exits at its start: its proxy and its Xvfb stop.
    w.behave.chromium = ["exit"];
    await assert.rejects(a.chrome.start(), /^Error: Chrome exited at start \(exit 1\)$/);
    assert.deepEqual([a.proxy.listening(), xvfbOf(w, a.paths.xauth)], [false, undefined]);
    assert.deepEqual(events.slice(-3), [`acme.web proxy start ${a.proxy.port}`, "acme.web spawn chrome", "acme.web proxy stop"]);
    // A proxy that cannot start: no Chrome, and its Xvfb stops.
    a.proxy.fail = true;
    const spawned = w.spawned.length;
    await assert.rejects(a.chrome.start(), (e: Error) => e.message === "the address proxy could not start (EADDRINUSE)");
    assert.equal(w.spawned.filter((p) => !p.argv[0].endsWith("Xvfb")).length, w.spawned.slice(0, spawned).filter((p) => !p.argv[0].endsWith("Xvfb")).length, "no Chrome without its proxy");
    assert.equal(xvfbOf(w, a.paths.xauth), undefined);
    a.proxy.fail = false;
    // An exit by itself: the watch stops its proxy and its Xvfb, and the other profile runs on.
    await a.chrome.start();
    const xa = xvfbOf(w, a.paths.xauth)!;
    w.end(a.chrome.chromeId()!.pid);
    await until(() => !a.proxy.listening() && !w.alive(xa.pid));
    assert.deepEqual([a.proxy.listening(), w.alive(xa.pid), a.chrome.running()], [false, false, false]);
    assert.ok(w.logs.includes("profile acme.web: the Chrome exited by itself; its address proxy and its Xvfb stop"));
    assert.ok(b.chrome.running() && b.proxy.listening(), "only its own profile");
    // An Xvfb that ends under a running Chrome: the watch stops that Chrome and its proxy.
    await a.chrome.start();
    const ca = chromeOf(w, a.paths.profile)!;
    w.end(xvfbOf(w, a.paths.xauth)!.pid);
    await until(() => !w.alive(ca.pid) && !a.proxy.listening());
    assert.deepEqual([w.alive(ca.pid), a.proxy.listening(), a.chrome.running()], [false, false, false]);
    // The next start makes a new proxy and a new display.
    await a.chrome.start();
    assert.ok(a.chrome.running() && a.proxy.listening());
  } finally { w.close(); }
});

test("a config whose chrome_args hold a switch that the blanket Chrome refuses fails the profile's start with its reason, before its proxy, its Xvfb and its Chrome", async () => {
  for (const bad of ["--no-proxy-server", "--proxy-server=socks5://10.0.0.1:1080", "--proxy-pac-url=http://10.0.0.1/p.pac", "--proxy-auto-detect", "--proxy-bypass-list=*",
    "--webrtc-ip-handling-policy=default", "-Proxy-Server=x", "/proxy-server", "--load-extension=/opt/ext", "--disable-extensions-except=/opt/ext"]) {
    const { w, events, mk } = rig(["--force-dark-mode", bad]);
    try {
      const a = mk("acme.web");
      const name = bad.trim().replace(/^[-/]+/, "").split("=")[0].toLowerCase();
      await assert.rejects(a.chrome.start(), (e: Error) => e.message === `the config's chrome_args hold --${name}, which would take the repo's Chrome past its address proxy`, bad);
      assert.deepEqual([events, w.spawned], [[], []], `no proxy, no Xvfb and no Chrome for ${bad}`);
    } finally { w.close(); }
  }
  assert.equal(proxySwitchRefusal(["--proxy-server=x"]), "the config's chrome_args hold --proxy-server, which would take the blanket Chrome past its address proxy", "the blanket Chrome's own text stays");
});

test("a profile's folder is never made through a link, and a profiles folder or profile folder that is not the service user's with mode 0700 fails the start", async () => {
  const { w, mk } = rig();
  try {
    const a = mk("acme.web");
    const target = join(w.dir, "elsewhere");
    mkdirSync(target, { mode: 0o700 });
    mkdirSync(join(w.paths.state, "profiles"), { mode: 0o700 });
    symlinkSync(target, a.paths.dir);
    await assert.rejects(a.chrome.start(), (e: Error) => e.message === "the profile's folder could not be made (the folder profiles/acme.web is not a folder)");
    assert.deepEqual(w.spawned, [], "no Xvfb and no Chrome");
    assert.ok(!existsSync(join(target, "profile")));
    const b = mk("no-repo");
    mkdirSync(b.paths.dir);
    chmodSync(b.paths.dir, 0o755);
    await assert.rejects(b.chrome.start(), (e: Error) => e.message === "the profile's folder could not be made (the folder profiles/no-repo is not the service user's with mode 0700)");
    assert.deepEqual(w.spawned, []);
  } finally { w.close(); }
});

test("the unit's parts of a profile's start: profilePlan stages the agent package for the tools folder's copy with no Xvfb and no main Chrome; startOwnedXvfb skips a display in use and writes no unit record; Linux only", async () => {
  const tools = new FakeTools();
  tools.versions = ["157.0.7000.1-1"];
  const prepared: string[] = [];
  const { w, u, mk } = rig(["--force-dark-mode"], { tools, prepare: { run: (c) => { prepared.push(c.version); return "0.3.17"; }, lastFile: () => null } });
  try {
    const plan = await u.profilePlan();
    assert.deepEqual(plan, { binary: tools.copy("157.0.7000.1-1").binary, version: "157.0.7000.1-1", google: true, chromeArgs: ["--force-dark-mode"] });
    assert.deepEqual(prepared, ["157.0.7000.1-1"], "the CRX staged and the copy's external extensions file written");
    assert.deepEqual([w.spawned, u.running()], [[], false]);
    // A display in use (its socket) is skipped; the owned Xvfb is not the unit's.
    writeFileSync(join(w.xRoot, ".X11-unix", "X173"), "");
    const a = mk("acme.web");
    await a.chrome.start();
    assert.equal(a.chrome.display(), 174);
    const ca = chromeOf(w, a.paths.profile)!;
    assert.deepEqual([ca.argv[0], ca.env!.CHROME_VERSION_EXTRA], [tools.copy("157.0.7000.1-1").binary, "stable"]);
    assert.deepEqual([u.xDisplay(), existsSync(w.paths.unitFile), existsSync(w.paths.xauth)], [null, false, false]);
    // A config that a start refuses fails the plan with the unit's text.
    u.config = { ...u.config!, enabled: false };
    await assert.rejects(u.profilePlan(), (e: Error) => e instanceof StartError && e.message === "browser.enabled is false in config");
  } finally { w.close(); }
  const m = new World();
  try {
    const mac = new ChromeUnit(m.deps(new FakeTools(), { mac: {} as never }));
    mac.config = { ...DEFAULT_CONFIG };
    await assert.rejects(mac.profilePlan(), (e: Error) => e instanceof StartError && e.message === "per-repo profiles run on Linux only");
    await assert.rejects(mac.startOwnedXvfb("/x"), (e: Error) => e instanceof StartError && e.message === "per-repo profiles run on Linux only");
  } finally { m.close(); }
});

test("two owned Xvfb starts at the same time never get one display, also while an Xvfb has not opened its socket yet (the unit's display lock)", async () => {
  const { w, u, late } = rig();
  try {
    late.on = true;
    const [x1, x2] = await Promise.all([u.startOwnedXvfb(join(w.dir, "xauth-1")), u.startOwnedXvfb(join(w.dir, "xauth-2"))]);
    assert.deepEqual([x1.display, x2.display].sort(), [173, 174]);
    assert.ok(w.alive(x1.pid) && w.alive(x2.pid));
    assert.deepEqual(w.named("Xvfb").map((p) => p.argv[1]).sort(), [":173", ":174"]);
  } finally { w.close(); }
});

test("a start that fails after its Xvfb and its proxy (a launch that throws, a late refusal of chrome_args, a spawn that throws) leaves no Chrome, and its proxy and its Xvfb stop", async () => {
  const { w, u, events, mk } = rig();
  try {
    const base = u.config!;
    const cases: [string, Partial<ProfileChromeDeps>, string][] = [
      ["a launch that throws", { launch: (plan, o) => { u.config = { ...base, enabled: false }; return u.profileLaunch(plan, o); } }, "browser.enabled is false in config"],
      ["a late refusal", { launch: (plan, o) => { u.config = { ...base, chromeArgs: ["--proxy-server=socks5://10.0.0.1:1080"] }; return u.profileLaunch(plan, o); } },
        "the config's chrome_args hold --proxy-server, which would take the repo's Chrome past its address proxy"],
      ["a spawn that throws", { spawn: () => { throw Object.assign(new Error("no"), { code: "ENOENT" }); } }, "Chrome could not start (ENOENT)"],
    ];
    for (const [what, over, text] of cases) {
      u.config = base;
      const a = mk("acme.web", over);
      await assert.rejects(a.chrome.start(), (e: Error) => e.message === text, what);
      assert.deepEqual([a.proxy.listening(), xvfbOf(w, a.paths.xauth), chromeOf(w, a.paths.profile)], [false, undefined, undefined], what);
      assert.deepEqual(events.slice(-3), ["acme.web spawn Xvfb", `acme.web proxy start ${a.proxy.port}`, "acme.web proxy stop"], what);
      assert.deepEqual([a.chrome.running(), a.chrome.chromeId(), a.chrome.display()], [false, null, null], what);
    }
  } finally { w.close(); }
});

test("a Chrome whose Xvfb ended stops at the next start, also when that start fails at its plan", async () => {
  const { w, u, mk } = rig();
  try {
    const a = mk("acme.web", { watchMs: 600_000 });
    await a.chrome.start();
    const ca = chromeOf(w, a.paths.profile)!;
    w.end(xvfbOf(w, a.paths.xauth)!.pid);
    assert.deepEqual([a.chrome.running(), w.alive(ca.pid)], [false, true]);
    u.config = { ...u.config!, enabled: false };
    await assert.rejects(a.chrome.start(), (e: Error) => e instanceof StartError && e.message === "browser.enabled is false in config");
    assert.equal(w.alive(ca.pid), false, "no Chrome stays with no holder");
    assert.ok(w.logs.includes(`profile acme.web: stopped its Chrome, whose Xvfb had ended (pid ${ca.pid})`), w.logs.join("\n"));
  } finally { w.close(); }
});

test("profilePlan leaves the main Chrome's state as it is: an adopted main Chrome with no chrome_bin keeps no staged package, and a running main Chrome's binary serves with no new plan", async () => {
  const v = "157.0.7000.1-1";
  const tools = new FakeTools();
  tools.versions = [v];
  const prepared: string[] = [];
  let staged = "0.3.17";
  const prepare = { run: (c: { version: string }) => { prepared.push(c.version); return staged; }, lastFile: () => null };
  let r = rig(["--force-dark-mode"], { tools, prepare });
  try {
    const { w, u } = r;
    const x = w.add({ argv: ["/usr/bin/Xvfb", ":175", "-nolisten", "tcp", "-auth", w.paths.xauth], display: 175 });
    writeFileSync(join(w.xRoot, ".X11-unix", "X175"), "");
    const c = w.add({ argv: [tools.copy(v).binary, `--user-data-dir=${w.paths.profile}`] });
    writeJsonDurable(w.paths.unitFile, { wanted: true, display: 175, xvfb_pid: x.pid, xvfb_start: x.start, chrome_pid: c.pid, chrome_start: c.start, chrome: { kind: "google-chrome", version: v } });
    assert.equal(u.adopt().adopted, true);
    assert.deepEqual([u.running(), u.stagedPackage()], [true, null]);
    const plan = await u.profilePlan();
    assert.deepEqual([plan.binary, plan.google, prepared], [tools.copy(v).binary, true, [v]], "a new plan: the record has no chrome_bin");
    assert.equal(u.stagedPackage(), null, "the adopted main Chrome's staged package stays unknown");
  } finally { r.w.close(); }
  prepared.length = 0;
  r = rig(["--force-dark-mode"], { tools, prepare });
  try {
    const { u } = r;
    await u.start();
    assert.deepEqual([prepared, u.stagedPackage()], [[v], "0.3.17"]);
    staged = "9.9.9";
    const plan = await u.profilePlan();
    assert.deepEqual([plan.binary, prepared, u.stagedPackage()], [tools.copy(v).binary, [v], "0.3.17"]);
  } finally { r.w.close(); }
});

// ------------------------------------------------------------------ C13's O25: the session files of the profile jobs

test("C13's O25: the profile jobs' Chrome removes its session files and HTTP cache with its own mark at its stop, at its end by itself (after a helper that outlives it) and right before its spawn, and never while a Chrome runs on it; the shared profile's mark plays no part; the sweep at the service's start removes them before any start", async () => {
  const at: string[][] = [];
  let helper: { pid: number } | null = null, naps = 0;
  const { w, mk } = rig();
  try {
    const j = mk(JOBS, {
      spawn: (argv, env) => { at.push(left()); return w.spawn(argv, env); },
      // The helper ends during the watch's wait for it, at its third nap.
      sleep: async (ms) => { if (helper && ++naps === 3) { at.push(["helper ends", ...left()]); w.end(helper.pid); helper = null; } await w.sleep(ms); },
    });
    const mark = sessionsMark(w.paths.state, JOBS), sessions = join(j.paths.profile, "Default", "Sessions"), cache = join(j.paths.profile, "Default", "Cache", "Cache_Data");
    function left() { return [sessions, cache].flatMap((d) => (existsSync(d) ? readdirSync(d).sort() : [])); }
    const wrote = () => {
      for (const d of [sessions, cache]) mkdirSync(d, { recursive: true });
      for (const f of ["Session_1", "Tabs_1"]) writeFileSync(join(sessions, f), "https://www.linkedin.com/in/example-person");
      writeFileSync(join(cache, "4fd3c4bbdd2ea2b6_0"), "https://www.linkedin.com/in/example-person");
    };
    const lines = () => w.logs.filter((l) => l.includes("session files"));
    // Its stop.
    await j.chrome.start();
    wrote();
    j.chrome.markSessions();
    assert.equal(existsSync(mark), true);
    assert.equal(statSync(mark).mode & 0o777, 0o600);
    await j.chrome.start();
    assert.deepEqual(left(), ["Session_1", "Tabs_1", "4fd3c4bbdd2ea2b6_0"], "a start while Chrome runs removes nothing");
    await j.chrome.stop("stop");
    assert.deepEqual(left(), []);
    assert.equal(existsSync(mark), false);
    assert.deepEqual(lines(), ["profile jobs: the session files and the HTTP cache of the profile are removed after a triggered job's tab (3 files)"]);
    // The shared profile's mark is not the profile jobs' mark.
    await j.chrome.start();
    wrote();
    markSessions(sessionsMark(w.paths.state));
    await j.chrome.stop("idle");
    assert.deepEqual(left(), ["Session_1", "Tabs_1", "4fd3c4bbdd2ea2b6_0"], "no mark of its own: nothing goes");
    // An end by itself, with a helper that outlives the Chrome.
    j.chrome.markSessions();
    await j.chrome.start();
    assert.deepEqual(at.at(-1), [], "the start removed them before its spawn");
    wrote();
    j.chrome.markSessions();
    const c = chromeOf(w, j.paths.profile)!;
    helper = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
    naps = 0;
    w.end(c.pid);
    await until(() => left().length === 0);
    assert.deepEqual(at.at(-1), ["helper ends", "Session_1", "Tabs_1", "4fd3c4bbdd2ea2b6_0"], "the files stayed while the helper ran");
    assert.deepEqual(left(), []);
    assert.equal(existsSync(mark), false);
    // The service's start: the sweep stops a leftover Chrome on the profile jobs, then removes its files.
    wrote();
    j.chrome.markSessions();
    const leftover = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${j.paths.profile}`] });
    await sweepProfiles({ state: w.paths.state, procs: w.procs, log: (l) => w.logs.push(l), sessions: jobsFiles(w), kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms) });
    assert.equal(w.alive(leftover.pid), false);
    assert.deepEqual(left(), []);
    assert.equal(existsSync(mark), false);
    // A Chrome on the profile that the sweep cannot stop holds them, with one line; the retry removes them after its end.
    wrote();
    j.chrome.markSessions();
    const stubborn = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${j.paths.profile}`], stubborn: true });
    const files = jobsFiles(w, 5);
    try {
      await sweepProfiles({ state: w.paths.state, procs: w.procs, log: (l) => w.logs.push(l), sessions: files, kill: (p, s) => { if (s !== "SIGKILL") w.kill(p, s); }, clock: () => w.now, sleep: (ms) => w.sleep(ms) });
      assert.ok(w.alive(stubborn.pid));
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(left(), ["Session_1", "Tabs_1", "4fd3c4bbdd2ea2b6_0"], "never while a Chrome runs on the profile");
      assert.equal(existsSync(mark), true);
      w.end(stubborn.pid);
      await until(() => !existsSync(mark));
      assert.deepEqual(left(), []);
      assert.equal(w.logs.filter((l) => l.startsWith("profile jobs: a process still runs on the profile")).length, 1);
    } finally { files.close(); }
  } finally { w.close(); }
});

test("C13's O25: a process that outlives the stop of the profile jobs' Chrome holds its session files: one line for that end, a retry every few seconds that removes the files and the mark after its end, and no retry after a start (which removes them first) or after close", async () => {
  const { w, mk } = rig();
  let helper: { pid: number } | null = null;
  // The helper ignores every signal.
  const files = jobsFiles(w, 5);
  const j = mk(JOBS, { sessions: files, kill: (p, s) => { if (Math.abs(p) !== helper?.pid) w.kill(p, s); } });
  try {
    const mark = sessionsMark(w.paths.state, JOBS), sessions = join(j.paths.profile, "Default", "Sessions");
    const left = () => (existsSync(sessions) ? readdirSync(sessions).sort() : []);
    const wrote = () => { mkdirSync(sessions, { recursive: true }); for (const f of ["Session_1", "Tabs_1"]) writeFileSync(join(sessions, f), "https://www.linkedin.com/in/example-person"); };
    const busy = () => w.logs.filter((l) => l === "profile jobs: a process still runs on the profile after its Chrome's end, so its session files and HTTP cache stay; the service tries again every 0 s").length;
    const removed = () => w.logs.filter((l) => l.startsWith("profile jobs: the session files and the HTTP cache of the profile are removed")).length;
    const stopWith = async () => {
      await j.chrome.start();
      wrote();
      j.chrome.markSessions();
      helper = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
      await j.chrome.stop("idle");
      assert.ok(w.alive(helper.pid), "the helper outlives the stop");
    };
    // The retry removes them after the helper's end.
    await stopWith();
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(left(), ["Session_1", "Tabs_1"]);
    assert.equal(busy(), 1, "one line for the end, none from the retries");
    w.end(helper!.pid);
    await until(() => !existsSync(mark));
    assert.deepEqual(left(), []);
    assert.equal(busy(), 1);
    assert.equal(removed(), 1);
    // A start stops the retry, and removes them first.
    await stopWith();
    assert.equal(busy(), 2, "the next end has its own line");
    w.end(helper!.pid);
    helper = null;
    await j.chrome.start();
    assert.deepEqual(left(), [], "the start removed them before its spawn");
    assert.equal(existsSync(mark), false);
    // Close stops the retry.
    wrote();
    j.chrome.markSessions();
    helper = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
    await j.chrome.stop("shutdown");
    j.chrome.close();
    w.end(helper.pid);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(left(), ["Session_1", "Tabs_1"], "no retry after close");
    assert.equal(existsSync(mark), true);
  } finally { files.close(); w.close(); }
});

test("C13's O25: the service's stop during the end's tail of the profile jobs' Chrome (an end by itself, with a helper that outlives it), in the service's order (the Chrome's stop, then close): the stop stops the helper and removes the files and the mark, and the tail adds no line; when the profile's lock keeps them through the stop (its busy line) and its process ends after close, the tail removes nothing, writes no line and arms no retry, and the mark stays for the next start's sweep", async () => {
  for (const locked of [false, true]) {
    const { w, mk } = rig();
    let naps = 0, atNap: (() => void) | null = null;
    const files = jobsFiles(w, 5);
    const j = mk(JOBS, { sessions: files, sleep: async (ms) => { if (atNap && ++naps === 2) { atNap(); atNap = null; } await w.sleep(ms); } });
    try {
      const mark = sessionsMark(w.paths.state, JOBS), sessions = join(j.paths.profile, "Default", "Sessions");
      await j.chrome.start();
      mkdirSync(sessions, { recursive: true });
      for (const f of ["Session_1", "Tabs_1"]) writeFileSync(join(sessions, f), "https://www.linkedin.com/in/example-person");
      j.chrome.markSessions();
      const helper = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
      const holder = locked ? w.add({ argv: ["/usr/bin/chromium"] }) : null;
      if (holder) symlinkSync(`box-${holder.pid}`, join(j.paths.profile, "SingletonLock"));
      let stopped: Promise<void> | null = null;
      atNap = () => { stopped = j.chrome.stop("shutdown").then(() => { j.chrome.close(); if (holder) w.end(holder.pid); }); };
      w.end(chromeOf(w, j.paths.profile)!.pid);
      await until(() => stopped !== null);
      await stopped;
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(w.alive(helper.pid), false, "the stop stopped the helper");
      const lines = w.logs.filter((l) => l.includes("session files"));
      if (!locked) {
        assert.deepEqual(readdirSync(sessions), []);
        assert.equal(existsSync(mark), false);
        assert.deepEqual(lines, ["profile jobs: the session files and the HTTP cache of the profile are removed after a triggered job's tab (2 files)"]);
      } else {
        assert.deepEqual(readdirSync(sessions).sort(), ["Session_1", "Tabs_1"]);
        assert.equal(existsSync(mark), true);
        assert.deepEqual(lines, ["profile jobs: a process still runs on the profile after its Chrome's end, so its session files and HTTP cache stay; the service tries again every 0 s"]);
      }
    } finally { files.close(); w.close(); }
  }
});

test("C13's O25: a start whose stop of another Chrome on the profile jobs fails writes the busy line and arms the retry: after the start fails, the retry removes the files and the mark once that Chrome ends, with one busy line; after a start whose Chrome runs, that Chrome's end has its own line", async () => {
  const { w, mk } = rig();
  let stuck: { pid: number } | null = null;
  const files = jobsFiles(w, 5);
  const j = mk(JOBS, { sessions: files, kill: (p, s) => { if (Math.abs(p) !== stuck?.pid) w.kill(p, s); } });
  try {
    const mark = sessionsMark(w.paths.state, JOBS), sessions = join(j.paths.profile, "Default", "Sessions");
    const left = () => (existsSync(sessions) ? readdirSync(sessions).sort() : []);
    const wrote = () => { mkdirSync(sessions, { recursive: true }); for (const f of ["Session_1", "Tabs_1"]) writeFileSync(join(sessions, f), "https://www.linkedin.com/in/example-person"); };
    const busy = () => w.logs.filter((l) => l.startsWith("profile jobs: a process still runs on the profile")).length;
    const removed = () => w.logs.filter((l) => l.startsWith("profile jobs: the session files and the HTTP cache of the profile are removed")).length;
    await j.chrome.start();
    await j.chrome.stop("idle");
    wrote();
    j.chrome.markSessions();
    stuck = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
    w.behave.chromium = ["exit"];
    await assert.rejects(j.chrome.start(), /Chrome exited at start/);
    assert.equal(busy(), 1);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(left(), ["Session_1", "Tabs_1"], "never while a Chrome runs on the profile");
    w.end(stuck.pid);
    await until(() => !existsSync(mark));
    assert.deepEqual(left(), []);
    assert.deepEqual([busy(), removed()], [1, 1]);
    // A start whose Chrome runs: that Chrome's end has its own line.
    wrote();
    j.chrome.markSessions();
    stuck = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
    await j.chrome.start();
    assert.equal(busy(), 2);
    w.end(stuck.pid);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(left(), ["Session_1", "Tabs_1"], "never while its Chrome runs");
    stuck = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${j.paths.profile}`], ppid: 1 });
    await j.chrome.stop("idle");
    assert.equal(busy(), 3);
    w.end(stuck.pid);
    await until(() => !existsSync(mark));
    assert.deepEqual(left(), []);
    assert.deepEqual([busy(), removed()], [3, 2]);
  } finally { files.close(); w.close(); }
});

test("a stop with noClose sends no close_all and logs no loss line; the same stop without it logs why its windows did not close", async () => {
  const { w, mk } = rig();
  try {
    const link = { connected: () => true, features: () => new Set<string>(), request: async () => ({}) };
    const a = mk("acme.web", { closeLink: () => link });
    await a.chrome.start();
    w.logs.length = 0;
    assert.equal(await a.chrome.stop("idle", { noClose: "the Chrome had no use yet; it starts again for the pinned receiver" }), true);
    assert.ok(w.logs.includes("profile acme.web: the stop sends no close_all: the Chrome had no use yet; it starts again for the pinned receiver"), w.logs.join("\n"));
    assert.equal(w.logs.some((l) => l.includes("may be lost")), false);
    await a.chrome.start();
    w.logs.length = 0;
    await a.chrome.stop("idle");
    assert.ok(w.logs.some((l) => l.includes("may be lost")), w.logs.join("\n"));
  } finally { w.close(); }
});
