// C13, "The queue and the gates": the rule of each queued job.

import { BOX_GATES, pollAfter, WAIT_REASONS, type BoxGate, type WaitReason } from "./vocab.ts";

export type Queued = { readonly job_id: string; readonly kind: string; readonly created_at: number };
export type QueueFacts = {
  /** Whole seconds. */
  readonly now: number;
  readonly running: boolean;
  /** The job for which the agent browser starts now. */
  readonly starting: string | null;
  /** The job whose job window opens now, or waits to open (C13, the kinds of v1): it holds every other job. */
  readonly opening?: string | null;
  /** The job whose job window waits for the one private window (C13's `private_window`). */
  readonly windowWait?: string | null;
  readonly paused: (kind: string) => boolean;
  /** C13's `browser_held`: the kind needs the agent browser, which cannot serve a job now. */
  readonly browserHeld: (kind: string) => boolean;
  /** C13's `extension_update` and `incognito_access`: the kind needs the job window, which cannot open on this Chrome now. */
  readonly extensionUpdate?: (kind: string) => boolean;
  readonly incognitoAccess?: (kind: string) => boolean;
  readonly gates: Readonly<Record<BoxGate, boolean>>;
  readonly quiet_until: number | null;
};
export type Wait = { readonly wait_reason: WaitReason | null; readonly not_before: number | null; readonly poll_after_s: number };

const UNKNOWN_END: ReadonlySet<string> = new Set(WAIT_REASONS.filter((r) => r.end === "unknown").map((r) => r.reason));

export const queueOrder = (a: Queued, b: Queued) => (a.created_at !== b.created_at ? a.created_at - b.created_at : a.job_id < b.job_id ? -1 : a.job_id > b.job_id ? 1 : 0);

export const boxGates = (g: Readonly<Record<BoxGate, boolean>>): BoxGate[] => BOX_GATES.filter((x) => g[x]);

/** `jobs`: none past its expiry (an expired job holds no other job). */
export function queueView(jobs: readonly Queued[], f: QueueFacts): Map<string, Wait> {
  const out = new Map<string, Wait>();
  // C13, the row of browser_held: a gate with a known end wins.
  const knownGate = BOX_GATES.some((g) => f.gates[g] && !UNKNOWN_END.has(g));
  const opening = f.opening ?? null;
  // A job of a paused kind, or of a kind that browser_held, extension_update or incognito_access holds, holds no job of
  // another kind (C13, one at a time).
  let earlier = false;
  for (const j of [...jobs].sort(queueOrder)) {
    const paused = f.paused(j.kind), browserHeld = f.browserHeld(j.kind);
    const update = f.extensionUpdate?.(j.kind) === true, incognito = f.incognitoAccess?.(j.kind) === true;
    const holds: Record<WaitReason, boolean> = {
      kind_paused: paused, ...f.gates,
      browser_held: browserHeld && !knownGate,
      browser_starting: f.starting === j.job_id,
      extension_update: update,
      incognito_access: incognito,
      one_at_a_time: f.running || (f.starting !== null && f.starting !== j.job_id) || (opening !== null && opening !== j.job_id) || earlier,
      private_window: (f.windowWait ?? null) === j.job_id,
    };
    if (!paused && !browserHeld && !update && !incognito) earlier = true;
    const held = WAIT_REASONS.filter((r) => holds[r.reason]).map((r) => r.reason);
    const not_before = held.some((r) => UNKNOWN_END.has(r)) ? null : f.gates.quiet_window ? f.quiet_until : f.now;
    out.set(j.job_id, { wait_reason: held[0] ?? null, not_before, poll_after_s: pollAfter(not_before, f.now) });
  }
  return out;
}
