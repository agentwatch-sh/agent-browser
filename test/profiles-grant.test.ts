// The grant of a stored sign-in (C12, the repo profiles: the grant, the receivers of a send; C11, the repo profiles:
// the sign-in act; the per-repo profiles plan, task 5): the seals of `repos` in each op and in each way, a use with and
// without the key of the scope's profile, a record file with a changed `repos` that does not open, an agent's seal of a
// public host with no list, the kept set of send_profiles, and the sign-in act's move into the caller's profile. Every
// value is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { checkRequest, SIGN_INS_AGENT_OPS, type Req } from "../src/service/control.ts";
import { SignInsPart } from "../src/service/signins/part.ts";
import { KDF } from "../src/service/signins/seal.ts";
import { granted, TEXT, type SignInSession } from "../src/service/signins/store.ts";
import { ActRefusal } from "../src/service/signins/act.ts";
import { ACT_TEXT } from "../src/service/signins/act-rules.ts";
import { TypeRefusal, TypeSecret } from "../src/service/signins/type-secret.ts";
import { TYPE_TEXT } from "../src/service/signins/act-rules.ts";
import { Stage1c } from "../src/service/stage1c.ts";
import { ReceiverError, type ReceiverEvents, type ReceiverPort } from "../src/service/receiver.ts";
import { ActWorld, homePage, loginPage, ORIGIN } from "./act-fakes.ts";
import { profileSignIn } from "../src/service/profiles/sign-in.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { paneSeal } from "./sign-in-seal.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const V = control.repoProfiles;
const PANE_SECRET = Buffer.from(control.paneSeal.pane_secret_hex, "hex");
const [USER, PASS, PASSPHRASE] = control.signInScan.canaries as string[];
const T0 = Date.parse("2026-12-05T10:00:00Z");
const AT = new Date(T0).toISOString();
const OP = { kind: "operator", user: "ann", via: "web" } as const, DAEMON = { kind: "daemon", user: "ann", via: "daemon" } as const, TOKEN = { kind: "token", user: "ann", via: "cli" } as const;
type Rec = { id: string; name: string; origin: string; path: string; send_to: string[]; [k: string]: unknown };
const rec = (id: string, name: string, origin: string, o: Partial<Rec> = {}): Rec => ({ id, name, origin, path: "/login", send_to: [origin], ...o });
const KEYS256 = Array.from({ length: 256 }, (_, i) => `owner${String(i).padStart(3, "0")}.repo`);

let n = 0;
/** A store with the grant's way: `seal` (the hello lists repo_profiles) and `use` (the repo profiles run). */
function world(way: { seal: boolean; use: boolean } | null) {
  const dir = tempDir("profiles-grant-");
  const sessions = new Map<string, SignInSession>();
  const files = new Map<string, any>();
  const mode = way ? { ...way } : null;
  const part = new SignInsPart({
    stateFolder: join(dir, "state"), log: () => {}, protections: () => null, now: () => new Date(T0), paneSecret: PANE_SECRET, kdfN: KDF.minN,
    session: (scope) => sessions.get(scope) ?? null,
    ...(mode ? { grants: { seal: () => mode.seal, use: () => mode.use, exclude: () => ["box.example"] } } : {}),
  });
  let keyFile: any = null;
  const ask = async (op: string, fields: Record<string, unknown> = {}, by: Req["by"] = op === "sign_ins" ? DAEMON : (SIGN_INS_AGENT_OPS as readonly string[]).includes(op) ? TOKEN : OP) => {
    const req = { t: "req", id: `g${++n}`, op, by, ...fields } as Req;
    const e = checkRequest(req, (o) => Object.hasOwn(part.ops, o));
    if (e) return { error: e };
    const a: any = await part.ops[op](req);
    if (op === "sign_ins_setup" && a.data) keyFile = a.data.key;
    if (a.data?.record && a.data?.sealed) files.set(a.data.record.id, { ...a.data.record, state: a.data.record.approved ? "usable" : "offered", added: { at: AT, by: "ann", via: "web" }, changed: null, sealed: a.data.sealed });
    return a;
  };
  const snapshot = async (extra: object[] = [], drop: string[] = []) => {
    const recs = [...files.values()].filter((f) => !drop.includes(f.id));
    assert.ok((await ask("sign_ins", { key: keyFile, records: [...recs, ...extra] })).data);
  };
  const seal = (r: Rec, offer = false) => ask("sign_in_seal", { record: r, offer, sealed: paneSeal(part.store.paneKey(), { username: USER, password: PASS }, { op: "sign_in_seal", record: r, offer }, { at: AT }) }, offer ? TOKEN : OP);
  const agentSeal = (scope: string, r: Rec) => ask("sign_in_agent_seal", { record: r, scope, sealed: paneSeal(part.store.paneKey(), { username: USER, password: PASS }, { op: "sign_in_agent_seal", record: r }, { at: AT }) });
  const setUp = async () => {
    await ask("sign_ins", { key: null, records: [] });
    const a = await ask("sign_ins_setup", { sealed: paneSeal(part.store.paneKey(), { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at: AT }) });
    assert.ok(a.data?.key, JSON.stringify(a));
    await snapshot();
  };
  return { part, store: part.store, sessions, files, ask, snapshot, seal, agentSeal, setUp, mode, close: () => { part.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test("the seals in the shared way of a service with the feature: the operator's seal seals its record's repos sorted ([] and no field as null), an offer seals null, a reseal sets them (no field keeps the record's own; null revokes), a field fix keeps them, an agent's seal seals [its key]; 256 keys pass, 257 do not", async () => {
  const w = world({ seal: true, use: false });
  try {
    await w.setUp();
    const a = await w.seal(rec("c-6a000001", "shop", "https://shop.example.com", { repos: ["owner.repo", "no-repo"] }));
    assert.deepEqual(a.data.record.repos, ["no-repo", "owner.repo"]);
    assert.equal((await w.seal(rec("c-6a000002", "empty", "https://e.example.com", { repos: [] }))).data.record.repos, null);
    assert.equal((await w.seal(rec("c-6a000003", "nofield", "https://n.example.com"))).data.record.repos, null);
    assert.equal((await w.seal(rec("c-6a000004", "offer", "https://o.example.com", { repos: ["owner.repo"] }), true)).data.record.repos, null, "an offer seals null");
    assert.deepEqual((await w.seal(rec("c-6a000005", "many", "https://m.example.com", { repos: KEYS256 }))).data.record.repos, [...KEYS256].sort());
    for (const repos of [[...KEYS256, "owner999.repo"], ["owner.repo", "owner.repo"], ["not a key"], ["jobs"], "owner.repo"]) {
      assert.deepEqual(await w.seal(rec("c-6a000006", "bad", "https://b.example.com", { repos })), { error: TEXT.record("repos") }, JSON.stringify(repos).slice(0, 60));
    }
    await w.snapshot();
    // The operator's approval of the offer sets its grant; a reseal with no field keeps the record's own; null revokes.
    assert.deepEqual((await w.ask("sign_in_reseal", { record: rec("c-6a000004", "offer", "https://o.example.com", { repos: ["team.site"] }) })).data.record.repos, ["team.site"]);
    assert.deepEqual((await w.ask("sign_in_reseal", { record: rec("c-6a000001", "shop", "https://shop.example.com") })).data.record.repos, ["no-repo", "owner.repo"]);
    await w.snapshot();
    assert.equal((await w.ask("sign_in_reseal", { record: rec("c-6a000001", "shop", "https://shop.example.com", { repos: null }) })).data.record.repos, null);
    await w.snapshot();
    assert.deepEqual((await w.ask("sign_in_reseal", { record: rec("c-6a000001", "shop", "https://shop.example.com", { repos: ["owner.repo"] }) })).data.record.repos, ["owner.repo"]);
    await w.snapshot();
    // The field fix (the shared way reads the list) keeps the record's own grant, and a fix that changes it needs the operator.
    w.sessions.set("web-1", { repo: "owner/repo", entries: ["shop.example.com"], key: "owner.repo" });
    assert.deepEqual((await w.ask("sign_in_fix", { record: rec("c-6a000001", "shop", "https://shop.example.com", { path: "/auth" }), scope: "web-1" })).data.record.repos, ["owner.repo"]);
    await w.snapshot();
    assert.deepEqual(await w.ask("sign_in_fix", { record: rec("c-6a000001", "shop", "https://shop.example.com", { path: "/auth", repos: ["owner.repo", "other.tool"] }), scope: "web-1" }), { error: TEXT.needsOperator });
    // An agent's seal: its key, whatever the request holds; the shared way keeps its list check.
    assert.deepEqual((await w.agentSeal("web-1", rec("c-6a000007", "agent", "https://login.shop.example.com", { repos: ["other.tool"] }))).data.record.repos, ["owner.repo"]);
    assert.deepEqual(await w.agentSeal("web-1", rec("c-6a000008", "off", "https://off.example.org")), { error: TEXT.offList });
  } finally { w.close(); }
});

test("a service without the feature seals repos null in each op and takes any repos field as data it does not read", async () => {
  const w = world(null);
  try {
    await w.setUp();
    assert.equal((await w.seal(rec("c-6b000001", "shop", "https://shop.example.com", { repos: ["owner.repo"] }))).data.record.repos, null);
    assert.equal((await w.seal(rec("c-6b000002", "odd", "https://odd.example.com", { repos: ["not a key"] }))).data.record.repos, null, "no repos rule");
    w.sessions.set("web-1", { repo: "owner/repo", entries: ["shop.example.com"], key: "owner.repo" });
    assert.equal((await w.agentSeal("web-1", rec("c-6b000003", "agent", "https://shop.example.com"))).data.record.repos, null);
  } finally { w.close(); }
});

test("with repo profiles: a field fix shows only a record granted to the scope's profile (the grant in the place of the list); an agent's seal takes any public host with no list and seals [its key], but no name of the box, no localhost, and nothing for a scope of unread-repo", async () => {
  const w = world({ seal: true, use: true });
  try {
    await w.setUp();
    await w.seal(rec("c-6c000001", "granted", "https://app.example.com", { repos: ["owner.repo"] }));
    await w.seal(rec("c-6c000002", "other", "https://app.example.com/".slice(0, -1).replace("app", "web"), { repos: ["other.tool"] }));
    await w.snapshot();
    // The session's list covers both hosts, yet only the grant counts with repo profiles.
    w.sessions.set("web-1", { repo: "owner/repo", entries: ["example.com"], key: "owner.repo" });
    assert.ok((await w.ask("sign_in_fix", { record: rec("c-6c000001", "granted", "https://app.example.com", { path: "/auth" }), scope: "web-1" })).data);
    assert.deepEqual(await w.ask("sign_in_fix", { record: rec("c-6c000002", "other", "https://web.example.com", { path: "/auth" }), scope: "web-1" }), { error: TEXT.noSuchId });
    // An agent's seal: a public host that no list holds.
    w.sessions.set("web-2", { repo: "owner/repo", entries: [], key: "owner.repo" });
    assert.deepEqual((await w.agentSeal("web-2", rec("c-6c000003", "any", "https://any.example.net"))).data.record.repos, ["owner.repo"]);
    assert.deepEqual(await w.agentSeal("web-2", rec("c-6c000004", "box", "https://box.example")), { error: TEXT.offList }, "a name of the box");
    assert.deepEqual(await w.agentSeal("web-2", rec("c-6c000005", "local", "http://localhost")), { error: TEXT.offList }, "localhost");
    w.sessions.set("unread-1", { repo: null, entries: [], key: null });
    assert.deepEqual(await w.agentSeal("unread-1", rec("c-6c000006", "unread", "https://any.example.net")), { error: TEXT.offList }, "a scope of unread-repo has no key");
  } finally { w.close(); }
});

test("with repo profiles: an agent's seal over its repo's agent record of a name of the box (sealed in the shared way) gets the list's text, and the record stays; its record of a public host is replaced as before", async () => {
  const w = world({ seal: true, use: false });
  try {
    await w.setUp();
    w.sessions.set("web-1", { repo: "owner/repo", entries: ["box.example", "shop.example.com"], key: "owner.repo" });
    const boxed = await w.agentSeal("web-1", rec("c-6c000010", "boxed", "https://box.example"));
    assert.ok(boxed.data, JSON.stringify(boxed));
    assert.ok((await w.agentSeal("web-1", rec("c-6c000011", "shop", "https://shop.example.com"))).data);
    await w.snapshot();
    w.mode!.use = true;
    assert.deepEqual(await w.agentSeal("web-1", rec("c-6c000010", "boxed", "https://any.example.net")), { error: TEXT.offList }, "the list \"*\" leaves out the box's name");
    await w.snapshot();
    assert.deepEqual(w.store.named("boxed")?.fields, boxed.data.record, "the record stays");
    const shop = await w.agentSeal("web-1", rec("c-6c000011", "shop", "https://any.example.net"));
    assert.deepEqual([shop.data?.record.gen, shop.data?.record.origin, shop.data?.record.repos], [2, "https://any.example.net", ["owner.repo"]], JSON.stringify(shop));
    // In the shared way the list covers box.example again; the refusal sealed nothing, so the gen is 2.
    w.mode!.use = false;
    const again = await w.agentSeal("web-1", rec("c-6c000010", "boxed", "https://shop.example.com"));
    assert.equal(again.data?.record.gen, 2, JSON.stringify(again));
  } finally { w.close(); }
});

test("the seal binds repos: a record file whose repos a program changed does not open, and counts for no profile in send_profiles; send_profiles by the kept set, also while the store is locked; the vectors' receivers", async () => {
  const w = world({ seal: true, use: true });
  try {
    await w.setUp();
    // The vectors' grants that a service can seal (the offer waits; aa05 breaks its shape and aa06 holds keys of no repo).
    for (const g of V.grants as any[]) {
      if (g.gen !== 1 || g.repos?.includes("not a key")) continue;
      const a = await w.seal(rec(g.id, g.name, g.origin, { path: g.path, send_to: g.send_to, repos: g.repos }), g.by === "offer");
      assert.ok(a.data, `${g.id}: ${JSON.stringify(a)}`);
    }
    await w.snapshot();
    for (const s of (V.sendProfiles as any[]).filter((x) => !x.shared && !x.noGrants)) {
      assert.deepEqual(w.store.sendReceivers(s.req.domain), s.res.data.profiles, s.note);
    }
    // A program changes a record file's repos: it does not open, and it counts for no profile.
    const file = w.files.get("c-0000aa01");
    const changed = { ...file, repos: ["owner.repo", "evil.repo"] };
    await w.snapshot([changed], ["c-0000aa01"]);
    assert.deepEqual(w.store.openForUse(changed), { refused: "cannot_open" });
    assert.deepEqual(w.store.sendReceivers("app.example.com"), []);
    assert.equal(granted(changed, "evil.repo"), true, "the plain field names it ...");
    // ... but the act's check 5 opens the record, so no use goes. The kept set holds while the store is locked.
    await w.snapshot();
    assert.deepEqual(w.store.sendReceivers("app.example.com"), ["owner.repo"]);
    await w.ask("sign_ins_lock");
    assert.equal(w.store.state(), "locked");
    assert.deepEqual(w.store.sendReceivers("example.com"), ["no-repo", "other.tool", "owner.repo"]);
    await w.snapshot([changed], ["c-0000aa01"]);
    assert.deepEqual(w.store.sendReceivers("app.example.com"), [], "a changed file counts for no profile while locked");
  } finally { w.close(); }
});

test("the sign-in act of a repo profile: check 2 needs the scope's key in the record's repos (else the text of no such name), AgentBrowser.signIns lists only granted records whose seal opened, and the list \"*\" covers a public host", async () => {
  const LOCAL = { scope: "web-1", admission: "local" as const };
  const w = new ActWorld();
  w.store.records = [
    { v: 1, id: "c-0000000a", gen: 1, name: "staging", origin: ORIGIN, path: "/login", send_to: [ORIGIN], repos: ["owner.repo"], by: "operator", approved: true },
    { v: 1, id: "c-0000000b", gen: 1, name: "other", origin: ORIGIN, path: "/login", send_to: [ORIGIN], repos: ["other.tool"], by: "operator", approved: true },
    { v: 1, id: "c-0000000c", gen: 1, name: "public", origin: "https://app.example.com", path: "/login", send_to: ["https://app.example.com"], repos: ["owner.repo"], by: "operator", approved: true },
  ];
  const fake = w.store as unknown as { opened?: (r: { id: string }) => boolean };
  fake.opened = () => true;
  const act = w.act({ grant: () => "owner.repo" });
  assert.deepEqual(act.signIns(LOCAL).signIns.map((s) => s.name), ["staging"], "the list of the scope covers login.localhost only");
  await assert.rejects(act.signIn(LOCAL, { name: "other" }), (e) => e instanceof ActRefusal && e.message === `Not signed in: ${ACT_TEXT.no_such_name.replace("<name>", "other")}`);
  w.entries = ["*", "!box.example"];
  assert.deepEqual(act.signIns(LOCAL).signIns.map((s) => s.name), ["public"], "\"*\": a public host, not localhost");
  fake.opened = (r) => r.id !== "c-0000000c";
  assert.deepEqual(act.signIns(LOCAL).signIns, [], "a record whose seal did not open with these fields is not listed");
  const none = w.act({ grant: () => null });
  assert.deepEqual(none.signIns(LOCAL).signIns, [], "a scope with no key uses no stored sign-in");
  // type_secret's check 2 reads the grant too.
  const ts = new TypeSecret({ model: { notReady: () => null, entries: () => ["*", "!box.example"] } as any, store: { state: () => w.store.state(), named: (x: string) => w.store.named(x), openForUse: (x: Record<string, unknown>) => w.store.openForUse(x), limit: (id: string) => w.store.limit(id), typed() {} }, log: () => {}, grant: () => "other.tool" });
  await assert.rejects(ts.type(LOCAL, { name: "public", field: "username", target: "e1" }, async () => ({ ok: true as const })),
    (e) => e instanceof TypeRefusal && e.message === `Not typed: ${TYPE_TEXT.no_such_name.replace("<name>", "public")}`);
});

test("AgentBrowser.signIns of a repo profile with the real store: a record file whose repos a program changed to the scope's key is not listed; the record as sealed is", async () => {
  const w = world({ seal: true, use: true });
  try {
    await w.setUp();
    const r = rec("c-6d000001", "shop", "https://shop.example.com", { repos: ["owner.repo"] });
    await w.seal(r);
    await w.snapshot();
    const a = new ActWorld();
    a.entries = ["*", "!box.example"];
    const LOCAL = { scope: "web-1", admission: "local" as const };
    assert.deepEqual(a.act({ store: w.store, grant: () => "owner.repo" }).signIns(LOCAL).signIns.map((s) => s.name), ["shop"]);
    const changed = { ...w.files.get("c-6d000001"), repos: ["evil.repo", "owner.repo"] };
    await w.snapshot([changed], ["c-6d000001"]);
    assert.deepEqual(a.act({ store: w.store, grant: () => "evil.repo" }).signIns(LOCAL).signIns, [], "its seal binds the old repos");
  } finally { w.close(); }
});

/** A receiver port that keeps its imports. */
class Port implements ReceiverPort {
  up = true;
  readonly imports: any[] = [];
  attach(_e: ReceiverEvents) {}
  isUp() { return this.up; }
  async request(op: "set_scopes" | "import", body: Record<string, unknown>) {
    if (!this.up) throw new ReceiverError("down");
    if (op === "import") this.imports.push(body.state);
    return { cookies_set: op === "import" ? ((body.state as any).cookies.length) : 0, errors: [] };
  }
  allowlist() {}
  endScope() {}
}

/** A repo profile's act as the service makes it (profiles/sign-in.ts), on an act world, with stage 1c's import path. */
function profileAct(w: ActWorld, o: { profileOf?: (scope: string) => string | null } = {}) {
  const dir = tempDir("profiles-grant-move-");
  const main = new Port(), profile = new Port();
  const recorded: string[] = [];
  const lists = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), log: () => {}, receiver: main, imported: (d) => recorded.push(d) });
  lists.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [], remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
  const { act } = profileSignIn({
    key: "owner.repo", model: { actPort: () => w.model, typePort: () => ({}) as any }, receiver: { features: () => w.receiver.features(), request: (op, body, ms) => w.receiver.request(op, body, ms), port: profile },
    store: { ...w.store, state: () => w.store.state(), named: (x: string) => w.store.named(x), usable: () => w.store.usable(), openForUse: (x: Record<string, unknown>) => w.store.openForUse(x), limit: (id: string) => w.store.limit(id),
      actStarted: (id: string) => w.store.actStarted(id), actEnded: (id: string, r: string) => w.store.actEnded(id, r), typed() {} },
    lists, screen: w.screen, lock: new WindowLock(), profileOf: o.profileOf ?? (() => "owner.repo"), repoOf: () => "owner/repo", emit: (ev) => w.events.push(ev), log: (l) => w.logs.push(l), typeSecret: false,
  });
  return { act, main, profile, recorded, done: () => { lists.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test("the sign-in act of a repo profile (as the service makes it): its move goes into that profile through its receiver, not into the shared profile's; a scope that another profile holds now gets no grant there", async () => {
  const w = new ActWorld();
  w.store.records[0] = { ...w.store.records[0], repos: ["owner.repo"] };
  const p = profileAct(w);
  try {
    assert.deepEqual(await p.act.signIn({ scope: "web-1", admission: "local" }, { name: "staging" }), { signedIn: true, name: "staging", origin: ORIGIN });
    assert.equal(p.profile.imports.length, 1, "the profile's receiver took the move");
    assert.deepEqual(p.profile.imports[0].cookies.map((c: any) => c.name), ["test_session"]);
    assert.equal(p.main.imports.length, 0, "the shared profile's receiver took nothing");
    assert.deepEqual(p.recorded, [], "no record of the shared profile's sent sign-ins");
  } finally { p.done(); }
  const v = new ActWorld();
  v.store.records[0] = { ...v.store.records[0], repos: ["owner.repo", "other.tool"] };
  const q = profileAct(v, { profileOf: () => "other.tool" });
  try {
    await assert.rejects(q.act.signIn({ scope: "web-1", admission: "local" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "no_such_name");
    assert.equal(q.profile.imports.length, 0);
  } finally { q.done(); }
});

test("a full act in a repo profile with the profile's own entries (\"*\" and a \"!\" entry): a public site signs in and its move runs; a final host that is a name of the box ends off_list", async () => {
  const PUB = "https://login.example.org";
  const site = (w: ActWorld) => {
    w.entries = ["*", "!box.example"];
    w.pages = new Map([[`${PUB}/login`, loginPage({ href: `${PUB}/login`, origin: PUB, forms: [{ method: "post", action: `${PUB}/login` }] })], [`${PUB}/home`, homePage({ href: `${PUB}/home`, origin: PUB })]]);
    w.submitTo = `${PUB}/home`;
    w.store.records[0] = { ...w.store.records[0], origin: PUB, send_to: [PUB], repos: ["owner.repo"] };
    w.cookies = [{ ...w.cookies[0], domain: "login.example.org" }];
  };
  const w = new ActWorld();
  site(w);
  const p = profileAct(w);
  try {
    assert.deepEqual(await p.act.signIn({ scope: "web-1", admission: "local" }, { name: "staging" }), { signedIn: true, name: "staging", origin: PUB });
    assert.equal(p.profile.imports.length, 1, "the move ran");
    assert.equal(p.profile.imports[0].domain, "login.example.org");
  } finally { p.done(); }
  const b = new ActWorld();
  site(b);
  b.submitTo = "https://box.example/home";
  const q = profileAct(b);
  try {
    await assert.rejects(q.act.signIn({ scope: "web-1", admission: "local" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.message === `Not signed in: ${ACT_TEXT.off_list}`);
    assert.equal(q.profile.imports.length, 0, "no move");
  } finally { q.done(); }
});
