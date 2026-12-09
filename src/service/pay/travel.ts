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
import { agentAnswer, alertOf, PAY_TEXT, type PayState } from "./texts.ts";

/** The first values (C12, the times and the ends of a payment). */
export const TRAVEL_PAY_LIMITS = {
  /** Steps 2 and 9: the travel's end on the Mac's clock at least this far ahead. */
  soonMs: 10 * 60_000,
  /** The Mac's own wait for the card: the approval's 10 minutes and one more. */
  cardWaitMs: PAY_LIMITS.waitMs + 60_000,
} as const;

/** C12's `pay_ask`: the request's fields, never a card value, a URL path or a query. */
export type TravelPayAsk = {
  readonly travel: string; readonly request: string; readonly scope: string; readonly origin: string; readonly card: string;
  readonly amount: string; readonly currency: string; readonly description: string; readonly order: EventOrder;
};
/** C12's `pay_done` of the serving Mac at the act's end. */
export type TravelPayDone = { travel: string; request: string; state: PayState; text: string; at: string; alert: boolean };
/** The source's answer: the card's values (the Mac fills them with zeros), or the end's text of C11's table. */
export type TravelCard = { card: CardBuffers } | { end: string };
/** The card's source of the serving Mac (step 5: `pay_ask`, the origin's answer and `pay_card`; `pay_done`). */
export interface TravelCardSource {
  /** The card for one request, or its end; the wait ends at the signal (the request's end). */
  ask(ask: TravelPayAsk, signal: AbortSignal): Promise<TravelCard>;
  /** The request's end after its card came. */
  done(done: TravelPayDone): void;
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
  prepare(req: PayRequestView, card: CardView, signal: AbortSignal): Promise<Prepared>;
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
  limits?: Partial<{ cardWaitMs: number; approvalMs: number }>;
};

/** No card on the Mac before `pay_card`: the preparation's digit filter has no value to find. */
const NO_CARD: CardView = Object.freeze({ number: Buffer.alloc(0), expiry: Buffer.alloc(0) });
const zeroCard = (c: CardBuffers) => { for (const b of [c.holder, c.number, c.expiry, c.csc, c.postal]) b.fill(0); };
const copyCard = (c: CardBuffers): CardBuffers => ({ holder: Buffer.from(c.holder), number: Buffer.from(c.number), expiry: Buffer.from(c.expiry), csc: Buffer.from(c.csc), postal: Buffer.from(c.postal) });

type Live = {
  view: PayRequestView;
  travel: string;
  phase: "preparing" | "asking" | "acting" | "ended";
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
  /** The source gave a card: the end sends `pay_done`. */
  carded: boolean;
  /** The act came to its press (its keep's unknown). */
  pressed: boolean;
  /** The travel ended during the act, before the press. */
  gone: boolean;
  payOpen: boolean;
  act: PreparedAct | null;
  actEnd: Promise<void> | null;
  done: (r: PayOutcome) => void;
};
type Held = { id: string; scope: string; origin: string; state: PayState; text: string; at: number };

export class TravelPay {
  private readonly o: TravelPayOptions;
  private readonly now: () => number;
  private readonly cardWaitMs: number;
  private readonly approvalMs: number;
  private readonly user: string;
  private readonly live = new Map<string, Live>();
  /** The results of each travel's requests, in memory only, until the travel's end. */
  private readonly results = new Map<string, Held[]>();

  constructor(o: TravelPayOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.cardWaitMs = o.limits?.cardWaitMs ?? TRAVEL_PAY_LIMITS.cardWaitMs;
    this.approvalMs = o.limits?.approvalMs ?? PAY_LIMITS.approvalMs;
    this.user = payUser();
  }

  // ---------------------------------------------------------------- browser_pay

  /** C11's `browser_pay` of a travelled scope: the result at the request's end, or at once for a refusal by the checks. */
  async open(input: Record<string, unknown>, caller: PayCaller): Promise<PayOutcome> {
    const t0 = this.now();
    const refuse = (stop: string) => {
      this.logLine({ id: null, scope: caller.scope, input, state: "stopped", ms: this.now() - t0, blocked: 0, guarded: 0 });
      return this.outcome("stopped", stop, originFits(input.origin) ? input.origin as string : "", null);
    };
    const first = this.checks(input, caller.scope);
    if ("stop" in first) return refuse(first.stop);
    let tabs: PayTab[] | null;
    try { tabs = await this.o.world.tabs(caller.scope); } catch { tabs = []; }
    if (tabs === null) return refuse(PAY_TEXT.lostBefore);
    // The travel can end during the read of the tabs.
    const left = this.travelStop(first.travel, caller.scope, true);
    if (left !== null) return refuse(left);
    // Check 6, then check 7 and the hold of the scope, with no wait between them.
    const one = originTab(first.keys.origin, tabs, this.o.providerOrigins);
    if ("stop" in one) return refuse(one.stop);
    if ([...this.live.values()].some((x) => x.view.scope === caller.scope)) return refuse(PAY_TEXT.scopeWaits);
    const view: PayRequestView = { id: this.o.newId?.() ?? randomBytes(8).toString("hex"), scope: caller.scope, ...first.keys, tab: one.tab };
    let done!: (r: PayOutcome) => void;
    const result = new Promise<PayOutcome>((r) => { done = r; });
    const live: Live = { view, travel: first.travel, phase: "preparing", order: null, hash: null, domain: null, t0, blocked: 0, guarded: 0, timer: null,
      cancelled: false, abort: new AbortController(), card: null, carded: false, pressed: false, gone: false, payOpen: false, act: null, actEnd: null, done };
    this.live.set(view.id, live);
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

  /** The preparation, the card's source, step 9's checks and the act. */
  private async run(live: Live): Promise<void> {
    let p: Prepared;
    try { p = await this.o.prepare(live.view, NO_CARD, live.abort.signal); }
    catch { p = { stop: PAY_TEXT.noWindow }; }
    if ("order" in p && p.act) live.act = p.act;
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
    live.timer = setTimeout(() => this.end(live, "stopped", PAY_TEXT.expired), this.cardWaitMs);
    live.timer.unref?.();
    const v = live.view;
    let got: TravelCard;
    try { got = await this.o.cards.ask({ travel: live.travel, request: v.id, scope: v.scope, origin: v.origin, card: v.card, amount: v.amount, currency: v.currency, description: v.description, order }, live.abort.signal); }
    catch { got = { end: PAY_TEXT.originSilent }; }
    if (live.phase !== "asking") { if ("card" in got) zeroCard(got.card); return; }
    if (!("card" in got)) { this.end(live, "stopped", typeof got.end === "string" ? got.end : PAY_TEXT.originSilent); return; }
    live.card = got.card;
    live.carded = true;
    // Step 9: the card opens only while the travel is live, its end at least 10 minutes ahead and the protections hold.
    const late = this.travelStop(live.travel, v.scope, true) ?? (this.o.facts.protects() ? null : PAY_TEXT.protections);
    if (late !== null) { this.end(live, "stopped", late); return; }
    live.phase = "acting";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    await this.runAct(live);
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

  /** The agent's cancel: before the card it ends the request (a preparation ends first); with the card, the act goes on. */
  private cancel(live: Live): void {
    if (live.phase === "preparing") { live.cancelled = true; live.abort.abort(); return; }
    if (live.phase === "asking") this.end(live, "stopped", PAY_TEXT.cancelled);
  }

  // ---------------------------------------------------------------- the end, the status

  private endAct(live: Live): Promise<void> | null {
    if (!live.act) return null;
    live.actEnd ??= live.act.end().catch(() => {});
    return live.actEnd;
  }

  /**
   * A request's end: the source's wait ends, the card's buffers go to zeros, the result stays in memory (not for check
   * 8's refusal, which started no request), a `pay` end that is owed, `pay_done` after a card, the log line, and the end
   * of the act window; the call's answer comes after that end.
   */
  private end(live: Live, state: PayState, text: string, o: { listed?: boolean } = {}): void {
    if (live.phase === "ended") return;
    live.phase = "ended";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    this.live.delete(live.view.id);
    live.abort.abort();
    if (live.card) zeroCard(live.card);
    live.card = null;
    const at = this.now();
    const v = live.view;
    if (o.listed !== false) {
      const list = this.results.get(live.travel) ?? [];
      list.push({ id: v.id, scope: v.scope, origin: v.origin, state, text, at });
      this.results.set(live.travel, list);
    }
    if (live.payOpen) { live.payOpen = false; this.o.emit({ t: "ev", ev: "pay", state: "end" }); }
    if (live.carded) this.o.cards.done({ travel: live.travel, request: v.id, state, text, at: isoTime(at), alert: alertOf(state, text) });
    this.logLine({ id: o.listed === false ? null : v.id, scope: v.scope, input: v, state, ms: at - live.t0, blocked: live.blocked, guarded: live.guarded });
    const answer = this.outcome(state, text, v.origin, live.domain);
    const ending = this.endAct(live);
    if (ending) void ending.then(() => live.done(answer));
    else live.done(answer);
  }

  private outcome(state: PayState, text: string, origin: string, domain: string | null): PayOutcome {
    const a = agentAnswer(state, text, domain);
    return { state, text, at: this.now(), origin, answer: a.text, isError: a.isError };
  }

  private logLine(e: { id: string | null; scope: string; input: Record<string, unknown> | PayRequestView; state: PayState; ms: number; blocked: number; guarded: number }): void {
    this.o.log(payLogLine({ ...e, user: this.user, repo: this.o.repoOf?.(e.scope) ?? null }));
  }

  /** `browser_pay_status` on the serving Mac (C11): the scope's results of its travel in memory, the newest first. */
  status(scope: string): string {
    const travel = this.o.facts.travelOf(scope);
    const list = travel === null ? [] : (this.results.get(travel) ?? []).map((e, i) => ({ e, i })).filter(({ e }) => e.scope === scope)
      .sort((a, b) => (a.e.at === b.e.at ? b.i - a.i : b.e.at - a.e.at)).map(({ e }) => ({ state: e.state, text: e.text, at: isoTime(e.at), origin: e.origin }));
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
