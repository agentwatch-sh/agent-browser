// C12, the stops; C4's close_all (receiver 0.3.33). Chrome writes its cookie and site-data changes in batches, and a
// SIGTERM drops the batch that it has not written yet; on Linux, once its last window closes, Chrome writes it.

import type { ReceiverErrorKind } from "../receiver.ts";

export const CLOSE_ALL_FEATURE = "close_all";
export const CLOSE_ALL_OP = "close_all";
/** C4: the receiver answers close_all within its own 2 s; one more second covers the link's way. */
export const CLOSE_ALL_WAIT_MS = 3_000;
/** Chromium 156 wrote the batch within 250 ms of its last window's close (a SIGTERM at 0 ms lost it); 4 times that. */
export const CLOSE_SETTLE_MS = 1_000;
/** C12: the service's own stop on Linux has 10 s (TimeoutStopSec=10): 2 s of writes, this, then 5 s + 2 s of signals. */
export const CLOSE_SHUTDOWN_MS = 500;
/**
 * C12: on a Mac launchd gives the service's own stop 20 s (its default ExitTimeOut): 8 s of writes, this, then 5 s + 2 s.
 * With --exit-timeout the plist's ExitTimeOut holds a wait after this too (part.ts, exitWaitMs).
 */
export const CLOSE_SHUTDOWN_MS_MAC = 2_000;
/** The helpers of a Chrome that exited by itself can outlive it for a moment. */
export const CLOSE_HELPERS_MS = 2_000;
/** C12, the stops on a Mac: Chrome commits a cookie change at most 30 s after it; one second more. */
export const WRITE_WAIT_MS = 31_000;
/**
 * C12, the stops on a Mac: the reasons of a stop that waits for the Chrome's last write (a profile's or a travel's stop by
 * idle, cap, program or travel; the shared profile's and the blanket Chrome's stop by use, `idle`, or for a restart,
 * `move`). Every other stop is urgent: it does not wait, and it ends a wait that runs.
 */
export const WRITE_WAIT_STOPS: ReadonlySet<string> = new Set(["idle", "cap", "program", "travel", "move"]);
const POLL_MS = 50;
const DROPPED: ReceiverErrorKind = "dropped";

/** The Chrome's last write that the service knows: `ago` ms before the read, and what it was in a log line's words. */
export type LastWrite = { ago: number; what: string };

/**
 * A Mac's stop (C12, the stops): its reason, its Chrome's last write, read once as the stop begins, and the urgent stop's
 * cut. `until`: the latest end of the wait on the stop's clock, read at each poll, since the service's own stop with
 * --exit-timeout can set it while a wait runs; with it a stop of any reason waits (the service's own stop then waits).
 */
export type MacStopWait = { why: string; last: () => LastWrite | null; cut: () => boolean; until?: () => number };
/** What a part gives its Chrome's stop for the wait on a Mac (MacStopWait); a Linux Chrome takes none. */
export type StopWrites = { last?: () => LastWrite | null; cut?: () => boolean; until?: () => number };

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
  /**
   * A Mac's stop: with a reason of WRITE_WAIT_STOPS and a known write, the stop waits after the close until WRITE_WAIT_MS
   * after that write, at most WRITE_WAIT_MS in all, and an urgent stop's `cut` ends the wait. Linux passes none.
   */
  mac?: MacStopWait;
  /** C12, the stops: the stop sends no close_all, for this reason in a log line's words; a Mac's wait still runs. */
  noClose?: string;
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

const helpersGone = async (o: CloseFirst): Promise<true> => {
  for (const end = o.clock() + CLOSE_HELPERS_MS; o.helpers?.() && o.clock() < end;) await o.sleep(POLL_MS);
  return true;
};

/** True: the Chrome exited by itself, and no signal may follow. It never throws, and leaves no unhandled promise. */
export async function closeFirst(o: CloseFirst): Promise<boolean> {
  // Read as the stop begins: the close's own time counts in the wait.
  const write = o.mac && (WRITE_WAIT_STOPS.has(o.mac.why) || o.mac.until !== undefined) ? lastWriteAt(o, o.mac) : null;
  const exited = await (o.noClose === undefined ? closeOnly(o) : noClose(o, o.noClose));
  return exited || write === null ? exited : writeWait(o, o.mac!, write);
}

async function noClose(o: CloseFirst, reason: string): Promise<boolean> {
  o.log(`${o.who}: the stop sends no close_all: ${reason}`);
  return o.alive() ? false : helpersGone(o);
}

/** The last write's time on the stop's clock, or null: no write known, or one WRITE_WAIT_MS or more ago. */
function lastWriteAt(o: CloseFirst, m: MacStopWait): { at: number; what: string } | null {
  let w: LastWrite | null = null;
  try { w = m.last(); } catch {}
  if (w === null || typeof w.ago !== "number" || !(w.ago < WRITE_WAIT_MS)) return null;
  return { at: o.clock() - Math.max(0, w.ago), what: w.what };
}

/** True: the Chrome exited by itself during the wait, and no signal may follow. */
async function writeWait(o: CloseFirst, m: MacStopWait, w: { at: number; what: string }): Promise<boolean> {
  const full = w.at + WRITE_WAIT_MS, cut = () => { try { return m.cut(); } catch { return true; } };
  const until = () => { try { return m.until?.() ?? Infinity; } catch { return -Infinity; } };
  const end = () => Math.min(full, until());
  if (o.clock() >= end() || cut()) return false;
  const bound = end() < full, s = Math.ceil((end() - o.clock()) / 1000);
  // A Mac Chrome keeps its profile after its last window, so the close makes no teardown write its cookies; only its
  // commit timer does, at most 30 s after a change (Google Chrome 159 on macOS 27, measured 2026-12-21).
  o.log(bound ? `${o.who}: the stop waits ${s} s before its signal, not until ${WRITE_WAIT_MS / 1000} s after ${w.what}: the service's stop must end before launchd's ExitTimeOut; on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`
    : `${o.who}: the stop waits ${s} s before its signal, until ${WRITE_WAIT_MS / 1000} s after ${w.what}: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`);
  while (o.alive() && o.clock() < end() && !cut()) await o.sleep(POLL_MS);
  if (!o.alive()) { o.log(`${o.who}: its Chrome exited by itself during the wait`); return helpersGone(o); }
  if (o.clock() < end()) o.log(`${o.who}: an urgent stop ended the wait; the stop signals its Chrome now`);
  else if (!bound && end() < full) o.log(`${o.who}: the service's stop ended the wait at its bound, before launchd's ExitTimeOut; the stop signals its Chrome now`);
  return false;
}

async function closeOnly(o: CloseFirst): Promise<boolean> {
  const exited = () => helpersGone(o);
  if (!o.alive()) return exited();
  const box: { done: boolean; failed: string | null; opened: boolean; short: string | null } = { done: false, failed: null, opened: false, short: null };
  const LOST = "what its pages wrote in the last seconds (cookies, site data) may be lost";
  const lostLine = (reason: string) => o.log(`${o.who}: its windows did not close before the stop (${reason}); ${LOST}`);
  const closed = async () => {
    const runs = o.alive();
    if (box.failed === DROPPED) {
      const what = `its link closed during the close (close_all failed: ${DROPPED})`;
      o.log(runs ? `${o.who}: ${what}; its Chrome still runs after the settle time, so the stop signals it, and ${LOST}` : `${o.who}: ${what}, and its Chrome exited by itself`);
    } else if (box.short !== null) lostLine(box.short);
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
  // On a Mac the Chrome side closed the link during close_all at both measured travel stops (Chrome 159, 2026-12-22).
  if (box.failed !== null && box.failed !== DROPPED) return lost(`close_all failed: ${box.failed}`);
  for (const end = Math.min(o.clock() + CLOSE_SETTLE_MS, last); o.alive() && o.clock() < end;) await o.sleep(POLL_MS);
  return closed();
}
