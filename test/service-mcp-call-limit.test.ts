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
import { openMcpServer, type Message } from "../src/service/mcp/session.ts";
import { McpTransport, type HoldHost } from "../src/service/mcp/transport.ts";
import { ScopeWorker } from "../src/service/mcp/workers.ts";
import { harness, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const FIXTURE = new URL("./fixtures/mcp-hang-worker.ts", import.meta.url);
/** The tests' limits (the first values are 120 s, 5 s and 30 s). */
const LIMITS = { callLimitMs: 600, cancelGraceMs: 300, longCallMs: 200 };
/** The pinned MCP's answer to a call whose browser connection closed under it (the test worker gives it too). */
const CLOSED = "### Error\nError: Target page, context or browser has been closed";
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (id: unknown, name: string, args: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
const cancelNote = (requestId: unknown) => ({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId, reason: "the test cancels it" } });
const toolText = (id: unknown, text: string, isError = false) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } });
/** The transport's text at the limit, read at the test's time (a missing export fails each test alone). */
const limitText = async (): Promise<string> => String((await import("../src/service/mcp/transport.ts") as Record<string, unknown>).MCP_CALL_LIMIT_TEXT ?? "no MCP_CALL_LIMIT_TEXT in the code");

type Answer = { status: number; body: any; text: string; type: string | null };
type World = {
  t: McpTransport; log: string[]; seen: string[]; tickets: () => number;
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
    await f({ t, log, seen, tickets: () => tickets, init, post, line: (tool, what) => `mcp: MCP session 1 (scope web-1): a tools/call of ${tool} ${what}` });
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIMIT_LINE = "passed its time limit (0.6 s); its browser connection closes";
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
    await until(() => w.seen.includes("call 3"), "the stuck call");
    await sleep(150);
    const other = w.post(call(4, "browser_wait_for", { text: "other" }), sid);
    await until(() => w.seen.includes("call 4"), "the other call");
    const a = await stuck;
    const took = performance.now() - started;
    assert.ok(took >= LIMITS.callLimitMs - 30 && took < LIMITS.callLimitMs + 1_500, `the limit's answer after ${Math.round(took)} ms`);
    assert.deepEqual([a.status, a.type, a.body], [200, "application/json", toolText(3, LIMIT, true)], "the limit's tool error");
    const b = await other;
    assert.ok(performance.now() - started < LIMITS.callLimitMs + 150 + LIMITS.callLimitMs - 50, "the other call ended at the close, before its own limit");
    assert.deepEqual(b.body, toolText(4, CLOSED, true), "the other call: the MCP's error of a closed browser");
    // The cancel goes first, so the MCP gives the stuck call no answer; then the close.
    const cancel = w.seen.indexOf("cancel 3"), close = w.seen.indexOf("closeBrowser at the limit: closed");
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
    assert.ok(w.seen.includes("closeBrowser at the limit: closed"));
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
    await until(() => w.seen.includes("call 7"), "the call");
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
    await until(() => w.seen.includes("call 9"), "the call");
    assert.equal((await w.post(cancelNote(9), sid)).status, 202);
    assert.equal((await p).body?.error?.code, -32800);
    await until(() => w.seen.includes("closeBrowser after the cancel of 9: not closed"), "the check after the grace", 5_000);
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
    await until(() => w.seen.includes("call 11"), "the call");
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
    assert.ok(w.seen.includes("closeBrowser at the limit: closed"));
  }, { hold: () => host });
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

test("the real worker: closeBrowser closes at once for the limit, and after a cancel only while the MCP still runs that call; none for a session that it does not have", { timeout: 90_000 }, async () => {
  const dir = tempDir("mcp-call-limit-worker-");
  // A CDP endpoint that takes the connection and never answers its upgrade: the call's connect waits (up to 30 s).
  const sockets = new Set<Socket>();
  const tcp = createTcpServer((c) => { sockets.add(c); c.on("error", () => {}); });
  await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
  const cdp = `ws://127.0.0.1:${(tcp.address() as { port: number }).port}/devtools/browser/t-limit?ticket=test-ticket`;
  const w = new ScopeWorker("t-limit", { list: LIST, folder: `${dir}/`, ticketUrl: () => cdp, ended: () => {}, log: () => {} });
  const closeBrowser = (sid: string, id?: unknown) => (w as unknown as { closeBrowser?: (sid: string, id?: unknown) => Promise<boolean> }).closeBrowser?.(sid, id) ?? Promise.resolve("no closeBrowser() in the code");
  const poll = async (fn: () => Promise<boolean>, what: string) => { const end = Date.now() + 10_000; while (!(await fn())) { if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(20); } };
  try {
    assert.equal(await w.open("s1"), null);
    assert.ok((await w.request("s1", INIT))?.result);
    w.notify("s1", { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(await closeBrowser("s1", 2), false, "no such call");
    const p = w.request("s1", call(2, "browser_tabs", { action: "list" }));
    await until(() => sockets.size > 0, "the MCP's connect", 20_000);
    assert.equal(await closeBrowser("s1", 2), false, "a call that its client did not cancel");
    w.notify("s1", cancelNote(2));
    w.drop("s1", 2);
    assert.equal(await p, null);
    await poll(async () => (await closeBrowser("s1", 2)) === true, "the cancelled call that still runs");
    assert.equal(await closeBrowser("s1"), true, "the limit's close");
    assert.equal(await closeBrowser("s9"), false, "no such session");
    // The connect fails: the call ends, and it runs no more.
    for (const c of sockets) c.destroy();
    await poll(async () => (await closeBrowser("s1", 2)) === false, "the end of the cancelled call");
  } finally {
    await w.stop();
    for (const c of sockets) c.destroy();
    await new Promise<void>((r) => tcp.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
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
