// Stage 1c of the self-contained agent browser (board ab-v16.94.4; the design
// docs/superpowers/specs/2026-11-09-self-contained-agent-browser-design.md, sections 5.1, 5.6, 7.4, 7.5 and 13.2;
// contract C12, docs/contracts/C12.md): the browser logic that moves from agentwatch's daemon into `agent-browser
// service`. The lists and their host rules (lists/), the scopes and the file of ended scopes (lists/scopes.ts), the set_scopes
// push and the model's allowlist line, the list copy of each scope (lists/copies.ts), the blocked-site prompts and their
// dismissals (prompts/), the sign-in import (signin/), launch_check, and the parts of the status texts that need them.
//
// It talks to the receiver and the model through the receiver port (receiver.ts): stage 1b part 2 (board ab-v16.94.9)
// puts the port on the real native link. Its ops are C12's `launch_check`, `list_set`, `prompt_allow`,
// `prompt_dismiss`, `import`, `lists_get` and `prompts_get`; it also takes `set_sessions` and `session_ended` after
// stage 1a, and adds `sessions`, `lists` and `prompts` to `status`.
//
// The push (C4): the newest object goes to the receiver at each link up, at each change of a list or of the sessions,
// and when a prune frees a name; one push at a time. Only an ok in time (the port's wait of 10 s) confirms it: then the
// book prunes, and the allowlist line goes to the model on the same link. With no ok, the push goes again every 10 s.
//
// The log rule (C12): no log line holds a page, a cookie, a URL path, a payload, an entry of a list change or a
// lifetime id. A line names a list, a host of a blocked report, a sign-in's domain and counts.

import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { addressesMarked, ERR, type Answer, type Req } from "./control.ts";
import type { ServicePart } from "./part.ts";
import { NO_RECEIVER, ReceiverError, type ReceiverPort } from "./receiver.ts";
import { errorKind, own } from "./lists/files.ts";
import { normalizeRepo, UNREAD_LIST } from "./lists/hosts.ts";
import { ListCopies } from "./lists/copies.ts";
import { ListDamagedError, ListFiles, type ListInfo } from "./lists/lists.ts";
import { EndedFile, getsAddresses, listOfRow, RECEIVER_ADDRESSES, ScopeBook, type ScopesBody, type SessionRow, type Ticket } from "./lists/scopes.ts";
import { profileKey } from "./profiles/key.ts";
import { PromptBook, type Blocked, type PromptEvent, type Recipient, type Target } from "./prompts/prompts.ts";
import { boxCookie, checkBoxHosts, checkPayload, PayloadError, TooLargeError, type SignInState } from "./signin/payload.ts";
import { NOT_CONNECTED_TEXT, RECEIVER_MISSING_TEXT, RECEIVER_WAIT_MS, sendText, TIMEOUT } from "./signin/send-text.ts";

/** The ops that stage 1c adds (C12, "The ops of stage 1a"). */
export const STAGE_1C_OPS = ["launch_check", "list_set", "prompt_allow", "prompt_dismiss", "import", "lists_get", "prompts_get"] as const;
/** C4's waits: an ok to set_scopes counts only in 10 s; an import waits 120 s. */
export const SET_SCOPES_WAIT_MS = 10_000;
export const IMPORT_WAIT_MS = 120_000;
/** An object that the receiver did not confirm goes again this often while the link is up. */
export const PUSH_RETRY_MS = 10_000;

/** launch_check's refusal (today's launch_refusal): the caller is often an agent, so it names no stop or start (I2). */
export const LAUNCH_HELD_TEXT = "A session named {name} ended a moment ago, and the agent browser could not record it ({error}). Choose another name, or wait until the agent browser confirms its lists.";
export const SCOPES_ERROR_TEXT = "the agent extension did not confirm the lists: {error}";
export const SCOPES_ADDRESSES_TEXT = "The update held IP address rules.";
export const LISTS_FOLDER_TEXT = "the folder of the lists cannot be read ({kind}); every list applies as empty";
export const UNREAD_TEXT = "the repo of the session's launch folder cannot be read yet; its list is empty until it can";
/** list_set's errors (C12, the part of stage 1c). */
export const UNREAD_LIST_ERROR = "the list unread-repo is always empty, so it takes no entry";
export const LIST_DAMAGED_ERROR = "the list file of {name} cannot be read, so the service does not change it";
export const LIST_WRITE_ERROR = "the list file of {name} cannot be written: {kind}";
/** prompt_dismiss's error when the dismissals file cannot be written: the prompt stays open. */
export const DISMISS_WRITE_ERROR = "the dismissal cannot be written: {kind}";
/** The agent's note while the receiver is up and has not confirmed the current object (I2: no stop, no start). */
export const AGENT_LISTS_WAIT = "The agent browser's extension has not confirmed the lists yet.";
const promptsNote = (n: number) => (n === 1 ? "1 blocked site waits for your answer on the Browser page." : `${n} blocked sites wait for your answer on the Browser page.`);
const sentence = (t: string) => { const s = t.trim(); return (s[0]?.toUpperCase() ?? "") + s.slice(1) + (/[.!?]$/.test(s) ? "" : "."); };

/** The timers of the part (tests give a fake). `now` is monotonic, in ms. */
export type Clock = { now(): number; setTimeout(f: () => void, ms: number): unknown; clearTimeout(h: unknown): void };
export const REAL_CLOCK: Clock = {
  now: () => performance.now(),
  setTimeout: (f, ms) => { const t = setTimeout(f, ms); t.unref(); return t; },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

export type Stage1cOptions = {
  /** CONFIG_DIR/browser/lists (--lists-folder): today's lists; the old single list is allowlist.json next to it. */
  listsFolder: string;
  /** The agent browser's state folder (--state-folder): ended-scopes.json, session-lists/ and prompt-dismissals.json. */
  stateFolder: string;
  receiver?: ReceiverPort;
  log: (line: string) => void;
  clock?: Clock;
  /** The wall clock in seconds (the dismissals). */
  wall?: () => number;
  /** Tests only: the writer of the file of ended scopes (a disk that fails). */
  writeEnded?: (path: string, value: unknown) => void;
  /**
   * The start at a use (board ab-v16.94.11): an import needs the browser, so each one calls it before its wait for the
   * receiver (the service starts Chrome when it does not run). Its answer is null, or the text of a start that failed,
   * which the import answers at once.
   */
  wake?: () => Promise<string | null>;
  /**
   * Board ab-v16.116: after an import's wait for the receiver ended with none, the text that names a receiver that Chrome
   * turned off in the agent profile (the unit part reads the profile: unit/part.ts, receiverOffText), or null; with
   * null, none, or a call that throws, the error stays RECEIVER_MISSING_TEXT.
   */
  receiverOff?: () => string | null;
  /**
   * The blanket scope now (board ab-4wh.3; C12, the blanket profile; blanket/part.ts), or null: the main link's object
   * leaves it out (the sweep closes its tabs in the shared profile), and the service writes no list copy for it
   * (agentwatch's CLI writes {"allow":["*"]} there). Its folder of the list copy still goes at its end.
   */
  blanketScope?: () => string | null;
  /**
   * Board ab-dbm: after each import that the receiver answered (the operator's send and the sign-in act's move), its
   * domain and its count of cookies set, for the guard of the sent sign-ins' cookies (signin/cookie-guard.ts).
   */
  imported?: (domain: string, cookiesSet: number) => void;
  /**
   * The repo profiles run (C12, the repo profiles): the main link's object names no local scope (each goes on its
   * profile's link), each local scope's list copy is {"allow":["*"]}, and no blocked report makes a prompt.
   */
  repoMode?: () => boolean;
  /** C12, the travel: the box serves travels, so no remote item is a row of the book (its scope goes on its travel's link only). */
  noRemote?: () => boolean;
  /** C12, the shared profile's write (unit/shared-keep.ts): its lock holds each import into the shared profile. */
  keep?: { sendImport<T>(f: () => Promise<T>): Promise<T>; lock<T>(f: () => Promise<T>): Promise<T> };
  /** Also at prompt_allow's change, which goes through list_set's. */
  listsChanged?: () => void;
};

type C12Session = { scope: string; repo: string | null; roots: { pid: number; start: number }[]; cgroup: string | null; lifetime_id: string | null; mcp_token?: string | null; addresses?: unknown };
/** A remote item of C12's set_sessions (stage 5): `<box>/<session>`, its box, the list of its grant, its fingerprint. */
type C12Remote = { scope: string; box: string; list: string; mcp_token: string | null };
type ListView = { name: string; repo: string | null; allow: string[]; addresses: string[]; sessions: string[]; error: string };

export class Stage1c implements ServicePart {
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>>;
  readonly files: ListFiles;
  readonly book: ScopeBook;
  readonly prompts: PromptBook;
  readonly copies: ListCopies;
  private readonly receiver: ReceiverPort;
  private readonly log: (line: string) => void;
  private readonly clock: Clock;
  private emitEv: (ev: Record<string, unknown>) => void = () => {};
  private sessions: C12Session[] = [];
  private remoteRows: SessionRow[] = [];
  private box: { hosts: string[]; cookie_names: string[] } | null = null;
  private stopped = false;
  // The push (C4).
  private hello = 0;
  /** The object that the receiver of this link confirmed in time; a push on its way and a new link's push clear it. */
  private confirmedBody: ScopesBody | null = null;
  private sentBody: ScopesBody | null = null;
  private lineRoots: string | null = null;
  private wanted = false;
  private running: Promise<void> | null = null;
  private lastPushAt: number | null = null;
  private retry: unknown = null;
  private scopesError = "";
  private pruneRetrying = false;
  /** The last copy that this process wrote of each scope (its hosts as JSON). */
  private readonly written = new Map<string, string>();
  // The import.
  private imports: Promise<unknown> = Promise.resolve();
  private readonly upWaiters = new Set<() => void>();
  /** The start at a use of a send (board ab-v16.94.11). */
  private readonly startAtUse: () => Promise<string | null>;
  /** The text of a receiver that Chrome turned off, after a send's wait with none (board ab-v16.116). */
  private readonly receiverOff: () => string | null;
  /** The blanket scope (board ab-4wh.3), which the main object leaves out. */
  private readonly blanketScope: () => string | null;
  /** The guard of the sent sign-ins' cookies (board ab-dbm): each import's domain and count of cookies set. */
  private readonly imported: (domain: string, cookiesSet: number) => void;
  private readonly repoMode: () => boolean;
  private readonly noRemote: () => boolean;
  private readonly keep: NonNullable<Stage1cOptions["keep"]>;
  private readonly listsChanged: () => void;
  /** C13: the row of each job that runs, by the job, and the wait of each job for a line that names its scope. */
  private readonly jobs = new Map<string, SessionRow>();
  private readonly jobWaits = new Map<string, { scope: string; named: () => void; down: (e: Error) => void }>();

  constructor(o: Stage1cOptions) {
    this.log = o.log;
    this.startAtUse = o.wake ?? (async () => null);
    this.receiverOff = o.receiverOff ?? (() => null);
    this.blanketScope = o.blanketScope ?? (() => null);
    this.imported = o.imported ?? (() => {});
    this.repoMode = o.repoMode ?? (() => false);
    this.noRemote = o.noRemote ?? (() => false);
    this.keep = o.keep ?? { sendImport: (f) => f(), lock: (f) => f() };
    this.listsChanged = o.listsChanged ?? (() => {});
    this.clock = o.clock ?? REAL_CLOCK;
    this.receiver = o.receiver ?? NO_RECEIVER;
    this.files = new ListFiles(o.listsFolder);
    this.book = new ScopeBook(new EndedFile(join(o.stateFolder, "ended-scopes.json"), { write: o.writeEnded }), (name) => this.files.read(name), o.log, (name) => this.files.exists(name));
    this.copies = new ListCopies(o.stateFolder, o.log);
    this.prompts = new PromptBook({ file: join(o.stateFolder, "prompt-dismissals.json"), now: () => this.clock.now(), wall: o.wall ?? (() => Date.now() / 1000), log: o.log });
    this.ops = {
      launch_check: (req) => this.launchCheck(req.scope as string),
      list_set: (req) => this.listSet(req.list as string, req.add as string[], req.remove as string[]),
      prompt_allow: (req) => this.promptAllow(req.prompt as string, req.host as string, req.list as string),
      prompt_dismiss: (req) => this.promptDismiss(req.prompt as string),
      import: (req) => this.importSignIn(req),
      lists_get: () => ({ data: { lists: this.listsView().lists, old_allow: this.files.oldAllow() } }),
      prompts_get: () => ({ data: { prompts: this.prompts.views() } }),
    };
    this.receiver.attach({ up: () => this.onUp(), down: () => this.onDown(), blocked: (b) => this.onBlocked(b) });
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emitEv = emit; }

  private emit(evs: PromptEvent[]): void { for (const ev of evs) this.emitEv(ev); }

  stop(): void {
    this.stopped = true;
    if (this.retry !== null) { this.clock.clearTimeout(this.retry); this.retry = null; }
    for (const w of [...this.upWaiters]) w();
  }

  // ------------------------------------------------------------------ the sessions

  setSessions(req: Req): void {
    const sessions = req.sessions as C12Session[];
    this.sessions = sessions.map((s) => ({ ...s, roots: s.roots.map((r) => ({ pid: r.pid, start: r.start })) }));
    const box = req.box as { hosts: string[]; cookie_names: string[] };
    this.box = { hosts: [...box.hosts], cookie_names: [...box.cookie_names] };
    this.remoteRows = ((req.remote ?? []) as C12Remote[]).map(remoteRow);
    this.rowsChanged();
  }

  /** The book's rows of now (setSessions, and a switch of the way: modeChanged), then the push, the roots, the copies. */
  private rowsChanged(): void {
    // Each remote item (stage 5 T2) is a row with no roots and its item's list: every object names it while it lives. The
    // blanket scope is no row: its object goes on the blanket link only. With repo profiles no local scope is a row: each
    // goes on its profile's link, and no remote scope is one (it goes on its travel's link only: C12, the travel).
    const blanket = this.blanketScope();
    this.book.setSessions(this.repoMode() ? [] : [...this.sessions.filter((s) => s.scope !== blanket).map(toRow), ...(this.noRemote() ? [] : this.remoteRows)]);
    if (this.receiver.isUp()) {
      const t = this.ticket();
      if (t !== null && !isDeepStrictEqual(t.body, this.sentBody)) this.wake();
    }
    this.checkRoots();
    this.afterChange();
  }

  /** A config switched the way (C12, the switch): the main object, the list copies and the prompts follow it. */
  modeChanged(): void { if (this.book.readDone()) this.rowsChanged(); }

  /**
   * The profile of the live local scope `scope` (C12, the profile of a scope): its repo's list name, `no-repo`, or null
   * for `unread-repo`, a scope that two live sessions share, and a scope of no live local session. In both ways.
   */
  profileOfScope(scope: string): string | null {
    const ss = this.sessions.filter((s) => s.scope === scope);
    if (ss.length !== 1) return null;
    const row = toRow(ss[0]);
    return profileKey({ repo: row.repo, list: listOfRow(row), remote: false });
  }

  /** The live local scope `scope` has the list `unread-repo` (one session holds it). */
  unreadScope(scope: string): boolean {
    const ss = this.sessions.filter((s) => s.scope === scope);
    return ss.length === 1 && listOfRow(toRow(ss[0])) === UNREAD_LIST;
  }

  /** The live local sessions, each with its scope's profile (profileOfScope), in the order of `sessions`. */
  localScopes(): { scope: string; roots: { pid: number; start: number }[]; key: string | null }[] {
    return this.sessions.map((s) => ({ scope: s.scope, roots: s.roots.map((r) => ({ pid: r.pid, start: r.start })), key: this.profileOfScope(s.scope) }));
  }

  /**
   * The end of a scope: the file first (the book writes it), then end_scope to the model (unless another live session
   * holds the name), then the push without it; last the scope's list copy goes (not before the first complete read).
   */
  sessionEnded(scope: string): void {
    const held = this.repoMode() ? this.sessions.filter((s) => s.scope === scope).length > 1 : this.book.shared().has(scope);
    const marked = this.sessions.some((s) => s.scope === scope && addressesMarked(s));
    this.book.sessionEnded(scope);
    if (!held) this.receiver.endScope(scope);
    this.sessions = this.sessions.filter((s) => s.scope !== scope);
    this.wake();
    if (!held && this.book.readDone()) { this.copies.remove(scope); this.written.delete(scope); }
    // C12, the mark in a repo profile: the profile's other copies get their addresses back with no set_sessions.
    if (marked && this.repoMode()) this.syncCopies();
    this.emit(this.prompts.revalidate(this.targets()));
  }

  /**
   * On the Mac, the end of a name whose folders a live case twin holds (service.ts; board ab-v16.94.26, review-159b N1):
   * the file of ended scopes records it (C4 rule 2, launch_check), and the object goes again, so that an ok in time
   * prunes it. No end_scope and no removal of its list copy: on APFS the model would remove the twin's folder of the
   * stage's files, and the copy is the twin's.
   */
  nameEnded(scope: string): void {
    this.book.sessionEnded(scope);
    this.wake();
  }

  private launchCheck(scope: string): Answer {
    if (!this.book.heldInMemory().has(scope)) return { data: { refusal: null } };
    const error = this.book.holdError() || "the file of ended scopes cannot be written: unknown";
    return { data: { refusal: LAUNCH_HELD_TEXT.replace("{name}", () => scope).replace("{error}", () => error) } };
  }

  // ------------------------------------------------------------------ the push of set_scopes and the model's line

  private ticket(): Ticket | null {
    let addresses = false;
    try { addresses = this.receiver.features?.().has(RECEIVER_ADDRESSES) ?? false; } catch {}
    return this.book.ticket({ addresses });
  }

  /** The receiver of the current link confirmed the current object in time (for the Chrome unit's fail-closed watch). */
  listsConfirmed(): boolean {
    if (!this.receiver.isUp() || this.confirmedBody === null) return false;
    const t = this.ticket();
    return t !== null && isDeepStrictEqual(t.body, this.confirmedBody);
  }

  /** The first complete set_sessions came (else the watch's reason is sessions_unread). */
  sessionsRead(): boolean { return this.book.readDone(); }

  private onUp(): void {
    if (this.stopped) return;
    // A new link: its own push (which starts now, and clears the confirmed object) must get an ok before any line.
    this.hello++;
    this.sentBody = null;
    this.lineRoots = null;
    for (const w of [...this.upWaiters]) w();
    this.wake();
  }

  private onDown(): void {
    if (this.retry !== null) { this.clock.clearTimeout(this.retry); this.retry = null; }
    for (const [job, w] of [...this.jobWaits]) { this.jobWaits.delete(job); w.down(new Error(JOB_LINK_DOWN)); }
  }

  /** Have the push send the newest object; a wake while a push runs makes it go once more. */
  private wake(): void {
    if (this.stopped) return;
    this.wanted = true;
    if (this.running) return;
    this.running = (async () => {
      // `running` goes in the same step as the last check of `wanted`, so no wake comes between them and is lost.
      try {
        while (this.wanted && !this.stopped) {
          this.wanted = false;
          try { await this.pushOnce(); } catch (e) { this.log(`lists: the lists could not be sent (${(e as Error).name})`); }
        }
      } finally { this.running = null; }
      this.schedule();
    })();
  }

  /**
   * The check every PUSH_RETRY_MS while the link is up (the daemon's watch): it sends the current object again when the
   * receiver has not confirmed it (a refusal, no answer in time, or a list file that changed outside the service), or
   * when a prune waits; else it only looks again later.
   */
  private schedule(): void {
    if (this.retry !== null) { this.clock.clearTimeout(this.retry); this.retry = null; }
    if (this.stopped || !this.receiver.isUp() || !this.book.readDone()) return;
    const wait = Math.max(0, (this.lastPushAt ?? this.clock.now()) + PUSH_RETRY_MS - this.clock.now());
    this.retry = this.clock.setTimeout(() => {
      this.retry = null;
      const confirmed = this.listsConfirmed();
      if (confirmed && !this.book.pruneWaits()) { this.lastPushAt = this.clock.now(); this.schedule(); return; }
      if (confirmed && !this.pruneRetrying) {
        this.pruneRetrying = true;
        this.log(`lists: the prune of the ended names could not be written; the lists go to the receiver again every ${PUSH_RETRY_MS / 1000} s until it can`);
      }
      this.wake();
    }, wait);
  }

  private async pushOnce(): Promise<void> {
    if (!this.receiver.isUp()) return;
    const ticket: Ticket | null = this.ticket();
    if (ticket === null) return; // no complete set_sessions yet: no object goes (C4 rule 1)
    const hello = this.hello;
    const again = this.pruneRetrying && isDeepStrictEqual(ticket.body, this.confirmedBody);
    this.confirmedBody = null; // on its way: nothing confirmed
    this.sentBody = ticket.body;
    this.lastPushAt = this.clock.now();
    let data: Record<string, unknown>;
    try { data = await this.receiver.request("set_scopes", { ...ticket.body }, SET_SCOPES_WAIT_MS); }
    catch (e) {
      // ok:false or no answer in time: no line; the retry sends the current object again.
      const text = String((e as Error).message ?? e).slice(0, 300);
      const base = SCOPES_ERROR_TEXT.replace("{error}", () => text);
      const refused = e instanceof ReceiverError && e.kind === "refused";
      this.scopesError = refused && ticket.body.addresses !== undefined ? `${sentence(base)} ${SCOPES_ADDRESSES_TEXT}` : base;
      this.log(`lists: the receiver did not confirm the lists: ${text}`);
      return;
    }
    if (hello !== this.hello || !this.receiver.isUp()) return; // an answer of an earlier link: that link's up pushes again
    this.confirmedBody = ticket.body;
    this.scopesError = "";
    const freed = this.book.confirmed(ticket);
    if (this.pruneRetrying && !this.book.pruneWaits()) { this.pruneRetrying = false; this.log("lists: the prune of the ended names is written"); }
    this.writeLine(ticket.body);
    const count = (k: string) => (Number.isSafeInteger(data?.[k]) ? (data[k] as number) : 0);
    if (!again) this.log(`lists: the receiver took the lists of ${Object.keys(ticket.body.scopes).length} scopes (${count("closed")} tabs closed)`);
    if (count("refused")) this.log(`lists: the receiver refused ${count("refused")} entries of the lists`);
    if (freed) this.wanted = true;
    else {
      const now = this.ticket();
      if (now !== null && !isDeepStrictEqual(now.body, ticket.body)) this.wanted = true;
    }
    this.afterChange();
  }

  /** The model's allowlist line of the confirmed body, with each session's roots (the service runs the peer check). */
  private writeLine(body: ScopesBody): void {
    const line = this.book.line(body, true);
    this.receiver.allowlist(line);
    this.lineRoots = JSON.stringify(line.roots);
    const named = this.book.named(line);
    for (const [job, w] of [...this.jobWaits]) {
      if (named.has(w.scope)) { this.jobWaits.delete(job); w.named(); continue; }
      if (!Object.hasOwn(line.scopes, w.scope)) continue;
      this.jobWaits.delete(job);
      const list = jobListName(w.scope);
      w.down(new Error(jobListTakenText(list, this.book.jobListTaken(list))));
    }
  }

  // ------------------------------------------------------------------ the scope of a job (C13)

  /**
   * A job's scope (`jobs/<kind>`) gets a row like a remote item, with its kind's sites as its own list, until jobEnds.
   * The answer comes when the model's line names it, after the receiver's ok in time.
   */
  jobStarts(job: string, scope: string, hosts: readonly string[]): Promise<void> {
    if (!this.receiver.isUp()) return Promise.reject(new Error(JOB_LINK_DOWN));
    const list = jobListName(scope);
    const taken = this.book.jobListTaken(list);
    if (taken !== null) return Promise.reject(new Error(jobListTakenText(list, taken)));
    this.jobs.set(job, { scope, repo: null, repoKnown: true, roots: [], list, hosts: [...hosts] });
    this.book.setJobs([...this.jobs.values()]);
    const named = new Promise<void>((resolve, reject) => { this.jobWaits.set(job, { scope, named: resolve, down: reject }); });
    this.wake();
    return named;
  }

  /**
   * As a session's end (C4 rule 2): the file of ended scopes, end_scope to the model, and the push without it. Only the
   * job's own row goes: while another job's row has the scope, the scope stays.
   */
  jobEnds(job: string): void {
    this.jobWaits.delete(job);
    const row = this.jobs.get(job);
    if (!row || !this.jobs.delete(job)) return;
    this.book.setJobs([...this.jobs.values()]);
    if ([...this.jobs.values()].some((r) => r.scope === row.scope)) return;
    this.book.sessionEnded(row.scope);
    this.receiver.endScope(row.scope);
    this.wake();
  }

  /** A root change: write the last confirmed object with the new roots at once, but only after an ok in time on this link, and while it is up. */
  private checkRoots(): void {
    if (this.confirmedBody === null || !this.receiver.isUp()) return;
    if (JSON.stringify(this.book.line({ lists: {}, scopes: {}, default: null, operator: "*" }, true).roots) !== this.lineRoots) this.writeLine(this.confirmedBody);
  }

  // ------------------------------------------------------------------ the lists

  /** After a change of the lists or the sessions: each named scope's list copy, and each open prompt again. */
  private afterChange(): void {
    this.syncCopies();
    this.emit(this.prompts.revalidate(this.targets()));
  }

  /**
   * The folder of `scope`'s list copy goes (board ab-4wh.3: at the end of its blanket approval, the CLI's "*" copy goes;
   * the next object's copy, when its list has a file, is written again).
   */
  removeCopy(scope: string): void {
    this.copies.remove(scope);
    this.written.delete(scope);
    this.syncCopies();
  }

  /** Write the list copy of each scope that the current object names with a list that has a file, when it changed. */
  private syncCopies(): void {
    const t = this.ticket();
    if (t === null) return;
    if (this.repoMode()) { this.syncStarCopies(); return; }
    // The blanket scope has no copy of the service's (board ab-4wh.3): the main object never names it.
    const blanket = this.blanketScope();
    // A copy that the service wrote goes when its scope leaves the object or its list has no file any more: the CLI
    // then refuses the session, as for a list with no site, and never reads an old list's hosts (review-102 note 5).
    for (const scope of [...this.written.keys()]) {
      // A scope that became the blanket scope (a switch-on during its session): the service forgets its copy and deletes
      // no file, since agentwatch's CLI may have written {"allow":["*"]} there already. Its folder goes at its end.
      if (scope === blanket) { this.written.delete(scope); continue; }
      const name = own(t.body.scopes, scope);
      if (name === undefined || name === null || name === UNREAD_LIST || !this.files.exists(name)) { this.copies.remove(scope); this.written.delete(scope); }
    }
    const rows = this.book.rows();
    for (const [scope, name] of Object.entries(t.body.scopes)) {
      if (scope === blanket) continue;
      // A list with no file has no copy: agent-browser's CLI refuses a session whose list has no site yet.
      if (name === null || name === UNREAD_LIST || !this.files.exists(name)) continue;
      const info = this.files.read(name);
      const row = rows.get(scope);
      const addresses = row !== undefined && getsAddresses(row) ? info.addresses : [];
      const text = JSON.stringify([info.hosts, addresses]);
      if (this.written.get(scope) === text) continue;
      if (this.copies.write(scope, info.hosts, addresses)) this.written.set(scope, text);
    }
  }

  /** With repo profiles (C12, the access): the copy of each local scope that one live session holds is {"allow":["*"]}, with its addresses. */
  private syncStarCopies(): void {
    const count = new Map<string, number>();
    for (const s of this.sessions) count.set(s.scope, (count.get(s.scope) ?? 0) + 1);
    const want = new Set([...count].filter(([, n]) => n === 1).map(([scope]) => scope));
    for (const scope of [...this.written.keys()]) if (!want.has(scope)) { this.copies.remove(scope); this.written.delete(scope); }
    for (const scope of want) {
      const addresses = this.addressesOfScope(scope);
      const text = JSON.stringify([["*"], addresses]);
      if (this.written.get(scope) === text) continue;
      if (this.copies.write(scope, ["*"], addresses)) this.written.set(scope, text);
    }
  }

  /** None for `unread-repo` and for a scope that two live sessions share: they have no profile key (profileOfScope). */
  addressesOfScope(scope: string): string[] {
    const key = this.profileOfScope(scope);
    return key === null ? [] : this.profileAddresses(key);
  }

  /**
   * The addresses of the repo profile `key` (its list's), for each of its scopes and its address proxy's `listed`: none
   * while a live session of that profile carries the mark (C12, the mark: profile-wide).
   */
  profileAddresses(key: string): string[] {
    return this.sessions.some((s) => addressesMarked(s) && this.profileOfScope(s.scope) === key) ? [] : this.listAddresses(key);
  }

  /** Read from the file at each call: a repo profile's address proxy takes a list change at its next connection. */
  listAddresses(name: string): string[] {
    try { return [...new Set(this.files.read(name).addresses)]; } catch { return []; }
  }

  private repoHint(name: string): string | null {
    for (const [scope, row] of this.book.rows()) if (this.book.listOf(scope) === name && row.repoKnown && row.repo !== null) return normalizeRepo(row.repo);
    return null;
  }

  private listSet(name: string, add: string[], remove: string[]): Answer {
    if (name === UNREAD_LIST) return { error: UNREAD_LIST_ERROR };
    let r: { allow: string[]; addresses: string[]; refused: { entry: string; reason: string }[] };
    try { r = this.files.change(name, add, remove, this.repoHint(name)); }
    catch (e) {
      if (e instanceof ListDamagedError) return { error: LIST_DAMAGED_ERROR.replace("{name}", () => name) };
      this.log(`lists: list ${name} cannot be written (${errorKind(e)})`);
      return { error: LIST_WRITE_ERROR.replace("{name}", () => name).replace("{kind}", () => errorKind(e)) };
    }
    this.log(`lists: list ${name} changed: ${r.allow.length} entries, ${r.addresses.length} addresses, ${r.refused.length} refused`);
    this.wake();
    this.afterChange();
    try { this.listsChanged(); } catch (e) { this.log(`lists: the repo profiles did not take the list change (${(e as Error).name})`); }
    return { data: { allow: r.allow, addresses: r.addresses, refused: r.refused } };
  }

  /** The lists: each list that has a file and each list that a live session uses, and the folder's error (or ""). */
  private listsView(): { lists: ListView[]; folderError: string } {
    let infos = new Map<string, ListInfo>();
    let folderError = "";
    try { infos = new Map(this.files.loadAll().map((i) => [i.name, i])); }
    catch (e) { folderError = LISTS_FOLDER_TEXT.replace("{kind}", () => errorKind(e)); }
    const users = new Map<string, string[]>();
    const repos = new Map<string, string | null>();
    for (const [scope, row] of this.book.rows()) {
      const name = this.book.listOf(scope)!;
      users.set(name, [...(users.get(name) ?? []), scope]);
      if (!repos.has(name)) repos.set(name, row.repoKnown ? normalizeRepo(row.repo) : null);
    }
    const out: ListView[] = [];
    for (const name of [...new Set([...infos.keys(), ...users.keys()])].sort()) {
      if (name === UNREAD_LIST) {
        if (users.has(name)) out.push({ name, repo: null, allow: [], addresses: [], sessions: [...users.get(name)!].sort(), error: UNREAD_TEXT });
        continue;
      }
      const info = infos.get(name) ?? this.files.read(name);
      out.push({ name, repo: info.repo ?? repos.get(name) ?? null, allow: [...info.hosts], addresses: [...info.addresses], sessions: [...(users.get(name) ?? [])].sort(), error: info.error });
    }
    return { lists: out, folderError };
  }

  // ------------------------------------------------------------------ the prompts

  /** A scope's list now: the list that the current object gives it (null: none, also the always empty unread-repo). */
  private targets(): (scope: string) => Target | null {
    const t = this.ticket();
    const rows = this.book.rows();
    return (scope) => {
      if (t === null) return null;
      const name = own(t.body.scopes, scope);
      const row = rows.get(scope);
      if (typeof name !== "string" || name === UNREAD_LIST || row === undefined) return null;
      return { name, repo: row.repoKnown ? normalizeRepo(row.repo) : null, hosts: own(t.body.lists, name) ?? [] };
    };
  }

  /** The session of `scope` in the set_sessions in force now, with the lifetime id of that run (one session only). */
  private recipientOf = (scope: string): Recipient | null => {
    const ss = this.sessions.filter((s) => s.scope === scope);
    return ss.length === 1 ? { session: scope, lifetime_id: ss[0].lifetime_id } : null;
  };

  private onBlocked(b: Blocked): void {
    if (this.stopped || b === null || typeof b !== "object" || this.repoMode()) return;
    this.emit(this.prompts.blocked({ host: b.host, scope: typeof b.scope === "string" ? b.scope : null, from: typeof b.from === "string" ? b.from : null }, this.targets(), this.recipientOf));
  }

  private promptAllow(id: string, host: string, list: string): Answer {
    this.emit(this.prompts.revalidate(this.targets()));
    const p = this.prompts.find(id);
    if (p === undefined || p.host !== host || p.list !== list) return { error: ERR.gone };
    const a = this.listSet(p.list, [p.host], []);
    if ("error" in a) return a;
    this.emit(this.prompts.close(id));
    return a;
  }

  private promptDismiss(id: string): Answer {
    this.emit(this.prompts.revalidate(this.targets()));
    if (this.prompts.find(id) === undefined) return { error: ERR.gone };
    try { this.emit(this.prompts.dismiss(id)); }
    catch (e) { return { error: DISMISS_WRITE_ERROR.replace("{kind}", () => errorKind(e)) }; }
    return { data: {} };
  }

  // ------------------------------------------------------------------ the sign-in import (C2 to C6)

  /** Wait at most `ms` for a receiver that is up; true when one is. */
  private waitUp(ms: number): Promise<boolean> {
    if (this.receiver.isUp()) return Promise.resolve(true);
    if (this.stopped) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = () => { this.upWaiters.delete(done); this.clock.clearTimeout(timer); resolve(this.receiver.isUp()); };
      const timer = this.clock.setTimeout(done, ms);
      this.upWaiters.add(done);
    });
  }

  /**
   * C12's import: the payload check (C2) and the box's own sign-in rule with set_sessions' box, then C4's import to the
   * receiver, one at a time. The payload stays in memory; no log line holds it. A failure after the domain is known
   * answers the Browser pane's text of the send.
   */
  private importSignIn(req: Req): Promise<Answer> | Answer {
    let checked;
    try { checked = checkPayload(req.payload, this.box?.hosts ?? null, this.box?.cookie_names ?? []); }
    catch (e) {
      if (e instanceof PayloadError || e instanceof TooLargeError) return { error: e.message };
      throw e;
    }
    const { state, dropped } = checked;
    const run = async (): Promise<Answer> => {
      // A send needs the browser: a use, which starts Chrome when it does not run (board ab-v16.94.11); a start that
      // failed gives the send its error at once.
      const failed = await this.startAtUse().catch(() => null);
      if (failed !== null) return { error: sendText(state.domain, failed).text };
      if (!(await this.waitUp(RECEIVER_WAIT_MS))) return { error: sendText(state.domain, this.stopped ? NOT_CONNECTED_TEXT : this.missingText()).text };
      let counts: Record<string, unknown>;
      try { counts = await this.keep.sendImport(() => this.receiver.request("import", { state }, IMPORT_WAIT_MS)); }
      catch (e) {
        const why = e instanceof ReceiverError ? (e.kind === "refused" ? e.message : e.kind === "down" ? NOT_CONNECTED_TEXT : TIMEOUT) : TIMEOUT;
        this.log(`signin: the sign-in for ${state.domain} was not imported (${e instanceof ReceiverError ? e.kind : "error"})`);
        return { error: sendText(state.domain, why).text };
      }
      const errors = this.importLine(state.domain, counts, dropped);
      if (errors) this.emitEv({ t: "ev", ev: "error", op: "import", user: (req.by as { user: string }).user, domain: state.domain, counts: { errors } });
      return { data: counts };
    };
    const p = this.imports.then(run, run);
    this.imports = p.catch(() => {});
    return p;
  }

  /**
   * The error of a send's wait that ended with no receiver: the text of a receiver that Chrome turned off in the agent
   * profile (board ab-v16.116), else RECEIVER_MISSING_TEXT.
   */
  private missingText(): string {
    let off: string | null = null;
    try { off = this.receiverOff(); } catch {}
    return typeof off === "string" && off ? off : RECEIVER_MISSING_TEXT;
  }

  /**
   * The import's one log line (counts only, never a value); its number of problems. The receiver 0.3.17's count
   * `cookies_out_of_scope` (board ab-dkr; C4, C6 step 1: the cookies of other sites that a read of Chrome gave and that
   * the removal kept) goes at the line's end only when it is above 0. It is never a problem of the import: the number
   * of problems, and so the sign-in act's move and the `error` event of the op `import`, count only `errors`.
   */
  private importLine(domain: string, counts: Record<string, unknown>, dropped: number, record: boolean | ((domain: string, cookiesSet: number) => void) = true): number {
    const n = (k: string) => (Number.isSafeInteger(counts?.[k]) ? (counts[k] as number) : 0);
    const errors = Array.isArray(counts?.errors) ? counts.errors.length : 0;
    const kept = n("cookies_out_of_scope");
    this.log(`signin: imported a sign-in for ${domain}: ${n("cookies_set")} cookies set, ${dropped} box cookies dropped, ${n("local") + n("session")} storage keys, ${n("idb_databases")} databases, ${n("cache_entries")} cache entries, ${errors} problems${kept > 0 ? `, ${kept} cookies of other sites kept (the read of Chrome gave them)` : ""}`);
    // Board ab-dbm: the guard records the domain and its count of cookies set (never a cookie).
    if (record !== false) try { (record === true ? this.imported : record)(domain, n("cookies_set")); } catch (e) { this.log(`signin: the record of sent sign-ins failed (${(e as Error).name})`); }
    return errors;
  }

  /**
   * The sign-in act's move (C11, the clean end and the move; board ab-v16.97.4): stage 1c's import path inside the
   * service, not C12's op `import`. The payload check (C2) and the box's own sign-in rule with set_sessions' box, then
   * C4's import, one at a time with the operator's sends; the import's log line (counts only) and no `error` event (the
   * act's `end` event gives the move's result). True when the receiver imported it with no problem.
   */
  moveSignIn(payload: unknown, to?: ReceiverPort, imported?: (domain: string, cookiesSet: number) => void): Promise<boolean> {
    let checked: ReturnType<typeof checkPayload>;
    try { checked = checkPayload(payload, this.box?.hosts ?? null, this.box?.cookie_names ?? []); }
    catch (e) {
      this.log(`signin: the sign-in act's move was refused (${e instanceof PayloadError ? `field ${e.field}` : e instanceof TooLargeError ? "too large" : "error"})`);
      return Promise.resolve(false);
    }
    const { state, dropped } = checked;
    if (to) return this.inTurn(async () => { const r = await this.importTo(to, checked, IMPORT_WAIT_MS, imported); return "counts" in r && r.errors === 0; });
    const run = async (): Promise<boolean> => {
      if (!this.receiver.isUp()) { this.log(`signin: the sign-in for ${state.domain} was not imported (down)`); return false; }
      let counts: Record<string, unknown>;
      try { counts = await this.keep.lock(() => this.receiver.request("import", { state }, IMPORT_WAIT_MS)); }
      catch (e) { this.log(`signin: the sign-in for ${state.domain} was not imported (${e instanceof ReceiverError ? e.kind : "error"})`); return false; }
      return this.importLine(state.domain, counts, dropped) === 0;
    };
    const p = this.imports.then(run, run);
    this.imports = p.catch(() => {});
    return p;
  }

  /**
   * C12's send with repo profiles: the payload check (C2, and the box's own sign-in cookies with set_sessions' box), once
   * for each send; the error answers the field's text.
   */
  checkSend(payload: unknown): { state: SignInState; dropped: number } | { error: string } {
    try { return checkPayload(payload, this.box?.hosts ?? null, this.box?.cookie_names ?? []); }
    catch (e) {
      if (e instanceof PayloadError || e instanceof TooLargeError) return { error: e.message };
      throw e;
    }
  }

  /**
   * C12, the session cookies on disk: whether a cookie is the box's own, by the import's rule and the last set_sessions'
   * box; null before a box that the rule takes.
   */
  boxOwn(): ((c: { name: string; domain: string }) => boolean) | null {
    const b = this.box;
    if (b === null) return null;
    let hosts: string[];
    try { hosts = checkBoxHosts(b.hosts); } catch { return null; }
    const names = [...b.cookie_names];
    return (c) => boxCookie({ name: c.name, domain: c.domain, hostOnly: !c.domain.startsWith(".") }, hosts, names);
  }

  /** `f` in the turn of the imports: one at a time with the operator's sends and the sign-in act's moves. */
  inTurn<T>(f: () => Promise<T>): Promise<T> {
    const p = this.imports.then(f, f);
    this.imports = p.catch(() => {});
    return p;
  }

  /**
   * One import of a checked payload into a repo profile's receiver (C12, the send; C11, the act's move): C4's import and
   * its log line (counts only). No wait for a start or a hello, and no record of the shared profile's sent sign-ins:
   * `imported` records it for the profile (C12, a profile's `cookie_loss`). The error is the send's text of the failure.
   * Not in the turn of the imports: the caller holds it.
   */
  async importTo(port: ReceiverPort, checked: { state: SignInState; dropped: number }, waitMs: number = IMPORT_WAIT_MS, imported?: (domain: string, cookiesSet: number) => void): Promise<{ counts: Record<string, unknown>; errors: number } | { error: string }> {
    const { state, dropped } = checked;
    if (!port.isUp()) { this.log(`signin: the sign-in for ${state.domain} was not imported (down)`); return { error: sendText(state.domain, NOT_CONNECTED_TEXT).text }; }
    let counts: Record<string, unknown>;
    try { counts = await port.request("import", { state }, waitMs); }
    catch (e) {
      const why = e instanceof ReceiverError ? (e.kind === "refused" ? e.message : e.kind === "down" ? NOT_CONNECTED_TEXT : TIMEOUT) : TIMEOUT;
      this.log(`signin: the sign-in for ${state.domain} was not imported (${e instanceof ReceiverError ? e.kind : "error"})`);
      return { error: sendText(state.domain, why).text };
    }
    return { counts, errors: this.importLine(state.domain, counts, dropped, imported ?? false) };
  }

  /** The hosts of the list of the live session `scope` (C12, the calling session): [] for none and for the unread repo's list. */
  entriesOf(scope: string): readonly string[] {
    const name = this.book.shared().has(scope) ? null : this.book.listOf(scope);
    return name === null || name === UNREAD_LIST ? [] : this.files.read(name).hosts;
  }

  /**
   * What the start at a use (board ab-v16.94.11) checks while Chrome is down, from the current object (the one that the
   * receiver gets next): whether it names the scope; whether a confirm can name it (`nameable`): a live session's scope
   * that the object leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that
   * ended while Chrome was off) can be named after a push and its confirm, which need Chrome; a scope that two live
   * sessions share, or a scope of no live session, never; and the scope's list (or null) with its number of sites: its
   * hosts and the addresses that the scope gets (C12, the start needs a site), also while no receiver takes them.
   */
  useView(scope: string): { named: boolean; nameable: boolean; list: string | null; sites: number } {
    const t = this.ticket();
    if (t === null) return { named: false, nameable: false, list: null, sites: 0 };
    if (Object.hasOwn(t.body.scopes, scope)) {
      // A list that the object names but does not hold is no list (C11, step 7).
      const named = own(t.body.scopes, scope) ?? null;
      const list = named !== null && Object.hasOwn(t.body.lists, named) ? named : null;
      return { named: true, nameable: true, list, sites: list === null ? 0 : t.body.lists[list].length + this.addressSites(scope, list) };
    }
    const list = this.book.shared().has(scope) ? null : this.book.listOf(scope);
    if (list === null) return { named: false, nameable: false, list: null, sites: 0 };
    return { named: false, nameable: true, list, sites: list === UNREAD_LIST ? 0 : this.files.read(list).hosts.length + this.addressSites(scope, list) };
  }

  private addressSites(scope: string, list: string): number {
    const row = this.book.rows().get(scope);
    return row === undefined || !getsAddresses(row) || list === UNREAD_LIST ? 0 : this.listAddresses(list).length;
  }

  // ------------------------------------------------------------------ status

  status(): Record<string, unknown> {
    const t = this.ticket();
    return {
      // mcp_token: whether the session's item has a fingerprint (C12, the token design); never the fingerprint.
      sessions: this.sessions.map((s) => ({ scope: s.scope, repo: s.repo, list: (t !== null ? own(t.body.scopes, s.scope) : null) ?? null, mcp_token: (s.mcp_token ?? null) !== null })),
      lists: this.listsView().lists.map((l) => l.name),
      prompts: this.repoMode() ? [] : this.prompts.views(),
    };
  }

  notes(): { agent: string[]; operator: string[] } {
    const agent: string[] = [];
    if (this.receiver.isUp() && this.book.readDone() && !this.listsConfirmed()) agent.push(AGENT_LISTS_WAIT);
    const operator: string[] = [];
    const { folderError } = this.listsView();
    for (const e of [...this.book.errors(), folderError, this.scopesError]) if (e) operator.push(sentence(e));
    const n = this.repoMode() ? 0 : this.prompts.views().length;
    if (n) operator.push(promptsNote(n));
    return { agent, operator };
  }
}

/** A session of C12's set_sessions as a row of the book: a repo string that is not an owner/repo is a repo not read yet. */
function toRow(s: C12Session): SessionRow {
  const repo = s.repo === null ? null : normalizeRepo(s.repo);
  return { scope: s.scope, repo, repoKnown: s.repo === null || repo !== null, roots: s.roots, ...(addressesMarked(s) ? { noAddresses: true } : {}) };
}

export const JOB_LINK_DOWN = "the agent browser's link is down";
/** C13: a list file, or a session's or a remote item's list, with the job scope's list name: the scope has no allowed host. */
export const jobListTakenText = (list: string, by: "file" | "session" | null): string => `the job's scope has no list: ${by === "file"
  ? `the list file ${list}.json has its list name` : by === "session" ? `a session or a remote item uses its list name ${list}` : `its list name ${list} was taken`}`;

/** The list name of a job's scope: no repo's list has a name with no dot that starts with `jobs_` (lists/hosts.ts, listNameFor). */
export const jobListName = (scope: string): string => scope.replace(/[/.]/g, "_");

/** A remote item as a row of the book (stage 5 T2; C11, the scope's list): no repo, no roots, the list that the item names. */
function remoteRow(x: C12Remote): SessionRow {
  return { scope: x.scope, repo: null, repoKnown: true, roots: [], list: x.list };
}
