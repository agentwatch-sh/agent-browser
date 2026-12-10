// The serving Mac's card source over the carrier (src/service/travel/card-source.ts; C12, the travel: "The payment kinds"; C11,
// the origin's refusals; the card-through-travel design, 4.3 steps 4, 9 and 11): `pay_ask` and the mapping of the origin's
// answer, the card's wait, the open of `pay_card`, the origin's own `pay_done`, and the Mac's one `pay_done`. A fake carrier and
// a fake serving side; no key, no network. The card is the published test number 4242424242424242.

import { test } from "node:test";
import assert from "node:assert/strict";
import { orderHash } from "../src/service/pay/order.ts";
import { askRefusalText, PAY_TEXT } from "../src/service/pay/texts.ts";
import { TRAVEL_PAY_LIMITS, type TravelCard, type TravelPayAsk } from "../src/service/pay/travel.ts";
import type { CardBuffers } from "../src/service/pay/request.ts";
import { CarrierCards } from "../src/service/travel/card-source.ts";
import type { Outcome } from "../src/service/travel/carrier.ts";
import { TEST_CARD_VALUES, TEST_CARDS } from "./pay-test-cards.ts";

const TRAVEL = "t-a0b1c2d3e4f5a6b7";
const ORIGIN_BOX = "linux1";
const ASK: TravelPayAsk = {
  travel: TRAVEL, request: "00ff00ff00ff00ff", scope: "web-1", origin: "https://shop.example.com", card: "visa-1", amount: "51.00", currency: "USD", description: "Two zoo tickets",
  order: { lines: ["Zoo entry – adult × 2: 48.00", `Ticket ${TEST_CARDS.visa}`], total: "51.00", currency: "USD", delivery: { name: "Ann Example", email: "ann@example.com" } },
};
const OK: Outcome = { outcome: "ok", data: {}, peer_key: null };
const settle = () => new Promise((r) => setImmediate(r));
async function until(f: () => boolean, what: string, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error(`timeout: ${what}`); await new Promise((r) => setTimeout(r, 2)); }
}
const card = (): CardBuffers => ({ holder: Buffer.from(TEST_CARD_VALUES.holder), number: Buffer.from(TEST_CARDS.visa), expiry: Buffer.from(TEST_CARD_VALUES.expiry), csc: Buffer.from(TEST_CARD_VALUES.csc), postal: Buffer.from(TEST_CARD_VALUES.postal) });
const zeros = (c: CardBuffers) => [c.holder, c.number, c.expiry, c.csc, c.postal].every((b) => b.length > 0 && b.every((x) => x === 0));

function rig(o: { sends?: (kind: string, body: Record<string, unknown>) => Outcome | Promise<Outcome>; origin?: string | null; askMs?: number; limits?: Record<string, number>; left?: number | null } = {}) {
  const w = {
    sent: [] as { box: string; kind: string; body: Record<string, any> }[],
    lefts: [] as number[],
    expected: [] as any[], forgotten: [] as string[], opens: [] as { travel: string; request: string; sealed: string }[],
    logs: [] as string[],
    /** What the serving side's open gives for the next `pay_card`. */
    opens_to: null as null | { card: CardBuffers } | { end: string },
    order: [] as string[],
    /** The ms that the carrier's binding is lost for (null: bound). */
    unbound: null as number | null,
    source: null as unknown as CarrierCards,
  };
  const answer = o.sends ?? (() => OK);
  w.source = new CarrierCards({
    carrier: {
      send: async (box, kind, body) => { w.sent.push({ box, kind, body: structuredClone(body) }); w.order.push(`send ${kind}`); return answer(kind, body); },
      until: async (f, left) => { w.lefts.push(left); let r = await f(); for (let i = 0; i < 3 && (r.outcome === "unreachable" || r.outcome === "busy"); i++) r = await f(); return r; },
      unboundFor: () => w.unbound,
    },
    serving: {
      originOf: (travel) => (travel === TRAVEL ? (o.origin === undefined ? ORIGIN_BOX : o.origin) : null),
      expectCard: (x) => { w.expected.push(x); w.order.push("expect"); },
      forgetCard: (travel, request) => { w.forgotten.push(`${travel}/${request}`); },
      openCard: (travel, request, sealed) => { w.opens.push({ travel, request, sealed }); const r = w.opens_to; w.opens_to = null; return r; },
      ...(o.left !== undefined ? { leftMs: () => o.left! } : {}),
    },
    log: (l) => w.logs.push(l),
    ...(o.askMs !== undefined || o.limits ? { limits: { ...(o.askMs !== undefined ? { askMs: o.askMs } : {}), ...o.limits } } : {}),
  });
  return w;
}
/** The card's wait after the origin's {} (boxed: a promise that is returned from an async function would be awaited). */
const waitOf = async (r: Promise<any>): Promise<{ wait: Promise<TravelCard> }> => { const a = await r; assert.ok("accepted" in a, JSON.stringify(a)); return { wait: a.card }; };

test("ask: pay_ask goes to the origin's box with exactly C12's fields (the scope as given, the order as read, no filter), within the shorter of 60 s and the bound; the origin's {} gives the card's wait, and expectCard comes after the {} with the Mac's own request and the hash of the unfiltered order", async () => {
  const w = rig();
  const ac = new AbortController();
  // The Mac's scope is `<box>/<session>`: the line carries the session's own name on the origin.
  const got = await w.source.ask({ ...ASK, scope: "linux1/web-1" }, ac.signal);
  assert.ok("accepted" in got);
  assert.deepEqual(w.sent.map((s) => [s.box, s.kind]), [[ORIGIN_BOX, "pay_ask"]]);
  assert.deepEqual(w.sent[0].body, { travel: TRAVEL, request: ASK.request, scope: "web-1", origin: ASK.origin, card: "visa-1", amount: "51.00", currency: "USD", description: "Two zoo tickets", order: ASK.order });
  assert.deepEqual(w.lefts, [TRAVEL_PAY_LIMITS.askMs]);
  assert.deepEqual(w.order, ["send pay_ask", "expect"], "the wait is expected after the origin's {}");
  assert.deepEqual(w.expected, [{ travel: TRAVEL, request: ASK.request, origin: ASK.origin, amount: "51.00", currency: "USD", card: "visa-1", order: orderHash(ASK.order) }]);
  assert.equal(w.expected[0].order, orderHash(ASK.order), "the hash of the order with the digits in it: the Mac holds no card, so no filter");
  const text = JSON.stringify([w.sent, w.expected, w.logs]);
  assert.ok(!text.includes(TEST_CARD_VALUES.holder) && !text.includes(TEST_CARD_VALUES.csc), "no card value");
  ac.abort();
  assert.equal(rig({ askMs: 5 }).lefts.length, 0);
  const short = rig({ askMs: 5 });
  await short.source.ask(ASK, new AbortController().signal);
  assert.deepEqual(short.lefts, [5]);
});

test("the origin's answer: each reason of pay_refused, the carrier's refused and too_old, and a code of the carrier's own, ends the request with C11's text and no card's wait; the origin holds no request then, so the Mac sends no pay_done", async () => {
  const reasons: [string, string][] = [
    ["lease", PAY_TEXT.travelLeft], ["no_pay_key", PAY_TEXT.travelRestarted], ["session_gone", PAY_TEXT.sessionGone], ["locked", PAY_TEXT.locked], ["no_card", PAY_TEXT.noCard("visa-1")],
    ["card_unopened", PAY_TEXT.cardCannotOpen], ["busy", PAY_TEXT.travelBusy], ["a_newer_reason", PAY_TEXT.originRefused], ["", PAY_TEXT.originRefused],
  ];
  for (const [reason, text] of reasons) {
    const w = rig({ sends: () => ({ outcome: "refused", code: "pay_refused", data: { reason } }) });
    assert.deepEqual(await w.source.ask(ASK, new AbortController().signal), { end: text }, reason);
    assert.equal(w.expected.length, 0, `${reason}: no wait`);
  }
  const carrier: [Outcome, string][] = [
    [{ outcome: "refused", code: "unsupported", data: {} }, PAY_TEXT.noTravelPay],
    [{ outcome: "refused", code: "travel_unknown", data: {} }, PAY_TEXT.travelLeft],
    [{ outcome: "refused", code: "travel_ended", data: {} }, PAY_TEXT.travelLeft],
    [{ outcome: "refused", code: "bad request", data: {} }, PAY_TEXT.originRefused],
    [{ outcome: "too_old" }, PAY_TEXT.originTooOld],
  ];
  for (const [outcome, text] of carrier) {
    const w = rig({ sends: () => outcome });
    assert.deepEqual(await w.source.ask(ASK, new AbortController().signal), { end: text }, JSON.stringify(outcome));
    assert.equal(askRefusalText(outcome.outcome === "refused" ? outcome.code : "too_old", "visa-1"), text);
  }
  // The travel is gone from the serving side: no ask goes.
  const gone = rig({ origin: null });
  assert.deepEqual(await gone.source.ask(ASK, new AbortController().signal), { end: PAY_TEXT.travelLeft });
  assert.equal(gone.sent.length, 0);
});

test("an origin that does not answer (unreachable or busy until the wait ends) throws: the request ends by its own text and the Mac's pay_done goes, as the origin may hold the request", async () => {
  for (const outcome of ["unreachable", "busy"] as const) {
    const w = rig({ sends: (kind) => (kind === "pay_done" ? OK : { outcome }) });
    const ac = new AbortController();
    await assert.rejects(w.source.ask(ASK, ac.signal), /did not answer/);
    assert.equal(w.sent.length, 4, "the carrier's rules resend the pay_ask");
    // The request's end: abort, then its one pay_done in the same turn (TravelPay.end).
    ac.abort();
    w.source.done({ travel: TRAVEL, request: ASK.request, state: "stopped", code: "no_answer", value: null, at: "2026-12-09T14:00:00Z", alert: false });
    await settle();
    const done = w.sent.filter((s) => s.kind === "pay_done");
    assert.equal(done.length, 1);
    assert.equal(done[0].box, ORIGIN_BOX);
  }
});

test("pay_card: the open is the serving side's with the request's own travel, request and sealed bytes; a card that opens ends the wait with the card, and a second pay_card of the request changes nothing", async () => {
  const w = rig();
  const { wait } = await waitOf(w.source.ask(ASK, new AbortController().signal));
  const c = card();
  w.opens_to = { card: c };
  w.source.card(TRAVEL, ASK.request, "c2VhbGVk");
  assert.deepEqual(w.opens, [{ travel: TRAVEL, request: ASK.request, sealed: "c2VhbGVk" }]);
  assert.deepEqual(await wait, { card: c });
  w.source.card(TRAVEL, ASK.request, "c2VhbGVk");
  assert.equal(w.opens.length, 2);
  assert.equal(zeros(c), false, "a repeat touches no buffer");
});

test("pay_card that does not open (another request's or other values': the serving side's mismatch) ends the wait with the end's text, and the Mac sends its own pay_done (no byOrigin)", async () => {
  const w = rig();
  const { wait } = await waitOf(w.source.ask(ASK, new AbortController().signal));
  w.opens_to = { end: PAY_TEXT.mismatch };
  w.source.card(TRAVEL, ASK.request, "YmFk");
  const end = await wait;
  assert.deepEqual(end, { end: PAY_TEXT.mismatch });
  assert.ok(!("byOrigin" in end));
});

test("a pay_card for a request that ended (its wait aborted) opens nothing the request can use: a card that the serving side opened goes to zeros; a pay_card for no request at all changes nothing", async () => {
  const w = rig();
  const ac = new AbortController();
  const { wait } = await waitOf(w.source.ask(ASK, ac.signal));
  ac.abort();
  assert.deepEqual(await wait, { end: "" });
  assert.deepEqual(w.forgotten, [`${TRAVEL}/${ASK.request}`], "forgetCard at the request's end");
  const c = card();
  w.opens_to = { card: c };
  w.source.card(TRAVEL, ASK.request, "c2VhbGVk");
  assert.equal(zeros(c), true, "the card that opened with no wait is zeroed");
  w.source.card(TRAVEL, "ffffffffffffffff", "c2VhbGVk");
});

test("the origin's own pay_done (the operator's refusal, the expiry, a seal that does not match, a locked store, the lease's end) ends the wait with its row's text, with no pay_done of the Mac; a code that this side does not know is an unknown result", async () => {
  const rows: [string, string][] = [["refused", PAY_TEXT.refused], ["expired", PAY_TEXT.expired], ["mismatch", PAY_TEXT.mismatch], ["locked", PAY_TEXT.lockedBefore], ["travel_ended", PAY_TEXT.travelLeft]];
  for (const [code, text] of rows) {
    const w = rig();
    const { wait } = await waitOf(w.source.ask(ASK, new AbortController().signal));
    w.source.originDone(TRAVEL, ASK.request, code, null);
    assert.deepEqual(await wait, { end: text, byOrigin: true }, code);
    assert.deepEqual(w.forgotten, [`${TRAVEL}/${ASK.request}`], `${code}: the expected card is forgotten`);
  }
  const w = rig();
  const { wait } = await waitOf(w.source.ask(ASK, new AbortController().signal));
  w.source.originDone(TRAVEL, ASK.request, "a_newer_code", null);
  assert.deepEqual(await wait, { end: PAY_TEXT.unknown, byOrigin: true, state: "unknown" });
  // A request with no wait: nothing.
  w.source.originDone(TRAVEL, "ffffffffffffffff", "refused", null);
  w.source.originDone(TRAVEL, ASK.request, "refused", null);
});

test("done: the Mac's pay_done goes to the origin's box with exactly its seven fields, resent by the carrier's rules for 11 minutes; a request that never went out sends none; a failure leaves one log line with no value", async () => {
  const w = rig();
  const ac = new AbortController();
  await waitOf(w.source.ask(ASK, ac.signal));
  const d = { travel: TRAVEL, request: ASK.request, state: "paid" as const, code: "paid", value: "SHOP-1001", at: "2026-12-09T14:00:00Z", alert: false };
  ac.abort();
  w.source.done(d);
  await settle();
  const sent = w.sent.filter((s) => s.kind === "pay_done");
  assert.deepEqual(sent, [{ box: ORIGIN_BOX, kind: "pay_done", body: d }]);
  assert.deepEqual(w.lefts.at(-1), 11 * 60_000);
  w.source.done({ ...d, request: "ffffffffffffffff" });
  await settle();
  assert.equal(w.sent.filter((s) => s.kind === "pay_done").length, 1);
  assert.equal(w.logs.length, 1);
  assert.ok(!/SHOP-1001|4242/.test(w.logs[0]));
  // A pay_done that the carrier cannot deliver.
  const f = rig({ sends: (kind) => (kind === "pay_done" ? { outcome: "unreachable" } : OK) });
  const ac2 = new AbortController();
  await waitOf(f.source.ask(ASK, ac2.signal));
  ac2.abort();
  f.source.done(d);
  await settle();
  assert.equal(f.logs.length, 1);
  assert.match(f.logs[0], /did not reach the origin \(unreachable\)/);
  assert.ok(!f.logs[0].includes("SHOP-1001"));
});

test("an abort during the ask stops its resends: the carrier's next try sends nothing, and the ask ends with no answer", async () => {
  let calls = 0;
  const w = rig({ sends: () => { calls++; return { outcome: "unreachable" }; } });
  const ac = new AbortController();
  const p = w.source.ask(ASK, ac.signal);
  ac.abort();
  const got = await p.catch((e) => e);
  assert.ok(!(got && "accepted" in got));
  assert.ok(calls <= 1, `a send after the abort: ${calls}`);
  assert.equal(w.expected.length, 0);
});

test("a lost binding during the wait for pay_card: the wait ends with the origin-does-not-answer text once the loss lasts the grace; a binding that comes back first changes nothing; the Mac's pay_done follows", async () => {
  const w = rig({ limits: { graceMs: 50, watchMs: 5 } });
  const ac = new AbortController();
  const { wait } = await waitOf(w.source.ask(ASK, ac.signal));
  let result: TravelCard | null = null;
  void wait.then((c) => { result = c; });
  w.unbound = 20;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(result, null, "a loss shorter than the grace");
  w.unbound = null;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(result, null, "the binding came back");
  w.unbound = 60;
  await until(() => result !== null, "the wait's end");
  assert.deepEqual(result, { end: PAY_TEXT.originSilent });
  assert.deepEqual(w.forgotten, [`${TRAVEL}/${ASK.request}`], "the serving side forgets the wait");
  // The request's own end then sends the Mac's pay_done, as for any end after pay_ask went.
  ac.abort();
  w.source.done({ travel: TRAVEL, request: ASK.request, state: "stopped", code: "no_answer", value: null, at: "2026-12-09T14:00:00Z", alert: false });
  await settle();
  assert.deepEqual(w.sent.filter((s) => s.kind === "pay_done").map((s) => [s.body.state, s.body.code]), [["stopped", "no_answer"]]);
});

test("done returns a promise that settles when the origin answers, or at the latest start of the way back (the travel's end less 5 minutes), or at once when the travel is gone; the send itself goes on", async () => {
  const d = { travel: TRAVEL, request: ASK.request, state: "paid" as const, code: "paid", value: "SHOP-1001", at: "2026-12-09T14:00:00Z", alert: false };
  const a = rig({ left: 20 * 60_000 });
  const ac = new AbortController();
  await waitOf(a.source.ask(ASK, ac.signal));
  ac.abort();
  const settled = a.source.done(d);
  assert.ok(settled instanceof Promise);
  await settled;
  assert.equal(a.sent.filter((s) => s.kind === "pay_done").length, 1, "the origin answered");
  // The origin does not answer: the promise ends with the way back's latest start, the send is still resent.
  let release!: (o: Outcome) => void;
  const b = rig({ left: 5 * 60_000 + 30, sends: (kind) => (kind === "pay_done" ? new Promise<Outcome>((r) => { release = r; }) : OK) });
  const bc = new AbortController();
  await waitOf(b.source.ask(ASK, bc.signal));
  bc.abort();
  const t0 = Date.now();
  await b.source.done(d);
  assert.ok(Date.now() - t0 >= 25 && Date.now() - t0 < 2000, "ended at the deadline, not at the answer");
  release(OK);
  // A travel that is gone: no wait.
  const c = rig({ left: null, sends: (kind) => (kind === "pay_done" ? new Promise<Outcome>(() => {}) : OK) });
  const cc = new AbortController();
  await waitOf(c.source.ask(ASK, cc.signal));
  cc.abort();
  await c.source.done(d);
});
