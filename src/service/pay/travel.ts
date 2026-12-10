// The card payment of a travelled scope on the serving Mac: C11, the card payment through the travel; C12, the travel
// (the pay key, the payment kinds, the times and the ends of a payment); the card-through-travel design
// (docs/superpowers/specs/2026-12-09-card-pay-through-travel-design.md), 4.3 to 4.5, its step 3. Checks 3 and 4 are the
// origin's (its answer to `pay_ask`); step 4 fills `payKey` and step 5 the card's source over the carrier.
//
// R1: no answer, event, status, log line, `pay_ask` or `pay_done` holds a value of the card. The card's values stay in
// buffers from the source's answer to the request's end, and every end fills them with zeros; the act gets copies,
// which it fills with zeros itself. The Mac writes no file of results: the keep is the origin's (C11, the keep).

import { randomBytes } from "node:crypto";
import { originFits } from "../signins/store.ts";
import type { CardView } from "./digits.ts";
import { isoTime } from "./keep.ts";
import { orderForRequest, orderHash, type EventOrder } from "./order.ts";
import {
  originTab, PAY_LIMITS, payKeys, payLogLine, payUser,
  type CardBuffers, type PayActContext, type PayActEnd, type PayCaller, type PayKeys, type PayOutcome, type PayRequestView, type PayTab, type PayWorld, type Prepared, type PreparedAct,
} from "./request.ts";
import { agentAnswer, alertOf, PAY_TEXT, payDoneOf, type PayState } from "./texts.ts";

/** The first values (C11, the bound of a travelled call; C12, the times and the ends of a payment). */
export const TRAVEL_PAY_LIMITS = {
  /** The call's first answer comes at most this long after the call reaches the serving Mac. */
  callMs: 90_000,
  /** Check 8's wait for the one private window in a travelled call (no longer than the time that the bound leaves). */
  checkMs: 15_000,
  /** The wait for the origin's answer to `pay_ask` (the shorter of this and the time that the bound leaves). */
  askMs: 60_000,
  /** Steps 2 and 9: the travel's end on the Mac's clock at least this far ahead. */
  soonMs: 10 * 60_000,
  /** The Mac's own wait for the card: the approval's 10 minutes and one more. */
  cardWaitMs: PAY_LIMITS.waitMs + 60_000,
  /** A request's end waits at most this long for its act window's end; then the travel is released (the log says so). */
  actEndMs: 30_000,
} as const;

/** C12's `pay_ask`: the request's fields, never a card value, a URL path or a query. */
export type TravelPayAsk = {
  readonly travel: string; readonly request: string; readonly scope: string; readonly origin: string; readonly card: string;
  readonly amount: string; readonly currency: string; readonly description: string; readonly order: EventOrder;
};
/** C12's `pay_done` of the serving Mac: a code of C11's table (never free text) and the one value that the row's text holds. */
export type TravelPayDone = { travel: string; request: string; state: PayState; code: string; value: string | null; at: string; alert: boolean };
/**
 * The card's wait after the origin's `{}`: the card's values (the Mac fills them with zeros), or the end of the request
 * with the text of C11's table. `byOrigin`: the origin ended it with its own `pay_done` (the operator's refusal, the
 * expiry, a seal that does not match, a locked store), so the Mac sends none; without it (the link or the origin is
 * gone) the Mac's own end sends one. `state`: the state of the end when it is no `stopped` (the origin's `pay_done` of a
 * code that this side does not know is an `unknown` result).
 */
export type TravelCard = { card: CardBuffers } | { end: string; byOrigin?: true; state?: PayState };
/**
 * The origin's answer to `pay_ask`: `{}` with the promise of the card (it settles with the card or the request's end, and
 * ends at the signal), or a refusal with the text of C11's table: the origin holds no request then, and the Mac sends no
 * `pay_done`. A source that throws, or does not answer, is an origin that does not answer (the Mac ends by its own timers).
 */
export type TravelAsked = { accepted: true; card: Promise<TravelCard> } | { end: string };
/** The card's source of the serving Mac (step 5: `pay_ask`, the origin's answer, `pay_card`; `pay_done`). */
export interface TravelCardSource {
  /** `pay_ask` for one request; the wait ends at the signal (the request's end). */
  ask(ask: TravelPayAsk, signal: AbortSignal): Promise<TravelAsked>;
  /**
   * One `pay_done` for each end of a request after `pay_ask` went (not for the origin's own end). The promise settles when
   * the origin has answered it or its deadline came: the travel's way back waits for it.
   */
  done(done: TravelPayDone): void | Promise<void>;
}
/** The facts of the travel for the checks (serving.ts, the Mac's memory protections, the pay key of step 4). */
export interface TravelPayFacts {
  /** The travel of a scope, or null. */
  travelOf(scope: string): string | null;
  /** The time to a live travel's end on the Mac's clock (ms), or null when the travel is not live. */
  leftMs(travel: string): number | null;
  /** The travel has a pay key (step 4); false after a restart of the serving service. */
  payKey(travel: string): boolean;
  /** The Mac's memory protections hold (the check of the travelled sign-ins). */
  protects(): boolean;
}
export type TravelPayOptions = {
  facts: TravelPayFacts;
  /** The facts of the travel's model for checks 1, 5 and 6. */
  world: PayWorld;
  cards: TravelCardSource;
  /** The session copy and the act page in the travel's Chrome (act.ts): the page's order, or a stop. It ends at the signal. */
  prepare(req: PayRequestView, card: CardView, signal: AbortSignal, limits: { busyMs: number }): Promise<Prepared>;
  /** The act after the card came (pay-act.ts). */
  act(ctx: PayActContext): Promise<PayActEnd>;
  /** C12's event `pay`. */
  emit: (ev: Record<string, unknown>) => void;
  log: (line: string) => void;
  /** The repo of the scope's travel (the log line). */
  repoOf?: (scope: string) => string | null;
  /** Tests only: the test merchant's provider origins, never in the shipped list. */
  providerOrigins?: readonly string[];
  /** Tests only: the clock (ms), a request id, shorter waits. */
  now?: () => number;
  newId?: () => string;
  limits?: Partial<{ cardWaitMs: number; approvalMs: number; callMs: number; checkMs: number; askMs: number; actEndMs: number }>;
};

/** The outcome of a travelled `browser_pay` call: at the origin's `{}` the state is `waiting`, and the request goes on. */
export type TravelOutcome = Omit<PayOutcome, "state"> & { state: PayState | "waiting" };
/** The caller: `arrivedAt` is the time (the clock of `now`) at which the call reached the serving Mac; the bound counts from it. */
export type TravelCaller = PayCaller & { arrivedAt?: number };

/** No card on the Mac before `pay_card`: the preparation's digit filter has no value to find. */
const NO_CARD: CardView = Object.freeze({ number: Buffer.alloc(0), expiry: Buffer.alloc(0) });
const zeroCard = (c: CardBuffers) => { for (const b of [c.holder, c.number, c.expiry, c.csc, c.postal]) b.fill(0); };
const copyCard = (c: CardBuffers): CardBuffers => ({ holder: Buffer.from(c.holder), number: Buffer.from(c.number), expiry: Buffer.from(c.expiry), csc: Buffer.from(c.csc), postal: Buffer.from(c.postal) });

type Live = {
  view: PayRequestView;
  travel: string;
  phase: "preparing" | "asking" | "waiting" | "acting" | "ended";
  /** `pay_ask` went: the end sends one `pay_done`, unless the origin ended the request itself. */
  asked: boolean;
  /** The origin answered `{}` and the call returned. */
  answered: boolean;
  /** The time of the call's bound. */
  bound: number;
  boundTimer: NodeJS.Timeout | null;
  order: EventOrder | null;
  hash: string | null;
  domain: string | null;
  t0: number;
  blocked: number;
  guarded: number;
  timer: NodeJS.Timeout | null;
  cancelled: boolean;
  abort: AbortController;
  /** The card's values from the source, until the request's end. */
  card: CardBuffers | null;
  /** The act came to its press (its keep's unknown). */
  pressed: boolean;
  /** The travel ended during the act, before the press. */
  gone: boolean;
  payOpen: boolean;
  act: PreparedAct | null;
  actEnd: Promise<void> | null;
  /** The preparation while it runs: its window is known when it settles. */
  preparing: Promise<unknown> | null;
  done: (r: TravelOutcome) => void;
};
type Held = { id: string; scope: string; origin: string; state: PayState | "waiting"; text: string; at: number };

export class TravelPay {
  private readonly o: TravelPayOptions;
  private readonly now: () => number;
  private readonly cardWaitMs: number;
  private readonly approvalMs: number;
  private readonly callMs: number;
  private readonly checkMs: number;
  private readonly askMs: number;
  private readonly actEndMs: number;
  private readonly user: string;
  private readonly live = new Map<string, Live>();
  /** The results of each travel's requests, in memory only, until the travel's end. */
  private readonly results = new Map<string, Held[]>();
  /** The requests of each travel that have not ended, their act windows' ends included (the way back waits for them). */
  private readonly busy = new Map<string, number>();
  private readonly idlers = new Map<string, (() => void)[]>();
  /** The travels that ended while a request of theirs still ran: that request's result is not kept. */
  private readonly gone = new Set<string>();

  constructor(o: TravelPayOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.cardWaitMs = o.limits?.cardWaitMs ?? TRAVEL_PAY_LIMITS.cardWaitMs;
    this.approvalMs = o.limits?.approvalMs ?? PAY_LIMITS.approvalMs;
    this.callMs = o.limits?.callMs ?? TRAVEL_PAY_LIMITS.callMs;
    this.checkMs = o.limits?.checkMs ?? TRAVEL_PAY_LIMITS.checkMs;
    this.askMs = o.limits?.askMs ?? TRAVEL_PAY_LIMITS.askMs;
    this.actEndMs = o.limits?.actEndMs ?? TRAVEL_PAY_LIMITS.actEndMs;
    this.user = payUser();
  }

  // ---------------------------------------------------------------- browser_pay

  /**
   * C11's `browser_pay` of a travelled scope: it ends at the origin's `{}` (state `waiting`: the request goes on) or with a
   * tool error at once for a refusal, an end before that answer, or the bound of the call. The request's end and result
   * come after the call, by `status`.
   */
  async open(input: Record<string, unknown>, caller: TravelCaller): Promise<TravelOutcome> {
    const t0 = this.now();
    const bound = (caller.arrivedAt ?? t0) + this.callMs;
    const refuse = (stop: string) => {
      this.logLine({ id: null, scope: caller.scope, input, state: "stopped", ms: this.now() - t0, blocked: 0, guarded: 0 });
      return this.outcome("stopped", stop, originFits(input.origin) ? input.origin as string : "", null);
    };
    const first = this.checks(input, caller.scope);
    if ("stop" in first) return refuse(first.stop);
    // The read of the tabs takes only the time that the bound leaves, and a cancel reaches it.
    let tabs: PayTab[] | null;
    {
      let stop: (v: "late" | "cancelled") => void = () => {};
      const first = new Promise<"late" | "cancelled">((r) => { stop = r; });
      const timer = setTimeout(() => stop("late"), Math.max(0, bound - this.now()));
      const onAbort = () => stop("cancelled");
      caller.signal?.addEventListener("abort", onAbort, { once: true });
      const read = Promise.resolve().then(() => this.o.world.tabs(caller.scope)).catch((): PayTab[] => []);
      let got: PayTab[] | null | "late" | "cancelled";
      try { got = await Promise.race([read, first]); }
      finally { clearTimeout(timer); caller.signal?.removeEventListener("abort", onAbort); }
      if (got === "late") return refuse(PAY_TEXT.lateStart);
      if (got === "cancelled") return refuse(PAY_TEXT.cancelled);
      tabs = got;
    }
    if (tabs === null) return refuse(PAY_TEXT.lostBefore);
    if (this.now() >= bound) return refuse(PAY_TEXT.lateStart);
    // The travel can end during the read of the tabs.
    const left = this.travelStop(first.travel, caller.scope, true);
    if (left !== null) return refuse(left);
    // Check 6, then check 7 and the hold of the scope, with no wait between them.
    const one = originTab(first.keys.origin, tabs, this.o.providerOrigins);
    if ("stop" in one) return refuse(one.stop);
    if ([...this.live.values()].some((x) => x.view.scope === caller.scope)) return refuse(PAY_TEXT.scopeWaits);
    const view: PayRequestView = { id: this.o.newId?.() ?? randomBytes(8).toString("hex"), scope: caller.scope, ...first.keys, tab: one.tab };
    let done!: (r: TravelOutcome) => void;
    const result = new Promise<TravelOutcome>((r) => { done = r; });
    const live: Live = { view, travel: first.travel, phase: "preparing", asked: false, answered: false, bound, boundTimer: null, order: null, hash: null, domain: null, t0, blocked: 0, guarded: 0, timer: null,
      cancelled: false, abort: new AbortController(), card: null, pressed: false, gone: false, payOpen: false, act: null, actEnd: null, preparing: null, done };
    this.live.set(view.id, live);
    this.busy.set(live.travel, (this.busy.get(live.travel) ?? 0) + 1);
    live.boundTimer = setTimeout(() => this.end(live, "stopped", PAY_TEXT.lateStart), Math.max(0, bound - this.now()));
    live.boundTimer.unref?.();
    const onCancel = () => this.cancel(live);
    caller.signal?.addEventListener("abort", onCancel, { once: true });
    if (caller.signal?.aborted) onCancel();
    void this.run(live).catch(() => this.end(live, "stopped", PAY_TEXT.noWindow));
    const r = await result;
    caller.signal?.removeEventListener("abort", onCancel);
    return r;
  }

  /** C11's checks 1, 2 and 5 of a travelled scope, in order; the first that fails gives its text. */
  private checks(input: Record<string, unknown>, scope: string): { stop: string } | { travel: string; keys: PayKeys } {
    // Check 1: a travelled scope of a live travel, and the agent browser is ready.
    const travel = this.o.facts.travelOf(scope);
    if (travel === null) return { stop: PAY_TEXT.remote };
    if (this.o.facts.leftMs(travel) === null) return { stop: PAY_TEXT.travelLeft };
    const notReady = this.o.world.notReady(scope);
    if (notReady !== null) return { stop: notReady };
    // Check 2: the pay key, the keys' forms, the Mac's memory protections, the travel's end at least 10 minutes ahead.
    if (!this.o.facts.payKey(travel)) return { stop: PAY_TEXT.travelRestarted };
    const formed = payKeys(input);
    if ("stop" in formed) return formed;
    if (!this.o.facts.protects()) return { stop: PAY_TEXT.protections };
    const soon = this.travelStop(travel, scope, true);
    if (soon !== null) return { stop: soon };
    // Checks 3 and 4 are the origin's. Check 5: the scope's list covers the origin's host.
    const host = new URL(formed.keys.origin).hostname;
    if (!this.o.world.covers(scope, host)) return { stop: PAY_TEXT.notAllowed(host) };
    return { travel, keys: formed.keys };
  }

  /** The travel of the scope is still live (and with `soon`, its end at least 10 minutes ahead): null, else the text. */
  private travelStop(travel: string, scope: string, soon: boolean): string | null {
    const left = this.o.facts.travelOf(scope) === travel ? this.o.facts.leftMs(travel) : null;
    if (left === null) return PAY_TEXT.travelLeft;
    return soon && left < TRAVEL_PAY_LIMITS.soonMs ? PAY_TEXT.travelSoon : null;
  }

  /** The card for the act: the travel is live and the protections hold (C12: the act stops before the press otherwise). */
  private cardStop(live: Live): string | null {
    if (live.gone) return PAY_TEXT.travelLeft;
    return this.travelStop(live.travel, live.view.scope, false) ?? (this.o.facts.protects() ? null : PAY_TEXT.protections);
  }

  /** The preparation, `pay_ask` and its answer (the call's answer), the card's wait, step 9's checks and the act. */
  private async run(live: Live): Promise<void> {
    let p: Prepared;
    const busyMs = Math.max(0, Math.min(this.checkMs, live.bound - this.now()));
    // The window is recorded in the continuation of the preparation itself, so an end during it finds the window.
    live.preparing = Promise.resolve().then(() => this.o.prepare(live.view, NO_CARD, live.abort.signal, { busyMs })).then(
      (r): Prepared => { if ("order" in r && r.act) live.act = r.act; return r; }, (): Prepared => ({ stop: PAY_TEXT.noWindow }));
    p = await (live.preparing as Promise<Prepared>);
    live.preparing = null;
    if (live.phase === "ended") { void this.endAct(live); return; }
    live.domain = p.domain ?? null;
    live.blocked += p.blocked ?? 0;
    live.guarded += p.guarded ?? 0;
    if (live.cancelled) { this.end(live, "stopped", PAY_TEXT.cancelled); return; }
    if ("stop" in p) { this.end(live, "stopped", p.stop, { listed: !p.noRequest }); return; }
    const order = orderForRequest(p.order, live.view, NO_CARD);
    if ("stop" in order) { this.end(live, "stopped", order.stop); return; }
    const left = this.travelStop(live.travel, live.view.scope, true);
    if (left !== null) { this.end(live, "stopped", left); return; }
    live.order = order;
    live.hash = orderHash(order);
    live.phase = "asking";
    live.asked = true;
    // The origin's answer takes the shorter of the ask's own time and the time that the bound leaves; the bound's timer
    // ends the request itself when it comes first.
    if (this.askMs < live.bound - this.now()) {
      live.timer = setTimeout(() => this.end(live, "stopped", PAY_TEXT.originSilent), this.askMs);
      live.timer.unref?.();
    }
    const v = live.view;
    let got: TravelAsked, silent = false;
    try { got = await this.o.cards.ask({ travel: live.travel, request: v.id, scope: v.scope, origin: v.origin, card: v.card, amount: v.amount, currency: v.currency, description: v.description, order }, live.abort.signal); }
    catch { silent = true; got = { end: "" }; }
    if (live.phase !== "asking") {
      // The request ended during the ask: a card that the source still gives goes to zeros.
      if ("accepted" in got) void got.card.then((c) => { if ("card" in c) zeroCard(c.card); }, () => {});
      return;
    }
    if (silent) { this.end(live, "stopped", PAY_TEXT.originSilent); return; }
    if (!("accepted" in got)) { this.end(live, "stopped", typeof got.end === "string" ? got.end : PAY_TEXT.originSilent, { origin: true }); return; }
    // The origin's `{}`: the call returns, and the request waits for the card.
    this.answer(live);
    let card: TravelCard;
    try { card = await got.card; } catch { card = { end: PAY_TEXT.originSilent }; }
    if ((live.phase as Live["phase"]) !== "waiting") { if ("card" in card) zeroCard(card.card); return; }
    if (!("card" in card)) { this.end(live, card.state ?? "stopped", typeof card.end === "string" ? card.end : PAY_TEXT.originSilent, { origin: card.byOrigin === true }); return; }
    live.card = card.card;
    // Step 9: the card opens only while the travel is live, its end at least 10 minutes ahead and the protections hold.
    const late = this.travelStop(live.travel, v.scope, true) ?? (this.o.facts.protects() ? null : PAY_TEXT.protections);
    if (late !== null) { this.end(live, "stopped", late); return; }
    live.phase = "acting";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    await this.runAct(live);
  }

  /** The origin's `{}`: the bound is over, the call returns its waiting text, and the Mac's own wait for the card (11 minutes at most) starts. */
  private answer(live: Live): void {
    live.phase = "waiting";
    live.answered = true;
    if (live.boundTimer) clearTimeout(live.boundTimer);
    live.boundTimer = null;
    if (live.timer) clearTimeout(live.timer);
    live.timer = setTimeout(() => this.end(live, "stopped", PAY_TEXT.expired), this.cardWaitMs);
    live.timer.unref?.();
    live.done(this.outcome("waiting", PAY_TEXT.waitingAnswer, live.view.origin, null));
  }

  private async runAct(live: Live): Promise<void> {
    const at = this.now();
    const ctx: PayActContext = {
      request: live.view,
      prepared: live.act,
      order: live.hash!,
      approval: { at, until: at + this.approvalMs },
      openCard: () => {
        const stop = this.cardStop(live);
        if (stop !== null) return { stop };
        return live.card ? { values: copyCard(live.card) } : { stop: PAY_TEXT.lostBefore };
      },
      keepUnknown: () => {
        if (live.phase !== "acting") return false;
        live.pressed = true;
        return true;
      },
      unfilteredOrder: true,
      pay: (state) => {
        if (live.phase !== "acting" || (state === "start") === live.payOpen) return;
        live.payOpen = state === "start";
        this.o.emit({ t: "ev", ev: "pay", state });
      },
      signal: live.abort.signal,
    };
    let end: PayActEnd;
    try { end = await this.o.act(ctx); }
    catch { end = { state: "stopped", text: PAY_TEXT.lostBefore }; }
    live.blocked += end.blocked ?? 0;
    live.guarded += end.guarded ?? 0;
    // C11: every end after the press that is not Paid or Declined is Unknown.
    if (live.pressed && end.state === "stopped") end = { state: "unknown", text: PAY_TEXT.unknown };
    else if (live.gone && end.state === "stopped") end = { state: "stopped", text: PAY_TEXT.travelLeft };
    this.end(live, end.state, end.text);
  }

  /** The agent's cancel before the call's answer ends the request (a preparation ends first); after the answer no cancel reaches it. */
  private cancel(live: Live): void {
    if (live.answered) return;
    if (live.phase === "preparing") { live.cancelled = true; live.abort.abort(); return; }
    if (live.phase === "asking") this.end(live, "stopped", PAY_TEXT.cancelled);
  }

  // ---------------------------------------------------------------- the end, the status

  private endAct(live: Live): Promise<void> | null {
    if (!live.act) return null;
    const act = live.act;
    live.actEnd ??= (async () => act.end())().catch(() => {});
    return live.actEnd;
  }

  /**
   * A request's end: the source's wait ends, the card's buffers go to zeros, the result stays in memory (not for check
   * 8's refusal, which started no request), a `pay` end that is owed, one `pay_done` for an end after `pay_ask` went (not
   * for the origin's own end), the log line, and the end of the act window; the call's answer, when it is still owed,
   * comes after that end. The request counts as a use of its travel until all of that is done.
   */
  private end(live: Live, state: PayState, text: string, o: { listed?: boolean; origin?: boolean } = {}): void {
    if (live.phase === "ended") return;
    live.phase = "ended";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    if (live.boundTimer) clearTimeout(live.boundTimer);
    live.boundTimer = null;
    this.live.delete(live.view.id);
    live.abort.abort();
    if (live.card) zeroCard(live.card);
    live.card = null;
    const at = this.now();
    const v = live.view;
    // A travel that ended while this request ran keeps no result of it.
    if (o.listed !== false && !this.gone.has(live.travel)) {
      const list = this.results.get(live.travel) ?? [];
      list.push({ id: v.id, scope: v.scope, origin: v.origin, state, text, at });
      this.results.set(live.travel, list);
    }
    this.settleGone(live.travel);
    // Each side effect has its own guard: one that throws changes nothing of the others, the call's answer or the release.
    if (live.payOpen) { live.payOpen = false; this.guarded("the pay event", () => this.o.emit({ t: "ev", ev: "pay", state: "end" })); }
    let sent: void | Promise<void>;
    if (live.asked && o.origin !== true) {
      this.guarded("the pay_done", () => {
        const { code, value } = payDoneOf(state, text);
        sent = this.o.cards.done({ travel: live.travel, request: v.id, state, code, value, at: isoTime(at), alert: alertOf(state, text) });
      });
    }
    this.guarded("the log line", () => this.logLine({ id: o.listed === false ? null : v.id, scope: v.scope, input: v, state, ms: at - live.t0, blocked: live.blocked, guarded: live.guarded }));
    const answer = this.outcome(state, text, v.origin, live.domain);
    void this.windowEnd(live).finally(() => {
      try { live.done(answer); } finally { void Promise.resolve(sent).catch(() => {}).then(() => this.release(live.travel)); }
    }).catch(() => {});
  }

  /** One side effect of an end: a throw leaves one log line with no value (and no throw of the log itself). */
  private guarded(what: string, f: () => void): void {
    try { f(); } catch { try { this.o.log(`pay: ${what} failed at a request's end`); } catch { /* the log has no say */ } }
  }

  /**
   * The end of the request's act window, also a window that a preparation still runs for, within the limit: a window
   * that does not end by then leaves one log line, and the request goes on to its release.
   */
  private windowEnd(live: Live): Promise<void> {
    const ending = live.act ? this.endAct(live) : live.preparing ? live.preparing.then(() => this.endAct(live), () => {}) : null;
    if (!ending) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => { try { this.o.log("pay: an act window did not end within the limit; its request is released"); } catch { /* the log has no say */ } resolve(); }, this.actEndMs);
      timer.unref?.();
      void ending.then(() => {}, () => {}).then(() => { clearTimeout(timer); resolve(); });
    });
  }

  /** A gone travel is forgotten when none of its requests runs any more. */
  private settleGone(travel: string): void {
    if (this.gone.has(travel) && ![...this.live.values()].some((l) => l.travel === travel)) this.gone.delete(travel);
  }

  /** One request of the travel is over; the waiters of `idle` go when none is left. */
  private release(travel: string): void {
    const n = (this.busy.get(travel) ?? 1) - 1;
    if (n > 0) { this.busy.set(travel, n); return; }
    this.busy.delete(travel);
    for (const f of this.idlers.get(travel) ?? []) f();
    this.idlers.delete(travel);
  }

  /** A request of the travel has not ended (C12: it counts as a use, so no idle end of the travel's Chrome comes during it). */
  running(travel: string): boolean { return (this.busy.get(travel) ?? 0) > 0; }

  /** Settles when no request of the travel runs, its act window's end included: the serving side stops the travel's Chrome only then. */
  idle(travel: string): Promise<void> {
    if (!this.running(travel)) return Promise.resolve();
    return new Promise<void>((r) => { const l = this.idlers.get(travel) ?? []; l.push(r); this.idlers.set(travel, l); });
  }

  private outcome(state: PayState | "waiting", text: string, origin: string, domain: string | null): TravelOutcome {
    if (state === "waiting") return { state, text, at: this.now(), origin, answer: text, isError: false };
    const a = agentAnswer(state, text, domain);
    return { state, text, at: this.now(), origin, answer: a.text, isError: a.isError };
  }

  private logLine(e: { id: string | null; scope: string; input: Record<string, unknown> | PayRequestView; state: PayState; ms: number; blocked: number; guarded: number }): void {
    this.o.log(payLogLine({ ...e, user: this.user, repo: this.o.repoOf?.(e.scope) ?? null }));
  }

  /**
   * `browser_pay_status` on the serving Mac (C11): the requests of the calling scope that the Mac holds, newest first: a
   * request that waits (from the answer of its call to its end) as `waiting`, a request that ended with its result.
   */
  status(scope: string): string {
    const travel = this.o.facts.travelOf(scope);
    const held: Held[] = travel === null ? [] : (this.results.get(travel) ?? []).filter((e) => e.scope === scope);
    const waiting: Held[] = [...this.live.values()].filter((l) => l.answered && l.view.scope === scope && l.travel === travel)
      .map((l) => ({ id: l.view.id, scope, origin: l.view.origin, state: "waiting" as const, text: PAY_TEXT.waitingStatus, at: l.t0 }));
    const list = [...held, ...waiting].map((e, i) => ({ e, i })).sort((a, b) => (a.e.at === b.e.at ? b.i - a.i : b.e.at - a.e.at))
      .map(({ e }) => ({ state: e.state, text: e.text, at: isoTime(e.at), origin: e.origin }));
    return JSON.stringify({ results: list });
  }

  /**
   * The travel ends or goes back (serving.ts, the hook of its sign-ins with no list): each request of the travel before
   * its card ends with the text of a travel that left; an act before its press stops (its signal) and gets that text; an
   * act after its press ends by its own rules. The travel's results go.
   */
  travelEnded(travel: string): void {
    for (const live of [...this.live.values()]) {
      if (live.travel !== travel) continue;
      if (live.phase !== "acting") { this.end(live, "stopped", PAY_TEXT.travelLeft); continue; }
      if (live.pressed) continue;
      live.gone = true;
      live.abort.abort();
    }
    this.results.delete(travel);
    if ([...this.live.values()].some((l) => l.travel === travel)) this.gone.add(travel);
  }

  /** The requests that have not ended (tests). */
  waiting(): number { return this.live.size; }

  /** The service stops: each request ends at once, `unknown` after its press, else with the lost window's text. */
  stop(): void {
    for (const live of [...this.live.values()]) {
      live.abort.abort();
      if (live.pressed) this.end(live, "unknown", PAY_TEXT.unknown);
      else this.end(live, "stopped", PAY_TEXT.lostBefore);
    }
  }
}
