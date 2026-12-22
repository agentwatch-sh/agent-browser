// C12, the stops: before a signal, each stop of a Chrome that the service holds asks its receiver to close every window
// (C4's close_all), and waits for the Chrome's exit; without the receiver's feature, with no link or with a failed close
// the stop runs as before, with one log line. The fake world of test/fake-unit-world.ts: no real Xvfb or Chrome runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { BlanketChrome, blanketPaths, type BlanketProxy } from "../src/service/blanket/chrome.ts";
import { ProfileChrome, type ProfileChromeDeps } from "../src/service/profiles/chrome.ts";
import type { ProfileChromeView } from "../src/service/profiles/part.ts";
import { profilePaths } from "../src/service/profiles/key.ts";
import { ReceiverError } from "../src/service/receiver.ts";
import { CLOSE_ALL_FEATURE, CLOSE_ALL_OP, CLOSE_ALL_WAIT_MS, CLOSE_SETTLE_MS, CLOSE_SHUTDOWN_MS, CLOSE_SHUTDOWN_MS_MAC, closeFirst, WRITE_WAIT_MS, WRITE_WAIT_STOPS, type CloseLink, type LastWrite } from "../src/service/unit/close-all.ts";
import { ChromeUnit, DEFAULT_CONFIG } from "../src/service/unit/unit.ts";
import { FakeTools, World } from "./fake-unit-world.ts";

const LINK = "/run/ab/link.sock";
const LOST = "what its pages wrote in the last seconds (cookies, site data) may be lost";

class FakeProxy implements BlanketProxy {
  on = false;
  async start() { this.on = true; return 41_001; }
  async stop() { this.on = false; }
  listening() { return this.on; }
}

/** A receiver's link: each close_all goes to `order` with the fake clock's time, then `answer` runs (by default: ok). */
function fakeLink(w: World, order: string[], o: { features?: string[]; up?: boolean; answer?: () => Promise<unknown> } = {}) {
  const waits: number[] = [];
  const link: CloseLink = {
    connected: () => o.up ?? true,
    features: () => new Set(o.features ?? ["scopes", CLOSE_ALL_FEATURE]),
    request: (op, body, ms, opt) => {
      assert.deepEqual([op, body, opt], [CLOSE_ALL_OP, {}, { sameConnection: true }], "the close never goes on a connection that replaced the one of its ask");
      order.push(`close_all at ${w.now}`);
      waits.push(ms);
      return o.answer ? o.answer() : Promise.resolve({ windows: 1, closed: 1 });
    },
  };
  return { link, waits };
}

/** A profile's Chrome on the fake world's unit, with its kill seam writing each signal of its Chrome to `order`. */
function profileRig(key = "acme.web", over: Partial<ProfileChromeDeps> = {}) {
  const w = new World();
  const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 176 } }));
  u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium", chromeArgs: [] };
  const paths = profilePaths(w.paths.state, key, LINK);
  const order: string[] = [];
  const chromePid = () => [...w.live.values()].find((p) => p.argv.includes(`--user-data-dir=${paths.profile}`) && !p.argv[0].endsWith("Xvfb"))?.pid ?? null;
  let held: number | null = null;
  const chrome = new ProfileChrome({
    key, paths, procs: w.procs, plan: () => u.profilePlan(), display: (xauth) => u.startOwnedXvfb(xauth), launch: (plan, x) => u.profileLaunch(plan, x),
    proxy: new FakeProxy(), hostFiles: () => {}, log: (l) => w.logs.push(l), watchMs: 5, spawn: (argv, env) => w.spawn(argv, env),
    kill: (pid, sig) => { if (Math.abs(pid) === held) order.push(`${sig} at ${w.now}`); w.kill(pid, sig); },
    clock: () => w.now, sleep: (ms) => w.sleep(ms), ...over,
  });
  const start = async () => { await chrome.start(); held = chromePid(); assert.ok(held !== null); return held; };
  return { w, u, chrome, paths, order, start };
}

const lostLines = (w: World) => w.logs.filter((l) => l.includes(LOST));
const EXITED = "its windows closed, and its Chrome exited by itself", SIGNALS = "its windows closed; its Chrome still runs after the settle time, so the stop signals it";

test("closeFirst: no link, a link that is down, or a receiver with no close_all: no request, one log line each, and the caller's signals follow", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    const base = { alive: () => true, who: "profile acme.web", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    assert.equal(await closeFirst({ ...base, link: null }), false);
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { up: false }).link }), false);
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { features: ["scopes", "cookies_keep"] }).link }), false);
    assert.deepEqual(order, [], "no close_all goes");
    assert.deepEqual(w.logs, [
      `profile acme.web: its windows did not close before the stop (its extension is not linked); ${LOST}`,
      `profile acme.web: its windows did not close before the stop (its extension is not linked); ${LOST}`,
      `profile acme.web: its windows did not close before the stop (its extension has no close_all); ${LOST}`,
    ]);
    assert.equal(w.now, 1_000_000, "no wait");
  } finally { w.close(); }
});

test("closeFirst: an exit before the answer ends the wait at once; an exit after the answer within the settle time needs no signal; a Chrome that still runs after it gets the signals; a request's wait is CLOSE_ALL_WAIT_MS, or what is left of totalMs", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let alive = true;
    const base = { alive: () => alive, who: "unit", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    const early = fakeLink(w, order, { answer: () => { alive = false; return new Promise(() => {}); } });
    const t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: early.link }), true);
    assert.ok(w.now - t0 < 200, "the exit ended the wait");
    assert.deepEqual(early.waits, [CLOSE_ALL_WAIT_MS]);
    alive = true;
    let ticks = 0;
    const late = fakeLink(w, order);
    const exits = { ...base, alive: () => { if (alive && ++ticks > 5) alive = false; return alive; } };
    assert.equal(await closeFirst({ ...exits, link: late.link }), true);
    alive = true;
    const t1 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link }), false);
    assert.ok(w.now - t1 >= CLOSE_SETTLE_MS && w.now - t1 < CLOSE_SETTLE_MS + 200, "the settle time, then the caller's signals");
    const short = fakeLink(w, order);
    const t2 = w.now;
    assert.equal(await closeFirst({ ...base, link: short.link, totalMs: CLOSE_SHUTDOWN_MS }), false);
    assert.deepEqual(short.waits, [CLOSE_SHUTDOWN_MS]);
    assert.ok(w.now - t2 >= CLOSE_SHUTDOWN_MS && w.now - t2 < CLOSE_SHUTDOWN_MS + 200, "the request and the settle within totalMs");
    assert.deepEqual(lostLines(w), [], "a close that ran writes no line of a loss");
    assert.deepEqual(w.logs, [`unit: ${EXITED}`, `unit: ${EXITED}`, `unit: ${SIGNALS}`, `unit: ${SIGNALS}`]);
  } finally { w.close(); }
});

test("closeFirst: a request that fails (refused, timeout) or gets no answer in time falls back at once with one line; a rejection after the return is handled", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    const base = { alive: () => true, who: "blanket", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    for (const kind of ["refused", "timeout"] as const) {
      const t = w.now;
      assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { answer: () => Promise.reject(new ReceiverError(kind, "no")) }).link }), false, kind);
      assert.ok(w.now - t < 200, `${kind}: no settle time`);
    }
    let reject: (e: Error) => void = () => {};
    const t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { answer: () => new Promise((_, r) => { reject = r; }) }).link }), false);
    assert.ok(w.now - t0 >= CLOSE_ALL_WAIT_MS && w.now - t0 < CLOSE_ALL_WAIT_MS + 200);
    reject(new ReceiverError("timeout"));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(w.logs, [
      `blanket: its windows did not close before the stop (close_all failed: refused); ${LOST}`,
      `blanket: its windows did not close before the stop (close_all failed: timeout); ${LOST}`,
      `blanket: its windows did not close before the stop (no answer to close_all in ${CLOSE_ALL_WAIT_MS / 1000} s); ${LOST}`,
    ]);
  } finally { w.close(); }
});

// C12, the stops: a request that fails `dropped` lost its link while it ran. The Chrome side can close the link as its
// windows close, so the close may be under way: the stop waits for the Chrome's exit as after an answer.
const DROPPED = "its link closed during the close (close_all failed: dropped)";
const DROPPED_EXITED = `${DROPPED}, and its Chrome exited by itself`;
const DROPPED_SIGNALS = `${DROPPED}; its Chrome still runs after the settle time, so the stop signals it, and ${LOST}`;

test("closeFirst: a request that fails dropped (the link closed during the close) waits the settle time for the Chrome's exit, within totalMs, as after an answer: an exit needs no signal; a Chrome that still runs gets the signals, and the line says that the last seconds may be lost", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let alive = true, exitAt = Infinity, dropAt = Infinity, helpersUntil = 0;
    let drop: (e: Error) => void = () => {};
    const sleep = async (ms: number) => { await w.sleep(ms); if (w.now >= dropAt) drop(new ReceiverError("dropped", "the connection dropped")); if (w.now >= exitAt) alive = false; };
    const base = { alive: () => alive, helpers: () => w.now < helpersUntil, who: "profile a.b", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep };
    const dropping = () => fakeLink(w, order, { answer: () => new Promise((_, r) => { drop = r; }) }).link;
    // The drop 200 ms after the request, the Chrome's exit 300 ms later, its helpers 400 ms after that.
    let t0 = w.now;
    dropAt = t0 + 200; exitAt = t0 + 500; helpersUntil = t0 + 900;
    assert.equal(await closeFirst({ ...base, link: dropping() }), true, "it exited: the caller sends no signal");
    assert.ok(w.now - t0 >= 900 && w.now - t0 < 900 + 200, `the exit, then its helpers' end: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${DROPPED_EXITED}`]);
    assert.deepEqual(lostLines(w), [], "an exit after the drop writes no line of a loss");
    // A Chrome that still runs after the settle time (a Mac's): the signals follow, and the line says what may be lost.
    alive = true; exitAt = Infinity; w.logs.length = 0;
    t0 = w.now;
    dropAt = t0 + 200;
    assert.equal(await closeFirst({ ...base, link: dropping() }), false);
    assert.ok(w.now - t0 >= 200 + CLOSE_SETTLE_MS && w.now - t0 < 200 + CLOSE_SETTLE_MS + 200, `the settle time after the drop: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${DROPPED_SIGNALS}`]);
    assert.equal(lostLines(w).length, 1);
    // The service's own stop: the request and the settle together stay inside totalMs (0.5 s on Linux, 2 s on a Mac).
    for (const [totalMs, at] of [[CLOSE_SHUTDOWN_MS, 300], [CLOSE_SHUTDOWN_MS_MAC, 1_500]] as const) {
      w.logs.length = 0;
      t0 = w.now;
      dropAt = t0 + at;
      assert.equal(await closeFirst({ ...base, link: dropping(), totalMs }), false, `${totalMs}`);
      assert.ok(w.now - t0 >= totalMs && w.now - t0 < totalMs + 100, `${totalMs}: the settle ends at totalMs (${w.now - t0})`);
      assert.deepEqual(w.logs, [`profile a.b: ${DROPPED_SIGNALS}`], `${totalMs}`);
    }
    // A drop and an exit together: no signal, and the drop's line.
    w.logs.length = 0;
    t0 = w.now;
    dropAt = exitAt = t0 + 100; helpersUntil = 0;
    assert.equal(await closeFirst({ ...base, link: dropping() }), true);
    assert.deepEqual(w.logs, [`profile a.b: ${DROPPED_EXITED}`]);
    assert.deepEqual(order.length, 5, "one close_all for each stop");
  } finally { w.close(); }
});

test("a profile's stop with the receiver's close_all: the close goes before any signal, a Chrome that exits within the wait gets no signal, and the stop still reports it", async () => {
  let pid = 0;
  const r = profileRig("acme.web", { closeLink: () => link });
  const order = r.order;
  const { link } = fakeLink(r.w, order, { answer: async () => { r.w.end(pid); return { windows: 2, closed: 2 }; } });
  try {
    pid = await r.start();
    assert.equal(await r.chrome.stop("idle"), true);
    assert.equal(order.length, 1);
    assert.match(order[0], /^close_all at /);
    assert.ok(!r.w.signals.some(([p]) => Math.abs(p) === pid), "no signal to the Chrome");
    assert.ok(r.w.logs.includes("profile acme.web: the Chrome stopped (idle)"));
    assert.ok(r.w.logs.includes(`profile acme.web: ${EXITED}`));
    assert.deepEqual([r.chrome.running(), lostLines(r.w)], [false, []]);
  } finally { r.w.close(); }
});

test("a Chrome with no window of the default context: the receiver's answer says it opened one first, and the log says so", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    const base = { alive: () => true, who: "profile acme.web", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { answer: async () => ({ windows: 1, closed: 1, opened: 1 }) }).link }), false);
    assert.deepEqual(w.logs, ["profile acme.web: its windows closed (it had none, so its extension opened one first); its Chrome still runs after the settle time, so the stop signals it"]);
  } finally { w.close(); }
});

test("an answer that says the receiver could not list the windows, or closed fewer than it had: the settle time and the signal as after any close, and the line of what may be lost", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    const base = { alive: () => true, who: "profile acme.web", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    for (const [answer, reason] of [
      [{ listed: false, windows: 0, closed: 0, opened: 0 }, "its extension could not list its windows"],
      [{ listed: true, windows: 2, closed: 1, opened: 0 }, "its extension closed 1 of its 2 windows"],
      [{ listed: true, windows: 1, closed: 0, opened: 0 }, "its extension closed 0 of its 1 windows"],
    ] as const) {
      w.logs.length = 0;
      const t0 = w.now;
      assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { answer: async () => answer }).link }), false, reason);
      assert.ok(w.now - t0 >= CLOSE_SETTLE_MS && w.now - t0 < CLOSE_SETTLE_MS + 200, `${reason}: the settle time, then the signal`);
      assert.deepEqual(w.logs, [`profile acme.web: its windows did not close before the stop (${reason}); ${LOST}`]);
    }
    w.logs.length = 0;
    let ticks = 0;
    const exits = { ...base, alive: () => ++ticks < 6 };
    assert.equal(await closeFirst({ ...exits, link: fakeLink(w, order, { answer: async () => ({ listed: true, windows: 2, closed: 1, opened: 0 }) }).link }), true, "a Chrome that exits needs no signal");
    assert.deepEqual(w.logs, [`profile acme.web: its windows did not close before the stop (its extension closed 1 of its 2 windows); ${LOST}`]);
    w.logs.length = 0;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order, { answer: async () => ({ listed: true, windows: 2, closed: 2, opened: 0 }) }).link }), false);
    assert.deepEqual(w.logs, [`profile acme.web: ${SIGNALS}`], "a full close writes no line of a loss");
  } finally { w.close(); }
});

test("a profile's stop with close_all and a Chrome that stays alive (a Mac's, a headless one): SIGTERM after the settle time", async () => {
  const r = profileRig("acme.web", { closeLink: () => link });
  const order = r.order;
  const { link } = fakeLink(r.w, order);
  try {
    const pid = await r.start();
    assert.equal(await r.chrome.stop("idle"), true);
    const at = order.map((x) => Number(x.split(" at ")[1]));
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(at[1] - at[0] >= CLOSE_SETTLE_MS, "the signal comes after the settle time");
    assert.ok(!r.w.alive(pid));
    assert.deepEqual(lostLines(r.w), []);
  } finally { r.w.close(); }
});

test("a profile's stop with no close_all in the hello, with no link, or with a close that fails: SIGTERM at once as before, and one log line", async () => {
  for (const [name, make] of [
    ["no feature", (w: World, order: string[]) => fakeLink(w, order, { features: ["scopes"] }).link],
    ["no link", () => null],
    ["a close that fails", (w: World, order: string[]) => fakeLink(w, order, { answer: () => Promise.reject(new ReceiverError("refused")) }).link],
  ] as const) {
    let link: CloseLink | null = null;
    const r = profileRig("acme.web", { closeLink: () => link });
    const order = r.order;
    try {
      link = make(r.w, order);
      const pid = await r.start();
      const t0 = r.w.now;
      assert.equal(await r.chrome.stop("idle"), true, name);
      const signals = order.filter((x) => x.startsWith("SIG"));
      assert.equal(signals[0]?.split(" at ")[0], "SIGTERM", name);
      assert.ok(Number(signals[0].split(" at ")[1]) - t0 < 200, `${name}: no settle time`);
      assert.ok(!r.w.alive(pid), name);
      assert.equal(lostLines(r.w).length, 1, name);
      assert.ok(lostLines(r.w)[0].startsWith("profile acme.web: its windows did not close before the stop ("), name);
    } finally { r.w.close(); }
  }
});

test("the service's own stop of a Linux profile: the close's request and settle have CLOSE_SHUTDOWN_MS together", async () => {
  const r = profileRig("acme.web", { closeLink: () => link });
  const order = r.order;
  const { link, waits } = fakeLink(r.w, order);
  try {
    await r.start();
    assert.equal(await r.chrome.stop("shutdown"), true);
    const at = order.map((x) => Number(x.split(" at ")[1]));
    assert.deepEqual(waits, [CLOSE_SHUTDOWN_MS]);
    assert.ok(at[1] - at[0] >= CLOSE_SHUTDOWN_MS && at[1] - at[0] < CLOSE_SHUTDOWN_MS + 200);
  } finally { r.w.close(); }
});

test("the unit Chrome's stop: close_all before the SIGTERM, and no signal for a Chrome that exits by itself", async () => {
  const w = new World();
  const order: string[] = [];
  let pid = 0, exits = false;
  const { link } = fakeLink(w, order, { answer: async () => { if (exits) w.end(pid); return { windows: 1, closed: 1 }; } });
  try {
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 176 }, closeLink: () => link, kill: (p, s) => { if (Math.abs(p) === pid) order.push(`${s} at ${w.now}`); w.kill(p, s); } }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    assert.equal(await u.start(), true);
    pid = u.chromeId()!.pid;
    assert.equal(await u.stop(), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    order.length = 0;
    exits = true;
    assert.equal(await u.start(), true);
    pid = u.chromeId()!.pid;
    assert.equal(await u.stop(), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all"]);
    assert.ok(w.logs.includes("unit: stopped"));
  } finally { w.close(); }
});

test("the blanket Chrome's stop: close_all before the SIGTERM; its end, whose folder goes, sends no close", async () => {
  const w = new World();
  const order: string[] = [];
  let pid = 0;
  const { link } = fakeLink(w, order);
  try {
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 } }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    const paths = blanketPaths(w.paths.state, LINK);
    const chrome = new BlanketChrome({
      paths, procs: w.procs, log: (l) => w.logs.push(l), launch: (extra) => u.blanketLaunch(paths.profile, paths.home, extra), proxy: new FakeProxy(), watchMs: 5,
      hostFiles: () => {}, spawn: (a, e) => w.spawn(a, e), kill: (p, s) => { if (Math.abs(p) === pid) order.push(`${s} at ${w.now}`); w.kill(p, s); },
      clock: () => w.now, sleep: (ms) => w.sleep(ms), closeLink: () => link,
    });
    await u.startForBlanket();
    await chrome.start("bl");
    pid = chrome.chromeId()!.pid;
    assert.equal(await chrome.stop(), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    order.length = 0;
    await chrome.start("bl");
    pid = chrome.chromeId()!.pid;
    await chrome.end();
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["SIGTERM"]);
    assert.deepEqual(lostLines(w), []);
  } finally { w.close(); }
});

// C12, the stops on a Mac: a Mac Chrome keeps its profile after its last window, so the close makes it write no cookies;
// only its commit timer does, at most 30 s after a change. A non-urgent stop waits until WRITE_WAIT_MS after the last write.
const WAITS = (s: number, what = "its last use") => `the stop waits ${s} s before its signal, until 31 s after ${what}: on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`;

test("C12, the stops on a Mac: the reasons that wait are idle, cap, program, travel and the unit's and the blanket's move; each other stop of the code is urgent", async () => {
  assert.equal(WRITE_WAIT_MS, 31_000);
  assert.deepEqual([...WRITE_WAIT_STOPS].sort(), ["cap", "idle", "move", "program", "travel"]);
  // ProfileStop's urgent reasons, the profile Chrome's own stops, and the unit's and the blanket's StopWhy but `idle` and `move`.
  for (const why of ["stop", "off", "switch", "shutdown", "receiver_missing", "failed_closed", "its start failed", "it starts again with its window", "its re-seat", "watch"]) {
    assert.ok(!WRITE_WAIT_STOPS.has(why), why);
  }
});

test("closeFirst on a Mac: a stop by idle with a write 5 s ago waits after the close until 31 s after it, then signals; a write 40 s ago or none waits not; an urgent reason waits not", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    const base = { alive: () => true, who: "profile a.b", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
    const mac = (why: string, last: LastWrite | null) => ({ why, last: () => last, cut: () => false });
    let t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("idle", { ago: 5_000, what: "its last use" }) }), false);
    assert.ok(w.now - t0 >= WRITE_WAIT_MS - 5_000 && w.now - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s from the stop's begin to its signal: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`, `profile a.b: ${WAITS(25)}`], "the close's line, then one line of the wait: how long, and why");
    for (const [why, last] of [["idle", { ago: 40_000, what: "its last use" }], ["cap", null], ["shutdown", { ago: 1_000, what: "its last use" }], ["failed_closed", { ago: 0, what: "its last use" }], ["receiver_missing", { ago: 0, what: "its last use" }], ["stop", { ago: 0, what: "its last use" }]] as const) {
      w.logs.length = 0;
      t0 = w.now;
      assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac(why, last) }), false, why);
      assert.ok(w.now - t0 < CLOSE_SETTLE_MS + 200, `${why}: the settle time only`);
      assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`], why);
    }
    // With no close (no link) the wait still runs: Chrome's commit timer writes with no window closed.
    w.logs.length = 0;
    t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: null, mac: mac("travel", { ago: 10_000, what: "the end of a travel's import into it" }) }), false);
    assert.ok(w.now - t0 >= WRITE_WAIT_MS - 10_000 && w.now - t0 < WRITE_WAIT_MS - 10_000 + 200, `${w.now - t0}`);
    assert.equal(w.logs[1], `profile a.b: ${WAITS(21, "the end of a travel's import into it")}`);
    // A write that reads as later than the stop's begin waits WRITE_WAIT_MS at most; a reader that throws waits not.
    t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("idle", { ago: -5_000, what: "its last use" }) }), false);
    assert.ok(w.now - t0 >= WRITE_WAIT_MS && w.now - t0 < WRITE_WAIT_MS + 200);
    t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: { why: "idle", last: () => { throw new Error("x"); }, cut: () => false } }), false);
    assert.ok(w.now - t0 < CLOSE_SETTLE_MS + 200);
  } finally { w.close(); }
});

test("closeFirst on a Mac: a Chrome that exits during the wait gets no signal; an urgent stop's cut ends the wait at once", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let alive = true, cut = false;
    const base = { alive: () => alive, who: "profile a.b", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: async (ms: number) => { await w.sleep(ms); if (w.now >= exitAt) alive = false; if (w.now >= cutAt) cut = true; } };
    let exitAt = w.now + 10_000, cutAt = Infinity;
    const mac = { why: "idle", last: () => ({ ago: 0, what: "its last use" }), cut: () => cut };
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac }), true, "it exited: the caller sends no signal");
    assert.ok(w.now - (exitAt - 10_000) < 10_000 + 200, "the exit ended the wait");
    assert.equal(w.logs.at(-1), "profile a.b: its Chrome exited by itself during the wait");
    alive = true; exitAt = Infinity; cutAt = w.now + 3_000;
    w.logs.length = 0;
    const t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac }), false);
    assert.ok(w.now - t0 >= 3_000 && w.now - t0 < 3_000 + 200, `the cut ended the wait: ${w.now - t0}`);
    assert.equal(w.logs.at(-1), "profile a.b: an urgent stop ended the wait; the stop signals its Chrome now");
    w.logs.length = 0;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac }), false, "a cut that came before the close: no wait");
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`]);
  } finally { w.close(); }
});

// C12, the stops on a Mac: with --exit-timeout the service's own stop waits too, and `until` (on the stop's clock) ends
// every wait in time for launchd's ExitTimeOut.
const BOUND = (s: number, what = "its last use") => `the stop waits ${s} s before its signal, not until 31 s after ${what}: the service's stop must end before launchd's ExitTimeOut; on a Mac, Chrome writes its cookies at most 30 s after a change, not at the close`;
const BOUND_ENDS = "the service's stop ended the wait at its bound, before launchd's ExitTimeOut; the stop signals its Chrome now";

test("closeFirst on a Mac: with until (the service's own stop with --exit-timeout) the stop waits until 31 s after the write, or until `until` when that comes first; an until that is past at the close's end waits not; an until that comes during a wait ends it with one line", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let bound = Infinity, boundAt = Infinity, boundMs = 0;
    const sleep = async (ms: number) => { await w.sleep(ms); if (w.now >= boundAt) { boundAt = Infinity; bound = w.now + boundMs; } };
    const base = { alive: () => true, who: "profile a.b", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep };
    const mac = (why: string, ago: number) => ({ why, last: () => ({ ago, what: "its last use" }), cut: () => false, until: () => bound });
    let t0 = w.now;
    bound = t0 + 50_000;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("shutdown", 5_000) }), false);
    assert.ok(w.now - t0 >= WRITE_WAIT_MS - 5_000 && w.now - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`, `profile a.b: ${WAITS(25)}`]);
    w.logs.length = 0;
    t0 = w.now;
    bound = t0 + 10_000;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("shutdown", 5_000) }), false);
    assert.ok(w.now - t0 >= 10_000 && w.now - t0 < 10_000 + 200, `the bound: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`, `profile a.b: ${BOUND(9)}`]);
    w.logs.length = 0;
    t0 = w.now;
    bound = t0 + 500;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("shutdown", 5_000) }), false);
    assert.ok(w.now - t0 < CLOSE_SETTLE_MS + 200, `the bound passed during the close: no wait (${w.now - t0})`);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`]);
    // A stop by idle whose wait runs when the service's own stop sets the bound: the wait ends at the bound.
    w.logs.length = 0;
    t0 = w.now;
    bound = Infinity; boundAt = t0 + 5_000; boundMs = 3_000;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: mac("idle", 0) }), false);
    assert.ok(w.now - t0 >= 8_000 && w.now - t0 < 8_000 + 200, `the bound that came during the wait: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`, `profile a.b: ${WAITS(30)}`, `profile a.b: ${BOUND_ENDS}`]);
    // An until that throws ends the wait: the stop must stay inside launchd's time.
    w.logs.length = 0;
    t0 = w.now;
    assert.equal(await closeFirst({ ...base, link: fakeLink(w, order).link, mac: { ...mac("shutdown", 5_000), until: () => { throw new Error("x"); } } }), false);
    assert.ok(w.now - t0 < CLOSE_SETTLE_MS + 200);
    assert.deepEqual(w.logs, [`profile a.b: ${SIGNALS}`]);
  } finally { w.close(); }
});

// C12, the stops: on a Mac the jobs profile's Chrome gets no close_all (its stop passes noClose with the reason).
const NO_CLOSE = "the stop sends no close_all: its Chrome has no window to close";

test("closeFirst with noClose: no close_all goes and one line says why; a Chrome that runs gives false at once, one that is not alive gives true after its helpers' wait", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let alive = true, helpersUntil = 0;
    const base = { link: fakeLink(w, order).link, alive: () => alive, helpers: () => w.now < helpersUntil, who: "profile jobs", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: (ms: number) => w.sleep(ms), noClose: "its Chrome has no window to close" };
    let t0 = w.now;
    assert.equal(await closeFirst(base), false);
    assert.deepEqual(order, [], "no close_all goes");
    assert.deepEqual(w.logs, [`profile jobs: ${NO_CLOSE}`]);
    assert.equal(w.now, t0, "no settle time");
    w.logs.length = 0;
    alive = false;
    helpersUntil = w.now + 500;
    t0 = w.now;
    assert.equal(await closeFirst(base), true, "a Chrome that is not alive: no signal may follow");
    assert.ok(w.now - t0 >= 500 && w.now - t0 < 500 + 200, `the helpers' wait: ${w.now - t0}`);
    assert.deepEqual([order, w.logs], [[], [`profile jobs: ${NO_CLOSE}`]]);
  } finally { w.close(); }
});

test("closeFirst with noClose on a Mac: a stop by idle with a write 5 s ago still waits until 31 s after it (about 26 s, with no close's time) and its cut ends the wait; an urgent reason waits not", async () => {
  const w = new World();
  try {
    const order: string[] = [];
    let cut = false, cutAt = Infinity;
    const base = { link: fakeLink(w, order).link, alive: () => true, who: "profile jobs", log: (l: string) => w.logs.push(l), clock: () => w.now, sleep: async (ms: number) => { await w.sleep(ms); if (w.now >= cutAt) cut = true; }, noClose: "its Chrome has no window to close" };
    const mac = (why: string) => ({ why, last: () => ({ ago: 5_000, what: "its last use" }), cut: () => cut });
    let t0 = w.now;
    assert.equal(await closeFirst({ ...base, mac: mac("idle") }), false);
    assert.ok(w.now - t0 >= WRITE_WAIT_MS - 5_000 && w.now - t0 < WRITE_WAIT_MS - 5_000 + 200, `about 26 s: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile jobs: ${NO_CLOSE}`, `profile jobs: ${WAITS(26)}`]);
    w.logs.length = 0;
    t0 = w.now;
    cutAt = t0 + 3_000;
    assert.equal(await closeFirst({ ...base, mac: mac("cap") }), false);
    assert.ok(w.now - t0 >= 3_000 && w.now - t0 < 3_000 + 200, `the cut ended the wait: ${w.now - t0}`);
    assert.deepEqual(w.logs, [`profile jobs: ${NO_CLOSE}`, `profile jobs: ${WAITS(26)}`, "profile jobs: an urgent stop ended the wait; the stop signals its Chrome now"]);
    cut = false; cutAt = Infinity;
    for (const why of ["shutdown", "stop", "receiver_missing"]) {
      w.logs.length = 0;
      t0 = w.now;
      assert.equal(await closeFirst({ ...base, mac: mac(why) }), false, why);
      assert.equal(w.now, t0, `${why}: no wait`);
      assert.deepEqual(w.logs, [`profile jobs: ${NO_CLOSE}`], why);
    }
    assert.deepEqual(order, [], "no close_all goes");
  } finally { w.close(); }
});

test("Linux: a profile's, the unit's and the blanket Chrome's stop by idle with a write 5 s ago signal after the close's settle time, as before", async () => {
  const last = () => ({ ago: 5_000, what: "its last use" });
  const r = profileRig("acme.web", { closeLink: () => link });
  const { link } = fakeLink(r.w, r.order);
  try {
    await r.start();
    const t0 = r.w.now;
    // The part's view: the Linux Chrome takes the wait's input and does nothing with it.
    const view: ProfileChromeView = r.chrome;
    assert.equal(await view.stop("idle", { last, cut: () => false }), true);
    assert.deepEqual(r.order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(Number(r.order[1].split(" at ")[1]) - t0 < CLOSE_SETTLE_MS + 200, "no wait on Linux");
  } finally { r.w.close(); }
  const w = new World();
  const order: string[] = [];
  let pid = 0;
  const unitLink = fakeLink(w, order).link;
  try {
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 176 }, closeLink: () => unitLink, kill: (p, s) => { if (Math.abs(p) === pid) order.push(`${s} at ${w.now}`); w.kill(p, s); } }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    assert.equal(await u.start(), true);
    pid = u.chromeId()!.pid;
    let t0 = w.now;
    assert.equal(await u.stop({ why: "idle", last }), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(Number(order[1].split(" at ")[1]) - t0 < CLOSE_SETTLE_MS + 200, "the unit: no wait on Linux");
    order.length = 0;
    const paths = blanketPaths(w.paths.state, LINK);
    const chrome = new BlanketChrome({
      paths, procs: w.procs, log: (l) => w.logs.push(l), launch: (extra) => u.blanketLaunch(paths.profile, paths.home, extra), proxy: new FakeProxy(), watchMs: 5,
      hostFiles: () => {}, spawn: (a, e) => w.spawn(a, e), kill: (p, s) => { if (Math.abs(p) === pid) order.push(`${s} at ${w.now}`); w.kill(p, s); },
      clock: () => w.now, sleep: (ms) => w.sleep(ms), closeLink: () => unitLink,
    });
    await u.startForBlanket();
    await chrome.start("bl");
    pid = chrome.chromeId()!.pid;
    t0 = w.now;
    assert.equal(await chrome.stop({ why: "idle", last }), true);
    assert.deepEqual(order.map((x) => x.split(" at ")[0]), ["close_all", "SIGTERM"]);
    assert.ok(Number(order[1].split(" at ")[1]) - t0 < CLOSE_SETTLE_MS + 200, "the blanket Chrome: no wait on Linux");
    assert.ok(!w.logs.some((l) => l.includes("the stop waits")), "no line of a wait");
  } finally { w.close(); }
});
