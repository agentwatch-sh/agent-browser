import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { McpTransport } from "../src/service/mcp/transport.ts";
import { until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

test("scope_uses: a PageFetch call stays in calls after its client closed, until its method ends", { timeout: 60_000 }, async () => {
  const dir = tempDir("scope-uses-t-");
  let finish!: () => void;
  const pf = { fetch: () => new Promise<string>((r) => { finish = () => r("URL: https://x.example/"); }) };
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, fetch: () => pf as any });
  const server = createServer((r: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(r.url ?? "")?.[1] ?? "none";
    void Promise.resolve((t.request as any)(r, res, scope, async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/web-1`;
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  try {
    const init = await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } }) });
    const sid = init.headers.get("mcp-session-id")!;
    await init.text();
    await fetch(url, { method: "POST", headers: { ...headers, "Mcp-Session-Id": sid }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }).then((r) => r.text());
    assert.equal(t.scopeUses().size, 0, "initialize gives no entry");
    const ac = new AbortController();
    const call = fetch(url, { method: "POST", headers: { ...headers, "Mcp-Session-Id": sid }, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://a.example/" } } }), signal: ac.signal }).then(() => "answered", () => "closed");
    await until(() => t.scopeUses().get("web-1")?.calls === 1, "the call runs");
    ac.abort();
    assert.equal(await call, "closed");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(t.scopeUses().get("web-1")!.calls, 1, "the act runs on after its client closed");
    finish();
    await until(() => t.scopeUses().get("web-1")!.calls === 0, "the method ends");
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("scope_uses: a tool call of a scope that is not live adds no entry; a live scope's call counts", { timeout: 60_000 }, async () => {
  const dir = tempDir("scope-uses-t-");
  const live = new Set(["web-1"]);
  const pf = { fetch: async () => "URL: https://x.example/" };
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, fetch: () => pf as any, liveScope: (scope) => live.has(scope) });
  const server = createServer((r: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(r.url ?? "")?.[1] ?? "none";
    void Promise.resolve((t.request as any)(r, res, scope, async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/`;
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const post = (scope: string, body: object, sid?: string) => fetch(base + scope, { method: "POST", headers: { ...headers, ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body) });
  const open = async (scope: string) => {
    const init = await post(scope, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } });
    await init.text();
    const sid = init.headers.get("mcp-session-id")!;
    await post(scope, { jsonrpc: "2.0", method: "notifications/initialized" }, sid).then((r) => r.text());
    return sid;
  };
  const call = async (scope: string, sid: string) => {
    const r = await post(scope, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "PageFetch", arguments: { url: "https://a.example/" } } }, sid);
    assert.match(await r.text(), /URL: https:\/\/x\.example\//, scope);
  };
  try {
    const one = await open("web-1"), two = await open("web-2");
    await call("web-1", one);
    await call("web-2", two);
    assert.deepEqual([...t.scopeUses().keys()], ["web-1"], "web-2 is not live");
    assert.equal(t.scopeUses().get("web-1")!.calls, 0);
    live.delete("web-1");
    t.forgetScope("web-1");
    await call("web-1", one);
    assert.deepEqual([...t.scopeUses().keys()], [], "a call after the scope's end");
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
