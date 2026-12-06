// The relay's bound on what it holds for one client (C11, when a connection ends; the close `unread` of
// test/vectors/endpoint.json): a client that sends requests and does not read its replies is closed when its buffer would
// pass the limit, and the model ends the connection as at any close; a client that reads is never closed; the other
// connections go on. At a close (this one, and the others of the agent door), a client that does not read up to the
// close frame loses its socket after the relay's close wait. The tests use a small limit of their own (16 KiB) on the
// fake receiver of fake-bridge.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { WebSocket } from "ws";
import { harness, raw, until, type Harness } from "./fake-bridge.ts";

const endpointV = JSON.parse(readFileSync(new URL("./vectors/endpoint.json", import.meta.url), "utf8"));
const UNREAD: [number, string] = (({ code, reason }) => [code, reason])(endpointV.closes.find((c: { id?: string }) => c.id === "unread"));
const LIMIT = 16 * 1024;
/** The relay's close wait in the tests whose client reads again later. */
const WAIT = 10_000;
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
 * A spy on ws's own send, close and emit: the closes of the relay's sockets, each send on one of them after its close,
 * the relay's sockets that it closed, and the ids of the messages that ws gave the relay on one of them after its close.
 */
function spyRelaySockets(): { closes: [number, string][]; sendsAfterClose: () => number; idsReadAfterClose: () => number[]; sockets: WebSocket[]; restore: () => void } {
  type Ws = WebSocket & { _isServer?: boolean };
  type Fn = (this: Ws, ...a: unknown[]) => unknown;
  const proto = WebSocket.prototype as unknown as { send: Fn; close: Fn; emit: Fn };
  const { send, close, emit } = proto;
  const ownEmit = Object.hasOwn(proto, "emit");
  const closed = new WeakSet<Ws>(), closes: [number, string][] = [], sockets: WebSocket[] = [];
  let after = 0;
  const read: number[] = [];
  proto.close = function (...a) { if (this._isServer) { closed.add(this); sockets.push(this); closes.push([a[0] as number, String(a[1])]); } return close.apply(this, a); };
  proto.send = function (...a) { if (closed.has(this)) after++; return send.apply(this, a); };
  proto.emit = function (...a) { if (a[0] === "message" && closed.has(this)) read.push(JSON.parse(String(a[1])).id); return emit.apply(this, a); };
  return { closes, sendsAfterClose: () => after, idsReadAfterClose: () => read, sockets, restore: () => {
    proto.send = send; proto.close = close;
    if (ownEmit) proto.emit = emit; else delete (proto as { emit?: Fn }).emit;
  } };
}

test("a client that sends requests and does not read its replies is closed with the contract's code and reason; the model ends its session and frees its tab; another client goes on", async () => {
  const h = await harness({ maxBuffered: LIMIT, closeWaitMs: WAIT });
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
      // The relay still reads these until its close wait ends: each would open a window if the model took it.
      for (let i = 0; i < 200; i++) slow.ws!.send(JSON.stringify({ id: 90_000 + i, method: "Target.createTarget", params: { url: "about:blank" } }));
      await until(() => spy.idsReadAfterClose().filter((id) => id >= 90_000).length === 200, "the relay's read of the messages after the close");
    } finally { spy.restore(); }
    // The bridge keeps the order of its ops with no tab: this window comes after any window of those messages.
    await other.send("Target.createTarget", { url: "about:blank" });
    assert.deepEqual(spy.closes, [UNREAD], "the relay closed one socket");
    assert.equal(spy.sendsAfterClose(), 0, "no send after the close");
    assert.equal(h.fake.sent("windows.create").length, windowsAtClose + 1, "no op of the closed connection's messages");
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
  const h = await harness({ maxBuffered: LIMIT, closeWaitMs: WAIT });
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

test("at a close, a client that does not read up to the close frame loses its socket after the close wait: the relay holds its bytes no longer", async () => {
  const wait = 100;
  const h = await harness({ maxBuffered: LIMIT, closeWaitMs: wait });
  try {
    await h.ready();
    const slow = await raw(h.url("s1"));
    const spy = spyRelaySockets();
    try { await flood(h, slow.ws!); } finally { spy.restore(); }
    assert.deepEqual(spy.closes, [UNREAD], "the relay closed one socket");
    const [mine] = spy.sockets;
    // ws's default close timer would end the socket only after 30 s.
    await until(() => mine.readyState === WebSocket.CLOSED, "the relay's end of the socket", 20 * wait);
    assert.equal(h.relay.model.connectionCount, 0);
    // The close frame reaches the client only when the socket's buffers took it in before the end (it depends on the box).
    const [code] = await readAgain(slow.ws!, slow.closed);
    assert.ok(code === 1006 || code === UNREAD[0], `the client's close: ${code}`);
  } finally { await h.close(); }
});

test("each other close of the agent door has the same close wait: a client that does not read after the close of control off loses its socket", async () => {
  const wait = 100;
  const h = await harness({ closeWaitMs: wait });
  try {
    await h.ready();
    const slow = await raw(h.url("s1"));
    (slow.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    const spy = spyRelaySockets();
    try { assert.equal(h.relay.closeForControlOff(), 1); } finally { spy.restore(); }
    const [mine] = spy.sockets;
    await until(() => mine.readyState === WebSocket.CLOSED, "the relay's end of the socket", 20 * wait);
    const off = endpointV.closes.find((c: { id?: string }) => c.id === "controlOff");
    assert.deepEqual(await readAgain(slow.ws!, slow.closed), [off.code, off.reason]);
  } finally { await h.close(); }
});
