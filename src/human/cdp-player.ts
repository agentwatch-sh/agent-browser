// The CDP player (board ab-t30.3; the input design, sections 4.6 and 11.1; C11 "The input stage", the timestamps and the
// rate): it sends a plan's events over a `send` function, each one at its time with its timestamp, and it never waits
// for the answer of a move before it sends the next one, so Chromium puts the moves of one frame into one pointermove
// with their samples, as for a real mouse. Its I/O is the `send` function and the clock, both arguments.
//
// - The timestamp: a person's input latency before the send, `(now - latency) / 1000`, with `now` the monotonic clock
//   less its offset to the wall clock (StampOffset). Chrome 151 and later map a CDP timestamp with the wall and the
//   monotonic clock at the event's arrival (input_handler.cc, GetEventTimeTicks), so `now` must follow the wall clock.
//   On Linux it is on a whole ms of the X server's clock (X11's event times are whole ms of the monotonic clock), on the
//   Mac it keeps its fraction. It comes from the send, never from the plan, so no event has a time in the future. The
//   latency is drawn once for each plan (a device's latency over one path; first value 3 to 5 ms), and for each single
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
/** The wall clock (whole ms, as Date.now()) and the monotonic clock (ms) of the system's timestamps. A test gives fakes. */
export type StampClocks = { wall: () => number; mono: () => number };

/** The monotonic clock (ms): on Linux the clock of the X server's event times and of Chrome's TimeTicks. */
const monoMs = () => Number(process.hrtime.bigint()) / 1e6;
/** The reads of clockOffsetMs: the median of this many edges of Date.now() whose two monotonic reads are this close (ms). */
const OFFSET_READS = 5, OFFSET_BRACKET_MS = 0.005;
/**
 * C11, the timestamps: how far (ms) `mono - Date.now()` at a send may lie outside [offset, offset + 1). It must stay
 * above a read's own error, OFFSET_BRACKET_MS / 2.
 */
const OFFSET_TOL_MS = 0.05;

/**
 * The offset (ms) of the monotonic clock to the wall clock (board ab-t30.15): the monotonic time at a change of `now()`
 * (Date.now(), whole ms), less that ms. The median of OFFSET_READS changes whose monotonic reads before and after are
 * at most OFFSET_BRACKET_MS apart (a read that the box cuts with a delay is left out); when fewer are in OFFSET_READS *
 * 4 changes, of the OFFSET_READS with the closest reads. About 5 ms of reads.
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

type Read = { m: number; d: number; m2: number };
/**
 * The offset of the monotonic clock to the wall clock for the system's timestamps (C11, the timestamps). Chrome 151 and
 * later map a CDP timestamp with the clocks at the event's arrival, and `mono - wall` moves at a step of the wall clock
 * (a clock set, a resume) and on the Mac also with a slow drift: Node's monotonic clock there (mach_continuous_time) gets
 * no NTP rate correction, while Linux's CLOCK_MONOTONIC gets the wall clock's.
 */
class StampOffset {
  private g: number | undefined;
  private readonly c: StampClocks;
  constructor(c: StampClocks) { this.c = c; }
  /** The offset for a new plan: the last read while it agrees, else a new read (5 to 20 ms, synchronous). */
  forPlan(): number {
    if (this.g === undefined || !this.agrees(this.g, this.read())) this.g = clockOffsetMs(this.c.wall, this.c.mono);
    return this.g;
  }
  read(): Read { const m = this.c.mono(), d = this.c.wall(); return { m, d, m2: this.c.mono() }; }
  /**
   * Whether some instant between the read's two monotonic reads has `mono - wall` within OFFSET_TOL_MS of `g`, so that
   * a delay between the reads never fails it. When it fails, the next plan reads again.
   */
  agrees(g: number, r: Read): boolean {
    if (r.m - r.d < g + 1 + OFFSET_TOL_MS && r.m2 - r.d >= g - OFFSET_TOL_MS) return true;
    if (this.g === g) this.g = undefined;
    return false;
  }
}
const systemOffset = new StampOffset({ wall: () => Date.now(), mono: monoMs });

/**
 * The offset of the system's timestamps now (C11, the timestamps): a Linux timestamp is a whole ms of the X server's
 * clock less it, and Chrome's X11 events have whole ms of that clock, so a page sees whole-ms gaps also to the X
 * server's own events (the event at an activation).
 */
export function xGridMs(): number { return systemOffset.forPlan(); }

export type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export type PlayerOptions = {
  clock?: Clock;
  /** A test's epoch time (ms) of the send, in place of the system's. */
  stamp?: () => number;
  /** With no test's stamp: the clocks of the system's stamp (a test's fakes, with an offset of this player's own). */
  stampClocks?: StampClocks;
  /** The input latency (ms), drawn once for each plan. */
  latencyMs: readonly [number, number];
  /** Timestamps in whole ms (Linux). */
  wholeMs: boolean;
  /** With wholeMs and a test's stamp: the timestamps are whole ms of a clock this many ms ahead of the wall clock (0). */
  gridMs?: number;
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
  private readonly send: Send;
  private readonly o: PlayerOptions;
  private readonly offset: StampOffset | undefined;
  /**
   * The plan of the last send and its offset (C11, the timestamps): a plan is the run of sends with one latency, as the
   * stage gives each send of an action the action's latency. With no offset (a failed check inside the plan), the rest
   * of the plan has Date.now().
   */
  private plan: { key: unknown; g: number | undefined } | undefined;
  constructor(send: Send, o: PlayerOptions) {
    this.send = send;
    this.o = o;
    this.clock = o.clock ?? systemClock;
    this.offset = o.stamp ? undefined : o.stampClocks ? new StampOffset(o.stampClocks) : systemOffset;
  }

  /** The CDP timestamp of an event sent now (seconds): a latency before the send, on a whole ms of the grid when wholeMs. */
  timestamp(latency = this.latency()): number { return this.ms(latency, latency) / 1000; }
  private ms(latency: number, plan: unknown): number {
    const whole = this.o.wholeMs, off = this.offset;
    if (!off) {
      const ms = this.o.stamp!() - latency, grid = this.o.gridMs ?? 0;
      return whole ? Math.round(ms + grid) - grid : ms;
    }
    let p = this.plan;
    if (!p || p.key !== plan) p = this.plan = { key: plan, g: off.forPlan() };
    const r = off.read();
    if (p.g !== undefined && !off.agrees(p.g, r)) p.g = undefined;
    if (p.g === undefined) return whole ? Math.round(r.d - latency) : r.d - latency;
    return whole ? Math.round(r.m2 - latency) - p.g : r.m2 - p.g - latency;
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
    const lat = this.o.latencyPerEvent ? undefined : o.latency ?? this.latency(), plan = lat ?? {};
    const settle = () => Promise.all(pending);
    for (const s of samples) {
      const due = Math.max(t0 + s.t * scale, last + gap), wait = due - this.clock.now();
      if (wait > 0) await (o.until ? Promise.race([this.clock.sleep(wait), o.until]) : this.clock.sleep(wait));
      if (failed) break;
      if (o.stop?.()) { stopped = true; ended = true; break; }
      if (flight.n >= this.o.maxInFlight) { stopped = true; break; }
      try { this.o.before?.(); } catch (e) { await settle(); throw e; }
      const p = this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: s.x, y: s.y, button: "none", buttons: 0, ...extra, timestamp: this.ms(lat ?? this.latency(), plan) / 1000 });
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
