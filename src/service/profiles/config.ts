// The repo profiles' keys of C12's `config` (C12, the repo profiles: the switch, the seed's hosts): `max_profiles` and
// `seed_hosts`, read as data. The service (wiring.ts) and the fake (fake.ts) read them by the same rules.

import { normalizeEntry, SCOPE } from "../../relay/scopes.ts";
import { NO_REPO } from "../lists/hosts.ts";
import { isProgramKey, JOBS } from "./key.ts";

export const MAX_PROFILES_MIN = 1;
export const MAX_PROFILES_MAX = 64;
export const SEED_HOSTS_MAX = 64;

/** C12, the switch: the cap after a config (null: the shared profile); another value keeps the cap that the service has. */
export function capAfter(cap: number | null, cfg: Record<string, unknown>): number | null {
  if (!Object.hasOwn(cfg, "max_profiles") || cfg.max_profiles === null) return null;
  const n = cfg.max_profiles;
  return typeof n === "number" && Number.isInteger(n) && n >= MAX_PROFILES_MIN && n <= MAX_PROFILES_MAX ? n : cap;
}

/** C12, the grant: a key of a grant, a repo's list name (it holds a ".", or it is r- and 16 hex digits) or no-repo. */
export const grantKey = (k: unknown): k is string => typeof k === "string" && SCOPE.test(k) && (k === NO_REPO || k.includes(".") || /^r-[0-9a-f]{16}$/.test(k));

/**
 * C12, the seed's hosts: the entries of a config's `seed_hosts` (a profile's key, 1 to 64 hosts of a list entry's form,
 * each once). `bad` gets each key whose entry names no host for a fault of the key or its value (never a host).
 */
export function seedHostsAfter(cfg: Record<string, unknown>, bad?: (key: string) => void): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const v = cfg.seed_hosts;
  if (v === null || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, hs] of Object.entries(v)) {
    // C12, the programs: a key of seed_hosts can be a program's key.
    const fits = (grantKey(k) || k === JOBS || isProgramKey(k)) && Array.isArray(hs) && hs.length >= 1 && hs.length <= SEED_HOSTS_MAX
      && hs.every((h) => typeof h === "string" && normalizeEntry(h) === h) && new Set(hs).size === hs.length;
    if (fits) out.set(k, [...(hs as string[])]);
    else bad?.(k);
  }
  return out;
}
