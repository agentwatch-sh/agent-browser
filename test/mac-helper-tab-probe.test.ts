// The Mac helper tab probe (test/live/mac-helper-tab-probe/): its pure parts with made-up reads (NOT measured: the Mac run
// measures them), the watch extension's worker in node:vm with a stand-in chrome, and on Linux the probe's dry run, its
// time limit and its stop at a signal. No test here starts Chrome, Chromium or Xvfb.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { AGENT_ARGS } from "../src/agent.ts";
import { extensionId } from "../src/service/package/crx.ts";
import { AGENT_VERSION } from "../src/service/package/pins.ts";
import { tempDir, done } from "./temp-dirs.ts";
import {
  CASE_NAMES, CASES, FRONT_SAMPLER_JXA, HOLD_ENV, LIST, MAC_BUNDLE, MAC_CHROME, NOT_NORMAL_WINDOW, OFF_HOST, PDF, RESULT_KEYS, SCOPES, TIME_LIMIT_MS, WATCH_SW,
  caseOneChecks, casePopupChecks, caseTwoChecks, checkResult, chromeArgs, downloadPrefs, downloadsCheck, errorClass, extensionIdOf, factsOf, frontFacts, hostLetter,
  lineOf, maskResult, offHopText, osWindowFacts, outsideText, parseArgs, parseSampler, parsePs, sampledAfter, passOf, planLines, relayOps, resultOf, sameShim, shimsOf, siteAnswer, siteFacts, watchManifest,
  type CaseJson, type CommandJson, type Gathered, type Meta, type SamplerRead, type WatchEvent, type WatchWindow,
} from "./live/mac-helper-tab-probe/parts.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PROBE = fileURLToPath(new URL("./live/mac-helper-tab-probe/probe.ts", import.meta.url));
const META: Meta = { version: 1, commit: "0123456789abcdef0123456789abcdef01234567", dirty: false };

test("the arguments: case one always, the two optional cases only by their flags, each once; anything else is refused", () => {
  assert.deepEqual(CASE_NAMES, ["one", "two", "popup"]);
  assert.deepEqual(parseArgs([]), { cases: ["one"] });
  assert.deepEqual(parseArgs(["--popup", "--two-windows"]), { cases: ["one", "two", "popup"] });
  assert.match((parseArgs(["--x"]) as { error: string }).error, /^unknown argument/);
  assert.match((parseArgs(["--popup", "--popup"]) as { error: string }).error, /twice/);
});

test("the first lines name the one window of each case of the run, and only those", () => {
  const one = planLines(["one"]), all = planLines(["one", "two", "popup"]);
  assert.equal(one.filter((l) => /^ {2}case /.test(l)).length, 1);
  assert.equal(all.filter((l) => /^ {2}case /.test(l)).length, 3);
  for (const c of CASE_NAMES) assert.match(CASES[c].windows, /^ONE /, c);
  assert.ok(all.some((l) => l.includes("--two-windows")) && all.some((l) => l.includes("--popup")) && !one.some((l) => l.includes("--popup")));
});

test("the probe's Chrome: the agent Chrome's Mac flags, the pipe and the CDP load; no port, no automation, no headless; the start page last", () => {
  const a = chromeArgs("/tmp/p", "http://127.0.0.1:1/start");
  assert.equal(a[0], "--user-data-dir=/tmp/p");
  for (const f of [...AGENT_ARGS, "--silent-debugger-extension-api", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--use-mock-keychain", "--disable-breakpad"]) assert.ok(a.includes(f), f);
  assert.ok(!a.some((x) => /^--(remote-debugging-port|enable-automation|headless|load-extension|profile-directory)/.test(x)), a.join(" "));
  assert.equal(a.at(-1), "http://127.0.0.1:1/start");
});

test("the scope's list holds a.localhost and c.localhost; the host off the list is b.localhost", () => {
  assert.deepEqual(SCOPES, { lists: { ht: ["a.localhost", "c.localhost"] }, scopes: { probe: "ht" }, default: null });
  assert.ok(!(LIST as readonly string[]).includes(OFF_HOST));
});

test("the site: the start page only for 127.0.0.1, the pages and hops only for a, b and c.localhost of the run's port; 421 for another Host", () => {
  const P = 4242;
  assert.equal(siteAnswer("/start", `127.0.0.1:${P}`, P).status, 200);
  assert.equal(siteAnswer("/opener", `127.0.0.1:${P}`, P).status, 404);
  assert.match(String(siteAnswer("/opener?c=one", `a.localhost:${P}`, P).body), /id="popup".*window\.open\('\/popup', 'abprobe', 'popup,width=420,height=320/);
  assert.ok((siteAnswer("/report.pdf?d=1", `c.localhost:${P}`, P).body as Buffer).equals(PDF));
  assert.deepEqual([siteAnswer("/hop-on", `a.localhost:${P}`, P).status, siteAnswer("/hop-on", `a.localhost:${P}`, P).headers.location], [302, `http://c.localhost:${P}/report.pdf?via=on`]);
  assert.equal(siteAnswer("/hop-off?d=2", `a.localhost:${P}`, P).headers.location, `http://b.localhost:${P}/report.pdf?via=off`);
  for (const h of [`localhost:${P}`, `a.localhost:${P + 1}`, `d.localhost:${P}`, undefined]) assert.equal(siteAnswer("/opener", h, P).status, 421, String(h));
  assert.deepEqual([hostLetter(`b.localhost:${P}`, P), hostLetter(`127.0.0.1:${P}`, P), hostLetter("x", P)], ["b", "local", "other"]);
});

test("the refusals' texts are the README's (Redirect hops), and each error has a class with no text of it", () => {
  const readme = readFileSync(`${ROOT}README.md`, "utf8");
  assert.ok(readme.includes(outsideText("<id>")), "the helper tab outside the window");
  assert.ok(readme.includes("`refusing download from <url>: it redirects to <host>, which is not on the allowlist. Ask the operator to add <host> to your browser list.`"));
  assert.equal(offHopText("http://a.localhost:1/hop-off?d=2"), "refusing download from http://a.localhost:1/hop-off?d=2: it redirects to b.localhost, which is not on the allowlist. Ask the operator to add b.localhost to your browser list.");
  assert.equal(errorClass(offHopText("u")), "off-list hop");
  assert.equal(errorClass(outsideText("abcd1234")), "helper outside the window");
  assert.equal(errorClass(`Target.createTarget: ${NOT_NORMAL_WINDOW}`), "no background tab");
  assert.equal(errorClass("download u: no answer before its limit of 60 s"), "timeout");
  assert.equal(errorClass("agent mode's endpoint did not answer (HTTP 503)"), "not ready");
  assert.equal(errorClass("something new"), "other");
});

test("the error classes tell the relay's 503 (not ready) from a socket that is not there", () => {
  assert.equal(errorClass("agent mode's endpoint did not answer (could not connect to ws+unix://x: HTTP 503: The agent browser is not ready: its extension is not connected.)"), "not ready");
  assert.equal(errorClass("agent mode's endpoint did not answer (could not connect to ws+unix://x: connect ENOENT x)"), "no socket");
  assert.equal(errorClass("agent mode's endpoint did not answer (connect ECONNREFUSED x)"), "no socket");
});

test("the probe's profile: the service's download keys with a folder of the probe's own; the check of that folder after the run", () => {
  const p = JSON.parse(downloadPrefs("/tmp/abhtp-x/chrome-downloads"));
  assert.deepEqual([p.download.default_directory, p.download.prompt_for_download, p.savefile.default_directory], ["/tmp/abhtp-x/chrome-downloads", false, "/tmp/abhtp-x/chrome-downloads"]);
  assert.deepEqual([downloadsCheck(0).pass, downloadsCheck(2).pass, downloadsCheck(null).pass], [true, false, null]);
  assert.match(lineOf(downloadsCheck(2)), /^FAIL run: the probe's Chrome saved no file into its own download folder: 2 files$/);
});

function fakeChrome(windows: WatchWindow[]) {
  const on: Record<string, { fn: (...a: any[]) => void; filter?: unknown }> = {};
  const ev = (name: string) => ({ addListener: (fn: (...a: any[]) => void, filter?: unknown) => { on[name] = { fn, filter }; } });
  const chrome = {
    windows: { onCreated: ev("windows.onCreated"), onRemoved: ev("windows.onRemoved"), onFocusChanged: ev("windows.onFocusChanged"),
      getAll: async (o: { populate?: boolean }) => windows.map((w) => ({ ...w, tabs: o?.populate ? w.tabs : undefined })) },
    tabs: { onCreated: ev("tabs.onCreated"), onRemoved: ev("tabs.onRemoved"), onActivated: ev("tabs.onActivated") },
  };
  return { chrome, on };
}

test("the watch extension: no permission, its id from its key; its worker logs each window and tab event with a number, and gives a snapshot", async () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const m = JSON.parse(watchManifest(der.toString("base64")));
  assert.equal(extensionIdOf(der), extensionId(m.key));
  assert.deepEqual(Object.keys(m).sort(), ["background", "key", "manifest_version", "name", "version"]);
  assert.ok(!/chrome\.(windows|tabs)\.(create|update|remove|move|highlight)|focused: true/.test(WATCH_SW), "it changes nothing");
  const windows: WatchWindow[] = [{ id: 1, type: "normal", focused: false, state: "normal", tabs: [{ id: 10, active: true }, { id: 11, active: false }] }];
  const { chrome, on } = fakeChrome(windows);
  const self: Record<string, any> = {};
  runInNewContext(WATCH_SW, { chrome, self, Date, Math, Object });
  // The worker's objects are of the vm's realm: compared as plain JSON.
  const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
  for (const k of ["windows.onCreated", "windows.onRemoved", "windows.onFocusChanged"]) assert.deepEqual(plain(on[k].filter), { windowTypes: ["normal", "popup", "panel", "app", "devtools"] }, k);
  const mark = self.watch.mark();
  on["tabs.onCreated"].fn({ id: 12, windowId: 1, active: false });
  on["tabs.onRemoved"].fn(12, { windowId: 1 });
  on["windows.onFocusChanged"].fn(-1);
  await new Promise((r) => setTimeout(r, 10));
  const since = plain(self.watch.since(mark.seq));
  assert.equal(since.boot, mark.boot);
  assert.deepEqual(since.events.map((e: WatchEvent) => [e.ev, e.id ?? e.n]), [["tabCreated", 12], ["tabRemoved", 12], ["focusChanged", -1], ["windowsAtTab", 1]]);
  assert.deepEqual(since.events[0].active, false);
  assert.deepEqual(plain(self.watch.since(since.events.at(-1).seq).events), []);
  assert.deepEqual(plain(await self.watch.snapshot()).windows, windows);
});

test("the front sampler: NSWorkspace's frontmostApplication only (the give-back watcher's read); no activation, no Apple Event, no input; its lines", () => {
  assert.match(FRONT_SAMPLER_JXA, /\$\.NSWorkspace\.sharedWorkspace/);
  assert.match(FRONT_SAMPLER_JXA, /frontmostApplication/);
  assert.match(FRONT_SAMPLER_JXA, /runUntilDate/);
  assert.ok(!/activate|System Events|Application\(|doShellScript|keystroke|CGEvent|NSAppleScript/.test(FRONT_SAMPLER_JXA));
  assert.deepEqual(parseSampler("front 1764690000000 512\n\n\nfront 1764690000123 0\nend limit\nfront x 1\n").samples, [{ t: 1764690000000, pid: 512 }, { t: 1764690000123, pid: 0 }]);
});

test("the sampler's beats with their times, and its check that the pid is a running app of the Chrome bundle (the watcher's inBundle)", () => {
  assert.match(FRONT_SAMPLER_JXA, /write\("beat " \+ Date\.now\(\)\)/);
  assert.match(FRONT_SAMPLER_JXA, /runningApplicationWithProcessIdentifier\(chrome\)/);
  assert.match(FRONT_SAMPLER_JXA, /pathOf\(app\.bundleURL\) === bundle/);
  assert.equal(MAC_CHROME, `${MAC_BUNDLE}/Contents/MacOS/Google Chrome`);
  const r = parseSampler("agent 1764690000000 yes\nfront 1764690000001 512\nwindows 1764690000002 1\nbeat 1764690000250\nwindows 1764690000300 -1\nbeat x\n");
  assert.deepEqual(r, { agent: true, samples: [{ t: 1764690000001, pid: 512 }], beats: [1764690000250], windows: [{ t: 1764690000002, n: 1 }, { t: 1764690000300, n: -1 }] });
  assert.equal(parseSampler("agent 1764690000000 no\n").agent, false);
  assert.equal(parseSampler("").agent, null);
  assert.deepEqual([sampledAfter(r, 1764690000249), sampledAfter(r, 1764690000300)], [true, false]);
});

test("the window server's count: the owner pid and the layer only, never a window's name; on-screen windows of layer 0", () => {
  assert.match(FRONT_SAMPLER_JXA, /CGWindowListCopyWindowInfo\(17, 0\)/);
  assert.deepEqual([...FRONT_SAMPLER_JXA.matchAll(/kCGWindow[A-Za-z]+/g)].map((m) => m[0]), ["kCGWindowOwnerPID", "kCGWindowLayer"]);
  assert.ok(!/kCGWindowName|kCGWindowOwnerName|deepUnwrap/.test(FRONT_SAMPLER_JXA));
});

const W = (id: number, focused: boolean, tabs: number[], type = "normal"): WatchWindow => ({ id, type, focused, state: "normal", tabs: tabs.map((t, i) => ({ id: t, active: i === 0 })) });
const evs = (...xs: [string, Partial<WatchEvent>][]): WatchEvent[] => xs.map(([ev, x], i) => ({ ev, seq: i + 1, t: 1000 + i, ...x }));
const CHROME = 900, OTHER = 300;
const read = (over: Partial<SamplerRead> = {}): SamplerRead => ({ agent: true, samples: [{ t: 10, pid: OTHER }], beats: [50, 250], windows: [{ t: 10, n: 1 }], ...over });
function good(over: Partial<Gathered> = {}): Gathered {
  return {
    before: [W(5, false, [1, 2])], after: [W(5, false, [1, 2])], restarted: false, window: 5,
    events: evs(["tabCreated", { id: 7, windowId: 5, active: false }], ["windowsAtTab", { tab: 7, n: 1 }], ["tabRemoved", { id: 7, windowId: 5 }]),
    sampler: read(), alive: true, t0: 100, t1: 200, chromePid: CHROME,
    site: [{ host: "a", path: "/hop-on?d=1", mode: "navigate" }, { host: "c", path: "/report.pdf?via=on", mode: "navigate" }],
    ops: ["2026-12-02T00:00:00.000Z req r1 tabs.get", "2026-12-02T00:00:00.000Z req r2 tabs.create", "2026-12-02T00:00:00.000Z req r3 debugger.sendCommand Page.navigate tab 7"],
    ...over,
  };
}
const cmd = (g: Gathered, more: Partial<CommandJson> = {}): CommandJson => ({ ok: true, code: null, class: null, text: null, status: 200, bytes: PDF.length, fileRight: true, fileLeft: null, ms: 120, facts: factsOf(g), ...more });
const offCmd = (g: Gathered, more: Partial<CommandJson> = {}) => cmd(g, { ok: false, code: "not_allowed", class: "off-list hop", text: true, status: null, bytes: null, fileRight: null, fileLeft: false, ...more });
const offSite = { site: [{ host: "a", path: "/hop-off?d=2", mode: "navigate" }] };
const one = (on: CommandJson, off: CommandJson): CaseJson => ({ setup: "ok", commands: { on, off }, window: 5, windowType: "normal" });

test("the facts of a command: the helper tab, the windows before, during and after, the focus, the tabs, the front, the site and the relay's requests", () => {
  const x = factsOf(good());
  assert.deepEqual(x.helper, { tabs: 1, inactive: 1, inWindow: 1, removed: 1 });
  assert.deepEqual(x.windows, { before: 1, during: 1, after: 1, created: 0, removed: 0 });
  assert.deepEqual(x.focus, { events: 0, activations: 0, before: 0, after: 0, same: true });
  assert.deepEqual(x.tabs, { before: 2, after: 2 });
  assert.deepEqual(x.front, { before: "other", after: "other", changes: 0, chromeSeen: false, measured: true, why: null, gapMs: 200 });
  assert.deepEqual(x.os, { before: 1, max: 1, after: 1, measured: true, why: null, gapMs: 200 });
  assert.deepEqual(x.site, { a: 1, b: 0, c: 1, other: 0, order: "a hop-on, c report.pdf", navigate: true });
  assert.deepEqual(x.relay, { tabsCreate: 1, windowsCreate: 0, windowsUpdate: 0, tabsUpdate: 0 });
  const r = factsOf(good({ restarted: true }));
  assert.deepEqual([r.helper, r.windows.created, r.focus.events], [null, null, null]);
});

test("the front facts: measured only when another app was in front before; the probe's Chrome in front at any sample between fails", () => {
  assert.equal(frontFacts(read({ samples: [{ t: 10, pid: OTHER }, { t: 150, pid: CHROME }, { t: 170, pid: OTHER }] }), 100, 200, CHROME, true).chromeSeen, true);
  assert.equal(frontFacts(read({ samples: [{ t: 10, pid: OTHER }, { t: 250, pid: CHROME }] }), 100, 200, CHROME, true).chromeSeen, false, "after the window");
  assert.deepEqual(frontFacts(read({ samples: [{ t: 10, pid: CHROME }] }), 100, 200, CHROME, true),
    { before: "chrome", after: "chrome", changes: null, chromeSeen: null, measured: false, why: "the front app before was chrome (another app must be in front)", gapMs: 200 });
  assert.equal(frontFacts(read({ samples: [{ t: 10, pid: 0 }] }), 100, 200, CHROME, true).measured, false, "no app in front");
  assert.equal(frontFacts(null, 100, 200, CHROME, true).measured, false);
});

test("the front facts need a sampler that ran past the command and a pid of the Chrome bundle: else NOT MEASURED, never a pass", () => {
  const stale = read({ beats: [50] });
  for (const [name, r, alive] of [["no line after the end", stale, true], ["the sampler stopped", read(), false], ["the pid unchecked", read({ agent: null }), true], ["not the bundle's app", read({ agent: false }), true]] as const) {
    const f = frontFacts(r, 100, 200, CHROME, alive);
    assert.deepEqual([f.measured, f.chromeSeen], [false, null], name);
    const c = caseOneChecks(one(cmd(good({ sampler: r, alive })), offCmd(good({ ...offSite, sampler: r, alive })))).find((x) => /front/.test(x.check))!;
    assert.equal(c.pass, null, name);
    assert.match(lineOf(c), /^NOT MEASURED .*: on: not measured \(.+\); off: not measured \(/, name);
  }
  assert.equal(frontFacts(read({ beats: [50], samples: [{ t: 10, pid: OTHER }, { t: 201, pid: OTHER }] }), 100, 200, CHROME, true).measured, true, "a sample after the end counts");
});

test("the window server's facts: the count before, the most during and after; a window that comes fails; -1 or a stale sampler is NOT MEASURED", () => {
  assert.deepEqual(osWindowFacts(read({ windows: [{ t: 10, n: 1 }, { t: 150, n: 2 }, { t: 170, n: 1 }] }), 100, 200, true), { before: 1, max: 2, after: 1, measured: true, why: null, gapMs: 100 });
  const grew = caseOneChecks(one(cmd(good({ sampler: read({ windows: [{ t: 10, n: 1 }, { t: 150, n: 2 }, { t: 170, n: 1 }] }) })), offCmd(good(offSite)))).find((x) => /window server/.test(x.check))!;
  assert.equal(grew.pass, false);
  assert.match(grew.line, /before, most during, after: on: 1, 2, 1; off: 1, 1, 1$/);
  for (const [r, alive, why] of [[read({ windows: [{ t: 10, n: -1 }] }), true, "the window list did not read"], [read({ windows: [{ t: 10, n: 1 }, { t: 150, n: -1 }] }), true, "the window list did not read"],
    [read({ windows: [] }), true, "the window list did not read"], [read({ beats: [50] }), true, "no line of the sampler after the command"], [read(), false, "the sampler stopped"]] as const) {
    const f = osWindowFacts(r, 100, 200, alive);
    assert.deepEqual([f.before, f.max, f.after, f.measured, f.why], [null, null, null, false, why], why);
    assert.equal(caseOneChecks(one(cmd(good({ sampler: r, alive })), offCmd(good(offSite)))).find((x) => /window server/.test(x.check))!.pass, null, why);
  }
});

test("the window server's count: NOT MEASURED with no on-screen window of the probe's Chrome before, or a pid not of the Chrome bundle; a list or an entry that does not read gives -1", () => {
  for (const [r, why] of [[read({ windows: [{ t: 10, n: 0 }] }), "the window server shows no on-screen window of the probe's Chrome before the command"],
    [read({ agent: false }), "the pid is not a running app of the Chrome bundle"], [read({ agent: null }), "the sampler did not check the pid"]] as const) {
    const f = osWindowFacts(r, 100, 200, true);
    assert.deepEqual([f.measured, f.why], [false, why]);
    assert.equal(caseOneChecks(one(cmd(good({ sampler: r })), offCmd(good({ ...offSite, sampler: r })))).find((x) => /window server/.test(x.check))!.pass, null, why);
  }
  assert.match(FRONT_SAMPLER_JXA, /const c = num\(list\.count\);\n\s*if \(!Number\.isFinite\(c\) \|\| c < 0\) return -1;/);
  assert.match(FRONT_SAMPLER_JXA, /if \(!Number\.isFinite\(pid\) \|\| !Number\.isFinite\(layer\)\) return -1;/);
});

test("a sampler that stalled inside the command's span: NOT MEASURED, with the longest gap; a beat at least every 200 ms of no other line", () => {
  const stalled = read({ samples: [{ t: 10, pid: OTHER }], beats: [50, 120, 1500, 2100], windows: [{ t: 10, n: 1 }] });
  const f = frontFacts(stalled, 100, 2000, CHROME, true), o = osWindowFacts(stalled, 100, 2000, true);
  assert.deepEqual([f.measured, f.chromeSeen, f.why, f.gapMs], [false, null, "the sampler stalled for 1380 ms", 1380]);
  assert.deepEqual([o.measured, o.why, o.gapMs], [false, "the sampler stalled for 1380 ms", 1380]);
  const g = good({ sampler: stalled, t1: 2000 });
  const checks = caseOneChecks(one(cmd(g), offCmd({ ...g, ...offSite })));
  assert.deepEqual(checks.filter((c) => /front|window server/.test(c.check)).map((c) => c.pass), [null, null]);
  assert.equal(frontFacts(read({ beats: [50, 120, 900, 1800, 2100] }), 100, 2000, CHROME, true).gapMs, 900, "no gap over the bound: measured");
  assert.match(FRONT_SAMPLER_JXA, /if \(Date\.now\(\) - lastLine >= 200\) write\("beat " \+ Date\.now\(\)\);/);
});

test("a check's line agrees with its verdict when one command was measured and the other was not", () => {
  const seen = read({ samples: [{ t: 10, pid: OTHER }, { t: 150, pid: CHROME }, { t: 170, pid: OTHER }] }), stale = read({ beats: [50] });
  const front = (on: SamplerRead, off: SamplerRead) => caseOneChecks(one(cmd(good({ sampler: on })), offCmd(good({ ...offSite, sampler: off })))).find((x) => /front/.test(x.check))!;
  const a = front(stale, seen);
  assert.equal(a.pass, false);
  assert.match(a.line, /^on: not measured \(no line of the sampler after the command\); off: the front app other before, other after, 2 changes, the probe's Chrome in front: yes/);
  const b = front(read(), stale);
  assert.equal(b.pass, null);
  assert.match(b.line, /^on: the front app other before, other after, 0 changes, the probe's Chrome in front: never, the longest gap of the sampler 200 ms; off: not measured \(/);
  const grew = read({ windows: [{ t: 10, n: 1 }, { t: 150, n: 2 }, { t: 170, n: 1 }] });
  const os = caseOneChecks(one(cmd(good({ sampler: stale })), offCmd(good({ ...offSite, sampler: grew })))).find((x) => /window server/.test(x.check))!;
  assert.equal(os.pass, false);
  assert.match(os.line, /after: on: not measured \(no line of the sampler after the command\); off: 1, 2, 1$/);
});

test("case one's checks: all pass on good reads; each fault fails its own check; an unmeasured front is null, never a pass", () => {
  const all = caseOneChecks(one(cmd(good()), offCmd(good(offSite))));
  assert.equal(all.length, 9);
  assert.deepEqual(all.filter((c) => c.pass !== true).map((c) => c.check), []);
  assert.equal(passOf(all), true);
  for (const c of all) assert.equal(checkResult(resultOf({ meta: META, platform: null, ok: true, pass: true, stage: "done", reason: null, ms: 1, cases: ["one"], checks: [c] })), null, lineOf(c));
  const failing = (r: CaseJson) => caseOneChecks(r).filter((c) => c.pass === false).map((c) => c.check.replace(/^one: /, ""));
  const active = evs(["tabCreated", { id: 7, windowId: 5, active: true }], ["tabActivated", { id: 7, windowId: 5 }], ["tabRemoved", { id: 7 }]);
  assert.deepEqual(failing(one(cmd(good({ events: active })), offCmd(good(offSite)))), ["each helper tab opens inactive in the named tab's window", "no window gets the focus"]);
  const elsewhere = evs(["tabCreated", { id: 7, windowId: 6, active: false }], ["tabRemoved", { id: 7 }]);
  assert.deepEqual(failing(one(cmd(good({ events: elsewhere })), offCmd(good(offSite)))), ["each helper tab opens inactive in the named tab's window"]);
  const window = evs(["windowCreated", { id: 8, type: "normal" }], ["tabCreated", { id: 7, windowId: 8, active: true }], ["windowsAtTab", { n: 2 }], ["tabRemoved", { id: 7 }], ["windowRemoved", { id: 8 }]);
  assert.ok(failing(one(cmd(good({ events: window })), offCmd(good(offSite)))).includes("Chrome opens no new window"));
  const focus = evs(["tabCreated", { id: 7, windowId: 5, active: false }], ["focusChanged", { id: 5 }], ["tabRemoved", { id: 7 }]);
  assert.deepEqual(failing(one(cmd(good({ events: focus, after: [W(5, true, [1, 2])] })), offCmd(good(offSite)))), ["no window gets the focus"]);
  assert.deepEqual(failing(one(cmd(good({ sampler: read({ samples: [{ t: 10, pid: OTHER }, { t: 150, pid: CHROME }, { t: 180, pid: OTHER }] }) })), offCmd(good(offSite)))), ["Chrome is not brought to the front"]);
  const left = evs(["tabCreated", { id: 7, windowId: 5, active: false }]);
  assert.deepEqual(failing(one(cmd(good({ events: left, after: [W(5, false, [1, 2, 7])] })), offCmd(good(offSite)))), ["each helper tab is gone at the end"]);
  assert.deepEqual(failing(one(cmd(good(), { fileRight: false }), offCmd(good(offSite)))), ["the on-list hop passes and the file is right"]);
  assert.deepEqual(failing(one(cmd(good()), offCmd(good({ site: [...offSite.site, { host: "b", path: "/report.pdf?via=off", mode: "navigate" }] })))), ["the off-list hop is refused with the README's text, and the host off the list gets no request"]);
  assert.deepEqual(failing(one(cmd(good()), offCmd(good(offSite), { text: false }))), ["the off-list hop is refused with the README's text, and the host off the list gets no request"]);
  const unmeasured = caseOneChecks(one(cmd(good({ sampler: read({ samples: [{ t: 10, pid: CHROME }] }) })), offCmd(good({ ...offSite, sampler: read({ samples: [{ t: 10, pid: CHROME }] }) }))));
  assert.equal(unmeasured.find((c) => /front/.test(c.check))!.pass, null);
  assert.equal(passOf(unmeasured), null);
  assert.match(lineOf(unmeasured.find((c) => /front/.test(c.check))!), /^NOT MEASURED .*another app must be in front/);
  assert.ok(caseOneChecks(null).every((c) => c.pass === null));
});

test("case two's and case popup's checks: refused, the helper in the last tab's window and closed (two), no tab (popup); no window, focus, front or request", () => {
  const two = (g: Gathered, more: Partial<CommandJson> = {}): CaseJson => ({ setup: "ok", commands: { download: cmd(g, { ok: false, code: "error", class: "helper outside the window", text: true, status: null, bytes: null, ...more }) }, window: 6, windowType: "normal" });
  const g2 = (over: Partial<Gathered> = {}) => good({ before: [W(5, false, [1, 2]), W(6, false, [3])], after: [W(5, false, [1, 2]), W(6, false, [3])], window: 6, site: [],
    events: evs(["tabCreated", { id: 7, windowId: 6, active: false }], ["windowsAtTab", { n: 2 }], ["tabRemoved", { id: 7 }]), ...over });
  const c2 = caseTwoChecks(two(g2()), "abcd1234");
  assert.deepEqual(c2.filter((c) => c.pass !== true).map((c) => c.check), []);
  assert.equal(caseTwoChecks(two(g2(), { text: false }), "abcd1234")[0].pass, false);
  assert.equal(caseTwoChecks(two(g2({ events: evs(["tabCreated", { id: 7, windowId: 5, active: false }], ["tabRemoved", { id: 7 }]) })), "x")[1].pass, false, "in the named tab's window, not the last tab's");
  const pop = (g: Gathered, more: Partial<CommandJson> = {}): CaseJson => ({ setup: "ok", commands: { download: cmd(g, { ok: false, code: null, class: "no background tab", text: true, status: null, bytes: null, ...more }) }, window: 6, windowType: "popup" });
  const gp = (over: Partial<Gathered> = {}) => good({ before: [W(5, false, [1, 2]), W(6, false, [3], "popup")], after: [W(5, false, [1, 2]), W(6, false, [3], "popup")], window: null, site: [], events: [], ops: [], ...over });
  const cp = casePopupChecks(pop(gp()));
  assert.deepEqual(cp.filter((c) => c.pass !== true).map((c) => c.check), []);
  assert.equal(casePopupChecks(pop(gp({ events: evs(["tabCreated", { id: 7, windowId: 5, active: false }], ["tabRemoved", { id: 7 }]) })))[1].pass, false, "a tab opened");
  assert.equal(casePopupChecks(pop(gp({ ops: ["t req r1 tabs.create"] })))[1].pass, false, "the relay asked for a tab");
  assert.equal(casePopupChecks({ setup: "the popup did not open", commands: { download: null }, window: null, windowType: null })[0].pass, null);
});

test("the site's facts and the relay's requests: counts, order with no query, navigations; the daemon's req lines only", () => {
  assert.deepEqual(siteFacts([{ host: "a", path: "/favicon.ico", mode: "no-cors" }]), { a: 0, b: 0, c: 0, other: 0, order: "", navigate: false });
  assert.equal(siteFacts([{ host: "a", path: "/hop-on?d=1", mode: "cors" }]).navigate, false);
  assert.deepEqual(relayOps(["t req r1 windows.create", "t res r1 windows.create after 3 ms", "t req r2 windows.update", "t req r3 tabs.update"]), { tabsCreate: 0, windowsCreate: 1, windowsUpdate: 1, tabsUpdate: 1 });
});

test("the host shims of the probe's Chrome: its children that run this checkout's bin with host; the same one later", () => {
  const rows = parsePs([
    "  900     1  01:00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/x",
    "  950   900  00:50 /usr/local/bin/node --disable-sigusr1 /c/bin/agent-browser.js host chrome-extension://ifhfjdmdbgbnmllffiadajepajbcdnai/",
    "  951   800  00:50 /usr/local/bin/node --disable-sigusr1 /c/bin/agent-browser.js host chrome-extension://ifhfjdmdbgbnmllffiadajepajbcdnai/",
    "  952   900  00:50 /usr/local/bin/node --disable-sigusr1 /other/bin/agent-browser.js host x",
    "  bad line",
  ].join("\n"));
  assert.equal(rows.length, 4);
  assert.deepEqual(shimsOf(rows, 900, "/c/bin/agent-browser.js"), [950]);
  assert.equal(sameShim(rows, 950, 50, "/c/bin/agent-browser.js"), true);
  assert.equal(sameShim(rows, 950, 51, "/c/bin/agent-browser.js"), false, "a younger process of that pid is another one");
});

test("the result: its keys in order; the check refuses a path, an address, a long id and an unknown key; the mask keeps the rest", () => {
  const r = resultOf({ meta: META, platform: { os: "darwin", arch: "arm64", node: "26.1.0", release: "25.0.0" }, ok: true, pass: true, stage: "done", reason: null, ms: 5, cases: ["one"] });
  assert.deepEqual(Object.keys(r), [...RESULT_KEYS]);
  assert.equal(checkResult(r), null);
  for (const bad of ["/opt/x", "a\\b", "x@y", "a".repeat(41)]) assert.notEqual(checkResult({ ...r, reason: bad }), null, bad);
  assert.equal(checkResult({ ...r, runs: { "a b": 1 } }), "runs.<key>");
  const m = maskResult({ ...r, detail: "/tmp/x", runs: { one: { setup: "ok" } } });
  assert.deepEqual([m.value.detail, m.masked, (m.value.runs as any).one.setup], ["<masked>", ["detail"], "ok"]);
});

function probe(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [PROBE, ...args], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const kill = setTimeout(() => c.kill("SIGKILL"), 60_000);
    c.stdout!.on("data", (d) => { stdout += d; });
    c.stderr!.on("data", (d) => { stderr += d; });
    c.on("close", (code) => { clearTimeout(kill); resolve({ code, stdout, stderr }); });
  });
}

test("the probe on Linux: the dry run (the receiver's package, the watch extension, the host files, the site, the relay, the CLI's and the library's flags, the pipe client), ok false: not the Mac; nothing stays", { skip: process.platform !== "linux" }, async () => {
  const tmp = tempDir("abhtt-");
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp };
    delete env[HOLD_ENV];
    const r = await probe([], env);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, "");
    const j = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(j), [...RESULT_KEYS]);
    assert.equal(checkResult(j), null);
    assert.deepEqual([j.probe, j.version, j.ok, j.pass, j.stage, j.platform.os, j.cases], ["mac-helper-tab-probe", 1, false, null, "dry", "linux", ["one"]]);
    assert.match(j.reason, /^not the Mac \(linux\): the dry run made the folder, the receiver's package/);
    assert.deepEqual([j.chrome, j.front, j.runs, j.checks], [null, null, null, null]);
    assert.deepEqual([j.receiver.version, j.receiver.idMatch], [AGENT_VERSION, true]);
    const pdf = (status: number, to: string | null, isPdf = false) => ({ status, to, pdf: isPdf });
    assert.deepEqual(j.dry, {
      receiver: { idFromKey: true }, watch: { idFromKey: true, worker: true }, host: { wrapper: true, manifest: true, downloads: true },
      site: { start: pdf(200, null), opener: pdf(200, null), pdf: pdf(200, null, true), hopOn: pdf(302, "c"), hopOff: pdf(302, "b"), wrongHost: pdf(421, null), missing: pdf(404, null) },
      relay: { socket: true, running: true },
      wiring: { cli: "unreachable", lib: "unreachable", cliClass: "not ready", cli503: true, lib503: true, noSocket503: false, noSocketClass: "no socket" },
      pipe: { version: "1.0.0.0", unknown: "no such method", closes: { how: "closed", groupLeft: false }, stays: { how: "terminated", groupLeft: false }, late: "the pipe closed" },
    });
    assert.deepEqual(j.cleanup, { chromes: 2, tools: 2, killedGroups: 0, relayExit: 0, shims: 0, shimsLeft: 0, leftAtEnd: 0, folderRemoved: true });
    assert.ok(!r.stdout.includes(tmp) && !r.stdout.includes(homedir()), "no path of the box in the output");
    assert.deepEqual(readdirSync(tmp), [], "the probe's folder is gone");
  } finally { rmSync(tmp, { recursive: true, force: true }); done(tmp); }
});

function hold(env: NodeJS.ProcessEnv, signal?: NodeJS.Signals) {
  return new Promise<{ code: number | null; json: any; pids: number[] }>((resolve) => {
    const c = spawn(process.execPath, [PROBE], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "", pids: number[] = [];
    const kill = setTimeout(() => c.kill("SIGKILL"), 40_000);
    c.stdout!.on("data", (d) => { out += d; });
    c.stderr!.on("data", (d) => {
      err += d;
      const m = /dry-hold: stand-in pid (\d+) relay pid (\d+)/.exec(err);
      if (m && !pids.length) { pids = [Number(m[1]), Number(m[2])]; if (signal) c.kill(signal); }
    });
    c.on("close", (code) => { clearTimeout(kill); let json = null; try { json = JSON.parse(out); } catch {} resolve({ code, json, pids }); });
  });
}
async function gone(pid: number, ms = 5000): Promise<boolean> {
  for (const end = Date.now() + ms; existsSync(`/proc/${pid}`);) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 20)); }
  return true;
}

test("the cleanup at the time limit and at SIGTERM: the stand-in browser and the relay stop, and the folder goes", { skip: process.platform !== "linux" }, async () => {
  assert.ok(TIME_LIMIT_MS <= 150_000);
  for (const sig of [undefined, "SIGTERM"] as const) {
    const tmp = tempDir("abhth-");
    try {
      const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, [HOLD_ENV]: sig ? "20000" : "4000" };
      const r = await hold(env, sig);
      assert.equal(r.pids.length, 2, String(sig));
      if (sig) assert.equal(r.code, 143);
      else {
        assert.equal(r.code, 1);
        assert.deepEqual([r.json.ok, r.json.stage, r.json.reason, r.json.cleanup], [false, "dry-hold", "the time limit of 4 s for the whole run", { atStop: true, leftAtStop: 2, folderRemoved: true }]);
        assert.equal(checkResult(r.json), null);
      }
      for (const pid of r.pids) assert.ok(await gone(pid), `${sig ?? "limit"}: pid ${pid} is gone`);
      assert.deepEqual(readdirSync(tmp), [], `${sig ?? "limit"}: the folder is gone`);
    } finally { rmSync(tmp, { recursive: true, force: true }); done(tmp); }
  }
});

test("a bad argument: exit 2, the usage on stderr, and the JSON says why", async () => {
  const r = await probe(["--x"], process.env);
  assert.equal(r.code, 2);
  assert.deepEqual([JSON.parse(r.stdout).ok, JSON.parse(r.stdout).stage], [false, "args"]);
  assert.match(r.stderr, /usage: node test\/live\/mac-helper-tab-probe\/probe\.ts \[--two-windows\] \[--popup\]/);
});

test("the probe's own reads: its Chrome only on the pipe, never a port; no public site; the site on 127.0.0.1", () => {
  const code = readFileSync(PROBE, "utf8").split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
  assert.ok(!/remote-debugging-port|--load-extension|sudo|DevToolsSecurity|tccutil|defaults write|https:\/\//.test(code));
  assert.equal((code.match(/spawn\(bin, args/g) ?? []).length, 1, "one spawn of a browser: on the pipe");
  assert.match(code, /stdio: \["ignore", "ignore", "ignore", "pipe", "pipe"\]/);
  assert.match(code, /server\.listen\(0, "127\.0\.0\.1"/);
});
