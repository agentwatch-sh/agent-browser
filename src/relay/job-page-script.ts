// C11, the job page's new windows on the Mac (the job window design, section 12): the page script that the relay gives
// each job page on the Mac, with its binding, and the messages that the script sends through the binding.

import { randomInt } from "node:crypto";

/** The relay's log line of a page's new window that reached Chrome anyway (the second line). */
export const JOB_PAGE_TEXT = {
  reached: (scope: string) => `relay: a page of scope ${scope} opened a window that reached Chrome on the Mac`,
} as const;

/** The binding's name: 16 random letters, new for each job. */
export function jobBindingName(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += String.fromCharCode(97 + randomInt(26));
  return s;
}

export type JobPageMessage =
  | { t: "open"; id: number; url?: string }
  | { t: "nav"; id: number; url: string }
  | { t: "close"; id: number }
  | { t: "unsupported"; id: number; what: string };

const URL_MAX = 8192;
const okUrl = (u: unknown): u is string => typeof u === "string" && u.length > 0 && u.length <= URL_MAX;

/** A payload of the binding as one of C11's messages, or null: the page can call the binding's function itself. */
export function jobPageMessage(payload: string): JobPageMessage | null {
  let m: any;
  try { m = JSON.parse(payload); } catch { return null; }
  if (m === null || typeof m !== "object" || Array.isArray(m) || !Number.isSafeInteger(m.id) || m.id < 1) return null;
  const keys = Object.keys(m).sort().join(",");
  if (m.t === "open" && keys === "id,t") return { t: "open", id: m.id };
  if (m.t === "open" && keys === "id,t,url" && okUrl(m.url)) return { t: "open", id: m.id, url: m.url };
  if (m.t === "nav" && keys === "id,t,url" && okUrl(m.url)) return { t: "nav", id: m.id, url: m.url };
  if (m.t === "close" && keys === "id,t") return { t: "close", id: m.id };
  if (m.t === "unsupported" && keys === "id,t,what" && typeof m.what === "string" && m.what.length <= 200) return { t: "unsupported", id: m.id, what: m.what };
  return null;
}

/**
 * The page script (Page.addScriptToEvaluateOnNewDocument, main world). The page can see it: C11 states that limit, and
 * nothing here hides more than the plain means allow (names, lengths, and the native text of toString).
 */
export function jobPageScript(binding: string): string {
  return `(() => {
  const g = globalThis;
  const send = g[${JSON.stringify(binding)}];
  if (typeof send !== "function") return;
  try { delete g[${JSON.stringify(binding)}]; } catch {}
  const post = (m) => { try { send(JSON.stringify(m)); } catch {} };
  const top = g === g.top;
  let next = 0;
  const own = new WeakMap();
  const nativeToString = Function.prototype.toString;
  const toString = { toString() { return own.has(this) ? own.get(this) : nativeToString.call(this); } }.toString;
  own.set(toString, "function toString() { [native code] }");
  Object.defineProperty(Function.prototype, "toString", { value: toString, writable: true, configurable: true, enumerable: false });
  const native = (fn, name) => { own.set(fn, "function " + name + "() { [native code] }"); return fn; };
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
