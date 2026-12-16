// C12, the hosts that leave a program (the session cookies across a stop): `<state>/profiles/<key>/program-hosts.json`
// holds the item's hosts that the service applied last, hosts only, never a cookie. The part (part.ts) compares it with
// the item of the last set_sessions and sends the dropped hosts to the receiver's cookies_remove (C4).

import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { errorKind } from "../lists/files.ts";
import { covers, hostOrNull } from "../lists/hosts.ts";

export const PROGRAM_HOSTS_FILE = "program-hosts.json";

export type ProgramHostsFile = {
  /** The file's hosts, [] with no file; or why the file cannot be read or is not `{"hosts":[...]}`. */
  read(): { hosts: string[] } | { error: string };
  /** Replaces the file whole (mode 0600, then a rename), only in a folder that is there: it never makes the profile's folder. */
  write(hosts: readonly string[]): void;
};

export function programHostsFile(dir: string): ProgramHostsFile {
  const file = join(dir, PROGRAM_HOSTS_FILE);
  return {
    read: () => {
      let raw: string;
      try { raw = readFileSync(file, "utf8"); }
      catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? { hosts: [] } : { error: errorKind(e) }; }
      try {
        const v = JSON.parse(raw);
        if (v !== null && typeof v === "object" && Array.isArray(v.hosts) && v.hosts.every((h: unknown) => typeof h === "string" && hostOrNull(h) === h)) return { hosts: [...v.hosts] };
      } catch {}
      return { error: "not {\"hosts\":[...]} of hosts" };
    },
    write: (hosts) => {
      // No mkdir: a removal that still waits when program_remove deletes the folder must not make it again.
      const tmp = join(dir, `.${PROGRAM_HOSTS_FILE}.${randomBytes(6).toString("hex")}.tmp`);
      const fd = openSync(tmp, "wx", 0o600);
      try {
        try { writeSync(fd, `${JSON.stringify({ hosts: [...hosts] }, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(tmp, file);
      } catch (e) { rmSync(tmp, { force: true }); throw e; }
    },
  };
}

/** The hosts of `had` that no host of `now` covers (a host covers itself and each host under it, C5). */
export const droppedHosts = (had: readonly string[], now: readonly string[]): string[] => had.filter((h) => !now.some((n) => covers(n, h)));
