// The key of a repo profile and its paths (C12, the repo profiles: the profile of a scope, the folder, the link; the
// per-repo profiles design, docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, section 4.2).

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { SCOPE } from "../../relay/scopes.ts";
import { JOB_BOX } from "../jobs/kinds.ts";
import { wrapperPath } from "../link/manifest.ts";
import { listNameFor, normalizeRepo, NO_REPO, UNREAD_LIST } from "../lists/hosts.ts";
import { profilesDir } from "../unit/paths.ts";
import { PROGRAM_KEY } from "../programs/item.ts";

export const JOBS = "jobs";
/** The longest socket path that a Unix socket takes on Linux and on the Mac. */
export const SOCKET_MAX = 103;

// stage1c.ts, jobListName: a job's list name is its scope `jobs/<kind>` with each "/" and "." as "_".
const JOB_LIST = `${JOB_BOX}_`;
const HASHED_LIST = /^r-[0-9a-f]{16}$/;

const repoListName = (name: string) => SCOPE.test(name) && (name.includes(".") || HASHED_LIST.test(name));

/** C12, the programs: a program's key (`prog-` and 16 lowercase hex digits) is its profile's key; no list name of a repo takes one. */
export const isProgramKey = (key: unknown): key is string => typeof key === "string" && PROGRAM_KEY.test(key);

export function isProfileKey(key: unknown): key is string {
  return typeof key === "string" && (key === NO_REPO || key === JOBS || repoListName(key) || isProgramKey(key));
}

/**
 * A repo profile whose key is the list name of its scopes (`no-repo` or a repo's list): its scopes and its address proxy
 * take that list's addresses (C12, the scopes that get addresses). The jobs profile, a program's and a travel's never do.
 */
export const listKey = (key: string): boolean => key === NO_REPO || repoListName(key);

/**
 * A profile whose link gets the shape of stage 1c (C12, the jobs profile and the programs): its scopes with their own
 * lists, `default` null and no "*" scope, so a receiver without `repo_scopes` serves it.
 */
export const listShaped = (key: string): boolean => key === JOBS || isProgramKey(key);

/**
 * `list` is the list that the scope book gives the row (scopes.ts, listOfRow). `remote`: a remote item of set_sessions,
 * which names a list of its own (also `no-repo` or a job's list name) and has no profile. A job's row is no remote item.
 */
export function profileKey(row: { repo: string | null; list: string; remote: boolean }): string | null {
  if (row.remote || row.list === UNREAD_LIST) return null;
  if (row.list === NO_REPO) return NO_REPO;
  if (row.repo === null) return row.list.startsWith(JOB_LIST) ? JOBS : null;
  return repoListName(row.list) && listNameFor(normalizeRepo(row.repo)) === row.list ? row.list : null;
}

export type ProfilePaths = { dir: string; profile: string; home: string; wrapper: string; socket: string; xauth: string };

export function profilePaths(state: string, key: string, linkSocket: string): ProfilePaths {
  if (!isProfileKey(key)) throw new Error("not a profile key");
  const dir = join(profilesDir(state), key), run = dirname(linkSocket);
  let socket = join(run, `link-${key}.sock`);
  if (Buffer.byteLength(socket) > SOCKET_MAX) socket = join(run, `link-${createHash("sha256").update(key).digest("hex").slice(0, 16)}.sock`);
  return { dir, profile: join(dir, "profile"), home: join(dir, "home"), wrapper: `${wrapperPath(state)}-${key}`, socket, xauth: join(dir, "xauth") };
}
