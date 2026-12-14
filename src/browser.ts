// Drive the agent browser over CDP, safely, through agent mode's endpoint (cdpUrl): agentwatch's relay, the only way to
// drive it (board ab-v16.9.3: the CDP proxy, the agent Chrome that agent-browser started itself and personal mode are
// gone).
//
// Safety model: the tooling only opens, attaches to, or acts on page targets whose host is on the
// consumer's allowlist. Every other tab (mail, banking, admin dashboards) is never attached to; we
// only ever see its target type and URL in Target.getTargets, and even those URLs are never printed.
// The relay also enforces the allowlist of the scope's list for every navigation.

import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, statSync, rmSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { AGENT_DOOR_CONNECT_MS, CDPConnection, CDPError } from "./cdp.ts";
import { assertAllowedUrl, assertNavigationUrl, guardMatcher, isAllowedUrl, loadAllowlist, validateAllowlist } from "./allowlist.ts";
import { AgentBrowserError, ChromeUnreachableError, DialogError, NotAllowedError, TabNotFoundError, UsageError, runCleanup, withCleanupErrors } from "./errors.ts";
import { assertTestStateIsolated, recordDir, recordPath, resolveOptions, windowPerPage, type BrowserOptions, type Settings } from "./options.ts";
import { withFileLock } from "./lock.ts";
import type { Hands } from "./input.ts";
import { displayOf, noticeNotOwn, type DisplayInfo } from "./display.ts";
import { DEEP_INSTALL } from "./deep.ts";

export type TargetInfo = { targetId: string; type: string; url: string; title: string; attached: boolean; openerId?: string; openerFrameId?: string };
/** A JavaScript dialog that opened on a tab during a command (Page.javascriptDialogOpening), and the answer it got. */
export type DialogInfo = { type: string; message: string; accepted: boolean };
/** The answer to a JavaScript dialog: accept or dismiss, and the text of a prompt (with accept). */
export type DialogAnswer = { accept: boolean; promptText?: string };
/** How a command answers a dialog of each type that opens during it; undefined: it dismisses the dialog and fails (Tab.dialogAnswer). */
export type DialogAnswers = (type: string) => DialogAnswer | undefined;
/** An allowlisted page, with its name and, for a tab opened under a tab scope, that scope. */
export type PageInfo = TargetInfo & { name?: string; scope?: string };

/** The consumer's allowlist: the `allow` array, else the file. One of them is required. */
export function allowlistOf(s: Settings): string[] {
  if (s.allow) return validateAllowlist(s.allow, "allow");
  if (s.allowlistFile) return loadAllowlist(s.allowlistFile);
  throw new UsageError("an allowlist is required: pass allowlistFile (CLI: --allowlist FILE)");
}

// ---------- browser ----------

/**
 * The tab record, in its folder (options.ts, recordDir): the endpoint scope's own folder,
 * <stateDir>/endpoint-scopes/<scopeFolderName(scope)>/ (board task ab-v16.58). The relay lists only the endpoint scope's tabs, and updateRecord drops the entries of the tabs that the connection does not
 * list, so a record that two endpoint scopes shared lost each scope's entries at the other's next change. The input
 * lock (input.lock) and pointer.json stay in the state folder: one of each for the agent browser, for every endpoint
 * scope (input.ts). tabs.json maps the name of each tab opened with no tab scope
 * to its targetId, as it always has. tab-scopes.json holds each tab opened under a tab scope, by
 * targetId: its scope and its name there (null: no name). So a name belongs to one scope, and two
 * scopes can each have a tab named "main". reads.json holds the read-first marks (targetId -> the URL
 * that outline or text last read there), and window.json the pinned window. Every caller of the record's
 * folder writes these four files, so each of them changes only under the record lock (updateRecord).
 */
type Registry = Record<string, string>; // tab name -> targetId (tabs with no scope)
type ScopeRecord = Record<string, { scope: string; name: string | null }>; // targetId -> its scope and its name there
type Reads = Record<string, string>; // targetId -> the URL that outline or text read
/** The whole record, as a change under the lock sees it and changes it. */
type TabRecord = { registry: Registry; scopes: ScopeRecord; reads: Reads; window: number | undefined };
const REGISTRY_FILE = "tabs.json", SCOPES_FILE = "tab-scopes.json", READS_FILE = "reads.json", WINDOW_FILE = "window.json", RECORD_LOCK = "tabs.lock";

/**
 * How agent-browser drives a page (ab-v16.26). "window": a page in a window of its own, or a tab that a
 * site or a pinned window put in front of its window, where each page gets a window of its own
 * (windowPerPage): no focus emulation, as a person's page. "focus-emulation": focus emulation while a command is
 * attached (a display that is not the agent browser's own on Linux, and the relay on the Mac). "hidden": the old
 * hiddenDrive, no focus emulation and input and shots under Tab.whileDrawn and Tab.whileDrawnForShot (the same places,
 * with hiddenDrive).
 */
export type Drive = "window" | "focus-emulation" | "hidden";

/** Write JSON to a temporary file and rename it over `path`, so a reader never sees half a file. */
function writeJsonAtomic(path: string, value: unknown) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

export class AgentBrowser {
  readonly conn: CDPConnection;
  readonly settings: Settings;
  readonly allow: string[];
  readonly product: string;
  /**
   * The design of one window per page applies: on Linux (windowPerPage; ab-v16.26), with the agent Chrome on a display
   * of its own (display.ts). Else every page is driven as before, in a background tab.
   */
  readonly windows: boolean;
  /** What agent-browser found of the agent Chrome's display (display.ts), where the design can apply; else undefined. */
  readonly display: DisplayInfo | undefined;
  private sessions = new Map<string, Tab>();
  private attachedTargets = new Map<string, string>();
  /** @internal Only this connection's own initial blank documents can have an unverified origin. Never persisted. */
  readonly createdBlankTargets = new Set<string>();
  private notedDisplay = false;

  private constructor(conn: CDPConnection, settings: Settings, allow: string[], product: string, display: DisplayInfo | undefined) {
    this.conn = conn;
    this.settings = settings;
    this.allow = allow;
    this.product = product;
    this.display = display;
    this.windows = !!display?.own;
    this.conn.on("Page.frameNavigated", (p: { frame?: { parentId?: string } }, sid?: string) => {
      if (!p.frame || p.frame.parentId) return;
      const target = sid === undefined ? undefined : this.attachedTargets.get(sid);
      if (target !== undefined) this.createdBlankTargets.delete(target);
    });
    this.conn.on("Target.detachedFromTarget", (p: { sessionId: string }) => this.attachedTargets.delete(p.sessionId));
  }

  /**
   * Connect to agent mode's endpoint (cdpUrl): the relay is the one connection. agent-browser starts no Chrome and no
   * proxy, and no "Allow remote debugging?" prompt appears.
   */
  static async connect(options: BrowserOptions | Settings): Promise<AgentBrowser> {
    const s = resolveOptions(options);
    const allow = allowlistOf(s);
    assertTestStateIsolated(s);
    try { return await AgentBrowser.over(s.cdpUrl, s, allow); }
    catch (e) { throw new ChromeUnreachableError(`agent mode's endpoint did not answer (${(e as Error).message})`, { cause: e }); }
  }

  private static async over(url: string, s: Settings, allow: string[]): Promise<AgentBrowser> {
    const conn = await CDPConnection.connect(url, AGENT_DOOR_CONNECT_MS);
    try {
      const v = await conn.send("Browser.getVersion", {}, undefined, 5_000);
      // The display check is Linux's (an X display of its own).
      const display = windowPerPage(s) ? await displayOf(s) : undefined;
      return new AgentBrowser(conn, s, allow, v.product, display);
    } catch (e) {
      await conn.close();
      throw e;
    }
  }

  /**
   * The log line of a display that is not the agent browser's own (display.ts, noticeNotOwn): at the first page that
   * this connection opens or attaches, whose drive it changes, never at a command that only lists (review-45c).
   */
  private noteDisplay(): void {
    if (this.notedDisplay || !this.display || this.display.own) return;
    this.notedDisplay = true;
    noticeNotOwn(this.settings, this.display);
  }

  /** The tab scope this browser works in, or undefined: every tab. */
  get tabScope(): string | undefined { return this.settings.tabScope; }

  // --- the tab record (names and scopes), persisted across CLI invocations ---

  private readRegistry(): Registry {
    try { return JSON.parse(readFileSync(recordPath(this.settings, REGISTRY_FILE), "utf8")); } catch { return {}; }
  }

  private readScopes(): ScopeRecord {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(recordPath(this.settings, SCOPES_FILE), "utf8")); } catch { return {}; }
    const out: ScopeRecord = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const [id, e] of Object.entries(raw as Record<string, { scope?: unknown; name?: unknown }>))
      if (e && typeof e.scope === "string" && (e.name === null || typeof e.name === "string")) out[id] = { scope: e.scope, name: e.name };
    return out;
  }

  private readMarks(): Reads {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(recordPath(this.settings, READS_FILE), "utf8")); } catch { return {}; }
    const out: Reads = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const [id, url] of Object.entries(raw as Record<string, unknown>))
      if (typeof url === "string") out[id] = url;
    return out;
  }

  /**
   * Change the tab record (tabs.json, tab-scopes.json, reads.json, window.json) under the record
   * folder's lock (tabs.lock; recordDir): several processes (CLI calls of different sessions) write it, and a
   * read-modify-write without the lock can lose another's change. The entries of tabs that Chrome no
   * longer has (that this connection's Target.getTargets does not list: behind agent mode's endpoint, the endpoint
   * scope's tabs only, so each endpoint scope has a record of its own) are dropped here, from the names, the scopes
   * and the read marks. The target list is
   * read inside the lock, so a tab that another process recorded before this one took the lock is in
   * it; when the list cannot be read, nothing is dropped. Only a file that changed is written, to a
   * temporary file renamed over it, so a reader (which takes no lock) never sees half a file.
   */
  private async updateRecord(change: (r: TabRecord) => void): Promise<void> {
    mkdirSync(recordDir(this.settings), { recursive: true, mode: 0o700 });
    await withFileLock(recordPath(this.settings, RECORD_LOCK), Date.now() + 10_000, async () => {
      const r: TabRecord = { registry: this.readRegistry(), scopes: this.readScopes(), reads: this.readMarks(), window: this.pinnedWindow() };
      const before = { registry: JSON.stringify(r.registry), scopes: JSON.stringify(r.scopes), reads: JSON.stringify(r.reads), window: r.window };
      change(r);
      const live = await this.conn.send("Target.getTargets", {}, undefined, 5_000)
        .then(({ targetInfos }) => new Set((targetInfos as TargetInfo[]).map((t) => t.targetId)), () => undefined);
      if (live) {
        for (const [name, id] of Object.entries(r.registry)) if (!live.has(id)) delete r.registry[name];
        for (const id of Object.keys(r.scopes)) if (!live.has(id)) delete r.scopes[id];
        for (const id of Object.keys(r.reads)) if (!live.has(id)) delete r.reads[id];
      }
      if (JSON.stringify(r.registry) !== before.registry) writeJsonAtomic(recordPath(this.settings, REGISTRY_FILE), r.registry);
      if (JSON.stringify(r.scopes) !== before.scopes) writeJsonAtomic(recordPath(this.settings, SCOPES_FILE), r.scopes);
      if (JSON.stringify(r.reads) !== before.reads) writeJsonAtomic(recordPath(this.settings, READS_FILE), r.reads);
      if (r.window !== before.window) {
        if (r.window === undefined) rmSync(recordPath(this.settings, WINDOW_FILE), { force: true });
        else writeJsonAtomic(recordPath(this.settings, WINDOW_FILE), { windowId: r.window });
      }
    }, "the tab record lock", { log: this.settings.log });
  }

  // --- the read-first rule: a screenshot needs an outline or text of the same tab at the same URL ---

  /** The URL at which outline or text last read this tab, if any (commands.shot checks it). */
  readMark(targetId: string): string | undefined {
    return this.readMarks()[targetId];
  }

  /** Record that outline or text read this tab at this URL (under the record lock). */
  async markRead(targetId: string, url: string): Promise<void> {
    await this.updateRecord((r) => { r.reads[targetId] = url; });
  }

  // --- the pinned window: when pinned, nothing outside that one Chrome window is touched ---

  pinnedWindow(): number | undefined {
    try { return JSON.parse(readFileSync(recordPath(this.settings, WINDOW_FILE), "utf8")).windowId; } catch { return undefined; }
  }

  /** Pin this window, or clear the pin (undefined). Async: it writes window.json under the record lock. */
  async pinWindow(windowId: number | undefined): Promise<void> {
    await this.updateRecord((r) => { r.window = windowId; });
  }

  async windowOf(targetId: string): Promise<number> {
    const { windowId } = await this.conn.send("Browser.getWindowForTarget", { targetId });
    return windowId;
  }

  /** An allowlisted page, in the pinned window if one is pinned: a tab we may touch. */
  private async reachable(t: TargetInfo, win = this.pinnedWindow()): Promise<boolean> {
    if (t.type !== "page" || !isAllowedUrl(t.url, this.allow)) return false;
    return win === undefined || (await this.windowOf(t.targetId).catch(() => -1)) === win;
  }

  /**
   * Page targets on allowlisted hosts (and in the pinned window, if one is pinned).
   * Other tabs are filtered out before anything sees them. With a tab scope, only the scope's tabs,
   * unless anyScope: then every such tab, each with its scope (none for a tab with no scope).
   */
  async allowedPages(opts: { anyScope?: boolean } = {}): Promise<PageInfo[]> {
    const { targetInfos } = await this.conn.send("Target.getTargets");
    const reg = this.readRegistry(), scopes = this.readScopes();
    const byId = new Map(Object.entries(reg).map(([n, id]) => [id, n]));
    const only = opts.anyScope ? undefined : this.tabScope;
    const out: PageInfo[] = [];
    for (const t of targetInfos as TargetInfo[]) {
      const scoped = scopes[t.targetId];
      if (only !== undefined && scoped?.scope !== only) continue; // another scope's tab, or one with no scope: not even its window is asked for
      if (!(await this.reachable(t))) continue;
      out.push(scoped ? { ...t, name: scoped.name ?? undefined, scope: scoped.scope } : { ...t, name: byId.get(t.targetId) });
    }
    return out;
  }

  /** Count of page targets we are not allowed to touch (for status output only). */
  async otherPageCount(): Promise<number> {
    const { targetInfos } = await this.conn.send("Target.getTargets");
    const pages = (targetInfos as TargetInfo[]).filter((t) => t.type === "page");
    return pages.length - (await this.allowedPages({ anyScope: true })).length;
  }

  /**
   * Open a page and navigate it. With a pinned window the tab opens inside that window. Else it asks for a window of
   * its own where each page gets one (windowPerPage on Linux, ab-v16.26: Target.createTarget with newWindow and
   * background, a new window without the focus), driven with no focus emulation: its page is visible and draws, as a
   * person's window that is not in front, and it gets the focus only with the agent's input. The relay opens a window
   * for every Target.createTarget on Linux (ab-v16.28), also for newWindow: false (`open --tab`); on the Mac it opens a
   * tab (a window only for newWindow: true), driven in the old modes (Tab.drive). Between commands a background tab is
   * hidden and its timers slow down as in plain Chrome (the agent browser has no timer flags after release v0.2.9);
   * during each command its page is visible.
   */
  async open(url: string, opts: { name?: string; newWindow?: boolean; timeoutMs?: number; dialog?: DialogAnswers } = {}): Promise<Tab> {
    assertNavigationUrl(url, this.allow, true);
    this.noteDisplay();
    const win = this.pinnedWindow();
    let targetId: string;
    if (win !== undefined) targetId = await this.openInWindow(win);
    else {
      targetId = (await this.conn.send("Target.createTarget", { url: "about:blank", background: true, newWindow: opts.newWindow ?? this.windows })).targetId;
      this.createdBlankTargets.add(targetId);
    }
    // The new tab exists from here. When it cannot be recorded (the record lock timed out, say) or
    // attached, it is closed again (best effort), so it never stays as a tab that nobody recorded:
    // under a tab scope that would be a "no scope" tab that every other caller sees.
    let tab: Tab;
    try {
      const scope = this.tabScope, name = opts.name;
      if (scope !== undefined || name) await this.updateRecord((r) => {
        if (scope !== undefined) {
          // A name belongs to one tab of the scope: a tab that had it before keeps its place in the scope, without the name.
          if (name) for (const e of Object.values(r.scopes)) if (e.scope === scope && e.name === name) e.name = null;
          r.scopes[targetId] = { scope, name: name || null };
        } else if (name) r.registry[name] = targetId;
      });
      tab = await this.attach(targetId, { dialog: opts.dialog });
      tab.dialogRetry = openRetry(targetId, this.settings.commandName);
    } catch (e) {
      await this.conn.send("Target.closeTarget", { targetId }, undefined, 5_000).catch(() => {});
      throw e;
    }
    if (url !== "about:blank") {
      try { await tab.goto(url, { timeoutMs: opts.timeoutMs }); }
      catch (e) {
        // A refused navigation (the relay's CDP error "Not allowed:" over --cdp-url, or our own allowlist) leaves the empty tab that
        // this call created: close it (best effort) and report the refusal as before (ab-v16.59). Any other failure keeps the tab.
        if (e instanceof NotAllowedError || /^Page\.navigate: Not allowed:/.test((e as Error)?.message ?? ""))
          await this.conn.send("Target.closeTarget", { targetId }, undefined, 5_000).catch(() => {});
        throw e;
      }
    }
    return tab;
  }

  /**
   * CDP cannot create a tab in a chosen window, so ask a tab that is already in the pinned
   * window to window.open() one; Chrome puts it in the opener's window.
   */
  private async openInWindow(win: number): Promise<string> {
    // Any allowlisted tab in the pinned window can open the new one; this scope's own tab first.
    const pages = await this.allowedPages({ anyScope: true });
    if (!pages.length) throw new Error("the pinned window has no allowlisted tab to open from; open one there by hand");
    const before = new Set(((await this.conn.send("Target.getTargets")).targetInfos as TargetInfo[]).map((t) => t.targetId));
    const opener = await this.attach((pages.find((p) => this.tabScope !== undefined && p.scope === this.tabScope) ?? pages[0]).targetId);
    const { opened, frameId: openerFrame } = await opener.openBlankForWindow();
    if (!opened) throw new Error("window.open returned no window; no tab was taken or closed");
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { targetInfos } = await this.conn.send("Target.getTargets");
      const fresh = (targetInfos as TargetInfo[]).filter((t) => t.type === "page" && !before.has(t.targetId));
      const matches = fresh.filter((t) => t.openerId === opener.targetId && t.openerFrameId === openerFrame);
      // A site's popup can arrive during our user gesture. An ambiguous result identifies no tab that we own.
      if (matches.length > 1)
        throw new Error(`open in the pinned window found ${matches.length} matching tabs; ownership is ambiguous; all remain open`);
      if (matches.length === 1) {
        const candidate = matches[0];
        if ((await this.windowOf(candidate.targetId)) !== win) {
          await this.conn.send("Target.closeTarget", { targetId: candidate.targetId });
          throw new Error("new tab landed outside the pinned window; closed it");
        }
        this.createdBlankTargets.add(candidate.targetId);
        return candidate.targetId;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("timed out opening a tab in the pinned window (popup blocked?)");
  }

  /**
   * Resolve an allowlisted tab by name, targetId (prefix), or URL substring, without attaching. With a
   * tab scope, all three forms look only among the scope's tabs; when only a tab outside the scope
   * matches by name or target-id prefix, the error says so and names --any-scope, and never that tab's
   * URL or title. A URL substring that matches only outside the scope gets the plain "no tab" error:
   * the hint would let a caller test the other scopes' URLs one substring at a time. With no scope, or
   * with anyScope, they look among every allowlisted tab (see match).
   */
  async resolve(ref: string, opts: { anyScope?: boolean } = {}): Promise<PageInfo> {
    if (!ref) throw new UsageError("a tab reference is required");
    const scope = this.tabScope, cmd = this.settings.commandName;
    const pages = await this.allowedPages(opts);
    const reg = this.readRegistry();
    const hit = this.match(ref, pages, reg);
    if (hit) return hit;
    if (scope === undefined || opts.anyScope) throw new TabNotFoundError(`no allowlisted tab matches "${ref}" (see: ${cmd} tabs${scope === undefined ? "" : " --any-scope"})`);
    let outside = false;
    try { outside = this.match(ref, await this.allowedPages({ anyScope: true }), reg, { byUrl: false }) !== undefined; }
    catch (e) { if (!(e instanceof TabNotFoundError)) throw e; outside = true; } // a name of two other scopes: it matches outside too
    if (outside) throw new TabNotFoundError(`no tab of scope "${scope}" matches "${ref}", but a tab outside this scope does (another scope's, or one with no scope); pass --any-scope to reach it`);
    throw new TabNotFoundError(`no allowlisted tab of scope "${scope}" matches "${ref}" (see: ${cmd} tabs)`);
  }

  /**
   * The tab `ref` names among `pages`, first hit wins: a name (of this scope, then of a tab with no
   * scope, then of another scope, an error when two other scopes use it), a target-id prefix, a URL
   * substring (unless byUrl is false).
   */
  private match(ref: string, pages: PageInfo[], reg: Registry, opts: { byUrl?: boolean } = {}): PageInfo | undefined {
    const scope = this.tabScope;
    const own = scope === undefined ? undefined : pages.find((p) => p.scope === scope && p.name === ref);
    if (own) return own;
    const unscoped = pages.find((p) => p.scope === undefined && p.targetId === reg[ref]);
    if (unscoped) return unscoped;
    const others = pages.filter((p) => p.scope !== undefined && p.scope !== scope && p.name === ref);
    if (others.length > 1)
      throw new TabNotFoundError(`"${ref}" names a tab in each of ${others.length} other scopes; use the tab's target-id prefix (see: ${this.settings.commandName} tabs${scope === undefined ? "" : " --any-scope"})`);
    return others[0]
      ?? pages.find((p) => p.targetId.toLowerCase().startsWith(ref.toLowerCase()))
      ?? (opts.byUrl === false ? undefined : pages.find((p) => p.url.includes(ref)));
  }

  /** Find an allowlisted tab (see resolve) and attach to it. */
  async find(ref: string, opts: { anyScope?: boolean } = {}): Promise<Tab> {
    return this.attach((await this.resolve(ref, opts)).targetId);
  }

  /**
   * How long the attach waits for the page's answer to Page.enable (board ab-exa). Chrome answers no page call of a tab
   * while a JavaScript dialog is open on it, and a session that attaches after the dialog opened gets no
   * Page.javascriptDialogOpening and cannot answer it (measured on the Linux server with Chromium 156: Page.enable,
   * Runtime.evaluate and Page.getFrameTree got no answer until the dialog closed, and Page.handleJavaScriptDialog
   * answered "No dialog is showing"). A page answers Page.enable in a few ms; after this limit the command fails at once
   * with a DialogError, not after the 60 s of each call. Static, so that a test can make it shorter.
   */
  static pageAnswerMs = 5000;

  /**
   * Attach to an allowlisted tab. `dialog`: the command's answers to the JavaScript dialogs that open on the tab
   * (Tab.dialogAnswer). `wait` false: a page that does not answer Page.enable in 1 s is only marked `blocked` (Tab.close:
   * Chrome closes a tab that a dialog blocks); else a page that does not answer in pageAnswerMs gives a DialogError.
   */
  async attach(targetId: string, opts: { dialog?: DialogAnswers; wait?: boolean } = {}): Promise<Tab> {
    this.noteDisplay();
    const existing = this.sessions.get(targetId);
    if (existing) { if (opts.dialog) existing.dialogAnswer = opts.dialog; return existing; }
    const { targetInfos } = await this.conn.send("Target.getTargets");
    const info = (targetInfos as TargetInfo[]).find((t) => t.targetId === targetId);
    if (!info || info.type !== "page") throw new TabNotFoundError(`target ${targetId} is not an open page`);
    if (!isAllowedUrl(info.url, this.allow)) throw new NotAllowedError(info.url);
    if (!(await this.reachable(info))) throw new NotAllowedError(info.url, "refusing: that tab is outside the pinned window");
    const { sessionId } = await this.conn.send("Target.attachToTarget", { targetId, flatten: true });
    const tab = new Tab(this, targetId, sessionId, this.driveOf(targetId));
    if (opts.dialog) tab.dialogAnswer = opts.dialog;
    // A navigation can commit during Page.enable, before sessions.set: match its attach session immediately.
    this.attachedTargets.set(sessionId, targetId);
    // The tab's JavaScript dialogs from here on, also one that opens during Page.enable (board ab-exa).
    tab.watchDialogs();
    try {
      await tab.enablePage(opts.wait !== false);
      // Our injected code runs in an isolated world (see evaluate), so the Runtime domain stays off:
      // a page can tell the Runtime domain is enabled, and we never need its events.
      // Focus emulation lets a page in a background tab or an unfocused window accept trusted input and
      // draw. It also makes a background tab's page "visible" (a visible capture in Chromium's
      // emulation_handler.cc) for as long as the session is attached: a site sees each command as a
      // visibilitychange to "visible" and back, and a focus that no blur follows. With hiddenDrive there
      // is none (ab-v16.15): input and shots in a background tab run under Tab.whileDrawn and
      // Tab.whileDrawnForShot, which keep the page "hidden". A page in a window of its own needs none
      // (ab-v16.26): Chrome draws it, and the agent's input gives it the focus, as a person's does.
      // Not on a page that a dialog blocks (`blocked`, the close's attach): Chrome would answer it only after the dialog's
      // close, and the close needs none (review-213 B1).
      if (tab.drive === "focus-emulation" && !tab.blocked) await tab.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch (e) {
      // The answer to a dialog goes before the session can end (Tab.settleDialogs).
      await tab.settleDialogs();
      tab.unwatchDialogs();
      throw e;
    }
    this.sessions.set(targetId, tab);
    return tab;
  }

  /**
   * How a page is driven (Drive): where each page gets a window of its own (windowPerPage on a display of its own),
   * "window"; elsewhere the old modes, by the hiddenDrive option.
   */
  driveOf(_targetId: string): Drive {
    if (this.windows) return "window";
    return this.settings.hiddenDrive ? "hidden" : "focus-emulation";
  }

  /** Drop a closed tab: its session, its name, its place in a tab scope and its read mark. Async: the record changes under its lock. */
  async forget(targetId: string): Promise<void> {
    this.sessions.get(targetId)?.unwatchDialogs();
    this.sessions.delete(targetId);
    this.createdBlankTargets.delete(targetId);
    await this.updateRecord((r) => {
      for (const [n, id] of Object.entries(r.registry)) if (id === targetId) delete r.registry[n];
      delete r.scopes[targetId];
      delete r.reads[targetId];
    });
  }

  /** Detach from everything and close the socket. Tabs stay open. */
  async disconnect() {
    for (const tab of this.sessions.values()) {
      // The answer to a JavaScript dialog goes before the session ends: after the end no session can answer it (board ab-exa).
      await tab.settleDialogs();
      tab.unwatchDialogs();
      await this.conn.send("Target.detachFromTarget", { sessionId: tab.sessionId }).catch(() => {});
    }
    this.sessions.clear();
    this.attachedTargets.clear();
    this.createdBlankTargets.clear();
    await this.conn.close();
  }
}

// ---------- tab ----------

export type Download = { path: string; suggestedFilename: string; url: string; bytes: number };
export type CapturedResponse = { url: string; status: number; mimeType: string; body: string };

export const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  // F1 to F12, key codes 112 to 123. Most are also Chrome's own shortcuts; keyFields sends them to the page only.
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: `F${i + 1}`, keyCode: 112 + i }])),
};

/**
 * The key fields of one Input.dispatchKeyEvent. A function key goes without nativeVirtualKeyCode: Chrome
 * then marks the event skip_if_unhandled, and never runs it as one of its own shortcuts, before the page
 * or after it (F1 help, F5 reload, F11 full screen, F12 DevTools, Control+F4 closes the tab; F3, F6, F7
 * and F10 take the focus to Chrome's own UI). The page still gets the key. (Chromium
 * content/browser/devtools/protocol/input_handler.cc, InputHandler::DispatchKeyEvent; measured in
 * test/live/function-keys/.) Other keys keep their native key code, as before.
 */
export function keyFields(key: string, code: string, keyCode: number, modifiers = 0) {
  return { key, code, windowsVirtualKeyCode: keyCode, ...(/^F\d+$/.test(code) ? {} : { nativeVirtualKeyCode: keyCode }), modifiers };
}

/** What the page gets when agent-browser dismisses a dialog of this type. */
const DISMISSED: Record<string, string> = {
  alert: "the dialog closed", confirm: "the page got false (Cancel)", prompt: "the page got null (Cancel)", beforeunload: "the tab stays on its page",
};

/** The DialogError of a dialog that opened during a command with no answer (Tab.onDialog); `retry`: how to answer it (Tab.dialogRetry). */
function dialogText(targetId: string, type: string, message: string, retry?: string): string {
  const said = message.length > 200 ? `${message.slice(0, 200)}...` : message;
  return `a JavaScript ${type} dialog opened on tab ${targetId.slice(0, 8)}: ${JSON.stringify(said)}. The command stopped, and agent-browser dismissed the dialog (${DISMISSED[type] ?? "the dialog closed"}), so that the tab does not stay blocked: while a dialog is open, Chrome answers no page call of the tab, and only the session that saw the dialog open can answer it. ${retry ?? "To accept the dialog, run the command again with --dialog accept (and --dialog-text TEXT for a prompt); --dialog dismiss dismisses it with no error"}`;
}

/**
 * How to answer a dialog that opened during open (review-213): open again would open a second tab, so the error names
 * the tab that stays open, goto on it with --dialog accept, and close.
 */
function openRetry(targetId: string, commandName: string): string {
  const id = targetId.slice(0, 8);
  return `The tab ${id} stays open: to accept the dialog, load the page again in that tab with \`${commandName} goto ${id} URL --dialog accept\` (and --dialog-text TEXT for a prompt), not with a second open, which opens another tab; \`${commandName} close ${id}\` closes it`;
}

/** The DialogError of a page that does not answer at the attach (AgentBrowser.pageAnswerMs). */
function blockedText(targetId: string, commandName: string): string {
  const id = targetId.slice(0, 8);
  return `tab ${id} does not answer: Chrome gave no answer to Page.enable in ${AgentBrowser.pageAnswerMs / 1000} s. Most likely a JavaScript dialog (alert, confirm, prompt or beforeunload) that opened before this command blocks the page, or a script keeps the page busy. Chrome lets only the session that saw a dialog open answer it, so no later command can accept or dismiss this one: \`${commandName} close ${id}\` closes the tab with the dialog open. To answer the dialog of a command, give that command --dialog accept or --dialog dismiss`;
}

/** An empty path is a usage error, before any CDP call: "" would be the current folder (fetchToFile wrote "./.part"). */
function notEmpty(path: string, method: string): void {
  if (path === "") throw new UsageError(`${method}: the path is empty`);
}

/**
 * The URL whose host the extension's guard judges (chrome-extension agent/guard.js, guardHost): an http(s) URL, or a
 * blob: URL's http(s) inner origin; undefined for any other URL (about:blank, data:, chrome-error:) and for one with no host.
 */
function webUrlOf(url: string): URL | undefined {
  try {
    let u = new URL(url);
    if (u.protocol === "blob:") u = new URL(u.origin);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? u : undefined;
  } catch { return undefined; }
}

/** Transfers never make a navigation prompt; name the host and the operator's list addition instead. */
function transferRefusal(url: string, s: Settings, message?: string): NotAllowedError {
  const origin = url.startsWith("blob:") ? new URL(url).origin : url;
  let host: string | undefined;
  try { host = new URL(origin).hostname || undefined; } catch { /* A URL without a host keeps its existing refusal. */ }
  const e = new NotAllowedError(host ? origin : url, message);
  if (host) {
    if (message) e.message = message.replace(url, () => host);
    e.message += `. Ask the operator to add ${host} to your browser list.`;
  }
  return e;
}

/** Transfers make no main-frame block event, so they must not promise a prompt. */
function assertTransferUrl(url: string, allow: readonly string[], s: Settings): void {
  if (!isAllowedUrl(url, allow)) throw transferRefusal(url, s);
}

/** A captured URL is checked once, at its start, against this connection's allowlist. A URL that does not parse is refused too. */
function assertDownloadUrl(url: string, allow: readonly string[], s: Settings): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw transferRefusal(url, s, `refusing download from ${url}: not a valid URL`); }
  if (parsed.protocol === "data:") return;
  if (parsed.protocol === "blob:") {
    if (/^https?:/.test(parsed.origin) && !isAllowedUrl(parsed.origin, allow))
      throw transferRefusal(url, s, `refusing download from ${url}: blob origin is not on the allowlist`);
    return;
  }
  if (!isAllowedUrl(url, allow)) throw transferRefusal(url, s, `refusing download from ${url}: URL is not on the allowlist`);
}

function hopRefusal(what: string, url: string, hop: string, s: Settings): NotAllowedError {
  return transferRefusal(hop, s, `refusing ${what} from ${url}: it redirects to ${hop}, which is not on the allowlist`);
}

/** Chrome's Fetch domain names a request's URL with no fragment. */
function requestUrlOf(url: string): string {
  const u = new URL(url);
  u.hash = "";
  return u.href;
}

/** In CDP's urlPattern '*' and '?' are wildcards, and a backslash escapes. */
const exactPattern = (url: string) => url.replace(/[\\*?]/g, "\\$&");

function redirectOf(p: any): string | undefined {
  const status = Number(p?.responseStatusCode);
  if (!(status >= 300 && status < 400)) return undefined;
  const location = headerObject(p?.responseHeaders)["location"];
  if (!location) return undefined;
  try { return requestUrlOf(new URL(location, String(p.request?.url)).href); } catch { return undefined; }
}

/** Fetch gives response headers as a list of {name, value}, Network as an object. */
function headerObject(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(headers)) { for (const h of headers) if (h && typeof h.name === "string") out[h.name.toLowerCase()] = String(h.value ?? ""); }
  else if (headers && typeof headers === "object") for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = String(v);
  return out;
}

type Captured = { path: string; name: string; suggestedFilename: string; url: string; guid?: string };

function bounded<T>(work: Promise<T>, deadline: number | undefined, signal: AbortSignal | undefined, what: string, limit = "the capture's timeout"): Promise<T> {
  if (deadline === undefined && !signal) return work;
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined, onAbort = () => {};
  const end = new Promise<never>((_resolve, reject) => {
    if (deadline !== undefined) timer = setTimeout(() => reject(new Error(`${what}: no answer before ${limit}`)), Math.max(0, deadline - Date.now()));
    onAbort = () => reject(new Error(`${what}: stopped`));
    if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([work, end]).finally(() => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); });
}

const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const EXTENSIONS: Record<string, string> = { "application/pdf": ".pdf", "text/csv": ".csv", "application/json": ".json", "application/zip": ".zip",
  "text/plain": ".txt", "image/png": ".png", "image/jpeg": ".jpg" };
const MAX_NAME_BYTES = 200;
const mediaTypeOf = (value: string | undefined) => (value ?? "").split(";")[0].trim().toLowerCase();

function fileNameOf(url: string, disposition: string, type: string): string {
  const decode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
  const star = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(disposition);
  const plain = /filename\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/i.exec(disposition);
  const names = [star ? decode(star[1].trim()) : "", plain ? plain[1]?.replace(/\\(.)/g, "$1") ?? plain[2] : "", decode(new URL(url).pathname.split("/").pop() ?? "")];
  let name = names.map((n) => (n.split(/[\\/]/).pop() ?? "").replace(/[\x00-\x1f\x7f]/g, "").trim()).find((n) => n && n !== "." && n !== "..") ?? "download";
  if (EXTENSIONS[type] && !/\.[a-z0-9]{1,8}$/i.test(name)) name += EXTENSIONS[type];
  if (Buffer.byteLength(name) <= MAX_NAME_BYTES) return name;
  const ext = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0] ?? "", stem = [...name.slice(0, name.length - ext.length)];
  while (stem.length && Buffer.byteLength(stem.join("") + ext) > MAX_NAME_BYTES) stem.pop();
  return stem.join("") + ext;
}

/** An exact page size for a screenshot or a recording: CSS pixels and a device pixel ratio. */
export type Viewport = { width: number; height: number; scale: number };

/** The capture of a shot's picture (Tab.whileDrawnForShot gives it to the shot); `resized`: under the shot's size override. */
type OwnCapture = (params: Record<string, unknown>, resized?: boolean) => Promise<{ data: string }>;
/**
 * What Tab.whileDrawnForShot gives the shot: its own capture, and `underLeft`, for a shot with a size override, before
 * the override is cleared: last captures go out under the override, when Chrome can still end them, and it gives the
 * number of the shot's captures sent under the override that Chrome may still hold.
 */
type ShotCaptures = { own: OwnCapture; underLeft: () => Promise<number> };
/** The cheapest capture, with no clip: for Tab.whileDrawn and Tab.whileDrawnForShot, which do not use its picture. */
const HOLD_CAPTURE = { format: "jpeg", quality: 1, optimizeForSpeed: true };

/** A shot whose own capture Chrome did not end in time. */
export class ShotTimeout extends Error {
  readonly head: string;
  readonly tail: string;
  constructor(head: string, tail: string) {
    super(`${head}. ${tail}`);
    this.head = head;
    this.tail = tail;
  }
  /**
   * Add the shot's whole time after the head of the message (and of the stack, which starts with it).
   * Only the head changes: a note that came later (withCleanupErrors) stays. V8 builds the stack text on its first
   * read, so it can already hold the new message.
   */
  gaveUpAfter(ms: number) {
    const mark = `${this.head}; the shot gave up after `;
    const head = `${mark}${(ms / 1000).toFixed(1)} s`;
    if (!this.message.includes(mark)) this.message = this.message.replace(this.head, head);
    if (this.stack?.includes(this.head) && !this.stack.includes(mark)) this.stack = this.stack.replace(this.head, head);
  }
}

/** True when `p` has not settled after `ms`. */
async function late(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p.then(() => false, () => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), ms); })]);
  } finally { clearTimeout(timer); }
}

/**
 * The captures that keep Chrome drawing a tab's page while it is not in front (Tab.whileDrawn, Tab.whileDrawnForShot),
 * in the order sent. Done: Chrome answered it, refused it, or ended it with a later one (Chrome ends every earlier
 * capture with a later one). A capture that timed out is not done: Chrome may still hold it.
 */
class HeldCaptures {
  private readonly sent: { done: boolean; under: boolean }[] = [];
  private readonly tab: Tab;
  constructor(tab: Tab) { this.tab = tab; }

  /** The captures in flight. */
  held(): number { return this.sent.filter((c) => !c.done).length; }

  /** The captures in flight that went out under a size override (`under`): each sets it again when it ends. */
  heldUnder(): number { return this.sent.filter((c) => !c.done && c.under).length; }

  /** Track a capture (any params; `under`: sent under a size override): when it ends, it and every earlier one are done. */
  track<R>(p: Promise<R>, under = false): Promise<R> {
    const me = { done: false, under };
    this.sent.push(me);
    return p.then((v) => { for (const c of this.sent.slice(0, this.sent.indexOf(me) + 1)) c.done = true; return v; },
      (e) => { if (e instanceof CDPError && e.code !== undefined) me.done = true; throw e; });
  }

  /**
   * The cheapest capture, with no clip (a clip resizes the page for the capture). Its picture is not
   * used. True when it ended, else why not: a timeout, or Chrome's own error.
   */
  capture(timeoutMs: number, under = false): Promise<true | string> {
    return this.track(this.tab.send("Page.captureScreenshot", HOLD_CAPTURE, timeoutMs), under).then(() => true as const, (e) =>
      e instanceof CDPError && /no response after/.test(e.message) ? `did not end in ${timeoutMs / 1000} s` : `failed (${(e as Error).message})`);
  }

  /**
   * The last captures, when one is in flight: true when they ended, else why the last one did not. The last capture
   * ends after the next frame (45 to 100 ms on the Linux server; about 1 s in the default mode), and every earlier one with it.
   * When it waits too (the earlier ones ended just before it was sent, on a page that draws nothing new), it holds
   * the page drawing, so one more ends it: at most three more.
   */
  async last(timeoutMs: number, under = false): Promise<true | string> {
    return this.held() ? this.chain(timeoutMs, under) : true;
  }

  /** The chain of last(), also when this object sent no capture: a later capture ends every earlier one (Tab.endSizeLeft). */
  async chain(timeoutMs: number, under = false): Promise<true | string> {
    let last = this.capture(timeoutMs, under);
    for (let more = 0; more < 3; more++) {
      if (!(await late(last, 250))) break;
      last = this.capture(timeoutMs, under);
    }
    return last;
  }
}

/** The log line of last captures that did not end (Tab.whileDrawn, Tab.whileDrawnForShot); `note` comes at its end. */
function stayLine(targetId: string, hidden: boolean, why: string, left: number, note = ""): string {
  return `agent-browser: the last ${hidden ? "hidden " : ""}capture of tab ${targetId.slice(0, 8)} ${why}; ${left} capture${left > 1 ? "s" : ""} of it stay${left > 1 ? "" : "s"} in flight, and Chrome can keep drawing that background tab until its next capture${note}`;
}

export class Tab {
  readonly browser: AgentBrowser;
  readonly targetId: string;
  readonly sessionId: string;
  /** How this page is driven (AgentBrowser.driveOf): a window of its own, or one of the old modes of a tab. */
  readonly drive: Drive;

  constructor(browser: AgentBrowser, targetId: string, sessionId: string, drive?: Drive) {
    this.browser = browser;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.drive = drive ?? browser.driveOf?.(targetId) ?? "focus-emulation";
    this.stopped = new Promise<never>((_resolve, reject) => { this.stop = reject; });
    this.stopped.catch(() => {}); // handled: a command that ended first never waits on it
  }

  // ---- JavaScript dialogs (board ab-exa)

  /** The JavaScript dialogs that opened on this tab's session, each with the answer it got (a command's result names them). */
  readonly dialogs: DialogInfo[] = [];
  /**
   * The command's answer to a JavaScript dialog (alert, confirm, prompt, beforeunload) that opens during it. With no
   * answer (undefined, the default), the dialog ends the command at once: each call of the tab that waits fails with a
   * DialogError, and so does each later one, `stopped` rejects, and the dialog is dismissed before the session ends.
   * Chrome answers no call of a page while a dialog is open on it, and only a session that saw the dialog open can
   * answer it (AgentBrowser.pageAnswerMs): a dialog that this session left open would block the tab for every later
   * command.
   */
  dialogAnswer: DialogAnswers | undefined;
  /** The page gave no answer to the attach's Page.enable (AgentBrowser.attach with wait false): an earlier dialog most likely blocks it. */
  blocked = false;
  /** @internal The end of a dialog's DialogError: how to answer the dialog (default: the same command with --dialog); AgentBrowser.open names its tab. */
  dialogRetry: string | undefined;
  /** Rejects with the DialogError when a dialog with no answer ended the command: onTab races the command with it. */
  readonly stopped: Promise<never>;
  private stop!: (e: DialogError) => void;
  private dialogStop: DialogError | undefined;
  private answering = new Set<Promise<void>>();
  private offDialogs: (() => void) | undefined;

  /** @internal Watch this session's Page.javascriptDialogOpening (AgentBrowser.attach, before Page.enable). */
  watchDialogs(): void {
    this.offDialogs ??= this.browser.conn.on("Page.javascriptDialogOpening", (p: { type?: string; message?: string }, sid?: string) => {
      if (sid === this.sessionId) this.onDialog(String(p?.type ?? "dialog"), String(p?.message ?? ""));
    });
  }

  /** @internal The end of the session's watches: its dialogs, and its navigations (Tab.blockedHost). */
  unwatchDialogs(): void {
    this.offDialogs?.(); this.offDialogs = undefined;
    this.offNavigations?.(); this.offNavigations = undefined;
  }

  // ---- the host of a blocked navigation (board ab-nfn)

  /**
   * The extension that guards the agent browser sends a tab whose main frame starts a navigation off its list to
   * about:blank (chrome-extension agent/guard.js, layers 2 and 3), so the tab's URL names no host after it; the
   * operator's prompt names the host of that navigation's URL.
   */
  private readonly navigationsOff = new Map<string, string | undefined>();
  private offNavigations: (() => void) | undefined;

  /**
   * Measured on the Linux server (Chromium 156, 2026-11-27): a script's location change gives
   * Page.frameRequestedNavigation (currentTab) and Page.frameStartedNavigating with the new URL, before any commit; an
   * HTTP redirect gives no event with the new URL before the commit (Page.frameNavigated); an error page commits as
   * chrome-error://chromewebdata/ with the failed URL in unreachableUrl.
   *
   * From the code, not measured on Chrome (board ab-81e): a subframe of the page's process sends its events on this
   * session with its own id; a cross-site subframe in a process of its own is a target of its own (type iframe), which
   * agent-browser never attaches (no Target.setAutoAttach for frames; record.ts attaches workers only), so no event of
   * it reaches this connection. A navigation of the top frame that a subframe starts (target _top) is the main frame's:
   * its events name the frame that navigates (the CDP docs).
   */
  private watchNavigations(): void {
    this.navigationsOff.clear();
    if (this.offNavigations) return;
    const conn = this.browser.conn, guardCovers = guardMatcher(this.browser.allow);
    const seen = (frameId: unknown, url: unknown, committed: boolean) => {
      if (typeof frameId !== "string" || typeof url !== "string") return;
      const web = webUrlOf(url);
      if (web === undefined) return; // about:blank, data:, chrome-error: the extension's guard judges no host there either
      if (!guardCovers(web.hostname)) this.navigationsOff.set(frameId, web.hostname);
      else if (committed) this.navigationsOff.set(frameId, undefined);
    };
    const offs = [
      conn.on("Page.frameRequestedNavigation", (p: { frameId?: unknown; url?: unknown; disposition?: unknown }, sid?: string) => {
        if (sid === this.sessionId && p?.disposition === "currentTab") seen(p.frameId, p.url, false);
      }),
      conn.on("Page.frameStartedNavigating", (p: { frameId?: unknown; url?: unknown }, sid?: string) => {
        if (sid === this.sessionId) seen(p?.frameId, p?.url, false);
      }),
      conn.on("Page.frameNavigated", (p: { frame?: { id?: unknown; url?: unknown; unreachableUrl?: unknown } }, sid?: string) => {
        if (sid === this.sessionId && p?.frame) seen(p.frame.id, p.frame.unreachableUrl || p.frame.url, true);
      }),
    ];
    this.offNavigations = () => { for (const off of offs) off(); };
  }

  /**
   * Limit: when Page.navigate itself is refused, the tab has no main frame id yet, so the refusal gets the plain words
   * (boards ab-81e, ab-9au).
   */
  blockedHost(): string | undefined {
    return this.mainFrameId === undefined ? undefined : this.navigationsOff.get(this.mainFrameId);
  }

  private onDialog(type: string, message: string): void {
    const answer = this.dialogStop ? undefined : this.dialogAnswer?.(type);
    if (answer) {
      this.dialogs.push({ type, message, accepted: answer.accept });
      this.answerDialog(answer);
      return;
    }
    // After the command stopped, a later dialog (a page that alerts when its confirm got Cancel) is dismissed too.
    this.dialogs.push({ type, message, accepted: false });
    if (!this.dialogStop) {
      const text = dialogText(this.targetId, type, message, this.dialogRetry);
      this.dialogStop = new DialogError(text);
      this.browser.conn.stopSession(this.sessionId, () => new DialogError(text));
      this.stop(this.dialogStop);
    }
    this.answerDialog({ accept: false });
  }

  private answerDialog(a: DialogAnswer): void {
    const params = { accept: a.accept, ...(a.accept && a.promptText !== undefined ? { promptText: a.promptText } : {}) };
    const sent: Promise<void> = this.browser.conn.send("Page.handleJavaScriptDialog", params, this.sessionId, 5000, { through: true })
      .then(() => {}, (e) => { this.browser.settings.log(`agent-browser: the answer to a dialog on tab ${this.targetId.slice(0, 8)} failed (${(e as Error).message})`); })
      .finally(() => { this.answering.delete(sent); });
    this.answering.add(sent);
  }

  /**
   * @internal Before the session ends (AgentBrowser.disconnect): the answers to the dialogs have gone, and, after a
   * dialog, one read of the page has answered. Chrome answers that read only when no dialog blocks the page, so a dialog
   * that the page opens right after the answer (an alert after a dismissed confirm) gets its answer too, before the end.
   * At most 5 rounds of 2 s.
   */
  async settleDialogs(): Promise<void> {
    if (!this.dialogs.length) return;
    for (let round = 0; round < 5; round++) {
      const seen = this.dialogs.length;
      await Promise.all([...this.answering]);
      await this.browser.conn.send("Page.getFrameTree", {}, this.sessionId, 2000, { through: true }).catch(() => {});
      if (this.dialogs.length === seen && !this.answering.size) return;
    }
  }

  /**
   * @internal Page.enable at the attach. `wait`: a page that does not answer it in AgentBrowser.pageAnswerMs gives a
   * DialogError. With no `wait` (close), a page that does not answer in 1 s is `blocked`, and the attach goes on: Chrome
   * turns the session's Page events on at once (a dialog that opens from then on is seen), and answers when the page runs.
   */
  async enablePage(wait: boolean): Promise<void> {
    const enabled = this.send("Page.enable", {}, wait ? AgentBrowser.pageAnswerMs : undefined);
    if (!wait) {
      let timer: NodeJS.Timeout | undefined;
      const answered = await Promise.race([enabled.then(() => true, () => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), 1000); })]);
      clearTimeout(timer);
      if (!answered) this.blocked = true;
      return;
    }
    try { await enabled; } catch (e) {
      if (!(e instanceof CDPError) || !/no response after/.test(e.message)) throw e;
      this.blocked = true;
      throw new DialogError(blockedText(this.targetId, this.browser.settings.commandName));
    }
  }

  private isolatedContextId?: number;
  private mainFrameId?: string;

  send<T = any>(method: string, params: object = {}, timeoutMs?: number): Promise<T> {
    return this.browser.conn.send<T>(method, params, this.sessionId, timeoutMs);
  }

  /**
   * Timing of a shot under whileDrawnForShot (ab-b84.17), in ms. `framesMs`: the limit of the wait for two
   * frames after the shot's first capture. `lateMs`: when the shot's own capture has not ended after
   * this long, one more capture goes out to end it. `ownMs`: the timeout of the shot's own capture.
   * `lastMs`: the timeout of each last capture (also after input). `underMs`: how long a failed shot
   * that changed the size waits for its captures sent under the size override to end by themselves, before its last
   * captures go out under it. Static, so that a test can make them shorter.
   * Measured on the Linux server with Chromium 156 (2026-11-05, 12 shots in the default mode and 6 with
   * hiddenDrive; README, **A shot, in both modes**): the two frames came in 0.02 to 2.03 s in the
   * default mode (a background tab draws about once a second there), and in 0.02 s with hiddenDrive;
   * the shot's own capture then ended in 1.07 to 2.10 s, and in 0.07 s.
   */
  static readonly shotTiming = { framesMs: 5000, lateMs: 3000, ownMs: 30_000, lastMs: 5000, underMs: 3000 };

  /**
   * Run `fn` (input) while Chrome draws this tab's page: with hiddenDrive (ab-v16.15). Else, or with hiddenDrive for
   * a tab in front, `fn` runs as it is: focus emulation (attach) or the tab itself makes Chrome draw; a page in a
   * window of its own comes in front of its window first (toFront). A shot has a method of its own
   * (whileDrawnForShot). Chrome draws no frame of a tab that is not in front. There a page that never drew one (it
   * loaded in the background) drops each click and key (Blink drops input until a page's first commit), a mouse
   * move waits for the next frame (up to 5 s, Blink's fallback timer), and a shot waits for a frame that never
   * comes. A Page.captureScreenshot in flight makes Chrome draw the tab and leaves the page hidden (a hidden
   * capture, stay_hidden in Chromium's page_handler.cc): the page sees no visibilitychange. So one capture is in
   * flight while `fn` runs, and a last one ends them all: after it, Chrome draws nothing again. Measured on the Linux server
   * with Chromium 156 (test/live/background-tabs/visibility.ts; README, **A command on a background tab: two
   * modes**).
   *
   * How a capture ends. Chrome ends a capture when the frame that it forces is presented
   * (RenderWidgetHostImpl::GetSnapshotFromBrowser waits for ForceRedraw), and a frame of a tab that is
   * not in front is never on screen: it counts only when a later frame replaces it. A page that changes
   * by itself (a caret, an animation) draws one; on a page that does not change, only a later capture
   * does, and Chrome then ends every earlier capture with it. But two captures sent before Chrome drew
   * a frame share the frame that they force, and nothing replaces it: then both wait.
   *
   * The allowlist is checked before the first capture: a page off it gets none. When `fn` itself takes
   * the tab off the list (a click on a link), the last captures still reach the new page; their
   * pictures are dropped, as every hold capture's is.
   *
   * `repeat` sends a new capture each time one ends (on a page that draws by itself, each one ends after
   * a frame).
   */
  private async whileDrawn<T>(fn: () => Promise<T>, opts: { repeat?: boolean } = {}): Promise<T> {
    await this.endSizeLeft();
    if (this.drive !== "hidden") { await this.toFront(); return fn(); }
    await this.assertAllowed();
    if (await this.evaluate(() => document.visibilityState) !== "hidden") return fn();
    const caps = new HeldCaptures(this);
    let done = false;
    void (async () => { while ((await caps.capture(10 * 60_000)) === true && opts.repeat && !done); })();
    try {
      // The first frame ends Blink's input suppression, the second one comes after its commit.
      await this.twoFrames(2000);
      return await fn();
    } finally {
      done = true;
      const r = await caps.last(Tab.shotTiming.lastMs);
      if (r !== true) this.browser.settings.log(stayLine(this.targetId, true, r, caps.held()));
    }
  }

  /**
   * Run a shot (`fn`) while Chrome draws this tab's page (ab-b84.17): in both modes, and also for a page in a window
   * of its own. With hiddenDrive for a tab in front, `fn` runs as it is. It works as whileDrawn (see there: how a
   * capture ends) with these differences.
   *
   * After its first capture, the shot waits for two frames (`twoFrames`) before its own capture goes out: that frame
   * between them is what ends the first capture and the shot's own. review-41 measured it on the Linux server:
   * with no wait, 8 of 8 default-mode shots and 4 of 4 hiddenDrive shots failed after 30 s. The second
   * frame is for a complete picture too: a frame drawn just after Chrome starts to draw a page can lack
   * the tiles below its first row (a shot of only the top 256 px, once in 30 shots of a hidden tab).
   * In the default mode, Chrome draws a background tab about once a second, so the wait takes up to 2 s
   * there; its limit is `shotTiming.framesMs`. When the limit comes first, a log line says so. With one
   * frame the shot goes on; with none it fails at once with a clear error: Chrome would end neither
   * capture, and the shot would wait 30 s for nothing. Focus emulation makes every page "visible", so in
   * the default mode a shot cannot tell a tab in front from a background one, and always gets a capture
   * in flight; in front it ends after a frame.
   *
   * The shot's own capture can still wait alone: when the first capture ended before it went out. A
   * shot that changes the size (`shot --size`, `shot --full`) lays the page out again, and with
   * hiddenDrive that relayout ended the first capture of a still page in `shot --size`'s 0.5 s settle
   * (review-41b on the Linux server: 3 of 3 such shots waited for the fallback below, 3.6 s). So when no capture
   * is in flight just before such a shot's own capture, one more first capture goes out, and two frames
   * (then 5 of 5 took 0.6 s). For a full-page capture this is the only help: it changes the device
   * emulation while it waits, so no capture may go out during it. A plain shot of a tab in front gets
   * no new first capture: there the first one ends after a frame, and so does the shot's own. For the
   * other cases (the page changed once by itself), when the shot's own capture, not a full-page one,
   * has not ended after `shotTiming.lateMs`, one more capture goes out to end it (a log line says so),
   * up to three; with no frame wait (a mutation check), such shots then ended at 3.1 to 4.1 s. The
   * shot waits for the new first capture and these captures to end before it returns, and so before a
   * size override is cleared: a capture sent while the override is set sets it again when it ends
   * (Chromium's PageHandler::ScreenshotCaptured restores the emulation that it found). When a capture
   * of the shot failed (its timeout), Chrome may still hold it, and the last captures end it: one
   * chain; when they do not end, no more go out (review-41b: two chains took 42 s and left 13
   * captures). With a size override, they go out under it, before it is cleared (`underLeft`), and the
   * override is cleared only when no capture sent under it is left in flight; else it stays set
   * (screenshotNow, sizeLeft). After a failed full-page capture, or with no frame, a log line says
   * that captures stay in flight instead. The error of a capture that timed out gives the shot's
   * whole time.
   *
   * The allowlist is checked before the first capture, as in whileDrawn. A shot checks it again after its own
   * capture and writes no file for a tab that left it; when the main frame goes to a new page during
   * the shot, the shot fails at once (Chrome may not end a capture of the old page: in the default mode
   * the shot's own capture waited 30 s).
   *
   * Only the first capture goes out, not one each time one ends (whileDrawn's `repeat`): the shot's own capture can
   * change the device emulation (a clip, a size); a capture sent during that change would set it again when it ends.
   * `fn` gets the capture for the shot's own picture (`own`): the one described above; and `underLeft` (ShotCaptures).
   */
  private async whileDrawnForShot<T>(fn: (shot: ShotCaptures) => Promise<T>): Promise<T> {
    await this.endSizeLeft();
    const hidden = this.drive === "hidden", log = this.browser.settings.log, tab = this.targetId.slice(0, 8);
    await this.assertAllowed();
    if (hidden && await this.evaluate(() => document.visibilityState) !== "hidden")
      return fn({ own: (params) => this.send("Page.captureScreenshot", params, Tab.shotTiming.ownMs), underLeft: async () => 0 });
    const { framesMs, lateMs, ownMs, lastMs } = Tab.shotTiming, t0 = Date.now();
    // drew: false when Chrome drew no frame in the wait: then no capture can end. ownClip: a full-page
    // capture of the shot failed: Chrome may still hold it, and its emulation. chainFailed: the last
    // captures did not end: Chrome draws nothing now, and more captures would only wait too. The
    // captures that went out under a size override: caps.heldUnder().
    let drew = true, ownClip = false, chainFailed = false;
    const caps = new HeldCaptures(this);
    // When the main frame goes to a new page during a shot, Chrome may not end the captures of the old
    // page (review-41b on the Linux server, default mode: the shot's own capture failed after 30 s, though later
    // captures ended; review-41c: after a same-site navigation one ended 50 ms after the shot failed).
    // So the shot fails at once then, also in its frame waits.
    const stopNav = new AbortController();
    let navigatedNow = false;
    const navError = () => new Error(`shot: tab ${tab} went to a new page during the shot, and Chrome may not end a capture of the old page; no shot is taken. Read the page again, then take the shot.`);
    const navigated: Promise<never> = this.browser.conn.waitForEvent<{ frame: { parentId?: string } }>("Page.frameNavigated",
      { sessionId: this.sessionId, predicate: (p) => !p.frame.parentId, timeoutMs: 60 * 60_000, signal: stopNav.signal })
      .then(() => { navigatedNow = true; throw navError(); }, () => new Promise<never>(() => {}));
    navigated.catch(() => {}); // handled: a navigation when nothing waits on it is no unhandled rejection
    const framesForShot = async () => {
      // A navigation can give Chrome's own error before Page.frameNavigated: the isolated world of the frame wait
      // is gone ("Cannot find context with specified id", review-41e), or the target is.
      const n = await Promise.race([navigated, this.twoFrames(framesMs).catch((e) => {
        throw e instanceof CDPError && /Inspected target navigated or closed|Cannot find context with specified id/.test(e.message) ? navError() : e;
      })]);
      if (n === 2) return;
      log(`agent-browser shot: tab ${tab} drew ${n} of 2 frames in ${framesMs / 1000} s after a capture of its shot; ${n ? "the shot goes on" : "the shot fails"}`);
      if (n) return;
      drew = false;
      throw new Error(`shot: Chrome drew no frame of tab ${tab} in ${framesMs / 1000} s after the shot's first capture. Chrome ends a capture only after it draws a frame, so the shot's capture would wait for ever (a loaded machine, or a page that hangs). Try the shot again.`);
    };
    // A log line's note, only when captures that went out under the size override stay in flight.
    const underNote = () => { const u = caps.heldUnder(); return u ? `; ${u} of them went out under the size override` : ""; };
    const lastCaptures = async (under = false) => {
      const n = caps.held();
      if (!n) return;
      if (!drew || ownClip || chainFailed) {
        // With no frame, no capture can end now; the tab's next command ends them all. After a failed
        // full-page capture, a capture sent now would set that capture's emulation again when it ends.
        const cause = ownClip ? "a full-page capture failed" : chainFailed ? "the last captures did not end" : "Chrome drew no frame";
        log(`agent-browser shot: ${n} capture${n > 1 ? "s" : ""} of tab ${tab} stay${n > 1 ? "" : "s"} in flight (${cause}); Chrome can keep drawing that background tab until its next capture${underNote()}`);
        return;
      }
      const r = await caps.last(lastMs, under);
      if (r === true) return;
      chainFailed = true;
      log(stayLine(this.targetId, hidden, r, caps.held(), underNote()));
    };
    const own: OwnCapture = async (params, resized = false) => {
      const clip = "clip" in params, rearm: Promise<true | string>[] = [];
      // A navigation in the settle: send nothing under the size override.
      if (navigatedNow) throw navError();
      // The captures sent under a size override: each found it, and sets it again when it ends (see screenshotNow).
      // After a failure the shot waits for them to end by themselves, at most underMs (after a navigation during the
      // shot they ended 25 ms to 1.1 s later, review-41d on the Linux server), before its last captures go out under it.
      const under: Promise<unknown>[] = [];
      const afterUnder = async () => {
        if (!resized || !under.length || !(await late(Promise.allSettled(under), Tab.shotTiming.underMs))) return;
        log(`agent-browser shot: the captures of tab ${tab} sent under the size override did not end in ${Tab.shotTiming.underMs / 1000} s after the shot failed`);
      };
      if ((clip || resized) && !caps.held()) {
        rearm.push(caps.capture(10 * 60_000, resized));
        if (resized) under.push(rearm[0]);
        try { await framesForShot(); } catch (e) { await afterUnder(); throw e; }
      }
      const shot = caps.track(this.send<{ data: string }>("Page.captureScreenshot", params, ownMs), resized);
      if (resized) under.push(shot);
      const result = Promise.race([shot, navigated]);
      const kicks: Promise<true | string>[] = [];
      while (!clip && kicks.length < 3 && await late(result, lateMs)) {
        log(`agent-browser shot: the shot's capture of tab ${tab} did not end in ${((kicks.length + 1) * lateMs) / 1000} s; one more capture goes out to end it`);
        kicks.push(caps.capture(10 * 60_000, resized));
        if (resized) under.push(kicks.at(-1)!);
      }
      let ok = false;
      try {
        const r = await result;
        ok = true;
        return r;
      } catch (e) {
        if (clip) ownClip = true;
        const timedOut = e instanceof CDPError && /no response after/.test(e.message);
        // Not after a timeout: Chrome then drew no frame for ownMs, and the captures would only wait too.
        if (!timedOut) await afterUnder();
        // Chrome's own error can come before Page.frameNavigated (review-41d: 4 of 56 hidden-drive runs).
        if (e instanceof CDPError && /Not attached to an active page|Inspected target navigated or closed/.test(e.message)) throw navError();
        if (timedOut)
          throw new ShotTimeout(`shot: Chrome did not end the shot's capture of tab ${tab} in ${ownMs / 1000} s${kicks.length ? ` (also not with ${kicks.length} more capture${kicks.length > 1 ? "s" : ""})` : ""}`,
            "Chrome ends a capture only after it draws a frame of the tab: a loaded machine, a page that hangs or goes to a new page, or a tab that Chrome no longer draws can stop that. Try the shot again.");
        throw e;
      } finally {
        // Before a size override is cleared: a capture sent while it is set sets it again when it ends.
        // The new first capture ends with the shot's own, just before it; an extra one just after it.
        // After a failure, the last captures come later: under the size override (underLeft), or after the shot.
        if (ok && (rearm.length || kicks.length)) {
          await late(Promise.all([...rearm, ...kicks]), 250);
          await lastCaptures(resized);
        }
      }
    };
    // The shot's last captures under its size override, before screenshotNow clears it: they end the captures that
    // went out under it while it is still set. Not when no capture can end now (as in lastCaptures).
    const underLeft = async () => {
      if (caps.heldUnder() && drew && !ownClip && !chainFailed) await lastCaptures(true);
      return caps.heldUnder();
    };
    void caps.capture(10 * 60_000);
    let failure: unknown;
    try {
      await framesForShot();
      return await fn({ own, underLeft });
    } catch (e) {
      failure = e;
      throw e;
    } finally {
      // After the size override was cleared, no capture that went out under it is in flight (screenshotNow).
      await lastCaptures();
      stopNav.abort();
      // The shot's true time, with its last captures.
      if (failure instanceof ShotTimeout) failure.gaveUpAfter(Date.now() - t0);
    }
  }

  /**
   * A shot with a size override left it set (screenshotNow): captures that went out under it may still end, and one
   * that ends after a clear sets the view to the shot's size for good. Chrome clears it at the end of the tab's
   * session (AgentBrowser.disconnect, at the end of each command), and drops those captures with it. On a tab that
   * stays attached, its next input, shot, record or goto first ends them under the override, then clears it
   * (endSizeLeft); a read (text, outline, eval, waitFor) before that sees the shot's size.
   */
  private sizeLeft = false;
  /** The endSizeLeft that runs now: a later caller waits for it, and sends no captures and no clear of its own. */
  private endingSize?: Promise<void>;

  /**
   * When a shot left its size override set (sizeLeft): last captures under it; when the last one ended, every earlier
   * one did: then the clear. Each input runs it first (whileDrawn; byHand, also for record in a window of its own;
   * setFiles), and so do a shot (whileDrawnForShot), recordTab, which sets an override of its own (review-65), and
   * goto, whose new page would load at the shot's size (review-65b). One at a time (review-65b): two calls at the same
   * time each sent captures and a clear, and a capture of one ended after the clear of the other.
   *
   * Each caller checks the page first (assertAllowed), outside the shared ending: a page off the allowlist or out of
   * the pinned window gets no capture for input, a shot or a record. goto alone ends it with no page check
   * (#endSizeLeftFor, `leaving`).
   * @internal
   */
  endSizeLeft(): Promise<void> {
    return this.#endSizeLeftFor({ leaving: false });
  }

  /**
   * endSizeLeft; for goto alone (`leaving`) with no page check: goto leaves the page at once, to a URL that it checked
   * itself, and it must be able to leave a page that went off the list or out of the pinned window (review-65c N1: it
   * refused there, and so did each later goto on that Tab). Then only the captures (their pictures dropped) and the
   * clear go to that page, and no code of agent-browser's; the page's own code can still run for them (a capture makes
   * Chrome draw the page, so its requestAnimationFrame callbacks run; the clear can fire its resize handlers; review-70
   * note 4). Private (review-70 note 5): as an option of the public endSizeLeft, a library program could send those
   * captures and the clear to such a page, with no navigation after them. A JavaScript #private method, as is
   * #endSizeLeftNow (review-92 note 3): a TypeScript private method is private only to the compiler, and a program can
   * call it when it runs (tab["endSizeLeftFor"]).
   */
  async #endSizeLeftFor(opts: { leaving: boolean }): Promise<void> {
    if (!this.sizeLeft) return;
    if (!opts.leaving) await this.assertAllowed();
    // The ending that runs now, also when its clear is still on its way; else a new one, if the size is still left.
    if (this.endingSize) return this.endingSize;
    if (this.sizeLeft) return this.endingSize = this.#endSizeLeftNow().finally(() => { this.endingSize = undefined; });
  }

  /**
   * The last captures under the override, then the clear, with no page check: #endSizeLeftFor checks the page first,
   * except for goto.
   */
  async #endSizeLeftNow(): Promise<void> {
    const r = await new HeldCaptures(this).chain(Tab.shotTiming.lastMs, true);
    if (r !== true) {
      this.browser.settings.log(`agent-browser: the last capture of tab ${this.targetId.slice(0, 8)} under the size override that a shot left set ${r}; the override stays set`);
      return;
    }
    this.sizeLeft = false;
    await this.send("Emulation.clearDeviceMetricsOverride");
  }

  /**
   * The tab's info in Chrome's target list (Target.getTargetInfo): Chrome's browser side answers, and nothing reaches the
   * page, which can be off the allowlist. It is the URL that the tab shows (assertAllowed: how it can differ from the
   * document's).
   */
  private async listedInfo(): Promise<TargetInfo> {
    const { targetInfo } = await this.browser.conn.send("Target.getTargetInfo", { targetId: this.targetId });
    return targetInfo;
  }

  /** Both URLs and a blank document's origin pass (assertAllowed's two reads; no pinned-window check or page code). */
  private async onList(): Promise<boolean> {
    const allow = this.browser.allow;
    const listed = await this.listedInfo();
    if (!isAllowedUrl(listed?.url ?? "", allow)) return false;
    try { this.assertDocumentAllowed(await this.documentInfo()); return true; }
    catch (e) { if (e instanceof NotAllowedError) return false; throw e; }
  }

  /** Two animation frames of the page, at most `ms`: the number that came (whileDrawn, whileDrawnForShot). */
  private twoFrames(ms: number): Promise<number> {
    return this.evaluate((ms: number) => new Promise<number>((r) => {
      let n = 0;
      const t = setTimeout(() => r(n), ms);
      const frame = () => { if (++n < 2) requestAnimationFrame(frame); else { clearTimeout(t); r(n); } };
      requestAnimationFrame(frame);
    }), ms);
  }

  /**
   * The URL of the main frame's document (location.href: its URL and its fragment), from Chrome's frame tree
   * (Page.getFrameTree): no code runs in the page for it (board ab-b84.20), which can be off the allowlist.
   */
  async url(): Promise<string> {
    return (await this.documentInfo()).url;
  }

  /** The URL and origin of the same main-frame document, from one browser metadata answer. */
  private async documentInfo(): Promise<{ url: string; securityOrigin: string }> {
    const { frameTree } = await this.send("Page.getFrameTree");
    this.mainFrameId ??= frameTree.frame.id;
    return { url: `${frameTree.frame.url}${frameTree.frame.urlFragment ?? ""}`,
      securityOrigin: String(frameTree.frame.securityOrigin ?? "") };
  }

  private assertDocumentAllowed({ url, securityOrigin }: { url: string; securityOrigin: string }): void {
    assertAllowedUrl(url, this.browser.allow);
    if (url !== "about:blank") return;
    // A blank popup can inherit an off-list iframe's origin. Chromium 156 reports "://" for both such popups
    // and new tabs (test/live/blank-origin.ts). An absent opener does not prove safety: it can go away.
    // Trust only a blank this connection created, before any navigation. Never trust an opaque popup.
    if (/^https?:\/\//.test(securityOrigin)) {
      assertAllowedUrl(securityOrigin, this.browser.allow);
    } else if (!this.browser.createdBlankTargets.has(this.targetId) || !["", "null", "://"].includes(securityOrigin)) {
      throw new NotAllowedError(url, "refusing: about:blank has an unverified document origin; navigate to an allowlisted URL first");
    }
  }

  /**
   * A page in a window of its own (drive "window") that is not in front of that window is hidden: the opener behind a
   * site's popup tab, an older tab of a pinned window, a tab that an older agent-browser opened in the background.
   * Chrome draws nothing of it there: input stalls or reaches a hidden page, and a wait
   * for content that a frame writes, or record, gets nothing (review-45, measured on the Linux server). So before input, a wait,
   * record and a read (text, outline, eval: a person who reads a tab switches to it, and an eval that waits for a frame,
   * or lazy content, needs the page drawn; review-45b), such a page comes in front of its window, as a person's tab
   * switch does (Page.bringToFront; on Linux it also activates the window). No tab ever moves to another window.
   * Elsewhere this does nothing. `deadline` (epoch ms): the wait for the input lock ends then (Tab.waitFor's timeout);
   * `signal` ends that wait, and the wait for the page to show, at once (Tab.waitFor's condition held).
   */
  async toFront(opts: { deadline?: number; signal?: AbortSignal } = {}): Promise<void> {
    if (this.drive !== "window") return;
    await this.assertAllowed();
    if (await this.evaluate(() => document.visibilityState) !== "hidden") return;
    // On Linux Page.bringToFront also activates the window: inside the input lock, so that it never lands inside another
    // agent's input command (review-47c: a read's switch during another agent's typing left two focused pages). The
    // lock is reentrant, so record and the input commands, which hold it, do not wait for themselves. The page's state
    // is read again inside the lock: the other agent's command can have changed it.
    const { withInputLock } = await import("./input.ts");
    await withInputLock(this.browser.settings, async () => {
      await this.assertAllowed();
      if (await this.evaluate(() => document.visibilityState) !== "hidden") return;
      await this.send("Page.bringToFront");
      for (const end = Date.now() + 1000; Date.now() < end && !opts.signal?.aborted; await new Promise((r) => setTimeout(r, 20)))
        if (await this.evaluate(() => document.visibilityState) === "visible") return;
      if (!opts.signal?.aborted) this.browser.settings.log(`agent-browser: tab ${this.targetId.slice(0, 8)} is still hidden 1 s after Page.bringToFront`);
    }, opts);
  }

  /**
   * Refuse to act if the tab has wandered off the allowlist (e.g. an OAuth redirect) or out of the pinned window. It runs
   * no code in the page (review-65 N4, review-70 note 7; board ab-b84.20: it read location.href with Runtime.evaluate in
   * our isolated world, also in a page off the list). Its reads, in this order: the tab's URL in Chrome's target list
   * and the pinned window, both on Chrome's browser side, so that a tab off the list or out of the window gets no call on
   * its own session; then the URL and securityOrigin of the main frame's document, in one frame-tree answer, no code either.
   *
   * Both URLs must be on the list. A blank document with an HTTP(S) securityOrigin must have that origin on the list.
   * An opaque or missing origin passes only for our own initial blank document (ab-b84.24). The page that a command reaches is the document, so its URL is the one that the
   * allowlist must hold. The target list gives the URL that the tab shows (Chrome's visible URL), which can run ahead of
   * the document: a navigation that the browser started (Page.navigate, an address typed by the person) shows its new URL
   * before it commits, while the old document is still there; a new tab shows its first URL over its first empty
   * document (about:blank, of its opener's origin for a popup); an error page shows the URL that failed, while the
   * document is Chrome's own (chrome-error://chromewebdata/). A frame's document is not the tab's: a frame of another
   * process is a target of its own (type iframe), and the check, as before, covers the main frame only. When the list
   * shows an off-list navigation over a document that is on the list, the tab is about to leave the list: refused too.
   * Measured on the Linux server (Chromium 156, 2026-11-07, a probe with a response held 2 s): during a navigation that the
   * browser started, Target.getTargetInfo gave the new URL at once, while Page.getFrameTree (and Runtime.evaluate) were
   * answered only at the commit, with the new document's URL; during one that the page started, the target list still
   * gave the old URL; on an error page the list gave the failed URL and the frame tree chrome-error://chromewebdata/
   * (its unreachableUrl the failed one); after history.pushState all three gave the new URL with its fragment.
   */
  async assertAllowed(): Promise<void> {
    const info = await this.listedInfo();
    const listed = String(info?.url ?? "");
    if (!isAllowedUrl(listed, this.browser.allow)) throw new NotAllowedError(listed);
    const win = this.browser.pinnedWindow();
    if (win !== undefined && (await this.browser.windowOf(this.targetId)) !== win)
      throw new NotAllowedError(listed, "refusing: this tab has been moved out of the pinned window");
    this.assertDocumentAllowed(await this.documentInfo());
  }

  async goto(url: string, opts: { timeoutMs?: number } = {}): Promise<void> {
    assertNavigationUrl(url, this.browser.allow, true);
    // With no check of the current page: goto must be able to leave a page that went off the list or out of the
    // pinned window (#endSizeLeftFor).
    await this.#endSizeLeftFor({ leaving: true });
    const loaded = this.browser.conn.waitForEvent("Page.loadEventFired", {
      sessionId: this.sessionId,
      timeoutMs: opts.timeoutMs ?? 45_000,
    });
    // A refused or failed command leaves no load event to wait for: the wait must not reject unseen later.
    this.browser.createdBlankTargets.delete(this.targetId);
    this.watchNavigations(); // the host of a redirect off the list, when the tab's URL names none after it (board ab-nfn)
    const res = await this.send("Page.navigate", { url }).catch((e) => {
      loaded.catch(() => {});
      if (e instanceof CDPError && /^Page\.navigate: Not allowed:/.test(e.message)) {
        const host = /^Page\.navigate: Not allowed: (\S+) is not on the allowlist/.exec(e.message)?.[1];
        throw new NotAllowedError(host ? `https://${host}/` : url, e.message);
      }
      throw e;
    });
    if (typeof res.frameId === "string") this.mainFrameId ??= res.frameId;
    if (res.errorText) { loaded.catch(() => {}); throw new Error(`navigation failed: ${res.errorText}`); }
    loaded.catch(() => {});
    await Promise.race([loaded, this.stopped]); // a dialog with no answer ends the wait at once
  }

  /** The main frame's id (stable for the tab's life); cached. */
  private async frameId(): Promise<string> {
    if (this.mainFrameId === undefined) {
      const { frameTree } = await this.send("Page.getFrameTree");
      this.mainFrameId = frameTree.frame.id as string;
    }
    return this.mainFrameId;
  }

  /**
   * A private isolated world for our injected code. It shares the page's DOM but has its own global
   * scope, so the functions we run and the temporaries we store (fetchToFile) never appear on the
   * page's own window, and the page cannot replace the globals we use. Created on demand and
   * remembered; a navigation destroys it, and evaluate() makes a new one and retries once.
   */
  private async isolatedWorld(): Promise<number> {
    if (this.isolatedContextId === undefined) {
      const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: await this.frameId(), worldName: "agent-browser" });
      this.isolatedContextId = executionContextId as number;
    }
    return this.isolatedContextId;
  }

  /**
   * Run a function in the page, in our isolated world, and return its (JSON-serialisable) result.
   * The function is serialised, so it cannot close over Node variables; pass them as args. A function that names
   * __abDeep gets the selector engine of src/deep.ts (open shadow roots) there. In a window of its own
   * (Tab.drive "window", ab-v16.26) it does not run as a user gesture: a gesture gives the page a user activation
   * (navigator.userActivation) with no press and no key, which a site can see (measured on the Linux server: each read made the
   * page active). evaluateAsUser runs it as one. Elsewhere it runs as one, as before.
   */
  async evaluate<R, A extends unknown[] = []>(fn: ((...args: A) => R) | string, ...args: A): Promise<Awaited<R>> {
    return this.evaluateIn(fn, args, this.drive !== "window");
  }

  /** As evaluate, run as a user gesture for `eval`. Pinned blank creation uses openBlankForWindow. */
  async evaluateAsUser<R, A extends unknown[] = []>(fn: ((...args: A) => R) | string, ...args: A): Promise<Awaited<R>> {
    return this.evaluateIn(fn, args, true);
  }

  /** @internal Open a pinned window's blank in a checked document. A destroyed world fails without a retry. */
  async openBlankForWindow(): Promise<{ opened: boolean; frameId: string }> {
    const contextId = await this.isolatedWorld();
    const frameId = await this.frameId();
    await this.assertAllowed();
    let res: { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    try {
      res = await this.send("Runtime.evaluate", { expression: 'Boolean(window.open("about:blank", "_blank"))',
        contextId, userGesture: true, returnByValue: true, awaitPromise: true });
    } catch (e) {
      if (e instanceof CDPError && /context/i.test(e.message)) this.isolatedContextId = undefined;
      throw e;
    }
    if (res.exceptionDetails) throw new Error(`page error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    return { opened: res.result?.value === true, frameId };
  }

  private async evaluateIn<R, A extends unknown[]>(fn: ((...args: A) => R) | string, args: A, userGesture: boolean): Promise<Awaited<R>> {
    const src = typeof fn === "string" ? fn : fn.toString();
    const expression = typeof fn === "string" ? fn : `${src.includes("__abDeep") ? DEEP_INSTALL : ""}(${src})(...${JSON.stringify(args)})`;
    return (await this.runInWorld(expression, userGesture, true)).value as Awaited<R>;
  }

  private async runInWorld(expression: string, userGesture: boolean, byValue: boolean): Promise<{ value?: unknown; objectId?: string }> {
    for (let attempt = 0; ; attempt++) {
      const contextId = await this.isolatedWorld();
      let res: { exceptionDetails?: { exception?: { description?: string }; text?: string }; result: { value?: unknown; objectId?: string } };
      try {
        res = await this.send("Runtime.evaluate", { expression, contextId, awaitPromise: true, returnByValue: byValue, ...(userGesture ? { userGesture: true } : {}) });
      } catch (e) {
        // A navigation destroys the isolated world; make a new one and retry once.
        if (attempt === 0 && e instanceof CDPError && /context/i.test(e.message)) { this.isolatedContextId = undefined; continue; }
        throw e;
      }
      if (res.exceptionDetails) {
        const d = res.exceptionDetails;
        throw new Error(`page error: ${d.exception?.description ?? d.text}`);
      }
      return res.result;
    }
  }

  /**
   * The backendNodeId of the element that `selector` names, for the DOM domain's calls: CDP's DOM.querySelector first
   * (today's element, and its error for a selector that it refuses), else the selector engine's element (src/deep.ts:
   * inside an open shadow root), resolved as an object of our isolated world. undefined: none.
   */
  async nodeOf(selector: string): Promise<number | undefined> {
    const { root } = await this.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await this.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (nodeId) return (await this.send("DOM.describeNode", { nodeId })).node.backendNodeId;
    return this.deepNodeOf(selector);
  }

  private async deepNodeOf(selector: string): Promise<number | undefined> {
    const { objectId } = await this.runInWorld(`${DEEP_INSTALL}__abDeep.query(${JSON.stringify(selector)})`, this.drive !== "window", false);
    if (!objectId) return undefined;
    try { return (await this.send("DOM.describeNode", { objectId })).node.backendNodeId; }
    finally { await this.send("Runtime.releaseObject", { objectId }).catch(() => {}); }
  }

  /**
   * Poll a page function until it returns a truthy value; returns that value. A hidden window page comes in front
   * (toFront); its wait for the input lock is part of `timeoutMs` (review-47d note 6), so the wait ends near its timeout
   * also while another agent's input holds the lock (the page then stays hidden, and a condition that needs a frame
   * times out). The condition is polled from the start, also during that wait (review-52 note 3): one that holds ends
   * the wait at once, and the page then gets no tab switch. Before the timeout's error, the switch ends and the
   * condition is polled once more.
   */
  async waitFor<R, A extends unknown[] = []>(
    fn: ((...args: A) => R) | string,
    opts: { timeoutMs?: number; intervalMs?: number; args?: A; what?: string } = {},
  ): Promise<Awaited<R>> {
    const { timeoutMs = 30_000, intervalMs = 250, args = [] as unknown as A } = opts;
    const deadline = Date.now() + timeoutMs, stop = new AbortController();
    let fronted = false;
    // A hidden window page draws nothing (toFront); a read that fails there fails below.
    const front = this.toFront({ deadline, signal: stop.signal }).catch(() => {}).finally(() => { fronted = true; });
    try {
      for (;;) {
        const v = await this.evaluate(fn, ...args).catch((e) => { if (e instanceof DialogError) throw e; return undefined; });
        if (v) return v as Awaited<R>;
        if (Date.now() > deadline) {
          if (!fronted) { await front; continue; }
          throw new Error(`timed out waiting for ${opts.what ?? "condition"}`);
        }
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    } finally {
      stop.abort();
      await front;
    }
  }

  waitForSelector(selector: string, timeoutMs?: number) {
    return this.waitFor((s: string) => {
      const el = __abDeep.query(s);
      return !!el && el.getClientRects().length > 0;
    }, { args: [selector], timeoutMs, what: selector });
  }

  /**
   * Run `fn` with a person's hands (input.ts), for a page in a window of its own (drive "window"; ab-v16.26): inside
   * the agent browser's input lock (one input at a time, across processes), after the page's window came forward.
   */
  private async byHand<T>(fn: (h: Hands) => Promise<T>): Promise<T> {
    await this.endSizeLeft();
    await this.assertAllowed();
    const { withInputLock, Hands } = await import("./input.ts");
    return withInputLock(this.browser.settings, async () => {
      // The wait for the lock can take minutes, and the page can go to a host off the allowlist meanwhile (review-47):
      // the allowlist is read again inside the lock, before any code of ours runs there for the input, and the guard
      // stops each input event once the main frame went off the list (Hands also reads the list before each press
      // and each key).
      await this.assertAllowed();
      let left: string | undefined;
      const main = await this.frameId(), allow = this.browser.allow;
      const offNav = this.browser.conn.on("Page.frameNavigated", (p: { frame?: { url?: string; parentId?: string } }, sid?: string) => {
        if (sid === this.sessionId && !p.frame?.parentId && !isAllowedUrl(p.frame?.url ?? "", allow)) left = p.frame?.url ?? "";
      });
      // Also as soon as the main frame starts or asks for a navigation to a host off the list (review-47c: one move still
      // reached an off-list page before its commit). Ctrl-click and middle click request newTab; Shift-click requests
      // newWindow. Those leave the main frame where it is: only currentTab counts (review-47d note 7). A plain
      // target=_blank link (with or without noopener) and window.open send no request on the opener. A same-tab link
      // sends currentTab, frameStartedNavigating, then frameNavigated. An off-list new tab stays out of reach.
      const early = (p: { frameId?: string; url?: string }, sid?: string) => {
        if (sid === this.sessionId && p.frameId === main && p.url && !isAllowedUrl(p.url, allow)) left = p.url;
      };
      const offStart = this.browser.conn.on("Page.frameStartedNavigating", early);
      const offAsk = this.browser.conn.on("Page.frameRequestedNavigation", (p: { frameId?: string; url?: string; disposition?: string }, sid?: string) => {
        if (p.disposition === "currentTab") early(p, sid);
      });
      const off = () => { offNav(); offStart(); offAsk(); };
      const guard = () => {
        if (left !== undefined) throw new NotAllowedError(left);
      };
      let h: Hands | undefined;
      try {
        h = await Hands.begin(this, guard);
        guard();
        await this.assertAllowed();
        return await fn(h);
      } finally {
        off();
        await h?.end().catch((e) => { this.browser.settings.log(`agent-browser: could not keep the pointer's place (${(e as Error).message})`); });
      }
    });
  }

  /**
   * For a command that sends its own input (record): in a window of its own, the input lock and the window's
   * activation around `fn`, which gets the hands (where the pointer is; Hands.movedTo keeps where it ends); elsewhere
   * `fn` as it is, with none.
   */
  async withInput<T>(fn: (h?: Hands) => Promise<T>): Promise<T> {
    return this.drive === "window" ? this.byHand((h) => fn(h)) : fn();
  }

  /**
   * Move the mouse over an element (opens hover menus). In a window of its own (Tab.drive "window"), a person's
   * pointer path from where the pointer is, after the wheel brought the element into view (input.ts); else one move
   * to its centre, under whileDrawn.
   */
  async hover(selector: string): Promise<void> {
    if (this.drive === "window") return this.byHand((h) => h.hover(selector));
    await this.whileDrawn(async () => {
      const pt = await this.centerOf(selector);
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    }, { repeat: true });
  }

  /**
   * Trusted click on the first element matching a CSS selector. In a window of its own, a person's click (input.ts:
   * the wheel brings it into view, a path to a point of its middle 40%, a press of 70 to 90 ms with force 0.5); else at
   * its centre after scrollIntoView, under whileDrawn.
   */
  async click(selector: string): Promise<void> {
    if (this.drive === "window") return this.byHand((h) => h.click(selector));
    await this.whileDrawn(async () => {
      const pt = await this.centerOf(selector);
      await this.clickAtNow(pt.x, pt.y);
    }, { repeat: true });
  }

  private async centerOf(selector: string): Promise<{ x: number; y: number }> {
    await this.assertAllowed();
    const pt = await this.evaluate((s: string) => {
      const el = __abDeep.query(s);
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    }, selector);
    if (!pt) throw new Error(`no element matches ${selector}`);
    if (pt.w === 0 || pt.h === 0) throw new Error(`element ${selector} is not visible`);
    return pt;
  }

  /** Trusted click on the smallest visible element whose text matches exactly (case-insensitive, trimmed). In a window of its own a person's click; else under whileDrawn. */
  async clickText(text: string, opts: { within?: string } = {}): Promise<void> {
    if (this.drive === "window") return this.byHand((h) => h.click(null, { text, within: opts.within }));
    await this.assertAllowed();
    await this.whileDrawn(() => this.clickTextNow(text, opts), { repeat: true });
  }

  private async clickTextNow(text: string, opts: { within?: string }): Promise<void> {
    const pt = await this.evaluate((t: string, within: string | null) => {
      const root = within ? __abDeep.query(within) : document.body;
      if (!root) return null;
      const want = t.trim().toLowerCase(), text = __abDeep.texter(root);
      const cands = __abDeep.queryAll("button, a, [role=button], [role=menuitem], [role=tab], label, span, div", root)
        .filter((el) => (text(el) ?? "").trim().toLowerCase() === want && el.getClientRects().length > 0);
      cands.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height
        - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
      const el = cands[0];
      if (!el) return null;
      el.scrollIntoView({ block: "center", inline: "center" });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, text, opts.within ?? null);
    if (!pt) throw new Error(`no visible element with text "${text}"`);
    await this.clickAtNow(pt.x, pt.y);
  }

  /** Trusted click at a point of the viewport (CSS pixels). In a window of its own a person's path and press; else under whileDrawn. */
  async clickAt(x: number, y: number): Promise<void> {
    if (this.drive === "window") return this.byHand((h) => h.clickAt(x, y));
    await this.whileDrawn(() => this.clickAtNow(x, y), { repeat: true });
  }

  private async clickAtNow(x: number, y: number): Promise<void> {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /**
   * Focus an element (optional) and type the text into the focused field. Into an input or a textarea,
   * first as inserted text, and when the field's text did not change, again as one key event per
   * character. Into an editable element (an app's own editor, such as the Google Sheets cell editor) as
   * key events at once: inserted text can reach its DOM and never reach the app (#6). When the text did
   * not arrive, or no text field has the focus, an error says so: type never reports what did not happen.
   * A tab or a newline moves on (in a spreadsheet, to the next cell or row), after which the field is
   * another one: only the text before the first of them is checked, and the rest goes as key events
   * (Tab, Enter and characters), so "a\tb\tc\n" fills a row of cells. Under whileDrawn. In a window of its own
   * (Tab.drive "window"), a person's typing (input.ts): the field gets the focus by a click, with the caret where
   * el.focus() would put it, and the text goes as keys by the keyboard model (src/human/keys.ts: a person's holds and
   * times, rollover, a real Shift key), never as inserted text (a character with no US key excepted).
   * `secret` (type --stdin): the text is marked as a secret for the endpoint's input stage, which never pastes it
   * (AgentBrowser.setSecretInput, enabled before the first input call and ended after the last, also after an error;
   * C11, the paste; board ab-t30.22). It fails closed (review-129): an error answer that says the method is not known
   * or not available (a Chrome, or an endpoint that predates the mark: nothing pastes there) lets the text go as
   * before; any other error answer stops it before its first input call. An error of the mark's end changes nothing.
   */
  async type(text: string, selector?: string, secret = false): Promise<void> {
    const MARK = "AgentBrowser.setSecretInput";
    const unknown = (e: unknown) => e instanceof CDPError && (e.code === -32601 || e.message.includes(`Not available in the agent browser: ${MARK}.`));
    if (secret) await this.send(MARK, { enabled: true }).catch((e) => {
      if (!unknown(e)) throw new Error(`type: the agent browser did not take the mark of a secret, so no text was sent (${(e as Error).message})`);
    });
    const mark = (enabled: boolean) => (secret ? this.send(MARK, { enabled }).then(() => {}, () => {}) : Promise.resolve());
    try {
      if (this.drive === "window") return await this.byHand((h) => this.typeNow(text, selector, h));
      await this.assertAllowed();
      await this.whileDrawn(() => this.typeNow(text, selector), { repeat: true });
    } finally { await mark(false); }
  }

  private async typeNow(text: string, selector?: string, h?: Hands): Promise<void> {
    if (selector && h) await h.focusField(selector);
    if (h) await h.check(); // the field's click can take the page off the allowlist
    else if (selector) {
      const ok = await this.evaluate((s: string) => {
        const el = __abDeep.query(s) as HTMLElement | null;
        el?.focus();
        return !!el;
      }, selector);
      if (!ok) throw new Error(`no element matches ${selector}`);
    }
    // The focused field's text and kind, or null when no text field (an input, a textarea, an editable element) has the focus.
    const field = () => this.evaluate(() => {
      const el = __abDeep.active() as (HTMLElement & { value?: unknown }) | null;
      if (!el || el === document.body) return null;
      if (typeof el.value === "string") return { text: el.value, editable: false };
      return __abDeep.editable(el) ? { text: el.innerText ?? el.textContent ?? "", editable: true } : null;
    });
    const before = await field();
    if (before === null) throw new Error("type: no text field has the focus; click one first, or name it with --into");
    const cut = text.search(/[\t\n]/), head = cut < 0 ? text : text.slice(0, cut), rest = cut < 0 ? "" : text.slice(cut);
    const { typeChar } = await import("./record.ts");
    const key = h ? (ch: string) => h.typeChar(ch) : (ch: string) => typeChar(this, ch);
    const unchanged = async () => (await field())?.text === before.text;
    if (head) {
      if (!before.editable && !h) await this.send("Input.insertText", { text: head });
      if (h || before.editable || await unchanged()) {
        for (const ch of head) await key(ch);
        await h?.endKeys(); // the field's read comes after the last key's release (design 4.5)
        if (await unchanged()) throw new Error(`type: the text did not arrive: the focused field is unchanged after ${before.editable || h ? "" : "inserted text and after "}key events`);
      }
    }
    for (const ch of rest) await key(ch);
    await h?.endKeys();
  }

  /** Under whileDrawn; in a window of its own, after the window came forward, with the key held down a short time (input.ts). */
  async press(key: keyof typeof KEYS | string): Promise<void> {
    const k = KEYS[key];
    if (!k) throw new UsageError(`unsupported key ${key}; known: ${Object.keys(KEYS).join(", ")}`);
    const base = keyFields(key, k.code, k.keyCode);
    // The same key events as below (a keyDown with the key's text; keyFields keeps a function key in the page), held down a short time.
    if (this.drive === "window") return this.byHand((h) => h.keyPress(base, k.text));
    await this.assertAllowed();
    await this.whileDrawn(async () => {
      await this.send("Input.dispatchKeyEvent", { type: "keyDown", ...base, text: k.text });
      await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
    }, { repeat: true });
  }

  /**
   * Put local files into an <input type=file>. In a window of its own, as a person picks them: a click on the input
   * (or on its label) opens Chrome's file chooser, which agent-browser intercepts, and the files go to the input that
   * it names (input.ts); an input with no box and no label gets them with no click, as elsewhere, with a log line.
   */
  async setFiles(selector: string, files: string[]): Promise<void> {
    if (files.some((f) => f === "")) throw new UsageError("setFiles: a file path is empty");
    await this.endSizeLeft(); // out of a window of its own, setFiles goes neither to whileDrawn nor to byHand
    if (this.drive === "window") return this.byHand(async (h) => {
      if (await h.setFiles(selector, files)) return;
      await this.assertAllowed();
      await this.setFilesNow(selector, files);
    });
    // Not a window page, so no tab switch (Tab.toFront does nothing here): a window page's comes in Hands.begin above.
    await this.assertAllowed();
    await this.setFilesNow(selector, files);
  }

  private async setFilesNow(selector: string, files: string[]): Promise<void> {
    const { root } = await this.send("DOM.getDocument", { depth: 0 });
    // The document whose input gets the files is on the allowlist (review-47c: the page can go to a new page meanwhile).
    if (typeof root.documentURL === "string" && !isAllowedUrl(root.documentURL, this.browser.allow)) throw new NotAllowedError(root.documentURL);
    const { nodeId } = await this.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (nodeId) return void await this.send("DOM.setFileInputFiles", { nodeId, files });
    const backendNodeId = await this.deepNodeOf(selector);
    if (!backendNodeId) throw new Error(`no element matches ${selector}`);
    await this.send("DOM.setFileInputFiles", { backendNodeId, files });
  }

  /**
   * A PNG of the tab. Read the page with outline or text first: a screenshot is the last resort.
   * With a viewport, the page is laid out at exactly that size for the shot (so the PNG is
   * width x scale by height x scale, or the full content height with fullPage). The override is cleared afterwards,
   * but only when no capture that went
   * out under it is left in flight: else it stays set until the tab's session ends (screenshotNow; sizeLeft). A
   * failure to clear it never hides the shot's own error. Under whileDrawnForShot, in both modes (ab-b84.17): its
   * first capture comes before the override, and the shot's own capture, two frames later, ends it. whileDrawnForShot checks
   * the allowlist, before that first capture.
   */
  async screenshot(path: string, opts: { fullPage?: boolean; viewport?: Viewport; settleMs?: number } = {}): Promise<string> {
    notEmpty(path, "screenshot");
    return this.whileDrawnForShot((shot) => this.screenshotNow(path, opts, shot));
  }

  private async screenshotNow(path: string, opts: { fullPage?: boolean; viewport?: Viewport; settleMs?: number }, shot: ShotCaptures): Promise<string> {
    if (!opts.viewport) return this.capture(path, !!opts.fullPage, shot.own, false);
    const { width, height, scale } = opts.viewport, log = this.browser.settings.log, tab = this.targetId.slice(0, 8);
    const size = () => this.evaluate(() => `${innerWidth}x${innerHeight}`).catch(() => undefined);
    const before = await size();
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile: false });
    let failure: unknown;
    try {
      await new Promise((r) => setTimeout(r, opts.settleMs ?? 500)); // the page lays itself out again at the new size
      let contentSize: { width: number; height: number } | undefined;
      if (opts.fullPage) {
        // Measure after the requested width takes effect. A concurrent rearm capture under a short override can
        // make the full-page capture repeat the first screen. Give both captures a surface as tall as the content.
        const { cssContentSize } = await this.send("Page.getLayoutMetrics");
        contentSize = { width: cssContentSize.width, height: Math.ceil(cssContentSize.height) };
        await this.send("Emulation.setDeviceMetricsOverride", { width, height: contentSize.height, deviceScaleFactor: scale, mobile: false });
      }
      // Reuse the measured height: vh-sized content can grow again under the expanded override. A second
      // height would let Chrome resize the surface during the capture and bring the repeat back.
      await this.capture(path, !!opts.fullPage, shot.own, true, contentSize);
    } catch (e) { failure = e; }
    // A capture that went out under the override sets it again when it ends, and one that ends after the clear sets
    // the view to the shot's size for good (review-41d). Measured on the Linux server with Chromium 156 (2026-11-06,
    // test/live/background-tabs/override.ts): after the clear, a later capture of the same session ended such a capture
    // and left the view at the shot's size (3 of 3, the page visible); with the page hidden, the clear's own relayout
    // ended it 33 to 43 ms later (6 of 6).
    // So the shot's last captures go out under the override first (underLeft), and the override is cleared only when
    // none of its captures sent under it is left in flight. Else it stays set: Chrome clears it at the end of the
    // tab's session and drops those captures with the session (6 of 6: the view had its own size again, and their
    // late end changed nothing); on a tab that stays attached, its next input, shot, record or goto clears it
    // (sizeLeft).
    const left = await shot.underLeft();
    if (left) {
      this.sizeLeft = true;
      log(`agent-browser shot: ${left} capture${left > 1 ? "s" : ""} of tab ${tab} sent under the size override may still end, and one that ends after a clear sets the shot's size again for good; the override stays set until the tab's session ends (at the end of a command) or its next input, shot, record or goto ends them`);
      if (failure) throw failure;
      return path;
    }
    const cleanupErrors = await runCleanup([["clear the device metrics override", () => this.send("Emulation.clearDeviceMetricsOverride")]]);
    if (failure) {
      // The page's size, but only on a page that is still on the allowlist (review-41e: Chrome's lists, no read in the page;
      // both URLs, as assertAllowed: ab-b84.20).
      const after = await this.onList().catch(() => false) ? await size() : undefined;
      if (before && after && after !== before)
        log(`agent-browser shot: after the failed shot the page of tab ${tab} is ${after}, not ${before} as before the size override`);
      throw withCleanupErrors(failure, cleanupErrors);
    }
    if (cleanupErrors.length) throw new Error(`the screenshot was saved to ${path}, but the tab keeps the emulated size: ${cleanupErrors.join("; ")}`);
    return path;
  }

  private async capture(path: string, fullPage: boolean, own: OwnCapture, resized: boolean, contentSize?: { width: number; height: number }): Promise<string> {
    const params: Record<string, unknown> = { format: "png" };
    if (fullPage) {
      const cssContentSize = contentSize ?? (await this.send("Page.getLayoutMetrics")).cssContentSize;
      params.captureBeyondViewport = true;
      params.clip = { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 };
    }
    const { data } = await own(params, resized);
    // The tab can leave the allowlist while the capture waits (a redirect): then no file is written.
    await this.assertAllowed();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.from(data, "base64"));
    return path;
  }

  /** Visible text of the page (or an element), for agents to read without screenshots. A hidden window page comes in front first (toFront). */
  async text(selector?: string): Promise<string> {
    await this.assertAllowed();
    await this.toFront();
    return this.evaluate((s: string | null) => {
      const el = s ? __abDeep.query(s) : document.body;
      return el ? __abDeep.texter(el)(el) ?? "" : "";
    }, selector ?? null);
  }

  /**
   * Fetch a URL from inside the page (so the site's cookies apply) and save it locally.
   * Streams in chunks so large media files never sit in one giant string.
   * The URL must be allowlisted too: it is fetched with the profile's cookies.
   */
  async fetchToFile(url: string, path: string, chunkBytes = 8 * 1024 * 1024): Promise<{ bytes: number; contentType: string }> {
    notEmpty(path, "fetchToFile");
    assertTransferUrl(url, this.browser.allow, this.browser.settings);
    await this.assertAllowed();
    const key = `__agent_browser_${Math.random().toString(36).slice(2)}`;
    const head = await this.hopsChecked("fetch", url, () => this.evaluate(async (u: string, k: string) => {
      const r = await fetch(u, { credentials: "include" });
      if (!r.ok) return { error: `HTTP ${r.status}`, url: r.redirected ? r.url : "" };
      const blob = await r.blob();
      (window as any)[k] = blob;
      return { size: blob.size, type: blob.type, url: r.redirected ? r.url : "" };
    }, url, key));
    // Chrome can spell a URL otherwise than the URL parser here, and an exact-URL pattern then misses that hop.
    if (head.url && !isAllowedUrl(head.url, this.browser.allow)) {
      await this.evaluate((k: string) => { delete (window as any)[k]; }, key).catch(() => {});
      throw hopRefusal("fetch", url, head.url, this.browser.settings);
    }
    if ("error" in head) throw new Error(`fetch ${url}: ${head.error}`);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = path + ".part";
    writeFileSync(tmp, "");
    try {
      for (let off = 0; off < head.size; off += chunkBytes) {
        const b64 = await this.evaluate(async (k: string, s: number, e: number) => {
          const buf = new Uint8Array(await (window as any)[k].slice(s, e).arrayBuffer());
          let bin = "";
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          return btoa(bin);
        }, key, off, off + chunkBytes);
        writeFileSync(tmp, Buffer.from(b64, "base64"), { flag: "a" });
      }
    } finally {
      await this.evaluate((k: string) => { delete (window as any)[k]; }, key).catch(() => {});
    }
    renameSync(tmp, path);
    return { bytes: statSync(path).size, contentType: head.type };
  }

  /** README, Redirect hops. A page's own request with the very same URL pauses once too, and the same rule applies to it. */
  private async hopsChecked<T>(what: string, url: string, run: () => Promise<T>): Promise<T> {
    const conn = this.browser.conn, allow = this.browser.allow, s = this.browser.settings;
    const chain = new Set([requestUrlOf(url)]);
    const patterns = () => [...chain].map((u) => ({ urlPattern: exactPattern(u), requestStage: "Response" }));
    let refused: NotAllowedError | undefined;
    const answers: Promise<unknown>[] = [];
    const off = conn.on("Fetch.requestPaused", (p: any, sid?: string) => {
      if (sid !== this.sessionId) return;
      answers.push((async () => {
        const next = chain.has(String(p.request?.url)) ? redirectOf(p) : undefined;
        if (next !== undefined && !isAllowedUrl(next, allow)) {
          refused ??= hopRefusal(what, url, next, s);
          return this.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "AccessDenied" });
        }
        if (next !== undefined && !chain.has(next)) { chain.add(next); await this.send("Fetch.enable", { patterns: patterns() }); }
        return this.send("Fetch.continueRequest", { requestId: p.requestId });
      })().catch(() => {}));
    });
    try {
      await this.send("Fetch.enable", { patterns: patterns() });
      let out: T;
      try { out = await run(); } catch (e) { throw refused ?? e; }
      if (refused) throw refused;
      return out;
    } finally {
      off();
      await Promise.allSettled(answers);
      await this.send("Fetch.disable").catch(() => {});
    }
  }

  /**
   * Download a URL through Chrome's network stack (the browser's cookies, no page CORS), in a helper tab (README, Redirect
   * hops). Use this for CDN media that pages can't fetch() cross-origin.
   * The URL must be allowlisted too (add the CDN's host): it is loaded with the profile's cookies.
   */
  async download(url: string, path: string): Promise<{ bytes: number; status: number }> {
    notEmpty(path, "download");
    assertTransferUrl(url, this.browser.allow, this.browser.settings);
    await this.assertAllowed();
    const r = await this.loadInHelper("download", url, path);
    return { bytes: r.bytes, status: r.status };
  }

  /**
   * With one window per page the relay opens every new page in a window of its own that takes no focus; elsewhere a
   * background tab opens in the window of the tab that the connection attached last (C11, one window per page). The
   * relay's mode is taken from this platform: the endpoint is a Unix socket of this box.
   */
  private async openHelper(what: string, deadline: number, limit: string, signal?: AbortSignal): Promise<{ targetId: string; sessionId: string }> {
    const conn = this.browser.conn, id = this.targetId.slice(0, 8), ownWindow = windowPerPage(this.browser.settings);
    const call = <T>(work: Promise<T>) => bounded(work, deadline, signal, `the helper tab of the ${what}`, limit);
    const refuse = (why: string) => new AgentBrowserError("error", `${why}: agent-browser loads a ${what} in an inactive helper tab in the window of tab ${id}, and it never opens a window for it`);
    let win: number | undefined;
    if (!ownWindow) {
      win = await call(this.browser.windowOf(this.targetId)).catch(() => undefined);
      if (win === undefined) throw refuse(`the ${what} needs a window of tab ${id}, and Chrome gives none`);
    }
    const creating = conn.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", background: true, newWindow: false }, undefined, Math.max(1, deadline - Date.now()) + 5_000);
    let targetId: string;
    try { ({ targetId } = await call(creating)); } catch (e) {
      // The tab that Chrome opens after the limit or the stop.
      creating.then((r) => conn.send("Target.closeTarget", { targetId: r.targetId }, undefined, 5_000), () => {}).catch(() => {});
      throw e;
    }
    try {
      if (!ownWindow && (await call(this.browser.windowOf(targetId)).catch(() => undefined)) !== win)
        throw refuse(`Chrome opened the helper tab outside the window of tab ${id}, so agent-browser closed it`);
      const { sessionId } = await call(conn.send("Target.attachToTarget", { targetId, flatten: true }));
      return { targetId, sessionId };
    } catch (e) {
      await conn.send("Target.closeTarget", { targetId }, undefined, 5_000).catch(() => {});
      throw e;
    }
  }

  /**
   * A request that fails after its body is read commits no document: no site script runs, and Chrome adds no history entry
   * and no download (measured on Chromium 156). The caller checks the URL and this tab against the allowlist first.
   */
  private async loadInHelper(what: string, url: string, path: string, opts: { check?: (headers: Record<string, string>, finalUrl: string) => void; signal?: AbortSignal; deadline?: number } = {}): Promise<{ bytes: number; status: number; url: string }> {
    const { signal } = opts;
    const deadline = opts.deadline ?? Date.now() + Tab.transferLimitMs;
    const limit = opts.deadline === undefined ? `its limit of ${Tab.transferLimitMs / 1000} s` : "the capture's timeout";
    const conn = this.browser.conn, allow = this.browser.allow, s = this.browser.settings;
    const helper = await this.openHelper(what, deadline, limit, signal);
    const wait = () => Math.max(1, deadline - Date.now()) + 1_000;
    const send = <T = any>(method: string, params: object = {}) => bounded(conn.send<T>(method, params, helper.sessionId, wait()), deadline, signal, `${what} ${url}`, limit);
    const tmp = path + ".part";
    let settled = false, paused = false, wrote = false;
    let finish!: (r: { status: number; url: string }) => void, fail!: (e: unknown) => void;
    const done = new Promise<{ status: number; url: string }>((resolve, reject) => {
      finish = (r) => { settled = true; resolve(r); };
      fail = (e) => { settled = true; reject(e); };
    });
    done.catch(() => {});
    const off = conn.on("Fetch.requestPaused", (p: any, sid?: string) => {
      if (sid !== helper.sessionId) return;
      paused = true;
      void (async () => {
        if (settled) return void (await conn.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" }, helper.sessionId).catch(() => {}));
        if (p.responseErrorReason) {
          fail(new Error(`${what} ${url}: ${p.responseErrorReason}`));
          return void (await send("Fetch.continueRequest", { requestId: p.requestId }).catch(() => {}));
        }
        const next = redirectOf(p);
        if (next !== undefined) {
          if (isAllowedUrl(next, allow)) return void (await send("Fetch.continueRequest", { requestId: p.requestId }));
          fail(hopRefusal(what, url, next, s));
          return void (await send("Fetch.failRequest", { requestId: p.requestId, errorReason: "AccessDenied" }).catch(() => {}));
        }
        settled = true;
        try {
          const status = Number(p.responseStatusCode), final = String(p.request?.url ?? url);
          if (!(status >= 200 && status < 300)) throw new Error(`${what} ${url}: HTTP ${status}`);
          opts.check?.(headerObject(p.responseHeaders), final);
          const { stream } = await send("Fetch.takeResponseBodyAsStream", { requestId: p.requestId });
          try {
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(tmp, "");
            wrote = true;
            for (;;) {
              const chunk = await send("IO.read", { handle: stream, size: 8 * 1024 * 1024 });
              if (chunk.data) writeFileSync(tmp, Buffer.from(chunk.data, chunk.base64Encoded ? "base64" : "utf8"), { flag: "a" });
              if (chunk.eof) break;
            }
          } finally {
            await conn.send("IO.close", { handle: stream }, helper.sessionId, Math.max(1, Math.min(2_000, deadline - Date.now()))).catch(() => {});
          }
          finish({ status, url: final });
        } catch (e) { fail(e); }
        finally { await conn.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "Aborted" }, helper.sessionId).catch(() => {}); }
      })().catch((e) => fail(e));
    });
    try {
      await send("Network.enable");
      // A site's service worker would answer the navigation itself, and the Fetch domain of the tab would see no request.
      await send("Network.setBypassServiceWorker", { bypass: true });
      await send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Response" }] });
      // Page.navigate answers only when the navigation ends: after the body, which can take longer than any one call.
      conn.send("Page.navigate", { url }, helper.sessionId, wait()).then(
        (r: any) => { if (!settled && r?.errorText) fail(new Error(`${what} ${url}: ${r.errorText}`)); },
        (e) => { if (!settled && !paused) fail(e); });
      const r = await bounded(done, deadline, signal, `${what} ${url}`, limit);
      renameSync(tmp, path);
      wrote = false;
      return { bytes: statSync(path).size, status: r.status, url: r.url };
    } finally {
      off();
      if (wrote) rmSync(tmp, { force: true });
      await conn.send("Target.closeTarget", { targetId: helper.targetId }, undefined, 5_000).catch(() => {});
    }
  }

  private async fileOfNewTab(targetId: string, url: string, path: string, signal: AbortSignal, deadline: number): Promise<Captured> {
    const s = this.browser.settings, id = targetId.slice(0, 8);
    const keep = "no download started, and the new tab stays open";
    const hint = `to fetch that URL in the clicked tab, run \`${s.commandName} download ${this.targetId.slice(0, 8)} ${url} PATH\``;
    let scheme = "";
    try { scheme = new URL(url).protocol; } catch { /* no scheme to name */ }
    if (scheme !== "http:" && scheme !== "https:")
      throw new AgentBrowserError("error", `the click opened a new tab ${id} at a URL whose scheme is ${scheme || "unknown"}, which agent-browser does not fetch (only http and https): ${keep}`);
    if (!isAllowedUrl(url, this.browser.allow)) throw transferRefusal(url, s, `refusing download from ${url}: the click opened it in a new tab, and that URL is not on the allowlist`);
    const where = `the click opened a new tab ${id} at ${url}`;
    await bounded(this.assertAllowed(), deadline, signal, "the check of the clicked tab");
    let name = "";
    try {
      await this.loadInHelper("download", url, path, { signal, deadline, check: (headers) => { name = this.fileRules(where, url, headers, keep, hint); } });
    } catch (e) {
      if (e instanceof AgentBrowserError) throw e;
      throw new AgentBrowserError("error", `${where}, and the capture's fetch of that URL failed (${(e as Error).message}): ${keep}; ${hint}`, { cause: e });
    }
    return { path, name, suggestedFilename: name, url };
  }

  private fileRules(where: string, url: string, headers: Record<string, string>, keep: string, hint: string): string {
    const header = (n: string) => Object.entries(headers).find(([k]) => k.toLowerCase() === n)?.[1];
    const type = mediaTypeOf(header("content-type")), disposition = header("content-disposition") ?? "";
    const attachment = /^\s*attachment\b/i.test(disposition);
    if (!type && !attachment) throw new AgentBrowserError("error", `${where}, and the response to that URL names no media type, so agent-browser cannot tell a file from a page: ${keep}; ${hint}`);
    if (HTML_TYPES.has(type) && !attachment) throw new AgentBrowserError("error", `${where}, and that tab shows an HTML page (${type}), not a file: ${keep}; ${hint}`);
    return fileNameOf(url, disposition, type);
  }

  /**
   * The eager attach holds the new tab's first request at the request stage under the receiver's own Fetch patterns: its
   * response pauses only when that request goes on with interceptResponse (measured: the live group hop-check).
   */
  private fileOfOwnResponse(sessionId: string, targetId: string, path: string, signal: AbortSignal, deadline: number,
    fallback: (url: string) => Promise<Captured>): Promise<Captured> {
    const conn = this.browser.conn, s = this.browser.settings, allow = this.browser.allow, id = targetId.slice(0, 8);
    const keep = "no download started, and the new tab stays open";
    const unsaved = "so the capture saved no file: if that tab closed itself, its navigation can have become a download that Chrome saves in its own download folder and that the endpoint did not report; else the tab stays open";
    const ended = `the click opened a new tab ${id}, and the capture's session of that tab ended before the capture saw the tab's response, ${unsaved}`;
    const send = <T = any>(method: string, params: object = {}) =>
      bounded(conn.send<T>(method, params, sessionId, Math.max(1, deadline - Date.now()) + 1_000), deadline, signal, `the new tab ${id}`);
    const goOn = (requestId: string, extra: object = {}) => conn.send("Fetch.continueRequest", { requestId, ...extra }, sessionId, 5_000).catch(() => {});
    return new Promise<Captured>((resolve, reject) => {
      let over = false, last = "", answered = false, saved: Captured | undefined;
      const end = (fn: () => void) => {
        if (over) return;
        over = true;
        offPaused(); offDetached(); offChanged(); signal.removeEventListener("abort", onAbort);
        void conn.send("Target.detachFromTarget", { sessionId }, undefined, 5_000).catch(() => {});
        fn();
      };
      const onAbort = () => end(() => reject(new Error(`the new tab ${id}: stopped`)));
      signal.addEventListener("abort", onAbort, { once: true });
      const offDetached = conn.on("Target.detachedFromTarget", (p: any) => {
        if (p?.sessionId === sessionId) end(() => (saved ? resolve(saved) : last ? fallback(last).then(resolve, reject) : reject(new AgentBrowserError("error", ended))));
      });
      // A document can commit with no response paused: from a cache, a page's service worker, or a request that left
      // before the hold.
      const offChanged = conn.on("Target.targetInfoChanged", (p: any) => {
        const info = p?.targetInfo as TargetInfo | undefined;
        if (info?.targetId === targetId && !answered && info.url && info.url !== "about:blank") end(() => fallback(info.url).then(resolve, reject));
      });
      const offPaused = conn.on("Fetch.requestPaused", (p: any, sid?: string) => {
        if (sid !== sessionId) return;
        void (async () => {
          // A page target's main frame id is its target id (Chromium 156).
          if (over || p.frameId !== targetId) return void (await goOn(p.requestId));
          const url = String(p.request?.url ?? "");
          last = url;
          if (p.responseStatusCode === undefined && p.responseErrorReason === undefined) return void (await goOn(p.requestId, { interceptResponse: true }));
          answered = true;
          const where = `the click opened a new tab ${id} at ${url}`;
          const hint = `to fetch that URL in the clicked tab, run \`${s.commandName} download ${this.targetId.slice(0, 8)} ${url} PATH\``;
          if (!isAllowedUrl(url, allow)) {
            await goOn(p.requestId);
            return end(() => reject(transferRefusal(url, s, `refusing download from ${url}: the click opened it in a new tab, and that URL is not on the allowlist`)));
          }
          if (p.responseErrorReason) {
            await goOn(p.requestId);
            return end(() => reject(new AgentBrowserError("error", `${where}, and its load failed (${p.responseErrorReason}): ${keep}; ${hint}`)));
          }
          const next = redirectOf(p);
          if (next !== undefined && !isAllowedUrl(next, allow)) {
            await conn.send("Fetch.failRequest", { requestId: p.requestId, errorReason: "BlockedByClient" }, sessionId, 5_000).catch(() => {});
            return end(() => reject(transferRefusal(next, s, `refusing download from ${next}: the click opened it in a new tab, and that URL is not on the allowlist`)));
          }
          if (next !== undefined) return void (await goOn(p.requestId));
          try {
            const status = Number(p.responseStatusCode);
            if (!(status >= 200 && status < 300)) throw new AgentBrowserError("error", `${where}, and the capture's fetch of that URL failed (download ${url}: HTTP ${status}): ${keep}; ${hint}`);
            const name = this.fileRules(where, url, headerObject(p.responseHeaders), keep, hint);
            let body: { body: string; base64Encoded: boolean } | undefined;
            try { body = await send("Fetch.getResponseBody", { requestId: p.requestId }); }
            catch (e) { if (signal.aborted || Date.now() >= deadline) throw e; }
            if (!body) {
              await goOn(p.requestId);
              return end(() => fallback(url).then(resolve, reject));
            }
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, Buffer.from(body.body, body.base64Encoded ? "base64" : "utf8"));
            // A tab whose navigation becomes a download closes itself, and its session can end before this answer.
            saved = { path, name, suggestedFilename: name, url };
            await goOn(p.requestId);
            end(() => resolve(saved!));
          } catch (e) {
            await goOn(p.requestId);
            end(() => reject(e));
          }
        })().catch((e) => end(() => reject(e)));
      });
      void (async () => {
        await send("Fetch.enable", { patterns: [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }] });
        await conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId, 5_000).catch(() => {});
      })().catch((e) => {
        void conn.send("Runtime.runIfWaitingForDebugger", {}, sessionId, 5_000).catch(() => {});
        end(() => reject(new AgentBrowserError("error", `the click opened a new tab ${id}, and agent-browser could not watch its response (${(e as Error).message}), ${unsaved}`, { cause: e })));
      });
    });
  }

  static newTabWaitMs = 10_000;
  /** The limit of a `download` (loadInHelper with no deadline): the old Network.loadNetworkResource's 60 s. Static, so that a test can make it shorter. */
  static transferLimitMs = 60_000;

  /**
   * Run an action and capture into `dir` a download from this tab's main frame, or else a file that the action opens in
   * a new tab.
   * The input lock covers the action and the wait. One timeout covers download start and completion;
   * the action finishes before cleanup. Browser-wide download behavior is restored to Chrome's default.
   */
  async expectDownload(action: () => Promise<unknown>, dir: string, timeoutMs = 120_000): Promise<Download> {
    notEmpty(dir, "expectDownload");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647)
      throw new UsageError("expectDownload timeout must be a positive integer of at most 2147483647 milliseconds");
    // Check before the lock, any capture, a size clear, a directory or a browser-wide change.
    await this.assertAllowed();
    const { withInputLock } = await import("./input.ts");
    return withInputLock(this.browser.settings, async () => {
      await this.assertAllowed(); // the page can leave the list while waiting for the lock
      const frame = await this.frameId(), conn = this.browser.conn, cmd = this.browser.settings.commandName;
      mkdirSync(dir, { recursive: true });
      // Chrome writes only in this call's staging folder. A refused, canceled or unfinished file is removed.
      const staging = mkdtempSync(join(dir, ".download-"));
      let started: { guid: string; suggestedFilename: string; url: string } | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined, wait: ReturnType<typeof setTimeout> | undefined;
      let offBegin = () => {}, offProgress = () => {}, offTargets = () => {};
      let savedGuid: string | undefined, discovering = false, newTabError: unknown, autoAttach = false;
      let stopAuto = async () => {};
      const stopNewTab = new AbortController();
      let newTab: Promise<void> = Promise.resolve();
      let resolve!: (file: Captured) => void, reject!: (reason: unknown) => void;
      const done = new Promise<Captured>((res, rej) => { resolve = res; reject = rej; });
      done.catch(() => {}); // the timer can end it before Promise.allSettled below takes it
      try {
        await conn.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: staging, eventsEnabled: true });
        const deadline = Date.now() + timeoutMs;
        timer = setTimeout(() => reject(newTabError ?? new Error(`download timed out after ${timeoutMs} ms; a download from the tab's main frame counts, and so does a file that the click opens in a new tab that agent-browser sees at a URL; behind agent mode's endpoint a new tab whose navigation becomes a download is saved only from that tab's own response, when the eager attach held the tab; a download from an iframe is ignored; if the click opened a new tab with a file, run \`${cmd} download ${this.targetId.slice(0, 8)} URL PATH\` with the URL of that tab; Chrome may be waiting for a person to approve a dangerous file; agent mode never approves downloads`)), timeoutMs);
        const opened = new Set<string>();
        // Both listeners precede the click: a small file can finish before the click's reply.
        // A page target's main frame id is its target id (Chromium 156).
        offBegin = conn.on("Browser.downloadWillBegin", (p) => {
          if (started || (p.frameId !== frame && !opened.has(p.frameId))) return;
          started = p;
          clearTimeout(wait);
          newTabError = undefined;
          try {
            assertDownloadUrl(p.url, this.browser.allow, this.browser.settings);
          } catch (e) { reject(e); }
        });
        offProgress = conn.on("Browser.downloadProgress", (p) => {
          if (!started || p.guid !== started.guid) return;
          if (p.state === "canceled") reject(new Error("download was canceled; Chrome may have blocked a dangerous file; agent mode never approves downloads"));
          if (p.state === "completed") {
            clearTimeout(timer);
            resolve({ path: join(staging, started.guid), name: started.suggestedFilename || started.guid, suggestedFilename: started.suggestedFilename, url: started.url, guid: started.guid });
          }
        });
        discovering = true;
        // Chrome and the relay (C11) report each existing target before this answer: the listeners below hear only new ones.
        await conn.send("Target.setDiscoverTargets", { discover: true }, undefined, Math.max(1, Math.min(10_000, deadline - Date.now()))).catch(() => {});
        let taken = false;
        const took = (file: Promise<Captured>) => {
          newTab = file.then(
            (f) => { if (!started) { clearTimeout(timer); resolve(f); } },
            (e) => {
              if (started || stopNewTab.signal.aborted) return;
              newTabError = e;
              wait = setTimeout(() => reject(e), Math.max(0, Math.min(Tab.newTabWaitMs, deadline - Date.now())));
            });
        };
        const stopAutoAttach = async () => {
          if (!autoAttach) return;
          autoAttach = false;
          await conn.send("Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }, undefined, 5_000).catch(() => {});
        };
        const helperFile = (targetId: string, url: string) => stopAutoAttach().then(() => this.fileOfNewTab(targetId, url, join(staging, "new-tab"), stopNewTab.signal, deadline));
        // Chromium 156 and the relay give a popup the url "" until its first commit, then its last committed URL
        // (src/relay/model.ts, infoOf).
        const seen = (info: TargetInfo | undefined) => {
          if (!info || taken || started || !opened.has(info.targetId) || !info.url || info.url === "about:blank") return;
          taken = true;
          took(helperFile(info.targetId, info.url));
        };
        const offCreated = conn.on("Target.targetCreated", (p) => {
          const info = p.targetInfo as TargetInfo | undefined;
          if (info?.type !== "page" || info.openerId !== this.targetId) return;
          opened.add(info.targetId);
          seen(info);
        });
        const offChanged = conn.on("Target.targetInfoChanged", (p) => seen(p.targetInfo));
        const offAttached = conn.on("Target.attachedToTarget", (p: any, sid?: string) => {
          if (sid !== undefined) return;
          const info = p?.targetInfo as TargetInfo | undefined;
          if (info?.type === "page" && info.openerId === this.targetId && p.waitingForDebugger === true && !taken && !started) {
            taken = true;
            opened.add(info.targetId);
            void stopAutoAttach();
            took(this.fileOfOwnResponse(p.sessionId, info.targetId, join(staging, "new-tab"), stopNewTab.signal, deadline, (url) => helperFile(info.targetId, url)));
            return;
          }
          // Target.attachToTarget announces its own session here too.
          if (autoAttach && typeof p?.sessionId === "string") void conn.send("Target.detachFromTarget", { sessionId: p.sessionId }, undefined, 5_000).catch(() => {});
        });
        offTargets = () => { offCreated(); offChanged(); offAttached(); };
        // The tabs that exist come attached before the answer.
        autoAttach = true;
        try {
          await conn.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, undefined, Math.max(1, Math.min(10_000, deadline - Date.now())));
        } catch { autoAttach = false; }
        stopAuto = stopAutoAttach;
        // Let the click finish before restoring browser-wide behavior, also after a timeout or refusal.
        // Otherwise a click still in its pointer path could start a download after its capture ended.
        const [captured, acted] = await Promise.allSettled([done, Promise.resolve().then(action).catch((error) => { reject(error); throw error; })]);
        if (acted.status === "rejected") throw acted.reason;
        if (captured.status === "rejected") throw captured.reason;
        const file = captured.value;
        await this.assertAllowed();
        const final = uniquePath(join(dir, basename(file.name)));
        renameSync(file.path, final);
        savedGuid = file.guid ?? "";
        return { path: final, suggestedFilename: file.suggestedFilename, url: file.url, bytes: statSync(final).size };
      } finally {
        clearTimeout(timer); clearTimeout(wait);
        offBegin(); offProgress(); offTargets();
        stopNewTab.abort();
        await stopAuto();
        await newTab;
        if (discovering) await conn.send("Target.setDiscoverTargets", { discover: false }).catch(() => {});
        if (started && started.guid !== savedGuid) await conn.send("Browser.cancelDownload", { guid: started.guid }).catch(() => {});
        await conn.send("Browser.setDownloadBehavior", { behavior: "default" }).catch(() => {});
        try { rmSync(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 }); }
        catch (error) {
          const { code, message } = error as NodeJS.ErrnoException;
          const detail = code && !String(message).startsWith(code) ? `${code}: ${message}` : String(message ?? error);
          this.browser.settings.log(`agent-browser: could not remove download staging folder ${staging}; it stays and can hold an unfinished or refused file: ${detail}`);
        }
      }
    });
  }

  /**
   * While `action` runs, pause the first request whose URL matches `urlPattern` (CDP glob, e.g.
   * "*\/api/generate/*"), let `transform` rewrite its body, and send it on. Used when a site
   * attaches a bot-check token to a form submit: the page earns the token, we set the fields.
   * A cross-origin submit is preceded by a CORS preflight (an OPTIONS request with no body), which Chrome
   * shows to the Fetch domain too: it is continued untouched, and the request after it is the one rewritten.
   * Resolves with the original and rewritten bodies.
   */
  async interceptRequest(
    urlPattern: string,
    transform: (body: string) => string,
    action: () => Promise<unknown>,
    timeoutMs = 30_000,
  ): Promise<{ original: string; sent: string }> {
    const conn = this.browser.conn;
    await this.send("Fetch.enable", { patterns: [{ urlPattern, requestStage: "Request" }] });
    const cancel = new AbortController();
    const offPreflight = conn.on("Fetch.requestPaused", (ev: any, sid?: string) => {
      if (sid === this.sessionId && isPreflight(ev.request)) void this.send("Fetch.continueRequest", { requestId: ev.requestId }).catch(() => {});
    });
    try {
      const paused = conn.waitForEvent("Fetch.requestPaused", { sessionId: this.sessionId, predicate: (ev: any) => !isPreflight(ev.request), timeoutMs, signal: cancel.signal });
      paused.catch(() => {}); // if `action` throws first this wait is abandoned (cancelled in the finally): its rejection must not go unhandled
      await action();
      const ev = await paused;
      let original = ev.request.postData ?? "";
      if (!original && ev.request.hasPostData) {
        const r = await this.send("Fetch.getRequestPostData", { requestId: ev.requestId }).catch(() => null);
        original = r ? (r.base64Encoded ? Buffer.from(r.postData, "base64").toString("utf8") : r.postData) : "";
      }
      let sent: string;
      try {
        sent = transform(original);
      } catch (e) {
        await this.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "Aborted" });
        throw e;
      }
      await this.send("Fetch.continueRequest", { requestId: ev.requestId, postData: Buffer.from(sent).toString("base64") });
      return { original, sent };
    } finally {
      cancel.abort();
      offPreflight();
      await this.send("Fetch.disable").catch(() => {});
    }
  }

  /** Record the URL and HTTP status of every response whose URL matches, until `stop()`. */
  async watchResponses(match: (url: string) => boolean): Promise<{ seen: { url: string; status: number }[]; stop(): void }> {
    await this.send("Network.enable");
    const seen: { url: string; status: number }[] = [];
    const off = this.browser.conn.on("Network.responseReceived", (p: any, sid?: string) => {
      if (sid === this.sessionId && match(p.response.url)) seen.push({ url: p.response.url, status: p.response.status });
    });
    return { seen, stop: off };
  }

  /** Run `action` and return the first network response whose URL matches (body included). A CORS preflight's response is never it. */
  async expectResponse(match: (url: string) => boolean, action: () => Promise<unknown>, timeoutMs = 60_000): Promise<CapturedResponse> {
    const conn = this.browser.conn;
    const finished = new Set<string>(), preflights = new Set<string>();
    const cancel = new AbortController();
    const off = conn.on("Network.loadingFinished", (p, sid) => { if (sid === this.sessionId) finished.add(p.requestId); });
    const offSent = conn.on("Network.requestWillBeSent", (p, sid) => { if (sid === this.sessionId && (p.request?.method === "OPTIONS" || p.initiator?.type === "preflight")) preflights.add(p.requestId); });
    let resp: any;
    try {
      await this.send("Network.enable");
      const received = conn.waitForEvent("Network.responseReceived", {
        sessionId: this.sessionId,
        predicate: (p: any) => p.type !== "Preflight" && !preflights.has(p.requestId) && match(p.response.url),
        timeoutMs,
        signal: cancel.signal,
      });
      received.catch(() => {}); // if `action` throws first this wait is abandoned (cancelled in the finally): its rejection must not go unhandled
      await action();
      resp = await received;
      if (!finished.has(resp.requestId)) {
        await conn.waitForEvent("Network.loadingFinished", {
          sessionId: this.sessionId,
          predicate: (p: any) => p.requestId === resp.requestId,
          timeoutMs,
          signal: cancel.signal,
        });
      }
    } finally {
      cancel.abort();
      off();
      offSent();
    }
    const { body, base64Encoded } = await this.send("Network.getResponseBody", { requestId: resp.requestId });
    return {
      url: resp.response.url,
      status: resp.response.status,
      mimeType: resp.response.mimeType,
      body: base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body,
    };
  }

  /**
   * Close the tab (Target.closeTarget). A JavaScript dialog that this session saw open gets its answer first (the
   * command's dialogAnswer; the close command: a beforeunload dialog is accepted, so the tab closes, any other dismissed).
   * A dialog that opened before this session attached (`blocked`): a dismissal first, which Chrome refuses to a later
   * session (Chromium 156: "No dialog is showing"); Chrome's own Target.closeTarget then closes the tab with the
   * dialog open and runs no beforeunload handler (both measured on the Linux server, board ab-exa).
   */
  async close(): Promise<void> {
    if (this.blocked) await this.send("Page.handleJavaScriptDialog", { accept: false }, 2000).catch(() => {});
    await this.browser.conn.send("Target.closeTarget", { targetId: this.targetId });
    await this.browser.forget(this.targetId);
  }
}

/** A CORS preflight: the OPTIONS request a browser sends before a cross-origin POST, with no body of its own. */
const isPreflight = (request: { method?: string } | undefined) => request?.method === "OPTIONS";

function uniquePath(p: string): string {
  if (!existsSync(p)) return p;
  const dot = p.lastIndexOf(".");
  const [stem, ext] = dot > p.lastIndexOf("/") ? [p.slice(0, dot), p.slice(dot)] : [p, ""];
  for (let i = 2; ; i++) if (!existsSync(`${stem}-${i}${ext}`)) return `${stem}-${i}${ext}`;
}
