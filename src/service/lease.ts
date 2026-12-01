// The recording lease: C12, "The recording lease" and the row `set_lease`. The relay enforces it (src/relay/lease.ts).

import { leaseTime, type LeaseHold, type RelayLease } from "../relay/lease.ts";
import { ERR, type Answer, type Req } from "./control.ts";
import type { ServicePart } from "./part.ts";
import type { Clock } from "./stage1c.ts";

export const RECORDING_LEASE_FEATURE = "recording_lease";
export const LEASE_OPS = ["set_lease"] as const;
export const LEASE_ERR = { past: "lease ends in the past", long: "lease longer than 30 minutes" } as const;
export const LEASE_MAX_MS = 30 * 60_000 + 5_000;
// Node's timer limit: a longer delay fires after 1 ms.
const TIMER_MAX_MS = 2_147_483_647;

/** C12: `until_ms` is read on the clock of the box, so `now` is the wall clock, not a monotonic one. */
export const WALL_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export function leaseError(scope: string, untilMs: number, live: (scope: string) => boolean, now: number): string | null {
  if (!live(scope)) return ERR.noSession;
  if (untilMs <= now) return LEASE_ERR.past;
  if (untilMs - now > LEASE_MAX_MS) return LEASE_ERR.long;
  return null;
}

type End = "time" | "null" | "session_ended" | "set_sessions";

export type LeasePartOptions = {
  live: (scope: string) => boolean;
  close: (holder: string, untilMs: number) => number;
  log: (line: string) => void;
  clock?: Clock;
};

export class LeasePart implements ServicePart, RelayLease {
  readonly ops: ServicePart["ops"] = { set_lease: (req: Req) => this.set(req) };
  private readonly o: LeasePartOptions;
  private readonly clock: Clock;
  private hold: LeaseHold | null = null;
  private timer: unknown = null;

  constructor(o: LeasePartOptions) { this.o = o; this.clock = o.clock ?? WALL_CLOCK; }

  features(): readonly string[] { return [RECORDING_LEASE_FEATURE]; }

  now(): number { return this.clock.now(); }

  held(): LeaseHold | null { return this.hold !== null && this.hold.until_ms > this.clock.now() ? this.hold : null; }

  status(): Record<string, unknown> {
    const h = this.held();
    return { lease: h === null ? null : { scope: h.scope, until_ms: h.until_ms } };
  }

  private set(req: Req): Answer {
    if (req.scope === null) { this.end("null"); return { data: {} }; }
    const scope = req.scope as string, until = req.until_ms as number, now = this.clock.now();
    const error = leaseError(scope, until, this.o.live, now);
    if (error !== null) return { error };
    if (this.hold !== null && this.held() === null) this.end("time");
    const last = this.hold;
    this.stopTimer();
    this.hold = { scope, until_ms: until };
    this.arm(until, now);
    const closed = this.o.close(scope, until);
    this.o.log(`lease: the scope ${scope} holds the agent browser until ${until} (${leaseTime(until)})${last ? `, in place of the lease of ${last.scope} until ${last.until_ms}` : ""}; it closed ${closed} connection(s) of other scopes`);
    return { data: {} };
  }

  private arm(until: number, now: number): void {
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      const at = this.clock.now();
      if (at < until) this.arm(until, at); else this.end("time");
    }, Math.min(until - now, TIMER_MAX_MS));
  }

  private end(cause: End): void {
    const h = this.hold;
    this.stopTimer();
    this.hold = null;
    if (h === null) return;
    this.o.log(`lease: the lease of the scope ${h.scope} until ${h.until_ms} ended (${h.until_ms <= this.clock.now() ? "time" : cause}); it closed 0 connection(s) of other scopes`);
  }

  private stopTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  // A remote scope never comes in session_ended (C12, the field rules): its end here is a set_sessions that dropped it.
  sessionEnded(scope: string): void { if (this.hold?.scope === scope) this.end(scope.includes("/") ? "set_sessions" : "session_ended"); }

  setSessions(req: Req): void {
    const holder = this.hold?.scope;
    if (holder === undefined) return;
    const named = [...(req.sessions as { scope: string }[]), ...((req.remote ?? []) as { scope: string }[])].some((x) => x.scope === holder);
    if (!named) this.end("set_sessions");
  }

  stop(): void { this.stopTimer(); }
}
