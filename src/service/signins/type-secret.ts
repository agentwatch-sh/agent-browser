// type_secret, the operator's narrow use of the store (contract C11, type_secret; C12, the record's `agent_typing`). The
// agent drives a site's sign-in in its own tab; the service only types one stored value (the username or the password)
// into the field that the agent names, in one Input.insertText, so the value never goes into an argument, an answer, a
// log line or a transcript. The sign-in act (act.ts) stays as it is.
//
// The order (C11): the checks (the admission, the arguments, the readiness, the name and the scope's list, the mark,
// the store, the record, the stop and the hour, one typing of the scope at a time); the MCP's own browser_click of the
// element (the transport sends it), and the one tab of the scope that the click's press reached; the walk of the focus
// from the tab's main frame down to the field, in an isolated world of the service's own in each frame (rules 2 and 3);
// DOM.focus of the field and the focus read again (rule 8); the model's watch of the value (the guard of a client's
// change of a request, and the hiding: rule 4); one Input.insertText under the input lock, with the focus read again
// before and after it (rules 1 and 7: a page that records each input event sees no part of the value; a focus that moved
// empties the field, and takes the value out of the element that has the focus after it went); the audit line.
//
// The log rule (C11, C12): the one line names the scope, the credential, the field, the frame's origin and the result;
// never a value, a page's text, a URL path or a query.

import { randomBytes } from "node:crypto";
import { addressHostCovers } from "../../addresses.ts";
import type { SecretWatch } from "../../relay/secret-hide.ts";
import { listCovers, nameText } from "./act.ts";
import { granted } from "./store.ts";
import { fieldFits, hideFormBytes, hideForms, typeGuardDecision, TYPE_MIN_CHARS, TYPE_TEXT, typedText, USER_TYPES, type TypeResult } from "./act-rules.ts";
import type { RecordFields } from "./seal.ts";
import type { StoreState } from "./store.ts";

/** The first values (C11, type_secret). */
export const TYPE_LIMITS = {
  /** Each CDP command of the service on the agent's tab waits at most this long (C10's wait of the request). */
  cdpMs: 10_000,
  /** The walk reads at most this many frames from the main frame down to the field. */
  frames: 8,
} as const;

/** The caller: the MCP session's scope and its admission (C11, the sign-in act's check 1). */
export type TypeCaller = { scope: string; admission: "local" | "remote" };
/** The field of a stored sign-in that a call types. */
export type TypeField = "username" | "password";
/** The click of the element that the transport runs: the MCP's own browser_click under a request id of the service's own. */
export type TypeClick = (a: { element?: string; target: string }) => Promise<{ ok: true } | { ok: false; why: string }>;

/** What the model gives type_secret (model.ts, typePort). */
export interface TypeModelPort {
  notReady(): string | null;
  entries(scope: string): readonly string[] | null;
  /** The scope's addresses (C4): the host check takes each of them, exactly. */
  addresses?(scope: string): readonly string[];
  call<T = any>(op: string, args?: unknown[], o?: { wait?: number }): Promise<T>;
  inputLock<T>(fn: () => Promise<T>): Promise<T>;
  /** From now on the model keeps each tab of `scope` where a client's press goes; the returned stop gives them. */
  watchPresses(scope: string): () => number[];
  /** The scope of a tab that clients see, or null (no such tab, or a hidden one). */
  tabScope(tabId: number): string | null;
  /** The tab of `scope` with the target id `targetId` that a client of the scope sees (no hidden, job, act, unguarded or other scope's tab), or null. */
  scopeTab(scope: string, targetId: string): number | null;
  /** Whether the tab is still a tab of `scope` that a client of the scope sees (the test of scopeTab, by the tab's id). */
  scopeSees(scope: string, tabId: number): boolean;
  /** The child session of the tab's out-of-process frame `frameId`, or null. */
  frameSession(tabId: number, frameId: string): string | null;
  /** The watch of a typed value on the tab until it closes: the guard of a client's change of a request, and the hiding. */
  watchSecret(tabId: number, w: SecretWatch): Promise<boolean>;
  closeWatched(tabId: number, why: string): void;
}
/** The store's part of type_secret (store.ts). */
export interface TypeStore {
  state(): StoreState;
  /** A travel's sign-ins that this box lost at a restart: the text of the `locked` refusal, else null. */
  lost?(): string | null;
  named(name: string): { fields: RecordFields; file: Record<string, unknown> } | null;
  openForUse(x: Record<string, unknown>): { username: Buffer; password: Buffer } | { refused: "locked" | "cannot_open" };
  limit(id: string): "stopped" | "hour_limit" | null;
  typed(id: string): void;
}
export type TypeSecretOptions = {
  model: TypeModelPort; store: TypeStore; log: (line: string) => void; limits?: Partial<{ -readonly [K in keyof typeof TYPE_LIMITS]: number }>;
  /** A repo profile's type_secret (C11, the repo profiles): the key of the scope's profile; check 2 also needs the grant. */
  grant?: (scope: string) => string | null;
  remote?: true;
};

/** A refusal: its result and the text that the agent sees, `Not typed: <text>` (C11, type_secret). */
export class TypeRefusal extends Error {
  readonly result: TypeResult;
  constructor(result: TypeResult, text: string) { super(`Not typed: ${text}`); this.result = result; }
}

const PAGE_TAG = (name: string) => `/*aw-type:${name}*/`;
/** The deep active element of the world's document (through open shadow roots), as an object. */
const ACTIVE = `${PAGE_TAG("active")} (() => { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; return a; })()`;
/** What the rules read of one element in the service's own world (rules 2 and 3). */
const READ = `${PAGE_TAG("read")} function () {
  const tag = String(this.tagName || "").toUpperCase(), input = tag === "INPUT";
  let visible = false;
  const r = this.getBoundingClientRect();
  if (r.width > 0 && r.height > 0) { const cs = getComputedStyle(this); visible = cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0; }
  return { frame: tag === "IFRAME" || tag === "FRAME", input, type: input ? String(this.type || "text").toLowerCase() : "", visible,
    enabled: input ? !this.disabled && !this.matches(":disabled") : false, readOnly: input ? !!this.readOnly : false, origin: String(location.origin) };
}`;
/** Rule 1, before each key: the element is still its document's deep active element, and the field's type still fits. */
const STILL = `${PAGE_TAG("still")} function (types) {
  let a = this.ownerDocument ? this.ownerDocument.activeElement : null;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (a !== this || !this.isConnected) return "moved";
  if (types && !types.includes(String(this.type || "text").toLowerCase())) return "changed";
  return "ok";
}`;
/**
 * C11, type_secret, rule 1: the field's value goes after a typing that ended early. A type change to `hidden` and back
 * leaves the value in the `value` attribute, which the value mode's setter does not change.
 */
const EMPTY = `${PAGE_TAG("empty")} function (attribute) {
  const tag = String(this.tagName || "").toUpperCase();
  const proto = tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : tag === "INPUT" ? HTMLInputElement.prototype : null;
  if (!proto) return false;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(this, "");
  if (attribute) this.removeAttribute("value");
  this.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}`;
/** An input's or a textarea's value and its `value` attribute, or a contenteditable's text (Input.insertText goes into any of them). */
const TEXT = `${PAGE_TAG("text")} function () {
  const tag = String(this.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") return { text: String(Object.getOwnPropertyDescriptor(tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value").get.call(this)), attribute: this.getAttribute("value") };
  return this.isContentEditable ? { text: String(this.textContent), attribute: null } : null;
}`;
/**
 * The parts at `starts`, each `length` long, of the text that TEXT read go, when the text still has the length `was`; then
 * the input event. The value itself never goes to the page: only where it is.
 */
const REMOVE = `${PAGE_TAG("remove")} function (starts, length, was) {
  const tag = String(this.tagName || "").toUpperCase();
  const order = [...starts].sort((a, b) => b - a);
  if (tag === "INPUT" || tag === "TEXTAREA") {
    const d = Object.getOwnPropertyDescriptor(tag === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, "value");
    let v = String(d.get.call(this));
    if (v.length !== was) return false;
    for (const s of order) v = v.slice(0, s) + v.slice(s + length);
    d.set.call(this, v);
  } else {
    if (!this.isContentEditable || String(this.textContent).length !== was) return false;
    const doc = this.ownerDocument;
    for (const s of order) {
      const walk = doc.createTreeWalker(this, NodeFilter.SHOW_TEXT), range = doc.createRange();
      let at = 0, began = false;
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const len = n.data.length;
        if (!began && s < at + len) { range.setStart(n, s - at); began = true; }
        if (began && s + length <= at + len) { range.setEnd(n, s + length - at); range.deleteContents(); break; }
        at += len;
      }
    }
  }
  this.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}`;

/** One frame on the way from the main frame to the field: its session, and the element that has its focus. */
type Level = { session: string | undefined; objectId: string; origin: string };
type Read = { frame: boolean; input: boolean; type: string; visible: boolean; enabled: boolean; readOnly: boolean; origin: string };

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const hostsOf = (origins: readonly string[]) => origins.map((o) => new URL(o).hostname);

export class TypeSecret {
  private readonly o: TypeSecretOptions;
  private readonly limits: { cdpMs: number; frames: number };
  /** One typing of a scope at a time (C11, type_secret). */
  private readonly busy = new Set<string>();

  constructor(o: TypeSecretOptions) {
    this.o = o;
    this.limits = { ...TYPE_LIMITS, ...o.limits };
  }

  /** One call of type_secret: the success's text, or a TypeRefusal with C11's text. */
  async type(c: TypeCaller, args: Record<string, unknown>, click: TypeClick): Promise<string> {
    const audit = { record: null as RecordFields | null, field: typeof args.field === "string" ? args.field : "none", origin: null as string | null };
    const refuse = (result: TypeResult, text: string): never => { this.line(c.scope, audit, result); throw new TypeRefusal(result, text); };
    if (c.admission !== (this.o.remote === true ? "remote" : "local")) refuse("remote", TYPE_TEXT.remote);
    const { name, field, target, element, tab } = args;
    const byTab = tab !== undefined;
    if (typeof name !== "string" || (field !== "username" && field !== "password") || (byTab ? typeof tab !== "string" || tab === "" : typeof target !== "string" || target === "") || (element !== undefined && typeof element !== "string") || (target !== undefined && typeof target !== "string")) refuse("arguments", TYPE_TEXT.arguments);
    if (byTab && (target !== undefined || element !== undefined)) refuse("tab_args", TYPE_TEXT.tab_args);
    const notReady = this.o.model.notReady();
    if (notReady !== null) refuse("not_ready", notReady);
    const named = byTab ? this.o.model.scopeTab(c.scope, tab as string) : null;
    if (byTab && named === null) refuse("no_tab", TYPE_TEXT.no_tab);
    const lost = this.o.store.lost?.() ?? null;
    if (lost !== null) refuse("locked", lost);
    // The sign-in act's checks 2 and 3 (C11): an approved record of the name whose hosts the scope's list covers.
    const entries = this.o.model.entries(c.scope) ?? [];
    const addresses = this.o.model.addresses?.(c.scope) ?? [];
    const covered = (host: string) => listCovers(entries, host) || addressHostCovers(addresses, host);
    const found = this.o.store.named(name as string);
    let key: string | null = null;
    try { key = this.o.grant?.(c.scope) ?? null; } catch {}
    if (!found || (this.o.grant && !granted(found.fields, key)) || !covered(new URL(found.fields.origin).hostname)) refuse("no_such_name", TYPE_TEXT.no_such_name.replace("<name>", () => nameText(name)));
    const record = found!.fields;
    audit.record = record;
    const offList = hostsOf(record.send_to).find((h) => !covered(h));
    if (offList !== undefined) refuse("not_allowed", TYPE_TEXT.not_allowed.replace("<host>", () => offList));
    if (record.agent_typing !== true) refuse("no_mark", TYPE_TEXT.no_mark.replace("<name>", () => nameText(name)));
    if (this.o.store.state() !== "open") refuse("locked", TYPE_TEXT.locked);
    const limit = this.o.store.limit(record.id);
    if (limit) refuse(limit, TYPE_TEXT[limit]);
    if (this.busy.has(c.scope)) refuse("busy", TYPE_TEXT.busy);
    const opened = this.o.store.openForUse(found!.file);
    if ("refused" in opened) refuse(opened.refused, opened.refused === "locked" ? TYPE_TEXT.locked : TYPE_TEXT.cannot_open);
    const values = opened as { username: Buffer; password: Buffer };
    this.busy.add(c.scope);
    try {
      const kind = field as TypeField;
      const value = values[kind].toString("utf8");
      values.username.fill(0); values.password.fill(0);
      if (value === "") refuse("empty", TYPE_TEXT.empty.replace("<field>", kind));
      if ([...value].length < TYPE_MIN_CHARS) refuse("short", TYPE_TEXT.short);
      this.o.store.typed(record.id);
      const result = await this.run(c, record, kind, value, named !== null ? { tab: named } : { target: target as string, ...(typeof element === "string" ? { element } : {}) }, click, audit);
      if (result.why !== undefined) refuse(result.code, TYPE_TEXT.click.replace("<why>", () => result.why!));
      if (result.code !== "typed") refuse(result.code, TYPE_TEXT[result.code]);
      this.line(c.scope, audit, "typed");
      return typedText(kind, record.name);
    } finally {
      values.username.fill(0); values.password.fill(0);
      this.busy.delete(c.scope);
    }
  }

  private line(scope: string, a: { record: RecordFields | null; field: string; origin: string | null }, result: TypeResult): void {
    const field = a.field === "username" || a.field === "password" ? a.field : "none";
    this.o.log(`type-secret: scope ${scope}, ${a.record ? `credential ${a.record.id} ${a.record.name}` : "no credential"}, field ${field}, origin ${a.origin ?? "none"}, result ${result}`);
  }

  private cmd(tab: number, session: string | undefined, method: string, params: Record<string, unknown> = {}): Promise<any> {
    return this.o.model.call("debugger.sendCommand", [session ? { tabId: tab, sessionId: session } : { tabId: tab }, method, params], { wait: this.limits.cdpMs });
  }

  /** After the checks: the click, the walk, the focus, the watch and the keys. */
  private async run(c: TypeCaller, record: RecordFields, field: TypeField, value: string, el: { element?: string; target: string } | { tab: number }, click: TypeClick,
    audit: { origin: string | null }): Promise<{ code: Exclude<TypeResult, "typed" | "not_ready"> | "typed"; why?: string }> {
    const m = this.o.model;
    let tab: number;
    if ("tab" in el) {
      // The tab argument: no click; the field is the one that already has the focus in the named tab.
      tab = el.tab;
    } else {
      const stopWatch = m.watchPresses(c.scope);
      let clicked: { ok: true } | { ok: false; why: string };
      let tabs: number[];
      try { clicked = await click(el); } finally { tabs = stopWatch(); }
      if (!clicked.ok) return { code: "click", why: clicked.why };
      // Rule 9: the one tab of the caller's own scope that the click's press reached.
      const mine = tabs.filter((t) => m.tabScope(t) === c.scope);
      if (mine.length !== 1 || tabs.length !== 1) return { code: "tab" };
      tab = mine[0];
    }
    const byTab = "tab" in el;
    let levels: Level[];
    let bottom: Read;
    try {
      const walked = await this.walk(tab);
      if (typeof walked === "string") return { code: walked === "no_field" && byTab ? "tab_no_field" : walked };
      ({ levels, bottom } = walked);
    } catch { return { code: "lost" }; }
    audit.origin = bottom.origin;
    // Rule 2: each frame from the main frame to the field's own is on an origin of the record.
    if (!levels.every((l) => record.send_to.includes(l.origin))) return { code: "origin" };
    // Rule 3: the field's kind, then its state.
    if (!bottom.input) return { code: byTab ? "tab_no_field" : "no_field" };
    if (!fieldFits(field, bottom.type)) return { code: field === "password" ? "not_password" : "not_username" };
    if (!bottom.visible || !bottom.enabled || bottom.readOnly) return { code: "field_state" };
    const field0 = levels[levels.length - 1];
    const types = field === "password" ? ["password"] : [...USER_TYPES];
    // Rule 1 and rule 8: the service focuses the node itself; a focus that does not hold types nothing.
    try { await this.cmd(tab, field0.session, "DOM.focus", { objectId: field0.objectId }); } catch { return { code: "lost" }; }
    const still = async (): Promise<"moved" | "changed" | "lost" | null> => {
      for (let i = 0; i < levels.length; i++) {
        const l = levels[i], last = i === levels.length - 1;
        let r: any;
        try { r = await this.cmd(tab, l.session, "Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: STILL, arguments: [{ value: last ? types : null }], returnByValue: true }); }
        catch { return m.tabScope(tab) === null ? "lost" : "moved"; }
        const v = r?.exceptionDetails ? "moved" : r?.result?.value;
        if (v !== "ok") return v === "changed" ? "changed" : "moved";
      }
      return null;
    };
    const first = await still();
    if (first) return { code: first === "lost" ? "lost" : "no_focus" };
    // Rule 4: the guard of a client's change and the hiding before the first key, until the tab closes.
    const sendTo = [...record.send_to];
    const watch: SecretWatch = {
      hide: (t) => hideForms(t, value),
      hideBytes: (b) => hideFormBytes(b, value),
      stops: (req) => typeGuardDecision({ ...(req as object), url: String(req?.url ?? "") } as never, sendTo, value) === "fail",
    };
    if (!(await m.watchSecret(tab, watch))) return { code: "guard" };
    let stop: "moved" | "changed" | "lost" | null;
    let sent = false, gone = false;
    try {
      stop = await m.inputLock(async () => {
        // The tab may have turned unguarded, a job or act tab, or changed scope since the check before the walk.
        if (!m.scopeSees(c.scope, tab)) { gone = true; return null; }
        const before = await still();
        if (before) return before;
        sent = true;
        await this.cmd(tab, undefined, "Input.insertText", { text: value });
        return still();
      });
    } catch { stop = m.tabScope(tab) === null ? "lost" : "moved"; }
    if (gone) return { code: byTab ? "no_tab" : "lost" };
    if (!stop) return { code: "typed" };
    if (!sent || stop === "lost") { await this.empty(tab, field0, false); return { code: stop }; }
    if (await this.tookOut(tab, field0, value, stop === "moved")) return { code: stop };
    // C11, type_secret, rule 4: no guard, no tab.
    if (m.tabScope(tab) === null) return { code: "lost" };
    m.closeWatched(tab, "the typing's cleanup did not find the typed value");
    return { code: "closed" };
  }

  private async tookOut(tab: number, field: Level, value: string, moved: boolean): Promise<boolean> {
    const held = await this.text(tab, field);
    const inAttribute = typeof held?.attribute === "string" && held.attribute.includes(value);
    const inField = inAttribute || (typeof held?.text === "string" && held.text.includes(value));
    const emptied = await this.empty(tab, field, inAttribute);
    if (inField && !emptied) return false;
    if (!moved) return inField;
    const other = await this.emptyFocused(tab, value);
    return other === "removed" || (inField && other === "none");
  }

  private async empty(tab: number, l: Level, attribute: boolean): Promise<boolean> {
    const r = await this.cmd(tab, l.session, "Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: EMPTY, arguments: [{ value: attribute }], returnByValue: true }).catch(() => null);
    return r?.result?.value === true;
  }

  private async text(tab: number, l: Level): Promise<{ text: unknown; attribute: unknown } | null> {
    const r = await this.cmd(tab, l.session, "Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: TEXT, returnByValue: true }).catch(() => null);
    return isObj(r?.result?.value) ? r.result.value as { text: unknown; attribute: unknown } : null;
  }

  private async emptyFocused(tab: number, value: string): Promise<"none" | "removed" | "failed"> {
    let walked: Awaited<ReturnType<TypeSecret["walk"]>>;
    try { walked = await this.walk(tab); } catch { return "none"; }
    if (typeof walked === "string") return "none";
    const l = walked.levels[walked.levels.length - 1];
    const text = (await this.text(tab, l))?.text;
    if (typeof text !== "string") return "none";
    const starts: number[] = [];
    for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + value.length)) starts.push(at);
    if (!starts.length) return "none";
    const r = await this.cmd(tab, l.session, "Runtime.callFunctionOn", { objectId: l.objectId, functionDeclaration: REMOVE, arguments: [{ value: starts }, { value: value.length }, { value: text.length }], returnByValue: true }).catch(() => null);
    return r?.result?.value === true ? "removed" : "failed";
  }

  /**
   * The walk of the focus from the tab's main frame down to the field (C11, type_secret's rule 2): in each frame an
   * isolated world of the service's own, its deep active element and the read of it; an element that is a frame's owner
   * leads into that frame (an out-of-process frame through its child session). A code of C11 when it finds no field.
   */
  private async walk(tab: number): Promise<{ levels: Level[]; bottom: Read } | "no_field" | "lost"> {
    const tree = await this.cmd(tab, undefined, "Page.getFrameTree");
    let frameId: unknown = tree?.frameTree?.frame?.id, session: string | undefined = undefined;
    const levels: Level[] = [];
    for (let depth = 0; depth < this.limits.frames; depth++) {
      if (typeof frameId !== "string") return "lost";
      const w = await this.cmd(tab, session, "Page.createIsolatedWorld", { frameId, worldName: `aw-type-${randomBytes(4).toString("hex")}`, grantUniversalAccess: false });
      const ctx = w?.executionContextId;
      if (!Number.isInteger(ctx)) return "lost";
      const a = await this.cmd(tab, session, "Runtime.evaluate", { expression: ACTIVE, contextId: ctx, returnByValue: false });
      const objectId = a?.result?.objectId;
      if (a?.exceptionDetails || typeof objectId !== "string") return "no_field";
      const r = await this.cmd(tab, session, "Runtime.callFunctionOn", { objectId, functionDeclaration: READ, returnByValue: true });
      const read = r?.result?.value;
      if (r?.exceptionDetails || !isObj(read)) return "lost";
      levels.push({ session, objectId, origin: String(read.origin) });
      if (read.frame !== true) return { levels, bottom: read as Read };
      const d = await this.cmd(tab, session, "DOM.describeNode", { objectId });
      frameId = d?.node?.frameId;
      if (typeof frameId !== "string") return "no_field";
      session = this.o.model.frameSession(tab, frameId) ?? session;
    }
    return "no_field";
  }
}
