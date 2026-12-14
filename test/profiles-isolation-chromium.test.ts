// Two repo profiles are two Chromes on two folders (C12, the repo profiles; the per-repo profiles design, 4.9): a cookie
// that a site sets in profile A is not readable in profile B. And the seed's read (C12, the seed): Storage.getCookies
// with no browser context, on a page session of an incognito context, gives the cookies of the default context. A real Chromium (/usr/bin/chromium, headless), two
// user-data-dirs, and a local fixture host (a name under .isolation.test that the host resolver rules map to
// 127.0.0.1): no public site. Each Chromium stops in the test's finally and at the process's exit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const HOST = "app.isolation.test";
const SID = "made-up-session-7f3a";

/** A fixture site: /set sets a cookie, /read shows the Cookie header that the request had. */
function site(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    if (req.url === "/set") { res.writeHead(200, { "content-type": "text/plain", "set-cookie": `sid=${SID}; Path=/; HttpOnly; Max-Age=3600` }); res.end("set"); return; }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`cookie:${req.headers.cookie ?? ""}`);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

/** A headless Chromium on its own folder; its browser endpoint. */
async function chromium(dir: string, port: number): Promise<{ child: ChildProcess; cdp: CDPConnection }> {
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
  void port;
  return { child, cdp: await CDPConnection.connect(url, 30_000) };
}

/** The text of `path` on the fixture site, in a new tab of that Chromium. */
async function page(cdp: CDPConnection, port: number, path: string): Promise<string> {
  const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);
  const loaded = cdp.waitForEvent("Page.loadEventFired", { sessionId, timeoutMs: 30_000 });
  await cdp.send("Page.navigate", { url: `http://${HOST}:${port}${path}` }, sessionId);
  await loaded;
  const r = await cdp.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.body.innerText", returnByValue: true }, sessionId);
  await cdp.send("Target.closeTarget", { targetId });
  return r.result.value;
}

test("a cookie that a site sets in profile A is not readable in profile B (two real Chromium instances, two folders, a local fixture host)", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const dir = tempDir("profiles-isolation-");
  const { server, port } = await site();
  const opened: CDPConnection[] = [];
  try {
    const a = await chromium(join(dir, "a"), port);
    opened.push(a.cdp);
    const b = await chromium(join(dir, "b"), port);
    opened.push(b.cdp);
    assert.equal(await page(a.cdp, port, "/set"), "set");
    assert.equal(await page(a.cdp, port, "/read"), `cookie:sid=${SID}`, "profile A sends its own cookie");
    assert.equal(await page(b.cdp, port, "/read"), "cookie:", "profile B sends none");
    const inA = await a.cdp.send<{ cookies: { name: string }[] }>("Storage.getCookies", {});
    const inB = await b.cdp.send<{ cookies: { name: string }[] }>("Storage.getCookies", {});
    assert.ok(inA.cookies.some((c) => c.name === "sid"));
    assert.ok(!inB.cookies.some((c) => c.name === "sid"), "profile B's cookie store holds no cookie of A");
  } finally {
    for (const c of opened) await c.close().catch(() => {});
    stopAll();
    server.close();
  }
});

test("the seed's read: Storage.getCookies with no browser context on a page session of an incognito tab gives the default context's cookies, not the incognito ones", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const dir = tempDir("profiles-seed-read-");
  const { server, port } = await site();
  let cdp: CDPConnection | null = null;
  try {
    const a = await chromium(join(dir, "shared"), port);
    cdp = a.cdp;
    assert.equal(await page(cdp, port, "/set"), "set", "a cookie in the default context");
    const { browserContextId } = await cdp.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const r = await cdp.send<{ cookies: { name: string; value: string; domain: string }[] }>("Storage.getCookies", {}, sessionId);
    assert.ok(r.cookies.some((c) => c.name === "sid" && c.value === SID && c.domain === HOST), JSON.stringify(r.cookies.map((c) => c.name)));
    const own = await cdp.send<{ cookies: unknown[] }>("Storage.getCookies", { browserContextId });
    assert.deepEqual(own.cookies, [], "the incognito context holds none");
  } finally {
    await cdp?.close().catch(() => {});
    stopAll();
    server.close();
  }
});

// C12, the session cookies across a stop: the set of the kept session cookies is the travel's Storage.setCookies form
// (cookieParams) on a page session of an incognito tab, as the profile's own-tab session runs it.
test("the session cookies across a stop: a clean stop of Chromium drops a session cookie and keeps a persistent one; Storage.setCookies of cookieParams on a page session of an incognito tab sets the session cookie again in the default context, still a session cookie", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const { cookieParams } = await import("../src/service/travel/bundle.ts");
  const dir = join(tempDir("profiles-session-"), "p");
  const { server, port } = await site();
  let cdp: CDPConnection | null = null;
  const names = async (c: CDPConnection) => ((await c.send<{ cookies: { name: string; session: boolean }[] }>("Storage.getCookies", {})).cookies).map((x) => `${x.name}:${x.session}`).sort();
  const ownTab = async (c: CDPConnection) => {
    const { browserContextId } = await c.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const { targetId } = await c.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId });
    return { browserContextId, sessionId: (await c.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true })).sessionId };
  };
  const SESSION = { name: "made-up-sess", value: "made-up-sess-value", domain: HOST, path: "/", secure: false, httpOnly: true, session: true };
  const KEPT = { name: "made-up-keep", value: "made-up-keep-value", domain: ".isolation.test", path: "/", secure: false, httpOnly: false, session: false, expires: 2_000_000_000 };
  try {
    let a = await chromium(dir, port);
    cdp = a.cdp;
    let t = await ownTab(cdp);
    await cdp.send("Storage.setCookies", { cookies: cookieParams([SESSION, KEPT]) }, t.sessionId);
    assert.deepEqual(await names(cdp), ["made-up-keep:false", "made-up-sess:true"], "both in the default context");
    assert.deepEqual((await cdp.send<{ cookies: unknown[] }>("Storage.getCookies", { browserContextId: t.browserContextId })).cookies, [], "none in the incognito context");
    const exited = new Promise((r) => a.child.once("exit", r));
    await cdp.send("Browser.close", {}).catch(() => {});
    await exited;
    await cdp.close().catch(() => {});
    a = await chromium(dir, port);
    cdp = a.cdp;
    assert.deepEqual(await names(cdp), ["made-up-keep:false"], "the clean stop dropped the session cookie");
    t = await ownTab(cdp);
    await cdp.send("Storage.setCookies", { cookies: cookieParams([SESSION]) }, t.sessionId);
    assert.deepEqual(await names(cdp), ["made-up-keep:false", "made-up-sess:true"], "set again, still a session cookie");
    const sent = (await page(cdp, port, "/read")).replace(/^cookie:/, "").split("; ").sort();
    assert.deepEqual(sent, ["made-up-keep=made-up-keep-value", "made-up-sess=made-up-sess-value"], "the site gets both");
  } finally {
    await cdp?.close().catch(() => {});
    stopAll();
    server.close();
  }
});
