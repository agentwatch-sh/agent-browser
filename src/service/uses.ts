import type { Req } from "./control.ts";
import type { ServicePart } from "./part.ts";

export const SCOPE_USES_FEATURE = "scope_uses";

export type ScopeUse = { cdp: number; calls: number; last: number | null };

export type UsesSource = {
  read(): Map<string, ScopeUse>;
  forget(scope: string): void;
};

export class ScopeWaits implements UsesSource {
  private readonly by = new Map<string, { cdp: number; calls: number; last: number | null }>();
  private readonly live: (scope: string) => boolean;

  constructor(live: (scope: string) => boolean = () => true) { this.live = live; }

  async wait<T>(scope: string, kind: "cdp" | "calls", run: () => Promise<T>): Promise<T> {
    if (!this.live(scope)) return run();
    let e = this.by.get(scope);
    if (!e) this.by.set(scope, e = { cdp: 0, calls: 0, last: null });
    const mine = e;
    mine[kind]++;
    mine.last = Date.now();
    try { return await run(); }
    finally { mine[kind]--; mine.last = Date.now(); }
  }

  read(): Map<string, ScopeUse> {
    return new Map([...this.by].map(([scope, e]) => [scope, { cdp: e.cdp, calls: e.calls, last: e.last }]));
  }

  forget(scope: string): void { this.by.delete(scope); }
}

export type UsesPartOptions = { sources: readonly UsesSource[] };

export class UsesPart implements ServicePart {
  readonly ops: ServicePart["ops"] = {};
  private readonly o: UsesPartOptions;

  private live = new Set<string>();

  constructor(o: UsesPartOptions) { this.o = o; }

  features(): readonly string[] { return [SCOPE_USES_FEATURE]; }

  status(): Record<string, unknown> {
    const sum = new Map<string, ScopeUse>();
    for (const source of this.o.sources) {
      for (const [scope, u] of source.read()) {
        const had = sum.get(scope);
        if (!had) { sum.set(scope, { ...u }); continue; }
        had.cdp += u.cdp;
        had.calls += u.calls;
        if (u.last !== null && (had.last === null || u.last > had.last)) had.last = u.last;
      }
    }
    const uses = new Map<string, { cdp: number; calls: number; last_ms: number }>();
    for (const [scope, u] of sum) if (u.last !== null && this.live.has(scope)) uses.set(scope, { cdp: u.cdp, calls: u.calls, last_ms: u.last });
    return { uses: Object.fromEntries(uses) };
  }

  sessionEnded(scope: string): void { this.live.delete(scope); this.forget(scope); }

  nameEnded(scope: string): void { this.live.delete(scope); this.forget(scope); }

  private forget(scope: string): void { for (const s of this.o.sources) s.forget(scope); }

  setSessions(req: Req): void {
    const named = new Set([...((req.sessions ?? []) as { scope: string }[]), ...((req.remote ?? []) as { scope: string }[])].map((x) => x.scope));
    for (const scope of named) if (!this.live.has(scope)) this.forget(scope);
    for (const scope of this.live) if (!named.has(scope)) this.forget(scope);
    this.live = named;
  }
}
