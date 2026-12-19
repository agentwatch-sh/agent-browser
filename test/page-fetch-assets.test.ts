// PageFetch's guard with page-capture's asset setting (the option assets; src/page-capture-assets.ts), on the fakes of
// test/fetch-fakes.ts and the command's own AssetNetwork (never started: no proxy listens). No Chrome: every host and
// address here is a test value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { AssetNetwork } from "../src/page-capture-assets.ts";
import { FetchRefusal, type FetchAssets, type PageFetchOptions } from "../src/service/fetch/page-fetch.ts";
import { FetchWorld, sleep } from "./fetch-fakes.ts";

const URL1 = "https://pages.example.test/docs/a-page?token=test-query-value";
const LOCAL = { scope: "page-capture", admission: "local" as const };
const LIST = ["pages.example.test/docs", "cdn.example.test"];
const NAME = "support-fetch.json";
const header = (text: string) => text.slice(0, text.indexOf("\n\n"));
/** `url` with a user name and a password in it (made by the URL parser). */
const withUser = (url: string) => { const u = new URL(url); u.username = "someone"; u.password = "test-password"; return u.href; };

/**
 * A strict world with the asset setting: `passed` holds each host that pass() let go, `order` the passes ("pass" or
 * "deny") and the continues and fails in order, `sockets` each socket() call ("blocked" or "end", and its host); `net` is
 * the AssetNetwork behind them, whose `serves` is the proxy's rule.
 */
function assetWorld(o: { assets?: boolean; list?: boolean; more?: Partial<PageFetchOptions> } = {}) {
  const w = new FetchWorld();
  for (const [h, a] of Object.entries({ "cdn.example.test": "203.0.113.12", "img.assets.test": "203.0.113.21", "fonts.assets.test": "203.0.113.22", "js.assets.test": "203.0.113.23", "css.assets.test": "203.0.113.24", "ads.example.test": "203.0.113.13" })) w.resolver[h] = [a];
  w.resolver["inside.assets.test"] = ["10.0.0.5"];
  const lookups: string[] = [], passed: string[] = [], order: string[] = [], sockets: string[] = [];
  w.onOp = (s) => { if (s === "Fetch.continueRequest" || s === "Fetch.failRequest") order.push(s); };
  const net = new AssetNetwork({ entries: LIST, name: NAME, assets: "public" }, () => {});
  const assets: FetchAssets = {
    pass: (h) => { const ok = net.assets.pass(h); if (ok) passed.push(h); order.push(`${ok ? "pass" : "deny"} ${h}`); return ok; },
    socket: (h) => { const s = net.assets.socket(h); sockets.push(`${s} ${h}`); return s; },
  };
  const f = w.fetcher({
    resolve: async (h) => { lookups.push(h); const a = w.resolver[h]; if (!a) throw new Error("ENOTFOUND"); return a; },
    ...(o.list === false ? {} : { fetchList: () => ({ entries: LIST, name: NAME }) }),
    ...(o.assets === false ? {} : { assets }),
    ...o.more,
  });
  return { w, f, lookups, passed, order, sockets, net };
}
async function refusal(p: Promise<unknown>): Promise<FetchRefusal> {
  try { await p; } catch (e) { assert.ok(e instanceof FetchRefusal, String(e)); return e; }
  assert.fail("the call did not fail");
}

test("assets: an off-list GET of an image, a stylesheet, a font or a script over https on the default port goes on when its host passes the address rule, also a worker's script; pass() gets its host before Fetch.continueRequest, and it is not counted as blocked", async () => {
  const { w, f, lookups, passed, order } = assetWorld();
  const answers: Record<string, string> = {};
  const steps: string[][] = [];
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      for (const [k, url, type] of [["image", "https://img.assets.test/a.png", "Image"], ["style", "https://css.assets.test/site.css", "Stylesheet"], ["font", "https://fonts.assets.test/f.woff2", "Font"], ["script", "https://js.assets.test/app.js", "Script"], ["again", "https://img.assets.test/b.png?v=1", "Image"], ["offPath", "https://pages.example.test/static/logo.png", "Image"]]) {
        const at = order.length;
        answers[k] = await x.pause(url, { type });
        steps.push(order.slice(at));
      }
      x.cdp("Target.attachedToTarget", { sessionId: "S-worker", targetInfo: { type: "worker", url: "https://pages.example.test/docs/w.js" }, waitingForDebugger: true });
      await sleep(30);
      answers.worker = await x.pause("https://js.assets.test/import.js", { session: "S-worker", type: "Script" });
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  assert.deepEqual(answers, { image: "continue", style: "continue", font: "continue", script: "continue", again: "continue", offPath: "continue", worker: "continue" });
  assert.deepEqual(steps.slice(0, 4), [["pass img.assets.test", "Fetch.continueRequest"], ["pass css.assets.test", "Fetch.continueRequest"], ["pass fonts.assets.test", "Fetch.continueRequest"], ["pass js.assets.test", "Fetch.continueRequest"]], "each host before its continue");
  assert.deepEqual(passed, ["img.assets.test", "css.assets.test", "fonts.assets.test", "js.assets.test", "img.assets.test", "pages.example.test", "js.assets.test"]);
  assert.ok(header(text).endsWith("\nFetch list: strict (0 requests blocked)"), header(text));
  assert.deepEqual([...new Set(lookups)].sort(), ["css.assets.test", "fonts.assets.test", "img.assets.test", "js.assets.test", "pages.example.test"], "the address rule of each asset host, once per fetch");
});

test("assets: every other off-list request fails as today and counts as blocked, with no pass and no lookup of its host: a POST or HEAD of an image, an XHR, a fetch, an EventSource, a ping, media, a manifest, Other, a frame's document, a child frame's document, http, another port, a user name", async () => {
  const { w, f, lookups, passed } = assetWorld();
  const answers: Record<string, string> = {};
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      const I = "https://img.assets.test/a.png";
      answers.post = await x.pause(I, { type: "Image", method: "POST" });
      answers.head = await x.pause(I, { type: "Image", method: "HEAD" });
      for (const t of ["XHR", "Fetch", "EventSource", "Ping", "Media", "Manifest", "Other", "Prefetch", "WebSocket", "TextTrack"]) answers[t] = await x.pause(`https://ads.example.test/${t}`, { type: t });
      answers.frame = await x.pause("https://ads.example.test/frame.html", { type: "Document", frameId: "F2" });
      x.cdp("Target.attachedToTarget", { sessionId: "S-frame", targetInfo: { type: "iframe", url: "https://pages.example.test/docs/f.html" }, waitingForDebugger: true });
      await sleep(30);
      answers.childFrame = await x.pause("https://ads.example.test/inner.html", { session: "S-frame", type: "Document", frameId: "F3" });
      answers.http = await x.pause("http://img.assets.test/a.png", { type: "Image" });
      answers.port = await x.pause("https://img.assets.test:8443/a.png", { type: "Image" });
      answers.user = await x.pause(withUser("https://img.assets.test/a.png"), { type: "Image" });
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  assert.ok(Object.values(answers).every((a) => a === "fail"), JSON.stringify(answers));
  assert.equal(Object.keys(answers).length, 17);
  assert.ok(header(text).endsWith("\nFetch list: strict (17 requests blocked)"), header(text));
  assert.deepEqual(passed, []);
  assert.deepEqual(lookups.filter((h) => h !== "pages.example.test"), [], "the list refuses them before the address rule");
});

test("assets: an asset whose host fails the address rule (a private address, no address) fails and counts as blocked; past the fetch's host limit an asset fails, and the fetch goes on", async () => {
  const { w, f, passed } = assetWorld({ more: { limits: { hosts: 3 } } });
  const answers: string[] = [];
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      answers.push(await x.pause("https://inside.assets.test/a.png", { type: "Image" }));
      answers.push(await x.pause("https://nowhere.assets.test/a.png", { type: "Image" }));
      answers.push(await x.pause("https://img.assets.test/a.png", { type: "Image" }));
      answers.push(await x.pause("https://js.assets.test/a.js", { type: "Script" }));
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  // The page's host, the private one and the one with no address fill the limit of 3.
  assert.deepEqual(answers, ["fail", "fail", "fail", "fail"]);
  assert.deepEqual(passed, []);
  assert.ok(header(text).endsWith("\nFetch list: strict (4 requests blocked)"), header(text));
  const { w: v, f: g, passed: p2 } = assetWorld({ more: { limits: { hosts: 3 } } });
  const more: string[] = [];
  v.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      for (const h of ["img", "js", "css"]) more.push(await x.pause(`https://${h}.assets.test/a`, { type: "Image" }));
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  await g.fetch(LOCAL, { url: URL1 });
  assert.deepEqual(more, ["continue", "continue", "fail"], "the page's host and two more; the next host fails");
  assert.deepEqual(p2, ["img.assets.test", "js.assets.test"]);
});

/**
 * One paused request as Chrome's Fetch domain gives it; with `from`, a redirect of that request (measured on Chromium
 * 156: each hop pauses again at the request stage with a new request id, `redirectedRequestId`, the same networkId and
 * the same resource type). The guard's answer, or "none".
 */
async function paused(w: FetchWorld, id: string, url: string, type: string, from?: string, frameId = w.frame): Promise<string> {
  w.cdp("Fetch.requestPaused", { requestId: id, request: { url, method: "GET" }, resourceType: type, frameId, networkId: from ?? id, ...(from ? { redirectedRequestId: from } : {}) });
  for (let i = 0; i < 400 && !w.answered.has(id); i++) await sleep(5);
  return w.answered.get(id) ?? "none";
}

test("assets: each hop of a redirect is a request of its own for the guard: an asset that redirects to another public host passes, and that host goes to pass() before its continue; a hop to a private address, to http:, to port 8443, with a user name, or of a frame's document fails and counts as blocked", async () => {
  const { w, f, passed, order } = assetWorld();
  w.resolver["cdn2.assets.test"] = ["203.0.113.25"];
  const answers: Record<string, string> = {};
  let hop: string[] = [];
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      answers.first = await paused(x, "r1", "https://img.assets.test/r1.png", "Image");
      const at = order.length;
      answers.public = await paused(x, "r1.1", "https://cdn2.assets.test/x.png", "Image", "r1");
      hop = order.slice(at);
      for (const [k, url] of [["private", "https://inside.assets.test/x.png"], ["http", "http://cdn2.assets.test/x.png"], ["port", "https://cdn2.assets.test:8443/x.png"], ["user", withUser("https://cdn2.assets.test/x.png")]]) {
        answers[`${k}First`] = await paused(x, `r-${k}`, `https://img.assets.test/${k}.png`, "Image");
        answers[k] = await paused(x, `r-${k}.1`, url, "Image", `r-${k}`);
      }
      // A frame's document on the list that redirects off the list.
      answers.frameFirst = await paused(x, "r-doc", "https://pages.example.test/docs/frame.html", "Document", undefined, "F2");
      answers.document = await paused(x, "r-doc.1", "https://cdn2.assets.test/frame.html", "Document", "r-doc", "F2");
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  assert.deepEqual(answers, { first: "continue", public: "continue", privateFirst: "continue", private: "fail", httpFirst: "continue", http: "fail", portFirst: "continue", port: "fail", userFirst: "continue", user: "fail", frameFirst: "continue", document: "fail" });
  assert.deepEqual(hop, ["pass cdn2.assets.test", "Fetch.continueRequest"], "the new host before its continue");
  assert.deepEqual([...new Set(passed)].sort(), ["cdn2.assets.test", "img.assets.test"], "no host of a failed hop");
  assert.ok(header(text).endsWith("\nFetch list: strict (5 requests blocked)"), header(text));
});

test("assets: the main document must still be on the list; a redirect or a navigation off the list ends the fetch as today", async () => {
  const { w, f, passed } = assetWorld();
  w.pages[URL1] = { redirects: ["https://img.assets.test/landing"] };
  const e = await refusal(f.fetch(LOCAL, { url: URL1 }));
  assert.equal(e.message, `Not fetched (refused): The page went on to an address that is not on the fetch list in ${NAME}.`);
  const { w: v, f: g } = assetWorld();
  v.pages[URL1] = { after: async (x) => { await x.pageNavigates("https://img.assets.test/next.png"); } };
  assert.equal((await refusal(g.fetch(LOCAL, { url: URL1 }))).message, `Not fetched (refused): The page went on to an address that is not on the fetch list in ${NAME}.`);
  assert.deepEqual(passed, []);
});

const OFF_SOCKET = `Not fetched (refused): The page opened a connection to an address that is not on the fetch list in ${NAME}.`;
const SOCKET_EVENTS = ["Network.webSocketCreated", "Network.webTransportCreated"];
/** A socket's URL of `ev` to `host` (wss: for a WebSocket, https: for a WebTransport). */
const socketUrl = (ev: string, host: string, path = "/live") => `${ev.includes("Socket") ? "wss" : "https"}://${host}${path}`;

test("assets: an off-list WebSocket or WebTransport to a host that is not on the list counts once as blocked, and the fetch goes on; from then on the proxy refuses that host, also when its asset passed before, and no later asset of it passes; other hosts go on", async () => {
  for (const ev of SOCKET_EVENTS) {
    const { w, f, passed, order, sockets, net } = assetWorld();
    const answers: Record<string, string> = {};
    let after: string[] = [];
    w.pages[URL1] = {
      after: async (x) => {
        x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
        answers.before = await x.pause("https://img.assets.test/a.png", { type: "Image" });
        assert.equal(net.serves("img.assets.test", 443), true, ev);
        x.cdp(ev, { requestId: "s1", url: socketUrl(ev, "img.assets.test") });
        const at = order.length;
        answers.later = await x.pause("https://img.assets.test/b.png", { type: "Image" });
        after = order.slice(at);
        answers.script = await x.pause("https://img.assets.test/c.js", { type: "Script" });
        answers.other = await x.pause("https://css.assets.test/s.css", { type: "Stylesheet" });
        x.cdp("Network.loadingFinished", { requestId: "hold" });
      },
    };
    const text = await f.fetch(LOCAL, { url: URL1 });
    assert.deepEqual(answers, { before: "continue", later: "fail", script: "fail", other: "continue" }, ev);
    assert.deepEqual(after, ["deny img.assets.test", "Fetch.failRequest"], ev);
    assert.deepEqual(sockets, ["blocked img.assets.test"], ev);
    assert.ok(header(text).endsWith("\nFetch list: strict (3 requests blocked)"), `${ev}: the socket and the two later assets; ${header(text)}`);
    assert.deepEqual(passed, ["img.assets.test", "css.assets.test"], ev);
    assert.deepEqual([net.serves("img.assets.test", 443), net.serves("IMG.assets.test", 443), net.serves("css.assets.test", 443), net.serves("pages.example.test", 443), net.serves("cdn.example.test", 443)], [false, false, true, true, true], ev);
    assert.deepEqual(net.counts(), { on: true, hosts: 2, requests: 2 }, `${ev}: the denied host that served an asset stays counted`);
    assert.match(w.log[0], /, result ok, .*, 1 websockets, 3 blocked by the fetch list$/, ev);
  }
});

test("assets: an off-list socket to an IP literal (v4, v6), over ws:, on another port, or to a host with a final dot is blocked the same way, and the fetch goes on", async () => {
  const { w, f, sockets, net, passed } = assetWorld();
  const answers: Record<string, string> = {};
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      answers.v4 = await x.pause("https://203.0.113.13/a.png", { type: "Image" });
      answers.v6 = await x.pause("https://[2001:db8::5]/a.png", { type: "Image" });
      answers.js = await x.pause("https://js.assets.test/a.js", { type: "Script" });
      answers.font = await x.pause("https://fonts.assets.test/f.woff2", { type: "Font" });
      for (const url of ["wss://203.0.113.13/live", "wss://[2001:db8::5]/live", "ws://js.assets.test/live", "wss://fonts.assets.test.:8443/live", "ws://ads.example.test/live"]) x.cdp("Network.webSocketCreated", { requestId: url, url });
      answers.v4Later = await x.pause("https://203.0.113.13/b.png", { type: "Image" });
      answers.v6Later = await x.pause("https://[2001:db8::5]/b.png", { type: "Image" });
      answers.jsLater = await x.pause("https://js.assets.test/b.js", { type: "Script" });
      answers.fontLater = await x.pause("https://fonts.assets.test/g.woff2", { type: "Font" });
      answers.adsLater = await x.pause("https://ads.example.test/a.png", { type: "Image" });
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  assert.deepEqual(answers, { v4: "continue", v6: "continue", js: "continue", font: "continue", v4Later: "fail", v6Later: "fail", jsLater: "fail", fontLater: "fail", adsLater: "fail" });
  assert.deepEqual(sockets, ["blocked 203.0.113.13", "blocked 2001:db8::5", "blocked js.assets.test", "blocked fonts.assets.test.", "blocked ads.example.test"]);
  assert.ok(header(text).endsWith("\nFetch list: strict (10 requests blocked)"), header(text));
  assert.deepEqual(passed, ["203.0.113.13", "2001:db8::5", "js.assets.test", "fonts.assets.test"]);
  for (const h of ["203.0.113.13", "[2001:db8::5]", "2001:db8::5", "js.assets.test", "fonts.assets.test", "fonts.assets.test.", "ads.example.test"]) assert.equal(net.serves(h, 443), false, h);
  assert.equal(net.serves("pages.example.test", 443), true);
});

test("assets: an asset whose address check is still running when a socket to its host comes does not pass: pass() decides after the check", async () => {
  let open = () => {};
  const gate = new Promise<void>((r) => { open = r; });
  const { w, f, lookups, order, sockets, net, passed } = assetWorld({
    more: { resolve: async (h) => { lookups.push(h); if (h === "slow.assets.test") { await gate; return ["203.0.113.30"]; } const a = w.resolver[h]; if (!a) throw new Error("ENOTFOUND"); return a; } },
  });
  let answer = "", steps: string[] = [];
  w.pages[URL1] = {
    after: async (x) => {
      x.cdp("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } });
      const at = order.length;
      const p = x.pause("https://slow.assets.test/a.png", { type: "Image" });
      for (let i = 0; i < 200 && !lookups.includes("slow.assets.test"); i++) await sleep(5);
      assert.ok(lookups.includes("slow.assets.test"), "the check runs");
      x.cdp("Network.webSocketCreated", { requestId: "s1", url: "wss://slow.assets.test/live" });
      open();
      answer = await p;
      steps = order.slice(at);
      x.cdp("Network.loadingFinished", { requestId: "hold" });
    },
  };
  const text = await f.fetch(LOCAL, { url: URL1 });
  assert.equal(answer, "fail");
  assert.deepEqual(sockets, ["blocked slow.assets.test"]);
  assert.deepEqual(steps, ["deny slow.assets.test", "Fetch.failRequest"]);
  assert.deepEqual(passed, []);
  assert.ok(header(text).endsWith("\nFetch list: strict (2 requests blocked)"), header(text));
  assert.equal(net.serves("slow.assets.test", 443), false);
  assert.deepEqual(net.counts(), { on: true, hosts: 0, requests: 0 });
});

test("assets: an off-list socket to a host on the list (a path outside its entry, ws:, another port, a final dot) ends the fetch as before, and the proxy serves no host from then on; a socket on the list does neither", async () => {
  const cases: [string, string][] = [];
  for (const ev of SOCKET_EVENTS) cases.push([ev, socketUrl(ev, "pages.example.test")], [ev, socketUrl(ev, "cdn.example.test:8443")], [ev, socketUrl(ev, "PAGES.example.test.", "/docs/live")]);
  cases.push(["Network.webSocketCreated", "ws://cdn.example.test/live"]);
  for (const [ev, url] of cases) {
    const { w, f, sockets, net } = assetWorld();
    w.pages[URL1] = { after: async (x) => { await x.pause("https://img.assets.test/a.png", { type: "Image" }); x.cdp(ev, { requestId: "s1", url }); } };
    const e = await refusal(f.fetch(LOCAL, { url: URL1 }));
    assert.equal(e.message, OFF_SOCKET, url);
    assert.equal(sockets.length, 1, url);
    assert.match(sockets[0], /^end (pages|cdn)\.example\.test\.?$/, url);
    assert.deepEqual([net.serves("pages.example.test", 443), net.serves("cdn.example.test", 443), net.serves("img.assets.test", 443)], [false, false, false], url);
  }
  const { w, f, sockets, net } = assetWorld();
  w.pages[URL1] = { after: (x) => { x.cdp("Network.webSocketCreated", { requestId: "s2", url: "wss://cdn.example.test/live" }); x.cdp("Network.webTransportCreated", { requestId: "s3", url: "https://pages.example.test/docs/wt" }); } };
  assert.ok(header(await f.fetch(LOCAL, { url: URL1 })).endsWith("\nFetch list: strict (0 requests blocked)"));
  assert.deepEqual(sockets, []);
  assert.equal(net.serves("pages.example.test", 443), true);
});

test("without the setting an off-list socket ends the fetch as before, also one to a host that is not on the list (an IP literal, ws:)", async () => {
  for (const url of ["wss://img.assets.test/live", "wss://203.0.113.13/live", "ws://ads.example.test/live"]) {
    const { w, f, sockets } = assetWorld({ assets: false });
    w.pages[URL1] = { after: (x) => { x.cdp("Network.webSocketCreated", { requestId: "s1", url }); } };
    assert.equal((await refusal(f.fetch(LOCAL, { url: URL1 }))).message, OFF_SOCKET, url);
    assert.deepEqual(sockets, [], url);
  }
});

test("without the setting an off-list image fails as today; with no fetch list (the service) the option does nothing", async () => {
  const { w, f, passed } = assetWorld({ assets: false });
  let answer = "";
  w.pages[URL1] = { after: async (x) => { answer = await x.pause("https://img.assets.test/a.png", { type: "Image" }); } };
  assert.ok(header(await f.fetch(LOCAL, { url: URL1 })).endsWith("\nFetch list: strict (1 request blocked)"));
  assert.equal(answer, "fail");
  assert.deepEqual(passed, []);
  const { w: v, f: g, passed: p2, sockets } = assetWorld({ list: false });
  v.pages[URL1] = { after: async (x) => { answer = await x.pause("https://img.assets.test/a.png", { type: "Image" }); x.cdp("Network.webSocketCreated", { requestId: "s3", url: "wss://other.example.test/live" }); } };
  assert.ok(!header(await g.fetch(LOCAL, { url: URL1 })).includes("Fetch list"));
  assert.equal(answer, "continue");
  assert.deepEqual([p2, sockets], [[], []]);
});
