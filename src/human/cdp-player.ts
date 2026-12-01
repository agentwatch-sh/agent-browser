// The CDP player (board ab-t30.3; the input design, sections 4.6 and 11.1; C11 "The input stage", the timestamps and the
// rate): it sends a plan's events over a `send` function, each one at its time with its timestamp, and it never waits
// for the answer of a move before it sends the next one, so Chromium puts the moves of one frame into one pointermove
// with their samples, as for a real mouse. Its I/O is the `send` function and the clock, both arguments.
//
// - The timestamp: a person's input latency before the send, `(now - latency) / 1000`. On Linux `now` is the monotonic
//   clock less its offset to the wall clock, read once for each Chrome as each Chrome process reads its own
//   (ChromeOffset), and the timestamp is on a whole ms of the X server's clock (X11's event times are whole ms of the
//   monotonic clock). On the Mac `now` is the fine wall clock, with its fraction. It comes from the send, never from
//   the plan, so no event has a time in the future.
//   The latency is drawn once for each plan (a device's latency over one path; first value 3 to 5 ms), and for each single
//   event: measured on the Linux server (the harness, ab-t30.3), one latency for each event gave a wider spread of sample gaps
//   and fewer samples per pointermove (1.66 against 1.83 on XTEST's paths).
// - The rate: each move at its planned time (one each 8 ms at 125 Hz), times `scale` (agent-browser's moveScale).
// - The bound: at most `maxInFlight` (STAGE_MOVES_IN_FLIGHT, 8) moves without an answer. When a move is due while that
//   many wait (a page with an open dialog, a busy renderer), the player stops the path and says so; the caller sends
//   its own last event.
// - An error of an event stops the plan: no later event of it goes, and the error is the plan's.

import type { Sample } from "./path.ts";
import { uniform, type Random } from "./random.ts";

/** The player's clock: `now` in ms for the schedule, `sleep` to wait. A test gives a fake one. */
export type Clock = { now(): number; sleep(ms: number): Promise<void> };
export const systemClock: Clock = { now: () => performance.now(), sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms))) };
export const macStamp = () => performance.timeOrigin + performance.now();

/** The monotonic clock (ms): on Linux the clock of the X server's event times and of Chrome's TimeTicks. */
const monoMs = () => Number(process.hrtime.bigint()) / 1e6;
/**
 * The reads of clockOffsetMs: the median of this many edges of Date.now(); the reads end at this many edges whose two
 * monotonic reads are this close (ms).
 */
const OFFSET_READS = 5, OFFSET_BRACKET_MS = 0.005;

/**
 * The offset (ms) of the monotonic clock to the wall clock (board ab-t30.15): the monotonic time at a change of `now()`
 * (Date.now(), whole ms), less that ms. The median of the OFFSET_READS changes whose monotonic reads before and after
 * are the closest (a read that the box cuts with a delay is left out). The reads end at OFFSET_READS changes with reads
 * at most OFFSET_BRACKET_MS apart, or at OFFSET_READS * 4 changes. About 5 ms of reads.
 */
export function clockOffsetMs(now: () => number = Date.now, mono: () => number = monoMs): number {
  const reads: { v: number; w: number }[] = [];
  let narrow = 0;
  for (let i = 0; i < OFFSET_READS * 4 && narrow < OFFSET_READS; i++) {
    // `m` is read before the last read of d0, `after` after the first read of the next ms: the change is between them.
    let m = mono();
    const d0 = now();
    for (;;) {
      const next = mono(), d = now();
      if (d !== d0) {
        const after = mono(), w = after - m;
        reads.push({ v: (m + after) / 2 - d, w });
        if (w <= OFFSET_BRACKET_MS) narrow++;
        break;
      }
      m = next;
    }
  }
  const best = reads.sort((a, b) => a.w - b.w).slice(0, OFFSET_READS).map((r) => r.v).sort((a, b) => a - b);
  return best[Math.floor(best.length / 2)];
}

/**
 * The offset of the monotonic clock to the wall clock for one Chrome (C11, the timestamps), read at its first use after
 * each reset: the service resets it at each start or adoption of that Chrome. Each Chrome process maps a CDP timestamp
 * to its TimeTicks by its own offset, which it reads once (`TimeTicks::UnixEpoch()`), so a step of the wall clock after
 * that read moves no TimeTicks of that Chrome, and a Chrome that starts after the step has another offset.
 */
export class ChromeOffset {
  private v: number | undefined;
  get(): number { return (this.v ??= clockOffsetMs()); }
  reset(): void { this.v = undefined; }
}
/** The main Chrome's (the unit's, which the acts and the CLI use too) and the blanket Chrome's. */
export const mainOffset = new ChromeOffset(), blanketOffset = new ChromeOffset();
export function xGridMs(): number { return mainOffset.get(); }

export type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export type PlayerOptions = {
  clock?: Clock;
  /** The epoch time (ms) of the send, a test's. */
  stamp?: () => number;
  /** The input latency (ms), drawn once for each plan. */
  latencyMs: readonly [number, number];
  /** Timestamps in whole ms (Linux). */
  wholeMs: boolean;
  /**
   * With wholeMs: the timestamps are whole ms of a clock this many ms ahead of the wall clock. By default the X server's
   * clock (the offset) with the system's stamp, and 0 (the epoch's whole ms) with a test's stamp.
   */
  gridMs?: number;
  /**
   * With wholeMs and no test's stamp: the offset of the player's Chrome (by default mainOffset), read once by the player
   * for its stamp and its grid.
   */
  offset?: ChromeOffset;
  random: Random;
  /** STAGE_MOVES_IN_FLIGHT. */
  maxInFlight: number;
  /** A factor on the plan's times (agent-browser's inputTiming.moveScale; 1 for a person's rate). */
  scale?: number;
  /** The least time between two sends (ms), whatever the scale: a page's event (a navigation) is read between two moves. */
  minGapMs?: number;
  /** Runs before each send (agent-browser's guard); a throw stops the plan. */
  before?: () => void;
  /** One latency for each move, not one for all the moves of a plan (only for a measurement). */
  latencyPerEvent?: boolean;
};

/**
 * `stopped`: a move was due while maxInFlight waited, or `stop` said so, or `until` ended the wait for the answers; then
 * the player sent no more (the caller sends its own last event). `ended`: the caller's `stop` or `until` ended it.
 */
export type MovesResult = { sent: number; stopped: boolean; ended?: boolean };
/**
 * The input stage's options of one path (C11 "The input stage"): `latency`, the plan's own input latency; `inFlight`,
 * the moves of the tab without an answer, shared by its paths (STAGE_MOVES_IN_FLIGHT is a bound for each tab); `stop`,
 * checked before each send (the plan ended); `until`, which ends the wait for the next move's time and for the answers.
 */
export type MovesOptions = { latency?: number; inFlight?: { n: number }; stop?: () => boolean; until?: Promise<unknown> };

export class CdpPlayer {
  private readonly clock: Clock;
  private readonly stamp: () => number;
  private readonly send: Send;
  private readonly o: PlayerOptions;
  private readonly grid: number;
  constructor(send: Send, o: PlayerOptions) {
    this.send = send;
    this.o = o;
    this.clock = o.clock ?? systemClock;
    if (o.stamp || !o.wholeMs) {
      this.stamp = o.stamp ?? macStamp;
      this.grid = o.wholeMs ? o.gridMs ?? 0 : 0;
    } else {
      const off = (o.offset ?? mainOffset).get();
      this.stamp = () => monoMs() - off;
      this.grid = o.gridMs ?? off;
    }
  }

  /** The CDP timestamp of an event sent now (seconds): a latency before the send, on a whole ms of the grid when wholeMs. */
  timestamp(latency = this.latency()): number {
    const ms = this.stamp() - latency;
    return (this.o.wholeMs ? Math.round(ms + this.grid) - this.grid : ms) / 1000;
  }
  private latency(): number { return uniform(this.o.random, this.o.latencyMs[0], this.o.latencyMs[1]); }

  /** One event, with its timestamp (a plan's latency when given), after the `before` check; its answer awaited. */
  async event(method: string, params: Record<string, unknown>, latency?: number): Promise<unknown> {
    this.o.before?.();
    return this.send(method, { ...params, timestamp: this.timestamp(latency) });
  }

  /**
   * The moves of a plan (mouseMoved, with `extra` fields such as buttons and modifiers), each at its time from now, none
   * awaited before the next; then the answers of all of them. `stopped`: a move was due while maxInFlight waited, and
   * the player sent no more (the caller sends its own last event).
   */
  async moves(samples: readonly Sample[], extra: Record<string, unknown> = {}, o: MovesOptions = {}): Promise<MovesResult> {
    const t0 = this.clock.now(), scale = this.o.scale ?? 1, gap = this.o.minGapMs ?? 0, pending: Promise<void>[] = [];
    const flight = o.inFlight ?? { n: 0 };
    let sent = 0, stopped = false, ended = false, last = -Infinity, failed: { e: unknown } | undefined;
    const lat = this.o.latencyPerEvent ? undefined : o.latency ?? this.latency();
    const settle = () => Promise.all(pending);
    for (const s of samples) {
      const due = Math.max(t0 + s.t * scale, last + gap), wait = due - this.clock.now();
      if (wait > 0) await (o.until ? Promise.race([this.clock.sleep(wait), o.until]) : this.clock.sleep(wait));
      if (failed) break;
      if (o.stop?.()) { stopped = true; ended = true; break; }
      if (flight.n >= this.o.maxInFlight) { stopped = true; break; }
      try { this.o.before?.(); } catch (e) { await settle(); throw e; }
      const p = this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: s.x, y: s.y, button: "none", buttons: 0, ...extra, timestamp: this.timestamp(lat ?? this.latency()) });
      flight.n++;
      sent++;
      pending.push(p.then(() => { flight.n--; }, (e) => { flight.n--; failed ??= { e }; }));
      last = this.clock.now();
    }
    // A stopped path does not wait for answers that a page with an open dialog never gives (each one has its handler).
    if (stopped) return { sent, stopped, ...(ended ? { ended } : {}) };
    // The caller's end (a dialog, a limit) also ends the wait for the answers.
    if (o.until) {
      const done = await Promise.race([settle().then(() => true), o.until.then(() => false)]);
      if (!done) return { sent, stopped: true, ended: true };
    } else await settle();
    if (failed) throw failed.e;
    return { sent, stopped };
  }
}
