// The CDP player (board ab-t30.3; the input design, sections 4.6 and 11.1; C11 "The input stage", the timestamps and the
// rate): it sends a plan's events over a `send` function, each one at its time with its timestamp, and it never waits
// for the answer of a move before it sends the next one, so Chromium puts the moves of one frame into one pointermove
// with their samples, as for a real mouse. Its I/O is the `send` function and the clock, both arguments.
//
// - The timestamp: a person's input latency before the send, `(now - latency) / 1000`, with `now` the monotonic clock
//   less its offset to the wall clock. From Chromium 151.0.7908, Chrome maps a CDP timestamp with the wall and
//   monotonic clocks at the event's arrival (input_handler.cc, GetEventTimeTicks), so `now` follows the wall clock. On
//   Linux it is on a whole ms of the X server's clock (X11's event times are whole ms of the monotonic clock), on the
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
/** A test's fakes: `wall` in whole ms, as Date.now(); `mono` in ms; `drift` in ms per ms, as MAC_DRIFT. */
export type StampClocks = { wall: () => number; mono: () => number; maxAgeMs?: number; drift?: number };

/** The monotonic clock (ms): on Linux the clock of the X server's event times and of Chrome's TimeTicks. */
const monoMs = () => Number(process.hrtime.bigint()) / 1e6;
/** The reads of clockOffsetMs: the median of this many edges of Date.now() whose two monotonic reads are this close (ms). */
const OFFSET_READS = 5, OFFSET_BRACKET_MS = 0.005;
/** Above a read's own error, OFFSET_BRACKET_MS / 2. */
const OFFSET_TOL_MS = 0.05;
/**
 * C11, the timestamps: 1 + this + PLAN_WIDEN_MAX_MS stays below STAGE_LATENCY_MS's low end (3), or an event can be in
 * the future.
 */
const OFFSET_KEEP_MS = 0.5;
/** C11's drift of Node's monotonic clock against the wall clock on the Mac (ms per ms). */
const MAC_DRIFT = 50e-6;
/** MAC_DRIFT over STAGE_ACTION_MAX_MS (relay/stage.ts, which imports this module); a test ties the two. */
const PLAN_WIDEN_MAX_MS = MAC_DRIFT * 25_000;
/**
 * C11, the timestamps: a send in the range has a page time at most 1 + OFFSET_KEEP_MS + PLAN_WIDEN_MAX_MS ms after
 * `mono - latency` (on Linux its two roundings, 1 ms, in place of the widening), and `Date.now() - latency` lies at
 * most 1 ms before it, so only a send this close after the plan's last send in the range can get an earlier page time.
 */
const SWITCH_ORDER_MS = 1 + OFFSET_KEEP_MS + PLAN_WIDEN_MAX_MS + 1;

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
const near = (g: number, r: Read, tol: number) => r.m - r.d < g + 1 + tol && r.m2 - r.d >= g - tol;
/**
 * The offset of the monotonic clock to the wall clock for the system's timestamps (C11, the timestamps). From Chromium
 * 151.0.7908, Chrome maps a CDP timestamp with the clocks at the event's arrival, and `mono - wall` moves at a step of
 * the wall clock (a clock set, a resume) and on the Mac also with a slow drift: Node's monotonic clock there
 * (mach_continuous_time) gets no NTP rate correction, while Linux's CLOCK_MONOTONIC gets the wall clock's.
 */
class StampOffset {
  private g: number | undefined;
  private readAt = 0;
  private stale = false;
  private readonly c: StampClocks;
  private readonly maxAgeMs: number;
  private readonly drift: number;
  constructor(c: StampClocks) {
    this.c = c;
    const mac = process.platform === "darwin";
    this.maxAgeMs = c.maxAgeMs ?? (mac ? 5000 : Infinity);
    this.drift = c.drift ?? (mac ? MAC_DRIFT : 0);
  }
  get last(): number | undefined { return this.g; }
  forPlan(): { g: number; at: number } {
    const r = this.read();
    if (this.g === undefined || this.stale || r.m2 - this.readAt > this.maxAgeMs || !near(this.g, r, OFFSET_TOL_MS)) {
      this.g = clockOffsetMs(this.c.wall, this.c.mono);
      this.readAt = this.c.mono();
      this.stale = false;
    }
    return { g: this.g, at: r.m2 };
  }
  read(): Read { const m = this.c.mono(), d = this.c.wall(); return { m, d, m2: this.c.mono() }; }
  keep(g: number, r: Read, sincePlan: number): number | undefined {
    if (near(g, r, OFFSET_TOL_MS)) return g;
    if (g === this.g) this.stale = true;
    return near(g, r, OFFSET_KEEP_MS + Math.min(this.drift * sincePlan, PLAN_WIDEN_MAX_MS)) ? g : undefined;
  }
}
const systemOffset = new StampOffset({ wall: () => Date.now(), mono: monoMs });

/**
 * The offset of the system's timestamps now (C11, the timestamps): a Linux timestamp is a whole ms of the X server's
 * clock less it, and Chrome's X11 events have whole ms of that clock, so a page sees whole-ms gaps also to the X
 * server's own events (the event at an activation).
 */
export function xGridMs(): number { return systemOffset.forPlan().g; }
/** The offset that the system's timestamps read last, with no read. */
export function stampOffsetMs(): number | undefined { return systemOffset.last; }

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
 * The input stage's options of one path (C11 "The input stage"): `latency`, the plan's own input latency; `plan`, the
 * stage's action (C11, the timestamps: a plan; with none, the path is a plan of its own); `inFlight`, the moves of the
 * tab without an answer, shared by its paths (STAGE_MOVES_IN_FLIGHT is a bound for each tab); `stop`, checked before
 * each send (the plan ended); `until`, which ends the wait for the next move's time and for the answers.
 */
export type MovesOptions = { latency?: number; plan?: object; inFlight?: { n: number }; stop?: () => boolean; until?: Promise<unknown> };
type Plan = { key: object; g: number | undefined; at: number; last?: number; keptAt?: number };

export class CdpPlayer {
  private readonly clock: Clock;
  private readonly send: Send;
  private readonly o: PlayerOptions;
  private readonly offset: StampOffset | undefined;
  /** C11, the timestamps: one offset for each plan, and none after a step of the wall clock inside it. */
  private plan: Plan | undefined;
  constructor(send: Send, o: PlayerOptions) {
    this.send = send;
    this.o = o;
    this.clock = o.clock ?? systemClock;
    this.offset = o.stamp ? undefined : o.stampClocks ? new StampOffset(o.stampClocks) : systemOffset;
  }

  /**
   * The CDP timestamp of an event sent now (seconds): a latency before the send, on a whole ms of the grid when
   * wholeMs. `plan`: the stage's action; with none, the event is a plan of its own.
   */
  timestamp(latency = this.latency(), plan?: object): number { return this.ms(latency, this.begin(plan ?? {})) / 1000; }
  private begin(key: object): Plan | undefined {
    if (this.offset && this.plan?.key !== key) this.plan = { key, ...this.offset.forPlan() };
    return this.offset && this.plan;
  }
  private ms(latency: number, p: Plan | undefined): number {
    const whole = this.o.wholeMs, off = this.offset;
    if (!off || !p) {
      const ms = this.o.stamp!() - latency, grid = this.o.gridMs ?? 0;
      return whole ? Math.round(ms + grid) - grid : ms;
    }
    const r = off.read();
    if (p.g !== undefined) p.g = off.keep(p.g, r, r.m2 - p.at);
    let ms: number;
    if (p.g !== undefined) {
      ms = whole ? Math.round(r.m2 - latency) - p.g : r.m2 - p.g - latency;
      p.keptAt = r.m2;
    } else {
      ms = whole ? Math.round(r.d - latency) : r.d - latency;
      // Out of the range only Date.now() bounds `mono - wall`, and Chrome maps each event with the clocks at its
      // arrival: a later timestamp can be in the page's future.
      if (p.keptAt !== undefined && r.m2 - p.keptAt < SWITCH_ORDER_MS) ms = Math.min(Math.max(ms, whole ? Math.ceil(p.last!) : p.last!), r.d);
    }
    return (p.last = ms);
  }
  private latency(): number { return uniform(this.o.random, this.o.latencyMs[0], this.o.latencyMs[1]); }

  /** One event, with its timestamp (a plan's latency and plan, when given), after the `before` check; answer awaited. */
  async event(method: string, params: Record<string, unknown>, latency?: number, plan?: object): Promise<unknown> {
    this.o.before?.();
    return this.send(method, { ...params, timestamp: this.timestamp(latency, plan) });
  }

  /**
   * The moves of a plan (mouseMoved, with `extra` fields such as buttons and modifiers), each at its time from now, none
   * awaited before the next; then the answers of all of them. `stopped`: a move was due while maxInFlight waited, and
   * the player sent no more (the caller sends its own last event).
   */
  async moves(samples: readonly Sample[], extra: Record<string, unknown> = {}, o: MovesOptions = {}): Promise<MovesResult> {
    const plan = this.begin(o.plan ?? {});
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
