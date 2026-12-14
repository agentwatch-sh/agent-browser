// The triggered-jobs kind linkedin.profile-pdf (contract C13, "The kinds of v1"): its script and its tab on a real
// Chromium (/usr/bin/chromium, headless, a new profile), through the real job engine. Every page is a made-up fixture of
// a local server, written from C13's text: the made-up hosts *.localhost reach it, and Chrome maps every other host to
// NOTFOUND, so no test opens a public site. The job's link names the site's host; the test's tabs send it to the
// fixture's host.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromeArgs, launchChrome, type Cdp, type Launched } from "../src/page-fetch-cli.ts";
import { JobEngine } from "../src/service/jobs/engine.ts";
import { jobsAnswer } from "../src/service/jobs/http.ts";
import { kindRegistry } from "../src/service/jobs/kinds.ts";
import { handleOf, judge, MORE, profilePdfScript, SAVE_PDF, WAITS, type Waits } from "../src/service/jobs/linkedin.ts";
import { CANCEL_WAIT_MS, cdpPages, MOVE_ANSWER_MS, onList, PageError, type CdpEvent, type JobCdp, type JobPages, type JobTab, type PageFacts } from "../src/service/jobs/page.ts";
import { seedJobs, type SeedState } from "../src/service/jobs/seed.ts";
import { JobStore, type TimeMachine } from "../src/service/jobs/store.ts";
import { LIMITS } from "../src/service/jobs/vocab.ts";
import { tempDir } from "./temp-dirs.ts";
import { FakeReceiver, harness, transportOf, type Harness } from "./fake-bridge.ts";
import { isDeepStrictEqual } from "node:util";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import { ProfilePart, type ProfilePort } from "../src/service/profiles/part.ts";
import type { Profiles } from "../src/service/profiles/registry.ts";
import { RepoProfilesPart } from "../src/service/profiles/wiring.ts";
import { ChromeDownloads } from "../src/relay/chrome-downloads.ts";
import { ServiceJobWindows } from "../src/service/jobs/tabs.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import type { Model } from "../src/relay/model.ts";
import { JOB_DOWNLOAD_TAB_EVENT, JOB_FILE_EVENT } from "../src/relay/job-page-script.ts";
import { readdirSync } from "node:fs";

const CHROMIUM = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM) ? false : `no ${CHROMIUM}` };
const V = JSON.parse(readFileSync(new URL("./vectors/jobs.json", import.meta.url), "utf8"));
const PROD = V.testKeys[0];
const LI = "linkedin.profile-pdf";
const SITE = "profiles.localhost", FILES = "files.profiles.localhost", OFF = "elsewhere.localhost";
/** On the list in the tests of the frames in a process of their own: another site than SITE, so Chrome gives its frame a process. */
const XSITE = "frames.localhost";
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
/**
 * The click of "Save to PDF" starts the file in the main frame and a second one in a frame; the server gates their order
 * (Site.began): the frame's file starts after Chrome began the main frame's, which ends after Chrome began the frame's.
 * `late()` starts one more in the main frame.
 */
const EXTRA = `<script>function extra() { const k = Math.random(); location.href = "/pdf/ok-later?k=" + k; const f = document.createElement("iframe"); f.src = "/pdf/slow-gated?k=" + k; document.body.append(f); }`
  + ` function late() { const a = document.createElement("a"); a.href = "/pdf/slow-2"; a.download = "late.pdf"; document.body.append(a); a.click(); }</script>`;
/** The click of "Save to PDF" opens the file in a new tab (window.open), or in a new frame of the page. */
const POPUP = (href: string) => scripted(`window.open('${href}')`);
const FRAME = (href: string) => scripted(`const f = document.createElement('iframe'); f.src = '${href}'; document.body.append(f)`);
/** The click of "Save to PDF" starts a file of a data: URL, which no redirect hop of a request gives. */
const DATA_FILE = `<script>function dataFile() { const a = document.createElement("a"); a.href = "data:application/pdf;base64,${PDF_B64}"; a.download = "made-up.pdf"; document.body.append(a); a.click(); }</script>`;

/** "Save to PDF" as a link with download of the site's own origin (C11, the job page's new windows on the Mac). */
const LINK_ITEM = (href = "/pdf/ok") => `<a role=menuitem download href="${href}" style="display:block;padding:4px">Save to PDF</a>`;
/**
 * The same link with href "#", whose own click handler sets a blob: URL of the PDF (after the page script's listener of
 * the capture phase). Trap: in an inline handler a bare `URL` is `document.URL`.
 */
const HASH_ITEM = `<a role=menuitem download="made-up.pdf" href="#" style="display:block;padding:4px"`
  + ` onclick="this.href = window.URL.createObjectURL(new Blob([Uint8Array.from(atob('${PDF_B64}'), (c) => c.charCodeAt(0))], { type: 'application/pdf' }))">Save to PDF</a>`;
/** The click of "Save to PDF" saves a blob: URL as FileSaver does: a link in no document, new MouseEvent("click"), the revoke at once. */
const BLOB_FILE = `<script>function blobFile() { const b = Uint8Array.from(atob("${PDF_B64}"), (c) => c.charCodeAt(0)); const u = URL.createObjectURL(new Blob([b], { type: "application/pdf" }));`
  + ` const a = document.createElement("a"); a.href = u; a.download = "made-up.pdf"; a.dispatchEvent(new MouseEvent("click")); URL.revokeObjectURL(u); }</script>`;

/** A made-up image of 1 x 1 pixel. */
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
/**
 * A top card whose More has no click handler in the HTML. `atLoad`: the page gives it the handler that opens its menu at
 * the window's load; `img`: an image that the load waits for.
 */
const bareMore = (o: { atLoad?: boolean; img?: string } = {}) => page(`<main><section><h1>Example Person</h1><button id=more aria-label="More actions">More</button>`
  + `<div id=menu role=menu hidden>${item("Save to PDF", "/pdf/ok")}${SHARE}</div></section><section><h2>About</h2><p>Made-up text.</p></section></main>`
  + (o.img ? `<img alt="" src="${o.img}">` : "")
  + (o.atLoad ? `<script>addEventListener("load", () => { document.getElementById("more").onclick = () => { document.getElementById("menu").hidden = false; }; });</script>` : ""));
const LATE_IMG_MS = 1_500;
/**
 * A top card whose menu changes at the job's first move into it, as a held move of a path can close a menu: `closes`: the
 * menu closes, and the next click of More opens it again; `gone`: the menu closes, and no later click of More opens it;
 * `back`: its "Save to PDF" goes away for MENU_BACK_MS. Each click of More reaches the server as /more-click. Trap: the
 * job's second check sees the change only when the move's answer came within MOVE_ANSWER_MS (Chromium 156 held such a
 * move up to about 1 s here); else the press flushes the move first and lands where the menu was.
 */
const fickle = (how: "closes" | "gone" | "back") => page(`<main><section><h1>Example Person</h1><button id=more aria-label="More actions">More</button>`
  + `<div id=menu role=menu hidden>${item("Save to PDF", "/pdf/ok")}${SHARE}</div></section><section><h2>About</h2><p>Made-up text.</p></section></main>`
  + `<script>let clicks = 0, moved = false; const menu = document.getElementById("menu");`
  + ` document.getElementById("more").onclick = () => { clicks++; fetch("/more-click", { keepalive: true }); if (clicks === 1 || "${how}" === "closes") menu.hidden = false; };`
  + ` menu.addEventListener("mousemove", () => { if (moved) return; moved = true;`
  + (how === "back" ? ` const it = menu.firstElementChild; it.hidden = true; setTimeout(() => { it.hidden = false; }, ${MENU_BACK_MS});` : " menu.hidden = true;")
  + " });</script>");
const MENU_BACK_MS = 1_200;
/** The page's trusted mouse events, in order; the click of "Save to PDF" sends them to the server (/ev/<JSON>), then opens the file. */
const EVENTS = `<script>const evs = []; for (const t of ["mousemove", "mousedown", "mouseup"]) addEventListener(t, (e) => { if (e.isTrusted) evs.push([t, e.clientX, e.clientY]); }, true);`
  + ` function report() { fetch("/ev/" + encodeURIComponent(JSON.stringify(evs)), { keepalive: true }); location.href = "/pdf/ok"; }</script>`;

/**
 * `began`: Chrome began the download of that URL (a test's listener of Browser.downloadWillBegin calls it). `held`: the
 * requests of /img/held that the server holds; `release` answers them.
 */
type Site = { port: number; seen: string[]; cookies: string[]; began(url: string): void; held(): number; release(): void; close(): Promise<void> };
async function site(): Promise<Site> {
  const seen: string[] = [];
  /** The Cookie header of each request of the job window's harness test: `<path> <cookies>`. */
  const cookies: string[] = [];
  const held = new Set<ServerResponse>();
  let port = 0;
  const gates = new Map<string, { open(): void; opened: Promise<void> }>();
  const gate = (key: string) => {
    let g = gates.get(key);
    if (!g) { let open!: () => void; const opened = new Promise<void>((r) => { open = r; }); gates.set(key, (g = { open, opened })); }
    return g;
  };
  /** At most 10 s for Chrome to begin the download of `path` with the key `k`. */
  const after = (path: string, k: string | null) => Promise.race([gate(`${path}?${k}`).opened, new Promise<void>((r) => setTimeout(r, 10_000))]);
  const server: Server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const u = new URL(req.url ?? "/", "http://x");
    const path = u.pathname.toLowerCase().replace(/\/$/, "");
    seen.push(`${host}${u.pathname}`);
    const html = (body: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
    const go = (to: string) => { res.writeHead(302, { location: to }); res.end(); };
    const file = (bytes: Buffer) => { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Made-up.pdf"', "content-length": String(bytes.length) }); res.end(bytes); };
    const pdf = (href: string) => card({ items: item("Save to PDF", href) + SHARE });
    const stream = (name: string) => { res.writeHead(200, { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}"` }); res.write("%PDF-1.4\n"); };
    if (host === XSITE) {
      // The frame's own navigation, after its first document: then only the frame's session sees its requests.
      if (path === "/xframe/ok" || path === "/xframe/off") return html(page(`<script>setTimeout(() => { location.href = "${path}-hop"; }, 50)</script>`));
      if (path === "/xframe/ok-hop") return go("/file/ok.pdf");
      if (path === "/xframe/off-hop") return go(`http://${OFF}:${port}/go/xfile`);
      if (path === "/file/ok.pdf") return file(PDF);
      return html(page("none"), 404);
    }
    if (host === OFF || host === FILES) {
      if (path === "/file/ok.pdf") return file(PDF);
      if (path === "/go/pdf") return go(`http://${SITE}:${port}/pdf/frame`);
      if (path === "/go/xfile") return go(`http://${XSITE}:${port}/file/ok.pdf`);
      return html(page("none"), 404);
    }
    switch (path) {
      case "/in/example-ok": return html(pdf("/pdf/ok"));
      case "/in/example-cookie": case "/pdf/cookie":
        cookies.push(`${path} ${req.headers.cookie ?? ""}`);
        if (path === "/pdf/cookie") return file(PDF);
        res.setHeader("set-cookie", "job_set=made-up-2; Path=/");
        return html(pdf("/pdf/cookie"));
      case "/in/example-hop": return html(pdf("/pdf/hop"));
      case "/in/example-off": return html(pdf("/pdf/off"));
      case "/in/example-direct-off": return html(pdf(`http://${OFF}:${port}/file/ok.pdf`));
      case "/in/example-text": return html(pdf("/pdf/text"));
      case "/in/example-big": return html(pdf("/pdf/big"));
      case "/in/example-slow": return html(pdf("/pdf/slow"));
      case "/in/example-no-menu": return html(card({ items: SHARE }));
      case "/in/example-no-more": return html(card({ more: false }));
      // The press of More before the window's load: the click handler comes at the load, or never.
      case "/in/example-late-more": return html(bareMore({ atLoad: true, img: "/img/late" }));
      case "/in/example-dead-more": return html(bareMore());
      case "/in/example-menu-closes": return html(fickle("closes"));
      case "/in/example-menu-gone": return html(fickle("gone"));
      case "/in/example-item-back": return html(fickle("back"));
      case "/in/example-events": return html(card({ items: scripted("report()") + SHARE, extra: EVENTS }));
      case "/in/example-held-load": return html(card({ items: item("Save to PDF", "/pdf/ok") + SHARE, extra: `<img alt="" src="/img/held">` }));
      case "/img/late":
        setTimeout(() => { res.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" }); res.end(GIF); }, LATE_IMG_MS);
        return;
      case "/img/held": held.add(res); res.on("close", () => held.delete(res)); return;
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
      case "/in/example-link": return html(card({ items: LINK_ITEM() + SHARE }));
      case "/in/example-link-html": return html(card({ items: LINK_ITEM("/pdf/html") + SHARE }));
      case "/in/example-hash": return html(card({ items: HASH_ITEM + SHARE }));
      case "/in/example-blob": return html(card({ items: scripted("blobFile()"), extra: BLOB_FILE }));
      case "/in/example-popup": return html(card({ items: POPUP("/pdf/ok") }));
      // Another URL than the popup's: C11's rule keeps Chrome's copy while another item of the URL started 10 s before.
      case "/in/example-frame": return html(card({ items: FRAME("/pdf/frame") }));
      case "/in/example-popup-off": return html(card({ items: POPUP(`http://${OFF}:${port}/file/ok.pdf`) }));
      // A file on the list only through a host off it: a frame's first request, and a popup's middle hop.
      case "/in/example-frame-off": return html(card({ items: FRAME(`http://${OFF}:${port}/go/pdf`) }));
      case "/in/example-popup-hops": return html(card({ items: POPUP("/pdf/via-off") }));
      case "/in/example-popup-hop": return html(card({ items: POPUP("/pdf/hop") }));
      case "/in/example-xframe-ok": return html(card({ items: FRAME(`http://${XSITE}:${port}/xframe/ok`) }));
      case "/in/example-xframe-off": return html(card({ items: FRAME(`http://${XSITE}:${port}/xframe/off`) }));
      case "/in/example-popup-endless": return html(card({ items: POPUP("/pdf/slow") }));
      case "/in/example-popup-big": return html(card({ items: POPUP("/pdf/big-slow") }));
      case "/in/example-popup-early": return html(card({ items: item("Save to PDF", "#none"), onMore: "window.open('/pdf/early')" }));
      case "/in/example-other": return html(card({ items: SHARE }));
      case "/login": return html(page(`<main><form><input name=user><input type=password name=pw></form></main>`, "Sign in (made-up)"));
      case "/authwall": return html(page("<main><p>Join to see more (made-up).</p></main>"));
      case "/checkpoint/challenge/made-up": return html(page("<main><p>A security check (made-up).</p></main>"));
      case "/company/example-co": return html(page("<main><h1>Example Co (made-up)</h1></main>"));
      case "/pdf/ok": case "/pdf/frame": case "/pdf/early": return file(PDF);
      // A type that Chrome shows, with no Content-Disposition: Chrome saves it only by a link's download attribute.
      case "/pdf/html": res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-length": String(PDF.length) }); res.end(PDF); return;
      case "/pdf/ok-later":
        res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Made-up.pdf"', "content-length": String(PDF.length) });
        // Chrome starts the download at the body's first bytes, not at the headers (measured, Chromium 156, 2026-12-07).
        res.write(PDF.subarray(0, 9));
        void after("/pdf/slow-gated", u.searchParams.get("k")).then(() => res.end(PDF.subarray(9)));
        return;
      case "/pdf/slow-gated": void after("/pdf/ok-later", u.searchParams.get("k")).then(() => stream("Slow.pdf")); return;
      case "/pdf/via-off": return go(`http://${OFF}:${port}/go/pdf`);
      case "/pdf/big-slow": {
        res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="Big.pdf"' });
        res.write("%PDF-1.4\n");
        let n = 0;
        const t = setInterval(() => { if (++n > 20 || res.destroyed) { clearInterval(t); res.end(); } else res.write(Buffer.alloc(1 << 20, 0x20)); }, 100);
        return;
      }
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
  return { port, seen, cookies, began: (url) => { try { const v = new URL(url); gate(`${v.pathname}?${v.searchParams.get("k")}`).open(); } catch { /* not a URL */ } },
    held: () => held.size,
    release: () => { for (const r of [...held]) { held.delete(r); r.writeHead(200, { "content-type": "image/gif", "cache-control": "no-store" }); r.end(GIF); } },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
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
  return launchChrome({ chrome: CHROMIUM, args: chromeArgs({ profile, hosts: [SITE, FILES, OFF, XSITE] }), home: profile, log: () => {} });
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
    return { ...inner, open: (url, w) => inner.open(url.replace("https://www.linkedin.com", `http://${SITE}:${port}`), w) };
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

/**
 * The URL of a download that began: Chrome's own download, or a download response at the job's hold (C13: the job takes
 * its file there, so Chrome begins none).
 */
const begun = (m: CdpEvent): string | null =>
  m.method === "Browser.downloadWillBegin" || m.method === "Page.downloadWillBegin" ? String(m.params?.url)
    : m.method === "Fetch.requestPaused" && m.params?.responseStatusCode !== undefined && /attachment/i.test(JSON.stringify(m.params?.responseHeaders ?? [])) ? String(m.params?.request?.url) : null;

let fx: Site, launched: Launched, cdp: ReturnType<typeof recorded>, profile: string;
before(async () => {
  if (needsChromium.skip) return;
  fx = await site();
  profile = tempDir("tjobs-li-chrome-");
  launched = await chrome(profile);
  cdp = recorded(launched.cdp);
  cdp.listen((m) => { const u = begun(m); if (u !== null) fx.began(u); });
});
after(async () => { await launched?.close(); await fx?.close(); });

// ------------------------------------------------------------------ the rules of a page, with no browser

const facts = (url: string, o: Partial<PageFacts> = {}): PageFacts => ({ url, status: 200, loaded: true, password: false, captcha: false, alerts: [], found: [0],
  width: 1280, height: 720, hidden: false, menus: [0], items: [0], ...o });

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

/** No log line of the job holds the handle, the site's host or a link (C13); a line names the kind. */
const noLinkIn = (logs: readonly string[], handle: string) => {
  for (const l of logs) assert.ok(![handle, SITE, "linkedin.com", "://", "/in/"].some((x) => l.toLowerCase().includes(x)), `no handle and no link: ${l}`);
};
const PRESS_LINE = /: the job presses the top card's More \(the tab: [1-9]\d* x [1-9]\d*, (shown|hidden)\)$/;

test("the job presses More only after the page's load: a More whose click handler comes at the window's load (an image that the server answers late) gives the file with the two presses; the line before the press holds the tab's numbers", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { menuMs: 1_000 } });
  try {
    const before = presses(), seen = fx.seen.length;
    const r = await w.run("example-late-more");
    assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], ["done", null, createHash("sha256").update(PDF).digest("hex")], w.logs.join("\n"));
    assert.equal(presses() - before, 2, "More and Save to PDF");
    assert.ok(fx.seen.slice(seen).includes(`${SITE}/img/late`), "the load waited for the late image");
    assert.equal(w.logs.filter((l) => PRESS_LINE.test(l)).length, 1, w.logs.join("\n"));
    assert.ok(!w.logs.some((l) => l.includes("did not finish its load")), w.logs.join("\n"));
    noLinkIn(w.logs, "example-late-more");
  } finally { w.close(); }
});

test("a page whose load does not end in the page's wait: the job presses More at the wait's end and ends done; the tab's close and the job's end do not wait for the held request", needsChromium, async () => {
  const pageMs = 2_000;
  const w = await engineOn(cdp, fx.port, { waits: { pageMs, menuMs: 1_000 } });
  try {
    const before = presses(), t0 = Date.now();
    const r = await w.run("example-held-load");
    const took = Date.now() - t0;
    assert.deepEqual([r.state, r.code, r.result?.bytes], ["done", null, PDF.length], w.logs.join("\n"));
    assert.equal(presses() - before, 2, "More and Save to PDF");
    assert.ok(w.logs.some((l) => l.endsWith(": the page did not finish its load in its wait; the job presses More")), w.logs.join("\n"));
    assert.equal(w.logs.filter((l) => PRESS_LINE.test(l)).length, 1, w.logs.join("\n"));
    assert.ok(took >= pageMs && took < pageMs + 8_000, `the press at the page's wait, and no wait for the held request (${took} ms)`);
    assert.deepEqual(await pageTabs(cdp), [], "the tab is closed while the server still holds its image");
    noLinkIn(w.logs, "example-held-load");
  } finally { fx.release(); w.close(); }
});

test("the menu's wait that ends no_pdf_menu logs, from its last read, the new menus with their items, or that none showed, and whether the page has loaded: numbers only, no handle and no link", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 1_000 } });
  try {
    // example-no-menu: its menu holds one item, Share.
    for (const [handle, line] of [["example-no-menu", "after the press of More: 1 new menu(s) with 1 item(s), none named Save to PDF; the page has loaded"],
      ["example-dead-more", "after the press of More: no new menu showed; the page has loaded"]] as const) {
      const before = presses(), at = w.logs.length;
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code], ["failed", "no_pdf_menu"], `${handle}: ${w.logs.join("\n")}`);
      assert.equal(presses() - before, 1, `${handle}: only the press of More`);
      const mine = w.logs.slice(at);
      assert.deepEqual(mine.filter((l) => l.includes("after the press of More")).map((l) => l.slice(l.indexOf("after the press"))), [line], `${handle}: ${mine.join("\n")}`);
      assert.ok(mine.some((l) => PRESS_LINE.test(l)), `${handle}: ${mine.join("\n")}`);
      noLinkIn(mine, handle);
    }
  } finally { w.close(); }
});

/** The clicks of More that reached the page since `from` (fx.seen's index): each sends /more-click, which can come a little after the job's end. */
async function moreClicks(from: number, want: number): Promise<number> {
  const n = () => fx.seen.slice(from).filter((x) => x === `${SITE}/more-click`).length;
  for (const end = Date.now() + 3_000; n() < want && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
  await new Promise((r) => setTimeout(r, 300));
  return n();
}
const AGAIN_LINE = "no new menu showed again; the job presses the top card's More once more";
const missFacts = (menus: number, items: number) => new RegExp(`: after the miss of Save to PDF: ${menus} new menu\\(s\\) with ${items} item\\(s\\), 0 named Save to PDF; the page has loaded; the tab is (shown|hidden)$`);

test("a menu that closes at the job's move into it (after the job's read found Save to PDF): the job logs the facts of a new read, presses More once more and gets the file", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 2_000 } });
  try {
    const before = presses(), seen = fx.seen.length;
    const r = await w.run("example-menu-closes");
    assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], ["done", null, createHash("sha256").update(PDF).digest("hex")], w.logs.join("\n"));
    assert.equal(await moreClicks(seen, 2), 2, "the page got two clicks of More");
    assert.equal(presses() - before, 3, "More, More once more, and Save to PDF");
    assert.ok(w.logs.some((l) => l.endsWith(": the menu's Save to PDF: no match; nothing is pressed")), w.logs.join("\n"));
    assert.equal(w.logs.filter((l) => missFacts(0, 0).test(l)).length, 1, w.logs.join("\n"));
    assert.equal(w.logs.filter((l) => l.endsWith(`: ${AGAIN_LINE}`)).length, 1, w.logs.join("\n"));
    noLinkIn(w.logs, "example-menu-closes");
  } finally { w.close(); }
});

test("a menu that never shows again after it closed: no_pdf_menu after exactly one more press of More, with the menu's line of that press", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 2_000 } });
  try {
    const before = presses(), seen = fx.seen.length, at = w.logs.length;
    const r = await w.run("example-menu-gone");
    assert.deepEqual([r.state, r.code], ["failed", "no_pdf_menu"], w.logs.join("\n"));
    assert.equal(await moreClicks(seen, 2), 2, "the page got exactly two clicks of More");
    assert.equal(presses() - before, 2, "More twice, and no press of Save to PDF");
    const mine = w.logs.slice(at);
    assert.equal(mine.filter((l) => missFacts(0, 0).test(l)).length, 1, mine.join("\n"));
    assert.equal(mine.filter((l) => l.endsWith(`: ${AGAIN_LINE}`)).length, 1, mine.join("\n"));
    const again = mine.findIndex((l) => l.endsWith(`: ${AGAIN_LINE}`));
    assert.ok(mine.findIndex((l, i) => i > again && l.endsWith(": after the press of More: no new menu showed; the page has loaded")) > again, mine.join("\n"));
    noLinkIn(mine, "example-menu-gone");
  } finally { w.close(); }
});

test("a menu whose Save to PDF comes back on a later read: the job presses it once more, with no second press of More", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { pageMs: 2_000, menuMs: 2_000 } });
  try {
    const before = presses(), seen = fx.seen.length;
    const r = await w.run("example-item-back");
    assert.deepEqual([r.state, r.code, r.result?.bytes ?? null], ["done", null, PDF.length], w.logs.join("\n"));
    assert.equal(await moreClicks(seen, 1), 1, "the page got one click of More");
    assert.equal(presses() - before, 2, "More and Save to PDF");
    assert.equal(w.logs.filter((l) => missFacts(1, 1).test(l)).length, 1, `the menu with Share only: ${w.logs.join("\n")}`);
    assert.ok(!w.logs.some((l) => l.endsWith(`: ${AGAIN_LINE}`)), w.logs.join("\n"));
    noLinkIn(w.logs, "example-item-back");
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

/** The response pauses at the job's hold of each made-up file path, by the path: its request id. */
function heldFiles(c: JobCdp): { ids: Map<string, string>; off: () => void } {
  const ids = new Map<string, string>();
  const off = c.listen((m) => {
    if (m.method === "Fetch.requestPaused" && m.params?.responseStatusCode !== undefined) ids.set(new URL(String(m.params.request?.url)).pathname, String(m.params.requestId));
  });
  return { ids, off };
}
const RESPONSE_HOLD = (c: { method: string; params?: any }) => c.method === "Fetch.enable" && JSON.stringify(c.params?.patterns) === JSON.stringify([{ urlPattern: "*", resourceType: "Document", requestStage: "Response" }]);

test("a download that the capture takes but cannot finish fails at its hold before the capture ends (no connection stays open), and Chrome begins no download of it", needsChromium, async () => {
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 1_500 } });
  const held = heldFiles(cdp), chromes: string[] = [];
  const off = cdp.listen((m) => { if (m.method === "Browser.downloadWillBegin") chromes.push(String(m.params?.url)); });
  try {
    for (const [handle, path, code] of [["example-slow", "/pdf/slow", "download_timeout"], ["example-big", "/pdf/big", "file_too_large"]] as const) {
      const before = cdp.calls.length;
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code], ["failed", code], handle);
      const calls = cdp.calls.slice(before), id = held.ids.get(path);
      const fail = calls.findIndex((c) => c.method === "Fetch.failRequest" && c.params.requestId === id && c.params.errorReason === "Aborted");
      const reset = calls.findIndex((c, i) => i > 0 && RESPONSE_HOLD(c) && calls.slice(0, i).some((x) => x.method === "Fetch.enable" && x.params?.patterns?.length === 2));
      assert.ok(id !== undefined && fail >= 0 && fail < reset, `${handle}: the hold fails its request before the capture's end`);
      // A body over the limit by its Content-Length reads no byte.
      if (path === "/pdf/big") assert.ok(!calls.some((c) => c.method === "Fetch.takeResponseBodyAsStream" && c.params.requestId === id), "no read of a body over the limit");
      assert.ok(!calls.some((c) => c.method === "Browser.cancelDownload"), `${handle}: no download of Chrome to cancel`);
    }
    assert.deepEqual(chromes, [], "Chrome began no download");
  } finally { off(); held.off(); w.close(); }
});

test("every other download response of the job's tab, from its open to its close, fails at its hold with no read: a second one (of a frame) during the capture, and one after the capture's end (a link with `download`, whose canceled echo Chrome reports), each with its log line; the tab's folder goes at its close", needsChromium, async () => {
  const chrome: { guid: string; url: string }[] = [], ends = new Map<string, string>();
  const off = cdp.listen((m) => {
    if (m.method === "Browser.downloadWillBegin") chrome.push(m.params);
    if (m.method === "Browser.downloadProgress" && m.params.state !== "inProgress") ends.set(m.params.guid, m.params.state);
  });
  const held = heldFiles(cdp);
  const dir = join(tempDir("tjobs-li-tab-"), "files");
  mkdirSync(dir);
  const before = cdp.calls.length, lines: string[] = [];
  let notHeld = 0;
  try {
    const tab = await cdpPages(cdp, { sites: [SITE], folder: () => dir }).open(`http://${SITE}:${fx.port}/in/example-extra`, { signal: new AbortController().signal, log: (l) => lines.push(l), notHeld: () => { notHeld++; } });
    try {
      for (let i = 0; i < 50 && (await tab.read([MORE])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(await tab.click(MORE), null);
      for (let i = 0; i < 50 && (await tab.read([SAVE_PDF])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
      const got = await tab.clickForFile(SAVE_PDF, { waitMs: 5_000, maxBytes: LIMITS.result_bytes });
      assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
      assert.deepEqual(readdirSync(dir), ["Made-up.pdf"], "the file in the job's folder under the response's name");
      // The page's later download, after the capture's end: the test starts it in the tab's own session.
      const sid = cdp.calls.slice(before).find((c) => c.method === "Page.enable")!.sessionId!;
      await cdp.send("Runtime.evaluate", { expression: "late()", userGesture: true }, sid);
      for (const end = Date.now() + 20_000; !held.ids.has("/pdf/slow-2") && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
      // The echo's wait (ECHO_CANCEL_MS) ends before the close.
      await new Promise((r) => setTimeout(r, 1_500));
    } finally { await tab.close(); }
    const calls = cdp.calls.slice(before);
    const id = (path: string) => held.ids.get(path)!;
    const failAt = (path: string) => calls.findIndex((c) => c.method === "Fetch.failRequest" && c.params.requestId === id(path) && c.params.errorReason === "Aborted");
    const read = (path: string) => calls.some((c) => c.method === "Fetch.takeResponseBodyAsStream" && c.params.requestId === id(path));
    assert.ok(read("/pdf/ok-later") && failAt("/pdf/ok-later") >= 0, "the file is read, then its request fails");
    for (const path of ["/pdf/slow-gated", "/pdf/slow-2"]) assert.ok(failAt(path) >= 0 && !read(path), `${path}: failed at the hold with no read`);
    assert.ok(failAt("/pdf/slow-2") > calls.findIndex((c, i) => RESPONSE_HOLD(c) && i > calls.findIndex((x) => x.method === "Fetch.enable" && x.params?.patterns?.length === 2)), "the later one came after the capture's end");
    // A link with `download` (no navigation): Chrome reports its download after the failed request and ends it at once.
    assert.deepEqual(chrome.map((b) => new URL(b.url).pathname), ["/pdf/slow-2"], "Chrome's only download is the echo of the link's failed request");
    assert.equal(ends.get(chrome[0].guid), "canceled");
    assert.equal(notHeld, 0, "the echo is no download that did not pass the hold");
    assert.deepEqual(lines, ["the capture does not take a download (second); it fails at the hold", "the capture does not take a download (after the capture); it fails at the hold"]);
    assert.equal(existsSync(dir), false, "the tab's folder goes at its close");
  } finally { off(); held.off(); }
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

/**
 * A JobCdp with no browser: `emit` gives it an event; `onClose(targetId)` runs at each Target.closeTarget; `answer` gives
 * the answer of a call (undefined: the default one).
 */
function fakeCdp(o: { closed?: Promise<void>; onClose?: (targetId: string, emit: (m: CdpEvent) => void) => void;
  answer?: (method: string, params: any, sessionId: string | undefined, emit: (m: CdpEvent) => void) => unknown } = {}) {
  const fns = new Set<(m: CdpEvent) => void>();
  const emit = (m: CdpEvent) => { for (const f of [...fns]) f(m); };
  const sent: { method: string; params: any; sessionId?: string }[] = [];
  const cdp: JobCdp = {
    listen: (f) => { fns.add(f); return () => { fns.delete(f); }; },
    send: async (method, params: any = {}, sessionId) => {
      sent.push({ method, params, sessionId });
      const a = o.answer?.(method, params, sessionId, emit);
      if (a !== undefined) return a;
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

test("the capture's classes, with no browser: before press, other tab (a tab that the job's tab opened before the press, a tab that an opened tab opened), other frame, second, off list and after the capture, one log line each, and each fails at the hold with no read; it takes a tab that the job's tab opened after the press: its body by stream into the job's folder, then its request fails", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  /** A download response at the job's hold of the session. */
  const held = (sessionId: string, requestId: string, frameId: string, url = `http://${SITE}/f.pdf`): CdpEvent => ({ method: "Fetch.requestPaused", sessionId,
    params: { requestId, frameId, request: { url }, responseStatusCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/pdf" }, { name: "Content-Disposition", value: 'attachment; filename="f.pdf"' }] } });
  const created = (targetId: string, openerId?: string): CdpEvent => ({ method: "Target.targetCreated", params: { targetInfo: { targetId, type: "page", ...(openerId ? { openerId } : {}) } } });
  const attached = (sessionId: string, targetId: string, openerId?: string): CdpEvent => ({ method: "Target.attachedToTarget", params: { sessionId, waitingForDebugger: true, targetInfo: { targetId, type: "page", ...(openerId ? { openerId } : {}) } } });
  const f = fakeCdp({ answer: (method, params, _sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "T5", type: "page", openerId: "T1" }] };
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: `st-${params.requestId}` };
    if (method === "IO.read") return { data: PDF_B64, base64Encoded: true, eof: true };
    return undefined;
  } });
  const t = { names: ["Save to PDF"], where: "menu" } as const;
  const base = tempDir("tjobs-li-classes-");
  let n = 0;
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, String(n++)); mkdirSync(d); return d; } });
  const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  f.emit(attached("S1", "T1"));
  f.emit(attached("A1", "T1"));
  f.emit(attached("U9", "T9"));
  f.emit(created("T2", "T1"));
  f.emit(attached("P2", "T2", "T1"));
  f.emit(held("S1", "g0", "T1"));
  atPress = (emit) => {
    emit(held("P2", "g1", "T2"));
    emit(held("S1", "g2", "F9"));
    emit(created("T3", "T1"));
    emit(attached("P3", "T3", "T1"));
    emit(created("T4", "T3"));
    emit(attached("P4", "T4", "T3"));
    emit(created("T5", "T1"));
    emit(attached("P5", "T5", "T1"));
    emit(held("P4", "g3", "T4"));
    emit(held("P5", "g7", "T5"));
    // T3's file comes after the answer of its Fetch.enable.
    setTimeout(() => {
      const paused = (sessionId: string, requestId: string, frameId: string, url: string): CdpEvent => ({ method: "Fetch.requestPaused", sessionId, params: { requestId, frameId, request: { url } } });
      emit(paused("S1", "r1", "F8", `http://${OFF}/x`));
      emit(paused("P3", "r2", "T3", `http://${OFF}/x`));
      emit(paused("P3", "r3", "T3", `http://${SITE}/x`));
      emit(held("P3", "g4", "T3"));
      emit(held("S1", "g5", "T1"));
    }, 0);
  };
  const got = await tab.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
  assert.deepEqual(readdirSync(join(base, "0")), ["f.pdf"], "the taken body in the job's folder under the response's name");
  f.emit(held("P3", "g6", "T3"));
  await tab.close();
  const line = (c: string) => `the capture does not take a download (${c}); it fails at the hold`;
  assert.deepEqual(lines, ["before press", "other tab", "other frame", "other tab", "other tab", "second", "after the capture"].map(line));
  assert.deepEqual(f.cancels(), [], "Chrome began no download");
  const on = (method: string) => f.sent.filter((x) => x.method === method);
  const fails = on("Fetch.failRequest").filter((x) => x.params.errorReason === "Aborted").map((x) => x.params.requestId);
  assert.deepEqual(fails.sort(), ["g0", "g1", "g2", "g3", "g4", "g5", "g6", "g7"], "each download response fails at the hold");
  assert.deepEqual(on("Fetch.takeResponseBodyAsStream").map((x) => [x.sessionId, x.params.requestId]), [["P3", "g4"]], "only the taken one is read");
  assert.deepEqual(on("IO.read").map((x) => [x.sessionId, x.params.handle, x.params.size]), [["P3", "st-g4", 1_048_576]], "in parts of at most 1 MiB");
  assert.deepEqual(on("IO.close").map((x) => x.params.handle), ["st-g4"]);
  const order = (method: string, id: string) => f.sent.findIndex((x) => x.method === method && (x.params.requestId === id || x.params.handle === `st-${id}`));
  assert.ok(order("IO.read", "g4") < order("Fetch.failRequest", "g4"), "the read, then the fail");
  assert.deepEqual(on("Page.enable").map((x) => x.sessionId), ["S1", "P2", "P3", "P4", "P5"], "the job's tab, then each tab that it opened");
  assert.deepEqual(on("Fetch.enable").map((x) => [x.sessionId, x.params.patterns.length]), [["S1", 1], ["P2", 2], ["S1", 2], ["P3", 2], ["P4", 2], ["P5", 2], ["S1", 1]],
    "the job's tab's response hold from its open, each opened tab's hold at its attach, the job's tab's requests too during the capture");
  for (const s of ["P2", "P3"]) {
    const at = (method: string) => f.sent.findIndex((x) => x.method === method && x.sessionId === s);
    assert.ok(at("Fetch.enable") < at("Runtime.runIfWaitingForDebugger"), `${s}: its Fetch before its run`);
  }
  assert.deepEqual(on("Runtime.runIfWaitingForDebugger").map((x) => x.sessionId), ["A1", "U9", "P2", "P3", "P4", "P5"], "each waiting tab runs; the job's own attach (S1) comes before the auto-attach");
  assert.deepEqual(on("Target.detachFromTarget").map((x) => x.params.sessionId), ["A1", "U9"], "the job's second session and every other tab leave");
  assert.deepEqual(on("Target.closeTarget").map((x) => x.params.targetId), ["T1", "T2", "T3", "T4", "T5"]);
  assert.deepEqual(on("Target.setAutoAttach").map((x) => [x.sessionId ?? "root", x.params.autoAttach, x.params.filter?.[0]?.type]),
    [["S1", true, "iframe"], ["root", true, "page"], ["P2", true, "iframe"], ["P3", true, "iframe"], ["P4", true, "iframe"], ["P5", true, "iframe"], ["root", false, undefined]], "the frames of the job's tab and of each opened tab");
  assert.deepEqual([...on("Fetch.failRequest"), ...on("Fetch.continueRequest")].filter((x) => /^r/.test(x.params.requestId)).map((x) => [x.method, x.sessionId, x.params.requestId]),
    [["Fetch.failRequest", "S1", "r1"], ["Fetch.failRequest", "P3", "r2"], ["Fetch.continueRequest", "P3", "r3"]], "a frame's request and an opened tab's off the list fail, and the capture goes on");
  lines.length = 0;
  const tab2 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  f.emit({ method: "Page.frameAttached", sessionId: "S1", params: { frameId: "F1", parentFrameId: "T1" } });
  atPress = (emit) => { emit(held("S1", "h1", "F1", `http://${OFF}/f.pdf`)); emit(held("S1", "h2", "T1")); };
  assert.deepEqual(await tab2.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes }), { code: "download_timeout" });
  await tab2.close();
  assert.deepEqual(lines, ["off list", "second"].map(line));
  rmSync(base, { recursive: true, force: true });
});

test("C13 on a Mac, with no browser: a file that C11's page script read comes as the relay's event, and the capture takes it as a download of its page's tab into the job's folder (named download); before the press, from another tab and after the capture it is not taken (one log line each); too large, or over the kind's limit, is file_too_large, and unread is browser_error", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  const f = fakeCdp({ answer: (method, params, _sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    return undefined;
  } });
  const file = (targetId: string, p: object): CdpEvent => ({ method: JOB_FILE_EVENT, params: { targetId, ...p } });
  const base = tempDir("tjobs-li-page-file-");
  let n = 0;
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, String(n++)); mkdirSync(d); return d; } });
  const open = () => pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  const tab = await open();
  f.emit(file("T1", { data: PDF_B64 }));
  f.emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T2", type: "page", openerId: "T1" } } });
  atPress = (emit) => { emit(file("T2", { data: PDF_B64 })); emit(file("T1", { data: PDF_B64 })); };
  const got = await tab.clickForFile(SAVE_PDF, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
  assert.deepEqual(readdirSync(join(base, "0")), ["download"], "the page's file in the job's folder");
  f.emit(file("T1", { data: PDF_B64 }));
  await tab.close();
  assert.deepEqual(lines, ["before press", "other tab", "after the capture"].map((c) => `the capture does not take a file that a page read (${c})`));
  for (const [p, max, code] of [[{ error: "too large" }, LIMITS.result_bytes, "file_too_large"], [{ data: PDF_B64 }, PDF.length - 1, "file_too_large"], [{ error: "unread" }, LIMITS.result_bytes, "browser_error"]] as const) {
    const t = await open();
    atPress = (emit) => emit(file("T1", p));
    assert.deepEqual(await t.clickForFile(SAVE_PDF, { waitMs: 2_000, maxBytes: max }), { code }, JSON.stringify(p));
    await t.close();
  }
  assert.deepEqual(f.sent.filter((x) => x.method === "Fetch.takeResponseBodyAsStream" || x.method === "Browser.cancelDownload"), [], "no read at a hold, no cancel");
  rmSync(base, { recursive: true, force: true });
});

test("C13 on a Mac, with no browser: the main response of a tab that the relay named for a link with download is the download whatever its type (text/html here); the same response in a tab that it did not name, or in a frame of the named tab, goes on", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  const paused = (sessionId: string, requestId: string, frameId: string, response: boolean): CdpEvent => ({ method: "Fetch.requestPaused", sessionId,
    params: { requestId, frameId, request: { url: `http://${SITE}/pdf/html` }, ...(response ? { responseStatusCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html" }] } : {}) } });
  const opened = (sessionId: string, targetId: string): CdpEvent[] => [{ method: "Target.targetCreated", params: { targetInfo: { targetId, type: "page", openerId: "T1" } } },
    { method: "Target.attachedToTarget", params: { sessionId, waitingForDebugger: true, targetInfo: { targetId, type: "page", openerId: "T1" } } }];
  const f = fakeCdp({ answer: (method, params, _sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: `st-${params.requestId}` };
    if (method === "IO.read") return { data: PDF_B64, base64Encoded: true, eof: true };
    return undefined;
  } });
  const base = tempDir("tjobs-li-link-tab-");
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, "0"); mkdirSync(d); return d; } });
  const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  atPress = (emit) => {
    emit({ method: JOB_DOWNLOAD_TAB_EVENT, params: { targetId: "T3" } });
    for (const m of [...opened("P2", "T2"), ...opened("P3", "T3")]) emit(m);
    // After the answers of the tabs' Fetch.enable.
    setTimeout(() => {
      for (const m of [paused("P2", "r2", "T2", false), paused("P3", "r3", "T3", false), paused("P2", "h2", "T2", true), paused("P3", "h4", "F3", true), paused("P3", "h3", "T3", true)]) emit(m);
    }, 0);
  };
  const got = await tab.clickForFile(SAVE_PDF, { waitMs: 2_000, maxBytes: LIMITS.result_bytes, types: ["application/pdf"] });
  assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
  await tab.close();
  const on = (method: string) => f.sent.filter((x) => x.method === method && /^h/.test(String(x.params.requestId))).map((x) => [x.sessionId, x.params.requestId]);
  assert.deepEqual(on("Fetch.takeResponseBodyAsStream"), [["P3", "h3"]], "only the named tab's main response is read");
  assert.deepEqual(on("Fetch.continueRequest"), [["P2", "h2"], ["P3", "h4"]], "the response of another tab and of a frame go on");
  assert.deepEqual(lines, []);
  rmSync(base, { recursive: true, force: true });
});

test("the hold's rule with no browser: a response that is no download goes on, a Chrome download that did not pass the hold ends the capture with download_not_held, and the echo of a failed link's request (canceled within 1 s) does not", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  const resp = (requestId: string, headers: { name: string; value: string }[], status = 200): CdpEvent => ({ method: "Fetch.requestPaused", sessionId: "S1",
    params: { requestId, frameId: "T1", request: { url: `http://${SITE}/${requestId}` }, responseStatusCode: status, responseHeaders: headers } });
  /** Chrome's answer to the job's own cancel of these guids: it reports `canceled` at once. */
  const answersCancel = new Set(["e3"]);
  const f = fakeCdp({ answer: (method, params, _sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Browser.cancelDownload" && answersCancel.has(params.guid)) setTimeout(() => emit({ method: "Browser.downloadProgress", params: { guid: params.guid, state: "canceled" } }), 5);
    return undefined;
  } });
  const t = { names: ["Save to PDF"], where: "menu" } as const;
  const base = tempDir("tjobs-li-rule-");
  let n = 0, notHeld = 0;
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, String(n++)); mkdirSync(d); return d; } });
  const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l), notHeld: () => { notHeld++; } });
  // Outside a capture: a page, a 404 with an attachment, a CSV (Chrome saves it) and a response with no type.
  f.emit(resp("page", [{ name: "Content-Type", value: "text/html; charset=utf-8" }]));
  f.emit(resp("gone", [{ name: "Content-Disposition", value: "attachment" }], 404));
  f.emit(resp("bill", [{ name: "Content-Type", value: "text/csv" }]));
  f.emit(resp("none", []));
  const on = (method: string) => f.sent.filter((x) => x.method === method).map((x) => x.params.requestId);
  assert.deepEqual(on("Fetch.continueRequest"), ["page", "gone", "none"], "no download response goes on");
  assert.deepEqual(on("Fetch.failRequest"), ["bill"], "the CSV fails at the hold");
  // The echo of a response that the hold failed: Chrome's download of its URL, which Chrome ends at once.
  f.emit({ method: "Browser.downloadWillBegin", params: { guid: "e1", url: `http://${SITE}/bill`, frameId: "T1" } });
  f.emit({ method: "Browser.downloadProgress", params: { guid: "e1", state: "canceled" } });
  await new Promise((r) => setTimeout(r, 1_200));
  assert.deepEqual([notHeld, f.cancels()], [0, []], "Chrome's own cancel: the echo, no cancel of the job's and no download_not_held");
  // An echo of the same URL that Chrome does not end within 1 s, and a download of another URL.
  f.emit({ method: "Browser.downloadWillBegin", params: { guid: "e2", url: `http://${SITE}/bill`, frameId: "T1" } });
  await new Promise((r) => setTimeout(r, 1_200));
  assert.equal(notHeld, 1, "a second real download of that URL did not pass the hold");
  assert.deepEqual(f.cancels(), ["e2"], "the job cancels it when Chrome did not");
  // The same URL once more, which Chrome ends only as the answer to the job's own cancel: not the echo.
  f.emit(resp("bill2", [{ name: "Content-Type", value: "text/csv" }]));
  f.emit({ method: "Browser.downloadWillBegin", params: { guid: "e3", url: `http://${SITE}/bill2`, frameId: "T1" } });
  await new Promise((r) => setTimeout(r, 1_200));
  assert.equal(notHeld, 2, "a `canceled` that follows the job's own cancel is no echo");
  atPress = (emit) => { emit({ method: "Browser.downloadWillBegin", params: { guid: "d1", url: `http://${SITE}/blob`, frameId: "T1" } }); };
  assert.deepEqual(await tab.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes }), { code: "download_not_held" });
  await tab.close();
  assert.equal(notHeld, 3);
  assert.deepEqual(f.cancels(), ["e2", "e3", "d1"]);
  const started = "Chrome started a download that did not pass the job's hold; it is cancelled";
  const before = "the capture does not take a download (before press); it fails at the hold";
  assert.deepEqual(lines, [before, started, before, started, started]);
  rmSync(base, { recursive: true, force: true });
});

/** A capture with no browser: the job's tab T1 (session S1), a click that the test's `atPress` answers with events, and the answers of the body's calls. */
function heldCapture(body: { read: (n: number) => unknown; ids?: Set<string> }, o: { waitMs?: number } = {}) {
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  let reads = 0;
  const f = fakeCdp({ answer: (method, params, _sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: "st" };
    if (method === "IO.read") return body.read(reads++);
    return undefined;
  } });
  const base = tempDir("tjobs-li-held-");
  const dir = join(base, "0");
  mkdirSync(dir);
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => dir });
  const download = (requestId: string, session = "S1", frameId = "T1"): CdpEvent => ({ method: "Fetch.requestPaused", sessionId: session,
    params: { requestId, frameId, request: { url: `http://${SITE}/f.pdf` }, responseStatusCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/pdf" }, { name: "Content-Disposition", value: 'attachment; filename="f.pdf"' }] } });
  const run = async () => {
    const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
    atPress = (emit) => emit(download("g1"));
    return { tab, got: tab.clickForFile({ names: ["Save to PDF"], where: "menu" }, { waitMs: o.waitMs ?? 2_000, maxBytes: LIMITS.result_bytes }) };
  };
  const on = (method: string) => f.sent.filter((x) => x.method === method);
  return { f, dir, base, run, on, download, press: (fn: typeof atPress) => { atPress = fn; } };
}

test("a taken body that the read fails to finish (a stream error, IO.read that rejects) ends the capture browser_error at once, with no file left; a read that a stop cut reports nothing", async () => {
  for (const why of ["stream error in the middle", "read rejects"]) {
    const part = { data: PDF_B64, base64Encoded: true };
    const c = heldCapture({ read: (n) => (why === "read rejects" || n > 0 ? Promise.reject(new Error("stream error")) : part) });
    const { tab, got } = await c.run();
    const started = Date.now();
    assert.deepEqual(await got, { code: "browser_error" }, why);
    assert.ok(Date.now() - started < 1_500, `${why}: at once, not at the download's wait`);
    assert.deepEqual(readdirSync(c.dir), [], `${why}: no partial file`);
    await tab.close();
    rmSync(c.base, { recursive: true, force: true });
  }
});

test("a take that finishes after the capture's end removes its file and reports nothing: the capture ended download_timeout, the late complete body leaves no file", async () => {
  let release: () => void = () => {};
  const c = heldCapture({ read: () => new Promise((r) => { release = () => r({ data: PDF_B64, base64Encoded: true, eof: true }); }) }, { waitMs: 200 });
  const { tab, got } = await c.run();
  assert.deepEqual(await got, { code: "download_timeout" });
  release();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(readdirSync(c.dir), [], "no file of the late take");
  await tab.close();
  rmSync(c.base, { recursive: true, force: true });
});

test("the tab's close waits for the running takes before it removes the job's folder", async () => {
  const c = heldCapture({ read: () => new Promise((r) => setTimeout(() => r({ data: PDF_B64, base64Encoded: true, eof: true }), 250)) }, { waitMs: 700 });
  const { tab, got } = await c.run();
  await new Promise((r) => setTimeout(r, 50));
  await tab.close();
  assert.ok(c.on("IO.close").length > 0, "the take ended (its stream closed) before the close returned");
  assert.equal(existsSync(c.dir), false, "then the folder went");
  assert.deepEqual(await got, { code: "download_timeout" });
  rmSync(c.base, { recursive: true, force: true });
});

test("the hold touches no session of another scope: a download response, a tab and a download of a tab that the job's connection does not own get no call", async () => {
  const c = heldCapture({ read: () => ({ data: PDF_B64, base64Encoded: true, eof: true }) });
  const { tab, got } = await c.run();
  c.f.emit(c.download("x1", "X9", "TX"));
  c.f.emit({ method: "Fetch.requestPaused", sessionId: "X9", params: { requestId: "x2", frameId: "TX", request: { url: `http://${SITE}/x` } } });
  c.f.emit({ method: "Target.attachedToTarget", params: { sessionId: "X8", waitingForDebugger: false, targetInfo: { targetId: "TX", type: "page", openerId: "TZ" } } });
  c.f.emit({ method: "Fetch.requestPaused", sessionId: "X8", params: { requestId: "x3", frameId: "TX", request: { url: `http://${SITE}/x` } } });
  await got;
  await tab.close();
  const other = c.f.sent.filter((x) => x.sessionId === "X9" || x.sessionId === "X8" || x.params?.requestId === "x1" || x.params?.requestId === "x2" || x.params?.requestId === "x3");
  assert.deepEqual(other.filter((x) => x.method !== "Target.detachFromTarget"), [], "no Fetch call, read or fail of another scope's tab");
  rmSync(c.base, { recursive: true, force: true });
});

test("a tab that the job's tab opens after the press counts only once its Fetch answered and a request of its main frame reached that Fetch at the request stage, as no redirect hop of a request that the job did not see there: the job sends the Fetch before the tab's run and does not wait for its answer; at the run the receiver's hold gives the tab's held first request to that Fetch, before or after the Fetch's answer (measured with the real receiver); when the Fetch fails the job closes that tab, and the capture refuses its download (unchecked), also one that begins before the answer; a tab whose first request never reached the Fetch (the hold let it go first) has its download refused too (unchecked), also after a response of its main frame (a status or an error), a request of another frame, or a redirect hop of that request at the Fetch, until a new request of its main frame reaches it; a redirect chain whose first hop the job saw counts", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  const begin = (guid: string, frameId: string): CdpEvent => ({ method: "Browser.downloadWillBegin", params: { guid, frameId, url: `http://${SITE}/f.pdf` } });
  /** A download response at the job's hold of the session. */
  const held = (sessionId: string, requestId: string, frameId: string): CdpEvent => ({ method: "Fetch.requestPaused", sessionId,
    params: { requestId, frameId, resourceType: "Document", request: { url: `http://${SITE}/f.pdf` }, responseStatusCode: 200, responseHeaders: [{ name: "Content-Disposition", value: "attachment; filename=f.pdf" }] } });
  const paused = (sessionId: string, requestId: string, frameId: string, o: { status?: number; error?: string; after?: string } = {}): CdpEvent => ({ method: "Fetch.requestPaused", sessionId,
    params: { requestId, frameId, resourceType: "Document", request: { url: `http://${SITE}/f.pdf` }, ...(o.status !== undefined ? { responseStatusCode: o.status, responseHeaders: [] } : {}),
      ...(o.error !== undefined ? { responseErrorReason: o.error } : {}), ...(o.after !== undefined ? { redirectedRequestId: o.after } : {}) } });
  const order: string[] = [];
  const firstAtRun = (sid: string, requestId: string, target: string, ms = 0) => atRun.set(sid, (emit) => setTimeout(() => { order.push(`paused ${sid}`); emit(paused(sid, requestId, target)); }, ms));
  const popup = (emit: (m: CdpEvent) => void, sessionId: string, targetId: string) => {
    emit({ method: "Target.targetCreated", params: { targetInfo: { targetId, type: "page", openerId: "T1" } } });
    emit({ method: "Target.attachedToTarget", params: { sessionId, waitingForDebugger: true, targetInfo: { targetId, type: "page", openerId: "T1" } } });
  };
  const waiting = new Map<string, () => void>(), ran = new Set<string>(), atRun = new Map<string, (emit: (m: CdpEvent) => void) => void>();
  const fileFrom = (emit: (m: CdpEvent) => void, id: string, frameId: string, sessionId: string) => emit(held(sessionId, id, frameId));
  const f = fakeCdp({ answer: (method, params, sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Browser.cancelDownload") setTimeout(() => emit({ method: "Browser.downloadProgress", params: { guid: params.guid, state: "canceled" } }), 0);
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: `st-${params.requestId}` };
    if (method === "IO.read") return { data: PDF_B64, base64Encoded: true, eof: true };
    if (method === "Runtime.runIfWaitingForDebugger" && sid) { ran.add(sid); atRun.get(sid)?.(emit); waiting.get(sid)?.(); }
    if (method === "Fetch.enable" && sid?.startsWith("P")) {
      return new Promise((resolve, reject) => {
        const answer = () => setTimeout(() => { order.push(`answer ${sid}`); if (sid === "P3") reject(new Error("'Fetch.enable' wasn't found")); else resolve({}); }, 20);
        if (ran.has(sid)) answer(); else waiting.set(sid, answer);
      });
    }
    return undefined;
  } });
  const t = { names: ["Save to PDF"], where: "menu" } as const;
  const base = tempDir("tjobs-li-unchecked-");
  let n = 0;
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, String(n++)); mkdirSync(d); return d; } });
  let notHeld = 0;
  const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l), notHeld: () => { notHeld++; } });
  // A tab whose Fetch fails has no hold: Chrome's download there did not pass it (C13, download_not_held).
  atPress = (emit) => {
    popup(emit, "P3", "T3");
    emit(begin("g1", "T3"));
  };
  assert.deepEqual(await tab.clickForFile(t, { waitMs: 300, maxBytes: LIMITS.result_bytes }), { code: "download_not_held" });
  assert.equal(notHeld, 1);
  const at = (method: string, sid: string) => f.sent.findIndex((x) => x.method === method && x.sessionId === sid);
  assert.ok(at("Fetch.enable", "P3") >= 0 && at("Fetch.enable", "P3") < at("Runtime.runIfWaitingForDebugger", "P3"), "its Fetch before its run, which goes before the Fetch's answer");
  // The capture ended at Chrome's download; the Fetch's failed answer comes 20 ms after the tab's run.
  for (const end = Date.now() + 2_000; !f.sent.some((x) => x.method === "Target.closeTarget" && x.params.targetId === "T3") && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
  assert.ok(f.sent.some((x) => x.method === "Target.closeTarget" && x.params.targetId === "T3"), "the tab whose Fetch failed closes at once");
  const line = (c: string) => `the capture does not take a download (${c}); it fails at the hold`;
  assert.deepEqual(lines, ["Chrome started a download that did not pass the job's hold; it is cancelled"]);
  assert.deepEqual(f.cancels(), ["g1"]);
  await tab.close();
  lines.length = 0;
  const tab2 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  firstAtRun("P4", "q4", "T4");
  atPress = (emit) => {
    popup(emit, "P4", "T4");
    setTimeout(() => fileFrom(emit, "g3", "T4", "P4"), 60);
  };
  const got = await tab2.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
  assert.ok(at("Fetch.enable", "P4") < at("Runtime.runIfWaitingForDebugger", "P4"), "its Fetch before its run");
  assert.ok(f.sent.some((x) => x.method === "Fetch.continueRequest" && x.sessionId === "P4" && x.params.requestId === "q4"), "the job's Fetch let the tab's first request go");
  assert.deepEqual(lines, [] as string[]);
  assert.deepEqual(order.filter((x) => x.endsWith(" P4")), ["paused P4", "answer P4"], "the held first request before the Fetch's answer");
  await tab2.close();
  const tab3 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  atPress = (emit) => {
    popup(emit, "P5", "T5");
    emit({ method: "Page.frameAttached", sessionId: "P5", params: { frameId: "F5", parentFrameId: "T5" } });
    setTimeout(() => {
      emit(paused("P5", "q5", "T5", { status: 200 }));
      emit(paused("P5", "q5e", "T5", { error: "Failed" }));
      emit(paused("P5", "q6", "F5"));
      emit(held("P5", "g4", "T5"));
      setTimeout(() => {
        emit(paused("P5", "q7", "T5"));
        fileFrom(emit, "g5", "T5", "P5");
      }, 30);
    }, 60);
  };
  const got3 = await tab3.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got3 && got3.file.equals(PDF), JSON.stringify(got3));
  assert.ok(at("Runtime.runIfWaitingForDebugger", "P5") >= 0, "the tab ran");
  assert.deepEqual(lines, [line("unchecked")]);
  const fails = () => f.sent.filter((x) => x.method === "Fetch.failRequest" && x.params.errorReason === "Aborted").map((x) => x.params.requestId);
  assert.deepEqual(fails(), ["g3", "g4", "g5"], "the taken ones fail after their read, the unchecked one at once");
  await tab3.close();
  lines.length = 0;
  const tab4 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  firstAtRun("P6", "q8", "T6", 40);
  atPress = (emit) => {
    popup(emit, "P6", "T6");
    setTimeout(() => fileFrom(emit, "g6", "T6", "P6"), 70);
  };
  const got4 = await tab4.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got4 && got4.file.equals(PDF), JSON.stringify(got4));
  assert.deepEqual(order.filter((x) => x.endsWith(" P6")), ["answer P6", "paused P6"], "the held first request after the Fetch's answer");
  assert.deepEqual(lines, [] as string[]);
  await tab4.close();
  const tab5 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  atPress = (emit) => {
    popup(emit, "P7", "T7");
    setTimeout(() => {
      emit(paused("P7", "q9", "T7", { after: "q-gone" }));
      emit(held("P7", "g7", "T7"));
    }, 60);
  };
  assert.deepEqual(await tab5.clickForFile(t, { waitMs: 300, maxBytes: LIMITS.result_bytes }), { code: "download_timeout" });
  assert.ok(f.sent.some((x) => x.method === "Fetch.continueRequest" && x.sessionId === "P7" && x.params.requestId === "q9"), "the job let the hop on the list go");
  assert.deepEqual(lines, [line("unchecked")], "a redirect hop of a request that the job never saw does not count");
  await tab5.close();
  lines.length = 0;
  const tab6 = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  firstAtRun("P8", "q10", "T8");
  atPress = (emit) => {
    popup(emit, "P8", "T8");
    setTimeout(() => {
      emit(paused("P8", "q11", "T8", { after: "q10" }));
      emit(paused("P8", "q12", "T8", { after: "q11" }));
      fileFrom(emit, "g8", "T8", "P8");
    }, 60);
  };
  const got6 = await tab6.clickForFile(t, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got6 && got6.file.equals(PDF), JSON.stringify(got6));
  assert.deepEqual(lines, [] as string[]);
  assert.deepEqual(f.cancels(), ["g1"], "no other download of Chrome");
  assert.deepEqual(fails(), ["g3", "g4", "g5", "g6", "g7", "g8"]);
  assert.equal(notHeld, 1);
  await tab6.close();
  rmSync(base, { recursive: true, force: true });
});

test("a frame in a process of its own (an iframe target of the job's auto-attach on its tab and on each opened tab): Page.enable and its own frames' auto-attach before its run; a frame of the job's tab runs at once outside a capture and gets its Fetch at the capture's start, off at its end; during a capture, and in an opened tab, a frame runs only after its Fetch answers, never when it fails, and the capture refuses its download (unchecked); its off-list request fails and the capture goes on; a frame in its process counts as the job's", async () => {
  const lines: string[] = [];
  let atPress: (emit: (m: CdpEvent) => void) => void = () => {};
  const held = (sessionId: string, requestId: string, frameId: string): CdpEvent => ({ method: "Fetch.requestPaused", sessionId,
    params: { requestId, frameId, request: { url: `http://${SITE}/f.pdf` }, responseStatusCode: 200, responseHeaders: [{ name: "Content-Disposition", value: "attachment" }] } });
  const frame = (parent: string, sessionId: string, targetId: string): CdpEvent => ({ method: "Target.attachedToTarget", sessionId: parent, params: { sessionId, waitingForDebugger: true, targetInfo: { targetId, type: "iframe" } } });
  const f = fakeCdp({ answer: (method, params, sid, emit) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mousePressed") atPress(emit);
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Browser.cancelDownload") setTimeout(() => emit({ method: "Browser.downloadProgress", params: { guid: params.guid, state: "canceled" } }), 0);
    if (method === "Fetch.enable" && sid === "C8") return Promise.reject(new Error("'Fetch.enable' wasn't found"));
    if (method === "Fetch.takeResponseBodyAsStream") return { stream: "st" };
    if (method === "IO.read") return { data: PDF_B64, base64Encoded: true, eof: true };
    return undefined;
  } });
  const base = tempDir("tjobs-li-frames-");
  const tab = await cdpPages(f.cdp, { sites: [SITE], folder: () => base }).open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
  const tick = () => new Promise((r) => setTimeout(r, 20));
  const on = (method: string, sid: string) => f.sent.filter((x) => x.method === method && x.sessionId === sid);
  const at = (method: string, sid: string) => f.sent.findIndex((x) => x.method === method && x.sessionId === sid);
  f.emit(frame("S1", "C5", "F5"));
  await tick();
  assert.deepEqual(on("Target.setAutoAttach", "S1").map((x) => x.params), [{ autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] }]);
  assert.ok(at("Page.enable", "C5") >= 0 && at("Target.setAutoAttach", "C5") >= 0 && at("Target.setAutoAttach", "C5") < at("Runtime.runIfWaitingForDebugger", "C5"), "C5: set up, then its run");
  const enables = (sid: string) => on("Fetch.enable", sid).map((x) => x.params.patterns.length);
  assert.deepEqual(enables("C5"), [1], "C5: outside a capture only the response hold (C13)");
  assert.ok(at("Fetch.enable", "C5") < at("Runtime.runIfWaitingForDebugger", "C5"), "C5: its hold before its run");
  atPress = (emit) => {
    const paused: CdpEvent = { method: "Fetch.requestPaused", sessionId: "C5", params: { requestId: "r5", frameId: "F5", request: { url: `http://${OFF}/x` } } };
    emit(paused);
    emit(frame("S1", "C6", "F6"));
    emit(frame("S1", "C8", "F8"));
    emit({ method: "Target.targetCreated", params: { targetInfo: { targetId: "T3", type: "page", openerId: "T1" } } });
    emit({ method: "Target.attachedToTarget", params: { sessionId: "P3", waitingForDebugger: true, targetInfo: { targetId: "T3", type: "page", openerId: "T1" } } });
    emit(frame("P3", "C9", "F9"));
    emit({ method: "Page.frameAttached", sessionId: "C6", params: { frameId: "F7", parentFrameId: "F6" } });
    setTimeout(() => {
      emit(held("S1", "d8", "F8"));
      emit(held("C6", "d7", "F7"));
    }, 20);
  };
  const got = await tab.clickForFile({ names: ["Save to PDF"], where: "menu" }, { waitMs: 2_000, maxBytes: LIMITS.result_bytes });
  assert.ok("file" in got && got.file.equals(PDF), JSON.stringify(got));
  const capAt = (sid: string) => f.sent.findIndex((x) => x.method === "Fetch.enable" && x.sessionId === sid && x.params.patterns.length === 2);
  assert.ok(capAt("S1") < capAt("C5") && capAt("C5") < at("Input.dispatchMouseEvent", "S1"), "C5: its Fetch of the capture at the capture's start, before the press");
  for (const s of ["C6", "C9"]) {
    assert.ok(at("Target.setAutoAttach", s) >= 0 && at("Fetch.enable", s) >= 0 && at("Fetch.enable", s) < at("Runtime.runIfWaitingForDebugger", s), `${s}: its Fetch before its run`);
  }
  assert.ok(at("Fetch.enable", "C8") >= 0 && at("Runtime.runIfWaitingForDebugger", "C8") === -1, "C8: its Fetch failed, so it never runs");
  assert.ok(!f.sent.some((x) => x.method === "Target.detachFromTarget" && (x.sessionId === "C8" || x.params.sessionId === "C8")), "C8: no detach, which would let it run");
  assert.deepEqual(on("Fetch.failRequest", "C5").map((x) => x.params.requestId), ["r5"], "a frame's off-list request fails, and the capture goes on");
  assert.deepEqual(lines, ["the capture does not take a download (unchecked); it fails at the hold"]);
  assert.deepEqual(f.cancels(), [], "Chrome began no download");
  assert.deepEqual(f.sent.filter((x) => x.method === "Fetch.failRequest" && x.params.errorReason === "Aborted").map((x) => x.params.requestId).sort(), ["d7", "d8"]);
  for (const s of ["C5", "C6"]) assert.deepEqual(enables(s).slice(-2), [2, 1], `${s}: back to the response hold at the capture's end`);
  assert.deepEqual(enables("C9"), [2], "an opened tab's frame keeps its Fetch");
  assert.equal(at("Fetch.disable", "C5"), -1, "no Fetch.disable: the hold stays");
  await tab.close();
  rmSync(base, { recursive: true, force: true });
});

test("a capture fails closed, before its press, when a frame of the job's tab that runs in a process of its own gets no Fetch at the capture's start (its own frames' auto-attach failed, or its Fetch.enable fails): the error names no URL; a frame that does not run yet stops no capture", async () => {
  const frame = (sessionId: string, targetId: string, waitingForDebugger = true): CdpEvent => ({ method: "Target.attachedToTarget", sessionId: "S1", params: { sessionId, waitingForDebugger, targetInfo: { targetId, type: "iframe" } } });
  let lateAnswer: (() => void) | null = null;
  const f = fakeCdp({ answer: (method, params, sid) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 5, y: 5 } } };
    if (method === "Target.getTargets") return { targetInfos: [] };
    if (method === "Target.setAutoAttach" && sid === "C1") return Promise.reject(new Error("made-up failure"));
    if (method === "Fetch.enable" && sid === "C2") return Promise.reject(new Error("made-up failure"));
    if (method === "Target.setAutoAttach" && sid === "C3") return new Promise((res) => { lateAnswer = () => res({}); });
    return undefined;
  } });
  const base = tempDir("tjobs-li-frames-closed-");
  let n = 0;
  const pages = cdpPages(f.cdp, { sites: [SITE], folder: () => { const d = join(base, String(n++)); mkdirSync(d); return d; } });
  const t = { names: ["Save to PDF"], where: "menu" } as const;
  const presses = () => f.sent.filter((x) => x.method === "Input.dispatchMouseEvent" && x.params.type === "mousePressed").length;
  for (const [child, why] of [["C1", "its own frames' auto-attach failed"], ["C2", "its Fetch.enable fails"]] as const) {
    const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
    f.emit(frame(child, `F-${child}`));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(f.sent.some((x) => x.method === "Runtime.runIfWaitingForDebugger" && x.sessionId === child), `${child}: it runs outside a capture`);
    const before = presses();
    await assert.rejects(tab.clickForFile(t, { waitMs: 500, maxBytes: LIMITS.result_bytes }), (e: Error) => e instanceof PageError && e.message === "a frame of the job's tab has no request check" && !/https?:|localhost/.test(e.message), `${child}: ${why}`);
    assert.equal(presses(), before, `${child}: no press`);
    await tab.close();
  }
  const tab = await pages.open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
  f.emit(frame("C3", "F-C3"));
  await new Promise((r) => setTimeout(r, 20));
  const before = presses();
  const got = tab.clickForFile(t, { waitMs: 300, maxBytes: LIMITS.result_bytes });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(presses(), before + 1, "a frame that does not run yet stops no capture");
  lateAnswer!();
  assert.deepEqual(await got, { code: "download_timeout" });
  const at = (method: string) => f.sent.findIndex((x) => x.method === method && x.sessionId === "C3");
  assert.ok(at("Fetch.enable") >= 0 && at("Fetch.enable") < at("Runtime.runIfWaitingForDebugger"), "C3: its Fetch before its run, in the capture");
  await tab.close();
  rmSync(base, { recursive: true, force: true });
});

test("a download with no network response at the hold (a data: URL) did not pass the hold: Chrome's download is cancelled at once, and the job ends download_not_held with no pause (C13)", needsChromium, async () => {
  const begun: { guid: string; url: string }[] = [];
  const off = cdp.listen((m) => { if (m.method === "Browser.downloadWillBegin") begun.push(m.params); });
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 3_000 } });
  try {
    const before = cdp.calls.length;
    const r = await w.run("example-data");
    assert.deepEqual([r.state, r.code], ["failed", "download_not_held"], w.logs.join("\n"));
    const data = begun.find((b) => b.url.startsWith("data:"));
    assert.ok(data, "the data: URL's download began");
    const calls = cdp.calls.slice(before);
    const cancel = calls.findIndex((c) => c.method === "Browser.cancelDownload" && c.params.guid === data.guid);
    const capture = calls.findIndex((c) => c.method === "Fetch.enable" && c.params?.patterns?.length === 2);
    assert.ok(cancel >= 0 && cancel < calls.findIndex((c, i) => i > capture && RESPONSE_HOLD(c)), "cancelled before the capture's end");
    assert.ok(w.logs.some((l) => l.endsWith("Chrome started a download that did not pass the job's hold; it is cancelled")), w.logs.join("\n"));
    assert.deepEqual(w.events, [], "no pause");
  } finally { off(); w.close(); }
});

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

test("the capture takes the file of a tab that the job's tab opened after the press (window.open; Chrome closes that tab at the download's start) and of a new frame of the job's tab; a popup off the list gets no request (the opened tab's Fetch), and the tab's folder (Chrome's folder outside the model) holds no file of it before the close", needsChromium, async () => {
  const base = tempDir("tjobs-li-popup-"), dirs: string[] = [], before: string[][] = [];
  const folder = () => { const d = join(base, String(dirs.length)); mkdirSync(d); dirs.push(d); return d; };
  const tabs = (): JobPages => {
    const inner = cdpPages(cdp, { sites: [SITE], folder });
    return { open: async (url, o) => {
      const t = await inner.open(url, o), d = dirs.at(-1)!;
      return { ...t, close: async () => { before.push(readdirSync(d)); await t.close(); } };
    } };
  };
  const seen = fx.seen.length;
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 4_000 }, tabs });
  try {
    for (const [handle, state, code] of [["example-popup", "done", null], ["example-frame", "done", null], ["example-popup-off", "failed", "download_timeout"]] as const) {
      const at = cdp.calls.length;
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], [state, code, state === "done" ? sha(PDF) : null], `${handle}: ${w.logs.join("\n")}`);
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the job's tab and the tab that it opened are closed`);
      assert.ok(cdp.calls.slice(at).some((c) => c.method === "Target.setAutoAttach" && c.params.autoAttach === false), `${handle}: the auto-attach ends with the tab`);
    }
    assert.deepEqual(before.map((l) => l.length), [1, 1, 0], "before each close: the job's file, the job's file, and nothing of the popup off the list");
    assert.ok(!fx.seen.slice(seen).some((x) => x.startsWith(`${OFF}/`)), `the host off the list got no request: ${fx.seen.slice(seen).join(" ")}`);
    assert.deepEqual(w.logs.filter((l) => l.includes("the capture does not take a download")), [], "no download of the popup off the list began");
    assert.ok(dirs.length === 3 && dirs.every((d) => !existsSync(d)), "each tab's folder goes at its close");
  } finally { w.close(); rmSync(base, { recursive: true, force: true }); }
});

test("a frame in a process of its own (another site on the list): the capture takes its file after the frame's own navigation, and an off-list hop of that navigation fails at the frame's own Fetch, so that host gets no request", needsChromium, async () => {
  const frames: string[] = [];
  const off = cdp.listen((m) => { if (m.method === "Target.attachedToTarget" && m.params?.targetInfo?.type === "iframe") frames.push(String(m.params.targetInfo.targetId)); });
  const seen = fx.seen.length;
  const w = await engineOn(cdp, fx.port, { waits: { downloadMs: 4_000 }, tabs: () => cdpPages(cdp, { sites: [SITE, XSITE] }) });
  try {
    for (const [handle, state, code] of [["example-xframe-ok", "done", null], ["example-xframe-off", "failed", "download_timeout"]] as const) {
      const r = await w.run(handle);
      assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], [state, code, state === "done" ? sha(PDF) : null], `${handle}: ${w.logs.join("\n")}`);
      assert.deepEqual(await pageTabs(cdp), [], `${handle}: the job's tab is closed`);
    }
    assert.equal(new Set(frames).size, 2, "each frame ran in a process of its own (an iframe target of the job's auto-attach)");
    assert.ok(fx.seen.slice(seen).includes(`${XSITE}/xframe/off-hop`), "the frame's own navigation went");
    assert.ok(!fx.seen.slice(seen).some((x) => x.startsWith(`${OFF}/`)), `the host off the list got no request: ${fx.seen.slice(seen).join(" ")}`);
    assert.deepEqual(w.logs.filter((l) => l.includes("the capture does not take a download")), [], w.logs.join("\n"));
  } finally { off(); w.close(); }
});

test("a move to the press point whose answer never comes (a window that draws no frame holds it): the press goes after MOVE_ANSWER_MS at that point, and the move's late error after the tab's close throws nowhere", async () => {
  let fail!: (e: Error) => void;
  const held = new Promise<never>((_, reject) => { fail = reject; });
  const f = fakeCdp({ answer: (method, params) => {
    if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
    if (method === "Runtime.evaluate") return { result: { value: { x: 40, y: 50 } } };
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") return held;
    return undefined;
  } });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => { unhandled.push(e); };
  process.on("unhandledRejection", onUnhandled);
  try {
    const tab = await cdpPages(f.cdp, { sites: [SITE] }).open(`http://${SITE}/in/example-ok`, { signal: new AbortController().signal });
    const t0 = Date.now();
    const r = await Promise.race([tab.click(MORE), new Promise((res) => setTimeout(() => res("the press still waits"), MOVE_ANSWER_MS + 3_000))]);
    const took = Date.now() - t0;
    assert.equal(r, null, "the press went");
    // setTimeout counts from libuv's cached loop time, which on a loaded box is older than t0: the timer can fire before
    // t0 + MOVE_ANSWER_MS by Date.now() (a full suite measured 1499 ms).
    assert.ok(took >= MOVE_ANSWER_MS - 100 && took < MOVE_ANSWER_MS + 1_500, `at the bound (${took} ms)`);
    assert.deepEqual(f.sent.filter((c) => c.method === "Input.dispatchMouseEvent").map((c) => [c.params.type, c.params.x, c.params.y]),
      [["mouseMoved", 40, 50], ["mousePressed", 40, 50], ["mouseReleased", 40, 50]], "the press and the release at the move's point");
    await tab.close();
    fail(new Error("the tab is gone"));
    await new Promise((res) => setTimeout(res, 50));
    assert.deepEqual(unhandled, [], "the late error throws nowhere");
  } finally { process.off("unhandledRejection", onUnhandled); }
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

/**
 * C10's ops that a job's tab needs, on a real Chromium; `rootLagMs` delays Chrome's browser-level download events. With
 * `popups`, the receiver's eager attach and hold of a popup (C10, each tab's scope): Chrome's own auto-attach holds each
 * new tab; a tab that a tab of the fake opened comes attached and held, with its opener's scope (bridge.tabScope before
 * its tabs.onCreated), until bridge.release; every other new tab runs and is left at once. With `cancelLate`,
 * downloads.cancel reaches Chrome only after Chrome completed the item (at most 5 s): a small file that Chrome finishes
 * before the cancel.
 */
/** The receiver's channel main of a job window on the real Chrome: C4's job_cookies and job_end. */
type RealJobWindow = { cookies(tab: number, domain: string): Promise<number>; end(): Promise<number> };

async function backByRealChrome(h: { fake: FakeReceiver }, cdp: JobCdp, folder: string, o: { rootLagMs?: number; popups?: boolean; cancelLate?: boolean } = {}): Promise<RealJobWindow> {
  const tabOf = new Map<string, number>(), targetOf = new Map<number, string>(), sessionOf = new Map<number, string>(), bySession = new Map<string, number>();
  const childOf = new Map<string, number>();
  const scopeOf = new Map<number, string>();
  /** C10's job window: a browser context of its own, off the record as an incognito window's (Chrome's own private context). */
  const jobTabs = new Set<number>();
  let jobContext: string | null = null;
  const items = new Map<string, any>();
  let next = 100, item = 1;
  const idOf = (targetId: string) => { let id = tabOf.get(targetId); if (id === undefined) { tabOf.set(targetId, (id = next++)); targetOf.set(id, targetId); } return id; };
  const tab = (id: number, url = "", active = true) => ({ id, windowId: 1, index: 0, active, url, title: "", status: "complete", ...(jobTabs.has(id) ? { incognito: true } : {}) });
  const itemOf = (p: { guid: string; url: string }, tabId?: number) => {
    let it = items.get(p.guid);
    if (it) return it;
    it = { id: item++, url: p.url, finalUrl: p.url, state: "in_progress", danger: "safe", startTime: new Date().toISOString(), filename: "",
      // While the job's private context is there, each download is the job's (the root's event names no tab).
      incognito: jobContext !== null || (tabId !== undefined && jobTabs.has(tabId)) };
    items.set(p.guid, it);
    h.fake.downloads.push(it);
    return it;
  };
  const downloadEvent = (m: CdpEvent) => {
    if (m.method === "Browser.downloadWillBegin") h.fake.emit("downloads.onCreated", { item: itemOf(m.params) });
    if (m.method === "Browser.downloadProgress" && items.has(m.params.guid) && m.params.state === "inProgress") {
      const it = items.get(m.params.guid);
      it.bytesReceived = m.params.receivedBytes; it.totalBytes = m.params.totalBytes;
    }
    if (m.method === "Browser.downloadProgress" && items.has(m.params.guid) && m.params.state !== "inProgress") {
      const it = items.get(m.params.guid);
      it.state = m.params.state === "completed" ? "complete" : "interrupted";
      if (it.state === "complete") it.filename = join(folder, m.params.guid);
      h.fake.emit("downloads.onChanged", { delta: { id: it.id, state: { current: it.state } } });
    }
  };
  cdp.listen((m) => {
    // Chrome reports each attach (also the fake's own debugger.attach); only a new tab waits for its run.
    if (o.popups && m.method === "Target.attachedToTarget" && m.sessionId === undefined && m.params.waitingForDebugger) {
      const { sessionId: sid, targetInfo: info } = m.params;
      const opener = typeof info?.openerId === "string" ? tabOf.get(info.openerId) : undefined;
      if (opener === undefined) {
        void cdp.send("Runtime.runIfWaitingForDebugger", {}, sid).catch(() => {});
        void cdp.send("Target.detachFromTarget", { sessionId: sid }).catch(() => {});
        return;
      }
      const id = idOf(info.targetId), scope = scopeOf.get(opener);
      if (jobTabs.has(opener)) jobTabs.add(id);
      sessionOf.set(id, sid); bySession.set(sid, id);
      if (scope) { scopeOf.set(id, scope); h.fake.emit("bridge.tabScope", { tabId: id, scope }); }
      h.fake.emit("tabs.onCreated", { tab: tab(id, "", false), attached: true, held: true });
      return;
    }
    if (m.sessionId !== undefined) {
      // Chrome lists a download's item before it sends the tab's Page.downloadWillBegin, and that event comes before its
      // own Browser.downloadWillBegin (Chromium's download_manager_impl.cc StartDownloadItem, devtools_instrumentation.cc).
      const id = bySession.get(m.sessionId), child = childOf.get(m.sessionId);
      if (m.method === "Page.downloadWillBegin" && typeof m.params?.guid === "string") itemOf(m.params, id ?? child);
      const tabId = id ?? child;
      if (tabId !== undefined && m.method === "Target.attachedToTarget" && typeof m.params?.sessionId === "string") childOf.set(m.params.sessionId, tabId);
      if (id !== undefined) h.fake.emit("debugger.onEvent", { source: { tabId: id }, method: m.method, params: m.params ?? {} });
      else if (child !== undefined) h.fake.emit("debugger.onEvent", { source: { tabId: child, sessionId: m.sessionId }, method: m.method, params: m.params ?? {} });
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
  if (o.popups) await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
  h.fake.op = async ({ op, args }) => {
    switch (op) {
      case "bridge.release": {
        const sid = sessionOf.get(args[0]);
        if (o.popups && sid) await cdp.send("Runtime.runIfWaitingForDebugger", {}, sid).catch(() => {});
        return null;
      }
      case "tabs.create": case "windows.create": {
        const job = op === "windows.create" && args[2] === "job";
        // C10's job background tab (C11, the job page's new windows on the Mac): the job's context, attached and held.
        const background = op === "tabs.create" && jobTabs.has(args[0]?.openerTabId) && jobContext !== null;
        if (background) {
          const { targetId } = await cdp.send("Target.createTarget", { url: args[0].url, background: true, browserContextId: jobContext });
          const id = idOf(targetId);
          if (typeof args[1] === "string") scopeOf.set(id, args[1]);
          jobTabs.add(id);
          const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
          sessionOf.set(id, sessionId); bySession.set(sessionId, id);
          const t = tab(id, args[0].url, false);
          h.fake.emit("tabs.onCreated", { tab: t, attached: true, held: true });
          return t;
        }
        if (job && jobContext === null) {
          jobContext = (await cdp.send("Target.createBrowserContext", {})).browserContextId as string;
          // Chrome's own rule of a private context: a download asks where to save it (C11, a job's download), which headless cancels.
          await cdp.send("Browser.setDownloadBehavior", { behavior: "default", eventsEnabled: true, browserContextId: jobContext });
        }
        const { targetId } = await cdp.send("Target.createTarget", { url: args[0].url, background: true, ...(op === "windows.create" ? { newWindow: true } : {}), ...(job ? { browserContextId: jobContext } : {}) });
        if (typeof args[1] === "string") scopeOf.set(idOf(targetId), args[1]);
        if (job) jobTabs.add(idOf(targetId));
        const t = tab(idOf(targetId), args[0].url, false);
        h.fake.emit("tabs.onCreated", { tab: t, attached: false, held: false });
        return op === "tabs.create" ? t : { id: 1, state: "normal", focused: false, ...(job ? { incognito: true } : {}), tabs: [t] };
      }
      case "tabs.get": { const info = (await cdp.send("Target.getTargetInfo", { targetId: targetOf.get(args[0]) })).targetInfo; return tab(args[0], info.url); }
      case "tabs.update": return tab(args[0]);
      case "windows.get": return { id: args[0], left: 0, top: 0, width: 1280, height: 900, state: "normal", type: "normal", focused: false };
      case "tabs.remove": jobTabs.delete(args[0]); await cdp.send("Target.closeTarget", { targetId: targetOf.get(args[0]) }); return null;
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
        const [guid, it] = [...items].find(([, x]) => x.id === args[0]) ?? [];
        if (o.cancelLate && it) for (const end = Date.now() + 5_000; it.state !== "complete" && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
        // A download of the job's private context is that context's: CDP's cancel names it (chrome.downloads' takes both).
        if (guid) await cdp.send("Browser.cancelDownload", { guid, ...(it.incognito && jobContext !== null ? { browserContextId: jobContext } : {}) }).catch(() => {});
        return null;
      }
    }
    return undefined;
  };
  return {
    // C4's job_cookies: the default context's cookies of the domain and its subdomains, written into the job's context.
    cookies: async (_tab, domain) => {
      if (jobContext === null) throw new Error("not a job tab");
      const all = ((await cdp.send("Storage.getCookies", {})).cookies ?? []) as any[];
      const mine = all.filter((c) => { const d = String(c.domain).replace(/^\./, ""); return d === domain || d.endsWith(`.${domain}`); });
      if (mine.length) await cdp.send("Storage.setCookies", { browserContextId: jobContext, cookies: mine.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, ...(c.sameSite ? { sameSite: c.sameSite } : {}), ...(c.expires > 0 ? { expires: c.expires } : {}) })) });
      return mine.length;
    },
    // C4's job_end: the private context goes with its last window, its cookies, storage, cache and download items.
    end: async () => {
      const n = jobTabs.size;
      // job_end's download guard: each download of the private context that is still in progress is cancelled first.
      for (const [guid, it] of items) if (it.incognito && it.state === "in_progress" && jobContext !== null) await cdp.send("Browser.cancelDownload", { guid, browserContextId: jobContext }).catch(() => {});
      if (jobContext !== null) await cdp.send("Target.disposeBrowserContext", { browserContextId: jobContext }).catch(() => {});
      jobContext = null;
      jobTabs.clear();
      return n;
    },
  };
}

const SCOPE = `jobs/${LI}`;

/** The service's job windows (src/service/jobs/tabs.ts) on `model`, as the engine runs them, with the real Chrome's job window. */
function windowTabs(model: () => Model | null, scopes: ConstructorParameters<typeof ServiceJobWindows>[0]["scopes"], sites: readonly string[], back: RealJobWindow, mac = false): (scope: string, job: string) => JobPages {
  const lock = new WindowLock();
  const w = new ServiceJobWindows({ scopes, model, lock: () => lock, link: () => ({ job: async () => ({ closed: await back.end() }), afterImport: async () => {} }), log: () => {} });
  return (scope, job) => {
    const p = w.pages(scope, sites, job);
    return {
      ...p,
      // A profile's model comes with its Chrome: the job window's part goes to the model of the window's open.
      window: (o) => {
        model()?.setJobWindow({ sites: (s) => (s === scope ? [...sites] : null), cookies: (tab, domain) => back.cookies(tab, domain), minimized: mac, opened: (s) => w.windowOpened(s) });
        return p.window!(o);
      },
    };
  };
}

/** A local scope of the same list, for a connection of the local admission. */
const LOCAL_SCOPE = "jobs-local";

async function throughModel(o: { rootLagMs?: number; popups?: boolean; cancelLate?: boolean; keptDownloadMs?: number; mac?: boolean }, fn: (x: { h: Harness; w: Awaited<ReturnType<typeof engineOn>>; folder: string; real: JobCdp; back: RealJobWindow }) => Promise<void>): Promise<void> {
  const dir = tempDir("tjobs-li-model-");
  const folder = join(dir, "chrome-downloads");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  let c: Launched | null = null, made: Harness | null = null;
  try {
    c = await chrome(join(dir, "profile"));
    const real = recorded(c.cdp);
    real.listen((m) => { const u = begun(m); if (u !== null) fx.began(u); });
    const h = made = await harness({ windowPerPage: false, remoteScopes: true } as never);
    if (o.keptDownloadMs) (h.relay.model as any).keptDownloadMs = o.keptDownloadMs;
    const back = await backByRealChrome(h, real, folder, o);
    await h.ready({ t: "allowlist", lists: { jobs_linkedin_profile_pdf: [SITE, FILES, XSITE] }, scopes: { [SCOPE]: "jobs_linkedin_profile_pdf", [LOCAL_SCOPE]: "jobs_linkedin_profile_pdf" }, default: null });
    h.relay.model.setChromeDownloads(new ChromeDownloads(folder));
    assert.equal(h.relay.model.stageOn, true, "the input stage is on");
    const w = await engineOn(real, fx.port, { waits: { downloadMs: 4_000 }, tabs: windowTabs(() => h.relay.model, { jobStarts: async () => {}, jobEnds: () => {} }, [SITE, FILES, XSITE], back, o.mac === true) });
    try { await fn({ h, w, folder, real, back }); } finally { w.close(); }
  } finally {
    try { await made?.close(); } finally { await c?.close(); rmSync(dir, { recursive: true, force: true }); }
  }
}

async function copiesLeft(folder: string): Promise<string[]> {
  for (const end = Date.now() + 5_000; readdirSync(folder).length && Date.now() < end;) await new Promise((res) => setTimeout(res, 100));
  return readdirSync(folder);
}

test("a job end to end through the model on a real Chromium: the job's scope, the isolated world, the input stage's presses, Fetch through the merge guard, the download emulation, and the removal of Chrome's own copy (the remote admission); the guard passes each hop of the file to the job and its answer to Chrome; a refused, unfinished or other download of the tab leaves no copy either", needsChromium, () => throughModel({}, async ({ h, w, folder }) => {
  const seen = fx.seen.length;
  const r = await w.run("example-ok");
  assert.deepEqual([r.state, r.code, r.result?.bytes, r.result?.sha256], ["done", null, PDF.length, createHash("sha256").update(PDF).digest("hex")], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
  const sent = (method: string) => h.fake.sent("debugger.sendCommand", method);
  assert.ok(sent("Page.createIsolatedWorld").some((q) => q.args[2]?.worldName === "agent-browser-job"), "the job's isolated world");
  assert.ok(sent("Input.dispatchMouseEvent").filter((q) => q.args[2]?.type === "mousePressed").length >= 2, "the presses reach Chrome");
  assert.ok(sent("Fetch.enable").length >= 1, "the capture's Fetch through the model");
  assert.ok(sent("Fetch.continueRequest").length >= 1, "the guard gave the job the paused request, and the job's answer reached Chrome");
  assert.deepEqual(h.fake.sent("windows.create").map((q) => q.args.slice(1)), [[SCOPE, "job"]], "one job window, in the job's scope");
  assert.equal(h.fake.sent("tabs.create").length, 0, "no tab of the default context");
  assert.ok(sent("Fetch.takeResponseBodyAsStream").length === 1 && sent("IO.read").length >= 1 && sent("IO.close").length === 1, "the job read its file at its hold through the model");
  assert.deepEqual(h.fake.downloads, [], "Chrome made no download: no item, no Save panel (C13)");
  assert.deepEqual(readdirSync(folder), [], "no copy of Chrome's");
  // Each redirect hop of the file through the merge guard: one on the list goes on, one off it fails there.
  const hop = await w.run("example-hop");
  assert.deepEqual([hop.state, hop.result?.bytes], ["done", PDF.length], w.logs.join("\n"));
  const failed = sent("Fetch.failRequest").length;
  const offList = await w.run("example-off");
  assert.deepEqual([offList.state, offList.code], ["failed", "download_timeout"], w.logs.join("\n"));
  assert.ok(sent("Fetch.failRequest").length > failed, "the job's refusal of the hop reached Chrome through the model");
  assert.ok(!fx.seen.slice(seen).some((x) => x.startsWith(`${OFF}/`)), "the host off the list got no request");
  const cancels = h.fake.sent("downloads.cancel").length;
  for (const [handle, code] of [["example-big", "file_too_large"], ["example-slow", "download_timeout"], ["example-extra", null], ["example-data", "download_not_held"]] as const) {
    const x = await w.run(handle);
    assert.deepEqual([x.state, x.code], [code === null ? "done" : "failed", code], `${handle}: ${w.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays`);
  }
  assert.deepEqual((h.fake.downloads as { url: string }[]).map((x) => x.url.slice(0, 5)), ["data:"], "Chrome's only download is the data: URL's, which no hold can see");
  assert.ok(h.fake.sent("downloads.cancel").length > cancels, "the job's cancel of it reached Chrome's item through the model");
}));

test("Chrome's own download events late at the receiver (a loaded box): the job's cancel of a download that did not pass the hold (a data: URL) still takes Chrome's item, which Chrome lists before the tab's event; the held file of a frame's stream needs no event of Chrome; and no copy of Chrome's stays", needsChromium, () => throughModel({ rootLagMs: 200 }, async ({ h, w, folder }) => {
  for (const [handle, code] of [["example-data", "download_not_held"], ["example-extra", null]] as const) {
    const x = await w.run(handle);
    assert.deepEqual([x.state, x.code], [code === null ? "done" : "failed", code], `${handle}: ${w.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays\n${h.logs.join("\n")}`);
  }
  assert.deepEqual(h.logs.filter((l) => l.includes("cancels no item")), [], "each cancel took Chrome's item");
}));

test("on a Mac, through the model on a real Chromium (C11's page script in the job window): a link with download of the site goes to the relay's background tab, where the job's hold takes its file whatever its type (also text/html with no Content-Disposition); the file of a blob: link (in no document, FileSaver's click, revoked at once), of a data: link and of a link with href # whose click handler sets a blob: URL reaches the job through the queue; each job ends done with the PDF, and Chrome begins no download of any (no item, no copy)", needsChromium, () => throughModel({ mac: true }, async ({ h, w, folder }) => {
  for (const [handle, tabs] of [["example-link", 1], ["example-blob", 0], ["example-data", 0], ["example-hash", 0], ["example-link-html", 1]] as const) {
    const created = h.fake.sent("tabs.create").length;
    const r = await w.run(handle);
    assert.deepEqual([r.state, r.code, r.result?.bytes, r.result?.sha256], ["done", null, PDF.length, createHash("sha256").update(PDF).digest("hex")], `${handle}: ${w.logs.join("\n")}\n${h.logs.join("\n")}`);
    assert.equal(h.fake.sent("tabs.create").length - created, tabs, `${handle}: the relay's background tabs`);
  }
  assert.equal(h.fake.sent("debugger.sendCommand", "Page.addScriptToEvaluateOnNewDocument").filter((q) => q.args[0].sessionId === undefined).length >= 4, true, "the page script on each job tab and on the background tab");
  assert.deepEqual(h.fake.downloads, [], "Chrome made no download: no item, no Save panel (C13)");
  assert.deepEqual(await copiesLeft(folder), [], "no copy of Chrome's");
}));

/** The mouse events that reached Chrome through the fake receiver on a tab's own session, from the `from`-th on: [type, x, y]. */
const mouseSent = (h: Harness, from = 0) => h.fake.sent("debugger.sendCommand", "Input.dispatchMouseEvent").slice(from)
  .filter((q) => q.args[0].sessionId === undefined).map((q) => ({ tab: q.args[0].tabId as number, e: [q.args[2].type, q.args[2].x, q.args[2].y] as [string, number, number] }));
const JOB_TAB_LINE = /^relay: the input stage: tab (\d+) is a job tab on the Mac: its mouse input goes as the job sends it$/;
/** Chrome gets the first move at once, and its answer comes this late, as from a window that draws no frame. */
const MOVE_HELD_MS = 2_500;

/** At the first mousePressed that reaches the fake: when, and what the stage holds of its tab; with `hold`, the first move's answer comes MOVE_HELD_MS late. */
function pressWatch(h: Harness, hold: boolean): { moved?: number; answered?: number; pressed?: number; state?: ReturnType<Model["stageState"]> } {
  const forward = h.fake.op, at: { moved?: number; answered?: number; pressed?: number; state?: ReturnType<Model["stageState"]> } = {};
  let moves = 0;
  h.fake.op = async (req) => {
    if (req.op === "debugger.sendCommand" && req.args[1] === "Input.dispatchMouseEvent" && req.args[0].sessionId === undefined) {
      if (req.args[2]?.type === "mousePressed" && at.pressed === undefined) { at.pressed = Date.now(); at.state = h.relay.model.stageState(req.args[0].tabId); }
      if (hold && req.args[2]?.type === "mouseMoved" && moves++ === 0) {
        at.moved = Date.now();
        const r = await forward(req);
        await new Promise((res) => setTimeout(res, MOVE_HELD_MS));
        at.answered = Date.now();
        return r;
      }
    }
    return forward(req);
  };
  return at;
}

/** The page's own mouse events of /in/example-events, which its click of "Save to PDF" sent from the `from`-th request on. */
async function pageEvents(from: number): Promise<[string, number, number][]> {
  for (const end = Date.now() + 3_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const x = fx.seen.slice(from).find((u) => u.startsWith(`${SITE}/ev/`));
    if (x) return JSON.parse(decodeURIComponent(x.slice(`${SITE}/ev/`.length)));
  }
  throw new Error("the page sent no events");
}

test("on a Mac, through the model on a real Chromium: a job tab's presses go with no stage path, as the job sent them (one move to the press point, the press, the release, in order, also in the page), and a press does not wait for a held move's answer; an agent tab of the same model goes through the stage; on Linux a job tab's presses go through the stage", needsChromium, async () => {
  await throughModel({ mac: true }, async ({ h, w }) => {
    const at = pressWatch(h, true), stops = h.relay.model.stageCounts().inFlightStops ?? 0, seen = fx.seen.length;
    const r = await w.run("example-events");
    assert.deepEqual([r.state, r.code, r.result?.bytes], ["done", null, PDF.length], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
    const lines = h.logs.filter((l) => JOB_TAB_LINE.test(l));
    assert.equal(lines.length, 1, `one line, at the job tab's first input:\n${h.logs.join("\n")}`);
    const job = Number(JOB_TAB_LINE.exec(lines[0])![1]);
    const sent = mouseSent(h);
    assert.deepEqual([...new Set(sent.map((x) => x.tab))], [job], "only the job's tab had input");
    const events = sent.map((x) => x.e);
    assert.deepEqual(events.map((e) => e[0]), ["mouseMoved", "mousePressed", "mouseReleased", "mouseMoved", "mousePressed", "mouseReleased"], "the job's own events, in its order: no path");
    for (const i of [0, 3]) for (const e of events.slice(i + 1, i + 3)) assert.deepEqual(e.slice(1), events[i].slice(1), "the press and the release at the move's point");
    const page = await pageEvents(seen);
    assert.deepEqual(page.map((e) => e[0]), ["mousemove", "mousedown", "mouseup", "mousemove", "mousedown", "mouseup"], `the page's own events: ${JSON.stringify(page)}`);
    page.forEach((e, i) => assert.ok(Math.abs(e[1] - events[i][1]) <= 1 && Math.abs(e[2] - events[i][2]) <= 1, `the page's event at the job's point: ${JSON.stringify([e, events[i]])}`));
    for (const end = Date.now() + MOVE_HELD_MS + 1_000; at.answered === undefined && Date.now() < end;) await new Promise((res) => setTimeout(res, 50));
    assert.ok(at.pressed! - at.moved! >= MOVE_ANSWER_MS && at.pressed! < at.answered!, `the press went at the job's bound, before the move's answer (${at.pressed! - at.moved!} ms; the answer at ${at.answered! - at.moved!} ms)`);
    assert.ok(!at.state?.action && (at.state?.last ?? null) === null, `the stage played nothing in the job's tab: ${JSON.stringify(at.state)}`);
    assert.equal(h.relay.model.stageCounts().inFlightStops ?? 0, stops, "no path stopped");
    // An agent tab of the same model: the stage takes its press.
    const conn = modelConn(h.relay.model, LOCAL_SCOPE, "local"), from = h.fake.sent("debugger.sendCommand", "Input.dispatchMouseEvent").length;
    try {
      const agent = pressWatch(h, false);
      const tab = await cdpPages(conn.cdp, { sites: [SITE] }).open(`http://${SITE}:${fx.port}/in/example-events`, { signal: new AbortController().signal });
      try {
        for (let i = 0; i < 50 && (await tab.read([MORE])).found[0] !== 1; i++) await new Promise((res) => setTimeout(res, 100));
        assert.equal(await tab.click(MORE), null);
      } finally { await tab.close(); }
      const tabs = [...new Set(mouseSent(h, from).map((x) => x.tab))];
      assert.ok(tabs.length === 1 && tabs[0] !== job, `the agent's tab: ${tabs}`);
      assert.equal(agent.state?.action, true, `the stage's action ran the agent's press: ${JSON.stringify(agent.state)}`);
    } finally { await conn.close(); }
    assert.equal(h.logs.filter((l) => JOB_TAB_LINE.test(l)).length, 1, "no line for the agent's tab");
  });
  await throughModel({}, async ({ h, w }) => {
    const at = pressWatch(h, false);
    const r = await w.run("example-events");
    assert.deepEqual([r.state, r.code, r.result?.bytes], ["done", null, PDF.length], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
    assert.deepEqual(h.logs.filter((l) => JOB_TAB_LINE.test(l)), [], "no line on Linux");
    assert.equal(at.state?.action, true, `the stage's action ran the job's press: ${JSON.stringify(at.state)}`);
    const moves = mouseSent(h).filter((x) => x.e[0] === "mouseMoved").length;
    assert.ok(moves > 2, `the stage's path: more moves than the job's two (${moves})`);
  });
});

test("through the model on a real Chromium: a popup that the job's tab opens after the press is held for the job's connection (its opener's scope and owner, the job's auto-attach), and the job takes its file although Chrome closes the popup at the download's start, also through a redirect hop to another host on the list; a new frame's file too; a file on the list only through a host off it (a popup off the list, a frame whose first request is off it, a popup with an off-list middle hop) ends download_timeout, and that host gets no request; no copy of Chrome's stays", needsChromium, () => throughModel({ popups: true }, async ({ h, w, folder, real }) => {
  const seen = fx.seen.length;
  for (const [handle, state, code] of [["example-popup", "done", null], ["example-popup-hop", "done", null], ["example-frame", "done", null], ["example-popup-off", "failed", "download_timeout"],
    ["example-frame-off", "failed", "download_timeout"], ["example-popup-hops", "failed", "download_timeout"]] as const) {
    const r = await w.run(handle);
    assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], [state, code, state === "done" ? sha(PDF) : null], `${handle}: ${w.logs.join("\n")}\n${h.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays\n${h.logs.join("\n")}`);
    assert.deepEqual(await pageTabs(real), [], `${handle}: the job's tab and the tab that it opened are closed`);
  }
  assert.ok(!fx.seen.slice(seen).some((x) => x.startsWith(`${OFF}/`)), `the host off the list got no request: ${fx.seen.slice(seen).join(" ")}`);
  assert.ok(fx.seen.slice(seen).includes(`${SITE}/pdf/via-off`), "the popup's first hop, on the list, went");
  assert.ok(fx.seen.slice(seen).includes(`${FILES}/file/ok.pdf`), "the popup's redirect hop to another host on the list went");
  assert.equal(h.fake.sent("bridge.release").length, 4, "each popup ran after the job's runIfWaitingForDebugger");
  assert.ok(h.fake.sent("debugger.sendCommand", "Fetch.failRequest").length >= 3, "each request off the list failed through the model");
  assert.deepEqual(w.logs.filter((l) => l.includes("the capture does not take a download")), [], w.logs.join("\n"));
  assert.deepEqual(h.logs.filter((l) => l.includes("is not removed")), [], h.logs.join("\n"));
}));

test("through the model on a real Chromium, the bounds of a popup's file at the job's hold: a stream that never ends stops at the download wait, and its request fails then; a body over the job's size limit stops at the part that passes it; Chrome makes no download of either", needsChromium, () => throughModel({ popups: true, keptDownloadMs: 2_500 }, async ({ h, w, folder }) => {
  const sent = (method: string) => h.fake.sent("debugger.sendCommand", method);
  const endless = await w.run("example-popup-endless");
  assert.deepEqual([endless.state, endless.code], ["failed", "download_timeout"], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
  const reads = sent("IO.read").length, fails = sent("Fetch.failRequest").length;
  assert.ok(sent("Fetch.takeResponseBodyAsStream").length === 1 && fails >= 1, "the job read the stream, and failed its request at the wait's end");
  const big = await w.run("example-popup-big");
  assert.deepEqual([big.state, big.code], ["failed", "file_too_large"], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
  const bigReads = sent("IO.read").length - reads;
  assert.ok(bigReads >= 5 && bigReads <= 8, `in parts of at most 1 MiB, cut after the limit and before the end: ${bigReads} reads`);
  assert.ok(sent("Fetch.failRequest").length > fails, "its request failed at the limit");
  assert.deepEqual(h.fake.downloads, [], "Chrome made no download");
  assert.deepEqual(await copiesLeft(folder), [], "no copy of Chrome's");
  assert.equal((h.relay.model as any).downloads.size, 0, "no download in the model");
}));

test("through the model on a real Chromium: a frame in a process of its own (another site on the list) gets the job's auto-attach and Fetch on its own session through the model; the model hears that frame's download on the frame's session, the job takes the file and Chrome's copy goes; an off-list hop of the frame's own navigation fails, and that host gets no request", needsChromium, () => throughModel({}, async ({ h, w, folder }) => {
  const seen = fx.seen.length;
  for (const [handle, state, code] of [["example-xframe-ok", "done", null], ["example-xframe-off", "failed", "download_timeout"]] as const) {
    const r = await w.run(handle);
    assert.deepEqual([r.state, r.code, r.result?.sha256 ?? null], [state, code, state === "done" ? sha(PDF) : null], `${handle}: ${w.logs.join("\n")}\n${h.logs.join("\n")}`);
    assert.deepEqual(await copiesLeft(folder), [], `${handle}: no copy of Chrome's stays\n${h.logs.join("\n")}`);
  }
  const frameCalls = (method: string) => h.fake.sent("debugger.sendCommand", method).filter((q) => typeof q.args[0]?.sessionId === "string");
  assert.ok(frameCalls("Fetch.enable").length >= 2 && frameCalls("Fetch.failRequest").length >= 1, "the frames' Fetch and the refusal of the hop, through the model");
  assert.ok(!fx.seen.slice(seen).some((x) => x.startsWith(`${OFF}/`)), `the host off the list got no request: ${fx.seen.slice(seen).join(" ")}`);
  assert.ok(frameCalls("Fetch.takeResponseBodyAsStream").length === 1, "the job read the frame's file at the hold of the frame's own session");
  assert.deepEqual(h.fake.downloads, [], "Chrome made no download");
  assert.deepEqual(w.logs.filter((l) => l.includes("the capture does not take a download")), [], w.logs.join("\n"));
}));

/** A connection of the model with the admission `admission`, as the job's own (tabs.ts modelCdp) with no service. */
function modelConn(model: Harness["relay"]["model"], scope: string, admission: "local" | "remote"): { cdp: JobCdp; close(): Promise<void> } {
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const listeners = new Set<(m: CdpEvent) => void>();
  let next = 1;
  const conn = model.open(scope, {
    send: (text: string) => {
      const m = JSON.parse(text);
      if (typeof m.id !== "number") { for (const f of [...listeners]) f(m); return; }
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.reject(new Error(String(m.error.message))); else p?.resolve(m.result ?? {});
    },
    close: () => {},
  } as never, null, admission);
  return {
    cdp: {
      send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        const id = next++;
        pending.set(id, { resolve, reject });
        void model.onMessage(conn, { id, method, params, ...(sessionId ? { sessionId } : {}) });
      }),
      listen: (f) => { listeners.add(f); return () => { listeners.delete(f); }; },
    },
    close: () => model.close(conn),
  };
}

test("through the model on a real Chromium: a popup's file that begins before the press fails at the job's hold of that popup, so Chrome makes no file of it (no item, no copy); on a connection of the remote admission and of the local one alike", needsChromium, () => throughModel({ popups: true, cancelLate: true }, async ({ h, folder, back }) => {
  // The job's connection opens its tab in the job window (C11): the model's part of it, and job_end after it.
  h.relay.model.setJobWindow({ sites: (s) => (s === SCOPE ? [SITE, FILES] : null), cookies: (tab, domain) => back.cookies(tab, domain), minimized: false });
  for (const [scope, admission] of [[SCOPE, "remote"], [LOCAL_SCOPE, "local"]] as const) {
    const conn = modelConn(h.relay.model, scope, admission), lines: string[] = [];
    try {
      const fails = h.fake.sent("debugger.sendCommand", "Fetch.failRequest").length;
      const tab = await cdpPages(conn.cdp, { sites: [SITE, FILES] }).open(`http://${SITE}:${fx.port}/in/example-popup-early`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
      try {
        for (let i = 0; i < 50 && (await tab.read([MORE])).found[0] !== 1; i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal(await tab.click(MORE), null);
        for (const end = Date.now() + 5_000; !lines.length && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
        await new Promise((r) => setTimeout(r, 500));
      } finally { await tab.close(); }
      assert.deepEqual(lines, ["the capture does not take a download (before press); it fails at the hold"], admission);
      assert.ok(h.fake.sent("debugger.sendCommand", "Fetch.failRequest").length > fails, `${admission}: the fail reached Chrome through the model`);
      assert.deepEqual(h.fake.downloads, [], `${admission}: Chrome made no file\n${h.logs.join("\n")}`);
      assert.deepEqual(readdirSync(folder), [], `${admission}: no copy of Chrome's`);
      if (admission === "remote") await back.end();
    } finally { await conn.close(); }
  }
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
    const back = await backByRealChrome({ fake: jobs }, real, folder);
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
    const profiles = { onEvent: () => {}, onFailedClosed: () => {}, boxCause: () => null, checkBox: () => {}, setMax: () => {}, stopAll: async () => {}, has: (key: string) => (key === "jobs" ? part : null), of: () => part } as unknown as Profiles;
    const repo = new RepoProfilesPart({ profiles, feature: true, scopes: () => [], modeChanged: () => {}, stopShared: async () => {}, shared: null, port: () => port,
      readyFacts: () => ({ chrome_version: null, extension_version: null, endpoint: null }), log: () => {} });
    repo.onConfig({ max_profiles: 4, enabled: true });
    const w = await engineOn(real, fx.port, { waits: { downloadMs: 4_000 }, tabs: windowTabs(() => h.relay.profileModel("jobs"), repo.jobScopes, [SITE, FILES], back) });
    try {
      const r = await w.run("example-ok");
      assert.deepEqual([r.state, r.code, r.result?.sha256], ["done", null, createHash("sha256").update(PDF).digest("hex")], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
      assert.ok(bodies.some((b) => isDeepStrictEqual(b, { lists: { "jobs_linkedin_profile-pdf": [SITE, FILES] }, scopes: { [SCOPE]: "jobs_linkedin_profile-pdf" }, default: null, operator: "*" })), "the job's scope with its kind's list");
      // The job's scope ends after its job_end, which comes after the job's end.
      for (const end = Date.now() + 10_000; Object.keys(bodies.at(-1)?.scopes ?? {}).length && Date.now() < end;) await new Promise((x) => setTimeout(x, 50));
      assert.deepEqual(bodies.at(-1)?.scopes, {}, "the object after the job's end");
      assert.deepEqual(jobs.sent("windows.create").map((q) => q.args.slice(1)), [[SCOPE, "job"]], "one job window, in the profile jobs");
      assert.deepEqual([...h.fake.sent("tabs.create"), ...h.fake.sent("windows.create")], [], "no tab in the main model's receiver");
      assert.equal(jobs.sent("debugger.sendCommand", "Fetch.takeResponseBodyAsStream").length, 1, "the job read its file at its hold through the profile's model");
      assert.deepEqual(jobs.downloads, [], "Chrome made no download in the profile jobs");
      assert.deepEqual(await copiesLeft(folder), [], "no copy of Chrome's in the jobs profile's downloads folder");
      assert.deepEqual(ended, [SCOPE], "the job's end sent end_scope");
      assert.equal(h.relay.profileModel("jobs")!.noList(SCOPE), true, "the scope has no list in the model after the job");
    } finally { w.close(); await part.shutdown(); }
  } finally {
    jobs.input.end();
    try { await made?.close(); } finally { await c?.close(); rmSync(dir, { recursive: true, force: true }); }
  }
});

// ------------------------------------------------------------------ C13's O25: no history of the job's tab

/**
 * The copies of `needle` in the files of `paths` (a folder: each file in it, also in its folders), as UTF-8 and as
 * UTF-16LE: a byte search with Buffer.indexOf, no regex. A path that does not exist has none.
 */
function hits(paths: readonly string[], needle: string): string[] {
  const out: string[] = [];
  const forms = [Buffer.from(needle, "utf8"), Buffer.from(needle, "utf16le")];
  const walk = (p: string) => {
    let st: ReturnType<typeof statSync> | undefined;
    try { st = statSync(p); } catch { return; }
    if (st.isDirectory()) { for (const n of readdirSync(p)) walk(join(p, n)); return; }
    const b = readFileSync(p);
    if (forms.some((f) => b.indexOf(f) >= 0)) out.push(p);
  };
  for (const p of paths) walk(p);
  return out;
}

test("the job window on a real Chromium (the design's build step 4): with history saving on, a job in its job window leaves no URL of the site in History (urls, downloads, downloads_url_chains), Favicons, Sessions/ and Cache/Cache_Data/, after the job and after Chrome's end; the site's cookies were in the job's context, a cookie that the site set during the job is not in the default store, and no copy of the file stays", needsChromium, async () => {
  const dir = tempDir("tjobs-li-window-");
  const folder = join(dir, "chrome-downloads"), profileDir = join(dir, "profile");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const D = join(profileDir, "Default");
  const stores = [join(D, "History"), join(D, "History-journal"), join(D, "Favicons"), join(D, "Favicons-journal"), join(D, "Sessions"), join(D, "Cache", "Cache_Data")];
  // The job's pages and its file: the profile page and the file's path, on the site's host.
  const needles = ["in/example-cookie", "pdf/cookie"];
  let c: Launched | null = null, made: Harness | null = null;
  try {
    c = await chrome(profileDir);
    const real = recorded(c.cdp);
    real.listen((m) => { const u = begun(m); if (u !== null) fx.began(u); });
    assert.notEqual(existsSync(join(D, "Preferences")) ? JSON.parse(readFileSync(join(D, "Preferences"), "utf8")).history?.saving_disabled : undefined, true, "history saving is on");
    // The control: a page of the default context that History keeps, so the search finds what Chrome writes.
    const control = await real.send("Target.createTarget", { url: `http://${XSITE}:${fx.port}/control-visit` });
    // The sign-in cookie of the site in the default context.
    await real.send("Storage.setCookies", { cookies: [{ name: "made_up_session", value: "made-up-1", domain: SITE, path: "/" }] });
    const h = made = await harness({ windowPerPage: false, remoteScopes: true } as never);
    const back = await backByRealChrome(h, real, folder);
    await h.ready({ t: "allowlist", lists: { jobs_linkedin_profile_pdf: [SITE, FILES, XSITE] }, scopes: { [SCOPE]: "jobs_linkedin_profile_pdf" }, default: null });
    h.relay.model.setChromeDownloads(new ChromeDownloads(folder));
    const w = await engineOn(real, fx.port, { waits: { downloadMs: 4_000 }, tabs: windowTabs(() => h.relay.model, { jobStarts: async () => {}, jobEnds: () => {} }, [SITE, FILES, XSITE], back) });
    try {
      const r = await w.run("example-cookie");
      assert.deepEqual([r.state, r.code, r.result?.sha256], ["done", null, sha(PDF)], `${w.logs.join("\n")}\n${h.logs.join("\n")}`);
      // job_end comes after the job's end: the job's private context goes then.
      for (const end = Date.now() + 10_000; ((await real.send("Target.getBrowserContexts")).browserContextIds as string[]).length && Date.now() < end;) await new Promise((x) => setTimeout(x, 100));
      assert.deepEqual((await real.send("Target.getBrowserContexts")).browserContextIds, [], "job_end closed the job window's context");
    } finally { w.close(); }
    assert.ok(fx.cookies.some((x) => x.startsWith("/in/example-cookie ") && x.includes("made_up_session=made-up-1")), `the site's cookies were in the job's context: ${fx.cookies.join(" | ")}`);
    const names = ((await real.send("Storage.getCookies", {})).cookies as { name: string }[]).map((x) => x.name);
    assert.ok(names.includes("made_up_session") && !names.includes("job_set"), `the cookie that the site set during the job is not in the default store: ${names.join(" ")}`);
    // C13, the job's download from the network: the job took the file at its hold in the private context, where Chrome
    // asks where to save each download (headless cancels that), so Chrome made no download and left no item.
    assert.equal(h.fake.sent("debugger.sendCommand", "Fetch.takeResponseBodyAsStream").length, 1, "the job read its file at its hold");
    assert.deepEqual(h.fake.downloads, [], "Chrome made no download in the private context: no item and no Save panel");
    assert.deepEqual(await copiesLeft(folder), [], "no copy of the file in the downloads folder");
    for (const n of needles) assert.deepEqual(hits(stores, n), [], `after the job: no ${n} in the profile's stores`);
    await real.send("Target.closeTarget", { targetId: control.targetId }).catch(() => {});
  } finally {
    try { await made?.close(); } finally { await c?.close(); }
  }
  try {
    for (const n of needles) assert.deepEqual(hits(stores, n), [], `after Chrome's end: no ${n} in the profile's stores`);
    const db = new DatabaseSync(join(D, "History"), { readOnly: true });
    try {
      const rows = (sql: string) => (db.prepare(sql).all() as Record<string, unknown>[]).map((x) => JSON.stringify(x));
      const all = [...rows("SELECT url FROM urls"), ...rows("SELECT * FROM downloads"), ...rows("SELECT * FROM downloads_url_chains")];
      for (const n of needles) assert.deepEqual(all.filter((x) => x.includes(n)), [], `History's rows hold no ${n}`);
      assert.ok(rows("SELECT url FROM urls").some((x) => x.includes("control-visit")), "the control: History keeps the default context's page");
    } finally { db.close(); }
    assert.ok(hits([join(D, "History")], "control-visit").length === 1, "the control: the byte search finds a page that History keeps");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
