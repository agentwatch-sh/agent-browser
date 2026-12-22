// The Chrome of a repo profile (C12 and C11, the repo profiles; the per-repo profiles design,
// docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, section 4.2), from the blanket Chrome
// (../blanket/chrome.ts): a folder that stays at each stop, an Xvfb and an address proxy of its own, and no adoption.

import { chmodSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { WATCH_MS, type BlanketProxy } from "../blanket/chrome.ts";
import { proxyFlags, proxySwitchRefusal } from "../blanket/proxy.ts";
import { errorKind } from "../lists/files.ts";
import { profilesDir } from "../unit/paths.ts";
import type { Procs } from "../unit/procs.ts";
import { writeJsonDurable } from "../unit/record.ts";
import { chromeOnProfile, SessionFiles, sessionsMark } from "../unit/sessions.ts";
import { agentPrefs, CHROME_SETTLE_MS, historyPrefs, KILL_WAIT_MS, signalGroup, spawnDetached, TERM_GRACE_MS, type OwnedXvfb, type ProfilePlan, type Spawn, type Spawned } from "../unit/unit.ts";
import { isTravelKey } from "../control.ts";
import { CLOSE_SHUTDOWN_MS, closeFirst, type CloseLink } from "../unit/close-all.ts";
import { isProfileKey, JOBS, type ProfilePaths } from "./key.ts";

export const REPO_CHROME = "the repo's Chrome";
const POLL_MS = 50;

type Child = { pid: number; start: number | null; proc: Spawned | null };
type Display = Child & { display: number; size: [number, number] };
type ProcsDeps = Pick<Procs, "stat" | "holds" | "pids" | "allPids" | "cmdline" | "mine">;
type Signals = { procs: ProcsDeps; kill: (pid: number, sig: NodeJS.Signals) => void; clock: () => number; sleep: (ms: number) => Promise<void> };

/** A folder of the profile that is not the service user's, or not a folder: its message names it. */
export class FolderError extends Error {}

const sleepFor = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const plain = (e: unknown) => String((e as Error)?.message ?? e).replace(/[.\s]+$/, "");

function aliveIn(procs: ProcsDeps, c: Child | null): boolean {
  if (!c) return false;
  if (c.proc && c.proc.exited()) return false;
  const st = procs.stat(c.pid);
  return st !== null && (c.start === null || st.start === c.start);
}

/** A pid is signalled only while it still holds each marker, so a reused pid is never signalled. */
async function stopProc(s: Signals, c: Child, markers: string[]): Promise<boolean> {
  const signal = (sig: NodeJS.Signals) => {
    if (!aliveIn(s.procs, c) || !s.procs.holds(c.pid, markers)) return false;
    try { s.kill(c.pid, sig); return true; } catch { return false; }
  };
  if (!signal("SIGTERM")) return false;
  const wait = async (ms: number) => { const end = s.clock() + ms; while (aliveIn(s.procs, c) && s.clock() < end) await s.sleep(POLL_MS); return !aliveIn(s.procs, c); };
  if (!(await wait(TERM_GRACE_MS))) { signal("SIGKILL"); await wait(KILL_WAIT_MS); }
  return true;
}

function rootsOn(procs: ProcsDeps, marker: string, held: ReadonlySet<number>): number[] {
  const on = new Map<number, number>();
  for (const pid of procs.pids()) {
    if (held.has(pid) || !procs.holds(pid, [marker])) continue;
    const st = procs.stat(pid);
    if (st) on.set(pid, st.ppid);
  }
  return [...on].filter(([, ppid]) => !on.has(ppid) && !held.has(ppid)).map(([pid]) => pid);
}

const xvfbWith = (procs: ProcsDeps, pid: number, xauth: string) => {
  const argv = procs.cmdline(pid);
  return argv.some((a, i) => i > 0 && a === xauth && argv[i - 1] === "-auth") && procs.holds(pid, [xauth]);
};

/** C12, the stops: the service's start stops each Chrome on a profile folder, with its Xvfb, and adopts none. */
export async function sweepProfiles(o: { state: string; procs: ProcsDeps; log: (line: string) => void; sessions: SessionFiles; kill?: (pid: number, sig: NodeJS.Signals) => void; clock?: () => number; sleep?: (ms: number) => Promise<void> }): Promise<number> {
  const s: Signals = { procs: o.procs, kill: o.kill ?? signalGroup(o.procs as Procs), clock: o.clock ?? (() => performance.now()), sleep: o.sleep ?? sleepFor };
  const root = profilesDir(o.state) + sep, travels = join(o.state, "travel.noindex") + sep;
  const keyOf = (path: string, leaf: string) => {
    const under = path.startsWith(root) ? root : path.startsWith(travels) ? travels : null;
    if (under === null) return null;
    const parts = path.slice(under.length).split(sep);
    return parts.length === 2 && parts[1] === leaf && (under === root ? isProfileKey(parts[0]) : isTravelKey(parts[0])) ? parts[0] : null;
  };
  const chromes = new Map<number, { ppid: number; key: string; marker: string }>();
  for (const pid of o.procs.pids()) {
    const marker = o.procs.cmdline(pid).find((a) => a.startsWith("--user-data-dir=") && keyOf(a.slice("--user-data-dir=".length), "profile") !== null);
    const st = marker && o.procs.holds(pid, [marker]) ? o.procs.stat(pid) : null;
    if (marker && st) chromes.set(pid, { ppid: st.ppid, key: keyOf(marker.slice("--user-data-dir=".length), "profile")!, marker });
  }
  let n = 0;
  for (const [pid, c] of chromes) {
    if (chromes.has(c.ppid)) continue;
    if (await stopProc(s, { pid, start: o.procs.stat(pid)?.start ?? null, proc: null }, [c.marker])) {
      o.log(`profiles: the service's start stopped a Chrome on the profile ${c.key} of an earlier run (pid ${pid})`);
      n++;
    }
  }
  for (const pid of o.procs.pids()) {
    const argv = o.procs.cmdline(pid);
    const xauth = argv.find((a, i) => i > 0 && argv[i - 1] === "-auth" && keyOf(a, "xauth") !== null);
    if (!xauth || !xvfbWith(o.procs, pid, xauth)) continue;
    if (await stopProc(s, { pid, start: o.procs.stat(pid)?.start ?? null, proc: null }, [xauth])) {
      o.log(`profiles: the service's start stopped an Xvfb of the profile ${keyOf(xauth, "xauth")} of an earlier run (pid ${pid})`);
      n++;
    }
  }
  // C13's O25: before any start of a profile's Chrome (the sweep runs before the first config).
  o.sessions.afterEnd();
  return n;
}

/**
 * The profile's folders: `<state>/profiles` and the profile's own folder with mode 0700, its user-data-dir with `Default`,
 * and its HOME with `Downloads`; none through a link. Throws a FolderError, or a file error.
 */
export function makeProfileFolders(paths: ProfilePaths, uid: number): void {
  const state = dirname(dirname(paths.dir));
  const own = (dir: string, strict: boolean) => {
    try { mkdirSync(dir, { mode: 0o700 }); chmodSync(dir, 0o700); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    const st = lstatSync(dir), name = relative(state, dir);
    if (!st.isDirectory()) throw new FolderError(`the folder ${name} is not a folder`);
    if (st.uid !== uid || (strict && (st.mode & 0o777) !== 0o700)) throw new FolderError(`the folder ${name} is not the service user's${strict ? " with mode 0700" : ""}`);
  };
  own(dirname(paths.dir), true);
  own(paths.dir, true);
  for (const dir of [paths.profile, join(paths.profile, "Default"), paths.home, join(paths.home, "Downloads")]) own(dir, false);
}

export type ProfileLaunch = (plan: ProfilePlan, o: { display: number; xauth: string; profile: string; home: string; size: [number, number]; extra: readonly string[] }) => { argv: string[]; env: Record<string, string>; chromeArgs: readonly string[] };

export type ProfileChromeDeps = {
  key: string;
  paths: ProfilePaths;
  procs: ProcsDeps & Pick<Procs, "uid">;
  /** unit.ts, profilePlan. */
  plan: () => Promise<ProfilePlan>;
  /** unit.ts, startOwnedXvfb. */
  display: (xauth: string) => Promise<OwnedXvfb>;
  /** unit.ts, profileLaunch. */
  launch: ProfileLaunch;
  proxy: BlanketProxy;
  /** The profile's host manifest and its wrapper (link/manifest.ts, writeHostFiles). */
  hostFiles: () => void;
  log: (line: string) => void;
  spawn?: Spawn;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  watchMs?: number;
  /** The profile jobs must get the service's one, which the sweep holds too: one mark, one retry. */
  sessions?: SessionFiles;
  closeLink?: () => CloseLink | null;
};

export function sessionFiles(o: { key: string; paths: ProfilePaths; procs: ProcsDeps; log: (line: string) => void; everyMs?: number }): SessionFiles {
  return new SessionFiles({ mark: sessionsMark(dirname(dirname(o.paths.dir)), o.key), profile: o.paths.profile, procs: o.procs, log: o.log, who: `profile ${o.key}`, ...(o.everyMs !== undefined ? { everyMs: o.everyMs } : {}) });
}

export class ProfileChrome {
  readonly key: string;
  readonly paths: ProfilePaths;
  private readonly d: ProfileChromeDeps;
  private readonly spawn: Spawn;
  private readonly s: Signals;
  private child: Child | null = null;
  private xvfb: Display | null = null;
  private versionNow: string | null = null;
  private watcher: ReturnType<typeof setInterval> | null = null;
  private readonly sessions: SessionFiles;
  private starting = false;

  constructor(d: ProfileChromeDeps) {
    if (!isProfileKey(d.key)) throw new Error("not a profile key");
    this.d = d;
    this.key = d.key;
    this.paths = d.paths;
    this.spawn = d.spawn ?? spawnDetached;
    this.s = { procs: d.procs, kill: d.kill ?? signalGroup(d.procs as Procs), clock: d.clock ?? (() => performance.now()), sleep: d.sleep ?? sleepFor };
    this.sessions = d.sessions ?? sessionFiles({ key: d.key, paths: d.paths, procs: d.procs, log: d.log });
    this.sessions.hold(() => this.starting || this.alive(this.child));
  }

  private get marker(): string { return `--user-data-dir=${this.paths.profile}`; }

  /** C13's O25: before a job's tab navigates on this profile's Chrome; it throws when the mark cannot be written. */
  markSessions(): void { this.sessions.write(); }

  close(): void { this.sessions.close(); }

  private alive(c: Child | null): boolean { return aliveIn(this.d.procs, c); }

  running(): boolean { return this.alive(this.child) && this.alive(this.xvfb); }

  /** Null while the start time is not known: the link's peer check needs both. */
  chromeId(): { pid: number; start: number } | null {
    const c = this.child;
    return c && c.start !== null && this.running() ? { pid: c.pid, start: c.start } : null;
  }

  display(): number | null { return this.running() ? this.xvfb!.display : null; }

  /** The running Chrome's display with its X auth file and size (the X level of PageFetch and of the paste), or null. */
  xDisplay(): { display: number; xauth: string; size: [number, number] } | null {
    return this.running() ? { display: this.xvfb!.display, xauth: this.paths.xauth, size: [...this.xvfb!.size] } : null;
  }

  /** The version of the running Chrome's binary, or null. */
  version(): string | null { return this.running() ? this.versionNow : null; }

  /** Throws an Error whose message is the reason. */
  async start(): Promise<void> {
    if (this.running()) return;
    this.starting = true;
    try { await this.startSteps(); } finally { this.starting = false; }
  }

  private async startSteps(): Promise<void> {
    this.unwatch();
    // A Chrome whose Xvfb ended still runs: it stops before any throw below can leave it with no holder.
    const old = this.child;
    this.child = null;
    if (old && (await stopProc(this.s, old, [this.marker]))) this.d.log(`profile ${this.key}: stopped its Chrome, whose Xvfb had ended (pid ${old.pid})`);
    await this.stopProxy();
    await this.stopDisplay();
    const plan = await this.d.plan();
    const refused = proxySwitchRefusal(plan.chromeArgs, REPO_CHROME);
    if (refused) throw new Error(refused);
    // A Chrome on the profile that this service does not hold would take the start's arguments and exit.
    await this.stopOthers();
    try { this.makeFolders(); }
    catch (e) { throw new Error(`the profile's folder could not be made (${e instanceof FolderError ? e.message : errorKind(e)})`); }
    try { this.writePrefs(); }
    catch (e) { throw new Error(`the profile's Preferences could not be written (${errorKind(e)})`); }
    try { this.d.hostFiles(); }
    catch (e) { throw new Error(`the profile's native host files could not be written (${errorKind(e)})`); }
    const x = await this.d.display(this.paths.xauth);
    this.xvfb = { pid: x.pid, start: x.start, proc: x.proc, display: x.display, size: [x.size[0], x.size[1]] };
    let port: number;
    try { port = await this.d.proxy.start(); }
    catch (e) { await this.unwind(); throw new Error(`the address proxy could not start (${errorKind(e)})`); }
    let launch;
    try { launch = this.d.launch(plan, { display: x.display, xauth: this.paths.xauth, profile: this.paths.profile, home: this.paths.home, size: x.size, extra: proxyFlags(port) }); }
    catch (e) { await this.unwind(); throw new Error(plain(e)); }
    const late = proxySwitchRefusal(launch.chromeArgs, REPO_CHROME);
    if (late) { await this.unwind(); throw new Error(late); }
    // No await from here to the spawn: no start of this profile's Chrome comes during the removal.
    this.sessions.beforeStart(this.alive(this.child));
    let proc: Spawned;
    try { proc = this.spawn(launch.argv, launch.env); }
    catch (e) { await this.unwind(); throw new Error(`Chrome could not start (${errorKind(e)})`); }
    const child: Child = { pid: proc.pid, start: this.d.procs.stat(proc.pid)?.start ?? null, proc };
    this.child = child;
    const end = this.s.clock() + CHROME_SETTLE_MS;
    while (this.alive(child) && this.s.clock() < end) await this.s.sleep(POLL_MS);
    if (!this.alive(child)) { this.child = null; await this.unwind(); throw new Error(`Chrome exited at start (exit ${proc.code()})`); }
    if (child.start === null) child.start = this.d.procs.stat(child.pid)?.start ?? null;
    this.sessions.started();
    this.watch(child);
    this.versionNow = plan.version || null;
    this.d.log(`profile ${this.key}: ${plan.google ? `Google Chrome ${plan.version}` : "Chromium"} started on :${x.display} (pid ${child.pid})`);
  }

  /** The folder stays. True when a Chrome ran. */
  async stop(why: string, w?: { noClose?: string }): Promise<boolean> {
    const c = this.child;
    this.child = null;
    this.unwatch();
    let stopped = false;
    if (c && this.alive(c)) {
      const exited = await closeFirst({ link: this.closeLink(), alive: () => this.alive(c), helpers: () => chromeOnProfile(this.d.procs, this.paths.profile),
        who: `profile ${this.key}`, log: this.d.log, clock: this.s.clock, sleep: this.s.sleep, ...(why === "shutdown" ? { totalMs: CLOSE_SHUTDOWN_MS } : {}), ...(w?.noClose !== undefined ? { noClose: w.noClose } : {}) });
      stopped = exited || (await stopProc(this.s, c, [this.marker])) || !this.alive(c);
    }
    stopped = (await this.stopOthers()) || stopped;
    await this.stopProxy();
    await this.stopDisplay();
    if (stopped) this.d.log(`profile ${this.key}: the Chrome stopped (${why})`);
    this.sessions.afterEnd();
    return stopped;
  }

  private closeLink(): CloseLink | null {
    try { return this.d.closeLink?.() ?? null; } catch { return null; }
  }

  private makeFolders(): void { makeProfileFolders(this.paths, this.d.procs.uid); }

  /** The profile's Preferences before each start of its Chrome; the profile `jobs` also gets history saving off (C13, the jobs profile). */
  private writePrefs(): void {
    const file = join(this.paths.profile, "Default", "Preferences");
    let prefs: unknown = {};
    try { prefs = JSON.parse(readFileSync(file, "utf8")); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") prefs = null; }
    if (prefs === null || typeof prefs !== "object" || Array.isArray(prefs)) {
      this.d.log(`profile ${this.key}: the Preferences file is not a JSON object; downloads keep Chrome's own folder, the sign-in act has no private window, and the receiver has no access to local files${this.key === JOBS ? "; the receiver has no incognito access, so the triggered jobs wait incognito_access" : ""}`);
      return;
    }
    const o = agentPrefs(prefs as Record<string, any>, join(this.paths.home, "Downloads"));
    if (this.key === JOBS) historyPrefs(o, true, null);
    writeJsonDurable(file, o);
  }

  private async stopProxy(): Promise<void> {
    try { await this.d.proxy.stop(); } catch (e) { this.d.log(`profile ${this.key}: the address proxy did not stop cleanly (${errorKind(e)})`); }
  }

  private async stopXvfb(x: Display): Promise<void> { await stopProc(this.s, x, [`:${x.display}`, this.paths.xauth]); }

  private async stopDisplay(): Promise<void> {
    const x = this.xvfb;
    this.xvfb = null;
    if (x) await this.stopXvfb(x);
  }

  private async unwind(): Promise<void> {
    await this.stopProxy();
    await this.stopDisplay();
  }

  private async stopOthers(): Promise<boolean> {
    const held = new Set([this.child?.pid, this.xvfb?.pid].filter((p): p is number => p !== undefined));
    let stopped = false;
    for (const pid of rootsOn(this.d.procs, this.marker, held)) {
      if (await stopProc(this.s, { pid, start: this.d.procs.stat(pid)?.start ?? null, proc: null }, [this.marker])) {
        this.d.log(`profile ${this.key}: stopped a Chrome on the profile that the service did not hold (pid ${pid})`);
        stopped = true;
      }
    }
    for (const pid of this.d.procs.pids()) {
      if (held.has(pid) || !xvfbWith(this.d.procs, pid, this.paths.xauth)) continue;
      if (await stopProc(this.s, { pid, start: this.d.procs.stat(pid)?.start ?? null, proc: null }, [this.paths.xauth])) this.d.log(`profile ${this.key}: stopped an Xvfb of the profile that the service did not hold (pid ${pid})`);
    }
    return stopped;
  }

  /** The stops of an end by itself begin in the watch's own tick, so a start that comes after them keeps its new proxy and Xvfb. */
  private watch(child: Child): void {
    this.unwatch();
    const t = setInterval(() => {
      if (this.child !== child) { if (this.watcher === t) this.unwatch(); return; }
      if (this.running()) return;
      this.unwatch();
      const x = this.xvfb, chromeLives = this.alive(child);
      this.child = null;
      this.xvfb = null;
      this.d.log(chromeLives ? `profile ${this.key}: the Xvfb of the Chrome ended; the Chrome and its address proxy stop` : `profile ${this.key}: the Chrome exited by itself; its address proxy and its Xvfb stop`);
      const proxy = this.stopProxy();
      void (async () => {
        if (chromeLives) await stopProc(this.s, child, [this.marker]);
        if (x) await this.stopXvfb(x);
        await proxy;
        // The helpers of a Chrome that ended by itself can outlive it for a moment.
        for (const end = this.s.clock() + KILL_WAIT_MS; this.child === null && chromeOnProfile(this.d.procs, this.paths.profile) && this.s.clock() < end;) await this.s.sleep(POLL_MS);
        this.sessions.afterEnd();
      })();
    }, this.d.watchMs ?? WATCH_MS);
    t.unref?.();
    this.watcher = t;
  }

  private unwatch(): void {
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
  }
}
