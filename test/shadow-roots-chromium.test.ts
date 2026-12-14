// The CLI's selectors, outline, text and type across open shadow roots (src/deep.ts), on a real Chromium
// (/usr/bin/chromium, headless, a short temp folder of its own) and a local page of 127.0.0.1: a <deep-chat>-like element
// whose open shadow root holds a contenteditable div, buttons and a file input, a nested open shadow root, a slot with an
// assigned light-DOM button, and a closed shadow root. The commands reach the Chromium through a ws+unix socket of the
// test that passes each connection to its debugging port (a command takes agent mode's endpoint only). Both drives: a
// window of its own (a person's input, input.ts) and a background tab. The Chromium stops in the test's finally and at
// the process's exit, and the test checks that no process of it is left.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as netServer, type Socket } from "node:net";
import { join } from "node:path";
import { AgentBrowser } from "../src/browser.ts";
import { commands } from "../src/commands.ts";
import type { BrowserOptions, InputTiming } from "../src/options.ts";
import { cli, consumer } from "./helpers.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const FAST: Partial<InputTiming> = { pressMs: [6, 9], keyMs: [6, 9], holdMs: [1, 2], settleMs: [1, 3], wheelMs: [1, 3], moveScale: 0.05, activateMs: 300 };

const SHADOW = `<!doctype html><meta charset="utf-8"><title>shadow</title><body>
<p id="intro">Light intro</p>
<deep-chat id="dc"><button id="slotted">Slotted light</button></deep-chat>
<button class="twin" id="twin-light">Twin light</button>
<div id="pt" contenteditable="plaintext-only">Plain edit</div>
<x-closed id="xc"></x-closed>
<script>
const log = (k) => (e) => { const t = e.composedPath()[0], d = document.body.dataset; d[k] = (d[k] ? d[k] + "," : "") + (t.id || t.localName); };
document.addEventListener("click", log("clicks"), true);
customElements.define("deep-chat", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML =
  '<div id="msgs" data-k="a > b, c">Shadow message</div>' +
  '<div id="text-input" contenteditable="true" style="width:300px;height:28px;border:1px solid #888"></div>' +
  '<button id="send">Send</button><button class="twin" id="twin-shadow">Twin shadow</button>' +
  '<div id="empty-ce" contenteditable>Empty attr edit</div><input type="file" id="file"><slot></slot><x-inner id="inner"></x-inner>'; } });
customElements.define("x-inner", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = '<button id="deep">Deep button</button><p>Inner text</p>'; } });
customElements.define("x-closed", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "closed" }).innerHTML = '<button id="hid">Closed button</button><span>Closed text</span>'; } });
setTimeout(() => { const s = document.createElement("span"); s.id = "late"; s.textContent = "Late"; document.getElementById("dc").shadowRoot.append(s); }, 300);
</script>`;

const PLAIN = `<!doctype html><meta charset="utf-8"><title>plain</title><body>
<h1>Title</h1><p>One <b>bold</b>   word.</p><div>Line A<br>Line B</div>
<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>
<pre>  pre   text  </pre><ul><li>x</li><li>y</li></ul><span hidden>gone</span> <button>Go</button> tail
</body>`;

const SHADOW_ROOT = `document.getElementById("dc").shadowRoot`;

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

/** The Chromium and a ws+unix socket in `dir` whose connections go to its debugging port, as its browser endpoint. */
async function chromium(dir: string): Promise<{ cdpUrl: string; stop: () => Promise<void> }> {
  const child = spawn(CHROMIUM, ["--headless=new", `--user-data-dir=${join(dir, "profile")}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
    "--no-first-run", "--no-default-browser-check", "--password-store=basic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--disable-background-networking", "--disable-component-update", "--window-size=1000,800", "about:blank"],
  { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir } });
  children.add(child);
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  const real = new URL(await new Promise<string>((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error(`Chromium gave no DevTools endpoint: ${err.slice(-300)}`)), 30_000);
    child.stderr!.on("data", (d) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) { clearTimeout(t); resolve(m[1]); } });
    child.once("exit", (code) => { clearTimeout(t); reject(new Error(`Chromium exited (${code}): ${err.slice(-300)}`)); });
  }));
  const sockets = new Set<Socket>();
  const proxy = netServer((c) => {
    sockets.add(c);
    let head = Buffer.alloc(0);
    const first = (d: Buffer) => {
      head = Buffer.concat([head, d]);
      const end = head.indexOf("\r\n");
      if (end < 0) return;
      c.off("data", first);
      // The request line names the endpoint scope; the Chromium's own path replaces it.
      const line = head.subarray(0, end).toString("latin1").replace(/^GET \S+/, `GET ${real.pathname}`);
      const up = connect(Number(real.port), "127.0.0.1", () => { up.write(Buffer.concat([Buffer.from(line, "latin1"), head.subarray(end)])); c.pipe(up); up.pipe(c); });
      sockets.add(up);
      const close = () => { c.destroy(); up.destroy(); };
      up.on("error", close); up.on("close", close); c.on("close", close);
    };
    c.on("error", () => c.destroy());
    c.on("data", first);
  });
  const sock = join(dir, "cdp.sock");
  await new Promise<void>((r) => proxy.listen(sock, r));
  return {
    cdpUrl: `ws+unix://${sock}:/devtools/browser/shadow-test`,
    stop: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => proxy.close(() => r()));
      try { process.kill(-child.pid!, "SIGKILL"); } catch {}
      await exited;
      children.delete(child);
    },
  };
}

const leftover = (dir: string): string => { try { return execFileSync("pgrep", ["-af", dir], { encoding: "utf8" }); } catch { return ""; } };
const firstLine = (e: unknown) => String((e as Error).message).split("\n")[0];

test("open shadow roots on a real Chromium: click, hover, type --into, a script's focus then type, outline and #N, text, waitForSelector and setFiles reach them; a closed shadow root stays out of reach; a light-DOM match and a bad selector stay as before", {
  skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 300_000,
}, async (t) => {
  const dir = tempDir("shr-");
  const site = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(req.url === "/plain" ? PLAIN : SHADOW); });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  const c = consumer(["127.0.0.1"]);
  let browser: Awaited<ReturnType<typeof chromium>> | null = null;
  try {
    browser = await chromium(dir);
    const cdpUrl = browser.cdpUrl;
    const drives = {
      window: c.options({ cdpUrl, platform: "linux", display: { own: true, xdotool: false }, inputTiming: FAST }),
      tab: c.options({ cdpUrl, platform: "linux", display: { own: false, xdotool: false } }),
    } satisfies Record<string, BrowserOptions>;
    const value = async (o: BrowserOptions, tab: string, expression: string) => (await commands.eval(o, { tab, expression })).value as any;
    const last = async (o: BrowserOptions, tab: string) => String(await value(o, tab, `document.body.dataset.clicks || ""`)).split(",").at(-1);
    const focusedId = (o: BrowserOptions, tab: string) => value(o, tab, `${SHADOW_ROOT}.activeElement?.id ?? null`);
    const blur = (o: BrowserOptions, tab: string) => value(o, tab, `${SHADOW_ROOT}.activeElement?.blur(); document.activeElement?.blur(); true`);

    for (const [drive, o] of Object.entries(drives)) {
      const tab = `pg-${drive}`;
      await commands.open(o, { url: `${base}/`, name: tab });

      await t.test(`${drive}: outline and outline --all number the elements of open shadow roots in composed order (a slotted button at its slot; contenteditable empty and plaintext-only), never the closed root's; click #N presses one`, async () => {
        const want = [["div", ""], ["button", "Send"], ["button", "Twin shadow"], ["div", "Empty attr edit"], ["input", ""], ["button", "Slotted light"],
          ["button", "Deep button"], ["button", "Twin light"], ["div", "Plain edit"]];
        for (const all of [false, true]) {
          const els = (await commands.outline(o, { tab, all })).elements;
          assert.deepEqual(els.map((e) => [e.role, e.label]), want, `all=${all}: ${JSON.stringify(els)}`);
          assert.deepEqual(els.map((e) => e.index), want.map((_, i) => i + 1));
        }
        await commands.click(o, { tab, target: "#2" });
        assert.equal(await last(o, tab), "send");
        await commands.click(o, { tab, target: "#7" });
        assert.equal(await last(o, tab), "deep", "a mark inside a nested shadow root");
      });

      await t.test(`${drive}: click 'deep-chat #text-input' and click '#text-input' reach the contenteditable div of the open shadow root`, async () => {
        for (const target of ["deep-chat #text-input", "#text-input"]) {
          await blur(o, tab);
          assert.equal(await focusedId(o, tab), null);
          await commands.click(o, { tab, target });
          assert.equal(await last(o, tab), "text-input", target);
          assert.equal(await focusedId(o, tab), "text-input", target);
        }
      });

      await t.test(`${drive}: hover reaches a button of a nested open shadow root`, async () => {
        await commands.hover(o, { tab, target: "deep-chat #deep" });
        assert.equal(await value(o, tab, `${SHADOW_ROOT}.getElementById("inner").shadowRoot.getElementById("deep").matches(":hover")`), true);
      });

      await t.test(`${drive}: type --into 'deep-chat #text-input' types into it`, async () => {
        await value(o, tab, `${SHADOW_ROOT}.getElementById("text-input").textContent = ""; true`);
        await blur(o, tab);
        await commands.type(o, { tab, text: "hello", into: "deep-chat #text-input" });
        assert.equal(await value(o, tab, `${SHADOW_ROOT}.getElementById("text-input").textContent`), "hello");
      });

      await t.test(`${drive}: after a script's focus of #text-input (document.activeElement is the host), type with no --into types into it`, async () => {
        await value(o, tab, `${SHADOW_ROOT}.getElementById("text-input").textContent = ""; true`);
        assert.equal(await value(o, tab, `${SHADOW_ROOT}.getElementById("text-input").focus(); document.activeElement.localName`), "deep-chat");
        await commands.type(o, { tab, text: "abc" });
        assert.equal(await value(o, tab, `${SHADOW_ROOT}.getElementById("text-input").textContent`), "abc");
      });

      await t.test(`${drive}: a light-DOM match wins over an earlier shadow match, as before; the closed root's button stays out of reach; a bad selector gives querySelector's error`, async () => {
        await commands.click(o, { tab, target: "button.twin" });
        assert.equal(await last(o, tab), "twin-light");
        await commands.click(o, { tab, target: "#slotted" });
        assert.equal(await last(o, tab), "slotted");
        for (const target of ["#hid", "x-closed #hid"])
          await assert.rejects(commands.click(o, { tab, target }), (e) => firstLine(e) === `no element matches ${target}`);
        await assert.rejects(commands.click(o, { tab, target: "##bad" }),
          (e) => firstLine(e) === "page error: SyntaxError: Failed to execute 'querySelector' on 'Document': '##bad' is not a valid selector.");
      });

      await t.test(`${drive}: the library's waitForSelector and setFiles reach an open shadow root`, async () => {
        const file = join(c.dir, "upload.txt");
        writeFileSync(file, "shadow upload\n");
        const b = await AgentBrowser.connect(o);
        try {
          const tb = await b.find(tab);
          await tb.waitForSelector("deep-chat #late", 5000);
          await tb.setFiles("deep-chat #file", [file]);
        } finally { await b.disconnect(); }
        assert.equal(await value(o, tab, `${SHADOW_ROOT}.getElementById("file").files[0]?.name ?? null`), "upload.txt");
      });
    }

    const o = drives.tab, tab = "pg-tab";
    await t.test("text holds the open shadow roots' text once, the slotted text once at its slot, and none of the closed root's", async () => {
      const text = (await commands.text(o, { tab })).text;
      const count = (s: string) => text.split(s).length - 1;
      for (const s of ["Light intro", "Shadow message", "Twin shadow", "Slotted light", "Deep button", "Inner text", "Twin light"]) assert.equal(count(s), 1, `${s} in ${JSON.stringify(text)}`);
      assert.equal(count("Closed"), 0, text);
      const at = (s: string) => text.indexOf(s);
      assert.ok(at("Light intro") < at("Shadow message") && at("Shadow message") < at("Slotted light") && at("Slotted light") < at("Inner text") && at("Inner text") < at("Twin light"), text);
      assert.equal((await commands.text(o, { tab, selector: "deep-chat" })).text.includes("Shadow message"), true);
    });

    await t.test("the engine's rules: a space and > go into a host's shadow root, + and ~ stay in one tree, :has() looks inside one tree, and the parser keeps quotes, brackets and parentheses", async () => {
      const read = async (selector: string) => (await commands.text(o, { tab, selector })).text;
      assert.equal(await read("deep-chat > #msgs"), "Shadow message");
      assert.equal(await read("deep-chat #deep"), "Deep button");
      assert.equal(await read("body deep-chat x-inner > p"), "Inner text");
      assert.equal(await read("#msgs ~ #send"), "Send");
      assert.equal(await read('deep-chat [data-k="a > b, c"]'), "Shadow message");
      assert.equal(await read("deep-chat :is(#nope, #msgs)"), "Shadow message");
      assert.equal(await read("#nope, x-inner p"), "Inner text");
      for (const target of ["#intro ~ #send", "deep-chat + #send", "deep-chat:has(#msgs)"])
        await assert.rejects(commands.click(o, { tab, target }), (e) => firstLine(e) === `no element matches ${target}`);
    });

    await t.test("a page with no shadow root: text is innerText byte for byte, also for a selector", async () => {
      await commands.open(o, { url: `${base}/plain`, name: "plain" });
      assert.equal((await commands.text(o, { tab: "plain" })).text, await value(o, "plain", "document.body.innerText"));
      assert.equal((await commands.text(o, { tab: "plain", selector: "table" })).text, await value(o, "plain", `document.querySelector("table").innerText`));
    });

    await t.test("the real CLI: click 'deep-chat #send' presses it; a bad selector exits 1 with querySelector's error", async () => {
      const args = ["--state-dir", c.stateDir, "--allowlist", c.allowlist, "--cdp-url", cdpUrl, "--json"];
      const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: c.dir };
      const r = await cli(["click", tab, "deep-chat #send", ...args], { env });
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(await last(o, tab), "send");
      const bad = await cli(["click", tab, "##bad", ...args], { env });
      assert.equal(bad.status, 1, bad.stdout + bad.stderr);
      assert.equal(String(bad.json?.error?.message).split("\n")[0], "page error: SyntaxError: Failed to execute 'querySelector' on 'Document': '##bad' is not a valid selector.");
    });
  } finally {
    await browser?.stop();
    await new Promise<void>((r) => { site.closeAllConnections(); site.close(() => r()); });
    c.remove();
  }
  assert.equal(leftover(dir), "", "no process of the test's Chromium is left");
});
