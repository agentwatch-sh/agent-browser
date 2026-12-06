// The sign-in act's flow (contract C11, "The sign-in act"; C12's `sign_in` event; the stored sign-ins design, section 7;
// board ab-v16.97.4) with fakes of the model's act port, the receiver, the X screen, the store and stage 1c's move
// (test/act-fakes.ts): the checks in C11's order with their texts, the act window and its hiding, the window's place
// before the first key, the form rules, the act's rules and their confirmation before the first key, the guard, the
// type watch, the open connection, the fill with the person's input, the outcome, the clean end's order, the leak check
// and the move, the events, the rate of the refusal ends, and no value in an answer, an event or a log line. Every value
// is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ActRefusal } from "../src/service/signins/act.ts";
import { ACT_TEXT, passwordForms } from "../src/service/signins/act-rules.ts";
import { ActWorld, CANARIES, field, homePage, loginPage, ORIGIN, PASS_INSERT, PASS_KEYS, USER, type FakePage } from "./act-fakes.ts";
import { until } from "./fake-bridge.ts";
import { typingPace } from "../src/human/keys.ts";
import { paramsFor, personFor } from "../src/human/person.ts";
import { seededRandom } from "../src/human/random.ts";
import { actScreen, macScreen } from "../src/service/signins/screen.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { readFileSync } from "node:fs";

const LOCAL = { scope: "web-1", admission: "local" as const };
const refusal = (text: string) => (e: unknown) => e instanceof ActRefusal && e.message === `Not signed in: ${text}`;
/** No answer, event or log line holds a canary in any of its five forms (the scan's twin is the planted case below). */
function noCanary(w: ActWorld, extra: unknown[] = []): void {
  const texts = [...w.logs, ...w.events.map((e) => JSON.stringify(e)), ...extra.map((x) => JSON.stringify(x))];
  for (const c of CANARIES) for (const f of passwordForms(c)) for (const t of texts) assert.ok(!t.includes(f), `no canary in: ${t.slice(0, 120)}`);
}
const ends = (w: ActWorld) => w.events.filter((e) => e.phase === "end");

test("the scan of the act's texts finds a planted canary (the twin of each no-canary check)", () => {
  const w = new ActWorld();
  w.logs.push(`a line with ${Buffer.from(PASS_INSERT).toString("base64url")}`);
  assert.throws(() => noCanary(w));
});

test("a sign-in: the act window, its hidden tab, the place outside the screen, the form, the rules before the first key, the fill under the input lock, the submit, signed in, the clean end in its order, the move, the events and the log", async () => {
  const w = new ActWorld();
  const a = await w.act().signIn(LOCAL, { name: "staging" });
  assert.deepEqual(a, { signedIn: true, name: "staging", origin: ORIGIN });
  // The act window: incognito, the mark act, the caller's scope, no focus; its tab hidden from every client.
  const create = w.log.find((r) => r.what === "windows.create")!;
  assert.deepEqual(create.detail, [{ url: "about:blank", focused: false, incognito: true }, "web-1", "act"]);
  assert.ok(w.hidden.has(31));
  // The order (C11): the window, its place, the page, the form, the rules, the guard, the watch, then the keys.
  const at = (what: string) => w.first(what);
  for (const [x, y] of [["windows.create", "attach"], ["attach", "mark"], ["mark", "moveOff"], ["moveOff", "windows.get"], ["windows.get", "navigate"], ["navigate", "read"],
    ["read", "act_rules"], ["act_rules", "fetchOn"], ["fetchOn", "watch"], ["watch", "lock"], ["lock", "submit"], ["submit", "empty"], ["empty", "act_cookies"],
    ["act_cookies", "move"], ["move", "resetHistory"], ["resetHistory", "fetchOff"], ["fetchOff", "act_end"]] as const) {
    assert.ok(at(x) >= 0 && at(x) < at(y), `${x} before ${y}`);
  }
  for (const k of w.keys()) assert.ok(k.rules && k.outside && k.lock, "each key after the rules' confirmation and the place outside the screen, under the input lock");
  assert.equal(w.log.filter((r) => r.what === "act_end").length, 1, "act_end once, last");
  assert.ok(w.waits.length > 10 && w.waits.every((x) => x === 30_000), "each command of the act's own session waits at most 30 s (C10's wait), not the bridge's 600 s");
  assert.deepEqual(w.log.find((r) => r.what === "act_rules")!.detail, { tab: 31, origin: ORIGIN, send_to: [ORIGIN] });
  // The values reached only the act tab's Input calls: the username into its field, the password into its field.
  assert.equal(w.typed.size, 0, "the clean end emptied the inputs");
  // The move: C2's payload of the host's cookies and the origin's localStorage.
  assert.deepEqual(w.moved, [{ v: 1, domain: "login.localhost", origin: ORIGIN, url: `${ORIGIN}/`, cookies: w.cookies, storage: { local: { token: "test-local-token" }, session: {}, idb: [], caches: [] } }]);
  // The store: one act started and ended signed in; the buffers of the values are zeros.
  assert.deepEqual(w.store.started, ["c-0000000a"]);
  assert.deepEqual(w.store.ended, [["c-0000000a", "signed_in"]]);
  for (const b of w.store.zeroed) assert.ok(b.every((x) => x === 0), "the buffers are zeros");
  // The events: a start and an end with the same act id, counts, and no host.
  assert.deepEqual(w.events.map((e) => e.phase), ["start", "end"]);
  const [s, e] = w.events;
  assert.equal(s.act, e.act);
  assert.match(s.act, /^[0-9a-f]{16}$/);
  assert.deepEqual(Object.keys(s).sort(), ["act", "at", "ev", "id", "name", "origin", "phase", "repo", "scope", "t"]);
  assert.deepEqual({ result: e.result, id: e.id, name: e.name, origin: e.origin, repo: e.repo, scope: e.scope, blocked: e.blocked, guarded: e.guarded, stopped_now: e.stopped_now },
    { result: "signed_in", id: "c-0000000a", name: "staging", origin: ORIGIN, repo: "owner/repo", scope: "web-1", blocked: 0, guarded: 0, stopped_now: false });
  assert.equal(w.logs.filter((l) => l.startsWith("sign-in: act ")).length, 1, "one log line for the request");
  assert.match(w.logs.find((l) => l.startsWith("sign-in: act "))!, /scope web-1, repo owner\/repo, credential c-0000000a staging, origin http:\/\/login\.localhost:8080, result signed_in, \d+ ms, 0 blocked, 0 guarded/);
  noCanary(w, [a]);
});

test("the fill types the username and the password into their own fields: the generator's keys when each character has a US key, else Input.insertText", async () => {
  const keys = new ActWorld({ password: PASS_KEYS });
  const typed: string[] = [];
  keys.onInput = (m, p) => { if (m === "Input.dispatchKeyEvent" && p.type === "keyDown" && typeof p.text === "string" && keys.focused === 1) typed.push(p.text); };
  await keys.act().signIn(LOCAL, { name: "staging" });
  assert.equal(typed.join(""), PASS_KEYS, "the password's keys, one by one");
  assert.equal(keys.log.filter((r) => r.what === "Input.insertText").length, 1, "the username has a character with no US key (ü): one Input.insertText");
  const inserted = new ActWorld({ password: PASS_INSERT, username: "plainuser" });
  const ins: string[] = [];
  inserted.onInput = (m, p) => { if (m === "Input.insertText") ins.push(p.text); };
  await inserted.act().signIn(LOCAL, { name: "staging" });
  assert.deepEqual(ins, [PASS_INSERT], "ä has no US key: the password goes as one Input.insertText; the username as keys");
});

test("review-126b note 1 (the lead's decision: the operator's answer on board item ab-2qb covers the act): the act types a value only when its plan at the person's speed fits in 10 s, never at the fast end; a longer value of US keys goes as one Input.insertText, as a password manager's fill does, with no key and no clipboard", { timeout: 30_000 }, async () => {
  // 84 characters, each with a US key: no plan at the person's speed fits in 10 s, a plan at the fast end would. (Board
  // ab-t30.13: part B's faster typist fits some plans of the 60 characters of "Canary7Act" x 6 at the person's speed, and
  // its longer Shift leads leave some fast-end plans of them over 10 s; one capital and 84 characters keep the case.)
  const long = "Canary7act" + "canary7act".repeat(7) + "xyzw";
  const person = personFor(LOCAL.scope, 7, paramsFor("linux"));
  for (let s = 1; s <= 20; s++) {
    assert.equal(typingPace(long, person, seededRandom(s), person.params.keys.typeMaxMs, {}, false), null, `seed ${s}: no plan at the person's speed fits`);
    assert.equal(typingPace(long, person, seededRandom(s))?.pace, "fast", `seed ${s}: a plan at the fast end fits (the case that the rule decides)`);
  }
  const w = new ActWorld({ password: long, username: "plainuser" });
  const ins: string[] = [], pass: string[] = [];
  w.onInput = (m, p) => {
    if (m === "Input.insertText") ins.push(p.text);
    if (m === "Input.dispatchKeyEvent" && p.type === "keyDown" && typeof p.text === "string" && w.focused === 1) pass.push(p.text);
  };
  await w.act().signIn(LOCAL, { name: "staging" });
  assert.deepEqual(ins, [long], "the password goes as one Input.insertText");
  assert.deepEqual(pass, [], "no key of the password");
  assert.ok(w.log.some((r) => r.what === "Input.dispatchKeyEvent"), "the short username goes as keys");
});

test("board ab-t30.19 (review-126 note 8): the act's own path never reaches the clipboard (C11, the paste): the act's modules import neither the input stage nor the clipboard's owner; the model's act port has no clipboard, its call goes to the bridge as it is (the stage never sees it), and its input lock is the stage's lock alone; the act run with that lock: a long password (its typing plan above 10 s) goes as one Input.insertText, with no Control+V, and the stage's clipboard gets no call", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const dir = new URL("../src/service/signins/", import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".ts"))) {
    const src = readFileSync(new URL(f, dir), "utf8"), imports = [...src.matchAll(/^import\s+(?:[^;]*?\s+from\s+)?"([^"]+)"/gm)].map((m) => m[1]);
    assert.ok(!imports.some((x) => /relay\/stage|unit\/clipboard|relay\/model/.test(x)), `${f}: its imports ${imports.join(", ")}`);
    assert.ok(!/clipboard|\bpaste\b/i.test(src), `${f}: no word of the clipboard`);
  }
  const { Model } = await import("../src/relay/model.ts");
  const { Bridge } = await import("../src/relay/bridge.ts");
  const used: string[] = [], ops: [string, unknown[]][] = [];
  const bridge = new Bridge(() => {});
  (bridge as any).call = async (op: string, args: unknown[] = []) => { ops.push([op, args]); return {}; };
  const model = new Model(bridge, () => {}, { stage: true, clipboard: { hold: async () => { used.push("hold"); return true; }, clear: () => { used.push("clear"); } } });
  const port = model.actPort() as Record<string, any>;
  assert.deepEqual(Object.keys(port).sort(), ["call", "entries", "hide", "inputLock", "link", "listen", "notReady", "person", "random", "tabs"]);
  const LONG_PASS = "Test-Pass-Word-".repeat(16);
  const sent: [string, unknown[]][] = [["debugger.sendCommand", [{ tabId: 31 }, "Input.insertText", { text: LONG_PASS }]], ["debugger.sendCommand", [{ tabId: 31 }, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", code: "KeyV", modifiers: 2 }]]];
  await port.inputLock(async () => { for (const [op, args] of sent) await port.call(op, args); });
  assert.deepEqual(ops, sent, "the act's calls reach the bridge as they are");
  assert.deepEqual(model.stageCounts(), {}, "the stage never sees them");
  // The act itself, with the model's real input lock (the stage's) in its port.
  const w = new ActWorld({ password: LONG_PASS, username: "plainuser" });
  const ins: string[] = [], chords: unknown[] = [];
  w.onInput = (m, p) => { if (m === "Input.insertText") ins.push(p.text); if (m === "Input.dispatchKeyEvent" && (p.modifiers ?? 0) & 2) chords.push(p); };
  await w.act({ model: { ...w.model, inputLock: port.inputLock } }).signIn(LOCAL, { name: "staging" });
  assert.deepEqual(ins, [LONG_PASS], "the long password as one Input.insertText");
  assert.deepEqual(chords, [], "no key with Control (no Control+V)");
  assert.deepEqual(used, [], "the stage's clipboard got no call");
  assert.deepEqual(model.stageCounts(), {}, "the stage saw no call of the act");
});

test("check 1: a remote admission, then the readiness; the refusal names no credential, opens no window, and sends one end with no start", async () => {
  const w = new ActWorld();
  await assert.rejects(w.act().signIn({ scope: "web-1", admission: "remote" }, { name: "staging" }), refusal(ACT_TEXT.remote));
  w.notReady = "The agent browser is not ready: its extension is not connected.";
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(w.notReady));
  assert.equal(w.first("windows.create"), -1);
  assert.deepEqual(ends(w).map((e) => [e.result, e.id, e.name, e.origin]), [["remote", null, null, null], ["not_ready", null, null, null]]);
  assert.ok(w.events.every((e) => e.phase === "end"));
  assert.ok(w.logs.every((l) => l.includes("no credential")));
  assert.deepEqual(w.store.started, []);
  // AgentBrowser.signIns refuses only by check 1.
  assert.throws(() => w.act().signIns({ scope: "web-1", admission: "remote" }), refusal(ACT_TEXT.remote));
});

test("check 2: one text for no such name, a name whose host the scope's list does not cover, and an offer that waits; <name> as the scope pattern, JSON, or null", async () => {
  const w = new ActWorld();
  w.store.records.push({ v: 1, id: "c-0000000b", gen: 1, name: "offered", origin: ORIGIN, path: "/login", send_to: [ORIGIN], repos: null, by: "offer", approved: false });
  w.store.records.push({ v: 1, id: "c-0000000c", gen: 1, name: "other", origin: "https://other.example.org", path: "/login", send_to: ["https://other.example.org"], repos: null, by: "operator", approved: true });
  for (const name of ["missing", "offered", "other"]) await assert.rejects(w.act().signIn(LOCAL, { name }), refusal(ACT_TEXT.no_such_name.replace("<name>", name)), name);
  await assert.rejects(w.act().signIn(LOCAL, { name: "a b" }), refusal(ACT_TEXT.no_such_name.replace("<name>", "\"a b\"")));
  await assert.rejects(w.act().signIn(LOCAL, {}), refusal(ACT_TEXT.no_such_name.replace("<name>", "null")));
  await assert.rejects(w.act().signIn(LOCAL, { name: 5 }), refusal(ACT_TEXT.no_such_name.replace("<name>", "5")));
  assert.ok(ends(w).every((e) => e.result === "no_such_name" && e.id === null && e.name === null));
  assert.equal(w.first("windows.create"), -1);
});

test("check 3: a host of send_to that the scope's list does not cover", async () => {
  const w = new ActWorld();
  w.store.records[0].send_to = [ORIGIN, "https://auth.example.org"];
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal("Not allowed: auth.example.org is not on the allowlist"));
  assert.deepEqual([ends(w)[0].result, ends(w)[0].id], ["not_allowed", "c-0000000a"]);
});

test("checks 2 and 3: a name or a host that holds $&, $$, $` or $' comes back in the text as typed", async () => {
  const w = new ActWorld();
  const put = (text: string, mark: string, value: string) => text.split(mark).join(value);
  for (const name of ["a$&b", "a$$b", "a$`b", "a$'b"]) {
    await assert.rejects(w.act().signIn(LOCAL, { name }), refusal(put(ACT_TEXT.no_such_name, "<name>", JSON.stringify(name))), name);
  }
  w.store.records[0].send_to = [ORIGIN, "https://a$&b$$c.example.org"];
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(put(ACT_TEXT.not_allowed, "<host>", "a$&b$$c.example.org")));
});

test("checks 4 to 6: locked, a record that does not open, stopped, the hour's limit; each refusal is no act (no start, no count)", async () => {
  const w = new ActWorld();
  w.store.st = "locked";
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.locked));
  w.store.st = "open";
  w.store.open.set("c-0000000a", false);
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.cannot_open));
  w.store.open.delete("c-0000000a");
  for (const l of ["stopped", "hour_limit"] as const) {
    w.store.limits.set("c-0000000a", l);
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT[l]));
  }
  assert.deepEqual(ends(w).map((e) => e.result), ["locked", "cannot_open", "stopped", "hour_limit"]);
  assert.deepEqual(w.store.started, []);
  assert.equal(w.first("windows.create"), -1);
  for (const b of w.store.zeroed) assert.ok(b.every((x) => x === 0), "an opened record's buffers are zeros after a refusal too");
});

test("check 7: one act at a time; a request waits for the act before it at most its limit, then gets busy", async () => {
  const w = new ActWorld();
  w.submitTo = null; // the first act waits for its outcome (the limit of 1.5 s here)
  const act = w.act();
  const first = act.signIn(LOCAL, { name: "staging" });
  await new Promise((r) => setTimeout(r, 50));
  await assert.rejects(act.signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.busy));
  await assert.rejects(first, refusal(ACT_TEXT.timeout));
  assert.deepEqual(ends(w).map((e) => e.result), ["busy", "timeout"]);
});

test("the hello's features are a list: the act needs `act` in it (membership); a receiver with more features has it, one without gets no window", async () => {
  const more = new ActWorld();
  more.features = new Set(["later-feature", "act", "scopes"]);
  assert.equal((await more.act().signIn(LOCAL, { name: "staging" })).signedIn, true);
  const old = new ActWorld();
  old.features = new Set(["scopes"]);
  await assert.rejects(old.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.no_window));
  assert.equal(old.first("windows.create"), -1);
});

test("the act window: another private window, a receiver that cannot open one; no act_end without a window, and one after a late answer", async () => {
  const priv = new ActWorld();
  priv.windowCreate = () => ({ error: "another private window is open" });
  await assert.rejects(priv.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.private_window));
  assert.equal(priv.first("act_end"), -1);
  const no = new ActWorld();
  no.windowCreate = () => ({ error: "not allowed in incognito" });
  await assert.rejects(no.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.no_window));
  const late = new ActWorld();
  late.windowCreate = () => ({ error: "timeout" });
  await assert.rejects(late.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.no_window));
  assert.equal(late.log.filter((r) => r.what === "act_end").length, 1, "a window that may be open: act_end ends it");
  const notIncognito = new ActWorld();
  notIncognito.windowCreate = () => ({ id: 30, incognito: false, tabs: [{ id: 31 }] });
  await assert.rejects(notIncognito.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.no_window), "a window that is not incognito: no act there");
});

test("the window off the screen: no key while windows.get reports it on the screen; the act ends `window` and act_end closes it", async () => {
  const w = new ActWorld();
  w.movesOff = false;
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.window));
  assert.equal(w.keys().length, 0);
  assert.equal(w.first("navigate"), -1, "the page never loads on the screen");
  assert.ok(w.first("act_end") > 0);
});

test("a sign-in page that never loads (Page.navigate gets no answer) ends the act `timeout` within the load's wait; the clean end and act_end follow", { timeout: 10_000 }, async () => {
  const w = new ActWorld();
  w.stall = true;
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.timeout));
  assert.equal(w.keys().length, 0);
  assert.ok(w.first("act_end") > w.first("navigate"));
});

const ASCII_USER = "test-user-7k", ASCII_PASS = "Test-Pass-7k-not-a-secret", ASCII_EMAIL = "Canary.User@example.com";
const asciiWorld = (username = ASCII_USER, password = ASCII_PASS) => new ActWorld({ username, password });

test("form rules before the first key: another origin, two password fields, a GET form and a form to another place get no key and no act_rules; act_end follows", async () => {
  const cases: [string, (w: ActWorld) => void][] = [
    ["The sign-in page is on another origin than the stored sign-in names. The agent browser read the page http://evil.localhost:8080/login.", (w) => w.pages.set(`${ORIGIN}/login`, loginPage({ origin: "http://evil.localhost:8080", href: "http://evil.localhost:8080/login" }))],
    ["The page has more than one password field. The agent browser read the page http://login.localhost:8080/login.", (w) => w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email"), field(1, "password"), field(2, "password")] }))],
    ["The sign-in form sends to another place than the stored sign-in names. The agent browser read the page http://login.localhost:8080/login.", (w) => w.pages.set(`${ORIGIN}/login`, loginPage({ forms: [{ method: "get", action: `${ORIGIN}/login` }] }))],
    ["The sign-in form sends to another place than the stored sign-in names. The agent browser read the page http://login.localhost:8080/login.", (w) => w.pages.set(`${ORIGIN}/login`, loginPage({ forms: [{ method: "post", action: "http://evil.localhost:8080/steal" }] }))],
    ["There is no sign-in form that the agent browser can fill. The agent browser read the page http://login.localhost:8080/login.", (w) => w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [] }))],
  ];
  for (const [text, set] of cases) {
    const w = asciiWorld();
    set(w);
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(text), text);
    assert.equal(w.keys().length, 0, `${text}: no key`);
    assert.equal(w.first("act_rules"), -1, `${text}: no act_rules`);
    assert.ok(w.first("empty") > 0 && w.first("act_end") > w.first("empty"), `${text}: the clean end`);
  }
});

test("C11, what the agent sees: a refusal of the form rules names the page that they read (after a redirect, the final page) by its origin and path, never its query, its fragment or its user info; no log line and no event holds it", async () => {
  // The record's path redirects to a root page that loads its sign-in form into a same-origin frame.
  const frame = asciiWorld();
  frame.pages.set(`${ORIGIN}/login`, loginPage({ href: `${ORIGIN}/account/start?session=test-s-1&next=%2Fhome#frame-1`, fields: [], framePassword: true }));
  await assert.rejects(frame.act().signIn(LOCAL, { name: "staging" }), refusal("There is no sign-in form that the agent browser can fill. The agent browser read the page http://login.localhost:8080/account/start."));
  assert.deepEqual(ends(frame).map((e) => e.result), ["no_form"]);
  for (const t of [...frame.logs, ...frame.events.map((e) => JSON.stringify(e))]) assert.ok(!t.includes("/account/start") && !t.includes("test-s-1"), `no page in: ${t.slice(0, 120)}`);
  const other = asciiWorld();
  const withUserInfo = new URL("http://evil.localhost:8080/sign/in?x=test-q#test-f");
  withUserInfo.username = "test-u";
  withUserInfo.password = "test-p";
  other.pages.set(`${ORIGIN}/login`, loginPage({ origin: "http://evil.localhost:8080", href: withUserInfo.href }));
  await assert.rejects(other.act().signIn(LOCAL, { name: "staging" }), refusal("The sign-in page is on another origin than the stored sign-in names. The agent browser read the page http://evil.localhost:8080/sign/in."));
});

test("C11, what the agent sees: after the first step of a sign-in in two steps, a refusal of the form rules names the next page", async () => {
  const w = asciiWorld();
  w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email")], submit: null }));
  w.pages.set(`${ORIGIN}/step2`, loginPage({ href: `${ORIGIN}/step2#password`, fields: [field(0, "password"), field(1, "password")] }));
  w.submitTo = `${ORIGIN}/step2`;
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal("The page has more than one password field. The agent browser read the page http://login.localhost:8080/step2."));
});

/** The refusal's text of an act whose record's page is `o` (the first page of the form rules). */
async function firstPageText(username: string, o: Partial<FakePage>, password = ASCII_PASS): Promise<string> {
  const w = asciiWorld(username, password);
  w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [], ...o }));
  return w.act().signIn(LOCAL, { name: "staging" }).then(() => "signed in", (e: unknown) => (e as Error).message);
}
const NO_FORM_TEXT = "Not signed in: There is no sign-in form that the agent browser can fill.";
const OTHER_TEXT = "Not signed in: The sign-in page is on another origin than the stored sign-in names.";
const PAGE_AT = (page: string) => ` The agent browser read the page ${page}.`;

test("C11's `<page>`: a path of more than 200 characters is cut to its first 200 and ends in `...`; a page off http and https, or one whose origin and path hold the username or the password, gets the text's first sentence only", async () => {
  const at = (page: string) => `${NO_FORM_TEXT}${PAGE_AT(page)}`;
  const path200 = `/${"p".repeat(199)}`;
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}${path200}?q=1` }), at(`${ORIGIN}${path200}`), "a path of 200 characters stays whole");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}${path200}x/more?q=1` }), at(`${ORIGIN}${path200}...`), "a longer path: its first 200 characters, then ...");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/a$&b$'c$1` }), at(`${ORIGIN}/a$&b$'c$1`), "a $ of the path stays as it is");
  // The text ends after its first sentence.
  assert.equal(await firstPageText(ASCII_EMAIL, { href: `${ORIGIN}/u/${encodeURIComponent(ASCII_EMAIL)}/start` }), NO_FORM_TEXT, "the path holds the username, percent-encoded");
  assert.equal(await firstPageText(ASCII_EMAIL, { href: `${ORIGIN}/u/${ASCII_EMAIL}/start` }), NO_FORM_TEXT, "the path holds the username as the URL encodes it");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/r/${Buffer.from(ASCII_PASS).toString("base64url")}` }), NO_FORM_TEXT, "the path holds the password, base64url");
  for (const href of ["chrome-error://chromewebdata/", "about:blank", "data:text/html,test-page"]) assert.equal(await firstPageText(ASCII_USER, { href, origin: "null" }), OTHER_TEXT, href);
});

test("C11's `<page>` fails closed with no regard to case: after the first step of a sign-in in two steps, a next page whose path holds the username in another case, or in lowercase as a site gives an email, gets the text's first sentence only", async () => {
  const twoStep = async (username: string, path: string) => {
    const w = asciiWorld(username);
    w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email")], submit: null }));
    w.pages.set(`${ORIGIN}/step2`, loginPage({ href: `${ORIGIN}${path}`, fields: [field(0, "password"), field(1, "password")] }));
    w.submitTo = `${ORIGIN}/step2`;
    return w.act().signIn(LOCAL, { name: "staging" }).then(() => "signed in", (e: unknown) => (e as Error).message);
  };
  const FIELDS = "Not signed in: The page has more than one password field.";
  assert.equal(await twoStep(ASCII_EMAIL, "/step2"), `${FIELDS}${PAGE_AT(`${ORIGIN}/step2`)}`, "a next page with no value is named");
  assert.equal(await twoStep(ASCII_EMAIL, "/u/canary.user@example.com/password"), FIELDS, "the email in lowercase");
  assert.equal(await twoStep(ASCII_EMAIL, "/u/CANARY.USER%40EXAMPLE.COM/password"), FIELDS, "the email in uppercase, percent-encoded");
  assert.equal(await twoStep("canary-user-7k", "/u/Canary-User-7K/password"), FIELDS, "a username in another case");
});

test("C11's `<page>` fails closed on the decoded page: each path segment decoded with its `+` as it is, and a path with an escape that does not decode", async () => {
  assert.equal(await firstPageText("Test+User/7k", { href: `${ORIGIN}/u/Test+User%2F7k/start` }), NO_FORM_TEXT, "a + of the path stays a +, and an escaped / decodes");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/%zz/%74est-user-7k` }), NO_FORM_TEXT, "a bad escape before the value");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/a%/%74est-user-7k` }), NO_FORM_TEXT, "a lone % before the value");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/a%zz/start` }), NO_FORM_TEXT, "a bad escape and no value: the check cannot run");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}/%74est/start` }), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}/%74est/start`)}`, "a path whose escapes decode, with no value: named as the URL parser encodes it");
});

const NON_ASCII: [string, string, string][] = [
  ["a Greek username", "ΛΟΓΟΣ-7k", ASCII_PASS],
  ["a Turkish username", "İsmail-7k", ASCII_PASS],
  ["a username with ß", "test-straße-7k", ASCII_PASS],
  ["a username with an accented letter in NFD", "canary-u\u0308ser-7k", ASCII_PASS],
  ["a username with a control character", "test-user\u00077k", ASCII_PASS],
  ["a username with 0x1F", "test-user\x1f7k", ASCII_PASS],
  ["a username with 0x7F", "test-user\x7f7k", ASCII_PASS],
  ["a password with 0x7F", ASCII_USER, "Test-Pass-7k\x7fnot-a-secret"],
  ["a password outside ASCII", ASCII_USER, "Test-Päss-7k-not-a-secret"],
];
for (const [why, username, password] of NON_ASCII) {
  test(`C11's \`<page>\`: ${why} gives no page`, async () => {
    assert.equal(await firstPageText(username, { href: `${ORIGIN}/start` }, password), NO_FORM_TEXT);
    assert.equal(await firstPageText(username, { origin: "http://evil.localhost:8080", href: "http://evil.localhost:8080/start" }, password), OTHER_TEXT);
  });
}

test("C11's `<page>`: a username and a password with 0x20 and 0x7E, the ends of printable ASCII, give a page when the page holds neither", async () => {
  assert.equal(await firstPageText("test user~7k", { href: `${ORIGIN}/start` }, "~Test Pass 7k not a secret~"), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}/start`)}`);
  assert.equal(await firstPageText(" test-user-7k", { origin: "http://evil.localhost:8080", href: "http://evil.localhost:8080/start" }, "Test-Pass-7k-not-a-secret~"), `${OTHER_TEXT}${PAGE_AT("http://evil.localhost:8080/start")}`);
});

const lowerEmail = ASCII_EMAIL.toLowerCase(), upperEmail = ASCII_EMAIL.toUpperCase();
const hexRefs = (s: string) => [...s].map((c) => `&#x${c.charCodeAt(0).toString(16)};`).join("").replace(/#/g, "%23");
const ASCII_FORMS: [string, string][] = [
  ["the base64url of the email in lowercase", `/t/${Buffer.from(lowerEmail).toString("base64url")}/start`],
  ["the base64url of the email in uppercase", `/t/${Buffer.from(upperEmail).toString("base64url")}/start`],
  ["the hexadecimal references of the email in lowercase", `/t/${hexRefs(lowerEmail)}/start`],
  ["the hexadecimal references of the email in uppercase", `/t/${hexRefs(upperEmail)}/start`],
  ["the email in lowercase, percent-encoded", `/u/${encodeURIComponent(lowerEmail)}/start`],
  ["the email in uppercase, percent-encoded", `/u/${encodeURIComponent(upperEmail)}/start`],
];
for (const [why, path] of ASCII_FORMS) {
  test(`C11's \`<page>\` fails closed on an ASCII value's forms with no regard to case: ${why}`, async () => {
    assert.equal(await firstPageText(ASCII_EMAIL, { href: `${ORIGIN}${path}` }), NO_FORM_TEXT);
  });
}

const MIXED_EMAIL = "John.Smith@Example.COM", MIXED_EMAIL_DOMAIN_LOWER = "John.Smith@example.com";
const AT_PASS = "Test-Pass@Not-A-Secret-7K", AT_PASS_LOWER_AFTER = "Test-Pass@not-a-secret-7k";
const AFTER_AT_FORMS: [string, string, string, string][] = [
  ["the base64url of the username with its domain in lowercase", MIXED_EMAIL, ASCII_PASS, `/t/${Buffer.from(MIXED_EMAIL_DOMAIN_LOWER).toString("base64url")}/start`],
  ["the hexadecimal references of the username with its domain in lowercase", MIXED_EMAIL, ASCII_PASS, `/t/${hexRefs(MIXED_EMAIL_DOMAIN_LOWER)}/start`],
  ["the base64url of the password with the part after its `@` in lowercase", ASCII_USER, AT_PASS, `/t/${Buffer.from(AT_PASS_LOWER_AFTER).toString("base64url")}/start`],
  ["the base64url of a username with a quoted local part that holds an `@`, with the part after its last `@` in lowercase", '"Test@User-7k"@Example.COM', ASCII_PASS, `/t/${Buffer.from('"Test@User-7k"@example.com').toString("base64url")}/start`],
];
for (const [why, username, password, path] of AFTER_AT_FORMS) {
  test(`C11's \`<page>\` fails closed on a value with an \`@\`: ${why}; a page that holds no form is named`, async () => {
    assert.equal(await firstPageText(username, { href: `${ORIGIN}/start` }, password), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}/start`)}`);
    assert.equal(await firstPageText(username, { href: `${ORIGIN}${path}` }, password), NO_FORM_TEXT);
  });
}

const IVAN_HOST = new URL("http://ıvan-7k.localhost:8080/").origin;
const PAGE_FOLDS: [string, string, Partial<FakePage>, string][] = [
  ["a tr-TR site's ıvan for IVAN in the path", "IVAN-7k", { href: `${ORIGIN}/u/%C4%B1van-7k/start` }, NO_FORM_TEXT],
  ["a tr-TR site's ıvan for IVAN in the host (punycode)", "IVAN-7k", { origin: IVAN_HOST, href: `${IVAN_HOST}/login` }, OTHER_TEXT],
  ["a tr-TR site's İSMAİL for ismail", "ismail-7k", { href: `${ORIGIN}/u/%C4%B0SMA%C4%B0L-7K/start` }, NO_FORM_TEXT],
  ["a fullwidth username (NFKD)", ASCII_USER, { href: `${ORIGIN}/u/${encodeURIComponent("ｔｅｓｔ-ｕｓｅｒ-7k")}/start` }, NO_FORM_TEXT],
  ["a fullwidth letter and a combining mark after it (NFKD)", "test-user-e", { href: `${ORIGIN}/u/${encodeURIComponent("test-user-\uff45\u0301")}/start` }, NO_FORM_TEXT],
  ["a soft hyphen inside the value", ASCII_USER, { href: `${ORIGIN}/u/test-us%C2%ADer-7k/start` }, NO_FORM_TEXT],
  ["a zero-width joiner inside the value", ASCII_USER, { href: `${ORIGIN}/u/test-%E2%80%8Duser-7k/start` }, NO_FORM_TEXT],
  ["a combining mark after the value's last letter: the decoded page as it is", "test-user-e", { href: `${ORIGIN}/u/%74est-user-e%CC%81/start` }, NO_FORM_TEXT],
];
for (const [why, username, page, text] of PAGE_FOLDS) {
  test(`C11's \`<page>\` fails closed on the folded page: ${why}`, async () => {
    assert.equal(await firstPageText(username, page), text);
  });
}

test("C11's `<page>`: the cut keeps each escape of the encoded path whole", async () => {
  const path = (n: number) => `/${"p".repeat(n - 1)}`;
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}${path(199)}%C3%BCmore` }), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}${path(199)}...`)}`, "the cut at the escape's %");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}${path(198)}%C3%BCmore` }), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}${path(198)}...`)}`, "the cut in the escape");
  assert.equal(await firstPageText(ASCII_USER, { href: `${ORIGIN}${path(197)}%C3%BCmore` }), `${NO_FORM_TEXT}${PAGE_AT(`${ORIGIN}${path(197)}%C3...`)}`, "the cut after a whole escape");
});

test("the act's rules: a refused act_rules, an empty answer and a late one end the act with no key; act_end follows each", { timeout: 20_000 }, async () => {
  for (const answer of [{ error: "rules not held" }, { rules: [] }, { late: true }]) {
    const w = new ActWorld();
    w.rulesAnswer = () => answer;
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.rules), JSON.stringify(answer));
    assert.equal(w.keys().length, 0);
    assert.equal(w.first("fetchOn"), -1);
    assert.ok(w.first("act_end") > w.first("act_rules"), "act_end after a failed or late act_rules");
  }
});

test("form rule 6: an open WebSocket of the page to another host at the first key ends the act with no key; one to the site's own origin does not", async () => {
  const w = new ActWorld();
  const act = w.act();
  w.onInput = () => {};
  const orig = w.receiver.request;
  w.receiver.request = async (op, body, ms) => {
    if (op === "act_rules") w.cdpEvent("Network.webSocketCreated", { requestId: "ws1", url: "ws://tracker.localhost:8081/s" });
    return orig(op, body, ms);
  };
  await assert.rejects(act.signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.open_connection));
  assert.equal(w.keys().length, 0);
  const own = new ActWorld();
  const o2 = own.receiver.request;
  own.receiver.request = async (op, body, ms) => {
    if (op === "act_rules") { own.cdpEvent("Network.webSocketCreated", { requestId: "ws1", url: "ws://login.localhost:8080/live" }); own.cdpEvent("Network.webSocketCreated", { requestId: "ws2", url: "ws://tracker.localhost:8081/s" }); own.cdpEvent("Network.webSocketClosed", { requestId: "ws2" }); }
    return o2(op, body, ms);
  };
  assert.equal((await own.act().signIn(LOCAL, { name: "staging" })).signedIn, true, "the site's own socket, and a closed one, pass");
});

test("form rule 7, the type watch: a change of the password field's type stops the keys at once; the act ends `type_watch` and empties the inputs", async () => {
  const w = new ActWorld({ password: PASS_KEYS });
  let keysAfter = 0;
  w.onInput = (m, p) => {
    if (m !== "Input.dispatchKeyEvent" || p.type !== "keyDown" || w.focused !== 1) return;
    if (w.watchHit) keysAfter++;
    w.watchHit = true; // the page shows the field as text after the first key of the password
  };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.type_watch));
  assert.ok(w.watchInstalled && w.first("watch") < w.first("lock"), "the watch before the first key");
  assert.equal(keysAfter, 0, "no key after the change");
  assert.ok(w.first("empty") > 0);
});

test("the guard: a paused request whose URL holds the password fails, also a body off send_to; the site's own request continues; a paused request too large for the link fails; the end counts them", async () => {
  const w = new ActWorld();
  const b64u = Buffer.from(PASS_INSERT).toString("base64url");
  let once = false;
  w.onInput = (m) => {
    if (m !== "Input.insertText" || once) return;
    once = true;
    w.cdpEvent("Fetch.requestPaused", { requestId: "f1", networkId: "n1", request: { url: `http://tracker.localhost:8081/i.gif?d=${b64u}`, method: "GET" } });
    w.cdpEvent("Fetch.requestPaused", { requestId: "f2", networkId: "n2", request: { url: "http://tracker.localhost:8081/c", method: "POST", hasPostData: true } });
    w.cdpEvent("Fetch.requestPaused", { requestId: "f3", networkId: "n3", request: { url: `${ORIGIN}/login`, method: "POST", postData: `p=${encodeURIComponent(PASS_INSERT)}`, hasPostData: true } });
    w.emit({ t: "ev", ch: "bridge", ev: "bridge.tooLarge", of: "debugger.onEvent", method: "Fetch.requestPaused", tabId: 31, requestId: "f4" });
    // The block's own stops: a request that Chrome blocked for an extension (and one that the guard failed, not counted twice).
    w.cdpEvent("Network.loadingFailed", { requestId: "n9", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
    w.cdpEvent("Network.loadingFailed", { requestId: "n1", errorText: "net::ERR_BLOCKED_BY_CLIENT" });
  };
  await w.act().signIn(LOCAL, { name: "staging" });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(w.guardCalls.map((c) => [c.requestId, c.method]).sort(), [["f1", "Fetch.failRequest"], ["f2", "Fetch.failRequest"], ["f3", "Fetch.continueRequest"], ["f4", "Fetch.failRequest"]]);
  const e = ends(w)[0];
  assert.deepEqual([e.guarded, e.blocked], [3, 1]);
  noCanary(w);
});

test("the outcome: not accepted, a second factor, a host on no list, a timeout; the store gets each result", async () => {
  const cases: [string, string | null, (w: ActWorld) => void][] = [
    ["not_accepted", `${ORIGIN}/login?e=1`, (w) => w.pages.set(`${ORIGIN}/login?e=1`, loginPage({ href: `${ORIGIN}/login?e=1` }))],
    ["second_factor", `${ORIGIN}/2fa`, (w) => w.pages.set(`${ORIGIN}/2fa`, homePage({ href: `${ORIGIN}/2fa`, fields: [field(0, "text", { autocomplete: "one-time-code" })] }))],
    ["off_list", "http://elsewhere.localhost:9090/", () => {}],
    ["timeout", null, () => {}],
  ];
  for (const [result, to, set] of cases) {
    const w = new ActWorld();
    w.submitTo = to;
    set(w);
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT[result as keyof typeof ACT_TEXT]), result);
    assert.deepEqual(w.store.ended, [["c-0000000a", result]]);
    assert.equal(w.moved.length, 0, `${result}: no move`);
    assert.ok(w.first("act_end") > 0);
  }
});

test("the leak check: a localStorage value that holds the password ends the act `leak` with no move; a failed move ends it `move`", async () => {
  const w = new ActWorld();
  w.pages.set(`${ORIGIN}/home`, homePage({ local: { remember: Buffer.from(PASS_INSERT).toString("base64") } }));
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.leak));
  assert.equal(w.moved.length, 0);
  assert.ok(w.first("act_end") > 0);
  const c = new ActWorld();
  c.cookies = [{ ...c.cookies[0], value: encodeURIComponent(PASS_INSERT) }];
  await assert.rejects(c.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.leak), "a cookie value");
  const m = new ActWorld();
  m.moveOk = false;
  await assert.rejects(m.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.move));
  assert.ok(m.first("act_end") > m.first("move"));
  // A page on another origin at the end: its localStorage is not the credential origin's, so the move holds none.
  const other = new ActWorld();
  other.submitTo = "http://app.login.localhost:8080/";
  other.entries = ["login.localhost"];
  other.pages.set("http://app.login.localhost:8080/", homePage({ href: "http://app.login.localhost:8080/", origin: "http://app.login.localhost:8080", local: { other: "x" } }));
  await other.act().signIn(LOCAL, { name: "staging" });
  assert.deepEqual(other.moved[0].storage.local, {});
});

test("a two-step sign-in: the username, the submit, the next page's password field, then the password (rules 1 to 4 again); at most one step", async () => {
  const w = new ActWorld();
  w.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email")], submit: null }));
  w.pages.set(`${ORIGIN}/step2`, loginPage({ href: `${ORIGIN}/step2`, fields: [field(0, "password")] }));
  w.submitTo = `${ORIGIN}/step2`;
  // The first step's Enter goes to the second page; the second page's submit button to the signed-in page.
  w.onInput = (m, p) => { if (m === "Input.dispatchKeyEvent" && p.type === "keyUp" && p.key === "Enter") w.submitTo = `${ORIGIN}/home`; };
  assert.equal((await w.act().signIn(LOCAL, { name: "staging" })).signedIn, true);
  assert.ok(w.keys().length >= 2 && w.keys().every((k) => k.rules && k.outside && k.lock), "the rules before the first key of the first step too");
  assert.equal(w.log.filter((r) => r.what === "act_rules").length, 1, "one act_rules for both steps");
  assert.equal(w.log.filter((r) => r.what === "submit").length, 2, "two submits: the step's and the sign-in's");
  // At most one step: a second page with no password field again is no form.
  const two = new ActWorld();
  two.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email")], submit: null }));
  two.pages.set(`${ORIGIN}/step2`, loginPage({ href: `${ORIGIN}/step2`, fields: [field(0, "email")], submit: null }));
  two.submitTo = `${ORIGIN}/step2`;
  await assert.rejects(two.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.timeout), "no password field on the next page in the time");
});

test("review-124 B2 and B3: an act popup that opens before the last key ends the act `popup` with no key after the service learns of it; the act's own session and guard on the popup; its X window moves by its own marker; act_end follows", async () => {
  const w = new ActWorld();
  let keysAfter = 0, opened = false;
  w.onInput = (m, p) => {
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && !opened) { opened = true; w.openPopup(41, 40); return; }
    if (opened && (m === "Input.insertText" || (m === "Input.dispatchKeyEvent" && p.type !== "keyUp"))) keysAfter++;
  };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
  assert.equal(keysAfter, 0, "no key after the popup at the first click");
  assert.ok(w.hidden.has(41), "the popup is hidden from clients");
  const on41 = w.popupCalls.filter((c) => c.tab === 41).map((c) => c.method);
  for (const m of ["Network.enable", "Fetch.enable"]) assert.ok(on41.includes(m), `the popup's ${m}`);
  assert.ok(w.log.some((r) => r.what === "attach" && r.detail === 41), "the act's own session on the popup");
  await until(() => w.log.some((r) => r.what === "popupMoved" && r.detail === 40), "the popup's X window moves by its marker");
  assert.ok(w.first("act_end") > 0);
  assert.equal(ends(w)[0].result, "popup");
});

test("review-124 B2 and B3: a popup after the last key (at the submit): the act goes on, the guard covers the popup's requests that its session sees, its blocked requests count (N9); a popup's window that stays on the screen ends the act `window`", async () => {
  const w = new ActWorld();
  const b64u = Buffer.from(PASS_INSERT).toString("base64url");
  w.onInput = (m, p) => {
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && w.popupTabs.size === 0) {
      w.openPopup(41, 40);
      setTimeout(() => {
        w.emit({ t: "ev", ch: "bridge", ev: "debugger.onEvent", source: { tabId: 41 }, method: "Fetch.requestPaused", params: { requestId: "p1", networkId: "pn1", request: { url: `http://tracker.localhost:8081/p?d=${b64u}`, method: "GET" } } });
        w.emit({ t: "ev", ch: "bridge", ev: "debugger.onEvent", source: { tabId: 41 }, method: "Network.loadingFailed", params: { requestId: "pn9", errorText: "net::ERR_BLOCKED_BY_CLIENT" } });
      }, 5);
    }
  };
  assert.equal((await w.act().signIn(LOCAL, { name: "staging" })).signedIn, true);
  await until(() => w.popupCalls.some((c) => c.tab === 41 && c.method === "Fetch.failRequest"), "the guard fails the popup's request");
  const e = ends(w)[0];
  assert.ok(e.guarded >= 1 && e.blocked >= 1, `the popup's requests count: ${e.guarded} guarded, ${e.blocked} blocked`);
  const stay = new ActWorld();
  stay.movesPopups = false;
  stay.submitTo = null;
  stay.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && stay.popupTabs.size === 0) stay.openPopup(41, 40); };
  await assert.rejects(stay.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.window));
});

// Board ab-v16.97.15 (C11, the act window on the Mac; the Mac design note, 4.4 option f; the operator's answer on board
// item ab-58h): on the Mac the act window is a normal window with focused false and no place, on the screen for the act's
// seconds; the service moves no window.
test("board ab-v16.97.15: the act on the Mac's screen: windows.create gets focused false, incognito true and no place (no state, no bounds); the service gives the page no title marker, moves no window and reads no place; the act signs in, each key after the rules' confirmation under the input lock", async () => {
  const w = new ActWorld();
  const a = await w.act({ screen: macScreen() }).signIn(LOCAL, { name: "staging" });
  assert.deepEqual(a, { signedIn: true, name: "staging", origin: ORIGIN });
  const create = w.log.find((r) => r.what === "windows.create")!;
  assert.deepEqual(create.detail, [{ url: "about:blank", focused: false, incognito: true }, "web-1", "act"], "the same createData as on Linux: no state, no left, top, width or height");
  assert.deepEqual(Object.keys(create.detail[0]).sort(), ["focused", "incognito", "url"]);
  assert.ok(w.hidden.has(31), "the act tab is hidden from every client, as on Linux");
  for (const what of ["mark", "moveOff", "windows.get"]) assert.equal(w.first(what), -1, `no ${what} on the Mac`);
  const at = (what: string) => w.first(what);
  for (const [x, y] of [["windows.create", "attach"], ["attach", "navigate"], ["navigate", "read"], ["read", "act_rules"], ["act_rules", "fetchOn"], ["fetchOn", "watch"], ["watch", "lock"], ["lock", "submit"], ["fetchOff", "act_end"]] as const) {
    assert.ok(at(x) >= 0 && at(x) < at(y), `${x} before ${y}`);
  }
  assert.ok(w.keys().length > 0);
  for (const k of w.keys()) assert.ok(k.rules && k.lock && !k.outside, "each key after the rules' confirmation, under the input lock; the window stays on the screen");
  assert.deepEqual(ends(w).map((e) => e.result), ["signed_in"]);
  noCanary(w, [a]);
  // The screens: the Mac's moves nothing and has no size; actScreen gives the Mac's on the Mac, else the X screen, which
  // with no display ends the act `window` at once (Linux as before; today the Mac got this X screen: no act there).
  const mac = macScreen();
  assert.equal(mac.onScreen, true);
  assert.equal(mac.size(), null);
  assert.equal(await mac.moveOff("aw-act-0123456789abcdef"), 0);
  assert.equal(actScreen(true, { display: () => null, xdotool: null }).onScreen, true);
  const x = actScreen(false, { display: () => null, xdotool: null });
  assert.equal(x.onScreen, undefined);
  const nx = new ActWorld();
  await assert.rejects(nx.act({ screen: x }).signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.window));
  assert.equal(nx.keys().length, 0);
});

test("board ab-v16.97.15: on the Mac an act popup in a window of its own is on the screen too: after the last key the act goes on and signs in, with the popup's own session and guard and no move (on Linux that popup's window ends the act `window`); before the last key it ends the act `popup`", async () => {
  const w = new ActWorld();
  w.movesPopups = false;
  w.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && w.popupTabs.size === 0) w.openPopup(41, 40); };
  assert.equal((await w.act({ screen: macScreen() }).signIn(LOCAL, { name: "staging" })).signedIn, true);
  assert.ok(w.hidden.has(41), "the popup is hidden from clients");
  await until(() => w.popupCalls.some((c) => c.tab === 41 && c.method === "Fetch.enable"), "the act's guard on the popup");
  assert.equal(w.first("moveOff"), -1, "no move");
  assert.equal(w.first("popupMoved"), -1);
  assert.equal(w.log.filter((r) => r.what === "windows.get").length, 0, "no place read of the popup's window");
  assert.ok(!w.popupCalls.some((c) => c.tab === 41 && c.method === "Runtime.evaluate"), "no title marker in the popup");
  // A submit that goes nowhere (the outcome waits): on Linux the popup's window that stays on the screen ends the act
  // `window` (as before); on the Mac the act ends by its outcome, never `window`.
  const results: string[] = [];
  for (const screen of [undefined, macScreen()]) {
    const v = new ActWorld();
    v.movesPopups = false;
    v.submitTo = null;
    v.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && v.popupTabs.size === 0) v.openPopup(41, 40); };
    await v.act(screen ? { screen } : {}).signIn(LOCAL, { name: "staging" }).catch(() => null);
    results.push(ends(v)[0].result);
  }
  assert.equal(results[0], "window", "Linux: the popup's window that stays on the screen ends the act");
  assert.notEqual(results[1], "window", `the Mac: the popup's window is on the screen by design (${results[1]})`);
  // Before the last key: `popup`, as on Linux.
  const early = new ActWorld();
  let opened = false;
  early.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && !opened) { opened = true; early.openPopup(41, 40); } };
  await assert.rejects(early.act({ screen: macScreen() }).signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
});

test("board ab-v16.97.15: the service gives the sign-in act the screen of its system (actScreen with darwin): the Mac's screen on the Mac, the X screen on Linux", () => {
  const src = readFileSync(new URL("../src/service/service.ts", import.meta.url), "utf8");
  const at = src.indexOf("model.setSignIns(act = new SignInAct({");
  assert.ok(at > 0);
  const body = src.slice(at, src.indexOf("}));", at));
  assert.match(body, /screen: actScreen\(darwin, \{/, "the act's screen by the system");
  assert.ok(!body.includes("screen: xScreen("), "not the X screen on every system");
});

test("review-124 B4: an incognito tab whose opener is no tab of the act (the operator's private window) is no act popup: no attach, no move; a client's window with the same bounds as an act popup's never moves (the move is by the popup's own marker)", async () => {
  const w = new ActWorld();
  w.popupWindows.set(60, { bounds: { left: 10, top: 10, width: 400, height: 300 }, marker: null }); // a client's window, the popup's bounds
  w.onInput = (m, p) => {
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && w.popupTabs.size === 0) w.openPopup(51, 50, { opener: null });
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && !w.popupTabs.has(41)) w.openPopup(41, 40);
  };
  assert.equal((await w.act().signIn(LOCAL, { name: "staging" })).signedIn, true, "the operator's private window does not end the act");
  await until(() => w.log.some((r) => r.what === "popupMoved" && r.detail === 40), "the act popup's window moves");
  assert.ok(!w.log.some((r) => r.what === "attach" && r.detail === 51), "no attach of the operator's tab");
  assert.ok(!w.hidden.has(51), "the act takes no tab that is not its own (the model hides it by its incognito flag)");
  assert.ok(!w.log.some((r) => r.what === "popupMoved" && (r.detail === 50 || r.detail === 60)), "neither the operator's window nor the client's window moved");
  assert.equal(w.popupWindows.get(60)!.bounds.left, 10);
  assert.equal(w.popupWindows.get(50)!.bounds.left, 10);
});

test("review-124b F1: a popup's event during the type watch's read stops the next key: no key goes after the service learns of the popup", async () => {
  const w = new ActWorld({ password: PASS_KEYS });
  let hits = 0, opened = false, keysAfter = 0;
  w.onHit = () => { if (++hits === 2 && !opened) { opened = true; w.openPopup(41, 40); } };
  w.onInput = (m, p) => { if (opened && m === "Input.dispatchKeyEvent" && p.type !== "keyUp") keysAfter++; };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
  assert.ok(opened, "the popup came during a read of the type watch");
  assert.equal(keysAfter, 0, "no key after it");
});

test("review-124b F2: a popup known only by webNavigation.onCreatedNavigationTarget (an act tab as its source, no act openerTabId) ends the act `popup` before the next key, gets the act's attach and Fetch, and moves by its own marker", async () => {
  const w = new ActWorld();
  let opened = false, keysAfter = 0;
  w.onInput = (m, p) => {
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && !opened) {
      opened = true;
      w.popupTabs.set(41, { windowId: 40 });
      w.popupWindows.set(40, { bounds: { left: 10, top: 10, width: 400, height: 300 }, marker: null });
      // The receiver's order: the navigation target first (its opener by sourceTabId), then tabs.onCreated with the active tab as openerTabId.
      w.emit({ t: "ev", ch: "bridge", ev: "webNavigation.onCreatedNavigationTarget", details: { sourceTabId: 31, sourceFrameId: 0, tabId: 41, url: "about:blank" } });
      w.emit({ t: "ev", ch: "bridge", ev: "tabs.onCreated", tab: { id: 41, windowId: 40, incognito: true, openerTabId: 7, url: "" }, attached: false, held: false });
      return;
    }
    if (opened && (m === "Input.insertText" || (m === "Input.dispatchKeyEvent" && p.type !== "keyUp"))) keysAfter++;
  };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
  assert.equal(keysAfter, 0);
  assert.ok(w.log.some((r) => r.what === "attach" && r.detail === 41), "the act's own session on the popup");
  assert.ok(w.popupCalls.some((c) => c.tab === 41 && c.method === "Fetch.enable"), "the guard on the popup");
  await until(() => w.log.some((r) => r.what === "popupMoved" && r.detail === 40), "the popup's window moves by its marker");
});

test("review-124b F2: the added tab of an act popup's tabs.onReplaced is an act popup: the act ends `popup`, and the added tab gets the act's attach and Fetch and moves by its own marker", async () => {
  const w = new ActWorld();
  let opened = false;
  w.onInput = (m, p) => {
    if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && !opened) {
      opened = true;
      w.openPopup(41, 40);
      w.popupTabs.set(42, { windowId: 44 });
      w.popupWindows.set(44, { bounds: { left: 30, top: 30, width: 400, height: 300 }, marker: null });
      w.emit({ t: "ev", ch: "bridge", ev: "tabs.onReplaced", addedTabId: 42, removedTabId: 41 });
    }
  };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
  assert.ok(w.log.some((r) => r.what === "attach" && r.detail === 42), "the act's own session on the added tab");
  assert.ok(w.popupCalls.some((c) => c.tab === 42 && c.method === "Fetch.enable"), "the guard on the added tab");
  await until(() => w.log.some((r) => r.what === "popupMoved" && r.detail === 44), "the added tab's window moves by its marker");
});

test("review-124b note d: a popup whose attach the receiver refuses ends the act `popup`, also after the password's last key (fail closed)", async () => {
  const w = new ActWorld();
  w.refuseAttach.add(41);
  w.submitTo = null;
  w.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && w.popupTabs.size === 0) w.openPopup(41, 40); };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.popup));
  assert.ok(w.first("act_end") > 0);
});

test("review-124b note b: a popup whose windows.get fails is not taken for a closed one: its window is not confirmed off the screen, and the act ends `window`", async () => {
  const w = new ActWorld();
  w.failWindowGet.add(40);
  w.submitTo = null;
  w.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && w.popupTabs.size === 0) w.openPopup(41, 40); };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.window));
});

test("the daemon lead's point 2: the X move's title is a new random value for each act and each act popup, which the service sets (aw-act- and 8 random bytes in hex)", async () => {
  const markers: string[] = [];
  for (let i = 0; i < 2; i++) {
    const w = new ActWorld();
    w.onInput = (m, p) => { if (m === "Input.dispatchMouseEvent" && p.type === "mousePressed" && p.y >= 220 && w.popupTabs.size === 0) w.openPopup(41, 40); };
    await w.act().signIn(LOCAL, { name: "staging" });
    await until(() => w.log.some((r) => r.what === "popupMoved"), "the popup's move");
    markers.push(...new Set(w.log.filter((r) => r.what === "moveOff").map((r) => r.detail as string)));
  }
  assert.ok(markers.length >= 4, markers.join(" "));
  for (const m of markers) assert.match(m, /^aw-act-[0-9a-f]{16}$/);
  assert.equal(new Set(markers).size, markers.length, "each act's and each popup's title is its own");
});

test("review-124 B1 and N2: requests that wait in check 7's queue are checked again at their turn: act 1 stops the credential, and the requests behind it are refused `stopped` with no act; the same for the hour's limit and for a lock during the wait; their values open only at the turn", async () => {
  // The lockout guard: 2 failed results in a row before; act 1 is not accepted (the third), so it stops the credential.
  const w = new ActWorld();
  w.store.fails.set("c-0000000a", 2);
  w.submitTo = `${ORIGIN}/login?e=1`;
  w.pages.set(`${ORIGIN}/login?e=1`, loginPage({ href: `${ORIGIN}/login?e=1` }));
  let held = -1;
  w.onInput = () => { if (held < 0) held = w.store.zeroed.filter((b) => b.some((x) => x !== 0)).length; };
  const act = w.act({ limits: { busyMs: 10_000, outcomeMs: 1500, settleMs: 40, receiverMs: 300, queueMs: 200, popupMs: 300 } });
  const all = await Promise.allSettled([act.signIn(LOCAL, { name: "staging" }), act.signIn(LOCAL, { name: "staging" }), act.signIn(LOCAL, { name: "staging" })]);
  assert.deepEqual(all.map((x) => x.status === "rejected" ? (x.reason as ActRefusal).result : "ok"), ["not_accepted", "stopped", "stopped"]);
  assert.deepEqual(w.store.started, ["c-0000000a"], "one act");
  assert.equal(w.events.filter((e) => e.phase === "start").length, 1);
  assert.equal(held, 2, "while act 1 typed, only its two buffers held values: the waiting requests' values were not open");
  // The hour's limit: one act left in the hour; the requests behind it are refused `hour_limit`.
  const h = new ActWorld();
  h.store.hourLimit = 1;
  const ha = h.act({ limits: { busyMs: 10_000, outcomeMs: 1500, settleMs: 40, receiverMs: 300, queueMs: 200, popupMs: 300 } });
  const hr = await Promise.allSettled([ha.signIn(LOCAL, { name: "staging" }), ha.signIn(LOCAL, { name: "staging" }), ha.signIn(LOCAL, { name: "staging" })]);
  assert.deepEqual(hr.map((x) => x.status === "rejected" ? (x.reason as ActRefusal).result : "ok"), ["ok", "hour_limit", "hour_limit"]);
  // A lock during the wait: the request behind gets `locked`.
  const l = new ActWorld();
  l.onInput = () => { l.store.st = "locked"; };
  const la = l.act({ limits: { busyMs: 10_000, outcomeMs: 1500, settleMs: 40, receiverMs: 300, queueMs: 200, popupMs: 300 } });
  const lr = await Promise.allSettled([la.signIn(LOCAL, { name: "staging" }), la.signIn(LOCAL, { name: "staging" })]);
  assert.equal(lr[1].status === "rejected" ? (lr[1].reason as ActRefusal).result : "ok", "locked");
  assert.deepEqual(l.store.started, ["c-0000000a"]);
  for (const b of [...w.store.zeroed, ...l.store.zeroed]) assert.ok(b.every((x) => x === 0), "every buffer is zeros at the end");
});

test("review-124 N3: a failed act_end is sent once more after 500 ms; two failures are logged", async () => {
  const w = new ActWorld();
  const orig = w.receiver.request;
  let ends2 = 0;
  w.receiver.request = async (op, body, ms) => { if (op === "act_end" && ++ends2 === 1) throw new Error("act not closed"); return orig(op, body, ms); };
  await w.act().signIn(LOCAL, { name: "staging" });
  assert.equal(w.log.filter((r) => r.what === "act_end").length, 1, "the second act_end reached the receiver");
  assert.equal(ends2, 2);
  const x = new ActWorld();
  const xo = x.receiver.request;
  x.receiver.request = async (op, body, ms) => { if (op === "act_end") throw new Error("act not closed"); return xo(op, body, ms); };
  await x.act().signIn(LOCAL, { name: "staging" }).catch(() => {});
  assert.ok(x.logs.some((l) => /act_end failed twice/.test(l)));
});

test("a lost act tab (its session detached) ends the act `lost`; a link that went down ends it with the readiness's text", async () => {
  const w = new ActWorld();
  w.submitTo = null;
  w.onInput = (m) => { if (m === "Input.insertText") setTimeout(() => w.emit({ t: "ev", ch: "bridge", ev: "debugger.onDetach", source: { tabId: 31 }, reason: "target_closed" }), 10); };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.lost));
  const d = new ActWorld();
  d.submitTo = null;
  d.onInput = (m) => { if (m === "Input.insertText") setTimeout(() => { d.notReady = "The agent browser is not ready: its extension is not connected."; d.emit({ t: "ev", ch: "bridge", ev: "debugger.onDetach", source: { tabId: 31 }, reason: "target_closed" }); }, 10); };
  await assert.rejects(d.act().signIn(LOCAL, { name: "staging" }), refusal("The agent browser is not ready: its extension is not connected."));
  assert.deepEqual([ends(d)[0].result, ends(d)[0].id, ends(d)[0].act], ["not_ready", "c-0000000a", d.events[0].act], "an act that started names its credential at its end");
});

test("C11's table: an act tab that goes during the first load, or during a two-step's wait for its next page, ends the act `lost`, not `timeout`; the lockout guard counts nothing", async () => {
  const gone = (w: ActWorld) => w.emit({ t: "ev", ch: "bridge", ev: "debugger.onDetach", source: { tabId: 31 }, reason: "target_closed" });
  const load = new ActWorld();
  load.stall = true;
  load.onRec = (what) => { if (what === "navigate") { load.onRec = () => {}; setTimeout(() => gone(load), 10); } };
  const step = new ActWorld();
  step.pages.set(`${ORIGIN}/login`, loginPage({ fields: [field(0, "email")], submit: null }));
  step.submitTo = null;
  step.onInput = (m, p) => { if (m === "Input.dispatchKeyEvent" && p.type === "keyUp" && p.key === "Enter") setTimeout(() => gone(step), 10); };
  for (const [w, at] of [[load, "the first load"], [step, "the two-step's wait"]] as const) {
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.lost), at);
    assert.deepEqual(w.store.ended, [["c-0000000a", "lost"]], at);
    assert.equal(w.store.fails.get("c-0000000a") ?? 0, 0, `${at}: the lockout guard counts nothing`);
  }
});

test("C11's table: an act tab that is gone while the act moves its window off the screen (its session ended, it closed or it was replaced) ends the act `lost`, not `window`, with no navigation; the lockout guard counts nothing", async () => {
  const gone: [string, Record<string, unknown>][] = [
    ["its session ended", { ev: "debugger.onDetach", source: { tabId: 31 }, reason: "target_closed" }],
    ["it closed", { ev: "tabs.onRemoved", tabId: 31 }],
    ["it was replaced", { ev: "tabs.onReplaced", removedTabId: 31, addedTabId: 32 }],
  ];
  for (const [what, ev] of gone) {
    const w = new ActWorld();
    w.movesOff = false;
    w.onRec = (rec) => { if (rec === "moveOff") { w.onRec = () => {}; w.emit({ t: "ev", ch: "bridge", ...ev }); } };
    await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.lost), what);
    assert.deepEqual(w.store.ended, [["c-0000000a", "lost"]], what);
    assert.equal(w.store.fails.get("c-0000000a") ?? 0, 0, `${what}: the lockout guard counts nothing`);
    assert.equal(w.first("navigate"), -1, `${what}: no navigation`);
  }
});

test("a link change in the middle of a password typed key by key: no key and no other op goes on the new link, and the act ends `lost`", async () => {
  const w = new ActWorld({ password: PASS_KEYS });
  let keys = 0;
  w.onInput = (m, p) => { if (m === "Input.dispatchKeyEvent" && p.type === "keyDown" && typeof p.text === "string" && w.focused === 1 && ++keys === 2) w.link = 2; };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), refusal(ACT_TEXT.lost));
  assert.equal(keys, 2, "two keys of the password went on the first link");
  assert.equal(w.typed.get(1), PASS_KEYS.slice(0, 2));
  assert.deepEqual(w.ops.filter((o) => o.link !== 1).map((o) => `${o.op} ${o.args[1] ?? ""}`), [], "no op on the new link");
});

test("C11: an act that a link end stops gives `not_ready` with the readiness's text of the moment that it ended, also when the link is ready again before its answer (act_end's second try waits 500 ms)", async () => {
  const NOT_READY = "The agent browser is not ready: its extension is not connected.";
  const w = new ActWorld();
  w.onRec = (what) => { if (what === "navigate") { w.onRec = () => {}; w.link = 2; w.notReady = NOT_READY; } };
  const orig = w.receiver.request;
  let ends2 = 0;
  w.receiver.request = async (op, body, ms) => { if (op === "act_end" && ++ends2 === 1) { w.notReady = null; throw new Error("not connected"); } return orig(op, body, ms); };
  await assert.rejects(w.act().signIn(LOCAL, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "not_ready" && e.message === `Not signed in: ${NOT_READY}`);
  assert.equal(ends2, 2, "act_end went once more, on the new link that was ready again");
  assert.equal(ends(w)[0].result, "not_ready");
});

// C11, one Chrome for each profile: Chrome gives tab ids again after a restart, so an act stays on the model's link of its
// act window's windows.create.
test("a link change at any step that sends to the act tab (the window, its session, the move, the page, the act's rules, the guard, the type watch, the fill, the submit, the clean end) ends the act `lost` with the lost act tab's text, or `not_ready` with the readiness's text while the link is down, never `timeout`; no op goes on the new link, whose Chrome answers for the act tab's id and opens a popup of it, and only act_end reaches its receiver; a change before the window opens moves the whole act to the new link", { timeout: 60_000 }, async () => {
  const RECEIVER = new Set(["act_rules", "act_cookies", "move", "act_end"]);
  const NOT_READY = "The agent browser is not ready: its extension is not connected.";
  const steps: [string, "lost" | "not_ready" | "signed_in"][] = [
    ["windows.create", "lost"], ["attach", "lost"], ["mark", "lost"], ["moveOff", "lost"], ["windows.get", "lost"], ["navigate", "lost"], ["navigate", "not_ready"],
    ["read", "lost"], ["act_rules", "lost"], ["fetchOn", "lost"], ["watch", "lost"], ["lock", "lost"], ["Input.dispatchMouseEvent", "lost"], ["Input.insertText", "lost"],
    ["submit", "lost"], ["empty", "lost"], ["act_cookies", "lost"], ["move", "signed_in"], ["resetHistory", "signed_in"],
  ];
  for (const [at, result] of steps) {
    const w = new ActWorld();
    w.onRec = (what) => {
      if (what !== at) return;
      w.onRec = () => {};
      w.link = 2;
      if (result === "not_ready") w.notReady = NOT_READY;
      // The new Chrome's events of a tab with the act tab's id: a paused request, and a popup of it.
      w.cdpEvent("Fetch.requestPaused", { requestId: "new-1", request: { url: `${ORIGIN}/x`, method: "GET" } });
      w.emit({ t: "ev", ch: "bridge", ev: "tabs.onCreated", tab: { id: 41, windowId: 40, incognito: true, openerTabId: 31, url: "" } });
    };
    const p = w.act().signIn(LOCAL, { name: "staging" });
    if (result === "signed_in") assert.deepEqual(await p, { signedIn: true, name: "staging", origin: ORIGIN }, at);
    else await assert.rejects(p, refusal(result === "lost" ? ACT_TEXT.lost : NOT_READY), at);
    assert.deepEqual(w.ops.filter((o) => o.link !== 1).map((o) => o.op), [], `${at}: no op on the new link`);
    assert.deepEqual(w.log.filter((r) => r.link !== 1 && r.what === "moveOff").length, 0, `${at}: no X move after the change`);
    assert.deepEqual(w.log.filter((r) => r.link !== 1 && RECEIVER.has(r.what)).map((r) => r.what), ["act_end"], `${at}: the new link's receiver`);
    assert.deepEqual(w.store.ended, [["c-0000000a", result]], at);
    assert.equal(ends(w)[0].result, result, at);
  }
  const lock = new WindowLock();
  const w = new ActWorld();
  const held = await lock.act(1000);
  const p = w.act({ lock }).signIn(LOCAL, { name: "staging" });
  await new Promise((r) => setTimeout(r, 20));
  w.link = 2;
  held!();
  assert.deepEqual(await p, { signedIn: true, name: "staging", origin: ORIGIN }, "a change in check 7's wait");
  assert.ok(w.ops.length > 0 && w.ops.every((o) => o.link === 2), "the act ran on the new link");
});

test("the rate of the refusal ends: 12 refusals of one scope at once send 10 ends; each still gets its answer and its log line; another scope's go", async () => {
  const w = new ActWorld();
  let t = Date.parse("2026-11-12T10:00:00Z");
  const act = w.act({ now: () => t });
  for (let i = 0; i < 12; i++) await assert.rejects(act.signIn(LOCAL, { name: "missing" }));
  await assert.rejects(act.signIn({ scope: "web-2", admission: "local" }, { name: "missing" }));
  assert.equal(ends(w).filter((e) => e.scope === "web-1").length, 10);
  assert.equal(ends(w).filter((e) => e.scope === "web-2").length, 1);
  assert.equal(w.logs.filter((l) => l.startsWith("sign-in: act ")).length, 13);
  t += 60_000;
  await assert.rejects(act.signIn(LOCAL, { name: "missing" }));
  assert.equal(ends(w).at(-1).dropped, 2, "the next end carries the count of the ends that did not go");
});

test("AgentBrowser.signIns: the store's state and the approved names and origins that the scope's list covers (send_to too); names no value", () => {
  const w = new ActWorld();
  w.store.records.push({ v: 1, id: "c-0000000c", gen: 1, name: "other", origin: "https://other.example.org", path: "/login", send_to: ["https://other.example.org"], repos: null, by: "operator", approved: true });
  w.store.records.push({ v: 1, id: "c-0000000d", gen: 1, name: "wide", origin: ORIGIN, path: "/login", send_to: [ORIGIN, "https://auth.example.org"], repos: null, by: "operator", approved: true });
  w.store.records.push({ v: 1, id: "c-0000000e", gen: 1, name: "offered", origin: ORIGIN, path: "/login", send_to: [ORIGIN], repos: null, by: "offer", approved: false });
  // C12's feature sign_ins_paths: each item also gives its path, send_to and the mark of type_secret (no value).
  assert.deepEqual(w.act().signIns(LOCAL), { state: "open", signIns: [{ name: "staging", origin: ORIGIN, path: "/login", send_to: [ORIGIN], agent_typing: false }] });
  w.store.records.push({ v: 1, id: "c-0000000f", gen: 1, name: "typed", origin: ORIGIN, path: "/in", send_to: [ORIGIN], repos: null, by: "operator", approved: true, agent_typing: true });
  assert.deepEqual(w.act().signIns(LOCAL).signIns.map((x) => [x.name, x.path, x.agent_typing]), [["staging", "/login", false], ["typed", "/in", true]]);
  w.store.st = "locked";
  assert.equal(w.act().signIns(LOCAL).state, "locked");
  assert.equal(w.events.length, 0, "it sends no sign_in event");
  assert.ok(!JSON.stringify(w.act().signIns(LOCAL)).includes(USER));
});

test("board ab-v16.97.22: actWindow gets the act window's id once, after its tab is hidden and before the page's navigation", async () => {
  const w = new ActWorld();
  const got: { id: number; hidden: boolean; navigated: boolean }[] = [];
  await w.act({ actWindow: (id) => got.push({ id, hidden: w.hidden.has(31), navigated: w.first("navigate") >= 0 }) }).signIn(LOCAL, { name: "staging" });
  assert.deepEqual(got, [{ id: 30, hidden: true, navigated: false }]);
});
