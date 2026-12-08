// C13's O25, the one-time erase: the download items that triggered jobs left in a profile's default context before the
// job window (the job window design, section 6, D5). At its first `ready` of a Chrome whose receiver has the feature
// `job`, the service erases each item that started in the time of a job of its store, whose `referrer` host is on that
// job's kind's sites and whose file is gone (the search's `exists` false: an agent's own item with its file stays), by
// C10's `downloads.erase`. Its log line holds the count only, never a URL or a file name. The profile's name in
// <state>/jobs-items-erased records that it ran.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { covers } from "../../relay/scopes.ts";
import type { ErasableJob } from "./kinds.ts";

export const ERASED_FILE = "jobs-items-erased";
/** The name of the shared agent profile in ERASED_FILE (a repo profile's is its key, `jobs`). */
export const SHARED_PROFILE = "shared";

export type BridgeCall = <T = any>(op: string, args?: unknown[], o?: { wait?: number }) => Promise<T>;

const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);

/**
 * Chrome's `exists` comes from its file check, which runs at most every 10 s and is not kept over a restart, so a
 * search at a Chrome's first ready can still say true for a file that is gone: the erase decides on a second search.
 */
export const RECHECK_MS = 11_000;
/** The runs (one for each link) while an item still has its file, before the erase records itself. */
export const ERASE_TRIES = 3;

/**
 * The items that Chrome erased, and the candidates whose file is still there (`kept`). A search that fails throws; an
 * erase that the receiver refuses is skipped.
 */
export async function eraseLeftItems(call: BridgeCall, jobs: readonly ErasableJob[], o: { sleep?: (ms: number) => Promise<void>; recheckMs?: number } = {}): Promise<{ erased: number; kept: number }> {
  const search = async (): Promise<Map<number, Record<string, any>>> => {
    const found = new Map<number, Record<string, any>>();
    for (const j of jobs) {
      // The store's times are whole seconds: an item of the job's last second starts before ended_at plus 1 s.
      const from = Date.parse(j.started_at), to = Date.parse(j.ended_at) + 1000;
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
      const items = await call<unknown>("downloads.search", [{ startedAfter: new Date(from - 1).toISOString(), startedBefore: new Date(to).toISOString() }]);
      if (!Array.isArray(items)) throw new Error("the search gave no list");
      for (const i of items) {
        if (!isObj(i) || !Number.isSafeInteger(i.id) || i.incognito === true || i.state === "in_progress") continue;
        const t = typeof i.startTime === "string" ? Date.parse(i.startTime) : NaN;
        if (!(t >= from && t < to)) continue;
        let host: string | null = null;
        try { host = new URL(String(i.referrer)).hostname; } catch { host = null; }
        if (host && covers(j.sites, host)) found.set(i.id, i);
      }
    }
    return found;
  };
  const first = await search();
  if (first.size === 0) return { erased: 0, kept: 0 };
  await (o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(o.recheckMs ?? RECHECK_MS);
  const second = await search();
  let erased = 0, kept = 0;
  for (const id of first.keys()) {
    const i = second.get(id);
    if (!i) continue;
    if (i.exists !== false) { kept++; continue; }
    const done = await call<unknown>("downloads.erase", [id]).catch(() => null);
    if (Array.isArray(done)) erased += done.filter((x) => x === id).length;
  }
  return { erased, kept };
}

/**
 * The one-time erase of one profile: once for each profile, tried again on a later link when a search failed or an
 * item still had its file (at most `tries` runs for that).
 */
export class OneTimeErase {
  private running = false;
  private triedLink: number | null = null;
  private done: boolean | null = null;
  private keptRuns = 0;
  private readonly o: { state: string; profile: string; log: (line: string) => void; sleep?: (ms: number) => Promise<void>; tries?: number };

  constructor(o: { state: string; profile: string; log: (line: string) => void; sleep?: (ms: number) => Promise<void>; tries?: number }) { this.o = o; }

  private get file(): string { return join(this.o.state, ERASED_FILE); }

  /** The profile's name is in the file: the erase ran. A file that cannot be read counts as not run. */
  ran(): boolean {
    if (this.done !== null) return this.done;
    let text = "";
    try { text = readFileSync(this.file, "utf8"); } catch { text = ""; }
    this.done = text.split("\n").includes(this.o.profile);
    return this.done;
  }

  /** At most one run for each link of the Chrome (`link`), and none once the file names the profile. */
  run(o: { link: number; call: BridgeCall; jobs: readonly ErasableJob[] }): void {
    if (this.running || this.triedLink === o.link || this.ran()) return;
    this.running = true;
    this.triedLink = o.link;
    const tries = this.o.tries ?? ERASE_TRIES;
    void eraseLeftItems(o.call, o.jobs, this.o.sleep ? { sleep: this.o.sleep } : {}).then(({ erased, kept }) => {
      const line = `jobs: the one-time erase of the profile ${this.o.profile} erased ${erased} download item(s) of earlier triggered jobs`;
      if (kept > 0 && ++this.keptRuns < tries) { this.o.log(`${line}; ${kept} item(s) still have their file, so it runs again at the next link`); return; }
      this.o.log(kept > 0 ? `${line}; ${kept} item(s) still have their file after ${tries} runs, and they stay` : line);
      try {
        appendFileSync(this.file, `${this.o.profile}\n`, { mode: 0o600 });
        this.done = true;
      } catch (e) { this.o.log(`jobs: the one-time erase of the profile ${this.o.profile} cannot record that it ran (${(e as NodeJS.ErrnoException).code ?? (e as Error).name}); it runs again at the next link`); }
    }, (e: unknown) => {
      this.o.log(`jobs: the one-time erase of the profile ${this.o.profile} did not run (${(e as Error).message === "the search gave no list" ? "the search gave no list" : "a search failed"}); it runs again at the next link`);
    }).finally(() => { this.running = false; });
  }
}
