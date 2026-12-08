// The idle close of an MCP session's browser connection (contract C11, the MCP inside the service; C12, `uses`): an MCP
// session with no call of a tool that needs the browser for its idle time (the smaller of 5 minutes and
// `idle_stop_minutes` less 1 minute, at least 1 minute) closes its browser connection, and its next such tool connects
// again, as after browser_close. These tests start no Chrome, no Xvfb and no display: the MCP's CDP connection goes to
// the relay of test/fake-bridge.ts, whose fake peer reader says that the peer is this process (the service's own pid),
// so only a ticket admits it. The session tests run the MCP server object in this process with a fake clock; the
// transport tests run the scope's worker thread (the real one, and test/fixtures/mcp-answer-worker.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { PeerGate, type PeerReader } from "../src/relay/peer.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { openMcpServer, type Message } from "../src/service/mcp/session.ts";
import { Tickets } from "../src/service/mcp/ticket.ts";
import { McpTransport } from "../src/service/mcp/transport.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";
import { ROOT } from "./helpers.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const SESSION = "../src/service/mcp/session.ts";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { roots: { listChanged: true } }, clientInfo: { name: "test-client", version: "0" } } };
const LINE2 = { t: "allowlist", lists: { a: ["a.example"] }, scopes: { "web-1": "a", "web-2": "a" }, default: null };
const MIN = 60_000;
const cancelNote = (requestId: unknown) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, reason: "the test cancels it" } });
const toolCall = (id: unknown, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

/** A relay of fake-bridge.ts whose fake peer reader says that each peer is this process (the service's own pid). */
function selfReader(pid = process.pid): PeerReader {
  return { form: "stat", peer: () => ({ pid, uid: 1001, pidfd: null, start: 77 }), proc: (p) => (p === pid ? { ppid: 1, start: 77, state: "S" } : null), cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {} };
}

/** The idle close's time of `idle_stop_minutes` (session.ts), read at each test so that each test fails alone before it. */
async function idleCloseMs(minutes: number): Promise<number> {
  const m = (await import(SESSION)) as { mcpIdleCloseMs?: (minutes: number) => number };
  assert.equal(typeof m.mcpIdleCloseMs, "function", "session.ts exports mcpIdleCloseMs");
  return m.mcpIdleCloseMs!(minutes);
}

/** A fake clock for the idle timer: the timers that wait (their times), and `advance`, which runs each one that is due. */
type Clock = { timer: (ms: number, f: () => void) => () => void; waits: () => number[]; advance: (ms: number) => void };
function fakeClock(): Clock {
  let now = 0;
  const timers = new Set<{ at: number; ms: number; f: () => void }>();
  return {
    timer: (ms, f) => { const t = { at: now + ms, ms, f }; timers.add(t); return () => { timers.delete(t); }; },
    waits: () => [...timers].map((t) => t.ms),
    advance: (ms) => {
      now += ms;
      for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= now && timers.delete(t)) t.f();
    },
  };
}

type InProcess = {
  s: Awaited<ReturnType<typeof openMcpServer>>; got: Message[]; events: string[]; connects: () => number;
  answerOf: (id: number, ms?: number) => Promise<Message>; call: (id: number, name: string, args?: Record<string, unknown>) => Promise<Message>;
  tabs: (id: number) => Promise<void>; close: () => Promise<void>;
};
/**
 * One MCP server object in this process, as the scope's worker makes it: its context getter connects to the relay with a
 * ticket of web-1, `closeBrowser` closes that connection after `onClose` (the test's own step, with the close's number),
 * and its idle timer is the fake clock's. `events` gives the order of the connects, the closes and the answers.
 */
async function inProcess(r: Harness, tickets: Tickets, o: { idleMs: number; clock: Clock; onClose?: (n: number, x: InProcess) => Promise<void> }): Promise<InProcess> {
  const { chromium } = createRequire(join(ROOT, "src/service/mcp/session.ts"))("playwright-core") as { chromium: { connectOverCDP(url: string, o: Record<string, unknown>): Promise<{ contexts(): unknown[]; close(): Promise<void> }> } };
  const dir = tempDir("ab-mcp-idle-");
  const got: Message[] = [];
  const events: string[] = [];
  let browser: { close(): Promise<void> } | null = null;
  let connects = 0, closes = 0;
  const answerOf = (id: number, ms = 20_000) => until(() => got.find((m) => m.id === id), `the answer ${id}`, ms);
  const x: InProcess = {
    s: null as unknown as InProcess["s"], got, events, connects: () => connects, answerOf,
    call: (id, name, args = {}) => { x.s.deliver(toolCall(id, name, args)); return answerOf(id); },
    tabs: async (id) => {
      const a = await x.call(id, "browser_tabs", { action: "list" });
      assert.ok(a.result && !JSON.stringify(a).includes("waitForInitialized"), JSON.stringify(a).slice(0, 300));
    },
    close: async () => { try { await x.s?.close(); await (browser as { close(): Promise<void> } | null)?.close().catch(() => {}); } finally { rmSync(dir, { recursive: true, force: true }); } },
  };
  try {
    x.s = await openMcpServer({
      list: LIST, folder: dir, answer: (m) => { got.push(m); events.push(`answer ${String(m.id)}`); },
      context: async () => {
        connects++;
        const b = await chromium.connectOverCDP(`${r.url("web-1")}?ticket=${tickets.mint("web-1")}`, { noDefaults: true, timeout: 30_000 });
        browser = b;
        events.push("connect");
        return b.contexts()[0];
      },
      closeBrowser: async () => {
        events.push("close");
        await o.onClose?.(++closes, x);
        const b = browser;
        browser = null;
        await b?.close().catch(() => {});
        events.push("closed");
      },
      idle: { ms: () => o.idleMs, timer: o.clock.timer },
    });
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
  x.s.deliver(INIT);
  await answerOf(1);
  x.s.deliver({ jsonrpc: "2.0", method: "notifications/initialized" });
  return x;
}

/** The relay of fake-bridge.ts with the service's tickets, ready with LINE2; `f` gets it, and the relay closes after. */
async function withRelay(f: (r: Harness, tickets: Tickets) => Promise<void>): Promise<void> {
  const tickets = new Tickets();
  const r = await harness({ peerCheck: new PeerGate({ reader: selfReader(), uid: 1001 }), tickets } as Parameters<typeof harness>[0]);
  try { await r.ready(LINE2); await f(r, tickets); } finally { await r.close(); }
}

// ------------------------------------------------------------------ the idle time

test("the idle time: the smaller of 5 minutes and idle_stop_minutes less 1 minute, at least 1 minute (3 gives 2 minutes, 10 gives 5, 1 gives 1)", async () => {
  for (const [minutes, ms] of [[3, 2 * MIN], [10, 5 * MIN], [1, MIN], [2, MIN], [5, 4 * MIN], [6, 5 * MIN], [1440, 5 * MIN]]) {
    assert.equal(await idleCloseMs(minutes), ms, `idle_stop_minutes ${minutes}`);
  }
});

// ------------------------------------------------------------------ the MCP server object, with a fake clock

test("an idle MCP session closes its browser connection at the idle time (idle_stop_minutes 3, 10 and 1), its connection at the agent door ends, and its next tool connects again and works", { timeout: 120_000 }, async () => {
  await withRelay(async (r, tickets) => {
    for (const minutes of [3, 10, 1]) {
      const idle = await idleCloseMs(minutes);
      const clock = fakeClock();
      const x = await inProcess(r, tickets, { idleMs: idle, clock });
      try {
        assert.deepEqual(clock.waits(), [], "no timer before the first tool");
        await x.tabs(9);
        assert.equal(x.connects(), 1);
        await until(() => r.relay.model.connectionCount === 1, "the MCP's connection at the agent door", 20_000);
        assert.deepEqual(clock.waits(), [idle], `the idle time of idle_stop_minutes ${minutes} counts from the end of the call`);
        clock.advance(idle - 1);
        await sleep(200);
        assert.ok(!x.events.includes("close"), "no close before the idle time");
        assert.equal(r.relay.model.connectionCount, 1);
        x.events.length = 0;
        clock.advance(1);
        await until(() => x.events.includes("closed"), "the idle close", 20_000);
        await until(() => r.relay.model.connectionCount === 0, "the connection at the agent door ends", 20_000);
        assert.deepEqual(x.events, ["close", "closed"], "the close sends no answer");
        assert.deepEqual(clock.waits(), [], "no timer while no connection is open");
        await x.tabs(10);
        assert.equal(x.connects(), 2, "the next tool connects again");
        await until(() => r.relay.model.connectionCount === 1, "the new connection at the agent door", 20_000);
        assert.deepEqual(clock.waits(), [idle], "the new connection's idle time");
      } finally { await x.close(); }
      await until(() => r.relay.model.connectionCount === 0, "the session's end closes its connection", 20_000);
    }
  });
});

test("an idle close never cuts a tool call that runs: a call that starts stops the idle time, and the time counts again from its end", { timeout: 120_000 }, async () => {
  await withRelay(async (r, tickets) => {
    const idle = await idleCloseMs(3);
    const clock = fakeClock();
    const x = await inProcess(r, tickets, { idleMs: idle, clock });
    try {
      await x.tabs(9);
      assert.deepEqual(clock.waits(), [idle]);
      clock.advance(idle - 1);
      // browser_wait_for with a time runs for that time (a real second), with the connection open.
      x.s.deliver(toolCall(10, "browser_wait_for", { time: 1 }));
      assert.deepEqual(clock.waits(), [], "the call stops the idle time at once");
      clock.advance(10 * idle);
      await x.answerOf(10);
      assert.ok(!x.events.includes("close"), "no close while the call ran");
      assert.equal(r.relay.model.connectionCount, 1);
      assert.deepEqual(clock.waits(), [idle], "the idle time counts again from the call's end");
      // Two calls that overlap: the time counts only from the end of the last one.
      x.s.deliver(toolCall(11, "browser_wait_for", { time: 1 }));
      x.s.deliver(toolCall(12, "browser_tabs", { action: "list" }));
      await x.answerOf(12);
      assert.deepEqual(clock.waits(), [], "no idle time while a call still runs");
      await x.answerOf(11);
      assert.deepEqual(clock.waits(), [idle]);
      clock.advance(idle);
      await until(() => x.events.includes("closed"), "the idle close after the last call", 20_000);
      assert.equal(x.connects(), 1);
    } finally { await x.close(); }
  });
});

test("a request that comes during the idle close waits until the connection has closed, then reaches the MCP in its order, and a tool call connects again; a cancel of such a request removes it", { timeout: 120_000 }, async () => {
  await withRelay(async (r, tickets) => {
    const idle = await idleCloseMs(10);
    const clock = fakeClock();
    const during: number[][] = [];
    // The test's step in the close: the MCP has not yet seen the browser's `disconnected`.
    const x = await inProcess(r, tickets, {
      idleMs: idle, clock,
      onClose: async (_n, y) => {
        y.s.deliver(toolCall(11, "browser_tabs", { action: "list" }));
        y.s.deliver(toolCall(12, "browser_tabs", { action: "list" }));
        y.s.deliver(cancelNote(12));
        y.s.deliver({ jsonrpc: "2.0", id: 13, method: "ping" });
        const mine = (m: Message) => [11, 12, 13].includes(m.id as number);
        const end = Date.now() + 1_000;
        while (Date.now() < end && !y.got.some(mine)) await sleep(20);
        during.push(y.got.filter(mine).map((m) => m.id as number));
      },
    });
    try {
      await x.tabs(9);
      x.events.length = 0;
      clock.advance(idle);
      const a11 = await x.answerOf(11);
      await x.answerOf(13);
      await sleep(300);
      assert.deepEqual(during, [[]], "no answer while the close runs");
      assert.ok(a11.result && !JSON.stringify(a11).includes("waitForInitialized"), JSON.stringify(a11).slice(0, 300));
      assert.deepEqual(x.events.slice(0, 2), ["close", "closed"]);
      assert.ok(x.events.indexOf("connect") > 1 && x.events.indexOf("connect") < x.events.indexOf("answer 11"), `the held call connects again after the close: ${x.events.join(", ")}`);
      assert.ok(!x.got.some((m) => m.id === 12), "the cancelled held call never reaches the MCP");
      assert.equal(x.connects(), 2);
      assert.deepEqual(clock.waits(), [idle], "the new connection's idle time");
    } finally { await x.close(); }
  });
});

test("a request that needs no browser opens no connection, starts no idle time and does not move it; a call that its client cancelled ends at its cancel", { timeout: 120_000 }, async () => {
  await withRelay(async (r, tickets) => {
    const idle = await idleCloseMs(3);
    const clock = fakeClock();
    const x = await inProcess(r, tickets, { idleMs: idle, clock });
    try {
      x.s.deliver({ jsonrpc: "2.0", id: 2, method: "ping" });
      x.s.deliver({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
      await x.answerOf(2);
      await x.answerOf(3);
      await sleep(200);
      assert.equal(x.connects(), 0, "no connection");
      assert.deepEqual(clock.waits(), [], "no idle time");
      await x.tabs(9);
      clock.advance(idle - 1);
      x.s.deliver({ jsonrpc: "2.0", id: 4, method: "ping" });
      x.s.deliver({ jsonrpc: "2.0", id: 5, method: "tools/list", params: {} });
      await x.answerOf(4);
      await x.answerOf(5);
      assert.deepEqual(clock.waits(), [idle], "the same timer: a request that needs no browser does not move it");
      clock.advance(1);
      await until(() => x.events.includes("closed"), "the close at the first idle time", 20_000);
      await until(() => r.relay.model.connectionCount === 0, "the connection ends", 20_000);
      // A call whose client cancelled it (a cancel that the pinned MCP takes): its answer goes nowhere, and the idle
      // time counts from the cancel.
      await x.tabs(20);
      assert.equal(x.connects(), 2);
      x.s.deliver(toolCall(21, "browser_wait_for", { time: 2 }));
      assert.deepEqual(clock.waits(), []);
      x.s.deliver(cancelNote(21));
      assert.deepEqual(clock.waits(), [idle], "the idle time counts from the cancel");
      x.events.length = 0;
      clock.advance(idle);
      await until(() => x.events.includes("closed"), "the idle close after the cancelled call", 20_000);
      await sleep(2_500);
      assert.ok(!x.got.some((m) => m.id === 21), "no answer of the cancelled call");
      await x.tabs(22);
      assert.equal(x.connects(), 3, "the next tool connects again");
      // A call that its client cancelled before its connect: the idle time starts when the connection opens.
      x.events.length = 0;
      clock.advance(idle);
      await until(() => x.events.includes("closed"), "the idle close", 20_000);
      x.s.deliver(toolCall(23, "browser_tabs", { action: "list" }));
      x.s.deliver(cancelNote(23));
      await until(() => x.events.includes("connect"), "the cancelled call's connect", 20_000);
      assert.deepEqual(clock.waits(), [idle], "the idle time of the connection that the cancelled call opened");
      clock.advance(idle);
      await until(() => x.events.filter((e) => e === "closed").length === 2, "its idle close", 20_000);
      await until(() => r.relay.model.connectionCount === 0, "the connection ends", 20_000);
    } finally { await x.close(); }
  });
});

test("the end of the MCP session stops its idle time, and browser_close leaves none", { timeout: 120_000 }, async () => {
  await withRelay(async (r, tickets) => {
    const idle = await idleCloseMs(3);
    const clock = fakeClock();
    const x = await inProcess(r, tickets, { idleMs: idle, clock });
    try {
      await x.tabs(9);
      assert.deepEqual(clock.waits(), [idle]);
      x.events.length = 0;
      await x.call(10, "browser_close");
      assert.deepEqual(x.events, ["close", "closed", "answer 10"]);
      assert.deepEqual(clock.waits(), [], "no idle time after browser_close: no connection is open");
      await x.tabs(11);
      assert.deepEqual(clock.waits(), [idle]);
      await x.s.close();
      assert.deepEqual(clock.waits(), [], "the session's end stops the idle time");
    } finally { await x.close(); }
  });
});

// ------------------------------------------------------------------ the scope's worker, through the transport

type Reply = { status: number; sid: string | null; body: any; text: string };
async function post(url: string, body: unknown, sid?: string): Promise<Reply> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, sid: r.headers.get("mcp-session-id"), body: parsed, text };
}
async function init(url: string): Promise<string> {
  const r = await post(url, INIT);
  assert.equal(r.status, 200, r.text);
  await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, r.sid!);
  return r.sid!;
}
/** A transport with a plain HTTP front (each request has the port's admission `local`), and `f` with its URL of a scope. */
async function withTransport(o: Record<string, unknown>, f: (x: { t: McpTransport; url: (scope: string) => string }) => Promise<void>): Promise<void> {
  const dir = tempDir("ab-mcp-idle-transport-");
  const t = new McpTransport({ list: LIST, stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, ...o } as ConstructorParameters<typeof McpTransport>[0]);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => { void t.request(req, res, /^\/mcp\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "none", undefined, "local"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try { await f({ t, url: (scope) => `http://127.0.0.1:${port}/mcp/${scope}` }); }
  finally { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await t.stop(); rmSync(dir, { recursive: true, force: true }); }
}

test("the transport gives each scope's worker the idle time of the service's idle_stop_minutes, also after it changes", { timeout: 60_000 }, async () => {
  let minutes = 3;
  await withTransport({ idleStopMinutes: () => minutes, worker: { entry: new URL("./fixtures/mcp-answer-worker.ts", import.meta.url) } }, async ({ url }) => {
    const sid = await init(url("web-1"));
    // The test worker answers browser_console_messages with the idle time that it has now.
    const idleOf = async (id: number) => { const a = await post(url("web-1"), toolCall(id, "browser_console_messages"), sid); return String(a.body?.result?.content?.[0]?.text); };
    assert.equal(await idleOf(10), `idle ${2 * MIN}`, "idle_stop_minutes 3");
    minutes = 10;
    assert.equal(await idleOf(11), `idle ${5 * MIN}`, "idle_stop_minutes 10");
    minutes = 1;
    assert.equal(await idleOf(12), `idle ${MIN}`, "idle_stop_minutes 1");
  });
});

test("through the scope's worker: an idle MCP session's connection closes at the agent door, a request that needs no browser opens none, and the next tool call connects again with a new ticket", { timeout: 90_000 }, async () => {
  await withRelay(async (r, tickets) => {
    let minted = 0;
    await withTransport({ ticketUrl: (scope: string) => { minted++; return `${r.url(scope)}?ticket=${tickets.mint(scope)}`; }, worker: { idleMs: () => 600 } }, async ({ url }) => {
      const sid = await init(url("web-1"));
      const tabs = async (id: number) => {
        const a = await post(url("web-1"), toolCall(id, "browser_tabs", { action: "list" }), sid);
        assert.ok(a.body?.result && !a.text.includes("waitForInitialized"), a.text.slice(0, 300));
      };
      await tabs(9);
      assert.equal(minted, 1);
      await until(() => r.relay.model.connectionCount === 0, "the idle close of the MCP's connection", 20_000);
      const list = await post(url("web-1"), { jsonrpc: "2.0", id: 13, method: "tools/list", params: {} }, sid);
      assert.ok(Array.isArray(list.body?.result?.tools), list.text.slice(0, 300));
      assert.deepEqual((await post(url("web-1"), { jsonrpc: "2.0", id: 14, method: "ping" }, sid)).body?.result, {});
      await sleep(1_000);
      assert.equal(minted, 1, "a request that needs no browser makes no connection");
      assert.equal(r.relay.model.connectionCount, 0);
      await tabs(15);
      assert.equal(minted, 2, "the next tool call connects again, with a new ticket");
      assert.equal(tickets.size, 0, "the ticket is used up");
      await until(() => r.relay.model.connectionCount === 0, "the idle close again", 20_000);
    });
  });
});
