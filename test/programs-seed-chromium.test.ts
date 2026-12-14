// The seed of a program's profile with the cookies of a real Chromium (C12, the programs: the sign-in; the repo profiles:
// the cookie rule): the copy takes only the hosts of the key's entry in seed_hosts that are the item's, and only with
// sign_in seed; by the cookie rule it takes the cookie of a parent domain of such a host too; and the write's check drops
// the box's own cookies (a name of box.cookie_names, a name that starts with agentwatch). A real Chromium
// (/usr/bin/chromium, headless) on a short temp folder, and a local fixture host that the host resolver rules map to
// 127.0.0.1: no public site. The Chromium stops in the test's finally and at the process's exit.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { seedImports, type CdpCookie } from "../src/service/profiles/seed.ts";
import { checkPayload } from "../src/service/signin/payload.ts";
import { ProgramsPart } from "../src/service/programs/part.ts";
import { programKey } from "../src/service/programs/item.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const APP = "app.prog.test", OTHER = "other.test";
const BOX = { hosts: ["box.example"], cookie_names: ["box_login"] };

/** The fixture: /set on the app's host sets a host-only cookie, a cookie of its parent domain and two of the box's own; on the other host one cookie. */
function site(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const host = String(req.headers.host ?? "").split(":")[0];
    const cookies = host === APP
      ? ["sid=made-up-sid; Path=/", "pref=made-up-pref; Domain=prog.test; Path=/", "agentwatch_tok=made-up-tok; Path=/", "box_login=made-up-login; Path=/"]
      : ["other=made-up-other; Path=/"];
    res.writeHead(200, { "content-type": "text/plain", "set-cookie": cookies });
    res.end("set");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port })));
}

const children = new Set<ChildProcess>();
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid!, "SIGKILL"); } catch {} } children.clear(); };
process.on("exit", stopAll);

async function chromium(dir: string): Promise<CDPConnection> {
  const child = spawn(CHROMIUM, ["--headless=new", `--user-data-dir=${dir}`, "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1", "--no-first-run", "--no-default-browser-check",
    "--password-store=basic", `--host-resolver-rules=MAP ${APP} 127.0.0.1, MAP ${OTHER} 127.0.0.1, MAP * ~NOTFOUND`, "--disable-background-networking", "--disable-component-update", "about:blank"],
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

async function visit(cdp: CDPConnection, url: string): Promise<void> {
  const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Page.enable", {}, sessionId);
  const loaded = cdp.waitForEvent("Page.loadEventFired", { sessionId, timeoutMs: 30_000 });
  await cdp.send("Page.navigate", { url }, sessionId);
  await loaded;
  await cdp.send("Target.closeTarget", { targetId });
}

const item = (name: string, sign_in: "seed" | "send" | "none") => ({
  name, scope: `prog.${name}`, key: programKey(name), unit: `${name}.service`, exe: "/usr/bin/node", argv: ["/usr/bin/node", "/opt/example/worker.js"], hosts: [APP], sign_in,
});

test("a program's seed from a real Chromium's cookies: only the item's hosts of the entry (the cookie of a parent domain too, no other site's), with sign_in seed only, and the write's check drops the box's own cookies", { skip: !existsSync(CHROMIUM) || process.platform !== "linux", timeout: 120_000 }, async () => {
  const dir = tempDir("prog-seed-");
  const { server, port } = await site();
  let cdp: CDPConnection | null = null;
  try {
    cdp = await chromium(join(dir, "shared"));
    await visit(cdp, `http://${APP}:${port}/set`);
    await visit(cdp, `http://${OTHER}:${port}/set`);
    const cookies = (await cdp.send<{ cookies: CdpCookie[] }>("Storage.getCookies", {})).cookies;
    assert.deepEqual(cookies.map((c) => c.name).sort(), ["agentwatch_tok", "box_login", "other", "pref", "sid"], "the shared profile holds each cookie");
    const part = new ProgramsPart({ feature: true, log: () => {}, kind: "unit" });
    const seed = item("seeded", "seed"), sender = item("sender", "send"), none = item("nothing", "none");
    part.setSessions({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [], remote: [], box: BOX, programs: [seed, sender, none] } as any);
    const entry = [APP, OTHER];
    assert.deepEqual(part.seedHosts(seed.key, entry), [APP], "the entry's hosts that are the item's");
    for (const x of [sender, none]) assert.deepEqual(part.seedHosts(x.key, entry), [], `${x.sign_in}: no copy`);
    const imports = seedImports(cookies, part.seedHosts(seed.key, entry));
    assert.deepEqual(imports.map((i) => i.domain), ["prog.test"], "one import under the parent domain");
    const checked = imports.map((i) => checkPayload(i.payload, BOX.hosts, BOX.cookie_names));
    assert.deepEqual(checked.flatMap((c) => c.state.cookies.map((k) => k.name)).sort(), ["pref", "sid"], "the app's cookie and its parent domain's; no other site's");
    assert.equal(checked.reduce((n, c) => n + c.dropped, 0), 2, "the box's own cookies are dropped");
  } finally {
    await cdp?.close().catch(() => {});
    stopAll();
    server.close();
  }
});
