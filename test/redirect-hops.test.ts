// Each redirect hop of a request that agent-browser makes outside a tab's own navigation is checked against the allowlist
// (README, Redirect hops): `fetch`, `download` (a helper tab of agent-browser's own) and the file of a click's new tab
// (that tab's own response). The real CLI and library, a fake Chrome, and agent mode's real relay; *.localhost names reach
// the test's own server. No browser starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AgentBrowser, Tab } from "../src/browser.ts";
import { commands } from "../src/commands.ts";
import { AgentBrowserError, NotAllowedError } from "../src/errors.ts";
import { FakeChrome, type FakePage } from "./fake-chrome.ts";
import { backByChrome, harness, lineOf, type Harness } from "./fake-bridge.ts";
import { cli, consumer, FIXTURE_HOST, fixtureServer, site } from "./helpers.ts";

const PDF = Buffer.from("%PDF-1.4\n% a made-up report\n%%EOF\n");
const BIN = Buffer.from("made-up attachment\n".repeat(8));
const ON = "other.localhost", OFF = "elsewhere.localhost";

async function hopServer() {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0], u = new URL(req.url ?? "/", "http://x"), port = (server.address() as { port: number }).port;
    seen.push(`${host}${u.pathname}${u.search}`);
    const go = (to: string) => { res.writeHead(302, { location: to }); res.end(); };
    if (u.pathname === "/hop-on") return go(`http://${ON}:${port}/report.pdf?via=on`);
    if (u.pathname === "/hop-same") return go("/report.pdf?via=same");
    if (u.pathname === "/hop-off") return go(`http://${OFF}:${port}/report.pdf?via=off`);
    if (u.pathname === "/hop-then-off") return go("/hop-off");
    if (u.pathname === "/attach-on") return go(`http://${ON}:${port}/attach?via=on`);
    if (u.pathname === "/attach-off") return go(`http://${OFF}:${port}/attach?via=off`);
    if (u.pathname === "/report.pdf") { res.writeHead(200, { "content-type": "application/pdf" }); return res.end(PDF); }
    if (u.pathname === "/attach") { res.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="statement.bin"' }); return res.end(BIN); }
    if (u.pathname === "/page") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end("<!doctype html><title>page</title>"); }
    if (u.pathname === "/own") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("the page's own"); }
    if (u.pathname === "/missing") { res.writeHead(404); return res.end(); }
    if (u.pathname === "/slow") { res.writeHead(200, { "content-type": "application/pdf" }); res.write("%PDF-1.4\n"); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    seen, url: (path: string, host = FIXTURE_HOST) => `http://${host}:${port}${path}`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** A consumer whose list has FIXTURE_HOST and ON; `agent`: behind the real relay (one window per page unless `windowPerPage` is false). */
async function setup(o: { agent?: boolean; platform?: NodeJS.Platform; windowPerPage?: boolean } = {}) {
  const fx = await fixtureServer(FIXTURE_HOST), c = consumer([FIXTURE_HOST, ON]), srv = await hopServer();
  const chrome = await FakeChrome.start(site(fx.base));
  chrome.backgroundTabs = true;
  let h: Harness | undefined, end: (() => void) | undefined;
  if (o.agent) {
    h = await harness({ windowPerPage: o.windowPerPage ?? true });
    end = await backByChrome(h.fake, chrome, { popups: true });
    await h.ready(lineOf([FIXTURE_HOST, ON]));
  }
  const cdpUrl = h ? h.url("hops") : chrome.cdpUrl;
  const opts = c.options({ cdpUrl, ...(o.platform ? { platform: o.platform } : {}) });
  const opened = await commands.open(opts, { url: fx.base, name: "page" });
  const page = chrome.pages.get(opened.tab.targetId)!;
  const tabsAtStart = chrome.calls.filter((x) => x.method === "Target.createTarget").length;
  return {
    fx, c, srv, chrome, h, opts, page, tabsAtStart,
    run: (args: string[]) => cli([...args, "--state-dir", c.stateDir, "--allowlist", c.allowlist, "--cdp-url", cdpUrl, "--json"], { cwd: c.dir }),
    async close() { end?.(); await h?.close(); await chrome.close(); await srv.close(); await fx.close(); c.remove(); },
  };
}

const offSeen = (seen: string[]) => seen.filter((s) => s.startsWith(OFF));
const helperTabs = (f: Awaited<ReturnType<typeof setup>>) => f.chrome.calls.filter((x) => x.method === "Target.createTarget").slice(f.tabsAtStart);

for (const agent of [false, true]) {
  const mode = agent ? "agent relay" : "the fake's stand-in endpoint";

  test(`${mode}: fetch refuses a redirect hop off the list with its host, before the request to that host`, async () => {
    const f = await setup({ agent });
    try {
      for (const path of ["/hop-off", "/hop-then-off"]) {
        const r = await f.run(["fetch", "page", f.srv.url(path), "out.pdf"]);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.equal(r.json.error.code, "not_allowed");
        assert.equal(r.json.error.message, `refusing fetch from ${f.srv.url(path)}: it redirects to ${OFF}, which is not on the allowlist. Ask the operator to add ${OFF} to your browser list.`);
        assert.equal(existsSync(join(f.c.dir, "out.pdf")), false);
      }
      assert.deepEqual(offSeen(f.srv.seen), [], "the off-list host gets no request");
    } finally { await f.close(); }
  });

  test(`${mode}: fetch follows a hop on the list; only its own chain pauses, and the page's own request goes on unpaused`, async () => {
    const f = await setup({ agent });
    try {
      // The page's own request, while the fetch waits at its first hop.
      let own: Promise<Response> | undefined;
      const before = f.chrome.pauses.length;
      f.chrome.delays.set("Fetch.continueRequest", 50);
      const watch = setInterval(() => { if (!own && f.chrome.pauses.length > before) own = f.page.fetch(f.srv.url("/own")); }, 5);
      for (const [path, host] of [["/hop-on", ON], ["/hop-same", FIXTURE_HOST]] as const) {
        const r = await f.run(["fetch", "page", f.srv.url(path), `${host}.pdf`]);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.ok(readFileSync(join(f.c.dir, `${host}.pdf`)).equals(PDF));
      }
      clearInterval(watch);
      assert.equal(await (await own!).text(), "the page's own");
      assert.deepEqual(f.chrome.pauses.slice(before).map((p) => [p.stage, p.resourceType, p.url, p.status]), [
        ["Response", "Fetch", f.srv.url("/hop-on"), 302], ["Response", "Fetch", f.srv.url("/report.pdf?via=on", ON), 200],
        ["Response", "Fetch", f.srv.url("/hop-same"), 302], ["Response", "Fetch", f.srv.url("/report.pdf?via=same"), 200],
      ]);
    } finally { await f.close(); }
  });

  test(`${mode}: download refuses a redirect hop off the list with its host, and loads nothing in the site's tab`, async () => {
    const f = await setup({ agent });
    try {
      for (const path of ["/hop-off", "/hop-then-off"]) {
        const r = await f.run(["download", "page", f.srv.url(path), "out.pdf"]);
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.equal(r.json.error.code, "not_allowed");
        assert.equal(r.json.error.message, `refusing download from ${f.srv.url(path)}: it redirects to ${OFF}, which is not on the allowlist. Ask the operator to add ${OFF} to your browser list.`);
        assert.deepEqual(readdirSync(f.c.dir).filter((n) => n.startsWith("out.pdf")), [], "no file and no part");
      }
      assert.deepEqual(offSeen(f.srv.seen), []);
      assert.equal(f.chrome.calls.some((x) => x.method === "Network.loadNetworkResource"), false);
      assert.equal(f.page.url, f.fx.base, "the site's tab stays where it was");
    } finally { await f.close(); }
  });

  test(`${mode}: download follows a hop on the list in a helper tab: the final body, no commit, and the helper tab closes`, async () => {
    const f = await setup({ agent });
    try {
      const r = await f.run(["download", "page", f.srv.url("/hop-on"), "out.pdf"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual([r.json.bytes, r.json.status], [PDF.length, 200]);
      assert.ok(readFileSync(join(f.c.dir, "out.pdf")).equals(PDF));
      assert.deepEqual(f.srv.seen, ["fixture.localhost/hop-on", `${ON}/report.pdf?via=on`]);
      assert.equal(helperTabs(f).length, 1);
      assert.deepEqual([...f.chrome.pages.values()].map((p) => p.url), [f.fx.base], "the helper tab committed nothing and is closed");
      const failed = f.chrome.calls.filter((x) => x.method === "Fetch.failRequest").map((x) => x.params.errorReason);
      assert.deepEqual(failed, ["Aborted"], "the final response's request fails once its body is read");
      const missing = await f.run(["download", "page", f.srv.url("/missing"), "missing.pdf"]);
      assert.equal(missing.status, 1);
      assert.equal(missing.json.error.message, `download ${f.srv.url("/missing")}: HTTP 404`);
    } finally { await f.close(); }
  });
}

test("the Mac's way: the helper tab is an inactive tab in the named tab's window; no window opens and nothing takes the focus", async () => {
  for (const agent of [false, true]) {
    const f = await setup({ agent, platform: "darwin", windowPerPage: false });
    try {
      const b = await AgentBrowser.connect(f.opts);
      try {
        const tab = await b.attach(f.page.targetId);
        let helper: FakePage | undefined;
        f.chrome.onCreateTarget = (p) => { helper = p; };
        const activations = f.chrome.windowActivations.length;
        const r = await tab.download(f.srv.url("/report.pdf"), join(f.c.dir, "mac.pdf"));
        assert.deepEqual(r, { bytes: PDF.length, status: 200 });
        assert.ok(helper, "a helper tab");
        assert.equal(helper!.windowId, f.page.windowId, "in the named tab's window");
        assert.equal(helper!.background, true, "inactive");
        assert.equal(f.chrome.windowActivations.length, activations, "no window takes the focus");
        assert.equal(f.chrome.calls.some((x) => x.method === "Target.createTarget" && x.params.newWindow === true), false, "no new window");
        assert.equal(f.chrome.calls.some((x) => (x.method === "Target.activateTarget" || x.method === "Page.bringToFront") && x.targetId === helper!.targetId), false);
        if (agent) assert.equal(f.h!.fake.sent("windows.create").length, 0, "the relay's tabs.create, not windows.create");
        assert.equal(f.chrome.pages.has(helper!.targetId), false, "closed");
      } finally { await b.disconnect(); }
    } finally { await f.close(); }
  }
});

test("the Mac's way: a helper tab that Chrome opens in another window is closed again and the download refused; with no window of the tab, no tab opens", async () => {
  const f = await setup({ platform: "darwin" });
  try {
    const b = await AgentBrowser.connect(f.opts);
    try {
      const tab = await b.attach(f.page.targetId);
      const id = f.page.targetId.slice(0, 8);
      f.chrome.currentWindow = f.page.windowId + 7;
      let helper: FakePage | undefined;
      f.chrome.onCreateTarget = (p) => { helper = p; };
      await assert.rejects(tab.download(f.srv.url("/report.pdf"), join(f.c.dir, "x.pdf")), (e: Error) => e instanceof AgentBrowserError
        && e.message === `Chrome opened the helper tab outside the window of tab ${id}, so agent-browser closed it: agent-browser loads a download in an inactive helper tab in the window of tab ${id}, and it never opens a window for it`);
      assert.equal(f.chrome.pages.has(helper!.targetId), false, "the helper tab is closed");
      assert.deepEqual(f.srv.seen, [], "the site gets no request");
      const tabs = f.chrome.calls.filter((x) => x.method === "Target.createTarget").length;
      f.chrome.failOnce.set("Browser.getWindowForTarget", "Browser window not found");
      await assert.rejects(tab.download(f.srv.url("/report.pdf"), join(f.c.dir, "y.pdf")), (e: Error) =>
        e.message === `the download needs a window of tab ${id}, and Chrome gives none: agent-browser loads a download in an inactive helper tab in the window of tab ${id}, and it never opens a window for it`);
      assert.equal(f.chrome.calls.filter((x) => x.method === "Target.createTarget").length, tabs, "no tab opens");
    } finally { await b.disconnect(); }
  } finally { await f.close(); }
});

test("the Mac's way behind the relay: the helper tab opens in the window of the tab that the connection attached last; a download of an earlier tab in another window is refused, with no new window", async () => {
  const f = await setup({ agent: true, platform: "darwin", windowPerPage: false });
  try {
    f.chrome.currentWindow = 2;
    const second = await commands.open(f.opts, { url: f.fx.base, name: "second" });
    f.chrome.currentWindow = 1;
    const b = await AgentBrowser.connect(f.opts);
    try {
      const first = await b.attach(f.page.targetId), last = await b.attach(second.tab.targetId);
      assert.deepEqual([f.page.windowId, f.chrome.pages.get(last.targetId)!.windowId], [1, 2]);
      const activations = f.chrome.windowActivations.length, tabs = helperTabs(f).length;
      assert.deepEqual(await last.download(f.srv.url("/report.pdf"), join(f.c.dir, "last.pdf")), { bytes: PDF.length, status: 200 });
      const id = f.page.targetId.slice(0, 8);
      await assert.rejects(first.download(f.srv.url("/report.pdf"), join(f.c.dir, "first.pdf")), (e: Error) =>
        e.message === `Chrome opened the helper tab outside the window of tab ${id}, so agent-browser closed it: agent-browser loads a download in an inactive helper tab in the window of tab ${id}, and it never opens a window for it`);
      const helpers = helperTabs(f).slice(tabs);
      assert.deepEqual(helpers.map((x) => x.params.windowId), [2, 2], "both in the window of the tab attached last");
      assert.equal(f.chrome.windowActivations.length, activations, "nothing takes the focus");
      assert.equal(f.chrome.calls.some((x) => x.method === "Target.createTarget" && x.params.newWindow === true), false, "no new window");
      assert.equal(f.srv.seen.length, 1, "the refused download sends no request");
    } finally { await b.disconnect(); }
  } finally { await f.close(); }
});

for (const agent of [false, true]) {
  const mode = agent ? "agent relay" : "the fake's stand-in endpoint";

  test(`${mode}: a download that gets no body ends at its limit, and leaves no helper tab and no file part`, async () => {
    const f = await setup({ agent });
    const before = Tab.transferLimitMs;
    Tab.transferLimitMs = 600;
    try {
      const b = await AgentBrowser.connect(f.opts);
      try {
        const tab = await b.attach(f.page.targetId), start = Date.now();
        await assert.rejects(tab.download(f.srv.url("/slow"), join(f.c.dir, "slow.pdf")), (e: Error) => e.message === `download ${f.srv.url("/slow")}: no answer before its limit of 0.6 s`);
        assert.ok(Date.now() - start < 3000, `the limit holds: ${Date.now() - start} ms`);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.deepEqual([...f.chrome.pages.values()].map((p) => p.url), [f.fx.base], "the helper tab is closed");
        assert.deepEqual(readdirSync(f.c.dir).filter((n) => n.startsWith("slow.pdf")), []);
        // A helper tab that Chrome opens only after the limit is closed when it comes.
        f.chrome.delays.set("Target.createTarget", 1200);
        await assert.rejects(tab.download(f.srv.url("/report.pdf"), join(f.c.dir, "late.pdf")), /no answer before its limit of 0\.6 s/);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        f.chrome.delays.delete("Target.createTarget");
        assert.ok(helperTabs(f).length >= 2, "the late tab came");
        assert.deepEqual([...f.chrome.pages.values()].map((p) => p.url), [f.fx.base], "the late helper tab is closed too");
      } finally { await b.disconnect(); }
    } finally { Tab.transferLimitMs = before; await f.close(); }
  });
}

/** A capture of a click that opens `path` in a new tab, through the fake network (FakeChrome.networkPopups). */
async function ownResponse(f: Awaited<ReturnType<typeof setup>>, path: string, timeoutMs = 8000) {
  f.chrome.networkPopups = true;
  let popup: FakePage | undefined;
  f.page.select("#b")[0].onclick = (page) => { popup = f.chrome.openFrom(page, f.srv.url(path)); };
  const from = f.srv.seen.length, pauses = f.chrome.pauses.length;
  const b = await AgentBrowser.connect(f.opts);
  const begins: string[] = [];
  const off = b.conn.on("Browser.downloadWillBegin", (p: any) => { begins.push(String(p.frameId)); });
  try {
    const tab = await b.attach(f.page.targetId);
    const dir = join(f.c.dir, `own-${pauses}`);
    const r = await tab.expectDownload(() => tab.click("#b"), dir, timeoutMs).then((download) => ({ download, error: undefined }), (error: Error) => ({ download: undefined, error }));
    for (let i = 0; i < 50 && popup && popup.url === "about:blank" && f.chrome.pages.has(popup.targetId); i++) await new Promise((resolve) => setTimeout(resolve, 20));
    return { ...r, popup: popup!, seen: f.srv.seen.slice(from), pauses: f.chrome.pauses.slice(pauses), dir, begins };
  } finally { off(); await b.disconnect(); }
}

for (const agent of [false, true]) {
  const mode = agent ? "agent relay" : "the fake's stand-in endpoint";

  test(`${mode}: a click's new tab: the capture takes the body of the tab's own response, and the tab goes on to show it`, async () => {
    const f = await setup({ agent });
    try {
      const r = await ownResponse(f, "/report.pdf");
      assert.equal(r.error, undefined, String(r.error));
      assert.deepEqual(r.download, { path: join(r.dir, "report.pdf"), suggestedFilename: "report.pdf", url: f.srv.url("/report.pdf"), bytes: PDF.length });
      assert.ok(readFileSync(r.download!.path).equals(PDF));
      assert.deepEqual(r.seen, ["fixture.localhost/report.pdf"], "one request: the tab's own");
      assert.deepEqual(r.pauses.map((p) => [p.stage, p.resourceType, p.url]), [["Request", "Document", f.srv.url("/report.pdf")], ["Response", "Document", f.srv.url("/report.pdf")]]);
      assert.equal(r.popup.url, f.srv.url("/report.pdf"), "the new tab commits its response");
      assert.equal(helperTabs(f).length, 0, "no helper tab");
      assert.equal(f.chrome.calls.some((x) => x.method === "Network.loadNetworkResource"), false);
      if (!agent) assert.deepEqual(f.chrome.autoSessions.filter((id) => f.chrome.attached(id)), [], "each other tab that the auto-attach brought went again");
      else assert.equal(f.chrome.autoSessions.length, 0);
      const attached = await ownResponse(f, "/attach");
      assert.equal(attached.error, undefined, String(attached.error));
      assert.equal(attached.download!.suggestedFilename, "statement.bin");
      assert.ok(readFileSync(attached.download!.path).equals(BIN));
    } finally { await f.close(); }
  });

  test(`${mode}: a click's new tab: a hop on the list is the tab's own; a hop off the list is refused with its host`, async () => {
    const f = await setup({ agent });
    try {
      const on = await ownResponse(f, "/hop-on");
      assert.equal(on.error, undefined, String(on.error));
      assert.equal(on.download!.url, f.srv.url("/report.pdf?via=on", ON));
      assert.deepEqual(on.seen, ["fixture.localhost/hop-on", `${ON}/report.pdf?via=on`]);
      const off = await ownResponse(f, "/hop-off", 3000);
      assert.deepEqual(offSeen(off.seen), [], "the off-list host gets no request");
      assert.ok(off.error instanceof NotAllowedError, String(off.error));
      assert.equal(off.error.message, `refusing download from ${OFF}: the click opened it in a new tab, and that URL is not on the allowlist. Ask the operator to add ${OFF} to your browser list.`);
      assert.equal(off.download, undefined);
      assert.deepEqual(readdirSync(off.dir), []);
    } finally { await f.close(); }
  });

  test(`${mode}: a click's new tab whose navigation becomes a download (an attachment) and that closes itself: the capture saves the file with one request per hop on the list; a hop off the list is refused with its host`, async () => {
    const f = await setup({ agent });
    try {
      for (const [path, url, seen] of [["/attach", f.srv.url("/attach"), ["fixture.localhost/attach"]], ["/attach-on", f.srv.url("/attach?via=on", ON), ["fixture.localhost/attach-on", `${ON}/attach?via=on`]]] as const) {
        const r = await ownResponse(f, path);
        assert.equal(r.error, undefined, String(r.error));
        assert.deepEqual(r.download, { path: join(r.dir, "statement.bin"), suggestedFilename: "statement.bin", url, bytes: BIN.length });
        assert.ok(readFileSync(r.download!.path).equals(BIN));
        assert.deepEqual(r.seen, seen, "one request per hop: the tab's own");
        assert.equal(f.chrome.pages.has(r.popup.targetId), false, "the new tab closed itself");
        assert.equal(helperTabs(f).length, 0, "no helper tab");
        assert.deepEqual(r.begins, agent ? [] : [r.popup.targetId]);
        assert.deepEqual(readdirSync(r.dir), ["statement.bin"]);
      }
      const off = await ownResponse(f, "/attach-off", 3000);
      assert.ok(off.error instanceof NotAllowedError, String(off.error));
      assert.equal(off.error.message, `refusing download from ${OFF}: the click opened it in a new tab, and that URL is not on the allowlist. Ask the operator to add ${OFF} to your browser list.`);
      assert.deepEqual(offSeen(off.seen), [], "the off-list host gets no request");
      assert.deepEqual(off.begins, []);
      assert.deepEqual(readdirSync(off.dir), []);
    } finally { await f.close(); }
  });

  test(`${mode}: a click's new tab with an HTML page is no file; the tab shows the page`, async () => {
    const f = await setup({ agent });
    try {
      const before = Tab.newTabWaitMs;
      Tab.newTabWaitMs = 200;
      try {
        const r = await ownResponse(f, "/page", 5000);
        assert.ok(r.error instanceof AgentBrowserError, String(r.error));
        assert.match(r.error.message, /that tab shows an HTML page \(text\/html\), not a file/);
        assert.deepEqual(r.seen, ["fixture.localhost/page"]);
        assert.equal(r.popup.url, f.srv.url("/page"));
      } finally { Tab.newTabWaitMs = before; }
    } finally { await f.close(); }
  });
}
