// C13's O25, Chrome's session files and HTTP cache. Chrome logs each tab's navigations in `Default/Sessions/` of its
// profile (Session_* and Tabs_*), also with history saving off: the first live linkedin.profile-pdf job (2026-12-07)
// left 13 copies of the job's link in one Session_ file of the agent profile after the agent Chrome's stop; Chromium 156
// headless, the same day, keeps the link there also after the tab's Page.resetNavigationHistory and its close.
// The HTTP cache's entries' keys hold the top frame's site and each request's full URL, and Network.setCacheDisabled on
// the tab's sessions bypasses only the reads: Chromium 156 headless (2026-12-07) wrote the same 6 entries with the job's
// path with it and without it. `Cache_Data/index-dir/the-real-index` keeps the 64-bit hashes of the entries' keys, so
// it goes too. Chrome keeps the cache in the profile unless the profile is under `$HOME/.config` (Linux) or
// `~/Library/Application Support` (Mac); agent.ts refuses a --disk-cache-dir in chrome_args. After the removal of all
// these files the next start built a new cache, and the start after it read from that cache (2026-12-07).

import { lstatSync, readdirSync, readlinkSync, unlinkSync, type Dirent } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Procs } from "./procs.ts";
import { writeJsonDurable } from "./record.ts";

export const SESSIONS_MARK = "sessions-mark.json";
/** The unit's supervisor checks as often (unit.ts, SUPERVISE_MS). */
export const SESSIONS_RETRY_MS = 5_000;

export const sessionsMark = (state: string, key: string | null = null): string => join(state, key === null ? SESSIONS_MARK : `sessions-mark-${key}.json`);

type ProcList = Pick<Procs, "allPids" | "holds" | "stat" | "mine">;

const codeOf = (e: unknown): string => {
  const c = (e as NodeJS.ErrnoException)?.code;
  return typeof c === "string" ? c : (e as Error)?.name ?? "Error";
};

/** It throws when it cannot write the mark: the job's tab must not navigate then. */
export function markSessions(mark: string): void {
  try { lstatSync(mark); return; } catch (e) { if (codeOf(e) !== "ENOENT") throw e; }
  writeJsonDurable(mark, { sessions: "a triggered job's tab ran on this profile" });
}

export function marked(mark: string): boolean {
  try { lstatSync(mark); return true; } catch (e) { return codeOf(e) !== "ENOENT"; }
}

/**
 * Chrome's helpers carry the profile's argument too. A list of processes that fails or is empty counts as a Chrome on
 * the profile; pids() cannot tell it, since it gives [] for a /proc that cannot be read and for a failed proc_listallpids.
 */
export function chromeOnProfile(procs: ProcList, profile: string): boolean {
  return holdsProfile(procs, procs.allPids(), profile);
}

function holdsProfile(procs: ProcList, all: number[] | null, profile: string): boolean {
  if (!all?.length) return true;
  const marker = [`--user-data-dir=${profile}`];
  return all.some((pid) => procs.holds(pid, marker));
}

/**
 * Chrome's lock in the profile folder is a link whose target is `<host>-<pid>`, and a host name can hold `-`. Measured
 * with Chromium 156.0.8078.129 headless on Linux (2026-12-08): the lock is there when Chrome answers its first CDP call,
 * also with a relative --user-data-dir, and its pid is the browser process's (no --type= argument); Browser.close
 * removes the lock, a SIGTERM leaves it with the dead pid.
 * The host is not compared: the Mac's host name can change while Chrome runs (DHCP). So a stale lock (of another box, or
 * of a crash before a reboot) whose pid is now another live process of this user keeps each removal busy while that
 * process lives, or until a Chrome on the profile writes a new lock and ends.
 */
export function lockPid(profile: string): number | null | { code: string } {
  let target: string;
  try { target = readlinkSync(join(profile, "SingletonLock")); } catch (e) {
    const code = codeOf(e);
    return code === "ENOENT" || code === "EINVAL" ? null : { code };
  }
  const dash = target.lastIndexOf("-"), tail = target.slice(dash + 1);
  return dash >= 0 && /^[0-9]+$/.test(tail) ? Number(tail) : null;
}

/**
 * The argument check misses a Chrome whose --user-data-dir names the profile in another form: relative, through a link
 * removed since, or on the Mac in another letter case. Such a Chrome still holds the lock. stat() gives null for a
 * zombie: the stops see Chrome's end (state Z) before Node reaps it.
 */
function profileBusy(procs: ProcList, profile: string): boolean | { code: string } {
  const lock = lockPid(profile);
  if (holdsProfile(procs, procs.allPids(), profile)) return true;
  if (typeof lock !== "number") return lock ?? false;
  return procs.stat(lock) !== null && procs.mine(lock);
}

export type SessionsClean = { kind: "none" } | { kind: "busy" } | { kind: "removed"; files: number } | { kind: "failed"; code: string };

const CLEANED_FOLDERS: readonly (readonly string[])[] = [["Default", "Sessions"], ["Default", "Cache", "Cache_Data"], ["Default", "Cache", "Cache_Data", "index-dir"]];

function removeFiles(base: string, parts: readonly string[]): number | { kind: "failed"; code: string } {
  let at = base;
  for (const p of parts) {
    at = join(at, p);
    try {
      if (!lstatSync(at).isDirectory()) return { kind: "failed", code: "ENOTDIR" };
    } catch (e) {
      return codeOf(e) === "ENOENT" ? 0 : { kind: "failed", code: codeOf(e) };
    }
  }
  let entries: Dirent[];
  try { entries = readdirSync(at, { withFileTypes: true }); } catch (e) { return { kind: "failed", code: codeOf(e) }; }
  let files = 0, first: string | null = null;
  for (const d of entries) {
    if (!d.isFile()) continue;
    try { unlinkSync(join(at, d.name)); files++; } catch (e) { if (codeOf(e) !== "ENOENT") first ??= codeOf(e); }
  }
  return first === null ? files : { kind: "failed", code: first };
}

/**
 * `running`: the caller's own record of its Chrome. The body has no await: the caller runs it only where no start of a
 * Chrome on the profile can come before its end (under the unit's lock, or with no await since its check that the lock
 * is free; ProfileChrome right before its spawn), so no Chrome writes the folders during the removal.
 */
export function cleanSessions(o: { mark: string; profile: string; procs: ProcList; running: boolean }): SessionsClean {
  if (!marked(o.mark)) return { kind: "none" };
  const busy = o.running || profileBusy(o.procs, o.profile);
  if (busy === true) return { kind: "busy" };
  if (busy !== false) return { kind: "failed", code: busy.code };
  // The mark is in the state folder (sessionsMark), so the walk starts there: a link at `<state>/profiles/<key>` (or at
  // any folder down to the profile) is never followed.
  const state = dirname(o.mark), rel = relative(state, o.profile);
  const inState = rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
  const base = inState ? state : dirname(o.profile), down = inState ? rel.split(sep) : [basename(o.profile)];
  let files = 0, failed: SessionsClean | null = null;
  for (const parts of CLEANED_FOLDERS) {
    const r = removeFiles(base, [...down, ...parts]);
    if (typeof r === "number") files += r;
    else failed ??= r;
  }
  if (failed) return failed;
  try { unlinkSync(o.mark); } catch (e) { if (codeOf(e) !== "ENOENT") return { kind: "failed", code: codeOf(e) }; }
  return { kind: "removed", files };
}

/** No path and no file name in a line: `who` names the profile by its role. */
export function sessionsLine(r: SessionsClean, who: string): string | null {
  if (r.kind === "removed") return `${who}: the session files and the HTTP cache of the profile are removed after a triggered job's tab (${r.files} file${r.files === 1 ? "" : "s"})`;
  if (r.kind === "failed") return `${who}: the session files and the HTTP cache of the profile could not be removed (${r.code}); the mark stays, and the service tries again`;
  return null;
}

export const sessionsBusyLine = (who: string, everyMs: number) =>
  `${who}: a process still runs on the profile after its Chrome's end, so its session files and HTTP cache stay; the service tries again every ${Math.round(everyMs / 1000)} s`;

/** The profile jobs' Chrome, the sweep at the service's start and the job's tab share one, so its retry knows that Chrome's record. */
export class SessionFiles {
  readonly mark: string;
  readonly profile: string;
  private readonly procs: ProcList;
  private readonly log: (line: string) => void;
  private readonly who: string;
  private readonly everyMs: number;
  private running: () => boolean = () => false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private busyTold = false;
  private failTold = false;
  private closed = false;

  constructor(o: { mark: string; profile: string; procs: ProcList; log: (line: string) => void; who: string; everyMs?: number }) {
    this.mark = o.mark; this.profile = o.profile; this.procs = o.procs; this.log = o.log; this.who = o.who; this.everyMs = o.everyMs ?? SESSIONS_RETRY_MS;
  }

  /** `running`: the holder's record of its Chrome, true also while its start runs. */
  hold(running: () => boolean): void { this.running = running; }

  write(): void { markSessions(this.mark); }

  /** `running`: the holder's record without its start, which calls this right before its spawn. */
  beforeStart(running: boolean): void {
    this.stopRetry();
    this.removeOrRetry(running);
  }

  /** Only once the holder's new Chrome runs: a start whose Chrome never runs keeps the retry of its beforeStart. */
  started(): void {
    this.stopRetry();
    this.busyTold = false; this.failTold = false;
  }

  afterEnd(): void { this.removeOrRetry(this.running()); }

  close(): void {
    this.closed = true;
    this.stopRetry();
  }

  private removeOrRetry(running: boolean): void {
    if (this.closed) return;
    if (this.once(running) !== "removed" && marked(this.mark)) this.arm();
  }

  private once(running: boolean): SessionsClean["kind"] {
    const r = cleanSessions({ mark: this.mark, profile: this.profile, procs: this.procs, running });
    let line: string | null = null;
    if (r.kind === "removed") { this.stopRetry(); this.busyTold = false; this.failTold = false; line = sessionsLine(r, this.who); }
    else if (r.kind === "busy" && !running && !this.busyTold) { this.busyTold = true; line = sessionsBusyLine(this.who, this.everyMs); }
    else if (r.kind === "failed" && !this.failTold) { this.failTold = true; line = sessionsLine(r, this.who); }
    if (line) this.log(line);
    return r.kind;
  }

  private arm(): void {
    if (this.timer) return;
    const t = setInterval(() => {
      if (this.timer !== t) return;
      if (this.running()) return;
      if (this.once(false) === "removed" || !marked(this.mark)) this.stopRetry();
    }, this.everyMs);
    t.unref?.();
    this.timer = t;
  }

  private stopRetry(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
