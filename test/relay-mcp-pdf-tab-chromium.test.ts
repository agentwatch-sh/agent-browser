// Measured on Chromium 156, headless and headed, with an extension's chrome.debugger on a new tab that opens a PDF:
// Chrome detaches the tab about 10 ms after the PDF's commit (onDetach "target_closed"), and the tab stays open. The
// receiver sends a popup's held tabs.onCreated at that commit when the PDF's request went before the hold (C10), so the
// detach comes while the relay still attaches the tab; a tab that Chrome closes (a download) can come the same way. In
// the incidents' logs Chrome's end of the tab came while the merge guard's Fetch.enable of the new tab waited, so the
// receiver here ends the tab at that call. The receiver over a real Chromium is the one of
// relay-service-worker-chromium.test.ts, with popups.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { chromeArgs, launchChrome, type Cdp, type Launched } from "../src/page-fetch-cli.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { MCP_FAILED } from "../src/service/mcp/port.ts";
import { MCP_CALL_LIMIT_TEXT, McpTransport } from "../src/service/mcp/transport.ts";
import { harness, lineOf, type Harness } from "./fake-bridge.ts";
import { done, tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM) && process.platform === "linux" ? false : `no ${CHROMIUM}`, timeout: 120_000 };
const HOST = "pdf.localhost";
const LIMIT_MS = 12_000;

let chrome: Launched | null = null;
process.on("exit", () => { void chrome?.close(); });

function pdf(): Buffer {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>"];
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => { at.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1");
}

function site(): Promise<{ server: Server; port: number }> {
  const doc = pdf();
  const server = createServer((req, res) => {
    if (req.url === "/") { res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html><title>Bills</title><button id="open" onclick="window.open('/doc.pdf')">Preview</button>`); return; }
    if (req.url === "/doc.pdf") { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": "inline; filename=doc.pdf" }); res.end(doc); return; }
    res.writeHead(404); res.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

type End = "detach" | "close";

function backByChromium(h: Harness, cdp: Cdp, end: End): () => number | undefined {
  const tabOf = new Map<string, number>(), targetOf = new Map<number, string>(), sessionOf = new Map<number, string>(), bySession = new Map<string, number>();
  const childOf = new Map<string, number>(), scopeOf = new Map<number, string>(), popups = new Map<number, string>();
  let next = 100, pdfTab: number | undefined, ended = false;
  const idOf = (targetId: string) => { let id = tabOf.get(targetId); if (id === undefined) { tabOf.set(targetId, (id = next++)); targetOf.set(id, targetId); } return id; };
  const tab = (id: number, url = "") => ({ id, windowId: 1, index: 0, active: true, url, title: "", status: "complete" });
  const dropSession = (id: number) => {
    const sid = sessionOf.get(id);
    if (!sid) return false;
    sessionOf.delete(id); bySession.delete(sid);
    void cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(() => {});
    return true;
  };
  cdp.listen((m) => {
    if (m.sessionId !== undefined) {
      const id = bySession.get(m.sessionId), tabId = id ?? childOf.get(m.sessionId);
      if (tabId === undefined) return;
      if (m.method === "Target.attachedToTarget" && typeof m.params?.sessionId === "string") childOf.set(m.params.sessionId, tabId);
      h.fake.emit("debugger.onEvent", { source: id !== undefined ? { tabId } : { tabId, sessionId: m.sessionId }, method: m.method, params: m.params ?? {} });
      if (m.method === "Target.detachedFromTarget" && typeof m.params?.sessionId === "string") childOf.delete(m.params.sessionId);
      return;
    }
    const info = m.params?.targetInfo;
    if (m.method === "Target.targetCreated" && info?.type === "page" && tabOf.has(info.openerId)) {
      const id = idOf(info.targetId);
      popups.set(id, scopeOf.get(tabOf.get(info.openerId)!) ?? "");
      void cdp.send("Target.attachToTarget", { targetId: info.targetId, flatten: true }).then(({ sessionId }) => { sessionOf.set(id, sessionId); bySession.set(sessionId, id); }, () => {});
    }
    if (m.method === "Target.targetInfoChanged" && info?.type === "page" && popups.has(tabOf.get(info.targetId)!) && info.url && !String(info.url).startsWith("about:blank")) {
      const id = tabOf.get(info.targetId)!, scope = popups.get(id)!;
      popups.delete(id);
      scopeOf.set(id, scope);
      if (String(info.url).endsWith("/doc.pdf")) pdfTab = id;
      h.fake.emit("bridge.tabScope", { tabId: id, scope });
      h.fake.emit("tabs.onCreated", { tab: tab(id, info.url), attached: true, held: true });
    }
    if (m.method === "Target.targetDestroyed" && tabOf.has(m.params.targetId)) {
      const id = tabOf.get(m.params.targetId)!;
      tabOf.delete(m.params.targetId);
      if (dropSession(id)) h.fake.emit("debugger.onDetach", { source: { tabId: id }, reason: "target_closed" });
      h.fake.emit("tabs.onRemoved", { tabId: id, removeInfo: { windowId: 1, isWindowClosing: false } });
    }
  });
  void cdp.send("Target.setDiscoverTargets", { discover: true });
  h.fake.op = async ({ op, args }) => {
    switch (op) {
      case "tabs.create": case "windows.create": {
        const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", ...(op === "windows.create" ? { newWindow: true } : {}) });
        const t = tab(idOf(targetId), "about:blank");
        scopeOf.set(t.id, args[1]);
        h.fake.emit("tabs.onCreated", { tab: t, attached: false, held: false });
        return op === "tabs.create" ? t : { id: 1, state: "normal", focused: false, tabs: [t] };
      }
      case "tabs.get": {
        if (!tabOf.has(targetOf.get(args[0])!)) return { error: `No tab with id: ${args[0]}.` };
        const info = (await cdp.send("Target.getTargetInfo", { targetId: targetOf.get(args[0]) })).targetInfo;
        return tab(args[0], info.url);
      }
      case "tabs.update": return tab(args[0]);
      case "windows.get": return { id: args[0], left: 0, top: 0, width: 1280, height: 900, state: "normal", type: "normal", focused: false };
      case "tabs.remove": await cdp.send("Target.closeTarget", { targetId: targetOf.get(args[0]) }); return null;
      case "debugger.getTargets": return ((await cdp.send("Target.getTargets")).targetInfos as any[]).filter((t) => t.type === "page")
        .map((t) => ({ id: t.targetId, tabId: idOf(t.targetId), type: "page", url: t.url, title: t.title, attached: sessionOf.has(idOf(t.targetId)) }));
      case "debugger.attach": {
        if (sessionOf.has(args[0])) return { already: true };
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: targetOf.get(args[0]), flatten: true });
        sessionOf.set(args[0], sessionId); bySession.set(sessionId, args[0]);
        return { already: false };
      }
      case "debugger.detach": dropSession(args[0]); return null;
      case "debugger.sendCommand": {
        const [target, method, params] = args;
        if (target.tabId === pdfTab && !target.sessionId && method === "Fetch.enable" && !ended) {
          ended = true;
          if (end === "detach") {
            dropSession(target.tabId);
            h.fake.emit("debugger.onDetach", { source: { tabId: target.tabId }, reason: "target_closed" });
          } else {
            const targetId = targetOf.get(target.tabId)!;
            tabOf.delete(targetId);
            dropSession(target.tabId);
            h.fake.emit("tabs.onRemoved", { tabId: target.tabId, removeInfo: { windowId: 1, isWindowClosing: false } });
            h.fake.emit("debugger.onDetach", { source: { tabId: target.tabId }, reason: "target_closed" });
            void cdp.send("Target.closeTarget", { targetId }).catch(() => {});
          }
        }
        const sid = target.sessionId ?? sessionOf.get(target.tabId);
        if (!sid || !sessionOf.has(target.tabId)) return { error: `Debugger is not attached to the tab with id: ${target.tabId}.` };
        try { return await cdp.send(method, params ?? {}, sid); } catch (e) { return { error: (e as Error).message }; }
      }
    }
    return undefined;
  };
  return () => pdfTab;
}

type Call = (name: string, args: Record<string, unknown>) => Promise<{ ms: number; isError: boolean; text: string }>;

async function withMcp(end: End, fn: (x: { call: Call; h: Harness; port: number; pdfTab: () => number | undefined; cdp: Cdp }) => Promise<void>): Promise<void> {
  const dir = tempDir("tpdf-");
  const s = await site();
  let h: Harness | null = null;
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: () => h!.url("web-1"), log: () => {}, callLimitMs: LIMIT_MS } as ConstructorParameters<typeof McpTransport>[0]);
  const front = createServer((req: IncomingMessage, res: ServerResponse) => {
    void Promise.resolve(t.request(req, res, "web-1", async () => true, "local")).catch(() => { if (!res.headersSent) res.writeHead(500).end(MCP_FAILED); else res.destroy(); });
  });
  try {
    chrome = await launchChrome({ chrome: CHROMIUM, args: chromeArgs({ profile: join(dir, "p"), hosts: [HOST] }), home: dir, log: () => {} });
    h = await harness();
    const pdfTab = backByChromium(h, chrome.cdp, end);
    await h.ready(lineOf([HOST]));
    await new Promise<void>((r) => front.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(front.address() as { port: number }).port}/mcp/web-1`;
    let sid = "", id = 1;
    const post = async (body: unknown) => {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
      if (!sid) sid = r.headers.get("mcp-session-id") ?? "";
      const text = await r.text();
      return text ? JSON.parse(text) : null;
    };
    assert.ok((await post({ jsonrpc: "2.0", id: id++, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } }))?.result);
    await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    const call: Call = async (name, args) => {
      const started = performance.now();
      const r = await post({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name, arguments: args } });
      return { ms: performance.now() - started, isError: r?.result?.isError === true, text: String(r?.result?.content?.map((c: { text?: string }) => c.text ?? "").join("\n") ?? JSON.stringify(r)) };
    };
    await fn({ call, h, port: s.port, pdfTab, cdp: chrome.cdp });
  } finally {
    await new Promise<void>((r) => { front.closeAllConnections(); front.close(() => r()); });
    await t.stop();
    try { await h?.close(); } catch {}
    try { await chrome?.close(); } catch {}
    chrome = null;
    s.server.closeAllConnections();
    await new Promise((r) => s.server.close(r));
    rmSync(dir, { recursive: true, force: true });
    done(dir);
  }
}

async function clickOpensPdf(end: End, { call, h, port, pdfTab }: { call: Call; h: Harness; port: number; pdfTab: () => number | undefined }): Promise<void> {
  const nav = await call("browser_navigate", { url: `http://${HOST}:${port}/` });
  assert.ok(!nav.isError, nav.text);
  const click = await call("browser_click", { target: "#open", element: "Preview" });
  const tabId = pdfTab();
  assert.ok(tabId !== undefined, "the PDF's tab got its tabs.onCreated");
  const guardLine = h.logs.find((l) => l.startsWith(`merge guard: the guard's Fetch did not start in tab ${tabId} `));
  assert.ok(guardLine, `Chrome ended the tab while the guard's Fetch.enable waited: ${h.logs.join(" | ")}`);
  if (end === "detach") assert.ok(h.logs.includes(`relay: Chrome detached tab ${tabId}`), h.logs.join(" | "));
  assert.notEqual(click.text, MCP_CALL_LIMIT_TEXT, "the click did not wait for the call limit");
  assert.ok(!click.isError && click.ms < LIMIT_MS, `the click answered (${Math.round(click.ms)} ms): ${click.text.slice(0, 300)}`);
  const list = await call("browser_tabs", { action: "list" });
  assert.ok(!list.isError && list.ms < LIMIT_MS, list.text);
  assert.match(list.text, new RegExp(`- 0: \\(current\\) \\[Bills\\]\\(http://${HOST.replace(".", "\\.")}:${port}/\\)`));
  assert.doesNotMatch(list.text, /- 1: /, "the client sees no tab of the PDF");
  const again = await call("browser_navigate", { url: `http://${HOST}:${port}/` });
  assert.ok(!again.isError && again.ms < LIMIT_MS, again.text);
}

test("a click of the MCP path whose new tab shows a PDF that Chrome detaches while the relay attaches it: the click answers before the call limit, the client sees no tab of it, the next calls answer, and the tab stays open in Chrome", needsChromium, () => withMcp("detach", async (x) => {
  await clickOpensPdf("detach", x);
  const { targetInfos } = await x.cdp.send("Target.getTargets");
  assert.ok((targetInfos as { type: string; url: string }[]).some((t) => t.type === "page" && t.url.endsWith("/doc.pdf")), "Chrome keeps the PDF's tab");
}));

test("a click of the MCP path whose new tab Chrome closes while the relay attaches it: the click answers before the call limit, and the next calls answer", needsChromium, () => withMcp("close", (x) => clickOpensPdf("close", x)));
