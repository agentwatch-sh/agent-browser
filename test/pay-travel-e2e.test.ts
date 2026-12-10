// A card payment through the travel, end to end with fakes (the card-through-travel design, 4.3 and 4.5; C11, the card payment
// through the travel; C12, the travel: "The payment kinds", "The card's seal", "The times and the ends of a payment",
// "Unknown"). The serving Mac's TravelPay (its card source over the carrier) and the origin's side (the real stored sign-ins'
// part with the card's store, PayRequests, OriginPay) meet over a fake carrier: each line that crosses is checked against
// C12's shape. The card's seal and open are the real HPKE ones (card-seal.ts) with test keys; the serving side's wait table is
// a fake of ServingTravels.expectCard and openCard. No Chrome, no network, no payment. The card is the published test number
// 4242424242424242 and nothing else.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { travelBodyFits, type Req } from "../src/service/control.ts";
import { parseOrder, type PageOrder } from "../src/service/pay/order.ts";
import { OriginPay } from "../src/service/pay/origin-pay.ts";
import type { CardBuffers, PayActContext, PayActEnd, PreparedAct } from "../src/service/pay/request.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { TravelPay } from "../src/service/pay/travel.ts";
import { publicRaw } from "../src/service/signins/seal.ts";
import { type CardBinding, openCard, SealedRequests, sealCard } from "../src/service/travel/card-seal.ts";
import { CarrierCards } from "../src/service/travel/card-source.ts";
import type { Outcome } from "../src/service/travel/carrier.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import type { CardWait } from "../src/service/travel/serving.ts";
import type { PayLease } from "../src/service/travel/origin.ts";
import { approvalSeal, DAEMON, evs, ORIGIN, PAY as PAY_KEYS, payWorld, withCard, type PayWorld } from "./pay-fakes.ts";
import { TEST_CARD_VALUES, TEST_CARDS } from "./pay-test-cards.ts";

const TRAVEL = "t-a0b1c2d3e4f5a6b7", REPO = "acme.web", ORIGIN_BOX = "linux1", MAC_BOX = "mac1", SESSION = "web-1", SESSION_2 = "web-2";
const MAC_SCOPE = `${ORIGIN_BOX}/${SESSION}`, MAC_SCOPE_2 = `${ORIGIN_BOX}/${SESSION_2}`;
const BLOCK = "Your tabs could not reach example.com from the copy of the checkout to the end of the payment.";
const PAID = `Paid: 51.00 USD to ${ORIGIN}, order SHOP-1001`;
const CHECKOUT = ["Zoo entry – adult × 2: $48.00", "Service fee: $3.00", "Total: $51.00", "Deliver to: Ann Example", "Email: ann@example.com"];
const OK: Outcome = { outcome: "ok", data: {}, peer_key: null };
const MIN = 60_000;
const settle = () => new Promise((r) => setImmediate(r));
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
const fresh = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const zeros = (c: CardBuffers) => [c.holder, c.number, c.expiry, c.csc, c.postal].every((b) => b.length > 0 && b.every((x) => x === 0));

type Line = { kind: string; body: Record<string, any> };
type Limits = { origin?: { waitMs?: number; approvalMs?: number }; mac?: { cardWaitMs?: number; askMs?: number; callMs?: number }; source?: Record<string, number> };

async function world(o: Limits = {}) {
  const w: PayWorld = payWorld();
  await withCard(w);
  const KEYS = { origin: fresh(), mac: fresh(), pay: fresh() };
  const once = new SealedRequests();
  const x = {
    w, KEYS,
    lease: { travel: TRAVEL, box: MAC_BOX, repo: REPO, away: true, payKey: KEYS.pay.pub } as PayLease | null,
    sessions: new Set([SESSION, SESSION_2]),
    /** The lines that crossed, by direction. */
    toOrigin: [] as Line[], toMac: [] as Line[],
    /** A direction that does not deliver: a kind, or all (`true`), or a count of the next sends. */
    down: { origin: (_kind: string, _n: number) => false, mac: (_kind: string, _n: number) => false },
    sealCalls: 0,
    waits: new Map<string, CardWait>(),
    opened: [] as CardBuffers[],
    macLive: true,
    /** The ms that the Mac's carrier binding is lost for (null: bound). */
    unbound: null as number | null,
    /** A pay_done of the Mac that the origin has not answered yet. */
    holdDone: null as Promise<void> | null,
    // The Mac's TravelPay
    travelLeft: 25 * MIN as number | null, payKey: true,
    logs: [] as string[], macEvents: [] as any[], copies: [] as { number: string }[],
    act: { mode: "pay" as "pay" | "hold-before-press" | "hold-after-press", gate: null as Promise<void> | null, pressed: false },
    page: { lines: CHECKOUT },
    pay: null as unknown as TravelPay,
    cards: null as unknown as CarrierCards,
    origin: null as unknown as OriginPay,
  };
  const reqOf = (kind: string, body: Record<string, unknown>, box: string): Req => ({ t: "req", id: `e${x.toOrigin.length + x.toMac.length}`, op: "travel_take", by: DAEMON, box, kind, ...body } as Req);
  const until_ = async (f: () => Promise<Outcome>): Promise<Outcome> => { let r = await f(); for (let i = 0; i < 4 && (r.outcome === "unreachable" || r.outcome === "busy"); i++) r = await f(); return r; };
  let sendsToOrigin = 0, sendsToMac = 0;

  // ---- the origin's side
  x.origin = new OriginPay({
    store: w.part.store, keep: w.part.pay!.keep, emit: (ev) => w.part.emitEvent(ev), log: (l) => w.logs.push(l), now: () => w.clock.t, ...(o.origin ? { limits: o.origin } : {}),
    travels: {
      payFacts: () => x.lease,
      sealCard: (travel, r, card) => {
        x.sealCalls++;
        return sealCard(once, { travel, repo: REPO, ...r, originKey: KEYS.origin.pub, servingKey: KEYS.mac.pub } as CardBinding, card, KEYS.origin, KEYS.pay.pub);
      },
    },
    carrier: {
      send: async (box, kind, body) => {
        assert.equal(box, MAC_BOX);
        assert.ok(travelBodyFits(kind as any, body), `a line of the origin that breaks C12's shape: ${kind}`);
        x.toMac.push({ kind, body: structuredClone(body) });
        if (x.down.mac(kind, ++sendsToMac)) return { outcome: "unreachable" };
        if (!x.macLive) return OK;
        if (kind === "pay_card") x.cards.card(body.travel as string, body.request as string, body.sealed as string);
        else if (kind === "pay_done") x.cards.originDone(body.travel as string, body.request as string, body.code as string, body.value as string | null);
        return OK;
      },
      until: (f) => until_(f),
    },
    sessionLive: (scope, repo) => x.sessions.has(scope) && repo === REPO,
  });
  w.part.pay!.attachTravel(x.origin);

  // ---- the serving Mac's card source over the carrier
  const asOutcome = (a: any): Outcome => ("data" in a ? OK : { outcome: "refused", code: a.error, data: a.refusal ?? {} });
  x.cards = new CarrierCards({
    carrier: {
      send: async (box, kind, body) => {
        assert.equal(box, ORIGIN_BOX);
        assert.ok(travelBodyFits(kind as any, body), `a line of the Mac that breaks C12's shape: ${kind}`);
        x.toOrigin.push({ kind, body: structuredClone(body) });
        if (x.down.origin(kind, ++sendsToOrigin)) return { outcome: "unreachable" };
        if (kind === "pay_done" && x.holdDone) await x.holdDone;
        // The origin's door: a pay_done of a request that is still held settles it also when the lease is gone.
        if (x.lease === null && kind === "pay_done") { const late = x.origin.lateDone(reqOf(kind, body, MAC_BOX)); if (late) return asOutcome(late); }
        if (x.lease === null) return { outcome: "refused", code: "travel_ended", data: {} };
        if (kind === "pay_ask") return asOutcome(x.origin.ask(x.lease, reqOf(kind, body, MAC_BOX)));
        return asOutcome(x.origin.done(x.lease, reqOf(kind, body, MAC_BOX)));
      },
      until: (f) => until_(f),
      unboundFor: () => x.unbound,
    },
    serving: {
      originOf: (travel) => (travel === TRAVEL && x.macLive ? ORIGIN_BOX : null),
      expectCard: (c) => { x.waits.set(`${c.travel}/${c.request}`, { ...c }); },
      forgetCard: (travel, request) => { x.waits.delete(`${travel}/${request}`); },
      openCard: (travel, request, sealed) => {
        const k = `${travel}/${request}`, c = x.waits.get(k);
        if (!c) return null;
        x.waits.delete(k);
        const b: CardBinding = { travel, repo: REPO, request, origin: c.origin, amount: c.amount, currency: c.currency, card: c.card, order: c.order, originKey: KEYS.origin.pub, servingKey: KEYS.mac.pub };
        try { const card = openCard(b, sealed, KEYS.pay, KEYS.origin.pub); x.opened.push(card); return { card }; } catch { return { end: PAY_TEXT.mismatch }; }
      },
    },
    log: (l) => x.logs.push(l),
    ...(o.source ? { limits: o.source } : {}),
  });

  // ---- the serving Mac's payment request (step 3 of the build), over fakes of the model and the act
  const actDoes = async (ctx: PayActContext): Promise<PayActEnd> => {
    const opened = ctx.openCard();
    if ("stop" in opened) return { state: "stopped", text: opened.stop };
    const mine = opened.values;
    x.copies.push({ number: mine.number.toString() });
    try {
      ctx.pay("start");
      if (x.act.mode === "hold-before-press") {
        await new Promise<void>((r) => ctx.signal.addEventListener("abort", () => r(), { once: true }));
        return { state: "stopped", text: PAY_TEXT.lostBefore };
      }
      const again = ctx.openCard();
      if ("stop" in again) return { state: "stopped", text: again.stop };
      for (const b of Object.values(again.values)) b.fill(0);
      if (!ctx.keepUnknown()) return { state: "stopped", text: PAY_TEXT.keepFailed };
      x.act.pressed = true;
      if (x.act.mode === "hold-after-press" && x.act.gate) await x.act.gate;
      return { state: "paid", text: PAID };
    } finally { ctx.pay("end"); for (const b of Object.values(mine)) b.fill(0); }
  };
  x.pay = new TravelPay({
    facts: { travelOf: (scope) => (scope === MAC_SCOPE || scope === MAC_SCOPE_2 ? TRAVEL : null), leftMs: (t) => (t === TRAVEL ? x.travelLeft : null), payKey: () => x.payKey, protects: () => true },
    world: {
      notReady: () => null, covers: () => true,
      tabs: async (scope) => [{ id: scope === MAC_SCOPE ? 7 : 8, url: `${ORIGIN}/checkout?cart=1` }],
    },
    prepare: async (_req, view) => {
      const order = parseOrder({ lines: x.page.lines, inputs: [] }, view);
      if ("stop" in order) return order;
      const act: PreparedAct = { end: async () => {} };
      return { order: order as PageOrder, domain: "example.com", act };
    },
    act: actDoes,
    cards: x.cards,
    emit: (ev) => { x.macEvents.push(ev); }, log: (l) => x.logs.push(l),
    repoOf: () => REPO,
    limits: o.mac ?? {},
  });
  return x;
}
type World = Awaited<ReturnType<typeof world>>;

const call = (x: World, scope = MAC_SCOPE) => x.pay.open({ ...PAY_KEYS, card: "travel" }, { scope, admission: "remote" });
const originStatus = (x: World, scope = SESSION) => JSON.parse(x.w.part.pay!.status(scope)).results as { state: string; text: string }[];
const macStatus = (x: World, scope = MAC_SCOPE) => JSON.parse(x.pay.status(scope)).results as { state: string; text: string }[];
const approve = (x: World, ev: any, answer = "approve") => x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, answer), "operator");
/** The call at the origin's `{}`: the Mac's call has returned `waiting`, and the origin shows the request. */
async function started(x: World, scope = MAC_SCOPE) {
  const before = evs(x.w, "pay_request").length;
  const r = await call(x, scope);
  assert.equal(r.state, "waiting", r.text);
  await until(() => evs(x.w, "pay_request").length > before, "the origin's pay_request");
  return evs(x.w, "pay_request").at(-1);
}
const ended = (x: World, scope = MAC_SCOPE) => until(() => macStatus(x, scope).length > 0 && macStatus(x, scope).every((s) => s.state !== "waiting"), "the Mac's request ends");
const secretsIn = (x: World, secrets: string[]) => {
  const text = JSON.stringify([x.w.events, x.w.logs, x.logs, x.macEvents, x.toOrigin.map((l) => l.body), x.toMac.map((l) => ({ ...l.body, sealed: undefined })), macStatus(x), originStatus(x)]);
  for (const s of secrets) assert.ok(!text.includes(s), `a secret in a line, event or log: ${s.slice(0, 4)}`);
};
const SECRETS = [TEST_CARDS.visa, TEST_CARD_VALUES.expiry, TEST_CARD_VALUES.csc];

test("one payment from browser_pay on the Mac to the origin's keep: pay_ask, the origin's pay_request, the operator's approval, the seal, pay_card, the open, the act, pay_done; the lines are C12's, the card is the test card and goes to zeros, and no secret is in an event, a log or a status", async () => {
  const x = await world();
  try {
    const ev = await started(x);
    // The call answered at the origin's {} with the waiting text; the Mac shows the request as waiting.
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["waiting", PAY_TEXT.waitingStatus]]);
    assert.deepEqual(x.toOrigin.map((l) => l.kind), ["pay_ask"]);
    const ask = x.toOrigin[0].body;
    assert.deepEqual(Object.keys(ask), ["travel", "request", "scope", "origin", "card", "amount", "currency", "description", "order"]);
    assert.equal(ask.scope, SESSION, "the session's own name on the origin");
    assert.equal(ask.request, ev.id);
    assert.deepEqual([ev.box, ev.travel, ev.scope, ev.origin, ev.card, ev.description], [MAC_BOX, TRAVEL, SESSION, ORIGIN, "travel", PAY_KEYS.description]);
    assert.deepEqual(ev.order, ask.order, "no line to filter here");
    assert.equal(x.waits.size, 1, "the Mac waits for the card");
    assert.deepEqual(approve(x, ev), { data: {} });
    await until(() => macStatus(x).some((s) => s.state === "paid"), "the Mac's result");
    await until(() => evs(x.w, "pay_result").length === 1, "the origin's result");
    // The lines, in order: the Mac's pay_ask, the origin's pay_card, the Mac's pay_done.
    assert.deepEqual([...x.toOrigin.map((l) => l.kind), ...x.toMac.map((l) => l.kind)], ["pay_ask", "pay_done", "pay_card"]);
    assert.deepEqual(Object.keys(x.toMac[0].body), ["travel", "request", "sealed"]);
    assert.equal(x.sealCalls, 1);
    const done = x.toOrigin[1].body;
    assert.deepEqual([done.travel, done.request, done.state, done.code, done.value, done.alert], [TRAVEL, ev.id, "paid", "paid", "SHOP-1001", false]);
    // The act got the test card (its copy), and every buffer of the card went to zeros.
    assert.deepEqual(x.copies, [{ number: TEST_CARDS.visa }]);
    assert.equal(x.opened.length, 1);
    assert.equal(zeros(x.opened[0]), true, "the card that the Mac opened goes to zeros at the request's end");
    assert.deepEqual(x.macEvents.map((e) => [e.ev, e.state]), [["pay", "start"], ["pay", "end"]]);
    // The origin's end: pay_result with box and travel, the keep (status), and the Mac's result.
    const res = evs(x.w, "pay_result")[0];
    assert.deepEqual([res.id, res.scope, res.origin, res.state, res.text, res.alert, res.box, res.travel], [ev.id, SESSION, ORIGIN, "paid", PAID, false, MAC_BOX, TRAVEL]);
    assert.deepEqual(originStatus(x).map((s) => [s.state, s.text]), [["paid", PAID]]);
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["paid", PAID]]);
    assert.deepEqual(approve(x, ev), { error: "this payment request is gone" }, "the id is used");
    secretsIn(x, SECRETS);
    assert.equal(x.toMac[0].body.sealed.includes(TEST_CARDS.visa), false);
  } finally { x.w.close(); }
});

test("the origin's refusals reach the agent with C11's text and start no request: no stored card, a session that is gone, no pay key, a lease that is not away, another request of the travel; the Mac sends no pay_done for an origin that holds no request", async () => {
  const cases: [string, (x: World) => void, string, string?][] = [
    ["no card", (x) => { (x.w.part.store as any).namedCard = () => null; }, PAY_TEXT.noCard("travel")],
    ["session gone", (x) => { x.sessions.delete(SESSION); }, PAY_TEXT.sessionGone],
    ["no pay key", (x) => { x.lease = { ...x.lease!, payKey: null }; }, PAY_TEXT.travelRestarted],
    ["lease returning", (x) => { x.lease = { ...x.lease!, away: false }; }, PAY_TEXT.travelLeft],
    ["lease gone", (x) => { x.lease = null; }, PAY_TEXT.travelLeft],
  ];
  for (const [name, change, text] of cases) {
    const x = await world();
    try {
      change(x);
      const r = await call(x);
      assert.deepEqual([r.state, r.text], ["stopped", text], name);
      assert.equal(r.answer, `Not paid: ${text}\n${BLOCK}`, "the copy ran, so the block's line follows");
      await settle();
      assert.deepEqual(x.toOrigin.map((l) => l.kind), ["pay_ask"], `${name}: no pay_done`);
      assert.equal(evs(x.w, "pay_request").length, 0);
      assert.equal(x.waits.size, 0);
      assert.deepEqual(originStatus(x), []);
    } finally { x.w.close(); }
  }
  // busy: another request of the whole travel (another session) waits.
  const x = await world();
  try {
    await started(x);
    const r = await call(x, MAC_SCOPE_2);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.travelBusy]);
    assert.equal(evs(x.w, "pay_request").length, 1);
    assert.equal(x.toOrigin.filter((l) => l.kind === "pay_done").length, 0);
  } finally { x.w.close(); }
});

test("the operator's refusal, a seal that does not match and the approval's time-out end both sides with no card: the origin's pay_done gives the Mac its text and the Mac sends none; no card was sealed", async () => {
  const cases: [string, string, (x: World, ev: any) => void | Promise<void>, Limits?][] = [
    ["refused", PAY_TEXT.refused, (x, ev) => { assert.deepEqual(approve(x, ev, "refuse"), { data: {} }); }],
    ["mismatch", PAY_TEXT.mismatch, (x, ev) => { assert.deepEqual(x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve", { fields: { amount: "52.00" } }), "operator"), { error: "this approval does not match the payment request" }); }],
    ["expired", PAY_TEXT.expired, () => {}, { origin: { waitMs: 30 }, mac: { cardWaitMs: 5_000 } }],
  ];
  for (const [code, text, act, limits] of cases) {
    const x = await world(limits);
    try {
      const ev = await started(x);
      await act(x, ev);
      await ended(x);
      assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["stopped", text]], code);
      assert.deepEqual(originStatus(x).map((s) => [s.state, s.text]), [["stopped", text]], code);
      assert.equal(x.sealCalls, 0);
      assert.deepEqual(x.toMac.map((l) => [l.kind, l.body.code]), [["pay_done", code]]);
      assert.equal(x.toOrigin.filter((l) => l.kind === "pay_done").length, 0, "the Mac sends none for the origin's own end");
      assert.equal(x.waits.size, 0);
      assert.deepEqual(x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve"), "operator"), { error: "this payment request is gone" });
      assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", text, false]]);
    } finally { x.w.close(); }
  }
});

test("the travel ends before the card reaches the Mac: the Mac ends with the travel's text and sends pay_done stopped, the origin ends its request (no alert, kept), and a later approval gets \"this payment request is gone\"", async () => {
  const x = await world();
  try {
    const ev = await started(x);
    x.travelLeft = null;
    x.pay.travelEnded(TRAVEL);
    await until(() => x.toOrigin.some((l) => l.kind === "pay_done"), "the Mac's pay_done");
    const done = x.toOrigin.find((l) => l.kind === "pay_done")!.body;
    assert.deepEqual([done.state, done.code, done.value, done.alert], ["stopped", "travel_ended", null, false]);
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.travelLeft, false]]);
    assert.deepEqual(originStatus(x).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.travelLeft]]);
    assert.deepEqual(x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve"), "operator"), { error: "this payment request is gone" });
    assert.equal(x.sealCalls, 0);
    assert.equal(x.waits.size, 0, "the Mac forgot its wait");
  } finally { x.w.close(); }
});

test("the travel ends after the open and before the press: the act stops, the fields and the card go to zeros, and pay_done stopped ends the origin's request; after the press the act ends by its own rules (paid) and the origin keeps that", async () => {
  const x = await world();
  try {
    x.act.mode = "hold-before-press";
    const ev = await started(x);
    approve(x, ev);
    await until(() => x.macEvents.some((e) => e.state === "start"), "the act");
    x.travelLeft = null;
    x.pay.travelEnded(TRAVEL);
    await until(() => evs(x.w, "pay_result").length === 1, "the origin's result");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.travelLeft, false]]);
    assert.deepEqual(x.toOrigin.filter((l) => l.kind === "pay_done").map((l) => [l.body.state, l.body.code]), [["stopped", "travel_ended"]]);
    assert.equal(x.act.pressed, false);
    assert.equal(zeros(x.opened[0]), true, "the card goes to zeros");
    assert.deepEqual(x.macEvents.map((e) => e.state), ["start", "end"]);
  } finally { x.w.close(); }
  const y = await world();
  try {
    let release!: () => void;
    y.act.mode = "hold-after-press";
    y.act.gate = new Promise<void>((r) => { release = r; });
    const ev = await started(y);
    approve(y, ev);
    await until(() => y.act.pressed, "the press");
    y.travelLeft = null;
    y.pay.travelEnded(TRAVEL);
    await tick(10);
    assert.equal(y.toOrigin.filter((l) => l.kind === "pay_done").length, 0, "the act goes on after the press");
    release();
    await until(() => evs(y.w, "pay_result").length === 1, "the origin's result");
    assert.deepEqual(evs(y.w, "pay_result").map((e) => [e.state, e.text]), [["paid", PAID]]);
    assert.deepEqual(originStatus(y).map((s) => s.state), ["paid"]);
    assert.equal(zeros(y.opened[0]), true);
  } finally { y.w.close(); }
});

test("a lost link before the approval: the Mac's wait ends with the origin-does-not-answer text when its binding stays lost (its pay_done cannot go), the origin expires its own request, and no card is sealed", async () => {
  const x = await world({ origin: { waitMs: 40 }, mac: { cardWaitMs: 5_000 }, source: { graceMs: 30, watchMs: 5 } });
  try {
    const ev = await started(x);
    x.down.origin = () => true;
    x.down.mac = () => true;
    x.unbound = 50;
    await ended(x);
    await until(() => evs(x.w, "pay_result").length === 1, "the origin's expiry");
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.originSilent]]);
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.expired, false]]);
    assert.equal(x.sealCalls, 0);
    assert.deepEqual(x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve"), "operator"), { error: "this payment request is gone" });
  } finally { x.w.close(); }
});

test("a lost link after the approval: the origin sends the same sealed pay_card again (one seal), the Mac opens it and the payment goes on; when the link stays down the Mac's wait ends with a stopped pay_done, which ends the origin's request", async () => {
  const x = await world();
  try {
    x.down.mac = (kind, n) => kind === "pay_card" && n <= 2;
    const ev = await started(x);
    approve(x, ev);
    await until(() => macStatus(x).some((s) => s.state === "paid"), "the payment");
    const cards = x.toMac.filter((l) => l.kind === "pay_card");
    assert.equal(cards.length, 3);
    assert.equal(new Set(cards.map((c) => c.body.sealed)).size, 1, "the same sealed bytes");
    assert.equal(x.sealCalls, 1);
    assert.deepEqual(originStatus(x).map((s) => s.state), ["paid"]);
  } finally { x.w.close(); }
  const y = await world({ mac: { cardWaitMs: 60 } });
  try {
    y.down.mac = (kind) => kind === "pay_card";
    const ev = await started(y);
    approve(y, ev);
    await ended(y);
    assert.deepEqual(macStatus(y).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.expired]]);
    await until(() => evs(y.w, "pay_result").length === 1, "the origin's end");
    assert.deepEqual(evs(y.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.expired, false]]);
    assert.equal(y.sealCalls, 1, "the card was sealed once and never opened");
    assert.equal(y.opened.length, 0);
  } finally { y.w.close(); }
});

test("a lost link after the approval and the Mac's binding lost for the grace: its wait ends with the origin-does-not-answer text, and its stopped pay_done goes when the link is back and ends the origin's request", async () => {
  const x = await world({ mac: { cardWaitMs: 5_000 }, source: { graceMs: 30, watchMs: 5 } });
  try {
    x.down.mac = (kind) => kind === "pay_card";
    const ev = await started(x);
    approve(x, ev);
    x.down.origin = (kind, n) => kind === "pay_done" && n <= 3;
    x.unbound = 50;
    await ended(x);
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.originSilent]]);
    await until(() => evs(x.w, "pay_result").length === 1, "the origin's end");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.originSilent, false]]);
    assert.equal(x.opened.length, 0);
  } finally { x.w.close(); }
});

test("the lease ends while the act runs after the press: the origin still holds the request, and the Mac's pay_done with the real result settles it (no Unknown); the Mac's request stays a use of the travel until the origin answered that pay_done", async () => {
  const x = await world();
  try {
    x.act.mode = "hold-after-press";
    let release!: () => void, answer!: () => void;
    x.act.gate = new Promise<void>((r) => { release = r; });
    x.holdDone = new Promise<void>((r) => { answer = r; });
    const ev = await started(x);
    approve(x, ev);
    await until(() => x.act.pressed, "the press");
    x.lease = null;
    x.origin.leaseOver(TRAVEL);
    await tick(10);
    assert.equal(evs(x.w, "pay_result").length, 0, "no Unknown at the lease's end");
    release();
    await until(() => x.toOrigin.some((l) => l.kind === "pay_done"), "the Mac's pay_done");
    await until(() => macStatus(x).some((s) => s.state === "paid"), "the Mac's result");
    await tick(10);
    assert.equal(x.pay.running(TRAVEL), true, "the way back waits for the origin's answer");
    answer();
    await until(() => !x.pay.running(TRAVEL), "the request's release");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["paid", PAID, false]]);
    assert.deepEqual(originStatus(x).map((s) => s.state), ["paid"]);
  } finally { x.w.close(); }
});

test("a card that may have reached the Mac and no pay_done within 10 minutes of the approval (the Mac restarted, or its link is down for good): the origin records Unknown with the alert", async () => {
  // The serving service restarts after the card: its waits and its pay key go; the card line is ignored.
  const x = await world({ origin: { approvalMs: 50 } });
  try {
    const ev = await started(x);
    x.waits.clear();
    x.macLive = false;
    approve(x, ev);
    await until(() => evs(x.w, "pay_result").length === 1, "the Unknown");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert, e.box, e.travel]), [["unknown", PAY_TEXT.unknown, true, MAC_BOX, TRAVEL]]);
    assert.deepEqual(originStatus(x).map((s) => [s.state, s.text]), [["unknown", PAY_TEXT.unknown]]);
    assert.equal(x.opened.length, 0);
    assert.equal(x.toMac.filter((l) => l.kind === "pay_done").length, 0, "no pay_done to a Mac that may have paid");
  } finally { x.w.close(); }
  // The press happened and the Mac's pay_done cannot get through.
  const y = await world({ origin: { approvalMs: 50 } });
  try {
    y.down.origin = (kind) => kind === "pay_done";
    const ev = await started(y);
    approve(y, ev);
    await until(() => evs(y.w, "pay_result").length === 1, "the Unknown");
    assert.deepEqual(evs(y.w, "pay_result").map((e) => [e.state, e.alert]), [["unknown", true]]);
    assert.deepEqual(macStatus(y).map((s) => s.state), ["paid"], "the Mac's own result");
    y.down.origin = () => false;
  } finally { y.w.close(); }
});

test("the origin's service restarts during the wait: its requests are gone, an approval of the old id is gone, and the Mac's wait ends by its own limit with the expiry's text; no card left the origin", async () => {
  const x = await world({ mac: { cardWaitMs: 60 } });
  try {
    const ev = await started(x);
    // A new origin side with no memory of the request (its store is the same one).
    x.origin.stop();
    x.w.part.pay!.attachTravel(new OriginPay({
      store: x.w.part.store, keep: x.w.part.pay!.keep, emit: (e) => x.w.part.emitEvent(e), log: () => {}, now: () => x.w.clock.t,
      travels: { payFacts: () => x.lease, sealCard: () => { throw new Error("no seal expected"); } }, carrier: { send: async () => OK, until: async (f) => f() }, sessionLive: () => true,
    }));
    assert.deepEqual(x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve"), "operator"), { error: "this payment request is gone" });
    await ended(x);
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.expired]]);
    assert.equal(x.sealCalls, 0);
  } finally { x.w.close(); }
});

test("a card that does not belong to the Mac's request does not open: a pay_card sealed for other values ends the Mac's request with the mismatch text and a stopped pay_done, and the origin ends its request with it", async () => {
  const x = await world();
  try {
    const ev = await started(x);
    // The origin's seal of the request is replaced on the way by the seal of another request id.
    const real = x.cards.card.bind(x.cards);
    (x.cards as any).card = (travel: string, request: string, sealed: string) => {
      const forged = sealCard(new SealedRequests(), { travel, repo: REPO, request: "ffffffffffffffff", origin: ORIGIN, amount: "51.00", currency: "USD", card: "travel", order: "0".repeat(64), originKey: x.KEYS.origin.pub, servingKey: x.KEYS.mac.pub },
        { holder: Buffer.from("A"), number: Buffer.from(TEST_CARDS.visa), expiry: Buffer.from("12/34"), csc: Buffer.from("123"), postal: Buffer.from("12345") }, x.KEYS.origin, x.KEYS.pay.pub);
      real(travel, request, forged);
    };
    approve(x, ev);
    await ended(x);
    assert.deepEqual(macStatus(x).map((s) => [s.state, s.text]), [["stopped", PAY_TEXT.mismatch]]);
    await until(() => evs(x.w, "pay_result").length === 1, "the origin's end");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.mismatch, false]]);
    assert.equal(x.copies.length, 0, "no act ran");
    assert.equal(x.macEvents.length, 0);
  } finally { x.w.close(); }
});

test("the serving service restarted before the request: no pay key, so the call gets the restart's text and no pay_ask goes", async () => {
  const x = await world();
  try {
    x.payKey = false;
    const r = await call(x);
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.travelRestarted]);
    assert.equal(x.toOrigin.length, 0);
    assert.equal(evs(x.w, "pay_request").length, 0);
  } finally { x.w.close(); }
});
