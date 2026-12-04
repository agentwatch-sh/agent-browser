// type_secret's file of the watched tabs in the service's state folder (contract C11, type_secret, the limits: a
// restart). It never holds a value, a credential's name or a part of a secret.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { isAnyScope } from "../../relay/scopes.ts";
import type { WatchedTab, WatchFile } from "../../relay/secret-hide.ts";
import { readRecord, writeJsonDurable } from "../unit/record.ts";

export const TYPE_SECRET_TABS = "type-secret-tabs.json";
const MAX_TABS = 1000;
const MAX_TARGET_CHARS = 256;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The entries of a record, or null for a wrong shape. */
export function watchedTabsOf(record: Record<string, unknown>): WatchedTab[] | null {
  if (record.v !== 1 || !Array.isArray(record.tabs) || record.tabs.length > MAX_TABS) return null;
  const out: WatchedTab[] = [];
  for (const x of record.tabs as unknown[]) {
    if (x === null || typeof x !== "object" || Array.isArray(x)) return null;
    const e = x as Record<string, unknown>;
    if (Object.keys(e).sort().join() !== "at,scope,tab,target") return null;
    if (typeof e.tab !== "number" || !Number.isSafeInteger(e.tab) || e.tab < 0 || out.some((y) => y.tab === e.tab)) return null;
    if (!(e.target === null || (typeof e.target === "string" && e.target.length > 0 && e.target.length <= MAX_TARGET_CHARS))) return null;
    if (!isAnyScope(e.scope) || typeof e.at !== "string" || !ISO.test(e.at) || Number.isNaN(Date.parse(e.at))) return null;
    out.push({ tab: e.tab, target: e.target as string | null, scope: e.scope, at: e.at });
  }
  return out;
}

export class TypeSecretTabs implements WatchFile {
  readonly path: string;

  constructor(stateFolder: string) { this.path = join(stateFolder, TYPE_SECRET_TABS); }

  take(): WatchedTab[] | { why: string; removal: string | null } | null {
    const r = readRecord(this.path);
    if (r.kind === "none") return null;
    const tabs = r.kind === "ok" ? watchedTabsOf(r.record) : null;
    if (tabs) return tabs;
    const why = r.kind === "unreadable" ? r.why : "it has a wrong shape";
    try { rmSync(this.path, { force: true }); } catch (e) { return { why, removal: (e as NodeJS.ErrnoException).code ?? "error" }; }
    return { why, removal: null };
  }

  save(tabs: readonly WatchedTab[]): void {
    if (!tabs.length) { rmSync(this.path, { force: true }); return; }
    writeJsonDurable(this.path, { v: 1, tabs: tabs.map((e) => ({ tab: e.tab, target: e.target, scope: e.scope, at: e.at })) });
  }
}
