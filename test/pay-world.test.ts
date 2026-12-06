// The facts of the card payment's checks 1, 5 and 6 (contract C11, the card payment; board ab-sta.6, the plan's Task
// 5a): the real PayWorld (src/service/pay/world.ts) over a port, and the model's act port that gives it the scope's tabs
// with their URLs from Chrome (tabs.get), never a hidden tab. The receiver is test/fake-bridge.ts. TEST values only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { payWorld } from "../src/service/pay/world.ts";
import { harness, lineOf, until } from "./fake-bridge.ts";

test("the real PayWorld: check 1 is the readiness text of the scope's model, check 5 the scope's list (covers; a repo profile's \"*\" is the public host class minus the box's names), check 6 the scope's tabs with their URLs; a read that fails gives no tab", async () => {
  let notReady: string | null = "The agent browser is not ready: its extension is not connected.";
  const asked: string[] = [];
  const lists: Record<string, string[]> = { "web-1": ["example.com", "pay.localhost"], "repo-1": ["*", "!box.example"] };
  let tabs: () => Promise<{ id: number; url: string }[]> = async () => [{ id: 7, url: "https://shop.example.com/checkout" }, { id: 8, url: "" }, { id: 1.5, url: "x" } as any, null as any];
  const w = payWorld({ notReady: (scope) => { asked.push(scope); return notReady; }, entries: (s) => lists[s] ?? null, tabs: () => tabs() });
  assert.equal(w.notReady("web-1"), notReady);
  notReady = null;
  assert.equal(w.notReady("repo-1"), null);
  assert.deepEqual(asked, ["web-1", "repo-1"], "the readiness of the caller's scope");
  assert.equal(w.covers("repo-1", "shop.example.com"), true, "a public host of the class");
  for (const host of ["box.example", "www.box.example", "localhost", "127.0.0.1", "pay.localhost", "printer"]) assert.equal(w.covers("repo-1", host), false, host);
  assert.equal(w.covers("web-1", "shop.example.com"), true, "a subdomain of an entry");
  assert.equal(w.covers("web-1", "example.com"), true);
  assert.equal(w.covers("web-1", "badexample.com"), false);
  assert.equal(w.covers("web-1", "pay.localhost"), true);
  assert.equal(w.covers("web-2", "shop.example.com"), false, "a scope with no list covers no host");
  assert.deepEqual(await w.tabs("web-1"), [{ id: 7, url: "https://shop.example.com/checkout" }, { id: 8, url: "" }], "only tabs of the read's shape");
  tabs = async () => { throw new Error("the link went down"); };
  assert.deepEqual(await w.tabs("web-1"), []);
});

test("the model's act port: tabs(scope) gives the scope's tabs with their URLs as Chrome gives them (tabs.get), and never an act tab", async () => {
  const h = await harness();
  try {
    await h.ready(lineOf(["a.example", "shop.example.com"]));
    const port = h.relay.model.actPort();
    const a = h.fake.newTab("https://shop.example.com/checkout?cart=1", undefined, 1, 0, "s1");
    const b = h.fake.newTab("https://a.example/", undefined, 1, 0, "s2");
    for (const end = Date.now() + 3000; (await port.tabs("s1")).length === 0 || (await port.tabs("s2")).length === 0;) {
      assert.ok(Date.now() < end, "the tabs of s1 and s2");
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(await port.tabs("s1"), [{ id: a.id, url: "https://shop.example.com/checkout?cart=1" }]);
    assert.deepEqual(await port.tabs("s2"), [{ id: b.id, url: "https://a.example/" }]);
    // Chrome's URL now (the agent moved the tab), not a URL that the model kept.
    a.url = "https://shop.example.com/checkout/pay";
    assert.deepEqual(await port.tabs("s1"), [{ id: a.id, url: "https://shop.example.com/checkout/pay" }]);
    // A hidden tab (an act tab) is no tab of the scope.
    port.hide(a.id);
    assert.deepEqual(await port.tabs("s1"), []);
    assert.deepEqual(await port.tabs("s9"), []);
  } finally { await h.close(); }
});

test("check 6 reads the tabs with a wait (the real world asks Chrome): two calls of one scope at the same time still give the second \"A payment request of this scope waits\" (check 7 and the hold of the scope have no wait between them); a failed read is no tab", async () => {
  const { payWorld: world, withCard, PAY, ORIGIN, SCOPE_A } = await import("./pay-fakes.ts");
  let fail = false;
  const w = world({ cardPay: { world: { notReady: () => null, covers: () => true, tabs: async () => { await new Promise((r) => setTimeout(r, 20)); if (fail) throw new Error("the link went down"); return [{ id: 7, url: `${ORIGIN}/checkout?cart=1` }]; } } } });
  try {
    await withCard(w);
    let open!: () => void;
    w.page.gate = new Promise<void>((r) => { open = r; });
    const local = { scope: SCOPE_A, admission: "local" as const };
    const a = w.part.pay!.open(PAY, local), b = w.part.pay!.open(PAY, local);
    assert.equal((await b).text, "A payment request of this scope waits.");
    assert.equal(w.prepared.length, 1);
    open();
    w.part.pay!.stop();
    await a;
    fail = true;
    assert.equal((await w.part.pay!.open(PAY, local)).text, `Exactly one tab of this session must show the checkout of ${ORIGIN}.`);
  } finally { w.close(); }
});

test("C11, one Chrome and one link: the model's act port gives its link, which moves at each link end and each new link; a read of check 6 that a link change crosses gives each tab with no URL, so no tab id of an earlier link reaches the preparation", async () => {
  const h = await harness();
  try {
    const line = lineOf(["a.example", "shop.example.com"]);
    await h.ready(line);
    const port = h.relay.model.actPort();
    const first = port.link();
    h.fake.line({ t: "link", up: false });
    await until(() => h.relay.model.notReady() !== null, "the link's end");
    const down = port.link();
    assert.notEqual(down, first, "a link end moves it");
    h.fake.line({ t: "link", up: true, version: "0.3.20" });
    h.fake.line(line);
    await until(() => h.relay.model.notReady() === null, "the new link");
    assert.ok(![first, down].includes(port.link()), "a new link moves it");
    // Two tabs of s1; the read of the second waits while the link ends.
    const a = h.fake.newTab("https://shop.example.com/checkout?cart=1", undefined, 1, 0, "s1");
    const b = h.fake.newTab("https://a.example/", undefined, 1, 0, "s1");
    for (const end = Date.now() + 3000; (await port.tabs("s1")).length !== 2;) { assert.ok(Date.now() < end, "the tabs of s1"); await new Promise((r) => setTimeout(r, 10)); }
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let held = false, answered = false;
    h.fake.op = async ({ op, args }) => {
      if (op === "tabs.get" && args[0] === b.id) { held = true; await gate; }
      if (op === "tabs.get" && args[0] === a.id) answered = true;
      return undefined;
    };
    const read = port.tabs("s1");
    await until(() => held && answered, "both reads");
    // The model takes Chrome's answer for the first tab before the link's end.
    await new Promise((r) => setTimeout(r, 50));
    h.fake.line({ t: "link", up: false });
    const got = await read;
    open();
    assert.deepEqual(got, [{ id: a.id, url: "" }, { id: b.id, url: "" }], "the read that the link's end crossed gives no URL, also for the tab that Chrome answered before it");
  } finally { await h.close(); }
});
