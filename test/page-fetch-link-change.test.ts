// PageFetch across a link change of the shared Chrome (contract C11, PageFetch: the lost window): the real PageFetch over
// the relay's real model, behind it test/fake-bridge.ts's receiver, and behind that one test/fetch-fakes.ts world for each
// Chrome. A link end, a new hello and a new Chrome all reach the model as the daemon's link lines. Every host and address
// is a test value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FetchRefusal, PageFetch } from "../src/service/fetch/page-fetch.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { FAKE_BUNDLE, FetchWorld } from "./fetch-fakes.ts";
import { harness, lineOf, until } from "./fake-bridge.ts";

const URL1 = "https://pages.example.test/docs/a-page";
const LINE = lineOf(["a.example"]);
const LOCAL = { scope: "web-1", admission: "local" as const };
/** The ops of PageFetch's port that reach a Chrome; the model's own ops of a link up stay the fake receiver's. */
const CHROME_OPS = new Set(["windows.create", "windows.get", "debugger.attach", "debugger.sendCommand"]);

test("the shared Chrome: a link change while the guard checks the page's host, or while the window moves off the screen, ends the fetch with the lost window's text; no op of the fetch reaches the new link, whose Chrome has the fetch tab's and the fetch window's ids, and its receiver gets at most fetch_end", { timeout: 60_000 }, async () => {
  for (const at of ["the guard's lookup", "the move"] as const) {
    const h = await harness();
    try {
      await h.ready(LINE);
      const port = h.relay.model.actPort();
      const worlds: FetchWorld[] = [];
      const now = () => worlds.at(-1)!;
      const chrome = () => {
        const w = new FetchWorld();
        w.pages[URL1] = { status: 200, title: "The Test Page" };
        // The fake tab's events go through the real model (C10's bridge events), as the receiver sends them.
        (w as any).emit = (ev: Record<string, any>) => { if (w !== now()) return; const { ev: name, ...fields } = ev; h.fake.emit(name, fields); };
        worlds.push(w);
      };
      chrome();
      h.fake.op = async ({ op, args }) => {
        if (!CHROME_OPS.has(op)) return undefined;
        try { return (await now().model().call(op, args)) ?? null; } catch (e) { return { error: (e as Error).message }; }
      };
      let changed: Promise<void> | null = null;
      const newChrome = () => (changed ??= (async () => {
        h.fake.line({ t: "link", up: false });
        await until(() => port.notReady() !== null, "the link's end");
        chrome();
        h.fake.line({ t: "link", up: true, version: "0.3.20" });
        h.fake.line(LINE);
        await until(() => port.notReady() === null, "the new link");
      })());
      // The address rule's lookups: the call's own (before any window), then the guard's of the main document.
      let lookups = 0;
      const f = new PageFetch({
        model: port, receiver: { features: () => now().features, request: (op) => now().receiver().request(op) }, lock: new WindowLock(), log: () => {},
        screen: { size: () => ({ width: 1280, height: 800 }), moveOff: async () => { if (at === "the move") await newChrome(); return 1; } },
        resolve: async () => { if (++lookups === 2 && at === "the guard's lookup") await newChrome(); return ["203.0.113.10"]; },
        bundle: () => FAKE_BUNDLE,
        limits: { readyMs: 3000, wholeMs: 8000, settleMs: 40, quietMs: 10, endMs: 2000, receiverMs: 1000, moveMs: 1000, goneMs: 150 },
      });
      const e = await f.fetch(LOCAL, { url: URL1 }).then(() => null, (x) => x);
      assert.ok(e instanceof FetchRefusal, `${at}: ${String(e)}`);
      assert.equal(e.message, "Not fetched (unavailable): The agent browser lost its fetch window before the page was ready.", at);
      assert.ok(changed, `${at}: a new Chrome`);
      await changed;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(worlds.length, 2, at);
      assert.ok(worlds[0].calls.some((c) => c.op === "windows.create"), `${at}: the fetch window opened in the first Chrome`);
      // A fetch that saw the link's end ended before the new link, so its fetch_end never reached the new Chrome.
      assert.deepEqual(now().calls.map((c) => `${c.op} ${JSON.stringify(c.args[0] ?? null)}`), at === "the move" ? ["fetch_end null"] : [], `${at}: the new Chrome answers for tab 51 and window 50, and gets nothing of the fetch but fetch_end`);
    } finally { await h.close(); }
  }
});
