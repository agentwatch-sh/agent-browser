// The carrier of the travel: C12, the repo profiles, the travel ("The carrier"). The daemons and the gateways only
// carry: each wait and resend is the service's.

import { randomBytes } from "node:crypto";
import { ERR, refusalFields, TRAVEL_ANSWER, TRAVEL_BODY, TRAVEL_FEATURE, TRAVEL_REFUSAL, travelAnswerFits, type Answer, type DaemonPeer, type Req, type TravelKind } from "../control.ts";
import { isPayKind, TRAVEL_PAY_FEATURE } from "../pay/wire.ts";
import { pick } from "./common.ts";

export type { TravelKind };
export type Outcome =
  | { outcome: "ok"; data: Record<string, unknown>; peer_key: string | null }
  | { outcome: "refused"; code: string; data: Record<string, unknown> }
  | { outcome: "unreachable" | "too_old" | "busy" };
export const RESEND_FIRST_MS = 5_000;
export const RESEND_MAX_MS = 60_000;
/** The daemon gives each travel_send a travel_sent within 45 s (C12); 5 s more for the lines. */
export const SENT_WAIT_MS = 50_000;

type Conn = { daemon: DaemonPeer; send: (ev: Record<string, unknown>) => void; travel: boolean; pay: boolean };
/** `on`: the connections that the send went on; it goes once on each (C12: again on the next connection). */
type Pending = { id: string; box: string; kind: TravelKind; body: Record<string, unknown>; since: number; on: Set<Conn>; done: (o: Outcome) => void };
const UNREACHABLE: Outcome = { outcome: "unreachable" };

export class TravelCarrier {
  private readonly log: (line: string) => void;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** C12 makes a send id unique on its connection only: the run part keeps a restarted service's ids apart. */
  private readonly run: string;
  private readonly pending = new Map<string, Pending>();
  private conns: Conn[] = [];
  /** The daemon keeps one connection and sends travel_key on each new one: the travel lives on the one that got it. */
  private bound: Conn | null = null;
  /** The clock when the binding was last lost (or the carrier was made), for `unboundFor`. */
  private lostAt: number;
  private next = 1;
  private stopped = false;

  constructor(o: { log: (line: string) => void; clock?: () => number; sleep?: (ms: number) => Promise<void>; random?: (n: number) => Buffer }) {
    this.log = o.log;
    this.clock = o.clock ?? (() => performance.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => { setTimeout(r, ms).unref(); }));
    this.run = (o.random ?? randomBytes)(4).toString("hex");
    this.lostAt = this.clock();
  }

  /** C12: no travel op before travel_key on a connection, so a send waits for keyGiven. */
  connected(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void {
    const conn: Conn = { daemon, send, travel: daemon.features.includes(TRAVEL_FEATURE), pay: daemon.features.includes(TRAVEL_PAY_FEATURE) };
    this.conns.push(conn);
    void daemon.closed.then(() => {
      this.conns = this.conns.filter((c) => c !== conn);
      if (this.bound === conn) { this.bound = null; this.lostAt = this.clock(); }
    });
  }

  bind(daemon: DaemonPeer | undefined): void {
    const was = this.bound;
    this.bound = this.conns.find((c) => c.daemon === daemon) ?? null;
    if (was !== null && this.bound === null) this.lostAt = this.clock();
  }

  /** The ms since the travel's binding was lost, or null while a connection is bound. */
  unboundFor(): number | null { return this.bound === null ? this.clock() - this.lostAt : null; }

  isBound(daemon: DaemonPeer | undefined): boolean { return daemon !== undefined && this.bound?.daemon === daemon; }

  /** Only after travel_key's answer is written. */
  keyGiven(): void { for (const p of this.pending.values()) this.emit(p); }

  unsupported(): boolean { return this.conns.length > 0 && !this.conns.some((c) => c.travel); }

  send(box: string, kind: TravelKind, body: Record<string, unknown>): Promise<Outcome> {
    if (this.stopped) return Promise.resolve(UNREACHABLE);
    const fields = [...TRAVEL_BODY[kind], ...(kind === "end" && body.reason === "too_large" ? ["mib"] : [])];
    return new Promise<Outcome>((done) => {
      const p: Pending = { id: `s-${this.run}-${this.next++}`, box, kind, body: pick(body, fields), since: this.clock(), on: new Set(), done };
      this.pending.set(p.id, p);
      this.emit(p);
      void this.watch(p);
    });
  }

  event(ev: Record<string, unknown>): boolean {
    if (!this.bound?.travel) return false;
    this.bound.send(ev);
    return true;
  }

  /** The door's shape step does not know the send's kind: its answer's fields are checked here. */
  sent(req: Req): Answer {
    const p = this.pending.get(req.send as string);
    if (!p) { this.log(`travel: the outcome of a send that waits for none: ${String(req.outcome)}`); return { data: {} }; }
    const data = req.data as Record<string, unknown>;
    let o: Outcome;
    if (req.outcome === "ok") {
      if (!travelAnswerFits(p.kind, data) || (p.kind === "start" && !Object.hasOwn(req, "peer_key"))) return { error: ERR.bad };
      o = { outcome: "ok", data: pick(data, TRAVEL_ANSWER[p.kind]), peer_key: p.kind === "start" ? req.peer_key as string : null };
    } else if (req.outcome === "refused") {
      const code = req.code as string;
      o = { outcome: "refused", code, data: Object.hasOwn(TRAVEL_REFUSAL, code) ? pick(data, refusalFields(code, data)) : { ...data } };
    } else o = { outcome: req.outcome as "unreachable" | "too_old" | "busy" };
    this.settle(p, o);
    return { data: {} };
  }

  /**
   * `left`: the ms to the sender's own deadline, which caps each wait and the wait of each call of `f`. C12: after
   * too_old the service sends that message no more.
   */
  async until(f: () => Promise<Outcome>, left: number): Promise<Outcome> {
    const end = this.clock() + left;
    let wait = RESEND_FIRST_MS;
    let last: Outcome = UNREACHABLE;
    for (;;) {
      if (end - this.clock() <= 0) return last;
      last = await Promise.race([f(), this.sleep(end - this.clock()).then(() => UNREACHABLE)]);
      if (last.outcome !== "unreachable" && last.outcome !== "busy") return last;
      const rest = end - this.clock();
      if (rest <= 0) return last;
      await this.sleep(Math.min(wait, rest));
      wait = Math.min(wait * 2, RESEND_MAX_MS);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const p of [...this.pending.values()]) this.settle(p, UNREACHABLE);
  }

  private emit(p: Pending): void {
    const conn = this.bound;
    if (!conn?.travel || p.on.has(conn)) return;
    // C12: a service whose daemon's hello lacks travel_pay sends no payment kind; the send is refused as unsupported.
    if (isPayKind(p.kind) && !conn.pay) { this.settle(p, { outcome: "refused", code: "unsupported", data: {} }); return; }
    p.on.add(conn);
    p.since = this.clock();
    conn.send({ t: "ev", ev: "travel_send", send: p.id, box: p.box, kind: p.kind, ...p.body });
  }

  private async watch(p: Pending): Promise<void> {
    while (this.pending.get(p.id) === p) {
      const left = p.since + SENT_WAIT_MS - this.clock();
      if (left <= 0) { this.settle(p, UNREACHABLE); return; }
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
