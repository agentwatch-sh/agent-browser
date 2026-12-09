// The time limit of an MCP tool call (contract C11, the transport of the MCP path: a tool call's time limit). One page
// that stops answering on the MCP's browser connection held every later call of that MCP session: the pinned MCP reads
// the title of each open tab for each answer, with no time limit, and its tools do not act on a cancel. So a tools/call
// that the transport sends to the MCP has a time limit; at the limit, and a short grace after a cancel of a call that
// still runs, the scope's worker closes the session's browser connection, and the MCP connects again with a new ticket
// at its next tool. The transport's tests run a test worker (test/fixtures/mcp-hang-worker.ts: no Playwright, no
// browser) with short limits; the worker's and the session's tests run the real worker and the pinned MCP with no
// browser. Every value here is a made-up TEST value; every folder is a temp folder.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { join } from "node:path";
import { holdText } from "../src/human/hold.ts";
import { HOLD_TOOL, readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { Connections } from "../src/service/mcp/connections.ts";
import { cancelledRuns, openMcpServer, type Message } from "../src/service/mcp/session.ts";
import { McpTransport, type HoldHost } from "../src/service/mcp/transport.ts";
import { ScopeWorker } from "../src/service/mcp/workers.ts";
import { harness, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const FIXTURE = new URL("./fixtures/mcp-hang-worker.ts", import.meta.url);
/** The tests' limits (the first values are 120 s, 5 s and 30 s). */
const LIMITS = { callLimitMs: 600, cancelGraceMs: 300, longCallMs: 200, closeWordMs: 200 };
/** The pinned MCP's answer to a call whose browser connection closed under it (the test worker gives it too). */
const CLOSED = "### Error\nError: Target page, context or browser has been closed";
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (id: unknown, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const cancelNote = (requestId: unknown) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, reason: "the test cancels it" } });
const toolText = (id: unknown, text: string, isError = false) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } });
/** The transport's texts at the limit, read at the test's time (a missing export fails each test alone). */
const limitText = async (): Promise<string> => String((await import("../src/service/mcp/transport.ts") as Record<string, unknown>).MCP_CALL_LIMIT_TEXT ?? "no MCP_CALL_LIMIT_TEXT in the code");
const noneText = async (): Promise<string> => String((await import("../src/service/mcp/transport.ts") as Record<string, unknown>).MCP_CALL_LIMIT_NONE_TEXT ?? "no MCP_CALL_LIMIT_NONE_TEXT in the code");

type Answer = { status: number; body: any; text: string; type: string | null };
type World = {
  t: McpTransport; log: string[]; seen: string[]; tickets: () => number; started: (id: unknown) => boolean;
  init: () => Promise<string>;
  post: (body: unknown, sid?: string, o?: { accept?: string; signal?: AbortSignal }) => Promise<Answer>;
  line: (tool: string, what: string) => string;
};

/** A transport of scope web-1 behind a plain HTTP server (a local admission; the browser gate passes at once). */
async function withWorld(f: (w: World) => Promise<void>, parts: Record<string, unknown> = {}): Promise<void> {
  const dir = tempDir("mcp-call-limit-");
  const log: string[] = [], seen: string[] = [];
  let tickets = 0;
  const t = new McpTransport({ list: LIST, stateFolder: join(dir, "state"), ticketUrl: () => { tickets++; return `ws://127.0.0.1:9/devtools/browser/web-1?ticket=test-${tickets}`; }, log: (l) => log.push(l),
    worker: { heapMb: 64, entry: FIXTURE }, ...LIMITS, ...parts } as ConstructorParameters<typeof McpTransport>[0]);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    void Promise.resolve(t.request(req, res, "web-1", async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); else res.destroy(); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/web-1`;
  const post = async (body: unknown, sid?: string, o: { accept?: string; signal?: AbortSignal } = {}): Promise<Answer> => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: o.accept ?? "application/json", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: o.signal ?? AbortSignal.timeout(30_000) });
    const text = await r.text();
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    return { status: r.status, body: parsed, text, type: r.headers.get("content-type") };
  };
  const init = async () => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(INIT) });
    assert.equal(r.status, 200, await r.clone().text());
    const sid = r.headers.get("mcp-session-id")!;
    await r.text();
    t.workerOf("web-1")!.worker.on("message", (m: { t: string; what?: string }) => { if (m.t === "seen") seen.push(m.what!); });
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, sid)).status, 202);
    return sid;
  };
  try {
    await f({ t, log, seen, tickets: () => tickets, started: (id) => seen.some((x) => x.startsWith(`call ${JSON.stringify(id)} on connection `)), init, post, line: (tool, what) => `mcp: MCP session 1 (scope web-1): a tools/call of ${tool} ${what}` });
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIMIT_LINE = "passed its time limit (0.6 s); its browser connection closes";
const NONE_LINE = "passed its time limit (0.6 s); its browser connection had closed already";
const LONG_LINE = "still runs after 0.2 s";
const GRACE_LINE = "still ran 0.3 s after its cancel; its browser connection closes";

test("at its time limit a tool call gets the tool error; the MCP gets a cancel of its id, then the worker closes the session's browser connection; another running call of the session ends with the MCP's error of a closed browser; the id is free; the next call connects again with a new ticket", { timeout: 30_000 }, async () => {
  const LIMIT = await limitText();
  await withWorld(async (w) => {
    const sid = await w.init();
    assert.deepEqual((await w.post(call(2, "browser_snapshot"), sid)).body, toolText(2, "ok"));
    assert.equal(w.tickets(), 1, "the first tool call connects with a ticket");
    const started = performance.now();
    const stuck = w.post(call(3, "browser_wait_for", { time: 5 }), sid);
    await until(() => w.started(3), "the stuck call");
    await sleep(150);
    const other = w.post(call(4, "browser_wait_for", { text: "other" }), sid);
    await until(() => w.started(4), "the other call");
    const a = await stuck;
    const took = performance.now() - started;
    assert.ok(took >= LIMITS.callLimitMs - 30 && took < LIMITS.callLimitMs + 1_500, `the limit's answer after ${Math.round(took)} ms`);
    assert.deepEqual([a.status, a.type, a.body], [200, "application/json", toolText(3, LIMIT, true)], "the limit's tool error");
    const b = await other;
    assert.ok(performance.now() - started < LIMITS.callLimitMs + 150 + LIMITS.callLimitMs - 50, "the other call ended at the close, before its own limit");
    assert.deepEqual(b.body, toolText(4, CLOSED, true), "the other call: the MCP's error of a closed browser");
    // The cancel goes first, so the MCP gives the stuck call no answer; then the close.
    const cancel = w.seen.indexOf("cancel 3"), close = w.seen.indexOf("closeBrowser at the limit of 3: closed");
    assert.ok(cancel >= 0 && close > cancel, w.seen.join("\n"));
    assert.ok(w.seen.includes("end 3 (cancelled: no answer)"), w.seen.join("\n"));
    assert.deepEqual(w.log.filter((l) => l.includes(LIMIT_LINE)), [w.line("browser_wait_for", LIMIT_LINE)], "one line of the limit");
    assert.deepEqual(w.log.filter((l) => l.includes(LONG_LINE)), [w.line("browser_wait_for", LONG_LINE), w.line("browser_wait_for", LONG_LINE)], "one line for each call that ran long");
    // The id is free at once, and the next call connects again with a new ticket.
    assert.deepEqual((await w.post({ jsonrpc: "2.0", id: 3, method: "ping" }, sid)).body, { jsonrpc: "2.0", id: 3, result: {} });
    assert.deepEqual((await w.post(call(5, "browser_snapshot"), sid)).body, toolText(5, "ok"));
    assert.equal(w.tickets(), 2, "a new ticket after the close");
    assert.equal(w.t.activity().calls, 0, "no call is a use any more");
    assert.ok(!w.log.some((l) => /ticket=|web-1\?|test-\d/.test(l)), "no ticket in the log");
  });
});

test("in a stream the limit's tool error is the last event", { timeout: 30_000 }, async () => {
  const LIMIT = await limitText();
  await withWorld(async (w) => {
    const sid = await w.init();
    const r = await w.post(call(6, "browser_wait_for", { time: 5 }), sid, { accept: "application/json, text/event-stream" });
    assert.equal(r.type, "text/event-stream");
    const last = r.text.trim().split("\n\n").at(-1)!;
    assert.deepEqual(JSON.parse(last.split("\n").find((x) => x.startsWith("data: "))!.slice(6)), toolText(6, LIMIT, true));
  }, { streamAfterMs: 100, beatMs: 100 });
});

test("the id 0, which the pinned MCP does not cancel: the call gets the tool error at the limit, the MCP gets no cancel, and the id stays busy until the MCP's answer, which goes nowhere", { timeout: 30_000 }, async () => {
  const LIMIT = await limitText();
  await withWorld(async (w) => {
    const sid = await w.init();
    const a = await w.post(call(0, "browser_wait_for", { text: "late 500" }), sid);
    assert.deepEqual(a.body, toolText(0, LIMIT, true));
    assert.ok(w.seen.includes("closeBrowser at the limit of 0: closed"));
    const busy = await w.post({ jsonrpc: "2.0", id: 0, method: "ping" }, sid);
    assert.deepEqual([busy.status, busy.body?.error?.code], [400, -32600], "the id is still busy");
    await until(() => w.seen.includes("end 0"), "the MCP's late answer");
    await sleep(50);
    assert.deepEqual((await w.post({ jsonrpc: "2.0", id: 0, method: "ping" }, sid)).body, { jsonrpc: "2.0", id: 0, result: {} }, "free after the MCP's answer");
    assert.ok(!w.seen.includes("cancel 0"), "no cancel of the id 0");
  });
});

test("a client's cancel of a call that still runs: its POST gets the cancelled answer at once, and after the grace the worker closes the session's browser connection; the next call connects again", { timeout: 30_000 }, async () => {
  await withWorld(async (w) => {
    const sid = await w.init();
    const p = w.post(call(7, "browser_wait_for", { time: 5 }), sid);
    await until(() => w.started(7), "the call");
    assert.equal(w.tickets(), 1);
    const cancelled = performance.now();
    assert.equal((await w.post(cancelNote(7), sid)).status, 202);
    assert.equal((await p).body?.error?.code, -32800, "the cancelled answer");
    assert.ok(!w.log.some((l) => l.includes("after its cancel")), "no close before the grace");
    await until(() => w.log.includes(w.line("browser_wait_for", GRACE_LINE)), "the close after the grace", 5_000);
    assert.ok(performance.now() - cancelled >= LIMITS.cancelGraceMs - 30, "after the grace");
    assert.ok(w.seen.includes("closeBrowser after the cancel of 7: closed"), w.seen.join("\n"));
    assert.deepEqual((await w.post(call(8, "browser_snapshot"), sid)).body, toolText(8, "ok"));
    assert.equal(w.tickets(), 2, "a new ticket after the close");
  });
});

test("a cancelled call that ends within the grace: no close, no line, and the connection stays", { timeout: 30_000 }, async () => {
  await withWorld(async (w) => {
    const sid = await w.init();
    const p = w.post(call(9, "browser_wait_for", { text: "ends 100" }), sid);
    await until(() => w.started(9), "the call");
    assert.equal((await w.post(cancelNote(9), sid)).status, 202);
    assert.equal((await p).body?.error?.code, -32800);
    await until(() => w.seen.includes("closeBrowser after the cancel of 9: none"), "the check after the grace", 5_000);
    assert.ok(w.seen.includes("end 9 (cancelled: no answer)"));
    assert.ok(!w.log.some((l) => l.includes("after its cancel")), w.log.join("\n"));
    assert.deepEqual((await w.post(call(10, "browser_snapshot"), sid)).body, toolText(10, "ok"));
    assert.equal(w.tickets(), 1, "the same connection");
  });
});

test("a client that closes its connection: the transport's own cancel goes to the MCP, and after the grace the worker closes the browser connection", { timeout: 30_000 }, async () => {
  await withWorld(async (w) => {
    const sid = await w.init();
    const ac = new AbortController();
    const p = w.post(call(11, "browser_wait_for", { time: 5 }), sid, { signal: ac.signal }).catch(() => "closed");
    await until(() => w.started(11), "the call");
    ac.abort();
    assert.equal(await p, "closed");
    await until(() => w.seen.includes("cancel 11"), "the transport's cancel");
    await until(() => w.log.includes(w.line("browser_wait_for", GRACE_LINE)), "the close after the grace", 5_000);
    assert.equal(w.t.activity().calls, 0);
  });
});

test("a call that runs long but ends before the limit: one line, and its own answer", { timeout: 30_000 }, async () => {
  await withWorld(async (w) => {
    const sid = await w.init();
    assert.deepEqual((await w.post(call(12, "browser_wait_for", { text: "ends 400" }), sid)).body, toolText(12, "waited"));
    assert.deepEqual(w.log.filter((l) => l.includes("browser_wait_for")), [w.line("browser_wait_for", LONG_LINE)]);
    assert.ok(!w.seen.some((s) => s.startsWith("closeBrowser")), "no close");
  });
});

test("the press and hold's own browser_hover has the limit: the hold gets the hover's failure with the limit's text, and the browser connection closes", { timeout: 30_000 }, async () => {
  const LIMIT = await limitText();
  const host: HoldHost = { pressHold: async (_scope, _o, hover) => { const h = await hover(); return h.ok ? { ok: false, why: "the test's hover did not fail" } : { ok: false, why: h.why }; } };
  await withWorld(async (w) => {
    const sid = await w.init();
    const r = await w.post(call(13, HOLD_TOOL, { ref: "e12" }), sid);
    assert.deepEqual(r.body, toolText(13, holdText({ ok: false, why: `the hover of the element failed: ${LIMIT}` }), true));
    assert.ok(w.log.includes(w.line("browser_hover", LIMIT_LINE)), w.log.join("\n"));
    assert.ok(w.seen.some((x) => /^closeBrowser at the limit of "agent-browser-press-hold-.+": closed$/.test(x)), w.seen.join("\n"));
  }, { hold: () => host });
});

test("two calls at the limit on one connection: the first closes it; a later call opens a new one; the second call's limit closes nothing, because its connection had closed already, and its tool error claims no close; the new connection stays", { timeout: 30_000 }, async () => {
  const LIMIT = await limitText(), NONE = await noneText();
  await withWorld(async (w) => {
    const sid = await w.init();
    const a = w.post(call(20, "browser_wait_for", { time: 5 }), sid);
    await until(() => w.started(20), "the first call");
    await sleep(350);
    // The second call runs on and on after its connection's close (a call that waits for something else).
    const b = w.post(call(21, "browser_wait_for", { text: "deaf" }), sid);
    await until(() => w.started(21), "the second call");
    assert.ok(w.seen.includes("call 20 on connection 1") && w.seen.includes("call 21 on connection 1"), w.seen.join("\n"));
    assert.deepEqual((await a).body, toolText(20, LIMIT, true));
    assert.deepEqual((await w.post(call(22, "browser_snapshot"), sid)).body, toolText(22, "ok"));
    assert.ok(w.seen.includes("call 22 on connection 2"), w.seen.join("\n"));
    assert.equal(w.tickets(), 2, "the later call opened a new connection");
    assert.deepEqual((await b).body, toolText(21, NONE, true), "the second call's tool error");
    assert.ok(w.seen.includes("closeBrowser at the limit of 21: none"), w.seen.join("\n"));
    assert.deepEqual(w.log.filter((l) => l.includes("passed its time limit")), [w.line("browser_wait_for", LIMIT_LINE), w.line("browser_wait_for", NONE_LINE)]);
    assert.deepEqual((await w.post(call(23, "browser_snapshot"), sid)).body, toolText(23, "ok"));
    assert.equal(w.tickets(), 2, "the new connection stays open");
  });
});

test("a worker that gives no word on the close at the limit within the wait: the call gets the tool error that claims no close", { timeout: 30_000 }, async () => {
  const NONE = await noneText();
  await withWorld(async (w) => {
    const sid = await w.init();
    const started = performance.now();
    const r = await w.post(call(24, "browser_wait_for", { text: "mute" }), sid);
    assert.deepEqual(r.body, toolText(24, NONE, true));
    assert.ok(performance.now() - started >= LIMITS.callLimitMs + LIMITS.closeWordMs - 30, "after the wait for the worker's word");
    assert.ok(w.seen.includes("closeBrowser at the limit of 24: no word"));
    assert.ok(w.log.includes(w.line("browser_wait_for", NONE_LINE)), w.log.join("\n"));
  });
});

test("a worker whose SDK has no map of its running requests: the close after a cancel is off, and one log line says so, once", { timeout: 30_000 }, async () => {
  const OFF = String((await import("../src/service/mcp/transport.ts") as Record<string, unknown>).MCP_GRACE_OFF_LINE ?? "no MCP_GRACE_OFF_LINE in the code");
  assert.equal(OFF, "mcp: the cancel's grace close is off: the MCP SDK's request map is missing");
  await withWorld(async (w) => {
    const sid = await w.init();
    for (const id of [25, 26]) {
      const p = w.post(call(id, "browser_wait_for", { text: "blind" }), sid);
      await until(() => w.started(id), `the call ${id}`);
      assert.equal((await w.post(cancelNote(id), sid)).status, 202);
      assert.equal((await p).body?.error?.code, -32800);
      await until(() => w.seen.includes(`closeBrowser after the cancel of ${id}: blind`), `the check of ${id}`, 5_000);
    }
    await sleep(50);
    assert.deepEqual(w.log.filter((l) => l === OFF), [OFF], "once");
    assert.ok(!w.log.some((l) => l.includes("after its cancel")), "no close");
    assert.equal(w.tickets(), 1);
  });
});

// ------------------------------------------------------------------ the real worker and the pinned MCP, with no browser

test("the pinned MCP: a call whose cancel the SDK took still runs until its handler ends (running), and so does a browser_close whose cancel the session keeps from the MCP", { timeout: 60_000 }, async () => {
  const got: Message[] = [];
  let release: (() => void) | null = null;
  const s = await openMcpServer({ list: LIST, folder: "/nonexistent-test-folder/mcp/t/", context: () => new Promise((_, reject) => { release = () => reject(new Error("no browser in this test")); }), answer: (m) => got.push(m) });
  const running = (id: unknown) => (s as unknown as { running?: (id: unknown) => boolean }).running?.(id) ?? "no running() in the code";
  try {
    s.deliver(INIT);
    await until(() => got.find((m) => m.id === 1), "initialize's answer");
    s.deliver({ jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(running(2), false, "no call");
    s.deliver(call(2, "browser_tabs", { action: "list" }));
    await until(() => release !== null, "the call waits for its browser");
    assert.equal(running(2), false, "a call that its client did not cancel");
    s.deliver(cancelNote(2));
    await until(() => running(2) === true, "the cancel's mark");
    release!(); release = null;
    await until(() => running(2) === false, "the call's end");
    // browser_close: its cancel never reaches the MCP (session.ts), and it runs until its answer.
    s.deliver(call(3, "browser_close"));
    await until(() => release !== null, "browser_close waits for its browser");
    s.deliver(cancelNote(3));
    assert.equal(running(3), true, "the browser_close that runs");
    release!();
    await until(() => running(3) === false, "browser_close's end");
    await sleep(200);
    assert.deepEqual(got.filter((m) => m.id === 2 || m.id === 3), [], "no answer of a cancelled call");
  } finally { await s.close(); }
});

test("the real worker: the close of a call's connection is none for a call that it does not know, for a call that runs on no open connection (its connect waits) and for a session that it does not have; never blind with the pinned SDK", { timeout: 90_000 }, async () => {
  const dir = tempDir("mcp-call-limit-worker-");
  // A CDP endpoint that takes the connection and never answers its upgrade: the call's connect waits (up to 30 s).
  const sockets = new Set<Socket>();
  const tcp = createTcpServer((c) => { sockets.add(c); c.on("error", () => {}); });
  await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
  const cdp = `ws://127.0.0.1:${(tcp.address() as { port: number }).port}/devtools/browser/t-limit?ticket=test-ticket`;
  const w = new ScopeWorker("t-limit", { list: LIST, folder: `${dir}/`, ticketUrl: () => cdp, ended: () => {}, log: () => {} });
  try {
    assert.equal(await w.open("s1"), null);
    assert.ok((await w.request("s1", INIT))?.result);
    w.notify("s1", { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(await w.closeBrowser("s1", 2, "limit"), "none", "no such call");
    const p = w.request("s1", call(2, "browser_tabs", { action: "list" }));
    await until(() => sockets.size > 0, "the MCP's connect", 20_000);
    w.notify("s1", cancelNote(2));
    w.drop("s1", 2);
    assert.equal(await p, null);
    await sleep(100);
    assert.equal(await w.closeBrowser("s1", 2, "cancel"), "none", "the call runs on no open connection yet (and the SDK's map is there: no blind answer)");
    assert.equal(await w.closeBrowser("s9", 5, "limit"), "none", "no such session");
  } finally {
    await w.stop();
    for (const c of sockets) c.destroy();
    await new Promise<void>((r) => tcp.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the connections' numbers (connections.ts): a call runs on the open connection, or on the next one when none is open; the check is true only for that connection, once; a later connection is never the earlier call's", () => {
  const c = new Connections<string>();
  assert.equal(c.call("s1", 1), 1, "no connection yet: the next one");
  assert.equal(c.opened("s1", "b1"), undefined);
  assert.equal(c.call("s1", 2), 1, "the open one");
  assert.equal(c.runsOn("s1", 1), true);
  assert.equal(c.runsOn("s1", 1), false, "one check for each call");
  assert.deepEqual(c.take("s1"), { n: 1, browser: "b1" }, "the close takes the open connection");
  assert.equal(c.call("s1", 3), 2);
  assert.equal(c.opened("s1", "b2"), undefined);
  assert.equal(c.runsOn("s1", 2), false, "the call of the closed connection 1 closes nothing of connection 2");
  assert.equal(c.call("s1", 4), 2);
  c.answered("s1", 4);
  assert.equal(c.runsOn("s1", 4), false, "an answered call is forgotten");
  c.ended("s1", "b1");
  assert.equal(c.current("s1"), "b2", "an old connection's own end leaves the open one");
  assert.equal(c.opened("s1", "b3"), "b2", "a new connection replaces the open one");
  c.ended("s1", "b3");
  assert.equal(c.current("s1"), undefined);
  assert.equal(c.runsOn("s1", 3), false, "no open connection");
  assert.equal(c.call("s2", "x"), 1, "each session counts its own");
  c.forget("s1");
  assert.equal(c.call("s1", 5), 1, "a session that ended starts again");
});

test("cancelledRuns: null when the SDK server has no map of its running requests; else whether the cancelled request still runs", () => {
  assert.equal(cancelledRuns({}, 2), null);
  assert.equal(cancelledRuns(null, 2), null);
  assert.equal(cancelledRuns({ _requestHandlerAbortControllers: {} }, 2), null);
  const cancelled = new AbortController();
  cancelled.abort();
  const map = new Map<unknown, AbortController>([[2, cancelled], ["b", new AbortController()]]);
  assert.equal(cancelledRuns({ _requestHandlerAbortControllers: map }, 2), true);
  assert.equal(cancelledRuns({ _requestHandlerAbortControllers: map }, "b"), false, "runs with no cancel");
  assert.equal(cancelledRuns({ _requestHandlerAbortControllers: map }, 3), false, "ended");
});

// ------------------------------------------------------------------ the close at the agent door

test("what the close does to the session's tabs at the agent door: when the MCP's browser connection ends (its socket's close, as the worker's close of a connection made over CDP, or Browser.close), no tab closes; the tabs stay in the scope, and the next connection's auto-attach gets them again", { timeout: 30_000 }, async () => {
  for (const end of ["the socket's close", "Browser.close"] as const) {
    const h = await harness({ stage: false });
    try {
      await h.ready();
      const c1 = await h.connect("web-1");
      await c1.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const attached = c1.waitForEvent("Target.attachedToTarget");
      const { targetId } = await c1.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
      await attached;
      if (end === "Browser.close") await c1.send("Browser.close").catch(() => {});
      else await c1.close();
      await until(() => h.relay.model.connections === 0, `${end}: the connection's end`);
      await sleep(100);
      assert.deepEqual(h.fake.sent("tabs.remove"), [], `${end}: no tab closes`);
      const c2 = await h.connect("web-1");
      const again = c2.waitForEvent("Target.attachedToTarget");
      await c2.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      assert.equal((await again).targetInfo.targetId, targetId, `${end}: the next connection gets the tab again`);
    } finally { await h.close(); }
  }
});
