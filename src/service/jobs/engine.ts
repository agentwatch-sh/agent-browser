// Contract C13: the calls after the service's checks (http.ts), the queue, the runs, the expiry, the purge, the restart
// rule, and the additions to C12. The approvals live in the store, never in memory only: a snapshot of the daemon at a
// connect must widen nothing that the operator did not approve (C13, provenance of the additions).

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ERR, type Answer, type By, type Req } from "../control.ts";
import { canonicalJson } from "./json.ts";
import { jobScope, kindRegistry, type ErasableJob, type JobBrowser, type KindDef, type ScriptOutcome } from "./kinds.ts";
import type { JobPages, WindowOutcome } from "./page.ts";
import { boxGates, queueOrder, queueView, type QueueFacts, type Wait } from "./queue.ts";
import type { Approvals, JobRecord, JobStore, StoreFailure, StoredCaller } from "./store.ts";
import {
  CLIENT_REF, codeMessage, incognitoText, INCOGNITO_STEPS, iso, JOB_WINDOW_TEXTS, KIND_FORM, LIMITS, OPEN, PAUSED_ON_BOX, PURGE_EVERY_MS, secondsOf, STOP_CODES,
  WAITING_REASONS, badRequestText, invalidParamsText, type ErrorCode, type FailureCode, type WaitingReason,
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
/** After a job's end, the longest wait for its script to end before the next job may start. */
export const END_GRACE_MS = 30_000;
/** C13's `private_window`: after the receiver's `another private window is open`, the next try of the job window. */
export const WINDOW_RETRY_MS = 5_000;
/** C13's `incognito_access` after the receiver's `not allowed in incognito`: the next try of the job window. */
export const INCOGNITO_RETRY_MS = 30_000;
/** After the script's overrun (END_GRACE_MS), the longest wait for the tab's end before job_end. */
export const END_CLOSE_MS = 10_000;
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
  /** The tabs of a job's scope (`jobs/<kind>`) on the agent browser, with the scope's list; `job` keys the job's own row of the scope. */
  pages?: (scope: string, sites: readonly string[], job: string) => JobPages;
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

const NO_BROWSER: JobBrowser = { ready: () => false, canStart: () => true, start: async () => "the service has no agent browser for jobs" };
const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).name;

export class JobEngine {
  readonly flag: boolean;
  readonly kinds: ReadonlyMap<string, KindDef>;
  private store: JobStore | null;
  private failure: StoreFailure | null;
  /** C13, check 3 reads the last applied `enabled`, also after a write failure closed the store. */
  private lastEnabled: boolean;
  private readonly log: (line: string) => void;
  private readonly clock: () => number;
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly makeId: () => string;
  private readonly browser: JobBrowser;
  private readonly pages: ((scope: string, sites: readonly string[], job: string) => JobPages) | null;
  private readonly connected: () => boolean;
  private readonly autoStart: boolean;
  private readonly sizes: (() => { bytes: number; reserved: number } | null) | undefined;
  /** C13, the service's checks 2 and 4: since this start, applied or refused as a widening. */
  readonly seen = { kinds: false, callers: false, gates: false };
  private gates: { quiet_until: number | null; battery: boolean; at: number } | null = null;
  /** C13: never stored; the next config with `enabled` true ends it. */
  private browserOff = false;
  /** C12's start hold (`control` false), for `browser_held`: never stored; the next config with `control` true ends it. */
  private controlOff = false;
  private starting: string | null = null;
  /** C13, the job window: the job whose window opens now; `waiting` while it waits for the one private window. */
  private opening: { job_id: string; ac: AbortController; waiting: boolean } | null = null;
  /** A job whose window waits (the receiver's refusal): its pages, kept for its next try at `until` (ms). */
  private windowWait: { job_id: string; until: number; pages: JobPages; reason: "private_window" | "incognito_access" } | null = null;
  /** C13's `incognito_access` from the receiver's `not allowed in incognito` until a window opens; its next try (ms). */
  private noIncognito: { retry: number } | null = null;
  /** The fake and the vectors: the job window's facts in place of the browser's. */
  private seededWindow: { extension_update: boolean; incognito_access: boolean; step: string; left: string | null } | null = null;
  /** The last `reason` of C13's event `jobs_waiting`. */
  private waitingSent: WaitingReason | null = null;
  private active: { job_id: string; ac: AbortController } | null = null;
  private grace: AbortController | null = null;
  private readonly lastUse = new Map<string, number>();
  private emitter: (ev: Record<string, unknown>) => void = () => {};
  private timers: ReturnType<typeof setInterval>[] = [];
  private readonly purgeFailed = new Set<string>();
  private stopped = false;

  constructor(o: EngineOptions) {
    this.flag = o.flag;
    this.store = "failed" in o.store ? null : o.store;
    this.failure = "failed" in o.store ? o.store : null;
    this.lastEnabled = this.store?.approvals.enabled ?? false;
    this.log = o.log;
    this.clock = o.clock ?? Date.now;
    this.sleep = o.sleep ?? realSleep;
    this.makeId = o.newJobId ?? (() => newJobId());
    this.browser = o.browser ?? NO_BROWSER;
    this.pages = o.pages ?? null;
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
    for (const r of this.records()) {
      if (r.state === "running" && !this.end(r, { state: "failed", code: "browser_error" }, now)) return;
      if (r.state === "queued" && !this.flag && !this.end(r, { state: "cancelled", code: "kind_off" }, now)) return;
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
    this.opening?.ac.abort();
    this.grace?.abort();
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emitter = emit; }

  get storeOpen(): boolean { return this.store !== null; }

  /** A job of a kind with the browser starts it, opens its window or runs (C12, the cap: a use of the profile `jobs`). */
  get browserBusy(): boolean {
    if (this.starting !== null || this.opening !== null) return true;
    const r = this.active ? this.store?.records.get(this.active.job_id) : undefined;
    return r !== undefined && this.kinds.get(r.kind)?.browser === true;
  }

  get enabled(): boolean { return this.store?.approvals.enabled ?? this.lastEnabled; }

  /**
   * A write of the store that fails closes the store until the next start (as the store's checks at a start do): one
   * log line, no retry, and a job that runs stays `running` on disk for the restart rule.
   */
  private save(what: (s: JobStore) => void): boolean {
    const s = this.store;
    if (!s) return false;
    try { what(s); return true; } catch (e) {
      this.lastEnabled = s.approvals.enabled;
      this.failure = { failed: `a write of the job store failed (${errCode(e)})`, excluded: s.excluded };
      this.store = null;
      this.starting = null;
      this.active?.ac.abort();
      this.log(`jobs: the job store is closed: a write failed (${errCode(e)}); the next start of the service opens it again`);
      return false;
    }
  }

  private now(): number { return Math.floor(this.clock() / 1000); }
  private configHold(): boolean { return this.controlOff || this.browserOff; }
  private get approvals(): Approvals { return this.store!.approvals; }
  private records(): JobRecord[] { return this.store ? [...this.store.records.values()] : []; }
  private kindOn(kind: string): boolean { return this.approvals.kinds.some((k) => k.job_kind === kind && k.on); }
  private paused(kind: string): { code: string; at: string } | null { return Object.hasOwn(this.approvals.pauses, kind) ? this.approvals.pauses[kind] : null; }

  /** C13, the job window: a kind of the agent browser with sites runs each job in a job window. */
  private windowKind(kind: string): boolean {
    const def = this.kinds.get(kind);
    return def !== undefined && def.browser && def.sites.length > 0;
  }

  /** The job window's facts on the ready Chrome (or the seeded ones): none while no Chrome is ready. */
  private windowFacts(latch = true): { extension_update: boolean; incognito_access: boolean; step: string } {
    if (this.seededWindow) return this.seededWindow;
    const w = this.browser.ready() ? this.browser.window?.() : undefined;
    return { extension_update: w?.extension_update === true, incognito_access: w?.incognito_access === true || (latch && this.noIncognito !== null), step: w?.step ?? INCOGNITO_STEPS.service };
  }

  /** `latch` false: the facts of a try of the job window while the receiver's `not allowed in incognito` holds the queue. */
  private facts(now: number, latch = true): QueueFacts {
    const a = this.approvals, g = this.gates;
    const quiet = g !== null && g.quiet_until !== null && g.quiet_until > now;
    let held: boolean | null = null;
    const browserHeld = () => (held ??= this.controlOff || (!this.browser.ready() && !this.browser.canStart()));
    let win: ReturnType<JobEngine["windowFacts"]> | null = null;
    const windowFacts = () => (win ??= this.windowFacts(latch));
    const wait = this.windowWait !== null && this.store?.records.get(this.windowWait.job_id)?.state === "queued" ? this.windowWait.job_id : null;
    return {
      now, running: this.active !== null || this.records().some((r) => r.state === "running"), starting: this.starting,
      opening: this.opening?.job_id ?? null, windowWait: this.opening?.waiting ? this.opening.job_id : wait,
      extensionUpdate: (k) => this.windowKind(k) && windowFacts().extension_update,
      incognitoAccess: (k) => this.windowKind(k) && windowFacts().incognito_access,
      paused: (k) => Object.hasOwn(a.pauses, k),
      browserHeld: (k) => this.kinds.get(k)?.browser === true && browserHeld(),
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
    for (const r of this.records()) {
      if (r.state === "queued" && secondsOf(r.expires_at)! <= now && !this.end(r, { state: "expired", code: "expired" }, secondsOf(r.expires_at)!)) return;
    }
    const store = this.store;
    if (!store) return;
    for (const r of this.records()) {
      if (r.purge_at === null || secondsOf(r.purge_at)! > now) continue;
      try {
        store.dropFile(r.job_id);
        store.drop(r.job_id);
        this.purgeFailed.delete(r.job_id);
        this.log(`jobs: job ${r.job_id} (${r.kind}) purged at its purge_at ${r.purge_at}`);
      } catch (e) {
        if (r.result) store.records.set(r.job_id, { ...r, result: { ...r.result, state: "purged" } });
        if (!this.purgeFailed.has(r.job_id)) this.log(`jobs: job ${r.job_id} (${r.kind}): the purge of its record failed (${errCode(e)}); each sweep tries again`);
        this.purgeFailed.add(r.job_id);
      }
    }
    // C13, the link: a record file that the store cannot read can hold a link, so it goes after `keep_s` too.
    for (const [id, mtime] of store.unfit) {
      if (mtime + LIMITS.keep_s * 1000 > this.clock()) continue;
      try {
        store.dropUnfit(id);
        this.log(`jobs: the record file of the job ${id}, which the store cannot read, is deleted: it is older than 30 days`);
      } catch (e) {
        if (!this.purgeFailed.has(id)) this.log(`jobs: the record file of the job ${id}, which the store cannot read, cannot be deleted (${errCode(e)}); each sweep tries again`);
        this.purgeFailed.add(id);
      }
    }
  }

  tick(): void {
    if (!this.store || !this.flag || this.stopped) return;
    try {
      const now = this.now();
      this.sweep(now);
      if (!this.store) return;
      this.eraseOnce();
      const facts = this.facts(now);
      const v = this.view(now, facts);
      this.syncWaiting();
      // The receiver's `not allowed in incognito` holds the queue with no flap of its reason; its tries see past it.
      const due = this.noIncognito !== null && this.clock() >= this.noIncognito.retry;
      const tries = this.noIncognito !== null ? this.view(now, this.facts(now, false)) : v;
      /** A job whose turn has come: nothing holds it, or only its own wait for the one private window. */
      const turn = (id: string, w = v) => { const x = w.get(id); return x !== undefined && (x.wait_reason === null || x.wait_reason === "private_window"); };
      const queued = (id: string) => this.store?.records.get(id)?.state === "queued";
      const o = this.opening;
      if (o && (!queued(o.job_id) || (o.waiting && !turn(o.job_id, tries)))) o.ac.abort();
      const w = this.windowWait;
      if (w && (!queued(w.job_id) || !turn(w.job_id, tries))) this.dropWait();
      if (!this.autoStart || this.starting !== null || this.opening !== null || this.active !== null || facts.running) return;
      if (this.records().some((r) => r.state === "queued" && this.kinds.get(r.kind)?.browser === true && v.get(r.job_id)?.wait_reason === "browser_held")) this.browser.holding?.();
      const order = (a: JobRecord, b: JobRecord) => queueOrder({ ...a, created_at: secondsOf(a.created_at)! }, { ...b, created_at: secondsOf(b.created_at)! });
      let next = this.records().filter((r) => r.state === "queued" && turn(r.job_id)).sort(order)[0];
      if (!next && due) next = this.records().filter((r) => r.state === "queued" && turn(r.job_id, tries)).sort(order)[0];
      if (!next) return;
      const ww = this.windowWait;
      if (ww !== null && ww.job_id === next.job_id && this.clock() < ww.until) return;
      if (ww !== null && ww.job_id !== next.job_id) this.dropWait();
      this.launch(next);
    } catch (e) { this.log(`jobs: the queue's tick failed (${(e as Error).name})`); }
  }

  private dropWait(): void {
    const w = this.windowWait;
    this.windowWait = null;
    if (w) void this.endPages(w.pages);
  }

  /** C13's event `jobs_waiting`: the first of its reasons that holds a queued job now, at each change. */
  private syncWaiting(): void {
    const reason = this.waitingNow();
    if (reason === this.waitingSent) return;
    this.waitingSent = reason;
    this.emitter(this.waitingEvent(reason));
  }

  /** The waits of the job window that apply now: a queued job of a kind with sites, while their fact holds (in the order of the wait reasons). */
  private waitsNow(): WaitingReason[] {
    if (!this.records().some((r) => r.state === "queued" && this.windowKind(r.kind))) return [];
    const f = this.windowFacts();
    return WAITING_REASONS.filter((r) => f[r]);
  }

  private waitingNow(): WaitingReason | null { return this.waitsNow()[0] ?? null; }

  private waitingText(r: WaitingReason): string { return r === "incognito_access" ? incognitoText(this.windowFacts().step) : JOB_WINDOW_TEXTS[r]; }

  private waitingEvent(reason: WaitingReason | null): Record<string, unknown> {
    return { t: "ev", ev: "jobs_waiting", reason, operator_text: reason === null ? null : this.waitingText(reason), at: iso(this.now()) };
  }

  /** C13: a daemon's hello gets the event again while a reason holds. */
  onHello(send: (ev: Record<string, unknown>) => void): void {
    if (!this.store) return;
    const reason = this.waitingNow();
    this.waitingSent = reason;
    if (reason !== null) send(this.waitingEvent(reason));
  }

  /** C13's O25: the jobs of the store with their time, for the browser's one-time erase. */
  private eraseOnce(): void {
    if (!this.browser.erase || !this.browser.ready()) return;
    const jobs: ErasableJob[] = [];
    for (const r of this.records()) {
      const def = this.kinds.get(r.kind);
      if (def && def.sites.length > 0 && r.started_at !== null && r.ended_at !== null) jobs.push({ started_at: r.started_at, ended_at: r.ended_at, sites: def.sites });
    }
    this.browser.erase(jobs);
  }

  /** C13, the kinds of v1: the agent browser's start (O16). */
  private launch(r: JobRecord): void {
    const def = this.kinds.get(r.kind);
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
        if (this.stopped || !this.store) return;
        const cur = this.store.records.get(r.job_id);
        if (cur && cur.state === "queued" && (why !== null || !this.browser.ready())) {
          const now = this.now();
          if (this.configHold()) this.log(`jobs: job ${r.job_id} (${r.kind}): a hold of the agent browser came during its start; the job waits`);
          else if (why !== null && this.browser.held?.(why) === true) this.log(`jobs: job ${r.job_id} (${r.kind}): the agent browser did not start now (${why}); the job waits`);
          else {
            this.log(`jobs: job ${r.job_id} (${r.kind}): the agent browser did not start`);
            this.end({ ...cur, started_at: iso(now) }, { state: "failed", code: "browser_error" }, now);
          }
        }
        this.tick();
      });
      return;
    }
    const kept = this.windowWait?.job_id === r.job_id ? this.windowWait : null;
    this.windowWait = null;
    const pages = kept?.pages ?? (def.browser && this.pages ? this.pages(jobScope(def.kind), def.sites, r.job_id) : null);
    // Pages with no job window (a test's tabs on a Chrome of its own) open the job's tab as a background tab.
    if (this.windowKind(def.kind) && pages?.window) { void this.openWindow(r, def, pages, kept?.reason ?? null); return; }
    void this.run(r, def, pages, this.now());
  }

  /**
   * C13, the job window: the job stays `queued` until its window opens (the one private window first), and it is
   * `running` from the window's open. From its turn the open has the job's time (job_s), and a cancel ends it. A refusal
   * that only waits keeps it queued with its pages for the next try: `private_window` (after WINDOW_RETRY_MS) and
   * `incognito_access` (after INCOGNITO_RETRY_MS); another failure ends it `browser_error`, and a window that may be
   * open gets its `job_end` before the next job.
   */
  private async openWindow(r: JobRecord, def: KindDef, pages: JobPages, waited: "private_window" | "incognito_access" | null): Promise<void> {
    const o = { job_id: r.job_id, ac: new AbortController(), waiting: false };
    this.opening = o;
    let at = this.now(), limit: AbortController | null = null, timedOut = false;
    const done: WindowOutcome = await pages.window!({
      signal: o.ac.signal, waiting: () => { o.waiting = true; },
      granted: () => {
        o.waiting = false;
        at = this.now();
        limit = new AbortController();
        void this.sleep(LIMITS.job_s * 1000, limit.signal).then(() => { timedOut = true; o.ac.abort(); }, () => {});
      },
      opened: () => { at = this.now(); },
    }).catch((e: unknown): WindowOutcome => ({ t: "failed", opened: false, why: `the job window failed (${(e as Error).name})` }));
    (limit as AbortController | null)?.abort();
    this.opening = null;
    const cur = this.store?.records.get(r.job_id);
    const gone = this.stopped || !this.store || cur?.state !== "queued";
    if (done.t === "open" && !gone) { this.noIncognito = null; void this.run(cur!, def, pages, at); return; }
    if (done.t === "wait" && !gone) {
      const retry = this.clock() + (done.reason === "private_window" ? WINDOW_RETRY_MS : INCOGNITO_RETRY_MS);
      if (done.reason === "incognito_access") this.noIncognito = { retry };
      this.windowWait = { job_id: r.job_id, until: retry, pages, reason: done.reason };
      if (waited !== done.reason) this.log(`jobs: job ${r.job_id} (${r.kind}) waits ${done.reason}`);
      return;
    }
    if (done.t === "failed" && !gone) {
      const now = this.now();
      this.log(`jobs: job ${r.job_id} (${r.kind}): its job window did not open: ${timedOut ? `not within ${LIMITS.job_s} s` : done.why}`);
      this.end({ ...cur!, started_at: iso(done.opened ? at : now) }, { state: "failed", code: done.code ?? "browser_error" }, now);
    }
    // The one at a time of C13: the next job waits for the job_end of a window that may be open.
    const held = done.t === "open" || (done.t === "failed" && done.opened);
    if (held) this.active = { job_id: r.job_id, ac: new AbortController() };
    await this.endPages(pages);
    if (held) this.active = null;
    if (!this.stopped && this.store) this.tick();
  }

  private async run(r: JobRecord, def: KindDef, pages: JobPages | null, at: number): Promise<void> {
    const rec: JobRecord = { ...r, state: "running", started_at: iso(at) };
    if (!this.save((s) => s.put(rec))) { await this.endPages(pages); return; }
    this.log(`jobs: job ${r.job_id} (${r.kind}) runs`);
    const ac = new AbortController();
    this.active = { job_id: r.job_id, ac };
    const timeout = (): ScriptOutcome => ({ code: "timeout" });
    const limit = this.sleep(LIMITS.job_s * 1000, ac.signal).then(timeout, timeout);
    const work = def.script!({
      params: rec.params ?? {}, signal: ac.signal, sleep: (ms) => this.sleep(ms, ac.signal), browser: this.browser,
      scope: jobScope(def.kind), sites: def.sites, pages, log: (line) => this.log(`jobs: job ${r.job_id} (${r.kind}): ${line}`),
    }).catch((): ScriptOutcome => ({ code: "browser_error" }));
    // C11, the job page's new windows on the Mac: a use that the page script cannot follow ends the job at once.
    const failed = pages?.failure ? pages.failure().then((code): ScriptOutcome => ({ code })) : new Promise<ScriptOutcome>(() => {});
    const outcome = await Promise.race([work, limit, failed]);
    ac.abort();
    const closed = (pages?.end?.() ?? Promise.resolve()).catch((e: unknown) => { this.log(`jobs: job ${r.job_id} (${r.kind}): the end of its tab failed (${(e as Error).name})`); });
    if (!this.stopped && this.store) {
      try { this.finish(this.store.records.get(r.job_id) ?? rec, def, outcome); } catch (e) { this.log(`jobs: job ${r.job_id} (${r.kind}): its end failed (${(e as Error).name})`); }
    }
    const grace = new AbortController();
    this.grace = grace;
    if (this.stopped) grace.abort();
    const over = this.sleep(END_GRACE_MS, grace.signal).then(() => true, () => false);
    const late = await Promise.race([Promise.all([work, closed]).then(() => false), over]);
    grace.abort();
    this.grace = null;
    if (late) {
      this.log(`jobs: job ${r.job_id} (${r.kind}): its script did not end within ${END_GRACE_MS / 1000} s of the job's end`);
      const wait = new AbortController();
      this.grace = wait;
      if (this.stopped) wait.abort();
      await Promise.race([closed, this.sleep(END_CLOSE_MS, wait.signal).catch(() => {})]);
      wait.abort();
      this.grace = null;
    }
    // C13, the order at the job's end: job_end only after the capture and the downloads of the job's tabs ended.
    await (pages?.endWindow?.() ?? Promise.resolve()).catch((e: unknown) => { this.log(`jobs: job ${r.job_id} (${r.kind}): the end of its job window failed (${(e as Error).name})`); });
    this.active = null;
    if (this.stopped || !this.store) return;
    this.tick();
  }

  private async endPages(pages: JobPages | null): Promise<void> {
    await (pages?.end?.() ?? Promise.resolve()).catch(() => {});
    await (pages?.endWindow?.() ?? Promise.resolve()).catch(() => {});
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
        if (kept && !this.save((s) => s.putFile(r.job_id, f))) return;
        this.end(r, { state: "done", result: { state: kept ? "ready" : "deleted", bytes: f.length, sha256: sha256(f) } }, now);
        return;
      }
    }
    const ended = this.end(r, { state: "failed", code: code! }, now);
    if (ended && code === "download_not_held") this.browser.saveDialog?.();
    if (ended && STOP_CODES.has(code!)) this.pause(r.kind, code!, now, null);
  }

  /** C13, the link: the record with no link is written before any answer gives the final state. */
  private end(r: JobRecord, to: { state: "done"; result: JobRecord["result"] } | { state: "failed" | "cancelled" | "expired"; code: string }, at: number): boolean {
    const next: JobRecord = {
      ...r, state: to.state, code: "code" in to ? to.code : null, result: "result" in to ? to.result : r.result,
      ended_at: iso(at), purge_at: iso(at + LIMITS.keep_s), params: null,
    };
    if (!this.save((s) => s.put(next))) return false;
    this.log(`jobs: job ${r.job_id} (${r.kind}) ${next.state}${next.code ? ` (${next.code})` : ""} at ${next.ended_at}`);
    return true;
  }

  private pause(kind: string, code: string, at: number, by: By | null): boolean {
    if (this.paused(kind)) return true;
    if (!this.save((s) => s.setApprovals({ ...s.approvals, pauses: { ...s.approvals.pauses, [kind]: { code, at: iso(at) } } }))) return false;
    this.log(`jobs: the kind ${kind} pauses (${code})`);
    this.emitter({ t: "ev", ev: "jobs_paused", job_kind: kind, code, at: iso(at), by: by === null ? null : { kind: by.kind, user: by.user, via: by.via } });
    return true;
  }

  /** Each fingerprint is compared, in constant time, also after a match. */
  callerOf(digest: Buffer): string | null {
    let found: string | null = null;
    for (const c of this.approvals.callers) if (c.fingerprint !== null && timingSafeEqual(digest, Buffer.from(c.fingerprint, "hex")) && found === null) found = c.caller_id;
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

  /** The sweep of a call can close the store: then the call answers C13's 503 (nothing is stored for it). */
  private swept(now: number): boolean {
    this.sweep(now);
    return this.store !== null;
  }

  /** C13's order of a submit's checks. */
  submit(caller: string, v: unknown): Reply {
    const now = this.now();
    if (!this.swept(now)) return error("unavailable");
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
    if (!this.save((st) => st.put(rec))) return error("unavailable");
    this.log(`jobs: job ${id} (${kind}) queued at ${rec.created_at}`);
    const answer: Reply = { t: "json", status: 202, value: this.jobObject(rec, this.view(now)), location: `/jobs/v1/jobs/${id}` };
    queueMicrotask(() => this.tick());
    return answer;
  }

  status(caller: string, id: string): Reply {
    const now = this.now();
    if (!this.swept(now)) return error("unavailable");
    const r = this.own(caller, id);
    return r ? { t: "json", status: 200, value: this.jobObject(r, this.view(now)) } : error("unknown_job");
  }

  cancel(caller: string, id: string): Reply {
    const now = this.now();
    if (!this.swept(now)) return error("unavailable");
    const r = this.own(caller, id);
    if (!r) return error("unknown_job");
    if (r.state === "running") return error("job_running");
    if (r.state === "queued") {
      if (!this.end(r, { state: "cancelled", code: "cancelled_by_caller" }, now)) return error("unavailable");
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
    if (!this.swept(this.now())) return error("unavailable");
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
    if (!this.swept(this.now())) return error("unavailable");
    const r = this.own(caller, id);
    if (!r) return error("unknown_job");
    const not = this.noFile(r);
    if (not) return not;
    if (r.result?.state === "ready") {
      if (!this.save((s) => { s.dropFile(id); s.put({ ...r, result: { ...r.result!, state: "acknowledged" } }); })) return error("unavailable");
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
    if (!this.swept(now)) return error("unavailable");
    const facts = this.facts(now);
    const who = this.approvals.callers.find((c) => c.caller_id === caller)!;
    const kinds = who.job_kinds.filter((k) => this.kinds.has(k)).map((k) => {
      const i = this.kindInfo(k, facts);
      const open_jobs = this.records().filter((r) => r.caller_id === caller && r.kind === k && OPEN.has(r.state)).length;
      return { kind: k, state: i.state, reason: i.reason, paused_at: i.paused_at, next_start_at: i.next_start_at, max_result_bytes: this.kinds.get(k)!.max_result_bytes, open_jobs };
    });
    return { t: "json", status: 200, value: { kinds, box: { gates: boxGates(facts.gates) } } };
  }

  onConfig(keys: Record<string, unknown>): void {
    if (typeof keys.enabled === "boolean") this.browserOff = !keys.enabled;
    if (typeof keys.control === "boolean") this.controlOff = !keys.control;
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
    if (!this.store || !this.swept(now)) return { error: STORE_CLOSED };
    const store = this.store;
    let ok = true;
    let a: Answer = { data: {} };
    switch (req.op) {
      case "jobs_callers": a = this.opCallers(req, now); this.seen.callers = true; break;
      case "jobs_kinds": a = this.opKinds(req, now); this.seen.kinds = true; break;
      case "jobs_hold": {
        const hold = req.hold as boolean;
        if (!hold && this.approvals.hold && req.by.kind !== "operator") return { error: ERR.notOperator };
        if (hold !== this.approvals.hold) ok = this.save((s) => s.setApprovals({ ...s.approvals, hold }));
        break;
      }
      case "jobs_pause": ok = this.pause(req.job_kind as string, PAUSED_ON_BOX, now, req.by); break;
      case "jobs_resume": {
        const kind = req.job_kind as string;
        if (this.paused(kind)) {
          const pauses = { ...this.approvals.pauses };
          delete pauses[kind];
          ok = this.save((s) => s.setApprovals({ ...s.approvals, pauses }));
          if (ok) this.log(`jobs: the kind ${kind} resumes`);
        }
        break;
      }
      case "jobs_cancel": {
        const r = store.records.get(req.job as string);
        if (!r) return { error: NO_SUCH_JOB };
        if (r.state === "running") return { error: JOB_RUNS };
        if (r.state === "queued") ok = this.end(r, { state: "cancelled", code: "cancelled_on_box" }, now);
        break;
      }
      case "jobs_result_delete": {
        const r = store.records.get(req.job as string);
        if (!r) return { error: NO_SUCH_JOB };
        if (r.state !== "done") return { error: NO_RESULT };
        if (r.result?.state === "ready") ok = this.deleteResult(r);
        break;
      }
      default: return { error: ERR.unsupported };
    }
    if (!ok || !this.store) return { error: STORE_CLOSED };
    queueMicrotask(() => this.tick());
    return a;
  }

  private deleteResult(r: JobRecord): boolean {
    if (!this.save((s) => { s.dropFile(r.job_id); s.put({ ...r, result: { ...r.result!, state: "deleted" } }); })) return false;
    this.log(`jobs: job ${r.job_id} (${r.kind}): its result is deleted on the box`);
    return true;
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
      : stored.filter((s) => into.has(s.caller_id)).map((s) => {
        const c = into.get(s.caller_id)!;
        return { caller_id: s.caller_id, fingerprint: c.fingerprint === s.fingerprint ? s.fingerprint : null, job_kinds: s.job_kinds.filter((k) => c.job_kinds.includes(k)) };
      });
    if (!this.save((s) => s.setApprovals({ ...s.approvals, callers }))) return { error: STORE_CLOSED };
    const kept = new Map(callers.map((c) => [c.caller_id, c]));
    const left = new Set(stored.filter((s) => !kept.has(s.caller_id)).map((s) => s.caller_id));
    for (const r of this.records()) {
      const c = kept.get(r.caller_id);
      const ok = !c ? (r.state === "queued" ? this.end(r, { state: "cancelled", code: "key_revoked" }, now) : r.state === "done" && r.result?.state === "ready" ? this.deleteResult(r) : true)
        : r.state === "queued" && !c.job_kinds.includes(r.kind) ? this.end(r, { state: "cancelled", code: "kind_off" }, now) : true;
      if (!ok) return { error: STORE_CLOSED };
    }
    for (const id of left) { this.lastUse.delete(id); this.log(`jobs: the caller ${id} is revoked`); }
    for (const c of callers) if (c.fingerprint === null && was.get(c.caller_id)?.fingerprint !== null) this.log(`jobs: the key of the caller ${c.caller_id} stops; its new key waits for the operator`);
    return widens && !operator ? { error: ERR.notOperator } : { data: {} };
  }

  /** C13, provenance: without `kind: operator` only the lowering part of the snapshot applies. */
  private opKinds(req: Req, now: number): Answer {
    const want = req.kinds as { job_kind: string; on: boolean }[];
    const enabled = req.enabled as boolean;
    const widens = (enabled && !this.approvals.enabled) || want.some((k) => k.on && !this.kindOn(k.job_kind));
    const operator = req.by.kind === "operator";
    const kinds = want.map((k) => ({ job_kind: k.job_kind, on: k.on && (operator || this.kindOn(k.job_kind)) }));
    if (!this.save((s) => s.setApprovals({ ...s.approvals, enabled: operator ? enabled : enabled && s.approvals.enabled, kinds }))) return { error: STORE_CLOSED };
    for (const r of this.records()) {
      if (r.state === "queued" && (!this.approvals.enabled || !this.kindOn(r.kind)) && !this.end(r, { state: "cancelled", code: "kind_off" }, now)) return { error: STORE_CLOSED };
    }
    return widens && !operator ? { error: ERR.notOperator } : { data: {} };
  }

  /** C13: never a link, a parameter, a file, a key or a fingerprint. */
  private read(now: number): Record<string, unknown> {
    if (this.store) this.sweep(now);
    if (!this.store) {
      const kinds = [...this.kinds.values()].map((d) => ({ job_kind: d.kind, on: false, state: "off", reason: null, paused_at: null, next_start_at: null, max_result_bytes: d.max_result_bytes, sites: [...d.sites] }));
      return { state: "failed closed", ...closedTexts(this.failure!.failed), store: { bytes: 0, reserved_bytes: 0, max_bytes: LIMITS.store_bytes, excluded: this.failure!.excluded }, gates: [], kinds, callers: [], jobs: [] };
    }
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
    // C13, the job window: each sentence that applies, in the order of the wait reasons, in place of the ready text.
    const left = this.seededWindow ? this.seededWindow.left : this.browser.left?.() ?? null;
    const said = [...this.waitsNow().map((r) => this.waitingText(r)), ...(left === null ? [] : [JOB_WINDOW_TEXTS.left(left)])].join(" ");
    const texts = !ready ? READ_TEXTS.starting : said === "" ? READ_TEXTS.ready : { agent_text: said, operator_text: said };
    return {
      state: ready ? "ready" : "starting", ...texts,
      store: { bytes: s.bytes, reserved_bytes: s.reserved, max_bytes: LIMITS.store_bytes, excluded: this.store.excluded },
      gates: boxGates(facts.gates), kinds, callers, jobs,
    };
  }

  /** Tests and the fake only (seed.ts). */
  seedState(o: { gates?: { quiet_until: number | null; battery: boolean; at: number } | null; browserOff?: boolean; controlOff?: boolean; starting?: string | null; seen?: boolean;
    opening?: string | null; windowWait?: string | null;
    window?: { extension_update: boolean; incognito_access: boolean; step: string; left: string | null } | null; waitingSent?: WaitingReason | null }): void {
    if (o.gates !== undefined) this.gates = o.gates;
    if (o.browserOff !== undefined) this.browserOff = o.browserOff;
    if (o.controlOff !== undefined) this.controlOff = o.controlOff;
    if (o.starting !== undefined) this.starting = o.starting;
    if (o.opening !== undefined) this.opening = o.opening === null ? null : { job_id: o.opening, ac: new AbortController(), waiting: false };
    if (o.windowWait !== undefined) {
      const pages: JobPages = { open: async () => { throw new Error("a seeded wait has no tab"); } };
      this.windowWait = o.windowWait === null ? null : { job_id: o.windowWait, until: Number.MAX_SAFE_INTEGER, pages, reason: "private_window" };
      if (o.windowWait !== null && this.opening?.job_id === o.windowWait) this.opening.waiting = true;
    }
    if (o.window !== undefined) this.seededWindow = o.window;
    if (o.waitingSent !== undefined) this.waitingSent = o.waitingSent;
    if (o.seen) { this.seen.kinds = true; this.seen.callers = true; this.seen.gates = true; }
  }

  /** Tests and the fake only. */
  get storeForSeed(): JobStore | null { return this.store; }
}
