// A client's call to Chrome that waits long gets one log line (contract C11, where each call goes: a call that waits
// long): its tab, its method when it has the form of a CDP method, and where it waits (in the tab's gate, in the input
// stage, on the bridge). The line helps to find what holds a call next time: an MCP session once hung for an hour behind
// one tab. The fake receiver of test/fake-bridge.ts answers the bridge; a test's command or op that never answers holds
// a call. The threshold here is 150 ms (the first value is 30 s).

import { test } from "node:test";
import assert from "node:assert/strict";
import type { CDPConnection } from "../src/cdp.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";

const SLOW_MS = 150;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function page(h: Harness, c: CDPConnection) {
  await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const attached = c.waitForEvent("Target.attachedToTarget");
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  const ev = await attached;
  return { sessionId: ev.sessionId as string, tab: [...h.fake.tabs.values()].find((t) => t.targetId === targetId)! };
}
const slow = (h: Harness) => h.logs.filter((l) => l.includes("still waits after"));
const line = (tab: number, method: string, where: string) => `relay: a call of tab ${tab} (${method}) still waits after 0.15 s (${where})`;

test("a call that Chrome does not answer: one line on the bridge, once, with the tab and the method only; a call that answers in time gets none", { timeout: 30_000 }, async () => {
  const h = await harness({ slowCallMs: SLOW_MS, stage: false });
  try {
    await h.ready();
    const c = await h.connect();
    const { sessionId, tab } = await page(h, c);
    h.fake.command = (_t, method, params) => (method === "Runtime.evaluate" && params?.expression === "'a test value that waits'" ? new Promise(() => {}) : undefined);
    void c.send("Runtime.evaluate", { expression: "'a test value that waits'" }, sessionId).catch(() => {});
    await c.send("Runtime.evaluate", { expression: "1 + 1" }, sessionId);
    await until(() => slow(h).length === 1, "the line", 5_000);
    await sleep(SLOW_MS * 3);
    assert.deepEqual(slow(h), [line(tab.id, "Runtime.evaluate", "on the bridge")], "one line, for the call that waits");
    assert.ok(!h.logs.some((l) => l.includes("a test value")), "no params in the log");
  } finally { await h.close(); }
});

test("a call behind the tab's gate (an activation that waits for tabs.get): the line says in the tab's gate; a method of another form is not named", { timeout: 30_000 }, async () => {
  const h = await harness({ slowCallMs: SLOW_MS, stage: false });
  try {
    await h.ready();
    const c = await h.connect();
    const { sessionId, tab } = await page(h, c);
    let hold = true;
    const waits: (() => void)[] = [];
    h.fake.op = ({ op }) => (op === "tabs.get" && hold ? new Promise((r) => waits.push(() => r(undefined))) : undefined);
    // Input.insertText starts an action: its activation (tabs.get) holds the tab's gate up to ACTIVATE_MAX_MS.
    const text = c.send("Input.insertText", { text: "x" }, sessionId);
    const other = c.send("Odd_name with spaces", {}, sessionId).catch(() => "refused");
    await until(() => slow(h).length >= 2, "the lines", 5_000);
    assert.deepEqual(slow(h).sort(), [line(tab.id, "Input.insertText", "in the tab's gate"), line(tab.id, "another method", "in the tab's gate")].sort());
    hold = false;
    for (const w of waits) w();
    await text;
    await other;
  } finally { await h.close(); }
});

test("a call whose step of the input stage runs (the stage's own move waits for Chrome): the line says in the input stage", { timeout: 30_000 }, async () => {
  const h = await harness({ slowCallMs: SLOW_MS, stage: true });
  try {
    await h.ready();
    const c = await h.connect();
    const { sessionId, tab } = await page(h, c);
    // Each mouse event of the stage waits for Chrome; the client's call waits for the step (the harness's close ends it).
    h.fake.command = (_t, method) => (method === "Input.dispatchMouseEvent" ? new Promise(() => {}) : undefined);
    void c.send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "none", buttons: 0, x: 400, y: 300, modifiers: 0 }, sessionId).catch(() => "failed");
    await until(() => slow(h).length >= 1, "the line", 5_000);
    assert.deepEqual(slow(h), [line(tab.id, "Input.dispatchMouseEvent", "in the input stage")]);
  } finally { await h.close(); }
});
