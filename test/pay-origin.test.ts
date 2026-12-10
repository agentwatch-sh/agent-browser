// The origin's side of a card payment through the travel (src/service/pay/origin-pay.ts; C12, the travel: "The payment
// kinds", "The card's seal", "Unknown"; C11, the origin's refusals and the keep of a travelled payment; the card-through-travel
// design, 4.3 steps 5 to 8 and 11, and 4.5). The real stored sign-ins' part with the card's store and the operator's approvals
// as real seals of the purpose `browser-pay`; fakes of the lease, the card's seal and the carrier. TEST values only; the card
// is the published test number 4242424242424242.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eventFeature, type Req } from "../src/service/control.ts";
import { orderHash } from "../src/service/pay/order.ts";
import { OriginPay } from "../src/service/pay/origin-pay.ts";
import { KEEP_FILE } from "../src/service/pay/keep.ts";
import { APPROVE_TEXT, type CardBuffers } from "../src/service/pay/request.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import type { Outcome } from "../src/service/travel/carrier.ts";
import type { PayLease } from "../src/service/travel/origin.ts";
import { approvalSeal, DAEMON, evs, hashOf, ORIGIN, payWorld, T0, until, withCard, type PayWorld } from "./pay-fakes.ts";
import { TEST_CARD_VALUES, TEST_CARDS } from "./pay-test-cards.ts";

const TRAVEL = "t-0123456789abcdef", BOX = "mac1", REPO = "acme.web", REQUEST = "00ff00ff00ff00ff", SCOPE = "web-1";
const PAY_KEY = Buffer.alloc(32, 9);
const LAST4 = TEST_CARDS.visa.slice(-4);
const ORDER = { lines: ["Zoo entry – adult × 2: 48.00", "Service fee: 3.00", `Reference ${LAST4}`], total: "51.00", currency: "USD", delivery: { name: "Ann Example", email: "ann@example.com" } };
const ASK = { travel: TRAVEL, request: REQUEST, scope: SCOPE, origin: ORIGIN, card: "travel", amount: "51.00", currency: "USD", description: "Two adult zoo tickets for Saturday", order: ORDER };
const OK: Outcome = { outcome: "ok", data: {}, peer_key: null };
const askReq = (o: Record<string, unknown> = {}): Req => ({ t: "req", id: "a1", op: "travel_take", by: DAEMON, box: BOX, kind: "pay_ask", ...ASK, ...o } as Req);
const doneReq = (o: Record<string, unknown> = {}): Req => ({ t: "req", id: "d1", op: "travel_take", by: DAEMON, box: BOX, kind: "pay_done", travel: TRAVEL, request: REQUEST, state: "paid", code: "paid", value: "SHOP-1001", at: "2026-11-21T14:03:00Z", alert: false, ...o } as Req);
const PAID = `Paid: 51.00 USD to ${ORIGIN}, order SHOP-1001`;
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

type Rig = ReturnType<typeof rig>;
function rig(w: PayWorld, o: { limits?: { waitMs?: number; approvalMs?: number }; outcome?: (kind: string, n: number) => Outcome } = {}) {
  const r = {
    lease: { travel: TRAVEL, box: BOX, repo: REPO, away: true, payKey: PAY_KEY } as PayLease | null,
    sessions: new Set([SCOPE]),
    seals: [] as { travel: string; r: Record<string, string>; card: Record<string, string> }[],
    sealFails: false,
    sealed: "c2VhbGVkLWJ5dGVz",
    sent: [] as { box: string; kind: string; body: Record<string, any> }[],
    lefts: [] as number[],
    op: null as unknown as OriginPay,
  };
  const outcome = o.outcome ?? (() => OK);
  r.op = new OriginPay({
    store: w.part.store, keep: w.part.pay!.keep, emit: (ev) => w.part.emitEvent(ev), log: (l) => w.logs.push(l), now: () => w.clock.t,
    ...(o.limits ? { limits: o.limits } : {}),
    travels: {
      payFacts: () => r.lease,
      sealCard: (travel, req, card: CardBuffers) => {
        const values = Object.fromEntries(Object.entries(card).map(([k, v]) => [k, v.toString()]));
        for (const b of Object.values(card)) b.fill(0);
        if (r.sealFails) throw new Error("no pay key is pinned for the travel");
        r.seals.push({ travel, r: { ...req }, card: values });
        return r.sealed;
      },
    },
    carrier: {
      send: async (box, kind, body) => { r.sent.push({ box, kind, body: structuredClone(body) }); return outcome(kind, r.sent.length); },
      until: async (f, left) => { r.lefts.push(left); let res = await f(); for (let i = 0; i < 4 && (res.outcome === "unreachable" || res.outcome === "busy"); i++) res = await f(); return res; },
    },
    sessionLive: (scope, repo) => r.sessions.has(scope) && repo === REPO,
  });
  w.part.pay!.attachTravel(r.op);
  return r;
}
const pay = (w: PayWorld) => w.part.pay!;
const refusal = (reason: string) => ({ error: "pay_refused", refusal: { reason } });
/** The state with the card set up and open, the origin's side attached, and one request that waits. */
async function waiting(w: PayWorld, r: Rig) {
  await withCard(w);
  assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} });
  const ev = evs(w, "pay_request").at(-1);
  return ev;
}
const status = (w: PayWorld) => JSON.parse(pay(w).status(SCOPE)).results as { state: string; text: string; at: string; origin: string }[];
const sentOf = (r: Rig, kind: string) => r.sent.filter((s) => s.kind === kind);

test("pay_ask: C11's checks in order (the lease, the session, the pay key, the store, the card, then busy); each refusal answers pay_refused with its reason alone, and no refusal holds a request or sends a pay_request", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    // Everything fails at once: each fix shows the next check.
    r.lease = { travel: TRAVEL, box: BOX, repo: REPO, away: false, payKey: null };
    r.sessions.clear();
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("lease"), "returning: the lease first");
    r.lease.away = true;
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("session_gone"));
    r.sessions.add(SCOPE);
    assert.deepEqual(r.op.ask(r.lease, askReq({ scope: "web-9" })), refusal("session_gone"), "a session of another name");
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("no_pay_key"));
    r.lease.payKey = PAY_KEY;
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("locked"), "the store is not set up");
    await withCard(w);
    assert.deepEqual(r.op.ask(r.lease, askReq({ card: "other-card" })), refusal("no_card"));
    const store = w.part.store as any, openCard = store.openCard.bind(store);
    store.openCard = () => ({ refused: "cannot_open" });
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("card_unopened"));
    store.openCard = () => ({ refused: "locked" });
    assert.deepEqual(r.op.ask(r.lease, askReq()), refusal("locked"));
    store.openCard = openCard;
    assert.equal(evs(w, "pay_request").length, 0, "no refusal sends a pay_request");
    assert.deepEqual(r.op.ask(r.lease, askReq()), { data: {} });
    assert.equal(evs(w, "pay_request").length, 1);
    // busy: another request of the whole travel waits, whichever scope asked.
    r.sessions.add("web-2");
    assert.deepEqual(r.op.ask(r.lease, askReq({ request: "aaaa0000aaaa0000", scope: "web-2" })), refusal("busy"));
    assert.deepEqual(r.op.ask(r.lease, askReq({ request: "aaaa0000aaaa0000" })), refusal("busy"), "the same scope too");
    assert.equal(evs(w, "pay_request").length, 1);
    assert.equal(pay(w).waiting(), 0, "the local requests hold none");
  } finally { w.close(); }
});

test("pay_ask that passes: {} and the kept request; pay_request with box and travel, the order after the origin's digit filter (a line with the card's last four digits goes), the agent's description and card name, and the event is for a daemon with travel_pay only; the Mac's order, total and currency must be the request's", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    const ev = await waiting(w, r);
    assert.deepEqual(ev, {
      t: "ev", ev: "pay_request", id: REQUEST, scope: SCOPE, origin: ORIGIN, order: { lines: ["Zoo entry – adult × 2: 48.00", "Service fee: 3.00"], total: "51.00", currency: "USD", delivery: { name: "Ann Example", email: "ann@example.com" } },
      description: ASK.description, card: "travel", expires: "2026-11-21T14:10:00Z", earlier: [], box: BOX, travel: TRAVEL,
    });
    assert.equal(eventFeature(ev), "travel_pay");
    assert.ok(!ev.order.lines.some((l: string) => l.includes(LAST4)), "the filtered line is not in the event");
    // A repeat of the same request: one answer, one pay_request.
    assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} });
    assert.equal(evs(w, "pay_request").length, 1);
    // A new hello of the daemon sends the waiting request again, with the same id.
    w.part.onHello();
    assert.deepEqual(evs(w, "pay_request").map((e) => e.id), [REQUEST, REQUEST]);
    assert.equal(eventFeature(evs(w, "pay_request")[1]), "travel_pay");
  } finally { w.close(); }
  const x = payWorld();
  try {
    const r = rig(x);
    await withCard(x);
    assert.deepEqual(r.op.ask(r.lease!, askReq({ amount: "50.00" })), { error: "bad request" }, "a total that is not the amount");
    assert.deepEqual(r.op.ask(r.lease!, askReq({ currency: "CAD" })), { error: "bad request" });
    assert.equal(evs(x, "pay_request").length, 0);
  } finally { x.close(); }
});

test("the approval: the operator's seal binds the origin's filtered order; the lease is checked again, the card is opened and sealed once with the unfiltered order's hash, and pay_card (travel, request, sealed) goes to the Mac; the card's buffers go to zeros in the seal", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    const ev = await waiting(w, r);
    assert.notEqual(hashOf(ev), orderHash(ORDER), "the digit filter changed the order");
    assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { data: {} });
    await until(() => sentOf(r, "pay_card").length === 1, "pay_card");
    assert.deepEqual(r.sent, [{ box: BOX, kind: "pay_card", body: { travel: TRAVEL, request: REQUEST, sealed: r.sealed } }]);
    assert.deepEqual(r.seals, [{
      travel: TRAVEL,
      r: { request: REQUEST, origin: ORIGIN, amount: "51.00", currency: "USD", card: "travel", order: orderHash(ORDER) },
      card: { holder: TEST_CARD_VALUES.holder, number: TEST_CARDS.visa, expiry: TEST_CARD_VALUES.expiry, csc: TEST_CARD_VALUES.csc, postal: TEST_CARD_VALUES.postal },
    }]);
    assert.deepEqual(r.lefts, [10 * 60_000], "the carrier resends while the approval's 10 minutes run");
    // The request is used: a second approval is gone; nothing is sealed twice.
    assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { error: APPROVE_TEXT.gone });
    assert.equal(r.seals.length, 1);
    // No log line, event or keep holds a value of the card or the sealed card.
    const text = JSON.stringify([w.events, w.logs]);
    for (const secret of [TEST_CARDS.visa, TEST_CARD_VALUES.expiry, r.sealed]) assert.ok(!text.includes(secret), secret);
  } finally { w.close(); }
});

test("the same sealed bytes go again while the carrier cannot deliver, and never a second seal; a pay_card that the Mac refuses ends the request", async () => {
  const w = payWorld();
  try {
    const r = rig(w, { outcome: (kind, n) => (kind === "pay_card" && n < 3 ? { outcome: "unreachable" } : OK) });
    const ev = await waiting(w, r);
    pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator");
    await until(() => sentOf(r, "pay_card").length === 3, "three sends");
    assert.equal(new Set(sentOf(r, "pay_card").map((s) => JSON.stringify(s.body))).size, 1, "the same line each time");
    assert.equal(r.seals.length, 1);
  } finally { w.close(); }
  const x = payWorld();
  try {
    const r = rig(x, { outcome: (kind) => (kind === "pay_card" ? { outcome: "refused", code: "travel_unknown", data: {} } : OK) });
    const ev = await waiting(x, r);
    pay(x).approve(ev.id, approvalSeal(x, ev, "approve"), "operator");
    await until(() => evs(x, "pay_result").length === 1, "pay_result");
    assert.deepEqual(evs(x, "pay_result").map((e) => [e.state, e.text]), [["stopped", PAY_TEXT.travelLeft]]);
    assert.equal(sentOf(r, "pay_done").length, 0, "the Mac refused the card: no pay_done to it");
  } finally { x.close(); }
});

test("an end with no card sends the origin's own pay_done to the Mac and its pay_result, and keeps the end: the operator's refusal, the expiry, a seal that does not match; a later approval gets \"this payment request is gone\"", async () => {
  const cases: [string, string, (w: PayWorld, r: Rig, ev: any) => Promise<void> | void][] = [
    ["refused", PAY_TEXT.refused, (w, _r, ev) => { assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "refuse"), "operator"), { data: {} }); }],
    ["mismatch", PAY_TEXT.mismatch, (w, _r, ev) => { assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve", { fields: { amount: "52.00" } }), "operator"), { error: APPROVE_TEXT.mismatch }); }],
    ["expired", PAY_TEXT.expired, (w) => { w.clock.t = T0 + 10 * 60_000; }],
  ];
  for (const [code, text, act] of cases) {
    const w = payWorld();
    try {
      const r = rig(w, code === "expired" ? { limits: { waitMs: 25 } } : {});
      const ev = await waiting(w, r);
      await act(w, r, ev);
      await until(() => evs(w, "pay_result").length === 1, `${code}: pay_result`);
      await until(() => sentOf(r, "pay_done").length === 1, `${code}: pay_done`);
      const e = evs(w, "pay_result")[0];
      assert.deepEqual([e.id, e.scope, e.origin, e.state, e.text, e.alert, e.box, e.travel], [REQUEST, SCOPE, ORIGIN, "stopped", text, false, BOX, TRAVEL], code);
      assert.equal(eventFeature(e), "travel_pay");
      assert.equal(sentOf(r, "pay_done")[0].box, BOX);
      assert.deepEqual(sentOf(r, "pay_done")[0].body, { travel: TRAVEL, request: REQUEST, state: "stopped", code, value: null, at: e.at, alert: false });
      assert.deepEqual(status(w).map((x) => [x.state, x.text, x.origin]), [["stopped", text, ORIGIN]], `${code}: the keep`);
      assert.equal(r.seals.length, 0, `${code}: no card is sealed`);
      assert.equal(sentOf(r, "pay_card").length, 0);
      assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { error: APPROVE_TEXT.gone }, `${code}: gone`);
      assert.equal(r.seals.length, 0);
      // The request's id stays used: a repeat of its pay_ask gets {} and shows no screen again.
      assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} });
      assert.equal(evs(w, "pay_request").length, 1);
    } finally { w.close(); }
  }
});

test("after the approval: a lease that is gone, returning or to another box, no pay key, a store that locked, or a seal that fails ends the request with pay_done and its text, and no card goes", async () => {
  const cases: [string, string, (w: PayWorld, r: Rig) => void][] = [
    ["travel_ended", PAY_TEXT.travelLeft, (_w, r) => { r.lease = null; }],
    ["travel_ended", PAY_TEXT.travelLeft, (_w, r) => { r.lease = { ...r.lease!, away: false }; }],
    ["travel_ended", PAY_TEXT.travelLeft, (_w, r) => { r.lease = { ...r.lease!, box: "mac2" }; }],
    ["travel_ended", PAY_TEXT.travelLeft, (_w, r) => { r.lease = { ...r.lease!, payKey: null }; }],
    ["travel_ended", PAY_TEXT.travelLeft, (_w, r) => { r.sealFails = true; }],
    ["locked", PAY_TEXT.lockedBefore, (w) => { (w.part.store as any).openCard = () => ({ refused: "locked" }); }],
    ["locked", PAY_TEXT.lockedBefore, (w) => { (w.part.store as any).namedCard = () => null; }],
  ];
  for (const [code, text, change] of cases) {
    const w = payWorld();
    try {
      const r = rig(w);
      const ev = await waiting(w, r);
      change(w, r);
      assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { data: {} });
      await until(() => evs(w, "pay_result").length === 1 && sentOf(r, "pay_done").length === 1, `${code}: the end`);
      assert.deepEqual(evs(w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", text, false]]);
      assert.equal(sentOf(r, "pay_done")[0].body.code, code);
      assert.equal(sentOf(r, "pay_card").length, 0, "no card goes");
      assert.ok(!JSON.stringify([w.events, w.logs]).includes(TEST_CARDS.visa));
    } finally { w.close(); }
  }
});

test("the Mac's pay_done: each code gives its row's result, kept and sent as pay_result with box and travel; Paid with another amount, an unknown result and a code that this side does not know alert; an end before the card is no alert", async () => {
  const rows: [Record<string, unknown>, string, string, boolean][] = [
    [{ state: "paid", code: "paid", value: "SHOP-1001" }, "paid", PAID, false],
    [{ state: "paid", code: "paid_no_number", value: null }, "paid", `Paid: 51.00 USD to ${ORIGIN}, order number not found`, false],
    [{ state: "paid", code: "paid_other_amount", value: "52.00 USD", alert: true }, "paid", "Paid, but the merchant's confirmation shows 52.00 USD", true],
    [{ state: "declined", code: "declined", value: null }, "declined", PAY_TEXT.declined, false],
    [{ state: "unknown", code: "second_step", value: null, alert: true }, "unknown", PAY_TEXT.bankStep, true],
    [{ state: "unknown", code: "unknown", value: null, alert: true }, "unknown", PAY_TEXT.unknown, true],
    [{ state: "stopped", code: "a_newer_code", value: null }, "unknown", PAY_TEXT.unknown, true],
    [{ state: "paid", code: "paid", value: null }, "paid", `Paid: 51.00 USD to ${ORIGIN}, order `, false],
  ];
  for (const [fields, state, text, alert] of rows) {
    const w = payWorld();
    try {
      const r = rig(w);
      const ev = await waiting(w, r);
      pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator");
      await until(() => sentOf(r, "pay_card").length === 1, "the card");
      assert.deepEqual(r.op.done(r.lease!, doneReq(fields)), { data: {} });
      const e = evs(w, "pay_result");
      assert.deepEqual(e.map((x) => [x.id, x.state, x.text, x.alert, x.box, x.travel]), [[REQUEST, state, text, alert, BOX, TRAVEL]], JSON.stringify(fields));
      assert.equal(eventFeature(e[0]), "travel_pay");
      assert.deepEqual(status(w).map((x) => [x.state, x.text]), [[state, text]]);
      assert.equal(JSON.parse(readFileSync(join(w.dir, "state", KEEP_FILE), "utf8")).results[0].alert, alert, "the keep holds the alert");
      assert.equal(sentOf(r, "pay_done").length, 0, "the Mac's own end: no pay_done back");
      // Later changes nothing: a repeat, and the Unknown timer.
      r.op.done(r.lease!, doneReq({ code: "declined", state: "declined", value: null }));
      assert.equal(evs(w, "pay_result").length, 1);
    } finally { w.close(); }
  }
  // Each end before the card (the bound, a cancel, a travel's end...): no alert; the screen goes; nothing is sealed.
  for (const code of ["late_start", "cancelled", "no_answer", "travel_ended", "too_soon", "expired", "protections"]) {
    const w = payWorld();
    try {
      const r = rig(w);
      const ev = await waiting(w, r);
      r.op.done(r.lease!, doneReq({ state: "stopped", code, value: null }));
      assert.deepEqual(evs(w, "pay_result").map((x) => [x.state, x.alert]), [["stopped", false]], code);
      assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { error: APPROVE_TEXT.gone }, code);
      assert.equal(r.seals.length, 0);
      assert.equal(sentOf(r, "pay_done").length, 0, "the Mac ended it: no pay_done back");
    } finally { w.close(); }
  }
  // A result of the Mac that is more than a stop, before any card: no payment, so Unknown with an alert.
  const x = payWorld();
  try {
    const r = rig(x);
    await waiting(x, r);
    r.op.done(r.lease!, doneReq());
    assert.deepEqual(evs(x, "pay_result").map((e) => [e.state, e.text, e.alert]), [["unknown", PAY_TEXT.unknown, true]]);
  } finally { x.close(); }
  // A pay_done of a request that the origin does not hold changes nothing: no event, no keep; its id stays used.
  const y = payWorld();
  try {
    const r = rig(y);
    await withCard(y);
    assert.deepEqual(r.op.done(r.lease!, doneReq()), { data: {} });
    assert.equal(evs(y, "pay_result").length, 0);
    assert.deepEqual(status(y), []);
    assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} }, "a pay_ask that comes after the pay_done of its request");
    assert.equal(evs(y, "pay_request").length, 0, "shows no screen");
  } finally { y.close(); }
});

test("Unknown: a pay_card sent and no pay_done within 10 minutes of the approval gives pay_result unknown with alert true and the text, kept; a pay_done that comes later changes nothing", async () => {
  const w = payWorld();
  try {
    const r = rig(w, { limits: { approvalMs: 30 } });
    const ev = await waiting(w, r);
    pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator");
    await until(() => evs(w, "pay_result").length === 1, "the Unknown");
    assert.deepEqual(evs(w, "pay_result").map((e) => [e.state, e.text, e.alert, e.box, e.travel]), [["unknown", PAY_TEXT.unknown, true, BOX, TRAVEL]]);
    assert.deepEqual(status(w).map((x) => [x.state, x.text]), [["unknown", PAY_TEXT.unknown]]);
    assert.equal(sentOf(r, "pay_done").length, 0, "the card went: no pay_done of the origin");
    r.op.done(r.lease!, doneReq());
    assert.equal(evs(w, "pay_result").length, 1);
    assert.deepEqual(status(w).map((x) => x.state), ["unknown"]);
    // The timer of the approval runs from the approval, not from the request: no end while it has time.
    const x = payWorld();
    try {
      const q = rig(x, { limits: { approvalMs: 5_000 } });
      const e2 = await waiting(x, q);
      pay(x).approve(e2.id, approvalSeal(x, e2, "approve"), "operator");
      await tick(30);
      assert.equal(evs(x, "pay_result").length, 0);
      q.op.stop();
    } finally { x.close(); }
  } finally { w.close(); }
});

test("the lease's end: a request before its card ends with the travel's text (pay_result, the keep, pay_done to the Mac); one after its card stays while the lease only returns, and stays after the lease is gone until its Unknown timer, where a late pay_done settles it; the service's stop ends each request", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    const ev = await waiting(w, r);
    r.lease = { ...r.lease!, away: false };
    r.op.leaseOver(TRAVEL);
    assert.deepEqual(evs(w, "pay_result").map((e) => [e.state, e.text, e.alert]), [["stopped", PAY_TEXT.travelLeft, false]]);
    await until(() => sentOf(r, "pay_done").length === 1, "pay_done");
    assert.equal(sentOf(r, "pay_done")[0].body.code, "travel_ended");
    assert.deepEqual(pay(w).approve(ev.id, approvalSeal(w, ev, "approve"), "operator"), { error: APPROVE_TEXT.gone });
  } finally { w.close(); }
  const x = payWorld();
  try {
    const r = rig(x);
    const ev = await waiting(x, r);
    pay(x).approve(ev.id, approvalSeal(x, ev, "approve"), "operator");
    await until(() => sentOf(r, "pay_card").length === 1, "the card");
    r.lease = { ...r.lease!, away: false };
    r.op.leaseOver(TRAVEL);
    assert.equal(evs(x, "pay_result").length, 0, "the Mac's act may still run: its pay_done comes");
    r.op.done(r.lease!, doneReq());
    assert.deepEqual(evs(x, "pay_result").map((e) => e.state), ["paid"]);
  } finally { x.close(); }
  const y = payWorld();
  try {
    const r = rig(y);
    const ev = await waiting(y, r);
    pay(y).approve(ev.id, approvalSeal(y, ev, "approve"), "operator");
    await until(() => sentOf(r, "pay_card").length === 1, "the card");
    r.lease = null;
    r.op.leaseOver(TRAVEL);
    assert.equal(evs(y, "pay_result").length, 0, "a request whose card went stays past the lease's end, until its Unknown timer");
    assert.equal(r.op.holdsTravel(TRAVEL), true);
    // A pay_done of it that comes after the lease's end settles it with its own result.
    assert.equal(r.op.lateDone({ ...doneReq(), box: "mac9" }), null, "a pay_done from another box settles nothing");
    assert.deepEqual(r.op.lateDone(doneReq()), { data: {} });
    assert.deepEqual(evs(y, "pay_result").map((e) => [e.state, e.text, e.alert]), [["paid", PAID, false]]);
    assert.equal(r.op.holdsTravel(TRAVEL), false);
    assert.equal(r.op.lateDone(doneReq()), null, "a request that ended is no more held");
  } finally { y.close(); }
  // No pay_done at all after the lease's end: the Unknown timer of the approval ends it.
  const u = payWorld();
  try {
    const r = rig(u, { limits: { approvalMs: 40 } });
    const ev = await waiting(u, r);
    pay(u).approve(ev.id, approvalSeal(u, ev, "approve"), "operator");
    await until(() => sentOf(r, "pay_card").length === 1, "the card");
    r.lease = null;
    r.op.leaseOver(TRAVEL);
    assert.equal(evs(u, "pay_result").length, 0);
    await until(() => evs(u, "pay_result").length === 1, "the Unknown");
    assert.deepEqual(evs(u, "pay_result").map((e) => [e.state, e.text, e.alert]), [["unknown", PAY_TEXT.unknown, true]]);
  } finally { u.close(); }
  for (const [after, state] of [[false, "stopped"], [true, "unknown"]] as const) {
    const z = payWorld();
    try {
      const r = rig(z);
      const ev = await waiting(z, r);
      if (after) { pay(z).approve(ev.id, approvalSeal(z, ev, "approve"), "operator"); await until(() => sentOf(r, "pay_card").length === 1, "the card"); }
      pay(z).stop();
      assert.deepEqual(evs(z, "pay_result").map((e) => e.state), [state]);
      assert.equal(pay(z).waiting(), 0);
    } finally { z.close(); }
  }
});

test("a pay_ask of a request that ended gets {} and then that request's pay_done again (its end), never a second pay_request; a request whose end is not known gets {} only", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    const ev = await waiting(w, r);
    pay(w).approve(ev.id, approvalSeal(w, ev, "refuse"), "operator");
    await until(() => sentOf(r, "pay_done").length === 1, "the first pay_done");
    const first = sentOf(r, "pay_done")[0].body;
    assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} });
    await until(() => sentOf(r, "pay_done").length === 2, "the pay_done again");
    assert.deepEqual(sentOf(r, "pay_done")[1].body, first);
    assert.equal(sentOf(r, "pay_done")[1].box, BOX);
    assert.equal(evs(w, "pay_request").length, 1, "no new pay_request");
    assert.equal(evs(w, "pay_result").length, 1);
  } finally { w.close(); }
  const x = payWorld();
  try {
    const r = rig(x);
    await withCard(x);
    r.op.done(r.lease!, doneReq());
    assert.deepEqual(r.op.ask(r.lease!, askReq()), { data: {} });
    await tick(20);
    assert.equal(sentOf(r, "pay_done").length, 0);
  } finally { x.close(); }
});

test("pay_ask fills the opened card's buffers with zeros also when the order filter throws", async () => {
  const w = payWorld();
  try {
    const r = rig(w);
    await withCard(w);
    const store = w.part.store as any, openCard = store.openCard.bind(store);
    const seen: CardBuffers[] = [];
    store.openCard = (file: string) => { const o = openCard(file); if (!("refused" in o)) seen.push(o.values); return o; };
    const bad = { get lines(): string[] { throw new Error("no order"); }, total: "51.00", currency: "USD" };
    // The copies that the order filter reads (made from the opened values) are buffers of the card too.
    const copies: Buffer[] = [], from = Buffer.from;
    (Buffer as any).from = function (...a: unknown[]) { const out = (from as any).apply(Buffer, a); if (seen[0] && a[0] === seen[0].number) copies.push(out); return out; };
    try { assert.throws(() => r.op.ask(r.lease!, askReq({ order: bad })), /no order/); } finally { Buffer.from = from; }
    assert.equal(seen.length, 1);
    assert.ok(copies.length >= 1);
    for (const b of [...Object.values(seen[0]), ...copies]) assert.ok(b.length > 0 && b.every((x) => x === 0), "a buffer of the card went to zeros");
    assert.equal(evs(w, "pay_request").length, 0);
  } finally { w.close(); }
});
