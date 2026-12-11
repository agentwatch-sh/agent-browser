// The pure rules of the sign-in act (contract C11, "The sign-in act"; the stored sign-ins design,
// docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md, sections 7.4 to 7.8; board ab-v16.97.4, stage 1e
// part 2): the forms of the password, the guard's decision for one paused request, the form rules on a read of the
// page, the outcome, the window's place, the move's payload (C2), and the rate of the refusal ends (C12's `sign_in`
// event). No function here logs, and no error text holds a value: the act (act.ts) gives only C11's texts.

import { domainToUnicode } from "node:url";
import { covers } from "../../relay/scopes.ts";

/** C11's result codes and texts of the sign-in act (what the agent sees). The act fills in `<name>` and `<host>`; actText fills in `<page>`. */
export const ACT_TEXT = {
  remote: "Stored sign-ins work only for sessions of this box.",
  no_such_name: "There is no stored sign-in named <name> for this repo.",
  not_allowed: "Not allowed: <host> is not on the allowlist",
  locked: "The stored sign-ins are locked. The operator unlocks them in the Browser pane.",
  cannot_open: "The stored sign-in cannot be opened. The operator adds it again.",
  stopped: "The site did not accept this stored sign-in three times. The operator checks it in the Browser pane.",
  hour_limit: "This stored sign-in was used often in the last hour. Try again later.",
  busy: "Another sign-in runs now. Try again in a minute.",
  private_window: "Another private window is open in the agent browser.",
  no_window: "The agent browser could not open the sign-in window.",
  other_origin: "The sign-in page is on another origin than the stored sign-in names. The agent browser read the page <page>.",
  password_fields: "The page has more than one password field. The agent browser read the page <page>.",
  no_form: "There is no sign-in form that the agent browser can fill. The agent browser read the page <page>.",
  form_target: "The sign-in form sends to another place than the stored sign-in names. The agent browser read the page <page>.",
  open_connection: "The sign-in page keeps a connection to another site open.",
  type_watch: "The page showed the password field as text, so the agent browser ended the sign-in.",
  rules: "The agent browser could not hold the sign-in's rules.",
  window: "The agent browser could not move the sign-in window off the screen.",
  popup: "The sign-in page opened another window, so the agent browser ended the sign-in.",
  not_accepted: "The site did not accept the stored sign-in.",
  second_factor: "The site asks for a second factor. The agent browser cannot answer it: ask the operator.",
  off_list: "The site went to a host on no list after the sign-in.",
  timeout: "The site did not finish the sign-in in 30 s.",
  lost: "The agent browser lost the sign-in window before the sign-in finished.",
  leak: "The site keeps the password where its pages can read it, so the agent browser did not keep the sign-in.",
  move: "The sign-in worked, but the agent browser could not move it to your tabs.",
} as const;
/** A refusal's result code (C11's table; `not_ready` gives the readiness's own text). */
export type ActResult = keyof typeof ACT_TEXT | "not_ready" | "signed_in";
/** Check 7's `busy` while a triggered job holds the one private window (C11, the one private window): no wait. */
export const ACT_JOB_TEXT = "A triggered job uses the agent browser's private window now. Try again in a minute.";

/** Check 7's `busy` while PageFetch's fetch window holds the one private window (C11, the one private window): no wait. */
export const ACT_FETCH_TEXT = "PageFetch uses the agent browser's private window now. Try again in two minutes.";

/** The success's text for the CLI and the MCP tool (C11, what the agent sees). */
export const signedInText = (origin: string) => `Signed in to ${origin}. Your tabs of this site were closed for the sign-in; open the site again: it loads signed in.`;

/** The last sentence of a form rule's refusal (C11, what the agent sees). */
const PAGE_SENTENCE = " The agent browser read the page <page>.";
/** C11's `<page>`: a longer path is cut to this many characters, at a whole escape, and ends in `...`. */
export const PAGE_PATH_MAX = 200;

/**
 * C11's `<page>` of a page that the form rules read: its origin and its encoded path (no query, fragment or user info),
 * the path cut at PAGE_PATH_MAX; null for a page that is not on http or https, for a check that cannot run (an escape
 * or a punycode host that does not decode), for a value outside printable ASCII, and for a page whose origin and path
 * hold one of `values` (pageHolds).
 */
export function pageText(href: string, values: readonly string[]): string | null {
  try {
    const u = new URL(href);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const host = domainToUnicode(u.hostname);
    if (!host) return null;
    const decoded = `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}${u.pathname.split("/").map((seg) => decodeURIComponent(seg)).join("/")}`;
    if (pageHolds([u.origin + u.pathname, decoded], values)) return null;
    if (u.pathname.length <= PAGE_PATH_MAX) return u.origin + u.pathname;
    return `${u.origin}${u.pathname.slice(0, PAGE_PATH_MAX).replace(/%[0-9A-Fa-f]?$/, "")}...`;
  } catch { return null; }
}

// C11, `<page>`.
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

function caseForms(value: string): string[] {
  const at = value.lastIndexOf("@");
  return [value, value.toLowerCase(), value.toUpperCase(), ...(at >= 0 ? [value.slice(0, at) + value.slice(at).toLowerCase()] : [])];
}

function pageHolds(texts: readonly string[], values: readonly string[]): boolean {
  if (!values.every((v) => PRINTABLE_ASCII.test(v))) return true;
  const forms = [...new Set(values.flatMap(caseForms).flatMap((v) => passwordForms(v)).map((f) => f.toLowerCase()))];
  // NFKD gives `I` and U+0307 for `İ`, and a tr-TR site gives `ı` for `I`.
  const pages = texts.flatMap((t) => [t.toLowerCase(), t.normalize("NFKD").replace(/\p{Default_Ignorable_Code_Point}/gu, "").toLowerCase().replace(/i\u0307/g, "i").replace(/\u0131/g, "i")]);
  return pages.some((p) => forms.some((f) => p.includes(f)));
}

/** A text of C11's table with `<page>` filled in; with no page, a text that names one ends after its first sentence. */
export function actText(result: keyof typeof ACT_TEXT, page: string | null): string {
  const text: string = ACT_TEXT[result];
  if (!text.endsWith(PAGE_SENTENCE)) return text;
  if (page === null) return text.slice(0, -PAGE_SENTENCE.length);
  // Not String.replace: a path may hold `$&` or `$'`, which a replacement string reads as a pattern.
  return text.split("<page>").join(page);
}

// ---------------------------------------------------------------- the forms of the password (design 7.6)

/** The spellings of `"` and of `'` that HTML escapers in common use write (`&`, `<` and `>` have one each). */
const HTML_QUOTES = { '"': ["&quot;", "&#34;"], "'": ["&#39;", "&#x27;", "&#039;", "&apos;"] } as const;
const codeOf = (c: string) => c.codePointAt(0)!;
/** A character outside ASCII as it is, or as a decimal, a lowercase hexadecimal or an uppercase hexadecimal numeric reference. */
const WIDE: readonly ((c: string) => string)[] = [(c) => c, (c) => `&#${codeOf(c)};`, (c) => `&#x${codeOf(c).toString(16)};`, (c) => `&#x${codeOf(c).toString(16).toUpperCase()};`];
const hex4 = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
const HEX4 = (c: string) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;

/**
 * The forms in which the guard, the hiding and the leak check look for the password: plain, URL-encoded (as
 * encodeURIComponent and as a form body), JSON-escaped, base64 and base64url (with no padding, so a value inside a longer
 * text matches too); and the escapes of a page's own text: HTML-escaped (`&amp;`, `&lt;`, `&gt;`; `"` as `&quot;` or
 * `&#34;`; `'` as `&#39;`, `&#x27;`, `&#039;` or `&apos;`; each character outside ASCII as it is or as a numeric
 * reference), each character as a decimal or a hexadecimal numeric reference (lowercase or uppercase), and JSON with `\/`
 * for `/`, with `\uXXXX` for each character outside ASCII (lowercase or uppercase), and with `\u003c`, `\u003e`, `\u0026`
 * and `\u0027` (an HTML-safe encoder, lowercase or uppercase). Each form once; an empty value has none.
 */
export function passwordForms(password: string): string[] {
  if (!password) return [];
  const b64 = Buffer.from(password, "utf8").toString("base64").replace(/=+$/, "");
  const b64u = Buffer.from(password, "utf8").toString("base64url");
  const form = new URLSearchParams({ x: password }).toString().slice(2);
  const json = JSON.stringify(password).slice(1, -1);
  const chars = [...password];
  const html: string[] = [];
  for (const dq of HTML_QUOTES['"']) for (const sq of HTML_QUOTES["'"]) for (const wide of WIDE) {
    html.push(chars.map((c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? dq : c === "'" ? sq : codeOf(c) > 0x7f ? wide(c) : c)).join(""));
  }
  const numeric = WIDE.slice(1).map((f) => chars.map(f).join(""));
  const ascii = json.replace(/[^\x00-\x7f]/g, hex4), ASCII = json.replace(/[^\x00-\x7f]/g, HEX4);
  const slash = (t: string) => t.replace(/\//g, "\\/");
  const htmlSafe = (t: string, h: (c: string) => string) => t.replace(/[<>&']/g, h);
  return [...new Set([password, encodeURIComponent(password), form, json, b64, b64u, ...html, ...numeric,
    slash(json), ascii, slash(ascii), ASCII, slash(ASCII), htmlSafe(json, hex4), htmlSafe(ascii, hex4), htmlSafe(json, HEX4), htmlSafe(ASCII, HEX4)])].filter((s) => s.length > 0);
}

/** `text` holds the password in one of its forms (passwordForms), also after a percent-decoding of `text` (a URL that Chrome encoded). */
export function holdsPassword(text: string, password: string): boolean {
  if (!text || !password) return false;
  const forms = passwordForms(password);
  if (forms.some((f) => text.includes(f))) return true;
  let decoded: string;
  try { decoded = decodeURIComponent(text.replace(/\+/g, " ")); } catch { return false; }
  return decoded !== text && forms.some((f) => decoded.includes(f));
}

// ---------------------------------------------------------------- the guard (design 7.6; C11, the block and the guard)

/** A request that Fetch paused at the request stage, as Fetch.requestPaused gives it. */
export type PausedRequest = { url: string; method?: string; postData?: string; hasPostData?: boolean; postDataEntries?: { bytes?: string }[] };

/** An origin of a URL, or null. */
export function originOf(url: string): string | null {
  try { const o = new URL(url).origin; return o === "null" ? null : o; } catch { return null; }
}

/** The body of a paused request as Chrome gives it: postData, else its entries joined; null when it has a body that Chrome does not give. */
export function bodyOf(r: PausedRequest): string | null {
  if (typeof r.postData === "string") return r.postData;
  if (Array.isArray(r.postDataEntries) && r.postDataEntries.length && r.postDataEntries.every((e) => typeof e?.bytes === "string")) {
    return r.postDataEntries.map((e) => Buffer.from(e.bytes!, "base64").toString("utf8")).join("");
  }
  return r.hasPostData ? null : "";
}

/**
 * The guard's decision for one paused request of the act tab: `fail` when its URL holds the password (any origin), or
 * when its origin is not in `send_to` and its body holds the password or Chrome does not give its body; else `continue`.
 */
export function guardDecision(r: PausedRequest, sendTo: readonly string[], password: string): "fail" | "continue" {
  if (holdsPassword(r.url, password)) return "fail";
  const origin = originOf(r.url);
  if (origin !== null && sendTo.includes(origin)) return "continue";
  const body = bodyOf(r);
  if (body === null || holdsPassword(body, password)) return "fail";
  return "continue";
}

// ---------------------------------------------------------------- the form rules (design 7.4; C11's form rules 1 to 4)

/** One input of the main frame as the act's read gives it (page.ts, READ_PAGE). `form`: the index of its form, or null. */
export type FieldRead = {
  i: number; type: string; visible: boolean; enabled: boolean; form: number | null; autocomplete: string; name: string; id: string;
  maxLength: number; box: { x: number; y: number; w: number; h: number };
};
/** The read of the page: the main frame's URL and origin, its inputs in document order, its forms, and whether a frame holds a password field. */
export type PageRead = { href: string; origin: string; fields: FieldRead[]; forms: { method: string; action: string }[]; framePassword: boolean };

export const USER_TYPES: ReadonlySet<string> = new Set(["text", "email", "tel"]);
export const isPassword = (f: FieldRead) => f.type === "password" && f.visible && f.enabled;
export const isUser = (f: FieldRead) => USER_TYPES.has(f.type) && f.visible && f.enabled;
/** A field for a code (design 7.7): autocomplete one-time-code, or a name or id with otp, totp, 2fa, mfa or code and a maxlength of 4 to 10. */
export const isCode = (f: FieldRead) => f.visible && f.enabled && f.type !== "password" && f.type !== "hidden"
  && (f.autocomplete.split(/\s+/).includes("one-time-code") || (/(otp|totp|2fa|mfa|code)/i.test(`${f.name} ${f.id}`) && f.maxLength >= 4 && f.maxLength <= 10));

/** The form rules' answer: a refusal, a two-step sign-in (its username field), or the fields to fill. */
export type FormPlan = { refused: "other_origin" | "password_fields" | "no_form" | "form_target" }
  | { step: FieldRead }
  | { user: FieldRead | null; password: FieldRead; form: number | null };

/**
 * C11's form rules 1 to 4 on a read: (1) the main frame's origin is the record's; (2) exactly one visible, enabled password
 * field, else with none and exactly one visible username field a two-step sign-in (when `stepDone` is false); (3) the
 * username field in the password field's form, before it, `autocomplete="username"` or `type="email"` first, else the
 * nearest one before it (none for an empty username, and none needed after the first step); (4) a password field in a
 * form: its method is post and its action's origin is in `send_to`. A password field in a frame only: no form.
 */
export function formPlan(read: PageRead, record: { origin: string; send_to: readonly string[] }, o: { username: boolean; stepDone: boolean }): FormPlan {
  if (read.origin !== record.origin) return { refused: "other_origin" };
  const passwords = read.fields.filter(isPassword);
  if (passwords.length > 1) return { refused: "password_fields" };
  if (passwords.length === 0) {
    const users = read.fields.filter(isUser);
    if (!o.stepDone && o.username && users.length === 1 && !read.framePassword) return { step: users[0] };
    return { refused: "no_form" };
  }
  const pw = passwords[0];
  let user: FieldRead | null = null;
  if (o.username && !o.stepDone) {
    const before = read.fields.filter((f) => isUser(f) && f.form === pw.form && f.i < pw.i);
    user = before.find((f) => f.autocomplete.split(/\s+/).includes("username")) ?? before.find((f) => f.type === "email") ?? before.at(-1) ?? null;
    if (!user) return { refused: "no_form" };
  }
  if (pw.form !== null) {
    const form = read.forms[pw.form];
    if (!form || form.method.toLowerCase() !== "post") return { refused: "form_target" };
    const action = originOf(form.action);
    if (action === null || !record.send_to.includes(action)) return { refused: "form_target" };
  }
  return { user, password: pw, form: pw.form };
}

/** A host of a ws:, wss: or WebTransport URL, or null. */
export function hostOf(url: string): string | null {
  try { return new URL(url).hostname || null; } catch { return null; }
}

/** C11's form rule 6: the hosts of the open WebSocket and WebTransport sessions that are outside the hosts of `send_to`. */
export function openOutside(urls: Iterable<string>, sendTo: readonly string[]): string[] {
  const hosts = new Set(sendTo.map(hostOf).filter((h): h is string => h !== null));
  const out: string[] = [];
  for (const u of urls) { const h = hostOf(u); if (h === null || !hosts.has(h)) out.push(h ?? ""); }
  return out;
}

// ---------------------------------------------------------------- the outcome (design 7.7)

/** The scope's list covers the host; a repo profile's list "*" covers each host of the class that is no name of the box (C11, the access). */
export const listCovers = (entries: readonly string[], host: string) => covers(entries, host);

/**
 * The outcome after the settle: a final host that the scope's list does not cover (also an error page of a blocked
 * navigation, whose unreachable URL counts, and about:blank, where the list's guard sends a page off its list), a visible
 * password field (not accepted), a field for a code with no password field (a second factor), else signed in.
 */
export function outcomeOf(read: PageRead, entries: readonly string[]): "signed_in" | "not_accepted" | "second_factor" | "off_list" {
  let host: string | null = null;
  try { const u = new URL(read.href); host = u.protocol === "http:" || u.protocol === "https:" ? u.hostname : null; } catch { host = null; }
  if (host === null || !listCovers(entries, host)) return "off_list";
  if (read.fields.some(isPassword)) return "not_accepted";
  if (read.fields.some(isCode)) return "second_factor";
  return "signed_in";
}

// ---------------------------------------------------------------- the window's place (design 7.3)

/** The window lies wholly outside the screen's area: no pixel of it is on the screen. */
export function outsideScreen(w: { left?: unknown; top?: unknown; width?: unknown; height?: unknown }, screen: { width: number; height: number }): boolean {
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : NaN);
  const [l, t, wd, h] = [n(w.left), n(w.top), n(w.width), n(w.height)];
  if ([l, t, wd, h].some(Number.isNaN)) return false;
  return l >= screen.width || t >= screen.height || l + wd <= 0 || t + h <= 0;
}

// ---------------------------------------------------------------- the leak check and the move (design 7.8)

/** A cookie of C2 (C4's act_cookies answers in this form). */
export type C2Cookie = Record<string, unknown> & { name: string; value: string; domain: string };

/** The leak check: a cookie value or a localStorage value (or key) holds the password in one of its forms (passwordForms). */
export function leaks(cookies: readonly C2Cookie[], local: Readonly<Record<string, string>>, password: string): boolean {
  return cookies.some((c) => holdsPassword(String(c.value), password))
    || Object.entries(local).some(([k, v]) => holdsPassword(k, password) || holdsPassword(v, password));
}

/** The move's C2 payload: the credential's host as `domain`, its origin, the origin with the path `/`, the cookies, and localStorage. */
export function movePayload(origin: string, cookies: readonly C2Cookie[], local: Readonly<Record<string, string>>): Record<string, unknown> {
  const host = new URL(origin).hostname;
  return { v: 1, domain: host, origin, url: `${origin}/`, cookies: cookies.map((c) => ({ ...c })), storage: { local: { ...local }, session: {}, idb: [], caches: [] } };
}

// ---------------------------------------------------------------- the rate of the refusal ends (C12; PR #112's open point 11)

/** The refusal ends of one scope in any 60 s, and the time between two ends past that. */
export const REFUSALS_PER_MINUTE = 10;
export const REFUSAL_WINDOW_MS = 60_000;

/**
 * The rate of the refusal ends (an `end` with no `start`): at most 10 for one scope in any 60 s. A further one is not
 * sent, and it is counted. The next refusal end of the scope that goes after such ones carries `dropped`, their number,
 * and it goes only when at least 60 s have passed since the scope's last refusal end that went. `take` answers whether
 * the end goes, and its `dropped` (0: no field).
 */
export class RefusalRate {
  private readonly scopes = new Map<string, { sent: number[]; dropped: number; last: number }>();
  take(scope: string, now: number): { send: boolean; dropped: number } {
    let s = this.scopes.get(scope);
    if (!s) this.scopes.set(scope, (s = { sent: [], dropped: 0, last: -Infinity }));
    s.sent = s.sent.filter((t) => now - t < REFUSAL_WINDOW_MS);
    const go = s.dropped === 0 ? s.sent.length < REFUSALS_PER_MINUTE : now - s.last >= REFUSAL_WINDOW_MS;
    if (!go) { s.dropped++; return { send: false, dropped: 0 }; }
    const dropped = s.dropped;
    s.dropped = 0; s.last = now; s.sent.push(now);
    // Keep the map small: a scope with nothing in its window and nothing dropped holds no state.
    for (const [k, v] of this.scopes) if (k !== scope && v.dropped === 0 && v.sent.every((t) => now - t >= REFUSAL_WINDOW_MS)) this.scopes.delete(k);
    return { send: true, dropped };
  }
}

// ---------------------------------------------------------------- type_secret (C11, type_secret)

/**
 * C11's texts of type_secret (what the agent sees, after `Not typed: `). `<name>` is the asked name, `<host>` a host of
 * the record, `<field>` the asked field, `<why>` the MCP's own text of a click that failed. The act's texts where they fit.
 */
export const TYPE_TEXT = {
  remote: ACT_TEXT.remote,
  arguments: "Give name (a stored sign-in's name), field (username or password) and target (the field's ref from the page snapshot).",
  tab_args: "With tab, give no target and no element: put the focus in the field in that tab first, then call with name, field and tab.",
  no_tab: "There is no such tab in this session: give the target id of a tab of this session's own scope.",
  no_such_name: ACT_TEXT.no_such_name,
  not_allowed: ACT_TEXT.not_allowed,
  no_mark: "The operator has not allowed typing for <name>: ask for it with sign-in-request.",
  locked: "The stored sign-ins are locked: ask the operator to unlock them in the Browser pane.",
  stopped: ACT_TEXT.stopped,
  hour_limit: ACT_TEXT.hour_limit,
  busy: "Another typing of this session runs now. Try again when it ends.",
  cannot_open: ACT_TEXT.cannot_open,
  empty: "The stored sign-in has no <field>, so the agent browser typed nothing.",
  short: "the stored value is too short to guard.",
  click: "The click on the field failed: <why>",
  tab: "The agent browser could not tell which tab of this session the click reached: try again with no other input of this session at the same time.",
  no_field: "The click put the focus in no input field: give the ref of the input field itself.",
  tab_no_field: "The focus of that tab is in no input field: put the focus in the input field in that tab first, then call again.",
  origin: "The field's frame or the tab's page is not on an origin of the stored sign-in, so the agent browser typed nothing.",
  not_password: "The field is not a password field: the agent browser types the password only into an input of type password.",
  not_username: "The field is not a username field: the agent browser types the username only into an input of type text, email or tel.",
  field_state: "The field is hidden, disabled or read-only, so the agent browser typed nothing.",
  no_focus: "The agent browser could not put the focus in the field without the focus of its window, so it typed nothing.",
  guard: "The agent browser could not write its file of watched tabs, or the tab is gone or hidden, so it typed nothing.",
  moved: "The focus left the field during the typing, so the agent browser ended the typing and emptied the field.",
  changed: "The page changed the field's type during the typing, so the agent browser ended the typing and emptied the field.",
  closed: "The typing ended early, and the agent browser could not find the typed value to take it out of the page, so it closes the tab.",
  lost: "The agent browser lost the tab before the typing finished.",
} as const;
/** A result of type_secret: `typed`, a key of TYPE_TEXT, or `not_ready` (the readiness's own text). */
export type TypeResult = keyof typeof TYPE_TEXT | "not_ready" | "typed";
/** The text that the agent sees after a typing (C11, type_secret). */
export const typedText = (field: string, name: string) => `Typed the ${field} of ${name} into the field. Until the tab closes, the agent browser shows the value as ${SECRET_MASK} where it finds it in what it passes back; a script in the page can still read it.`;
/** The shortest stored value that type_secret types (C11, type_secret): a shorter one would hide and stop too much. */
export const TYPE_MIN_CHARS = 4;
/** The text that a typed value's forms become in what a client gets (C11, type_secret). */
export const SECRET_MASK = "hidden-value";

/** The field kind of type_secret's rule 3: the password only into an input of type password, the username only into text, email or tel. */
export const fieldFits = (field: "username" | "password", type: string) => (field === "password" ? type === "password" : USER_TYPES.has(type));

/**
 * type_secret's guard (C11, type_secret, the guard): the act's guard with the typed value in place of the password, on what
 * a client's change adds (`r`'s body) at the place where it goes (`r.url`, never searched for the value): `fail` when that
 * origin is outside `send_to` and the body holds the value or is not given.
 */
export function typeGuardDecision(r: PausedRequest, sendTo: readonly string[], value: string): "fail" | "continue" {
  const origin = originOf(r.url);
  if (origin !== null && sendTo.includes(origin)) return "continue";
  const body = bodyOf(r);
  return body === null || holdsPassword(body, value) ? "fail" : "continue";
}

/** `text` with each of the value's forms (passwordForms) replaced by SECRET_MASK; the whole text when a form shows only after a percent-decoding. */
export function hideForms(text: string, value: string): string {
  if (!text || !value) return text;
  let out = text;
  for (const f of passwordForms(value).sort((a, b) => b.length - a.length)) if (out.includes(f)) out = out.split(f).join(SECRET_MASK);
  return holdsPassword(out, value) ? SECRET_MASK : out;
}

/** `bytes` with each of the value's forms (passwordForms, as UTF-8) overwritten by `*` in place, or null when they hold none. */
export function hideFormBytes(bytes: Buffer, value: string): Buffer | null {
  if (!value || bytes.length === 0) return null;
  let changed = false;
  for (const f of passwordForms(value)) {
    const needle = Buffer.from(f, "utf8");
    for (let at = bytes.indexOf(needle); at >= 0; at = bytes.indexOf(needle, at + needle.length)) { bytes.fill(0x2a, at, at + needle.length); changed = true; }
  }
  return changed ? bytes : null;
}
