// C13, "The kinds of v1": the job window and the tabs of a job's scope `jobs/<kind>` on the service's agent browser. The
// scope book names the scope with the kind's sites only while the job runs (stage1c.ts, jobStarts and jobEnds), and the
// job's one connection to the model has the remote admission, so C11's rule removes Chrome's own copy of the job's file.
// The job's window is the model's (C11, the job window): its Target.createTarget opens it with the kind's cookies.

import { JOB_POPUP_EVENT, JOB_WINDOW_TEXT, type Model } from "../../relay/model.ts";
import type { Release, WindowLock } from "../fetch/lock.ts";
import { cdpPages, PageError, type CdpEvent, type JobCdp, type JobPages, type JobTab, type WindowOutcome } from "./page.ts";

/** `job` keys the job's own row of the scope: a late end of one job never ends another job's scope. */
export type JobScopes = { jobStarts(job: string, scope: string, hosts: readonly string[]): Promise<void>; jobEnds(job: string): void };

/** A CDP connection inside the service: the model's own connection object, with no socket. */
function modelCdp(model: Model, scope: string): { cdp: JobCdp; close(): Promise<void>; settled(ms: number): Promise<boolean> } {
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const listeners = new Set<(m: CdpEvent) => void>();
  let next = 1, closed: string | null = null, ended!: () => void;
  const gone = new Promise<void>((r) => { ended = r; });
  const end = (why: string) => {
    if (closed !== null) return;
    closed = why;
    for (const p of pending.values()) p.reject(new PageError(why));
    pending.clear();
    ended();
  };
  const conn = model.open(scope, {
    send: (text) => {
      const m = JSON.parse(text);
      if (typeof m.id === "number") {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(new Error(String(m.error.message))); else p.resolve(m.result ?? {});
        return;
      }
      for (const f of [...listeners]) f(m);
    },
    close: () => end("the agent browser closed the job's connection"),
  }, null, "remote");
  return {
    cdp: {
      send: (method, params = {}, sessionId) => {
        if (closed !== null) return Promise.reject(new PageError(closed));
        const id = next++;
        return new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          void model.onMessage(conn, { id, method, params, ...(sessionId ? { sessionId } : {}) });
        });
      },
      listen: (f) => { listeners.add(f); return () => { listeners.delete(f); }; },
      closed: gone,
    },
    close: async () => { end("the job's connection closed"); await model.close(conn); },
    settled: (ms) => model.downloadsSettled?.(conn, ms) ?? Promise.resolve(true),
  };
}

function bySignal<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new PageError("the job's time is over")); return; }
    const stop = () => reject(new PageError("the job's time is over"));
    signal.addEventListener("abort", stop, { once: true });
    p.then((v) => { signal.removeEventListener("abort", stop); resolve(v); }, (e) => { signal.removeEventListener("abort", stop); reject(e); });
  });
}

/** The receiver's hello feature of the job window (C4): without it a job waits `extension_update` (C13). */
export const JOB_FEATURE = "job";
/** On a Mac the job window needs this receiver or a later one (C10's step 7 and the job's background tab), else `extension_update` (C13). */
export const JOB_MAC_RECEIVER = "0.3.25";
/** Dotted numbers compared part by part; a missing or odd version counts as older. */
export function versionAtLeast(v: string | null | undefined, min: string): boolean {
  const parse = (x: string) => (/^\d+(\.\d+)*$/.test(x) ? x.split(".").map(Number) : null);
  const a = typeof v === "string" ? parse(v) : null, b = parse(min)!;
  if (a === null) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** C4's channel main of the Chrome that runs the jobs: `job_end`, waited from its send, and the end of the service's import. */
export type JobWindowLink = {
  job(op: "job_end", body: Record<string, unknown>, waitMs: number): Promise<Record<string, unknown>>;
  /**
   * Resolves when no import of the service to that Chrome runs. The receiver's channel main runs one request at a time,
   * so `job_cookies` and `job_end` wait behind an import of up to 115 s; the job's 10 s waits start at its end (C13).
   */
  afterImport(): Promise<void>;
};

/** C13, the order at the job's end: `job_end`'s wait, its next try, its whole time, and a left window's tries. */
export const JOB_END = { waitMs: 10_000, retryMs: 500, totalMs: 20_000, leftEveryMs: 30_000, downloadsMs: 10_000 } as const;
export type JobEndLimits = { -readonly [K in keyof typeof JOB_END]: number };

/** The receiver's refusals of the job window that keep the job queued (C10, the job window; C13's wait reasons). */
const WAITS: readonly [string, "private_window" | "incognito_access"][] = [["another private window is open", "private_window"], ["not allowed in incognito", "incognito_access"]];
/** C10's step 7 on a Mac (receiver 0.3.25): the receiver's exact answer, and the job ends `window_not_minimized` (C13). */
export const JOB_NOT_MINIMIZED = "job window not minimized";
/** The receiver's refusals before any window opens: no `job_end` follows them. */
const NOT_OPENED = ["bad args", "unknown op", "not connected", JOB_WINDOW_TEXT.noPort];
const TIME_OVER = "the job's time is over";

const whyOf = (e: unknown) => ((e as Error)?.message ?? "an error").slice(0, 200);

export type JobWindowsOptions = {
  scopes: JobScopes; model: () => Model | null; using?: (delta: 1 | -1) => void;
  /** The one private window of the Chrome (shared with its sign-in act, PageFetch and card payment), or null. */
  lock: () => WindowLock | null;
  link: () => JobWindowLink | null;
  log: (line: string) => void;
  limits?: Partial<JobEndLimits>; sleep?: (ms: number) => Promise<void>;
};

/**
 * The engine's `pages` (engine.ts) on the service's model, for one Chrome: each job's window, tab and end, the one
 * private window (lock.ts) and a job window that a failed `job_end` left (C13, a `job_end` that fails). `model` is null
 * while the agent door has none. `using` counts the jobs whose connection is open, for the stop by use.
 */
export class ServiceJobWindows {
  private leftWindow: { why: string; link: number; opens: number; timer: NodeJS.Timeout } | null = null;
  /** The job whose Target.createTarget runs: the model says when its window opened (windowOpened). */
  private current: { scope: string; opened: () => void } | null = null;
  private readonly limits: JobEndLimits;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly o: JobWindowsOptions;

  constructor(o: JobWindowsOptions) {
    this.o = o;
    this.limits = { ...JOB_END, ...o.limits };
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  left(): string | null {
    const l = this.leftWindow;
    if (l === null) return null;
    const m = this.o.model();
    // The receiver ends a left job window at each act's or fetch's open, which fails while that window stays (C10).
    if (m === null || m.actPort().link() !== l.link || (m.privateOpens?.() ?? l.opens) !== l.opens) { this.clearLeft(null); return null; }
    return l.why;
  }

  /** The model's job window opened (its JobWindowPort's `opened`), for the job whose Target.createTarget runs. */
  windowOpened(scope: string): void { if (this.current?.scope === scope) this.current.opened(); }

  stop(): void { if (this.leftWindow) clearTimeout(this.leftWindow.timer); this.leftWindow = null; }

  private clearLeft(line: string | null): void {
    if (!this.leftWindow) return;
    clearTimeout(this.leftWindow.timer);
    this.leftWindow = null;
    if (line) this.o.log(line);
  }

  private async jobEnd(waitMs: number): Promise<true | string> {
    const link = this.o.link();
    if (!link) return "the agent browser has no link";
    try {
      const a = await link.job("job_end", {}, waitMs);
      return Number.isSafeInteger(a?.closed) ? true : "no count of closed tabs";
    } catch (e) { return whyOf(e); }
  }

  private leave(why: string, link: number): void {
    this.clearLeft(null);
    const timer = setTimeout(() => void this.retryLeft(), this.limits.leftEveryMs);
    timer.unref?.();
    this.leftWindow = { why, link, opens: this.o.model()?.privateOpens?.() ?? 0, timer };
  }

  private async retryLeft(): Promise<void> {
    const l = this.leftWindow;
    if (l === null || this.left() === null) return;
    await this.o.link()?.afterImport();
    const r = await this.jobEnd(this.limits.waitMs);
    if (this.leftWindow !== l) return;
    if (r === true) { this.clearLeft("jobs: the job window that a job_end left is closed"); return; }
    this.leave(r, l.link);
  }

  /** The next holder of the one private window ends a left job window first (lock.ts, at most its leftMs). */
  private leftEnd(): () => Promise<void> {
    return async () => {
      if (this.left() === null) return;
      await this.o.link()?.afterImport();
      if (await this.jobEnd(this.limits.waitMs) === true) this.clearLeft("jobs: the job window that a job_end left is closed before the next private window");
    };
  }

  pages(scope: string, sites: readonly string[], job: string): JobPages {
    let conn: ReturnType<typeof modelCdp> | null = null, last: ReturnType<typeof modelCdp> | null = null;
    let tab: JobTab | null = null, over = false, closing: Promise<void> | null = null;
    let release: Release | null = null, target: string | undefined, opened = false, link = 0, scoped = false, ended: Promise<void> | null = null;
    let unsupported!: (code: "popup_not_supported" | "download_not_held") => void;
    const failure = new Promise<"popup_not_supported" | "download_not_held">((r) => { unsupported = r; });
    const closeConn = async () => {
      const c = conn;
      conn = null;
      if (!c) return;
      try { await c.close(); } finally { this.o.using?.(-1); }
    };
    const closeTab = () => closing ??= (async () => {
      try { await tab?.close(); } finally { await closeConn(); }
    })();
    const endScope = () => { if (scoped) { scoped = false; this.o.scopes.jobEnds(job); } };
    const free = () => { const r = release; release = null; r?.(); };
    /** C13, the order at the job's end: the model's downloads of the job, job_end (once more after retryMs while it fails, at most totalMs after the service's import), then the lock and the scope. */
    const endWindow = () => ended ??= (async () => {
      over = true;
      let left: (() => Promise<void>) | undefined;
      try {
        if (!opened) return;
        // C11's removal of Chrome's copy finds the file through its item, which job_end drops with the private context.
        if (last && !(await last.settled(this.limits.downloadsMs))) this.o.log(`jobs: job ${job}: the downloads of its tabs did not end within ${this.limits.downloadsMs / 1000} s before job_end`);
        await this.o.link()?.afterImport();
        const until = Date.now() + this.limits.totalMs;
        let why = "";
        for (let first = true; ; first = false) {
          if (!first) await this.sleep(this.limits.retryMs);
          const left0 = until - Date.now();
          if (!first && left0 <= 0) break;
          const r = await this.jobEnd(Math.max(1, Math.min(this.limits.waitMs, left0)));
          if (r === true) { this.clearLeft(null); return; }
          why = r;
          if (Date.now() + this.limits.retryMs >= until) break;
        }
        this.o.log(`jobs: job ${job}: job_end failed for ${this.limits.totalMs / 1000} s (${why}); the job window stays, and the service tries again every ${this.limits.leftEveryMs / 1000} s`);
        this.leave(why, link);
        left = this.leftEnd();
      } finally {
        const r = release;
        release = null;
        r?.(left);
        endScope();
      }
    })();
    return {
      window: async (w) => {
        if (target !== undefined || over) return { t: "failed", opened, why: "a job opens one window" };
        const lock = this.o.lock();
        if (lock === null) return { t: "failed", opened: false, why: "the agent browser has no private window" };
        release = await lock.job(w.signal, w.waiting);
        if (release === null) return { t: "aborted" };
        w.granted();
        // A failed close of the connection changes no outcome: the window's end still runs.
        const fail = async (opened0: boolean, why: string): Promise<WindowOutcome> => {
          opened ||= opened0;
          await closeConn().catch(() => {});
          if (!opened) await endWindow();
          return why === JOB_NOT_MINIMIZED ? { t: "failed", opened, why, code: "window_not_minimized" } : { t: "failed", opened, why };
        };
        const why = (e: unknown) => (w.signal.aborted ? TIME_OVER : whyOf(e));
        // The row stays over the tries of a job that waits (C13's private_window), and goes at its end also when its start failed.
        if (!scoped) {
          scoped = true;
          try { await bySignal(this.o.scopes.jobStarts(job, scope, sites), w.signal); } catch (e) { return fail(false, why(e)); }
        }
        const model = this.o.model();
        if (model === null || model.notReady() !== null || model.noList(scope)) return fail(false, "the agent browser has no list for the job's scope");
        link = model.actPort().link();
        conn = last = modelCdp(model, scope);
        conn.cdp.listen((m) => {
          if (m.method !== JOB_POPUP_EVENT) return;
          this.o.log(`jobs: job ${job}: a page used a new window in a way that the job cannot follow (${String((m.params as any)?.what ?? "").slice(0, 200)})`);
          unsupported("popup_not_supported");
        });
        this.o.using?.(1);
        this.current = { scope, opened: () => w.opened?.() };
        try {
          ({ targetId: target } = await bySignal(conn.cdp.send("Target.createTarget", { url: "about:blank", background: true }), w.signal) as { targetId: string });
          opened = true;
          return { t: "open" };
        } catch (e) {
          const text = why(e);
          const wait = w.signal.aborted ? undefined : WAITS.find(([t]) => text.includes(t));
          if (wait) { await closeConn().catch(() => {}); free(); return { t: "wait", reason: wait[1] }; }
          // Once windows.create went, a window may be open: job_end ends it (also after the model's own refusal).
          return fail(!NOT_OPENED.some((t) => text.includes(t)), text);
        } finally { this.current = null; }
      },
      open: async (url, w) => {
        if (over) throw new PageError(TIME_OVER);
        if (target === undefined || conn === null) throw new PageError("the job window is not open");
        if (tab !== null) throw new PageError("a job opens one tab");
        const t = await cdpPages(conn.cdp, { sites, target }).open(url, { ...w, notHeld: () => {
          this.o.log(`jobs: job ${job}: Chrome started a download of its pages that did not pass the job's hold`);
          unsupported("download_not_held");
        } });
        if (over) { await t.close(); throw new PageError(TIME_OVER); }
        tab = t;
        return { ...t, close: closeTab };
      },
      end: async () => {
        over = true;
        await closeTab();
      },
      failure: () => failure,
      endWindow,
    };
  }
}
