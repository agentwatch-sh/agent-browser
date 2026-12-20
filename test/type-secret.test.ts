// type_secret (C11, type_secret; C12, the stored sign-ins: the mark of type_secret): the service types one stored value
// into a field of the agent's own tab. The store is the real one, with records that the operator's act seals; the model's
// port is a fake tab with frames, a focus and fields, which records each CDP call. Every value here is a TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { paramsFor, personFor } from "../src/human/person.ts";
import { seededRandom } from "../src/human/random.ts";
import type { SecretWatch } from "../src/relay/secret-hide.ts";
import { checkRequest, type Req } from "../src/service/control.ts";
import { SECRET_MASK, TYPE_TEXT, typedText } from "../src/service/signins/act-rules.ts";
import { SignInsPart } from "../src/service/signins/part.ts";
import { KDF } from "../src/service/signins/seal.ts";
import { TypeRefusal, TypeSecret, type TypeClick, type TypeModelPort } from "../src/service/signins/type-secret.ts";
import { paneSeal } from "./sign-in-seal.ts";
import { tempDir } from "./temp-dirs.ts";

const ORIGIN = "http://login.localhost:8080";
const IDP = "http://idp.localhost:8080";
/** A username with a character that has no US key: it goes in one Input.insertText. */
const USER = "canary.typing-üser@login.localhost.test";
/** A password whose every character has a US key (the act would type it as the person's keys). */
const PASS = "Ty7q";
const PASSPHRASE = "a test passphrase, not a secret";
const OP = { kind: "operator", user: "ann", via: "web" } as const, DAEMON = { kind: "daemon", user: "ann", via: "daemon" } as const, TOKEN = { kind: "token", user: "ann", via: "cli" } as const;
const REC = { id: "c-0000000b", name: "staging", origin: ORIGIN, path: "/login", send_to: [ORIGIN, IDP] };
const FORMS = (s: string) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1), Buffer.from(s).toString("base64").replace(/=+$/, ""), Buffer.from(s).toString("base64url")];
const holdsValue = (text: string) => [USER, PASS].some((v) => FORMS(v).some((f) => text.includes(f)));

// ------------------------------------------------------------------ the real store

type Store = { part: SignInsPart; logs: string[]; clock: { t: number }; ask: (op: string, fields?: Record<string, unknown>, by?: Req["by"]) => Promise<any>; key: any; close: () => void };
async function store(): Promise<Store> {
  const dir = tempDir("type-secret-store-");
  const logs: string[] = [];
  const clock = { t: Date.parse("2026-12-03T12:00:00Z") };
  const part = new SignInsPart({ stateFolder: join(dir, "state"), log: (l) => logs.push(l), protections: () => null, now: () => new Date(clock.t), kdfN: KDF.minN });
  let n = 0;
  const ask = async (op: string, fields: Record<string, unknown> = {}, by: Req["by"] = op === "sign_ins" ? DAEMON : OP): Promise<any> => part.ops[op]({ t: "req", id: `t${++n}`, op, by, ...fields } as Req);
  const at = new Date(clock.t).toISOString();
  assert.deepEqual(await ask("sign_ins", { key: null, records: [] }), { data: { records: 0 } });
  const a = await ask("sign_ins_setup", { sealed: paneSeal(part.store.paneKey(), { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at }) });
  assert.ok(a.data?.key, JSON.stringify(a));
  return { part, logs, clock, ask, key: a.data.key, close: () => { part.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
/** The operator's seal of a record (or an agent's offer), and the snapshot that holds the record file as the daemon writes it. */
async function seal(s: Store, record: Record<string, unknown>, o: { offer?: boolean; by?: Req["by"]; values?: object } = {}): Promise<any> {
  const offer = o.offer ?? false;
  const sealed = paneSeal(s.part.store.paneKey(), o.values ?? { username: USER, password: PASS }, { op: "sign_in_seal", record: record as typeof REC, offer }, { at: new Date(s.clock.t).toISOString() });
  const a = await s.ask("sign_in_seal", { record, offer, sealed }, o.by ?? (offer ? TOKEN : OP));
  assert.ok(a.data?.record, JSON.stringify(a));
  return a;
}
const fileOf = (a: any, extra: object = {}) => ({ ...a.data.record, state: a.data.record.approved ? "usable" : "offered", added: { at: "2026-12-03T12:00:00Z", by: "ann", via: "web" }, changed: null, sealed: a.data.sealed, ...extra });
async function snapshot(s: Store, files: object[]) { assert.deepEqual(await s.ask("sign_ins", { key: s.key, records: files }), { data: { records: files.length } }); }

// ------------------------------------------------------------------ the fake tab

type El = { tag: string; type?: string; visible?: boolean; enabled?: boolean; readOnly?: boolean; frame?: string; editable?: boolean; value: string; attr?: string | null };
type Frame = { origin: string; session?: string; parent?: string; els: Record<string, El>; active: string };
const input = (type: string, o: Partial<El> = {}): El => ({ tag: "INPUT", type, visible: true, enabled: true, readOnly: false, value: "", ...o });

/** The fake port: one tab (7) of the scope web-1 with its frames; the click puts the focus on its target. */
class FakeTab implements TypeModelPort {
  frames: Record<string, Frame> = {
    MAIN: { origin: ORIGIN, els: { body: { tag: "BODY", value: "" }, user: input("email"), pass: input("password"), go: { tag: "BUTTON", value: "" } }, active: "body" },
  };
  /** The tabs that the click's press reaches; a tab of another scope is 8. */
  presses = [7];
  focusWorks = true;
  watchOk = true;
  tabGone = false;
  /** The tab 7 turned unguarded, or into the scope of this name, after the walk (scopeSees). */
  unguarded = false;
  scopeOf7 = "web-1";
  readonly watched: SecretWatch[] = [];
  /** The model's closes of a watched tab. */
  readonly closed: [number, string][] = [];
  readonly calls: { target: any; method: string; params: any }[] = [];
  readonly order: string[] = [];
  /** The field's value at each input event that the page gets (a page that records each one). */
  readonly inputs: string[] = [];
  /** Called at each key with text, after it reached the field. */
  onKey: ((n: number) => void) | null = null;
  /** Called at each key with text, before it reaches the field that has the focus then. */
  beforeKey: (() => void) | null = null;
  private keys = 0;
  private ctx = new Map<number, string>();
  private nextCtx = 1;
  notReady = (): string | null => null;
  entries = () => ["login.localhost", "idp.localhost"];
  person = (scope: string) => personFor(scope, 7, paramsFor("linux"));
  random = seededRandom(11);
  inputLock = async <T>(fn: () => Promise<T>): Promise<T> => { this.order.push("lock"); try { return await fn(); } finally { this.order.push("unlock"); } };
  watchPresses = (_scope: string) => () => [...this.presses];
  /** The target ids of the tabs: the scope's own tab 7 is "T7", another scope's tab 8 is "T8", a hidden tab 9 is "T9". */
  scopeTab = (scope: string, targetId: string): number | null => (this.tabGone ? null : scope === "web-1" && targetId === "T7" ? 7 : null);
  scopeSees = (scope: string, tab: number): boolean => !this.tabGone && !this.unguarded && tab === 7 && this.scopeOf7 === scope;
  tabScope = (tab: number) => (this.tabGone ? null : tab === 7 ? "web-1" : tab === 8 ? "web-2" : null);
  frameSession = (_tab: number, frameId: string) => this.frames[frameId]?.session ?? null;
  watchSecret = async (_tab: number, w: SecretWatch) => { this.order.push("watch"); if (!this.watchOk) return false; this.watched.push(w); return true; };
  closeWatched = (tab: number, why: string) => { this.closed.push([tab, why]); };
  /** The click of `target`: the focus to the element of that name in its frame (`FRAME:el`, or an element of MAIN). */
  click: TypeClick = async (a) => { this.order.push("click"); this.focus(a.target.includes(":") ? a.target : `MAIN:${a.target}`); return { ok: true }; };

  focus(objectId: string): void {
    const [f, el] = objectId.split(":");
    this.frames[f].active = el;
    for (let child = f, parent = this.frames[f].parent; parent; child = parent, parent = this.frames[parent].parent) {
      const owner = Object.entries(this.frames[parent].els).find(([, e]) => e.frame === child)![0];
      this.frames[parent].active = owner;
    }
  }
  /** The field that has the focus of the whole page: the main frame's active element, through the frames. */
  field(): El | null {
    let f = "MAIN";
    for (;;) { const e = this.frames[f].els[this.frames[f].active]; if (!e) return null; if (e.frame) { f = e.frame; continue; } return e; }
  }
  keyCalls() { return this.calls.filter((c) => c.method === "Input.dispatchKeyEvent" || c.method === "Input.insertText"); }

  async call<T = any>(op: string, args: unknown[] = []): Promise<T> {
    assert.equal(op, "debugger.sendCommand");
    const [target, method, params] = args as [any, string, any];
    this.calls.push({ target, method, params });
    if (this.tabGone) throw new Error("No tab with given id");
    assert.equal(target.tabId, 7, "only the tab of the click");
    const frameOf = (id: string) => { const fr = this.frames[id]; assert.ok(fr, `a frame ${id}`); assert.equal(target.sessionId, fr.session, `${method} on the frame's own session`); return fr; };
    const elOf = (objectId: string) => { const [f, e] = String(objectId).split(":"); frameOf(f); return { f, e, el: this.frames[f].els[e] }; };
    switch (method) {
      case "Page.getFrameTree": assert.equal(target.sessionId, undefined); return { frameTree: { frame: { id: "MAIN" } } } as T;
      case "Page.createIsolatedWorld": { frameOf(params.frameId); assert.equal(params.grantUniversalAccess, false); const c = this.nextCtx++; this.ctx.set(c, params.frameId); return { executionContextId: c } as T; }
      case "Runtime.evaluate": {
        assert.match(params.expression, /^\/\*aw-type:active\*\//);
        const f = this.ctx.get(params.contextId)!;
        frameOf(f);
        return (this.frames[f].els[this.frames[f].active] ? { result: { type: "object", objectId: `${f}:${this.frames[f].active}` } } : { result: { type: "object", subtype: "null", value: null } }) as T;
      }
      case "Runtime.callFunctionOn": {
        const { f, e, el } = elOf(params.objectId);
        const fn = String(params.functionDeclaration);
        if (fn.startsWith("/*aw-type:read*/")) return { result: { value: { frame: !!el.frame, input: el.tag === "INPUT", type: el.tag === "INPUT" ? el.type ?? "text" : "", visible: el.visible ?? true, enabled: el.enabled ?? false, readOnly: el.readOnly ?? false, origin: this.frames[f].origin } } } as T;
        if (fn.startsWith("/*aw-type:still*/")) {
          if (this.frames[f].active !== e) return { result: { value: "moved" } } as T;
          const types = params.arguments?.[0]?.value;
          return { result: { value: types && !types.includes(el.type) ? "changed" : "ok" } } as T;
        }
        if (fn.startsWith("/*aw-type:empty*/")) {
          assert.match(fn, /dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\)/);
          el.value = "";
          if (params.arguments?.[0]?.value === true) el.attr = null;
          this.inputs.push("");
          return { result: { value: true } } as T;
        }
        if (fn.startsWith("/*aw-type:text*/")) return { result: { value: el.tag === "INPUT" || el.tag === "TEXTAREA" ? { text: el.value, attribute: el.attr ?? null } : el.editable ? { text: el.value, attribute: null } : null } } as T;
        if (fn.startsWith("/*aw-type:remove*/")) {
          const [starts, length, was] = (params.arguments as { value: any }[]).map((a) => a.value) as [number[], number, number];
          if (el.value.length !== was) return { result: { value: false } } as T;
          for (const at of [...starts].sort((a, b) => b - a)) el.value = el.value.slice(0, at) + el.value.slice(at + length);
          this.inputs.push(el.value);
          return { result: { value: true } } as T;
        }
        throw new Error(`an unknown function ${fn.slice(0, 30)}`);
      }
      case "DOM.describeNode": { const { el } = elOf(params.objectId); return { node: el.frame ? { frameId: el.frame } : {} } as T; }
      case "DOM.focus": { elOf(params.objectId); if (this.focusWorks) this.focus(params.objectId); return {} as T; }
      case "Input.insertText": case "Input.dispatchKeyEvent": {
        assert.equal(target.sessionId, undefined, "the keys go to the tab's own session");
        const text = method === "Input.insertText" ? params.text : params.type !== "keyUp" ? params.text : undefined;
        if (typeof text === "string") {
          this.order.push("key");
          this.beforeKey?.();
          const fld = this.field();
          if (fld) { fld.value += text; this.inputs.push(fld.value); }
          this.onKey?.(++this.keys);
        }
        return {} as T;
      }
    }
    throw new Error(`the fake has no ${method}`);
  }
}

const CALLER = { scope: "web-1", admission: "local" as const };
const refusal = async (p: Promise<unknown>) => { try { await p; return "typed"; } catch (e) { assert.ok(e instanceof TypeRefusal, String(e)); return e.message; } };
const notTyped = (text: string) => `Not typed: ${text}`;

/** A store with the marked record, a fake tab, and type_secret over both. */
async function world(o: { record?: Record<string, unknown>; values?: object } = {}) {
  const s = await store();
  const a = await seal(s, o.record ?? { ...REC, agent_typing: true }, o.values ? { values: o.values } : {});
  await snapshot(s, [fileOf(a)]);
  const tab = new FakeTab();
  const logs: string[] = [];
  const t = new TypeSecret({ model: tab, store: s.part.store, log: (l) => logs.push(l) });
  return { s, tab, logs, t, file: fileOf(a), close: s.close };
}

test("typed: the password of a marked sign-in goes into the field that the click focused, with the person's keys on the tab's own session, after the watch; the answer and the log name the field and the origin, never the value", async () => {
  const w = await world();
  try {
    const got = await w.t.type(CALLER, { name: "staging", field: "password", target: "pass", element: "Password" }, w.tab.click);
    assert.equal(got, typedText("password", "staging"));
    assert.equal(w.tab.frames.MAIN.els.pass.value, PASS, "the field holds the value");
    assert.equal(w.tab.frames.MAIN.els.user.value, "", "no other field");
    assert.deepEqual(w.tab.keyCalls().map((c) => [c.method, c.target]), [["Input.insertText", { tabId: 7 }]], "one insertText on the tab's own session, no key event");
    assert.deepEqual(w.tab.inputs, [PASS], "a page that records each input event never sees a part of the value");
    assert.ok(w.tab.calls.some((c) => c.method === "DOM.focus" && c.params.objectId === "MAIN:pass"), "the service focuses the node itself");
    // The order: the click, the watch before the first key, every key under the input lock.
    const o = w.tab.order;
    assert.deepEqual([o[0], o.indexOf("watch") < o.indexOf("key"), o.indexOf("lock") < o.indexOf("key"), o.lastIndexOf("key") < o.indexOf("unlock")], ["click", true, true, true]);
    assert.equal(w.tab.watched.length, 1);
    assert.deepEqual(w.logs, [`type-secret: scope web-1, credential ${REC.id} staging, field password, origin ${ORIGIN}, result typed`]);
    assert.ok(!holdsValue(got) && !w.logs.some(holdsValue) && !w.s.logs.some(holdsValue), "no value in the answer or a log line");
    // Each isolated world is the service's own: no universal access, and no read in the page's world.
    assert.ok(w.tab.calls.filter((c) => c.method === "Runtime.evaluate").every((c) => Number.isInteger(c.params.contextId)));
  } finally { w.close(); }
});

test("the watch: the hiding takes the five forms of the typed value, and the guard stops a request that carries it to a place outside the record's", async () => {
  const w = await world();
  try {
    await w.t.type(CALLER, { name: "staging", field: "username", target: "user" }, w.tab.click);
    assert.equal(w.tab.frames.MAIN.els.user.value, USER, "the username into the email field");
    assert.deepEqual(w.tab.keyCalls().map((c) => c.method), ["Input.insertText"], "one insertText");
    await w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click);
    const [u, p] = w.tab.watched;
    for (const f of FORMS(USER)) assert.equal(u.hide(`a ${f} b`), `a ${SECRET_MASK} b`, `the username's form ${f}`);
    assert.equal(u.hide("no value here"), "no value here");
    const each = [...Buffer.from(USER)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
    assert.equal(u.hide(`x=${each}`), SECRET_MASK, "a value seen only after a decoding: the whole text");
    const bytes = Buffer.from(`{"u":"${USER}"}`);
    assert.equal(u.hideBytes(Buffer.from(bytes))!.toString(), `{"u":"${"*".repeat(Buffer.byteLength(USER))}"}`, "the bytes keep their length");
    assert.equal(u.hideBytes(Buffer.from("nothing")), null);
    // The guard: the act's guard with the typed value, on what a client's change adds (the body) at the place where it goes.
    const post = (url: string, body: string) => ({ url, method: "POST", postData: body });
    assert.equal(p.stops(post("http://evil.localhost:8080/x", `p=${PASS}`)), true, "the password in a body to another origin");
    assert.equal(p.stops(post(`${IDP}/session`, `p=${PASS}`)), false, "to an origin of send_to");
    assert.equal(p.stops({ url: `${ORIGIN}/?p=${PASS}`, method: "GET" }), false, "the URL is only the place: the judge does not search it");
    assert.equal(p.stops({ url: `http://evil.localhost:8080/?p=${encodeURIComponent(PASS)}`, method: "GET" }), false, "a URL outside send_to that holds the value, with no body: the judge does not search it (no caller gives such a URL)");
    assert.equal(p.stops({ url: "http://evil.localhost:8080/x", method: "POST", hasPostData: true }), true, "a body that Chrome does not give, to another origin");
    assert.equal(p.stops(post("http://evil.localhost:8080/x", "nothing")), false, "a request with no value");
    assert.equal(u.stops(post(`${ORIGIN}/users`, `u=${encodeURIComponent(USER)}`)), false, "the username to the site's own origin");
    assert.equal(u.stops(post("http://evil.localhost:8080/x", `u=${Buffer.from(USER).toString("base64url")}`)), true, "the username to another origin");
  } finally { w.close(); }
});

test("the checks refuse in C11's order with their texts, and nothing is typed: remote, the arguments, no such name, a host off the list, no mark, locked, stopped, the hour, busy, the record, an empty value", async () => {
  const w = await world();
  const t = w.t, click = w.tab.click;
  const args = { name: "staging", field: "password", target: "pass" };
  try {
    assert.equal(await refusal(t.type({ scope: "web-1", admission: "remote" }, args, click)), notTyped(TYPE_TEXT.remote));
    for (const bad of [{}, { ...args, field: "token" }, { ...args, target: "" }, { ...args, target: 12 }, { ...args, element: 3 }, { ...args, name: 7 }]) {
      assert.equal(await refusal(t.type(CALLER, bad, click)), notTyped(TYPE_TEXT.arguments), JSON.stringify(bad));
    }
    w.tab.notReady = () => "The agent browser is not ready: its extension is not connected.";
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped("The agent browser is not ready: its extension is not connected."));
    w.tab.notReady = () => null;
    assert.equal(await refusal(t.type(CALLER, { ...args, name: "other" }, click)), notTyped(TYPE_TEXT.no_such_name.replace("<name>", "other")));
    w.tab.entries = () => ["login.localhost"];
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped(TYPE_TEXT.not_allowed.replace("<host>", "idp.localhost")));
    w.tab.entries = () => ["login.localhost", "idp.localhost"];
    assert.equal(w.tab.keyCalls().length + w.tab.order.length, 0, "no click and no key yet");
    // The hour (rule 5): six calls that pass the checks in one hour; acts and calls share the six.
    const st = w.s.part.store;
    st.actStarted(REC.id); st.actStarted(REC.id);
    for (let i = 0; i < 4; i++) assert.equal(await t.type(CALLER, args, click), typedText("password", "staging"));
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped(TYPE_TEXT.hour_limit));
    w.s.clock.t += 3_600_000;
    for (let i = 0; i < 3; i++) st.actEnded(REC.id, "not_accepted");
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped(TYPE_TEXT.stopped), "the lockout guard's stop refuses a call too");
    await w.s.ask("sign_in_start_again", { credential: REC.id });
    // Busy: a second call of the scope while the first waits for its click.
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const first = t.type(CALLER, args, async (a) => { await held; return click(a); });
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped(TYPE_TEXT.busy));
    assert.equal(await refusal(t.type({ scope: "web-2", admission: "local" }, args, async () => ({ ok: false, why: "another scope's own click" }))), notTyped(TYPE_TEXT.click.replace("<why>", "another scope's own click")), "another scope is not busy");
    release();
    assert.equal(await first, typedText("password", "staging"));
    // Locked: the operator's lock.
    await w.s.ask("sign_ins_lock");
    assert.equal(await refusal(t.type(CALLER, args, click)), notTyped(TYPE_TEXT.locked));
  } finally { w.close(); }
  // No mark: a record that the operator sealed with no mark, or with false.
  for (const mark of [undefined, false]) {
    const v = await world({ record: { ...REC, ...(mark === undefined ? {} : { agent_typing: mark }) } });
    try {
      assert.equal(await refusal(v.t.type(CALLER, args, v.tab.click)), notTyped(TYPE_TEXT.no_mark.replace("<name>", "staging")), String(mark));
      assert.equal(v.tab.order.length, 0, "no click");
      assert.deepEqual(v.logs, [`type-secret: scope web-1, credential ${REC.id} staging, field password, origin none, result no_mark`]);
    } finally { v.close(); }
  }
  // An empty username, and a password of fewer than 4 characters.
  const e = await world({ values: { username: "", password: "Ty7" } });
  try {
    assert.equal(await refusal(e.t.type(CALLER, { name: "staging", field: "username", target: "user" }, e.tab.click)), notTyped(TYPE_TEXT.empty.replace("<field>", "username")));
    assert.equal(await refusal(e.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, e.tab.click)), "Not typed: the stored value is too short to guard.");
    assert.equal(e.tab.order.length, 0, "no click");
  } finally { e.close(); }
});

test("a name, a host or a click's why that holds $&, $$, $` or $' comes back in the text as typed", async () => {
  const put = (text: string, mark: string, value: string) => text.split(mark).join(value);
  const args = { name: "staging", field: "password", target: "pass" };
  const w = await world({ record: { ...REC, agent_typing: true, send_to: [...REC.send_to, "https://a$&b$$c.example.org"] } });
  try {
    for (const name of ["a$&b", "a$$b", "a$`b", "a$'b"]) {
      assert.equal(await refusal(w.t.type(CALLER, { ...args, name }, w.tab.click)), notTyped(put(TYPE_TEXT.no_such_name, "<name>", JSON.stringify(name))), name);
    }
    assert.equal(await refusal(w.t.type(CALLER, args, w.tab.click)), notTyped(put(TYPE_TEXT.not_allowed, "<host>", "a$&b$$c.example.org")));
    w.tab.entries = () => ["login.localhost", "idp.localhost", "a$&b$$c.example.org"];
    for (const why of ["a$&b", "a$$b", "a$`b", "a$'b"]) {
      assert.equal(await refusal(w.t.type(CALLER, args, async () => ({ ok: false, why }))), notTyped(put(TYPE_TEXT.click, "<why>", why)), why);
    }
  } finally { w.close(); }
});

test("rule 2: a field in a frame of an origin of send_to types through the frame's own session; a field frame or a main frame on another origin types nothing", async () => {
  for (const [main, inner, want] of [[ORIGIN, IDP, "typed"], [ORIGIN, "http://evil.localhost:8080", "origin"], ["http://evil.localhost:8080", IDP, "origin"]] as const) {
    const w = await world();
    try {
      w.tab.frames.MAIN = { origin: main, els: { body: { tag: "BODY", value: "" }, idp: { tag: "IFRAME", frame: "IDP", value: "" } }, active: "body" };
      w.tab.frames.IDP = { origin: inner, session: "S-IDP", parent: "MAIN", els: { pass: input("password") }, active: "pass" };
      const got = await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "IDP:pass" }, w.tab.click));
      if (want === "typed") {
        assert.equal(got, "typed");
        assert.equal(w.tab.frames.IDP.els.pass.value, PASS);
        assert.ok(w.tab.calls.some((c) => c.method === "Page.createIsolatedWorld" && c.target.sessionId === "S-IDP" && c.params.frameId === "IDP"), "the frame's world on its own session");
        assert.ok(w.logs[0].endsWith(`origin ${IDP}, result typed`), w.logs[0]);
      } else {
        assert.equal(got, notTyped(TYPE_TEXT.origin), `${main} ${inner}`);
        assert.equal(w.tab.keyCalls().length, 0, "no key");
        assert.equal(w.tab.watched.length, 0, "no watch");
      }
    } finally { w.close(); }
  }
});

test("rule 3: the password only into a password field, the username only into text, email or tel; a hidden, disabled or read-only field; an element that is no input", async () => {
  const cases: [string, El | null, string][] = [
    ["password", input("text"), TYPE_TEXT.not_password],
    ["username", input("password"), TYPE_TEXT.not_username],
    ["username", input("search"), TYPE_TEXT.not_username],
    ["username", input("tel"), "typed"],
    ["username", input("text"), "typed"],
    ["password", input("password", { visible: false }), TYPE_TEXT.field_state],
    ["password", input("password", { enabled: false }), TYPE_TEXT.field_state],
    ["password", input("password", { readOnly: true }), TYPE_TEXT.field_state],
    ["password", { tag: "BUTTON", value: "" }, TYPE_TEXT.no_field],
  ];
  for (const [field, el, want] of cases) {
    const w = await world();
    try {
      w.tab.frames.MAIN.els.f = el!;
      const got = await refusal(w.t.type(CALLER, { name: "staging", field, target: "f" }, w.tab.click));
      assert.equal(got, want === "typed" ? "typed" : notTyped(want), `${field} into ${JSON.stringify(el)}`);
      if (want !== "typed") assert.equal(w.tab.keyCalls().length, 0, "no key");
    } finally { w.close(); }
  }
});

test("rule 1: a focus that moves while the value goes ends the typing, empties the field with an input event; a type that the page changes does the same", async () => {
  for (const change of ["focus", "type"] as const) {
    const w = await world();
    try {
      w.tab.onKey = () => { if (change === "focus") w.tab.frames.MAIN.active = "user"; else w.tab.frames.MAIN.els.pass.type = "text"; };
      const got = await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click));
      assert.equal(got, notTyped(change === "focus" ? TYPE_TEXT.moved : TYPE_TEXT.changed));
      assert.equal(w.tab.frames.MAIN.els.pass.value, "", "the field is empty");
      assert.equal(w.tab.frames.MAIN.els.user.value, "", "nothing went into the field that took the focus");
      assert.deepEqual(w.tab.inputs, [PASS, ""], "the empty step's input event; the field that took the focus holds no value, so it stays");
      assert.equal(w.tab.keyCalls().length, 1, "one insertText");
      assert.equal(w.tab.watched.length, 1, "the watch stays until the tab closes");
      assert.ok(w.logs[0].endsWith(`result ${change === "focus" ? "moved" : "changed"}`), w.logs[0]);
    } finally { w.close(); }
  }
});

const calledWith = (t: FakeTab, tag: string) => t.calls.filter((c) => String(c.params?.functionDeclaration ?? "").startsWith(`/*aw-type:${tag}*/`));

test("rule 1: a focus that moves after the read before the value and before the value goes: the value lands in the element that took the focus, and the service takes it out of that element; another element stays as it is", async () => {
  // An input with text of its own: only the value goes out of it.
  const w = await world();
  try {
    w.tab.frames.MAIN.els.user.value = "ann@";
    w.tab.beforeKey = () => { w.tab.frames.MAIN.active = "user"; };
    assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.moved));
    assert.deepEqual([w.tab.frames.MAIN.els.user.value, w.tab.frames.MAIN.els.pass.value], ["ann@", ""]);
    assert.deepEqual(w.tab.inputs, [`ann@${PASS}`, "", "ann@"], "the value in the element that took the focus; the field's empty step; the value out again");
    assert.deepEqual(calledWith(w.tab, "remove").map((c) => [c.params.objectId, c.params.arguments.map((a: any) => a.value)]), [["MAIN:user", [[4], PASS.length, 4 + PASS.length]]], "only the places go to the page");
    assert.ok(!calledWith(w.tab, "remove").some((c) => JSON.stringify(c.params).includes(PASS)), "never the value");
  } finally { w.close(); }
  // A contenteditable element: the value goes out of its text.
  const e = await world();
  try {
    e.tab.frames.MAIN.els.notes = { tag: "DIV", editable: true, value: "notes " };
    e.tab.beforeKey = () => { e.tab.frames.MAIN.active = "notes"; };
    assert.equal(await refusal(e.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, e.tab.click)), notTyped(TYPE_TEXT.moved));
    assert.equal(e.tab.frames.MAIN.els.notes.value, "notes ");
  } finally { e.close(); }
  // A page that moves the focus after a value that went where it should (an auto-advance): the element that took the
  // focus does not hold the value, so it keeps its text.
  const a = await world();
  try {
    a.tab.frames.MAIN.els.user.value = "keep";
    a.tab.onKey = () => { a.tab.frames.MAIN.active = "user"; };
    assert.equal(await refusal(a.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, a.tab.click)), notTyped(TYPE_TEXT.moved));
    assert.deepEqual([a.tab.frames.MAIN.els.user.value, a.tab.frames.MAIN.els.pass.value], ["keep", ""]);
    assert.deepEqual(calledWith(a.tab, "text").map((c) => c.params.objectId), ["MAIN:pass", "MAIN:user"], "the reads: the field first");
    assert.equal(calledWith(a.tab, "remove").length, 0, "no change of it");
    assert.deepEqual(a.tab.closed, [], "the value was in the field: the tab stays");
  } finally { a.close(); }
  // A focus that moves before the value goes: no value went anywhere, so only the field's own empty step runs.
  const v = await world();
  try {
    const watch = v.tab.watchSecret;
    v.tab.watchSecret = async (tab, x) => { const ok = await watch(tab, x); v.tab.frames.MAIN.active = "user"; return ok; };
    assert.equal(await refusal(v.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, v.tab.click)), notTyped(TYPE_TEXT.moved));
    assert.deepEqual(calledWith(v.tab, "empty").map((c) => c.params.objectId), ["MAIN:pass"]);
    assert.equal(calledWith(v.tab, "text").length, 0);
  } finally { v.close(); }
});

/**
 * A small DOM in one context of its own: input and textarea elements whose prototypes own the value accessor, a
 * contenteditable element of text nodes with a tree walker and a range, events, and on an input or a textarea React's
 * value tracker (react-dom's inputValueTracking: a value property on the element itself that records each value set
 * through it, and an input listener that changes the state only when the element's value differs from the recorded one).
 * The service's isolated world does not see such a property; here, in one world, it does, and the prototype's setter
 * still empties the framework's state. An input's value modes and their changes at a type change are the HTML
 * standard's (the value, default and default/on modes).
 */
function page(tag: "INPUT" | "TEXTAREA" | "DIV", type = "password", texts: string[] = []) {
  const ctx = vm.createContext({});
  vm.runInContext(`
    class Event { constructor(type, o) { this.type = type; this.bubbles = !!(o && o.bubbles); } }
    const NodeFilter = { SHOW_TEXT: 4 };
    class Element {
      constructor(tag) { this.tagName = tag; this.listeners = []; this.raw = ""; this.ownerDocument = doc; this.attrs = new Map(); }
      addEventListener(type, f) { this.listeners.push([type, f]); }
      dispatchEvent(e) { for (const [type, f] of this.listeners) if (type === e.type) f(e); return true; }
      getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
      setAttribute(n, v) { this.attrs.set(n, String(v)); }
      removeAttribute(n) { this.attrs.delete(n); }
    }
    const own = { configurable: true, enumerable: true, get() { return this.raw; }, set(v) { this.raw = String(v); } };
    const mode = (t) => ["hidden", "submit", "image", "reset", "button"].includes(t) ? "default" : ["checkbox", "radio"].includes(t) ? "on" : "value";
    class HTMLInputElement extends Element {
      constructor(type) { super("INPUT"); this.type = type; }
      retype(next) {
        const was = mode(this.type), now = mode(next);
        if (was === "value" && this.raw !== "" && now !== "value") this.setAttribute("value", this.raw);
        else if (was !== "value" && now === "value") this.raw = this.getAttribute("value") ?? "";
        this.type = next;
      }
    }
    Object.defineProperty(HTMLInputElement.prototype, "value", { configurable: true, enumerable: true,
      get() { const m = mode(this.type); return m === "value" ? this.raw : this.getAttribute("value") ?? (m === "on" ? "on" : ""); },
      set(v) { if (mode(this.type) === "value") this.raw = String(v); else this.setAttribute("value", v); } });
    class HTMLTextAreaElement extends Element { constructor() { super("TEXTAREA"); } }
    Object.defineProperty(HTMLTextAreaElement.prototype, "value", own);
    class Editable extends Element {
      constructor(texts) { super("DIV"); this.isContentEditable = texts.length > 0; this.texts = texts.map((data) => ({ data })); }
      get textContent() { return this.texts.map((t) => t.data).join(""); }
    }
    const doc = {
      createTreeWalker(root) { let i = -1; return { nextNode: () => root.texts[++i] ?? null }; },
      createRange() {
        return { setStart(n, o) { this.sn = n; this.so = o; }, setEnd(n, o) { this.en = n; this.eo = o; }, deleteContents() {
          const all = node.texts, a = all.indexOf(this.sn), b = all.indexOf(this.en);
          if (a === b) { this.sn.data = this.sn.data.slice(0, this.so) + this.sn.data.slice(this.eo); return; }
          this.sn.data = this.sn.data.slice(0, this.so); this.en.data = this.en.data.slice(this.eo);
          for (let i = a + 1; i < b; i++) all[i].data = "";
        } };
      },
    };
    var state = { value: "" };
    var node = ${JSON.stringify(tag)} === "TEXTAREA" ? new HTMLTextAreaElement() : ${JSON.stringify(tag)} === "INPUT" ? new HTMLInputElement(${JSON.stringify(type)}) : new Editable(${JSON.stringify(texts)});
    if (node.tagName !== "DIV") (function track(n) {
      const d = Object.getOwnPropertyDescriptor(n.constructor.prototype, "value");
      let current = "" + n.value;
      Object.defineProperty(n, "value", { configurable: true, enumerable: d.enumerable, get() { return d.get.call(this); }, set(v) { current = "" + v; d.set.call(this, v); } });
      n.addEventListener("input", () => { const next = "" + n.value; if (next !== current) { current = next; state.value = next; } });
    })(node);
    else node.addEventListener("input", () => { state.value = node.textContent; });
  `, ctx);
  return {
    /** Chrome's own typing: the value goes in past any setter, then the input event. */
    type: (text: string) => vm.runInContext(`node.raw = ${JSON.stringify(text)}; node.dispatchEvent(new Event("input", { bubbles: true }));`, ctx),
    /** The function's result as returnByValue gives it (an object of this realm). */
    run: (fn: string, args: unknown[] = []) => JSON.parse(JSON.stringify(vm.runInContext(`(${fn}).apply(node, ${JSON.stringify(args)})`, ctx) ?? null)),
    state: () => vm.runInContext("state.value", ctx) as string,
    /** The value that the page reads: the prototype's getter, in the input's value mode. */
    value: () => vm.runInContext("node.tagName === 'DIV' ? node.textContent : Object.getOwnPropertyDescriptor(node.constructor.prototype, 'value').get.call(node)", ctx) as string,
    attribute: () => vm.runInContext("node.getAttribute('value')", ctx) as string | null,
    /** The page changes the input's type. */
    retype: (next: string) => vm.runInContext(`node.retype(${JSON.stringify(next)})`, ctx),
  };
}

/** The page functions that type_secret sent in a typing whose focus moved into a field that took the value. */
async function pageFunctions(): Promise<{ empty: string; text: string; remove: string }> {
  const w = await world();
  try {
    w.tab.beforeKey = () => { w.tab.frames.MAIN.active = "user"; };
    await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click));
    const fn = (tag: string) => String(calledWith(w.tab, tag)[0].params.functionDeclaration);
    return { empty: fn("empty"), text: fn("text"), remove: fn("remove") };
  } finally { w.close(); }
}

test("rule 1's empty step: the prototype's value setter empties an input of any type (also a type that the page changed to hidden or checkbox) and a textarea, then the input event that a framework reads; another element stays", async () => {
  const { empty } = await pageFunctions();
  for (const [tag, type, to] of [["INPUT", "password", ""], ["INPUT", "email", ""], ["INPUT", "password", "hidden"], ["INPUT", "password", "checkbox"], ["TEXTAREA", "", ""]] as const) {
    const p = page(tag, type);
    p.type(PASS);
    assert.equal(p.state(), PASS, "the framework's state after the typing");
    if (to) { p.retype(to); assert.equal(p.attribute(), PASS, "the type change put the value into the attribute"); }
    assert.equal(p.run(empty, [false]), true);
    assert.deepEqual([p.value(), p.state()], ["", ""], `${tag} ${type} ${to}: the element and the framework's state are empty`);
    assert.ok(!(p.attribute() ?? "").includes(PASS), `${tag} ${type} ${to}: no value in the attribute`);
  }
  // The step before this round (`this.value = ""` through a setter on the element itself), in one world: the framework kept the value.
  const old = page("INPUT");
  old.type(PASS);
  old.run(`/*aw-type:empty*/ function () { this.value = ""; this.dispatchEvent(new Event("input", { bubbles: true })); return true; }`);
  assert.deepEqual([old.value(), old.state()], ["", PASS]);
  const div = page("DIV", "", ["text"]);
  assert.equal(div.run(empty, [true]), false);
  assert.equal(div.value(), "text");
});

test("rule 1's empty step: a field whose type goes to hidden and back keeps the value in its value attribute; the service reads it there and the empty step takes the attribute out", async () => {
  const { empty, text } = await pageFunctions();
  const p = page("INPUT", "password");
  p.type(PASS);
  p.retype("hidden");
  p.retype("text");
  assert.deepEqual(p.run(text), { text: PASS, attribute: PASS }, "the read gives the value and the attribute");
  assert.equal(p.run(empty, [false]), true);
  assert.deepEqual([p.value(), p.attribute()], ["", PASS], "the value mode's setter leaves the attribute");
  assert.equal(p.run(empty, [true]), true);
  assert.deepEqual([p.value(), p.attribute(), p.state()], ["", null, ""], "the attribute is gone too");
  // The service: the type change ends the typing, its read finds the value in the attribute, and the empty step takes it out.
  const w = await world();
  try {
    const pass = w.tab.frames.MAIN.els.pass;
    w.tab.onKey = () => { pass.attr = pass.value; pass.type = "text"; };
    assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.changed));
    assert.deepEqual(calledWith(w.tab, "empty").map((c) => c.params.arguments), [[{ value: true }]]);
    assert.deepEqual([pass.value, pass.attr], ["", null]);
    assert.deepEqual(w.tab.closed, []);
  } finally { w.close(); }
});

test("rule 1's cleanup: when the service cannot find the typed value (a mask, a maxlength, a text that changes after the read), the tab closes and the answer says so", async () => {
  const cases: [string, (t: FakeTab) => void][] = [
    ["a mask: the page changes the case, then moves the focus", (t) => { t.onKey = () => { const p = t.frames.MAIN.els.pass; p.value = p.value.toUpperCase(); t.frames.MAIN.active = "user"; }; }],
    ["a maxlength, then a type change", (t) => { t.onKey = () => { const p = t.frames.MAIN.els.pass; p.value = p.value.slice(0, 3); p.type = "text"; }; }],
    ["a text that changes after the read", (t) => {
      t.beforeKey = () => { t.frames.MAIN.active = "user"; };
      const call = t.call.bind(t);
      t.call = async (op: string, args: unknown[] = []) => {
        const [, method, params] = args as [any, string, any];
        if (method === "Runtime.callFunctionOn" && String(params?.functionDeclaration).startsWith("/*aw-type:remove*/")) t.frames.MAIN.els.user.value += " ";
        return call(op, args);
      };
    }],
  ];
  for (const [what, set] of cases) {
    const w = await world();
    try {
      set(w.tab);
      assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.closed), what);
      assert.deepEqual(w.tab.closed, [[7, "the typing's cleanup did not find the typed value"]], what);
      assert.ok(w.logs[0].endsWith("result closed"), w.logs[0]);
      assert.equal(calledWith(w.tab, "empty").length, 1, `${what}: the field's empty step still runs`);
    } finally { w.close(); }
  }
  // The tab is gone: no close, the text of a lost tab.
  const g = await world();
  try {
    g.tab.onKey = () => { const p = g.tab.frames.MAIN.els.pass; p.value = p.value.toUpperCase(); g.tab.frames.MAIN.active = "user"; };
    const call = g.tab.call.bind(g.tab);
    g.tab.call = async (op: string, args: unknown[] = []) => {
      const r = await call(op, args);
      if (String((args as any[])[2]?.functionDeclaration).startsWith("/*aw-type:text*/")) g.tab.tabGone = true;
      return r;
    };
    assert.equal(await refusal(g.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, g.tab.click)), notTyped(TYPE_TEXT.lost));
    assert.deepEqual(g.tab.closed, []);
  } finally { g.close(); }
});

test("rule 1's removal: the text read and the places of the value take it out of an input with text of its own and out of a contenteditable element, also across its text nodes; a text that changed since the read stays", async () => {
  const { text, remove } = await pageFunctions();
  const input = page("INPUT", "email");
  input.type(`ann@${PASS}`);
  assert.deepEqual(input.run(text), { text: `ann@${PASS}`, attribute: null });
  assert.equal(input.run(remove, [[4], PASS.length, 4 + PASS.length]), true);
  assert.deepEqual([input.value(), input.state()], ["ann@", "ann@"]);
  const parts = ["notes T", PASS.slice(1, 3), `${PASS.slice(3)} end`];
  const div = page("DIV", "", parts);
  assert.deepEqual(div.run(text), { text: `notes ${PASS} end`, attribute: null });
  assert.equal(div.run(remove, [[6], PASS.length, `notes ${PASS} end`.length]), true);
  assert.deepEqual([div.value(), div.state()], ["notes  end", "notes  end"]);
  const moved = page("INPUT", "email");
  moved.type(`ann@${PASS}x`);
  assert.equal(moved.run(remove, [[4], PASS.length, 4 + PASS.length]), false, "the length differs from the read's");
  assert.equal(moved.value(), `ann@${PASS}x`);
  assert.equal(page("DIV", "", []).run(text), null, "an element that is not contenteditable");
});

test("rule 8: a focus that does not hold after DOM.focus types nothing; rule 4: no guard types nothing; the click's own error; rule 9: no tab, two tabs, another scope's tab", async () => {
  const args = { name: "staging", field: "password", target: "pass" };
  const run = async (set: (t: FakeTab) => void, click?: TypeClick) => {
    const w = await world();
    try {
      set(w.tab);
      const got = await refusal(w.t.type(CALLER, args, click ?? w.tab.click));
      return { got, keys: w.tab.keyCalls().length, watched: w.tab.watched.length };
    } finally { w.close(); }
  };
  // A field that has the focus already, with a click that changes nothing: typed.
  let r = await run((t) => { t.click = async () => ({ ok: true }); t.frames.MAIN.active = "pass"; });
  assert.equal(r.got, "typed");
  assert.ok(r.keys === 1 && r.watched === 1);
  // The focus leaves after the watch, before the first key: no key, and the field is emptied (rule 1).
  r = await run((t) => { const w = t.watchSecret; t.watchSecret = async (tab, x) => { const ok = await w(tab, x); t.frames.MAIN.active = "body"; return ok; }; });
  assert.deepEqual([r.got, r.keys], [notTyped(TYPE_TEXT.moved), 0]);
  // The click's focus goes away at once: the walk finds the body, no input field.
  r = await run((t) => { const c = t.click; t.click = async (a) => { await c(a); t.frames.MAIN.active = "body"; return { ok: true }; }; });
  assert.deepEqual([r.got, r.keys, r.watched], [notTyped(TYPE_TEXT.no_field), 0, 0]);
  r = await run((t) => { t.watchOk = false; });
  assert.deepEqual([r.got, r.keys], [notTyped(TYPE_TEXT.guard), 0]);
  r = await run(() => {}, async () => ({ ok: false, why: "Ref e12 not found in the current page snapshot. Try capturing new snapshot." }));
  assert.deepEqual([r.got, r.keys], [notTyped(TYPE_TEXT.click.replace("<why>", "Ref e12 not found in the current page snapshot. Try capturing new snapshot.")), 0]);
  for (const presses of [[], [7, 9], [8]]) {
    r = await run((t) => { t.presses = presses; });
    assert.deepEqual([r.got, r.keys], [notTyped(TYPE_TEXT.tab), 0], JSON.stringify(presses));
  }
  r = await run((t) => { t.onKey = (n) => { if (n === 1) t.tabGone = true; }; });
  assert.equal(r.got, notTyped(TYPE_TEXT.lost), "the tab went away during the typing");
});

test("C11's table of type_secret: `not_ready` is check 1's result only, so no result after the checks is `not_ready` (the type) and the text of a refusal comes from its own code; a tab that goes during the typing while the readiness turns not ready gives `lost` with the lost tab's text, and the readiness is read once (check 1)", async () => {
  type RunCode = Awaited<ReturnType<TypeSecret["run"]>>["code"];
  const afterTheChecks: "not_ready" extends RunCode ? "not_ready" : "none" = "none";
  assert.equal(afterTheChecks, "none");
  const w = await world();
  try {
    let reads = 0;
    w.tab.notReady = () => (++reads === 1 ? null : "The agent browser is not ready: its extension is not connected.");
    w.tab.onKey = (n) => { if (n === 1) w.tab.tabGone = true; };
    assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.lost));
    assert.equal(reads, 1, "check 1's read only");
    assert.match(w.logs.at(-1) ?? "", /, result lost$/);
  } finally { w.close(); }
});

test("rule 8 on the Mac's terms: when DOM.focus gives the field no focus (a page that cannot get it without its window's), nothing is typed and the answer says so", async () => {
  const w = await world();
  try {
    w.tab.focusWorks = false;
    // The click reaches the tab, but the page keeps its focus on the body (no window focus); DOM.focus does not take either.
    w.tab.click = async () => { w.tab.frames.MAIN.active = "pass"; return { ok: true }; };
    const realCall = w.tab.call.bind(w.tab);
    w.tab.call = async (op: string, args: unknown[] = []) => {
      const [, method] = args as [any, string];
      if (method === "DOM.focus") { w.tab.frames.MAIN.active = "body"; }
      return realCall(op, args);
    };
    assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.no_focus));
    assert.equal(w.tab.keyCalls().length, 0);
    assert.equal(w.tab.watched.length, 0);
  } finally { w.close(); }
});

test("the mark (C12): the operator's seal binds it; a record file whose mark a program changed does not open; an offer seals no mark; a reseal raises or lowers it; an agent's kind cannot seal one", async () => {
  const s = await store();
  try {
    const marked = await seal(s, { ...REC, agent_typing: true });
    assert.equal(marked.data.record.agent_typing, true, "the answer names the mark");
    const plain = await seal(s, { ...REC, id: "c-0000000c", name: "plain" });
    assert.ok(!Object.hasOwn(plain.data.record, "agent_typing"), "no mark: no field, as each record before the mark");
    await snapshot(s, [fileOf(marked), fileOf(plain)]);
    const st = s.part.store;
    for (const name of ["staging", "plain"]) { const o = st.openForUse(st.named(name)!.file); assert.ok("username" in o, name); o.username.fill(0); o.password.fill(0); }
    // A program changes the mark of a file: neither change opens.
    await snapshot(s, [fileOf(marked, { agent_typing: false }), fileOf(plain, { agent_typing: true })]);
    assert.deepEqual(st.openForUse(st.named("staging")!.file), { refused: "cannot_open" }, "true to false");
    assert.deepEqual(st.openForUse(st.named("plain")!.file), { refused: "cannot_open" }, "none to true");
    const tab = new FakeTab();
    const t = new TypeSecret({ model: tab, store: st, log: () => {} });
    assert.equal(await refusal(t.type(CALLER, { name: "plain", field: "password", target: "pass" }, tab.click)), notTyped(TYPE_TEXT.cannot_open), "a mark that a program added: the record does not open");
    assert.equal(tab.order.length, 0, "no click");
    // An agent's offer asks for the mark: the service seals none.
    const offer = await seal(s, { ...REC, id: "c-0000000d", name: "offered", agent_typing: true }, { offer: true });
    assert.deepEqual([offer.data.record.by, offer.data.record.approved, Object.hasOwn(offer.data.record, "agent_typing")], ["offer", false, false]);
    // The operator's reseal raises it (the approval) and lowers it.
    await snapshot(s, [fileOf(marked), fileOf(offer)]);
    const up = await s.ask("sign_in_reseal", { record: { id: "c-0000000d", name: "offered", origin: ORIGIN, path: "/login", send_to: [ORIGIN], agent_typing: true } });
    assert.deepEqual([up.data.record.approved, up.data.record.agent_typing], [true, true]);
    const down = await s.ask("sign_in_reseal", { record: { id: REC.id, name: "staging", origin: ORIGIN, path: "/login", send_to: REC.send_to, agent_typing: false } });
    assert.ok(!Object.hasOwn(down.data.record, "agent_typing"), "a lowering: no mark");
    assert.deepEqual(await s.ask("sign_in_reseal", { record: { ...REC, agent_typing: "yes" } }), { error: "the stored sign-in is not valid (field agent_typing)" });
    // Through the door (its kind check, then the op), a request that asks for the mark: only an operator act seals it.
    await snapshot(s, [fileOf(down)]);
    const asks = async (id: string, op: string, by: Req["by"], offer?: boolean) => {
      const record = { ...REC, id, name: `n-${id.slice(-2)}`, send_to: [ORIGIN], agent_typing: true };
      const sealed = op === "sign_in_seal" ? paneSeal(st.paneKey(), { username: USER, password: PASS }, { op, record, offer: offer! }, { at: new Date(s.clock.t).toISOString() }) : undefined;
      const req = { t: "req", id: `door-${id}`, op, by, record, ...(offer === undefined ? {} : { offer }), ...(sealed ? { sealed } : {}) };
      const refused = checkRequest(req, () => true);
      if (refused) return refused;
      const a: any = await s.part.ops[op](req as Req);
      return a.error ?? (a.data.record.agent_typing === true ? "mark" : "no mark");
    };
    assert.equal(await asks("c-00000010", "sign_in_seal", OP, false), "mark", "the operator's seal");
    assert.equal(await asks("c-00000011", "sign_in_seal", TOKEN, true), "no mark", "an agent's offer");
    assert.equal(await asks("c-00000012", "sign_in_seal", TOKEN, false), "not the operator");
    assert.equal(await asks(REC.id, "sign_in_reseal", TOKEN), "not the operator");
    assert.equal(await asks(REC.id, "sign_in_reseal", DAEMON), "not the operator");
    assert.equal(await asks(REC.id, "sign_in_reseal", OP), "mark", "the operator's reseal");
  } finally { s.close(); }
});

test("the forms (C11, type_secret, rule 4): HTML-escaped, numeric references, JSON with \\/, \\uXXXX and an HTML-safe encoder's escapes; the hiding and the guard find each, and the act's leak check too", async () => {
  const { passwordForms, hideForms, typeGuardDecision, leaks } = await import("../src/service/signins/act-rules.ts");
  const v = `Pä<s>&"'/w0rd`;
  const forms = passwordForms(v);
  const want = [
    `Pä&lt;s&gt;&amp;&quot;&#39;/w0rd`, `Pä&lt;s&gt;&amp;&quot;&#x27;/w0rd`,
    [...v].map((c) => `&#${c.codePointAt(0)};`).join(""), [...v].map((c) => `&#x${c.codePointAt(0)!.toString(16)};`).join(""),
    `Pä<s>&\\"'\\/w0rd`, `P\\u00e4<s>&\\"'/w0rd`, `P\\u00e4<s>&\\"'\\/w0rd`, `Pä\\u003cs\\u003e\\u0026\\"\\u0027/w0rd`, `P\\u00e4\\u003cs\\u003e\\u0026\\"\\u0027/w0rd`,
  ];
  for (const f of want) {
    assert.ok(forms.includes(f), f);
    assert.equal(hideForms(`<p>${f}</p>`, v), `<p>${SECRET_MASK}</p>`, `the hiding: ${f}`);
    assert.equal(typeGuardDecision({ url: "http://evil.localhost:8080/c", method: "POST", postData: `{"x":"${f}"}` }, [ORIGIN], v), "fail", `the guard: ${f}`);
    assert.ok(leaks([], { k: `a ${f} b` }, v), `the act's leak check: ${f}`);
  }
  assert.equal(new Set(forms).size, forms.length, "each form once");
  assert.ok(passwordForms("Plain1").length < forms.length, "a value with nothing to escape has fewer forms");
});

test("the forms (C11, type_secret, rule 4): the quotes as common escapers write them (&#34;, &#039;, &apos;), the characters outside ASCII as numeric references, and uppercase hexadecimal escapes; the hiding, the guard and the act's leak check find each", async () => {
  const { passwordForms, hideForms, typeGuardDecision, leaks } = await import("../src/service/signins/act-rules.ts");
  const v = `Pä"w'rd`;
  const forms = passwordForms(v);
  const want = [
    `Pä&#34;w&#39;rd`, `Pä&quot;w&#039;rd`, `Pä&quot;w&apos;rd`, `P&#228;&quot;w&#39;rd`, `P&#xe4;&quot;w&#x27;rd`, `P&#xE4;&#34;w&#039;rd`,
    "&#x50;&#xE4;&#x22;&#x77;&#x27;&#x72;&#x64;", `P\\u00E4\\"w'rd`, `P\\u00E4\\"w\\u0027rd`, `Pä\\"w\\u0027rd`,
  ];
  for (const f of want) {
    assert.ok(forms.includes(f), f);
    assert.equal(hideForms(`<p>${f}</p>`, v), `<p>${SECRET_MASK}</p>`, `the hiding: ${f}`);
    assert.equal(typeGuardDecision({ url: "http://evil.localhost:8080/c", method: "POST", postData: `{"x":"${f}"}` }, [ORIGIN], v), "fail", `the guard: ${f}`);
    assert.ok(leaks([], { k: `a ${f} b` }, v), `the act's leak check: ${f}`);
  }
  assert.equal(new Set(forms).size, forms.length, "each form once");
  assert.deepEqual(passwordForms("Ty7q-plain"), [...new Set(passwordForms("Ty7q-plain"))]);
  assert.equal(passwordForms("Ty7q-plain").filter((f) => f.includes("&")).length, 3, "with nothing to escape: only the numeric references of each character");
});

test("the Mac (C11, type_secret, rule 8): the stored sign-ins' part offers the mark's feature on Linux only; sign_ins_paths goes with sign_ins", async () => {
  const { serviceFeatures } = await import("../src/service/main.ts");
  const { TYPE_SECRET_FEATURE, SIGN_INS_PATHS_FEATURE } = await import("../src/service/signins/part.ts");
  for (const [typeSecret, want] of [[true, ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username", "type_secret"]], [false, ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username"]]] as const) {
    const dir = tempDir("type-secret-part-");
    const part = new SignInsPart({ stateFolder: join(dir, "state"), log: () => {}, protections: () => null, typeSecret });
    try { assert.deepEqual(part.features(), want); } finally { part.stop(); rmSync(dir, { recursive: true, force: true }); }
  }
  assert.ok(serviceFeatures("linux").includes(TYPE_SECRET_FEATURE) && !serviceFeatures("darwin").includes(TYPE_SECRET_FEATURE));
  assert.ok(serviceFeatures("linux").includes(SIGN_INS_PATHS_FEATURE) && serviceFeatures("darwin").includes(SIGN_INS_PATHS_FEATURE));
  const { readFileSync } = await import("node:fs");
  const svc = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  assert.ok(svc.includes('if (process.platform === "linux") typeSecret = new TypeSecret('), "the service makes type_secret on Linux only");
});

// ------------------------------------------------------------------ the tab argument

/** The tab argument: the field already has the focus (a client's click put it there), and the service sends no click. */
const withTab = { name: "staging", field: "password", tab: "T7" };
const never: TypeClick = async () => { throw new Error("the click must not run with a tab"); };

test("tab: the value goes into the field that already has the focus in the named tab of the scope, with no click, and the same watch, lock, single insertText and audit line", async () => {
  const w = await world();
  try {
    w.tab.focus("MAIN:pass");
    w.tab.presses = [];
    const got = await w.t.type(CALLER, withTab, never);
    assert.equal(got, typedText("password", "staging"));
    assert.equal(w.tab.frames.MAIN.els.pass.value, PASS);
    assert.deepEqual(w.tab.keyCalls().map((c) => [c.method, c.target]), [["Input.insertText", { tabId: 7 }]]);
    assert.deepEqual(w.tab.inputs, [PASS]);
    const o = w.tab.order;
    assert.deepEqual([o.includes("click"), o.indexOf("watch") < o.indexOf("key"), o.indexOf("lock") < o.indexOf("key")], [false, true, true]);
    assert.equal(w.tab.watched.length, 1);
    assert.deepEqual(w.logs, [`type-secret: scope web-1, credential ${REC.id} staging, field password, origin ${ORIGIN}, result typed`]);
    assert.ok(!holdsValue(got) && !w.logs.some(holdsValue));
  } finally { w.close(); }
});

test("tab: the arguments refuse a tab that is no string or is empty, a target or an element with a tab, and no tab and no target; no tab of the scope gives no_tab with no id and no URL", async () => {
  const w = await world();
  try {
    w.tab.focus("MAIN:pass");
    for (const bad of [{ ...withTab, tab: 7 }, { ...withTab, tab: "" }, { name: "staging", field: "password" }]) {
      assert.equal(await refusal(w.t.type(CALLER, bad, never)), notTyped(TYPE_TEXT.arguments), JSON.stringify(bad));
    }
    for (const bad of [{ ...withTab, target: "pass" }, { ...withTab, element: "Password" }, { ...withTab, target: "pass", element: "Password" }]) {
      assert.equal(await refusal(w.t.type(CALLER, bad, never)), notTyped(TYPE_TEXT.tab_args), JSON.stringify(bad));
    }
    // A tab that the scope does not have, another scope's tab and a gone tab: one text, which names no id.
    for (const id of ["T8", "T9", "NOSUCH", "T7 "]) {
      const text = await refusal(w.t.type(CALLER, { ...withTab, tab: id }, never));
      assert.equal(text, notTyped(TYPE_TEXT.no_tab), id);
      assert.ok(!text.includes(id.trim()) && !/https?:/.test(text), "no id and no URL");
    }
    assert.equal(await refusal(w.t.type({ scope: "web-2", admission: "local" }, withTab, never)), notTyped(TYPE_TEXT.no_tab), "another scope asks for the tab");
    w.tab.tabGone = true;
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.no_tab), "a tab that closed");
    assert.equal(w.tab.keyCalls().length + w.tab.order.length, 0, "no click, no watch, no key");
    assert.deepEqual(w.logs.map((l) => l.replace(/^.*result /, "")), ["arguments", "arguments", "arguments", "tab_args", "tab_args", "tab_args", "no_tab", "no_tab", "no_tab", "no_tab", "no_tab", "no_tab"]);
  } finally { w.close(); }
});

test("tab: the checks of the sign-in come as before (no such name, a host off the list, no mark), and a tab that the scope does not have is refused before the mark counts", async () => {
  const w = await world({ record: REC });
  try {
    w.tab.focus("MAIN:pass");
    assert.equal(await refusal(w.t.type(CALLER, { ...withTab, name: "other" }, never)), notTyped(TYPE_TEXT.no_such_name.replace("<name>", "other")));
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.no_mark.replace("<name>", "staging")));
    assert.equal(await refusal(w.t.type(CALLER, { ...withTab, tab: "T8" }, never)), notTyped(TYPE_TEXT.no_tab));
    assert.equal(w.tab.keyCalls().length, 0);
  } finally { w.close(); }
});

test("tab: the focus that is in no input field gives tab_no_field; the field kind and state and the origin of each frame hold as for the current tab", async () => {
  const w = await world();
  try {
    // The focus is on the body.
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.tab_no_field));
    // The username's field takes no password; a hidden field and a read-only field take nothing.
    w.tab.focus("MAIN:user");
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.not_password));
    w.tab.frames.MAIN.els.pass.visible = false;
    w.tab.focus("MAIN:pass");
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.field_state));
    w.tab.frames.MAIN.els.pass.visible = true;
    // A page on another origin of the tab: no key goes.
    w.tab.frames.MAIN.origin = "http://evil.localhost:8080";
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.origin));
    assert.equal(w.tab.keyCalls().length, 0, "no key in any of them");
    assert.equal(w.tab.frames.MAIN.els.pass.value, "");
  } finally { w.close(); }
});

test("tab: without it the click and the current tab work as before (the tab argument is no change of today's call)", async () => {
  const w = await world();
  try {
    const got = await w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click);
    assert.equal(got, typedText("password", "staging"));
    assert.equal(w.tab.order[0], "click");
  } finally { w.close(); }
});

test("tab: a tab that turns unguarded, or changes scope, between the walk and the insert gets no insertText, and the call ends with no_tab", async () => {
  for (const turn of ["unguarded", "scope"] as const) {
    const w = await world();
    try {
      w.tab.focus("MAIN:pass");
      const watch = w.tab.watchSecret;
      w.tab.watchSecret = async (tab, x) => { const ok = await watch(tab, x); if (turn === "unguarded") w.tab.unguarded = true; else w.tab.scopeOf7 = "web-2"; return ok; };
      assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.no_tab), turn);
      assert.equal(w.tab.keyCalls().length, 0, `${turn}: no insertText`);
      assert.equal(w.tab.frames.MAIN.els.pass.value, "");
      assert.ok(w.logs[0].endsWith("result no_tab"), w.logs[0]);
    } finally { w.close(); }
  }
});

test("click path: a tab that turns unguarded between the walk and the insert gets no insertText, and the call ends with the text of a lost tab", async () => {
  const w = await world();
  try {
    const watch = w.tab.watchSecret;
    w.tab.watchSecret = async (tab, x) => { const ok = await watch(tab, x); w.tab.unguarded = true; return ok; };
    assert.equal(await refusal(w.t.type(CALLER, { name: "staging", field: "password", target: "pass" }, w.tab.click)), notTyped(TYPE_TEXT.lost));
    assert.equal(w.tab.keyCalls().length, 0, "no insertText");
  } finally { w.close(); }
});

test("tab: a field inside a frame of the tab: the origin rule holds on each frame level as on the click path, and a frame whose owner holds no field gives tab_no_field", async () => {
  for (const [main, inner, want] of [[ORIGIN, IDP, "typed"], [ORIGIN, "http://evil.localhost:8080", "origin"], ["http://evil.localhost:8080", IDP, "origin"]] as const) {
    const w = await world();
    try {
      w.tab.frames.MAIN = { origin: main, els: { body: { tag: "BODY", value: "" }, idp: { tag: "IFRAME", frame: "IDP", value: "" } }, active: "body" };
      w.tab.frames.IDP = { origin: inner, session: "S-IDP", parent: "MAIN", els: { pass: input("password") }, active: "body" };
      w.tab.focus("IDP:pass");
      const got = await refusal(w.t.type(CALLER, withTab, never));
      if (want === "typed") { assert.equal(got, "typed"); assert.equal(w.tab.frames.IDP.els.pass.value, PASS); }
      else { assert.equal(got, notTyped(TYPE_TEXT.origin), `${main} ${inner}`); assert.equal(w.tab.keyCalls().length, 0, "no key"); assert.equal(w.tab.watched.length, 0, "no watch"); }
    } finally { w.close(); }
  }
  const w = await world();
  try {
    w.tab.frames.MAIN = { origin: ORIGIN, els: { body: { tag: "BODY", value: "" }, idp: { tag: "IFRAME", frame: "IDP", value: "" } }, active: "idp" };
    w.tab.frames.IDP = { origin: IDP, session: "S-IDP", parent: "MAIN", els: { body: { tag: "BODY", value: "" } }, active: "none" };
    assert.equal(await refusal(w.t.type(CALLER, withTab, never)), notTyped(TYPE_TEXT.tab_no_field));
    assert.equal(w.tab.keyCalls().length, 0);
  } finally { w.close(); }
});

test("check 2 takes the scope's addresses (C4; C11, type_secret): a record whose origin or send_to names a listed address of the scope types; with no address, or with another address, it is refused as before", async () => {
  const w = await world({ record: { ...REC, origin: "https://10.0.1.1", send_to: ["https://10.0.1.1", ORIGIN, "https://[::1]"], agent_typing: true } });
  const args = { name: "staging", field: "password", target: "pass" };
  const tab = w.tab as FakeTab & { addresses?: (scope: string) => readonly string[] };
  try {
    tab.entries = () => ["login.localhost"];
    assert.equal(await refusal(w.t.type(CALLER, args, w.tab.click)), notTyped(TYPE_TEXT.no_such_name.replace("<name>", "staging")), "a model with no addresses");
    tab.addresses = () => ["10.0.1.1"];
    assert.equal(await refusal(w.t.type(CALLER, args, w.tab.click)), notTyped(TYPE_TEXT.not_allowed.replace("<host>", "[::1]")), "an address of send_to that the scope does not list");
    tab.addresses = () => ["10.0.1.2", "::1"];
    assert.equal(await refusal(w.t.type(CALLER, args, w.tab.click)), notTyped(TYPE_TEXT.no_such_name.replace("<name>", "staging")), "another address");
    assert.equal(w.tab.keyCalls().length, 0, "nothing typed");
    tab.addresses = () => ["10.0.1.1", "::1"];
    assert.equal(await w.t.type(CALLER, args, w.tab.click), typedText("password", "staging"));
  } finally { w.close(); }
});
