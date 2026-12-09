// C11, the job page's new windows on the Mac (the job window design, section 12): the page script and its binding. The
// messages are checked on their own; then one real headless Chromium (/usr/bin/chromium, a temp profile, stopped in a
// finally) runs the script in a page of a local server, with each case of C11's list driven by real CDP input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { JOB_PAGE_TEXT, jobBindingName, jobPageMessage, jobPageScript } from "../src/relay/job-page-script.ts";

test("the binding's name is 16 random letters, and the script names it only as given", () => {
  const a = jobBindingName(), b = jobBindingName();
  assert.match(a, /^[a-z]{16}$/);
  assert.notEqual(a, b);
  const src = jobPageScript(a);
  assert.ok(src.includes(JSON.stringify(a)));
  assert.doesNotMatch(src, /agentwatch|agent-browser|binding/i, "no name of the service in the page");
});

test("jobPageMessage takes only C11's messages: open, nav, close and unsupported, each with its id", () => {
  assert.deepEqual(jobPageMessage('{"t":"open","id":1,"url":"https://a.example/x"}'), { t: "open", id: 1, url: "https://a.example/x" });
  assert.deepEqual(jobPageMessage('{"t":"open","id":2}'), { t: "open", id: 2 });
  assert.deepEqual(jobPageMessage('{"t":"nav","id":2,"url":"https://a.example/y"}'), { t: "nav", id: 2, url: "https://a.example/y" });
  assert.deepEqual(jobPageMessage('{"t":"close","id":2}'), { t: "close", id: 2 });
  assert.deepEqual(jobPageMessage('{"t":"unsupported","id":3,"what":"document"}'), { t: "unsupported", id: 3, what: "document" });
  for (const bad of ["", "null", "[]", '{"t":"open"}', '{"t":"open","id":0}', '{"t":"open","id":1.5}', '{"t":"nav","id":1}', '{"t":"nav","id":1,"url":5}',
    '{"t":"x","id":1}', '{"t":"unsupported","id":1}', '{"t":"open","id":1,"url":"a","more":1}', "{".repeat(3)]) assert.equal(jobPageMessage(bad), null, bad);
  assert.equal(jobPageMessage(`{"t":"open","id":1,"url":"https://a.example/${"x".repeat(9000)}"}`), null, "a URL of at most 8192 characters");
  assert.match(JOB_PAGE_TEXT.reached("jobs/linkedin.profile-pdf"), /^relay: a page of scope jobs\/linkedin\.profile-pdf opened a window that reached Chrome on the Mac$/);
});

// ------------------------------------------------------------------ one real Chromium

const CHROMIUM = "/usr/bin/chromium";

const PAGE = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}</body></html>`;
const PAGES: Record<string, string> = {
  "/": PAGE(`
    <a id="blank" href="/file?a=1" target="_blank" style="display:block;width:200px;height:20px">blank</a>
    <a id="self" href="/second" target="_self" style="display:block;width:200px;height:20px">self</a>
    <a id="cancel" href="/file?c=1" target="_blank" style="display:block;width:200px;height:20px">cancel</a>
    <form id="get" action="/file" method="get" target="_blank"><input name="q" value="pdf 1"><button id="getb" style="width:200px;height:20px">get</button></form>
    <form id="post" action="/file" method="post" target="_blank"><input name="q" value="1"><button id="postb" style="width:200px;height:20px">post</button></form>
    <button id="openurl" style="display:block;width:200px;height:20px">openurl</button>
    <button id="openblank" style="display:block;width:200px;height:20px">openblank</button>
    <button id="focus" style="display:block;width:200px;height:20px">focus</button>
    <script>
      window.results = {};
      document.getElementById("cancel").addEventListener("click", (e) => e.preventDefault());
      document.getElementById("openurl").addEventListener("click", () => { const w = window.open("/file?u=1"); window.results.openurl = w === null ? "null" : typeof w; });
      document.getElementById("openblank").addEventListener("click", () => {
        const w = window.open("");
        window.results.blankClosed = w.closed;
        fetch("/where").then((r) => r.text()).then((u) => { w.location = u; window.results.blankDone = true; });
      });
      document.getElementById("focus").addEventListener("click", () => { window.results.focus = String(window.focus()); });
    </script>`),
  "/second": PAGE(`<p id="two">two</p>`),
};

type Cdp = { send(method: string, params?: object, sessionId?: string): Promise<any>; events: any[]; close(): void };

async function connect(url: string): Promise<Cdp> {
  const ws = new WebSocket(url, { perMessageDeflate: false });
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  let next = 1;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const events: any[] = [];
  ws.on("message", (data) => {
    const m = JSON.parse(String(data));
    if (typeof m.id === "number") {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result);
    } else events.push(m);
  });
  return {
    send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    }),
    events,
    close: () => ws.close(),
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await wait(25);
  }
}

test("one real Chromium: the script keeps the page's new windows from Chrome and sends C11's messages; window.focus and requestFullscreen do nothing; the replaced functions read as native", { skip: !existsSync(CHROMIUM) && "no /usr/bin/chromium" }, async () => {
  const profile = mkdtempSync(join(tmpdir(), "ab-jps-"));
  let server: Server | null = null, chrome: ChildProcess | null = null, cdp: Cdp | null = null;
  try {
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/where") { res.writeHead(200, { "content-type": "text/plain" }); res.end(`http://127.0.0.1:${(server!.address() as any).port}/file?late=1`); return; }
      if (path === "/file") { res.writeHead(200, { "content-type": "text/plain" }); res.end("file"); return; }
      const page = PAGES[path];
      res.writeHead(page ? 200 : 404, { "content-type": "text/html" });
      res.end(page ?? "");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const origin = `http://127.0.0.1:${(server.address() as any).port}`;
    chrome = spawn(CHROMIUM, [`--user-data-dir=${profile}`, "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
      "--disable-gpu", "--password-store=basic", "about:blank"], { stdio: "ignore" });
    const port = await until(() => { try { return readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n"); } catch { return null; } }, 20000);
    cdp = await connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const pagesNow = () => cdp!.events.filter((e) => e.method === "Target.targetCreated" && e.params.targetInfo.type === "page").length;
    // As the relay does: the client's Page.enable first, then Runtime.enable, the binding and the script. Measured here
    // (Chromium of this box): with no Runtime.enable Chrome sends no Runtime.bindingCalled.
    await cdp.send("Page.enable", {}, s);
    const name = jobBindingName();
    await cdp.send("Runtime.enable", {}, s);
    await cdp.send("Runtime.addBinding", { name }, s);
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: jobPageScript(name), runImmediately: true }, s);
    const messages = () => cdp!.events.filter((e) => e.method === "Runtime.bindingCalled" && e.params.name === name && e.sessionId === s).map((e) => JSON.parse(e.params.payload));
    const evaluate = async (expression: string) => (await cdp!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s)).result.value;
    const nav = async (url: string) => {
      const loaded = cdp!.events.filter((e) => e.method === "Page.loadEventFired").length;
      await cdp!.send("Page.navigate", { url }, s);
      await until(() => cdp!.events.filter((e) => e.method === "Page.loadEventFired").length > loaded);
    };
    const click = async (id: string) => {
      const r = await evaluate(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp!.send("Input.dispatchMouseEvent", { type, x: r[0], y: r[1], button: "left", clickCount: 1 }, s);
      await wait(300);
    };
    await nav(origin + "/");
    const pages = pagesNow();
    const seen = () => messages().length;

    // The binding's global name is gone; the replaced functions read as native.
    assert.equal(await evaluate(`typeof window[${JSON.stringify(name)}]`), "undefined", "the binding's name is deleted");
    assert.deepEqual(await evaluate(`[Function.prototype.toString.call(window.open), window.open.name, window.open.length, String(window.focus), Function.prototype.toString.call(Function.prototype.toString), Function.prototype.toString.call(Element.prototype.requestFullscreen)]`),
      ["function open() { [native code] }", "open", 0, "function focus() { [native code] }", "function toString() { [native code] }", "function requestFullscreen() { [native code] }"]);

    // window.open with a URL: one open with the resolved URL, a placeholder, no new window.
    await click("openurl");
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 1, url: origin + "/file?u=1" }]);
    assert.equal(await evaluate("window.results.openurl"), "object", "a placeholder, never null");
    // window.open("") then a location after a fetch: open with no URL, then nav.
    const before = seen();
    await click("openblank");
    await until(() => messages().length >= before + 2);
    assert.deepEqual(messages().slice(before), [{ t: "open", id: 2 }, { t: "nav", id: 2, url: origin + "/file?late=1" }]);
    assert.deepEqual(await evaluate("[window.results.blankClosed, window.results.blankDone]"), [false, true]);
    // A link with target _blank, and a GET form with target _blank.
    await click("blank");
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 3, url: origin + "/file?a=1" }]);
    await click("getb");
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 4, url: origin + "/file?q=pdf+1" }]);
    // A POST form with target _blank: unsupported, nothing opens.
    await click("postb");
    assert.deepEqual(messages().slice(-1), [{ t: "unsupported", id: 5, what: "form post" }]);
    // A link whose own handler cancels the click opens nothing and sends nothing.
    const n = seen();
    await click("cancel");
    assert.equal(seen(), n, "a cancelled click sends nothing");
    // window.focus does nothing; requestFullscreen rejects with a TypeError.
    await click("focus");
    assert.equal(await evaluate("window.results.focus"), "undefined");
    assert.equal(await evaluate("document.body.requestFullscreen().then(() => 'ok', (e) => e.constructor.name)"), "TypeError");
    // Each other use of a placeholder: unsupported, and a TypeError.
    assert.equal(await evaluate("(() => { const w = window.open('/file?d=1'); try { w.document; return 'no'; } catch (e) { return e.constructor.name; } })()"), "TypeError");
    assert.deepEqual(messages().slice(-2), [{ t: "open", id: 6, url: origin + "/file?d=1" }, { t: "unsupported", id: 6, what: "document" }]);
    // The placeholder's opener and close: opener reads null and takes a value; close sends close once.
    assert.deepEqual(await evaluate("(() => { const w = window.open(''); w.opener = null; const o = w.opener; w.close(); w.close(); return [o, w.closed]; })()"), [null, true]);
    assert.deepEqual(messages().slice(-2), [{ t: "open", id: 7 }, { t: "close", id: 7 }]);
    // noopener: null, as Chrome gives, and the open still goes.
    assert.equal(await evaluate("window.open('/file?n=1', '_blank', 'noopener')"), null);
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 8, url: origin + "/file?n=1" }]);
    assert.equal(pagesNow(), pages, "no new window or tab of Chrome");
    // A link with target _self goes to Chrome as before, and the next document has the script again.
    const m = seen();
    await click("self");
    await until(() => cdp!.events.filter((e) => e.method === "Page.frameNavigated" && e.sessionId === s && String(e.params.frame.url).endsWith("/second")).length > 0);
    assert.equal(seen(), m, "a _self link sends nothing");
    await until(() => cdp!.events.some((e) => e.method === "Page.loadEventFired" && e.sessionId === s));
    await wait(200);
    assert.deepEqual(await evaluate(`[Function.prototype.toString.call(window.open), typeof window[${JSON.stringify(name)}]]`), ["function open() { [native code] }", "undefined"]);
    assert.equal(await evaluate("typeof window.open('/file?z=1')"), "object");
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 1, url: origin + "/file?z=1" }], "a new document counts from 1");
    assert.equal(pagesNow(), pages, "still no new window");
  } finally {
    cdp?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGTERM");
      await new Promise<void>((r) => { const t = setTimeout(() => { chrome!.kill("SIGKILL"); r(); }, 5000); chrome!.once("exit", () => { clearTimeout(t); r(); }); });
    }
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    rmSync(profile, { recursive: true, force: true });
  }
  // No Chromium of this test's profile is left.
  let left = "";
  try { left = execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }); } catch { left = ""; }
  assert.equal(left.trim(), "", "no Chromium of the test's profile is left");
});
