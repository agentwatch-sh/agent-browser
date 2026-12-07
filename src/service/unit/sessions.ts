// C13's O25, Chrome's session files: Chrome keeps a command log of each tab's navigations in `Default/Sessions/` of
// its profile (Session_* and Tabs_*), also with history saving off, so a job's link stays there after Chrome's stop
// (the first live linkedin.profile-pdf job, 2026-12-07: 13 copies of the job's link in one Session_ file of the agent
// profile, after the agent Chrome's stop; Chromium 156 headless, the same day: also after the tab's
// Page.resetNavigationHistory and its close). Before a job's tab navigates, the service writes a mark into its state folder;
// at each end of that profile's Chrome, before each start of a Chrome on it and at the service's start, while the mark
// is there and no Chrome runs on the profile, it removes the files of that one folder, then the mark.

import { lstatSync, readdirSync, unlinkSync, type Dirent } from "node:fs";
import { join } from "node:path";
import type { Procs } from "./procs.ts";
import { writeJsonDurable } from "./record.ts";

/** A repo profile's mark has its key: sessions-mark-<key>.json. */
export const SESSIONS_MARK = "sessions-mark.json";

/** `key` null: the shared agent profile. */
export const sessionsMark = (state: string, key: string | null = null): string => join(state, key === null ? SESSIONS_MARK : `sessions-mark-${key}.json`);

const codeOf = (e: unknown): string => {
  const c = (e as NodeJS.ErrnoException)?.code;
  return typeof c === "string" ? c : (e as Error)?.name ?? "Error";
};

/** Mode 0600. It throws when it cannot write the mark: the job's tab must not navigate then. */
export function markSessions(mark: string): void {
  try { lstatSync(mark); return; } catch (e) { if (codeOf(e) !== "ENOENT") throw e; }
  writeJsonDurable(mark, { sessions: "a triggered job's tab ran on this profile" });
}

/** A mark that cannot be read counts as there. */
export function marked(mark: string): boolean {
  try { lstatSync(mark); return true; } catch (e) { return codeOf(e) !== "ENOENT"; }
}

/** Chrome's helpers carry the profile's argument too, so a helper that outlives its browser process counts. */
export function chromeOnProfile(procs: Pick<Procs, "pids" | "holds">, profile: string): boolean {
  const marker = [`--user-data-dir=${profile}`];
  return procs.pids().some((pid) => procs.holds(pid, marker));
}

export type SessionsClean = { kind: "none" } | { kind: "busy" } | { kind: "removed"; files: number } | { kind: "failed"; code: string };

/**
 * `running`: the caller's own record of its Chrome. The body has no await: the caller runs it only where no start of a
 * Chrome on the profile can come before its end (under the unit's lock, or with no await since its check that the lock
 * is free; ProfileChrome right before its spawn), so no Chrome writes the folder during the removal.
 */
export function cleanSessions(o: { mark: string; profile: string; procs: Pick<Procs, "pids" | "holds">; running: boolean }): SessionsClean {
  if (!marked(o.mark)) return { kind: "none" };
  if (o.running || chromeOnProfile(o.procs, o.profile)) return { kind: "busy" };
  const folders = [o.profile, join(o.profile, "Default"), join(o.profile, "Default", "Sessions")];
  let files = 0, absent = false;
  for (const f of folders) {
    try {
      // A link in place of a folder is never followed.
      if (!lstatSync(f).isDirectory()) return { kind: "failed", code: "ENOTDIR" };
    } catch (e) {
      if (codeOf(e) !== "ENOENT") return { kind: "failed", code: codeOf(e) };
      absent = true;
      break;
    }
  }
  if (!absent) {
    const sessions = folders[2];
    let entries: Dirent[];
    try { entries = readdirSync(sessions, { withFileTypes: true }); } catch (e) { return { kind: "failed", code: codeOf(e) }; }
    for (const d of entries) {
      if (!d.isFile()) continue;
      try { unlinkSync(join(sessions, d.name)); files++; } catch (e) { if (codeOf(e) !== "ENOENT") return { kind: "failed", code: codeOf(e) }; }
    }
  }
  try { unlinkSync(o.mark); } catch (e) { if (codeOf(e) !== "ENOENT") return { kind: "failed", code: codeOf(e) }; }
  return { kind: "removed", files };
}

/** No path and no file name in the line: `who` names the profile by its role. */
export function sessionsLine(r: SessionsClean, who: string): string | null {
  if (r.kind === "removed") return `${who}: the session files of the profile are removed after a triggered job's tab (${r.files} file${r.files === 1 ? "" : "s"})`;
  if (r.kind === "failed") return `${who}: the session files of the profile could not be removed (${r.code}); the mark stays, and the next end or start of its Chrome tries again`;
  return null;
}
