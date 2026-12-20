// The pure parts of probe.ts (test/live/README.md, "The Mac helper tab probe"): no process, no file and no network, so
// that test/mac-helper-tab-probe.test.ts runs them on Linux in `npm test`.

import { AGENT_ARGS } from "../../../src/agent.ts";
import { sitePrefs } from "../../../src/service/unit/unit.ts";
import { NOT_NORMAL_WINDOW } from "../../../src/relay/model.ts";
import { clean, scrub, type Meta, type Platform } from "../mac-peer-probe/parts.ts";
import { extensionIdOf, frontOf, splitFrames, STANDIN_BROWSER } from "../mac-signin-window-probe/parts.ts";

export { clean, extensionIdOf, frontOf, NOT_NORMAL_WINDOW, scrub, splitFrames, STANDIN_BROWSER, type Meta, type Platform };

export const PROBE_VERSION = 1;
export const TIME_LIMIT_MS = 150_000;
export const RESERVE_MS = 20_000;
export const CASE_MIN_MS = 20_000;
export const QUICK_MS = 5_000;
export const CHROME_START_MS = 20_000;
export const CALL_MS = 5_000;
export const LINK_MS = 30_000;
// agent-browser's own limit of a download is 60 s.
export const COMMAND_MS = 70_000;
export const SETTLE_MS = 700;
export const SETUP_SETTLE_MS = 1_000;
export const CLOSE_WAIT_MS = 5_000;
export const GIVE_BACK_MAX = 8;
// The give-back watcher's poll (src/watchback.ts).
export const FRONT_POLL_S = 0.025;
// kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements (CGWindow.h).
export const WINDOW_LIST_OPTIONS = 17;
export const WINDOW_EVERY_POLLS = 2;
export const BEAT_MS = 200;
export const MAX_GAP_MS = 1_000;
export const RESULT_MAX_BYTES = 96 * 1024;
export const TEXT_MAX = 256 * 1024;
// sun_path on the Mac: 104 bytes with its NUL.
export const MAX_SOCKET_PATH = 103;

export const MAC_BUNDLE = "/Applications/Google Chrome.app";
export const MAC_CHROME = `${MAC_BUNDLE}/Contents/MacOS/Google Chrome`;
export const OSASCRIPT = "/usr/bin/osascript";
// Linux only: the cleanup test's seam (a dry run that holds, and a short time limit that counts from the hold).
export const HOLD_ENV = "AB_HELPER_PROBE_DRY_HOLD";
export const holdMs = (text: string): number | null => (/^[0-9]{4,5}$/.test(text) && Number(text) >= 1000 && Number(text) <= 30_000 ? Number(text) : null);

export const CASES = {
  one: {
    flag: null,
    windows: "ONE Chrome window at the top left of the main screen (1000 by 700), with a white page \"agent-browser test window\"; the test tabs open in it as background tabs, so the white page stays in front",
  },
  two: {
    flag: "--two-windows",
    windows: "ONE more Chrome window that opens without the focus (Chrome's own size and place), with a white page \"agent-browser test page\"; it closes at the case's end",
  },
  popup: {
    flag: "--popup",
    windows: "ONE small popup window (420 by 320, near the top left) with a white page \"agent-browser test popup\"; it closes at the case's end",
  },
} as const;
export type CaseName = keyof typeof CASES;
export const CASE_NAMES = Object.keys(CASES) as CaseName[];

export function parseArgs(argv: readonly string[]): { cases: CaseName[] } | { error: string } {
  const cases: CaseName[] = ["one"];
  for (const a of argv) {
    const c = CASE_NAMES.find((n) => CASES[n].flag === a);
    if (!c) return { error: `unknown argument ${JSON.stringify(clean(a).slice(0, 40))}` };
    if (cases.includes(c)) return { error: `${a} twice` };
    cases.push(c);
  }
  return { cases: CASE_NAMES.filter((n) => cases.includes(n)) };
}

export const USAGE = `usage: node test/live/mac-helper-tab-probe/probe.ts [${CASE_NAMES.map((n) => CASES[n].flag).filter(Boolean).join("] [")}]`;

export function planLines(cases: readonly CaseName[]): string[] {
  return [
    "mac-helper-tab-probe: the windows of this run (each closes by itself; please do not click or type in them):",
    ...cases.map((c) => `  case ${c}${CASES[c].flag ? ` (${CASES[c].flag})` : ""}: ${CASES[c].windows}`),
    "  Chrome can come to the front at its start or at a case's set-up for a moment: the probe gives the front back to your app.",
  ];
}

export const WINDOW = { left: 0, top: 0, width: 1000, height: 700 } as const;
export const POPUP_FEATURES = "popup,width=420,height=320,left=60,top=60";

// Keep in step with macChromeArgs (src/service/unit/unit.ts): the agent Chrome's own flags on the Mac.
export function chromeArgs(profile: string, start: string): string[] {
  return [`--user-data-dir=${profile}`, ...AGENT_ARGS, "--silent-debugger-extension-api", "--lang=en-US",
    `--window-position=${WINDOW.left},${WINDOW.top}`, `--window-size=${WINDOW.width},${WINDOW.height}`,
    "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--use-mock-keychain", "--disable-breakpad", start];
}

export const downloadPrefs = (folder: string) => JSON.stringify(sitePrefs({}, folder));

export const SCOPE = "probe";
export const LIST = ["a.localhost", "c.localhost"] as const;
export const OFF_HOST = "b.localhost";
export const SCOPES = { lists: { ht: [...LIST] }, scopes: { [SCOPE]: "ht" }, default: null };

export const PDF = Buffer.from("%PDF-1.4\n% a made-up report of the helper tab probe\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");

const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="data:,">
<style>html,body{margin:0;height:100%;background:#fff;color:#222;font:18px sans-serif}main{margin:40px}button{font-size:16px}</style></head><body><main>${body}</main></body></html>`;
export const START_PAGE = page("agent-browser test window", "<h1>agent-browser test window</h1><p>A probe measures the download helper tab in this window. It closes by itself.</p><p>Please do not click or type here.</p>");
export const OPENER_PAGE = page("agent-browser test page", `<h1>agent-browser test page</h1><p>The probe's named tab.</p><button id="popup" onclick="window.open('/popup', 'abprobe', '${POPUP_FEATURES}')">popup</button>`);
export const POPUP_PAGE = page("agent-browser test popup", "<h1>agent-browser test popup</h1><p>A probe's popup. It closes by itself.</p>");

export type SiteAnswer = { status: number; headers: Record<string, string>; body: string | Buffer };

export function siteAnswer(url: string, host: string | undefined, port: number): SiteAnswer {
  const html = (body: string): SiteAnswer => ({ status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, body });
  const path = url.split("?")[0];
  if (host === `127.0.0.1:${port}`) return path === "/start" ? html(START_PAGE) : { status: 404, headers: {}, body: "" };
  if (![...LIST, OFF_HOST].some((h) => host === `${h}:${port}`)) return { status: 421, headers: {}, body: "" };
  const go = (to: string): SiteAnswer => ({ status: 302, headers: { location: to, "cache-control": "no-store" }, body: "" });
  if (path === "/opener") return html(OPENER_PAGE);
  if (path === "/popup") return html(POPUP_PAGE);
  if (path === "/report.pdf") return { status: 200, headers: { "content-type": "application/pdf", "cache-control": "no-store" }, body: PDF };
  if (path === "/hop-on") return go(`http://c.localhost:${port}/report.pdf?via=on`);
  if (path === "/hop-off") return go(`http://${OFF_HOST}:${port}/report.pdf?via=off`);
  return { status: 404, headers: {}, body: "" };
}

export type SiteRow = { host: string; path: string; mode: string | null };
export function hostLetter(host: string | undefined, port: number): string {
  for (const h of [...LIST, OFF_HOST]) if (host === `${h}:${port}`) return h[0];
  return host === `127.0.0.1:${port}` ? "local" : "other";
}

export const offHopText = (url: string) => `refusing download from ${url}: it redirects to ${OFF_HOST}, which is not on the allowlist. Ask the operator to add ${OFF_HOST} to your browser list.`;
export const outsideText = (id: string) =>
  `Chrome opened the helper tab outside the window of tab ${id}, so agent-browser closed it: agent-browser loads a download in an inactive helper tab in the window of tab ${id}, and it never opens a window for it`;

export function errorClass(message: string): string {
  if (message.includes(NOT_NORMAL_WINDOW)) return "no background tab";
  if (/Chrome opened the helper tab outside the window of tab/.test(message)) return "helper outside the window";
  if (/it redirects to .*, which is not on the allowlist/.test(message)) return "off-list hop";
  if (/no answer before its limit|timed out|timeout|no response after/i.test(message)) return "timeout";
  if (/not on the allowlist|not allowed/i.test(message)) return "not allowed";
  if (/HTTP 503|is not ready/.test(message)) return "not ready";
  if (/ECONNREFUSED|ENOENT/.test(message)) return "no socket";
  if (/not connected|disconnected|connection closed|did not answer/i.test(message)) return "not connected";
  if (/needs a window of tab/.test(message)) return "no window of the tab";
  if (/HTTP \d+/.test(message)) return "http status";
  return "other";
}

// No permission: the worker sees no URL and no title of a tab.
export const WATCH_SW = `"use strict";
const boot = Math.random().toString(36).slice(2, 10);
const ALL = { windowTypes: ["normal", "popup", "panel", "app", "devtools"] };
const log = [];
let seq = 0;
const add = (e) => { e.seq = ++seq; e.t = Date.now(); log.push(e); if (log.length > 4000) log.shift(); };
chrome.windows.onCreated.addListener((w) => add({ ev: "windowCreated", id: w.id, type: w.type, focused: w.focused === true }), ALL);
chrome.windows.onRemoved.addListener((id) => add({ ev: "windowRemoved", id }), ALL);
chrome.windows.onFocusChanged.addListener((id) => add({ ev: "focusChanged", id }), ALL);
chrome.tabs.onCreated.addListener((tab) => {
  add({ ev: "tabCreated", id: tab.id, windowId: tab.windowId, active: tab.active === true });
  chrome.windows.getAll(ALL).then((ws) => add({ ev: "windowsAtTab", tab: tab.id, n: ws.length }), () => {});
});
chrome.tabs.onRemoved.addListener((id, info) => add({ ev: "tabRemoved", id, windowId: info && info.windowId }));
chrome.tabs.onActivated.addListener((info) => add({ ev: "tabActivated", id: info.tabId, windowId: info.windowId }));
const winOf = (w) => ({ id: w.id, type: w.type, focused: w.focused === true, state: w.state, tabs: (w.tabs || []).map((t) => ({ id: t.id, active: t.active === true })) });
self.watch = {
  mark: () => ({ boot, seq }),
  since: (n) => ({ boot, events: log.filter((e) => e.seq > n) }),
  snapshot: async () => ({ boot, windows: (await chrome.windows.getAll(Object.assign({ populate: true }, ALL))).map(winOf) }),
};
`;

export function watchManifest(keyB64: string): string {
  return JSON.stringify({ manifest_version: 3, name: "ab helper tab probe watch", version: "1.0", key: keyB64, background: { service_worker: "sw.js" } }, null, 2);
}

export type WatchEvent = { ev: string; seq: number; t: number; id?: number; windowId?: number; active?: boolean; type?: string; focused?: boolean; tab?: number; n?: number };
export type WatchWindow = { id: number; type: string; focused: boolean; state: string; tabs: { id: number; active: boolean }[] };

// Traps (src/watchback.ts): AppKit's news of the front app comes only while the run loop spins, and with no input source
// runUntilDate returns at once; JXA on macOS 27 gives some numbers as decimal strings. The window list's owner pid and
// layer need no Screen Recording right; a window's name would, and the sampler never reads it.
export const FRONT_SAMPLER_JXA = `ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run(argv) {
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  let lastLine = 0;
  const write = (line) => { out.writeData($(line + "\\n").dataUsingEncoding($.NSUTF8StringEncoding)); lastLine = Date.now(); };
  if (argv.length !== 3 || !/^[1-9][0-9]{3,6}$/.test(argv[0]) || !/^[1-9][0-9]{0,8}$/.test(argv[1]) || !/^\\/.*[^\\/]\\.app$/.test(argv[2])) { write("end usage"); return; }
  const end = Date.now() + Number(argv[0]), chrome = Number(argv[1]);
  const nil = (o) => o === undefined || o === null || (typeof o.isNil === "function" && o.isNil());
  const num = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[0-9]+$/.test(v) ? Number(v) : NaN);
  const text = (o) => { if (nil(o)) return null; const v = ObjC.unwrap(o); return typeof v === "string" ? v : null; };
  const pathOf = (url) => (nil(url) ? null : text(url.URLByStandardizingPath.path));
  const bundle = pathOf($.NSURL.fileURLWithPath(argv[2]));
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(chrome);
  write("agent " + Date.now() + " " + (!nil(app) && !app.isTerminated && bundle !== null && pathOf(app.bundleURL) === bundle ? "yes" : "no"));
  const PID = $("kCGWindowOwnerPID"), LAYER = $("kCGWindowLayer");
  const windows = () => {
    try {
      const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(${WINDOW_LIST_OPTIONS}, 0));
      const c = num(list.count);
      if (!Number.isFinite(c) || c < 0) return -1;
      let n = 0;
      for (let i = 0; i < c; i++) {
        const d = list.objectAtIndex(i);
        const pid = num(ObjC.unwrap(d.objectForKey(PID))), layer = num(ObjC.unwrap(d.objectForKey(LAYER)));
        if (!Number.isFinite(pid) || !Number.isFinite(layer)) return -1;
        if (pid === chrome && layer === 0) n++;
      }
      return n;
    } catch (e) { return -1; }
  };
  const ws = $.NSWorkspace.sharedWorkspace;
  let last = -1, lastWindows = -2;
  for (let polls = 1; Date.now() < end; polls++) {
    const spun = Date.now();
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(${FRONT_POLL_S}));
    const rest = ${FRONT_POLL_S} - (Date.now() - spun) / 1000;
    if (rest > 0.002) $.NSThread.sleepForTimeInterval(rest);
    const a = ws.frontmostApplication;
    const p = nil(a) ? 0 : num(a.processIdentifier);
    const pid = p > 0 ? p : 0;
    if (pid !== last) { write("front " + Date.now() + " " + pid); last = pid; }
    if (polls % ${WINDOW_EVERY_POLLS} === 0) { const n = windows(); if (n !== lastWindows) { write("windows " + Date.now() + " " + n); lastWindows = n; } }
    if (Date.now() - lastLine >= ${BEAT_MS}) write("beat " + Date.now());
  }
  write("end limit");
}`;

export type FrontSample = { t: number; pid: number };
export type SamplerRead = { agent: boolean | null; samples: FrontSample[]; beats: number[]; windows: { t: number; n: number }[] };
export function parseSampler(text: string): SamplerRead {
  const out: SamplerRead = { agent: null, samples: [], beats: [], windows: [] };
  for (const line of text.split("\n")) {
    const l = line.trim();
    let m = /^front ([0-9]{12,14}) ([0-9]{1,9})$/.exec(l);
    if (m) { out.samples.push({ t: Number(m[1]), pid: Number(m[2]) }); continue; }
    if ((m = /^beat ([0-9]{12,14})$/.exec(l))) { out.beats.push(Number(m[1])); continue; }
    if ((m = /^windows ([0-9]{12,14}) (-1|[0-9]{1,4})$/.exec(l))) { out.windows.push({ t: Number(m[1]), n: Number(m[2]) }); continue; }
    if ((m = /^agent [0-9]{12,14} (yes|no)$/.exec(l))) out.agent = m[1] === "yes";
  }
  return out;
}
export const sampledAfter = (r: SamplerRead, t: number) => r.beats.some((b) => b > t) || r.samples.some((x) => x.t > t) || r.windows.some((x) => x.t > t);

export type Gathered = {
  before: WatchWindow[] | null; after: WatchWindow[] | null; events: WatchEvent[] | null; restarted: boolean;
  window: number | null;
  sampler: SamplerRead | null; alive: boolean; t0: number; t1: number; chromePid: number | null;
  site: SiteRow[]; ops: string[];
};

export function focusedOf(ws: WatchWindow[] | null): number | null {
  if (!ws) return null;
  return ws.find((w) => w.focused)?.id ?? 0;
}
const tabCount = (ws: WatchWindow[] | null) => (ws ? ws.reduce((n, w) => n + w.tabs.length, 0) : null);

export function factsOf(g: Gathered) {
  // A worker that started again lost its log.
  const ev = g.events && !g.restarted ? g.events : null;
  const of = (name: string) => (ev ? ev.filter((e) => e.ev === name) : []);
  const created = of("tabCreated"), removedIds = new Set(of("tabRemoved").map((e) => e.id));
  const during = ev ? (of("windowsAtTab").length ? Math.max(...of("windowsAtTab").map((e) => e.n ?? 0)) : (g.before ? g.before.length + of("windowCreated").length : null)) : null;
  const helper = ev ? {
    tabs: created.length,
    inactive: created.filter((e) => e.active === false).length,
    inWindow: g.window === null ? null : created.filter((e) => e.windowId === g.window).length,
    removed: created.filter((e) => removedIds.has(e.id)).length,
  } : null;
  const windows = { before: g.before?.length ?? null, during, after: g.after?.length ?? null, created: ev ? of("windowCreated").length : null, removed: ev ? of("windowRemoved").length : null };
  const fb = focusedOf(g.before), fa = focusedOf(g.after);
  const focus = { events: ev ? of("focusChanged").length : null, activations: ev ? of("tabActivated").length : null, before: fb, after: fa, same: fb === null || fa === null ? null : fb === fa };
  const tabs = { before: tabCount(g.before), after: tabCount(g.after) };
  return { helper, windows, os: osWindowFacts(g.sampler, g.t0, g.t1, g.alive), focus, tabs, front: frontFacts(g.sampler, g.t0, g.t1, g.chromePid, g.alive), site: siteFacts(g.site), relay: relayOps(g.ops) };
}
export type Facts = ReturnType<typeof factsOf>;

export function samplerSpan(r: SamplerRead | null, t0: number, t1: number, alive: boolean): { why: string | null; gapMs: number | null } {
  if (!r) return { why: "no sampler", gapMs: null };
  if (!alive) return { why: "the sampler stopped", gapMs: null };
  if (!sampledAfter(r, t1)) return { why: "no line of the sampler after the command", gapMs: null };
  const times = [...r.samples.map((x) => x.t), ...r.beats, ...r.windows.map((x) => x.t)].sort((a, b) => a - b);
  const from = times.findLastIndex((t) => t <= t0), to = times.findIndex((t) => t > t1);
  if (from < 0) return { why: "no line of the sampler before the command", gapMs: null };
  let gapMs = 0;
  for (let i = from + 1; i <= to; i++) gapMs = Math.max(gapMs, times[i] - times[i - 1]);
  return { why: gapMs > MAX_GAP_MS ? `the sampler stalled for ${gapMs} ms` : null, gapMs };
}

export function frontFacts(r: SamplerRead | null, t0: number, t1: number, chromePid: number | null, alive: boolean) {
  const span = samplerSpan(r, t0, t1, alive);
  const none = (why: string) => ({ before: null, after: null, changes: null, chromeSeen: null, measured: false, why, gapMs: span.gapMs });
  if (span.why || !r || chromePid === null) return none(span.why ?? "no pid of the probe's Chrome");
  if (r.agent !== true) return none(r.agent === false ? "the pid is not a running app of the Chrome bundle" : "the sampler did not check the pid");
  const at = (t: number) => { let pid: number | null = null; for (const s of r.samples) if (s.t <= t) pid = s.pid; return pid; };
  const b = at(t0), a = at(t1), inside = r.samples.filter((s) => s.t > t0 && s.t <= t1);
  const before = frontOf(b, chromePid), after = frontOf(a, chromePid);
  if (before !== "other") return { ...none(`the front app before was ${before ?? "not read"} (another app must be in front)`), before, after };
  return { before, after, changes: inside.length, chromeSeen: inside.some((s) => s.pid === chromePid) || a === chromePid, measured: true, why: null, gapMs: span.gapMs };
}

export function osWindowFacts(r: SamplerRead | null, t0: number, t1: number, alive: boolean) {
  const span = samplerSpan(r, t0, t1, alive);
  const none = (why: string) => ({ before: null, max: null, after: null, measured: false, why, gapMs: span.gapMs });
  if (span.why || !r) return none(span.why ?? "no sampler");
  if (r.agent !== true) return none(r.agent === false ? "the pid is not a running app of the Chrome bundle" : "the sampler did not check the pid");
  const at = (t: number) => { let n: number | null = null; for (const w of r.windows) if (w.t <= t) n = w.n; return n; };
  const before = at(t0), after = at(t1), inside = r.windows.filter((w) => w.t > t0 && w.t <= t1).map((w) => w.n);
  if (before === null || after === null || before < 0 || after < 0 || inside.some((n) => n < 0)) return none("the window list did not read");
  if (before < 1) return none("the window server shows no on-screen window of the probe's Chrome before the command");
  return { before, max: Math.max(before, ...inside), after, measured: true, why: null, gapMs: span.gapMs };
}

export function siteFacts(rows: readonly SiteRow[]) {
  const real = rows.filter((r) => !r.path.startsWith("/favicon.ico"));
  const n = (h: string) => real.filter((r) => r.host === h).length;
  return { a: n("a"), b: n("b"), c: n("c"), other: real.length - n("a") - n("b") - n("c"), order: real.map((r) => `${r.host} ${r.path.split("?")[0].replace(/^\//, "")}`).join(", "), navigate: real.length > 0 && real.every((r) => r.mode === "navigate") };
}

export function relayOps(lines: readonly string[]) {
  const req = lines.map((l) => /^\S+ req \S+ (\S+)/.exec(l)?.[1]).filter((x): x is string => !!x);
  const n = (op: string) => req.filter((x) => x === op).length;
  return { tabsCreate: n("tabs.create"), windowsCreate: n("windows.create"), windowsUpdate: n("windows.update"), tabsUpdate: n("tabs.update") };
}

export type Check = { check: string; pass: boolean | null; line: string };

export type CommandJson = {
  ok: boolean | null; code: string | null; class: string | null; text: boolean | null; status: number | null; bytes: number | null;
  fileRight: boolean | null; fileLeft: boolean | null; ms: number; facts: Facts | null;
};

export type CaseJson = { setup: string; commands: Record<string, CommandJson | null>; window: number | null; windowType: string | null };

const verdict = (xs: (boolean | null)[]): boolean | null => (xs.some((x) => x === false) ? false : xs.every((x) => x === true) ? true : null);
const all = (cs: (CommandJson | null)[], f: (c: CommandJson, x: Facts) => boolean | null): boolean | null =>
  verdict(cs.map((c) => (c && c.facts ? f(c, c.facts) : null)));

function noWindow(name: string, cs: (CommandJson | null)[], want: number | null): Check {
  const pass = all(cs, (_c, x) => (x.windows.created === null || x.windows.before === null || x.windows.after === null ? null
    : x.windows.created === 0 && x.windows.before === x.windows.after && (x.windows.during ?? x.windows.before) === x.windows.before && (want === null || x.windows.before === want)));
  const nums = cs.map((c) => (c?.facts ? `${c.facts.windows.before ?? "?"}, ${c.facts.windows.during ?? "?"}, ${c.facts.windows.after ?? "?"}` : "not read")).join("; ");
  const made = cs.reduce((n, c) => n + (c?.facts?.windows.created ?? 0), 0);
  return { check: `${name}: Chrome opens no new window`, pass, line: `windows before, during, after: ${nums}; ${made} created; the relay's windows.create: ${cs.reduce((n, c) => n + (c?.facts?.relay.windowsCreate ?? 0), 0)}` };
}

const each = (cs: (CommandJson | null)[], labels: readonly string[], f: (x: Facts) => string) =>
  cs.map((c, i) => `${labels[i] ? `${labels[i]}: ` : ""}${c?.facts ? f(c.facts) : "not read"}`).join("; ");

function noOsWindow(name: string, cs: (CommandJson | null)[], labels: readonly string[] = []): Check {
  const pass = all(cs, (_c, x) => (!x.os.measured ? null : x.os.max === x.os.before && x.os.after === x.os.before));
  return { check: `${name}: the window server shows no new window of the probe's Chrome`, pass,
    line: `on-screen windows of the probe's Chrome before, most during, after: ${each(cs, labels, (x) => (x.os.measured ? `${x.os.before}, ${x.os.max}, ${x.os.after}` : `not measured (${x.os.why})`))}` };
}

function noFocus(name: string, cs: (CommandJson | null)[]): Check {
  const pass = all(cs, (_c, x) => (x.focus.events === null || x.focus.same === null ? null
    : x.focus.events === 0 && x.focus.activations === 0 && x.focus.same && x.relay.windowsUpdate === 0 && x.relay.tabsUpdate === 0));
  const sum = (f: (x: Facts) => number | null) => cs.reduce((n, c) => n + (c?.facts ? f(c.facts) ?? 0 : 0), 0);
  const first = cs.find((c) => c?.facts)?.facts;
  return { check: `${name}: no window gets the focus`, pass,
    line: `${sum((x) => x.focus.events)} focus changes, ${sum((x) => x.focus.activations)} tab activations; the focused window ${first ? `${first.focus.before === 0 ? "none" : first.focus.before ?? "?"} before, ${first.focus.after === 0 ? "none" : first.focus.after ?? "?"} after` : "not read"}; the relay's windows.update and tabs.update: ${sum((x) => x.relay.windowsUpdate + x.relay.tabsUpdate)}` };
}

function notFront(name: string, cs: (CommandJson | null)[], labels: readonly string[] = []): Check {
  const pass = all(cs, (_c, x) => (!x.front.measured ? null : x.front.chromeSeen === false && x.front.after === x.front.before));
  return { check: `${name}: Chrome is not brought to the front`, pass,
    line: each(cs, labels, (x) => (x.front.measured
      ? `the front app ${x.front.before} before, ${x.front.after} after, ${x.front.changes} changes, the probe's Chrome in front: ${x.front.chromeSeen ? "yes" : "never"}, the longest gap of the sampler ${x.front.gapMs} ms`
      : `not measured (${x.front.why})`)) };
}

function noRequest(name: string, cs: (CommandJson | null)[]): Check {
  const pass = all(cs, (_c, x) => x.site.a + x.site.b + x.site.c + x.site.other === 0);
  return { check: `${name}: the site gets no request`, pass, line: `${cs.reduce((n, c) => n + (c?.facts ? c.facts.site.a + c.facts.site.b + c.facts.site.c + c.facts.site.other : 0), 0)} requests` };
}

export function caseOneChecks(r: CaseJson | null): Check[] {
  const on = r?.commands.on ?? null, off = r?.commands.off ?? null, both = [on, off];
  const setup = r?.setup === "ok";
  const checks: Check[] = [];
  checks.push({ check: "one: the on-list hop passes and the file is right", pass: !setup || !on ? null : on.ok === true && on.status === 200 && on.fileRight === true,
    line: on ? `${on.ok ? "ok" : `failed (${on.class})`}, status ${on.status ?? "none"}, ${on.bytes ?? 0} bytes (${PDF.length} served), the file is ${on.fileRight ? "right" : "not right"}, ${on.ms} ms` : `not run (${r?.setup ?? "no case"})` });
  const s = on?.facts?.site;
  checks.push({ check: "one: the on-list hop: one navigation to each host, and none to the host off the list", pass: !s ? null : s.order === "a hop-on, c report.pdf" && s.navigate && s.b === 0,
    line: s ? `the site saw: ${s.order || "nothing"}; ${s.navigate ? "each a navigation" : "not each a navigation"}; ${OFF_HOST} ${s.b}` : "not read" });
  const so = off?.facts?.site;
  checks.push({ check: "one: the off-list hop is refused with the README's text, and the host off the list gets no request", pass: !setup || !off || !so ? null : off.ok === false && off.code === "not_allowed" && off.text === true && so.b === 0 && off.fileLeft === false,
    line: off ? `${off.ok ? "not refused" : `refused (${off.code}, ${off.class})`}, the text ${off.text ? "is" : "is not"} the README's; ${OFF_HOST} got ${so?.b ?? "?"} requests; ${off.fileLeft ? "a file is left" : "no file"}, ${off.ms} ms` : "not run" });
  checks.push({ check: "one: each helper tab opens inactive in the named tab's window", pass: all(both, (_c, x) => (x.helper === null || x.helper.inWindow === null ? null : x.helper.tabs === 1 && x.helper.inactive === 1 && x.helper.inWindow === 1)),
    line: `${both.map((c, i) => `${i ? "off" : "on"}: ${c?.facts?.helper ? `${c.facts.helper.tabs} tab, ${c.facts.helper.inactive} inactive, ${c.facts.helper.inWindow} in the window ${r?.window ?? "?"}` : "not read"}`).join("; ")}` });
  checks.push({ check: "one: each helper tab is gone at the end", pass: all(both, (_c, x) => (x.helper === null || x.tabs.before === null ? null : x.helper.removed === x.helper.tabs && x.tabs.after === x.tabs.before)),
    line: `${both.map((c, i) => `${i ? "off" : "on"}: ${c?.facts?.helper ? `${c.facts.helper.removed} of ${c.facts.helper.tabs} closed, tabs ${c.facts.tabs.before} before, ${c.facts.tabs.after} after` : "not read"}`).join("; ")}` });
  checks.push(noWindow("one", both, 1), noOsWindow("one", both, ["on", "off"]), noFocus("one", both), notFront("one", both, ["on", "off"]));
  return checks;
}

export function caseTwoChecks(r: CaseJson | null, id: string | null): Check[] {
  const c = r?.commands.download ?? null, h = c?.facts?.helper ?? null;
  return [
    { check: "two: agent-browser refuses with the README's text", pass: !c || r?.setup !== "ok" ? null : c.ok === false && c.text === true,
      line: c ? `${c.ok ? "not refused" : `refused (${c.class})`}, the text ${c.text ? "is" : "is not"} the README's for the tab ${id ?? "?"}, ${c.ms} ms` : `not run (${r?.setup ?? "no case"})` },
    { check: "two: the helper tab opens inactive in the last tab's window, and agent-browser closes it", pass: !h || h.inWindow === null || !c?.facts ? null : h.tabs === 1 && h.inactive === 1 && h.inWindow === 1 && h.removed === 1 && c.facts.tabs.after === c.facts.tabs.before,
      line: h ? `${h.tabs} tab, ${h.inactive} inactive, ${h.inWindow} in the window ${r?.window ?? "?"}, ${h.removed} closed; tabs ${c?.facts?.tabs.before} before, ${c?.facts?.tabs.after} after` : "not read" },
    noWindow("two", [c], 2), noOsWindow("two", [c]), noFocus("two", [c]), notFront("two", [c]), noRequest("two", [c]),
  ];
}

export function casePopupChecks(r: CaseJson | null): Check[] {
  const c = r?.commands.download ?? null, x = c?.facts ?? null;
  return [
    { check: "popup: the relay refuses the helper tab (the last attached tab is in a popup window)", pass: !c || r?.setup !== "ok" ? null : c.ok === false && c.text === true,
      line: c ? `${c.ok ? "not refused" : `refused (${c.class})`}; the window of the last attached tab: ${r?.windowType ?? "not read"}, ${c.ms} ms` : `not run (${r?.setup ?? "no case"})` },
    { check: "popup: no tab opens", pass: !x?.helper ? null : x.helper.tabs === 0 && x.relay.tabsCreate === 0 && x.tabs.after === x.tabs.before,
      line: x?.helper ? `${x.helper.tabs} tabs created; the relay's tabs.create: ${x.relay.tabsCreate}; tabs ${x.tabs.before} before, ${x.tabs.after} after` : "not read" },
    noWindow("popup", [c], 2), noOsWindow("popup", [c]), noFocus("popup", [c]), notFront("popup", [c]), noRequest("popup", [c]),
  ];
}

export function downloadsCheck(files: number | null): Check {
  return { check: "run: the probe's Chrome saved no file into its own download folder", pass: files === null ? null : files === 0,
    line: files === null ? "not read" : `${files} files` };
}

export const passOf = (checks: readonly Check[]): boolean | null => (checks.length ? verdict(checks.map((c) => c.pass)) : null);
export const lineOf = (c: Check) => `${c.pass === true ? "PASS" : c.pass === false ? "FAIL" : "NOT MEASURED"} ${c.check}: ${c.line}`;

export type PsRow = { pid: number; ppid: number; ageS: number; command: string };

export function etimeSeconds(t: string): number | null {
  const m = /^(?:(?:(\d+)-)?(\d{1,2}):)?(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

export function parsePs(text: string): PsRow[] {
  const out: PsRow[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const age = etimeSeconds(m[3]);
    if (age !== null) out.push({ pid: Number(m[1]), ppid: Number(m[2]), ageS: age, command: m[4] });
  }
  return out;
}

// A native host can outlive the group kill of Chrome (a process group of its own); it ends at the end of its standard input.
export function shimsOf(rows: readonly PsRow[], chromePid: number, bin: string): number[] {
  return rows.filter((r) => r.ppid === chromePid && r.command.includes(` ${bin} host`)).map((r) => r.pid);
}
export const sameShim = (rows: readonly PsRow[], pid: number, ageAtFind: number, bin: string): boolean =>
  rows.some((r) => r.pid === pid && r.command.includes(` ${bin} host`) && r.ageS >= ageAtFind);

export const RESULT_KEYS = ["probe", "version", "commit", "dirty", "ok", "pass", "stage", "reason", "detail", "ms", "platform", "cases", "chrome", "receiver", "watch", "front", "runs", "checks", "dry", "cleanup", "redacted"] as const;

export function resultOf(o: {
  meta: Meta; platform: Platform | null; ok: boolean; pass: boolean | null; stage: string; reason: string | null; detail?: string | null; ms: number; cases: readonly CaseName[];
  chrome?: unknown; receiver?: unknown; watch?: unknown; front?: unknown; runs?: unknown; checks?: readonly Check[] | null; dry?: unknown; cleanup?: unknown;
}) {
  return {
    probe: "mac-helper-tab-probe", version: o.meta.version, commit: o.meta.commit, dirty: o.meta.dirty,
    ok: o.ok, pass: o.pass, stage: o.stage, reason: o.reason, detail: o.detail ?? null, ms: o.ms, platform: o.platform, cases: [...o.cases],
    chrome: o.chrome ?? null, receiver: o.receiver ?? null, watch: o.watch ?? null, front: o.front ?? null, runs: o.runs ?? null,
    checks: o.checks ? [...o.checks] : null, dry: o.dry ?? null, cleanup: o.cleanup ?? null,
    redacted: 0,
  };
}

const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const goodText = (v: string) => /^[\x20-\x7e]{0,400}$/.test(v) && !/[/\\@]/.test(v) && !/[A-Za-z0-9_+=-]{41,}/.test(v);

export function checkResult(result: unknown): string | null {
  const walk = (v: unknown, at: string): string | null => {
    if (v === null || typeof v === "boolean") return null;
    if (typeof v === "number") return Number.isFinite(v) ? null : at;
    if (typeof v === "string") return goodText(v) ? null : at;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const bad = walk(v[i], `${at}[${i}]`); if (bad) return bad; } return null; }
    if (obj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (!/^[A-Za-z0-9_]{1,32}$/.test(k)) return `${at}.<key>`;
        const bad = walk(x, at ? `${at}.${k}` : k);
        if (bad) return bad;
      }
      return null;
    }
    return at || "<root>";
  };
  if (!obj(result)) return "<root>";
  const keys = Object.keys(result);
  if (keys.length !== RESULT_KEYS.length || keys.some((k, i) => k !== RESULT_KEYS[i])) return "<keys>";
  if (typeof result.ok !== "boolean") return "ok";
  const bad = walk(result, "");
  if (bad) return bad;
  return Buffer.byteLength(JSON.stringify(result)) <= RESULT_MAX_BYTES ? null : "<size>";
}

export function maskResult(result: Record<string, unknown>): { value: Record<string, unknown>; masked: string[] } {
  const masked: string[] = [];
  const walk = (v: unknown, at: string): unknown => {
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") { if (Number.isFinite(v)) return v; masked.push(at); return null; }
    if (typeof v === "string") { if (goodText(v)) return v; masked.push(at); return "<masked>"; }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, `${at}[${i}]`));
    if (obj(v)) {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) {
        if (!/^[A-Za-z0-9_]{1,32}$/.test(k)) { masked.push(`${at}.<key>`); continue; }
        out[k] = walk(x, at ? `${at}.${k}` : k);
      }
      return out;
    }
    masked.push(at || "<root>");
    return null;
  };
  return { value: walk(result, "") as Record<string, unknown>, masked };
}
