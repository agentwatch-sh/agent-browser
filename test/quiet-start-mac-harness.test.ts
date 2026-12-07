// The Mac quiet-start check (test/live/quiet-start-mac/): its pure parts (parts.ts) with made-up sampler lines, and on
// Linux the harness itself through its twin seams: /usr/bin/chromium on a private Xvfb (display 183, under the harness
// guard), a stand-in for `open` (it adds --keep-alive-for-test: a windowless Chromium on Linux ends at once, the Mac's
// Chrome stays) and a stand-in sampler (Python, Xlib through ctypes: the X input focus as the front, the mapped top
// windows as the on-screen list, and a window of its own as the app in front), the whole run, a SIGTERM, an uncaught
// error, the refusals, and that nothing stays. No measure of the Mac: the Mac run checks that.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { AGENT_ARGS } from "../src/agent.ts";
import { DEFAULT_CONFIG, macChromeArgs } from "../src/service/unit/unit.ts";
import { tempDir, done } from "./temp-dirs.ts";
import {
  AGENT_STATE, ECHO_HOST, EXTENSION_SW, FILE_BYTES, HOST_NAME, MAC_APP, OPEN_ENV, PS_ENV, RESULT_KEYS, SAMPLER_ENV, SAMPLER_GAP_MS, SAMPLER_JXA, SHORT_ENV, STARTS, TIMES, TWIN_ENV,
  WINDOW_SIZE, agentChromeRuns, answerFor, checkResult, chromeVersion, extensionManifest, fileBody, frontFacts, hostManifest, hostWrapper, openArgv, parseArgs, parseSampleLine,
  pingStats, pipeArgs, resultOf, samplerArgs, seamsOf, shortTimes, startArgs, userDataDirs, versionOf, xLock, xSocket, type Failed, type FrontFacts, type Sample,
} from "./live/quiet-start-mac/parts.ts";

const HARNESS = fileURLToPath(new URL("./live/quiet-start-mac/harness.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../", import.meta.url));

test("the arguments: run and an absolute --out; a bad one gives its reason", () => {
  assert.deepEqual(parseArgs(["run", "--out", "/srv/seat"]), { out: "/srv/seat" });
  for (const bad of [[], ["go", "--out", "/x"], ["run"], ["run", "--out", "rel"], ["run", "--out", "/x", "--out", "/y"], ["run", "--out", "/x", "--minutes", "3"], ["run", "--out", "/a\nb"]])
    assert.ok("error" in parseArgs(bad), JSON.stringify(bad));
});

test("the twin's seams are read on Linux only, all together; a reserved or bad one is refused before anything starts", () => {
  const ok = { [TWIN_ENV]: "183", [OPEN_ENV]: "/srv/x/open.cjs", [SAMPLER_ENV]: "/srv/x/sampler.py" };
  assert.deepEqual(seamsOf("linux", ok), { twin: 183, open: "/srv/x/open.cjs", sampler: "/srv/x/sampler.py", ps: null, times: TIMES });
  assert.deepEqual(seamsOf("linux", { ...ok, [SHORT_ENV]: "1500", [PS_ENV]: "/srv/x/ps.cjs" }), { twin: 183, open: "/srv/x/open.cjs", sampler: "/srv/x/sampler.py", ps: "/srv/x/ps.cjs", times: shortTimes(1500) });
  assert.deepEqual(shortTimes(1500), { watch: 1500, noWindow: 1500, withWindow: 1500, afterWindow: 1500, measure: 1500, screencast: 1500 });
  assert.deepEqual(TIMES, { watch: 15_000, noWindow: 20_000, withWindow: 10_000, afterWindow: 10_000, measure: 2000, screencast: 5000 });
  const none = { twin: null, open: null, sampler: null, ps: null, times: TIMES };
  assert.deepEqual(seamsOf("linux", {}), none);
  assert.deepEqual(seamsOf("darwin", { ...ok, [SHORT_ENV]: "1500", [PS_ENV]: "/srv/x/ps.cjs" }), none, "the Mac reads no seam");
  for (const d of ["0", "90", "147", "190", "191", "192"]) {
    const r = seamsOf("linux", { ...ok, [TWIN_ENV]: d });
    assert.match("error" in r ? r.error : "", /reserved display/, d);
  }
  for (const bad of [{ [OPEN_ENV]: "/x" }, { [PS_ENV]: "/x" }, { [TWIN_ENV]: "x" }, { [TWIN_ENV]: "183" }, { ...ok, [OPEN_ENV]: "rel" }, { ...ok, [SAMPLER_ENV]: undefined }, { ...ok, [SHORT_ENV]: "100" }, { ...ok, [SHORT_ENV]: "60000" }, { ...ok, [TWIN_ENV]: "" }, { ...ok, [PS_ENV]: "rel" }])
    assert.ok("error" in seamsOf("linux", bad), JSON.stringify(bad));
});

test("phase A's start is the service's Mac start (macChromeArgs) with the mock keychain, and the quiet one swaps about:blank for --no-startup-window", () => {
  const service = macChromeArgs("/tmp/p", DEFAULT_CONFIG, WINDOW_SIZE[0], WINDOW_SIZE[1]);
  const blank = startArgs("/tmp/p", false), quiet = startArgs("/tmp/p", true);
  assert.deepEqual(blank.filter((a) => a !== "--use-mock-keychain"), service);
  assert.deepEqual(quiet.slice(0, -1), blank.slice(0, -1));
  assert.equal(blank.at(-1), "about:blank");
  assert.equal(quiet.at(-1), "--no-startup-window");
  for (const f of [...AGENT_ARGS, "--silent-debugger-extension-api", "--lang=en-US", "--use-mock-keychain", "--no-first-run"]) assert.ok(quiet.includes(f), f);
  for (const a of [blank, quiet]) assert.ok(!a.some((x) => /^--(remote-debugging|enable-automation|headless|load-extension|enable-unsafe)/.test(x)), "no CDP in phase A");
  assert.deepEqual(openArgv("/tmp/p", true).slice(0, 5), ["-n", "-g", "-a", MAC_APP, "--args"]);
  assert.deepEqual(openArgv("/tmp/p", true).slice(5), quiet);
  const b = pipeArgs("/tmp/b");
  assert.deepEqual(b.slice(0, blank.length - 1), startArgs("/tmp/b", false).slice(0, -1));
  for (const f of ["--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-startup-window"]) assert.ok(b.includes(f), f);
  assert.ok(!b.some((x) => /^--remote-debugging-port|^--headless|^--enable-automation|^about:/.test(x) || !x.startsWith("--")), "no port, no page: no window");
});

test("the start's check of the agent Chrome: a main process on a profile in the agent state folder, in any case; a helper, another folder or a longer name is none", () => {
  const home = "/srv/seat", chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const row = (command: string) => ({ command });
  assert.equal(agentChromeRuns([row(`${chrome} --user-data-dir=/srv/seat/${AGENT_STATE}/profile --no-first-run`)], home), true);
  assert.equal(agentChromeRuns([row(`${chrome} --user-data-dir=/SRV/SEAT/.Local/Share/AgentWatch-Browser/profile`)], home), true, "the Mac's disk ignores case");
  assert.equal(agentChromeRuns([row(`${chrome} --no-first-run --user-data-dir=/srv/seat/${AGENT_STATE}`)], `${home}/`), true, "the folder itself, at the end of the line");
  assert.equal(agentChromeRuns([row(`${chrome} --type=renderer --user-data-dir=/srv/seat/${AGENT_STATE}/profile`)], home), false, "a helper");
  assert.equal(agentChromeRuns([row(`${chrome} --user-data-dir=/srv/seat/${AGENT_STATE}-old/profile`)], home), false, "a longer name");
  assert.equal(agentChromeRuns([row(`${chrome} --user-data-dir=/var/folders/x/T/ab-qsm-1/a1`), row(`${chrome}`)], home), false);
  assert.deepEqual(userDataDirs(`${chrome} --user-data-dir=/srv/seat/Library/Application Support/Google/Chrome --lang=en-US`), ["/srv/seat/Library/Application Support/Google/Chrome"], "a path with spaces");
});

test("the sampler reads the front app's pid, each window's owner pid and layer, and the session's console and lock flags only: no name, no input, no activation", () => {
  assert.doesNotMatch(SAMPLER_JXA, /kCGWindowName|kCGWindowOwnerName|System Events|Application\(|activate|CGEventPost|CGEventTap|AXUIElement|doShellScript|defaults/);
  assert.match(SAMPLER_JXA, /valueForKey\("kCGWindowOwnerPID"\)/);
  assert.match(SAMPLER_JXA, /valueForKey\("kCGWindowLayer"\)/);
  assert.match(SAMPLER_JXA, /CGWindowListCopyWindowInfo\(17, 0\)/);
  assert.match(SAMPLER_JXA, /CGSessionCopyCurrentDictionary\(\)/);
  assert.match(SAMPLER_JXA, /frontmostApplication/);
  const a = samplerArgs(4242, 600_000);
  assert.deepEqual([a[0], a[1], a[2], a[3], a[4], a[5]], ["-l", "JavaScript", "-e", SAMPLER_JXA, "4242", "600000"]);
  for (const bad of [0, -1, 1.5, 10_000_000]) assert.throws(() => samplerArgs(bad), /harness's pid/, String(bad));
});

type FakeWindow = { pid: number; layer: number };
/**
 * A fake of the JXA bridge that the sampler uses, as test/watchback.test.ts's: time moves only when the script spins the
 * run loop or sleeps. `front(ms)`: the front app's pid (null: none); `windows(ms)`: the window list, front to back
 * (null: the read gives nil; "throw": it throws); `strings`: macOS 27's form (NSUInteger values as decimal strings);
 * `kvc` false: valueForKey throws; `cg` false: no CoreGraphics; `session`: the session dictionary (null: no such call);
 * `ppid(ms)`: getppid; `throwAt`: frontmostApplication throws from then; `pipeGoneAt`: stdout's write throws from then.
 */
function samplerRun(argv: string[], p: { front: (ms: number) => number | null; windows?: (ms: number) => FakeWindow[] | null | "throw"; strings?: boolean; kvc?: boolean; cg?: boolean;
  session?: Record<string, unknown> | null; ppid?: (ms: number) => number; throwAt?: number; pipeGoneAt?: number }) {
  const T0 = 1_800_000_000_000;
  let clock = T0;
  const out: string[] = [], keys = new Set<string>();
  const NIL = { isNil: () => true };
  const v = (n: number) => (p.strings ? String(n) : n);
  const KEYS = ["kCGWindowOwnerPID", "kCGWindowLayer"];
  const field = (w: FakeWindow, k: string) => { keys.add(k); assert.ok(KEYS.includes(k), `a window key that the sampler may read: ${k}`); return v(k === "kCGWindowOwnerPID" ? w.pid : w.layer); };
  const list = (ws: FakeWindow[]) => ({
    isNil: () => false,
    get count() { return v(ws.length); },
    valueForKey: (k: string) => { if (p.kvc === false) throw new Error("bridge: no such selector"); return ws.map((w) => field(w, k)); },
    objectAtIndex: (i: number) => ({ objectForKey: (k: string) => ({ js: field(ws[i], k) }) }),
  });
  const $ = Object.assign((text: string) => ({ dataUsingEncoding: (enc: number) => { assert.equal(enc, 4); return { text }; } }), {
    NSUTF8StringEncoding: 4,
    NSFileHandle: { fileHandleWithStandardOutput: { writeData: (d: { text: string }) => { if (p.pipeGoneAt !== undefined && clock - T0 >= p.pipeGoneAt) throw new Error("Broken pipe"); out.push(d.text); } } },
    NSWorkspace: { sharedWorkspace: { get frontmostApplication() {
      if (p.throwAt !== undefined && clock - T0 >= p.throwAt) throw new Error("bridge: no such property");
      const pid = p.front(clock - T0);
      return pid === null ? NIL : { isNil: () => false, processIdentifier: v(pid) };
    } } },
    NSRunLoop: { currentRunLoop: { runUntilDate: (d: { seconds: number }) => { clock += Math.round(d.seconds * 1000); } } },
    NSThread: { sleepForTimeInterval: (seconds: number) => { clock += Math.round(seconds * 1000); } },
    NSDate: { dateWithTimeIntervalSinceNow: (seconds: number) => ({ seconds }) },
  });
  const objc = {
    import: (name: string) => {
      if (name === "CoreGraphics" && p.cg !== false) Object.assign($, {
        CGWindowListCopyWindowInfo: (opts: number, id: number) => {
          assert.deepEqual([opts, id], [17, 0], "on-screen only, no desktop elements");
          const ws = (p.windows ?? (() => []))(clock - T0);
          if (ws === "throw") throw new Error("CGWindowListCopyWindowInfo failed");
          return ws === null ? NIL : list(ws);
        },
        ...(p.session === null ? {} : { CGSessionCopyCurrentDictionary: () => ({ isNil: () => false, objectForKey: (k: string) => (k in (p.session ?? {}) ? { js: (p.session ?? {})[k] } : NIL) }) }),
      });
      if (name === "unistd") Object.assign($, { getppid: () => (p.ppid ?? (() => 4242))(clock - T0) });
    },
    castRefToObject: (o: unknown) => o,
    deepUnwrap: (o: unknown) => (o && typeof o === "object" && "js" in o ? (o as { js: unknown }).js : o),
    unwrap: (o: { js?: unknown }) => o?.js,
  };
  class FakeDate extends Date {
    constructor(...a: []) { super(...((a.length ? a : [clock]) as [number])); }
    static now() { return clock; }
  }
  const ctx = vm.createContext({ $, ObjC: objc, Date: FakeDate });
  vm.runInContext(SAMPLER_JXA, ctx);
  (ctx as { run: (a: string[]) => unknown }).run(argv);
  const lines = out.join("").split("\n").filter(Boolean);
  return { T0, lines, samples: lines.map(parseSampleLine), keys };
}

/** Front to back: the front app's two windows, a menu (layer 25), then the test Chrome's window; from 500 ms the test Chrome's window is first. */
const BEHIND_THEN_FRONT = (ms: number): FakeWindow[] => ms < 500
  ? [{ pid: 100, layer: 0 }, { pid: 100, layer: 0 }, { pid: 50, layer: 25 }, { pid: 700, layer: 0 }]
  : [{ pid: 700, layer: 0 }, { pid: 50, layer: 25 }, { pid: 100, layer: 0 }];

test("the sampler in a fake JXA bridge: the window rows front to back, change-only lines, a beat every 250 ms, its end at its limit", () => {
  for (const form of [{ strings: false, kvc: true, how: "kvc" }, { strings: true, kvc: true, how: "kvc" }, { strings: true, kvc: false, how: "loop" }]) {
    const r = samplerRun(["4242", "1000"], { front: (ms) => (ms < 800 ? 100 : null), windows: BEHIND_THEN_FRONT, strings: form.strings, kvc: form.kvc, session: { kCGSSessionOnConsoleKey: form.strings ? "1" : true } });
    const at = (l: string) => Number(l.split(" ")[1]) - r.T0;
    const label = JSON.stringify(form);
    assert.deepEqual(r.lines[0].replace(/^R \d+/, "R"), `R win=${form.how} ppid=yes console=yes locked=no`, label);
    const kinds = r.lines.map((l) => l[0]).join("");
    assert.match(kinds, /^RFW(B|W|F)*E$/, label);
    const ws = r.lines.filter((l) => l[0] === "W"), fs = r.lines.filter((l) => l[0] === "F"), bs = r.lines.filter((l) => l[0] === "B");
    assert.deepEqual(ws.map((l) => l.split(" ")[2]), ["100:2:0,700:1:2", "700:1:0,100:1:1"], `${label}: layer 25 skipped, the index among layer 0 only, a line only at a change`);
    assert.ok(at(ws[1]) >= 500 && at(ws[1]) < 600, `${label}: a window read every 100 ms`);
    assert.deepEqual(fs.map((l) => l.split(" ")[2]), ["100", "0"], `${label}: the front at the start, then its change to none only`);
    assert.ok(at(fs[1]) >= 800 && at(fs[1]) < 830, `${label}: the front read every 25 ms`);
    assert.deepEqual(bs.map(at), [250, 500, 750], `${label}: a beat every 250 ms`);
    assert.match(r.lines.at(-1)!, /^E \d+ limit$/, label);
    assert.ok(r.samples.every((x) => x !== null), `${label}: every line parses`);
    assert.deepEqual([...r.keys].sort(), ["kCGWindowLayer", "kCGWindowOwnerPID"], `${label}: no other key of a window`);
    const facts = frontFacts(r.samples as Sample[], r.T0 + 50, r.T0 + 700, 700);
    assert.deepEqual([facts.sampled, facts.windowsKnown, facts.behind, facts.inFront, facts.frontHadWindow, facts.windows], [true, true, 1, 1, true, 1], `${label}: behind, then in front`);
  }
});

test("the sampler's other ends and states: its parent gone, an error, a broken pipe, a window read that fails, no CoreGraphics, a locked screen, bad arguments", () => {
  const front = () => 100;
  const gone = samplerRun(["4242", "5000"], { front, ppid: (ms) => (ms < 300 ? 4242 : 1) });
  assert.match(gone.lines.at(-1)!, /^E \d+ parent-gone$/);
  assert.equal(Number(gone.lines.at(-1)!.split(" ")[1]) - gone.T0, 500, "at the next beat");
  const error = samplerRun(["4242", "5000"], { front, throwAt: 400 });
  assert.match(error.lines.at(-1)!, /^E \d+ error$/);
  const pipe = samplerRun(["4242", "5000"], { front, pipeGoneAt: 300 });
  assert.ok(!pipe.lines.some((l) => l.startsWith("B") && Number(l.split(" ")[1]) - pipe.T0 >= 300), "it ends when nobody reads its stdout");
  const fails = samplerRun(["4242", "1000"], { front, windows: (ms) => (ms >= 300 && ms < 600 ? "throw" : ms >= 600 && ms < 800 ? null : [{ pid: 100, layer: 0 }]) });
  assert.deepEqual(fails.lines.filter((l) => l[0] === "W").map((l) => l.split(" ")[2]), ["100:1:0", "?", "100:1:0"], "a failed read once, as ?; then the rows again");
  const f1 = frontFacts(fails.samples as Sample[], fails.T0 + 200, fails.T0 + 900, 700);
  assert.deepEqual([f1.windowsKnown, f1.windows, f1.behind, f1.inFront], [false, null, null, null], "a span with a failed read: no window facts");
  const noCg = samplerRun(["4242", "500"], { front, cg: false, session: null });
  assert.match(noCg.lines[0], /^R \d+ win=no ppid=yes console=unknown locked=unknown$/);
  assert.deepEqual(noCg.lines.filter((l) => l[0] === "W").map((l) => l.split(" ")[2]), ["?"]);
  const locked = samplerRun(["4242", "300"], { front, session: { kCGSSessionOnConsoleKey: false, CGSSessionScreenIsLocked: "1" } });
  assert.match(locked.lines[0], / console=no locked=yes$/);
  const noPpid = samplerRun(["4242", "300"], { front, ppid: () => 1 });
  assert.match(noPpid.lines[0], / ppid=no /, "getppid is not the harness at the start: the pipe alone ends it");
  for (const bad of [["4242"], ["0", "1000"], ["4242", "x"], ["4242", "1000", "x"]]) assert.match(samplerRun(bad, { front }).lines.join(), /^E \d+ usage$/, JSON.stringify(bad));
});

test("the sampler's lines: ready, front, windows, beats and end; another form is no sample", () => {
  assert.deepEqual(parseSampleLine("R 1800000000000 win=kvc ppid=yes console=yes locked=no"), { kind: "R", t: 1_800_000_000_000, win: "kvc", ppid: true, console: true, locked: false });
  assert.deepEqual(parseSampleLine("R 1800000000000 win=no ppid=no console=unknown locked=unknown"), { kind: "R", t: 1_800_000_000_000, win: "no", ppid: false, console: null, locked: null });
  assert.deepEqual(parseSampleLine("F 1800000000025 501"), { kind: "F", t: 1_800_000_000_025, pid: 501 });
  assert.deepEqual(parseSampleLine("F 1800000000050 0"), { kind: "F", t: 1_800_000_000_050, pid: 0 });
  assert.deepEqual(parseSampleLine("W 1800000000100 501:2:0,700:1:2"), { kind: "W", t: 1_800_000_000_100, rows: [{ pid: 501, count: 2, first: 0 }, { pid: 700, count: 1, first: 2 }] });
  assert.deepEqual(parseSampleLine("W 1800000000100 -"), { kind: "W", t: 1_800_000_000_100, rows: [] });
  assert.deepEqual(parseSampleLine("W 1800000000100 ?"), { kind: "W", t: 1_800_000_000_100, rows: null });
  assert.deepEqual(parseSampleLine("B 1800000000250"), { kind: "B", t: 1_800_000_000_250 });
  assert.deepEqual(parseSampleLine("E 1800000000100 parent-gone"), { kind: "E", t: 1_800_000_000_100, why: "parent-gone" });
  for (const bad of ["", "B 1800000000250 x", "R 1800000000000 win=kvc ppid=yes", "R 1800000000000 win=kvc ppid=yes console=maybe locked=no", "F 1800000000025", "F 1800000000025 x", "F 18 501",
    "W 1800000000100 501:2", "W 1800000000100 501:2:0,", "R 1800000000000 win=maybe ppid=yes console=yes locked=no", "X 1800000000000 1", "F 1800000000025 501 extra", "E 1800000000100 Error: /x"])
    assert.equal(parseSampleLine(bad), null, JSON.stringify(bad));
});

const T = 1_800_000_000_000;
const F = (ms: number, pid: number): Sample => ({ kind: "F", t: T + ms, pid });
const W = (ms: number, rows: [number, number, number][] | null): Sample => ({ kind: "W", t: T + ms, rows: rows === null ? null : rows.map(([pid, count, first]) => ({ pid, count, first })) });
/** A beat every 250 ms from `a` to `b` (ms). */
const beats = (a: number, b: number): Sample[] => { const out: Sample[] = []; for (let ms = a; ms <= b; ms += 250) out.push({ kind: "B", t: T + ms }); return out; };
const pick = (f: FrontFacts, ...k: (keyof FrontFacts)[]) => k.map((x) => f[x]);

test("the front facts of a span: a take, its time and stretch, the windows, and the order against the front app's window", () => {
  const s = [F(-500, 100), W(-500, [[100, 1, 0]]), ...beats(-500, 4250), F(600, 700), W(650, [[700, 1, 0], [100, 1, 1]]), F(2100, 100), W(2150, [[100, 1, 0], [700, 1, 1]]), W(3000, [[100, 1, 0]])];
  assert.deepEqual(frontFacts(s, T, T + 4000, 700), { sampled: true, beatGapMs: 250, windowsKnown: true, frontAtStart: "other", frontAtEnd: "other", changes: 2, took: true, tookAfterMs: 600,
    inFrontMs: 1500, inFrontTotalMs: 1500, takes: 1, windows: 1, windowsEnd: 0, firstWindowMs: 650, frontHadWindow: true, behind: 1, inFront: 0, noFrontWindow: 0 });
  const quiet = [F(-500, 100), W(-500, [[100, 1, 0]]), ...beats(-500, 2250), W(800, [[100, 1, 0], [700, 1, 1]])];
  assert.deepEqual(pick(frontFacts(quiet, T, T + 2000, 700), "took", "tookAfterMs", "windows", "windowsEnd", "firstWindowMs", "behind", "inFront", "frontHadWindow"), [false, null, 1, 1, 800, 1, 0, true], "a window behind the front app's, and no take");
  const over = [F(-500, 100), W(-500, [[100, 1, 0]]), ...beats(-500, 2250), W(300, [[700, 1, 0], [100, 1, 1]]), F(1000, 0), W(1100, [[700, 1, 0]])];
  assert.deepEqual(pick(frontFacts(over, T, T + 2000, 700), "took", "inFront", "behind", "frontAtEnd"), [false, 1, 0, "none"], "in front of the front app's window; then no app in front");
  assert.deepEqual(pick(frontFacts([F(-10, 100), W(-10, []), ...beats(0, 1250), W(200, [[700, 1, 0]])], T, T + 1000, 700), "frontHadWindow", "noFrontWindow", "behind", "inFront"), [false, 2, null, null],
    "the front app has no window on the screen: the order is unknown, not 0 and 0");
  assert.equal(frontFacts(s, T, T + 4000, null).took, null, "the test Chrome not found: no take can be told");
  assert.equal(frontFacts([...beats(0, 1000)], T, T + 1000, 700).frontAtStart, null, "no front sample");
  assert.equal(frontFacts([...beats(0, 1000)], T, T + 1000, 700).took, null);
  const already = frontFacts([F(-10, 700), W(-10, [[700, 1, 0]]), ...beats(0, 2250), F(400, 100), F(900, 700)], T, T + 2000, 700);
  assert.deepEqual(pick(already, "frontAtStart", "took", "tookAfterMs", "takes", "inFrontTotalMs"), ["test", null, null, 1, 1500], "already in front at the span's start: no take can be told, a later take still counts in takes");
  const twice = frontFacts([F(-10, 100), W(-10, []), ...beats(0, 1750), F(100, 700), F(300, 100), F(1000, 700)], T, T + 1500, 700);
  assert.deepEqual(pick(twice, "tookAfterMs", "inFrontMs", "inFrontTotalMs", "takes", "frontAtEnd"), [100, 200, 700, 2, "test"]);
});

test("a span counts only when the sampler's lines cover it: a beat gap over SAMPLER_GAP_MS, an early end, or no window state make it unsampled or its windows unknown", () => {
  const base = [F(-500, 100), W(-500, [[100, 1, 0]])];
  const gap = frontFacts([...base, ...beats(-500, 1000), ...beats(2500, 4250)], T, T + 4000, 700);
  assert.deepEqual(pick(gap, "sampled", "beatGapMs", "took"), [false, 1500, null], "a gap of 1.5 s inside the span");
  assert.equal(frontFacts([...base, ...beats(-500, 1000), ...beats(2000, 4250)], T, T + 4000, 700).sampled, true, `a gap of exactly ${SAMPLER_GAP_MS} ms still counts`);
  assert.deepEqual(pick(frontFacts([...base, ...beats(-500, 4000), ...beats(5500, 6000)], T, T + 4000, 700), "sampled", "beatGapMs"), [false, 1500], "the gap to the first line after the span");
  const ended = frontFacts([...base, ...beats(-500, 1500)], T, T + 4000, 700);
  assert.deepEqual(pick(ended, "sampled", "beatGapMs", "took", "frontAtStart"), [false, null, null, "other"], "the sampler ended inside the span: the last front stays, but the span does not count");
  const noRows = frontFacts([F(-500, 100), ...beats(-500, 2250)], T, T + 2000, 700);
  assert.deepEqual(pick(noRows, "sampled", "windowsKnown", "windows", "frontHadWindow", "behind"), [true, false, null, null, null], "no window state at all");
  assert.deepEqual(pick(frontFacts([...base, ...beats(500, 500)], T, T + 400, 700), "sampled", "beatGapMs"), [true, 500], "a span shorter than a beat, with a line after it");
  assert.deepEqual(pick(frontFacts([...base], T, T + 400, 700), "sampled", "beatGapMs"), [false, null], "a short span with no line after it: the sampler may have ended");
});

test("the ping stats: n, the median, p90 and max by the nearest rank, the largest gap; a bad record is null", () => {
  const raw = { rtts: [5, 1, 2, 4, 3, 10, 6, 7, 8, 9], gaps: [500, 501.24, 700], sent: 11, lost: 0, inFlight: 1, errors: 0, disconnects: 0, startId: "x" };
  assert.deepEqual(pingStats(raw), { n: 10, median: 5, p90: 9, max: 10, sent: 11, lost: 0, inFlight: 1, errors: 0, disconnects: 0, gapMax: 700 });
  assert.deepEqual(pingStats({ rtts: [], gaps: [], sent: 3, lost: 2, inFlight: 1, errors: 1, disconnects: 1 }), { n: 0, median: null, p90: null, max: null, sent: 3, lost: 2, inFlight: 1, errors: 1, disconnects: 1, gapMax: null });
  assert.deepEqual(pingStats({ ...raw, rtts: [1.04] })?.median, 1);
  for (const bad of [null, 3, {}, { ...raw, sent: -1 }, { ...raw, rtts: "x" }, { ...raw, inFlight: undefined }]) assert.equal(pingStats(bad), null, JSON.stringify(bad));
});

test("the test extension's worker: pings on one native port, counted only inside a marked span; the ping on its way is not lost; a disconnect; chrome.windows answers", async () => {
  let onMsg: ((m: { n: number }) => void) | null = null, onGone: (() => void) | null = null, connects = 0, hold = false;
  const held: { n: number }[] = [];
  const port = { onMessage: { addListener: (f: (m: { n: number }) => void) => { onMsg = f; } }, onDisconnect: { addListener: (f: () => void) => { onGone = f; } },
    postMessage: (m: { n: number }) => { if (hold) held.push(m); else setImmediate(() => onMsg?.(m)); } };
  const chrome = {
    runtime: { connectNative: (name: string) => { assert.equal(name, HOST_NAME); connects++; return port; } },
    windows: { create: async (d: { focused: boolean }) => ({ id: 7, focused: d.focused, state: "normal" }), remove: async () => undefined, getAll: async () => [{}, {}] },
  };
  const timers: NodeJS.Timeout[] = [];
  const every = (f: () => void, ms: number) => { const t = setInterval(f, ms); timers.push(t); return t; };
  const ctx: Record<string, any> = { chrome, performance, setInterval: every, clearInterval, Map, Math, Date, String };
  ctx.self = ctx;
  vm.runInContext(EXTENSION_SW, vm.createContext(ctx));
  const q = ctx.q;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    assert.equal(q.start(20), true);
    await wait(60);
    assert.equal(q.take().sent, 0, "no span marked: nothing counts");
    assert.equal(q.mark(100), true);
    await wait(200);
    const a = q.take();
    assert.equal(connects, 1, "one port");
    assert.ok(a.sent >= 3 && a.sent <= 7, `only the pings of the 100 ms span: ${JSON.stringify(a)}`);
    assert.deepEqual([a.rtts.length, a.lost, a.inFlight, a.errors, a.disconnects], [a.sent, 0, 0, 0, 0], JSON.stringify(a));
    assert.equal(a.gaps.length, a.sent - 1);
    assert.match(a.startId, /^[0-9]+-[0-9]+$/);
    q.mark(10_000);
    await wait(70);
    hold = true;
    await wait(70);
    const b = q.take();
    assert.ok(b.sent >= 4, JSON.stringify(b));
    assert.equal(b.inFlight, 1, "the last ping, still on its way");
    assert.equal(b.lost, b.sent - b.rtts.length - 1, "the earlier pings with no answer are lost");
    hold = false;
    q.mark(10_000);
    (onGone as unknown as () => void)();
    await wait(50);
    const c = q.take();
    assert.equal(c.disconnects, 1);
    assert.equal(connects, 2, "a new port at the next ping");
    assert.equal(c.startId, a.startId, "the same worker");
    const plain = async (v: Promise<unknown>) => JSON.parse(JSON.stringify(await v));
    assert.deepEqual(await plain(q.create({ url: "http://127.0.0.1:1/page", focused: false })), { ok: true, value: { id: 7, focused: false, state: "normal" } });
    assert.deepEqual(await plain(q.windows()), { ok: true, value: 2 });
    assert.deepEqual(await plain(q.remove(7)), { ok: true, value: true });
  } finally { for (const t of timers) clearInterval(t); }
  const m = JSON.parse(extensionManifest("S0VZ"));
  assert.deepEqual([m.manifest_version, m.key, m.permissions, m.background], [3, "S0VZ", ["windows", "nativeMessaging"], { service_worker: "sw.js" }]);
});

test("the echo host gives each native message back; its manifest allows only the test extension, its wrapper quotes its paths", async () => {
  const c = spawn(process.execPath, ["-e", ECHO_HOST], { stdio: ["pipe", "pipe", "ignore"] });
  const body = Buffer.from(JSON.stringify({ n: 42 }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  const got = new Promise<Buffer>((resolve) => { let b = Buffer.alloc(0); c.stdout!.on("data", (d) => { b = Buffer.concat([b, d]); if (b.length >= 4 + body.length) resolve(b); }); });
  c.stdin!.write(Buffer.concat([head, body.subarray(0, 3)]));
  c.stdin!.write(body.subarray(3));
  const echoed = await got;
  assert.equal(echoed.readUInt32LE(0), body.length);
  assert.deepEqual(JSON.parse(echoed.subarray(4).toString()), { n: 42 });
  c.stdin!.end();
  assert.equal(await new Promise((r) => c.on("exit", r)), 0, "it ends with its stdin");
  const id = "a".repeat(32);
  assert.deepEqual(JSON.parse(hostManifest("/srv/x/echo-host.sh", id)), { name: HOST_NAME, description: "agent-browser quiet start check", path: "/srv/x/echo-host.sh", type: "stdio", allowed_origins: [`chrome-extension://${id}/`] });
  assert.throws(() => hostManifest("/x", "q".repeat(32)), /32 letters/);
  assert.equal(hostWrapper("/usr/bin/node", "/srv/x y/host.js"), "#!/bin/sh\nexec '/usr/bin/node' '/srv/x y/host.js'\n");
  assert.throws(() => hostWrapper("/usr/bin/node", "/srv/x'y/host.js"), /quote/);
});

test("the page server answers its own page and the download for its own host only", () => {
  const page = answerFor("/page?w=b", "127.0.0.1:4000", 4000, "<p>x</p>");
  assert.deepEqual([page.status, page.body, page.headers["content-type"]], [200, "<p>x</p>", "text/html; charset=utf-8"]);
  const file = answerFor("/file", "127.0.0.1:4000", 4000, "");
  assert.equal(file.status, 200);
  assert.match(file.headers["content-disposition"], /^attachment; filename="quiet-start-test\.bin"$/);
  assert.equal((file.body as Buffer).length, FILE_BYTES);
  assert.deepEqual(file.body, fileBody(), "the same bytes each run");
  assert.equal(answerFor("/page", "localhost:4000", 4000, "x").status, 421);
  assert.equal(answerFor("/page", undefined, 4000, "x").status, 421);
  assert.equal(answerFor("/x", "127.0.0.1:4000", 4000, "x").status, 404);
});

const FAILED: Failed = { sampler: false, phaseA: false, phaseB: false, cleanup: false, crash: false, stopped: false, timeLimit: false };

test("the result: its keys in order, and a check that lets through numbers, flags, test, other and none, the versions and the commit only", () => {
  const r = resultOf({ ok: true, failed: FAILED, twin: false, mac: true, versions: { macos: "27.0", chrome: "158.0.8127.37", node: "26.13.0" }, commit: "a".repeat(40), dirty: false, ms: 1,
    sampler: { ready: true, frontAtStart: "other" }, phaseA: { starts: [{ noStartupWindow: true, took: false, frontAtEnd: "none", windows: 0 }] }, phaseB: { front: { create: { frontAtStart: "test" } } }, cleanup: { profileProcs: 0 } });
  assert.deepEqual(Object.keys(r), [...RESULT_KEYS]);
  assert.equal(checkResult(r, ["alice", homedir()]), null);
  for (const [at, bad] of [["phaseA", { x: "behind" }], ["phaseB", { x: "/srv/x" }], ["sampler", { x: "Safari" }], ["phaseB", { "a-b": 1 }], ["phaseB", { x: Number.NaN }], ["cleanup", { x: "127.0.0.1" }]] as const)
    assert.notEqual(checkResult({ ...r, [at]: bad }), null, JSON.stringify(bad));
  for (const [k, v] of [["commit", "main"], ["commit", "unknown"], ["harness", "x"], ["versions", { macos: "27.0 (a)", chrome: null, node: null }], ["versions", { chrome: null }]] as const)
    assert.notEqual(checkResult({ ...r, [k]: v }), null, `${k} ${JSON.stringify(v)}`);
  assert.notEqual(checkResult({ ...r, phaseB: { n: 4242 }, versions: { macos: "4242", chrome: null, node: null } }, ["4242"]), null, "a name of the box");
  assert.notEqual(checkResult({ ...r, versions: { macos: "27.0", chrome: "158.0.8127.37", node: "8127" } }, ["8127"]), null, "a whole token of a version");
  const clean = { ...r, phaseB: { page: { attached: true }, front: { create: { frontAtStart: "test", frontAtEnd: "other", frontHadWindow: null } } } };
  assert.equal(checkResult(clean, ["test", "other", "none", "page", "front", "harness", "quiet", "start", "mac", "ok", "aaa"]), null,
    "a login name that is a key, a fixed word, a part of the harness's name or a part of the commit rejects no clean result");
  assert.equal(checkResult({ ...r, versions: { macos: "27.0", chrome: "158.0.8127.37", node: "26.13.0" } }, ["8127.3", "158.0.8"]), null, "only whole tokens or whole values");
  assert.equal(checkResult({ ...r, commit: null, versions: { macos: null, chrome: null, node: null } }), null);
  assert.deepEqual([chromeVersion("Chrome/158.0.8127.37"), chromeVersion("HeadlessChrome/1.2.3.4"), chromeVersion("Chrome/158"), chromeVersion(null)], ["158.0.8127.37", "1.2.3.4", null, null]);
  assert.deepEqual([versionOf("27.0\n"), versionOf("26.13.0"), versionOf("27.0 beta"), versionOf(null)], ["27.0", "26.13.0", null, null]);
});

// ---------------------------------------------------------------------------- the harness on Linux, through its twin seams

const DISPLAY = "183";
const TWIN_OK = process.platform === "linux" && existsSync("/usr/bin/chromium") && existsSync("/usr/bin/Xvfb") && existsSync("/usr/bin/python3");

/** The stand-in for /usr/bin/open: `-n -g -a <app> --args <flags>` starts Chromium with the flags, and returns. */
const OPEN_STANDIN = `"use strict";
const { spawn } = require("node:child_process");
const a = process.argv.slice(2);
if (a[0] !== "-n" || a[1] !== "-g" || a[2] !== "-a" || !/\\.app$/.test(a[3] || "") || a[4] !== "--args") process.exit(64);
const c = spawn("/usr/bin/chromium", ["--keep-alive-for-test", ...a.slice(5)], { detached: true, stdio: "ignore" });
c.on("error", () => process.exit(1));
c.on("spawn", () => { c.unref(); process.exit(0); });
`;

/** The stand-in sampler: the sampler's lines from the twin's X server (argv: the harness's pid and the time limit in ms). */
const SAMPLER_STANDIN = String.raw`import ctypes, os, sys, time
from ctypes import CFUNCTYPE, POINTER, Structure, byref, c_char_p, c_int, c_long, c_ubyte, c_uint, c_ulong, c_void_p


class Attrs(Structure):
    _fields_ = [("x", c_int), ("y", c_int), ("width", c_int), ("height", c_int), ("border_width", c_int), ("depth", c_int),
                ("visual", c_void_p), ("root", c_ulong), ("c_class", c_int), ("bit_gravity", c_int), ("win_gravity", c_int),
                ("backing_store", c_int), ("backing_planes", c_ulong), ("backing_pixel", c_ulong), ("save_under", c_int),
                ("colormap", c_ulong), ("map_installed", c_int), ("map_state", c_int), ("all_event_masks", c_long),
                ("your_event_mask", c_long), ("do_not_propagate_mask", c_long), ("override_redirect", c_int), ("screen", c_void_p)]


def ms():
    return int(time.time() * 1000)


def out(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def main():
    if len(sys.argv) != 3:
        out("E %d usage" % ms())
        return
    parent, until = int(sys.argv[1]), ms() + int(sys.argv[2])
    x = ctypes.CDLL("libX11.so.6")
    x.XOpenDisplay.restype = c_void_p
    x.XOpenDisplay.argtypes = [c_char_p]
    x.XDefaultRootWindow.restype = c_ulong
    x.XDefaultRootWindow.argtypes = [c_void_p]
    x.XInternAtom.restype = c_ulong
    x.XInternAtom.argtypes = [c_void_p, c_char_p, c_int]
    x.XQueryTree.argtypes = [c_void_p, c_ulong, POINTER(c_ulong), POINTER(c_ulong), POINTER(POINTER(c_ulong)), POINTER(c_uint)]
    x.XGetWindowAttributes.argtypes = [c_void_p, c_ulong, POINTER(Attrs)]
    x.XGetWindowProperty.argtypes = [c_void_p, c_ulong, c_ulong, c_long, c_long, c_int, c_ulong, POINTER(c_ulong), POINTER(c_int), POINTER(c_ulong), POINTER(c_ulong), POINTER(POINTER(c_ubyte))]
    x.XGetInputFocus.argtypes = [c_void_p, POINTER(c_ulong), POINTER(c_int)]
    x.XCreateSimpleWindow.restype = c_ulong
    x.XCreateSimpleWindow.argtypes = [c_void_p, c_ulong, c_int, c_int, c_uint, c_uint, c_uint, c_ulong, c_ulong]
    x.XChangeProperty.argtypes = [c_void_p, c_ulong, c_ulong, c_ulong, c_int, c_int, c_void_p, c_int]
    x.XMapRaised.argtypes = [c_void_p, c_ulong]
    x.XSetInputFocus.argtypes = [c_void_p, c_ulong, c_int, c_ulong]
    x.XSync.argtypes = [c_void_p, c_int]
    x.XFree.argtypes = [c_void_p]
    x.XCloseDisplay.argtypes = [c_void_p]
    d = x.XOpenDisplay(None)
    if not d:
        out("E %d no-display" % ms())
        return
    handler = CFUNCTYPE(c_int, c_void_p, c_void_p)(lambda a, b: 0)
    x.XSetErrorHandler(handler)
    root = x.XDefaultRootWindow(d)
    pid_atom = x.XInternAtom(d, b"_NET_WM_PID", 0)
    own = x.XCreateSimpleWindow(d, root, 0, 0, 1280, 900, 0, 0, 0)
    me = (c_long * 1)(os.getpid())
    x.XChangeProperty(d, own, pid_atom, 6, 32, 0, me, 1)
    x.XMapRaised(d, own)
    x.XSync(d, 0)
    time.sleep(0.1)
    x.XSetInputFocus(d, own, 2, 0)
    x.XSync(d, 0)

    def pid_of(w):
        t, f, n, a, p = c_ulong(), c_int(), c_ulong(), c_ulong(), POINTER(c_ubyte)()
        if x.XGetWindowProperty(d, w, pid_atom, 0, 1, 0, 6, byref(t), byref(f), byref(n), byref(a), byref(p)) != 0:
            return 0
        v = ctypes.cast(p, POINTER(c_long))[0] if p and n.value == 1 and f.value == 32 else 0
        if p:
            x.XFree(p)
        return v if v > 0 else 0

    def children(w):
        r, par, kids, n = c_ulong(), c_ulong(), POINTER(c_ulong)(), c_uint()
        if not x.XQueryTree(d, w, byref(r), byref(par), byref(kids), byref(n)):
            return None, []
        got = [kids[i] for i in range(n.value)]
        if kids:
            x.XFree(kids)
        return par.value, got

    def front():
        w, rt = c_ulong(), c_int()
        x.XGetInputFocus(d, byref(w), byref(rt))
        cur = w.value
        for _ in range(20):
            if cur in (0, 1, root):
                return 0
            p = pid_of(cur)
            if p:
                return p
            par, _k = children(cur)
            if par is None:
                return 0
            cur = par
        return 0

    def windows():
        _p, kids = children(root)
        rows, at, index = [], {}, 0
        for w in reversed(kids):
            a = Attrs()
            if not x.XGetWindowAttributes(d, w, byref(a)) or a.map_state != 2 or a.c_class != 1:
                continue
            p = pid_of(w)
            if p:
                if p not in at:
                    at[p] = len(rows)
                    rows.append([p, 0, index])
                rows[at[p]][1] += 1
            index += 1
        return ",".join("%d:%d:%d" % tuple(r) for r in rows) or "-"

    f, w = front(), windows()
    out("R %d win=x11 ppid=yes console=yes locked=no" % ms())
    out("F %d %d" % (ms(), f))
    out("W %d %s" % (ms(), w))
    polls = 0
    try:
        while True:
            time.sleep(0.025)
            polls += 1
            now = ms()
            if now >= until:
                out("E %d limit" % now)
                break
            if polls % 10 == 0:
                out("B %d" % now)
                if os.getppid() != parent:
                    out("E %d parent-gone" % now)
                    break
            g = front()
            if g == 0:
                # macOS gives the front to another app when one quits; an X server with no window manager does not.
                x.XSetInputFocus(d, own, 2, 0)
                x.XSync(d, 0)
                g = front()
            if g != f:
                f = g
                out("F %d %d" % (now, g))
            if polls % 4 == 0:
                v = windows()
                if v != w:
                    w = v
                    out("W %d %s" % (now, v))
    except OSError:
        pass
    x.XCloseDisplay(d)


main()
`;

function harness(env: NodeJS.ProcessEnv, args: string[], signalAfter?: { line: RegExp; ms: number; signal: NodeJS.Signals }, onStderr?: (text: string) => void) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const c = spawn(process.execPath, [HARNESS, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", sent = false;
    const kill = setTimeout(() => c.kill("SIGKILL"), 240_000);
    c.stdout!.on("data", (d) => { stdout += d; });
    c.stderr!.on("data", (d) => {
      stderr += d;
      if (signalAfter && !sent && signalAfter.line.test(stderr)) { sent = true; setTimeout(() => c.kill(signalAfter.signal), signalAfter.ms); }
      onStderr?.(stderr);
    });
    c.on("close", (code) => { clearTimeout(kill); resolve({ code, stdout, stderr }); });
  });
}

const psLeft = (tmp: string) => execFileSync("ps", ["-A", "-o", "args="], { encoding: "utf8", maxBuffer: 8 << 20 }).split("\n").filter((l) => l.includes(tmp) || /--user-data-dir=\S*ab-qsm-|^Xvfb :183 /.test(l));
/** The processes of a run, after a short wait for the exit of a helper that Chromium's own end still holds. */
async function leftovers(tmp: string): Promise<string[]> {
  for (let i = 0; i < 20 && psLeft(tmp).length > 0; i++) await new Promise((r) => setTimeout(r, 250));
  return psLeft(tmp);
}

function setup() {
  const tmp = tempDir("ab-qst-"), out = tempDir("ab-qso-"), open = join(tmp, "open.cjs"), sampler = join(tmp, "sampler.py");
  writeFileSync(open, OPEN_STANDIN);
  writeFileSync(sampler, SAMPLER_STANDIN);
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, [TWIN_ENV]: DISPLAY, [OPEN_ENV]: open, [SAMPLER_ENV]: sampler, [SHORT_ENV]: "1500" };
  const own = (f: string) => f === "open.cjs" || f === "sampler.py";
  return { tmp, out, env, own, finish() { for (const d of [tmp, out]) { rmSync(d, { recursive: true, force: true }); done(d); } } };
}

test("the harness on the Linux twin: both phases run, the facts come from the stand-ins, and nothing stays", { skip: !TWIN_OK, timeout: 240_000 }, async () => {
  const s = setup();
  try {
    const r = await harness(s.env, ["run", "--out", s.out]);
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(j), [...RESULT_KEYS]);
    assert.deepEqual([j.ok, j.failed, j.twin, j.mac], [true, FAILED, true, false], r.stdout);
    assert.match(j.versions.chrome, /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/);
    assert.equal(j.versions.macos, null);
    assert.equal(j.versions.node, process.versions.node);
    assert.match(j.commit, /^[0-9a-f]{40}$/);
    const sm = j.sampler;
    assert.deepEqual([sm.ready, sm.windowList, sm.parentCheck, sm.onConsole, sm.locked, sm.endedEarly, sm.frontAtStart, sm.frontWindowsAtStart, sm.spansUnsampled, sm.spansWindowsUnknown],
      [true, true, true, true, false, false, "other", 1, 0, 0], JSON.stringify(sm));
    assert.ok(sm.beats > 20 && sm.fronts > 5 && sm.windowSamples > 5, JSON.stringify(sm));
    const starts = j.phaseA.starts as Record<string, any>[];
    assert.equal(starts.length, STARTS);
    assert.deepEqual(starts.map((x) => x.noStartupWindow), [true, false, true, false, true, false], "alternating, the quiet start first");
    for (const x of starts) {
      assert.deepEqual([x.opened, x.found, x.mains, x.quitTerm, x.quitKilled, x.left, x.frontAtStart, x.frontAfterQuit], [true, true, 1, true, false, 0, "other", "other"], JSON.stringify(x));
      // The twin: Chromium on X with no window manager takes the input focus at its first window, and a quiet start has none.
      if (x.noStartupWindow) assert.deepEqual([x.took, x.windows, x.firstWindowMs, x.takes, x.quit.took], [false, 0, null, 0, false], JSON.stringify(x));
      else { assert.deepEqual([x.took, x.windows, x.takes, x.quit.frontAtStart, x.quit.took], [true, 1, 1, "test", null], JSON.stringify(x)); assert.ok(x.tookAfterMs > 0 && x.inFrontMs > 0 && x.firstWindowMs > 0, JSON.stringify(x)); }
      for (const f of [x, x.quit]) assert.deepEqual([f.sampled, f.windowsKnown], [true, true], JSON.stringify(f));
      assert.ok(x.quit.beatGapMs <= 500 && x.beatGapMs <= 500, JSON.stringify(x));
    }
    assert.deepEqual(j.phaseA.summary, { quiet: { starts: 3, found: 3, took: 0, noTake: 3, notMeasured: 0, tookAtQuit: 0, withWindow: 0, tookAfterMsMin: null, tookAfterMsMax: null },
      blank: { ...j.phaseA.summary.blank, starts: 3, found: 3, took: 3, noTake: 0, notMeasured: 0, tookAtQuit: 0, withWindow: 3 } });
    const b = j.phaseB;
    assert.deepEqual([b.started, b.devModePrefs, b.devModePage, b.loaded, b.idMatch, b.worker, b.windowsAtLoad], [true, true, null, true, true, true, 0], JSON.stringify(b));
    for (const k of ["noWindow", "withWindow", "afterWindow"]) {
      const x = b[k];
      assert.deepEqual([x.chromeAlive, x.workerAlive, x.workerSame, x.windows], [true, true, true, k === "withWindow" ? 1 : 0], `${k} ${JSON.stringify(x)}`);
      assert.ok(x.ms >= 1500 && x.pings.n >= 2 && x.pings.sent <= 5 && x.pings.lost === 0 && x.pings.inFlight <= 1 && x.pings.errors === 0 && x.pings.disconnects === 0 && x.pings.median > 0, `${k} ${JSON.stringify(x)}`);
    }
    assert.deepEqual(b.create, { ok: true, focused: false, normal: true, testInFront: false });
    const p = b.page;
    assert.deepEqual([p.attached, p.visible, p.shotOk, p.inputEqual, p.cookieSet, p.cookieSeen, p.downloadBegan, p.downloadDone, p.downloadSizeOk], [true, true, true, true, true, true, true, true, true], JSON.stringify(p));
    assert.ok(p.raf > 10 && p.ticks > 50 && p.shotBytes > 1000 && p.frames > 3, JSON.stringify(p));
    assert.deepEqual(b.removed, { ok: true, windows: 0 });
    assert.deepEqual(b.closed, { browserClose: true, term: false, killed: false });
    for (const [k, f] of Object.entries(b.front) as [string, Record<string, unknown>][]) assert.deepEqual([f.sampled, f.windowsKnown], [true, true], `${k} ${JSON.stringify(f)}`);
    assert.deepEqual([b.front.start.took, b.front.start.windows, b.front.noWindow.took, b.front.noWindow.windows, b.front.noWindow.frontAtStart], [false, 0, false, 0, "other"]);
    assert.deepEqual([b.front.create.took, b.front.create.windows, b.front.create.frontHadWindow], [false, 1, true]);
    assert.ok(b.front.create.firstWindowMs !== null && b.front.create.behind + b.front.create.inFront >= 1, JSON.stringify(b.front.create));
    // The twin: Chromium on X with no window manager takes the input focus at the CDP click on its page.
    assert.deepEqual([b.front.all.frontAtStart, b.front.all.took, b.front.all.windowsEnd], ["other", true, 0], JSON.stringify(b.front.all));
    assert.ok(b.front.all.beatGapMs <= 500, JSON.stringify(b.front.all));
    assert.deepEqual([b.front.afterWindow.windows, b.front.afterWindow.windowsEnd], [0, 0]);
    assert.deepEqual(j.cleanup, { chromeLeft: false, groupLeft: false, samplerLeft: false, xvfbLeft: false, folderRemoved: true, profileProcs: 0, killedAtEnd: 0 });
    assert.equal(checkResult(j, [homedir(), s.tmp, s.out]), null);
    const files = readdirSync(s.out);
    assert.equal(files.length, 1, "the result file is under --out");
    assert.equal(statSync(join(s.out, files[0])).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(join(s.out, files[0]), "utf8")), j);
    assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f)), [], "the harness's folder is gone");
    assert.deepEqual(await leftovers(s.tmp), [], "no process of the run");
    assert.ok(!existsSync(xSocket(Number(DISPLAY))) && !existsSync(xLock(Number(DISPLAY))));
  } finally { s.finish(); }
});

for (const signal of ["SIGTERM", "SIGHUP"] as const) test(`the harness on the Linux twin ends at ${signal} in phase A with its result, and nothing stays`, { skip: !TWIN_OK, timeout: 240_000 }, async () => {
  const s = setup();
  try {
    const r = await harness({ ...s.env, [SHORT_ENV]: "8000" }, ["run", "--out", s.out], { line: /phase A, start 2 of 6/, ms: 2000, signal });
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual([j.ok, j.failed.stopped, j.failed.crash, j.failed.cleanup, j.phaseB], [false, true, false, false, null], r.stdout);
    assert.equal(j.phaseA.starts.length, 2);
    assert.deepEqual(j.phaseA.starts.map((x: { left: number }) => x.left), [0, 0]);
    assert.ok(j.ms < 40_000, String(j.ms));
    assert.deepEqual(j.cleanup, { chromeLeft: false, groupLeft: false, samplerLeft: false, xvfbLeft: false, folderRemoved: true, profileProcs: 0, killedAtEnd: 0 });
    assert.deepEqual(JSON.parse(readFileSync(join(s.out, readdirSync(s.out)[0]), "utf8")), j, "the --out file holds the result");
    assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f)), []);
    assert.deepEqual(await leftovers(s.tmp), []);
  } finally { s.finish(); }
});

/** A stand-in for ps (run with Node, with ps's arguments): its own process and `extra` as rows; "fail" exits 1 with no row. */
const PS_STANDIN = (extra: string) => `"use strict";
if (${JSON.stringify(extra)} === "fail") process.exit(1);
process.stdout.write("    1     0 /sbin/init\\n" + process.pid + " " + process.ppid + " node ps.cjs\\n" + ${JSON.stringify(extra)});
`;

/** A stand-in sampler that ends early: no X, its own pid in front with no window, a beat every 250 ms, then "E error" after 3 s. */
const EARLY_END = String.raw`import os, sys, time
def out(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()
t0 = int(time.time() * 1000)
out("R %d win=x11 ppid=yes console=yes locked=no" % t0)
out("F %d %d" % (t0, os.getpid()))
out("W %d -" % t0)
while int(time.time() * 1000) - t0 < 3000:
    time.sleep(0.25)
    out("B %d" % int(time.time() * 1000))
out("E %d error" % int(time.time() * 1000))
`;

test("a sampler that ends early fails the run: failed.sampler, endedEarly, and the spans after its end do not count; a clean stand-in ps lets the run start", { skip: !TWIN_OK, timeout: 240_000 }, async () => {
  const s = setup(), early = join(s.tmp, "early.py"), ps = join(s.tmp, "ps.cjs");
  writeFileSync(early, EARLY_END);
  writeFileSync(ps, PS_STANDIN(""));
  try {
    const r = await harness({ ...s.env, [SAMPLER_ENV]: early, [PS_ENV]: ps }, ["run", "--out", s.out]);
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual([j.ok, j.failed.sampler, j.failed.cleanup, j.sampler.endedEarly, j.sampler.ready], [false, true, false, true, true], JSON.stringify(j.sampler));
    assert.ok(j.sampler.spansUnsampled > 0, JSON.stringify(j.sampler));
    const last = j.phaseB.front.afterWindow;
    assert.deepEqual([last.sampled, last.took], [false, null], "a span after the end: not sampled, no take told");
    assert.equal(last.beatGapMs, null, JSON.stringify(last));
    assert.deepEqual(await leftovers(s.tmp), []);
  } finally { s.finish(); }
});

test("the harness refuses when an agent Chrome runs on a profile in the agent state folder, or when ps does not read (exit 2, a fixed word), before it makes or starts anything", { skip: process.platform !== "linux" }, async () => {
  const s = setup(), ps = join(s.tmp, "ps.cjs");
  try {
    const cases: [string, RegExp][] = [
      [` 4321     1 /usr/lib/chromium/chromium --user-data-dir=${homedir()}/.local/share/AgentWatch-Browser/profile --no-first-run\n`, /^quiet-start-mac: agent-chrome-running: /m],
      ["fail", /^quiet-start-mac: ps-unreadable: /m],
    ];
    for (const [extra, word] of cases) {
      writeFileSync(ps, PS_STANDIN(extra));
      const r = await harness({ ...s.env, [PS_ENV]: ps }, ["run", "--out", s.out]);
      assert.equal(r.code, 2, r.stderr);
      assert.match(r.stderr, word);
      assert.equal(r.stdout, "");
      assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f) && f !== "ps.cjs"), [], "nothing made");
      assert.deepEqual(readdirSync(s.out), []);
    }
  } finally { s.finish(); }
});

/** NODE_OPTIONS loads it into each node process of the run; it throws in the harness once phase A's first Chromium runs. */
const THROWER = `import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
if (process.argv[1]?.endsWith("/quiet-start-mac/harness.ts")) {
  const tmp = process.env.TMPDIR;
  const running = () => { try { return execFileSync("ps", ["-A", "-o", "args="], { encoding: "utf8" }).split("\\n").some((l) => l.includes(tmp) && l.includes("/a1 ") && !l.includes("--type=")); } catch { return false; } };
  const timer = setInterval(() => { if (running()) { clearInterval(timer); throw new TypeError("made up"); } }, 100);
  timer.unref();
}
`;

test("an uncaught error writes the result JSON with failed.crash to the --out file, exits 1, and nothing stays", { skip: !TWIN_OK, timeout: 240_000 }, async () => {
  const s = setup();
  try {
    const thrower = join(s.tmp, "thrower.mjs");
    writeFileSync(thrower, THROWER);
    const r = await harness({ ...s.env, [SHORT_ENV]: "8000", NODE_OPTIONS: `--import ${thrower}` }, ["run", "--out", s.out]);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /an uncaught TypeError stopped the check/);
    const files = readdirSync(s.out);
    assert.equal(files.length, 1);
    const j = JSON.parse(readFileSync(join(s.out, files[0]), "utf8"));
    assert.deepEqual([j.ok, j.failed.crash], [false, true]);
    assert.equal(checkResult(j, [homedir(), s.tmp]), null);
    assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f) && f !== "thrower.mjs"), []);
    assert.ok(!existsSync(xSocket(Number(DISPLAY))) && !existsSync(xLock(Number(DISPLAY))), "the killed Xvfb left no socket or lock file");
    assert.deepEqual(await leftovers(s.tmp), [], "the phase A Chromium too: it holds the run's folder");
  } finally { s.finish(); }
});

test("the harness refuses before it makes or starts anything: a reserved twin display, an argument, a missing seam, and a Linux run with no seam (exit 2)", { skip: process.platform !== "linux" }, async () => {
  const s = setup();
  try {
    for (const d of ["90", "0", "190"]) {
      const r = await harness({ ...s.env, [TWIN_ENV]: d }, ["run", "--out", s.out]);
      assert.equal(r.code, 2, d);
      assert.match(r.stderr, /reserved display/);
      assert.equal(r.stdout, "");
    }
    assert.equal((await harness(s.env, ["run", "--minutes", "3", "--out", s.out])).code, 2);
    const noOpen = { ...s.env };
    delete noOpen[OPEN_ENV];
    assert.equal((await harness(noOpen, ["run", "--out", s.out])).code, 2, "the twin needs the stand-in for open");
    const clean: NodeJS.ProcessEnv = { ...process.env, TMPDIR: s.tmp };
    for (const k of [TWIN_ENV, OPEN_ENV, SAMPLER_ENV, SHORT_ENV]) delete clean[k];
    const none = await harness(clean, ["run", "--out", s.out]);
    assert.equal(none.code, 2);
    assert.match(none.stderr, /runs on the Mac/);
    assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f)), [], "nothing made");
    assert.deepEqual(readdirSync(s.out), []);
  } finally { s.finish(); }
});

const MADE_UP_LOCK = "    999999\n";
test("the harness refuses a twin display whose lock file exists, before it makes anything (exit 2), and leaves that file", { skip: process.platform !== "linux" }, async (t) => {
  const s = setup(), lock = xLock(Number(DISPLAY));
  let made = false;
  try {
    try { writeFileSync(lock, MADE_UP_LOCK, { flag: "wx", mode: 0o600 }); made = true; } catch { t.skip(`${lock} exists: display :${DISPLAY} is in use`); return; }
    const r = await harness(s.env, ["run", "--out", s.out]);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /display :183 is in use/);
    assert.equal(r.stdout, "");
    assert.ok(existsSync(lock), "the lock file stays");
    assert.deepEqual(readdirSync(s.tmp).filter((f) => !s.own(f)), [], "nothing made");
    assert.deepEqual(readdirSync(s.out), []);
  } finally {
    if (made) { let text: string | null = null; try { text = readFileSync(lock, "utf8"); } catch {} if (text === MADE_UP_LOCK) rmSync(lock, { force: true }); }
    s.finish();
  }
});
