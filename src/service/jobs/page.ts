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
};

/** A thing to click: `top` looks in the page's first section of `main` only, `page` in the whole page. */
export type Target = { readonly names: readonly string[]; readonly where: "top" | "page" };

/** What a read gives: facts of the page, never its text, except the short texts of its alerts. */
export type PageFacts = {
  readonly url: string;
  /** The HTTP status of the main frame's last document, or null. */
  readonly status: number | null;
  readonly loaded: boolean;
  readonly password: boolean;
  readonly captcha: boolean;
  readonly alerts: readonly string[];
  /** For each target of the read, whether the page shows it. */
  readonly found: readonly boolean[];
};

export type FileOutcome = { readonly file: Buffer } | { readonly code: "download_timeout" | "file_too_large" };

export type JobTab = {
  read(targets: readonly Target[]): Promise<PageFacts>;
  /** False when the page shows no such thing: nothing is clicked. */
  click(t: Target): Promise<boolean>;
  /** Null when the page shows no such thing: nothing is clicked. */
  clickForFile(t: Target, o: { waitMs: number; maxBytes: number }): Promise<FileOutcome | null>;
  /** The tab's own history goes, then the tab and each tab that it opened; also after a failed step. */
  close(): Promise<void>;
};

export type JobPages = {
  /** The link in a new background tab of the job's scope; the answer comes before the page's load. */
  open(url: string, o: { signal: AbortSignal }): Promise<JobTab>;
};

export class PageError extends Error {}

const WORLD = "agent-browser-job";

/** A wait for `p` that the signal or `ms` ends: null at its end. */
function within<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new PageError("the job's time is over")); return; }
    const done = () => { clearTimeout(t); signal.removeEventListener("abort", stop); };
    const stop = () => { done(); reject(new PageError("the job's time is over")); };
    const t = setTimeout(() => { done(); resolve(null); }, ms);
    signal.addEventListener("abort", stop, { once: true });
    p.then((v) => { done(); resolve(v); }, (e) => { done(); reject(e); });
  });
}

/** The scope's list decides a URL of the file: http(s) on the list, or a blob: URL whose origin is on it. */
export function onList(url: string, sites: readonly string[]): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === "blob:") { try { u = new URL(u.pathname); } catch { return false; } }
  return (u.protocol === "https:" || u.protocol === "http:") && covers(sites, u.hostname);
}

/** In the page, in the job's isolated world: the facts of a read, or the point of a target (scrolled into view). */
function inPage(targets: readonly Target[], pointOf: number): unknown {
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== "hidden" && st.display !== "none";
  };
  const name = (el: Element) => ((el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").toLowerCase());
  const find = (t: Target): Element | null => {
    const want = t.names.map((n) => n.toLowerCase());
    const matches = (el: Element) => want.includes(name(el));
    if (t.where === "top") {
      const main = document.querySelector("main");
      const top = main?.querySelector("section") ?? main;
      if (!top) return null;
      return [...top.querySelectorAll("button, [role=button]")].find((el) => shown(el) && matches(el)) ?? null;
    }
    const all = [...document.querySelectorAll("button, a, [role=button], [role=menuitem], [role=option], li, span, div")].filter((el) => shown(el) && matches(el));
    const area = (el: Element) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
    return all.sort((a, b) => area(a) - area(b))[0] ?? null;
  };
  if (pointOf >= 0) {
    const el = find(targets[pointOf]);
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return {
    url: location.href,
    loaded: document.readyState === "complete",
    password: [...document.querySelectorAll("input[type=password]")].some(shown),
    captcha: [...document.querySelectorAll("iframe[src*=captcha i], iframe[title*=captcha i], [id*=captcha i], [class*=captcha i]")].some(shown),
    alerts: [...document.querySelectorAll("[role=alert], [role=alertdialog]")].filter(shown).map((el) => name(el).slice(0, 200)).filter((s) => s !== ""),
    found: targets.map((t) => find(t) !== null),
  };
}

/** `sites`: the scope's list. `folder`: behind the model, the folder where its emulation copies Chrome's file (C11). */
export function cdpPages(cdp: JobCdp, o: { sites: readonly string[]; folder?: () => string }): JobPages {
  return { open: (url, w) => openTab(cdp, url, o.sites, o.folder ?? (() => mkdtempSync(join(tmpdir(), "agent-browser-job-"))), w) };
}

async function openTab(cdp: JobCdp, url: string, sites: readonly string[], folder: () => string, w: { signal: AbortSignal }): Promise<JobTab> {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
  const opened = new Set<string>();
  let status: number | null = null, loads = 0;
  let sessionId: string | undefined;
  const unlisten = cdp.listen((m) => {
    if (m.method === "Target.targetCreated" && m.params?.targetInfo?.openerId === targetId) opened.add(m.params.targetInfo.targetId);
    if (sessionId === undefined || m.sessionId !== sessionId) return;
    // The main frame's id is the page target's id (Chromium 156).
    if (m.method === "Network.responseReceived" && m.params?.type === "Document" && m.params?.frameId === targetId) status = m.params.response?.status ?? null;
    if (m.method === "Page.loadEventFired") loads++;
  });
  const closeAll = async () => {
    unlisten();
    if (sessionId !== undefined) await cdp.send("Page.resetNavigationHistory", {}, sessionId).catch(() => {});
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    for (const id of opened) await cdp.send("Target.closeTarget", { targetId: id }).catch(() => {});
    await cdp.send("Target.setDiscoverTargets", { discover: false }).catch(() => {});
  };
  try {
    await cdp.send("Target.setDiscoverTargets", { discover: true });
    sessionId = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })).sessionId as string;
    await cdp.send("Page.enable", {}, sessionId);
    await cdp.send("Network.enable", {}, sessionId);
    // A background tab draws no frame, and Chrome then holds each input event about 5 s (measured, Chromium 156).
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
    const nav = await cdp.send("Page.navigate", { url }, sessionId);
    if (nav?.errorText) throw new PageError("the link did not load");
  } catch (e) {
    await closeAll();
    throw e;
  }
  const sid = sessionId!;
  const evaluate = async (targets: readonly Target[], pointOf: number): Promise<any> => {
    for (let attempt = 0; ; attempt++) {
      try {
        const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: targetId, worldName: WORLD }, sid);
        const r = await cdp.send("Runtime.evaluate", { expression: `(${inPage.toString()})(${JSON.stringify(targets)}, ${pointOf})`, contextId: executionContextId, returnByValue: true }, sid);
        if (r?.exceptionDetails) throw new PageError("the page could not be read");
        return r?.result?.value;
      } catch (e) {
        // A navigation of the page between the two calls destroys the new world.
        if (attempt < 2 && !(e instanceof PageError) && /context/i.test((e as Error).message)) continue;
        throw e;
      }
    }
  };
  const press = async (p: { x: number; y: number }) => {
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y }, sid);
    await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1 }, sid);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1 }, sid);
  };
  return {
    async read(targets) {
      const v = await evaluate(targets, -1);
      if (!v || typeof v !== "object") throw new PageError("the page could not be read");
      return { url: String(v.url), status, loaded: v.loaded === true && loads > 0, password: v.password === true, captcha: v.captcha === true,
        alerts: Array.isArray(v.alerts) ? v.alerts.map(String) : [], found: Array.isArray(v.found) ? v.found.map((x: unknown) => x === true) : targets.map(() => false) };
    },
    async click(t) {
      const p = await evaluate([t], 0);
      if (!p) return false;
      await press(p);
      return true;
    },
    async clickForFile(t, f) {
      const dir = folder();
      try { return await capture(cdp, sid, targetId, sites, dir, () => evaluate([t], 0), press, f, w.signal); }
      finally { rmSync(dir, { recursive: true, force: true }); }
    },
    close: closeAll,
  };
}

/**
 * C13, the click's download capture: the file's first URL and each of its redirect hops against the scope's list (the
 * CLI's capture checks only the last URL of a main frame's file). Behind the model, Browser.setDownloadBehavior is its
 * emulation (C11).
 */
async function capture(cdp: JobCdp, sid: string, frame: string, sites: readonly string[], dir: string, point: () => Promise<any>,
  press: (p: { x: number; y: number }) => Promise<void>, f: { waitMs: number; maxBytes: number }, signal: AbortSignal): Promise<FileOutcome | null> {
  let guid: string | null = null, refused = false;
  let end!: (v: "done" | "over" | "failed") => void;
  const ended = new Promise<"done" | "over" | "failed">((r) => { end = r; });
  const unlisten = cdp.listen((m) => {
    if (m.method === "Fetch.requestPaused" && m.sessionId === sid) {
      const p = m.params, requestId = p.requestId;
      const location = p.responseStatusCode >= 300 && p.responseStatusCode < 400
        ? (p.responseHeaders ?? []).find((h: { name: string }) => h.name.toLowerCase() === "location")?.value : undefined;
      let next: string | null = p.responseStatusCode === undefined && p.frameId === frame ? p.request?.url : null;
      if (typeof location === "string") { try { next = new URL(location, p.request?.url).href; } catch { next = "not a URL"; } }
      const ok = next === null || onList(next, sites);
      if (!ok) { refused = true; end("failed"); }
      void cdp.send(ok ? "Fetch.continueRequest" : "Fetch.failRequest", ok ? { requestId } : { requestId, errorReason: "BlockedByClient" }, sid).catch(() => {});
      return;
    }
    if (m.method === "Browser.downloadWillBegin" && guid === null && m.params?.frameId === frame) {
      guid = m.params.guid;
      if (!onList(String(m.params.url), sites)) { refused = true; end("failed"); }
    }
    if (m.method === "Browser.downloadProgress" && m.params?.guid === guid) {
      if (m.params.state === "completed") end("done");
      else if (m.params.state === "canceled") end("failed");
      else if (m.params.receivedBytes > f.maxBytes) end("over");
    }
  });
  try {
    const at = await point();
    if (!at) return null;
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }] }, sid);
    await cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dir, eventsEnabled: true });
    await press(at);
    const how = await within(ended, f.waitMs, signal);
    if (how === "over") return { code: "file_too_large" };
    if (how !== "done" || refused || guid === null) return { code: "download_timeout" };
    return await readBounded(join(dir, guid), f.maxBytes);
  } finally {
    unlisten();
    await cdp.send("Fetch.disable", {}, sid).catch(() => {});
    await cdp.send("Browser.setDownloadBehavior", { behavior: "default" }).catch(() => {});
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
