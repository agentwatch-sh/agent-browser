// C11, the job page's new windows on the Mac (the job window design, section 12): the page script that the relay gives
// each job page on the Mac, the queue of its messages, and the relay's poll of that queue. The poll is a
// Runtime.evaluate in the page's main world with no Runtime.enable: C11 sends no Runtime.enable of the relay's own, a
// well-known detection signal (so no Runtime.addBinding, whose events need it).

import { randomInt } from "node:crypto";
import { refusal, schemeOf } from "./policy.ts";

/**
 * The relay's log lines of a page's new windows (the second line, a refused URL, the job's limit), and the `what` of
 * the job's end that a refused URL and the limit give. No line names a URL.
 */
export const JOB_PAGE_TEXT = {
  reached: (scope: string) => `relay: a page of scope ${scope} opened a window that reached Chrome on the Mac`,
  refused: (scope: string, why: "its scheme" | "its length" | "off the list") => `relay: a page of scope ${scope} asked for a new window with a URL that the job cannot open (${why}); no tab opens`,
  refusedWhat: "a URL of a scheme that the job cannot open",
  longWhat: "a URL of more than 8192 characters",
  readFailed: (tab: number) => `relay: a read of the queue of a job page in tab ${tab} failed; the next read tries again`,
  cap: (scope: string, max: number) => `relay: a page of scope ${scope} asked for more than ${max} new windows of the job; no tab opens`,
  capWhat: (max: number) => `more than ${max} new windows`,
} as const;

/** The queue's property name: 16 random letters, new for each job. */
export function jobPageKey(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += String.fromCharCode(97 + randomInt(26));
  return s;
}

/**
 * C11: the most bytes of a file that a job page's script reads itself: the smallest result limit of the kinds (C13's
 * `result_bytes`); a kind with a larger limit still gets at most this from the script.
 */
export const JOB_PAGE_FILE_MAX = 5_242_880;
/** C11: the most characters of one entry that the top page's queue takes from a frame, and of the entries of one read (at least one). */
export const JOB_PAGE_ENTRY_MAX = 7_340_032;
const DATA_MAX = 4 * Math.ceil(JOB_PAGE_FILE_MAX / 3);
/** The relay's event to the job's connection with a file that a job page's script read (C11; C13, the capture). */
export const JOB_FILE_EVENT = "AgentBrowser.jobPageFile";
/** The relay's event to the job's connection with the target id of a tab that it opened for a link with download (C11; C13, the hold). */
export const JOB_DOWNLOAD_TAB_EVENT = "AgentBrowser.jobDownloadTab";

/**
 * `doc`: 8 random letters of the document (a frame's own), so ids of two documents never meet. `download`: a link with
 * `download` of the page's origin. `refused`: an open, a nav or a download whose URL jobPageUrlRefused refuses, or that
 * is longer than URL_MAX; it carries no URL. `file`: the bytes (base64) of a link with `download` of a blob: or data: URL
 * that the script read, or why it gives none.
 */
export type JobPageMessage =
  | { t: "open"; id: number; doc: string; url?: string }
  | { t: "nav"; id: number; doc: string; url: string }
  | { t: "download"; id: number; doc: string; url: string }
  | { t: "close"; id: number; doc: string }
  | { t: "unsupported"; id: number; doc: string; what: string }
  | { t: "refused"; id: number; doc: string; why: "its scheme" | "its length" }
  | { t: "file"; id: number; doc: string; data: string }
  | { t: "file"; id: number; doc: string; error: "too large" | "unread" };

const URL_MAX = 8192;
const okData = (d: unknown): d is string => typeof d === "string" && d.length <= DATA_MAX && d.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(d);

/**
 * A URL that no new window of a job page loads: the refusal of a client's Page.navigate, and a data: URL. Chrome refuses
 * a page's own top-level navigation to a data: URL, and the relay's Page.navigate would load it as the browser's own.
 */
export function jobPageUrlRefused(url: string): boolean {
  return refusal("Page.navigate", { url }, true) !== null || schemeOf(url) === "data:";
}

/** One entry of the queue as one of C11's messages, or null: the page can reach the queue's function itself. */
export function jobPageMessage(payload: string): JobPageMessage | null {
  let m: any;
  try { m = JSON.parse(payload); } catch { return null; }
  if (m === null || typeof m !== "object" || Array.isArray(m) || !Number.isSafeInteger(m.id) || m.id < 1 || typeof m.doc !== "string" || !/^[a-z]{8}$/.test(m.doc)) return null;
  const keys = Object.keys(m).sort().join(","), id = m.id, doc = m.doc;
  if (m.t === "open" && keys === "doc,id,t") return { t: "open", id, doc };
  if ((m.t === "open" || m.t === "nav" || m.t === "download") && keys === "doc,id,t,url" && typeof m.url === "string" && m.url.length > 0) {
    if (m.url.length > URL_MAX) return { t: "refused", id, doc, why: "its length" };
    return jobPageUrlRefused(m.url) ? { t: "refused", id, doc, why: "its scheme" } : { t: m.t, id, doc, url: m.url };
  }
  if (m.t === "close" && keys === "doc,id,t") return { t: "close", id, doc };
  if (m.t === "unsupported" && keys === "doc,id,t,what" && typeof m.what === "string" && m.what.length <= 200) return { t: "unsupported", id, doc, what: m.what };
  if (m.t === "file" && keys === "data,doc,id,t" && okData(m.data)) return { t: "file", id, doc, data: m.data };
  if (m.t === "file" && keys === "doc,error,id,t" && (m.error === "too large" || m.error === "unread")) return { t: "file", id, doc, error: m.error };
  return null;
}

/**
 * The relay's poll (Runtime.evaluate, returnByValue). `ack`: the last entry that the relay received from that queue (its
 * token and the entry's number); the script takes it and each entry before it out of the queue, then gives the queue's
 * first entries (jobPageRead). Null when the page has no queue.
 */
export const jobPagePoll = (key: string, ack: readonly [string, number] | null = null): string =>
  `(() => { const f = globalThis[${JSON.stringify(key)}]; return typeof f === "function" ? f(${ack === null ? "" : JSON.stringify(ack)}) : null; })()`;

/** One read's answer: the queue's token `q`, the number of its first entry `n`, and its entries `e` (null: no string). */
export type JobPageRead = { q: string; n: number; e: (string | null)[] };
export function jobPageRead(v: unknown): JobPageRead | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as { q?: unknown; n?: unknown; e?: unknown };
  if (typeof r.q !== "string" || !/^[a-z]{8}$/.test(r.q) || !Number.isSafeInteger(r.n) || (r.n as number) < 1 || !Array.isArray(r.e)) return null;
  return { q: r.q, n: r.n as number, e: r.e.map((x) => (typeof x === "string" ? x : null)) };
}

/** At most this many entries wait in a document's queue; more go unsent. */
export const QUEUE_MAX = 64;

/**
 * The page script (Page.addScriptToEvaluateOnNewDocument, main world). Its queue is one non-enumerable property of the
 * window with the job's random name. Called with a string, it puts that entry in: a same-origin frame calls the top
 * window's, so a frame's requests reach the top page's queue. Called with anything else, it is the relay's read
 * (jobPagePoll): it takes out the entries that the read names, and gives the queue's first entries, at most
 * JOB_PAGE_ENTRY_MAX characters but at least one (jobPageRead). The page can see it all: C11 states that limit, and
 * nothing here hides more than the plain means allow (names, lengths, the native text of toString, a non-enumerable
 * property).
 */
export function jobPageScript(key: string): string {
  return `(() => {
  const g = globalThis;
  const KEY = ${JSON.stringify(key)};
  if (Object.prototype.hasOwnProperty.call(g, KEY)) return;
  const ENTRY_MAX = ${JOB_PAGE_ENTRY_MAX}, FILE_MAX = ${JOB_PAGE_FILE_MAX};
  const ORIGIN = (() => { try { return String(g.origin); } catch { return "null"; } })();
  const NativeURL = g.URL, NativeBlob = g.Blob, nativeFetch = g.fetch, nativeBtoa = g.btoa, nativeAtob = g.atob, fromCharCode = String.fromCharCode;
  const nativeSetTimeout = g.setTimeout;
  const phase = (() => { try { const d = Object.getOwnPropertyDescriptor(g.Event.prototype, "eventPhase"); if (d && d.get) return (e) => d.get.call(e); } catch {} return (e) => e.eventPhase; })();
  // queue[0] has the number first; the relay's read names the last entry that it received.
  const queue = [];
  let first = 1;
  const top = g === g.top;
  let doc = "";
  try { const r = new Uint8Array(8); g.crypto.getRandomValues(r); for (const b of r) doc += String.fromCharCode(97 + (b % 26)); } catch { doc = "zzzzzzzz"; }
  const post = (m) => {
    m.doc = doc;
    const s = JSON.stringify(m);
    try { if (!top && typeof g.top[KEY] === "function") { g.top[KEY](s); return; } } catch {}
    if (queue.length < ${64}) queue.push(s);
  };
  let next = 0;
  const own = new WeakMap();
  const nativeToString = Function.prototype.toString;
  const toString = { toString() { return own.has(this) ? own.get(this) : nativeToString.call(this); } }.toString;
  own.set(toString, "function toString() { [native code] }");
  Object.defineProperty(Function.prototype, "toString", { value: toString, writable: true, configurable: true, enumerable: false });
  const native = (fn, name) => { own.set(fn, "function " + name + "() { [native code] }"); return fn; };
  const take = native({ [KEY]() {
    const a = arguments[0];
    if (typeof a === "string") { if (a.length <= ENTRY_MAX && queue.length < ${64}) queue.push(a); return; }
    if (a !== null && typeof a === "object" && a[0] === doc && Number.isSafeInteger(a[1])) {
      const k = Math.min(queue.length, Math.max(0, a[1] - first + 1));
      for (let i = k; i < queue.length; i++) queue[i - k] = queue[i];
      queue.length -= k;
      first += k;
    }
    const e = [];
    let n = 0;
    for (let k = 0; k < queue.length && (k === 0 || n + queue[k].length <= ENTRY_MAX); k++) { n += queue[k].length; e[k] = queue[k]; }
    return { q: doc, n: first, e };
  } }[KEY], KEY);
  Object.defineProperty(g, KEY, { value: take, writable: false, enumerable: false, configurable: false });
  const replace = (o, name, fn) => {
    const d = Object.getOwnPropertyDescriptor(o, name);
    Object.defineProperty(o, name, { value: native(fn, name), writable: d ? d.writable : true, enumerable: d ? d.enumerable : true, configurable: true });
  };
  const resolve = (u) => { try { return new URL(String(u), document.baseURI).href; } catch { return String(u); } };
  const blankUrl = (u) => u === undefined || u === null || String(u) === "" || String(u) === "about:blank";
  const namedFrame = (name) => { try { return g.top.frames[name] !== undefined || g.frames[name] !== undefined; } catch { return false; } };
  const newWindow = (t) => {
    const n = t === undefined || t === null ? "" : String(t);
    if (n === "" || n.toLowerCase() === "_self" || n.toLowerCase() === "_parent" || n.toLowerCase() === "_top") return false;
    return n.toLowerCase() === "_blank" || !namedFrame(n);
  };
  const baseTarget = () => { const b = document.querySelector("base[target]"); return b ? b.getAttribute("target") : ""; };
  const nativeOpen = g.open;
  const placeholder = (id, first) => {
    let href = first, closed = false;
    const nav = (u) => { href = resolve(u); post({ t: "nav", id, url: href }); };
    const unsupported = (k) => { post({ t: "unsupported", id, what: String(k).slice(0, 200) }); throw new TypeError("The window is not available."); };
    const loc = {};
    Object.defineProperty(loc, "href", { get: () => href, set: (u) => nav(u), enumerable: true });
    Object.defineProperty(loc, "assign", { value: native({ assign(u) { nav(u); } }.assign, "assign") });
    Object.defineProperty(loc, "replace", { value: native({ replace(u) { nav(u); } }.replace, "replace") });
    Object.defineProperty(loc, "toString", { value: native({ toString() { return href; } }.toString, "toString") });
    const methods = {
      close: native({ close() { if (!closed) { closed = true; post({ t: "close", id }); } } }.close, "close"),
      focus: native({ focus() {} }.focus, "focus"),
      blur: native({ blur() {} }.blur, "blur"),
    };
    return new Proxy({}, {
      get(_, k) {
        if (typeof k === "symbol" || k === "then" || k === "toJSON") return undefined;
        if (k === "location") return loc;
        if (k === "closed") return closed;
        if (k === "opener") return null;
        if (Object.hasOwn(methods, k)) return methods[k];
        return unsupported(k);
      },
      set(_, k, v) {
        if (k === "location") { nav(v); return true; }
        if (k === "opener") return true;
        return unsupported(k);
      },
      has(_, k) { return k === "location" || k === "closed" || k === "opener" || Object.hasOwn(methods, k); },
    });
  };
  replace(g, "open", { open() {
    const [url, target, features] = arguments;
    if (!newWindow(target === undefined ? "_blank" : target)) return nativeOpen.apply(g, arguments);
    const id = ++next;
    const blank = blankUrl(url);
    const first = blank ? "about:blank" : resolve(url);
    post(blank ? { t: "open", id } : { t: "open", id, url: first });
    if (/(^|[\\s,])(noopener|noreferrer)($|[\\s,=])/i.test(String(features === undefined ? "" : features))) return null;
    return placeholder(id, first);
  } }.open);
  if (top) replace(g, "focus", { focus() {} }.focus);
  const E = g.Element && g.Element.prototype;
  if (E) {
    for (const name of ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"]) {
      if (typeof E[name] !== "function") continue;
      replace(E, name, name === "requestFullscreen" ? { requestFullscreen() { return Promise.reject(new TypeError("Permissions check failed")); } }.requestFullscreen
        : { [name]() {} }[name]);
    }
  }
  const formOpen = (form, submitter) => {
    const method = String((submitter && submitter.getAttribute("formmethod")) || form.getAttribute("method") || "get").toLowerCase();
    if (method === "dialog") return false;
    const id = ++next;
    if (method !== "get") { post({ t: "unsupported", id, what: "form post" }); return true; }
    const u = new URL(submitter && submitter.hasAttribute("formaction") ? submitter.formAction : form.action, document.baseURI);
    let data;
    try { data = new FormData(form, submitter || undefined); } catch { data = new FormData(form); }
    u.search = new URLSearchParams(data).toString();
    post({ t: "open", id, url: u.href });
    return true;
  };
  const formTarget = (form, submitter) => (submitter && submitter.getAttribute("formtarget")) || form.getAttribute("target") || baseTarget();
  const linkOf = (e) => {
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    return path.find((n) => n && (n.localName === "a" || n.localName === "area") && n.hasAttribute && n.hasAttribute("href"));
  };
  // HTMLAnchorElement::HandleClick and SecurityOrigin::CanReadContent (Chromium 158): the URLs that download saves.
  const saved = (href) => {
    if (/^data:/i.test(href)) return true;
    try { const o = new NativeURL(href).origin; return o !== "null" && o === ORIGIN; } catch { return false; }
  };
  const blobs = new Map();
  const U = g.URL;
  if (U && typeof U.createObjectURL === "function" && typeof U.revokeObjectURL === "function") {
    const nativeCreate = U.createObjectURL, nativeRevoke = U.revokeObjectURL;
    replace(U, "createObjectURL", { createObjectURL(o) {
      const u = nativeCreate.apply(this, arguments);
      try { if (NativeBlob && o instanceof NativeBlob && typeof u === "string") blobs.set(u, o); } catch {}
      return u;
    } }.createObjectURL);
    replace(U, "revokeObjectURL", { revokeObjectURL(u) {
      if (typeof u === "string") blobs.delete(u);
      return nativeRevoke.apply(this, arguments);
    } }.revokeObjectURL);
  }
  const base64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return nativeBtoa.call(g, s);
  };
  // The data: URL processor of the Fetch standard: percent-decoded bytes, then forgiving base64 when the type ends in ;base64.
  const dataBytes = (href) => {
    const url = href.split("#")[0], comma = url.indexOf(",");
    if (comma < 0) return null;
    const body = url.slice(comma + 1);
    let bin = "";
    if (body.indexOf("%") < 0) bin = body;
    else for (let i = 0; i < body.length; i++) {
      const h = body.slice(i + 1, i + 3);
      if (body[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(h)) { bin += fromCharCode(parseInt(h, 16)); i += 2; } else bin += fromCharCode(body.charCodeAt(i) & 255);
    }
    if (!/;\s*base64\s*$/i.test(url.slice(5, comma))) return bin;
    try { return nativeAtob.call(g, bin); } catch { return null; }
  };
  const readFile = (id, href) => {
    const fail = (error) => post({ t: "file", id, error });
    const give = (n, encode) => {
      if (n > FILE_MAX) { fail("too large"); return; }
      let data;
      try { data = encode(); } catch { fail("unread"); return; }
      post({ t: "file", id, data });
    };
    if (/^data:/i.test(href)) { const bin = dataBytes(href); if (bin === null) fail("unread"); else give(bin.length, () => nativeBtoa.call(g, bin)); return; }
    let p;
    try {
      const blob = blobs.get(href);
      if (blob && blob.size > FILE_MAX) { fail("too large"); return; }
      // Invariant: the read starts before a revoke that the page makes after its click() or dispatchEvent() returns.
      p = blob ? blob.arrayBuffer() : nativeFetch.call(g, href).then((r) => {
        if (Number(r.headers.get("content-length")) > FILE_MAX) { try { r.body.cancel(); } catch {} return null; }
        return r.arrayBuffer();
      });
    } catch { fail("unread"); return; }
    p.then((buf) => { if (buf === null) fail("too large"); else give(buf.byteLength, () => base64(new Uint8Array(buf))); }, () => fail("unread"));
  };
  // The link as the page's own listeners left it (its href, its download), as Chrome reads it after the dispatch.
  const decide = (a) => {
    if (!a.hasAttribute("href")) return;
    const href = a.href;
    if (typeof href !== "string") return;
    if (a.hasAttribute("download") && saved(href)) {
      const id = ++next;
      if (/^(blob|data):/i.test(href)) readFile(id, href);
      else post({ t: "download", id, url: href });
      return;
    }
    if (/^javascript:/i.test(href)) return;
    const t = a.getAttribute("target") || baseTarget();
    if (newWindow(t)) post({ t: "open", id: ++next, url: href });
    else nativeOpen.call(g, href, t || "_self");
  };
  /** Each cancelled click on a link with download, until its dispatch ends. */
  const due = new Map();
  const settle = () => { for (const [e, a] of due) if (phase(e) === 0) { due.delete(e); decide(a); } };
  const onDownload = (e) => {
    if (e.defaultPrevented || e.button !== 0 || due.has(e)) return;
    const a = linkOf(e);
    if (!a || !a.hasAttribute("download")) return;
    const href = a.href;
    if (typeof href !== "string" || !saved(href)) return;
    e.preventDefault();
    due.set(e, a);
    // A click of the browser ends its dispatch in its own task; a click of the page's script settles when its call returns.
    nativeSetTimeout.call(g, settle, 0);
  };
  g.addEventListener("click", onDownload, true);
  // Trap: no listener of the window hears the click of a link in no document.
  const T = g.EventTarget && g.EventTarget.prototype, H = g.HTMLElement && g.HTMLElement.prototype, NativeMouseEvent = g.MouseEvent;
  if (T && typeof T.addEventListener === "function" && typeof T.removeEventListener === "function") {
    const add = T.addEventListener, remove = T.removeEventListener;
    const taken = (el) => (el.localName === "a" || el.localName === "area") && el.hasAttribute("download") && el.hasAttribute("href") && typeof el.href === "string" && saved(el.href);
    const loose = (el) => { try { return taken(el) && el.isConnected === false && el.ownerDocument === document; } catch { return false; } };
    const around = (el, fn, args) => {
      add.call(el, "click", onDownload, true);
      try { return fn.apply(el, args); } finally { remove.call(el, "click", onDownload, true); }
    };
    if (H && typeof H.click === "function") {
      const nativeClick = H.click;
      replace(H, "click", { click() {
        try { return loose(this) ? around(this, nativeClick, arguments) : nativeClick.apply(this, arguments); } finally { if (due.size) settle(); }
      } }.click);
    }
    if (typeof T.dispatchEvent === "function") {
      const nativeDispatch = T.dispatchEvent;
      replace(T, "dispatchEvent", { dispatchEvent(event) {
        let mine = false, copy = null;
        try {
          mine = !!NativeMouseEvent && event instanceof NativeMouseEvent && event.type === "click" && taken(this);
          // Trap: new MouseEvent("click") is not cancelable (FileSaver's click), so no preventDefault stops the link's download.
          if (mine && !event.cancelable) copy = new NativeMouseEvent("click", { bubbles: event.bubbles, cancelable: true, composed: event.composed, view: event.view, detail: event.detail,
            screenX: event.screenX, screenY: event.screenY, clientX: event.clientX, clientY: event.clientY, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey,
            metaKey: event.metaKey, button: event.button, buttons: event.buttons, relatedTarget: event.relatedTarget });
        } catch { mine = false; copy = null; }
        const args = copy ? [copy] : arguments;
        try {
          const out = mine && loose(this) ? around(this, nativeDispatch, args) : nativeDispatch.apply(this, args);
          return copy ? true : out;
        } finally { if (due.size) settle(); }
      } }.dispatchEvent);
    }
  }
  g.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const a = linkOf(e);
    if (!a) return;
    const t = a.getAttribute("target") || baseTarget();
    if (!newWindow(t)) return;
    const href = a.href;
    if (typeof href !== "string" || /^javascript:/i.test(href)) return;
    e.preventDefault();
    post({ t: "open", id: ++next, url: href });
  }, false);
  g.addEventListener("submit", (e) => {
    if (e.defaultPrevented) return;
    const form = e.target;
    if (!form || form.localName !== "form") return;
    if (!newWindow(formTarget(form, e.submitter))) return;
    if (formOpen(form, e.submitter)) e.preventDefault();
  }, false);
  const F = g.HTMLFormElement && g.HTMLFormElement.prototype;
  if (F && typeof F.submit === "function") {
    const nativeSubmit = F.submit;
    replace(F, "submit", { submit() {
      if (!newWindow(formTarget(this, null)) || !formOpen(this, null)) return nativeSubmit.apply(this, arguments);
    } }.submit);
  }
})();`;
}
