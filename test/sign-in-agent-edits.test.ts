// The agent's edits of the stored sign-ins (contract C12, the stored sign-ins: the feature sign_ins_agent): an agent's
// field fix (sign_in_fix) and an agent's own seal of a sign-in (sign_in_agent_seal), and sign_in_reseal's change of the
// origin. The store's rules, the record's agent field in the seal, the hello's feature, the vectors' signInsAgent on the
// fake and on the real store, and the service's own session and list. Every value here is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkRequest, ControlDoor, SIGN_INS_AGENT_OPS, type Req } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { serviceFeatures } from "../src/service/main.ts";
import { FakeService, FAKE_FEATURES } from "../src/service/fake.ts";
import { listNameFor, normalizeRepo } from "../src/service/lists/hosts.ts";
import { NO_RECEIVER } from "../src/service/receiver.ts";
import { Stage1c } from "../src/service/stage1c.ts";
import { SignInsPart, SIGN_INS_AGENT_FEATURE } from "../src/service/signins/part.ts";
import { deriveKey, KDF, openRecord, privateKeyOf, publicRaw, RECORD_LABEL, recordAd, unwrapKey } from "../src/service/signins/seal.ts";
import { recordFields, subdomainFits, TEXT, type SignInSession } from "../src/service/signins/store.ts";
import { DAEMON_HELLO, daemonClient } from "./fake-daemon.ts";
import { paneSeal } from "./sign-in-seal.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const S = control.state.sign_ins;
const PANE_SECRET = Buffer.from(control.paneSeal.pane_secret_hex, "hex");
const [USER, PASS, PASSPHRASE] = control.signInScan.canaries as string[];
const T0 = Date.parse("2026-11-10T20:00:00Z");
const AT = new Date(T0).toISOString();
const OP = { kind: "operator", user: "ann", via: "web" } as const, DAEMON = { kind: "daemon", user: "ann", via: "daemon" } as const, TOKEN = { kind: "token", user: "ann", via: "cli" } as const;
const PERSONAL = "https://personal.com.ar", LOGIN = "https://login.personal.com.ar";
type Rec = { id: string; name: string; origin: string; path: string; send_to: string[]; [k: string]: unknown };
const rec = (id: string, name: string, origin: string, o: Partial<Rec> = {}): Rec => ({ id, name, origin, path: "/login", send_to: [origin], ...o });
const OWNER = { repo: "owner/repo", entries: ["personal.com.ar", "a.example"] };

// ------------------------------------------------------------------ a store with the test's sessions

type World = {
  part: SignInsPart; sessions: Map<string, SignInSession>; logs: string[]; files: Map<string, any>;
  ask: (op: string, fields?: Record<string, unknown>, by?: Req["by"]) => Promise<any>;
  /** The daemon's snapshot of the files that it wrote from the answers (and the extra files of a test). */
  snapshot: (extra?: object[]) => Promise<void>;
  open: () => Promise<{ key: any; pub: Buffer }>; close: () => void;
};
let n = 0;
function world(): World {
  const dir = tempDir("agent-edits-");
  const sessions = new Map<string, SignInSession>();
  const logs: string[] = [];
  const files = new Map<string, any>();
  const part = new SignInsPart({ stateFolder: join(dir, "state"), log: (l) => logs.push(l), protections: () => null, now: () => new Date(T0), paneSecret: PANE_SECRET, kdfN: KDF.minN, session: (scope) => sessions.get(scope) ?? null });
  let keyFile: any = null;
  const ask = async (op: string, fields: Record<string, unknown> = {}, by: Req["by"] = op === "sign_ins" ? DAEMON : (SIGN_INS_AGENT_OPS as readonly string[]).includes(op) ? TOKEN : OP) => {
    const req = { t: "req", id: `x${++n}`, op, by, ...fields } as Req;
    // The control door's checks first: the op, the shape, the kind.
    const e = checkRequest(req, (o) => Object.hasOwn(part.ops, o));
    if (e) return { error: e };
    const a: any = await part.ops[op](req);
    if (op === "sign_ins_setup" && a.data) keyFile = a.data.key;
    // The daemon writes each sealed record as one file.
    if (a.data?.record && a.data?.sealed) files.set(a.data.record.id, { ...a.data.record, state: a.data.record.approved ? "usable" : "offered", added: { at: AT, by: "ann", via: "cli" }, changed: null, sealed: a.data.sealed });
    return a;
  };
  const snapshot = async (extra: object[] = []) => { assert.ok((await ask("sign_ins", { key: keyFile, records: [...files.values(), ...extra] })).data); };
  const open = async () => { const k = privateKeyOf(unwrapKey(keyFile, await deriveKey(PASSPHRASE, keyFile.kdf))); return { key: k, pub: publicRaw(k) }; };
  return { part, sessions, logs, files, ask, snapshot, open, close: () => { part.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
const paneKey = (w: World) => w.part.store.paneKey();
const sealOf = (w: World, op: "sign_in_seal" | "sign_in_agent_seal", record: Rec, payload: object = { username: USER, password: PASS }, offer = false) =>
  paneSeal(paneKey(w), payload, { op, record, offer }, { at: AT });
async function setUp(w: World): Promise<void> {
  assert.deepEqual(await w.ask("sign_ins", { key: null, records: [] }), { data: { records: 0 } });
  const a = await w.ask("sign_ins_setup", { sealed: paneSeal(paneKey(w), { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) });
  assert.ok(a.data?.key, JSON.stringify(a));
  await w.snapshot();
  w.sessions.set("web-1", OWNER);
}
const operatorSeal = (w: World, r: Rec, payload?: object) => w.ask("sign_in_seal", { record: r, offer: false, sealed: sealOf(w, "sign_in_seal", r, payload) });
const offerSeal = (w: World, r: Rec) => w.ask("sign_in_seal", { record: r, offer: true, sealed: sealOf(w, "sign_in_seal", r, undefined, true) }, TOKEN);
const agentSeal = (w: World, scope: string, r: Rec, payload?: object) => w.ask("sign_in_agent_seal", { record: r, scope, sealed: sealOf(w, "sign_in_agent_seal", r, payload) });
const fix = (w: World, scope: string, r: Rec) => w.ask("sign_in_fix", { record: r, scope });
const valuesOf = async (w: World, a: any) => JSON.parse(openRecord(await w.open(), recordAd(a.data.record), a.data.sealed).toString());

// ------------------------------------------------------------------ the field fix

test("the subdomain rule: the same scheme and port, and the old host or a subdomain of it; a parent, a sibling, a look-alike, another scheme or another port breaks it (a plain compare of strings)", () => {
  for (const [next, fits] of [
    [PERSONAL, true], [LOGIN, true], ["https://a.b.personal.com.ar", true],
    ["https://com.ar", false], ["https://other.com.ar", false], ["https://evilpersonal.com.ar", false], ["https://personal.com.ar.evil.example", false],
    ["http://login.personal.com.ar", false], ["https://login.personal.com.ar:8443", false],
  ] as const) assert.equal(subdomainFits(PERSONAL, next), fits, next);
  assert.equal(subdomainFits("http://localhost:8080", "http://a.localhost:8080"), true);
  assert.equal(subdomainFits("http://localhost:8080", "http://a.localhost:8081"), false, "another port");
  assert.equal(subdomainFits("http://localhost:8080", "http://a.localhost"), false, "the default port is another port");
});

test("the operator's case: an agent fixes the origin of personal to its login subdomain and seals the record's own values again; a look-alike, a sibling, a parent and another port need the operator and seal nothing", async () => {
  const w = world();
  try {
    await setUp(w);
    const a = await operatorSeal(w, rec("c-2b000001", "personal", PERSONAL));
    await w.snapshot();
    for (const origin of ["https://evilpersonal.com.ar", "https://other.com.ar", "https://com.ar", "https://login.personal.com.ar:8443"]) {
      assert.deepEqual(await fix(w, "web-1", rec("c-2b000001", "personal", origin)), { error: TEXT.needsOperator }, origin);
    }
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000001", "personal", PERSONAL, { send_to: [PERSONAL, "https://other.com.ar"] })), { error: TEXT.needsOperator }, "a send_to origin off the rule");
    const f = await fix(w, "web-1", rec("c-2b000001", "personal", LOGIN, { path: "/auth", send_to: [LOGIN, PERSONAL] }));
    assert.deepEqual(f.data.record, { v: 1, id: "c-2b000001", gen: 2, name: "personal", origin: LOGIN, path: "/auth", send_to: [LOGIN, PERSONAL], repos: null, by: "operator", approved: true }, "the refusals sealed nothing: gen 2");
    assert.deepEqual(await valuesOf(w, f), { username: USER, password: PASS, totp: null }, "the record's own values");
    assert.deepEqual(await valuesOf(w, a), { username: USER, password: PASS, totp: null });
    // A fix may drop an origin from send_to with no rule.
    await w.snapshot();
    const g = await fix(w, "web-1", rec("c-2b000001", "personal", LOGIN, { path: "/auth" }));
    assert.deepEqual(g.data.record.send_to, [LOGIN]);
    assert.ok(w.logs.includes("sign-ins: an agent's field fix c-2b000001 personal (scope web-1)"), w.logs.join("\n"));
    assert.ok(!w.logs.join("\n").includes(USER) && !w.logs.join("\n").includes(PASS), "no value in the log");
  } finally { w.close(); }
});

test("a fix of each field that only the operator changes gets the operator's text and seals nothing: the mark (on and off), by, approved, repos and agent; the record's own values pass", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b000002", "plain", PERSONAL));
    await agentSeal(w, "web-1", rec("c-2b000003", "typed", LOGIN));
    await w.snapshot();
    const plain = (o: Partial<Rec>) => rec("c-2b000002", "plain", PERSONAL, o);
    for (const [what, r] of [
      ["the mark on", plain({ agent_typing: true })], ["by agent", plain({ by: "agent" })], ["by offer", plain({ by: "offer" })],
      ["approved false", plain({ approved: false })], ["repos", plain({ repos: ["owner/repo"] })], ["repos as text", plain({ repos: "null" })],
      ["an agent field on an operator's record", plain({ agent: { repo: "owner/repo", scope: "web-1" } })], ["agent null", plain({ agent: null })],
    ] as const) assert.deepEqual(await fix(w, "web-1", r), { error: TEXT.needsOperator }, what);
    const typed = (o: Partial<Rec>) => rec("c-2b000003", "typed", LOGIN, { agent_typing: true, ...o });
    for (const [what, r] of [
      ["no mark reads false: a lowering", rec("c-2b000003", "typed", LOGIN)], ["the mark false", typed({ agent_typing: false })],
      ["another scope in agent", typed({ agent: { repo: "owner/repo", scope: "web-2" } })], ["another repo in agent", typed({ agent: { repo: "other/repo", scope: "web-1" } })],
      ["agent with one more key", typed({ agent: { repo: "owner/repo", scope: "web-1", x: 1 } })], ["by operator", typed({ by: "operator" })],
    ] as const) assert.deepEqual(await fix(w, "web-1", r), { error: TEXT.needsOperator }, what);
    // The record's own values pass, in any key order.
    const p = await fix(w, "web-1", plain({ by: "operator", approved: true, repos: null }));
    assert.deepEqual([p.data.record.gen, p.data.record.by, p.data.record.agent_typing], [2, "operator", undefined], "gen 2: the refusals sealed nothing");
    const t = await fix(w, "web-1", typed({ by: "agent", agent: { scope: "web-1", repo: "owner/repo" }, path: "/start" }));
    assert.deepEqual(t.data.record, { v: 1, id: "c-2b000003", gen: 2, name: "typed", origin: LOGIN, path: "/start", send_to: [LOGIN], repos: null, by: "agent", approved: true, agent_typing: true, agent: { repo: "owner/repo", scope: "web-1" } }, "the agent's record keeps its by, agent and mark");
  } finally { w.close(); }
});

test("a fix and the name: an agent renames its own records freely; a new name for a record not by an agent (the operator's, an approved offer's) needs the operator; the name stays unique among the approved records (an offer that waits holds no name), before the operator's approval; a fix of an offer that waits is refused", async () => {
  const w = world();
  try {
    await setUp(w);
    const mark = { agent_typing: true };
    await agentSeal(w, "web-1", rec("c-2b000004", "one", PERSONAL));
    await agentSeal(w, "web-1", rec("c-2b000005", "two", PERSONAL));
    await offerSeal(w, rec("c-2b000006", "offered", PERSONAL));
    await operatorSeal(w, rec("c-2b000017", "bank", PERSONAL));
    await offerSeal(w, rec("c-2b000018", "approved-offer", PERSONAL));
    await w.snapshot();
    assert.ok((await w.ask("sign_in_reseal", { record: rec("c-2b000018", "approved-offer", PERSONAL) })).data, "the operator approves the offer");
    await w.snapshot();
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000017", "bank-old", PERSONAL)), { error: TEXT.needsOperator }, "the rename of an operator's record");
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000018", "approved-offer-2", PERSONAL)), { error: TEXT.needsOperator }, "the rename of an approved offer (by offer)");
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000017", "one", PERSONAL)), { error: TEXT.nameTaken }, "the name check comes before the operator's approval");
    assert.ok((await fix(w, "web-1", rec("c-2b000017", "bank", PERSONAL, { path: "/p" }))).data, "the operator's record keeps its name: no approval");
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000004", "two", PERSONAL, mark)), { error: TEXT.nameTaken });
    assert.ok((await fix(w, "web-1", rec("c-2b000004", "offered", PERSONAL, mark))).data, "an agent renames its own record, to the name of an offer that waits");
    w.sessions.set("web-2", { repo: "other/repo", entries: ["personal.com.ar"] });
    assert.deepEqual(await fix(w, "web-2", rec("c-2b000005", "two-old", PERSONAL, mark)), { error: TEXT.needsOperator }, "the rename of an agent's record of another repo");
    assert.ok((await fix(w, "web-2", rec("c-2b000005", "two", PERSONAL, { ...mark, path: "/q" }))).data, "another repo's session may fix a field but the name");
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000006", "offered", LOGIN)), { error: TEXT.waits });
    assert.equal(TEXT.waits, "the stored sign-in waits for the operator's approval");
  } finally { w.close(); }
});

test("the calling session: a scope that is no local session gets no such session; a remote scope and another kind are bad requests; a record off the session's list gets the answer of an unknown id (also an offer that waits there); an entry covers its subdomains", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b000007", "far", "https://far.example"));
    await offerSeal(w, rec("c-2b000008", "far-offer", "https://far.example"));
    await operatorSeal(w, rec("c-2b000009", "near", LOGIN));
    await w.snapshot();
    assert.deepEqual(await fix(w, "web-9", rec("c-2b000009", "near", LOGIN)), { error: TEXT.noSession });
    assert.equal(TEXT.noSession, "no such session");
    assert.deepEqual(await fix(w, "box/web-1", rec("c-2b000009", "near", LOGIN)), { error: "bad request" }, "a remote scope breaks the scope pattern");
    assert.deepEqual(await w.ask("sign_in_fix", { record: rec("c-2b000009", "near", LOGIN), scope: "web-1" }, OP), { error: "bad request" }, "only an agent's kind");
    assert.deepEqual(await w.ask("sign_in_fix", { record: rec("c-2b000009", "near", LOGIN) }), { error: "bad request" }, "no scope");
    const unknown = await fix(w, "web-1", rec("c-2b0000ff", "far", "https://far.example"));
    assert.deepEqual(unknown, { error: TEXT.noSuchId });
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000007", "far", "https://far.example")), unknown, "an id off the list: the same answer as an unknown id");
    assert.deepEqual(await fix(w, "web-1", rec("c-2b000008", "far-offer", "https://far.example")), unknown, "an offer that waits off the list: the same answer");
    assert.ok((await fix(w, "web-1", rec("c-2b000009", "near", LOGIN, { path: "/p" }))).data, "personal.com.ar covers login.personal.com.ar");
    w.sessions.set("web-2", { repo: "other/repo", entries: [] });
    assert.deepEqual(await fix(w, "web-2", rec("c-2b000009", "near", LOGIN)), unknown, "a session whose list covers no host");
  } finally { w.close(); }
});

test("sign_in_reseal takes a change of the origin (the operator's act is the approval), with the record's own values, by and agent", async () => {
  const w = world();
  try {
    await setUp(w);
    await operatorSeal(w, rec("c-2b00000a", "moved", PERSONAL));
    await agentSeal(w, "web-1", rec("c-2b00000b", "agent-moved", LOGIN));
    await w.snapshot();
    const a = await w.ask("sign_in_reseal", { record: rec("c-2b00000a", "moved", "https://elsewhere.example") });
    assert.deepEqual([a.data.record.origin, a.data.record.send_to, a.data.record.by, a.data.record.gen], ["https://elsewhere.example", ["https://elsewhere.example"], "operator", 2]);
    assert.deepEqual(await valuesOf(w, a), { username: USER, password: PASS, totp: null });
    const b = await w.ask("sign_in_reseal", { record: rec("c-2b00000b", "agent-moved", "https://elsewhere.example", { agent_typing: true }) });
    assert.deepEqual([b.data.record.by, b.data.record.agent, b.data.record.agent_typing], ["agent", { repo: "owner/repo", scope: "web-1" }, true], "the record's own by and agent");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ an agent's seal

test("an agent's seal with a new name: approved at once and usable, by agent, the mark, agent with the session's repo and scope, send_to its origin, whatever the request holds; the values open with the store key", async () => {
  const w = world();
  try {
    await setUp(w);
    const r = rec("c-2b00000c", "agent-site", LOGIN, { send_to: [LOGIN, "https://x.personal.com.ar"], agent_typing: false, by: "operator", approved: false, repos: ["x"], agent: { repo: "other/repo", scope: "web-7" } });
    const a = await agentSeal(w, "web-1", r);
    assert.deepEqual(a.data.record, { v: 1, id: "c-2b00000c", gen: 1, name: "agent-site", origin: LOGIN, path: "/login", send_to: [LOGIN], repos: null, by: "agent", approved: true, agent_typing: true, agent: { repo: "owner/repo", scope: "web-1" } });
    assert.deepEqual(await valuesOf(w, a), { username: USER, password: PASS, totp: null });
    await w.snapshot();
    const found = w.part.store.named("agent-site");
    assert.ok(found && found.fields.agent_typing === true, "the sign-in act and type_secret find it");
    const use = w.part.store.openForUse(found!.file);
    assert.ok("password" in use && use.username.toString() === USER && use.password.toString() === PASS, "it opens for an act");
    assert.ok(w.logs.includes("sign-ins: an agent sealed c-2b00000c agent-site (scope web-1)"), w.logs.join("\n"));
    assert.ok(!w.logs.join("\n").includes(USER) && !w.logs.join("\n").includes(PASS), "no value in the log");
    // The order: the pane's seal before the scope; the seal binds the op (a seal of sign_in_seal does not open here).
    const r2 = rec("c-2b00000d", "agent-two", LOGIN);
    assert.deepEqual(await w.ask("sign_in_agent_seal", { record: r2, scope: "web-1", sealed: sealOf(w, "sign_in_seal", r2) }), { error: TEXT.sealed }, "a seal of another op");
    assert.deepEqual(await w.ask("sign_in_agent_seal", { record: r2, scope: "web-9", sealed: sealOf(w, "sign_in_agent_seal", r2) }), { error: TEXT.noSession });
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b00000e", "off", "https://far.example")), { error: TEXT.offList });
    assert.deepEqual(await w.ask("sign_in_agent_seal", { record: r2, scope: "web-1", sealed: sealOf(w, "sign_in_agent_seal", r2) }, OP), { error: "bad request" }, "only an agent's kind");
  } finally { w.close(); }
});

test("an agent's seal over the same repo's agent record replaces its values with the same id; over an operator's record, an offer or another repo's agent record it is refused; a new id must be new; the repo null is one repo", async () => {
  const w = world();
  try {
    await setUp(w);
    w.sessions.set("web-2", { repo: "other/repo", entries: ["personal.com.ar"] });
    w.sessions.set("web-3", { repo: null, entries: ["personal.com.ar"] });
    w.sessions.set("web-4", { repo: "owner/repo", entries: ["personal.com.ar"] });
    const first = await agentSeal(w, "web-1", rec("c-2b000010", "mine", LOGIN));
    await operatorSeal(w, rec("c-2b000011", "operators", PERSONAL));
    await offerSeal(w, rec("c-2b000012", "offered", PERSONAL));
    await agentSeal(w, "web-2", rec("c-2b000013", "theirs", PERSONAL));
    await agentSeal(w, "web-3", rec("c-2b000014", "no-repo", PERSONAL));
    await w.snapshot();
    // Another session of the same repo replaces the values: the same id, the next gen, the new values and the new scope.
    const NEW = { username: "agent-user-2.example.test", password: "made-up-pass-2" };
    const again = await agentSeal(w, "web-4", rec("c-2b000010", "mine", PERSONAL, { path: "/new" }), NEW);
    assert.deepEqual(again.data.record, { v: 1, id: "c-2b000010", gen: 2, name: "mine", origin: PERSONAL, path: "/new", send_to: [PERSONAL], repos: null, by: "agent", approved: true, agent_typing: true, agent: { repo: "owner/repo", scope: "web-4" } });
    assert.deepEqual(await valuesOf(w, again), { ...NEW, totp: null }, "the new values");
    assert.deepEqual(await valuesOf(w, first), { username: USER, password: PASS, totp: null });
    for (const [what, r] of [["an operator's record", rec("c-2b000011", "operators", PERSONAL)], ["an offer", rec("c-2b000012", "offered", PERSONAL)], ["another repo's agent record", rec("c-2b000013", "theirs", PERSONAL)], ["a record of no repo", rec("c-2b000014", "no-repo", PERSONAL)]] as const) {
      assert.deepEqual(await agentSeal(w, "web-1", r, NEW), { error: TEXT.noReplace }, what);
    }
    assert.equal(TEXT.noReplace, "an agent cannot replace this stored sign-in");
    assert.ok((await agentSeal(w, "web-3", rec("c-2b000014", "no-repo", PERSONAL), NEW)).data, "the repo null is one repo");
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000015", "operators", PERSONAL)), { error: TEXT.nameTaken }, "a new id with an approved record's name");
    assert.ok((await agentSeal(w, "web-1", rec("c-2b000016", "offered", PERSONAL))).data, "an offer that waits holds no name");
    // c-2b000016 is sealed, and no snapshot holds it yet: it is no new id.
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000016", "offered-2", PERSONAL)), { error: TEXT.newId });
    // A removed id.
    w.files.delete("c-2b000013");
    await w.snapshot();
    assert.deepEqual(await agentSeal(w, "web-2", rec("c-2b000013", "theirs", PERSONAL)), { error: TEXT.removed });
  } finally { w.close(); }
});

test("an agent's seal over its repo's agent record whose host left the session's list gets the list's text, after the owner and the opening and before the name, and the record stays; a record whose host is on the list is replaced as before", async () => {
  const w = world();
  try {
    await setUp(w);
    w.sessions.set("web-2", { repo: "other/repo", entries: ["a.example"] });
    const left = await agentSeal(w, "web-1", rec("c-2b000030", "left", "https://a.example"));
    await agentSeal(w, "web-1", rec("c-2b000031", "kept", LOGIN));
    await agentSeal(w, "web-2", rec("c-2b000032", "theirs", "https://a.example"));
    // The same repo's record of a.example whose seal does not open: a program changed its id.
    w.files.set("c-2b000033", { ...w.files.get("c-2b000030"), id: "c-2b000033", name: "broken" });
    await w.snapshot();
    w.sessions.set("web-1", { repo: "owner/repo", entries: ["personal.com.ar"] });
    const NEW = { username: "agent-user-3.example.test", password: "made-up-pass-3" };
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000030", "left", PERSONAL), NEW), { error: TEXT.offList }, "a new origin on the list");
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000032", "theirs", PERSONAL), NEW), { error: TEXT.noReplace }, "the owner first");
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000033", "broken", PERSONAL), NEW), { error: TEXT.cannotOpen }, "the opening before the list");
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000030", "kept", PERSONAL), NEW), { error: TEXT.offList }, "the list before the name");
    assert.deepEqual(w.logs.filter((l) => l.startsWith("sign-ins: an agent sealed c-2b000030")), ["sign-ins: an agent sealed c-2b000030 left (scope web-1)"]);
    await w.snapshot();
    const held = w.part.store.named("left");
    assert.deepEqual(held?.fields, left.data.record, "the record stays: its origin, gen and fields");
    const use = w.part.store.openForUse(held!.file);
    assert.ok("password" in use && use.username.toString() === USER && use.password.toString() === PASS, "the record keeps its values");
    // A record whose host is on the list (an entry covers its subdomain) is replaced as before.
    const kept = await agentSeal(w, "web-1", rec("c-2b000031", "kept", PERSONAL), NEW);
    assert.deepEqual([kept.data?.record.gen, kept.data?.record.origin], [2, PERSONAL], JSON.stringify(kept));
    assert.deepEqual(await valuesOf(w, kept), { ...NEW, totp: null });
    // With a.example on the list again the record is replaced with the next gen: the refusals sealed nothing.
    w.sessions.set("web-1", OWNER);
    const again = await agentSeal(w, "web-1", rec("c-2b000030", "left", PERSONAL), NEW);
    assert.deepEqual([again.data?.record.gen, again.data?.record.origin], [2, PERSONAL], JSON.stringify(again));
  } finally { w.close(); }
});

test("the agent field in the seal: one more element of the additional data only when present; a file whose agent field or by a program removed or changed does not open; a record sealed before it opens as before", async () => {
  const r = { v: 1, id: "c-2b000020", gen: 1, name: "s", origin: LOGIN, path: "/", send_to: [LOGIN], repos: null, by: "operator", approved: true };
  assert.equal(recordAd(r).toString(), JSON.stringify([RECORD_LABEL, 1, "c-2b000020", 1, "s", LOGIN, "/", [LOGIN], null, "operator", true]), "no agent: the ten fields as before");
  assert.equal(recordAd({ ...r, by: "agent", agent_typing: true, agent: { repo: "owner/repo", scope: "web-1" } }).toString(),
    JSON.stringify([RECORD_LABEL, 1, "c-2b000020", 1, "s", LOGIN, "/", [LOGIN], null, "agent", true, "agent_typing", ["agent", "owner/repo", "web-1"]]), "the agent element after the mark's");
  const file = { ...r, sealed: {} };
  assert.equal(recordFields({ ...file, by: "agent" }), null, "by agent with no agent field breaks the shape");
  assert.equal(recordFields({ ...file, agent: { repo: null, scope: "web-1" } }), null, "an agent field on another by");
  assert.equal(recordFields({ ...file, by: "agent", agent: { repo: null, scope: "a/b" } }), null, "a scope off the pattern");
  assert.equal(recordFields({ ...file, by: "agent", agent: { repo: 1, scope: "web-1" } }), null, "a repo that is no text");
  assert.equal(recordFields({ ...file, by: "agent", agent: { repo: null, scope: "web-1", x: 1 } }), null, "one more key");
  assert.deepEqual(recordFields({ ...file, by: "agent", agent: { repo: null, scope: "web-1" } })?.agent, { repo: null, scope: "web-1" });
  const w = world();
  try {
    await setUp(w);
    const old = await operatorSeal(w, rec("c-2b000021", "old", PERSONAL));
    const mine = await agentSeal(w, "web-1", rec("c-2b000022", "mine", LOGIN));
    await w.snapshot();
    assert.ok("password" in w.part.store.openForUse(w.files.get("c-2b000021")), "a record with no agent field opens as before");
    const f = w.files.get("c-2b000022");
    assert.ok("password" in w.part.store.openForUse(f));
    const { agent, ...noAgent } = f;
    for (const [what, edited] of [
      ["agent removed, by operator", { ...noAgent, by: "operator" }], ["agent removed, by offer", { ...noAgent, by: "offer" }],
      ["another scope", { ...f, agent: { ...agent, scope: "web-2" } }], ["another repo", { ...f, agent: { ...agent, repo: "other/repo" } }], ["no repo", { ...f, agent: { ...agent, repo: null } }],
      ["the mark removed", (({ agent_typing, ...x }) => x)(f)],
    ] as const) assert.deepEqual(w.part.store.openForUse(edited as any), { refused: "cannot_open" }, what);
    const added = { ...w.files.get("c-2b000021"), by: "agent", agent: { repo: "owner/repo", scope: "web-1" } };
    assert.deepEqual(w.part.store.openForUse(added), { refused: "cannot_open" }, "an operator's record that a program made an agent's");
    // A program that makes an operator's record look like the agent's own gets no replace: the record does not open.
    w.files.set("c-2b000021", added);
    await w.snapshot();
    assert.deepEqual(await agentSeal(w, "web-1", rec("c-2b000021", "old", PERSONAL)), { error: TEXT.cannotOpen });
    assert.deepEqual(await valuesOf(w, old), { username: USER, password: PASS, totp: null });
    assert.ok(mine.data.record.agent);
  } finally { w.close(); }
});

// ------------------------------------------------------------------ the feature and the service

test("the hello's feature sign_ins_agent: the part, the fake, --hello on Linux and the Mac; a service without the part answers the two ops unsupported (the vectors' withoutFeature)", () => {
  const dir = tempDir("agent-edits-f-");
  try {
    assert.equal(SIGN_INS_AGENT_FEATURE, "sign_ins_agent");
    const part = new SignInsPart({ stateFolder: join(dir, "state"), log: () => {}, protections: () => null });
    assert.ok(part.features().includes("sign_ins_agent"));
    assert.ok((FAKE_FEATURES as readonly string[]).includes("sign_ins_agent"));
    assert.ok(serviceFeatures("linux").includes("sign_ins_agent") && serviceFeatures("darwin").includes("sign_ins_agent"));
    const withIt = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) as any }, parts: [part] });
    const without = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) as any } });
    const fake = new FakeService({});
    for (const { note, req, res } of control.signInsAgent.withoutFeature) {
      assert.equal(checkRequest(req, (op) => without.has(op)), res.error, note);
      assert.equal(checkRequest(req, (op) => withIt.has(op)), null, `with the part: ${note}`);
      assert.equal(checkRequest(req, (op) => fake.has(op)), null, `the fake: ${note}`);
    }
    part.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the vectors' signInsAgent on the fake: each line in its order on a new fake gets its answer", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  for (const { note, req, res } of control.signInsAgent.requests) {
    const e = checkRequest(req, (op) => fake.has(op));
    const got = e !== null ? { t: "res", id: req.id, ok: false, error: e } : await Promise.resolve(fake.handle(req)).then((a: any) => ("error" in a ? { t: "res", id: req.id, ok: false, error: a.error } : { t: "res", id: req.id, ok: true, data: a.data }));
    assert.deepEqual(got, res, `${req.id}: ${note}`);
  }
});

test("the fake seals what the service seals in each op: the operator's seal with the mark, an offer with none and send_to its origin", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  let id = 0;
  const ask = async (op: string, fields: Record<string, unknown>, by: Req["by"]) => {
    const req = { t: "req", id: `f${++id}`, op, by, ...fields } as Req;
    return checkRequest(req, (o) => fake.has(o)) ?? await fake.handle(req);
  };
  const seal = (op: string, record?: Rec, offer?: boolean) => paneSeal(S.pane_key, { username: USER, password: PASS }, { op, record, offer }, { at: AT });
  await ask("sign_ins", { key: null, records: [] }, DAEMON);
  assert.ok(((await ask("sign_ins_setup", { sealed: paneSeal(S.pane_key, { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) }, OP)) as any).data);
  await ask("sign_ins", { key: S.key, records: [] }, DAEMON);
  const marked = rec("c-2b000040", "marked", PERSONAL, { send_to: [PERSONAL, LOGIN], agent_typing: true });
  const a: any = await ask("sign_in_seal", { record: marked, offer: false, sealed: seal("sign_in_seal", marked, false) }, OP);
  assert.deepEqual([a.data.record.agent_typing, a.data.record.send_to], [true, [PERSONAL, LOGIN]]);
  const offered = rec("c-2b000041", "offered", PERSONAL, { send_to: [PERSONAL, LOGIN], agent_typing: true });
  const o: any = await ask("sign_in_seal", { record: offered, offer: true, sealed: seal("sign_in_seal", offered, true) }, TOKEN);
  assert.deepEqual([o.data.record.agent_typing, o.data.record.send_to], [undefined, [PERSONAL]]);
});

test("the fake's calling session follows the service: the list no-repo for no repo, the list of the lowercased repo, no list for an unread repo, and no list for a scope that two sessions share", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  let id = 0;
  const ask = async (op: string, fields: Record<string, unknown>, by: Req["by"]) => {
    const req = { t: "req", id: `g${++id}`, op, by, ...fields } as Req;
    return checkRequest(req, (o) => fake.has(o)) ?? await fake.handle(req);
  };
  const item = (scope: string, repo: string | null) => ({ scope, repo, roots: [{ pid: 3100, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null });
  await ask("set_sessions", { sessions: [item("web-1", "Owner/Repo"), item("web-3", null), item("web-5", "not a repo")], remote: [], box: { hosts: [], cookie_names: [] } }, DAEMON);
  assert.ok(((await ask("list_set", { list: "no-repo", add: ["b.example"], remove: [] }, OP)) as any).data);
  await ask("sign_ins", { key: null, records: [] }, DAEMON);
  await ask("sign_ins_setup", { sealed: paneSeal(S.pane_key, { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) }, OP);
  await ask("sign_ins", { key: S.key, records: [] }, DAEMON);
  const store = (r: Rec, scope: string) => ask("sign_in_agent_seal", { record: r, scope, sealed: paneSeal(S.pane_key, { username: USER, password: PASS }, { op: "sign_in_agent_seal", record: r }, { at: AT }) }, TOKEN);
  const a: any = await store(rec("c-2b000050", "lower", "https://a.example"), "web-1");
  assert.deepEqual(a.data?.record?.agent, { repo: "owner/repo", scope: "web-1" }, `the list of owner/repo: ${JSON.stringify(a)}`);
  const b: any = await store(rec("c-2b000051", "none", "https://b.example"), "web-3");
  assert.deepEqual(b.data?.record?.agent, { repo: null, scope: "web-3" }, `the list no-repo: ${JSON.stringify(b)}`);
  assert.deepEqual(await store(rec("c-2b000052", "unread", "https://a.example"), "web-5"), { error: TEXT.offList }, "no list for an unread repo");
  assert.deepEqual(await ask("sign_ins", { key: S.key, records: [{ ...a.data.record, state: "usable", added: { at: AT, by: "ann", via: "cli" }, changed: null, sealed: a.data.sealed }] }, DAEMON), { data: { records: 1 } });
  // The door's shape step refuses a set_sessions that names one scope twice, so this one goes past the door.
  assert.deepEqual(fake.handle({ t: "req", id: "g-twin", op: "set_sessions", by: DAEMON, sessions: [item("twin", "Owner/Repo"), item("twin", "owner/repo")], remote: [], box: { hosts: [], cookie_names: [] } } as Req), { data: {} });
  assert.deepEqual(await store(rec("c-2b000053", "twin", "https://a.example"), "twin"), { error: TEXT.offList }, "no list for a scope that two sessions share, as Stage1c.entriesOf");
  assert.deepEqual(await ask("sign_in_fix", { record: rec("c-2b000050", "lower", "https://a.example"), scope: "twin" }, TOKEN), { error: TEXT.noSuchId }, "the fix of a scope that two sessions share sees no record");
  assert.deepEqual(await ask("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: 4 }, { kind: "daemon", user: "ann", via: "config" }), { data: {} });
  assert.deepEqual(fake.handle({ t: "req", id: "g-twin-2", op: "set_sessions", by: DAEMON, sessions: [item("web-1", "Owner/Repo"), item("twin", "Owner/Repo"), item("twin", "owner/repo")], remote: [], box: { hosts: [], cookie_names: [] } } as Req), { data: {} });
  const c: any = await store(rec("c-2b000054", "capped", "https://c.example"), "web-1");
  assert.deepEqual(c.data?.record?.repos, [listNameFor("owner/repo")], `with repo profiles web-1 seals its profile's key: ${JSON.stringify(c)}`);
  assert.deepEqual(await store(rec("c-2b000055", "capped-twin", "https://c.example"), "twin"), { error: TEXT.offList }, "with repo profiles a scope that two sessions share has no profile key, as Stage1c.profileOfScope");
});

test("the fake follows the service: an agent's seal over its repo's agent record whose host left the session's list gets the list's text, with the list and with repo profiles; a record whose host is on the list is replaced", async () => {
  const fake = new FakeService({ now: () => new Date(T0) });
  let id = 0;
  const ask = async (op: string, fields: Record<string, unknown>, by: Req["by"]) => {
    const req = { t: "req", id: `h${++id}`, op, by, ...fields } as Req;
    return checkRequest(req, (o) => fake.has(o)) ?? await fake.handle(req);
  };
  const CONFIG = { kind: "daemon", user: "ann", via: "config" } as const;
  const item = (scope: string, repo: string | null) => ({ scope, repo, roots: [{ pid: 3100, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null });
  await ask("set_sessions", { sessions: [item("web-1", "owner/repo")], remote: [], box: { hosts: [], cookie_names: [] } }, DAEMON);
  assert.ok(((await ask("list_set", { list: "owner-repo", add: ["a.localhost"], remove: [] }, OP)) as any).data);
  assert.deepEqual(await ask("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: null }, CONFIG), { data: {} });
  await ask("sign_ins", { key: null, records: [] }, DAEMON);
  await ask("sign_ins_setup", { sealed: paneSeal(S.pane_key, { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) }, OP);
  await ask("sign_ins", { key: S.key, records: [] }, DAEMON);
  const store = (r: Rec) => ask("sign_in_agent_seal", { record: r, scope: "web-1", sealed: paneSeal(S.pane_key, { username: USER, password: PASS }, { op: "sign_in_agent_seal", record: r }, { at: AT }) }, TOKEN);
  const file = (a: any) => ({ ...a.data.record, state: "usable", added: { at: AT, by: "ann", via: "cli" }, changed: null, sealed: a.data.sealed });
  const files: object[] = [];
  for (const [i, name, origin] of [["c-2b000060", "left", "https://a.example"], ["c-2b000061", "kept", "https://old.example"], ["c-2b000062", "local", "http://a.localhost"]]) {
    const a: any = await store(rec(i, name, origin));
    assert.ok(a.data, JSON.stringify(a));
    files.push(file(a));
  }
  const broken = { ...files[0], id: "c-2b000063", name: "broken", origin: "https://a.example/login", send_to: ["https://a.example/login"] };
  assert.deepEqual(await ask("sign_ins", { key: S.key, records: [...files, broken] }, DAEMON), { data: { records: 4 } });
  assert.ok(((await ask("list_set", { list: "owner-repo", add: [], remove: ["a.example"] }, OP)) as any).data);
  assert.deepEqual(await store(rec("c-2b000060", "left", "https://old.example")), { error: TEXT.offList });
  assert.deepEqual(await store(rec("c-2b000060", "kept", "https://old.example")), { error: TEXT.offList }, "the list before the name");
  assert.deepEqual(await store(rec("c-2b000063", "broken", "https://old.example")), { error: TEXT.cannotOpen }, "the opening before the list, as the service's");
  const kept: any = await store(rec("c-2b000061", "kept", "http://a.localhost"));
  assert.deepEqual([kept.data?.record.gen, kept.data?.record.origin], [2, "http://a.localhost"], JSON.stringify(kept));
  // With repo profiles the list is "*", which takes no loopback host.
  assert.deepEqual(await ask("config", { enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: 4 }, CONFIG), { data: {} });
  assert.deepEqual(await store(rec("c-2b000062", "local", "https://c.example")), { error: TEXT.offList }, "with repo profiles");
  assert.ok(((await store(rec("c-2b000060", "left", "https://c.example"))) as any).data, "with repo profiles a.example is a public host");
});

test("the vectors' signInsAgent on the real service (startService: the service's own sessions, Stage1c's list files of the vectors' lists, the store): each line gets its answer, with the service's own key and sealed parts in the later snapshots; the values of its seals open with the store key", { timeout: 120_000 }, async () => {
  const { startService } = await import("../src/service/service.ts");
  const dir = tempDir("agent-edits-vec-");
  mkdirSync(join(dir, "lists"));
  mkdirSync(join(dir, "state"));
  for (const l of control.state.lists) writeFileSync(join(dir, "lists", `${listNameFor(normalizeRepo(l.repo))}.json`), JSON.stringify({ allow: l.allow, repo: l.repo }));
  const logs: string[] = [];
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l: string) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: join(dir, "state") }, signIns: { protections: () => null, paneSecret: PANE_SECRET, now: () => new Date(T0), kdfN: KDF.minN } } as any);
  try {
    assert.ok((s.state.hello as any).features.includes("sign_ins_agent"));
    let key: any = null, opened: { key: any; pub: Buffer } | null = null;
    const sealedOf = new Map<string, any>();
    for (const v of control.signInsAgent.requests) {
      let line = v.req;
      if (line.op === "sign_ins" && line.key !== null) line = { ...line, key, records: line.records.map((x: any) => ({ ...x, sealed: sealedOf.get(`${x.id}:${x.gen}`) ?? x.sealed })) };
      const e = checkRequest(line, (o) => s.state.has(o));
      const a: any = e ? { error: e } : await s.state.handle(line);
      const got = "error" in a ? { t: "res", id: v.req.id, ok: false, error: a.error } : { t: "res", id: v.req.id, ok: true, data: a.data };
      if (v.res.ok && v.req.op === "sign_ins_setup") {
        key = got.data.key;
        const k = privateKeyOf(unwrapKey(key, await deriveKey(PASSPHRASE, key.kdf)));
        opened = { key: k, pub: publicRaw(k) };
      } else if (v.res.ok && v.res.data.record) {
        assert.equal(got.ok, true, `${v.req.id}: ${JSON.stringify(got)}`);
        assert.deepEqual(got.data.record, v.res.data.record, `${v.req.id}: ${v.note}`);
        assert.deepEqual(JSON.parse(openRecord(opened!, recordAd(got.data.record), got.data.sealed).toString()), { username: USER, password: PASS, totp: null }, `${v.req.id}: it opens`);
        sealedOf.set(`${got.data.record.id}:${got.data.record.gen}`, got.data.sealed);
      } else assert.deepEqual(got, v.res, `${v.req.id}: ${v.note}`);
    }
    assert.ok(!logs.join("\n").includes(USER) && !logs.join("\n").includes(PASS), "no value in the log");
  } finally { await s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the control door's log line of sign_in_fix and sign_in_agent_seal (the vectors' signInsAgent through the real door): each act with its provenance and its answer, no line for a bad request, and no value, passphrase, sealed part or pane's seal in the log", { timeout: 120_000 }, async () => {
  const dir = tempDir("agent-edits-door-");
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
    assert.ok((await c.next()).features.includes("sign_ins_agent"));
    c.send(DAEMON_HELLO);
    let key: any = null;
    const sealedOf = new Map<string, any>();
    for (const v of control.signInsAgent.requests) {
      let line = v.req;
      if (line.op === "sign_ins" && line.key !== null) line = { ...line, key, records: line.records.map((x: any) => ({ ...x, sealed: sealedOf.get(`${x.id}:${x.gen}`) ?? x.sealed })) };
      c.send(line);
      const got = await c.answer(v.req.id, 30_000);
      assert.equal(got.ok ? "ok" : got.error, v.res.ok ? "ok" : v.res.error, `${v.req.id}: ${v.note}`);
      if (got.ok && v.req.op === "sign_ins_setup") key = got.data.key;
      if (got.ok && got.data.record) sealedOf.set(`${got.data.record.id}:${got.data.record.gen}`, got.data.sealed);
    }
    const agentLines = control.signInsAgent.requests.filter((v: any) => (SIGN_INS_AGENT_OPS as readonly string[]).includes(v.req.op));
    const logged = agentLines.filter((v: any) => v.res.ok || v.res.error !== "bad request");
    assert.ok(logged.length < agentLines.length, "the vectors hold a bad request of the two ops");
    assert.deepEqual(logs.filter((l) => /^control: sign_in_(fix|agent_seal) /.test(l)),
      logged.map((v: any) => `control: ${v.req.op} by ${v.req.by.kind} ${v.req.by.user} via ${v.req.by.via}: ${v.res.ok ? "ok" : v.res.error}`), "one line for each act, in its order");
    for (const want of ["control: sign_in_fix by token ann via cli: ok", "control: sign_in_agent_seal by token ann via cli: ok", "control: sign_in_fix by token ann via cli: there is no stored sign-in with this id", "control: sign_in_agent_seal by token ann via cli: the session's list does not cover the stored sign-in's host"]) {
      assert.ok(logs.includes(want), `${want}\n${logs.join("\n")}`);
    }
    assert.ok(logs.filter((l) => /^sign-ins: an agent/.test(l)).every((l) => /^sign-ins: (an agent's field fix|an agent sealed) c-[0-9a-f]{8} [A-Za-z0-9._-]+( \(new values\))? \(scope web-[0-9]+\)$/.test(l)), logs.join("\n"));
    const text = logs.join("\n");
    for (const secret of [USER, PASS, PASSPHRASE]) assert.ok(!text.includes(secret), "no value and no passphrase in the log");
    const seals = [...[...sealedOf.values()].flatMap((s) => [s.ct, s.epk, s.iv, s.tag]), ...agentLines.filter((v: any) => v.req.sealed?.text).map((v: any) => v.req.sealed.text.slice(4, 40))];
    assert.ok(seals.length > 2);
    for (const s of seals) assert.ok(!text.includes(s), "no sealed part and no pane's seal in the log");
    assert.ok(!text.includes("aw1:") && !/"(epk|ct|sealed)"/.test(text), "no seal's form in the log");
  } finally { c.end(); state.stopParts(); await door.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("Stage1c's list of a session for the store: the list of its lowercased repo, no-repo for no repo, none for a repo that the daemon cannot read yet, none for a scope that two sessions share, none for no session", () => {
  const dir = tempDir("agent-edits-1c-");
  try {
    mkdirSync(join(dir, "lists"));
    writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["a.example"], repo: "owner/repo" }));
    writeFileSync(join(dir, "lists", "no-repo.json"), JSON.stringify({ allow: ["b.example"], repo: null }));
    const part = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), receiver: NO_RECEIVER, log: () => {} });
    const item = (scope: string, repo: string | null, pid: number) => ({ scope, repo, roots: [{ pid, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null });
    part.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [item("web-1", "Owner/Repo", 3100), item("web-3", null, 3150), item("web-5", "not a repo", 3170), item("twin", "owner/repo", 3180), item("twin", "owner/repo", 3190)], remote: [], box: { hosts: [], cookie_names: [] } } as any);
    assert.deepEqual(part.entriesOf("web-1"), ["a.example"], "the list of the lowercased repo");
    assert.deepEqual(part.entriesOf("web-3"), ["b.example"], "no-repo");
    assert.deepEqual(part.entriesOf("web-5"), [], "the unread repo's list is empty and no file is read");
    assert.deepEqual(part.entriesOf("twin"), [], "a scope that two sessions share has no list");
    assert.deepEqual(part.entriesOf("web-9"), [], "no session");
    part.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the service's own session and list: startService gives the store each local session of the last set_sessions with its lowercased repo and the hosts of its repo's list file (no-repo for no repo, none for an unread repo); an ended session and an unknown scope are no session", { timeout: 60_000 }, async () => {
  const { startService } = await import("../src/service/service.ts");
  const dir = tempDir("agent-edits-svc-");
  mkdirSync(join(dir, "lists"));
  mkdirSync(join(dir, "state"));
  writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["personal.com.ar"], repo: "owner/repo" }));
  writeFileSync(join(dir, "lists", "no-repo.json"), JSON.stringify({ allow: ["personal.com.ar"], repo: null }));
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: join(dir, "state") }, signIns: { protections: () => null, kdfN: KDF.minN } } as any);
  let id = 0;
  const ask = async (op: string, fields: Record<string, unknown>, by: Req["by"] = DAEMON) => {
    const req = { t: "req", id: `s${++id}`, op, by, ...fields } as Req;
    const e = checkRequest(req, (o) => s.state.has(o));
    return e ? { error: e } : await s.state.handle(req);
  };
  try {
    assert.ok((s.state.hello as any).features.includes("sign_ins_agent"));
    const item = (scope: string, repo: string | null, pid: number) => ({ scope, repo, roots: [{ pid, start: 6000 }], cgroup: null, lifetime_id: null, mcp_token: null });
    assert.deepEqual(await ask("set_sessions", { sessions: [item("web-1", "Owner/Repo", 3100), item("web-3", null, 3150), item("web-5", "not a repo", 3170)], remote: [], box: { hosts: [], cookie_names: [] } }), { data: {} });
    assert.deepEqual(await ask("sign_ins", { key: null, records: [] }), { data: { records: 0 } });
    const pane = (s.state.status() as any).sign_ins.pane_key;
    const now = new Date().toISOString();
    const setup = await ask("sign_ins_setup", { sealed: paneSeal(pane, { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: now }) }, OP);
    assert.ok((setup as any).data?.key, JSON.stringify(setup));
    assert.deepEqual(await ask("sign_ins", { key: (setup as any).data.key, records: [] }), { data: { records: 0 } });
    const store = (r: Rec, scope: string) => ask("sign_in_agent_seal", { record: r, scope, sealed: paneSeal(pane, { username: USER, password: PASS }, { op: "sign_in_agent_seal", record: r }, { at: now }) }, TOKEN);
    const a: any = await store(rec("c-2b000030", "svc", LOGIN), "web-1");
    assert.deepEqual(a.data?.record?.agent, { repo: "owner/repo", scope: "web-1" }, JSON.stringify(a));
    assert.deepEqual(await store(rec("c-2b000031", "svc-far", "https://far.example"), "web-1"), { error: TEXT.offList }, "a host off the list file");
    const b: any = await store(rec("c-2b000032", "svc-none", LOGIN), "web-3");
    assert.deepEqual(b.data?.record?.agent, { repo: null, scope: "web-3" }, `the list no-repo: ${JSON.stringify(b)}`);
    assert.deepEqual(await store(rec("c-2b000035", "svc-unread", LOGIN), "web-5"), { error: TEXT.offList }, "a repo that the daemon cannot read yet has no list");
    assert.deepEqual(await store(rec("c-2b000033", "svc-unknown", LOGIN), "web-9"), { error: TEXT.noSession });
    assert.deepEqual(await ask("session_ended", { scope: "web-1" }), { data: {} });
    assert.deepEqual(await store(rec("c-2b000034", "svc-ended", LOGIN), "web-1"), { error: TEXT.noSession }, "a session that ended");
  } finally { await s.stop(); rmSync(dir, { recursive: true, force: true }); }
});
