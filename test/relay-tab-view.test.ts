// The model's side of the operator's view of an agent's tab (C11, "The operator's view and input in an agent's tab";
// src/relay/model.ts, viewPort), against the fake receiver of fake-bridge.ts: the tab by its target id, the screencast
// on the tab's own session, the frames (acknowledged, to the sink, never to a client), the refusal of a client's own
// screencast calls, the ends, and the input through the way of a client's call.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { CDPConnection } from "../src/cdp.ts";
import { VIEW_REFUSED, VIEW_SCREENCAST, type ViewFrame, type ViewSink } from "../src/relay/model.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";

/** A page of the connection's own, with its tab of the fake. */
async function page(h: Harness, c: CDPConnection) {
  await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const attached = c.waitForEvent("Target.attachedToTarget");
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  const ev = await attached;
  return { targetId: targetId as string, sessionId: ev.sessionId as string, tab: [...h.fake.tabs.values()].find((t) => t.targetId === targetId)! };
}

function sink() {
  const frames: ViewFrame[] = [], ends: string[] = [];
  const s: ViewSink = { frame: (f) => { frames.push(f); }, end: (r) => { ends.push(r); } };
  return { s, frames, ends };
}

const frameEvent = (h: Harness, tabId: number, sessionId: number, data = "QUJD", w = 1280, h2 = 720) =>
  h.fake.emit("debugger.onEvent", { source: { tabId }, method: "Page.screencastFrame", params: { data, sessionId, metadata: { deviceWidth: w, deviceHeight: h2, offsetTop: 0, pageScaleFactor: 1 } } });
const sentOn = (h: Harness, tabId: number, method: string) => h.fake.sent("debugger.sendCommand", method).filter((r) => r.args[0].tabId === tabId);

async function ready(opts: { stage?: boolean } = {}) {
  const h = await harness({ stage: false, ...opts });
  await h.ready();
  const c = await h.connect("s1");
  const p = await page(h, c);
  return { h, c, p, port: h.relay.model.viewPort() };
}

test("tab: a tab of the scope by its target id; another scope's tab, an unknown id and a hidden tab are null", async () => {
  const { h, p, port } = await ready();
  try {
    assert.equal(port.tab("s1", p.targetId), p.tab.id);
    assert.equal(port.tab("s2", p.targetId), null, "another scope");
    assert.equal(port.tab("s1", "NOSUCHTARGET"), null, "an unknown id");
    assert.equal(port.notReady(), null);
    h.relay.model.actPort().hide(p.tab.id);
    assert.equal(port.tab("s1", p.targetId), null, "a hidden tab");
  } finally { await h.close(); }
});

test("start: Page.startScreencast on the tab's own session with C11's parameters; a frame is acknowledged at once, goes to the sink, and no client gets it", async () => {
  const { h, c, p, port } = await ready();
  try {
    const seen: unknown[] = [];
    c.on("Page.screencastFrame", (e) => { seen.push(e); });
    const k = sink();
    await port.start(p.tab.id, k.s);
    const started = sentOn(h, p.tab.id, "Page.startScreencast");
    assert.equal(started.length, 1);
    assert.deepEqual(started[0].args[0], { tabId: p.tab.id }, "the tab's own session, no child");
    assert.deepEqual(started[0].args[2], { ...VIEW_SCREENCAST });
    assert.deepEqual(VIEW_SCREENCAST, { format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 });
    frameEvent(h, p.tab.id, 7, "QUJD", 1280.4, 719.6);
    await until(() => k.frames.length === 1, "the frame");
    assert.deepEqual(k.frames[0], { data: "QUJD", w: 1280, h: 720 });
    const acks = sentOn(h, p.tab.id, "Page.screencastFrameAck");
    assert.equal(acks.length, 1);
    assert.deepEqual(acks[0].args[2], { sessionId: 7 });
    // A frame with no data or no size is acknowledged and dropped.
    h.fake.emit("debugger.onEvent", { source: { tabId: p.tab.id }, method: "Page.screencastFrame", params: { sessionId: 8, metadata: { deviceWidth: 10, deviceHeight: 10 } } });
    frameEvent(h, p.tab.id, 9, "QUJD", 0, 0);
    await until(() => sentOn(h, p.tab.id, "Page.screencastFrameAck").length === 3, "the acks");
    assert.equal(k.frames.length, 1);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(seen, [], "no client got a frame");
    assert.equal(h.logs.some((l) => l.includes("QUJD")), false, "no log line holds a frame");
  } finally { await h.close(); }
});

test("while a view runs, a client's Page.startScreencast, Page.stopScreencast and Page.screencastFrameAck are refused with C11's text, and go again after the stop", async () => {
  const { h, c, p, port } = await ready();
  try {
    const k = sink();
    await port.start(p.tab.id, k.s);
    for (const [method, params] of [["Page.startScreencast", { format: "png" }], ["Page.stopScreencast", {}], ["Page.screencastFrameAck", { sessionId: 1 }]] as const) {
      await assert.rejects(c.send(method, params, p.sessionId), (e: Error) => e.message.includes(VIEW_REFUSED), method);
    }
    assert.equal(sentOn(h, p.tab.id, "Page.startScreencast").length, 1, "only the view's own start reached Chrome");
    assert.equal(VIEW_REFUSED, "Not available in the agent browser: the operator's view of this tab runs (the captcha click).");
    port.stop(p.tab.id, k.s);
    await until(() => sentOn(h, p.tab.id, "Page.stopScreencast").length === 1, "the view's stop");
    await c.send("Page.startScreencast", { format: "png" }, p.sessionId);
    assert.equal(sentOn(h, p.tab.id, "Page.startScreencast").length, 2, "a client's call passes after the stop");
    // A frame after the stop goes to the client's way, not to the old sink.
    frameEvent(h, p.tab.id, 3);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(k.frames.length, 0);
    assert.deepEqual(k.ends, [], "a stop that the service asked for calls no end");
  } finally { await h.close(); }
});

test("a start that fails leaves no view: the error comes back, and a client's screencast calls go through", async () => {
  const { h, c, p, port } = await ready();
  try {
    h.fake.command = (_t, method) => (method === "Page.startScreencast" ? { error: "not allowed" } : undefined);
    const k = sink();
    await assert.rejects(port.start(p.tab.id, k.s));
    h.fake.command = () => undefined;
    await c.send("Page.stopScreencast", {}, p.sessionId);
  } finally { await h.close(); }
});

test("the view ends with the tab (its close) and with the link, each once, with its reason", async () => {
  const { h, c, p, port } = await ready();
  try {
    const gone = sink();
    await port.start(p.tab.id, gone.s);
    await c.send("Target.closeTarget", { targetId: p.targetId });
    await until(() => gone.ends.length === 1, "the end of the closed tab's view");
    assert.deepEqual(gone.ends, ["tab_gone"]);
    const q = await page(h, c);
    const cut = sink();
    await port.start(q.tab.id, cut.s);
    h.fake.line({ t: "link", up: false });
    await until(() => cut.ends.length === 1, "the end at the link change");
    assert.deepEqual(cut.ends, ["link"]);
    assert.deepEqual(gone.ends, ["tab_gone"], "no second end");
  } finally { await h.close(); }
});

for (const stage of [false, true]) {
  test(`input (the stage ${stage ? "on" : "off"}): a call of the view's tab goes to Chrome on the tab's own session, and to no other tab; with no view it does not go`, async () => {
    const { h, c, p, port } = await ready({ stage });
    try {
      const other = await page(h, c);
      assert.equal(await port.input(p.tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 6, button: "none", buttons: 0 }), false, "no view yet");
      assert.equal(sentOn(h, p.tab.id, "Input.dispatchMouseEvent").length, 0);
      const k = sink();
      await port.start(p.tab.id, k.s);
      const ok = await port.input(p.tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 6, button: "none", buttons: 0 });
      assert.equal(ok, true);
      assert.ok(sentOn(h, p.tab.id, "Input.dispatchMouseEvent").length >= 1, "the tab got its input");
      assert.ok(sentOn(h, p.tab.id, "Input.dispatchMouseEvent").every((r) => r.args[0].sessionId === undefined), "on its own session");
      assert.equal(sentOn(h, other.tab.id, "Input.dispatchMouseEvent").length, 0, "no other tab got input");
      assert.equal(await port.input(other.tab.id, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, button: "none", buttons: 0 }), false, "the other tab has no view");
      h.fake.command = (_t, method) => (method === "Input.insertText" ? { error: "refused" } : undefined);
      assert.equal(await port.input(p.tab.id, "Input.insertText", { text: "x" }), false, "Chrome's error is a false");
      assert.equal(h.logs.some((l) => /"x"|text/.test(l) && l.includes("insertText")), false, "no log line holds an input value");
    } finally { await h.close(); }
  });
}
