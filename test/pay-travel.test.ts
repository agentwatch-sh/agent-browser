// The card payment through the travel on the serving Mac (contract C11, the card payment through the travel: check 1 of
// a travelled scope, check 2's travel checks, the texts, browser_pay_status on the serving Mac; C12, the travel: pay_ask's
// fields, the 10-minute rules, the ends of a payment; the card-through-travel design, 4.3 to 4.5, its step 3). TravelPay
// (src/service/pay/travel.ts) over fakes: the travel's facts, the model's facts, the preparation, the act and the card's
// source, which step 5 fills over the carrier. No Chrome, no carrier, no seal. Every value here is a made-up TEST value,
// and the card is a provider's published test number (pay-test-cards.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import type { CardView } from "../src/service/pay/digits.ts";
import { parseOrder, type PageOrder } from "../src/service/pay/order.ts";
import type { CardBuffers, PayActContext, PayActEnd, PayRequestView, Prepared, PreparedAct } from "../src/service/pay/request.ts";
import { PAY_TEXT, payDoneOf } from "../src/service/pay/texts.ts";
import { TRAVEL_PAY_LIMITS, TravelPay, type TravelAsked, type TravelCard, type TravelPayAsk, type TravelPayDone } from "../src/service/pay/travel.ts";
import { TEST_CARD_VALUES, TEST_CARDS } from "./pay-test-cards.ts";
import { AGENT_TAB } from "./pay-act-fakes.ts";
import { CONFIRMATION, confirmation, FillBrowser, fillCheckout } from "./pay-fill-fakes.ts";

const TRAVEL = "t-a0b1c2d3e4f5a6b7", OTHER_TRAVEL = "t-fedcba9876543210";
const SCOPE = "box-a/s1", SCOPE_2 = "box-a/s2";
const ORIGIN = "https://shop.example.com";
const MIN = 60_000;
const PAY = { card: "visa-1", origin: ORIGIN, amount: "51.00", currency: "USD", description: "Two adult zoo tickets for Saturday" };
const CHECKOUT = ["Zoo entry – adult × 2: $48.00", "Service fee: $3.00", "Total: $51.00", "Deliver to: Ann Example", "Email: ann@example.com"];
const PAID = `Paid: 51.00 USD to ${ORIGIN}, order SHOP-1001`;
const BLOCK = "Your tabs could not reach example.com from the copy of the checkout to the end of the payment.";

const card = (): CardBuffers => ({
  holder: Buffer.from(TEST_CARD_VALUES.holder), number: Buffer.from(TEST_CARDS.visa), expiry: Buffer.from(TEST_CARD_VALUES.expiry),
  csc: Buffer.from(TEST_CARD_VALUES.csc), postal: Buffer.from(TEST_CARD_VALUES.postal),
});
const parts = (c: CardBuffers) => [c.holder, c.number, c.expiry, c.csc, c.postal];
const zeros = (c: CardBuffers) => parts(c).every((b) => b.length > 0 && b.every((x) => x === 0));
const zeroCard = (c: CardBuffers) => { for (const b of parts(c)) b.fill(0); };
/** Each text that must never leave the card's buffers: the number, its last four digits, the expiry, the holder, the postal code. */
const CARD_TEXTS = [TEST_CARDS.visa, TEST_CARDS.visa.slice(-4), TEST_CARD_VALUES.expiry, TEST_CARD_VALUES.holder, TEST_CARD_VALUES.postal];
const settle = () => new Promise((r) => setImmediate(r));
async function until(f: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 2000;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

type Gate<T> = { promise: Promise<T>; open: (v: T) => void };
const gate = <T>(): Gate<T> => { let open!: (v: T) => void; const promise = new Promise<T>((r) => { open = r; }); return { promise, open }; };

function rig(o: { waitMs?: number; callMs?: number; checkMs?: number; askMs?: number; actEndMs?: number } = {}) {
  const w = {
    facts: { travels: new Map([[SCOPE, TRAVEL], [SCOPE_2, TRAVEL]]), left: 25 * MIN as number | null, payKey: true, protects: true },
    world: { notReady: null as string | null, covers: true, tabs: { [SCOPE]: [{ id: 7, url: `${ORIGIN}/checkout?cart=1` }], [SCOPE_2]: [{ id: 8, url: `${ORIGIN}/checkout?cart=2` }] } as Record<string, { id: number; url: string }[] | null> },
    logs: [] as string[], events: [] as any[],
    prepared: [] as { req: PayRequestView; card: CardView; signal: AbortSignal; busyMs: number }[],
    page: { lines: CHECKOUT, stop: null as Prepared | null, gate: null as Promise<void> | null },
    windows: [] as { ends: number }[],
    acts: [] as PayActContext[],
    actDoes: null as unknown as (ctx: PayActContext) => Promise<PayActEnd>,
    /** The act's copies of the card (from ctx.openCard), each zeroed by the act. */
    copies: [] as CardBuffers[],
    asks: [] as { ask: TravelPayAsk; signal: AbortSignal }[],
    cards: [] as CardBuffers[],
    /** The source's answer to pay_ask: the origin's `{}` with the card's promise, or a refusal. */
    asked: null as unknown as (a: TravelPayAsk, signal: AbortSignal) => Promise<TravelAsked>,
    /** The card's promise after the origin's `{}`: the card (the approval), or the end of the request. */
    answer: null as unknown as (a: TravelPayAsk, signal: AbortSignal) => Promise<TravelCard>,
    dones: [] as TravelPayDone[],
    /** Faults of the sinks, and a gate that holds the tab read or the act window's end. */
    fail: { done: false, emit: false, log: false },
    tabsGate: null as Promise<void> | null,
    windowGate: null as Promise<void> | null,
    pay: null as unknown as TravelPay,
  };
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
  w.asked = async (a, signal) => ({ accepted: true, card: w.answer(a, signal) });
  // An act as PayAct runs it: the card at step 1, `pay` start, the card again right before the press, the keep's unknown,
  // the press; its own copies go to zeros at its end.
  w.actDoes = async (ctx) => {
    const opened = ctx.openCard();
    if ("stop" in opened) return { state: "stopped", text: opened.stop };
    w.copies.push(opened.values);
    try {
      ctx.pay("start");
      const again = ctx.openCard();
      if ("stop" in again) return { state: "stopped", text: again.stop };
      zeroCard(again.values);
      if (!ctx.keepUnknown()) return { state: "stopped", text: PAY_TEXT.keepFailed };
      return { state: "paid", text: PAID };
    } finally { ctx.pay("end"); zeroCard(opened.values); }
  };
  let n = 0;
  w.pay = new TravelPay({
    facts: { travelOf: (scope) => w.facts.travels.get(scope) ?? null, leftMs: (travel) => (travel === TRAVEL ? w.facts.left : null), payKey: () => w.facts.payKey, protects: () => w.facts.protects },
    world: { notReady: () => w.world.notReady, covers: () => w.world.covers, tabs: async (scope) => { if (w.tabsGate) await w.tabsGate; return w.world.tabs[scope] === undefined ? [] : w.world.tabs[scope]; } },
    prepare: async (req, view, signal, limits) => {
      w.prepared.push({ req, card: view, signal, busyMs: limits.busyMs });
      if (w.page.gate) await Promise.race([w.page.gate, new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true }))]);
      if (w.page.stop) return w.page.stop;
      const order = parseOrder({ lines: w.page.lines, inputs: [] }, view);
      if ("stop" in order) return order;
      const win = { ends: 0 };
      w.windows.push(win);
      const act: PreparedAct = { end: async () => { if (w.windowGate) await w.windowGate; win.ends++; } };
      return { order: order as PageOrder, domain: "example.com", act };
    },
    act: async (ctx) => { w.acts.push(ctx); return w.actDoes(ctx); },
    cards: { ask: (a, signal) => { w.asks.push({ ask: a, signal }); return w.asked(a, signal); }, done: (d) => { if (w.fail.done) throw new Error("done"); w.dones.push(d); } },
    emit: (ev) => { if (w.fail.emit) throw new Error("emit"); w.events.push(ev); }, log: (l) => { if (w.fail.log) throw new Error("log"); w.logs.push(l); },
    repoOf: (scope) => (w.facts.travels.has(scope) ? "acme.web" : null),
    newId: () => `abcdef00000000${String(++n).padStart(2, "0")}`,
    limits: { ...(o.waitMs !== undefined ? { cardWaitMs: o.waitMs } : {}), ...(o.callMs !== undefined ? { callMs: o.callMs } : {}), ...(o.checkMs !== undefined ? { checkMs: o.checkMs } : {}), ...(o.askMs !== undefined ? { askMs: o.askMs } : {}), ...(o.actEndMs !== undefined ? { actEndMs: o.actEndMs } : {}) },
  });
  return w;
}
type Rig = ReturnType<typeof rig>;
const open = (w: Rig, input: Record<string, unknown> = PAY, scope = SCOPE, signal?: AbortSignal, arrivedAt?: number) => w.pay.open(input, { scope, admission: "remote", ...(signal ? { signal } : {}), ...(arrivedAt !== undefined ? { arrivedAt } : {}) });
/** The request's end after its call returned: no request waits any more; the scope's newest result. */
async function ended(w: Rig, scope = SCOPE): Promise<{ state: string; text: string; at: string; origin: string }> {
  const list = () => JSON.parse(w.pay.status(scope)).results as { state: string; text: string; at: string; origin: string }[];
  await until(() => list().every((x) => x.state !== "waiting") && (list().length > 0 || w.pay.waiting() === 0), "the request ends");
  await settle();
  return list()[0];
}
/** A call that gets the origin's `{}`: the call's outcome at once; the request's end by `ended`. */
const WAITING = { state: "waiting", text: PAY_TEXT.waitingAnswer, answer: PAY_TEXT.waitingAnswer, isError: false };

// ---------------------------------------------------------------- the checks before the request

test("the checks of a travelled scope in C11's order, each with its text (check 1: a live travel, the readiness; check 2: the pay key, the keys, the Mac's memory protections, the travel's end 10 minutes ahead; check 5: the list; check 6: one tab of the origin); a refusal prepares nothing, asks the origin nothing, sends no event, and logs one line with no request id", async () => {
  const cases: [string, (w: Rig) => void, Record<string, unknown>, string][] = [
    ["a scope with no travel", (w) => { w.facts.travels.delete(SCOPE); }, PAY, PAY_TEXT.remote],
    ["a travel that is not live (it ended or went back)", (w) => { w.facts.left = null; }, PAY, PAY_TEXT.travelLeft],
    ["not ready", (w) => { w.world.notReady = "The agent browser is not ready: its extension is not connected."; }, PAY, "The agent browser is not ready: its extension is not connected."],
    ["no pay key (the serving service restarted)", (w) => { w.facts.payKey = false; }, PAY, PAY_TEXT.travelRestarted],
    ["the card's name", () => {}, { ...PAY, card: "no such/name" }, PAY_TEXT.key("card")],
    ["the origin", () => {}, { ...PAY, origin: `${ORIGIN}/checkout` }, PAY_TEXT.key("origin")],
    ["the amount", () => {}, { ...PAY, amount: "0.00" }, PAY_TEXT.amount],
    ["the currency", () => {}, { ...PAY, currency: "usd" }, PAY_TEXT.currency],
    ["the description", () => {}, { ...PAY, description: "x".repeat(501) }, PAY_TEXT.description],
    ["the button", () => {}, { ...PAY, button: 5 }, PAY_TEXT.key("button")],
    ["the Mac's memory protections", (w) => { w.facts.protects = false; }, PAY, PAY_TEXT.protections],
    ["the travel's end less than 10 minutes ahead", (w) => { w.facts.left = 10 * MIN - 1; }, PAY, PAY_TEXT.travelSoon],
    ["the list", (w) => { w.world.covers = false; }, PAY, PAY_TEXT.notAllowed("shop.example.com")],
    ["no tab of the origin", (w) => { w.world.tabs[SCOPE] = [{ id: 7, url: "https://other.example.com/" }]; }, PAY, PAY_TEXT.oneTab(ORIGIN)],
    ["two tabs of the origin", (w) => { w.world.tabs[SCOPE] = [{ id: 7, url: `${ORIGIN}/a` }, { id: 9, url: `${ORIGIN}/b` }]; }, PAY, PAY_TEXT.oneTab(ORIGIN)],
    ["a provider's hosted payment page", (w) => { w.world.tabs[SCOPE] = [{ id: 7, url: "https://checkout.stripe.com/c/pay/cs_test_x" }]; }, PAY, PAY_TEXT.hostedPage(ORIGIN)],
    ["a read of the tabs whose link changed", (w) => { w.world.tabs[SCOPE] = null; }, PAY, PAY_TEXT.lostBefore],
  ];
  for (const [what, set, input, text] of cases) {
    const w = rig();
    set(w);
    const r = await open(w, input);
    assert.deepEqual([r.state, r.text, r.answer, r.isError], ["stopped", text, `Not paid: ${text}`, true], what);
    assert.equal(w.prepared.length + w.asks.length + w.events.length + w.dones.length, 0, `${what}: nothing starts`);
    assert.equal(w.logs.length, 1, what);
    assert.match(w.logs[0], /^pay: request none: user \S+, scope /, what);
    assert.equal(w.pay.waiting(), 0);
    assert.equal(JSON.parse(w.pay.status(SCOPE)).results.length, 0, `${what}: no result`);
  }
  // The order: the first check that fails gives its text.
  const firstOf = async (set: (w: Rig) => void, input: Record<string, unknown> = PAY) => { const w = rig(); set(w); return (await open(w, input)).text; };
  assert.equal(await firstOf((w) => { w.facts.left = null; w.world.notReady = "not ready"; }), PAY_TEXT.travelLeft, "the travel before the readiness");
  assert.equal(await firstOf((w) => { w.world.notReady = "not ready"; w.facts.payKey = false; }), "not ready", "the readiness before the pay key");
  assert.equal(await firstOf((w) => { w.facts.payKey = false; }, { ...PAY, amount: "x" }), PAY_TEXT.travelRestarted, "the pay key before the keys");
  assert.equal(await firstOf((w) => { w.facts.protects = false; }, { ...PAY, amount: "x" }), PAY_TEXT.amount, "the keys before the protections");
  assert.equal(await firstOf((w) => { w.facts.protects = false; w.facts.left = MIN; }), PAY_TEXT.protections, "the protections before the end");
  assert.equal(await firstOf((w) => { w.facts.left = MIN; w.world.covers = false; }), PAY_TEXT.travelSoon, "the end before the list");
  assert.equal(await firstOf((w) => { w.world.covers = false; w.world.tabs[SCOPE] = []; }), PAY_TEXT.notAllowed("shop.example.com"), "the list before the tabs");
  // Exactly 10 minutes ahead is enough.
  const w = rig();
  w.facts.left = 10 * MIN;
  assert.equal((await open(w)).state, "waiting");
  assert.equal((await ended(w)).state, "paid");
});

test("check 7: while a request of the scope waits (also after its call returned), a second one of that scope gets C11's text at once; another scope of the same travel asks on its own", async () => {
  const w = rig();
  const held = gate<TravelCard>();
  const later = w.answer;
  w.answer = () => { w.answer = later; return held.promise; };
  const first = await open(w);
  assert.equal(first.state, "waiting", "the first call returned at the origin's {}");
  assert.equal(w.pay.waiting(), 1, "its request lives on");
  const second = await open(w);
  assert.deepEqual([second.state, second.text], ["stopped", PAY_TEXT.scopeWaits]);
  assert.equal(w.prepared.length, 1, "the second one prepared nothing");
  const other = await open(w, PAY, SCOPE_2);
  assert.equal(other.state, "waiting");
  assert.equal(w.asks[1].ask.scope, SCOPE_2);
  assert.equal((await ended(w, SCOPE_2)).state, "paid", "another scope of the travel pays while the first one waits");
  const c1 = card();
  held.open({ card: c1 });
  assert.equal((await ended(w)).state, "paid");
  assert.ok(zeros(c1) && w.cards.every(zeros), "the card's buffers are zeros at the end");
});

// ---------------------------------------------------------------- the answer at once (C11, the answer of a travelled call)

test("the answer at once: the call ends when the origin answers pay_ask with {} (the waiting text verbatim, no error), before the card, the act or the result; the request lives on and browser_pay_status gives `waiting` with its text and start, then the result", async () => {
  const w = rig();
  const held = gate<TravelCard>();
  w.answer = () => held.promise;
  const r = await open(w);
  assert.deepEqual({ state: r.state, text: r.text, answer: r.answer, isError: r.isError }, { ...WAITING });
  assert.equal(w.acts.length, 0, "no act yet");
  assert.equal(w.pay.waiting(), 1);
  const st = JSON.parse(w.pay.status(SCOPE));
  assert.equal(st.results.length, 1);
  assert.deepEqual({ ...st.results[0], at: "-" }, { state: "waiting", text: PAY_TEXT.waitingStatus, at: "-", origin: ORIGIN });
  assert.match(st.results[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(Object.keys(st.results[0]).sort(), ["at", "origin", "state", "text"]);
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE_2)), { results: [] }, "another scope's status does not list it");
  assert.equal(w.windows[0].ends, 0, "the act window stays open while the request waits");
  // The agent's cancel after the answer reaches no request.
  const ac = new AbortController();
  const w2 = rig();
  const held2 = gate<TravelCard>();
  w2.answer = () => held2.promise;
  assert.equal((await open(w2, PAY, SCOPE, ac.signal)).state, "waiting");
  ac.abort();
  await settle();
  assert.equal(w2.pay.waiting(), 1, "a cancel after the call's answer ends nothing");
  // The card comes: the act runs after the call returned; the result replaces `waiting`.
  const c = card();
  held.open({ card: c });
  const end = await ended(w);
  assert.deepEqual([end.state, end.text, end.origin], ["paid", PAID, ORIGIN]);
  assert.equal(JSON.parse(w.pay.status(SCOPE)).results.length, 1, "one entry: the result, no waiting one");
  assert.equal(w.acts.length, 1);
  assert.ok(zeros(c));
  held2.open({ card: card() });
  await ended(w2);
});

test("a request: its id (16 hex digits), the preparation with no card on the Mac, pay_ask's fields only (no card value, no URL path or query), the card from the source, the act in the prepared window, then the card's buffers at zeros, the window's end, one pay_done with its code, and the status", async () => {
  const w = rig();
  const r = await open(w);
  assert.equal(r.state, "waiting");
  const end = await ended(w);
  assert.deepEqual([end.state, end.text], ["paid", PAID]);
  // The preparation: the request's view (the agent's tab, the keys) and an empty card view (the card is at the origin).
  assert.equal(w.prepared.length, 1);
  const req = w.prepared[0].req;
  assert.match(req.id, /^[0-9a-f]{16}$/);
  assert.deepEqual({ ...req, tab: { ...req.tab } }, { id: req.id, scope: SCOPE, origin: ORIGIN, amount: "51.00", currency: "USD", card: "visa-1", description: PAY.description, button: null, tab: { id: 7, url: `${ORIGIN}/checkout?cart=1` } });
  assert.deepEqual([w.prepared[0].card.number.length, w.prepared[0].card.expiry.length], [0, 0], "no card value on the Mac before pay_card");
  // pay_ask: exactly its fields, with the page's order.
  assert.equal(w.asks.length, 1);
  assert.deepEqual(w.asks[0].ask, {
    travel: TRAVEL, request: req.id, scope: SCOPE, origin: ORIGIN, card: "visa-1", amount: "51.00", currency: "USD", description: PAY.description,
    order: { lines: ["Zoo entry – adult × 2: $48.00", "Service fee: $3.00"], total: "51.00", currency: "USD", delivery: { name: "Ann Example", email: "ann@example.com" } },
  });
  assert.ok(!JSON.stringify(w.asks[0].ask).includes("/checkout") && !JSON.stringify(w.asks[0].ask).includes("cart=1"), "no URL path or query");
  // The act: the prepared window, the approved order's hash, the card's copies, the unfiltered order's reads.
  assert.equal(w.acts.length, 1);
  assert.equal(w.acts[0].request, req);
  assert.match(w.acts[0].order, /^[0-9a-f]{64}$/);
  assert.equal(w.acts[0].unfilteredOrder, true, "the act's second read compares with the unfiltered order of pay_ask");
  assert.equal(w.copies.length, 1);
  assert.ok(zeros(w.cards[0]), "the card from the origin: zeros at the end");
  assert.ok(w.copies.every(zeros), "the act's copies: zeros");
  assert.deepEqual(w.windows.map((x) => x.ends), [1], "the act window's end, once");
  // C12's `pay` event: start and end; no pay_request or pay_result on the Mac (the origin sends them).
  assert.deepEqual(w.events, [{ t: "ev", ev: "pay", state: "start" }, { t: "ev", ev: "pay", state: "end" }]);
  // pay_done at the act's end: the code of C11's row, and the value that the row's text holds.
  assert.equal(w.dones.length, 1);
  assert.deepEqual({ ...w.dones[0], at: "-" }, { travel: TRAVEL, request: req.id, state: "paid", code: "paid", value: "SHOP-1001", at: "-", alert: false });
  assert.match(w.dones[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(!("text" in w.dones[0]), "no free text crosses the link");
  // The status of the scope: its travel's results that the Mac holds; another scope's are not its.
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [{ state: "paid", text: PAID, at: w.dones[0].at, origin: ORIGIN }] });
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE_2)), { results: [] });
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0], new RegExp(`^pay: request ${req.id}: user \\S+, scope box-a/s1, repo acme\\.web, card visa-1, origin https://shop\\.example\\.com, amount 51\\.00 USD, state paid, \\d+ ms, 0 blocked, 0 guarded$`));
  assert.equal(w.pay.waiting(), 0);
});

// ---------------------------------------------------------------- the 90 s of a travelled call

test("the bound of a travelled call: it counts from the call's arrival, not from the request's start; at the bound before the origin's {} the call gets the bound's tool error verbatim and nothing is paid", async () => {
  // A preparation that lasts past the bound: no pay_ask went, so no pay_done.
  {
    const w = rig({ callMs: 60 });
    w.page.gate = new Promise<void>(() => {});
    const r = await open(w);
    assert.deepEqual([r.state, r.text, r.answer, r.isError], ["stopped", PAY_TEXT.lateStart, "Not paid: The payment request did not start within 90 s. Nothing was paid.", true]);
    assert.equal(PAY_TEXT.lateStart, "The payment request did not start within 90 s. Nothing was paid.");
    assert.equal(w.asks.length + w.dones.length + w.acts.length, 0, "before pay_ask: no pay_ask, no pay_done, no act");
    assert.equal(w.prepared[0].signal.aborted, true, "the preparation ends at the bound");
    assert.equal(w.pay.waiting(), 0);
  }
  // The call's arrival: a call that reached the Mac earlier has less time.
  {
    const w = rig({ callMs: 400 });
    w.page.gate = new Promise<void>(() => {});
    const t = Date.now();
    const r = await open(w, PAY, SCOPE, undefined, Date.now() - 360);
    assert.equal(r.text, PAY_TEXT.lateStart);
    assert.ok(Date.now() - t < 300, `the bound counted from the arrival (${Date.now() - t} ms)`);
  }
  // pay_ask went and the origin does not answer by the bound: the call gets the bound's text, the Mac sends pay_done stopped.
  {
    const w = rig({ callMs: 60 });
    w.asked = () => new Promise(() => {});
    const r = await open(w);
    assert.deepEqual([r.state, r.text, r.isError], ["stopped", PAY_TEXT.lateStart, true]);
    assert.equal(w.asks[0].signal.aborted, true, "the wait for {} ends");
    assert.deepEqual(w.dones.map((d) => [d.state, d.code, d.value, d.alert]), [["stopped", "late_start", null, false]], "the origin's request ends: one pay_done with the bound's code");
    assert.equal(w.windows[0].ends, 1);
    assert.deepEqual(JSON.parse(w.pay.status(SCOPE)).results.map((x: any) => [x.state, x.text]), [["stopped", PAY_TEXT.lateStart]]);
  }
  // After the origin's {} the bound is over: a request that waits longer than the bound stays.
  {
    const w = rig({ callMs: 40 });
    const held = gate<TravelCard>();
    w.answer = () => held.promise;
    assert.equal((await open(w)).state, "waiting");
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(w.pay.waiting(), 1, "no bound after the answer");
    assert.equal(w.dones.length, 0);
    held.open({ card: card() });
    assert.equal((await ended(w)).state, "paid");
  }
});

test("each wait of a travelled call takes only the time that is left: check 8's wait is at most 15 s and at most the time left; the wait for pay_ask's answer is the shorter of 60 s and the time left (the origin's silence before the bound has its own text)", async () => {
  assert.equal(TRAVEL_PAY_LIMITS.callMs, 90_000);
  assert.equal(TRAVEL_PAY_LIMITS.checkMs, 15_000);
  assert.equal(TRAVEL_PAY_LIMITS.askMs, 60_000);
  {
    const w = rig();
    await open(w);
    await ended(w);
    const busy = w.prepared[0].busyMs;
    assert.ok(busy <= 15_000 && busy > 14_000, `check 8 at most 15 s (${busy})`);
  }
  {
    const w = rig({ callMs: 5_000 });
    await open(w, PAY, SCOPE, undefined, Date.now() - 2_000);
    await ended(w);
    const busy = w.prepared[0].busyMs;
    assert.ok(busy <= 3_000 && busy > 2_000, `check 8 no longer than the time left (${busy})`);
  }
  // The wait for the origin's answer: its own 60 s (here shorter) when it comes before the bound.
  {
    const w = rig({ callMs: 1_000, askMs: 50 });
    w.asked = () => new Promise(() => {});
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.originSilent]);
    assert.deepEqual(w.dones.map((d) => [d.state, d.code]), [["stopped", "no_answer"]]);
    assert.equal(w.asks[0].signal.aborted, true);
  }
  // The bound first: the wait is the time left.
  {
    const w = rig({ callMs: 60, askMs: 1_000 });
    w.asked = () => new Promise(() => {});
    assert.equal((await open(w)).text, PAY_TEXT.lateStart);
  }
});

// ---------------------------------------------------------------- pay_done: one for each end after pay_ask went

test("one pay_done for each end after pay_ask went, with the code of C11's row (state stopped for each end with no press), and never one before pay_ask went", async () => {
  type Case = [string, (w: Rig) => Promise<void>, string, string];
  const asking = (w: Rig) => { w.asked = () => new Promise(() => {}); };
  const waiting = (w: Rig) => { const g = gate<TravelCard>(); w.answer = () => g.promise; return g; };
  const cases: Case[] = [
    ["the agent's cancel before the origin's {}", async (w) => { asking(w); const ac = new AbortController(); const p = open(w, PAY, SCOPE, ac.signal); await until(() => w.asks.length === 1, "ask"); ac.abort(); await p; }, "cancelled", PAY_TEXT.cancelled],
    ["the travel's end while the call waits for {}", async (w) => { asking(w); const p = open(w); await until(() => w.asks.length === 1, "ask"); w.pay.travelEnded(TRAVEL); await p; }, "travel_ended", PAY_TEXT.travelLeft],
    ["the travel's end after {} and before pay_card", async (w) => { waiting(w); await open(w); w.pay.travelEnded(TRAVEL); }, "travel_ended", PAY_TEXT.travelLeft],
    ["the service's stop after {}", async (w) => { waiting(w); await open(w); w.pay.stop(); }, "window_lost", PAY_TEXT.lostBefore],
    ["the Mac's own wait for pay_card (11 minutes at most)", async (w) => { waiting(w); await open(w); }, "expired", PAY_TEXT.expired],
    ["the link or the origin gone while the card waits", async (w) => { w.answer = async () => ({ end: PAY_TEXT.originSilent }); await open(w); }, "no_answer", PAY_TEXT.originSilent],
    ["a card that comes when the travel's end is less than 10 minutes ahead (step 9)", async (w) => { w.answer = async () => { const c = card(); w.cards.push(c); w.facts.left = 10 * MIN - 1; return { card: c }; }; await open(w); }, "too_soon", PAY_TEXT.travelSoon],
    ["a card that comes when the protections do not hold (step 9)", async (w) => { w.answer = async () => { const c = card(); w.cards.push(c); w.facts.protects = false; return { card: c }; }; await open(w); }, "protections", PAY_TEXT.protections],
    ["an act that stops before the press", async (w) => { w.actDoes = async () => ({ state: "stopped", text: PAY_TEXT.orderChanged }); await open(w); }, "order_changed", PAY_TEXT.orderChanged],
    ["an act that is declined", async (w) => { w.actDoes = async (ctx) => { ctx.keepUnknown(); return { state: "declined", text: PAY_TEXT.declined }; }; await open(w); }, "declined", PAY_TEXT.declined],
  ];
  for (const [what, run, code, text] of cases) {
    const w = rig(what.includes("11 minutes") ? { waitMs: 30 } : {});
    await run(w);
    const end = await ended(w);
    if (end !== undefined) assert.equal(end.text, text, `${what}: the result`);
    assert.equal(w.dones.length, 1, `${what}: exactly one pay_done`);
    assert.deepEqual([w.dones[0].code, w.dones[0].request], [code, w.prepared[0].req.id], what);
    if (end !== undefined) assert.equal(w.dones[0].state, end.state, `${what}: the state`);
    assert.ok(!("text" in w.dones[0]) && w.dones[0].value === null, `${what}: no free text`);
    for (const c of w.cards) assert.ok(zeros(c), `${what}: the card is zeros`);
  }
  // An end before pay_ask went: no pay_done (the origin holds no request).
  for (const how of ["stop", "travelEnded", "cancel", "late"] as const) {
    const w = rig(how === "late" ? { callMs: 40 } : {});
    w.page.gate = how === "late" ? new Promise<void>(() => {}) : gate<void>().promise;
    const ac = new AbortController();
    const p = open(w, PAY, SCOPE, ac.signal);
    await until(() => w.prepared.length === 1, `${how}: the preparation`);
    if (how === "stop") w.pay.stop();
    if (how === "travelEnded") w.pay.travelEnded(TRAVEL);
    if (how === "cancel") ac.abort();
    const r = await p;
    assert.equal(r.state, "stopped", how);
    assert.equal(w.dones.length + w.asks.length, 0, `${how}: no pay_ask and no pay_done`);
  }
  // The origin's refusal of pay_ask: the origin holds no request, so no pay_done; the text is the source's.
  {
    const w = rig();
    w.asked = async () => ({ end: PAY_TEXT.sessionGone });
    const r = await open(w);
    assert.deepEqual([r.state, r.text, r.answer, r.isError], ["stopped", PAY_TEXT.sessionGone, `Not paid: ${PAY_TEXT.sessionGone}\n${BLOCK}`, true]);
    assert.equal(w.dones.length, 0);
    assert.equal(w.windows[0].ends, 1);
    assert.deepEqual(JSON.parse(w.pay.status(SCOPE)).results.map((x: any) => x.text), [PAY_TEXT.sessionGone]);
  }
  // A source that fails: the text of an origin that does not answer, and a pay_done.
  {
    const w = rig();
    w.asked = async () => { throw new Error("the carrier is down"); };
    const r = await open(w);
    assert.equal(r.text, PAY_TEXT.originSilent);
    assert.deepEqual(w.dones.map((d) => d.code), ["no_answer"]);
  }
  // The origin's own end after {} (its pay_done: the operator's refusal, the expiry): the Mac ends without a second pay_done.
  for (const [code, text] of [["refused", PAY_TEXT.refused], ["expired", PAY_TEXT.expired], ["mismatch", PAY_TEXT.mismatch], ["locked", PAY_TEXT.lockedBefore]] as const) {
    const w = rig();
    w.answer = async () => ({ end: text, byOrigin: true });
    assert.equal((await open(w)).state, "waiting");
    const end = await ended(w);
    assert.deepEqual([end.state, end.text], ["stopped", text], code);
    assert.equal(w.dones.length, 0, `${code}: the origin sent its own pay_done`);
    assert.equal(payDoneOf("stopped", text).code, code);
    assert.equal(w.acts.length, 0);
  }
});

test("the ends before the card: the travel's end during the wait, the Mac's own wait of 11 minutes, the service's stop; each ends the source's wait (its signal), ends the act window once, runs no act, and a card that comes after the end goes to zeros at once", async () => {
  for (const how of ["travelEnded", "stop", "wait"] as const) {
    const w = rig(how === "wait" ? { waitMs: 30 } : {});
    const held = gate<TravelCard>();
    w.answer = () => held.promise;
    assert.equal((await open(w)).state, "waiting");
    if (how === "travelEnded") w.pay.travelEnded(TRAVEL);
    if (how === "stop") w.pay.stop();
    await until(() => w.pay.waiting() === 0, how);
    await settle();
    const text = { travelEnded: PAY_TEXT.travelLeft, stop: PAY_TEXT.lostBefore, wait: PAY_TEXT.expired }[how];
    if (how !== "travelEnded") assert.deepEqual(JSON.parse(w.pay.status(SCOPE)).results.map((x: any) => [x.state, x.text]), [["stopped", text]], how);
    assert.equal(w.asks[0].signal.aborted, true, `${how}: the source's wait ends`);
    assert.deepEqual([w.acts.length, w.dones.length, w.windows[0].ends], [0, 1, 1], how);
    const late = card();
    held.open({ card: late });
    await settle(); await settle();
    assert.ok(zeros(late), `${how}: a card after the end goes to zeros`);
    assert.equal(w.acts.length, 0, `${how}: no act`);
  }
  assert.equal(TRAVEL_PAY_LIMITS.cardWaitMs, 11 * MIN, "the Mac's own wait: the approval's 10 minutes and one more");
});

test("the travel's end during the preparation, or a travel that went back by then: the request ends with the text of a travel that left, before pay_ask", async () => {
  for (const how of ["travelEnded", "notLive", "soon"] as const) {
    const w = rig();
    const g = gate<void>();
    w.page.gate = g.promise;
    const p = open(w);
    await until(() => w.prepared.length === 1, "the preparation");
    if (how === "travelEnded") w.pay.travelEnded(TRAVEL);
    if (how === "notLive") w.facts.left = null;
    if (how === "soon") w.facts.left = 10 * MIN - 1;
    g.open();
    const r = await p;
    assert.deepEqual([r.state, r.text], ["stopped", how === "soon" ? PAY_TEXT.travelSoon : PAY_TEXT.travelLeft], how);
    assert.equal(w.asks.length + w.dones.length, 0, `${how}: no pay_ask and no pay_done`);
    await until(() => w.windows.length === 1 && w.windows[0].ends === 1, `${how}: the window ends once`);
  }
});

test("step 9: a card opens only for a request that waits, while the travel is live, its end at least 10 minutes ahead and the protections hold; else the card goes to zeros at once, no act runs, and pay_done tells the origin", async () => {
  const cases: [string, (w: Rig) => void, string][] = [
    ["the travel's end less than 10 minutes ahead", (w) => { w.facts.left = 10 * MIN - 1; }, PAY_TEXT.travelSoon],
    ["the travel is not live", (w) => { w.facts.left = null; }, PAY_TEXT.travelLeft],
    ["the scope left the travel", (w) => { w.facts.travels.delete(SCOPE); }, PAY_TEXT.travelLeft],
    ["the protections do not hold", (w) => { w.facts.protects = false; }, PAY_TEXT.protections],
  ];
  for (const [what, set, text] of cases) {
    const w = rig();
    const c = card();
    w.answer = async () => { set(w); return { card: c }; };
    await open(w);
    await ended(w);
    assert.ok(zeros(c), `${what}: the card is zeros`);
    assert.equal(w.acts.length, 0, what);
    assert.deepEqual(w.dones.map((d) => [d.state, d.code, d.alert]), [["stopped", payDoneOf("stopped", text).code, false]], `${what}: pay_done`);
    assert.equal(w.windows[0].ends, 1);
    assert.deepEqual(w.events, [], `${what}: no pay event`);
  }
});

test("the act's ends: the travel's end during the act before the press stops it (the travel's text), after the press the act ends by its own rules; a lock of the protections before the press; an act that throws; a stop after the press is unknown; the service's stop; each with the card at zeros and pay_done", async () => {
  // The travel ends during the act, before the press: the act's signal aborts it, and its stop gets the travel's text.
  {
    const w = rig();
    const inAct = gate<void>();
    const go = gate<void>();
    w.actDoes = async (ctx) => {
      const o = ctx.openCard();
      if ("stop" in o) return { state: "stopped", text: o.stop };
      w.copies.push(o.values);
      inAct.open();
      await go.promise;
      try {
        const again = ctx.openCard();
        if ("stop" in again) return { state: "stopped", text: again.stop };
        zeroCard(again.values);
        return ctx.signal.aborted ? { state: "stopped", text: PAY_TEXT.lostBefore } : { state: "paid", text: PAID };
      } finally { zeroCard(o.values); }
    };
    await open(w);
    await inAct.promise;
    w.pay.travelEnded(TRAVEL);
    assert.equal(w.acts[0].signal.aborted, true, "the act's signal aborts");
    w.facts.left = null;
    go.open();
    await until(() => w.pay.waiting() === 0, "the request ends");
    await settle();
    assert.deepEqual(w.dones.map((d) => [d.state, d.code]), [["stopped", "travel_ended"]]);
    assert.equal(payDoneOf("stopped", PAY_TEXT.travelLeft).code, "travel_ended");
    assert.ok(zeros(w.cards[0]) && w.copies.every(zeros));
    assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] }, "the gone travel keeps no result of it");
  }
  // After the press: the travel's end does not stop the act; it ends by its own rules.
  {
    const w = rig();
    const pressed = gate<void>();
    const go = gate<void>();
    w.actDoes = async (ctx) => {
      const o = ctx.openCard();
      if ("stop" in o) return { state: "stopped", text: o.stop };
      try {
        assert.equal(ctx.keepUnknown(), true);
        pressed.open();
        await go.promise;
        return { state: "paid", text: PAID };
      } finally { zeroCard(o.values); }
    };
    await open(w);
    await pressed.promise;
    w.pay.travelEnded(TRAVEL);
    assert.equal(w.acts[0].signal.aborted, false, "no abort after the press");
    assert.equal(w.pay.running(TRAVEL), true, "the request still runs");
    go.open();
    await until(() => w.pay.waiting() === 0, "the request ends");
    await settle();
    assert.deepEqual(w.dones.map((d) => [d.state, d.code]), [["paid", "paid"]], "the origin gets the result");
    assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] }, "the gone travel keeps nothing of it");
    assert.ok(zeros(w.cards[0]));
  }
  // A stop of the act after the press is unknown (C11: every end after the press that is not Paid or Declined).
  {
    const w = rig();
    w.actDoes = async (ctx) => { ctx.keepUnknown(); return { state: "stopped", text: PAY_TEXT.lostBefore }; };
    await open(w);
    const end = await ended(w);
    assert.deepEqual([end.state, end.text], ["unknown", PAY_TEXT.unknown]);
    assert.deepEqual(w.dones.map((d) => [d.state, d.code, d.alert]), [["unknown", "unknown", true]]);
    assert.ok(zeros(w.cards[0]));
  }
  // The protections stop holding before the press: the act's second open of the card stops it.
  {
    const w = rig();
    w.actDoes = async (ctx) => {
      const o = ctx.openCard();
      if ("stop" in o) return { state: "stopped", text: o.stop };
      w.copies.push(o.values);
      try {
        w.facts.protects = false;
        const again = ctx.openCard();
        return "stop" in again ? { state: "stopped", text: again.stop } : { state: "paid", text: PAID };
      } finally { zeroCard(o.values); }
    };
    await open(w);
    const end = await ended(w);
    assert.deepEqual([end.state, end.text], ["stopped", PAY_TEXT.protections]);
    assert.ok(zeros(w.cards[0]) && w.copies.every(zeros));
  }
  // An act that throws: the lost window's text.
  {
    const w = rig();
    w.actDoes = async () => { throw new Error("a test's failure"); };
    await open(w);
    const end = await ended(w);
    assert.deepEqual([end.state, end.text], ["stopped", PAY_TEXT.lostBefore]);
    assert.ok(zeros(w.cards[0]));
    assert.equal(w.dones.length, 1);
  }
  // The service's stop during the act: before the press the lost window's text, after it unknown; the card at zeros at once.
  for (const after of [false, true]) {
    const w = rig();
    const inAct = gate<void>();
    const go = gate<void>();
    w.actDoes = async (ctx) => {
      if (after) ctx.keepUnknown();
      inAct.open();
      await go.promise;
      return { state: "stopped", text: PAY_TEXT.lostBefore };
    };
    await open(w);
    await inAct.promise;
    w.pay.stop();
    assert.ok(zeros(w.cards[0]), "the stop zeroes the card at once");
    assert.equal(w.acts[0].signal.aborted, true);
    const end = await ended(w);
    assert.deepEqual([end.state, end.text], after ? ["unknown", PAY_TEXT.unknown] : ["stopped", PAY_TEXT.lostBefore]);
    go.open();
    await settle();
    assert.equal(w.dones.length, 1, "one pay_done");
  }
});

test("status and the travel's end: the scope's requests of its travel, newest first, with C11's fields only (a request that waits is listed as `waiting`); the travel's end drops its results; a scope with no travel has none", async () => {
  const w = rig();
  w.answer = async () => ({ end: PAY_TEXT.refused, byOrigin: true });
  await open(w);
  await ended(w);
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
  await open(w);
  await ended(w);
  const held = gate<TravelCard>();
  w.answer = () => held.promise;
  await open(w);
  const st = JSON.parse(w.pay.status(SCOPE));
  assert.deepEqual(st.results.map((x: any) => x.state), ["waiting", "paid", "stopped"], "newest first; the waiting request is listed");
  assert.deepEqual(st.results.map((x: any) => x.text), [PAY_TEXT.waitingStatus, PAID, PAY_TEXT.refused]);
  for (const x of st.results) assert.deepEqual(Object.keys(x).sort(), ["at", "origin", "state", "text"]);
  w.pay.travelEnded(TRAVEL);
  await until(() => w.pay.waiting() === 0, "the travel's end");
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] }, "the travel's end drops its results");
  w.facts.travels.delete(SCOPE);
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] });
  // Another travel's end changes nothing of this one.
  w.facts.travels.set(SCOPE, TRAVEL);
  w.answer = async () => ({ end: PAY_TEXT.refused, byOrigin: true });
  await open(w);
  await ended(w);
  w.pay.travelEnded(OTHER_TRAVEL);
  assert.equal(JSON.parse(w.pay.status(SCOPE)).results.length, 1);
});

test("the way back during a request (C12): a request counts as a use of its travel until its end, its act window's end included; `idle` settles after it, so the serving side stops the travel's Chrome only then", async () => {
  const w = rig();
  assert.equal(w.pay.running(TRAVEL), false);
  await w.pay.idle(TRAVEL);
  const held = gate<TravelCard>();
  w.answer = () => held.promise;
  await open(w);
  assert.equal(w.pay.running(TRAVEL), true, "a request that waits");
  assert.equal(w.pay.running(OTHER_TRAVEL), false);
  let settled = false;
  void w.pay.idle(TRAVEL).then(() => { settled = true; });
  await settle();
  assert.equal(settled, false, "no idle while a request runs");
  // The window's end is part of the request: the idle comes after it.
  w.page.gate = null;
  held.open({ card: card() });
  await until(() => w.windows.length === 1 && w.windows[0].ends === 1, "the window's end");
  await until(() => settled, "the idle");
  assert.equal(w.pay.running(TRAVEL), false);
  // A request of another scope of the travel keeps it busy as well.
  const w2 = rig();
  const h2 = gate<TravelCard>();
  w2.answer = () => h2.promise;
  await open(w2, PAY, SCOPE_2);
  assert.equal(w2.pay.running(TRAVEL), true);
  w2.pay.travelEnded(TRAVEL);
  await w2.pay.idle(TRAVEL);
  assert.equal(w2.pay.running(TRAVEL), false);
});

test("R1 on the serving Mac: no log line, event, answer, status, pay_ask or pay_done holds a value of the card or its last four digits; the card's name is only in the log line and pay_ask (C11, C12)", async () => {
  const w = rig();
  // A paid act, a refusal by the origin, a stop after the card, an unknown.
  await open(w); await ended(w);
  w.answer = async () => ({ end: PAY_TEXT.cardCannotOpen, byOrigin: true });
  await open(w); await ended(w);
  w.answer = async () => { const c = card(); w.cards.push(c); w.facts.left = 5 * MIN; return { card: c }; };
  await open(w); await ended(w);
  w.facts.left = 25 * MIN;
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
  w.actDoes = async (ctx) => { const o = ctx.openCard(); if (!("stop" in o)) zeroCard(o.values); ctx.keepUnknown(); return { state: "unknown", text: PAY_TEXT.unknown }; };
  const answers = [JSON.stringify(await open(w))];
  await ended(w);
  answers.push(w.pay.status(SCOPE));
  const all = { logs: w.logs.join("\n"), events: JSON.stringify(w.events), answers: answers.join("\n"), asks: JSON.stringify(w.asks.map((a) => a.ask)), dones: JSON.stringify(w.dones) };
  for (const [where, text] of Object.entries(all)) for (const v of CARD_TEXTS) assert.ok(!text.includes(v), `${where} holds no ${v}`);
  assert.ok(w.cards.every(zeros), "each card from the origin is zeros");
  for (const where of ["events", "answers", "dones"] as const) assert.ok(!all[where].includes("visa-1"), `${where} holds no card's name`);
  assert.ok(all.logs.includes("card visa-1") && all.asks.includes('"card":"visa-1"'), "the log line and pay_ask name the card");
  assert.ok(!all.logs.includes("Zoo entry") && !all.logs.includes(PAY.description), "no log line holds the order or the description");
});

test("the real preparation on the Mac's screen and the real act (fakes of Chrome and the receiver): the origin's card goes into the provider frame only, the act presses and reads Paid; then the provider's fields are empty, the card's buffers zeros, the act window ended once, rule 90 and the lock gone; no move and no title marker on the Mac", async () => {
  const CHECKOUT_URL = `${ORIGIN}/checkout?cart=1`;
  const b = new FillBrowser();
  b.pages.set(CHECKOUT_URL, fillCheckout());
  b.onPress = (x) => x.goTo(CONFIRMATION, confirmation());
  const prep = b.prepare({ screen: b.macScreen });
  const actor = b.payAct();
  const cards: CardBuffers[] = [], dones: TravelPayDone[] = [], events: any[] = [], logs: string[] = [];
  const pay = new TravelPay({
    facts: { travelOf: (scope) => (scope === SCOPE ? TRAVEL : null), leftMs: () => 25 * MIN, payKey: () => true, protects: () => true },
    world: { notReady: () => null, covers: () => true, tabs: () => [{ id: AGENT_TAB, url: CHECKOUT_URL }] },
    prepare: (req, view, signal) => prep.prepare(req, view, signal, () => true),
    act: (ctx) => actor.act(ctx),
    cards: { ask: async () => ({ accepted: true, card: Promise.resolve((() => { const c = card(); cards.push(c); return { card: c }; })()) }), done: (d) => { dones.push(d); } },
    emit: (ev) => events.push(ev), log: (l) => logs.push(l),
  });
  const r = await pay.open(PAY, { scope: SCOPE, admission: "remote" });
  assert.equal(r.state, "waiting", logs.join("\n"));
  await until(() => pay.waiting() === 0, "the request's end");
  assert.deepEqual(JSON.parse(pay.status(SCOPE)).results.map((x: any) => [x.state, x.text]), [["paid", PAID]], logs.join("\n"));
  assert.equal(b.typedInto("PF1", 0), TEST_CARDS.visa, "the number into the provider frame's cc-number");
  assert.equal(b.typedInto("PF1", 1), TEST_CARD_VALUES.expiry);
  assert.ok(b.typed.every((t) => t.frame === "PF1"), "no key outside the provider frame");
  assert.deepEqual(b.presses, ["pay $51.00"]);
  assert.ok(b.cleared.includes("PF1"), "the provider frame's fields are empty");
  assert.equal(b.count("moveOff") + b.count("mark") + b.count("size"), 0, "the Mac's window: no move, no title marker");
  await until(() => b.actEnds === 1, "the act window's end");
  assert.equal(b.rule90, null);
  assert.equal(b.lock.held(), null);
  assert.ok(cards.length === 1 && zeros(cards[0]), "the origin's card: zeros");
  assert.deepEqual(events.map((e) => e.state), ["start", "end"]);
  assert.deepEqual(dones.map((d) => [d.state, d.code, d.value]), [["paid", "paid", "SHOP-1001"]]);
  for (const v of CARD_TEXTS) assert.ok(!logs.join("\n").includes(v), `no log line holds ${v}`);
});

test("the order and the digit filter (C11): the order that pay_ask carries is the order as the Mac read it, with no filter; the real act's second read compares with that unfiltered order, so a checkout line that holds the card's last four digits does not stop the act as `another order`", async () => {
  const CHECKOUT_URL = `${ORIGIN}/checkout?cart=1`;
  const LINES = [...CHECKOUT.slice(0, 2), "Parking pass ref 4242: $0.00", ...CHECKOUT.slice(2)];
  const b = new FillBrowser();
  b.pages.set(CHECKOUT_URL, fillCheckout({ lines: LINES }));
  b.onPress = (x) => x.goTo(CONFIRMATION, confirmation());
  const prep = b.prepare({ screen: b.macScreen });
  const actor = b.payAct();
  const asks: TravelPayAsk[] = [];
  const pay = new TravelPay({
    facts: { travelOf: (scope) => (scope === SCOPE ? TRAVEL : null), leftMs: () => 25 * MIN, payKey: () => true, protects: () => true },
    world: { notReady: () => null, covers: () => true, tabs: () => [{ id: AGENT_TAB, url: CHECKOUT_URL }] },
    prepare: (req, view, signal) => prep.prepare(req, view, signal, () => true),
    act: (ctx) => actor.act(ctx),
    cards: { ask: async (a) => { asks.push(a); return { accepted: true, card: Promise.resolve({ card: card() }) }; }, done: () => {} },
    emit: () => {}, log: () => {},
  });
  assert.equal((await pay.open(PAY, { scope: SCOPE, admission: "remote" })).state, "waiting");
  await until(() => pay.waiting() === 0, "the request's end");
  assert.ok(asks[0].order.lines.includes("Parking pass ref 4242: $0.00"), "pay_ask carries the unfiltered order");
  assert.deepEqual(JSON.parse(pay.status(SCOPE)).results.map((x: any) => [x.state, x.text]), [["paid", PAID]]);
});

// ---------------------------------------------------------------- the fix round after the review

const rejections: unknown[] = [];
process.on("unhandledRejection", (e) => { rejections.push(e); });

test("the end's side effects are each guarded: a done, an emit or a log that throws still answers the call, releases the travel (idle settles), and leaves no unhandled rejection or uncaught throw", async () => {
  for (const how of ["done", "log", "both"] as const) {
    // The origin's answer comes and then the card: the end runs in the act's continuation.
    const w = rig();
    w.fail.done = how !== "log";
    w.fail.log = how !== "done";
    assert.equal((await open(w)).state, "waiting", how);
    await until(() => w.pay.waiting() === 0, `${how}: the request ends`);
    await Promise.race([w.pay.idle(TRAVEL), new Promise((_, no) => setTimeout(() => no(new Error(`${how}: idle never settled`)), 1000))]);
    assert.equal(w.pay.running(TRAVEL), false, how);
    assert.equal(w.windows[0].ends, 1, how);
    // The bound's timer: its end throws in a timer callback.
    const b = rig({ callMs: 40 });
    b.asked = () => new Promise(() => {});
    b.fail.done = how !== "log";
    b.fail.log = how !== "done";
    const r = await open(b);
    assert.equal(r.text, PAY_TEXT.lateStart, `${how}: the bound's answer`);
    await Promise.race([b.pay.idle(TRAVEL), new Promise((_, no) => setTimeout(() => no(new Error(`${how}: idle never settled at the bound`)), 1000))]);
  }
  // An emit that throws at the end of an open pay.
  const e = rig();
  e.actDoes = async (ctx) => { ctx.pay("start"); ctx.keepUnknown(); return { state: "paid", text: PAID }; };
  e.fail.emit = false;
  const origEmit = e.events.push.bind(e.events);
  e.events.push = (...a: any[]) => { if (a[0]?.state === "end") throw new Error("emit"); return origEmit(...a); };
  assert.equal((await open(e)).state, "waiting");
  await until(() => e.pay.waiting() === 0, "the request ends");
  await Promise.race([e.pay.idle(TRAVEL), new Promise((_, no) => setTimeout(() => no(new Error("idle never settled after a throwing emit")), 1000))]);
  await settle();
  assert.deepEqual(rejections, [], "no unhandled rejection");
});

test("a tab read that never answers: the call gets the bound's text at the bound, and a cancel during the read reaches it", async () => {
  const w = rig({ callMs: 60 });
  w.tabsGate = new Promise<void>(() => {});
  const t = Date.now();
  const r = await open(w);
  assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.lateStart]);
  assert.ok(Date.now() - t < 500, `answered at the bound (${Date.now() - t} ms)`);
  assert.equal(w.pay.waiting(), 0);
  assert.equal(w.pay.running(TRAVEL), false);
  const c = rig();
  c.tabsGate = new Promise<void>(() => {});
  const ac = new AbortController();
  const p = open(c, PAY, SCOPE, ac.signal);
  await settle();
  ac.abort();
  const cancelled = await Promise.race([p, new Promise<"hung">((r2) => setTimeout(() => r2("hung"), 500))]);
  assert.notEqual(cancelled, "hung", "a cancel reaches the call during the tab read");
  assert.equal((cancelled as any).text, PAY_TEXT.cancelled);
  assert.equal(c.pay.running(TRAVEL), false);
});

test("an act window whose end never settles: the end waits at most the limit, logs a line with no value, and releases the travel", async () => {
  const w = rig({ actEndMs: 60 });
  w.windowGate = new Promise<void>(() => {});
  assert.equal((await open(w)).state, "waiting");
  await until(() => w.pay.waiting() === 0, "the request ends");
  assert.equal(w.pay.running(TRAVEL), true, "held while the window has time");
  const t = Date.now();
  await Promise.race([w.pay.idle(TRAVEL), new Promise((_, no) => setTimeout(() => no(new Error("idle never settled")), 1500))]);
  assert.ok(Date.now() - t < 1000);
  assert.ok(w.logs.some((l) => l.startsWith("pay: ") && l.includes("window") && !l.includes(ORIGIN)), w.logs.join("\n"));
  assert.equal(TRAVEL_PAY_LIMITS.actEndMs, 30_000);
});

test("an end during the preparation holds the release until the preparation's window ends: the call and the idle wait for it", async () => {
  const w = rig({ callMs: 40 });
  w.page.gate = new Promise<void>(() => {});
  w.windowGate = new Promise<void>((r) => { (w as any).openWindow = r; });
  let answered = false;
  const p = open(w).then((r) => { answered = true; return r; });
  await until(() => w.prepared.length === 1, "the preparation");
  let idle = false;
  void w.pay.idle(TRAVEL).then(() => { idle = true; });
  await until(() => w.windows.length === 1, "the preparation returns its window after the abort");
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(w.windows[0].ends, 0);
  assert.deepEqual([answered, idle, w.pay.running(TRAVEL)], [false, false, true], "held until the window ends");
  (w as any).openWindow();
  const r = await p;
  assert.equal(r.text, PAY_TEXT.lateStart);
  await until(() => idle, "the idle");
  assert.equal(w.windows[0].ends, 1);
});

test("a request that ends after the travel's end leaves no result behind: its entry is not kept for a travel that is gone", async () => {
  const w = rig();
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  w.actDoes = async (ctx) => { ctx.keepUnknown(); await hold; return { state: "unknown", text: PAY_TEXT.unknown }; };
  assert.equal((await open(w)).state, "waiting");
  await until(() => w.acts.length === 1, "the act");
  w.pay.travelEnded(TRAVEL);
  assert.equal(w.pay.waiting(), 1, "a request after its press goes on");
  release();
  await until(() => w.pay.waiting() === 0, "the request ends");
  await settle();
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] }, "no entry left for the gone travel");
  assert.deepEqual(w.dones.map((d) => d.code), ["unknown"], "its pay_done still goes");
  // A travel that ended with no running request leaves nothing either, and a later travel's results stay.
  w.pay.travelEnded(OTHER_TRAVEL);
  const w2 = rig();
  assert.equal((await open(w2)).state, "waiting");
  await ended(w2);
  assert.equal(JSON.parse(w2.pay.status(SCOPE)).results.length, 1);
});
