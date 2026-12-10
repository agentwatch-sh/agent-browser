// The time limit of an MCP tool call on a real browser (contract C11, the transport of the MCP path: a tool call's time
// limit): a tab whose main thread blocks holds each call of the MCP session, because the pinned MCP reads the title of
// each open tab for each answer. The transport's limit then closes the session's browser connection through the real
// worker (src/service/mcp/worker.ts, closeBrowser), which ends the stuck call, and once the blocked tab is gone the next
// call connects again with a new ticket. The worker's Playwright connects straight to a throwaway headless Chromium
// (/usr/bin/chromium, its own temp folder; the relay is not in this test); two local fixture pages on 127.0.0.1, no
// public site. The Chromium stops in the test's finally and at the process's exit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { MCP_CALL_LIMIT_TEXT, McpTransport } from "../src/service/mcp/transport.ts";
import { until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const LIMIT_MS = 6_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

/** A headless Chromium of its own: its browser's DevTools URL. */
async function chromium(dir: string): Promise<string> {
  const child = spawn(CHROMIUM, ["--headless=new", `--user-data-dir=${dir}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check",
    "--password-store=basic", "--site-per-process", "--disable-background-networking", "--disable-component-update", "about:blank"],
  { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir } });
  children.add(child);
  return new Promise<string>((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error(`Chromium gave no DevTools endpoint: ${err.slice(-300)}`)), 30_000);
    child.stderr!.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    child.once("exit", (code) => { clearTimeout(t); reject(new Error(`Chromium exited (${code}): ${err.slice(-300)}`)); });
  });
}

/** A fixture page; `block`: its main thread loops for ever 1.5 s after its load (a tab that stops answering). */
function site(block: boolean): Promise<{ server: Server; port: number }> {
  const html = `<!doctype html><title>${block ? "B" : "A"}</title><button>ok</button>${block ? "<script>setTimeout(() => { for (;;) {} }, 1500)</script>" : ""}`;
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(html); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

test("a real tab whose main thread blocks: the call gets the limit's tool error, the close ends the stuck call (its id 0 is free again), and with the tab gone the next call connects again with a new ticket", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const dir = tempDir("mcp-call-limit-chromium-");
  const a = await site(false), b = await site(true);
  const log: string[] = [];
  let tickets = 0, ws = "";
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => { tickets++; return ws; }, log: (l) => log.push(l), callLimitMs: LIMIT_MS } as ConstructorParameters<typeof McpTransport>[0]);
  const front = createServer((req: IncomingMessage, res: ServerResponse) => {
    void Promise.resolve(t.request(req, res, "web-1", async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); else res.destroy(); });
  });
  let side: CDPConnection | null = null;
  try {
    ws = await chromium(join(dir, "profile"));
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(front.address() as { port: number }).port}/mcp/web-1`;
    let sid = "";
    const post = async (body: unknown) => {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      if (!sid) sid = r.headers.get("mcp-session-id") ?? "";
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : null };
    };
    const call = (id: number, name: string, args: Record<string, unknown>) => post({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const textOf = (r: { body: any }) => String(r.body?.result?.content?.[0]?.text ?? JSON.stringify(r.body));
    assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } })).status, 200);
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    // Tab A, then tab B on another site (a renderer of its own), then A again in front.
    assert.ok(!(await call(2, "browser_navigate", { url: `http://127.0.0.1:${a.port}/` })).body.result.isError);
    assert.ok(!(await call(3, "browser_tabs", { action: "new", url: `http://localhost:${b.port}/` })).body.result.isError);
    assert.ok(!(await call(4, "browser_tabs", { action: "select", index: 0 })).body.result.isError);
    assert.equal(tickets, 1);
    await sleep(3_000);
    // Tab B's main thread loops: the next call waits for its title until the limit (the id 0: the MCP gets no cancel).
    const started = performance.now();
    const stuck = await call(0, "browser_tabs", { action: "list" });
    assert.ok(performance.now() - started >= LIMIT_MS - 50, "the call waited until the limit");
    assert.equal(textOf(stuck), MCP_CALL_LIMIT_TEXT);
    assert.ok(log.includes(`mcp: MCP session 1 (scope web-1): a tools/call of browser_tabs passed its time limit (${LIMIT_MS / 1000} s); its browser connection closes`), log.join("\n"));
    // The close ended the stuck call while tab B still loops: the MCP answered it (to nowhere), so its id 0 is free.
    const freeAt = performance.now();
    for (;;) {
      const p = await post({ jsonrpc: "2.0", id: 0, method: "ping" });
      if (p.status === 200) break;
      assert.ok(performance.now() - freeAt < 10_000, "the stuck call ended within 10 s of the close");
      await sleep(100);
    }
    // Tab B leaves (in the incident: a tab of no scope); the next call connects again with a new ticket and answers.
    side = await CDPConnection.connect(ws, 30_000);
    const { targetInfos } = await side.send<{ targetInfos: { targetId: string; type: string; url: string }[] }>("Target.getTargets");
    const tabB = targetInfos.find((x) => x.type === "page" && x.url.includes(`localhost:${b.port}`));
    assert.ok(tabB, "tab B");
    await side.send("Target.closeTarget", { targetId: tabB!.targetId });
    const next = await call(5, "browser_tabs", { action: "list" });
    assert.ok(!next.body.result.isError && textOf(next).includes(`127.0.0.1:${a.port}`), textOf(next));
    assert.equal(tickets, 2, "a new ticket after the close");
    await until(() => t.activity().calls === 0, "no call is a use");
  } finally {
    await side?.close().catch(() => {});
    await new Promise<void>((r) => { front.closeAllConnections(); front.close(() => r()); });
    await t.stop();
    stopAll();
    a.server.close(); b.server.close();
  }
});
