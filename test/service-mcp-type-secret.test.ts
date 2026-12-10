// type_secret in the MCP path's transport (C11, type_secret; docs/contracts/mcp-allow-list.md): it takes the admission of
// the sign-in act's tools, so tools/list holds it only for a local admission of a scope that is no blanket scope while
// the service has type_secret (the transport's `typeSecret`); a remote call gets its check 1 and a blanket scope its
// own tool error; a local call runs type_secret with the MCP's own browser_click of the element as its click. The
// type_secret here is a fake that records each call; the MCP is the pinned @playwright/mcp in its worker with no browser
// (its click fails with no ticket), so these tests start no Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { readAllowList, SERVICE_TOOLS, TYPE_TOOL } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { BLANKET_TOOL_TEXT, McpTransport, type TypeHost } from "../src/service/mcp/transport.ts";
import { TYPE_TEXT } from "../src/service/signins/act-rules.ts";
import { TypeRefusal, type TypeClick } from "../src/service/signins/type-secret.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };
async function post(url: string, body: unknown, sid?: string) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, sid: r.headers.get("mcp-session-id"), body: parsed, text };
}
const namesOf = (r: any) => (r.body?.result?.tools ?? []).map((x: any) => x.name);
const call = (id: number, args?: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params: args === undefined ? { name: TYPE_TOOL } : { name: TYPE_TOOL, arguments: args } });
const toolError = (id: number, text: string) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
const toolText = (id: number, text: string) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });

type Fake = { calls: { scope: string; admission: string; args: Record<string, unknown>; click?: { ok: boolean; why?: string } }[]; host: TypeHost };
/** A fake of type_secret: with `click` it runs the transport's click of the element first and keeps its outcome. */
function fakeType(o: { click?: boolean; answer?: string } = {}): Fake {
  const calls: Fake["calls"] = [];
  return {
    calls,
    host: {
      type: async (c, args, click: TypeClick) => {
        const x: Fake["calls"][number] = { scope: c.scope, admission: c.admission, args };
        calls.push(x);
        if (c.admission !== "local") throw new TypeRefusal("remote", TYPE_TEXT.remote);
        if (o.click) { const r = await click({ ...(typeof args.element === "string" ? { element: args.element } : {}), target: String(args.target) }); x.click = r; if (!r.ok) throw new TypeRefusal("click", TYPE_TEXT.click.replace("<why>", r.why)); }
        return o.answer ?? "typed";
      },
    },
  };
}

type World = { url: (scope: string) => string; open: (scope: string) => Promise<string>; gates: string[]; t: McpTransport; admission: { now: "local" | "remote" } };
async function world(type: (() => TypeHost | null) | undefined, f: (w: World) => Promise<void>): Promise<void> {
  const dir = tempDir("type-secret-mcp-");
  const t = new McpTransport({ list: LIST, stateFolder: join(dir, "state"), ticketUrl: () => null, log: () => {}, ...(type ? { typeSecret: type } : {}), blanket: (scope) => scope === "bl" });
  const gates: string[] = [];
  const admission: { now: "local" | "remote" } = { now: "local" };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const scope = /^\/mcp\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "none";
    const gate = async () => { gates.push(scope); return true; };
    void Promise.resolve((t.request as any)(req, res, scope, gate, admission.now)).catch(() => { if (!res.headersSent) res.writeHead(500, { "Content-Length": Buffer.byteLength(MCP_FAILED) }).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/`;
  const url = (scope: string) => base + scope;
  const open = async (scope: string) => {
    const r = await post(url(scope), INIT);
    assert.equal(r.status, 200, r.text);
    await post(url(scope), { jsonrpc: "2.0", method: "notifications/initialized" }, r.sid!);
    return r.sid!;
  };
  try { await f({ url, open, gates, t, admission }); } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

const ARGS = { name: "staging", field: "password", target: "e12", element: "Password" };

test("the tool's rule: the format's value in the list file, and no tool of the pinned MCP", () => {
  assert.deepEqual(LIST.service_tools?.[TYPE_TOOL], SERVICE_TOOLS[TYPE_TOOL]);
  assert.ok(!Object.hasOwn(LIST.tools, TYPE_TOOL) && !Object.hasOwn(LIST.refused, TYPE_TOOL));
  assert.ok(!/\b(stop|start|restart)/i.test(SERVICE_TOOLS[TYPE_TOOL].description), "a description that names no stop or start (I2)");
});

test("tools/list holds type_secret only for a local admission of a scope that is no blanket scope while the service has it; with none a local call gets -32601", { timeout: 90_000 }, async () => {
  const fake = fakeType();
  await world(() => fake.host, async ({ url, open, admission }) => {
    for (const [scope, a, want] of [["web-1", "local", true], ["web-1", "remote", false], ["bl", "local", false]] as const) {
      admission.now = a;
      const sid = await open(scope);
      const r = await post(url(scope), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid);
      assert.equal(namesOf(r).includes(TYPE_TOOL), want, `${scope} ${a}`);
      if (want) assert.deepEqual(r.body.result.tools.find((x: any) => x.name === TYPE_TOOL), { name: TYPE_TOOL, description: SERVICE_TOOLS[TYPE_TOOL].description, inputSchema: SERVICE_TOOLS[TYPE_TOOL].schema });
    }
  });
  await world(undefined, async ({ url, open }) => {
    const sid = await open("web-1");
    assert.ok(!namesOf(await post(url("web-1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid)).includes(TYPE_TOOL));
    assert.deepEqual((await post(url("web-1"), call(3, ARGS), sid)).body, { jsonrpc: "2.0", id: 3, error: { code: -32601, message: `Not available in the agent browser: ${TYPE_TOOL}` } });
  });
});

test("a remote call gets type_secret's check 1 at once, whatever its arguments, with no click and no browser gate; a blanket scope's call its own tool error; another key -32602", { timeout: 90_000 }, async () => {
  const fake = fakeType({ click: true });
  await world(() => fake.host, async ({ url, open, admission, gates }) => {
    admission.now = "remote";
    const rs = await open("web-1");
    for (const [id, args] of [[10, ARGS], [11, { password: "x" }]] as const) {
      assert.deepEqual((await post(url("web-1"), call(id, args), rs)).body, toolError(id, `Not typed: ${TYPE_TEXT.remote}`));
    }
    assert.deepEqual(fake.calls.map((c) => [c.admission, c.args, c.click]), [["remote", {}, undefined], ["remote", {}, undefined]], "no argument of the client and no click");
    admission.now = "local";
    const bs = await open("bl");
    assert.deepEqual((await post(url("bl"), call(12, ARGS), bs)).body, toolError(12, BLANKET_TOOL_TEXT.type));
    assert.equal(BLANKET_TOOL_TEXT.type, "Not typed: Stored sign-ins do not work for a session with a blanket approval.");
    const sid = await open("web-1");
    assert.deepEqual((await post(url("web-1"), call(13, { ...ARGS, value: "x" }), sid)).body, { jsonrpc: "2.0", id: 13, error: { code: -32602, message: `Not available in the agent browser: the argument value of ${TYPE_TOOL}` } });
    assert.equal(fake.calls.length, 2, "no other call reached type_secret");
    assert.deepEqual(gates, [], "no browser gate");
  });
});

test("a local call runs type_secret for the MCP session's scope after the browser gate; its click is the MCP's own browser_click of the element (it fails here with no browser), and a refusal is the tool error Not typed", { timeout: 120_000 }, async () => {
  const ok = fakeType({ answer: "Typed the password of staging into the field. Until the tab closes, the agent browser shows the value as hidden-value in each page read." });
  await world(() => ok.host, async (w) => {
    const sid = await w.open("web-1");
    assert.deepEqual((await post(w.url("web-1"), call(20, ARGS), sid)).body, toolText(20, "Typed the password of staging into the field. Until the tab closes, the agent browser shows the value as hidden-value in each page read."));
    assert.deepEqual(ok.calls.map((c) => [c.scope, c.admission, c.args]), [["web-1", "local", ARGS]]);
    assert.deepEqual(w.gates, ["web-1"], "after the browser gate");
  });
  const clicks = fakeType({ click: true });
  await world(() => clicks.host, async (w) => {
    const sid = await w.open("web-1");
    const r = await post(w.url("web-1"), call(21, ARGS), sid);
    const c = clicks.calls[0].click!;
    assert.equal(c.ok, false, "the MCP's click fails with no browser");
    assert.ok(typeof c.why === "string" && c.why.length > 0, String(c.why));
    assert.deepEqual(r.body, toolError(21, `Not typed: ${TYPE_TEXT.click.replace("<why>", c.why!)}`));
    // The session goes on: a ping with the client's next id.
    assert.deepEqual((await post(w.url("web-1"), { jsonrpc: "2.0", id: 22, method: "ping" }, sid)).body, { jsonrpc: "2.0", id: 22, result: {} });
  });
});

test("a local call with tab reaches type_secret with its own arguments and no target; the list's schema has tab and requires only name and field; an unknown key still gets -32602", { timeout: 120_000 }, async () => {
  const ok = fakeType({ answer: "Typed." });
  await world(() => ok.host, async (w) => {
    const sid = await w.open("web-1");
    const withTab = { name: "staging", field: "password", tab: "A1B2C3" };
    assert.deepEqual((await post(w.url("web-1"), call(30, withTab), sid)).body, toolText(30, "Typed."));
    assert.deepEqual(ok.calls.map((c) => [c.scope, c.admission, c.args]), [["web-1", "local", withTab]]);
    const schema = SERVICE_TOOLS[TYPE_TOOL].schema as { properties: Record<string, unknown>; required: string[] };
    assert.deepEqual(SERVICE_TOOLS[TYPE_TOOL].keys, ["name", "field", "element", "target", "tab"]);
    assert.deepEqual(schema.required, ["name", "field"]);
    assert.ok(schema.properties.tab);
    assert.deepEqual((await post(w.url("web-1"), call(31, { ...withTab, url: "x" }), sid)).body, { jsonrpc: "2.0", id: 31, error: { code: -32602, message: `Not available in the agent browser: the argument url of ${TYPE_TOOL}` } });
  });
});
