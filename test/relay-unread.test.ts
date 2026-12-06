// The relay's bound on what it holds for one client (C11, when a connection ends; the close `unread` of
// test/vectors/endpoint.json): a client that sends requests and does not read its replies is closed when its buffer would
// pass the limit, and the model ends the connection as at any close; a client that reads is never closed; the other
// connections go on; a client that does not read up to the close frame within the grace loses its socket. The tests use
// small limits of their own (16 KiB, and 512 KiB for the grace) on the fake receiver of fake-bridge.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WebSocket } from "ws";
import { harness, raw, until, type Harness } from "./fake-bridge.ts";

const endpointV = JSON.parse(readFileSync(new URL("./vectors/endpoint.json", import.meta.url), "utf8"));
const UNREAD: [number, string] = (({ code, reason }) => [code, reason])(endpointV.closes.find((c: { id?: string }) => c.id === "unread"));
const LIMIT = 16 * 1024;
/** The relay's wait for the client to read up to the close frame, in the tests whose client reads again later. */
const GRACE = 10_000;
/** The most requests that a test sends to a client that does not read: about 5 MB of replies with no bound. */
const MAX_SENT = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One call on a raw connection that reads: its answer. */
function call(ws: WebSocket, id: number, method: string, params: object = {}): Promise<any> {
  return new Promise((resolve) => {
    const on = (d: unknown) => { const m = JSON.parse(String(d)); if (m.id === id) { ws.off("message", on); resolve(m.result ?? m); } };
    ws.on("message", on);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** The client stops reading, then sends Browser.getVersion until the model no longer has its connection: the requests sent. */
async function flood(h: Harness, ws: WebSocket): Promise<number> {
  const open = h.relay.model.connectionCount;
  (ws as unknown as { _socket: { pause(): void } })._socket.pause();
  let n = 0;
  while (h.relay.model.connectionCount === open && n < MAX_SENT) {
    for (let i = 0; i < 200; i++) ws.send(JSON.stringify({ id: 10_000 + n++, method: "Browser.getVersion" }));
    await sleep(2);
  }
  return n;
}

/** The client reads again: the replies that the relay had sent before its close, then the close itself. */
function readAgain(ws: WebSocket, closed: Promise<[number, string]>): Promise<[number, string]> {
  (ws as unknown as { _socket: { resume(): void } })._socket.resume();
  return closed;
}

/**
 * A spy on ws's own send and close: the closes of the relay's sockets, each send on one of them after its close, and
 * the relay's sockets that it closed.
 */
function spyRelaySockets(): { closes: [number, string][]; sendsAfterClose: () => number; sockets: WebSocket[]; restore: () => void } {
  type Ws = WebSocket & { _isServer?: boolean };
  const proto = WebSocket.prototype as unknown as { send: (this: Ws, ...a: unknown[]) => void; close: (this: Ws, ...a: unknown[]) => void };
  const { send, close } = proto;
  const closed = new WeakSet<Ws>(), closes: [number, string][] = [], sockets: WebSocket[] = [];
  let after = 0;
  proto.close = function (...a) { if (this._isServer) { closed.add(this); sockets.push(this); closes.push([a[0] as number, String(a[1])]); } return close.apply(this, a); };
  proto.send = function (...a) { if (closed.has(this)) after++; return send.apply(this, a); };
  return { closes, sendsAfterClose: () => after, sockets, restore: () => { proto.send = send; proto.close = close; } };
}

test("a client that sends requests and does not read its replies is closed with the contract's code and reason; the model ends its session and frees its tab; another client goes on", async () => {
  const h = await harness({ maxBuffered: LIMIT, unreadGraceMs: GRACE });
  try {
    await h.ready();
    const other = await h.connect("s1");
    const mine = await other.send("Target.createTarget", { url: "about:blank" });
    const { sessionId: otherSession } = await other.send("Target.attachToTarget", { targetId: mine.targetId, flatten: true });
    const otherTab = [...h.fake.tabs.values()].find((t) => t.targetId === mine.targetId)!;
    const slow = await raw(h.url("s1"));
    const { targetId } = await call(slow.ws!, 1, "Target.createTarget", { url: "about:blank" });
    assert.equal(typeof (await call(slow.ws!, 2, "Target.attachToTarget", { targetId, flatten: true })).sessionId, "string");
    const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
    assert.equal(h.relay.model.connectionCount, 2);
    // A tab made with no auto-attach is detached once at its start.
    const detaches = (id: number) => h.fake.sent("debugger.detach").filter((r) => r.args[0] === id).length;
    const before = { mine: detaches(tab.id), other: detaches(otherTab.id) };

    const spy = spyRelaySockets();
    let sent: number, windowsAtClose: number;
    try {
      sent = await flood(h, slow.ws!);
      windowsAtClose = h.fake.sent("windows.create").length;
      // The relay still reads these until its grace ends: each would open a window if the model took it.
      for (let i = 0; i < 200; i++) slow.ws!.send(JSON.stringify({ id: 90_000 + i, method: "Target.createTarget", params: { url: "about:blank" } }));
      await sleep(50);
    } finally { spy.restore(); }
    assert.deepEqual(spy.closes, [UNREAD], "the relay closed one socket");
    assert.equal(spy.sendsAfterClose(), 0, "no send after the close");
    assert.equal(h.fake.sent("windows.create").length, windowsAtClose, "no op of the closed connection's messages");
    assert.equal(h.relay.model.connectionCount, 1, `the model ended the connection that did not read (${sent} requests sent)`);
    assert.ok(h.logs.some((l) => /^relay: connection \d+: its client did not read its replies; the relay closes it$/.test(l)), h.logs.join("\n"));
    await until(() => detaches(tab.id) > before.mine, "the detach of the closed connection's tab");
    assert.equal(typeof (await other.send("Target.attachToTarget", { targetId, flatten: true })).sessionId, "string", "the tab is free");
    assert.equal(detaches(otherTab.id), before.other, "the other client's tab stays attached");
    await other.send("Runtime.evaluate", { expression: "1" }, otherSession);
    assert.equal((await other.send("Browser.getVersion")).product, "Chrome/1.0.0.0");

    assert.deepEqual(await readAgain(slow.ws!, slow.closed), UNREAD);
  } finally { await h.close(); }
});

test("a client that reads is never closed, also when its replies pass the limit many times over, while a client beside it that does not read is", async () => {
  const h = await harness({ maxBuffered: LIMIT, unreadGraceMs: GRACE });
  try {
    await h.ready();
    const reader = await h.connect("s1");
    const slow = await raw(h.url("s2"));
    let bytes = 0;
    // Each round's replies stay below the limit; all the rounds' replies pass it many times over.
    const read = async (rounds: number) => {
      for (let r = 0; r < rounds; r++) {
        const answers = await Promise.all(Array.from({ length: 40 }, () => reader.send("Browser.getVersion")));
        bytes += answers.reduce((n, a) => n + JSON.stringify(a).length, 0);
      }
    };
    const [, sent] = await Promise.all([read(40), flood(h, slow.ws!)]);
    assert.ok(sent < MAX_SENT, "the client that does not read is closed");
    await read(10);
    assert.ok(bytes > 20 * LIMIT, `the replies of the client that reads: ${bytes} bytes`);
    assert.equal(h.relay.model.connectionCount, 1, "the client that reads stays");
    assert.equal(h.logs.filter((l) => l.includes("did not read its replies")).length, 1, "one close only");
    assert.deepEqual(await readAgain(slow.ws!, slow.closed), UNREAD);
  } finally { await h.close(); }
});

test("a client that does not read up to the close frame within the grace loses its socket: the relay holds its bytes no longer, and the client sees no close frame", async () => {
  const grace = 100;
  // Above what the socket's kernel buffers and the client's own read buffer take in after the close (some 300 KB here):
  // with less, the close frame reaches the client within the grace.
  const h = await harness({ maxBuffered: 512 * 1024, unreadGraceMs: grace });
  try {
    await h.ready();
    const slow = await raw(h.url("s1"));
    const spy = spyRelaySockets();
    try { await flood(h, slow.ws!); } finally { spy.restore(); }
    assert.deepEqual(spy.closes, [UNREAD], "the relay closed one socket");
    const [mine] = spy.sockets;
    // ws's own close timer would end the socket only after 30 s.
    await until(() => mine.readyState === WebSocket.CLOSED, "the relay's end of the socket", 20 * grace);
    assert.equal(h.relay.model.connectionCount, 0);
    const [code] = await readAgain(slow.ws!, slow.closed);
    assert.equal(code, 1006, "the connection ends with no close frame");
  } finally { await h.close(); }
});
