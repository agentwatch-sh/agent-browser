// C12, the hosts that leave a program (the session cookies across a stop): `<state>/profiles/<key>/program-hosts.json`
// holds the item's hosts that the service applied last, hosts only, never a cookie. The part (part.ts) compares it with
// the item of the last set_sessions and sends the dropped hosts to the receiver's cookies_remove (C4).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { errorKind, writeJson } from "../lists/files.ts";
import { covers, hostOrNull } from "../lists/hosts.ts";

export const PROGRAM_HOSTS_FILE = "program-hosts.json";

export type ProgramHostsFile = {
  /** The file's hosts, [] with no file; or why the file cannot be read or is not `{"hosts":[...]}`. */
  read(): { hosts: string[] } | { error: string };
  /** Replaces the file whole (mode 0600, writeJson). */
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
    write: (hosts) => writeJson(file, { hosts: [...hosts] }),
  };
}

/** The hosts of `had` that no host of `now` covers (a host covers itself and each host under it, C5). */
export const droppedHosts = (had: readonly string[], now: readonly string[]): string[] => had.filter((h) => !now.some((n) => covers(n, h)));

/**
 * The dropped hosts that cookies_remove may take: cookies_remove takes each cookie of a host and of each host under it,
 * so a dropped host with a host of `now` under it would take that host's cookies too.
 */
export const removableHosts = (dropped: readonly string[], now: readonly string[]): string[] => dropped.filter((d) => !now.some((n) => covers(d, n)));
