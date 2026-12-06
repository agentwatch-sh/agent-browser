// Fetch's binaryResponseHeaders as Chrome reads them: `name: value` lines with `\0` between them (CDP's text), not
// `name\0value` pairs. The policy's cookie rule and the merge guard's redirect judge read both forms (policy.ts,
// binaryHeaders), so this test only records which form Chrome takes. A real Chromium (/usr/bin/chromium, headless), its
// own temp folder, and a local fixture host (a name under .headers.test that the host resolver rules map to 127.0.0.1):
// no public site. The Chromium stops in the test's finally and at the process's exit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { CDPConnection } from "../src/cdp.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const HOST = "app.headers.test";

function site(): Promise<{ server: Server; port: number }> {
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end("<p>fixture</p>"); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

async function chromium(dir: string): Promise<CDPConnection> {
  const child = spawn(CHROMIUM, ["--headless=new", `--user-data-dir=${dir}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check",
    "--password-store=basic", `--host-resolver-rules=MAP ${HOST} 127.0.0.1, MAP * ~NOTFOUND`, "--disable-background-networking", "--disable-component-update", "about:blank"],
  { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir } });
  children.add(child);
  const url = await new Promise<string>((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error(`Chromium gave no DevTools endpoint: ${err.slice(-300)}`)), 30_000);
    child.stderr!.on("data", (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) { clearTimeout(t); resolve(m[1]); }
    });
    child.once("exit", (code) => { clearTimeout(t); reject(new Error(`Chromium exited (${code}): ${err.slice(-300)}`)); });
  });
  return CDPConnection.connect(url, 30_000);
}

test("Chrome takes binaryResponseHeaders as name: value lines with \\0 between them; name\\0value pairs set no header and no cookie (a real Chromium, a local fixture host)", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const dir = tempDir("fetch-binary-headers-");
  const { server, port } = await site();
  let cdp: CDPConnection | null = null;
  try {
    cdp = await chromium(dir);
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = cdp.waitForEvent("Page.loadEventFired", { sessionId, timeoutMs: 30_000 });
    await cdp.send("Page.navigate", { url: `http://${HOST}:${port}/` }, sessionId);
    await loaded;
    const forms: Record<string, string[]> = {
      lines: ["Content-Type: text/plain", "X-Probe: lines", "Set-Cookie: probe_lines=1; Path=/"],
      pairs: ["content-type", "text/plain", "x-probe", "pairs", "set-cookie", "probe_pairs=1; Path=/"],
    };
    const fulfilled: Record<string, string> = {};
    const c = cdp;
    c.on("Fetch.requestPaused", (p, sid) => {
      if (sid !== sessionId) return;
      const form = new URL(p.request.url).pathname.slice(1);
      const binaryResponseHeaders = Buffer.from(forms[form].join("\0")).toString("base64");
      c.send("Fetch.fulfillRequest", { requestId: p.requestId, responseCode: 200, binaryResponseHeaders, body: Buffer.from(form).toString("base64") }, sessionId)
        .then(() => { fulfilled[form] = "fulfilled"; }, (e: Error) => { fulfilled[form] = `error: ${e.message}`; void c.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "Failed" }, sessionId).catch(() => {}); });
    });
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: `http://${HOST}:${port}/lines` }, { urlPattern: `http://${HOST}:${port}/pairs` }] }, sessionId);
    const probe = async (form: string) => {
      const r = await c.send<{ result: { value: string } }>("Runtime.evaluate", { expression: `fetch("/${form}").then((r) => String(r.headers.get("x-probe")), (e) => "failed: " + e.message)`, awaitPromise: true, returnByValue: true }, sessionId);
      return r.result.value;
    };
    const got = { lines: await probe("lines"), pairs: await probe("pairs") };
    const cookies = (await cdp.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.cookie", returnByValue: true }, sessionId)).result.value;
    assert.deepEqual(fulfilled, { lines: "fulfilled", pairs: "fulfilled" }, "Chrome takes both calls");
    assert.equal(got.lines, "lines", "a name: value line sets the header");
    assert.equal(got.pairs, "null", "a name\\0value pair sets no header");
    assert.equal(cookies, "probe_lines=1", "only the line form's Set-Cookie sets a cookie");
  } finally {
    await cdp?.close().catch(() => {});
    stopAll();
    server.close();
  }
});
