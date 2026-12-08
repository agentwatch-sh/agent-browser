// The Mac give-back watcher check (test/live/README.md, "The Mac give-back watcher check"). One run on the Mac, with the
// operator at the screen or unattended: the check starts its OWN Google Chrome (a second instance on a new temp profile,
// with one window that holds a local page), moves the front away from that Chrome again, starts the branch's give-back
// watcher (src/watchback.ts) for that Chrome, brings its window to the front by CDP every FIRE_MS (a take of the front,
// as a popup's), and records what the watcher says. The watcher's set of agent Chromes (src/watchback.ts, AGENTS_FILE in
// its state folder) holds that Chrome's pid only. The operator does the steps on the page; the result pairs each
// took= line with a fire ("timer") or the operator's own switch ("operator").
//
//   node test/live/watchback-mac/harness.ts run [--minutes N] --out <folder>
//
// The front step, before the watcher starts (so the test Chrome's own take at its launch is not in the watcher's log,
// and with no one at the screen each fire can still be a take): it reads the front app before the spawn; once the
// page target is attached it waits up to FRONT_TAKE_MS for the test Chrome to take the front, then asks macOS to
// activate the app of before (or, with none, or after FRONT_ASKS activations that did not move the front, to hide the
// test Chrome) until another app is in front, up to FRONT_LEAVE_MS, and reads the front again FRONT_SETTLE_MS later.
// No app in front counts as the test Chrome's. When the front did not leave, the run ends as front-stuck; when it came
// back before the watcher's start (that read, or the watcher's ready line with no app to give the front back to), as
// front-back: no fire in both. Each read and move is one short osascript of the AppKit bridge (parts.ts: FRONT_JXA,
// ACTIVATE_JXA, HIDE_JXA).
//
// It opens exactly one window (its Chrome's). It reads no window name, captures no image, sends no input (no event, no
// Apple Event, no System Events) and changes no setting. It ends at the time, at SIGINT or SIGTERM, or when its Chrome
// or the watcher ends; it closes the watcher's pipe, closes its Chrome (Browser.close, then its process group), removes
// its folder and prints one JSON result (also written under --out, mode 0600). Exit: 0 when it ran and printed (ok
// inside); 1 on an error or a left process; 2 for an argument, a refusal (not the Mac) or a reserved twin display. Linux
// twin: the seams of parts.ts (TWIN_ENV and the others) run the flow with /usr/bin/chromium on a private Xvfb under the
// harness guard, with FRONT_ENV a stand-in for the front's reads and moves and with WATCHER_ENV a stand-in watcher.
//
// Limits (assumed, not measured): at its end a read-only ps scan counts the processes whose arguments hold the profile
// path (cleanup.profileProcs), again every 0.25 s for up to 5 s while it finds one; a crash handler that Chrome starts
// by a double fork (its parent is then launchd) is not in the Chrome's process group, so it can stay, and the scan only
// reports it. Chrome itself writes its macOS defaults (com.google.Chrome, shared with the operator's Chrome). A crash of
// the driver (kill -9, a native crash) runs no cleanup: the watcher ends by itself within about 0.3 s (its pipe is
// gone); whether the test Chrome ends at the pipe's close is a Mac-run point. If it stays, its window and the temp
// profile folder stay: the seat quits it and removes the folder by its literal path. An uncaught error writes the result
// JSON with the error to the --out file before the exit.

import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AGENTS_FILE, parseWatchLines, parseWatchReady, watchBackArgs } from "../../../src/watchback.ts";
import { atEnd, done } from "../../temp-dirs.ts";
import { harnessGuard, type HarnessGuard } from "../guard.ts";
import {
  FRONT_CALL_MS, LINUX_CHROMIUM, MAC_BUNDLE, MAC_CHROME, OSASCRIPT, READY_MS, checkResult, chromeArgs, countdownScript, frontAway, frontCallArgs, frontPidOf, pageHtml, pairAll, parseArgs,
  resultOf, seamsOf, splitFrames, stepLines, summaryOf, wordsOf, xFilesToRemove, xLock, xSocket, type Args, type FrontCall, type Result, type Seams,
} from "./parts.ts";

const MAC = process.platform === "darwin";
const t00 = Date.now();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const running = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
function refuse(text: string, code = 2): never { process.stderr.write(`watchback-mac: ${text}\n`); process.exit(code); }

const parsed = parseArgs(process.argv.slice(2));
if ("error" in parsed) refuse(parsed.error);
const args = parsed as Args;
const seamed = seamsOf(process.platform, process.env);
if ("error" in seamed) refuse(seamed.error);
const seams = seamed as Seams;
if (!MAC && seams.twin === null) refuse("this check runs on the Mac with the operator at the screen (Linux: only the twin seams, for the tests)");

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
  send(method: string, params: object = {}, sessionId?: string, ms = 5000): Promise<any> {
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
let chrome: ChildProcess | null = null, watcher: ChildProcess | null = null, xvfb: ChildProcess | null = null, frontProc: ChildProcess | null = null;
let pipe: Pipe | null = null, guard: HarnessGuard | null = null;
let printed = false;
let outPath: string | null = null;
let stopWhy: string | null = null;

function signalGroup(c: ChildProcess, sig: NodeJS.Signals): void {
  if (c.pid) { try { process.kill(-c.pid, sig); } catch {} }
  try { c.kill(sig); } catch {}
}
const groupAlive = (c: ChildProcess | null): boolean => { if (!c?.pid) return false; try { process.kill(-c.pid, 0); return true; } catch { return running(c); } };

/** A killed Xvfb leaves its socket and lock file. */
function removeXFiles(display: number, pid: number): void {
  const ended = () => { try { const st = readFileSync(`/proc/${pid}/stat`, "utf8"); return /\) [ZX]/.test(st); } catch { return true; } };
  for (let i = 0; i < 50 && !ended(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  let text: string | null = null;
  try { text = readFileSync(xLock(display), "utf8"); } catch {}
  const files = xFilesToRemove(display, pid, text, ended());
  for (const f of files) { try { rmSync(f, { force: true }); } catch {} }
  const left = [xSocket(display), xLock(display)].filter((f) => existsSync(f));
  if (files.length === 0 && left.length > 0) process.stderr.write(`watchback-mac: left ${left.join(" and ")}: the lock does not hold the pid of the harness's own ended Xvfb\n`);
}

function cleanupSync(): void {
  for (const c of [chrome, watcher, frontProc, xvfb]) if (c && (running(c) || groupAlive(c))) signalGroup(c, "SIGKILL");
  if (xvfb !== null && xvfb.pid !== undefined && seams.twin !== null) removeXFiles(seams.twin, xvfb.pid);
  if (dir) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} done(dir); }
}
process.on("uncaughtException", (e) => crash(e));
process.on("unhandledRejection", (e) => crash(e));
function crash(e: unknown): void {
  if (printed) return;
  printed = true;
  cleanupSync();
  const kind = e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error";
  process.stderr.write(`watchback-mac: an uncaught ${kind} stopped the check\n`);
  if (outPath !== null) {
    const failed = resultOf({ ok: false, reason: `an uncaught ${kind} stopped the check`, end: "error", twin: seams.twin !== null, platform: process.platform, minutes: args.minutes, ms: Date.now() - t00, frontAway: null, ready: null, fires: [], fireErrors: 0, log: [], summary: null, cleanup: null });
    try { writeFileSync(outPath, `${JSON.stringify(failed)}\n`, { mode: 0o600 }); } catch {}
  }
  process.exit(1);
}
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => {
  stopWhy ??= "signal";
  setTimeout(() => { if (!printed) { cleanupSync(); process.exit(1); } }, 20_000).unref();
});

/** One read or move of the front (parts.ts: frontCallArgs): its stdout, or null on an error, an exit other than 0 or FRONT_CALL_MS. */
function frontCall(call: FrontCall, pid: number | null, env: NodeJS.ProcessEnv): Promise<string | null> {
  const [cmd, argv] = frontCallArgs(call, pid, seams.front, process.execPath);
  return new Promise((resolve) => {
    const c = execFile(cmd, argv, { cwd: dir!, env, encoding: "utf8", timeout: FRONT_CALL_MS, killSignal: "SIGKILL", maxBuffer: 1 << 16 }, (e, stdout) => {
      frontProc = null;
      resolve(e ? null : stdout);
    });
    frontProc = c;
    guard?.track(c.pid, "front");
  });
}

const names: string[] = [homedir(), tmpdir()];
try { names.push(userInfo().username); } catch {}

async function main(): Promise<void> {
  const platform = MAC ? "darwin" : "linux";
  const s = seams;
  const limitMs = s.limitMs ?? args.minutes * 60_000;
  if (s.twin !== null && (existsSync(xSocket(s.twin)) || existsSync(xLock(s.twin)))) return refuse(`display :${s.twin} is in use: ${xSocket(s.twin)} or ${xLock(s.twin)} exists`, 2);
  dir = mkdtempSync(join(tmpdir(), "ab-wbm-"));
  atEnd(dir, cleanupSync);
  names.push(dir);
  try { names.push(realpathSync(dir)); } catch {}
  const state = join(dir, "state"), profile = join(dir, "profile"), page = join(dir, "page.html"), logFile = join(dir, "watcher.log");
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(profile, { mode: 0o700 });
  writeFileSync(page, pageHtml(args.minutes), { mode: 0o600 });

  let env: NodeJS.ProcessEnv = { HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir() };
  if (s.twin !== null) {
    guard = await harnessGuard("watchback-mac-twin");
    const socket = xSocket(s.twin);
    if (existsSync(socket) || existsSync(xLock(s.twin))) return refuse(`display :${s.twin} is in use: ${socket} or ${xLock(s.twin)} exists`, 2);
    const field = (b: Buffer) => { const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
    const xauth = join(dir, "Xauthority");
    writeFileSync(xauth, Buffer.concat([Buffer.from([0xff, 0xff]), field(Buffer.alloc(0)), field(Buffer.from(String(s.twin))), field(Buffer.from("MIT-MAGIC-COOKIE-1")), field(randomBytes(16))]), { mode: 0o600 });
    xvfb = spawn("Xvfb", [`:${s.twin}`, "-auth", xauth, "-nolisten", "tcp", "-screen", "0", "1280x800x24"], { stdio: "ignore", detached: true });
    xvfb.on("error", () => {});
    guard.track(xvfb.pid, "Xvfb");
    for (let i = 0; i < 50 && !existsSync(socket) && running(xvfb); i++) await sleep(100);
    await sleep(200);
    if (!existsSync(socket) || !running(xvfb)) return refuse("the twin's Xvfb did not start", 1);
    const home = join(dir, "home");
    mkdirSync(home, { mode: 0o700 });
    env = { HOME: home, PATH: "/usr/bin:/bin", DISPLAY: `:${s.twin}`, XAUTHORITY: xauth };
  }

  const bin = MAC ? MAC_CHROME : LINUX_CHROMIUM;
  if (!existsSync(bin)) return refuse(MAC ? "Google Chrome is not in the Applications folder" : "Chromium is not installed", 1);
  mkdirSync(args.out, { recursive: true, mode: 0o700 });
  const outFile = join(args.out, `watchback-${t00}.json`);
  outPath = outFile;
  writeFileSync(outFile, `${JSON.stringify({ harness: "watchback-mac", started: true })}\n`, { mode: 0o600 });
  process.stderr.write(`watchback-mac: the result goes to ${outFile}\n`);
  for (const line of stepLines()) process.stderr.write(`watchback-mac: step ${line}\n`);

  const out: Result = { ok: false, reason: null, end: "error", twin: s.twin !== null, platform, minutes: args.minutes, ms: 0, frontAway: null, ready: null, fires: [], fireErrors: 0, log: [], summary: null, cleanup: null };
  let chromePid = 0, t0 = Date.now(), logText = "";
  try {
    const beforePid = frontPidOf(await frontCall("front", null, env));
    chrome = spawn(bin, chromeArgs(profile, pathToFileURL(page).href), { cwd: dir, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
    chrome.on("error", () => {});
    guard?.track(chrome.pid, "chromium");
    chromePid = chrome.pid ?? 0;
    pipe = new Pipe(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
    await pipe.send("Browser.getVersion", {}, undefined, 20_000);
    let target: string | null = null;
    for (let i = 0; i < 50 && target === null; i++) {
      const { targetInfos } = await pipe.send("Target.getTargets");
      target = (targetInfos as { type: string; targetId: string }[]).find((t) => t.type === "page")?.targetId ?? null;
      if (target === null) await sleep(200);
    }
    if (target === null) throw new Error("no page");
    const { sessionId } = await pipe.send("Target.attachToTarget", { targetId: target, flatten: true });

    const c = chrome, p = pipe;
    const away = await frontAway({ call: (call, pid) => frontCall(call, pid, env), now: Date.now, sleep, stopped: () => stopWhy !== null || !running(c) || p.closed }, beforePid, chromePid);
    out.frontAway = away;
    process.stderr.write(`watchback-mac: the front step: the test Chrome ${away.tookFront ? "took" : "did not take"} the front; ${away.left ? "another app is in front now" : away.cameBack ? "another app came to the front, but the front came back" : "no other app came to the front"} (${away.how}, ${away.asks} asks)\n`);
    if (stopWhy !== null) out.end = stopWhy;
    else if (!running(chrome) || pipe.closed) out.end = "chrome-gone";
    else if (away.cameBack) { out.end = "front-back"; out.reason = "the front did not stay at another app until the watcher's start"; }
    else if (!away.left) { out.end = "front-stuck"; out.reason = away.tookFront ? "the front did not leave the test Chrome" : "no other app was found in front"; }
    else {
      writeFileSync(join(state, AGENTS_FILE), `${JSON.stringify({ v: 1, agents: [{ pid: chromePid, start: null }] })}\n`, { mode: 0o600 });
      const logFd = openSync(logFile, "w", 0o600);
      watcher = s.watcher !== null
        ? spawn(process.execPath, [s.watcher, String(chromePid)], { cwd: dir, detached: true, stdio: ["ignore", "pipe", logFd] })
        : spawn(OSASCRIPT, watchBackArgs(MAC_BUNDLE, process.pid, state), { cwd: dir, detached: true, stdio: ["ignore", "pipe", logFd] });
      closeSync(logFd);
      watcher.on("error", () => {});
      guard?.track(watcher.pid, "watcher");
      const rl = createInterface({ input: watcher.stdout! });
      const ready = await new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => resolve(null), READY_MS);
        rl.once("line", (l) => { clearTimeout(timer); resolve(l); });
        watcher!.once("exit", () => { clearTimeout(timer); resolve(null); });
      });
      rl.on("line", () => {});
      const r = ready === null ? undefined : parseWatchReady(ready);
      if (!r) { out.end = "ready-failed"; out.reason = "the watcher printed no ready line"; }
      else {
        out.ready = { watch: r.watch, input: /^[a-z+]{1,20}$/.test(r.input) ? r.input : "none", hadFront: r.before > 0 };
        if (!r.watch) { out.end = "ready-failed"; out.reason = "the watcher does not watch (its ready line says watch false)"; }
        else if (r.before === 0) { out.end = "front-back"; out.reason = "the watcher found no other app in front at its start"; }
      }
      if (out.end !== "ready-failed" && out.end !== "front-back") {
        t0 = Date.now();
        const stopAt = t0 + limitMs;
        let nextFire = t0 + s.fireMs;
        const counts = await pipe.send("Runtime.evaluate", { expression: countdownScript(nextFire, s.fireMs, stopAt), returnByValue: true }, sessionId, 3000).then((v) => v?.result?.value === true, () => false);
        process.stderr.write(`watchback-mac: the page ${counts ? "shows" : "does not show"} the count to the next take\n`);
        let why = "time";
        while (true) {
          const now = Date.now();
          if (stopWhy !== null) { why = stopWhy; break; }
          if (now >= stopAt) break;
          if (!running(chrome) || pipe.closed) { why = "chrome-gone"; break; }
          if (!running(watcher)) { why = "watcher-gone"; break; }
          if (now >= nextFire) {
            nextFire += s.fireMs;
            out.fires.push(now - t0);
            await pipe.send("Page.bringToFront", {}, sessionId, 3000).catch(() => { out.fireErrors++; });
            continue;
          }
          await sleep(Math.min(100, nextFire - now, stopAt - now));
        }
        out.end = why;
      }
    }
  } catch (e) {
    out.end = "error";
    out.reason = `the run stopped: ${e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "error"}`;
  }

  try { logText = readFileSync(logFile, "utf8"); } catch {}
  if (watcher) { watcher.stdout?.destroy(); signalGroup(watcher, "SIGTERM"); }
  if (chrome && pipe) {
    if (running(chrome)) {
      await pipe.send("Browser.close", {}, undefined, 3000).catch(() => {});
      for (let i = 0; i < 100 && running(chrome); i++) await sleep(50);
    }
    pipe.close();
  }
  for (let i = 0; i < 60 && watcher && running(watcher); i++) await sleep(50);
  for (const c of [watcher, chrome]) if (c && (running(c) || groupAlive(c))) signalGroup(c, "SIGKILL");
  if (xvfb && running(xvfb)) { xvfb.kill("SIGTERM"); for (let i = 0; i < 60 && running(xvfb); i++) await sleep(50); if (running(xvfb)) xvfb.kill("SIGKILL"); }
  await sleep(100);
  const chromeLeft = groupAlive(chrome), watcherLeft = groupAlive(watcher) || (xvfb !== null && running(xvfb));
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  const folderRemoved = !existsSync(dir);
  done(dir);
  const scan = (): number => { try { return execFileSync("ps", ["-A", "-o", "args="], { encoding: "utf8", timeout: 3000, maxBuffer: 4 << 20, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter((l) => l.includes(profile)).length; } catch { return 0; } };
  let profileProcs = scan();
  for (const until = Date.now() + 5000; profileProcs > 0 && Date.now() < until;) { await sleep(250); profileProcs = scan(); }
  out.cleanup = { chromeLeft, watcherLeft, folderRemoved, profileProcs };

  const lines = parseWatchLines(logText);
  out.log = lines.map((l) => ({ ms: l.t - t0, words: wordsOf(l.text, chromePid) }));
  const paired = pairAll(t0, out.fires.map((f) => t0 + f), lines, chromePid);
  out.summary = summaryOf(paired.takes, paired.fires);
  out.ms = Date.now() - t00;
  const clean = !chromeLeft && !watcherLeft && folderRemoved && profileProcs === 0;
  out.ok = clean && out.ready?.watch === true && (out.end === "time" || out.end === "signal");
  if (!clean) out.reason = "a process or the folder was left at the end";
  else if (!out.ok && out.reason === null) out.reason = `the run ended early: ${out.end}`;
  let json: Record<string, unknown> = resultOf(out);
  const bad = checkResult(json, names);
  if (bad !== null) json = { ...resultOf({ ...out, log: [], summary: null, ok: false, reason: `the result failed its check: ${bad}` }) };
  const text = `${JSON.stringify(json)}\n`;
  try { writeFileSync(outFile, text, { mode: 0o600 }); } catch {}
  printed = true;
  process.stdout.write(text, () => process.exit(clean && bad === null ? 0 : 1));
  setTimeout(() => process.exit(1), 3000).unref();
}

await main().catch(crash);
