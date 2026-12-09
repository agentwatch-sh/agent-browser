// C13, "The job's download from the network" (C11, a job's download), on a real Chromium (/usr/bin/chromium, headless,
// a new profile) with a real private window: a test extension opens it with windows.create and incognito true, as the
// receiver opens a job window. In a private window Chrome asks where to save each download; headless cancels that
// question, so a download that reached Chrome ends interrupted with USER_CANCELED (the control). The job's capture takes
// its files at its hold: they land in the job's folder, and Chrome makes no download of them and keeps no item. The
// pages are made-up fixtures of a local server; Chrome maps every other host to NOTFOUND.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { chromeArgs, launchChrome, type Launched } from "../src/page-fetch-cli.ts";
import { MORE, PDF_TYPES, SAVE_PDF } from "../src/service/jobs/linkedin.ts";
import { cdpPages, type CdpEvent, type JobCdp, type Target } from "../src/service/jobs/page.ts";
import { LIMITS } from "../src/service/jobs/vocab.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM) ? false : `no ${CHROMIUM}` };
const SITE = "files.private.localhost";
const PDF = Buffer.from("%PDF-1.4\n% made-up test data\n%%EOF\n");
const CSV = Buffer.from("item,amount\nmade-up,1\n");
const EXPORT_CSV: Target = { names: ["Export CSV"], where: "menu" };

const item = (label: string, href: string) => `<div role=menuitem style="padding:4px" onclick="location.href='${href}'">${label}</div>`;
// "More" shows a new menu element at each press (as a site renders it anew), so a menu appears after the job's last press.
const CARD = `<!doctype html><meta charset=utf-8><title>A made-up profile</title><main><section><h1>Example Person</h1>`
  + `<button aria-label="More actions" onclick="const m = document.getElementById('menu'); const n = m.cloneNode(true); n.hidden = false; m.replaceWith(n)">More</button>`
  + `<div id=menu role=menu hidden>${item("Save to PDF", "/pdf/ok")}${item("Export CSV", "/bill.csv")}</div></section></main>`;

const EXT_SW = `globalThis.openPrivate = () => chrome.windows.create({ url: "about:blank", incognito: true, state: "minimized" }).then((w) => ({ id: w.id, incognito: w.incognito }), (e) => ({ error: String(e && e.message) }));
globalThis.items = () => chrome.downloads.search({}).then((a) => a.map((i) => ({ url: i.url, incognito: i.incognito, state: i.state, error: i.error || null, hasName: !!i.filename })));`;

let server: Server, port = 0, launched: Launched, base: string, jobCdp: JobCdp;
const events: CdpEvent[] = [];
let sw: string, privateTab: string;

async function evaluate(sessionId: string, expression: string): Promise<any> {
  return (await launched.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId))?.result?.value;
}

before(async () => {
  if (needsChromium.skip) return;
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/in/card") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end(CARD); return; }
    if (path === "/pdf/ok" || path === "/plain") {
      res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Made-up.pdf"', "content-length": String(PDF.length) });
      res.end(PDF);
      return;
    }
    // A bill's CSV with no Content-Disposition: Chrome saves text/csv (Blink's unsupported text types).
    if (path === "/bill.csv") { res.writeHead(200, { "content-type": "text/csv", "content-length": String(CSV.length) }); res.end(CSV); return; }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  base = tempDir("tjobs-hold-private-");
  const ext = join(base, "ext");
  mkdirSync(ext);
  writeFileSync(join(ext, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "made-up private window opener", version: "1.0", incognito: "spanning", permissions: ["downloads"], background: { service_worker: "sw.js" } }));
  writeFileSync(join(ext, "sw.js"), EXT_SW);
  const profile = join(base, "profile");
  mkdirSync(join(profile, "Default"), { recursive: true });
  // The service's own download keys (they do not reach a private window: C11, a job's download).
  writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: join(base, "chrome-downloads"), prompt_for_download: false, directory_upgrade: true } }));
  const args = [...chromeArgs({ profile, hosts: [SITE] }).filter((a) => a !== "--disable-extensions"), "--enable-unsafe-extension-debugging"];
  launched = await launchChrome({ chrome: CHROMIUM, args, home: profile, log: () => {} });
  const fns = new Set<(m: CdpEvent) => void>();
  launched.cdp.listen((m) => { events.push(m); for (const f of [...fns]) f(m); });
  jobCdp = { send: (method, params = {}, sessionId) => launched.cdp.send(method, params, sessionId), listen: (f) => { fns.add(f); return () => { fns.delete(f); }; } };
  let loaded: any = null;
  for (const p of [{ enableInIncognito: true }, {}]) {
    loaded = await launched.cdp.send("Extensions.loadUnpacked", { path: ext, ...p }).catch(() => null);
    if (loaded) break;
  }
  assert.ok(typeof loaded?.id === "string", "the test extension loaded");
  let target: { targetId: string } | undefined;
  for (let i = 0; i < 50 && !target; i++) {
    await new Promise((r) => setTimeout(r, 100));
    target = ((await launched.cdp.send("Target.getTargets")).targetInfos as any[]).find((t) => t.type === "service_worker" && String(t.url).includes(loaded.id));
  }
  sw = (await launched.cdp.send("Target.attachToTarget", { targetId: target!.targetId, flatten: true })).sessionId;
  const pages = async () => new Set(((await launched.cdp.send("Target.getTargets")).targetInfos as any[]).filter((t) => t.type === "page").map((t) => t.targetId as string));
  const was = await pages();
  const win = await evaluate(sw, "openPrivate()");
  assert.equal(win?.incognito, true, `a private window: ${JSON.stringify(win)}`);
  for (let i = 0; i < 50 && !privateTab; i++) {
    await new Promise((r) => setTimeout(r, 100));
    privateTab = [...(await pages())].find((t) => !was.has(t)) as string;
  }
  assert.ok(privateTab, "the private window's tab");
});
after(async () => {
  await launched?.close();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  if (base) rmSync(base, { recursive: true, force: true });
});

test("in a real private window Chrome asks where to save a download that reaches it (the control: headless cancels the question), while the job's capture takes a PDF and a CSV at its hold: each lands in the job's folder under the response's name, and Chrome makes no download of them and keeps no item", needsChromium, async () => {
  // The control: a download of the private tab with no hold reaches Chrome's own download rule.
  const control = (await launched.cdp.send("Target.attachToTarget", { targetId: privateTab, flatten: true })).sessionId as string;
  await launched.cdp.send("Page.enable", {}, control);
  await launched.cdp.send("Page.navigate", { url: `http://${SITE}:${port}/plain` }, control);
  let items: any[] = [];
  for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    items = await evaluate(sw, "items()");
    if (items.some((x) => x.state === "interrupted")) break;
  }
  assert.deepEqual(items.map((x) => [new URL(x.url).pathname, x.incognito, x.state, x.error, x.hasName]), [["/plain", true, "interrupted", "USER_CANCELED", false]],
    "Chrome asked where to save it (no name yet), and headless cancelled the question");
  await launched.cdp.send("Target.detachFromTarget", { sessionId: control });

  const dir = join(base, "job-folder");
  mkdirSync(dir, { mode: 0o700 });
  const lines: string[] = [];
  let notHeld = 0, landed: string[] = [];
  const from = events.length;
  const tab = await cdpPages(jobCdp, { sites: [SITE], folder: () => dir, target: privateTab }).open(`http://${SITE}:${port}/in/card`,
    { signal: new AbortController().signal, log: (l) => lines.push(l), notHeld: () => { notHeld++; } });
  try {
    const press = async (menuItem: Target, types?: readonly string[]) => {
      for (let i = 0; i < 50 && (await tab.read([MORE])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await tab.click(MORE), null);
      for (let i = 0; i < 50 && (await tab.read([menuItem])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      return tab.clickForFile(menuItem, { waitMs: 5_000, maxBytes: LIMITS.result_bytes, ...(types ? { types } : {}) });
    };
    const pdf = await press(SAVE_PDF, PDF_TYPES);
    assert.ok("file" in pdf && pdf.file.equals(PDF), JSON.stringify(pdf));
    const csv = await press(EXPORT_CSV);
    assert.ok("file" in csv && csv.file.equals(CSV), JSON.stringify(csv));
    landed = readdirSync(dir).sort();
    assert.deepEqual(landed.map((n) => readFileSync(join(dir, n)).length), [PDF.length, CSV.length]);
  } finally { await tab.close(); }
  assert.deepEqual(landed, ["Made-up.pdf", "bill.csv"], "each file in the job's folder under the response's name");
  assert.equal(existsSync(dir), false, "the job's folder goes at the tab's close");
  const chromeDownloads = events.slice(from).filter((m) => m.method === "Page.downloadWillBegin" || m.method === "Browser.downloadWillBegin");
  assert.deepEqual(chromeDownloads, [], "Chrome began no download of the job's files");
  items = await evaluate(sw, "items()");
  assert.deepEqual(items.map((x) => new URL(x.url).pathname), ["/plain"], "Chrome keeps no item of the job's files: only the control's");
  assert.deepEqual([notHeld, lines], [0, []]);
});
