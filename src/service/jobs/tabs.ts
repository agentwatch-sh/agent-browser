// C13, "The kinds of v1": the tabs of a job's scope `jobs/<kind>` on the service's agent browser. The scope book names the
// scope with the kind's sites only while the job runs (stage1c.ts, jobStarts and jobEnds), and the job's one connection
// to the model has the remote admission, so C11's rule removes Chrome's own copy of the job's file.

import type { Model } from "../../relay/model.ts";
import { cdpPages, PageError, type CdpEvent, type JobCdp, type JobPages, type JobTab } from "./page.ts";

/** `job` keys the job's own row of the scope: a late end of one job never ends another job's scope. */
export type JobScopes = { jobStarts(job: string, scope: string, hosts: readonly string[]): Promise<void>; jobEnds(job: string): void };

/** A CDP connection inside the service: the model's own connection object, with no socket. */
function modelCdp(model: Model, scope: string): { cdp: JobCdp; close(): Promise<void> } {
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

/**
 * The engine's `pages` (engine.ts) on the service's model. `model` is null while the agent door has none. `using` counts
 * the jobs whose connection is open, for the stop by use. `mark` (C13's O25, unit/sessions.ts): the mark of the session
 * files of the model's profile; a mark that cannot be written ends the open before the tab exists.
 */
export function serviceJobPages(o: { scopes: JobScopes; model: () => Model | null; using?: (delta: 1 | -1) => void; mark?: () => void }): (scope: string, sites: readonly string[], job: string) => JobPages {
  return (scope, sites, job) => {
    let conn: { cdp: JobCdp; close(): Promise<void> } | null = null;
    let tab: JobTab | null = null, over = false, began = false, closing: Promise<void> | null = null;
    const end = async () => {
      const c = conn;
      conn = null;
      try { if (c) await c.close(); } finally {
        if (c) o.using?.(-1);
        o.scopes.jobEnds(job);
      }
    };
    const closeTab = () => closing ??= (async () => {
      try { await tab?.close(); } finally { await end(); }
    })();
    return {
      open: async (url, w) => {
        if (over) throw new PageError("the job's time is over");
        if (began) throw new PageError("a job opens one tab");
        began = true;
        try {
          await bySignal(o.scopes.jobStarts(job, scope, sites).catch((e: unknown) => { throw e instanceof PageError ? e : new PageError((e as Error).message); }), w.signal);
          const model = o.model();
          if (model === null || model.notReady() !== null || model.noList(scope)) throw new PageError("the agent browser has no list for the job's scope");
          try { o.mark?.(); } catch (e) { throw new PageError(`the mark of the agent browser's session files cannot be written (${(e as NodeJS.ErrnoException).code ?? (e as Error).name})`); }
          conn = modelCdp(model, scope);
          o.using?.(1);
          const t = await cdpPages(conn.cdp, { sites }).open(url, w);
          if (over) { await t.close(); throw new PageError("the job's time is over"); }
          tab = t;
          return { ...t, close: closeTab };
        } catch (e) {
          await end();
          throw e;
        }
      },
      end: async () => {
        over = true;
        await closeTab();
      },
    };
  };
}
