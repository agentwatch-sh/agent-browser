// The operator's view of an agent's tab, the service's part: C12, "The operator's view of an agent's tab" (the feature
// `tab_view`, the ops `tab_view` and `tab_input`, the events `tab_frame` and `tab_view_end`), with a fake port in place of
// the model (test/relay-tab-view.test.ts runs the model's side) and the real control door for the wire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ViewSink } from "../src/relay/model.ts";
import { checkRequest, ControlDoor, ERR, eventFeature, TAB_VIEW_FEATURE, VIEW_EVENTS, VIEW_OPS, type Admit, type Answer, type Req } from "../src/service/control.ts";
import { FAKE_FEATURES } from "../src/service/fake.ts";
import { serviceFeatures } from "../src/service/main.ts";
import { Stage1a, startService } from "../src/service/service.ts";
import type { Clock } from "../src/service/stage1c.ts";
import { FRAME_MAX_BYTES, FRAME_MIN_MS, inputCall, VIEW_ERR, viewNoSite, viewPickOne, ViewPart, type ViewPort } from "../src/service/view.ts";
import { DAEMON_HELLO, daemonClient, sleep } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const OP = { kind: "operator", user: "operator1", via: "web" } as const;
const BY_DAEMON = { kind: "daemon", user: "agentwatch", via: "daemon" } as const;
let n = 0;
const req = (op: string, fields: Record<string, unknown> = {}, by: Record<string, string> = OP): Req => ({ t: "req", id: `r${++n}`, op, by: { ...by } as Req["by"], ...fields });
const session = (scope: string, pid: number) => ({ scope, repo: null, roots: [{ pid, start: 6000 }], cgroup: null, lifetime_id: null, mcp_token: null });
const SESSIONS = req("set_sessions", { sessions: [session("md-lead", 3100), session("md-worker", 3200)], remote: [], box: { hosts: [], cookie_names: [] } }, BY_DAEMON);
const NOW = 1796064000500;
const TAB = "ABCDEF0123456789ABCDEF0123456789";
const JPEG = Buffer.from("jpeg bytes").toString("base64");

function fakeClock(start: number) {
  let now = start, next = 0;
  const timers = new Map<number, { at: number; f: () => void }>();
  const clock: Clock = {
    now: () => now,
    setTimeout: (f, ms) => { timers.set(++next, { at: now + ms, f }); return next; },
    clearTimeout: (h) => { timers.delete(h as number); },
  };
  const to = (t: number) => { now = t; for (const [id, x] of [...timers]) if (x.at <= now) { timers.delete(id); x.f(); } };
  return { clock, to, timers };
}

type Sent = { method: string; params: Record<string, unknown> };
function fakePort(o: { tabs?: Record<string, number>; hosts?: Record<string, string>; notReady?: string | null; startFails?: boolean; inputOk?: boolean | "never" } = {}) {
  const tabs = o.tabs ?? { [TAB]: 11 };
  const hosts = o.hosts ?? {};
  const p = {
    notReady: o.notReady ?? null as string | null, startFails: o.startFails ?? false, inputOk: o.inputOk ?? true as boolean | "never",
    sinks: new Map<number, ViewSink>(), stops: [] as number[], sent: [] as Sent[],
  };
  const port: ViewPort = {
    notReady: () => p.notReady,
    tab: (_scope, id) => tabs[id] ?? null,
    pick: async (_scope, site) => {
      const all = Object.entries(tabs);
      if (all.length === 1) return { id: all[0][1], tab: all[0][0] };
      const hit = all.filter(([t]) => hosts[t] === site || hosts[t]?.endsWith(`.${site}`));
      return hit.length === 1 ? { id: hit[0][1], tab: hit[0][0] } : { matches: hit.length };
    },
    start: async (tabId, sink) => { if (p.startFails) throw new Error("refused"); p.sinks.set(tabId, sink); },
    stop: (tabId, sink) => { if (p.sinks.get(tabId) === sink) p.sinks.delete(tabId); p.stops.push(tabId); },
    input: (_tabId, method, params) => { p.sent.push({ method, params }); return p.inputOk === "never" ? new Promise<boolean>(() => {}) : Promise.resolve(p.inputOk); },
  };
  return { p, port };
}

function viewed(o: Parameters<typeof fakePort>[0] & { daemon?: boolean; remote?: (scope: string) => boolean } = {}, start = NOW) {
  const c = fakeClock(start), logs: string[] = [], events: Record<string, any>[] = [];
  const f = fakePort(o);
  const ids = ["00000001", "00000002", "00000003"];
  const part = new ViewPart({ port: () => f.port, live: (scope) => state.liveScope(scope), log: (l) => logs.push(l), clock: c.clock, newId: () => ids.shift() ?? "0000ffff", inputWaitMs: 40, ...(o.remote ? { remote: o.remote } : {}) });
  const state: Stage1a = new Stage1a({ agentDoor: { url: (x) => x, state: () => ({ form: "pidfd" }) }, parts: [part] });
  state.attach((ev) => { events.push(ev); });
  state.handle(SESSIONS);
  if (o.daemon !== false) state.onHello(() => {}, { features: [TAB_VIEW_FEATURE], closed: new Promise<void>(() => {}) });
  const start1 = (fields: Record<string, unknown> = {}) => state.handle(req("tab_view", { scope: "md-lead", tab: TAB, mode: "start", limit_ms: 60_000, ...fields })) as Answer;
  const stop1 = (fields: Record<string, unknown> = {}) => state.handle(req("tab_view", { scope: "md-lead", tab: TAB, mode: "stop", ...fields })) as Answer;
  const seqNow = () => Math.max(1, events.filter((e) => e.ev === "tab_frame").length);
  const input = (view: string, event: unknown, seq: number = seqNow()) => state.handle(req("tab_input", { view, seq, event })) as Promise<Answer>;
  const sink = (tabId = 11) => f.p.sinks.get(tabId)!;
  const frame = (data = JPEG, w = 1280, h = 720) => sink().frame({ data, w, h });
  const nextFrame = () => { c.to(c.clock.now() + FRAME_MIN_MS); frame(); };
  const ends = () => events.filter((e) => e.ev === "tab_view_end");
  return { c, logs, events, state, part, ...f, start1, stop1, input, sink, frame, nextFrame, ends };
}

// ------------------------------------------------------------------ the shape step and the kinds

test("the shape step: the fields of tab_view and tab_input, limit_ms only with start, the forms of event; operator kind only; the op needs the part", () => {
  const has = () => true;
  const check = (op: string, fields: Record<string, unknown>, by?: Record<string, string>) => checkRequest(req(op, fields, by), has);
  assert.deepEqual(VIEW_OPS.tab_view, { fields: ["scope", "mode"], kinds: ["operator"] });
  assert.deepEqual(VIEW_OPS.tab_input, { fields: ["view", "seq", "event"], kinds: ["operator"] });
  const start = { scope: "md-lead", tab: TAB, mode: "start", limit_ms: 1000 };
  assert.equal(check("tab_view", start), null);
  assert.equal(check("tab_view", { scope: "md-lead", tab: TAB, mode: "stop" }), null);
  for (const bad of [{ scope: "box1/web-9" }, { scope: "-x" }, { scope: 5 }, { tab: "" }, { tab: "a b" }, { tab: "x".repeat(65) }, { tab: 7 }, { mode: "pause" }, { mode: 1 },
    { limit_ms: 0 }, { limit_ms: -5 }, { limit_ms: 1.5 }, { limit_ms: "1000" }, { limit_ms: null }, { limit_ms: 2 ** 53 }]) {
    assert.equal(check("tab_view", { ...start, ...bad }), ERR.bad, JSON.stringify(bad));
  }
  assert.equal(check("tab_view", { scope: "md-lead", tab: TAB, mode: "start" }), ERR.bad, "start with no limit_ms");
  assert.equal(check("tab_view", { scope: "md-lead", tab: TAB, mode: "stop", limit_ms: 1000 }), ERR.bad, "stop with limit_ms");
  for (const missing of ["scope", "tab", "mode"]) { const f: Record<string, unknown> = { ...start }; delete f[missing]; assert.equal(check("tab_view", f), ERR.bad, `no ${missing}`); }
  assert.equal(check("tab_view", { ...start, limit_ms: 600_001 }), null, "the limit's own refusal comes later, with its text");
  for (const by of [{ kind: "token", user: "a", via: "cli" }, { kind: "daemon", user: "a", via: "daemon" }]) {
    assert.equal(check("tab_view", start, by), ERR.notOperator, by.kind);
    assert.equal(check("tab_input", { view: "v-0000abcd", seq: 1, event: { kind: "mouse", type: "move", x: 1, y: 2 } }, by), ERR.notOperator, by.kind);
  }
  assert.equal(check("tab_view", { ...start, scope: 5 }, { kind: "token", user: "a", via: "cli" }), ERR.bad, "the shape comes before the kind");
  assert.equal(checkRequest(req("tab_view", start), () => false), ERR.unsupported, "a service with no part has no op");
  const ev = (event: unknown, view: unknown = "v-0000abcd") => check("tab_input", { view, seq: 1, event });
  const good: unknown[] = [
    { kind: "mouse", type: "move", x: 0, y: 1.5 }, { kind: "mouse", type: "down", x: 1, y: 2, button: "left" }, { kind: "mouse", type: "up", x: 1, y: 2, button: "right" },
    { kind: "mouse", type: "wheel", x: 1, y: 2, dx: -2000, dy: 2000 }, { kind: "key", type: "down", key: "Enter" }, { kind: "key", type: "up", key: "a" }, { kind: "key", type: "down", key: "é" },
    { kind: "key", type: "down", key: "\u{1F600}" }, { kind: "key", type: "text", text: "x" }, { kind: "key", type: "text", text: "y".repeat(64) },
  ];
  for (const e of good) assert.equal(ev(e), null, JSON.stringify(e));
  const bad: unknown[] = [
    null, "x", [], {}, { kind: "mouse" }, { kind: "mouse", type: "move", x: 1 }, { kind: "mouse", type: "move", x: "1", y: 2 }, { kind: "mouse", type: "move", x: 1, y: 2, extra: 1 },
    { kind: "mouse", type: "down", x: 1, y: 2 }, { kind: "mouse", type: "down", x: 1, y: 2, button: "back" }, { kind: "mouse", type: "click", x: 1, y: 2 },
    { kind: "mouse", type: "wheel", x: 1, y: 2, dx: 2001, dy: 0 }, { kind: "mouse", type: "wheel", x: 1, y: 2, dx: 0 }, { kind: "mouse", type: "move", x: null, y: 2 },
    { kind: "key", type: "down", key: "ab" }, { kind: "key", type: "down", key: "" }, { kind: "key", type: "down", key: "F5" }, { kind: "key", type: "down", key: "enter" },
    { kind: "key", type: "down", key: "a", modifiers: 2 }, { kind: "key", type: "text", text: "" }, { kind: "key", type: "text", text: "z".repeat(65) }, { kind: "key", type: "text" },
    { kind: "key", type: "press", key: "a" }, { kind: "nav", url: "https://example.com" }, { kind: "mouse", type: "move", x: 1, y: 2, url: "x" },
  ];
  for (const e of bad) assert.equal(ev(e), ERR.bad, JSON.stringify(e));
  for (const v of ["v-0000ABCD", "v-0000abc", "v-0000abcde", "0000abcd", 5, null]) assert.equal(ev(good[0], v), ERR.bad, `view ${String(v)}`);
});

// ------------------------------------------------------------------ the checks after the kind, in order

test("tab_view start: the answer comes at once with the view and until_ms; each refusal has its text, in C12's order", () => {
  const v = viewed();
  const a = v.start1();
  assert.deepEqual(a, { data: { view: "v-00000001", until_ms: NOW + 60_000 } });
  assert.equal(v.logs.length, 1);
  assert.deepEqual(v.start1(), { error: VIEW_ERR.has }, "a second view of the same tab");
  assert.deepEqual(v.start1({ scope: "nobody" }), { error: ERR.noSession });
  assert.deepEqual(v.start1({ scope: "nobody", limit_ms: 600_001 }), { error: ERR.noSession }, "the scope first");
  assert.deepEqual(v.start1({ limit_ms: 600_001 }), { error: VIEW_ERR.long }, "the limit before the tab checks");
  assert.deepEqual(v.start1({ limit_ms: 600_000, tab: "NOSUCHTAB" }), { error: VIEW_ERR.notTab });
  v.p.notReady = "down";
  assert.deepEqual(v.start1({ tab: "NOSUCHTAB" }), { error: VIEW_ERR.notReady }, "the link before the tab");
  v.p.notReady = null;
  assert.deepEqual(v.start1({ limit_ms: 600_000, scope: "md-worker", tab: TAB }), { data: { view: "v-00000002", until_ms: NOW + 600_000 } }, "10 minutes is the limit; the same tab id in another scope");
  assert.deepEqual(v.start1({ scope: "md-lead", tab: "OTHERTAB" }), { error: VIEW_ERR.notTab });
  const w = viewed({ tabs: { [TAB]: 11, T2: 12, T3: 13 } });
  assert.ok("data" in w.start1());
  assert.ok("data" in w.start1({ tab: "T2" }));
  assert.deepEqual(w.start1({ tab: "T3" }), { error: VIEW_ERR.many }, "at most 2 views at a time");
  assert.deepEqual(VIEW_ERR, { long: "view longer than 10 minutes", notReady: "the agent browser is not ready", notTab: "not a tab of this scope", has: "a view of this tab runs", many: "too many views", none: "no view runs", noFrame: "no frame yet", noInput: "the input did not go", changed: "the page changed: look at the new frame", noDaemon: "no daemon takes the view" });
});

test("a part with no port for the scope answers that the agent browser is not ready", () => {
  const part = new ViewPart({ port: () => null, live: () => true, log: () => {} });
  const state = new Stage1a({ agentDoor: { url: (x) => x, state: () => ({ form: "pidfd" }) }, parts: [part] });
  state.handle(SESSIONS);
  assert.deepEqual(state.handle(req("tab_view", { scope: "md-lead", tab: TAB, mode: "start", limit_ms: 1000 })), { error: VIEW_ERR.notReady });
});

// ------------------------------------------------------------------ the frames

test("frames: tab_frame with view, seq, w, h, bytes and jpeg; at most one in 250 ms; none above 1 MiB; seq rises by 1 for each frame sent; the event is for the feature's daemons only", () => {
  const v = viewed();
  v.start1();
  v.frame(JPEG, 1280, 720);
  assert.equal(v.events.length, 1);
  const ev = v.events[0];
  assert.deepEqual(ev, { t: "ev", ev: "tab_frame", view: "v-00000001", seq: 1, w: 1280, h: 720, bytes: Buffer.byteLength(JPEG, "base64"), jpeg: JPEG });
  assert.deepEqual(Object.keys(ev).filter((k) => k !== "t" && k !== "ev").sort(), [...VIEW_EVENTS.tab_frame].sort());
  assert.equal(eventFeature(ev), TAB_VIEW_FEATURE);
  v.c.to(NOW + FRAME_MIN_MS - 1);
  v.frame();
  assert.equal(v.events.length, 1, "a frame inside 250 ms is dropped, not queued");
  v.c.to(NOW + FRAME_MIN_MS);
  v.frame(JPEG, 800, 600);
  assert.equal(v.events.length, 2);
  assert.deepEqual([v.events[1].seq, v.events[1].w, v.events[1].h], [2, 800, 600]);
  v.c.to(NOW + 10_000);
  const big = Buffer.alloc(FRAME_MAX_BYTES + 1, 1).toString("base64");
  v.frame(big);
  assert.equal(v.events.length, 2, "a frame of more than 1 MiB is dropped");
  v.frame(Buffer.alloc(FRAME_MAX_BYTES, 1).toString("base64"));
  assert.equal(v.events.length, 3, "1 MiB is the limit itself");
  assert.equal(v.events[2].seq, 3, "a dropped frame takes no seq");
  v.stop1();
  assert.equal(v.events.at(-1)!.ev, "tab_view_end");
});

test("a frame after the end sends nothing", () => {
  const v = viewed();
  v.start1();
  const sink = v.sink();
  v.stop1();
  const before = v.events.length;
  sink.frame({ data: JPEG, w: 10, h: 10 });
  assert.equal(v.events.length, before);
});

// ------------------------------------------------------------------ the ends

test("each end sends one tab_view_end with its reason and stops the model's view: stop, time, tab_gone, link, session_ended, set_sessions, the service's stop, an error at the start", () => {
  const reasonOf = (v: ReturnType<typeof viewed>) => { const e = v.ends(); assert.equal(e.length, 1, "one end"); return e[0]; };
  {
    const v = viewed();
    v.start1();
    assert.deepEqual(v.stop1(), { data: {} });
    const e = reasonOf(v);
    assert.deepEqual(e, { t: "ev", ev: "tab_view_end", view: "v-00000001", scope: "md-lead", tab: TAB, reason: "stop" });
    assert.deepEqual(Object.keys(e).filter((k) => k !== "t" && k !== "ev").sort(), [...VIEW_EVENTS.tab_view_end].sort());
    assert.equal(eventFeature(e), TAB_VIEW_FEATURE);
    assert.deepEqual(v.p.stops, [11], "the model's screencast stops");
    assert.deepEqual(v.stop1(), { error: VIEW_ERR.none }, "a second stop");
    assert.deepEqual(v.stop1({ scope: "nobody" }), { error: ERR.noSession });
    assert.deepEqual(v.start1(), { data: { view: "v-00000002", until_ms: NOW + 60_000 } }, "the tab is free again");
  }
  {
    const v = viewed();
    v.start1({ limit_ms: 5000 });
    v.c.to(NOW + 4999);
    assert.equal(v.ends().length, 0);
    v.c.to(NOW + 5000);
    assert.equal(reasonOf(v).reason, "time");
    assert.equal(v.c.timers.size, 0);
  }
  for (const [name, reason] of [["tab_gone", "tab_gone"], ["link", "link"]] as const) {
    const v = viewed();
    v.start1();
    v.sink().end(reason);
    assert.equal(reasonOf(v).reason, name);
    assert.equal(v.c.timers.size, 0, "the timer ends with the view");
  }
  {
    const v = viewed();
    v.start1();
    v.state.handle(req("session_ended", { scope: "md-lead" }, BY_DAEMON));
    assert.equal(reasonOf(v).reason, "session_ended");
  }
  {
    const v = viewed();
    v.start1();
    v.state.handle(req("set_sessions", { sessions: [session("md-worker", 3200)], remote: [], box: { hosts: [], cookie_names: [] } }, BY_DAEMON));
    assert.equal(reasonOf(v).reason, "session_ended");
  }
  {
    const v = viewed();
    v.start1();
    v.state.handle(req("set_sessions", { sessions: [session("md-lead", 3100)], remote: [], box: { hosts: [], cookie_names: [] } }, BY_DAEMON));
    assert.equal(v.ends().length, 0, "a snapshot that names the scope keeps the view");
    v.state.handle(req("session_ended", { scope: "md-worker" }, BY_DAEMON));
    assert.equal(v.ends().length, 0, "another scope's end keeps it");
    v.state.stopParts();
    assert.equal(reasonOf(v).reason, "service_stop");
  }
  {
    const v = viewed({ startFails: true });
    v.start1();
    return new Promise<void>((resolve) => setImmediate(() => { assert.equal(reasonOf(v).reason, "error"); assert.deepEqual(v.p.stops, [11]); resolve(); }));
  }
});

test("the views end with the last control connection whose daemon lists tab_view; a daemon with no such feature counts for none", async () => {
  const v = viewed({ daemon: false });
  let close1!: () => void, close2!: () => void;
  const d1 = { features: [TAB_VIEW_FEATURE], closed: new Promise<void>((r) => { close1 = r; }) };
  const d2 = { features: [TAB_VIEW_FEATURE], closed: new Promise<void>((r) => { close2 = r; }) };
  const plain = { features: [], closed: new Promise<void>(() => {}) };
  v.state.onHello(() => {}, d1);
  v.state.onHello(() => {}, d2);
  v.state.onHello(() => {}, plain);
  v.start1();
  close1();
  await sleep(5);
  assert.equal(v.ends().length, 0, "another daemon still listens");
  close2();
  await sleep(5);
  assert.equal(v.ends().length, 1);
  assert.equal(v.ends()[0].reason, "daemon");
});

// ------------------------------------------------------------------ the input

test("tab_input: the CDP call of each form, in the frame's space, rounded and clamped; a held button makes a drag; the answer comes when Chrome has answered", async () => {
  const v = viewed();
  const { data } = v.start1() as { data: { view: string } };
  const view = data.view;
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "move", x: 1, y: 1 }), { error: VIEW_ERR.noFrame }, "no frame yet");
  assert.equal(v.p.sent.length, 0);
  v.frame(JPEG, 1280, 720);
  const sent = async (event: unknown) => { const before = v.p.sent.length; const a = await v.input(view, event); assert.deepEqual(a, { data: {} }); assert.equal(v.p.sent.length, before + 1); return v.p.sent.at(-1)!; };
  assert.deepEqual(await sent({ kind: "mouse", type: "move", x: 10.4, y: 20.6 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 10, y: 21, button: "none", buttons: 0 } });
  assert.deepEqual(await sent({ kind: "mouse", type: "move", x: -50, y: 99999 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 0, y: 719, button: "none", buttons: 0 } }, "clamped to the frame");
  assert.deepEqual(await sent({ kind: "mouse", type: "move", x: 1280, y: 720 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 1279, y: 719, button: "none", buttons: 0 } });
  assert.deepEqual(await sent({ kind: "mouse", type: "down", x: 100, y: 200, button: "left" }), { method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 100, y: 200, button: "left", buttons: 1, clickCount: 1 } });
  assert.deepEqual(await sent({ kind: "mouse", type: "move", x: 120, y: 210 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 120, y: 210, button: "left", buttons: 1 } }, "a drag");
  assert.deepEqual(await sent({ kind: "mouse", type: "up", x: 120, y: 210, button: "left" }), { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: 120, y: 210, button: "left", buttons: 0, clickCount: 1 } });
  assert.deepEqual(await sent({ kind: "mouse", type: "move", x: 5, y: 5 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x: 5, y: 5, button: "none", buttons: 0 } });
  assert.deepEqual(await sent({ kind: "mouse", type: "wheel", x: 640, y: 360, dx: 0, dy: -120 }), { method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: 640, y: 360, deltaX: 0, deltaY: -120, button: "none", buttons: 0 } });
  assert.deepEqual(await sent({ kind: "key", type: "text", text: "hello" }), { method: "Input.insertText", params: { text: "hello" } });
  assert.deepEqual(await sent({ kind: "key", type: "down", key: "Enter" }), { method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "Enter", windowsVirtualKeyCode: 13, text: "\r" } });
  assert.deepEqual(await sent({ kind: "key", type: "up", key: "Enter" }), { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13 } });
  assert.deepEqual(await sent({ kind: "key", type: "down", key: "Tab" }), { method: "Input.dispatchKeyEvent", params: { type: "rawKeyDown", key: "Tab", windowsVirtualKeyCode: 9 } });
  assert.deepEqual(await sent({ kind: "key", type: "down", key: "a" }), { method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "a", windowsVirtualKeyCode: 65, text: "a" } });
  assert.deepEqual(await sent({ kind: "key", type: "down", key: " " }), { method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: " ", windowsVirtualKeyCode: 32, text: " " } });
  assert.deepEqual(await sent({ kind: "key", type: "down", key: "7" }), { method: "Input.dispatchKeyEvent", params: { type: "keyDown", key: "7", windowsVirtualKeyCode: 55, text: "7" } });
  for (const [key, code] of [["Backspace", 8], ["Delete", 46], ["Escape", 27], ["ArrowLeft", 37], ["ArrowUp", 38], ["ArrowRight", 39], ["ArrowDown", 40], ["Home", 36], ["End", 35], ["PageUp", 33], ["PageDown", 34]] as const) {
    assert.equal(inputCall({ kind: "key", type: "down", key }, 10, 10, 0).params.windowsVirtualKeyCode, code, key);
  }
});

test("tab_input refusals: no running view, no frame yet, a call that Chrome refuses, and a call with no answer in time (the input did not go)", async () => {
  const v = viewed();
  const ev = { kind: "mouse", type: "move", x: 1, y: 1 };
  assert.deepEqual(await v.input("v-0000abcd", ev), { error: VIEW_ERR.none });
  const view = (v.start1() as { data: { view: string } }).data.view;
  assert.deepEqual(await v.input(view, ev), { error: VIEW_ERR.noFrame });
  v.frame();
  v.p.inputOk = false;
  assert.deepEqual(await v.input(view, ev), { error: VIEW_ERR.noInput });
  v.p.inputOk = "never";
  const t0 = Date.now();
  assert.deepEqual(await v.input(view, ev), { error: VIEW_ERR.noInput });
  assert.ok(Date.now() - t0 < 2000, "the wait is bounded");
  v.p.inputOk = true;
  v.stop1();
  assert.deepEqual(await v.input(view, ev), { error: VIEW_ERR.none }, "after the stop");
  const sentBefore = v.p.sent.length;
  await v.input(view, ev);
  assert.equal(v.p.sent.length, sentBefore, "nothing goes to the tab after the end");
});

// ------------------------------------------------------------------ the log

test("no log line holds a frame, a key, a text, a coordinate, a tab's target id or a URL", async () => {
  const v = viewed();
  const view = (v.start1() as { data: { view: string } }).data.view;
  v.frame(JPEG);
  await v.input(view, { kind: "key", type: "text", text: "secret-text-123" });
  await v.input(view, { kind: "key", type: "down", key: "q" });
  await v.input(view, { kind: "mouse", type: "down", x: 777, y: 555, button: "left" });
  v.stop1();
  assert.equal(v.logs.length, 2, "one line at the start, one at the end");
  for (const l of v.logs) {
    assert.ok(!l.includes(JPEG) && !l.includes("secret-text-123") && !l.includes(TAB) && !/777|555|https?:/.test(l), l);
  }
  assert.match(v.logs[0], /^view: v-00000001 of the scope md-lead starts, limit 60000 ms$/);
  assert.match(v.logs[1], /^view: v-00000001 of the scope md-lead ended \(stop\): 1 frame\(s\) sent, 0 dropped, 3 input\(s\)$/);
});

// ------------------------------------------------------------------ the hello and the wire

test("the feature tab_view: the hello on the control door lists it, on Linux and on the Mac; --hello and the fake do not", async () => {
  assert.deepEqual(new ViewPart({ port: () => null, live: () => true, log: () => {} }).features(), ["tab_view"]);
  for (const p of ["linux", "darwin"] as const) assert.ok(!serviceFeatures(p, false).includes("tab_view"), `--hello on ${p}`);
  assert.ok(!(FAKE_FEATURES as readonly string[]).includes("tab_view"));
  const dir = tempDir("tab-view-");
  try {
    const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null });
    try { assert.ok((s.state.hello.features as string[]).includes("tab_view")); } finally { await s.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("over the control door: an operator's start answers, then the frames go only to a daemon whose hello lists tab_view, and a stop's tab_view_end follows its answer; a token's kind gets not the operator", async () => {
  const v = viewed();
  const dir = tempDir("tab-view-door-");
  const admitAll: Admit = async () => ({ ok: true });
  const door = await ControlDoor.open({ path: join(dir, "control.sock"), admit: admitAll, handler: v.state, log: () => {} });
  try {
    const withFeature = await daemonClient(door.path);
    await withFeature.next((l) => l.t === "hello");
    withFeature.send({ ...DAEMON_HELLO, features: ["tab_view"] });
    const without = await daemonClient(door.path);
    await without.next((l) => l.t === "hello");
    without.send(DAEMON_HELLO);
    await sleep(20);
    withFeature.send({ ...req("set_sessions", { sessions: [session("md-lead", 3100)], remote: [], box: { hosts: [], cookie_names: [] } }, BY_DAEMON) });
    await withFeature.answer("r" + n);
    const start = req("tab_view", { scope: "md-lead", tab: TAB, mode: "start", limit_ms: 30_000 });
    withFeature.send(start);
    const a = await withFeature.answer(start.id);
    assert.equal(a.ok, true);
    assert.equal(a.data.view, "v-00000001");
    v.p.sinks.get(11)!.frame({ data: JPEG, w: 640, h: 480 });
    const frame = await withFeature.next((l) => l.ev === "tab_frame");
    assert.equal(frame.view, "v-00000001");
    await sleep(30);
    assert.ok(!without.lines.some((l) => l.ev === "tab_frame"), "a daemon without the feature gets no frame");
    const token = req("tab_view", { scope: "md-lead", tab: TAB, mode: "stop" }, { kind: "token", user: "a", via: "cli" });
    withFeature.send(token);
    assert.equal((await withFeature.answer(token.id)).error, ERR.notOperator);
    const stop = req("tab_view", { scope: "md-lead", tab: TAB, mode: "stop" });
    withFeature.send(stop);
    const at = withFeature.lines.length;
    await withFeature.answer(stop.id);
    const end = await withFeature.next((l) => l.ev === "tab_view_end");
    assert.equal(end.reason, "stop");
    const order = withFeature.lines.slice(at - 1).map((l) => (l.t === "res" ? "res" : l.ev));
    assert.ok(order.indexOf("res") < order.indexOf("tab_view_end"), `the answer before the end: ${order.join()}`);
    assert.ok(!without.lines.some((l) => l.ev === "tab_view_end"));
    withFeature.end(); without.end();
  } finally { await door.stop(); rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the fix round: seq, site, the remote scope, the daemon, the release

test("the shape step: tab_view takes tab or site (one of them) with start, only tab with stop; tab_input needs seq, a positive integer", () => {
  const has = () => true;
  const check = (op: string, fields: Record<string, unknown>) => checkRequest(req(op, fields), has);
  const base = { scope: "md-lead", mode: "start", limit_ms: 1000 };
  assert.equal(check("tab_view", { ...base, site: "example.com" }), null);
  assert.equal(check("tab_view", { ...base, site: "www.example.co.uk" }), null);
  assert.equal(check("tab_view", { ...base, tab: TAB }), null);
  assert.equal(check("tab_view", base), ERR.bad, "neither tab nor site");
  assert.equal(check("tab_view", { ...base, tab: TAB, site: "example.com" }), ERR.bad, "both");
  for (const site of ["", "Example.com", "a b", "https://example.com", "example.com/x", "example.com:443", "a..b", "-a.com", "a-.com", "x".repeat(64) + ".com", "a.".repeat(130) + "a", 7, null]) {
    assert.equal(check("tab_view", { ...base, site }), ERR.bad, JSON.stringify(site));
  }
  assert.equal(check("tab_view", { scope: "md-lead", mode: "stop", tab: TAB }), null);
  assert.equal(check("tab_view", { scope: "md-lead", mode: "stop", site: "example.com" }), ERR.bad, "stop takes the tab");
  assert.equal(check("tab_view", { scope: "md-lead", mode: "stop" }), ERR.bad);
  const ev = { kind: "mouse", type: "move", x: 1, y: 2 };
  assert.equal(check("tab_input", { view: "v-0000abcd", seq: 1, event: ev }), null);
  assert.equal(check("tab_input", { view: "v-0000abcd", event: ev }), ERR.bad, "no seq");
  for (const seq of [0, -1, 1.5, "1", null, 2 ** 53]) assert.equal(check("tab_input", { view: "v-0000abcd", seq, event: ev }), ERR.bad, JSON.stringify(seq));
});

test("tab_view start by site: the answer has the picked tab; the refusals have a count only, or the site; no URL and no title", async () => {
  const A = "A".repeat(32), B = "B".repeat(32), C = "C".repeat(32);
  const v = viewed({ tabs: { [A]: 11, [B]: 12, [C]: 13 }, hosts: { [A]: "www.example.com", [B]: "api.example.com", [C]: "other.test" } });
  const start = (fields: Record<string, unknown>) => Promise.resolve(v.state.handle(req("tab_view", { scope: "md-lead", mode: "start", limit_ms: 60_000, ...fields }))) as Promise<Answer>;
  assert.deepEqual(await start({ site: "other.test" }), { data: { view: "v-00000001", until_ms: NOW + 60_000, tab: C } });
  assert.deepEqual(await start({ site: "example.com" }), { error: viewPickOne(2) });
  assert.equal(viewPickOne(2), "pick one: 2 tabs of this scope match");
  assert.deepEqual(await start({ site: "nowhere.test" }), { error: viewNoSite("nowhere.test") });
  assert.equal(viewNoSite("nowhere.test"), "no tab of this scope shows nowhere.test");
  assert.deepEqual(await start({ site: "other.test" }), { error: VIEW_ERR.has }, "the picked tab has a view already");
  assert.deepEqual(await start({ site: "api.example.com" }), { data: { view: "v-00000002", until_ms: NOW + 60_000, tab: B } });
  assert.deepEqual(await start({ site: "www.example.com" }), { error: VIEW_ERR.many }, "two views run");
  assert.deepEqual(await start({ scope: "nobody", site: "other.test" }), { error: ERR.noSession }, "the scope first");
  assert.deepEqual(await start({ site: "other.test", limit_ms: 600_001 }), { error: VIEW_ERR.long }, "the limit before the pick");
  v.p.notReady = "down";
  assert.deepEqual(await start({ site: "other.test" }), { error: VIEW_ERR.notReady });
  for (const e of [viewPickOne(2), viewNoSite("x.test")]) assert.ok(!/https?:|\//.test(e), e);
  const one = viewed();
  assert.deepEqual(await Promise.resolve(one.state.handle(req("tab_view", { scope: "md-lead", mode: "start", limit_ms: 1000, site: "whatever.test" }))), { data: { view: "v-00000001", until_ms: NOW + 1000, tab: TAB } }, "the scope's only tab");
  one.stop1({ tab: TAB });
  assert.equal(one.ends().length, 1, "the answer's tab stops the view");
});

test("tab_input has seq, the frame that the operator acted on: a down, an up and a key are refused when the main frame committed a new document after that frame; a move and a wheel pass", async () => {
  const v = viewed();
  const view = (v.start1() as { data: { view: string } }).data.view;
  v.frame();
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "down", x: 5, y: 5, button: "left" }, 1), { data: {} }, "frame 1, no change yet");
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "up", x: 5, y: 5, button: "left" }, 1), { data: {} });
  v.sink().document();
  const sent = v.p.sent.length;
  for (const e of [{ kind: "mouse", type: "down", x: 5, y: 5, button: "left" }, { kind: "mouse", type: "up", x: 5, y: 5, button: "left" }, { kind: "key", type: "down", key: "a" },
    { kind: "key", type: "up", key: "a" }, { kind: "key", type: "text", text: "hi" }]) {
    assert.deepEqual(await v.input(view, e, 1), { error: VIEW_ERR.changed }, JSON.stringify(e));
  }
  assert.equal(VIEW_ERR.changed, "the page changed: look at the new frame");
  assert.equal(v.p.sent.length, sent, "nothing went to the tab");
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "move", x: 5, y: 5 }, 1), { data: {} }, "a move passes");
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "wheel", x: 5, y: 5, dx: 0, dy: 10 }, 1), { data: {} }, "a wheel passes");
  v.nextFrame();
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "down", x: 5, y: 5, button: "left" }, 1), { error: VIEW_ERR.changed }, "frame 1 is still old");
  assert.deepEqual(await v.input(view, { kind: "mouse", type: "down", x: 5, y: 5, button: "left" }, 2), { data: {} }, "the frame after the change");
  assert.deepEqual(await v.input(view, { kind: "key", type: "down", key: "a" }, 3), { error: ERR.bad }, "a frame that the service did not send");
});

test("a remote or travel-routed scope is a bad request; the scope's own port is not asked", () => {
  const v = viewed({ remote: (scope) => scope === "md-worker" });
  assert.deepEqual(v.start1({ scope: "md-worker" }), { error: ERR.bad });
  assert.deepEqual(v.stop1({ scope: "md-worker" }), { error: ERR.bad });
  assert.ok("data" in v.start1(), "a local scope goes on");
});

test("a start with no daemon connection whose hello lists tab_view is refused; a daemon without the feature does not count; a start comes after the daemon's hello", () => {
  const none = viewed({ daemon: false });
  assert.deepEqual(none.start1(), { error: VIEW_ERR.noDaemon });
  assert.equal(VIEW_ERR.noDaemon, "no daemon takes the view");
  none.state.onHello(() => {}, { features: [], closed: new Promise<void>(() => {}) });
  assert.deepEqual(none.start1(), { error: VIEW_ERR.noDaemon }, "a daemon with no tab_view");
  none.state.onHello(() => {}, { features: [TAB_VIEW_FEATURE], closed: new Promise<void>(() => {}) });
  assert.ok("data" in none.start1());
});

test("at the end of a view the service releases the buttons that its input holds; a down that Chrome did not answer holds nothing", async () => {
  const v = viewed();
  const view = (v.start1() as { data: { view: string } }).data.view;
  v.frame();
  await v.input(view, { kind: "mouse", type: "down", x: 100, y: 200, button: "left" });
  await v.input(view, { kind: "mouse", type: "move", x: 120, y: 210 });
  assert.equal(v.p.sent.at(-1)!.params.buttons, 1, "the answered down is held");
  v.stop1();
  const stops = v.p.sent.filter((c) => c.params.type === "mouseReleased");
  assert.equal(stops.length, 1);
  assert.deepEqual(stops[0], { method: "Input.dispatchMouseEvent", params: { type: "mouseReleased", x: 120, y: 210, button: "left", buttons: 0, clickCount: 1 } });
  const w = viewed();
  const wv = (w.start1() as { data: { view: string } }).data.view;
  w.frame();
  w.p.inputOk = false;
  await w.input(wv, { kind: "mouse", type: "down", x: 1, y: 1, button: "left" });
  w.p.inputOk = true;
  await w.input(wv, { kind: "mouse", type: "move", x: 2, y: 2 });
  assert.equal(w.p.sent.at(-1)!.params.buttons, 0, "a refused down is not held");
  w.stop1();
  assert.equal(w.p.sent.filter((c) => c.params.type === "mouseReleased").length, 0, "nothing to release");
  // A down with no answer yet at the end: the release goes too (the tab's gate keeps the order).
  const x = viewed();
  const xv = (x.start1() as { data: { view: string } }).data.view;
  x.frame();
  x.p.inputOk = "never";
  const pending = x.input(xv, { kind: "mouse", type: "down", x: 9, y: 9, button: "right" });
  x.stop1();
  assert.equal(x.p.sent.filter((c) => c.params.type === "mouseReleased" && c.params.button === "right").length, 1);
  await pending;
});
