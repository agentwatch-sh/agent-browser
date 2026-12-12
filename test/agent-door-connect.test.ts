// The client's connect limit on agent mode's endpoint (C11, the start at a use): the agent door holds an upgrade while
// the service starts the browser (a stopped repo profile's cold start), so a connection waits for the door's longest
// hold and its checks, then fails with the endpoint's own text. A fake door on a Unix socket and a fake clock.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { AgentBrowser } from "../src/browser.ts";
import { AGENT_DOOR_CONNECT_MS, DOOR_START_WAIT_MS } from "../src/cdp.ts";
import { ChromeUnreachableError } from "../src/errors.ts";
import { resolveOptions } from "../src/options.ts";
import { FIRST_USE_WAIT_MS, PROFILE_USE_WAIT_MS } from "../src/service/profiles/part.ts";
import { USE_WAIT_MS } from "../src/service/unit/part.ts";
import { signIns } from "../src/sign-in-cli.ts";
import { consumer, type Consumer } from "./helpers.ts";

/** A door that holds each upgrade until `answer()`; then it answers Browser.getVersion and AgentBrowser.signIns. */
async function door(t: TestContext, c: Consumer) {
  const sock = join(c.dir, "door.sock");
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const held: { req: IncomingMessage; socket: Duplex; head: Buffer }[] = [];
  let came!: () => void;
  const arrived = new Promise<void>((r) => { came = r; });
  const http = createServer((_req, res) => { res.statusCode = 404; res.end(); });
  http.on("upgrade", (req, socket, head) => { socket.on("error", () => {}); held.push({ req, socket, head }); came(); });
  await new Promise<void>((r) => http.listen(sock, r));
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      const result = m.method === "Browser.getVersion" ? { product: "FakeChrome/1.0" } : m.method === "AgentBrowser.signIns" ? { state: "none", signIns: [] } : {};
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    for (const h of held) h.socket.destroy();
    await new Promise<void>((r) => http.close(() => r()));
  });
  return {
    url: `ws+unix://${sock}:/devtools/browser/repo-check`,
    arrived,
    answer: () => { for (const h of held.splice(0)) if (!h.socket.destroyed) wss.handleUpgrade(h.req, h.socket, h.head, (ws) => wss.emit("connection", ws, h.req)); },
  };
}

/** The I/O of the real clock (the door's answer, the client's open and its calls) with the fake clock still. */
const settle = () => new Promise<void>((r) => setImmediate(r));
const until = async (f: () => boolean, what: string) => {
  for (let i = 0; i < 2000 && !f(); i++) await settle();
  assert.ok(f(), `waited too long for ${what}`);
};

test("the door's hold covers the service's longest wait for a start at a use: the shared Chrome's and a repo profile's first start", () => {
  assert.ok(DOOR_START_WAIT_MS >= USE_WAIT_MS, "the shared Chrome's start at a use");
  assert.ok(DOOR_START_WAIT_MS >= FIRST_USE_WAIT_MS, "a repo profile's first start");
  assert.ok(DOOR_START_WAIT_MS >= PROFILE_USE_WAIT_MS, "an agent's use of a repo profile: the folder's check, the cap's stop and any start");
  assert.ok(AGENT_DOOR_CONNECT_MS > DOOR_START_WAIT_MS, "the door's checks come on top of its hold");
});

for (const afterMs of [8_000, 60_000]) {
  test(`a door that answers the upgrade after ${afterMs / 1000} s (a stopped profile's cold start) connects`, async (t) => {
    const c = consumer();
    t.after(() => c.remove());
    const d = await door(t, c);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let failed = null as unknown;
    const connecting = AgentBrowser.connect(c.options({ cdpUrl: d.url }));
    connecting.catch((e) => { failed = e; });
    await d.arrived;
    t.mock.timers.tick(afterMs);
    await settle();
    assert.equal(failed, null, String(failed));
    d.answer();
    const b = await connecting;
    t.mock.timers.reset();
    await b.disconnect();
  });
}

test("a door that holds the upgrade past the client's limit: the endpoint's own text, at the limit and not before", async (t) => {
  const c = consumer();
  t.after(() => c.remove());
  const d = await door(t, c);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failed = null as unknown;
  const connecting = AgentBrowser.connect(c.options({ cdpUrl: d.url }));
  connecting.catch((e) => { failed = e; });
  await d.arrived;
  t.mock.timers.tick(AGENT_DOOR_CONNECT_MS - 1);
  await settle();
  assert.equal(failed, null, String(failed));
  t.mock.timers.tick(1);
  await until(() => failed !== null, "the client's end");
  const e: unknown = failed;
  assert.ok(e instanceof ChromeUnreachableError);
  assert.equal(e.message, `agent mode's endpoint did not answer (timed out connecting to ${d.url})`);
});

test("sign-ins: a door that answers the upgrade after 60 s gives the list", async (t) => {
  const c = consumer();
  t.after(() => c.remove());
  const d = await door(t, c);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let failed = null as unknown;
  const listing = signIns(resolveOptions(c.options({ cdpUrl: d.url })));
  listing.catch((e) => { failed = e; });
  await d.arrived;
  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(failed, null, String(failed));
  d.answer();
  assert.deepEqual(await listing, { ok: true, command: "sign-ins", state: "none", signIns: [] });
});
