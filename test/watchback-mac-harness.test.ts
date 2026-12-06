// The Mac give-back watcher check (test/live/watchback-mac/): its pure parts (parts.ts) with made-up watcher lines, and
// on Linux the harness itself through its twin seams: /usr/bin/chromium on a private Xvfb (display 179, under the
// harness guard) and a stand-in watcher, the run to its time limit and to a signal, the refusals, and that nothing
// stays. No measure of the Mac: the Mac run checks that.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseWatchLines } from "../src/watchback.ts";
import { tempDir, done } from "./temp-dirs.ts";
import {
  COUNT_WAIT, FIRE_ENV, FIRE_MS, LIMIT_ENV, MAX_MINUTES, PAIR_MS, RESULT_KEYS, STEPS, TWIN_ENV, WATCHER_ENV,
  checkResult, chromeArgs, countdownScript, pageHtml, pairAll, pairTakes, xFilesToRemove, xLock, xSocket, parseArgs, resultOf, seamsOf, stepLines, summaryOf, wordsOf,
} from "./live/watchback-mac/parts.ts";

const HARNESS = fileURLToPath(new URL("./live/watchback-mac/harness.ts", import.meta.url));
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const T0 = Date.parse("2026-11-29T10:00:00.000Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString();
const lines = (...l: [number, string][]) => parseWatchLines(l.map(([ms, text]) => `${iso(ms)} watch-back ${text}`).join("\n"));

test("the arguments: run, --minutes (1 to 15, default 10) and an absolute --out; a bad one gives its reason", () => {
  assert.deepEqual(parseArgs(["run", "--out", "/srv/seat"]), { minutes: 10, out: "/srv/seat" });
  assert.deepEqual(parseArgs(["run", "--minutes", "3", "--out", "/srv/seat"]), { minutes: 3, out: "/srv/seat" });
  assert.deepEqual(parseArgs(["run", "--out", "/srv/seat", "--minutes", String(MAX_MINUTES)]), { minutes: 15, out: "/srv/seat" });
  for (const bad of [[], ["go", "--out", "/x"], ["run"], ["run", "--out", "rel"], ["run", "--out", "/x", "--minutes", "0"], ["run", "--out", "/x", "--minutes", "16"], ["run", "--out", "/x", "--minutes", "x"], ["run", "--out", "/x", "--extra"], ["run", "--out", "/a\nb"]])
    assert.ok("error" in parseArgs(bad), JSON.stringify(bad));
});

test("the twin's seams are read on Linux only; a reserved or bad one is refused before anything starts", () => {
  const ok = { [TWIN_ENV]: "179", [WATCHER_ENV]: "/srv/x/standin.js", [FIRE_ENV]: "3000", [LIMIT_ENV]: "5000" };
  assert.deepEqual(seamsOf("linux", ok), { twin: 179, watcher: "/srv/x/standin.js", fireMs: 3000, limitMs: 5000 });
  assert.deepEqual(seamsOf("linux", {}), { twin: null, watcher: null, fireMs: FIRE_MS, limitMs: null });
  assert.deepEqual(seamsOf("darwin", ok), { twin: null, watcher: null, fireMs: FIRE_MS, limitMs: null }, "the Mac reads no seam");
  for (const d of ["0", "90", "147", "190", "191", "192"]) assert.match(("error" in seamsOf("linux", { [TWIN_ENV]: d }) ? seamsOf("linux", { [TWIN_ENV]: d }) as { error: string } : { error: "" }).error, /reserved display/, d);
  for (const bad of [{ [WATCHER_ENV]: "/x" }, { [TWIN_ENV]: "x" }, { [TWIN_ENV]: "179", [WATCHER_ENV]: "rel" }, { [TWIN_ENV]: "179", [FIRE_ENV]: "10" }, { [TWIN_ENV]: "179", [LIMIT_ENV]: "999999" }])
    assert.ok("error" in seamsOf("linux", bad), JSON.stringify(bad));
});

test("the test Chrome: a new profile, the CDP pipe, no port, no network flag, one local page last", () => {
  const a = chromeArgs("/tmp/p", "file:///tmp/p/page.html");
  assert.equal(a[0], "--user-data-dir=/tmp/p");
  for (const f of ["--remote-debugging-pipe", "--use-mock-keychain", "--disable-breakpad", "--no-first-run", "--no-default-browser-check"]) assert.ok(a.includes(f), f);
  assert.ok(!a.some((x) => /^--(remote-debugging-port|enable-automation|headless|load-extension|proxy)/.test(x)), a.join(" "));
  assert.equal(a.at(-1), "file:///tmp/p/page.html");
  assert.equal(a.filter((x) => !x.startsWith("--")).length, 1, "one page, so one window");
});

test("the page and the printed lines hold the operator's steps a to i in plain words, with no script and no link", () => {
  assert.deepEqual(STEPS.map((s) => s.id), ["a", "b", "c", "d", "e", "f", "g", "h", "i"]);
  const page = pageHtml(10), printed = stepLines();
  assert.equal(printed.length, 9);
  assert.match(page, /newer one, on the right/);
  assert.equal(STEPS[4].do, "With another app in front, click the test Chrome's Dock icon with the secondary button (or hold it), then choose its window in the menu.");
  assert.match(STEPS[2].do, /^Click on this test window, then click in a Finder or TextEdit window\. Then press Cmd-Tab once and let both keys go: the switcher's first choice is the app that was in front before, the test Chrome\.$/);
  assert.match(STEPS[7].do, /The count at the top of this page shows when the next take comes\.$/);
  assert.match(STEPS[8].do, /^Optional: .*\(use the count at the top of this page\)\.$/);
  assert.ok(page.includes(`<p id="next" style="font-weight: bold">${COUNT_WAIT}</p>`), "the count's line, before the steps");
  assert.ok(page.indexOf('id="next"') < page.indexOf("<ol>"));
  assert.match(STEPS[8].result, /known gap/);
  assert.match(STEPS[6].result, /none is lost/);
  for (const s of STEPS) { assert.ok(page.includes(s.do) && page.includes(s.result), s.id); assert.ok(printed.some((l) => l.includes(s.do))); }
  assert.ok(!/<script|href=|src=|https?:|<iframe|<img/i.test(page));
  assert.match(page, /<title>Give-back watcher check<\/title>/);
});

test("the count to the next take: the page's line counts down to each fire of the harness, then says that no take is left", () => {
  const first = 1_800_000_004_000, every = 4000, stop = first + 10_000;
  const el = { textContent: COUNT_WAIT };
  let now = first - every;
  const ticks: (() => void)[] = [];
  const ctx = vm.createContext({ document: { getElementById: (id: string) => (id === "next" ? el : null) }, Date: { now: () => now }, setInterval: (f: () => void, ms: number) => { assert.equal(ms, 100); ticks.push(f); } });
  assert.equal(vm.runInContext(countdownScript(first, every, stop), ctx), true);
  assert.equal(ticks.length, 1);
  assert.equal(el.textContent, "The next take of the front comes in 4.0 s.");
  const at = (ms: number) => { now = ms; ticks[0](); return el.textContent; };
  assert.equal(at(first - 300), "The next take of the front comes in 0.3 s.");
  assert.equal(at(first), "The next take of the front comes in 0.0 s.");
  assert.equal(at(first + 1), "The next take of the front comes in 4.0 s.");
  assert.equal(at(first + every + 2500), "The next take of the front comes in 1.5 s.");
  assert.equal(at(first + 2 * every + 1), "No more takes: the run ends soon.", "the next fire would be at or after the stop");
  assert.equal(at(stop), "The run is at its end.");
  assert.equal(vm.runInContext(countdownScript(first, every, stop), vm.createContext({ document: { getElementById: () => null }, Date, setInterval })), false, "no count's line");
  for (const bad of [[0, 4000, 1], [1.5, 4000, 9], [1, Number.NaN, 9], [1, 4000, -1]]) assert.throws(() => countdownScript(bad[0], bad[1], bad[2]), /whole ms/, JSON.stringify(bad));
});

test("a took= line is the harness's own fire (less than PAIR_MS after one) or the operator's; its press, Command key and back are read", () => {
  const ls = lines(
    [900, "took=701 from=500 own=click press=dock press-ms=300 press-edge=up press-pid=95 press-layer=101 press-owner=com.apple.dock.helper press-policy=accessory cmd-ms=120"],
    [1000, "before=600 after-ms=100"],
    [4000 + PAIR_MS - 1, "took=701 from=600 press=other press-ms=2000 press-edge=down press-pid=88 press-layer=101 press-owner=app press-policy=regular cmd=down"],
    [4000 + PAIR_MS + 5, "asked=600 n=1 sent=true"],
    [4000 + PAIR_MS + 60, "back=600 after-ms=61 asks=1"],
    [8000 + PAIR_MS, "took=701 from=600 own=click press=agent press-ms=40 press-edge=down press-pid=701 press-layer=0"],
    [9500, "took=701 from=600 own=command cmd-ms=90"],
    [9600, "refused=600 asks=3"],
  );
  const takes = pairTakes(T0, [4000, 8000, 9400].map((f) => T0 + f), ls, 701);
  assert.deepEqual(takes.map((t) => t.kind), ["operator", "timer", "operator", "timer"], "999 ms after a fire is the fire's; 1000 ms is not");
  assert.deepEqual(takes[0], { atMs: 900, kind: "operator", fireDelayMs: null, own: "click", press: "dock", pressEdge: "up", pressMs: 300, pressClass: "dock", pressLayer: 101,
    pressOwner: "com.apple.dock.helper", pressPolicy: "accessory", cmd: null, cmdMs: 120, back: null, refused: false });
  assert.deepEqual([takes[1].fireDelayMs, takes[1].pressClass, takes[1].pressEdge, takes[1].pressOwner, takes[1].pressPolicy, takes[1].cmd, takes[1].back], [PAIR_MS - 1, "other", "down", "app", "regular", "down", { afterMs: 61, asks: 1 }]);
  assert.deepEqual([takes[2].pressClass, takes[2].pressOwner, takes[2].pressPolicy], ["test-chrome", null, null], "a line of the watcher before these words");
  assert.deepEqual([takes[3].kind, takes[3].fireDelayMs, takes[3].own, takes[3].cmdMs, takes[3].refused, takes[3].pressClass], ["timer", 100, "command", 90, true, null]);
  assert.deepEqual(summaryOf(takes).counts, { timer: 2, operator: 2, kept: 3, givenBack: 1, refused: 1, fireNoTake: 0, fireAlreadyFront: 0 });
});

test("each fire has at most its first take: a later take in the window is the operator's; a fire with no take, or one while the test Chrome was in front, is counted as such", () => {
  const ls = lines(
    [4100, "took=701 from=500"], [4600, "took=701 from=500 own=click press=dock press-ms=100 press-edge=up"], [4700, "back=500 after-ms=100 asks=1"],
    [6000, "took=701 from=500 own=click"],
    [10000, "before=600"],
    [16050, "took=701 from=600"],
  );
  const r = pairAll(T0, [4000, 8000, 12000, 16000].map((f) => T0 + f), ls, 701);
  assert.deepEqual(r.takes.map((t) => t.kind), ["timer", "operator", "operator", "timer"], "the take 0.5 s after a fire that already has its take is the operator's");
  assert.deepEqual(r.fires, [{ atMs: 4000, state: "taken" }, { atMs: 8000, state: "already-front" }, { atMs: 12000, state: "none" }, { atMs: 16000, state: "taken" }]);
  assert.deepEqual(summaryOf(r.takes, r.fires).counts, { timer: 2, operator: 2, kept: 2, givenBack: 1, refused: 0, fireNoTake: 1, fireAlreadyFront: 1 });
});

test("the X files go only when the lock holds the harness's own Xvfb pid and that Xvfb has ended", () => {
  const both = ["/tmp/.X11-unix/X179", "/tmp/.X179-lock"];
  assert.deepEqual([xSocket(179), xLock(179)], both);
  assert.deepEqual(xFilesToRemove(179, 4242, "      4242\n", true), both, "its own lock after its Xvfb ended");
  assert.deepEqual(xFilesToRemove(179, 4242, "4242", true), both, "no newline");
  assert.deepEqual(xFilesToRemove(179, 4242, "      4242\n", false), [], "its own Xvfb still running");
  assert.deepEqual(xFilesToRemove(179, 4242, "      4243\n", true), [], "a foreign pid");
  assert.deepEqual(xFilesToRemove(179, 4242, "     14242\n", true), [], "a longer pid that ends in the same digits");
  assert.deepEqual(xFilesToRemove(179, 4242, null, true), [], "no lock file, or one that cannot be read");
  for (const bad of ["", "\n", "abc\n", "4242 4242\n", "4242\n4242\n", "-4242\n", "4242x"]) assert.deepEqual(xFilesToRemove(179, 4242, bad, true), [], JSON.stringify(bad));
});

test("the words of a log line keep classes, numbers, fixed words and Apple's bundle ids: a pid is test-chrome or app; text and unknown words go", () => {
  assert.deepEqual(wordsOf("took=701 from=500 own=click press=dock press-ms=3 press-pid=701 press-layer=20 cmd-ms=9", 701),
    { took: "test-chrome", from: "app", own: "click", press: "dock", "press-ms": 3, "press-pid": "test-chrome", "press-layer": 20, "cmd-ms": 9 });
  assert.deepEqual(wordsOf("watch agent=701 before=500 parent=4242 ppid=yes input=nsevent+cg win=yes", 701), { watch: true, agent: "test-chrome", before: "app", ppid: "yes", input: "nsevent+cg", win: "yes" });
  assert.deepEqual(wordsOf("took=701 from=500 press=dock press-pid=95 press-layer=101 press-owner=com.apple.dock.helper press-policy=accessory", 701),
    { took: "test-chrome", from: "app", press: "dock", "press-pid": "app", "press-layer": 101, "press-owner": "com.apple.dock.helper", "press-policy": "accessory" });
  for (const owner of ["com.example.tool", "Safari", "com.apple.", "com.apple.a/b", "com.applesauce.x"])
    assert.equal(wordsOf(`took=701 press-owner=${owner}`, 701)["press-owner"], undefined, owner);
  assert.equal(wordsOf("took=701 press-owner=app", 701)["press-owner"], "app");
  const t = pairTakes(T0, [], lines([100, "took=701 from=500 press=other press-pid=88 press-layer=101 press-owner=com.example.tool press-policy=Regular!"]), 701)[0];
  assert.deepEqual([t.pressOwner, t.pressPolicy], [null, null], "a word that the watcher never writes is left out");
  assert.deepEqual(wordsOf('end=error "Error: /srv/x/y=1 secret"', 701), { end: "error" });
  assert.deepEqual(wordsOf("press=/srv/me/docs name=Safari end=agent-gone", 701), { end: "agent-gone" });
});

test("the result: its keys in order, and a check that refuses a path, a URL, an address or a name of the box", () => {
  const r = resultOf({ ok: true, reason: null, end: "time", twin: false, platform: "darwin", minutes: 10, ms: 1, ready: { watch: true, input: "nsevent+cg", hadFront: true }, fires: [4000], fireErrors: 0, log: [], summary: summaryOf([]), cleanup: { chromeLeft: false, watcherLeft: false, folderRemoved: true, profileProcs: 0 } });
  assert.deepEqual(Object.keys(r), [...RESULT_KEYS]);
  assert.equal(checkResult(r, ["alice", homedir()]), null);
  for (const bad of ["/srv/x", "C:\\x", "a@b", "https://x.test", "file:x", "name alice here"]) assert.notEqual(checkResult({ v: bad }, ["alice"]), null, bad);
});

// ---------------------------------------------------------------------------- the harness on Linux, through its twin seams

const DISPLAY = "179";
const TWIN_OK = process.platform === "linux" && existsSync("/usr/bin/chromium") && existsSync("/usr/bin/Xvfb");

/** The stand-in watcher: a ready line, a beat every 250 ms, and its log lines (a take at 1.5 s, one at 3.3 s with its give-back). argv[2]: the Chrome's pid. */
const STANDIN = `const pid = process.argv[2];
const log = (m) => process.stderr.write(new Date().toISOString() + " watch-back " + m + "\\n");
process.stdout.write(JSON.stringify({ watch: true, before: 77, bundle: "x.y", agent: Number(pid), input: "nsevent+cg" }) + "\\n");
log("watch agent=" + pid + " before=77 parent=1 ppid=yes input=nsevent+cg win=yes");
setInterval(() => process.stdout.write("\\n"), 250);
setTimeout(() => log("took=" + pid + " from=77 own=click press=dock press-ms=300 press-edge=up press-pid=95 press-layer=101 press-owner=com.apple.dock.helper press-policy=accessory cmd-ms=120"), 1500);
setTimeout(() => log("took=" + pid + " from=77 press=agent press-ms=900 press-edge=down press-pid=" + pid + " press-layer=0"), 3300);
setTimeout(() => log("asked=77 n=1 sent=true"), 3340);
setTimeout(() => log("back=77 after-ms=80 asks=1"), 3400);
`;
const LATE_CODE = `const fs = require("node:fs"), dir = require("node:path").dirname(process.argv[1]);
let goneAt = 0;
setInterval(() => { if (!goneAt && !fs.existsSync(dir)) goneAt = Date.now(); if ((goneAt && Date.now() - goneAt > 1000) || process.uptime() > 60) process.exit(0); }, 50);`;
const STANDIN_LATE = `${STANDIN}
const profile = process.getBuiltinModule("node:fs").readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\\0").find((a) => a.startsWith("--user-data-dir=")).slice(16);
process.getBuiltinModule("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(LATE_CODE)}, profile], { detached: true, stdio: "ignore" }).unref();
`;

function harness(env: NodeJS.ProcessEnv, args: string[], signalAfter?: { line: RegExp; ms: number; signal: NodeJS.Signals }, onStderr?: (text: string) => void) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const c = spawn(process.execPath, [HARNESS, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", sent = false;
    const kill = setTimeout(() => c.kill("SIGKILL"), 120_000);
    c.stdout!.on("data", (d) => { stdout += d; });
    c.stderr!.on("data", (d) => {
      stderr += d;
      if (signalAfter && !sent && signalAfter.line.test(stderr)) { sent = true; setTimeout(() => c.kill(signalAfter.signal), signalAfter.ms); }
      onStderr?.(stderr);
    });
    c.on("close", (code) => { clearTimeout(kill); resolve({ code, stdout, stderr }); });
  });
}

const psLeft = () => execFileSync("ps", ["-A", "-o", "args="], { encoding: "utf8", maxBuffer: 8 << 20 }).split("\n").filter((l) => /^(\S*chromium\S*|\S*chrome\S*) .*--user-data-dir=\S*ab-wbm-|^Xvfb :179 /.test(l));
/** The processes of a run's folder, after a short wait for the exit of a helper that Chromium's own end still holds. */
async function leftovers(): Promise<string[]> {
  for (let i = 0; i < 20 && psLeft().length > 0; i++) await new Promise((r) => setTimeout(r, 250));
  return psLeft();
}

function setup() {
  const tmp = tempDir("ab-wbt-"), out = tempDir("ab-wbo-"), standin = join(tmp, "standin.js");
  writeFileSync(standin, STANDIN);
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, [TWIN_ENV]: DISPLAY, [WATCHER_ENV]: standin, [FIRE_ENV]: "3000", [LIMIT_ENV]: "5000" };
  return { tmp, out, standin, env, finish() { for (const d of [tmp, out]) { rmSync(d, { recursive: true, force: true }); done(d); } } };
}

test("the harness on the Linux twin: the whole run to its time limit pairs a fire and an operator take, and nothing stays", { skip: !TWIN_OK, timeout: 150_000 }, async () => {
  const s = setup();
  try {
    const r = await harness(s.env, ["run", "--minutes", "1", "--out", s.out]);
    assert.equal(r.code, 0, r.stderr);
    for (const step of STEPS) assert.ok(r.stderr.includes(`step ${step.id}. ${step.do}`), step.id);
    assert.match(r.stderr, /^watchback-mac: the page shows the count to the next take$/m);
    const j = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(j), [...RESULT_KEYS]);
    assert.deepEqual([j.ok, j.end, j.twin, j.platform, j.reason], [true, "time", true, "linux", null], r.stdout);
    assert.deepEqual(j.ready, { watch: true, input: "nsevent+cg", hadFront: true });
    assert.equal(j.fires.length, 1, "one fire in the 5 s, at 3 s");
    assert.ok(j.fires[0] >= 3000 && j.fires[0] < 3300, String(j.fires[0]));
    assert.equal(j.fireErrors, 0);
    assert.deepEqual(j.summary.takes.map((t: { kind: string }) => t.kind), ["operator", "timer"]);
    const [a, b] = j.summary.takes;
    assert.deepEqual([a.own, a.pressClass, a.pressEdge, a.pressLayer, a.pressOwner, a.pressPolicy, a.cmdMs], ["click", "dock", "up", 101, "com.apple.dock.helper", "accessory", 120]);
    assert.deepEqual([b.own, b.pressClass, b.back], [null, "test-chrome", { afterMs: 80, asks: 1 }]);
    assert.deepEqual(j.summary.counts, { timer: 1, operator: 1, kept: 1, givenBack: 1, refused: 0, fireNoTake: 0, fireAlreadyFront: 0 });
    assert.deepEqual(j.summary.fires, [{ atMs: j.fires[0], state: "taken" }]);
    assert.deepEqual(j.cleanup, { chromeLeft: false, watcherLeft: false, folderRemoved: true, profileProcs: 0 });
    assert.equal(checkResult(j, [homedir(), s.tmp, s.out]), null);
    assert.ok(!r.stdout.includes(s.tmp) && !r.stdout.includes(homedir()));
    const files = readdirSync(s.out);
    assert.equal(files.length, 1, "the result file is under --out");
    assert.equal(statSync(join(s.out, files[0])).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(join(s.out, files[0]), "utf8")), j);
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js"), [], "the harness's folder is gone");
    assert.deepEqual(await leftovers(), [], "no process of the run");
    assert.ok(!existsSync(`/tmp/.X11-unix/X${DISPLAY}`));
  } finally { s.finish(); }
});

test("the harness on the Linux twin ends at SIGTERM with its result, and nothing stays", { skip: !TWIN_OK, timeout: 150_000 }, async () => {
  const s = setup();
  try {
    const r = await harness({ ...s.env, [LIMIT_ENV]: "60000" }, ["run", "--out", s.out], { line: /step h\./, ms: 6000, signal: "SIGTERM" });
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual([j.ok, j.end], [true, "signal"], r.stdout);
    assert.deepEqual(j.cleanup, { chromeLeft: false, watcherLeft: false, folderRemoved: true, profileProcs: 0 });
    assert.ok(j.ms < 40_000, String(j.ms));
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js"), []);
    assert.deepEqual(await leftovers(), []);
  } finally { s.finish(); }
});

test("the harness refuses before it makes or starts anything: a reserved twin display, an argument, and a Linux run with no seam (exit 2)", { skip: process.platform !== "linux" }, async () => {
  const s = setup();
  try {
    for (const d of ["90", "0", "190"]) {
      const r = await harness({ ...s.env, [TWIN_ENV]: d }, ["run", "--out", s.out]);
      assert.equal(r.code, 2, d);
      assert.match(r.stderr, /reserved display/);
      assert.equal(r.stdout, "");
    }
    const bad = await harness(s.env, ["run", "--minutes", "99", "--out", s.out]);
    assert.equal(bad.code, 2);
    const off = await harness({ ...process.env, TMPDIR: s.tmp, [TWIN_ENV]: "", [WATCHER_ENV]: "" } as NodeJS.ProcessEnv, ["run", "--out", s.out]);
    const clean: NodeJS.ProcessEnv = { ...process.env, TMPDIR: s.tmp };
    for (const k of [TWIN_ENV, WATCHER_ENV, FIRE_ENV, LIMIT_ENV]) delete clean[k];
    const none = await harness(clean, ["run", "--out", s.out]);
    assert.equal(none.code, 2);
    assert.match(none.stderr, /runs on the Mac/);
    assert.ok(off.code === 2, "an empty seam is a bad one");
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js"), [], "nothing made");
    assert.deepEqual(readdirSync(s.out), []);
  } finally { s.finish(); }
});

/** NODE_OPTIONS loads it into each node process of the run, the stand-in too. */
const THROWER = `import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
if (process.argv[1]?.endsWith("/watchback-mac/harness.ts")) {
  const out = process.argv[process.argv.indexOf("--out") + 1], tmp = process.env.TMPDIR;
  const running = () => { try { return readdirSync(out).length > 0 && readdirSync(tmp).some((d) => d.startsWith("ab-wbm-") && readFileSync(join(tmp, d, "watcher.log"), "utf8").includes("watch agent=")); } catch { return false; } };
  const timer = setInterval(() => { if (running()) { clearInterval(timer); throw new TypeError("made up"); } }, 50);
  timer.unref();
}
`;

test("an uncaught error writes the result JSON with the error to the --out file, exits 1, and nothing stays", { skip: !TWIN_OK, timeout: 150_000 }, async () => {
  const s = setup();
  try {
    const thrower = join(s.tmp, "thrower.mjs");
    writeFileSync(thrower, THROWER);
    const r = await harness({ ...s.env, [LIMIT_ENV]: "60000", NODE_OPTIONS: `--import ${thrower}` }, ["run", "--out", s.out]);
    assert.equal(r.code, 1, r.stderr);
    assert.match(r.stderr, /an uncaught TypeError stopped the check/);
    const files = readdirSync(s.out);
    assert.equal(files.length, 1);
    const j = JSON.parse(readFileSync(join(s.out, files[0]), "utf8"));
    assert.deepEqual([j.ok, j.end, j.reason], [false, "error", "an uncaught TypeError stopped the check"]);
    assert.equal(checkResult(j, [homedir(), s.tmp]), null);
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js" && f !== "thrower.mjs"), []);
    assert.ok(!existsSync(`/tmp/.X11-unix/X${DISPLAY}`) && !existsSync(`/tmp/.X${DISPLAY}-lock`), "the killed Xvfb left no socket or lock file");
    assert.deepEqual(await leftovers(), []);
  } finally { s.finish(); }
});

const MADE_UP_LOCK = "    999999\n";
function removeOwnLock(lock: string): void {
  let text: string | null = null;
  try { text = readFileSync(lock, "utf8"); } catch {}
  if (text === MADE_UP_LOCK) rmSync(lock, { force: true });
}

test("the harness refuses a twin display whose lock file exists, before it makes anything (exit 2), and leaves that file", { skip: process.platform !== "linux" }, async (t) => {
  const s = setup(), lock = xLock(Number(DISPLAY));
  let made = false;
  try {
    try { writeFileSync(lock, MADE_UP_LOCK, { flag: "wx", mode: 0o600 }); made = true; } catch { t.skip(`${lock} exists: display :${DISPLAY} is in use`); return; }
    const r = await harness(s.env, ["run", "--out", s.out]);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /display :179 is in use/);
    assert.equal(r.stdout, "");
    assert.ok(existsSync(lock), "the lock file stays");
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js"), [], "nothing made");
    assert.deepEqual(readdirSync(s.out), []);
  } finally { if (made) removeOwnLock(lock); s.finish(); }
});

test("the harness refuses a twin display whose lock file came while it waited for the harness lock (exit 2), and leaves no result file", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const s = setup(), lock = xLock(Number(DISPLAY)), harnessLock = join(s.tmp, "harness.lock");
  if (existsSync(lock) || existsSync(xSocket(Number(DISPLAY)))) { s.finish(); t.skip(`display :${DISPLAY} is in use`); return; }
  const holder = spawn("python3", ["-I", "-c", "import fcntl, sys\nf = open(sys.argv[1], 'w')\nfcntl.flock(f, fcntl.LOCK_EX)\nprint('held', flush=True)\nsys.stdin.read()", harnessLock], { stdio: ["pipe", "pipe", "ignore"] });
  let made = false, waited = false, writeError: NodeJS.ErrnoException | null = null;
  try {
    await new Promise<void>((resolve, reject) => { holder.stdout!.once("data", () => resolve()); holder.once("exit", () => reject(new Error("the lock holder ended"))); });
    const r = await harness({ ...s.env, HARNESS_LOCK: harnessLock, HARNESS_GUARD_HELD: "", HARNESS_LOCK_WAIT: "30" }, ["run", "--out", s.out], undefined, (text) => {
      if (waited || !/waits for the harness lock/.test(text)) return;
      waited = true;
      try { writeFileSync(lock, MADE_UP_LOCK, { flag: "wx", mode: 0o600 }); made = true; } catch (e) { writeError = e as NodeJS.ErrnoException; }
      holder.stdin!.end();
    });
    assert.ok(waited, `the harness did not say that it waits for the harness lock:\n${r.stderr}`);
    if ((writeError as NodeJS.ErrnoException | null)?.code === "EEXIST") { t.skip(`${lock} came from another program`); return; }
    assert.equal(writeError, null);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /display :179 is in use/);
    assert.equal(r.stdout, "");
    assert.deepEqual(readdirSync(s.out), [], "no result file");
    assert.deepEqual(readdirSync(s.tmp).filter((f) => f !== "standin.js" && f !== "harness.lock"), [], "the harness's folder is gone");
    assert.ok(existsSync(lock), "the lock file stays");
  } finally {
    if (made) removeOwnLock(lock);
    holder.kill();
    s.finish();
  }
});

test("the end's ps scan waits up to 5 s for a process that holds the profile path, as a crash handler that ends late", { skip: !TWIN_OK, timeout: 150_000 }, async () => {
  const s = setup(), late = join(s.tmp, "standin-late.js");
  writeFileSync(late, STANDIN_LATE);
  try {
    const r = await harness({ ...s.env, [WATCHER_ENV]: late }, ["run", "--minutes", "1", "--out", s.out]);
    assert.equal(r.code, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.deepEqual([j.ok, j.end, j.reason], [true, "time", null], r.stdout);
    assert.deepEqual(j.cleanup, { chromeLeft: false, watcherLeft: false, folderRemoved: true, profileProcs: 0 });
    const ofRun = () => execFileSync("ps", ["-A", "-o", "args="], { encoding: "utf8", maxBuffer: 8 << 20 }).split("\n").filter((l) => l.includes(s.tmp));
    for (let i = 0; i < 20 && ofRun().length > 0; i++) await new Promise((res) => setTimeout(res, 250));
    assert.deepEqual(ofRun(), [], "no process of the run, the late one too");
  } finally { s.finish(); }
});
