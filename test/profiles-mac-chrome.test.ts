// The Chrome of a repo profile on the Mac (C12, the repo profiles on the Mac; the Mac profiles design, sections 5.1 to
// 5.5), with the fake world of test/fake-unit-world.ts and a fake `open` (no Mac here, no real Chrome): the start through
// open -n -g, the agent template's copy, the Preferences, the refusals, the quiet start and the 15 s note per profile,
// the re-seat, the one package folder and its pin's wait, the end by itself, the version stop, and the starts that a gate
// holds.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import type { BlanketProxy } from "../src/service/blanket/chrome.ts";
import { SharedPackageFolder } from "../src/service/blanket/package-folder.ts";
import { proxyFlags, proxySwitchRefusal } from "../src/service/blanket/proxy.ts";
import { BlanketTemplate, TEMPLATE_START } from "../src/service/blanket/template.ts";
import { agentPackageDiffers, unpackAgentPackage } from "../src/service/package/crx.ts";
import { AGENT_VERSION, RECEIVER_ID } from "../src/service/package/pins.ts";
import { MacProfileChrome, MAC_PROFILE_FLAGS_TEXT, type MacProfileChromeDeps } from "../src/service/profiles/mac-chrome.ts";
import { REPO_CHROME } from "../src/service/profiles/chrome.ts";
import { JOBS, profilePaths } from "../src/service/profiles/key.ts";
import { windowSwitched } from "../src/service/unit/unit.ts";
import { EXIT_SPARE_MS, exitWaitMs, PROFILE_TEXT, shutdownWait, ProfileBoxCause, ProfilePart, RECEIVER_REPO_SCOPES, type ProfileEvent, type ProfilePort } from "../src/service/profiles/part.ts";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { BLANKET_PACKAGE_FOLDER, macVersionStop, type MacStart } from "../src/service/unit/mac-chrome.ts";
import { UnitPart, USE_RETRY_MS, useFailed } from "../src/service/unit/part.ts";
import { Owner } from "../src/service/unit/owner.ts";
import { BlanketPart, SETUP_FEATURE } from "../src/service/blanket/part.ts";
import { ChromeUnit } from "../src/service/unit/unit.ts";
import { CLOSE_ALL_FEATURE, CLOSE_SETTLE_MS, CLOSE_SHUTDOWN_MS_MAC, WRITE_WAIT_MS } from "../src/service/unit/close-all.ts";
import { BlanketChrome, blanketPaths } from "../src/service/blanket/chrome.ts";
import { Profiles } from "../src/service/profiles/registry.ts";
import { travelPaths } from "../src/service/travel/serving.ts";
import { isTravelKey } from "../src/service/control.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const APP = "/Applications/Google Chrome.app";
const VERSION = "158.0.8127.37";
const CONFIG = { enabled: true, chromeBin: "", chromeArgs: ["--force-dark-mode"], displaySize: "1280x900", lang: "en-US", timezone: "" };
const LINK = "/run/ab/link.sock";
const A = "a.b", C = "c.d";
const HELD = "The agent browser starts no browser in a quiet window; try again later.";
const until = async (f: () => boolean) => { const end = Date.now() + 2_000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); };

/** A fake `open`: the new Chrome as launchd's child (`argv` changes its arguments; `none` adds no process). */
function fakeMac(w: World, o: { argv?: (args: string[]) => string[]; none?: () => boolean } = {}) {
  const calls: { bundle: string; args: string[] }[] = [], guards: string[] = [];
  const mac: MacStart = {
    app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: VERSION, google: !bin }),
    open: async (bundle, args) => {
      calls.push({ bundle, args });
      if (!o.none?.()) w.add({ argv: [CHROME_STABLE_BIN, ...(o.argv ? o.argv(args) : args)], ppid: 1 });
      return 0;
    },
    guard: async (bundle) => { guards.push(`begin ${bundle}`); return { finish: async (ms) => { guards.push(`finish ${ms}`); } }; },
  };
  return { mac, calls, guards };
}

/** Chrome's write of the receiver's load into a profile: the entry and developer mode, only in Secure Preferences. */
function writeLoad(profile: string, pkg: string, o: { dev?: boolean; reasons?: number[]; noEntry?: boolean } = {}): void {
  mkdirSync(join(profile, "Default"), { recursive: true });
  const entry = { path: pkg, location: 4, incognito: true, ...(o.reasons ? { disable_reasons: o.reasons } : {}) };
  const secure = { extensions: { settings: o.noEntry ? {} : { [RECEIVER_ID]: entry }, ui: { developer_mode: o.dev ?? true } }, protection: { super_mac: "CD" } };
  writeFileSync(join(profile, "Default", "Secure Preferences"), JSON.stringify(secure));
}

class FakeProxy implements BlanketProxy {
  readonly events: string[] = [];
  port = 0;
  private on = false;
  private static next = 43_000;
  async start() { if (!this.on) { this.on = true; this.port = FakeProxy.next++; this.events.push("start"); } return this.port; }
  async stop() { if (this.on) this.events.push("stop"); this.on = false; }
  listening() { return this.on; }
}

function rig(o: { argv?: (args: string[]) => string[]; none?: () => boolean; ready?: boolean } = {}) {
  const w = new World();
  const f = fakeMac(w, o);
  const u = new ChromeUnit(w.deps(new FakeTools(), { mac: f.mac }));
  u.config = { ...CONFIG };
  const t = new BlanketTemplate({
    state: w.paths.state, procs: w.procs, launch: (p, e) => u.macBlanketLaunch(p, e), open: async () => null, pkg: { beforeStart: () => {}, ended: () => {} }, proxy: new FakeProxy(),
    log: (l) => w.logs.push(l), kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), foldCase: false,
  });
  const pkgDir = join(w.paths.state, BLANKET_PACKAGE_FOLDER);
  const setUp = () => {
    mkdirSync(pkgDir, { recursive: true });
    writeLoad(t.profile, pkgDir);
    writeFileSync(join(t.profile, "Default", "Preferences"), JSON.stringify({ profile: { name: "Template" } }));
    writeFileSync(join(t.profile, "Default", "Cookies"), "never copied");
    writeFileSync(join(t.profile, "Last Version"), `${VERSION}\n`);
    assert.ok(t.refresh());
  };
  if (o.ready !== false) setUp();
  const pin = { version: AGENT_VERSION, differs: false, writes: 0, fail: null as string | null };
  const pkg = new SharedPackageFolder({
    write: () => {
      if (pin.fail) throw Object.assign(new Error("no"), { code: pin.fail });
      mkdirSync(pkgDir, { recursive: true });
      const written = pin.writes === 0 || pin.differs;
      pin.writes++; pin.differs = false;
      return { folder: pkgDir, version: pin.version, written };
    },
    differs: () => ({ version: pin.version, differs: pin.differs }),
    log: (l) => w.logs.push(l),
  });
  const ticks = new Map<string, unknown[]>(), proxies = new Map<string, FakeProxy>(), hostFiles: string[] = [];
  const mk = (key: string, over: Partial<MacProfileChromeDeps> = {}) => {
    const paths = isTravelKey(key) ? travelPaths(w.paths.state, key, LINK) : profilePaths(w.paths.state, key, LINK), proxy = new FakeProxy(), tk: unknown[] = [];
    ticks.set(key, tk); proxies.set(key, proxy);
    let last: number | null = null;
    const chrome = new MacProfileChrome({
      key, paths, procs: w.procs, launch: (p, e, q) => u.macBlanketLaunch(p, e, q), open: (b, a) => f.mac.open(b, a), guard: (b) => f.mac.guard(b),
      template: t, pkg, watcher: { tick: (c) => { if (c) last = c.pid; tk.push(c); }, stop: () => tk.push(last !== null && w.alive(last) ? "stop while it runs" : "stop") }, proxy, hostFiles: () => { hostFiles.push(key); },
      log: (l) => w.logs.push(l), kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms), watchMs: 5, ...over,
    });
    return { chrome, paths, proxy, ticks: tk };
  };
  const mainOf = (profile: string) => [...w.live.values()].filter((p) => p.argv.includes(`--user-data-dir=${profile}`));
  return { w, f, u, t, pkg, pin, pkgDir, setUp, mk, hostFiles, mainOf, done: () => w.close() };
}

const secureOf = (profile: string) => readFileSync(join(profile, "Default", "Secure Preferences"));
const prefsOf = (profile: string) => JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"));

test("the start: open -n -g with the profile's user-data-dir, the agent Chrome's flags, the proxy's four flags before chrome_args, then about:blank; the main process held by pid and start time; the guard; the member ticks the pid; display() and xDisplay() are null", async () => {
  const r = rig();
  try {
    const a = r.mk(A), c = r.mk(C);
    // An earlier Chrome of a.b reached the 15 s note with no receiver, so this start opens a window.
    await a.chrome.windowRestart({ gated: false });
    await a.chrome.start();
    await c.chrome.start();
    assert.equal(r.f.calls.length, 2);
    const flags = proxyFlags(a.proxy.port);
    assert.equal(a.paths.profile, join(r.w.paths.state, "profiles", A, "profile"));
    // The order: the agent Chrome's flags, the proxy's four flags, chrome_args, and last about:blank.
    assert.deepEqual(r.f.calls[0].args, [`--user-data-dir=${a.paths.profile}`, "--no-first-run", "--no-default-browser-check", "--disable-backgrounding-occluded-windows",
      "--silent-debugger-extension-api", "--lang=en-US", "--window-position=0,0", "--window-size=1280,900",
      `--proxy-server=socks5://127.0.0.1:${a.proxy.port}`, "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic",
      "--force-dark-mode", "about:blank"], "about:blank: the start opens a window");
    assert.deepEqual(r.f.calls[0].args.slice(r.f.calls[0].args.indexOf(flags[0]), r.f.calls[0].args.indexOf(flags[0]) + 6), [...flags, "--force-dark-mode", "about:blank"]);
    assert.equal(r.f.calls[0].bundle, APP);
    assert.ok(r.f.calls[1].args.includes(`--user-data-dir=${c.paths.profile}`) && proxyFlags(c.proxy.port).every((x) => r.f.calls[1].args.includes(x)));
    assert.notEqual(a.proxy.port, c.proxy.port, "an address proxy of its own");
    const main = r.mainOf(a.paths.profile)[0];
    assert.deepEqual(a.chrome.chromeId(), { pid: main.pid, start: main.start });
    assert.deepEqual(a.ticks[0], { pid: main.pid, start: main.start });
    assert.ok(a.ticks.every((x) => JSON.stringify(x) === JSON.stringify(a.ticks[0])), "the watch ticks the same pid");
    assert.deepEqual(r.f.guards, [`begin ${APP}`, "finish 10000", `begin ${APP}`, "finish 10000"]);
    assert.deepEqual([a.chrome.display(), a.chrome.xDisplay(), a.chrome.running(), a.chrome.startedQuiet()], [null, null, true, false]);
    assert.deepEqual(a.chrome.macApp(), { binary: CHROME_STABLE_BIN, bundle: APP });
    assert.equal(a.chrome.version(), VERSION);
    assert.deepEqual(r.hostFiles, [A, C]);
    assert.ok(r.w.logs.includes(`profile ${A}: the start opens a window: no receiver linked on an earlier Chrome of the profile with no window, and none has linked since`));
    assert.ok(r.w.logs.includes(`profile ${A}: Google Chrome ${VERSION} started through open -n -g (pid ${main.pid})`));
    // A start of a running Chrome changes nothing; the stop ends it, the proxy and then the member stop, the folder stays.
    await a.chrome.start();
    assert.equal(r.f.calls.length, 2);
    assert.equal(await a.chrome.stop("idle"), true);
    assert.ok(!r.w.alive(main.pid));
    assert.deepEqual(a.proxy.events, ["start", "stop"]);
    assert.equal(a.ticks.at(-1), "stop", "its pid leaves the watcher's set only after its exit");
    assert.equal(a.chrome.running(), false);
    assert.ok(existsSync(join(a.paths.profile, "Default", "Secure Preferences")), "the folder stays");
    assert.ok(r.w.logs.includes(`profile ${A}: the Chrome stopped (idle)`));
    await c.chrome.stop("idle");
  } finally { r.done(); }
});

test("the first start copies the template's two files; each start writes the downloads folder, no password saving, no leak check and no autofill into Default/Preferences, history only for jobs; Secure Preferences keeps its bytes, and Preferences holds no extension key", async () => {
  const r = rig();
  try {
    const a = r.mk(A), j = r.mk(JOBS);
    await a.chrome.start();
    assert.deepEqual(secureOf(a.paths.profile), secureOf(r.t.profile), "byte for byte");
    let prefs = prefsOf(a.paths.profile);
    assert.equal(prefs.profile.name, "Template", "the template's own keys stay");
    assert.equal(prefs.download.default_directory, join(a.paths.home, "Downloads"));
    assert.deepEqual([prefs.profile.password_manager_enabled, prefs.profile.password_manager_leak_detection, prefs.autofill.enabled, prefs.credentials_enable_service], [false, false, false, false]);
    assert.equal(prefs.extensions, undefined, "no extension key");
    assert.equal(prefs.history, undefined, "a repo's profile keeps the operator's history setting");
    assert.ok(!existsSync(join(a.paths.profile, "Default", "Cookies")), "only the two files");
    // Chrome rewrites the profile's own files; the next start keeps them and writes its keys again.
    await a.chrome.stop("idle");
    const own = JSON.stringify({ extensions: { settings: { [RECEIVER_ID]: { path: r.pkgDir, location: 4 } }, ui: { developer_mode: true } }, own: 1 });
    writeFileSync(join(a.paths.profile, "Default", "Secure Preferences"), own);
    writeFileSync(join(a.paths.profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: "/elsewhere" }, profile: { password_manager_enabled: true }, kept: true }));
    writeFileSync(join(a.paths.profile, "Default", "Cookies"), "the profile's cookies");
    await a.chrome.start();
    assert.equal(secureOf(a.paths.profile).toString(), own, "Secure Preferences keeps its bytes");
    prefs = prefsOf(a.paths.profile);
    assert.deepEqual([prefs.kept, prefs.download.default_directory, prefs.profile.password_manager_enabled, prefs.extensions], [true, join(a.paths.home, "Downloads"), false, undefined]);
    assert.equal(readFileSync(join(a.paths.profile, "Default", "Cookies"), "utf8"), "the profile's cookies");
    // The profile jobs: history saving off before each start.
    await j.chrome.start();
    assert.equal(prefsOf(j.paths.profile).history.saving_disabled, true);
    // A lone Preferences (no Secure Preferences yet) is a first start: the copy replaces it.
    const l = r.mk("lone.one");
    mkdirSync(join(l.paths.profile, "Default"), { recursive: true, mode: 0o700 });
    writeFileSync(join(l.paths.profile, "Default", "Preferences"), JSON.stringify({ lone: true }));
    await l.chrome.start();
    assert.deepEqual(secureOf(l.paths.profile), secureOf(r.t.profile));
    assert.equal(prefsOf(l.paths.profile).lone, undefined, "the template's Preferences in its place");
    for (const x of [a, j, l]) await x.chrome.stop("idle");
  } finally { r.done(); }
});

test("each refused start leaves no Chrome on the profile and the proxy stopped: the template not ready (before any open), a chrome_args proxy switch, a lost flag, no find", async () => {
  // The template not ready: its text, before any open; a leftover Chrome on the profile stops too.
  let r = rig({ ready: false });
  try {
    const a = r.mk(A);
    const left = r.w.add({ argv: [CHROME_STABLE_BIN, `--user-data-dir=${a.paths.profile}`], ppid: 1 });
    await assert.rejects(a.chrome.start(), { message: TEMPLATE_START.profile });
    assert.deepEqual([r.f.calls.length, a.proxy.events.length, r.w.alive(left.pid), existsSync(a.paths.dir)], [0, 0, false, false]);
  } finally { r.done(); }
  // A proxy switch in chrome_args: its refusal names the repo's Chrome, before the proxy and any open.
  r = rig();
  try {
    r.u.config = { ...CONFIG, chromeArgs: ["--proxy-server=direct://"] };
    const a = r.mk(A);
    await assert.rejects(a.chrome.start(), { message: proxySwitchRefusal(["--proxy-server=direct://"], REPO_CHROME)! });
    assert.deepEqual([r.f.calls.length, a.proxy.events.length], [0, 0]);
  } finally { r.done(); }
  // A lost flag: the found Chrome stops, the start fails with its text.
  r = rig({ argv: (a) => a.filter((x) => !x.startsWith("--proxy-server=")) });
  try {
    const a = r.mk(A);
    await assert.rejects(a.chrome.start(), { message: MAC_PROFILE_FLAGS_TEXT });
    assert.deepEqual([r.mainOf(a.paths.profile).length, a.chrome.running(), a.proxy.events], [0, false, ["start", "stop"]]);
    assert.deepEqual(a.ticks, [], "no pid joins the watcher's set");
    assert.deepEqual(r.f.guards, [`begin ${APP}`, "finish 0"]);
  } finally { r.done(); }
  // No find within 15 s.
  r = rig({ none: () => true });
  try {
    const a = r.mk(A);
    await assert.rejects(a.chrome.start(), { message: "the repo's Chrome did not come up on its profile within 15 s after open" });
    assert.deepEqual([r.mainOf(a.paths.profile).length, a.proxy.events], [0, ["start", "stop"]]);
  } finally { r.done(); }
});

test("the quiet start: a receiver loaded from agent-package-blanket and developer mode on give --no-startup-window, also at a Chrome version change and for a new copy of a template of another version or of none; another folder or developer mode off opens a window and logs why", async () => {
  const r = rig();
  try {
    const a = r.mk(A);
    // A new copy: no Last Version of its own.
    await a.chrome.start();
    assert.ok(r.f.calls[0].args.includes("--no-startup-window") && !r.f.calls[0].args.includes("about:blank"));
    // The order: --no-startup-window before the proxy's four flags and chrome_args (a "--" there ends Chrome's switches).
    assert.deepEqual(r.f.calls[0].args, [`--user-data-dir=${a.paths.profile}`, "--no-first-run", "--no-default-browser-check", "--disable-backgrounding-occluded-windows",
      "--silent-debugger-extension-api", "--lang=en-US", "--window-position=0,0", "--window-size=1280,900", "--no-startup-window",
      `--proxy-server=socks5://127.0.0.1:${a.proxy.port}`, "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic",
      "--force-dark-mode"]);
    assert.equal(a.chrome.startedQuiet(), true);
    assert.ok(!r.w.logs.some((l) => l.includes("the start opens a window")));
    const main = r.mainOf(a.paths.profile)[0];
    assert.ok(r.w.logs.includes(`profile ${A}: Google Chrome ${VERSION} started through open -n -g with --no-startup-window (pid ${main.pid})`));
    const restart = async () => { await a.chrome.stop("idle"); await a.chrome.start(); return r.f.calls.at(-1)!.args; };
    // The profile's own Last Version, the same: quiet.
    writeFileSync(join(a.paths.profile, "Last Version"), VERSION);
    assert.ok((await restart()).includes("--no-startup-window"));
    const opens = (why: string) => {
      const args = r.f.calls.at(-1)!.args;
      assert.ok(args.at(-1) === "about:blank" && !args.includes("--no-startup-window"), why);
      assert.ok(r.w.logs.includes(`profile ${A}: the start opens a window: ${why}`), why);
      assert.equal(a.chrome.startedQuiet(), false);
    };
    // A Chrome version change opens no window: the 15 s note covers an update that turns the receiver off.
    writeFileSync(join(a.paths.profile, "Last Version"), "157.0.1.1");
    assert.ok((await restart()).includes("--no-startup-window"), "a version change");
    assert.equal(a.chrome.startedQuiet(), true);
    assert.ok(!r.w.logs.some((l) => l.includes("the start opens a window")), "no line of why");
    writeFileSync(join(a.paths.profile, "Last Version"), VERSION);
    const other = join(r.w.dir, "other-folder");
    mkdirSync(other);
    writeLoad(a.paths.profile, other);
    await restart();
    opens(`the profile's receiver is not the one loaded unpacked from the folder ${BLANKET_PACKAGE_FOLDER}`);
    writeLoad(a.paths.profile, r.pkgDir, { dev: false });
    await restart();
    opens("developer mode is off in the profile");
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    await restart();
    opens("Chrome turned the receiver off in the profile");
    await a.chrome.stop("idle");
    // A new copy of a template whose Last Version is older, and one of a template with no Last Version: no window.
    writeFileSync(join(r.t.profile, "Last Version"), "157.0.1.1");
    const c = r.mk(C);
    await c.chrome.start();
    assert.ok(r.f.calls.at(-1)!.args.includes("--no-startup-window") && c.chrome.startedQuiet(), "a template of an older version");
    rmSync(join(r.t.profile, "Last Version"));
    const e = r.mk("e.f");
    await e.chrome.start();
    assert.ok(r.f.calls.at(-1)!.args.includes("--no-startup-window") && e.chrome.startedQuiet(), "a template with no Last Version");
    assert.ok(!r.w.logs.some((l) => l.startsWith(`profile ${C}: the start opens a window`) || l.startsWith("profile e.f: the start opens a window")));
    await c.chrome.stop("idle");
    await e.chrome.stop("idle");
  } finally { r.done(); }
});

test("the 15 s note: windowRestart() starts a.b again with about:blank, and its later starts open a window until linked(); c.d's quiet start does not change; a gate that holds the starts leaves the Chrome as it is", async () => {
  const r = rig();
  try {
    let held: string | null = null;
    const a = r.mk(A, { held: () => held }), c = r.mk(C);
    const gated = { gated: true };
    await a.chrome.start();
    const first = r.mainOf(a.paths.profile)[0];
    assert.equal(a.chrome.startedQuiet(), true);
    await a.chrome.windowRestart(gated);
    assert.ok(!r.w.alive(first.pid), "the quiet Chrome stopped");
    const args = r.f.calls.at(-1)!.args;
    assert.ok(args.at(-1) === "about:blank" && !args.includes("--no-startup-window"));
    assert.equal(a.chrome.running(), true);
    assert.equal(a.chrome.startedQuiet(), false);
    await c.chrome.start();
    assert.ok(r.f.calls.at(-1)!.args.includes("--no-startup-window"), "another profile's quiet start does not change");
    await a.chrome.stop("idle");
    await a.chrome.start();
    assert.ok(r.w.logs.includes(`profile ${A}: the start opens a window: no receiver linked on an earlier Chrome of the profile with no window, and none has linked since`));
    a.chrome.linked();
    await a.chrome.stop("idle");
    await a.chrome.start();
    assert.ok(r.f.calls.at(-1)!.args.includes("--no-startup-window"), "after a link the starts are quiet again");
    // A gate holds the starts: the note's restart does not run, and the Chrome runs on with no window.
    const calls = r.f.calls.length, pid = a.chrome.chromeId()!.pid;
    held = HELD;
    await a.chrome.windowRestart(gated);
    assert.deepEqual([r.f.calls.length, a.chrome.chromeId()?.pid, a.chrome.startedQuiet()], [calls, pid, true]);
    assert.ok(r.w.logs.includes(`profile ${A}: a gate holds the starts, so its Chrome with no window does not start again with its window`));
    held = null;
    a.chrome.linked();
    await a.chrome.stop("idle"); await c.chrome.stop("idle");
  } finally { r.done(); }
});

test("a start after a Chrome update: at a version change the profile's Chrome starts with no window; when no receiver links on it by the 15 s note, the part logs its 15 s line and the Chrome starts again with its window; the next start opens its window until a receiver links", async () => {
  const r = rig();
  try {
    const port = new FakePort();
    let hello = false;
    const m = r.mk(A, { open: async (b, a) => { const code = await r.f.mac.open(b, a); if (hello) setImmediate(() => port.hello()); return code; } });
    const part = new ProfilePart({
      key: A, chrome: m.chrome, port, model: () => ({ notReady: () => (port.up && port.lines.length ? null : "not ready"), named: () => true }),
      log: (l) => r.w.logs.push(l), event: () => {}, use: () => ({ inUse: true, quietFor: 0 }), idleMs: () => 600_000,
      clock: () => r.w.now, wall: () => r.w.now, sleep: (ms) => r.w.sleep(ms),
    });
    // The profile's last Chrome ran 157; the update gives VERSION.
    await m.chrome.start();
    await m.chrome.stop("idle");
    writeFileSync(join(m.paths.profile, "Last Version"), "157.0.1.1");
    const calls = r.f.calls.length;
    assert.equal(await part.wake(), useFailed(PROFILE_TEXT.noHello));
    assert.ok(r.f.calls[calls].args.includes("--no-startup-window") && !r.f.calls[calls].args.includes("about:blank"), "the start at a version change has no window");
    assert.ok(!r.w.logs.some((l) => l.startsWith(`profile ${A}: the start opens a window`)), "no line of why at that start");
    assert.ok(r.w.logs.includes(`profile ${A}: no receiver linked on the Chrome with no window in 15 s; it starts again with its window, and later starts open one until a receiver links`));
    assert.equal(r.f.calls[calls + 1].args.at(-1), "about:blank", "the 15 s note's restart opens its window");
    assert.ok(!r.f.calls[calls + 1].args.includes("--no-startup-window"));
    // The next start (after the failed start's retry time) opens its window; its receiver links, and the start after it
    // has no window again.
    r.w.now += USE_RETRY_MS;
    hello = true;
    assert.equal(await part.wake(), null);
    assert.equal(r.f.calls.at(-1)!.args.at(-1), "about:blank");
    assert.ok(r.w.logs.includes(`profile ${A}: the start opens a window: no receiver linked on an earlier Chrome of the profile with no window, and none has linked since`));
    await part.shutdown();
    hello = false;
    await m.chrome.start();
    assert.ok(r.f.calls.at(-1)!.args.includes("--no-startup-window") && m.chrome.startedQuiet(), "after the link the start has no window");
    await m.chrome.stop("idle");
  } finally { r.done(); }
});

test("the re-seat: with the entry turned off, missing or of another folder, reseat() stops the Chrome, copies the two files again (the Cookies file stays) and starts it once more; with developer mode off or unreadable files it returns false; afterReseat() of a copy that is off again calls markOff() and gives the template's text", async () => {
  const r = rig();
  try {
    let held: string | null = null;
    const a = r.mk(A, { held: () => held });
    const gated = { gated: true };
    const other = join(r.w.dir, "other-folder");
    mkdirSync(other);
    for (const [name, turn] of [["off", () => writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] })], ["missing", () => writeLoad(a.paths.profile, r.pkgDir, { noEntry: true })], ["other folder", () => writeLoad(a.paths.profile, other)]] as const) {
      await a.chrome.start();
      const before = a.chrome.chromeId()!.pid;
      turn();
      writeFileSync(join(a.paths.profile, "Default", "Cookies"), `cookies ${name}`);
      assert.equal(await a.chrome.reseat(gated), true, name);
      assert.ok(!r.w.alive(before), name);
      assert.ok(a.chrome.running() && a.chrome.chromeId()!.pid !== before, name);
      assert.deepEqual(secureOf(a.paths.profile), secureOf(r.t.profile), name);
      assert.equal(readFileSync(join(a.paths.profile, "Default", "Cookies"), "utf8"), `cookies ${name}`, "the cookies stay");
      assert.equal(a.chrome.afterReseat(), null, "the new copy holds the load");
      await a.chrome.stop("idle");
    }
    for (const [name, turn] of [["dev", () => writeLoad(a.paths.profile, r.pkgDir, { dev: false })], ["unread", () => writeFileSync(join(a.paths.profile, "Default", "Secure Preferences"), "not json")]] as const) {
      await a.chrome.start();
      turn();
      const calls = r.f.calls.length;
      assert.equal(await a.chrome.reseat(gated), false, name);
      assert.equal(r.f.calls.length, calls, `${name}: no start once more`);
      writeLoad(a.paths.profile, r.pkgDir);
      await a.chrome.stop("idle");
    }
    // A gate that holds the starts: no stop, no copy.
    await a.chrome.start();
    const pid = a.chrome.chromeId()!.pid;
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    held = HELD;
    assert.equal(await a.chrome.reseat(gated), false);
    assert.equal(a.chrome.chromeId()?.pid, pid);
    held = null;
    // The copy is off again after the re-seat: the template goes, and the start's text is the template's.
    assert.equal(a.chrome.afterReseat(), TEMPLATE_START.profile);
    assert.equal(r.t.state(), "none");
    assert.ok(!existsSync(r.t.profile), "markOff deleted the template");
    await a.chrome.stop("idle");
    await assert.rejects(a.chrome.start(), { message: TEMPLATE_START.profile });
    // A re-seat whose copy the template refuses throws the template's text.
    r.setUp();
    await a.chrome.start();
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    rmSync(r.t.root, { recursive: true });
    await assert.rejects(a.chrome.reseat(gated), { message: TEMPLATE_START.profile });
    assert.equal(a.chrome.running(), false);
  } finally { r.done(); }
});

test("the pin waits: while a.b runs, c.d's start writes no package folder and waiting() gives the new version; after the stops the next start writes it; the blanket Chrome counts as a loader too; a write that fails fails the start", async () => {
  const r = rig();
  try {
    const a = r.mk(A), c = r.mk(C);
    await a.chrome.start();
    assert.equal(r.pin.writes, 1);
    assert.ok(r.w.logs.includes(`profile ${A}: the agent package ${AGENT_VERSION} is now in ${r.pkgDir}`));
    r.pin.version = "0.3.23"; r.pin.differs = true;
    await c.chrome.start();
    assert.equal(r.pin.writes, 1, "no write while a.b loads the folder");
    assert.equal(r.pkg.waiting(), "0.3.23");
    assert.ok(r.w.logs.includes(`profile ${C}: the agent package 0.3.23 waits: profile ${A} loads its folder now, and the service writes it when none of them runs`));
    await a.chrome.stop("idle");
    assert.equal(r.pkg.waiting(), "0.3.23", "c.d still loads it");
    await c.chrome.stop("idle");
    assert.equal(r.pkg.waiting(), null);
    await a.chrome.start();
    assert.equal(r.pin.writes, 2, "the next start writes the new pin");
    assert.ok(r.w.logs.includes(`profile ${A}: the agent package 0.3.23 is now in ${r.pkgDir}`));
    await a.chrome.stop("idle");
    // The blanket Chrome loads the folder too.
    r.pkg.beforeStart("blanket");
    assert.equal(r.pin.writes, 3, "the blanket Chrome's start writes it while no profile's Chrome loads it");
    r.pin.differs = true;
    await a.chrome.start();
    assert.equal(r.pin.writes, 3);
    assert.ok(r.w.logs.includes(`profile ${A}: the agent package 0.3.23 waits: blanket loads its folder now, and the service writes it when none of them runs`));
    await a.chrome.stop("idle");
    r.pkg.ended("blanket");
    // A write that fails: the start fails with its code, before its proxy, and loads nothing.
    r.pin.fail = "EACCES";
    await assert.rejects(a.chrome.start(), { message: `the folder ${BLANKET_PACKAGE_FOLDER} could not be written (EACCES)` });
    assert.equal(a.chrome.running(), false);
    r.pin.fail = null;
    await c.chrome.start();
    assert.equal(r.pin.writes, 4, "no profile is left in the folder's set");
    await c.chrome.stop("idle");
  } finally { r.done(); }
});

test("agentPackageDiffers: the pinned package's version, and whether the folder differs; it writes nothing", (t) => {
  const d = tempDir("pkgdiff-");
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const folder = join(d, BLANKET_PACKAGE_FOLDER);
  assert.deepEqual(agentPackageDiffers(folder), { version: AGENT_VERSION, differs: true });
  assert.equal(existsSync(folder), false, "no write");
  unpackAgentPackage(folder);
  assert.deepEqual(agentPackageDiffers(folder), { version: AGENT_VERSION, differs: false });
  writeFileSync(join(folder, "manifest.json"), "changed");
  assert.deepEqual(agentPackageDiffers(folder), { version: AGENT_VERSION, differs: true });
  assert.equal(readFileSync(join(folder, "manifest.json"), "utf8"), "changed", "no write");
});

test("an end by itself (the operator's quit): the proxy stops, the member ticks null, running() is false, and the folder's set drops it", async () => {
  const r = rig();
  try {
    const a = r.mk(A);
    await a.chrome.start();
    const main = r.mainOf(a.paths.profile)[0];
    r.w.end(main.pid);
    assert.equal(a.chrome.running(), false);
    await until(() => a.ticks.at(-1) === null);
    assert.equal(a.ticks.at(-1), null);
    await until(() => a.proxy.events.at(-1) === "stop");
    assert.deepEqual(a.proxy.events, ["start", "stop"]);
    assert.ok(r.w.logs.includes(`profile ${A}: the Chrome exited by itself; its address proxy stops`));
    r.pin.differs = true;
    await a.chrome.start();
    assert.equal(r.pin.writes, 2, "the next use starts it, and no Chrome loads the folder then");
    await a.chrome.stop("idle");
  } finally { r.done(); }
});

test("the version stop: a newer operator's Chrome and a newer app on disk give the repo's Chrome its reason; another profile's Chrome is never the operator's", async () => {
  const r = rig();
  try {
    const a = r.mk(A), c = r.mk(C);
    await a.chrome.start();
    await c.chrome.start();
    const helper = (v: string) => `${APP}/Contents/Frameworks/Google Chrome Framework.framework/Versions/${v}/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper`;
    r.w.add({ argv: [helper(VERSION), "--type=renderer"], ppid: a.chrome.chromeId()!.pid });
    r.w.add({ argv: [helper("160.0.1.1"), "--type=renderer"], ppid: c.chrome.chromeId()!.pid });
    const stop = (disk: string | null) => macVersionStop(r.w.procs, a.chrome.macApp()!, a.chrome.chromeId()!.pid, a.paths.profile, r.w.paths.state, "the repo's Chrome", () => disk);
    assert.equal(stop("160.0.1.1"), null, "c.d's newer Chrome is no operator's Chrome");
    const operator = r.w.add({ argv: [CHROME_STABLE_BIN], ppid: 1 });
    r.w.add({ argv: [helper("159.0.1.1"), "--type=gpu-process"], ppid: operator.pid });
    assert.equal(stop("159.0.1.1"), `the operator's Chrome runs 159.0.1.1 and 159.0.1.1 is on disk, newer than the repo's Chrome's ${VERSION}`);
    assert.equal(stop(VERSION), null, "the disk holds the repo's Chrome's version");
    assert.equal(stop(null), null);
    await a.chrome.stop("idle"); await c.chrome.stop("idle");
  } finally { r.done(); }
});

test("the gate: start() asks none (the registry asks it for an agent's use); windowRestart() and reseat() ask it only when gated, so a send's and a job's start restart while it holds", async () => {
  const r = rig();
  try {
    const a = r.mk(A, { held: () => HELD });
    await a.chrome.start();
    assert.equal(a.chrome.running(), true, "a send's or a job's start");
    const pid = a.chrome.chromeId()!.pid;
    await a.chrome.windowRestart({ gated: true });
    assert.equal(a.chrome.chromeId()?.pid, pid, "an agent's start: held");
    await a.chrome.windowRestart({ gated: false });
    assert.ok(!r.w.alive(pid) && a.chrome.running(), "a send's start: the window restart runs");
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    const before = a.chrome.chromeId()!.pid;
    assert.equal(await a.chrome.reseat({ gated: true }), false);
    assert.equal(a.chrome.chromeId()?.pid, before, "an agent's start: no re-seat");
    assert.equal(await a.chrome.reseat({ gated: false }), true);
    assert.ok(!r.w.alive(before) && a.chrome.running(), "a send's start: the re-seat runs");
    await a.chrome.stop("idle");
  } finally { r.done(); }
});

test("afterReseat() makes only the template of its copy go: a set-up that begins after the re-seat's copy and makes a new template keeps it", async () => {
  const r = rig();
  try {
    const a = r.mk(A);
    await a.chrome.start();
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    const g0 = r.t.generation();
    assert.equal(await a.chrome.reseat({ gated: true }), true);
    // During the re-seat's hello wait a set-up runs, and the template is set up again.
    r.t.setup(async () => {});
    assert.equal(r.t.generation(), g0 + 1, "each set-up is a new generation");
    await r.t.running();
    r.setUp();
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    assert.equal(a.chrome.afterReseat(), null, "the copy's template is gone already; the next start's re-seat takes the new one");
    assert.deepEqual([r.t.state(), existsSync(join(r.t.profile, "Default", "Secure Preferences"))], ["ready", true]);
    // The same generation: the template goes.
    assert.equal(await a.chrome.reseat({ gated: true }), true);
    writeLoad(a.paths.profile, r.pkgDir, { reasons: [16777216] });
    assert.equal(a.chrome.afterReseat(), TEMPLATE_START.profile);
    assert.equal(r.t.state(), "none");
    await a.chrome.stop("idle");
  } finally { r.done(); }
});

test("the Preferences write reads no link: a link at Default/Preferences reads as no file, its target keeps its bytes, and a file takes its place", async () => {
  const r = rig();
  try {
    const a = r.mk(A);
    await a.chrome.start();
    await a.chrome.stop("idle");
    const outside = join(r.w.dir, "outside.json"), bytes = JSON.stringify({ outside: true, download: { default_directory: "/x" } });
    writeFileSync(outside, bytes);
    rmSync(join(a.paths.profile, "Default", "Preferences"));
    symlinkSync(outside, join(a.paths.profile, "Default", "Preferences"));
    await a.chrome.start();
    assert.equal(readFileSync(outside, "utf8"), bytes, "the link's target keeps its bytes");
    assert.ok(lstatSync(join(a.paths.profile, "Default", "Preferences")).isFile());
    const prefs = prefsOf(a.paths.profile);
    assert.deepEqual([prefs.outside, prefs.download.default_directory], [undefined, join(a.paths.home, "Downloads")], "nothing of the target came in");
    await a.chrome.stop("idle");
  } finally { r.done(); }
});

test("a find that sees two Chromes on the profile fails the start, stops both, stops the proxy, and the folder's set drops the profile", async () => {
  const r = rig();
  try {
    let twice = true;
    const a = r.mk(A, { open: async (b, args) => { const code = await r.f.mac.open(b, args); if (twice) { twice = false; r.w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 }); } return code; } });
    await assert.rejects(a.chrome.start(), { message: `2 Chromes run on the profile ${A} after the start` });
    assert.deepEqual([r.mainOf(a.paths.profile).length, a.proxy.events, a.ticks], [0, ["start", "stop"], []]);
    assert.equal(r.pin.writes, 1);
    r.pin.differs = true;
    const c = r.mk(C);
    await c.chrome.start();
    assert.equal(r.pin.writes, 2, "no Chrome of a.b loads the folder after its failed start");
    await a.chrome.start();
    assert.equal(a.chrome.running(), true, "the next start works");
    await a.chrome.stop("idle"); await c.chrome.stop("idle");
  } finally { r.done(); }
});

/** A profile's receiver port: up at its Chrome's start, set_scopes answers ok. */
class FakePort implements ProfilePort {
  events!: ReceiverEvents;
  up = false;
  lines: AllowlistLine[] = [];
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  features() { return new Set(["scopes", "bridge", RECEIVER_REPO_SCOPES]); }
  async request(): Promise<Record<string, unknown>> { return { rules: 1, closed: 0, refused: 0 }; }
  allowlist(line: AllowlistLine) { this.lines.push(line); }
  endScope() {}
  hello() { this.up = true; this.events.up(); }
  drop() { if (this.up) { this.up = false; this.events.down(); } }
}

test("the operator's quit of one profile's Chrome during a use: only that profile's link ends, stopped has the reason exit, its pid leaves the watcher's set, and the next use starts it", async () => {
  const r = rig();
  try {
    const events: ProfileEvent[] = [];
    const parts = new Map<string, { part: ProfilePart; port: FakePort; ticks: unknown[]; chrome: MacProfileChrome }>();
    for (const key of [A, C]) {
      const port = new FakePort();
      // The receiver of the new Chrome says hello once its start found it.
      const m = r.mk(key, { open: async (b, a) => { const code = await r.f.mac.open(b, a); setImmediate(() => port.hello()); return code; } });
      const part = new ProfilePart({
        key, chrome: m.chrome, port, model: () => ({ notReady: () => (port.up && port.lines.length ? null : "not ready"), named: () => true }),
        log: (l) => r.w.logs.push(l), event: (e) => events.push(e), use: () => ({ inUse: true, quietFor: 0 }), idleMs: () => 600_000,
        clock: () => r.w.now, wall: () => r.w.now, sleep: (ms) => r.w.sleep(ms),
      });
      parts.set(key, { part, port, ticks: m.ticks, chrome: m.chrome });
    }
    const a = parts.get(A)!, c = parts.get(C)!;
    assert.equal(await a.part.wake(), null);
    assert.equal(await c.part.wake(), null);
    const pid = a.chrome.chromeId()!.pid;
    // The operator's Command-Q: the Chrome ends, then its shim's link.
    r.w.end(pid);
    a.port.drop();
    assert.deepEqual(events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "exit", by: null }]);
    assert.deepEqual([a.part.state(), c.part.state(), c.chrome.running(), c.port.isUp()], ["stopped", "ready", true, true]);
    await until(() => a.ticks.at(-1) === null);
    assert.equal(a.ticks.at(-1), null, "its pid leaves the watcher's set");
    assert.equal(await a.part.wake(), null, "the next use starts it");
    assert.ok(a.chrome.running() && a.chrome.chromeId()!.pid !== pid);
    for (const x of [a, c]) await x.part.shutdown();
  } finally { r.done(); }
});

test("a cause of the folder guard is a cause of the whole box: the start throws ProfileBoxCause with it, before the folder and any open", async () => {
  const r = rig();
  try {
    const a = r.mk(A, { folderGuard: async () => "the folder's made-up cause" });
    await assert.rejects(a.chrome.start(), (e: Error) => e instanceof ProfileBoxCause && e.message === "the folder's made-up cause");
    assert.deepEqual([r.f.calls.length, existsSync(a.paths.dir), a.chrome.running()], [0, false, false]);
  } finally { r.done(); }
});

test("C12's text holds the reasons of a failed start of the repo's Chrome on the Mac", () => {
  const c12 = readFileSync(new URL("../docs/contracts/C12.md", import.meta.url), "utf8");
  for (const r of [MAC_PROFILE_FLAGS_TEXT, "the repo's Chrome did not come up on its profile within 15 s after open", TEMPLATE_START.profile]) assert.ok(c12.includes(`\`${r}\``), r);
});

test("C11, the switches on the Mac: the Chrome of the profile jobs starts with no window switch, a repo's profile keeps both; macWindowSwitched reads the running Chrome's arguments", async () => {
  const r = rig();
  try {
    const a = r.mk(A), j = r.mk(JOBS);
    assert.equal(j.chrome.macWindowSwitched(), null, "no Chrome runs");
    await a.chrome.start();
    await j.chrome.start();
    assert.ok(windowSwitched(r.f.calls[0].args), "a repo's profile: both switches");
    assert.ok(!windowSwitched(r.f.calls[1].args), r.f.calls[1].args.join(" "));
    assert.equal(a.chrome.macWindowSwitched(), true);
    assert.equal(j.chrome.macWindowSwitched(), false);
  } finally { r.done(); }
});

test("C12, the stops: a Mac profile's stop asks its receiver's close_all first, and its Chrome, which runs on with no window, gets SIGTERM after the settle time; with no close_all in the hello SIGTERM goes at once, with one log line", async () => {
  const r = rig();
  try {
    const order: string[] = [];
    let held = 0;
    const features = new Set(["scopes", CLOSE_ALL_FEATURE]);
    const link = { connected: () => true, features: () => features, request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
    const a = r.mk(A, { closeLink: () => link, kill: (p, s) => { if (Math.abs(p) === held) order.push(`${s} at ${r.w.now}`); r.w.kill(p, s); } });
    await a.chrome.start();
    held = a.chrome.chromeId()!.pid;
    assert.equal(await a.chrome.stop("idle"), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    const at = order.map((x) => Number(x.split(" at ")[1]));
    assert.ok(at[1] - at[0] >= CLOSE_SETTLE_MS, "the settle time before the signal");
    assert.equal(a.ticks.at(-1), "stop", "its pid leaves the watcher's set only after its exit");
    order.length = 0;
    features.delete(CLOSE_ALL_FEATURE);
    await a.chrome.start();
    held = a.chrome.chromeId()!.pid;
    assert.equal(await a.chrome.stop("idle"), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["SIGTERM"]);
    assert.ok(r.w.logs.includes(`profile ${A}: its windows did not close before the stop (its extension has no close_all); what its pages wrote in the last seconds (cookies, site data) may be lost`));
    // The service's own stop: the close's request and settle have CLOSE_SHUTDOWN_MS_MAC together.
    order.length = 0;
    features.add(CLOSE_ALL_FEATURE);
    await a.chrome.start();
    held = a.chrome.chromeId()!.pid;
    assert.equal(await a.chrome.stop("shutdown"), true);
    const end = order.map((x) => Number(x.split(" at ")[1]));
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(end[1] - end[0] >= CLOSE_SETTLE_MS && end[1] - end[0] <= CLOSE_SHUTDOWN_MS_MAC, "within the Mac's bound of the service's own stop");
  } finally { r.done(); }
});

// C12, the stops on a Mac: a Mac Chrome keeps its profile after its last window, so its cookies reach the disk only by
// Chrome's commit timer, at most 30 s after a change. A non-urgent stop waits until 31 s after the last write it knows.
const WAIT_LINE = (s: number, what = "its last use") => `profile ${A}: the stop waits ${s} s before its signal, until 31 s after ${what}: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`;

/**
 * A Mac profile's part over its real Chrome, with a receiver link that answers close_all: `order` gets each close_all and
 * each signal of the held Chrome with the clock's time; `hook(at, f)` runs f in the Chrome's first sleep at or after `at`.
 */
function waitRig(key = A) {
  const r = rig();
  const order: string[] = [], opens: number[] = [], hooks: { at: number; f: () => void }[] = [];
  let held = 0;
  const port = new FakePort();
  const link = { connected: () => true, features: () => new Set(["scopes", CLOSE_ALL_FEATURE]), request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
  const m = r.mk(key, {
    closeLink: () => link,
    kill: (p, sig) => { const mine = Math.abs(p) === held; if (mine) order.push(`${sig} at ${r.w.now}`); r.w.kill(p, sig); if (mine) port.drop(); },
    open: async (b, a) => { opens.push(r.w.now); const code = await r.f.mac.open(b, a); setImmediate(() => port.hello()); return code; },
    sleep: async (ms) => { await r.w.sleep(ms); for (const h of [...hooks]) if (r.w.now >= h.at) { hooks.splice(hooks.indexOf(h), 1); h.f(); } },
  });
  const use = { inUse: false, quietFor: Infinity };
  const part = new ProfilePart({
    key, chrome: m.chrome, port, model: () => ({ notReady: () => (port.up && port.lines.length ? null : "not ready"), named: () => true }),
    log: (l) => r.w.logs.push(l), event: () => {}, use: () => ({ ...use }), idleMs: () => 600_000, clock: () => r.w.now, wall: () => r.w.now, sleep: (ms) => r.w.sleep(ms),
  });
  const start = async (o: { quiet?: boolean } = {}) => { assert.equal(await part.wake(o.quiet ? { quiet: true } : {}), null); held = m.chrome.chromeId()!.pid; return held; };
  const at = (name: string) => Number(order.find((x) => x.startsWith(name))?.split(" at ")[1] ?? NaN);
  const hook = (when: number, f: () => void) => { hooks.push({ at: when, f }); };
  const hold = () => { held = m.chrome.chromeId()!.pid; return held; };
  return { ...r, order, opens, port, part, chrome: m.chrome, use, start, at, hook, hold };
}

test("C12, the stops on a Mac: an idle stop of a profile used 5 s ago waits after the close until 31 s after the use (about 26 s), then signals; a use 40 s ago waits not; the use that the scopes report counts too", async () => {
  const r = waitRig();
  try {
    await r.start();
    r.part.used();
    const usedAt = r.w.now;
    await r.w.sleep(5_000);
    const t0 = r.w.now;
    await r.part.stopFor("idle");
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 5_000 && r.at("SIGTERM") - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.at("SIGTERM") - usedAt >= WRITE_WAIT_MS, "the signal comes 31 s after the use or later");
    assert.equal(r.w.logs.filter((l) => l.includes("the stop waits")).length, 1);
    assert.ok(r.w.logs.includes(WAIT_LINE(25)), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
    assert.ok(r.w.logs.includes(`profile ${A}: the Chrome stopped (idle)`));
    // A use 40 s ago: the settle time only.
    r.order.length = 0;
    await r.start();
    r.part.used();
    await r.w.sleep(40_000);
    let t1 = r.w.now;
    await r.part.stopFor("idle");
    assert.ok(r.at("SIGTERM") - t1 < CLOSE_SETTLE_MS + 200, `no wait: ${r.at("SIGTERM") - t1}`);
    // The part's own last use is old, but the scopes' use (an MCP call on the ready Chrome) was 5 s ago.
    r.order.length = 0;
    await r.start();
    await r.w.sleep(60_000);
    r.use.quietFor = 5_000;
    t1 = r.w.now;
    await r.part.stopFor("cap");
    assert.ok(r.at("SIGTERM") - t1 >= WRITE_WAIT_MS - 5_000 && r.at("SIGTERM") - t1 < WRITE_WAIT_MS - 5_000 + 200, `the cap's stop waits too: ${r.at("SIGTERM") - t1}`);
    await r.part.shutdown();
  } finally { r.done(); }
});

test("C12, the stops: on a Mac the jobs profile's stop sends no close_all and logs why once; its idle stop still waits until 31 s after a use 5 s before, and its urgent stop signals at once", async () => {
  const r = waitRig(JOBS);
  const NO_CLOSE = `profile ${JOBS}: the stop sends no close_all: on a Mac the jobs Chrome has no window but its private job windows, so the close would first open one in the Dock, and a Mac Chrome writes nothing at its last window's close`;
  try {
    await r.start();
    r.part.used();
    const usedAt = r.w.now;
    await r.w.sleep(5_000);
    const t0 = r.w.now;
    await r.part.stopFor("idle");
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["SIGTERM"], "no close_all");
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 5_000 && r.at("SIGTERM") - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.at("SIGTERM") - usedAt >= WRITE_WAIT_MS, "the signal comes 31 s after the use or later");
    assert.equal(r.w.logs.filter((l) => l === NO_CLOSE).length, 1, r.w.logs.join("\n"));
    assert.ok(r.w.logs.includes(`profile ${JOBS}: the stop waits 26 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
    assert.ok(r.w.logs.includes(`profile ${JOBS}: the Chrome stopped (idle)`));
    r.order.length = 0;
    r.w.logs.length = 0;
    await r.start();
    r.part.used();
    await r.w.sleep(1_000);
    const t1 = r.w.now;
    await r.part.shutdown();
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["SIGTERM"], "no close_all");
    assert.ok(r.at("SIGTERM") - t1 < 200, `the signal at once: ${r.at("SIGTERM") - t1}`);
    assert.equal(r.w.logs.filter((l) => l === NO_CLOSE).length, 1, r.w.logs.join("\n"));
    assert.ok(!r.w.logs.some((l) => l.includes("the stop waits") || l.includes(": its windows")), r.w.logs.join("\n"));
  } finally { r.done(); }
});

test("C12, the stops on a Mac: the service's own stop, a fail-closed stop, receiver_missing, the operator's stop, off and the switch wait not, also after a use 1 s ago", async () => {
  for (const why of ["shutdown", "failed_closed", "receiver_missing", "stop", "off", "switch"] as const) {
    const r = waitRig();
    try {
      await r.start();
      r.part.used();
      await r.w.sleep(1_000);
      const t0 = r.w.now;
      if (why === "shutdown") await r.part.shutdown(); else await r.part.stopFor(why);
      assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"], why);
      assert.ok(r.at("SIGTERM") - t0 < (why === "shutdown" ? CLOSE_SHUTDOWN_MS_MAC : CLOSE_SETTLE_MS) + 200, `${why}: no wait (${r.at("SIGTERM") - t0})`);
      assert.ok(!r.w.logs.some((l) => l.includes("the stop waits")), why);
      if (why !== "shutdown") await r.part.shutdown();
    } finally { r.done(); }
  }
});

// C12, the stops on a Mac: with --exit-timeout (the plist's ExitTimeOut) the service's own stop waits too; the service
// gives each part the time from its stop to the latest end of a wait (exitWaitMs: 10 s before the timeout from the stop's
// start, for the signals' 5 s + 2 s and EXIT_SPARE_MS).
const BOUND_LINE = (who: string, s: number) => `profile ${who}: the stop waits ${s} s before its signal, not until 31 s after its last use: the service's stop must end before launchd's ExitTimeOut; on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`;

test("C12, the stops on a Mac: exitWaitMs gives the time left for a wait at the service's own stop: the timeout less the signals' 7 s, EXIT_SPARE_MS and the stop's time so far, or 0", () => {
  assert.equal(EXIT_SPARE_MS, 3_000);
  assert.equal(exitWaitMs(60, 0), 50_000);
  assert.equal(exitWaitMs(60, 8_000), 42_000, "after the writes' 8 s");
  assert.equal(exitWaitMs(20, 0), 10_000);
  assert.equal(exitWaitMs(10, 0), 0, "no time for a wait");
  assert.equal(exitWaitMs(10, 4_000), 0, "never below 0");
});

test("C12, the stops on a Mac: the service's wiring of the bound (shutdownWait): on a Mac with --exit-timeout each bound ends at least 10 s before the timeout from the stop's start; on Linux with it, and on a Mac without it, no bound; service.ts reads the stop's start first and gives the bound after the writes and the blanket Chrome's end", () => {
  for (const elapsedMs of [0, 3_000, 8_000, 15_000, 49_999, 50_000, 70_000]) {
    const mac = shutdownWait({ darwin: true, exitTimeoutS: 60, elapsedMs });
    assert.ok(mac.waitMs === undefined || elapsedMs + mac.waitMs <= 60_000 - 10_000, `${elapsedMs}: the bound ends 10 s before the timeout or earlier`);
    assert.deepEqual(mac, elapsedMs < 50_000 ? { waitMs: 50_000 - elapsedMs } : {}, `${elapsedMs}`);
    assert.deepEqual(shutdownWait({ darwin: false, exitTimeoutS: 60, elapsedMs }), {}, `Linux, ${elapsedMs}: no bound`);
    assert.deepEqual(shutdownWait({ darwin: true, exitTimeoutS: undefined, elapsedMs }), {}, `no option, ${elapsedMs}: no bound`);
  }
  assert.deepEqual(shutdownWait({ darwin: true, exitTimeoutS: 10, elapsedMs: 0 }), {}, "a timeout with no time for a wait");
  const svc = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  const body = svc.slice(svc.indexOf("stop: () => stopping ??= (async () => {"));
  const at = (s: string) => { const i = body.indexOf(s); assert.ok(i >= 0, s); return i; };
  const begun = at("const begun = performance.now();"), parts = at("state.stopParts();"), writes = at("await writesBeforeStop(profiles, sharedKeep);"), blanket = at("await blanketPart?.shutdown();");
  const bound = at("await profiles?.shutdown(shutdownWait({ darwin, exitTimeoutS: o.exitTimeoutS, elapsedMs: performance.now() - begun }));");
  assert.ok(begun < parts && parts < writes && writes < blanket && blanket < bound, "the stop's start first; the bound after the writes and the blanket Chrome's end");
  assert.equal(body.split("profiles?.shutdown(").length - 1, 1, "one shutdown of the profiles at the stop");
});

test("C12, the stops on a Mac: a travel's Chrome at the service's own stop (Profiles.shutdown with a bound): a fresh import makes it wait after the close until 31 s after the import, and its link closes only after its stop", async () => {
  const r = rig();
  const T = "t-0123456789abcdef";
  const order: string[] = [];
  let held = 0;
  const port = new FakePort();
  const close = { connected: () => true, features: () => new Set(["scopes", CLOSE_ALL_FEATURE]), request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
  const reg = new Profiles({
    log: (l) => r.w.logs.push(l), clock: () => r.w.now, wall: () => r.w.now, sleep: (ms) => r.w.sleep(ms), helloWaitMs: 2_000, readyWaitMs: 2_000,
    idle: { ms: () => 600_000, everyMs: 3_600_000 }, use: () => ({ inUse: false, quietFor: Infinity }),
    make: (key) => {
      const m = r.mk(key, {
        closeLink: () => close,
        kill: (p, sig) => { const mine = Math.abs(p) === held; if (mine) order.push(`${sig} at ${r.w.now}`); r.w.kill(p, sig); if (mine) port.drop(); },
        open: async (b, a) => { const code = await r.f.mac.open(b, a); setImmediate(() => port.hello()); return code; },
      });
      const link = { start: async () => {}, stop: async () => { order.push(`link stop at ${r.w.now}`); }, dropConnection: () => { order.push(`link drop at ${r.w.now}`); } };
      return { chrome: m.chrome, port, link, model: () => ({ notReady: () => (port.up && port.lines.length ? null : "not ready"), named: () => true }) };
    },
  });
  try {
    const travel = reg.travelChromes(() => null);
    assert.equal(await travel.wake(T, { quiet: true }), null);
    held = travel.pid(T)!;
    assert.ok(held > 0);
    travel.wrote(T);
    await r.w.sleep(5_000);
    const t0 = r.w.now;
    await reg.shutdown(shutdownWait({ darwin: true, exitTimeoutS: 60, elapsedMs: 0 }));
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM", "link drop", "link stop"], "the close, the wait and the signal, then the link");
    const at = (name: string) => Number(order.find((x) => x.startsWith(name))!.split(" at ")[1]);
    assert.ok(at("SIGTERM") - t0 >= WRITE_WAIT_MS - 5_000 && at("SIGTERM") - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${at("SIGTERM") - t0}`);
    assert.ok(at("link stop") >= at("SIGTERM"), "the link closes after the stop");
    assert.ok(r.w.logs.includes(`profile ${T}: the stop waits 25 s before its signal, until 31 s after the end of a travel's import into it: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
    assert.ok(r.w.logs.includes(`profile ${T}: the Chrome stopped (shutdown)`));
  } finally { await reg.shutdown(); r.done(); }
});

test("C12, the stops on a Mac: with --exit-timeout 60 the service's own stop of a profile used 5 s ago waits after the close until 31 s after the use (about 26 s), then signals; the jobs profile's too, with no close_all; the end of a travel's import counts; without the option it signals within the close's bound", async () => {
  const waitMs = exitWaitMs(60, 0);
  const r = waitRig();
  try {
    await r.start();
    r.part.used();
    await r.w.sleep(5_000);
    let t0 = r.w.now;
    await r.part.shutdown({ waitMs });
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 5_000 && r.at("SIGTERM") - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.w.logs.includes(WAIT_LINE(25)), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
    assert.ok(r.w.logs.includes(`profile ${A}: the Chrome stopped (shutdown)`));
  } finally { r.done(); }
  const t = waitRig();
  try {
    await t.start({ quiet: true });
    t.part.wrote();
    await t.w.sleep(10_000);
    const t0 = t.w.now;
    await t.part.shutdown({ waitMs });
    assert.ok(t.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 10_000 && t.at("SIGTERM") - t0 < WRITE_WAIT_MS - 10_000 + 200, `about 21 s: ${t.at("SIGTERM") - t0}`);
    assert.ok(t.w.logs.includes(WAIT_LINE(20, "the end of a travel's import into it")), t.w.logs.filter((l) => l.includes("waits")).join("\n"));
  } finally { t.done(); }
  const j = waitRig(JOBS);
  try {
    await j.start();
    j.part.used();
    await j.w.sleep(5_000);
    const t0 = j.w.now;
    await j.part.shutdown({ waitMs });
    assert.deepEqual(j.order.map((x) => x.split(" at ")[0]), ["SIGTERM"], "no close_all");
    assert.ok(j.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 5_000 && j.at("SIGTERM") - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${j.at("SIGTERM") - t0}`);
    assert.ok(j.w.logs.includes(`profile ${JOBS}: the stop waits 26 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`), j.w.logs.filter((l) => l.includes("waits")).join("\n"));
  } finally { j.done(); }
  const n = waitRig();
  try {
    await n.start();
    n.part.used();
    await n.w.sleep(5_000);
    const t0 = n.w.now;
    await n.part.shutdown();
    assert.ok(n.at("SIGTERM") - t0 < CLOSE_SHUTDOWN_MS_MAC + 200, `no option: no wait (${n.at("SIGTERM") - t0})`);
    assert.ok(!n.w.logs.some((l) => l.includes("the stop waits")));
  } finally { n.done(); }
});

test("C12, the stops on a Mac: with a short --exit-timeout the service's own stop's wait ends at its bound; with no time left after the close it waits not", async () => {
  const r = waitRig();
  try {
    await r.start();
    r.part.used();
    await r.w.sleep(5_000);
    let t0 = r.w.now;
    await r.part.shutdown({ waitMs: exitWaitMs(20, 0) });
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(r.at("SIGTERM") - t0 >= 10_000 && r.at("SIGTERM") - t0 < 10_000 + 200, `the bound, 10 s before the timeout: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.w.logs.includes(BOUND_LINE(A, 9)), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
  } finally { r.done(); }
  const q = waitRig();
  try {
    await q.start();
    q.part.used();
    await q.w.sleep(5_000);
    const t0 = q.w.now;
    await q.part.shutdown({ waitMs: exitWaitMs(20, 9_500) });
    assert.ok(q.at("SIGTERM") - t0 < CLOSE_SHUTDOWN_MS_MAC + 200, `the bound passed during the close: no wait (${q.at("SIGTERM") - t0})`);
    assert.ok(!q.w.logs.some((l) => l.includes("the stop waits")));
  } finally { q.done(); }
});

test("C12, the stops on a Mac: with --exit-timeout the service's own stop that comes during an idle stop's wait does not end it at once: the wait ends at the stop's bound, then the signal", async () => {
  const r = waitRig();
  try {
    await r.start();
    r.part.used();
    const t0 = r.w.now;
    let shut: Promise<void> | null = null;
    r.hook(t0 + 3_000, () => { shut = r.part.shutdown({ waitMs: 10_000 }); });
    await r.part.stopFor("idle");
    assert.ok(shut !== null, "the service's stop came during the wait");
    assert.ok(r.at("SIGTERM") - t0 >= 13_000 && r.at("SIGTERM") - t0 < 13_000 + 200, `the bound ended the wait: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.w.logs.includes(`profile ${A}: the service's stop ended the wait at its bound, before launchd's ExitTimeOut; the stop signals its Chrome now`), r.w.logs.join("\n"));
    assert.ok(!r.w.logs.includes(`profile ${A}: an urgent stop ended the wait; the stop signals its Chrome now`));
    await shut;
    assert.equal(r.chrome.running(), false);
  } finally { r.done(); }
});

test("--exit-timeout SECONDS: launchd's ExitTimeOut of the service's job, a whole number from 1 to 3600; an empty or other value is a usage error; none gives null; on Linux startService gets none, with one log line; with --fake it is a usage error", async () => {
  const { exitTimeoutOption, SERVICE_USAGE } = await import("../src/service/main.ts");
  const { UsageError } = await import("../src/errors.ts");
  assert.match(SERVICE_USAGE, / \[--exit-timeout SECONDS\] /);
  assert.equal(exitTimeoutOption({}), null);
  assert.equal(exitTimeoutOption({ "exit-timeout": "60" }), 60);
  assert.equal(exitTimeoutOption({ "exit-timeout": "1" }), 1);
  assert.equal(exitTimeoutOption({ "exit-timeout": "3600" }), 3600);
  assert.throws(() => exitTimeoutOption({ "exit-timeout": "" }), (e: unknown) => e instanceof UsageError && /--exit-timeout is empty/.test((e as Error).message));
  for (const bad of ["0", "-5", "1.5", "60s", "060", "3601", " 60", "0x3c"]) {
    assert.throws(() => exitTimeoutOption({ "exit-timeout": bad }), (e: unknown) => e instanceof UsageError && /--exit-timeout must be launchd's ExitTimeOut of the service's job: a whole number of seconds from 1 to 3600/.test((e as Error).message), bad);
  }
  const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  assert.ok(cli.includes('"exit-timeout": { type: "string" }'), "the CLI takes the flag");
  // On Linux the option gives startService nothing, with one log line; on a Mac its seconds, with no line.
  const { exitTimeoutFor, EXIT_TIMEOUT_LINUX } = await import("../src/service/main.ts");
  const logs: string[] = [];
  assert.equal(exitTimeoutFor({ "exit-timeout": "60" }, false, (l) => logs.push(l)), null);
  assert.deepEqual(logs, [EXIT_TIMEOUT_LINUX]);
  assert.equal(EXIT_TIMEOUT_LINUX, "service: --exit-timeout changes nothing on Linux: the unit's TimeoutStopSec bounds the service's stop");
  logs.length = 0;
  assert.equal(exitTimeoutFor({ "exit-timeout": "60" }, true, (l) => logs.push(l)), 60);
  assert.equal(exitTimeoutFor({}, false, (l) => logs.push(l)), null);
  assert.deepEqual(logs, [], "no line on a Mac, and none without the option");
  const main = readFileSync(new URL("../src/service/main.ts", import.meta.url), "utf8");
  assert.ok(main.includes("const exitTimeout = exitTimeoutFor(v, darwin, log);") && main.includes("...(exitTimeout !== null ? { exitTimeoutS: exitTimeout } : {}),"), "serviceMain gives startService exitTimeoutFor's value");
  // With --fake: a usage error (exit 2), and no fake starts.
  const run = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
    execFile(process.execPath, [fileURLToPath(new URL("../bin/agent-browser.js", import.meta.url)), "service", "--fake", "--exit-timeout", "60", "--control-door", "/x/c.sock"], { timeout: 30_000 },
      (e, _out, stderr) => resolve({ code: e ? (e as { code?: number }).code ?? 1 : 0, stderr }));
  });
  assert.equal(run.code, 2, run.stderr);
  assert.match(run.stderr, /--exit-timeout does not go with --fake/);
});

test("C12, the stops on a Mac: the end of a travel's import 10 s before the release of its quiet Chrome counts as the write; a quiet export (no write) waits not", async () => {
  const r = waitRig();
  try {
    await r.start({ quiet: true });
    r.part.wrote();
    await r.w.sleep(10_000);
    const t0 = r.w.now;
    await r.part.release();
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 10_000 && r.at("SIGTERM") - t0 < WRITE_WAIT_MS - 10_000 + 200, `about 21 s: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.w.logs.includes(WAIT_LINE(20, "the end of a travel's import into it")), r.w.logs.filter((l) => l.includes("waits")).join("\n"));
    // An export's quiet Chrome reads only: its release has no write to wait for.
    r.order.length = 0;
    await r.start({ quiet: true });
    const t1 = r.w.now;
    await r.part.release();
    assert.ok(r.at("SIGTERM") - t1 < CLOSE_SETTLE_MS + 200, `no wait: ${r.at("SIGTERM") - t1}`);
    await r.part.shutdown();
  } finally { r.done(); }
});

test("C12, the stops on a Mac: a Chrome that exits by itself during the wait gets no signal, and the stop still reports it", async () => {
  const r = waitRig();
  try {
    const pid = await r.start();
    r.part.used();
    const t0 = r.w.now;
    r.hook(t0 + 10_000, () => r.w.end(pid));
    await r.part.stopFor("idle");
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all"], "no signal");
    assert.ok(r.w.now - t0 < 10_000 + 2_000 + 500, "the exit ended the wait");
    assert.ok(r.w.logs.includes(`profile ${A}: its Chrome exited by itself during the wait`));
    assert.ok(r.w.logs.includes(`profile ${A}: the Chrome stopped (idle)`));
    await r.part.shutdown();
  } finally { r.done(); }
});

test("C12, the stops on a Mac: a wake of the profile during the wait waits for the stop's end, then starts a new Chrome; an urgent stop during the wait ends it at once", async () => {
  const r = waitRig();
  try {
    const old = await r.start();
    r.part.used();
    const t0 = r.w.now;
    let woke: Promise<unknown> | null = null;
    r.hook(t0 + 5_000, () => { woke = r.part.wake(); });
    await r.part.stopFor("idle");
    assert.ok(woke !== null, "the wake came during the wait");
    assert.equal(await woke, null, "the wake starts the profile");
    assert.equal(r.opens.length, 2);
    assert.ok(r.opens[1] >= r.at("SIGTERM"), `the new Chrome's open (${r.opens[1]}) comes after the old one's signal (${r.at("SIGTERM")})`);
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 200, "the wake did not cut the wait");
    const now = r.hold();
    assert.ok(now !== old && !r.w.alive(old));
    assert.equal(r.part.state(), "ready");
    // The service's own stop during the wait of an idle stop: the signal goes at once.
    r.order.length = 0;
    r.part.used();
    const t1 = r.w.now;
    let shut: Promise<void> | null = null;
    r.hook(t1 + 3_000, () => { shut = r.part.shutdown(); });
    await r.part.stopFor("idle");
    assert.ok(r.at("SIGTERM") - t1 >= 3_000 && r.at("SIGTERM") - t1 < 3_000 + 200, `the urgent stop ended the wait: ${r.at("SIGTERM") - t1}`);
    assert.ok(r.w.logs.includes(`profile ${A}: an urgent stop ended the wait; the stop signals its Chrome now`));
    await shut;
    assert.equal(r.chrome.running(), false);
  } finally { r.done(); }
});

test("C12, the stops on a Mac: the shared profile's Chrome and the blanket Chrome wait at their stop by use (idle) and for a restart (move), and not at their other stops; the service's halt ends the unit's wait", async () => {
  const r = rig();
  const order: string[] = [];
  let held = 0;
  const link = { connected: () => true, features: () => new Set(["scopes", CLOSE_ALL_FEATURE]), request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
  const kill = (p: number, sig: NodeJS.Signals) => { if (Math.abs(p) === held) order.push(`${sig} at ${r.w.now}`); r.w.kill(p, sig); };
  const sigAfter = (t0: number) => Number(order.find((x) => x.startsWith("SIG"))!.split(" at ")[1]) - t0;
  const last = () => ({ ago: 5_000, what: "its last use" });
  try {
    const u = new ChromeUnit(r.w.deps(new FakeTools(), { mac: r.f.mac, closeLink: () => link, kill }));
    u.config = { ...CONFIG };
    for (const why of ["idle", "watch", "stop", "off", "move"]) {
      order.length = 0;
      assert.equal(await u.start(), true, why);
      held = u.chromeId()!.pid;
      const t0 = r.w.now;
      assert.equal(await u.stop({ why, last }), true, why);
      const waits = why === "idle" || why === "move", want = waits ? WRITE_WAIT_MS - 5_000 : CLOSE_SETTLE_MS;
      assert.ok(sigAfter(t0) >= (waits ? want : 0) && sigAfter(t0) < want + 200, `the unit, ${why}: ${sigAfter(t0)}`);
    }
    assert.ok(r.w.logs.includes("unit: the stop waits 25 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close"));
    // The service's stop halts the unit: a wait that runs ends.
    order.length = 0;
    assert.equal(await u.start(), true);
    held = u.chromeId()!.pid;
    const t1 = r.w.now;
    const halting = u.stop({ why: "idle", last });
    await new Promise((res) => setImmediate(res));
    u.halt();
    assert.equal(await halting, true);
    assert.ok(sigAfter(t1) < CLOSE_SETTLE_MS + 400, `the halt ended the wait: ${sigAfter(t1)}`);
    const chrome = new BlanketChrome({
      paths: blanketPaths(r.w.paths.state, LINK), procs: r.w.procs, log: (l) => r.w.logs.push(l), launch: () => null, proxy: new FakeProxy(), hostFiles: () => {}, kill, clock: () => r.w.now, sleep: (ms) => r.w.sleep(ms),
      closeLink: () => link,
      mac: { launch: (p, e) => u.macBlanketLaunch(p, e), open: (b, a) => r.f.mac.open(b, a), guard: (b) => r.f.mac.guard(b), template: r.t, pkg: r.pkg, watcher: { tick: () => {}, stop: () => {} } },
    });
    for (const why of ["idle", "watch", "move"]) {
      order.length = 0;
      await chrome.start("bl");
      held = chrome.chromeId()!.pid;
      const t0 = r.w.now;
      assert.equal(await chrome.stop({ why, last, cut: () => false }), true, why);
      const waits = why === "idle" || why === "move", want = waits ? WRITE_WAIT_MS - 5_000 : CLOSE_SETTLE_MS;
      assert.ok(sigAfter(t0) >= (waits ? want : 0) && sigAfter(t0) < want + 200, `the blanket Chrome, ${why}: ${sigAfter(t0)}`);
    }
    assert.ok(r.w.logs.includes("blanket: the stop waits 25 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close"));
  } finally { r.done(); }
});

test("C12, the stops on a Mac: a stop just before the folder goes (a program's removal, a travel's end) does not wait, and it ends a wait that runs; the program's end and a travel's stop still wait", async () => {
  const r = waitRig();
  try {
    for (const why of ["program", "travel"] as const) {
      r.order.length = 0;
      await r.start();
      r.part.used();
      await r.w.sleep(1_000);
      const t0 = r.w.now;
      await r.part.stopFor(why, null, { folderGoes: true });
      assert.ok(r.at("SIGTERM") - t0 < CLOSE_SETTLE_MS + 200, `${why} with its folder going: no wait (${r.at("SIGTERM") - t0})`);
      assert.ok(!r.w.logs.some((l) => l.includes("the stop waits")), why);
    }
    r.order.length = 0;
    await r.start();
    r.part.used();
    let t0 = r.w.now;
    await r.part.stopFor("program");
    assert.ok(r.at("SIGTERM") - t0 >= WRITE_WAIT_MS - 200, `the program's end waits: ${r.at("SIGTERM") - t0}`);
    // A travel's end that comes during the wait of a stop by program: the signal goes at once.
    r.order.length = 0;
    await r.start();
    r.part.used();
    t0 = r.w.now;
    let end: Promise<void> | null = null;
    r.hook(t0 + 3_000, () => { end = r.part.stopFor("travel", null, { folderGoes: true }); });
    await r.part.stopFor("program");
    assert.ok(r.at("SIGTERM") - t0 >= 3_000 && r.at("SIGTERM") - t0 < 3_000 + 200, `the stop before the folder goes ended the wait: ${r.at("SIGTERM") - t0}`);
    assert.ok(r.w.logs.includes(`profile ${A}: an urgent stop ended the wait; the stop signals its Chrome now`));
    await end;
    await r.part.shutdown();
  } finally { r.done(); }
});

/**
 * The shared profile's unit part (no loops) on the Mac fake, or on Linux, with a close_all link: `order` gets its Chrome's
 * close_all and signals with the clock's time; `hook(at, f)` runs f in the unit's first sleep at or after `at`; `use` is
 * the part's use signal.
 */
function unitWaitRig(mac = true) {
  const r = rig();
  const order: string[] = [], hooks: { at: number; f: () => void }[] = [];
  let held = 0;
  const link = { connected: () => true, features: () => new Set(["scopes", CLOSE_ALL_FEATURE]), request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
  const use = { quietFor: Infinity };
  const part = new UnitPart({
    paths: r.w.paths, procs: r.w.procs, tools: new FakeTools(), owner: new Owner(async () => ({ active: "active", sub: "running", mainPid: process.pid }), () => {}), log: (l) => r.w.logs.push(l),
    endpoint: () => ({ form: mac ? "mac" : "pidfd" }), sessionsComplete: () => true, clock: () => r.w.now, wall: () => r.w.now, usePollMs: 2,
    use: { now: () => [], quietFor: () => use.quietFor },
    unit: r.w.deps(new FakeTools(), {
      closeLink: () => link, kill: (p, sig) => { if (Math.abs(p) === held) order.push(`${sig} at ${r.w.now}`); r.w.kill(p, sig); },
      sleep: async (ms) => { await r.w.sleep(ms); for (const h of [...hooks]) if (r.w.now >= h.at) { hooks.splice(hooks.indexOf(h), 1); h.f(); } },
      ...(mac ? { mac: r.f.mac } : { displays: { first: 173, last: 176 } }),
    }),
    ...(mac ? { mac: { watcher: { tick: () => {}, stop: () => {} }, versions: () => ({ agent: null, operator: null }), disk: () => null } } : {}),
  });
  part.onConfig({ enabled: true, chrome_bin: mac ? "" : "/usr/bin/chromium", chrome_args: [] });
  /** A running Chrome whose part saw no use for a minute: the use signal then gives the last use. */
  const start = async () => { order.length = 0; assert.equal(await part.unit.start(), true); held = part.unit.chromeId()!.pid; await r.w.sleep(60_000); };
  const stopUnit = (why: string) => (part as any).stopUnit(why) as Promise<boolean>;
  const sig = () => Number(order.find((x) => x.startsWith("SIGTERM"))?.split(" at ")[1] ?? NaN);
  const hook = (when: number, f: () => void) => { hooks.push({ at: when, f }); };
  return { ...r, part, use, order, start, stopUnit, sig, hook };
}

test("C12, the stops on a Mac, the shared profile's unit part: a stop by use and a restart (move) wait from the last use; stop, off and watch during the wait end it, and so does the service's stop; Linux does not wait", async () => {
  const u = unitWaitRig();
  try {
    for (const why of ["idle", "move"]) {
      await u.start();
      u.use.quietFor = 5_000;
      const t0 = u.w.now;
      assert.equal(await u.stopUnit(why), true, why);
      assert.ok(u.sig() - t0 >= WRITE_WAIT_MS - 5_000 && u.sig() - t0 < WRITE_WAIT_MS - 5_000 + 200, `${why}: about 26 s from the stop to its signal (${u.sig() - t0})`);
    }
    assert.ok(u.w.logs.includes("unit: the stop waits 25 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close"));
    for (const urgent of ["stop", "off", "watch"]) {
      await u.start();
      u.use.quietFor = 0;
      const t0 = u.w.now;
      let cut: Promise<boolean> | null = null;
      u.hook(t0 + 3_000, () => { cut = u.stopUnit(urgent); });
      assert.equal(await u.stopUnit("idle"), true, urgent);
      assert.ok(u.sig() - t0 >= 3_000 && u.sig() - t0 < 3_000 + 200, `${urgent} ended the wait: ${u.sig() - t0}`);
      await cut;
    }
    // The service's stop (the part's own stop, which halts the unit) during the wait of a restart.
    await u.start();
    u.use.quietFor = 0;
    const t0 = u.w.now;
    let halting: Promise<void> | null = null;
    u.hook(t0 + 3_000, () => { halting = u.part.stop(); });
    assert.equal(await u.stopUnit("move"), true);
    assert.ok(u.sig() - t0 >= 3_000 && u.sig() - t0 < 3_000 + 200, `the service's stop ended the wait: ${u.sig() - t0}`);
    await halting;
  } finally { u.done(); }
  const l = unitWaitRig(false);
  try {
    await l.start();
    l.use.quietFor = 5_000;
    const t0 = l.w.now;
    assert.equal(await l.stopUnit("idle"), true);
    assert.ok(l.sig() - t0 < CLOSE_SETTLE_MS + 200, `Linux: no wait (${l.sig() - t0})`);
    assert.ok(!l.w.logs.some((x) => x.includes("the stop waits")));
    await l.part.stop();
  } finally { l.done(); }
});

/** The blanket part over the real Mac blanket Chrome, with a close_all link; `use` is its idle rule's use signal. */
function blanketWaitRig() {
  const r = rig();
  const order: string[] = [], hooks: { at: number; f: () => void }[] = [];
  let held = 0;
  const link = { connected: () => true, features: () => new Set(["scopes", CLOSE_ALL_FEATURE]), request: async (op: string) => { order.push(`${op} at ${r.w.now}`); return { windows: 1, closed: 1 }; } };
  const u = new ChromeUnit(r.w.deps(new FakeTools(), { mac: r.f.mac }));
  u.config = { ...CONFIG };
  const chrome = new BlanketChrome({
    paths: blanketPaths(r.w.paths.state, LINK), procs: r.w.procs, log: (l) => r.w.logs.push(l), launch: () => null, proxy: new FakeProxy(), hostFiles: () => {},
    kill: (p, sig) => { if (Math.abs(p) === held) order.push(`${sig} at ${r.w.now}`); r.w.kill(p, sig); }, clock: () => r.w.now,
    sleep: async (ms) => { await r.w.sleep(ms); for (const h of [...hooks]) if (r.w.now >= h.at) { hooks.splice(hooks.indexOf(h), 1); h.f(); } },
    closeLink: () => link,
    mac: { launch: (p, e) => u.macBlanketLaunch(p, e), open: (b, a) => r.f.mac.open(b, a), guard: (b) => r.f.mac.guard(b), template: r.t, pkg: r.pkg, watcher: { tick: () => {}, stop: () => {} } },
  });
  const use = { inUse: false, quietFor: Infinity };
  const part = new BlanketPart({
    chrome, port: new FakePort(), model: () => ({ notReady: () => null, named: () => true }), removeCopy: () => {}, log: (l) => r.w.logs.push(l),
    clock: () => r.w.now, sleep: (ms) => r.w.sleep(ms), template: r.t, idle: { ms: () => 600_000, use: () => ({ ...use }), everyMs: 1 << 30 },
  });
  const start = async () => { order.length = 0; await chrome.start("bl"); held = chrome.chromeId()!.pid; };
  /** Every act of the part's queue has ended. */
  const settled = async () => { for (let c = (part as any).chain; ; c = (part as any).chain) { await c; if (c === (part as any).chain) return; } };
  const sig = () => Number(order.find((x) => x.startsWith("SIGTERM"))?.split(" at ")[1] ?? NaN);
  const hook = (when: number, f: () => void) => { hooks.push({ at: when, f }); };
  return { ...r, part, chrome, use, order, start, settled, sig, hook };
}

test("C12, the stops on a Mac, the blanket part: its stop by use and its version stop (move) wait from its last use; the set-up, the blanket scope's end and an urgent stop each end a wait that runs", async () => {
  const b = blanketWaitRig();
  try {
    for (const why of ["idle", "move"] as const) {
      await b.start();
      b.use.quietFor = 5_000;
      const t0 = b.w.now;
      b.part.stopFor(why);
      await b.settled();
      assert.ok(b.sig() - t0 >= WRITE_WAIT_MS - 5_000 && b.sig() - t0 < WRITE_WAIT_MS - 5_000 + 200, `${why}: about 26 s from the stop to its signal (${b.sig() - t0})`);
    }
    assert.ok(b.w.logs.includes("blanket: the stop waits 25 s before its signal, until 31 s after its last use: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close"));
    const cuts: [string, () => void][] = [
      ["an urgent stop (the watch)", () => b.part.stopFor("watch")],
      ["the blanket scope's end", () => b.part.sessionEnded("bl")],
      ["the set-up", () => { b.part.ops[SETUP_FEATURE]({} as never); }],
    ];
    for (const [name, cut] of cuts) {
      if (name === "the blanket scope's end") b.part.setSessions({ sessions: [{ scope: "bl", repo: "a/b", roots: [{ pid: 101, start: 5000 }], cgroup: null, lifetime_id: "lt-bl", mcp_token: null, blanket: true }] } as never);
      await b.start();
      b.use.quietFor = 0;
      const t0 = b.w.now;
      b.hook(t0 + 3_000, cut);
      b.part.stopFor("idle");
      await b.settled();
      assert.ok(b.sig() - t0 >= 3_000 && b.sig() - t0 < 3_000 + 200, `${name} ended the wait: ${b.sig() - t0}`);
    }
    await b.t.running();
  } finally { b.done(); }
});
