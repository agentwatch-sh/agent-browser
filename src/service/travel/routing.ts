// The serving box's routing of remote scopes (C11 and C12, the travel) as pure pieces, so that tests reach them without the
// Mac: which scopes are a travel's, the guard that keeps them off the main branches, the service part that hands the remote
// items to the travels, and the leftovers of a travel's end.

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { REMOTE_SCOPE } from "../../relay/scopes.ts";
import type { ServicePart } from "../part.ts";
import { isJobScope } from "../jobs/kinds.ts";
import { sessionsMark } from "../unit/sessions.ts";
import { isTravelKey } from "../control.ts";
import type { ServingTravels } from "./serving.ts";

/**
 * A scope that only a travel's Chrome serves: with the serving role, each remote scope but a job's (`jobs/<kind>`). Never read
 * with the scope's liveness: a scope that is listed, not live or ended is refused, never given a main branch.
 */
export const travelScope = (scope: string, serving: boolean): boolean => serving && REMOTE_SCOPE.test(scope) && !isJobScope(scope);

/** One branch of a hook: `main` runs only for a scope that is no travel's. */
export function byRoute<R>(routed: boolean, travel: () => R, main: () => R): R { return routed ? travel() : main(); }

/** The part that gives the remote items of each set_sessions and each session_ended to the serving box's travels (first in order). */
export function travelItemsPart(serving: ServingTravels): ServicePart {
  return {
    ops: {},
    setSessions: (req) => serving.items((req.remote ?? []) as { scope: string; travel?: string | null }[]),
    sessionEnded: (scope) => serving.ended(scope),
  };
}

const MARK = /^sessions-mark-(t-[0-9a-f]{16})\.json$/;

/** The left mark of a travel's session files goes with the travel (the folder is gone). */
export function removeTravelMark(state: string, travel: string): void {
  if (isTravelKey(travel)) rmSync(sessionsMark(state, travel), { force: true });
}

/** The service's start: each mark of a travel with no folder under `travel.noindex` goes. */
export function sweepTravelMarks(state: string, folders: readonly string[], log: (line: string) => void): number {
  let n = 0;
  let names: string[] = [];
  try { names = readdirSync(state); } catch { return 0; }
  for (const f of names) {
    const m = MARK.exec(f);
    if (m === null || folders.includes(m[1])) continue;
    try { rmSync(join(state, f), { force: true }); n++; } catch (e) { log(`travel serving: a left mark of a travel cannot be removed (${(e as NodeJS.ErrnoException).code ?? "error"})`); }
  }
  return n;
}
