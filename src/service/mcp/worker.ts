// The MCP code of one scope, in one worker thread of the service (contract C11, "The MCP inside the service"; stage 1d of
// the self-contained agent browser, board ab-v16.94.5, part 2b). The service starts it with a heap limit (workers.ts:
// resourceLimits, first value 512 MiB), with an environment of its own (so no DEBUG or PLAYWRIGHT_* variable of the
// service's environment reaches Playwright's code), and with its standard output and error kept from the service's log.
// It holds one Playwright MCP server object for each MCP session of its scope (session.ts), and it takes only the
// messages that the transport let through the allow list.
//
// The MCP's Playwright connects back to the agent door at the first tool that needs the browser: the worker asks the
// service for a one-time ticket of its scope (it gets the endpoint's URL with the ticket in its query), and it connects
// over CDP with `noDefaults`, as the Playwright MCP does. At a session's close its browser connection closes too (the
// model ends that connection only: C11's Browser.close), and so it does after the MCP's answer to browser_close, also
// to one that its client cancelled (C11; board ab-v16.94.16, F1, and ab-v16.94.18: session.ts), so that the MCP connects
// again with a new ticket at its next tool. The service closes it the same way at a tool call's time limit, and after a
// cancel's grace while the MCP still runs the cancelled call (C11, a tool call's time limit).

import { createRequire } from "node:module";
import { getHeapStatistics } from "node:v8";
import { parentPort, workerData } from "node:worker_threads";
import type { AllowList } from "./allow-list.ts";
import { Connections } from "./connections.ts";
import { mcpTakesCancel, openMcpServer, type McpServerSession, type Message } from "./session.ts";

/** The messages from the service to the worker. */
export type ToWorker =
  | { t: "open"; sid: string }
  | { t: "msg"; sid: string; msg: Message; n?: number }
  | { t: "close"; sid: string }
  | { t: "ticket"; n: number; url: string | null }
  | { t: "heap" }
  | { t: "closeBrowser"; sid: string; n: number; id: string | number; after: "limit" | "cancel" };
/** The messages from the worker to the service. */
export type FromWorker =
  | { t: "opened"; sid: string; error?: string }
  | { t: "answer"; sid: string; msg: Message; n?: number }
  | { t: "closed"; sid: string }
  | { t: "ticket"; n: number }
  | { t: "heap"; used: number; total: number; limit: number }
  | { t: "closeBrowser"; n: number; result: CloseResult };
/** What the close of a call's connection did (C11, a tool call's time limit); `blind`: the pinned SDK's map is missing. */
export type CloseResult = "closed" | "none" | "blind";

/** The context getter's connection: its default context and its close. */
type Browser = { contexts(): unknown[]; close(): Promise<void>; once?(event: "disconnected", f: () => void): unknown };
type Chromium = { connectOverCDP(url: string, o: Record<string, unknown>): Promise<Browser> };

const { list, folder } = workerData as { list: AllowList; folder: string };
const port = parentPort!;
const send = (m: FromWorker) => port.postMessage(m);
const sessions = new Map<string, Promise<McpServerSession | null>>();
const browsers = new Connections<Browser>();
const asks = new Map<number, (url: string | null) => void>();
let asked = 0;
/**
 * The service's number of each request that the MCP has not answered, by its session and id (JSON): the answer carries
 * it back, so that the service gives the answer only to that request, never to a later request with the same id (C11;
 * board ab-v16.94.20, review-146 note 1). A cancel that the MCP takes ends the request: no answer comes for it.
 */
const numbers = new Map<string, number>();
const numberKey = (sid: string, id: unknown) => `${sid} ${JSON.stringify(id ?? null)}`;

/** A one-time ticket's URL from the service, or null when the service has none for this scope now. */
const ticketUrl = () => new Promise<string | null>((resolve) => { const n = ++asked; asks.set(n, resolve); send({ t: "ticket", n }); });

/** The context getter of one MCP session: the ticket's CDP connection, and its default context. */
async function context(sid: string): Promise<unknown> {
  const url = await ticketUrl();
  if (url === null || !sessions.has(sid)) throw new Error("This MCP session has ended.");
  const { chromium } = createRequire(import.meta.url)("playwright-core") as { chromium: Chromium };
  const browser = await chromium.connectOverCDP(url, { noDefaults: true, timeout: 30_000, artifactsDir: folder });
  if (!sessions.has(sid)) { await browser.close().catch(() => {}); throw new Error("This MCP session has ended."); }
  const old = browsers.opened(sid, browser);
  browser.once?.("disconnected", () => browsers.ended(sid, browser));
  if (old) void old.close().catch(() => {});
  return browser.contexts()[0];
}

/** Close the session's browser connection: the MCP gets the browser's `disconnected` before close() ends. */
async function closeBrowser(sid: string): Promise<void> {
  const b = browsers.take(sid)?.browser;
  try { await b?.close(); } catch {}
}

/** An answer of the MCP to a client request, with the service's number of that request. */
function answer(sid: string, msg: Message): void {
  const key = numberKey(sid, msg.id);
  const n = numbers.get(key);
  numbers.delete(key);
  browsers.answered(sid, msg.id);
  send({ t: "answer", sid, msg, n });
}

async function close(sid: string): Promise<void> {
  const s = sessions.get(sid);
  sessions.delete(sid);
  try { await (await s)?.close(); } catch {}
  await closeBrowser(sid);
  browsers.forget(sid);
  send({ t: "closed", sid });
}

port.on("message", (m: ToWorker) => {
  switch (m.t) {
    case "open": {
      const s = openMcpServer({ list, folder, context: () => context(m.sid), closeBrowser: () => closeBrowser(m.sid), answer: (msg) => answer(m.sid, msg), onCall: (id) => browsers.call(m.sid, id) })
        .then((x) => { send({ t: "opened", sid: m.sid }); return x; })
        .catch((e) => { sessions.delete(m.sid); send({ t: "opened", sid: m.sid, error: String((e as Error)?.message ?? e).slice(0, 200) }); return null; });
      sessions.set(m.sid, s);
      return;
    }
    case "msg": {
      if (m.n !== undefined) numbers.set(numberKey(m.sid, m.msg.id), m.n);
      else if (m.msg.method === "notifications/cancelled" && mcpTakesCancel(m.msg.params)) numbers.delete(numberKey(m.sid, (m.msg.params as Message).requestId));
      void sessions.get(m.sid)?.then((s) => s?.deliver(m.msg));
      return;
    }
    case "close": for (const k of [...numbers.keys()]) if (k.startsWith(`${m.sid} `)) numbers.delete(k); void close(m.sid); return;
    case "ticket": { const r = asks.get(m.n); asks.delete(m.n); r?.(m.url); return; }
    case "heap": { const h = getHeapStatistics(); send({ t: "heap", used: h.used_heap_size, total: h.total_heap_size, limit: h.heap_size_limit }); return; }
    // C11, a tool call's time limit: only the connection that the call runs on, and after a cancel only while the MCP
    // still runs the call. The answer goes before the close ends: a close that hangs holds no later message.
    case "closeBrowser": {
      void Promise.resolve(sessions.get(m.sid)).then((s) => {
        const on = browsers.runsOn(m.sid, m.id);
        const runs = m.after === "cancel" && s ? s.running(m.id) : true;
        const result: CloseResult = runs === null ? "blind" : s && on && runs ? "closed" : "none";
        if (result === "closed") void closeBrowser(m.sid);
        send({ t: "closeBrowser", n: m.n, result });
      });
      return;
    }
  }
});
