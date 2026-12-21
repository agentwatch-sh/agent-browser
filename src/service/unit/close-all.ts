// C12, the stops; C4's close_all (receiver 0.3.33). Chrome writes its cookie and site-data changes in batches, and a
// SIGTERM drops the batch that it has not written yet; once its last window closes, Chrome writes it.

import type { ReceiverErrorKind } from "../receiver.ts";

export const CLOSE_ALL_FEATURE = "close_all";
export const CLOSE_ALL_OP = "close_all";
/** C4: the receiver answers close_all within its own 2 s; one more second covers the link's way. */
export const CLOSE_ALL_WAIT_MS = 3_000;
/** Chromium 156 wrote the batch within 250 ms of its last window's close (a SIGTERM at 0 ms lost it); 4 times that. */
export const CLOSE_SETTLE_MS = 1_000;
/** C12: the service's own stop on Linux has 10 s (TimeoutStopSec=10): 2 s of writes, this, then 5 s + 2 s of signals. */
export const CLOSE_SHUTDOWN_MS = 500;
/** C12: on a Mac launchd gives the service's own stop 20 s (its default ExitTimeOut): 8 s of writes, this, then 5 s + 2 s. */
export const CLOSE_SHUTDOWN_MS_MAC = 2_000;
/** The helpers of a Chrome that exited by itself can outlive it for a moment. */
export const CLOSE_HELPERS_MS = 2_000;
const POLL_MS = 50;

export type CloseLink = {
  connected(): boolean;
  features(): ReadonlySet<string>;
  request(op: string, body: Record<string, unknown>, waitMs: number, o?: { sameConnection?: boolean }): Promise<unknown>;
};

export type CloseFirst = {
  link: CloseLink | null;
  alive: () => boolean;
  /** Any process of the profile, the helpers too. */
  helpers?: () => boolean;
  who: string;
  log: (line: string) => void;
  clock: () => number;
  sleep: (ms: number) => Promise<void>;
  /** The close's request and settle together, at most. */
  totalMs?: number;
};

const why = (e: unknown): string => {
  const kind = (e as { kind?: ReceiverErrorKind })?.kind;
  if (typeof kind === "string" && /^[a-z]{1,20}$/.test(kind)) return kind;
  const name = (e as Error)?.name;
  return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "Error";
};

/** C4: `listed` false, or `closed` below `windows`, says that the close may have written nothing. */
function shortOf(a: unknown): string | null {
  const x = (a ?? {}) as { listed?: unknown; windows?: unknown; closed?: unknown };
  if (x.listed === false) return "its extension could not list its windows";
  const n = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null);
  const windows = n(x.windows), closed = n(x.closed);
  return windows !== null && closed !== null && closed < windows ? `its extension closed ${closed} of its ${windows} windows` : null;
}

/** True: the Chrome exited by itself, and no signal may follow. It never throws, and leaves no unhandled promise. */
export async function closeFirst(o: CloseFirst): Promise<boolean> {
  const exited = async () => {
    for (const end = o.clock() + CLOSE_HELPERS_MS; o.helpers?.() && o.clock() < end;) await o.sleep(POLL_MS);
    return true;
  };
  if (!o.alive()) return exited();
  const box: { done: boolean; failed: string | null; opened: boolean; short: string | null } = { done: false, failed: null, opened: false, short: null };
  const lostLine = (reason: string) => o.log(`${o.who}: its windows did not close before the stop (${reason}); what its pages wrote in the last seconds (cookies, site data) may be lost`);
  const closed = async () => {
    const runs = o.alive();
    if (box.short !== null) lostLine(box.short);
    else {
      // C4: `opened` 1 when the Chrome had no window of the default context, so the receiver opened one to close.
      const what = box.opened ? "its windows closed (it had none, so its extension opened one first)" : "its windows closed";
      o.log(runs ? `${o.who}: ${what}; its Chrome still runs after the settle time, so the stop signals it` : `${o.who}: ${what}, and its Chrome exited by itself`);
    }
    return runs ? false : exited();
  };
  const lost = (reason: string) => { lostLine(reason); return false; };
  let up = false, feature = false;
  try { up = o.link?.connected() === true; feature = up && o.link!.features().has(CLOSE_ALL_FEATURE); } catch {}
  if (!up) return lost("its extension is not linked");
  if (!feature) return lost("its extension has no close_all");
  const last = o.clock() + (o.totalMs ?? CLOSE_ALL_WAIT_MS + CLOSE_SETTLE_MS);
  const waitMs = Math.max(1, Math.ceil(Math.min(CLOSE_ALL_WAIT_MS, last - o.clock())));
  let sent: Promise<unknown>;
  try { sent = Promise.resolve(o.link!.request(CLOSE_ALL_OP, {}, waitMs, { sameConnection: true })); } catch (e) { sent = Promise.reject(e); }
  const req = sent.then((a) => { box.opened = (a as { opened?: unknown } | null)?.opened === 1; box.short = shortOf(a); }, (e) => { box.failed = why(e); }).finally(() => { box.done = true; });
  // On Linux a headed Chrome exits with its last window, often before the answer comes: its exit ends the wait.
  for (const end = o.clock() + waitMs; !box.done && o.alive() && o.clock() < end;) await Promise.race([req, o.sleep(POLL_MS)]);
  if (!o.alive()) return closed();
  if (!box.done) return lost(`no answer to close_all in ${waitMs / 1000} s`);
  if (box.failed !== null) return lost(`close_all failed: ${box.failed}`);
  for (const end = Math.min(o.clock() + CLOSE_SETTLE_MS, last); o.alive() && o.clock() < end;) await o.sleep(POLL_MS);
  return closed();
}
