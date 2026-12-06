// The facts of the model for C11's checks 1, 5 and 6 of the card payment (contract C11, the card payment; board ab-sta.6,
// the plan's Task 5a): PayRequests' `world` (request.ts) over the model's act port (model.ts, actPort).
//
// - Check 1: the readiness text, as the sign-in act's check 1 (the model's notReady).
// - Check 5: the scope's list covers the origin's host (relay/scopes.ts, covers), with the entries of the scope's list
//   in the last allowlist line; a scope with no list covers no host. A scope of a repo profile has the list "*" (C11, the
//   repo profiles: the access): the public host class minus the box's own names.
// - Check 6: the scope's tabs with their URLs as Chrome gives them (tabs.get for each tab of the scope that a client
//   sees); PayRequests keeps the tabs of the request's origin, and a known provider's hosted payment page stops the
//   request, as the origin or when no tab shows the origin (board ab-sta.14). A tab whose read fails has no URL, so it
//   counts for no origin.

import { covers } from "../../relay/scopes.ts";
import type { PayTab, PayWorld } from "./request.ts";

/** What the model gives the payment's checks (model.ts, actPort), or the service's router to the scope's model. */
export interface PayWorldPort {
  /** C11's readiness text of the scope's model, or null when ready. */
  notReady(scope: string): string | null;
  /** The entries of the scope's list in the last allowlist line, or null for a scope with no list. */
  entries(scope: string): readonly string[] | null;
  /**
   * The scope's tabs that a client of the scope sees, each with its URL (empty when its read failed) and the model's link
   * of the read; null when the link changed during the read.
   */
  tabs(scope: string): Promise<(PayTab & { link: number })[] | null>;
}

/** The real PayWorld of the service. */
export function payWorld(port: PayWorldPort): PayWorld {
  return {
    notReady: (scope) => port.notReady(scope),
    covers: (scope, host) => covers(port.entries(scope) ?? [], host),
    tabs: async (scope) => {
      const all = await port.tabs(scope).catch(() => []);
      if (all === null) return null;
      return (Array.isArray(all) ? all : []).filter((t) => t !== null && typeof t === "object" && Number.isInteger(t.id) && typeof t.url === "string");
    },
  };
}
