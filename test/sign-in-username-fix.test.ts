// The username fix of the stored sign-ins (contract C12, the stored sign-ins: the feature sign_ins_username): an agent
// proposes a new username (sign_in_username_fix), the operator's card shows it (sign_in_username_show), and only the
// operator's one click writes it (sign_in_username_approve) with the record's own password and plain fields. The store's
// rules, the seal to the card's key, the hello's feature, and the vectors' signInsUsername on the fake and on the real
// service. Every value here is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRequest, ControlDoor, SIGN_INS_USERNAME_OPS, type Req } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { serviceFeatures } from "../src/service/main.ts";
import { FakeService, FAKE_FEATURES } from "../src/service/fake.ts";
import { listNameFor, normalizeRepo } from "../src/service/lists/hosts.ts";
import { SignInsPart, SIGN_INS_USERNAME_FEATURE } from "../src/service/signins/part.ts";
import { bindingInfo, deriveKey, fixAd, KDF, openPaneSeal, openRecord, privateKeyOf, publicRaw, recordAd, recordPlain, sealRecord, sealTo, unwrapKey, x25519Takes } from "../src/service/signins/seal.ts";
import { TEXT, usernameBreaks, type SignInSession } from "../src/service/signins/store.ts";
import { DAEMON_HELLO, daemonClient } from "./fake-daemon.ts";
import { paneSeal, publicB64, sealPayload, testBytes } from "./sign-in-seal.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const PANE_SECRET = Buffer.from(control.paneSeal.pane_secret_hex, "hex");
const [USER, PASS, PASSPHRASE] = control.signInScan.canaries as string[];
const NEW_USER = "test.new.user.not.a.secret.at.example.test";
const T0 = Date.parse("2026-11-10T20:00:00Z");
const AT = new Date(T0).toISOString();
const DAY = 24 * 3_600_000;
const OP = { kind: "operator", user: "ann", via: "web" } as const, DAEMON = { kind: "daemon", user: "ann", via: "daemon" } as const, TOKEN = { kind: "token", user: "ann", via: "cli" } as const;
const PERSONAL = "https://personal.com.ar", LOGIN = "https://login.personal.com.ar";
type Rec = { id: string; name: string; origin: string; path: string; send_to: string[]; [k: string]: unknown };
const rec = (id: string, name: string, origin: string, o: Partial<Rec> = {}): Rec => ({ id, name, origin, path: "/login", send_to: [origin], ...o });
const OWNER = { repo: "owner/repo", entries: ["personal.com.ar", "a.example"] };
/** The card's one-time key of these tests (a TEST key). */
const VIEWER_SECRET = testBytes("the card key of the username fix's tests");
const VIEWER = publicB64(VIEWER_SECRET);
const viewerKey = () => { const key = privateKeyOf(VIEWER_SECRET); return { key, pub: publicRaw(key) }; };

// ------------------------------------------------------------------ a store with the test's sessions and a clock

type World = {
  part: SignInsPart; sessions: Map<string, SignInSession>; logs: string[]; files: Map<string, any>;
  ask: (op: string, fields?: Record<string, unknown>, by?: Req["by"]) => Promise<any>;
  snapshot: (extra?: object[], without?: string[]) => Promise<void>;
  open: () => Promise<{ key: any; pub: Buffer }>; close: () => void; clock: { now: number };
};
let n = 0;
function world(): World {
  const dir = tempDir("username-fix-");
  const sessions = new Map<string, SignInSession>();
  const logs: string[] = [];
  const files = new Map<string, any>();
  const clock = { now: T0 };
  const part = new SignInsPart({ stateFolder: join(dir, "state"), log: (l) => logs.push(l), protections: () => null, now: () => new Date(clock.now), paneSecret: PANE_SECRET, kdfN: KDF.minN, session: (scope) => sessions.get(scope) ?? null });
  let keyFile: any = null;
  const ask = async (op: string, fields: Record<string, unknown> = {}, by: Req["by"] = op === "sign_ins" ? DAEMON : ["sign_in_agent_seal", "sign_in_fix", "sign_in_username_fix"].includes(op) ? TOKEN : OP) => {
    const req = { t: "req", id: `x${++n}`, op, by, ...fields } as Req;
    const e = checkRequest(req, (o) => Object.hasOwn(part.ops, o));
    if (e) return { error: e };
    const a: any = await part.ops[op](req);
    if (op === "sign_ins_setup" && a.data) keyFile = a.data.key;
    if (a.data?.record && a.data?.sealed) files.set(a.data.record.id, { ...a.data.record, state: a.data.record.approved ? "usable" : "offered", added: { at: AT, by: "ann", via: "cli" }, changed: null, sealed: a.data.sealed });
    return a;
  };
  const snapshot = async (extra: object[] = [], without: string[] = []) => {
    for (const id of without) files.delete(id);
    assert.ok((await ask("sign_ins", { key: keyFile, records: [...files.values(), ...extra] })).data);
  };
  const open = async () => { const k = privateKeyOf(unwrapKey(keyFile, await deriveKey(PASSPHRASE, keyFile.kdf))); return { key: k, pub: publicRaw(k) }; };
  return { part, sessions, logs, files, ask, snapshot, open, close: () => { part.stop(); rmSync(dir, { recursive: true, force: true }); }, clock };
}
const paneKey = (w: World) => w.part.store.paneKey();
async function setUp(w: World): Promise<void> {
  assert.deepEqual(await w.ask("sign_ins", { key: null, records: [] }), { data: { records: 0 } });
  const a = await w.ask("sign_ins_setup", { sealed: paneSeal(paneKey(w), { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) });
  assert.ok(a.data?.key, JSON.stringify(a));
  await w.snapshot();
  w.sessions.set("web-1", OWNER);
}
const operatorSeal = (w: World, r: Rec) => w.ask("sign_in_seal", { record: r, offer: false, sealed: paneSeal(paneKey(w), { username: USER, password: PASS }, { op: "sign_in_seal", record: r, offer: false }, { at: AT }) });
const offerSeal = (w: World, r: Rec) => w.ask("sign_in_seal", { record: r, offer: true, sealed: paneSeal(paneKey(w), { username: USER, password: PASS }, { op: "sign_in_seal", record: r, offer: true }, { at: AT }) }, TOKEN);
const agentSeal = (w: World, scope: string, r: Rec) => w.ask("sign_in_agent_seal", { record: r, scope, sealed: paneSeal(paneKey(w), { username: USER, password: PASS }, { op: "sign_in_agent_seal", record: r }, { at: AT }) });

/** The agent's command's seal of a username fix (C12): the binding op, rid, at, id (the credential) and field. */
function usernameSeal(w: World, credential: string, payload: object, o: { at?: string; rid?: string; op?: string; id?: string; field?: string } = {}) {
  const rid = o.rid ?? Buffer.from(`username fix rid ${++n}`).toString("base64url").padEnd(22, "A");
  const at = o.at ?? new Date(w.clock.now).toISOString();
  const s = sealPayload(payload, { purpose: "browser-sign-in", fields: { op: o.op ?? "sign_in_username_fix", rid, at, id: o.id ?? credential, field: o.field ?? "username" } }, paneKey(w));
  return { text: s.sealed, sender: s.senderPublicB64, rid, at };
}
const propose = (w: World, scope: string, credential: string, username: unknown = NEW_USER, by: Req["by"] = TOKEN) =>
  w.ask("sign_in_username_fix", { credential, scope, sealed: usernameSeal(w, credential, { username }) }, by);
const show = (w: World, fix: unknown, viewer = VIEWER, by: Req["by"] = OP) => w.ask("sign_in_username_show", { fix, viewer }, by);
const approve = (w: World, fix: unknown, by: Req["by"] = OP) => w.ask("sign_in_username_approve", { fix }, by);
const valuesOf = async (w: World, a: any) => JSON.parse(openRecord(await w.open(), recordAd(a.data.record), a.data.sealed).toString());
/** The card opens the shown seal with its own key and the binding that it builds from its fix (C12, the show). */
const opened = (fix: any, shown: any) => openPaneSeal(shown.text, shown.sender, bindingInfo("browser-sign-in", { op: "sign_in_username_show", fix: fix.id, id: fix.credential, rid: shown.rid, at: shown.at }), viewerKey());

// ------------------------------------------------------------------ the seal to the card's key

test("sealTo seals as screen-seal.js's sealPayload: the same text with the same keys (sender, then ephemeral), padded to 256 bytes; the recipient opens it; a low-order key throws", () => {
  const info = bindingInfo("browser-sign-in", { op: "sign_in_username_show", fix: "u-0123456789abcdef", id: "c-2b000001", rid: "A".repeat(22), at: AT });
  const sender = testBytes("sender of sealTo"), ephemeral = testBytes("ephemeral of sealTo");
  const queue = [sender, ephemeral];
  const got = sealTo(Buffer.from(VIEWER, "base64"), info, Buffer.from(JSON.stringify({ username: NEW_USER })), () => Buffer.from(queue.shift()!));
  const want = sealPayload({ username: NEW_USER }, { purpose: "browser-sign-in", fields: { op: "sign_in_username_show", fix: "u-0123456789abcdef", id: "c-2b000001", rid: "A".repeat(22), at: AT } }, VIEWER, { sender, ephemeral });
  assert.deepEqual(got, { text: want.sealed, sender: want.senderPublicB64 });
  assert.deepEqual(openPaneSeal(got.text, got.sender, info, viewerKey()), { username: NEW_USER });
  assert.equal(Buffer.from(got.text.slice(4), "base64url").length, 32 + 32 + 256 + 16, "the JSON is padded to 256 bytes");
  assert.throws(() => sealTo(Buffer.alloc(32), info, Buffer.from("{}")), "a low-order key");
});

test("the new username's rules: 1 to 256 code points, no character of Cc, Cf, Cs, Zl or Zp, and no white space (Zs) at its start or its end; one text each, in that order", () => {
  for (const ok of ["a", "a b", "x".repeat(256), "😀".repeat(256), "ann.at.example.test", "ñandú", "a b"]) assert.equal(usernameBreaks(ok), null, JSON.stringify(ok));
  assert.equal(usernameBreaks(""), TEXT.usernameEmpty);
  assert.equal(usernameBreaks("x".repeat(257)), TEXT.usernameLong);
  assert.equal(usernameBreaks("😀".repeat(257)), TEXT.usernameLong, "code points, not UTF-16 units");
  for (const c of ["a\nb", "a\tb", "a\u0000", "a\u007f", "a\u0085", "a​b", "a‮b", "a⁦b", "﻿a", "a\ud800", "a b", "a b"]) assert.equal(usernameBreaks(c), TEXT.usernameControl, JSON.stringify(c));
  for (const s of [" a", "a ", " a", "a　", " "]) assert.equal(usernameBreaks(s), TEXT.usernameSpace, JSON.stringify(s));
  assert.equal(usernameBreaks(" \n"), TEXT.usernameControl, "the control character's text comes first");
  assert.equal(usernameBreaks(" ".repeat(257)), TEXT.usernameLong, "the length's text comes first");
  assert.deepEqual([TEXT.usernameEmpty, TEXT.usernameLong, TEXT.usernameControl, TEXT.usernameSpace],
    ["the new username is empty", "the new username has more than 256 characters", "the new username holds a control character", "the new username has white space at its start or its end"]);
});

// ------------------------------------------------------------------ the agent's proposal, the card and the click

test("the operator's case: an agent proposes a new username for the operator's record; the fix changes no record; the card opens the shown username with its own key; the approval seals the new username with the record's own password, plain fields, by and mark, at the next gen", async () => {
  const w = world();
  try {
    await setUp(w);
    const a = await w.ask("sign_in_seal", { record: rec("c-2b000001", "personal", PERSONAL, { path: "/auth", send_to: [PERSONAL, LOGIN], agent_typing: true }), offer: false, sealed: paneSeal(paneKey(w), { username: USER, password: PASS }, { op: "sign_in_seal", record: rec("c-2b000001", "personal", PERSONAL, { path: "/auth", send_to: [PERSONAL, LOGIN] }), offer: false }, { at: AT }) });
    assert.ok(a.data, JSON.stringify(a));
    await w.snapshot();
    const p = await propose(w, "web-1", "c-2b000001");
    assert.ok(p.data?.fix, JSON.stringify(p));
    const fix = p.data.fix;
    assert.deepEqual(Object.keys(p.data), ["fix"], "the op seals no record");
    assert.deepEqual(Object.keys(fix).sort(), ["credential", "expires", "gen", "id", "scope", "sealed", "v"]);
    assert.match(fix.id, /^u-[0-9a-f]{16}$/);
    assert.deepEqual([fix.v, fix.credential, fix.gen, fix.scope, fix.expires], [1, "c-2b000001", 1, "web-1", new Date(T0 + DAY).toISOString()]);
    assert.deepEqual(Object.keys(fix.sealed).sort(), ["ct", "epk", "iv", "tag"]);
    assert.deepEqual(JSON.parse(openRecord(await w.open(), fixAd(fix), fix.sealed).toString()), { username: NEW_USER }, "the fix holds the new username, sealed with the store key");
    const store = await w.open();
    assert.throws(() => openRecord(store, recordAd({ v: 1, id: "c-2b000001", gen: 1, name: "personal", origin: PERSONAL, path: "/auth", send_to: [PERSONAL, LOGIN], repos: null, by: "operator", approved: true, agent_typing: true }), fix.sealed), "a fix never opens as a record");
    assert.throws(() => openRecord(store, fixAd(fix), w.files.get("c-2b000001").sealed), "a record never opens as a fix");
    assert.equal(w.files.get("c-2b000001").gen, 1, "no record changed");
    const s = await show(w, fix);
    assert.deepEqual(Object.keys(s.data), ["shown"]);
    assert.deepEqual(Object.keys(s.data.shown).sort(), ["at", "rid", "sender", "text"]);
    assert.match(s.data.shown.rid, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(s.data.shown.at, AT);
    assert.deepEqual(opened(fix, s.data.shown), { username: NEW_USER }, "only the card's key opens it");
    assert.throws(() => openPaneSeal(s.data.shown.text, s.data.shown.sender, bindingInfo("browser-sign-in", { op: "sign_in_username_show", fix: fix.id, id: fix.credential, rid: s.data.shown.rid, at: s.data.shown.at }), w.part.store["pane"] as any), "the pane key does not open it");
    assert.notEqual((await show(w, fix)).data.shown.text, s.data.shown.text, "each show makes a new seal");
    const ok = await approve(w, fix);
    assert.deepEqual(ok.data.record, { v: 1, id: "c-2b000001", gen: 2, name: "personal", origin: PERSONAL, path: "/auth", send_to: [PERSONAL, LOGIN], repos: null, by: "operator", approved: true, agent_typing: true });
    assert.deepEqual(await valuesOf(w, ok), { username: NEW_USER, password: PASS, totp: null }, "the new username and the record's own password");
    assert.deepEqual(await approve(w, fix), { error: TEXT.fixGone }, "one fix is approved at most once");
    assert.deepEqual(await show(w, fix), { error: TEXT.fixGone });
    const text = w.logs.join("\n");
    for (const v of [USER, PASS, NEW_USER, PASSPHRASE]) assert.ok(!text.includes(v), "no value in the log");
    assert.ok(w.logs.includes(`sign-ins: a username fix ${fix.id} of c-2b000001 personal (scope web-1)`), text);
    assert.ok(w.logs.includes(`sign-ins: showed the username fix ${fix.id} of c-2b000001 personal`), text);
    assert.ok(w.logs.includes(`sign-ins: approved the username fix ${fix.id} of c-2b000001 personal`), text);
  } finally { w.close(); }
});
test("each approved record can get a fix: an agent's record of another repo and an approved offer; the approval keeps by, agent, send_to and the mark", async () => {
  const w = world();
  try {
    await setUp(w);
    w.sessions.set("web-2", { repo: "other/repo", entries: ["personal.com.ar"] });
    await agentSeal(w, "web-2", rec("c-2b000002", "theirs", LOGIN));
    await offerSeal(w, rec("c-2b000003", "offered", PERSONAL));
    await w.snapshot();
    assert.ok((await w.ask("sign_in_reseal", { record: rec("c-2b000003", "offered", PERSONAL) })).data, "the operator approves the offer");
    await w.snapshot();
    const theirs = await propose(w, "web-1", "c-2b000002");
    const a = await approve(w, theirs.data.fix);
    assert.deepEqual(a.data.record, { v: 1, id: "c-2b000002", gen: 2, name: "theirs", origin: LOGIN, path: "/login", send_to: [LOGIN], repos: null, by: "agent", approved: true, agent_typing: true, agent: { repo: "other/repo", scope: "web-2" } });
    assert.deepEqual(await valuesOf(w, a), { username: NEW_USER, password: PASS, totp: null });
    const offered = await propose(w, "web-1", "c-2b000003");
    const b = await approve(w, offered.data.fix);
    assert.deepEqual([b.data.record.by, b.data.record.gen, b.data.record.approved], ["offer", 3, true]);
  } finally { w.close(); }
});

test("the agent's op refuses in C12's order: the snapshot, the state, the seal (another op, id or field, a stale at, a kept rid, no string username), the new username, the scope, the id, the list, the offer that waits, the record that does not open; another kind is a bad request; a password in the object changes nothing", async () => {
  const w = world();
  try {
    assert.deepEqual(await propose(w, "web-1", "c-2b000001"), { error: TEXT.noSnapshot });
    assert.deepEqual(await w.ask("sign_ins", { key: null, records: [] }), { data: { records: 0 } });
    assert.deepEqual(await propose(w, "web-1", "c-2b000001"), { error: TEXT.notSetUp });
    await setUp(w);
    await operatorSeal(w, rec("c-2b000001", "personal", PERSONAL));
    await operatorSeal(w, rec("c-2b000002", "far", "https://far.example"));
    await operatorSeal(w, rec("c-2b000006", "mixed", PERSONAL, { send_to: [PERSONAL, "https://far.example"] }));
    await offerSeal(w, rec("c-2b000003", "offered", PERSONAL));
    await w.snapshot();
    const fixWith = (sealed: object, credential = "c-2b000001", scope = "web-1") => w.ask("sign_in_username_fix", { credential, scope, sealed });
    const sealed = { error: TEXT.sealed };
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: NEW_USER }, { op: "sign_in_agent_seal" })), sealed, "a seal of another op");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: NEW_USER }, { id: "c-2b000002" })), sealed, "a seal of another record");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: NEW_USER }, { field: "password" })), sealed, "a seal of another field");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: NEW_USER }, { at: new Date(T0 - 121_000).toISOString() })), sealed, "a stale at");
    const once = usernameSeal(w, "c-2b000001", { username: NEW_USER });
    assert.ok((await fixWith(once)).data, "the first use");
    assert.deepEqual(await fixWith(once), sealed, "a kept rid");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { name: NEW_USER })), sealed, "no username");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: 7 })), sealed, "a username that is no text");
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: "" })), { error: TEXT.usernameEmpty });
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: "x".repeat(257) })), { error: TEXT.usernameLong });
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: "a‮b" })), { error: TEXT.usernameControl });
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: `${NEW_USER} ` })), { error: TEXT.usernameSpace });
    assert.deepEqual(await fixWith(usernameSeal(w, "c-2b000001", { username: "" }), "c-2b000001", "web-9"), { error: TEXT.usernameEmpty }, "the username comes before the scope");
    assert.deepEqual(await propose(w, "web-9", "c-2b000001"), { error: TEXT.noSession });
    assert.deepEqual(await propose(w, "box/web-1", "c-2b000001"), { error: "bad request" }, "a remote scope breaks the scope pattern");
    assert.deepEqual(await propose(w, "web-1", "c-2b000001", NEW_USER, OP), { error: "bad request" }, "only an agent's kind");
    assert.deepEqual(await w.ask("sign_in_username_fix", { credential: "card-2b000001", scope: "web-1", sealed: usernameSeal(w, "card-2b000001", { username: NEW_USER }) }), { error: "bad request" }, "a card's id breaks the credential's form");
    const unknown = await propose(w, "web-1", "c-2b0000ff");
    assert.deepEqual(unknown, { error: TEXT.noSuchId });
    assert.deepEqual(await propose(w, "web-1", "c-2b000002"), unknown, "a record off the list: the answer of an unknown id");
    assert.deepEqual(await propose(w, "web-1", "c-2b000006"), unknown, "a send_to host off the list");
    assert.deepEqual(await propose(w, "web-1", "c-2b000003"), { error: TEXT.waits });
    await w.snapshot([], ["c-2b000001"]);
    assert.deepEqual(await propose(w, "web-1", "c-2b000001"), unknown, "a removed record is in no snapshot");
    await w.snapshot([{ ...w.files.get("c-2b000003"), id: "c-2b000001", name: "personal", by: "operator", approved: true, gen: 1 }]);
    assert.deepEqual(await propose(w, "web-1", "c-2b000001"), { error: TEXT.cannotOpen }, "a removed id whose file comes again does not open");
    const p = await w.ask("sign_in_username_fix", { credential: "c-2b000003", scope: "web-1", sealed: usernameSeal(w, "c-2b000003", { username: NEW_USER, password: "another" }) });
    assert.deepEqual(p, { error: TEXT.waits }, "the offer still waits");
    assert.ok((await w.ask("sign_in_reseal", { record: rec("c-2b000003", "offered", PERSONAL) })).data);
    await w.snapshot();
    const q = await w.ask("sign_in_username_fix", { credential: "c-2b000003", scope: "web-1", sealed: usernameSeal(w, "c-2b000003", { username: NEW_USER, password: "another not a secret" }) });
    assert.deepEqual(await valuesOf(w, await approve(w, q.data.fix)), { username: NEW_USER, password: PASS, totp: null }, "a password in the object changes nothing");
    w.part.store.handle({ t: "req", id: "lock", op: "sign_ins_lock", by: OP } as Req);
    assert.deepEqual(await propose(w, "web-1", "c-2b000003"), { error: TEXT.locked });
  } finally { w.close(); }
});

test("the checks of a fix: a fix of another form or a changed field does not open; an expired fix, a record sealed again, a removed record and an approved fix are gone; the viewer key of low order; the kinds; the store's state; the show checks the fix before the key", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b000001", "personal", PERSONAL));
    await operatorSeal(w, rec("c-2b000002", "second", PERSONAL));
    await w.snapshot();
    const fix = (await propose(w, "web-1", "c-2b000001")).data.fix;
    const cannot = { error: TEXT.fixCannotOpen }, gone = { error: TEXT.fixGone };
    for (const [what, f] of [
      ["no sealed", { ...fix, sealed: undefined }], ["one more key", { ...fix, x: 1 }], ["v 2", { ...fix, v: 2 }], ["an id of another form", { ...fix, id: "f-0123456789abcdef" }],
      ["a card's id", { ...fix, credential: "card-2b000001" }], ["gen 0", { ...fix, gen: 0 }], ["a remote scope", { ...fix, scope: "box/web-1" }], ["an expires of another form", { ...fix, expires: "tomorrow" }],
      ["another scope", { ...fix, scope: "web-2" }], ["another credential", { ...fix, credential: "c-2b000002" }], ["a later expires", { ...fix, expires: new Date(T0 + 2 * DAY).toISOString() }],
      ["another gen", { ...fix, gen: 2 }], ["another id", { ...fix, id: "u-0000000000000000" }], ["a changed tag", { ...fix, sealed: { ...fix.sealed, tag: fix.sealed.tag.replace(/^./, (c: string) => (c === "A" ? "B" : "A")) } }],
    ] as const) {
      assert.deepEqual(await show(w, JSON.parse(JSON.stringify(f))), cannot, what);
      assert.deepEqual(await approve(w, JSON.parse(JSON.stringify(f))), cannot, what);
    }
    assert.deepEqual(await show(w, "u-0123"), { error: "bad request" }, "a fix that is no object");
    assert.deepEqual(await show(w, fix, "AAAA"), { error: "bad request" }, "a viewer of another form");
    assert.deepEqual(await show(w, fix, Buffer.alloc(32).toString("base64")), { error: TEXT.viewerKey }, "a low-order key");
    assert.deepEqual(await show(w, { ...fix, v: 2 }, Buffer.alloc(32).toString("base64")), cannot, "the fix comes before the key");
    assert.deepEqual(await show(w, fix, VIEWER, TOKEN), { error: "not the operator" });
    assert.deepEqual(await approve(w, fix, TOKEN), { error: "not the operator" });
    assert.deepEqual(await approve(w, fix, DAEMON), { error: "not the operator" });
    // A seal of the record after the fix ends it: a field fix, a reseal, an agent's seal, an approval of another fix.
    const fieldFix = (await w.ask("sign_in_fix", { record: rec("c-2b000001", "personal", PERSONAL, { path: "/p" }), scope: "web-1" }, TOKEN));
    assert.ok(fieldFix.data);
    assert.deepEqual(await show(w, fix), gone, "a field fix before the next snapshot");
    await w.snapshot();
    assert.deepEqual(await approve(w, fix), gone, "a field fix");
    const two = [(await propose(w, "web-1", "c-2b000002")).data.fix, (await propose(w, "web-1", "c-2b000002")).data.fix];
    assert.notEqual(two[0].id, two[1].id);
    assert.ok((await approve(w, two[1])).data);
    assert.deepEqual(await approve(w, two[0]), gone, "an approval of another fix of the record");
    await w.snapshot();
    const late = (await propose(w, "web-1", "c-2b000002")).data.fix;
    w.clock.now = T0 + DAY - 1;
    assert.ok((await show(w, late)).data, "before its expires");
    w.clock.now = T0 + DAY;
    assert.deepEqual(await show(w, late), gone, "at its expires");
    w.clock.now = T0;
    assert.deepEqual(await approve(w, late), gone, "the clock never goes back");
    w.clock.now = T0 + DAY + 1000;
    const removed = (await propose(w, "web-1", "c-2b000002")).data.fix;
    await w.snapshot([], ["c-2b000002"]);
    assert.deepEqual(await approve(w, removed), gone, "a removed record");
    const resealed = (await propose(w, "web-1", "c-2b000001")).data.fix;
    assert.ok((await w.ask("sign_in_reseal", { record: rec("c-2b000001", "personal", PERSONAL) })).data);
    assert.deepEqual(await approve(w, resealed), gone, "a reseal");
    await w.snapshot();
    const locked = (await propose(w, "web-1", "c-2b000001")).data.fix;
    w.part.store.handle({ t: "req", id: "lock", op: "sign_ins_lock", by: OP } as Req);
    assert.deepEqual(await show(w, locked), { error: TEXT.locked });
    assert.deepEqual(await approve(w, locked), { error: TEXT.locked });
    assert.deepEqual([TEXT.fixCannotOpen, TEXT.fixGone, TEXT.viewerKey], ["the username fix cannot be opened", "this username fix is gone", "the viewer key is not valid"]);
  } finally { w.close(); }
});

test("a fix whose record no longer opens: the approval gets the record's text after the fix's checks; a removed id is gone, also when its file comes again", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b000001", "personal", PERSONAL));
    await w.snapshot();
    const fix = (await propose(w, "web-1", "c-2b000001")).data.fix;
    const file = w.files.get("c-2b000001");
    const changed = { ...file, sealed: { ...file.sealed, tag: file.sealed.tag.replace(/^./, (c: string) => (c === "A" ? "B" : "A")) } };
    w.files.set("c-2b000001", changed);
    await w.snapshot();
    assert.ok((await show(w, fix)).data, "the show opens no record");
    assert.deepEqual(await approve(w, fix), { error: TEXT.cannotOpen });
    await w.snapshot([], ["c-2b000001"]);
    await w.snapshot([file]);
    assert.deepEqual(await approve(w, fix), { error: TEXT.fixGone });
  } finally { w.close(); }
});

test("a record that is not approved at the fix's gen: the approval gets this username fix is gone and seals nothing (a record file sealed so with the store key)", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b000001", "personal", PERSONAL));
    await w.snapshot();
    const fix = (await propose(w, "web-1", "c-2b000001")).data.fix;
    const file = w.files.get("c-2b000001");
    const fields = { v: 1, id: "c-2b000001", gen: 1, name: "personal", origin: PERSONAL, path: "/login", send_to: [PERSONAL], repos: null, by: "operator", approved: false };
    const plain = recordPlain(USER, PASS);
    w.files.set("c-2b000001", { ...file, approved: false, state: "offered", sealed: sealRecord(await w.open(), recordAd(fields), plain) });
    plain.fill(0);
    await w.snapshot();
    assert.ok((await show(w, fix)).data, "the fix's checks pass: the same gen, no removed id");
    assert.deepEqual(await approve(w, fix), { error: TEXT.fixGone });
    assert.ok((await w.ask("sign_in_reseal", { record: rec("c-2b000001", "personal", PERSONAL) })).data.record.gen === 2, "the approval sealed nothing: the next gen is 2");
  } finally { w.close(); }
});

test("the viewer key's check: X25519 takes a key of the card's form unless it has low order; only such a key gets the viewer key's text", () => {
  assert.equal(x25519Takes(Buffer.from(VIEWER, "base64")), true);
  for (const low of [Buffer.alloc(32), Buffer.concat([Buffer.from([1]), Buffer.alloc(31)])]) assert.equal(x25519Takes(low), false, low.toString("hex"));
  assert.equal(x25519Takes(Buffer.alloc(31, 9)), false, "not 32 bytes");
});

// ------------------------------------------------------------------ the hello's feature and the vectors' signInsUsername

const U = control.signInsUsername;
const NEW_CANARY = (control.signInScan.canaries as string[]).at(-1)!;

test("the hello's feature sign_ins_username: the part, the fake, --hello on Linux and the Mac; a service without the part answers the three ops unsupported (the vectors' withoutFeature)", () => {
  const dir = tempDir("username-fix-f-");
  try {
    assert.equal(SIGN_INS_USERNAME_FEATURE, "sign_ins_username");
    assert.equal(U.feature, "sign_ins_username");
    const part = new SignInsPart({ stateFolder: join(dir, "state"), log: () => {}, protections: () => null });
    assert.ok(part.features().includes("sign_ins_username"));
    for (const op of SIGN_INS_USERNAME_OPS) assert.ok(Object.hasOwn(part.ops, op), op);
    assert.ok((FAKE_FEATURES as readonly string[]).includes("sign_ins_username"));
    assert.ok(serviceFeatures("linux").includes("sign_ins_username") && serviceFeatures("darwin").includes("sign_ins_username"));
    const withIt = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) as any }, parts: [part] });
    const without = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) as any } });
    const fake = new FakeService({});
    assert.deepEqual(U.withoutFeature.map((v: any) => v.req.op), [...SIGN_INS_USERNAME_OPS]);
    for (const { note, req, res } of U.withoutFeature) {
      assert.equal(checkRequest(req, (op) => without.has(op)), res.error, note);
      assert.equal(checkRequest(req, (op) => withIt.has(op)), null, `with the part: ${note}`);
      assert.equal(checkRequest(req, (op) => fake.has(op)), null, `the fake: ${note}`);
    }
    part.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the vectors' signInsUsername on the fake: each line in its order on a new fake gets its answer", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  for (const { note, req, res } of U.requests) {
    const e = checkRequest(req, (op) => fake.has(op));
    const got = e !== null ? { t: "res", id: req.id, ok: false, error: e } : await Promise.resolve(fake.handle(req)).then((a: any) => ("error" in a ? { t: "res", id: req.id, ok: false, error: a.error } : { t: "res", id: req.id, ok: true, data: a.data }));
    assert.deepEqual(got, res, `${req.id}: ${note}`);
  }
});

test("the fake takes a fix in any key order, and refuses one that it did not make", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  for (const v of U.requests.slice(0, U.requests.findIndex((x: any) => x.req.id === "un22") + 1)) if (checkRequest(v.req, (op) => fake.has(op)) === null) await fake.handle(v.req);
  const fix = U.requests.find((x: any) => x.req.id === "un22").res.data.fix;
  const reordered = Object.fromEntries(Object.entries(fix).reverse());
  assert.deepEqual(Object.keys((await fake.handle({ t: "req", id: "f1", op: "sign_in_username_show", by: OP, fix: reordered, viewer: VIEWER } as Req) as any).data), ["shown"]);
  assert.deepEqual(await fake.handle({ t: "req", id: "f2", op: "sign_in_username_show", by: OP, fix: { ...fix, id: "u-0000000000000000" }, viewer: VIEWER } as Req), { error: TEXT.fixCannotOpen });
  // A record that is not approved at the fix's gen: the fake's approval refuses it too.
  const snap = U.requests.find((x: any) => x.req.id === "un9").req;
  await fake.handle({ ...snap, id: "f3", records: snap.records.map((r: any) => (r.id === fix.credential ? { ...r, approved: false, state: "offered" } : r)) } as Req);
  assert.deepEqual(await fake.handle({ t: "req", id: "f4", op: "sign_in_username_approve", by: OP, fix } as Req), { error: TEXT.fixGone });
});

/** A line of the vectors with the real service's own values: its key, sealed parts and fixes from the earlier answers. */
type Own = { key: any; sealedOf: Map<string, any>; fixOf: Map<string, any> };
function ownLine(v: any, own: Own): any {
  let line = v.req;
  if (line.op === "sign_ins" && line.key !== null) line = { ...line, key: own.key, records: line.records.map((x: any) => ({ ...x, sealed: own.sealedOf.get(`${x.id}:${x.gen}`) ?? x.sealed })) };
  if (v.fix_of) line = { ...line, fix: { ...own.fixOf.get(v.fix_of), ...(v.fix_change ?? {}) } };
  return line;
}

test("the vectors' signInsUsername on the real service (startService: the service's own sessions, Stage1c's list files of the vectors' lists, the store): each line gets its answer, with the service's own key, sealed parts and fixes in the later lines; the fix, the shown seal and the approved record open to the new username, and the record keeps its password", { timeout: 120_000 }, async () => {
  const { startService } = await import("../src/service/service.ts");
  const dir = tempDir("username-fix-vec-");
  mkdirSync(join(dir, "lists"));
  mkdirSync(join(dir, "state"));
  for (const l of control.state.lists) writeFileSync(join(dir, "lists", `${listNameFor(normalizeRepo(l.repo))}.json`), JSON.stringify({ allow: l.allow, repo: l.repo }));
  const logs: string[] = [];
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l: string) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: join(dir, "state") }, signIns: { protections: () => null, paneSecret: PANE_SECRET, now: () => new Date(T0), kdfN: KDF.minN } } as any);
  const viewer = (() => { const key = privateKeyOf(Buffer.from(U.viewer.secret_hex, "hex")); return { key, pub: publicRaw(key) }; })();
  assert.equal(viewer.pub.toString("base64"), U.viewer.public);
  try {
    assert.ok((s.state.hello as any).features.includes("sign_ins_username"));
    const own: Own = { key: null, sealedOf: new Map(), fixOf: new Map() };
    let opened: { key: any; pub: Buffer } | null = null;
    for (const v of U.requests) {
      const line = ownLine(v, own);
      const e = checkRequest(line, (o) => s.state.has(o));
      const a: any = e ? { error: e } : await s.state.handle(line);
      const got = "error" in a ? { t: "res", id: v.req.id, ok: false, error: a.error } : { t: "res", id: v.req.id, ok: true, data: a.data };
      if (!v.res.ok) { assert.deepEqual(got, v.res, `${v.req.id}: ${v.note}`); continue; }
      assert.equal(got.ok, true, `${v.req.id}: ${JSON.stringify(got)}`);
      if (v.req.op === "sign_ins_setup") {
        own.key = got.data.key;
        const k = privateKeyOf(unwrapKey(own.key, await deriveKey(PASSPHRASE, own.key.kdf)));
        opened = { key: k, pub: publicRaw(k) };
      } else if (v.res.data.record) {
        assert.deepEqual(got.data.record, v.res.data.record, `${v.req.id}: ${v.note}`);
        const want = v.req.op === "sign_in_username_approve" ? { username: NEW_CANARY, password: PASS, totp: null } : { username: USER, password: PASS, totp: null };
        assert.deepEqual(JSON.parse(openRecord(opened!, recordAd(got.data.record), got.data.sealed).toString()), want, `${v.req.id}: it opens`);
        own.sealedOf.set(`${got.data.record.id}:${got.data.record.gen}`, got.data.sealed);
      } else if (v.res.data.fix) {
        const { id, expires, sealed, ...rest } = got.data.fix;
        const { id: _i, expires: _e, sealed: _s, ...want } = v.res.data.fix;
        assert.deepEqual(rest, want, `${v.req.id}: the fix's credential, gen and scope`);
        assert.match(id, /^u-[0-9a-f]{16}$/);
        assert.equal(expires, new Date(T0 + DAY).toISOString());
        assert.deepEqual(JSON.parse(openRecord(opened!, fixAd(got.data.fix), sealed).toString()), { username: NEW_CANARY }, `${v.req.id}: the fix opens with the store key`);
        own.fixOf.set(v.req.id, got.data.fix);
      } else if (v.res.data.shown) {
        const fix = own.fixOf.get(v.fix_of);
        const sh = got.data.shown;
        assert.deepEqual(openPaneSeal(sh.text, sh.sender, bindingInfo("browser-sign-in", { op: "sign_in_username_show", fix: fix.id, id: fix.credential, rid: sh.rid, at: sh.at }), viewer), { username: NEW_CANARY }, `${v.req.id}: the card opens it`);
      } else assert.deepEqual(got, v.res, `${v.req.id}: ${v.note}`);
    }
    const text = logs.join("\n");
    for (const c of [USER, PASS, NEW_CANARY]) assert.ok(!text.includes(c), "no value in the log");
  } finally { await s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the control door's log line of the three ops (the vectors' signInsUsername through the real door): each act with its provenance and its answer, no line for a bad request, and no value, fix or seal in the log", { timeout: 120_000 }, async () => {
  const dir = tempDir("username-fix-door-");
  const logs: string[] = [];
  let state!: Stage1a;
  const session = (scope: string): SignInSession | null => {
    const s = state.localSession(scope);
    if (!s) return null;
    const repo = normalizeRepo(s.repo);
    return { repo, entries: control.state.lists.find((l: any) => repo !== null && normalizeRepo(l.repo) === repo)?.allow ?? [] };
  };
  const part = new SignInsPart({ stateFolder: join(dir, "state"), log: (l) => logs.push(l), protections: () => null, now: () => new Date(T0), paneSecret: PANE_SECRET, kdfN: KDF.minN, session });
  state = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) as any }, parts: [part] });
  const door = await ControlDoor.open({ path: join(dir, "control.sock"), admit: async () => ({ ok: true }), handler: state, log: (l) => logs.push(l) });
  const c = await daemonClient(join(dir, "control.sock"));
  try {
    assert.ok((await c.next()).features.includes("sign_ins_username"));
    c.send(DAEMON_HELLO);
    const own: Own = { key: null, sealedOf: new Map(), fixOf: new Map() };
    const fixes: any[] = [];
    for (const v of U.requests) {
      c.send(ownLine(v, own));
      const got = await c.answer(v.req.id, 30_000);
      assert.equal(got.ok ? "ok" : got.error, v.res.ok ? "ok" : v.res.error, `${v.req.id}: ${v.note}`);
      if (got.ok && v.req.op === "sign_ins_setup") own.key = got.data.key;
      if (got.ok && got.data.record) own.sealedOf.set(`${got.data.record.id}:${got.data.record.gen}`, got.data.sealed);
      if (got.ok && got.data.fix) { own.fixOf.set(v.req.id, got.data.fix); fixes.push(got.data.fix); }
    }
    const lines = U.requests.filter((v: any) => (SIGN_INS_USERNAME_OPS as readonly string[]).includes(v.req.op));
    const logged = lines.filter((v: any) => v.res.ok || v.res.error !== "bad request");
    assert.ok(logged.length < lines.length, "the vectors hold a bad request of the ops");
    assert.deepEqual(logs.filter((l) => /^control: sign_in_username_/.test(l)), logged.map((v: any) => `control: ${v.req.op} by ${v.req.by.kind} ${v.req.by.user} via ${v.req.by.via}: ${v.res.ok ? "ok" : v.res.error}`), "one line for each act, in its order");
    assert.ok(logs.filter((l) => /username fix/.test(l) && l.startsWith("sign-ins: ")).every((l) => /^sign-ins: (a username fix u-[0-9a-f]{16} of c-[0-9a-f]{8} [A-Za-z0-9._-]+ \(scope web-[0-9]+\)|(showed|approved) the username fix u-[0-9a-f]{16} of c-[0-9a-f]{8} [A-Za-z0-9._-]+)$/.test(l)), logs.join("\n"));
    const text = logs.join("\n");
    for (const secret of [USER, PASS, PASSPHRASE, NEW_CANARY]) assert.ok(!text.includes(secret), "no value and no passphrase in the log");
    assert.ok(fixes.length === 2);
    for (const f of fixes) for (const part of [f.sealed.ct, f.sealed.epk, f.sealed.tag]) assert.ok(!text.includes(part), "no sealed fix in the log");
    assert.ok(!text.includes("aw1:") && !/"(epk|ct|sealed|shown)"/.test(text), "no seal's form in the log");
  } finally { c.end(); state.stopParts(); await door.stop(); rmSync(dir, { recursive: true, force: true }); }
});
