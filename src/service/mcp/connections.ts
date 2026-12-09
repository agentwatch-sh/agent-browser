// The browser connections of each MCP session in a scope's worker (contract C11, the transport of the MCP path: a tool
// call's time limit). The worker numbers each session's connections, and a tool call runs on the connection that is open
// when the call reaches the MCP, or on the next one when none is open then (the MCP makes one connection for all of its
// calls). So the close at a call's limit, or after its cancel's grace, closes only the connection that the call runs
// on, never a newer one that a later call opened. Plain bookkeeping, with no Playwright: the worker (worker.ts) and the
// tests' worker (test/fixtures/mcp-hang-worker.ts) use it.

const callKey = (sid: string, id: unknown) => `${sid} ${JSON.stringify(id ?? null)}`;

export class Connections<B> {
  private readonly open = new Map<string, { n: number; browser: B }>();
  private readonly made = new Map<string, number>();
  private readonly calls = new Map<string, number>();

  /** A new connection of the session, which takes the next number: the connection that it replaces, if one was open. */
  opened(sid: string, browser: B): B | undefined {
    const n = (this.made.get(sid) ?? 0) + 1;
    this.made.set(sid, n);
    const old = this.open.get(sid);
    this.open.set(sid, { n, browser });
    return old?.browser;
  }

  /** The session's open connection, if one is open. */
  current(sid: string): B | undefined { return this.open.get(sid)?.browser; }

  /** A connection of the session ended by itself (its `disconnected`): it is no longer the open one. */
  ended(sid: string, browser: B): void { if (this.open.get(sid)?.browser === browser) this.open.delete(sid); }

  /** The session's open connection leaves, for its close. */
  take(sid: string): { n: number; browser: B } | undefined {
    const o = this.open.get(sid);
    this.open.delete(sid);
    return o;
  }

  /** A tools/call reaches the MCP: the number of the connection that it runs on. */
  call(sid: string, id: unknown): number {
    const n = this.open.get(sid)?.n ?? (this.made.get(sid) ?? 0) + 1;
    this.calls.set(callKey(sid, id), n);
    return n;
  }

  /** The MCP answered the call. */
  answered(sid: string, id: unknown): void { this.calls.delete(callKey(sid, id)); }

  /** Whether the session's open connection is the one that the call runs on. The call is forgotten: one check each. */
  runsOn(sid: string, id: unknown): boolean {
    const n = this.calls.get(callKey(sid, id));
    this.calls.delete(callKey(sid, id));
    return n !== undefined && this.open.get(sid)?.n === n;
  }

  /** The session ends. */
  forget(sid: string): void {
    this.open.delete(sid);
    this.made.delete(sid);
    for (const k of [...this.calls.keys()]) if (k.startsWith(`${sid} `)) this.calls.delete(k);
  }
}
