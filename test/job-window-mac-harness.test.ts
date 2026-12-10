// The Mac job window check (test/live/job-window-mac/): its pure parts (parts.ts) with made-up lines and fakes, the
// sampler, the Dock read and the page recorder in fake bridges, and the harness's refusal off the Mac and its `cft`
// command. No Chrome, no Xvfb and no osascript here: the Mac run measures.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { REMOTE_SCOPE } from "../src/relay/scopes.ts";
import { jobListName } from "../src/service/stage1c.ts";
import { sitePrefs } from "../src/service/unit/unit.ts";
import type { Part } from "../src/service/link/parts.ts";
import { tempDir } from "./temp-dirs.ts";
import { pipeArgs as quietStartFlags } from "./live/quiet-start-mac/parts.ts";
import { windowSwitched } from "../src/service/unit/unit.ts";
import {
  BridgeClient, COOKIE, DOCK_JXA, EXTRA_FLAGS, FILE_BYTES, FORBIDDEN_SEGMENTS, GUARD_JXA, IOREG_ARGS, JOB_LIST, JOB_SCOPE, LIVE_WORDS, LOCAL_HOST, MAC_CHROME, PLAN, PRESENCE_IDLE_MS, READ_JS,
  RECORDER_JS, RESULT_KEYS, STEP_GAP_MS, SAMPLER_JXA, CONTROLS_HTML, MAC_RECEIVER, TIE_SLACK_MS, dangerWord, errorWord, noWindowAt, tieItem, whereOf, type Item, SITE_DOMAIN, SITE_URL, SLOW_BYTES, SLOW_CHUNK, STEP_KEYS, WORDS, agentChromeIn, chromeFlags, guardsPass, hidIdleMs, isTestBytes, liveGuard,
  modeOf, parseGuardLine, profileSafe, refusalOf, testFileOutside, usesOnly,
  answerFor, cftDownload, checkResult, cookieIn, downloadScript, downloadWord, endWord, fileBody, jobWindowArgs, majorOf, openWord, pageFacts, pageReadOf, parseArgs, parseDockLine,
  parseSampleLine, popupScript, prefsJson, progressWord, resultOf, samplerArgs, scopesBody, screenSharingIn, stateWord, stepFront, stepOut, summaryOf, urlOf,
  type Failed, type Sample, type StepFront, type StepRec,
} from "./live/job-window-mac/parts.ts";

const HARNESS = fileURLToPath(new URL("./live/job-window-mac/harness.ts", import.meta.url));
const PARTS = fileURLToPath(new URL("./live/job-window-mac/parts.ts", import.meta.url));
const MODEL = fileURLToPath(new URL("../src/relay/model.ts", import.meta.url));
const APP = "/srv/cft/chrome-mac-arm64/Google Chrome for Testing.app";

test("the arguments: run with an absolute --out, and the fallback's Chrome for Testing app; cft with its list, milestone and arch; a bad one gives its reason", () => {
  assert.deepEqual(parseArgs(["run", "--out", "/srv/out"]), { cmd: "run", chrome: null, out: "/srv/out", receiver: null });
  assert.deepEqual(parseArgs(["run", "--chrome", APP, "--out", "/srv/out"]), { cmd: "run", chrome: APP, out: "/srv/out", receiver: null });
  assert.deepEqual(parseArgs(["run", "--out", "/srv/out", "--chrome", `${APP}/`]), { cmd: "run", chrome: APP, out: "/srv/out", receiver: null });
  assert.deepEqual(parseArgs(["run", "--out", "/srv/out", "--receiver", "/srv/ce/agent/"]), { cmd: "run", chrome: null, out: "/srv/out", receiver: "/srv/ce/agent" }, "the receiver's agent/ folder of the build under test");
  for (const bad of [["run", "--out", "/x", "--receiver", "rel/agent"], ["run", "--out", "/x", "--receiver", "/srv/../agent"]]) assert.ok("error" in parseArgs(bad), JSON.stringify(bad));
  assert.deepEqual(parseArgs(["cft", "--json", "/srv/l.json", "--milestone", "158", "--arch", "arm64"]), { cmd: "cft", json: "/srv/l.json", milestone: 158, arch: "arm64" });
  for (const bad of [[], ["go"], ["run"], ["run", "--chrome", APP], ["run", "--chrome", "/Applications/Google Chrome.app", "--out", "/x"], ["run", "--chrome", "rel/Google Chrome for Testing.app", "--out", "/x"],
    ["run", "--chrome", APP, "--out", "rel"], ["run", "--chrome", APP, "--out", "/x", "--out", "/y"], ["run", "--chrome", APP, "--out", "/x", "--minutes", "3"], ["cft", "--json", "/l", "--milestone", "15", "--arch", "arm64"],
    ["cft", "--json", "/l", "--milestone", "158", "--arch", "ppc"], ["cft", "--json", "l", "--milestone", "158", "--arch", "arm64"], ["cft", "--milestone", "158", "--arch", "arm64"]])
    assert.ok("error" in parseArgs(bad), JSON.stringify(bad));
});

const LIST = (version: string, rows: { platform: string; url: string }[]) => ({ timestamp: "2026-12-08T00:00:00Z", milestones: { "158": { milestone: "158", version, revision: "1", downloads: { chrome: rows, chromedriver: [] } } } });
const zip = (v: string, p: string) => `https://storage.googleapis.com/chrome-for-testing-public/${v}/${p}/chrome-${p}.zip`;

test("the Chrome for Testing build of a milestone: its version and its zip on Google's storage for the Mac's arch; any other answer is refused", () => {
  const v = "158.0.8127.110";
  const good = LIST(v, [{ platform: "linux64", url: zip(v, "linux64") }, { platform: "mac-arm64", url: zip(v, "mac-arm64") }, { platform: "mac-x64", url: zip(v, "mac-x64") }]);
  assert.deepEqual(cftDownload(good, 158, "arm64"), { version: v, url: zip(v, "mac-arm64") });
  assert.deepEqual(cftDownload(good, 158, "x86_64"), { version: v, url: zip(v, "mac-x64") });
  for (const bad of [
    cftDownload(good, 157, "arm64"), cftDownload(null, 158, "arm64"), cftDownload({ milestones: {} }, 158, "arm64"),
    cftDownload(LIST("157.0.1.2", [{ platform: "mac-arm64", url: zip("157.0.1.2", "mac-arm64") }]), 158, "arm64"),
    cftDownload(LIST(v, [{ platform: "mac-arm64", url: "https://example.test/chrome-mac-arm64.zip" }]), 158, "arm64"),
    cftDownload(LIST(v, [{ platform: "mac-arm64", url: zip("158.0.8127.1", "mac-arm64") }]), 158, "arm64"),
    cftDownload(LIST(v, [{ platform: "linux64", url: zip(v, "linux64") }]), 158, "arm64"),
    cftDownload(LIST("158; rm", [{ platform: "mac-arm64", url: zip(v, "mac-arm64") }]), 158, "arm64"),
  ]) assert.ok("error" in bad, JSON.stringify(bad));
  assert.deepEqual([majorOf("158.0.8127.108"), majorOf("158.1"), majorOf("x"), majorOf(null)], [158, 158, null, null]);
});

test("the test Chrome: the Mac's own Google Chrome with the quiet-start check's flags, or the fallback with one more flag; its profile is never the agent Chrome's or Chrome's own", () => {
  assert.equal(modeOf({ chrome: null }), "google");
  assert.equal(modeOf({ chrome: APP }), "cft");
  assert.equal(MAC_CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
  const prof = "/var/folders/xy/T/jwm-AbC123/profile";
  const google = chromeFlags(prof, "google");
  assert.deepEqual(google, quietStartFlags(prof).filter((a) => !windowSwitched([a])), "the flags of the quiet-start check's phase B, which loaded an unpacked extension on the Mac Studio, with no window switch");
  assert.ok(windowSwitched(quietStartFlags(prof)) && !windowSwitched(google), "C11, the switches on the Mac: no --window-position and no --window-size");
  assert.deepEqual(chromeFlags(prof, "cft"), [...google, ...EXTRA_FLAGS]);
  assert.deepEqual(google.filter((f) => f.startsWith("--user-data-dir=")), [`--user-data-dir=${prof}`]);
  for (const f of ["--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-startup-window", "--use-mock-keychain"]) assert.ok(google.includes(f), f);
  assert.ok(!google.some((f) => /^--(load-extension|disable-features|headless|enable-automation)/.test(f)));
  assert.equal(FORBIDDEN_SEGMENTS.length, 3);
  assert.ok(profileSafe([prof, `/private${prof}`]));
  assert.ok(profileSafe(["/srv/seat/Library/Application Support/Google/Chrome Beta/x"]), "another folder whose name only starts the same");
  for (const home of ["/srv/seat", "/opt/other", "/var/root"]) {
    const agent = `${home}/.local/share/agentwatch-browser`, gc = `${home}/Library/Application Support/Google`;
    for (const bad of [[`${agent}/profile`], [agent], [agent.toUpperCase()], [prof, `${agent}/profile`], [`${gc}/Chrome`], [`${gc}/Chrome/Default`], [`${gc}/chrome for testing/x`], [`/var/folders/..${agent}`]])
      assert.ok(!profileSafe(bad), `any home: ${JSON.stringify(bad)}`);
  }
  for (const bad of [[], ["rel/profile"]]) assert.ok(!profileSafe(bad), JSON.stringify(bad));
  const agent = "/srv/seat/.local/share/agentwatch-browser";
  const cmd = (dirs: string[]) => [MAC_CHROME, ...dirs.map((d) => `--user-data-dir=${d}`), "--no-first-run", "--no-startup-window"].join(" ");
  assert.ok(usesOnly(cmd([prof]), prof));
  for (const c of [cmd([]), cmd([prof, `${agent}/profile`]), cmd([`${agent}/profile`]), cmd([`${prof}x`])]) assert.ok(!usesOnly(c, prof), c);
});

test("the agent Chrome's guard: a process on a profile in an agent Chrome's state folder, in any home and case, main or helper; the service's own process and the harness are none", () => {
  const row = (pid: number, command: string) => ({ pid, command });
  assert.ok(agentChromeIn([row(10, `${MAC_CHROME} --user-data-dir=/srv/seat/.local/share/agentwatch-browser/profile --no-first-run`)]));
  assert.ok(agentChromeIn([row(10, `${MAC_CHROME} --user-data-dir=/opt/OTHER/.Local/Share/AgentWatch-Browser/profile-jobs --no-first-run`)]), "another home, another case");
  assert.ok(agentChromeIn([row(11, `${MAC_CHROME} Helper (Renderer) --type=renderer --user-data-dir=/var/root/.local/share/agentwatch-browser/p`)]), "a helper too");
  assert.ok(!agentChromeIn([row(12, "node agent-browser.js service --state-dir /srv/seat/.local/share/agentwatch-browser")]), "the service's state folder in no --user-data-dir");
  assert.ok(!agentChromeIn([row(13, `${MAC_CHROME} --user-data-dir=/var/folders/x/T/jwm-1/profile --no-first-run`)]));
  assert.ok(!agentChromeIn([row(14, `${MAC_CHROME} --user-data-dir=/srv/seat/.local/share/agentwatch-browser-old/p`)]), "a whole folder name only");
  assert.ok(!agentChromeIn([row(15, `node harness.ts --user-data-dir=/srv/seat/.local/share/agentwatch-browser/p`)], 15), "the harness itself");
  assert.ok(!agentChromeIn([]));
});

test("the presence read: the HID idle time from ioreg's text (ns to ms, the least of several), read only; a person at the Mac fails the guard under 60 s", () => {
  assert.deepEqual(IOREG_ARGS, ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"]);
  const text = '+-o IOHIDSystem  <class IOHIDSystem, id 0x100000abc, registered, matched, active, busy 0 (0 ms), retain 30>\n    {\n      "HIDIdleTime" = 125000000000\n    }\n';
  assert.equal(hidIdleMs(text), 125_000);
  assert.equal(hidIdleMs(`${text}${text.replace("125000000000", "2500000000")}`), 2500);
  for (const bad of [null, "", '"HIDIdleTime" = x', '"HIDIdleTime" = -5', "x".repeat((1 << 20) + 1)]) assert.equal(hidIdleMs(bad), null, String(bad).slice(0, 30));
  assert.equal(PRESENCE_IDLE_MS, 60_000);
});

test("the guards read again before each step: the first that fails gives its word, a read that fails fails its guard", () => {
  const ok: Parameters<typeof liveGuard>[0] = { netstat: "Proto Recv-Q\n", lock: { console: true, locked: false }, rows: [{ pid: 1, command: "/sbin/launchd" }], idleMs: 120_000, self: 99 };
  assert.equal(liveGuard(ok), null);
  const est = "tcp4       0      0  192.168.1.5.5900       192.168.1.9.51234      ESTABLISHED\n";
  const cases: [Partial<Parameters<typeof liveGuard>[0]>, string][] = [
    [{ netstat: null }, "netstat-unreadable"], [{ netstat: est }, "screen-sharing"], [{ lock: null }, "lock-unreadable"], [{ lock: { console: true, locked: null } }, "lock-unreadable"],
    [{ lock: { console: true, locked: true } }, "screen-locked"], [{ lock: { console: false, locked: false } }, "not-on-console"], [{ rows: null }, "ps-unreadable"],
    [{ rows: [{ pid: 7, command: `${MAC_CHROME} --user-data-dir=/opt/o/.local/share/agentwatch-browser/profile` }] }, "agent-chrome-running"], [{ idleMs: null }, "idle-unreadable"],
    [{ idleMs: 59_999 }, "person-present"], [{ netstat: est, idleMs: 0 }, "screen-sharing"],
  ];
  for (const [change, word] of cases) assert.equal(liveGuard({ ...ok, ...change }), word, JSON.stringify(change));
  assert.equal(liveGuard({ ...ok, idleMs: 60_000 }), null);
  for (const w of LIVE_WORDS) assert.ok(WORDS.includes(w), w);
});

test("a test download outside the test folder: by the harness's name prefix, or an Unconfirmed partial with a test download's bytes, made during the run", () => {
  const start = 1_800_000_000_000;
  assert.ok(isTestBytes(fileBody()));
  assert.ok(isTestBytes(fileBody().subarray(0, 1000)), "a partial of the file");
  const slow = Buffer.concat([fileBody(SLOW_CHUNK), fileBody(SLOW_CHUNK), fileBody(100)]);
  assert.ok(isTestBytes(slow), "a partial of the slow download's chunks");
  for (const bad of [Buffer.alloc(0), Buffer.from("a page of the operator"), Buffer.concat([fileBody(SLOW_CHUNK), Buffer.from("x")])]) assert.ok(!isTestBytes(bad), bad.subarray(0, 20).toString());
  const never = () => { throw new Error("no read needed"); };
  assert.ok(testFileOutside("jwm-test.txt", start + 5, start, never));
  assert.ok(testFileOutside("jwm-slow.txt.crdownload", start + 5, start, never));
  assert.ok(testFileOutside("Unconfirmed 123456.crdownload", start + 5, start, () => slow));
  assert.ok(!testFileOutside("Unconfirmed 123456.crdownload", start + 5, start, () => Buffer.from("other bytes")));
  assert.ok(!testFileOutside("Unconfirmed 123456.crdownload", start + 5, start, () => null));
  assert.ok(!testFileOutside("jwm-test.txt", start - 1, start, never), "a file older than the run is not the run's");
  assert.ok(!testFileOutside("report.pdf", start + 5, start, never), "another name is never read");
  assert.ok(!testFileOutside("Unconfirmed 1.crdownload.txt", start + 5, start, never));
});

test("the main path is refused (exit 3) when Google Chrome started but did not load the receiver or gave it no incognito access; the guards of each mode", () => {
  assert.equal(refusalOf("cft", { started: true, loaded: false }), null, "the fallback has no fallback");
  assert.equal(refusalOf("google", { started: false, loaded: false }), null, "no start: an error, not a refusal");
  assert.match(refusalOf("google", { started: true, loaded: false })!, /^google-chrome-refused: Google Chrome did not load the receiver/);
  assert.match(refusalOf("google", { started: true, loaded: true, incognitoAsked: true, incognito: "none" })!, /^google-chrome-refused: .* no incognito access/);
  assert.match(refusalOf("google", { started: true, loaded: true, incognitoAsked: true, incognito: null })!, /no incognito access/);
  assert.equal(refusalOf("google", { started: true, loaded: true, incognitoAsked: false, incognito: null }), null, "the link failed before the ask: not Chrome's refusal");
  for (const incognito of ["load", "page"]) assert.equal(refusalOf("google", { started: true, loaded: true, incognitoAsked: true, incognito }), null);
  const good = { mode: "google", aqua: true, screenSharing: false, agentChromeRuns: false, personPresent: false, chromeForTesting: null, quarantined: null, sameMajor: null, testProfileSafe: true, onConsole: true, locked: false,
    noAppNap: false, testProfileUsed: true, idMatch: true, incognito: "load", receiverJob: true, receiverMac: true, windowSwitches: false, linked: true, scopesRefused: 0, agentChromeAfter: false };
  assert.ok(guardsPass(good, "google"));
  assert.ok(!guardsPass(good, "cft"), "the fallback needs its app's guards");
  assert.ok(guardsPass({ ...good, mode: "cft", chromeForTesting: true, quarantined: false, sameMajor: true }, "cft"));
  for (const [k, v] of [["aqua", null], ["screenSharing", true], ["agentChromeRuns", null], ["personPresent", true], ["personPresent", null], ["testProfileSafe", false], ["testProfileUsed", null], ["locked", null], ["onConsole", null], ["idMatch", false],
    ["incognito", "none"], ["receiverJob", false], ["receiverMac", false], ["windowSwitches", true], ["windowSwitches", null], ["linked", null], ["scopesRefused", 1]] as const)
    assert.ok(!guardsPass({ ...good, [k]: v }, "google"), `${k}: ${v}`);
});

test("the step plan: the brief's steps 1 to 7 in order, four job windows (one of information only), each opened first and ended last, the popups by real clicks, the end during a download last", () => {
  assert.deepEqual(PLAN.map((s) => s.id), ["start", "open", "local", "site", "back", "download", "downloadBlob", "end", "openA2", "endA2", "open2", "popupTab", "popupWindow", "popupBlank", "popupLink",
    "popupForm", "popupFocus", "end2", "open3", "endDownload", "stop"]);
  assert.equal(new Set(PLAN.map((s) => s.id)).size, PLAN.length);
  assert.deepEqual([...new Set(PLAN.map((s) => s.brief))].sort(), [1, 2, 3, 4, 5, 6, 7], "every step of the brief");
  assert.deepEqual([PLAN[0].kind, PLAN.at(-1)!.kind], ["start", "stop"]);
  for (const j of [1, 2, 3, 4] as const) {
    const mine = PLAN.filter((s) => s.job === j);
    assert.equal(mine[0].kind, "open", `job ${j} opens first`);
    assert.ok(["end", "endDownload"].includes(mine.at(-1)!.kind), `job ${j} ends last`);
    assert.equal(mine.filter((s) => s.kind === "open").length, 1);
    const at = PLAN.indexOf(mine[0]);
    assert.deepEqual(PLAN.slice(at, at + mine.length), mine, `job ${j}'s steps go together`);
  }
  assert.deepEqual(PLAN.filter((s) => s.kind === "open").map((s) => s.shape), ["A", "A2", "A", "A"], "shape A everywhere; A2 only in the job of information");
  assert.deepEqual(PLAN.filter((s) => s.info).map((s) => s.id), ["openA2", "endA2"]);
  assert.equal(PLAN.find((s) => s.id === "end")!.job, 1, "step 6: the end of the job that holds Chrome's only window");
  assert.equal(PLAN.filter((s) => s.job !== null).at(-1)!.kind, "endDownload", "a window that the download's dialog keeps cannot refuse a later job window");
  assert.ok(PLAN.findIndex((s) => s.kind === "popup") > PLAN.findIndex((s) => s.id === "end"), "the popups after job 1");
  const controls = PLAN.filter((s) => s.kind === "popup").map((s) => s.control);
  assert.deepEqual(controls, ["openTab", "openWindow", "openBlank", "blankLink", "getFormButton", "focusButton"]);
  for (const c of controls) assert.ok(CONTROLS_HTML.includes(`id="${c}"`), `the local page has ${c}`);
  for (const s of PLAN.filter((x) => x.url === "site")) assert.equal(s.kind, "site");
});

test("the URLs: the local pages on the check's own host, and the site's home page only; no profile link anywhere in the harness", () => {
  assert.equal(urlOf("site", 4242), "https://www.linkedin.com/");
  assert.equal(SITE_URL, "https://www.linkedin.com/");
  for (const k of ["local", "popup", "file", "slow"] as const) assert.match(urlOf(k, 4242), /^http:\/\/jw\.localhost:4242\/(page|popup|file|slow)$/);
  assert.equal(whereOf(4242), "http://jw.localhost:4242/file?blank=1", "the blank window's address: the test file");
  const urls = PLAN.filter((s) => s.url !== null).map((s) => new URL(urlOf(s.url!, 4242)));
  assert.deepEqual([...new Set(urls.map((u) => u.hostname))].sort(), ["jw.localhost", "www.linkedin.com"]);
  for (const u of urls.filter((x) => x.hostname !== LOCAL_HOST)) assert.deepEqual([u.pathname, u.search, u.hash], ["/", "", ""]);
  for (const file of [PARTS, HARNESS]) {
    const text = readFileSync(file, "utf8");
    for (const s of ["/in/", ...["/in", "/pub", "/feed", "/login", "/checkpoint"].map((x) => SITE_DOMAIN + x)]) assert.ok(!text.includes(s), `${file}: ${s}`);
  }
});

test("the job's list and window are the service's: the scope's list name, a remote scope, and the model's windows.create of a job window on a Mac", () => {
  assert.equal(JOB_LIST, jobListName(JOB_SCOPE));
  assert.match(JOB_SCOPE, REMOTE_SCOPE);
  assert.ok(JOB_SCOPE.startsWith("jobs/"));
  assert.deepEqual(scopesBody(), { lists: { [JOB_LIST]: ["jw.localhost", "linkedin.com"] }, scopes: { [JOB_SCOPE]: JOB_LIST }, default: null, operator: "*" });
  assert.deepEqual(jobWindowArgs(), [{ url: "about:blank", incognito: true, state: "minimized" }, JOB_SCOPE, "job"], "shape A: no window switch, no focused");
  assert.deepEqual(jobWindowArgs("A2"), [{ url: "about:blank", incognito: true, focused: false, state: "minimized" }, JOB_SCOPE, "job"]);
  assert.ok(readFileSync(MODEL, "utf8").includes(': focusFree ? { url: "about:blank", incognito: true, state: "minimized" } : { url: "about:blank", incognito: true, focused: false, state: "minimized" };'),
    "the model's job window on the Mac: when it changes, the check changes with it");
  assert.equal(MAC_RECEIVER, "0.3.25");
  // Version 3: the service's own keys of a Mac Chrome's profile (sitePrefs), with the check's folder for Chrome's downloads.
  const prefs = JSON.parse(prefsJson("/srv/t/downloads"));
  assert.deepEqual(prefs, sitePrefs({ extensions: { ui: { developer_mode: true } } }, "/srv/t/downloads"));
  assert.deepEqual([prefs.extensions, prefs.download], [{ ui: { developer_mode: true } }, { default_directory: "/srv/t/downloads", prompt_for_download: false, directory_upgrade: true }]);
});

test("the sampler reads the front app's pid, each window's owner pid and layer, and the session's console and lock flags only: no name, no input, no activation", () => {
  assert.doesNotMatch(SAMPLER_JXA, /kCGWindowName|kCGWindowOwnerName|System Events|Application\(|activate|CGEventPost|CGEventTap|AXUIElement|doShellScript|defaults|hide/);
  for (const s of ['valueForKey("kCGWindowOwnerPID")', 'valueForKey("kCGWindowLayer")', "CGWindowListCopyWindowInfo(17, 0)", "CGSessionCopyCurrentDictionary()", "frontmostApplication", "beginActivityWithOptionsReason"])
    assert.ok(SAMPLER_JXA.includes(s), s);
  const a = samplerArgs(4242, 600_000);
  assert.deepEqual(a, ["-l", "JavaScript", "-e", SAMPLER_JXA, "4242", "600000"]);
  for (const bad of [0, -1, 1.5, 10_000_000]) assert.throws(() => samplerArgs(bad), /harness's pid/, String(bad));
});

type FakeWindow = { pid: number; layer: number; on?: boolean };
const NIL = { isNil: () => true };
/** A fake window list of the JXA bridge: KVC arrays of the keys that the scripts may read, or a loop by index. */
function windowList(ws: FakeWindow[], o: { strings: boolean; kvc: boolean; keys: Set<string> }) {
  const v = (n: number) => (o.strings ? String(n) : n);
  const field = (w: FakeWindow, k: string) => {
    o.keys.add(k);
    if (k === "kCGWindowOwnerPID") return v(w.pid);
    if (k === "kCGWindowLayer") return v(w.layer);
    if (k === "kCGWindowIsOnscreen") return w.on === false ? null : true;
    throw new Error(`a window key that the scripts may not read: ${k}`);
  };
  return {
    isNil: () => false,
    get count() { return v(ws.length); },
    valueForKey: (k: string) => { if (!o.kvc) throw new Error("bridge: no such selector"); return ws.map((w) => field(w, k)); },
    objectAtIndex: (i: number) => ({ objectForKey: (k: string) => ({ js: field(ws[i], k) }) }),
  };
}
const objc = ($: object, imports: Record<string, Record<string, unknown>>) => ({
  import: (name: string) => Object.assign($, imports[name] ?? {}),
  castRefToObject: (o: unknown) => o,
  deepUnwrap: (o: unknown) => (o && typeof o === "object" && "js" in o ? (o as { js: unknown }).js : o),
  unwrap: (o: { js?: unknown }) => o?.js,
});

/** The sampler in a fake JXA bridge, as test/quiet-start-mac-harness.test.ts's: time moves only when it spins the run loop or sleeps. */
function samplerRun(argv: string[], p: { front: (ms: number) => number | null; windows?: (ms: number) => FakeWindow[] | null; strings?: boolean; kvc?: boolean; nap?: boolean; ppid?: (ms: number) => number; session?: Record<string, unknown> }) {
  const T0 = 1_800_000_000_000;
  let clock = T0;
  const out: string[] = [], keys = new Set<string>();
  const v = (n: number) => (p.strings ? String(n) : n);
  let asked: unknown[] | null = null;
  const $ = Object.assign((text: string) => ({ dataUsingEncoding: () => ({ text }) }), {
    NSUTF8StringEncoding: 4,
    NSFileHandle: { fileHandleWithStandardOutput: { writeData: (d: { text: string }) => { out.push(d.text); } } },
    NSWorkspace: { sharedWorkspace: { get frontmostApplication() { const pid = p.front(clock - T0); return pid === null ? NIL : { isNil: () => false, processIdentifier: v(pid) }; } } },
    NSRunLoop: { currentRunLoop: { runUntilDate: (d: { seconds: number }) => { clock += Math.round(d.seconds * 1000); } } },
    NSThread: { sleepForTimeInterval: (seconds: number) => { clock += Math.round(seconds * 1000); } },
    NSDate: { dateWithTimeIntervalSinceNow: (seconds: number) => ({ seconds }) },
    ...(p.nap === false ? {} : { NSProcessInfo: { processInfo: { beginActivityWithOptionsReason: (...a: unknown[]) => { asked = a; return { isNil: () => false }; } } } }),
  });
  const imports = {
    CoreGraphics: {
      CGWindowListCopyWindowInfo: (opts: number, id: number) => { assert.deepEqual([opts, id], [17, 0], "on-screen only, no desktop elements"); const ws = (p.windows ?? (() => []))(clock - T0); return ws === null ? NIL : windowList(ws, { strings: !!p.strings, kvc: p.kvc !== false, keys }); },
      CGSessionCopyCurrentDictionary: () => ({ isNil: () => false, objectForKey: (k: string) => (k in (p.session ?? {}) ? { js: (p.session ?? {})[k] } : NIL) }),
    },
    unistd: { getppid: () => (p.ppid ?? (() => 4242))(clock - T0) },
  };
  class FakeDate extends Date {
    constructor(...a: []) { super(...((a.length ? a : [clock]) as [number])); }
    static now() { return clock; }
  }
  const ctx = vm.createContext({ $, ObjC: objc($, imports), Date: FakeDate });
  vm.runInContext(SAMPLER_JXA, ctx);
  (ctx as { run: (a: string[]) => unknown }).run(argv);
  const lines = out.join("").split("\n").filter(Boolean);
  return { T0, lines, samples: lines.map(parseSampleLine), keys, asked: asked as unknown[] | null };
}

test("the sampler in a fake JXA bridge: the front every 5 ms, the window rows with their other layers every 100 ms, change-only lines, a beat every 250 ms, its end", () => {
  // Front to back: the front app's window, a dialog of the test Chrome (layer 8), the menu bar (layer 25), the test Chrome's minimized window is off the list.
  const wins = (ms: number): FakeWindow[] => ms < 400 ? [{ pid: 100, layer: 0 }, { pid: 50, layer: 25 }] : [{ pid: 700, layer: 8 }, { pid: 100, layer: 0 }, { pid: 50, layer: 25 }];
  for (const form of [{ strings: false, kvc: true, how: "kvc" }, { strings: true, kvc: true, how: "kvc" }, { strings: true, kvc: false, how: "loop" }]) {
    const label = JSON.stringify(form);
    const r = samplerRun(["4242", "1000"], { front: (ms) => (ms < 612 ? 100 : 700), windows: wins, strings: form.strings, kvc: form.kvc, session: { kCGSSessionOnConsoleKey: form.strings ? "1" : true } });
    const at = (l: string) => Number(l.split(" ")[1]) - r.T0;
    assert.equal(r.lines[0].replace(/^R \d+/, "R"), `R win=${form.how} ppid=yes console=yes locked=no nap=yes`, label);
    assert.match(r.lines.map((l) => l[0]).join(""), /^RFW[BWF]*E$/, label);
    assert.deepEqual(r.lines.filter((l) => l[0] === "W").map((l) => l.split(" ")[2]), ["100:1:0:0,50:0:-:1", "700:0:-:1,100:1:0:0,50:0:-:1"], `${label}: the other layers per pid`);
    const fs = r.lines.filter((l) => l[0] === "F");
    assert.deepEqual(fs.map((l) => l.split(" ")[2]), ["100", "700"], label);
    assert.ok(at(fs[1]) >= 612 && at(fs[1]) < 618, `${label}: the front read every 5 ms`);
    const ws = r.lines.filter((l) => l[0] === "W");
    assert.ok(at(ws[1]) >= 400 && at(ws[1]) < 500, `${label}: a window read every 100 ms`);
    assert.deepEqual(r.lines.filter((l) => l[0] === "B").map(at), [250, 500, 750], `${label}: a beat every 250 ms`);
    assert.match(r.lines.at(-1)!, /^E \d+ limit$/);
    assert.ok(r.samples.every((x) => x !== null), `${label}: every line parses`);
    assert.deepEqual([...r.keys].sort(), ["kCGWindowLayer", "kCGWindowOwnerPID"], `${label}: no other key of a window`);
    assert.deepEqual(r.asked, [0xFF00EFFFFF, "agent-browser job window check"], "a latency-critical activity, idle sleep allowed");
    const f = stepFront(r.samples as Sample[], r.T0 + 100, r.T0 + 700, 700);
    assert.deepEqual([f.sampled, f.windowsKnown, f.agentTakes, f.took, f.windows, f.otherWindows, f.testChromeInFront], [true, true, 1, true, 0, 1, true], label);
  }
  const noNap = samplerRun(["4242", "300"], { front: () => 100, nap: false });
  assert.match(noNap.lines[0], / nap=no$/, "an activity that fails leaves the sampler running");
  assert.match(noNap.lines.at(-1)!, /^E \d+ limit$/);
  const gone = samplerRun(["4242", "5000"], { front: () => 100, ppid: (ms) => (ms < 300 ? 4242 : 1) });
  assert.match(gone.lines.at(-1)!, /^E \d+ parent-gone$/);
  const locked = samplerRun(["4242", "300"], { front: () => 100, session: { kCGSSessionOnConsoleKey: false, CGSSessionScreenIsLocked: "1" } });
  assert.match(locked.lines[0], / console=no locked=yes nap=yes$/);
  for (const bad of [["4242"], ["0", "1000"], ["4242", "x"]]) assert.match(samplerRun(bad, { front: () => 100 }).lines.join(), /^E \d+ usage$/, JSON.stringify(bad));
});

test("the sampler's lines: ready, front, windows with other layers, beats and end; another form is no sample", () => {
  assert.deepEqual(parseSampleLine("R 1800000000000 win=kvc ppid=yes console=yes locked=no nap=yes"), { kind: "R", t: 1_800_000_000_000, win: "kvc", ppid: true, console: true, locked: false, nap: true });
  assert.deepEqual(parseSampleLine("R 1800000000000 win=no ppid=no console=unknown locked=unknown nap=no"), { kind: "R", t: 1_800_000_000_000, win: "no", ppid: false, console: null, locked: null, nap: false });
  assert.deepEqual(parseSampleLine("F 1800000000005 501"), { kind: "F", t: 1_800_000_000_005, pid: 501 });
  assert.deepEqual(parseSampleLine("W 1800000000100 501:2:0:0,700:0:-:1"), { kind: "W", t: 1_800_000_000_100, rows: [{ pid: 501, count: 2, first: 0, other: 0 }, { pid: 700, count: 0, first: null, other: 1 }] });
  assert.deepEqual(parseSampleLine("W 1800000000100 -"), { kind: "W", t: 1_800_000_000_100, rows: [] });
  assert.deepEqual(parseSampleLine("W 1800000000100 ?"), { kind: "W", t: 1_800_000_000_100, rows: null });
  assert.deepEqual(parseSampleLine("B 1800000000250"), { kind: "B", t: 1_800_000_000_250 });
  assert.deepEqual(parseSampleLine("E 1800000000100 limit"), { kind: "E", t: 1_800_000_000_100, why: "limit" });
  for (const bad of ["", "R 1800000000000 win=kvc ppid=yes console=yes locked=no", "R 1800000000000 win=kvc ppid=yes console=yes locked=no nap=maybe", "W 1800000000100 501:2:0",
    "W 1800000000100 501:2:0:0,", "W 1800000000100 501:2:x:0", "F 1800000000025 x", "E 1800000000100 Error: /x", "X 1800000000000 1"])
    assert.equal(parseSampleLine(bad), null, JSON.stringify(bad));
});

const T = 1_800_000_000_000;
const F = (ms: number, pid: number): Sample => ({ kind: "F", t: T + ms, pid });
const W = (ms: number, rows: [number, number, number | null, number][] | null): Sample => ({ kind: "W", t: T + ms, rows: rows === null ? null : rows.map(([pid, count, first, other]) => ({ pid, count, first, other })) });
const beats = (a: number, b: number): Sample[] => { const out: Sample[] = []; for (let ms = a; ms <= b; ms += 250) out.push({ kind: "B", t: T + ms }); return out; };
const pick = (f: StepFront, ...k: (keyof StepFront)[]) => k.map((x) => f[x]);

test("a step's front facts: the front's changes and the test Chrome's takes, its time in front, its windows on the screen and whether one was in front", () => {
  const quiet = [F(-500, 100), W(-500, [[100, 1, 0, 0], [700, 0, null, 0]]), ...beats(-500, 2250)];
  assert.deepEqual(stepFront(quiet, T, T + 2000, 700), { sampled: true, maxGapMs: 250, frontAtStart: "other", frontChanges: 0, agentTakes: 0, took: false, inFrontMs: 0, windowsKnown: true, windows: 0, otherWindows: 0, testChromeInFront: false });
  const take = [...quiet, F(600, 700), W(650, [[700, 1, 0, 0], [100, 1, 1, 0]]), F(900, 100), W(950, [[100, 1, 0, 0], [700, 1, 1, 0]])];
  assert.deepEqual(pick(stepFront(take, T, T + 2000, 700), "frontChanges", "agentTakes", "took", "inFrontMs", "windows", "testChromeInFront"), [2, 1, true, 300, 1, true]);
  const behind = [...quiet, W(650, [[100, 1, 0, 0], [700, 1, 1, 0]])];
  assert.deepEqual(pick(stepFront(behind, T, T + 2000, 700), "took", "windows", "testChromeInFront"), [false, 1, false], "a window on the screen behind the front app's: not in front");
  const dialog = [...quiet, W(650, [[700, 0, null, 1], [100, 1, 0, 0]])];
  assert.deepEqual(pick(stepFront(dialog, T, T + 2000, 700), "windows", "otherWindows", "testChromeInFront"), [0, 1, true], "a window of another layer (a dialog) is in front of the normal windows");
  const already = stepFront([F(-10, 700), W(-10, []), ...beats(0, 1250), F(300, 100), F(600, 700)], T, T + 1000, 700);
  assert.deepEqual(pick(already, "frontAtStart", "took", "agentTakes", "inFrontMs"), ["test", null, 1, 700], "already in front at the start: no take can be told; the later take counts");
  assert.deepEqual(pick(stepFront(take, T, T + 2000, null), "took", "windows", "testChromeInFront"), [null, null, null], "no test pid: nothing of it can be told");
  const gap = stepFront([F(-500, 100), W(-500, []), ...beats(-500, 250), ...beats(2000, 2500)], T, T + 2000, 700);
  assert.deepEqual(pick(gap, "sampled", "maxGapMs", "took"), [false, 1750, null], `a gap over ${STEP_GAP_MS} ms`);
  const blocked = stepFront([F(-500, 100), W(-500, []), ...beats(-500, 500), ...beats(1700, 2500)], T, T + 2000, 700);
  assert.deepEqual(pick(blocked, "sampled", "maxGapMs"), [true, 1200], "the first run's blocked loops (up to 1199 ms) still count as sampled");
  assert.deepEqual(pick(stepFront([F(-500, 100), W(-500, []), ...beats(-500, 1000)], T, T + 2000, 700), "sampled", "maxGapMs"), [false, null], "the sampler ended inside the step");
  const failed = stepFront([...quiet, W(300, null)], T, T + 2000, 700);
  assert.deepEqual(pick(failed, "windowsKnown", "windows", "testChromeInFront"), [false, null, null], "a failed window read: no window facts");
});

test("the Dock read: the test Chrome's activation policy, hidden and active flags, its windows on and off the screen, and the Dock's minimize setting; no input, no Accessibility", () => {
  assert.doesNotMatch(DOCK_JXA, /kCGWindowName|kCGWindowOwnerName|System Events|Application\(|activate\(|CGEventPost|AXUIElement|doShellScript|setObject|setBool|write/);
  for (const s of ["CGWindowListCopyWindowInfo(16, 0)", '"kCGWindowIsOnscreen"', 'initWithSuiteName("com.apple.dock")', '"minimize-to-application"', "activationPolicy"]) assert.ok(DOCK_JXA.includes(s), s);
  const dockRun = (argv: string[], o: { app?: Record<string, unknown> | null; ws?: FakeWindow[]; mta?: unknown; strings?: boolean }) => {
    const keys = new Set<string>();
    const $: Record<string, unknown> = {
      NSRunningApplication: { runningApplicationWithProcessIdentifier: () => (o.app === null ? NIL : { isNil: () => false, isTerminated: false, ...o.app }) },
      NSUserDefaults: { alloc: { initWithSuiteName: (n: string) => { assert.equal(n, "com.apple.dock"); return { isNil: () => false, objectForKey: (k: string) => (k === "minimize-to-application" && o.mta !== undefined ? { js: o.mta } : NIL) }; } } },
    };
    const imports = { CoreGraphics: { CGWindowListCopyWindowInfo: (opts: number) => { assert.equal(opts, 16, "all windows, no desktop elements"); return windowList(o.ws ?? [], { strings: !!o.strings, kvc: true, keys }); } } };
    const ctx = vm.createContext({ $, ObjC: objc($, imports) });
    vm.runInContext(DOCK_JXA, ctx);
    return { line: (ctx as { run: (a: string[]) => string }).run(argv), keys };
  };
  const ws: FakeWindow[] = [{ pid: 700, layer: 0, on: false }, { pid: 700, layer: 0, on: false }, { pid: 700, layer: 25 }, { pid: 100, layer: 0 }, { pid: 700, layer: 0 }];
  const r = dockRun(["700"], { app: { activationPolicy: "0", isHidden: false, isActive: "0" }, ws, strings: true });
  assert.equal(r.line, "D policy=regular hidden=no active=no on=1 off=2 mta=no");
  assert.deepEqual([...r.keys].sort(), ["kCGWindowIsOnscreen", "kCGWindowLayer", "kCGWindowOwnerPID"]);
  assert.deepEqual(parseDockLine(r.line), { icon: true, policy: "regular", hidden: false, active: false, onScreen: 1, offScreen: 2, minimizeToApp: false });
  assert.equal(dockRun(["700"], { app: { activationPolicy: 1, isHidden: true, isActive: true }, mta: true }).line, "D policy=accessory hidden=yes active=yes on=0 off=0 mta=yes");
  assert.match(dockRun(["700"], { app: null }).line, /^D policy=gone hidden=unknown active=unknown /);
  assert.equal(dockRun(["x"], {}).line, "D usage");
  assert.deepEqual(parseDockLine("D policy=gone hidden=unknown active=unknown on=? off=? mta=unknown"), { icon: null, policy: "gone", hidden: null, active: null, onScreen: null, offScreen: null, minimizeToApp: null });
  for (const bad of [null, "", "D usage", "D policy=other hidden=no active=no on=0 off=0 mta=no", "D policy=regular hidden=no active=no on=0 off=0"]) assert.equal(parseDockLine(bad), null, String(bad));
});

test("the lock read during the run: the session's console and lock flags only, as the sampler reads them at its start", () => {
  assert.doesNotMatch(GUARD_JXA, /kCGWindow|System Events|Application\(|activate|CGEventPost|AXUIElement|doShellScript|write/);
  const lockRun = (session: Record<string, unknown> | null | "throw") => {
    const $ = { CGSessionCopyCurrentDictionary: () => { if (session === "throw") throw new Error("x"); return session === null ? NIL : { isNil: () => false, objectForKey: (k: string) => (k in session ? { js: session[k] } : NIL) }; } };
    const ctx = vm.createContext({ $, ObjC: objc($, {}) });
    vm.runInContext(GUARD_JXA, ctx);
    return (ctx as { run: (a: string[]) => string }).run([]);
  };
  assert.equal(lockRun({ kCGSSessionOnConsoleKey: "1" }), "G console=yes locked=no");
  assert.equal(lockRun({ kCGSSessionOnConsoleKey: true, CGSSessionScreenIsLocked: 1 }), "G console=yes locked=yes");
  assert.equal(lockRun(null), "G console=unknown locked=unknown");
  assert.equal(lockRun("throw"), "G console=unknown locked=unknown");
  assert.deepEqual(parseGuardLine("G console=yes locked=no\n"), { console: true, locked: false });
  assert.deepEqual(parseGuardLine("G console=unknown locked=yes"), { console: null, locked: true });
  for (const bad of [null, "", "G console=yes", "D usage"]) assert.equal(parseGuardLine(bad), null, String(bad));
});

test("the page recorder counts the window's own focus and blur, the visibility changes, and its focus and visibility samples; a read takes them and gives the status, no URL", () => {
  const listeners: Record<string, ((e: { target: unknown }) => void)[]> = {}, docListeners: Record<string, (() => void)[]> = {};
  let tick: (() => void) | null = null, focused = false, visibility = "hidden";
  const sandbox: Record<string, unknown> = {
    addEventListener: (type: string, f: (e: { target: unknown }) => void) => { (listeners[type] ??= []).push(f); },
    document: { addEventListener: (type: string, f: () => void) => { (docListeners[type] ??= []).push(f); }, hasFocus: () => focused, get visibilityState() { return visibility; }, readyState: "complete" },
    setInterval: (f: () => void, ms: number) => { assert.equal(ms, 100); tick = f; return 1; },
    performance: { getEntriesByType: (t: string) => (t === "navigation" ? [{ responseStatus: 200, name: "http://jw.localhost/page" }] : []) },
  };
  const ctx = vm.createContext(sandbox);
  const win = vm.runInContext("globalThis.window = globalThis", ctx);
  vm.runInContext(RECORDER_JS, ctx);
  vm.runInContext(RECORDER_JS, ctx);
  assert.equal(listeners.focus.length, 1, "a second run adds nothing");
  for (let i = 0; i < 3; i++) tick!();
  focused = true; visibility = "visible";
  listeners.focus[0]({ target: win });
  listeners.focus[0]({ target: {} });
  listeners.blur[0]({ target: win });
  docListeners.visibilitychange[0]();
  tick!();
  const read = vm.runInContext(READ_JS, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(read)), { focus: 1, blur: 1, vis: 1, samples: 5, focused: 1, visible: 1, status: 200, loaded: true }, "an element's focus does not count; no URL in the read");
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext(READ_JS, ctx))), { focus: 0, blur: 0, vis: 0, samples: 0, focused: 0, visible: 0, status: 200, loaded: true }, "a read starts the counts again");
  assert.equal(vm.runInContext(READ_JS, vm.createContext({})), null, "no recorder: no read");
  const p = pageReadOf({ focus: 1, blur: 1, vis: 1, samples: 5, focused: 1, visible: 1, status: 200, loaded: true })!;
  assert.deepEqual(pageFacts([p, null, { ...p, status: 999, loaded: false }]), { reads: 2, focus: 2, blur: 2, visibilityChanges: 2, samples: 10, focusedSamples: 2, visibleSamples: 2, status: 999, loaded: false });
  assert.equal(pageFacts([null]), null);
  for (const bad of [null, [], { ...p, focus: -1 }, { ...p, samples: 1.5 }, { ...p, status: 42 }, { ...p, status: "200" }, { ...p, loaded: "yes" }, { ...p, url: undefined, focus: undefined }])
    assert.equal(pageReadOf(bad), null, JSON.stringify(bad));
  assert.deepEqual(pageReadOf({ ...p, status: null }), { ...p, status: null });
});

test("the page server answers its own pages, the download and the slow download for its own host only; the cookie check takes the whole pair", () => {
  const html = answerFor("GET", "/page?x=1", "jw.localhost:4242", 4242);
  assert.deepEqual([html.status, html.served, html.headers["content-type"]], [200, "page", "text/html; charset=utf-8"]);
  assert.equal(answerFor("GET", "/popup", "jw.localhost:4242", 4242).served, "popup");
  const file = answerFor("GET", "/file", "jw.localhost:4242", 4242);
  assert.deepEqual([file.status, file.served, file.headers["content-disposition"], file.headers["content-length"]], [200, "file", 'attachment; filename="jwm-test.txt"', String(FILE_BYTES)]);
  assert.ok(Buffer.isBuffer(file.body) && file.body.equals(fileBody()) && file.body.length === FILE_BYTES);
  const slow = answerFor("GET", "/slow", "jw.localhost:4242", 4242);
  assert.deepEqual([slow.status, slow.served, slow.body, slow.headers["content-length"]], [200, "slow", null, String(SLOW_BYTES)]);
  assert.equal(answerFor("GET", "/page", "127.0.0.1:4242", 4242).status, 421);
  assert.equal(answerFor("GET", "/page", "jw.localhost:4243", 4242).status, 421);
  assert.equal(answerFor("GET", "/page", undefined, 4242).status, 421);
  assert.equal(answerFor("POST", "/page", "jw.localhost:4242", 4242).status, 405);
  assert.deepEqual([answerFor("GET", "/favicon.ico", "jw.localhost:4242", 4242).status, answerFor("GET", "/favicon.ico", "jw.localhost:4242", 4242).served], [404, null]);
  assert.equal(fileBody(10).length, 10);
  assert.ok(/^[\x20-\x7e\n]*$/.test(fileBody(4096).toString("latin1")), "text, so no download check of Chrome flags it");
  assert.ok(cookieIn(`a=1; ${COOKIE.name}=${COOKIE.value}`));
  for (const h of [undefined, "", `${COOKIE.name}=${COOKIE.value}9`, `x${COOKIE.name}=${COOKIE.value}`]) assert.ok(!cookieIn(h), String(h));
  assert.equal(downloadScript("/file", "jwm-test.txt"), '(() => { const a = document.createElement("a"); a.href = "/file"; a.download = "jwm-test.txt"; document.body.append(a); a.click(); a.remove(); return true; })()');
  assert.equal(popupScript("http://jw.localhost:1/popup", false), 'window.open("http://jw.localhost:1/popup", "_blank") !== null');
  assert.equal(popupScript("http://jw.localhost:1/popup", true), 'window.open("http://jw.localhost:1/popup", "_blank", "popup,width=480,height=360") !== null');
});

test("the bridge client: one request in bridge parts with its wait, its res by id, an error's text, a timeout, no link, the link's end, the events and the result parts", async () => {
  const sent: Part[][] = [];
  let up = true;
  const b = new BridgeClient((parts) => { if (!up) return false; sent.push(parts); return true; }, "0a1b2c3d", 50);
  const p1 = b.call("windows.get", [7], 100);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].every((x) => x.ch === "bridge" && x.id === "0a1b2c3d-1"));
  assert.deepEqual(JSON.parse(Buffer.from(sent[0].map((x) => x.b64).join(""), "base64").toString("utf8")), { t: "req", id: "0a1b2c3d-1", op: "windows.get", args: [7], wait: 100 });
  b.message({ t: "res", ch: "bridge", id: "other", ok: true, data: {} });
  b.message({ t: "res", ch: "bridge", id: "0a1b2c3d-1", ok: true, data: { id: 7, state: "minimized" } });
  assert.deepEqual(await p1, { ok: true, data: { id: 7, state: "minimized" } });
  const p2 = b.call("windows.create", [], 100);
  b.message({ t: "res", ch: "bridge", id: "0a1b2c3d-2", ok: false, error: "another private window is open" });
  assert.deepEqual(await p2, { ok: false, error: "another private window is open" });
  assert.deepEqual(await b.call("bridge.info", [], 10), { ok: false, error: "timeout" });
  const p4 = b.call("tabs.get", [1], 10_000);
  b.down();
  assert.deepEqual(await p4, { ok: false, error: "disconnected" });
  assert.equal(b.pending(), 0);
  up = false;
  assert.deepEqual(await b.call("tabs.get", [1]), { ok: false, error: "not connected" });
  const evs: string[] = [];
  b.listeners.add((e) => { evs.push(e.ev); });
  b.listeners.add(() => { throw new Error("a listener's error stays in it"); });
  b.message({ t: "ev", ch: "bridge", ev: "tabs.onCreated", tab: { id: 3 } });
  b.message({ t: "part", ch: "bridge", id: "x", seq: 0, n: 2, b64: "" });
  assert.deepEqual([evs, b.resultParts], [["tabs.onCreated"], 1]);
  assert.throws(() => new BridgeClient(() => true, "nothex!!"), /8 hex digits/);
});

test("the fixed words of the answers and states", () => {
  assert.deepEqual([openWord({ ok: true, data: {} }), ...["not allowed in incognito", "another private window is open", "no list for this scope", "bad args", "timeout", "not connected", "disconnected", "something new"].map((error) => openWord({ ok: false, error }))],
    ["ok", "no-incognito", "another-window", "no-list", "bad-args", "timeout", "link", "link", "other"]);
  assert.deepEqual([endWord({ ok: true }), endWord({ ok: false, message: "job not closed", kind: "refused" }), endWord({ ok: false, message: "timeout", kind: "timeout" }), endWord({ ok: false, message: "x", kind: "down" }), endWord({ ok: false, message: "x", kind: "refused" })],
    ["closed", "not-closed", "timeout", "link", "error"]);
  assert.deepEqual(["minimized", "normal", "fullscreen", "docked", undefined, null].map(stateWord), ["minimized", "normal", "fullscreen", "other", null, null]);
  assert.deepEqual(["in_progress", "interrupted", "complete", "x", null].map(downloadWord), ["in-progress", "interrupted", "complete", "other", null]);
  assert.deepEqual(["inProgress", "completed", "canceled", "x", null].map(progressWord), ["in-progress", "complete", "canceled", "other", null]);
  for (const w of [openWord({ ok: false, error: "x" }), "closed", "not-closed", "in-progress", "canceled", "minimized", "regular", "gone", "load", "page", "none"]) assert.ok(WORDS.includes(w), w);
});

test("the Screen Sharing guard: an established connection on the local port 5900 only", () => {
  const head = "Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\n";
  assert.equal(screenSharingIn(`${head}tcp4       0      0  192.168.1.5.5900       192.168.1.9.51234      ESTABLISHED\n`), true);
  assert.equal(screenSharingIn(`${head}tcp6       0      0  fe80::1%en0.5900       fe80::2%en0.51234      ESTABLISHED\n`), true);
  assert.equal(screenSharingIn(`${head}tcp4       0      0  *.5900                 *.*                    LISTEN\n`), false);
  assert.equal(screenSharingIn(`${head}tcp4       0      0  192.168.1.5.51234      192.168.1.9.5900       ESTABLISHED\n`), false, "a connection to another host's port 5900");
  assert.equal(screenSharingIn(`${head}tcp4       0      0  192.168.1.5.59001      192.168.1.9.443        ESTABLISHED\n`), false);
  assert.equal(screenSharingIn(""), false);
});

const front = (o: Partial<StepFront> = {}): StepFront => ({ sampled: true, maxGapMs: 250, frontAtStart: "other", frontChanges: 0, agentTakes: 0, took: false, inFrontMs: 0, windowsKnown: true, windows: 0, otherWindows: 0, testChromeInFront: false, ...o });
const rec = (o: Partial<StepRec> = {}): StepRec => ({ from: T, to: T + 3000, endFrom: null, failed: false, page: null, dock: null, windowState: "minimized", windowFocused: false, windowOpenedAtEnd: null, detail: {}, ...o });

test("a step's object: its keys in order; the dialog from the job_end's send on; the window at the end only for an end step; a step that did not run is all null", () => {
  const step = (id: string) => PLAN.find((s) => s.id === id)!;
  const page = pageFacts([pageReadOf({ focus: 0, blur: 1, vis: 0, samples: 3, focused: 0, visible: 0, status: 200, loaded: true })])!;
  const local = stepOut(step("local"), rec({ page }), front(), null);
  assert.deepEqual(Object.keys(local), [...STEP_KEYS]);
  assert.deepEqual([local.ran, local.ms, local.focusChanges, local.dialogSeen, local.windowOpenedAtEnd, local.windowState], [true, 3000, 1, null, null, "minimized"]);
  const end = stepOut(step("endDownload"), rec({ endFrom: T + 1000, windowOpenedAtEnd: false, minimizedBeforeEnd: true }), front({ windows: 1 }), front({ windows: 0, otherWindows: 1 }));
  assert.deepEqual([end.dialogSeen, end.windowOpenedAtEnd, end.windows], [true, false, 1], "a window of another layer after the send");
  assert.equal(stepOut(step("end"), rec({ minimizedBeforeEnd: true }), front({ windowsKnown: false, windows: null, otherWindows: null }), null).dialogSeen, null, "windows unknown");
  assert.equal(stepOut(step("end"), rec({ minimizedBeforeEnd: true }), front(), null).dialogSeen, false);
  for (const m of [false, null, undefined]) assert.equal(stepOut(step("end"), rec({ minimizedBeforeEnd: m }), front({ windows: 1 }), front({ windows: 1 })).dialogSeen, null, `no confirmed minimized state (${m}): never true`);
  const none = stepOut(step("site"), null, null, null);
  assert.deepEqual(Object.keys(none), [...STEP_KEYS]);
  assert.ok(Object.entries(none).every(([k, v]) => (k === "ran" ? v === false : v === null)));
});

test("the summary: a take, a window in front, the job window's focus, a dialog and a window at the end; an unknown is null, not false", () => {
  const steps: Record<string, Record<string, unknown>> = {};
  const isEnd = (k: string) => ["end", "endDownload"].includes(k);
  for (const s of PLAN) steps[s.id] = stepOut(s, rec({ windowFocused: s.job !== null && !isEnd(s.kind) ? false : null, windowOpenedAtEnd: isEnd(s.kind) ? false : null, minimizedBeforeEnd: isEnd(s.kind) ? true : null,
    ...(s.kind === "popup" ? { detail: { reached: 0, backgroundTabs: s.control === "focusButton" ? 0 : 1 } } : {}) }), front(), null);
  const quiet = { stepsRun: PLAN.length, stepsPlanned: PLAN.length, agentTakes: 0, anyTake: false, anyTestChromeInFront: false, focusChanges: 0, focusSteps: 0, anyWindowFocused: false, anyDialog: false, anyWindowAtEnd: false,
    stepsUnsampled: 0, popupsReached: 0, backgroundTabs: 5, downloadUiSeen: false, downloadWindowSeen: false, filesLanded: 0, allMinimized: true };
  assert.deepEqual(summaryOf(steps), quiet);
  steps.popupWindow = stepOut(PLAN.find((s) => s.id === "popupWindow")!, rec({ windowFocused: true, windowState: "normal", detail: { reached: 1, backgroundTabs: 0 } }), front({ agentTakes: 1, took: true, testChromeInFront: true, windows: 1 }), null);
  steps.endDownload = stepOut(PLAN.find((s) => s.id === "endDownload")!, rec({ windowOpenedAtEnd: false, minimizedBeforeEnd: true }), front({ took: null, frontAtStart: "test" }), front({ windows: 1 }));
  steps.site = stepOut(PLAN.find((s) => s.id === "site")!, null, null, null);
  assert.deepEqual(summaryOf(steps), { ...quiet, stepsRun: PLAN.length - 1, agentTakes: 1, anyTake: true, anyTestChromeInFront: true, anyWindowFocused: true, anyDialog: true, popupsReached: 1, backgroundTabs: 4, allMinimized: false });
  // The job of information only (openA2) takes no part in the flags of a take.
  const info = { ...steps };
  info.popupWindow = stepOut(PLAN.find((s) => s.id === "popupWindow")!, rec({ windowFocused: false }), front(), null);
  info.endDownload = stepOut(PLAN.find((s) => s.id === "endDownload")!, rec({ windowOpenedAtEnd: false, minimizedBeforeEnd: true }), front(), null);
  info.openA2 = stepOut(PLAN.find((s) => s.id === "openA2")!, rec({ windowState: "normal" }), front({ agentTakes: 1, took: true, testChromeInFront: true, windows: 1 }), null);
  assert.deepEqual([summaryOf(info).anyTake, summaryOf(info).anyTestChromeInFront, summaryOf(info).allMinimized], [false, false, true], "openA2 is information only");
  steps.popupWindow = stepOut(PLAN.find((s) => s.id === "popupWindow")!, rec({ windowFocused: false }), front(), null);
  assert.equal(summaryOf(steps).anyTake, null, "the end step could not tell (the test Chrome was in front at its start)");
});

const failedNone: Failed = { guards: false, sampler: false, steps: false, downloads: false, cleanup: false, crash: false, stopped: false, timeLimit: false };
function made(o: Partial<Parameters<typeof resultOf>[0]> = {}) {
  const steps: Record<string, Record<string, unknown>> = {};
  for (const s of PLAN) steps[s.id] = stepOut(s, rec({ detail: { created: "ok", answer: "closed", attempts: 1 }, dock: parseDockLine("D policy=regular hidden=no active=no on=0 off=1 mta=no") }), front(), null);
  return resultOf({ ok: true, failed: failedNone, mac: true, versions: { macos: "27.2.1", chrome: "158.0.8127.110", googleChrome: "158.0.8127.108", node: "26.14.0", receiver: "0.3.24" },
    commit: "f14294ba613411d8ee89b25e10760203f4df1aca", dirty: false, ms: 90_000, guards: { mode: "google", aqua: true, incognito: "load" }, sampler: { ready: true }, summary: summaryOf(steps), steps, cleanup: { folderRemoved: true }, ...o });
}

test("the result: its keys in order, and a check that lets through numbers, flags, the fixed words, the versions and the commit only", () => {
  const r = made();
  assert.deepEqual(Object.keys(r), [...RESULT_KEYS]);
  assert.equal(checkResult(r, [homedir(), tmpdir(), "someone"]), null);
  assert.equal(checkResult(JSON.parse(JSON.stringify(r))), null);
  const steps = r.steps as Record<string, Record<string, unknown>>;
  for (const [bad, at] of [
    [{ ...r, steps: { ...steps, site: { ...steps.site, detail: { url: "https://www.linkedin.com/" } } } }, "steps.site.detail.url"],
    [{ ...r, guards: { path: "/srv/data/run" } }, "guards.path"],
    [{ ...r, guards: { "a/b": true } }, "guards.<key>"],
    [{ ...r, ms: Infinity }, "ms"],
    [{ ...r, versions: { ...(r.versions as object), receiver: "0.3.24 x" } }, "versions.receiver"],
    [{ ...r, versions: { macos: null } }, "versions"],
    [{ ...r, commit: "HEAD" }, "commit"],
    [{ ...r, harness: "other" }, "harness"],
    [{ ok: true }, "<keys>"],
  ] as const) assert.equal(checkResult(bad), at);
  assert.equal(checkResult({ ...r, versions: { ...(r.versions as object), receiver: "4242" } }, ["4242"]), "a name of the box");
});

/** The harness as a child: its exit code and output. */
function harness(argv: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [HARNESS, ...argv], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    c.stdout.on("data", (d) => { stdout += d; });
    c.stderr.on("data", (d) => { stderr += d; });
    c.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("the harness refuses off the Mac and on a bad argument before it makes anything (exit 2); its cft command prints the version and the zip's URL", { skip: process.platform === "darwin" }, async () => {
  const tmp = tempDir("jwm-harness-");
  const env = { ...process.env, TMPDIR: tmp };
  const out = join(tmp, "out");
  const off = await harness(["run", "--chrome", APP, "--out", out], env);
  assert.equal(off.code, 2, off.stderr);
  assert.match(off.stderr, /^job-window-mac: this check runs on the Mac only/m);
  assert.equal(off.stdout, "");
  const main = await harness(["run", "--out", out], env);
  assert.equal(main.code, 2, main.stderr);
  assert.match(main.stderr, /^job-window-mac: this check runs on the Mac only/m, "the main path too");
  const bad = await harness(["run", "--chrome", "/srv/x/Chromium.app", "--out", out], env);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /--chrome takes the absolute path/);
  assert.deepEqual(readdirSync(tmp), [], "nothing made");
  const v = "158.0.8127.110", list = join(tmp, "list.json");
  writeFileSync(list, JSON.stringify(LIST(v, [{ platform: "mac-arm64", url: zip(v, "mac-arm64") }])));
  const ok = await harness(["cft", "--json", list, "--milestone", "158", "--arch", "arm64"], env);
  assert.deepEqual([ok.code, ok.stdout], [0, `${v} ${zip(v, "mac-arm64")}\n`], ok.stderr);
  const none = await harness(["cft", "--json", list, "--milestone", "158", "--arch", "x86_64"], env);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /no mac-x64 zip/);
  writeFileSync(list, "{");
  assert.equal((await harness(["cft", "--json", list, "--milestone", "158", "--arch", "arm64"], env)).code, 2);
});

test("the download's tie (C11): the item with the download's finalUrl that started at most 10 s before it began, the first such; never by the URL alone; its danger and error as words", () => {
  const it = (id: number, o: Partial<Item> = {}): Item => ({ id, url: "http://jw.localhost:1/file", finalUrl: "http://jw.localhost:1/file", startMs: T, incognito: true, state: "complete", danger: "safe", paused: false, error: null, bytes: FILE_BYTES, ...o });
  const url = "http://jw.localhost:1/file";
  assert.equal(TIE_SLACK_MS, 10_000);
  assert.equal(tieItem([it(1, { startMs: T - 20_000 }), it(2, { startMs: T + 300 }), it(3, { startMs: T + 100 })], url, T)!.id, 3, "the first one in the slack");
  assert.equal(tieItem([it(1, { startMs: T - 9_000 })], url, T)!.id, 1, "up to 10 s before");
  assert.equal(tieItem([it(1, { startMs: T - 11_000 })], url, T), null, "an older item of the same URL is no tie");
  assert.equal(tieItem([it(1, { finalUrl: "http://jw.localhost:1/other" })], url, T), null, "the finalUrl decides");
  assert.equal(tieItem([it(1, { finalUrl: null })], url, T)!.id, 1, "before the redirects are known, the url");
  assert.equal(tieItem([it(1, { startMs: null })], url, T), null, "no start time: no tie");
  assert.deepEqual(["safe", "accepted", "uncommon", "asyncScanning", null].map(dangerWord), ["safe", "accepted", "other", "other", null]);
  assert.deepEqual(["NETWORK_FAILED", "FILE_ACCESS_DENIED", "SERVER_FAILED", "USER_CANCELED", "CRASH", "WEIRD", null].map(errorWord), ["network", "file", "server", "user", "crash", "other", null]);
  for (const w of ["safe", "accepted", "other", "network", "file", "server", "user", "crash"]) assert.ok(WORDS.includes(w), w);
});

test("the window before a job_end: no window of the test Chrome on the screen at the last window read; null when the read failed or no read came", () => {
  const samples = [W(-100, [[700, 1, 0, 0]]), W(100, [[700, 0, null, 0], [100, 1, 0, 0]]), W(300, null)];
  assert.equal(noWindowAt(samples, T, 700), false, "a window at the read before");
  assert.equal(noWindowAt(samples, T + 200, 700), true);
  assert.equal(noWindowAt([W(100, [[100, 1, 0, 0]])], T + 200, 700), true, "no row of the test Chrome");
  assert.equal(noWindowAt([W(100, [[700, 0, null, 1]])], T + 200, 700), false, "a window of another layer");
  assert.equal(noWindowAt(samples, T + 400, 700), null, "the last read failed");
  assert.equal(noWindowAt(samples, T - 200, 700), null, "no read yet");
  assert.equal(noWindowAt(samples, T + 200, null), null);
});

test("the page server's controls and the blank window's address: each control of the popup steps, and /where gives the test file's URL", () => {
  const page = answerFor("GET", "/page", "jw.localhost:4242", 4242);
  for (const c of PLAN.filter((s) => s.kind === "popup").map((s) => s.control!)) assert.ok(String(page.body).includes(`id="${c}"`), c);
  assert.ok(String(page.body).includes('target="_blank"') && String(page.body).includes('method="get"'));
  const where = answerFor("GET", "/where", "jw.localhost:4242", 4242);
  assert.deepEqual([where.status, where.served, where.body], [200, "where", "http://jw.localhost:4242/file?blank=1"]);
  assert.equal(answerFor("GET", "/file?blank=1", "jw.localhost:4242", 4242).served, "file");
});

test("from version 3: the download UI of a download step from the window reads (a panel, a sheet, the bubble, the job window, none; null when not known), the step's downloadUi key, and the summary's files that landed", async () => {
  const { downloadUiOf, isDownloadStep, VERSION } = await import("./live/job-window-mac/parts.ts");
  assert.equal(VERSION, 5);
  const f = (windows: number | null, otherWindows: number | null, windowsKnown = true) => ({ windowsKnown, windows, otherWindows });
  assert.deepEqual([downloadUiOf(f(0, 1), null), downloadUiOf(f(1, 1), true), downloadUiOf(f(2, 0), false), downloadUiOf(f(2, 0), null), downloadUiOf(f(2, 0), true),
    downloadUiOf(f(1, 0), null), downloadUiOf(f(0, 0), null), downloadUiOf(f(0, 0, false), null), downloadUiOf(f(null, 0), null), downloadUiOf(null, null)],
    ["panel", "panel", "sheet", "sheet", "bubble", "window", "none", null, null, null]);
  assert.deepEqual(PLAN.filter(isDownloadStep).map((s) => s.id), ["download", "downloadBlob", "popupBlank", "endDownload"]);
  assert.ok(STEP_KEYS.includes("downloadUi"));
  for (const w of ["panel", "sheet", "bubble", "window", "none"]) assert.ok(WORDS.includes(w), w);
  const dl = stepOut(PLAN.find((s) => s.id === "download")!, rec({ detail: { held: true, landed: true, itemNamed: false } }), front({ windows: 2 }), null);
  assert.equal(dl.downloadUi, "sheet", "a second window while Chrome's item has no name: a Save panel's sheet");
  assert.equal(stepOut(PLAN.find((s) => s.id === "local")!, rec({}), front({ windows: 2 }), null).downloadUi, null, "no download UI for other steps");
  const steps: Record<string, Record<string, unknown>> = {};
  for (const s of PLAN) steps[s.id] = stepOut(s, rec(isDownloadStep(s) ? { detail: { landed: true } } : {}), front(), null);
  assert.deepEqual([summaryOf(steps).downloadUiSeen, summaryOf(steps).filesLanded], [false, 4]);
  // The job window alone on the screen is not a download UI: its own flag.
  steps.popupBlank = stepOut(PLAN.find((s) => s.id === "popupBlank")!, rec({ detail: { landed: true } }), front({ windows: 1 }), null);
  assert.equal(steps.popupBlank.downloadUi, "window");
  assert.deepEqual([summaryOf(steps).downloadUiSeen, summaryOf(steps).downloadWindowSeen], [false, true]);
  steps.popupBlank = stepOut(PLAN.find((s) => s.id === "popupBlank")!, rec({ detail: { landed: false } }), front({ otherWindows: 1 }), null);
  assert.deepEqual([summaryOf(steps).downloadUiSeen, summaryOf(steps).downloadWindowSeen, summaryOf(steps).filesLanded], [true, false, 3]);
  steps.popupBlank = stepOut(PLAN.find((s) => s.id === "popupBlank")!, rec({ detail: { landed: false } }), front({ windowsKnown: false }), null);
  assert.deepEqual([summaryOf(steps).downloadUiSeen, summaryOf(steps).downloadWindowSeen], [null, null], "unknown stays null");
  steps.popupBlank = stepOut(PLAN.find((s) => s.id === "popupBlank")!, rec({ detail: { landed: false } }), front({ otherWindows: 1 }), null);
  assert.equal(checkResult(resultOf({ ok: false, failed: { guards: false, sampler: false, steps: false, downloads: false, cleanup: false, crash: false, stopped: false, timeLimit: false }, mac: true,
    versions: { macos: null, chrome: null, googleChrome: null, node: null, receiver: null }, commit: null, dirty: null, ms: 1, guards: {}, sampler: {}, summary: summaryOf(steps), steps, cleanup: {} })), null, "the result's check takes the new words");
});

test("version 3: the slow read's end and its file: a file left counts only after the read ended; a read that still runs leaves a file of its own", async () => {
  const { readEndOf, fileLeftOf } = await import("./live/job-window-mac/parts.ts");
  assert.deepEqual([readEndOf(null), readEndOf({ path: "/a" }), readEndOf({ stopped: true }), readEndOf({ failed: true }), readEndOf({ over: true })], [null, "complete", "interrupted", "interrupted", "interrupted"]);
  assert.deepEqual([fileLeftOf(true, null), fileLeftOf(false, null), fileLeftOf(true, "interrupted"), fileLeftOf(false, "interrupted"), fileLeftOf(true, "complete")], [null, null, true, false, true]);
});

test("version 4: a link step (download, downloadBlob) passes only when the file reached the job with its bytes, Chrome began no download and made no item, no download UI came on the screen and the job window stayed minimized; the stop step's sampling does not count", async () => {
  const { isLinkStep, linkPassed, unsampledOf } = await import("./live/job-window-mac/parts.ts");
  assert.deepEqual(PLAN.filter(isLinkStep).map((s) => s.id), ["download", "downloadBlob"]);
  const good = { downloadUi: "none", windowState: "minimized", detail: { held: true, landed: true, chromeBegan: false, itemSeen: false } };
  assert.equal(linkPassed(good), true);
  for (const [k, v] of [["held", false], ["landed", null], ["chromeBegan", true], ["chromeBegan", null], ["itemSeen", true], ["itemSeen", null]] as const)
    assert.equal(linkPassed({ ...good, detail: { ...good.detail, [k]: v } }), false, `${k}: ${v}`);
  for (const [k, v] of [["downloadUi", "sheet"], ["downloadUi", "window"], ["downloadUi", null], ["windowState", "normal"], ["windowState", null]] as const)
    assert.equal(linkPassed({ ...good, [k]: v }), false, `${k}: ${v}`);
  // The run of 2026-12-09 (version 3): the hold took the file, and Chrome's own item and its Save sheet came too.
  assert.equal(linkPassed({ downloadUi: "sheet", windowState: "normal", detail: { held: true, landed: true, chromeBegan: true, itemSeen: true } }), false);
  const steps: Record<string, Record<string, unknown>> = {};
  for (const s of PLAN) steps[s.id] = { ran: true, sampled: true };
  steps.stop = { ran: true, sampled: false };
  steps.site = { ran: false, sampled: null };
  assert.equal(unsampledOf(steps), 0, "the stop and a step that did not run do not count");
  steps.downloadBlob = { ran: true, sampled: false };
  assert.equal(unsampledOf(steps), 1);
});

test("version 4: the blob step's page script makes the test file's bytes as a blob: URL, clicks a link with download in no document by new MouseEvent(\"click\"), and revokes the URL right after", async () => {
  const { blobScript, BLOB_NAME } = await import("./live/job-window-mac/parts.ts");
  assert.match(BLOB_NAME, /^jwm-test/, "the sweep of files outside the test folder knows its name");
  const did: string[] = [];
  let made: string | null = null;
  class Blob { constructor(parts: string[], o: { type: string }) { made = parts.join(""); did.push(`blob ${o.type}`); } }
  class MouseEvent { type: string; constructor(type: string) { this.type = type; } }
  const URL = { createObjectURL: () => { did.push("create"); return "blob:made-up"; }, revokeObjectURL: (u: string) => did.push(`revoke ${u}`) };
  const document = { createElement: (tag: string) => ({ tag, href: "", download: "", dispatchEvent(e: MouseEvent) { did.push(`${e.type} ${this.tag} ${this.href} ${this.download}`); return true; } }), body: { append: () => did.push("append") } };
  const run = new Function("Blob", "MouseEvent", "URL", "document", `return ${blobScript(BLOB_NAME, FILE_BYTES)};`);
  assert.equal(run(Blob, MouseEvent, URL, document), true);
  assert.deepEqual(did, ["blob text/plain", "create", `click a blob:made-up ${BLOB_NAME}`, "revoke blob:made-up"], "no append: the link is in no document");
  assert.ok(Buffer.from(made!).equals(fileBody(FILE_BYTES)), "the test file's bytes");
});

test("version 5: each answer text of the receiver's job window create gets its fixed word; any other text is other, with its class and at most 80 characters of it with no URL and no path", async () => {
  const { ANSWER_TEXT_MAX, OPEN_WORDS, answerClass, answerText, openFacts } = await import("./live/job-window-mac/parts.ts");
  // The receiver's own texts, from the shared vectors of the pinned receiver (C10, the job window).
  const V = JSON.parse(readFileSync(new URL("./vectors/chrome-extension-7b631dd/job.json", import.meta.url), "utf8"));
  const texts = [...V.windowErrors.map((e: { error: string }) => e.error), V.macNotMinimized.res.error];
  for (const t of texts) assert.notEqual(openWord({ ok: false, error: t }), "other", t);
  assert.equal(openWord({ ok: false, error: V.macNotMinimized.res.error }), "not-minimized", "C10's step 7 on a Mac");
  assert.deepEqual(["detached", "bad wait", "unknown op", "request failed", "error"].map((error) => openWord({ ok: false, error })), ["detached", "bad-wait", "unknown-op", "request-failed", "no-text"]);
  for (const w of [...Object.values(OPEN_WORDS), "other", "rules", "storage", "window", "tab"]) assert.ok(WORDS.includes(w), w);
  assert.equal(openWord({ ok: false, error: "toString" }), "other", "no word from the object's own keys");

  assert.deepEqual(["Rule with id 100 is invalid.", "QUOTA_BYTES quota exceeded", "No window with id: 5.", "No tab with id: 7.", "Something else failed."].map(answerClass),
    ["rules", "storage", "window", "tab", "other"]);
  const cases: [string, string][] = [
    ["No window with id: 5.", "No window with id: 5."],
    ["Failed at https://www.example.com/a?b=c and /srv/someone/x.txt", "Failed at <url> and <path>"],
    ['Cannot access "chrome-extension://abcdefghijklmnopabcdefghijklmnop/x.html" or about:blank', 'Cannot access "<url> or <url>'],
    ["A path ~/x and a\\b and dir/file", "A path <path> and <path> and <path>"],
    ["tab\u0000 \u00e9t\u00e9\n\tgone  ", "tab t gone"],
  ];
  for (const [t, want] of cases) assert.equal(answerText(t), want, t);
  const long = `Rule ${"x".repeat(300)} https://www.example.com/`;
  assert.equal(answerText(long).length, ANSWER_TEXT_MAX);
  for (const t of [...cases.map(([x]) => x), long, "a ".repeat(60) + "/srv/x"]) assert.equal(answerText(answerText(t)), answerText(t), "its own form again");

  assert.deepEqual(openFacts({ ok: true, data: {} }), { created: "ok", createdClass: null, createdText: null });
  assert.deepEqual(openFacts({ ok: false, error: "job window not minimized" }), { created: "not-minimized", createdClass: null, createdText: null });
  assert.deepEqual(openFacts({ ok: false, error: "Rule with id 100 failed at /srv/x" }), { created: "other", createdClass: "rules", createdText: "Rule with id 100 failed at <path>" });
  assert.deepEqual(openFacts({ ok: false, error: "\u00e9\u00e9" }), { created: "other", createdClass: "other", createdText: null }, "no text left");
});

test("version 5: the result's check takes an open step's createdText in its own form only, and no name of the box in it", () => {
  const r = made();
  const steps = r.steps as Record<string, Record<string, unknown>>;
  const withText = (id: string, detail: Record<string, unknown>) => ({ ...r, steps: { ...steps, [id]: { ...steps[id], detail: { ...(steps[id].detail as object), ...detail } } } });
  assert.equal(checkResult(withText("open2", { created: "other", createdClass: "rules", createdText: "Rule with id 100 failed at <path>" }), [homedir(), tmpdir(), "someone"]), null);
  assert.equal(checkResult(withText("open2", { created: "not-minimized", createdClass: null, createdText: null })), null);
  for (const [bad, at] of [
    [withText("open2", { createdText: "failed at https://www.example.com/" }), "steps.open2.detail.createdText"],
    [withText("open2", { createdText: "failed at /srv/x" }), "steps.open2.detail.createdText"],
    [withText("open2", { createdText: "" }), "steps.open2.detail.createdText"],
    [withText("open2", { createdText: "x".repeat(81) }), "steps.open2.detail.createdText"],
    [withText("open2", { createdClass: "Rule with id 100" }), "steps.open2.detail.createdClass"],
    [withText("open2", { otherText: "No window with id: 5." }), "steps.open2.detail.otherText"],
    [{ ...r, guards: { createdText: "No window with id: 5." } }, "guards.createdText"],
  ] as const) assert.equal(checkResult(bad), at);
  assert.equal(checkResult(withText("open3", { createdText: "No window of someone" }), ["someone"]), "a name of the box");
});
