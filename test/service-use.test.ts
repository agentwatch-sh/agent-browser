// The start and the stop by use (board ab-v16.94.11; the operator's answer Q5 on board item ab-1n8; the self-contained
// design, sections 5.1, 5.6 and 19; C12 and C11): Chrome and Xvfb start at the first use and stop when no agent used the
// browser for the grace time, while the service's doors run at all times. The Chrome unit runs on the fake world of
// test/fake-unit-world.ts (no real Xvfb or Chrome); the use signal is the test's own where the rule is the part's, and the
// service's real one where the wiring is tested. The endpoint's and the MCP path's waits run on their real servers.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import * as Endpoint from "../src/relay/endpoint.ts";
import { leaseRefusalText } from "../src/relay/lease.ts";
import { CLOSE, NOT_READY } from "../src/relay/model.ts";
import { sessionRefusal, type PeerReader } from "../src/relay/peer.ts";
import { ControlDoor } from "../src/service/control.ts";
import { linkPeerCheck, WHY } from "../src/service/link/peer.ts";
import { MCP_TEXT, type McpReadiness } from "../src/service/mcp/admission.ts";
import { McpPort, type McpHandler } from "../src/service/mcp/port.ts";
import type { McpReader, TcpLine } from "../src/service/mcp/proc.ts";
import { Stage1a, startService } from "../src/service/service.ts";
import { Stage1c } from "../src/service/stage1c.ts";
import { Owner, type UnitState } from "../src/service/unit/owner.ts";
import * as Part from "../src/service/unit/part.ts";
import { writeJsonDurable } from "../src/service/unit/record.ts";
import type { ReceiverPort } from "../src/service/receiver.ts";
import { RECEIVER_ID } from "../src/service/package/pins.ts";
import { RECEIVER_OFF_SEND_TEXT } from "../src/service/signin/send-text.ts";
import { DAEMON_HELLO, daemonClient, sleep, type DaemonClient } from "./fake-daemon.ts";
import { FakeReceiver, harness, lineOf, raw, until } from "./fake-bridge.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const TOKEN = { kind: "token", user: "ann", via: "cli" };
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const MIN = 60_000;
const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
// The part's names by a namespace (so each test fails on its own where a name is missing).
const { STATE_TEXTS, UnitPart } = Part;
const P = Part as Record<string, any>;
const IDLE_STOP_DEFAULT_MINUTES: number = P.IDLE_STOP_DEFAULT_MINUTES, IDLE_STOP_MAX_MINUTES: number = P.IDLE_STOP_MAX_MINUTES, USE_RETRY_MS: number = P.USE_RETRY_MS, USE_WAIT_MS: number = P.USE_WAIT_MS;
const useFailed = (reason: string): string => P.useFailed(reason);
const idleStopMinutes = (v: unknown): number | null => P.idleStopMinutes(v);
const GOOGLE = { ...CONFIG, chrome_bin: null };
const CONTROL_OFF: string = (Endpoint as Record<string, any>).CONTROL_OFF, NO_SITES: string = (Endpoint as Record<string, any>).NO_SITES;

// ------------------------------------------------------------------ the part's rig: the fake world, a use signal of the test

type Use = { now: string[]; lastRequest: number | null };
type Rig = { w: World; part: Part.UnitPart; tools: FakeTools; door: ControlDoor; logs: string[]; owns: { yes: boolean }; use: Use; c: DaemonClient; close: () => Promise<void> };
async function rig(o: { before?: (w: World, tools: FakeTools) => void; watchLimitMs?: number; useWaitMs?: number; sleep?: (w: World, ms: number) => Promise<void>; early?: Record<string, unknown> } = {}): Promise<Rig> {
  const w = new World();
  const tools = new FakeTools();
  o.before?.(w, tools);
  const logs: string[] = [];
  const owns = { yes: true };
  const use: Use = { now: [], lastRequest: null };
  let handler!: Stage1a;
  const part = new UnitPart({
    paths: w.paths, procs: w.procs, tools, log: (l) => logs.push(l),
    owner: new Owner(async () => (owns.yes ? ACTIVE : { ...ACTIVE, active: "inactive" }), (l) => logs.push(l)),
    endpoint: () => ({ form: "pidfd" }), sessionsComplete: () => handler.sessionsComplete,
    unit: { ...w.deps(tools, { displays: { first: 173, last: 175 }, ...(o.sleep ? { sleep: (ms: number) => o.sleep!(w, ms) } : {}) }) },
    clock: () => w.now, wall: () => Date.UTC(2026, 10, 11, 12, 0, 0) + w.now - 1_000_000,
    superviseMs: 10, watchMs: 5, watchLimitMs: o.watchLimitMs ?? 100 * 3_600_000, firstCheckMs: 100 * 3_600_000,
    use: { now: () => [...use.now], quietFor: () => (use.lastRequest === null ? Infinity : w.now - use.lastRequest) },
    usePollMs: 2, useWaitMs: o.useWaitMs,
  });
  handler = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part] });
  const dir = tempDir("ab-use-");
  const door = await ControlDoor.open({ path: join(dir, "control.sock"), admit: async () => ({ ok: true }), handler, log: (l) => logs.push(l) });
  if (o.early) await handler.handle({ ...CONFIG, ...o.early } as any);
  await part.begin();
  const c = await daemonClient(door.path);
  await c.next();
  c.send(DAEMON_HELLO);
  return { w, part, tools, door, logs, owns, use, c, close: async () => { c.end(); await part.stop(); await door.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); } };
}
let n = 0;
const req = (c: DaemonClient, op: string, by: object, fields: object = {}) => { const id = `q${++n}`; c.send({ t: "req", id, op, by, ...fields }); return c.answer(id, 10_000); };
const status = async (c: DaemonClient) => (await req(c, "status", DAEMON)).data;
const events = (c: DaemonClient, ev?: string) => c.lines.filter((l) => l.t === "ev" && (ev === undefined || l.ev === ev));
const config = async (r: Rig, fields: object = {}) => { r.c.send({ ...CONFIG, id: `cfg${++n}`, ...fields }); await r.c.answer(`cfg${n}`); };
/** Some checks of the watch (its loop runs every 5 ms of real time). */
const ticks = () => sleep(40);
const running = (r: Rig) => () => r.part.unit.running();

// ------------------------------------------------------------------ rule 1: the start at a use

test("no start with no use: with a config and time passing, no Chrome and no Xvfb start, and the state stays off", async () => {
  const r = await rig();
  try {
    await config(r);
    r.w.now += 30 * MIN;
    await ticks();
    assert.equal(r.w.spawned.length, 0, "nothing started");
    const s = await status(r.c);
    assert.deepEqual([s.state, s.agent_text, s.operator_text, s.chrome_pid], ["off", STATE_TEXTS.off.agent_text, STATE_TEXTS.off.operator_text, null]);
    assert.deepEqual(events(r.c), []);
    // I2: no agent's text names a stop or a start.
    for (const t of Object.values(STATE_TEXTS)) assert.doesNotMatch(t.agent_text, /\b(stop|start|restart)/i);
    assert.match(STATE_TEXTS.off.operator_text, /starts at the next use/);
  } finally { await r.close(); }
});

test("the start at the first use: a request that needs the browser starts Chrome and Xvfb, the state is starting from its first moment, ready goes out with Chrome's pid, and the request goes on when its check says ready", async () => {
  const r = await rig();
  try {
    await config(r);
    const woke = r.part.wake(running(r));
    assert.equal(r.part.state(), "starting", "starting from the first moment");
    assert.equal(await woke, null, "the request goes on");
    const chrome = r.w.named("chromium");
    assert.equal(chrome.length, 1);
    assert.equal(r.w.named("Xvfb").length, 1);
    const ready = await r.c.next((l) => l.ev === "ready");
    assert.equal(ready.chrome_pid, chrome[0].pid, "ready carries the new Chrome's pid");
    const s = await status(r.c);
    assert.deepEqual([s.state, s.chrome_pid], ["ready", chrome[0].pid]);
    assert.ok(r.logs.includes("unit: an agent uses the agent browser; starting Chrome"));
    // A request whose check is not ready waits while Chrome runs, at most USE_WAIT_MS, then goes on (its caller answers).
    let ok = false;
    const waits = r.part.wake(() => ok);
    await sleep(20);
    assert.deepEqual(r.part.usedBy(), ["waiting"], "a waiting request is a use");
    ok = true;
    assert.equal(await waits, null);
    assert.deepEqual(r.part.usedBy(), []);
    assert.equal(USE_WAIT_MS, 60_000);
  } finally { await r.close(); }
});

test("one start for many waiting requests: five requests at once start one Chrome and one Xvfb, with one ready event", async () => {
  const r = await rig();
  try {
    await config(r);
    const all = await Promise.all([0, 1, 2, 3, 4].map(() => r.part.wake(running(r))));
    assert.deepEqual(all, [null, null, null, null, null]);
    assert.equal(r.w.named("chromium").length, 1);
    assert.equal(r.w.spawned.filter((p) => p.argv[0].endsWith("Xvfb")).length, 1, "one Xvfb");
    assert.equal(r.w.spawned.filter((p) => p.argv[0].endsWith("chromium")).length, 1, "one Chrome");
    await sleep(20);
    assert.equal(events(r.c, "ready").length, 1);
    assert.equal(r.logs.filter((l) => l === "unit: an agent uses the agent browser; starting Chrome").length, 1);
  } finally { await r.close(); }
});

test("a use starts nothing with no config yet, or with enabled false; the request goes on at once", async () => {
  const r = await rig();
  try {
    assert.equal(await r.part.wake(running(r)), null);
    await config(r, { enabled: false });
    assert.equal(await r.part.wake(running(r)), null);
    assert.equal(r.w.spawned.length, 0);
    assert.deepEqual(events(r.c), []);
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ rule 2: the stop by use

test("the stop by use: after the grace time with no use, Chrome and Xvfb stop, the profile stays, the record says wanted false, stopped goes out with the reason idle and no by, and last_stop carries it; not one second before", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    const chrome = r.w.named("chromium")[0], xvfb = r.w.named("Xvfb")[0];
    r.w.now += IDLE_STOP_DEFAULT_MINUTES * MIN - 1000;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0, "no stop before the grace time");
    assert.ok(r.w.alive(chrome.pid));
    r.w.now += 1000;
    const st = await r.c.next((l) => l.ev === "stopped");
    assert.deepEqual(st, { t: "ev", ev: "stopped", reason: "idle" });
    assert.equal(r.w.alive(chrome.pid), false);
    assert.equal(r.w.alive(xvfb.pid), false);
    assert.ok(existsSync(r.w.paths.profile), "the profile stays on disk");
    assert.equal(JSON.parse(readFileSync(r.w.paths.unitFile, "utf8")).wanted, false);
    const s = await status(r.c);
    assert.deepEqual([s.state, s.last_stop.reason, s.last_stop.by, s.agent_text], ["off", "idle", null, STATE_TEXTS.off.agent_text]);
    assert.ok(r.logs.includes("unit: no agent used the agent browser for 10 min; stopping Chrome and Xvfb (the profile stays)"));
  } finally { await r.close(); }
});

test("the grace time counts from each start of Chrome: a start op after a long time with no Chrome is not stopped at once", async () => {
  const r = await rig();
  try {
    await config(r);
    r.w.now += 60 * MIN;
    await ticks();
    assert.deepEqual(await req(r.c, "start", TOKEN), { t: "res", id: `q${n}`, ok: true, data: {} });
    await ticks();
    r.w.now += 10 * MIN - 1000;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0, "no stop before the grace time after the start");
    r.w.now += 1000;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "idle");
  } finally { await r.close(); }
});

test("no stop while a client is connected or a request or a send runs; the grace time counts from the last use, also from a request between two checks", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    for (const source of ["client", "request", "send", "mcp"]) {
      r.use.now = [source];
      r.w.now += 30 * MIN;
      await ticks();
      assert.equal(events(r.c, "stopped").length, 0, `no stop while a ${source} uses the browser`);
      assert.deepEqual(r.part.usedBy(), [source]);
    }
    r.use.now = [];
    r.w.now += 9 * MIN;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0, "the grace time counts from the last use");
    // A request that came and went between two checks (the time since the last request or send).
    r.use.lastRequest = r.w.now;
    r.w.now += 9 * MIN;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0, "the grace time counts from the last request");
    r.w.now += MIN;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "idle");
  } finally { await r.close(); }
});

test("a request during the stop by use waits for the stop's end, then starts Chrome again (one stop, then one start with a new pid)", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    const first = r.w.named("chromium")[0];
    // The stop holds until the test lets it go on, so a request comes while it runs.
    const stop = r.part.unit.stop.bind(r.part.unit);
    let go!: () => void;
    const held = new Promise<void>((x) => { go = x; });
    r.part.unit.stop = async () => { await held; return stop(); };
    r.w.now += 10 * MIN;
    await until(() => r.part.idleStopping, "the stop by use to run");
    const woke = r.part.wake(running(r));
    await sleep(20);
    assert.equal(r.w.named("chromium")[0].pid, first.pid, "the request waits while the stop runs");
    assert.deepEqual(r.part.usedBy(), ["waiting"]);
    assert.equal(r.part.state(), "starting", "the state reads starting while a request waits for the stop's end (review-120 note 6)");
    go();
    assert.equal(await woke, null);
    assert.equal(r.part.idleStopping, false);
    const second = r.w.named("chromium");
    assert.equal(second.length, 1);
    assert.notEqual(second[0].pid, first.pid, "a new Chrome");
    assert.equal(r.w.alive(first.pid), false);
    await r.c.next((l) => l.ev === "ready" && l.chrome_pid === second[0].pid);
    const evs = events(r.c).filter((l) => l.ev === "stopped" || l.ev === "ready").map((l) => `${l.ev} ${l.reason ?? l.chrome_pid}`);
    assert.deepEqual(evs, [`ready ${first.pid}`, "stopped idle", `ready ${second[0].pid}`]);
  } finally { await r.close(); }
});

test("the grace time: status gives it (default 10 min); config's idle_stop_minutes sets it (a whole number from 1 to 1440, else 10, with a log line); the stop comes after it", async () => {
  const r = await rig();
  try {
    assert.equal((await status(r.c)).idle_stop_minutes, 10);
    await config(r, { idle_stop_minutes: 3 });
    assert.equal((await status(r.c)).idle_stop_minutes, 3);
    await r.part.wake(running(r));
    r.w.now += 3 * MIN - 1000;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0);
    r.w.now += 1000;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "idle");
    for (const bad of [0, 1441, 2.5, "5", -1, true]) {
      await config(r, { idle_stop_minutes: bad });
      assert.equal((await status(r.c)).idle_stop_minutes, 10, JSON.stringify(bad));
    }
    assert.equal(r.logs.filter((l) => l === "unit: config's idle_stop_minutes is not a whole number from 1 to 1440; the grace time is 10 min").length, 6);
    await config(r, { idle_stop_minutes: null });
    await config(r, { idle_stop_minutes: 1440 });
    assert.equal((await status(r.c)).idle_stop_minutes, 1440);
    await config(r);
    assert.equal((await status(r.c)).idle_stop_minutes, 10, "a config with no key: the default");
    assert.deepEqual([idleStopMinutes(1), idleStopMinutes(IDLE_STOP_MAX_MINUTES), idleStopMinutes(1441), idleStopMinutes(0)], [1, 1440, null, null]);
  } finally { await r.close(); }
});

test("the owner rule comes before the stop by use: a service that no longer owns stops nothing", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    r.owns.yes = false;
    r.w.now += 11 * MIN;
    await ticks();
    assert.equal(events(r.c, "stopped").length, 0);
    assert.equal(r.w.named("chromium").length, 1, "Chrome stays for the next owner");
    assert.ok(r.logs.some((l) => /before the stop of an unused browser/.test(l)) || r.logs.some((l) => /before the supervisor's check/.test(l)));
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ rule 3: C12's needs (update, failed start)

test("an update that waits shows as pending in status and in the chrome event; it moves at the stop by use: the next start runs the newer copy", async () => {
  const r = await rig({ before: (_w, tools) => { tools.versions = ["157.0.7000.1-1"]; } });
  try {
    await config(r, { chrome_bin: null });
    await r.part.wake(running(r));
    assert.equal((await status(r.c)).chrome_version, "157.0.7000.1-1");
    r.part.updater.noteGood("157.0.7000.1-1");
    r.tools.versions.push("158.0.7100.1-1");
    (r.part.updater as any).ready = "158.0.7100.1-1";
    await r.c.next((l) => l.ev === "chrome" && l.update === "pending");
    assert.equal((await status(r.c)).update, "pending");
    r.w.now += 10 * MIN;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "idle");
    assert.ok(r.logs.includes("update: the agent browser stopped with no use; its next start runs Google Chrome 158.0.7100.1-1"));
    assert.equal((await status(r.c)).update, null, "no Google Chrome runs");
    await r.part.wake(running(r));
    await ticks();
    const s = await status(r.c);
    assert.equal(s.chrome_version, "158.0.7100.1-1", "the next start runs the newer copy");
    assert.equal(s.update, "moving", "the new copy is on its probation until its receiver confirms");
  } finally { await r.close(); }
});

test("a start that fails at the first use: the request gets the start's error with its reason; stopped(start_failed) goes out once for the run of failures; the requests of the next 10 s get the error at once with no new start; a start that works ends the run", async () => {
  const r = await rig();
  try {
    await config(r, { chrome_bin: "/usr/bin/nochromium" });
    const text = useFailed("Chromium not found: /usr/bin/nochromium");
    assert.equal(text, "The agent browser could not get ready: Chromium not found: /usr/bin/nochromium.");
    assert.equal(await r.part.wake(running(r)), text);
    await r.c.next((l) => l.ev === "stopped");
    assert.deepEqual(events(r.c, "stopped"), [{ t: "ev", ev: "stopped", reason: "start_failed" }]);
    const s = await status(r.c);
    assert.deepEqual([s.state, s.last_stop.reason, s.last_stop.by], ["off", "start_failed", null]);
    assert.ok(s.operator_text.endsWith("The last start at an agent's use failed: Chromium not found: /usr/bin/nochromium."), s.operator_text);
    assert.equal(s.agent_text, STATE_TEXTS.off.agent_text, "the agent's text gets no sentence");
    const tries = () => r.logs.filter((l) => l === "unit: an agent uses the agent browser; starting Chrome").length;
    assert.equal(await r.part.wake(running(r)), text, "the same error at once");
    assert.equal(tries(), 1, "no new start in the next 10 s");
    r.w.now += USE_RETRY_MS;
    assert.equal(await r.part.wake(running(r)), text);
    assert.equal(tries(), 2, "a new start after 10 s");
    await sleep(20);
    assert.equal(events(r.c, "stopped").length, 1, "one stopped event for the run of failures");
    await config(r);
    assert.equal(await r.part.wake(running(r)), null, "a start that works (a changed config cleared the hold-off)");
    assert.ok(!(await status(r.c)).operator_text.includes("The last start at an agent's use failed"));
    await req(r.c, "stop", TOKEN);
    await config(r, { chrome_bin: "/usr/bin/nochromium" });
    assert.equal(await r.part.wake(running(r)), text);
    await until(() => events(r.c, "stopped").length === 3, "the third stopped event");
    assert.deepEqual(events(r.c, "stopped").map((l) => l.reason), ["start_failed", "stop", "start_failed"], "a new run of failures sends its own event");
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ rule 4: the supervisor and the fail-closed watch

test("a stop by use is no crash: after it the supervisor starts nothing, the fail-closed watch counts no Chrome and sends no stop, and no event goes out", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    r.w.now += 10 * MIN;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "idle");
    const spawned = r.w.spawned.length, evs = events(r.c).length;
    await sleep(200); // twenty checks of the supervisor and forty of the watch
    r.w.now += 61_000;
    await sleep(100);
    r.w.now += 60 * MIN;
    await sleep(100);
    assert.equal(r.w.spawned.length, spawned, "no restart");
    assert.equal(events(r.c).length, evs, "no event after the stop's own");
    assert.equal(r.part.watch.missingFor(), null, "the watch counts no Chrome");
    const s = await status(r.c);
    assert.deepEqual([s.state, s.last_stop.reason], ["off", "idle"], "not failed closed");
  } finally { await r.close(); }
});

test("P2: after a fail-closed stop a use starts Chrome again at most once in 60 s: in the hold-off a request gets that moment's answer at once and the state stays failed closed; a run of fail-closed stops after starts at a use sends its stopped once, until a Chrome stays up past the watch", async () => {
  // Each settle poll of a start (100 ms, virtual) takes 3 ms of real time, so the part's loop runs while a new Chrome
  // settles, before its ready() (review-185 B1: else the stale readyAt of the last Chrome is seen only on a loaded box).
  const r = await rig({ watchLimitMs: 60_000, sleep: async (w, ms) => { if (ms === 100) await sleep(3); w.now += ms; await new Promise((x) => setImmediate(x)); } });
  try {
    await config(r);
    const spawns = () => r.w.spawned.filter((p) => p.argv[0].endsWith("chromium")).length;
    const closed = () => events(r.c).filter((l) => l.ev === "stopped" && l.reason === "receiver_missing").length;
    await r.part.wake(running(r));
    await until(() => r.part.watch.missingFor() !== null, "the watch to count this Chrome (its first check)"); // board ab-v16.111: by its result, not a fixed 40 ms
    r.w.now += 61_000;
    await r.c.next((l) => l.ev === "stopped" && l.reason === "receiver_missing");
    const s1 = await status(r.c);
    assert.equal(s1.state, "failed closed");
    assert.match(s1.operator_text, /The next use by an agent starts it again\./);
    assert.doesNotMatch(s1.operator_text, /Browser page/);
    assert.equal(Part.FAIL_HOLD_MS, 60_000);
    // The hold-off: the request goes on at once (its caller gives that moment's 503), with no start and no wait.
    r.w.now += 59_000;
    assert.equal(await r.part.wake(running(r)), null);
    assert.deepEqual([spawns(), r.part.state(), r.part.usedBy().length], [1, "failed closed", 0], "no start in the hold-off");
    // After the hold-off, one start; its fail-closed stop is the run's second: last_stop only, no second event.
    r.w.now += 1000;
    await r.part.wake(running(r));
    assert.equal(spawns(), 2);
    const at1 = s1.last_stop.at;
    await until(() => r.part.watch.missingFor() !== null, "the watch to count this Chrome"); // board ab-v16.111: by its result, not a fixed 40 ms
    r.w.now += 61_000;
    await until(() => !r.part.unit.running(), "the second fail-closed stop");
    await sleep(30);
    assert.equal(closed(), 1, "one stopped for the run");
    const s2 = await status(r.c);
    assert.deepEqual([s2.state, s2.last_stop.reason], ["failed closed", "receiver_missing"]);
    assert.notEqual(s2.last_stop.at, at1, "last_stop carries the later stop");
    // A Chrome that stays up past the watch ends the run: the next fail-closed stop sends its stopped again.
    r.w.now += 60_000;
    await r.part.wake(running(r));
    (r.part.watch as any).d.limitMs = 10 * 60_000;
    await until(() => r.part.watch.missingFor() !== null, "the watch to count this Chrome"); // board ab-v16.111: by its result, not a fixed 40 ms
    // Up past the limit but inside the margin (review-185 B1): the run holds.
    r.w.now += 60_000 + 2000;
    await ticks();
    assert.equal((r.part as any).failRun, true, "the run holds inside RUN_END_MARGIN_MS");
    // Up past the limit and the margin (board ab-v16.111: RUN_END_MARGIN_MS): the part's check ends the run.
    r.w.now += Part.RUN_END_MARGIN_MS - 1000;
    await until(() => (r.part as any).failRun === false, "the run to end (a Chrome up past the watch)"); // board ab-v16.111
    (r.part.watch as any).d.limitMs = 60_000;
    r.w.now += 1000;
    await until(() => closed() === 2, "the stopped of a new run");
    assert.equal(r.part.unit.running(), false);
  } finally { await r.close(); }
});

test("hold_off_until: null before a stop; after a fail-closed stop the stop's time + 60 s on the wall clock, rounded up to a whole second (a stop on a whole second ends exactly 60 s later), until the hold-off ends; null while Chrome runs, also after a start early in the hold-off", async () => {
  const r = await rig();
  try {
    await config(r);
    assert.equal((await status(r.c)).hold_off_until, null, "no stop yet");
    await r.part.wake(running(r));
    assert.equal((await status(r.c)).hold_off_until, null, "Chrome runs");
    // The rig's wall clock and its clock differ by whole seconds: `past` is the stop's part of a second on the wall clock.
    const rounds = [
      { name: "a stop 0.5 s past a whole second, then a use after the hold-off", past: 500, end: 61_000 },
      { name: "a stop on a whole second, then a use after the hold-off", past: 0, end: 60_000 },
      { name: "a stop 0.5 s past a whole second, then a start early in the hold-off", past: 500, end: 61_000 },
    ];
    for (const round of rounds) {
      r.w.now = Math.ceil(r.w.now / 1000) * 1000 + 1000 + round.past;
      const at = r.w.now;
      assert.equal(await (r.part as any).failClosed("receiver_missing"), true, `${round.name}: the watch's stop`);
      assert.equal(r.w.now, at, `${round.name}: the stop takes no time on the fake clock`);
      const s = await status(r.c);
      assert.equal(s.state, "failed closed");
      // last_stop's at drops the part of a second: the end is 60 s after the stop, rounded up to a whole second.
      assert.match(s.hold_off_until, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, `${round.name}: last_stop's form`);
      assert.equal(Date.parse(s.hold_off_until) - Date.parse(s.last_stop.at), round.end, `${round.name}: rounded up, never early`);
      assert.equal(r.part.holdOffUntil(), s.hold_off_until);
      if (round.name.endsWith("a start early in the hold-off")) {
        r.w.now = at + 10_000;
        assert.equal((await req(r.c, "start", TOKEN)).ok, true);
        assert.ok(r.part.unit.running());
        assert.ok(r.w.now - at < Part.FAIL_HOLD_MS, `${round.name}: the 60 s still run`);
        assert.equal((await status(r.c)).hold_off_until, null, `${round.name}: Chrome runs`);
        continue;
      }
      r.w.now = at + Part.FAIL_HOLD_MS - 1;
      assert.ok(r.part.failClosedHold());
      assert.equal((await status(r.c)).hold_off_until, s.hold_off_until, `${round.name}: the same end until the hold-off ends`);
      r.w.now = at + Part.FAIL_HOLD_MS;
      assert.equal(r.part.failClosedHold(), false);
      assert.equal((await status(r.c)).hold_off_until, null, `${round.name}: the hold-off ended`);
      await r.part.wake(running(r));
      assert.ok(r.part.unit.running());
      assert.equal((await status(r.c)).hold_off_until, null, `${round.name}: Chrome runs again`);
    }
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ the endpoint's wait (src/relay/endpoint.ts)

test("the endpoint: an upgrade that finds the link down waits for the service's start at a use, then the checks run again and the client connects; the wait's text, when a start fails, is its 503", async () => {
  const calls: string[] = [];
  let answer: string | null = null;
  let up: (() => Promise<void>) | null = null;
  const h = await harness({ use: { stopping: () => false, wake: async (scope) => { calls.push(scope); if (answer === null) await up!(); return answer === null ? null : [503, answer]; } } });
  up = () => h.ready();
  try {
    const c = await h.connect("s1");
    assert.deepEqual(calls, ["s1"], "one wait, with the scope");
    assert.match((await c.send("Browser.getVersion")).product, /Chrome/);
    await c.close();
    h.fake.line({ t: "link", up: false });
    await until(() => h.relay.model.notReady() === NOT_READY.link, "the link to drop");
    answer = "The agent browser could not get ready: Chromium not found: /x.";
    const got = await raw(h.url("s2"));
    assert.deepEqual([got.status, got.body], [503, answer]);
    assert.deepEqual(calls, ["s1", "s2"]);
  } finally { await h.close(); }
});

test("the endpoint: no wait for the refusals that a start cannot end (an Origin, a path, an extension too old, a scope with no list); with no start at a use the link's 503 comes at once", async () => {
  const calls: string[] = [];
  const h = await harness({ use: { stopping: () => false, wake: async (scope) => { calls.push(scope); return null; } } });
  try {
    assert.equal((await raw(h.url("s1"), { Origin: "https://x.example" })).status, 403);
    assert.equal((await raw(h.url("s1").replace("/devtools/browser/s1", "/other"))).status, 404);
    h.fake.info = { bridge: 0 };
    h.fake.line({ t: "link", up: true, version: "0.1.0" });
    await until(() => h.relay.model.notReady() === NOT_READY.old, "the old extension");
    assert.deepEqual(Object.values(await raw(h.url("s1"))).slice(0, 2), [503, NOT_READY.old]);
    assert.deepEqual<string[]>(calls, [], "no wait");
  } finally { await h.close(); }
  const h2 = await harness({ use: { stopping: () => false, wake: async (scope) => { calls.push(scope); return null; } } });
  try {
    await h2.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a" }, default: null });
    const got = await raw(h2.url("s9"));
    assert.deepEqual([got.status, got.body], [503, NOT_READY.noList]);
    assert.deepEqual(calls, [], "no wait for a scope with no list");
  } finally { await h2.close(); }
  const h3 = await harness();
  try {
    const got = await raw(h3.url("s1"));
    assert.deepEqual([got.status, got.body], [503, NOT_READY.link], "the relay with no start at a use answers at once");
  } finally { await h3.close(); }
});

test("the endpoint: while the service stops Chrome for lack of use, a new upgrade counts the link as down, waits, and connects after the start", async () => {
  let stopping = true;
  const calls: string[] = [];
  const h = await harness({ use: { stopping: () => stopping, wake: async (scope) => { calls.push(scope); stopping = false; return null; } } });
  try {
    await h.ready(lineOf(["a.example"]));
    const c = await h.connect("s1");
    assert.deepEqual(calls, ["s1"], "the upgrade waited");
    await c.close();
    await h.connect("s1");
    assert.deepEqual(calls, ["s1"], "no wait when no stop runs");
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ the MCP path's wait (src/service/mcp/port.ts)

const V = JSON.parse(readFileSync(new URL("./vectors/endpoint.json", import.meta.url), "utf8"));
const UID: number = V.mcpService.uid;
const T = V.mcpTokens;
type P = { pid: number; ppid: number; start: number; state: string; cgroup: string | null };
/** A reader of the vectors' linux world: each client gets its line, its inode and its holders (as in service-mcp-port.test.ts). */
class WorldReader implements McpReader {
  readonly w = new Map<number, P>(V.procs.filter((p: any) => p.world === "linux").map((p: any) => [p.pid, p]));
  service = "";
  private readonly conns = new Map<string, { inode: number; holders: number[] }>();
  private next = 90000;
  readonly pending: number[][] = [];
  accepted(client: string): void { this.conns.set(client, { inode: (this.next += 10), holders: this.pending.shift() ?? [] }); }
  tcp(): TcpLine[] {
    const out: TcpLine[] = [{ local: this.service, remote: "0.0.0.0:0", uid: UID, inode: 80000 }];
    for (const [client, c] of this.conns) out.push({ local: this.service, remote: client, uid: UID, inode: c.inode + 1 }, { local: client, remote: this.service, uid: UID, inode: c.inode });
    return out;
  }
  holders(inode: number): number[] { for (const c of this.conns.values()) if (c.inode === inode) return [...c.holders]; return []; }
  proc(pid: number) { const p = this.w.get(pid); return p ? { ppid: p.ppid, start: p.start, state: p.state } : null; }
  cgroup(pid: number) { return this.w.get(pid)?.cgroup ?? null; }
}
const OK = "the stub transport admits this request";
/**
 * The port with a stub handler: a request with the header `x-tool` stands for a tool call (`call`: a browser tool, else
 * the tool's name), so the stub calls its browser gate first with the tool (as the transport does) and answers only when
 * the gate says go on; every other request stands for one that needs no browser.
 */
async function mcpPort(readiness: () => McpReadiness, use: { refusal(scope: string): string | null; wake(scope: string, tool?: string): Promise<string | null> }) {
  const r = new WorldReader();
  const seen: string[] = [], forwarded: string[] = [];
  const handler: McpHandler = {
    async request(req, res, scope, browser) {
      seen.push(`${scope}${browser ? " (Chrome down)" : ""}`);
      const tool = req.headers["x-tool"];
      if (typeof tool === "string" && browser && !(await browser(tool === "call" ? "browser_tabs" : tool))) return;
      forwarded.push(scope);
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": Buffer.byteLength(OK) }).end(OK);
    },
    endSessions() {},
  };
  const port = await McpPort.open({ listen: { port: 0 }, handler, readiness, use, log: () => {}, reader: r, uid: UID });
  r.service = `127.0.0.1:${port.port}`;
  port.listener.prependListener("connection", (s: Socket) => r.accepted(`127.0.0.1:${s.remotePort}`));
  port.setSessions({ sessions: V.mcpSnapshots.tokens.sessions } as any);
  const ask = async (tool: boolean | string = false): Promise<{ status: number; body: string }> => {
    r.pending.push([3102]);
    const s = connect({ host: "127.0.0.1", port: port.port });
    s.on("error", () => {});
    let buf = "";
    s.on("data", (d) => { buf += d; });
    s.write(`GET /mcp/md-lead HTTP/1.1\r\nhost: 127.0.0.1:${port.port}\r\nauthorization: Bearer ${T.leadRun2.token}\r\n${tool ? `x-tool: ${tool === true ? "call" : tool}\r\n` : ""}\r\n`);
    await until(() => /\r\n\r\n/.test(buf) && buf.length >= buf.indexOf("\r\n\r\n") + 4 + Number(/content-length: (\d+)/i.exec(buf)?.[1] ?? 0), "the answer", 10_000);
    s.destroy();
    return { status: Number(buf.split(" ")[1]), body: buf.slice(buf.indexOf("\r\n\r\n") + 4) };
  };
  return { port, seen, forwarded, ask, reader: r };
}

test("O1: while Chrome is down, an MCP request that needs no browser passes step 8 with no start; a tool call starts Chrome through its gate, steps 3 to 8 run again, and the handler answers; a failed start's text is the 503 of step 8; the service's own refusal comes at once", async () => {
  let ready: McpReadiness = { controlOff: false, notReady: NOT_READY.link, sites: null };
  const wakes: string[] = [];
  let answer: string | null = null, refusal: string | null = null;
  const p = await mcpPort(() => ready, { refusal: () => refusal, wake: async (scope) => { wakes.push(scope); await sleep(30); if (answer === null) ready = { controlOff: false, notReady: null, sites: 2 }; return answer; } });
  try {
    assert.deepEqual(await p.ask(), { status: 200, body: OK }, "a request that needs no browser");
    assert.deepEqual([wakes, p.seen], [[], ["md-lead (Chrome down)"]], "no start");
    assert.deepEqual(await p.ask(true), { status: 200, body: OK }, "a tool call");
    assert.deepEqual(wakes, ["md-lead"], "the tool call started Chrome");
    ready = { controlOff: false, notReady: NOT_READY.allowlist, sites: null };
    answer = "The agent browser could not get ready: Xvfb not found on PATH.";
    assert.deepEqual(await p.ask(true), { status: 503, body: answer });
    refusal = NOT_READY.noList;
    assert.deepEqual(await p.ask(), { status: 503, body: NOT_READY.noList }, "the service's own refusal, at once");
    assert.equal(wakes.length, 2);
  } finally { await p.port.stop(); }
});

test("the MCP path: no start for control off, an extension too old, or a browser tool of a scope with no list while Chrome runs (board ab-v16.104: that tool passes step 8)", async () => {
  const calls: string[] = [];
  for (const [ready, status, body] of [
    [{ controlOff: true, notReady: NOT_READY.link, sites: null }, 503, MCP_TEXT.controlOff],
    [{ controlOff: false, notReady: NOT_READY.old, sites: null }, 503, NOT_READY.old],
    [{ controlOff: false, notReady: null, sites: null }, 200, OK],
  ] as [McpReadiness, number, string][]) {
    const p = await mcpPort(() => ready, { refusal: (scope) => { calls.push(`refusal ${scope}`); return null; }, wake: async (scope) => { calls.push(scope); return null; } });
    try { assert.deepEqual(await p.ask(true), { status, body }); } finally { await p.port.stop(); }
  }
  assert.deepEqual(calls, []);
});

test("board ab-v16.104: a scope with no list, or a list with no site, passes step 8 for every request: a request that needs no browser, a PageFetch call and a browser tool's call go on, and a tool call while Chrome is down starts it with its tool", async () => {
  for (const sites of [null, 0]) {
    const calls: string[] = [];
    let ready: McpReadiness = { controlOff: false, notReady: null, sites };
    const use = {
      refusal: (scope: string) => { calls.push(`refusal ${scope}`); return null; },
      wake: async (scope: string, tool?: string) => { calls.push(`wake ${scope} ${tool}`); ready = { controlOff: false, notReady: null, sites }; return null; },
    };
    // Chrome runs.
    let p = await mcpPort(() => ready, use);
    try {
      assert.deepEqual(await p.ask(), { status: 200, body: OK }, `a request that needs no browser (sites ${sites})`);
      assert.deepEqual(await p.ask("PageFetch"), { status: 200, body: OK }, "a PageFetch call");
      assert.deepEqual(await p.ask(true), { status: 200, body: OK }, "a call of a browser tool");
      assert.deepEqual([p.forwarded, calls], [["md-lead", "md-lead", "md-lead"], []], "no start while Chrome runs");
    } finally { await p.port.stop(); }
    // Chrome is down: the service's own refusal comes first; each tool call starts Chrome with its tool, then passes.
    ready = { controlOff: false, notReady: NOT_READY.link, sites: null };
    p = await mcpPort(() => ready, use);
    try {
      assert.deepEqual(await p.ask(), { status: 200, body: OK }, "a request that needs no browser, with no start");
      assert.deepEqual(calls, ["refusal md-lead"]);
      assert.deepEqual(await p.ask("PageFetch"), { status: 200, body: OK }, "a PageFetch call starts Chrome, then passes");
      assert.deepEqual(calls, ["refusal md-lead", "refusal md-lead", "wake md-lead PageFetch"]);
      ready = { controlOff: false, notReady: NOT_READY.link, sites: null };
      assert.deepEqual(await p.ask(true), { status: 200, body: OK }, "a browser tool's call starts Chrome, then steps 3 to 8 run again and pass");
      assert.deepEqual(calls.slice(3), ["refusal md-lead", "wake md-lead browser_tabs"], "the gate gives the service the tool");
      assert.deepEqual(p.forwarded, ["md-lead", "md-lead", "md-lead"]);
    } finally { await p.port.stop(); }
  }
});

test("a send needs the browser: each import calls the start at a use before its wait for the receiver", async () => {
  const dir = tempDir("ab-use-send-");
  let up = false;
  let events: { up(): void } | null = null;
  const port: ReceiverPort = {
    attach: (e) => { events = e; }, isUp: () => up,
    request: async () => ({ cookies_set: 1, errors: [] }), allowlist() {}, endScope() {},
  };
  let woke = 0;
  const s = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), receiver: port, log: () => {}, wake: async () => { woke++; setTimeout(() => { up = true; events!.up(); }, 20); return null; } });
  try {
    s.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [], remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
    const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
    const a = await s.ops.import({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any);
    assert.equal(woke, 1, "one start at a use for the send");
    assert.equal((a as any).data?.cookies_set, 1, JSON.stringify(a));
  } finally { s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the service's wiring (service.ts)

const HELLO = { t: "hello", v: 2, version: "0.3.6", channels: ["main", "bridge"], features: ["scopes"] };
/** This process's start time (field 22 of /proc/self/stat): the root of the test's session. */
const myStart = () => { const st = readFileSync("/proc/self/stat", "latin1"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]); };

test("the service: an upgrade of a live session's scope while Chrome does not run starts it and waits; the client then connects; the use signal names the client, a running request and a running send; a scope that is no live session, or control off, starts nothing", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-use-svc-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  mkdirSync(join(dir, "lists"));
  writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["a.example"], repo: "owner/repo" }));
  const tools = new FakeTools();
  const logs: string[] = [];
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000, usePollMs: 5 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true, pid: 4242 }) },
  });
  const shims: Socket[] = [];
  try {
    const DAEMON_CFG = { kind: "daemon", user: "ann", via: "config" };
    await s.state.handle({ ...CONFIG, by: DAEMON_CFG } as any);
    await s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [{ scope: "web-1", repo: "owner/repo", roots: [{ pid: process.pid, start: myStart() }], cgroup: null, lifetime_id: null, mcp_token: null }], remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
    const part = s.part!;
    assert.deepEqual(part.usedBy(), []);
    const url = (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}`;
    // A scope that is no live session: the link's 503 at once, and no Chrome.
    const other = await raw(url("web-9"));
    assert.deepEqual([other.status, other.body], [503, NOT_READY.link]);
    assert.equal(w.named("chromium").length, 0, "no start for a scope that is no live session");
    // The live session's upgrade waits: Chrome and Xvfb start; then "Chrome" starts the host shim, which links.
    const client = CDPConnection.connect(url("web-1"), 30_000);
    await until(() => w.named("chromium").length === 1, "Chrome to start", 10_000);
    const fr = new FakeReceiver();
    const shim = connect(join(dir, "link.sock"));
    shims.push(shim);
    shim.on("error", () => {});
    let buf = "";
    const open = new Map<string, Buffer[]>();
    shim.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0;) {
        const p = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
        const key = `${p.ch ?? "main"} ${p.id}`;
        const parts = open.get(key) ?? []; parts.push(Buffer.from(p.b64, "base64")); open.set(key, parts);
        if (parts.length < p.n) continue;
        open.delete(key);
        const q = JSON.parse(Buffer.concat(parts).toString("utf8"));
        if (p.ch === "bridge") fr.output.write(`${JSON.stringify(q)}\n`);
        else if (q.op === "set_scopes") shim.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: { rules: 1, closed: 0, refused: 0 } })}\n`);
        else if (q.op === "import") setTimeout(() => shim.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: { cookies_set: 0, errors: [] } })}\n`), 300);
      }
    });
    fr.input.on("data", (d) => shim.write(d));
    await new Promise((r) => shim.once("connect", r));
    shim.write(`${JSON.stringify(HELLO)}\n`);
    const cdp = await client;
    assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
    assert.ok(logs.includes("unit: an agent uses the agent browser; starting Chrome"));
    assert.ok(part.usedBy().includes("client"), "an open client connection of the agent door");
    // A client's message that runs: the fake receiver holds the answer of its bridge call. The model's own bridge calls
    // are no use (review-120 B2).
    const model = (s.agent as any).relay.model;
    fr.op = (q) => (q.op === "tabs.query" ? new Promise(() => {}) : undefined);
    void model.bridge.call("tabs.query", [{}]).catch(() => {});
    await until(() => (s.carrier as any).inFlight() > 0, "the model's own call in flight");
    assert.ok(!part.usedBy().includes("request"), "a bridge call of the model's own that runs is no use");
    fr.op = (q) => (q.op === "tabs.query" || q.op === "tabs.create" || q.op === "windows.create" ? new Promise(() => {}) : undefined);
    void cdp.send("Target.createTarget", { url: "about:blank" }).catch(() => {});
    await until(() => part.usedBy().includes("request"), "the client's request");
    // A send that runs.
    const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
    const sending = s.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any);
    await until(() => part.usedBy().includes("send"), "the send");
    await sending;
    await cdp.close();
    // Control off: a use starts nothing.
    await s.state.handle({ ...CONFIG, control: false, by: DAEMON_CFG } as any);
    await part.stopBrowser(null);
    shim.destroy(); // Chrome's host shim ends with Chrome
    await until(() => model.notReady() !== null, "the link to drop");
    const off = await raw(url("web-1"));
    assert.equal(off.status, 503);
    assert.equal(w.named("chromium").length, 0, "no start with control off");
  } finally { for (const x of shims) x.destroy(); await s.stop(); }
});

test("the service with its MCP path: an MCP tool call that runs is a use, an open MCP session is none; the MCP path has the start at a use; its readiness counts a stop by use that runs as a link that is down", { skip: process.platform !== "linux", timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-use-mcp-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    mcp: { listen: { port: 0 } },
  });
  try {
    const port = s.mcp!.mcpPort as any;
    const readiness = port.o.readiness as (scope: string) => McpReadiness;
    const model = (s.agent as any).relay.model;
    model.notReady = () => null;
    assert.equal(readiness("web-1").notReady, null);
    (s.part as any).idleStop = Promise.resolve();
    assert.equal(readiness("web-1").notReady, NOT_READY.link, "a stop by use that runs");
    (s.part as any).idleStop = null;
    assert.equal(typeof port.o.use?.wake, "function", "the MCP path has the start at a use");
    // An open MCP session is no use; a tool call that runs is (the daemon lead's P1).
    assert.deepEqual(s.part!.usedBy(), []);
    const tr = s.mcp!.mcpTransport as any;
    tr.size = () => 1;
    assert.deepEqual(s.part!.usedBy(), [], "an open MCP session is no use");
    tr.activity = () => ({ calls: 1, quietFor: 0 });
    assert.deepEqual(s.part!.usedBy(), ["mcp"], "a tool call that runs");
  } finally { await s.stop(); }
});

// ------------------------------------------------------------------ review-120: the rig of the real service with its link

/** A shim on the link socket for the fake Chrome, with a fresh fake receiver behind it (its bridge), that answers channel main. */
function shimOn(path: string, o: { holdImport?: boolean; laterConfirmMs?: number } = {}) {
  const fr = new FakeReceiver();
  const s = connect(path);
  const main: any[] = [];
  s.on("error", () => {});
  let buf = "";
  const open = new Map<string, Buffer[]>();
  s.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const p = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const key = `${p.ch ?? "main"} ${p.id}`;
      const parts = open.get(key) ?? []; parts.push(Buffer.from(p.b64, "base64")); open.set(key, parts);
      if (parts.length < p.n) continue;
      open.delete(key);
      const q = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (p.ch === "bridge") { fr.output.write(`${JSON.stringify(q)}\n`); continue; }
      main.push(q);
      if (q.op === "set_scopes") {
        // `laterConfirmMs`: each confirm after the first comes this much later.
        const ok = () => { if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: { rules: 1, closed: 0, refused: 0 } })}\n`); };
        if (o.laterConfirmMs && main.filter((x) => x.op === "set_scopes").length > 1) setTimeout(ok, o.laterConfirmMs); else ok();
      }
      else if (q.op === "import") setTimeout(() => s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: { cookies_set: 0, errors: [] } })}\n`), o.holdImport ? 300 : 0);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify(HELLO)}\n`));
  return { s, fr, main };
}

type Svc = Awaited<ReturnType<typeof startService>> & { w: World; dir: string; logs: string[]; shims: ReturnType<typeof shimOn>[]; url: (scope: string) => string; sessions: (items: any[]) => Promise<void>; peerOf: { parent: number } };
/** The pid of each shim for the link's real peer check (svc's `realPeer`); its parent is `peerOf.parent`. */
const SHIM_PID = 4242;
/**
 * The real service on the fake world, with its link (a fake peer check of the shim), and a host of the fake Chrome: each
 * fake Chrome that starts gets a shim on the link, which ends with it. `lists`: the list files of the test. `realPeer`:
 * the link's real peer check (peer.ts) over a reader of the fake world, where each shim is SHIM_PID and its parent is
 * `peerOf.parent` (the host sets it to the Chrome that it makes the shim for). `superviseMs`: the supervisor's check.
 */
async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: { lists: Record<string, string[]>; mcp?: boolean; shim?: { laterConfirmMs?: number }; linkDownMs?: number; realPeer?: boolean; superviseMs?: number; triggeredJobs?: boolean }): Promise<Svc> {
  const w = new World();
  const dir = tempDir("ab-use-r1-");
  mkdirSync(join(dir, "lists"));
  for (const [name, allow] of Object.entries(o.lists)) writeFileSync(join(dir, "lists", `${name}.json`), JSON.stringify({ allow, repo: name.replace(".", "/") }));
  const tools = new FakeTools();
  const logs: string[] = [];
  const peerOf = { parent: 0 };
  let partOf: { unit: { chromeId(): { pid: number; start: number | null } | null } } | null = null;
  const reader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM_PID ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const peer = o.realPeer
    ? linkPeerCheck({ reader, chrome: () => partOf?.unit.chromeId() ?? null, profile: w.paths.profile, cmdline: (pid) => (pid === SHIM_PID ? ["/state/host.sh", "chrome-extension://x/"] : w.procs.cmdline(pid)) })
    : async () => ({ ok: true as const, pid: 4242 });
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20, ...(o.superviseMs ? { superviseMs: o.superviseMs } : {}) } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer },
    ...(o.mcp ? { mcp: { listen: { port: 0 } } } : {}),
    ...(o.triggeredJobs ? { triggeredJobs: { timeMachine: null, autoStart: false } } : {}),
  });
  partOf = s.part;
  const shims: ReturnType<typeof shimOn>[] = [];
  let pid = 0;
  // `linkDownMs`: the link of a Chrome that ended goes down that much later (a loaded box's late link down).
  const late = new Set<NodeJS.Timeout>();
  const host = setInterval(() => {
    const c = w.named("chromium")[0];
    if (c && c.pid !== pid) { pid = c.pid; peerOf.parent = c.pid; shims.at(-1)?.s.destroy(); shims.push(shimOn(join(dir, "link.sock"), o.shim)); }
    else if (!c && pid !== 0) {
      pid = 0;
      const shim = shims.at(-1);
      if (!o.linkDownMs) shim?.s.destroy();
      else { const tm = setTimeout(() => { late.delete(tm); shim?.s.destroy(); }, o.linkDownMs); late.add(tm); }
    }
  }, 5);
  t.after(async () => { clearInterval(host); for (const tm of late) clearTimeout(tm); for (const x of shims) x.s.destroy(); await s.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); });
  await s.state.handle({ ...CONFIG, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  const sessions = async (items: any[]) => { await s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: items, remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any); };
  return Object.assign(s, { w, dir, logs, shims, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}`, sessions, peerOf });
}
const me = () => [{ pid: process.pid, start: myStart() }];
const session = (scope: string, repo: string, roots: { pid: number; start: number }[], extra: object = {}) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null, ...extra });
const starts = (x: Svc) => x.logs.filter((l) => l === "unit: an agent uses the agent browser; starting Chrome").length;

test("C13's O25: the stop of a Chrome that keeps the history for a job holds as the stop by use does: an upgrade during it waits for its end, then starts Chrome again and connects to the new Chrome", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, triggeredJobs: true });
  const part = x.part!;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const first = await CDPConnection.connect(x.url("web-1"), 30_000);
  await first.close();
  const pid1 = x.w.named("chromium")[0].pid;
  // A Chrome that keeps the history (as an adopted one does), and a stop that holds until the test lets it go on.
  part.unit.history = () => "kept";
  const stop = part.unit.stop.bind(part.unit);
  let go!: () => void;
  const held = new Promise<void>((r) => { go = r; });
  part.unit.stop = async (...a: Parameters<typeof stop>) => { await held; return stop(...a); };
  await until(() => part.usedBy().length === 0, "no use");
  const restarted = (x.jobs!.engine as any).browser.restart(() => true) as Promise<string | null>;
  await until(() => part.idleStopping, "the stop for the job's history to run", 10_000);
  let connected = false;
  const second = CDPConnection.connect(x.url("web-1"), 30_000).then((c) => { connected = true; return c; });
  await sleep(300);
  assert.equal(connected, false, "the upgrade waits while the stop runs");
  assert.equal(starts(x), 1);
  go();
  assert.equal(await restarted, null);
  const c = await second;
  try {
    assert.match((await c.send("Browser.getVersion")).product, /Chrome/);
    assert.equal(starts(x), 2, "the upgrade started Chrome again after the stop");
    assert.equal(x.w.alive(pid1), false, "the old Chrome stopped");
    assert.notEqual(x.w.named("chromium")[0].pid, pid1, "a new Chrome");
    assert.ok(x.logs.some((l) => l.startsWith("unit: stopping Chrome for a triggered job")));
  } finally { await c.close(); }
});

test("B1: while Chrome is off, the service's own checks come at once with no start and no wait: a process of web-1 at web-2's path gets the session's 403, a scope that no confirm can name or that has no list the no-list 503; their retries never start Chrome nor count as a use; only an upgrade that passes every check but the link starts it", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  const part = x.part!;
  // web-1 is this process's session; web-2's session is another one (a root that is gone).
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  const view = s1c.useView.bind(s1c);
  for (let i = 0; i < 5; i++) {
    const at = Date.now();
    const other = await raw(x.url("web-2"));
    assert.deepEqual([other.status, other.body], [403, sessionRefusal(process.pid)], "the session's 403 at once");
    // A scope that no confirm can name (two live sessions share it), and a scope that the object gives no list.
    for (const v of [{ named: false, nameable: false, list: null, sites: 0 }, { named: true, nameable: true, list: null, sites: 0 }]) {
      s1c.useView = (scope: string) => (scope === "web-1" ? v : view(scope));
      const nolist = await raw(x.url("web-1"));
      assert.deepEqual([nolist.status, nolist.body], [503, NOT_READY.noList], `the no-list 503 at once (${JSON.stringify(v)})`);
    }
    // C11's order: a scope that no confirm can name gets the no-list 503 before the session check.
    s1c.useView = (scope: string) => (scope === "web-2" ? { named: false, nameable: false, list: null, sites: 0 } : view(scope));
    const unnamed = await raw(x.url("web-2"));
    assert.deepEqual([unnamed.status, unnamed.body], [503, NOT_READY.noList], "step 5 comes before step 6");
    s1c.useView = view;
    assert.ok(Date.now() - at < 2000, "no wait");
    assert.deepEqual(part.usedBy(), [], "a refused client is never held");
  }
  assert.deepEqual([x.w.named("chromium").length, starts(x)], [0, 0], "no start");
  // An upgrade that passes every check but the link starts Chrome and waits.
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  assert.equal(starts(x), 1);
  assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  await cdp.close();
  // Chrome runs: a refused client's retries (the model's own 403) are no use, so the stop by use comes.
  (part as any).idleMinutes = 0.02; // 1.2 s
  const end = Date.now() + 8000;
  while (part.unit.running() && Date.now() < end) {
    const r = await raw(x.url("web-2"));
    assert.equal(r.status, 403);
    await sleep(50);
  }
  assert.equal(part.unit.running(), false, "the retries of a refused client did not keep Chrome up");
  assert.equal((x.state.status() as any).last_stop.reason, "idle");
});

test("C12's start needs a site, on the MCP path: a session whose list is empty, or whose repo has no list, gets every tool: initialize and tools/list (with PageFetch) start nothing; while Chrome is off a browser tool's call gets the 503 at once and starts nothing, a PageFetch call that its steps 1 to 3 refuse (a box address, no url) gets its tool error at once and starts nothing, and another PageFetch call starts Chrome as a use; while Chrome runs the browser tools run; the token check stays", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const [tok, other] = control.testTokens;
  for (const lists of [{ "owner.repo": [] }, {}] as Record<string, string[]>[]) {
    const x = await svc(t, { lists, mcp: true });
    await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
    const url = `http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/web-1`;
    const post = async (body: object, sid?: string | null, token: string | null = tok.token) => {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      const text = await r.text();
      let parsed: any = null;
      try { parsed = text ? JSON.parse(text) : null; } catch {}
      return { status: r.status, sid: r.headers.get("mcp-session-id"), body: parsed, text };
    };
    const what = JSON.stringify(lists);
    const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
    // The token check stays: no token, and another session's token.
    assert.deepEqual(await post(INIT, null, null).then((r) => [r.status, r.text]), [401, MCP_TEXT.needsToken], what);
    assert.deepEqual(await post(INIT, null, other.token).then((r) => [r.status, r.text]), [401, MCP_TEXT.unknownToken], what);
    const init = await post(INIT);
    assert.equal(init.status, 200, `${what}: ${init.text}`);
    const tools = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, init.sid);
    assert.ok((tools.body?.result?.tools ?? []).some((x: any) => x.name === "PageFetch"), `${what}: tools/list holds PageFetch: ${tools.text.slice(0, 200)}`);
    assert.equal(starts(x), 0, "no start for initialize and tools/list");
    const tabs = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } };
    const at = Date.now();
    const r = await post(tabs, init.sid);
    assert.deepEqual([r.status, r.text], [503, NO_SITES], `${what}: browser_tabs while Chrome is off`);
    assert.ok(Date.now() - at < 2000, "at once");
    assert.deepEqual([starts(x), x.w.named("chromium").length, x.part!.usedBy(), usesOf(x)], [0, 0, [], {}], "no start, and no use");
    for (const [id, args, text] of [
      [31, { url: "http://127.0.0.1/" }, "Not fetched (refused): The host 127.0.0.1 is a loopback address; PageFetch never reaches the box itself or a private network."],
      [32, {}, "Not fetched (refused): Give the URL of a page as the argument url."],
    ] as const) {
      const at1 = Date.now();
      const no = await post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "PageFetch", arguments: args } }, init.sid);
      assert.deepEqual([no.status, no.body?.result?.isError, no.body?.result?.content?.[0]?.text], [200, true, text], `${what}: ${no.text}`);
      assert.ok(Date.now() - at1 < 2000, "at once");
      assert.deepEqual([starts(x), x.w.named("chromium").length, x.w.named("Xvfb").length, x.part!.usedBy(), usesOf(x)], [0, 0, 0, [], {}], `${what}: a refused PageFetch starts nothing and is no use`);
    }
    // On the fakes the receiver's hello has no feature fetch, so PageFetch's answer after the start is unavailable.
    const pf0 = await post({ jsonrpc: "2.0", id: 30, method: "tools/call", params: { name: "PageFetch", arguments: { url: PASSING_URL } } }, init.sid);
    assert.equal(pf0.status, 200, pf0.text);
    assert.match(pf0.body?.result?.content?.[0]?.text ?? "", /^Not fetched \(unavailable\): /, pf0.text);
    assert.deepEqual([starts(x), x.w.named("chromium").length], [1, 1], `${what}: the PageFetch call started Chrome`);
    const used = usesOf(x)["web-1"];
    assert.ok(used !== undefined && used.calls === 0 && used.last_ms >= at, `${what}: the call was a use of web-1: ${JSON.stringify(used)}`);
    const model = (x.agent as any).relay.model;
    await until(() => model.notReady() === null && model.named("web-1"), "Chrome to be ready", 20_000);
    const again = await post(INIT);
    assert.equal(again.status, 200, again.text);
    const a = await post(tabs, again.sid);
    assert.ok(a.status === 200 && a.body?.result && !a.text.includes(NOT_READY.noList), `${what}: ${a.status} ${a.text.slice(0, 200)}`);
    assert.equal(starts(x), 1, "the browser tool's call started no other Chrome");
    // A navigation tool is admitted too: the MCP answers it, never with the no-list 503. The fake model makes no page for
    // the MCP, so the refusal of its navigation is the next test's (the agent door) and the live row's (mcp-live F8).
    const nav = await post({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "browser_navigate", arguments: { url: "https://off.example/" } } }, again.sid);
    assert.ok(nav.status === 200 && nav.body?.result && !nav.text.includes(NOT_READY.noList), `${what}: ${nav.status} ${nav.text.slice(0, 300)}`);
    // PageFetch still runs: on the fakes its address rule answers (a fetch of the box itself is refused).
    const pf = await post({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "PageFetch", arguments: { url: "http://127.0.0.1/" } } }, again.sid);
    assert.equal(pf.status, 200, pf.text);
    assert.equal(pf.body?.result?.isError, true, pf.text);
    assert.match(pf.body.result.content[0].text, /^Not fetched \(refused\): /, pf.text);
    assert.ok(x.logs.some((l) => l.startsWith("page-fetch: scope web-1, host 127.0.0.1, result refused")), "PageFetch ran");
    const b = await post({ ...tabs, id: 6 }, again.sid);
    assert.ok(b.status === 200 && b.body?.result, `${what}: ${b.status} ${b.text.slice(0, 200)}`);
    assert.equal(starts(x), 1);
  }
});

// The navigation off the list of such a scope, on its two doors (board ab-v16.104; the PageFetch design, section 5.13):
// the MCP's browser is a connection of the agent door, so a raw CDP client of the scope gives the same model's answer.
const PROMPTED_TEXT = (host: string) => `Not allowed: ${host} is not on the allowlist. The operator has a Browser permission prompt in the agentwatch web viewer. The agent browser asked the operator to allow ${host}. This navigation does not wait for the answer: try it again after the operator allows ${host}. Do not repeat it in a loop.`;
test("C12's start needs a site, on the agent door: a session whose list is empty, or whose repo has no list, gets the 503 at once while Chrome is off, and is admitted while Chrome runs; a navigation off the list gets the refusal that says the operator was asked, and one prompt that names the repo's list; the operator's allow makes the list with the host as its first site; then the host passes", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const OPERATOR = { kind: "operator", user: "ann", via: "web" };
  for (const lists of [{ "owner.repo": [] }, {}] as Record<string, string[]>[]) {
    const what = JSON.stringify(lists);
    const x = await svc(t, { lists });
    await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1" })]);
    const events: any[] = [];
    const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
    const emit = (s1c as any).emit.bind(s1c);
    (s1c as any).emit = (evs: any[]) => { events.push(...evs); return emit(evs); };
    const off = await raw(x.url("web-1"));
    assert.deepEqual([off.status, off.body, starts(x), x.part!.usedBy()], [503, NO_SITES, 0, []], `${what}: while Chrome is off`);
    await x.state.handle({ t: "req", id: "st", op: "start", by: OPERATOR } as any);
    const model = (x.agent as any).relay.model;
    await until(() => model.notReady() === null && model.named("web-1"), "the operator's Chrome to be ready", 20_000);
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try {
      assert.equal(starts(x), 0, `${what}: the upgrade started no Chrome`);
      // A navigation off the list: the refusal says that the operator was asked; the navigation does not wait.
      const at = Date.now();
      const err = await cdp.send("Target.createTarget", { url: "https://off.example/" }).then(() => null, (e: Error) => e.message);
      assert.ok(err !== null && err.includes(PROMPTED_TEXT("off.example")), `${what}: ${err}`);
      assert.ok(Date.now() - at < 5000, "the refusal does not wait for the operator's answer");
      const prompts = (await x.state.handle({ t: "req", id: "p", op: "prompts_get", by: DAEMON } as any) as any).data.prompts;
      assert.equal(prompts.length, 1, `${what}: one prompt: ${JSON.stringify(prompts)}`);
      assert.deepEqual([prompts[0].host, prompts[0].list, prompts[0].repo, prompts[0].scopes], ["off.example", "owner.repo", "owner/repo", ["web-1"]], what);
      assert.ok(events.some((e) => e.ev === "prompt" && e.state === "open" && e.host === "off.example" && e.list === "owner.repo"), `${what}: the prompt event`);
      // The operator's allow makes the list's file with the host as its first site.
      const allow = await x.state.handle({ t: "req", id: "a", op: "prompt_allow", by: OPERATOR, prompt: prompts[0].id, host: "off.example", list: "owner.repo" } as any) as any;
      assert.deepEqual(allow, { data: { allow: ["off.example"], refused: [] } }, what);
      const file = JSON.parse(readFileSync(join(x.dir, "lists", "owner.repo.json"), "utf8"));
      assert.deepEqual(file, { allow: ["off.example"], repo: "owner/repo" }, `${what}: the list's file`);
      // After the push and its confirm, the host passes (a covered host).
      await until(() => (s1c.useView("web-1").sites === 1), "the list's new site in the object", 10_000);
      let ok: any = null;
      const end = Date.now() + 10_000;
      while (ok === null && Date.now() < end) {
        ok = await cdp.send("Target.createTarget", { url: "https://off.example/" }).catch(() => null);
        if (ok === null) await sleep(50);
      }
      assert.ok(ok && typeof ok.targetId === "string", `${what}: the covered host passes`);
    } finally { await cdp.close(); }
  }
});

test("F1: a launch after the service's start while Chrome is off starts Chrome on the agent door; the client connects after the push and its confirm name its scope", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  // The confirm of the push that names the launch comes 300 ms after it: the wait must last until the line names it.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, shim: { laterConfirmMs: 300 } });
  await x.sessions([]); // the first complete read: no session
  await x.sessions([session("web-1", "owner/repo", me())]); // a launch after it: the restart gate keeps it out of the object
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  assert.deepEqual(s1c.useView("web-1"), { named: false, nameable: true, list: "owner.repo", sites: 1 }, "left out until a confirm");
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  assert.equal(starts(x), 1, "the launch's use started Chrome");
  assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  const pushes = x.shims.at(-1)!.main.filter((q) => q.op === "set_scopes");
  assert.ok(pushes.length >= 2 && !Object.hasOwn(pushes[0].scopes, "web-1") && pushes.at(-1).scopes["web-1"] === "owner.repo", "the first push leaves the launch out, a later one names it");
  await cdp.close();
});

test("F1 on the MCP path: a launch after the service's start: initialize needs no browser, and a tool call starts Chrome and gets its answer after the push and its confirm", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const tok = control.testTokens[0];
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([]);
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const url = `http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/web-1`;
  const post = async (body: object, sid?: string) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${tok.token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const text = await r.text();
    return { status: r.status, sid: r.headers.get("mcp-session-id"), body: text ? JSON.parse(text) : null, text };
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  assert.equal(init.status, 200, init.text);
  assert.equal(starts(x), 0, "no start for initialize");
  const a = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } }, init.sid!);
  assert.ok(a.status === 200 && a.body.result, a.text);
  assert.equal(starts(x), 1, "the tool call started Chrome");
  assert.ok(x.shims.at(-1)!.main.filter((q) => q.op === "set_scopes").length >= 2, "the push that names the launch came after the first confirm");
});

test("F1: a name that ended while Chrome was off and launches again starts Chrome; the client connects after the prune of the name and the push that names it", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-1" } as any);
  await x.sessions([session("web-1", "owner/repo", me())]); // the name launches again: rule 2 keeps it out until a confirm
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  assert.deepEqual([s1c.useView("web-1").named, s1c.useView("web-1").nameable], [false, true]);
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  assert.equal(starts(x), 1);
  assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  await cdp.close();
});

test("F1: a scope that two live sessions share is refused at once with no start (the door refuses such a snapshot; the check holds also when one reaches the book); its roots keep both sessions' roots", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-1", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  assert.deepEqual((x.state as any).roots().get("web-1"), [...me(), { pid: 999_999, start: 1 }], "the roots of both sessions");
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  assert.deepEqual(s1c.useView("web-1"), { named: false, nameable: false, list: null, sites: 0 });
  const r = await raw(x.url("web-1"));
  assert.deepEqual([r.status, r.body], [503, NOT_READY.noList]);
  assert.deepEqual([starts(x), x.part!.usedBy().length], [0, 0]);
});

test("review-120b's note: a send in the hold-off after a fail-closed stop gets that moment's answer at once, with no wait for a receiver", { skip: process.platform !== "linux", timeout: 30_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const part = x.part as any;
  part.failClosedAt = part.clock();
  part.lastStop = { reason: "receiver_missing", at: "2026-11-12T00:00:00Z", by: null };
  assert.equal(x.part!.failClosedHold(), true);
  const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
  const at = Date.now();
  const a = await x.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any);
  assert.deepEqual(a, { error: "The sign-in for example.com was not sent: the agent extension is not connected." });
  assert.ok(Date.now() - at < 2000, "at once");
  assert.equal(starts(x), 0);
});

test("board ab-v16.116: the service gives stage 1c the unit part's off check: a send's wait with no receiver reads the agent profile (temp files only), and Linux's off text names no Load unpacked", { skip: process.platform !== "linux", timeout: 30_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  const offText = () => (s1c as any).missingText() as string;
  mkdirSync(join(x.w.paths.profile, "Default"), { recursive: true });
  writeFileSync(x.w.paths.preferences, JSON.stringify({ extensions: { settings: { [RECEIVER_ID]: { path: `${RECEIVER_ID}/0.1.0`, location: 1, disable_reasons: [1] } } } }));
  assert.equal(offText(), RECEIVER_OFF_SEND_TEXT.linux);
  assert.ok(x.logs.some((l) => l.startsWith(`unit: at the end of a send's wait with no receiver Chrome has turned the receiver off in the profile "profile"`)), x.logs.join("\n"));
  writeFileSync(x.w.paths.preferences, JSON.stringify({ extensions: { settings: { [RECEIVER_ID]: { path: `${RECEIVER_ID}/0.1.0`, location: 1 } } } }));
  assert.equal(offText(), "The agent extension of the agent browser did not connect in 45 s.");
});

test("B1: the service's own pid (an MCP's browser) passes the check before a start at a use only with a live ticket of its scope", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const tok = control.testTokens[0];
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  // This test runs in the service's process: its own CDP client is the service's own pid.
  const bare = await raw(x.url("web-1"));
  assert.deepEqual([bare.status, bare.body], [403, sessionRefusal(process.pid)], "no ticket: the session's 403 at once");
  const other = await raw(`${x.url("web-1")}?ticket=${x.mcp!.tickets.mint("web-2")}`);
  assert.deepEqual([other.status, other.body], [403, sessionRefusal(process.pid)], "a ticket of another scope: the session's 403 at once");
  assert.deepEqual([x.w.named("chromium").length, starts(x)], [0, 0], "no start");
  const cdp = await CDPConnection.connect(`${x.url("web-1")}?ticket=${x.mcp!.tickets.mint("web-1")}`, 30_000);
  assert.equal(starts(x), 1, "a live ticket of the scope starts Chrome and waits");
  assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  await cdp.close();
});

test("B2: the quiet time counts only the agents' traffic: after the client leaves, a set_sessions change (a new set_scopes, its confirm, a new allowlist line and the model's content-settings calls) does not reset it", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  const part = x.part!;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  await cdp.send("Browser.getVersion");
  await cdp.close();
  await until(() => part.usedBy().length === 0, "the client to leave");
  const left = performance.now();
  await sleep(200);
  const shim = x.shims.at(-1)!;
  const pushes = shim.main.filter((q) => q.op === "set_scopes").length;
  const settings = () => shim.fr.requests.filter((q) => q.op.startsWith("contentSettings.")).length;
  const before = settings();
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  await until(() => shim.main.filter((q) => q.op === "set_scopes").length > pushes && settings() > before, "the new push, its line and the model's content-settings calls");
  await sleep(50);
  const quiet = (part as any).o.use.quietFor();
  assert.ok(quiet >= performance.now() - left - 30 && quiet >= 200, `the quiet time goes on from the client's leave (${Math.round(quiet)} ms)`);
  assert.deepEqual(part.usedBy(), []);
});

test("P1 and O1: initialize, tools/list and a DELETE start nothing; an MCP session stays open over a stop by use and is no use by being open; its next tool call starts Chrome again, the MCP's browser connects again with a new ticket, and the call gets its answer", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const tok = control.testTokens[0];
  // A late link down (board ab-b84.30): on a loaded box the stop's end (Chrome's link goes down, and the relay closes
  // the MCP's own connection) comes after the unit stops; a tool call before it reaches the MCP's old browser
  // connection. Each run forces it, so the test waits for the stop's end, not for the unit's flag only.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true, linkDownMs: 500 });
  const conns = () => (x.agent as any).relay.model.connectionCount as number;
  const part = x.part!;
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  let minted = 0;
  const mint = x.mcp!.tickets.mint.bind(x.mcp!.tickets);
  x.mcp!.tickets.mint = (scope: string) => { minted++; return mint(scope); };
  const url = `http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/web-1`;
  const post = async (body: object, sid?: string) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${tok.token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    const text = await r.text();
    return { status: r.status, sid: r.headers.get("mcp-session-id"), body: text ? JSON.parse(text) : null, text };
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  assert.equal(init.status, 200, init.text);
  const sid = init.sid!;
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sid);
  const list = await post({ jsonrpc: "2.0", id: 9, method: "tools/list" }, sid);
  assert.ok(list.status === 200 && list.body.result.tools.length > 0, list.text);
  assert.deepEqual([starts(x), x.w.named("chromium").length, part.usedBy().length], [0, 0, 0], "initialize, the notification and tools/list need no browser: no start, no use (review-120b O1)");
  const call = (id: number) => post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } }, sid);
  const a = await call(2);
  assert.ok(a.status === 200 && a.body.result, a.text);
  assert.equal(starts(x), 1, "the tool call started Chrome");
  assert.equal(minted, 1, "the MCP's browser connected with a ticket");
  const act = x.mcp!.activity();
  assert.ok(act.calls === 0 && act.quietFor < 10_000, "the tool call counted as a use while it ran, and its end starts the quiet time");
  const pid1 = x.w.named("chromium")[0].pid;
  await until(() => part.usedBy().length === 0, "no use while the MCP session is open and no call runs", 5000);
  // The stop by use: the open MCP session and the MCP's own open connection do not hold it.
  (part as any).idleMinutes = 0.02; // 1.2 s
  assert.equal(conns(), 1, "the MCP's own connection is open before the stop");
  await until(() => !part.unit.running(), "the stop by use", 15_000);
  await until(() => conns() === 0, "the stop's end: the link down closes the MCP's own connection", 15_000);
  assert.equal((x.state.status() as any).last_stop.reason, "idle");
  assert.equal(x.mcp!.mcpTransport!.size("web-1"), 1, "the MCP session stays open");
  (part as any).idleMinutes = 10;
  // The next tool call: step 8 waits for the start at a use; the MCP connects again with a new ticket.
  const b = await call(3);
  assert.ok(b.status === 200 && b.body.result, b.text);
  assert.equal(starts(x), 2, "the tool call started Chrome again");
  assert.notEqual(x.w.named("chromium")[0].pid, pid1, "a new Chrome");
  assert.equal(minted, 2, "a new ticket for the new connection");
  await until(() => conns() === 1, "the MCP's own connection to the new Chrome");
  // The session's end while Chrome is off (a DELETE) starts nothing.
  (part as any).idleMinutes = 0.02;
  await until(() => !part.unit.running(), "the second stop by use", 15_000);
  await until(() => conns() === 0, "the second stop's end", 15_000);
  const del = await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${tok.token}`, "Mcp-Session-Id": sid }, signal: AbortSignal.timeout(30_000) });
  assert.equal(del.status, 200, await del.text());
  assert.deepEqual([starts(x), part.unit.running()], [2, false], "a DELETE at the session's end starts nothing");
});

test("P1, board ab-b84.33: a tool call right after a stop by use, before the stopped Chrome's own link goes down (a late link down), starts Chrome again, and the MCP's browser connects again with a new ticket", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const tok = control.testTokens[0];
  // The stopped Chrome's link goes down 30 s late: before the fix, a call in that time reached the MCP's old browser
  // connection, with no start and no new ticket.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true, linkDownMs: 30_000 });
  const conns = () => (x.agent as any).relay.model.connectionCount as number;
  const part = x.part!;
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  let minted = 0;
  const mint = x.mcp!.tickets.mint.bind(x.mcp!.tickets);
  x.mcp!.tickets.mint = (scope: string) => { minted++; return mint(scope); };
  const url = `http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/web-1`;
  const post = async (body: object, sid?: string) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${tok.token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    const text = await r.text();
    return { status: r.status, sid: r.headers.get("mcp-session-id"), body: text ? JSON.parse(text) : null, text };
  };
  const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  assert.equal(init.status, 200, init.text);
  const sid = init.sid!;
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sid);
  const call = (id: number) => post({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } }, sid);
  const a = await call(2);
  assert.ok(a.status === 200 && a.body.result, a.text);
  assert.deepEqual([starts(x), minted, conns()], [1, 1, 1], "the first call started Chrome, and the MCP's browser connected with a ticket");
  const pid1 = x.w.named("chromium")[0].pid;
  (part as any).idleMinutes = 0.02; // 1.2 s
  // The stop by use ends: its `stopped` went out, and the stop runs no more.
  await until(() => (x.state.status() as any).last_stop?.reason === "idle" && !part.idleStopping, "the stop by use", 15_000);
  (part as any).idleMinutes = 10;
  // The next tool call, long before the late link down.
  const b = await call(3);
  assert.ok(b.status === 200 && b.body.result, b.text);
  assert.equal(starts(x), 2, "the tool call started Chrome again");
  assert.notEqual(x.w.named("chromium")[0]?.pid, pid1, "a new Chrome");
  assert.equal(minted, 2, "a new ticket for the new connection");
  await until(() => conns() === 1, "the MCP's own connection to the new Chrome");
});

test("board ab-b84.34 N2: the stop op, the fail-closed watch's stop and enabled false take the stopped Chrome's link down at once, also when its shim ends late: a use after the stop op starts Chrome again; in the fail-closed hold and while turned off a use gets the readiness 503 at once, never the stopped Chrome's connections; after them a use starts Chrome again", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // The stopped Chrome's shim ends 30 s late (a loaded box): before the fix, only the stop by use took the link down, so
  // after these stops the link stayed up for that time, `wake` saw it ready and started nothing, and a use reached the
  // stopped Chrome's connections.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, linkDownMs: 30_000 });
  const part = x.part! as any;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const chrome = () => x.w.named("chromium")[0]?.pid ?? null;
  const use = async (what: string) => {
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try { assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/, what); } finally { await cdp.close(); }
  };
  const refused = async (what: string) => {
    const at = Date.now();
    const r = await raw(x.url("web-1"));
    r.ws?.close();
    assert.deepEqual([r.status, r.body], [503, NOT_READY.link], `${what}: the readiness 503, not the stopped Chrome's connections`);
    assert.ok(Date.now() - at < 2000, `${what}: at once`);
  };
  const down = (what: string) => assert.equal(x.link!.connected(), false, `${what}: the link went down with the stop, not at its shim's late end`);
  await use("the first use");
  assert.equal(starts(x), 1);
  // 1. The stop op.
  let pid = chrome();
  assert.deepEqual(await x.state.handle({ t: "req", id: "st", op: "stop", by: TOKEN } as any), { data: {} });
  down("the stop op");
  await use("a use after the stop op");
  assert.equal(starts(x), 2, "a use after the stop op started Chrome again");
  assert.notEqual(chrome(), pid, "a new Chrome");
  // 2. The fail-closed watch's stop: in its hold a use starts nothing and gets the 503; after it, a use starts Chrome.
  pid = chrome();
  assert.equal(await part.failClosed("sessions_unread"), true);
  down("the fail-closed stop");
  await refused("in the fail-closed hold");
  assert.equal(starts(x), 2, "no start in the hold");
  part.failClosedAt = part.clock() - Part.FAIL_HOLD_MS;
  await use("a use after the hold");
  assert.equal(starts(x), 3, "a use after the hold started Chrome again");
  assert.notEqual(chrome(), pid, "a new Chrome");
  // 3. enabled false: a use gets the 503 and starts nothing; after enabled true, a use starts Chrome.
  await x.state.handle({ ...CONFIG, id: "off", enabled: false } as any);
  await until(() => !part.unit.running() && chrome() === null, "the stop of a browser that is turned off", 15_000);
  down("enabled false");
  await refused("while turned off");
  assert.equal(starts(x), 3, "no start while turned off");
  await x.state.handle({ ...CONFIG, id: "on" } as any);
  await use("a use after enabled true");
  assert.equal(starts(x), 4, "a use after enabled true started Chrome again");
});

test("board ab-b84.34 N3: with the link's real peer check, a shim of the stopped Chrome that connects again after the drop is refused (no Chrome of the service runs; after a new start, its parent is not the service's Chrome), so the link stays down and then the new Chrome's link stays up; the refusals give one log line a minute", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, linkDownMs: 30_000, realPeer: true });
  const part = x.part! as any;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const use = async (what: string) => {
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try { assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/, what); } finally { await cdp.close(); }
  };
  // The stopped Chrome's shim connects again (a real shim tries each second until its own end): the link refuses it.
  const again = async (what: string) => {
    const shim = shimOn(join(x.dir, "link.sock"));
    let closed = false;
    shim.s.once("close", () => { closed = true; });
    try { await until(() => closed, `${what}: the link closes the shim's connection`, 10_000); } finally { shim.s.destroy(); }
  };
  const refusals = () => x.logs.filter((l) => l.startsWith("link: refused"));
  await use("the first use");
  assert.ok(x.logs.includes(`link: the host shim connected (pid ${SHIM_PID})`), "the real peer check admitted the shim of the service's Chrome");
  const pid1 = x.w.named("chromium")[0].pid;
  part.idleMinutes = 0.02; // 1.2 s
  await until(() => (x.state.status() as any).last_stop?.reason === "idle" && !part.idleStopping, "the stop by use", 15_000);
  part.idleMinutes = 10;
  assert.equal(x.link!.connected(), false, "the stop dropped the link");
  for (let i = 0; i < 3; i++) await again(`connect ${i + 1} while no Chrome runs`);
  assert.equal(x.link!.connected(), false, "the link stays down");
  assert.deepEqual(refusals(), [`link: refused 1 peer(s) since the last line (${WHY.noChrome})`], "one line for the three refusals");
  // A use starts Chrome again, and the real peer check admits the new Chrome's shim.
  await use("a use after the stop");
  assert.equal(starts(x), 2);
  const pid2 = x.w.named("chromium")[0].pid;
  assert.notEqual(pid2, pid1);
  await until(() => x.link!.connected(), "the new Chrome's link");
  // The stopped Chrome's shim connects again after the start: its parent is not the service's Chrome.
  x.peerOf.parent = pid1;
  await again("a connect after the new start");
  x.peerOf.parent = pid2;
  assert.equal(x.link!.connected(), true, "the new Chrome's link stays up");
  assert.equal(x.logs.filter((l) => l === `link: the host shim connected (pid ${SHIM_PID})`).length, 2, "the link admitted only the two Chromes' own shims");
  await use("a use of the new Chrome");
  assert.equal(starts(x), 2, "no start: the new Chrome serves the use");
  assert.equal(refusals().length, 1, "no new line in the same minute");
});

test("board ab-b84.36 N2: the stop of a Chrome move and of its way back takes the stopped Chrome's link down at once, also when its shim ends late: after a way back of a fail-closed stop on probation whose start fails, a move whose start and way back fail, and a move that meets enabled false during its stop, Chrome stays off, and a use starts Chrome again or gets the readiness 503 at once, never the stopped Chrome's connections", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // The stopped Chrome's shim ends 30 s late (a loaded box): before the fix, the mover stopped the unit with no link drop,
  // so after these stops the link stayed up for that time, `wake` saw it ready and started nothing, and a use reached the
  // stopped Chrome's connections.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, linkDownMs: 30_000 });
  const part = x.part! as any;
  const mover = part.mover;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const chrome = () => x.w.named("chromium")[0]?.pid ?? null;
  const use = async (what: string) => {
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try { assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/, what); } finally { await cdp.close(); }
  };
  const down = (what: string) => {
    assert.deepEqual([part.unit.running(), chrome()], [false, null], `${what}: Chrome stays off`);
    assert.equal(x.link!.connected(), false, `${what}: the link went down with the stop, not at its shim's late end`);
  };
  // The test's Chromium stands in for Google Chrome 157 with 158 ready: a move asks for this plan (the watch's tick gets none).
  const [OLD, NEW] = ["157.0.7000.1-1", "158.0.7100.1-1"];
  mover.movePlan = (o?: { inMove?: boolean }) => (o?.inMove ? { old: OLD, new: NEW, forced: false } : null);
  part.updater.newestOnDisk = () => NEW;
  await use("the first use");
  assert.equal(starts(x), 1);
  // 1. A fail-closed stop on a Chrome on probation takes the way back, and the way back's start fails.
  let pid = chrome();
  mover.probationFor = () => ({ old: OLD, new: NEW, deadline: 0, stops: part.unit.stopCount, pid });
  x.w.behave.chromium = ["exit"];
  assert.equal(await part.failClosed("receiver_missing"), true);
  await until(() => !mover.working, "the way back", 15_000);
  delete mover.probationFor;
  assert.ok(x.logs.some((l) => l.startsWith(`update: the agent browser could not start again after the failed start of Google Chrome ${NEW}`)), "the way back's start failed");
  down("the way back whose start failed");
  await use("a use after the way back");
  assert.equal(starts(x), 2, "a use started Chrome again");
  assert.notEqual(chrome(), pid, "a new Chrome");
  // 2. The move's start fails, and so does its way back's start.
  pid = chrome();
  x.w.behave.chromium = ["exit", "exit"];
  await mover.move(OLD, NEW, false);
  assert.ok(x.logs.some((l) => l.startsWith(`update: Google Chrome ${NEW} did not start: Chromium exited at start`)), "the move's start failed");
  down("the move whose start failed");
  await use("a use after the move");
  assert.equal(starts(x), 3, "a use started Chrome again");
  assert.notEqual(chrome(), pid, "a new Chrome");
  // 3. enabled false comes during the move's stop: the move stays stopped, and turning off finds no Chrome to stop.
  const stop = part.unit.stop.bind(part.unit);
  part.unit.stop = async () => {
    const p = stop();
    await until(() => part.unit.chromePid() === null, "the move's stop");
    await x.state.handle({ ...CONFIG, id: "off", enabled: false } as any);
    return p;
  };
  const stops = part.unit.stopCount;
  try { await mover.move(OLD, NEW, false); } finally { delete part.unit.stop; }
  assert.ok(x.logs.some((l) => l === `update: the agent browser was stopped during its move to Google Chrome ${NEW}; it stays stopped`), "the move stayed stopped");
  assert.equal(part.unit.stopCount, stops + 1, "turning off found no Chrome to stop: the move's stop is the only stop");
  down("enabled false during the move's stop");
  const at = Date.now();
  const r = await raw(x.url("web-1"));
  r.ws?.close();
  assert.deepEqual([r.status, r.body], [503, NOT_READY.link], "while turned off: the readiness 503, not the stopped Chrome's connections");
  assert.ok(Date.now() - at < 2000, "at once");
  assert.equal(starts(x), 3, "no start while turned off");
  await x.state.handle({ ...CONFIG, id: "on" } as any);
  await use("a use after enabled true");
  assert.equal(starts(x), 4, "a use after enabled true started Chrome again");
});

test("board ab-b84.36 N3: when the supervisor finds Chrome gone (a crash), the gone Chrome's link goes down at once, also when its shim ends late: a use waits for the supervisor's start after its backoff, starts no Chrome of its own, and reaches the new Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // The crashed Chrome's shim ends 30 s late (a loaded box): before the fix, the link stayed up for that time, `wake` saw
  // it ready and returned at once, and a use reached the crashed Chrome's connections. C12: "After a crash, a use waits for
  // the supervisor's start after its backoff and starts no Chrome of its own."
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, linkDownMs: 30_000, superviseMs: 20 });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const chrome = () => x.w.named("chromium")[0]?.pid ?? null;
  const first = await CDPConnection.connect(x.url("web-1"), 30_000);
  await first.close();
  assert.equal(starts(x), 1);
  const pid = chrome()!;
  x.w.end(pid); // a crash: the record still wants Chrome
  await until(() => x.w.logs.some((l) => l.startsWith(`unit: Chromium (pid ${pid}) is gone; starting it again in 1 s`)), "the supervisor finds Chrome gone", 10_000);
  assert.equal(chrome(), null, "in the backoff");
  assert.equal(x.link!.connected(), false, "the link went down when the supervisor found Chrome gone, not at its shim's late end");
  // A use in the backoff waits for the supervisor's start, and its connection is the new Chrome's.
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  try {
    const now = chrome();
    assert.ok(now !== null && now !== pid, `the use waited for the supervisor's new Chrome (${now})`);
    assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  } finally { await cdp.close(); }
  assert.equal(starts(x), 1, "the use started no Chrome of its own");
  assert.equal(x.w.spawned.filter((p) => p.argv[0].endsWith("chromium")).length, 2, "the supervisor's start");
});

test("board ab-b84.37 N1: a start that finds Chrome gone before the supervisor's check (a crash), or that stops a Chrome whose display is gone, takes that Chrome's link down at once, also when its shim ends late and the start fails: a use then waits for the next start and reaches its Chrome, never the gone Chrome's connections", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  // The gone Chrome's shim ends 30 s late (a loaded box), and the supervisor checks only once an hour, so the start op
  // comes first. Before the fix, startLocked cleared the gone Chrome (or stopped the Chrome on the gone display) with no
  // `gone` and no link drop: after the failed start the stale link stayed up for 30 s.
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, linkDownMs: 30_000, superviseMs: 3_600_000 });
  const part = x.part!;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const chrome = () => x.w.named("chromium")[0]?.pid ?? null;
  const use = async (what: string) => {
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try { assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/, what); } finally { await cdp.close(); }
  };
  await use("the first use");
  assert.equal(starts(x), 1);
  // (B) A crash, then a start op before the supervisor's check; the start fails.
  let pid = chrome()!;
  x.w.end(pid);
  assert.equal(x.link!.connected(), true, "the crashed Chrome's shim is still connected (it ends 30 s late)");
  x.w.behave.chromium = ["exit"];
  const crashed = await part.startBrowser(null);
  assert.match("error" in crashed ? crashed.error : JSON.stringify(crashed.data), /^Chromium exited at start/, "the start failed");
  assert.equal(x.link!.connected(), false, "the crashed Chrome's link went down at the start, not at its shim's late end");
  assert.ok(x.w.logs.includes(`unit: Chromium (pid ${pid}) is gone; this start starts it again`), "the start found the crash first");
  // The record still wants Chrome (a crash), so a use waits for the next start (C12) and reaches that start's Chrome.
  const waits = (what: string) => async () => {
    const used = use(what);
    await sleep(300);
    assert.equal(chrome(), null, `${what}: it waits, and no Chrome runs yet`);
    assert.deepEqual(await part.startBrowser(null), { data: {} });
    await used;
    assert.notEqual(chrome(), null);
  };
  await waits("a use after the failed start")();
  assert.equal(starts(x), 1, "the use started no Chrome of its own");
  // (C) Xvfb is gone while Chrome runs: the start op stops that Chrome; the start fails.
  pid = chrome()!;
  x.w.end(x.w.named("Xvfb")[0].pid);
  x.w.behave.chromium = ["exit"];
  const displayless = await part.startBrowser(null);
  assert.match("error" in displayless ? displayless.error : JSON.stringify(displayless.data), /^Chromium exited at start/, "the start failed");
  assert.equal(x.w.alive(pid), false, "the Chrome on the gone display stopped");
  assert.equal(x.link!.connected(), false, "its link went down at that stop, not at its shim's late end");
  assert.ok(x.w.logs.includes(`unit: the display of Chromium (pid ${pid}) is gone; stopping it`));
  await waits("a use after the second failed start")();
  assert.equal(starts(x), 1, "the use started no Chrome of its own");
});

test("board ab-b84.37 N2: a Chrome move whose start works runs beforeStop once, drops the old Chrome's link once, after the stop and before the start; the new Chrome's link comes up and stays up, one ready goes out, and a use reaches the new Chrome", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  const part = x.part! as any;
  const mover = part.mover;
  await x.sessions([session("web-1", "owner/repo", me())]);
  const chrome = () => x.w.named("chromium")[0]?.pid ?? null;
  const use = async (what: string) => {
    const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
    try { assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/, what); } finally { await cdp.close(); }
  };
  await use("the first use");
  await until(() => x.link!.ready(), "the first Chrome's link");
  // The order of the move's steps: the part's beforeStop and link drop, the unit's start, and the ready events.
  const seq: string[] = [];
  const o = part.o, beforeStop = o.beforeStop, linkDown = o.linkDown;
  o.beforeStop = () => { seq.push("before stop"); beforeStop?.(); };
  o.linkDown = () => { seq.push(`link down (Chrome ${chrome() === null ? "stopped" : "runs"})`); linkDown?.(); };
  const start = part.unit.start.bind(part.unit);
  part.unit.start = (...a: unknown[]) => { seq.push("unit start"); return start(...a); };
  const emit = part.emit.bind(part);
  part.emit = (ev: Record<string, unknown>) => { if (ev.ev === "ready") seq.push(`ready ${ev.chrome_pid}`); emit(ev); };
  // The test's Chromium stands in for Google Chrome 157, then 158 after the move.
  const [OLD, NEW] = ["157.0.7000.1-1", "158.0.7100.1-1"];
  mover.movePlan = (p?: { inMove?: boolean }) => (p?.inMove ? { old: OLD, new: NEW, forced: false } : null);
  part.updater.newestOnDisk = () => NEW;
  mover.runningGoogle = () => NEW;
  const pid = chrome(), shims = x.shims.length;
  await mover.move(OLD, NEW, false);
  assert.ok(x.logs.includes(`update: Google Chrome moved from ${OLD} to ${NEW}`), "the move worked");
  const now = chrome();
  assert.ok(now !== null && now !== pid, "a new Chrome");
  assert.deepEqual(seq, ["before stop", "link down (Chrome stopped)", "unit start", `ready ${now}`]);
  // The new Chrome's shim connects; nothing drops its link.
  await until(() => x.shims.length === shims + 1 && x.link!.ready(), "the new Chrome's link");
  await sleep(300);
  assert.equal(x.link!.ready(), true, "the new link stays up");
  assert.deepEqual(seq, ["before stop", "link down (Chrome stopped)", "unit start", `ready ${now}`], "one link drop and one ready");
  await use("a use after the move");
  assert.equal(chrome(), now);
  assert.equal(starts(x), 1, "the move's start is no start at a use");
});

test("P1 and O2: the MCP's own ticket connection is no use, neither open nor by its messages; an agent's open connection counts by being open and by its messages", { timeout: 30_000 }, async () => {
  const { Tickets } = await import("../src/service/mcp/ticket.ts");
  const { PeerGate } = await import("../src/relay/peer.ts");
  const reader = { form: "stat", peer: () => ({ pid: process.pid, uid: 1001, pidfd: null, start: 77 }), proc: (p: number) => (p === process.pid ? { ppid: 1, start: 77, state: "S" } : null), cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {} };
  const tickets = new Tickets();
  const h = await harness({ peerCheck: new PeerGate({ reader: reader as any, uid: 1001 }), tickets } as any);
  try {
    await h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { "web-1": "a" }, default: null });
    const own = await CDPConnection.connect(`${h.url("web-1")}?ticket=${tickets.mint("web-1")}`);
    assert.deepEqual([h.relay.traffic().agents, h.relay.traffic().busy], [0, 0], "the MCP's own connection is no agent's");
    assert.equal(h.relay.traffic().quietFor, Infinity);
    await own.send("Browser.getVersion");
    assert.deepEqual([h.relay.traffic().busy, h.relay.traffic().quietFor], [0, Infinity], "its messages are no use (review-120b O2): its tool calls count");
    await own.close();
  } finally { await h.close(); }
  const h2 = await harness();
  try {
    await h2.ready();
    const c = await h2.connect("s1");
    assert.equal(h2.relay.traffic().agents, 1, "an agent's open connection");
    await c.send("Browser.getVersion");
    assert.ok(h2.relay.traffic().quietFor < 1000, "an agent's message counts");
    await c.close();
    await until(() => h2.relay.traffic().agents === 0, "the close");
  } finally { await h2.close(); }
});

// ------------------------------------------------------------------ review-120 B3: a client that leaves while it waits

test("B3: a client that resets while its upgrade waits does not crash or stop the service: no connection opens for it, and the next client connects", { timeout: 30_000 }, async () => {
  let release!: (r: [number, string] | null) => void;
  const calls: string[] = [];
  const h = await harness({ use: { stopping: () => false, wake: (scope) => { calls.push(scope); return new Promise((r) => { release = r; }); } } });
  try {
    for (const answer of ["503", "101"] as const) {
      const s = connect(h.socket);
      s.on("error", () => {});
      await new Promise((r) => s.once("connect", r));
      s.write("GET /devtools/browser/s1 HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
      await until(() => calls.length > 0, "the wait");
      s.destroy();
      await sleep(30);
      if (answer === "101") await h.ready();
      release(null);
      await until(() => h.relay.model.connectionCount === 0, `${answer}: no connection for the client that left`, 2000);
      calls.length = 0;
    }
    const c = await h.connect("s1");
    assert.match((await c.send("Browser.getVersion")).product, /Chrome/, "the relay goes on");
    await c.close();
    // An upgrade that still waits when the relay stops: its socket closes, and the stop ends.
    h.fake.line({ t: "link", up: false });
    await until(() => h.relay.model.notReady() !== null, "the link to drop");
    const late = connect(h.socket);
    late.on("error", () => {});
    const gone = new Promise((r) => late.once("close", r));
    await new Promise((r) => late.once("connect", r));
    late.write("GET /devtools/browser/s1 HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n");
    await until(() => calls.length > 0, "the late wait");
    const closing = h.close();
    assert.equal(await Promise.race([closing.then(() => "closed"), sleep(5000).then(() => "hangs")]), "closed", "the stop does not wait for the upgrade");
    await gone;
    return;
  } finally { await h.close(); }
});

test("B3: a client that leaves while its MCP tool call waits for the start at a use does not crash or stop the port: its call never reaches the MCP, and the next request gets its answer", { timeout: 30_000 }, async () => {
  let ready: McpReadiness = { controlOff: false, notReady: NOT_READY.link, sites: null };
  let release!: (r: string | null) => void;
  let waits = 0;
  const p = await mcpPort(() => ready, { refusal: () => null, wake: () => { waits++; return new Promise((r) => { release = r; }); } });
  try {
    // The port's fake reader takes this connection as md-lead's (the vectors' world).
    p.reader.pending.push([3102]);
    const s = connect({ host: "127.0.0.1", port: p.port.port });
    s.on("error", () => {});
    await new Promise((r) => s.once("connect", r));
    s.write(`GET /mcp/md-lead HTTP/1.1\r\nhost: 127.0.0.1:${p.port.port}\r\nauthorization: Bearer ${T.leadRun2.token}\r\nx-tool: call\r\n\r\n`);
    await until(() => waits === 1, "the tool call's wait");
    s.resetAndDestroy();
    await sleep(30);
    ready = { controlOff: false, notReady: null, sites: 2 };
    release(null);
    await sleep(100);
    assert.deepEqual(p.forwarded, [], "the call of the client that left never reached the MCP");
    assert.deepEqual(await p.ask(true), { status: 200, body: OK }, "the port goes on");
  } finally { await p.port.stop(); }
});

test("note 1: the limit of a request's wait covers the whole wait: the end of a stop by use, and the start", async () => {
  const r = await rig({ useWaitMs: 40 });
  try {
    await config(r);
    await r.part.wake(running(r));
    // A stop by use that holds: the request goes on after its limit, while the stop still runs.
    const stop = r.part.unit.stop.bind(r.part.unit);
    let go!: () => void;
    const held = new Promise<void>((x) => { go = x; });
    r.part.unit.stop = async () => { await held; return stop(); };
    r.w.now += 10 * MIN;
    await until(() => r.part.idleStopping, "the stop by use to run");
    const at = Date.now();
    assert.equal(await r.part.wake(running(r)), null);
    assert.ok(Date.now() - at < 1000 && r.part.idleStopping, "it went on while the stop runs");
    assert.deepEqual(r.part.usedBy(), []);
    go();
    await until(() => !r.part.idleStopping, "the stop's end");
    // A start that holds (its owner check waits): the request goes on after its limit, and the start goes on.
    let pass!: () => void;
    const gate = new Promise<void>((x) => { pass = x; });
    const check = (r.part as any).o.owner.check.bind((r.part as any).o.owner);
    (r.part as any).o.owner.check = async (what: string) => { if (what === "a start") await gate; return check(what); };
    const at2 = Date.now();
    assert.equal(await r.part.wake(running(r)), null);
    assert.ok(Date.now() - at2 < 1000 && !r.part.unit.running(), "it went on while the start waits");
    pass();
    await until(() => r.part.unit.running(), "the start goes on and ends");
  } finally { await r.close(); }
});

test("note 3: a daemon stop during the install wait of a start at a use is the daemon's stop: no start_failed, no last start's failure, no hold-off", async () => {
  // The install's polls of 500 ms (virtual) take 5 ms of real time, so the stop comes during the wait.
  const r = await rig({ before: (_w, tools) => { tools.versions = []; }, sleep: async (w, ms) => { if (ms === 500) await sleep(5); w.now += ms; await new Promise((x) => setImmediate(x)); } });
  try {
    await config(r, { chrome_bin: null });
    const woke = r.part.wake(running(r));
    await until(() => r.tools.pending !== null, "the install");
    await req(r.c, "stop", TOKEN);
    r.tools.pending!.resolve();
    assert.equal(await woke, null, "the request gets that moment's answer");
    await sleep(30);
    assert.equal(events(r.c, "stopped").length, 0, "no start_failed");
    const s = await status(r.c);
    assert.ok(!s.operator_text.includes("The last start at an agent's use failed"), s.operator_text);
    assert.ok(r.logs.includes("unit: a stop came during the start at an agent's use; it stays stopped"));
    assert.equal(await r.part.wake(running(r)), null);
    assert.equal(r.part.unit.running(), true, "no hold-off: the next use starts Chrome");
  } finally { await r.close(); }
});

test("note 4: an import gives a start that failed at its use the send's error at once", async () => {
  const dir = tempDir("ab-use-send2-");
  const port: ReceiverPort = { attach: () => {}, isUp: () => false, request: async () => ({}), allowlist() {}, endScope() {} };
  const s = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), receiver: port, log: () => {}, wake: async () => "The agent browser could not get ready: Xvfb not found on PATH." });
  try {
    s.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [], remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
    const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
    const at = Date.now();
    const a = await s.ops.import({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any);
    assert.deepEqual(a, { error: "The sign-in for example.com was not sent: the agent browser could not get ready: Xvfb not found on PATH." });
    assert.ok(Date.now() - at < 2000, "at once, with no wait for the receiver");
  } finally { s.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("note 5: after a crash the supervisor's backoff stays for a use: the request waits for the supervisor's start, and its restart does not reset the grace time", async () => {
  const r = await rig();
  try {
    await config(r);
    await r.part.wake(running(r));
    const first = r.w.named("chromium")[0];
    r.w.now += 9 * MIN;
    r.w.end(first.pid); // a crash: the record still wants Chrome
    await until(() => r.part.state() === "starting" || !r.part.unit.running(), "the crash");
    const woke = r.part.wake(running(r));
    assert.equal(await woke, null);
    const second = r.w.named("chromium");
    assert.equal(second.length, 1);
    assert.ok(r.w.logs.some((l) => /is gone; starting it again in 1 s/.test(l)), "the supervisor's backoff");
    assert.equal(r.logs.filter((l) => l === "unit: an agent uses the agent browser; starting Chrome").length, 1, "the use started no Chrome of its own");
    assert.equal(r.w.spawned.filter((p) => p.argv[0].endsWith("chromium")).length, 2);
  } finally { await r.close(); }
  const r2 = await rig();
  try {
    await config(r2);
    await r2.part.wake(running(r2));
    r2.w.now += 9 * MIN;
    const first = r2.w.named("chromium")[0];
    r2.w.end(first.pid);
    await r2.c.next((l) => l.ev === "ready" && l.chrome_pid !== first.pid, 10_000);
    r2.w.now += MIN;
    await r2.c.next((l) => l.ev === "stopped" && l.reason === "idle", 5000);
  } finally { await r2.close(); }
});

test("note 11: a config that changed clears the hold-off of a failed start; the same config does not", async () => {
  const r = await rig();
  try {
    await config(r, { chrome_bin: "/usr/bin/nochromium" });
    const text = useFailed("Chromium not found: /usr/bin/nochromium");
    assert.equal(await r.part.wake(running(r)), text);
    await config(r, { chrome_bin: "/usr/bin/nochromium" });
    assert.equal(await r.part.wake(running(r)), text, "the same config: still the hold-off");
    assert.equal(r.logs.filter((l) => l === "unit: an agent uses the agent browser; starting Chrome").length, 1);
    await config(r);
    assert.equal(await r.part.wake(running(r)), null, "a changed config: a new start at once");
    assert.equal(r.part.unit.running(), true);
  } finally { await r.close(); }
});

// ------------------------------------------------------------------ C12, the start needs a site and the start hold

const OPERATOR_BY = { kind: "operator", user: "ann", via: "web" };
const endpointV = JSON.parse(readFileSync(new URL("./vectors/endpoint.json", import.meta.url), "utf8"));
async function mcpPost(x: Svc, scope: string, token: string, body: object, sid?: string | null) {
  const r = await fetch(`http://127.0.0.1:${x.mcp!.mcpPort!.port}/mcp/${scope}`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, sid: r.headers.get("mcp-session-id"), body: parsed, text };
}
const MCP_INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
const toolCall = (id: number, name: string, url = "http://127.0.0.1/") => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: name === "PageFetch" ? { url } : { action: "list" } } });
// TEST-NET-1 (RFC 5737): PageFetch's address rule passes it with no lookup, and no fake Chrome reaches it.
const PASSING_URL = "http://192.0.2.1/";
async function operatorStart(x: Svc, scope: string): Promise<void> {
  assert.deepEqual(await x.state.handle({ t: "req", id: "st", op: "start", by: OPERATOR_BY } as any), { data: {} });
  const model = (x.agent as any).relay.model;
  await until(() => model.notReady() === null && model.named(scope), "the operator's Chrome to be ready", 20_000);
}

test("C12's start needs a site (the vectors' useChecks): the real service gives each vector's answer: a start, a pass with no start, or the 503 at once with no start and no use", { skip: process.platform !== "linux", timeout: 300_000 }, async () => {
  const [tok] = control.testTokens;
  const answers = Object.fromEntries([...endpointV.useAnswers, ...endpointV.upgradeAnswers].map((a: any) => [a.id, a]));
  const lists = Object.fromEntries(Object.entries(endpointV.mcpLists as Record<string, string[]>).filter(([name]) => name.includes(".")));
  assert.ok(endpointV.useChecks.length >= 12);
  for (const v of endpointV.useChecks) {
    const after: (() => Promise<void> | void)[] = [];
    try {
      const x = await svc({ after: (f) => after.push(f) }, { lists, mcp: v.door === "mcp" });
      await x.sessions([session("web-1", v.repo, me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
      if (v.view === "noList") {
        const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
        const view = s1c.useView.bind(s1c);
        s1c.useView = (scope: string) => (scope === "web-1" ? { named: true, nameable: true, list: null, sites: 0 } : view(scope));
      }
      if (v.chrome === "runs") await operatorStart(x, "web-1");
      const before = starts(x), chromes = x.w.named("chromium").length;
      const at = Date.now();
      let status: number, body: string | undefined;
      if (v.door === "agent") {
        const r = await raw(x.url("web-1"));
        status = r.ws ? 101 : r.status!; body = r.body;
        r.ws?.close();
      } else {
        const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
        assert.equal(init.status, 200, `${v.note}: ${init.text}`);
        const r = await mcpPost(x, "web-1", tok.token, toolCall(2, v.tool, PASSING_URL), init.sid);
        status = r.status; body = r.text;
        if (status === 200) assert.ok(r.body?.result, `${v.note}: ${r.text.slice(0, 200)}`);
      }
      const ok = v.door === "agent" ? 101 : 200;
      if (v.answer === "start") assert.deepEqual([status, starts(x)], [ok, before + 1], `${v.note}: ${body}`);
      else if (v.answer === "pass") assert.deepEqual([status, starts(x), x.w.named("chromium").length], [ok, before, chromes], `${v.note}: ${body}`);
      else {
        assert.deepEqual([status, body], [answers[v.answer].status, answers[v.answer].body], v.note);
        assert.deepEqual([starts(x), x.w.named("chromium").length, x.part!.usedBy()], [before, chromes, []], `${v.note}: no start, and no use`);
        assert.ok(Date.now() - at < 5000, `${v.note}: at once`);
      }
    } finally { for (const f of after.reverse()) await f(); }
  }
});

test("C12's start needs a site, a remote scope: the start at a use reads the remote item's list: an item whose list has no site gets the 503 at once with no start; an item whose list has a site starts Chrome", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  writeFileSync(join(x.dir, "lists", "grant-box2.json"), JSON.stringify({ allow: ["b.example"] }));
  const [a, b] = control.testTokens;
  await x.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [session("web-1", "owner/repo", me())], remote: [{ scope: "box1/web-9", box: "box1", list: "grant-box1", mcp_token: a.fingerprint }, { scope: "box2/web-9", box: "box2", list: "grant-box2", mcp_token: b.fingerprint }], box: { hosts: ["box.example"], cookie_names: [] } } as any);
  const use = (x.mcp!.mcpPort as any).o.use as { wake(scope: string, tool?: string): Promise<string | null> };
  for (const tool of ["browser_tabs", "PageFetch"]) assert.equal(await use.wake("box1/web-9", tool), NO_SITES, `an item whose list has no site (${tool})`);
  assert.deepEqual([starts(x), x.w.named("chromium").length, x.part!.usedBy()], [0, 0, []], "no start, and no use");
  void use.wake("box2/web-9", "browser_tabs");
  await until(() => starts(x) === 1 && x.w.named("chromium").length === 1, "the start at the use of an item whose list has a site", 10_000);
});

test("C12's start needs a site, a PageFetch call of a session whose list is empty: the start hold and enabled false hold its start with their 503s; then it starts Chrome, it is a use while it runs, and the stop by use comes after its end", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const [tok] = control.testTokens;
  const DAEMON_CFG = { kind: "daemon", user: "ann", via: "config" };
  const x = await svc(t, { lists: { "owner.repo": [] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const pageFetch = (id: number) => mcpPost(x, "web-1", tok.token, toolCall(id, "PageFetch", PASSING_URL), init.sid).then((r) => [r.status, r.text]);
  await x.state.handle({ ...CONFIG, control: false, by: DAEMON_CFG } as any);
  assert.deepEqual(await pageFetch(2), [503, CONTROL_OFF], "the start hold");
  await x.state.handle({ ...CONFIG, enabled: false, by: DAEMON_CFG } as any);
  assert.deepEqual(await pageFetch(3), [503, NOT_READY.link], "enabled false");
  assert.deepEqual([starts(x), x.w.named("chromium").length, x.w.named("Xvfb").length, x.part!.usedBy()], [0, 0, 0, []], "no start, and no use");
  await x.state.handle({ ...CONFIG, by: DAEMON_CFG } as any);
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  let fetching = false;
  (x.mcp as any).transport.o.fetch = () => ({ fetch: async () => { fetching = true; await gate; return "fetched"; } });
  (x.part as any).idleMinutes = 0.02; // 1.2 s
  const call = mcpPost(x, "web-1", tok.token, toolCall(4, "PageFetch", PASSING_URL), init.sid);
  await until(() => fetching, "the call's start of Chrome and its fetch", 20_000);
  assert.deepEqual([starts(x), x.w.named("chromium").length], [1, 1], "the call started Chrome");
  await sleep(2500);
  assert.deepEqual([x.part!.unit.running(), usesOf(x)["web-1"]?.calls], [true, 1], "no stop by use while the call runs");
  go();
  const done = await call;
  assert.deepEqual([done.status, done.body?.result?.content?.[0]?.text], [200, "fetched"], done.text);
  await until(() => !x.part!.unit.running(), "the stop by use after the call's end", 15_000);
  assert.equal((x.state.status() as any).last_stop.reason, "idle");
});

test("C12's start hold, the ops: while the last config has control false, a token start gets the control-off error and starts nothing, a use starts nothing, an operator start starts Chrome, and a running Chrome keeps running; from a config with control on, a token start works again", async () => {
  const r = await rig();
  try {
    await config(r, { control: false });
    assert.equal(r.part.held, true);
    assert.deepEqual(await req(r.c, "start", TOKEN), { t: "res", id: `q${n}`, ok: false, error: CONTROL_OFF });
    assert.equal(await r.part.wake(running(r)), null, "a use goes on at once");
    assert.equal(r.part.wouldStart(), false);
    assert.equal(await r.part.wakeForBlanket(), CONTROL_OFF, "no Xvfb for the blanket Chrome");
    assert.deepEqual([r.w.named("chromium").length, r.w.named("Xvfb").length], [0, 0], "nothing started");
    assert.deepEqual((await req(r.c, "start", OPERATOR_BY)).ok, true, "the operator's start");
    const pid = r.w.named("chromium")[0]?.pid;
    assert.ok(pid, "Chrome runs");
    await config(r, { control: false });
    await ticks();
    assert.deepEqual([r.w.alive(pid), r.part.unit.running()], [true, true], "the hold stops no running Chrome");
    assert.deepEqual(await req(r.c, "start", TOKEN), { t: "res", id: `q${n}`, ok: false, error: CONTROL_OFF }, "also while Chrome runs");
    await req(r.c, "stop", OPERATOR_BY);
    await config(r, { control: true });
    assert.equal(r.part.held, false);
    assert.deepEqual(await req(r.c, "start", TOKEN), { t: "res", id: `q${n}`, ok: true, data: {} }, "control on: a token start works");
    assert.equal(r.w.named("chromium").length, 1);
  } finally { await r.close(); }
});

test("C12's start hold, a wanted Chrome: a record that wants the browser starts nothing at a config with control false, also when that config came before the part's begin; the next config with control on starts it", async () => {
  const wanted = (w: World) => { writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: 99999, chrome_pid: 99998, chrome: { kind: "chromium", version: "" }, chrome_bin: "/usr/bin/chromium" }); };
  for (const early of [false, true]) {
    const r = await rig({ before: wanted, ...(early ? { early: { control: false } } : {}) });
    try {
      if (!early) await config(r, { control: false });
      await ticks();
      assert.equal(r.w.named("chromium").length, 0, `no start while the hold holds (early ${early})`);
      assert.equal((await status(r.c)).state, "off", `the state while the hold keeps Chrome off (early ${early})`);
      assert.ok(r.logs.includes("unit: the unit record wants the agent browser; the start hold keeps it off until a config with control on"), r.logs.join("\n"));
      await config(r, { control: true });
      await r.c.next((l) => l.t === "ev" && l.ev === "ready", 10_000);
      assert.equal(r.w.named("chromium").length, 1, `the start from control on (early ${early})`);
    } finally { await r.close(); }
  }
});

test("C12's start hold, the supervisor: a Chrome that crashes while control is false is not started again; the next config with control on lets the supervisor start it", async () => {
  const r = await rig();
  try {
    await config(r);
    await req(r.c, "start", OPERATOR_BY);
    const first = r.w.named("chromium")[0].pid;
    await config(r, { control: false });
    r.w.end(first); // a crash: the record still wants Chrome
    await sleep(2500); // past the supervisor's first backoff (BACKOFF_MIN_MS, 1 s)
    assert.deepEqual(r.w.named("chromium"), [], "no restart while the hold holds");
    assert.equal((await status(r.c)).state, "off", "the state while the hold keeps Chrome off");
    assert.ok(r.w.logs.includes(`unit: Chromium (pid ${first}) is gone; it starts again when a config turns agent control on`), r.w.logs.join("\n"));
    await config(r, { control: true });
    await until(() => r.w.named("chromium").length === 1, "the supervisor's start from control on", 10_000);
    assert.notEqual(r.w.named("chromium")[0].pid, first);
  } finally { await r.close(); }
});

test("C12's start hold through the service: the endpoint's control-off 503 at step 4 while Chrome runs and while it is down; the config with control false closes the open connections with 1008 and the text and closes no tab; Chrome keeps running; an import starts Chrome; the hello lists both features", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const features = x.state.hello.features as string[];
  assert.ok(features.includes("start_needs_sites") && features.includes("start_hold") && features.includes("pagefetch_starts"), `the control door's hello: ${features}`);
  const { serviceFeatures } = await import("../src/service/main.ts");
  assert.ok(!serviceFeatures("linux", true).some((f: string) => f.startsWith("start_")), "--hello lists neither");
  const conn = await raw(x.url("web-1"));
  assert.ok(conn.ws, String(conn.body));
  const model = (x.agent as any).relay.model;
  const pid = x.w.named("chromium")[0].pid;
  const shim = x.shims.at(-1)!;
  const relay = (x.agent as any).relay;
  const closer = relay.closeForControlOff;
  let closes = 0;
  relay.closeForControlOff = () => { closes++; return closer(); };
  await x.state.handle({ ...CONFIG, control: false, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  assert.deepEqual(await conn.closed, [...CLOSE.controlOff], "the agent's connection");
  await x.state.handle({ ...CONFIG, control: false, idle_stop_minutes: 5, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  assert.equal(closes, 1, "only the config that sets control false closes");
  assert.deepEqual(CLOSE.controlOff, [1008, CONTROL_OFF]);
  assert.equal(model.connectionCount, 0);
  assert.equal(shim.fr.sent("tabs.remove").length, 0, "no tab closes");
  assert.ok(x.logs.includes("service: control is off: 1 connection(s) of the agent door closed"), x.logs.join("\n"));
  const on = await raw(x.url("web-1"));
  assert.deepEqual([on.status, on.body, x.w.alive(pid), x.part!.unit.running()], [503, CONTROL_OFF, true, true], "while Chrome runs, and the hold stops no Chrome");
  await x.part!.stopBrowser(null);
  await until(() => model.notReady() !== null, "the link to drop");
  const down = await raw(x.url("web-1"));
  assert.deepEqual([down.status, down.body, starts(x), x.w.named("chromium").length], [503, CONTROL_OFF, 1, 0], "while Chrome is down");
  const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
  const sent = await x.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any) as any;
  assert.ok(sent.data, JSON.stringify(sent));
  assert.equal(x.w.named("chromium").length, 1, "the import started Chrome");
  await x.state.handle({ ...CONFIG, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  const again = await raw(x.url("web-1"));
  assert.ok(again.ws, String(again.body));
  again.ws!.close();
});

test("C12, the hello on the control door: pagefetch_starts comes only while the service has PageFetch: the service with its native link on Linux names it after start_needs_sites and start_hold; a service with no native link, so no PageFetch, and the unit part alone name only those two", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const startFeatures = (hello: Record<string, unknown>) => (hello.features as string[]).filter((f) => (Part.START_FEATURES as readonly string[]).includes(f));
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  assert.deepEqual(startFeatures(x.state.hello), ["start_needs_sites", "start_hold", "pagefetch_starts"], "with PageFetch");
  const w = new World();
  const dir = tempDir("use-no-pagefetch-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
  });
  try {
    assert.ok(s.part, "the unit part runs");
    assert.deepEqual(startFeatures(s.state.hello), ["start_needs_sites", "start_hold"], "no native link: no PageFetch");
  } finally { await s.stop(); }
  const r = await rig();
  try { assert.deepEqual(r.part.features(), ["start_needs_sites", "start_hold", "starts_held"], "the unit part with no PageFetch"); } finally { await r.close(); }
});

test("C12's start hold on the MCP path: the config with control false closes the MCP's own connection with the others, and a tool call then gets the control-off 503 of step 8 with no start", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const [tok] = control.testTokens;
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
  const call = await mcpPost(x, "web-1", tok.token, toolCall(2, "browser_tabs"), init.sid);
  assert.equal(call.status, 200, call.text);
  const model = (x.agent as any).relay.model;
  await until(() => model.connectionCount === 1, "the MCP's own connection");
  await x.state.handle({ ...CONFIG, control: false, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  assert.equal(model.connectionCount, 0, "the MCP's own connection closed");
  assert.ok(x.logs.includes("service: control is off: 1 connection(s) of the agent door closed"), x.logs.join("\n"));
  await x.part!.stopBrowser(null);
  await until(() => model.notReady() !== null, "the link to drop");
  assert.deepEqual(await mcpPost(x, "web-1", tok.token, toolCall(3, "browser_tabs"), init.sid).then((r) => [r.status, r.text]), [503, CONTROL_OFF]);
  assert.deepEqual([starts(x), x.w.named("chromium").length], [1, 0], "no start");
});

const setLease = (x: Svc, scope: string, untilMs: number) => x.state.handle({ t: "req", id: "l", op: "set_lease", by: DAEMON, scope, until_ms: untilMs } as any);
const retryAfterOf = (r: { headers?: Record<string, unknown> }) => Number(r.headers?.["retry-after"]);

test("the recording lease: while Chrome is off, a scope that is not the holder gets the lease's 503 with Retry-After at once: no start of Chrome or Xvfb, no wait and no use", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  const untilMs = Date.now() + 60_000;
  assert.deepEqual(await setLease(x, "web-2", untilMs), { data: {} });
  assert.equal(x.w.named("chromium").length, 0, "Chrome is off");
  const at = Date.now();
  const got = await raw(x.url("web-1"));
  got.ws?.close();
  assert.deepEqual([got.status, got.body], [503, leaseRefusalText(untilMs)]);
  const retry = retryAfterOf(got);
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 61, `Retry-After ${String(got.headers?.["retry-after"])}`);
  assert.ok(Date.now() - at < 2000, "at once");
  assert.deepEqual([starts(x), x.w.named("chromium").length, x.w.named("Xvfb").length, x.part!.usedBy()], [0, 0, 0, []], "no start, and no use");
  assert.deepEqual((x.state.status() as { uses: object }).uses, {}, "no uses entry");
});

test("the recording lease: while Chrome is off, steps 5 to 7 come before the lease's 503: an upgrade that the service's own checks refuse gets the session's 403, the no-list 503 or the no-sites 503 at once, with no Retry-After, no start and no use", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }]), session("web-3", "owner/repo", [{ pid: 999_998, start: 1 }])]);
  assert.deepEqual(await setLease(x, "web-2", Date.now() + 60_000), { data: {} });
  const s1c = (x.state as any).parts.find((p: any) => p instanceof Stage1c) as Stage1c;
  const view = s1c.useView.bind(s1c);
  const cases: { what: string; scope: string; view?: ReturnType<Stage1c["useView"]>; want: [number, string] }[] = [
    { what: "step 5: a scope that no confirm can name", scope: "web-1", view: { named: false, nameable: false, list: null, sites: 0 }, want: [503, NOT_READY.noList] },
    { what: "step 6: a process of web-1 at web-3's path", scope: "web-3", want: [403, sessionRefusal(process.pid)] },
    { what: "step 7: a scope with no list", scope: "web-1", view: { named: true, nameable: true, list: null, sites: 0 }, want: [503, NOT_READY.noList] },
    { what: "step 7: a list with no site", scope: "web-1", view: { named: true, nameable: true, list: "owner.repo", sites: 0 }, want: [503, NO_SITES] },
  ];
  for (const c of cases) {
    s1c.useView = (scope: string) => (scope === c.scope && c.view ? c.view : view(scope));
    const at = Date.now();
    const got = await raw(x.url(c.scope));
    got.ws?.close();
    assert.deepEqual([got.status, got.body, got.headers?.["retry-after"]], [...c.want, undefined], c.what);
    assert.ok(Date.now() - at < 2000, `${c.what}: at once`);
  }
  s1c.useView = view;
  assert.deepEqual([starts(x), x.w.named("chromium").length, x.w.named("Xvfb").length, x.part!.usedBy()], [0, 0, 0, []], "no start, and no use");
  assert.deepEqual((x.state.status() as { uses: object }).uses, {}, "no uses entry");
});

test("the recording lease: while Chrome is off, the holder's upgrade starts Chrome and connects", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  assert.deepEqual(await setLease(x, "web-1", Date.now() + 60_000), { data: {} });
  assert.equal(x.w.named("chromium").length, 0, "Chrome is off");
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  try {
    assert.equal(starts(x), 1, "the holder's use started Chrome");
    assert.match((await cdp.send("Browser.getVersion")).product, /Chrome/);
  } finally { await cdp.close(); }
});

test("the recording lease: a lease that starts while an upgrade waits for the start at a use gives that upgrade the lease's 503 with Retry-After after the wait", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  const part = x.part! as any;
  const wake = part.wake.bind(part);
  let go!: () => void;
  const gate = new Promise<void>((r) => { go = r; });
  let started = false;
  part.wake = async (...a: unknown[]) => { const why = await wake(...a); started = true; await gate; return why; };
  const pending = raw(x.url("web-1"));
  await until(() => started, "the start at a use while the upgrade waits", 20_000);
  const untilMs = Date.now() + 60_000;
  assert.deepEqual(await setLease(x, "web-2", untilMs), { data: {} });
  go();
  const got = await pending;
  got.ws?.close();
  assert.deepEqual([got.status, got.body, starts(x)], [503, leaseRefusalText(untilMs), 1]);
  const retry = retryAfterOf(got);
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 61, `Retry-After ${String(got.headers?.["retry-after"])}`);
});

// ------------------------------------------------------------------ C12's `uses`: each scope's uses in `status` (the feature scope_uses)

const usesOf = (x: { state: { status(): Record<string, unknown> } }) => (x.state.status() as { uses: Record<string, { cdp: number; calls: number; last_ms: number }> }).uses;

test("scope_uses: the hello on the control door lists it (not --hello, not the fake), and `uses` is {} with no use", async (t) => {
  const { serviceFeatures } = await import("../src/service/main.ts");
  const { FAKE_FEATURES } = await import("../src/service/fake.ts");
  const dir = tempDir("scope-uses-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const s = await startService({ agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null });
  try {
    assert.ok((s.state.hello.features as string[]).includes("scope_uses"));
    for (const p of ["linux", "darwin"] as const) assert.ok(!serviceFeatures(p, false).includes("scope_uses"), `--hello on ${p}`);
    assert.ok(!(FAKE_FEATURES as readonly string[]).includes("scope_uses"));
    assert.deepEqual(usesOf(s), {});
  } finally { await s.stop(); }
});

test("scope_uses, the agent door: an open CDP client of scope A gives A cdp 1 and B nothing; the entry stays with cdp 0 after the close and goes at session_ended", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1" }), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }], { lifetime_id: "lt-2" })]);
  assert.deepEqual(usesOf(x), {});
  const before = Date.now();
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  await cdp.send("Browser.getVersion");
  const a = usesOf(x);
  assert.deepEqual(Object.keys(a), ["web-1"], "scope B has no entry");
  assert.deepEqual([a["web-1"].cdp, a["web-1"].calls], [1, 0]);
  assert.ok(a["web-1"].last_ms >= before && a["web-1"].last_ms <= Date.now(), "last_ms is wall-clock epoch ms");
  await cdp.close();
  await until(() => usesOf(x)["web-1"].cdp === 0, "the close");
  assert.equal(usesOf(x)["web-1"].calls, 0);
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-1" } as any);
  assert.deepEqual(usesOf(x), {}, "a scope leaves at its session_ended");
});

test("scope_uses, a set_sessions that drops the scope: the scope leaves uses", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const c1 = await CDPConnection.connect(x.url("web-1"), 30_000);
  await c1.send("Browser.getVersion");
  assert.deepEqual(Object.keys(usesOf(x)), ["web-1"]);
  await c1.close();
  await x.sessions([session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  assert.deepEqual(usesOf(x), {});
});

test("scope_uses, an upgrade that waits for the browser counts as cdp; the end of the wait sets last_ms", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const part = x.part!;
  const held: (() => void)[] = [];
  (part as any).wake = () => new Promise<null>((r) => held.push(() => r(null)));
  const client = CDPConnection.connect(x.url("web-1"), 30_000).then((c) => c, () => null);
  await until(() => held.length === 1, "the upgrade waits");
  assert.deepEqual([usesOf(x)["web-1"].cdp, usesOf(x)["web-1"].calls], [1, 0]);
  const startedAt = usesOf(x)["web-1"].last_ms;
  await sleep(20);
  held[0]();
  await client;
  const end = usesOf(x)["web-1"];
  assert.equal(end.cdp, 0, "the wait ended");
  assert.ok(end.last_ms > startedAt, "the end of the wait is the last use");
});

test("scope_uses, a tool call that waits for the browser counts as calls, and an open MCP session with only initialize and tools/list gives no entry", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const [tok] = control.testTokens;
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const part = x.part!, wake = part.wake.bind(part);
  const held: (() => void)[] = [];
  (part as any).wake = () => new Promise<null>((r) => held.push(() => r(null)));
  const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
  await mcpPost(x, "web-1", tok.token, { jsonrpc: "2.0", method: "notifications/initialized" }, init.sid);
  await mcpPost(x, "web-1", tok.token, { jsonrpc: "2.0", id: 9, method: "tools/list" }, init.sid);
  assert.deepEqual(usesOf(x), {}, "an open MCP session with initialize and tools/list gives no entry");
  const call = mcpPost(x, "web-1", tok.token, toolCall(2, "browser_tabs"), init.sid);
  await until(() => held.length === 1, "the tool call waits");
  assert.deepEqual([usesOf(x)["web-1"].cdp, usesOf(x)["web-1"].calls], [0, 1]);
  const startedAt = usesOf(x)["web-1"].last_ms;
  await sleep(20);
  (part as any).wake = wake;
  held[0]();
  await call;
  await until(() => usesOf(x)["web-1"].calls === 0, "the call ends");
  assert.ok(usesOf(x)["web-1"].last_ms > startedAt);
});

test("scope_uses, an MCP tool call that runs: calls 1 while it runs and 0 after, with last_ms at its end; the MCP's own connection of the call is no cdp; an import changes no scope", { skip: process.platform !== "linux", timeout: 90_000 }, async (t) => {
  const [tok] = control.testTokens;
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const first = await mcpPost(x, "web-1", tok.token, toolCall(2, "browser_tabs"), init.sid);
  assert.equal(first.status, 200, first.text);
  await until(() => usesOf(x)["web-1"]?.calls === 0, "the first call ends");
  const w = x.mcp!.mcpTransport!.workerOf("web-1")!;
  const request = w.request.bind(w);
  let finish!: () => void;
  w.request = (s, m) => (m.method === "tools/call" ? new Promise((r) => { finish = () => r({ jsonrpc: "2.0", id: m.id, result: { content: [], isError: false } } as any); }) : request(s, m));
  const call = mcpPost(x, "web-1", tok.token, toolCall(3, "browser_tabs"), init.sid);
  await until(() => usesOf(x)["web-1"]?.calls === 1, "the call runs");
  assert.equal(usesOf(x)["web-1"].cdp, 0, "the MCP's own connection to the agent door is no cdp");
  assert.equal((x.agent as any).relay.model.connectionCount, 1, "the MCP's own connection is open");
  await sleep(20);
  const before = usesOf(x)["web-1"].last_ms;
  const payload = { v: 1, domain: "example.com", url: "https://www.example.com/", origin: "https://www.example.com", cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } };
  await x.state.handle({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload } as any);
  assert.deepEqual(usesOf(x), { "web-1": { cdp: 0, calls: 1, last_ms: before } }, "an import changes no scope");
  finish();
  await call;
  const done = Date.now();
  const after = usesOf(x)["web-1"];
  assert.deepEqual([after.cdp, after.calls], [0, 0]);
  assert.ok(after.last_ms > before && after.last_ms <= done, "last_ms is the end of the call");
});

test("scope_uses, an ended scope: events after session_ended or after a set_sessions drop add no entry; a later set_sessions that names the scope lets its uses count", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const old = await CDPConnection.connect(x.url("web-1"), 30_000);
  await old.send("Browser.getVersion");
  assert.equal(usesOf(x)["web-1"].cdp, 1);
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-1" } as any);
  await old.send("Browser.getVersion").catch(() => {});
  assert.deepEqual(usesOf(x), {}, "a message of the ended scope's open connection");
  await x.sessions([session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  assert.deepEqual(usesOf(x), {}, "a drop by set_sessions");
  await x.sessions([session("web-1", "owner/repo", me())]);
  assert.deepEqual(usesOf(x), {}, "the old events do not come back");
  const model = (x.agent as any).relay.model;
  await until(() => model.notReady() === null && model.named("web-1"), "the scope's list", 20_000);
  const again = await CDPConnection.connect(x.url("web-1"), 30_000);
  await again.send("Browser.getVersion");
  assert.equal(usesOf(x)["web-1"].cdp, 1, "the scope's uses count again");
  await again.close();
  await old.close().catch(() => {});
});

test("scope_uses: a part with sources that keep an ended scope's events shows none until a set_sessions names the scope; nameEnded forgets that exact name only", async () => {
  const { UsesPart } = await import("../src/service/uses.ts");
  const data = new Map<string, { cdp: number; calls: number; last: number | null }>([["web-1", { cdp: 0, calls: 0, last: 5 }], ["Web-1", { cdp: 0, calls: 0, last: 6 }]]);
  const part = new UsesPart({ sources: [{ read: () => new Map(data), forget: (scope) => { data.delete(scope); } }] });
  const named = (...scopes: string[]) => ({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: scopes.map((scope) => ({ scope })), remote: [] }) as any;
  const keys = () => Object.keys((part.status() as any).uses);
  part.setSessions(named("web-1", "Web-1"));
  data.set("web-1", { cdp: 0, calls: 0, last: 5 }); data.set("Web-1", { cdp: 0, calls: 0, last: 6 });
  assert.deepEqual(keys(), ["web-1", "Web-1"]);
  part.nameEnded("Web-1");
  assert.deepEqual(keys(), ["web-1"], "the exact name goes, the other name stays");
  part.sessionEnded("web-1");
  data.set("web-1", { cdp: 1, calls: 0, last: 9 });
  assert.deepEqual(keys(), [], "an event after the end");
  part.setSessions(named("web-1"));
  data.set("web-1", { cdp: 1, calls: 0, last: 10 });
  assert.deepEqual(keys(), ["web-1"]);
});

test("scope_uses: the service's waits count only a live scope: a local session, the blanket session and a remote item count; a wait of a scope that ended or that no set_sessions names adds no entry", async () => {
  const { ScopeWaits } = await import("../src/service/uses.ts");
  const st = new Stage1a({ agentDoor: { url: (x) => x, state: () => ({ form: "pidfd" }) }, parts: [] });
  const item = (scope: string, pid: number, extra: object = {}) => ({ scope, repo: null, roots: [{ pid, start: 6000 }], cgroup: null, lifetime_id: null, mcp_token: null, ...extra });
  assert.deepEqual(await st.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [item("web-1", 3100), item("bl-1", 3200, { blanket: true })],
    remote: [{ scope: "box1/web-9", box: "box1", list: "md", mcp_token: "a".repeat(64) }], box: { hosts: [], cookie_names: [] } } as any), { data: {} });
  const waits = new ScopeWaits((scope) => st.liveScope(scope));
  for (const scope of ["web-1", "bl-1", "box1/web-9", "web-2"]) assert.equal(await waits.wait(scope, "calls", async () => scope), scope, "the wait runs");
  assert.deepEqual([...waits.read().keys()], ["web-1", "bl-1", "box1/web-9"]);
  await st.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-1" } as any);
  waits.forget("web-1");
  await waits.wait("web-1", "cdp", async () => null);
  assert.deepEqual([...waits.read().keys()], ["bl-1", "box1/web-9"], "a wait after the scope's end");
});

test("scope_uses, an upgrade whose wait for the browser ends in a 503: its cdp goes back to 0, and last_ms is the end of the wait", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const why = "The agent browser could not get ready: the test's start failed.";
  const held: (() => void)[] = [];
  (x.part as any).wake = () => new Promise<string>((r) => held.push(() => r(why)));
  const got = raw(x.url("web-1"));
  await until(() => held.length === 1, "the upgrade waits");
  assert.deepEqual([usesOf(x)["web-1"].cdp, usesOf(x)["web-1"].calls], [1, 0]);
  const startedAt = usesOf(x)["web-1"].last_ms;
  await sleep(20);
  held[0]();
  const r = await got;
  assert.deepEqual([r.status, r.body], [503, why]);
  const end = usesOf(x)["web-1"];
  assert.deepEqual([end.cdp, end.calls], [0, 0]);
  assert.ok(end.last_ms > startedAt && end.last_ms <= Date.now(), "the end of the wait is the last use");
});

test("scope_uses, the operator's stop of Chrome closes the scope's connections: its cdp goes back to 0", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me())]);
  const cdp = await CDPConnection.connect(x.url("web-1"), 30_000);
  try {
    await cdp.send("Browser.getVersion");
    assert.equal(usesOf(x)["web-1"].cdp, 1);
    assert.deepEqual(await x.state.handle({ t: "req", id: "st", op: "stop", by: OPERATOR_BY } as any), { data: {} });
    await until(() => usesOf(x)["web-1"].cdp === 0, "the stop closes the connection");
    assert.equal(x.w.named("chromium").length, 0, "Chrome stopped");
    assert.equal(usesOf(x)["web-1"].calls, 0);
  } finally { await cdp.close().catch(() => {}); }
});

test("scope_uses, a tool call that still runs at its scope's session_ended ends after it, and the scope stays out of uses", { skip: process.platform !== "linux", timeout: 90_000 }, async (t) => {
  const [tok] = control.testTokens;
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint })]);
  const init = await mcpPost(x, "web-1", tok.token, MCP_INIT);
  assert.equal(init.status, 200, init.text);
  const first = await mcpPost(x, "web-1", tok.token, toolCall(2, "browser_tabs"), init.sid);
  assert.equal(first.status, 200, first.text);
  const w = x.mcp!.mcpTransport!.workerOf("web-1")!;
  const request = w.request.bind(w);
  let finish: (() => void) | null = null;
  w.request = (s, m) => (m.method === "tools/call" ? new Promise((r) => { finish = () => r({ jsonrpc: "2.0", id: m.id, result: { content: [], isError: false } } as any); }) : request(s, m));
  let ended = false;
  const call = mcpPost(x, "web-1", tok.token, toolCall(3, "browser_tabs"), init.sid).then(() => "answered", () => "closed").finally(() => { ended = true; });
  await until(() => usesOf(x)["web-1"]?.calls === 1, "the call runs");
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-1" } as any);
  assert.equal(ended, false, "the call still runs at the scope's end");
  assert.deepEqual(usesOf(x), {});
  await call;
  (finish as (() => void) | null)?.();
  await sleep(50);
  assert.deepEqual(usesOf(x), {}, "the call's end after the scope's end");
});

test("scope_uses, the service's wiring: a tool call that reaches the service's MCP transport for a scope that ended, or that no set_sessions names, adds no entry to the transport's own count; a live scope's call does", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const [tok] = control.testTokens;
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] }, mcp: true });
  await x.sessions([session("web-1", "owner/repo", me(), { lifetime_id: "lt-1", mcp_token: tok.fingerprint }), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }], { lifetime_id: "lt-2" })]);
  await x.state.handle({ t: "req", id: "e", op: "session_ended", by: DAEMON, scope: "web-2" } as any);
  const transport = x.mcp!.mcpTransport!;
  const server = createServer((r: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(r.url ?? "")?.[1] ?? "none";
    void Promise.resolve(transport.request(r, res, scope, async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/`;
  const post = (scope: string, body: object, sid?: string | null) => fetch(base + scope, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  for (const scope of ["web-1", "web-2", "web-9"]) {
    const init = await post(scope, MCP_INIT);
    await init.text();
    assert.equal(init.status, 200, `${scope}: initialize`);
    const sid = init.headers.get("mcp-session-id");
    await post(scope, { jsonrpc: "2.0", method: "notifications/initialized" }, sid).then((r) => r.text());
    const call = await post(scope, toolCall(2, "PageFetch"), sid);
    await call.text();
    assert.equal(call.status, 200, `${scope}: the call`);
  }
  assert.equal(x.logs.filter((l) => /^page-fetch: scope web-[129], host 127\.0\.0\.1, result refused/.test(l)).length, 3, "PageFetch ran for each scope");
  assert.deepEqual([...x.mcp!.scopeUses().keys()], ["web-1"]);
  assert.deepEqual(Object.keys(usesOf(x)), ["web-1"]);
});

test("scope_uses: cdp goes back to 0 after a lease close and after a control-off close", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "owner/repo", me()), session("web-2", "owner/repo", [{ pid: 999_999, start: 1 }])]);
  const c1 = await CDPConnection.connect(x.url("web-1"), 30_000);
  await c1.send("Browser.getVersion");
  assert.equal(usesOf(x)["web-1"].cdp, 1);
  assert.deepEqual(await x.state.handle({ t: "req", id: "l", op: "set_lease", by: DAEMON, scope: "web-2", until_ms: Date.now() + 60_000 } as any), { data: {} });
  await until(() => usesOf(x)["web-1"].cdp === 0, "the lease close");
  await x.state.handle({ t: "req", id: "l2", op: "set_lease", by: DAEMON, scope: null } as any);
  const c2 = await CDPConnection.connect(x.url("web-1"), 30_000);
  await c2.send("Browser.getVersion");
  assert.equal(usesOf(x)["web-1"].cdp, 1);
  await x.state.handle({ ...CONFIG, control: false, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  await until(() => usesOf(x)["web-1"].cdp === 0, "the control-off close");
});

test("scope_uses: a refused upgrade (a scope with no site, control off) adds no entry", { skip: process.platform !== "linux", timeout: 60_000 }, async (t) => {
  const x = await svc(t, { lists: { "owner.repo": ["a.example"] } });
  await x.sessions([session("web-1", "other/none", me())]);
  const noList = await raw(x.url("web-1"));
  assert.equal(noList.status, 503);
  assert.deepEqual(usesOf(x), {});
  await x.sessions([session("web-1", "owner/repo", me())]);
  await x.state.handle({ ...CONFIG, control: false, by: { kind: "daemon", user: "ann", via: "config" } } as any);
  const off = await raw(x.url("web-1"));
  assert.equal(off.status, 503);
  assert.deepEqual(usesOf(x), {});
});
