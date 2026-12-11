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

const RUN = Buffer.from("0a1b2c3d", "hex");
function rig() {
  const time = new Time();
  const logs: string[] = [];
  const c = new TravelCarrier({ log: (l) => logs.push(l), clock: () => time.now, sleep: time.sleep, random: () => Buffer.from(RUN) });
  return { c, time, logs };
}

test("a send emits travel_send with send, box, kind and the body only on a connection whose daemon lists travel, after keyGiven", async () => {
  const { c, time } = rig();
  const got: Outcome[] = [];
  void c.send("mac1", "key", { travel: TRAVEL, dir: "out", note: NOTE }).then((o) => got.push(o));
  await flush();
  const old = daemon([]);
  c.connected(old.send, old.d);
  c.bind(old.d); c.keyGiven();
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
  c.bind(a.d); c.keyGiven();
  await flush();
  assert.equal(a.events.length, 1);
  const ev = a.events[0];
  assert.deepEqual(ev, { t: "ev", ev: "travel_send", send: "s-0a1b2c3d-1", box: "mac1", kind: "key", travel: TRAVEL, dir: "out", note: NOTE });
  assert.ok(travelEventFits(ev), "the event fits C12's row");
  // A later send goes at once, with another send id.
  void c.send("mac1", "ready", { travel: TRAVEL, dir: "out", seal: 1, count: 3 });
  await flush();
  assert.equal(a.events.length, 2);
  assert.equal(a.events[1].send, "s-0a1b2c3d-2", "each send is unique on its connection");
  assert.ok(travelEventFits(a.events[1]));
  assert.deepEqual(got, []);
  await time.advance(0);
});

test("travel_sent resolves ok with data and peer_key, refused with code and data, and the other outcomes as they are; each answers {}", async () => {
  const { c } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.bind(a.d); c.keyGiven();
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

test("an ok whose data lacks a field of its kind's answer, or a start's ok with no peer_key: bad request, and the send still waits; a peer_key or another field outside the row is ignored", async () => {
  const { c } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.bind(a.d); c.keyGiven();
  let done: Outcome | null = null;
  void c.send("mac1", "start", { session: "fix-login" }).then((o) => { done = o; });
  let doneRenew: Outcome | null = null;
  void c.send("mac1", "renew", { travel: TRAVEL, renewal: 3 }).then((o) => { doneRenew = o; });
  await flush();
  const [s1, s2] = a.events.map((e) => e.send);
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo" }, peer_key: PEER })), { error: "bad request" }, "no joined");
  assert.deepEqual(c.sent(sentReq({ send: s1, outcome: "ok", data: { travel: TRAVEL, repo: "owner-repo", joined: false } })), { error: "bad request" }, "no peer_key");
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { renewal: 0, end: false } })), { error: "bad request" }, "a renewal below 1");
  await flush();
  assert.equal(done, null);
  assert.equal(doneRenew, null);
  // C12: the shape step checks no field outside its row, and a side ignores a field that it does not know.
  assert.deepEqual(c.sent(sentReq({ send: s2, outcome: "ok", data: { renewal: 3, end: true, more: 1 }, peer_key: PEER })), { data: {} });
  await flush();
  assert.deepEqual(doneRenew, { outcome: "ok", data: { renewal: 3, end: true }, peer_key: null });
});

test("a closed connection: each send with no outcome goes again on the next connection, after its travel_key, with its send id; a send with no outcome in SENT_WAIT_MS gives unreachable", async () => {
  const { c, time } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.bind(a.d); c.keyGiven();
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
  c.bind(b.d); c.keyGiven();
  await flush();
  assert.deepEqual([...b.events], [{ ...a.events[0] }], "the same line again");
  assert.equal(b.events[0].send, id);
  c.bind(b.d); c.keyGiven();
  await flush();
  assert.equal(b.events.length, 1, "a second travel_key on the same connection sends it no more");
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

test("until(): the waits 5, 10, 20, 40, 60, 60 s; it ends at ok, at refused, at too_old, or at its deadline, which caps each wait", async () => {
  assert.equal(RESEND_FIRST_MS, 5_000);
  assert.equal(RESEND_MAX_MS, 60_000);
  const un: Outcome = { outcome: "unreachable" }, busy: Outcome = { outcome: "busy" };
  const ok: Outcome = { outcome: "ok", data: {}, peer_key: null };
  const refused: Outcome = { outcome: "refused", code: "travel_ended", data: {} };
  /** The times of each call of f, and until's outcome, after `ms` of the fake clock. */
  async function run(outs: Outcome[], left: number, ms: number) {
    const time = new Time();
    const c = new TravelCarrier({ log: () => {}, clock: () => time.now, sleep: time.sleep });
    const calls: number[] = [];
    let i = 0;
    let got: Outcome | null = null;
    void c.until(() => { calls.push(time.now); return Promise.resolve(outs[Math.min(i++, outs.length - 1)]); }, left).then((o) => { got = o; });
    await time.advance(ms);
    return { calls, got: got as Outcome | null };
  }
  const gaps = (xs: number[]) => xs.slice(1).map((x, k) => x - xs[k]);
  let r = await run([un, busy, un, un, un, un, ok], 3_600_000, 300_000);
  assert.deepEqual(r.got, ok);
  assert.deepEqual(gaps(r.calls), [5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  r = await run([un, refused], 3_600_000, 60_000);
  assert.deepEqual(r.got, refused);
  assert.deepEqual(r.calls, [0, 5_000]);
  r = await run([busy, { outcome: "too_old" }, ok], 3_600_000, 60_000);
  assert.deepEqual(r.got, { outcome: "too_old" }, "after too_old it sends that message no more");
  assert.equal(r.calls.length, 2);
  // The deadline 12 s from now: the waits 5 s and 7 s, and no call at or past it.
  r = await run([un], 12_000, 11_999);
  assert.equal(r.got, null);
  r = await run([un], 12_000, 12_000);
  assert.deepEqual(r.got, un);
  assert.deepEqual(r.calls, [0, 5_000]);
  r = await run([ok], 0, 0);
  assert.deepEqual(r.got, un, "a deadline that passed: no call");
  assert.deepEqual(r.calls, []);
});

test("until(): a call that gives no outcome by the deadline ends at the deadline as unreachable", async () => {
  const time = new Time();
  const c = new TravelCarrier({ log: () => {}, clock: () => time.now, sleep: time.sleep });
  let got: Outcome | null = null;
  void c.until(() => new Promise<Outcome>(() => {}), 3_000).then((o) => { got = o; });
  await time.advance(2_999);
  assert.equal(got, null);
  await time.advance(1);
  assert.deepEqual(got, { outcome: "unreachable" });
});

test("a send id is s-, 8 lowercase hex digits of the run (from crypto at the carrier's start), - and its number: a restarted service's s-1 is another id", () => {
  const ids = [new TravelCarrier({ log: () => {} }), new TravelCarrier({ log: () => {} })].map((c) => {
    const a = daemon();
    c.connected(a.send, a.d);
    c.bind(a.d); c.keyGiven();
    void c.send("mac1", "gone", { travel: TRAVEL, reason: "reboot" });
    c.stop();
    return a.events[0].send as string;
  });
  for (const id of ids) assert.match(id, /^s-[0-9a-f]{8}-1$/);
  assert.notEqual(ids[0], ids[1], "another run part");
});

test("the connection that got travel_key carries: sends go only there, also while another connection that lists travel is open; when it closes a send waits, and after another connection's travel_key the waiting sends go there once; unsupported() only when no open connection lists travel", async () => {
  const { c } = rig();
  const a = daemon();
  const b = daemon();
  const old = daemon([]);
  c.connected(a.send, a.d);
  c.connected(b.send, b.d);
  c.bind(a.d); c.keyGiven();
  c.connected(old.send, old.d);
  assert.equal(c.isBound(a.d), true);
  assert.equal(c.isBound(b.d), false, "a connection with no travel_key");
  assert.equal(c.unsupported(), false, "an open connection lists travel");
  void c.send("mac1", "gone", { travel: TRAVEL, reason: "reboot" });
  await flush();
  assert.deepEqual([a.events.length, b.events.length, old.events.length], [1, 0, 0], "only on the connection that got the key");
  a.close();
  await flush();
  assert.equal(c.isBound(a.d), false);
  void c.send("mac1", "gone", { travel: TRAVEL, reason: "end_passed" });
  await flush();
  assert.equal(b.events.length, 0, "a send waits for the next travel_key");
  c.bind(b.d); c.keyGiven();
  await flush();
  assert.deepEqual(b.events.map((e) => e.reason), ["reboot", "end_passed"], "each waiting send once");
  c.bind(b.d); c.keyGiven();
  await flush();
  assert.equal(b.events.length, 2, "a second travel_key there sends none again");
  b.close();
  await flush();
  assert.equal(c.unsupported(), true, "only the older daemon is open");
  old.close();
  await flush();
  assert.equal(c.unsupported(), false, "no open connection");
});

test("the wait of a send counts on a monotonic clock: a wall clock that steps back an hour does not stretch it", async () => {
  const slept: number[] = [];
  let wake!: () => void;
  const wall = Date.now;
  let wallNow = wall();
  Date.now = () => wallNow;
  const c = new TravelCarrier({ log: () => {}, sleep: (ms) => { slept.push(ms); return new Promise<void>((r) => { wake = r; }); } });
  try {
    void c.send("mac1", "gone", { travel: TRAVEL, reason: "reboot" });
    wallNow -= 3_600_000;
    wake();
    await flush();
    assert.equal(slept.length, 2);
    assert.ok(slept[1] <= SENT_WAIT_MS, `the second wait: ${slept[1]} ms`);
  } finally { Date.now = wall; c.stop(); }
});

test("only the kind's body fields go out, and a body's key never replaces t, ev, send, box or kind", async () => {
  const { c } = rig();
  const a = daemon();
  c.connected(a.send, a.d);
  c.bind(a.d); c.keyGiven();
  void c.send("mac1", "end", { travel: TRAVEL, mode: "drop", reason: "too_large", mib: 70, t: "res", ev: "travel", send: "s-x", box: "mac9", kind: "start", secret: "never on the line" });
  void c.send("mac1", "end", { travel: TRAVEL, mode: "back", reason: "take_back", mib: 70 });
  await flush();
  assert.deepEqual([...a.events], [
    { t: "ev", ev: "travel_send", send: "s-0a1b2c3d-1", box: "mac1", kind: "end", travel: TRAVEL, mode: "drop", reason: "too_large", mib: 70 },
    { t: "ev", ev: "travel_send", send: "s-0a1b2c3d-2", box: "mac1", kind: "end", travel: TRAVEL, mode: "back", reason: "take_back" },
  ]);
  for (const ev of a.events) assert.ok(travelEventFits(ev));
  c.stop();
});

test("the event travel goes only on the connection that got travel_key, to a daemon whose hello lists travel; no log line holds a body field", async () => {
  const { c, logs } = rig();
  const row = { t: "ev", ev: "travel", travel: TRAVEL, role: "origin", box: "mac1", repo: "owner-repo", state: "away", parts: { done: 0, all: 0 }, back_by_ms: 1796727600000, since: 1796726000000, at: "2026-12-08T10:00:00Z" };
  assert.equal(c.event(row), false, "no connection");
  const old = daemon([]);
  c.connected(old.send, old.d);
  c.bind(old.d);
  assert.equal(c.event(row), false, "its hello lacks travel");
  assert.equal(old.events.length, 0);
  const a = daemon();
  c.connected(a.send, a.d);
  assert.equal(c.event(row), false, "no travel_key on it yet");
  c.bind(a.d); c.keyGiven();
  assert.equal(c.event(row), true);
  assert.deepEqual([...a.events], [row]);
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
