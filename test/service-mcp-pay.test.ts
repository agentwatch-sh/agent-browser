// The payment tools browser_pay and browser_pay_status in stage 1d's transport, served only while the service has the
// payment act (contract C11, the card payment: the entry, the admission, the cancel; docs/contracts/mcp-allow-list.md;
// board ab-sta.7, the plan's Task 5b): the service starts it only with `--card-pay`, off by default. The payment here is
// a fake of PayRequests' two methods that records each call; the payment's own rules are test/pay-fill.test.ts's and
// test/pay-request.test.ts's. The MCP is the pinned @playwright/mcp in its worker (initialize and tools/list need no
// browser), so these tests start no Chrome. Every value here is a made-up TEST value; every folder is a temp folder.

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { NO_TRAVEL_TEXT, PAY_LINUX_TEXT, PAY_MAC_TEXT, PAY_REMOTE_TEXT, PAY_STATUS_NO_TRAVEL_TEXT, readAllowList, SERVICE_TOOLS } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { McpTransport, type PayHost } from "../src/service/mcp/transport.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const LIST = readAllowList();
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };
const ARGS = { card: "travel", origin: "https://shop.example.com", amount: "51.00", currency: "USD", description: "Two test tickets" };
type Admission = "local" | "remote" | undefined;

/** A fake of the payment requests: each call (its arguments, caller and signal); `open` answers by the test's `answer`. */
function fakePay(answer: (caller: { signal?: AbortSignal }) => Promise<{ state: string; answer: string; isError: boolean }>) {
  const calls: { method: string; scope: string; admission?: string; args?: Record<string, unknown>; signal?: AbortSignal; arrivedAt?: number }[] = [];
  const host: PayHost = {
    open: async (input, caller) => { calls.push({ method: "open", scope: caller.scope, admission: caller.admission, args: input, signal: caller.signal, arrivedAt: caller.arrivedAt }); return answer(caller); },
    status: (scope) => { calls.push({ method: "status", scope }); return JSON.stringify({ results: [{ state: "paid", text: "Paid: 51.00 USD to https://shop.example.com, order SHOP-1001", at: "2026-11-21T14:00:00Z", origin: "https://shop.example.com" }] }); },
  };
  return { calls, host };
}

type Front = { url: (scope: string) => string; server: Server; close: () => Promise<void> };
async function front(t: McpTransport, admission: () => Admission, gate?: () => Promise<boolean>): Promise<Front> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const scope = decodeURIComponent(/^\/mcp\/([^/?]+)/.exec(req.url ?? "")?.[1] ?? "none");
    const a = admission();
    const p = a === undefined ? t.request(req, res, scope, gate) : (t.request as any)(req, res, scope, gate, a);
    void Promise.resolve(p).catch(() => { if (!res.headersSent) res.writeHead(500, { "Content-Length": Buffer.byteLength(MCP_FAILED) }).end(MCP_FAILED); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { server, url: (scope) => `http://127.0.0.1:${port}/mcp/${scope}`, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
type Reply = { status: number; sid: string | null; body: any; text: string };
async function post(url: string, body: unknown, sid?: string, signal?: AbortSignal): Promise<Reply> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(30_000) });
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
const call = (id: number, name: string, args?: unknown) => ({ jsonrpc: "2.0", id, method: "tools/call", params: args === undefined ? { name } : { name, arguments: args } });
const toolResult = (id: number, text: string, isError = false) => ({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } });
const namesOf = (r: Reply) => (r.body?.result?.tools ?? []).map((x: any) => x.name);

type World = { t: McpTransport; h: Front; log: string[]; admission: { now: Admission }; gates: string[] };
async function withPay(pay: PayHost | null, f: (w: World) => Promise<void>, extra: { payActRuns?: boolean; travelPay?: () => PayHost | null; travelled?: (scope: string) => boolean; servingMac?: () => boolean; payCallMs?: number; gate?: () => Promise<boolean> } = {}): Promise<void> {
  const dir = tempDir("ab-mcp-pay-");
  const log: string[] = [];
  const t = new McpTransport({ list: LIST, stateFolder: join(dir, "state"), ticketUrl: () => null, log: (l) => log.push(l), pay: () => pay, ...extra });
  const admission: { now: Admission } = { now: "local" };
  const gates: string[] = [];
  const h = await front(t, () => admission.now, async () => { gates.push("gate"); return extra.gate ? extra.gate() : true; });
  try { await f({ t, h, log, admission, gates }); } finally { await h.close(); await t.stop(); rmSync(dir, { recursive: true, force: true }); }
}

const PAID = { state: "paid", answer: "Paid: 51.00 USD to https://shop.example.com, order SHOP-1001\nYour tabs could not reach example.com from the copy of the checkout to the end of the payment.", isError: false };

test("with the payment act (--card-pay): a local admission gets browser_pay and browser_pay_status in tools/list, with the format's description and schema; a call passes the browser gate, counts as a use, and gets C11's text (a tool error for each state but paid); the status is the scope's compact JSON; a remote admission gets the payment's own refusal at once, which reaches no payment", { timeout: 60_000 }, async () => {
  const declined = { state: "declined", answer: `${PAY_TEXT.declined}\nYour tabs could not reach example.com from the copy of the checkout to the end of the payment.`, isError: true };
  const outcomes = [PAID, declined];
  const pay = fakePay(async () => outcomes.shift()!);
  await withPay(pay.host, async ({ t, h, log, admission, gates }) => {
    const sid = await init(h.url("web-1"));
    const list = await post(h.url("web-1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid);
    assert.deepEqual(namesOf(list).slice(-2), ["browser_pay", "browser_pay_status"], "the payment tools, after the list's tools");
    for (const n of ["browser_pay", "browser_pay_status"]) assert.deepEqual(list.body.result.tools.find((x: any) => x.name === n), { name: n, description: SERVICE_TOOLS[n].description, inputSchema: SERVICE_TOOLS[n].schema });
    assert.ok(!namesOf(list).includes("browser_sign_in"), "no sign-in tool without the sign-in act");
    const r1 = await post(h.url("web-1"), call(10, "browser_pay", ARGS), sid);
    assert.deepEqual(r1.body, toolResult(10, PAID.answer));
    const r2 = await post(h.url("web-1"), call(11, "browser_pay", { ...ARGS, button: "Pay $51.00" }), sid);
    assert.deepEqual(r2.body, toolResult(11, declined.answer, true));
    const r3 = await post(h.url("web-1"), call(12, "browser_pay_status", {}), sid);
    assert.deepEqual(JSON.parse(r3.body.result.content[0].text).results.map((x: any) => x.state), ["paid"]);
    assert.equal(r3.body.result.isError, undefined);
    assert.deepEqual(pay.calls.map((c) => [c.method, c.scope, c.admission ?? null]), [["open", "web-1", "local"], ["open", "web-1", "local"], ["status", "web-1", null]]);
    assert.deepEqual(pay.calls[0].args, ARGS, "the agent's keys, as they came");
    assert.ok(pay.calls[0].signal instanceof AbortSignal, "the call's cancel goes to the request");
    assert.equal(gates.length, 3, "each call passed the browser gate");
    assert.equal(t.activity().calls, 0);
    // A key that the tool does not name: the format's -32602, and no payment.
    const bad = await post(h.url("web-1"), call(13, "browser_pay", { ...ARGS, number: "not a card value" }), sid);
    assert.equal(bad.body.error.code, -32602);
    // A remote admission: the refusal at once, whatever the keys; no gate, no use, no call of the payment.
    const before = pay.calls.length, gatesBefore = gates.length;
    for (const a of ["remote", undefined] as Admission[]) {
      admission.now = a;
      const names = namesOf(await post(h.url("web-1"), { jsonrpc: "2.0", id: 20, method: "tools/list" }, sid));
      assert.ok(!names.includes("browser_pay") && !names.includes("browser_pay_status"), `${String(a)}: no payment tool listed`);
      for (const n of ["browser_pay", "browser_pay_status"]) {
        const r = await post(h.url("web-1"), call(21, n, { card: "travel", number: "not a card value" }), sid);
        assert.deepEqual(r.body, toolResult(21, PAY_REMOTE_TEXT, true), `${String(a)}: ${n}`);
      }
    }
    assert.equal(pay.calls.length, before, "no call reached the payment");
    assert.equal(gates.length, gatesBefore, "no browser gate");
    assert.ok(log.includes("mcp: MCP session 1 (scope web-1): a tools/call of browser_pay refused (a remote admission)"), log.join("\n"));
    assert.ok(!log.join("\n").includes("not a card value") && !log.join("\n").includes("Two test tickets"), "no argument in the log");
  });
});

test("a cancel of browser_pay before the operator's approval ends its request (the request gets the abort) and the call gets the cancelled answer; after the approval no cancel stops the act: the call gets the act's result; a client that closes ends a waiting request too; the call is a use until the payment's method ends", { timeout: 60_000 }, async () => {
  let phase: "waiting" | "approved" = "waiting";
  let finish!: () => void;
  const cancelled = { state: "stopped", answer: `Not paid: ${PAY_TEXT.cancelled}\nYour tabs could not reach example.com from the copy of the checkout to the end of the payment.`, isError: true };
  const pay = fakePay((caller) => new Promise((resolve) => {
    // As PayRequests does: before the approval the abort ends the request; after it the act runs to its end.
    caller.signal?.addEventListener("abort", () => { if (phase === "waiting") resolve(cancelled); }, { once: true });
    finish = () => resolve(PAID);
  }));
  await withPay(pay.host, async ({ t, h }) => {
    const sid = await init(h.url("web-1"));
    // Before the approval: the client's cancel.
    const first = post(h.url("web-1"), call(30, "browser_pay", ARGS), sid);
    await until(() => pay.calls.length === 1, "the request");
    assert.equal(t.activity().calls, 1, "a use while the request waits");
    assert.equal((await post(h.url("web-1"), { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 30, reason: "the test cancels it" } }, sid)).status, 202);
    const r1 = await first;
    assert.deepEqual(r1.body, { jsonrpc: "2.0", id: 30, error: { code: -32800, message: "Request cancelled: the client sent notifications/cancelled for this request." } });
    assert.equal(pay.calls[0].signal!.aborted, true, "the request got the abort");
    assert.equal(t.activity().calls, 0);
    // After the approval: the cancel does not stop the act, and the call gets its result.
    const second = post(h.url("web-1"), call(31, "browser_pay", ARGS), sid);
    await until(() => pay.calls.length === 2, "the second request");
    phase = "approved";
    assert.equal((await post(h.url("web-1"), { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 31, reason: "the test cancels it" } }, sid)).status, 202);
    assert.equal(t.activity().calls, 1, "the act runs on as a use");
    finish();
    assert.deepEqual((await second).body, toolResult(31, PAID.answer), "the act's result");
    // A client that closes while the request waits: the request ends (its abort), and the use ends with it.
    phase = "waiting";
    const ac = new AbortController();
    const third = post(h.url("web-1"), call(32, "browser_pay", ARGS), sid, ac.signal).then(() => "answered", () => "closed");
    await until(() => pay.calls.length === 3, "the third request");
    ac.abort();
    assert.equal(await third, "closed");
    await until(() => pay.calls[2].signal!.aborted, "the abort of the closed call's request");
    await until(() => t.activity().calls === 0, "the use ends with the request");
  });
});

test("without the payment act (no --card-pay): neither tool in tools/list, a local call gets -32601, a remote one the payment's refusal", { timeout: 60_000 }, async () => {
  await withPay(null, async ({ h, admission }) => {
    const sid = await init(h.url("web-1"));
    const names = namesOf(await post(h.url("web-1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid));
    assert.ok(!names.includes("browser_pay") && !names.includes("browser_pay_status"));
    const r = await post(h.url("web-1"), call(3, "browser_pay", ARGS), sid);
    assert.deepEqual(r.body, { jsonrpc: "2.0", id: 3, error: { code: -32601, message: "Not available in the agent browser: browser_pay" } });
    admission.now = "remote";
    assert.deepEqual((await post(h.url("web-1"), call(4, "browser_pay_status", {}), sid)).body, toolResult(4, PAY_REMOTE_TEXT, true));
  });
});

test("a Linux service (payActRuns false): browser_pay and browser_pay_status stay listed; each local browser_pay call gets the Linux text at once, whatever its keys, with no gate, no use and no call of the payment; the status works; a remote call keeps the remote text", async () => {
  const pay = fakePay(async () => PAID);
  await withPay(pay.host, async ({ t, h, log, admission, gates }) => {
    assert.equal(PAY_LINUX_TEXT, "Not paid: Payments do not run on this box (a Linux server). If your session has the repo's Mac server (agent-browser-<box>), do the whole checkout there and pay there. Else tell the operator that this payment needs a Mac.");
    const sid = await init(h.url("web-1"));
    assert.deepEqual(namesOf(await post(h.url("web-1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid)).slice(-2), ["browser_pay", "browser_pay_status"]);
    for (const [i, args] of [ARGS, { card: "travel", number: "not a card value" }, {}, undefined].entries()) {
      const r = await post(h.url("web-1"), call(10 + i, "browser_pay", args), sid);
      assert.deepEqual(r.body, toolResult(10 + i, PAY_LINUX_TEXT, true), `call ${i}`);
    }
    assert.equal(pay.calls.length, 0, "no call reached the payment");
    assert.equal(gates.length, 0, "no browser gate");
    assert.equal(t.activity().calls, 0, "no use");
    assert.ok(log.includes("mcp: MCP session 1 (scope web-1): a tools/call of browser_pay refused (a Linux service)"), log.join("\n"));
    assert.ok(!log.join("\n").includes("not a card value") && !log.join("\n").includes("Two test tickets"), "no argument in the log");
    const st = await post(h.url("web-1"), call(30, "browser_pay_status", {}), sid);
    assert.equal(st.body.result.isError, undefined);
    assert.deepEqual(pay.calls.map((c) => c.method), ["status"]);
    admission.now = "remote";
    assert.deepEqual((await post(h.url("web-1"), call(31, "browser_pay", ARGS), sid)).body, toolResult(31, PAY_REMOTE_TEXT, true));
  }, { payActRuns: false });
});

test("a travelled scope on a serving Mac with the payment act (C11, the card payment through the travel; the allow list): its tools/list holds both payment tools, and a call of either runs the travelled payments for the MCP session's scope, as a local admission's call (the gate, the use) with the admission remote, and with the call's arrival time; a travelled call that waits for its approval has already returned", { timeout: 60_000 }, async () => {
  const travel = fakePay(async () => ({ state: "waiting", answer: PAY_TEXT.waitingAnswer, isError: false }));
  const travelled = new Set(["box-a/s1"]);
  await withPay(null, async ({ t, h, log, admission, gates }) => {
    admission.now = "remote";
    const sid = await init(h.url("box-a%2Fs1"));
    const list = await post(h.url("box-a%2Fs1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid);
    assert.deepEqual(namesOf(list).filter((n: string) => n.startsWith("browser_pay")), ["browser_pay", "browser_pay_status"], "both payment tools for the travelled scope");
    for (const n of ["browser_pay", "browser_pay_status"]) assert.deepEqual(list.body.result.tools.find((x: any) => x.name === n), { name: n, description: SERVICE_TOOLS[n].description, inputSchema: SERVICE_TOOLS[n].schema });
    const before = Date.now();
    const r1 = await post(h.url("box-a%2Fs1"), call(10, "browser_pay", ARGS), sid);
    assert.deepEqual(r1.body, toolResult(10, PAY_TEXT.waitingAnswer), "the waiting text, no tool error");
    const r2 = await post(h.url("box-a%2Fs1"), call(11, "browser_pay_status", {}), sid);
    assert.equal(JSON.parse(r2.body.result.content[0].text).results[0].state, "paid");
    assert.deepEqual(travel.calls.map((c) => [c.method, c.scope, c.admission ?? null]), [["open", "box-a/s1", "remote"], ["status", "box-a/s1", null]]);
    assert.deepEqual(travel.calls[0].args, ARGS);
    assert.ok(travel.calls[0].signal instanceof AbortSignal, "the call's cancel goes to the request");
    const arrived = travel.calls[0].arrivedAt as number;
    assert.ok(arrived >= before - 1 && arrived <= Date.now(), `the call's arrival time (${arrived})`);
    assert.equal(gates.length, 2, "each call passed the browser gate");
    assert.equal(t.activity().calls, 0);
    // A key that the tool does not name: the format's -32602, as for a local admission.
    assert.equal((await post(h.url("box-a%2Fs1"), call(12, "browser_pay", { ...ARGS, number: "not a card value" }), sid)).body.error.code, -32602);
    assert.ok(!log.join("\n").includes("not a card value") && !log.join("\n").includes("Two test tickets"), "no argument in the log");
  }, { travelPay: () => travel.host, travelled: (scope) => travelled.has(scope), servingMac: () => true });
});

test("a serving Mac with the payment act (the allow list; C11, the repo profiles, the travel, and the card payment): a remote scope with no live travel lists both payment tools at connect (no list_changed reaches it), and a call gets the tool error with its prefix and the text of a browser that is not here yet at once: no gate, no use, no travel start, no call of the payment; the status gets its own tool error; the log names the refusal", { timeout: 60_000 }, async () => {
  const travel = fakePay(async () => PAID);
  await withPay(null, async ({ t, h, log, admission, gates }) => {
    admission.now = "remote";
    const sid = await init(h.url("box-a%2Fs2"));
    const names = namesOf(await post(h.url("box-a%2Fs2"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid));
    assert.deepEqual(names.filter((n: string) => n.startsWith("browser_pay")), ["browser_pay", "browser_pay_status"], "listed with no live travel");
    assert.equal(NO_TRAVEL_TEXT, "This repo's browser is not on this box yet. Open a page on this server first (its first browser call brings the repo's browser here), then call again.");
    assert.deepEqual((await post(h.url("box-a%2Fs2"), call(3, "browser_pay", ARGS), sid)).body, toolResult(3, `Not paid: ${NO_TRAVEL_TEXT}`, true));
    assert.deepEqual((await post(h.url("box-a%2Fs2"), call(4, "browser_pay", { number: "not a card value" }), sid)).body, toolResult(4, `Not paid: ${NO_TRAVEL_TEXT}`, true), "whatever its arguments");
    assert.deepEqual((await post(h.url("box-a%2Fs2"), call(5, "browser_pay_status", {}), sid)).body, toolResult(5, PAY_STATUS_NO_TRAVEL_TEXT, true));
    assert.equal(PAY_STATUS_NO_TRAVEL_TEXT, "Not paid: The results of this scope's payments are not on this box now. Call browser_pay_status on your session's own server agent-browser: it reads them at the repo's own box.");
    assert.equal(travel.calls.length, 0, "no call reached the payment");
    assert.deepEqual(gates, [], "no browser gate, so no start of a travel");
    assert.equal(t.activity().calls, 0);
    assert.ok(log.includes("mcp: MCP session 1 (scope box-a/s2): a tools/call of browser_pay refused (a remote admission)"), log.join("\n"));
    assert.ok(!log.join("\n").includes("not a card value"));
  }, { travelPay: () => travel.host, travelled: () => false, servingMac: () => true });
  // A box that is no serving Mac, or a serving Mac with no payment act, keeps the remote refusal and lists no payment tool.
  for (const extra of [{ travelPay: () => null, servingMac: () => true }, { travelPay: () => null, servingMac: () => false }]) {
    await withPay(null, async ({ h, admission }) => {
      admission.now = "remote";
      const sid = await init(h.url("box-a%2Fs2"));
      assert.ok(!namesOf(await post(h.url("box-a%2Fs2"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid)).some((n: string) => n.startsWith("browser_pay")));
      for (const n of ["browser_pay", "browser_pay_status"]) assert.deepEqual((await post(h.url("box-a%2Fs2"), call(3, n, ARGS), sid)).body, toolResult(3, PAY_REMOTE_TEXT, true), n);
    }, { ...extra, travelled: () => false });
  }
});

test("the Mac rule (C11): on a serving Mac with the payment act a local session lists both payment tools; a local browser_pay gets the Mac's text at once, whatever its arguments, with no gate, no use and no call of the payment, and the log line; a local browser_pay_status gives {\"results\":[]}", { timeout: 60_000 }, async () => {
  const travel = fakePay(async () => PAID);
  await withPay(null, async ({ t, h, log, admission, gates }) => {
    admission.now = "local";
    const sid = await init(h.url("web-1"));
    const list = await post(h.url("web-1"), { jsonrpc: "2.0", id: 2, method: "tools/list" }, sid);
    assert.deepEqual(namesOf(list).slice(-2), ["browser_pay", "browser_pay_status"], "listed for a local session of the Mac");
    assert.equal(PAY_MAC_TEXT, "Not paid: Payments on a Mac run only for a repo whose browser travelled here from its own box.");
    for (const [i, args] of [ARGS, { card: "travel", number: "not a card value" }, {}, undefined].entries()) {
      assert.deepEqual((await post(h.url("web-1"), call(10 + i, "browser_pay", args), sid)).body, toolResult(10 + i, PAY_MAC_TEXT, true), `call ${i}`);
    }
    assert.deepEqual((await post(h.url("web-1"), call(20, "browser_pay_status", {}), sid)).body, toolResult(20, '{"results":[]}'));
    assert.equal(travel.calls.length, 0);
    assert.deepEqual(gates, []);
    assert.equal(t.activity().calls, 0);
    assert.ok(log.includes("mcp: MCP session 1 (scope web-1): a tools/call of browser_pay refused (a local session on a Mac)"), log.join("\n"));
    assert.ok(!log.join("\n").includes("not a card value") && !log.join("\n").includes("Two test tickets"));
  }, { travelPay: () => travel.host, travelled: () => false, servingMac: () => true });
});

test("the bound of a travelled call at the browser gate (C11): a gate that does not open within the 90 s ends the call with the bound's tool error, with no payment; a gate that opens in time lets the call through", { timeout: 60_000 }, async () => {
  const travel = fakePay(async () => ({ state: "waiting", answer: PAY_TEXT.waitingAnswer, isError: false }));
  await withPay(null, async ({ h, admission }) => {
    admission.now = "remote";
    const sid = await init(h.url("box-a%2Fs1"));
    const r = await post(h.url("box-a%2Fs1"), call(10, "browser_pay", ARGS), sid);
    assert.deepEqual(r.body, toolResult(10, `Not paid: ${PAY_TEXT.lateStart}`, true));
    assert.equal(travel.calls.length, 0, "nothing paid");
  }, { travelPay: () => travel.host, travelled: () => true, servingMac: () => true, payCallMs: 80, gate: () => new Promise<boolean>(() => {}) });
  await withPay(null, async ({ h, admission }) => {
    admission.now = "remote";
    const sid = await init(h.url("box-a%2Fs1"));
    const r = await post(h.url("box-a%2Fs1"), call(10, "browser_pay", ARGS), sid);
    assert.deepEqual(r.body, toolResult(10, PAY_TEXT.waitingAnswer));
    assert.ok((travel.calls[0].arrivedAt as number) > 0);
  }, { travelPay: () => travel.host, travelled: () => true, servingMac: () => true, payCallMs: 5_000, gate: async () => true });
});

test("a Linux service keeps its refusals with the travel on: a local browser_pay gets the Linux text, a remote scope with no travel the remote text, whatever a travelled scope's rule says", async () => {
  const pay = fakePay(async () => PAID);
  await withPay(pay.host, async ({ h, admission }) => {
    const sid = await init(h.url("web-1"));
    assert.deepEqual((await post(h.url("web-1"), call(10, "browser_pay", ARGS), sid)).body, toolResult(10, PAY_LINUX_TEXT, true));
    admission.now = "remote";
    const sid2 = await init(h.url("box-a%2Fs1"));
    assert.deepEqual((await post(h.url("box-a%2Fs1"), call(11, "browser_pay", ARGS), sid2)).body, toolResult(11, PAY_REMOTE_TEXT, true));
    assert.equal(pay.calls.length, 0);
  }, { payActRuns: false, travelled: () => false });
});
