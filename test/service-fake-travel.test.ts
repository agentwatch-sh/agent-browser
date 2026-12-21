// The fake service's travel (C12, "The fake service"; `service --fake --travel`): its five ops in both roles, the fixed bundle
// sealed and carried as the real flow does, and the test clock. Two fakes stand for two boxes; the test is their daemons and
// carries each `travel_send` of one as the `travel_take` of the other. No Chrome, no network; every value is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { ControlDoor, FAKE_CLOCK_MAX_MS, travelEventFits } from "../src/service/control.ts";
import { FAKE_FEATURES, FakeService, startFake } from "../src/service/fake.ts";
import { FAKE_BUNDLE, FAKE_TRAVEL_T0, FakeTravel } from "../src/service/travel/fake.ts";
import { OriginTravels } from "../src/service/travel/origin.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT } from "../src/service/profiles/registry.ts";
import { STARTS_HELD_RETRY_S, STARTS_HELD_TEXT } from "../src/service/starts-held.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { SERVING_TEXT } from "../src/service/travel/texts.ts";
import { daemonClient, DAEMON_HELLO, type DaemonClient } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const V = control.travel;
const BY = { kind: "daemon", user: "ann", via: "daemon" };
const OPERATOR = { kind: "operator", user: "ann", via: "web" };
const FIRST = "t-0123456789abcdef";
const TOKEN = "ab".repeat(32);
const MIN = 60_000;
const settle = () => new Promise((r) => setImmediate(r));

type Side = {
  name: string; box: string; logs: string[]; c: DaemonClient; svc: FakeService; key: { v: 1; secret: string; public: string };
  seen: number; n: number; stop: () => Promise<void>;
  req(op: string, fields?: Record<string, unknown>, by?: object): Promise<any>;
  status(): Promise<any>;
  sessions(o?: { sessions?: boolean; remote?: string[]; trip?: string }): Promise<any>;
  /** The `travel` events that this daemon got. */
  rows(): any[];
};

type SideOptions = { sessions?: boolean; remote?: string[]; cap?: boolean; travel?: boolean; features?: string[]; key?: boolean };

/** One fake with the feature, its daemon connected, the config and the sessions given, and the travel key taken. */
async function side(name: string, box: string, o: SideOptions = {}): Promise<Side> {
  const dir = tempDir(`fake-travel-${name}-`);
  const path = join(dir, "run", "control.sock");
  const logs: string[] = [];
  const svc = new FakeService({ travel: o.travel !== false, log: (l) => logs.push(l) });
  const door = await ControlDoor.open({ path, handler: svc, log: (l) => logs.push(l), admit: async () => ({ ok: true }) });
  const c = await daemonClient(path);
  await c.next((l) => l.t === "hello");
  c.send({ ...DAEMON_HELLO, features: o.features ?? ["travel"] });
  const key = new TravelKey().make() as Side["key"];
  const s: Side = {
    name, box, logs, c, svc, key, seen: 0, n: 0,
    stop: async () => { c.end(); await door.stop(); svc.stop(); },
    async req(op, fields = {}, by = BY) { const id = `${name}-${++s.n}`; c.send({ t: "req", id, op, by, ...fields }); return c.answer(id, 20_000); },
    async status() { return (await s.req("status")).data; },
    async sessions(x: { sessions?: boolean; remote?: string[]; trip?: string } = o) {
      const sessions = x.sessions === false ? [] : [{ scope: "fix-login", repo: "owner/repo", roots: [], cgroup: null, lifetime_id: null, mcp_token: null }];
      const remote = (x.remote ?? []).map((scope) => ({ scope, box: scope.split("/")[0], list: "owner.repo", mcp_token: TOKEN, ...(x.trip ? { travel: x.trip } : {}) }));
      return s.req("set_sessions", { sessions, remote, box: { hosts: [], cookie_names: [] } });
    },
    rows: () => c.lines.filter((l) => l.ev === "travel"),
  };
  if (o.cap !== false) await s.req("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [], idle_stop_minutes: 10, max_profiles: 4 }, { kind: "daemon", user: "ann", via: "config" });
  await s.sessions();
  if (o.key !== false) assert.equal((await s.req("travel_key", { key })).data.public, key.public);
  return s;
}

/**
 * The daemons' carrier: each new `travel_send` of one side is the `travel_take` of the other (the box names are the sides'), and
 * the answer comes back as the `travel_sent`. Returns the kinds that it carried.
 */
async function carry(a: Side, b: Side, rounds = 40, oneWay = false): Promise<string[]> {
  const kinds: string[] = [];
  for (let i = 0; i < rounds; i++) {
    let moved = false;
    for (const [from, to] of (oneWay ? [[a, b]] : [[a, b], [b, a]]) as readonly (readonly [Side, Side])[]) {
      const evs = from.c.lines.slice(from.seen).filter((l) => l.ev === "travel_send");
      from.seen = from.c.lines.length;
      for (const ev of evs) {
        moved = true;
        const { t, ev: _e, send, box, kind, ...body } = ev;
        assert.equal(box, to.box, "a send goes to the peer's box");
        kinds.push(`${from.name}:${kind}`);
        const res = await to.req("travel_take", { box: from.box, kind, ...body, ...(kind === "start" ? { scope: body.session, peer_key: from.key.public } : {}) });
        const sent = res.ok
          ? { outcome: "ok", code: null, data: res.data }
          : { outcome: "refused", code: res.error, data: res.refusal ?? {} };
        assert.notEqual(res.error, "bad request", `${kind} fits the door`);
        assert.equal((await from.req("travel_sent", { send, ...sent, ...(kind === "start" ? { peer_key: to.key.public } : {}) })).ok, true);
      }
    }
    await settle();
    if (!moved && i > 2) break;
  }
  return kinds;
}

const rowsOf = (st: any) => st.travels as any[];
async function until(what: string, cond: () => Promise<boolean>, a: Side, b: Side) {
  for (let i = 0; i < 40; i++) { await carry(a, b, 4); if (await cond()) return; await settle(); }
  assert.fail(`${what}\n${[a, b].map((s) => `${s.name}: ${JSON.stringify(s.rows().at(-1))}\n${s.logs.join("\n")}\n${JSON.stringify(s.c.lines.filter((l) => l.ev === "travel_send").map((l) => l.kind))}`).join("\n")}`);
}
const stateOf = async (s: Side, travel = FIRST) => rowsOf(await s.status()).find((r) => r.travel === travel)?.state;

/** A is the origin of owner/repo; B serves its first call. The trip is live when each row says so. */
async function liveTrip(idleMinutes?: number): Promise<{ a: Side; b: Side }> {
  const a = await side("a", "linux1");
  const b = await side("b", "mac1", { sessions: false, remote: ["linux1/fix-login"] });
  if (idleMinutes !== undefined) for (const s of [a, b]) await config(s, { idle_stop_minutes: idleMinutes });
  const first = (await b.req("fake_call", { scope: "linux1/fix-login" })).data;
  assert.deepEqual(first, { text: SERVING_TEXT.gettingReady, retry_after: SERVING_TEXT.retryAfterSeconds }, "the first call waits for the trip");
  await until("the trip is live", async () => (await stateOf(b)) === "live" && (await stateOf(a)) === "away", a, b);
  // The daemon names the travel in the remote item from now on (C12, the remote items).
  await b.sessions({ sessions: false, remote: ["linux1/fix-login"], trip: FIRST });
  return { a, b };
}
const stopAll = async (...s: Side[]) => { for (const x of s) await x.stop(); };

test("its hello lists travel only with --travel, its status has the travel's keys, and the five ops of the travel are the fake's then; without it each is unsupported (the vectors' withoutFeature)", async () => {
  const on = await side("on", "linux1", { key: false });
  const off = await side("off", "linux1", { travel: false, key: false, features: [] });
  try {
    assert.deepEqual(on.svc.hello.features, [...FAKE_FEATURES, "travel"]);
    assert.deepEqual(off.svc.hello.features, [...FAKE_FEATURES]);
    const st = await on.status();
    assert.deepEqual(st.travel_key, V.status.travel_key.none);
    assert.deepEqual(st.travels, []);
    const plain = await off.status();
    assert.ok(!("travel_key" in plain) && !("travels" in plain));
    for (const v of V.withoutFeature) {
      const { t, id, op, by, ...fields } = v.req;
      assert.deepEqual({ ...(await off.req(op, fields, by)), id }, v.res, v.note);
    }
    for (const op of ["fake_clock", "fake_call"]) assert.equal((await off.req(op, op === "fake_clock" ? { advance_ms: 1000 } : { scope: "linux1/fix-login" })).error, "unsupported", op);
  } finally { await stopAll(on, off); }
});

test("the vectors' key lines through the fake: the stand-in pair, the key in force, and the first travel's start, with the same repo and joined answers", async () => {
  const s = await side("k", "linux1", { key: false });
  try {
    const run = async (id: string) => {
      const v = [...V.requests, ...V.refusals].find((x: any) => x.req.id === id);
      const { t, id: _i, op, by, ...fields } = v.req;
      const res = await s.req(op, fields, by);
      // The vectors' repo is a stand-in; the fake's is the profile's key (C12, the profile of a scope).
      assert.deepEqual({ ...res, id }, JSON.parse(JSON.stringify(v.res).replace("owner-repo", "owner.repo")), v.note);
    };
    for (const id of ["tr1", "tr2", "tr3", "tr4", "tr5"]) await run(id);
    assert.deepEqual((await s.status()).travel_key, V.status.travel_key.ok);
  } finally { await s.stop(); }
  const d = await side("d", "linux1", { key: false });
  try {
    for (const id of ["tr33", "tr34", "tr35", "tr36"]) {
      const v = V.requests.find((x: any) => x.req.id === id);
      const { t, id: _i, op, by, ...fields } = v.req;
      assert.deepEqual({ ...(await d.req(op, fields, by)), id }, v.res, v.note);
      if (id === "tr33") assert.deepEqual((await d.status()).travel_key, V.status.travel_key.damaged);
    }
  } finally { await d.stop(); }
});

test("the vectors' bad requests, through the fake's door", async () => {
  const s = await side("b", "linux1");
  try {
    for (const v of V.badRequests) {
      const { t, id, op, by, ...fields } = v.req;
      assert.deepEqual({ ...(await s.req(op, fields, by)), id }, v.res, v.note);
    }
  } finally { await s.stop(); }
});

test("the test clock and the call: fake_clock takes 1 to a day of ms and fake_call a remote scope, from the daemon only; each other form is a bad request", async () => {
  const s = await side("f", "linux1");
  try {
    for (const bad of [0, -1, 1.5, "1000", FAKE_CLOCK_MAX_MS + 1, null]) assert.equal((await s.req("fake_clock", { advance_ms: bad })).error, "bad request", String(bad));
    assert.equal((await s.req("fake_clock", { advance_ms: 1000 }, OPERATOR)).error, "bad request", "operator");
    const ok = await s.req("fake_clock", { advance_ms: MIN });
    assert.deepEqual(ok.data, { at: new Date(FAKE_TRAVEL_T0 + MIN).toISOString() });
    assert.equal((await s.req("fake_clock", { advance_ms: FAKE_CLOCK_MAX_MS })).data.at, new Date(FAKE_TRAVEL_T0 + MIN + FAKE_CLOCK_MAX_MS).toISOString());
    for (const bad of ["fix-login", "a b/c", "linux1/", 5]) assert.equal((await s.req("fake_call", { scope: bad })).error, "bad request", String(bad));
    assert.equal((await s.req("fake_call", { scope: "linux1/fix-login" }, OPERATOR)).error, "bad request");
  } finally { await s.stop(); }
});

test("a trip: start, key, the sealed parts, imported, live; each row and event, the roles' texts, and nothing of the bundle on a line", async () => {
  const { a, b } = await liveTrip();
  try {
    const sa = await a.status(), sb = await b.status();
    const ra = rowsOf(sa)[0], rb = rowsOf(sb)[0];
    assert.deepEqual({ ...ra, at: 0, parts: 0 }, { travel: FIRST, role: "origin", box: "mac1", repo: "owner.repo", state: "away", parts: 0, back_by_ms: ra.back_by_ms, since: FAKE_TRAVEL_T0, at: 0 });
    assert.deepEqual({ ...rb, at: 0 }, { travel: FIRST, role: "serving", box: "linux1", repo: "owner.repo", scopes: ["linux1/fix-login"], state: "live", parts: rb.parts, back_by_ms: null, since: null, at: 0 });
    assert.ok(Number.isInteger(rb.parts.done) && Number.isInteger(rb.parts.all) && rb.parts.done <= rb.parts.all, "the parts counts");
    assert.equal(ra.back_by_ms, FAKE_TRAVEL_T0 + 30 * MIN, "the lease: 30 minutes from the start, on the test clock");
    const prof = sa.profiles.find((p: any) => p.key === "owner.repo");
    assert.equal(prof.travel, FIRST);
    assert.equal(prof.state, "stopped");
    assert.match(prof.agent_text, /on another box now \(mac1\)/);
    // The events: only their fields, and a `travel` line fits C12's table.
    for (const s of [a, b]) {
      assert.ok(s.rows().length > 0);
      for (const ev of s.rows()) assert.ok(travelEventFits(ev), JSON.stringify(ev));
    }
    assert.deepEqual(a.rows().map((x) => x.state).filter((x, i, l) => x !== l[i - 1]), ["away"]);
    assert.deepEqual(b.rows().map((x) => x.state).filter((x, i, l) => x !== l[i - 1]), ["asking", "receiving", "live"]);
    // The first call now gets its browser.
    assert.deepEqual((await b.req("fake_call", { scope: "linux1/fix-login" })).data, { text: null, retry_after: null });
    // The bundle is on the travel's side, as the origin had it; no line of the daemon's carries a value of it.
    assert.deepEqual(b.svc.travel!.jar(FIRST).cookies.map((c) => [c.name, c.value, c.domain]), [["fake_sid", "FAKE-COOKIE-VALUE", "travel.example"]]);
    for (const s of [a, b]) {
      const all = JSON.stringify(s.c.lines);
      for (const secret of ["FAKE-COOKIE-VALUE", "FAKE-STORAGE-VALUE", s.key.secret]) assert.ok(!all.includes(secret), `a line holds ${secret}`);
    }
    // The first send is the vectors' send: the id with the run part, the start's session.
    assert.deepEqual(b.c.lines.find((l) => l.ev === "travel_send"), V.sent[0].event);
  } finally { await stopAll(a, b); }
});

test("the lease, its renew and the way back on the test clock: a renew every 5 minutes moves the origin's end; take_back ends the trip, and the change that the trip made comes home", async () => {
  const { a, b } = await liveTrip();
  try {
    const before = rowsOf(await a.status())[0].back_by_ms;
    assert.equal(before, FAKE_TRAVEL_T0 + 30 * MIN);
    // The trip's change: the serving box's jar has a new value.
    b.svc.travel!.jar(FIRST).cookies[0].value = "FAKE-COOKIE-CHANGED";
    await a.req("fake_clock", { advance_ms: 5 * MIN });
    await b.req("fake_clock", { advance_ms: 5 * MIN });
    await until("the renew arrived", async () => rowsOf(await a.status())[0].back_by_ms === FAKE_TRAVEL_T0 + 35 * MIN, a, b);
    assert.equal(await stateOf(a), "away");
    assert.equal(await stateOf(b), "live");
    // The operator takes the repo's browser back: `end` goes to the serving box, which seals the way back; the origin imports it.
    assert.deepEqual((await a.req("travel_end", { travel: FIRST, mode: "back", why: "take_back" }, OPERATOR)).data, {});
    await until("the trip ended", async () => (await stateOf(a)) === "ended" && (await stateOf(b)) === "ended", a, b);
    assert.deepEqual(a.svc.travel!.jar("owner.repo").cookies.map((c) => c.value), ["FAKE-COOKIE-CHANGED"], "the way back brought the change home");
    assert.deepEqual([...a.svc.travel!.jar("owner.repo").storages], [[FAKE_BUNDLE.origin, FAKE_BUNDLE.storage]]);
    const prof = (await a.status()).profiles.find((p: any) => p.key === "owner.repo");
    assert.equal(prof.travel, null, "the profile is back");
    assert.deepEqual(b.rows().map((x) => x.state).filter((x, i, l) => x !== l[i - 1]), ["asking", "receiving", "live", "returning", "ended"]);
    assert.deepEqual(a.rows().map((x) => x.state).filter((x, i, l) => x !== l[i - 1]), ["away", "returning", "ended"]);
    for (const ev of [...a.rows(), ...b.rows()]) assert.ok(travelEventFits(ev), JSON.stringify(ev));
  } finally { await stopAll(a, b); }
});

test("a lease that nothing renews ends at 30 minutes of the test clock: the trip is lost, the repo uses its own state, and each later message of the travel gets travel_ended", async () => {
  const { a, b } = await liveTrip();
  try {
    await a.req("fake_clock", { advance_ms: 29 * MIN });
    assert.equal(await stateOf(a), "away");
    await a.req("fake_clock", { advance_ms: 2 * MIN });
    assert.equal(await stateOf(a), "lost");
    const st = await a.status();
    assert.match(st.operator_text, /The browser state of the repo owner.repo did not come back from mac1: its changes there since 10:00 UTC are lost, and the repo uses its state from before the trip\./);
    assert.equal(st.profiles.find((p: any) => p.key === "owner.repo").travel, null);
    const late = await a.req("travel_take", { box: "mac1", kind: "renew", travel: FIRST, renewal: 9 });
    assert.deepEqual([late.ok, late.error, late.refusal], [false, "travel_ended", {}]);
    // The profile's own jar is as it left.
    assert.deepEqual(a.svc.travel!.jar("owner.repo").cookies.map((c) => c.value), ["FAKE-COOKIE-VALUE"]);
    assert.ok(a.rows().some((x) => x.state === "lost"));
  } finally { await stopAll(a, b); }
});

test("the serving box's clock: with no renew answered the way back starts 5 minutes before its end, and 10 minutes after ready back the folder goes", async () => {
  // A grace time of 60 minutes on both boxes: the idle way back cannot come before the end.
  const { a, b } = await liveTrip(60);
  try {
    // The origin gets nothing more (its daemon is not carried): B's renews wait, and its own end (30 minutes) runs out.
    await b.req("fake_clock", { advance_ms: 24 * MIN });
    assert.equal(await stateOf(b), "live", "24 minutes");
    await b.req("fake_clock", { advance_ms: MIN });
    assert.equal(await stateOf(b), "returning", "the end less 5 minutes starts the way back");
    await b.req("fake_clock", { advance_ms: 10 * MIN });
    assert.ok(["ended", "lost"].includes(await stateOf(b)), `the folder went: ${await stateOf(b)}`);
  } finally { await stopAll(a, b); }
});

test("an idle trip: its Chrome has no use for the smaller idle_stop_minutes (10), so the serving box starts the way back at once", async () => {
  const { a, b } = await liveTrip();
  try {
    await b.sessions({ sessions: false, remote: [] });
    await b.req("fake_clock", { advance_ms: 11 * MIN });
    await until("the trip came back", async () => (await stateOf(a)) === "ended" && (await stateOf(b)) === "ended", a, b);
  } finally { await stopAll(a, b); }
});

test("the origin's refusals: no_session, stopped, key_damaged, away (with the box and the end), key_changed; joined; and the codes of an unknown travel", async () => {
  const a = await side("r", "linux1", { key: false });
  const start = (box: string, peer: string, session = "fix-login") => a.req("travel_take", { box, kind: "start", session, scope: session, peer_key: peer });
  const P1 = Buffer.alloc(32, 7).toString("base64"), P2 = Buffer.alloc(32, 8).toString("base64");
  try {
    assert.equal((await start("mac1", P1)).error, "bad request", "no travel op before travel_key");
    assert.equal((await a.req("travel_key", { key: { v: 0 } })).data.public, null);
    assert.deepEqual(await a.req("travel_take", { box: "mac1", kind: "start", session: "fix-login", scope: "fix-login", peer_key: P1 }).then((r) => [r.error, r.refusal]), ["travel_refused", { reason: "key_damaged" }]);
    assert.equal((await a.req("travel_key", { key: a.key })).data.public, a.key.public);
    const refusal = async (r: Promise<any>) => { const x = await r; return [x.error, x.refusal]; };
    assert.deepEqual(await refusal(start("mac1", P1, "nope")), ["travel_refused", { reason: "no_session" }]);
    await a.sessions({ sessions: false });
    assert.deepEqual(await refusal(start("mac1", P1)), ["travel_refused", { reason: "no_session" }]);
    await a.sessions();
    await a.req("config", { enabled: true, control: false, chrome_bin: null, chrome_args: [] }, { kind: "daemon", user: "ann", via: "config" });
    assert.deepEqual(await refusal(start("mac1", P1)), ["travel_refused", { reason: "stopped" }]);
    await a.req("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [] }, { kind: "daemon", user: "ann", via: "config" });
    const ok = await start("mac1", P1);
    assert.deepEqual(ok.data, { travel: FIRST, repo: "owner.repo", joined: false });
    assert.deepEqual((await start("mac1", P1)).data, { travel: FIRST, repo: "owner.repo", joined: true });
    assert.deepEqual(await refusal(start("mac1", P2)), ["travel_refused", { reason: "key_changed" }]);
    const away = await start("mac2", P1);
    assert.deepEqual([away.error, away.refusal.reason, away.refusal.box, away.refusal.back_by_ms], ["travel_refused", "away", "mac1", FAKE_TRAVEL_T0 + 30 * MIN]);
    assert.deepEqual(await refusal(a.req("travel_take", { box: "mac1", kind: "renew", travel: "t-00000000000000ff", renewal: 1 })), ["travel_unknown", {}]);
    assert.deepEqual(await refusal(a.req("travel_take", { box: "mac2", kind: "renew", travel: FIRST, renewal: 1 })), ["travel_unknown", {}]);
    assert.deepEqual((await a.req("travel_take", { box: "mac1", kind: "renew", travel: FIRST, renewal: 1 })).data, { renewal: 1, end: false });
    // travel_end's rules are the real part's.
    assert.equal((await a.req("travel_end", { travel: FIRST, mode: "drop", why: "discard" }, { kind: "token", user: "ann", via: "cli" })).error, "not the operator");
    assert.equal((await a.req("travel_end", { travel: "t-00000000000000ff", mode: "back", why: "revoke" }, OPERATOR)).error, "no such travel");
    assert.deepEqual((await a.req("travel_end", { travel: FIRST, mode: "drop", why: "discard" }, OPERATOR)).data, {});
    assert.equal(await stateOf(a), "ended");
  } finally { await a.stop(); }
});

test("the serving box's refusal in the shared way: the first call gets the shared_mode text and sends nothing", async () => {
  const b = await side("s", "mac1", { sessions: false, remote: ["linux1/fix-login"], cap: false });
  try {
    assert.deepEqual((await b.req("fake_call", { scope: "linux1/fix-login" })).data, { text: SERVING_TEXT.sharedMode, retry_after: SERVING_TEXT.retryAfterSeconds });
    assert.equal(b.c.lines.filter((l) => l.ev === "travel_send").length, 0);
  } finally { await b.stop(); }
});

test("an origin's refusal reaches the serving box's first call as its text: a second serving box asks for a repo that is away, and its next call gets the away text with the box and the end", async () => {
  const a = await side("a", "linux1");
  const b = await side("b", "mac1", { sessions: false, remote: ["linux1/fix-login"] });
  const c = await side("c", "mac2", { sessions: false, remote: ["linux1/fix-login"] });
  try {
    await b.req("fake_call", { scope: "linux1/fix-login" });
    await until("b is live", async () => (await stateOf(b)) === "live", a, b);
    assert.deepEqual((await c.req("fake_call", { scope: "linux1/fix-login" })).data, { text: SERVING_TEXT.gettingReady, retry_after: SERVING_TEXT.retryAfterSeconds });
    // c's start reaches a, which refuses it with away; the answer goes back to c, and c's next call gets its text.
    // An away start is asked again after 5, 10 and 20 s (inside the first call's 60 s), on c's test clock.
    for (let i = 0; i < 8; i++) { await carry(c, a, 4, true); await c.req("fake_clock", { advance_ms: 10_000 }); }
    await carry(c, a, 4, true);
    const text = (await c.req("fake_call", { scope: "linux1/fix-login" })).data;
    assert.equal(text.retry_after, SERVING_TEXT.retryAfterSeconds);
    assert.match(text.text, /on another box now \(mac1\); it comes back by 10:30 UTC\./);
  } finally { await stopAll(a, b, c); }
});

const CONFIG_BY = { kind: "daemon", user: "ann", via: "config" };
const config = (s: Side, extra: Record<string, unknown>) => s.req("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [], idle_stop_minutes: 10, max_profiles: 4, ...extra }, CONFIG_BY);
const sends = (s: Side) => s.c.lines.filter((l) => l.ev === "travel_send").length;

test("a gate hold at the serving box: the first call of a new travel gets the gate's 503 and sends no start; the hold ends with a config that has none; an end of the hold is a time of the test clock", async () => {
  const b = await side("h", "mac1", { sessions: false, remote: ["linux1/fix-login"] });
  const ask = async () => (await b.req("fake_call", { scope: "linux1/fix-login" })).data;
  try {
    assert.equal((await config(b, { starts_held: { gate: "quiet", until_ms: null } })).ok, true);
    assert.deepEqual(await ask(), { text: STARTS_HELD_TEXT.quiet, retry_after: STARTS_HELD_RETRY_S });
    assert.equal((await config(b, { starts_held: { gate: "battery", until_ms: null } })).ok, true);
    assert.deepEqual(await ask(), { text: STARTS_HELD_TEXT.battery, retry_after: STARTS_HELD_RETRY_S });
    assert.equal((await config(b, { starts_held: { gate: "quiet", until_ms: FAKE_TRAVEL_T0 + 90 * MIN } })).ok, true);
    assert.deepEqual(await ask(), { text: STARTS_HELD_TEXT.quietUntil("11:30"), retry_after: 90 * 60 });
    await b.req("fake_clock", { advance_ms: 30 * MIN });
    assert.deepEqual(await ask(), { text: STARTS_HELD_TEXT.quietUntil("11:30"), retry_after: 60 * 60 });
    assert.equal(sends(b), 0, "a held start sends nothing");
    assert.equal((await config(b, { starts_held: null })).ok, true);
    assert.deepEqual(await ask(), { text: SERVING_TEXT.gettingReady, retry_after: SERVING_TEXT.retryAfterSeconds });
    await settle();
    assert.equal(sends(b), 1, "with no hold the start goes out");
  } finally { await b.stop(); }
});

test("a full profile cap at the serving box: the profiles that run (the ready rows and each travel's Chrome) fill max_profiles, so a new travel's first call gets the cap's refusal; the hold is read before the cap", async () => {
  const b = await side("c", "mac1", { sessions: false, remote: ["linux1/fix-login"] });
  const ask = async () => (await b.req("fake_call", { scope: "linux1/fix-login" })).data;
  try {
    // The vectors' made-up profile owner.repo is ready: one profile runs.
    assert.equal((await config(b, { max_profiles: 1 })).ok, true);
    assert.deepEqual(await ask(), { text: CAP_TEXT, retry_after: CAP_RETRY_AFTER_S });
    assert.equal(sends(b), 0);
    assert.equal((await config(b, { max_profiles: 1, starts_held: { gate: "quiet", until_ms: null } })).ok, true);
    assert.deepEqual(await ask(), { text: STARTS_HELD_TEXT.quiet, retry_after: STARTS_HELD_RETRY_S });
    assert.equal((await config(b, { max_profiles: 2 })).ok, true);
    assert.deepEqual(await ask(), { text: SERVING_TEXT.gettingReady, retry_after: SERVING_TEXT.retryAfterSeconds });
  } finally { await b.stop(); }
});

test("a running travel counts to the cap: with the ready profile and one live trip, a second scope's first call gets the cap's refusal at max_profiles 2 and goes on at 3", async () => {
  const { a, b } = await liveTrip();
  try {
    await b.sessions({ sessions: false, remote: ["linux1/fix-login", "linux1/other"], trip: FIRST });
    assert.equal((await config(b, { max_profiles: 2 })).ok, true);
    assert.deepEqual((await b.req("fake_call", { scope: "linux1/other" })).data, { text: CAP_TEXT, retry_after: CAP_RETRY_AFTER_S });
    assert.equal((await b.req("fake_call", { scope: "linux1/fix-login" })).data.text, null, "a live travel's scope gets neither refusal");
    assert.equal((await config(b, { max_profiles: 3 })).ok, true);
    assert.equal((await b.req("fake_call", { scope: "linux1/other" })).data.text, SERVING_TEXT.gettingReady);
  } finally { await stopAll(a, b); }
});

test("the fake's temp folder is gone after stop(), after a failed open, and after a restore that throws in the constructor; the clock never moves back for overlapping calls", async () => {
  const scratch = tempDir("fake-travel-tmp-");
  const was = process.env.TMPDIR;
  const names = () => readdirSync(scratch);
  try {
    process.env.TMPDIR = scratch;
    const options = { profileOf: () => null, control: () => true, repoMode: () => true, idleMinutes: () => 10, boxOf: () => ({ hosts: [], cookie_names: [] }), listed: () => false, named: () => false, held: () => null, cap: () => null, profilesRunning: () => 0, log: () => {} };
    const t = new FakeTravel(options);
    assert.equal(names().length, 1, "the folder exists while the travel runs");
    // The clock: a call that begins while an earlier, longer one still runs never moves time back.
    const clock = (t as unknown as { clock: { mono: number } }).clock;
    let value = clock.mono;
    const seen: number[] = [];
    Object.defineProperty(clock, "mono", { get: () => value, set: (v: number) => { seen.push(v); value = v; } });
    const long = t.advance(10 * MIN);
    for (let i = 0; i < 12; i++) await settle();
    await t.advance(1000);
    await long;
    assert.ok(seen.length > 2);
    assert.deepEqual(seen, [...seen].sort((x, y) => x - y), "the clock never moved back");
    assert.equal(t.wallNow(), FAKE_TRAVEL_T0 + 10 * MIN);
    t.stop();
    assert.deepEqual(names(), []);
    // A failed open of the door: the folder goes.
    const blocker = join(scratch, "a-file");
    writeFileSync(blocker, "x");
    await assert.rejects(startFake({ controlDoor: join(blocker, "run", "control.sock"), travel: true, input: new PassThrough(), log: () => {}, refusedFolders: [] }));
    assert.deepEqual(names(), ["a-file"]);
    // A restore that throws in the constructor: the folder goes, and the error comes out.
    const restore = OriginTravels.prototype.restore;
    OriginTravels.prototype.restore = () => { throw new Error("restore broke"); };
    try { assert.throws(() => new FakeTravel(options), /restore broke/); } finally { OriginTravels.prototype.restore = restore; }
    assert.deepEqual(names(), ["a-file"]);
  } finally { if (was === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = was; }
});

test("startFake with travel: true lists travel in its hello; without it, the fake's hello is the vectors'", async () => {
  for (const travel of [true, false]) {
    const dir = tempDir("fake-travel-start-");
    const path = join(dir, "run", "control.sock");
    const f = await startFake({ controlDoor: path, travel, input: new PassThrough(), log: () => {}, refusedFolders: [] });
    const c = await daemonClient(path);
    try {
      const hello = await c.next((l) => l.t === "hello");
      assert.deepEqual(hello.features.includes("travel"), travel);
    } finally { c.end(); await f.stop(); }
  }
});
