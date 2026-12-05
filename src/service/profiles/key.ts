// The key of a repo profile and its paths (C12, the repo profiles: the profile of a scope, the folder, the link; the
// per-repo profiles design, docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, section 4.2).

import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { SCOPE } from "../../relay/scopes.ts";
import { JOB_BOX } from "../jobs/kinds.ts";
import { wrapperPath } from "../link/manifest.ts";
import { listNameFor, normalizeRepo, NO_REPO, UNREAD_LIST } from "../lists/hosts.ts";
import { profilesDir } from "../unit/paths.ts";

export const JOBS = "jobs";
/** The longest socket path that a Unix socket takes on Linux and on the Mac. */
export const SOCKET_MAX = 103;

// stage1c.ts, jobListName: a job's list name is its scope `jobs/<kind>` with each "/" and "." as "_".
const JOB_LIST = `${JOB_BOX}_`;
const HASHED_LIST = /^r-[0-9a-f]{16}$/;

const repoListName = (name: string) => SCOPE.test(name) && (name.includes(".") || HASHED_LIST.test(name));

export function isProfileKey(key: unknown): key is string {
  return typeof key === "string" && (key === NO_REPO || key === JOBS || repoListName(key));
}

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
