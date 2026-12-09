// The travelled sign-ins of the serving box (C12, the travel; the Mac profiles design, 6.12): the travel's own records in memory
// only, zeroed at each end; the sign-in act and type_secret of a travelled scope on them (check 1 takes a remote admission);
// the hello's feature. Fakes only: made-up hosts, records and values, no Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ActRefusal } from "../src/service/signins/act.ts";
import { ACT_TEXT, passwordForms, TYPE_TEXT } from "../src/service/signins/act-rules.ts";
import type { RecordFields } from "../src/service/signins/seal.ts";
import { HOUR_LIMIT, HOUR_MS } from "../src/service/signins/store.ts";
import { TypeRefusal, TypeSecret } from "../src/service/signins/type-secret.ts";
import { serviceFeatures } from "../src/service/main.ts";
import type { TravelledSignIn } from "../src/service/travel/bundle.ts";
import { Stage1a } from "../src/service/service.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { TRAVEL_FEATURE, TRAVEL_ON, TravelPart } from "../src/service/travel/part.ts";
import { TravelSignInBook, TravelSignIns } from "../src/service/travel/signins.ts";
import { SERVING_TEXT } from "../src/service/travel/texts.ts";
import { ActWorld, CANARIES, ORIGIN, PASS_INSERT, USER } from "./act-fakes.ts";

const REPO = "owner-repo";
const TRAVEL = "t-0123456789abcdef";
const field = (id: string, name: string, o: Partial<RecordFields> = {}): RecordFields =>
  ({ v: 1, id, gen: 1, name, origin: ORIGIN, path: "/login", send_to: [ORIGIN], repos: [REPO], by: "operator", approved: true, ...o });
const record = (id = "c-0000000a", name = "staging", o: Partial<RecordFields> = {}, user = USER, pass = PASS_INSERT): TravelledSignIn =>
  ({ fields: field(id, name, o), username: user, password: pass });
const held = (ts: TravelSignIns): { username: Buffer; password: Buffer }[] => (ts as unknown as { held: { username: Buffer; password: Buffer }[] }).held;
const make = (records: TravelledSignIn[] | null, o: { protects?: () => boolean; now?: () => Date } = {}) =>
  new TravelSignIns({ repo: REPO, records, protects: o.protects ?? (() => true), ...(o.now ? { now: o.now } : {}) });
const REMOTE = { scope: "mac1/s1", admission: "remote" as const };
const LOCAL = { scope: "web-1", admission: "local" as const };

test("state: open while it holds records and the protections hold, locked while one does not or after a restart's loss; none with no record; usable and named give only the records whose repos hold the travel's repo", () => {
  let holds = true;
  const ts = make([record("c-0000000a", "staging"), record("c-0000000b", "other", { repos: ["another-repo"] }), record("c-0000000c", "open", { repos: null }), record("c-0000000d", "waits", { approved: false })], { protects: () => holds });
  assert.equal(ts.state(), "open");
  assert.deepEqual(ts.usable().map((r) => r.name), ["staging"]);
  assert.equal(ts.named("staging")?.fields.id, "c-0000000a");
  for (const n of ["other", "open", "waits", "nobody"]) assert.equal(ts.named(n), null, n);
  assert.equal(ts.lost(), null);
  holds = false;
  assert.equal(ts.state(), "locked", "a Mac protection that does not hold");
  assert.deepEqual(ts.openForUse({ id: "c-0000000a" }), { refused: "locked" });
  holds = true;
  assert.equal(ts.state(), "open");
  assert.equal(make([]).state(), "none");
  const lost = make(null);
  assert.equal(lost.state(), "locked");
  assert.equal(lost.lost(), SERVING_TEXT.signInsLost);
  assert.deepEqual(lost.usable(), []);
  assert.deepEqual(lost.openForUse({ id: "c-0000000a" }), { refused: "locked" });
  assert.equal(make([record("c-0000000a", "same"), record("c-0000000b", "same")]).named("same"), null, "a name that two records share breaks both");
});

test("a record's strings go to empty once copied; openForUse gives new buffers each time, and zeroing them leaves the travel's values; an unknown id cannot open", () => {
  const r = record();
  const ts = make([r]);
  assert.equal(r.username, "");
  assert.equal(r.password, "");
  const a = ts.openForUse({ id: "c-0000000a" }) as { username: Buffer; password: Buffer };
  assert.equal(a.username.toString("utf8"), USER);
  assert.equal(a.password.toString("utf8"), PASS_INSERT);
  a.username.fill(0); a.password.fill(0);
  const b = ts.openForUse({ id: "c-0000000a" }) as { username: Buffer; password: Buffer };
  assert.equal(b.username.toString("utf8"), USER, "the first call's zeroing left the travel's value");
  assert.notEqual(b.username.buffer === held(ts)[0].username.buffer && b.username.byteOffset === held(ts)[0].username.byteOffset, true, "a new buffer");
  assert.deepEqual(ts.openForUse({ id: "c-ffffffff" }), { refused: "cannot_open" });
});

test("the travel's end zeroes each value's buffer: clear() on the set, the book's hook with null, and a new list for the travel", () => {
  const ts = make([record("c-0000000a", "a"), record("c-0000000b", "b")]);
  const bufs = held(ts).flatMap((h) => [h.username, h.password]);
  assert.ok(bufs.length === 4 && bufs.every((b) => b.some((x) => x !== 0)));
  ts.clear();
  assert.ok(bufs.every((b) => b.every((x) => x === 0)), "each buffer is zeros");
  assert.equal(ts.state(), "locked");
  assert.equal(ts.usable().length, 0);
  assert.deepEqual(ts.openForUse({ id: "c-0000000a" }), { refused: "locked" });
  const book = new TravelSignInBook({ protects: () => true });
  book.hook(TRAVEL, REPO, [record("c-0000000a", "a")]);
  const first = held(book.of(TRAVEL, REPO));
  const one = [first[0].username, first[0].password];
  book.hook(TRAVEL, REPO, [record("c-0000000b", "b")]);
  assert.ok(one.every((b) => b.every((x) => x === 0)), "a new list zeroes the old set");
  const second = held(book.of(TRAVEL, REPO));
  const two = [second[0].username, second[0].password];
  assert.ok(two.some((x) => x.some((y) => y !== 0)));
  book.hook(TRAVEL, null, null);
  assert.ok(two.every((b) => b.every((x) => x === 0)), "the end zeroes the set");
  assert.equal(book.has(TRAVEL), false);
  assert.equal(book.of(TRAVEL, REPO).lost(), SERVING_TEXT.signInsLost, "a travel with no set reads as lost");
});

test("the hour's counts stay in memory: 6 starts in the hour give hour_limit, an hour later none; 3 failed results in a row stop the credential; a signed in result resets; clear() forgets them", () => {
  let t = Date.UTC(2026, 0, 1);
  const ts = make([record()], { now: () => new Date(t) });
  for (let i = 0; i < HOUR_LIMIT - 1; i++) { ts.actStarted("c-0000000a"); assert.equal(ts.limit("c-0000000a"), null); }
  ts.typed("c-0000000a");
  assert.equal(ts.limit("c-0000000a"), "hour_limit", "type_secret counts in the hour too");
  t += HOUR_MS;
  assert.equal(ts.limit("c-0000000a"), null);
  assert.equal(ts.actEnded("c-0000000a", "not_accepted"), false);
  assert.equal(ts.actEnded("c-0000000a", "signed_in"), false);
  assert.equal(ts.actEnded("c-0000000a", "timeout"), false);
  assert.equal(ts.actEnded("c-0000000a", "timeout"), false);
  assert.equal(ts.actEnded("c-0000000a", "second_factor"), true, "the third in a row stops it now");
  assert.equal(ts.limit("c-0000000a"), "stopped");
  assert.equal(ts.actEnded("c-0000000a", "not_ready"), false, "a result that is no failed result counts for nothing");
  ts.clear();
  assert.equal(ts.limit("c-0000000a"), null);
});

test("the act on a travel's records (remote: true): a remote admission signs in in the travel's Chrome, its move goes to the travel's receiver, the grant is the travel's repo, and a local admission is refused by check 1", async () => {
  const w = new ActWorld();
  const ts = make([record()]);
  const act = w.act({ store: ts, remote: true, grant: () => REPO, repoOf: () => REPO });
  assert.deepEqual(await act.signIn(REMOTE, { name: "staging" }), { signedIn: true, name: "staging", origin: ORIGIN });
  assert.equal(w.moved.length, 1, "the move");
  assert.equal(w.events.at(-1).result, "signed_in");
  assert.equal(w.events.at(-1).repo, REPO);
  assert.equal(ts.limit("c-0000000a"), null);
  const list = act.signIns(REMOTE);
  assert.equal(list.state, "open");
  assert.deepEqual(list.signIns.map((x) => x.name), ["staging"]);
  await assert.rejects(act.signIn(LOCAL, { name: "staging" }), (e) => e instanceof ActRefusal && e.message === `Not signed in: ${ACT_TEXT.remote}`);
  assert.throws(() => act.signIns(LOCAL), (e) => e instanceof ActRefusal && e.result === "remote");
  // The main act (no remote option) keeps check 1: a remote admission is refused, and the store is never read.
  const main = w.act({ store: ts });
  await assert.rejects(main.signIn(REMOTE, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "remote");
  assert.throws(() => main.signIns(REMOTE), (e) => e instanceof ActRefusal && e.result === "remote");
  // A record that the travel's repo does not hold gets the one text of check 2.
  const other = w.act({ store: make([record("c-0000000e", "elsewhere", { repos: ["another-repo"] })]), remote: true, grant: () => REPO });
  await assert.rejects(other.signIn(REMOTE, { name: "elsewhere" }), (e) => e instanceof ActRefusal && e.result === "no_such_name");
});

test("while a Mac protection does not hold the store reads locked, and the call gets check 4's refusal; after a restart the call gets the result locked with the lost-sign-ins text, and browser_sign_ins reads locked with no name", async () => {
  const w = new ActWorld();
  let holds = false;
  const act = w.act({ store: make([record()], { protects: () => holds }), remote: true, grant: () => REPO });
  await assert.rejects(act.signIn(REMOTE, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "locked" && e.message === `Not signed in: ${ACT_TEXT.locked}`);
  assert.deepEqual(act.signIns(REMOTE), { state: "locked", signIns: [{ name: "staging", origin: ORIGIN, path: "/login", send_to: [ORIGIN], agent_typing: false }] });
  holds = true;
  assert.equal(act.signIns(REMOTE).state, "open");
  const restarted = w.act({ store: make(null), remote: true, grant: () => REPO });
  await assert.rejects(restarted.signIn(REMOTE, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "locked" && e.message === `Not signed in: ${SERVING_TEXT.signInsLost}`);
  assert.deepEqual(restarted.signIns(REMOTE), { state: "locked", signIns: [] });
  assert.ok(w.events.some((e) => e.phase === "end" && e.result === "locked"), "the refusal's end event");
  assert.equal(w.log.filter((r) => r.what === "windows.create").length, 0, "no window opens for either refusal");
});

test("type_secret on a travel's records (remote: true): a remote admission types, a local one gets check 1's text; a lost store gets the lost text", async () => {
  const model = {
    notReady: () => null, entries: () => ["login.localhost"],
  } as unknown as ConstructorParameters<typeof TypeSecret>[0]["model"];
  const ts = make([record("c-0000000a", "staging", { agent_typing: true })]);
  const t = new TypeSecret({ model, store: ts, log: () => {}, grant: () => REPO, remote: true });
  const click = async () => ({ ok: true as const });
  await assert.rejects(t.type(LOCAL, { name: "staging", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.message === `Not typed: ${TYPE_TEXT.remote}`);
  await assert.rejects(t.type(REMOTE, { name: "nobody", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.result === "no_such_name", "a remote admission passes check 1");
  const lost = new TypeSecret({ model, store: make(null), log: () => {}, grant: () => REPO, remote: true });
  await assert.rejects(lost.type(REMOTE, { name: "staging", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.result === "locked" && e.message === `Not typed: ${SERVING_TEXT.signInsLost}`);
  const main = new TypeSecret({ model, store: ts, log: () => {}, grant: () => REPO });
  await assert.rejects(main.type(REMOTE, { name: "staging", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.result === "remote");
});

test("no log line, event or answer holds a sign-in value: an act through the travel's records, a refusal and a lost store (the service status is scanned in the serving test)", async () => {
  const w = new ActWorld();
  const book = new TravelSignInBook({ protects: () => true });
  book.hook(TRAVEL, REPO, [record()]);
  const store = book.storeOf(TRAVEL, () => REPO);
  const act = w.act({ store, remote: true, grant: () => REPO });
  const answers: unknown[] = [await act.signIn(REMOTE, { name: "staging" }), act.signIns(REMOTE)];
  await act.signIn(LOCAL, { name: "staging" }).catch((e) => answers.push(e.message));
  await act.signIn(REMOTE, { name: "nobody" }).catch((e) => answers.push(e.message));
  book.hook(TRAVEL, null, null);
  await act.signIn(REMOTE, { name: "staging" }).catch((e) => answers.push(e.message));
  answers.push(act.signIns(REMOTE), String(store.state()));
  const texts = [...w.logs, ...w.events.map((e) => JSON.stringify(e)), ...answers.map((x) => JSON.stringify(x))];
  assert.ok(texts.length > 6);
  for (const c of CANARIES) for (const f of passwordForms(c)) for (const t of texts) assert.ok(!t.includes(f), `no value in: ${t.slice(0, 100)}`);
  assert.ok(texts.some((t) => t.includes(SERVING_TEXT.signInsLost)), "the lost text reached the answers");
});

test("the hello lists travel from the feature (the service's own list on Linux and on the Mac); --hello without --fake lists none of it", () => {
  assert.equal(TRAVEL_FEATURE, "travel");
  assert.equal(TRAVEL_ON, true);
  for (const platform of ["linux", "darwin", "win32"] as const) assert.ok(!serviceFeatures(platform).includes("travel"), platform);
  // The service's own part has the feature with TRAVEL_ON, whatever the system: the same part serves Linux and the Mac.
  const part = new TravelPart({ key: new TravelKey({}), carrier: new TravelCarrier({ log: () => {} }), origin: null, serving: null, feature: TRAVEL_ON, log: () => {} });
  const svc = new Stage1a({ agentDoor: { url: (x) => `url:${x}`, state: () => ({ form: "pidfd" as const }) }, parts: [part] });
  assert.deepEqual(svc.hello.features, ["travel"]);
});

test("a replacement list for the same travel keeps the hour's counts and the stop; the travel's end and a later travel start with none", () => {
  const t = Date.UTC(2026, 0, 1);
  const book = new TravelSignInBook({ protects: () => true, now: () => new Date(t) });
  book.hook(TRAVEL, REPO, [record()]);
  const first = book.of(TRAVEL, REPO);
  for (let i = 0; i < HOUR_LIMIT; i++) first.actStarted("c-0000000a");
  for (const r of ["timeout", "timeout", "timeout"]) first.actEnded("c-0000000b", r);
  book.hook(TRAVEL, REPO, [record("c-0000000a", "staging"), record("c-0000000b", "other")]);
  const second = book.of(TRAVEL, REPO);
  assert.notEqual(second, first);
  assert.equal(second.limit("c-0000000a"), "hour_limit", "the hour's count");
  assert.equal(second.limit("c-0000000b"), "stopped", "the stop");
  book.hook(TRAVEL, null, null);
  book.hook(TRAVEL, REPO, [record("c-0000000a", "staging")]);
  assert.equal(book.of(TRAVEL, REPO).limit("c-0000000a"), null, "the travel's end forgets the counts");
});

test("hook() with no repo blanks the list's strings like the normal path and holds no set", () => {
  const r = record();
  const book = new TravelSignInBook({ protects: () => true });
  book.hook(TRAVEL, null, [r]);
  assert.equal(r.username, "");
  assert.equal(r.password, "");
  assert.equal(book.has(TRAVEL), false);
});

test("clearAll zeroes the buffers of every travel's set and drops the sets", () => {
  const book = new TravelSignInBook({ protects: () => true });
  book.hook(TRAVEL, REPO, [record("c-0000000a", "a")]);
  book.hook("t-fedcba9876543210", "other-repo", [record("c-0000000b", "b", { repos: ["other-repo"] })]);
  const bufs = [TRAVEL, "t-fedcba9876543210"].flatMap((k) => held(book.of(k, "x")).flatMap((h) => [h.username, h.password]));
  assert.ok(bufs.length === 4 && bufs.every((b) => b.some((x) => x !== 0)));
  book.clearAll();
  assert.ok(bufs.every((b) => b.every((x) => x === 0)));
  assert.equal(book.has(TRAVEL) || book.has("t-fedcba9876543210"), false);
});

test("the hour's limit through the travel's act: 6 acts start, the 7th is refused hour_limit with no window; an hour later the act runs again", async () => {
  let now = Date.UTC(2026, 0, 1);
  const ts = make([record()], { now: () => new Date(now) });
  for (let i = 0; i < HOUR_LIMIT; i++) {
    const w = new ActWorld();
    await w.act({ store: ts, remote: true, grant: () => REPO, now: () => now }).signIn(REMOTE, { name: "staging" });
  }
  const w = new ActWorld();
  const act = w.act({ store: ts, remote: true, grant: () => REPO, now: () => now });
  await assert.rejects(act.signIn(REMOTE, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "hour_limit");
  assert.equal(w.log.filter((r) => r.what === "windows.create").length, 0);
  now += HOUR_MS;
  assert.deepEqual((await act.signIn(REMOTE, { name: "staging" })).signedIn, true);
});
