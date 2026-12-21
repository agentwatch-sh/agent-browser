// The lease at the origin (the Mac profiles design, 6.6 and 6.9; C12, the travel: "The lease at the origin"): the start
// and its refusals, the key out and the export, the end and its renewals, the way back, each loss, the ends by the
// operator, and a restart. Part 1's registry with fake Chromes, the real flow (flow.ts) and bundle over the fake link
// of travel-fakes.ts; a fake clock. No browser runs; every host, cookie, value and key is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { travelEventFits, type Answer, type Req } from "../src/service/control.ts";
import { ReceiverError, type ReceiverEvents } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { RECEIVER_REPO_SCOPES, type ProfilePort } from "../src/service/profiles/part.ts";
import type { LastWrite, StopWrites } from "../src/service/unit/close-all.ts";
import { Profiles, type ProfileEvent } from "../src/service/profiles/registry.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import { publicRaw, type RecordFields } from "../src/service/signins/seal.ts";
import type { TravelledSignIn } from "../src/service/travel/bundle.ts";
import type { Outcome, TravelKind } from "../src/service/travel/carrier.ts";
import { Receiver, Sender } from "../src/service/travel/flow.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { exportBundle, importBundle } from "../src/service/travel/bundle.ts";
import { LEASE_MS, OriginTravels, OUT_FOLDER, RENEW_MS, RETURNING_MS, TICK_MS, TRAVEL_FILE, type OriginLease } from "../src/service/travel/origin.ts";
import type { TravelRow } from "../src/service/travel/part.ts";
import { sealNote, type Binding } from "../src/service/travel/seal.ts";
import { openCard, type CardBinding } from "../src/service/travel/card-seal.ts";
import { PayKey } from "../src/service/travel/pay-key.ts";
import type { CardBuffers } from "../src/service/pay/request.ts";
import { ORIGIN_TEXT } from "../src/service/travel/texts.ts";
import { FakeJar, FakeLink, FakeReceiver, fakeSend, fakeTravelChrome, receiverHandler, retry, senderHandler } from "./travel-fakes.ts";
import { tempDir } from "./temp-dirs.ts";

const A = "acme.web", B = "other.tool";
const BOX = "mac1";
const T0 = Date.parse("2026-12-09T10:00:00Z");
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const SERVING: Pair = (() => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; })();
const PEER = SERVING.pub.toString("base64");
const settle = () => new Promise((r) => setImmediate(r));
async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await settle();
  assert.ok(cond(), what);
}
const COOKIES: CdpCookie[] = [
  { name: "sid", value: "VAL-sid-1", domain: "a.example", path: "/app", expires: 1900000000, httpOnly: true, secure: true, session: false, sameSite: "Lax" },
  { name: "tmp", value: "VAL-tmp-3", domain: "c.example", path: "/", expires: -1, httpOnly: false, secure: false, session: true },
];
const SIGN_IN: TravelledSignIn = {
  fields: { v: 1, id: "c-1", gen: 1, name: "one", origin: "https://a.example", path: "/login", send_to: ["https://a.example"], repos: [A], by: "operator", approved: true } as RecordFields,
  username: "user-of-c-1", password: "PW-SECRET-c-1",
};

// ---- The part's fakes (as test/profiles-registry.test.ts): a Chrome whose start makes its receiver say hello ----

class FakePort implements ProfilePort {
  events!: ReceiverEvents;
  up = false;
  feats = new Set<string>();
  readonly lines: AllowlistLine[] = [];
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  features() { return this.feats; }
  request(op: "set_scopes" | "import"): Promise<Record<string, unknown>> {
    if (!this.up) return Promise.reject(new ReceiverError("down", "the agent extension is not connected"));
    return Promise.resolve(op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : {});
  }
  allowlist(line: AllowlistLine) { this.lines.push(JSON.parse(JSON.stringify(line))); }
  endScope() {}
  hello() { this.feats = new Set(["scopes", "bridge", RECEIVER_REPO_SCOPES]); this.up = true; this.events.up(); }
  drop() { this.up = false; this.events.down(); }
}
class FakeChrome {
  runs = false;
  readonly calls: string[] = [];
  private readonly port: FakePort;
  readonly pid: number;
  constructor(port: FakePort, pid: number) { this.port = port; this.pid = pid; }
  running() { return this.runs; }
  chromeId() { return this.runs ? { pid: this.pid, start: 77 } : null; }
  display() { return this.runs ? 1 : null; }
  async start() {
    this.calls.push("start");
    if (this.runs) return;
    this.runs = true;
    setImmediate(() => { if (this.runs) this.port.hello(); });
  }
  /** The last write that each stop's part gave it (C12, the stops on a Mac), read as the stop began. */
  readonly writes: (LastWrite | null)[] = [];
  async stop(why: string, w?: StopWrites) { this.calls.push(`stop ${why}`); this.writes.push(w?.last?.() ?? null); const ran = this.runs; this.runs = false; if (this.port.up) this.port.drop(); return ran; }
}
const modelOf = (port: FakePort) => ({ notReady: () => (port.up && port.lines.length ? null : "not ready"), named: () => true });

const toOutcome = (a: Answer): Outcome => ("data" in a ? { outcome: "ok", data: a.data, peer_key: null } : { outcome: "refused", code: a.error, data: a.refusal ?? {} });

type Rig = ReturnType<typeof rig>;

function rig(o: { root?: string; max?: number; held?: boolean; boxCheck?: () => Promise<unknown> } = {}) {
  const root = o.root ?? tempDir("travel-origin-");
  let mono = 0, pidN = 5100, wallSkew = 0, idN = 0, sealed = 0;
  const partNow = { v: 0 };
  const kits = new Map<string, { port: FakePort; chrome: FakeChrome }>();
  const uses = new Map<string, boolean>();
  const events: ProfileEvent[] = [], logs: string[] = [], rows: TravelRow[] = [];
  const ctl = { on: true, signIns: [SIGN_IN] as TravelledSignIn[] | "locked" };
  const keyFile = new TravelKey().make();
  assert.ok(!("error" in keyFile));
  const key = new TravelKey();
  key.take(keyFile);
  const origin: { v: OriginTravels | null } = { v: null };
  const profileDir = (k: string) => join(root, "profiles", k);
  const reg = new Profiles({
    log: (l) => logs.push(l), max: o.max ?? 4, folders: () => readdirSync(join(root, "profiles")), clock: () => partNow.v, wall: () => T0 + partNow.v,
    sleep: async () => { partNow.v += 50; await settle(); }, helloWaitMs: 2000, readyWaitMs: 2000,
    idle: { ms: () => 600_000, everyMs: 3_600_000 }, use: (k) => ({ inUse: uses.get(k) ?? false, quietFor: Infinity }),
    ...(o.held ? { held: () => ({ text: "the gate holds the starts", retryAfter: 60 }) } : {}),
    ...(o.boxCheck ? { boxCheck: o.boxCheck } : {}),
    away: (k) => { const a = origin.v?.away(k) ?? null; return a === null ? null : { travel: origin.v!.travelOf(k)!, text: origin.v!.awayText(k)! }; },
    make: (k) => {
      const port = new FakePort(), chrome = new FakeChrome(port, ++pidN);
      kits.set(k, { port, chrome });
      return { chrome, port, model: () => modelOf(port), exclude: () => ["mybox"] };
    },
  });
  reg.onEvent((e) => events.push(e));
  const jar = new FakeJar();
  jar.cookies = structuredClone(COOKIES);
  const recv = new FakeReceiver(jar);
  recv.storages.set("https://a.example", { local: { theme: "STORE-SECRET-9" }, session: {}, idb: [], caches: [] });
  const link = new FakeLink();
  const chromeSeen: { key: string; runs: boolean }[] = [];
  const boxes: string[] = [];
  const dir = (k: string) => profileDir(k);
  const options = (over: Partial<ConstructorParameters<typeof OriginTravels>[0]> = {}): ConstructorParameters<typeof OriginTravels>[0] => ({
    profiles: reg, profileOf: (s) => (s === "a1" ? A : s === "b1" ? B : s === "n1" ? "no-repo" : null), dir, key,
    carrier: { send: (box: string, kind: TravelKind, body: Record<string, unknown>) => { boxes.push(box); return link.sender("a")(kind, body); }, until: retry() },
    chrome: (k) => { chromeSeen.push({ key: k, runs: kits.get(k)?.chrome.runs ?? false }); return fakeTravelChrome(jar, recv); },
    origins: () => ["https://a.example"], signIns: () => ctl.signIns, send: fakeSend(), control: () => ctl.on, idleMinutes: () => 15,
    emit: (r) => rows.push(structuredClone(r)), log: (l) => logs.push(l), clock: () => mono, wall: () => T0 + mono + wallSkew,
    random: (n) => Buffer.alloc(n, ++idN),
    ...over,
  });
  let cur: OriginTravels;
  const make = (over = {}) => { cur = new OriginTravels(options(over)); origin.v = cur; return cur; };
  make();
  mkdirSync(profileDir(A), { recursive: true });
  mkdirSync(profileDir(B), { recursive: true });
  const req = (kind: string, body: Record<string, unknown>, box = BOX): Req => ({ t: "req", id: `r${++sealed}`, op: "travel_take", by: DAEMON, box, kind, ...body } as Req);
  const start = (session = "a1", box = BOX, peer = PEER) => cur.take(req("start", { session, scope: "m1", peer_key: peer }, box)) as Answer;
  return {
    get t() { return cur; }, boxes,
    root, reg, key, kits, uses, events, logs, rows, ctl, jar, recv, link, chromeSeen, req, start, dir, make, origin, options, ended: [] as Record<string, unknown>[],
    advance: (ms: number) => { mono += ms; }, now: () => mono, skew: (ms: number) => { wallSkew += ms; }, partNow,
    file: (k = A) => join(profileDir(k), TRAVEL_FILE),
    lease: (k = A): OriginLease => JSON.parse(readFileSync(join(profileDir(k), TRAVEL_FILE), "utf8")),
    row: (k = A) => reg.rows().find((r) => r.key === k)!,
    last: () => rows.at(-1)!,
    done: () => reg.shutdown(),
  };
}
const idOf = (a: Answer): string => { assert.ok("data" in a, JSON.stringify(a)); return a.data.travel as string; };
const refusal = (a: Answer): { code: string; fields: Record<string, unknown> } => { assert.ok("error" in a, JSON.stringify(a)); return { code: a.error, fields: a.refusal ?? {} }; };

// ---- The serving box's part of a travel, with the real flow objects (travel-round-trip.test.ts) ----

/** The Mac's side of a travel that `r` started: the way out's receiver, the way back's sender, and their takes. */
function serving(r: Rig, travel: string, o: { ends?: Record<string, unknown>[]; holdOut?: boolean; autoBack?: boolean; pay?: () => Buffer | null } = {}) {
  const bindingOf = (dir: "out" | "back"): Binding => ({ travel, dir, repo: A, origin: r.key.me()!.pub, serving: SERVING.pub });
  const bJar = new FakeJar(), bRecv = new FakeReceiver(bJar), bChrome = fakeTravelChrome(bJar, bRecv);
  const send = async (kind: string, body: Record<string, unknown>): Promise<Outcome> => toOutcome(await r.t.take(r.req(kind, body)));
  const got: TravelledSignIn[][] = [];
  const log: string[] = [];
  const outReceiver = new Receiver({
    dir: "out", binding: () => bindingOf("out"), me: () => SERVING, peer: r.key.me()!.pub, send: send as any, until: retry(), alive: () => true, log: (l) => log.push(l),
    ...(o.pay ? { pay: o.pay } : {}),
    take: async (plain) => { got.push(await importBundle({ plain, repo: A, chrome: bChrome, back: false, send: fakeSend(), log: (l) => log.push(l) })); },
  });
  const backSender = new Sender({
    dir: "back", binding: () => bindingOf("back"), me: () => SERVING, peer: r.key.me()!.pub, folder: null, send: send as any, until: retry(), alive: () => true, log: (l) => log.push(l),
    plain: async () => { const x = await exportBundle({ chrome: bChrome, repo: A, origins: () => ["https://a.example"], log: (l) => log.push(l) }); assert.ok("plain" in x); return x.plain; },
  });
  const outHandler = receiverHandler(outReceiver), backHandler = senderHandler(backSender, travel, "back");
  const held: Record<string, unknown>[] = [];
  const backNotes: string[] = [];
  r.link.on("b", (kind, body) => {
    const ok: Outcome = { outcome: "ok", data: {}, peer_key: null };
    if (kind === "end") { (o.ends ?? r.ended).push(body); return ok; }
    // The way back runs only when a test asks: the note of the origin waits in backNotes.
    if (kind === "key" && body.dir === "back" && o.autoBack !== true) { backNotes.push(String(body.note)); return ok; }
    if (kind === "ready" && body.dir === "out" && o.holdOut) { held.push(body); return ok; }
    return body.dir === "back" ? backHandler(kind, body) : outHandler(kind, body);
  });
  return { bJar, bRecv, outReceiver, backSender, got, log, send, bindingOf, held, backNotes };
}

/** A started travel whose way out ran: the Mac holds the profile's state and asked for the way back's note. */
async function wentOut(r: Rig) {
  r.jar.cookies = structuredClone(COOKIES);
  const a = r.start();
  const travel = idOf(a);
  const s = serving(r, travel);
  await s.outReceiver.ask();
  await waitFor(() => s.backNotes.length === 1, "the key back goes after the way-out import");
  await s.outReceiver.finished();
  return { travel, s };
}

// ---- start ----

test("start with no use: travel.json (0600, away) is on disk before the answer {travel, repo, joined: false}, then the running Chrome stops with stopped idle", async () => {
  const r = rig();
  try {
    assert.equal(await r.reg.wake(A, { use: false }), null);
    assert.equal(r.kits.get(A)!.chrome.runs, true);
    const a = r.start();
    // No await since the call: the file is the truth already.
    assert.equal(existsSync(r.file()), true);
    assert.equal(statSync(r.file()).mode & 0o777, 0o600);
    const l = r.lease();
    assert.deepEqual(Object.keys(l).sort(), ["box", "out_seal", "peer_key", "started_at", "state", "travel", "v"]);
    assert.deepEqual([l.v, l.box, l.peer_key, l.state, l.out_seal, l.started_at], [1, BOX, PEER, "away", 0, new Date(T0).toISOString()]);
    assert.match(l.travel, /^t-[0-9a-f]{16}$/);
    assert.deepEqual(a, { data: { travel: l.travel, repo: A, joined: false } });
    await waitFor(() => !r.kits.get(A)!.chrome.runs, "the Chrome stops");
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "idle", by: null }]);
    assert.equal(r.last().state, "away");
    assert.deepEqual([r.last().role, r.last().box, r.last().repo, r.last().back_by_ms], ["origin", BOX, A, T0 + LEASE_MS]);
  } finally { await r.done(); }
});

test("start refusals: a use gets in_use; control false stopped; a damaged key key_damaged; no profile no_session; the same box joins; another box and returning get away with box and back_by_ms", async () => {
  const r = rig();
  try {
    r.uses.set(A, true);
    assert.deepEqual(refusal(r.start()), { code: "travel_refused", fields: { reason: "in_use" } });
    assert.equal(existsSync(r.file()), false, "a refused start writes no lease");
    r.uses.set(A, false);
    r.ctl.on = false;
    assert.deepEqual(refusal(r.start()), { code: "travel_refused", fields: { reason: "stopped" } });
    r.ctl.on = true;
    assert.deepEqual(refusal(r.start("zz")), { code: "travel_refused", fields: { reason: "no_session" } }, "a scope with no profile");
    assert.deepEqual(refusal(r.start("n1")), { code: "travel_refused", fields: { reason: "no_session" } }, "no-repo has no travel");
    const bad = rig();
    try {
      bad.key.take({ v: 0 });
      assert.deepEqual(refusal(bad.start()), { code: "travel_refused", fields: { reason: "key_damaged" } });
    } finally { await bad.done(); }

    const first = r.start();
    const travel = idOf(first);
    assert.deepEqual(r.start(), { data: { travel, repo: A, joined: true } }, "the same box joins the same travel");
    assert.equal(r.lease().travel, travel);
    r.advance(1000);
    assert.deepEqual(refusal(r.start("a1", "mac2")), { code: "travel_refused", fields: { reason: "away", box: BOX, back_by_ms: T0 + LEASE_MS } }, "another box");
    const other = Buffer.alloc(32, 7).toString("base64");
    assert.deepEqual(refusal(r.start("a1", BOX, other)), { code: "travel_refused", fields: { reason: "key_changed" } }, "the same box with another pinned key");
    // B is no one's: it travels on its own lease.
    assert.notEqual(idOf(r.start("b1")), travel);
    // returning: the same box gets away.
    await wentBack(r, travel);
    assert.equal(refusal(r.start()).fields.reason, "away");
  } finally { await r.done(); }
});
/** Puts a lease of the rig into `returning` with a ready back that the origin does not pull (no seal's parts exist). */
async function wentBack(r: Rig, travel: string) {
  const ready = await r.t.take(r.req("ready", { travel, dir: "back", seal: 1, count: 1 }));
  assert.deepEqual(ready, { data: {} });
  assert.equal(r.lease().state, "returning");
}

test("a local wake and a start at the same moment: the start gets in_use, or the wake gets the away text; never a Chrome while travel.json holds", async () => {
  // Order one: the wake began first (its start runs): the start finds a use.
  const one = rig();
  try {
    const w = one.reg.wake(A, { agent: true });
    const s = one.start();
    assert.equal(refusal(s).fields.reason, "in_use");
    assert.equal(await w, null);
    assert.equal(existsSync(one.file()), false);
  } finally { await one.done(); }
  // Order two: the start came first: the wake gets the away text and no Chrome starts.
  const two = rig();
  try {
    const s = two.start();
    const w = two.reg.wake(A, { agent: true });
    assert.equal(typeof await w, "string");
    assert.equal(await w, ORIGIN_TEXT.away(BOX, "10:30"));
    assert.ok("data" in s);
    assert.equal(two.kits.get(A)!.chrome.runs, false);
  } finally { await two.done(); }
  // The Mac's wake waits at the folder check before it reads the profile: the start comes in that await.
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const three = rig({ boxCheck: () => gate });
  try {
    const w = three.reg.wake(A, { agent: true });
    const s = three.start();
    assert.ok("data" in s, "the wake has started nothing yet: no use");
    release();
    assert.equal(await w, ORIGIN_TEXT.away(BOX, "10:30"));
    assert.equal(three.kits.get(A)?.chrome.runs ?? false, false, "never a Chrome while the lease holds");
    assert.equal(three.reg.has(A)?.counts() ?? false, false);
  } finally { await three.done(); }
});

test("start's check of the use and its write of travel.json have no await between them: its answer is no promise, and the part's gate reads the lease the moment it returns", async () => {
  const r = rig();
  try {
    const a = r.t.take(r.req("start", { session: "a1", scope: "m1", peer_key: PEER }));
    // A function with an await in its path returns a promise: this one has none from the use check to the write.
    assert.equal(a instanceof Promise, false, "start's answer is no promise");
    assert.equal(existsSync(r.file()), true, "the lease is on disk when start returns");
    assert.equal(r.reg.has(A)!.held(), ORIGIN_TEXT.away(BOX, "10:30"), "and the part's gate reads it at once");
    // The use check reads the part's own start too: a wake in flight is a use.
    const other = rig();
    try {
      const w = other.reg.wake(A, { use: false });
      assert.equal(refusal(other.t.take(other.req("start", { session: "a1", scope: "m1", peer_key: PEER })) as Answer).fields.reason, "in_use");
      await w;
    } finally { await other.done(); }
  } finally { await r.done(); }
});

// ---- the way out ----

test("key out: {} at once; a quiet export of the away profile (no event, no cap, no starts_held), ready out by `until`; imported out removes travel-out and sends key back", async () => {
  const r = rig({ max: 1, held: true });
  try {
    r.uses.set(B, true);
    assert.equal(await r.reg.wake(B, { use: false }), null, "B fills the cap and the gate holds the starts");
    const travel = idOf(r.start());
    const events = r.events.length;
    const s = serving(r, travel);
    const answered = await r.t.take(r.req("key", { travel, dir: "out", note: "AA==" }));
    assert.deepEqual(answered, { data: {} }, "an answer at once, also for a note that does not open");
    await s.outReceiver.ask();
    await waitFor(() => r.link.sent.some((m) => m.kind === "ready"), "ready out goes");
    await waitFor(() => s.backNotes.length === 1, "key back goes at imported out");
    await s.outReceiver.finished();
    assert.deepEqual(r.link.sent.map((m) => `${m.kind}:${String(m.body.dir)}`), ["ready:out", "key:back"], "ready out by `until`, then the note back");
    assert.deepEqual(r.boxes, [BOX, BOX]);
    assert.deepEqual(s.got, [[SIGN_IN]], "the way out carries the granted sign-in");
    assert.deepEqual(r.chromeSeen.map((c) => c.runs), [true], "the export ran in the quiet Chrome");
    assert.equal(r.kits.get(A)!.chrome.runs, false, "and it stopped again");
    assert.equal(r.kits.get(A)!.chrome.calls.at(-1), "stop travel");
    assert.deepEqual(r.events.slice(events).filter((e) => e.profile === A), [], "no event of the quiet Chrome");
    assert.equal(r.kits.get(B)!.chrome.runs, true, "B stays: the quiet start took no share of the cap");
    assert.equal(r.kits.get(B)!.chrome.calls.includes("stop cap"), false);
    assert.equal(existsSync(join(r.dir(A), OUT_FOLDER)), false, "imported out removes travel-out");
    assert.deepEqual(s.bJar.cookies.map((c) => c.name).sort(), ["sid", "tmp"]);
    for (const l of r.logs) assert.ok(!/VAL-|STORE-|PW-SECRET|user-of-/.test(l), l);
    assert.ok(r.logs.length > 0);
  } finally { await r.done(); }
});

test("a note out is repeated: the same note makes no new seal; a new note makes a new seal while travel-out holds the old one's parts no more", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    const s = serving(r, travel);
    await s.outReceiver.ask();
    await waitFor(() => r.link.sent.some((m) => m.kind === "ready"), "ready");
    const first = r.link.sent.filter((m) => m.kind === "ready").length;
    const notes = r.link.sent.filter((m) => m.kind === "key");
    assert.equal(notes.length, 1);
    // The same note again: the answer is {} and nothing is sealed again.
    const again = await r.t.take(r.req("key", { travel, dir: "out", note: String(notes[0].body.note) }));
    assert.deepEqual(again, { data: {} });
    await settle();
    assert.equal(r.link.sent.filter((m) => m.kind === "ready").length, first);
  } finally { await r.done(); }
});

// ---- the end and the renewals ----

test("the end is the receipt + 30 min; a renew at r gives max(end, r + 30 min) and end false; the wall clock does not count", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    assert.equal(r.t.away(A)!.backByMs, T0 + LEASE_MS);
    r.advance(RENEW_MS);
    const a = await r.t.take(r.req("renew", { travel, renewal: 1 }));
    assert.deepEqual(a, { data: { renewal: 1, end: false } });
    assert.equal(r.t.away(A)!.backByMs, T0 + RENEW_MS + LEASE_MS, "r + 30 min");
    // A renewal that comes later than the end that another gave: the later one holds.
    r.advance(1000);
    await r.t.take(r.req("renew", { travel, renewal: 2 }));
    assert.equal(r.t.away(A)!.backByMs, T0 + RENEW_MS + 1000 + LEASE_MS);
    // The wall clock jumps a day: the lease counts its own clock.
    r.skew(86_400_000);
    r.t.tick();
    assert.notEqual(r.t.away(A), null, "a wall jump ends nothing");
    assert.equal(r.t.away(A)!.backByMs, T0 + RENEW_MS + 1000 + LEASE_MS + 86_400_000, "its display follows the wall");
    r.advance(LEASE_MS - 1);
    r.t.tick();
    assert.notEqual(r.t.away(A), null);
    r.advance(1000 + 1);
    r.t.tick();
    assert.equal(r.t.away(A), null, "the lease ended at its own end");
  } finally { await r.done(); }
});

// ---- the way back ----

test("ready back: a quiet import, then travel.json goes, imported back and ended; the profile has the Mac's changes and each later ready is ended", async () => {
  const r = rig();
  try {
    const { travel, s } = await wentOut(r);
    // The Mac changes its state.
    s.bJar.cookies = s.bJar.cookies.filter((c) => c.name !== "tmp").map((c) => (c.name === "sid" ? { ...c, value: "VAL-sid-CHANGED" } : c));
    const before = r.link.sent.length;
    await s.backSender.note(s.backNotes[0]);
    await waitFor(() => r.last().state === "ended", "ended");
    const states = r.rows.map((x) => x.state).filter((x, i, all) => x !== all[i - 1]);
    assert.deepEqual(states, ["away", "returning", "ended"]);
    assert.equal(existsSync(r.file()), false, "travel.json goes after the import");
    const sent = r.link.sent.slice(before).map((m) => `${m.kind}:${String(m.body.dir ?? "")}`);
    assert.ok(sent.includes("imported:back"), sent.join());
    assert.ok(sent.lastIndexOf("part:back") < sent.indexOf("imported:back"));
    assert.equal(r.jar.cookies.find((c) => c.name === "sid")?.value, "VAL-sid-CHANGED");
    assert.ok(!r.jar.cookies.some((c) => c.name === "tmp"));
    assert.equal(r.t.away(A), null);
    assert.equal(r.chromeSeen.at(-1)!.runs, true, "the import ran in a quiet Chrome");
    assert.equal(r.kits.get(A)!.chrome.calls.at(-1), "stop travel");
    const write = r.kits.get(A)!.chrome.writes.at(-1);
    assert.equal(write?.what, "the end of a travel's import into it", "the import's end is the write that the stop on a Mac waits for");
    assert.ok(write!.ago >= 0 && write!.ago < 1_000, `the import ended right before the release: ${write!.ago}`);
    assert.equal(r.events.filter((e) => e.profile === A && e.kind === "ready").length, 0, "no ready of the quiet Chrome");
    const row = r.reg.rows().find((x) => x.key === A)!;
    assert.deepEqual([row.state, (row as any).travel], ["stopped", null]);
    // The same bundle is never imported twice: a later ready of the same lease is ended.
    assert.equal(refusal(await r.t.take(r.req("ready", { travel, dir: "back", seal: 2, count: 1 }))).code, "travel_ended");
    assert.equal(r.jar.commands.filter((c) => c === "Storage.clearCookies").length, 1);
    for (const l of [...r.logs, ...s.log]) assert.ok(!/VAL-|STORE-|PW-SECRET|user-of-/.test(l), l);
  } finally { await r.done(); }
});

test("ready back: returning is for at most 10 min, counted from the ready, also past the lease's end; with no import in that time it is a loss", async () => {
  const r = rig();
  try {
    const { travel } = await wentOut(r);
    r.advance(LEASE_MS - 1000);
    await wentBack(r, travel);
    r.advance(2000);
    r.t.tick();
    assert.equal(r.last().state, "returning", "past the end of the lease");
    assert.notEqual(r.t.away(A), null);
    assert.equal(r.t.away(A)!.backByMs, T0 + LEASE_MS - 1000 + RETURNING_MS, "the way back's end");
    r.advance(RETURNING_MS - 2000 - 1);
    r.t.tick();
    assert.equal(r.last().state, "returning");
    r.advance(1);
    r.t.tick();
    assert.equal(r.last().state, "lost");
    assert.equal(existsSync(r.file()), false);
    assert.equal(r.t.away(A), null);
  } finally { await r.done(); }
});

test("each loss (no ready back by the end, no import in 10 min, a gone): the profile as it left, lost, the operator's sentence with the repo, the box and HH:MM; a later ready, part or renew gets travel_ended", async () => {
  const sentence = ORIGIN_TEXT.lost(A, BOX, "10:00");
  assert.equal(sentence, `The browser state of the repo ${A} did not come back from ${BOX}: its changes there since 10:00 UTC are lost, and the repo uses its state from before the trip.`);
  for (const how of ["end", "returning", "gone", "gone failed"] as const) {
    const r = rig();
    try {
      const travel = idOf(r.start());
      if (how === "end") { r.advance(LEASE_MS); r.t.tick(); }
      else if (how === "returning") { await wentBack(r, travel); r.advance(RETURNING_MS); r.t.tick(); }
      else assert.deepEqual(await r.t.take(r.req("gone", { travel, reason: how === "gone failed" ? "failed" : "end_passed" })), { data: {} });
      assert.equal(r.last().state, "lost", how);
      assert.equal(existsSync(r.file()), false, "the profile is used as it left");
      assert.equal(r.t.away(A), null);
      assert.deepEqual(r.t.notes(), [sentence], how);
      assert.equal(await r.reg.wake(A, { agent: true }), null, "a use starts the Chrome again");
      assert.equal(r.row().state, "ready");
      for (const kind of ["ready", "part", "renew", "key", "imported", "gone"]) {
        const body: Record<string, unknown> = { travel, ...(kind === "renew" ? { renewal: 1 } : kind === "gone" ? { reason: "reboot" } : { dir: kind === "ready" ? "back" : "out", seal: 1, count: 1, index: 0, note: "AA==" }) };
        assert.equal(refusal(await r.t.take(r.req(kind, body))).code, "travel_ended", `${how}: ${kind}`);
      }
      assert.equal(r.row().state, "ready");
      // The sentence stays until the repo's next travel.
      r.advance(1_000_000);
      assert.deepEqual(r.t.notes(), [sentence]);
      await r.reg.stopAll("off");
      assert.ok("data" in r.start(), "a next travel");
      assert.deepEqual(r.t.notes(), []);
    } finally { await r.done(); }
  }
});

test("a travel of another repo or a box that is not its own is unknown; an unknown travel gets travel_unknown", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    assert.equal(refusal(await r.t.take(r.req("renew", { travel: "t-ffffffffffffffff", renewal: 1 }))).code, "travel_unknown");
    assert.equal(refusal(await r.t.take(r.req("renew", { travel, renewal: 1 }, "mac2"))).code, "travel_unknown", "another box's message");
    assert.deepEqual(r.t.holds(travel), true);
    assert.deepEqual(r.t.holds("t-ffffffffffffffff"), false);
  } finally { await r.done(); }
});

test("a failed import sends a new back note; no seal is imported twice", async () => {
  const r = rig();
  try {
    const { travel, s } = await wentOut(r);
    // The service restarts: the new object has no travel Chrome at first, so its import fails.
    let fail = true;
    const real = r.options().chrome;
    r.make({ chrome: (k: string) => (fail ? null : real(k)) });
    r.t.restore();
    r.t.connected();
    await waitFor(() => s.backNotes.length === 2, "a note after the restart");
    await s.backSender.note(s.backNotes[1]);
    await waitFor(() => s.backNotes.length === 3, "a new note after the failed import");
    assert.equal(existsSync(r.file()), true, "the lease holds: the import failed");
    assert.equal(r.jar.commands.filter((c) => c === "Storage.clearCookies").length, 0, "nothing was imported");
    assert.equal(r.kits.get(A)!.chrome.runs, false, "the quiet Chrome stopped after the failed import");
    fail = false;
    await s.backSender.note(s.backNotes[2]);
    await waitFor(() => !existsSync(r.file()), "the second import works");
    await waitFor(() => r.last().state === "ended", "ended");
    assert.equal(r.jar.commands.filter((c) => c === "Storage.clearCookies").length, 1, "one import");
    assert.equal(s.backNotes.length, 3, "no note after the import");
    // The first seal's parts, asked for after the import, get travel_ended.
    assert.equal(refusal(await r.t.take(r.req("ready", { travel: travel, dir: "back", seal: 1, count: 1 }))).code, "travel_ended");
  } finally { await r.done(); }
});

test("C12, the stops on a Mac: an import at the origin that fails in its middle still marks its end as a write, so the quiet Chrome's stop waits for it", async () => {
  const r = rig();
  try {
    const { s } = await wentOut(r);
    const real = r.options().chrome;
    const broken = (k: string) => {
      const c = real(k)!;
      return { ...c, call: async () => { throw new Error("the fake chrome fails"); }, port: { ...c.port, request: async () => { throw new Error("the fake receiver fails"); } } };
    };
    r.make({ chrome: broken as never });
    r.t.restore();
    r.t.connected();
    await waitFor(() => s.backNotes.length === 2, "a note after the restart");
    await s.backSender.note(s.backNotes[1]);
    await waitFor(() => s.backNotes.length === 3, "a new note after the failed import");
    assert.ok(r.logs.includes(`travel origin: the import of the profile ${A} failed (Error)`), r.logs.filter((l) => l.includes("import")).join("\n"));
    assert.equal(r.kits.get(A)!.chrome.calls.at(-1), "stop travel");
    assert.equal(r.kits.get(A)!.chrome.writes.at(-1)?.what, "the end of a travel's import into it", "the failed import's end is a write");
  } finally { await r.done(); }
});

// ---- the ends by the operator, a too large bundle, a failed export ----

test("travel_end back with quiet sends end back with take_back, as a back with take_back does", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    serving(r, travel);
    assert.deepEqual(r.t.end({ ...r.req("x", {}), travel, mode: "back", why: "quiet" } as Req), { data: {} });
    await waitFor(() => r.ended.length === 1, "end back goes");
    assert.deepEqual(r.ended[0], { travel, mode: "back", reason: "take_back" });
  } finally { await r.done(); }
});

test("travel_end back: end back with take_back, and renew answers end true until ready back; a drop by the operator ends the lease at once with end drop and discard", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    serving(r, travel);
    assert.deepEqual(r.t.end({ ...r.req("x", {}), travel, mode: "back", why: "take_back" } as Req), { data: {} });
    await waitFor(() => r.ended.length === 1, "end back goes");
    assert.deepEqual(r.ended[0], { travel, mode: "back", reason: "take_back" });
    assert.equal(r.boxes.at(-1), BOX);
    assert.deepEqual(await r.t.take(r.req("renew", { travel, renewal: 1 })), { data: { renewal: 1, end: true } });
    assert.equal(r.t.away(A) !== null, true, "the lease holds until ready back");
    // A drop (the operator, by the web): the lease ends at once.
    const other = rig();
    try {
      const t2 = idOf(other.start());
      serving(other, t2);
      assert.deepEqual(other.t.end({ ...other.req("x", {}), travel: t2, mode: "drop", why: "discard" } as Req), { data: {} });
      assert.equal(existsSync(other.file()), false, "at once");
      assert.equal(other.t.away(A), null);
      await waitFor(() => other.ended.length === 1, "end drop goes");
      assert.deepEqual(other.ended[0], { travel: t2, mode: "drop", reason: "discard" });
      assert.equal(refusal(await other.t.take(other.req("renew", { travel: t2, renewal: 1 }))).code, "travel_ended");
      assert.equal(other.last().state, "ended");
    } finally { await other.done(); }
  } finally { await r.done(); }
});

test("a bundle over 64 MiB ends the travel with end drop, too_large and mib; a failed export ends it with end drop and failed; the profile is free", async () => {
  const big = rig();
  try {
    big.jar.cookies = [{ ...COOKIES[0], value: "x".repeat(67_200_000) }];
    const travel = idOf(big.start());
    const s = serving(big, travel);
    await s.outReceiver.ask();
    await waitFor(() => big.ended.length === 1, "end drop goes");
    assert.deepEqual(big.ended[0], { travel, mode: "drop", reason: "too_large", mib: 65 });
    assert.equal(existsSync(big.file()), false);
    assert.equal(big.t.away(A), null);
    assert.equal(big.kits.get(A)!.chrome.runs, false);
    assert.equal(refusal(await big.t.take(big.req("renew", { travel, renewal: 1 }))).code, "travel_ended");
  } finally { await big.done(); }
  const bad = rig();
  try {
    bad.recv.features.delete("export_storage");
    const travel = idOf(bad.start());
    const s = serving(bad, travel);
    await s.outReceiver.ask();
    await waitFor(() => bad.ended.length === 1, "end drop goes");
    assert.deepEqual(bad.ended[0], { travel, mode: "drop", reason: "failed" });
    assert.equal(existsSync(bad.file()), false);
    assert.equal(bad.kits.get(A)!.chrome.runs, false);
    for (const l of bad.logs) assert.ok(!/VAL-|STORE-/.test(l), l);
  } finally { await bad.done(); }
});

test("the operator's sentences name a locked store and each origin over 8 MiB; they go with the repo's next travel", async () => {
  const r = rig();
  try {
    r.ctl.signIns = "locked";
    r.recv.storages.set("https://a.example", { tooLarge: { stage: "size", bytes: 9_000_000, largest: null } } as any);
    const travel = idOf(r.start());
    const s = serving(r, travel);
    await s.outReceiver.ask();
    await waitFor(() => s.got.length === 1, "the Mac imports");
    assert.deepEqual(r.t.notes(), [ORIGIN_TEXT.locked(A, BOX), ORIGIN_TEXT.tooLargeOrigin(A, BOX, "https://a.example")]);
    assert.match(ORIGIN_TEXT.locked(A, BOX), /locked/);
    assert.match(ORIGIN_TEXT.tooLargeOrigin(A, BOX, "https://a.example"), /8 MiB/);
    assert.deepEqual(s.got, [[]], "no sign-in went");
  } finally { await r.done(); }
});

// ---- a restart ----

test("a restart: travel.json holds the profile away for a whole lease from the start, travel-out answers pulls, a new back note goes after travel_key", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    r.advance(25 * 60_000);
    const s = serving(r, travel, { holdOut: true });
    // The way out is sealed but the Mac has not pulled yet.
    await s.outReceiver.ask();
    await waitFor(() => s.held.length === 1, "ready out");
    const ready = s.held[0];
    assert.equal(readdirSync(join(r.dir(A), OUT_FOLDER)).some((f) => f.endsWith(".part")), true);
    // The service restarts: a new object over the same folder.
    const keep = r.link.sent.length;
    r.make();
    r.t.restore();
    assert.equal(r.t.away(A)!.box, BOX);
    assert.equal(r.t.away(A)!.backByMs, T0 + 25 * 60_000 + LEASE_MS, "a whole lease from the start of the service");
    assert.equal(r.reg.rows().find((x) => x.key === A)!.state, "stopped");
    assert.equal(r.t.awayText(A), ORIGIN_TEXT.away(BOX, "10:55"));
    assert.equal(r.reg.has(A)!.held(), r.t.awayText(A), "the part's gate reads it");
    assert.equal(r.row().travel, travel);
    // travel-out still answers the pulls.
    const part = await r.t.take(r.req("part", { travel, dir: "out", seal: ready.seal, index: 0 }));
    assert.ok("data" in part, JSON.stringify(part));
    assert.equal((part as any).data.count, ready.count);
    // The way out is not confirmed yet: no back note. At the Mac's import, the note goes.
    r.t.connected();
    await settle();
    assert.equal(s.backNotes.length, 0);
    assert.deepEqual(await r.t.take(r.req("imported", { travel, dir: "out", seal: ready.seal })), { data: {} });
    await waitFor(() => s.backNotes.length === 1, "the back note");
    assert.equal(existsSync(join(r.dir(A), OUT_FOLDER)), false);
    // Another start of the service, after the way out was confirmed: the note goes after travel_key.
    r.make();
    r.t.restore();
    r.t.connected();
    await waitFor(() => s.backNotes.length === 2, "a new back note after each start");
    assert.notEqual(s.backNotes[0], s.backNotes[1], "a new own key for each note");
    assert.ok(r.link.sent.length > keep);
    assert.equal(r.reg.has(A)!.held(), r.t.awayText(A));
  } finally { await r.done(); }
});

test("a damaged travel.json counts as a loss: the profile as it left, a lost row, the damaged-record sentence, and the file goes", async () => {
  const r = rig();
  try {
    writeFileSync(r.file(), "{ not json", { mode: 0o600 });
    const t = r.make();
    t.restore();
    assert.equal(t.away(A), null);
    assert.equal(existsSync(r.file()), false);
    assert.ok(r.logs.some((l) => /travel\.json/.test(l)));
    assert.equal(r.last().state, "lost");
    assert.equal(r.last().repo, A);
    assert.deepEqual(t.notes(), [`The travel record of the repo ${A} was damaged: the repo uses its state from before the trip, and its changes on another box, if any, are lost.`]);
    assert.equal(t.notes()[0], ORIGIN_TEXT.damaged(A));
    assert.equal(await r.reg.wake(A, { agent: true }), null, "the profile starts for a use again");
    // A file that is no regular file is damaged too.
    const other = rig();
    try {
      mkdirSync(other.file(), { recursive: true });
      const t2 = other.make();
      t2.restore();
      assert.equal(t2.away(A), null);
      assert.deepEqual(t2.notes(), [ORIGIN_TEXT.damaged(A)]);
    } finally { await other.done(); }
  } finally { await r.done(); }
});

test("a read error that is not ENOENT keeps the profile held away, logs once, and reads again at each tick", async (t) => {
  const r = rig();
  const lease: OriginLease = { v: 1, travel: "t-0123456789abcdef", box: BOX, peer_key: PEER, state: "away", out_seal: 0, started_at: new Date(T0).toISOString() };
  writeFileSync(r.file(), JSON.stringify(lease), { mode: 0o600 });
  const { chmodSync } = await import("node:fs");
  try {
    chmodSync(r.dir(A), 0o000);
    const o = r.make();
    o.restore();
    assert.notEqual(o.away(A), null, "fail closed: the profile stays away");
    assert.match(o.awayText(A)!, /on another box now/);
    assert.equal(await r.reg.wake(A, { agent: true }), o.awayText(A));
    assert.deepEqual(o.rows(), [], "no row of a lease that is not read");
    const sentence = `The travel record of the repo ${A} cannot be read: this repo's agent browser stays on hold until it can (the agent browser tries again every 15 seconds).`;
    assert.equal(ORIGIN_TEXT.unreadable(A, 15), sentence);
    assert.equal(TICK_MS, 15_000);
    assert.deepEqual(o.notes(), [sentence], "operator_text holds it while the read fails");
    o.tick(); o.tick();
    assert.equal(r.logs.filter((l) => /cannot be read/.test(l)).length, 1, "logged once");
    chmodSync(r.dir(A), 0o700);
    o.tick();
    assert.equal(o.away(A)!.box, BOX, "the lease is read at the next tick");
    assert.deepEqual(o.notes(), [], "the sentence goes after a good read");
    assert.equal(o.rows().length, 1);
    // And an error that goes with the file gone: the profile is free.
    chmodSync(r.dir(A), 0o000);
    const o2 = r.make();
    o2.restore();
    assert.notEqual(o2.away(A), null);
    assert.equal(o2.notes().length, 1);
    chmodSync(r.dir(A), 0o700);
    rmSync(r.file());
    o2.tick();
    assert.equal(o2.away(A), null);
    assert.deepEqual(o2.notes(), []);
  } finally { chmodSync(r.dir(A), 0o700); await r.done(); }
  void t;
});

/** A way-back import that is slow: it waits at A's receiver until `release()`, then goes on (or fails). */
async function slowImport(r: Rig, s: ReturnType<typeof serving>, fails: boolean) {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  const real = r.recv.request.bind(r.recv);
  let started = false;
  r.recv.request = async (op: string, body: Record<string, unknown>, ms: number) => {
    if (op === "import") { started = true; await gate; if (fails) throw new Error("the receiver failed"); }
    return real(op, body, ms);
  };
  await s.backSender.note(s.backNotes[0]);
  await waitFor(() => started, "the import runs");
  assert.equal(r.kits.get(A)!.chrome.runs, true);
  return release;
}

test("a loss during a slow import that then succeeds: the gate stays while it writes, no local use joins the quiet Chrome, and the travel ends as a normal end (ended, imported back, no lost row, no lost sentence)", async () => {
  const r = rig();
  try {
    const { travel, s } = await wentOut(r);
    const release = await slowImport(r, s, false);
    r.advance(RETURNING_MS + 1);
    r.t.tick();
    assert.notEqual(r.t.away(A), null, "the gate stays while the import writes");
    assert.equal(existsSync(r.file()), true);
    assert.equal(await r.reg.wake(A, { agent: true }), r.t.awayText(A), "no local use joins the quiet Chrome");
    assert.equal(r.last().state, "returning", "no row yet");
    assert.equal(refusal(await r.t.take(r.req("renew", { travel, renewal: 1 }))).code, "travel_ended");
    release();
    await waitFor(() => r.last().state === "ended", "ended");
    assert.equal(r.rows.some((x) => x.state === "lost"), false, "no lost row");
    assert.deepEqual(r.t.notes(), [], "no lost sentence");
    assert.equal(existsSync(r.file()), false);
    assert.equal(r.t.away(A), null);
    assert.equal(r.kits.get(A)!.chrome.runs, false, "the quiet Chrome stopped first");
    assert.equal(r.kits.get(A)!.chrome.calls.at(-1), "stop travel");
    assert.ok(r.link.sent.some((m) => m.kind === "imported" && m.body.dir === "back"), "imported back goes");
    assert.equal(r.jar.cookies.find((c) => c.name === "sid")?.value, "VAL-sid-1");
    assert.equal(await r.reg.wake(A, { agent: true }), null);
    // A gone during the import ends the same way.
  } finally { await r.done(); }
  const g = rig();
  try {
    const { travel, s } = await wentOut(g);
    const release = await slowImport(g, s, false);
    assert.deepEqual(await g.t.take(g.req("gone", { travel, reason: "end_passed" })), { data: {} });
    assert.notEqual(g.t.away(A), null);
    release();
    await waitFor(() => g.last().state === "ended", "ended after a gone");
    assert.equal(g.rows.some((x) => x.state === "lost"), false);
    assert.deepEqual(g.t.notes(), []);
  } finally { await g.done(); }
});

test("a loss during a slow import that fails stands: lost, with the lost sentence, after the import has ended", async () => {
  const r = rig();
  try {
    const { s } = await wentOut(r);
    const release = await slowImport(r, s, true);
    r.advance(RETURNING_MS + 1);
    r.t.tick();
    assert.notEqual(r.t.away(A), null);
    release();
    await waitFor(() => r.last().state === "lost", "lost");
    assert.equal(existsSync(r.file()), false);
    assert.equal(r.t.away(A), null);
    assert.equal(r.kits.get(A)!.chrome.calls.at(-1), "stop travel");
    assert.deepEqual(r.t.notes(), [ORIGIN_TEXT.lost(A, BOX, "10:00")]);
    assert.equal(await r.reg.wake(A, { agent: true }), null);
  } finally { await r.done(); }
});

test("a drop during the seal stops the sender first: the gate stays until the export ends, and no part is left in travel-out", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    const s = serving(r, travel);
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    const real = r.recv.request.bind(r.recv);
    let started = false;
    r.recv.request = async (op: string, body: Record<string, unknown>, ms: number) => { if (op === "export_storage") { started = true; await gate; } return real(op, body, ms); };
    void s.outReceiver.ask();
    await waitFor(() => started, "the export runs");
    assert.deepEqual(r.t.end({ ...r.req("x", {}), travel, mode: "drop", why: "discard" } as Req), { data: {} });
    assert.notEqual(r.t.away(A), null, "the gate stays while the export runs");
    assert.equal(await r.reg.wake(A, { agent: true }), r.t.awayText(A));
    release();
    await waitFor(() => r.t.away(A) === null, "lifted after the export");
    await settle();
    assert.equal(existsSync(join(r.dir(A), OUT_FOLDER)), false, "no part left behind");
    assert.equal(r.link.sent.some((m) => m.kind === "ready"), false, "no ready of a dropped travel");
    assert.equal(r.last().state, "ended");
  } finally { await r.done(); }
});

test("an unlink failure of travel.json in a loss is retried at the next tick, and the profile stays held until the file is gone", async () => {
  const r = rig();
  const { chmodSync } = await import("node:fs");
  try {
    const travel = idOf(r.start());
    chmodSync(r.dir(A), 0o500);
    assert.deepEqual(await r.t.take(r.req("gone", { travel, reason: "reboot" })), { data: {} });
    assert.notEqual(r.t.away(A), null, "the profile stays held");
    assert.equal(r.rows.some((x) => x.state === "lost"), false);
    assert.equal(refusal(await r.t.take(r.req("renew", { travel, renewal: 1 }))).code, "travel_ended", "a message of the lost travel is ended");
    assert.ok(r.logs.some((l) => /cannot be removed/.test(l)));
    chmodSync(r.dir(A), 0o700);
    r.t.tick();
    assert.equal(r.t.away(A), null);
    assert.equal(existsSync(r.file()), false);
    assert.equal(r.last().state, "lost");
    assert.deepEqual(r.t.notes(), [ORIGIN_TEXT.lost(A, BOX, "10:00")]);
  } finally { chmodSync(r.dir(A), 0o700); await r.done(); }
});

test("the operator's texts: the locked store's sentence names the Browser pane; the damaged record's sentence is verbatim", () => {
  assert.equal(ORIGIN_TEXT.locked("<repo>", "<box>"), "The stored sign-ins of the repo <repo> did not travel to <box>: the store of sign-ins was locked. Unlock it in the Browser pane before the next travel.");
  assert.equal(ORIGIN_TEXT.damaged("<repo>"), "The travel record of the repo <repo> was damaged: the repo uses its state from before the trip, and its changes on another box, if any, are lost.");
});

test("the rows: an away travel has its row with role origin, the parts and back_by_ms; the profile's row says stopped with the away text and the travel", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    const rows = r.t.rows();
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], { travel, role: "origin", box: BOX, repo: A, state: "away", parts: { done: 0, all: 0 }, back_by_ms: T0 + LEASE_MS, since: T0, at: rows[0].at });
    assert.match(rows[0].at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
    assert.equal(r.t.holds(travel), true);
    const row = r.row();
    assert.deepEqual([row.state, row.agent_text, row.travel, row.pid], ["stopped", ORIGIN_TEXT.away(BOX, "10:30"), travel, null]);
    assert.equal((r.reg.rows().find((x) => x.key === B) as any).travel, null);
  } finally { await r.done(); }
});

test("no log line holds a part, a note, a travel's key, a cookie value or a sign-in value", async () => {
  const r = rig();
  try {
    const { s } = await wentOut(r);
    await s.backSender.note(s.backNotes[0]);
    await waitFor(() => r.last().state === "ended", "done");
    const secrets = ["VAL-", "STORE-", "PW-SECRET", "user-of-", PEER, r.key.me()!.pub.toString("base64"), ...s.backNotes];
    assert.ok(r.logs.length > 0);
    for (const l of r.logs) for (const x of secrets) assert.ok(!l.includes(x), `a log line holds a secret: ${l}`);
  } finally { await r.done(); }
});

const fitsEvent = (row: TravelRow) => travelEventFits({ t: "ev", ev: "travel", ...row });

test("each row that the origin emits or lists, in each state (away, returning, ended, lost), passes travelEventFits, and a done row keeps the travel's last back_by_ms", async () => {
  const ended = rig();
  try {
    const { travel, s } = await wentOut(ended);
    assert.ok(ended.t.rows().every(fitsEvent));
    await wentBack(ended, travel);
    const returning = ended.t.rows()[0];
    assert.equal(returning.state, "returning");
    await s.backSender.note(s.backNotes[0]);
    await waitFor(() => ended.last().state === "ended", "ended");
    assert.deepEqual([...new Set(ended.rows.map((x) => x.state))], ["away", "returning", "ended"]);
    for (const row of [...ended.rows, ...ended.t.rows()]) assert.ok(fitsEvent(row), `${row.state}: ${JSON.stringify(row)}`);
    for (const row of [...ended.rows, ...ended.t.rows()]) assert.equal(row.since, T0, `${row.state}: since is the trip's start`);
    assert.equal(ended.t.rows()[0].back_by_ms, returning.back_by_ms, "the last back_by_ms of the travel");
  } finally { await ended.done(); }
  const lost = rig();
  try {
    idOf(lost.start());
    lost.advance(LEASE_MS);
    lost.t.tick();
    assert.equal(lost.last().state, "lost");
    for (const row of [...lost.rows, ...lost.t.rows()]) assert.ok(fitsEvent(row), `${row.state}: ${JSON.stringify(row)}`);
    for (const row of [...lost.rows, ...lost.t.rows()]) assert.equal(row.since, T0, `${row.state}: since is the trip's start`);
    assert.equal(lost.t.rows()[0].back_by_ms, T0 + LEASE_MS);
  } finally { await lost.done(); }
});

test("a row with no since, or a since that is no integer from 0 up, fails travelEventFits; at the serving box since is null", () => {
  const row = { t: "ev", ev: "travel", travel: "t-0123456789abcdef", role: "origin", box: BOX, repo: A, state: "away", parts: { done: 0, all: 0 }, back_by_ms: T0 + LEASE_MS, since: T0, at: new Date(T0).toISOString() };
  assert.ok(travelEventFits(row));
  const { since: _since, ...none } = row;
  assert.ok(!travelEventFits(none), "no since");
  for (const bad of [null, "1", 1.5, -1, undefined]) assert.ok(!travelEventFits({ ...row, since: bad }), `since ${String(bad)}`);
  const serving = { ...row, role: "serving", scopes: [], state: "live", back_by_ms: null, since: null };
  assert.ok(travelEventFits(serving));
  assert.ok(!travelEventFits({ ...serving, since: T0 }), "an integer since at the serving box");
  const { since: _s2, ...servingNone } = serving;
  assert.ok(!travelEventFits(servingNone), "no since at the serving box");
});

test("a restart before the first seal sends no back note: the way out is confirmed only after a seal was written and its parts are gone", async () => {
  const r = rig();
  try {
    idOf(r.start());
    assert.equal(r.lease().out_seal, 0);
    r.make();
    r.t.restore();
    r.t.connected();
    await settle();
    assert.deepEqual(r.link.sent.filter((m) => m.kind === "key"), [], "no note back before the way out is imported");
  } finally { await r.done(); }
});

test("at the service's start a profile with no travel.json and a travel-out folder loses that folder only; a link goes as a link; a profile with a lease stays away", async () => {
  const r = rig();
  try {
    const out = join(r.dir(A), OUT_FOLDER);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "1-0.part"), "sealed");
    writeFileSync(join(r.dir(A), "keep.txt"), "mine");
    // B has a link in place of the folder: its target is no one's business.
    const target = join(r.root, "elsewhere");
    mkdirSync(target);
    writeFileSync(join(target, "x"), "x");
    symlinkSync(target, join(r.dir(B), OUT_FOLDER));
    r.make();
    r.t.restore();
    assert.equal(existsSync(out), false);
    assert.equal(readFileSync(join(r.dir(A), "keep.txt"), "utf8"), "mine", "only that folder");
    assert.equal(lstatSync(join(r.dir(B), OUT_FOLDER), { throwIfNoEntry: false }), undefined);
    assert.equal(readFileSync(join(target, "x"), "utf8"), "x", "the link's target stays");
    assert.equal(r.t.away(A), null);
    // A profile whose lease is on disk is still away.
    const travel = idOf(r.start());
    r.make();
    r.t.restore();
    assert.equal(r.t.away(A)!.box, BOX);
    assert.equal(r.lease().travel, travel);
  } finally { await r.done(); }
});

// ---- The pay key and the card's seal (C12, the pay key and the card's seal) ----

const b64 = (b: Buffer) => b.toString("base64");
const testCard = (): CardBuffers => ({ holder: Buffer.from("A Tester"), number: Buffer.from("4242424242424242"), expiry: Buffer.from("12/34"), csc: Buffer.from("123"), postal: Buffer.from("12345") });
const isZero = (c: CardBuffers) => [c.holder, c.number, c.expiry, c.csc, c.postal].every((x) => x.every((y) => y === 0));
const ASK = { request: "00ff00ff00ff00ff", origin: "https://shop.example", amount: "12.50", currency: "USD", card: "test card", order: "ab".repeat(32) };

test("the pay key of the note is pinned in travel.json (0600, public); a Mac that sends none leaves no key", async () => {
  const r = rig();
  try {
    const PAY = new PayKey();
    const travel = idOf(r.start());
    const s = serving(r, travel, { pay: () => PAY.pub() });
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    assert.equal(r.lease().pay_key, b64(PAY.pub()!));
    assert.equal(statSync(r.file()).mode & 0o777, 0o600);
    assert.ok(r.t.payKeyOf(travel)!.equals(PAY.pub()!));
    assert.equal(r.t.payKeyOf("t-0000000000000000"), null);
    assert.ok(!readFileSync(r.file(), "utf8").includes("secret"));
  } finally { await r.done(); }
  const q = rig();
  try {
    const travel = idOf(q.start());
    const s = serving(q, travel);
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    assert.ok(!("pay_key" in q.lease()));
    assert.equal(q.t.payKeyOf(travel), null);
  } finally { await q.done(); }
});

test("a new seal of the way out pins the newest note's key, and a note with none removes it; after imported no new key is taken", async () => {
  const r = rig();
  try {
    const one = new PayKey(), two = new PayKey(), late = new PayKey();
    let pay: Buffer | null = one.pub();
    const travel = idOf(r.start());
    // The origin's `ready` waits: the way out is sealed but not imported (a restart of the Mac during the way out).
    const s = serving(r, travel, { holdOut: true, pay: () => pay });
    await s.outReceiver.ask();
    await waitFor(() => r.lease().pay_key === b64(one.pub()!), "the first note's key");
    pay = two.pub();
    await s.outReceiver.ask();
    await waitFor(() => r.lease().pay_key === b64(two.pub()!), "the newest note's key");
    pay = null;
    await s.outReceiver.ask();
    await waitFor(() => !("pay_key" in r.lease()), "no key in the newest note");
    assert.equal(r.t.payKeyOf(travel), null);
    pay = two.pub();
    await s.outReceiver.ask();
    await waitFor(() => r.lease().pay_key === b64(two.pub()!), "a key again");
    // The way out runs to its import: the travel is live.
    const last = s.held.at(-1)!;
    s.outReceiver.ready(last.seal as number, last.count as number);
    await waitFor(() => s.backNotes.length === 1, "imported");
    await s.outReceiver.finished();
    // A note after `imported` (a replay or a late one) changes no pay key.
    const own = new PayKey();
    const note = sealNote(s.bindingOf("out"), own.pub()!, SERVING, r.key.me()!.pub, late.pub());
    const answer = r.t.take(r.req("key", { travel, dir: "out", note })) as Answer;
    assert.ok("data" in answer);
    await settle(); await settle();
    assert.equal(r.lease().pay_key, b64(two.pub()!));
    assert.ok(r.t.payKeyOf(travel)!.equals(two.pub()!));
  } finally { await r.done(); }
});

test("an older travel.json with no pay key reads; one with a pay key keeps it over a restart; a pay key that is no key reads as no pinned key and the travel stays", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    r.make();
    r.t.restore();
    assert.equal(r.t.away(A)!.box, BOX);
    assert.equal(r.t.payKeyOf(travel), null);
    const PAY = new PayKey();
    writeFileSync(r.file(), JSON.stringify({ ...r.lease(), pay_key: b64(PAY.pub()!) }), { mode: 0o600 });
    r.make();
    r.t.restore();
    assert.equal(r.t.away(A)!.box, BOX);
    assert.ok(r.t.payKeyOf(travel)!.equals(PAY.pub()!));
    writeFileSync(r.file(), JSON.stringify({ ...r.lease(), pay_key: "AAAA" }), { mode: 0o600 });
    r.make();
    r.t.restore();
    assert.ok(!r.logs.some((l) => l.includes("is damaged")), "the record is not damaged");
    assert.ok(r.logs.some((l) => l.includes("pay key that is no key") && !l.includes("AAAA")), "one line with no value");
    assert.equal(r.t.away(A)!.box, BOX, "the travel stays");
    assert.equal(r.t.payKeyOf(travel), null);
    assert.throws(() => r.t.sealCard(travel, ASK, testCard()), /no pay key is pinned/);
  } finally { await r.done(); }
});

test("the ids of the sealed requests survive a restart in travel.json: a second seal of the same request refuses; an older file with none reads", async () => {
  const r = rig();
  try {
    const PAY = new PayKey();
    const travel = idOf(r.start());
    const s = serving(r, travel, { pay: () => PAY.pub() });
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    assert.ok(r.t.sealCard(travel, ASK, testCard()).length > 0);
    assert.deepEqual(r.lease().sealed, [ASK.request]);
    assert.ok(!readFileSync(r.file(), "utf8").includes("4242"));
    r.make();
    r.t.restore();
    assert.ok(r.t.payKeyOf(travel)!.equals(PAY.pub()!));
    const again = testCard();
    assert.throws(() => r.t.sealCard(travel, ASK, again), /the request's card was sealed/);
    assert.ok(isZero(again));
    assert.ok(r.t.sealCard(travel, { ...ASK, request: "00ff00ff00ff00fe" }, testCard()).length > 0, "another request seals");
    for (let i = 0; i < 300; i++) r.t.sealCard(travel, { ...ASK, request: i.toString(16).padStart(16, "0") }, testCard());
    const ids = r.lease().sealed!;
    assert.equal(ids.length, 256);
    assert.equal(ids[255], (299).toString(16).padStart(16, "0"));
    assert.ok(!ids.includes(ASK.request), "the oldest are dropped first");
  } finally { await r.done(); }
});

test("the card's seal at the origin: from the origin's travel key to the pinned pay key, once for each request; the Mac's open reads it; the buffers are zeros", async () => {
  const r = rig();
  try {
    const PAY = new PayKey();
    const travel = idOf(r.start());
    const s = serving(r, travel, { pay: () => PAY.pub() });
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    const c = testCard();
    const sealed = r.t.sealCard(travel, ASK, c);
    assert.ok(isZero(c), "the origin's buffers are zeros");
    const b: CardBinding = { travel, repo: A, ...ASK, originKey: r.key.me()!.pub, servingKey: SERVING.pub };
    const opened = openCard(b, sealed, PAY.pair()!, r.key.me()!.pub);
    assert.equal(opened.number.toString(), "4242424242424242");
    assert.throws(() => openCard({ ...b, amount: "12.51" }, sealed, PAY.pair()!, r.key.me()!.pub));
    const again = testCard();
    assert.throws(() => r.t.sealCard(travel, ASK, again), /the request's card was sealed/);
    assert.ok(isZero(again), "a second seal leaves zeros too");
    assert.ok(!r.logs.some((l) => l.includes("4242") || l.includes(sealed.slice(0, 16))));
    assert.ok(r.t.sealCard(travel, { ...ASK, request: "00ff00ff00ff00fe" }, testCard()).length > 0, "another request seals");
  } finally { await r.done(); }
});

test("no seal with no pay key pinned, an unknown travel or an ended one; the card's buffers are zeros even so", async () => {
  const r = rig();
  try {
    const travel = idOf(r.start());
    const s = serving(r, travel);
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    for (const t of [travel, "t-0000000000000000"]) {
      const c = testCard();
      assert.throws(() => r.t.sealCard(t, ASK, c), /no pay key is pinned/);
      assert.ok(isZero(c));
    }
  } finally { await r.done(); }
  const q = rig();
  try {
    const PAY = new PayKey();
    const travel = idOf(q.start());
    const s = serving(q, travel, { pay: () => PAY.pub() });
    await s.outReceiver.ask();
    await waitFor(() => s.backNotes.length === 1, "the way out ran");
    q.t.end(q.req("travel_end", { travel, mode: "drop", why: "discard" }) as Req);
    const c = testCard();
    assert.throws(() => q.t.sealCard(travel, ASK, c), /no pay key is pinned/);
    assert.ok(isZero(c));
  } finally { await q.done(); }
});
