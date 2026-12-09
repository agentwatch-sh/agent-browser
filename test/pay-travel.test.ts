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
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { TRAVEL_PAY_LIMITS, TravelPay, type TravelCard, type TravelPayAsk, type TravelPayDone } from "../src/service/pay/travel.ts";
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

function rig(o: { waitMs?: number } = {}) {
  const w = {
    facts: { travels: new Map([[SCOPE, TRAVEL], [SCOPE_2, TRAVEL]]), left: 25 * MIN as number | null, payKey: true, protects: true },
    world: { notReady: null as string | null, covers: true, tabs: { [SCOPE]: [{ id: 7, url: `${ORIGIN}/checkout?cart=1` }], [SCOPE_2]: [{ id: 8, url: `${ORIGIN}/checkout?cart=2` }] } as Record<string, { id: number; url: string }[] | null> },
    logs: [] as string[], events: [] as any[],
    prepared: [] as { req: PayRequestView; card: CardView; signal: AbortSignal }[],
    page: { lines: CHECKOUT, stop: null as Prepared | null, gate: null as Promise<void> | null },
    windows: [] as { ends: number }[],
    acts: [] as PayActContext[],
    actDoes: null as unknown as (ctx: PayActContext) => Promise<PayActEnd>,
    /** The act's copies of the card (from ctx.openCard), each zeroed by the act. */
    copies: [] as CardBuffers[],
    asks: [] as { ask: TravelPayAsk; signal: AbortSignal }[],
    cards: [] as CardBuffers[],
    answer: null as unknown as (a: TravelPayAsk, signal: AbortSignal) => Promise<TravelCard>,
    dones: [] as TravelPayDone[],
    pay: null as unknown as TravelPay,
  };
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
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
    world: { notReady: () => w.world.notReady, covers: () => w.world.covers, tabs: (scope) => w.world.tabs[scope] === undefined ? [] : w.world.tabs[scope] },
    prepare: async (req, view, signal) => {
      w.prepared.push({ req, card: view, signal });
      if (w.page.gate) await w.page.gate;
      if (w.page.stop) return w.page.stop;
      const order = parseOrder({ lines: w.page.lines, inputs: [] }, view);
      if ("stop" in order) return order;
      const win = { ends: 0 };
      w.windows.push(win);
      const act: PreparedAct = { end: async () => { win.ends++; } };
      return { order: order as PageOrder, domain: "example.com", act };
    },
    act: async (ctx) => { w.acts.push(ctx); return w.actDoes(ctx); },
    cards: { ask: (a, signal) => { w.asks.push({ ask: a, signal }); return w.answer(a, signal); }, done: (d) => { w.dones.push(d); } },
    emit: (ev) => w.events.push(ev), log: (l) => w.logs.push(l),
    repoOf: (scope) => (w.facts.travels.has(scope) ? "acme.web" : null),
    newId: () => `abcdef00000000${String(++n).padStart(2, "0")}`,
    ...(o.waitMs !== undefined ? { limits: { cardWaitMs: o.waitMs } } : {}),
  });
  return w;
}
type Rig = ReturnType<typeof rig>;
const open = (w: Rig, input: Record<string, unknown> = PAY, scope = SCOPE, signal?: AbortSignal) => w.pay.open(input, { scope, admission: "remote", ...(signal ? { signal } : {}) });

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
  assert.equal((await open(w)).state, "paid");
});

test("check 7: while a request of the scope waits, a second one of that scope gets C11's text at once; another scope of the same travel asks on its own", async () => {
  const w = rig();
  const held = gate<TravelCard>();
  const later = w.answer;
  w.answer = () => { w.answer = later; return held.promise; };
  const first = open(w);
  await until(() => w.asks.length === 1, "the first ask");
  const second = await open(w);
  assert.deepEqual([second.state, second.text], ["stopped", PAY_TEXT.scopeWaits]);
  assert.equal(w.prepared.length, 1, "the second one prepared nothing");
  const other = await open(w, PAY, SCOPE_2);
  assert.equal(w.asks[1].ask.scope, SCOPE_2);
  assert.equal(other.state, "paid", "another scope of the travel pays while the first one waits");
  const c1 = card();
  held.open({ card: c1 });
  assert.equal((await first).state, "paid");
  assert.ok(zeros(c1) && w.cards.every(zeros), "the card's buffers are zeros at the end");
});

// ---------------------------------------------------------------- the request, the origin's card, the act

test("a request: its id (16 hex digits), the preparation with no card on the Mac, pay_ask's fields only (no card value, no URL path or query), the card from the source, the act in the prepared window, then the card's buffers at zeros, the window's end, pay_done, the agent's text and the status", async () => {
  const w = rig();
  const r = await open(w);
  assert.deepEqual([r.state, r.text, r.isError], ["paid", PAID, false]);
  assert.equal(r.answer, `${PAID}\n${BLOCK}`, "the block's line after the text");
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
  // The act: the prepared window, the approved order's hash, the card's copies.
  assert.equal(w.acts.length, 1);
  assert.equal(w.acts[0].request, req);
  assert.match(w.acts[0].order, /^[0-9a-f]{64}$/);
  assert.equal(w.copies.length, 1);
  assert.ok(zeros(w.cards[0]), "the card from the origin: zeros at the end");
  assert.ok(w.copies.every(zeros), "the act's copies: zeros");
  assert.deepEqual(w.windows.map((x) => x.ends), [1], "the act window's end, once");
  // C12's `pay` event: start and end; no pay_request or pay_result on the Mac (the origin sends them).
  assert.deepEqual(w.events, [{ t: "ev", ev: "pay", state: "start" }, { t: "ev", ev: "pay", state: "end" }]);
  // pay_done at the act's end.
  assert.equal(w.dones.length, 1);
  assert.deepEqual({ ...w.dones[0], at: "-" }, { travel: TRAVEL, request: req.id, state: "paid", text: PAID, at: "-", alert: false });
  assert.match(w.dones[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  // The status of the scope: its travel's results that the Mac holds, newest first; another scope's are not its.
  const st = JSON.parse(w.pay.status(SCOPE));
  assert.deepEqual(st, { results: [{ state: "paid", text: PAID, at: w.dones[0].at, origin: ORIGIN }] });
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE_2)), { results: [] });
  assert.equal(w.logs.length, 1);
  assert.match(w.logs[0], new RegExp(`^pay: request ${req.id}: user \\S+, scope box-a/s1, repo acme\\.web, card visa-1, origin https://shop\\.example\\.com, amount 51\\.00 USD, state paid, \\d+ ms, 0 blocked, 0 guarded$`));
  assert.equal(w.pay.waiting(), 0);
});

test("the ends before the card: the origin's end (its text, no pay_done), the travel's end during the wait, the agent's cancel, the Mac's own wait of 11 minutes, the service's stop; each ends the source's wait (its signal), ends the act window once, runs no act, and a card that comes after the end goes to zeros at once", async () => {
  // The origin's end: its text; the request never reached the act, so the Mac sends no pay_done.
  {
    const w = rig();
    w.answer = async () => ({ end: PAY_TEXT.refused });
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.refused]);
    assert.equal(r.answer, `Not paid: ${PAY_TEXT.refused}\n${BLOCK}`);
    assert.deepEqual([w.acts.length, w.dones.length, w.windows[0].ends], [0, 0, 1]);
    assert.equal(w.asks[0].signal.aborted, true);
    assert.deepEqual(JSON.parse(w.pay.status(SCOPE)).results.map((x: any) => x.text), [PAY_TEXT.refused]);
  }
  // A source that fails: the text of an origin that does not answer.
  {
    const w = rig();
    w.answer = async () => { throw new Error("the carrier is down"); };
    assert.equal((await open(w)).text, PAY_TEXT.originSilent);
  }
  // The travel ends while the request waits for the card; a card that comes later goes to zeros at once.
  for (const how of ["travelEnded", "cancel", "stop", "wait"] as const) {
    const w = rig(how === "wait" ? { waitMs: 30 } : {});
    const held = gate<TravelCard>();
    w.answer = () => held.promise;
    const ac = new AbortController();
    const p = open(w, PAY, SCOPE, ac.signal);
    await until(() => w.asks.length === 1, `${how}: the ask`);
    if (how === "travelEnded") w.pay.travelEnded(TRAVEL);
    if (how === "cancel") ac.abort();
    if (how === "stop") w.pay.stop();
    const r = await p;
    const text = { travelEnded: PAY_TEXT.travelLeft, cancel: PAY_TEXT.cancelled, stop: PAY_TEXT.lostBefore, wait: PAY_TEXT.expired }[how];
    assert.deepEqual([r.state, r.text], ["stopped", text], how);
    assert.equal(w.asks[0].signal.aborted, true, `${how}: the source's wait ends`);
    assert.deepEqual([w.acts.length, w.dones.length, w.windows[0].ends], [0, 0, 1], how);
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
    assert.equal(w.asks.length, 0, `${how}: no pay_ask`);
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
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["stopped", text], what);
    assert.ok(zeros(c), `${what}: the card is zeros`);
    assert.equal(w.acts.length, 0, what);
    assert.deepEqual(w.dones.map((d) => [d.state, d.text, d.alert]), [["stopped", text, false]], `${what}: pay_done`);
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
    const p = open(w);
    await inAct.promise;
    w.pay.travelEnded(TRAVEL);
    assert.equal(w.acts[0].signal.aborted, true, "the act's signal aborts");
    w.facts.left = null;
    go.open();
    const r = await p;
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.travelLeft]);
    assert.ok(zeros(w.cards[0]) && w.copies.every(zeros));
    assert.deepEqual(w.dones.map((d) => d.text), [PAY_TEXT.travelLeft]);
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
    const p = open(w);
    await pressed.promise;
    w.pay.travelEnded(TRAVEL);
    assert.equal(w.acts[0].signal.aborted, false, "no abort after the press");
    go.open();
    assert.equal((await p).state, "paid");
    assert.ok(zeros(w.cards[0]));
  }
  // A stop of the act after the press is unknown (C11: every end after the press that is not Paid or Declined).
  {
    const w = rig();
    w.actDoes = async (ctx) => { ctx.keepUnknown(); return { state: "stopped", text: PAY_TEXT.lostBefore }; };
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["unknown", PAY_TEXT.unknown]);
    assert.deepEqual(w.dones.map((d) => [d.state, d.alert]), [["unknown", true]]);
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
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.protections]);
    assert.ok(zeros(w.cards[0]) && w.copies.every(zeros));
  }
  // An act that throws: the lost window's text.
  {
    const w = rig();
    w.actDoes = async () => { throw new Error("a test's failure"); };
    const r = await open(w);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.lostBefore]);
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
    const p = open(w);
    await inAct.promise;
    w.pay.stop();
    assert.ok(zeros(w.cards[0]), "the stop zeroes the card at once");
    assert.equal(w.acts[0].signal.aborted, true);
    const r = await p;
    assert.deepEqual([r.state, r.text], after ? ["unknown", PAY_TEXT.unknown] : ["stopped", PAY_TEXT.lostBefore]);
    go.open();
    await settle();
    assert.equal(w.dones.length, 1, "one pay_done");
  }
});

test("status and the travel's end: the scope's results of its travel, newest first, with C11's fields only; a request that waits is not listed; the travel's end drops its results; a scope with no travel has none", async () => {
  const w = rig();
  w.answer = async () => ({ end: PAY_TEXT.refused });
  await open(w);
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
  await open(w);
  const held = gate<TravelCard>();
  w.answer = () => held.promise;
  const waiting = open(w);
  await until(() => w.asks.length === 3, "the third ask");
  const st = JSON.parse(w.pay.status(SCOPE));
  assert.deepEqual(st.results.map((x: any) => x.text), [PAID, PAY_TEXT.refused], "newest first; the waiting request is not listed");
  for (const x of st.results) assert.deepEqual(Object.keys(x).sort(), ["at", "origin", "state", "text"]);
  w.pay.travelEnded(TRAVEL);
  assert.equal((await waiting).text, PAY_TEXT.travelLeft);
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] }, "the travel's end drops its results");
  w.facts.travels.delete(SCOPE);
  assert.deepEqual(JSON.parse(w.pay.status(SCOPE)), { results: [] });
  // Another travel's end changes nothing of this one.
  w.facts.travels.set(SCOPE, TRAVEL);
  w.answer = async () => ({ end: PAY_TEXT.refused });
  await open(w);
  w.pay.travelEnded(OTHER_TRAVEL);
  assert.equal(JSON.parse(w.pay.status(SCOPE)).results.length, 1);
});

test("R1 on the serving Mac: no log line, event, answer, status, pay_ask or pay_done holds a value of the card or its last four digits; the card's name is only in the log line and pay_ask (C11, C12)", async () => {
  const w = rig();
  // A paid act, a refusal by the origin, a stop after the card, an unknown.
  await open(w);
  w.answer = async () => ({ end: PAY_TEXT.cardCannotOpen });
  await open(w);
  w.answer = async () => { const c = card(); w.cards.push(c); w.facts.left = 5 * MIN; return { card: c }; };
  await open(w);
  w.facts.left = 25 * MIN;
  w.answer = async () => { const c = card(); w.cards.push(c); return { card: c }; };
  w.actDoes = async (ctx) => { const o = ctx.openCard(); if (!("stop" in o)) zeroCard(o.values); ctx.keepUnknown(); return { state: "unknown", text: PAY_TEXT.unknown }; };
  const answers = [JSON.stringify(await open(w))];
  answers.push(w.pay.status(SCOPE));
  const all = { logs: w.logs.join("\n"), events: JSON.stringify(w.events), answers: answers.join("\n"), asks: JSON.stringify(w.asks.map((a) => a.ask)), dones: JSON.stringify(w.dones) };
  for (const [where, text] of Object.entries(all)) for (const v of CARD_TEXTS) assert.ok(!text.includes(v), `${where} holds no ${v}`);
  assert.ok(w.cards.every(zeros), "each card from the origin is zeros");
  for (const where of ["events", "answers", "dones"] as const) assert.ok(!all[where].includes("visa-1"), `${where} holds no card's name`);
  assert.ok(all.logs.includes("card visa-1") && all.asks.includes('"card":"visa-1"'), "the log line and pay_ask name the card");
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
    cards: { ask: async () => { const c = card(); cards.push(c); return { card: c }; }, done: (d) => { dones.push(d); } },
    emit: (ev) => events.push(ev), log: (l) => logs.push(l),
  });
  const r = await pay.open(PAY, { scope: SCOPE, admission: "remote" });
  assert.deepEqual([r.state, r.text], ["paid", PAID], logs.join("\n"));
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
  assert.deepEqual(dones.map((d) => [d.state, d.text]), [["paid", PAID]]);
  for (const v of CARD_TEXTS) assert.ok(!logs.join("\n").includes(v), `no log line holds ${v}`);
});
