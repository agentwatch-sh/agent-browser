// PageFetch's step on the open page (src/service/fetch/page-fetch.ts, FetchStep; `agent-browser page-capture`), on the
// fakes of test/fetch-fakes.ts: the step runs after the ready wait and the conversion, before fetch_end, with the guard
// on; a failed, slow or rejected step still ends the window; a call with no step is as before. No Chrome.

import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_METHODS, type FetchStep, type FetchStepPage } from "../src/service/fetch/page-fetch.ts";
import { FetchWorld, sleep } from "./fetch-fakes.ts";
import { makePdf } from "./pdf-fixture.ts";

const URL1 = "https://pages.example.test/docs/a-page?token=test-query-value";
const LOCAL = { scope: "web-1", admission: "local" as const };
const strict = (w: FetchWorld) => w.fetcher({ fetchList: () => ({ entries: ["pages.example.test/docs", "cdn.example.test"], name: "support-fetch.json" }) });
/** The world's steps in order: each op of the bridge, each CDP method with an evaluation's tag. */
function trace(w: FetchWorld): string[] {
  const steps: string[] = [];
  w.onOp = (s) => steps.push(s);
  const end = w.receiver().request;
  w.receiver = () => ({ features: () => w.features, request: async (op: "fetch_end") => { steps.push(op); return end(op); } });
  return steps;
}

test("a step runs on the open page after the ready wait and the conversion, before fetch_end; its value comes back with the answer, which is the same as with no step", async () => {
  const w = new FetchWorld();
  w.resolver["cdn.example.test"] = ["203.0.113.12"];
  const steps = trace(w);
  const seen: FetchStepPage[] = [];
  const step: FetchStep<string> = { ms: 1000, run: async (page) => { seen.push(page); await page.send("Page.getLayoutMetrics"); return "the value"; } };
  const a = await strict(w).fetchAnswer(LOCAL, { url: URL1 }, step);
  assert.deepEqual(a.step, { ok: true, value: "the value" });
  assert.equal(seen[0].kind, "html");
  const at = (s: string) => steps.indexOf(s);
  assert.ok(at("Runtime.evaluate convert") >= 0 && at("Runtime.evaluate convert") < at("Page.getLayoutMetrics") && at("Page.getLayoutMetrics") < at("fetch_end"), steps.join(", "));
  assert.equal(w.fetchEnds, 1);
  assert.equal(w.sent.find((s) => s.method === "Page.getLayoutMetrics")!.session, undefined, "on the tab's own session");
  // The same fetch with no step: the same answer (and no key `step`).
  const v = new FetchWorld();
  const b = await strict(v).fetchAnswer(LOCAL, { url: URL1 });
  assert.ok(!("step" in b));
  const { step: _, ...rest } = a;
  assert.deepEqual(rest, b);
  assert.equal(b.checkPage, false);
  assert.deepEqual(w.methods().filter((m) => m !== "Page.getLayoutMetrics"), v.methods(), "the step adds only its own commands");
});

test("the guard holds each request while the step runs: one off the list fails, one on it goes on", async () => {
  const w = new FetchWorld();
  w.resolver["cdn.example.test"] = ["203.0.113.12"];
  const answers: string[] = [];
  const step: FetchStep<null> = { ms: 2000, run: async () => {
    answers.push(await w.pause("https://ads.example.test/lazy.png", { type: "Image" }), await w.pause("https://cdn.example.test/lazy.png", { type: "Image" }));
    return null;
  } };
  const a = await strict(w).fetchAnswer(LOCAL, { url: URL1 }, step);
  assert.deepEqual(answers, ["fail", "continue"]);
  assert.equal(a.step?.ok, true);
});

test("a step that fails, a slow step and a step that sends a command outside its list each end with their reason; the answer stays the fetch's, and the window ends", async () => {
  // It fails.
  const w = new FetchWorld();
  const err = new Error("the step's own error");
  const a = await w.fetcher().fetchAnswer(LOCAL, { url: URL1 }, { ms: 1000, run: async () => { throw err; } });
  assert.deepEqual(a.step, { ok: false, why: "failed", error: err });
  assert.match(a.text, /^URL: /);
  assert.equal(w.fetchEnds, 1);
  // It throws at once (not in a promise).
  const t = new FetchWorld();
  const b = await t.fetcher().fetchAnswer(LOCAL, { url: URL1 }, { ms: 1000, run: (() => { throw err; }) as () => Promise<never> });
  assert.equal(b.step?.ok === false && b.step.why, "failed");
  assert.equal(t.fetchEnds, 1);
  // It never ends: its limit ends it, the window ends, and a later send fails with no command.
  const s = new FetchWorld();
  let page: FetchStepPage | null = null;
  const t0 = performance.now();
  const c = await s.fetcher().fetchAnswer(LOCAL, { url: URL1 }, { ms: 150, run: (p) => { page = p; return new Promise<never>(() => {}); } });
  assert.deepEqual(c.step, { ok: false, why: "timeout" });
  assert.equal(s.fetchEnds, 1);
  assert.ok(performance.now() - t0 < 2000);
  const before = s.sent.length;
  await assert.rejects(page!.send("Page.getLayoutMetrics"), /the step ended/);
  assert.equal(s.sent.length, before, "nothing sent after the step's end");
  // A command outside its list: refused with no send (the guard's Fetch, an input, a script, a target).
  const x = new FetchWorld();
  const refused: string[] = [];
  const d = await x.fetcher().fetchAnswer(LOCAL, { url: URL1 }, { ms: 1000, run: async (p) => {
    for (const m of ["Fetch.disable", "Input.dispatchKeyEvent", "Runtime.evaluate", "Target.createTarget", "Network.setBlockedURLs", "Emulation.setDeviceMetricsOverride"]) await p.send(m).catch((e: Error) => refused.push(e.message));
    return 1;
  } });
  assert.equal(refused.length, 6, refused.join("; "));
  assert.ok(refused.every((r) => r.startsWith("a step does not send ")));
  assert.ok(!x.sent.some((s) => s.method === "Fetch.disable" || s.method.startsWith("Input.") || s.method === "Target.createTarget"));
  assert.deepEqual(d.step, { ok: true, value: 1 });
  assert.deepEqual([...STEP_METHODS], ["Page.getLayoutMetrics", "Page.captureScreenshot"]);
});

test("a step during which the main frame navigates, or the page goes off the list, ends as changed", async () => {
  const w = new FetchWorld();
  const a = await strict(w).fetchAnswer(LOCAL, { url: URL1 }, { ms: 2000, run: async () => { await w.pageNavigates("https://pages.example.test/docs/next"); return 1; } });
  assert.deepEqual(a.step, { ok: false, why: "changed" });
  assert.equal(w.fetchEnds, 1);
  const v = new FetchWorld();
  const b = await strict(v).fetchAnswer(LOCAL, { url: URL1 }, { ms: 2000, run: async () => { await v.pageNavigates("https://other.example.test/next"); return 1; } });
  assert.equal(b.step?.ok === false && b.step.why, "changed");
  assert.match(a.text, /^URL: https:\/\/pages\.example\.test\/docs\/a-page/, "the answer is the fetch's");
});

test("a PDF: the step gets kind pdf; an answer from the memory runs no step (null)", async () => {
  const w = new FetchWorld();
  const U = "https://pages.example.test/docs/a.pdf";
  w.pages[U] = { status: 200, mime: "application/pdf", body: makePdf([["PDF-TEXT: one line."]]) };
  const kinds: string[] = [];
  const a = await w.fetcher().fetchAnswer(LOCAL, { url: U }, { ms: 1000, run: async (p) => { kinds.push(p.kind); return null; } });
  assert.deepEqual([kinds, a.kind, a.step], [["pdf"], "pdf", { ok: true, value: null }]);
  const v = new FetchWorld();
  v.pages[URL1] = { main: "x".repeat(150_000) };
  const f = v.fetcher();
  let runs = 0;
  const step = { ms: 1000, run: async () => ++runs };
  assert.deepEqual((await f.fetchAnswer(LOCAL, { url: URL1 }, step)).step, { ok: true, value: 1 });
  const b = await f.fetchAnswer(LOCAL, { url: URL1, offset: 100_000 }, step);
  assert.equal(b.step, null);
  assert.equal(runs, 1);
  assert.equal(v.fetchEnds, 1, "one window");
  await sleep(1);
});

test("the check page's rule comes with the answer as checkPage", async () => {
  const w = new FetchWorld();
  w.pages[URL1] = { status: 403, title: "Security Verification" };
  const a = await w.fetcher().fetchAnswer(LOCAL, { url: URL1 });
  assert.equal(a.checkPage, true);
  assert.deepEqual(a.notes, ["Note: the page looks like a bot check page; its content is the check, not the page."]);
});
