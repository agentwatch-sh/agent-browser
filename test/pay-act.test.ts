// The card payment's act window up to the operator's approval (contract C11, the card payment: check 8, the request,
// the one private window, the texts; chrome-extension's C4 pay_merchant_block, pay_cookies_copy, act_rules, act_end and
// C5's rule 90; the secure card checkout design, sections 8.1 to 8.4, 8.6 and 8.8; board ab-sta.6, the plan's Task 5a).
// The real preparation (src/service/pay/act.ts) over the fakes of test/pay-act-fakes.ts: the agent's tab, the act tab
// with its pages and frames, the receiver with rule 90 as a state, and the real lock of the one private window. TEST
// values only.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkoutLock, merchantDomain, PayActWindow, MAX_SEND_TO } from "../src/service/pay/act.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { PROVIDER_ORIGINS } from "../src/service/pay/providers.ts";
import type { Prepared } from "../src/service/pay/request.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import { ACT_TAB, AGENT_TAB, CARD_FIELDS, cardView, checkoutPage, field, PayBrowser, requestView, SHOP, STORAGE, STRIPE } from "./pay-act-fakes.ts";

const prepare = (b: PayBrowser, o: Parameters<PayBrowser["prepare"]>[0] = {}, req = requestView(), signal = new AbortController().signal, sameProfile = () => true) => b.prepare(o).prepare(req, cardView(), signal, sameProfile);
const ok = (p: Prepared) => { assert.ok("order" in p, JSON.stringify(p)); return p as Extract<Prepared, { order: unknown }>; };
/** After a stop: the window's end ran (act_end once when the window opened), rule 90 is off and the lock is free. */
function ended(b: PayBrowser, opened: boolean, what: string): void {
  assert.equal(b.actEnds, opened ? 1 : 0, `${what}: act_end ${opened ? "once" : "never"}`);
  assert.equal(b.rule90, null, `${what}: no rule 90 left`);
  assert.equal(b.lock.held(), null, `${what}: the lock is free`);
}

// ---------------------------------------------------------------- the whole preparation, in C11's order

test("prepare: check 8's lock, the domain from Chrome, the act window, rule 90, the cookies, the storage in a blank document, the act page, the act's rules, the fields, the order; the window lives until its end", async () => {
  const b = new PayBrowser();
  const p = ok(await prepare(b));
  assert.deepEqual(p.order, { lines: ["Zoo entry – adult × 2: $48.00", "Service fee: $3.00"], total: "51.00", currency: "$", delivery: { name: "Ann Example", email: "ann@example.com" } });
  assert.equal(p.domain, "example.com");
  assert.equal("providerOrigin" in p, false, "the act page is the merchant's own");
  assert.ok(p.act instanceof PayActWindow);
  const w = p.act as PayActWindow;
  // The order of C11: no receiver request before the domain; the block before the copy, the copy before the storage.
  const at = (what: string) => { const i = b.first(what); assert.ok(i >= 0, `no ${what}`); return i; };
  assert.ok(at("agent Page.getFrameTree") < at("windows.create"), "the domain before the window");
  assert.ok(at("windows.create") < at("pay_merchant_block") && at("pay_merchant_block") < at("pay_cookies_copy") && at("pay_cookies_copy") < at("agent Runtime.evaluate"));
  assert.ok(b.calls.slice(0, at("agent Page.getFrameTree")).every((c) => c.lock === "act"), "the lock first");
  assert.equal(b.calls[at("windows.create")].detail[2], "act", "C10's act window with the mark act");
  assert.deepEqual(b.calls[at("windows.create")].detail[0], { url: "about:blank", focused: false, incognito: true });
  assert.ok(at("moveOff") < at("pay_merchant_block"), "outside the screen before the merchant's session");
  assert.deepEqual(b.calls[at("pay_merchant_block")].detail, { tab: ACT_TAB, domain: "example.com", on: true });
  assert.deepEqual(b.calls[at("pay_cookies_copy")].detail, { tab: ACT_TAB, domain: "example.com" });
  // The storage read (board ab-sta.8): READ_LOCAL of the origin in a new isolated world of the agent tab's main frame.
  assert.deepEqual(b.calls[at("agent Page.createIsolatedWorld")].detail.frameId, "A7");
  assert.equal(b.calls[at("agent Page.createIsolatedWorld")].detail.grantUniversalAccess, false);
  assert.ok(String(b.calls[at("agent Runtime.evaluate")].detail.expression).endsWith(`})(${JSON.stringify(SHOP)})`));
  // The storage: a blank document of the origin that the act's Fetch answered, the write there, then the act page.
  const navs = b.calls.filter((c) => c.what === "navigate").map((c) => c.detail as string);
  assert.equal(navs.length, 2);
  assert.match(navs[0], /^https:\/\/shop\.example\.com\/__agentwatch_pay_[0-9a-f]{16}__$/);
  assert.equal(navs[1], `${SHOP}/checkout?cart=1`, "the act tab loads the agent tab's URL");
  const fulfil = b.calls.find((c) => c.what === "Fetch.fulfillRequest")!;
  assert.equal(fulfil.detail.body, '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><title>agentwatch</title>');
  assert.deepEqual(fulfil.detail.headers, [{ name: "Content-Type", value: "text/html; charset=utf-8" }, { name: "Cache-Control", value: "no-store" }]);
  const write = b.calls.find((c) => c.what === "write")!;
  assert.deepEqual(write.detail, { url: navs[0], at: navs[0], n: STORAGE.length }, "the write ran on the blank document");
  assert.ok(at("write") < b.calls.findIndex((c) => c.what === "navigate" && c.detail === navs[1]), "the write before the act page's load");
  assert.deepEqual(b.local.get(SHOP), STORAGE, "the act's localStorage holds the agent tab's items");
  assert.equal(b.calls.filter((c) => c.what.startsWith("agent ")).map((c) => c.what).join(","), "agent Page.getFrameTree,agent Page.createIsolatedWorld,agent Runtime.evaluate", "no page script in the agent's tab: one read in the act's own world");
  // The act's rules after the act page, before the fields: the origin, the providers' origins, the domain's origins that the page used.
  assert.ok(b.calls.findIndex((c) => c.what === "navigate" && c.detail === navs[1]) < at("act_rules") && at("act_rules") < at("fields"));
  assert.deepEqual(b.calls[at("act_rules")].detail.origin, SHOP);
  // Two act_rules (board ab-sta.8): every provider's frame origins while the fields mount, then the act's provider only.
  const rules = b.calls.filter((c) => c.what === "act_rules").map((c) => c.detail.send_to as string[]);
  assert.equal(rules.length, 2, "the act's rules, then those of the act's provider");
  assert.deepEqual(rules[0], [SHOP, ...PROVIDER_ORIGINS, "https://api.shop.example.com"], "while the fields mount: every provider's frames, no host of another domain (cdn.other-host.net)");
  assert.deepEqual(b.sendTo, [SHOP, "https://js.stripe.com", "https://checkout.stripe.com", "https://buy.stripe.com", "https://api.stripe.com", "https://m.stripe.network", "https://hooks.stripe.com", "https://m.stripe.com", "https://api.shop.example.com"], "then the act's provider's frame and API origins, and no other provider's");
  assert.equal(w.provider?.name, "stripe");
  assert.ok(b.calls.findIndex((c, i) => c.what === "act_rules" && i > at("fields")) < b.calls.findIndex((c) => c.what === "order"), "the provider's rules before the order's read (so before the pay_request)");
  assert.ok(b.sendTo!.length <= MAX_SEND_TO);
  // The act tab: hidden, the service's own session, Fetch on, the frames attached (flatten) and run.
  assert.ok(b.calls.some((c) => c.what === "hide" && c.detail === ACT_TAB));
  assert.deepEqual(b.calls.find((c) => c.what === "autoAttach")!.detail, { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  assert.ok(b.calls.some((c) => c.what === "child Runtime.runIfWaitingForDebugger"));
  assert.deepEqual(w.fields, { number: { frame: 1, field: 0 }, expiry: { frame: 1, field: 1 }, csc: { frame: 1, field: 2 }, postal: { frame: 1, field: 3 } });
  assert.deepEqual(w.frames.map((f) => [f.origin, f.main, f.session ?? null]), [[SHOP, true, null], [STRIPE, false, "S-PF1"]]);
  assert.equal(b.count("Input.insertText") + b.count("Input.dispatchKeyEvent"), 0, "no key");
  // The window lives until its end: rule 90 and the lock hold; the end is the clean end, once.
  assert.equal(b.rule90, "example.com");
  assert.equal(b.lock.held(), "act");
  assert.equal(b.actEnds, 0);
  const e1 = w.end(), e2 = w.end();
  assert.equal(e1, e2, "a second end is the first");
  await e1;
  ended(b, true, "the end");
  assert.ok(b.historyCleared && !b.fetchOn, "the history cleared and Fetch off before act_end");
  assert.ok(b.first("resetHistory") < b.first("act_end") && b.first("fetchOff") < b.first("act_end"));
  for (const l of b.logs) for (const v of [...STORAGE.flat(), "/checkout", "cart=1"]) assert.ok(!l.includes(v), `no storage item or path in the log: ${l}`);
});

test("the act window on a serving Mac (C11, the card payment through the travel): the sign-in act's Mac window, opened incognito with focused false, on the screen: no read of the screen's size, no title of its own, no move; the rest of the preparation as on Linux", async () => {
  const b = new PayBrowser();
  const p = ok(await prepare(b, { screen: b.macScreen }));
  assert.deepEqual(p.order.total, "51.00");
  const create = b.calls.find((c) => c.what === "windows.create")!;
  assert.deepEqual(create.detail, [{ url: "about:blank", focused: false, incognito: true }, "web-1", "act"]);
  assert.equal(b.count("size") + b.count("moveOff") + b.count("mark"), 0, "no size, no move, no title marker");
  assert.equal(b.ops.filter((x) => x.op === "windows.get").length, 0, "no read of the window's place");
  assert.ok(b.first("windows.create") < b.first("pay_merchant_block") && b.first("pay_cookies_copy") < b.first("act_rules"), "the block, the copy and the rules as on Linux");
  assert.equal(b.rule90, "example.com");
  await (p.act as PayActWindow).end();
  ended(b, true, "the Mac's window");
});

test("board ab-sta.14: an agent's tab on a provider's hosted payment page (a request that check 6 stops) stops at step b with the session copy's text: no window, no rule 90 of the provider's domain, no read of the hosted page's storage", async () => {
  const b = new PayBrowser();
  const hosted = "https://checkout.stripe.com/c/pay/cs_test_x";
  b.agentUrl = hosted;
  b.agentDomain = "stripe.com";
  b.pages.set(hosted, checkoutPage({ fields: CARD_FIELDS, frames: [], requests: [] }));
  const p = await prepare(b, {}, requestView({ tab: { id: AGENT_TAB, url: hosted } }));
  assert.deepEqual(p, { stop: PAY_TEXT.copy, blocked: 0, guarded: 0 });
  assert.equal(b.count("windows.create") + b.count("pay_merchant_block") + b.count("pay_cookies_copy") + b.count("agent Runtime.evaluate"), 0, "no window, no block, no copy, no storage read");
  ended(b, false, "hosted");
});

test("board ab-sta.14: e: an act page on a known provider's hosted payment page (the merchant's page moved there after check 6; also the tests' provider of the option) stops with C11's text of a hosted payment page; another origin stops as before", async () => {
  const cases: { what: string; to: string; o?: { providerOrigins?: readonly string[] }; text: string }[] = [
    { what: "a redirect to a Checkout page", to: "https://checkout.stripe.com/c/pay/cs_test_x", text: PAY_TEXT.hostedPage(SHOP) },
    { what: "a redirect to a Payment Link page", to: "https://buy.stripe.com/test_x", text: PAY_TEXT.hostedPage(SHOP) },
    { what: "a redirect to the tests' provider (the option)", to: "https://pay.localhost/hosted", o: { providerOrigins: ["https://pay.localhost"] }, text: PAY_TEXT.hostedPage(SHOP) },
    { what: "a redirect to the tests' provider without the option", to: "https://pay.localhost/hosted", text: PAY_TEXT.noPaymentStep },
  ];
  for (const c of cases) {
    const b = new PayBrowser();
    b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ redirect: c.to }));
    const p = await prepare(b, c.o ?? {});
    assert.deepEqual(p, { stop: c.text, domain: "example.com", blocked: 0, guarded: 0 }, c.what);
    assert.equal(b.count("order"), 0, `${c.what}: no read of the hosted page's order`);
    assert.equal(b.count("act_rules"), 1, `${c.what}: no act's rules of a provider`);
    ended(b, true, c.what);
  }
});

test("review-232 B1: the act page moves after step e's last read (during e2's act_rules) and before step f's order read: a provider's hosted payment page stops with C11's text of a hosted payment page, another origin or a new page of the origin with the text of no payment step; a move with no event is seen by the origin's read after the order; no answer with an order, no pay_request", async () => {
  // The new page shows the same order (so the order's read alone sees no change).
  const same = checkoutPage({ fields: CARD_FIELDS, frames: [], requests: [] });
  const cases: { what: string; to: string; event: boolean; text: string }[] = [
    { what: "a Payment Link page", to: "https://buy.stripe.com/test_x", event: true, text: PAY_TEXT.hostedPage(SHOP) },
    { what: "a Checkout page, no event", to: "https://checkout.stripe.com/c/pay/cs_test_x", event: false, text: PAY_TEXT.hostedPage(SHOP) },
    { what: "a third origin", to: "https://pay.other-host.net/checkout", event: true, text: PAY_TEXT.noPaymentStep },
    { what: "a third origin, no event", to: "https://pay.other-host.net/checkout", event: false, text: PAY_TEXT.noPaymentStep },
    { what: "a new page of the origin", to: `${SHOP}/checkout?cart=9`, event: true, text: PAY_TEXT.noPaymentStep },
  ];
  for (const c of cases) {
    const b = new PayBrowser();
    let rules = 0;
    b.onCall = (what) => { if (what === "act_rules" && ++rules === 2) b.moveMain(c.to, same, c.event); };
    const p = await prepare(b);
    assert.deepEqual(p, { stop: c.text, domain: "example.com", blocked: 0, guarded: 0 }, c.what);
    assert.equal(rules, 2, `${c.what}: the move came at e2`);
    ended(b, true, c.what);
  }
  // Through PayRequests: the request stops with the text, and no pay_request starts.
  const { evs, PAY, SCOPE_A } = await import("./pay-fakes.ts");
  const { b, w } = await payWithWindow();
  try {
    let rules = 0;
    b.onCall = (what) => { if (what === "act_rules" && ++rules === 2) b.moveMain("https://buy.stripe.com/test_x", same); };
    const r = await w.part.pay!.open(PAY, { scope: SCOPE_A, admission: "local" });
    assert.deepEqual([r.state, r.text], ["stopped", PAY_TEXT.hostedPage(SHOP)]);
    assert.equal(evs(w, "pay_request").length, 0, "no pay_request");
    ended(b, true, "through PayRequests");
  } finally { w.close(); }
});

// ---------------------------------------------------------------- b. the merchant's registrable domain

test("b: the merchant's registrable domain is Chrome's domainAndRegistry; a public suffix (empty), an IP literal or a value that is not the host's stops before any receiver request; a loopback test host is its own domain", async () => {
  assert.equal(merchantDomain("shop.example.com", "example.com"), "example.com");
  assert.equal(merchantDomain("example.co.uk", "example.co.uk"), "example.co.uk");
  assert.equal(merchantDomain("ann.github.io", "ann.github.io"), "ann.github.io");
  for (const [host, chrome] of [["co.uk", ""], ["github.io", ""], ["192.0.2.10", "192.0.2.10"], ["[2001:db8::1]", "2001:db8::1"], ["shop.example.com", "other.com"], ["shop.example.com", "com"], ["shop.example.com", undefined], ["localhost", ""], ["127.0.0.1", ""]] as const) {
    assert.equal(merchantDomain(host, chrome), null, `${host} ${String(chrome)}`);
  }
  assert.equal(merchantDomain("shop.localhost", ""), "shop.localhost", "a loopback test host");
  assert.equal(merchantDomain("pay.shop.localhost", "x"), "pay.shop.localhost");
  // In the preparation: the stop, no receiver request, no window, the lock free.
  const cases: { url: string; domain: unknown }[] = [
    { url: "https://github.io/checkout", domain: "" },
    { url: "https://co.uk/checkout", domain: "" },
    { url: "https://192.0.2.10/checkout", domain: "192.0.2.10" },
  ];
  for (const c of cases) {
    const b = new PayBrowser();
    b.agentUrl = c.url;
    b.agentDomain = c.domain;
    const origin = new URL(c.url).origin;
    const p = await prepare(b, {}, requestView({ origin, tab: { id: AGENT_TAB, url: c.url } }));
    assert.deepEqual(p, { stop: "The agent browser could not copy the checkout's session.", blocked: 0, guarded: 0 }, c.url);
    assert.equal(b.count("pay_cookies_copy") + b.count("pay_merchant_block") + b.count("act_rules") + b.count("windows.create"), 0, `${c.url}: no receiver request, no window`);
    ended(b, false, c.url);
  }
  // The agent's tab left the origin since check 6, or Chrome cannot read it: the same stop.
  const moved = new PayBrowser();
  moved.agentUrl = "https://other.example.net/";
  assert.equal((await prepare(moved) as { stop: string }).stop, PAY_TEXT.copy);
  assert.equal(moved.count("windows.create") + moved.count("pay_merchant_block"), 0);
  const unread = new PayBrowser();
  unread.agentFails.add("Page.getFrameTree");
  assert.equal((await prepare(unread) as { stop: string }).stop, PAY_TEXT.copy);
  ended(unread, false, "unread");
  // A loopback test origin: the domain is the host (Chrome's list has no localhost), with the test provider.
  const loop = new PayBrowser();
  const shop = "http://shop.localhost:8080", url = `${shop}/checkout`;
  loop.agentUrl = url;
  loop.agentDomain = "";
  loop.pages.set(url, checkoutPage({ frames: [{ id: "PF1", url: "https://pay.localhost/fields", fields: CARD_FIELDS, oop: true }], requests: [`${shop}/app.js`] }));
  const p = ok(await prepare(loop, { providerOrigins: ["https://pay.localhost"] }, requestView({ origin: shop, tab: { id: AGENT_TAB, url } })));
  assert.equal(p.domain, "shop.localhost");
  assert.deepEqual(loop.calls.find((c) => c.what === "pay_merchant_block")!.detail.domain, "shop.localhost");
  assert.ok(loop.sendTo!.includes("https://pay.localhost"));
  await p.act!.end();
  ended(loop, true, "loopback");
});

// ---------------------------------------------------------------- a. check 8

test("a: check 8: another holder of the one private window for the busy time gives C11's busy text with noRequest, and nothing goes", async () => {
  const b = new PayBrowser();
  const other = await b.lock.act(1000);
  const p = await prepare(b, { limits: { busyMs: 60 } });
  assert.deepEqual(p, { stop: "Another payment or sign-in runs now. Try again in a minute.", noRequest: true, blocked: 0, guarded: 0 });
  assert.equal(b.calls.length, 0, "no call at all");
  other!();
  assert.equal(b.lock.held(), null);
  // A wait that ends in time: the request goes on when the holder releases.
  const holder = await b.lock.act(1000);
  setTimeout(() => holder!(), 30);
  const q = ok(await prepare(b, { limits: { busyMs: 500 } }));
  await q.act!.end();
  ended(b, true, "after a wait");
});

test("a: check 8 while a triggered job holds the one private window: the request stops at once with the text of another private window, noRequest, and nothing goes (C11)", async () => {
  const b = new PayBrowser();
  const job = (await b.lock.job(new AbortController().signal))!;
  const t0 = Date.now();
  const p = await prepare(b, { limits: { busyMs: 5000 } });
  assert.ok(Date.now() - t0 < 1000, "at once, not at the busy time");
  assert.deepEqual(p, { stop: "Another private window is open in the agent browser.", noRequest: true, blocked: 0, guarded: 0 });
  assert.equal(b.calls.length, 0, "no call at all");
  job();
  // Through the box's checkout turn as the service takes it (checkoutLock): the same answer at once.
  const box = new WindowLock(), held = (await b.lock.job(new AbortController().signal))!;
  assert.equal(checkoutLock(box, b.lock).jobHolds?.(), true);
  held();
});

test("a: check 8 while a PageFetch holds the one private window: the request stops at once with the text of another private window, noRequest, and nothing goes (C11)", async () => {
  const b = new PayBrowser();
  const fetch = (await b.lock.fetch(10)) as () => void;
  const t0 = Date.now();
  const p = await prepare(b, { limits: { busyMs: 5000 } });
  assert.ok(Date.now() - t0 < 1000, "at once, not at the busy time");
  assert.deepEqual(p, { stop: "Another private window is open in the agent browser.", noRequest: true, blocked: 0, guarded: 0 });
  assert.equal(b.calls.length, 0, "no call at all");
  const box = new WindowLock();
  assert.equal(checkoutLock(box, b.lock).fetchHolds?.(), true);
  const q = await prepare(b, { limits: { busyMs: 5000 }, lock: checkoutLock(box, b.lock) });
  assert.deepEqual(q, { stop: "Another private window is open in the agent browser.", noRequest: true, blocked: 0, guarded: 0 });
  assert.equal(box.held(), null, "the box's checkout turn is free again");
  fetch();
});

test("a: check 8 behind another payment: a triggered job that took the private window meanwhile stops the request at once after the box's turn, with the text of another private window", async () => {
  const b = new PayBrowser();
  const box = new WindowLock();
  const other = (await box.act(1000))!;
  const p = prepare(b, { limits: { busyMs: 5000 }, lock: checkoutLock(box, b.lock) });
  await new Promise((r) => setTimeout(r, 20));
  const job = (await b.lock.job(new AbortController().signal))!;
  const t0 = Date.now();
  other();
  assert.deepEqual(await p, { stop: "Another private window is open in the agent browser.", noRequest: true, blocked: 0, guarded: 0 });
  assert.ok(Date.now() - t0 < 1000, "at once after the other payment, not at the busy time");
  job();
});

test("a: check 8 behind another payment: a PageFetch that took the private window meanwhile stops the request at once after the box's turn, with the text of another private window", async () => {
  const b = new PayBrowser();
  const box = new WindowLock();
  const other = (await box.act(1000))!;
  const p = prepare(b, { limits: { busyMs: 5000 }, lock: checkoutLock(box, b.lock) });
  await new Promise((r) => setTimeout(r, 20));
  const fetch = (await b.lock.fetch(10)) as () => void;
  const t0 = Date.now();
  other();
  assert.deepEqual(await p, { stop: "Another private window is open in the agent browser.", noRequest: true, blocked: 0, guarded: 0 });
  assert.ok(Date.now() - t0 < 1000, "at once after the other payment, not at the busy time");
  assert.equal(b.calls.length, 0, "no request");
  fetch();
});

// ---------------------------------------------------------------- c to f: each stop has its text, and the window ends

test("c to f: each step that fails stops with C11's text; the act window ends (act_end once when it opened), no rule 90 stays, the lock is free", async () => {
  type Case = { what: string; set: (b: PayBrowser) => void; text: string; opened: boolean; domain?: boolean };
  const cases: Case[] = [
    { what: "another private window", set: (b) => { b.windowError = "another private window is open"; }, text: PAY_TEXT.privateWindow, opened: false },
    { what: "windows.create fails", set: (b) => { b.windowError = "bad args"; }, text: PAY_TEXT.noWindow, opened: false },
    { what: "no feature pay (an older receiver)", set: (b) => { b.features = new Set(["scopes", "act", "fetch"]); }, text: PAY_TEXT.noWindow, opened: false },
    { what: "the window stays on the screen", set: (b) => { b.movesOff = false; }, text: PAY_TEXT.noWindow, opened: true },
    { what: "pay_merchant_block refused", set: (b) => { b.blockAnswer = () => ({ error: "bad request" }); }, text: PAY_TEXT.rules, opened: true },
    { what: "pay_merchant_block: rule 90 not held", set: (b) => { b.blockAnswer = () => ({ rules: [] }); }, text: PAY_TEXT.rules, opened: true },
    { what: "pay_merchant_block: no answer", set: (b) => { b.blockAnswer = () => ({ late: true }); }, text: PAY_TEXT.rules, opened: true },
    { what: "pay_cookies_copy fails", set: (b) => { b.cookiesAnswer = () => ({ error: "cookies failed" }); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "pay_cookies_copy: no count", set: (b) => { b.cookiesAnswer = () => ({ cookies: [] }); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the storage read fails", set: (b) => { b.agentFails.add("Runtime.evaluate"); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the storage read's world does not start", set: (b) => { b.agentFails.add("Page.createIsolatedWorld"); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the storage read has another shape", set: (b) => { b.agentStorage = [["k", 1]]; }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the blank document's answer fails", set: (b) => { b.fulfillFails = true; }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the storage write fails", set: (b) => { b.writeAnswer = () => ({ ok: false, n: 0 }); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the storage write writes fewer items", set: (b) => { b.writeAnswer = () => ({ ok: true, n: 1 }); }, text: PAY_TEXT.copy, opened: true, domain: true },
    { what: "the act page does not load", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ noLoad: true })); }, text: PAY_TEXT.noPaymentStep, opened: true, domain: true },
    { what: "act_rules refused", set: (b) => { b.rulesAnswer = () => ({ error: "rules not held" }); }, text: PAY_TEXT.rules, opened: true, domain: true },
    { what: "act_rules: no rule", set: (b) => { b.rulesAnswer = () => ({ rules: [] }); }, text: PAY_TEXT.rules, opened: true, domain: true },
    // Board ab-sta.8: the act's rules of its provider, after the fields are found, must hold before the pay_request.
    { what: "act_rules of the act's provider refused (its second act_rules)", set: (b) => { let n = 0; b.rulesAnswer = () => (++n >= 2 ? { error: "rules not held" } : { rules: [10, 11, 12, 13, 14, 15] }); }, text: PAY_TEXT.rules, opened: true, domain: true },
    { what: "card fields in the frames of two providers", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [{ id: "PF1", url: `${STRIPE}/v3/elements-inner-card.html`, fields: [field(0, { autocomplete: "cc-number", type: "tel" }), field(1, { autocomplete: "cc-exp" })], oop: true }, { id: "PF2", url: "https://assets.braintreegateway.com/web/3/html/hosted-fields-frame.min.html", fields: [field(0, { autocomplete: "cc-csc", type: "tel" })], oop: true }] })); }, text: PAY_TEXT.fields, opened: true, domain: true },
    { what: "the act page on another origin", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ redirect: "https://login.other-host.net/sign-in" })); }, text: PAY_TEXT.noPaymentStep, opened: true, domain: true },
    { what: "no card fields (an empty cart)", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [], lines: ["Your cart is empty"] })); }, text: PAY_TEXT.noPaymentStep, opened: true, domain: true },
    { what: "a sign-in page with no card fields", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [], fields: [field(0, { type: "email", autocomplete: "username" }), field(1, { type: "password" })] })); }, text: PAY_TEXT.noPaymentStep, opened: true, domain: true },
    { what: "card fields on the merchant's own page", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [], fields: [...CARD_FIELDS] })); }, text: PAY_TEXT.fields, opened: true, domain: true },
    { what: "card fields by label on the merchant's own page", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ fields: [field(0, { label: "card number" })] })); }, text: PAY_TEXT.fields, opened: true, domain: true },
    { what: "card fields in a frame that is not a provider's", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [{ id: "PF1", url: "https://fields.not-a-provider.net/card", fields: CARD_FIELDS, oop: true }] })); }, text: PAY_TEXT.fields, opened: true, domain: true },
    { what: "card fields in a same-origin frame", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ frames: [{ id: "SF1", url: `${SHOP}/card-frame`, fields: CARD_FIELDS, oop: false }] })); }, text: PAY_TEXT.fields, opened: true, domain: true },
    { what: "a captcha at the payment step", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ check: { frames: [{ src: "https://newassets.hcaptcha.com/captcha/v1/x", visible: true }] } })); }, text: PAY_TEXT.check, opened: true, domain: true },
    { what: "a sign-in at the payment step", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ fields: [...SHOP_FIELDS_WITH(field(2, { type: "password" }))] })); }, text: PAY_TEXT.check, opened: true, domain: true },
    { what: "a phone code at the payment step", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ fields: [...SHOP_FIELDS_WITH(field(2, { autocomplete: "one-time-code" }))] })); }, text: PAY_TEXT.check, opened: true, domain: true },
    { what: "a popup at the act page's load", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ popup: true })); }, text: PAY_TEXT.noPaymentStep, opened: true, domain: true },
    { what: "no total on the act page", set: (b) => { b.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ lines: ["Zoo entry: $48.00", "Service fee: $3.00"] })); }, text: PAY_TEXT.noTotal, opened: true, domain: true },
  ];
  for (const c of cases) {
    const b = new PayBrowser();
    c.set(b);
    const p = await prepare(b);
    assert.ok("stop" in p, `${c.what}: ${JSON.stringify(p)}`);
    assert.equal(p.stop, c.text, c.what);
    assert.equal("noRequest" in p, false, `${c.what}: a request`);
    assert.equal(p.domain, c.domain ? "example.com" : undefined, `${c.what}: the block's line only after rule 90 held`);
    assert.equal("act" in p, false, `${c.what}: no window in the answer`);
    ended(b, c.opened, c.what);
    // Each stop of the session copy logs its point (board ab-sta.8: the live check had no line for its first stop), never a value.
    const copyLine: Record<string, RegExp> = {
      "pay_cookies_copy fails": /: the session copy stopped at the cookies \(the receiver's error\)$/, "pay_cookies_copy: no count": /: the session copy stopped at the cookies \(an answer with no count\)$/,
      "the storage read fails": /: the session copy stopped at the read of the agent tab's storage$/, "the storage read's world does not start": /: the session copy stopped at the read of the agent tab's storage$/,
      "the storage read has another shape": /: the session copy stopped at the read of the agent tab's storage$/, "the blank document's answer fails": /: the session copy stopped at the blank document$/,
      "the storage write fails": /: the session copy stopped at the storage write$/, "the storage write writes fewer items": /: the session copy stopped at the storage write$/,
    };
    if (copyLine[c.what]) assert.ok(b.logs.some((l) => copyLine[c.what].test(l)), `${c.what}: its log line: ${b.logs.join(" | ")}`);
    assert.equal(b.count("Input.insertText") + b.count("Input.dispatchKeyEvent"), 0, `${c.what}: no key`);
  }
});

const SHOP_FIELDS_WITH = (f: ReturnType<typeof field>) => [field(0, { autocomplete: "email", type: "email" }), field(1, { autocomplete: "shipping postal-code" }), f];

test("c: a lost act tab during the preparation stops with C11's lost text, and act_end still goes", async () => {
  const b = new PayBrowser();
  b.onCall = (what) => { if (what === "act_rules") { b.onCall = () => {}; b.emit({ t: "ev", ch: "bridge", ev: "debugger.onDetach", source: { tabId: ACT_TAB }, reason: "target_closed" }); } };
  const p = await prepare(b);
  assert.equal((p as { stop: string }).stop, "The agent browser lost the payment window before the payment.");
  ended(b, true, "lost");
});

// C11, one Chrome for each profile: Chrome gives tab ids again after a restart, so a request stays on the model's link
// that it started on.
test("a link change at any step of the preparation (check 8's wait, the domain, the window, the block, the copy, the act page, the rules, the fields, the order) stops it with the lost window's text; no op goes on the new link, whose Chrome answers for the same tab ids, and only act_end reaches its receiver", async () => {
  const RECEIVER = new Set(["pay_merchant_block", "pay_cookies_copy", "act_rules", "act_end"]);
  for (const at of ["check 8", "agent Page.getFrameTree", "windows.create", "attach", "pay_merchant_block", "pay_cookies_copy", "agent Runtime.evaluate", "write", "navigate", "act_rules", "fields", "order"]) {
    const b = new PayBrowser();
    const held = at === "check 8" ? await b.lock.act(100) : null;
    b.onCall = (what) => { if (what === at) { b.onCall = () => {}; b.link = 2; } };
    const p = prepare(b);
    if (held) { await new Promise((r) => setTimeout(r, 20)); b.link = 2; held(); }
    assert.equal((await p as { stop: string }).stop, PAY_TEXT.lostBefore, at);
    assert.deepEqual(b.ops.filter((o) => o.link !== 1).map((o) => o.op), [], `${at}: no op on the new link`);
    const opened = b.first("windows.create") >= 0;
    assert.deepEqual(b.calls.filter((c) => c.link !== 1 && RECEIVER.has(c.what)).map((c) => c.what), opened ? ["act_end"] : [], `${at}: the new link's receiver`);
    ended(b, opened, at);
  }
});

// C11, one Chrome for each profile: a move is no link end, so Chrome A and its receiver still run for the clean end.
test("a move of the scope to another profile at any step of the preparation (check 8's wait, the domain, the window, the block, the copy, the act page, the rules, the fields, the order) stops it with the lost window's text; after the move only the clean end reaches A: the act tab's clean steps and act_end; a move after the preparation is no lost window", async () => {
  const RECEIVER = new Set(["pay_merchant_block", "pay_cookies_copy", "act_rules", "act_end"]);
  const CLEAN = ["Page.createIsolatedWorld", "Runtime.evaluate", "Page.resetNavigationHistory", "Fetch.disable"];
  const before = ["check 8", "agent Page.getFrameTree", "windows.create", "attach"];
  for (const at of [...before, "pay_merchant_block", "pay_cookies_copy", "agent Runtime.evaluate", "write", "navigate", "act_rules", "fields", "order"]) {
    const b = new PayBrowser();
    let here = true, ops = -1, calls = -1;
    const move = () => { here = false; ops = b.ops.length; calls = b.calls.length; };
    const held = at === "check 8" ? await b.lock.act(100) : null;
    b.onCall = (what) => { if (what === at) { b.onCall = () => {}; move(); } };
    const p = prepare(b, {}, requestView(), new AbortController().signal, () => here);
    if (held) { await new Promise((r) => setTimeout(r, 20)); move(); held(); }
    assert.equal((await p as { stop: string }).stop, PAY_TEXT.lostBefore, at);
    const after = b.ops.slice(ops).map((o) => (o.op === "debugger.sendCommand" && o.args[0]?.tabId === ACT_TAB ? o.args[1] : `${o.op} ${JSON.stringify(o.args[0])}`));
    assert.deepEqual(after, before.includes(at) ? [] : CLEAN, `${at}: after the move, only the act tab's clean steps`);
    const opened = b.first("windows.create") >= 0;
    assert.deepEqual(b.calls.slice(calls).filter((c) => RECEIVER.has(c.what)).map((c) => c.what), opened ? ["act_end"] : [], `${at}: after the move, only act_end reaches the receiver`);
    ended(b, opened, at);
  }
  const b = new PayBrowser();
  let here = true;
  const p = ok(await prepare(b, {}, requestView(), new AbortController().signal, () => here));
  here = false;
  assert.equal((p.act as PayActWindow).lost, false, "the act after its start: the service compared the profile at the act's start");
  await p.act!.end();
  ended(b, true, "after the preparation");
});

// The abort ends the preparation at once, but the aborted step's own ops go on. A late answer comes after the window's
// end, and the act tab's tabs.onRemoved after act_end's answer (another channel), so the window never sees the tab go.
{
  const RECEIVER = new Set(["pay_merchant_block", "pay_cookies_copy", "act_rules", "act_end"]);
  const CLEAN = ["Page.createIsolatedWorld", "Runtime.evaluate", "Page.resetNavigationHistory", "Fetch.disable"];
  const cdp = (op: string, args: any[], tab: number, method: string) => op === "debugger.sendCommand" && args[0]?.tabId === tab && !args[0]?.sessionId && args[1] === method;
  const points: [string, (b: PayBrowser, op: string, args: any[]) => boolean][] = [
    ["the agent tab's storage read", (_b, op, args) => cdp(op, args, AGENT_TAB, "Page.createIsolatedWorld")],
    ["the storage write", (b, op, args) => cdp(op, args, ACT_TAB, "Page.createIsolatedWorld") && b.count("navigate") === 1],
    ["the act page's frames", (_b, op, args) => cdp(op, args, ACT_TAB, "Runtime.evaluate") && String(args[2]?.expression).startsWith("(/*aw-pay:fields*/")],
    ["the order's read", (b, op, args) => cdp(op, args, ACT_TAB, "Page.createIsolatedWorld") && b.count("act_rules") === 2],
  ];
  for (const [what, at] of points) for (const late of [false, true]) {
    test(`an abort during a step whose ops go on (${what}${late ? ", its answer after the window's end" : ""}), then a move: no later op of that step reaches A; the clean end still reaches A: the act tab's clean steps and act_end`, async () => {
      const b = new PayBrowser();
      const ac = new AbortController();
      let here = true, ops = -1, calls = -1, answered!: () => void;
      const prepared = new Promise<void>((r) => { answered = r; });
      const call = b.model.call;
      b.model.call = (op: string, args: any[] = [], o?: { wait?: number }) => {
        const answer = call(op, args, o);
        if (ops >= 0 || !at(b, op, args)) return answer;
        ac.abort();
        here = false; ops = b.ops.length; calls = b.calls.length;
        return late ? answer.then(async (v) => { await prepared; return v; }) : answer;
      };
      const removed: any[] = [];
      if (late) { const emit = b.emit.bind(b); b.emit = (ev) => { if (ev.ev === "tabs.onRemoved") removed.push(ev); else emit(ev); }; }
      const p = await prepare(b, {}, requestView(), ac.signal, () => here);
      assert.equal((p as { stop: string }).stop, PAY_TEXT.cancelled);
      assert.ok(ops >= 0, "the abort came");
      answered();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(removed.length, late ? 1 : 0, "act_end closed the act tab");
      const after = b.ops.slice(ops).map((o) => (o.op === "debugger.sendCommand" && o.args[0]?.tabId === ACT_TAB && !o.args[0]?.sessionId ? o.args[1] : `${o.op} ${JSON.stringify(o.args[0])} ${o.args[1] ?? ""}`));
      assert.deepEqual(after, CLEAN, "after the move, only the act tab's clean steps");
      assert.deepEqual(b.calls.slice(calls).filter((c) => RECEIVER.has(c.what)).map((c) => c.what), ["act_end"], "after the move, only act_end reaches the receiver");
      ended(b, true, what);
    });
  }
}

// C11's row of the lost window: a move before the act, and a link change, give the lost window's text at each stop.
test("a move or a link change while the preparation's last read of the act page waits (after the order's read) stops with the lost window's text: never a prepared result, never the order's own stop; so does one while the agent tab's frame tree is read, also when its domain stops", async () => {
  const empty = checkoutPage({ lines: ["Your cart is empty"] });
  for (const change of ["move", "link change"] as const) {
    for (const order of ["an order", "no total"] as const) {
      const name = `${change}, ${order}`;
      const b = new PayBrowser();
      if (order === "no total") b.pages.set(`${SHOP}/checkout?cart=1`, empty);
      let here = true, read = false, changed = false;
      b.onCall = (what) => {
        if (what === "order") read = true;
        else if (read && what === "act tree" && !changed) { changed = true; if (change === "move") here = false; else b.link = 2; }
      };
      const p = await prepare(b, {}, requestView(), new AbortController().signal, () => here);
      assert.ok(changed, `${name}: the change came during the last read`);
      assert.equal("stop" in p ? p.stop : "a prepared result", PAY_TEXT.lostBefore, name);
      ended(b, true, name);
    }
    const name = `${change}, the agent tab's frame tree with no domain`;
    const b = new PayBrowser();
    b.agentDomain = "";
    let here = true;
    b.onCall = (what) => { if (what === "agent Page.getFrameTree") { b.onCall = () => {}; if (change === "move") here = false; else b.link = 2; } };
    const p = await prepare(b, {}, requestView(), new AbortController().signal, () => here);
    assert.equal((p as { stop: string }).stop, PAY_TEXT.lostBefore, name);
    ended(b, false, name);
  }
});

test("c: an act_end that fails twice leaves its end to the window's next holder, which sends act_end before it gets the window (no rule 90 stays)", async () => {
  const b = new PayBrowser();
  const p = ok(await prepare(b));
  let fails = 2;
  b.endAnswer = () => (fails-- > 0 ? { error: "act not closed" } : { closed: 0 });
  await p.act!.end();
  assert.equal(b.actEnds, 2);
  assert.ok(b.logs.some((l) => l.includes("act_end failed twice")), b.logs.join("\n"));
  const next = await b.lock.act(1000);
  assert.equal(b.actEnds, 3, "the next holder's turn ends the left act first");
  assert.equal(b.rule90, null);
  next!();
});

// ---------------------------------------------------------------- the abort

test("the abort (the agent's cancel, the service's stop) ends the preparation at each step, and ends the act window: act_end once when it opened, no rule 90, the lock free", async () => {
  const points: [string, boolean][] = [["agent Page.getFrameTree", false], ["windows.create", true], ["pay_merchant_block", true], ["pay_cookies_copy", true], ["agent Runtime.evaluate", true],
    ["write", true], ["act_rules", true], ["fields", true], ["check", true], ["order", true]];
  for (const [at, opened] of points) {
    const b = new PayBrowser();
    const ac = new AbortController();
    b.onCall = (what) => { if (what === at) ac.abort(); };
    const p = await prepare(b, {}, requestView(), ac.signal);
    assert.equal((p as { stop: string }).stop, PAY_TEXT.cancelled, at);
    ended(b, opened, at);
  }
  // During check 8's wait: the turn, when it comes, goes at once.
  const b = new PayBrowser();
  const holder = await b.lock.act(1000);
  const ac = new AbortController();
  const p = prepare(b, { limits: { busyMs: 1000 } }, requestView(), ac.signal);
  setTimeout(() => ac.abort(), 20);
  assert.equal((await p as { stop: string }).stop, PAY_TEXT.cancelled);
  holder!();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(b.lock.held(), null, "the late turn went at once");
  assert.equal(b.calls.length, 0);
  // While the act page loads (an abort between the events).
  const c = new PayBrowser();
  c.pages.set(`${SHOP}/checkout?cart=1`, checkoutPage({ noLoad: true }));
  const ac2 = new AbortController();
  c.onCall = (what) => { if (what === "navigate" && c.count("navigate") === 2) setTimeout(() => ac2.abort(), 20); };
  assert.equal((await prepare(c, {}, requestView(), ac2.signal) as { stop: string }).stop, PAY_TEXT.cancelled);
  ended(c, true, "the act page's load");
});

// ---------------------------------------------------------------- PayRequests with the real preparation: each end ends the window

/** The card payments' part (pay-fakes.ts) whose preparation is the real one over a PayBrowser. */
async function payWithWindow(o: { waitMs?: number; limits?: Parameters<PayBrowser["prepare"]>[0] } = {}) {
  const { payWorld, withCard } = await import("./pay-fakes.ts");
  const b = new PayBrowser();
  b.pages.set(`${SHOP}/checkout?cart=2`, checkoutPage());
  const prep = b.prepare(o.limits);
  const w = payWorld({ waitMs: o.waitMs, cardPay: { prepare: (req, card, signal) => prep.prepare(req, card, signal, () => true) } });
  await withCard(w);
  return { b, w };
}

test("each end of a request without an act ends its act window once: the refusal, the expiry, a mismatch, a cancel (waiting and preparing), the service's stop (waiting and preparing), another total; act_end once, the lock free, no rule 90; the answer comes after the end", async () => {
  const { approvalSeal, evs, PAY, SCOPE_A } = await import("./pay-fakes.ts");
  const local = (signal?: AbortSignal) => ({ scope: SCOPE_A, admission: "local" as const, ...(signal ? { signal } : {}) });
  /** Start a call; wait for its pay_request, then end it by `how`; check the end and the answer's time. */
  const ends: [string, (w: any, ev: any, ac: AbortController) => void, string][] = [
    ["the operator's refusal", (w, ev) => w.part.pay.approve(ev.id, approvalSeal(w, ev, "refuse"), "operator"), PAY_TEXT.refused],
    ["a mismatch", (w, ev) => w.part.pay.approve(ev.id, approvalSeal(w, ev, "approve", { fields: { amount: "1.00" } }), "operator"), PAY_TEXT.mismatch],
    ["the agent's cancel while it waits", (_w, _ev, ac) => ac.abort(), PAY_TEXT.cancelled],
    ["the service's stop while it waits", (w) => w.part.pay.stop(), PAY_TEXT.lostBefore],
  ];
  for (const [what, how, text] of ends) {
    const { b, w } = await payWithWindow();
    try {
      const ac = new AbortController();
      let endsAtAnswer = -1;
      const call = w.part.pay!.open(PAY, local(ac.signal)).then((r) => { endsAtAnswer = b.actEnds; return r; });
      const { until } = await import("./pay-fakes.ts");
      await until(() => evs(w, "pay_request").length === 1, `${what}: the pay_request`);
      assert.equal(b.rule90, "example.com", `${what}: rule 90 holds while the operator approves`);
      assert.equal(b.lock.held(), "act", `${what}: the one private window is held`);
      how(w, evs(w, "pay_request")[0], ac);
      const r = await call;
      assert.equal(r.text, text, what);
      assert.equal(endsAtAnswer, 1, `${what}: the answer comes after act_end`);
      assert.ok(r.answer.endsWith("\nYour tabs could not reach example.com from the copy of the checkout to the end of the payment."), `${what}: the block's line`);
      await new Promise((res) => setTimeout(res, 20));
      ended(b, true, what);
    } finally { w.close(); }
  }
  // The expiry (a short wait).
  {
    const { b, w } = await payWithWindow({ waitMs: 80 });
    try {
      const r = await w.part.pay!.open(PAY, local());
      assert.equal(r.text, PAY_TEXT.expired);
      ended(b, true, "the expiry");
    } finally { w.close(); }
  }
  // Another total: the preparation's order is not the amount (no pay_request), and the window ends.
  {
    const { b, w } = await payWithWindow();
    try {
      const r = await w.part.pay!.open({ ...PAY, amount: "50.00" }, local());
      assert.equal(r.text, "The checkout's total is not 50.00 USD.");
      assert.equal(evs(w, "pay_request").length, 0);
      ended(b, true, "another total");
    } finally { w.close(); }
  }
  // A cancel and the service's stop during the preparation: the preparation ends its own window.
  for (const what of ["cancel", "stop"] as const) {
    const { b, w } = await payWithWindow();
    try {
      const ac = new AbortController();
      b.onCall = (c) => { if (c === "act_rules") { b.onCall = () => {}; if (what === "cancel") ac.abort(); else w.part.pay!.stop(); } };
      const r = await w.part.pay!.open(PAY, local(ac.signal));
      assert.equal(r.text, what === "cancel" ? PAY_TEXT.cancelled : PAY_TEXT.lostBefore);
      await new Promise((res) => setTimeout(res, 30));
      ended(b, true, `a ${what} during the preparation`);
      assert.equal(evs(w, "pay_request").length, 0);
    } finally { w.close(); }
  }
});

test("after the approval the act gets the prepared window (PayActContext.prepared); the request's end ends it once, also when the act ended it itself; a second request waits for the one private window and gets the busy text", async () => {
  const { approvalSeal, evs, PAY, SCOPE_A, SCOPE_B, until } = await import("./pay-fakes.ts");
  const { b, w } = await payWithWindow({ limits: { limits: { busyMs: 100 } } });
  try {
    let seen: unknown = null;
    w.actDoes = async (ctx) => {
      seen = ctx.prepared;
      assert.equal(b.rule90, "example.com", "rule 90 still holds in the act");
      await ctx.prepared!.end();
      return { state: "declined", text: PAY_TEXT.declined };
    };
    const call = w.part.pay!.open(PAY, { scope: SCOPE_A, admission: "local" });
    await until(() => evs(w, "pay_request").length === 1, "the pay_request");
    // Another scope's request waits for the one private window, which the first holds while the operator approves.
    const other = await w.part.pay!.open(PAY, { scope: SCOPE_B, admission: "local" });
    assert.equal(other.text, "Another payment or sign-in runs now. Try again in a minute.");
    assert.equal(b.count("windows.create"), 1);
    const ev = evs(w, "pay_request")[0];
    w.part.pay!.approve(ev.id, approvalSeal(w, ev, "approve"), "operator");
    const r = await call;
    assert.equal(r.text, PAY_TEXT.declined);
    assert.ok(seen instanceof PayActWindow, "the act's context holds the window");
    ended(b, true, "after the act");
    // The act that never ends its window: the request's end does.
    w.actDoes = async () => ({ state: "stopped", text: PAY_TEXT.noButton });
    const second = w.part.pay!.open(PAY, { scope: SCOPE_A, admission: "local" });
    await until(() => evs(w, "pay_request").length === 2, "the second pay_request");
    const ev2 = evs(w, "pay_request")[1];
    w.part.pay!.approve(ev2.id, approvalSeal(w, ev2, "approve"), "operator");
    assert.equal((await second).text, PAY_TEXT.noButton);
    assert.equal(b.actEnds, 2);
    assert.equal(b.rule90, null);
    assert.equal(b.lock.held(), null);
  } finally { w.close(); }
});

// C11, one Chrome for each profile: the card payment keeps one checkout at a time for the whole box. Each profile's
// preparation takes the box's checkout turn, then its own Chrome's private window.
test("checkoutLock: one checkout at a time for the whole box over two profiles' private windows; a turn that waits past its wait gets none; a private window held by another act gives the box's turn back", async () => {
  const box = new WindowLock(), winA = new WindowLock(), winB = new WindowLock();
  const a = checkoutLock(box, winA), b = checkoutLock(box, winB);
  const first = await a.act(1000);
  assert.ok(first, "the first checkout");
  assert.equal(winA.held(), "act");
  assert.equal(await b.act(30), null, "another profile's checkout waits for the box's turn, at most its wait");
  assert.equal(winB.held(), null, "it took no private window");
  const waiting = b.act(1000);
  first!();
  const second = await waiting;
  assert.ok(second, "the next checkout after the release");
  assert.deepEqual([winA.held(), winB.held(), box.held()], [null, "act", "act"]);
  second!();
  assert.equal(box.held(), null);
  // A sign-in act holds profile A's private window: the payment of A gets no turn, and the box's turn is free again.
  const act = await winA.act(1000);
  assert.equal(await a.act(30), null);
  assert.equal(box.held(), null, "the box's turn goes back");
  act!();
  const again = await a.act(1000);
  assert.ok(again);
  again!();
});
