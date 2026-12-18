// PageFetch's guard with page-capture's asset setting (the option assets; src/page-capture-assets.ts), on the fakes of
// test/fetch-fakes.ts. No Chrome: every host and address here is a test value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FetchRefusal, type FetchAssets, type PageFetchOptions } from "../src/service/fetch/page-fetch.ts";
import { FetchWorld, sleep } from "./fetch-fakes.ts";

const URL1 = "https://pages.example.test/docs/a-page?token=test-query-value";
const LOCAL = { scope: "page-capture", admission: "local" as const };
const LIST = ["pages.example.test/docs", "cdn.example.test"];
const NAME = "support-fetch.json";
const header = (text: string) => text.slice(0, text.indexOf("\n\n"));
/** `url` with a user name and a password in it (made by the URL parser). */
const withUser = (url: string) => { const u = new URL(url); u.username = "someone"; u.password = "test-password"; return u.href; };

/** A strict world with the asset setting: `passed` holds each host that pass() got, `order` the passes and the continues in order. */
function assetWorld(o: { assets?: boolean; list?: boolean; more?: Partial<PageFetchOptions> } = {}) {
  const w = new FetchWorld();
  for (const [h, a] of Object.entries({ "cdn.example.test": "203.0.113.12", "img.assets.test": "203.0.113.21", "fonts.assets.test": "203.0.113.22", "js.assets.test": "203.0.113.23", "css.assets.test": "203.0.113.24", "ads.example.test": "203.0.113.13" })) w.resolver[h] = [a];
  w.resolver["inside.assets.test"] = ["10.0.0.5"];
  const lookups: string[] = [], passed: string[] = [], order: string[] = [];
  let sockets = 0;
  w.onOp = (s) => { if (s === "Fetch.continueRequest" || s === "Fetch.failRequest") order.push(s); };
  const assets: FetchAssets = { pass: (h) => { passed.push(h); order.push(`pass ${h}`); }, socket: () => { sockets++; } };
  const f = w.fetcher({
    resolve: async (h) => { lookups.push(h); const a = w.resolver[h]; if (!a) throw new Error("ENOTFOUND"); return a; },
    ...(o.list === false ? {} : { fetchList: () => ({ entries: LIST, name: NAME }) }),
    ...(o.assets === false ? {} : { assets }),
    ...o.more,
  });
  return { w, f, lookups, passed, order, sockets: () => sockets };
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

test("assets: an off-list WebSocket or WebTransport ends the fetch as today (Chromium 156 has no CDP block of a socket) and tells the setting, so the proxy serves no more host; a socket on the list does neither", async () => {
  for (const ev of ["Network.webSocketCreated", "Network.webTransportCreated"]) {
    const { w, f, sockets } = assetWorld();
    w.pages[URL1] = { after: async (x) => { await x.pause("https://img.assets.test/a.png", { type: "Image" }); x.cdp(ev, { requestId: "s1", url: ev.includes("Socket") ? "wss://img.assets.test/live" : "https://img.assets.test/wt" }); } };
    const e = await refusal(f.fetch(LOCAL, { url: URL1 }));
    assert.equal(e.message, `Not fetched (refused): The page opened a connection to an address that is not on the fetch list in ${NAME}.`, ev);
    assert.equal(sockets(), 1, ev);
  }
  const { w, f, sockets } = assetWorld();
  w.pages[URL1] = { after: (x) => { x.cdp("Network.webSocketCreated", { requestId: "s2", url: "wss://cdn.example.test/live" }); } };
  await f.fetch(LOCAL, { url: URL1 });
  assert.equal(sockets(), 0);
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
  assert.deepEqual([p2, sockets()], [[], 0]);
});
