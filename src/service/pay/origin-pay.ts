// The origin's side of a card payment through the travel (contract C12, the travel: "The payment kinds", "The card's seal",
// "Unknown"; C11, the card payment through the travel; the card-through-travel design, 4.3 steps 5 to 8 and 11, and 4.5).
// The origin holds the card, the operator's approval and the keep. On `pay_ask` it checks, keeps the request in memory and
// sends `pay_request` (with `box` and `travel`); the operator's `pay_approve` (the pane's seal, as for any payment, through
// PayRequests) makes it check the lease again, open the card, seal it once to the travel's pay key and send `pay_card`; the
// serving Mac's `pay_done` gives the result, which the origin keeps and sends as `pay_result`.
//
// R1: no log line, event other than `pay_request` and `pay_result`, answer or status holds a value of the card, the sealed
// card or the page's order. The card's values live in buffers from the open to the seal, which fills them with zeros.

import { ERR, forFeature } from "../control.ts";
import type { Answer, Req } from "../control.ts";
import { PAY_PURPOSE, zero } from "../signins/seal.ts";
import { TEXT as STORE_TEXT } from "../signins/store.ts";
import type { PayLease } from "../travel/origin.ts";
import type { TravelCarrier } from "../travel/carrier.ts";
import type { CardView } from "./digits.ts";
import { isoTime, type PayKeep } from "./keep.ts";
import { filterOrder, orderHash, type EventOrder } from "./order.ts";
import { APPROVE_TEXT, PAY_LIMITS, payLogLine, payUser, type CardBuffers, type PaneSeal, type PayStore, type TravelledRequests } from "./request.ts";
import { alertOf, PAY_TEXT, payDoneOf, payDoneText, type PayState } from "./texts.ts";
import { PAY_REFUSED, TRAVEL_PAY_FEATURE } from "./wire.ts";

/** The first values: how many ended request ids the origin remembers for each travel, and how long a `pay_done` resends. */
const ENDED_KEPT = 256;

export type OriginPayOptions = {
  store: PayStore;
  /** The service's keep (PayRequests' own: `browser_pay_status` and `earlier` read it). */
  keep: PayKeep;
  /** The door's events; a travelled `pay_request` and `pay_result` go only to a daemon whose hello lists `travel_pay`. */
  emit: (ev: Record<string, unknown>) => void;
  /** The lease and the card's seal (travel/origin.ts). */
  travels: { payFacts(travel: string): PayLease | null; sealCard(travel: string, r: { request: string; origin: string; amount: string; currency: string; card: string; order: string }, card: CardBuffers): string };
  carrier: Pick<TravelCarrier, "send" | "until">;
  /** The session `scope` is live in the repo `repo` (the travel's repo): the service's own sessions. */
  sessionLive: (scope: string, repo: string) => boolean;
  log: (line: string) => void;
  /** Tests only: the clock (ms), shorter waits. */
  now?: () => number;
  limits?: Partial<{ waitMs: number; approvalMs: number }>;
};

type Held = {
  travel: string; box: string; repo: string; id: string; scope: string; origin: string; card: string; amount: string; currency: string; description: string;
  /** The order after the origin's digit filter (the pane shows it and the approval binds its hash), and the hash of `pay_ask`'s own order (the card's seal binds it). */
  order: EventOrder; hash: string; sealHash: string;
  phase: "waiting" | "approved" | "ended";
  expires: number; t0: number;
  timer: NodeJS.Timeout | null;
};

type EndedRequest = { state: PayState; text: string; at: string; alert: boolean; box: string };

const refusal = (reason: string): Answer => ({ error: PAY_REFUSED, refusal: { reason } });

export class OriginPay implements TravelledRequests {
  private readonly o: OriginPayOptions;
  private readonly now: () => number;
  private readonly waitMs: number;
  private readonly approvalMs: number;
  private readonly user = payUser();
  private readonly live = new Map<string, Held>();
  /** The requests that ended, for each travel, with their end (null: no end of its own, a `pay_done` came for a request that was not held). */
  private readonly ended = new Map<string, Map<string, EndedRequest | null>>();

  constructor(o: OriginPayOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.waitMs = o.limits?.waitMs ?? PAY_LIMITS.waitMs;
    this.approvalMs = o.limits?.approvalMs ?? PAY_LIMITS.approvalMs;
  }

  // ---------------------------------------------------------------- pay_ask

  /** C12's `pay_ask` of the serving Mac: the lease's own checks (the travel, the box) came first, in OriginTravels.take. */
  ask(lease: PayLease, req: Req): Answer {
    const travel = lease.travel, id = req.request as string, key = `${travel}/${id}`;
    // A repeat does no harm: one request of one travel gets one answer and one pay_request. After its end the repeat gets
    // that request's `pay_done` again, as the Mac may have missed it.
    if (this.live.has(key)) return { data: {} };
    const ended = this.ended.get(travel)?.get(id);
    if (ended !== undefined) { if (ended !== null) this.sendDone(travel, id, ended); return { data: {} }; }
    // C11's checks, in order: the lease, the session, the pay key, the store, the card, and no other request of the travel.
    if (!lease.away) return refusal("lease");
    const scope = req.scope as string, card = req.card as string;
    if (!this.o.sessionLive(scope, lease.repo)) return refusal("session_gone");
    if (lease.payKey === null) return refusal("no_pay_key");
    if (this.o.store.state() !== "open") return refusal("locked");
    const found = this.o.store.namedCard(card);
    if (!found) return refusal("no_card");
    const opened = this.o.store.openCard(found.file);
    if ("refused" in opened) return refusal(opened.refused === "locked" ? "locked" : "card_unopened");
    const v = opened.values;
    const view: CardView = { number: Buffer.from(v.number), expiry: Buffer.from(v.expiry) };
    const asked = req.order as EventOrder;
    let order: EventOrder;
    try { order = filterOrder(asked, view); }
    finally { zero(v.holder, v.number, v.expiry, v.csc, v.postal, view.number, view.expiry); }
    if ([...this.live.values()].some((x) => x.travel === travel)) return refusal("busy");
    // The Mac read this order against the request's own keys: a total or a currency that differs is no request of its.
    if (asked.total !== req.amount || asked.currency !== req.currency) return { error: ERR.bad };
    const now = this.now();
    const r: Held = {
      travel, box: lease.box, repo: lease.repo, id, scope, origin: req.origin as string, card, amount: req.amount as string, currency: req.currency as string,
      description: req.description as string, order, hash: orderHash(order), sealHash: orderHash(asked), phase: "waiting", expires: now + this.waitMs, t0: now, timer: null,
    };
    this.live.set(key, r);
    r.timer = setTimeout(() => this.end(r, "stopped", PAY_TEXT.expired, true), this.waitMs);
    r.timer.unref?.();
    this.o.log(`pay: request ${id}: asked through the travel of the box ${r.box}`);
    this.o.emit(this.requestEvent(r));
    return { data: {} };
  }

  private requestEvent(r: Held): Record<string, unknown> {
    const earlier = this.o.keep.of((e) => e.origin === r.origin && e.id !== r.id).map((e) => ({ state: e.state, text: e.text, at: e.at }));
    return forFeature({ t: "ev", ev: "pay_request", id: r.id, scope: r.scope, origin: r.origin, order: r.order, description: r.description, card: r.card, expires: isoTime(r.expires), earlier, box: r.box, travel: r.travel }, TRAVEL_PAY_FEATURE);
  }

  /** C12: each `pay_request` that still waits goes again after each new hello of the daemon, with the same id. */
  resend(): void {
    for (const r of this.live.values()) if (r.phase === "waiting") this.o.emit(this.requestEvent(r));
  }

  // ---------------------------------------------------------------- pay_approve

  /** `pay_approve` of a travelled request (PayRequests calls it after the kind and the store's state): null for a request that is no travelled one's. */
  approve(requestId: string, sealed: PaneSeal, said: (what: string) => void): { data: Record<string, unknown> } | { error: string } | null {
    const r = [...this.live.values()].find((x) => x.id === requestId);
    if (!r || r.phase !== "waiting") return null;
    if (this.now() >= r.expires) { said("an approval of a request that is gone"); this.end(r, "stopped", PAY_TEXT.expired, true); return { error: APPROVE_TEXT.gone }; }
    const s = this.o.store.paySeal(sealed, PAY_PURPOSE, { op: "pay_approve", request: r.id, origin: r.origin, amount: r.amount, currency: r.currency, card: r.card, order: r.hash });
    if (s === "rules") { said("an approval whose seal breaks the rid or at rules"); return { error: STORE_TEXT.sealed }; }
    if (s === "open") {
      said("an approval that does not match it; the request ends");
      this.end(r, "stopped", PAY_TEXT.mismatch, true);
      return { error: APPROVE_TEXT.mismatch };
    }
    if (s.answer === "refuse") { said("the operator refused it"); this.end(r, "stopped", PAY_TEXT.refused, true); return { data: {} }; }
    if (s.answer !== "approve") { said("an approval whose sealed answer is neither approve nor refuse"); return { error: STORE_TEXT.sealed }; }
    said("the operator approved it");
    // The approval: the card goes once, within the approval's time; no `pay_done` of the request within it is Unknown.
    r.phase = "approved";
    if (r.timer) clearTimeout(r.timer);
    r.timer = setTimeout(() => this.end(r, "unknown", PAY_TEXT.unknown, false), this.approvalMs);
    r.timer.unref?.();
    void this.seal(r);
    return { data: {} };
  }

  /** The lease again, the card's open, its one seal and the sends of `pay_card`. */
  private async seal(r: Held): Promise<void> {
    const facts = this.o.travels.payFacts(r.travel);
    if (facts === null || !facts.away || facts.box !== r.box || facts.payKey === null) { this.end(r, "stopped", PAY_TEXT.travelLeft, true); return; }
    const found = this.o.store.state() === "open" ? this.o.store.namedCard(r.card) : null;
    const opened = found ? this.o.store.openCard(found.file) : null;
    if (opened === null || "refused" in opened) { this.end(r, "stopped", PAY_TEXT.lockedBefore, true); return; }
    let sealed: string;
    try { sealed = this.o.travels.sealCard(r.travel, { request: r.id, origin: r.origin, amount: r.amount, currency: r.currency, card: r.card, order: r.sealHash }, opened.values); }
    catch { this.end(r, "stopped", PAY_TEXT.travelLeft, true); return; }
    // The same sealed bytes go again while the approval's time runs: never a second seal.
    const sent = await this.o.carrier.until(async () => (r.phase === "approved" ? this.o.carrier.send(r.box, "pay_card", { travel: r.travel, request: r.id, sealed }) : { outcome: "refused" as const, code: "ended", data: {} }), this.approvalMs);
    if (r.phase !== "approved") return;
    // The Mac refused the card (it has no such travel or request any more): it sends the end itself or has none to send.
    if (sent.outcome === "refused" || sent.outcome === "too_old") this.end(r, "stopped", PAY_TEXT.travelLeft, false);
  }

  // ---------------------------------------------------------------- pay_done, the end

  /** The serving Mac's `pay_done`: the request's end. A request that this side does not hold changes nothing. */
  done(lease: PayLease, req: Req): Answer {
    const id = req.request as string, r = this.live.get(`${lease.travel}/${id}`);
    if (!r) { this.remember(lease.travel, id, null); return { data: {} }; }
    const row = payDoneText(req.code as string, req.value as string | null, r);
    let end: { state: PayState; text: string } = row ?? { state: "unknown", text: PAY_TEXT.unknown };
    // Before its card went, a request has no payment: a result of the Mac other than a stop is no result of this request.
    if (r.phase === "waiting" && end.state !== "stopped") end = { state: "unknown", text: PAY_TEXT.unknown };
    if (row === null) this.o.log(`pay: request ${id}: a pay_done of a code that this side does not know; kept as unknown`);
    this.end(r, end.state, end.text, false);
    return { data: {} };
  }

  /**
   * The lease went back or ended: a request before its card ends with the travel's text. One after its card stays until
   * its Unknown timer, also past the lease's end: the Mac's `pay_done` can still come and settles it.
   */
  leaseOver(travel: string): void {
    for (const r of [...this.live.values()]) if (r.travel === travel && r.phase === "waiting") this.end(r, "stopped", PAY_TEXT.travelLeft, true);
  }

  /** Whether a request of the travel is held (a `pay_done` of it is routed here even when the lease is gone). */
  holdsTravel(travel: string): boolean {
    return [...this.live.values()].some((r) => r.travel === travel);
  }

  /** A `pay_done` for a travel whose lease is gone: settles the request that is still held, else null (the lease's own refusal stands). */
  lateDone(req: Req): Answer | null {
    const r = this.live.get(`${req.travel as string}/${req.request as string}`);
    if (!r || r.box !== req.box) return null;
    return this.done({ travel: r.travel, box: r.box, repo: r.repo, away: false, payKey: null }, req);
  }

  /** The service stops: a request before its card ends; one after its card is Unknown (the card may have reached the Mac). */
  stop(): void {
    for (const r of [...this.live.values()]) {
      if (r.phase === "waiting") this.end(r, "stopped", PAY_TEXT.lostBefore, false);
      else this.end(r, "unknown", PAY_TEXT.unknown, false);
    }
  }

  private remember(travel: string, id: string, end: EndedRequest | null): void {
    const map = this.ended.get(travel) ?? new Map<string, EndedRequest | null>();
    if (!map.has(id)) map.set(id, end);
    while (map.size > ENDED_KEPT) map.delete(map.keys().next().value as string);
    this.ended.set(travel, map);
  }

  private sendDone(travel: string, id: string, e: EndedRequest): void {
    const { code, value } = payDoneOf(e.state, e.text);
    void this.o.carrier.until(() => this.o.carrier.send(e.box, "pay_done", { travel, request: id, state: e.state, code, value, at: e.at, alert: e.alert }), this.approvalMs + 60_000)
      .catch(() => this.o.log(`pay: request ${id}: the pay_done to the serving box failed`));
  }

  /**
   * A request's end: the keep, C12's `pay_result` (it follows each `pay_request`), the log line and, for an end with no
   * card (`toMac`), the origin's own `pay_done` to the serving Mac.
   */
  private end(r: Held, state: PayState, text: string, toMac: boolean): void {
    if (r.phase === "ended") return;
    r.phase = "ended";
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    this.live.delete(`${r.travel}/${r.id}`);
    const at = this.now(), alert = alertOf(state, text);
    this.remember(r.travel, r.id, { state, text, at: isoTime(at), alert, box: r.box });
    this.o.keep.put({ id: r.id, scope: r.scope, origin: r.origin, state, text, at: isoTime(at), alert });
    this.o.emit(forFeature({ t: "ev", ev: "pay_result", id: r.id, scope: r.scope, origin: r.origin, state, text, at: isoTime(at), alert, box: r.box, travel: r.travel }, TRAVEL_PAY_FEATURE));
    this.o.log(payLogLine({ user: this.user, id: r.id, scope: r.scope, repo: r.repo, input: { card: r.card, origin: r.origin, amount: r.amount, currency: r.currency }, state, ms: at - r.t0, blocked: 0, guarded: 0 }));
    if (toMac) this.sendDone(r.travel, r.id, { state, text, at: isoTime(at), alert, box: r.box });
  }
}
