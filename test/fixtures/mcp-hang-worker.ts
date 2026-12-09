// A test worker for the time limit of an MCP tool call (test/service-mcp-call-limit.test.ts): it speaks the protocol of
// src/service/mcp/worker.ts with no Playwright and no browser. Its "browser connection" opens at a session's first tool
// call with a ticket of the service, as the real worker's does, and only the service's closeBrowser closes it. A
// tools/call of browser_wait_for or browser_hover runs until that close; with `text: "ends <ms>"` it ends by itself after
// that many ms. At the close each running call of the session that its client did not cancel gets the pinned MCP's error
// of a closed browser (`text: "late <ms>"`: that many ms after the close); a cancelled call gets no answer, as the pinned
// SDK gives none. Each other call gets "ok". The worker reports what it does as `seen` messages, which the service
// ignores. Only the tests start it.

import { parentPort } from "node:worker_threads";

const port = parentPort!;
/** The pinned MCP's answer to a call whose browser connection closed under it. */
const CLOSED = "### Error\nError: Target page, context or browser has been closed";
type Run = { sid: string; id: unknown; n?: number; cancelled: boolean; late: number };
const runs = new Map<string, Run>();
const connected = new Set<string>();
const tickets = new Map<number, (url: string | null) => void>();
let asked = 0;
const key = (sid: string, id: unknown) => `${sid} ${JSON.stringify(id ?? null)}`;
const seen = (what: string) => port.postMessage({ t: "seen", what });
const answer = (sid: string, id: unknown, n: number | undefined, result: unknown) => port.postMessage({ t: "answer", sid, msg: { jsonrpc: "2.0", id, result }, n });

function end(r: Run, result: unknown): void {
  if (runs.get(key(r.sid, r.id)) !== r) return;
  runs.delete(key(r.sid, r.id));
  seen(`end ${JSON.stringify(r.id)}${r.cancelled ? " (cancelled: no answer)" : ""}`);
  if (!r.cancelled) answer(r.sid, r.id, r.n, result);
}

async function connect(sid: string): Promise<void> {
  if (connected.has(sid)) return;
  const url = await new Promise<string | null>((resolve) => { const n = ++asked; tickets.set(n, resolve); port.postMessage({ t: "ticket", n }); });
  seen(`ticket ${url === null ? "none" : "given"}`);
  connected.add(sid);
}

port.on("message", async (m: any) => {
  switch (m.t) {
    case "open": port.postMessage({ t: "opened", sid: m.sid }); return;
    case "close": connected.delete(m.sid); port.postMessage({ t: "closed", sid: m.sid }); return;
    case "ticket": { const r = tickets.get(m.n); tickets.delete(m.n); r?.(m.url); return; }
    case "closeBrowser": {
      const r = m.id === undefined ? undefined : runs.get(key(m.sid, m.id));
      const closed = m.id === undefined || (r !== undefined && r.cancelled);
      seen(`closeBrowser ${m.id === undefined ? "at the limit" : `after the cancel of ${JSON.stringify(m.id)}`}: ${closed ? "closed" : "not closed"}`);
      if (closed) {
        connected.delete(m.sid);
        for (const x of [...runs.values()]) if (x.sid === m.sid) setTimeout(() => end(x, { content: [{ type: "text", text: CLOSED }], isError: true }), x.late);
      }
      port.postMessage({ t: "closeBrowser", n: m.n, closed });
      return;
    }
    case "msg": break;
    default: return;
  }
  const msg = m.msg;
  if (msg.method === "notifications/cancelled") {
    // The pinned SDK takes a cancel only with a requestId that is not falsy.
    const id = msg.params?.requestId;
    if (!id) return;
    const r = runs.get(key(m.sid, id));
    if (r) r.cancelled = true;
    seen(`cancel ${JSON.stringify(id)}`);
    return;
  }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return answer(m.sid, msg.id, m.n, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "test hang worker", version: "0" } });
  if (msg.method === "ping") return answer(m.sid, msg.id, m.n, {});
  if (msg.method === "tools/list") return answer(m.sid, msg.id, m.n, { tools: [] });
  if (msg.method !== "tools/call") return;
  await connect(m.sid);
  const tool = msg.params?.name, text = String(msg.params?.arguments?.text ?? "");
  seen(`call ${JSON.stringify(msg.id)}`);
  if (tool !== "browser_wait_for" && tool !== "browser_hover") return answer(m.sid, msg.id, m.n, { content: [{ type: "text", text: "ok" }] });
  const late = /^late (\d+)$/.exec(text), ends = /^ends (\d+)$/.exec(text);
  const r: Run = { sid: m.sid, id: msg.id, n: m.n, cancelled: false, late: late ? Number(late[1]) : 0 };
  runs.set(key(m.sid, msg.id), r);
  if (ends) setTimeout(() => end(r, { content: [{ type: "text", text: "waited" }] }), Number(ends[1]));
});
