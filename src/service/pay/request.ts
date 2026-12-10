// The card payment's requests in the service (contract C11, the card payment; C12, the card payments; the secure card
// checkout design, sections 7 and 8; the plan's Task 4, board ab-sta.5). No fill yet: the page's preparation (the
// session copy and the act page, with C11's check 8, the one private window: act.ts, the plan's Task 5a, board ab-sta.6)
// and the act (the fill, the press and the result: the plan's Task 5b) are injected here (`prepare`, `act`); the tests
// give fakes or the real preparation over fakes of CDP and the receiver.
//
// - open: C11's checks 1 to 7 in their order, with their texts (check 1's admission and readiness come as facts of the
//   caller and the world; check 6 reads the scope's tabs, the one wait of the checks; a known provider's hosted payment
//   page stops there, board ab-sta.14). A request that passes them gets
//   its id (16 lowercase hex digits at random) and the agent's tab, and it holds its scope (check 7) from then to its
//   end: check 7 and that hold have no wait between them. Its page is prepared; the page's total must be the request's
//   `amount` in its `currency`; then the service sends C12's `pay_request` and waits 10 minutes for the operator's answer.
// - The prepared act window (Prepared's `act`, board ab-sta.6) lives from the preparation to the request's end: the act
//   gets it in its context, and every end of the request ends it once (its clean end: act_end removes the merchant rule
//   90 and the act's rules, the lock of the one private window goes). The answer of `open` comes after that end.
// - approve (C12's `pay_approve`): `kind: operator` only; the snapshot and the state; the request (unknown, ended,
//   expired or answered: gone); the pane's seal with the purpose `browser-pay` and the binding of the service's own
//   request (its id, origin, amount, currency, card and page-order hash). A seal that does not open with it ends the
//   request, and no act starts. The operator's refusal ends it. An approval starts the act once, and is good for one act
//   within 10 minutes.
// - Each end of a request that sent a `pay_request` sends C12's `pay_result` once; each request's result goes to the
//   keep (keep.ts); `status` reads the keep for `browser_pay_status`.
//
// R1: no answer, event, status or log line holds a value of the card. The card's values are opened at check 4 only for
// C11's digit filter of the page's order (the number and the expiry, in buffers that go to zeros after the read), and the
// act opens them again (ctx.openCard). No log line holds the page's order, the agent's description, a URL path or a query.

import { randomBytes } from "node:crypto";
import { userInfo } from "node:os";
import { isAnyScope, SCOPE } from "../../relay/scopes.ts";
import { ERR, type By } from "../control.ts";
import { PAY_PURPOSE, zero } from "../signins/seal.ts";
import { originFits, TEXT as STORE_TEXT, type StoreState } from "../signins/store.ts";
import type { CardView } from "./digits.ts";
import { isoTime, PayKeep, type KeptResult } from "./keep.ts";
import { orderForRequest, orderHash, type EventOrder, type PageOrder } from "./order.ts";
import { isProviderOrigin } from "./providers.ts";
import { agentAnswer, alertOf, PAY_TEXT, type PayState } from "./texts.ts";
import { AMOUNT, CURRENCY } from "./wire.ts";

export { AMOUNT, CURRENCY };

/** C12's texts of `pay_approve`. */
export const APPROVE_TEXT = { gone: "this payment request is gone", mismatch: "this approval does not match the payment request" } as const;
/** The first values (C11; the plan's Global Constraints). */
export const PAY_LIMITS = { waitMs: 10 * 60_000, approvalMs: 10 * 60_000 } as const;
const DESCRIPTION_CHARS = 500, BUTTON_CHARS = 100;

/** A payment's result (C11): its state and text of C11's table, its time (ms) and the request's origin. */
export type PayResult = { state: PayState; text: string; at: number; origin: string };
/** The answer of `open`: the result, and the tool's text for the agent (C11, what the agent sees). */
export type PayOutcome = PayResult & { answer: string; isError: boolean };
/** The caller (C11, check 1): the MCP session's scope, its admission, and its cancel. */
export type PayCaller = { scope: string; admission: "local" | "remote"; signal?: AbortSignal };
/**
 * One tab of check 6's read: its id and URL, the model's link of the read, and `read`, the world's own key of the read
 * (the service keeps the read's model with it: service.ts).
 */
export type PayTab = { id: number; url: string; link?: number; read?: object };
/**
 * A request after its checks: what the preparation and the act get (no value of the card). `tab.link`: the model's link
 * of check 6's read, the one Chrome where the tab's id names that tab (act.ts).
 */
export type PayRequestView = {
  readonly id: string; readonly scope: string; readonly origin: string; readonly amount: string; readonly currency: string;
  readonly card: string; readonly description: string; readonly button: string | null; readonly tab: Readonly<PayTab>;
};
/**
 * The preparation's answer (the plan's Task 5): the act page's order (a page of the request's origin: a provider's hosted
 * payment page stops, board ab-sta.14, so no answer names a provider's origin); or a stop with C11's text (`noRequest`:
 * check 8's refusal, before the request, so no keep). `domain`: the merchant's registrable domain when the session copy
 * ran (the agent's text gets the block's line).
 */
export type Prepared = ({ order: PageOrder; act?: PreparedAct } | { stop: string; noRequest?: boolean }) & { domain?: string; blocked?: number; guarded?: number };
/**
 * The act window that the preparation holds (act.ts, PayActWindow; board ab-sta.6): from the preparation to the request's
 * end. `end` is its clean end, once (a second call gives the first call's promise): Fetch off, the tab's history,
 * `act_end` (the receiver closes the act's tabs and removes the merchant rule 90 and the act's rules), the lock of the one
 * private window released, the buffers zeroed. PayRequests calls it at each end of the request; a preparation that stops
 * ends its own window before it answers.
 */
export interface PreparedAct { end(): Promise<void> }
/** What the act gets after the approval (the plan's Task 5). */
export type PayActContext = {
  readonly request: PayRequestView;
  /** The act window of the preparation (act.ts, PayActWindow), or null with a fake preparation; PayRequests ends it at the request's end. */
  readonly prepared: PreparedAct | null;
  /** The approved page-order hash: the act reads the order again, and another hash stops it. */
  readonly order: string;
  /** The approval's time and the end of its 10 minutes (ms). */
  readonly approval: { readonly at: number; readonly until: number };
  /** The card's values again, from the last snapshot (C11): the act fills the buffers with zeros after its use. */
  openCard(): { values: CardBuffers } | { stop: string };
  /** C11's keep right before the press: `unknown` with the Unknown text; false when the write failed (the act then does not press). */
  keepUnknown(): boolean;
  /** C12's `pay` event: `start` right before the act's first key, `end` at the act's end. */
  pay(state: "start" | "end"): void;
  /** The request's abort: the service's stop aborts it, and the act then refuses the press (review-226 N5). */
  readonly signal: AbortSignal;
  /**
   * The approved hash is the hash of the order as the serving Mac read it, with no digit filter (C11, the order and the
   * digit filter): the act's reads of the order apply no filter, so they compare with that order. Set for a travelled payment.
   */
  readonly unfilteredOrder?: true;
};
export type PayActEnd = { state: PayState; text: string; blocked?: number; guarded?: number };
export type CardBuffers = { holder: Buffer; number: Buffer; expiry: Buffer; csc: Buffer; postal: Buffer };

/** The store's part of the payment (store.ts). */
export interface PayStore {
  state(): StoreState;
  /** The snapshot and the state of `pay_approve`'s check, or null when the store is open. */
  payState(): string | null;
  namedCard(name: string): { fields: { id: string; name: string }; file: Record<string, unknown> } | null;
  openCard(file: Record<string, unknown>): { values: CardBuffers } | { refused: "locked" | "cannot_open" };
  paySeal(sealed: { text: string; sender: string; rid: string; at: string }, purpose: string, fields: Record<string, string>): Record<string, unknown> | "rules" | "open";
}
/** The facts of the model for checks 1, 5 and 6 (the plan's Task 5 gives the real ones). */
export interface PayWorld {
  /** C11's readiness text of the scope's model, or null when ready (check 1). */
  notReady(scope: string): string | null;
  /** The scope's list covers the host (check 5). */
  covers(scope: string, host: string): boolean;
  /**
   * The scope's tabs: their ids and URLs, and the model's link of the read (check 6; the real world reads them from
   * Chrome: world.ts); null when the link changed during the read.
   */
  tabs(scope: string): PayTab[] | null | Promise<PayTab[] | null>;
}
/** The pane's seal of an approval, as `pay_approve` carries it. */
export type PaneSeal = { text: string; sender: string; rid: string; at: string };
/**
 * The requests of a travelled payment at the origin (pay/origin-pay.ts): `pay_approve`, the resend after a new hello
 * and the service's stop reach them through PayRequests, which owns the door's ops. `approve` answers null for a request
 * that this side does not hold.
 */
export interface TravelledRequests {
  approve(requestId: string, sealed: PaneSeal, said: (what: string) => void): { data: Record<string, unknown> } | { error: string } | null;
  resend(): void;
  stop(): void;
}
export type PayRequestsOptions = {
  store: PayStore;
  /** The service's state folder: pay-results.json is in it. */
  stateFolder: string;
  log: (line: string) => void;
  /** C12's events `pay_request`, `pay_result` and `pay` (only with the feature card_pay: signins/part.ts). */
  emit: (ev: Record<string, unknown>) => void;
  world: PayWorld;
  /** The session copy and the act page (the plan's Task 5): the page's order, or a stop. It ends at the signal. */
  prepare(req: PayRequestView, card: CardView, signal: AbortSignal): Promise<Prepared>;
  /** The act after the approval (the plan's Task 5): the fill, the press and the result. */
  act(ctx: PayActContext): Promise<PayActEnd>;
  /** The repo of the scope's session in the last set_sessions (the log line). */
  repoOf?: (scope: string) => string | null;
  /** Tests only: the test merchant's provider origins (`https://pay.localhost`), never in the shipped list. */
  providerOrigins?: readonly string[];
  /** Tests only: the clock (ms), a request id, shorter waits. */
  now?: () => number;
  newId?: () => string;
  limits?: Partial<{ waitMs: number; approvalMs: number; keepMs: number }>;
};

/** A request's keys after check 2's forms. */
export type PayKeys = Omit<PayRequestView, "id" | "scope" | "tab">;

/** C11's check 2, the keys' forms in their order: the keys, or the text of the first key that breaks its form. */
export function payKeys(input: Record<string, unknown>): { stop: string } | { keys: PayKeys } {
  const { card, origin, amount, currency, description, button } = input;
  if (typeof card !== "string" || !SCOPE.test(card)) return { stop: PAY_TEXT.key("card") };
  if (!originFits(origin)) return { stop: PAY_TEXT.key("origin") };
  if (typeof amount !== "string" || !AMOUNT.test(amount)) return { stop: PAY_TEXT.amount };
  if (typeof currency !== "string" || !CURRENCY.test(currency)) return { stop: PAY_TEXT.currency };
  if (typeof description !== "string" || [...description].length > DESCRIPTION_CHARS) return { stop: PAY_TEXT.description };
  if (button !== undefined && (typeof button !== "string" || [...button].length > BUTTON_CHARS)) return { stop: PAY_TEXT.key("button") };
  return { keys: { origin: origin as string, amount, currency, card, description, button: typeof button === "string" ? button : null } };
}

/**
 * C11's check 6 over the read of the scope's tabs: the one tab of the scope that shows a page of the origin, or the
 * check's text. The service cannot tie a known provider's hosted payment page to the merchant (board ab-sta.14, fail
 * closed until a binding exists): such a page is no page of the origin, and it stops the request when the origin is one,
 * or when no tab of the scope shows the origin.
 */
export function originTab(origin: string, all: readonly PayTab[] | unknown, providerOrigins?: readonly string[]): { stop: string } | { tab: PayTab } {
  const read = (Array.isArray(all) ? all as PayTab[] : []).flatMap((t) =>
    t !== null && typeof t === "object" && Number.isInteger(t.id) && typeof t.url === "string" && URL.canParse(t.url) ? [{ tab: t, origin: new URL(t.url).origin }] : []);
  const tabs = read.filter((x) => x.origin === origin).map((x) => x.tab);
  const hosted = (o: string) => isProviderOrigin(o, providerOrigins);
  if (hosted(origin) || (tabs.length === 0 && read.some((x) => hosted(x.origin)))) return { stop: PAY_TEXT.hostedPage(origin) };
  if (tabs.length !== 1) return { stop: PAY_TEXT.oneTab(origin) };
  const t = tabs[0];
  return { tab: { id: t.id, url: t.url, ...(t.link !== undefined ? { link: t.link } : {}), ...(t.read !== undefined ? { read: t.read } : {}) } };
}

/** The service's user for C11's log line. */
export function payUser(): string {
  try { return userInfo().username; } catch { return "unknown"; }
}

/**
 * C11's log line of each call: the user, the scope, the session's repo, the request id, the card's name, the origin, the
 * amount and the currency, the state, the time, and the requests that the block and the guard stopped. A value of a key
 * that breaks its form is not logged; no line holds a value of the card, the order, the description or a path.
 */
export function payLogLine(e: { user: string; id: string | null; scope: string; repo: string | null; input: Record<string, unknown> | PayRequestView; state: PayState; ms: number; blocked: number; guarded: number }): string {
  const i = e.input as Record<string, unknown>;
  const card = typeof i.card === "string" && SCOPE.test(i.card) ? i.card : "none";
  const origin = originFits(i.origin) ? i.origin as string : "none";
  const amount = typeof i.amount === "string" && AMOUNT.test(i.amount) ? i.amount : "none";
  const currency = typeof i.currency === "string" && CURRENCY.test(i.currency) ? i.currency : "none";
  const scope = isAnyScope(e.scope) ? e.scope : "none";
  return `pay: request ${e.id ?? "none"}: user ${e.user}, scope ${scope}, repo ${e.repo ?? "none"}, card ${card}, origin ${origin}, amount ${amount} ${currency}, state ${e.state}, ${Math.round(e.ms)} ms, ${e.blocked} blocked, ${e.guarded} guarded`;
}

type Live = {
  view: PayRequestView;
  phase: "preparing" | "waiting" | "approved" | "ended";
  order: EventOrder | null;
  hash: string | null;
  expires: number;
  domain: string | null;
  sent: boolean;
  t0: number;
  blocked: number;
  guarded: number;
  timer: NodeJS.Timeout | null;
  cancelled: boolean;
  abort: AbortController;
  unknownKept: boolean;
  payOpen: boolean;
  /** The prepared act window, and its end once it started. */
  act: PreparedAct | null;
  actEnd: Promise<void> | null;
  done: (r: PayOutcome) => void;
};

export class PayRequests {
  private readonly o: PayRequestsOptions;
  private readonly now: () => number;
  /** The keep of the results: the origin of a travelled payment (pay/origin-pay.ts) writes to it too. */
  readonly keep: PayKeep;
  private travelled: TravelledRequests | null = null;
  private readonly live = new Map<string, Live>();
  private readonly user: string;
  private readonly waitMs: number;
  private readonly approvalMs: number;

  constructor(o: PayRequestsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.waitMs = o.limits?.waitMs ?? PAY_LIMITS.waitMs;
    this.approvalMs = o.limits?.approvalMs ?? PAY_LIMITS.approvalMs;
    this.keep = new PayKeep({ stateFolder: o.stateFolder, log: o.log, now: this.now, keepMs: o.limits?.keepMs });
    this.user = payUser();
  }

  // ---------------------------------------------------------------- browser_pay

  /** C11's `browser_pay` for one call: the result at the request's end, or at once for a refusal by checks 1 to 7. */
  async open(input: Record<string, unknown>, caller: PayCaller): Promise<PayOutcome> {
    const t0 = this.now();
    const refuse = (stop: string) => {
      this.logLine({ id: null, scope: caller.scope, input, state: "stopped", ms: this.now() - t0, blocked: 0, guarded: 0 });
      return this.outcome({ state: "stopped", text: stop, at: this.now(), origin: originFits(input.origin) ? input.origin as string : "" }, null);
    };
    const first = this.checks(input, caller);
    if ("stop" in first) return refuse(first.stop);
    // Check 6 reads the scope's tabs (the real world asks Chrome); then check 7 and the hold of the scope, with no wait.
    let tabs: PayTab[] | null;
    try { tabs = await this.o.world.tabs(caller.scope); } catch { tabs = []; }
    if (tabs === null) { zero(first.card.number, first.card.expiry); return refuse(PAY_TEXT.lostBefore); }
    const checked = this.lastChecks(first, tabs, caller);
    if ("stop" in checked) { zero(first.card.number, first.card.expiry); return refuse(checked.stop); }
    const { view, card } = checked;
    let done!: (r: PayOutcome) => void;
    const result = new Promise<PayOutcome>((r) => { done = r; });
    const live: Live = { view, phase: "preparing", order: null, hash: null, expires: 0, domain: null, sent: false, t0, blocked: 0, guarded: 0,
      timer: null, cancelled: false, abort: new AbortController(), unknownKept: false, payOpen: false, act: null, actEnd: null, done };
    // The request holds its scope from here (check 7): no await came between check 7 and this line.
    this.live.set(view.id, live);
    const onCancel = () => this.cancel(live);
    caller.signal?.addEventListener("abort", onCancel, { once: true });
    if (caller.signal?.aborted) onCancel();
    void this.prepare(live, card).catch(() => this.end(live, "stopped", PAY_TEXT.noWindow)).finally(() => { zero(card.number, card.expiry); });
    const r = await result;
    caller.signal?.removeEventListener("abort", onCancel);
    return r;
  }

  /** C11's checks 1 to 5, in order; the first that fails gives its text. On success the keys and the card's view (checks 6 and 7: lastChecks). */
  private checks(input: Record<string, unknown>, caller: PayCaller): { stop: string } | { keys: PayKeys; card: CardView } {
    // Check 1: a local admission, and the agent browser is ready.
    if (caller.admission !== "local") return { stop: PAY_TEXT.remote };
    const notReady = this.o.world.notReady(caller.scope);
    if (notReady !== null) return { stop: notReady };
    // Check 2: each key has its form.
    const formed = payKeys(input);
    if ("stop" in formed) return formed;
    const { keys } = formed;
    const { card, origin } = keys;
    // Check 3: the store is open.
    if (this.o.store.state() !== "open") return { stop: PAY_TEXT.locked };
    // Check 4: a card of the name (a record of the kind card), and it opens. Only the number and the expiry stay, for the filter.
    const found = this.o.store.namedCard(card);
    if (!found) return { stop: PAY_TEXT.noCard(card) };
    const opened = this.o.store.openCard(found.file);
    if ("refused" in opened) return { stop: opened.refused === "locked" ? PAY_TEXT.locked : PAY_TEXT.cardCannotOpen };
    const v = opened.values;
    const view: CardView = { number: Buffer.from(v.number), expiry: Buffer.from(v.expiry) };
    zero(v.holder, v.number, v.expiry, v.csc, v.postal);
    const fail = (stop: string) => { zero(view.number, view.expiry); return { stop }; };
    // Check 5: the scope's list covers the origin's host.
    const host = new URL(origin).hostname;
    if (!this.o.world.covers(caller.scope, host)) return fail(PAY_TEXT.notAllowed(host));
    return { keys, card: view };
  }

  /** C11's checks 6 and 7, after the read of the scope's tabs: the request's view (its id is new), or the text of the check that failed. */
  private lastChecks(first: { keys: PayKeys; card: CardView }, all: readonly PayTab[], caller: PayCaller): { stop: string } | { view: PayRequestView; card: CardView } {
    // Check 6: exactly one tab of the scope shows a page of the origin.
    const one = originTab(first.keys.origin, all, this.o.providerOrigins);
    if ("stop" in one) return one;
    // Check 7: no other payment request of the scope waits.
    if ([...this.live.values()].some((x) => x.view.scope === caller.scope)) return { stop: PAY_TEXT.scopeWaits };
    const id = this.o.newId?.() ?? randomBytes(8).toString("hex");
    return { view: { id, scope: caller.scope, ...first.keys, tab: one.tab }, card: first.card };
  }

  /** The page's preparation, the total's check and the `pay_request`; then the request waits for the operator. */
  private async prepare(live: Live, card: CardView): Promise<void> {
    let p: Prepared;
    try { p = await this.o.prepare(live.view, card, live.abort.signal); }
    catch { p = { stop: PAY_TEXT.noWindow }; }
    // The act window of the preparation lives from here to the request's end (each end below ends it).
    if ("order" in p && p.act) live.act = p.act;
    // The request ended during the preparation (the service's stop): no pay_request goes, and its window ends now.
    if (live.phase === "ended") { void this.endAct(live); return; }
    live.domain = p.domain ?? null;
    live.blocked += p.blocked ?? 0;
    live.guarded += p.guarded ?? 0;
    if (live.cancelled) { this.end(live, "stopped", PAY_TEXT.cancelled); return; }
    if ("stop" in p) { this.end(live, "stopped", p.stop, { kept: !p.noRequest }); return; }
    const order = orderForRequest(p.order, live.view, card);
    if ("stop" in order) { this.end(live, "stopped", order.stop); return; }
    live.order = order;
    live.hash = orderHash(order);
    live.phase = "waiting";
    live.expires = this.now() + this.waitMs;
    live.timer = setTimeout(() => this.end(live, "stopped", PAY_TEXT.expired), this.waitMs);
    live.timer.unref?.();
    live.sent = true;
    this.o.emit(this.requestEvent(live));
  }

  /** C12's `pay_request` of a waiting request; `earlier` from the keep, read again at each send. */
  private requestEvent(live: Live): Record<string, unknown> {
    const v = live.view;
    const earlier = this.keep.of((e) => e.origin === v.origin && e.id !== v.id).map((e) => ({ state: e.state, text: e.text, at: e.at }));
    // No `provider_origin` (C12): a provider's hosted payment page stops (C11, check 6; board ab-sta.14).
    return { t: "ev", ev: "pay_request", id: v.id, scope: v.scope, origin: v.origin, order: live.order, description: v.description, card: v.card, expires: isoTime(live.expires), earlier };
  }

  /** C12: each `pay_request` that still waits goes again after each new hello of the daemon, with the same id. */
  resend(): void {
    for (const live of this.live.values()) if (live.phase === "waiting") this.o.emit(this.requestEvent(live));
    this.travelled?.resend();
  }

  /** The origin's travelled requests (pay/origin-pay.ts): its approvals and resends go through this part's ops. */
  attachTravel(t: TravelledRequests): void { this.travelled = t; }

  /** The agent's cancel: before the approval it ends the request (a preparation ends first); after it, the act goes on. */
  private cancel(live: Live): void {
    if (live.phase === "preparing") { live.cancelled = true; live.abort.abort(); return; }
    if (live.phase === "waiting") this.end(live, "stopped", PAY_TEXT.cancelled);
  }

  // ---------------------------------------------------------------- pay_approve (C12)

  /** C12's `pay_approve` after the door's checks: the snapshot and the state, the request, then the seal. */
  approve(requestId: string, sealed: { text: string; sender: string; rid: string; at: string }, kind: By["kind"]): { data: Record<string, unknown> } | { error: string } {
    // C12: the log names the request's id for each pay_approve (review-226 N4), and never the seal.
    const said = (what: string) => this.o.log(`pay: request ${/^[0-9a-f]{16}$/.test(requestId) ? requestId : "none"}: ${what}`);
    if (kind !== "operator") { said("an approval that is not the operator's"); return { error: ERR.notOperator }; }
    const state = this.o.store.payState();
    if (state !== null) { said(`an approval while the store cannot approve (${state})`); return { error: state }; }
    const live = this.live.get(requestId);
    if (!live) {
      const t = this.travelled?.approve(requestId, sealed, said) ?? null;
      if (t !== null) return t;
    }
    if (!live || live.phase !== "waiting") { said("an approval of a request that is gone"); return { error: APPROVE_TEXT.gone }; }
    if (this.now() >= live.expires) { said("an approval of a request that is gone"); this.end(live, "stopped", PAY_TEXT.expired); return { error: APPROVE_TEXT.gone }; }
    const v = live.view;
    const r = this.o.store.paySeal(sealed, PAY_PURPOSE, { op: "pay_approve", request: v.id, origin: v.origin, amount: v.amount, currency: v.currency, card: v.card, order: live.hash! });
    if (r === "rules") { said("an approval whose seal breaks the rid or at rules"); return { error: STORE_TEXT.sealed }; }
    if (r === "open") {
      said("an approval that does not match it; the request ends");
      this.end(live, "stopped", PAY_TEXT.mismatch);
      return { error: APPROVE_TEXT.mismatch };
    }
    if (r.answer === "refuse") {
      said("the operator refused it");
      this.end(live, "stopped", PAY_TEXT.refused);
      return { data: {} };
    }
    if (r.answer !== "approve") { said("an approval whose sealed answer is neither approve nor refuse"); return { error: STORE_TEXT.sealed }; }
    // The approval: the request id is used from here, and the act runs once.
    live.phase = "approved";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    said("the operator approved it");
    void this.runAct(live);
    return { data: {} };
  }

  private async runAct(live: Live): Promise<void> {
    const at = this.now();
    const ctx: PayActContext = {
      request: live.view,
      prepared: live.act,
      order: live.hash!,
      approval: { at, until: at + this.approvalMs },
      openCard: () => {
        const found = this.o.store.namedCard(live.view.card);
        if (this.o.store.state() !== "open") return { stop: PAY_TEXT.lockedBefore };
        if (!found) return { stop: PAY_TEXT.cardCannotOpen };
        const o = this.o.store.openCard(found.file);
        return "refused" in o ? { stop: o.refused === "locked" ? PAY_TEXT.lockedBefore : PAY_TEXT.cardCannotOpen } : { values: o.values };
      },
      keepUnknown: () => {
        if (live.phase !== "approved") return false;
        const ok = this.keep.put(this.kept(live, "unknown", PAY_TEXT.unknown, this.now()));
        if (ok) live.unknownKept = true;
        return ok;
      },
      pay: (state) => {
        if (live.phase !== "approved" || (state === "start") === live.payOpen) return;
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
    if (live.unknownKept && end.state === "stopped") end = { state: "unknown", text: PAY_TEXT.unknown };
    this.end(live, end.state, end.text);
  }

  // ---------------------------------------------------------------- the end, the keep, the status

  private kept(live: Live, state: PayState, text: string, at: number): KeptResult {
    return { id: live.view.id, scope: live.view.scope, origin: live.view.origin, state, text, at: isoTime(at), alert: alertOf(state, text) };
  }

  /** The end of the request's act window, once (its clean end); null when the request has none. */
  private endAct(live: Live): Promise<void> | null {
    if (!live.act) return null;
    live.actEnd ??= live.act.end().catch(() => {});
    return live.actEnd;
  }

  /**
   * A request's end: the keep, C12's `pay_result` (only after a `pay_request`), a `pay` end that is owed, the log line,
   * and the end of its act window (also after the act, which ends it itself: the second end is the first's). The call's
   * answer comes after that end, so the agent's tabs reach the merchant again when the answer comes.
   */
  private end(live: Live, state: PayState, text: string, o: { kept?: boolean } = {}): void {
    if (live.phase === "ended") return;
    live.phase = "ended";
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    this.live.delete(live.view.id);
    const at = this.now();
    if (o.kept !== false) this.keep.put(this.kept(live, state, text, at));
    if (live.payOpen) { live.payOpen = false; this.o.emit({ t: "ev", ev: "pay", state: "end" }); }
    if (live.sent) {
      const v = live.view;
      this.o.emit({ t: "ev", ev: "pay_result", id: v.id, scope: v.scope, origin: v.origin, state, text, at: isoTime(at), alert: alertOf(state, text) });
    }
    // Check 8's refusal (`kept` false) started no request: its log line names none.
    this.logLine({ id: o.kept === false ? null : live.view.id, scope: live.view.scope, input: live.view, state, ms: at - live.t0, blocked: live.blocked, guarded: live.guarded });
    const answer = this.outcome({ state, text, at, origin: live.view.origin }, live.domain);
    const ending = this.endAct(live);
    if (ending) void ending.then(() => live.done(answer));
    else live.done(answer);
  }

  private outcome(r: PayResult, domain: string | null): PayOutcome {
    const a = agentAnswer(r.state, r.text, domain);
    return { ...r, answer: a.text, isError: a.isError };
  }

  /** C11's log line of each call (payLogLine). */
  private logLine(e: { id: string | null; scope: string; input: Record<string, unknown> | PayRequestView; state: PayState; ms: number; blocked: number; guarded: number }): void {
    this.o.log(payLogLine({ ...e, user: this.user, repo: this.o.repoOf?.(e.scope) ?? null }));
  }

  /** The scope's results of the last 24 hours from the keep, the newest first. */
  results(scope: string): PayResult[] {
    return this.keep.of((e) => e.scope === scope).map((e) => ({ state: e.state, text: e.text, at: Date.parse(e.at), origin: e.origin }));
  }

  /** `browser_pay_status`'s compact JSON (C11): `{"results":[{"state","text","at","origin"}]}`, the newest first. */
  status(scope: string): string {
    return JSON.stringify({ results: this.keep.of((e) => e.scope === scope).map((e) => ({ state: e.state, text: e.text, at: e.at, origin: e.origin })) });
  }

  /** The requests that have not ended (tests; the status of a later task). */
  waiting(): number { return this.live.size; }

  /**
   * The service stops: each request ends, and its window goes (its act window's end: act_end and the lock). A request
   * after the press is `unknown` (C11: a stop of the service after the press); each other one lost its payment window
   * before the payment. No text names the stop (I2).
   */
  stop(): void {
    this.travelled?.stop();
    for (const live of [...this.live.values()]) {
      live.abort.abort();
      if (live.unknownKept) this.end(live, "unknown", PAY_TEXT.unknown);
      else this.end(live, "stopped", PAY_TEXT.lostBefore);
    }
  }
}
