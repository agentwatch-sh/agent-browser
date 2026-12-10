// The operator's view of a tab on a real Chromium (/usr/bin/chromium, headless; C11, "The operator's view and input in an
// agent's tab"): the screencast with the model's own parameters gives JPEG frames with the viewport's size, and the CDP
// calls of the service's inputCall (src/service/view.ts) click a checkbox, type, press a key and wheel on a local page,
// with trusted events. A local page on 127.0.0.1 only, one short temp folder, no public site, no real captcha. The
// Chromium stops in the test's finally and at the process's exit, and the test checks that no process is left.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { CDPConnection } from "../src/cdp.ts";
import { VIEW_SCREENCAST } from "../src/relay/model.ts";
import { inputCall } from "../src/service/view.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:3000px">
<input id="c" type="checkbox" style="position:absolute;left:100px;top:100px;width:40px;height:40px">
<input id="t" type="text" style="position:absolute;left:300px;top:100px;width:200px;height:30px">
<script>
window.seen = [];
const note = (e) => window.seen.push([e.type, e.isTrusted, e.key || ""].join(":"));
document.getElementById("c").addEventListener("click", note);
document.addEventListener("keydown", note);
</script>`;

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

async function chromium(dir: string): Promise<{ cdp: CDPConnection; child: ChildProcess }> {
  const child = spawn(CHROMIUM, ["--headless=new", `--user-data-dir=${dir}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check",
    "--password-store=basic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-background-networking", "--disable-component-update", "--window-size=800,600", "about:blank"],
  { detached: true, stdio: ["ignore", "ignore", "pipe"], env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: dir } });
  children.add(child);
  const url = await new Promise<string>((resolve, reject) => {
    let err = "";
    const t = setTimeout(() => reject(new Error(`Chromium gave no DevTools endpoint: ${err.slice(-300)}`)), 30_000);
    child.stderr!.on("data", (d) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) { clearTimeout(t); resolve(m[1]); } });
    child.once("exit", (code) => { clearTimeout(t); reject(new Error(`Chromium exited (${code}): ${err.slice(-300)}`)); });
  });
  return { cdp: await CDPConnection.connect(url, 30_000), child };
}

const leftover = (dir: string): string => { try { return execFileSync("pgrep", ["-af", dir], { encoding: "utf8" }); } catch { return ""; } };

test("a real Chromium: the view's screencast gives JPEG frames with the viewport's size, and the service's input calls click, type, press and scroll with trusted events", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 90_000 }, async () => {
  const dir = tempDir("tv-");
  const server = createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  let started: Awaited<ReturnType<typeof chromium>> | null = null;
  try {
    started = await chromium(dir);
    const { cdp } = started;
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await cdp.send("Page.enable", {}, sessionId);
    const loaded = cdp.waitForEvent("Page.loadEventFired", { sessionId, timeoutMs: 30_000 });
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${port}/` }, sessionId);
    await loaded;

    let last: { data: string; w: number; h: number } | null = null, frames = 0;
    cdp.on("Page.screencastFrame", (p, sid) => {
      if (sid !== sessionId) return;
      frames++;
      last = { data: p.data, w: Math.round(p.metadata.deviceWidth), h: Math.round(p.metadata.deviceHeight) };
      void cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sessionId).catch(() => {});
    });
    await cdp.send("Page.startScreencast", { ...VIEW_SCREENCAST }, sessionId);
    const deadline = Date.now() + 15_000;
    while (frames === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    assert.ok(frames > 0 && last, "a frame came");
    const f = last as { data: string; w: number; h: number };
    assert.deepEqual([...Buffer.from(f.data, "base64").subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG");
    const inner = (await cdp.send<{ result: { value: number[] } }>("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }, sessionId)).result.value;
    assert.deepEqual([f.w, f.h], inner, "the frame's w and h are the viewport's CSS size, the space of the input");

    const send = async (event: Record<string, unknown>, held = 0) => { const c = inputCall(event, f.w, f.h, held); await cdp.send(c.method, c.params, sessionId); };
    const evalIn = async (expression: string) => (await cdp.send<{ result: { value: unknown } }>("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result.value;

    await send({ kind: "mouse", type: "move", x: 120, y: 120 });
    await send({ kind: "mouse", type: "down", x: 120, y: 120, button: "left" });
    await send({ kind: "mouse", type: "up", x: 120, y: 120, button: "left" }, 1);
    assert.equal(await evalIn("document.getElementById('c').checked"), true, "the click ticked the box");
    await send({ kind: "mouse", type: "down", x: 350, y: 115, button: "left" });
    await send({ kind: "mouse", type: "up", x: 350, y: 115, button: "left" }, 1);
    await send({ kind: "key", type: "text", text: "hi" });
    assert.equal(await evalIn("document.getElementById('t').value"), "hi", "the text went into the focused field");
    await send({ kind: "key", type: "down", key: "Enter" });
    await send({ kind: "key", type: "up", key: "Enter" });
    await send({ kind: "mouse", type: "wheel", x: 400, y: 300, dx: 0, dy: 300 });
    const deadlineScroll = Date.now() + 5000;
    while ((await evalIn("scrollY")) === 0 && Date.now() < deadlineScroll) await new Promise((r) => setTimeout(r, 25));
    assert.ok((await evalIn("scrollY")) as number > 0, "the wheel scrolled the page");
    const seen = (await evalIn("window.seen")) as string[];
    assert.ok(seen.includes("click:true:"), `a trusted click: ${seen.join()}`);
    assert.ok(seen.includes("keydown:true:Enter"), `a trusted Enter: ${seen.join()}`);
    assert.equal(await evalIn("location.href"), `http://127.0.0.1:${port}/`, "no navigation");
    await cdp.send("Page.stopScreencast", {}, sessionId);
  } finally {
    stopAll();
    if (started) await Promise.race([new Promise((r) => started!.child.once("exit", r)), new Promise((r) => setTimeout(r, 5000))]);
    await new Promise<void>((r) => server.close(() => r()));
  }
  for (let i = 0; i < 100 && leftover(dir) !== ""; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(leftover(dir), "", "no Chromium process of this folder is left");
});
