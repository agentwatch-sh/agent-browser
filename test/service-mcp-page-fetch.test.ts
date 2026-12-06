// The MCP tool PageFetch in stage 1d's transport (contract C11, "PageFetch"; docs/contracts/mcp-allow-list.md; board
// ab-v16.102): an own tool of the service, served while the service has PageFetch, for a local admission only. PageFetch
// here is a fake of its one method that records each call (its own rules are test/page-fetch.test.ts's). The MCP is the
// pinned @playwright/mcp in its worker (initialize and tools/list need no browser), so these tests start no Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { readAllowList, SERVICE_TOOLS } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { MCP_ANSWERS, McpTransport, type PageFetchHost } from "../src/service/mcp/transport.ts";
import { FetchRefusal } from "../src/service/fetch/page-fetch.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };
type Admission = "local" | "remote" | undefined;
type Call = { scope: string; admission: string; args: Record<string, unknown> };

function fakeFetch(o: { answer?: (args: Record<string, unknown>) => Promise<string> } = {}) {
  const calls: Call[] = [];
  return {
    calls,
    host: {
      fetch: async (c: { scope: string; admission: "local" | "remote" }, args: Record<string, unknown>) => {
        calls.push({ scope: c.scope, admission: c.admission, args });
        if (c.admission !== "local") throw new FetchRefusal("unavailable", "PageFetch works only for sessions of this box.");
        return o.answer ? o.answer(args) : "URL: https://pages.example.test/\nTitle: T\n\n# T";
      },
    },
  };
}
const fakeAct = () => ({ signIn: async () => ({ signedIn: true, name: "staging", origin: "http://staging.test.localhost" }), signIns: () => ({ state: "open", signIns: [] }) });

async function post(url: string, body: unknown, sid?: string) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { status: r.status, sid: r.headers.get("mcp-session-id"), body: parsed, text };
}
const call = (id: number, name: string, args?: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params: args === undefined ? { name } : { name, arguments: args } });
const toolError = (id: number, text: string) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } });
const toolText = (id: number, text: string) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
const namesOf = (r: any) => (r.body?.result?.tools ?? []).map((x: any) => x.name);

type World = { t: McpTransport; url: string; log: string[]; admission: { now: Admission }; gates: string[]; sid: string; closes: { n: number } };
async function withFetch(o: { fetch?: { calls: Call[]; host: PageFetchHost } | null; act?: boolean; siteless?: boolean }, f: (w: World) => Promise<void>): Promise<void> {
  const dir = tempDir("ab-mcp-page-fetch-");
  const log: string[] = [];
  const pf = o.fetch === undefined ? fakeFetch() : o.fetch;
  const t = new McpTransport({ list: LIST, stateFolder: join(dir, "state"), ticketUrl: () => null, log: (l) => log.push(l), act: () => (o.act ? (fakeAct() as any) : null), fetch: () => pf?.host ?? null, ...(o.siteless ? { siteless: () => true } : {}) });
  const admission: { now: Admission } = { now: "local" };
  const gates: string[] = [];
  const closes = { n: 0 };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    res.once("close", () => { closes.n++; });
    const scope = /^\/mcp\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "none";
    const a = admission.now;
    const gate = async () => { gates.push("gate"); return true; };
    const p = a === undefined ? t.request(req, res, scope, gate) : (t.request as any)(req, res, scope, gate, a);
    void Promise.resolve(p).catch(() => { if (!res.headersSent) res.writeHead(500, { "Content-Length": Buffer.byteLength(MCP_FAILED) }).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/web-1`;
  try {
    const r = await post(url, INIT);
    assert.equal(r.status, 200, r.text);
    await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, r.sid!);
    await f({ t, url, log, admission, gates, sid: r.sid!, closes });
  } finally {
    await new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); });
    await t.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("tools/list: PageFetch after the list's tools for a local admission while the service has PageFetch (with or without the act); a remote admission, no admission word and a service with no PageFetch get none", { timeout: 60_000 }, async () => {
  await withFetch({}, async ({ url, sid, admission }) => {
    const local = await post(url, { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid);
    const names = namesOf(local);
    assert.deepEqual(names.slice(0, -1).sort(), Object.keys(LIST.tools).sort());
    assert.deepEqual(names.slice(-1), ["PageFetch"], "PageFetch with no act: no sign-in tool");
    const r = SERVICE_TOOLS.PageFetch;
    assert.deepEqual(local.body.result.tools.at(-1), { name: "PageFetch", description: r.description, inputSchema: r.schema });
    admission.now = "remote";
    assert.ok(!namesOf(await post(url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, sid)).includes("PageFetch"));
    admission.now = undefined;
    assert.ok(!namesOf(await post(url, { jsonrpc: "2.0", id: 4, method: "tools/list" }, sid)).includes("PageFetch"));
  });
  await withFetch({ act: true }, async ({ url, sid }) => {
    assert.deepEqual(namesOf(await post(url, { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid)).slice(-3), ["browser_sign_in", "browser_sign_ins", "PageFetch"]);
  });
  await withFetch({ fetch: null, act: true }, async ({ url, sid }) => {
    const names = namesOf(await post(url, { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid));
    assert.deepEqual(names.slice(-2), ["browser_sign_in", "browser_sign_ins"]);
    assert.ok(!names.includes("PageFetch"));
  });
});

test("a local call passes the browser gate (the start at a use), runs PageFetch for the MCP session's scope with its arguments, counts as a use while it runs, and gives its text; a refusal is the tool error Not fetched (<code>): <sentence>", { timeout: 60_000 }, async () => {
  let open!: () => void;
  const hold = new Promise<void>((r) => (open = r));
  const pf = fakeFetch({ answer: async (args) => { if (args.url === "https://pages.example.test/slow") await hold; if (args.url === "https://pages.example.test/no") throw new FetchRefusal("blocked", "The page shows a check that needs a person's click (hCaptcha); PageFetch never clicks."); return "URL: x\n\nthe text"; } });
  await withFetch({ fetch: pf }, async ({ t, url, sid, gates, log }) => {
    const one = await post(url, call(10, "PageFetch", { url: "https://pages.example.test/", mode: "whole", offset: 5 }), sid);
    assert.deepEqual([one.status, one.body], [200, toolText(10, "URL: x\n\nthe text")]);
    assert.deepEqual(pf.calls[0], { scope: "web-1", admission: "local", args: { url: "https://pages.example.test/", mode: "whole", offset: 5 } });
    assert.deepEqual(gates, ["gate"]);
    const slow = post(url, call(11, "PageFetch", { url: "https://pages.example.test/slow" }), sid);
    for (let i = 0; i < 100 && t.activity().calls === 0; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(t.activity().calls, 1, "a use while it runs");
    open();
    assert.equal((await slow).status, 200);
    assert.equal(t.activity().calls, 0);
    const no = await post(url, call(12, "PageFetch", { url: "https://pages.example.test/no" }), sid);
    assert.deepEqual(no.body, toolError(12, "Not fetched (blocked): The page shows a check that needs a person's click (hCaptcha); PageFetch never clicks."));
    const key = await post(url, call(13, "PageFetch", { url: "https://pages.example.test/", headers: {} }), sid);
    assert.deepEqual(key.body.error, { code: -32602, message: "Not available in the agent browser: the argument headers of PageFetch" });
    assert.equal(pf.calls.length, 3, "the key check runs before PageFetch");
    assert.ok(!log.join("\n").includes("pages.example.test"), "no argument in the transport's log");
  });
});

test("a remote admission (and no admission word): PageFetch's own refusal at once, with no argument of the client; no browser gate, no use; with no PageFetch the transport's text; a local call with no PageFetch gets -32601", { timeout: 60_000 }, async () => {
  const pf = fakeFetch();
  await withFetch({ fetch: pf }, async ({ t, url, sid, gates, admission, log }) => {
    for (const a of ["remote", undefined] as Admission[]) {
      admission.now = a;
      const r = await post(url, call(20, "PageFetch", { url: "https://pages.example.test/", other: 1 }), sid);
      assert.deepEqual(r.body, toolError(20, "Not fetched (unavailable): PageFetch works only for sessions of this box."));
    }
    assert.deepEqual(pf.calls, [{ scope: "web-1", admission: "remote", args: {} }, { scope: "web-1", admission: "remote", args: {} }]);
    assert.deepEqual(gates, []);
    assert.equal(t.activity().calls, 0);
    assert.ok(log.includes("mcp: MCP session 1 (scope web-1): a tools/call of PageFetch refused (a remote admission)"), log.join("\n"));
  });
  await withFetch({ fetch: null }, async ({ url, sid, admission }) => {
    const local = await post(url, call(30, "PageFetch", { url: "https://pages.example.test/" }), sid);
    assert.deepEqual(local.body.error, { code: -32601, message: "Not available in the agent browser: PageFetch" });
    admission.now = "remote";
    assert.deepEqual((await post(url, call(31, "PageFetch", {}), sid)).body, toolError(31, "Not fetched (unavailable): PageFetch works only for sessions of this box."));
  });
});

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(ok(), what);
};
test("C12, the start needs a site (a scope with no list or no site, while Chrome is down): PageFetch's checks come before the browser gate; a call whose client closes or cancels during them, or whose MCP session ends then (also a refusal or a read on, which then get the end's answer), passes no gate, runs no fetch and is no use; a read on from the memory gets its text with no gate; a refusal gets its tool error with no gate; a call that passes goes through the gate to the fetch", { timeout: 60_000 }, async () => {
  let open!: () => void;
  let hold = new Promise<void>((r) => (open = r));
  const checked: Record<string, unknown>[] = [];
  const pf = fakeFetch();
  const host: PageFetchHost = {
    ...pf.host,
    checkCall: async (_c, args) => {
      checked.push(args);
      await hold;
      if (args.url === "https://pages.example.test/busy") throw new FetchRefusal("busy", "This session made 30 fetches in 10 minutes; try again in 60 s.");
      return args.offset === 7 ? "URL: https://pages.example.test/\n\nthe kept part" : null;
    },
  };
  await withFetch({ fetch: { calls: pf.calls, host }, siteless: true }, async ({ t, url, sid, gates, closes }) => {
    const ac = new AbortController();
    const closed = fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Session-Id": sid }, body: JSON.stringify(call(40, "PageFetch", { url: "https://pages.example.test/" })), signal: ac.signal }).catch(() => "closed");
    await until(() => checked.length === 1, "the checks run");
    const n = closes.n;
    ac.abort();
    assert.equal(await closed, "closed");
    await until(() => closes.n > n, "the service sees the close");
    open();
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual([gates, pf.calls.length, t.activity().calls], [[], 0, 0], "a closed client's call: no gate, no fetch, no use");
    hold = new Promise<void>((r) => (open = r));
    const cancelled = post(url, call(41, "PageFetch", { url: "https://pages.example.test/" }), sid);
    await until(() => checked.length === 2, "the checks run");
    assert.equal((await post(url, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 41, reason: "test" } }, sid)).status, 202);
    open();
    const c = await cancelled;
    assert.deepEqual(c.body, { jsonrpc: "2.0", id: 41, error: { code: MCP_ANSWERS.cancelled.code, message: MCP_ANSWERS.cancelled.text } });
    assert.deepEqual([gates, pf.calls.length, t.activity().calls], [[], 0, 0], "a cancelled call: no gate, no fetch, no use");
    const kept = await post(url, call(42, "PageFetch", { url: "https://pages.example.test/", offset: 7 }), sid);
    assert.deepEqual(kept.body, toolText(42, "URL: https://pages.example.test/\n\nthe kept part"));
    const busy = await post(url, call(43, "PageFetch", { url: "https://pages.example.test/busy" }), sid);
    assert.deepEqual(busy.body, toolError(43, "Not fetched (busy): This session made 30 fetches in 10 minutes; try again in 60 s."));
    assert.deepEqual([gates, pf.calls.length, t.activity().calls], [[], 0, 0], "a read on from the memory and a refusal: no gate, no fetch, no use");
    const one = await post(url, call(44, "PageFetch", { url: "https://pages.example.test/" }), sid);
    assert.deepEqual([one.body, gates, pf.calls.length], [toolText(44, "URL: https://pages.example.test/\nTitle: T\n\n# T"), ["gate"], 1], "a call that passes");
    hold = new Promise<void>((r) => (open = r));
    const ended = post(url, call(45, "PageFetch", { url: "https://pages.example.test/" }), sid);
    await until(() => checked.length === 6, "the checks run");
    assert.equal((await fetch(url, { method: "DELETE", headers: { "Mcp-Session-Id": sid } })).status, 200);
    open();
    assert.deepEqual((await ended).body, { jsonrpc: "2.0", id: 45, error: { code: MCP_ANSWERS.ended.code, message: MCP_ANSWERS.ended.text } });
    assert.deepEqual([gates, pf.calls.length], [["gate"], 1], "an MCP session that ended during the checks: no other gate, no fetch");
    for (const [id, args] of [[46, { url: "https://pages.example.test/busy" }], [47, { url: "https://pages.example.test/", offset: 7 }]] as const) {
      const again = await post(url, INIT);
      assert.equal(again.status, 200, again.text);
      await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, again.sid!);
      hold = new Promise<void>((r) => (open = r));
      const n = checked.length;
      const answered = post(url, call(id, "PageFetch", args), again.sid!);
      await until(() => checked.length === n + 1, "the checks run");
      assert.equal((await fetch(url, { method: "DELETE", headers: { "Mcp-Session-Id": again.sid! } })).status, 200);
      open();
      assert.deepEqual((await answered).body, { jsonrpc: "2.0", id, error: { code: MCP_ANSWERS.ended.code, message: MCP_ANSWERS.ended.text } }, `the end's answer, not the check's: ${JSON.stringify(args)}`);
    }
    assert.deepEqual([gates, pf.calls.length], [["gate"], 1], "no other gate, no fetch");
  });
});

test("the live tests' admit (board ab-v16.102): only the service's option pageFetch gives PageFetch its admit; no CLI path sets it", () => {
  const src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  const service = src("service/service.ts");
  assert.match(service, /pageFetch\?: Pick<PageFetchOptions, "admit">;/);
  assert.match(service, /log: o\.log,\n {8}\.\.\.\(o\.pageFetch\?\.admit \? \{ admit: o\.pageFetch\.admit \} : \{\}\),\n {6}\}\);/);
  for (const f of ["service/main.ts", "cli.ts"]) assert.doesNotMatch(src(f), /pageFetch|\badmit:/, f);
  // Board ab-v16.113: agent-browser page-fetch makes its own PageFetch, and it never sets the test-only admit either (no
  // word admit at all, so also not the short form { admit }); the CLI gives it no deps (deps.resolve would replace the resolver).
  assert.doesNotMatch(src("page-fetch-cli.ts"), /\badmit\b/, "page-fetch-cli.ts");
  const calls = [...src("cli.ts").matchAll(/runPageFetchCommand\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(calls, ["values, rest, io"], "cli.ts calls the command with no deps");
});
