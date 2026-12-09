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
  refused: (scope: string, why: "its scheme" | "off the list") => `relay: a page of scope ${scope} asked for a new window with a URL that the job cannot open (${why}); no tab opens`,
  refusedWhat: "a URL of a scheme that the job cannot open",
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
 * `doc`: 8 random letters of the document (a frame's own), so ids of two documents never meet. `refused`: an open or a
 * nav whose URL jobPageUrlRefused refuses; it carries no URL.
 */
export type JobPageMessage =
  | { t: "open"; id: number; doc: string; url?: string }
  | { t: "nav"; id: number; doc: string; url: string }
  | { t: "close"; id: number; doc: string }
  | { t: "unsupported"; id: number; doc: string; what: string }
  | { t: "refused"; id: number; doc: string };

const URL_MAX = 8192;
const okUrl = (u: unknown): u is string => typeof u === "string" && u.length > 0 && u.length <= URL_MAX;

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
  if ((m.t === "open" || m.t === "nav") && keys === "doc,id,t,url" && okUrl(m.url)) return jobPageUrlRefused(m.url) ? { t: "refused", id, doc } : { t: m.t, id, doc, url: m.url };
  if (m.t === "close" && keys === "doc,id,t") return { t: "close", id, doc };
  if (m.t === "unsupported" && keys === "doc,id,t,what" && typeof m.what === "string" && m.what.length <= 200) return { t: "unsupported", id, doc, what: m.what };
  return null;
}

/** The relay's poll (Runtime.evaluate, returnByValue): the queue's entries, emptied; null when the page has no queue. */
export const jobPagePoll = (key: string): string =>
  `(() => { const f = globalThis[${JSON.stringify(key)}]; return typeof f === "function" ? f() : null; })()`;

/** At most this many entries wait in a document's queue; more go unsent. */
export const QUEUE_MAX = 64;

/**
 * The page script (Page.addScriptToEvaluateOnNewDocument, main world). Its queue is one non-enumerable property of the
 * window with the job's random name: called with no argument it gives and empties the queue (the relay's poll); a
 * same-origin frame calls the top window's with an entry, so a frame's requests reach the top page's queue. The page can
 * see it all: C11 states that limit, and nothing here hides more than the plain means allow (names, lengths, the native
 * text of toString, a property that no enumeration lists).
 */
export function jobPageScript(key: string): string {
  return `(() => {
  const g = globalThis;
  const KEY = ${JSON.stringify(key)};
  if (Object.prototype.hasOwnProperty.call(g, KEY)) return;
  const queue = [];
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
    if (arguments.length === 0) { const out = []; for (let i = 0; i < queue.length; i++) out[i] = queue[i]; queue.length = 0; return out; }
    const s = arguments[0];
    if (typeof s === "string" && s.length <= 9000 && queue.length < ${64}) queue.push(s);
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
  g.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const a = path.find((n) => n && (n.localName === "a" || n.localName === "area") && n.hasAttribute && n.hasAttribute("href"));
    if (!a || a.hasAttribute("download")) return;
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
