// The payment kinds on the travel's carrier (C12, the travel: "The payment kinds"; the card-through-travel design, 4.3):
// the fields of `pay_ask`, `pay_card` and `pay_done` by the door's shape step, a refusal `pay_refused` with its `reason`, the
// feature `travel_pay` on the service and on the daemon, the routing of each kind to its role, and the carrier's send.
// Fakes only: no Chrome, no key, no card. Every value is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRequest, travelBodyFits, travelEventFits, TRAVEL_BODY, type Answer, type DaemonPeer, type Req } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { isPayKind, orderShapeFits, PAY_BODY, payFieldFits } from "../src/service/pay/wire.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { TravelPart, type TravelRole } from "../src/service/travel/part.ts";

const TRAVEL = "t-0123456789abcdef";
const BY = { kind: "daemon", user: "ann", via: "daemon" } as const;
const ORDER = { lines: ["Zoo entry – adult × 2: 48.00"], total: "51.00", currency: "USD", delivery: { name: "Ann Example", email: "ann@example.com" } };
const ASK = { travel: TRAVEL, request: "00ff00ff00ff00ff", scope: "web-1", origin: "https://shop.example.com", card: "visa-1", amount: "51.00", currency: "USD", description: "Two zoo tickets", order: ORDER };
const CARD = { travel: TRAVEL, request: "00ff00ff00ff00ff", sealed: Buffer.alloc(120, 7).toString("base64") };
const DONE = { travel: TRAVEL, request: "00ff00ff00ff00ff", state: "paid", code: "paid", value: "SHOP-1001", at: "2026-12-09T14:00:00Z", alert: false };
const BODIES: Record<string, Record<string, unknown>> = { pay_ask: ASK, pay_card: CARD, pay_done: DONE };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
let n = 0;
const take = (kind: string, body: Record<string, unknown>, box = "mac1"): Req => ({ t: "req", id: `q${++n}`, op: "travel_take", by: BY, box, kind, ...body } as Req);

test("the kinds' fields are C12's: exactly the body of each kind, in the shape step and in the event travel_send", () => {
  assert.deepEqual(Object.keys(PAY_BODY), ["pay_ask", "pay_card", "pay_done"]);
  for (const kind of Object.keys(BODIES)) {
    assert.equal(isPayKind(kind), true);
    assert.deepEqual([...TRAVEL_BODY[kind as keyof typeof TRAVEL_BODY]], Object.keys(BODIES[kind]), kind);
    assert.equal(travelBodyFits(kind as any, BODIES[kind]), true, kind);
    assert.equal(checkRequest(take(kind, BODIES[kind]), (op) => op === "travel_take"), null, `${kind}: through the door's checks`);
    const ev = { t: "ev", ev: "travel_send", send: "s-0a1b2c3d-1", box: "mac1", kind, ...BODIES[kind] };
    assert.equal(travelEventFits(ev), true, `${kind}: the event`);
    assert.equal(travelEventFits({ ...ev, extra: 1 }), false, `${kind}: no other field`);
    // Each field of the body is needed.
    for (const f of Object.keys(BODIES[kind])) {
      const { [f]: _gone, ...rest } = BODIES[kind];
      assert.equal(travelBodyFits(kind as any, rest), false, `${kind} without ${f}`);
    }
  }
  assert.equal(isPayKind("start"), false);
});

test("the amount of a pay_ask and the total of its order hold at most nine digits before the point", () => {
  for (const amount of ["999999999.99", "123456789"]) assert.ok(payFieldFits("amount", amount) && orderShapeFits({ ...ORDER, total: amount }), amount);
  for (const amount of ["1000000000", "1234567890.5", "9".repeat(200000)]) assert.ok(!payFieldFits("amount", amount) && !orderShapeFits({ ...ORDER, total: amount }), amount.slice(0, 12));
});

test("each field breaks its rule: the request is 16 lowercase hex digits, the card and the scope match the scope pattern, the origin is an origin, the amount and the currency have C11's form, the description has at most 500 characters, the order is a bounded order, sealed is canonical base64 of at most 4096 characters, state and code and value and at and alert have their forms", () => {
  const bad: [string, Record<string, unknown>][] = [
    ["pay_ask", { request: "00FF00ff00ff00ff" }], ["pay_ask", { request: "00ff00ff00ff00f" }], ["pay_ask", { scope: "box/session" }], ["pay_ask", { scope: "" }], ["pay_ask", { card: "no such/name" }],
    ["pay_ask", { origin: "https://shop.example.com/checkout" }], ["pay_ask", { origin: "http://shop.example.com" }], ["pay_ask", { amount: "0.00" }], ["pay_ask", { amount: "5.001" }], ["pay_ask", { amount: "1000000000" }], ["pay_ask", { amount: "1234567890.5" }], ["pay_ask", { amount: "9".repeat(200000) }], ["pay_ask", { currency: "usd" }],
    ["pay_ask", { description: "x".repeat(501) }], ["pay_ask", { description: 5 }],
    ["pay_ask", { order: { ...ORDER, extra: 1 } }], ["pay_ask", { order: { total: "51.00", currency: "USD" } }], ["pay_ask", { order: { ...ORDER, lines: Array(51).fill("a") } }],
    ["pay_ask", { order: { ...ORDER, lines: ["x".repeat(201)] } }], ["pay_ask", { order: { ...ORDER, total: "free" } }], ["pay_ask", { order: { ...ORDER, delivery: {} } }], ["pay_ask", { order: { ...ORDER, delivery: { phone: "1" } } }],
    ["pay_ask", { order: { ...ORDER, delivery: { name: "x".repeat(101) } } }], ["pay_ask", { order: [] }], ["pay_ask", { travel: "t-0123456789ABCDEF" }],
    ["pay_card", { sealed: "" }], ["pay_card", { sealed: "not base64!" }], ["pay_card", { sealed: "QQ" }], ["pay_card", { sealed: Buffer.alloc(3100, 1).toString("base64") }], ["pay_card", { sealed: { text: "x" } }],
    ["pay_done", { state: "waiting" }], ["pay_done", { code: "Paid" }], ["pay_done", { code: "x".repeat(41) }], ["pay_done", { code: "" }], ["pay_done", { value: "x".repeat(65) }], ["pay_done", { value: 5 }],
    ["pay_done", { at: "2026-12-09" }], ["pay_done", { at: "2026-13-09T14:00:00Z" }], ["pay_done", { alert: "false" }],
  ];
  for (const [kind, change] of bad) assert.equal(travelBodyFits(kind as any, { ...BODIES[kind], ...change }), false, `${kind} ${JSON.stringify(change).slice(0, 60)}`);
  const good: [string, Record<string, unknown>][] = [
    ["pay_ask", { order: { lines: [], total: "51.00", currency: "USD" } }], ["pay_ask", { origin: "http://shop.localhost:8080" }], ["pay_ask", { description: "é".repeat(500) }],
    ["pay_card", { sealed: Buffer.alloc(3000, 1).toString("base64") }], ["pay_done", { value: null }], ["pay_done", { code: "paid_other_amount", value: "x".repeat(64) }],
    ["pay_done", { state: "stopped", code: "no_answer", value: null, alert: true }],
  ];
  for (const [kind, change] of good) assert.equal(travelBodyFits(kind as any, { ...BODIES[kind], ...change }), true, `${kind} ${JSON.stringify(change).slice(0, 60)}`);
});

/** A role that records what reached it and answers from `answer`. */
class Role implements TravelRole {
  readonly took: Req[] = [];
  held: string[];
  answer: Answer = { data: {} };
  constructor(held: string[]) { this.held = held; }
  take(req: Req): Answer { this.took.push(req); return this.answer; }
  end(): Answer { return { data: {} }; }
  holds(travel: string): boolean { return this.held.includes(travel); }
  rows() { return []; }
  connected(): void {}
}

async function rig(o: { pay?: boolean; features?: string[] } = {}) {
  const origin = new Role([TRAVEL]), serving = new Role(["t-fedcba9876543210"]);
  const carrier = new TravelCarrier({ log: () => {}, random: () => Buffer.from("0a1b2c3d", "hex") });
  const part = new TravelPart({ key: new TravelKey({}), carrier, origin, serving, feature: true, ...(o.pay === undefined ? {} : { pay: () => o.pay! }), log: () => {} });
  const svc = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part] });
  const peer: DaemonPeer = { features: o.features ?? ["travel", "travel_pay"], closed: new Promise<void>(() => {}) };
  part.onHello(() => {}, peer);
  await svc.handle({ t: "req", id: "bind", op: "travel_key", by: BY, key: null } as Req, peer);
  await flush();
  const through = async (req: Req) => {
    const error = checkRequest(req, (op) => svc.has(op));
    if (error) return { error } as Answer;
    return svc.handle(req, peer);
  };
  return { origin, serving, part, svc, peer, through };
}

test("routing: pay_ask goes to the origin's role, pay_card to the serving box's role, and pay_done to the role that holds the travel; each gets only its row's fields", async () => {
  const r = await rig({ pay: true });
  assert.deepEqual(await r.through(take("pay_ask", ASK)), { data: {} });
  assert.deepEqual(await r.through(take("pay_card", CARD)), { data: {} });
  assert.equal(r.origin.took.length, 1);
  assert.equal(r.serving.took.length, 1);
  assert.deepEqual(Object.keys(r.origin.took[0]).sort(), ["box", "by", "id", "kind", "op", "t", ...Object.keys(ASK)].sort());
  assert.deepEqual(Object.keys(r.serving.took[0]).sort(), ["box", "by", "id", "kind", "op", "t", ...Object.keys(CARD)].sort());
  // pay_done: the origin's role holds TRAVEL, the serving box's role holds the other.
  await r.through(take("pay_done", DONE));
  await r.through(take("pay_done", { ...DONE, travel: "t-fedcba9876543210" }));
  assert.equal(r.origin.took.at(-1)!.kind, "pay_done");
  assert.equal(r.origin.took.at(-1)!.travel, TRAVEL);
  assert.equal(r.serving.took.at(-1)!.kind, "pay_done");
  assert.equal(r.serving.took.at(-1)!.travel, "t-fedcba9876543210");
  assert.equal(r.origin.took.length, 2);
  assert.equal(r.serving.took.length, 2);
});

test("a service whose hello lacks travel_pay, and a daemon whose hello lacks it, answer each payment kind unsupported; no role sees the line", async () => {
  for (const o of [{ pay: false }, {}, { pay: true, features: ["travel"] }]) {
    const r = await rig(o);
    for (const kind of Object.keys(BODIES)) {
      const a = await r.through(take(kind, BODIES[kind]));
      assert.deepEqual(a, { error: "unsupported" }, `${JSON.stringify(o)} ${kind}`);
    }
    assert.equal(r.origin.took.length + r.serving.took.length, 0);
  }
});

test("a refusal pay_refused carries its reason and no other field; a reason that a newer origin gives passes; the answer's data is {}", async () => {
  const r = await rig({ pay: true });
  r.origin.answer = { error: "pay_refused", refusal: { reason: "busy", note: "a stand-in of a free text" } };
  assert.deepEqual(await r.through(take("pay_ask", ASK)), { error: "pay_refused", refusal: { reason: "busy" } });
  r.origin.answer = { error: "pay_refused", refusal: { reason: "newer_reason" } };
  assert.deepEqual(await r.through(take("pay_ask", ASK)), { error: "pay_refused", refusal: { reason: "newer_reason" } });
  r.origin.answer = { data: { card: "4242424242424242" } };
  assert.deepEqual(await r.through(take("pay_ask", ASK)), { data: {} }, "no value of a role reaches the line");
  r.origin.answer = { error: "travel_unknown", refusal: {} };
  assert.deepEqual(await r.through(take("pay_ask", ASK)), { error: "travel_unknown", refusal: {} });
});

test("the carrier: a payment kind goes out as travel_send on a connection whose daemon lists travel_pay, and is refused as unsupported (no event) on one that lists only travel; travel_sent gives the kind's answer", async () => {
  const sends: any[] = [];
  const plain = new TravelCarrier({ log: () => {}, random: () => Buffer.from("0a1b2c3d", "hex") });
  const conn = (features: string[]) => { const events: any[] = []; return { events, send: (ev: Record<string, unknown>) => { events.push(ev); }, d: { features, closed: new Promise<void>(() => {}) } as DaemonPeer }; };
  const old = conn(["travel"]);
  plain.connected(old.send, old.d); plain.bind(old.d); plain.keyGiven();
  const refused = await plain.send("mac1", "pay_ask", ASK);
  assert.deepEqual(refused, { outcome: "refused", code: "unsupported", data: {} });
  assert.equal(old.events.length, 0, "no payment kind to a daemon without travel_pay");
  // Another kind still goes there.
  void plain.send("mac1", "renew", { travel: TRAVEL, renewal: 1 });
  await flush();
  assert.equal(old.events.length, 1);
  const c = new TravelCarrier({ log: () => {}, random: () => Buffer.from("0a1b2c3d", "hex") });
  const now = conn(["travel", "travel_pay"]);
  c.connected(now.send, now.d); c.bind(now.d); c.keyGiven();
  const got: any[] = [];
  for (const kind of Object.keys(BODIES)) void c.send("mac1", kind as any, { ...BODIES[kind], stray: "no" }).then((o) => got.push(o));
  await flush();
  assert.equal(now.events.length, 3);
  for (const ev of now.events) {
    assert.equal(travelEventFits(ev), true, ev.kind);
    assert.deepEqual({ ...ev, send: "x" }, { t: "ev", ev: "travel_send", send: "x", box: "mac1", kind: ev.kind, ...BODIES[ev.kind] }, "only the kind's body fields go out");
    sends.push(ev.send);
  }
  // travel_sent: ok with data {} for each; a refusal pay_refused keeps its reason.
  const reqOf = (f: Record<string, unknown>) => ({ t: "req", id: `s${++n}`, op: "travel_sent", by: BY, code: null, data: {}, ...f } as Req);
  assert.deepEqual(c.sent(reqOf({ send: sends[0], outcome: "refused", code: "pay_refused", data: { reason: "no_card", stray: "x" } })), { data: {} });
  assert.deepEqual(c.sent(reqOf({ send: sends[1], outcome: "ok", data: {} })), { data: {} });
  assert.deepEqual(c.sent(reqOf({ send: sends[2], outcome: "ok", data: { stray: 1 } })), { data: {} });
  await flush();
  assert.deepEqual(got.map((o) => o.outcome), ["refused", "ok", "ok"]);
  assert.deepEqual(got[0], { outcome: "refused", code: "pay_refused", data: { reason: "no_card" } });
  assert.deepEqual(got[2].data, {}, "an answer's fields are the row's: none");
});

test("the carrier tells how long its binding has been lost: null while a connection is bound, the time since the loss after the connection closes or a bind to none", async () => {
  let t = 1_000;
  const c = new TravelCarrier({ log: () => {}, clock: () => t, random: () => Buffer.from("0a1b2c3d", "hex") });
  let close!: () => void;
  const d: DaemonPeer = { features: ["travel", "travel_pay"], closed: new Promise<void>((r) => { close = r; }) };
  c.connected(() => {}, d);
  c.bind(d);
  t += 5_000;
  assert.equal(c.unboundFor(), null);
  t += 1_000;
  close();
  await flush();
  t += 70_000;
  assert.equal(c.unboundFor(), 70_000);
  c.connected(() => {}, { features: ["travel"], closed: new Promise<void>(() => {}) } as DaemonPeer);
  const e = { features: ["travel"], closed: new Promise<void>(() => {}) } as DaemonPeer;
  c.connected(() => {}, e);
  c.bind(e);
  assert.equal(c.unboundFor(), null);
  c.bind(undefined);
  t += 3_000;
  assert.equal(c.unboundFor(), 3_000);
});
