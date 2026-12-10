// C11, the job page's new windows on the Mac (the job window design, section 12): the page script, its queue and the
// relay's poll. The messages are checked on their own; then one real headless Chromium (/usr/bin/chromium, a temp
// profile, stopped in a finally) runs the script in a page of a local server, with each case of C11's list driven by
// real CDP input, and the queue read by Runtime.evaluate with no Runtime.enable and no Runtime.addBinding.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { JOB_PAGE_ENTRY_MAX, JOB_PAGE_FILE_MAX, JOB_PAGE_TEXT, jobPageKey, jobPageMessage, jobPagePoll, jobPageRead, jobPageScript } from "../src/relay/job-page-script.ts";
import { kindRegistry } from "../src/service/jobs/kinds.ts";
import { LIMITS } from "../src/service/jobs/vocab.ts";

test("the queue's name is 16 random letters, and the script and the poll name it only as given", () => {
  const a = jobPageKey(), b = jobPageKey();
  assert.match(a, /^[a-z]{16}$/);
  assert.notEqual(a, b);
  const src = jobPageScript(a);
  assert.ok(src.includes(JSON.stringify(a)) && jobPagePoll(a).includes(JSON.stringify(a)));
  assert.doesNotMatch(src, /agentwatch|agent-browser|binding|Runtime/i, "no name of the service in the page");
});

test("the relay's read names the last entry that it received (the queue's token and that entry's number), and its answer is the queue's token, the first entry's number and the entries", () => {
  assert.equal(jobPagePoll("abcdefghijklmnop"), '(() => { const f = globalThis["abcdefghijklmnop"]; return typeof f === "function" ? f() : null; })()');
  assert.equal(jobPagePoll("abcdefghijklmnop", ["qrstuvwx", 3]), '(() => { const f = globalThis["abcdefghijklmnop"]; return typeof f === "function" ? f(["qrstuvwx",3]) : null; })()');
  assert.deepEqual(jobPageRead({ q: "qrstuvwx", n: 4, e: ["a", 5, "b"] }), { q: "qrstuvwx", n: 4, e: ["a", null, "b"] }, "an entry that is no string reads as null and keeps its number");
  assert.deepEqual(jobPageRead({ q: "qrstuvwx", n: 1, e: [] }), { q: "qrstuvwx", n: 1, e: [] });
  for (const bad of [null, [], ["a"], "x", { q: "QRSTUVWX", n: 1, e: [] }, { q: "qrstuvwx", n: 0, e: [] }, { q: "qrstuvwx", n: 1.5, e: [] }, { q: "qrstuvwx", n: 1, e: "a" }, { q: "qrstuvwx", e: [] }])
    assert.equal(jobPageRead(bad), null, JSON.stringify(bad));
});

test("jobPageMessage takes only C11's messages: open, nav, download, close and unsupported, each with its id and its document's token", () => {
  const d = '"doc":"abcdefgh"';
  assert.deepEqual(jobPageMessage(`{"t":"open","id":1,"url":"https://a.example/x",${d}}`), { t: "open", id: 1, doc: "abcdefgh", url: "https://a.example/x" });
  assert.deepEqual(jobPageMessage(`{"t":"download","id":1,"url":"https://a.example/x",${d}}`), { t: "download", id: 1, doc: "abcdefgh", url: "https://a.example/x" });
  assert.deepEqual(jobPageMessage(`{"t":"open","id":2,${d}}`), { t: "open", id: 2, doc: "abcdefgh" });
  assert.deepEqual(jobPageMessage(`{"t":"nav","id":2,"url":"https://a.example/y",${d}}`), { t: "nav", id: 2, doc: "abcdefgh", url: "https://a.example/y" });
  assert.deepEqual(jobPageMessage(`{"t":"close","id":2,${d}}`), { t: "close", id: 2, doc: "abcdefgh" });
  assert.deepEqual(jobPageMessage(`{"t":"unsupported","id":3,"what":"document",${d}}`), { t: "unsupported", id: 3, doc: "abcdefgh", what: "document" });
  for (const bad of ["", "null", "[]", '{"t":"open"}', `{"t":"open","id":0,${d}}`, `{"t":"open","id":1.5,${d}}`, `{"t":"nav","id":1,${d}}`, `{"t":"nav","id":1,"url":5,${d}}`,
    `{"t":"x","id":1,${d}}`, `{"t":"unsupported","id":1,${d}}`, `{"t":"open","id":1,"url":"a","more":1,${d}}`, `{"t":"download","id":1,${d}}`, `{"t":"download","id":1,"url":"",${d}}`, '{"t":"open","id":1}', '{"t":"open","id":1,"doc":"ABCDEFGH"}', "{".repeat(3)])
    assert.equal(jobPageMessage(bad), null, bad);
  const long = `https://a.example/${"x".repeat(8175)}`;
  assert.equal(long.length, 8193);
  for (const t of ["open", "nav", "download"]) {
    assert.deepEqual(jobPageMessage(JSON.stringify({ t, id: 1, url: long, doc: "abcdefgh" })), { t: "refused", id: 1, doc: "abcdefgh", why: "its length" }, `${t}: a URL of more than 8192 characters ends the job, as a refused one`);
    assert.deepEqual(jobPageMessage(JSON.stringify({ t, id: 1, url: long.slice(0, -1), doc: "abcdefgh" })), { t, id: 1, doc: "abcdefgh", url: long.slice(0, -1) }, `${t}: 8192 characters`);
  }
  assert.match(JOB_PAGE_TEXT.refused("jobs/k", "its length"), /^relay: a page of scope jobs\/k asked for a new window with a URL that the job cannot open \(its length\); no tab opens$/);
  assert.equal(JOB_PAGE_TEXT.longWhat, "a URL of more than 8192 characters");
  assert.match(JOB_PAGE_TEXT.reached("jobs/linkedin.profile-pdf"), /^relay: a page of scope jobs\/linkedin\.profile-pdf opened a window that reached Chrome on the Mac$/);
});

test("jobPageMessage judges each URL of an open or a nav as a client's Page.navigate, and a data: URL as Chrome judges a page's own: a refused one gives refused, with no URL", () => {
  const d = '"doc":"abcdefgh"';
  for (const url of ["file:///etc/passwd", "chrome://settings/", "javascript:alert(1)", "data:text/html,x", "data:application/pdf;base64,JVBERi0=", "about:version", "about:srcdoc",
    "blob:null/0c0d", "blob:file:///x", "blob:chrome-extension://abc/x", "ftp://a.example/x", "ws://a.example/", "view-source:https://a.example/", "a.example/x", "//a.example/x"]) {
    for (const t of ["open", "nav", "download"]) assert.deepEqual(jobPageMessage(JSON.stringify({ t, id: 4, url, doc: "abcdefgh" })), { t: "refused", id: 4, doc: "abcdefgh", why: "its scheme" }, `${t} ${url}`);
  }
  for (const url of ["https://a.example/x", "http://a.example/x", "HTTPS://A.EXAMPLE/x", "blob:https://a.example/0c0d", "about:blank"])
    assert.deepEqual(jobPageMessage(`{"t":"nav","id":5,"url":${JSON.stringify(url)},${d}}`), { t: "nav", id: 5, doc: "abcdefgh", url }, url);
  assert.match(JOB_PAGE_TEXT.refused("jobs/k", "its scheme"), /^relay: a page of scope jobs\/k asked for a new window with a URL that the job cannot open \(its scheme\); no tab opens$/);
  assert.match(JOB_PAGE_TEXT.cap("jobs/k", 8), /^relay: a page of scope jobs\/k asked for more than 8 new windows of the job; no tab opens$/);
});

test("jobPageMessage takes a file that the script read: its bytes in base64 (at most the job's result limit), or the error too large or unread; nothing else", () => {
  const d = '"doc":"abcdefgh"';
  assert.equal(JOB_PAGE_FILE_MAX, LIMITS.result_bytes, "the script's limit is the job's result limit");
  assert.equal(JOB_PAGE_FILE_MAX, Math.min(...[...kindRegistry().values()].map((k) => k.max_result_bytes)), "the smallest result limit of the kinds");
  const most = 4 * Math.ceil(JOB_PAGE_FILE_MAX / 3);
  assert.equal(JOB_PAGE_ENTRY_MAX, 7_340_032, "C11's value");
  assert.ok(JOB_PAGE_ENTRY_MAX >= most + 100, "an entry holds the base64 of the largest file");
  assert.deepEqual(jobPageMessage(`{"t":"file","id":3,"data":"AAECAwQ=",${d}}`), { t: "file", id: 3, doc: "abcdefgh", data: "AAECAwQ=" });
  assert.deepEqual(jobPageMessage(`{"t":"file","id":3,"data":"",${d}}`), { t: "file", id: 3, doc: "abcdefgh", data: "" });
  for (const error of ["too large", "unread"]) assert.deepEqual(jobPageMessage(JSON.stringify({ t: "file", id: 4, error, doc: "abcdefgh" })), { t: "file", id: 4, doc: "abcdefgh", error });
  const big = "A".repeat(most);
  assert.equal((jobPageMessage(JSON.stringify({ t: "file", id: 5, data: big, doc: "abcdefgh" })) as { data?: string } | null)?.data?.length, most, "the base64 of 5242880 bytes");
  for (const bad of [`{"t":"file","id":3,${d}}`, `{"t":"file","id":3,"data":5,${d}}`, `{"t":"file","id":3,"data":"AAE",${d}}`, `{"t":"file","id":3,"data":"AA=A",${d}}`,
    `{"t":"file","id":3,"data":"AA AA===",${d}}`, `{"t":"file","id":3,"error":"other",${d}}`, `{"t":"file","id":3,"data":"AAAA","error":"unread",${d}}`, `{"t":"file","id":3,"data":"AAAA","url":"x",${d}}`,
    JSON.stringify({ t: "file", id: 5, data: big + "AAAA", doc: "abcdefgh" }), '{"t":"file","id":3,"data":"AAAA"}'])
    assert.equal(jobPageMessage(bad), null, bad.slice(0, 80));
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
    <iframe id="fr" src="/frame" style="display:block;width:300px;height:60px;border:0"></iframe>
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
  "/frame": PAGE(`<button id="fb" style="display:block;width:200px;height:30px">frame</button><script>document.getElementById("fb").addEventListener("click", () => { window.open("/file?f=1"); });</script>`),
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
/**
 * The relay's reads of one page's queue: each read names the last entry received, and an entry that comes again goes
 * once. `lose`: the read's answer never reaches the reader (its entries come back, and the next read names none of them).
 */
function reader(evaluate: (expression: string) => Promise<unknown>, name: string) {
  let ack: [string, number] | null = null;
  return async (o: { lose?: boolean } = {}): Promise<string[]> => {
    const read = jobPageRead(await evaluate(jobPagePoll(name, ack)));
    if (read === null) return [];
    if (o.lose) return read.e.filter((x): x is string => x !== null);
    const out: string[] = [];
    read.e.forEach((x, i) => {
      const n = read.n + i;
      if (ack !== null && ack[0] === read.q && n <= ack[1]) return;
      ack = [read.q, n];
      if (x !== null) out.push(x);
    });
    return out;
  };
}
async function until<T>(f: () => T | undefined | null | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await wait(25);
  }
}

test("one real Chromium: the script keeps the page's new windows from Chrome and queues C11's messages; the relay's poll reads and empties the queue with no Runtime.enable; a same-origin frame's requests reach the top page's queue; window.focus and requestFullscreen do nothing; the replaced functions read as native", { skip: !existsSync(CHROMIUM) && "no /usr/bin/chromium" }, async () => {
  const profile = mkdtempSync(join(tmpdir(), "jps-"));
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
    // As the relay does: the client's Page.enable first, then the script; no Runtime.enable and no Runtime.addBinding.
    await cdp.send("Page.enable", {}, s);
    const name = jobPageKey();
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: jobPageScript(name), runImmediately: true }, s);
    const evaluate = async (expression: string) => (await cdp!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s)).result.value;
    // The relay's poll: Runtime.evaluate in the main world, returnByValue, with no context id and no Runtime.enable.
    const polled: any[] = [];
    let polls = 0, pollMs = 0;
    const read = reader(async (expression) => (await cdp!.send("Runtime.evaluate", { expression, returnByValue: true }, s)).result.value, name);
    const poll = async () => {
      const t = Date.now();
      const v = await read();
      polls++; pollMs = Math.max(pollMs, Date.now() - t);
      for (const x of v) polled.push(jobPageMessage(x));
    };
    const strip = (m: any) => { const { doc: _d, ...rest } = m; return rest; };
    const messages = () => polled.map(strip);
    const nav = async (url: string) => {
      const loaded = cdp!.events.filter((e) => e.method === "Page.loadEventFired").length;
      await cdp!.send("Page.navigate", { url }, s);
      await until(() => cdp!.events.filter((e) => e.method === "Page.loadEventFired").length > loaded);
    };
    const click = async (id: string) => {
      const r = await evaluate(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp!.send("Input.dispatchMouseEvent", { type, x: r[0], y: r[1], button: "left", clickCount: 1 }, s);
      await wait(300);
      await poll();
    };
    await nav(origin + "/");
    const pages = pagesNow();
    const seen = () => messages().length;

    // The queue is one non-enumerable property: Object.keys and for-in skip it, getOwnPropertyNames lists it (a stated limit).
    assert.deepEqual(await evaluate(`[Object.keys(window).includes(${JSON.stringify(name)}), (() => { for (const k in window) if (k === ${JSON.stringify(name)}) return true; return false; })(), Object.getOwnPropertyNames(window).includes(${JSON.stringify(name)}), Object.getOwnPropertyDescriptor(window, ${JSON.stringify(name)}).enumerable]`),
      [false, false, true, false]);
    const empty = await evaluate(jobPagePoll(name));
    assert.ok(jobPageRead(empty) !== null && empty.n === 1 && empty.e.length === 0 && /^[a-z]{8}$/.test(empty.q), `an empty queue: its token, 1 and no entry (${JSON.stringify(empty)})`);
    await poll();
    assert.equal(polled.length, 0, "an empty queue gives no entry");
    assert.deepEqual(await evaluate(`[Function.prototype.toString.call(window.open), window.open.name, window.open.length, String(window.focus), Function.prototype.toString.call(Function.prototype.toString), Function.prototype.toString.call(Element.prototype.requestFullscreen)]`),
      ["function open() { [native code] }", "open", 0, "function focus() { [native code] }", "function toString() { [native code] }", "function requestFullscreen() { [native code] }"]);

    // window.open with a URL: one open with the resolved URL, a placeholder, no new window.
    await click("openurl");
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 1, url: origin + "/file?u=1" }]);
    assert.equal(await evaluate("window.results.openurl"), "object", "a placeholder, never null");
    // window.open("") then a location after a fetch: open with no URL, then nav.
    const before = seen();
    await click("openblank");
    for (const end = Date.now() + 5000; messages().length < before + 2 && Date.now() < end;) { await wait(100); await poll(); }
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
    await poll();
    assert.deepEqual(messages().slice(-2), [{ t: "open", id: 6, url: origin + "/file?d=1" }, { t: "unsupported", id: 6, what: "document" }]);
    // The placeholder's opener and close: opener reads null and takes a value; close sends close once.
    assert.deepEqual(await evaluate("(() => { const w = window.open(''); w.opener = null; const o = w.opener; w.close(); w.close(); return [o, w.closed]; })()"), [null, true]);
    await poll();
    assert.deepEqual(messages().slice(-2), [{ t: "open", id: 7 }, { t: "close", id: 7 }]);
    // noopener: null, as Chrome gives, and the open still goes.
    assert.equal(await evaluate("window.open('/file?n=1', '_blank', 'noopener')"), null);
    await poll();
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 8, url: origin + "/file?n=1" }]);
    // A same-origin frame: its window.open goes to the top page's queue, with the frame's own document token.
    const at = await evaluate(`(() => { const f = document.getElementById("fr"); const b = f.contentDocument.getElementById("fb").getBoundingClientRect(); const r = f.getBoundingClientRect(); return [r.x + b.x + b.width / 2, r.y + b.y + b.height / 2]; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 }, s);
    await wait(300);
    await poll();
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 1, url: origin + "/file?f=1" }], "the frame's request in the top page's queue");
    const docs = new Set(polled.map((m) => m.doc));
    assert.equal(docs.size, 2, "the top document and the frame each have their own token");
    for (const d of docs) assert.match(d, /^[a-z]{8}$/);
    assert.ok(polled.every((m) => m !== null), "every entry is one of C11's messages");
    assert.equal(pagesNow(), pages, "no new window or tab of Chrome");
    assert.ok(!cdp.events.some((e) => e.method === "Runtime.executionContextCreated"), "no Runtime.enable: Chrome sent no context event");
    // A link with target _self goes to Chrome as before, and the next document has the script again.
    const m = seen();
    await click("self");
    await until(() => cdp!.events.filter((e) => e.method === "Page.frameNavigated" && e.sessionId === s && String(e.params.frame.url).endsWith("/second")).length > 0);
    assert.equal(seen(), m, "a _self link sends nothing");
    await until(() => cdp!.events.some((e) => e.method === "Page.loadEventFired" && e.sessionId === s));
    await wait(200);
    assert.deepEqual(await evaluate(`[Function.prototype.toString.call(window.open), typeof window[${JSON.stringify(name)}]]`), ["function open() { [native code] }", "function"], "the next document has its own queue");
    assert.equal(await evaluate("typeof window.open('/file?z=1')"), "object");
    await poll();
    assert.deepEqual(messages().slice(-1), [{ t: "open", id: 1, url: origin + "/file?z=1" }], "a new document counts from 1");
    assert.notEqual(polled.at(-1).doc, polled.at(-2).doc, "with a new token");
    // The measure of the poll: each one a Runtime.evaluate round trip of a few ms.
    process.stdout.write(`# the poll: ${polls} reads, the longest ${pollMs} ms\n`);
    assert.ok(pollMs < 100, `a poll takes less than its 100 ms period (${pollMs} ms)`);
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

// ------------------------------------------------------------------ a link with download (C11, the Mac run of 2026-12-09)

/** The same bytes in the page and here: byte i is (i * 7 + 3) & 255. */
const madeUp = (n: number) => { const b = Buffer.alloc(n); for (let i = 0; i < n; i++) b[i] = (i * 7 + 3) & 255; return b; };
const DL_PAGE = (other: string) => PAGE(`
    <a id="dl" href="/file?d=1" download style="display:block;width:200px;height:20px">dl</a>
    <a id="dlblank" href="/file?d=2" download target="_blank" style="display:block;width:200px;height:20px">dlblank</a>
    <a id="dlother" href="${other}/file?o=1" download target="_blank" style="display:block;width:200px;height:20px">dlother</a>
    <button id="blob" style="display:block;width:200px;height:20px">blob</button>
    <button id="dispatch" style="display:block;width:200px;height:20px">dispatch</button>
    <button id="data" style="display:block;width:200px;height:20px">data</button>
    <button id="data64" style="display:block;width:200px;height:20px">data64</button>
    <button id="big" style="display:block;width:200px;height:20px">big</button>
    <a id="hash" href="#" download="made-up.bin" style="display:block;width:200px;height:20px">hash</a>
    <a id="hashsame" href="#" download style="display:block;width:200px;height:20px">hashsame</a>
    <a id="hashother" href="#" download target="_blank" style="display:block;width:200px;height:20px">hashother</a>
    <script>
      const bytes = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 7 + 3) & 255; return b; };
      // The pattern of FileSaver and of many sites: a link in no document, its click(), then the revoke.
      const save = (u, how) => { const a = document.createElement("a"); a.href = u; a.download = "made-up.bin"; if (how === "dispatch") a.dispatchEvent(new MouseEvent("click")); else a.click(); };
      document.getElementById("blob").addEventListener("click", () => { const u = URL.createObjectURL(new Blob([bytes(1000)], { type: "application/octet-stream" })); save(u); URL.revokeObjectURL(u); });
      document.getElementById("dispatch").addEventListener("click", () => { const u = URL.createObjectURL(new Blob([bytes(70000)])); save(u, "dispatch"); URL.revokeObjectURL(u); });
      document.getElementById("data").addEventListener("click", () => { const a = document.createElement("a"); a.href = "data:text/csv;charset=utf-8,made-up%2C1%0A"; a.download = "made-up.csv"; document.body.append(a); a.click(); a.remove(); });
      document.getElementById("data64").addEventListener("click", () => { save("data:application/octet-stream;base64,AAECAwQ="); });
      document.getElementById("big").addEventListener("click", () => { const u = URL.createObjectURL(new Blob([new Uint8Array(5242881)])); save(u); URL.revokeObjectURL(u); });
      // The page sets the link's address in its own click handler, after the script's listener of the capture phase.
      document.getElementById("hash").addEventListener("click", function () { this.href = URL.createObjectURL(new Blob([bytes(3000)])); });
      document.getElementById("hashsame").addEventListener("click", function (e) { e.stopPropagation(); this.href = "/file?h=1"; });
      document.getElementById("hashother").addEventListener("click", function () { this.href = "${other}/file?h=2"; });
    </script>`);

test("one real Chromium: a link with download never reaches Chrome's download: the script cancels the click in the capture phase and decides with the link's address after the dispatch (the page's handler may set it), a link of the page's origin goes to the queue as a download, and the file of a blob: or data: link (also one in no document, by click() or dispatchEvent, revoked right after) goes to the queue as its bytes; a file over the job's limit is too large; a link of another origin is a new window's link; one read gives at most JOB_PAGE_ENTRY_MAX characters, and an answer that was lost loses no entry; Chrome begins no download and opens no tab", { skip: !existsSync(CHROMIUM) && "no /usr/bin/chromium" }, async () => {
  const profile = mkdtempSync(join(tmpdir(), "jdl-"));
  let server: Server | null = null, chrome: ChildProcess | null = null, cdp: Cdp | null = null;
  try {
    let origin = "", other = "";
    server = createServer((req, res) => {
      const path = (req.url ?? "/").split("?")[0];
      if (path === "/file") { res.writeHead(200, { "content-type": "text/csv" }); res.end("made-up,1\n"); return; }
      res.writeHead(path === "/dl" ? 200 : 404, { "content-type": "text/html" });
      res.end(path === "/dl" ? DL_PAGE(other) : "");
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as any).port;
    origin = `http://127.0.0.1:${port}`;
    other = `http://localhost:${port}`;
    chrome = spawn(CHROMIUM, [`--user-data-dir=${profile}`, "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
      "--disable-gpu", "--password-store=basic", "about:blank"], { stdio: "ignore" });
    const port0 = await until(() => { try { return readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n"); } catch { return null; } }, 20000);
    cdp = await connect(`ws://127.0.0.1:${port0[0]}${port0[1]}`);
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    // Chrome's own download, if one began, shows as its events (and a file of the profile's folder).
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: join(profile, "dl"), eventsEnabled: true });
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, s);
    const name = jobPageKey();
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: jobPageScript(name), runImmediately: true }, s);
    const evaluate = async (expression: string) => (await cdp!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s)).result.value;
    const polled: any[] = [];
    const read = reader(async (expression) => (await cdp!.send("Runtime.evaluate", { expression, returnByValue: true }, s)).result.value, name);
    const poll = async (o: { lose?: boolean } = {}) => {
      const v = await read(o);
      if (!o.lose) for (const x of v) polled.push(jobPageMessage(x));
      return v;
    };
    const strip = (m: any) => { const { doc: _d, ...rest } = m; return rest; };
    const loaded = cdp.events.filter((e) => e.method === "Page.loadEventFired").length;
    await cdp.send("Page.navigate", { url: origin + "/dl" }, s);
    await until(() => cdp!.events.filter((e) => e.method === "Page.loadEventFired").length > loaded);
    const pages = cdp.events.filter((e) => e.method === "Target.targetCreated" && e.params.targetInfo.type === "page").length;
    /** A real click at the middle of the control, then the reads until `n` more messages came (at most 5 s). */
    const click = async (id: string, n = 1) => {
      const at = polled.length;
      const r = await evaluate(`(() => { const b = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await cdp!.send("Input.dispatchMouseEvent", { type, x: r[0], y: r[1], button: "left", clickCount: 1 }, s);
      for (const end = Date.now() + 5000; polled.length < at + n && Date.now() < end;) { await poll(); await wait(50); }
      return polled.slice(at).map(strip);
    };

    assert.deepEqual(await click("dl"), [{ t: "download", id: 1, url: origin + "/file?d=1" }], "a link of the page's origin: its URL, for the relay's background tab");
    assert.deepEqual(await click("dlblank"), [{ t: "download", id: 2, url: origin + "/file?d=2" }], "with target _blank too: one download");
    assert.deepEqual(await click("dlother"), [{ t: "open", id: 3, url: other + "/file?o=1" }], "another origin: Chrome ignores download, a new window's link");
    assert.deepEqual(await click("blob"), [{ t: "file", id: 4, data: madeUp(1000).toString("base64") }], "a blob: link in no document, revoked right after its click()");
    assert.deepEqual(await click("dispatch"), [{ t: "file", id: 5, data: madeUp(70000).toString("base64") }], "the same by dispatchEvent");
    assert.deepEqual(await click("data"), [{ t: "file", id: 6, data: Buffer.from("made-up,1\n").toString("base64") }], "a data: link of percent-encoded text");
    assert.deepEqual(await click("data64"), [{ t: "file", id: 7, data: "AAECAwQ=" }], "a data: link of base64");
    assert.deepEqual(await click("big"), [{ t: "file", id: 8, error: "too large" }], "over the job's result limit: no bytes");
    // The link's address as the page's own click handler left it: the script decides after the event's dispatch.
    assert.deepEqual(await click("hash"), [{ t: "file", id: 9, data: madeUp(3000).toString("base64") }], "href # that the handler sets to a blob: URL: that blob's bytes");
    assert.deepEqual(await click("hashsame"), [{ t: "download", id: 10, url: origin + "/file?h=1" }], "set to a URL of the page's origin, with the page's stopPropagation: that URL");
    assert.deepEqual(await click("hashother"), [{ t: "open", id: 11, url: other + "/file?h=2" }], "set to another origin, target _blank: a new window's link");
    // FileSaver's click: new MouseEvent("click"), which no listener can cancel, on a link of the document too.
    await evaluate(`(() => { const a = document.createElement("a"); a.href = "/file?d=4"; a.download = "x.csv"; document.body.append(a); a.dispatchEvent(new MouseEvent("click", { bubbles: true })); a.remove(); })()`);
    assert.deepEqual((await poll()).map((x) => strip(jobPageMessage(x))), [{ t: "download", id: 12, url: origin + "/file?d=4" }]);
    // A scripted click on a link of the page (no gesture), and two large files in one turn: each read gives at most JOB_PAGE_ENTRY_MAX characters, at least one entry.
    await evaluate(`(() => { const a = document.createElement("a"); a.href = "/file?d=3"; a.download = ""; document.body.append(a); a.click(); a.remove();
      for (let i = 0; i < 2; i++) { const u = URL.createObjectURL(new Blob([new Uint8Array(3 << 20)])); const l = document.createElement("a"); l.href = u; l.download = "b"; l.click(); URL.revokeObjectURL(u); } })()`);
    await wait(1500);
    // A read whose answer never reached the relay takes nothing out of the queue: the next read gives the same entries.
    const lost = await poll({ lose: true });
    const first = await poll(), second = await poll();
    assert.deepEqual(first, lost, "the entries of the lost answer come again");
    assert.deepEqual(first.map((x) => jobPageMessage(x)!.t), ["download", "file"], "the download and the first file");
    assert.ok(first.join("").length <= JOB_PAGE_ENTRY_MAX, "one read: at most JOB_PAGE_ENTRY_MAX characters");
    assert.equal(second.length, 1, "the second file in the next read: two do not fit in one");
    assert.equal(strip(jobPageMessage(second[0])).data, Buffer.alloc(3 << 20).toString("base64"));
    // The page's own uses of the replaced functions stay as they were.
    assert.deepEqual(await evaluate(`(() => { const a = document.createElement("a"); a.href = "#made-up"; a.click(); const ok = document.body.dispatchEvent(new Event("made-up")); const u = URL.createObjectURL(new Blob(["x"])); URL.revokeObjectURL(u); return [location.hash, ok, u.startsWith("blob:")]; })()`),
      ["#made-up", true, true]);
    assert.deepEqual(await evaluate(`[HTMLElement.prototype.click, EventTarget.prototype.dispatchEvent, URL.createObjectURL, URL.revokeObjectURL].map((f) => [Function.prototype.toString.call(f), f.name, f.length])`),
      [["function click() { [native code] }", "click", 0], ["function dispatchEvent() { [native code] }", "dispatchEvent", 1], ["function createObjectURL() { [native code] }", "createObjectURL", 1], ["function revokeObjectURL() { [native code] }", "revokeObjectURL", 1]]);
    await wait(500);
    assert.deepEqual(cdp.events.filter((e) => /^(Page|Browser)\.downloadWillBegin/.test(e.method)).map((e) => String(e.params.url).slice(0, 40)), [], "Chrome began no download");
    assert.equal(cdp.events.filter((e) => e.method === "Target.targetCreated" && e.params.targetInfo.type === "page").length, pages, "no new tab");
  } finally {
    cdp?.close();
    if (chrome && chrome.exitCode === null) {
      chrome.kill("SIGTERM");
      await new Promise<void>((r) => { const t = setTimeout(() => { chrome!.kill("SIGKILL"); r(); }, 5000); chrome!.once("exit", () => { clearTimeout(t); r(); }); });
    }
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    rmSync(profile, { recursive: true, force: true });
  }
  let left = "";
  try { left = execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }); } catch { left = ""; }
  assert.equal(left.trim(), "", "no Chromium of the test's profile is left");
});
