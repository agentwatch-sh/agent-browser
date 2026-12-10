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
import { RESEND_MAX_MS, type Outcome, type TravelCarrier } from "./carrier.ts";
import type { ServingPayPort, ServingTravels } from "./serving.ts";

/** How long the Mac's `pay_done` resends: the origin's Unknown comes 10 minutes after its approval. */
const DONE_MS = 11 * 60_000;
/** How long the origin's box of an ended request stays known to its `pay_done` (the act's longest time and more). */
const BOX_KEPT_MS = 10 * 60_000;
/** How often the wait for `pay_card` looks at the carrier's binding. */
const WATCH_MS = 1_000;
/** The way back starts at the travel's end less this (serving.ts, BACK_EARLY_MS): the way back waits for a `pay_done` no longer. */
const BACK_EARLY_MS = 300_000;
const ENDED: Outcome = { outcome: "refused", code: "ended", data: {} };

export type CardSourceOptions = {
  carrier: Pick<TravelCarrier, "send" | "until"> & Partial<Pick<TravelCarrier, "unboundFor">>;
  serving: Pick<ServingTravels, "originOf" | "expectCard" | "forgetCard" | "openCard"> & Partial<Pick<ServingTravels, "leftMs">>;
  log: (line: string) => void;
  /** Tests only: shorter waits. `graceMs` is how long a lost binding may stay lost during the wait for `pay_card`. */
  limits?: Partial<{ askMs: number; doneMs: number; graceMs: number; watchMs: number }>;
};

type Wait = { resolve: (c: TravelCard) => void; amount: string; currency: string; origin: string; watch: NodeJS.Timeout };

export class CarrierCards implements TravelCardSource, ServingPayPort {
  private readonly o: CardSourceOptions;
  private readonly askMs: number;
  private readonly doneMs: number;
  private readonly graceMs: number;
  private readonly watchMs: number;
  /** The requests that wait for their `pay_card` (after the origin's `{}`). */
  private readonly waits = new Map<string, Wait>();
  /** The origin's box of each request that went out: the Mac's `pay_done` goes there, also after the travel's end. */
  private readonly boxes = new Map<string, string>();

  constructor(o: CardSourceOptions) {
    this.o = o;
    this.askMs = o.limits?.askMs ?? TRAVEL_PAY_LIMITS.askMs;
    this.doneMs = o.limits?.doneMs ?? DONE_MS;
    this.graceMs = o.limits?.graceMs ?? RESEND_MAX_MS;
    this.watchMs = o.limits?.watchMs ?? WATCH_MS;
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
      this.finish(key)?.resolve({ end: "" });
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
    const card = new Promise<TravelCard>((resolve) => {
      // The wait ends with the origin-does-not-answer text when the binding stays lost for the carrier's own resend window.
      const watch = setInterval(() => {
        const lost = this.o.carrier.unboundFor?.() ?? null;
        if (lost === null || lost < this.graceMs) return;
        this.o.serving.forgetCard(ask.travel, ask.request);
        this.finish(key)?.resolve({ end: PAY_TEXT.originSilent });
      }, this.watchMs);
      watch.unref();
      this.waits.set(key, { resolve, amount: ask.amount, currency: ask.currency, origin: ask.origin, watch });
    });
    if (signal.aborted) this.finish(key)?.resolve({ end: "" });
    return { accepted: true, card };
  }

  private finish(key: string): Wait | undefined {
    const w = this.waits.get(key);
    if (w) { clearInterval(w.watch); this.waits.delete(key); }
    return w;
  }

  /**
   * The Mac's one `pay_done` for a request that went to the origin; the origin's own end sends none. It resends by the
   * carrier's rules until the origin answers it or `doneMs` pass (also after the travel's end). The promise settles then, or
   * when the travel's way back must start, whichever comes first: the way back waits for it.
   */
  done(d: TravelPayDone): Promise<void> | void {
    const key = `${d.travel}/${d.request}`;
    const box = this.boxes.get(key);
    if (box === undefined) { this.o.log("pay: a pay_done has no origin box; it is not sent"); return; }
    this.boxes.delete(key);
    const body = { travel: d.travel, request: d.request, state: d.state, code: d.code, value: d.value, at: d.at, alert: d.alert };
    const sent = this.o.carrier.until(() => this.o.carrier.send(box, "pay_done", body), this.doneMs)
      .then((r) => { if (r.outcome !== "ok") this.o.log(`pay: request ${d.request}: the pay_done did not reach the origin (${r.outcome})`); })
      .catch(() => this.o.log(`pay: request ${d.request}: the pay_done failed`));
    const left = this.o.serving.leftMs === undefined ? Infinity : this.o.serving.leftMs(d.travel) ?? 0;
    const deadline = Math.min(this.doneMs, Math.max(0, left - BACK_EARLY_MS));
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, deadline);
      timer.unref();
      void sent.then(() => { clearTimeout(timer); resolve(); });
    });
  }

  /** C12's `pay_card`: opened only for a request that waits, with the info of the Mac's own request; a late or repeated card changes nothing. */
  card(travel: string, request: string, sealed: string): void {
    const key = `${travel}/${request}`;
    const opened = this.o.serving.openCard(travel, request, sealed);
    if (opened === null) return;
    const w = this.finish(key);
    if ("card" in opened) {
      if (w) w.resolve({ card: opened.card });
      else for (const b of [opened.card.holder, opened.card.number, opened.card.expiry, opened.card.csc, opened.card.postal]) b.fill(0);
    } else w?.resolve({ end: opened.end });
  }

  /** The origin's own `pay_done` (the operator's refusal, the expiry, a seal that does not match, a locked store): the request's end, with no `pay_done` of the Mac. */
  originDone(travel: string, request: string, code: string, value: string | null): void {
    const key = `${travel}/${request}`;
    const w = this.finish(key);
    if (!w) return;
    this.o.serving.forgetCard(travel, request);
    const row = payDoneText(code, value, w);
    w.resolve(row === null ? { end: PAY_TEXT.unknown, byOrigin: true, state: "unknown" } : { end: row.text, byOrigin: true, ...(row.state === "stopped" ? {} : { state: row.state }) });
  }
}
