// The group `popup-url` of the agent-mode live test (run.ts; own mode only): the URL that a new tab reports while its
// navigation redirects, and what checks a redirect hop of Network.loadNetworkResource (the request of `download` and of
// the click capture's file of a new tab). Behind the relay, with the receiver's eager attach on (a client is connected),
// and on a headless Chromium of the group's own over its debugging pipe (no extension: direct CDP). Local hosts only:
// a.localhost is on list a (the scope's list), b.localhost is not. The cases print what each side reported and when,
// and what the site saw; then agent-browser's own `click --download` and `download` over the endpoint.

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromeArgs, launchChrome } from "../../../src/page-fetch-cli.ts";

const G = "popup-url";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PDF = Buffer.from("%PDF-1.4\n% a made-up report\n%%EOF\n");

export type PopupUrlContext = {
  url: (scope: string) => string; run: string; relayBin: string; chromium: string; WebSocket: any;
  step: (group: string, name: string, fn: () => Promise<unknown>, o?: { want?: (d: any) => boolean; ms?: number }) => Promise<void>;
  makePart: (p: string) => string; tracked: (c: any) => any;
};

type Seen = { t: number; host: string; path: string };
type Cdp = { send: (method: string, params?: object, sessionId?: string) => Promise<any>; on: (fn: (m: any) => void) => () => void };

/** /opener has a button for each popup; /hop-on and /hop-off answer 302 to an on-list and an off-list file. */
async function site() {
  const seen: Seen[] = [];
  let port = 0;
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0], path = req.url ?? "/";
    seen.push({ t: Date.now(), host, path });
    req.resume();
    const u = new URL(path, "http://x");
    if (u.pathname === "/hop-on") { res.writeHead(302, { location: `http://a.localhost:${port}/report.pdf?via=on` }); return res.end(); }
    if (u.pathname === "/hop-off") { res.writeHead(302, { location: `http://b.localhost:${port}/report.pdf?via=off` }); return res.end(); }
    if (u.pathname === "/report.pdf") { res.writeHead(200, { "content-type": "application/pdf" }); return res.end(PDF); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><title>opener</title>
<button id=on onclick="window.open('/hop-on')">on</button>
<button id=off onclick="window.open('/hop-off')">off</button>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  return { seen, A: `http://a.localhost:${port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** A raw CDP client on the endpoint of `scope`. */
async function wsClient(WebSocket: any, endpoint: string): Promise<Cdp & { close: () => void }> {
  const ws = new WebSocket(endpoint);
  await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
  let next = 1;
  const waits = new Map<number, (m: any) => void>(), hooks = new Set<(m: any) => void>();
  ws.on("message", (raw: Buffer) => {
    const m = JSON.parse(String(raw));
    if (m.id === undefined) { for (const h of [...hooks]) h(m); return; }
    waits.get(m.id)?.(m); waits.delete(m.id);
  });
  return {
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = next++;
      waits.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    }),
    on: (fn) => { hooks.add(fn); return () => hooks.delete(fn); },
    close: () => ws.close(),
  };
}

async function openPage(c: Cdp, url: string) {
  const { targetId } = await c.send("Target.createTarget", { url });
  const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
  for (let i = 0; i < 50; i++) {
    const r = await c.send("Runtime.evaluate", { expression: "document.readyState + ' ' + location.href", returnByValue: true }, sessionId);
    if (r.result.value === `complete ${url}`) break;
    await sleep(100);
  }
  return { targetId, sessionId };
}

/** Each Target.targetCreated, targetInfoChanged and targetDestroyed of the popup that a click on `button` opens, and the site's requests, in ms from the click. */
async function popupReports(c: Cdp, page: { targetId: string; sessionId: string }, button: string, seen: Seen[]) {
  const evs: { t: number; method: string; info: any }[] = [];
  const off = c.on((m) => { if (/^Target\.target(Created|InfoChanged|Destroyed)$/.test(m.method)) evs.push({ t: Date.now(), method: m.method, info: m.params?.targetInfo ?? { targetId: m.params?.targetId } }); });
  const from = seen.length, t0 = Date.now();
  await c.send("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(button)}).click()`, userGesture: true }, page.sessionId);
  await sleep(4000);
  off();
  const popups = new Set(evs.filter((e) => e.info.openerId === page.targetId).map((e) => e.info.targetId as string));
  const reports = evs.filter((e) => popups.has(e.info.targetId)).map((e) => ({ ms: e.t - t0, ev: e.method.slice(13), url: e.info.url }));
  const requests = seen.slice(from).map((s) => ({ ms: s.t - t0, url: `${s.host}${s.path}` }));
  for (const id of popups) await c.send("Target.closeTarget", { targetId: id }).catch(() => {});
  return { popups: popups.size, reports, requests };
}

/** Network.loadNetworkResource of `url` in the page's main frame, with Fetch (every request, request stage) and Network on: what the loader got, what Fetch paused, and what the site saw. */
async function loadThrough(c: Cdp, page: { sessionId: string }, url: string, seen: Seen[]) {
  const paused: string[] = [], sent: string[] = [];
  const off = c.on((m) => {
    if (m.sessionId !== page.sessionId) return;
    if (m.method === "Fetch.requestPaused") { paused.push(m.params.request.url); void c.send("Fetch.continueRequest", { requestId: m.params.requestId }, page.sessionId).catch(() => {}); }
    if (m.method === "Network.requestWillBeSent") sent.push(m.params.request.url);
  });
  const from = seen.length;
  await c.send("Network.enable", {}, page.sessionId);
  await c.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, page.sessionId);
  let resource: any, bytes = 0;
  try {
    const { frameTree } = await c.send("Page.getFrameTree", {}, page.sessionId);
    ({ resource } = await c.send("Network.loadNetworkResource", { frameId: frameTree.frame.id, url, options: { disableCache: true, includeCredentials: true } }, page.sessionId));
    if (resource.stream) {
      for (;;) {
        const chunk = await c.send("IO.read", { handle: resource.stream }, page.sessionId);
        bytes += Buffer.from(chunk.data ?? "", chunk.base64Encoded ? "base64" : "utf8").length;
        if (chunk.eof) break;
      }
      await c.send("IO.close", { handle: resource.stream }, page.sessionId).catch(() => {});
    }
  } finally {
    await c.send("Fetch.disable", {}, page.sessionId).catch(() => {});
    await c.send("Network.disable", {}, page.sessionId).catch(() => {});
    off();
  }
  const saw = seen.slice(from).map((s) => `${s.host}${s.path}`);
  return { success: resource?.success, status: resource?.httpStatusCode, netError: resource?.netErrorName, bytes, fetchPaused: paused, networkSent: sent, siteSaw: saw };
}

export async function popupUrlCases(o: PopupUrlContext): Promise<void> {
  const s = await site();
  const { A } = s;
  const committedOnly = (want: string) => (d: any) => d.popups === 1 && d.reports.find((r: any) => r.url && r.url !== "about:blank")?.url === want;
  try {
    // Behind the relay: a raw client keeps a connection of the scope open, so the receiver's eager attach is on.
    const c = await wsClient(o.WebSocket, o.url("popup-url"));
    try {
      await c.send("Target.setDiscoverTargets", { discover: true });
      const page = await openPage(c, `${A}/opener`);
      await o.step(G, "relay: a popup through an on-list 302 to an on-list URL reports the committed URL first (no URL of the redirect's first hop)",
        () => popupReports(c, page, "on", s.seen), { ms: 30_000, want: committedOnly(`${A}/report.pdf?via=on`) });
      await o.step(G, "relay: a popup through an on-list 302 to an off-list host never reports the redirect's first hop",
        () => popupReports(c, page, "off", s.seen), { ms: 30_000, want: (d) => d.popups === 1 && !d.reports.some((r: any) => r.url === `${A}/hop-off`) });
      await o.step(G, "relay: Network.loadNetworkResource follows an on-list 302 to an off-list host (no receiver rule and no Fetch pause stops the hop)",
        () => loadThrough(c, page, `${A}/hop-off`, s.seen), { ms: 30_000, want: (d) => d.siteSaw.some((u: string) => u.startsWith("b.localhost")) });
      await c.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
    } finally { c.close(); }

    // Direct CDP: a headless Chromium of the group's own, no extension.
    const home = o.makePart(join(o.run, "popup-url-direct"));
    const chrome = await launchChrome({ chrome: o.chromium, args: chromeArgs({ profile: join(home, "profile"), hosts: ["a.localhost", "b.localhost"] }), home, log: () => {} });
    try {
      const listeners = new Set<(m: any) => void>();
      chrome.cdp.listen((m) => { for (const h of [...listeners]) h(m); });
      const d: Cdp = { send: (method, params = {}, sessionId) => chrome.cdp.send(method, params as Record<string, unknown>, sessionId), on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
      await d.send("Target.setDiscoverTargets", { discover: true });
      const page = await openPage(d, `${A}/opener`);
      await o.step(G, "direct CDP: a popup through an on-list 302 to an on-list URL reports the committed URL first",
        () => popupReports(d, page, "on", s.seen), { ms: 30_000, want: committedOnly(`${A}/report.pdf?via=on`) });
      await o.step(G, "direct CDP: a popup through a 302 to another host reports that host's URL first",
        () => popupReports(d, page, "off", s.seen), { ms: 30_000, want: committedOnly(`http://b.localhost:${new URL(A).port}/report.pdf?via=off`) });
      await o.step(G, "direct CDP: Network.loadNetworkResource follows a 302 to another host (no Fetch pause)",
        () => loadThrough(d, page, `${A}/hop-off`, s.seen), { ms: 30_000, want: (r) => r.siteSaw.some((u: string) => u.startsWith("b.localhost")) });
    } finally { await chrome.close(); }

    // agent-browser's own commands over the endpoint.
    const state = join(o.run, "popup-url-state"), allow = join(o.run, "popup-url-allow.json"), dl = join(o.run, "popup-url-downloads");
    mkdirSync(state, { recursive: true });
    writeFileSync(allow, JSON.stringify({ allow: ["a.localhost"] }));
    const cli = (...args: string[]) => new Promise<any>((resolve) => {
      o.tracked(execFile(process.execPath, [o.relayBin, ...args, "--cdp-url", o.url("popup-url-cli"), "--state-dir", state, "--allowlist", allow, "--json"], { encoding: "utf8", timeout: 60_000 }, (e, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: { message: e?.message ?? "no output" } }); }
      }));
    });
    const capture = async (button: string) => {
      const from = s.seen.length;
      const r = await cli("click", "opener", `#${button}`, "--download", dl, "--timeout", "15000");
      return { ...r, content: r.download?.path ? readFileSync(r.download.path).equals(PDF) : null, siteSaw: s.seen.slice(from).map((x) => `${x.host}${x.path}`) };
    };
    await cli("open", `${A}/opener`, "--name", "opener");
    await o.step(G, "click --download: a popup through an on-list 302 saves the file of the committed URL",
      () => capture("on"), { ms: 60_000, want: (r) => r.ok === true && r.download?.url === `${A}/report.pdf?via=on` && r.content === true });
    await o.step(G, "click --download: a popup through an on-list 302 to an off-list host saves nothing, and the capture never requests the off-list host",
      () => capture("off"), { ms: 60_000, want: (r) => r.ok === false && !r.download && !r.siteSaw.some((u: string) => u.startsWith("b.localhost")) });
    await o.step(G, "download: an on-list URL whose 302 goes to an off-list host gets that host's file (nothing checks the hop)", async () => {
      const from = s.seen.length;
      const r = await cli("download", "opener", `${A}/hop-off`, join(o.run, "popup-url-download.pdf"));
      return { ...r, siteSaw: s.seen.slice(from).map((x) => `${x.host}${x.path}`) };
    }, { ms: 60_000, want: (r) => r.ok !== false && r.status === 200 && r.siteSaw.some((u: string) => u.startsWith("b.localhost")) });
    await cli("close", "opener").catch(() => {});
  } finally { s.close(); }
}
