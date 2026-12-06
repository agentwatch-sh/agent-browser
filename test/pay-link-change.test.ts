// The card payment across a link change of the shared Chrome (contract C11, the card payment: the lost window): the real
// PayRequests, preparation and act over the relay's real model, behind it test/fake-bridge.ts's receiver, and behind
// that one test/pay-fill-fakes.ts world for each Chrome. A link end, a new hello and a new Chrome all reach the model as
// the daemon's link lines. TEST values only: a provider's published test card (pay-test-cards.ts).

import { test } from "node:test";
import assert from "node:assert/strict";
import { seededRandom } from "../src/human/random.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { PayPrepare } from "../src/service/pay/act.ts";
import { PayAct } from "../src/service/pay/pay-act.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { harness, lineOf, until } from "./fake-bridge.ts";
import { AGENT_TAB, ACT_TAB, SHOP } from "./pay-act-fakes.ts";
import { approvalSeal, evs, PAY, payWorld, SCOPE_A, withCard } from "./pay-fakes.ts";
import { fastPerson, FillBrowser, fillCheckout } from "./pay-fill-fakes.ts";

const CHECKOUT_URL = `${SHOP}/checkout?cart=1`;
const LINE = lineOf(["shop.example.com", "a.example"]);
const LOCAL = { scope: SCOPE_A, admission: "local" as const };
/** The ops of the act's port that reach a Chrome; the model's own ops of a link up stay the fake receiver's. */
const CHROME_OPS = new Set(["windows.create", "windows.get", "debugger.attach", "debugger.sendCommand"]);
const RECEIVER_OPS = new Set(["pay_merchant_block", "pay_cookies_copy", "act_rules", "act_end"]);

/** The card payments' part over the relay's real model of the shared Chrome; `newChrome` ends the link and links a new Chrome. */
async function linked() {
  const h = await harness();
  await h.ready(LINE);
  const chromes: FillBrowser[] = [];
  const now = () => chromes.at(-1)!;
  const chrome = () => {
    const b = new FillBrowser();
    b.pages.set(CHECKOUT_URL, fillCheckout());
    b.model.listen((ev) => { if (b === now()) h.fake.line(ev); });
    chromes.push(b);
  };
  chrome();
  // The agent's tab of check 6: the model reads its URL from the receiver (tabs.get); its CDP goes to the Chrome's fake.
  const agent = h.fake.newTab(CHECKOUT_URL, undefined, 1, 0, SCOPE_A);
  assert.equal(agent.id, AGENT_TAB);
  const otherTab = h.fake.newTab("https://a.example/", undefined, 1, 0, SCOPE_A);
  /** A gate on Chrome's answer to check 6's read of the scope's other tab. */
  const other = { gate: null as Promise<void> | null, held: false };
  h.fake.op = async ({ op, args }) => {
    if (op === "tabs.get" && args[0] === otherTab.id && other.gate) { other.held = true; await other.gate; }
    if (!CHROME_OPS.has(op)) return undefined;
    try { return (await now().model.call(op, args)) ?? null; } catch (e) { return { error: (e as Error).message }; }
  };
  const port = h.relay.model.actPort();
  for (const end = Date.now() + 5000; (await port.tabs(SCOPE_A))?.length !== 2;) { assert.ok(Date.now() < end, "the agent's tab"); await new Promise((r) => setTimeout(r, 10)); }
  const lock = new WindowLock(), logs: string[] = [];
  const prep = new PayPrepare({
    model: port, lock, log: (l) => logs.push(l),
    receiver: { features: () => now().features, request: (op, body, ms) => now().receiver.request(op, body, ms) },
    screen: { size: () => now().screen.size(), moveOff: (m) => now().screen.moveOff(m) },
    limits: { busyMs: 5000, receiverMs: 2000, queueMs: 100, moveMs: 1000, loadMs: 3000, settleMs: 20, fieldsMs: 2000, pollMs: 20 },
  });
  const actor = new PayAct({ model: { ...port, person: fastPerson, random: seededRandom(11) }, log: (l) => logs.push(l), limits: { resultMs: 1500, settleMs: 20, pollMs: 20 } });
  const prepared: string[] = [];
  const w = payWorld({ cardPay: {
    world: { notReady: () => port.notReady(), covers: () => true, tabs: (scope) => port.tabs(scope) },
    prepare: (req, card, signal) => { prepared.push(req.id); return prep.prepare(req, card, signal, () => true); },
    act: (ctx) => actor.act(ctx),
  } });
  await withCard(w);
  const newChrome = async () => {
    h.fake.line({ t: "link", up: false });
    await until(() => port.notReady() !== null, "the link's end");
    chrome();
    h.fake.line({ t: "link", up: true, version: "0.3.20" });
    h.fake.line(LINE);
    await until(() => port.notReady() === null, "the new link");
  };
  /** What the new Chrome got: its bridge ops, and its receiver's requests. */
  const after = () => ({ ops: chromes[1]?.ops.map((o) => `${o.op} ${JSON.stringify(o.args[0])}`) ?? [], receiver: chromes[1]?.calls.filter((c) => RECEIVER_OPS.has(c.what)).map((c) => c.what) ?? [] });
  const ended = (call: Promise<{ state: string; text: string }>) => Promise.race([call, new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
  return { h, w, port, chromes, lock, logs, prepared, other, newChrome, after, ended, close: async () => { w.close(); await h.close(); } };
}

test("the shared Chrome: a link change while the request waits for the operator's approval stops the act with the lost window's text; no op of the act reaches the new link, whose Chrome has the act tab's and the agent tab's ids, and its receiver gets only act_end", { timeout: 60_000 }, async () => {
  const x = await linked();
  try {
    const call = x.w.part.pay!.open(PAY, LOCAL);
    await until(() => evs(x.w, "pay_request").length === 1, "the pay_request", 10_000);
    const ev = evs(x.w, "pay_request")[0];
    assert.ok(x.chromes[0].calls.some((c) => c.what === "windows.create"), "the act window opened in the first Chrome");
    await x.newChrome();
    x.w.part.pay!.approve(ev.id, approvalSeal(x.w, ev, "approve"), "operator");
    const res = await x.ended(call);
    assert.ok(res, "the request ends");
    assert.deepEqual([res.state, res.text], ["stopped", PAY_TEXT.lostBefore]);
    await until(() => x.after().receiver.length > 0, "the window's end", 5000);
    assert.deepEqual(x.after(), { ops: [], receiver: ["act_end"] }, `the new Chrome answers for tabs ${AGENT_TAB} and ${ACT_TAB}, and gets nothing of the act`);
    assert.deepEqual(evs(x.w, "pay").map((e) => e.state), [], "no pay start");
    assert.deepEqual(evs(x.w, "pay_result").map((e) => [e.state, e.text]), [["stopped", PAY_TEXT.lostBefore]]);
  } finally { await x.close(); }
});

test("the shared Chrome: a link change during check 6's read of the tabs, or during the preparation (in check 8's wait, or while the receiver confirms the act's rules), stops the request with the lost window's text and no pay_request; no op of the preparation reaches the new link", { timeout: 60_000 }, async () => {
  for (const at of ["check 6", "check 8", "act_rules"] as const) {
    const x = await linked();
    try {
      let open = () => {};
      if (at === "check 6") x.other.gate = new Promise<void>((r) => { open = r; });
      const held = at === "check 8" ? await x.lock.act(1000) : null;
      if (at === "act_rules") {
        let first = true;
        x.chromes[0].rulesAnswer = () => {
          if (!first) return { rules: [10, 11, 12] };
          first = false;
          return x.newChrome().then(() => ({ rules: [10, 11, 12] }));
        };
      }
      const call = x.w.part.pay!.open(PAY, LOCAL);
      if (at === "check 6") {
        await until(() => x.other.held, "the read of the other tab", 5000);
        // Chrome answers in order on one link: the agent tab's answer of check 6 came before this one.
        await x.port.call("tabs.get", [AGENT_TAB]);
        await x.newChrome();
        open();
      }
      if (held) {
        await until(() => x.prepared.length === 1, "the preparation", 5000);
        await x.newChrome();
        held();
      }
      const res = await x.ended(call);
      assert.ok(res, `${at}: the request ends`);
      assert.deepEqual([res.state, res.text], ["stopped", PAY_TEXT.lostBefore], at);
      assert.deepEqual(evs(x.w, "pay_request"), [], `${at}: no pay_request`);
      assert.deepEqual(x.after(), { ops: [], receiver: at === "act_rules" ? ["act_end"] : [] }, `${at}: the new link`);
    } finally { await x.close(); }
  }
});
