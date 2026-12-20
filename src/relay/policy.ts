// What the endpoint refuses, where each call goes, and what it changes on the way (contract C11 in
// chrome-extension's docs/protocol.md, the master; the two-modes design, sections 4.3 and 8). Every refusal is
// answered before any bridge request, with the same text on every Chrome version, so a refused call never reaches
// Chrome.

import { BridgeError, REQUEST_TOO_LARGE } from "./bridge.ts";
import { addressHostCovers, covers, isAnyScope, normalizeEntry } from "./scopes.ts";

/**
 * C10 daemon.blocked: never send a host or scope that the carrier cannot accept. The scope is null, a local scope or a
 * remote scope `<box>/<session>` (C11's two patterns; C10's vector bl44 since the receiver 0.3.10, board ab-v16.94.7.7).
 */
export function blockedArgsFit(args: unknown): args is [{ host: string; scope: string | null }] {
  if (!Array.isArray(args) || args.length !== 1) return false;
  const b = args[0];
  return b !== null && typeof b === "object" && !Array.isArray(b) && Object.keys(b).length === 2
    && Object.hasOwn(b, "host") && Object.hasOwn(b, "scope") && typeof b.host === "string"
    && normalizeEntry(b.host) === b.host && (b.scope === null || isAnyScope(b.scope));
}

/** The one browser context: every target names it, also in Chrome's answers and events that the model passes on. */
export const DEFAULT_CONTEXT = "agentwatch-default";
export const COOKIE_MARKER = "(hidden)";

const NA = "Not available in the agent browser: ";
const APPROVAL = ". It needs Chrome's remote-debugging approval. Agent mode never asks for it.";
export const TEXT = {
  newContext: `${NA}a new browser context (Target.createBrowserContext). Use the default context: browser.contexts()[0].`,
  noContext: "No browser context with given id found",
  noTarget: "No target with given id found",
  inUse: "The tab is in use by another connection of this scope",
  noWindow: "Browser window not found",
  noSession: "Session with given id not found.",
  mainWorldScript: `${NA}init scripts in the page's main world (Page.addScriptToEvaluateOnNewDocument). addInitScript, exposeFunction, exposeBinding and tracing snapshots put names on the page that a site can see.`,
  mainWorldBinding: `${NA}bindings in the page's main world (Runtime.addBinding). exposeFunction and exposeBinding put names on the page that a site can see.`,
  generic: (method: string) => `${NA}${method}.`,
  cookies: (method: string) => `${NA}cookies (${method}). The browser sends its cookies to sites itself. Programs cannot read, set or remove them.`,
  scheme: (scheme: string, method: string) => `${NA}${scheme} URLs (${method}). Agent mode opens web pages only.`,
  // After the carrier's ok (C10, daemon.blocked): the operator was asked, and the navigation does not wait for the answer
  // (board ab-v16.104; the PageFetch design, section 5.13).
  notAllowed: (host: string, prompt = false) => `Not allowed: ${host} is not on the allowlist${prompt
    ? `. The operator has a Browser permission prompt in the agentwatch web viewer. The agent browser asked the operator to allow ${host}. This navigation does not wait for the answer: try it again after the operator allows ${host}. Do not repeat it in a loop.` : ""}`,
  permission: (name: string) => `${NA}the permission ${name}`,
  relayWorld: (method: string) => `${NA}the relay's own isolated world (${method} names its execution context, or an object or a call frame in it). Use the page's main world or a world of your own (Page.createIsolatedWorld).`,
};

/** The calls that the model answers on the root and on a browser session (the design, section 4.3). */
export const MODEL_SET = new Set(["Browser.getVersion", "Browser.close", "Browser.setDownloadBehavior", "Browser.cancelDownload",
  "Browser.grantPermissions", "Browser.resetPermissions", "Browser.getWindowForTarget", "Browser.getWindowBounds", "Browser.setWindowBounds",
  "Target.setAutoAttach", "Target.setDiscoverTargets", "Target.getTargets", "Target.getTargetInfo", "Target.createTarget", "Target.closeTarget",
  "Target.activateTarget", "Target.attachToTarget", "Target.detachFromTarget", "Target.attachToBrowserTarget", "Target.getBrowserContexts"]);
/**
 * The methods of the sign-in act (C11, the sign-in act; board ab-v16.97.4): only the service's model, which has the act,
 * answers them on the root and on a browser session. The relay's model refuses them as calls outside its set, and every
 * model refuses them on a page session.
 */
export const SIGN_IN_METHODS: ReadonlySet<string> = new Set(["AgentBrowser.signIn", "AgentBrowser.signIns"]);
/** The calls that the model answers on a page session (Playwright sends the window calls there). */
export const PAGE_MODEL_SET = new Set([...MODEL_SET].filter((m) => (m.startsWith("Target.") && m !== "Target.setAutoAttach") || m.includes("Window")));

// Cookies: no cookie calls by default (the operator's answer to board ab-8mf). The browser sends and stores its
// cookies itself, so sites work; programs cannot read, set or remove them through the endpoint.
// TODO(cookie grant): the operator: "Make a note in the code to add a cookie grant in the future if we run into a
// use-case that needs cookie access." A grant would lift these refusals for the granted (allowlisted) sites only,
// stop hiding their cookie headers (hideCookies below), and add cookies.* ops to the bridge (C10). The probe's
// filter in docs/superpowers/specs/2026-11-03-two-modes-probe/relay.mjs (allowlisted domains only) is a start.
const COOKIE_CALLS = new Set(["Storage.getCookies", "Storage.setCookies", "Storage.clearCookies", "Network.getCookies", "Network.getAllCookies",
  "Network.setCookie", "Network.setCookies", "Network.deleteCookies", "Network.clearBrowserCookies"]);
const COOKIE = /^cookie$/i, SET_COOKIE = /^set-cookie$/i, ANY_COOKIE = /^(set-)?cookie$/i;

/** A header object or a list of {name, value} has a header whose name matches. */
function hasHeader(headers: unknown, name: RegExp): boolean {
  if (Array.isArray(headers)) return headers.some((h) => name.test(String(h?.name)));
  return !!headers && typeof headers === "object" && Object.keys(headers).some((n) => name.test(n));
}

/** Reads two forms, fail closed: Chrome's (test/fetch-binary-headers-chromium.test.ts) and C11 vectors' name\0value. */
export function binaryHeaders(b64: unknown): { name: string; value: string }[] {
  const parts = typeof b64 === "string" ? Buffer.from(b64, "base64").toString("utf8").split("\0") : [];
  return parts.map((part, i) => { const at = part.indexOf(":"); return at < 0 ? { name: part.trim(), value: (parts[i + 1] ?? "").trim() } : { name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() }; });
}

function cookieRefusal(method: string, p: any): string | null {
  if (COOKIE_CALLS.has(method)) return TEXT.cookies(method);
  if (method === "Storage.clearDataForOrigin" || method === "Storage.clearDataForStorageKey") {
    const types = String(p.storageTypes ?? "").split(",").map((t) => t.trim());
    if (types.includes("cookies") || types.includes("all")) return TEXT.cookies(method);
  }
  if (method === "Network.setExtraHTTPHeaders" && hasHeader(p.headers, COOKIE)) return TEXT.cookies(method);
  if (method === "Fetch.continueRequest" && hasHeader(p.headers, COOKIE)) return TEXT.cookies(method);
  if ((method === "Fetch.fulfillRequest" || method === "Fetch.continueResponse") &&
    (hasHeader(p.responseHeaders, SET_COOKIE) || binaryHeaders(p.binaryResponseHeaders).some((h) => SET_COOKIE.test(h.name)))) return TEXT.cookies(method);
  return null;
}

/** A URL's scheme with its colon, or "relative" for a URL with no scheme. */
export function schemeOf(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  return m ? `${m[1].toLowerCase()}:` : "relative";
}

/**
 * The calls that load a client's `url` (C11; board ab-t30.29): Page.navigate (a tab or a frame), Network.loadNetworkResource
 * (a stream that IO.read reads) and Fetch.continueRequest (a paused request's new URL), on any session. The receiver that
 * the service installs has access to local files (board ab-t30.27), and Chrome lets such a client load a file: URL with
 * Network.loadNetworkResource.
 */
const LOADS_URL: ReadonlySet<string> = new Set(["Page.navigate", "Network.loadNetworkResource", "Fetch.continueRequest"]);

function urlRefusal(method: string, p: any): string | null {
  if (LOADS_URL.has(method) && typeof p.url === "string" && (p.url !== "about:blank" || method !== "Page.navigate")) {
    const s = schemeOf(p.url);
    if (!["http:", "https:", ...(method === "Page.navigate" ? ["data:"] : []), "blob:"].includes(s)) return TEXT.scheme(s, method);
    // A blob: URL passes only with an http(s) inner origin (C11); blob:chrome-extension://, blob:null/ and blob:file:// do not.
    if (s === "blob:" && !/^blob:https?:\/\//i.test(p.url)) return TEXT.scheme(s, method);
  }
  // A new tab opens only about:blank or an http(s) URL (C10's newTab); a client navigates it to a data: or blob: URL after.
  if (method === "Target.createTarget" && p.url && p.url !== "about:blank") {
    const s = schemeOf(String(p.url));
    if (s !== "http:" && s !== "https:") return TEXT.scheme(s, method);
  }
  return null;
}

/**
 * The refusal text of a call on any session, or null. `onPage` is true for a page session (a tab or a child of it). `floor`:
 * the receiver confirmed the merge guard's floor on the current link (C11, the merge guard).
 */
export function refusal(method: string, params: any, onPage: boolean, o: { floor?: boolean } = {}): string | null {
  const p = params ?? {};
  const domain = method.split(".")[0];
  if (method === "Target.createBrowserContext") return TEXT.newContext;
  // Chrome's approval path (board ab-jzg Q2: never): these need "Allow remote debugging?", which Chrome refuses to an extension.
  if (domain === "Profiler") return `${NA}JS coverage and profiling (${method})${APPROVAL}`;
  if (domain === "HeapProfiler") return `${NA}heap profiling and page.requestGC() (${method})${APPROVAL}`;
  if (method === "Security.setIgnoreCertificateErrors") return `${NA}ignoreHTTPSErrors (${method})${APPROVAL}`;
  if (domain === "ServiceWorker") return `${NA}service workers (${method})${APPROVAL}`;
  if (domain === "SystemInfo") return `${NA}system information (${method})${APPROVAL}`;
  if (domain === "Tracing" && !onPage) return `${NA}browser-wide tracing (${method}). Trace a page: browser.startTracing(page).`;
  // PWA (board ab-t30.29): an installed app's install from a bundle file and its launch with local files.
  if (domain === "Extensions" || domain === "PWA" || method === "Target.exposeDevToolsProtocol" || method === "Network.setRequestInterception") return TEXT.generic(method);
  // The merge guard (board ab-v16.99; C11, the merge guard): while the receiver gives no floor, a page's Content Security
  // Policy stays in force, so on GitHub only GitHub's own scripts run in a worker (its worker-src). With the floor, a shared or
  // a service worker's write has no tab and the floor blocks it, and a dedicated worker's request goes through the tab's own
  // session: the call goes to Chrome as before (review-125 note A).
  if (method === "Page.setBypassCSP" && p.enabled === true && !o.floor) return TEXT.generic(method);
  const cookies = cookieRefusal(method, p);
  if (cookies) return cookies;
  const url = urlRefusal(method, p);
  if (url) return url;
  // Page marks (board ab-jzg Q3: refuse), in the page's main world only: an isolated world (a worldName or an
  // executionContextName that is not empty) passes, because Playwright sends its utility world's script on every
  // frame. An executionContextId alone is refused: the model cannot tell which world it names.
  if (method === "Page.addScriptToEvaluateOnNewDocument" && !p.worldName) return TEXT.mainWorldScript;
  if (method === "Runtime.addBinding" && !p.executionContextName) return TEXT.mainWorldBinding;
  return null;
}

/**
 * The execution context of a V8 object id or call-frame id, or null. V8 writes both as "<isolate>.<context>.<n>"
 * (v8/src/inspector/remote-object-id.cc: the injected script's id is its context's id), so an object's id names its
 * world.
 */
export function contextOfObject(id: string): number | null {
  const m = /^-?\d+\.(\d+)\.\d+$/.exec(id);
  return m ? Number(m[1]) : null;
}

/**
 * The execution contexts that a client's call names (board ab-v16.80; review-68c note 3): a contextId or an
 * executionContextId (Runtime.evaluate, Runtime.callFunctionOn, DOM.resolveNode, Runtime.compileScript, ...), and the
 * context of each object id and call-frame id (objectId, a name that ends in ObjectId, callFrameId), at the call's top
 * level and in its objects and lists down to 3 levels (Runtime.callFunctionOn's arguments, Debugger.setVariableValue's
 * newValue). The model refuses such a call into its own isolated world (Model.sendNow).
 */
export function contextsNamed(params: any): number[] {
  const out: number[] = [];
  const walk = (v: any, depth: number): void => {
    if (!v || typeof v !== "object" || depth > 3) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    for (const [k, x] of Object.entries(v)) {
      if (k === "contextId" || k === "executionContextId") { if (Number.isInteger(x)) out.push(x as number); }
      else if ((k === "objectId" || k === "callFrameId" || k.endsWith("ObjectId")) && typeof x === "string") { const c = contextOfObject(x); if (c !== null) out.push(c); }
      else walk(x, depth + 1);
    }
  };
  walk(params, 0);
  return out;
}

/** The host of a URL that passed urlRefusal (http:, https:, or blob: with an http(s) inner origin); the URL itself when it does not parse. */
function hostOf(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "blob:" ? new URL(url.slice("blob:".length)).hostname : u.hostname;
  } catch { return url; }
}

/**
 * Layer 1 of the guard (C11's refusals; the per-scope design, section 6): the host of a call that the connection's
 * scope's list (`entries`; null: the scope has no list) does not cover, or null. It names a Target.createTarget with
 * an http(s) `url`, a Page.navigate of a tab's main frame with an http(s) URL or a blob: URL with an http(s)
 * inner origin, and on any session a Network.loadNetworkResource or a Fetch.continueRequest with such a `url` (that URL
 * only: Chrome's loader follows each redirect of a Network.loadNetworkResource, and no rule of Chrome's sees a hop).
 * `mainFrameId` is the tab's own target id on a page session of the tab itself (null: not known yet,
 * so every navigation there counts as the main frame's), and undefined on any other session: a frame's navigation is
 * not refused (O11), nor a navigation on a child session (a frame or a worker of the tab). A Page.navigate with no
 * frameId, or with the frameId of the tab's own target (Playwright's goto sends it), is the main frame's. Other client
 * actions still navigate as the page does (Runtime.evaluate, input on a link, Page.reload): DNR and the receiver's
 * guard cover them. Call it after refusal(): the schemes that this does not name are refused there. `addresses`: the
 * scope's addresses (C4), each of which covers exactly its own IP host.
 */
export function offList(method: string, params: any, entries: readonly string[] | null, mainFrameId: string | null | undefined, addresses: readonly string[] = []): string | null {
  const p = params ?? {};
  let url: string | undefined;
  if (method === "Target.createTarget") url = p.url ? String(p.url) : undefined;
  else if (method === "Page.navigate" && mainFrameId !== undefined && (!p.frameId || mainFrameId === null || p.frameId === mainFrameId)) url = typeof p.url === "string" ? p.url : undefined;
  else if (method === "Network.loadNetworkResource" || method === "Fetch.continueRequest") url = typeof p.url === "string" ? p.url : undefined;
  if (url === undefined || url === "about:blank") return null;
  const scheme = schemeOf(url);
  if (scheme !== "http:" && scheme !== "https:" && !(scheme === "blob:" && /^blob:https?:\/\//i.test(url))) return null;
  const host = hostOf(url);
  // covers(): a blanket scope's "*" covers each host of the blanket host class (scopes.ts; board ab-4wh.3).
  const covered = (!!entries && covers(entries, host)) || addressHostCovers(addresses, host);
  return covered ? null : host;
}

/**
 * The blanket scope's texts (C11, the blanket profile; board ab-4wh.3): layer 1's text of a host outside the public host
 * class (or of the box's own names, or of a name whose address is private), the permission grants (the receiver's
 * contentSettings check uses the lists' union, which is empty in the blanket Chrome, so the model refuses each grant),
 * and the stored sign-ins. They stand here, after the refusals (C11 names line 132 of this file).
 */
export const BLANKET_TEXT = {
  notPublic: (host: string) => `Not allowed: ${host} is not a public host name. A session with a blanket approval opens public host names only: no IP address, no localhost, no single-label name, no name under .local, .internal, .home.arpa or .localdomain, and no name of this box.`,
  grants: `${NA}permission grants in a session with a blanket approval.`,
  signIns: "Stored sign-ins do not work for a session with a blanket approval.",
};

/** Layer 1's text of a repo profile's "*" scope (C11, the repo profiles, the access). */
export const REPO_TEXT = {
  notPublic: (host: string) => `Not allowed: ${host} is not a public host name. The agent browser opens public host names only: no IP address, no localhost, no single-label name, no name under .local, .internal, .home.arpa or .localdomain, and no name of this box.`,
  grantNoOrigin: `${NA}a permission grant with no origin in a repo's browser; give the origin of the site.`,
};

/**
 * Layer 1 of a blanket scope (C11, the blanket profile; board ab-4wh): the host of a client's call that loads a URL
 * (Page.navigate of any frame, Network.loadNetworkResource, Fetch.continueRequest with a `url`, Target.createTarget with
 * a `url`) whose host is outside the public host class, or null. Call it after refusal(): an http(s) URL, or a blob: URL
 * with an http(s) inner origin, is judged; every other scheme that passed the scheme rules (data:, about:blank) has no
 * host to judge. A host that one of the scope's `addresses` names passes (C4: a repo profile's "*" scope).
 */
export function outsideClass(method: string, params: any, entries: readonly string[] | null = null, addresses: readonly string[] = []): string | null {
  const host = loadedHost(method, params);
  if (host === null) return null;
  // The blanket list (with its excluded names: the box's own), else the class alone ("*", host-class.ts's ANY_HOST).
  return covers(entries ?? ["*"], host) || addressHostCovers(addresses, host) ? null : host;
}

/**
 * The host that a client's call loads (Page.navigate of any frame, Network.loadNetworkResource, Fetch.continueRequest
 * with a `url`, Target.createTarget with a `url`): of an http(s) URL, or of a blob: URL's http(s) inner origin; else null.
 * The URL parser makes it canonical (an IPv4 literal in any spelling is a dotted quad).
 */
export function loadedHost(method: string, params: any): string | null {
  const p = params ?? {};
  if (!LOADS_URL.has(method) && method !== "Target.createTarget") return null;
  if (typeof p.url !== "string" || p.url === "about:blank") return null;
  const s = schemeOf(p.url);
  if (s !== "http:" && s !== "https:" && !(s === "blob:" && /^blob:https?:\/\//i.test(p.url))) return null;
  return hostOf(p.url);
}

export type Route = "model" | "chrome" | { refused: string };

/**
 * The call that the model answers itself, on a page session, when each page has a window of its own (Linux; the
 * anti-detect design, docs/research/2026-11-05-anti-detect-drive.md, step 2). A page in a window draws without focus
 * emulation, and focus emulation makes a page report "visible" and the focus that it does not have. Playwright sends
 * it for each page unless it connects with noDefaults.
 */
export const FOCUS_EMULATION = "Emulation.setFocusEmulationEnabled";
/**
 * The client's mark of a secret (C11, the input stage, the paste; board ab-t30.22): `{enabled: true}` on the tab's own
 * page session marks the tab's texts as secrets, which the stage never pastes, until `{enabled: false}` or the stage
 * forgets the tab. The model answers it (the one AgentBrowser.* call on a page session); it never reaches Chrome.
 */
export const SECRET_INPUT = "AgentBrowser.setSecretInput";

/**
 * Where a call goes. `child`: the call is a Target.detachFromTarget of a child session (a frame or a worker) of the
 * page's tab. `windowPerPage`: each page has a window of its own (Linux), and the model answers FOCUS_EMULATION. `act`:
 * the model has the sign-in act (the service's), so it answers SIGN_IN_METHODS on the root and on a browser session.
 */
export function route(method: string, params: any, onPage: boolean, o: { child?: boolean; windowPerPage?: boolean; act?: boolean; floor?: boolean } = {}): Route {
  const refused = refusal(method, params, onPage, { floor: o.floor });
  if (refused) return { refused };
  // A page call on the root or a browser session names no tab. The sign-in act's methods: only a model with the act.
  if (!onPage) return MODEL_SET.has(method) || (o.act && SIGN_IN_METHODS.has(method)) ? "model" : { refused: TEXT.generic(method) };
  if (o.windowPerPage && method === FOCUS_EMULATION) return "model";
  if (method === "Target.setAutoAttach" || (method === "Target.getTargetInfo" && !params?.targetId) || (method === "Target.detachFromTarget" && o.child)) return "chrome";
  if (PAGE_MODEL_SET.has(method) || method === SECRET_INPUT) return "model";
  // The sign-in act's domain (C11's table, from stage 1e): refused on a page session, so it never reaches Chrome
  // (board ab-v16.97.1, review-112 B6).
  if (method.startsWith("Browser.") || method.startsWith("Target.") || method.startsWith("AgentBrowser.")) return { refused: TEXT.generic(method) };
  return "chrome";
}

const HEADER_KEYS = new Set(["headers", "requestHeaders", "responseHeaders"]);
const COOKIE_LISTS = new Set(["associatedCookies", "blockedCookies", "exemptedCookies"]);
const COOKIE_LINE = /^((?:set-)?cookie):[^\r\n]*/gim;

/** The domains whose events and results carry cookie values. */
export const hidesCookies = (method: string) => /^(Network|Fetch|Audits)\./.test(method);

/** A copy of a Network, Fetch or Audits event or result with every cookie value replaced by the marker, at any depth. */
export function hideCookies(v: any): any {
  if (Array.isArray(v)) return v.map(hideCookies);
  if (!v || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if (HEADER_KEYS.has(k) && Array.isArray(x)) out[k] = x.map((h) => (h && ANY_COOKIE.test(String(h.name)) ? { ...h, value: COOKIE_MARKER } : h));
    else if (HEADER_KEYS.has(k) && x && typeof x === "object") out[k] = Object.fromEntries(Object.entries(x).map(([n, val]) => [n, ANY_COOKIE.test(n) ? COOKIE_MARKER : val]));
    else if ((k === "headersText" || k === "requestHeadersText") && typeof x === "string") out[k] = x.replace(COOKIE_LINE, `$1: ${COOKIE_MARKER}`);
    else if (k === "rawCookieLine") out[k] = COOKIE_MARKER;
    else if (COOKIE_LISTS.has(k)) out[k] = [];
    else out[k] = hideCookies(x);
  }
  return out;
}

/** A CDP mouse press reports pointer pressure 0, a real mouse 0.5 (the Chrome comparison, section 3): a press with no force gets 0.5. */
export function withForce(method: string, params: any): any {
  if (method !== "Input.dispatchMouseEvent" || !params || params.force !== undefined) return params;
  if (params.type === "mousePressed" || (params.type === "mouseMoved" && params.buttons)) return { ...params, force: 0.5 };
  return params;
}

/** Playwright's utility-script function that focuses an element (startsAction): its whole text, as Playwright sends it. */
export const PLAYWRIGHT_FOCUS = /^\(\[injected\b[^\]]*\]\)\s*=>\s*injected\.focusNode\([^)]*\)\s*$/;

/**
 * An input that starts an action, as a person's press or key does: before it the model brings the page's window
 * forward (Linux; the anti-detect design, step 5). On Linux Chrome raises a window for a press in it, but not for
 * keys: a key into a window that is not focused gives its page the focus while another page keeps it. Moves, wheel
 * events, releases and key-ups follow the start and need no window of their own.
 *
 * Playwright's focus of an element counts too: its injected focusNode (Playwright 1.64.1: locator.pressSequentially,
 * press and type; focus calls it too) moves the caret of an input to its start when document.hasFocus() is false, so
 * it would type at the start of a field whose window lost the focus. Playwright sends the text of its utility-script
 * function, `([injected, node, ...]) => injected.focusNode(...)`, as a string argument of Runtime.callFunctionOn
 * (PLAYWRIGHT_FOCUS). The rule depends on those internal names: if Playwright renames them, the caret moves to the
 * start again, and nothing else changes.
 */
export function startsAction(method: string, params: any): boolean {
  if (method === "Input.insertText") return true;
  if (method === "Runtime.callFunctionOn") return Array.isArray(params?.arguments) && params.arguments.some((a: any) => typeof a?.value === "string" && PLAYWRIGHT_FOCUS.test(a.value));
  if (method === "Input.dispatchMouseEvent") return params?.type === "mousePressed";
  if (method === "Input.dispatchKeyEvent") return params?.type === "keyDown" || params?.type === "rawKeyDown" || params?.type === "char";
  if (method === "Input.dispatchTouchEvent") return params?.type === "touchStart";
  return false;
}

/** A command that waits for a promise: after a timeout the model leaves its tab attached (C10). */
export const awaitsPromise = (method: string, params: any) =>
  method === "Runtime.awaitPromise" || ((method === "Runtime.evaluate" || method === "Runtime.callFunctionOn") && params?.awaitPromise === true);

export const isTimeout = (e: unknown) => e instanceof BridgeError && e.message === "timeout";

/** The CDP error for a failed bridge request of a client's call: C11's texts for the bridge's own errors, else Chrome's error. */
export function cdpError(method: string, e: unknown): { code: number; message: string } {
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof BridgeError) {
    if (message === "timeout") return { code: -32000, message: `The agent browser did not answer ${method} in ${e.wait / 1000} s.` };
    if (message === "too large") return { code: -32000, message: `The answer of ${method} is larger than the agent browser's link allows (128 MiB).` };
    if (message === REQUEST_TOO_LARGE) return { code: -32000, message: `The command is too large for the agent browser: ${method}.` };
    // chrome.debugger gives a CDP error as its JSON text.
    try {
      const j = JSON.parse(message);
      if (typeof j?.message === "string") return { code: typeof j.code === "number" ? j.code : -32000, message: j.message };
    } catch { /* plain text */ }
  }
  return { code: -32000, message };
}

/** The model's action for an event that was too large for the link (C10's bridge.tooLarge), so that the page never waits for an answer. */
export function tooLargeAction(ev: { of?: string; method?: string; requestId?: string }): [string, object] | null {
  if (ev.of !== "debugger.onEvent") return null;
  if (ev.method === "Fetch.requestPaused") return ["Fetch.continueRequest", { requestId: ev.requestId }];
  if (ev.method === "Fetch.authRequired") return ["Fetch.continueWithAuth", { requestId: ev.requestId, authChallengeResponse: { response: "CancelAuth" } }];
  if (ev.method === "Page.javascriptDialogOpening") return ["Page.handleJavaScriptDialog", { accept: false }];
  return null;
}
