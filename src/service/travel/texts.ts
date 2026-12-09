// The travel's texts: exactly C11's (the repo profiles, the travel) and C12's (the repo profiles, the travel).

export const hhmmUtc = (ms: number) => new Date(ms).toISOString().slice(11, 16);

export const ORIGIN_TEXT = {
  /** With `Retry-After: 60`. */
  away: (box: string, hhmm: string) => `The agent browser of this repo is on another box now (${box}); it comes back by ${hhmm} UTC.`,
  /** The reason of signin/send-text.ts sendText. */
  sendAway: (box: string) => `this repo's browser is on another box now (${box})`,
  lost: (repo: string, box: string, hhmm: string) => `The browser state of the repo ${repo} did not come back from ${box}: its changes there since ${hhmm} UTC are lost, and the repo uses its state from before the trip.`,
  /** C12, the lease at the origin: the origin's `operator_text` names a locked store, each origin over 8 MiB and a damaged record. */
  locked: (repo: string, box: string) => `The stored sign-ins of the repo ${repo} did not travel to ${box}: the store of sign-ins was locked. Unlock it in the Browser pane before the next travel.`,
  unreadable: (repo: string, seconds: number) => `The travel record of the repo ${repo} cannot be read: this repo's agent browser stays on hold until it can (the agent browser tries again every ${seconds} seconds).`,
  damaged: (repo: string) => `The travel record of the repo ${repo} was damaged: the repo uses its state from before the trip, and its changes on another box, if any, are lost.`,
  tooLargeOrigin: (repo: string, box: string, origin: string) => `The storage of ${origin} did not travel to ${box} with the repo ${repo}: it is over the limit (8 MiB for an origin, 64 MiB in all).`,
} as const;

const WHY = {
  no_session: "its own box has no browser of its own for this session",
  access_off: "the repo's browser access is off on its own box",
  no_grant: "the repo has no grant to move here",
  no_pin: "a travel key is new or not pinned; give the grant again",
  key_changed: "a travel key is new or not pinned; give the grant again",
  key_damaged: "a travel key file is damaged",
  too_large: (mib: number | string) => `its state is ${mib} MiB, more than the 64 MiB that a move takes`,
  failed: "its export failed on its own box; try again in a minute",
} as const;

const moved = (why: string) => `The agent browser did not move this repo's browser to this box: ${why}.`;
const away = (box: string, hhmm: string) => `The agent browser of this repo is on another box now (${box}); it comes back by ${hhmm} UTC.`;
const unreachable = "The agent browser cannot reach this repo's own box now; try again in a minute.";
const tooOld = "The agent browser of this repo's own box is too old to move its browser here.";
const inUse = "The agent browser of this repo is in use on its own box now; try again when that use ends.";
const stopped = "The agent browser of this repo is stopped on its own box now; try again when it runs there.";
const otherCode = (code: string) => `its own box refused the move (${code})`;

export const SERVING_TEXT = {
  retryAfterSeconds: 60,
  gettingReady: "The agent browser is getting ready: this repo's browser state travels to this box now; try again in a minute.",
  sharedMode: "The agent browser of this box takes no travel: its repos have no own browsers.",
  inUse, away, stopped, unreachable, tooOld, moved, otherCode,
  why: WHY,
  signInsLost: "The stored sign-ins of this repo are not on this box since its agent browser restarted; they come with the repo's next travel.",
  /** Also an outcome, C11's `travel_unsupported` (an older daemon) and an end's reason (`too_large` with `mib`, `failed`). */
  refused(code: string, f: { reason?: unknown; box?: unknown; back_by_ms?: unknown; mib?: unknown } = {}): string {
    if (code === "unreachable" || code === "busy") return unreachable;
    if (code === "too_old" || code === "travel_unsupported") return tooOld;
    if (code === "too_large") return moved(WHY.too_large(String(f.mib)));
    if (code === "failed") return moved(WHY.failed);
    if (code !== "travel_refused") return moved(otherCode(code));
    const reason = String(f.reason);
    if (reason === "in_use") return inUse;
    if (reason === "stopped") return stopped;
    if (reason === "away") return away(String(f.box), hhmmUtc(Number(f.back_by_ms)));
    const why = Object.hasOwn(WHY, reason) ? WHY[reason as keyof typeof WHY] : otherCode(reason);
    return moved(typeof why === "function" ? why(String(f.mib)) : why);
  },
} as const;
