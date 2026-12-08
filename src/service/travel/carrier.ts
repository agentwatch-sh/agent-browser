// The carrier of the travel: C12, the repo profiles, the travel ("The carrier"). The daemons and the gateways only
// carry: each wait and resend is the service's.

import { ERR, TRAVEL_ANSWER, TRAVEL_FEATURE, travelAnswerFits, type Answer, type DaemonPeer, type Req, type TravelKind } from "../control.ts";

export type { TravelKind };
export type Outcome =
  | { outcome: "ok"; data: Record<string, unknown>; peer_key: string | null }
  | { outcome: "refused"; code: string; data: Record<string, unknown> }
  | { outcome: "unreachable" | "too_old" | "busy" };
export const RESEND_FIRST_MS = 5_000;
export const RESEND_MAX_MS = 60_000;
/** The daemon gives each travel_send a travel_sent within 45 s (C12); 5 s more for the lines. */
export const SENT_WAIT_MS = 50_000;

type Pending = { id: string; box: string; kind: TravelKind; body: Record<string, unknown>; since: number; done: (o: Outcome) => void };
type Conn = { send: (ev: Record<string, unknown>) => void; travel: boolean; keyed: boolean };

export class TravelCarrier {
  private readonly log: (line: string) => void;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pending = new Map<string, Pending>();
  private conn: Conn | null = null;
  private next = 1;
  private stopped = false;

  constructor(o: { log: (line: string) => void; clock?: () => number; sleep?: (ms: number) => Promise<void> }) {
    this.log = o.log;
    this.clock = o.clock ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => { setTimeout(r, ms).unref(); }));
  }

  /** C12: no travel op before travel_key on a connection, so a send waits for keyGiven. */
  connected(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void {
    const conn: Conn = { send, travel: daemon.features.includes(TRAVEL_FEATURE), keyed: false };
    this.conn = conn;
    void daemon.closed.then(() => { if (this.conn === conn) this.conn = null; });
  }

  /** C12: a send goes again on the next connection while it has no outcome. */
  keyGiven(): void {
    const conn = this.conn;
    if (!conn) return;
    conn.keyed = true;
    for (const p of this.pending.values()) this.emit(p);
  }

  /** C11's `travel_unsupported`: the daemon of the connection is older (its hello lacks travel). */
  unsupported(): boolean { return this.conn !== null && !this.conn.travel; }

  send(box: string, kind: TravelKind, body: Record<string, unknown>): Promise<Outcome> {
    if (this.stopped) return Promise.resolve({ outcome: "unreachable" });
    return new Promise<Outcome>((done) => {
      const p: Pending = { id: `s-${this.next++}`, box, kind, body: { ...body }, since: this.clock(), done };
      this.pending.set(p.id, p);
      this.emit(p);
      void this.watch(p);
    });
  }

  event(ev: Record<string, unknown>): boolean {
    if (!this.conn?.travel) return false;
    this.conn.send(ev);
    return true;
  }

  /** The door's shape step does not know the send's kind: its answer's fields are checked here. */
  sent(req: Req): Answer {
    const p = this.pending.get(req.send as string);
    if (!p) { this.log(`travel: the outcome of a send that waits for none: ${String(req.outcome)}`); return { data: {} }; }
    const data = req.data as Record<string, unknown>;
    let o: Outcome;
    if (req.outcome === "ok") {
      if (!travelAnswerFits(p.kind, data) || (p.kind === "start") !== Object.hasOwn(req, "peer_key")) return { error: ERR.bad };
      o = { outcome: "ok", data: Object.fromEntries(TRAVEL_ANSWER[p.kind].map((f) => [f, data[f]])), peer_key: p.kind === "start" ? req.peer_key as string : null };
    } else if (req.outcome === "refused") o = { outcome: "refused", code: req.code as string, data: { ...data } };
    else o = { outcome: req.outcome as "unreachable" | "too_old" | "busy" };
    this.settle(p, o);
    return { data: {} };
  }

  /** C12: after too_old the service sends that message no more. */
  async until(f: () => Promise<Outcome>, alive: () => boolean): Promise<Outcome> {
    let wait = RESEND_FIRST_MS;
    for (;;) {
      const o = await f();
      if ((o.outcome !== "unreachable" && o.outcome !== "busy") || !alive()) return o;
      await this.sleep(wait);
      if (!alive()) return o;
      wait = Math.min(wait * 2, RESEND_MAX_MS);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const p of [...this.pending.values()]) this.settle(p, { outcome: "unreachable" });
  }

  private emit(p: Pending): void {
    const conn = this.conn;
    if (!conn?.travel || !conn.keyed) return;
    p.since = this.clock();
    conn.send({ t: "ev", ev: "travel_send", send: p.id, box: p.box, kind: p.kind, ...p.body });
  }

  private async watch(p: Pending): Promise<void> {
    while (this.pending.get(p.id) === p) {
      const left = p.since + SENT_WAIT_MS - this.clock();
      if (left <= 0) { this.settle(p, { outcome: "unreachable" }); return; }
      await this.sleep(left);
    }
  }

  private settle(p: Pending, o: Outcome): void {
    if (this.pending.get(p.id) !== p) return;
    this.pending.delete(p.id);
    this.log(`travel: send ${p.id} (${p.kind}): ${o.outcome}${o.outcome === "refused" ? ` ${o.code}` : ""}`);
    p.done(o);
  }
}
