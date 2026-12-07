// The Mac quiet-start check (test/live/README.md, "The Mac quiet-start check"). One unattended run on the Mac, with no
// operator: what a start of the agent Chrome with --no-startup-window does to the front app, and what its first window,
// made later by the receiver's chrome.windows.create({ focused: false }), does. A passive sampler (osascript, JXA: the
// front app's pid every 25 ms, the on-screen windows of layer 0 every 100 ms, owner pids and order only, a beat every
// 250 ms) runs for the whole run; a span of the run counts only when its lines cover it. Before anything, a read of ps:
// when the operator's agent Chrome runs (a profile in ~/.local/share/agentwatch-browser/), the harness refuses.
//
//   node test/live/quiet-start-mac/harness.ts run --out <folder>
//
// Phase A, the service's start path: 6 starts of Google Chrome.app through `open -n -g -a` with the service's Mac flags
// and a new temp profile each, alternating --no-startup-window (first) and today's about:blank; no CDP. For 15 s after
// each open it records whether the test Chrome took the front, when and for how long, and its on-screen windows; then
// SIGTERM of its main process (found by ps by its profile path; not --type=), SIGKILL after 5 s, and a check that no
// process of that profile is left. It gives no front back: the front returns when the test Chrome quits.
// Phase B, the first window: the app's binary with the CDP pipe and --no-startup-window on a new temp profile that holds
// developer mode and a native host manifest for an echo host of the harness's own; the test extension (chrome.windows,
// native messaging) by CDP's Extensions.loadUnpacked. 20 s with no window (Chrome and the worker alive, a native ping
// every 500 ms from the worker), the worker's windows.create of a local page with focused false, the page's reads
// (visibility, focus, rAF, timers, a screenshot's size, screencast frames, Input.insertText after a CDP click, a cookie
// by Storage.setCookies, a download), 10 s of pings with the window, its remove, 10 s of pings with none, Browser.close.
//
// It sends no input but CDP's to its own page, uses no System Events, no AppleScript UI scripting and no Accessibility,
// changes no setting, reads no window name, and writes only inside its own temp folder (mode 0700) and the --out file.
// It never touches the operator's agent Chrome or its profile, nor a process that it did not start: each process that
// it signals is its own child or holds its own temp folder's path. The result (stdout, and under --out as
// quiet-start-<ms>.json, mode 0600) holds numbers, flags and the words "test", "other" and "none" only, with the macOS,
// Chrome and Node versions and the commit. Exit: 0 when it ran and printed (ok inside); 1 on an error or a left
// process; 2 for an argument, a refusal (not the Mac, the agent Chrome runs, ps does not read) or a reserved twin
// display. Linux twin: the seams of parts.ts (TWIN_ENV and the others) run the flow with /usr/bin/chromium on a private
// Xvfb under the harness guard, with stand-ins for `open`, the sampler and (for the start's check only) ps.
//
// Limits (assumed, not measured): Chrome itself writes its macOS defaults (com.google.Chrome, shared with the operator's
// Chrome). A crash of the driver (kill -9) runs no cleanup: the sampler ends within about 0.25 s (its stdout has no
// reader); whether the phase B Chrome ends at its pipe's close is a Mac-run point; a phase A Chrome stays. A Chrome that
// stays keeps its temp profile until the seat quits it and removes the folder by its literal path. An uncaught error, a
// run that does not end within 30 s of a signal, and the time limit stop each process that holds the temp folder's
// path, remove the folder and write a failed result to the --out file before the exit.

import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { hasUserDataDir, parsePs, type ProcessRow } from "../../../src/agent.ts";
import { atEnd, done } from "../../temp-dirs.ts";
import { harnessGuard, type HarnessGuard } from "../guard.ts";
import {
  ACT_PAGE, AFTER_QUIT_MS, CALL_MS, CHROME_START_MS, COOKIE, CREATE_SETTLE_MS, EXTENSION_SW, ECHO_HOST, FIELD_CENTRE, FILE_BYTES, HOST_NAME, LIMIT_MS,
  LINUX_CHROMIUM, MAC_CHROME, OPEN, OSASCRIPT, PING_MS, PREFS, RESERVE_MS, SAMPLER_MAX_MS, SAMPLER_READY_MS, STARTS, SW_VERS, TERM_WAIT_MS, TEST_TEXT,
  AGENT_STATE, agentChromeRuns, answerFor, checkResult, chromeVersion, extensionIdOf, extensionManifest, frontFacts, hostManifest, hostWrapper, openArgv, parseArgs, parseSampleLine,
  pingStats, pipeArgs, resultOf, samplerArgs, seamsOf, splitFrames, versionOf, whoOf, xFilesToRemove, xLock, xSocket,
  type Args, type Failed, type FrontFacts, type Pings, type Result, type Sample, type Seams,
} from "./parts.ts";

const MAC = process.platform === "darwin";
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const t00 = Date.now();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const running = (c: ChildProcess | null): c is ChildProcess => c !== null && c.exitCode === null && c.signalCode === null;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function refuse(text: string, code = 2): never { process.stderr.write(`quiet-start-mac: ${text}\n`); process.exit(code); }
const say = (text: string) => process.stderr.write(`quiet-start-mac: ${text}\n`);

const parsed = parseArgs(process.argv.slice(2));
if ("error" in parsed) refuse(parsed.error);
const args = parsed as Args;
const seamed = seamsOf(process.platform, process.env);
if ("error" in seamed) refuse(seamed.error);
const seams = seamed as Seams;
const times = seams.times;
if (!MAC && seams.twin === null) refuse("this check runs on the Mac (Linux: only the twin seams, for the tests)");

class CallError extends Error {}
/** A CDP client on Chrome's pipe (--remote-debugging-pipe: fd 3 to Chrome, fd 4 from it; each message JSON and a NUL), with its events. */
class Pipe {
  private next = 1;
  private readonly waits = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private rest: Buffer = Buffer.alloc(0);
  readonly listeners = new Set<(m: { method: string; params: any; sessionId?: string }) => void>();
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
        if (typeof m?.id !== "number") { if (typeof m?.method === "string") for (const l of this.listeners) l(m); continue; }
        const wait = this.waits.get(m.id);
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
let chrome: ChildProcess | null = null, sampler: ChildProcess | null = null, xvfb: ChildProcess | null = null;
let pipe: Pipe | null = null, guard: HarnessGuard | null = null, server: Server | null = null;
let printed = false, outPath: string | null = null, stopWhy: "signal" | "limit" | null = null;
const samples: Sample[] = [];
let samplerReady: Extract<Sample, { kind: "R" }> | null = null, samplerEnd: Extract<Sample, { kind: "E" }> | null = null;
/** When the sampler's process exited, and when the harness began to stop it: an exit or an E line before that is an early end. */
let samplerExitAt: number | null = null, samplerStopAt: number | null = null;
const versions: Result["versions"] = { macos: null, chrome: null, node: versionOf(process.versions.node) };
const failed: Failed = { sampler: false, phaseA: false, phaseB: false, cleanup: false, crash: false, stopped: false, timeLimit: false };

function signalGroup(c: ChildProcess, sig: NodeJS.Signals): void {
  if (c.pid) { try { process.kill(-c.pid, sig); } catch {} }
  try { c.kill(sig); } catch {}
}
const groupAlive = (c: ChildProcess | null): boolean => { if (!c?.pid) return false; try { process.kill(-c.pid, 0); return true; } catch { return running(c); } };

// -ww: without it a Mac ps can cut the command column, and the profile path then matches nothing.
const PS = "/bin/ps", PS_ARGS = ["-A", "-ww", "-o", "pid=,ppid=,command="];
const psSync = (): ProcessRow[] => { try { return parsePs(execFileSync(PS, PS_ARGS, { encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] })); } catch { return []; } };
const ps = (): Promise<ProcessRow[]> => new Promise((r) => execFile(PS, PS_ARGS, { encoding: "utf8", timeout: 3000, maxBuffer: 8 << 20 }, (e, out) => r(e ? [] : parsePs(out))));
/** The processes whose arguments hold `path` (the harness's folder, or one profile in it) as a whole path or a folder of one, never the harness itself. */
const holding = (rows: readonly ProcessRow[], path: string) => rows.filter((r) => r.pid !== process.pid && (r.command.includes(`${path}/`) || r.command.includes(`${path} `) || r.command.endsWith(path)));

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A killed Xvfb leaves its socket and lock file. */
function removeXFiles(display: number, pid: number): void {
  const ended = () => { try { const st = readFileSync(`/proc/${pid}/stat`, "utf8"); return /\) [ZX]/.test(st); } catch { return true; } };
  for (let i = 0; i < 50 && !ended(); i++) pause(20);
  let text: string | null = null;
  try { text = readFileSync(xLock(display), "utf8"); } catch {}
  for (const f of xFilesToRemove(display, pid, text, ended())) { try { rmSync(f, { force: true }); } catch {} }
}

function cleanupSync(): void {
  for (const c of [chrome, sampler]) if (c && (running(c) || groupAlive(c))) signalGroup(c, "SIGKILL");
  // After one ps read with no process that held the folder's path, a Chrome of the run still wrote its Local State into
  // the removed profile (Linux twin, 2026-12-07). So the folder goes only after 3 such reads in a row (an unreaped
  // process shows as <defunct>, with no arguments), and each holder's process group goes too: a Chrome's helpers do
  // not all hold the path.
  for (let i = 0, empty = 0; i < 40 && dir && empty < 3; i++) {
    const left = holding(psSync(), dir).filter((r) => r.pid !== xvfb?.pid);
    empty = left.length === 0 ? empty + 1 : 0;
    for (const r of left) { try { process.kill(-r.pid, "SIGKILL"); } catch {} try { process.kill(r.pid, "SIGKILL"); } catch {} }
    pause(100);
  }
  if (xvfb && (running(xvfb) || groupAlive(xvfb))) signalGroup(xvfb, "SIGKILL");
  if (xvfb?.pid !== undefined && seams.twin !== null) removeXFiles(seams.twin, xvfb.pid);
  try { server?.close(); server?.closeAllConnections(); } catch {}
  if (dir) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} done(dir); }
}

const blank = (): Result => ({ ok: false, failed, twin: seams.twin !== null, mac: MAC, versions, commit: null, dirty: null, ms: Date.now() - t00, sampler: null, phaseA: null, phaseB: null, cleanup: null });
/** The end of a run that cannot finish: the synchronous cleanup, a failed result to the --out file, exit 1. */
function bail(text: string): void {
  if (printed) return;
  printed = true;
  cleanupSync();
  say(text);
  if (outPath !== null) { try { writeFileSync(outPath, `${JSON.stringify(resultOf(blank()))}\n`, { mode: 0o600 }); } catch {} }
  process.exit(1);
}
process.on("uncaughtException", (e) => crash(e));
process.on("unhandledRejection", (e) => crash(e));
function crash(e: unknown): void {
  failed.crash = true;
  bail(`an uncaught ${e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error"} stopped the check`);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(s, () => {
  stopWhy ??= "signal";
  setTimeout(() => { failed.stopped = true; bail("the run did not end within 30 s of the signal"); }, 30_000).unref();
});
setTimeout(() => { stopWhy ??= "limit"; }, LIMIT_MS - RESERVE_MS).unref();
setTimeout(() => { failed.timeLimit = true; bail("the time limit of the whole run"); }, LIMIT_MS).unref();

const stopped = () => stopWhy !== null;
/** Sleep `ms`, or less at a stop; false at a stop. */
async function wait(ms: number, each?: () => void): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (stopped()) return false;
    each?.();
    await sleep(Math.min(100, end - Date.now()));
  }
  return !stopped();
}

const names: string[] = [homedir(), tmpdir()];
try { names.push(userInfo().username); } catch {}

function readGit(): { commit: string | null; dirty: boolean | null } {
  const git = (a: string[]) => { try { return execFileSync("git", ["--no-optional-locks", "-C", ROOT, ...a], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };
  const head = git(["rev-parse", "HEAD"]), status = git(["status", "--porcelain", "--untracked-files=no"]);
  return { commit: head && /^[0-9a-f]{40}$/.test(head) ? head : null, dirty: status === null ? null : status.length > 0 };
}

// ------------------------------------------------------------------ the sampler

async function startSampler(env: NodeJS.ProcessEnv): Promise<void> {
  sampler = seams.sampler !== null
    ? spawn("python3", ["-I", "-B", seams.sampler, String(process.pid), String(SAMPLER_MAX_MS)], { cwd: dir!, detached: true, stdio: ["ignore", "pipe", "ignore"], env })
    : spawn(OSASCRIPT, samplerArgs(process.pid), { cwd: dir!, detached: true, stdio: ["ignore", "pipe", "ignore"], env });
  sampler.on("error", () => {});
  sampler.once("exit", () => { samplerExitAt = Date.now(); });
  guard?.track(sampler.pid, "sampler");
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

// ------------------------------------------------------------------ phase A

type Start = Record<string, unknown>;
type StartSpan = { from: number; to: number; pid: number | null; quitAt: number | null; rec: Start };

async function phaseA(env: NodeJS.ProcessEnv): Promise<StartSpan[]> {
  const spans: StartSpan[] = [];
  for (let i = 0; i < STARTS && !stopped(); i++) {
    const quiet = i % 2 === 0, profile = join(dir!, `a${i + 1}`);
    mkdirSync(profile, { mode: 0o700 });
    const rec: Start = { noStartupWindow: quiet, opened: false, found: false, mains: 0, foundMs: null, quitTerm: null, quitKilled: null, left: null, frontAfterQuit: null };
    const span: StartSpan = { from: 0, to: 0, pid: null, quitAt: null, rec };
    spans.push(span);
    say(`phase A, start ${i + 1} of ${STARTS}: ${quiet ? "--no-startup-window" : "about:blank"}`);
    const from = span.from = Date.now();
    const argv = openArgv(profile, quiet);
    const code = await new Promise<number | null>((r) => {
      const [bin, list] = seams.open !== null ? [process.execPath, [seams.open, ...argv]] : [OPEN, argv];
      execFile(bin, list, { env, timeout: 30_000, killSignal: "SIGKILL" }, (e) => r(e ? (typeof e.code === "number" ? e.code : null) : 0));
    });
    rec.opened = code === 0;
    let pid: number | null = null;
    while (Date.now() < from + times.watch && !stopped()) {
      if (pid === null) {
        const mains = (await ps()).filter((r) => hasUserDataDir(r.command, profile) && !/ --type=/.test(r.command));
        if (mains.length > 0) {
          rec.mains = mains.length;
          if (mains.length === 1) { pid = mains[0].pid; rec.found = true; rec.foundMs = Date.now() - from; guard?.track(pid, "chromium"); }
        }
      }
      await sleep(Math.min(250, from + times.watch - Date.now()));
    }
    span.to = Date.now();
    span.pid = pid;
    const ours = async (p: number) => (await ps()).some((r) => r.pid === p && hasUserDataDir(r.command, profile));
    if (pid !== null && alive(pid) && await ours(pid)) {
      try { process.kill(pid, "SIGTERM"); } catch {}
      for (const end = Date.now() + TERM_WAIT_MS; alive(pid) && Date.now() < end;) await sleep(50);
      rec.quitTerm = !alive(pid);
      rec.quitKilled = false;
      if (alive(pid) && await ours(pid)) { try { process.kill(pid, "SIGKILL"); } catch {} rec.quitKilled = true; }
    }
    let left = holding(await ps(), profile);
    for (const end = Date.now() + 3000; left.length > 0 && Date.now() < end;) { await sleep(250); left = holding(await ps(), profile); }
    rec.left = left.length;
    for (const r of left) { try { process.kill(r.pid, "SIGKILL"); } catch {} }
    span.quitAt = Date.now();
    await wait(AFTER_QUIT_MS);
  }
  return spans;
}

/** Phase A's facts from the samples, once the run is over. */
function phaseAFacts(spans: readonly StartSpan[]): Record<string, unknown> {
  const starts: (Start & FrontFacts & { quit: FrontFacts | null })[] = spans.map((s) => ({
    ...s.rec, ...frontFacts(samples, s.from, s.to, s.pid),
    quit: s.quitAt === null ? null : frontFacts(samples, s.to, s.quitAt, s.pid),
    frontAfterQuit: s.quitAt === null ? null : frontFacts(samples, s.quitAt, s.quitAt + AFTER_QUIT_MS, s.pid).frontAtEnd,
  }));
  const of = (quiet: boolean) => {
    const rows = starts.filter((r) => r.noStartupWindow === quiet);
    const after = rows.map((r) => r.tookAfterMs).filter((v): v is number => typeof v === "number");
    return { starts: rows.length, found: rows.filter((r) => r.found).length, took: rows.filter((r) => r.took === true).length, noTake: rows.filter((r) => r.took === false).length,
      notMeasured: rows.filter((r) => r.took === null).length, tookAtQuit: rows.filter((r) => r.quit?.took === true).length, withWindow: rows.filter((r) => (r.windows ?? 0) > 0).length,
      tookAfterMsMin: after.length ? Math.min(...after) : null, tookAfterMsMax: after.length ? Math.max(...after) : null };
  };
  return { starts, summary: { quiet: of(true), blank: of(false) } };
}

// ------------------------------------------------------------------ phase B

type Span = { from: number; to: number };

async function phaseB(env: NodeJS.ProcessEnv, port: number): Promise<{ rec: Record<string, any>; spans: Record<string, Span>; pid: number | null }> {
  const rec: Record<string, any> = { started: false, startMs: null, devModePrefs: false, devModePage: null, loaded: false, idMatch: null, worker: false, windowsAtLoad: null,
    noWindow: null, create: null, page: null, withWindow: null, removed: null, afterWindow: null };
  const spans: Record<string, Span> = {};
  const profile = join(dir!, "b"), ext = join(dir!, "ext"), downloads = join(dir!, "downloads");
  mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 });
  mkdirSync(join(profile, "NativeMessagingHosts"), { mode: 0o700 });
  mkdirSync(ext, { mode: 0o700 });
  mkdirSync(downloads, { mode: 0o700 });
  writeFileSync(join(profile, "Default", "Preferences"), PREFS, { mode: 0o600 });
  rec.devModePrefs = true;
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const extId = extensionIdOf(der);
  writeFileSync(join(ext, "manifest.json"), extensionManifest(der.toString("base64")), { mode: 0o600 });
  writeFileSync(join(ext, "sw.js"), EXTENSION_SW, { mode: 0o600 });
  const host = join(dir!, "echo-host.js"), wrapper = join(dir!, "echo-host.sh");
  writeFileSync(host, ECHO_HOST, { mode: 0o600 });
  writeFileSync(wrapper, hostWrapper(process.execPath, host), { mode: 0o700 });
  chmodSync(wrapper, 0o700);
  writeFileSync(join(profile, "NativeMessagingHosts", `${HOST_NAME}.json`), hostManifest(wrapper, extId), { mode: 0o600 });
  const origin = `http://127.0.0.1:${port}`, pageUrl = `${origin}/page?w=b`;

  const bin = MAC ? MAC_CHROME : LINUX_CHROMIUM;
  const t0 = Date.now();
  spans.all = { from: t0, to: t0 };
  chrome = spawn(bin, pipeArgs(profile), { cwd: dir!, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
  chrome.on("error", () => {});
  guard?.track(chrome.pid, "chromium");
  const chromePid = chrome.pid ?? null;
  const p = pipe = new Pipe(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
  const evaluate = async (session: string, expression: string, ms = CALL_MS): Promise<any> => {
    const r = await p.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, session, ms);
    if (r?.exceptionDetails) throw new CallError("a script of the check failed");
    return r?.result?.value;
  };
  const workerTarget = async (): Promise<string | null> => ((await p.send("Target.getTargets").catch(() => null))?.targetInfos ?? []).find((t: any) => t?.type === "service_worker" && t.url === `chrome-extension://${extId}/sw.js`)?.targetId ?? null;
  /** The worker's session with `self.q` up, or null. */
  const attachWorker = async (waitMs: number): Promise<string | null> => {
    for (const end = Date.now() + waitMs; Date.now() < end && !stopped();) {
      const t = await workerTarget();
      const s = t ? (await p.send("Target.attachToTarget", { targetId: t, flatten: true }).catch(() => null))?.sessionId ?? null : null;
      if (s) {
        for (const e2 = Date.now() + 2000; Date.now() < e2;) { if ((await evaluate(s, "typeof self.q === 'object'").catch(() => false)) === true) return s; await sleep(100); }
        await p.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
      }
      await sleep(200);
    }
    return null;
  };
  const detach = (s: string | null) => (s ? p.send("Target.detachFromTarget", { sessionId: s }).catch(() => {}) : Promise.resolve());
  const q = async (s: string, call: string): Promise<any> => evaluate(s, `self.q.${call}`).catch(() => null);
  const windowsNow = async (s: string): Promise<number | null> => { const r = await q(s, "windows()"); return r?.ok && Number.isSafeInteger(r.value) ? r.value : null; };
  let startId: string | null = null;
  /**
   * A span of `ms` with no harness session on the worker (an attached DevTools session keeps a worker alive): `s0`, the
   * worker's session, marks the span's start for the pings and detaches. Then its pings, liveness and windows.
   */
  const span = async (name: string, ms: number, s0: string): Promise<Record<string, unknown>> => {
    const marked = (await q(s0, `mark(${ms})`)) === true;
    await detach(s0);
    const from = Date.now();
    let chromeAlive = true;
    await wait(ms, () => { if (!running(chrome)) chromeAlive = false; });
    const to = Date.now();
    spans[name] = { from, to };
    const workerAlive = (await workerTarget()) !== null;
    const s = workerAlive ? await attachWorker(3000) : null;
    const raw = s && marked ? await q(s, "take()") : null;
    const out = { ms: to - from, chromeAlive: chromeAlive && running(chrome), workerAlive, workerSame: raw ? raw.startId === startId : null, windows: s ? await windowsNow(s) : null, pings: pingStats(raw) as Pings | null };
    await detach(s);
    return out;
  };

  try {
    const v = await p.send("Browser.getVersion", {}, undefined, CHROME_START_MS);
    rec.started = true;
    rec.startMs = Date.now() - t0;
    versions.chrome = chromeVersion(v?.product);
  } catch { return { rec, spans, pid: chromePid }; }
  say("phase B: Chrome runs with no window; the test extension loads");
  const load = async () => {
    try {
      const r = await p.send("Extensions.loadUnpacked", { path: ext }, undefined, 10_000);
      rec.loaded = true;
      rec.idMatch = r?.id === extId;
    } catch {}
    return rec.loaded ? attachWorker(8000) : null;
  };
  let ws = await load();
  if (ws === null && !stopped()) {
    // chrome://extensions' own call for developer mode, in a hidden target (no window), then the load again. Trap
    // (Chromium 156 on Linux, 2026-12-07): the windowless Chrome refused a hidden target ("only when remote debugging
    // is enabled") at its start and right after the load, and made one once the extension's worker ran.
    rec.devModePage = false;
    try {
      const t = (await p.send("Target.createTarget", { url: "chrome://extensions/", hidden: true })).targetId;
      const s = (await p.send("Target.attachToTarget", { targetId: t, flatten: true })).sessionId;
      let ready = false;
      for (const end = Date.now() + 4000; !ready && Date.now() < end;) { ready = (await evaluate(s, "typeof chrome === 'object' && !!chrome.developerPrivate").catch(() => false)) === true; if (!ready) await sleep(150); }
      if (ready) rec.devModePage = (await evaluate(s, "(async () => { try { await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }); return true; } catch (e) { return false; } })()").catch(() => false)) === true;
      await p.send("Target.closeTarget", { targetId: t }).catch(() => {});
    } catch {}
    if (rec.devModePage === true) ws = await load();
  }
  rec.worker = ws !== null;
  spans.start = { from: t0, to: Date.now() };
  if (!ws || stopped()) return { rec, spans, pid: chromePid };
  await q(ws, `start(${PING_MS})`);
  rec.windowsAtLoad = await windowsNow(ws);
  startId = (await q(ws, "take()"))?.startId ?? null;

  say(`phase B: ${times.noWindow / 1000} s with no window`);
  rec.noWindow = await span("noWindow", times.noWindow, ws);
  if (stopped()) return { rec, spans, pid: chromePid };

  ws = await attachWorker(3000);
  if (!ws) return { rec, spans, pid: chromePid };
  say("phase B: the worker's windows.create with focused false");
  const c0 = Date.now();
  const made = await q(ws, `create(${JSON.stringify({ url: pageUrl, focused: false })})`);
  rec.create = { ok: made?.ok === true, focused: typeof made?.value?.focused === "boolean" ? made.value.focused : null, normal: made?.value?.state === "normal" };
  const winId: number | null = made?.ok && Number.isSafeInteger(made.value?.id) ? made.value.id : null;
  await detach(ws);
  await wait(CREATE_SETTLE_MS);
  spans.create = { from: c0, to: Date.now() };
  if (winId === null || stopped()) return { rec, spans, pid: chromePid };

  const page: Record<string, any> = { attached: false, visible: null, focus: null, raf: null, ticks: null, measureMs: null, shotOk: false, shotBytes: null, frames: null, inputEqual: null, cookieSet: false, cookieSeen: null,
    downloadBegan: false, downloadDone: false, downloadSizeOk: null };
  rec.page = page;
  const p0 = Date.now();
  let target: string | null = null;
  for (const end = Date.now() + 5000; target === null && Date.now() < end;) {
    target = ((await p.send("Target.getTargets").catch(() => null))?.targetInfos ?? []).find((t: any) => t?.type === "page" && t.url === pageUrl)?.targetId ?? null;
    if (target === null) await sleep(100);
  }
  const ps0 = target ? (await p.send("Target.attachToTarget", { targetId: target, flatten: true }).catch(() => null))?.sessionId ?? null : null;
  let ready = false;
  for (const end = Date.now() + 5000; ps0 && !ready && Date.now() < end;) { ready = (await evaluate(ps0, "typeof window.__abProbe === 'object'").catch(() => false)) === true; if (!ready) await sleep(100); }
  if (ps0 && ready) {
    page.attached = true;
    say("phase B: the page's reads, a screenshot, a screencast, the input, a cookie and a download");
    const m = await evaluate(ps0, `__abProbe.measure(${times.measure})`, CALL_MS + times.measure).catch(() => null);
    if (m && typeof m === "object") {
      const n = (k: string) => (typeof m[k] === "number" && Number.isFinite(m[k]) ? m[k] : null);
      Object.assign(page, { visible: m.vis === "visible" ? true : m.vis === "hidden" ? false : null, focus: typeof m.focus === "boolean" ? m.focus : null, raf: n("raf"), ticks: n("ticks"), measureMs: n("ms") });
    }
    const shot = await p.send("Page.captureScreenshot", { format: "png" }, ps0, 10_000).catch(() => null);
    if (typeof shot?.data === "string") { page.shotOk = true; page.shotBytes = Buffer.from(shot.data, "base64").length; }
    let frames = 0;
    const onFrame = (ev: { method: string; params: any; sessionId?: string }) => {
      if (ev.method !== "Page.screencastFrame" || ev.sessionId !== ps0) return;
      frames++;
      p.send("Page.screencastFrameAck", { sessionId: ev.params?.sessionId }, ps0).catch(() => {});
    };
    p.listeners.add(onFrame);
    // Trap: a screencast sends a frame only when the page paints (the static page gave 1 frame in 2 s; Linux twin, 2026-12-07).
    await evaluate(ps0, `(() => { const el = document.createElement("p"); el.style.cssText = "position:fixed;left:40px;top:160px;margin:0"; document.body.append(el); let n = 0; window.__qsTick = setInterval(() => { el.textContent = "frame " + (++n); }, 50); return true; })()`).catch(() => {});
    const cast = await p.send("Page.startScreencast", { format: "jpeg", quality: 50, everyNthFrame: 1 }, ps0).then(() => true, () => false);
    await wait(times.screencast);
    await p.send("Page.stopScreencast", {}, ps0).catch(() => {});
    await evaluate(ps0, "clearInterval(window.__qsTick)").catch(() => {});
    p.listeners.delete(onFrame);
    page.frames = cast ? frames : null;
    const i0 = Date.now();
    await evaluate(ps0, "__abProbe.start()").catch(() => {});
    const at = { x: FIELD_CENTRE.x, y: FIELD_CENTRE.y, modifiers: 0 };
    await p.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 }, ps0).catch(() => {});
    await sleep(60);
    await p.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", buttons: 0, clickCount: 1 }, ps0).catch(() => {});
    await p.send("Input.insertText", { text: TEST_TEXT }, ps0).catch(() => {});
    await sleep(150);
    const typed = await evaluate(ps0, `__abProbe.typed(${JSON.stringify(TEST_TEXT)})`).catch(() => null);
    page.inputEqual = typeof typed?.equal === "boolean" ? typed.equal : null;
    spans.input = { from: i0, to: Date.now() };
    page.cookieSet = await p.send("Storage.setCookies", { cookies: [{ name: COOKIE.name, value: COOKIE.value, url: `${origin}/` }] }).then(() => true, () => false);
    page.cookieSeen = (await evaluate(ps0, `document.cookie.split("; ").includes(${JSON.stringify(`${COOKIE.name}=${COOKIE.value}`)})`).catch(() => null)) ?? null;
    let guid: string | null = null, state: string | null = null;
    const onDownload = (ev: { method: string; params: any; sessionId?: string }) => {
      if (ev.sessionId !== undefined) return;
      if (ev.method === "Browser.downloadWillBegin" && guid === null && typeof ev.params?.guid === "string") guid = ev.params.guid;
      if (ev.method === "Browser.downloadProgress" && ev.params?.guid === guid && (ev.params.state === "completed" || ev.params.state === "canceled")) state = ev.params.state;
    };
    p.listeners.add(onDownload);
    const d0 = Date.now();
    const allowed = await p.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloads, eventsEnabled: true }).then(() => true, () => false);
    if (allowed) {
      await p.send("Page.navigate", { url: `${origin}/file` }, ps0).catch(() => {});
      for (const end = Date.now() + 10_000; state === null && Date.now() < end && !stopped();) await sleep(100);
    }
    p.listeners.delete(onDownload);
    page.downloadBegan = guid !== null;
    page.downloadDone = state === "completed";
    page.downloadMs = Date.now() - d0;
    if (guid !== null && /^[A-Za-z0-9-]{1,64}$/.test(guid)) { try { page.downloadSizeOk = statSync(join(downloads, guid)).size === FILE_BYTES; } catch { page.downloadSizeOk = false; } }
    await p.send("Target.detachFromTarget", { sessionId: ps0 }).catch(() => {});
  }
  spans.page = { from: p0, to: Date.now() };
  if (stopped()) return { rec, spans, pid: chromePid };

  ws = await attachWorker(3000);
  if (!ws) return { rec, spans, pid: chromePid };
  say(`phase B: ${times.withWindow / 1000} s with the window`);
  rec.withWindow = await span("withWindow", times.withWindow, ws);
  if (stopped()) return { rec, spans, pid: chromePid };
  ws = await attachWorker(3000);
  if (!ws) return { rec, spans, pid: chromePid };
  const r0 = Date.now();
  const removed = await q(ws, `remove(${winId})`);
  await sleep(500);
  rec.removed = { ok: removed?.ok === true, windows: await windowsNow(ws) };
  spans.remove = { from: r0, to: Date.now() };
  say(`phase B: ${times.afterWindow / 1000} s with no window again`);
  rec.afterWindow = await span("afterWindow", times.afterWindow, ws);
  return { rec, spans, pid: chromePid };
}

/** The end of phase B's Chrome: Browser.close, else SIGTERM of its group, else SIGKILL. */
async function closeChrome(): Promise<Record<string, boolean>> {
  const out = { browserClose: false, term: false, killed: false };
  if (!chrome) return out;
  if (running(chrome) && pipe) {
    await pipe.send("Browser.close", {}, undefined, 3000).catch(() => {});
    for (let i = 0; i < 100 && running(chrome); i++) await sleep(50);
    out.browserClose = !running(chrome);
  }
  if (running(chrome)) {
    signalGroup(chrome, "SIGTERM");
    for (let i = 0; i < 40 && running(chrome); i++) await sleep(50);
    out.term = !running(chrome);
    if (running(chrome)) { signalGroup(chrome, "SIGKILL"); out.killed = true; }
  }
  pipe?.close();
  return out;
}

// ------------------------------------------------------------------ the run

async function main(): Promise<void> {
  const s = seams;
  if (MAC || s.ps !== null) {
    let rows: ProcessRow[];
    try {
      const [bin, list] = s.ps !== null ? [process.execPath, [s.ps, ...PS_ARGS]] : [PS, PS_ARGS];
      rows = parsePs(execFileSync(bin, list, { encoding: "utf8", timeout: 5000, maxBuffer: 8 << 20, stdio: ["ignore", "pipe", "ignore"] }));
    } catch { return refuse("ps-unreadable: the check for a running agent Chrome could not read ps", 2); }
    if (agentChromeRuns(rows, homedir())) return refuse(`agent-chrome-running: a Chrome runs on a profile in ~/${AGENT_STATE}/; a running agent-browser service could restart it during the run. Stop the service, then run the check again`, 2);
  }
  if (s.twin !== null && (existsSync(xSocket(s.twin)) || existsSync(xLock(s.twin)))) return refuse(`display :${s.twin} is in use: ${xSocket(s.twin)} or ${xLock(s.twin)} exists`, 2);
  dir = mkdtempSync(join(tmpdir(), "ab-qsm-"));
  atEnd(dir, cleanupSync);
  names.push(dir);
  try { names.push(realpathSync(dir)); } catch {}

  let env: NodeJS.ProcessEnv = { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir() };
  if (s.twin !== null) {
    guard = await harnessGuard("quiet-start-mac-twin");
    const socket = xSocket(s.twin);
    if (existsSync(socket) || existsSync(xLock(s.twin))) return refuse(`display :${s.twin} is in use: ${socket} or ${xLock(s.twin)} exists`, 2);
    const field = (b: Buffer) => { const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
    const xauth = join(dir, "Xauthority");
    writeFileSync(xauth, Buffer.concat([Buffer.from([0xff, 0xff]), field(Buffer.alloc(0)), field(Buffer.from(String(s.twin))), field(Buffer.from("MIT-MAGIC-COOKIE-1")), field(randomBytes(16))]), { mode: 0o600 });
    xvfb = spawn("Xvfb", [`:${s.twin}`, "-auth", xauth, "-nolisten", "tcp", "-screen", "0", "1280x900x24"], { stdio: "ignore", detached: true });
    xvfb.on("error", () => {});
    guard.track(xvfb.pid, "Xvfb");
    for (let i = 0; i < 50 && !existsSync(socket) && running(xvfb); i++) await sleep(100);
    await sleep(200);
    if (!existsSync(socket) || !running(xvfb)) return refuse("the twin's Xvfb did not start", 1);
    const home = join(dir, "home");
    mkdirSync(home, { mode: 0o700 });
    env = { HOME: home, PATH: "/usr/bin:/bin", DISPLAY: `:${s.twin}`, XAUTHORITY: xauth };
  }
  if (!existsSync(MAC ? MAC_CHROME : LINUX_CHROMIUM)) return refuse(MAC ? "Google Chrome is not in the Applications folder" : "Chromium is not installed", 1);
  mkdirSync(args.out, { recursive: true, mode: 0o700 });
  const outFile = join(args.out, `quiet-start-${t00}.json`);
  outPath = outFile;
  writeFileSync(outFile, `${JSON.stringify({ harness: "quiet-start-mac", started: true })}\n`, { mode: 0o600 });
  say(`the result goes to ${outFile}`);
  const git = readGit();
  if (MAC) { try { versions.macos = versionOf(execFileSync(SW_VERS, ["-productVersion"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })); } catch {} }

  const out: Result = { ...blank(), commit: git.commit, dirty: git.dirty };
  let port = 0;
  server = createServer((req, res) => {
    const remote = req.socket.remoteAddress ?? "";
    const a = remote === "127.0.0.1" || remote === "::ffff:127.0.0.1" ? answerFor(req.url ?? "/", req.headers.host, port, ACT_PAGE) : { status: 403, headers: {}, body: "" };
    res.writeHead(a.status, a.headers);
    res.end(a.body);
  });
  await new Promise<void>((resolve, reject) => { server!.once("error", reject); server!.listen(0, "127.0.0.1", () => { port = (server!.address() as { port: number }).port; resolve(); }); });

  let a: StartSpan[] | null = null;
  let b: Awaited<ReturnType<typeof phaseB>> | null = null;
  let closed: Record<string, boolean> | null = null;
  try {
    await startSampler(env);
    if (samplerReady === null) say("the sampler did not start: the run goes on without its front and window facts");
    await sleep(300);
    a = await phaseA(env);
    if (!stopped()) b = await phaseB(env, port);
  } catch (e) {
    say(`the run stopped: ${e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error"}`);
    failed.phaseB = true;
  }
  closed = await closeChrome();
  if (b?.spans.all) b.spans.all.to = Date.now();
  await sleep(400);

  samplerStopAt = Date.now();
  const endedEarly = (samplerEnd !== null && samplerEnd.t < samplerStopAt) || (samplerExitAt !== null && samplerExitAt < samplerStopAt);
  const firstF = samples.find((x) => x.kind === "F") as Extract<Sample, { kind: "F" }> | undefined;
  const firstW = samples.find((x) => x.kind === "W") as Extract<Sample, { kind: "W" }> | undefined;
  const windowList = samplerReady !== null && samplerReady.win !== "no";
  out.sampler = { ready: samplerReady !== null, windowList, parentCheck: samplerReady?.ppid ?? null, onConsole: samplerReady?.console ?? null, locked: samplerReady?.locked ?? null, endedEarly,
    fronts: samples.filter((x) => x.kind === "F").length, windowSamples: samples.filter((x) => x.kind === "W").length, beats: samples.filter((x) => x.kind === "B").length,
    frontAtStart: firstF ? whoOf(firstF.pid, null) : null, frontWindowsAtStart: firstF && firstW?.rows ? firstW.rows.find((r) => r.pid === firstF.pid)?.count ?? 0 : null, spansUnsampled: 0, spansWindowsUnknown: 0 };
  const facts: FrontFacts[] = [];
  if (a) {
    out.phaseA = phaseAFacts(a);
    for (const st of out.phaseA.starts as (FrontFacts & { quit: FrontFacts | null })[]) facts.push(st, ...(st.quit ? [st.quit] : []));
  }
  if (b) {
    const f = (name: string) => { if (!b!.spans[name]) return null; const x = frontFacts(samples, b!.spans[name].from, b!.spans[name].to, b!.pid); facts.push(x); return x; };
    const front = { all: f("all"), start: f("start"), noWindow: f("noWindow"), create: f("create"), page: f("page"), input: f("input"), withWindow: f("withWindow"), remove: f("remove"), afterWindow: f("afterWindow") };
    if (b.rec.create) b.rec.create.testInFront = front.create?.sampled && front.create.frontAtStart !== null ? front.create.frontAtStart === "test" : null;
    out.phaseB = { ...b.rec, closed, front };
  }
  const unsampled = facts.filter((x) => !x.sampled).length, unknown = facts.filter((x) => !x.windowsKnown).length;
  Object.assign(out.sampler, { spansUnsampled: unsampled, spansWindowsUnknown: unknown });

  if (sampler) { sampler.stdout?.destroy(); signalGroup(sampler, "SIGTERM"); }
  for (let i = 0; i < 40 && running(sampler); i++) await sleep(50);
  if (running(sampler) || groupAlive(sampler)) signalGroup(sampler!, "SIGKILL");
  const groupLeft = groupAlive(chrome);
  if (groupLeft) signalGroup(chrome!, "SIGKILL");
  await new Promise<void>((r) => { if (!server) return r(); server.close(() => r()); server.closeAllConnections(); });
  server = null;
  // The twin's Xvfb holds the folder's path too (its -auth file).
  if (xvfb && running(xvfb)) { xvfb.kill("SIGTERM"); for (let i = 0; i < 60 && running(xvfb); i++) await sleep(50); if (running(xvfb)) xvfb.kill("SIGKILL"); }
  let profileProcs = holding(await ps(), dir).length;
  for (const until = Date.now() + 5000; profileProcs > 0 && Date.now() < until;) { await sleep(250); profileProcs = holding(await ps(), dir).length; }
  const stay = holding(await ps(), dir);
  for (const r of stay) { try { process.kill(r.pid, "SIGKILL"); } catch {} }
  for (let i = 0; i < 30 && stay.length > 0 && holding(await ps(), dir).length > 0; i++) await sleep(100);
  await sleep(100);
  const chromeLeft = groupAlive(chrome), samplerLeft = groupAlive(sampler), xvfbLeft = xvfb !== null && running(xvfb);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const folderRemoved = !existsSync(dir);
  done(dir);
  out.cleanup = { chromeLeft, groupLeft, samplerLeft, xvfbLeft, folderRemoved, profileProcs, killedAtEnd: stay.length };

  const starts = (out.phaseA?.starts ?? []) as Start[];
  const pb = out.phaseB as Record<string, any> | null;
  failed.sampler = !windowList || endedEarly || unsampled > 0 || unknown > 0 || samplerReady?.locked === true || samplerReady?.console === false;
  failed.phaseA = starts.length !== STARTS || starts.some((r) => r.opened !== true || r.found !== true);
  failed.phaseB ||= !pb || !pb.started || !pb.loaded || !pb.worker || pb.create?.ok !== true || pb.page?.attached !== true || pb.afterWindow === null;
  failed.cleanup = chromeLeft || samplerLeft || xvfbLeft || !folderRemoved || profileProcs > 0;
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
  process.stdout.write(text, () => process.exit(!failed.cleanup && bad === null ? 0 : 1));
  setTimeout(() => process.exit(1), 3000).unref();
}

await main().catch(crash);
