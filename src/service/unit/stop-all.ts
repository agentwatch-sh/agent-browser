// `agent-browser service stop --all` (the self-contained design, sections 5.1 and 17, open point 3; board
// ab-v16.94.3; a port of agentwatch's daemon/browser/stop_unit.py without its relay part: the service has no relay
// process). It stops this OS user's Chrome unit with no service running: for the uninstall, and on the Mac after the
// daemon unloads the service's job (the operator's answer to open point 3). It stops, of this user only:
//
// - every process whose command line holds `--user-data-dir=<the profile>` as a whole argument (the unit's Chrome and
//   its children): SIGTERM to each root of a tree (its parent is not on the profile), then SIGKILL to each left;
// - the unit's Xvfb: the one the unit record names, when its command line still holds the record's display and the X
//   auth file, and any other whose command line holds the X auth file. Only a program named Xvfb (the base name of
//   argv[0] or of /proc/<pid>/exe): `xauth -f <the X auth file>` names the file too.
//
// - the blanket Chrome (board ab-4wh.3; C12, the blanket profile): every process on `<state>/blanket/profile`, as the
//   unit's Chrome; then `<state>/blanket` goes (C12: the blanket folder goes at the daemon's stop), with no link followed.
//   Board ab-4wh.7 (N2): a link (or a file) at `<state>/blanket` or at its `profile` is refused, not followed: no Chrome
//   is signalled for it, and the delete only unlinks the link itself. The folder goes only when `<state>` is a state
//   folder of this service (stateFolderRefusal: a real folder of this user, as the unit makes it, that holds the unit's
//   record, which each start of the unit writes; the blanket Chrome starts only on the unit). Else nothing is deleted,
//   and the log says why; a delete that fails says so on the log too (main.ts gives the command's standard error).
// - the Mac (board ab-4wh.16; C12, the blanket profile on the Mac): the set-up Chrome on the blanket template's profile,
//   `<state>/blanket-template/profile`, the same way; the template stays (it holds no site data). The blanket Chrome on the
//   Mac starts with no unit, so a state folder there can hold no unit record: its `agent-package-blanket` folder (each
//   blanket start and each set-up writes it) marks it as a state folder of this service too.
//
// - the repo profiles (C12, the repo profiles: the stops): every process on `<state>/profiles/<key>/profile` and each Xvfb
//   with `-auth <state>/profiles/<key>/xauth`, for each profile key, by the same rule of real paths; no folder goes.
//
// - the travel (C12, the travel: the serving box): every process on `<state>/travel.noindex/t-<16 hex>/profile`, by the same
//   rule of real paths; after all the stops, `<state>/travel.noindex` goes with no link followed (a link there is
//   unlinked and its target stays), only in a real folder of this user (deleteTravelFolder).
//
// - C13's O25 (sessions.ts, cleanSessions): after all those stops (the Xvfb's too), the session files and the HTTP cache
//   of each profile with its mark as a regular file, the unit's (`<state>/sessions-mark.json`) and each repo profile's
//   (`<state>/sessions-mark-<key>.json`), by the service's own removal: the mark goes only when no folder fails, and
//   nothing goes while a process of this user has the profile as its `--user-data-dir=`, as given or by its real path, or
//   while the profile's SingletonLock names a live process of this user; a lock that cannot be read is a failure.
//   Only when `<state>` as given is a real folder (no link) of this user (ownFolderRefusal; no unit.json needed): run by
//   another user (sudo), stop --all sees only that user's processes. On the Mac the switch-off runs stop --all after the
//   service's stop, which leaves the agent Chrome to the next owner: no other moment removes them there.
//
// A pid's command line is read again right before each signal, so a reused pid is never signalled. It writes no file:
// only the owner writes the unit record. It deletes the blanket folder, and O25's files and marks.
//
// `service stop --blanket` (board ab-4wh.17; stop-blanket.ts) uses the same parts for the blanket's profiles and folder
// only (stopper, blanketProfiles, deleteBlanket), with its check of a live service before each round of signals (`may`).
//
// The folder can come in another form than the one that the unit's processes got (through a link, review-106 note 9):
// a process's profile argument and the Xvfb's X auth argument name the unit's file when they name it as given or when
// their real path (after links) is the real path of the unit's file. Only absolute paths count.

import { lstatSync, readdirSync, rmSync, unlinkSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import type { Procs } from "./procs.ts";
import { intOf, readRecord } from "./record.ts";
import { profilesDir, realOf, type UnitPaths } from "./paths.ts";
import { isTravelKey } from "../control.ts";
import { isProfileKey } from "../profiles/key.ts";
import { KILL_WAIT_MS, TERM_GRACE_MS } from "./unit.ts";
import { blanketFolders, removeBlanketFolder } from "../blanket/chrome.ts";
import { BLANKET_PACKAGE_FOLDER } from "./mac-chrome.ts";
import { errorKind } from "../lists/files.ts";
import { cleanSessions, sessionsMark, type SessionsClean } from "./sessions.ts";

/** What is at `path`, with no link followed: nothing, a real folder, or something else (a link, a file). */
export function kindAt(path: string): "none" | "folder" | "other" {
  try { return lstatSync(path).isDirectory() ? "folder" : "other"; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? "none" : "other"; }
}

/** Why `path` is no real folder of the user `uid` (lstat: a link is none), or null when it is one. */
export function ownFolderRefusal(path: string, uid: number): string | null {
  let st;
  try { st = lstatSync(path); } catch (e) { return `it cannot be read (${errorKind(e)})`; }
  if (st.isSymbolicLink()) return "it is a link";
  if (!st.isDirectory()) return "it is not a folder";
  if (st.uid !== uid) return "it is not a folder of this user";
  return null;
}

/**
 * Why `state` (a real path) is no state folder of this service, or null when it is one: a real folder (no link) of the
 * user `uid`, as the unit makes it (unit.ts, privateDir), that holds the unit's record `unit.json` as a file (each start of
 * the unit writes it, and the blanket Chrome starts only on the unit). `service stop --all` deletes `<state>/blanket` only
 * in such a folder. Its O25 removal needs only ownFolderRefusal and a mark (a state folder that ran only repo profiles
 * has no unit.json), so a wrong `--state-folder` deletes nothing of another user.
 */
export function stateFolderRefusal(state: string, uid: number, platform: NodeJS.Platform = process.platform): string | null {
  const why = ownFolderRefusal(state, uid);
  if (why !== null) return why;
  let rec;
  try { rec = lstatSync(join(state, "unit.json")); }
  catch (e) {
    // The Mac only (board ab-4wh.16; the review's m3): the blanket start's package folder, a real folder, marks the state
    // folder too. Linux never writes that folder.
    if (platform === "darwin" && kindAt(join(state, BLANKET_PACKAGE_FOLDER)) === "folder") return null;
    return `it holds no record of the Chrome unit, unit.json (${errorKind(e)})`;
  }
  return rec.isFile() ? null : "its unit.json is not a file";
}

export type StopAllDeps = { paths: UnitPaths; procs: Procs; kill?: (pid: number, sig: NodeJS.Signals) => void; clock?: () => number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void;
  /** Tests only: the system (the Mac's state folder rule; process.platform by default). */
  platform?: NodeJS.Platform;
  /**
   * `service stop --blanket` (board ab-4wh.17; stop-blanket.ts): read right before each round of signals and before the
   * delete; false gives no more signal and no delete (a service runs on the state folder again). None for stop --all.
   */
  may?: () => boolean };

/** The signals of stop --all and stop --blanket, and their reads of the processes' arguments. */
export type Stopper = {
  log: (line: string) => void;
  /** Each process of this user on `profile` (a whole `--user-data-dir=` argument, as given or by its real path), with that argument. */
  onProfile(profile: Files): Map<number, string[]>;
  /**
   * Stop each process on `profile`: SIGTERM to each root of a tree, then SIGKILL to each left. The roots that got a
   * signal, as [label, pid] (a root that ended before its signal, or that `may` kept from one, is not among them).
   */
  stopProfile(profile: Files, label?: string): Promise<[string, number][]>;
  /** SIGTERM to `first`, then SIGKILL after the grace to each target left; the pids that got a signal. */
  stop(targets: Map<number, string[]>, first: number[], program?: string): Promise<Set<number>>;
  /** The argument of `pid` that names `file` (as given, or by its real path), after `prefix`; null when none does. */
  argFor(pid: number, prefix: string, file: Files): string | null;
};

/** The files that an argument may name: a set of paths, or a test of a path (each absolute path is tested as given and by its real path). */
export type Files = ReadonlySet<string> | ((path: string) => boolean);

/** A file's two forms: as given, and its real path. */
export const formsOf = (file: string): ReadonlySet<string> => new Set([file, realOf(file)]);

export function stopper(d: StopAllDeps): Stopper {
  const { procs } = d;
  const kill = d.kill ?? ((pid, sig) => process.kill(pid, sig));
  const clock = d.clock ?? (() => performance.now());
  const sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const may = d.may ?? (() => true);
  const log = d.log ?? (() => {});

  const stop = async (targets: Map<number, string[]>, first: number[], program?: string): Promise<Set<number>> => {
    const ours = (pid: number) => procs.holds(pid, targets.get(pid)!) && (program === undefined || procs.programIs(pid, program));
    const sent = new Set<number>();
    const send = (pid: number, sig: NodeJS.Signals) => { if (ours(pid)) { try { kill(pid, sig); sent.add(pid); } catch {} } };
    if (!may()) return sent;
    for (const pid of first) send(pid, "SIGTERM");
    for (const [wait, last] of [[TERM_GRACE_MS, false], [KILL_WAIT_MS, true]] as const) {
      const end = clock() + wait;
      while ([...targets.keys()].some((p) => procs.alive(p)) && clock() < end) await sleep(100);
      if (last) break;
      const left = [...targets.keys()].filter((p) => procs.alive(p));
      if (left.length && !may()) return sent;
      for (const pid of left) send(pid, "SIGKILL");
    }
    return sent;
  };

  const argFor = (pid: number, prefix: string, file: Files): string | null => {
    if (!procs.mine(pid)) return null;
    const has = typeof file === "function" ? file : (p: string) => file.has(p);
    for (const a of procs.cmdline(pid)) {
      if (!a.startsWith(prefix)) continue;
      const v = a.slice(prefix.length);
      if (isAbsolute(v) && (has(v) || has(realOf(v)))) return a;
    }
    return null;
  };

  // Chrome: every process on the profile; SIGTERM to each whose parent is not on the profile itself.
  const onProfile = (profile: Files) => {
    const on = new Map<number, string[]>();
    for (const p of procs.pids()) { const a = argFor(p, "--user-data-dir=", profile); if (a !== null) on.set(p, [a]); }
    return on;
  };
  const stopProfile = async (profile: Files, label = "Chrome"): Promise<[string, number][]> => {
    const on = onProfile(profile);
    if (!on.size) return [];
    const tops = [...on.keys()].filter((p) => !on.has(procs.stat(p)?.ppid ?? -1));
    const sent = await stop(on, tops);
    return tops.filter((p) => sent.has(p)).map((p): [string, number] => [label, p]);
  };
  return { log, onProfile, stopProfile, stop, argFor };
}

/**
 * The blanket's profiles in `state` (boards ab-4wh.3 and ab-4wh.16): the blanket Chrome's, `<state>/blanket/profile`, and
 * the Mac's set-up Chrome's, `<state>/blanket-template/profile`, each in its given form and through the real path of the
 * state folder. They resolve the links of the state folder only: a link at `<state>/blanket` or at its `profile` (or at the
 * template's) is no folder of the service (it makes both with mkdir), so it is left out, with a log line, and no Chrome is
 * signalled for it, neither on the link's target nor on the link's path (board ab-4wh.7, N2).
 */
export function blanketProfiles(state: string, log: (line: string) => void, name: string): { what: "blanket" | "template"; profile: ReadonlySet<string> }[] {
  const blanket = blanketFolders(state);
  const realState = realOf(state), realBlanket = join(realState, "blanket");
  const blanketKind = kindAt(realBlanket);
  const linked = blanketKind === "other" || (blanketKind === "folder" && kindAt(join(realBlanket, "profile")) === "other");
  if (linked) log(`${name}: the blanket folder or its profile is a link or a file, not a folder: no Chrome on it is signalled`);
  // The Mac's blanket template (board ab-4wh.16): its set-up Chrome, by the same rule of links.
  const realTemplate = join(realState, "blanket-template");
  const templateKind = kindAt(realTemplate);
  const templateLinked = templateKind === "other" || (templateKind === "folder" && kindAt(join(realTemplate, "profile")) === "other");
  if (templateLinked) log(`${name}: the blanket template's folder or its profile is a link or a file, not a folder: no Chrome on it is signalled`);
  return [...(linked ? [] : [{ what: "blanket" as const, profile: new Set([blanket.profile, join(realBlanket, "profile")]) }]),
    ...(templateLinked ? [] : [{ what: "template" as const, profile: new Set([join(state, "blanket-template", "profile"), join(realTemplate, "profile")]) }])];
}

/**
 * Delete `<state>/blanket` (its real path) only in a state folder of this service; a link there is unlinked, its target
 * stays. What it found: nothing there, the folder deleted, a refused state folder, a delete that failed (each logged), or
 * no delete because `may` said no.
 */
export function deleteBlanket(state: string, uid: number, o: { log: (line: string) => void; name: string; platform?: NodeJS.Platform; may?: () => boolean }): "none" | "deleted" | "refused" | "failed" | "skipped" {
  const realState = realOf(state), realBlanket = join(realState, "blanket");
  if (kindAt(realBlanket) === "none") return "none";
  if (o.may && !o.may()) return "skipped";
  const why = stateFolderRefusal(realState, uid, o.platform);
  if (why !== null) { o.log(`${o.name}: the state folder is no state folder of the agent browser (${why}), so its blanket folder is not deleted`); return "refused"; }
  return removeBlanketFolder(realBlanket, o.log) ? "deleted" : "failed";
}

/**
 * The test of a repo profile's file in `state` (C12, the repo profiles: the stops): `<state>/profiles/<key>/<leaf>` for a
 * profile key, through the state folder as given or by its real path.
 */
export function profileFiles(state: string, leaf: "profile" | "xauth"): (path: string) => boolean {
  const roots = [...new Set([profilesDir(state), profilesDir(realOf(state))])].map((r) => r + sep);
  return (path) => roots.some((r) => {
    if (!path.startsWith(r)) return false;
    const parts = path.slice(r.length).split(sep);
    return parts.length === 2 && parts[1] === leaf && isProfileKey(parts[0]);
  });
}

/** `<state>/travel.noindex`, the serving box's folder of the travels (C12, the travel). */
export const TRAVEL_FOLDER = "travel.noindex";

/**
 * The test of a travel's profile in `state`: `<state>/travel.noindex/<travel key>/profile`, through the state folder as given
 * or by its real path. A link at `travel.noindex` or at a travel's folder is no folder of the service: no Chrome on it is
 * signalled.
 */
export function travelProfiles(state: string): (path: string) => boolean {
  const realRoot = join(realOf(state), TRAVEL_FOLDER);
  if (kindAt(realRoot) !== "folder") return () => false;
  const roots = [...new Set([join(state, TRAVEL_FOLDER), realRoot])].map((r) => r + sep);
  const folders = new Map<string, boolean>();
  const folder = (name: string) => { let ok = folders.get(name); if (ok === undefined) { ok = kindAt(join(realRoot, name)) === "folder"; folders.set(name, ok); } return ok; };
  return (path) => roots.some((r) => {
    if (!path.startsWith(r)) return false;
    const parts = path.slice(r.length).split(sep);
    return parts.length === 2 && parts[1] === "profile" && isTravelKey(parts[0]) && folder(parts[0]);
  });
}

/**
 * Delete `<state>/travel.noindex` with no link followed: a link or a file there is unlinked, a folder goes with each link
 * inside it as a link. Only in a real state folder of this user; else a line and no delete.
 */
export function deleteTravelFolder(state: string, uid: number, o: { log: (line: string) => void; name: string; may?: () => boolean }): "none" | "deleted" | "refused" | "failed" | "skipped" {
  const realState = realOf(state), root = join(realState, TRAVEL_FOLDER);
  const kind = kindAt(root);
  if (kind === "none") return "none";
  if (o.may && !o.may()) return "skipped";
  const why = ownFolderRefusal(realState, uid);
  if (why !== null) { o.log(`${o.name}: the state folder is no real folder of this user (${why}), so ${TRAVEL_FOLDER} is not deleted`); return "refused"; }
  try {
    if (kind === "folder") rmSync(root, { recursive: true }); else unlinkSync(root);
    return "deleted";
  } catch (e) {
    o.log(`${o.name}: ${TRAVEL_FOLDER} is not deleted (${errorKind(e)})`);
    return "failed";
  }
}

/**
 * The profiles of `state` whose O25 mark is there as a regular file: the unit's, then each repo profile's by its key. A
 * mark path that is no regular file is no mark here, so it gives no "could not be removed" line.
 */
export function markedProfiles(state: string, unitProfile: string): { who: string; mark: string; profile: string }[] {
  const isFile = (path: string) => { try { return lstatSync(path).isFile(); } catch { return false; } };
  const out = isFile(sessionsMark(state)) ? [{ who: "the unit's profile", mark: sessionsMark(state), profile: unitProfile }] : [];
  let names: string[] = [];
  try { names = readdirSync(state).sort(); } catch {}
  const head = "sessions-mark-", tail = ".json";
  for (const n of names) {
    const key = n.startsWith(head) && n.endsWith(tail) ? n.slice(head.length, -tail.length) : null;
    if (key !== null && isProfileKey(key) && sessionsMark(state, key) === join(state, n) && isFile(join(state, n))) out.push({ who: `the profile ${key}`, mark: join(state, n), profile: join(profilesDir(state), key, "profile") });
  }
  return out;
}

/** No path and no file name in a line. */
export function stopAllSessionsLine(r: SessionsClean, who: string): string | null {
  const name = "service stop --all";
  if (r.kind === "removed") return `${name}: the session files and the HTTP cache of ${who} are removed after a triggered job's tab (${r.files} file${r.files === 1 ? "" : "s"})`;
  if (r.kind === "failed") return `${name}: the session files and the HTTP cache of ${who} could not be removed (${r.code}); the mark stays, and the service's next start tries again`;
  if (r.kind === "busy") return `${name}: a process still runs on ${who} after the stop, so its session files and HTTP cache stay, and the mark too; the service's next start tries again`;
  return null;
}

/** Stop the unit; what got a signal, as [program, pid]: each Chrome root, then each Xvfb. */
export async function stopAll(d: StopAllDeps): Promise<[string, number][]> {
  const { procs, paths } = d;
  const s = stopper(d);
  const log = s.log;
  const stopped: [string, number][] = [];

  // Chrome: every process on the profile. Then the blanket Chrome on its own profile, and the Mac's set-up Chrome, the
  // same way (blanketProfiles: a link there is refused).
  const profiles: Files[] = [formsOf(paths.profile), ...blanketProfiles(paths.state, log, "service stop --all").map((b) => b.profile), profileFiles(paths.state, "profile"), travelProfiles(paths.state)];
  for (const profile of profiles) stopped.push(...await s.stopProfile(profile));
  // The blanket folder goes only in a state folder of this service; a link there is unlinked, its target stays.
  deleteBlanket(paths.state, procs.uid, { log, name: "service stop --all", platform: d.platform });
  deleteTravelFolder(paths.state, procs.uid, { log, name: "service stop --all" });

  // Xvfb: the record's (its display and the X auth file), then any other with the X auth file; a program named Xvfb only.
  const xauth = formsOf(paths.xauth);
  const authOf = (pid: number) => (procs.programIs(pid, "Xvfb") ? s.argFor(pid, "", xauth) : null);
  const xvfbs = new Map<number, string[]>();
  const r = readRecord(paths.unitFile);
  const rec = r.kind === "ok" ? r.record : {};
  const pid = intOf(rec.xvfb_pid), display = intOf(rec.display);
  const recAuth = pid !== null && display !== null ? authOf(pid) : null;
  if (recAuth !== null && procs.holds(pid!, [`:${display}`, recAuth])) xvfbs.set(pid!, [`:${display}`, recAuth]);
  for (const p of procs.pids()) { if (xvfbs.has(p)) continue; const a = authOf(p); if (a !== null) xvfbs.set(p, [a]); }
  const profileAuth = profileFiles(paths.state, "xauth");
  for (const p of procs.pids()) {
    if (xvfbs.has(p) || !procs.mine(p) || !procs.programIs(p, "Xvfb")) continue;
    const argv = procs.cmdline(p);
    const a = argv.find((v, i) => i > 0 && argv[i - 1] === "-auth" && isAbsolute(v) && (profileAuth(v) || profileAuth(realOf(v))));
    if (a !== undefined) xvfbs.set(p, ["-auth", a]);
  }
  if (xvfbs.size) {
    // Each Xvfb that got a signal (board ab-4wh.21): one that ended before its signal is not named, as a Chrome root.
    const sent = await s.stop(xvfbs, [...xvfbs.keys()], "Xvfb");
    stopped.push(...[...xvfbs.keys()].filter((p) => sent.has(p)).map((p): [string, number] => ["Xvfb", p]));
  }

  // C13's O25, last: a process list that throws (the Mac's strict reads) then skips no stop. A busy or failed removal keeps
  // exit 0: a non-zero exit makes agentwatch's switch-off say that the agent Chrome may still run, and its uninstall keep
  // the state folder.
  const marks = markedProfiles(paths.state, paths.profile);
  const refused = marks.length ? ownFolderRefusal(paths.state, procs.uid) : null;
  if (refused !== null) log(`service stop --all: the state folder is no real folder of this user (${refused}), so no session file or HTTP cache is removed, and the marks stay`);
  else {
    // cleanSessions checks the profile's argument as given only, and Chrome's lock; a Chrome on a link to the profile
    // counts through onProfile.
    for (const p of marks) {
      let r: SessionsClean;
      try { r = cleanSessions({ mark: p.mark, profile: p.profile, procs, running: s.onProfile(formsOf(p.profile)).size > 0 }); }
      catch (e) { r = { kind: "failed", code: errorKind(e) }; }
      const line = stopAllSessionsLine(r, p.who);
      if (line) log(line);
    }
  }
  return stopped;
}
