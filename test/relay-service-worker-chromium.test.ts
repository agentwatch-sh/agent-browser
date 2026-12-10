// A site's service worker in a client's tab of the agent browser: a page that registers its worker, waits for
// navigator.serviceWorker.ready and then fetches one URL (the way an SPA waits for its worker before its sign-in
// redirect). A real Chromium (/usr/bin/chromium, headless, its own temp folder, its debugging pipe) is the receiver's
// Chrome: each bridge op of the relay is the CDP call that chrome.debugger makes, and each event of a tab's session or of
// a child session comes back as the receiver's debugger.onEvent. The client is Playwright's connectOverCDP on the relay's
// socket, as the MCP's. The site is a local server of this process on a *.localhost name: no public site. The Chromium
// stops in the test's finally and at the process's exit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { chromeArgs, launchChrome, type Cdp, type Launched } from "../src/page-fetch-cli.ts";
import { harness, lineOf, type Harness } from "./fake-bridge.ts";
import { done, tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM) ? false : `no ${CHROMIUM}` };
const HOST = "sw.localhost";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const APP = `<!doctype html><title>app</title><script>
window.steps = [];
(async () => {
  await navigator.serviceWorker.register("/app/worker.js", { scope: "/app/" });
  steps.push("registered");
  await navigator.serviceWorker.ready;
  steps.push("ready");
  if (!navigator.serviceWorker.controller) await Promise.race([new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })), new Promise((r) => setTimeout(r, 2000))]);
  steps.push(navigator.serviceWorker.controller ? "controlled" : "no controller");
  steps.push(await (await fetch("/app/config")).text());
})().catch((e) => steps.push("error " + e.message));
</script>`;
const WORKER = `importScripts("/app/helper.js");
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => { if (new URL(e.request.url).pathname === "/app/config") e.respondWith(new Response("from the worker")); });`;

/** The site: its page, its worker, the worker's import and the page's one URL after `ready`; each path that it served. */
function site(): Promise<{ server: Server; port: number; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const path = String(req.url);
    hits.push(path);
    const send = (type: string, body: string) => { res.writeHead(200, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
    if (path === "/app/") return send("text/html", APP);
    if (path === "/app/worker.js") return send("text/javascript", WORKER);
    if (path === "/app/helper.js") return send("text/javascript", "self.helper = 1;");
    if (path === "/app/config") return send("text/plain", "from the site");
    res.writeHead(404); res.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port, hits })));
}

let chrome: Launched | null = null;
process.on("exit", () => { void chrome?.close(); });

/**
 * The receiver over the real Chromium (chrome.debugger's calls on one CDP connection): tabs.create and windows.create open
 * an about:blank target, debugger.attach is Target.attachToTarget (flat), debugger.sendCommand goes to the tab's session
 * or to the child session that it names, and each event of a tab's session (source { tabId }) or of a child session of
 * the tab (source { tabId, sessionId }) is a debugger.onEvent.
 */
function backByChromium(h: Harness, cdp: Cdp): void {
  const tabOf = new Map<string, number>(), targetOf = new Map<number, string>(), sessionOf = new Map<number, string>(), bySession = new Map<string, number>();
  const childOf = new Map<string, number>();
  let next = 100;
  const idOf = (targetId: string) => { let id = tabOf.get(targetId); if (id === undefined) { tabOf.set(targetId, (id = next++)); targetOf.set(id, targetId); } return id; };
  const tab = (id: number, url = "") => ({ id, windowId: 1, index: 0, active: true, url, title: "", status: "complete" });
  cdp.listen((m) => {
    if (m.sessionId !== undefined) {
      const id = bySession.get(m.sessionId), tabId = id ?? childOf.get(m.sessionId);
      if (tabId === undefined) return;
      if (m.method === "Target.attachedToTarget" && typeof m.params?.sessionId === "string") childOf.set(m.params.sessionId, tabId);
      h.fake.emit("debugger.onEvent", { source: id !== undefined ? { tabId } : { tabId, sessionId: m.sessionId }, method: m.method, params: m.params ?? {} });
      if (m.method === "Target.detachedFromTarget" && typeof m.params?.sessionId === "string") childOf.delete(m.params.sessionId);
      return;
    }
    if (m.method === "Target.targetDestroyed" && tabOf.has(m.params.targetId)) {
      const id = tabOf.get(m.params.targetId)!;
      const sid = sessionOf.get(id);
      if (sid) { sessionOf.delete(id); bySession.delete(sid); h.fake.emit("debugger.onDetach", { source: { tabId: id }, reason: "target_closed" }); }
      h.fake.emit("tabs.onRemoved", { tabId: id, removeInfo: { windowId: 1, isWindowClosing: false } });
    }
  });
  h.fake.op = async ({ op, args }) => {
    switch (op) {
      case "tabs.create": case "windows.create": {
        const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", ...(op === "windows.create" ? { newWindow: true } : {}) });
        const t = tab(idOf(targetId), "about:blank");
        h.fake.emit("tabs.onCreated", { tab: t, attached: false, held: false });
        return op === "tabs.create" ? t : { id: 1, state: "normal", focused: false, tabs: [t] };
      }
      case "tabs.get": { const info = (await cdp.send("Target.getTargetInfo", { targetId: targetOf.get(args[0]) })).targetInfo; return tab(args[0], info.url); }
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
      case "debugger.detach": {
        const sid = sessionOf.get(args[0]);
        if (sid) { sessionOf.delete(args[0]); bySession.delete(sid); await cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(() => {}); }
        return null;
      }
      case "debugger.sendCommand": {
        const [target, method, params] = args;
        const sid = target.sessionId ?? sessionOf.get(target.tabId);
        if (!sid) return { error: "not attached" };
        try { return await cdp.send(method, params ?? {}, sid); } catch (e) { return { error: (e as Error).message }; }
      }
    }
    return undefined;
  };
}

type World = { h: Harness; page: Page; browser: Browser; url: string; hits: string[] };

/** The relay with the real Chromium behind it, the site, and a Playwright client of the relay's socket (the MCP's connect). */
async function withChromium(o: { mergeGuardHosts?: string[] }, fn: (x: World) => Promise<void>): Promise<void> {
  const dir = tempDir("tsw-");
  const s = await site();
  let h: Harness | null = null, browser: Browser | null = null;
  try {
    chrome = await launchChrome({ chrome: CHROMIUM, args: chromeArgs({ profile: join(dir, "p"), hosts: [HOST] }), home: dir, log: () => {} });
    h = await harness(o.mergeGuardHosts ? { mergeGuardHosts: o.mergeGuardHosts } : {});
    backByChromium(h, chrome.cdp);
    await h.ready(lineOf([HOST]));
    browser = await chromium.connectOverCDP(h.url("s1"), { timeout: 30_000 });
    const page = await browser.contexts()[0].newPage();
    await fn({ h, page, browser, url: `http://${HOST}:${s.port}/app/`, hits: s.hits });
  } finally {
    try { await browser?.close(); } catch {}
    try { await h?.close(); } catch {}
    try { await chrome?.close(); } catch {}
    chrome = null;
    s.server.closeAllConnections();
    await new Promise((r) => s.server.close(r));
    rmSync(dir, { recursive: true, force: true });
    done(dir);
  }
}

/** The page's steps once it fetched its URL after `ready` and its worker's control (or failed), or at `ms` what they hold then. */
async function stepsOf(page: Page, ms: number): Promise<string[]> {
  const end = Date.now() + ms;
  for (;;) {
    const steps = await page.evaluate(() => (window as any).steps as string[]);
    if (steps.length >= 4 || steps.some((x) => x.startsWith("error")) || Date.now() > end) return steps;
    await sleep(100);
  }
}

/** The page's getRegistrations() and each registration's unregister(), each with a limit of `ms` in the page. */
const unregister = (page: Page, ms: number) => page.evaluate(async (ms) => {
  const late = () => new Promise<string>((r) => setTimeout(() => r("no answer"), ms));
  const regs = await Promise.race([navigator.serviceWorker.getRegistrations(), late()]);
  if (typeof regs === "string") return `getRegistrations: ${regs}`;
  return Promise.all(regs.map((r) => Promise.race([r.unregister(), late()])));
}, ms);

test("a site's service worker in a client's tab (Playwright over the relay): the worker runs, navigator.serviceWorker.ready resolves, the worker answers the page's next request, and unregister() returns; no client sees the worker, and no bypass is on", needsChromium, () => withChromium({}, async ({ h, page, browser, url, hits }) => {
  await page.goto(url);
  const steps = await stepsOf(page, 10_000);
  assert.deepEqual(steps, ["registered", "ready", "controlled", "from the worker"], `the page's steps; the site served ${JSON.stringify(hits)}`);
  assert.ok(hits.includes("/app/helper.js"), "the worker ran its importScripts");
  assert.ok(!hits.includes("/app/config"), "the worker answered the page's request");
  assert.deepEqual(await unregister(page, 5_000), [true], "unregister() returns");
  assert.deepEqual(browser.contexts()[0].serviceWorkers(), [], "C11, Service-worker targets: no client sees a service worker");
  const s = await browser.contexts()[0].newCDPSession(page);
  await assert.rejects(s.send("ServiceWorker.enable" as never), /Not available in the agent browser: service workers \(ServiceWorker\.enable\)/);
  assert.deepEqual(h.fake.sent("debugger.sendCommand", "Network.setBypassServiceWorker"), [], "the merge guard's bypass is on only on a guarded host");
}));

test("a site's service worker on a host of the merge guard: the worker runs, ready resolves and the worker controls the page, and the guard's bypass stays on: the page's request after ready skips the worker, and the guard sees it", needsChromium, () => withChromium({ mergeGuardHosts: [HOST] }, async ({ h, page, url, hits }) => {
  await page.goto(url);
  const steps = await stepsOf(page, 10_000);
  assert.deepEqual(steps, ["registered", "ready", "controlled", "from the site"], `the page's steps; the site served ${JSON.stringify(hits)}`);
  assert.ok(hits.includes("/app/helper.js") && hits.includes("/app/config"), "the worker ran; the page's request reached the site");
  const tabId = [...h.relay.model.guard.state().armed].map((k) => Number(k.split("|")[0]))[0];
  assert.equal(h.relay.model.guard.isBypassed(tabId), true, "the bypass is on in the tab");
  assert.ok(h.fake.requests.some((r) => r.op === "debugger.sendCommand" && r.args[1] === "Fetch.continueRequest" && r.args[0].tabId === tabId), "the guard let the tab's requests of its host go");
  assert.deepEqual(await unregister(page, 5_000), [true], "unregister() returns");
}));
