// The pure parts of the Mac quiet-start check (harness.ts): the arguments, the seams of the Linux twin, the test Chrome's
// flags of each phase, the front sampler (JXA) and its lines, the front and window facts of a time span, the ping stats,
// the test extension, the echo host, the local pages, and the result (numbers, flags and the words "test", "other" and
// "none" only; the versions and the commit). No process, file or network here, so test/quiet-start-mac-harness.test.ts
// runs them on Linux.

import { AGENT_ARGS } from "../../../src/agent.ts";
import { reservedDisplay } from "../guard.ts";
export { ACT_PAGE, FIELD_CENTRE, LINUX_CHROMIUM, MAC_CHROME, OSASCRIPT, extensionIdOf, splitFrames } from "../mac-signin-window-probe/parts.ts";

export const HARNESS = "quiet-start-mac";
export const VERSION = 1;
export const MAC_APP = "/Applications/Google Chrome.app";
export const OPEN = "/usr/bin/open";
export const SW_VERS = "/usr/bin/sw_vers";

/** Phase A: the starts, alternating, the first one with --no-startup-window. */
export const STARTS = 6;
export const WATCH_MS = 15_000, TERM_WAIT_MS = 5_000, AFTER_QUIT_MS = 2_000;
/** Phase B: the spans with no window, with the window, and after its remove; the ping's period. */
export const NO_WINDOW_MS = 20_000, WITH_WINDOW_MS = 10_000, AFTER_WINDOW_MS = 10_000, PING_MS = 500;
export const MEASURE_MS = 2_000, SCREENCAST_MS = 5_000, CREATE_SETTLE_MS = 1_500;
export const SAMPLER_READY_MS = 15_000, CHROME_START_MS = 20_000, CALL_MS = 5_000;
/** The whole run's time limit; the steps stop at LIMIT_MS - RESERVE_MS and the cleanup runs. */
export const LIMIT_MS = 9 * 60_000, RESERVE_MS = 60_000;
/** The sampler's own end, a backstop when no parent check of it works. */
export const SAMPLER_MAX_MS = LIMIT_MS + 60_000;

export const TEST_TEXT = "probe text 42";
export const HOST_NAME = "sh.agentwatch.quiet_start_test";
export const COOKIE = { name: "quiet_start_test", value: "42" } as const;
export const FILE_BYTES = 64 * 1024;
/** The service's Mac window (DEFAULT_CONFIG.displaySize of src/service/unit/unit.ts). */
export const WINDOW_SIZE = [1280, 900] as const;

/** The Linux twin's seams (Linux only; on the Mac they are not read). */
export const TWIN_ENV = "AB_QUIET_START_HARNESS_TWIN_DISPLAY", OPEN_ENV = "AB_QUIET_START_HARNESS_OPEN", SAMPLER_ENV = "AB_QUIET_START_HARNESS_SAMPLER";
export const SHORT_ENV = "AB_QUIET_START_HARNESS_SHORT_MS", PS_ENV = "AB_QUIET_START_HARNESS_PS";

export type Args = { out: string };
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  if (argv[0] !== "run") return { error: "usage: node test/live/quiet-start-mac/harness.ts run --out <absolute folder>" };
  let out: string | null = null;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--out" && argv[i + 1] !== undefined && out === null) out = argv[++i];
    else return { error: `unknown argument ${JSON.stringify(argv[i]).slice(0, 40)}` };
  }
  if (out === null || !/^\/[^\0\n]+$/.test(out)) return { error: "--out takes an absolute folder" };
  return { out };
}

/** The spans of a run: the Mac's, or the twin's shorter ones (SHORT_ENV sets each long wait). */
export type Times = { watch: number; noWindow: number; withWindow: number; afterWindow: number; measure: number; screencast: number };
export const TIMES: Times = { watch: WATCH_MS, noWindow: NO_WINDOW_MS, withWindow: WITH_WINDOW_MS, afterWindow: AFTER_WINDOW_MS, measure: MEASURE_MS, screencast: SCREENCAST_MS };
export function shortTimes(ms: number): Times {
  return { watch: ms, noWindow: ms, withWindow: ms, afterWindow: ms, measure: Math.min(MEASURE_MS, ms), screencast: Math.min(SCREENCAST_MS, ms) };
}

/** ps: the stand-in's path (a Node script with ps's output) for the start's check of the agent Chrome only; on the twin with no ps seam that check does not run. */
export type Seams = { twin: number | null; open: string | null; sampler: string | null; ps: string | null; times: Times };
export function seamsOf(platform: string, env: Readonly<Record<string, string | undefined>>): Seams | { error: string } {
  const none: Seams = { twin: null, open: null, sampler: null, ps: null, times: TIMES };
  if (platform !== "linux") return none;
  if ([TWIN_ENV, OPEN_ENV, SAMPLER_ENV, SHORT_ENV, PS_ENV].every((n) => env[n] === undefined)) return none;
  const twin = env[TWIN_ENV];
  if (twin === undefined || !/^[0-9]{1,4}$/.test(twin)) return { error: `${TWIN_ENV} must name a display: the seams need the twin` };
  const reserved = reservedDisplay(Number(twin), TWIN_ENV);
  if (reserved !== null) return { error: reserved };
  const open = env[OPEN_ENV], sampler = env[SAMPLER_ENV];
  if (open === undefined || !/^\/[^\0\n]+$/.test(open)) return { error: `${OPEN_ENV} must be the absolute path of the stand-in for open (a Node script)` };
  if (sampler === undefined || !/^\/[^\0\n]+$/.test(sampler)) return { error: `${SAMPLER_ENV} must be the absolute path of the stand-in sampler (a Python script)` };
  const short = env[SHORT_ENV], ps = env[PS_ENV];
  if (short !== undefined && !(/^[0-9]{3,5}$/.test(short) && Number(short) >= 500 && Number(short) <= 20_000)) return { error: `${SHORT_ENV} takes a whole number of ms from 500 to 20000` };
  if (ps !== undefined && !/^\/[^\0\n]+$/.test(ps)) return { error: `${PS_ENV} must be the absolute path of the stand-in for ps (a Node script)` };
  return { twin: Number(twin), open, sampler, ps: ps ?? null, times: short === undefined ? TIMES : shortTimes(Number(short)) };
}

/** The flags of the service's Mac start (src/service/unit/unit.ts, macChromeArgs with DEFAULT_CONFIG) on `profile`, before its start page. */
function serviceFlags(profile: string): string[] {
  return [`--user-data-dir=${profile}`, ...AGENT_ARGS, "--silent-debugger-extension-api", "--lang=en-US", "--window-position=0,0", `--window-size=${WINDOW_SIZE[0]},${WINDOW_SIZE[1]}`];
}

/** Phase A's `open --args`: the service's flags, the mock keychain, and the quiet start's flag or today's start page. */
export function startArgs(profile: string, quiet: boolean): string[] {
  return [...serviceFlags(profile), "--use-mock-keychain", quiet ? "--no-startup-window" : "about:blank"];
}

/** `open`'s argv for phase A: a new instance, not brought to the front. */
export const openArgv = (profile: string, quiet: boolean): string[] => ["-n", "-g", "-a", MAC_APP, "--args", ...startArgs(profile, quiet)];

/** Phase B's Chrome: the same flags with no window, the CDP pipe, and CDP's Extensions.loadUnpacked. */
export function pipeArgs(profile: string): string[] {
  return [...serviceFlags(profile), "--use-mock-keychain", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--no-startup-window"];
}

/** Developer mode in the profile before the start: the state that the operator's one "Load unpacked" leaves. */
export const PREFS = JSON.stringify({ extensions: { ui: { developer_mode: true } } });

// ------------------------------------------------------------------ the front sampler

/**
 * The front sampler (JXA, osascript; argv: the harness's pid and its own time limit in ms). The front app's pid every
 * 25 ms (NSWorkspace's frontmostApplication, the run loop spun as in src/watchback.ts) and every 100 ms the on-screen
 * windows of layer 0, front to back (CGWindowListCopyWindowInfo with on-screen only and no desktop elements): per owner
 * pid its count and the index of its first window. It reads each window's owner pid and layer only, never its name, and
 * at its start the session's kCGSSessionOnConsoleKey and CGSSessionScreenIsLocked (CGSessionCopyCurrentDictionary).
 * Lines on stdout: "R <ms> win=kvc|loop|no ppid=yes|no console=yes|no|unknown locked=yes|no|unknown" once; at a change
 * only "F <ms> <pid>" (0: none) and "W <ms> <pid>:<count>:<first>,..." ("-": no window, "?": the read failed); "B <ms>"
 * every 250 ms; "E <ms> <why>" at its end: its time limit, its parent gone, an error. Nobody reading its stdout ends it too.
 */
export const SAMPLER_JXA = String.raw`ObjC.import("AppKit");

const POLL_S = 0.025, WIN_POLLS = 4, BEAT_POLLS = 10;

function run(argv) {
  const out = $.NSFileHandle.fileHandleWithStandardOutput;
  const write = (line) => out.writeData($(line + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
  try {
    if (argv.length !== 2 || !/^[1-9][0-9]{0,6}$/.test(argv[0]) || !/^[1-9][0-9]{0,7}$/.test(argv[1])) { write("E " + Date.now() + " usage"); return; }
    const parentPid = Number(argv[0]), until = Date.now() + Number(argv[1]);
    const nil = (o) => o === undefined || o === null || (typeof o.isNil === "function" && o.isNil());
    // Trap: JXA on macOS 27 gives NSUInteger values as decimal strings ("0").
    const num = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[0-9]+$/.test(v) ? Number(v) : NaN);
    const flag = (v) => (v === true || num(v) === 1 ? "yes" : v === false || num(v) === 0 ? "no" : "unknown");
    let cg = false;
    try { ObjC.import("CoreGraphics"); cg = typeof $.CGWindowListCopyWindowInfo === "function"; } catch (e) { cg = false; }
    let ppid = null;
    try { ObjC.import("unistd"); if (typeof $.getppid === "function" && $.getppid() === parentPid) ppid = () => $.getppid(); } catch (e) { ppid = null; }
    let consoleOn = "unknown", locked = "unknown";
    try {
      const d = ObjC.castRefToObject($.CGSessionCopyCurrentDictionary());
      if (!nil(d)) {
        consoleOn = flag(ObjC.deepUnwrap(d.objectForKey("kCGSSessionOnConsoleKey")));
        // Assumed: the key is there only while the screen is locked.
        const l = d.objectForKey("CGSSessionScreenIsLocked");
        locked = nil(l) ? "no" : flag(ObjC.deepUnwrap(l));
      }
    } catch (e) { consoleOn = "unknown"; locked = "unknown"; }
    const workspace = $.NSWorkspace.sharedWorkspace;
    const front = () => { const a = workspace.frontmostApplication; if (nil(a)) return 0; const p = num(a.processIdentifier); return p > 0 ? p : 0; };
    let how = "no";
    const windows = () => {
      if (!cg) return "?";
      try {
        const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0));
        if (nil(list)) return "?";
        let pids = null, layers = null;
        if (how !== "loop") {
          try {
            pids = ObjC.deepUnwrap(list.valueForKey("kCGWindowOwnerPID"));
            layers = ObjC.deepUnwrap(list.valueForKey("kCGWindowLayer"));
            if (Array.isArray(pids) && Array.isArray(layers) && pids.length === layers.length) how = "kvc"; else pids = null;
          } catch (e) { pids = null; }
        }
        if (pids === null) {
          const n = num(list.count);
          if (!(n >= 0)) return "?";
          pids = []; layers = [];
          for (let i = 0; i < n; i++) { const w = list.objectAtIndex(i); pids.push(ObjC.unwrap(w.objectForKey("kCGWindowOwnerPID"))); layers.push(ObjC.unwrap(w.objectForKey("kCGWindowLayer"))); }
          how = "loop";
        }
        const at = {}, rows = [];
        let index = 0;
        for (let i = 0; i < pids.length; i++) {
          if (num(layers[i]) !== 0) continue;
          const p = num(pids[i]);
          if (p > 0) { if (at[p] === undefined) { at[p] = rows.length; rows.push([p, 0, index]); } rows[at[p]][1]++; }
          index++;
        }
        return rows.map((r) => r.join(":")).join(",") || "-";
      } catch (e) { return "?"; }
    };
    let f = front(), w = windows();
    write("R " + Date.now() + " win=" + (w === "?" ? "no" : how) + " ppid=" + (ppid ? "yes" : "no") + " console=" + consoleOn + " locked=" + locked);
    write("F " + Date.now() + " " + f);
    write("W " + Date.now() + " " + w);
    for (let polls = 1; ; polls++) {
      const spun = Date.now();
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(POLL_S));
      const rest = POLL_S - (Date.now() - spun) / 1000;
      if (rest > 0.002) $.NSThread.sleepForTimeInterval(rest);
      const now = Date.now();
      if (now >= until) { write("E " + now + " limit"); return; }
      if (polls % BEAT_POLLS === 0) {
        write("B " + now);
        if (ppid && ppid() !== parentPid) { write("E " + now + " parent-gone"); return; }
      }
      const g = front();
      if (g !== f) { f = g; write("F " + now + " " + g); }
      if (polls % WIN_POLLS === 0) { const v = windows(); if (v !== w) { w = v; write("W " + now + " " + v); } }
    }
  } catch (e) {
    try { write("E " + Date.now() + " error"); } catch (e2) { /* no reader */ }
  }
}
`;

/** osascript's argv for the sampler. */
export function samplerArgs(parentPid: number, maxMs: number = SAMPLER_MAX_MS): string[] {
  if (!Number.isSafeInteger(parentPid) || parentPid < 1 || parentPid > 9_999_999) throw new Error(`the sampler needs the harness's pid: ${parentPid}`);
  return ["-l", "JavaScript", "-e", SAMPLER_JXA, String(parentPid), String(maxMs)];
}

export type WinRow = { pid: number; count: number; first: number };
export type Tri = boolean | null;
export type Sample =
  | { kind: "R"; t: number; win: string; ppid: boolean; console: Tri; locked: Tri }
  | { kind: "F"; t: number; pid: number }
  | { kind: "W"; t: number; rows: WinRow[] | null }
  | { kind: "B"; t: number }
  | { kind: "E"; t: number; why: string };

const tri = (v: string | undefined): Tri | undefined => (v === "yes" ? true : v === "no" ? false : v === "unknown" ? null : undefined);

/** One line of the sampler (W rows null: the read failed), or null for a line of another form. */
export function parseSampleLine(line: string): Sample | null {
  const [k, ts, ...rest] = line.split(" ");
  if (!/^[RFWBE]$/.test(k ?? "") || !/^[0-9]{10,16}$/.test(ts ?? "")) return null;
  const t = Number(ts);
  if (k === "B") return rest.length === 0 ? { kind: "B", t } : null;
  if (k === "R") {
    if (rest.length !== 4) return null;
    const win = /^win=(kvc|loop|no|x11)$/.exec(rest[0])?.[1], pp = /^ppid=(yes|no)$/.exec(rest[1])?.[1];
    const con = tri(/^console=(\w+)$/.exec(rest[2])?.[1]), lock = tri(/^locked=(\w+)$/.exec(rest[3])?.[1]);
    return win && pp && con !== undefined && lock !== undefined ? { kind: "R", t, win, ppid: pp === "yes", console: con, locked: lock } : null;
  }
  if (rest.length !== 1) return null;
  const a = rest[0];
  if (k === "F") return /^[0-9]{1,9}$/.test(a) ? { kind: "F", t, pid: Number(a) } : null;
  if (k === "E") return /^[a-z-]{1,20}$/.test(a) ? { kind: "E", t, why: a } : null;
  if (a === "?") return { kind: "W", t, rows: null };
  if (a === "-") return { kind: "W", t, rows: [] };
  const rows: WinRow[] = [];
  for (const part of a.split(",")) {
    const r = /^([0-9]{1,9}):([0-9]{1,4}):([0-9]{1,4})$/.exec(part);
    if (!r) return null;
    rows.push({ pid: Number(r[1]), count: Number(r[2]), first: Number(r[3]) });
  }
  return { kind: "W", t, rows };
}

export type Who = "test" | "other" | "none";
export const whoOf = (pid: number | null, test: number | null): Who | null => (pid === null ? null : pid === 0 ? "none" : test !== null && pid === test ? "test" : "other");

/** The longest gap in a span between two lines of the sampler (it writes one at least every 250 ms) for the span to count. */
export const SAMPLER_GAP_MS = 1_000;

export type FrontFacts = {
  sampled: boolean; beatGapMs: number | null; windowsKnown: boolean;
  frontAtStart: Who | null; frontAtEnd: Who | null; changes: number; took: boolean | null; tookAfterMs: number | null; inFrontMs: number | null; inFrontTotalMs: number;
  takes: number; windows: number | null; windowsEnd: number | null; firstWindowMs: number | null; frontHadWindow: boolean | null;
  behind: number | null; inFront: number | null; noFrontWindow: number | null;
};

/**
 * What the sampler saw from `from` to `to` (ms since 1970) of the test Chrome's pid `test` (null: not found).
 * `sampled`: lines of the sampler at most SAMPLER_GAP_MS apart from `from` to its first line after `to` (`beatGapMs`:
 * the longest gap; null: no line after `to`, so the sampler ended in the span); `windowsKnown`: a window state at
 * `from` and no failed read in the span. Who was in front at each
 * end, the front changes, and whether the test Chrome took the front: null when it cannot be told (not sampled, the
 * test Chrome not found, no front known at `from`, or the test Chrome already in front then); else when (ms after
 * `from`) and for how long (its first stretch, and all). With the window states known: its most and its last on-screen
 * windows, when its first window came, whether the app in front (another app) had a window on the screen at every
 * window sample, and at each sample with a window of both: whether the test Chrome's first window was behind the front
 * app's first window or in front of it (null: no such sample).
 */
export function frontFacts(samples: readonly Sample[], from: number, to: number, test: number | null): FrontFacts {
  let front: number | null = null, rows: WinRow[] | null | undefined;
  const fronts: { t: number; pid: number }[] = [], wins: { t: number; rows: WinRow[] | null }[] = [], marks: number[] = [];
  for (const s of samples) {
    if (s.t > from && (s.kind === "B" || s.kind === "F" || s.kind === "W")) marks.push(s.t);
    if (s.kind === "F") { if (s.t <= from) front = s.pid; else if (s.t <= to) fronts.push(s); }
    else if (s.kind === "W") { if (s.t <= from) rows = s.rows; else if (s.t <= to) wins.push(s); }
  }
  let gap: number | null = null, prev = from;
  for (const m of marks.sort((a, b) => a - b)) { gap = Math.max(gap ?? 0, m - prev); prev = m; if (m > to) break; }
  if (prev <= to) gap = null;
  const windowsKnown = rows !== undefined && rows !== null && wins.every((w) => w.rows !== null);
  const out: FrontFacts = { sampled: gap !== null && gap <= SAMPLER_GAP_MS, beatGapMs: gap, windowsKnown, frontAtStart: whoOf(front, test), frontAtEnd: null, changes: fronts.length, took: null, tookAfterMs: null,
    inFrontMs: null, inFrontTotalMs: 0, takes: 0, windows: null, windowsEnd: null, firstWindowMs: null, frontHadWindow: null, behind: null, inFront: null, noFrontWindow: null };
  const isTest = (pid: number | null) => test !== null && pid === test;
  let at = from, cur = front, stretch: number | null = null;
  for (const f of fronts) {
    if (isTest(cur)) { out.inFrontTotalMs += f.t - at; if (stretch !== null && out.inFrontMs === null && !isTest(f.pid)) out.inFrontMs = f.t - stretch; }
    if (isTest(f.pid) && !isTest(cur)) { out.takes++; if (out.tookAfterMs === null && !isTest(front)) { out.tookAfterMs = f.t - from; stretch = f.t; } }
    at = f.t; cur = f.pid;
  }
  if (isTest(cur)) out.inFrontTotalMs += to - at;
  if (stretch !== null && out.inFrontMs === null) out.inFrontMs = to - stretch;
  out.frontAtEnd = whoOf(cur, test);
  if (out.sampled && front !== null && test !== null && !isTest(front)) out.took = out.tookAfterMs !== null;
  if (!windowsKnown) return out;
  const countOf = (r: WinRow[]) => (test === null ? 0 : r.find((x) => x.pid === test)?.count ?? 0);
  const frontAt = (t: number) => { let p = front; for (const f of fronts) { if (f.t > t) break; p = f.pid; } return p; };
  let withFront = 0, behind = 0, inFront = 0, noFrontWindow = 0;
  out.windows = 0;
  const look = (t: number, r: WinRow[]) => {
    const n = countOf(r);
    out.windows = Math.max(out.windows ?? 0, n);
    if (n > 0 && out.firstWindowMs === null) out.firstWindowMs = Math.max(0, t - from);
    const fp = frontAt(t);
    if (fp === null || fp === 0 || isTest(fp)) return;
    const theirs = r.find((x) => x.pid === fp);
    if (!theirs) { noFrontWindow++; return; }
    withFront++;
    if (n === 0) return;
    if (r.find((x) => x.pid === test)!.first > theirs.first) behind++; else inFront++;
  };
  look(from, rows!);
  for (const w of wins) look(w.t, w.rows!);
  out.windowsEnd = countOf(wins.length ? wins[wins.length - 1].rows! : rows!);
  if (withFront + noFrontWindow > 0) { out.frontHadWindow = noFrontWindow === 0; out.noFrontWindow = noFrontWindow; }
  if (behind + inFront > 0) { out.behind = behind; out.inFront = inFront; }
  return out;
}

// ------------------------------------------------------------------ the pings

export type PingRaw = { rtts: number[]; gaps: number[]; sent: number; lost: number; inFlight: number; errors: number; disconnects: number };
export type Pings = { n: number; median: number | null; p90: number | null; max: number | null; sent: number; lost: number; inFlight: number; errors: number; disconnects: number; gapMax: number | null };

const r1 = (v: number) => Math.round(v * 10) / 10;
const nearest = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];

/**
 * The stats of the pings of a span: the round trips (ms; median, p90 and max by the nearest rank), the pings with no
 * answer (`lost`; the last one, still on its way at the read, is `inFlight`), and the largest gap between two sends.
 */
export function pingStats(raw: unknown): Pings | null {
  const o = raw as Partial<PingRaw> | null;
  const nums = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0) : null);
  const count = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);
  if (!o || typeof o !== "object") return null;
  const rtts = nums(o.rtts), gaps = nums(o.gaps), sent = count(o.sent), lost = count(o.lost), inFlight = count(o.inFlight), errors = count(o.errors), disconnects = count(o.disconnects);
  if (!rtts || !gaps || sent === null || lost === null || inFlight === null || errors === null || disconnects === null) return null;
  const s = [...rtts].sort((a, b) => a - b);
  return { n: s.length, median: s.length ? r1(nearest(s, 0.5)) : null, p90: s.length ? r1(nearest(s, 0.9)) : null, max: s.length ? r1(s[s.length - 1]) : null, sent, lost, inFlight, errors, disconnects,
    gapMax: gaps.length ? r1(Math.max(...gaps)) : null };
}

// ------------------------------------------------------------------ the test extension and the echo host

/** The test extension's manifest: MV3, the key that fixes its id, chrome.windows and native messaging, its worker. */
export function extensionManifest(keyB64: string): string {
  return JSON.stringify({ manifest_version: 3, name: "ab quiet start check", version: "1.0", key: keyB64, permissions: ["windows", "nativeMessaging"], background: { service_worker: "sw.js" } }, null, 2);
}

/**
 * The test extension's worker, the receiver's stand-in: a port to the echo host (connectNative, as the receiver's link)
 * and a ping on it every `ms` from q.start on. q.mark(ms) starts a span of `ms`: from then the stats count only the pings
 * sent in it (their answers may come later); q.take reads them and starts again: round trips, gaps between sends,
 * sent, lost and the last one still on its way, errors, disconnects, and the worker's own start id. Then
 * chrome.windows' create, remove and count.
 */
export const EXTENSION_SW = `"use strict";
const HOST = ${JSON.stringify(HOST_NAME)};
const startId = String(Date.now()) + "-" + String(Math.random()).slice(2, 10);
let port = null, seq = 0, timer = null, until = 0, last = 0, lastN = 0;
let sent = new Map(), rtts = [], gaps = [], count = 0, errors = 0, disconnects = 0;
function connect() {
  try {
    const p = chrome.runtime.connectNative(HOST);
    p.onMessage.addListener((m) => { const t = m && sent.get(m.n); if (t !== undefined) { sent.delete(m.n); rtts.push(performance.now() - t); } });
    p.onDisconnect.addListener(() => { if (performance.now() <= until) disconnects++; if (port === p) port = null; });
    port = p;
  } catch (e) { port = null; }
}
function tick() {
  const now = performance.now(), counted = now <= until;
  if (!port) connect();
  if (!port) { if (counted) errors++; return; }
  const n = ++seq;
  if (counted) { if (last) gaps.push(now - last); last = now; lastN = n; sent.set(n, now); count++; }
  try { port.postMessage({ n }); } catch (e) { if (counted) { errors++; sent.delete(n); } }
}
const wrap = async (fn) => { try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false }; } };
self.q = {
  start(ms) { if (timer) clearInterval(timer); timer = setInterval(tick, ms); tick(); return true; },
  mark(ms) { self.q.take(); until = performance.now() + ms; return true; },
  take() {
    const inFlight = sent.has(lastN) ? 1 : 0;
    const r = { startId, rtts: rtts.map((x) => Math.round(x * 10) / 10), gaps: gaps.map((x) => Math.round(x * 10) / 10), sent: count, lost: sent.size - inFlight, inFlight, errors, disconnects };
    rtts = []; gaps = []; count = 0; errors = 0; disconnects = 0; sent = new Map(); last = 0; lastN = 0;
    return r;
  },
  create: (data) => wrap(async () => { const w = await chrome.windows.create(data); return { id: w.id, focused: w.focused, state: w.state }; }),
  remove: (id) => wrap(() => chrome.windows.remove(id).then(() => true)),
  windows: () => wrap(() => chrome.windows.getAll().then((ws) => ws.length)),
};
`;

/** The echo host (Node): each native message back as it came (4 bytes of length, little-endian, then JSON); it ends with its stdin. */
export const ECHO_HOST = `"use strict";
const fs = require("node:fs");
let rest = Buffer.alloc(0);
process.stdin.on("data", (d) => {
  rest = Buffer.concat([rest, d]);
  while (rest.length >= 4) {
    const n = rest.readUInt32LE(0);
    if (n > 1048576) process.exit(1);
    if (rest.length < 4 + n) break;
    const body = rest.subarray(4, 4 + n);
    rest = rest.subarray(4 + n);
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    fs.writeSync(1, Buffer.concat([head, body]));
  }
});
process.stdin.on("end", () => process.exit(0));
`;

/** `value` in single quotes for /bin/sh; a quote, a line break or a NUL is refused. */
export function shQuoted(value: string): string {
  if (/['\n\r\0]/.test(value)) throw new Error("a path of the echo host may not hold a quote or a line break");
  return `'${value}'`;
}
export const hostWrapper = (node: string, script: string): string => `#!/bin/sh\nexec ${shQuoted(node)} ${shQuoted(script)}\n`;
export function hostManifest(wrapper: string, extensionId: string): string {
  if (!/^[a-p]{32}$/.test(extensionId)) throw new Error("an extension ID is 32 letters a to p");
  return JSON.stringify({ name: HOST_NAME, description: "agent-browser quiet start check", path: wrapper, type: "stdio", allowed_origins: [`chrome-extension://${extensionId}/`] }, null, 2);
}

// ------------------------------------------------------------------ the local pages

/** The download's bytes: the same each run. */
export function fileBody(): Buffer {
  const b = Buffer.alloc(FILE_BYTES);
  for (let i = 0; i < b.length; i++) b[i] = (i * 31 + 7) & 0xff;
  return b;
}

export type Answer = { status: number; headers: Record<string, string>; body: string | Buffer };
/** The page server's answer by the path (no query) and the Host header: the act page of the sign-in window probe, and the download. */
export function answerFor(path: string, host: string | undefined, port: number, page: string): Answer {
  const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  if (host !== `127.0.0.1:${port}`) return { status: 421, headers: plain, body: "" };
  const p = path.split("?")[0];
  if (p === "/page") return { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }, body: page };
  if (p === "/file") return { status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="quiet-start-test.bin"', "cache-control": "no-store" }, body: fileBody() };
  return { status: 404, headers: plain, body: "" };
}

// ------------------------------------------------------------------ the result

/** The Chrome version of Browser.getVersion's product ("Chrome/158.0.8127.37"), or null. */
export function chromeVersion(product: unknown): string | null {
  const m = typeof product === "string" ? /^(?:Headless)?Chrome\/([0-9]{1,6}(?:\.[0-9]{1,6}){3})$/.exec(product) : null;
  return m ? m[1] : null;
}
/** A version of sw_vers or Node ("27.0", "26.13.0"), or null. */
export const versionOf = (text: string | null | undefined): string | null => {
  const v = (text ?? "").trim();
  return /^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}$/.test(v) ? v : null;
};

export type Failed = { sampler: boolean; phaseA: boolean; phaseB: boolean; cleanup: boolean; crash: boolean; stopped: boolean; timeLimit: boolean };
export const RESULT_KEYS = ["harness", "version", "ok", "failed", "twin", "mac", "versions", "commit", "dirty", "ms", "sampler", "phaseA", "phaseB", "cleanup"] as const;
export type Result = {
  ok: boolean; failed: Failed; twin: boolean; mac: boolean; versions: { macos: string | null; chrome: string | null; node: string | null }; commit: string | null; dirty: boolean | null; ms: number;
  sampler: Record<string, unknown> | null; phaseA: Record<string, unknown> | null; phaseB: Record<string, unknown> | null; cleanup: Record<string, unknown> | null;
};
export function resultOf(r: Result): Record<string, unknown> {
  return { harness: HARNESS, version: VERSION, ok: r.ok, failed: r.failed, twin: r.twin, mac: r.mac, versions: r.versions, commit: r.commit, dirty: r.dirty, ms: r.ms, sampler: r.sampler, phaseA: r.phaseA, phaseB: r.phaseB, cleanup: r.cleanup };
}

const WORDS: readonly string[] = ["test", "other", "none"];
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The result's check: the keys of resultOf in order; every value a finite number, a flag, null, or one of the words
 * "test", "other" and "none", except the harness's name, the versions (digits and dots) and the commit (40 hex digits);
 * every key a short word; no name of the box (`names`: the home and temp folders, the login name) as a whole version or
 * commit value or a whole token of one (the keys, the fixed words and the harness's name are never compared). Null when
 * it passes, else the place of the first value that fails.
 */
export function checkResult(json: unknown, names: readonly string[] = []): string | null {
  if (!obj(json)) return "<root>";
  const keys = Object.keys(json);
  if (keys.length !== RESULT_KEYS.length || keys.some((k, i) => k !== RESULT_KEYS[i])) return "<keys>";
  if (json.harness !== HARNESS) return "harness";
  if (json.commit !== null && !(typeof json.commit === "string" && /^[0-9a-f]{40}$/.test(json.commit))) return "commit";
  const versions = json.versions;
  if (!obj(versions) || Object.keys(versions).join() !== "macos,chrome,node") return "versions";
  for (const [k, v] of Object.entries(versions)) if (v !== null && versionOf(v as string) !== v) return `versions.${k}`;
  const walk = (v: unknown, at: string): string | null => {
    if (v === null || typeof v === "boolean") return null;
    if (typeof v === "number") return Number.isFinite(v) ? null : at;
    if (typeof v === "string") return WORDS.includes(v) ? null : at;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const bad = walk(v[i], `${at}[${i}]`); if (bad) return bad; } return null; }
    if (obj(v)) {
      for (const [k, x] of Object.entries(v)) {
        if (!/^[A-Za-z0-9]{1,32}$/.test(k)) return `${at}.<key>`;
        const bad = walk(x, at ? `${at}.${k}` : k);
        if (bad) return bad;
      }
      return null;
    }
    return at || "<root>";
  };
  const { harness: _h, versions: _v, commit: _c, ...rest } = json;
  const bad = walk(rest, "");
  if (bad) return bad;
  const free = [...Object.values(versions), json.commit].filter((v): v is string => typeof v === "string");
  for (const v of free) {
    const tokens = [v, ...v.split(/[^A-Za-z0-9_-]+/)];
    if (names.some((n) => n.length >= 3 && tokens.includes(n))) return "a name of the box";
  }
  return null;
}

/** The state folder of agentwatch's agent browser, in the home folder: a Chrome on a profile in it is the operator's agent Chrome. */
export const AGENT_STATE = ".local/share/agentwatch-browser";

/** The value of each --user-data-dir= of a ps command line, up to the next " -" or the end (a path can hold spaces). */
export function userDataDirs(command: string): string[] {
  return [...` ${command}`.matchAll(/ --user-data-dir=(.*?)(?= -|$)/g)].map((m) => m[1]);
}

/**
 * Whether one of `rows` (ps: pid, ppid, command) is a main Chrome process (no --type=) on a profile in the agent state
 * folder of `home`, in any case (the Mac's disk ignores case). A running agent-browser service takes every other main
 * process of the app's binary for the operator's Chrome (src/service/unit/mac-chrome.ts, chromeVersions), so the
 * harness's own Chromes could make it restart the agent Chrome during the run.
 */
export function agentChromeRuns(rows: readonly { command: string }[], home: string): boolean {
  const base = `${home.replace(/\/+$/, "")}/${AGENT_STATE}`.toLowerCase();
  return rows.some((r) => !/ --type=/.test(r.command) && userDataDirs(r.command).some((d) => { const v = d.toLowerCase().replace(/\/+$/, ""); return v === base || v.startsWith(`${base}/`); }));
}

export const xSocket = (display: number): string => `/tmp/.X11-unix/X${display}`;
export const xLock = (display: number): string => `/tmp/.X${display}-lock`;
export { xFilesToRemove } from "../watchback-mac/parts.ts";
