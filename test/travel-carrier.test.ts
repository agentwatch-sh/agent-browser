// The carrier of the travel (C12, the repo profiles, the travel: "The carrier"): the event travel_send, the op
// travel_sent and the resend's backoff. The daemons and the gateways carry; each wait and resend is the service's.

import { test } from "node:test";
import assert from "node:assert/strict";
import { RESEND_FIRST_MS, RESEND_MAX_MS, SENT_WAIT_MS, TravelCarrier, type Outcome } from "../src/service/travel/carrier.ts";
import { travelEventFits, type Req } from "../src/service/control.ts";

const BY = { kind: "daemon", user: "ann", via: "daemon" } as const;
const TRAVEL = "t-0123456789abcdef";
const PEER = Buffer.alloc(32, 7).toString("base64");
const NOTE = Buffer.from("a stand-in of a sealed key note").toString("base64");
const PART = Buffer.from("a stand-in of a sealed part").toString("base64");
let ids = 0;
const sentReq = (f: Record<string, unknown>): Req => ({ t: "req", id: `q${++ids}`, op: "travel_sent", by: BY, code: null, data: {}, ...f } as Req);

/** A fake clock: sleep resolves when advance passes its time. */
class Time {
  now = 0;
  private waits: { at: number; done: () => void }[] = [];
  readonly slept: number[] = [];
  sleep = (ms: number) => new Promise<void>((done) => { this.slept.push(ms); this.waits.push({ at: this.now + ms, done }); });
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await flush();
      this.waits.sort((a, b) => a.at - b.at);
      const next = this.waits[0];
      if (!next || next.at > end) break;
      this.waits.shift();
      this.now = next.at;
      next.done();
    }
    this.now = end;
    await flush();
  }
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

/** One daemon connection: the events that it got, and its close. */
function daemon(features: string[] = ["travel"]) {
  const events: any[] = [];
  let close!: () => void;
  const closed = new Promise<void>((r) => { close = r; });
  return { events, send: (ev: Record<string, unknown>) => { events.push(ev); }, d: { features, closed }, close };
}

function rig() {
  const time = new Time();
  const logs: string[] = [];
  const c = new TravelCarrier({ log: (l) => logs.push(l), clock: () => time.now, sleep: time.sleep });
  return { c, time, logs };
}

test("a send emits travel_send with send, box, kind and the body only on a connection whose daemon lists travel, after keyGiven", async () => {
  const { c, time } = rig();
  const got: Outcome[] = [];
  void c.send("mac1", "key", { travel: TRAVEL, dir: "out", note: NOTE }).then((o) => got.push(o));
  await flush();
  const old = daemon([]);
  c.connected(old.send, old.d);
  c.keyGiven();
  await flush();
  assert.equal(old.events.length, 0, "a daemon whose hello lacks travel gets no travel_send");
  assert.equal(c.unsupported(), true, "C11's travel_unsupported: the daemon is older");
  old.close();
  await flush();
  const a = daemon();
  c.connected(a.send, a.d);
  await flush();
  assert.equal(c.unsupported(), false);
  assert.equal(a.events.length, 0, "nothing before travel_key on the connection");
  c.keyGiven();
  await flush();
  assert.equal(a.events.length, 1);
  const ev = a.events[0];
  assert.deepEqual(ev, { t: "ev", ev: "travel_send", send: ev.send, box: "mac1", kind: "key", travel: TRAVEL, dir: "out", note: NOTE });
  assert.equal(typeof ev.send, "string");
  assert.ok(travelEventFits(ev), "the event fits C12's row");
  // A later send goes at once, with another send id.
  void c.send("mac1", "ready", { travel: TRAVEL, dir: "out", seal: 1, count: 3 });
  await flush();
  assert.equal(a.events.length, 2);
  assert.notEqual(a.events[1].send, ev.send, "each send is unique on its connection");
  assert.ok(travelEventFits(a.events[1]));
  assert.deepEqual(got, []);
  await time.advance(0);
});

test("travel_sent resolves ok with data and peer_key, refused with code and data, and the other outcomes as they are; each answers {}", async () => {
  const { c } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.keyGiven();
  const start = c.send("mac1", "start", { session: "fix-login" });
  const part = c.send("mac1", "part", { travel: TRAVEL, dir: "out", seal: 2, index: 0 });
  const refused = c.send("mac1", "start", { session: "other" });
  const renew = c.send("mac1", "renew", { travel: TRAVEL, renewal: 1 });
  const gone = c.send("mac1", "gone", { travel: TRAVEL, reason: "end_passed" });
  const imported = c.send("mac1", "imported", { travel: TRAVEL, dir: "back", seal: 1 });
  await flush();
  const [s1, s2, s3, s4, s5, s6] = a.events.map((e) => e.send);
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo", joined: false }, peer_key: PEER })), { data: {} });
  assert.deepEqual(await start, { outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo", joined: false }, peer_key: PEER });
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { travel: TRAVEL, dir: "out", seal: 2, index: 0, count: 4, part: PART } })), { data: {} });
  assert.deepEqual(await part, { outcome: "ok", data: { travel: TRAVEL, dir: "out", seal: 2, index: 0, count: 4, part: PART }, peer_key: null });
  assert.deepEqual(c.sent(sentReq({ send: s3, outcome: "refused", code: "travel_refused", data: { reason: "away", box: "mac2", back_by_ms: 1796727600000 } })), { data: {} });
  assert.deepEqual(await refused, { outcome: "refused", code: "travel_refused", data: { reason: "away", box: "mac2", back_by_ms: 1796727600000 } });
  assert.deepEqual(c.sent(sentReq({ send: s4, outcome: "busy" })), { data: {} });
  assert.deepEqual(await renew, { outcome: "busy" });
  assert.deepEqual(c.sent(sentReq({ send: s5, outcome: "too_old" })), { data: {} });
  assert.deepEqual(await gone, { outcome: "too_old" });
  assert.deepEqual(c.sent(sentReq({ send: s6, outcome: "unreachable" })), { data: {} });
  assert.deepEqual(await imported, { outcome: "unreachable" });
  // A second outcome of a send, and the outcome of a send that the service never made: {} and no change.
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "unreachable" })), { data: {} });
  assert.deepEqual(c.sent(sentReq({ send: "s-999", outcome: "ok" })), { data: {} });
});

test("an ok whose data lacks a field of its kind's answer, a start's ok with no peer_key, or a peer_key on another kind: bad request, and the send still waits", async () => {
  const { c } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.keyGiven();
  let done: Outcome | null = null;
  void c.send("mac1", "start", { session: "fix-login" }).then((o) => { done = o; });
  let doneRenew: Outcome | null = null;
  void c.send("mac1", "renew", { travel: TRAVEL, renewal: 3 }).then((o) => { doneRenew = o; });
  await flush();
  const [s1, s2] = a.events.map((e) => e.send);
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo" }, peer_key: PEER })), { error: "bad request" }, "no joined");
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo", joined: false } })), { error: "bad request" }, "no peer_key");
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { renewal: 3, end: false }, peer_key: PEER })), { error: "bad request" }, "a peer_key on a renew");
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { renewal: 0, end: false } })), { error: "bad request" }, "a renewal below 1");
  await flush();
  assert.equal(done, null);
  assert.equal(doneRenew, null);
  // A field that the service does not know is ignored, and goes to no role.
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { renewal: 3, end: true, more: 1 } })), { data: {} });
  await flush();
  assert.deepEqual(doneRenew, { outcome: "ok", data: { renewal: 3, end: true }, peer_key: null });
});

test("a closed connection: each send with no outcome goes again on the next connection, after its travel_key, with its send id; a send with no outcome in SENT_WAIT_MS gives unreachable", async () => {
  const { c, time } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.keyGiven();
  let done: Outcome | null = null;
  void c.send("mac1", "ready", { travel: TRAVEL, dir: "back", seal: 1, count: 2 }).then((o) => { done = o; });
  await flush();
  assert.equal(a.events.length, 1);
  const id = a.events[0].send;
  a.close();
  await time.advance(10_000);
  assert.equal(done, null, "the send waits for the next connection");
  const b = daemon();
  c.connected(b.send, b.d);
  await flush();
  assert.equal(b.events.length, 0);
  c.keyGiven();
  await flush();
  assert.deepEqual([...b.events], [{ ...a.events[0] }], "the same line again");
  assert.equal(b.events[0].send, id);
  // Its wait counts from that line again: SENT_WAIT_MS after it, unreachable.
  await time.advance(SENT_WAIT_MS - 1);
  assert.equal(done, null);
  await time.advance(1);
  assert.deepEqual(done, { outcome: "unreachable" });
  // A late outcome of that send changes nothing.
  assert.deepEqual(c.sent(sentReq({ send: id, outcome: "ok" })), { data: {} });
  // With no connection at all, a send gives unreachable after the same wait.
  let lone: Outcome | null = null;
  b.close();
  await flush();
  void c.send("mac1", "gone", { travel: TRAVEL, reason: "reboot" }).then((o) => { lone = o; });
  await time.advance(SENT_WAIT_MS);
  assert.deepEqual(lone, { outcome: "unreachable" });
  assert.equal(SENT_WAIT_MS, 50_000, "the daemon's 45 s and 5 s more");
});

test("until(): the waits 5, 10, 20, 40, 60, 60 s; it ends at ok, at refused, at too_old, or when alive() is false", async () => {
  assert.equal(RESEND_FIRST_MS, 5_000);
  assert.equal(RESEND_MAX_MS, 60_000);
  const slept: number[] = [];
  const c = new TravelCarrier({ log: () => {}, sleep: async (ms) => { slept.push(ms); } });
  const seq = (outs: Outcome[]) => { let i = 0; return { f: async () => outs[Math.min(i++, outs.length - 1)], calls: () => i }; };
  const un: Outcome = { outcome: "unreachable" }, busy: Outcome = { outcome: "busy" };
  const ok: Outcome = { outcome: "ok", data: {}, peer_key: null };
  let s = seq([un, busy, un, un, un, un, ok]);
  assert.deepEqual(await c.until(s.f, () => true), ok);
  assert.deepEqual(slept, [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  assert.equal(s.calls(), 7);
  slept.length = 0;
  const refused: Outcome = { outcome: "refused", code: "travel_ended", data: {} };
  s = seq([un, refused]);
  assert.deepEqual(await c.until(s.f, () => true), refused);
  assert.deepEqual(slept, [5_000]);
  slept.length = 0;
  s = seq([busy, { outcome: "too_old" }, ok]);
  assert.deepEqual(await c.until(s.f, () => true), { outcome: "too_old" }, "after too_old it sends that message no more");
  assert.equal(s.calls(), 2);
  slept.length = 0;
  let left = 3;
  s = seq([un]);
  assert.deepEqual(await c.until(s.f, () => left-- > 0), un, "its own deadline");
  assert.ok(s.calls() <= 3);
  slept.length = 0;
  s = seq([un]);
  assert.deepEqual(await c.until(s.f, () => false), un);
  assert.deepEqual(slept, [], "no wait past the deadline");
});

test("the event travel goes only to a daemon whose hello lists travel; no log line holds a body field", async () => {
  const { c, logs } = rig();
  const row = { t: "ev", ev: "travel", travel: TRAVEL, role: "origin", box: "mac1", repo: "owner-repo", state: "away", parts: { done: 0, all: 0 }, back_by_ms: 1796727600000, at: "2026-12-08T10:00:00Z" };
  assert.equal(c.event(row), false, "no connection");
  const old = daemon([]);
  c.connected(old.send, old.d);
  assert.equal(c.event(row), false);
  assert.equal(old.events.length, 0);
  const a = daemon();
  c.connected(a.send, a.d);
  assert.equal(c.event(row), true, "the event travel needs no travel_key first");
  assert.deepEqual([...a.events], [row]);
  c.keyGiven();
  const p = c.send("mac1", "key", { travel: TRAVEL, dir: "back", note: NOTE });
  await flush();
  c.sent(sentReq({ send: a.events[1].send, outcome: "ok", data: {} }));
  await p;
  c.stop();
  for (const l of logs) for (const v of [TRAVEL, NOTE, "mac1", PEER]) assert.ok(!l.includes(v), `no value in the log: ${l}`);
});

test("stop(): each send with no outcome gives unreachable", async () => {
  const { c } = rig();
  const p = c.send("mac1", "gone", { travel: TRAVEL, reason: "switch_off" });
  c.stop();
  assert.deepEqual(await p, { outcome: "unreachable" });
});
