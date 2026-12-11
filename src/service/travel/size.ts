// The size count of each repo profile (the travel's Task 2): counts and byte sizes only, so the travel's limits can
// follow real sizes. Cookies are read in place (cookie-guard.ts), every size by lstat; no link is followed and no
// line holds a host, an origin, a cookie name or value, or a path.

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { cookieFile, readCookieFile } from "../signin/cookie-guard.ts";
import { isProfileKey } from "../profiles/key.ts";
import { profilesDir } from "../unit/paths.ts";
import { lockPid } from "../unit/sessions.ts";

/** The state folder is no real folder, or holds no real `profiles` folder: a wrong `--state-folder`, never an empty result. */
export class NoProfilesFolder extends Error {
  constructor() { super("the state folder has no profiles folder"); }
}

export type ProfileSize = {
  key: string; running: boolean;
  cookies: number | null; cookie_sites: number | null; cookie_bytes: number | null;
  local_storage_bytes: number; idb_origins: number; idb_bytes: number; idb_over_8mib: number; idb_largest: number;
};

const MIB = 1024 * 1024;

const defaultLive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

/** The bytes of the regular files under `dir`, by lstat; a link, an unreadable entry and a special file count 0. */
function treeBytes(dir: string): number {
  let total = 0;
  let names: string[];
  try { if (!lstatSync(dir).isDirectory()) return 0; names = readdirSync(dir); } catch { return 0; }
  for (const n of names) {
    const p = join(dir, n);
    try {
      const st = lstatSync(p);
      if (st.isFile()) total += st.size;
      else if (st.isDirectory()) total += treeBytes(p);
    } catch {}
  }
  return total;
}

/** True for a real folder by lstat; false for a link, a missing path or a file. */
const realDir = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return false; } };

export function profileSize(state: string, key: string, o: { live?: (pid: number) => boolean } = {}): ProfileSize {
  const folder = join(profilesDir(state), key);
  const profile = join(folder, "profile");
  const out: ProfileSize = { key, running: false, cookies: null, cookie_sites: null, cookie_bytes: null, local_storage_bytes: 0, idb_origins: 0, idb_bytes: 0, idb_over_8mib: 0, idb_largest: 0 };
  if (!realDir(folder) || !realDir(profile)) return out;
  const pid = lockPid(profile);
  // An unreadable lock counts as running: no cookie read then.
  out.running = pid !== null && (typeof pid !== "number" || (o.live ?? defaultLive)(pid));
  const dflt = join(profile, "Default");
  if (!realDir(dflt)) return out;
  out.local_storage_bytes = treeBytes(join(dflt, "Local Storage", "leveldb"));
  const idb = join(dflt, "IndexedDB");
  if (realDir(idb)) {
    let names: string[] = [];
    try { names = readdirSync(idb); } catch {}
    for (const n of names) {
      const p = join(idb, n);
      let isDir = false;
      try { isDir = lstatSync(p).isDirectory(); } catch {}
      if (!isDir) continue;
      const b = treeBytes(p);
      out.idb_origins++;
      out.idb_bytes += b;
      if (b > 8 * MIB) out.idb_over_8mib++;
      out.idb_largest = Math.max(out.idb_largest, b);
    }
  }
  if (out.running) return out;
  const file = cookieFile(profile);
  let isFile = false;
  try { isFile = lstatSync(file).isFile(); } catch {}
  if (!isFile) return out;
  const r = readCookieFile(file, process.getBuiltinModule("node:sqlite") ?? null, (db) => {
    const row = db.prepare("SELECT COUNT(*) AS n, COUNT(DISTINCT host_key) AS s, SUM(length(CAST(host_key AS BLOB)) + length(CAST(name AS BLOB)) + length(CAST(value AS BLOB)) + length(encrypted_value) + length(CAST(path AS BLOB))) AS b FROM cookies").get() as { n: unknown; s: unknown; b: unknown };
    return { n: Number(row.n), s: Number(row.s), b: row.b === null ? 0 : Number(row.b) };
  });
  if (r.ok) { out.cookies = r.value.n; out.cookie_sites = r.value.s; out.cookie_bytes = r.value.b; }
  return out;
}

/** A JSON line for each profile key in key order, then the totals. */
export function sizeLines(state: string): string[] {
  if (!realDir(state) || !realDir(profilesDir(state))) throw new NoProfilesFolder();
  let names: string[] = [];
  try { names = readdirSync(profilesDir(state)); } catch {}
  const sizes: ProfileSize[] = [];
  for (const k of names.filter(isProfileKey).sort()) {
    try { if (!lstatSync(join(profilesDir(state), k)).isDirectory()) continue; } catch { continue; }
    sizes.push(profileSize(state, k));
  }
  let cookies = 0, bytes = 0, over = 0;
  for (const s of sizes) {
    cookies += s.cookies ?? 0;
    const b = (s.cookie_bytes ?? 0) + s.local_storage_bytes + s.idb_bytes;
    bytes += b;
    if (b > 64 * MIB) over++;
  }
  return [...sizes.map((s) => JSON.stringify(s)), JSON.stringify({ profiles: sizes.length, cookies, bytes, over_64mib: over })];
}
