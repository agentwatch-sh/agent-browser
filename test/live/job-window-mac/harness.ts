// The Mac job window check (test/live/README.md, "The Mac job window check"; the design note
// docs/superpowers/specs/2026-12-08-job-private-window-design.md, decided point D1 and build step 3). One unattended
// run on the Mac Studio, with no person: whether the receiver's job window (a private window, `state: "minimized"`,
// `focused: false`) ever comes in front or takes the focus, and what the Dock shows, in the steps of parts.ts's PLAN.
//
//   node test/live/job-window-mac/harness.ts run --out <folder>
//   node test/live/job-window-mac/harness.ts run --out <folder> --chrome <.../Google Chrome for Testing.app>
//   node test/live/job-window-mac/harness.ts cft --json <file> --milestone <n> --arch arm64|x86_64
//
// The main path's test Chrome is the Mac's own Google Chrome (the app that the service runs), a separate instance of
// its binary with the quiet start's flags and no window, on a new temp profile (never the agent Chrome's, never
// Chrome's default one); the pinned receiver (src/service/package/chrome-extension/agent.crx, unpacked) comes by CDP's
// Extensions.loadUnpacked with incognito access, as the quiet-start check loaded its test extension on the Mac Studio.
// When Google Chrome does not load it or gives it no incognito access, the run exits 3, and the fallback (`--chrome`)
// runs the same steps with Chrome for Testing of the same major version. Its native host is the service's own host shim
// (`agent-browser host` of this checkout), and the far side of the link is the service's own NativeLink on a socket in
// the temp folder: the harness is the service's side, with C4's job_cookies and job_end on channel main and C10's ops
// on channel bridge. The job tab is driven as the service's model drives it, by chrome.debugger through the bridge; the
// eager attach and its hold stay off.
//
// For each step it records the front app's changes and takes (a sampler, osascript JXA: the front app every 5 ms, the
// on-screen windows every 100 ms by owner pid and layer), whether a window of the test Chrome was in front, the job
// page's focus events and the job window's state and focus (windows.get), the test Chrome's windows on and off the
// screen and its Dock icon (a Dock read per step), and for each job_end whether a window opened and whether a window of
// the test Chrome showed (the "cancel the download?" dialog). Version 3 (C13, the job's download from the network): the
// job tab and each background tab of the job have the job's hold of their Document responses, and a download response
// goes to the service's own read (src/service/jobs/page.ts takeHeld, the rule of src/service/jobs/hold.ts) into the
// check's folder; each download step records whether its file landed there, Chrome's own item of it, and which download
// UI of the test Chrome came on the screen (`downloadUi`, from the window reads only). Version 4 (C11, the job page's new
// windows on the Mac: a link with download): the page script cancels the click on such a link; the harness loads a link
// of the page's origin in a background tab of the job window, as the relay does, and takes the file of a blob: or data:
// link from the script's queue (the service's takePageFile); each link step passes only with no Chrome download, no
// item, no download UI and the window minimized. Version 5: each job window's create records the receiver's answer as a
// fixed word (`created`), and for an answer of no fixed word (`other`) its class and at most 80 characters of its text
// with no URL and no path (`createdClass`, `createdText`). The result (stdout, and under --out as
// job-window-<ms>.json, mode 0600) holds numbers, flags and fixed words only, with the versions, the commit and those
// answer texts. Exit: 0
// when it ran and printed (ok inside); 1 on an error or a left process; 2 for an argument or a refusal (not the Mac, a
// guard, a fixed word on stderr); 3 when the main path is refused (the word google-chrome-refused); 4 when a guard that
// it reads again before each step fails (its word on stderr and in the result).
//
// It sends no input to any app (CDP's and chrome.debugger's only to its own pages), uses no System Events, no
// AppleScript UI scripting and no Accessibility, changes no setting and no TCC entry, reads no window name, and never
// touches the operator's agent Chrome or its profile, nor a process that it did not start. It writes inside its own
// temp folder (mode 0700) and the --out file; the test Chrome itself writes its app's macOS defaults in the home
// folder's Library (README).

import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parsePs, type ProcessRow } from "../../../src/agent.ts";
import { NativeLink } from "../../../src/service/link/link.ts";
import type { Carrier } from "../../../src/service/link/carrier.ts";
import { BIN, writeHostFiles } from "../../../src/service/link/manifest.ts";
import { unpackAgentPackage } from "../../../src/service/package/crx.ts";
import { RECEIVER_ID } from "../../../src/service/package/pins.ts";
import { ReceiverError } from "../../../src/service/receiver.ts";
import { jobPageKey, jobPageMessage, jobPagePoll, jobPageRead, jobPageScript } from "../../../src/relay/job-page-script.ts";
import { versionAtLeast } from "../../../src/service/jobs/tabs.ts";
import { RESPONSES, takeHeld, takePageFile, type Taken } from "../../../src/service/jobs/page.ts";
import { isDownloadResponse, type Header } from "../../../src/service/jobs/hold.ts";
import { windowSwitched } from "../../../src/service/unit/unit.ts";
import { atEnd, done } from "../../temp-dirs.ts";
import {
  BLOB_NAME, BRIDGE_WAIT_MS, CALL_MS, CFT_BINARY, CFT_BUNDLE_ID, CHROME_START_MS, COOKIE, DOCK_CALL_MS, DOCK_JXA, DOWNLOAD_MS, END_WATCH_MS, FILE_BYTES, FILE_NAME, GOOGLE_CHROME_APP,
  JOB_END_RETRY_MS, JOB_END_TOTAL_MS, JOB_WAIT_MS, LAUNCHCTL, LIMIT_MS, LINK_MS, LOAD_MS, NETSTAT, OPEN_RETRY_MS, OPEN_TOTAL_MS, OSASCRIPT, PLAN, PLUTIL, POPUP_MS, READ_JS, RECORDER_JS,
  RESERVE_MS, ECHO_WAIT_MS, SAMPLER_MAX_MS, SAMPLER_READY_MS, SETTLE_MS, SITE_DOMAIN, SITE_LOAD_MS, SITE_SETTLE_MS, SLOW_BYTES, SLOW_CHUNK, SLOW_EVERY_MS, SLOW_NAME, SW_VERS, LOCAL_HOST, WORLD, XATTR,
  GUARD_JXA, IOREG, IOREG_ARGS, MAC_CHROME, PRESENCE_IDLE_MS, BridgeClient, agentChromeIn, answerFor, blobScript, cftDownload, chromeFlags, chromeVersion, cookieIn, downloadScript, downloadWord, endWord, fileBody, guardsPass, isLinkStep, jobWindowArgs, jxaArgs, linkPassed, majorOf,
  hidIdleMs, liveGuard, modeOf, openFacts, openWord, pageFacts, parseGuardLine, profileSafe, refusalOf, testFileOutside, usesOnly,
  pageReadOf, readEndOf, fileLeftOf, parseArgs, parseDockLine, parseSampleLine, prefsJson, progressWord, resultOf, samplerArgs, scopesBody, screenSharingIn, splitFrames, stateWord, stepOut,
  stepFront, summaryOf, unsampledOf, urlOf, versionOf, whoOf, checkResult, JOB_SCOPE, MAC_RECEIVER, dangerWord, errorWord, noWindowAt, tieItem, whereOf,
  type Args, type BridgeRes, type Dock, type Failed, type Item, type PageRead, type Result, type Sample, type Step, type StepRec, type Versions,
} from "./parts.ts";

const MAC = process.platform === "darwin";
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const t00 = Date.now();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const running = (c: ChildProcess | null): c is ChildProcess => c !== null && c.exitCode === null && c.signalCode === null;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function refuse(text: string, code = 2): never { process.stderr.write(`job-window-mac: ${text}\n`); process.exit(code); }
const say = (text: string) => process.stderr.write(`job-window-mac: ${text}\n`);

const parsed = parseArgs(process.argv.slice(2));
if ("error" in parsed) refuse(parsed.error);
const args = parsed as Args;

if (args.cmd === "cft") {
  let json: unknown;
  try {
    if (statSync(args.json).size > 8 << 20) refuse("the list is larger than 8 MiB");
    json = JSON.parse(readFileSync(args.json, "utf8"));
  } catch { refuse("the list is not a readable JSON file"); }
  const d = cftDownload(json, args.milestone, args.arch);
  if ("error" in d) refuse(d.error);
  process.stdout.write(`${d.version} ${d.url}\n`);
  process.exit(0);
}
const run = args as Extract<Args, { cmd: "run" }>;
const mode = modeOf(run);
if (!MAC) refuse("this check runs on the Mac only (Linux: its pure parts run in test/job-window-mac-harness.test.ts)");

class CallError extends Error {}
/** A CDP client on Chrome's pipe (--remote-debugging-pipe: fd 3 to Chrome, fd 4 from it; each message JSON and a NUL). */
class Pipe {
  private next = 1;
  private readonly waits = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private rest: Buffer = Buffer.alloc(0);
  closed = false;
  private readonly w: Writable;
  constructor(w: Writable, r: Readable) {
    this.w = w;
    w.on("error", () => this.close());
    r.on("error", () => this.close());
    r.on("close", () => this.close());
    r.on("data", (d: Buffer) => {
      let s: { frames: string[]; rest: Buffer };
      try { s = splitFrames(this.rest, d); } catch { this.close(); return; }
      this.rest = s.rest;
      for (const f of s.frames) {
        let m: any;
        try { m = JSON.parse(f); } catch { continue; }
        const wait = typeof m?.id === "number" ? this.waits.get(m.id) : undefined;
        if (!wait) continue;
        this.waits.delete(m.id);
        clearTimeout(wait.timer);
        if (m.error) wait.reject(new CallError(String(m.error?.message ?? "error")));
        else wait.resolve(m.result ?? {});
      }
    });
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waits.values()) { clearTimeout(w.timer); w.reject(new CallError("the pipe closed")); }
    this.waits.clear();
  }
  send(method: string, params: object = {}, sessionId?: string, ms = CALL_MS): Promise<any> {
    if (this.closed) return Promise.reject(new CallError("the pipe closed"));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waits.delete(id); reject(new CallError("timeout")); }, ms);
      this.waits.set(id, { resolve, reject, timer });
      try { this.w.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); }
      catch { this.waits.delete(id); clearTimeout(timer); reject(new CallError("the pipe closed")); }
    });
  }
}

let dir: string | null = null;
let chrome: ChildProcess | null = null, sampler: ChildProcess | null = null;
let pipe: Pipe | null = null, link: NativeLink | null = null, server: Server | null = null;
let printed = false, outPath: string | null = null, stopWhy: "signal" | "limit" | "guard" | null = null;
const samples: Sample[] = [];
let samplerReady: Extract<Sample, { kind: "R" }> | null = null, samplerEnd: Extract<Sample, { kind: "E" }> | null = null;
let samplerExitAt: number | null = null, samplerStopAt: number | null = null;
const versions: Versions = { macos: null, chrome: null, googleChrome: null, node: versionOf(process.versions.node), receiver: null };
const failed: Failed = { guards: false, sampler: false, steps: false, downloads: false, cleanup: false, crash: false, stopped: false, timeLimit: false };
const guards: Record<string, unknown> = { mode, aqua: null, screenSharing: null, agentChromeRuns: null, personPresent: null, idleMsAtStart: null, chromeForTesting: null, quarantined: null,
  sameMajor: null, testProfileSafe: null, onConsole: null, locked: null, noAppNap: null, testProfileUsed: null, idMatch: null, incognito: null, receiverJob: null, linked: null,
  scopesRefused: null, liveChecks: 0, idleMsMin: null, stoppedBy: null, stoppedBeforeStep: null, agentChromeAfter: null, windowSwitches: null, receiverMac: null };
const shims = new Map<number, string>();

function signalGroup(c: ChildProcess, sig: NodeJS.Signals): void {
  if (c.pid) { try { process.kill(-c.pid, sig); } catch {} }
  try { c.kill(sig); } catch {}
}
const groupAlive = (c: ChildProcess | null): boolean => { if (!c?.pid) return false; try { process.kill(-c.pid, 0); return true; } catch { return running(c); } };

// -ww: without it a Mac ps can cut the command column, and the profile path then matches nothing.
const PS = "/bin/ps", PS_ARGS = ["-A", "-ww", "-o", "pid=,ppid=,command="];
const psSync = (): ProcessRow[] => { try { return parsePs(execFileSync(PS, PS_ARGS, { encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] })); } catch { return []; } };
const ps = (): Promise<ProcessRow[]> => new Promise((r) => execFile(PS, PS_ARGS, { encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20 }, (e, out) => r(e ? [] : parsePs(out))));
const psOrNull = (): Promise<ProcessRow[] | null> => new Promise((r) => execFile(PS, PS_ARGS, { encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20 }, (e, out) => r(e ? null : parsePs(out))));
const readAsync = (bin: string, argv: readonly string[]): Promise<string | null> =>
  new Promise((r) => execFile(bin, [...argv], { encoding: "utf8", timeout: 5000, killSignal: "SIGKILL", maxBuffer: 1 << 20 }, (e, out) => r(e ? null : out)));
const holding = (rows: readonly ProcessRow[], path: string) => rows.filter((r) => r.pid !== process.pid && (r.command.includes(`${path}/`) || r.command.includes(`${path} `) || r.command.endsWith(path)));
const shimRows = (rows: readonly ProcessRow[]) => rows.filter((r) => r.command.includes(` ${BIN} host`));
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function cleanupSync(): void {
  for (const c of [chrome, sampler]) if (c && (running(c) || groupAlive(c))) signalGroup(c, "SIGKILL");
  for (let i = 0, empty = 0; i < 40 && dir && empty < 3; i++) {
    const left = holding(psSync(), dir);
    empty = left.length === 0 ? empty + 1 : 0;
    for (const r of left) { try { process.kill(-r.pid, "SIGKILL"); } catch {} try { process.kill(r.pid, "SIGKILL"); } catch {} }
    pause(100);
  }
  const rows = psSync();
  for (const [pid, command] of shims) if (rows.some((r) => r.pid === pid && r.command === command)) { try { process.kill(pid, "SIGKILL"); } catch {} }
  try { server?.close(); server?.closeAllConnections(); } catch {}
  if (dir) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} done(dir); }
}

const blank = (): Result => ({ ok: false, failed, mac: MAC, versions, commit: null, dirty: null, ms: Date.now() - t00, guards, sampler: null, summary: null, steps: null, cleanup: null });
function writeOut(r: Result): void {
  if (outPath !== null) { try { writeFileSync(outPath, `${JSON.stringify(resultOf(r))}\n`, { mode: 0o600 }); } catch {} }
}
function bail(text: string): void {
  if (printed) return;
  printed = true;
  cleanupSync();
  say(text);
  writeOut(blank());
  process.exit(1);
}
function refuseLate(word: string): never {
  printed = true;
  failed.guards = true;
  cleanupSync();
  writeOut(blank());
  refuse(word, 2);
}
process.on("uncaughtException", (e) => crash(e));
process.on("unhandledRejection", (e) => crash(e));
function crash(e: unknown): void {
  failed.crash = true;
  bail(`an uncaught ${e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error"} stopped the check`);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => {
  stopWhy ??= "signal";
  setTimeout(() => { failed.stopped = true; bail("the run did not end within 20 s of the signal"); }, 20_000).unref();
});
setTimeout(() => { stopWhy ??= "limit"; }, LIMIT_MS - RESERVE_MS).unref();
setTimeout(() => { failed.timeLimit = true; bail("the time limit of the whole run"); }, LIMIT_MS).unref();

const stopped = () => stopWhy !== null;
async function wait(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (stopped()) return false;
    await sleep(Math.min(100, end - Date.now()));
  }
  return !stopped();
}
async function until(f: () => boolean, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; !f() && Date.now() < end && !stopped();) await sleep(50);
  return f();
}

const names: string[] = [homedir(), tmpdir()];
try { names.push(userInfo().username); } catch {}

function readGit(): { commit: string | null; dirty: boolean | null } {
  const git = (a: string[]) => { try { return execFileSync("git", ["--no-optional-locks", "-C", ROOT, ...a], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
  const head = git(["rev-parse", "HEAD"]), status = git(["status", "--porcelain", "--untracked-files=no"]);
  return { commit: head && /^[0-9a-f]{40}$/.test(head) ? head : null, dirty: status === null ? null : status.length > 0 };
}
const readTool = (bin: string, argv: string[]): string | null => { try { return execFileSync(bin, argv, { encoding: "utf8", timeout: 5000, maxBuffer: 1 << 20, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
const plistValue = (app: string, key: string) => readTool(PLUTIL, ["-extract", key, "raw", "-o", "-", join(app, "Contents", "Info.plist")]);

// ------------------------------------------------------------------ the sampler and the Dock read

async function startSampler(env: NodeJS.ProcessEnv): Promise<void> {
  sampler = spawn(OSASCRIPT, samplerArgs(process.pid, SAMPLER_MAX_MS), { cwd: dir!, detached: true, stdio: ["ignore", "pipe", "ignore"], env });
  sampler.on("error", () => {});
  sampler.once("exit", () => { samplerExitAt = Date.now(); });
  const rl = createInterface({ input: sampler.stdout! });
  rl.on("line", (line) => {
    const s = parseSampleLine(line);
    if (s === null) return;
    if (s.kind === "R") samplerReady ??= s;
    else if (s.kind === "E") samplerEnd ??= s;
    else samples.push(s);
  });
  for (const end = Date.now() + SAMPLER_READY_MS; samplerReady === null && running(sampler) && Date.now() < end;) await sleep(50);
}

function dockRead(pid: number | null, env: NodeJS.ProcessEnv): Promise<Dock | null> {
  if (pid === null) return Promise.resolve(null);
  return new Promise((resolve) => execFile(OSASCRIPT, jxaArgs(DOCK_JXA, [String(pid)]), { cwd: dir!, env, encoding: "utf8", timeout: DOCK_CALL_MS, killSignal: "SIGKILL", maxBuffer: 1 << 16 },
    (e, out) => resolve(e ? null : parseDockLine(out))));
}

// ------------------------------------------------------------------ the run

async function main(): Promise<void> {
  const env: NodeJS.ProcessEnv = { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir() };

  // The guards before anything is made: all read only.
  guards.aqua = readTool(LAUNCHCTL, ["managername"]) === "Aqua";
  if (guards.aqua !== true) refuse("not-aqua: the run needs the operator's GUI session (launchctl managername is not Aqua)");
  const netstat = readTool(NETSTAT, ["-an", "-p", "tcp"]);
  if (netstat === null) refuse("netstat-unreadable: the check for a Screen Sharing connection could not read netstat");
  guards.screenSharing = screenSharingIn(netstat);
  if (guards.screenSharing === true) refuse("screen-sharing: a connection on port 5900 is established; the operator may be on the screen");
  let rows: ProcessRow[];
  try { rows = parsePs(execFileSync(PS, PS_ARGS, { encoding: "utf8", timeout: 5000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] })); }
  catch { refuse("ps-unreadable: the check for a running agent Chrome could not read ps"); }
  // A running agent-browser service takes every other main process of Google Chrome's binary for the operator's Chrome
  // (src/service/unit/mac-chrome.ts), so the test instance runs only while the agent Chrome is off.
  guards.agentChromeRuns = agentChromeIn(rows, process.pid);
  if (guards.agentChromeRuns === true) refuse("agent-chrome-running: the operator's agent Chrome runs; the check runs only while it is off");
  const idle = hidIdleMs(readTool(IOREG, [...IOREG_ARGS]));
  if (idle === null) refuse("idle-unreadable: the check for a person at the Mac could not read the HID idle time");
  guards.idleMsAtStart = idle;
  guards.personPresent = idle < PRESENCE_IDLE_MS;
  if (guards.personPresent === true) refuse(`person-present: an input event came less than ${PRESENCE_IDLE_MS / 1000} s ago; the check runs only with no person at the Mac`);
  versions.googleChrome = versionOf(plistValue(GOOGLE_CHROME_APP, "CFBundleShortVersionString"));
  if (versions.googleChrome === null || !existsSync(MAC_CHROME)) refuse("google-chrome-missing: no Google Chrome in the Applications folder");
  let bin = MAC_CHROME;
  if (run.chrome !== null) {
    const app = run.chrome;
    bin = join(app, CFT_BINARY);
    guards.chromeForTesting = plistValue(app, "CFBundleIdentifier") === CFT_BUNDLE_ID && existsSync(bin);
    if (guards.chromeForTesting !== true) refuse("not-chrome-for-testing: --chrome is no Chrome for Testing app with its binary");
    // xattr -p exits 0 only when the attribute is there: Gatekeeper would then ask the person at the first start.
    guards.quarantined = readTool(XATTR, ["-p", "com.apple.quarantine", app]) !== null;
    if (guards.quarantined === true) refuse("cft-quarantined: the Chrome for Testing app has the quarantine attribute; macOS would ask at its start");
    const cftVersion = plistValue(app, "CFBundleShortVersionString");
    guards.sameMajor = majorOf(cftVersion) !== null && majorOf(cftVersion) === majorOf(versions.googleChrome);
    if (guards.sameMajor !== true) refuse("chrome-major-differs: Chrome for Testing is not of the Google Chrome's major version");
  }
  versions.macos = versionOf(readTool(SW_VERS, ["-productVersion"]));

  dir = mkdtempSync(join(tmpdir(), "jwm-"));
  atEnd(dir, cleanupSync);
  names.push(dir);
  try { names.push(realpathSync(dir)); } catch {}
  mkdirSync(run.out, { recursive: true, mode: 0o700 });
  const outFile = join(run.out, `job-window-${t00}.json`);
  outPath = outFile;
  writeFileSync(outFile, `${JSON.stringify({ harness: "job-window-mac", started: true })}\n`, { mode: 0o600 });
  say("the result goes to the --out folder");
  const git = readGit();

  await startSampler(env);
  if (samplerReady === null) refuseLate("sampler-not-ready: the front sampler gave no ready line");
  guards.onConsole = samplerReady.console;
  guards.locked = samplerReady.locked;
  guards.noAppNap = samplerReady.nap;
  if (samplerReady.locked === true) refuseLate("screen-locked: the screen is locked");
  if (samplerReady.console === false) refuseLate("not-on-console: the session is not on the console");

  const profile = join(dir, "profile"), ext = join(dir, "ext"), downloads = join(dir, "downloads"), captured = join(dir, "captured"), state = join(dir, "state"), socket = join(dir, "link.sock");
  for (const d of [join(profile, "Default"), downloads, captured, state]) mkdirSync(d, { recursive: true, mode: 0o700 });
  let real: string[] = [];
  try { real = [realpathSync(profile)]; } catch {}
  guards.testProfileSafe = real.length === 1 && profileSafe([profile, ...real]);
  if (guards.testProfileSafe !== true) refuseLate("test-profile-unsafe: the test profile is not a temp folder outside the agent Chrome's and Chrome's own profiles");
  writeFileSync(join(profile, "Default", "Preferences"), prefsJson(downloads), { mode: 0o600 });
  // --receiver: the receiver's agent/ folder of a chrome-extension checkout (the build under test); else the pinned package.
  if (run.receiver !== null) {
    if (!existsSync(join(run.receiver, "manifest.json"))) refuseLate("receiver-missing: --receiver names no folder with a manifest.json");
    cpSync(run.receiver, ext, { recursive: true });
  } else unpackAgentPackage(ext);
  writeHostFiles({ state, profile, socket });

  // No peer check: the socket is in the 0700 temp folder.
  let blocked = 0;
  const bridge = new BridgeClient((parts) => link?.sendBridge(parts) ?? false, randomBytes(4).toString("hex"));
  const carrier = { message: (m: Record<string, unknown>) => bridge.message(m), linkUp: () => {}, linkDown: () => bridge.down() } as unknown as Carrier;
  link = new NativeLink({ path: socket, peer: async () => ({ ok: true, pid: 0 }), log: () => {}, carrier });
  link.attach({ up: () => {}, down: () => {}, blocked: () => { blocked++; } });
  await link.start();
  const l = link;

  let port = 0;
  const served = { page: 0, popup: 0, file: 0, slow: 0, where: 0, other: 0 };
  let lastPage: { at: number; cookie: boolean } | null = null, slowAbortedAt: number | null = null;
  server = createServer((req, res) => {
    const remote = req.socket.remoteAddress ?? "";
    if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1") { res.writeHead(403).end(); return; }
    const a = answerFor(req.method ?? "", req.url ?? "/", req.headers.host, port);
    if (a.served === null) served.other++; else served[a.served]++;
    if (a.served === "page") lastPage = { at: Date.now(), cookie: cookieIn(req.headers.cookie) };
    res.writeHead(a.status, a.headers);
    if (a.served !== "slow") { res.end(a.body); return; }
    let sent = 0;
    const chunk = () => { const n = Math.min(SLOW_CHUNK, SLOW_BYTES - sent); res.write(fileBody(n)); sent += n; if (sent >= SLOW_BYTES) { clearInterval(timer); res.end(); } };
    const timer = setInterval(chunk, SLOW_EVERY_MS);
    res.on("close", () => { clearInterval(timer); if (sent < SLOW_BYTES) slowAbortedAt ??= Date.now(); });
    chunk();
  });
  await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(0, "127.0.0.1", () => { port = (server!.address() as { port: number }).port; resolve(); }); });

  const job = { window: null as number | null, tab: null as number | null, loads: 0 };
  type Dl = { guid: string | null; state: string | null; received: number; beganAt: number | null };
  let dl: Dl | null = null;
  const popups: { id: number; windowId: number | null }[] = [];
  const items = new Map<number, Item & { filename: string | null }>();
  // C11, the job page's new windows on the Mac, as the relay does them: the page script on each job page, its queue read
  // every 100 ms and right after each click (Runtime.evaluate, no Runtime.enable), and a background tab of the job window
  // (C10's tabs.create with openerTabId) for each new window of a page.
  let pageKey: string | null = null;
  const pollTabs = new Set<number>(), pollBusy = new Set<number>();
  /** Each tab's last entry received, as the relay names it in its next read: [the queue's token, its number]. */
  const pageAcks = new Map<number, [string, number]>();
  let pollTimer: NodeJS.Timeout | null = null;
  const placeholders = new Map<string, { tab: number | null; creating: Promise<number | null> | null; closed: boolean }>();
  const ours = new Set<number>(), ourPages = new Map<number, number>();
  const pageMessages: string[] = [];
  // Where each download landed: the folders outside the test folder that got one, and the downloads of no known place.
  const landing = { outside: 0, unknown: 0, dirs: new Set<string>() };
  const checkLanding = (file: string | null | undefined): boolean | null => {
    if (typeof file !== "string" || file === "") { landing.unknown++; return null; }
    let at = dirname(file);
    try { at = realpathSync(at); } catch {}
    let mine = downloads;
    try { mine = realpathSync(downloads); } catch {}
    if (at === mine) return true;
    landing.outside++;
    landing.dirs.add(dirname(file));
    return false;
  };
  /** C13: each response of the job's hold that is a download, and the end of the service's read of it. */
  const held: { url: string; at: number; tab: number; result: Taken | null; stop: (() => void) | null }[] = [];
  const heldOf = (url: string, since: number) => held.find((h) => h.url === url && h.at >= since) ?? null;
  /** C11 and C13 on a Mac: each file that the page script read (a link with download of a blob: or data: URL), as the service takes it. */
  const pageFiles: { at: number; result: Taken | null }[] = [];
  const onHold = (tabId: number, p: Record<string, any>) => {
    const send = (method: string, params: Record<string, unknown>) => bridge.call("debugger.sendCommand", [{ tabId }, method, params], 30_000)
      .then((r) => { if (!r.ok) throw new Error("the call failed"); return r.data as any; });
    if (!isDownloadResponse(p as never)) { void send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}); return; }
    const rec = { url: String(p.request?.url ?? ""), at: Date.now(), tab: tabId, result: null as Taken | null, stop: null as (() => void) | null };
    held.push(rec);
    void takeHeld(send, { requestId: String(p.requestId), headers: p.responseHeaders as Header[] | undefined, url: rec.url, dir: downloads, max: SLOW_BYTES,
      onStop: (f) => { rec.stop = f; } }).then((r) => { rec.result = r; });
  };
  bridge.listeners.add((ev) => {
    if (ev.ev === "debugger.onEvent") {
      const src = ev.source as { tabId?: number; sessionId?: string } | undefined, p = ev.params as Record<string, any> | undefined;
      if (ev.method === "Fetch.requestPaused" && src?.sessionId === undefined && typeof src?.tabId === "number" && (src.tabId === job.tab || ours.has(src.tabId))) {
        onHold(src.tabId, p ?? {});
        return;
      }
      if (src?.sessionId !== undefined || typeof src?.tabId !== "number" || (src.tabId !== job.tab && !ours.has(src.tabId))) return;
      if (ev.method === "Page.downloadWillBegin" && dl && dl.guid === null && typeof p?.guid === "string") { dl.guid = p.guid; dl.beganAt = Date.now(); }
      else if (ev.method === "Page.downloadProgress" && dl && p?.guid === dl.guid) { dl.state = typeof p?.state === "string" ? p.state : dl.state; if (typeof p?.receivedBytes === "number") dl.received = p.receivedBytes; }
      else if (ev.method === "Page.loadEventFired" && src.tabId === job.tab) job.loads++;
    } else if (ev.ev === "tabs.onCreated") {
      const t = ev.tab as { id?: number; windowId?: number; incognito?: boolean } | undefined;
      if (t && Number.isSafeInteger(t.id) && t.incognito === true && t.id !== job.tab) popups.push({ id: t.id!, windowId: Number.isSafeInteger(t.windowId) ? t.windowId! : null });
    } else if (ev.ev === "downloads.onCreated") {
      const it = ev.item as Record<string, any> | undefined;
      const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
      const start = typeof it?.startTime === "string" ? Date.parse(it.startTime) : NaN;
      if (it && Number.isSafeInteger(it.id)) items.set(it.id, { id: it.id, url: str(it.url), finalUrl: str(it.finalUrl), startMs: Number.isFinite(start) ? start : null, incognito: typeof it.incognito === "boolean" ? it.incognito : null,
        state: str(it.state), danger: str(it.danger), paused: typeof it.paused === "boolean" ? it.paused : null, error: str(it.error), bytes: Number.isSafeInteger(it.bytesReceived) ? it.bytesReceived : null, filename: str(it.filename) });
    } else if (ev.ev === "downloads.onChanged") {
      const d = ev.delta as Record<string, { current?: unknown } | number | undefined> | undefined;
      const it = d && Number.isSafeInteger(d.id) ? items.get(d.id as number) : undefined;
      if (!it) return;
      const cur = (k: string) => (d![k] as { current?: unknown } | undefined)?.current;
      if (typeof cur("state") === "string") it.state = cur("state") as string;
      if (typeof cur("danger") === "string") it.danger = cur("danger") as string;
      if (typeof cur("paused") === "boolean") it.paused = cur("paused") as boolean;
      if (typeof cur("error") === "string") it.error = cur("error") as string;
      if (typeof cur("finalUrl") === "string") it.finalUrl = cur("finalUrl") as string;
      if (typeof cur("filename") === "string" && cur("filename") !== "") it.filename = cur("filename") as string;
    }
  });
  const onTab = (tabId: number, method: string, params: object = {}): Promise<BridgeRes> => bridge.call("debugger.sendCommand", [{ tabId }, method, params]);
  /** The page script, as the relay sends it (no Runtime.enable, no binding), then its queue's poll. */
  const installScript = async (tabId: number): Promise<boolean> => {
    if (pageKey === null) return false;
    if (!(await onTab(tabId, "Page.addScriptToEvaluateOnNewDocument", { source: jobPageScript(pageKey), runImmediately: true })).ok) return false;
    pollTabs.add(tabId);
    pollTimer ??= setInterval(() => { for (const t of [...pollTabs]) void pollPage(t); }, 100);
    return true;
  };
  async function pollPage(tabId: number): Promise<void> {
    if (pageKey === null || pollBusy.has(tabId)) return;
    pollBusy.add(tabId);
    try {
      const r = await bridge.call("debugger.sendCommand", [{ tabId }, "Runtime.evaluate", { expression: jobPagePoll(pageKey, pageAcks.get(tabId) ?? null), returnByValue: true }], 2_000);
      const read = r.ok ? jobPageRead((r.data as any)?.result?.value) : null;
      for (let i = 0; read !== null && i < read.e.length; i++) {
        const last = pageAcks.get(tabId), entry = read.e[i];
        if (last !== undefined && last[0] === read.q && read.n + i <= last[1]) continue;
        pageAcks.set(tabId, [read.q, read.n + i]);
        if (entry !== null) await onPage(tabId, entry);
      }
    } finally { pollBusy.delete(tabId); }
  }
  const stopPolls = () => { pollTabs.clear(); if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
  const backgroundTab = async (opener: number, url: string): Promise<number | null> => {
    const r = await bridge.call("tabs.create", [{ url: "about:blank", active: false, windowId: job.window, openerTabId: opener }, JOB_SCOPE]);
    const id = r.ok ? (r.data as any)?.id : undefined;
    if (!Number.isSafeInteger(id)) return null;
    ours.add(id);
    ourPages.set(id, Date.now());
    if (!(await bridge.call("debugger.attach", [id])).ok || !(await onTab(id, "Page.enable")).ok || !(await installScript(id))) return id;
    // C13: the job's hold of the background tab, before its navigation.
    await onTab(id, "Fetch.enable", { patterns: RESPONSES });
    await onTab(id, "Page.navigate", { url });
    return id;
  };
  async function onPage(tabId: number, entry: string): Promise<void> {
    const msg = jobPageMessage(entry);
    if (msg === null) return;
    pageMessages.push(msg.t);
    if (msg.t === "file") {
      const rec = { at: Date.now(), result: null as Taken | null };
      pageFiles.push(rec);
      rec.result = await takePageFile(downloads, msg, SLOW_BYTES);
      return;
    }
    const key = `${tabId}:${msg.doc}:${msg.id}`;
    let ph = placeholders.get(key);
    if (msg.t === "unsupported" || msg.t === "refused") return;
    if (msg.t === "close") {
      if (!ph || ph.closed) return;
      ph.closed = true;
      const t = ph.tab ?? await ph.creating;
      if (t !== null) await bridge.call("tabs.remove", [t]);
      return;
    }
    if (msg.t === "open" || msg.t === "download" || !ph) { ph = { tab: null, creating: null, closed: false }; placeholders.set(key, ph); }
    const url = msg.t === "nav" ? msg.url : msg.url;
    if (url === undefined || ph.closed) return;
    if (ph.tab !== null) { await onTab(ph.tab, "Page.navigate", { url }); return; }
    if (ph.creating) { const t = await ph.creating; if (t !== null) await onTab(t, "Page.navigate", { url }); return; }
    ph.creating = backgroundTab(tabId, url).then((t) => { ph!.tab = t; return t; });
  }
  const cdp = (method: string, params: object = {}, ms = BRIDGE_WAIT_MS): Promise<BridgeRes> =>
    job.tab === null ? Promise.resolve({ ok: false, error: "no job tab" }) : bridge.call("debugger.sendCommand", [{ tabId: job.tab }, method, params], ms);
  const evaluate = async (expression: string): Promise<unknown> => {
    const r = await cdp("Runtime.evaluate", { expression, userGesture: true, returnByValue: true });
    return r.ok ? (r.data as any)?.result?.value : undefined;
  };
  const readPage = async (): Promise<PageRead | null> => {
    const tree = await cdp("Page.getFrameTree");
    const frameId = tree.ok ? (tree.data as any)?.frameTree?.frame?.id : undefined;
    if (typeof frameId !== "string") return null;
    const w = await cdp("Page.createIsolatedWorld", { frameId, worldName: WORLD });
    const contextId = w.ok ? (w.data as any)?.executionContextId : undefined;
    if (!Number.isSafeInteger(contextId)) return null;
    const v = await cdp("Runtime.evaluate", { expression: READ_JS, contextId, returnByValue: true });
    return v.ok ? pageReadOf((v.data as any)?.result?.value) : null;
  };
  const navigate = async (url: string, ms: number): Promise<{ navigated: boolean; loaded: boolean }> => {
    const before = job.loads;
    const r = await cdp("Page.navigate", { url });
    const navigated = r.ok && !(r.data as any)?.errorText;
    const loaded = navigated && await until(() => job.loads > before, ms);
    return { navigated, loaded };
  };
  const windowRead = async (id: number | null): Promise<{ state: string | null; focused: boolean | null; ok: boolean }> => {
    if (id === null) return { state: null, focused: null, ok: false };
    const r = await bridge.call("windows.get", [id]);
    const w = r.ok ? (r.data as any) : null;
    return { state: w ? stateWord(w.state) : null, focused: typeof w?.focused === "boolean" ? w.focused : null, ok: r.ok };
  };
  const pageTargets = async (): Promise<Set<string> | null> => {
    const r = await pipe?.send("Target.getTargets").catch(() => null);
    return Array.isArray(r?.targetInfos) ? new Set((r.targetInfos as { type?: string; targetId?: string }[]).filter((t) => t.type === "page" && typeof t.targetId === "string").map((t) => t.targetId!)) : null;
  };
  const jobEnd = async (): Promise<{ answer: string; closed: number | null; attempts: number; ms: number }> => {
    const t0 = Date.now();
    let attempts = 0, answer = "error";
    for (const end = t0 + JOB_END_TOTAL_MS; ;) {
      attempts++;
      try {
        const a = await l.request("job_end", {}, JOB_WAIT_MS);
        return { answer: "closed", closed: Number.isSafeInteger(a.closed) ? (a.closed as number) : null, attempts, ms: Date.now() - t0 };
      } catch (e) {
        answer = endWord({ ok: false, message: e instanceof Error ? e.message : "", kind: e instanceof ReceiverError ? e.kind : undefined });
      }
      if (Date.now() + JOB_END_RETRY_MS >= end || stopped()) break;
      await sleep(JOB_END_RETRY_MS);
    }
    return { answer, closed: null, attempts, ms: Date.now() - t0 };
  };

  const recs = new Map<string, StepRec>();
  let chromePid: number | null = null;
  const closed = { browserClose: false, term: false, killed: false };

  const steps: Record<Step["kind"], (step: Step, rec: StepRec, reads: (PageRead | null)[]) => Promise<void>> = {
    start: async (_s, rec) => {
      const d = rec.detail;
      Object.assign(d, { started: false, loaded: false, incognitoParam: null, linkMs: null, incognitoAsked: false, hellos: null, cookieSet: false });
      chrome = spawn(bin, chromeFlags(profile, mode), { cwd: dir!, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
      chrome.on("error", () => {});
      chromePid = chrome.pid ?? null;
      const p = pipe = new Pipe(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
      try { versions.chrome = chromeVersion((await p.send("Browser.getVersion", {}, undefined, CHROME_START_MS))?.product); d.started = true; } catch { rec.failed = true; return; }
      const mainRow = (await ps()).find((r) => r.pid === chromePid);
      guards.testProfileUsed = mainRow !== undefined && usesOnly(mainRow.command, profile);
      // C11, the switches on the Mac: a Chrome that can run a job runs with no window switch.
      guards.windowSwitches = mainRow === undefined ? null : windowSwitched(mainRow.command.split(/\s+/));
      if (guards.testProfileUsed !== true) { say("test-profile-unused: the test Chrome's command line does not name only the temp profile"); rec.failed = true; return; }
      say(`${mode === "google" ? "Google Chrome" : "Chrome for Testing"} runs with no window; the receiver loads`);
      let r: any = null;
      for (const withParam of [true, false]) {
        r = await p.send("Extensions.loadUnpacked", { path: ext, ...(withParam ? { enableInIncognito: true } : {}) }, undefined, 15_000).catch(() => null);
        if (r) { d.incognitoParam = withParam; break; }
      }
      d.loaded = r !== null;
      guards.idMatch = r?.id === RECEIVER_ID;
      const t0 = Date.now();
      guards.linked = await until(() => l.ready() && l.bridgeReady(), LINK_MS);
      d.linkMs = Date.now() - t0;
      if (!d.loaded || guards.idMatch !== true || guards.linked !== true) { rec.failed = true; return; }
      const hellos = l.hellos();
      d.incognitoAsked = true;
      const access = await incognitoAccess(p);
      guards.incognito = access.active === true ? (access.set ? "page" : "load") : access.active === false ? "none" : null;
      // Chrome reloads an extension whose incognito access changes: a new worker, a new native port, a new hello.
      if (access.set) await until(() => l.hellos() > hellos && l.ready() && l.bridgeReady(), LINK_MS);
      d.hellos = l.hellos();
      versions.receiver = versionOf(l.version());
      guards.receiverJob = l.features().has("job");
      guards.receiverMac = versionAtLeast(versions.receiver, MAC_RECEIVER);
      for (const row of shimRows(await ps())) if (row.ppid === chromePid) shims.set(row.pid, row.command);
      try {
        const a = await l.request("set_scopes", scopesBody(), JOB_WAIT_MS);
        guards.scopesRefused = Array.isArray(a.refused) ? a.refused.length : Number.isSafeInteger(a.refused) ? a.refused : null;
      } catch { guards.scopesRefused = null; }
      d.cookieSet = await p.send("Storage.setCookies", { cookies: [{ name: COOKIE.name, value: COOKIE.value, url: `http://${LOCAL_HOST}:${port}/` }] }).then(() => true, () => false);
      rec.failed = guards.incognito === null || guards.incognito === "none" || guards.receiverJob !== true || guards.receiverMac !== true || guards.scopesRefused !== 0 || guards.windowSwitches !== false;
    },
    open: async (s, rec, reads) => {
      const d = rec.detail;
      Object.assign(d, { created: null, createdClass: null, createdText: null, attempts: 0, state: null, focused: null, incognito: null, cookiesLocal: null, cookiesSite: null, attached: false, hold: null, focusEmulation: null, pageScript: null, navigated: null, loaded: null, cookieSeen: null });
      popups.length = 0;
      let r: BridgeRes = { ok: false, error: "error" };
      for (const end = Date.now() + OPEN_TOTAL_MS; ;) {
        d.attempts = (d.attempts as number) + 1;
        r = await bridge.call("windows.create", jobWindowArgs(s.shape ?? "A"));
        if (r.ok || openWord(r) !== "another-window" || Date.now() >= end || stopped()) break;
        await sleep(OPEN_RETRY_MS);
      }
      Object.assign(d, openFacts(r));
      const w = r.ok ? (r.data as any) : null;
      const tab = w?.tabs?.[0]?.id;
      if (!w || !Number.isSafeInteger(w.id) || !Number.isSafeInteger(tab)) { rec.failed = true; return; }
      job.window = w.id; job.tab = tab; job.loads = 0;
      d.state = stateWord(w.state); d.focused = typeof w.focused === "boolean" ? w.focused : null; d.incognito = w.incognito === true;
      for (const [domain, key] of [[LOCAL_HOST, "cookiesLocal"], [SITE_DOMAIN, "cookiesSite"]] as const) {
        try { const a = await l.request("job_cookies", { tab, domain }, JOB_WAIT_MS); d[key] = Number.isSafeInteger(a.count) ? a.count : null; } catch { d[key] = null; }
      }
      d.attached = (await bridge.call("debugger.attach", [tab])).ok && (await cdp("Page.enable")).ok && (await cdp("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER_JS, worldName: WORLD })).ok;
      // C13: the job's hold of its tab's Document responses, from the tab's open.
      d.hold = d.attached === true && (await cdp("Fetch.enable", { patterns: RESPONSES })).ok;
      if (d.attached !== true || d.hold !== true) { rec.failed = true; return; }
      // As the job does (src/service/jobs/page.ts): a hidden page holds each input event about 5 s without it.
      d.focusEmulation = (await cdp("Emulation.setFocusEmulationEnabled", { enabled: true })).ok;
      stopPolls();
      pageKey = jobPageKey();
      placeholders.clear();
      pageAcks.clear();
      d.pageScript = await installScript(tab);
      if (d.pageScript !== true) { rec.failed = true; return; }
      if (s.url !== null) {
        const t0 = Date.now();
        Object.assign(d, await navigate(urlOf(s.url, port), LOAD_MS));
        d.cookieSeen = lastPage !== null && lastPage.at >= t0 ? lastPage.cookie : null;
        if (d.navigated !== true) rec.failed = true;
      }
      await wait(SETTLE_MS);
      if (s.url !== null) reads.push(await readPage());
    },
    page: async (s, rec, reads) => {
      const d = rec.detail;
      reads.push(await readPage());
      const t0 = Date.now();
      Object.assign(d, await navigate(urlOf(s.url!, port), LOAD_MS));
      d.cookieSeen = lastPage !== null && lastPage.at >= t0 ? lastPage.cookie : null;
      if (d.navigated !== true) rec.failed = true;
      await wait(SETTLE_MS);
      reads.push(await readPage());
    },
    site: async (s, rec, reads) => {
      const d = rec.detail;
      reads.push(await readPage());
      const b0 = blocked;
      Object.assign(d, await navigate(urlOf(s.url!, port), SITE_LOAD_MS));
      if (d.navigated !== true) rec.failed = true;
      await wait(SITE_SETTLE_MS);
      reads.push(await readPage());
      d.blocked = blocked - b0;
    },
    download: async (_s, rec, reads) => {
      const d = rec.detail;
      reads.push(await readPage());
      const t0 = Date.now(), url = urlOf("file", port);
      dl = { guid: null, state: null, received: 0, beganAt: null };
      await evaluate(downloadScript("/file", FILE_NAME));
      await until(() => heldOf(url, t0)?.result != null, DOWNLOAD_MS);
      await wait(ECHO_WAIT_MS);
      Object.assign(d, heldFacts(heldOf(url, t0), FILE_BYTES, FILE_NAME), { chromeBegan: dl.guid !== null, chromeState: progressWord(dl.state) }, itemFacts(url, t0));
      if (!heldPassed(d) || d.chromeBegan !== false || d.itemSeen !== false) rec.failed = true;
      dl = null;
      await wait(SETTLE_MS);
      reads.push(await readPage());
    },
    downloadBlob: async (_s, rec, reads) => {
      const d = rec.detail;
      reads.push(await readPage());
      const t0 = Date.now(), files0 = pageFiles.length, items0 = new Set(items.keys()), msgs = pageMessages.length;
      dl = { guid: null, state: null, received: 0, beganAt: null };
      await evaluate(blobScript(BLOB_NAME, FILE_BYTES));
      if (job.tab !== null) await pollPage(job.tab);
      await until(() => pageFiles.length > files0 && pageFiles[files0].result !== null, DOWNLOAD_MS);
      await wait(ECHO_WAIT_MS);
      const f = pageFiles.length > files0 ? pageFiles[files0] : null;
      const fresh = [...items.values()].find((it) => !items0.has(it.id)) ?? null;
      Object.assign(d, { messages: pageMessages.length - msgs }, heldFacts(f ? { url: "", at: f.at, tab: job.tab ?? 0, result: f.result, stop: null } : null, FILE_BYTES, BLOB_NAME),
        { chromeBegan: dl.guid !== null, chromeState: progressWord(dl.state) },
        fresh === null ? { itemSeen: false, itemIncognito: null, itemState: null, itemNamed: null } : { itemSeen: true, itemIncognito: fresh.incognito, itemState: downloadWord(fresh.state), itemNamed: fresh.filename !== null });
      if (d.held !== true || d.landed !== true || d.chromeBegan !== false || d.itemSeen !== false) rec.failed = true;
      dl = null;
      await wait(SETTLE_MS);
      reads.push(await readPage());
    },
    popup: (s, rec, reads) => popup(s, rec, reads),
    end: (_s, rec) => end(rec, false),
    endDownload: (_s, rec, reads) => end(rec, true, reads),
    stop: async (_s, rec) => {
      Object.assign(closed, await closeChrome());
      Object.assign(rec.detail, closed);
    },
  };

  /**
   * C13: the hold's facts of a download step: whether a response of its URL came to the job's hold, and whether the
   * service's read of it landed the file in the check's folder with the right bytes (`landed`; the file then goes to
   * the captured folder, `fileRemoved`).
   */
  function heldFacts(h: (typeof held)[number] | null, bytes: number, name: string): Record<string, unknown> {
    const out: Record<string, unknown> = { held: h !== null, landed: null, fileRemoved: null };
    if (h === null || h.result === null) return out;
    if (!("path" in h.result)) { out.landed = false; return out; }
    const path = h.result.path;
    let mine = false;
    try { mine = dirname(path) === downloads && statSync(path).size === bytes && readFileSync(path).equals(fileBody(bytes)); } catch { mine = false; }
    out.landed = mine;
    try { copyFileSync(path, join(captured, name)); } catch {}
    try { rmSync(path); } catch {}
    out.fileRemoved = !existsSync(path);
    return out;
  }
  /**
   * Chrome's own item of a download step's URL, by C11's tie (the item that downloads.onCreated gave, whose finalUrl is
   * the URL and that started at most 10 s before the step's click): its state, danger, error, whether it has a name (a
   * Save panel holds an item with none), and whether that name is in the check's folder (`inFolder`: a flag, no path).
   */
  function itemFacts(url: string, since: number): Record<string, unknown> {
    const it = tieItem(items.values(), url, since) as (Item & { filename: string | null }) | null;
    if (it === null) return { itemSeen: false, itemIncognito: null, itemState: null, itemDanger: null, itemError: null, itemNamed: null, inFolder: null };
    return { itemSeen: true, itemIncognito: it.incognito, itemState: downloadWord(it.state), itemDanger: dangerWord(it.danger), itemError: errorWord(it.error),
      itemNamed: it.filename !== null, inFolder: it.filename !== null ? checkLanding(it.filename) : null };
  }
  /** C13: the step passes when its file landed through the hold and Chrome kept no item but the echo that it ended at once. */
  const heldPassed = (d: Record<string, unknown>) => d.held === true && d.landed === true && (d.itemSeen !== true || d.itemState === "interrupted");

  /** A real click (CDP's Input.dispatchMouseEvent) at the middle of the local page's control. */
  async function click(id: string): Promise<boolean> {
    const at = await evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)}); if (!e) return null; e.scrollIntoView({ block: "center" }); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    if (!Array.isArray(at) || at.length !== 2) return false;
    for (const type of ["mousePressed", "mouseReleased"]) if (!(await cdp("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 })).ok) return false;
    if (job.tab !== null) await pollPage(job.tab);
    return true;
  }

  /**
   * A popup case by a real click on the local page: with the page script, no new tab or window of Chrome comes (`reached`
   * 0), and (but for the focus case) the harness opens one background tab of the job window, as the relay does.
   */
  async function popup(s: Step, rec: StepRec, reads: (PageRead | null)[]): Promise<void> {
    const d = rec.detail;
    Object.assign(d, { clicked: false, messages: 0, backgroundTabs: 0, inJobWindow: null, reached: 0, closed: null, held: null, landed: null, fileRemoved: null,
      itemSeen: null, itemIncognito: null, itemState: null, itemDanger: null, itemError: null, itemNamed: null, inFolder: null });
    reads.push(await readPage());
    const seen = new Set(popups.map((p) => p.id)), had = new Set(ours), msgs = pageMessages.length;
    const t0 = Date.now();
    d.clicked = await click(s.control!);
    await wait(POPUP_MS);
    const mine = [...ours].filter((id) => !had.has(id));
    d.messages = pageMessages.length - msgs;
    d.backgroundTabs = mine.length;
    const reached = popups.filter((p) => !seen.has(p.id) && !ours.has(p.id));
    d.reached = reached.length;
    if (mine.length) {
      const where = await Promise.all(mine.map((id) => bridge.call("tabs.get", [id])));
      d.inJobWindow = where.every((r) => r.ok && (r.data as any)?.windowId === job.window);
    }
    if (s.control === "openBlank") {
      await until(() => heldOf(whereOf(port), t0)?.result != null, DOWNLOAD_MS);
      await wait(ECHO_WAIT_MS);
      Object.assign(d, heldFacts(heldOf(whereOf(port), t0), FILE_BYTES, `blank-${FILE_NAME}`), itemFacts(whereOf(port), t0));
    }
    rec.dock = await dockRead(chromePid, env);
    const close = [...mine, ...reached.map((p) => p.id)];
    for (const id of close) pollTabs.delete(id);
    if (close.length) { d.closed = (await Promise.all(close.map((id) => bridge.call("tabs.remove", [id])))).every((r) => r.ok); await wait(1000); }
    const wantsTab = s.control !== "focusButton";
    if (d.clicked !== true || d.reached !== 0 || (wantsTab && (d.backgroundTabs !== 1 || d.inJobWindow !== true)) || (s.control === "openBlank" && !heldPassed(d))) rec.failed = true;
    reads.push(await readPage());
  }

  async function end(rec: StepRec, withDownload: boolean, reads?: (PageRead | null)[]): Promise<void> {
    const d = rec.detail;
    let slowAt = 0;
    if (withDownload) {
      Object.assign(d, { held: false, running: false, received: null, cancelSeen: null, cancelBeforeAnswer: null, readEnded: null, fileLeft: null, itemSeen: null, itemState: null, itemNamed: null, progressState: null });
      items.clear();
      reads?.push(await readPage());
      dl = { guid: null, state: null, received: 0, beganAt: null };
      slowAbortedAt = null;
      slowAt = Date.now();
      await evaluate(downloadScript("/slow", SLOW_NAME));
      // C13: the hold takes the slow file, and the service's read of it still runs when job_end goes.
      await until(() => heldOf(urlOf("slow", port), slowAt) !== null, DOWNLOAD_MS);
      await wait(SETTLE_MS);
      const h = heldOf(urlOf("slow", port), slowAt);
      d.held = h !== null;
      d.running = h !== null && h.result === null;
      try { d.received = statSync(join(downloads, SLOW_NAME)).size; } catch { d.received = 0; }
      reads?.push(await readPage());
    }
    const before = await pageTargets();
    // The dialog flag holds only after a confirmed minimized state: windows.get and no window on the screen.
    const w0 = await windowRead(job.window);
    rec.minimizedBeforeEnd = w0.state === "minimized" && noWindowAt(samples, Date.now(), chromePid) === true;
    rec.endFrom = Date.now();
    const e = await jobEnd();
    const answerAt = Date.now();
    Object.assign(d, { answer: e.answer, closedTabs: e.closed, attempts: e.attempts, answerMs: e.ms });
    await wait(END_WATCH_MS);
    const after = await pageTargets();
    d.newPages = before && after ? [...after].filter((t) => !before.has(t)).length : null;
    d.jobPagesLeft = before && after ? [...after].filter((t) => before.has(t)).length : null;
    d.pagesAfter = after ? after.size : null;
    d.windowLeft = (await windowRead(job.window)).ok;
    d.chromeAlive = running(chrome);
    rec.windowOpenedAtEnd = typeof d.newPages === "number" ? d.newPages > 0 : null;
    if (withDownload) {
      d.cancelSeen = slowAbortedAt !== null;
      d.cancelBeforeAnswer = slowAbortedAt !== null ? slowAbortedAt <= answerAt : null;
      const h = heldOf(urlOf("slow", port), slowAt);
      await until(() => h === null || h.result !== null, END_WATCH_MS);
      // A read that still runs at the end is the harness's own (the service's closes with its tab): stop it, then judge its file.
      if (h !== null && h.result === null) { h.stop?.(); await until(() => h.result !== null, END_WATCH_MS); }
      d.readEnded = h === null ? null : readEndOf(h.result);
      d.fileLeft = fileLeftOf(existsSync(join(downloads, SLOW_NAME)), d.readEnded as string | null);
      const facts = itemFacts(urlOf("slow", port), slowAt);
      Object.assign(d, { itemSeen: facts.itemSeen, itemState: facts.itemState, itemNamed: facts.itemNamed });
      d.progressState = progressWord(dl?.state ?? null);
      dl = null;
      if (d.held !== true || d.running !== true || d.fileLeft === true || (d.itemSeen === true && d.itemState !== "interrupted")) rec.failed = true;
    } else if (e.answer !== "closed") rec.failed = true;
    job.window = null; job.tab = null;
    stopPolls();
  }

  async function closeChrome(): Promise<{ browserClose: boolean; term: boolean; killed: boolean }> {
    const out = { browserClose: false, term: false, killed: false };
    if (!chrome) return out;
    if (running(chrome) && pipe) {
      await pipe.send("Browser.close", {}, undefined, 3000).catch(() => {});
      for (let i = 0; i < 100 && running(chrome); i++) await sleep(50);
      out.browserClose = !running(chrome);
    }
    if (running(chrome)) {
      signalGroup(chrome, "SIGTERM");
      for (let i = 0; i < 60 && running(chrome); i++) await sleep(50);
      out.term = !running(chrome);
      if (running(chrome)) { signalGroup(chrome, "SIGKILL"); out.killed = true; }
    }
    pipe?.close();
    return out;
  }

  /**
   * The receiver's incognito access, read and if needed set in chrome://extensions' own page (developerPrivate) in a
   * hidden target (no window). Trap (Chromium 156 on Linux, quiet-start check, 2026-12-07): the windowless Chrome refused
   * a hidden target right after the load, and made one once the extension's worker ran.
   */
  async function incognitoAccess(p: Pipe): Promise<{ active: boolean | null; set: boolean }> {
    const id = JSON.stringify(RECEIVER_ID);
    const read = `(async () => { try { const i = await chrome.developerPrivate.getExtensionInfo(${id}); return i && i.incognitoAccess ? i.incognitoAccess.isActive === true : null; } catch (e) { return null; } })()`;
    const allow = `(async () => { try { await chrome.developerPrivate.updateExtensionConfiguration({ extensionId: ${id}, incognitoAccess: true }); return true; } catch (e) { return false; } })()`;
    for (const end = Date.now() + 8000; Date.now() < end && !stopped();) {
      const t: string | null = (await p.send("Target.createTarget", { url: "chrome://extensions/", hidden: true }).catch(() => null))?.targetId ?? null;
      if (t === null) { await sleep(300); continue; }
      try {
        const s: string | null = (await p.send("Target.attachToTarget", { targetId: t, flatten: true }).catch(() => null))?.sessionId ?? null;
        if (s === null) continue;
        const ev = async (expression: string) => (await p.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s).catch(() => null))?.result?.value;
        let ready = false;
        for (const e2 = Date.now() + 4000; !ready && Date.now() < e2;) { ready = (await ev("typeof chrome === 'object' && !!chrome.developerPrivate")) === true; if (!ready) await sleep(150); }
        if (!ready) continue;
        let active = await ev(read);
        let set = false;
        if (active === false) { set = (await ev(allow)) === true; active = await ev(read); }
        return { active: typeof active === "boolean" ? active : null, set };
      } finally { await p.send("Target.closeTarget", { targetId: t }).catch(() => {}); }
    }
    return { active: null, set: false };
  }

  let guardStop: string | null = null;
  const liveCheck = async (): Promise<string | null> => {
    const [netstat, lockText, rows, ioreg] = await Promise.all([readAsync(NETSTAT, ["-an", "-p", "tcp"]), readAsync(OSASCRIPT, jxaArgs(GUARD_JXA)), psOrNull(), readAsync(IOREG, IOREG_ARGS)]);
    const idleMs = hidIdleMs(ioreg);
    guards.liveChecks = (guards.liveChecks as number) + 1;
    if (idleMs !== null) guards.idleMsMin = Math.min((guards.idleMsMin as number | null) ?? idleMs, idleMs);
    return liveGuard({ netstat, lock: parseGuardLine(lockText), rows, idleMs, self: process.pid });
  };

  for (const [i, s] of PLAN.entries()) {
    if (guardStop === null && (!stopped() || s.kind === "stop")) {
      const word = await liveCheck();
      if (word !== null) {
        guardStop = word; guards.stoppedBy = word; guards.stoppedBeforeStep = i; stopWhy ??= "guard";
        say(`${word}: a guard failed before the step ${s.id}; the run stops and cleans up`);
      }
    }
    if (stopped() && s.kind !== "stop") continue;
    if (s.job !== null && s.kind !== "open" && job.window === null) continue;
    if (s.kind !== "start" && s.kind !== "stop" && recs.get("start")?.failed !== false) continue;
    const rec: StepRec = { from: Date.now(), to: 0, endFrom: null, failed: false, page: null, dock: null, windowState: null, windowFocused: null, windowOpenedAtEnd: null, detail: {} };
    recs.set(s.id, rec);
    say(`step ${s.id}: ${s.what}`);
    const reads: (PageRead | null)[] = [];
    try { await steps[s.kind](s, rec, reads); }
    catch (e) { rec.failed = true; say(`step ${s.id} stopped: ${e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error"}`); }
    if (s.job !== null && s.kind !== "end" && s.kind !== "endDownload") {
      const w = await windowRead(job.window);
      rec.windowState = w.state; rec.windowFocused = w.focused;
    }
    if (s.kind !== "popup" && s.kind !== "stop") rec.dock = await dockRead(chromePid, env);
    rec.page = pageFacts(reads);
    rec.to = Date.now();
  }

  await sleep(400);
  samplerStopAt = Date.now();
  const endedEarly = (samplerEnd !== null && samplerEnd.t < samplerStopAt) || (samplerExitAt !== null && samplerExitAt < samplerStopAt);
  if (sampler) { sampler.stdout?.destroy(); signalGroup(sampler, "SIGTERM"); }
  for (let i = 0; i < 40 && running(sampler); i++) await sleep(50);
  if (running(sampler) || groupAlive(sampler)) signalGroup(sampler!, "SIGKILL");

  const out: Result = { ...blank(), commit: git.commit, dirty: git.dirty };
  const stepsOut: Record<string, Record<string, unknown>> = {};
  for (const s of PLAN) {
    const rec = recs.get(s.id) ?? null;
    stepsOut[s.id] = stepOut(s, rec, rec ? stepFront(samples, rec.from, rec.to, chromePid) : null, rec?.endFrom != null ? stepFront(samples, rec.endFrom, rec.to, chromePid) : null);
  }
  out.steps = stepsOut;
  out.summary = summaryOf(stepsOut);
  const ran = Object.values(stepsOut).filter((x) => x.ran === true);
  const firstF = samples.find((x) => x.kind === "F") as Extract<Sample, { kind: "F" }> | undefined;
  const gaps = ran.map((x) => x.maxGapMs).filter((v): v is number => typeof v === "number");
  const samplerOut: Record<string, unknown> = { ready: samplerReady !== null, windowList: samplerReady.win !== "no", parentCheck: samplerReady.ppid, noAppNap: samplerReady.nap, endedEarly,
    fronts: samples.filter((x) => x.kind === "F").length, windowSamples: samples.filter((x) => x.kind === "W").length, beats: samples.filter((x) => x.kind === "B").length,
    frontAtStart: firstF ? whoOf(firstF.pid, null) : null, maxGapMs: gaps.length ? Math.max(...gaps) : null,
    stepsUnsampled: unsampledOf(stepsOut), stepsWindowsUnknown: ran.filter((x) => x.windows === null).length,
    frontAtStop: null, frontSameAtStop: null };
  // The front app at the stop's end is the one of the run's start.
  const stopRec = recs.get("stop");
  if (firstF && stopRec) {
    let last: number | null = null;
    for (const x of samples) if (x.kind === "F" && x.t <= stopRec.to) last = x.pid;
    samplerOut.frontAtStop = whoOf(last, chromePid);
    samplerOut.frontSameAtStop = last === firstF.pid;
  }
  out.sampler = samplerOut;

  await l.stop().catch(() => {});
  link = null;
  await new Promise<void>((r) => { if (!server) return r(); server.close(() => r()); server.closeAllConnections(); });
  server = null;
  const groupLeft = groupAlive(chrome);
  if (groupLeft) signalGroup(chrome!, "SIGKILL");
  let profileProcs = holding(await ps(), dir).length;
  for (const stop = Date.now() + 5000; profileProcs > 0 && Date.now() < stop;) { await sleep(250); profileProcs = holding(await ps(), dir).length; }
  const stay = holding(await ps(), dir);
  for (const r of stay) { try { process.kill(r.pid, "SIGKILL"); } catch {} }
  let rowsEnd = await ps();
  for (let i = 0; i < 20 && [...shims].some(([pid, c]) => rowsEnd.some((r) => r.pid === pid && r.command === c)); i++) { await sleep(250); rowsEnd = await ps(); }
  const shimsLeft = [...shims].filter(([pid, c]) => rowsEnd.some((r) => r.pid === pid && r.command === c));
  for (const [pid] of shimsLeft) { try { process.kill(pid, "SIGKILL"); } catch {} }
  for (let i = 0; i < 30 && stay.length > 0 && holding(await ps(), dir).length > 0; i++) await sleep(100);
  const chromeLeft = groupAlive(chrome) || (chromePid !== null && alive(chromePid) && holding(await ps(), dir).some((r) => r.pid === chromePid));
  // A download of no known place may be in the home folder's Downloads; it is read only then (a protected folder).
  if (landing.unknown > 0) landing.dirs.add(join(homedir(), "Downloads"));
  const swept = { removed: 0, left: 0, unread: 0 };
  for (const folder of landing.dirs) {
    let entries: string[];
    try { entries = readdirSync(folder); } catch { swept.unread++; continue; }
    for (const name of entries) {
      const file = join(folder, name);
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      const read = () => { try { return st.size <= SLOW_BYTES ? readFileSync(file) : null; } catch { return null; } };
      if (!testFileOutside(name, st.mtimeMs, t00, read)) continue;
      try { rmSync(file); } catch {}
      if (existsSync(file)) swept.left++; else swept.removed++;
    }
  }
  const samplerLeft = groupAlive(sampler);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const folderRemoved = !existsSync(dir);
  done(dir);
  out.cleanup = { ...closed, chromeLeft, groupLeft, samplerLeft, shims: shims.size, shimsLeft: shimsLeft.length, folderRemoved, profileProcs, killedAtEnd: stay.length,
    served: served.page + served.popup + served.file + served.slow + served.where, servedOther: served.other,
    downloadsOutside: landing.outside, downloadsUnknown: landing.unknown, downloadsRemoved: swept.removed, downloadsLeft: swept.left, downloadsUnread: swept.unread };

  const rowsAfter = await psOrNull();
  guards.agentChromeAfter = rowsAfter === null ? null : agentChromeIn(rowsAfter, process.pid);
  failed.guards = !guardsPass(guards, mode) || guards.agentChromeAfter !== false || guardStop !== null;
  failed.downloads = landing.outside > 0 || swept.removed > 0 || swept.left > 0 || swept.unread > 0;
  failed.sampler = samplerOut.windowList !== true || endedEarly || samplerOut.stepsUnsampled !== 0 || samplerOut.stepsWindowsUnknown !== 0;
  failed.steps = PLAN.some((s) => s.info !== true && (!recs.has(s.id) || recs.get(s.id)!.failed || (isLinkStep(s) && !linkPassed(stepsOut[s.id])))) || samplerOut.frontSameAtStop !== true;
  failed.cleanup = chromeLeft || samplerLeft || shimsLeft.length > 0 || !folderRemoved || profileProcs > 0;
  failed.stopped = stopWhy === "signal";
  failed.timeLimit = stopWhy === "limit";
  out.ok = !Object.values(failed).some(Boolean);
  out.ms = Date.now() - t00;
  let json = resultOf(out);
  const bad = checkResult(json, names);
  if (bad !== null) { say(`the result failed its check at ${bad.replace(/[^A-Za-z0-9.<>\[\]]/g, "")}`); failed.crash = true; json = resultOf({ ...blank(), commit: git.commit, dirty: git.dirty, cleanup: out.cleanup }); }
  const text = `${JSON.stringify(json)}\n`;
  try { writeFileSync(outFile, text, { mode: 0o600 }); } catch {}
  printed = true;
  const refusal = refusalOf(mode, { ...(recs.get("start")?.detail ?? {}), incognito: guards.incognito });
  if (refusal !== null) say(`${refusal}; the fallback runs the check again with --chrome <Chrome for Testing app>`);
  process.stdout.write(text, () => process.exit(failed.cleanup || bad !== null ? 1 : guardStop !== null ? 4 : refusal !== null ? 3 : 0));
  setTimeout(() => process.exit(1), 3000).unref();
}

await main().catch(crash);
