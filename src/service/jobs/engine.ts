// Contract C13: the calls after the service's checks (http.ts), the queue, the runs, the expiry, the purge, the restart
// rule, and the additions to C12. The approvals live in the store, never in memory only: a snapshot of the daemon at a
// connect must widen nothing that the operator did not approve (C13, provenance of the additions).

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ERR, type Answer, type By, type Req } from "../control.ts";
import { canonicalJson } from "./json.ts";
import { jobScope, kindRegistry, type JobBrowser, type KindDef, type ScriptOutcome } from "./kinds.ts";
import { boxGates, queueOrder, queueView, type QueueFacts, type Wait } from "./queue.ts";
import type { Approvals, JobRecord, JobStore, StoreFailure, StoredCaller } from "./store.ts";
import {
  CLIENT_REF, codeMessage, iso, KIND_FORM, LIMITS, OPEN, PAUSED_ON_BOX, PURGE_EVERY_MS, secondsOf, STOP_CODES,
  badRequestText, invalidParamsText, type ErrorCode, type FailureCode,
} from "./vocab.ts";

export type Reply =
  | { readonly t: "json"; readonly status: 200 | 202; readonly value: unknown; readonly location?: string }
  | { readonly t: "error"; readonly code: ErrorCode; readonly message?: string }
  | { readonly t: "file"; readonly bytes: Buffer; readonly sha256: string; readonly filename: string; readonly contentType: string }
  | { readonly t: "none" };
const error = (code: ErrorCode, message?: string): Reply => (message === undefined ? { t: "error", code } : { t: "error", code, message });
const bad = (what: string) => error("bad_request", badRequestText(what));

/** Not `ok`: the daemon keeps an operator act that got no `ok` and replays it at the next connect (C13, the replay). */
export const STORE_CLOSED = "the job store is closed";
export const NO_SUCH_JOB = "no such job";
export const JOB_RUNS = "the job runs";
export const NO_RESULT = "the job has no result";
export const READ_TEXTS = {
  ready: { agent_text: "Triggered jobs are ready.", operator_text: "Triggered jobs are ready." },
  starting: {
    agent_text: "Triggered jobs are not ready yet: the service waits for the daemon's first callers, kinds and gates.",
    operator_text: "Triggered jobs are not ready yet: the service waits for the daemon's first callers, kinds and gates.",
  },
} as const;
const closedTexts = (why: string) => ({
  agent_text: `Triggered jobs are closed: ${why}.`,
  operator_text: `Triggered jobs are closed: ${why}. The jobs path answers 503 until a start of the service finds the job store in order.`,
});

/** A caller's own field name goes in a message only when it is a plain name: a message holds no link and no handle (C13). */
const plain = (k: string) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(k);

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
export function newJobId(bytes: Buffer = randomBytes(16)): string {
  let out = "", acc = 0, n = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b; n += 8;
    while (n >= 5) { out += B32[(acc >>> (n - 5)) & 31]; n -= 5; }
  }
  if (n > 0) out += B32[(acc << (5 - n)) & 31];
  return `tj_${out}`;
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const PDF_HEAD = Buffer.from("%PDF-");

export type EngineOptions = {
  store: JobStore | StoreFailure;
  /** `--triggered-jobs`. */
  flag: boolean;
  log: (line: string) => void;
  /** Milliseconds. */
  clock?: () => number;
  /** Must reject at the signal's abort: the end of a job at `job_s` and at the service's stop waits on it. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  newJobId?: () => string;
  browser?: JobBrowser;
  /** C13, the gates' age: no open control connection holds each start. */
  connected?: () => boolean;
  kinds?: ReadonlyMap<string, KindDef>;
  /** C13, the fake: it starts no job by the clock. */
  autoStart?: boolean;
  /** Tests only. */
  storeSizes?: () => { bytes: number; reserved: number } | null;
};

const realSleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) { reject(new Error("aborted")); return; }
  const t = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(t); reject(new Error("aborted")); };
  signal.addEventListener("abort", stop, { once: true });
});

const NO_BROWSER: JobBrowser = { ready: () => false, start: async () => "the service has no agent browser for jobs" };

export class JobEngine {
  readonly flag: boolean;
  readonly kinds: ReadonlyMap<string, KindDef>;
  private readonly store: JobStore | null;
  private readonly failure: StoreFailure | null;
  private readonly log: (line: string) => void;
  private readonly clock: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly makeId: () => string;
  private readonly browser: JobBrowser;
  private readonly connected: () => boolean;
  private readonly autoStart: boolean;
  private readonly sizes: (() => { bytes: number; reserved: number } | null) | undefined;
  /** C13, the service's checks 2 and 4: since this start, applied or refused as a widening. */
  readonly seen = { kinds: false, callers: false, gates: false };
  private gates: { quiet_until: number | null; battery: boolean; at: number } | null = null;
  /** C13: never stored; the next config with `enabled` true ends it. */
  private browserOff = false;
  private starting: string | null = null;
  private active: { job_id: string; ac: AbortController } | null = null;
  private readonly lastUse = new Map<string, number>();
  private emitter: (ev: Record<string, unknown>) => void = () => {};
  private timers: ReturnType<typeof setInterval>[] = [];
  private readonly purgeFailed = new Set<string>();
  private stopped = false;

  constructor(o: EngineOptions) {
    this.flag = o.flag;
    this.store = "failed" in o.store ? null : o.store;
    this.failure = "failed" in o.store ? o.store : null;
    this.log = o.log;
    this.clock = o.clock ?? Date.now;
    this.sleep = o.sleep ?? realSleep;
    this.makeId = o.newJobId ?? (() => newJobId());
    this.browser = o.browser ?? NO_BROWSER;
    this.connected = o.connected ?? (() => false);
    this.kinds = o.kinds ?? kindRegistry();
    this.autoStart = o.autoStart ?? true;
    this.sizes = o.storeSizes;
    if (this.failure) this.log(`jobs: the job store is closed: ${this.failure.failed}`);
    if (this.store) this.startRule();
  }

  /** C13, the pause, the hold and the stop; the job store and the purge. */
  private startRule(): void {
    const now = this.now();
    for (const r of [...this.store!.records.values()]) {
      if (r.state === "running") this.end(r, { state: "failed", code: "browser_error" }, now);
      else if (r.state === "queued" && !this.flag) this.end(r, { state: "cancelled", code: "kind_off" }, now);
    }
    this.sweep(now);
  }

  /** C13: the purge also runs with no flag, so a removed flag keeps no file past its purge_at. */
  begin(): void {
    if (this.timers.length || this.stopped || !this.store) return;
    const purge = setInterval(() => { try { this.sweep(this.now()); } catch (e) { this.log(`jobs: the purge failed (${(e as Error).name})`); } }, PURGE_EVERY_MS);
    purge.unref();
    this.timers.push(purge);
    if (this.flag && this.autoStart) {
      const tick = setInterval(() => this.tick(), 1000);
      tick.unref();
      this.timers.push(tick);
    }
  }

  /** A job that runs stays `running` in the store: the next start ends it (startRule). */
  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.active?.ac.abort();
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emitter = emit; }

  get storeOpen(): boolean { return this.store !== null; }
  get enabled(): boolean { return this.store?.approvals.enabled ?? false; }

  private now(): number { return Math.floor(this.clock() / 1000); }
  private get approvals(): Approvals { return this.store!.approvals; }
  private records(): JobRecord[] { return [...this.store!.records.values()]; }
  private kindOn(kind: string): boolean { return this.approvals.kinds.some((k) => k.job_kind === kind && k.on); }
  private paused(kind: string): { code: string; at: string } | null { return Object.hasOwn(this.approvals.pauses, kind) ? this.approvals.pauses[kind] : null; }

  // ---------------------------------------------------------------- the queue

  private facts(now: number): QueueFacts {
    const a = this.approvals, g = this.gates;
    const quiet = g !== null && g.quiet_until !== null && g.quiet_until > now;
    return {
      now, running: this.records().some((r) => r.state === "running"), starting: this.starting,
      paused: (k) => Object.hasOwn(a.pauses, k),
      gates: {
        operator_hold: a.hold, browser_off: this.browserOff,
        gates_unknown: !this.connected() || g === null || now - g.at > LIMITS.gates_max_age_s,
        battery: g?.battery === true, quiet_window: quiet,
      },
      quiet_until: quiet ? g!.quiet_until : null,
    };
  }

  private view(now: number, facts = this.facts(now)): Map<string, Wait> {
    const queued = this.records().filter((r) => r.state === "queued").map((r) => ({ job_id: r.job_id, kind: r.kind, created_at: secondsOf(r.created_at)! }));
    return queueView(queued, facts);
  }

  /** At each call, each op and each tick: at purge_at a job is gone, and its client_ref is free (C13). */
  private sweep(now: number): void {
    if (!this.store) return;
    for (const r of this.records()) {
      if (r.state === "queued" && secondsOf(r.expires_at)! <= now) this.end(r, { state: "expired", code: "expired" }, secondsOf(r.expires_at)!);
    }
    for (const r of this.records()) {
      if (r.purge_at === null || secondsOf(r.purge_at)! > now) continue;
      try {
        this.store.dropFile(r.job_id);
        this.store.drop(r.job_id);
        this.purgeFailed.delete(r.job_id);
        this.log(`jobs: job ${r.job_id} (${r.kind}) purged at its purge_at ${r.purge_at}`);
      } catch (e) {
        if (r.result) this.store.records.set(r.job_id, { ...r, result: { ...r.result, state: "purged" } });
        if (!this.purgeFailed.has(r.job_id)) this.log(`jobs: job ${r.job_id} (${r.kind}): the purge of its record failed (${(e as NodeJS.ErrnoException).code ?? "error"}); each sweep tries again`);
        this.purgeFailed.add(r.job_id);
      }
    }
  }

  tick(): void {
    if (!this.store || !this.flag || this.stopped) return;
    try {
      const now = this.now();
      this.sweep(now);
      if (!this.autoStart || this.starting !== null || this.active !== null) return;
      const facts = this.facts(now);
      if (facts.running) return;
      const v = this.view(now, facts);
      const next = this.records().filter((r) => r.state === "queued" && v.get(r.job_id)?.wait_reason === null)
        .sort((a, b) => queueOrder({ ...a, created_at: secondsOf(a.created_at)! }, { ...b, created_at: secondsOf(b.created_at)! }))[0];
      if (next) this.launch(next);
    } catch (e) { this.log(`jobs: the queue's tick failed (${(e as Error).name})`); }
  }

  /** C13, the kinds of v1: one start attempt of the agent browser for each job (O16). */
  private launch(r: JobRecord): void {
    const def = this.kinds.get(r.kind);
    // A kind that this release no longer has (a job queued under an older one) runs nothing.
    if (!def || !def.script) {
      const now = this.now();
      this.log(`jobs: job ${r.job_id} (${r.kind}) has no script on this service`);
      this.end({ ...r, started_at: iso(now) }, { state: "failed", code: "browser_error" }, now);
      return;
    }
    if (def.browser && !this.browser.ready()) {
      this.starting = r.job_id;
      this.log(`jobs: job ${r.job_id} (${r.kind}) waits while the agent browser starts`);
      void this.browser.start().catch((e: unknown) => `the start failed (${(e as Error).name})`).then((why) => {
        this.starting = null;
        if (this.stopped) return;
        const cur = this.store!.records.get(r.job_id);
        if (cur && cur.state === "queued" && (why !== null || !this.browser.ready())) {
          const now = this.now();
          this.log(`jobs: job ${r.job_id} (${r.kind}): the agent browser did not start`);
          this.end({ ...cur, started_at: iso(now) }, { state: "failed", code: "browser_error" }, now);
        }
        this.tick();
      });
      return;
    }
    void this.run(r, def);
  }

  private async run(r: JobRecord, def: KindDef): Promise<void> {
    const started = this.now();
    const rec: JobRecord = { ...r, state: "running", started_at: iso(started) };
    try { this.store!.put(rec); } catch (e) { this.log(`jobs: job ${r.job_id} (${r.kind}) cannot start: its record cannot be written (${(e as NodeJS.ErrnoException).code ?? "error"})`); return; }
    this.log(`jobs: job ${r.job_id} (${r.kind}) runs`);
    const ac = new AbortController();
    this.active = { job_id: r.job_id, ac };
    const timeout = (): ScriptOutcome => ({ code: "timeout" });
    const limit = this.sleep(LIMITS.job_s * 1000, ac.signal).then(timeout, timeout);
    const work = def.script!({
      params: rec.params ?? {}, signal: ac.signal, sleep: (ms) => this.sleep(ms, ac.signal), browser: this.browser,
      scope: jobScope(def.kind), sites: def.sites, log: (line) => this.log(`jobs: job ${r.job_id} (${r.kind}): ${line}`),
    }).catch((): ScriptOutcome => ({ code: "browser_error" }));
    const outcome = await Promise.race([work, limit]);
    ac.abort();
    this.active = null;
    if (this.stopped) return;
    try { this.finish(this.store!.records.get(r.job_id) ?? rec, def, outcome); } catch (e) { this.log(`jobs: job ${r.job_id} (${r.kind}): its end failed (${(e as Error).name})`); }
    this.tick();
  }

  private finish(r: JobRecord, def: KindDef, outcome: ScriptOutcome): void {
    const now = this.now();
    let code: FailureCode | null = "code" in outcome ? outcome.code : null;
    if ("file" in outcome) {
      const f = outcome.file;
      if (f.length < PDF_HEAD.length || !f.subarray(0, PDF_HEAD.length).equals(PDF_HEAD)) code = "file_invalid";
      else if (f.length > def.max_result_bytes) code = "file_too_large";
      else {
        // C13, a revoke: nobody can collect a file of a caller that left during the run.
        const kept = this.approvals.callers.some((c) => c.caller_id === r.caller_id);
        try {
          if (kept) this.store!.putFile(r.job_id, f);
          this.end(r, { state: "done", result: { state: kept ? "ready" : "deleted", bytes: f.length, sha256: sha256(f) } }, now);
          return;
        } catch (e) {
          this.store!.dropFile(r.job_id);
          this.log(`jobs: job ${r.job_id} (${r.kind}): its file cannot be stored (${(e as NodeJS.ErrnoException).code ?? "error"})`);
          code = "browser_error";
        }
      }
    }
    this.end(r, { state: "failed", code: code! }, now);
    if (STOP_CODES.has(code!)) this.pause(r.kind, code!, now, null);
  }

  /** C13, the link: the record with no link is written before any answer gives the final state. */
  private end(r: JobRecord, to: { state: "done"; result: JobRecord["result"] } | { state: "failed" | "cancelled" | "expired"; code: string }, at: number): void {
    const next: JobRecord = {
      ...r, state: to.state, code: "code" in to ? to.code : null, result: "result" in to ? to.result : r.result,
      ended_at: iso(at), purge_at: iso(at + LIMITS.keep_s), params: null,
    };
    try {
      this.store!.put(next);
      this.log(`jobs: job ${r.job_id} (${r.kind}) ${next.state}${next.code ? ` (${next.code})` : ""} at ${next.ended_at}`);
    } catch (e) {
      this.log(`jobs: job ${r.job_id} (${r.kind}): its end cannot be written (${(e as NodeJS.ErrnoException).code ?? "error"}), so it stays ${r.state}`);
    }
  }

  private pause(kind: string, code: string, at: number, by: By | null): void {
    if (this.paused(kind)) return;
    this.store!.setApprovals({ ...this.approvals, pauses: { ...this.approvals.pauses, [kind]: { code, at: iso(at) } } });
    this.log(`jobs: the kind ${kind} pauses (${code})`);
    this.emitter({ t: "ev", ev: "jobs_paused", job_kind: kind, code, at: iso(at), by: by === null ? null : { kind: by.kind, user: by.user, via: by.via } });
  }

  // ---------------------------------------------------------------- the calls of the jobs path

  /** Each fingerprint is compared, in constant time, also after a match. */
  callerOf(digest: Buffer): string | null {
    let found: string | null = null;
    for (const c of this.approvals.callers) if (timingSafeEqual(digest, Buffer.from(c.fingerprint, "hex")) && found === null) found = c.caller_id;
    if (found !== null) this.lastUse.set(found, this.now());
    return found;
  }

  private jobObject(r: JobRecord, v: Map<string, Wait>): Record<string, unknown> {
    const def = this.kinds.get(r.kind);
    const w = r.state === "queued" ? v.get(r.job_id) ?? null : null;
    return {
      job_id: r.job_id, kind: r.kind, client_ref: r.client_ref, state: r.state, wait_reason: w?.wait_reason ?? null,
      code: r.code, message: r.code === null ? null : codeMessage(r.code), created_at: r.created_at,
      not_before: w && w.not_before !== null ? iso(w.not_before) : null, expires_at: r.expires_at,
      started_at: r.started_at, ended_at: r.ended_at, purge_at: r.purge_at,
      result: r.result === null ? null : { state: r.result.state, content_type: def?.content_type ?? "application/pdf", filename: def?.filename ?? "Profile.pdf", bytes: r.result.bytes, sha256: r.result.sha256 },
      poll_after_s: w ? w.poll_after_s : r.state === "running" ? LIMITS.poll_after_s.running : null,
    };
  }

  private own(caller: string, id: string): JobRecord | null {
    const r = this.store!.records.get(id);
    return r && r.caller_id === caller ? r : null;
  }

  private storeBytes(): { bytes: number; reserved: number } {
    const given = this.sizes?.();
    if (given) return given;
    let bytes = 0, reserved = 0;
    for (const r of this.records()) {
      if (r.result?.state === "ready") bytes += r.result.bytes;
      if (OPEN.has(r.state)) reserved += this.kinds.get(r.kind)?.max_result_bytes ?? 0;
    }
    return { bytes, reserved };
  }

  private digest(params: unknown): string { return createHmac("sha256", this.store!.key).update(canonicalJson(params)).digest("hex"); }

  /** C13's order of a submit's checks. */
  submit(caller: string, v: unknown): Reply {
    const now = this.now();
    this.sweep(now);
    if (v === null || typeof v !== "object" || Array.isArray(v)) return bad("the body is not a JSON object");
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!["kind", "params", "client_ref", "expires_in_s"].includes(k)) return bad(plain(k) ? `the field ${k} is unknown` : "the body has a field that is not known");
    for (const k of ["kind", "params", "client_ref"]) if (!Object.hasOwn(o, k)) return bad(`the field ${k} is missing`);
    if (typeof o.kind !== "string" || !KIND_FORM.test(o.kind)) return bad("the field kind is not valid");
    if (o.params === null || typeof o.params !== "object" || Array.isArray(o.params)) return bad("the field params is not valid");
    if (typeof o.client_ref !== "string" || !CLIENT_REF.test(o.client_ref)) return bad("the field client_ref is not valid");
    const exp = Object.hasOwn(o, "expires_in_s") ? o.expires_in_s : LIMITS.expires_in_s.default;
    if (!Number.isSafeInteger(exp) || (exp as number) < LIMITS.expires_in_s.min || (exp as number) > LIMITS.expires_in_s.max) return bad("the field expires_in_s is not valid");
    const kind = o.kind, params = o.params as Record<string, unknown>, ref = o.client_ref;
    const def = this.kinds.get(kind);
    const who = this.approvals.callers.find((c) => c.caller_id === caller);
    if (!def || !who || !who.job_kinds.includes(kind)) return error("forbidden");
    const digest = this.digest(params);
    const old = this.records().find((r) => r.caller_id === caller && r.client_ref === ref);
    if (old) {
      if (old.kind !== kind || old.digest === null || !timingSafeEqual(Buffer.from(old.digest, "hex"), Buffer.from(digest, "hex"))) return error("client_ref_conflict");
      return { t: "json", status: 200, value: this.jobObject(old, this.view(now)) };
    }
    const field = def.check(params);
    if (field !== null) return error("invalid_params", invalidParamsText(plain(field.slice("params.".length)) ? field : "params"));
    if (!this.approvals.enabled || !this.kindOn(kind)) return error("kind_off");
    if (this.paused(kind)) return error("kind_paused");
    const s = this.storeBytes();
    if (s.bytes + s.reserved + def.max_result_bytes > LIMITS.store_bytes) return error("store_full");
    let id = this.makeId();
    while (this.store!.records.has(id)) id = this.makeId();
    const rec: JobRecord = {
      v: 1, job_id: id, kind, caller_id: caller, client_ref: ref, state: "queued", code: null,
      created_at: iso(now), expires_at: iso(now + (exp as number)), started_at: null, ended_at: null, purge_at: null,
      result: null, params: structuredClone(params), digest,
    };
    try { this.store!.put(rec); } catch (e) {
      this.log(`jobs: a new job of ${kind} cannot be stored (${(e as NodeJS.ErrnoException).code ?? "error"})`);
      return error("unavailable");
    }
    this.log(`jobs: job ${id} (${kind}) queued at ${rec.created_at}`);
    const answer: Reply = { t: "json", status: 202, value: this.jobObject(rec, this.view(now)), location: `/jobs/v1/jobs/${id}` };
    queueMicrotask(() => this.tick());
    return answer;
  }

  status(caller: string, id: string): Reply {
    const now = this.now();
    this.sweep(now);
    const r = this.own(caller, id);
    return r ? { t: "json", status: 200, value: this.jobObject(r, this.view(now)) } : error("unknown_job");
  }

  cancel(caller: string, id: string): Reply {
    const now = this.now();
    this.sweep(now);
    const r = this.own(caller, id);
    if (!r) return error("unknown_job");
    if (r.state === "running") return error("job_running");
    if (r.state === "queued") {
      this.end(r, { state: "cancelled", code: "cancelled_by_caller" }, now);
      queueMicrotask(() => this.tick());
    }
    return { t: "json", status: 200, value: this.jobObject(this.store!.records.get(id) ?? r, this.view(now)) };
  }

  /** C13's O17: the confirm of a job that is not done gets the codes of the result's GET. */
  private noFile(r: JobRecord): Reply | null {
    if (OPEN.has(r.state)) return error("not_done");
    if (r.state !== "done") return error("no_result");
    return null;
  }

  result(caller: string, id: string): Reply {
    this.sweep(this.now());
    const r = this.own(caller, id);
    if (!r) return error("unknown_job");
    const not = this.noFile(r);
    if (not) return not;
    const bytes = r.result?.state === "ready" ? this.store!.file(id) : null;
    if (!bytes) return error("result_gone");
    const def = this.kinds.get(r.kind);
    return { t: "file", bytes, sha256: r.result!.sha256, filename: def?.filename ?? "Profile.pdf", contentType: def?.content_type ?? "application/pdf" };
  }

  confirm(caller: string, id: string): Reply {
    this.sweep(this.now());
    const r = this.own(caller, id);
    if (!r) return error("unknown_job");
    const not = this.noFile(r);
    if (not) return not;
    if (r.result?.state === "ready") {
      this.store!.dropFile(id);
      try { this.store!.put({ ...r, result: { ...r.result, state: "acknowledged" } }); } catch (e) {
        this.log(`jobs: job ${id} (${r.kind}): the confirm cannot be written (${(e as NodeJS.ErrnoException).code ?? "error"})`);
        return error("unavailable");
      }
      this.log(`jobs: job ${id} (${r.kind}): its result is acknowledged`);
    }
    return { t: "none" };
  }

  private kindInfo(kind: string, facts: QueueFacts): { state: string; reason: string | null; paused_at: string | null; next_start_at: string | null } {
    const on = this.approvals.enabled && this.kindOn(kind);
    const pause = this.paused(kind);
    const gates = boxGates(facts.gates);
    const state = !on ? "off" : pause ? "paused" : gates.length ? "held" : "open";
    let next: string | null = null;
    if (on) {
      const w = queueView([{ job_id: "", kind, created_at: facts.now }], facts).get("")!;
      next = w.not_before === null ? null : iso(w.not_before);
    }
    return { state, reason: state === "paused" ? pause!.code : state === "held" ? gates[0] : null, paused_at: pause?.at ?? null, next_start_at: next };
  }

  kindsOf(caller: string): Reply {
    const now = this.now();
    this.sweep(now);
    const facts = this.facts(now);
    const who = this.approvals.callers.find((c) => c.caller_id === caller)!;
    const kinds = who.job_kinds.filter((k) => this.kinds.has(k)).map((k) => {
      const i = this.kindInfo(k, facts);
      const open_jobs = this.records().filter((r) => r.caller_id === caller && r.kind === k && OPEN.has(r.state)).length;
      return { kind: k, state: i.state, reason: i.reason, paused_at: i.paused_at, next_start_at: i.next_start_at, max_result_bytes: this.kinds.get(k)!.max_result_bytes, open_jobs };
    });
    return { t: "json", status: 200, value: { kinds, box: { gates: boxGates(facts.gates) } } };
  }

  // ---------------------------------------------------------------- the additions to C12

  /** C13: `control` false has no effect on the jobs. */
  onConfig(keys: Record<string, unknown>): void {
    if (typeof keys.enabled === "boolean") this.browserOff = !keys.enabled;
    queueMicrotask(() => this.tick());
  }

  /** After the door's checks: the op, the shape, then the kinds of JOBS_OPS (control.ts). */
  op(req: Req): Answer {
    const now = this.now();
    if (req.op === "jobs_gates") {
      const g = req.gates as { quiet_until: string | null; battery: boolean };
      this.gates = { quiet_until: g.quiet_until === null ? null : secondsOf(g.quiet_until), battery: g.battery, at: now };
      this.seen.gates = true;
      queueMicrotask(() => this.tick());
      return { data: {} };
    }
    if (req.op === "jobs_get") return { data: this.read(now) };
    if (!this.store) return { error: STORE_CLOSED };
    this.sweep(now);
    let a: Answer;
    switch (req.op) {
      case "jobs_callers": a = this.opCallers(req, now); this.seen.callers = true; break;
      case "jobs_kinds": a = this.opKinds(req, now); this.seen.kinds = true; break;
      case "jobs_hold": {
        const hold = req.hold as boolean;
        if (!hold && this.approvals.hold && req.by.kind !== "operator") return { error: ERR.notOperator };
        if (hold !== this.approvals.hold) this.store.setApprovals({ ...this.approvals, hold });
        a = { data: {} };
        break;
      }
      case "jobs_pause": this.pause(req.job_kind as string, PAUSED_ON_BOX, now, req.by); a = { data: {} }; break;
      case "jobs_resume": {
        const kind = req.job_kind as string;
        if (this.paused(kind)) {
          const pauses = { ...this.approvals.pauses };
          delete pauses[kind];
          this.store.setApprovals({ ...this.approvals, pauses });
          this.log(`jobs: the kind ${kind} resumes`);
        }
        a = { data: {} };
        break;
      }
      case "jobs_cancel": {
        const r = this.store.records.get(req.job as string);
        if (!r) return { error: NO_SUCH_JOB };
        if (r.state === "running") return { error: JOB_RUNS };
        if (r.state === "queued") this.end(r, { state: "cancelled", code: "cancelled_on_box" }, now);
        a = { data: {} };
        break;
      }
      case "jobs_result_delete": {
        const r = this.store.records.get(req.job as string);
        if (!r) return { error: NO_SUCH_JOB };
        if (r.state !== "done") return { error: NO_RESULT };
        if (r.result?.state === "ready") this.deleteResult(r);
        a = { data: {} };
        break;
      }
      default: return { error: ERR.unsupported };
    }
    queueMicrotask(() => this.tick());
    return a;
  }

  private deleteResult(r: JobRecord): void {
    this.store!.dropFile(r.job_id);
    this.store!.put({ ...r, result: { ...r.result!, state: "deleted" } });
    this.log(`jobs: job ${r.job_id} (${r.kind}): its result is deleted on the box`);
  }

  /** C13, provenance: without `kind: operator` only the lowering part of the snapshot applies. */
  private opCallers(req: Req, now: number): Answer {
    const snap = req.callers as StoredCaller[];
    const stored = this.approvals.callers;
    const was = new Map(stored.map((c) => [c.caller_id, c]));
    const widens = snap.some((c) => {
      const s = was.get(c.caller_id);
      return !s || s.fingerprint !== c.fingerprint || c.job_kinds.some((k) => !s.job_kinds.includes(k));
    });
    const operator = req.by.kind === "operator";
    const into = new Map(snap.map((c) => [c.caller_id, c]));
    const callers: StoredCaller[] = operator
      ? snap.map((c) => ({ caller_id: c.caller_id, fingerprint: c.fingerprint, job_kinds: [...c.job_kinds] }))
      : stored.filter((s) => into.has(s.caller_id)).map((s) => ({ caller_id: s.caller_id, fingerprint: s.fingerprint, job_kinds: s.job_kinds.filter((k) => into.get(s.caller_id)!.job_kinds.includes(k)) }));
    this.store!.setApprovals({ ...this.approvals, callers });
    const left = new Set(stored.filter((s) => !callers.some((c) => c.caller_id === s.caller_id)).map((s) => s.caller_id));
    for (const r of this.records()) {
      if (!left.has(r.caller_id)) continue;
      if (r.state === "queued") this.end(r, { state: "cancelled", code: "key_revoked" }, now);
      else if (r.state === "done" && r.result?.state === "ready") this.deleteResult(r);
    }
    for (const id of left) { this.lastUse.delete(id); this.log(`jobs: the caller ${id} is revoked`); }
    return widens && !operator ? { error: ERR.notOperator } : { data: {} };
  }

  /** C13, provenance: without `kind: operator` only the lowering part of the snapshot applies. */
  private opKinds(req: Req, now: number): Answer {
    const want = req.kinds as { job_kind: string; on: boolean }[];
    const enabled = req.enabled as boolean;
    const widens = (enabled && !this.approvals.enabled) || want.some((k) => k.on && !this.kindOn(k.job_kind));
    const operator = req.by.kind === "operator";
    const kinds = want.map((k) => ({ job_kind: k.job_kind, on: k.on && (operator || this.kindOn(k.job_kind)) }));
    this.store!.setApprovals({ ...this.approvals, enabled: operator ? enabled : enabled && this.approvals.enabled, kinds });
    for (const r of this.records()) if (r.state === "queued" && (!this.approvals.enabled || !this.kindOn(r.kind))) this.end(r, { state: "cancelled", code: "kind_off" }, now);
    return widens && !operator ? { error: ERR.notOperator } : { data: {} };
  }

  /** C13: never a link, a parameter, a file, a key or a fingerprint. */
  private read(now: number): Record<string, unknown> {
    const kindsBare = [...this.kinds.values()].map((d) => ({ job_kind: d.kind, on: false, state: "off", reason: null, paused_at: null, next_start_at: null, max_result_bytes: d.max_result_bytes, sites: [...d.sites] }));
    if (!this.store) {
      return { state: "failed closed", ...closedTexts(this.failure!.failed), store: { bytes: 0, reserved_bytes: 0, max_bytes: LIMITS.store_bytes, excluded: this.failure!.excluded }, gates: [], kinds: kindsBare, callers: [], jobs: [] };
    }
    this.sweep(now);
    const facts = this.facts(now);
    const v = this.view(now, facts);
    const ready = this.seen.kinds && this.seen.callers && this.seen.gates;
    const s = this.storeBytes();
    const records = this.records();
    const kinds = [...this.kinds.values()].map((d) => {
      const i = this.kindInfo(d.kind, facts);
      return { job_kind: d.kind, on: this.kindOn(d.kind), state: i.state, reason: i.reason, paused_at: i.paused_at, next_start_at: i.next_start_at, max_result_bytes: d.max_result_bytes, sites: [...d.sites] };
    });
    const callers = this.approvals.callers.map((c) => {
      const mine = records.filter((r) => r.caller_id === c.caller_id);
      const last = this.lastUse.get(c.caller_id);
      return {
        caller_id: c.caller_id, open_jobs: mine.filter((r) => OPEN.has(r.state)).length,
        jobs_24h: mine.filter((r) => secondsOf(r.created_at)! > now - 86_400).length, last_use_at: last === undefined ? null : iso(last),
      };
    });
    const jobs = [...records].sort((a, b) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? 1 : -1) : a.job_id < b.job_id ? 1 : -1))
      .slice(0, LIMITS.history_items).map((r) => ({
        job_id: r.job_id, job_kind: r.kind, caller_id: r.caller_id, client_ref: r.client_ref, state: r.state,
        wait_reason: r.state === "queued" ? v.get(r.job_id)?.wait_reason ?? null : null, code: r.code, created_at: r.created_at,
        started_at: r.started_at, ended_at: r.ended_at, purge_at: r.purge_at, result_state: r.result?.state ?? null, bytes: r.result?.bytes ?? null,
      }));
    return {
      state: ready ? "ready" : "starting", ...(ready ? READ_TEXTS.ready : READ_TEXTS.starting),
      store: { bytes: s.bytes, reserved_bytes: s.reserved, max_bytes: LIMITS.store_bytes, excluded: this.store.excluded },
      gates: boxGates(facts.gates), kinds, callers, jobs,
    };
  }

  /** Tests and the fake only (seed.ts). */
  seedState(o: { gates?: { quiet_until: number | null; battery: boolean; at: number } | null; browserOff?: boolean; starting?: string | null; seen?: boolean }): void {
    if (o.gates !== undefined) this.gates = o.gates;
    if (o.browserOff !== undefined) this.browserOff = o.browserOff;
    if (o.starting !== undefined) this.starting = o.starting;
    if (o.seen) { this.seen.kinds = true; this.seen.callers = true; this.seen.gates = true; }
  }

  /** Tests and the fake only. */
  get storeForSeed(): JobStore | null { return this.store; }

}
