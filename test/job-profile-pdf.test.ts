// The triggered-jobs kind linkedin.profile-pdf (contract C13, "The kinds of v1"): its script and its tab on a real
// Chromium (/usr/bin/chromium, headless, a new profile), through the real job engine. Every page is a made-up fixture of
// a local server, written from C13's text: the made-up hosts *.localhost reach it, and Chrome maps every other host to
// NOTFOUND, so no test opens a public site. The job's link names the site's host; the test's tabs send it to the
// fixture's host.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromeArgs, launchChrome, type Cdp, type Launched } from "../src/page-fetch-cli.ts";
import { JobEngine } from "../src/service/jobs/engine.ts";
import { jobsAnswer } from "../src/service/jobs/http.ts";
import { kindRegistry } from "../src/service/jobs/kinds.ts";
import { handleOf, judge, MORE, profilePdfScript, SAVE_PDF, WAITS, type Waits } from "../src/service/jobs/linkedin.ts";
import { CANCEL_WAIT_MS, cdpPages, onList, type CdpEvent, type JobCdp, type JobPages, type JobTab, type PageFacts } from "../src/service/jobs/page.ts";
import { seedJobs, type SeedState } from "../src/service/jobs/seed.ts";
import { JobStore, type TimeMachine } from "../src/service/jobs/store.ts";
import { LIMITS } from "../src/service/jobs/vocab.ts";
import { agentPrefs, historyPrefs } from "../src/service/unit/unit.ts";
import { tempDir } from "./temp-dirs.ts";
import { FakeReceiver, harness, transportOf, type Harness } from "./fake-bridge.ts";
import { isDeepStrictEqual } from "node:util";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import { ProfilePart, type ProfilePort } from "../src/service/profiles/part.ts";
import type { Profiles } from "../src/service/profiles/registry.ts";
import { RepoProfilesPart } from "../src/service/profiles/wiring.ts";
import { ChromeDownloads } from "../src/relay/chrome-downloads.ts";
import { serviceJobPages } from "../src/service/jobs/tabs.ts";
import { readdirSync } from "node:fs";

const CHROMIUM = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM) ? false : `no ${CHROMIUM}` };
const V = JSON.parse(readFileSync(new URL("./vectors/jobs.json", import.meta.url), "utf8"));
const PROD = V.testKeys[0];
const LI = "linkedin.profile-pdf";
const SITE = "profiles.localhost", FILES = "files.profiles.localhost", OFF = "elsewhere.localhost";
const EXCLUDED: TimeMachine = { isExcluded: async () => true, addExclusion: async () => {} };
const PDF = Buffer.from("%PDF-1.4\n% made-up test data: one blank page\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
const PDF_B64 = PDF.toString("base64");
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");

// ------------------------------------------------------------------ the made-up site

const page = (body: string, title = "A made-up profile") => `<!doctype html><meta charset=utf-8><title>${title}</title>${body}`;
const item = (label: string, href: string) => `<div role=menuitem style="padding:4px" onclick="location.href='${href}'">${label}</div>`;
/** A top card: a heading, the "More" button that opens its menu, and the menu's items. */
const MORE_BUTTON = (js = "", attrs = "") => `<button aria-label="More actions"${attrs} onclick="document.getElementById('menu').hidden=false;${js}">More</button>`;
/** `featured`: the owner's own part of the profile (its text and links are the owner's); `onMore`: script of the click; `moreAttrs`: more attributes of "More". */
const card = (o: { more?: boolean; moreTwice?: boolean; items?: string; extra?: string; featured?: string; onMore?: string; moreAttrs?: string } = {}) => page(`<main><section><h1>Example Person</h1>`
  + `${o.more === false ? "" : MORE_BUTTON(o.onMore, o.moreAttrs)}${o.moreTwice ? MORE_BUTTON() : ""}`
  + `<div id=menu role=menu hidden>${o.items ?? ""}</div></section><section><h2>About</h2><p>Made-up text.</p>${o.featured ?? ""}</section></main>${o.extra ?? ""}`);
const OVERLAY = `<div style="position:fixed;inset:0;z-index:9;background:transparent"></div>`;
const SHARE = item("Share", "#share");
/** "Save to PDF" in the owner's own text: a link to another profile, a button, and a menu of the owner's that shows all the time. */
const FEATURED = `<h2>Featured</h2><a href="/in/example-other">Save to PDF</a><button onclick="location.href='/in/example-other'">Save to PDF</button>`
  + `<div role=menu><div role=menuitem onclick="location.href='/in/example-other'">Save to PDF</div></div>`;
const COVER = `<script>function cover() { document.body.insertAdjacentHTML("beforeend", '${OVERLAY}'); }</script>`;
/** A menu item whose click runs `js` of the page. */
const scripted = (js: string) => `<div role=menuitem style="padding:4px" onclick="${js}">Save to PDF</div>`;
/** The click of "Save to PDF" starts the file in the main frame and one in a frame; `late()` starts one more in the main frame. */
const EXTRA = `<script>function extra() { const f = document.createElement("iframe"); f.src = "/pdf/slow"; document.body.append(f); location.href = "/pdf/ok"; }`
  + ` function late() { const a = document.createElement("a"); a.href = "/pdf/slow-2"; a.download = "late.pdf"; document.body.append(a); a.click(); }</script>`;
/** The click of "Save to PDF" starts a file of a data: URL, which no redirect hop of a request gives. */
const DATA_FILE = `<script>function dataFile() { const a = document.createElement("a"); a.href = "data:application/pdf;base64,${PDF_B64}"; a.download = "made-up.pdf"; document.body.append(a); a.click(); }</script>`;

type Site = { port: number; seen: string[]; close(): Promise<void> };
async function site(): Promise<Site> {
  const seen: string[] = [];
  let port = 0;
  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const u = new URL(req.url ?? "/", "http://x");
    const path = u.pathname.toLowerCase().replace(/\/$/, "");
    seen.push(`${host}${u.pathname}`);
    const html = (body: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
    const go = (to: string) => { res.writeHead(302, { location: to }); res.end(); };
    const file = (bytes: Buffer) => { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Made-up.pdf"', "content-length": String(bytes.length) }); res.end(bytes); };
    const pdf = (href: string) => card({ items: item("Save to PDF", href) + SHARE });
    if (host === OFF || host === FILES) { if (path === "/file/ok.pdf") return file(PDF); return html(page("none"), 404); }
    switch (path) {
      case "/in/example-ok": return html(pdf("/pdf/ok"));
      case "/in/example-hop": return html(pdf("/pdf/hop"));
      case "/in/example-off": return html(pdf("/pdf/off"));
      case "/in/example-direct-off": return html(pdf(`http://${OFF}:${port}/file/ok.pdf`));
      case "/in/example-text": return html(pdf("/pdf/text"));
      case "/in/example-big": return html(pdf("/pdf/big"));
      case "/in/example-slow": return html(pdf("/pdf/slow"));
      case "/in/example-no-menu": return html(card({ items: SHARE }));
      case "/in/example-no-more": return html(card({ more: false }));
      case "/in/example-captcha": return html(card({ items: SHARE, extra: `<iframe title="captcha check" srcdoc="made-up"></iframe>` }));
      case "/in/example-warning": return html(card({ items: SHARE, extra: `<div role=alert>Your account is restricted for now (made-up).</div>` }));
      case "/in/example-gone": return html(page("<main><h1>No such page (made-up)</h1></main>"), 404);
      case "/in/example-sign-in": return go("/login?from=made-up");
      case "/in/example-wall": return go("/authwall?from=made-up");
      case "/in/example-check": return go("/checkpoint/challenge/made-up");
      case "/in/example-company": return go("/company/example-co");
      case "/in/example-old": return go("/in/example-new");
      case "/in/example-new": return html(pdf("/pdf/ok"));
      // Crafted profiles (C13's "only the two clicks"): the owner's own text, a second match, an overlay.
      case "/in/example-featured": return html(card({ items: item("Save to PDF", "/pdf/ok") + SHARE, featured: FEATURED }));
      case "/in/example-featured-only": return html(card({ items: SHARE, featured: FEATURED }));
      case "/in/example-two-items": return html(card({ items: item("Save to PDF", "/pdf/ok") + item("Save to PDF", "/in/example-other") }));
      case "/in/example-two-more": return html(card({ moreTwice: true, items: item("Save to PDF", "/pdf/ok") }));
      case "/in/example-more-below": return html(card({ more: false, featured: `<button aria-label="More actions">More</button>` }));
      case "/in/example-overlay-more": return html(card({ items: item("Save to PDF", "/pdf/ok"), extra: OVERLAY }));
      case "/in/example-overlay-menu": return html(card({ items: item("Save to PDF", "/pdf/ok"), onMore: "cover()", extra: `<script>function cover() { document.body.insertAdjacentHTML("beforeend", '${OVERLAY}'); }</script>` }));
      case "/in/example-check-late": return html(pdf("/checkpoint/challenge/made-up"));
      // Between the first hit test and the press: an overlay, or a shift of the layout, that the move to the point brings.
      case "/in/example-overlay-hover": return html(card({ items: item("Save to PDF", "/pdf/ok"), moreAttrs: ` onmouseover="cover()"`, extra: COVER }));
      case "/in/example-shift-hover": return html(card({ items: item("Save to PDF", "/pdf/ok"), moreAttrs: ` onmouseover="this.style.marginTop='300px'"` }));
      // After the press on More: a new document with the owner's own menu, or an aria-controls target that showed before.
      case "/in/example-more-reload": return html(card({ items: SHARE, featured: FEATURED, onMore: "location.reload()" }));
      case "/in/example-controls-shown": return html(card({ items: SHARE, moreAttrs: ` aria-controls="owner-list"`, featured: `<div id=owner-list><button onclick="location.href='/in/example-other'">Save to PDF</button></div>` }));
      case "/in/example-extra": return html(card({ items: scripted("extra()"), extra: EXTRA }));
      case "/in/example-data": return html(card({ items: scripted("dataFile()"), extra: DATA_FILE }));
      case "/in/example-other": return html(card({ items: SHARE }));
      case "/login": return html(page(`<main><form><input name=user><input type=password name=pw></form></main>`, "Sign in (made-up)"));
      case "/authwall": return html(page("<main><p>Join to see more (made-up).</p></main>"));
      case "/checkpoint/challenge/made-up": return html(page("<main><p>A security check (made-up).</p></main>"));
      case "/company/example-co": return html(page("<main><h1>Example Co (made-up)</h1></main>"));
      case "/pdf/ok": return file(PDF);
      case "/pdf/hop": return go(`http://${FILES}:${port}/file/ok.pdf`);
      case "/pdf/off": return go(`http://${OFF}:${port}/file/ok.pdf`);
      case "/pdf/text": return file(Buffer.from("made-up text, no PDF\n"));
      case "/pdf/big": return file(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(LIMITS.result_bytes, 0x20)]));
      case "/pdf/slow": res.writeHead(200, { "content-type": "application/pdf", "content-disposition": "attachment; filename=\"Slow.pdf\"" }); res.write("%PDF-1.4\n"); return;
      case "/pdf/slow-2": res.writeHead(200, { "content-type": "application/pdf", "content-disposition": "attachment; filename=\"Slow-2.pdf\"" }); res.write("%PDF-1.4\n"); return;
      default: return html(page("none"), 404);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  return { port, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

// ------------------------------------------------------------------ Chrome, and the calls that the job sends

/** One CDP connection with any number of listeners, and each call that the job sent. */
function recorded(cdp: Cdp): JobCdp & { calls: { method: string; sessionId?: string; params?: any }[] } {
  const fns = new Set<(m: CdpEvent) => void>();
  cdp.listen((m) => { for (const f of [...fns]) f(m); });
  const calls: { method: string; sessionId?: string; params?: any }[] = [];
  return {
    calls,
    send: (method, params = {}, sessionId) => { calls.push({ method, sessionId, params }); return cdp.send(method, params, sessionId); },
    listen: (f) => { fns.add(f); return () => { fns.delete(f); }; },
  };
}

async function chrome(profile: string, prefs?: Record<string, unknown>): Promise<Launched> {
  if (prefs) { mkdirSync(join(profile, "Default"), { recursive: true }); writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(prefs)); }
  return launchChrome({ chrome: CHROMIUM, args: chromeArgs({ profile, hosts: [SITE, FILES, OFF] }), home: profile, log: () => {} });
}

// ------------------------------------------------------------------ the engine with the real script

const state = (now: number): SeedState => ({
  now: iso(now), enabled: true, hold: false,
  callers: [{ caller_id: PROD.caller_id, fingerprint: PROD.fingerprint, job_kinds: [LI] }],
  kinds: [{ job_kind: LI, on: true, paused: null }],
  gates: { quiet_until: null, battery: false, at: iso(now) }, jobs: [], newJobIds: [],
});

/** The engine, with the kind's real script on `cdp`; its link's site is the fixture's host. `jobMs`: the job's limit in place of job_s. */
async function engineOn(cdp: JobCdp, port: number, o: { waits?: Partial<Waits>; jobMs?: number; tabs?: (scope: string, job: string) => JobPages } = {}) {
  const dir = tempDir("tjobs-li-");
  const logs: string[] = [], events: any[] = [], scopes: [string, readonly string[]][] = [];
  const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
  const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) { reject(new Error("aborted")); return; }
    const t = setTimeout(resolve, ms === LIMITS.job_s * 1000 && o.jobMs ? o.jobMs : ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
  });
  const pages = (scope: string, sites: readonly string[], job: string): JobPages => {
    scopes.push([scope, sites]);
    const inner = o.tabs ? o.tabs(scope, job) : cdpPages(cdp, { sites: [SITE] });
    return { open: (url, w) => inner.open(url.replace("https://www.linkedin.com", `http://${SITE}:${port}`), w) };
  };
  const engine = new JobEngine({
    store: store!, flag: true, log: (l) => logs.push(l), connected: () => true, sleep, pages,
    browser: { ready: () => true, canStart: () => true, start: async () => null },
    kinds: kindRegistry({ [LI]: profilePdfScript({ ...WAITS, ...o.waits }) }),
  });
  engine.attach((ev) => events.push(ev));
  seedJobs(engine, state(Date.now()));
  let n = 0;
  const call = (method: string, target: string, body?: unknown) => {
    const raw = ["Host", "localhost", "Authorization", `Bearer ${PROD.key}`, ...(body !== undefined ? ["Content-Type", "application/json"] : [])];
    const a = jobsAnswer(engine, { method, target, rawHeaders: raw, body: body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body)), tooLarge: false });
    return { ...a, json: a.headers["Content-Type"] === "application/json" ? JSON.parse(a.body.toString()) : null };
  };
  /** One job of the handle, to its end: its record. */
  const run = async (handle: string) => {
    const a = call("POST", "/jobs/v1/jobs", { kind: LI, params: { url: `https://www.linkedin.com/in/${handle}` }, client_ref: `li-${++n}` });
    assert.equal(a.status, 202, JSON.stringify(a.json));
    const id = a.json.job_id as string;
    for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
      const r = engine.storeForSeed!.records.get(id)!;
      if (r.state !== "queued" && r.state !== "running") return { id, ...r };
    }
    throw new Error("the job did not end");
  };
  const resume = () => engine.op({ t: "req", id: "r", by: { kind: "operator", user: "ann", via: "web" }, op: "jobs_resume", job_kind: LI } as never);
  return { engine, logs, events, scopes, call, run, resume, close: () => { engine.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

/** The page tabs that Chrome has, after at most 3 s for a closed tab to go. */
async function pageTabs(cdp: JobCdp): Promise<{ type: string; url: string }[]> {
  const now = async () => ((await cdp.send("Target.getTargets")).targetInfos as { type: string; url: string }[]).filter((t) => t.type === "page" && t.url !== "about:blank");
  for (const end = Date.now() + 3_000; (await now()).length && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
  return now();
}
const presses = () => cdp.calls.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed").length;

let fx: Site, launched: Launched, cdp: ReturnType<typeof recorded>, profile: string;
before(async () => {
  if (needsChromium.skip) return;
  fx = await site();
  profile = tempDir("tjobs-li-chrome-");
  launched = await chrome(profile);
  cdp = recorded(launched.cdp);
});
after(async () => { await launched?.close(); await fx?.close(); });

// ------------------------------------------------------------------ the rules of a page, with no browser

const facts = (url: string, o: Partial<PageFacts> = {}): PageFacts => ({ url, status: 200, loaded: true, password: false, captcha: false, alerts: [], found: [0], ...o });

test("judge: C13's steps 2 and 3 from one read of the page, with no browser", () => {
  const P = "https://www.linkedin.com";
  const cases: [PageFacts, string][] = [
    [facts(`${P}/in/example-person-1a2b3c`), "profile"],
    [facts(`${P}/in/Example-Person-1A2B3C/`), "profile"],
    [facts(`${P}/in/caf%C3%A9-person`), "profile"],
    [facts(`${P}/in/someone-else`), "link_mismatch"],
    [facts(`${P}/company/example-co`), "not_a_profile"],
    [facts(`${P}/in/`), "not_a_profile"],
    [facts("chrome-error://chromewebdata/"), "browser_error"],
    [facts("about:blank"), "blank"],
    [facts(`${P}/in/example-person-1a2b3c`, { status: 404 }), "not_found"],
    [facts(`${P}/404/`), "not_found"],
    [facts(`${P}/login?x=1`), "signed_out"],
    [facts(`${P}/uas/login`), "signed_out"],
    [facts(`${P}/in/example-person-1a2b3c`, { password: true }), "signed_out"],
    [facts(`${P}/authwall?x=1`), "authwall"],
    [facts(`${P}/checkpoint/challenge/x`), "checkpoint"],
    [facts(`${P}/checkpoint/challenge/x`, { captcha: true }), "captcha"],
    [facts(`${P}/in/example-person-1a2b3c`, { captcha: true }), "captcha"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["your account is restricted for now (made-up)"] }), "warning"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["we suspended a feature (made-up)"] }), "warning"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["unusual activity was seen (made-up)"] }), "warning"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["a warning about a made-up post"] }), "profile"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["a violation report (made-up)"] }), "profile"],
    [facts(`${P}/in/example-person-1a2b3c`, { alerts: ["saved (made-up)"] }), "profile"],
  ];
  const handle = handleOf(`${P}/in/example-person-1a2b3c`);
  for (const [f, want] of cases) assert.equal(judge(f, f.url.includes("caf%") ? "CAF%c3%a9-person" : handle), want, f.url + JSON.stringify(f));
  assert.equal(handleOf(`${P}/in/example-person-1a2b3c/`), "example-person-1a2b3c");
});

test("the file's list: http(s) on the scope's list, a blob: URL whose origin is on it, nothing else", () => {
  const sites = ["linkedin.com"];
  for (const [url, ok] of [["https://www.linkedin.com/x.pdf", true], ["https://linkedin.com/x", true], ["blob:https://www.linkedin.com/1f2e", true],
    ["https://elsewhere.example/x.pdf", false], ["blob:https://elsewhere.example/1f2e", false], ["data:application/pdf,%25PDF-", false],
    ["file:///etc/passwd", false], ["https://linkedin.com.elsewhere.example/x", false], ["not a URL", false]] as const) assert.equal(onList(url, sites), ok, url);
});

// ------------------------------------------------------------------ the kind's runs on a real Chromium

test("a done job: the PDF unchanged with its SHA-256, in a background tab of the job's scope; only the two clicks, no key; the tab's history goes before its close (C13's O25)", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port);
  try {
    const before = cdp.calls.length;
    const r = await w.run("example-ok");
    assert.deepEqual([r.state, r.code, r.result?.state, r.result?.bytes, r.result?.sha256], ["done", null, "ready", PDF.length, createHash("sha256").update(PDF).digest("hex")], w.logs.join("\n"));
    const got = w.call("GET", `/jobs/v1/jobs/${r.id}/result`);
    assert.deepEqual([got.status, got.body.equals(PDF)], [200, true]);
    assert.deepEqual(w.scopes, [["jobs/linkedin.profile-pdf", ["linkedin.com"]]], "the job's scope and its list");
    const calls = cdp.calls.slice(before);
    const created = calls.filter((c) => c.method === "Target.createTarget");
    assert.deepEqual(created.map((c) => c.params), [{ url: "about:blank", background: true }], "one tab, a background tab");
    assert.equal(calls.filter((c) => c.method === "Page.navigate").length, 1, "it opens the link and no other page");
    assert.equal(calls.filter((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed").length, 2, "two clicks: More and Save to PDF");
    assert.ok(!calls.some((c) => /^Input\.(dispatchKeyEvent|insertText|imeSetComposition)/.test(c.method)), "no key and no text");
    const reset = calls.findIndex((c) => c.method === "Page.resetNavigationHistory"), close = calls.findIndex((c) => c.method === "Target.closeTarget");
    assert.ok(reset >= 0 && reset < close, "the tab's own history goes before its close");
    assert.deepEqual(await pageTabs(cdp), [], "the tab is closed");
    assert.ok(!w.logs.join("\n").includes("example-ok") && !w.logs.join("\n").includes(SITE), "no link and no handle in the log");
    // C13: the letter case and a trailing slash of the handle do not count.
    assert.equal((await w.run("Example-OK/")).state, "done");
  } finally { w.close(); }
});

test("each stop page ends the job failed with its code and pauses the kind; the page itself is never typed into", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port);
  try {
    for (const [handle, code] of [["example-sign-in", "signed_out"], ["example-wall", "authwall"], ["example-check", "checkpoint"], ["example-captcha", "captcha"], ["example-warning", "warning"]]) {
      const pressed = presses();
      const r = await w.run(handle);
      assert.equal(presses(), pressed, `${handle}: no click on a stop page`);
      assert.deepEqual([r.state, r.code], ["failed", code], `${handle}: ${w.logs.join("\n")}`);
      const kinds = w.call("GET", "/jobs/v1/kinds").json.kinds;
      assert.deepEqual([kinds[0].state, kinds[0].reason], ["paused", code], handle);
      assert.deepEqual(w.events.at(-1), { t: "ev", ev: "jobs_paused", job_kind: LI, code, at: r.ended_at, by: null });
      assert.ok("data" in w.resume(), "the operator resumes");
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the tab is closed`);
    }
    assert.ok(!cdp.calls.some((c) => /^Input\.(dispatchKeyEvent|insertText|imeSetComposition)/.test(c.method)), "no key and no text");
  } finally { w.close(); }
});

test("the pages that end a job with no pause: not_found, not_a_profile, link_mismatch, page_changed and no_pdf_menu", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 1_000 } });
  try {
    for (const [handle, code] of [["example-gone", "not_found"], ["example-company", "not_a_profile"], ["example-old", "link_mismatch"], ["example-no-more", "page_changed"], ["example-no-menu", "no_pdf_menu"]]) {
      const pressed = presses();
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code], ["failed", code], `${handle}: ${w.logs.join("\n")}`);
      assert.equal(presses() - pressed, code === "no_pdf_menu" ? 1 : 0, `${handle}: only the click on More, and only on a profile with one`);
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the tab is closed`);
    }
    assert.deepEqual(w.events, [], "no pause");
    assert.equal(w.call("GET", "/jobs/v1/kinds").json.kinds[0].state, "open");
  } finally { w.close(); }
});

test("the click's download capture checks the file's first URL and each redirect hop against the scope's list: a hop on it gives the file, one off it never reaches its host", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 5_000 } });
  try {
    const hop = await w.run("example-hop");
    assert.deepEqual([hop.state, hop.result?.bytes], ["done", PDF.length], w.logs.join("\n"));
    assert.ok(fx.seen.includes(`${FILES}/file/ok.pdf`), "the hop on the list was followed");
    for (const handle of ["example-off", "example-direct-off"]) {
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code], ["failed", "download_timeout"], `${handle}: ${w.logs.join("\n")}`);
    }
    assert.ok(!fx.seen.some((s) => s.startsWith(`${OFF}/`)), `no request reached the host off the list: ${fx.seen.join(" ")}`);
    assert.deepEqual(w.events, [], "no pause (O11)");
  } finally { w.close(); }
});

test("the file's checks: not a PDF is file_invalid, over 5242880 bytes is file_too_large, no file in the download's wait is download_timeout", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 3_000 } });
  try {
    for (const [handle, code] of [["example-text", "file_invalid"], ["example-big", "file_too_large"], ["example-slow", "download_timeout"]]) {
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code, r.result], ["failed", code, null], `${handle}: ${w.logs.join("\n")}`);
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the tab is closed`);
    }
    assert.deepEqual(w.events, []);
  } finally { w.close(); }
});

test("the whole job's limit (job_s): a page that never shows its top card ends the job with timeout, and its tab still closes", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { jobMs: 2_500 });
  try {
    const r = await w.run("example-no-more");
    assert.deepEqual([r.state, r.code], ["failed", "timeout"], w.logs.join("\n"));
    assert.deepEqual(await pageTabs(cdp), [], "the tab closes after the limit");
  } finally { w.close(); }
});

test("a service with no tab of a job's scope ends the job browser_error, and a link that does not load too", needsChromium, async () => {
  const dir = tempDir("tjobs-li-none-");
  const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: () => {} });
  const logs: string[] = [];
  const engine = new JobEngine({ store: store!, flag: true, log: (l) => logs.push(l), connected: () => true, browser: { ready: () => true, canStart: () => true, start: async () => null } });
  try {
    seedJobs(engine, state(Date.now()));
    const raw = ["Host", "localhost", "Authorization", `Bearer ${PROD.key}`, "Content-Type", "application/json"];
    const a = jobsAnswer(engine, { method: "POST", target: "/jobs/v1/jobs", rawHeaders: raw, body: Buffer.from(JSON.stringify({ kind: LI, params: { url: "https://www.linkedin.com/in/example-ok" }, client_ref: "n-1" })), tooLarge: false });
    const id = JSON.parse(a.body.toString()).job_id;
    for (const end = Date.now() + 5_000; engine.storeForSeed!.records.get(id)!.state !== "failed" && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([engine.storeForSeed!.records.get(id)!.state, engine.storeForSeed!.records.get(id)!.code], ["failed", "browser_error"]);
    assert.ok(logs.some((l) => l.endsWith("the service has no tab of a job's scope on the agent browser")), logs.join("\n"));
  } finally { engine.stop(); rmSync(dir, { recursive: true, force: true }); }
  const w = await engineOn(cdp, 1);
  try {
    const r = await w.run("example-ok");
    assert.deepEqual([r.state, r.code], ["failed", "browser_error"], w.logs.join("\n"));
    assert.deepEqual(await pageTabs(cdp), []);
  } finally { w.close(); }
});

test("a crafted profile never steers a click: Save to PDF only in the menu that More opened in the same document, exactly one match, and no press under an overlay, also one that the move to the point brings", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 1_000 } });
  try {
    for (const [handle, state, code, pressed] of [["example-featured", "done", null, 2], ["example-featured-only", "failed", "no_pdf_menu", 1], ["example-two-items", "failed", "no_pdf_menu", 1],
      ["example-two-more", "failed", "page_changed", 0], ["example-more-below", "failed", "page_changed", 0], ["example-overlay-more", "failed", "page_changed", 0],
      ["example-overlay-menu", "failed", "no_pdf_menu", 1], ["example-overlay-hover", "failed", "page_changed", 0], ["example-shift-hover", "failed", "page_changed", 0],
      ["example-more-reload", "failed", "no_pdf_menu", 1], ["example-controls-shown", "failed", "no_pdf_menu", 1]] as const) {
      const before = presses();
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code], [state, code], `${handle}: ${w.logs.join("\n")}`);
      assert.equal(presses() - before, pressed, `${handle}: the presses`);
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the tab is closed`);
    }
    assert.ok(!fx.seen.some((x) => x.endsWith("/in/example-other")), `no click reached the owner's link: ${fx.seen.join(" ")}`);
    assert.ok(w.logs.some((l) => l.endsWith("the menu's Save to PDF: more than one match; nothing is pressed")));
    assert.ok(w.logs.some((l) => l.endsWith("the top card's More: another element is on top of it; nothing is pressed")));
    assert.ok(w.logs.some((l) => l.endsWith("the menu's Save to PDF: another element is on top of it; nothing is pressed")));
  } finally { w.close(); }
});

test("a stop page that shows during the download's wait gives its stop code, not download_timeout", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 1_500 } });
  try {
    const r = await w.run("example-check-late");
    assert.deepEqual([r.state, r.code], ["failed", "checkpoint"], w.logs.join("\n"));
    assert.equal(w.events.at(-1)?.code, "checkpoint", "the kind pauses");
  } finally { w.close(); }
});

test("a download that the capture does not take is cancelled before the capture ends (no file stays open for Chrome to finish)", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 1_500 } });
  try {
    for (const handle of ["example-slow", "example-big"]) {
      const before = cdp.calls.length;
      const r = await w.run(handle);
      assert.equal(r.state, "failed", handle);
      const calls = cdp.calls.slice(before);
      const cancel = calls.findIndex((c) => c.method === "Browser.cancelDownload"), reset = calls.findIndex((c) => c.method === "Browser.setDownloadBehavior" && c.params.behavior === "default");
      assert.ok(cancel >= 0 && cancel < reset, `${handle}: the cancel comes before the capture's end`);
    }
  } finally { w.close(); }
});

test("every other download of the job's tab, from its open to its close, is cancelled at once: one of another frame, and one after the capture's end; the tab's folder goes at its close", needsChromium, async () => {
  const begun: { guid: string; url: string }[] = [], ends = new Map<string, string>();
  const off = cdp.listen((m) => {
    if (m.method === "Browser.downloadWillBegin") begun.push(m.params);
    if (m.method === "Browser.downloadProgress" && m.params.state !== "inProgress") ends.set(m.params.guid, m.params.state);
  });
  const dir = join(tempDir("tjobs-li-tab-"), "files");
  mkdirSync(dir);
  const before = cdp.calls.length;
  try {
    const tab = await cdpPages(cdp, { sites: [SITE], folder: () => dir }).open(`http://${SITE}:${fx.port}/in/example-extra`, { signal: new AbortController().signal });
    try {
      for (let i = 0; i < 50 && (await tab.read([MORE])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await tab.click(MORE), null);
      for (let i = 0; i < 50 && (await tab.read([SAVE_PDF])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      const got = await tab.clickForFile(SAVE_PDF, { waitMs: 5_000, maxBytes: LIMITS.result_bytes });
      assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
      // The page's later download, after the capture's end: the test starts it in the tab's own session.
      const sid = cdp.calls.slice(before).find((c) => c.method === "Page.enable")!.sessionId!;
      await cdp.send("Runtime.evaluate", { expression: "late()", userGesture: true }, sid);
      for (const end = Date.now() + 20_000; begun.length < 3 && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    } finally { await tab.close(); }
    const calls = cdp.calls.slice(before);
    const of = (path: string) => begun.find((b) => new URL(b.url).pathname === path)!;
    assert.deepEqual(begun.map((b) => new URL(b.url).pathname).sort(), ["/pdf/ok", "/pdf/slow", "/pdf/slow-2"], "the file, one of a frame, and a later one");
    assert.equal(ends.get(of("/pdf/ok").guid), "completed");
    const cancelAt = (guid: string) => calls.findIndex((c) => c.method === "Browser.cancelDownload" && c.params.guid === guid);
    for (const path of ["/pdf/slow", "/pdf/slow-2"]) {
      assert.ok(cancelAt(of(path).guid) >= 0, `${path}: cancelled`);
      assert.equal(ends.get(of(path).guid), "canceled", `${path}: Chrome ended it`);
    }
    assert.ok(cancelAt(of("/pdf/slow-2").guid) > calls.findIndex((c) => c.method === "Fetch.disable"), "the later one came after the capture's end");
    assert.equal(cancelAt(of("/pdf/ok").guid), -1, "the file of the capture is not cancelled");
    assert.equal(existsSync(dir), false, "the tab's folder goes at its close");
  } finally { off(); }
});

test("the tab's close cancels a download that begins during the close (in a tab that the job's tab opened) and waits for its end", async () => {
  const fns = new Set<(m: CdpEvent) => void>();
  const emit = (m: CdpEvent) => { for (const f of [...fns]) f(m); };
  const order: string[] = [];
  const cdp: JobCdp = {
    listen: (f) => { fns.add(f); return () => { fns.delete(f); }; },
    send: async (method, params: any = {}) => {
      order.push(method === "Browser.setDownloadBehavior" ? `${method} ${params.behavior}` : method);
      if (method === "Target.createTarget") return { targetId: "T1" };
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      // The tab that the job's tab opened starts a download as it closes, last.
      if (method === "Target.closeTarget" && params.targetId === "T2") emit({ method: "Browser.downloadWillBegin", params: { guid: "g-late", url: `http://${SITE}/f`, frameId: "T2" } });
      if (method === "Browser.cancelDownload") setTimeout(() => { order.push(`canceled ${params.guid}`); emit({ method: "Browser.downloadProgress", params: { guid: params.guid, state: "canceled" } }); }, 200);
      return {};
    },
  };
  const dir = join(tempDir("tjobs-li-close-"), "files");
  mkdirSync(dir);
  const tab = await cdpPages(cdp, { sites: [SITE], folder: () => dir }).open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
  emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T2", openerId: "T1", type: "page" } } });
  await tab.close();
  const reset = order.indexOf("Browser.setDownloadBehavior default");
  assert.ok(order.includes("Browser.cancelDownload"), order.join(" "));
  assert.ok(order.indexOf("canceled g-late") >= 0 && order.indexOf("canceled g-late") < reset, `the close waits for the download's end: ${order.join(" ")}`);
  assert.ok(order.indexOf("Target.closeTarget") < order.indexOf("Browser.cancelDownload"), "it began during the close");
});

/** A JobCdp with no browser: `emit` gives it an event; `onClose(targetId)` runs at each Target.closeTarget. */
function fakeCdp(o: { closed?: Promise<void>; onClose?: (targetId: string, emit: (m: CdpEvent) => void) => void } = {}) {
  const fns = new Set<(m: CdpEvent) => void>();
  const emit = (m: CdpEvent) => { for (const f of [...fns]) f(m); };
  const sent: { method: string; params: any }[] = [];
  const cdp: JobCdp = {
    listen: (f) => { fns.add(f); return () => { fns.delete(f); }; },
    send: async (method, params: any = {}) => {
      sent.push({ method, params });
      if (method === "Target.createTarget") return { targetId: "T1" };
      if (method === "Target.attachToTarget") return { sessionId: "S1" };
      if (method === "Target.closeTarget") o.onClose?.(params.targetId, emit);
      return {};
    },
    ...(o.closed ? { closed: o.closed } : {}),
  };
  const cancels = () => sent.filter((x) => x.method === "Browser.cancelDownload").map((x) => x.params.guid);
  return { cdp, emit, sent, cancels, listeners: () => fns.size };
}

test("the tab's close waits at most CANCEL_WAIT_MS in all for the ends of its downloads: one that runs at its start and one that begins during it, neither of which ends", async () => {
  const f = fakeCdp({ onClose: (id, emit) => { if (id === "T2") emit({ method: "Browser.downloadWillBegin", params: { guid: "g-late", url: `http://${SITE}/f`, frameId: "T2" } }); } });
  const dir = join(tempDir("tjobs-li-close-limit-"), "files");
  mkdirSync(dir);
  const tab = await cdpPages(f.cdp, { sites: [SITE], folder: () => dir }).open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
  f.emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T2", openerId: "T1", type: "page" } } });
  f.emit({ method: "Browser.downloadWillBegin", params: { guid: "g-early", url: `http://${SITE}/f`, frameId: "T1" } });
  const t0 = Date.now();
  await tab.close();
  const took = Date.now() - t0;
  assert.deepEqual(f.cancels(), ["g-early", "g-late"]);
  assert.ok(took >= CANCEL_WAIT_MS - 50 && took < CANCEL_WAIT_MS + 1_500, `the close took ${took} ms`);
});

test("on the job's own connection the tab's listen and the download events stay after its close until the connection's end: a download that begins then is cancelled too", async () => {
  let end!: () => void;
  const f = fakeCdp({ closed: new Promise<void>((r) => { end = r; }) });
  const dir = join(tempDir("tjobs-li-close-conn-"), "files");
  mkdirSync(dir);
  const tab = await cdpPages(f.cdp, { sites: [SITE], folder: () => dir }).open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
  await tab.close();
  assert.deepEqual(f.sent.filter((x) => x.method === "Browser.setDownloadBehavior").at(-1)!.params, { behavior: "default", eventsEnabled: true }, "the close keeps the download events");
  f.emit({ method: "Browser.downloadWillBegin", params: { guid: "g-after", url: `http://${SITE}/f`, frameId: "T1" } });
  assert.deepEqual(f.cancels(), ["g-after"]);
  end();
  await new Promise((r) => setImmediate(r));
  assert.equal(f.listeners(), 0, "the listen ends with the connection");
});

test("a download that the scope's list refuses at its start (a data: URL, which no request hop gives) is cancelled at once and ends the job download_timeout with no pause", needsChromium, async () => {
  const begun: { guid: string; url: string }[] = [];
  const off = cdp.listen((m) => { if (m.method === "Browser.downloadWillBegin") begun.push(m.params); });
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 3_000 } });
  try {
    const before = cdp.calls.length;
    const r = await w.run("example-data");
    assert.deepEqual([r.state, r.code], ["failed", "download_timeout"], w.logs.join("\n"));
    const data = begun.find((b) => b.url.startsWith("data:"));
    assert.ok(data, "the data: URL's download began");
    const calls = cdp.calls.slice(before);
    const cancel = calls.findIndex((c) => c.method === "Browser.cancelDownload" && c.params.guid === data.guid);
    assert.ok(cancel >= 0 && cancel < calls.findIndex((c) => c.method === "Fetch.disable"), "cancelled before the capture's end");
    assert.deepEqual(w.events, [], "no pause");
  } finally { off(); w.close(); }
});

test("a script past its job's time presses nothing: a read that ends after the abort leads to no click, and the tab still closes", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const calls: string[] = [];
  const tab: JobTab = {
    read: async () => { calls.push("read"); await gate; return facts("https://www.linkedin.com/in/example-person-1a2b3c", { found: [1] }); },
    click: async () => { calls.push("click"); return null; },
    clickForFile: async () => { calls.push("clickForFile"); return { file: PDF }; },
    close: async () => { calls.push("close"); },
  };
  const ac = new AbortController();
  const script = profilePdfScript()({ params: { url: "https://www.linkedin.com/in/example-person-1a2b3c" }, signal: ac.signal, sleep: async () => {}, browser: { ready: () => true, canStart: () => true, start: async () => null },
    scope: "jobs/linkedin.profile-pdf", sites: ["linkedin.com"], pages: { open: async () => tab }, log: () => {} });
  await new Promise((r) => setImmediate(r));
  ac.abort();
  release();
  assert.deepEqual(await script, { code: "timeout" });
  assert.deepEqual(calls, ["read", "close"], "no click after the abort");
});

// ------------------------------------------------------------------ through the agent browser's model

/** C10's ops that a job's tab needs, on a real Chromium; `rootLagMs` delays Chrome's browser-level download events. */
async function backByRealChrome(h: { fake: FakeReceiver }, cdp: JobCdp, folder: string, o: { rootLagMs?: number } = {}): Promise<void> {
  const tabOf = new Map<string, number>(), targetOf = new Map<number, string>(), sessionOf = new Map<number, string>(), bySession = new Map<string, number>();
  const items = new Map<string, any>();
  let next = 100, item = 1;
  const idOf = (targetId: string) => { let id = tabOf.get(targetId); if (id === undefined) { tabOf.set(targetId, (id = next++)); targetOf.set(id, targetId); } return id; };
  const tab = (id: number, url = "", active = true) => ({ id, windowId: 1, index: 0, active, url, title: "", status: "complete" });
  const itemOf = (p: { guid: string; url: string }) => {
    let it = items.get(p.guid);
    if (it) return it;
    it = { id: item++, url: p.url, finalUrl: p.url, state: "in_progress", danger: "safe", startTime: new Date().toISOString(), filename: "", incognito: false };
    items.set(p.guid, it);
    h.fake.downloads.push(it);
    return it;
  };
  const downloadEvent = (m: CdpEvent) => {
    if (m.method === "Browser.downloadWillBegin") h.fake.emit("downloads.onCreated", { item: itemOf(m.params) });
    if (m.method === "Browser.downloadProgress" && items.has(m.params.guid) && m.params.state !== "inProgress") {
      const it = items.get(m.params.guid);
      it.state = m.params.state === "completed" ? "complete" : "interrupted";
      if (it.state === "complete") it.filename = join(folder, m.params.guid);
      h.fake.emit("downloads.onChanged", { delta: { id: it.id, state: { current: it.state } } });
    }
  };
  cdp.listen((m) => {
    if (m.sessionId !== undefined) {
      // Chrome lists a download's item before it sends the tab's Page.downloadWillBegin, and that event comes before its
      // own Browser.downloadWillBegin (Chromium's download_manager_impl.cc StartDownloadItem, devtools_instrumentation.cc).
      if (m.method === "Page.downloadWillBegin" && typeof m.params?.guid === "string") itemOf(m.params);
      const id = bySession.get(m.sessionId);
      if (id !== undefined) h.fake.emit("debugger.onEvent", { source: { tabId: id }, method: m.method, params: m.params ?? {} });
      return;
    }
    if (m.method === "Target.targetDestroyed" && tabOf.has(m.params.targetId)) {
      const id = tabOf.get(m.params.targetId)!;
      const sid = sessionOf.get(id);
      if (sid) { sessionOf.delete(id); bySession.delete(sid); h.fake.emit("debugger.onDetach", { source: { tabId: id }, reason: "target_closed" }); }
      h.fake.emit("tabs.onRemoved", { tabId: id, removeInfo: { windowId: 1, isWindowClosing: false } });
    }
    if (m.method.startsWith("Browser.download")) {
      if (o.rootLagMs) setTimeout(() => downloadEvent(m), o.rootLagMs);
      else downloadEvent(m);
    }
  });
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
  h.fake.op = async ({ op, args }) => {
    switch (op) {
      case "tabs.create": case "windows.create": {
        const { targetId } = await cdp.send("Target.createTarget", { url: args[0].url, background: true, ...(op === "windows.create" ? { newWindow: true } : {}) });
        const t = tab(idOf(targetId), args[0].url, false);
        h.fake.emit("tabs.onCreated", { tab: t, attached: false, held: false });
        return op === "tabs.create" ? t : { id: 1, state: "normal", focused: false, tabs: [t] };
      }
      case "tabs.get": { const info = (await cdp.send("Target.getTargetInfo", { targetId: targetOf.get(args[0]) })).targetInfo; return tab(args[0], info.url); }
      case "tabs.update": return tab(args[0]);
      case "windows.get": return { id: args[0], left: 0, top: 0, width: 1280, height: 900, state: "normal", type: "normal", focused: false };
      case "tabs.remove": await cdp.send("Target.closeTarget", { targetId: targetOf.get(args[0]) }); return null;
      case "debugger.getTargets": return ((await cdp.send("Target.getTargets")).targetInfos as any[]).filter((t) => t.type === "page")
        .map((t) => ({ id: t.targetId, tabId: idOf(t.targetId), type: "page", url: t.url, title: t.title, attached: sessionOf.has(idOf(t.targetId)) }));
      case "debugger.attach": {
        if (sessionOf.has(args[0])) return { already: true };
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: targetOf.get(args[0]), flatten: true });
        sessionOf.set(args[0], sessionId); bySession.set(sessionId, args[0]);
        return { already: false };
      }
      case "debugger.detach": {
        const sid = sessionOf.get(args[0]);
        if (sid) { sessionOf.delete(args[0]); bySession.delete(sid); await cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(() => {}); }
        return null;
      }
      case "debugger.sendCommand": {
        const [target, method, params] = args;
        const sid = target.sessionId ?? sessionOf.get(target.tabId);
        if (!sid) return { error: "not attached" };
        try { return await cdp.send(method, params ?? {}, sid); } catch (e) { return { error: (e as Error).message }; }
      }
      case "downloads.cancel": {
        const guid = [...items].find(([, it]) => it.id === args[0])?.[0];
        if (guid) await cdp.send("Browser.cancelDownload", { guid }).catch(() => {});
        return null;
      }
    }
    return undefined;
  };
}

const SCOPE = `jobs/${LI}`;

async function throughModel(o: { rootLagMs?: number }, fn: (x: { h: Harness; w: Awaited<ReturnType<typeof engineOn>>; folder: string }) => Promise<void>): Promise<void> {
  const dir = tempDir("tjobs-li-model-");
  const folder = join(dir, "chrome-downloads");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let c: Launched | null = null, made: Harness | null = null;
  try {
    c = await chrome(join(dir, "profile"));
    const real = recorded(c.cdp);
    const h = made = await harness({ windowPerPage: false, remoteScopes: true } as never);
    await backByRealChrome(h, real, folder, o);
    await h.ready({ t: "allowlist", lists: { jobs_linkedin_profile_pdf: [SITE, FILES] }, scopes: { [SCOPE]: "jobs_linkedin_profile_pdf" }, default: null });
    h.relay.model.setChromeDownloads(new ChromeDownloads(folder));
    assert.equal(h.relay.model.stageOn, true, "the input stage is on");
    const tabs = serviceJobPages({ scopes: { jobStarts: async () => {}, jobEnds: () => {} }, model: () => h.relay.model, mark: () => {} });
    const w = await engineOn(real, fx.port, { waits: { downloadMs: 4_000 }, tabs: (scope, job) => {
      const p = tabs(scope, [SITE, FILES], job);
      return { open: (url, o) => p.open(url.replace("https://www.linkedin.com", `http://${SITE}:${fx.port}`), o) };
    } });
    try { await fn({ h, w, folder }); } finally { w.close(); }
  } finally {
    try { await made?.close(); } finally { await c?.close(); rmSync(dir, { recursive: true, force: true }); }
  }
}

async function copiesLeft(folder: string): Promise<string[]> {
  for (const end = Date.now() + 5_000; readdirSync(folder).length && Date.now() < end;) await new Promise((res) => setTimeout(res, 100));
  return readdirSync(folder);
}

test("a job end to end through the model on a real Chromium: the job's scope, the isolated world, the input stage's presses, Fetch through the merge guard, the download emulation, and the removal of Chrome's own copy (the remote admission); the guard passes each hop of the file to the job and its answer to Chrome; a refused, unfinished or other download of the tab leaves no copy either", needsChromium, () => throughModel({}, async ({ h, w, folder }) => {
  const r = await w.run("example-ok");
  assert.deepEqual([r.state, r.code, r.result?.bytes, r.result?.sha256], ["done", null, PDF.length, createHash("sha256").update(PDF).digest("hex")], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
  const sent = (method: string) => h.fake.sent("debugger.sendCommand", method);
  assert.ok(sent("Page.createIsolatedWorld").some((q) => q.args[2]?.worldName === "agent-browser-job"), "the job's isolated world");
  assert.ok(sent("Input.dispatchMouseEvent").filter((q) => q.args[2]?.type === "mousePressed").length >= 2, "the presses reach Chrome");
  assert.ok(sent("Fetch.enable").length >= 1, "the capture's Fetch through the model");
  assert.ok(sent("Fetch.continueRequest").length >= 1, "the guard gave the job the paused request, and the job's answer reached Chrome");
  assert.ok(h.fake.sent("tabs.create").every((q) => q.args[1] === SCOPE) && h.fake.sent("tabs.create").length === 1, "one tab, in the job's scope");
  assert.ok(h.logs.some((l) => l === `relay: Chrome's copy of a download of scope ${SCOPE} is removed`), h.logs.join("\n"));
  assert.deepEqual(readdirSync(folder), [], "no copy of Chrome's stays");
  // Each redirect hop of the file through the merge guard: one on the list goes on, one off it fails there.
  const hop = await w.run("example-hop");
  assert.deepEqual([hop.state, hop.result?.bytes], ["done", PDF.length], w.logs.join("\n"));
  const failed = sent("Fetch.failRequest").length;
  const offList = await w.run("example-off");
  assert.deepEqual([offList.state, offList.code], ["failed", "download_timeout"], w.logs.join("\n"));
  assert.ok(sent("Fetch.failRequest").length > failed, "the job's refusal of the hop reached Chrome through the model");
  assert.ok(!fx.seen.some((x) => x.startsWith(`${OFF}/`)), "the host off the list got no request");
  const cancels = h.fake.sent("downloads.cancel").length;
  for (const [handle, state] of [["example-big", "failed"], ["example-slow", "failed"], ["example-extra", "done"], ["example-data", "failed"]] as const) {
    const x = await w.run(handle);
    assert.equal(x.state, state, `${handle}: ${w.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays`);
  }
  assert.ok(h.fake.sent("downloads.cancel").length > cancels, "the cancels reached Chrome's items through the model");
}));

test("Chrome's own download events late at the receiver (a loaded box): the job's cancel of a refused download (a data: URL) and of a frame's stream still takes Chrome's item, which Chrome lists before the tab's event, and no copy of Chrome's stays", needsChromium, () => throughModel({ rootLagMs: 200 }, async ({ h, w, folder }) => {
  for (const [handle, state] of [["example-data", "failed"], ["example-extra", "done"]] as const) {
    const x = await w.run(handle);
    assert.equal(x.state, state, `${handle}: ${w.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays\n${h.logs.join("\n")}`);
  }
  assert.deepEqual(h.logs.filter((l) => l.includes("cancels no item")), [], "each cancel took Chrome's item");
}));

test("with C12's repo profiles a job runs end to end through the model of the profile jobs on a real Chromium, its scope set by the service's own job scopes and the part of the profile jobs: its one tab is there, never in the main model's receiver, Chrome's own copy of its file goes from the jobs profile's downloads folder, and its end sends end_scope", needsChromium, async () => {
  const dir = tempDir("tjobs-li-profile-");
  const folder = join(dir, "jobs-downloads");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const jobs = new FakeReceiver();
  let c: Launched | null = null, made: Harness | null = null;
  try {
    c = await chrome(join(dir, "profile"));
    const real = recorded(c.cdp);
    const h = made = await harness({ windowPerPage: false, remoteScopes: true, peerCheck: true, profiles: { of: () => null, transport: (key: string) => { if (key !== "jobs") throw new Error("no such profile"); return transportOf(jobs); } } } as never);
    await backByRealChrome({ fake: jobs }, real, folder);
    jobs.line({ t: "link", up: true, version: "0.3.19" });
    h.relay.profileModel("jobs")!.setChromeDownloads(new ChromeDownloads(folder));
    // The link of the profile jobs as its part sees it: each set_scopes answered ok, its lines and end_scope to the model.
    const bodies: any[] = [], ended: string[] = [];
    let events!: ReceiverEvents;
    const port = {
      attach: (e: ReceiverEvents) => { events = e; }, isUp: () => true, features: () => new Set<string>(),
      request: async (_op: string, body: Record<string, unknown>) => { bodies.push(JSON.parse(JSON.stringify(body))); return { rules: 1, closed: 0, refused: 0 }; },
      allowlist: (line: object) => jobs.line(line), endScope: (scope: string) => { ended.push(scope); jobs.line({ t: "end_scope", scope }); },
    } as unknown as ProfilePort;
    const part = new ProfilePart({ key: "jobs", chrome: { running: () => true, chromeId: () => null, display: () => null, start: async () => {}, stop: async () => false }, port,
      model: () => h.relay.profileModel("jobs"), log: () => {}, event: () => {}, use: () => ({ inUse: false, quietFor: Infinity }), idleMs: () => Infinity });
    events.up();
    const profiles = { onEvent: () => {}, onFailedClosed: () => {}, boxCause: () => null, setMax: () => {}, stopAll: async () => {}, has: (key: string) => (key === "jobs" ? part : null), of: () => part } as unknown as Profiles;
    const repo = new RepoProfilesPart({ profiles, feature: true, scopes: () => [], modeChanged: () => {}, stopShared: async () => {}, shared: null, port: () => port,
      readyFacts: () => ({ chrome_version: null, extension_version: null, endpoint: null }), log: () => {} });
    repo.onConfig({ max_profiles: 4, enabled: true });
    const tabs = serviceJobPages({ scopes: repo.jobScopes, model: () => h.relay.profileModel("jobs"), mark: () => {} });
    const w = await engineOn(real, fx.port, { waits: { downloadMs: 4_000 }, tabs: (scope, job) => {
      const p = tabs(scope, [SITE, FILES], job);
      return { open: (url, o) => p.open(url.replace("https://www.linkedin.com", `http://${SITE}:${fx.port}`), o) };
    } });
    try {
      const r = await w.run("example-ok");
      assert.deepEqual([r.state, r.code, r.result?.sha256], ["done", null, createHash("sha256").update(PDF).digest("hex")], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
      assert.ok(bodies.some((b) => isDeepStrictEqual(b, { lists: { "jobs_linkedin_profile-pdf": [SITE, FILES] }, scopes: { [SCOPE]: "jobs_linkedin_profile-pdf" }, default: null, operator: "*" })), "the job's scope with its kind's list");
      assert.deepEqual(bodies.at(-1)?.scopes, {}, "the object after the job's end");
      assert.deepEqual([...jobs.sent("tabs.create"), ...jobs.sent("windows.create")].map((q) => q.args[1]), [SCOPE], "one tab, in the profile jobs");
      assert.deepEqual([...h.fake.sent("tabs.create"), ...h.fake.sent("windows.create")], [], "no tab in the main model's receiver");
      assert.ok(h.logs.includes(`profile jobs: relay: Chrome's copy of a download of scope ${SCOPE} is removed`), h.logs.join("\n"));
      assert.deepEqual(await copiesLeft(folder), [], "no copy of Chrome's stays in the jobs profile's downloads folder");
      assert.deepEqual(ended, [SCOPE], "the job's end sent end_scope");
      assert.equal(h.relay.profileModel("jobs")!.noList(SCOPE), true, "the scope has no list in the model after the job");
    } finally { w.close(); await part.shutdown(); }
  } finally {
    jobs.input.end();
    try { await made?.close(); } finally { await c?.close(); rmSync(dir, { recursive: true, force: true }); }
  }
});

// ------------------------------------------------------------------ C13's O25: no history of the job's tab

test("O25: with the service's agent profile pref (historyPrefs with triggered jobs on), Chrome keeps no history entry of the job's tab; without it the visit stays in History", needsChromium, async () => {
  const urls = (dir: string) => {
    const db = new DatabaseSync(join(dir, "Default", "History"), { readOnly: true });
    try { return (db.prepare("SELECT url FROM urls").all() as { url: string }[]).map((r) => r.url).filter((u) => u.includes(SITE)); } finally { db.close(); }
  };
  for (const noHistory of [true, false]) {
    const dir = tempDir("tjobs-li-history-");
    const prefs = agentPrefs({}, join(dir, "Downloads"));
    historyPrefs(prefs, noHistory, null);
    const c = await chrome(dir, prefs);
    try {
      const w = await engineOn(recorded(c.cdp), fx.port);
      try { assert.equal((await w.run("example-ok")).state, "done", w.logs.join("\n")); } finally { w.close(); }
    } finally { await c.close(); }
    const left = urls(dir);
    if (noHistory) assert.deepEqual(left, [], "no URL of the job's tab in History");
    else assert.ok(left.some((u) => u.includes("/in/example-ok")), `the control: without the pref Chrome keeps the visit (${left.join(" ")})`);
    rmSync(dir, { recursive: true, force: true });
  }
});
