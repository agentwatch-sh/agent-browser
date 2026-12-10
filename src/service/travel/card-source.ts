// The serving Mac's card source over the travel's carrier (C12, the travel: "The payment kinds"; the card-through-travel
// design, 4.3 steps 4, 9 and 11): `pay_ask` and its answer, the wait for `pay_card` and its open, the origin's own `pay_done`,
// and the Mac's one `pay_done` for each request that went to the origin. The seam is the TravelCardSource of pay/travel.ts.
//
// R1: no line, log or error of this file holds a card value, a sealed card or the page's order; the opened card goes to the
// request (which fills its buffers with zeros) and nowhere else.

import { orderHash } from "../pay/order.ts";
import type { TravelAsked, TravelCard, TravelCardSource, TravelPayAsk, TravelPayDone } from "../pay/travel.ts";
import { TRAVEL_PAY_LIMITS } from "../pay/travel.ts";
import { askRefusalText, PAY_TEXT, payDoneText } from "../pay/texts.ts";
import { PAY_REFUSED } from "../pay/wire.ts";
import type { Outcome, TravelCarrier } from "./carrier.ts";
import type { ServingPayPort, ServingTravels } from "./serving.ts";

/** How long the Mac's `pay_done` resends: the origin's Unknown comes 10 minutes after its approval. */
const DONE_MS = 11 * 60_000;
/** How long the origin's box of an ended request stays known to its `pay_done` (the act's longest time and more). */
const BOX_KEPT_MS = 10 * 60_000;
const ENDED: Outcome = { outcome: "refused", code: "ended", data: {} };

export type CardSourceOptions = {
  carrier: Pick<TravelCarrier, "send" | "until">;
  serving: Pick<ServingTravels, "originOf" | "expectCard" | "forgetCard" | "openCard">;
  log: (line: string) => void;
  /** Tests only: shorter waits. */
  limits?: Partial<{ askMs: number; doneMs: number }>;
};

type Wait = { resolve: (c: TravelCard) => void; amount: string; currency: string; origin: string };

export class CarrierCards implements TravelCardSource, ServingPayPort {
  private readonly o: CardSourceOptions;
  private readonly askMs: number;
  private readonly doneMs: number;
  /** The requests that wait for their `pay_card` (after the origin's `{}`). */
  private readonly waits = new Map<string, Wait>();
  /** The origin's box of each request that went out: the Mac's `pay_done` goes there, also after the travel's end. */
  private readonly boxes = new Map<string, string>();

  constructor(o: CardSourceOptions) {
    this.o = o;
    this.askMs = o.limits?.askMs ?? TRAVEL_PAY_LIMITS.askMs;
    this.doneMs = o.limits?.doneMs ?? DONE_MS;
  }

  /**
   * `pay_ask`, resent by the carrier's rules for the shorter of 60 s and the time that the bound leaves (the request's own
   * timer ends it then); after the origin's `{}` the card's wait. An origin that does not answer throws: the request ends and
   * the Mac sends its `pay_done`, as the origin may hold the request.
   */
  async ask(ask: TravelPayAsk, signal: AbortSignal): Promise<TravelAsked> {
    const key = `${ask.travel}/${ask.request}`;
    const box = this.o.serving.originOf(ask.travel);
    if (box === null) return { end: PAY_TEXT.travelLeft };
    this.boxes.set(key, box);
    signal.addEventListener("abort", () => {
      this.o.serving.forgetCard(ask.travel, ask.request);
      const w = this.waits.get(key);
      this.waits.delete(key);
      w?.resolve({ end: "" });
      // The request's own `pay_done` follows its end, which an abort before the press can precede by the act's own stop.
      setTimeout(() => this.boxes.delete(key), BOX_KEPT_MS).unref();
    }, { once: true });
    // C12: the session's own name on the origin, which is the part of the Mac's scope `<box>/<session>` after the box.
    const scope = ask.scope.slice(ask.scope.indexOf("/") + 1);
    const body = { travel: ask.travel, request: ask.request, scope, origin: ask.origin, card: ask.card, amount: ask.amount, currency: ask.currency, description: ask.description, order: ask.order };
    let stop!: (o: Outcome) => void;
    const stopped = new Promise<Outcome>((r) => { stop = r; });
    if (signal.aborted) stop(ENDED); else signal.addEventListener("abort", () => stop(ENDED), { once: true });
    const sent = await Promise.race([this.o.carrier.until(() => (signal.aborted ? Promise.resolve(ENDED) : this.o.carrier.send(box, "pay_ask", body)), this.askMs), stopped]);
    if (signal.aborted) return { end: "" };
    switch (sent.outcome) {
      case "ok": break;
      case "refused": return { end: askRefusalText(sent.code === PAY_REFUSED ? String(sent.data.reason ?? "") : sent.code, ask.card) };
      case "too_old": return { end: askRefusalText("too_old", ask.card) };
      default: throw new Error("the origin did not answer");
    }
    // The origin's `{}`: from here a `pay_card` or the origin's own `pay_done` ends the wait.
    this.o.serving.expectCard({ travel: ask.travel, request: ask.request, origin: ask.origin, amount: ask.amount, currency: ask.currency, card: ask.card, order: orderHash(ask.order) });
    const card = new Promise<TravelCard>((resolve) => { this.waits.set(key, { resolve, amount: ask.amount, currency: ask.currency, origin: ask.origin }); });
    if (signal.aborted) { this.waits.get(key)?.resolve({ end: "" }); this.waits.delete(key); }
    return { accepted: true, card };
  }

  /** The Mac's one `pay_done` for a request that went to the origin; the origin's own end sends none. */
  done(d: TravelPayDone): void {
    const key = `${d.travel}/${d.request}`;
    const box = this.boxes.get(key);
    if (box === undefined) { this.o.log("pay: a pay_done has no origin box; it is not sent"); return; }
    this.boxes.delete(key);
    const body = { travel: d.travel, request: d.request, state: d.state, code: d.code, value: d.value, at: d.at, alert: d.alert };
    void this.o.carrier.until(() => this.o.carrier.send(box, "pay_done", body), this.doneMs)
      .then((r) => { if (r.outcome !== "ok") this.o.log(`pay: request ${d.request}: the pay_done did not reach the origin (${r.outcome})`); })
      .catch(() => this.o.log(`pay: request ${d.request}: the pay_done failed`));
  }

  /** C12's `pay_card`: opened only for a request that waits, with the info of the Mac's own request; a late or repeated card changes nothing. */
  card(travel: string, request: string, sealed: string): void {
    const key = `${travel}/${request}`;
    const opened = this.o.serving.openCard(travel, request, sealed);
    if (opened === null) return;
    const w = this.waits.get(key);
    this.waits.delete(key);
    if ("card" in opened) {
      if (w) w.resolve({ card: opened.card });
      else for (const b of [opened.card.holder, opened.card.number, opened.card.expiry, opened.card.csc, opened.card.postal]) b.fill(0);
    } else w?.resolve({ end: opened.end });
  }

  /** The origin's own `pay_done` (the operator's refusal, the expiry, a seal that does not match, a locked store): the request's end, with no `pay_done` of the Mac. */
  originDone(travel: string, request: string, code: string, value: string | null): void {
    const key = `${travel}/${request}`;
    const w = this.waits.get(key);
    if (!w) return;
    this.waits.delete(key);
    this.o.serving.forgetCard(travel, request);
    const row = payDoneText(code, value, w);
    w.resolve(row === null ? { end: PAY_TEXT.unknown, byOrigin: true, state: "unknown" } : { end: row.text, byOrigin: true, ...(row.state === "stopped" ? {} : { state: row.state }) });
  }
}
