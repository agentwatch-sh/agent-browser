// The group `hop-check` of the agent-mode live test (run.ts; own mode only): the redirect hops of the requests that
// agent-browser makes outside a tab's own navigation (README, Redirect hops). The scopes hop-check and hop-check-cli have
// list hc: a.localhost and c.localhost are on it, b.localhost is not.

import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const G = "hop-check";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PDF = Buffer.from("%PDF-1.4\n% a made-up report\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
const BIN = Buffer.from("made-up attachment\n".repeat(40));

export type HopCheckContext = {
  url: (scope: string) => string; run: string; relayBin: string; WebSocket: any;
  step: (group: string, name: string, fn: () => Promise<unknown>, o?: { want?: (d: any) => boolean; ms?: number; refused?: RegExp }) => Promise<void>;
  tracked: (c: any) => any;
  /** A bridge request of the test itself, to the stand-in receiver (daemon.ts ask). */
  ask: (op: string, args?: unknown[]) => Promise<any>;
  /** The stand-in daemon's log lines (one per bridge request of the relay). */
  ops: () => string[];
};

type Seen = { t: number; host: string; path: string; referer: string | null; mode: string | null };
type Cdp = { send: (method: string, params?: object, sessionId?: string) => Promise<any>; on: (fn: (m: any) => void) => () => void; close: () => void };

async function site() {
  const seen: Seen[] = [];
  let port = 0;
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0], path = req.url ?? "/";
    seen.push({ t: Date.now(), host, path, referer: req.headers.referer ? String(req.headers.referer).replace(/:\d+/, ":P") : null, mode: (req.headers["sec-fetch-mode"] as string) ?? null });
    req.resume();
    const u = new URL(path, "http://x");
    // After a redirect to another origin Chrome can send no Origin; a credentialed request needs the origin by name.
    const cors = { "access-control-allow-origin": `http://a.localhost:${port}`, "access-control-allow-credentials": "true" };
    const go = (to: string) => { res.writeHead(302, { location: to, "cache-control": "no-store", ...cors }); res.end(); };
    if (u.pathname === "/hop-on") return go(`http://c.localhost:${port}/report.pdf?via=on`);
    if (u.pathname === "/hop-same") return go(`/report.pdf?via=same`);
    if (u.pathname === "/hop-off") return go(`http://b.localhost:${port}/report.pdf?via=off`);
    if (u.pathname === "/attach-on") return go(`http://c.localhost:${port}/attach?via=on`);
    if (u.pathname === "/attach-off") return go(`http://b.localhost:${port}/attach?via=off`);
    if (u.pathname === "/report.pdf") { res.writeHead(200, { "content-type": "application/pdf", "cache-control": "no-store", ...cors }); return res.end(PDF); }
    if (u.pathname === "/attach") { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="statement.bin"', "cache-control": "no-store" }); return res.end(BIN); }
    if (u.pathname === "/page") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); return res.end("<!doctype html><title>a made-up page</title><p>page"); }
    if (u.pathname === "/loop" || u.pathname === "/paused") { res.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" }); return res.end("x"); }
    if (u.pathname === "/favicon.ico") { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(`<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><title>opener</title>
<button id=pdf onclick="window.open('/report.pdf')">pdf</button>
<button id=attach onclick="window.open('/attach')">attach</button>
<button id=attach-on onclick="window.open('/attach-on')">attach-on</button>
<button id=attach-off onclick="window.open('/attach-off')">attach-off</button>
<button id=html onclick="window.open('/page')">html</button>
<button id=on onclick="window.open('/hop-on')">on</button>
<button id=same onclick="window.open('/hop-same')">same</button>
<button id=off onclick="window.open('/hop-off')">off</button>
<script>
window.loopTimes = [];
(async () => { for (let i = 0; i < 100000; i++) { const t = performance.now(); await fetch("/loop?i=" + i).then((r) => r.text()).catch(() => 0); window.loopTimes.push(Math.round(performance.now() - t)); if (window.loopTimes.length > 400) window.loopTimes.shift(); document.body.dataset.loop = JSON.stringify(window.loopTimes.slice(-40)); await new Promise((r) => setTimeout(r, 20)); } })();
</script>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  return { seen, port, A: `http://a.localhost:${port}`, B: `http://b.localhost:${port}`, C: `http://c.localhost:${port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function wsClient(WebSocket: any, endpoint: string): Promise<Cdp> {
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

const header = (hs: any, name: string): string | undefined => Array.isArray(hs) ? hs.find((x: any) => String(x.name).toLowerCase() === name)?.value : undefined;
const hostsOf = (seen: Seen[]) => seen.map((x) => `${x.host}${x.path}`);

/**
 * The capture's way to the new tab's own response, with raw CDP over the relay: the auto-attach brings the new tab
 * waiting, its main-frame Document requests pause at the request stage (the hold's request too) and go on with
 * interceptResponse, and the body of the first response that is no redirect is read before it goes on unchanged.
 */
async function ownResponse(c: Cdp, page: { targetId: string; sessionId: string }, button: string, s: Awaited<ReturnType<typeof site>>, ask: HopCheckContext["ask"]) {
  const t0 = Date.now(), from = s.seen.length;
  const out: any = { attached: [], paused: [], errors: [], downloads: [] };
  let popup: { sessionId: string; targetId: string } | null = null;
  const off = c.on((m) => {
    if (m.method === "Browser.downloadWillBegin") out.downloads.push({ ms: Date.now() - t0, url: String(m.params.url).replace(/:\d+/, ":P"), frameIsPopup: !!popup && m.params.frameId === popup.targetId });
    if (m.method === "Target.attachedToTarget" && !m.sessionId) {
      const p = m.params, info = p.targetInfo;
      out.attached.push({ ms: Date.now() - t0, opener: info.openerId === page.targetId, waiting: p.waitingForDebugger });
      if (info.openerId !== page.targetId || popup) { void c.send("Target.detachFromTarget", { sessionId: p.sessionId }).catch(() => {}); return; }
      popup = { sessionId: p.sessionId, targetId: info.targetId };
      void (async () => {
        await c.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }] }, p.sessionId)
          .catch((e) => out.errors.push(`Fetch.enable: ${(e as Error).message}`));
        await c.send("Runtime.runIfWaitingForDebugger", {}, p.sessionId).catch(() => {});
      })();
    }
    if (m.method === "Fetch.requestPaused" && popup && m.sessionId === popup.sessionId) {
      const p = m.params, st = p.responseStatusCode;
      const rec: any = { ms: Date.now() - t0, url: String(p.request.url).replace(/:\d+/, ":P"), stage: st === undefined && !p.responseErrorReason ? "request" : "response", status: st ?? null,
        location: header(p.responseHeaders, "location")?.replace(/:\d+/, ":P") ?? null };
      out.paused.push(rec);
      void (async () => {
        try {
          if (rec.stage === "request") return void (await c.send("Fetch.continueRequest", { requestId: p.requestId, ...(p.frameId === popup!.targetId ? { interceptResponse: true } : {}) }, popup!.sessionId));
          if (st >= 200 && st < 300) {
            const b = await c.send("Fetch.getResponseBody", { requestId: p.requestId }, popup!.sessionId);
            const body = Buffer.from(b.body, b.base64Encoded ? "base64" : "utf8");
            rec.bodyAtMs = Date.now() - t0;
            rec.body = body.equals(PDF) ? "pdf" : body.equals(BIN) ? "attachment" : body.toString("utf8").slice(0, 40);
          }
          await c.send("Fetch.continueRequest", { requestId: p.requestId }, popup!.sessionId);
        } catch (e) { out.errors.push(`paused: ${(e as Error).message}`); }
      })();
    }
  });
  try {
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    await c.send("Runtime.evaluate", { expression: `document.getElementById(${JSON.stringify(button)}).click()`, userGesture: true }, page.sessionId);
    await sleep(3000);
  } finally {
    off();
    await c.send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  }
  out.siteSaw = s.seen.slice(from).filter((x) => x.path !== "/favicon.ico" && !x.path.startsWith("/loop")).map((x) => ({ at: `${x.host}${x.path}`, referer: x.referer }));
  const targets = await ask("debugger.getTargets").catch(() => []);
  const own = popup ? (targets as any[]).find((t) => t.id === (popup as any).targetId) : undefined;
  out.tab = own ? await ask("tabs.get", [own.tabId]).then((t: any) => ({ url: String(t.url).replace(/:\d+/, ":P"), title: t.title, status: t.status }), (e: Error) => ({ error: e.message })) : null;
  if (popup) await c.send("Target.closeTarget", { targetId: (popup as any).targetId }).catch(() => {});
  return out;
}

/** Today's way for the time: a second request of the URL from the clicked tab (Network.loadNetworkResource). */
async function secondRequest(c: Cdp, page: { sessionId: string }, url: string) {
  const t0 = Date.now();
  const { frameTree } = await c.send("Page.getFrameTree", {}, page.sessionId);
  const { resource } = await c.send("Network.loadNetworkResource", { frameId: frameTree.frame.id, url, options: { disableCache: false, includeCredentials: true } }, page.sessionId);
  if (resource.stream) {
    for (;;) { const chunk = await c.send("IO.read", { handle: resource.stream }, page.sessionId); if (chunk.eof) break; }
    await c.send("IO.close", { handle: resource.stream }, page.sessionId).catch(() => {});
  }
  return Date.now() - t0;
}

const stat = (xs: number[]) => { const v = [...xs].sort((a, b) => a - b); return { n: v.length, median: v[Math.floor(v.length / 2)] ?? null, max: v.at(-1) ?? null }; };

export async function hopCheckCases(o: HopCheckContext): Promise<void> {
  const s = await site();
  const { A, B, C } = s;
  try {
    const c = await wsClient(o.WebSocket, o.url("hop-check"));
    try {
      await c.send("Target.setDiscoverTargets", { discover: true });
      const relayDl = join(o.run, "hop-check-relay-dl");
      mkdirSync(relayDl, { recursive: true });
      await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: relayDl, eventsEnabled: true });
      const page = await openPage(c, `${A}/opener`);
      await o.step(G, "relay: a client's Network.loadNetworkResource of a host off the scope's list is refused, and that host gets no request", async () => {
        const from = s.seen.length;
        const { frameTree } = await c.send("Page.getFrameTree", {}, page.sessionId);
        try { await c.send("Network.loadNetworkResource", { frameId: frameTree.frame.id, url: `${B}/report.pdf?lnr=1`, options: { disableCache: true, includeCredentials: true } }, page.sessionId); return { refused: null }; }
        catch (e) { return { refused: (e as Error).message, siteSaw: hostsOf(s.seen.slice(from)).filter((u) => u.startsWith("b.localhost")) }; }
      }, { want: (d) => /Not allowed: b\.localhost is not on the allowlist/.test(d.refused ?? "") && d.siteSaw.length === 0 });
      await o.step(G, "relay: a client's Fetch.continueRequest with a url off the scope's list is refused, and the paused request fails", async () => {
        const from = s.seen.length;
        const paused = new Promise<any>((r) => { const off = c.on((m) => { if (m.method === "Fetch.requestPaused" && m.sessionId === page.sessionId) { off(); r(m.params); } }); });
        await c.send("Fetch.enable", { patterns: [{ urlPattern: "*/paused*", requestStage: "Request" }] }, page.sessionId);
        try {
          const result = c.send("Runtime.evaluate", { expression: "fetch('/paused?x=1').then((r) => 'ok ' + r.status, (e) => 'error ' + e)", awaitPromise: true, returnByValue: true }, page.sessionId);
          const p = await paused;
          let refused: string | null = null;
          try { await c.send("Fetch.continueRequest", { requestId: p.requestId, url: `${B}/report.pdf?cr=1` }, page.sessionId); } catch (e) { refused = (e as Error).message; }
          return { refused, page: (await result).result.value, siteSaw: hostsOf(s.seen.slice(from)).filter((u) => !u.includes("/loop")) };
        } finally { await c.send("Fetch.disable", {}, page.sessionId).catch(() => {}); }
      }, { want: (d) => /Not allowed: b\.localhost is not on the allowlist/.test(d.refused ?? "") && /^error/.test(d.page) && d.siteSaw.length === 0 });
      await o.step(G, "relay: a client's Network.loadNetworkResource of a file: or a data: URL is refused", async () => {
        const { frameTree } = await c.send("Page.getFrameTree", {}, page.sessionId);
        const out: string[] = [];
        for (const url of ["file:///etc/hostname", "data:text/plain,x"]) {
          try { await c.send("Network.loadNetworkResource", { frameId: frameTree.frame.id, url, options: { disableCache: true, includeCredentials: false } }, page.sessionId); out.push("loaded"); }
          catch (e) { out.push((e as Error).message); }
        }
        return out;
      }, { want: (d) => /file: URLs \(Network\.loadNetworkResource\)/.test(d[0]) && /data: URLs \(Network\.loadNetworkResource\)/.test(d[1]) });
      await o.step(G, "a page's fetch with credentials through a 302 to another host of the list, with and without the exact-URL Response patterns", async () => {
        const go = (q: string) => c.send("Runtime.evaluate", { expression: `fetch("/hop-on?${q}", { credentials: "include" }).then((r) => "ok " + r.status + " " + r.url.replace(/:\\d+/, ":P"), (e) => "error " + e)`, awaitPromise: true, returnByValue: true }, page.sessionId).then((r) => r.result.value);
        const without = await go("plain=1");
        const paused: string[] = [];
        const off = c.on((m) => { if (m.method === "Fetch.requestPaused" && m.sessionId === page.sessionId) { paused.push(`${m.params.responseStatusCode} ${String(m.params.request.url).replace(/:\d+/, ":P")}`); void c.send("Fetch.continueRequest", { requestId: m.params.requestId }, page.sessionId).catch(() => {}); } });
        const first = `${A}/hop-on?patterns=1`, second = `${C}/report.pdf?via=on`;
        await c.send("Fetch.enable", { patterns: [first, second].map((u) => ({ urlPattern: u.replace(/[\\*?]/g, "\\$&"), requestStage: "Response" })) }, page.sessionId);
        try { return { without, with: await go("patterns=1"), paused }; } finally { off(); await c.send("Fetch.disable", {}, page.sessionId).catch(() => {}); }
      }, { want: (d) => /^ok 200/.test(d.without) && /^ok 200/.test(d.with) && d.paused.length === 2 });
      const own = (button: string) => () => ownResponse(c, page, button, s, o.ask);
      await o.step(G, "the new tab's own response: a PDF; its body, one request of the site, and the tab shows the PDF", own("pdf"), { ms: 30_000,
        want: (d) => d.attached.some((a: any) => a.opener && a.waiting) && d.paused.some((p: any) => p.body === "pdf") && d.siteSaw.length === 1 && d.tab?.url === `http://a.localhost:P/report.pdf` && d.tab?.status === "complete" });
      await o.step(G, "the new tab's own response: an attachment; the tab closes itself, and the relay reports no download of it to the client that holds it", own("attach"), { ms: 30_000,
        want: (d) => d.paused.some((p: any) => p.body === "attachment") && d.siteSaw.length === 1 && d.tab === null && d.downloads.length === 0 });
      await o.step(G, "the new tab's own response: an HTML page, and the tab shows it", own("html"), { ms: 30_000, want: (d) => d.paused.some((p: any) => String(p.body).startsWith("<!doctype html>")) && d.tab?.title === "a made-up page" });
      await o.step(G, "the new tab's own response: a 302 to another host of the list; one request per hop, the first with the opener's Referer", own("on"), { ms: 30_000,
        want: (d) => d.paused.some((p: any) => p.status === 302) && d.paused.some((p: any) => p.body === "pdf") && d.siteSaw.map((x: any) => x.at).join() === "a.localhost/hop-on,c.localhost/report.pdf?via=on" && d.siteSaw[0].referer === "http://a.localhost:P/opener" });
      await o.step(G, "the new tab's own response: a 302 off the list is seen at its response, and the receiver blocks the hop (no request to the host)", own("off"), { ms: 30_000,
        want: (d) => d.paused.some((p: any) => p.status === 302 && String(p.location).startsWith("http://b.localhost")) && !d.siteSaw.some((x: any) => x.at.startsWith("b.localhost")) });
      const times: { own: number[]; second: number[] } = { own: [], second: [] };
      for (let i = 0; i < 5; i++) {
        const r = await ownResponse(c, page, "pdf", s, o.ask);
        times.own.push(r.paused.find((p: any) => p.bodyAtMs)?.bodyAtMs ?? -1);
        times.second.push(await secondRequest(c, page, `${A}/report.pdf?t=${i}`));
      }
      await o.step(G, "the time to the new tab's body, ms from the click (5 PDFs), and today's second request alone", async () => times, { ms: 5_000, want: (d) => d.own.every((x: number) => x > 0) });
      await c.send("Target.closeTarget", { targetId: page.targetId }).catch(() => {});
    } finally { c.close(); }

    // agent-browser's own commands, with scope hop-check-cli (list hc) and the same hosts in its allowlist file.
    const state = join(o.run, "hop-check-state"), allow = join(o.run, "hop-check-allow.json"), dl = join(o.run, "hop-check-downloads");
    mkdirSync(state, { recursive: true });
    writeFileSync(allow, JSON.stringify({ allow: ["a.localhost", "c.localhost"] }));
    const cli = (...args: string[]) => new Promise<any>((resolve) => {
      o.tracked(execFile(process.execPath, [o.relayBin, ...args, "--cdp-url", o.url("hop-check-cli"), "--state-dir", state, "--allowlist", allow, "--json"], { encoding: "utf8", timeout: 60_000 }, (e, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: { message: e?.message ?? "no output" } }); }
      }));
    });
    const run = async (...args: string[]) => {
      const from = s.seen.length, ops = o.ops().length, t0 = Date.now();
      const r = await cli(...args);
      const ms = Date.now() - t0;
      const relayOps = o.ops().slice(ops).map((l) => l.replace(/^\S+ (req|res) \S+ /, "$1 ")).filter((l) => l.startsWith("req "));
      return { ...r, ms, siteSaw: s.seen.slice(from).filter((x) => !x.path.startsWith("/loop") && x.path !== "/favicon.ico").map((x) => ({ at: `${x.host}${x.path}`, mode: x.mode })),
        windows: relayOps.filter((l) => / windows\.(create|update)/.test(l)), fronts: relayOps.filter((l) => / windows\.update| tabs\.update| Page\.bringToFront| Target\.activateTarget/.test(l)) };
    };
    const loop = async () => { const r = await cli("eval", "opener", "document.body.dataset.loop"); return JSON.parse(r.value ?? "[]") as number[]; };
    await cli("open", `${A}/opener`, "--name", "opener");
    await sleep(1000);
    const before = await loop();
    await o.step(G, "fetch: a 302 to another host of the list passes", async () => {
      const r = await run("fetch", "opener", `${A}/hop-on?f=1`, join(o.run, "hop-check-fetch.pdf"));
      return { ...r, content: r.path ? readFileSync(r.path).equals(PDF) : null, loop: { before: stat(before), during: stat(await loop()) } };
    }, { ms: 60_000, want: (r) => r.ok === true && r.content === true && r.siteSaw.map((x: any) => x.at).join() === `a.localhost/hop-on?f=1,c.localhost/report.pdf?via=on` });
    await o.step(G, "fetch: a 302 off the list fails before Chrome follows it: not_allowed with that host, and the host gets no request", () => run("fetch", "opener", `${A}/hop-off?f=2`, join(o.run, "hop-check-fetch-off.pdf")),
      { ms: 60_000, want: (r) => r.ok === false && r.error?.code === "not_allowed" && new RegExp(`redirects to b\\.localhost, which is not on the allowlist`).test(r.error?.message ?? "") && !r.siteSaw.some((x: any) => x.at.startsWith("b.localhost")) });
    await o.step(G, "download: a 302 to another host of the list passes, as a navigation of a helper tab that takes no focus", async () => {
      const r = await run("download", "opener", `${A}/hop-on?d=1`, join(o.run, "hop-check-download.pdf"));
      return { ...r, content: r.path ? readFileSync(r.path).equals(PDF) : null };
    }, { ms: 60_000, want: (r) => r.ok === true && r.status === 200 && r.content === true && r.siteSaw.map((x: any) => `${x.at} ${x.mode}`).join() === `a.localhost/hop-on?d=1 navigate,c.localhost/report.pdf?via=on navigate`
      && r.fronts.length === 0 });
    await o.step(G, "download: a 302 off the list fails before Chrome follows it: not_allowed with that host, and the host gets no request", () => run("download", "opener", `${A}/hop-off?d=2`, join(o.run, "hop-check-download-off.pdf")),
      { ms: 60_000, want: (r) => r.ok === false && r.error?.code === "not_allowed" && /redirects to b\.localhost, which is not on the allowlist/.test(r.error?.message ?? "") && !r.siteSaw.some((x: any) => x.at.startsWith("b.localhost")) });
    await o.step(G, "download: the helper tabs are closed", async () => ({ tabs: (await cli("tabs")).tabs?.map((t: any) => t.url.replace(/:\d+/, ":P")) }),
      { want: (d) => Array.isArray(d.tabs) && d.tabs.length === 1 });
    const capture = async (button: string) => {
      const r = await run("click", "opener", `#${button}`, "--download", dl, "--timeout", "15000");
      return { ...r, content: r.download?.path ? (readFileSync(r.download.path).equals(PDF) ? "pdf" : readFileSync(r.download.path).equals(BIN) ? "attachment" : "other") : null };
    };
    // `tabs` lists a new tab only after its first commit, and such a tab never commits: Chrome's own list counts it.
    const tabCount = async () => ((await o.ask("debugger.getTargets").catch(() => [])) as any[]).filter((t) => t.type === "page").length;
    const closing = async (button: string) => {
      const before = await tabCount(), r = await capture(button);
      let after = await tabCount();
      for (let i = 0; i < 30 && after !== before; i++) { await sleep(100); after = await tabCount(); }
      return { ...r, tabs: { before, after } };
    };
    await o.step(G, "click --download: a PDF in a new tab comes from the tab's own response; the site gets one request", () => capture("pdf"),
      { ms: 60_000, want: (r) => r.ok === true && r.content === "pdf" && r.download?.url === `${A}/report.pdf` && r.siteSaw.filter((x: any) => x.at.startsWith("a.localhost/report.pdf")).length === 1 });
    await o.step(G, "click --download: a 302 to another host of the list", () => capture("on"),
      { ms: 60_000, want: (r) => r.ok === true && r.content === "pdf" && r.download?.url === `${C}/report.pdf?via=on` && r.siteSaw.map((x: any) => x.at).join() === "a.localhost/hop-on,c.localhost/report.pdf?via=on" });
    await o.step(G, "click --download: a 302 off the list is refused with that host, and the host gets no request", () => capture("off"),
      { ms: 60_000, want: (r) => r.ok === false && r.error?.code === "not_allowed" && /b\.localhost/.test(r.error?.message ?? "") && !r.siteSaw.some((x: any) => x.at.startsWith("b.localhost")) });
    await o.step(G, "click --download: an attachment in a new tab that closes itself; the site gets one request", () => closing("attach"),
      { ms: 60_000, want: (r) => r.ok === true && r.content === "attachment" && r.download?.suggestedFilename === "statement.bin" && r.download?.url === `${A}/attach`
        && r.siteSaw.map((x: any) => x.at).join() === "a.localhost/attach" && r.tabs.before > 0 && r.tabs.after === r.tabs.before });
    await o.step(G, "click --download: an attachment in a new tab that closes itself, through a 302 to another host of the list: one request per hop", () => closing("attach-on"),
      { ms: 60_000, want: (r) => r.ok === true && r.content === "attachment" && r.download?.url === `${C}/attach?via=on`
        && r.siteSaw.map((x: any) => x.at).join() === "a.localhost/attach-on,c.localhost/attach?via=on" && r.tabs.before > 0 && r.tabs.after === r.tabs.before });
    await o.step(G, "click --download: an attachment in a new tab through a 302 off the list is refused with that host, and the host gets no request", () => capture("attach-off"),
      { ms: 60_000, want: (r) => r.ok === false && r.error?.code === "not_allowed" && /b\.localhost/.test(r.error?.message ?? "") && !r.siteSaw.some((x: any) => x.at.startsWith("b.localhost")) });
    await o.step(G, "click --download: an HTML page in a new tab is no file", () => capture("html"),
      { ms: 60_000, want: (r) => r.ok === false && /shows an HTML page \(text\/html\), not a file/.test(r.error?.message ?? "") && r.siteSaw.filter((x: any) => x.at === "a.localhost/page").length === 1 });
    await cli("close", "opener").catch(() => {});
  } finally { s.close(); }
}
