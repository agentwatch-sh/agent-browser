// The pure parts of the Mac job window check (harness.ts; the design note
// docs/superpowers/specs/2026-12-08-job-private-window-design.md, decided point D1 and build step 3;
// test/live/README.md, "The Mac job window check"): the arguments, the Chrome for Testing download's URL, the step
// plan, the two modes and their flags, the profile guards, the Preferences, the front sampler (JXA) and its lines, the
// Dock read (JXA) and its line, the facts of a step from the sampler's lines, the page recorder, the local pages, the
// bridge client of the link stand-in, and the result (numbers, flags and fixed words only; the versions and the
// commit). No process, file or network here, so test/job-window-mac-harness.test.ts runs them on Linux.

import { splitParts, type Part } from "../../../src/service/link/parts.ts";
import { pipeArgs, userDataDirs, versionOf, whoOf, type Who } from "../quiet-start-mac/parts.ts";
import { sitePrefs, windowSwitched } from "../../../src/service/unit/unit.ts";
export { SAMPLER_GAP_MS, chromeVersion, pipeArgs, versionOf, whoOf, type Who } from "../quiet-start-mac/parts.ts";
export { MAC_CHROME, OSASCRIPT, jxaArgs, splitFrames } from "../mac-signin-window-probe/parts.ts";

export const HARNESS = "job-window-mac";
export const VERSION = 5;
/**
 * A step counts as sampled when the sampler's lines are at most this far apart in it. The first run (2026-12-09) saw
 * gaps of 1005 to 1199 ms in its navigation, download and end steps, where the sampler's run loop was blocked: the
 * quiet-start check's 1000 ms left five steps unsampled. The window reads stay every 100 ms, so a flash shorter than
 * that can pass unseen at any limit (a stated limit of the check).
 */
export const STEP_GAP_MS = 1_500;
/** C11, the job window on the Mac: the job window and the job's background tab need this receiver or a later one. */
export const MAC_RECEIVER = "0.3.25";

export const CFT_BUNDLE_ID = "com.google.chrome.for.testing";
export const CFT_APP = "Google Chrome for Testing.app";
export const CFT_BINARY = "Contents/MacOS/Google Chrome for Testing";
export const GOOGLE_CHROME_APP = "/Applications/Google Chrome.app";
export const PLUTIL = "/usr/bin/plutil", XATTR = "/usr/bin/xattr", LAUNCHCTL = "/bin/launchctl", NETSTAT = "/usr/sbin/netstat", SW_VERS = "/usr/bin/sw_vers", IOREG = "/usr/sbin/ioreg";

/** The local pages' host: Chrome resolves each *.localhost name to the loopback address itself (no DNS). */
export const LOCAL_HOST = "jw.localhost";
/** The only real site of the check: its home page, signed out. Never a profile link, never a sign-in. */
export const SITE_URL = "https://www.linkedin.com/";
export const SITE_DOMAIN = "linkedin.com";
/** The job's scope and its list, as C13 names a kind's (`jobs/<kind>`, src/service/stage1c.ts jobListName). */
export const JOB_SCOPE = "jobs/job-window-check";
export const JOB_LIST = "jobs_job-window-check";
export const COOKIE = { name: "jwm_test", value: "42" } as const;
export const FILE_NAME = "jwm-test.txt", SLOW_NAME = "jwm-slow.txt", BLOB_NAME = "jwm-test-blob.txt";
export const FILE_BYTES = 256 * 1024;
/** The slow download: SLOW_BYTES in chunks of SLOW_CHUNK every SLOW_EVERY_MS (about 2 minutes), so it still runs at job_end. */
export const SLOW_BYTES = 8 << 20, SLOW_CHUNK = 16 * 1024, SLOW_EVERY_MS = 250;
export const WORLD = "jwm_recorder";

/** C4: the job's caller waits 10 s for job_cookies and for each job_end. */
export const JOB_WAIT_MS = 10_000;
/** The service sends job_end again after 500 ms when it fails, at most 20 s in all (the design, section 3). */
export const JOB_END_RETRY_MS = 500, JOB_END_TOTAL_MS = 20_000;
/** Chrome drops the private context some time after its last private window closes; until then an open is refused. */
export const OPEN_RETRY_MS = 1_000, OPEN_TOTAL_MS = 30_000;
export const BRIDGE_WAIT_MS = 10_000, BRIDGE_SLACK_MS = 2_000, LINK_MS = 30_000, CHROME_START_MS = 20_000, CALL_MS = 5_000;
/** C13: Chrome's echo of a link's failed request (a download that Chrome ends at once) comes within this time of the read's end. */
export const ECHO_WAIT_MS = 1_500;
export const SETTLE_MS = 3_000, LOAD_MS = 10_000, SITE_LOAD_MS = 25_000, SITE_SETTLE_MS = 5_000, POPUP_MS = 5_000, DOWNLOAD_MS = 15_000, END_WATCH_MS = 5_000;
export const LIMIT_MS = 6 * 60_000, RESERVE_MS = 60_000;
/** A backstop when no parent check of the sampler works. */
export const SAMPLER_MAX_MS = LIMIT_MS + 60_000;
export const SAMPLER_READY_MS = 15_000;
export const DOCK_CALL_MS = 5_000;

// ------------------------------------------------------------------ the arguments

/** `chrome` null: the main path, the Mac's own Google Chrome; else the fallback, a Chrome for Testing app. */
export type Args = { cmd: "run"; chrome: string | null; out: string; receiver: string | null } | { cmd: "cft"; json: string; milestone: number; arch: "arm64" | "x86_64" };
const ABS = /^\/[^\0\n]+$/;
export const USAGE = "usage: node test/live/job-window-mac/harness.ts run --out <absolute folder> [--chrome <absolute path of Google Chrome for Testing.app>] [--receiver <absolute folder of the receiver's agent/>]\n"
  + "       node test/live/job-window-mac/harness.ts cft --json <absolute file> --milestone <n> --arch arm64|x86_64";

export function parseArgs(argv: readonly string[]): Args | { error: string } {
  const [cmd, ...rest] = argv;
  if (cmd !== "run" && cmd !== "cft") return { error: USAGE };
  const keys = cmd === "run" ? ["--chrome", "--out", "--receiver"] : ["--json", "--milestone", "--arch"];
  const v = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i], x = rest[i + 1];
    if (!keys.includes(k) || x === undefined || v.has(k)) return { error: `unknown argument ${JSON.stringify(k).slice(0, 40)}` };
    v.set(k, x);
    i++;
  }
  if (cmd === "run") {
    const chrome = v.get("--chrome"), out = v.get("--out"), receiver = v.get("--receiver");
    if (chrome !== undefined && (!ABS.test(chrome) || !chrome.replace(/\/+$/, "").endsWith(`/${CFT_APP}`))) return { error: `--chrome takes the absolute path of ${CFT_APP}` };
    if (out === undefined || !ABS.test(out)) return { error: "--out takes an absolute folder" };
    if (receiver !== undefined && (!ABS.test(receiver) || receiver.split("/").includes(".."))) return { error: "--receiver takes the absolute folder of the receiver's agent/ (its manifest.json in it)" };
    return { cmd, chrome: chrome === undefined ? null : chrome.replace(/\/+$/, ""), out, receiver: receiver === undefined ? null : receiver.replace(/\/+$/, "") };
  }
  const json = v.get("--json"), milestone = v.get("--milestone"), arch = v.get("--arch");
  if (json === undefined || !ABS.test(json)) return { error: "--json takes an absolute file" };
  if (milestone === undefined || !/^[1-9][0-9]{2}$/.test(milestone)) return { error: "--milestone takes a major version, for example 158" };
  if (arch !== "arm64" && arch !== "x86_64") return { error: "--arch takes arm64 or x86_64 (uname -m)" };
  return { cmd, json, milestone: Number(milestone), arch };
}

/**
 * The Chrome for Testing build of a milestone for the Mac, from Google's list
 * (https://googlechromelabs.github.io/chrome-for-testing/latest-versions-per-milestone-with-downloads.json): its version
 * and the URL of its zip, which must be on Google's own storage for that version and platform.
 */
export function cftDownload(json: unknown, milestone: number, arch: "arm64" | "x86_64"): { version: string; url: string } | { error: string } {
  const platform = arch === "arm64" ? "mac-arm64" : "mac-x64";
  const m = (json as { milestones?: Record<string, unknown> } | null)?.milestones?.[String(milestone)] as { version?: unknown; downloads?: { chrome?: unknown } } | undefined;
  if (!m || typeof m !== "object") return { error: `the list has no milestone ${milestone}` };
  const version = m.version;
  if (typeof version !== "string" || !/^[0-9]{1,4}(\.[0-9]{1,6}){3}$/.test(version) || Number(version.split(".")[0]) !== milestone) return { error: "the milestone's version is not a Chrome version of that milestone" };
  const list = Array.isArray(m.downloads?.chrome) ? (m.downloads!.chrome as { platform?: unknown; url?: unknown }[]) : [];
  const row = list.find((d) => d?.platform === platform);
  const url = row?.url;
  const want = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
  if (url !== want) return { error: `the list has no ${platform} zip of ${version} on Google's storage` };
  return { version, url };
}

export const majorOf = (v: string | null | undefined): number | null => (typeof v === "string" && /^[0-9]{1,4}(\.[0-9]{1,6}){1,3}$/.test(v) ? Number(v.split(".")[0]) : null);

// ------------------------------------------------------------------ the step plan

/**
 * The steps, in order. Three job windows: job 1 holds the brief's steps 2, 3 and 5's first download and ends as Chrome's
 * only window (step 6); job 2 holds the two popups (step 4), which may take the front, so they come after job 1; job 3
 * holds step 5's download that still runs at job_end (Chrome's "cancel the download?" case), which may leave its window,
 * so it comes last: a window that stays would refuse the next job window's open.
 */
export type StepKind = "start" | "open" | "page" | "site" | "download" | "downloadBlob" | "popup" | "end" | "endDownload" | "stop";
export type UrlKind = "local" | "site" | "popup" | "file" | "slow";
/**
 * `shape`: the job window's createData (C11, the job window on the Mac): "A" `state` minimized with no `focused`, "A2"
 * `focused` false with `state` minimized (today's before the fix). `control`: the local page's control that the popup
 * step clicks with a real CDP click. `info`: no pass condition.
 */
export type Step = { id: string; job: 1 | 2 | 3 | 4 | null; brief: number; kind: StepKind; url: UrlKind | null; what: string; shape?: "A" | "A2"; control?: string; info?: boolean };
export const PLAN: readonly Step[] = [
  { id: "start", job: null, brief: 1, kind: "start", url: null, what: "the test Chrome with no window and no window switch, the receiver loaded unpacked, the link and the job's list" },
  { id: "open", job: 1, brief: 2, kind: "open", url: null, shape: "A", what: "the job window (shape A: minimized, no focused), its page script and job_cookies" },
  { id: "local", job: 1, brief: 3, kind: "page", url: "local", what: "a navigation to the local page" },
  { id: "site", job: 1, brief: 3, kind: "site", url: "site", what: "a navigation to the site's home page, signed out" },
  { id: "back", job: 1, brief: 3, kind: "page", url: "local", what: "back to the local page" },
  { id: "download", job: 1, brief: 5, kind: "download", url: "file", what: "a link with download from the minimized window: the page script's background tab, where the job's hold takes the file" },
  { id: "downloadBlob", job: 1, brief: 5, kind: "downloadBlob", url: null, what: "a blob: link with download in no document, revoked after its click: the file through the page script's queue" },
  { id: "end", job: 1, brief: 6, kind: "end", url: null, what: "job_end with the job window as Chrome's only window" },
  { id: "openA2", job: 2, brief: 2, kind: "open", url: null, shape: "A2", info: true, what: "an extra job window with today's createData (focused false, minimized): information only" },
  { id: "endA2", job: 2, brief: 6, kind: "end", url: null, info: true, what: "job_end of the extra job window" },
  { id: "open2", job: 3, brief: 2, kind: "open", url: "local", shape: "A", what: "a job window for the popups and the local page" },
  { id: "popupTab", job: 3, brief: 4, kind: "popup", url: "popup", control: "openTab", what: "a real click: window.open of a URL (a tab without the script)" },
  { id: "popupWindow", job: 3, brief: 4, kind: "popup", url: "popup", control: "openWindow", what: "a real click: window.open with popup features (a window without the script)" },
  { id: "popupBlank", job: 3, brief: 4, kind: "popup", url: "file", control: "openBlank", what: "a real click: window.open(\"\"), a fetch, then the placeholder's location (a download)" },
  { id: "popupLink", job: 3, brief: 4, kind: "popup", url: "popup", control: "blankLink", what: "a real click on a link with target _blank" },
  { id: "popupForm", job: 3, brief: 4, kind: "popup", url: "popup", control: "getFormButton", what: "a real click on a GET form's button with target _blank" },
  { id: "popupFocus", job: 3, brief: 4, kind: "popup", url: null, control: "focusButton", what: "a real click whose handler calls window.focus()" },
  { id: "end2", job: 3, brief: 6, kind: "end", url: null, what: "job_end of the popups' job window" },
  { id: "open3", job: 4, brief: 2, kind: "open", url: "local", shape: "A", what: "a last job window and the local page" },
  { id: "endDownload", job: 4, brief: 5, kind: "endDownload", url: "slow", what: "job_end while a download runs (the download guard)" },
  { id: "stop", job: null, brief: 7, kind: "stop", url: null, what: "Chrome's stop and the cleanup" },
];
export const STEP_IDS: readonly string[] = PLAN.map((s) => s.id);

export function urlOf(kind: UrlKind, port: number): string {
  if (kind === "site") return SITE_URL;
  return `http://${LOCAL_HOST}:${port}/${kind === "local" ? "page" : kind}`;
}

/** C5: an entry covers its subdomains. */
export const scopesBody = () => ({ lists: { [JOB_LIST]: [LOCAL_HOST, SITE_DOMAIN] }, scopes: { [JOB_SCOPE]: JOB_LIST }, default: null, operator: "*" });

/**
 * C10's windows.create of a job window on a Mac (src/relay/model.ts, the job connection's Target.createTarget): shape A
 * for a Chrome with no window switch, A2 (today's before the fix) for any other.
 */
export const jobWindowArgs = (shape: "A" | "A2" = "A"): unknown[] =>
  [shape === "A" ? { url: "about:blank", incognito: true, state: "minimized" } : { url: "about:blank", incognito: true, focused: false, state: "minimized" }, JOB_SCOPE, "job"];

// ------------------------------------------------------------------ the test Chrome

/**
 * The test profile's Preferences before the start: developer mode (the state that the operator's one "Load unpacked"
 * leaves), and the service's own keys of a Mac Chrome's profile (`sitePrefs`), with the check's own folder for Chrome's
 * downloads. They do not reach a private window: Chrome asks where to save each download there (C11, a job's download),
 * so the job takes its files at its hold.
 */
export function prefsJson(downloads: string): string {
  return JSON.stringify(sitePrefs({ extensions: { ui: { developer_mode: true } } }, downloads));
}

/**
 * The fallback's flag after the quiet start's. Assumed, not measured: Chrome for Testing is a new app to macOS's privacy
 * rules, and the Media Router's discovery could ask for the Local Network permission; Puppeteer turns it off too.
 */
export const EXTRA_FLAGS: readonly string[] = ["--disable-features=MediaRouter"];

/** The main path ("google") or the fallback ("cft"). */
export type Mode = "google" | "cft";
export const modeOf = (a: { chrome: string | null }): Mode => (a.chrome === null ? "google" : "cft");
/**
 * The main path's flags are the quiet-start check's phase B flags, which loaded an unpacked extension on the Mac Studio,
 * with no window switch, as the service starts a Mac Chrome that can run a job (C11, the switches on the Mac).
 */
export const chromeFlags = (profile: string, mode: Mode): string[] => [...pipeArgs(profile).filter((a) => !windowSwitched([a])), ...(mode === "cft" ? EXTRA_FLAGS : [])];

/**
 * The folders that the test instance's profile must never be in, in any home and in any case (the Mac's disk ignores
 * case): the operator's agent Chrome's state folder, and the default user data folders of Google Chrome and Chrome for
 * Testing.
 */
export const FORBIDDEN_SEGMENTS: readonly RegExp[] = [/\/\.local\/share\/agentwatch-browser\//i, /\/library\/application support\/google\/chrome\//i, /\/library\/application support\/google\/chrome for testing\//i];
const within = (path: string, re: RegExp) => re.test(`${path.replace(/\/+$/, "")}/`);
/** The test profile is an absolute path outside each forbidden folder (`paths`: the profile and its real path). */
export const profileSafe = (paths: readonly string[]): boolean =>
  paths.length > 0 && paths.every((p) => ABS.test(p) && !p.split("/").includes("..") && !FORBIDDEN_SEGMENTS.some((f) => within(p, f)));
/**
 * A process runs on a profile in an agent Chrome's state folder, in any home: one of its `--user-data-dir` values is in
 * it (a main process or a helper). The agent-browser service's own process names that folder in no `--user-data-dir`.
 */
export const agentChromeIn = (rows: readonly { pid: number; command: string }[], self: number = -1): boolean =>
  rows.some((r) => r.pid !== self && userDataDirs(r.command).some((d) => within(d, FORBIDDEN_SEGMENTS[0])));
/** A main process's command line names the test profile and no other `--user-data-dir`. */
export const usesOnly = (command: string, profile: string): boolean => {
  const dirs = userDataDirs(command);
  return dirs.length === 1 && dirs[0] === profile;
};

/**
 * The main path is refused when Google Chrome started but would not load the receiver, or would not give it incognito
 * access: the word of exit 3, after which the fallback (`--chrome`) runs. Null: not refused.
 */
export function refusalOf(mode: Mode, d: { started?: unknown; loaded?: unknown; incognitoAsked?: unknown; incognito?: unknown }): string | null {
  if (mode !== "google" || d.started !== true) return null;
  if (d.loaded !== true) return "google-chrome-refused: Google Chrome did not load the receiver unpacked";
  if (d.incognitoAsked === true && d.incognito !== "load" && d.incognito !== "page") return "google-chrome-refused: Google Chrome gave the receiver no incognito access";
  return null;
}
/** The guards that a run of the mode must pass (each true, or for the screen and the agent Chrome false). */
export const GUARDS_TRUE = { common: ["aqua", "onConsole", "testProfileSafe", "testProfileUsed", "idMatch", "linked", "receiverJob", "receiverMac"], cft: ["chromeForTesting", "sameMajor"] } as const;
export const GUARDS_FALSE = { common: ["screenSharing", "agentChromeRuns", "locked", "personPresent", "windowSwitches"], cft: ["quarantined"] } as const;
/** Whether the guards of the mode pass: the true ones true, the false ones false, incognito "load" or "page", no list refused. */
export function guardsPass(g: Record<string, unknown>, mode: Mode): boolean {
  const t = [...GUARDS_TRUE.common, ...(mode === "cft" ? GUARDS_TRUE.cft : [])], f = [...GUARDS_FALSE.common, ...(mode === "cft" ? GUARDS_FALSE.cft : [])];
  return t.every((k) => g[k] === true) && f.every((k) => g[k] === false) && (g.incognito === "load" || g.incognito === "page") && g.scopesRefused === 0;
}

// ------------------------------------------------------------------ the front sampler

/**
 * The front sampler (JXA, osascript; argv: the harness's pid and its own time limit in ms), the quiet-start check's
 * sampler with two changes. The front app's pid every 5 ms (NSWorkspace's frontmostApplication, the run loop spun as in
 * src/watchback.ts); every 100 ms the on-screen windows, front to back (CGWindowListCopyWindowInfo with on-screen only and
 * no desktop elements), per owner pid: its count of layer-0 windows, the index of its first one among them, and its count
 * of windows of any other layer (a dialog or a bubble can sit above the normal windows). It reads each window's owner pid
 * and layer only, never its name; at its start the session's kCGSSessionOnConsoleKey and CGSSessionScreenIsLocked, and it
 * asks for a latency-critical activity of its own process (no App Nap of its run loop). Lines on stdout: "R <ms>
 * win=kvc|loop|no ppid=yes|no console=yes|no|unknown locked=yes|no|unknown nap=yes|no" once; at a change only "F <ms>
 * <pid>" (0: none) and "W <ms> <pid>:<layer 0>:<first>|-:<other>,..." ("-": no window, "?": the read failed); "B <ms>"
 * every 250 ms; "E <ms> <why>" at its end: its time limit, its parent gone, an error. Nobody reading its stdout ends it.
 */
export const SAMPLER_JXA = String.raw`ObjC.import("AppKit");

const POLL_S = 0.005, WIN_POLLS = 20, BEAT_POLLS = 50;
// NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical. Kept while the script runs.
const ACTIVITY_OPTIONS = 0xFF00EFFFFF;
let activity = null;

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
    let nap = "no";
    try { activity = $.NSProcessInfo.processInfo.beginActivityWithOptionsReason(ACTIVITY_OPTIONS, "agent-browser job window check"); nap = nil(activity) ? "no" : "yes"; } catch (e) { activity = null; }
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
          const p = num(pids[i]), layer = num(layers[i]);
          if (p > 0 && at[p] === undefined) { at[p] = rows.length; rows.push([p, 0, -1, 0]); }
          if (layer === 0) {
            if (p > 0) { const r = rows[at[p]]; if (r[2] < 0) r[2] = index; r[1]++; }
            index++;
          } else if (p > 0) rows[at[p]][3]++;
        }
        return rows.map((r) => r[0] + ":" + r[1] + ":" + (r[2] < 0 ? "-" : r[2]) + ":" + r[3]).join(",") || "-";
      } catch (e) { return "?"; }
    };
    let f = front(), w = windows();
    write("R " + Date.now() + " win=" + (w === "?" ? "no" : how) + " ppid=" + (ppid ? "yes" : "no") + " console=" + consoleOn + " locked=" + locked + " nap=" + nap);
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

export function samplerArgs(parentPid: number, maxMs: number = SAMPLER_MAX_MS): string[] {
  if (!Number.isSafeInteger(parentPid) || parentPid < 1 || parentPid > 9_999_999) throw new Error(`the sampler needs the harness's pid: ${parentPid}`);
  return ["-l", "JavaScript", "-e", SAMPLER_JXA, String(parentPid), String(maxMs)];
}

export type WinRow = { pid: number; count: number; first: number | null; other: number };
export type Tri = boolean | null;
export type Sample =
  | { kind: "R"; t: number; win: string; ppid: boolean; console: Tri; locked: Tri; nap: boolean }
  | { kind: "F"; t: number; pid: number }
  | { kind: "W"; t: number; rows: WinRow[] | null }
  | { kind: "B"; t: number }
  | { kind: "E"; t: number; why: string };

const tri = (v: string | undefined): Tri | undefined => (v === "yes" ? true : v === "no" ? false : v === "unknown" ? null : undefined);

export function parseSampleLine(line: string): Sample | null {
  const [k, ts, ...rest] = line.split(" ");
  if (!/^[RFWBE]$/.test(k ?? "") || !/^[0-9]{10,16}$/.test(ts ?? "")) return null;
  const t = Number(ts);
  if (k === "B") return rest.length === 0 ? { kind: "B", t } : null;
  if (k === "R") {
    if (rest.length !== 5) return null;
    const win = /^win=(kvc|loop|no)$/.exec(rest[0])?.[1], pp = /^ppid=(yes|no)$/.exec(rest[1])?.[1];
    const con = tri(/^console=(\w+)$/.exec(rest[2])?.[1]), lock = tri(/^locked=(\w+)$/.exec(rest[3])?.[1]), nap = /^nap=(yes|no)$/.exec(rest[4])?.[1];
    return win && pp && nap && con !== undefined && lock !== undefined ? { kind: "R", t, win, ppid: pp === "yes", console: con, locked: lock, nap: nap === "yes" } : null;
  }
  if (rest.length !== 1) return null;
  const a = rest[0];
  if (k === "F") return /^[0-9]{1,9}$/.test(a) ? { kind: "F", t, pid: Number(a) } : null;
  if (k === "E") return /^[a-z-]{1,20}$/.test(a) ? { kind: "E", t, why: a } : null;
  if (a === "?") return { kind: "W", t, rows: null };
  if (a === "-") return { kind: "W", t, rows: [] };
  const rows: WinRow[] = [];
  for (const part of a.split(",")) {
    const r = /^([0-9]{1,9}):([0-9]{1,4}):([0-9]{1,4}|-):([0-9]{1,4})$/.exec(part);
    if (!r) return null;
    rows.push({ pid: Number(r[1]), count: Number(r[2]), first: r[3] === "-" ? null : Number(r[3]), other: Number(r[4]) });
  }
  return { kind: "W", t, rows };
}

/**
 * What the sampler saw of the test Chrome (pid `test`; null: not known) from `from` to `to` (ms since 1970).
 * `sampled`: the sampler's lines at most `gapMs` (STEP_GAP_MS) apart from `from` to its first line after `to` (`maxGapMs`: the
 * longest gap; null: no line after `to`). `frontChanges`: the front app's changes in the span; `agentTakes`: those that
 * made the test Chrome the front app; `took`: whether it took the front, null when that cannot be told (not sampled, no
 * front known at `from`, or the test Chrome already in front then); `inFrontMs`: the time that it was the front app.
 * With the window states known (a state at `from`, no failed read in the span): `windows`, the most on-screen layer-0
 * windows of the test Chrome at one sample; `otherWindows`, the most on-screen windows of it at another layer;
 * `testChromeInFront`, whether at some sample its first layer-0 window was the first of all (front of every app's normal
 * windows) or it had a window of another layer on the screen.
 */
export type StepFront = {
  sampled: boolean; maxGapMs: number | null; frontAtStart: Who | null; frontChanges: number; agentTakes: number; took: boolean | null; inFrontMs: number;
  windowsKnown: boolean; windows: number | null; otherWindows: number | null; testChromeInFront: boolean | null;
};

export function stepFront(samples: readonly Sample[], from: number, to: number, test: number | null, gapMs: number = STEP_GAP_MS): StepFront {
  let front: number | null = null, rows: WinRow[] | null | undefined;
  const fronts: { t: number; pid: number }[] = [], wins: (WinRow[] | null)[] = [], marks: number[] = [];
  for (const s of samples) {
    if (s.t > from && (s.kind === "B" || s.kind === "F" || s.kind === "W")) marks.push(s.t);
    if (s.kind === "F") { if (s.t <= from) front = s.pid; else if (s.t <= to) fronts.push(s); }
    else if (s.kind === "W") { if (s.t <= from) rows = s.rows; else if (s.t <= to) wins.push(s.rows); }
  }
  let gap: number | null = null, prev = from;
  for (const m of marks.sort((a, b) => a - b)) { gap = Math.max(gap ?? 0, m - prev); prev = m; if (m > to) break; }
  if (prev <= to) gap = null;
  const isTest = (pid: number | null) => test !== null && pid === test;
  const out: StepFront = { sampled: gap !== null && gap <= gapMs, maxGapMs: gap, frontAtStart: whoOf(front, test), frontChanges: fronts.length, agentTakes: 0, took: null, inFrontMs: 0,
    windowsKnown: rows !== undefined && rows !== null && wins.every((w) => w !== null), windows: null, otherWindows: null, testChromeInFront: null };
  let at = from, cur = front;
  for (const f of fronts) {
    if (isTest(cur)) out.inFrontMs += f.t - at;
    if (isTest(f.pid) && !isTest(cur)) out.agentTakes++;
    at = f.t; cur = f.pid;
  }
  if (isTest(cur)) out.inFrontMs += to - at;
  if (out.sampled && front !== null && test !== null && !isTest(front)) out.took = out.agentTakes > 0;
  if (!out.windowsKnown || test === null) return out;
  out.windows = 0; out.otherWindows = 0; out.testChromeInFront = false;
  for (const r of [rows!, ...(wins as WinRow[][])]) {
    const mine = r.find((x) => x.pid === test);
    if (!mine) continue;
    out.windows = Math.max(out.windows, mine.count);
    out.otherWindows = Math.max(out.otherWindows, mine.other);
    if (mine.first === 0 || mine.other > 0) out.testChromeInFront = true;
  }
  return out;
}

// ------------------------------------------------------------------ the Dock read

/**
 * One read of what the Dock can show of the test Chrome (JXA, osascript; argv: its pid), with no input and no
 * Accessibility: its activation policy (regular: it has a Dock icon), whether it is hidden or active, its layer-0
 * windows on the screen and off it (a minimized window is off it: the Dock shows it as a tile), by owner pid, layer and
 * kCGWindowIsOnscreen only; and the Dock's own setting minimize-to-application (read only): whether a minimized window
 * goes into the app's icon instead of a tile. The Dock's tiles, a bounce and a badge are not readable without
 * Accessibility. One line: "D policy=regular|accessory|prohibited|gone|unknown hidden=.. active=.. on=<n>|? off=<n>|?
 * mta=yes|no|unknown".
 */
export const DOCK_JXA = String.raw`ObjC.import("AppKit");
function run(argv) {
  if (argv.length !== 1 || !/^[1-9][0-9]{0,8}$/.test(argv[0])) return "D usage";
  const nil = (o) => o === undefined || o === null || (typeof o.isNil === "function" && o.isNil());
  const num = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[0-9]+$/.test(v) ? Number(v) : NaN);
  const flag = (v) => (v === true || num(v) === 1 ? "yes" : v === false || num(v) === 0 ? "no" : "unknown");
  const pid = Number(argv[0]);
  let policy = "unknown", hidden = "unknown", active = "unknown", on = "?", off = "?", mta = "unknown";
  try {
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (nil(app) || flag(app.isTerminated) === "yes") policy = "gone";
    else {
      const p = num(app.activationPolicy);
      policy = p === 0 ? "regular" : p === 1 ? "accessory" : p === 2 ? "prohibited" : "unknown";
      hidden = flag(app.isHidden);
      active = flag(app.isActive);
    }
  } catch (e) { policy = "unknown"; }
  try {
    ObjC.import("CoreGraphics");
    const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(16, 0));
    if (!nil(list)) {
      const pids = ObjC.deepUnwrap(list.valueForKey("kCGWindowOwnerPID")), layers = ObjC.deepUnwrap(list.valueForKey("kCGWindowLayer")), shown = ObjC.deepUnwrap(list.valueForKey("kCGWindowIsOnscreen"));
      if (Array.isArray(pids) && Array.isArray(layers) && Array.isArray(shown) && pids.length === layers.length && pids.length === shown.length) {
        let a = 0, b = 0;
        for (let i = 0; i < pids.length; i++) if (num(pids[i]) === pid && num(layers[i]) === 0) { if (flag(shown[i]) === "yes") a++; else b++; }
        on = String(a); off = String(b);
      }
    }
  } catch (e) { on = "?"; off = "?"; }
  try {
    const d = $.NSUserDefaults.alloc.initWithSuiteName("com.apple.dock");
    if (!nil(d)) { const v = d.objectForKey("minimize-to-application"); mta = nil(v) ? "no" : flag(ObjC.unwrap(v)); }
  } catch (e) { mta = "unknown"; }
  return "D policy=" + policy + " hidden=" + hidden + " active=" + active + " on=" + on + " off=" + off + " mta=" + mta;
}
`;

export type Dock = { icon: boolean | null; policy: string; hidden: Tri; active: Tri; onScreen: number | null; offScreen: number | null; minimizeToApp: Tri };
const POLICIES = ["regular", "accessory", "prohibited", "gone", "unknown"];

export function parseDockLine(text: string | null): Dock | null {
  const m = /^D policy=([a-z]+) hidden=(yes|no|unknown) active=(yes|no|unknown) on=([0-9]{1,4}|\?) off=([0-9]{1,4}|\?) mta=(yes|no|unknown)$/.exec((text ?? "").trim());
  if (!m || !POLICIES.includes(m[1])) return null;
  const n = (v: string) => (v === "?" ? null : Number(v));
  return { icon: m[1] === "regular" ? true : m[1] === "accessory" || m[1] === "prohibited" ? false : null, policy: m[1], hidden: tri(m[2])!, active: tri(m[3])!, onScreen: n(m[4]), offScreen: n(m[5]), minimizeToApp: tri(m[6])! };
}

// ------------------------------------------------------------------ the page recorder

/**
 * The page recorder, in an isolated world of each document of the job tab (Page.addScriptToEvaluateOnNewDocument): the
 * window's own focus and blur events, visibility changes, and every 100 ms whether the document has the focus and is
 * visible (a hidden page's timer runs about once a second). READ_JS takes the counts since the last read, with the
 * page's HTTP status (a number) and whether it is loaded: no URL, no text of the page.
 */
export const RECORDER_JS = `(() => {
  if (globalThis.__jwm) return;
  const s = { focus: 0, blur: 0, vis: 0, samples: 0, focused: 0, visible: 0 };
  addEventListener("focus", (e) => { if (e.target === window) s.focus++; });
  addEventListener("blur", (e) => { if (e.target === window) s.blur++; });
  document.addEventListener("visibilitychange", () => { s.vis++; });
  const look = () => { s.samples++; if (document.hasFocus()) s.focused++; if (document.visibilityState === "visible") s.visible++; };
  look();
  setInterval(look, 100);
  globalThis.__jwm = { take() { const r = { ...s }; for (const k of Object.keys(s)) s[k] = 0; return r; } };
})();`;

export const READ_JS = `(() => {
  const r = globalThis.__jwm ? globalThis.__jwm.take() : null;
  if (!r) return null;
  let status = null;
  try { const n = performance.getEntriesByType("navigation")[0]; status = n && typeof n.responseStatus === "number" ? n.responseStatus : null; } catch (e) { status = null; }
  return { ...r, status, loaded: document.readyState === "complete" };
})()`;

export type PageRead = { focus: number; blur: number; vis: number; samples: number; focused: number; visible: number; status: number | null; loaded: boolean };
export type PageFacts = { reads: number; focus: number; blur: number; visibilityChanges: number; samples: number; focusedSamples: number; visibleSamples: number; status: number | null; loaded: boolean | null };

export function pageReadOf(v: unknown): PageRead | null {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const n = (k: string) => (typeof o[k] === "number" && Number.isSafeInteger(o[k]) && (o[k] as number) >= 0 ? (o[k] as number) : null);
  const counts = ["focus", "blur", "vis", "samples", "focused", "visible"].map(n);
  if (counts.some((x) => x === null) || typeof o.loaded !== "boolean") return null;
  const st = o.status === null ? null : n("status");
  if (o.status !== null && (st === null || st < 100 || st > 999)) return null;
  const [focus, blur, vis, samples, focused, visible] = counts as number[];
  return { focus, blur, vis, samples, focused, visible, status: st, loaded: o.loaded };
}

export function pageFacts(reads: readonly (PageRead | null)[]): PageFacts | null {
  const ok = reads.filter((r): r is PageRead => r !== null);
  if (!ok.length) return null;
  const sum = (k: keyof PageRead) => ok.reduce((a, r) => a + (r[k] as number), 0);
  const last = ok[ok.length - 1];
  return { reads: ok.length, focus: sum("focus"), blur: sum("blur"), visibilityChanges: sum("vis"), samples: sum("samples"), focusedSamples: sum("focused"), visibleSamples: sum("visible"), status: last.status, loaded: last.loaded };
}

// ------------------------------------------------------------------ the local pages

/** The download's bytes (text, so no download check of Chrome flags it): the same each run. */
const LINE = "agent-browser job window check: a local test file.\n";
export function fileBody(bytes: number = FILE_BYTES): Buffer {
  const line = Buffer.from(LINE);
  const b = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i += line.length) line.copy(b, i, 0, Math.min(line.length, bytes - i));
  return b;
}

const PAGE = (title: string, body = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="font:16px sans-serif;margin:2em"><p>agent-browser job window check: a local test page.</p>${body}</body></html>`;
/** The controls of the popup steps (PLAN's `control`): each a block of its own, so a real click hits it alone. */
export const CONTROLS_HTML = `
<button id="openTab" style="display:block;width:240px;height:32px;margin:8px 0">open a tab</button>
<button id="openWindow" style="display:block;width:240px;height:32px;margin:8px 0">open a window</button>
<button id="openBlank" style="display:block;width:240px;height:32px;margin:8px 0">open a blank window</button>
<a id="blankLink" href="/popup?link=1" target="_blank" style="display:block;width:240px;height:32px;margin:8px 0">a link to a new window</a>
<form id="getForm" action="/popup" method="get" target="_blank" style="margin:8px 0"><input type="hidden" name="form" value="1"><button id="getFormButton" style="display:block;width:240px;height:32px">a form to a new window</button></form>
<button id="focusButton" style="display:block;width:240px;height:32px;margin:8px 0">focus</button>
<script>
  document.getElementById("openTab").addEventListener("click", () => { window.open("/popup?tab=1"); });
  document.getElementById("openWindow").addEventListener("click", () => { window.open("/popup?window=1", "_blank", "popup,width=480,height=360"); });
  document.getElementById("openBlank").addEventListener("click", () => {
    const w = window.open("");
    fetch("/where").then((r) => r.text()).then((u) => { w.location = u; });
  });
  document.getElementById("focusButton").addEventListener("click", () => { window.focus(); });
</script>`;
/** The URL that the blank window's fetch gives: the test file, so the background tab downloads it. */
export const whereOf = (port: number) => `http://${LOCAL_HOST}:${port}/file?blank=1`;

export type Answer = { status: number; headers: Record<string, string>; body: string | Buffer | null; served: "page" | "popup" | "file" | "slow" | "where" | null };
/** The page server's answer by the path (no query) and the Host header; `slow` has no body: the harness writes it in chunks. */
export function answerFor(method: string, path: string, host: string | undefined, port: number): Answer {
  const plain = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
  if (host !== `${LOCAL_HOST}:${port}`) return { status: 421, headers: plain, body: "", served: null };
  if (method !== "GET") return { status: 405, headers: plain, body: "", served: null };
  const p = path.split("?")[0];
  const html = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  if (p === "/page") return { status: 200, headers: html, body: PAGE("Job window check", CONTROLS_HTML), served: "page" };
  if (p === "/where") return { status: 200, headers: plain, body: whereOf(port), served: "where" };
  if (p === "/popup") return { status: 200, headers: html, body: PAGE("Job window check popup"), served: "popup" };
  const attachment = (name: string, bytes: number) => ({ ...plain, "content-length": String(bytes), "content-disposition": `attachment; filename="${name}"` });
  if (p === "/file") return { status: 200, headers: attachment(FILE_NAME, FILE_BYTES), body: fileBody(), served: "file" };
  if (p === "/slow") return { status: 200, headers: attachment(SLOW_NAME, SLOW_BYTES), body: null, served: "slow" };
  return { status: 404, headers: plain, body: "", served: null };
}

export const cookieIn = (header: string | undefined): boolean => (header ?? "").split(";").some((c) => c.trim() === `${COOKIE.name}=${COOKIE.value}`);

export const downloadScript = (path: "/file" | "/slow", name: string): string =>
  `(() => { const a = document.createElement("a"); a.href = ${JSON.stringify(path)}; a.download = ${JSON.stringify(name)}; document.body.append(a); a.click(); a.remove(); return true; })()`;
/**
 * C11's blob: case as FileSaver does it: the test file's bytes (fileBody's) as a blob: URL, a link with `download` in no
 * document, its click by `new MouseEvent("click")` (which no listener can cancel), and the revoke at once.
 */
export const blobScript = (name: string, bytes: number): string =>
  `(() => { const line = ${JSON.stringify(LINE)}; const s = line.repeat(Math.ceil(${bytes} / line.length)).slice(0, ${bytes});`
  + ` const u = URL.createObjectURL(new Blob([s], { type: "text/plain" })); const a = document.createElement("a"); a.href = u; a.download = ${JSON.stringify(name)};`
  + ` a.dispatchEvent(new MouseEvent("click")); URL.revokeObjectURL(u); return true; })()`;
export const popupScript = (url: string, asWindow: boolean): string =>
  `window.open(${JSON.stringify(url)}, "_blank"${asWindow ? ', "popup,width=480,height=360"' : ""}) !== null`;

// ------------------------------------------------------------------ the bridge client of the link stand-in

export type BridgeRes = { ok: true; data: unknown } | { ok: false; error: string };
export type BridgeEvent = Record<string, unknown> & { ev: string };

/**
 * The bridge side of the link stand-in (C10): each call goes as one request in parts with "ch":"bridge" (`send` is
 * NativeLink.sendBridge) and waits for its res; the events go to the listeners. A res in parts (above C4's
 * MAX_TO_DAEMON) is not joined: its call ends as a timeout (the check's results are small). At a link's end each call
 * ends as "disconnected".
 */
export class BridgeClient {
  private next = 1;
  private readonly waits = new Map<string, { resolve: (r: BridgeRes) => void; timer: NodeJS.Timeout }>();
  readonly listeners = new Set<(ev: BridgeEvent) => void>();
  resultParts = 0;
  private readonly send: (parts: Part[]) => boolean;
  private readonly prefix: string;
  private readonly slackMs: number;
  constructor(send: (parts: Part[]) => boolean, prefix: string, slackMs: number = BRIDGE_SLACK_MS) {
    if (!/^[0-9a-f]{8}$/.test(prefix)) throw new Error("a bridge id prefix is 8 hex digits");
    this.send = send; this.prefix = prefix; this.slackMs = slackMs;
  }
  call(op: string, args: unknown[], waitMs: number = BRIDGE_WAIT_MS): Promise<BridgeRes> {
    const id = `${this.prefix}-${this.next++}`;
    let sent = false;
    try { sent = this.send(splitParts(id, { t: "req", id, op, args, wait: waitMs }, "bridge")); } catch { sent = false; }
    if (!sent) return Promise.resolve({ ok: false, error: "not connected" });
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.waits.delete(id); resolve({ ok: false, error: "timeout" }); }, waitMs + this.slackMs);
      this.waits.set(id, { resolve, timer });
    });
  }
  /** A message of channel bridge from the link (res, ev or part). */
  message(msg: Record<string, unknown>): void {
    if (msg.t === "res" && typeof msg.id === "string") {
      const w = this.waits.get(msg.id);
      if (!w) return;
      this.waits.delete(msg.id);
      clearTimeout(w.timer);
      w.resolve(msg.ok === true ? { ok: true, data: msg.data ?? null } : { ok: false, error: typeof msg.error === "string" && msg.error ? msg.error.slice(0, 200) : "error" });
    } else if (msg.t === "ev" && typeof msg.ev === "string") {
      for (const l of this.listeners) { try { l(msg as BridgeEvent); } catch {} }
    } else if (msg.t === "part") this.resultParts++;
  }
  down(): void {
    for (const [id, w] of this.waits) { this.waits.delete(id); clearTimeout(w.timer); w.resolve({ ok: false, error: "disconnected" }); }
  }
  pending(): number { return this.waits.size; }
}

// ------------------------------------------------------------------ the download's tie and the window before job_end

/** A download item as downloads.onCreated and onChanged give it (C10). */
export type Item = { id: number; url: string | null; finalUrl: string | null; startMs: number | null; incognito: boolean | null; state: string | null; danger: string | null; paused: boolean | null;
  error: string | null; bytes: number | null };
/** C11's tie: the slack of the item's start before the download's Page.downloadWillBegin. */
export const TIE_SLACK_MS = 10_000;
/**
 * The item that C11's rule ties to a download of `url` that began at `beganAt` (ms; its Page.downloadWillBegin, or the
 * click that started it): its finalUrl (or, before the redirects are known, its url) is `url`, and it started at most
 * TIE_SLACK_MS before `beganAt`, or later; the first such. Never a search by URL alone.
 */
export function tieItem(items: Iterable<Item>, url: string, beganAt: number): Item | null {
  let best: Item | null = null;
  for (const it of items) {
    if ((it.finalUrl ?? it.url) !== url || it.startMs === null || it.startMs < beganAt - TIE_SLACK_MS) continue;
    if (best === null || it.startMs < best.startMs!) best = it;
  }
  return best;
}
/** The test Chrome had no window on the screen (of any layer) at the last window read at or before `t`; null when not known. */
export function noWindowAt(samples: readonly Sample[], t: number, test: number | null): boolean | null {
  if (test === null) return null;
  let rows: WinRow[] | null | undefined;
  for (const x of samples) if (x.kind === "W" && x.t <= t) rows = x.rows;
  if (rows === undefined || rows === null) return null;
  const mine = rows.find((r) => r.pid === test);
  return !mine || (mine.count === 0 && mine.other === 0);
}

/**
 * Which download UI of the test Chrome came on the screen in a download step, from the window reads only (owner and
 * layer, never a name): `panel`, a window of another layer (a Save panel of its own, which Chrome shows for a tab with no
 * view in a window); `sheet`, a second layer-0 window while Chrome's item has no name (a Save panel as a sheet of the
 * tab's window: the item waits for its path); `bubble`, a second layer-0 window while the item has its name (the download
 * bubble); `window`, the job window alone; `none`. Null when the reads are not known.
 */
export function downloadUiOf(f: { windowsKnown: boolean; windows: number | null; otherWindows: number | null } | null, named: boolean | null): string | null {
  if (f === null || !f.windowsKnown || f.windows === null || f.otherWindows === null) return null;
  if (f.otherWindows > 0) return "panel";
  if (f.windows >= 2) return named === true ? "bubble" : "sheet";
  return f.windows === 1 ? "window" : "none";
}
/** How the harness's read of the slow file ended: `complete` (its file), `interrupted` (a stop, a cut or a failure), null while it runs. */
export const readEndOf = (r: object | null): "complete" | "interrupted" | null => (r === null ? null : "path" in r ? "complete" : "interrupted");
/** The slow file's folder holds it: only a read that ended can tell (while it runs the file is its own); null otherwise. */
export const fileLeftOf = (exists: boolean, readEnded: string | null): boolean | null => (readEnded === null ? null : exists);

/** The steps whose download UI the result names. */
export const isDownloadStep = (s: Step) => s.kind === "download" || s.kind === "downloadBlob" || s.kind === "endDownload" || s.control === "openBlank";
/** The steps of a link with `download` (C11, the job page's new windows on the Mac): their pass needs the window reads too. */
export const isLinkStep = (s: Step) => s.kind === "download" || s.kind === "downloadBlob";
/**
 * A link step passes when the file reached the job (`held`: at the hold or through the queue) with its bytes (`landed`),
 * Chrome began no download and made no item, no download UI came on the screen and the job window stayed minimized.
 */
export const linkPassed = (step: Record<string, unknown>): boolean => {
  const d = (step.detail ?? {}) as Record<string, unknown>;
  return d.held === true && d.landed === true && d.chromeBegan === false && d.itemSeen === false && step.downloadUi === "none" && step.windowState === "minimized";
};
/** The steps that ran unsampled, but the stop: the sampler's own stop can leave no line after it. */
export const unsampledOf = (steps: Record<string, Record<string, unknown>>): number =>
  PLAN.filter((s) => s.kind !== "stop" && steps[s.id]?.ran === true && steps[s.id].sampled !== true).length;

// ------------------------------------------------------------------ fixed words of answers and states

/**
 * Each answer text of a job window's windows.create, as a fixed word: the receiver's (C10; chrome-extension's
 * agent/job-window.js, agent/bridge.js and agent/link.js) and the bridge client's own ("not connected", "disconnected",
 * its own "timeout", and "error" for a res with no text). Any other text is a Chrome call's own error (a rule update, a
 * key, a window): `other`, with openFacts' class and text.
 */
export const OPEN_WORDS: Readonly<Record<string, string>> = {
  "not allowed in incognito": "no-incognito", "another private window is open": "another-window", "no list for this scope": "no-list",
  "job window not minimized": "not-minimized", detached: "detached", "bad args": "bad-args", "bad wait": "bad-wait", "unknown op": "unknown-op",
  "request failed": "request-failed", timeout: "timeout", "not connected": "link", disconnected: "link", error: "no-text",
};
export function openWord(r: BridgeRes): string {
  if (r.ok) return "ok";
  return Object.hasOwn(OPEN_WORDS, r.error) ? OPEN_WORDS[r.error] : "other";
}
/** The kinds of an answer text that OPEN_WORDS does not know, by the words that Chrome's errors use. */
export const ANSWER_CLASSES = ["rules", "storage", "window", "tab", "other"] as const;
export function answerClass(text: string): (typeof ANSWER_CLASSES)[number] {
  if (/\brules?\b/i.test(text)) return "rules";
  if (/storage|quota/i.test(text)) return "storage";
  if (/\bwindows?\b/i.test(text)) return "window";
  return /\btabs?\b/i.test(text) ? "tab" : "other";
}
export const ANSWER_TEXT_MAX = 80;
/**
 * An answer text for the result: each URL as `<url>` and each path (a token with a slash or a backslash, or one that
 * starts with a tilde) as `<path>`, printable ASCII only, one space between words, at most ANSWER_TEXT_MAX characters.
 * Its own output gives the same text again (checkResult reads it so).
 */
export function answerText(text: string): string {
  return text
    .replace(/[^\x20-\x7e]+/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, "<url>")
    .replace(/\b(?:about|blob|data|file|javascript|chrome|chrome-extension|chrome-error|devtools):\S+/gi, "<url>")
    .split(/\s+/)
    .map((t) => (/[/\\]/.test(t) || t.startsWith("~") ? "<path>" : t))
    .join(" ")
    .trim()
    .slice(0, ANSWER_TEXT_MAX)
    .trim();
}
/** A job window's create in the result: its word, and for an answer of no fixed word (`other`) its class and its text. */
export function openFacts(r: BridgeRes): { created: string; createdClass: string | null; createdText: string | null } {
  const created = openWord(r);
  if (r.ok || created !== "other") return { created, createdClass: null, createdText: null };
  const text = answerText(r.error);
  return { created, createdClass: answerClass(r.error), createdText: text === "" ? null : text };
}
/** C4's job_end answer as a word: closed, not-closed (`job not closed`), timeout, link, or error. */
export function endWord(e: { ok: true } | { ok: false; message: string; kind?: string }): string {
  if (e.ok) return "closed";
  if (e.message === "job not closed") return "not-closed";
  if (e.kind === "timeout") return "timeout";
  if (e.kind === "down" || e.kind === "dropped") return "link";
  return "error";
}
export const STATES = ["normal", "minimized", "maximized", "fullscreen", "locked-fullscreen"] as const;
export const stateWord = (v: unknown): string | null => (typeof v === "string" && (STATES as readonly string[]).includes(v) ? v : v === undefined || v === null ? null : "other");
export const downloadWord = (v: unknown): string | null => (v === "in_progress" ? "in-progress" : v === "interrupted" || v === "complete" ? v : v === undefined || v === null ? null : "other");
/** chrome.downloads' danger as a word: safe, accepted, or other (a dangerous verdict or a scan that waits). */
export const dangerWord = (v: unknown): string | null => (v === "safe" || v === "accepted" ? v : v === undefined || v === null ? null : "other");
/** chrome.downloads' interrupt reason by its kind (FILE_*, NETWORK_*, SERVER_*, USER_*, CRASH). */
export const errorWord = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  const k = typeof v === "string" ? /^(FILE|NETWORK|SERVER|USER|CRASH)(_|$)/.exec(v)?.[1] : undefined;
  return k ? k.toLowerCase() : "other";
};
export const progressWord = (v: unknown): string | null => (v === "inProgress" ? "in-progress" : v === "completed" ? "complete" : v === "canceled" ? "canceled" : v === undefined || v === null ? null : "other");

// ------------------------------------------------------------------ the guards

/** A person at the Mac: the HID system saw an input event less than this long ago. */
export const PRESENCE_IDLE_MS = 60_000;
/** ioreg's read of the HID system's idle time, read only. */
export const IOREG_ARGS: readonly string[] = ["-c", "IOHIDSystem", "-r", "-d", "1", "-k", "HIDIdleTime"];
/** The HID system's idle time in ms from ioreg's text (ns; with more than one entry, the least), or null. */
export function hidIdleMs(text: string | null): number | null {
  if (text === null || text.length > 1 << 20) return null;
  const all: number[] = [];
  for (const line of text.split("\n")) {
    const at = line.indexOf('"HIDIdleTime" = ');
    if (at < 0) continue;
    const v = line.slice(at + 16).trim();
    if (/^[0-9]{1,20}$/.test(v)) all.push(Number(BigInt(v) / 1_000_000n));
  }
  return all.length ? Math.min(...all) : null;
}

/**
 * The lock read during the run (JXA, osascript; no argv): the session's kCGSSessionOnConsoleKey and
 * CGSSessionScreenIsLocked, as the sampler reads them at its start. One line: "G console=yes|no|unknown
 * locked=yes|no|unknown".
 */
export const GUARD_JXA = String.raw`ObjC.import("CoreGraphics");
function run(argv) {
  const nil = (o) => o === undefined || o === null || (typeof o.isNil === "function" && o.isNil());
  const num = (v) => (typeof v === "number" ? v : typeof v === "string" && /^-?[0-9]+$/.test(v) ? Number(v) : NaN);
  const flag = (v) => (v === true || num(v) === 1 ? "yes" : v === false || num(v) === 0 ? "no" : "unknown");
  try {
    const d = ObjC.castRefToObject($.CGSessionCopyCurrentDictionary());
    if (nil(d)) return "G console=unknown locked=unknown";
    const l = d.objectForKey("CGSSessionScreenIsLocked");
    return "G console=" + flag(ObjC.deepUnwrap(d.objectForKey("kCGSSessionOnConsoleKey"))) + " locked=" + (nil(l) ? "no" : flag(ObjC.deepUnwrap(l)));
  } catch (e) { return "G console=unknown locked=unknown"; }
}
`;
export function parseGuardLine(text: string | null): { console: Tri; locked: Tri } | null {
  const m = /^G console=(yes|no|unknown) locked=(yes|no|unknown)$/.exec((text ?? "").trim());
  return m ? { console: tri(m[1])!, locked: tri(m[2])! } : null;
}

/** The words of the guards that the run reads again before each step; the first that fails stops the run (exit 4). */
export const LIVE_WORDS = ["netstat-unreadable", "screen-sharing", "lock-unreadable", "screen-locked", "not-on-console", "ps-unreadable", "agent-chrome-running", "idle-unreadable", "person-present"] as const;
export type Live = { netstat: string | null; lock: { console: Tri; locked: Tri } | null; rows: readonly { pid: number; command: string }[] | null; idleMs: number | null; self?: number };
/** The first guard that fails, by its word, or null; a read that fails fails its guard. */
export function liveGuard(l: Live): (typeof LIVE_WORDS)[number] | null {
  if (l.netstat === null) return "netstat-unreadable";
  if (screenSharingIn(l.netstat)) return "screen-sharing";
  if (l.lock === null || l.lock.locked === null || l.lock.console === null) return "lock-unreadable";
  if (l.lock.locked) return "screen-locked";
  if (!l.lock.console) return "not-on-console";
  if (l.rows === null) return "ps-unreadable";
  if (agentChromeIn(l.rows, l.self)) return "agent-chrome-running";
  if (l.idleMs === null) return "idle-unreadable";
  if (l.idleMs < PRESENCE_IDLE_MS) return "person-present";
  return null;
}

// ------------------------------------------------------------------ the downloads outside the test folder

const TEST_NAME = /^(jwm-test|jwm-slow)/;
const UNCONFIRMED = /^Unconfirmed [0-9]{1,12}\.crdownload$/;
/** The bytes of a test download, whole or in part: a start of the file, or of the slow download's chunks. */
export function isTestBytes(b: Buffer): boolean {
  if (b.length === 0) return false;
  if (b.length <= FILE_BYTES && fileBody(FILE_BYTES).subarray(0, b.length).equals(b)) return true;
  if (b.length > SLOW_BYTES) return false;
  const chunk = fileBody(SLOW_CHUNK);
  for (let at = 0; at < b.length; at += SLOW_CHUNK) { const part = b.subarray(at, at + SLOW_CHUNK); if (!chunk.subarray(0, part.length).equals(part)) return false; }
  return true;
}
/**
 * Whether a file that Chrome put outside the test folder during the run (its mtime at or after `runStart`) is the
 * harness's own: its name with the harness's prefix, or a name of Chrome's partial download ("Unconfirmed
 * <n>.crdownload") with a test download's bytes (`bytes` reads it; null: not read).
 */
export function testFileOutside(name: string, mtimeMs: number, runStart: number, bytes: () => Buffer | null): boolean {
  if (mtimeMs < runStart) return false;
  if (TEST_NAME.test(name)) return true;
  if (!UNCONFIRMED.test(name)) return false;
  const b = bytes();
  return b !== null && isTestBytes(b);
}

/** An ESTABLISHED TCP connection on the local port 5900 (Screen Sharing) in `netstat -an -p tcp`'s text. */
export function screenSharingIn(netstat: string): boolean {
  return netstat.split("\n").some((l) => l.includes("ESTABLISHED") && /^\S+\s+\d+\s+\d+\s+\S+\.5900\s/.test(l.trim()));
}

// ------------------------------------------------------------------ the result

export type Failed = { guards: boolean; sampler: boolean; steps: boolean; downloads: boolean; cleanup: boolean; crash: boolean; stopped: boolean; timeLimit: boolean };
export const RESULT_KEYS = ["harness", "version", "ok", "failed", "mac", "versions", "commit", "dirty", "ms", "guards", "sampler", "summary", "steps", "cleanup"] as const;
export const VERSION_KEYS = ["macos", "chrome", "googleChrome", "node", "receiver"] as const;
export type Versions = Record<(typeof VERSION_KEYS)[number], string | null>;
export type Result = {
  ok: boolean; failed: Failed; mac: boolean; versions: Versions; commit: string | null; dirty: boolean | null; ms: number;
  guards: Record<string, unknown> | null; sampler: Record<string, unknown> | null; summary: Record<string, unknown> | null; steps: Record<string, unknown> | null; cleanup: Record<string, unknown> | null;
};
export function resultOf(r: Result): Record<string, unknown> {
  return { harness: HARNESS, version: VERSION, ok: r.ok, failed: r.failed, mac: r.mac, versions: r.versions, commit: r.commit, dirty: r.dirty, ms: r.ms, guards: r.guards, sampler: r.sampler, summary: r.summary, steps: r.steps, cleanup: r.cleanup };
}

export const STEP_KEYS = ["ran", "ms", "sampled", "maxGapMs", "frontAtStart", "frontChanges", "agentTakes", "took", "inFrontMs", "testChromeInFront", "windows", "otherWindows",
  "focusChanges", "dialogSeen", "windowOpenedAtEnd", "windowState", "windowFocused", "downloadUi", "page", "dock", "detail"] as const;

/** `endFrom`: the send of the step's job_end. */
export type StepRec = {
  from: number; to: number; endFrom: number | null; failed: boolean; page: PageFacts | null; dock: Dock | null; windowState: string | null; windowFocused: boolean | null;
  windowOpenedAtEnd: boolean | null; detail: Record<string, unknown>;
  /** An end step: right before its job_end, windows.get said minimized and the last window read had no window of the test Chrome on the screen. */
  minimizedBeforeEnd?: boolean | null;
};
export const isEndKind = (k: StepKind) => k === "end" || k === "endDownload";

/**
 * One step's object: STEP_KEYS in order. `dialogSeen` (an end step): a window of the test Chrome on the screen, of any
 * layer, from the job_end's send to the step's end, only when its job window was confirmed minimized right before the
 * job_end (StepRec's minimizedBeforeEnd), so a window there is a dialog or a window that came back; else null.
 * `windowOpenedAtEnd`: a page target that was not there before the job_end.
 */
export function stepOut(step: Step, rec: StepRec | null, front: StepFront | null, endFront: StepFront | null): Record<string, unknown> {
  if (rec === null || front === null) return Object.fromEntries(STEP_KEYS.map((k) => [k, k === "ran" ? false : null]));
  const end = isEndKind(step.kind), e = endFront ?? front;
  return {
    ran: true, ms: rec.to - rec.from, sampled: front.sampled, maxGapMs: front.maxGapMs, frontAtStart: front.frontAtStart, frontChanges: front.frontChanges, agentTakes: front.agentTakes,
    took: front.took, inFrontMs: front.inFrontMs, testChromeInFront: front.testChromeInFront, windows: front.windows, otherWindows: front.otherWindows,
    focusChanges: rec.page ? rec.page.focus + rec.page.blur : null,
    dialogSeen: end && rec.minimizedBeforeEnd === true ? (e.windowsKnown && e.windows !== null && e.otherWindows !== null ? e.windows + e.otherWindows > 0 : null) : null,
    windowOpenedAtEnd: end ? rec.windowOpenedAtEnd : null,
    windowState: rec.windowState, windowFocused: rec.windowFocused,
    downloadUi: isDownloadStep(step) ? downloadUiOf(front, typeof rec.detail.itemNamed === "boolean" ? rec.detail.itemNamed : null) : null,
    page: rec.page, dock: rec.dock, detail: rec.detail,
  };
}

/** The words of a download UI of its own: a panel, a sheet or a bubble; the job window alone (`window`) is not one. */
const UI_WORDS = ["panel", "sheet", "bubble"];

/**
 * The run's summary: over the steps that ran, whether the test Chrome took the front or had a window in front; over the
 * steps with an open job window, whether that window had the focus; over the end steps, a dialog or a new window. A flag
 * is true when one step says so, else null when one step could not tell, else false. The sums count the steps that
 * have the number.
 */
export function summaryOf(steps: Record<string, Record<string, unknown>>): Record<string, unknown> {
  const ran = PLAN.filter((s) => steps[s.id]?.ran === true);
  const of = (f: (s: Step) => boolean) => ran.filter(f).map((s) => steps[s.id]);
  const any = (rows: Record<string, unknown>[], k: string): boolean | null => (rows.some((r) => r[k] === true) ? true : rows.some((r) => r[k] === null) ? null : false);
  const sum = (k: string) => { const v = ran.map((s) => steps[s.id][k]).filter((x): x is number => typeof x === "number"); return { total: v.reduce((a, x) => a + x, 0), steps: v.length }; };
  const all = of(() => true), withWindow = of((s) => s.job !== null && !isEndKind(s.kind)), ends = of((s) => isEndKind(s.kind));
  const takes = sum("agentTakes"), focus = sum("focusChanges");
  const counted = of((s) => s.info !== true), popups = of((s) => s.kind === "popup"), downloads = of(isDownloadStep);
  const detailSum = (rows: Record<string, unknown>[], k: string) => rows.reduce((a, r) => a + (typeof (r.detail as Record<string, unknown> | null)?.[k] === "number" ? (r.detail as Record<string, number>)[k] : 0), 0);
  return {
    stepsRun: ran.length, stepsPlanned: PLAN.length, agentTakes: takes.total, anyTake: any(counted, "took"), anyTestChromeInFront: any(counted, "testChromeInFront"),
    focusChanges: focus.total, focusSteps: focus.steps, anyWindowFocused: any(withWindow, "windowFocused"), anyDialog: any(ends, "dialogSeen"), anyWindowAtEnd: any(ends, "windowOpenedAtEnd"),
    stepsUnsampled: ran.filter((s) => steps[s.id].sampled !== true && s.kind !== "stop").length,
    popupsReached: detailSum(popups, "reached"), backgroundTabs: detailSum(popups, "backgroundTabs"),
    downloadUiSeen: downloads.some((r) => UI_WORDS.includes(r.downloadUi as string)) ? true : downloads.some((r) => r.downloadUi === null) ? null : false,
    downloadWindowSeen: downloads.some((r) => r.downloadUi === "window") ? true : downloads.some((r) => r.downloadUi === null) ? null : false,
    filesLanded: downloads.filter((r) => (r.detail as Record<string, unknown> | null)?.landed === true).length,
    allMinimized: counted.filter((r) => r.windowState !== null).every((r) => r.windowState === "minimized"),
  };
}

export const WORDS: readonly string[] = [...LIVE_WORDS, "google", "cft", "test", "other", "none", "panel", "sheet", "bubble", "window", ...STATES, "regular", "accessory", "prohibited", "gone", "unknown", "load", "page", "ok", "no-incognito", "another-window", "no-list",
  "bad-args", "timeout", "link", "error", "closed", "not-closed", "in-progress", "interrupted", "complete", "canceled", "safe", "accepted", "file", "network", "server", "user", "crash",
  ...new Set(Object.values(OPEN_WORDS)), ...ANSWER_CLASSES];
/** The one key of the result that holds a text: an open step's answer of no fixed word (openFacts). */
const isAnswerText = (at: string) => /^steps\.[A-Za-z0-9]{1,32}\.detail\.createdText$/.test(at);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The result's check: the keys of resultOf in order; every value a finite number, a flag, null, or one of WORDS, except
 * the harness's name, the versions (digits and dots), the commit (40 hex digits) and an open step's `createdText` (an
 * answerText, non-empty); every key a short word; no name of the box (`names`: the home and temp folders, the login
 * name) as a whole version, commit or answer text or a whole token of one. Null when it passes, else the place of the
 * first value that fails.
 */
export function checkResult(json: unknown, names: readonly string[] = []): string | null {
  if (!obj(json)) return "<root>";
  const keys = Object.keys(json);
  if (keys.length !== RESULT_KEYS.length || keys.some((k, i) => k !== RESULT_KEYS[i])) return "<keys>";
  if (json.harness !== HARNESS) return "harness";
  if (json.commit !== null && !(typeof json.commit === "string" && /^[0-9a-f]{40}$/.test(json.commit))) return "commit";
  const versions = json.versions;
  if (!obj(versions) || Object.keys(versions).join() !== VERSION_KEYS.join()) return "versions";
  for (const [k, v] of Object.entries(versions)) if (v !== null && versionOf(v as string) !== v) return `versions.${k}`;
  const texts: string[] = [];
  const walk = (v: unknown, at: string): string | null => {
    if (v === null || typeof v === "boolean") return null;
    if (typeof v === "number") return Number.isFinite(v) ? null : at;
    if (typeof v === "string" && isAnswerText(at)) {
      texts.push(v);
      return v !== "" && answerText(v) === v ? null : at;
    }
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
  const free = [...Object.values(versions), json.commit, ...texts].filter((v): v is string => typeof v === "string");
  for (const v of free) {
    const tokens = [v, ...v.split(/[^A-Za-z0-9_-]+/)];
    if (names.some((n) => n.length >= 3 && tokens.includes(n))) return "a name of the box";
  }
  return null;
}
