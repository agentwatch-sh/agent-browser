// The recording lease at the agent door: C12, "The recording lease"; C11, the refusals, step 8 of the order of the
// checks, and "When a connection ends". The service keeps the lease (src/service/lease.ts).

export type LeaseHold = { readonly scope: string; readonly until_ms: number };

export type RelayLease = { held(): LeaseHold | null; now(): number };

export const leaseTime = (untilMs: number): string => `${new Date(Math.ceil(untilMs / 1000) * 1000).toISOString().slice(0, 19)}Z`;

export const retryAfter = (untilMs: number, now: number): number => Math.max(1, Math.ceil((Math.ceil(untilMs / 1000) * 1000 - now) / 1000));

// A WebSocket close reason holds at most 123 bytes.
export const leaseCloseReason = (untilMs: number): string => `The agent browser is held by another session's recording until ${leaseTime(untilMs)}`;

export const leaseRefusalText = (untilMs: number): string => `${leaseCloseReason(untilMs)}. Connect again after that time.`;

export function leaseRefusal(lease: RelayLease | undefined, scope: string): { body: string; retryAfter: number } | null {
  const hold = lease?.held() ?? null;
  if (hold === null || hold.scope === scope) return null;
  const now = lease!.now();
  if (hold.until_ms <= now) return null;
  return { body: leaseRefusalText(hold.until_ms), retryAfter: retryAfter(hold.until_ms, now) };
}
