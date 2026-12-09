// C13, "The kinds of v1": a job's one tab on the agent browser, over one CDP connection of the job's scope. Only the
// service's own acts: open the link in a background tab, read the page, click, and the click's download capture. No
// typing and no other page. No log line or error text here holds a link, a handle or the content of a page or a file.

import { mkdtempSync, rmSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { covers } from "../../relay/scopes.ts";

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
};

/** Why nothing was pressed: no match, more than one, or another element at the press point (an overlay). */
export type Miss = "none" | "many" | "covered";
export type FileOutcome = { readonly file: Buffer } | { readonly code: "download_timeout" | "file_too_large" } | { readonly miss: Miss };

export type JobTab = {
  read(targets: readonly Target[]): Promise<PageFacts>;
  /** Null when the press went to exactly one match of `t`, at a point where it is on top; else nothing is pressed. */
  click(t: Target): Promise<Miss | null>;
  clickForFile(t: Target, o: { waitMs: number; maxBytes: number }): Promise<FileOutcome>;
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
   */
  open(url: string, o: { signal: AbortSignal; log?: (line: string) => void }): Promise<JobTab>;
  /** At the job's end, whatever its script does: the tab's end and the connection's; no open after it. */
  end?(): Promise<void>;
  /** C11, the job page's new windows on the Mac: resolves when a page used a new window in a way that the job cannot follow. */
  failure?(): Promise<"popup_not_supported">;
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
  const matches = (t: Target): Element[] => {
    const want = t.names.map((n) => n.toLowerCase());
    const sel = t.where === "top" ? "button, [role=button]" : "[role=menuitem], button, [role=button]";
    const found = new Set<Element>();
    for (const root of roots(t)) for (const el of root.querySelectorAll(sel)) if (shown(el) && want.includes(name(el))) found.add(el);
    return [...found].filter((el) => ![...found].some((o) => o !== el && el.contains(o)));
  };
  if (mode < 0) {
    return {
      url: location.href,
      loaded: document.readyState === "complete",
      password: [...document.querySelectorAll("input[type=password]")].some(shown),
      captcha: [...document.querySelectorAll("iframe[src*=captcha i], iframe[title*=captcha i], [id*=captcha i], [class*=captcha i]")].some(shown),
      alerts: [...document.querySelectorAll("[role=alert], [role=alertdialog]")].filter(shown).map((el) => name(el).slice(0, 200)).filter((s) => s !== ""),
      found: targets.map((t) => matches(t).length),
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

/** The downloads of the tab's connection from the tab's open until its close; the capture takes at most one. */
type Downloads = {
  /** While the capture waits for its file: null when it takes the download; else why not, and the download is cancelled at once. */
  taker: ((guid: string, url: string, place: Place) => NotTaken | null) | null;
  progress: ((p: any) => void) | null;
  cancel(guid: string): void;
  /** From the capture's press to its end: each tab that the job's tab opens then goes into `fresh`, unless `early` lists it. */
  pressed: boolean;
  readonly fresh: Set<string>;
  readonly early: Set<string>;
  /** A capture ended: each later download is `after the capture`. */
  captured: boolean;
};

async function openTab(cdp: JobCdp, url: string, sites: readonly string[], folder: () => string, w: { signal: AbortSignal; log?: (line: string) => void }, given?: string): Promise<JobTab> {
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
  const downloads: Downloads = {
    taker: null, progress: null, pressed: false, fresh: new Set(), early: new Set(), captured: false,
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
      else void cdp.send("Fetch.disable", {}, child).catch(() => {});
    }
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
      if (!on) { frameChecked.delete(s); await cdp.send("Fetch.disable", {}, s).catch(() => {}); return true; }
      if (!f.ran) return true;
      const ok = f.nested && await cdp.send("Fetch.enable", { patterns: DOCUMENTS }, s).then(() => true, () => false);
      if (ok && capturing && frameSessions.get(s) === f) frameChecked.add(s);
      return ok || frameSessions.get(s) !== f;
    }));
    return held.every(Boolean);
  };
  // Behind the model a connection hears only the downloads of its own tabs (C11).
  const unlisten = cdp.listen((m) => {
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
    if (m.method === "Browser.downloadWillBegin" && typeof m.params?.guid === "string") {
      running.add(m.params.guid);
      const not = downloads.taker ? downloads.taker(m.params.guid, String(m.params.url), placeOf(m.params.frameId)) : downloads.captured ? "after the capture" : "before press";
      if (not !== null) {
        w.log?.(`the capture does not take a download (${not}); it is cancelled`);
        downloads.cancel(m.params.guid);
      }
      return;
    }
    if (m.method === "Browser.downloadProgress" && typeof m.params?.guid === "string") {
      if ((m.params.state === "completed" || m.params.state === "canceled") && running.delete(m.params.guid) && running.size === 0) allEnded?.();
      downloads.progress?.(m.params);
      return;
    }
    if (sessionId === undefined || m.sessionId !== sessionId) return;
    // The main frame's id is the page target's id (Chromium 156).
    if (m.method === "Network.responseReceived" && m.params?.type === "Document" && m.params?.frameId === targetId) status = m.params.response?.status ?? null;
    if (m.method === "Page.loadEventFired") loads++;
  });
  let closing: Promise<void> | null = null;
  const closeAll = () => closing ??= (async () => {
    const until = Date.now() + CANCEL_WAIT_MS;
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
  /** The checks of a press in the page, the move to its point, the same checks again, then the press; the signal is read before each step. `before`: right before the press. */
  const press = async (t: Target, before?: () => Promise<void>): Promise<Miss | null> => {
    const p = await evaluate([t], 0);
    if (typeof p.miss === "string") return p.miss as Miss;
    if (w.signal.aborted) throw timeOver();
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, sid);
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
      return { url: String(v.url), status, loaded: v.loaded === true && loads > 0, password: v.password === true, captcha: v.captcha === true,
        alerts: Array.isArray(v.alerts) ? v.alerts.map(String) : [], found: Array.isArray(v.found) ? v.found.map((x: unknown) => (Number.isSafeInteger(x) ? x as number : 0)) : targets.map(() => 0) };
    },
    click: (t) => press(t),
    clickForFile: (t, f) => capture(cdp, sid, targetId, sites, dir, downloads, captureFrames, (before) => press(t, before), f, w.signal),
    close: closeAll,
  };
}

/**
 * C13, the click's download capture: each Document request of each frame of the job's tab, and each redirect hop, against
 * the scope's list (the CLI's capture checks only the last URL of a main frame's file); a tab that the job's tab opened
 * has the same check from its attach. An off-list request fails; only the main frame's ends the capture. It takes the
 * first download that begins after the press in the job's tab (any of its frames) or in a tab that the job's tab opened
 * after the press (one level), when its URL is on the list; each other download of the tab and of its opened tabs is
 * cancelled at once, and one that it does not keep at its end: behind the model a download that is still open when the
 * connection closes leaves the model.
 */
async function capture(cdp: JobCdp, sid: string, frame: string, sites: readonly string[], dir: string, d: Downloads, frames: (on: boolean) => Promise<boolean>,
  press: (before: () => Promise<void>) => Promise<Miss | null>,
  f: { waitMs: number; maxBytes: number }, signal: AbortSignal): Promise<FileOutcome> {
  let guid: string | null = null, refused = false;
  let end!: (v: "done" | "over" | "failed") => void;
  const ended = new Promise<"done" | "over" | "failed">((r) => { end = r; });
  const unlisten = cdp.listen((m) => {
    if (m.method !== "Fetch.requestPaused" || m.sessionId !== sid) return;
    const p = m.params, requestId = p.requestId, ok = documentOnList(p, sites);
    if (!ok && p.frameId === frame) { refused = true; end("failed"); }
    void cdp.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId } : { requestId, errorReason: "BlockedByClient" }, sid).catch(() => {});
  });
  try {
    await cdp.send("Fetch.enable", { patterns: DOCUMENTS }, sid);
    if (!await frames(true)) throw new PageError("a frame of the job's tab has no request check");
    d.fresh.clear();
    d.early.clear();
    d.taker = (g, url, place) => {
      if (!d.pressed) return "before press";
      if (place === "other tab" || place === "other frame" || place === "unchecked") return place;
      if (guid !== null) return "second";
      guid = g;
      if (onList(url, sites)) return null;
      refused = true;
      end("failed");
      return "off list";
    };
    d.progress = (p) => {
      if (guid === null || p.guid !== guid) return;
      if (p.state === "completed") end("done");
      else if (p.state === "canceled") end("failed");
      else if (p.receivedBytes > f.maxBytes) { d.cancel(guid); end("over"); }
    };
    const miss = await press(async () => {
      const listed = await cdp.send("Target.getTargets").catch(() => null);
      for (const t of Array.isArray(listed?.targetInfos) ? listed.targetInfos : []) if (typeof t?.targetId === "string") d.early.add(t.targetId);
      d.pressed = true;
    });
    if (miss !== null) return { miss };
    const how = await within(ended, f.waitMs, signal);
    if (how === "over") return { code: "file_too_large" };
    if (how !== "done" || refused || guid === null) return { code: "download_timeout" };
    return await readBounded(join(dir, guid), f.maxBytes);
  } finally {
    d.taker = null;
    d.progress = null;
    d.pressed = false;
    d.captured = true;
    if (guid !== null) d.cancel(guid);
    unlisten();
    await cdp.send("Fetch.disable", {}, sid).catch(() => {});
    await frames(false);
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
