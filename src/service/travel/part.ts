// The travel's part of the control door: C12, the repo profiles, the travel. A travel's work is its roles': the
// origin's lease and the serving box's folder (the Mac profiles design, 6.6 and 6.8).

import { isPayKind, TRAVEL_PAY_FEATURE } from "../pay/wire.ts";
import { ERR, isTravelKey, isTravelKind, refusalFields, TRAVEL_ANSWER, TRAVEL_BODY, TRAVEL_FEATURE, TRAVEL_REFUSAL, TRAVEL_START_EXTRA, type Answer, type DaemonPeer, type Req, type TravelKind } from "../control.ts";
import type { ServicePart } from "../part.ts";
import type { TravelCarrier } from "./carrier.ts";
import { errorName, pick } from "./common.ts";
import type { TravelKey } from "./key.ts";

export { isTravelKey, TRAVEL_FEATURE };
export const TRAVEL_ON = true;

export type TravelRow = {
  travel: string; role: "origin" | "serving"; box: string; repo: string; scopes?: string[]; state: string;
  parts: { done: number; all: number }; back_by_ms: number | null; since: number | null; at: string;
};

export interface TravelRole {
  /** C12: the long work runs after the answer. */
  take(req: Req): Answer | Promise<Answer>;
  /** Past the provenance's check of a drop. */
  end(req: Req): Answer | Promise<Answer>;
  holds(travel: string): boolean;
  /** Origin only: a payment request of the travel outlives its lease. */
  holdsPay?(travel: string): boolean;
  rows(): TravelRow[];
  notes?(): string[];
  /** After travel_key on each connection (C12: before it, no other travel op). */
  connected(): void;
}

type Role = "origin" | "serving";
/** C12, the kinds: the origin seals `out`, the serving box `back`. */
function roleOf(kind: TravelKind, dir: unknown): Role {
  switch (kind) {
    case "start": case "renew": case "gone": case "pay_ask": return "origin";
    case "end": case "pay_card": return "serving";
    case "ready": return dir === "out" ? "serving" : "origin";
    default: return dir === "out" ? "origin" : "serving";
  }
}
const LINE = ["t", "id", "op", "by"];

export class TravelPart implements ServicePart {
  readonly ops: Readonly<Record<string, (req: Req, from?: DaemonPeer) => Answer | Promise<Answer>>>;
  private readonly o: { key: TravelKey; carrier: TravelCarrier; origin: TravelRole | null; serving: TravelRole | null; feature: boolean; pay?: () => boolean; log: (line: string) => void };

  /**
   * `pay`: the service lists `travel_pay` now (C12: a service whose hello lacks it answers each payment kind `unsupported`).
   */
  constructor(o: { key: TravelKey; carrier: TravelCarrier; origin: TravelRole | null; serving: TravelRole | null; feature: boolean; pay?: () => boolean; log: (line: string) => void }) {
    this.o = o;
    this.ops = o.feature ? {
      travel_key_new: () => { const f = o.key.make(); return "error" in f ? f : { data: { key: f } }; },
      travel_key: (req, from) => this.keyTaken(req, from),
      // C12: no other travel op before travel_key; the daemon's condition: only on the connection that got it.
      travel_take: (req, from) => (o.carrier.isBound(from) ? this.take(req, from) : { error: ERR.bad }),
      travel_sent: (req, from) => (o.carrier.isBound(from) ? o.carrier.sent(req) : { error: ERR.bad }),
      travel_end: (req, from) => (o.carrier.isBound(from) ? this.end(req) : { error: ERR.bad }),
    } : {};
  }

  features(): readonly string[] { return this.o.feature ? [TRAVEL_FEATURE] : []; }

  status(): Record<string, unknown> {
    if (!this.o.feature) return {};
    return { travel_key: this.o.key.status(), travels: [...(this.o.origin?.rows() ?? []), ...(this.o.serving?.rows() ?? [])] };
  }

  notes(): { agent: string[]; operator: string[] } {
    if (!this.o.feature) return { agent: [], operator: [] };
    return { agent: [], operator: [...(this.o.origin?.notes?.() ?? []), ...(this.o.serving?.notes?.() ?? [])] };
  }

  onHello(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void {
    if (!this.o.feature) return;
    this.o.key.connected();
    this.o.carrier.connected(send, daemon);
  }

  /** C12: the event travel goes only to a daemon whose hello lists travel, never by the door's emit. */
  changed(row: TravelRow): void {
    if (this.o.feature) this.o.carrier.event({ t: "ev", ev: "travel", ...row });
  }

  stop(): void { this.o.carrier.stop(); }

  private keyTaken(req: Req, from: DaemonPeer | undefined): Answer {
    const answer = this.o.key.take(req.key);
    this.o.carrier.bind(from);
    // After the door writes this answer (C12: the order at each connect).
    queueMicrotask(() => {
      try { this.o.carrier.keyGiven(); } catch (e) { this.o.log(`travel: the sends at travel_key failed: ${errorName(e)}`); }
      for (const role of [this.o.origin, this.o.serving]) {
        try { role?.connected(); } catch (e) { this.o.log(`travel: a role's connect failed: ${errorName(e)}`); }
      }
    });
    return { data: answer };
  }

  private take(req: Req, from?: DaemonPeer): Answer | Promise<Answer> {
    if (!isTravelKind(req.kind)) return { error: ERR.bad };
    const kind = req.kind;
    // C12: the payment kinds come only to a service that lists travel_pay, over a daemon whose hello lists it too.
    if (isPayKind(kind) && !((this.o.pay?.() ?? false) && from?.features.includes(TRAVEL_PAY_FEATURE))) return { error: ERR.unsupported };
    // pay_done goes to the role that holds the travel: the origin for a request of its own, the serving box for the origin's end.
    const at: Role = kind === "pay_done" ? (this.o.origin?.holds(req.travel as string) || this.o.origin?.holdsPay?.(req.travel as string) ? "origin" : "serving") : roleOf(kind, req.dir);
    const role = at === "origin" ? this.o.origin : this.o.serving;
    if (!role) return { error: "travel_unknown", refusal: {} };
    const fields = [...LINE, "box", "kind", ...TRAVEL_BODY[kind], ...(kind === "end" && req.reason === "too_large" ? ["mib"] : []), ...(kind === "start" ? TRAVEL_START_EXTRA : [])];
    const a = role.take(pick(req, fields) as Req);
    return a instanceof Promise ? a.then((x) => this.line(kind, x)) : this.line(kind, a);
  }

  /** C12: a refusal has its code's named fields only; no other value of a role reaches the line. */
  private line(kind: TravelKind, a: Answer): Answer {
    if ("data" in a) return { data: pick(a.data, TRAVEL_ANSWER[kind]) };
    if (!Object.hasOwn(TRAVEL_REFUSAL, a.error)) return { error: a.error };
    const refusal = a.refusal ?? {};
    return { error: a.error, refusal: pick(refusal, refusalFields(a.error, refusal)) };
  }

  private end(req: Req): Answer | Promise<Answer> {
    const travel = req.travel as string;
    const at: Role | null = this.o.origin?.holds(travel) ? "origin" : this.o.serving?.holds(travel) ? "serving" : null;
    if (at === null || !isTravelKey(travel)) return { error: "no such travel" };
    if (req.mode === "drop") {
      const by = req.by.kind;
      const may = at === "origin" ? by === "operator" : by === "daemon" && (req.why === "switch_off" || req.why === "serve_off");
      if (!may) return { error: ERR.notOperator };
    }
    const role = (at === "origin" ? this.o.origin : this.o.serving)!;
    const a = role.end(pick(req, [...LINE, "travel", "mode", "why"]) as Req);
    // C12: travel_end's data is {}, and its errors have no refusal.
    const line = (x: Answer): Answer => ("data" in x ? { data: {} } : { error: x.error });
    return a instanceof Promise ? a.then(line) : line(a);
  }
}
