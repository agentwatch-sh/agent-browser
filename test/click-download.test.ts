// The real CLI, a fake Chrome, and agent mode's real relay download emulation. No browser starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { AgentBrowser, Tab } from "../src/browser.ts";
import { commands } from "../src/commands.ts";
import { AgentBrowserError, NotAllowedError } from "../src/errors.ts";
import { withInputLock } from "../src/input.ts";
import { resolveOptions } from "../src/options.ts";
import { FakeChrome, type FakePage } from "./fake-chrome.ts";
import { backByChrome, harness, lineOf, until, type Harness } from "./fake-bridge.ts";
import { cli, consumer, flags, FIXTURE_HOST, fixtureServer, site } from "./helpers.ts";

const CONTENT = "date,value\n2026-11-08,42\n";

async function setup(agent = false) {
  const fx = await fixtureServer(FIXTURE_HOST), c = consumer([FIXTURE_HOST]);
  const chrome = await FakeChrome.start(site(fx.base));
  let h: Harness | undefined, end: (() => void) | undefined;
  if (agent) { h = await harness(); end = await backByChrome(h.fake, chrome, { popups: true }); await h.ready(lineOf([FIXTURE_HOST])); }
  const o = c.options(agent ? { cdpUrl: h!.url("download-test") } : { cdpUrl: chrome.cdpUrl });
  const opened = await commands.open(o, { url: fx.base, name: "export" });
  const page = chrome.pages.get(opened.tab.targetId)!;
  await commands.outline(o, { tab: "export" });
  // The clicked tab's id in the receiver: a later debugger call can name a new tab.
  const pageTabId = h?.fake.sent("debugger.sendCommand").at(-1)!.args[0].tabId;
  const args = agent ? ["--state-dir", c.stateDir, "--allowlist", c.allowlist, "--cdp-url", h!.url("download-test")] : flags(c, chrome.cdpUrl);
  let serial = 0;
  // The stand-in browser emits real CDP events. The relay must copy the file from Chrome's folder.
  // `follow`: the click requests `url`, and the events give the URL after every redirect, as Chrome does (fetchDownload).
  function download(url = fx.base + "/export.csv", state = "completed", immediate = true, dangerous = false, follow = false) {
    page.select("#b")[0].onclick = !follow ? () => start(url) : async () => {
      const { url: final, response } = await chrome.fetchDownload(url);
      await response.body?.cancel();
      start(final);
    };
    function start(url: string) {
      page.title = "download-started";
      const guid = `download-${++serial}`;
      const event = (method: string, params: object) => {
        if (h) {
          h.fake.emit("debugger.onEvent", { source: { tabId: pageTabId }, method: method.replace("Browser.", "Page."), params });
        } else (chrome as any).broadcast(method, params);
      };
      if (h) {
        const saved = join(c.dir, guid + ".chrome");
        writeFileSync(saved, CONTENT);
        h.fake.downloads.push({ id: serial, url, filename: saved, state: state === "completed" ? "complete" : "in_progress" });
      } else {
        const behavior = chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)?.params;
        if (behavior?.downloadPath) writeFileSync(join(behavior.downloadPath, guid), CONTENT);
      }
      event("Browser.downloadWillBegin", { guid, frameId: `F-${page.targetId}`, url, suggestedFilename: "report.csv" });
      if (h) h.fake.emit("downloads.onCreated", { item: { id: serial, url, state: "in_progress", danger: "safe" } });
      if (dangerous && h) h.fake.emit("downloads.onChanged", { delta: { id: serial, danger: { current: "file" } } });
      const progress = () => event("Browser.downloadProgress", { guid, state, totalBytes: CONTENT.length, receivedBytes: CONTENT.length });
      if (state !== "inProgress") { if (immediate) progress(); else setTimeout(progress, 30); }
    }
  }
  return { fx, c, chrome, page, h, o, args, download,
    run: (tail: string[], json = true) => cli(["click", "export", ...tail, ...args, ...(json ? ["--json"] : [])], { cwd: c.dir }),
    async close() { end?.(); await h?.close(); await chrome.close(); await fx.close(); c.remove(); },
  };
}

for (const agent of [false, true]) {
  const mode = agent ? "agent relay" : "the fake's stand-in endpoint";
  test(`${mode}: CLI click saves a download and reports path, suggested name, URL and bytes`, async () => {
    const f = await setup(agent);
    try {
      f.download();
      const r = await f.run(["#1", "--download", "downloads"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(r.json.download, { path: join(f.c.dir, "downloads/report.csv"), suggestedFilename: "report.csv", url: f.fx.base + "/export.csv", bytes: CONTENT.length });
      assert.equal(readFileSync(r.json.download.path, "utf8"), CONTENT);
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), ["report.csv"]);
      f.download("blob:" + f.fx.base + "/uuid");
      const text = await f.run(["--text", "Go", "--download", "downloads", "--timeout", "5000"], false);
      assert.equal(text.status, 0, text.stderr);
      assert.match(text.stdout, /report.*csv/);
      assert.ok(text.stdout.includes("blob:" + f.fx.base + "/uuid"));
      assert.ok(text.stdout.includes(`${CONTENT.length} bytes`));
      assert.equal(readdirSync(join(f.c.dir, "downloads")).length, 2, "a later download keeps the first file");
      f.download("data:text/csv,local-export");
      const data = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
      assert.equal(data.status, 0, data.stdout + data.stderr);
      assert.equal(data.json.download.url, "data:text/csv,local-export");
      assert.equal(readFileSync(data.json.download.path, "utf8"), CONTENT);
      if (agent) {
        assert.equal(f.chrome.calls.some((x) => x.method === "Browser.setDownloadBehavior"), false, "the relay emulates the browser method");
        assert.ok(f.h!.fake.sent("downloads.search").length, "the relay searched Chrome's downloads");
      } else assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default");
    } finally { await f.close(); }
  });

  test(`${mode}: CLI rejects an off-list HTTP download and removes its output`, async () => {
    const f = await setup(agent);
    try {
      const url = "https://elsewhere.invalid/private.csv?export=1";
      f.download(url);
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(r.json.error.code, "not_allowed", r.stdout + JSON.stringify(f.h?.logs));
      // Behind agent mode's endpoint (both modes since board ab-v16.9.3) the refusal names the host and the list's addition.
      assert.equal(r.json.error.message, "refusing download from elsewhere.invalid: URL is not on the allowlist. Ask the operator to add elsewhere.invalid to your browser list.");
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), [], "no refused file or staging folder remains");
      if (!agent) assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default", "restored after refusal");
    } finally { await f.close(); }
  });

  test(`${mode}: an off-list download whose host holds $& and $$ names that host as it is`, async () => {
    const f = await setup(agent);
    try {
      f.download("https://a$&b$$c.invalid/private.csv");
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(r.json.error.message, "refusing download from a$&b$$c.invalid: URL is not on the allowlist. Ask the operator to add a$&b$$c.invalid to your browser list.");
    } finally { await f.close(); }
  });

  test(`${mode}: CLI timeout bounds a download waiting for a person`, async () => {
    const f = await setup(agent);
    try {
      f.download(f.fx.base + "/waiting.exe", "inProgress");
      const start = Date.now();
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "2000"]);
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.match(r.json.error.message, /download.*timed out.*2000 ms/);
      assert.match(r.json.error.message, /dangerous|person/);
      assert.ok(Date.now() - start < 6000, "the caller's timeout applies before completion");
      assert.equal(f.page.title, "download-started", "the click starts the waiting download before its timeout");
      if (!agent) assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default", "restored after timeout");
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
    } finally { await f.close(); }
  });
}

test("capture checks the live page before changing download behavior or capturing or clearing a size override", async () => {
  const f = await setup();
  const b = await AgentBrowser.connect(f.o);
  try {
    const tab = await b.attach(f.page.targetId);
    await f.chrome.navigate(f.page, "https://elsewhere.invalid/");
    const from = f.chrome.calls.length;
    const dir = join(f.c.dir, "never-created");
    let acted = false;
    await assert.rejects(tab.expectDownload(async () => { acted = true; await tab.click("#b"); }, dir, 100), /not on the allowlist/);
    assert.equal(acted, false);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(f.chrome.calls.slice(from).filter((x) => /Browser.setDownloadBehavior|Page.captureScreenshot|Emulation.clearDeviceMetricsOverride|Input\./.test(x.method)), []);
  } finally { await b.disconnect(); await f.close(); }
});

test("CLI validates the download path and timeout before connecting; normal click keeps its result", async () => {
  const f = await setup();
  try {
    for (const tail of [["#b", "--download", ""], ["#b", "--timeout", "12"], ...["0", "-1", "NaN", "1.5", "Infinity"].map((t) => ["#b", "--download", "downloads", "--timeout", t])]) {
      const r = await f.run(tail);
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.equal(r.json.error.code, "usage");
    }
    const r = await f.run(["#b"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(Object.hasOwn(r.json, "download"), false);
  } finally { await f.close(); }
});

test("agent relay: Chrome's dangerous-file event fails clearly and never confirms the file", async () => {
  const f = await setup(true);
  try {
    f.download(f.fx.base + "/danger.exe", "inProgress", true, true);
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.json.error.message, /canceled.*dangerous|dangerous.*canceled/);
    assert.ok(f.h!.fake.sent("downloads.cancel").length);
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
    assert.equal(f.h!.fake.requests.some((x) => /acceptDanger/.test(x.op)), false);
  } finally { await f.close(); }
});

test("capture ignores another tab's browser download events", async () => {
  const f = await setup();
  try {
    f.download();
    const click = f.page.select("#b")[0].onclick!;
    f.page.select("#b")[0].onclick = (...args) => {
      (f.chrome as any).broadcast("Browser.downloadWillBegin", { guid: "foreign", frameId: "other-frame", suggestedFilename: "private.csv", url: "https://elsewhere.invalid/private.csv" });
      (f.chrome as any).broadcast("Browser.downloadProgress", { guid: "foreign", state: "completed" });
      return click(...args);
    };
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json.download.suggestedFilename, "report.csv");
    assert.equal(readFileSync(r.json.download.path, "utf8"), CONTENT);
  } finally { await f.close(); }
});

test("a click error restores download behavior and removes the capture folder", async () => {
  const f = await setup();
  try {
    const start = Date.now();
    const r = await f.run(["#missing", "--download", "downloads", "--timeout", "10000"]);
    assert.ok(Date.now() - start < 5000, "a failed click does not wait for a download that never starts");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.json.error.message, /no element matches/);
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
    assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default");
  } finally { await f.close(); }
});

test("capture rechecks the page after another chain releases the input lock", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), checked = Promise.withResolvers<void>();
  const holder = withInputLock(b.settings, async () => { entered.resolve(); await release.promise; });
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "after-lock");
    const original = tab.assertAllowed.bind(tab);
    tab.assertAllowed = async () => { await original(); checked.resolve(); };
    await entered.promise;
    let acted = false;
    const capture = tab.expectDownload(async () => { acted = true; await tab.click("#b"); }, dir, 150);
    void capture.catch(() => {});
    await checked.promise;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(existsSync(dir), false, "the capture waits for the other chain");
    await f.chrome.navigate(f.page, "https://elsewhere.invalid/");
    const from = f.chrome.calls.length;
    release.resolve(); await holder;
    await assert.rejects(capture, NotAllowedError);
    assert.equal(acted, false);
    assert.equal(existsSync(dir), false);
    assert.deepEqual(f.chrome.calls.slice(from).filter((x) => /Browser.setDownloadBehavior|Page.captureScreenshot|Emulation.clearDeviceMetricsOverride|Input\./.test(x.method)), []);
  } finally { release.resolve(); await holder; await b.disconnect(); await f.close(); }
});

test("an off-list page refuses capture before waiting for another chain's input lock", async () => {
  const f = await setup(), b = await AgentBrowser.connect({ ...f.o, inputTiming: { lockWaitMs: 250 } });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const holder = withInputLock(b.settings, async () => { entered.resolve(); await release.promise; });
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "before-lock");
    await entered.promise;
    await f.chrome.navigate(f.page, "https://elsewhere.invalid/");
    await assert.rejects(tab.expectDownload(() => tab.click("#b"), dir, 150), NotAllowedError);
    assert.equal(existsSync(dir), false);
    assert.equal(f.chrome.calls.some((x) => x.method === "Browser.setDownloadBehavior"), false);
  } finally { release.resolve(); await holder; await b.disconnect(); await f.close(); }
});

for (const agent of [false, true]) test(`${agent ? "agent relay" : "the fake's stand-in endpoint"}: capture refuses a blob URL with an off-list HTTP origin`, async () => {
  const f = await setup(agent);
  try {
    const url = "blob:https://elsewhere.invalid/private-export";
    f.download(url);
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.error.code, "not_allowed");
    assert.equal(r.json.error.message, "refusing download from elsewhere.invalid: blob origin is not on the allowlist. Ask the operator to add elsewhere.invalid to your browser list.");
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
  } finally { await f.close(); }
});

for (const agent of [false, true]) test(`${agent ? "agent relay" : "the fake's stand-in endpoint"}: capture refuses a malformed download URL as not_allowed and names it`, async () => {
  const f = await setup(agent);
  try {
    const url = "http://[malformed/export.csv";
    f.download(url);
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.error.code, "not_allowed", r.stdout);
    assert.equal(r.json.error.message, `refusing download from ${url}: not a valid URL`);
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), [], "no refused file or staging folder remains");
  } finally { await f.close(); }
});

for (const agent of [false, true]) test(`${agent ? "agent relay" : "the fake's stand-in endpoint"}: a download that an allowlisted URL redirects to an off-list host is refused by its URL after the redirect`, async () => {
  const f = await setup(agent);
  // One local server for two names (the fake Chrome sends each *.localhost name to 127.0.0.1): fixture.localhost is on
  // the list (at any port), and its /export redirects to elsewhere.localhost, which is off the list.
  const server = createServer((req, res) => {
    const port = (server.address() as { port: number }).port;
    if (req.url === "/export") { res.writeHead(302, { location: `http://elsewhere.localhost:${port}/private.csv` }); res.end(); return; }
    if (req.url === "/private.csv") { res.writeHead(200, { "content-type": "text/csv", "content-disposition": 'attachment; filename="private.csv"' }); res.end(CONTENT); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as { port: number }).port, url = `http://${FIXTURE_HOST}:${port}/export`;
    // The fake's stand-in endpoint: the fake Chrome's own download. The agent relay: the relay's download events (Page.downloadWillBegin).
    if (agent) f.download(url, "completed", true, false, true);
    else f.page.select("#b")[0].onclick = (page) => { void f.chrome.download(page, url, "private.csv"); };
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.error.code, "not_allowed", r.stdout);
    assert.equal(r.json.error.message, "refusing download from elsewhere.localhost: URL is not on the allowlist. Ask the operator to add elsewhere.localhost to your browser list.");
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), [], "no refused file or staging folder remains");
  } finally { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); await f.close(); }
});

// As in Chrome, a download that the capture cancels, or whose folder the capture removed, writes nothing and throws nothing.
test("fake Chrome: a download that gets Browser.cancelDownload before its body writes nothing", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  try {
    const dir = join(f.c.dir, "fake-cancel");
    mkdirSync(dir);
    await b.conn.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true });
    const result = await f.chrome.download(f.page, f.fx.base + "/file.bin", "file.bin", { beforeBody: (guid) => b.conn.send("Browser.cancelDownload", { guid }) });
    assert.equal(result, "canceled");
    assert.deepEqual(readdirSync(dir), [], "Chrome writes nothing for a canceled download");
  } finally { await b.disconnect(); await f.close(); }
});

test("fake Chrome: a download whose folder is gone before its body is canceled, not a throw", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  try {
    const dir = join(f.c.dir, "fake-gone");
    mkdirSync(dir);
    await b.conn.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true });
    const result = f.chrome.download(f.page, f.fx.base + "/file.bin", "file.bin", { beforeBody: () => rmSync(dir, { recursive: true }) });
    assert.equal(await result, "canceled");
    assert.equal(existsSync(dir), false);
  } finally { await b.disconnect(); await f.close(); }
});

test("the fake's stand-in endpoint: a refused capture's download whose body comes after the cleanup writes nothing and throws nothing", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "late-body"), cleaned = Promise.withResolvers<void>();
    const url = f.fx.base.replace(FIXTURE_HOST, "elsewhere.localhost") + "/file.bin"; // off the list; the fake Chrome reaches it
    let fake: Promise<string> | undefined;
    f.page.select("#b")[0].onclick = (page) => { fake = f.chrome.download(page, url, "file.bin", { beforeBody: () => cleaned.promise }); };
    await assert.rejects(tab.expectDownload(() => tab.click("#b"), dir, 5000), /refusing download from .*elsewhere\.localhost.*not on the allowlist/);
    // The capture canceled the download, restored the behavior and removed its staging folder. Now the body comes.
    assert.ok(f.chrome.calls.some((x) => x.method === "Browser.cancelDownload"));
    cleaned.resolve();
    assert.equal(await fake, "canceled");
    assert.deepEqual(readdirSync(dir), []);
  } finally { await b.disconnect(); await f.close(); }
});

test("the start URL check refuses an off-list download before it completes", async () => {
  const f = await setup();
  try {
    const url = "https://elsewhere.invalid/unfinished.csv";
    f.download(url, "inProgress");
    const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(r.json.error.code, "not_allowed");
    assert.equal(r.json.error.message, "refusing download from elsewhere.invalid: URL is not on the allowlist. Ask the operator to add elsewhere.invalid to your browser list.");
    assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default");
    assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
  } finally { await f.close(); }
});

test("a download that starts after the timeout is canceled and leaves no captured output", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "late-download");
    await assert.rejects(tab.expectDownload(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      const behavior = f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params;
      writeFileSync(join(behavior.downloadPath, "late-guid"), CONTENT);
      (f.chrome as any).broadcast("Browser.downloadWillBegin", { guid: "late-guid", frameId: `F-${f.page.targetId}`, url: f.fx.base + "/late.csv", suggestedFilename: "late.csv" });
      // Let the browser event reach the capture before the action returns.
      await new Promise((resolve) => setTimeout(resolve, 30));
    }, dir, 20), /download timed out/);
    assert.ok(f.chrome.calls.some((x) => x.method === "Browser.cancelDownload" && x.params.guid === "late-guid"));
    assert.deepEqual(readdirSync(dir), []);
    assert.equal(f.chrome.calls.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params.behavior, "default");
    await f.chrome.download(f.page, f.fx.base + "/file.bin", "after-restore.bin");
    assert.deepEqual(readdirSync(dir), [], "a download after restoration stays outside DIR");
  } finally { await b.disconnect(); await f.close(); }
});

test("a timeout says that an iframe's download and another tab's download events are ignored, and how to save a file of a new tab", async () => {
  const f = await setup(), b = await AgentBrowser.connect(f.o);
  try {
    const tab = await b.attach(f.page.targetId);
    for (const frameId of ["child-frame", "new-tab-main-frame"]) {
      const dir = join(f.c.dir, frameId);
      await assert.rejects(tab.expectDownload(async () => {
        (f.chrome as any).broadcast("Browser.downloadWillBegin", { guid: frameId, frameId, url: f.fx.base + "/export.csv", suggestedFilename: "ignored.csv" });
        (f.chrome as any).broadcast("Browser.downloadProgress", { guid: frameId, state: "completed" });
      }, dir, 30), new RegExp(`main frame counts.*new tab.*iframe is ignored.*\`agent-browser download ${tab.targetId.slice(0, 8)} URL PATH\` with the URL of that tab`));
      assert.deepEqual(readdirSync(dir), []);
    }
  } finally { await b.disconnect(); await f.close(); }
});

test("staging cleanup failure preserves the original click error and logs the folder, code and message", async (t) => {
  const f = await setup(), logs: string[] = [], b = await AgentBrowser.connect({ ...f.o, log: (line) => { logs.push(line); } });
  const original = fs.rmSync;
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "cleanup-error");
    t.mock.method(fs, "rmSync", (path: fs.PathLike, options?: fs.RmOptions) => {
      if (String(path).startsWith(dir + "/.download-")) throw Object.assign(new Error("late copy blocks cleanup"), { code: "EBUSY" });
      return original(path, options);
    });
    syncBuiltinESMExports();
    await assert.rejects(tab.expectDownload(async () => { throw new Error("original click error"); }, dir, 100), /original click error/);
    const [staging] = readdirSync(dir);
    assert.match(staging, /^\.download-/, "the staging folder stays when its cleanup fails");
    const line = logs.find((l) => l.includes("download staging folder"));
    assert.equal(line, `agent-browser: could not remove download staging folder ${join(dir, staging)}; it stays and can hold an unfinished or refused file: EBUSY: late copy blocks cleanup`);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); await b.disconnect(); await f.close(); }
});


const PDF = Buffer.from("%PDF-1.4\n% a made-up report\n%%EOF\n");

/** The files and pages that a click opens in a new tab; a *.localhost name reaches it. */
async function newTabServer() {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname, port = (server.address() as { port: number }).port;
    if (path === "/report.pdf" || path === "/export") { res.writeHead(200, { "content-type": "application/pdf" }); res.end(PDF); return; }
    if (path === "/named") { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'inline; filename="Q3 report.pdf"' }); res.end(PDF); return; }
    if (path === "/long") { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent("é".repeat(150))}.pdf` }); res.end(PDF); return; }
    if (path === "/viewer") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<!doctype html><title>viewer</title>"); return; }
    if (path === "/attached-html") { res.writeHead(200, { "content-type": "text/html", "content-disposition": 'attachment; filename="page.html"' }); res.end("<p>saved</p>"); return; }
    if (path === "/untyped") { res.writeHead(200); res.end(PDF); return; }
    if (path === "/redirect-off") { res.writeHead(302, { location: `http://elsewhere.localhost:${port}/report.pdf` }); res.end(); return; }
    if (path === "/redirect-on") { res.writeHead(302, { location: "/report.pdf?via=redirect" }); res.end(); return; }
    if (path === "/slow") { res.writeHead(200, { "content-type": "application/pdf" }); res.write("%PDF-1.4\n"); return; }
    if (path === "/late.pdf") { setTimeout(() => { res.writeHead(200, { "content-type": "application/pdf" }); res.end(PDF); }, 300); return; }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: (path: string, host = FIXTURE_HOST) => `http://${host}:${port}${path}`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** The URLs that agent-browser loaded in a helper tab of its own (the fake's new tabs have no response of their own to read). */
const helperLoads = (f: Awaited<ReturnType<typeof setup>>) => f.chrome.calls.filter((x) => x.method === "Page.navigate" && x.targetId !== f.page.targetId).map((x) => x.params.url as string);

async function libraryCapture(f: Awaited<ReturnType<typeof setup>>, onclick: (page: FakePage) => unknown, timeoutMs = 5000, beforeClose?: () => Promise<unknown>) {
  const b = await AgentBrowser.connect(f.o);
  const begins: string[] = [], created: string[] = [];
  const offs = [b.conn.on("Browser.downloadWillBegin", (p: any) => { begins.push(String(p.frameId)); }), b.conn.on("Target.targetCreated", (p: any) => { created.push(String(p.targetInfo?.targetId)); })];
  try {
    const tab = await b.attach(f.page.targetId), dir = join(f.c.dir, "library");
    f.page.select("#b")[0].onclick = (page) => onclick(page) as void | Promise<void>;
    const start = Date.now();
    const outcome = await tab.expectDownload(() => tab.click("#b"), dir, timeoutMs).then((download) => ({ download, error: undefined }), (error: Error) => ({ download: undefined, error }));
    if (beforeClose) { await beforeClose(); await new Promise((resolve) => setTimeout(resolve, 200)); }
    return { ...outcome, ms: Date.now() - start, dir, id: f.page.targetId.slice(0, 8), begins, created };
  } finally { for (const off of offs) off(); await b.disconnect(); }
}

async function shortWait<T>(fn: () => Promise<T>): Promise<T> {
  const before = Tab.newTabWaitMs;
  Tab.newTabWaitMs = 200;
  try { return await fn(); } finally { Tab.newTabWaitMs = before; }
}

for (const agent of [false, true]) {
  const mode = agent ? "agent relay" : "the fake's stand-in endpoint";

  test(`${mode}: a click that opens a PDF in a new tab whose response the capture cannot read saves it through a helper tab, and leaves the new tab open`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const url = srv.url("/report.pdf");
      let popup: FakePage | undefined;
      f.page.select("#b")[0].onclick = (page) => { popup = f.chrome.openFrom(page, url); };
      const start = Date.now();
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(Date.now() - start < 10_000, "the capture does not wait for its timeout");
      assert.deepEqual(r.json.download, { path: join(f.c.dir, "downloads/report.pdf"), suggestedFilename: "report.pdf", url, bytes: PDF.length });
      assert.ok(readFileSync(r.json.download.path).equals(PDF));
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), ["report.pdf"], "no staging folder remains");
      const load = f.chrome.calls.filter((x) => x.method === "Page.navigate" && x.targetId !== f.page.targetId);
      assert.deepEqual(load.map((x) => x.params.url), [url], "one load, in a helper tab");
      assert.ok(load[0].targetId !== popup!.targetId && !f.chrome.pages.has(load[0].targetId!), "the helper tab is closed again");
      assert.equal(f.chrome.calls.some((x) => x.method === "Network.loadNetworkResource"), false);
      assert.ok(f.chrome.pages.has(popup!.targetId), "the new tab stays open");
      if (!agent) {
        assert.deepEqual(f.chrome.callsFor(popup!.targetId), [], "nothing touches the new tab");
        assert.equal(f.chrome.calls.filter((x) => x.method === "Target.setDiscoverTargets").at(-1)!.params.discover, false, "discovery ends with the capture");
      }
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: a click on a target=_blank link to a PDF saves the PDF`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const link = f.page.select("#next")[0];
      link.setAttribute("href", srv.url("/report.pdf"));
      link.setAttribute("target", "_blank");
      const r = await f.run(["#next", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual([r.json.download.suggestedFilename, r.json.download.url], ["report.pdf", srv.url("/report.pdf")]);
      assert.ok(readFileSync(r.json.download.path).equals(PDF));
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: an HTML page in a new tab, then a download of the main frame 2 s later: the download is saved`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      f.download();
      const startDownload = f.page.select("#b")[0].onclick!;
      f.page.select("#b")[0].onclick = (page, el) => { f.chrome.openFrom(page, srv.url("/viewer")); setTimeout(() => void startDownload(page, el), 2000); };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json.download.suggestedFilename, "report.csv");
      assert.equal(readFileSync(r.json.download.path, "utf8"), CONTENT);
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), ["report.csv"]);
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: an HTML page in a new tab and no download: the capture fails after its wait, names both tabs, and says how to fetch the URL in the clicked tab`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const url = srv.url("/viewer");
      let popup: FakePage | undefined;
      f.page.select("#b")[0].onclick = (page) => { popup = f.chrome.openFrom(page, url); };
      const start = Date.now();
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "30000"]);
      const ms = Date.now() - start;
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.ok(ms >= Tab.newTabWaitMs && ms < 25_000, `the capture waits for a main-frame download, and not for its timeout: ${ms} ms`);
      const id = popup!.targetId.slice(0, 8), clicked = f.page.targetId.slice(0, 8);
      assert.equal(r.json.error.code, "error");
      assert.equal(r.json.error.message, `the click opened a new tab ${id} at ${url}, and that tab shows an HTML page (text/html), not a file: no download started, and the new tab stays open; to fetch that URL in the clicked tab, run \`agent-browser download ${clicked} ${url} PATH\``);
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), []);
      assert.ok(f.chrome.pages.has(popup!.targetId), "the new tab stays open");
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: a download of the main frame still wins over a file in a new tab`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      f.download();
      const startDownload = f.page.select("#b")[0].onclick!;
      f.page.select("#b")[0].onclick = (page, el) => { f.chrome.openFrom(page, srv.url("/report.pdf")); return startDownload(page, el); };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "5000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json.download.suggestedFilename, "report.csv");
      assert.equal(readFileSync(r.json.download.path, "utf8"), CONTENT);
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), ["report.csv"]);
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: a new tab whose committed URL is off the list is refused, also when the link it opened was on the list, and that URL is never fetched`, () => shortWait(async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const link = srv.url("/redirect-off");
      const r = await libraryCapture(f, async (page) => {
        const { url, response } = await f.chrome.fetchDownload(link);
        await response.body?.cancel();
        f.chrome.openFrom(page, link, false, url);
      });
      assert.ok(r.error instanceof NotAllowedError, String(r.error));
      assert.equal(r.error.message, "refusing download from elsewhere.localhost: the click opened it in a new tab, and that URL is not on the allowlist. Ask the operator to add elsewhere.localhost to your browser list.");
      assert.deepEqual(helperLoads(f), []);
      assert.deepEqual(readdirSync(r.dir), []);
    } finally { await srv.close(); await f.close(); }
  }));

  test(`${mode}: a new tab through a redirect: the capture fetches and reports the committed URL, never the redirect's first hop`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const committed = srv.url("/report.pdf?via=redirect");
      f.page.select("#b")[0].onclick = (page) => { f.chrome.openFrom(page, srv.url("/redirect-on"), false, committed); };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json.download.url, committed);
      assert.deepEqual(helperLoads(f), [committed]);
    } finally { await srv.close(); await f.close(); }
  });

  if (!agent) test(`${mode}: a click whose new tab becomes a download and closes itself: the capture saves it, as a download of the main frame`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const url = srv.url("/report.pdf");
      let popup: FakePage | undefined;
      f.page.select("#b")[0].onclick = (page) => { popup = f.chrome.openDownload(page, url, "statement.pdf").popup; };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(r.json.download, { path: join(f.c.dir, "downloads/statement.pdf"), suggestedFilename: "statement.pdf", url, bytes: PDF.length });
      assert.ok(readFileSync(r.json.download.path).equals(PDF));
      assert.deepEqual(readdirSync(join(f.c.dir, "downloads")), ["statement.pdf"]);
      await until(() => !f.chrome.pages.has(popup!.targetId), "the new tab to close itself");
    } finally { await srv.close(); await f.close(); }
  });

  if (agent) test(`${mode}: a click whose new tab becomes a download and closes itself, with no hold (its eager attach failed): the relay reports no download of that tab, and the timeout says so`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const url = srv.url("/late.pdf");
      let popup: FakePage | undefined;
      const r = await libraryCapture(f, (page) => {
        f.chrome.failOnce.set("Target.attachToTarget", "Cannot access contents of the page.");
        popup = f.chrome.openDownload(page, url, "statement.pdf").popup;
      }, 3000, () => until(() => f.h!.fake.downloads.some((d) => d.url === url), "the receiver's report of Chrome's download of the new tab"));
      assert.match(String(r.error?.message), /^download timed out after 3000 ms; .*behind agent mode's endpoint a new tab whose navigation becomes a download is saved only from that tab's own response, when the eager attach held the tab;/);
      assert.ok(r.created.includes(popup!.targetId), "the relay gave the capture the new tab that the receiver could not hold");
      assert.ok(f.h!.fake.downloads.some((d) => d.url === url), "the receiver reported Chrome's download of the new tab");
      assert.deepEqual(r.begins, [], "the relay reports no download of the new tab");
      await until(() => !f.chrome.pages.has(popup!.targetId), "the new tab to close itself");
      assert.deepEqual(readdirSync(r.dir), []);
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: a download that starts in a new tab of another opener is not taken`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const other = f.chrome.openFrom(f.page, srv.url("/viewer"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      let popup: FakePage | undefined;
      const r = await libraryCapture(f, () => { popup = f.chrome.openDownload(other, srv.url("/report.pdf"), "other.pdf").popup; }, 3000, agent ? () => until(() => f.h!.fake.downloads.some((d) => d.url === srv.url("/report.pdf")), "the receiver's report of Chrome's download of the new tab") : undefined);
      assert.match(String(r.error?.message), /^download timed out after 3000 ms/);
      if (agent) {
        assert.ok(f.h!.fake.downloads.some((d) => d.url === srv.url("/report.pdf")), "the receiver reported Chrome's download of the new tab");
        assert.deepEqual(r.begins, [], "the relay reports no download of the new tab");
      } else assert.deepEqual(r.begins, [popup!.targetId], "Chrome reports the download of the new tab, and the capture does not take it");
      assert.deepEqual(readdirSync(r.dir), []);
    } finally { await srv.close(); await f.close(); }
  });

  if (agent) test(`${mode}: a new tab whose blocked first request the receiver retried: the capture takes the retry's committed URL, not the error page's URL`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      f.h!.fake.popupErrorPage = "reload pending";
      const committed = srv.url("/report.pdf?via=redirect");
      f.page.select("#b")[0].onclick = (page) => { f.chrome.openFrom(page, srv.url("/redirect-on"), false, committed); };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json.download.url, committed);
      assert.deepEqual(helperLoads(f), [committed]);
    } finally { await srv.close(); await f.close(); }
  });

  if (agent) test(`${mode}: a new tab at the error page of its blocked first request with no reload pending: the capture takes the URL before the redirects (a stated limit)`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      f.h!.fake.popupErrorPage = "no reload";
      const first = srv.url("/redirect-on");
      f.page.select("#b")[0].onclick = (page) => { f.chrome.openFrom(page, first, false, srv.url("/report.pdf?via=redirect")); };
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "20000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.json.download.url, first);
      assert.deepEqual(helperLoads(f), [first]);
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: an HTML page in a new tab, then a main-frame download that never finishes: the timeout error is the download's, with the approval hint`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    let poll: ReturnType<typeof setInterval> | undefined;
    try {
      f.download(f.fx.base + "/waiting.exe", "inProgress");
      const startDownload = f.page.select("#b")[0].onclick!, viewer = srv.url("/viewer");
      const r = await libraryCapture(f, (page) => {
        f.chrome.openFrom(page, viewer);
        poll = setInterval(() => {
          if (!helperLoads(f).includes(viewer)) return;
          clearInterval(poll);
          setTimeout(() => void startDownload(page, f.page.select("#b")[0]), 300);
        }, 20);
      }, 6000);
      assert.match(String(r.error?.message), /^download timed out after 6000 ms; .*Chrome may be waiting for a person to approve a dangerous file/);
      assert.equal(f.page.title, "download-started");
    } finally { clearInterval(poll); await srv.close(); await f.close(); }
  });

  test(`${mode}: a new tab that the capture cannot save names the tabs: a URL that is not http(s), no media type, a failed fetch`, () => shortWait(async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const cases: [string, (id: string, clicked: string, url: string) => string][] = [
        [`blob:${srv.url("/b10c")}`, (id) => `the click opened a new tab ${id} at a URL whose scheme is blob:, which agent-browser does not fetch (only http and https): no download started, and the new tab stays open`],
        [srv.url("/untyped"), (id, clicked, url) => `the click opened a new tab ${id} at ${url}, and the response to that URL names no media type, so agent-browser cannot tell a file from a page: no download started, and the new tab stays open; to fetch that URL in the clicked tab, run \`agent-browser download ${clicked} ${url} PATH\``],
        [srv.url("/gone"), (id, clicked, url) => `the click opened a new tab ${id} at ${url}, and the capture's fetch of that URL failed (download ${url}: HTTP 404): no download started, and the new tab stays open; to fetch that URL in the clicked tab, run \`agent-browser download ${clicked} ${url} PATH\``],
      ];
      for (const [url, text] of cases) {
        let popup: FakePage | undefined;
        const r = await libraryCapture(f, (page) => { popup = f.chrome.openFrom(page, url); }, 15_000);
        assert.ok(r.error instanceof AgentBrowserError && r.error.code === "error", String(r.error));
        assert.equal(r.error.message, text(popup!.targetId.slice(0, 8), r.id, url));
        assert.ok(r.ms < 10_000, `the capture ends after its short wait, not at its timeout: ${r.ms} ms`);
        assert.deepEqual(readdirSync(r.dir), []);
      }
    } finally { await srv.close(); await f.close(); }
  }));

  test(`${mode}: an HTML response that Content-Disposition makes an attachment is a file`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const r = await libraryCapture(f, (page) => { f.chrome.openFrom(page, srv.url("/attached-html")); });
      assert.equal(r.error, undefined);
      assert.deepEqual([r.download!.suggestedFilename, readFileSync(r.download!.path, "utf8")], ["page.html", "<p>saved</p>"]);
    } finally { await srv.close(); await f.close(); }
  });

  test(`${mode}: the capture's timeout covers the fetch of a new tab's URL, and leaves no file`, async () => {
    const f = await setup(agent), srv = await newTabServer();
    try {
      const r = await libraryCapture(f, (page) => { f.chrome.openFrom(page, srv.url("/slow")); }, 5000);
      assert.ok(r.error, "the capture fails");
      assert.ok(helperLoads(f).includes(srv.url("/slow")), "the load of the new tab's URL started");
      assert.match(r.error.message, /timed out after 5000 ms|before the capture's timeout/);
      assert.ok(r.ms < 7000, `the capture ends at its timeout: ${r.ms} ms`);
      assert.deepEqual(readdirSync(r.dir), []);
    } finally { await srv.close(); await f.close(); }
  });
}

test("the fake's stand-in endpoint: a download of the main frame that starts after the new tab's file is saved is canceled", async () => {
  const f = await setup(), srv = await newTabServer();
  try {
    const r = await libraryCapture(f, async (page) => {
      f.chrome.openFrom(page, srv.url("/report.pdf"));
      await new Promise((resolve) => setTimeout(resolve, 500));
      (f.chrome as any).broadcast("Browser.downloadWillBegin", { guid: "late-main", frameId: `F-${page.targetId}`, url: f.fx.base + "/export.csv", suggestedFilename: "late.csv" });
    });
    assert.equal(r.error, undefined);
    assert.equal(r.download!.suggestedFilename, "report.pdf");
    assert.ok(f.chrome.calls.some((x) => x.method === "Browser.cancelDownload" && x.params.guid === "late-main"), "the later download is canceled");
  } finally { await srv.close(); await f.close(); }
});

test("the fake's stand-in endpoint: a new tab's file takes its URL from a later change, and its name from Content-Disposition or its type, at most 200 bytes", async () => {
  const f = await setup(), srv = await newTabServer();
  try {
    const long = `${"é".repeat(98)}.pdf`;
    for (const [path, name] of [["/named", "Q3 report.pdf"], ["/export?format=pdf", "export.pdf"], ["/report.pdf", "report-2.pdf"], ["/report.pdf", "report-3.pdf"], ["/long", long]]) {
      const url = srv.url(path);
      f.page.select("#b")[0].onclick = (page) => { const popup = f.chrome.openFrom(page, "about:blank"); setTimeout(() => f.chrome.navigate(popup, url), 30); };
      if (name === "report-2.pdf") writeFileSync(join(f.c.dir, "downloads/report.pdf"), "an earlier file");
      const r = await f.run(["#b", "--download", "downloads", "--timeout", "10000"]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual([r.json.download.path, r.json.download.suggestedFilename, r.json.download.url], [join(f.c.dir, "downloads", name), name.replace(/-\d\.pdf$/, ".pdf"), url]);
      assert.ok(readFileSync(r.json.download.path).equals(PDF));
    }
    assert.equal(Buffer.byteLength(long), 200);
    assert.equal(readFileSync(join(f.c.dir, "downloads/report.pdf"), "utf8"), "an earlier file", "a later file keeps an existing one");
  } finally { await srv.close(); await f.close(); }
});

test("the fake's stand-in endpoint: a capture that ends while it fetches a new tab's URL starts no wait after its end", async (t) => {
  const f = await setup(), srv = await newTabServer(), b = await AgentBrowser.connect(f.o);
  const before = Tab.newTabWaitMs, original = globalThis.setTimeout, waits: number[] = [];
  Tab.newTabWaitMs = 1234;
  t.mock.method(globalThis, "setTimeout", ((fn: () => void, ms?: number) => { waits.push(ms ?? 0); return original(fn, ms); }) as typeof setTimeout);
  try {
    const tab = await b.attach(f.page.targetId);
    f.page.select("#b")[0].onclick = (page) => { f.chrome.openFrom(page, srv.url("/slow")); };
    await assert.rejects(tab.expectDownload(async () => {
      await tab.click("#b");
      for (let i = 0; i < 100 && !helperLoads(f).length; i++) await new Promise((resolve) => original(resolve, 20));
      throw new Error("the action failed");
    }, join(f.c.dir, "ended"), 5000), /the action failed/);
    assert.ok(helperLoads(f).length, "the load of the new tab's URL ran");
    assert.equal(waits.includes(1234), false);
  } finally { t.mock.restoreAll(); Tab.newTabWaitMs = before; await b.disconnect(); await srv.close(); await f.close(); }
});

test("the fake's stand-in endpoint: the close of a new tab's stream stays inside the capture's timeout", async () => {
  const f = await setup(), srv = await newTabServer();
  try {
    f.chrome.delays.set("IO.read", 4000);
    f.chrome.delays.set("IO.close", 4000);
    const r = await libraryCapture(f, (page) => { f.chrome.openFrom(page, srv.url("/report.pdf")); }, 3000);
    assert.ok(f.chrome.calls.some((x) => x.method === "IO.close"), "the fetch got its stream");
    assert.match(String(r.error?.message), /timed out after 3000 ms|before the capture's timeout/);
    assert.ok(r.ms < 4300, `the capture ends near its timeout: ${r.ms} ms`);
    assert.deepEqual(readdirSync(r.dir), []);
  } finally { await srv.close(); await f.close(); }
});
