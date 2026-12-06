// The sign-in act across a link change of the shared Chrome (contract C11, the sign-in act: the lost act tab): the real
// SignInAct over the relay's real model, behind it test/fake-bridge.ts's receiver, and behind that one test/act-fakes.ts
// world for each Chrome. A link end, a new hello and a new Chrome all reach the model as the daemon's link lines. Every
// value is a made-up TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ActRefusal, SignInAct } from "../src/service/signins/act.ts";
import { ACT_TEXT } from "../src/service/signins/act-rules.ts";
import { ActWorld } from "./act-fakes.ts";
import { harness, lineOf, until } from "./fake-bridge.ts";

const LINE = lineOf(["login.localhost"]);
const LOCAL = { scope: "web-1", admission: "local" as const };
/** The ops of the act's port that reach a Chrome; the model's own ops of a link up stay the fake receiver's. */
const CHROME_OPS = new Set(["windows.create", "windows.get", "tabs.get", "debugger.attach", "debugger.sendCommand"]);
const RECEIVER_OPS = new Set(["act_rules", "act_cookies", "act_end"]);

test("the shared Chrome: a link change while the receiver confirms the act's rules, or while the act waits for the input lock, ends the act `lost` with the lost act tab's text; no op of the act reaches the new link, whose Chrome has the act tab's and the act window's ids, and its receiver gets only act_end", { timeout: 60_000 }, async () => {
  for (const at of ["act_rules", "the input lock"] as const) {
    const h = await harness();
    try {
      await h.ready(LINE);
      const port = h.relay.model.actPort();
      const worlds: ActWorld[] = [];
      const now = () => worlds.at(-1)!;
      const chrome = () => {
        const w = new ActWorld();
        w.model.listen((ev) => { if (w === now()) h.fake.line(ev); });
        worlds.push(w);
      };
      chrome();
      h.fake.op = async ({ op, args }) => {
        if (!CHROME_OPS.has(op)) return undefined;
        try { return (await now().model.call(op, args)) ?? null; } catch (e) { return { error: (e as Error).message }; }
      };
      const newChrome = async () => {
        h.fake.line({ t: "link", up: false });
        await until(() => port.notReady() !== null, "the link's end");
        chrome();
        h.fake.line({ t: "link", up: true, version: "0.3.20" });
        h.fake.line(LINE);
        await until(() => port.notReady() === null, "the new link");
      };
      const first = worlds[0];
      if (at === "act_rules") first.rulesAnswer = () => newChrome().then(() => ({ rules: [10, 11, 12, 13, 14, 15] }));
      const events: Record<string, unknown>[] = [];
      const act = new SignInAct({
        model: at === "the input lock" ? { ...port, inputLock: async (fn) => { await newChrome(); return port.inputLock(fn); } } : port,
        receiver: { features: () => now().features, request: (op, body, ms) => now().receiver.request(op, body, ms) },
        store: first.store, screen: first.screen, move: { move: async () => true },
        emit: (ev) => events.push(ev), log: () => {}, repoOf: () => null,
        limits: { busyMs: 1000, outcomeMs: 5000, settleMs: 40, receiverMs: 10_000, queueMs: 200, popupMs: 300 },
      });
      await assert.rejects(act.signIn(LOCAL, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "lost" && e.message === `Not signed in: ${ACT_TEXT.lost}`, at);
      assert.equal(worlds.length, 2, `${at}: a new Chrome`);
      assert.ok(first.ops.some((o) => o.op === "windows.create"), `${at}: the act window opened in the first Chrome`);
      await until(() => now().log.some((r) => r.what === "act_end"), "the act's end", 5000);
      assert.deepEqual({ ops: now().ops.map((o) => `${o.op} ${JSON.stringify(o.args[0])}`), receiver: now().log.filter((r) => RECEIVER_OPS.has(r.what)).map((r) => r.what) },
        { ops: [], receiver: ["act_end"] }, `${at}: the new Chrome answers for tab 31 and window 30, and gets nothing of the act`);
      assert.deepEqual(first.store.ended, [["c-0000000a", "lost"]], at);
      assert.deepEqual(events.filter((e) => e.phase === "end").map((e) => e.result), ["lost"], at);
    } finally { await h.close(); }
  }
});
