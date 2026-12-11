// The control door's travel lines (C12, the repo profiles, the travel): the field rules of the five ops, their kinds,
// travel_end's provenance, a refusal's line, the routing of travel_take to the origin's or the serving box's role, the
// status keys and the hello's feature, and the vectors' travel lines through a real door.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkRequest, ControlDoor, travelEventFits, travelFieldFits, type Admit, type Answer, type DaemonPeer, type Req } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { isTravelKey, TRAVEL_FEATURE, TRAVEL_ON, TravelPart, type TravelRole, type TravelRow } from "../src/service/travel/part.ts";
import { DAEMON_HELLO, daemonClient, type DaemonClient } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const V = control.travel;
const AGENT_DOOR = "/run/user/1000/agent-browser/cdp.sock";
const admitAll: Admit = async () => ({ ok: true });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };

/** A fake role: it answers from `answers` (by the request's id), else `{}`; it records what reached it. */
class FakeRole implements TravelRole {
  readonly took: Req[] = [];
  readonly ended: Req[] = [];
  connects = 0;
  readonly held: string[];
  readonly answers: Map<string, Answer>;
  readonly rowsNow: TravelRow[];
  readonly sentences: string[];
  constructor(held: string[], answers: Map<string, Answer> = new Map(), rowsNow: TravelRow[] = [], sentences: string[] = []) {
    this.held = held; this.answers = answers; this.rowsNow = rowsNow; this.sentences = sentences;
  }
  take(req: Req): Answer { this.took.push(req); return this.answers.get(req.id) ?? { data: {} }; }
  end(req: Req): Answer { this.ended.push(req); return this.answers.get(req.id) ?? { data: {} }; }
  holds(travel: string): boolean { return this.held.includes(travel); }
  rows(): TravelRow[] { return this.rowsNow; }
  notes(): string[] { return this.sentences; }
  connected(): void { this.connects++; }
}

/** A res line's answer for a fake role. */
const answerOf = (res: any): Answer => (res.ok ? { data: res.data } : { error: res.error, ...(res.refusal ? { refusal: res.refusal } : {}) } as Answer);

function rig(o: { feature?: boolean; answers?: Map<string, Answer>; serving?: boolean; random?: (n: number) => Buffer } = {}) {
  const logs: string[] = [];
  const key = new TravelKey({ random: o.random });
  const carrier = new TravelCarrier({ log: (l) => logs.push(l), random: () => Buffer.from("0a1b2c3d", "hex") });
  const origin = new FakeRole(V.holds.origin, o.answers, [V.status.travels[0]], ["a sentence of the origin's role."]);
  const serving = new FakeRole(V.holds.serving, o.answers, [V.status.travels[1]]);
  const part = new TravelPart({ key, carrier, origin, serving: o.serving === false ? null : serving, feature: o.feature ?? true, log: (l) => logs.push(l) });
  const svc = new Stage1a({ agentDoor: { url: (s) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part] });
  // One daemon connection that got travel_key: C12, the daemon keeps one connection; the travel's ops count only there.
  const peer: DaemonPeer = { features: ["travel"], closed: new Promise<void>(() => {}) };
  const bind = async () => {
    part.onHello(() => {}, peer);
    await svc.handle({ t: "req", id: "bind", op: "travel_key", by: { kind: "daemon", user: "ann", via: "daemon" }, key: V.keyFile } as Req, peer);
    await flush();
  };
  return { logs, key, carrier, origin, serving, part, svc, peer, bind };
}

async function openDoor(svc: Stage1a, logs: string[]) {
  const dir = tempDir("travel-door-");
  const path = join(dir, "control.sock");
  const door = await ControlDoor.open({ path, admit: admitAll, handler: svc, log: (l) => logs.push(l) });
  return { path, close: async () => { await door.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
async function client(path: string, features: string[] = ["travel"]): Promise<DaemonClient> {
  const c = await daemonClient(path);
  await c.next();
  c.send({ ...DAEMON_HELLO, features });
  return c;
}
/** The answer of one request through the door's checks and the service, as the door writes it. */
async function through(svc: Stage1a, req: any, from?: DaemonPeer): Promise<any> {
  const error = checkRequest(req, (op) => svc.has(op));
  if (error) return { t: "res", id: req.id, ok: false, error };
  const a = await svc.handle(req, from);
  return "error" in a ? { t: "res", id: req.id, ok: false, error: a.error, ...(a.refusal ? { refusal: a.refusal } : {}) } : { t: "res", id: req.id, ok: true, data: a.data };
}
const fixedRandom = () => Buffer.from(Buffer.from(V.keyFile.secret, "base64"));

test("each op's fields by travelFieldFits: the box pattern, `t-` and 16 hex, dir, seal, count, index, renewal, a note of 4096 characters, a part of 524288 bytes, a 32-byte peer_key", () => {
  const yes: [string, unknown][] = [
    ["box", "mac1"], ["box", "Mac-Studio.local"], ["travel", "t-0123456789abcdef"], ["dir", "out"], ["dir", "back"],
    ["seal", 1], ["seal", 2 ** 31 - 1], ["count", 1], ["count", 256], ["index", 0], ["index", 255], ["renewal", 1], ["renewal", 2 ** 40],
    ["note", "A".repeat(4096)], ["note", "QQ=="], ["part", Buffer.alloc(524288, 1).toString("base64")], ["peer_key", Buffer.alloc(32, 9).toString("base64")],
    ["mode", "back"], ["mode", "drop"], ["why", "quiet"], ["why", "serve_off"], ["mib", 70], ["session", "fix-login"], ["send", "s-0a1b2c3d-1"], ["send", "s-ffffffff-1234567890123456"],
    ["outcome", "too_old"], ["code", null], ["code", "travel_refused"], ["data", {}], ["kind", "start"], ["kind", "gone"], ["key", null], ["key", { v: 0 }],
  ];
  const no: [string, unknown][] = [
    ["box", "mac/1"], ["box", "jobs"], ["box", "JOBS"], ["box", ""], ["box", { hosts: [], cookie_names: [] }], ["travel", "t-0123456789ABCDEF"], ["travel", "t-0123456789abcde"], ["travel", "u-0123456789abcdef"],
    ["dir", "in"], ["seal", 0], ["seal", 2 ** 31], ["seal", 1.5], ["count", 0], ["count", 257], ["index", -1], ["index", 256], ["renewal", 0], ["renewal", "1"],
    ["note", "A".repeat(4097)], ["note", "not base64!"], ["note", "QQ"], ["note", ""], ["part", Buffer.alloc(524289, 1).toString("base64")], ["part", "-_-_"],
    ["peer_key", Buffer.alloc(31, 9).toString("base64")], ["peer_key", Buffer.alloc(32, 255).toString("base64url")], ["mode", "now"], ["why", "bored"], ["mib", -1], ["mib", 1.5],
    ["session", "a b"], ["session", "box/session"], ["send", ""], ["send", "s-1"], ["send", "s-0A1B2C3D-1"], ["send", "s-0a1b2c3d-0"], ["send", "s-0a1b2c3d-1\n"], ["outcome", "lost"], ["code", "Travel Refused"], ["data", []], ["data", null],
    ["kind", "Start"], ["kind", 1], ["kind", "move"], ["key", "key"],
  ];
  for (const [f, v] of yes) assert.equal(travelFieldFits(f, v), true, `${f}: ${JSON.stringify(v).slice(0, 40)}`);
  for (const [f, v] of no) assert.equal(travelFieldFits(f, v), false, `${f}: ${JSON.stringify(v).slice(0, 40)}`);
  assert.equal(isTravelKey("t-0123456789abcdef"), true);
  assert.equal(isTravelKey("t-0123456789abcdeff"), false);
});

test("the vectors' travel lines: requests, refusals and bad requests through a real door; each line of a role reaches that role alone, with only its row's fields", async () => {
  const answers = new Map<string, Answer>();
  for (const v of [...V.requests, ...V.refusals]) if (v.role !== null) answers.set(v.req.id, answerOf(v.res));
  const r = rig({ answers, random: fixedRandom });
  const d = await openDoor(r.svc, r.logs);
  try {
    const c = await client(d.path);
    for (const v of [...V.requests, ...V.refusals, ...V.badRequests]) {
      const before = { o: r.origin.took.length + r.origin.ended.length, s: r.serving.took.length + r.serving.ended.length };
      c.send(v.req);
      assert.deepEqual(await c.answer(v.req.id), v.res, v.note);
      const after = { o: r.origin.took.length + r.origin.ended.length, s: r.serving.took.length + r.serving.ended.length };
      const want = v.role === "origin" ? { o: before.o + 1, s: before.s } : v.role === "serving" ? { o: before.o, s: before.s + 1 } : before;
      assert.deepEqual(after, want, `${v.note}: the role`);
    }
    // A role gets only its row's fields: a field that the service does not know goes to no role.
    const extra = { ...V.requests.find((v: any) => v.req.kind === "gone").req, id: "x1", more: "a newer peer's field" };
    c.send(extra);
    assert.equal((await c.answer("x1")).ok, true);
    const got = r.origin.took.at(-1)!;
    assert.deepEqual(Object.keys(got).sort(), ["box", "by", "id", "kind", "op", "reason", "t", "travel"]);
    // The status after the lines: the key in force, and each role's rows.
    c.send({ t: "req", id: "st", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    const st = (await c.answer("st")).data;
    assert.deepEqual(st.travel_key, V.status.travel_key.ok);
    assert.deepEqual(st.travels, V.status.travels);
    assert.ok(st.operator_text.endsWith(" a sentence of the origin's role."), "a role's sentences join operator_text");
    c.end();
  } finally { await d.close(); }
});

test("the vectors' sent lines: each travel_send of one send, its travel_sent and the outcome", async () => {
  for (const v of V.sent) {
    const r = rig();
    const sends: any[] = [];
    let close!: () => void;
    const peer: DaemonPeer = { features: ["travel"], closed: new Promise<void>((res) => { close = res; }) };
    r.part.onHello((ev) => { sends.push(ev); }, peer);
    await r.svc.handle({ t: "req", id: "k", op: "travel_key", by: { kind: "daemon", user: "ann", via: "daemon" }, key: V.keyFile } as Req, peer);
    await flush();
    const { t, ev, send, box, kind, ...body } = v.event;
    let outcome: unknown = null;
    void r.carrier.send(box, kind, body).then((o) => { outcome = o; });
    await flush();
    assert.deepEqual(sends, [v.event], `${v.note}: the event`);
    assert.ok(travelEventFits(v.event), `${v.note}: the event fits`);
    assert.deepEqual(await through(r.svc, v.req, peer), v.res, v.note);
    await flush();
    assert.deepEqual(outcome, v.outcome, `${v.note}: the outcome`);
    r.part.stop();
    close();
  }
});

test("the vectors' bad requests, events, status and withoutFeature", async () => {
  const r = rig();
  for (const v of V.badRequests) assert.deepEqual(await through(r.svc, v.req), v.res, v.note);
  for (const ev of V.events) assert.ok(travelEventFits(ev), ev.role);
  assert.ok(!travelEventFits({ ...V.events[0], scopes: [] }), "scopes only at the serving box");
  assert.ok(!travelEventFits({ ...V.events[1], back_by_ms: 1 }), "back_by_ms null at the serving box");
  assert.ok(!travelEventFits({ ...V.events[1], since: 1 }), "since null at the serving box");
  assert.ok(!travelEventFits({ ...V.events[0], since: null }), "since an integer at the origin");
  assert.ok(!travelEventFits({ ...V.events[0], state: "live" }), "live is no state of the origin");
  assert.ok(!travelEventFits({ ...V.events[0], extra: 1 }), "exactly its fields");
  const fresh = rig({ feature: true });
  assert.deepEqual((fresh.svc.status() as any).travel_key, V.status.travel_key.none);
  await fresh.svc.handle({ t: "req", id: "k", op: "travel_key", by: { kind: "daemon", user: "ann", via: "daemon" }, key: { v: 0 } } as Req);
  assert.deepEqual((fresh.svc.status() as any).travel_key, V.status.travel_key.damaged);
  const off = rig({ feature: false });
  for (const v of V.withoutFeature) assert.deepEqual(await through(off.svc, v.req), v.res, v.note);
});

test("`travel_key`, `travels` and the hello's `travel` only with the feature; the public half in travel_key's answer and in status, never in the hello; TRAVEL_ON is on", async () => {
  assert.equal(TRAVEL_FEATURE, "travel");
  assert.equal(TRAVEL_ON, true);
  const on = rig({ random: fixedRandom });
  assert.deepEqual(on.svc.hello.features, ["travel"]);
  const off = rig({ feature: false });
  assert.deepEqual(off.svc.hello.features, []);
  const st = off.svc.status() as Record<string, unknown>;
  assert.ok(!("travel_key" in st) && !("travels" in st));
  assert.ok(!(off.svc.status() as any).operator_text.includes("a sentence of the origin's role"), "no role's sentence without the feature");
  for (const op of ["travel_key_new", "travel_key", "travel_take", "travel_sent", "travel_end"]) assert.equal(off.svc.has(op), false, op);
  for (const op of ["travel_key_new", "travel_key", "travel_take", "travel_sent", "travel_end"]) assert.equal(on.svc.has(op), true, op);
  await on.svc.handle({ t: "req", id: "k", op: "travel_key", by: { kind: "daemon", user: "ann", via: "daemon" }, key: V.keyFile } as Req);
  assert.equal((on.svc.status() as any).travel_key.public, V.keyFile.public);
  assert.ok(!JSON.stringify(on.svc.hello).includes(V.keyFile.public));
  assert.ok(!JSON.stringify(on.svc.status()).includes(V.keyFile.secret), "status never holds the secret");
});

test("travel_take with no role for its kind and dir: travel_unknown with an empty refusal; a kind of no row: bad request; a role's answer keeps only the named fields", async () => {
  const answers = new Map<string, Answer>([
    ["a1", { data: { travel: "t-0123456789abcdef", repo: "owner-repo", joined: false, secret: "never on the line" } }],
    ["a2", { error: "travel_refused", refusal: { reason: "in_use", note: "never on the line" } }],
    ["a3", { error: "travel_refused", refusal: { reason: "away", box: "mac2", back_by_ms: 5, more: 1 } }],
    ["a4", { error: "travel_ended" }],
  ]);
  const r = rig({ answers, serving: false });
  await r.bind();
  const by = { kind: "daemon", user: "ann", via: "daemon" };
  const peer = Buffer.alloc(32, 3).toString("base64");
  const start = (id: string) => ({ t: "req", id, op: "travel_take", by, box: "mac1", kind: "start", session: "s", scope: "s", peer_key: peer });
  assert.deepEqual(await through(r.svc, { t: "req", id: "e1", op: "travel_take", by, box: "mac1", kind: "end", travel: "t-0123456789abcdef", mode: "back", reason: "take_back" }, r.peer), { t: "res", id: "e1", ok: false, error: "travel_unknown", refusal: {} }, "no serving role");
  assert.deepEqual(await through(r.svc, start("a1"), r.peer), { t: "res", id: "a1", ok: true, data: { travel: "t-0123456789abcdef", repo: "owner-repo", joined: false } });
  assert.deepEqual(await through(r.svc, start("a2"), r.peer), { t: "res", id: "a2", ok: false, error: "travel_refused", refusal: { reason: "in_use" } });
  assert.deepEqual(await through(r.svc, start("a3"), r.peer), { t: "res", id: "a3", ok: false, error: "travel_refused", refusal: { reason: "away", box: "mac2", back_by_ms: 5 } });
  assert.deepEqual(await through(r.svc, start("a4"), r.peer), { t: "res", id: "a4", ok: false, error: "travel_ended", refusal: {} }, "a code with no field has {}");
  assert.deepEqual(await through(r.svc, { t: "req", id: "m1", op: "travel_take", by, box: "mac1", kind: "move", travel: "t-0123456789abcdef" }, r.peer), { t: "res", id: "m1", ok: false, error: "bad request" }, "a kind of no row");
  assert.equal(r.origin.took.length, 4, "no role gets a bad request (a1 to a4 only)");
});

test("travel_end: only C12's data ({}) and its error go on the line, never a role's other value", async () => {
  const answers = new Map<string, Answer>([
    ["d1", { data: { secret: "never on the line" } }],
    ["d2", { error: "no such travel", refusal: { note: "never on the line" } }],
  ]);
  const r = rig({ answers });
  await r.bind();
  const web = { kind: "operator", user: "ann", via: "web" };
  assert.deepEqual(await through(r.svc, { t: "req", id: "d1", op: "travel_end", by: web, travel: V.holds.origin[0], mode: "back", why: "take_back" }, r.peer), { t: "res", id: "d1", ok: true, data: {} });
  assert.deepEqual(await through(r.svc, { t: "req", id: "d2", op: "travel_end", by: web, travel: V.holds.origin[0], mode: "back", why: "take_back" }, r.peer), { t: "res", id: "d2", ok: false, error: "no such travel" });
});

test("a throw of the carrier at travel_key logs one line with no value, and each role's connected() still runs; a throw of one part's onHello does not skip the next part's", async () => {
  const r = rig();
  r.carrier.keyGiven = () => { throw new Error(`a value: ${V.keyFile.secret}`); };
  const a = await r.svc.handle({ t: "req", id: "k", op: "travel_key", by: { kind: "daemon", user: "ann", via: "daemon" }, key: V.keyFile } as Req);
  assert.deepEqual(a, { data: { public: V.keyFile.public } });
  await flush();
  assert.equal(r.origin.connects, 1);
  assert.equal(r.serving.connects, 1);
  const lines = r.logs.filter((l) => l.startsWith("travel:"));
  assert.equal(lines.length, 1, lines.join(" | "));
  assert.ok(!lines[0].includes(V.keyFile.secret) && !lines[0].includes("a value"), lines[0]);
  // Stage 1a's hello work: each part in its own try.
  const logs: string[] = [];
  const got: string[] = [];
  const svc = new Stage1a({ agentDoor: { url: (x) => x, state: () => ({ form: "pidfd" }) }, log: (l) => logs.push(l), parts: [
    { ops: {}, onHello: () => { throw new Error(`a value: ${V.keyFile.secret}`); } },
    { ops: {}, onHello: (_send, d) => { got.push(d.features.join()); } },
  ] });
  svc.onHello(() => {}, { features: ["travel"], closed: new Promise<void>(() => {}) });
  assert.deepEqual(got, ["travel"]);
  assert.equal(logs.length, 1, logs.join(" | "));
  assert.ok(!logs[0].includes(V.keyFile.secret) && !logs[0].includes("a value"), logs[0]);
});

test("a refusal's res line has error and refusal; the door gives onHello the daemon hello's features and its close; travel_send goes only to a daemon whose hello lists travel, after travel_key's answer; no log line holds a field", async () => {
  const peer = Buffer.alloc(32, 3).toString("base64");
  const answers = new Map<string, Answer>([["r1", { error: "travel_refused", refusal: { reason: "away", box: "mac2", back_by_ms: 1796727600000 } }]]);
  const r = rig({ answers, random: fixedRandom });
  const d = await openDoor(r.svc, r.logs);
  try {
    const old = await client(d.path, []);
    const a = await client(d.path, ["travel", "a later feature"]);
    await flush();
    const by = { kind: "daemon", user: "ann", via: "daemon" };
    // A send waits for travel_key on the connection; then it goes, after travel_key's answer, and the roles' connected() runs.
    const sent = r.carrier.send("mac1", "gone", { travel: "t-0123456789abcdef", reason: "reboot" });
    await flush();
    assert.equal(a.lines.filter((l) => l.ev === "travel_send").length, 0);
    a.send({ t: "req", id: "k1", op: "travel_key", by, key: V.keyFile });
    const ev = await a.next((l) => l.ev === "travel_send");
    const order = a.lines.map((l) => l.id ?? l.ev);
    assert.ok(order.indexOf("k1") < order.indexOf("travel_send"), "the answer first");
    assert.equal(r.origin.connects, 1);
    assert.equal(r.serving.connects, 1);
    a.send({ t: "req", id: "r1", op: "travel_take", by, box: "mac1", kind: "start", session: "fix-login", scope: "fix-login", peer_key: peer });
    const line = await a.answer("r1");
    assert.deepEqual(line, { t: "res", id: "r1", ok: false, error: "travel_refused", refusal: { reason: "away", box: "mac2", back_by_ms: 1796727600000 } });
    a.send({ t: "req", id: "s1", op: "travel_sent", by, send: ev.send, outcome: "ok", code: null, data: {} });
    assert.deepEqual(await a.answer("s1"), { t: "res", id: "s1", ok: true, data: {} });
    assert.deepEqual(await sent, { outcome: "ok", data: {}, peer_key: null });
    // The event travel: only the daemon whose hello lists travel.
    r.part.changed(V.status.travels[0]);
    assert.deepEqual(await a.next((l) => l.ev === "travel"), V.events[0]);
    await flush();
    assert.equal(old.lines.filter((l) => l.ev === "travel_send" || l.ev === "travel").length, 0, "the older daemon gets neither event");
    // The close of the connection: a later send goes on the next one.
    const later = r.carrier.send("mac1", "gone", { travel: "t-0123456789abcdef", reason: "end_passed" });
    a.end();
    await a.closed;
    await flush();
    const b = await client(d.path);
    b.send({ t: "req", id: "k2", op: "travel_key", by, key: V.keyFile });
    const ev2 = await b.next((l) => l.ev === "travel_send");
    assert.equal(ev2.reason, "end_passed");
    b.send({ t: "req", id: "s2", op: "travel_sent", by, send: ev2.send, outcome: "too_old", code: null, data: {} });
    assert.deepEqual(await later, { outcome: "too_old" });
    b.end(); old.end();
    const values = ["t-0123456789abcdef", "mac1", "mac2", "fix-login", V.keyFile.secret, V.keyFile.public, peer, "end_passed", "reboot"];
    for (const l of r.logs) for (const v of values) assert.ok(!l.includes(v), `no field in the log: ${l}`);
    assert.ok(r.logs.some((l) => l.includes("control: travel_take by daemon ann via daemon: travel_refused")), "the act and its provenance");
  } finally { await d.close(); }
});

test("the travel's ops count only on the connection that got travel_key: on another one travel_take, travel_sent and travel_end get bad request and reach no role; sends go only there; after its close and another connection's travel_key, the waiting sends go there once", async () => {
  const r = rig({ random: fixedRandom });
  const d = await openDoor(r.svc, r.logs);
  try {
    const by = { kind: "daemon", user: "ann", via: "daemon" };
    const take = (id: string) => ({ t: "req", id, op: "travel_take", by, box: "mac1", kind: "gone", travel: V.holds.origin[0], reason: "reboot" });
    const a = await client(d.path);
    const b = await client(d.path);
    // Before any travel_key, a travel op is out of order on each connection.
    b.send(take("t0"));
    assert.deepEqual(await b.answer("t0"), { t: "res", id: "t0", ok: false, error: "bad request" });
    a.send({ t: "req", id: "k1", op: "travel_key", by, key: V.keyFile });
    assert.equal((await a.answer("k1")).ok, true);
    b.send(take("t1"));
    assert.deepEqual(await b.answer("t1"), { t: "res", id: "t1", ok: false, error: "bad request" }, "travel_take on another connection");
    b.send({ t: "req", id: "t2", op: "travel_sent", by, send: "s-0a1b2c3d-1", outcome: "busy", code: null, data: {} });
    assert.deepEqual(await b.answer("t2"), { t: "res", id: "t2", ok: false, error: "bad request" }, "travel_sent on another connection");
    b.send({ t: "req", id: "t3", op: "travel_end", by: { kind: "operator", user: "ann", via: "web" }, travel: V.holds.origin[0], mode: "back", why: "take_back" });
    assert.deepEqual(await b.answer("t3"), { t: "res", id: "t3", ok: false, error: "bad request" }, "travel_end on another connection");
    assert.equal(r.origin.took.length + r.origin.ended.length, 0, "no role got one of them");
    a.send(take("t4"));
    assert.equal((await a.answer("t4")).ok, true, "on the connection that got the key");
    const first = r.carrier.send("mac1", "gone", { travel: V.holds.origin[0], reason: "reboot" });
    await a.next((l) => l.ev === "travel_send");
    await flush();
    assert.equal(b.lines.filter((l) => l.ev === "travel_send").length, 0, "sends go only on the connection that got the key");
    a.end();
    await a.closed;
    await flush();
    const second = r.carrier.send("mac1", "gone", { travel: V.holds.origin[0], reason: "end_passed" });
    await flush();
    assert.equal(b.lines.filter((l) => l.ev === "travel_send").length, 0, "a send waits for the next travel_key");
    b.send({ t: "req", id: "k2", op: "travel_key", by, key: V.keyFile });
    await b.answer("k2");
    await b.next((l) => l.ev === "travel_send" && l.reason === "end_passed");
    b.send({ t: "req", id: "k3", op: "travel_key", by, key: V.keyFile });
    await b.answer("k3");
    await flush();
    const sends = b.lines.filter((l) => l.ev === "travel_send");
    assert.deepEqual(sends.map((l) => l.reason), ["reboot", "end_passed"], "each waiting send once");
    for (const [i, l] of sends.entries()) {
      b.send({ t: "req", id: `o${i}`, op: "travel_sent", by, send: l.send, outcome: "ok", code: null, data: {} });
      assert.deepEqual(await b.answer(`o${i}`), { t: "res", id: `o${i}`, ok: true, data: {} });
    }
    assert.deepEqual(await first, { outcome: "ok", data: {}, peer_key: null });
    assert.deepEqual(await second, { outcome: "ok", data: {}, peer_key: null });
    b.end();
  } finally { await d.close(); }
});
