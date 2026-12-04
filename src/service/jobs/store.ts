// C13, "The job store and the purge". Each file of the folder has mode 0600 from its creation, so every write is a new
// file and a rename (writeNew): never a write in place, and never a change of a mode.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CALLER_ID, secondsOf, type JobState, type ResultState } from "./vocab.ts";

export const STORE_FOLDER = "jobs.noindex";
export const NEVER_INDEX = ".metadata_never_index";
const APPROVALS = "approvals.json";
const KEY_FILE = "store.key";
const KEY_BYTES = 32;
const RECORD = /^(tj_[a-z2-7]{25}[aeimquy4])\.json$/;
const RESULT = /^(tj_[a-z2-7]{25}[aeimquy4])\.pdf$/;
const TEMP = /^\.tmp-[0-9a-f]{16}$/;

export const jobsFolderOf = (stateFolder: string) => join(stateFolder, STORE_FOLDER);

export type JobResult = { state: ResultState; bytes: number; sha256: string };
/** `params` holds the link: only while the job is queued or running (C13, the link). */
export type JobRecord = {
  v: 1; job_id: string; kind: string; caller_id: string; client_ref: string; state: JobState; code: string | null;
  created_at: string; expires_at: string; started_at: string | null; ended_at: string | null; purge_at: string | null;
  result: JobResult | null; params: Record<string, unknown> | null; digest: string | null;
};
/** `fingerprint` null: a refused New key stopped the old key, and the caller waits for the operator's act (C13, provenance). */
export type StoredCaller = { caller_id: string; fingerprint: string | null; job_kinds: string[] };
export type Approvals = {
  v: 1; enabled: boolean; kinds: { job_kind: string; on: boolean }[]; hold: boolean; callers: StoredCaller[];
  pauses: Record<string, { code: string; at: string }>;
};
export const NO_APPROVALS = (): Approvals => ({ v: 1, enabled: false, kinds: [], hold: false, callers: [], pauses: {} });

export type TimeMachine = { isExcluded(folder: string): Promise<boolean>; addExclusion(folder: string): Promise<void> };

/** `addexclusion` without `-p`: the sticky exclusion, which stays with the folder (C13). */
export function macTimeMachine(tmutil = "/usr/bin/tmutil"): TimeMachine {
  const run = (args: string[]) => new Promise<string>((resolve, reject) => {
    execFile(tmutil, args, { timeout: 30_000, encoding: "utf8" }, (e, out) => (e ? reject(new Error(`tmutil ${args[0]} failed (${(e as NodeJS.ErrnoException).code ?? e.message})`)) : resolve(out)));
  });
  return {
    isExcluded: async (folder) => {
      const out = await run(["isexcluded", folder]);
      if (/^\s*\[Excluded\]/m.test(out)) return true;
      if (/^\s*\[Included\]/m.test(out)) return false;
      throw new Error("tmutil isexcluded gave no answer that the service can read");
    },
    addExclusion: async (folder) => { await run(["addexclusion", folder]); },
  };
}

export type StoreFailure = { readonly failed: string; readonly excluded: boolean | null };

function writeNew(folder: string, name: string, data: string | Buffer): void {
  const tmp = join(folder, `.tmp-${randomBytes(8).toString("hex")}`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, join(folder, name));
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
const strOrNull = (x: unknown) => x === null || typeof x === "string";
const time = (x: unknown) => secondsOf(x) !== null;
const timeOrNull = (x: unknown) => x === null || time(x);
const STATES = ["queued", "running", "done", "failed", "cancelled", "expired"];
const RESULT_STATES = ["ready", "acknowledged", "purged", "deleted"];
function recordFits(r: unknown, id: string): r is JobRecord {
  return isObj(r) && r.v === 1 && r.job_id === id && typeof r.kind === "string" && typeof r.caller_id === "string" && typeof r.client_ref === "string"
    && STATES.includes(r.state) && strOrNull(r.code) && time(r.created_at) && time(r.expires_at)
    && timeOrNull(r.started_at) && timeOrNull(r.ended_at) && timeOrNull(r.purge_at) && (r.digest === null || (typeof r.digest === "string" && /^[0-9a-f]{64}$/.test(r.digest)))
    && (r.result === null || (isObj(r.result) && RESULT_STATES.includes(r.result.state) && Number.isSafeInteger(r.result.bytes) && typeof r.result.sha256 === "string"))
    && (r.params === null || isObj(r.params));
}
function approvalsFit(a: unknown): a is Approvals {
  return isObj(a) && a.v === 1 && typeof a.enabled === "boolean" && typeof a.hold === "boolean"
    && Array.isArray(a.kinds) && a.kinds.every((k: unknown) => isObj(k) && typeof k.job_kind === "string" && typeof k.on === "boolean")
    && Array.isArray(a.callers) && a.callers.every((c: unknown) => isObj(c) && typeof c.caller_id === "string" && CALLER_ID.test(c.caller_id)
      && (c.fingerprint === null || (typeof c.fingerprint === "string" && /^[0-9a-f]{64}$/.test(c.fingerprint))) && Array.isArray(c.job_kinds) && c.job_kinds.every((k: unknown) => typeof k === "string"))
    && isObj(a.pauses) && Object.values(a.pauses).every((p) => isObj(p) && typeof p.code === "string" && time(p.at));
}

export class JobStore {
  readonly folder: string;
  /** Null on a box with no Time Machine. */
  readonly excluded: boolean | null;
  readonly key: Buffer;
  readonly records: Map<string, JobRecord>;
  /** The mtime in milliseconds. */
  readonly unfit: Map<string, number>;
  private approvalsNow: Approvals;

  private constructor(o: { folder: string; excluded: boolean | null; key: Buffer; records: Map<string, JobRecord>; unfit: Map<string, number>; approvals: Approvals }) {
    this.folder = o.folder; this.excluded = o.excluded; this.key = o.key; this.records = o.records; this.unfit = o.unfit; this.approvalsNow = o.approvals;
  }

  /** Without `create` a missing folder gives null. */
  static async open(o: { stateFolder: string; create: boolean; timeMachine: TimeMachine | null; log: (line: string) => void }): Promise<JobStore | StoreFailure | null> {
    const folder = jobsFolderOf(o.stateFolder);
    const tm = o.timeMachine;
    let st: ReturnType<typeof lstatSync> | undefined;
    try { st = lstatSync(folder, { throwIfNoEntry: false }); } catch (e) { return { failed: `the folder ${folder} cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"})`, excluded: tm ? false : null }; }
    if (!st) {
      if (!o.create) return null;
      try {
        mkdirSync(o.stateFolder, { recursive: true, mode: 0o700 });
        mkdirSync(folder, { mode: 0o700 });
        chmodSync(folder, 0o700);
        writeNew(folder, NEVER_INDEX, "");
      } catch (e) { return { failed: `the folder ${folder} cannot be made (${(e as NodeJS.ErrnoException).code ?? "error"})`, excluded: tm ? false : null }; }
      if (tm) {
        try { await tm.addExclusion(folder); } catch (e) { return { failed: `its Time Machine exclusion cannot be added: ${(e as Error).message}`, excluded: false }; }
      }
      try { st = lstatSync(folder); } catch (e) { return { failed: `the folder ${folder} cannot be read (${(e as NodeJS.ErrnoException).code ?? "error"})`, excluded: false }; }
    }
    const uid = process.getuid?.() ?? -1;
    if (st.isSymbolicLink()) return { failed: `the folder ${folder} is a link`, excluded: tm ? false : null };
    if (!st.isDirectory()) return { failed: `${folder} is not a folder`, excluded: tm ? false : null };
    if (st.uid !== uid) return { failed: `the folder ${folder} has another owner`, excluded: tm ? false : null };
    if ((st.mode & 0o7777) !== 0o700) return { failed: `the folder ${folder} has the mode ${(st.mode & 0o7777).toString(8)}, not 700`, excluded: tm ? false : null };
    let excluded: boolean | null = null;
    if (tm) {
      try {
        excluded = await tm.isExcluded(folder);
        if (!excluded) { await tm.addExclusion(folder); excluded = await tm.isExcluded(folder); }
      } catch (e) { return { failed: `its Time Machine exclusion cannot be read or added: ${(e as Error).message}`, excluded: false }; }
      if (!excluded) return { failed: "its Time Machine exclusion does not hold after tmutil addexclusion", excluded: false };
    }
    try {
      if (!lstatSync(join(folder, NEVER_INDEX), { throwIfNoEntry: false })) writeNew(folder, NEVER_INDEX, "");
      const names = readdirSync(folder);
      // A read and a stat follow a link, and rmSync throws at a folder: only a regular file is the store's file.
      const entry = (n: string) => lstatSync(join(folder, n), { throwIfNoEntry: false });
      const drop = (n: string) => {
        const st = entry(n);
        if (st?.isFile()) rmSync(join(folder, n), { force: true });
        else if (st) o.log(`jobs: ${n} in the store's folder is not a file, so the store leaves it`);
      };
      for (const n of names) if (TEMP.test(n)) drop(n);
      let key: Buffer;
      const keyAt = join(folder, KEY_FILE), keyEntry = entry(KEY_FILE);
      if (keyEntry && !keyEntry.isFile()) return { failed: "the store's key file is not a file", excluded };
      if (keyEntry) key = readFileSync(keyAt);
      else { key = randomBytes(KEY_BYTES); writeNew(folder, KEY_FILE, key); }
      if (key.length !== KEY_BYTES) return { failed: "the store's key file is not valid", excluded };
      let approvals = NO_APPROVALS();
      const approvalsEntry = entry(APPROVALS);
      if (approvalsEntry && !approvalsEntry.isFile()) return { failed: "the store's approvals file is not a file", excluded };
      if (approvalsEntry) {
        const a: unknown = JSON.parse(readFileSync(join(folder, APPROVALS), "utf8"));
        if (!approvalsFit(a)) return { failed: "the store's approvals file is not valid", excluded };
        approvals = a;
      }
      const records = new Map<string, JobRecord>(), unfit = new Map<string, number>();
      for (const n of names) {
        const m = RECORD.exec(n);
        if (!m) continue;
        const at = join(folder, n);
        const file = entry(n);
        if (!file) continue;
        let r: unknown = null;
        if (file.isFile()) { try { r = JSON.parse(readFileSync(at, "utf8")); } catch { r = null; } }
        if (recordFits(r, m[1])) { records.set(m[1], r); continue; }
        unfit.set(m[1], file.mtimeMs);
        o.log(`jobs: the record of the job ${m[1]} cannot be read, so the store skips it`);
      }
      // A result file whose record does not hold it (a stop between the file's write and the record's) goes.
      for (const n of names) {
        const m = RESULT.exec(n);
        if (m && records.get(m[1])?.result?.state !== "ready") drop(n);
      }
      return new JobStore({ folder, excluded, key, records, unfit, approvals });
    } catch (e) {
      return { failed: `the store cannot be read (${(e as NodeJS.ErrnoException).code ?? (e as Error).name})`, excluded };
    }
  }

  get approvals(): Approvals { return this.approvalsNow; }

  setApprovals(a: Approvals): void {
    writeNew(this.folder, APPROVALS, JSON.stringify(a));
    this.approvalsNow = a;
  }

  /** The record in memory changes only after the write: an answer never gives a state that the store does not hold. */
  put(r: JobRecord): void {
    writeNew(this.folder, `${r.job_id}.json`, JSON.stringify(r));
    this.records.set(r.job_id, r);
  }

  drop(id: string): void {
    unlinkSync(join(this.folder, `${id}.json`));
    this.records.delete(id);
  }

  putFile(id: string, bytes: Buffer): void { writeNew(this.folder, `${id}.pdf`, bytes); }

  file(id: string): Buffer | null {
    try { return readFileSync(join(this.folder, `${id}.pdf`)); } catch { return null; }
  }

  dropFile(id: string): void { rmSync(join(this.folder, `${id}.pdf`), { force: true }); }

  dropUnfit(id: string): void {
    rmSync(join(this.folder, `${id}.json`), { force: true });
    this.unfit.delete(id);
  }

}
