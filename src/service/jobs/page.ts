// C13, "The kinds of v1": a job's one tab on the agent browser, over one CDP connection of the job's scope. Only the
// service's own acts: open the link in a background tab, read the page, click, and the click's download capture. No
// typing and no other page. No log line or error text here holds a link, a handle or the content of a page or a file.

import { mkdtempSync, rmSync } from "node:fs";
import { open as openFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { covers } from "../../relay/scopes.ts";
import { JOB_DOWNLOAD_TAB_EVENT, JOB_FILE_EVENT } from "../../relay/job-page-script.ts";
import { ECHO_CANCEL_MS, EchoBook, fileName, isDownloadResponse, plainLength, type Header } from "./hold.ts";

export type CdpEvent = { method: string; params?: any; sessionId?: string };
/** One CDP connection of the job's scope: the model's (C11), or Chrome's own in a test. */
export type JobCdp = {
  send(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<any>;
  /** Each message with no id. The answer ends the listen. */
  listen(fn: (m: CdpEvent) => void): () => void;
  /**
   * The connection's end, when the connection is the job's own: a tab's listen and the download events stay until then,
   * so a download that begins after the tab's close is cancelled too. Without it the close ends both.
   */
  readonly closed?: Promise<void>;
};

/**
 * A thing to click, by its name. `top`: a button of the page's top card (the first section of `main`). `menu`: a menu
 * item or a button of a menu that appeared after the tab's last press. The site's own text elsewhere never matches.
 */
export type Target = { readonly names: readonly string[]; readonly where: "top" | "menu" };

/** What a read gives: facts of the page, never its text, except the short texts of its alerts. */
export type PageFacts = {
  readonly url: string;
  /** The HTTP status of the main frame's last document, or null. */
  readonly status: number | null;
  readonly loaded: boolean;
  readonly password: boolean;
  readonly captcha: boolean;
  readonly alerts: readonly string[];
  /** For each target of the read, how many elements match it. */
  readonly found: readonly number[];
  /** The tab's `innerWidth` and `innerHeight`, rounded. */
  readonly width: number;
  readonly height: number;
  /** `document.visibilityState` is `hidden`. */
  readonly hidden: boolean;
  /** For each target, the number of its roots: for a `menu` target, the menus that showed after the last press. */
  readonly menus: readonly number[];
  /** For each target, the number of shown elements of its kind in its roots, whatever their name. */
  readonly items: readonly number[];
};

/** Why nothing was pressed: no match, more than one, or another element at the press point (an overlay). */
export type Miss = "none" | "many" | "covered";
export type FileOutcome = { readonly file: Buffer } | { readonly code: "download_timeout" | "file_too_large" | "download_not_held" | "browser_error" } | { readonly miss: Miss };

export type JobTab = {
  read(targets: readonly Target[]): Promise<PageFacts>;
  /** Null when the press went to exactly one match of `t`, at a point where it is on top; else nothing is pressed. */
  click(t: Target): Promise<Miss | null>;
  /** `types`: the kind's capture also takes a response of these types (C13). */
  clickForFile(t: Target, o: { waitMs: number; maxBytes: number; types?: readonly string[] }): Promise<FileOutcome>;
  /** The tab's own history goes, then the tab and each tab that it opened (in a job window only `job_end` closes them); also after a failed step. */
  close(): Promise<void>;
};

/**
 * C13, the job window: the window opened (`open`), the job waits a reason with no failure (`wait`; nothing of the
 * attempt stays), its turn ended (`aborted`), or it fails (`failed`; `opened`: the receiver may hold a job window).
 */
export type WindowOutcome = { readonly t: "open" } | { readonly t: "wait"; readonly reason: "private_window" | "incognito_access" }
  | { readonly t: "aborted" } | { readonly t: "failed"; readonly opened: boolean; readonly why: string; readonly code?: "window_not_minimized" };

export type JobPages = {
  /**
   * C13, the job window: the one private window's turn (`waiting` runs while the job waits for it; `granted` when it
   * has it), then the window (`opened` at its open) with the kind's cookies, before the script runs; the signal's abort
   * ends it. After a `wait` the next call tries again. Without it `open` opens a background tab.
   */
  window?(o: { signal: AbortSignal; waiting(): void; granted(): void; opened?(): void }): Promise<WindowOutcome>;
  /**
   * The link in the job's tab (the job window's tab, else a new background tab of the job's scope); the answer comes
   * before the page's load. `log`: the job's own log (a line for each download that the capture does not take).
   * `notHeld`: Chrome started a download in a tab of the job that did not pass the job's hold (C13, `download_not_held`).
   */
  open(url: string, o: { signal: AbortSignal; log?: (line: string) => void; notHeld?: () => void }): Promise<JobTab>;
  /** At the job's end, whatever its script does: the tab's end and the connection's; no open after it. */
  end?(): Promise<void>;
  /** Resolves when the job must end at once: C11's page script cannot follow a page's new window, or a download did not pass the hold (C13). */
  failure?(): Promise<"popup_not_supported" | "download_not_held">;
  /**
   * After `end` (C13, the order at the job's end): `job_end` with its retry, the release of the one private window and
   * the end of the job's scope. Without `window` the scope ends in `end`.
   */
  endWindow?(): Promise<void>;
};

export class PageError extends Error {}

const WORLD = "agent-browser-job";
/** How long a tab's close may wait for the ends of its cancelled downloads, in all. */
export const CANCEL_WAIT_MS = 3_000;

const timeOver = () => new PageError("the job's time is over");
/**
 * A window that draws no frame (the Mac's minimized job window) can hold the answer of a move: the press goes at this
 * bound, and a late move goes to the press point too. Measured (Chromium 156, headless, a background tab with focus
 * emulation, 2026-12-13): a move after the menu showed got its answer at times only after 1010 to 1018 ms, and the page
 * saw the move only then; this bound waits for that, so the press's second check sees the page after the move.
 */
export const MOVE_ANSWER_MS = 1_500;

/** A wait for `p` that the signal or `ms` ends: null at its end. */
function within<T>(p: Promise<T>, ms: number, signal: AbortSignal | null): Promise<T | null> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(timeOver()); return; }
    const done = () => { clearTimeout(t); signal?.removeEventListener("abort", stop); };
    const stop = () => { done(); reject(timeOver()); };
    const t = setTimeout(() => { done(); resolve(null); }, ms);
    signal?.addEventListener("abort", stop, { once: true });
    p.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

const DOCUMENTS = [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }];
/** C13: the hold of the job's tab and its frames outside a capture: each Document response, for its download rule only. */
export const RESPONSES = [{ urlPattern: "*", resourceType: "Document", requestStage: "Response" }];
/** C13: the parts of a taken body, as PageFetch reads a PDF (C11). */
const PART_BYTES = 1_048_576;
const isResponseStage = (p: any) => p?.responseStatusCode !== undefined || p?.responseErrorReason !== undefined;
/**
 * Measured (Chromium 156, --site-per-process, 2026-12-07): a page session's Fetch pauses only the first navigation of a
 * cross-site frame; each later request of that frame pauses only on the frame's own session, and the frame's
 * Page.downloadWillBegin comes only there (the model takes a tab's downloads from those events).
 */
const FRAMES = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] };

/** A response that is no redirect passes: the request stage checked its URL. */
function documentOnList(p: any, sites: readonly string[]): boolean {
  const location = p.responseStatusCode >= 300 && p.responseStatusCode < 400
    ? (p.responseHeaders ?? []).find((h: { name: string }) => h.name.toLowerCase() === "location")?.value : undefined;
  let next: string | null = p.responseStatusCode === undefined ? p.request?.url : null;
  if (typeof location === "string") { try { next = new URL(location, p.request?.url).href; } catch { next = "not a URL"; } }
  return next === null || onList(next, sites);
}

/** The scope's list decides a URL of the file: http(s) on the list, or a blob: URL whose origin is on it. */
export function onList(url: string, sites: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === "blob:") { try { u = new URL(u.pathname); } catch { return false; } }
  return (u.protocol === "https:" || u.protocol === "http:") && covers(sites, u.hostname);
}

/**
 * In the page, in the job's isolated world (its globals stay between two calls on one document, and a new document has
 * none). `mode` -1: the facts of a read. 0: the checks of a press of the target, and its point. 1: the same checks again
 * at that point, right before the press; then the record of the press: the menus that show now and the element that the
 * target names in `aria-controls`, if it shows now. A `menu` target looks only in a menu that appeared after the last
 * press of the same document.
 */
function inPage(targets: readonly Target[], mode: number): unknown {
  type Press = { shown: WeakSet<Element>; controls: string | null };
  const g = globalThis as unknown as { jobPress?: Press; jobAim?: { el: Element; x: number; y: number } };
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none";
  };
  const name = (el: Element) => ((el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").toLowerCase());
  const menus = () => [...document.querySelectorAll("[role=menu]")].filter(shown);
  const roots = (t: Target): Element[] => {
    if (t.where === "top") {
      const main = document.querySelector("main");
      const top = main?.querySelector("section") ?? main;
      return top ? [top] : [];
    }
    const p = g.jobPress;
    if (!p) return [];
    const out = menus().filter((m) => !p.shown.has(m));
    const ctl = p.controls ? document.getElementById(p.controls) : null;
    if (ctl && shown(ctl) && !p.shown.has(ctl) && !out.some((m) => m === ctl || m.contains(ctl) || ctl.contains(m))) out.push(ctl);
    return out;
  };
  const inRoots = (t: Target, rs: Element[]): Set<Element> => {
    const sel = t.where === "top" ? "button, [role=button]" : "[role=menuitem], button, [role=button]";
    const out = new Set<Element>();
    for (const root of rs) for (const el of root.querySelectorAll(sel)) if (shown(el)) out.add(el);
    return out;
  };
  const matches = (t: Target, rs = roots(t)): Element[] => {
    const want = t.names.map((n) => n.toLowerCase());
    const found = [...inRoots(t, rs)].filter((el) => want.includes(name(el)));
    return found.filter((el) => !found.some((o) => o !== el && el.contains(o)));
  };
  if (mode < 0) {
    const rs = targets.map(roots);
    return {
      url: location.href,
      loaded: document.readyState === "complete",
      password: [...document.querySelectorAll("input[type=password]")].some(shown),
      captcha: [...document.querySelectorAll("iframe[src*=captcha i], iframe[title*=captcha i], [id*=captcha i], [class*=captcha i]")].some(shown),
      alerts: [...document.querySelectorAll("[role=alert], [role=alertdialog]")].filter(shown).map((el) => name(el).slice(0, 200)).filter((s) => s !== ""),
      found: targets.map((t, i) => matches(t, rs[i]).length),
      width: Math.round(innerWidth),
      height: Math.round(innerHeight),
      hidden: document.visibilityState === "hidden",
      menus: rs.map((r) => r.length),
      items: targets.map((t, i) => inRoots(t, rs[i]).size),
    };
  }
  const aim = g.jobAim;
  g.jobAim = undefined;
  const m = matches(targets[0]);
  if (m.length !== 1) return { miss: m.length === 0 ? "none" : "many" };
  const el = m[0];
  if (mode === 1 && aim?.el !== el) return { miss: "covered" };
  let x: number, y: number;
  if (mode === 1) ({ x, y } = aim!);
  else {
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    x = r.left + r.width / 2; y = r.top + r.height / 2;
  }
  const hit = document.elementFromPoint(x, y);
  if (!hit || (hit !== el && !el.contains(hit))) return { miss: "covered" };
  if (mode === 0) g.jobAim = { el, x, y };
  else {
    const controls = el.getAttribute("aria-controls");
    const ctl = controls ? document.getElementById(controls) : null;
    g.jobPress = { shown: new WeakSet([...menus(), ...(ctl && shown(ctl) ? [ctl] : [])]), controls };
  }
  return { x, y };
}

/**
 * `sites`: the scope's list. `folder`: behind the model, the folder where its emulation copies Chrome's file (C11).
 * `target`: the job window's tab (C13), which the job never closes: only `job_end` closes it and each tab that it opened.
 */
export function cdpPages(cdp: JobCdp, o: { sites: readonly string[]; folder?: () => string; target?: string }): JobPages {
  return { open: (url, w) => openTab(cdp, url, o.sites, o.folder ?? (() => mkdtempSync(join(tmpdir(), "agent-browser-job-"))), w, o.target) };
}

/** Why the capture does not take a download: the class of its log line (C13), which names no URL and no file. */
export type NotTaken = "other tab" | "other frame" | "unchecked" | "off list" | "second" | "before press" | "after the capture";
/**
 * The download's tab, by its frame: the job's tab, a tab that the job's tab opened after the press, another tab, or a frame
 * of no tab that the job knows; `unchecked`: a tab that the job's tab opened after the press whose Fetch is not on or whose
 * main frame had no request at that Fetch yet, or a frame in a process of its own whose Fetch is not on.
 */
type Place = "job" | "opened" | "other tab" | "other frame" | "unchecked";

/**
 * The download responses at the job's hold from the tab's open until its close (C13), and Chrome's own downloads of the
 * tab's connection, each of which did not pass the hold; the capture takes at most one response.
 */
type Downloads = {
  /**
   * While the capture waits for its file: null when it takes the response; else why not, and the response fails at the
   * hold with no read. `url` null: a file that C11's page script read, whose page passed the list.
   */
  taker: ((id: string, url: string | null, place: Place) => NotTaken | null) | null;
  /** The capture runs: the job tab's Fetch holds its requests too. */
  active: boolean;
  /** The kind's types that the running capture also takes, and its body limit. */
  extra: readonly string[];
  max: number;
  /** The capture's end of its taken response. */
  got: ((r: Taken) => void) | null;
  /** The capture's end at a download that did not pass the hold. */
  notHeld: (() => void) | null;
  /** The end of each running take: its request fails now, so a body that never ends holds no connection. */
  stopTakes(): void;
  cancel(guid: string): void;
  /** From the capture's press to its end: each tab that the job's tab opens then goes into `fresh`, unless `early` lists it. */
  pressed: boolean;
  readonly fresh: Set<string>;
  readonly early: Set<string>;
  /** A capture ended: each later download is `after the capture`. */
  captured: boolean;
};

async function openTab(cdp: JobCdp, url: string, sites: readonly string[], folder: () => string, w: { signal: AbortSignal; log?: (line: string) => void; notHeld?: () => void }, given?: string): Promise<JobTab> {
  if (w.signal.aborted) throw timeOver();
  const dir = folder();
  let targetId: string;
  if (given !== undefined) targetId = given;
  else try { ({ targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true })); } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  /** Each tab that the job's tab opened, also through a tab that it opened: the close closes them. */
  const opened = new Set<string>();
  /** The tab of each frame that the job knows: each tab's main frame (its target id), and the frames of the job's sessions. */
  const frameTab = new Map<string, string>([[targetId, targetId]]);
  const openedSession = new Map<string, string>();
  const checked = new Set<string>();
  /**
   * The opened tabs whose main frame had a request at the job's Fetch (its request stage) that is no redirect hop of a
   * request that the job did not see there. Measured (Chromium 156, receiver 0.3.21, 2026-12-08): the receiver's hold
   * gives a popup's held first request to that Fetch only when the job's Fetch.enable reached the model before the hold
   * ended. A hold that ends first (its own end after HOLD_MAX_MS, or a run before the Fetch) lets that request go to the
   * site unchecked, and the job's Fetch still answers ok after it; the model's merge guard keeps the tab's interception
   * on, so the next hop of a redirect of that request pauses at the job's Fetch, with `redirectedRequestId`. Per tab, not
   * per navigation: a second navigation of the tab that starts in the few ms before such a download begins marks the tab.
   */
  const seen = new Set<string>();
  /** The requests of each opened tab's main frame that count for `seen`: a later hop of one of them counts too. */
  const seenRequests = new Map<string, Set<string>>();
  /** C13 on a Mac: the tabs that the relay opened for a link with download (C11); each main response there is a download. */
  const downloadTabs = new Set<string>();
  /** `nested` false: the job may not know each frame in that process, so its Fetch never counts. */
  const frameSessions = new Map<string, { tab: string; parent: string; nested: boolean; ran: boolean }>();
  /** A frame whose requests only a frame session's Fetch sees: its root in a process of its own, and the frames in that process. */
  const frameVia = new Map<string, string>();
  const frameChecked = new Set<string>();
  let capturing = false;
  const tabOfSession = (s: string) => (s === sessionId ? targetId : openedSession.get(s) ?? frameSessions.get(s)?.tab);
  let status: number | null = null, loads = 0;
  let sessionId: string | undefined, autoAttach = false;
  const running = new Set<string>(), asked = new Set<string>();
  let allEnded: (() => void) | null = null;
  const echoes = new EchoBook();
  const echoWait = new Map<string, ReturnType<typeof setTimeout>>();
  const takes = new Set<() => void>();
  const takeEnds = new Set<Promise<unknown>>();
  const downloads: Downloads = {
    stopTakes: () => { for (const stop of [...takes]) stop(); },
    taker: null, active: false, extra: [], max: 0, got: null, notHeld: null, pressed: false, fresh: new Set(), early: new Set(), captured: false,
    cancel: (guid) => {
      if (!running.has(guid) || asked.has(guid)) return;
      asked.add(guid);
      void cdp.send("Browser.cancelDownload", { guid }).catch(() => {});
    },
  };
  const isOpened = (info: any) => {
    if (typeof info?.targetId !== "string" || info.targetId === targetId) return false;
    if (!opened.has(info.targetId) && (info.openerId === targetId || opened.has(info.openerId))) {
      opened.add(info.targetId);
      if (info.openerId === targetId && downloads.pressed && !downloads.early.has(info.targetId)) downloads.fresh.add(info.targetId);
    }
    return opened.has(info.targetId);
  };
  const placeOf = (frameId: unknown): Place => {
    const tab = typeof frameId === "string" ? frameTab.get(frameId) : undefined;
    if (tab === undefined) return "other frame";
    if (tab !== targetId && !downloads.fresh.has(tab)) return "other tab";
    const via = frameVia.get(frameId as string);
    if ((via !== undefined && !frameChecked.has(via)) || (tab !== targetId && !(checked.has(tab) && seen.has(tab)))) return "unchecked";
    return tab === targetId ? "job" : "opened";
  };
  /**
   * A frame of a job's session in a process of its own. Behind the model a frame is never held, so its answers come before
   * its run. With no Fetch where one is due (each frame of an opened tab, and of the job's tab during a capture) it never
   * runs: a detach would let it run.
   */
  const onFrame = async (parent: string, tab: string, p: any) => {
    const child = p.sessionId as string, frame = p.targetInfo?.targetId;
    const f = { tab, parent, nested: false, ran: p.waitingForDebugger !== true };
    frameSessions.set(child, f);
    if (typeof frame === "string") { frameVia.set(frame, child); if (!frameTab.has(frame)) frameTab.set(frame, tab); }
    f.nested = await Promise.all([cdp.send("Page.enable", {}, child), cdp.send("Target.setAutoAttach", FRAMES, child)]).then(() => true, () => false);
    if (tab !== targetId || capturing) {
      if (!f.nested || !await cdp.send("Fetch.enable", { patterns: DOCUMENTS }, child).then(() => true, () => false)) return;
      if (frameSessions.get(child) !== f) return;
      if (tab !== targetId || capturing) frameChecked.add(child);
      else void cdp.send("Fetch.enable", { patterns: RESPONSES }, child).catch(() => {});
    } else if (f.nested) await cdp.send("Fetch.enable", { patterns: RESPONSES }, child).catch(() => {});
    f.ran = true;
    if (p.waitingForDebugger) void cdp.send("Runtime.runIfWaitingForDebugger", {}, child).catch(() => {});
  };
  /**
   * False when a frame of the job's tab that runs has no Fetch now: its navigations would go unheld. A frame that does not
   * run yet gets its Fetch in onFrame before its run, or never runs; so does each frame of an opened tab.
   */
  const captureFrames = async (on: boolean): Promise<boolean> => {
    capturing = on;
    const held = await Promise.all([...frameSessions].filter(([, f]) => f.tab === targetId).map(async ([s, f]) => {
      if (!on) { frameChecked.delete(s); if (f.nested) await cdp.send("Fetch.enable", { patterns: RESPONSES }, s).catch(() => {}); return true; }
      if (!f.ran) return true;
      const ok = f.nested && await cdp.send("Fetch.enable", { patterns: DOCUMENTS }, s).then(() => true, () => false);
      if (ok && capturing && frameSessions.get(s) === f) frameChecked.add(s);
      return ok || frameSessions.get(s) !== f;
    }));
    return held.every(Boolean);
  };
  /** C13: Chrome started a download in a tab of the job; while the job runs, the job ends `download_not_held`. */
  const notHeld = () => {
    if (closing) return;
    w.log?.("Chrome started a download that did not pass the job's hold; it is cancelled");
    downloads.notHeld?.();
    w.notHeld?.();
  };
  /** C13: the taken body into the job's folder (takeHeld); `alive` false or the stop of the take ends it. */
  const take = (s: string, requestId: string, headers: Header[] | undefined, url: string, max: number, alive: () => boolean): Promise<Taken> => {
    let stop: (() => void) | null = null;
    const run: Promise<Taken> = takeHeld((method, params) => cdp.send(method, params, s), { requestId, headers, url, dir, max, alive, onStop: (f) => { stop = f; takes.add(f); } })
      .finally(() => { if (stop) takes.delete(stop); takeEnds.delete(run); });
    takeEnds.add(run);
    return run;
  };
  /** C13: a download response at the hold: the capture takes it, or it fails with no read and its class's log line. */
  const onDownload = (s: string, p: any) => {
    const requestId = String(p.requestId), url = String(p.request?.url ?? "");
    echoes.note(url);
    const not = downloads.taker ? downloads.taker(requestId, url, placeOf(p.frameId)) : downloads.captured ? "after the capture" : "before press";
    if (not !== null) {
      w.log?.(`the capture does not take a download (${not}); it fails at the hold`);
      void cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" }, s).catch(() => {});
      return;
    }
    const got = downloads.got;
    void take(s, requestId, p.responseHeaders, url, downloads.max, () => downloads.got === got && !closing).then((r) => {
      if (downloads.got === got && !closing) got?.(r);
      else if ("path" in r) rmSync(r.path, { force: true });
    });
  };
  /** C13 on a Mac: a file that C11's page script read (a link with download of a blob: or data: URL), as a download of its page's tab. */
  const onPageFile = (p: any) => {
    const place: Place = typeof p?.targetId === "string" ? placeOf(p.targetId) : "other tab";
    const not = downloads.taker ? downloads.taker("", null, place) : downloads.captured ? "after the capture" : "before press";
    if (not !== null) { w.log?.(`the capture does not take a file that a page read (${not})`); return; }
    const got = downloads.got;
    void takePageFile(dir, p, downloads.max).then((r) => {
      if (downloads.got === got && !closing) got?.(r);
      else if ("path" in r) rmSync(r.path, { force: true });
    });
  };
  // Behind the model a connection hears only the downloads of its own tabs (C11).
  const unlisten = cdp.listen((m) => {
    if (m.method === JOB_FILE_EVENT && m.sessionId === undefined) { onPageFile(m.params); return; }
    if (m.method === JOB_DOWNLOAD_TAB_EVENT && m.sessionId === undefined) { if (typeof m.params?.targetId === "string") downloadTabs.add(m.params.targetId); return; }
    if (m.method === "Target.targetCreated" && m.params?.targetInfo?.type === "page" && typeof m.params.targetInfo.targetId === "string") {
      frameTab.set(m.params.targetInfo.targetId, m.params.targetInfo.targetId);
      isOpened(m.params.targetInfo);
    }
    if (m.method === "Target.attachedToTarget" && m.sessionId === undefined && typeof m.params?.sessionId === "string") {
      const s = m.params.sessionId as string;
      // Chrome and the model report the job's own attach too, before its answer gives the session.
      if (!autoAttach || s === sessionId) return;
      // Chrome's auto-attach also brings the job's own tab and, outside the model, every other tab.
      const mine = isOpened(m.params.targetInfo);
      // Behind the model the receiver's hold keeps a popup's first request until its run (C10). Measured (Chromium 156,
      // receiver 0.3.21, 2026-12-08): Chrome answers the Fetch and the auto-attach during the hold, in a few ms, and
      // Page.enable and the run only once the held navigation ends. The Fetch goes before the run, so the hold gives the
      // first request to it.
      if (mine) {
        const tab = m.params.targetInfo.targetId as string;
        openedSession.set(s, tab);
        Promise.all([cdp.send("Fetch.enable", { patterns: DOCUMENTS }, s), cdp.send("Target.setAutoAttach", FRAMES, s)]).then(() => { checked.add(tab); },
          () => { void cdp.send("Target.closeTarget", { targetId: tab }).catch(() => {}); });
        void cdp.send("Page.enable", {}, s).catch(() => {});
      }
      if (m.params.waitingForDebugger) void cdp.send("Runtime.runIfWaitingForDebugger", {}, s).catch(() => {});
      if (!mine) void cdp.send("Target.detachFromTarget", { sessionId: s }).catch(() => {});
      return;
    }
    if (m.method === "Target.attachedToTarget" && m.sessionId !== undefined && typeof m.params?.sessionId === "string") {
      const tab = tabOfSession(m.sessionId);
      if (tab !== undefined && m.params.targetInfo?.type === "iframe") void onFrame(m.sessionId, tab, m.params);
      else if (tab !== undefined && m.params.waitingForDebugger) void cdp.send("Runtime.runIfWaitingForDebugger", {}, m.params.sessionId).catch(() => {});
      return;
    }
    if (m.method === "Target.detachedFromTarget" && m.sessionId !== undefined && frameSessions.has(m.params?.sessionId)) {
      const s = m.params.sessionId as string, parent = frameSessions.get(s)!.parent;
      frameSessions.delete(s);
      frameChecked.delete(s);
      for (const [frame, via] of [...frameVia]) if (via === s) { if (frameSessions.has(parent)) frameVia.set(frame, parent); else frameVia.delete(frame); }
      return;
    }
    if (m.method === "Fetch.requestPaused" && m.sessionId !== undefined && (m.sessionId === sessionId || openedSession.has(m.sessionId) || frameSessions.has(m.sessionId))) {
      const s = m.sessionId, tab = openedSession.get(s);
      const byLink = tab !== undefined && downloadTabs.has(tab) && m.params?.frameId === tab;
      if (isResponseStage(m.params) && isDownloadResponse(m.params, downloads.active ? downloads.extra : [], byLink)) { onDownload(s, m.params); return; }
      // The job's tab and its frames outside a capture: their hold is for the download rule only.
      if ((s === sessionId || frameSessions.get(s)?.tab === targetId) && !downloads.active) {
        void cdp.send("Fetch.continueRequest", { requestId: m.params?.requestId }, s).catch(() => {});
        return;
      }
      // During a capture the capture checks the job's tab's own requests.
      if (s === sessionId) return;
    }
    if (m.method === "Fetch.requestPaused" && m.sessionId !== undefined && (openedSession.has(m.sessionId) || frameSessions.has(m.sessionId))) {
      const requestId = m.params?.requestId, ok = documentOnList(m.params, sites), tab = openedSession.get(m.sessionId);
      if (tab !== undefined && m.params?.frameId === tab && m.params?.responseStatusCode === undefined && m.params?.responseErrorReason === undefined) {
        const counts = seenRequests.get(tab) ?? new Set<string>();
        const after = m.params.redirectedRequestId;
        if (after === undefined || counts.has(after)) {
          counts.add(requestId);
          seenRequests.set(tab, counts);
          seen.add(tab);
        }
      }
      void cdp.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId } : { requestId, errorReason: "BlockedByClient" }, m.sessionId).catch(() => {});
      return;
    }
    if ((m.method === "Page.frameAttached" || m.method === "Page.frameNavigated") && m.sessionId !== undefined) {
      const tab = tabOfSession(m.sessionId);
      const frame = m.method === "Page.frameAttached" ? m.params?.frameId : m.params?.frame?.id;
      if (tab !== undefined && typeof frame === "string" && !frameTab.has(frame)) frameTab.set(frame, tab);
      if (tab !== undefined && typeof frame === "string" && frameSessions.has(m.sessionId) && !frameVia.has(frame)) frameVia.set(frame, m.sessionId);
    }
    // C13: each download that Chrome starts is cancelled at once. One of a URL that the hold just took or failed gets
    // ECHO_CANCEL_MS for Chrome's own `canceled` (a link with `download`; the job's cancel is not sent before it, as
    // Chrome would then report that one): it is that response's echo. Each other one did not pass the hold.
    if (m.method === "Browser.downloadWillBegin" && typeof m.params?.guid === "string") {
      const guid = m.params.guid as string;
      running.add(guid);
      if (echoes.may(String(m.params.url))) {
        echoWait.set(guid, setTimeout(() => { echoWait.delete(guid); downloads.cancel(guid); notHeld(); }, ECHO_CANCEL_MS));
      } else {
        downloads.cancel(guid);
        notHeld();
      }
      return;
    }
    if (m.method === "Browser.downloadProgress" && typeof m.params?.guid === "string") {
      const guid = m.params.guid as string, wait = echoWait.get(guid);
      if (m.params.state === "canceled" && wait !== undefined) { clearTimeout(wait); echoWait.delete(guid); }
      if ((m.params.state === "completed" || m.params.state === "canceled") && running.delete(guid) && running.size === 0) allEnded?.();
      return;
    }
    if (sessionId === undefined || m.sessionId !== sessionId) return;
    // The main frame's id is the page target's id (Chromium 156).
    if (m.method === "Network.responseReceived" && m.params?.type === "Document" && m.params?.frameId === targetId) status = m.params.response?.status ?? null;
    if (m.method === "Page.loadEventFired") loads++;
  });
  let closing: Promise<void> | null = null;
  const closeAll = () => closing ??= (async () => {
    for (const t of echoWait.values()) clearTimeout(t);
    echoWait.clear();
    downloads.stopTakes();
    const until = Date.now() + CANCEL_WAIT_MS;
    await within(Promise.allSettled([...takeEnds]), CANCEL_WAIT_MS, null).catch(() => null);
    const ends = async () => { if (running.size) await within(new Promise<void>((r) => { allEnded = r; }), Math.max(0, until - Date.now()), null).catch(() => null); };
    for (const guid of running) downloads.cancel(guid);
    await ends();
    if (sessionId !== undefined) await cdp.send("Page.resetNavigationHistory", {}, sessionId).catch(() => {});
    if (given === undefined) {
      await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
      for (const id of opened) await cdp.send("Target.closeTarget", { targetId: id }).catch(() => {});
    }
    // A tab that the job's tab opened can start a download during the close.
    await ends();
    await cdp.send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
    if (cdp.closed) void cdp.closed.then(unlisten, unlisten);
    else unlisten();
    await cdp.send("Browser.setDownloadBehavior", { behavior: "default", ...(cdp.closed ? { eventsEnabled: true } : {}) }).catch(() => {});
    await cdp.send("Target.setDiscoverTargets", { discover: false }).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  })();
  try {
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    sessionId = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Network.enable", {}, sessionId);
    await cdp.send("Target.setAutoAttach", FRAMES, sessionId);
    await cdp.send("Fetch.enable", { patterns: RESPONSES }, sessionId);
    // A background tab draws no frame, and Chrome then holds each input event about 5 s (measured, Chromium 156).
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
    // Behind the model this is its emulation (C11): Chrome's own copy of a finished download goes by C11's rule.
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true });
    // Behind the model a popup gets a session of the job's connection only through its auto-attach (C11: a popup takes its
    // opener's owner); with none, the model lets it run with no debugger, and none of its downloads reaches the job.
    autoAttach = true;
    await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
    if (w.signal.aborted) throw timeOver();
    const nav = await cdp.send("Page.navigate", { url }, sessionId);
    if (nav?.errorText) throw new PageError("the link did not load");
  } catch (e) {
    await closeAll();
    throw e;
  }
  const sid = sessionId!;
  let world: number | null = null;
  const evaluate = async (targets: readonly Target[], mode: number): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      try {
        world ??= (await cdp.send("Page.createIsolatedWorld", { frameId: targetId, worldName: WORLD }, sid)).executionContextId as number;
        const r = await cdp.send("Runtime.evaluate", { expression: `(${inPage.toString()})(${JSON.stringify(targets)}, ${mode})`, contextId: world, returnByValue: true }, sid);
        if (r?.exceptionDetails) throw new PageError("the page could not be read");
        if (!r?.result?.value || typeof r.result.value !== "object") throw new PageError("the page could not be read");
        return r.result.value;
      } catch (e) {
        // A navigation destroys the world: a new document gets a new one.
        if (attempt < 2 && !(e instanceof PageError) && /context/i.test((e as Error).message)) { world = null; continue; }
        throw e;
      }
    }
  };
  /**
   * The checks of a press in the page, the move to its point (its answer at most MOVE_ANSWER_MS), the same checks again,
   * then the press; the signal is read before each step. `before`: right before the press.
   */
  const press = async (t: Target, before?: () => Promise<void>): Promise<Miss | null> => {
    const p = await evaluate([t], 0);
    if (typeof p.miss === "string") return p.miss as Miss;
    if (w.signal.aborted) throw timeOver();
    await within(cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, sid), MOVE_ANSWER_MS, w.signal);
    const again = await evaluate([t], 1);
    if (typeof again.miss === "string") return again.miss as Miss;
    if (w.signal.aborted) throw timeOver();
    if (before) {
      await before();
      if (w.signal.aborted) throw timeOver();
    }
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, sid);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, sid);
    return null;
  };
  return {
    async read(targets) {
      if (w.signal.aborted) throw timeOver();
      const v = await evaluate(targets, -1);
      const int = (x: unknown) => (Number.isSafeInteger(x) ? x as number : 0);
      const counts = (a: unknown) => (Array.isArray(a) ? a.map(int) : targets.map(() => 0));
      return { url: String(v.url), status, loaded: v.loaded === true && loads > 0, password: v.password === true, captcha: v.captcha === true,
        alerts: Array.isArray(v.alerts) ? v.alerts.map(String) : [], found: counts(v.found),
        width: int(v.width), height: int(v.height), hidden: v.hidden === true, menus: counts(v.menus), items: counts(v.items) };
    },
    click: (t) => press(t),
    clickForFile: (t, f) => capture(cdp, sid, targetId, sites, downloads, captureFrames, (before) => press(t, before), f, w.signal),
    close: closeAll,
  };
}

/**
 * A taken response's end: its file in the job's folder, a body over the limit, a read that failed (a stream error, a
 * full disk), or a read that a stop or the capture's end cut (nothing to report).
 */
export type Taken = { readonly path: string } | { readonly over: true } | { readonly failed: true } | { readonly stopped: true };

/**
 * C13, the job's download from the network: a response paused at the job's hold (its response stage) read with
 * Fetch.takeResponseBodyAsStream and IO.read in parts of at most PART_BYTES into a new file (mode 0600) of `dir` under
 * the response's name, then IO.close and Fetch.failRequest with Aborted, so Chrome starts no download. A body over `max`
 * (by its plain Content-Length, then by the read) gives `over`; a failed read gives `failed`; `alive` false or the stop
 * that `onStop` gets gives `stopped`, also when it comes after the last part. Only `path` leaves a file. `send` goes on
 * the paused request's session.
 */
export async function takeHeld(send: (method: string, params: Record<string, unknown>) => Promise<any>,
  o: { requestId: string; headers: Header[] | undefined; url: string; dir: string; max: number; alive?: () => boolean; onStop?: (stop: () => void) => void }): Promise<Taken> {
  let failed: Promise<unknown> | null = null;
  const fail = () => failed ??= send("Fetch.failRequest", { requestId: o.requestId, errorReason: "Aborted" }).catch(() => {});
  o.onStop?.(() => { void fail(); });
  const length = plainLength(o.headers);
  if (length !== null && length > o.max) { await fail(); return { over: true }; }
  const cut = () => failed !== null || (o.alive !== undefined && !o.alive());
  let fh: FileHandle | null = null, path = "", stream: string | null = null;
  let result: Taken = { failed: true };
  try {
    ({ fh, path } = await newFile(o.dir, fileName(o.headers, o.url)));
    stream = String((await send("Fetch.takeResponseBodyAsStream", { requestId: o.requestId }))?.stream);
    for (let n = 0; ;) {
      if (cut()) return (result = { stopped: true });
      const r = await send("IO.read", { handle: stream, size: PART_BYTES });
      if (failed !== null) return (result = { stopped: true });
      const b = Buffer.from(typeof r?.data === "string" ? r.data : "", r?.base64Encoded ? "base64" : "utf8");
      n += b.length;
      if (n > o.max) return (result = { over: true });
      await fh.write(b);
      if (r?.eof === true) break;
    }
    return (result = cut() ? { stopped: true } : { path });
  } catch {
    return (result = cut() ? { stopped: true } : { failed: true });
  } finally {
    if (stream !== null) void send("IO.close", { handle: stream }).catch(() => {});
    await fail();
    await fh?.close().catch(() => {});
    if (!("path" in result) && path !== "") rmSync(path, { force: true });
  }
}

/**
 * C13 on a Mac: a file that C11's page script read, into a new file (mode 0600) of `dir` named `download`. The script's
 * `too large`, or more than `max` bytes, gives `over`; its `unread`, or no data, gives `failed`. Only `path` leaves a file.
 */
export async function takePageFile(dir: string, p: { data?: unknown; error?: unknown } | null | undefined, max: number): Promise<Taken> {
  if (p?.error === "too large") return { over: true };
  if (typeof p?.data !== "string") return { failed: true };
  const bytes = Buffer.from(p.data, "base64");
  if (bytes.length > max) return { over: true };
  let fh: FileHandle | null = null, path = "";
  try {
    ({ fh, path } = await newFile(dir, "download"));
    await fh.writeFile(bytes);
    return { path };
  } catch {
    if (path !== "") rmSync(path, { force: true });
    return { failed: true };
  } finally { await fh?.close().catch(() => {}); }
}

/**
 * C13, the click's download capture: each Document request of each frame of the job's tab, and each redirect hop, against
 * the scope's list (the CLI's capture checks only the last URL of a main frame's file); a tab that the job's tab opened
 * has the same check from its attach. An off-list request fails; only the main frame's ends the capture. It takes the
 * first download response at the job's hold after the press in the job's tab (any of its frames) or in a tab that the
 * job's tab opened after the press (one level), when its URL is on the list: its body goes into the job's folder and the
 * request fails, so Chrome starts no download (C13, the job's download from the network). Each other download response
 * fails at the hold with no read; a download that Chrome starts ends the capture with `download_not_held`.
 */
async function capture(cdp: JobCdp, sid: string, frame: string, sites: readonly string[], d: Downloads, frames: (on: boolean) => Promise<boolean>,
  press: (before: () => Promise<void>) => Promise<Miss | null>,
  f: { waitMs: number; maxBytes: number; types?: readonly string[] }, signal: AbortSignal): Promise<FileOutcome> {
  let taken: string | null = null, refused = false, missed = false, held = false, unread = false;
  let end!: (v: "done" | "over" | "failed") => void;
  const ended = new Promise<"done" | "over" | "failed">((r) => { end = r; });
  const unlisten = cdp.listen((m) => {
    if (m.method !== "Fetch.requestPaused" || m.sessionId !== sid) return;
    const p = m.params;
    if (isResponseStage(p) && isDownloadResponse(p, d.extra)) return;
    const requestId = p.requestId, ok = documentOnList(p, sites);
    if (!ok && p.frameId === frame) { refused = true; end("failed"); }
    void cdp.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId } : { requestId, errorReason: "BlockedByClient" }, sid).catch(() => {});
  });
  try {
    d.active = true;
    d.extra = f.types ?? [];
    d.max = f.maxBytes;
    await cdp.send("Fetch.enable", { patterns: DOCUMENTS }, sid);
    if (!await frames(true)) throw new PageError("a frame of the job's tab has no request check");
    d.fresh.clear();
    d.early.clear();
    d.taker = (_id, url, place) => {
      if (!d.pressed) return "before press";
      if (place === "other tab" || place === "other frame" || place === "unchecked") return place;
      if (taken !== null || missed) return "second";
      if (url === null || onList(url, sites)) { missed = true; return null; }
      missed = true;
      refused = true;
      end("failed");
      return "off list";
    };
    d.got = (r) => {
      if ("path" in r) { taken = r.path; end("done"); } else if ("over" in r) end("over"); else if ("failed" in r) { unread = true; end("failed"); }
    };
    d.notHeld = () => { held = true; end("failed"); };
    const miss = await press(async () => {
      const listed = await cdp.send("Target.getTargets").catch(() => null);
      for (const t of Array.isArray(listed?.targetInfos) ? listed.targetInfos : []) if (typeof t?.targetId === "string") d.early.add(t.targetId);
      d.pressed = true;
    });
    if (miss !== null) return { miss };
    const how = await within(ended, f.waitMs, signal);
    if (held) return { code: "download_not_held" };
    if (how === "over") return { code: "file_too_large" };
    if (unread) return { code: "browser_error" };
    if (how !== "done" || refused || taken === null) return { code: "download_timeout" };
    return await readBounded(taken, f.maxBytes);
  } finally {
    d.stopTakes();
    d.taker = null;
    d.got = null;
    d.notHeld = null;
    d.pressed = false;
    d.captured = true;
    d.active = false;
    d.extra = [];
    unlisten();
    await cdp.send("Fetch.enable", { patterns: RESPONSES }, sid).catch(() => {});
    await frames(false);
  }
}

/** C13: a new file (mode 0600) of the job's folder, never over a file: `name`, else `name (n)` before its extension. */
async function newFile(dir: string, name: string): Promise<{ fh: FileHandle; path: string }> {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 0; ; i++) {
    const path = join(dir, i === 0 ? name : `${stem} (${i})${ext}`);
    try { return { fh: await openFile(path, "wx", 0o600), path }; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || i >= 100) throw e;
    }
  }
}

/** The file unchanged; over `max` bytes it is not read. */
async function readBounded(path: string, max: number): Promise<FileOutcome> {
  const fh = await openFile(path, "r");
  try {
    const size = (await fh.stat()).size;
    if (size > max) return { code: "file_too_large" };
    const buf = Buffer.alloc(size);
    let at = 0;
    while (at < size) {
      const { bytesRead } = await fh.read(buf, at, size - at, at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    return { file: buf.subarray(0, at) };
  } finally { await fh.close(); }
}
