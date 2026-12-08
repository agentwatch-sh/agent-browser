// The Mac's give-back watcher script (src/watchback.ts; board task ab-v16.27, the operator's answer ab-or9), which the
// service runs once for every agent Chrome of the Mac (src/service/unit/mac-chrome.ts, GiveBackSet): the set of agent
// Chromes comes from a file (the fake's `agents`), and the watcher gives the front back to the operator's app each time
// one of them takes it, and it never fights the operator (a click, the Command key, a hold file, a start in front). No
// real osascript and no real AppKit run here: the script runs in a vm context with a fake AppKit bridge (a scripted
// front app, input and clock), as in test/giveback.test.ts. Nothing activates a
// real app. Board ab-v16.9.3 removed the watcher's own node process (`give-back-watch`), which only the agent Chrome that
// agent-browser started itself used, and its tests.

import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize } from "node:path";
import vm from "node:vm";
import { AGENTS_FILE, parseWatchLines, parseWatchReady, WATCH_BACK_SCRIPT, watchBackArgs } from "../src/watchback.ts";

const BETA = "/Applications/Google Chrome Beta.app";
const STABLE = "/Applications/Google Chrome.app";

test("the argv: the script is a constant, and the bundle, the node process's pid and the state folder follow it; the set of agent Chromes is a file there", () => {
  const a = watchBackArgs(BETA, 4242, "/srv/x/state"), b = watchBackArgs("/srv/x/Odd \"name\" ${x}.app", 9_999_999, "/a b/c");
  assert.deepEqual(a, ["-l", "JavaScript", "-e", WATCH_BACK_SCRIPT, BETA, "4242", "/srv/x/state"]);
  assert.deepEqual(b.slice(4), ["/srv/x/Odd \"name\" ${x}.app", "9999999", "/a b/c"]);
  assert.equal(b[3], a[3], "the same script for every argument");
  assert.equal(WATCH_BACK_SCRIPT.includes(BETA), false);
  assert.equal(WATCH_BACK_SCRIPT.includes("${"), false, "no template text in the script");
  assert.equal(AGENTS_FILE, "give-back-agents.json");
  assert.ok(WATCH_BACK_SCRIPT.includes(`"/${AGENTS_FILE}"`), "the script reads that file in the state folder");
  for (const bundle of ["Google Chrome Beta.app", `${BETA}/`, "/a\n.app", ""]) assert.throws(() => watchBackArgs(bundle, 4242, "/s"), /app bundle/, JSON.stringify(bundle));
  for (const pid of [0, -1, 1.5, 10_000_000, Number.NaN]) assert.throws(() => watchBackArgs(BETA, pid, "/s"), /node process's pid/, String(pid));
  for (const dir of ["state", "/a\nb", ""]) assert.throws(() => watchBackArgs(BETA, 4242, dir), /absolute state folder/, JSON.stringify(dir));
});

test("the watcher's script asks macOS to activate one app only, with the start guard's call, and uses no Apple Event, no System Events, no shell and no input", () => {
  assert.deepEqual(WATCH_BACK_SCRIPT.match(/\.activate\w*\(/g), [".activateWithOptions("]);
  assert.match(WATCH_BACK_SCRIPT, /before\.activateWithOptions\(0\)/);
  for (const banned of ["Application(", "System Events", "doShellScript", "currentApplication", "NSAppleScript", "NSTask", "openURL", "launchApplication", "terminate(", "forceTerminate",
    "CGEventPost", "CGEventCreate", "kCGWindowName", "CGWindowListCreateImage", "CreateImage", "ScreenCaptureKit", "CGWarpMouseCursorPosition", "CGEventTap", "addGlobalMonitor", "hide(", "writeToFile", "removeItem"])
    assert.equal(WATCH_BACK_SCRIPT.includes(banned), false, banned);
  assert.match(WATCH_BACK_SCRIPT, /^ObjC\.import\("AppKit"\);$/m);
  assert.match(WATCH_BACK_SCRIPT, /const POLL_S = 0\.025, RETRY_MS = 250, MAX_ASKS = 3, BEAT_POLLS = 10, LOOKUP_POLLS = 40, OWN_MS = 1000, RELEASE_MS = 300, MEASURE_MS = 5000, COMMAND = 1048576;/);
  assert.equal(1 << 20, 1048576, "NSEventModifierFlagCommand");
  assert.match(WATCH_BACK_SCRIPT, /\$\.getppid\(\) === parentPid\) ppid = /, "getppid only when its first value is the node process (review-66b F)");
});

// ---------- the script, in a vm context with a fake AppKit bridge ----------

/**
 * policy: NSRunningApplication.activationPolicy (default 0, regular); a string is given as it is. throws: this read of
 * the app throws (lookUp: runningApplicationWithProcessIdentifier for its pid). unlisted: the list of
 * runningApplicationsWithBundleIdentifier leaves it out, as AppKit's list can lag the window list at a Dock restart.
 */
type FakeApp = { pid: number; bundleId: string | null; path: string | null; terminated?: boolean; lost?: boolean; unlisted?: boolean; policy?: number | string; throws?: "lookUp" | "bundleIdentifier" | "activationPolicy" | "bundleURL" };
type Ev = { at: number; front?: number | null; terminate?: number; lose?: number; mouse?: boolean; command?: boolean; shift?: boolean; tap?: boolean; start?: number; cursor?: { x: number; y: number } };
/** A window of CoreGraphics' list, front to back: its owner pid, layer and bounds (top left origin) only. */
type FakeWin = { pid: number; layer?: number; bounds: { X: number; Y: number; Width: number; Height: number } };
const FULL = { X: 0, Y: 0, Width: 4000, Height: 4000 };

/**
 * A fake of the JXA bridge that the script uses, as test/giveback.test.ts's: time moves only when the script spins the
 * run loop. `events` change the front app, quit an app (terminate: its object says so; lose: only a look-up again
 * finds it gone, as the second Google Chrome instance of 2026-11-06), press or release a mouse button or the Command
 * key (NSEvent's state), or tap (a press and a release between two polls: only CoreGraphics' HID time shows it), at a
 * time (ms after the start). An activation request makes its app the front `grantMs` later (null: macOS refuses it).
 * `holds`: the hold files' contents by name (the time is the fake clock's, ms after the start). `windows`: the window
 * list (default: one agent window over the whole screen; null: the bridge has no window list; throws: the read throws),
 * `cursor`: NSEvent.mouseLocation (Cocoa coordinates, origin at the bottom left; `location`: its value as it is),
 * `screenH`: NSScreen's height of the primary display, `cgHeight`: CGDisplayBounds' height of the main display (default
 * `screenH`; null: no such call; -1: it throws).
 */
function watchRun(argv: string[], p: {
  apps: FakeApp[]; front: number | null; events?: Ev[]; grantMs?: number | null; throwAt?: number; endAt?: number;
  ppid?: { at: number; pid: number }[] | "none"; pipeGoneAt?: number;
  input?: { ns?: boolean | "strings"; cg?: boolean }; holds?: Record<string, { until: number }>;
  windows?: FakeWin[] | null; throws?: boolean; cursor?: { x: number; y: number }; screenH?: number; cgHeight?: number | null; location?: unknown;
  agents?: { at: number; pids: number[] | "bad" | "unreadable" | null }[]; badText?: string;
}) {
  const T0 = 1_800_000_000_000;
  p = { ...p, apps: p.apps.map((a) => ({ ...a })) };
  let clock = T0, front = p.front, buttons = 0, flags = 0, lastPress = -1e12, cursor = p.cursor ?? { x: 100, y: 100 }, windowReads = 0;
  const stdout: string[] = [], stderr: string[] = [], asks: { pid: number; at: number; options: unknown }[] = [], imports: string[] = [], reads: string[] = [], agentReads: number[] = [];
  const agents = p.agents ?? [{ at: 0, pids: [701] }];
  const pending = [...(p.events ?? [])].map((e) => ({ ...e, at: T0 + e.at })).sort((a, b) => a.at - b.at);
  const NIL = { isNil: () => true };
  const nsString = (s: string) => ({ isNil: () => false, js: s, dataUsingEncoding: (enc: number) => { assert.equal(enc, 4); return { text: s }; } });
  const nsUrl = (path: string) => ({ isNil: () => false, URLByStandardizingPath: { isNil: () => false, path: nsString(normalize(path)) } });
  const find = (pid: number) => p.apps.find((a) => a.pid === pid);
  const deliver = () => {
    while (pending.length && pending[0].at <= clock) {
      const e = pending.shift()!;
      if (e.terminate !== undefined) find(e.terminate)!.terminated = true;
      if (e.start !== undefined) find(e.start)!.terminated = false;
      if (e.lose !== undefined) find(e.lose)!.lost = true;
      if (e.front !== undefined) front = e.front;
      if (e.mouse !== undefined) { buttons = e.mouse ? 1 : 0; if (e.mouse) lastPress = clock; }
      if (e.command !== undefined) flags = e.command ? 1 << 20 : 0;
      if (e.shift !== undefined) flags = e.shift ? 1 << 17 : 0;
      if (e.tap) lastPress = clock;
      if (e.cursor) cursor = e.cursor;
    }
  };
  const bridged = (app: FakeApp) => ({
    isNil: () => false,
    get processIdentifier() { return app.pid; },
    get bundleIdentifier() { if (app.throws === "bundleIdentifier") throw new Error("bridge: no such property"); return app.bundleId === null ? NIL : nsString(app.bundleId); },
    get bundleURL() { if (app.throws === "bundleURL") throw new Error("bridge: no such property"); return app.path === null ? NIL : nsUrl(app.path); },
    get isTerminated() { return !!app.terminated; },
    get activationPolicy() { if (app.throws === "activationPolicy") throw new Error("bridge: no such property"); return typeof app.policy === "string" ? app.policy : nsValue(app.policy ?? 0); },
    activateWithOptions(options: unknown) {
      asks.push({ pid: app.pid, at: clock - T0, options });
      if (p.grantMs !== null) pending.push({ at: clock + (p.grantMs ?? 40), front: app.pid }), pending.sort((a, b) => a.at - b.at);
      return true;
    },
  });
  const $ = Object.assign((s: string) => nsString(s), {
    NSUTF8StringEncoding: 4,
    NSFileHandle: {
      fileHandleWithStandardOutput: { writeData: (d: { text: string }) => { if (p.pipeGoneAt !== undefined && clock - T0 >= p.pipeGoneAt) throw new Error("NSFileHandleOperationException: Broken pipe"); stdout.push(d.text); } },
      fileHandleWithStandardError: { writeData: (d: { text: string }) => stderr.push(d.text) },
    },
    NSURL: { fileURLWithPath: (path: string) => nsUrl(path) },
    // Only the set file is asked for: it is there from the first entry that is not null on.
    NSFileManager: { defaultManager: { fileExistsAtPath: (path: string) => {
      assert.equal(path, `${STATE}/${AGENTS_FILE}`);
      return ([...agents].reverse().find((x) => x.at <= clock - T0)?.pids ?? null) !== null;
    } } },
    NSString: {
      stringWithContentsOfFileEncodingError: (path: string, enc: number, e: unknown) => {
        assert.equal(enc, 4); assert.equal(e, null);
        const name = path.slice(path.lastIndexOf("/") + 1);
        if (name === AGENTS_FILE) {
          assert.equal(path, `${STATE}/${AGENTS_FILE}`);
          agentReads.push(clock - T0);
          const set = [...agents].reverse().find((x) => x.at <= clock - T0)?.pids ?? null;
          if (set === null || set === "unreadable") return NIL;
          return nsString(set === "bad" ? (p.badText ?? "not json") : JSON.stringify({ v: 1, agents: set.map((pid, i) => ({ pid, start: 1_700_000_000_000 + i })) }));
        }
        reads.push(path);
        const h = p.holds?.[name];
        return h ? nsString(JSON.stringify({ until: T0 + h.until, pid: 9 })) : NIL;
      },
    },
    NSRunningApplication: {
      runningApplicationWithProcessIdentifier: (pid: number) => {
        const a = find(pid);
        if (a?.throws === "lookUp") throw new Error("bridge: no such object");
        return a && !a.terminated && !a.lost ? bridged(a) : NIL;
      },
      runningApplicationsWithBundleIdentifier: (id: string) => { const l = p.apps.filter((a) => a.bundleId === id && !a.terminated && !a.unlisted); return { count: nsValue(l.length), objectAtIndex: (i: number) => bridged(l[i]) }; },
    },
    NSScreen: { screens: { objectAtIndex: (i: number) => { assert.equal(i, 0, "the primary display"); return { frame: { size: { height: p.screenH ?? 1000 } } }; } } },
    NSWorkspace: {
      sharedWorkspace: {
        get frontmostApplication() {
          if (p.throwAt !== undefined && clock - T0 >= p.throwAt) throw new Error("bridge: no such property");
          return front === null ? NIL : bridged(find(front)!);
        },
      },
    },
    NSRunLoop: { currentRunLoop: { runUntilDate: (d: { seconds: number }) => {
      clock += Math.round(d.seconds * 1000); deliver();
      if (p.endAt !== undefined && clock - T0 >= p.endAt) throw new Error("test: the end of the run");
    } } },
    NSThread: { sleepForTimeInterval: (seconds: number) => { clock += Math.round(seconds * 1000); } },
    NSDate: { dateWithTimeIntervalSinceNow: (seconds: number) => ({ seconds }) },
  });
  // "strings": the form of JXA on macOS 27 (the Mac probe of 2026-12-01: typeof gives "string", the value "0").
  const nsValue = (v: number) => (p.input?.ns === "strings" ? String(v) : v);
  if (p.input?.ns !== false) Object.defineProperty($, "NSEvent", { value: { get pressedMouseButtons() { return nsValue(buttons); }, get modifierFlags() { return nsValue(flags); }, get mouseLocation() { return p.location !== undefined ? p.location : p.input?.ns === "strings" ? { x: String(cursor.x), y: String(cursor.y) } : cursor; } } });
  class FakeDate extends Date {
    constructor(...a: []) { super(...((a.length ? a : [clock]) as [number])); }
    static now() { return clock; }
  }
  const ppid = p.ppid ?? [{ at: 0, pid: 4242 }];
  const objc = {
    import: (name: string) => {
      imports.push(name);
      if (name === "unistd") {
        if (ppid === "none") throw new Error("ObjC.import: no such library");
        Object.assign($, { getppid: () => [...ppid].reverse().find((x) => clock - T0 >= x.at)!.pid });
      }
      if (name === "CoreGraphics") {
        if (p.input?.cg === false) throw new Error("ObjC.import: no such framework");
        if (p.cgHeight !== null) Object.assign($, {
          CGMainDisplayID: () => 1,
          CGDisplayBounds: (id: number) => {
            assert.equal(id, 1);
            if (p.cgHeight === -1) throw new Error("CGDisplayBounds failed");
            return { origin: { x: 0, y: 0 }, size: { width: 2000, height: p.cgHeight ?? p.screenH ?? 1000 } };
          },
        });
        if (p.windows !== null) Object.assign($, { CGWindowListCopyWindowInfo: (opts: number, id: number) => {
          assert.equal(opts, 17, "on-screen only, with no desktop elements");
          assert.equal(id, 0);
          windowReads++;
          if (p.throws) throw new Error("CGWindowListCopyWindowInfo failed");
          return (p.windows ?? [{ pid: 701, bounds: FULL }]).map((w) => ({ kCGWindowOwnerPID: w.pid, kCGWindowLayer: w.layer ?? 0, kCGWindowBounds: w.bounds }));
        } });
        Object.assign($, { CGEventSourceSecondsSinceLastEventType: (state: number, type: number) => {
          assert.equal(state, 1, "the HID system's state");
          assert.ok([1, 3, 25].includes(type), `a mouse press type: ${type}`);
          return type === 1 ? (clock - lastPress) / 1000 : 1e6;
        } });
      }
    },
    unwrap: (o: { js?: unknown }) => o?.js,
    castRefToObject: (o: unknown) => o,
    deepUnwrap: (o: unknown) => o,
  };
  const ctx = vm.createContext({ $, ObjC: objc, Date: FakeDate });
  vm.runInContext(WATCH_BACK_SCRIPT, ctx);
  (ctx as { run: (a: string[]) => unknown }).run(argv);
  const log = parseWatchLines(stderr.join(""));
  // `lines` leave out the measurement words of a took= line (press=, press-ms=, press-edge=, cmd=, cmd-ms=); `raw` keeps them.
  return { stdout, lines: log.map((l) => l.text.replace(/^(took=.*?)(?: (?:press|press-ms|press-edge|press-pid|press-layer|press-owner|press-policy|cmd|cmd-ms)=\S+)+$/, "$1")), raw: log.map((l) => l.text), windowReads, log, asks, imports, reads, agentReads, elapsed: clock - T0, ready: stdout.length ? parseWatchReady(stdout[0].trim()) : undefined };
}

const TERMINAL: FakeApp = { pid: 500, bundleId: "com.apple.Terminal", path: "/System/Applications/Utilities/Terminal.app" };
const FINDER: FakeApp = { pid: 600, bundleId: "com.apple.finder", path: "/System/Library/CoreServices/Finder.app" };
const DOCK: FakeApp = { pid: 90, bundleId: "com.apple.dock", path: "/System/Library/CoreServices/Dock.app" };
const AGENT: FakeApp = { pid: 701, bundleId: "com.google.Chrome.beta", path: BETA };
const STATE = "/srv/x/state";
const args = [BETA, "4242", STATE];
/** The run ends here (the script has no time limit: it runs for as long as the agent Chrome does). */
const END = 20_000;

test("the watcher names the app it gives the front back to, then gives the front back at each take of the agent Chrome, for as long as the agent Chrome runs", () => {
  const takes = [600, 2000, 4000, 6000, 8000].map((at) => ({ at, front: 701 }));
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: takes, grantMs: 40, endAt: END });
  assert.deepEqual(r.ready, { watch: true, before: 500, bundle: "com.apple.Terminal", agents: [701], input: "nsevent+cg" });
  assert.equal(r.lines[0], "watch agents=701 before=500 parent=4242 ppid=yes input=nsevent+cg win=yes");
  assert.equal(r.asks.length, 5, "five takes, five requests");
  assert.ok(r.asks.every((a) => a.pid === 500 && a.options === 0));
  for (const [i, at] of [600, 2000, 4000, 6000, 8000].entries()) assert.ok(r.asks[i].at >= at && r.asks[i].at <= at + 30, `ask ${i} at ${r.asks[i].at} ms, within one poll of the take at ${at}`);
  assert.equal(r.lines.filter((l) => l === "took=701 from=500").length, 5, "no own= on a take with no person's input");
  for (const l of r.lines.filter((x) => x.startsWith("back="))) assert.match(l, /^back=500 after-ms=(4\d|5\d|6\d|7\d) asks=1$/);
  assert.match(r.lines.at(-1)!, /^end=error ".*the end of the run"$/, "it ran until the test ended it: no time limit");
  assert.deepEqual(r.imports, ["AppKit", "CoreGraphics", "unistd"]);
  assert.deepEqual(r.reads.slice(0, 2), [`${STATE}/give-back-hold-front.json`, `${STATE}/give-back-hold-approval.json`], "the holds are read at each new take");
  assert.equal(r.reads.length, 10, "and only then (two files for each of the five takes)");
});

test("macOS 27's JXA gives AppKit's NSEvent values as strings: the watcher still reads them, and a \"0\" is no press", () => {
  const ev = (input: Ev[]): Ev[] => [...input, { at: 1000, front: 701 }, { at: 3000, front: 600 }, { at: 5000, front: 701 }];
  const base = { apps: [TERMINAL, FINDER, AGENT], front: 500, grantMs: 40, endAt: 7000 };
  const cmd = watchRun(args, { ...base, events: ev([{ at: 700, command: true }, { at: 950, command: false }]), input: { ns: "strings" } });
  assert.deepEqual(cmd.ready, { watch: true, before: 500, bundle: "com.apple.Terminal", agents: [701], input: "nsevent+cg" });
  assert.ok(cmd.lines.includes("took=701 from=500 own=command"), cmd.lines.join("\n"));
  assert.deepEqual(cmd.asks.map((a) => a.pid), [600]);
  const click = watchRun(args, { ...base, events: ev([{ at: 900, mouse: true }, { at: 990, mouse: false }]), input: { ns: "strings", cg: false } });
  assert.equal(click.ready?.input, "nsevent");
  assert.ok(click.lines.includes("took=701 from=500 own=click"), click.lines.join("\n"));
  const none = watchRun(args, { ...base, events: ev([]), input: { ns: "strings", cg: false } });
  assert.equal(none.ready?.input, "nsevent");
  assert.ok(none.lines.includes("took=701 from=500"), none.lines.join("\n"));
  assert.equal(none.lines.some((l) => l.includes("own=")), false, none.lines.join("\n"));
  assert.deepEqual(none.asks.map((a) => a.pid), [500, 600]);
});

test("the operator's own switch is never fought: a click (an agent window, its Dock icon), Cmd-Tab, a tap that only the HID time shows; the next app in front is the app to give the front back to", () => {
  const ev = (input: Ev[], gap = 0): Ev[] => [...input, { at: 1000 + gap, front: 701 }, { at: 3000, front: 600 }, { at: 5000, front: 701 }];
  // A click on an agent window or on its Dock icon: the button is down when, or shortly before, the agent Chrome comes to the front.
  const click = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: ev([{ at: 900, mouse: true }, { at: 990, mouse: false }]), grantMs: 40, endAt: 7000 });
  assert.ok(click.lines.includes("took=701 from=500 own=click"), click.lines.join("\n"));
  assert.deepEqual(click.asks.map((a) => a.pid), [600], "only the later take (with no input) is given back, to the app the operator went to");
  assert.ok(click.lines.includes("before=600 after-ms=2000"));
  // Cmd-Tab: the Command key is down until just before the switch.
  const cmd = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: ev([{ at: 700, command: true }, { at: 950, command: false }]), grantMs: 40, endAt: 7000 });
  assert.ok(cmd.lines.includes("took=701 from=500 own=command"), cmd.lines.join("\n"));
  assert.deepEqual(cmd.asks.map((a) => a.pid), [600]);
  // A quick tap between two polls: the HID time of the last mouse press shows it.
  const tap = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: ev([{ at: 1005, tap: true }], 30), grantMs: 40, endAt: 7000 });
  assert.ok(tap.lines.includes("took=701 from=500 own=click"), tap.lines.join("\n"));
  // Without CoreGraphics the sampled button alone: the tap is missed (a take of the front with no input is given back).
  const noCg = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: ev([{ at: 1005, tap: true }], 30), grantMs: 40, endAt: 7000, input: { cg: false } });
  assert.equal(noCg.ready?.input, "nsevent");
  assert.ok(noCg.lines.includes("took=701 from=500"));
  // A press more than 1 s before the take is not the switch.
  const old = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: ev([{ at: 100, mouse: true }, { at: 150, mouse: false }, { at: 300, command: true }, { at: 350, command: false }], 500), grantMs: 40, endAt: 7000 });
  assert.ok(old.lines.includes("took=701 from=500"), old.lines.join("\n"));
  assert.deepEqual(old.asks.map((a) => a.pid), [500, 600]);
});

test("the 1 s of OWN_MS at its edge: a press that ended 1.0 to 1.3 s before the take is not the switch; one less than 1 s before is (review-69c N3)", () => {
  // The release seen at `up` (ms after the start), the take at 3000: own only when the release is within 1000 ms.
  for (const [up, own] of [[1700, false], [1950, false], [1960, false], [2050, true], [2400, true]] as const) {
    const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, input: { cg: false }, events: [{ at: up - 60, mouse: true }, { at: up, mouse: false }, { at: 3000, front: 701 }], grantMs: 40, endAt: 4000 });
    assert.equal(r.lines.includes("took=701 from=500 own=click"), own, `a press up at ${up} ms, the take at 3000 ms: ${r.lines.join(" | ")}`);
  }
  // The same with CoreGraphics' time of the last press (a tap).
  for (const [at, own] of [[1700, false], [1960, false], [2010, true]] as const) {
    const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, input: { ns: false }, events: [{ at, tap: true }, { at: 3000, front: 701 }], grantMs: 40, endAt: 4000 });
    assert.equal(r.lines.includes("took=701 from=500 own=click"), own, `a tap at ${at} ms: ${r.lines.join(" | ")}`);
  }
});

test("OWN_MS at exactly its edge: a release seen exactly 1000 ms before the take still makes it the operator's (review-check)", () => {
  // The fake clock moves 25 ms a poll: the button is down at the poll of 1975 ms and up at 2000; the take is seen at 3000.
  const at = (take: number) => watchRun(args, { apps: [TERMINAL, AGENT], front: 500, input: { cg: false }, events: [{ at: 1960, mouse: true }, { at: 1990, mouse: false }, { at: take, front: 701 }], grantMs: 40, endAt: 4000 });
  assert.ok(at(3000).lines.includes("took=701 from=500 own=click"), "1000 ms: the operator's");
  assert.ok(at(3025).lines.includes("took=701 from=500"), "1025 ms: given back");
});

test("keys alone do not make a take the operator's: a person who types in their own app gets the front back at once (ab-or9)", () => {
  // Typing gives no mouse button and no Command key; Shift (a capital letter) and the other modifiers are not the Command key.
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 850, shift: true }, { at: 900, front: 701 }, { at: 950, shift: false }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(r.asks.map((a) => a.pid), [500]);
  assert.ok(r.asks[0].at - 900 <= 30);
});

test("a click during a take that the watcher gives back makes it the operator's: no more asks; the Command key does not", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 1000, front: 701 }, { at: 1100, mouse: true }, { at: 1180, mouse: false }], grantMs: null, endAt: 4000 });
  assert.deepEqual(r.asks.map((a) => a.at), [1000], "one ask, before the click");
  assert.ok(r.lines.some((l) => /^own=click after-ms=1\d\d$/.test(l)), r.lines.join("\n"));
  assert.ok(!r.lines.some((l) => l.startsWith("refused=")));
  const k = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 1000, front: 701 }, { at: 1150, command: true }, { at: 1300, command: false }], grantMs: null, endAt: 4000 });
  assert.equal(k.asks.length, 3);
  assert.ok(!k.lines.some((l) => l.startsWith("own=")), k.lines.join("\n"));
  assert.ok(k.lines.includes("refused=500 asks=3"));
  // A click on another app's window during a take does not keep it.
  const other = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: [{ pid: 500, bounds: FULL }], events: [{ at: 1000, front: 701 }, { at: 1100, mouse: true }, { at: 1180, mouse: false }], grantMs: null, endAt: 4000 });
  assert.equal(other.asks.length, 3);
  assert.ok(!other.lines.some((l) => l.startsWith("own=")), other.lines.join("\n"));
});

const press = (at = 900): Ev[] => [{ at, mouse: true }, { at: at + 90, mouse: false }];
const take = (events: Ev[], more: Partial<Parameters<typeof watchRun>[1]> = {}) => watchRun(args, { apps: [TERMINAL, FINDER, AGENT, DOCK], front: 500, events: [...events, { at: 1000, front: 701 }], grantMs: 40, endAt: 2500, ...more });

test("a click counts only on a window of the agent Chrome or of the Dock: a popup less than 1 s after a press on the operator's own app is given back", () => {
  const own = take(press(), { windows: [{ pid: 500, bounds: FULL }] });
  assert.ok(own.lines.includes("took=701 from=500"), own.lines.join("\n"));
  assert.deepEqual(own.asks.map((a) => a.pid), [500]);
  assert.match(own.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 press=other press-ms=\d+ press-edge=(?:down|up) press-pid=500 press-layer=0 press-owner=com\.apple\.Terminal press-policy=regular$/);
  const agent = take(press());
  assert.match(agent.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 own=click press=agent press-ms=\d+ press-edge=(?:down|up) press-pid=701 press-layer=0 press-owner=app press-policy=regular$/);
  assert.deepEqual(agent.asks, []);
  const dock = take(press(), { windows: [{ pid: 90, layer: 20, bounds: FULL }, { pid: 701, bounds: FULL }] });
  assert.match(dock.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 own=click press=dock press-ms=\d+ press-edge=(?:down|up) press-pid=90 press-layer=20 press-owner=com\.apple\.dock press-policy=[a-z]+$/);
  // A window above the agent's one (front to back) owns the point.
  const above = take(press(), { windows: [{ pid: 500, bounds: FULL }, { pid: 701, bounds: FULL }] });
  assert.deepEqual(above.asks.map((a) => a.pid), [500]);
  // A point that no window holds is another app's (the desktop).
  const none = take(press(), { windows: [{ pid: 701, bounds: { X: 5000, Y: 0, Width: 10, Height: 10 } }] });
  assert.deepEqual(none.asks.map((a) => a.pid), [500]);
  // An earlier press that counts still counts when a later one was on another app.
  const two = take([{ at: 700, mouse: true }, { at: 760, mouse: false }, { at: 800, cursor: { x: 6000, y: 100 } }, ...press(850)], { windows: [{ pid: 701, bounds: { X: 0, Y: 0, Width: 1000, Height: 1000 } }, { pid: 500, bounds: { X: 5000, Y: 0, Width: 2000, Height: 2000 } }] });
  assert.ok(two.lines.includes("took=701 from=500 own=click"), two.lines.join("\n"));
  assert.match(two.raw.find((l) => l.startsWith("took="))!, /press=other/);
});

test("a quick tap that only CoreGraphics' time shows is looked at in the next poll", () => {
  const own = take([{ at: 905, tap: true }], { windows: [{ pid: 500, bounds: FULL }] });
  assert.deepEqual(own.asks.map((a) => a.pid), [500]);
  assert.equal(own.windowReads, 1);
  const agent = take([{ at: 905, tap: true }]);
  assert.ok(agent.lines.includes("took=701 from=500 own=click"), agent.lines.join("\n"));
  assert.equal(agent.windowReads, 1, "one read for the tap, though the HID time shows it at every later poll");
});

test("the window list is read only at a new press and at a release, never at each poll", () => {
  assert.equal(take([]).windowReads, 0);
  assert.equal(take(press()).windowReads, 2, "a press held for 90 ms: one read at the press, one at the release");
  assert.equal(take([{ at: 300, mouse: true }, { at: 800, mouse: false }, ...press(850), { at: 1200, tap: true }]).windowReads, 5);
});

test("the y flip: the cursor is in Cocoa coordinates (origin at the bottom left), the window bounds in CoreGraphics' (top left)", () => {
  // Cocoa y 900 on a 1000 high screen is CoreGraphics y 100: the agent window holds it only after the flip, the other app's window only before it.
  const windows: FakeWin[] = [{ pid: 701, bounds: { X: 0, Y: 0, Width: 500, Height: 300 } }, { pid: 500, bounds: { X: 0, Y: 800, Width: 500, Height: 200 } }];
  const r = take(press(), { windows, cursor: { x: 100, y: 900 }, screenH: 1000 });
  assert.match(r.raw.find((l) => l.startsWith("took="))!, /own=click press=agent/);
  const low = take(press(), { windows, cursor: { x: 100, y: 100 }, screenH: 1000 });
  assert.match(low.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 press=other/);
});

test("without a window list, or when its read throws, every press counts as today, and the log says so", () => {
  const none = take(press(), { windows: null });
  assert.ok(none.lines.some((l) => /^watch .* win=no$/.test(l)), none.lines.join("\n"));
  assert.match(none.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 own=click press=unknown press-ms=\d+ press-edge=(?:down|up)$/);
  const threw = take(press(), { windows: [{ pid: 500, bounds: FULL }], throws: true });
  assert.ok(threw.lines.some((l) => /^watch .* win=yes$/.test(l)));
  assert.match(threw.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 own=click press=unknown /);
  const nsOff = take([{ at: 905, tap: true }], { input: { ns: false }, windows: [{ pid: 500, bounds: FULL }] });
  assert.ok(nsOff.lines.some((l) => /^watch .* input=cg win=no$/.test(l)));
  assert.ok(nsOff.lines.includes("took=701 from=500 own=click"));
  const noDock = take(press(), { apps: [TERMINAL, AGENT], windows: [{ pid: 500, bounds: FULL }] });
  assert.match(noDock.raw.find((l) => l.startsWith("took="))!, /own=click press=unknown/, "no Dock process to compare with");
});

test("the Command key counts only at its release: Cmd-Tab (a take right after the release) is the operator's; a Cmd-S (key still down) or an old release is not", () => {
  const tab = take([{ at: 700, command: true }, { at: 950, command: false }]);
  assert.match(tab.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 own=command cmd-ms=\d+$/);
  assert.deepEqual(tab.asks, []);
  const down = take([{ at: 700, command: true }, { at: 1500, command: false }]);
  assert.match(down.raw.find((l) => l.startsWith("took="))!, /^took=701 from=500 cmd=down$/);
  assert.deepEqual(down.asks.map((a) => a.pid), [500]);
  // A release 400 ms before the take: past RELEASE_MS (300 ms).
  const old = take([{ at: 400, command: true }, { at: 600, command: false }]);
  assert.ok(old.lines.includes("took=701 from=500"), old.lines.join("\n"));
  assert.match(old.raw.find((l) => l.startsWith("took="))!, /cmd-ms=4\d\d$/);
  assert.deepEqual(old.asks.map((a) => a.pid), [500]);
  const edge = take([{ at: 600, command: true }, { at: 720, command: false }]);
  assert.ok(edge.lines.includes("took=701 from=500 own=command"), "a release 280 ms before the take");
});

test("a hold of `front` or of an approval: a take then is the operator's; after the hold a take is given back again", () => {
  const front = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, holds: { "give-back-hold-front.json": { until: 2000 } },
    events: [{ at: 1000, front: 701 }, { at: 2500, front: 600 }, { at: 3000, front: 701 }], grantMs: 40, endAt: 5000 });
  assert.ok(front.lines.includes("took=701 from=500 own=front"), front.lines.join("\n"));
  assert.deepEqual(front.asks.map((a) => [a.pid, a.at >= 3000]), [[600, true]], "the later take, after the hold, is given back");
  const approval = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, holds: { "give-back-hold-approval.json": { until: 9000 } }, events: [{ at: 1000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.ok(approval.lines.includes("took=701 from=500 own=approval"));
  assert.deepEqual(approval.asks, []);
  const past = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, holds: { "give-back-hold-front.json": { until: 500 } }, events: [{ at: 1000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.equal(past.asks.length, 1, "a hold that ended");
});

test("the agent Chrome in front at the start (a start with no give-back, launch --login): no app to give the front back to until another app comes to the front", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 701, events: [{ at: 2000, front: 500 }, { at: 4000, front: 701 }], grantMs: 40, endAt: 6000 });
  assert.deepEqual(r.ready, { watch: true, before: 0, bundle: null, agents: [701], input: "nsevent+cg" });
  assert.deepEqual(r.lines.slice(0, 4), ["watch agents=701 before=0 parent=4242 ppid=yes input=nsevent+cg win=yes", "took=701 from=0 own=start", "before=500 after-ms=1975", "took=701 from=500"]);
  assert.deepEqual(r.asks.map((a) => a.pid), [500]);
  assert.equal(r.reads.length, 2, "no hold is read for the start's take");
});

test("macOS refuses: 3 asks 250 ms apart for that take, then none until the front leaves the agent Chrome; another app in front ends a take", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 600, front: 701 }, { at: 3000, front: 500 }, { at: 5000, front: 701 }, { at: 5100, front: 500 }], grantMs: null, endAt: 7000 });
  assert.deepEqual(r.asks.map((a) => a.at - r.asks[0].at).slice(0, 3), [0, 250, 500]);
  assert.equal(r.asks.length, 4, "3 for the refused take, then 1 for the next one");
  assert.ok(r.lines.includes("refused=500 asks=3"));
  const mid = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, events: [{ at: 600, front: 701 }, { at: 640, front: 600 }], grantMs: null, endAt: 2000 });
  assert.ok(mid.lines.some((l) => /^before=600 after-ms=\d+$/.test(l)));
  assert.deepEqual(mid.asks.map((a) => a.pid), [500]);
});

/** A second agent Chrome of the same app, and one of another app. */
const AGENT2: FakeApp = { pid: 702, bundleId: "com.google.Chrome.beta", path: BETA };
const OTHER_APP: FakeApp = { pid: 703, bundleId: "com.google.Chrome", path: STABLE };

test("two agent Chromes: a take by either goes back to the operator's app, never to the other", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 500, agents: [{ at: 0, pids: [702, 701] }],
    events: [{ at: 1000, front: 701 }, { at: 2000, front: 702 }, { at: 3000, front: 701 }, { at: 3010, front: 702 }], grantMs: 40, endAt: 5000 });
  assert.deepEqual(r.ready, { watch: true, before: 500, bundle: "com.apple.Terminal", agents: [701, 702], input: "nsevent+cg" });
  assert.equal(r.lines[0], "watch agents=701,702 before=500 parent=4242 ppid=yes input=nsevent+cg win=yes");
  assert.deepEqual(r.lines.filter((l) => l.startsWith("took=")), ["took=701 from=500", "took=702 from=500", "took=701 from=500"], r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => a.pid), [500, 500, 500], "the take that moved from 701 to 702 is one take, given back once");
  assert.ok(!r.lines.some((l) => /^(asked|before|back)=70[12]\b/.test(l)), r.lines.join("\n"));
  // The other agent Chrome in front at the start: no app to give the front back to yet.
  const start = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 702, agents: [{ at: 0, pids: [701, 702] }], events: [{ at: 1000, front: 701 }, { at: 2000, front: 500 }, { at: 3000, front: 702 }], grantMs: 40, endAt: 4000 });
  assert.deepEqual([start.ready?.before, start.ready?.bundle], [0, null]);
  assert.deepEqual(start.lines.slice(1, 4), ["took=702 from=0 own=start", "before=500 after-ms=1975", "took=702 from=500"], start.lines.join("\n"));
  assert.deepEqual(start.asks.map((a) => a.pid), [500]);
});

test("a click on the window of any agent Chrome of the set is the operator's", () => {
  const on702 = (agents: number[], apps: FakeApp[] = [TERMINAL, AGENT, AGENT2, DOCK]) =>
    watchRun(args, { apps, front: 500, agents: [{ at: 0, pids: agents }], windows: [{ pid: 702, bounds: FULL }], events: [...press(900), { at: 1000, front: 701 }], grantMs: 40, endAt: 2500 });
  const own = on702([701, 702]);
  assert.match(lineOf(own), /^took=701 from=500 own=click press=agent press-ms=\d+ press-edge=(?:down|up) press-pid=702 press-layer=0 press-owner=app press-policy=regular$/);
  assert.deepEqual(own.asks, []);
  const out = on702([701]);
  assert.match(lineOf(out), /^took=701 from=500 press=other .* press-pid=702 /, "702 is not in the set: another app's window");
  assert.deepEqual(out.asks.map((a) => a.pid), [500]);
  const app = on702([701, 702], [TERMINAL, AGENT, { ...OTHER_APP, pid: 702 }, DOCK]);
  assert.match(lineOf(app), /^took=701 from=500 press=other .* press-pid=702 /, "702 runs another app's bundle");
  assert.deepEqual(app.asks.map((a) => a.pid), [500]);
});

test("the set comes from the file, read each second", () => {
  // A pid added at 2500 counts from the read at 3000.
  const add = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 500, agents: [{ at: 0, pids: [701] }, { at: 2500, pids: [701, 702] }], events: [{ at: 3500, front: 702 }], grantMs: 40, endAt: 5000 });
  assert.deepEqual(add.agentReads, [0, 1000, 2000, 3000, 4000]);
  assert.deepEqual(add.lines.slice(1, 3), ["agents=701,702", "took=702 from=500"], add.lines.join("\n"));
  assert.equal(add.log[1].t - add.log[0].t, 3000);
  assert.deepEqual(add.asks.map((a) => a.pid), [500]);
  // A pid that left is an app as any other: the app to give the front back to.
  const left = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 500, agents: [{ at: 0, pids: [701, 702] }, { at: 1500, pids: [701] }], events: [{ at: 2500, front: 702 }, { at: 3500, front: 701 }], grantMs: 40, endAt: 5000 });
  assert.deepEqual(left.lines.slice(1, 4), ["agents=701", "before=702", "took=701 from=702"], left.lines.join("\n"));
  assert.deepEqual(left.asks.map((a) => a.pid), [702]);
  // No file is an empty set; once the file holds 701, the app to give the front back to (701 then) leaves that role.
  const none = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: null }, { at: 2500, pids: [701] }], events: [{ at: 1000, front: 701 }, { at: 4000, front: 500 }, { at: 4500, front: 701 }], grantMs: 40, endAt: 6000 });
  assert.deepEqual(none.ready?.agents, []);
  assert.equal(none.lines[0], "watch agents=none before=500 parent=4242 ppid=yes input=nsevent+cg win=yes");
  assert.deepEqual(none.lines.slice(1), ["before=701", "agents=701 before=0", "took=701 from=0 own=start", "before=500 after-ms=1000", "took=701 from=500", "asked=500 n=1 sent=true", "back=500 after-ms=50 asks=1", "end=error \"Error: test: the end of the run\""], none.lines.join("\n"));
  // A file that is no JSON object, or has v other than 1 or no list of agents, keeps the last set.
  for (const badText of ["not json", "[701]", "null", "7", '{"v":2,"agents":[]}', '{"v":"1","agents":[]}', '{"agents":[]}', '{"v":1}', '{"v":1,"agents":{}}']) {
    const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: [701] }, { at: 1500, pids: "bad" }], badText, events: [{ at: 2500, front: 701 }], grantMs: 40, endAt: 4000 });
    assert.ok(!r.lines.some((l) => l.startsWith("agents=")), `${badText}: ${r.lines.join(" | ")}`);
    assert.ok(r.lines.includes("took=701 from=500"), `${badText}: ${r.lines.join(" | ")}`);
    assert.deepEqual(r.asks.map((a) => a.pid), [500], badText);
  }
  const first = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: "bad" }], events: [{ at: 1000, front: 701 }], grantMs: 40, endAt: 2000 });
  assert.deepEqual([first.ready?.agents, first.lines[1]], [[], "before=701"], "a bad file at the start: the empty set");
});

test("a pid of the set whose app is not the bundle is no agent Chrome", () => {
  const r = watchRun(args, { apps: [TERMINAL, FINDER, AGENT], front: 500, agents: [{ at: 0, pids: [600, 701] }], events: [{ at: 1000, front: 600 }, { at: 2000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(r.ready?.agents, [600, 701], "the ready line names the set as the file holds it");
  assert.deepEqual(r.lines.slice(1, 3), ["before=600", "took=701 from=600"], r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => a.pid), [600]);
  const stable = watchRun([STABLE, "4242", STATE], { apps: [TERMINAL, AGENT, OTHER_APP], front: 500, agents: [{ at: 0, pids: [701, 703] }], events: [{ at: 1000, front: 701 }, { at: 2000, front: 703 }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(stable.lines.slice(1, 3), ["before=701", "took=703 from=701"], "with the bundle of Google Chrome, the Beta app of 701 is another app");
  assert.deepEqual(stable.asks.map((a) => a.pid), [701]);
});

test("the app to give the front back to joins the set: it is dropped (before=0), and the next other app takes its place", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 702, agents: [{ at: 0, pids: [701] }, { at: 1500, pids: [701, 702] }],
    events: [{ at: 2500, front: 701 }, { at: 3500, front: 500 }, { at: 4500, front: 701 }], grantMs: 40, endAt: 6000 });
  assert.deepEqual(r.ready, { watch: true, before: 702, bundle: "com.google.Chrome.beta", agents: [701], input: "nsevent+cg" });
  assert.deepEqual(r.lines.slice(0, 7), ["watch agents=701 before=702 parent=4242 ppid=yes input=nsevent+cg win=yes", "agents=701,702 before=0", "took=702 from=0 own=start", "before=500 after-ms=1500", "took=701 from=500", "asked=500 n=1 sent=true", "back=500 after-ms=50 asks=1"], r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => a.pid), [500], "never 702");
  // It joins during a take that the watcher gives back to it: that take ends, and no more asks go to it.
  const mid = watchRun(args, { apps: [TERMINAL, AGENT, AGENT2], front: 702, agents: [{ at: 0, pids: [701] }, { at: 1500, pids: [701, 702] }],
    events: [{ at: 1900, front: 701 }], grantMs: null, endAt: 4000 });
  assert.deepEqual(mid.lines.slice(1, 5), ["took=701 from=702", "asked=702 n=1 sent=true", "agents=701,702 before=0", "took=701 from=0 own=start"], mid.lines.join("\n"));
  assert.deepEqual(mid.asks.map((a) => [a.pid, a.at]), [[702, 1900]]);
});

test("an agent Chrome that quits ends nothing; the watcher ends when its node process is gone", () => {
  for (const quit of [{ terminate: 701 }, { lose: 701 }]) {
    const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 1000, ...quit }], ppid: [{ at: 0, pid: 4242 }, { at: 5000, pid: 1 }] });
    assert.equal(r.lines.at(-1), "end=parent-gone", JSON.stringify(quit));
    assert.ok(r.elapsed >= 5000 && r.elapsed <= 5300, `${r.elapsed} ms`);
    assert.ok(!r.lines.some((l) => l.includes("agent-gone")));
  }
});

test("a set file that is there but cannot be read (no permission, not UTF-8) keeps the last set", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: [701] }, { at: 1500, pids: "unreadable" }], events: [{ at: 2500, front: 701 }], grantMs: 40, endAt: 4000 });
  assert.ok(!r.lines.some((l) => l.startsWith("agents=")), r.lines.join("\n"));
  assert.ok(r.lines.includes("took=701 from=500"), r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => a.pid), [500]);
  const first = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: "unreadable" }, { at: 1500, pids: [701] }], events: [{ at: 2500, front: 701 }], grantMs: 40, endAt: 4000 });
  assert.deepEqual([first.ready?.agents, first.lines.slice(1, 3)], [[], ["agents=701", "took=701 from=500"]], "at the start the last set is the empty set");
});

test("a press on the window of a pid of the set whose AppKit read fails (no app object, a read that throws) is unknown, and unknown counts", () => {
  const cases: [string, FakeApp[], string][] = [
    ["no app object", [TERMINAL, AGENT, DOCK], "press-policy=none"],
    ["the look-up throws", [TERMINAL, AGENT, DOCK, { ...AGENT2, throws: "lookUp" }], "press-policy=unknown"],
    ["the bundle's read throws", [TERMINAL, AGENT, DOCK, { ...AGENT2, throws: "bundleURL" }], "press-policy=unknown"],
  ];
  for (const [name, apps, policy] of cases) {
    const r = watchRun(args, { apps, front: 500, agents: [{ at: 0, pids: [701, 702] }], windows: [{ pid: 702, bounds: FULL }], events: [...press(900), { at: 1000, front: 701 }], grantMs: 40, endAt: 2500 });
    assert.match(lineOf(r), new RegExp(`^took=701 from=500 own=click press=unknown press-ms=\\d+ press-edge=(?:down|up) press-pid=702 press-layer=0 press-owner=app ${policy}$`), `${name}\n${r.raw.join("\n")}`);
    assert.deepEqual(r.asks, [], name);
    const out = watchRun(args, { apps, front: 500, agents: [{ at: 0, pids: [701] }], windows: [{ pid: 702, bounds: FULL }], events: [...press(900), { at: 1000, front: 701 }], grantMs: 40, endAt: 2500 });
    assert.match(lineOf(out), /^took=701 from=500 press=other /, `${name}, 702 not in the set\n${out.raw.join("\n")}`);
    assert.deepEqual(out.asks.map((a) => a.pid), [500], name);
  }
});

test("a pid of the set whose bundle cannot be read: at the start it is no app to give the front back to; in front it is no take and no other app, and the watcher runs on", () => {
  const odd: FakeApp = { ...AGENT2, throws: "bundleURL" };
  const start = watchRun(args, { apps: [TERMINAL, AGENT, odd], front: 702, agents: [{ at: 0, pids: [701, 702] }], events: [{ at: 1000, front: 500 }], grantMs: 40, endAt: 2000 });
  assert.deepEqual([start.ready?.before, start.lines[1]], [0, "before=500"], start.lines.join("\n"));
  const front = watchRun(args, { apps: [TERMINAL, AGENT, odd], front: 500, agents: [{ at: 0, pids: [701, 702] }], events: [{ at: 1000, front: 702 }, { at: 1500, front: 500 }, { at: 2000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(front.lines.slice(1, 3), ["took=701 from=500", "asked=500 n=1 sent=true"], front.lines.join("\n"));
  assert.match(front.lines.at(-1)!, /the end of the run/);
  const joins = watchRun(args, { apps: [AGENT, { ...odd, pid: 500 }], front: 500, agents: [{ at: 0, pids: [701] }, { at: 500, pids: [500, 701] }], events: [{ at: 2000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.equal(joins.lines[1], "agents=500,701 before=0", "an app to give the front back to that joins the set and cannot be read is dropped");
});

test("with no input source the watcher does not watch (it cannot tell the operator's own switch); with no app in front at the start, the first one is the app to give the front back to", () => {
  const none = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, input: { ns: false, cg: false } });
  assert.deepEqual([none.ready?.watch, none.ready?.input, none.lines], [false, "none", ["end=no-input"]]);
  const cgOnly = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, input: { ns: false }, endAt: 1000 });
  assert.equal(cgOnly.ready?.input, "cg");
  const noFront = watchRun(args, { apps: [TERMINAL, AGENT], front: null, events: [{ at: 500, front: 500 }, { at: 900, front: 701 }], grantMs: 40, endAt: 2000 });
  assert.equal(noFront.ready?.before, 0);
  assert.ok(noFront.lines.includes("before=500"), "the first app in front is the one to give the front back to");
  assert.deepEqual(noFront.asks.map((a) => a.pid), [500]);
  const empty = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, agents: [{ at: 0, pids: [] }], endAt: 1000 });
  assert.deepEqual([empty.ready?.watch, empty.ready?.agents, empty.lines[0]], [true, [], "watch agents=none before=500 parent=4242 ppid=yes input=nsevent+cg win=yes"], "an empty set: it watches, and ends only with its node process");
});

test("the watcher ends when its node process is gone: its parent pid changes (getppid, used only when its first value is that process), or its write to the pipe fails", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, ppid: [{ at: 0, pid: 4242 }, { at: 3000, pid: 1 }] });
  assert.equal(r.lines.at(-1), "end=parent-gone", "after a kill -9 of node, launchd (pid 1) is its parent");
  assert.ok(r.elapsed >= 3000 && r.elapsed <= 3300, `within one beat of 250 ms (${r.elapsed} ms)`);
  const beats = r.stdout.slice(1);
  assert.ok(beats.length >= 11 && beats.every((b) => b === "\n"), `an empty line every 250 ms (${beats.length})`);
  const pipe = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, ppid: "none", pipeGoneAt: 2000 });
  assert.equal(pipe.lines[0], "watch agents=701 before=500 parent=4242 ppid=no input=nsevent+cg win=yes");
  assert.match(pipe.lines.at(-1)!, /^end=error ".*Broken pipe"$/);
  assert.ok(pipe.elapsed >= 2000 && pipe.elapsed <= 2300, `${pipe.elapsed} ms`);
  // review-66b F: a getppid that does not give the node process at the start is not used; the pipe still tells.
  const odd = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, ppid: [{ at: 0, pid: 4243 }], pipeGoneAt: 1500 });
  assert.equal(odd.lines[0], "watch agents=701 before=500 parent=4242 ppid=no input=nsevent+cg win=yes");
  assert.match(odd.lines.at(-1)!, /^end=error ".*Broken pipe"$/, "not end=parent-gone at its first beat");
});

test("a bad argv ends the watcher before it reads anything; a bridge error is logged, never thrown", () => {
  for (const a of [[BETA, "4242"], [BETA, "701", "4242", STATE], ["Chrome.app", "4242", STATE], [BETA, "0", STATE], [BETA, "42x", STATE], [BETA, "4242", "state"]]) {
    const r = watchRun(a, { apps: [TERMINAL, AGENT], front: 500 });
    assert.deepEqual([r.stdout, r.lines, r.agentReads], [[], ["end=usage"], []], a.join(" "));
  }
  const r = watchRun(args, { apps: [TERMINAL, AGENT], front: 500, throwAt: 300 });
  assert.match(r.lines.at(-1)!, /^end=error "Error: bridge: no such property"$/);
});

test("the ready line and the log lines, as the service reads them", () => {
  assert.deepEqual(parseWatchReady('{"watch":true,"before":500,"bundle":"com.apple.Terminal","agents":[701,702],"input":"nsevent"}'), { watch: true, before: 500, bundle: "com.apple.Terminal", agents: [701, 702], input: "nsevent" });
  assert.deepEqual(parseWatchReady('{"watch":true,"before":0,"bundle":null,"agents":[],"input":"cg"}'), { watch: true, before: 0, bundle: null, agents: [], input: "cg" });
  for (const bad of ["", "x", "{}", '{"watch":true,"before":-1,"agents":[1]}', '{"before":1,"agents":[1]}', '{"watch":1,"before":1,"agents":[1]}', '{"watch":true,"before":1,"agent":1}',
    '{"watch":true,"before":1,"agents":1}', '{"watch":true,"before":1,"agents":[0]}', '{"watch":true,"before":1,"agents":["701"]}', '{"watch":true,"before":1,"agents":[1.5]}']) assert.equal(parseWatchReady(bad), undefined, bad);
  const log = parseWatchLines(["2026-11-06T10:00:00.000Z watch-back watch agents=701,702 before=500", "2026-11-06T10:00:00.500Z give-back end=stopped by=launch", "2026-11-06T10:00:01.250Z watch-back took=701 from=500 own=click", "2026-11-06T10:00:02.000Z watch-back agents=701 before=0", ""].join("\n"));
  assert.deepEqual(log.map((l) => l.text), ["watch agents=701,702 before=500", "took=701 from=500 own=click", "agents=701 before=0"]);
  assert.deepEqual(log[0].kv, { watch: "", agents: "701,702", before: "500" });
  assert.deepEqual(log[1].kv, { took: "701", from: "500", own: "click" });
});

const DOCK2: FakeApp = { pid: 91, bundleId: "com.apple.dock", path: "/System/Library/CoreServices/Dock.app", terminated: true };
const AT = { X: 0, Y: 0, Width: 1000, Height: 1000 };
const FAR = { X: 5000, Y: 0, Width: 2000, Height: 2000 };
const lineOf = (r: { raw: string[] }) => r.raw.find((l) => l.startsWith("took="))!;

test("a counted press or Command release is spent when another app comes to the front (review I1)", () => {
  const run = (events: Ev[], more: Partial<Parameters<typeof watchRun>[1]> = {}) => watchRun(args, { apps: [TERMINAL, FINDER, AGENT, DOCK], front: 500, events, grantMs: 40, endAt: 2500, ...more });
  const dock = run([{ at: 300, mouse: true }, { at: 360, mouse: false }, { at: 500, front: 600 }, { at: 800, front: 701 }], { windows: [{ pid: 90, layer: 20, bounds: FULL }] });
  assert.ok(dock.lines.includes("took=701 from=600"), dock.lines.join("\n"));
  assert.deepEqual(dock.asks.map((a) => a.pid), [600]);
  const tab = run([{ at: 300, command: true }, { at: 400, command: false }, { at: 410, front: 600 }, { at: 600, front: 701 }]);
  assert.ok(tab.lines.includes("took=701 from=600"), tab.lines.join("\n"));
  assert.deepEqual(tab.asks.map((a) => a.pid), [600]);
  const second = run([{ at: 300, mouse: true }, { at: 360, mouse: false }, { at: 480, cursor: { x: 6000, y: 100 } }, { at: 500, mouse: true }, { at: 560, mouse: false }, { at: 580, front: 600 }, { at: 800, front: 701 }],
    { windows: [{ pid: 500, bounds: FAR }, { pid: 701, bounds: AT }] });
  assert.ok(second.lines.includes("took=701 from=600"), second.lines.join("\n"));
  assert.deepEqual(second.asks.map((a) => a.pid), [600]);
});

test("a press counts again at its release, on an agent or Dock window: a hold on the Dock, a drop on the Dock's icon; a release on another app's window does not (review I2)", () => {
  const dockWin: FakeWin[] = [{ pid: 90, layer: 20, bounds: AT }, { pid: 500, bounds: FAR }];
  const hold = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: dockWin, events: [{ at: 300, mouse: true }, { at: 2000, mouse: false }, { at: 2025, front: 701 }], grantMs: 40, endAt: 3500 });
  assert.ok(hold.lines.includes("took=701 from=500 own=click"), hold.lines.join("\n"));
  assert.deepEqual(hold.asks, []);
  const during = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: dockWin, events: [{ at: 300, mouse: true }, { at: 1500, front: 701 }, { at: 2000, mouse: false }], grantMs: 40, endAt: 3500 });
  assert.deepEqual(during.asks.map((a) => a.pid), [500], "a take during a long Dock hold is given back; the Dock acts at the release");
  const spent = watchRun(args, { apps: [TERMINAL, FINDER, AGENT, DOCK], front: 500, windows: [{ pid: 90, layer: 20, bounds: FULL }], events: [{ at: 300, mouse: true }, { at: 500, front: 600 }, { at: 800, mouse: false }, { at: 1000, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(spent.asks.map((a) => a.pid), [600], "the release of a press that began before a front change does not count");
  assert.match(lineOf(spent), /press=dock press-ms=\d+ press-edge=up/);
  const drag = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: dockWin, cursor: { x: 6000, y: 100 },
    events: [{ at: 300, mouse: true }, { at: 1500, cursor: { x: 100, y: 100 } }, { at: 1520, mouse: false }, { at: 1550, front: 701 }], grantMs: 40, endAt: 3500 });
  assert.ok(drag.lines.includes("took=701 from=500 own=click"), drag.lines.join("\n"));
  assert.match(lineOf(drag), /press=dock/);
  const other = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: [{ pid: 500, bounds: FULL }], events: [{ at: 300, mouse: true }, { at: 1500, mouse: false }, { at: 1525, front: 701 }], grantMs: 40, endAt: 3500 });
  assert.ok(other.lines.includes("took=701 from=500"), other.lines.join("\n"));
  assert.deepEqual(other.asks.map((a) => a.pid), [500]);
});

test("the flip height is CoreGraphics' live main display height; NSScreen's only when that call is not there or throws (review 3)", () => {
  const windows: FakeWin[] = [{ pid: 701, bounds: { X: 0, Y: 0, Width: 500, Height: 300 } }, { pid: 500, bounds: { X: 0, Y: 600, Width: 500, Height: 300 } }];
  // Cocoa y 900: on the live height 1000 it is CoreGraphics y 100 (agent); on a stale NSScreen height 700 it is y -200 (nothing).
  const cg = take(press(), { windows, cursor: { x: 100, y: 900 }, screenH: 700, cgHeight: 1000 });
  assert.match(lineOf(cg), /own=click press=agent/);
  for (const cgHeight of [null, -1]) {
    const ns = take(press(), { windows, cursor: { x: 100, y: 900 }, screenH: 1000, cgHeight });
    assert.match(lineOf(ns), /own=click press=agent/, String(cgHeight));
  }
  const stale = take(press(), { windows, cursor: { x: 100, y: 900 }, screenH: 700, cgHeight: null });
  assert.match(lineOf(stale), /press=unknown|press=other/, "NSScreen alone, stale");
});

test("edges: the Command release counts at 300 ms and not at 325 ms; a press at negative global coordinates; a Dock process that changed between two presses", () => {
  const rel = (take: number) => watchRun(args, { apps: [TERMINAL, AGENT], front: 500, events: [{ at: 600, command: true }, { at: 700, command: false }, { at: take, front: 701 }], grantMs: 40, endAt: 2500 });
  assert.ok(rel(1000).lines.includes("took=701 from=500 own=command"), "300 ms");
  assert.ok(rel(1025).lines.includes("took=701 from=500"), "325 ms");
  // A display left of and above the main one: Cocoa x < 0, and y above the main display's height (CoreGraphics y < 0).
  const left = take(press(), { windows: [{ pid: 701, bounds: { X: -1000, Y: 0, Width: 900, Height: 900 } }], cursor: { x: -500, y: 200 }, screenH: 1000 });
  assert.match(lineOf(left), /own=click press=agent/);
  const above = take(press(), { windows: [{ pid: 701, bounds: { X: 0, Y: -300, Width: 900, Height: 200 } }], cursor: { x: 100, y: 1200 }, screenH: 1000 });
  assert.match(lineOf(above), /own=click press=agent/);
  const restart = watchRun(args, { apps: [TERMINAL, AGENT, DOCK, DOCK2], front: 500, windows: [{ pid: 91, layer: 20, bounds: FULL }],
    events: [{ at: 300, mouse: true }, { at: 360, mouse: false }, { at: 500, terminate: 90, start: 91 }, { at: 900, mouse: true }, { at: 960, mouse: false }, { at: 1000, front: 701 }], grantMs: 40, endAt: 2500 });
  assert.match(lineOf(restart), /own=click press=dock/, "the new Dock process");
});

test("a press on the agent's Dock icon in the few ms between a take and the grant of the ask, released after the grant, still counts (review M1)", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: [{ pid: 90, layer: 20, bounds: FULL }],
    events: [{ at: 1000, front: 701 }, { at: 1030, mouse: true }, { at: 1200, mouse: false }, { at: 1300, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.deepEqual(r.asks.map((a) => a.pid), [500], "the first take is given back; the second one, after the release, is the operator's");
  assert.equal(r.lines.filter((l) => l.startsWith("took=")).length, 2);
  assert.ok(r.lines.includes("took=701 from=500 own=click"), r.lines.join("\n"));
});

const STRINGS = { ns: "strings" as const };
const LEFT_AND_MAIN: FakeWin[] = [{ pid: 701, bounds: { X: -1000, Y: 0, Width: 900, Height: 900 } }, { pid: 500, bounds: { X: 0, Y: 0, Width: 2000, Height: 1000 } }];

test("macOS 27's string form, the own-switch rule: a click on the agent's window counts (the cursor's x and y as strings with a fraction and a sign)", () => {
  const r = take(press(), { input: STRINGS, windows: LEFT_AND_MAIN, cursor: { x: -500.5, y: 200.25 } });
  assert.match(lineOf(r), /^took=701 from=500 own=click press=agent press-ms=\d{1,2} press-edge=up press-pid=701 press-layer=0 press-owner=app press-policy=regular$/);
  assert.deepEqual(r.asks, []);
});

test("macOS 27's string form, the own-switch rule: a click on another app's window is given back", () => {
  const r = take(press(), { input: STRINGS, windows: LEFT_AND_MAIN, cursor: { x: 100.5, y: 200.25 } });
  assert.match(lineOf(r), /^took=701 from=500 press=other press-ms=\d{1,2} press-edge=up press-pid=500 press-layer=0 press-owner=com\.apple\.Terminal press-policy=regular$/);
  assert.deepEqual(r.asks.map((a) => a.pid), [500]);
});

test("macOS 27's string form, the own-switch rule: Cmd-Tab (a take right after the release) is the operator's; the key held through the take is not", () => {
  const tab = take([{ at: 700, command: true }, { at: 950, command: false }], { input: STRINGS });
  assert.match(lineOf(tab), /^took=701 from=500 own=command cmd-ms=\d+$/);
  assert.deepEqual(tab.asks, []);
  const held = take([{ at: 700, command: true }, { at: 1500, command: false }], { input: STRINGS });
  assert.match(lineOf(held), /^took=701 from=500 cmd=down$/);
  assert.deepEqual(held.asks.map((a) => a.pid), [500]);
});

test("a press on the agent's Dock icon one poll before the grant of the ask, released after the grant, still counts", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: [{ pid: 90, layer: 20, bounds: FULL }],
    events: [{ at: 1000, front: 701 }, { at: 1010, mouse: true }, { at: 1200, mouse: false }, { at: 1300, front: 701 }], grantMs: 40, endAt: 3000 });
  assert.ok(r.lines.some((l) => /^own=click after-ms=25$/.test(l)), r.lines.join("\n"));
  assert.ok(r.lines.includes("back=500 after-ms=50 asks=1"), r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => a.pid), [500], "the first take is given back; the second one, after the release, is the operator's");
  assert.equal(r.lines.filter((l) => l === "took=701 from=500 own=click").length, 1, r.lines.join("\n"));
});

test("a click on the agent's window during a take that the watcher gives back is spent when the operator then clicks back into their own app: a popup right after is given back", () => {
  const r = watchRun(args, { apps: [TERMINAL, AGENT, DOCK], front: 500, windows: [{ pid: 701, bounds: AT }, { pid: 500, bounds: FAR }],
    events: [{ at: 1000, front: 701 }, ...press(1100), { at: 1350, cursor: { x: 6000, y: 100 } }, ...press(1400), { at: 1500, front: 500 }, { at: 1900, front: 701 }], grantMs: null, endAt: 3500 });
  assert.ok(r.lines.some((l) => /^own=click after-ms=1\d\d$/.test(l)), r.lines.join("\n"));
  assert.ok(r.lines.some((l) => /^back=500 after-ms=5\d\d asks=1$/.test(l)), r.lines.join("\n"));
  assert.equal(r.lines.filter((l) => l.startsWith("took=")).at(-1), "took=701 from=500", r.lines.join("\n"));
  assert.deepEqual(r.asks.map((a) => [a.pid, a.at >= 1900]), [[500, false], [500, true], [500, true], [500, true]]);
});

test("macOS 27's string form: the cursor's x and y also in the exponent form; a location that is not two finite numbers gives win=no, so every press counts", () => {
  const tiny = take(press(), { input: STRINGS, windows: [{ pid: 701, bounds: AT }, { pid: 500, bounds: FAR }], cursor: { x: 1e-7, y: 200 } });
  assert.match(lineOf(tiny), /^took=701 from=500 own=click press=agent /);
  for (const location of [{ x: "", y: "100" }, { x: "100", y: " " }, { x: "a1", y: "100" }, { y: "100" }, { x: "Infinity", y: "100" }]) {
    const r = take(press(), { input: STRINGS, windows: [{ pid: 500, bounds: FULL }], location });
    assert.ok(r.lines.some((l) => /^watch .* win=no$/.test(l)), `${JSON.stringify(location)}\n${r.lines.join("\n")}`);
    assert.equal(r.windowReads, 0, JSON.stringify(location));
    assert.match(lineOf(r), /^took=701 from=500 own=click press=unknown /, JSON.stringify(location));
  }
});

// The Dock's own menu on macOS 27 (the Mac run of 2026-12-03): a window at layer 101 of com.apple.dock.helper, an
// accessory process, not of the Dock's pid. The window list is fixed: the menu is there from the start, above the Dock's
// icon row, and the operator's app is behind both (CoreGraphics coordinates; the screen is 1000 high).
const MENU_OWNER: FakeApp = { pid: 95, bundleId: "com.apple.dock.helper", path: null, policy: 1 };
const ON_ICON = { x: 100, y: 100 }, ON_MENU = { x: 100, y: 500 };
const menuWindows = (pid: number): FakeWin[] => [{ pid, layer: 101, bounds: { X: 0, Y: 400, Width: 1000, Height: 300 } }, { pid: 90, layer: 20, bounds: { X: 0, Y: 850, Width: 1000, Height: 150 } }, { pid: 500, bounds: FULL }];
/** A secondary click on the Dock icon, then a click on the menu's item; or a hold on the icon and a release on the item. */
const MENU_CLICK: Ev[] = [{ at: 300, mouse: true }, { at: 360, mouse: false }, { at: 1500, cursor: ON_MENU }, { at: 1600, mouse: true }, { at: 1690, mouse: false }, { at: 1700, front: 701 }];
const MENU_HOLD: Ev[] = [{ at: 300, mouse: true }, { at: 1200, cursor: ON_MENU }, { at: 1500, mouse: false }, { at: 1510, front: 701 }];
const menuRun = (owner: FakeApp | null, pid: number, events: Ev[], input?: typeof STRINGS) =>
  watchRun(args, { apps: [TERMINAL, FINDER, AGENT, DOCK, ...(owner ? [owner] : [])], front: 500, windows: menuWindows(pid), cursor: ON_ICON, events, input, grantMs: 40, endAt: 3500 });
const MENUS = [["click", MENU_CLICK], ["hold", MENU_HOLD]] as const;

test("the Dock's menu (a pop-up menu window at layer 101 of com.apple.dock.helper, not a regular app): a choice in it counts as a click on the Dock, and the take is kept", () => {
  for (const owner of [MENU_OWNER, { ...MENU_OWNER, policy: 2 }])
    for (const [form, events] of MENUS)
      for (const input of [undefined, STRINGS]) {
        const r = menuRun(owner, 95, events, input), what = `${owner.policy}, ${form}, ${input ? "strings" : "numbers"}\n${r.raw.join("\n")}`;
        assert.match(lineOf(r), /^took=701 from=500 own=click press=dock press-ms=\d+ press-edge=up press-pid=95 press-layer=101 press-owner=com\.apple\.dock\.helper press-policy=(accessory|prohibited)$/, what);
        assert.ok(lineOf(r).endsWith(owner.policy === 1 ? "=accessory" : "=prohibited"), what);
        assert.deepEqual(r.asks, [], what);
      }
});

test("any other owner's pop-up menu (layer 101) does not count: a take right after a choice in it is given back", () => {
  const other = (bundleId: string, policy: number): FakeApp => ({ pid: 97, bundleId, path: null, policy });
  const owners: [string, FakeApp | null, number, string][] = [
    ["a regular app's (Finder's context menu)", null, 600, "press-pid=600 press-layer=101 press-owner=com.apple.finder press-policy=regular"],
    ["a process with no NSRunningApplication", null, 96, "press-pid=96 press-layer=101 press-owner=app press-policy=none"],
    ["Control Center's", other("com.apple.controlcenter", 1), 97, "press-pid=97 press-layer=101 press-owner=com.apple.controlcenter press-policy=accessory"],
    ["a status item's", other("com.apple.systemuiserver", 1), 97, "press-pid=97 press-layer=101 press-owner=com.apple.systemuiserver press-policy=accessory"],
    ["another accessory app's", other("com.example.menutool", 1), 97, "press-pid=97 press-layer=101 press-owner=app press-policy=accessory"],
    ["another prohibited process's", other("com.apple.dock.helperx", 2), 97, "press-pid=97 press-layer=101 press-owner=com.apple.dock.helperx press-policy=prohibited"],
    ["the helper's id, a regular app", { ...MENU_OWNER, policy: 0 }, 95, "press-pid=95 press-layer=101 press-owner=com.apple.dock.helper press-policy=regular"],
  ];
  for (const [name, owner, pid, words] of owners)
    for (const [form, events] of MENUS)
      for (const input of [undefined, STRINGS]) {
        const r = menuRun(owner, pid, events, input), what = `${name}, ${form}, ${input ? "strings" : "numbers"}\n${r.raw.join("\n")}`;
        assert.match(lineOf(r), /^took=701 from=500 press=other press-ms=\d+ press-edge=up /, what);
        assert.ok(lineOf(r).endsWith(" " + words), what);
        assert.deepEqual(r.asks.map((a) => a.pid), [500], what);
      }
  for (const policy of [7, "x", ""]) {
    const r = menuRun({ ...MENU_OWNER, policy }, 95, MENU_CLICK);
    assert.match(lineOf(r), /^took=701 from=500 press=other .* press-layer=101 press-owner=com\.apple\.dock\.helper press-policy=unknown$/, String(policy));
    assert.deepEqual(r.asks.map((a) => a.pid), [500], String(policy));
  }
});

test("an owner whose look-up, bundle id or activation policy cannot be read is app and unknown, and its menu never counts as the Dock's", () => {
  for (const throws of ["lookUp", "bundleIdentifier", "activationPolicy"] as const)
    for (const [form, events] of MENUS) {
      const r = menuRun({ ...MENU_OWNER, throws }, 95, events), what = `${throws}, ${form}\n${r.raw.join("\n")}`;
      assert.match(lineOf(r), /^took=701 from=500 press=other press-ms=\d+ press-edge=up press-pid=95 press-layer=101 press-owner=app press-policy=unknown$/, what);
      assert.deepEqual(r.asks.map((a) => a.pid), [500], what);
    }
});

test("the helper's window counts only at layer 101; only the exact ids of the helper and the Dock count as the Dock's menu, also for an owner that the Dock's pid list does not hold yet; a com.apple.dock process in that list counts by its pid, also as a regular app; the line names the owner's bundle id only when it begins with com.apple.", () => {
  const tool: FakeApp = { pid: 97, bundleId: "com.example.menutool", path: "/Applications/Menu Tool.app", policy: 1 };
  for (const layer of [0, 20, 25, 100, 102]) {
    const r = take(press(), { apps: [TERMINAL, AGENT, DOCK, MENU_OWNER], windows: [{ pid: 95, layer, bounds: FULL }] });
    assert.match(lineOf(r), new RegExp(`^took=701 from=500 press=other .* press-pid=95 press-layer=${layer} press-owner=com\\.apple\\.dock\\.helper press-policy=accessory$`), String(layer));
    assert.deepEqual(r.asks.map((a) => a.pid), [500], String(layer));
  }
  const ids: [string | null, string, boolean][] = [
    ["com.apple.dock.helper", "com.apple.dock.helper", true], ["com.apple.dock", "com.apple.dock", true],
    ["com.apple.dock.helperx", "com.apple.dock.helperx", false], ["com.apple.dock.helper.menu", "com.apple.dock.helper.menu", false],
    ["com.apple.dockx", "com.apple.dockx", false], ["com.apple.Dock.helper", "com.apple.Dock.helper", false], ["xcom.apple.dock.helper", "app", false],
    ["com.example.menutool", "app", false], ["com.applesauce.menus", "app", false], ["com.apple.a=b", "app", false], ["com.apple. x", "app", false],
    [null, "app", false], ["com.apple.Menu-Extra.2", "com.apple.Menu-Extra.2", false],
  ];
  for (const [bundleId, shown, dock] of ids) {
    const r = take(press(), { apps: [TERMINAL, AGENT, DOCK, { ...tool, bundleId, unlisted: true }], windows: [{ pid: 97, layer: 101, bounds: FULL }] });
    assert.equal(lineOf(r).split(" ").find((w) => w.startsWith("press-owner=")), `press-owner=${shown}`, String(bundleId));
    assert.match(lineOf(r), dock ? /^took=701 from=500 own=click press=dock .* press-policy=accessory$/ : /^took=701 from=500 press=other .* press-policy=accessory$/, String(bundleId));
    assert.deepEqual(r.asks.map((a) => a.pid), dock ? [] : [500], String(bundleId));
  }
  const byPid = take(press(), { apps: [TERMINAL, AGENT, DOCK, { ...tool, bundleId: "com.apple.dock", policy: 0 }], windows: [{ pid: 97, layer: 101, bounds: FULL }] });
  const viaPidList = "com.apple.dock at layer 101 with the policy regular: only the Dock's pid list can count it, never the menu rule";
  assert.match(lineOf(byPid), /^took=701 from=500 own=click press=dock .* press-pid=97 press-layer=101 press-owner=com\.apple\.dock press-policy=regular$/, viaPidList);
  assert.deepEqual(byPid.asks, [], viaPidList);
  const none = take(press(), { windows: [{ pid: 98, bounds: FULL }] });
  assert.match(lineOf(none), /^took=701 from=500 press=other .* press-pid=98 press-layer=0 press-owner=app press-policy=none$/);
  assert.deepEqual(none.asks.map((a) => a.pid), [500]);
});
