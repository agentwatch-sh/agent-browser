// The browser model of agent mode (the two-modes design, sections 4 and 8; contract C11 in chrome-extension's
// docs/protocol.md, the master). chrome.debugger refuses the browser-level CDP calls to an extension, so the model
// answers them itself with bridge ops (C10): the targets are the tabs of the connection's scope, a tab belongs to
// one connection at a time (all sessions of a tab share its one chrome.debugger attachment and its domain state),
// and every other page call goes to debugger.sendCommand after the refusals of policy.ts. It grew from the probe's
// relay.mjs (docs/superpowers/specs/2026-11-03-two-modes-probe/).
//
// Each scope has its own allowlist (part 2 of the per-scope build, board ab-v16.35; the per-scope design,
// docs/superpowers/specs/2026-11-04-per-scope-allowlist-design.md, section 8.4, and the orphan-tabs design,
// 2026-11-05-orphan-agent-tabs-design.md, section 8). The receiver keeps each tab's scope and blocks each tab by its
// own list; the relay names the scope of each tab that it opens, takes every other tab into a scope only when the
// receiver reports it (bridge.tabScope, and bridge.tabScopes at each link up), admits a connection only while its
// scope has a list, and refuses a client's navigation off that list (layer 1 of the guard). The receiver keeps the
// browser's last window for every close (C10, removals and the last window), so the relay sends its closes as they are.
//
// The agent display's pointer (board ab-v16.71; the agent pointer design,
// docs/superpowers/specs/2026-11-06-agent-pointer-move-design.md, section 3; C11 "The pointer at an activation"): with
// one window per page, when a page comes under the pointer, the relay has the daemon play a person-shaped path
// (daemon.movePointer, C10) from the last point of the page under the pointer to the last point of the page that comes
// forward, before its window comes forward; after an X record or a cover a client's next far pointer event gets a CDP catch-up
// path first. With an older daemon (`unknown op`) the paths stay off, and the relay is exactly as before.

import { randomBytes } from "node:crypto";
import { JOB_DOWNLOAD_TAB_EVENT, JOB_FILE_EVENT, JOB_PAGE_TEXT, jobPageKey, jobPageMessage, jobPagePoll, jobPageRead, jobPageScript } from "./job-page-script.ts";
import { copyFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { BLOCKED_WAIT_MS, BridgeError, RELAY_TIMER, type Bridge } from "./bridge.ts";
import { ACTIVATE_MAX_MS, CATCH_UP_MAX_UNANSWERED, clampRect, contentRect, GEO_EXPRESSION, geoOf, GEOMETRY_WAIT_MS, insideRect, monotonicMs, moveProblem, moveWait, near,
  notAfter, planPath, POINTER, toDisplay, toPage, usable, type Geo, type Move, type PathPoint, type Pt } from "./pointer.ts";
import { drawPerson, paramsFor, personFor, type Person } from "../human/person.ts";
import type { HoldResult } from "../human/hold.ts";
import { filesRefusal, Stage, STAGE_FLUSH_MS, STAGE_GROUP, stageOn, type Body, type DropWhy, type InputLock, type StageClipboard, type StageClock, type StageFiles, type StagePage } from "./stage.ts";
import { awaitsPromise, blockedArgsFit, cdpError, contextsNamed, DEFAULT_CONTEXT, FOCUS_EMULATION, SECRET_INPUT, hideCookies, hidesCookies, BLANKET_TEXT, isTimeout, REPO_TEXT, loadedHost, offList, outsideClass, route, SIGN_IN_METHODS, startsAction, TEXT, tooLargeAction, withForce } from "./policy.ts";
import { covers, isAnyScope, parseRoots, parseScopes, PUBLIC, SCOPE, type Root, type Roots, type ScopeSet } from "./scopes.ts";
import { addressHostCovers } from "../addresses.ts";
import { ANY_HOST, EXCLUDE } from "../host-class.ts";
import { MergeGuard } from "./merge-guard.ts";
import { hideIn, type SecretWatch, type WatchedTab, type WatchFile } from "./secret-hide.ts";
import { CHROME_COPY, type ChromeDownloads } from "./chrome-downloads.ts";

/** The CDP permission names (as Playwright sends them) that chrome.contentSettings can grant, and their content setting. */
const PERMISSIONS: Record<string, string> = { geolocation: "location", notifications: "notifications", videoCapture: "camera",
  audioCapture: "microphone", clipboardReadWrite: "clipboard", clipboardSanitizedWrite: "clipboard" };
const CONTENT_TYPES = ["location", "notifications", "camera", "microphone", "clipboard", "automaticDownloads"];
/** Targets that the model never reports: so context.serviceWorkers() is empty. */
const HIDDEN_TYPES = new Set(["service_worker", "shared_worker", "browser"]);
/** How long Target.createTarget waits for its tab's tabs.onCreated, which brings the tab's hold (C10 does not order it before the answer). */
const CREATED_WAIT_MS = 2000;
/** Retain at most this many world ids per tab; at the limit every context-bearing call gets a native lookup. */
export const RELAY_WORLD_IDS_MAX = 128;
/** How long a new tab that the relay did not create waits in the model for its bridge.tabScope (C11). */
export const TAB_SCOPE_WAIT_MS = 500;
/** A client's call to Chrome with no answer this long after it came gets one log line (C11, a call that waits long: first value). */
export const RELAY_SLOW_CALL_MS = 30_000;
/** A method of a CDP form, which a log line may name (a client can send any text as a method). */
const CDP_METHOD = /^[A-Za-z]{1,64}\.[A-Za-z]{1,64}$/;
/** The latest removed tabs that the model keeps: a tabs.onCreated can come after its tab's tabs.onRemoved. */
const REMOVED_TABS_MAX = 256;
/** The tries of bridge.info at a link up (review-58 note 7): a failed one (a timeout, say) is tried again, then the relay waits for the next link up. */
export const BRIDGE_INFO_TRIES = 3;
const BRIDGE_INFO_RETRY_MS = 500;
/** C11, type_secret (no guard, no tab): the tries of a watched tab's close, and the wait before each next one. */
export const CLOSE_TRIES = 3;
export const CLOSE_RETRY_MS = 500;
/** C11, type_secret (no guard, no tab): a client call on a session of a watched tab that the model could not close. */
export const UNGUARDED_TEXT = "Not available in the agent browser: this tab has no guard of a value that type_secret typed in it, and the agent browser could not close it. The agent browser refuses each call of this tab.";
/** C11, type_secret: the reads of bridge.tabScopes at a link up while a watch stays, and the wait between them. */
export const MAP_TRIES = 3;
export const MAP_RETRY_MS = 500;
/** chrome.downloads danger values that wait for a person's confirmation (not measured; agent mode never confirms one). */
const SAFE_DANGER = new Set(["safe", "accepted", "allowlistedByPolicy", "deepScannedSafe", "asyncScanning", "asyncLocalPasswordScanning"]);

export const CLOSE = {
  browserClose: [1000, "Browser.close ends this connection; the agent browser keeps running"],
  scopeEnded: [1000, "The agentwatch session ended"],
  linkDown: [1011, "The agent browser's link went down"],
  stopped: [1001, "The agent browser stopped"],
  noList: [1008, "The allowlist has no list for this scope any more"],
  /** With the peer check: the root that admitted the connection is no longer one of its scope's roots (C11). */
  root: [1008, "The session of this scope has a new process: connect again."],
  controlOff: [1008, "The agent browser is off: the operator turned agent control off."],
  unread: [1008, "The agent browser closed this connection: the client did not read its replies."],
} as const;
export const NOT_READY = {
  link: "The agent browser is not ready: its extension is not connected.",
  allowlist: "The agent browser is not ready: its extension has not confirmed the allowlist.",
  old: "The agent browser is not ready: its extension is too old for agent mode.",
  noList: "The agent browser is not ready: the allowlist has no list for this scope.",
  roots: "The agent browser is not ready: the allowlist has session roots, but the relay was started without --peer-check.",
  /** The relay's self-test of its peer reader failed (C11, step 3). */
  cannotRead: "The agent browser is not ready: the relay cannot read the program of a connection.",
};
/** The receiver's answer to an op on a tab that its sweep took out of its scope (C10, the orphan set). */
const NOT_AN_AGENT_TAB = "not an agent tab";
/** C11, one window per page: the refusal of a background tab on the Mac. */
export const NOT_NORMAL_WINDOW = "No background tab: the tab that this connection attached last is not in a normal window of the agent browser (it is a popup, an app or an incognito window), and the relay opens no tab there and no new window.";
/** The receiver's answer to tabs.create and windows.create of a scope with no list (C10); the relay gives it too. */
const NO_LIST_FOR_SCOPE = "no list for this scope";
/** C13's scopes of the triggered jobs, `jobs/<kind>` (src/service/jobs/kinds.ts, jobScope). */
const JOB_SCOPE_PREFIX = "jobs/";
/** C11, the job window: the model's refusals of a triggered job's Target.createTarget. */
export const JOB_WINDOW_TEXT = {
  notIncognito: "the job window is no incognito window with a tab",
  cookies: "the job window did not get the kind's cookies",
  link: "the link changed while the job window opened",
  noPort: "the agent browser has no job window",
  pageScript: "the job page's script did not install",
} as const;
/** C11, the job page's new windows on the Mac: the period of the poll of a job page's queue (first value), and one read's wait. */
export const JOB_POLL_MS = 100, JOB_POLL_WAIT_MS = 2_000;
/** C11, the job page's new windows on the Mac: the live tabs that the queues of one job's pages opened, at most (first value). */
export const JOB_POPUP_TABS = 8;
/** C11, the job page's new windows on the Mac: the event that tells the job's connection of a use that the page script cannot follow. */
export const JOB_POPUP_EVENT = "AgentBrowser.jobPopupNotSupported";
/**
 * C11, the job window: the service's part of a triggered job's window. `sites`: the kind's sites of a job's scope
 * (`jobs/<kind>`), null for any other scope; `cookies`: C4's `job_cookies` on the Chrome's link (its count); `minimized`:
 * the Mac's job window opens with `state` `minimized`.
 */
export type JobWindowPort = { sites(scope: string): readonly string[] | null; cookies(tab: number, domain: string): Promise<number>; minimized: boolean;
  /** On the Mac: the Chrome runs with no window switch, so the job window goes with no `focused` (C11, the job window on the Mac). */
  focusFree?(): boolean;
  /** The job window of the scope opened (its windows.create answered), before its cookies. */
  opened?(scope: string): void };

/** A client connection as the model sees it: the endpoint gives it a WebSocket. */
export type Socket = { send(text: string): void; close(code: number, reason: string): void };

/** C11, the operator's view and input in an agent's tab: a frame of the view, and who gets it (src/service/view.ts). */
export type ViewFrame = { data: string; w: number; h: number };
export type ViewSink = { frame(f: ViewFrame): void; end(reason: "tab_gone" | "link"): void; /** The tab's main frame committed a new document. */ document(): void };
/** The answer of a pick of a tab by its site: the tab, or the count of the tabs that match (0 or 2 and more). */
export type ViewPick = { id: number; tab: string } | { matches: number };
export const VIEW_REFUSED = "Not available in the agent browser: the operator's view of this tab runs (the captcha click).";
export const VIEW_SCREENCAST = Object.freeze({ format: "jpeg", quality: 60, maxWidth: 1280, maxHeight: 1280, everyNthFrame: 1 });
const VIEW_METHODS: ReadonlySet<string> = new Set(["Page.startScreencast", "Page.stopScreencast", "Page.screencastFrameAck"]);

/**
 * A job window on the Mac (C11, the job page's new windows on the Mac), from its open to the job's end: its window id,
 * the live tabs that its pages' queues opened and those in tabs.create, and `over`: the job's end was asked, so no more
 * tab opens.
 */
type JobWindow = { id: number; tabs: Set<number>; pending: number; over: boolean };
/** `download`: the tab is for a link with download, so the job's hold takes its main response whatever its type (C13). */
type JobPlaceholder = { scope: string; tab: Tab | null; creating: Promise<Tab | null> | null; closed: boolean; download?: boolean };
/**
 * `lapsed`: a detach dropped the page's script in Chrome, so it goes in again before the next read. `queue`: the token of
 * the queue that the last read gave. `failing`: the last read failed and logged its line.
 */
type JobPoll = { tab: Tab; child: string | undefined; busy: boolean; lapsed: boolean; queue: string | null; failing: boolean };

type Tab = {
  id: number; targetId: string | null; scope: string | null; opener: number | null; owner: Conn | null;
  sessions: Set<string>; attached: boolean; attaching: Promise<void> | null; held: boolean; claimed: boolean; autoPending: Promise<string | null> | null;
  /** The client's URL of a tab that Target.createTarget opened at about:blank, until the model navigates it. */
  navigateTo: string | null;
  /** The referrer of that navigation: the opener page of a job's background tab (C11, the job page's new windows on the Mac). */
  referrer?: string | null;
  /** Its tabs.onCreated came (with attached and held). */
  seen: boolean;
  /** While an input of the tab waits for its activation: the tab's later calls go to Chrome behind it, in order. */
  gate: Promise<void> | null;
  /** It came from the receiver's map at the link up (bridge.tabScopes, step 2): step 3 gives it its target id, or drops it. */
  fromMap: boolean;
  /** A new tab whose bridge.tabScope did not come in TAB_SCOPE_WAIT_MS: released and detached; a later one still puts it in its scope. */
  late: boolean;
  urlShown: boolean;
  // ---- the pointer (ab-v16.71; the agent pointer design, section 3)
  /** Its window, when an event or a read named it. */
  windowId: number | null;
  /** It holds a CDP button: from a mousePressed until Chrome answered its mouseReleased. */
  pressed: boolean;
  /** The waits for the end of the hold. */
  released: (() => void)[];
  /** Its pointer input that went to Chrome and has no answer yet. */
  pointerSent: Set<Promise<unknown>>;
  /** A catch-up that runs in the page. */
  catchUp: Promise<void> | null;
  /** Its catch-up moves without an answer (at most CATCH_UP_MAX_UNANSWERED, per tab). */
  unanswered: number;
  /** Its calls that wait in the activation chain (or run there). */
  chainSteps: number;
  /** A bounded union across documents and renderers. Never evict an id while the tab lives (ab-v16.84). */
  worldIds: Set<number>;
  /** The world's ids for event filtering in the current document; distinct from the retained refusal candidates. */
  worldEvents: Set<number>;
  /** A geometry read of the relay is in flight. */
  geoReading: boolean;
  /**
   * The last usable geometry of the relay's own reads (the lead's decision on point 1 of PR #68): a front page that is no
   * bridge tab (agent-browser's CLI ends its connection after each command) has no read, and its path uses this. It goes
   * at every window event that the relay sees: Browser.setWindowBounds, a viewport override, Page.frameResized.
   */
  geo: Geo | null;
  /** The drop events of the kept geometry so far: a read that started before one keeps and drops nothing. */
  geoDrops: number;
  /**
   * A client's device-metrics override is in force: from Emulation.setDeviceMetricsOverride or
   * Page.setDeviceMetricsOverride until Emulation.clearDeviceMetricsOverride or Page.clearDeviceMetricsOverride.
   */
  metrics: boolean;
};
/** A page's last point: client CSS px, and whether an X record of an activation step set it (the catch-up's condition). */
type LastPoint = { x: number; y: number; x11: boolean };
type StepKind = "input" | "bringToFront" | "activateTarget";
/** How step 5 ended: a path played (ok), at was T already, someone else moved the pointer, a failed path (the place unknown), a refusal, or no path. */
type Outcome = { kind: "ok"; end: Pt; points: number } | { kind: "atIsT"; T: Pt } | { kind: "moved"; end: Pt; points: number }
  | { kind: "failed"; text: string; points: number } | { kind: "refused"; text: string } | { kind: "none" };
/** Step 4's plan: the geometries, and the move, at equal to T, or why no path. */
type Plan = { gF: Geo | null; gT: Geo | null; move?: Move; Td?: Pt; atIsT?: boolean; why?: string };
const TIMEOUT = Symbol("timeout");
/** The input methods whose point is the page's last point (C11), and the touch input that makes it unknown. */
const POINTER_INPUT = new Set(["Input.dispatchMouseEvent", "Input.dispatchDragEvent"]);
const TOUCH_INPUT = new Set(["Input.dispatchTouchEvent", "Input.emulateTouchFromMouseEvent", "Input.synthesizeTapGesture"]);
/** A client's calls on a page's own session that change its viewport: the page's cached geometry goes. */
const VIEWPORT_CALLS = new Set(["Emulation.setDeviceMetricsOverride", "Emulation.clearDeviceMetricsOverride", "Emulation.setVisibleSize", "Emulation.setPageScaleFactor",
  "Emulation.setScrollbarsHidden", "Page.setDeviceMetricsOverride", "Page.clearDeviceMetricsOverride"]);
/** How long `no display` turns the paths off (C11). */
const NO_DISPLAY_OFF_MS = 60_000;
/** A relay log line of the pointer names each text at most once in this time (C10's log rule). */
const NOTICE_MS = 5 * 60_000;
/** The texts of a failed path: the place is unknown, and both pages saw a part of it (finding F: every not now). */
const FAILED_PATH = new Set(["no display", "not now", "disconnected", RELAY_TIMER]);
type Session = { tabId: number; parent?: string; auto: boolean };
/**
 * `url`: CDP's URL of the download (after every redirect). `item`: the chrome.downloads item that onDownloadItem tied to it.
 * `began`: when the model got Page.downloadWillBegin (Date.now()). `shared`: a download of another scope had the same URL
 * while this one ran, so their items may be swapped (onDownloadItem). `tab`: the tab whose debugger gives the download's
 * events. `ending`: Chrome reported it complete, and finish ends it (no own end of the model; board ab-v16.94.38).
 * `byItem`: its tab's events stopped while its remote connection stays, so Chrome's item ends it (endTabDownloads).
 * `itemEnd`: Chrome reported the tied item ended (downloads.onChanged). `bound`: boundEnd runs; `timer`: its time bound.
 */
type Download = { conn: Conn; tab: number; url: string; name: string; item?: number; began: number; shared?: boolean; ending?: boolean;
  byItem?: boolean; itemEnd?: "complete" | "interrupted"; bound?: boolean; timer?: NodeJS.Timeout };
/** The fields of a chrome.downloads item (C10's DownloadItem, as the receiver gives it) that the removal reads. */
type ChromeItem = { id?: unknown; url?: unknown; finalUrl?: unknown; startTime?: unknown; filename: unknown; incognito?: unknown };
/**
 * How long before the model got Page.downloadWillBegin Chrome's item of that download may have started (first value):
 * Chrome makes the item before it sends the event, and the event comes through the receiver. An item that started
 * earlier is not the download's own, so the model removes no Chrome copy for it (board ab-v16.94.7.8).
 */
export const DOWNLOAD_ITEM_SLACK_MS = 10_000;
/**
 * How long after the model got Page.downloadWillBegin Chrome's item of that download may have started: Chrome makes the
 * item before it sends the event (measured: within milliseconds), so an item that started later is a later download's;
 * the 2 s cover a small step of the clock (board ab-v16.94.37).
 */
export const DOWNLOAD_ITEM_LATE_MS = 2_000;
export const BY_ITEM_POLL_MS = 200;
/** C11's download wait of a kept download (a remote admission's download after its tab's events stopped), first value. */
export const KEPT_DOWNLOAD_MS = 5_000;
/**
 * C11's bounds of a remote admission's download, first values: from its Page.downloadWillBegin, and in its received bytes.
 * A 4 GiB file at 20 Mbit/s takes about 29 min, so a normal Playwright download meets neither.
 */
export const REMOTE_DOWNLOAD_MAX_MS = 30 * 60_000;
export const REMOTE_DOWNLOAD_MAX_BYTES = 4 * 1024 ** 3;
/** Why a cancel of the model cancels no item of Chrome (board ab-v16.94.38; its log line, ownEnd). */
const NO_CANCEL = { otherItem: "another item of its URL", noList: "the search gave no list", searchFailed: "a search failed", noOwnItem: "no item of its own",
  noTiedItem: "no tied item" } as const;
/** A time field of a chrome.downloads item (ISO 8601) in ms, else NaN. */
const itemTime = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
/** The URL of a chrome.downloads item that a download's tie compares (onDownloadItem): its `finalUrl`, else its `url`. */
const itemFinalUrl = (i: any) => (typeof i.finalUrl === "string" ? i.finalUrl : i.url);

export class Conn {
  readonly id: number;
  readonly scope: string;
  readonly socket: Socket;
  /** With the peer check: the root (pid, start) that admitted the connection, by the walk or by its cgroup; else null. */
  readonly root: Root | null;
  readonly sessions = new Map<string, Session>();
  readonly browserSessions = new Set<string>();
  autoAttach = false;
  waitOnStart = false;
  autoParent: string | undefined;
  discover = false;
  download: { behavior: string; path?: string; events: boolean } | null = null;
  grants: { type: string; pattern: string }[] = [];
  /**
   * How the connection was admitted (C11, the sign-in act's check 1): the endpoint says local for the agent door's walk and
   * for an MCP ticket of a local admission. With no word it is remote, so a new path into the model fails closed (review-124 N1).
   */
  readonly admission: "local" | "remote";
  constructor(id: number, scope: string, socket: Socket, root: Root | null = null, admission: "local" | "remote" = "remote") {
    this.id = id; this.scope = scope; this.socket = socket; this.root = root; this.admission = admission;
  }
  /** The model's hiding of typed values (C11, type_secret): each message to the client passes it. */
  hide: ((msg: object) => object) | null = null;
  send(msg: object): void { this.socket.send(JSON.stringify(this.hide ? this.hide(msg) : msg)); }
  event(sessionId: string | undefined, method: string, params: object): void { this.send(sessionId ? { method, params, sessionId } : { method, params }); }
}

type Handler = (c: Conn, p: any, sessionId: string | undefined, tab: Tab | undefined) => Promise<object>;
/** The sign-in act of the service (src/service/signins/act.ts): AgentBrowser.signIn and AgentBrowser.signIns (C11). */
export type SignInHost = {
  signIn(c: { scope: string; admission: "local" | "remote" }, params: Record<string, unknown>): Promise<object>;
  signIns(c: { scope: string; admission: "local" | "remote" }): object;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newSessionId = () => randomBytes(16).toString("hex").toUpperCase();

export class Model {
  private readonly bridge: Bridge;
  private readonly log: (line: string) => void;
  private readonly tabs = new Map<number, Tab>();
  /** Chrome's child sessions (frames and workers of a tab) -> the tab. */
  private readonly children = new Map<string, number>();
  /** The child sessions of targets that the model never reports (service workers) -> the tab: their events go to nobody. */
  private readonly hidden = new Map<string, number>();
  private readonly conns = new Set<Conn>();
  private readonly downloads = new Map<string, Download>();
  /** Target.createTarget calls in flight: a new tab waits for them, so that only its creator takes a tab that it opened. */
  private readonly creating = new Set<Promise<unknown>>();
  private readonly seenWaiters = new Map<number, () => void>();
  /** The bridge.tabScope of a tab that the model does not know yet: it comes before the tab's tabs.onCreated or tabs.onReplaced. */
  private readonly keptScopes = new Map<number, string>();
  /** A new tab that waits for its bridge.tabScope (TAB_SCOPE_WAIT_MS), by tab. */
  private readonly scopeWaiters = new Map<number, (scope: string | null) => void>();
  /**
   * C10, "The hold of a new tab": the tabs.onCreated of a tab that closed during the receiver's eager attach can come
   * after the tab's tabs.onRemoved. Chrome gives no tab id twice in a run.
   */
  private readonly removedTabs = new Set<number>();
  private nextConn = 1;
  private link = 0; // the generation of the link: an answer from before a link change changes nothing
  private linkUp = false;
  private info: { bridge: number; userAgent?: string; fullVersion?: string; version?: string } | null = null;
  private tooOld = false;
  /** The last allowlist line since the link came up: the lists of the set_scopes that the receiver confirmed. */
  private allowlist: ScopeSet | null = null;
  /** The last line since the link came up whose `scopes` and `lists` are objects: the reference for a tab that joins a scope from a bridge answer. */
  private lastApplied: ScopeSet | null = null;
  /**
   * The last allowlist line had a `roots` field, and this relay runs without the peer check (C11, the scope's session):
   * it applies no list of that line, as if no line had come, and answers each upgrade with the roots 503, until a line
   * without `roots` comes. So a daemon and a relay that disagree fail closed. The peer check is board ab-v16.51.
   */
  private rootsLine = false;
  /**
   * The relay runs with --peer-check (C11, the scope's session): a line's `roots` apply (parseRoots), a scope that the
   * line does not name has no list whatever `default` says, and at each line a connection whose root left its scope's
   * roots closes (1008). `onRoots` gives the peer check each line's roots (the defensive root rules read them then).
   */
  readonly peerCheck: boolean;
  /**
   * The model inside the service with the MCP's tickets (stage 5 T2, board ab-v16.94.7.3): a remote scope,
   * `<box>/<session>`, is a scope of its line, of the receiver's tab map and of end_scope; its only connection is the
   * MCP's own (C11). Without it (agentwatch's relay) a remote scope applies as absent, as before.
   */
  private readonly remoteScopes: boolean;
  /**
   * The model of the service's blanket Chrome (board ab-4wh.3): a scope that its line gives "*" (the parse's PUBLIC, in a
   * blanket-shaped line only) gets every host of the public host class minus the line's `exclude` (entriesOf). The main
   * model never has it, so a "*" there gives no host.
   */
  readonly blanket: boolean;
  /**
   * The model of a repo profile's Chrome (C11, the repo profiles): its line's repo shape gives each local scope "*", with
   * the blanket model's class and the repo text of layer 1; every other rule of a scope stays.
   */
  readonly profile: boolean;
  /** A travel's model (C11, the travel): its line's repo shape gives each remote scope "*" (parseScopes `travel`); no other model does. */
  private readonly travel: boolean;
  /** The service's models: a line's `addresses` apply (parseScopes `addresses`); agentwatch's relay ignores the key. */
  private readonly addresses: boolean;
  /** The `exclude` of the last line (the box's own names), for the "*" scopes of the blanket and profile models. */
  private classExclude: string[] = [];
  /** The blanket model's address rule with DNS (the constructor's `addressCheck`), or null. */
  private readonly addressCheck: ((host: string) => Promise<string | null>) | null;
  private readonly onRoots: ((roots: Roots) => void) | undefined;
  /** The roots of the last allowlist line that apply, by scope (with the peer check). */
  private roots: Roots = new Map();
  /**
   * The scopes of an end_scope that no later line named again (the lead's decision for PR #58; the C11 sentence comes
   * with board ab-v16.55): their new connections get the no-list 503, also over a link change. So no process of an
   * ended session connects again in the moment before the daemon's next line drops its scope, also with a default
   * list. A later session of the same name comes only after a line that names its scope (C4, rule 2).
   */
  private readonly ended = new Set<string>();
  private cleared = false;
  private settings: Promise<unknown> = Promise.resolve();
  /** How long a finished download may take to show up complete in chrome.downloads. */
  private readonly downloadWaitMs: number;
  private readonly slowCallMs: number;
  private readonly keptDownloadMs: number;
  private readonly remoteDownloadMaxMs: number;
  private readonly remoteDownloadMaxBytes: number;
  /**
   * One window per page, on Linux only (the anti-detect design, docs/research/2026-11-05-anti-detect-drive.md, "The
   * answer" steps 1, 2 and 5): every Target.createTarget opens a window that does not take the focus, the model
   * answers a client's focus emulation itself, and before an input that starts an action the page's window comes
   * forward. On the Mac pages stay tabs, as before (board task ab-v16.27 measures the Mac first).
   */
  readonly windowPerPage: boolean;
  /**
   * On the Mac (the default there): a Target.createTarget that names no window, while Chrome has no normal window of the
   * default context (a start with `--no-startup-window`, or the operator closed the last one), opens its tab through
   * windows.create with `focused` false. Chrome 158's tabs.create fails with no current window ("No current window";
   * chrome-extension's C6, step 2), and with only an incognito window open it opens the tab there.
   */
  readonly unfocusedFirstWindow: boolean;
  /** The activations of every tab, in order: each one and its input reach the bridge before the next activation reads a window. */
  private activations: Promise<void> = Promise.resolve();
  // ---- the pointer (ab-v16.71)
  /** The paths: on (the probe answered), off (an older daemon, a wrong display; no display for 60 s), or unknown. */
  private paths: "on" | "off" | "unknown" = "unknown";
  private offUntil = 0;
  private probing: Promise<void> | null = null;
  /** The X pointer's place, from the daemon's last answer (null: unknown), the display's size and the live view's `views`. */
  private at: Pt | null = null;
  private display: { width: number; height: number } | null = null;
  private views = 0;
  /** The front page: the page under the pointer (null: unknown), and its window. */
  private front: Tab | null = null;
  private frontWindow: number | null = null;
  /** Each page's last point, by target id: kept over a link change for the targets that step 3 lists again. */
  private readonly points = new Map<string, LastPoint>();
  /**
   * Each page's cover mark, by target id, as its point (review-83 note 4): another page came on top of it, so its next
   * pointer event needs the same catch-up as an X record. The value is the cover's number (coverCount). A client's
   * pointer event takes the number that it finds when it leaves the tab's gate (the catch-up's decision), and consumes
   * that mark only when it goes to Chrome for a tab that the model still has (review-163 N1): a cover during a catch-up
   * gives a new number, so it stays for the client's next event (review-83 note 3). With the stage on, no catch-up of
   * the relay reads it: the stage's paths start at the page's last point (C11).
   */
  private readonly coverMarks = new Map<string, number>();
  private coverCount = 0;
  /** When a log line of the pointer last named each text (C10's log rule: each text at most once in 5 minutes). */
  private readonly notices = new Map<string, number>();
  /** The catch-ups that stopped at CATCH_UP_MAX_UNANSWERED (review-63e note D: counted and logged). */
  private catchUpStops = 0;
  /** The name of the relay's isolated world: no page script sees it. */
  private readonly worldName = `agentwatch-relay-${randomBytes(4).toString("hex")}`;
  /** A log line for each step and catch-up (times and counts, never a point): AGENT_BROWSER_POINTER_LOG=1 (the live check). */
  private readonly pointerLog: boolean;
  private readonly random: () => number;
  /** The display's one pointer moves as one person (src/human/person.ts): the activation's paths and the catch-ups. */
  private readonly person: Person;
  /**
   * The input stage (stage.ts; C11 "The input stage"), behind its build switch (on since board ab-t30.24): null only while
   * a test turns it off (the option `stage: false`), and then every input call goes as the rest of C11 says, as before the stage.
   */
  private readonly stage: Stage | null;
  private readonly stagePages = new Map<number, StagePage>();
  /** Each scope's person for the stage, from a seed that the relay keeps for the scope's life (C11: one person for each scope). */
  private readonly scopePersons = new Map<string, Person>();
  /** One activation at a time, also between the stage's activations (inside the tab's gate) and the activation chain's steps. */
  private activating: Promise<void> = Promise.resolve();
  /**
   * The press and hold (C11, browser_press_hold; board ab-t30.34): for each scope whose hold waits for its hover, the tabs
   * whose hover's hit-target setup came while that hover ran (pressHold).
   */
  private readonly holdWatches = new Map<string, Set<number>>();
  /** The scopes whose press and hold runs (from its call to its answer): one at a time for each scope. */
  private readonly holdBusy = new Set<string>();
  /** type_secret (C11): for each scope whose call waits for its click, the tabs where a client's press of the scope went. */
  private readonly pressWatches = new Map<string, Set<number>>();
  /** type_secret (C11): from the watch until the tab ends, or until the link up's watches drop it. */
  private readonly secrets = new Map<number, SecretWatch[]>();
  /**
   * The same lifetime as `secrets`; a null target: not read yet; `link`: the link generation of the tab that the watch
   * names; `restart`: an entry of the file of an earlier run, whose watch has no value.
   */
  private readonly secretTabs = new Map<number, { target: string | null; scope: string | null; link: number; at: string; restart: boolean }>();
  private readonly watchFile: WatchFile | null;
  private watchFileTaken = false;
  /** The list that the file holds now, as JSON. */
  private watchFileText = "[]";
  /** The entry of each tab whose watch runs, from its first write until the watch's answer. */
  private readonly watchPending = new Set<WatchedTab>();
  /** From a watched tab's drop from the model until its debugger.onDetach, its tabs.onRemoved or a link change. */
  private readonly closing = new Set<number>();
  /** From a watched tab's tabs.remove until its failure, the tab's tabs.onRemoved or a link change. */
  private readonly closeSent = new Set<number>();
  /** From a watched tab's first failed close until its tabs.onRemoved or a link change. */
  private readonly closeFails = new Map<number, number>();
  /** From a failed close until its next try, the tab's tabs.onRemoved or a link change. */
  private readonly closeRetries = new Map<number, ReturnType<typeof setTimeout>>();
  /** From the last failed close try, or a link up that cannot decide, until the tab's tabs.onRemoved or a link change. */
  private readonly unguarded = new Set<number>();
  /** Tab id to target id: from the link losses until the next link up's watches. */
  private readonly targetsBefore = new Map<number, string>();
  /** Tab id to target id as debugger.getTargets listed them: from a link up until the next link change; null when it failed. */
  private listedTargets: Map<number, string> | null = null;
  /** The target id of each child session of a tab (an out-of-process frame's target id is its frame's id). */
  private readonly childTargets = new Map<string, string>();
  // ---- the sign-in act (C11; board ab-v16.97.4)
  /** The service's sign-in act, or null (the relay: it refuses both methods as calls outside its set). */
  private signInHost: SignInHost | null = null;
  /**
   * The hidden tabs (C10's list N4; C11, the sign-in act): every incognito tab (the act's tabs and the operator's private
   * tabs) and each tab that the act marks. No event or read of one reaches a client; the act's listeners get their events.
   */
  private readonly hiddenTabs = new Set<number>();
  /** The downloads of incognito tabs (by item id): no client hears of them. */
  private readonly hiddenDownloads = new Set<number>();
  /**
   * C11, the job window: the job tabs (the tab of a job window, and each popup of a job tab), agent tabs of the job's
   * scope in a private window: never hidden. While one is open, the incognito downloads are the job's.
   */
  private readonly jobTabs = new Set<number>();
  /** C11, a job tab on the Mac: the tabs that logged their first mouse input around the stage. */
  private readonly plainJobTabs = new WeakSet<Tab>();
  /** The job windows whose windows.create runs: an incognito tab with no opener that comes then is the job's tab. */
  private jobOpening = 0;
  private jobPort: JobWindowPort | null = null;
  /** C11, the job page's new windows on the Mac: each job scope's window, the job's binding and script, and their state. */
  private readonly jobWindows = new Map<string, JobWindow>();
  private jobKey: string | null = null;
  private jobScript = "";
  private readonly jobPageInstalls = new Map<string, { scope: string; p: Promise<boolean> }>();
  /** The job pages whose queue the relay polls: `${tabId}:${child}` -> the page, one read in flight each. */
  private readonly jobPolls = new Map<string, JobPoll>();
  /** `${tabId}:${queue token}` -> the number of the last entry that the relay received from that queue, of the job's scope. */
  private readonly jobQueues = new Map<string, { scope: string; n: number }>();
  private jobPollTimer: NodeJS.Timeout | null = null;
  private readonly jobPlaceholders = new Map<string, JobPlaceholder>();
  private readonly frameSessions = new Set<string>();
  /** C11, the switches on the Mac: the place and size of an agent's window, while the Chrome runs with no window switch. */
  private windowBounds: () => { width: number; height: number } | null = () => null;
  /** The private windows (act, fetch, job) that opened on this model: each open ended a job window that was left (C10). */
  private privateOpened = 0;
  /**
   * The items of the downloads that left the model, with their scope, for DOWNLOAD_ITEM_SLACK_MS after that and while
   * a download runs that began at most that long after it (endDownload): an item that another download held, also after
   * its end.
   */
  private readonly endedItems = new Map<number, { scope: string; at: number }>();
  /**
   * Board ab-v16.94.38 fix round (review-211 B1): the tied items of the downloads that the model ended on its own (ownEnd,
   * and the connection's end), with the download: Chrome may still run such an item, so a danger mark of it, and a check
   * of cancelTied that runs at that end, still cancel it when it passes foreignItem. An entry goes when Chrome reports the
   * item ended (complete or interrupted, also canceled), at its cancel, after endedTiesMs, and the oldest above
   * endedTiesMax.
   */
  private readonly endedTies = new Map<number, { guid: string; d: Download; at: number }>();
  private readonly endedTiesMax = 100;
  private readonly endedTiesMs = 60 * 60_000;
  private readonly actListeners = new Set<(ev: Record<string, any>) => void>();
  /** The tabs with a running view of the operator (C11, the captcha click), each with its sink. */
  private readonly tabViews = new Map<number, ViewSink>();
  /** Tabs whose view ended and whose Chrome stop has no answer yet: their frames go to no client. */
  private readonly viewStopping = new Set<number>();
  /** Tabs that a view attached (no client held them): the view's end detaches them again when no client holds them. */
  private readonly viewAttached = new Set<number>();
  private readonly committedListeners = new Set<(url: string) => void>();
  /**
   * The merge guard (board ab-v16.99; C11, the merge guard; merge-guard.ts): its Fetch in each tab that a client holds, the
   * verdicts of GitHub's PRs, and the receiver's floor (bridge.mergeGuard). GitHub's hosts always; `mergeGuardHosts` adds the
   * service's --test stand-in host.
   */
  readonly guard: MergeGuard;

  constructor(bridge: Bridge, log: (line: string) => void, opts: { downloadWaitMs?: number; keptDownloadMs?: number; remoteDownloadMaxMs?: number; remoteDownloadMaxBytes?: number; windowPerPage?: boolean; peerCheck?: boolean; remoteScopes?: boolean; blanket?: boolean; profile?: boolean; onRoots?: (roots: Roots) => void;
    unfocusedFirstWindow?: boolean;
    /** The model of a travel's Chrome (a profile model whose key is a travel's). */
    travel?: boolean;
    /** The model inside the service: its lines may carry C4's `addresses` (scopes.ts, parseScopes). */
    addresses?: boolean;
    /** The input lock of another model on the same display (board ab-4wh: the blanket Chrome's model takes the main model's). */
    inputLock?: InputLock | null;
    /**
     * The blanket model's address rule (board ab-4wh.3; PageFetch's rule with DNS, src/service/fetch/address.ts): null when
     * every address of the host passes, else why not. Each client call that loads a URL checks its host before the bridge.
     */
    addressCheck?: (host: string) => Promise<string | null>;
    pointerLog?: boolean; random?: () => number; stage?: boolean; stageClock?: StageClock; clipboard?: StageClipboard | null; files?: StageFiles | null; mergeGuardHosts?: readonly string[];
    watchFile?: WatchFile | null;
    /** Tests only: RELAY_SLOW_CALL_MS. */
    slowCallMs?: number } = {}) {
    this.bridge = bridge; this.log = log; this.downloadWaitMs = opts.downloadWaitMs ?? 5000;
    this.slowCallMs = opts.slowCallMs ?? RELAY_SLOW_CALL_MS;
    this.keptDownloadMs = opts.keptDownloadMs ?? KEPT_DOWNLOAD_MS;
    this.remoteDownloadMaxMs = opts.remoteDownloadMaxMs ?? REMOTE_DOWNLOAD_MAX_MS;
    this.remoteDownloadMaxBytes = opts.remoteDownloadMaxBytes ?? REMOTE_DOWNLOAD_MAX_BYTES;
    this.watchFile = opts.watchFile ?? null;
    this.guard = new MergeGuard({ hosts: opts.mergeGuardHosts, log, send: (target, method, params) => this.bridge.call("debugger.sendCommand", [target, method, params]),
      op: (args) => this.bridge.call("bridge.mergeGuard", args) });
    this.windowPerPage = opts.windowPerPage ?? process.platform === "linux";
    this.unfocusedFirstWindow = !this.windowPerPage && (opts.unfocusedFirstWindow ?? process.platform === "darwin");
    this.peerCheck = opts.peerCheck ?? false;
    this.remoteScopes = opts.remoteScopes ?? false;
    this.blanket = opts.blanket ?? false;
    this.profile = opts.profile ?? false;
    this.travel = opts.travel ?? false;
    this.addresses = opts.addresses ?? false;
    this.addressCheck = opts.addressCheck ?? null;
    this.onRoots = opts.onRoots;
    this.pointerLog = opts.pointerLog ?? process.env.AGENT_BROWSER_POINTER_LOG === "1";
    this.random = opts.random ?? Math.random;
    this.person = drawPerson(paramsFor("linux"), this.random);
    this.stage = stageOn(opts.stage) ? new Stage({ log, random: this.random, platform: process.platform === "darwin" ? "mac" : "linux", trace: this.pointerLog, ...(opts.stageClock ? { clock: opts.stageClock } : {}), clipboard: opts.clipboard ?? null,
      ...(opts.inputLock ? { lock: opts.inputLock } : {}) }) : null;
    if (this.stage) log("relay: the input stage is on (the build switch)");
    if (this.stage && opts.files) this.stage.files = opts.files;
  }

  /** A scope of this model: a local scope, and with `remoteScopes` also a remote scope (C11). */
  private isScope(v: unknown): v is string { return this.remoteScopes ? isAnyScope(v) : typeof v === "string" && SCOPE.test(v); }

  /** The input stage is on (its build switch). */
  get stageOn(): boolean { return this.stage !== null; }
  /**
   * The press and hold of the service's own tool browser_press_hold (C11; board ab-t30.34). `hover` runs the MCP's own
   * browser_hover of the element (the transport sends it to the MCP session's worker): its Playwright puts the pointer on
   * the element through the input stage, also in a cross-origin frame (the frame mapping), and the stage ends the hover's
   * path at a spread point of the target. The tab is the one tab of the scope whose hover's setup came while `hover` ran;
   * the stage then holds in that tab's gate (Stage.hold). One hold of a scope at a time. Its answer: the hold's outcome, or
   * why there was no press.
   */
  async pressHold(scope: string, o: { maxMs: number }, hover: () => Promise<{ ok: true } | { ok: false; why: string }>): Promise<HoldResult> {
    const stage = this.stage;
    if (!stage) return { ok: false, why: "the agent browser's input stage is off." };
    if (this.holdBusy.has(scope)) return { ok: false, why: "another press and hold of this session runs; wait for its answer." };
    this.holdBusy.add(scope);
    try {
      const watch = new Set<number>();
      this.holdWatches.set(scope, watch);
      let h: { ok: true } | { ok: false; why: string };
      try { h = await hover(); } finally { this.holdWatches.delete(scope); }
      if (!h.ok) return { ok: false, why: h.why };
      const tabs = [...watch].map((id) => this.tabs.get(id)).filter((t): t is Tab => t !== undefined && t.scope === scope);
      if (tabs.length !== 1) return { ok: false, why: tabs.length ? "another input of this session moved the pointer on another tab at the same time; try again." : "the pointer did not reach the element (the hover ran no hit-target check)." };
      return await stage.hold(this.stagePage(tabs[0]), o);
    } finally { this.holdBusy.delete(scope); }
  }
  /** What the stage keeps of a tab (the tests). */
  stageState(tabId: number) { return this.stage?.state(tabId) ?? null; }
  /** The stage's counts (the harness and the live rows). */
  stageCounts(): Record<string, number> { return { ...(this.stage?.counts ?? {}) }; }
  /** The clipboard of the service's own display for the stage's paste (C11, the paste; board ab-t30.19): the service sets it. */
  setClipboard(c: StageClipboard | null): void { if (this.stage) this.stage.clipboard = c; }
  /** The scopes' folders of the stage's files (C11, files; board ab-t30.12.2): the service sets them. */
  setFiles(f: StageFiles | null): void { if (this.stage) this.stage.files = f; }
  /** The service's state folder (C11, files; board ab-t30.27): a client's file path in it, or of a folder that holds it, is refused, but in the MCP folder of the tab's scope. The relay of the old path knows none. */
  private stateFolder: { coversAny(paths: readonly string[], scope: string | null): boolean } | null = null;
  setStateFolder(f: { coversAny(paths: readonly string[], scope: string | null): boolean } | null): void { this.stateFolder = f; }
  /**
   * The agent profile's downloads folder (C11, the remote scope's folder; board ab-v16.94.7.8): with it the model removes
   * Chrome's own copy of each download of a connection of a remote admission, through its guard (chrome-downloads.ts).
   * The service sets it; the relay of the old path knows none and removes nothing.
   */
  private chromeDownloads: ChromeDownloads | null = null;
  setChromeDownloads(d: ChromeDownloads | null): void { this.chromeDownloads = d; }
  /** The stage's clipboard (the tests). */
  get stageClipboard(): StageClipboard | null { return this.stage?.clipboard ?? null; }
  /**
   * Whether an open connection holds a grant of the clipboard, or a change of the clipboard's setting is under way (C11,
   * the paste; review-126 note 2): a content setting acts on the whole profile, so the stage pastes nothing from a
   * grant's request until a reset or a connection's close has cleared the setting.
   */
  clipboardGranted(): boolean {
    if (this.clipboardBusy > 0) return true;
    for (const c of this.conns) if (c.grants.some((g) => g.type === "clipboard")) return true;
    return false;
  }
  /** The changes of the clipboard's content setting that are under way: a grant from its request, a clear until it is done. */
  private clipboardBusy = 0;
  /** A change of the clipboard's setting: the stage pastes nothing until it is done (whatever its end). */
  private clipboardChange<T>(types: Iterable<string>, run: () => Promise<T>): Promise<T> {
    if (![...types].includes("clipboard")) return run();
    this.clipboardBusy++;
    let p: Promise<T>;
    try { p = run(); } catch (e) { this.clipboardBusy--; throw e; }
    return p.finally(() => { this.clipboardBusy--; });
  }

  /** The client connections that are open now (the service's Chrome move waits while a client holds one). */
  get connectionCount(): number { return this.conns.size; }

  closeOtherScopes(holder: string, [code, reason]: readonly [number, string]): number {
    let n = 0;
    for (const c of [...this.conns]) {
      if (c.scope === holder) continue;
      c.socket.close(code, reason);
      void this.close(c);
      n++;
    }
    return n;
  }

  /** What the relay keeps of the pointer (for the tests and the live check; no client sees it). */
  pointerState() {
    return { paths: this.paths, offFor60s: this.paths === "off" && this.offUntil > 0, at: this.at, display: this.display, views: this.views,
      front: this.front?.id ?? null, points: Object.fromEntries(this.points), pressed: [...this.tabs.values()].filter((t) => t.pressed).map((t) => t.id),
      covers: [...this.coverMarks.keys()], catchUpStops: this.catchUpStops, releaseWaits: [...this.tabs.values()].reduce((n, t) => n + t.released.length, 0),
      kept: Object.fromEntries([...this.tabs.values()].filter((t) => t.geo).map((t) => [t.id, t.geo!])) as Record<number, Geo> };
  }

  /** Why a new connection is refused (C11's 503 texts), or null when the endpoint is ready. */
  notReady(): string | null {
    if (!this.linkUp) return NOT_READY.link;
    if (this.tooOld) return NOT_READY.old;
    if (!this.allowlist && !this.rootsLine) return NOT_READY.allowlist;
    if (!this.info) return NOT_READY.link;
    return this.rootsLine ? NOT_READY.roots : null;
  }

  /** Why a connection of `scope` is refused (C11, the order of the checks without the peer check), or null to admit it. */
  refuse(scope: string): string | null {
    // A scope whose list is empty is admitted: it can open about:blank only.
    return this.notReady() ?? (this.noList(scope) ? NOT_READY.noList : null);
  }

  /** With the peer check, step 5: the last allowlist line names the scope (in `scopes`, also with null). */
  named(scope: string): boolean {
    return this.allowlist?.scopes.has(scope) ?? false;
  }

  /**
   * The scope has no list (the no-list 503; with the peer check, step 7): the last line gives it none, or an end_scope
   * ended it and no later line named it again. With the peer check an ended scope that the line still names counts as
   * a named scope with no list, so the session check (step 6) comes first.
   */
  noList(scope: string): boolean {
    return this.ended.has(scope) || this.allowlist?.listOf(scope) == null;
  }

  /**
   * A tab must not join `scope` (review-58 B1): the scope is ended, or the last applied line gives it no list. A bridge
   * answer and a line can come in one read of the relay's standard input; then the line applies before the code
   * after the answer's await runs, so the code checks again before it gives a tab the scope of that answer.
   */
  private noListFor(scope: string): boolean {
    return this.ended.has(scope) || (this.lastApplied !== null && this.lastApplied.listOf(scope) === null);
  }

  /**
   * The MCP path's step 8 (C11, from stage 1d): the number of sites of `scope`'s list, its hosts and its addresses (C12,
   * the start needs a site), or null when the last line does not name the scope or gives it no list (the no-list 503 of
   * steps 5 and 7 before the upgrade).
   */
  sitesOf(scope: string): number | null {
    if (!this.named(scope) || this.noList(scope)) return null;
    const entries = this.entriesOf(scope);
    return entries === null ? null : entries.length + this.addressesOf(scope).length;
  }

  /** The entries of a scope's list in the last allowlist line, or null for a scope with no list. */
  private entriesOf(scope: string): readonly string[] | null {
    // The blanket model (board ab-4wh.3): a scope that the line gives "*" (the parse's PUBLIC, with no entries) has the
    // public host class minus the line's `exclude` ("*" and "!<name>": scopes.ts, covers). Every other model gives such a
    // scope no host (fail closed).
    if ((this.blanket || this.profile) && this.allowlist?.listOf(scope) === PUBLIC) return [ANY_HOST, ...this.classExclude.map((x) => `${EXCLUDE}${x}`)];
    return this.allowlist?.entriesOf(scope) ?? null;
  }

  /** A scope of the blanket model, or a "*" scope of a profile model: layer 1 judges each URL that it loads by the class. */
  private classScope(scope: string | null): boolean {
    return this.blanket || (this.profile && scope !== null && this.allowlist?.listOf(scope) === PUBLIC);
  }

  /**
   * The addresses of a scope in the last allowlist line (C4; none for an ended scope): layer 1 lets a tab of the scope
   * open each of them, and type_secret takes them. The act, PageFetch, the grants and the content settings read
   * entriesOf only, so they stay names only.
   */
  private addressesOf(scope: string | null): readonly string[] {
    if (scope === null || this.ended.has(scope)) return [];
    return this.allowlist?.addressesOf(scope) ?? [];
  }

  // ------------------------------------------------------------------ the daemon's lines

  /** A line from the daemon other than a res: a receiver event, a link change, an allowlist or the end of a scope. */
  onDaemon(msg: any): void {
    if (msg.t === "ev") this.onEvent(msg);
    else if (msg.t === "link" && msg.up) void this.onLinkUp();
    else if (msg.t === "link") this.onLinkDown();
    else if (msg.t === "allowlist") this.onAllowlist(msg);
    else if (msg.t === "end_scope") void this.endScope(String(msg.scope));
  }

  /**
   * C10's allowlist line: the object of the set_scopes that the receiver confirmed, by C4's rules (scopes.ts). An old
   * daemon's line ({"domains": [...]}) gives every scope no list: the endpoint admits no connection (no backward
   * compatibility; C4, the rollout).
   */
  private onAllowlist(msg: unknown): void {
    if (!this.peerCheck && msg && typeof msg === "object" && Object.hasOwn(msg, "roots")) {
      // C11: a relay without --peer-check applies no list of a line with roots (any value), as if no line had come: every
      // open connection closes (1008), and each upgrade gets the roots 503, until a line without roots comes.
      if (!this.rootsLine) this.log("relay: the allowlist line has session roots, but the relay was started without --peer-check: it admits no connection");
      this.rootsLine = true;
      this.allowlist = null;
      for (const c of [...this.conns]) { c.socket.close(...CLOSE.noList); void this.close(c); }
      return;
    }
    this.rootsLine = false;
    const set = parseScopes(msg, { namedOnly: this.peerCheck, remote: this.remoteScopes, repo: this.profile, travel: this.travel, addresses: this.addresses });
    // The blanket model (board ab-4wh.3): the line's `exclude`, which the parse checked before it gave a scope "*".
    if (this.blanket || this.profile) this.classExclude = Array.isArray((msg as { exclude?: unknown }).exclude) ? ((msg as { exclude: unknown[] }).exclude.filter((x): x is string => typeof x === "string")) : [];
    if (this.peerCheck) {
      // The roots apply before any check of this line: the defensive root rules read every root now (C11).
      this.roots = parseRoots(msg);
      this.onRoots?.(this.roots);
    }
    this.allowlist = set;
    if (set.applied) this.lastApplied = set;
    if (set.refused) this.log(`relay: the allowlist line has ${set.refused} refused item(s)`);
    // A line that names an ended scope again ends its refusal (a later session of that name, after C4's rule 2).
    for (const scope of [...this.ended]) if (set.scopes.has(scope)) this.ended.delete(scope);
    // C11: every connection of a scope that has no list any more closes; its tabs are detached and freed. With the peer
    // check, a connection whose scope keeps a list closes too when the root that admitted it (pid and start) is no
    // longer one of the scope's roots that apply (a respawned pane), also at a line with no roots field. A root that
    // another scope names too stays: the check runs once, at the upgrade.
    for (const c of [...this.conns]) {
      if (set.listOf(c.scope) === null) { c.socket.close(...CLOSE.noList); void this.close(c); continue; }
      const root = c.root;
      if (!this.peerCheck || root === null) continue;
      if ((this.roots.get(c.scope) ?? []).some((r) => r.pid === root.pid && r.start === root.start)) continue;
      c.socket.close(...CLOSE.root);
      void this.close(c);
    }
    // C11: at a line whose scopes and lists are objects, the model drops each tab of a scope that the line gives no
    // list. The receiver's sweep closed it, or took it out of its scope into its orphan set (C5), so a later session
    // of the same name never sees it. A tab that still waits for its bridge.tabScope has no scope yet, and it stays.
    if (set.applied) {
      for (const tab of [...this.tabs.values()]) if (tab.scope !== null && set.listOf(tab.scope) === null) this.drop(tab);
      for (const [id, scope] of this.keptScopes) if (set.listOf(scope) === null) this.keptScopes.delete(id);
    }
    // Content settings act on the whole profile: the grants that each connection's own list still covers, and
    // automatic downloads for every entry of every list.
    void this.queueSettings(() => this.rebuild(CONTENT_TYPES));
  }

  /**
   * C10, the steps of the link up, at each link up and so at each relay start (the daemon writes the link-up line to
   * each relay that starts while the link is up), before the relay admits a connection: (1) bridge.info; (2)
   * bridge.tabScopes, whose entries join the model at once; (3) debugger.getTargets, which gives those entries their
   * target ids and drops the ones whose tab is gone; (4) the detach of every tab that Chrome reports attached.
   */
  private async onLinkUp(): Promise<void> {
    // A new receiver detached every tab at its link up (C10): no session of an earlier link is alive.
    this.closeAll(CLOSE.linkDown);
    this.reset();
    const link = ++this.link;
    this.linkUp = true;
    this.takeWatchFile();
    // The pointer's probe (C11) goes right after the first bridge.info: the paths are unknown until its first answer.
    this.paths = "unknown"; this.offUntil = 0;
    // At the first link up no grant of an earlier run may stay: content settings stay after a restart.
    if (!this.cleared) {
      this.cleared = true;
      void this.queueSettings(async () => { for (const t of CONTENT_TYPES) await this.bridge.call("contentSettings.clear", [t]); });
    }
    let info: any;
    for (let tryNo = 1; ; tryNo++) {
      try {
        const call = this.bridge.call("bridge.info");
        if (tryNo === 1) this.probe();
        info = await call;
        break;
      } catch (e) {
        const why = (e as Error).message;
        if (link !== this.link) return;
        if (why === "unknown op") { this.tooOld = true; this.watchesUndecided("the link up did not finish"); return; }
        // review-58 note 7: a failed bridge.info (its 30 s deadline, say) is tried again a few times; else the relay
        // would stay "not connected" until the next link up. A link change ends the tries (the generation above).
        if (tryNo >= BRIDGE_INFO_TRIES) {
          this.log(`relay: bridge.info failed (try ${tryNo} of ${BRIDGE_INFO_TRIES}): ${why}; the relay gives up until the next link up`);
          this.watchesUndecided("the link up did not finish");
          return;
        }
        this.log(`relay: bridge.info failed (try ${tryNo} of ${BRIDGE_INFO_TRIES}): ${why}; it tries again`);
        await sleep(BRIDGE_INFO_RETRY_MS);
        if (link !== this.link) return;
      }
    }
    if (link !== this.link) return;
    if (!(info && info.bridge >= 1)) { this.tooOld = true; this.watchesUndecided("the link up did not finish"); return; }
    const fromMap = await this.readMap(link);
    if (link !== this.link) return;
    await this.targetsAndDetach(link, fromMap ?? new Set(), () => {
      if (fromMap) this.watchesAfterLinkLoss();
      else this.watchesUndecided("the link up could not read the receiver's map");
    });
    // The merge guard's floor (C10, bridge.mergeGuard): the receiver gets the guard's hosts and says whether it has the floor.
    // Readiness does not wait for its answer: until the answer the floor is not confirmed (C11, the merge guard).
    if (link === this.link) void this.guard.linkUp();
    // Ready only now (with the allowlist line): no connection meets a tab that still carries an earlier client's
    // state, and each scope's tabs from before the link up are in the model.
    if (link === this.link) this.info = info;
  }

  /**
   * Step 2: the receiver keeps its tab-to-scope map over a link drop and a relay restart (C10, each tab's scope), so
   * the model takes those tabs back into their scopes: free (no owner), not attached, not held, no target id yet. A
   * client of the scope that connects again sees them. The entries join at once, and each later event applies on top
   * (a tabs.onRemoved drops one, a bridge.tabScope adds one): the receiver sends its events in order, so an event
   * before the answer is in it already. A failed or late bridge.tabScopes is logged, and the relay goes on with no
   * tab of an earlier link. Returns the tabs that it added, or null when it could not read the map.
   */
  private async readMap(link: number): Promise<Set<number> | null> {
    const added = new Set<number>();
    let entries: unknown;
    for (let tryNo = 1; ; tryNo++) {
      entries = await this.bridge.call("bridge.tabScopes").catch((e) => { this.log(`relay: bridge.tabScopes at the link up failed: ${(e as Error).message}`); return null; });
      if (link !== this.link) return added;
      if (Array.isArray(entries)) break;
      if (tryNo >= (this.secrets.size ? MAP_TRIES : 1)) return null;
      await sleep(MAP_RETRY_MS);
      if (link !== this.link) return added;
    }
    for (const e of entries) {
      const id = e?.tabId, scope = e?.scope;
      if (!Number.isInteger(id) || id < 0 || !this.isScope(scope) || this.tabs.has(id)) continue;
      // A line in the same read as the answer can have dropped the scope (review-58 B1): the tab stays out of it.
      if (this.noListFor(scope)) continue;
      const tab = this.tabOf(id);
      tab.scope = scope; tab.fromMap = true;
      this.keptScopes.delete(id);
      added.add(id);
    }
    if (added.size) this.log(`relay: ${added.size} tab(s) of the receiver's map at the link up`);
    return added;
  }

  /**
   * Steps 3 and 4. Step 3 changes only the model, and only the entries of step 2: an entry of a later bridge.tabScope
   * gets its target id as a popup's does. Step 4: a relay that starts with no link change (the daemon restarts a relay
   * that ended) finds the tabs of the relay before it still attached, with their clients' domain state: measured
   * (board ab-v16.39), the old client's Fetch pattern still paused a page's request, and its user-agent override
   * stayed. After a link change the receiver has already detached its bridge tabs, so each detach answers null. The
   * errors are ignored (the restore tab of a running import answers `not an agent tab`); a failed
   * debugger.getTargets is logged, and the relay goes on.
   */
  private async targetsAndDetach(link: number, fromMap: Set<number>, watches: () => void): Promise<void> {
    let targets: unknown;
    try { targets = await this.bridge.call("debugger.getTargets"); } catch (e) {
      this.log(`relay: debugger.getTargets at the link up failed: ${(e as Error).message}`);
      if (link === this.link) watches();
      return;
    }
    if (link !== this.link || !Array.isArray(targets)) {
      this.points.clear(); this.coverMarks.clear();
      if (link === this.link) watches();
      return;
    }
    const ids = new Map<number, string>(), attached = new Set<number>();
    for (const t of targets) {
      if (!Number.isInteger(t?.tabId) || t.tabId < 0 || this.hiddenTabs.has(t.tabId)) continue;
      if (typeof t.id === "string" && t.id) ids.set(t.tabId, t.id);
      if (t.attached === true) attached.add(t.tabId);
    }
    // The pages' last points and cover marks stay for the targets that this step lists again (a Chrome restart gives
    // new target ids). The front page is unknown after the link change, so a page that was covered keeps its mark
    // until its client's next pointer event (review-83 note 4).
    const listed = new Set(ids.values());
    this.listedTargets = ids;
    for (const id of [...this.points.keys()]) if (!listed.has(id)) this.points.delete(id);
    for (const id of [...this.coverMarks.keys()]) if (!listed.has(id)) this.coverMarks.delete(id);
    let gone = 0;
    for (const id of fromMap) {
      const tab = this.tabs.get(id);
      if (!tab?.fromMap) continue;
      const targetId = ids.get(id);
      if (targetId) tab.targetId ??= targetId;
      else { this.guard.forget(id); this.removed(id, true); gone++; } // the tab closed (the receiver's map drops it at its own tabs.onRemoved)
    }
    if (gone) this.log(`relay: ${gone} tab(s) of the receiver's map are gone`);
    watches();
    for (const id of [...attached]) if (this.closeSent.has(id)) { attached.delete(id); const tab = this.tabs.get(id); if (tab) tab.attached = true; }
    for (const id of attached) { const tab = this.tabs.get(id); if (tab) { tab.attached = false; tab.held = false; } }
    await Promise.all([...attached].map((id) => this.bridge.call("debugger.detach", [id]).catch(() => {})));
    if (attached.size) this.log(`relay: detached ${attached.size} tab(s) at the link up`);
  }

  private onLinkDown(): void {
    this.link++;
    this.stopJobPolls();
    this.closeAll(CLOSE.linkDown);
    this.reset();
    this.bridge.dropAll();
  }

  private reset(): void {
    // The link ended: every connection closed before this (a session's end for the stage).
    for (const id of [...this.tabViews.keys()]) this.endView(id, "link");
    this.viewStopping.clear(); this.viewAttached.clear();
    for (const tab of this.tabs.values()) { this.endHold(tab); this.stageDrop(tab.id, "session"); }
    this.front = null; this.frontWindow = null; this.at = null;
    this.paths = "unknown"; this.offUntil = 0;
    for (const t of this.tabs.values()) if (t.targetId && !this.targetsBefore.has(t.id)) this.targetsBefore.set(t.id, t.targetId);
    this.listedTargets = null;
    for (const d of this.downloads.values()) clearTimeout(d.timer);
    this.tabs.clear(); this.children.clear(); this.childTargets.clear(); this.hidden.clear(); this.downloads.clear(); this.keptScopes.clear(); this.removedTabs.clear();
    this.closing.clear(); this.closeSent.clear(); this.closeFails.clear();
    for (const t of this.closeRetries.values()) clearTimeout(t);
    this.closeRetries.clear(); this.unguarded.clear();
    this.hiddenTabs.clear(); this.hiddenDownloads.clear(); this.endedItems.clear(); this.endedTies.clear(); this.jobTabs.clear();
    this.jobWindows.clear(); this.jobPageInstalls.clear(); this.jobPlaceholders.clear(); this.jobQueues.clear(); this.frameSessions.clear();
    this.guard.reset();
    for (const done of [...this.scopeWaiters.values()]) done(null);
    this.linkUp = false; this.info = null; this.tooOld = false; this.allowlist = null; this.lastApplied = null; this.rootsLine = false;
    // The relay drops its line at each link change (C10), and its roots with it.
    if (this.peerCheck && this.roots.size) { this.roots = new Map(); this.onRoots?.(this.roots); }
  }

  private closeAll([code, reason]: readonly [number, string]): void {
    const all = [...this.conns];
    this.conns.clear();
    for (const c of all) c.socket.close(code, reason);
  }

  /** C11, when a connection ends: `browser.control: false`. */
  closeEvery([code, reason]: readonly [number, string]): number {
    const all = [...this.conns];
    for (const c of all) { c.socket.close(code, reason); void this.close(c); }
    return all.length;
  }

  /** The relay stops: every connection closes. */
  stop(): void {
    // Best effort: the daemon may stop reading at the same time. Stage 4 (the daemon) must turn the eager attach off
    // itself when a relay ends without a link change, else a new relay finds it on.
    if (this.linkUp && this.conns.size) this.bridge.call("bridge.attachNew", [false]).catch(() => {});
    for (const d of this.downloads.values()) clearTimeout(d.timer);
    this.closeAll(CLOSE.stopped);
  }

  /**
   * C10's end_scope: the scope's connections close (1000) and its tabs are removed. The receiver keeps the browser's
   * last window for every close (its removal queue and window rule, C10), so the relay sends each tabs.remove as it
   * is, with no query, window or queue of its own (board ab-v16.41, chrome-extension PR #17). A late end_scope, after
   * the receiver's sweep took a tab out of its scope (the orphan set, C5), gets `not an agent tab` (board ab-v16.48):
   * that removal is done for the relay, which drops the tab from its model and logs no error; the receiver's next
   * sweep item closes the tab. The receiver's sweep is the guarantee, end_scope the fast path (C4). From the
   * end_scope on, a new connection of the scope gets the no-list 503 until a later line names the scope again (`ended`).
   */
  private async endScope(scope: string): Promise<void> {
    if (!this.isScope(scope)) return; // no scope can have that name (C11's 404)
    this.ended.add(scope);
    if (this.jobScope(scope)) this.jobEnded(scope);
    // With the stage the scope's connections close at the same time, so their tabs flush at the same time, each within
    // STAGE_FLUSH_MS (review-126b R1, part B1's note: one after the other, K connections took K times STAGE_FLUSH_MS). With
    // the switch off they close one after the other, exactly as before.
    if (this.stage) await Promise.all([...this.conns].filter((c) => c.scope === scope).map((c) => { c.socket.close(...CLOSE.scopeEnded); return this.close(c); }));
    else for (const c of [...this.conns]) if (c.scope === scope) { c.socket.close(...CLOSE.scopeEnded); await this.close(c); }
    const tabs = [...this.tabs.values()].filter((t) => t.scope === scope);
    await Promise.all(tabs.map((tab) => this.bridge.call("tabs.remove", [tab.id]).then(() => {}, (e) => {
      if ((e as Error).message === NOT_AN_AGENT_TAB) { if (this.tabs.get(tab.id) === tab) this.drop(tab); }
      else this.log(`relay: end_scope kept tab ${tab.id}: ${(e as Error).message}`);
    })));
    // The scope's own folder of the stage's files (C11, files) goes with the scope.
    await this.stage?.files?.endScope(scope).catch((e) => this.log(`relay: end_scope kept the scope's files: ${(e as NodeJS.ErrnoException).code ?? "error"}`));
  }

  /** The tab leaves the model (its scope has no list any more, or the receiver took it out of its scope): its sessions end, and it carries no debugger. */
  private drop(tab: Tab): void {
    const attached = tab.attached || !!tab.attaching;
    const watched = tab.attached && this.secrets.has(tab.id);
    if (!watched) this.guard.disarm(tab.id);
    this.removed(tab.id);
    tab.attached = false; tab.held = false;
    if (watched) this.closing.add(tab.id);
    else if (attached) this.bridge.call("debugger.detach", [tab.id]).catch(() => {});
    this.closeWatched(tab.id, "it left the model");
  }

  // ------------------------------------------------------------------ connections

  /** The open connections of every scope (C13's O25: a stop for a job's history waits for none). */
  get connections(): number { return this.conns.size; }

  /** The scopes that hold a tab now: a scope keeps its tabs after its last connection closes, until its end (C13's O25). */
  tabScopes(): Set<string> {
    const out = new Set<string>();
    for (const t of this.tabs.values()) if (t.scope !== null) out.add(t.scope);
    return out;
  }

  open(scope: string, socket: Socket, root: Root | null = null, admission: "local" | "remote" = "remote"): Conn {
    const c = new Conn(this.nextConn++, scope, socket, root, admission);
    c.hide = (msg) => this.hideSecrets(msg);
    this.conns.add(c);
    // The receiver attaches and holds each new tab while a connection is open: popups wait for their owner.
    if (this.conns.size === 1) this.bridge.call("bridge.attachNew", [true]).catch((e) => this.log(`relay: bridge.attachNew failed: ${e.message}`));
    return c;
  }

  /** The connection left: its tabs are detached (no domain state stays behind) and free for the scope's next connection. */
  async close(c: Conn): Promise<void> {
    if (!this.conns.has(c)) return;
    // A grant of the clipboard counts from before the connection leaves the set until the rebuild has cleared its
    // setting (review-126b R4): the stage pastes nothing while the model ends the connection's sessions. The rebuild's
    // own count starts before this one ends.
    const clip = c.grants.some((g) => g.type === "clipboard");
    if (clip) this.clipboardBusy++;
    try {
      this.conns.delete(c);
      if (this.jobConn(c)) this.jobEnded(c.scope);
      // From here on the connection's end alone ends a remote admission's running downloads (connEnding): no bound, no end of
      // the kept download's wait, no own end of another step, so one search and at most one line each.
      for (const d of this.downloads.values()) if (d.conn === c) clearTimeout(d.timer);
      // A hold of a CDP button ends when the client's connection closes (C11).
      for (const tab of this.tabs.values()) if (tab.owner === c) this.endHold(tab);
      // The tabs whose last sessions end here flush at the same time, each within STAGE_FLUSH_MS, before their detaches
      // (review-126b R1: one after the other, N tabs took N times STAGE_FLUSH_MS). With nothing to flush, no extra turn.
      const flushes: Promise<void>[] = [];
      for (const tab of this.tabs.values()) {
        if (!tab.sessions.size || ![...tab.sessions].every((sid) => c.sessions.has(sid))) continue;
        const flush = this.stageFlush(tab);
        if (flush) flushes.push(flush);
      }
      if (flushes.length) await Promise.all(flushes);
      for (const sid of [...c.sessions.keys()]) await this.endSession(c, sid, false, false);
      for (const tab of this.tabs.values()) if (tab.owner === c) tab.owner = null;
      if (c.grants.length) {
        const types = new Set(c.grants.map((g) => g.type));
        c.grants = [];
        void this.clipboardChange(types, () => this.queueSettings(() => this.rebuild(types))).catch(() => {});
      }
    } finally {
      // No event of the connection's running downloads reaches the model any more (onCdpEvent: a tab with no owner), so
      // they leave it; a download that Chrome reported complete is finish's. Also after a failed step above: a closing
      // download that stayed would never end. A tab that kept this owner after a failed step would give each later download
      // to a connection that no longer ends it (connEnding).
      for (const tab of this.tabs.values()) if (tab.owner === c) tab.owner = null;
      for (const [guid, d] of [...this.downloads]) if (d.conn === c && !d.ending) this.leaveOwn(guid, d);
      if (clip) this.clipboardBusy--;
    }
    if (!this.conns.size && this.linkUp) this.bridge.call("bridge.attachNew", [false]).catch(() => {});
  }

  /**
   * One client message. The tab's gate orders forwarded Chrome calls through activations, catch-ups and world lookups.
   * The model's Browser.* and Target.* handlers bypass that gate: Browser.getVersion, Browser.close,
   * Browser.setDownloadBehavior, Browser.cancelDownload, Browser.grantPermissions, Browser.resetPermissions,
   * Browser.getWindowForTarget, Browser.getWindowBounds, Browser.setWindowBounds, Target.setAutoAttach,
   * Target.setDiscoverTargets, Target.getTargets, Target.getTargetInfo, Target.getBrowserContexts, Target.createTarget,
   * Target.closeTarget, Target.activateTarget, Target.attachToTarget, Target.detachFromTarget and Target.attachToBrowserTarget.
   * With paths on, Browser.setWindowBounds waits in the activation chain and Target.activateTarget uses chainStep.
   * Other handlers can pass a pending world lookup; removal or detach in that window refuses the waiting call.
   */
  async onMessage(c: Conn, msg: any): Promise<void> {
    // A connection that the model closed (end_scope, a line without its list, a link change) can still send until its
    // close handshake ends (at most the agent door's close wait, CLOSE_WAIT_MS): none of that reaches the bridge, and it
    // gets no answer (review-58 note 1).
    if (!this.conns.has(c)) return;
    const { id, method, sessionId } = msg ?? {};
    const params = msg?.params ?? {};
    const answer = (body: object) => { if (this.conns.has(c)) c.send(sessionId ? { id, sessionId, ...body } : { id, ...body }); };
    const fail = (message: string, code = -32000) => answer({ error: { code, message } });
    if (typeof method !== "string") return fail("Message must have string 'method' property", -32600);
    let tab: Tab | undefined, child: string | undefined, onPage = false;
    if (sessionId !== undefined && !c.browserSessions.has(sessionId)) {
      const own = c.sessions.get(sessionId);
      const childTab = this.children.get(sessionId);
      if (own) tab = this.tabs.get(own.tabId);
      else if (childTab !== undefined && this.tabs.get(childTab)?.owner === c) { tab = this.tabs.get(childTab); child = sessionId; }
      if (!tab) return fail(TEXT.noSession);
      if (this.unguarded.has(tab.id)) return fail(UNGUARDED_TEXT);
      onPage = true;
      if (!child && method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") this.pressWatches.get(c.scope)?.add(tab.id);
    }
    // The operator's view owns the tab's screencast while it runs (C11, the captcha click).
    if (tab && !child && this.tabViews.has(tab.id) && VIEW_METHODS.has(method)) return fail(VIEW_REFUSED);
    // A blanket scope's stored sign-ins get their own text (C11, the blanket profile; board ab-4wh).
    if (this.blanket && SIGN_IN_METHODS.has(method)) return fail(BLANKET_TEXT.signIns);
    const to = route(method, params, onPage, { child: !!tab && this.children.get(params.sessionId) === tab.id, windowPerPage: this.windowPerPage, act: this.signInHost !== null,
      floor: this.guard.floor === "on" });
    if (typeof to === "object") {
      fail(to.refused);
      if (method === "Fetch.continueRequest" && typeof params.url === "string" && tab) this.failPaused(tab, child, params);
      return;
    }
    // Layer 1 of the guard (C11; the per-scope design, section 6): a navigation of the tab's main frame, a new tab's
    // URL, or the URL of a client's Network.loadNetworkResource or Fetch.continueRequest, off the connection's scope's
    // list never reaches Chrome, so it never reaches a service worker of a site off that list.
    // A blanket scope (board ab-4wh; C11, the blanket profile): also each other call that loads a URL outside the public host class.
    const addresses = this.addressesOf(c.scope);
    const off = method === "Fetch.continueRequest" ? null : offList(method, params, this.entriesOf(c.scope), tab && !child ? tab.targetId : undefined, addresses)
      ?? (this.classScope(c.scope) ? outsideClass(method, params, this.entriesOf(c.scope), addresses) : null);
    if (off !== null) return fail(await this.navigationRefusal(off, c.scope));
    // The blanket model's address rule with DNS (board ab-4wh.3): a public name whose address is private or loopback is
    // refused before the bridge, with the same text. A name whose address changes after this check is a known limit.
    if (this.classScope(c.scope) && this.addressCheck) {
      const host = loadedHost(method, params);
      if (host !== null && !addressHostCovers(addresses, host)) {
        let why: string | null;
        try { why = await this.addressCheck(host); } catch { why = "its addresses cannot be read"; }
        if (why !== null) {
          this.log(`${this.blanket ? "blanket: " : ""}relay: a navigation is refused by the address rule (${why})`);
          fail(this.blanket ? BLANKET_TEXT.notPublic(host) : REPO_TEXT.notPublic(host));
          if (method === "Fetch.continueRequest" && tab) this.failPaused(tab, child, params);
          return;
        }
      }
    }
    // The merge guard (C11): a client's Fetch keeps the guard's patterns on, and a client acts only on the requests it was given.
    // A client's Page.navigate of a tab to a guarded address: the service worker's bypass first (the operator's ab-u92).
    if (to === "chrome" && method === "Page.navigate" && !child) await this.guard.beforeNavigate(tab!.id, params?.url);
    if (to === "chrome" && method === "Fetch.continueRequest" && !this.guard.owns(tab!.id, params)) {
      const host = offList(method, params, this.entriesOf(c.scope), undefined, addresses) ?? (this.classScope(c.scope) ? outsideClass(method, params, this.entriesOf(c.scope), addresses) : null);
      if (host !== null) {
        fail(await this.navigationRefusal(host, c.scope));
        this.failPaused(tab!, child, params);
        return;
      }
    }
    if (to === "chrome" && (method.startsWith("Fetch.") || method.startsWith("Network."))) {
      const g = this.guard.command(tab!.id, child, method, params);
      const target = child ? { tabId: tab!.id, sessionId: child } : { tabId: tab!.id };
      if ("answer" in g) return answer({ result: g.answer });
      if ("refuse" in g) {
        if (g.instead) this.bridge.call("debugger.sendCommand", [target, ...g.instead]).catch(() => {});
        return fail(g.refuse);
      }

      // The guard's refusals of a client's held refused writes go first: Chrome's Fetch.disable would let them go.
      for (const [m, p] of g.before ?? []) this.bridge.call("debugger.sendCommand", [target, m, p]).catch(() => {});
      const after = g.after;
      return this.forward(tab!, child, g.method, g.params, after ? (body) => { answer(body); after(); } : answer);
    }
    if (to === "chrome") return this.forward(tab!, child, method, params, answer);
    try {
      const result = await this.handlers[method](c, params, sessionId, tab);
      answer({ result });
    } catch (e) {
      const err = cdpError(method, e);
      fail(err.message, err.code);
    }
  }

  /**
   * A paused request whose Fetch.continueRequest the model refused fails (C11): Playwright drops a protocol error, and on an
   * armed session the client's Fetch.disable does not let it go. The merge guard's own answer stands for a request that it owns.
   */
  private failPaused(tab: Tab, child: string | undefined, params: any): void {
    if (typeof params?.requestId !== "string" || this.guard.owns(tab.id, params)) return;
    this.guard.command(tab.id, child, "Fetch.failRequest", { requestId: params.requestId });
    const target = child ? { tabId: tab.id, sessionId: child } : { tabId: tab.id };
    this.bridge.call("debugger.sendCommand", [target, "Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" }]).catch(() => {});
  }

  /**
   * C11, a call that waits long: one log line when a client's call to Chrome has no answer `slowCallMs` after it came,
   * with where it waits then. `at` marks the call's way out of the tab's gate: the stage's step of the call, or the bridge.
   */
  private slowWatch(tab: Tab, method: string, reply: (body: object) => void): { answer: (body: object) => void; at: (where: "stage" | "bridge") => void } {
    let where = "in the tab's gate";
    const timer = setTimeout(() => this.log(`relay: a call of tab ${tab.id} (${CDP_METHOD.test(method) ? method : "another method"}) still waits after ${this.slowCallMs / 1000} s (${where})`), this.slowCallMs);
    timer.unref();
    return {
      answer: (body) => { clearTimeout(timer); reply(body); },
      at: (w) => { where = w === "stage" ? "in the input stage" : "on the bridge"; },
    };
  }

  private forward(tab: Tab, child: string | undefined, method: string, params: any, reply: (body: object) => void): void {
    const watch = this.slowWatch(tab, method, reply), answer = watch.answer;
    if (this.stage && !this.plainJobInput(tab, method)) {
      // With the stage on (C11, dialogs): a client's Page.handleJavaScriptDialog never waits, before the tab's gate and
      // before any step of the stage, of an activation or of a world lookup.
      if (method === "Page.handleJavaScriptDialog") {
        // Chrome's answer means that the dialog closed: the stage sends the ended plan's events (also with no Page event).
        // Its `result` is the client's accept (an accepted beforeunload dialog starts a navigation: board ab-t30.17, point 1).
        const closed = (body: any) => { if (!body?.error && this.tabs.get(tab.id) === tab) this.stage?.event(this.stagePage(tab), child, "Page.javascriptDialogClosed", { result: params?.accept === true }); answer(body); };
        watch.at("bridge");
        void this.sendNow(tab, child, method, params, closed, false).catch((e) => this.log(`relay: a call of tab ${tab.id} failed: ${(e as Error).message}`));
        return;
      }
      // No client's call names a file of the stage's own folder (C11, files): those are the scopes' files of the stage. Both
      // calls that take paths (review-135 B1: Input.dispatchDragEvent's data.files too), with an absolute path with no `..`
      // part (review-135 B2), no NUL byte (review-135b R1) and fewer bytes than PATH_MAX (review-157 N2) only, on any session.
      // The service's state folder too (board ab-t30.27): its agent profile, also with no stage's folder.
      const refused = filesRefusal(this.stage.files, method, params, this.stateFolder, tab.scope);
      if (refused) { answer({ error: { code: -32000, message: refused } }); return; }
      // The client's Page.disable while the stage waits for a dialog's close (board ab-t30.17, point 2): it never waits behind
      // the ended plan's calls in the tab's gate (they wait for that close; Chrome answers it only after the close). Then no
      // Closed event can come, and the stage reads the page, after the Page.disable on the same bridge, to learn of the close.
      if (method === "Page.disable" && !child && this.stage.waitsForClose(this.stagePage(tab))) {
        watch.at("bridge");
        void this.sendNow(tab, child, method, params, answer, false).catch((e) => this.log(`relay: a call of tab ${tab.id} failed: ${(e as Error).message}`));
        this.stage.event(this.stagePage(tab), undefined, "Page.disable", {});
        return;
      }
      // A call that the stage takes is a step of the tab's gate: the tab's later calls wait until its events have gone.
      const page = this.stagePage(tab), entry = this.stage.arrive(page, child, method, params, answer as (body: Body) => void);
      if (entry) {
        const before = tab.gate ?? Promise.resolve();
        this.behind(tab, before.then(() => { watch.at("stage"); return this.stage!.step(page, entry); }).catch((e) => this.log(`relay: an input of tab ${tab.id} failed: ${(e as Error).message}`)));
        return;
      }
      // A call that the stage does not take ends the tab's key run (C11, the input lock), and waits in the tab's gate until
      // the run's planned releases have gone (the answers: the early answer of a key release).
      const endRun = this.stage.other(page);
      if (endRun) this.behind(tab, (tab.gate ?? Promise.resolve()).then(endRun).catch((e) => this.log(`relay: an input of tab ${tab.id} failed: ${(e as Error).message}`)));
    }
    // A client's Page.close goes to Chrome as any page call: the receiver runs it in its removal queue, with its window
    // rule, so it never closes the browser's last window (C10, C11; board ab-v16.41). On a child session (a frame or a
    // worker) Chrome refuses it, with no window rule.
    // With the stage on, the client's interception of the file chooser counts as the call goes to Chrome, after the tab's
    // gate (review-140 N8): a file call that waits in the gate before it sees the client's setting as Chrome has it.
    const chooser = this.stage !== null && !child && method === "Page.setInterceptFileChooserDialog";
    const send = () => {
      watch.at("bridge");
      if (chooser && this.tabs.get(tab.id) === tab) this.stage?.chooserSetting(this.stagePage(tab), params);
      return this.send(tab, child, method, params, answer);
    };
    // With the paths on, a client's Page.bringToFront goes through the activation step too, and answers after it (C11).
    const bring = this.windowPerPage && method === "Page.bringToFront" && !child && this.pathsOn();
    if (this.windowPerPage && (bring || startsAction(method, params))) {
      // The tab's earlier calls and every earlier activation first; the input goes right behind its own activation.
      void this.chainStep(tab, bring ? "bringToFront" : "input", bring ? () => { watch.at("bridge"); return this.sendNow(tab, child, method, params, answer); } : send)
        .catch((e) => this.log(`relay: an input of tab ${tab.id} failed: ${(e as Error).message}`));
    } else if (tab.gate) this.behind(tab, tab.gate.then(send).catch((e) => this.log(`relay: a call of tab ${tab.id} failed: ${(e as Error).message}`)));
    else {
      // A catch-up or world lookup holds the tab's later calls until this client's command is sent or refused.
      this.behind(tab, send().catch((e) => this.log(`relay: a call of tab ${tab.id} failed: ${(e as Error).message}`)));
    }
  }

  /** One activation at a time (with the stage on): the chain's steps and the stage's activations take turns. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.activating.then(fn);
    this.activating = run.then(() => {}, () => {});
    return run;
  }

  /**
   * The stage's activation before the first event of an action (C11, "The window comes forward for input": with the stage
   * on, the first move of a translated pointer action is an input that starts an action too). It runs inside the tab's
   * gate, after the stage took the input lock, so it does not wait for the activation chain (whose steps wait for the
   * tab's gate): it takes its turn with the chain's steps. On the Mac there is no activation (every input goes at once).
   */
  private stageActivate(tab: Tab): Promise<void> {
    if (!this.windowPerPage) return Promise.resolve();
    tab.chainSteps++;
    return this.exclusive(() => this.activate(tab, "input")).catch((e) => this.log(`relay: the activation of tab ${tab.id} failed: ${(e as Error).message}`))
      .finally(() => { tab.chainSteps--; });
  }

  /** The person of a scope for the stage: drawn once for the scope's life (C11), from a seed that the relay keeps. */
  private personOf(scope: string | null): Person {
    if (scope === null) return this.person;
    let p = this.scopePersons.get(scope);
    if (!p) this.scopePersons.set(scope, (p = personFor(scope, Math.floor(this.random() * 2 ** 32), paramsFor(process.platform))));
    return p;
  }

  /** The stage's host for a tab: its sends, the model's way of a client's call, its reads, its activation and its last point. */
  private stagePage(tab: Tab): StagePage {
    let page = this.stagePages.get(tab.id);
    if (page) return page;
    const model = this;
    page = {
      id: tab.id,
      get person() { return model.personOf(tab.scope); },
      get targetId() { return tab.targetId; },
      get scope() { return tab.scope; },
      // The stage's own commands go as the model's (C11, the input stage: the source): withForce, and a command that
      // reaches C10's timeout detaches the tab (a command that waits for no promise still runs in Chrome).
      send: (child, method, params) => {
        const target = child ? { tabId: tab.id, sessionId: child } : { tabId: tab.id };
        const sent = withForce(method, params);
        const call = this.bridge.call("debugger.sendCommand", [target, method, sent]);
        if (method.startsWith("Input.")) this.tracked(tab, child, method, sent, call);
        call.catch((e) => { if (isTimeout(e) && !awaitsPromise(method, sent)) void this.reattach(tab); });
        return call;
      },
      pass: (child, method, params, answer) => this.sendNow(tab, child, method, params, answer as (body: object) => void, false).then(() => {}, () => {}),
      error: (method, e) => cdpError(method, e),
      ownRead: (fn, args) => this.stageRead(tab, fn, args),
      activate: () => this.stageActivate(tab),
      inGate: (fn) => this.behind(tab, (tab.gate ?? Promise.resolve()).then(fn).catch((e) => this.log(`relay: an input of tab ${tab.id} failed: ${(e as Error).message}`))),
      point: () => this.pointOf(tab),
      xPoint: () => this.stageXPoint(tab),
      box: () => this.stageBox(tab),
      ownNode: (backendNodeId) => this.stageNode(tab, backendNodeId),
      ownObject: (fn, args) => this.stageObject(tab, fn, args),
      clipboardGranted: () => this.clipboardGranted(),
      holdHover: () => tab.scope !== null && this.holdWatches.has(tab.scope),
      hovered: () => { if (tab.scope !== null) this.holdWatches.get(tab.scope)?.add(tab.id); },
    };
    this.stagePages.set(tab.id, page);
    return page;
  }

  /**
   * The X pointer's place mapped into the page (C11: a path with no last point starts there, on Linux at an activation),
   * with the pointer paths on; null when the paths are off, the read fails, or the place is outside the page's viewport.
   */
  private async stageXPoint(tab: Tab): Promise<Pt | null> {
    if (!this.windowPerPage || this.paths !== "on") return null;
    const at = await this.readPointer();
    if (!at) return null;
    const g = await this.geometry(tab, { keep: false });
    return this.usableFor(g, tab) ? toPage(g, at) : null;
  }

  /**
   * The clamp of the stage's paths (board ab-t30.30), as the catch-up's: the content box (2 px inside) of the page's kept
   * geometry, else of a read that keeps none; null with the paths off (the Mac too) or with no usable geometry.
   */
  private async stageBox(tab: Tab): Promise<ReturnType<typeof contentRect> | null> {
    if (!this.windowPerPage || this.paths !== "on") return null;
    let g: Geo | null = tab.geo;
    if (!g) try { g = await this.geometry(tab, { keep: false }); } catch { g = null; }
    return usable(g, this.display) ? contentRect(g) : null;
  }

  /**
   * A node of the top page in the relay's own isolated world (the scroll's read of a cross-origin frame's owner, board
   * ab-t30.11): DOM.resolveNode by its backendNodeId into the world's context; the objectId of its handle, or null.
   */
  private async stageNode(tab: Tab, backendNodeId: number): Promise<string | null> {
    if (!Number.isInteger(backendNodeId)) return null;
    const id = await this.relayWorld(tab);
    if (id === null) return null;
    const r = await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "DOM.resolveNode", { backendNodeId, executionContextId: id }]);
    return typeof r?.object?.objectId === "string" ? r.object.objectId : null;
  }

  /** A read of the stage in the relay's own isolated world (the geometry read's world): `fn` called with its numbers, by value. */
  private async stageRead(tab: Tab, fn: string, args: number[]): Promise<unknown> {
    if (!args.every((a) => typeof a === "number" && Number.isFinite(a))) throw new Error("a read of the stage takes numbers only");
    const id = await this.relayWorld(tab);
    if (id === null) throw new Error("no world");
    const r = await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Runtime.evaluate", { expression: `(${fn})(${args.join(", ")})`, contextId: id, returnByValue: true, disableBreaks: true }]);
    return r?.result?.value;
  }

  /**
   * A handle of the relay's own isolated world (mouse.wheel's column, review-122 option b): `fn` called with its numbers,
   * not by value, in the stage's object group (the stage releases the group); the objectId, or null for no object.
   */
  private async stageObject(tab: Tab, fn: string, args: number[]): Promise<string | null> {
    if (!args.every((a) => typeof a === "number" && Number.isFinite(a))) throw new Error("a read of the stage takes numbers only");
    const id = await this.relayWorld(tab);
    if (id === null) throw new Error("no world");
    const r = await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Runtime.evaluate", { expression: `(${fn})(${args.join(", ")})`, contextId: id, returnByValue: false, objectGroup: STAGE_GROUP, disableBreaks: true }]);
    return typeof r?.result?.objectId === "string" ? r.result.objectId : null;
  }

  /** The tab's next calls wait for `step`; the last one clears the gate. */
  private behind(tab: Tab, step: Promise<void>): void {
    tab.gate = step;
    void step.then(() => { if (tab.gate === step) tab.gate = null; });
  }

  /**
   * One step of the activation chain (one step at a time for all connections): behind every earlier activation and the
   * tab's earlier calls. `after` goes right behind the activation, inside the step: the input that needed it (with its
   * catch-up), or for Page.bringToFront the client's own call, which is the step's raise (step 7). The tab's later calls
   * wait behind the step. A Target.activateTarget gets the error of its tabs.update.
   */
  private chainStep(tab: Tab, kind: StepKind, after?: () => unknown): Promise<void> {
    const before = tab.gate ? Promise.all([this.activations, tab.gate]) : this.activations;
    tab.chainSteps++;
    const work = async () => {
      if (kind === "bringToFront") await this.activate(tab, kind, after as () => Promise<unknown>);
      else { await this.activate(tab, kind); if (after) await after(); }
    };
    const run = before.then(async () => {
      try {
        // With the stage on, its activations run inside the tab's gate: the two kinds take turns, one at a time.
        if (this.stage) await this.exclusive(work); else await work();
      } finally { tab.chainSteps--; }
    });
    const settled = run.then(() => {}, () => {});
    this.activations = settled;
    this.behind(tab, settled);
    return run;
  }

  /**
   * A client's window change (Browser.setWindowBounds) with the paths on: in the activation chain, so behind the step
   * that runs (its path plays at the window's old place), and behind the catch-ups that run in the window's pages
   * (review-68 B3). The client gets the error of its windows.update.
   */
  private afterSteps(tabIds: number[], change: () => Promise<void>): Promise<void> {
    const run = this.activations.then(async () => {
      for (const id of tabIds) { const t = this.tabs.get(id); if (t?.catchUp) await t.catchUp.catch(() => {}); }
      await change();
    });
    this.activations = run.then(() => {}, () => {});
    return run;
  }

  /**
   * Bring the page forward for an input that starts an action, as a person does (with the paths off: today's way,
   * activateToday), or run the activation step of the pointer design (with the paths on: step()).
   */
  private async activate(tab: Tab, kind: StepKind, bring?: () => Promise<unknown>): Promise<void> {
    if (this.pathsOn()) return this.step(tab, kind, bring);
    if (kind === "input") return this.activateToday(tab);
    // A Page.bringToFront or a Target.activateTarget that the chain took while the paths were on: as with the paths off.
    if (kind === "bringToFront") { await this.within(ACTIVATE_MAX_MS, bring!().catch(() => {})); return; }
    await this.bridge.call("tabs.update", [tab.id, { active: true }]);
  }

  /**
   * Today's activation: a tab switch when another tab of its window is in front (a popup tab that the site opened
   * there; the relay never moves a tab between windows), and the focus for its window (chrome.windows.update:
   * Target.activateTarget only selects the tab, and on Linux a key into a window that is not focused gives its page the
   * focus while another page keeps it). An error or a bridge op that does not answer in ACTIVATE_MAX_MS is logged, and
   * the input goes on. An activation that gave up changes no tab and no window when its read answers later: by then
   * another page can have the focus for its own input.
   */
  private async activateToday(tab: Tab): Promise<void> {
    let gaveUp = false;
    const work = (async () => {
      const t = await this.bridge.call("tabs.get", [tab.id]);
      if (!t.active && !gaveUp) await this.bridge.call("tabs.update", [tab.id, { active: true }]);
      const w = await this.bridge.call("windows.get", [t.windowId]);
      if (!w.focused && !gaveUp) await this.bridge.call("windows.update", [t.windowId, { focused: true }]);
    })().catch((e) => this.log(`relay: the activation of tab ${tab.id} failed: ${(e as Error).message}`));
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((r) => {
      timer = setTimeout(() => { gaveUp = true; this.log(`relay: the activation of tab ${tab.id} took more than ${ACTIVATE_MAX_MS} ms; the input goes on`); r(); }, ACTIVATE_MAX_MS);
    });
    await Promise.race([work, late]).finally(() => clearTimeout(timer));
  }

  /**
   * A client's call leaves the tab's gate: a pointer event first gets its catch-up when it needs one (C11, decided now,
   * against the page's point at this time). Settles when its lookup and catch-up end and the call is sent or refused.
   * Never wait for an ordinary CDP answer: a dialog or held target must still accept its release command.
   */
  private send(tab: Tab, child: string | undefined, method: string, params: any, answer: (body: object) => void): Promise<void> {
    const cu = child ? null : this.catchUpOf(tab, method, params);
    // A client's pointer event, with or without a catch-up, on any session of the page, takes the cover mark that it
    // finds now; sendNow consumes that mark when the event goes to Chrome. The catch-up's own moves and this event keep
    // a mark that a cover sets while the catch-up runs (a step that plays no path, a step whose step 3 reached its
    // limit, a new tab on top, a window change): the client's next event decides on it (review-83 note 3). A stale
    // event (its Tab left the model at a link change) and an event that the relay-world check refuses keep the mark
    // (review-163 N1).
    const mark = POINTER_INPUT.has(method) ? this.coverOf(tab) : 0;
    const sent = () => this.sendNow(tab, child, method, params, answer, false, mark).then(() => {}, () => {});
    if (!cu) return sent();
    const run = this.catchUp(tab, cu.from, cu.to, cu.move).then(sent);
    tab.catchUp = run;
    void run.then(() => { if (tab.catchUp === run) tab.catchUp = null; });
    return run;
  }

  /**
   * Send after the world lookup. A raise waits for the answer; an ordinary call settles at submission. `mark`: the cover
   * mark that a client's pointer event took in send() (0: none), consumed here when the event goes to Chrome.
   */
  private async sendNow(tab: Tab, child: string | undefined, method: string, params: any, answer: (body: object) => void, waitForReply = true, mark = 0): Promise<unknown> {
    // C11, the job page's new windows on the Mac: the page script goes before the job page's first run or navigation.
    if (this.jobPageDue(tab, child, method) && !(await this.installJobPage(tab, child))) {
      answer({ error: { code: -32000, message: JOB_WINDOW_TEXT.pageScript } });
      // A new tab that would run with no script closes, as one whose Fetch failed (C13); the job's own tab fails its navigation.
      if (!child && method === "Runtime.runIfWaitingForDebugger") void this.bridge.call("tabs.remove", [tab.id]).catch(() => {});
      return;
    }
    // A call into the relay's own isolated world (board ab-v16.80; review-68c note 3): it could change what the
    // geometry read sees there (screenX: the clamp box). Checked here, as the call goes to Chrome, not when it came: a
    // call that waited behind an activation step can name the world that the step's read made. The tab's own session
    // only: a child session (a frame of another renderer, a worker) numbers its contexts on its own. Not
    // Runtime.runIfWaitingForDebugger: it runs no code in a context, and its release of a held tab must go (review-72 note 6).
    const contexts = !child && method !== "Runtime.runIfWaitingForDebugger" ? contextsNamed(params) : [];
    if (contexts.length && (tab.worldIds.size >= RELAY_WORLD_IDS_MAX || contexts.some((id) => tab.worldIds.has(id)))) {
      // Numeric ids overlap across renderers. Resolve the world on the current main frame, also after a cache
      // restore, instead of interpreting a retained id as the current renderer's world. No script and no enable.
      const lookup = this.relayWorld(tab).catch(() => null);
      const id = await this.within(GEOMETRY_WAIT_MS, lookup);
      if (id === TIMEOUT || id === null || contexts.includes(id) || this.tabs.get(tab.id) !== tab || !tab.attached) {
        answer({ error: { code: -32000, message: TEXT.relayWorld(method) } });
        return;
      }
    }
    const target = child ? { tabId: tab.id, sessionId: child } : { tabId: tab.id };
    let call: Promise<any>;
    try { call = this.bridge.call("debugger.sendCommand", [target, method, withForce(method, params)]); }
    catch (e) {
      answer({ error: cdpError(method, e) });
      // Preserve a raise's failure; ordinary calls settle their gate on either outcome in send().
      throw e;
    }
    if (mark) this.consumeCover(tab, mark);
    this.tracked(tab, child, method, params, call);
    call.then((result) => {
      // This id belongs to the client's current world, but a cached renderer can still have a relay world with it.
      // Keep the refusal candidate; only the current document's event filter releases it.
      if (method === "Page.createIsolatedWorld" && !child) tab.worldEvents.delete((result as any)?.executionContextId);
      // The stage watches the client's DOM.getContentQuads (the press point) and the hit-target check's stop (the miss watch).
      if (this.stage && (method === "DOM.getContentQuads" || method === "Runtime.callFunctionOn") && this.tabs.get(tab.id) === tab) this.stage.saw(this.stagePage(tab), child, method, params, result);
      let r = hidesCookies(method) ? hideCookies(result) : result;
      if (r?.targetInfo) r = { ...r, targetInfo: { ...r.targetInfo, browserContextId: DEFAULT_CONTEXT } };
      answer({ result: r ?? {} });
    }, (e) => {
      answer({ error: cdpError(method, e) });
      // A command that does not wait for a promise and timed out still runs in Chrome: a detach ends it (C10).
      if (isTimeout(e) && !awaitsPromise(method, params)) void this.reattach(tab);
    });
    // The client's page is set up when it sends Runtime.runIfWaitingForDebugger, as with Chrome's own
    // waitForDebuggerOnStart: the receiver lets the held first request go, and a new tab gets its URL. Both come
    // behind the client's setup calls (one tab, in order). Not after this command's answer: measured live (Chromium 156,
    // receiver 0.3.21, 2026-12-08, test/live/service-link/popup-hold.ts), while the hold keeps a tab's first request
    // Chrome answers its Fetch.enable, Target.setAutoAttach and Emulation.setFocusEmulationEnabled at once (0 to 12 ms),
    // but this command, Page.enable, Page.getFrameTree, Network.enable, DOM.getDocument and Runtime.evaluate only when
    // the held navigation ends (it commits, or it turns into a download), so after the release.
    if (method === "Runtime.runIfWaitingForDebugger" && !child) {
      if (tab.held) this.release(tab);
      if (tab.navigateTo) void this.navigate(tab);
    }
    // C11, the job page's new windows on the Mac: one read of the page's queue right after each input click.
    if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased" && this.jobPolls.has(`${tab.id}:${child ?? ""}`)) {
      const k = `${tab.id}:${child ?? ""}`;
      void call.then(() => this.pollJobPage(k), () => {});
    }
    return waitForReply ? call : undefined;
  }

  // ------------------------------------------------------------------ the pointer (ab-v16.71; the agent pointer design, section 3)

  /** A log line at most once in 5 minutes for one key (C10's log rule for the relay). */
  private notice(key: string, line: string): void {
    const at = this.notices.get(key);
    if (at !== undefined && Date.now() - at < NOTICE_MS) return;
    this.notices.set(key, Date.now());
    this.log(line);
  }

  /** The paths are on (with one window per page only). Off for no display ends after 60 s; unknown paths get a probe, and the step that asks goes on with no path. */
  private pathsOn(): boolean {
    if (!this.windowPerPage) return false;
    if (this.paths === "off" && this.offUntil && Date.now() >= this.offUntil) { this.paths = "unknown"; this.offUntil = 0; }
    if (this.paths === "unknown") this.probe();
    return this.paths === "on";
  }

  private probeLink = -1;
  /** The probe (C11): daemon.pointerAt at each link up, and at a step that needs the paths while they are unknown. An answer turns them on. */
  private probe(): void {
    if (!this.windowPerPage || (this.probing && this.probeLink === this.link)) return;
    const link = this.link;
    this.probeLink = link;
    const run: Promise<void> = this.bridge.call("daemon.pointerAt").then((d) => {
      if (link !== this.link || !this.readAnswer(d) || this.paths === "on") return;
      // Each time the paths turn on, the front page is unknown: while they were off or unknown, raises went as today.
      this.paths = "on"; this.offUntil = 0; this.front = null; this.frontWindow = null;
      this.log(`relay: the pointer paths are on (the display is ${this.display!.width} x ${this.display!.height})`);
    }, (e) => { if (link === this.link) this.pointerError((e as Error).message); });
    const guarded: Promise<void> = run.finally(() => { if (this.probing === guarded) this.probing = null; });
    this.probing = guarded;
  }

  /** A daemon.pointerAt answer: at, the display's size and views; false when it is not one. */
  private readAnswer(d: any): boolean {
    const int = (v: unknown) => typeof v === "number" && Number.isInteger(v);
    if (!d || !int(d.x) || !int(d.y) || !int(d.width) || !int(d.height) || !int(d.views) || d.width < 1 || d.height < 1) {
      this.notice("bad answer", "relay: daemon.pointerAt gave no position; the pointer's place is unknown");
      return false;
    }
    this.at = { x: d.x, y: d.y }; this.display = { width: d.width, height: d.height }; this.views = d.views;
    return true;
  }

  /**
   * A daemon op's error (C11): `unknown op`, `wrong display` and `not connected` (an older daemon) turn the paths off
   * until the next link up, `no display` for 60 s; `busy`, `too many moves`, `disconnected` and the relay's timer
   * change no state. Each text is logged at most once in 5 minutes.
   */
  private pointerError(text: string): void {
    if (text === "unknown op" || text === "wrong display" || text === "not connected") { this.paths = "off"; this.offUntil = 0; }
    else if (text === "no display") { this.paths = "off"; this.offUntil = Date.now() + NO_DISPLAY_OFF_MS; this.at = null; }
    this.notice(`text ${text}`, `relay: the daemon's pointer op: ${text}${this.paths === "off" ? `; the pointer paths are off${this.offUntil ? " for 60 s" : " until the next link up"}` : ""}`);
  }

  /** daemon.pointerAt for the step: the pointer's place, or null (unknown). */
  private async readPointer(): Promise<Pt | null> {
    try {
      const d = await this.bridge.call("daemon.pointerAt");
      return this.readAnswer(d) ? this.at : (this.at = null);
    } catch (e) { this.at = null; this.pointerError((e as Error).message); return null; }
  }

  private pointOf(tab: Tab): LastPoint | null { return tab.targetId ? this.points.get(tab.targetId) ?? null : null; }
  private setPoint(tab: Tab, p: LastPoint | null): void {
    if (!tab.targetId) return;
    if (p) this.points.set(tab.targetId, p); else this.points.delete(tab.targetId);
  }
  /** The page's cover mark (a page with no target id has no point either, so its next pointer event needs no catch-up). */
  private hasCover(tab: Tab): boolean { return !!tab.targetId && this.coverMarks.has(tab.targetId); }
  /** Another page came on top of this one: a new mark, with a number of its own. */
  private setCover(tab: Tab): void { if (tab.targetId) this.coverMarks.set(tab.targetId, ++this.coverCount); }
  /** The number of the page's mark now (0: no mark). */
  private coverOf(tab: Tab): number { return tab.targetId ? this.coverMarks.get(tab.targetId) ?? 0 : 0; }
  /** A client's pointer event goes to Chrome: it consumes the mark that it took, unless its Tab left the model or a later cover set a new mark. */
  private consumeCover(tab: Tab, mark: number): void {
    if (this.tabs.get(tab.id) === tab && tab.targetId && this.coverMarks.get(tab.targetId) === mark) this.coverMarks.delete(tab.targetId);
  }

  /** The hold of a CDP button ends; a step that waits for it goes on. */
  private endHold(tab: Tab): void {
    tab.pressed = false;
    for (const done of tab.released.splice(0)) done();
  }

  /**
   * The tab carries no debugger now: its hold ends, a client's device-metrics override is gone, and the relay's world
   * needs making again. `why` for the stage: "session" when the model detaches it (the client's last session of the tab
   * or its connection ended, or a C10 timeout ended the client's sessions), "tab" when Chrome detached it.
   */
  private detached(tab: Tab, why: DropWhy = "session"): void {
    this.endView(tab.id, "tab_gone");
    this.jobPageDetached(tab);
    this.endHold(tab);
    tab.metrics = false;
    this.stageDrop(tab.id, why);
    this.endTabDownloads(tab.id);
  }

  /**
   * Before a close of the tab and at the end of its last session (C11, the collected keys; review-126 B3): the rest of a
   * collected part goes first, in the tab's gate, within STAGE_FLUSH_MS; then the close or the detach goes. With nothing
   * to flush (no stage: a test's model with `stage: false`; no page of the stage; no part) it gives back null at once,
   * and the caller goes on in the same turn, as with no stage (review-126b R3: an `await` would add one turn, so a
   * client's attach in the same read would find the tab still attached).
   */
  private stageFlush(tab: Tab): Promise<void> | null {
    if (!this.stage || !this.stagePages.has(tab.id)) return null;
    const flushed = this.stage.flush(this.stagePage(tab));
    if (!flushed) return null;
    return (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = await Promise.race([flushed.then(() => false), new Promise<boolean>((r) => { timer = setTimeout(() => r(true), STAGE_FLUSH_MS); })]);
      clearTimeout(timer);
      if (late) this.log(`relay: the input stage: tab ${tab.id}: the rest of a collected part did not go in ${STAGE_FLUSH_MS} ms; the close goes on`);
    })();
  }

  /**
   * The stage forgets a tab that is gone or detached: its action ends and the input lock is free (C11, dialogs: the end of
   * the wait for a close). `ended`: the tab closed (its page ended); else the page can still run (review-131 B1).
   */
  private stageDrop(tabId: number, why: DropWhy, ended = false): void {
    if (why === "tab") this.endView(tabId, "tab_gone");
    if (!this.stage) return;
    this.stage.drop(tabId, why, { ended });
    this.stagePages.delete(tabId);
  }

  /** A new tab that opens a window, or that becomes the active tab of the front page's window, is the front page: it comes on top (C11). */
  private newTabOnTop(tab: Tab, windowId: number, active: boolean): void {
    const ownWindow = ![...this.tabs.values()].some((t) => t !== tab && t.windowId === windowId);
    tab.windowId = windowId;
    if (this.paths !== "on" || !active) return;
    if (ownWindow || windowId === this.frontWindow) {
      if (this.front && this.front !== tab) this.setCover(this.front);
      this.front = tab; this.frontWindow = windowId;
    }
  }

  /**
   * The bookkeeping of a client's call when it is sent to Chrome (C11): a pointer event on the tab's own session sets
   * the page's last point (a wheel more than 2 px from it makes it unknown), a child session's pointer input and touch
   * input make it unknown; a press holds a button until Chrome answered its release; the pointer input in flight; a
   * device-metrics override.
   */
  private tracked(tab: Tab, child: string | undefined, method: string, params: any, call: Promise<unknown>): void {
    if (!this.windowPerPage) return;
    const p = params ?? {};
    // A device-metrics override is in force from its set until its clear; Page's old pair acts as Emulation's (round 4).
    if (!child && (method === "Emulation.setDeviceMetricsOverride" || method === "Page.setDeviceMetricsOverride")) tab.metrics = true;
    if (!child && (method === "Emulation.clearDeviceMetricsOverride" || method === "Page.clearDeviceMetricsOverride")) tab.metrics = false;
    if (!child && VIEWPORT_CALLS.has(method)) this.dropGeo(tab);
    if (TOUCH_INPUT.has(method)) { this.setPoint(tab, null); return; }
    if (!POINTER_INPUT.has(method)) return;
    // A held button counts on any session of the page, a frame's too (review-68 B2): mousePressed until Chrome answered its mouseReleased.
    if (method === "Input.dispatchMouseEvent" && p.type === "mousePressed") tab.pressed = true;
    if (method === "Input.dispatchMouseEvent" && p.type === "mouseReleased") { const end = () => this.endHold(tab); call.then(end, end); }
    // A drop or a cancel of a drag takes the place of the release (Playwright's drag manager sends none): the button is up after it (board ab-t30.12.3, measured).
    // With the stage on or off; only at Chrome's answer with no error (review-138 N1): after an error the button can still be down.
    if (method === "Input.dispatchDragEvent" && (p.type === "drop" || p.type === "dragCancel")) call.then(() => this.endHold(tab), () => {});
    if (child) { this.setPoint(tab, null); return; }
    tab.pointerSent.add(call);
    const done = () => { tab.pointerSent.delete(call); };
    call.then(done, done);
    if (typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      const cur = this.pointOf(tab);
      if (method === "Input.dispatchMouseEvent" && p.type === "mouseWheel") this.setPoint(tab, cur && near(cur, p, POINTER.POINTER_NEAR_PX) ? { x: cur.x, y: cur.y, x11: false } : null);
      else this.setPoint(tab, { x: p.x, y: p.y, x11: false });
    }
  }

  /** Resolve the relay's world on the current main frame without executing code or changing domain state. */
  private async relayWorld(tab: Tab): Promise<number | null> {
    if (!tab.targetId || !tab.attached || this.tabs.get(tab.id) !== tab) return null;
    const w = await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Page.createIsolatedWorld", {
      frameId: tab.targetId, worldName: this.worldName, grantUniversalAccess: false,
    }]);
    if (!Number.isInteger(w?.executionContextId)) return null;
    const id = w.executionContextId as number;
    this.rememberWorld(tab, id);
    tab.worldEvents.add(id);
    return id;
  }

  private rememberWorld(tab: Tab, id: number): void {
    if (tab.worldIds.size < RELAY_WORLD_IDS_MAX) tab.worldIds.add(id);
  }

  /** The current world's events stay hidden; navigation never drops retained refusal candidates (ab-v16.84). */
  private worldEvent(tab: Tab, method: string, params: any): boolean {
    if (method === "Runtime.executionContextCreated" && params?.context?.name === this.worldName) {
      this.rememberWorld(tab, params.context.id);
      tab.worldEvents.add(params.context.id);
      return true;
    }
    if (method === "Runtime.executionContextCreated") tab.worldEvents.delete(params?.context?.id);
    const id = params?.executionContextId;
    if (method === "Runtime.executionContextDestroyed" && tab.worldEvents.has(id)) { tab.worldEvents.delete(id); return true; }
    if ((method === "Debugger.scriptParsed" || method === "Debugger.scriptFailedToParse") && tab.worldEvents.has(id)) return true;
    // These events do not prove that cached contexts are dead. Only the current document's event filter resets.
    if (method === "Runtime.executionContextsCleared" || (method === "Page.frameNavigated" && !params?.frame?.parentId)) tab.worldEvents.clear();
    if (method === "Page.frameResized") this.dropGeo(tab);
    return false;
  }

  /**
   * The geometry read (section 3): one Runtime.evaluate in the relay's own isolated world, only for a bridge tab, one in
   * flight per tab, with no enable and with C10's default wait. Each read first sends Page.createIsolatedWorld on the
   * main frame and evaluates in the id that it returns (review-68 B1: after a cross-site navigation Chromium can give an
   * old id to a page's own world, and the relay sees no context event while no client has Runtime on); when the evaluate
   * names an unknown context (a navigation between the two calls), once more. The relay waits GEOMETRY_WAIT_MS and drops
   * a late answer, which then changes no kept geometry. The relay keeps a read (within the wait, and with no drop event
   * since it started) only when it is usable as a front page's geometry (usable(), no device-metrics
   * override, not minimized, not hidden); any other read, a failed one too, drops the kept one (review-68 N2). A catch-up's
   * own read (`keep` false: the relay does not know its window's state) changes no kept geometry. For a tab that is no
   * bridge tab: the kept geometry, or none. null: no read, or none in time.
   */
  private async geometry(tab: Tab, o: { minimized?: boolean; keep?: boolean } = {}): Promise<Geo | null> {
    if (!tab.targetId || this.tabs.get(tab.id) !== tab) return null;
    // No read of a tab that is no bridge tab (no attach of the relay's own): its last usable geometry, or none.
    if (!tab.attached) return tab.geo;
    if (tab.geoReading) return null;
    tab.geoReading = true;
    const target = { tabId: tab.id }, drops = tab.geoDrops;
    const read = (async () => {
      for (let tryNo = 0; tryNo < 2; tryNo++) {
        const id = await this.relayWorld(tab);
        if (id === null) return null;
        tab.worldEvents = new Set([id]);
        try {
          // disableBreaks: the client and the relay share the tab's debugger session, so a client's breakpoint (its
          // condition, a logpoint), instrumentation breakpoint or pause would run its code in the relay's world before
          // the read (review-72 B1).
          const r = await this.bridge.call("debugger.sendCommand", [target, "Runtime.evaluate", { expression: GEO_EXPRESSION, contextId: id, returnByValue: true, disableBreaks: true }]);
          return geoOf(r?.result?.value);
        } catch (e) {
          // A navigation between the two calls took the world: an evaluate that names an unknown context. Once more.
          if (!/context/i.test((e as Error).message)) throw e;
        }
      }
      return null;
    })().catch(() => null).finally(() => { tab.geoReading = false; });
    const r = await this.within(GEOMETRY_WAIT_MS, read);
    if (r === TIMEOUT) return null; // a late answer changes nothing (it is dropped)
    // The read keeps or drops the kept geometry only when no drop event came after it started (round 3 of PR #68).
    if (o.keep !== false && drops === tab.geoDrops) tab.geo = r && this.usableFor(r, tab, { minimized: o.minimized, front: true }) ? r : null;
    return r;
  }

  /** A drop event of the kept geometry (a window event that the relay sees): it goes, and a read in flight keeps nothing. */
  private dropGeo(tab: Tab): void {
    tab.geo = null;
    tab.geoDrops++;
  }

  /** The geometry gives the window's real viewport (section 3): no device-metrics override, not minimized; the front page not hidden. */
  private usableFor(g: Geo | null, tab: Tab, o: { minimized?: boolean; front?: boolean } = {}): g is Geo {
    return usable(g, this.display) && !tab.metrics && !o.minimized && !(o.front && g.vis === "hidden");
  }

  /** Why a geometry is not usable, for the step's log line (sizes and ratios only, never a point). */
  private unusable(g: Geo | null, tab: Tab, o: { minimized?: boolean; front?: boolean } = {}): string {
    if (!g) return tab.geoReading ? "a read in flight" : tab.attached ? "no read" : "no bridge tab, and no cached geometry";
    if (tab.metrics) return "a device-metrics override";
    if (o.minimized) return "minimized";
    if (o.front && g.vis === "hidden") return "hidden";
    if (g.dpr !== 1 || g.scale !== 1) return `ratio ${g.dpr}, scale ${g.scale}`;
    if (!this.display || g.sw !== this.display.width || g.sh !== this.display.height) return `screen ${g.sw} x ${g.sh}`;
    return `viewport ${g.iw} x ${g.ih}`;
  }

  /** A display point recorded as a page's last point (an X record), or unknown when it is outside its viewport. */
  private mark(tab: Tab, g: Geo | null, d: Pt): void {
    const p = this.usableFor(g, tab) ? toPage(g, d) : null;
    this.setPoint(tab, p ? { x: p.x, y: p.y, x11: true } : null);
  }

  private async within<T>(ms: number, p: Promise<T>): Promise<T | typeof TIMEOUT> {
    let timer: NodeJS.Timeout | undefined;
    try { return await Promise.race([p, new Promise<typeof TIMEOUT>((r) => { timer = setTimeout(() => r(TIMEOUT), Math.max(0, ms)); })]); }
    finally { clearTimeout(timer); }
  }

  /**
   * The activation step with the paths on (section 3; C11): (1) read the tab and its window; (2) decide by the front
   * page; (3) wait and hold, only when a path can play; (4) plan; (5) play; (6) record; (7) bring the page forward,
   * then open the front page's gate. Each part has its limit; the input goes after the step (the chain).
   */
  private async step(tab: Tab, kind: StepKind, bring?: () => Promise<unknown>): Promise<void> {
    const t0 = Date.now();
    // Steps 1 and 2.
    let read: { t: any; w: any } | typeof TIMEOUT;
    // The limit's own timer decides that the limit ended, not a second clock read: Node can end the timer a little
    // before Date.now() - t0 shows ACTIVATE_MAX_MS (board ab-b84.28).
    let failed = false;
    try {
      read = await this.within(ACTIVATE_MAX_MS, (async () => {
        const t = await this.bridge.call("tabs.get", [tab.id]);
        return { t, w: await this.bridge.call("windows.get", [t.windowId]) };
      })());
    } catch (e) { read = TIMEOUT; failed = true; this.log(`relay: the activation of tab ${tab.id} failed: ${(e as Error).message}`); }
    if (read === TIMEOUT) {
      if (!failed) this.log(`relay: the activation of tab ${tab.id} took more than ${ACTIVATE_MAX_MS} ms; the input goes on`);
      // These explicit client raises still go after failed reads; keep the leaving page's catch-up mark.
      if (kind !== "input" && this.front && this.front !== tab) this.setCover(this.front);
      this.front = null; this.frontWindow = null;
      // The client's own call still goes, as with the paths off.
      if (kind === "bringToFront") await this.within(ACTIVATE_MAX_MS, bring!().catch(() => {}));
      // Step 7's one ACTIVATE_MAX_MS (review-68 N3): a receiver that does not answer holds the chain no longer.
      if (kind === "activateTarget" && await this.within(ACTIVATE_MAX_MS, this.bridge.call("tabs.update", [tab.id, { active: true }])) === TIMEOUT)
        this.log(`relay: the activation of tab ${tab.id} took more than ${ACTIVATE_MAX_MS} ms; the input goes on`);
      return;
    }
    const { t, w } = read;
    if (Number.isInteger(t.windowId)) tab.windowId = t.windowId;
    const front = this.front && this.tabs.get(this.front.id) === this.front ? this.front : null;
    const comes = !!front && (kind === "activateTarget" ? !t.active && t.windowId === this.frontWindow : front !== tab);
    // With the front page unknown, today's focus rule decides, with no path. A page becomes the front page (and gets a
    // record) only by a raise that the relay sends: windows.update for an input, the client's Page.bringToFront. A
    // window that has the focus can lie under a newer window (review-68 N1), and a tab switch raises no window.
    const raises = front ? comes : kind === "input" ? !w.focused : kind === "bringToFront";
    // A path can play when a page comes under the pointer and both last points are known; S and T are read again after step 3.
    const canPlay = comes && !!this.pointOf(front!) && !!this.pointOf(tab);
    let release: (() => void) | null = null, why = !front ? "the front page is unknown" : !canPlay ? "a last point is unknown" : "";
    let outcome: Outcome = { kind: "none" };
    let gF: Geo | null = null, gT: Geo | null = null, played = 0;
    try {
      if (canPlay) {
        // Step 3.
        const held = await this.waitAndHold(front!, tab);
        release = held.release;
        why = held.why ?? "";
        // S and T after the waits: Chrome's points (a catch-up or the pointer input in flight can have moved them).
        const S = this.pointOf(front!), T = this.pointOf(tab);
        if (held.ok && (!S || !T)) why = "a last point is unknown";
        if (held.ok && S && T) {
          // Step 4.
          let plan: Plan | typeof TIMEOUT;
          try { plan = await this.within(POINTER.POINTER_READ_WAIT_MS, this.plan(front!, tab, S, T, w)); } catch { plan = TIMEOUT; }
          if (plan === TIMEOUT) why = "the reads of step 4 took too long";
          else {
            gF = plan.gF; gT = plan.gT;
            if (plan.atIsT) outcome = { kind: "atIsT", T };
            else if (!plan.move) why = plan.why ?? "no plan";
            else {
              // Step 5.
              const p0 = Date.now();
              outcome = await this.play(plan.move, plan.Td!);
              played = Date.now() - p0;
              if (outcome.kind === "refused") why = `the daemon answered ${outcome.text}`;
            }
          }
        }
      }
      // Step 6: the X records.
      if (comes || (!front && raises)) await this.record(tab, front, outcome, gF, gT, w?.state === "minimized");
      // Step 7.
      // Chrome resets movement on the covered page's next event even when no X path changed its client point.
      // Mark before the raise: a failed or timed-out answer can still have raised the window.
      if (comes) this.setCover(front!);
      const raised = await this.raise(tab, kind, t, w, comes, bring);
      if (raised && (comes || (!front && raises))) { this.front = tab; this.frontWindow = tab.windowId; }
      else if (!raised) { this.front = null; this.frontWindow = null; }
    } finally {
      release?.();
    }
    if (this.pointerLog) {
      const what = outcome.kind === "ok" || outcome.kind === "moved" || outcome.kind === "failed" ? `a path of ${outcome.points} points, ${outcome.kind === "ok" ? "ok" : outcome.kind === "moved" ? "pointer moved" : outcome.text} in ${played} ms`
        : outcome.kind === "atIsT" ? "no path needed (at is T)" : comes ? `no path (${why || outcome.kind})` : front ? "no page comes under the pointer" : "no path (the front page is unknown)";
      this.log(`relay: step ${kind} of tab ${tab.id}: ${what}; ${Date.now() - t0} ms`);
    }
  }

  /**
   * Step 3, within one ACTIVATE_MAX_MS: when the front page holds a button, wait for its release (no path when its tab's
   * next call waits in the activation chain, also when that comes during the wait: its release would wait behind this
   * step), wait for a catch-up that runs in it, chain its gate on its old gate (its later calls wait behind the step),
   * then wait for both pages' pointer input in flight.
   */
  private async waitAndHold(front: Tab, tab: Tab): Promise<{ ok: boolean; why?: string; release: (() => void) | null }> {
    const end = Date.now() + ACTIVATE_MAX_MS;
    const gated = () => front.chainSteps > 0;
    for (;;) {
      if (front.pressed && gated()) return { ok: false, why: "the front page holds a button and its next call waits in the activation chain", release: null };
      if (Date.now() >= end) return { ok: false, why: "step 3 reached its limit", release: null };
      if (front.pressed) {
        // One wait on the page at a time (review-68 N4): a wait that ends by its time takes itself out.
        await new Promise<void>((r) => {
          const done = () => { clearTimeout(timer); const i = front.released.indexOf(done); if (i >= 0) front.released.splice(i, 1); r(); };
          const timer = setTimeout(done, Math.min(25, end - Date.now()));
          front.released.push(done);
        });
        continue;
      }
      if (front.catchUp) {
        try { if (await this.within(Math.min(25, end - Date.now()), front.catchUp) === TIMEOUT) continue; } catch { /* its end */ }
        continue;
      }
      break;
    }
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const old = front.gate;
    this.behind(front, old ? Promise.all([old, held]).then(() => {}) : held);
    const inFlight = [...front.pointerSent, ...tab.pointerSent];
    if (inFlight.length && await this.within(end - Date.now(), Promise.allSettled(inFlight)) === TIMEOUT) return { ok: false, why: "pointer input in flight has no answer", release };
    return { ok: true, release };
  }

  /** Step 4: both geometries, `at` when it is unknown, the mapping, the checks, and the path from S to T. */
  private async plan(front: Tab, tab: Tab, S: Pt, T: Pt, w: any): Promise<Plan> {
    const [gF, gT] = await Promise.all([this.geometry(front), this.geometry(tab, { minimized: w?.state === "minimized" })]);
    const base = { gF, gT };
    if (!this.usableFor(gF, front, { front: true })) return { ...base, why: `the front page's geometry is not usable (${this.unusable(gF, front, { front: true })})` };
    if (!this.usableFor(gT, tab, { minimized: w?.state === "minimized" })) return { ...base, why: `the entering page's geometry is not usable (${this.unusable(gT, tab, { minimized: w?.state === "minimized" })})` };
    if (!this.at) await this.readPointer();
    if (!this.at || !this.display) return { ...base, why: "the pointer's place is unknown" };
    const rect = clampRect(gF), Sd = toDisplay(gF, S), Td = toDisplay(gT, T);
    if (!insideRect(rect, Sd) || !insideRect(rect, Td)) return { ...base, why: "S or T is outside the front page's content box" };
    // Build point 2: with at already at T no op runs, so once the live view exists (views above 0) the pointer is read first.
    if (this.at.x === Td.x && this.at.y === Td.y && this.views > 0) await this.readPointer();
    if (!this.at) return { ...base, why: "the pointer's place is unknown" };
    if (this.at.x === Td.x && this.at.y === Td.y) return { ...base, atIsT: true, Td };
    const path = await planPath(Sd, Td, { clamp: rect, random: this.random, person: this.person });
    if (!path) return { ...base, why: "the path does not fit the limits" };
    const move: Move = { at: this.at, from: Sd, path, width: this.display.width, height: this.display.height, notAfter: notAfter(), views: this.views };
    if (moveProblem([move], monotonicMs()) !== null) return { ...base, why: "the move does not pass C10's checks" };
    return { ...base, move, Td };
  }

  /** Step 5: daemon.movePointer, waited at most its wait (the bridge's timer of the relay). */
  private async play(move: Move, Td: Pt): Promise<Outcome> {
    const points = move.path.length;
    const pos = (d: any) => (d && Number.isInteger(d.x) && Number.isInteger(d.y) ? { x: d.x as number, y: d.y as number } : null);
    try {
      const d = await this.bridge.call("daemon.movePointer", [move], { wait: moveWait(move.path) });
      const end = pos(d);
      if (!end) { this.at = null; return { kind: "failed", text: "no position", points }; }
      this.at = end;
      if (Number.isInteger(d.views)) this.views = d.views;
      if (end.x !== Td.x || end.y !== Td.y) this.notice("end", `relay: a path ended ${Math.round(Math.hypot(end.x - Td.x, end.y - Td.y))} px from its target`);
      return { kind: "ok", end, points };
    } catch (e) {
      const text = (e as Error).message, data = e instanceof BridgeError ? e.data as any : undefined;
      const end = text === "pointer moved" ? pos(data) : null;
      if (end) {
        this.at = end;
        if (Number.isInteger(data.views)) this.views = data.views;
        this.notice("text pointer moved", "relay: the daemon's pointer op: pointer moved");
        return { kind: "moved", end, points };
      }
      this.pointerError(text);
      if (FAILED_PATH.has(text)) { this.at = null; return { kind: "failed", text, points }; }
      return { kind: "refused", text };
    }
  }

  /**
   * Step 6, the X records: on ok the answered position is both pages' last point; with at at T, T; on pointer moved the
   * position is at and the entering page's point, and the front page's is unknown. After a failed path (finding F:
   * every not now), and in each other step that brings a page under the pointer with no path, a read of the pointer
   * gives at and the entering page's point, and after a failed path the front page's too; a failed read leaves them unknown.
   */
  private async record(tab: Tab, front: Tab | null, o: Outcome, gF: Geo | null, gT: Geo | null, minimized = false): Promise<void> {
    if (o.kind === "ok") { if (front) this.mark(front, gF, o.end); this.mark(tab, gT, o.end); return; }
    if (o.kind === "atIsT") { this.setPoint(tab, { x: o.T.x, y: o.T.y, x11: true }); return; }
    if (o.kind === "moved") { this.mark(tab, gT, o.end); if (front) this.setPoint(front, null); return; }
    const failed = o.kind === "failed";
    const work = (async () => {
      const p = await this.readPointer();
      if (!p) { this.setPoint(tab, null); if (failed && front) this.setPoint(front, null); return; }
      const [ft, tt] = await Promise.all([failed && front ? (gF ? Promise.resolve(gF) : this.geometry(front)) : Promise.resolve(null), gT ? Promise.resolve(gT) : this.geometry(tab, { minimized })]);
      this.mark(tab, tt, p);
      if (failed && front) this.mark(front, ft, p);
    })();
    try {
      if (await this.within(POINTER.POINTER_READ_WAIT_MS, work) === TIMEOUT) { this.setPoint(tab, null); if (failed && front) this.setPoint(front, null); }
    } catch { this.setPoint(tab, null); }
  }

  /**
   * Step 7, within ACTIVATE_MAX_MS: tabs.update and windows.update (with focused true also to a focused window when the
   * page comes under the pointer), the client's own Page.bringToFront, or the tabs.update of Target.activateTarget.
   * After the limit, no tabs.update and no windows.update. False when the raise reached its limit or failed.
   */
  private async raise(tab: Tab, kind: StepKind, t: any, w: any, comes: boolean, bring?: () => Promise<unknown>): Promise<boolean> {
    let gaveUp = false, error: unknown;
    const work = (async () => {
      if (kind === "bringToFront") { await bring!(); return; }
      if (kind === "activateTarget") { await this.bridge.call("tabs.update", [tab.id, { active: true }]); return; }
      if (!t.active && !gaveUp) await this.bridge.call("tabs.update", [tab.id, { active: true }]);
      if ((comes || !w.focused) && !gaveUp) await this.bridge.call("windows.update", [t.windowId, { focused: true }]);
    })().catch((e) => { error = e; });
    const r = await this.within(ACTIVATE_MAX_MS, work);
    if (r === TIMEOUT) { gaveUp = true; this.log(`relay: the activation of tab ${tab.id} took more than ${ACTIVATE_MAX_MS} ms; the input goes on`); return false; }
    if (error === undefined) return true;
    if (kind === "activateTarget") throw error;
    if (kind === "input") this.log(`relay: the activation of tab ${tab.id} failed: ${(error as Error).message}`);
    return false;
  }

  /**
   * The catch-up of a client's pointer event (C11), decided when the event leaves the tab's gate, against the page's
   * point at that time: after an X record or cover, a move more than 50 px from it, or a press or wheel more than 2 px from it;
   * never while the page holds a button, and none while the tab has catch-up moves without an answer.
   */
  private catchUpOf(tab: Tab, method: string, params: any): { from: Pt; to: Pt; move: boolean } | null {
    // With the stage on, the catch-up is the stage's path (C11): the stage's next path starts at the recorded point.
    // The build switch is on (board ab-t30.24), so this catch-up runs only in a test's model with `stage: false`
    // (review-144 N3).
    if (this.stage || !this.windowPerPage || this.paths !== "on" || !POINTER_INPUT.has(method) || this.tabs.get(tab.id) !== tab) return null;
    const pt = this.pointOf(tab), p = params ?? {};
    if (!pt || (!pt.x11 && !this.hasCover(tab)) || typeof p.x !== "number" || typeof p.y !== "number" || tab.pressed || tab.unanswered > 0) return null;
    const type = String(p.type);
    const move = type === "mouseMoved" || type === "dragEnter" || type === "dragOver";
    if (!move && type !== "mousePressed" && type !== "mouseWheel" && type !== "drop") return null;
    return near(pt, p, move ? POINTER.POINTER_STEP_MAX_PX : POINTER.POINTER_NEAR_PX) ? null : { from: { x: pt.x, y: pt.y }, to: { x: p.x, y: p.y }, move };
  }

  /**
   * The catch-up: CDP mouseMoved events (no button) along a path of the same generator from the recorded point to the
   * event's point, with C10's path limits (else none). For a move, the client's move is the path's last step; for another
   * event, the path ends with a move at its point. When a move is due while CATCH_UP_MAX_UNANSWERED of the tab's moves
   * have no answer (a page with an open dialog answers none), it stops (counted and logged: review-63e note D).
   */
  private async catchUp(tab: Tab, from: Pt, to: Pt, move: boolean): Promise<void> {
    const t0 = Date.now();
    // The page's content box (its last usable geometry, else a read now): no catch-up move over a scrollbar.
    let g: Geo | null = tab.geo;
    if (!g) try { g = await this.geometry(tab, { keep: false }); } catch { g = null; }
    const clamp = usable(g, this.display) ? contentRect(g) : null;
    let path: PathPoint[] | null = null;
    try { path = await planPath(from, to, { random: this.random, clamp, keepEnd: true, person: this.person }); } catch { path = null; }
    if (!path) { this.notice("catch-up limits", "relay: a catch-up does not fit the path's limits; the event goes as it is"); return; }
    const moves = move ? path.slice(0, -1) : path;
    let t = 0, sent = 0;
    for (const p of moves) {
      t += p.dt;
      await sleep(t0 + t - Date.now());
      if (this.tabs.get(tab.id) !== tab || !tab.attached) return;
      if (tab.unanswered >= CATCH_UP_MAX_UNANSWERED) {
        this.catchUpStops++;
        this.log(`relay: a catch-up in tab ${tab.id} stopped at ${CATCH_UP_MAX_UNANSWERED} unanswered moves after ${sent} moves (${this.catchUpStops} since the relay's start)`);
        return;
      }
      tab.unanswered++;
      const params = { type: "mouseMoved", x: p.x, y: p.y, button: "none", buttons: 0 };
      const call = this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Input.dispatchMouseEvent", params]);
      const done = () => { tab.unanswered--; };
      call.then(done, done);
      this.tracked(tab, undefined, "Input.dispatchMouseEvent", params, call);
      sent++;
    }
    if (move) await sleep(t0 + t + path[path.length - 1].dt - Date.now());
    if (this.pointerLog) this.log(`relay: catch-up in tab ${tab.id}: ${sent} moves in ${Date.now() - t0} ms`);
  }

  /**
   * Each URL that a main frame of a tab of a scope committed (a tabs.onUpdated whose changeInfo has `url`; a title or a
   * status change is none), never one of a hidden tab: a repo profile's origins (src/service/travel/origins.ts; the Mac
   * profiles design, 6.2).
   */
  onCommitted(fn: (url: string) => void): void { this.committedListeners.add(fn); }

  // ------------------------------------------------------------------ the sign-in act (C11; board ab-v16.97.4)

  /** The service gives the model its sign-in act: from then on the model answers AgentBrowser.signIn and signIns. */
  setSignIns(host: SignInHost | null): void { this.signInHost = host; }

  /** The service's part of the job window (C11): without it a job's Target.createTarget fails. */
  setJobWindow(port: JobWindowPort | null): void { this.jobPort = port; }

  /** C11, the switches on the Mac: the bounds of each agent's window of the relay, null for none. */
  setWindowBounds(fn: () => { width: number; height: number } | null): void { this.windowBounds = fn; }

  /** createData with the switches' place and size, when the Chrome has no switch and it names none of its own. */
  private bounded(data: Record<string, unknown>): Record<string, unknown> {
    const b = this.windowBounds();
    if (!b || ["left", "top", "width", "height", "state"].some((k) => Object.hasOwn(data, k))) return data;
    return { ...data, left: 0, top: 0, width: b.width, height: b.height };
  }

  private jobConn(c: Conn): boolean { return c.admission === "remote" && this.jobScope(c.scope); }
  /** The scope of a triggered job (C13: `jobs/<kind>`, a box that no remote item may name), also with no job window. */
  private jobScope(scope: string): boolean { return this.remoteScopes && scope.startsWith(JOB_SCOPE_PREFIX); }

  /** The count of the private windows that opened: a left job window is gone after one more (C10, the job window). */
  privateOpens(): number { return this.privateOpened; }

  /** Tests: whether the model holds a tab as a job tab. */
  isJobTab(tabId: number): boolean { return this.jobTabs.has(tabId); }

  /**
   * C11, a job tab on the Mac: its mouse input goes around the stage. Measured (the Mac Studio, Google Chrome 158,
   * 2026-12-13): the minimized job window draws no frames, and a path of the stage in its tab stopped at 8 moves
   * without an answer.
   */
  private plainJobInput(tab: Tab, method: string): boolean {
    if (method !== "Input.dispatchMouseEvent" || !this.jobPort?.minimized || !this.jobTabs.has(tab.id)) return false;
    if (!this.plainJobTabs.has(tab)) {
      this.plainJobTabs.add(tab);
      this.log(`relay: the input stage: tab ${tab.id} is a job tab on the Mac: its mouse input goes as the job sends it`);
    }
    return true;
  }

  /**
   * C11, the job window: C10's windows.create with the mark `job` (on the Mac `minimized`), whose first tab is the job's
   * tab. The receiver's refusals (`another private window is open`, `not allowed in incognito`, `no list for this scope`)
   * reach the client as they are; an answer that is no incognito window with a tab, and a link change, fail the call.
   */
  private async jobWindow(c: Conn, url: string | null): Promise<Tab> {
    const link = this.link;
    this.jobOpening++;
    let w: any;
    // Chrome 158 shows a window of focused false through ShowInactive(), which ignores state (the job window design, 12),
    // and a window switch makes each new window normal: no focused only for a Chrome with no switch, where Show() minimizes.
    const mac = this.jobPort!.minimized, focusFree = mac && this.jobPort!.focusFree?.() === true;
    const data = !mac ? { url: "about:blank", incognito: true, focused: false }
      : focusFree ? { url: "about:blank", incognito: true, state: "minimized" } : { url: "about:blank", incognito: true, focused: false, state: "minimized" };
    try { w = await this.bridge.call("windows.create", [data, c.scope, "job"]); }
    finally { this.jobOpening--; }
    if (link !== this.link) throw new Error(JOB_WINDOW_TEXT.link);
    const first = Array.isArray(w?.tabs) ? w.tabs[0] : undefined;
    if (w?.incognito !== true || !Number.isInteger(first?.id)) throw new Error(JOB_WINDOW_TEXT.notIncognito);
    this.privateOpened++;
    if (Number.isInteger(w.id)) this.jobWindows.set(c.scope, { id: w.id, tabs: new Set(), pending: 0, over: false });
    if (mac) { this.jobKey = jobPageKey(); this.jobScript = jobPageScript(this.jobKey); this.stopJobPolls(); }
    this.jobPort!.opened?.(c.scope);
    if (this.noListFor(c.scope)) throw new Error(NO_LIST_FOR_SCOPE);
    this.hiddenTabs.delete(first.id);
    this.jobTabs.add(first.id);
    const tab = this.tabOf(first.id);
    if (Number.isInteger(first.windowId)) this.newTabOnTop(tab, first.windowId, true);
    tab.scope = c.scope; tab.claimed = true; tab.navigateTo = url;
    if (this.conns.has(c)) tab.owner = c;
    await this.seenEvent(tab);
    tab.targetId ??= await this.targetIdOf(tab.id);
    return tab;
  }

  /** A job page's first run or navigation on the Mac, before which the page script must be in. */
  private jobPageDue(tab: Tab, child: string | undefined, method: string): boolean {
    if (!this.jobPort?.minimized || this.jobKey === null || tab.scope === null || !this.jobScope(tab.scope)) return false;
    if (child !== undefined && !this.frameSessions.has(child)) return false;
    return method === "Runtime.runIfWaitingForDebugger" || (method === "Page.navigate" && child === undefined);
  }

  /**
   * The page script on the target, once, then its queue's poll (C11, the job page's new windows on the Mac). No
   * Runtime.enable and no Runtime.addBinding: C11 sends no Runtime.enable of the relay's own, a well-known detection
   * signal, and a binding's events need it.
   */
  private installJobPage(tab: Tab, child: string | undefined): Promise<boolean> {
    const key = `${tab.id}:${child ?? ""}:${this.jobKey}`;
    let p = this.jobPageInstalls.get(key)?.p;
    if (!p) {
      const target = child ? { tabId: tab.id, sessionId: child } : { tabId: tab.id };
      const source = this.jobScript;
      p = (async () => {
        await this.ensureAttached(tab);
        await this.bridge.call("debugger.sendCommand", [target, "Page.addScriptToEvaluateOnNewDocument", { source, runImmediately: true }]);
        this.startJobPoll(tab, child);
        return true;
      })().catch((e) => { this.log(`relay: ${JOB_WINDOW_TEXT.pageScript} in tab ${tab.id}: ${(e as Error).message}`); return false; });
      this.jobPageInstalls.set(key, { scope: tab.scope!, p });
    }
    return p;
  }

  private startJobPoll(tab: Tab, child: string | undefined): void {
    const k = `${tab.id}:${child ?? ""}`, p = this.jobPolls.get(k);
    if (p?.tab === tab) p.lapsed = false;
    else this.jobPolls.set(k, { tab, child, busy: false, lapsed: false, queue: null, failing: false });
    this.jobPollTimer ??= setInterval(() => { for (const k of [...this.jobPolls.keys()]) void this.pollJobPage(k); }, JOB_POLL_MS);
    this.jobPollTimer.unref?.();
  }

  private stopJobPolls(match?: (k: string, p: JobPoll) => boolean): void {
    for (const [k, p] of [...this.jobPolls]) if (!match || match(k, p)) this.jobPolls.delete(k);
    if (this.jobPolls.size === 0 && this.jobPollTimer) { clearInterval(this.jobPollTimer); this.jobPollTimer = null; }
  }

  /**
   * A detach of a job page's tab (C11, the job page's new windows on the Mac): Chrome drops the scripts of a debugger
   * session with it, so the script goes in again before the next read after the re-attach, and before the job's next
   * navigation; the frames' sessions end with it.
   */
  private jobPageDetached(tab: Tab): void {
    for (const k of [...this.jobPageInstalls.keys()]) if (k.startsWith(`${tab.id}:`)) this.jobPageInstalls.delete(k);
    this.stopJobPolls((k) => k.startsWith(`${tab.id}:`) && k !== `${tab.id}:`);
    const p = this.jobPolls.get(`${tab.id}:`);
    if (p) p.lapsed = true;
  }

  /** The job's end (its connection's close or its scope's end): the relay keeps nothing of its window, scripts, placeholders and polls. */
  private jobEnded(scope: string): void {
    this.jobWindows.delete(scope);
    for (const [k, v] of [...this.jobPageInstalls]) if (v.scope === scope) this.jobPageInstalls.delete(k);
    for (const [k, v] of [...this.jobPlaceholders]) if (v.scope === scope) this.jobPlaceholders.delete(k);
    for (const [k, v] of [...this.jobQueues]) if (v.scope === scope) this.jobQueues.delete(k);
    this.stopJobPolls((_, p) => p.tab.scope === scope);
  }

  /**
   * One read of a job page's queue: Runtime.evaluate in its main world, returnByValue, with no context id. It names the
   * last entry that the relay received from the page's queue, so the script keeps an entry until a read after its
   * answer; an entry that comes again (an answer that never reached the relay, a frame's new session) goes once.
   */
  private async pollJobPage(k: string): Promise<void> {
    const p = this.jobPolls.get(k), key = this.jobKey;
    if (!p || p.busy || key === null) return;
    if (this.tabs.get(p.tab.id) !== p.tab) { this.stopJobPolls((x) => x === k); return; }
    // A transient detach pauses the reads; the poll ends with the tab or the job.
    if (!p.tab.attached) return;
    p.busy = true;
    try {
      if (p.lapsed) { p.lapsed = false; await this.installJobPage(p.tab, p.child); }
      const target = p.child ? { tabId: p.tab.id, sessionId: p.child } : { tabId: p.tab.id };
      const last = p.queue === null ? undefined : this.jobQueues.get(`${p.tab.id}:${p.queue}`)?.n;
      const ack = p.queue !== null && last !== undefined ? [p.queue, last] as const : null;
      const r = await this.bridge.call<any>("debugger.sendCommand", [target, "Runtime.evaluate", { expression: jobPagePoll(key, ack), returnByValue: true }], { wait: JOB_POLL_WAIT_MS });
      p.failing = false;
      const read = jobPageRead(r?.result?.value);
      if (read === null) return;
      p.queue = read.q;
      const q = `${p.tab.id}:${read.q}`;
      for (let i = 0; i < read.e.length; i++) {
        const seen = this.jobQueues.get(q), entry = read.e[i];
        if (seen !== undefined && read.n + i <= seen.n) continue;
        this.jobQueues.set(q, { scope: p.tab.scope ?? "", n: read.n + i });
        if (entry !== null) await this.onJobPage(p.tab, p.child, entry);
      }
    } catch {
      // A page between documents, held or in a dialog, or an answer that never came: the next read tries again.
      if (!p.failing) { p.failing = true; this.log(JOB_PAGE_TEXT.readFailed(p.tab.id)); }
    } finally { p.busy = false; }
  }

  /** A message of the page script's queue (C11, the job page's new windows on the Mac). */
  private async onJobPage(tab: Tab, child: string | undefined, entry: string): Promise<void> {
    const msg = jobPageMessage(entry);
    if (msg === null || tab.scope === null) return;
    const job = this.jobWindows.get(tab.scope);
    if (!job || job.over) return;
    if (msg.t === "file") {
      const owner = tab.owner;
      if (owner && this.conns.has(owner)) owner.event(undefined, JOB_FILE_EVENT, "data" in msg ? { targetId: tab.targetId, data: msg.data } : { targetId: tab.targetId, error: msg.error });
      return;
    }
    const key = `${tab.id}:${child ?? ""}:${msg.doc}:${msg.id}`;
    let ph = this.jobPlaceholders.get(key);
    if (msg.t === "open" || msg.t === "download") {
      ph = { scope: tab.scope, tab: null, creating: null, closed: false, download: msg.t === "download" };
      this.jobPlaceholders.set(key, ph);
      if (msg.url) this.placeholderNav(tab, job, ph, msg.url);
      return;
    }
    if (msg.t === "nav") {
      if (!ph) { ph = { scope: tab.scope, tab: null, creating: null, closed: false }; this.jobPlaceholders.set(key, ph); }
      this.placeholderNav(tab, job, ph, msg.url);
      return;
    }
    if (msg.t === "close") {
      if (!ph || ph.closed) return;
      ph.closed = true;
      const t = ph.tab ?? await ph.creating;
      if (t) await this.bridge.call("tabs.remove", [t.id]).catch(() => {});
      return;
    }
    if (msg.t === "refused") {
      this.log(JOB_PAGE_TEXT.refused(tab.scope, msg.why));
      this.jobOver(tab, job, msg.why === "its length" ? JOB_PAGE_TEXT.longWhat : JOB_PAGE_TEXT.refusedWhat);
      return;
    }
    this.jobOver(tab, job, msg.what);
  }

  /** The job ends `popup_not_supported` (C13): the job's connection hears it, and no more tab opens for the job. */
  private jobOver(tab: Tab, job: JobWindow, what: string): void {
    job.over = true;
    const owner = tab.owner;
    if (owner && this.conns.has(owner)) owner.event(undefined, JOB_POPUP_EVENT, { what });
  }

  private placeholderNav(opener: Tab, job: JobWindow, ph: JobPlaceholder, url: string): void {
    if (ph.closed) return;
    // C11's layer 1, as for a client's Page.navigate (jobPageMessage refused the other schemes). The job goes on (C13).
    if (offList("Page.navigate", { url }, this.ended.has(ph.scope) ? null : this.entriesOf(ph.scope), null, this.addressesOf(ph.scope)) !== null) {
      this.log(JOB_PAGE_TEXT.refused(ph.scope, "off the list"));
      return;
    }
    const go = async (t: Tab | null) => {
      if (!t || this.tabs.get(t.id) !== t || this.jobWindows.get(ph.scope) !== job) return;
      t.navigateTo = url;
      t.referrer = await this.referrerOf(opener);
      await this.navigate(t);
    };
    if (ph.tab) { void go(ph.tab); return; }
    if (ph.creating) { void ph.creating.then(go); return; }
    if (job.tabs.size + job.pending >= JOB_POPUP_TABS) {
      this.log(JOB_PAGE_TEXT.cap(ph.scope, JOB_POPUP_TABS));
      for (const [k, p] of [...this.jobPlaceholders]) if (p.scope === ph.scope) this.jobPlaceholders.delete(k);
      this.jobOver(opener, job, JOB_PAGE_TEXT.capWhat(JOB_POPUP_TABS));
      return;
    }
    ph.creating = this.jobBackgroundTab(opener, job, url, ph.download === true).then((t) => { ph.tab = t; return t; }, (e) => {
      this.log(`relay: a background tab of scope ${opener.scope} did not open: ${(e as Error).message}`);
      return null;
    });
  }

  private async referrerOf(tab: Tab): Promise<string | null> {
    const t = await this.bridge.call<any>("tabs.get", [tab.id]).catch(() => null);
    const u = typeof t?.url === "string" ? t.url : "";
    return /^https?:/.test(u) ? u : null;
  }

  /**
   * The job's background tab for a page's new window (C10's tabs.create in the job window, active false, with the opener
   * as openerTabId): shown to the job's connection as a tab that the opener opened, held until the job lets it run, and
   * navigated after the page script is in.
   */
  private async jobBackgroundTab(opener: Tab, job: JobWindow, url: string, download: boolean): Promise<Tab> {
    const scope = opener.scope!;
    job.pending++;
    const referrer = await this.referrerOf(opener);
    const flight = (async () => {
      let created: any;
      try { created = await this.bridge.call<any>("tabs.create", [{ url: "about:blank", active: false, windowId: job.id, openerTabId: opener.id }, scope]); }
      finally { job.pending--; }
      if (Number.isInteger(created?.id) && !this.removedTabs.has(created.id)) job.tabs.add(created.id);
      if (this.noListFor(scope)) throw new Error(NO_LIST_FOR_SCOPE);
      const tab = this.tabOf(created.id);
      this.hiddenTabs.delete(tab.id);
      this.jobTabs.add(tab.id);
      tab.scope = scope; tab.claimed = true; tab.navigateTo = url; tab.referrer = referrer; tab.opener = opener.id;
      if (opener.owner && this.conns.has(opener.owner)) tab.owner = opener.owner;
      await this.seenEvent(tab);
      tab.targetId ??= await this.targetIdOf(tab.id);
      return tab;
    })();
    this.creating.add(flight);
    let tab: Tab;
    try { tab = await flight; } finally { this.creating.delete(flight); }
    // Before the attach, so the job's hold knows the tab before its first response.
    if (download && tab.owner && this.conns.has(tab.owner) && tab.targetId) tab.owner.event(undefined, JOB_DOWNLOAD_TAB_EVENT, { targetId: tab.targetId });
    await this.announce(tab);
    const c = tab.owner;
    // A connection that does not wait for a new target's run gets the tab navigated at once, the script first.
    if (tab.navigateTo && this.jobWindows.get(scope) === job && !(c && c.autoAttach && c.waitOnStart && tab.held && tab.sessions.size)) {
      if (await this.installJobPage(tab, undefined)) await this.navigate(tab);
    }
    return tab;
  }

  /** C4's job_cookies for each of the kind's sites, before the answer of the job's Target.createTarget (C11). */
  private async jobCookies(c: Conn, tab: Tab): Promise<void> {
    const link = this.link;
    for (const site of this.jobPort?.sites(c.scope) ?? []) {
      try { await this.jobPort!.cookies(tab.id, site); } catch (e) { throw new Error(`${JOB_WINDOW_TEXT.cookies} (${(e as Error).message})`); }
      if (link !== this.link) throw new Error(JOB_WINDOW_TEXT.link);
    }
  }

  /**
   * The act's port to the browser (src/service/signins/act.ts, ActModelPort): the bridge, the hiding, the events, the input
   * lock; and the scope's tabs with their URLs for the card payment's check 6 (src/service/pay/world.ts; board ab-sta.6).
   * The link's generation too: the card payment stays on one link (src/service/pay/act.ts).
   */
  actPort() {
    return {
      notReady: () => this.notReady(),
      link: () => this.link,
      entries: (scope: string) => this.entriesOf(scope),
      tabs: (scope: string) => this.scopeTabUrls(scope),
      call: <T = any>(op: string, args: unknown[] = [], o: { wait?: number } = {}) => {
        if (op === "windows.create" && args[0] && typeof args[0] === "object") args = [this.bounded(args[0] as Record<string, unknown>), ...args.slice(1)];
        const p = this.bridge.call<T>(op, args, o);
        if (op === "windows.create" && (args[2] === "act" || args[2] === "fetch")) p.then(() => { this.privateOpened++; }, () => {});
        return p;
      },
      hide: (tabId: number) => { this.hiddenTabs.add(tabId); this.keptScopes.delete(tabId); },
      listen: (fn: (ev: Record<string, any>) => void) => { this.actListeners.add(fn); return () => { this.actListeners.delete(fn); }; },
      inputLock: <T>(fn: () => Promise<T>) => this.inputLock(fn),
      person: (scope: string) => this.personOf(scope),
      random: this.random,
    };
  }

  /**
   * The card payment's check 6 (C11; board ab-sta.6): the scope's tabs that a client of the scope sees (never a hidden
   * tab), each with its URL as Chrome gives it now (tabs.get) and the link of the read; a tab whose read fails gets an
   * empty URL. Null when the link changed during the read: Chrome answers each tab on its own, so a link change can split
   * the read.
   */
  private async scopeTabUrls(scope: string): Promise<{ id: number; url: string; link: number }[] | null> {
    const link = this.link;
    const tabs = await Promise.all(this.scopeTabs(scope).filter((t) => !this.hiddenTabs.has(t.id)).map(async (t) => {
      const info = await this.bridge.call<any>("tabs.get", [t.id]).catch(() => null);
      return { id: t.id, url: typeof info?.url === "string" ? info.url : "", link };
    }));
    return this.link === link ? tabs : null;
  }

  /** A tab that a client of its scope sees, with a target id: no hidden tab, job tab or unguarded tab. */
  private clientSees(t: Tab): boolean { return !!t.targetId && !this.hiddenTabs.has(t.id) && !this.jobTabs.has(t.id) && !this.unguarded.has(t.id); }

  /** Tests: whether a tab is hidden (an incognito tab, or an act tab). */
  isHidden(tabId: number): boolean { return this.hiddenTabs.has(tabId); }

  /**
   * The operator's view of an agent's tab (src/service/view.ts; C11, the operator's view and input in an agent's tab): the
   * tab of a scope by its target id (never a hidden or a job tab), the screencast on the tab's own session with its
   * frames to the sink, and the input through the way of a client's call (the tab's gate and the input stage).
   */
  viewPort() {
    const eligible = (t: Tab) => this.clientSees(t);
    return {
      notReady: () => this.notReady(),
      tab: (scope: string, targetId: string): number | null => {
        const t = this.scopeTabs(scope).find((x) => x.targetId === targetId && eligible(x));
        return t ? t.id : null;
      },
      /** The scope's only tab, or the one tab whose top frame's host is `site` or a subdomain of it; else the count of matches. */
      pick: async (scope: string, site: string): Promise<ViewPick> => {
        const list = this.scopeTabs(scope).filter(eligible);
        if (list.length === 1) return { id: list[0].id, tab: list[0].targetId! };
        const hosts = await Promise.all(list.map(async (t) => {
          const info = await this.bridge.call<any>("tabs.get", [t.id]).catch(() => null);
          try { return new URL(String(info?.url ?? "")).hostname.toLowerCase(); } catch { return ""; }
        }));
        const hit = list.filter((t, i) => this.tabs.get(t.id) === t && eligible(t) && (hosts[i] === site || hosts[i].endsWith(`.${site}`)));
        return hit.length === 1 ? { id: hit[0].id, tab: hit[0].targetId! } : { matches: hit.length };
      },
      start: async (tabId: number, sink: ViewSink): Promise<void> => {
        const tab = this.tabs.get(tabId);
        if (!tab || this.unguarded.has(tabId)) throw new Error("the tab is gone");
        this.tabViews.set(tabId, sink);
        this.viewStopping.delete(tabId);
        try {
          const had = tab.attached;
          await this.ensureAttached(tab);
          if (!had) this.viewAttached.add(tabId);
          await this.stageActivate(tab);
          if (this.tabViews.get(tabId) !== sink) return;
          await this.bridge.call("debugger.sendCommand", [{ tabId }, "Page.startScreencast", { ...VIEW_SCREENCAST }]);
        } catch (e) {
          if (this.tabViews.get(tabId) === sink) this.tabViews.delete(tabId);
          throw e;
        }
      },
      stop: (tabId: number, sink: ViewSink): void => {
        if (this.tabViews.get(tabId) !== sink) return;
        this.tabViews.delete(tabId);
        this.viewStopping.add(tabId);
        const mine = this.viewAttached.delete(tabId);
        void this.bridge.call("debugger.sendCommand", [{ tabId }, "Page.stopScreencast", {}]).catch(() => {}).then(async () => {
          if (this.tabViews.has(tabId)) return;
          this.viewStopping.delete(tabId);
          const tab = this.tabs.get(tabId);
          if (mine && tab?.attached && !tab.sessions.size && !tab.owner) await this.detach(tab).catch(() => {});
        });
      },
      input: (tabId: number, method: string, params: Record<string, unknown>): Promise<boolean> => new Promise<boolean>((resolve) => {
        const tab = this.tabs.get(tabId);
        if (!tab || !this.tabViews.has(tabId) || this.unguarded.has(tabId)) { resolve(false); return; }
        if (route(method, params, true, { child: false, windowPerPage: this.windowPerPage, act: this.signInHost !== null, floor: this.guard.floor === "on" }) !== "chrome") { resolve(false); return; }
        this.forward(tab, undefined, method, params, (body: any) => resolve(!body?.error));
      }),
    };
  }

  private viewDocument(tabId: number): void {
    const sink = this.tabViews.get(tabId);
    if (!sink) return;
    try { sink.document(); } catch (e) { this.log(`relay: the view of tab ${tabId} failed at a new document: ${(e as Error).name}`); }
  }

  /** A running view of a tab ends: its sink hears why, and the tab's screencast is the view's own to stop (the sink's end). */
  private endView(tabId: number, reason: "tab_gone" | "link"): void {
    const sink = this.tabViews.get(tabId);
    if (!sink) return;
    this.tabViews.delete(tabId);
    try { sink.end(reason); } catch (e) { this.log(`relay: the view of tab ${tabId} failed at its end: ${(e as Error).name}`); }
  }

  private ackFrame(tabId: number, params: any): void {
    if (Number.isSafeInteger(params?.sessionId)) this.bridge.call("debugger.sendCommand", [{ tabId }, "Page.screencastFrameAck", { sessionId: params.sessionId }]).catch(() => {});
  }

  /** A frame of a view's tab: Chrome gets its ack at once, the sink gets the frame, no client gets it (C11). */
  private viewFrame(tabId: number, sink: ViewSink, params: any): void {
    this.ackFrame(tabId, params);
    const w = Math.round(params?.metadata?.deviceWidth), h = Math.round(params?.metadata?.deviceHeight);
    if (typeof params?.data !== "string" || !(w >= 1) || !(h >= 1)) return;
    try { sink.frame({ data: params.data, w, h }); } catch (e) { this.log(`relay: the view of tab ${tabId} failed at a frame: ${(e as Error).name}`); }
  }

  /**
   * type_secret's port (src/service/signins/type-secret.ts; C11, type_secret): the act's port, the tabs that a client's
   * press of a scope reaches while the service's click runs, a tab's scope, the session of an out-of-process frame, the
   * watch of a typed value on a tab until it closes, and the close of a watched tab.
   */
  typePort() {
    return {
      ...this.actPort(),
      addresses: (scope: string) => this.addressesOf(scope),
      watchPresses: (scope: string) => {
        const seen = new Set<number>();
        this.pressWatches.set(scope, seen);
        return () => { if (this.pressWatches.get(scope) === seen) this.pressWatches.delete(scope); return [...seen]; };
      },
      tabScope: (tabId: number) => (this.hiddenTabs.has(tabId) ? null : this.tabs.get(tabId)?.scope ?? null),
      scopeTab: (scope: string, targetId: string): number | null => this.scopeTabs(scope).find((x) => x.targetId === targetId && this.clientSees(x))?.id ?? null,
      scopeSees: (scope: string, tabId: number): boolean => { const t = this.tabs.get(tabId); return !!t && t.scope === scope && this.clientSees(t); },
      frameSession: (tabId: number, frameId: string) => {
        for (const [sid, t] of this.children) if (t === tabId && this.childTargets.get(sid) === frameId && !this.hidden.has(sid)) return sid;
        return null;
      },
      watchSecret: (tabId: number, w: SecretWatch) => this.watchSecret(tabId, w),
      closeWatched: (tabId: number, why: string) => this.closeWatched(tabId, why),
    };
  }

  private async watchSecret(tabId: number, w: SecretWatch): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    if (!tab || this.hiddenTabs.has(tabId)) return false;
    const at = new Date().toISOString();
    const pending = tab.scope === null ? null : { tab: tabId, target: tab.targetId, scope: tab.scope, at };
    if (pending) this.watchPending.add(pending);
    try {
      // C11, type_secret, a restart: the file holds the tab before its first value goes.
      if (!this.saveWatchFile()) return false;
      this.guard.watch(tabId, (req) => w.stops(req));
      this.secrets.set(tabId, [...(this.secrets.get(tabId) ?? []), w]);
      this.secretTabs.set(tabId, { target: tab.targetId, scope: tab.scope, link: this.link, at: this.secretTabs.get(tabId)?.at ?? at, restart: false });
      return true;
    } finally {
      if (pending) this.watchPending.delete(pending);
      this.saveWatchFile();
    }
  }

  /** C11, type_secret: a popup. */
  private watchPopup(tab: Tab, opener: number): void {
    this.secrets.set(tab.id, [...(this.secrets.get(tab.id) ?? []), ...this.secrets.get(opener)!]);
    this.secretTabs.set(tab.id, { target: tab.targetId, scope: this.secretTabs.get(opener)?.scope ?? null, link: this.link, at: new Date().toISOString(), restart: false });
    this.saveWatchFile();
    this.guard.copyWatch(opener, tab.id);
  }

  private takeWatchFile(): void {
    if (this.watchFileTaken || !this.watchFile) return;
    this.watchFileTaken = true;
    const got = this.watchFile.take();
    if (got === null) return;
    if (!Array.isArray(got)) {
      this.log(`relay: type_secret: the file of watched tabs cannot be used (${got.why}); ${got.removal === null ? "it goes" : `its removal failed (${got.removal})`}`);
      return;
    }
    for (const e of got) {
      this.secrets.set(e.tab, []);
      this.secretTabs.set(e.tab, { target: e.target, scope: e.scope, link: -1, at: e.at, restart: true });
      if (e.target !== null) this.targetsBefore.set(e.tab, e.target);
    }
    this.watchFileText = JSON.stringify(this.watchedTabs());
    if (got.length) this.log(`relay: type_secret: the file of watched tabs names tab(s) ${got.map((e) => e.tab).join(", ")} of an earlier run`);
  }

  private watchedTabs(): WatchedTab[] {
    const out: WatchedTab[] = [];
    for (const [tab, w] of this.secretTabs) if (this.secrets.has(tab) && w.scope !== null) out.push({ tab, target: w.target, scope: w.scope, at: w.at });
    for (const e of this.watchPending) if (!out.some((x) => x.tab === e.tab)) out.push(e);
    return out;
  }

  /** False when the file cannot take the list. */
  private saveWatchFile(): boolean {
    if (!this.watchFile) return true;
    const tabs = this.watchedTabs(), text = JSON.stringify(tabs);
    if (text === this.watchFileText) return true;
    try { this.watchFile.save(tabs); } catch (e) {
      this.log(`relay: type_secret: the file of watched tabs cannot be written (${(e as NodeJS.ErrnoException).code ?? "error"})`);
      // A throw can come after the rename (the folder's fsync): the list that the file holds is not known.
      this.watchFileText = "";
      return false;
    }
    this.watchFileText = text;
    return true;
  }

  /** C11, type_secret, after a link loss: a new Chrome reuses tab ids. */
  private chromeAfterLoss(): { sameChrome: boolean; newChrome: boolean } {
    const listed = this.listedTargets, before = this.targetsBefore;
    const targets = new Set(listed?.values() ?? []);
    const sameChrome = [...before.values()].some((t) => targets.has(t));
    return { sameChrome, newChrome: !sameChrome && [...before].some(([id, t]) => listed?.has(id) && listed.get(id) !== t) };
  }

  private dropWatch(id: number): void { this.secrets.delete(id); this.secretTabs.delete(id); this.guard.forget(id); }

  /** C11, type_secret: each watch that stays keeps the tab ids from before the loss for the next link up. */
  private watchesUndecided(why: string): void {
    const listed = this.listedTargets, { newChrome } = this.chromeAfterLoss();
    if (newChrome) this.targetsBefore.clear();
    const kept: number[] = [];
    for (const id of [...this.secrets.keys()]) {
      const was = this.secretTabs.get(id);
      if (newChrome || (listed && was?.target && listed.get(id) !== was.target)) { this.dropWatch(id); continue; }
      kept.push(id);
    }
    this.refuseWatched(kept, why);
    this.saveWatchFile();
  }

  private refuseWatched(ids: readonly number[], why: string): void {
    for (const id of ids) this.unguarded.add(id);
    if (ids.length) this.log(`relay: type_secret: no guard and no close for tab(s) ${ids.join(", ")}: ${why}`);
  }

  private watchesAfterLinkLoss(): void {
    const listed = this.listedTargets, { sameChrome, newChrome } = this.chromeAfterLoss();
    const before = new Map(this.targetsBefore);
    this.targetsBefore.clear();
    const undecided: number[] = [];
    for (const id of [...this.secrets.keys()]) {
      const tab = this.tabs.get(id), was = this.secretTabs.get(id);
      let same = false;
      if (tab && was && tab.scope === was.scope) {
        // C11, type_secret, a restart.
        if (!listed && was.restart) { undecided.push(id); continue; }
        same = listed && was.target !== null ? tab.targetId === was.target : sameChrome || (!newChrome && tab.fromMap);
      }
      if (same && was!.restart) { this.closeWatched(id, "a restart left it with no guard"); this.unguarded.add(id); }
      else if (same) this.closeWatched(id, "a link loss left it with no guard");
      else this.dropWatch(id);
    }
    for (const id of undecided) { const t = before.get(id); if (t !== undefined) this.targetsBefore.set(id, t); }
    this.refuseWatched(undecided, "the link up could not read Chrome's target list");
    this.saveWatchFile();
  }

  /** A message to a client with every typed value hidden (C11, type_secret). */
  private hideSecrets(msg: object): object {
    if (this.secrets.size === 0) return msg;
    return hideIn(msg, [...this.secrets.values()].flat());
  }

  /**
   * The browser's input lock for the act's clicks and keys (the input design, section 4.4): with the input stage on, the
   * stage's lock, which every client input takes; with it off, a step of the activation chain, which each client input
   * that starts an action waits for (Linux's one window per page). A client's input calls wait for it.
   */
  /** The input stage's lock (null with the stage off): the blanket Chrome's model takes it too (board ab-4wh). */
  get stageLock(): InputLock | null { return this.stage?.lock ?? null; }

  private inputLock<T>(fn: () => Promise<T>): Promise<T> {
    if (this.stage) return this.stage.lock.acquire().then(async (release) => { try { return await fn(); } finally { release(); } });
    const run = this.activations.then(fn);
    this.activations = run.then(() => {}, () => {});
    return run;
  }

  /**
   * C10's list N4: each event that the receiver still gives of an incognito tab (the act tab, its popups, and the
   * operator's private tabs) goes to the act's listeners only, never to a client: tabs.onCreated, tabs.onUpdated,
   * tabs.onRemoved, tabs.onReplaced, webNavigation.onCreatedNavigationTarget, webNavigation.onErrorOccurred, the
   * downloads of an incognito tab, bridge.tabScope, bridge.tooLarge, and the act tab's debugger.onEvent and
   * debugger.onDetach (the act's own session: they carry the typed values). True when the event is such one.
   */
  private hiddenEvent(ev: any): boolean {
    const hid = (id: unknown) => Number.isInteger(id) && this.hiddenTabs.has(id as number);
    const add = (id: unknown) => { if (Number.isInteger(id)) { this.hiddenTabs.add(id as number); this.keptScopes.delete(id as number); } };
    // C11, the job window: a job tab is the tab of a job window (an incognito tab with no opener while its windows.create
    // runs), a tab that the receiver puts in a job's scope, or a popup of a job tab; the model holds it as an agent tab.
    const job = (id: unknown, opener: unknown) => {
      if (!Number.isInteger(id) || hid(id)) return false;
      const scope = this.keptScopes.get(id as number) ?? this.tabs.get(id as number)?.scope;
      if (this.jobTabs.has(id as number) || (scope != null && this.jobScope(scope)) || (Number.isInteger(opener) && this.jobTabs.has(opener as number))
        // A limit: an incognito tab with no opener that the operator opens while a job window's windows.create runs counts as the job's.
        || (this.jobOpening > 0 && opener === undefined)) { this.jobTabs.add(id as number); return true; }
      return false;
    };
    let mine = false;
    switch (ev?.ev) {
      case "tabs.onCreated": if ((ev.tab?.incognito === true && !job(ev.tab?.id, ev.tab?.openerTabId)) || hid(ev.tab?.id)) { add(ev.tab?.id); mine = true; } break;
      case "tabs.onUpdated": if ((ev.tab?.incognito === true && !job(ev.tabId, ev.tab?.openerTabId)) || hid(ev.tabId)) { add(ev.tabId); mine = true; } break;
      case "tabs.onRemoved":
        mine = hid(ev.tabId); this.jobTabs.delete(ev.tabId);
        for (const j of this.jobWindows.values()) j.tabs.delete(ev.tabId);
        break;
      case "tabs.onReplaced":
        if (this.jobTabs.has(ev.removedTabId) && Number.isInteger(ev.addedTabId)) { this.jobTabs.delete(ev.removedTabId); this.jobTabs.add(ev.addedTabId); }
        for (const j of this.jobWindows.values()) if (j.tabs.delete(ev.removedTabId) && Number.isInteger(ev.addedTabId)) j.tabs.add(ev.addedTabId);
        if (hid(ev.removedTabId) || hid(ev.addedTabId)) { add(ev.addedTabId); mine = true; }
        break;
      case "webNavigation.onCreatedNavigationTarget": if (hid(ev.details?.sourceTabId) || hid(ev.details?.tabId)) { add(ev.details?.tabId); mine = true; } break;
      case "webNavigation.onErrorOccurred": mine = hid(ev.details?.tabId); break;
      case "debugger.onEvent": case "debugger.onDetach": mine = hid(ev.source?.tabId); break;
      case "bridge.tooLarge": case "bridge.tabScope": mine = hid(ev.tabId); break;
      // A download of an incognito tab: no client hears of it; the act's listeners (the sign-in act, PageFetch) do (board
      // ab-v16.102, review-168 B2).
      // While a job tab is open (C11, the job window: no act tab and no fetch tab can be then), an incognito download is the
      // job's: the model's handling of the job's downloads takes it, and no other connection's download ties it.
      case "downloads.onCreated": if (ev.item?.incognito === true && this.jobTabs.size === 0) { if (Number.isInteger(ev.item.id)) this.hiddenDownloads.add(ev.item.id); mine = true; } break;
      case "downloads.onChanged": mine = this.hiddenDownloads.has(ev.delta?.id); break;
      default: return false;
    }
    if (!mine) return false;
    for (const fn of [...this.actListeners]) { try { fn(ev); } catch (e) { this.log(`relay: the sign-in act's listener failed: ${(e as Error).message}`); } }
    if (ev.ev === "tabs.onRemoved") this.hiddenTabs.delete(ev.tabId);
    if (ev.ev === "tabs.onReplaced" && hid(ev.removedTabId)) this.hiddenTabs.delete(ev.removedTabId);
    return true;
  }

  // ------------------------------------------------------------------ tabs and sessions

  private tabOf(id: number): Tab {
    let tab = this.tabs.get(id);
    if (!tab) this.tabs.set(id, (tab = { id, targetId: null, scope: null, opener: null, owner: null, sessions: new Set(), attached: false, attaching: null, held: false, claimed: false, autoPending: null, navigateTo: null, seen: false, gate: null, fromMap: false, late: false, urlShown: false,
      windowId: null, pressed: false, released: [], pointerSent: new Set(), catchUp: null, unanswered: 0, chainSteps: 0, worldIds: new Set(), worldEvents: new Set(), geoReading: false, metrics: false, geo: null, geoDrops: 0 }));
    return tab;
  }

  private byTarget(targetId: unknown): Tab | undefined {
    for (const t of this.tabs.values()) if (t.targetId === targetId) return t;
    return undefined;
  }

  /** A tab of the connection's scope by its target id; another scope's tab answers as no tab, so a connection cannot tell them apart. */
  private scoped(c: Conn, targetId: unknown): Tab {
    const tab = this.byTarget(targetId);
    if (!tab || tab.scope !== c.scope) throw new Error(TEXT.noTarget);
    return tab;
  }

  private scopeTabs(scope: string): Tab[] {
    return [...this.tabs.values()].filter((t) => t.scope === scope && t.targetId);
  }

  private async targetIdOf(tabId: number): Promise<string> {
    for (let i = 0; i < 40; i++) {
      const hit = this.hiddenTabs.has(tabId) ? undefined : (await this.bridge.call<any[]>("debugger.getTargets")).find((t) => t.tabId === tabId);
      if (hit) return hit.id;
      await sleep(50);
    }
    throw new Error(TEXT.noTarget);
  }

  private infoOf(tab: Tab, t: any): object {
    const opener = tab.opener !== null ? this.tabs.get(tab.opener)?.targetId : undefined;
    // Chrome's own target info gives a popup "" until its first commit (Chromium 156). Until then chrome.tabs gives a held
    // popup its URL before the redirects as pendingUrl, and after the receiver's retry of a blocked first request (C10)
    // the error page's URL, also before the redirects, as url while the retry waits.
    if (tab.opener !== null && t?.url && !t?.pendingUrl) tab.urlShown = true;
    const url = tab.opener === null ? t?.pendingUrl || t?.url || "" : tab.urlShown ? t?.url || "" : "";
    return { targetId: tab.targetId, type: "page", title: t?.title ?? "", url, attached: !!tab.owner,
      canAccessOpener: false, browserContextId: DEFAULT_CONTEXT, ...(opener ? { openerId: opener } : {}) };
  }

  private async targetInfo(tab: Tab): Promise<object> {
    return this.infoOf(tab, await this.bridge.call("tabs.get", [tab.id]).catch(() => null));
  }

  /** One chrome.debugger attach per tab, also when two callers ask at once. */
  private ensureAttached(tab: Tab): Promise<void> {
    if (tab.attached) return Promise.resolve();
    tab.attaching ??= this.bridge.call("debugger.attach", [tab.id]).then(() => { tab.attached = true; }, (e) => {
      // An attach that timed out can still end later: a detach makes sure it leaves nothing (C10).
      if (isTimeout(e)) void this.bridge.call("debugger.detach", [tab.id]).catch(() => {});
      throw e;
    }).finally(() => { tab.attaching = null; });
    return tab.attaching;
  }

  /** A local navigation refusal makes no receiver event: ask the carrier to make the operator's prompt (C10). */
  private async navigationRefusal(host: string, scope: string | null): Promise<string> {
    // A blanket scope has no list to allow a host into: no daemon.blocked, no prompt (C11, the blanket profile; board ab-4wh).
    if (this.blanket) return BLANKET_TEXT.notPublic(host);
    if (this.classScope(scope)) return REPO_TEXT.notPublic(host);
    const args = [{ host, scope }];
    if (blockedArgsFit(args)) {
      try {
        await this.bridge.call("daemon.blocked", args, { wait: BLOCKED_WAIT_MS });
        return TEXT.notAllowed(host, true);
      } catch { /* An older or unavailable carrier cannot promise a prompt. The refusal still stands. */ }
    }
    return TEXT.notAllowed(host);
  }

  /**
   * The window of the tab that the connection attached last, for a background tab on the Mac (C11, one window per page), or
   * undefined: no tab of the connection is attached. Chromium 156 puts a tabs.create into a window with no tab strip (a
   * popup or an app window) in another normal window, or in a new one (chrome/browser/ui/navigator/browser_navigator.cc,
   * GetBrowserAndTabForDisposition), and the receiver refuses an incognito window.
   */
  private async lastWindow(c: Conn): Promise<number | undefined> {
    // c.sessions keeps the order of the connection's new sessions; an ended session leaves it.
    const tabId = [...c.sessions.values()].map((s) => s.tabId).reverse().find((id) => this.tabs.has(id));
    if (tabId === undefined) return undefined;
    const t = await this.bridge.call<any>("tabs.get", [tabId]);
    const w = Number.isInteger(t?.windowId) ? await this.bridge.call<any>("windows.get", [t.windowId]) : null;
    if (!w || w.type !== "normal" || w.incognito === true) throw new Error(NOT_NORMAL_WINDOW);
    return t.windowId as number;
  }

  /**
   * Whether Chrome has a normal window of the default context: a tab of the receiver's tabs.query with windowType normal
   * that is not incognito. A read that fails says yes, so a new tab goes to tabs.create as before.
   */
  async hasNormalWindow(): Promise<boolean> {
    try {
      const tabs = await this.bridge.call<unknown>("tabs.query", [{ windowType: "normal" }]);
      return Array.isArray(tabs) && tabs.some((t) => t !== null && typeof t === "object" && (t as { incognito?: unknown }).incognito !== true);
    } catch { return true; }
  }

  /** The client's URL of a tab that Target.createTarget opened at about:blank (C10), after the hold. */
  private async navigate(tab: Tab, creator?: Conn): Promise<void> {
    const url = tab.navigateTo;
    tab.navigateTo = null;
    if (!url) return;
    if (tab.scope !== null && this.ended.has(tab.scope)) return;
    // A line can change the scope's list during the hold (review-58 note 5): layer 1 judges the URL again by the last line.
    const off = offList("Page.navigate", { url }, tab.scope === null || this.ended.has(tab.scope) ? null : this.entriesOf(tab.scope), null, this.addressesOf(tab.scope));
    if (off !== null) { this.log(`relay: new tab ${tab.id} is not navigated: ${await this.navigationRefusal(off, tab.scope)}`); return; }
    try {
      await this.ensureAttached(tab);
      // The service worker's bypass first, to a guarded address (C11, the merge guard; the operator's ab-u92).
      await this.guard.beforeNavigate(tab.id, url);
      if (creator && !this.conns.has(creator)) return;
      const referrer = tab.referrer;
      tab.referrer = null;
      await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Page.navigate", referrer ? { url, referrer } : { url }]);
    } catch (e) { this.log(`relay: the navigation of new tab ${tab.id} failed: ${(e as Error).message}`); }
  }

  private release(tab: Tab): void {
    tab.held = false;
    this.bridge.call("bridge.release", [tab.id]).catch(() => {});
  }

  private forgetChildren(tab: Tab): void {
    for (const [sid, t] of this.children) if (t === tab.id) this.childTargets.delete(sid);
    for (const map of [this.children, this.hidden]) for (const [sid, t] of map) if (t === tab.id) map.delete(sid);
  }

  /** `c` left while a call for `tab` waited: it keeps no session and no ownership, and a tab with no session carries no debugger. */
  private async abandon(c: Conn, tab: Tab): Promise<never> {
    if (tab.owner === c) tab.owner = null;
    if (!tab.owner && !tab.sessions.size) await this.leave(tab, false);
    throw new Error("The connection closed");
  }

  /** C11, "The scope, and one connection per tab": a new tab whose creator left before the answer. */
  private async unanswered(c: Conn, tab: Tab): Promise<never> {
    if (tab.owner === c) tab.owner = null;
    const link = this.link;
    const free = () => !tab.owner && !tab.sessions.size && this.tabs.get(tab.id) === tab && this.link === link;
    if (free()) {
      await this.leave(tab, false);
      if (free()) await this.bridge.call("tabs.remove", [tab.id]).catch((e) => this.log(`relay: new tab ${tab.id} of a connection that left stays open: ${(e as Error).message}`));
    }
    throw new Error("The connection closed");
  }

  /**
   * The last session of a tab went, and the tab carries no debugger. When the client only detached (its connection is
   * open), a pending URL of its Target.createTarget still comes, as with a direct create. When its connection left
   * (it closed, or the model closed it: end_scope, a line without its list), no navigation comes (review-58 note 1):
   * the tab stays at about:blank, free for the scope.
   */
  private async leave(tab: Tab, navigate: boolean): Promise<void> {
    if (tab.navigateTo) {
      if (navigate) {
        if (tab.held) this.release(tab);
        await this.navigate(tab);
      } else tab.navigateTo = null;
    }
    await this.detach(tab);
  }

  /** The tab's tabs.onCreated, which brings its hold: the real receiver sends it after its eager attach, after the tabs.create answer. */
  private seenEvent(tab: Tab): Promise<void> {
    if (tab.seen) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.seenWaiters.delete(tab.id); resolve(); }, CREATED_WAIT_MS);
      this.seenWaiters.set(tab.id, () => { clearTimeout(timer); this.seenWaiters.delete(tab.id); resolve(); });
    });
  }

  private async detach(tab: Tab, close = true): Promise<void> {
    this.forgetChildren(tab);
    // C11, type_secret: no guard, no tab.
    if (close && tab.attached && this.secrets.has(tab.id)) {
      this.detached(tab);
      this.closeWatched(tab.id, "no client holds it");
      return;
    }
    this.guard.disarm(tab.id);
    tab.held = false;
    if (!tab.attached) return;
    tab.attached = false;
    this.detached(tab);
    await this.bridge.call("debugger.detach", [tab.id]).catch(() => {});
    if (close) this.closeWatched(tab.id, "no client holds it");
  }

  /** C11, type_secret, no guard, no tab: the value stays hidden until the tab's tabs.onRemoved. */
  private closeWatched(tabId: number, why: string): void {
    // With the link down no close reaches Chrome: the next link up decides.
    if (!this.linkUp || !this.secrets.has(tabId) || this.closeSent.has(tabId)) return;
    this.closeSent.add(tabId);
    clearTimeout(this.closeRetries.get(tabId));
    this.closeRetries.delete(tabId);
    this.log(`relay: type_secret: tab ${tabId} closes: ${why}`);
    const link = this.link;
    this.bridge.call("tabs.remove", [tabId]).catch((e) => {
      if (link !== this.link || !this.secrets.has(tabId)) return;
      this.closeSent.delete(tabId);
      const fails = (this.closeFails.get(tabId) ?? 0) + 1;
      this.closeFails.set(tabId, fails);
      this.log(`relay: type_secret: the close of tab ${tabId} failed (${fails <= CLOSE_TRIES ? `${fails} of ${CLOSE_TRIES}` : "one more try"}): ${(e as Error).message}`);
      if (fails < CLOSE_TRIES) {
        const retry = setTimeout(() => { this.closeRetries.delete(tabId); if (link === this.link) this.closeWatched(tabId, "its close failed"); }, CLOSE_RETRY_MS);
        retry.unref();
        this.closeRetries.set(tabId, retry);
      } else if (fails === CLOSE_TRIES) {
        this.unguarded.add(tabId);
        this.log(`relay: type_secret: tab ${tabId} has no guard: its close failed ${CLOSE_TRIES} times`);
      }
    });
  }

  /** A new session of `c` on `tab`. `parent` is the session that gets Target.attachedToTarget: the root (undefined) or another session. */
  private async newSession(c: Conn, tab: Tab, parent: string | undefined, waiting: boolean, auto: boolean): Promise<string> {
    if (!this.conns.has(c)) return this.abandon(c, tab);
    if (tab.owner && tab.owner !== c) throw new Error(TEXT.inUse);
    tab.owner = c;
    try { await this.ensureAttached(tab); } catch (e) {
      if (!tab.sessions.size) tab.owner = null;
      throw e;
    }
    // The merge guard's Fetch before the client has the session (C11): then the receiver's floor leaves the tab to it.
    await this.guard.arm(tab.id);
    const sessionId = newSessionId();
    const info = await this.targetInfo(tab);
    // The connection can leave during either wait: then it gets no session.
    if (!this.conns.has(c)) return this.abandon(c, tab);
    // Trap: Chrome detaches a tab whose PDF request went before the hold, and the tab stays open (measured, Chromium 156).
    if (this.tabs.get(tab.id) !== tab || !tab.attached || tab.owner !== c) {
      if (tab.owner === c && !tab.sessions.size) tab.owner = null;
      if (!this.tabs.has(tab.id) || (this.tabs.get(tab.id) === tab && !tab.attached)) this.guard.disarm(tab.id);
      throw new Error(TEXT.noTarget);
    }
    tab.sessions.add(sessionId);
    c.sessions.set(sessionId, { tabId: tab.id, parent, auto });
    c.event(parent, "Target.attachedToTarget", { sessionId, targetInfo: { ...info, attached: true }, waitingForDebugger: waiting });
    // A client that does not wait (no waitForDebuggerOnStart) gets the tab running at once.
    if (!waiting && tab.held) this.release(tab);
    return sessionId;
  }

  /** The auto-attach session: one per connection and tab, also when Target.createTarget and tabs.onCreated both ask for it. */
  private autoAttach(c: Conn, tab: Tab, waiting = false): Promise<string | null> {
    if (tab.owner && tab.owner !== c) return Promise.resolve(null);
    for (const sid of tab.sessions) if (c.sessions.get(sid)?.auto) return Promise.resolve(sid);
    tab.autoPending ??= this.newSession(c, tab, c.autoParent, waiting, true).finally(() => { tab.autoPending = null; });
    return tab.autoPending;
  }

  /** End the sessions of a tab that Chrome detached or closed: each gets Target.detachedFromTarget on its parent session. */
  private dropSessions(tab: Tab): void {
    const owner = tab.owner;
    for (const sid of tab.sessions) {
      const s = owner?.sessions.get(sid);
      owner?.sessions.delete(sid);
      owner?.event(s?.parent, "Target.detachedFromTarget", { sessionId: sid, targetId: tab.targetId });
    }
    tab.sessions.clear();
    tab.navigateTo = null;
    this.forgetChildren(tab);
  }

  private async endSession(c: Conn, sid: string, notify = true, flush = true): Promise<void> {
    const s = c.sessions.get(sid);
    if (!s) return;
    c.sessions.delete(sid);
    const tab = this.tabs.get(s.tabId);
    if (!tab) return;
    tab.sessions.delete(sid);
    if (notify) c.event(s.parent, "Target.detachedFromTarget", { sessionId: sid, targetId: tab.targetId });
    // The tab's last session: the rest of a collected part goes before the detach (review-126 B3), with no extra turn
    // when there is nothing to flush (review-126b R3).
    // The close of a connection flushed its tabs before (`flush` false).
    if (flush && !tab.sessions.size) { const flushed = this.stageFlush(tab); if (flushed) await flushed; }
    if (!tab.sessions.size) { tab.owner = null; await this.leave(tab, this.conns.has(c)); }
  }

  /** After a timeout (C10): detach the tab, which ends the command in Chrome; it keeps its scope and owner, and an auto-attach owner gets it again. */
  private async reattach(tab: Tab): Promise<void> {
    const owner = tab.owner;
    this.log(`relay: tab ${tab.id} detached after a timeout`);
    this.endHold(tab);
    this.dropSessions(tab);
    await this.detach(tab);
    if (owner && owner.autoAttach && this.conns.has(owner)) await this.autoAttach(owner, tab).catch((e) => this.log(`relay: attach of tab ${tab.id} failed: ${e.message}`));
    else tab.owner = null;
  }

  /** A new tab of the scope: discover clients hear of it, and the owner of its opener (else the first auto-attach client of the scope) takes it. */
  private async announce(tab: Tab): Promise<void> {
    const scoped = [...this.conns].filter((c) => c.scope === tab.scope);
    for (const c of scoped) if (c.discover) c.event(undefined, "Target.targetCreated", { targetInfo: await this.targetInfo(tab) });
    const heir = tab.owner ?? (tab.opener !== null ? this.tabs.get(tab.opener)?.owner ?? null : null);
    if (heir) tab.owner = heir;
    for (const c of heir ? [heir] : scoped) {
      if (!c.autoAttach || (tab.owner && tab.owner !== c)) continue;
      if (await this.autoAttach(c, tab, c.waitOnStart && tab.held).catch((e) => this.log(`relay: attach of tab ${tab.id} failed: ${e.message}`))) break;
    }
  }

  // ------------------------------------------------------------------ the receiver's events

  private onEvent(ev: any): void {
    if (this.hiddenEvent(ev)) return;
    switch (ev.ev) {
      case "debugger.onEvent": return this.onCdpEvent(ev.source ?? {}, String(ev.method), ev.params ?? {});
      case "debugger.onDetach": {
        const tab = this.tabs.get(ev.source?.tabId);
        if (!tab) {
          if (this.closing.delete(ev.source?.tabId)) { this.guard.disarm(ev.source.tabId); this.closeWatched(ev.source.tabId, "Chrome detached it"); }
          return;
        }
        this.log(`relay: Chrome detached tab ${tab.id}`);
        tab.attached = false; tab.held = false;
        this.guard.disarm(tab.id);
        this.detached(tab, "tab");
        this.dropSessions(tab);
        tab.owner = null;
        this.closeWatched(tab.id, "Chrome detached it");
        return;
      }
      case "tabs.onCreated": void this.onCreated(ev).catch((e) => this.log(`relay: new tab ${ev.tab?.id}: ${e.message}`)); return;
      case "tabs.onUpdated": {
        const url = ev.tab?.url ?? ev.changeInfo?.url;
        this.guard.url(ev.tabId, url);
        // The service worker's bypass follows the main frame's host (the operator's ab-u92: on GitHub only, C11).
        this.guard.committed(ev.tabId, url);
        const tab = this.tabs.get(ev.tabId);
        // hiddenEvent took each hidden tab's event before this.
        const commit = ev.changeInfo?.url;
        if (tab && typeof commit === "string" && commit) this.viewDocument(tab.id);
        if ((tab?.scope ?? this.keptScopes.get(ev.tabId)) && typeof commit === "string" && commit) {
          for (const fn of this.committedListeners) { try { fn(commit); } catch (e) { this.log(`relay: a commit's listener failed: ${(e as Error).message}`); } }
        }
        if (!tab?.scope || !tab.targetId) return;
        for (const c of this.conns) if (c.discover && c.scope === tab.scope) c.event(undefined, "Target.targetInfoChanged", { targetInfo: this.infoOf(tab, ev.tab) });
        return;
      }
      case "bridge.tabScope": return this.onTabScope(ev.tabId, ev.scope);
      case "tabs.onRemoved":
        // A popup that closes while the receiver holds its tabs.onCreated gets none: its kept bridge.tabScope goes (C11).
        this.keptScopes.delete(ev.tabId);
        for (const map of [this.jobPageInstalls, this.jobPlaceholders, this.jobQueues]) for (const k of [...map.keys()]) if (k.startsWith(`${ev.tabId}:`)) map.delete(k);
        this.stopJobPolls((k) => k.startsWith(`${ev.tabId}:`));
        this.scopeWaiters.get(ev.tabId)?.(null);
        this.guard.forget(ev.tabId);
        this.closing.delete(ev.tabId);
        if (Number.isInteger(ev.tabId)) {
          this.removedTabs.add(ev.tabId);
          if (this.removedTabs.size > REMOVED_TABS_MAX) this.removedTabs.delete(this.removedTabs.values().next().value!);
        }
        return this.removed(ev.tabId, true);
      case "tabs.onReplaced": {
        // The receiver sends the added tab's bridge.tabScope right before this event (C10): the added tab's scope comes
        // from it, never from the removed tab. The added tab keeps the removed tab's owner and opener in that scope.
        const old = this.tabs.get(ev.removedTabId);
        const scope = this.keptScopes.get(ev.addedTabId) ?? this.tabs.get(ev.addedTabId)?.scope ?? null;
        this.keptScopes.delete(ev.addedTabId);
        const same = !!old && old.scope !== null && old.scope === scope;
        const owner = same && old!.owner && this.conns.has(old!.owner) ? old!.owner : null;
        const opener = same ? old!.opener : null;
        // The page of a replaced tab goes on in the added tab: its typed values' watches go with it (C11, type_secret).
        const kept = this.secrets.get(ev.removedTabId);
        if (kept && Number.isInteger(ev.addedTabId)) {
          this.secrets.delete(ev.removedTabId); this.secrets.set(ev.addedTabId, kept); this.guard.moveWatch(ev.removedTabId, ev.addedTabId);
          const was = this.secretTabs.get(ev.removedTabId);
          this.secretTabs.delete(ev.removedTabId);
          this.secretTabs.set(ev.addedTabId, { target: null, scope: was?.scope ?? null, link: this.link, at: was?.at ?? new Date().toISOString(), restart: was?.restart ?? false });
          this.saveWatchFile();
        }
        if (old) this.removed(old.id);
        if (!scope || !Number.isInteger(ev.addedTabId)) {
          if (kept && Number.isInteger(ev.addedTabId)) this.closeWatched(ev.addedTabId, "its added tab has no scope");
          return;
        }
        const tab = this.tabOf(ev.addedTabId);
        tab.scope = scope; tab.owner = owner; tab.opener = opener; tab.claimed = true;
        void this.targetIdOf(tab.id).then(async (t) => {
          if (this.tabs.get(tab.id) !== tab) return;
          tab.targetId = t;
          const w = this.secretTabs.get(tab.id);
          if (w && this.secrets.has(tab.id) && w.link === this.link) { w.target = t; this.saveWatchFile(); }
          await this.announce(tab);
          // A watched page that no client takes in its added tab has no guard (C11, type_secret).
          if (this.tabs.get(tab.id) === tab && !tab.sessions.size) this.closeWatched(tab.id, "no client took its added tab");
        }).catch(() => {});
        return;
      }
      case "downloads.onCreated": return this.onDownloadItem(ev.item ?? {});
      case "downloads.onChanged": return this.onDownloadChange(ev.delta ?? {});
      case "bridge.tooLarge": {
        // Too large for the link: the client gets nothing, and the page never waits for an answer that cannot come.
        this.log(`relay: event too large: ${ev.of} ${ev.method ?? ""} tab ${ev.tabId}`);
        // On a page of a guarded host the merge guard cannot read such a request: it fails (C11, the merge guard).
        const action = ev.of === "debugger.onEvent" && ev.method === "Fetch.requestPaused" && this.guard.tooLarge(ev.tabId)
          ? ["Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }] as [string, object] : tooLargeAction(ev);
        const target = ev.sessionId ? { tabId: ev.tabId, sessionId: ev.sessionId } : { tabId: ev.tabId };
        if (action) this.bridge.call("debugger.sendCommand", [target, ...action]).catch(() => {});
        return;
      }
      // webNavigation.* and the rest need no action. A log line names an op, a method, a tab, a size or a time, never an event's params.
    }
  }

  private onCdpEvent(source: { tabId?: number; sessionId?: string }, method: string, params: any): void {
    const tab = this.tabs.get(source.tabId!);
    // The merge guard first (C11): it judges a request of a guarded host before any client gets it, and a pause that no client
    // asked for goes on.
    if (tab && (method === "Fetch.requestPaused" || method === "Fetch.authRequired") && !(source.sessionId && this.hidden.has(source.sessionId))) {
      this.guard.paused(tab.id, source.sessionId, method, params, { topFrame: tab.targetId, forward: () => this.deliverFetch(tab, source, method, params) });
      return;
    }
    if (!tab && (method === "Fetch.requestPaused" || method === "Fetch.authRequired") && (this.closing.has(source.tabId!) || this.secretTabs.get(source.tabId!)?.restart === true)) {
      this.guard.paused(source.tabId!, source.sessionId, method, params, { topFrame: null, forward: () => false });
      return;
    }
    // The guard keeps Network on in an armed tab for the service worker's bypass: its events go only to a client that turned Network on.
    if (tab && method.startsWith("Network.") && this.guard.hidesNetwork(tab.id, source.sessionId)) return;
    if (tab && method === "Target.attachedToTarget" && !HIDDEN_TYPES.has(params?.targetInfo?.type) && typeof params?.sessionId === "string") this.guard.armChild(tab.id, params.sessionId, params.targetInfo?.type);
    if (tab && method === "Target.detachedFromTarget" && typeof params?.sessionId === "string") this.guard.childGone(tab.id, params.sessionId);
    // The operator's view of the tab (C11, the captcha click): its frames go to the view's sink, never to a client.
    if (tab && !source.sessionId && method === "Page.screencastFrame") {
      const view = this.tabViews.get(tab.id);
      if (view) { this.viewFrame(tab.id, view, params); return; }
      if (this.viewStopping.has(tab.id)) { this.ackFrame(tab.id, params); return; }
    }
    // The main frame's commit of a new document: the view's operator must look at the new frame before a click or a key.
    if (tab && !source.sessionId && method === "Page.frameNavigated" && !params?.frame?.parentId) this.viewDocument(tab.id);
    // The relay's own isolated world (its geometry read): no client sees its context or its scripts.
    if (tab && !source.sessionId && this.worldEvent(tab, method, params)) return;
    // Also with no owner: a client's auto-attach (waitForDebuggerOnStart) stays on the tab's session until the tab's detach.
    if (tab && method === "Target.attachedToTarget" && HIDDEN_TYPES.has(params?.targetInfo?.type) && typeof params?.sessionId === "string") {
      if (!(source.sessionId && this.hidden.has(source.sessionId))) this.hide(tab, source, params);
      return;
    }
    const owner = tab?.owner;
    if (!tab || !owner || (source.sessionId && this.hidden.has(source.sessionId))) return;
    if (method === "Target.attachedToTarget" && params?.targetInfo?.type === "iframe" && typeof params.sessionId === "string") this.frameSessions.add(params.sessionId);
    if (method === "Target.detachedFromTarget" && typeof params?.sessionId === "string") { this.frameSessions.delete(params.sessionId); this.stopJobPolls((k) => k === `${tab.id}:${params.sessionId}`); }
    if (method === "Target.attachedToTarget" || method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      if (HIDDEN_TYPES.has(params.targetInfo?.type)) return;
      if (method === "Target.attachedToTarget") {
        this.children.set(params.sessionId, tab.id);
        if (typeof params.targetInfo?.targetId === "string") this.childTargets.set(params.sessionId, params.targetInfo.targetId);
      }
    }
    if (method === "Target.detachedFromTarget" && this.hidden.delete(params.sessionId)) return;
    // The file chooser of the stage's click goes to no client (C11, files).
    if (this.stage && method === "Page.fileChooserOpened" && !source.sessionId && this.stage.chooser(this.stagePage(tab), params)) return;
    // The stage watches the tab's dialogs (a dialog ends its plan) and the sessions of its frames (the frame mapping).
    // The start and the stop of the main frame's navigation: a close during it is the navigation's (board ab-t30.17, point 1).
    // Chrome's report of a drag (board ab-t30.12.3): the stage's drag goes on with drag events; the client gets it too.
    if (this.stage && (method === "Page.javascriptDialogOpening" || method === "Page.javascriptDialogClosed" || method === "Page.frameNavigated" || method === "Inspector.targetCrashed"
      || method === "Page.frameStartedNavigating" || method === "Page.frameStoppedLoading" || method === "Input.dragIntercepted"
      || method === "Target.attachedToTarget" || method === "Target.detachedFromTarget")) this.stage.event(this.stagePage(tab), source.sessionId, method, params);
    if (method === "Target.detachedFromTarget") { this.children.delete(params.sessionId); this.childTargets.delete(params.sessionId); }
    if (method === "Page.downloadWillBegin" || method === "Page.downloadProgress") this.onDownload(owner, tab.id, method, params);
    let p = hidesCookies(method) ? hideCookies(params) : params;
    if (p.targetInfo) p = { ...p, targetInfo: { ...p.targetInfo, browserContextId: DEFAULT_CONTEXT } };
    // An event of a child session (a frame or a worker) goes to the owner once; an event of the tab to each of its sessions.
    if (source.sessionId) owner.event(source.sessionId, method, p);
    else for (const sid of tab.sessions) owner.event(sid, method, p);
  }

  /** A Fetch event that the merge guard gives the tab's owner (C11): with its cookie values hidden; false when no session takes it. */
  private deliverFetch(tab: Tab, source: { sessionId?: string }, method: string, params: any): boolean {
    const owner = tab.owner;
    if (this.tabs.get(tab.id) !== tab || !owner || !this.conns.has(owner) || (!source.sessionId && !tab.sessions.size)) return false;
    const p = hideCookies(params);
    if (source.sessionId) owner.event(source.sessionId, method, p);
    else for (const sid of tab.sessions) owner.event(sid, method, p);
    return true;
  }

  /**
   * A target that the model never reports, which Chrome attached through a page's auto-attach (a service worker of the
   * page: Playwright sets waitForDebuggerOnStart on each page). It must not stay paused or attached: the model lets it
   * run, detaches it from its parent session after the run's answer, and drops its events.
   */
  private hide(tab: Tab, source: { sessionId?: string }, p: any): void {
    this.hidden.set(p.sessionId, tab.id);
    const parent = source.sessionId ? { tabId: tab.id, sessionId: source.sessionId } : { tabId: tab.id };
    const detach = () => void this.bridge.call("debugger.sendCommand", [parent, "Target.detachFromTarget", { sessionId: p.sessionId }]).catch(() => {});
    if (!p.waitingForDebugger) return detach();
    // Measured (Chromium 156): a detach sent with the run, before its answer, drops the run; the worker stays paused with no
    // session, its registration gets no worker (navigator.serviceWorker.ready never resolves) and its unregister() never ends.
    this.bridge.call("debugger.sendCommand", [{ tabId: tab.id, sessionId: p.sessionId }, "Runtime.runIfWaitingForDebugger", {}]).then(detach, detach);
  }

  /**
   * A new tab that the relay did not create (a popup, the receiver's about:blank tab of its window rule, the
   * operator's tab). It joins a scope only by the receiver's bridge.tabScope (C10, C11): the receiver enforces each
   * tab's list, so the relay never computes a tab's scope itself. For a popup the event comes before its tabs.onCreated
   * in practice (keptScopes); else the model keeps the tab with no scope, attached and held as the receiver reported
   * it, for up to TAB_SCOPE_WAIT_MS. With no scope then, it is released and detached, as a tab of no scope; a later
   * bridge.tabScope still puts it in its scope, as a free tab (onTabScope).
   */
  private async onCreated(ev: any): Promise<void> {
    const link = this.link;
    if (!Number.isInteger(ev.tab?.id)) return;
    if (this.removedTabs.has(ev.tab.id)) return void this.seenWaiters.get(ev.tab.id)?.();
    const tab = this.tabOf(ev.tab.id);
    tab.attached = !!ev.attached; tab.held = !!ev.held; tab.seen = true;
    if (Number.isInteger(ev.tab.windowId)) this.newTabOnTop(tab, ev.tab.windowId, ev.tab.active === true);
    this.seenWaiters.get(tab.id)?.();
    if (this.creating.size) await Promise.allSettled([...this.creating]);
    if (tab.claimed || link !== this.link || this.tabs.get(tab.id) !== tab) return;
    tab.claimed = true;
    // The opener comes from Chrome's own target info: chrome.tabs' openerTabId named the active tab instead of the tab
    // that called window.open (measured).
    let info: any;
    const targetInfo = async () => (info ??= await this.bridge.call("debugger.sendCommand", [{ tabId: tab.id }, "Target.getTargetInfo", {}]).then((r) => r?.targetInfo ?? null, () => null));
    let popup = false;
    if (tab.attached && tab.held && this.secrets.size) {
      const opener = (await targetInfo())?.openerId;
      if (link !== this.link || this.tabs.get(tab.id) !== tab) return;
      const from = typeof opener === "string" ? this.byTarget(opener) : undefined;
      if (typeof info?.targetId === "string") tab.targetId ??= info.targetId;
      if (from && from !== tab && this.secrets.has(from.id)) { this.watchPopup(tab, from.id); popup = true; }
    }
    const kept = this.keptScopes.get(tab.id);
    this.keptScopes.delete(tab.id);
    tab.scope ??= kept ?? await this.scopeWait(tab);
    if (link !== this.link || this.tabs.get(tab.id) !== tab) return;
    const leave = async () => { if (popup || !this.secrets.has(tab.id)) this.release(tab); await this.detach(tab, !popup); };
    if (!tab.scope) {
      tab.late = true;
      if (tab.attached) await leave();
      return;
    }
    if (tab.attached) {
      const i = await targetInfo();
      const opener = i?.openerId ? this.byTarget(i.openerId) : undefined;
      if (i?.targetId) tab.targetId ??= i.targetId;
      if (opener && opener !== tab && opener.scope === tab.scope) tab.opener = opener.id;
    }
    // The second line of C11's job page's new windows on the Mac: the receiver minimizes it; the front stays taken.
    if (this.jobPort?.minimized && this.jobKey !== null && this.jobScope(tab.scope) && tab.opener !== null) this.log(JOB_PAGE_TEXT.reached(tab.scope));
    tab.targetId ??= await this.targetIdOf(tab.id);
    if (this.tabs.get(tab.id) !== tab) return;
    const w = this.secretTabs.get(tab.id);
    if (w && this.secrets.has(tab.id) && w.link === this.link) { w.target = tab.targetId; this.saveWatchFile(); }
    await this.announce(tab);
    // Nobody took it: it carries no debugger until a connection attaches.
    if (!tab.sessions.size && tab.attached) await leave();
  }

  /** Up to TAB_SCOPE_WAIT_MS for the tab's bridge.tabScope: its scope, or null. */
  private scopeWait(tab: Tab): Promise<string | null> {
    return new Promise((resolve) => {
      const done = (scope: string | null) => { clearTimeout(timer); if (this.scopeWaiters.get(tab.id) === done) this.scopeWaiters.delete(tab.id); resolve(scope); };
      const timer = setTimeout(() => done(null), TAB_SCOPE_WAIT_MS);
      this.scopeWaiters.set(tab.id, done);
    });
  }

  /**
   * C10's bridge.tabScope: the receiver gave a tab a scope itself (a popup takes its opener's, a replaced tab its old
   * one). The relay never puts a tab in a scope that the receiver did not report.
   */
  private onTabScope(tabId: unknown, scope: unknown): void {
    if (!Number.isInteger(tabId) || (tabId as number) < 0 || !this.isScope(scope)) return;
    const id = tabId as number;
    const tab = this.tabs.get(id);
    // Before the tab's tabs.onCreated or tabs.onReplaced: kept for it, until its tabs.onRemoved.
    if (!tab) { this.keptScopes.set(id, scope); return; }
    if (tab.scope !== null) {
      // The receiver changes no tab's scope (a replaced tab has a new id), so this names the scope that the tab has.
      if (tab.scope !== scope) this.log(`relay: bridge.tabScope of tab ${id} names another scope than the model's; the tab keeps its scope`);
      return;
    }
    tab.scope = scope;
    const waiter = this.scopeWaiters.get(id);
    if (waiter) { waiter(scope); return; }
    if (tab.late) void this.joinLate(tab).catch((e) => this.log(`relay: tab ${id}: ${(e as Error).message}`));
  }

  /** A tab whose bridge.tabScope came after TAB_SCOPE_WAIT_MS joins its scope as a free tab (it was detached at the end of the wait). */
  private async joinLate(tab: Tab): Promise<void> {
    tab.late = false;
    tab.targetId ??= await this.targetIdOf(tab.id);
    if (this.tabs.get(tab.id) !== tab) return;
    await this.announce(tab);
  }

  /** The tab leaves the model; `ended`: it closed (tabs.onRemoved, or the receiver's map has it no more), not an orphan or a replaced tab. */
  private removed(tabId: number, ended = false): void {
    if (ended) {
      const watched = this.secretTabs.delete(tabId);
      this.secrets.delete(tabId); this.closeSent.delete(tabId); this.closeFails.delete(tabId); this.unguarded.delete(tabId);
      clearTimeout(this.closeRetries.get(tabId));
      this.closeRetries.delete(tabId);
      if (watched) this.saveWatchFile();
    }
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.stageDrop(tabId, "tab", ended);
    // Its point and its cover mark go, its hold ends, and the front page is unknown when it was this page (C11).
    this.endHold(tab);
    if (tab.targetId) { this.points.delete(tab.targetId); this.coverMarks.delete(tab.targetId); }
    if (this.front === tab) { this.front = null; this.frontWindow = null; }
    this.dropSessions(tab);
    this.tabs.delete(tabId);
    this.endTabDownloads(tabId);
    if (tab.targetId) for (const c of this.conns) if (c.discover && c.scope === tab.scope) c.event(undefined, "Target.targetDestroyed", { targetId: tab.targetId });
  }

  // ------------------------------------------------------------------ downloads (the design, section 4.5)

  // Browser.setDownloadBehavior is refused to an extension, so Chrome saves each download in its own folder. The
  // model turns the tab's Page.download* events into the Browser.download* events that the client expects, and
  // copies the finished file to the client's download folder. For a connection of a remote admission it then removes
  // Chrome's own copy (C11, the remote scope's folder; board ab-v16.94.7.8).
  private onDownload(c: Conn, tab: number, method: string, p: any): void {
    if (method === "Page.downloadWillBegin") {
      const d: Download = { conn: c, tab, url: p.url, name: p.suggestedFilename || p.guid, began: Date.now() };
      // Chrome's item of a download is tied by its URL (onDownloadItem): two downloads of the same URL can take each
      // other's item, so a download of another scope with that URL makes both shared, and neither copy is removed.
      for (const o of this.downloads.values()) if (o.url === d.url && o.conn.scope !== c.scope) o.shared = d.shared = true;
      this.downloads.set(p.guid, d);
      if (c.admission === "remote") { d.timer = setTimeout(() => this.track(d.conn, this.boundEnd(p.guid, d, "time")), this.remoteDownloadMaxMs); d.timer.unref(); }
      if (c.download?.events) c.event(undefined, "Browser.downloadWillBegin", p);
      return;
    }
    const d = this.downloads.get(p.guid);
    if (!d) return;
    if (p.state === "completed") { this.track(d.conn, this.finish(p.guid, d, p)); return; }
    if (p.state === "canceled") this.endDownload(p.guid, d);
    if (d.conn.download?.events) d.conn.event(undefined, "Browser.downloadProgress", p);
    if (p.state === "inProgress" && d.conn.admission === "remote" && p.receivedBytes > this.remoteDownloadMaxBytes) this.track(d.conn, this.boundEnd(p.guid, d, "size"));
  }

  /**
   * A finished download: the client hears "completed" only when its file is in its folder, else "canceled". The copy's
   * search is by the id of the item that onDownloadItem tied to the download, else among Chrome's items of the download's
   * time (untiedItem; board ab-v16.94.36). The copy by the tied item's id waits while Chrome has another item of the
   * download's final URL that no download of its scope holds (foreignItem; board ab-v16.94.37), and gives no file when
   * that stays so until the end of the wait. For a connection of a remote admission the model also reads Chrome's item of
   * the download by its id (the tied item only; never an item that another search found), also when the client has no
   * folder (the MCP's Playwright connects with noDefaults and sets no download behavior), and before the client hears the
   * end it removes Chrome's copy (removeChromeCopy). A failed removal changes nothing that the client hears. A local
   * connection gets no removal.
   */
  private async finish(guid: string, d: Download, p: any): Promise<void> {
    d.ending = true;
    const behavior = d.conn.download?.behavior, dir = d.conn.download?.path;
    const copy = !!dir && (behavior === "allowAndName" || behavior === "allow");
    const remove = d.conn.admission === "remote" && this.chromeDownloads !== null;
    let done = !copy;
    /** The complete item that a search by the tied item's id gave: the only item that a removal may take. */
    let own: ChromeItem | null = null;
    try {
      for (const end = Date.now() + this.downloadWaitMs; (!done || (remove && own === null)) && Date.now() < end; await sleep(100)) {
        const byId = d.item !== undefined;
        // After the copy (or with none) only the removal searches, and only by the tied item's id.
        if (done && !byId) continue;
        const [item] = byId ? await this.bridge.call<any[]>("downloads.search", [{ id: d.item }]) : [await this.untiedItem(guid, d)];
        if (item?.state === "complete" && item.filename) {
          if (byId) own = item;
          if (!done && !(byId && await this.foreignItem(d))) {
            // allowAndName: Playwright and agent-browser read <downloadPath>/<guid>.
            if (copy) await copyFile(item.filename, join(dir!, basename(behavior === "allowAndName" ? guid : d.name)));
            done = true;
          }
        }
      }
    } catch (e) { this.log(`relay: download ${copy ? "copy" : "search"} failed (${(e as NodeJS.ErrnoException).code ?? "error"})`); }
    if (!done) this.log("relay: a download did not reach the client's folder; it is reported as canceled");
    if (remove) await this.removeChromeCopy(guid, d, own);
    this.endDownload(guid, d);
    if (d.conn.download?.events) d.conn.event(undefined, "Browser.downloadProgress", done ? p : { ...p, state: "canceled" });
  }

  /**
   * Chrome's own copy of a remote admission's download (C11, the remote scope's folder; board ab-v16.94.7.8), at the end of
   * the model's handling of the download. No removal when a download of another scope had the same URL while it ran; or
   * with no complete item of its own (no tied item, or none complete within the wait); or when that item is not this
   * download's: its `finalUrl` is not the download's URL, it started more than DOWNLOAD_ITEM_SLACK_MS before the model got
   * Page.downloadWillBegin (or names no start), it is incognito or the act's, or another download of the model holds it;
   * or when Chrome has another item of the URL in that time (otherItemOfUrl), or that search fails. The checks of the model
   * run again after the search. Then only through the guard of chrome-downloads.ts. Its line names the scope and the
   * reason or the error's code, never a path.
   */
  private async removeChromeCopy(guid: string, d: Download, item: ChromeItem | null): Promise<void> {
    const guard = this.chromeDownloads!;
    const why = this.notOwnCopy(guid, d, item) ?? await this.otherItemOfUrl(d, item!) ?? this.notOwnCopy(guid, d, item);
    const r = why === null ? guard.remove(item!.filename) : { removed: false as const, why };
    this.log(r.removed ? `relay: Chrome's copy of a download of scope ${d.conn.scope} is removed`
      : `relay: Chrome's copy of a download of scope ${d.conn.scope} is not removed (${r.why})`);
  }

  /** The model's own reason not to remove Chrome's copy of the download (removeChromeCopy), or null. */
  private notOwnCopy(guid: string, d: Download, item: ChromeItem | null): string | null {
    if (d.shared) return CHROME_COPY.otherScope;
    if (item === null || d.item === undefined || item.id !== d.item) return CHROME_COPY.noItem;
    const started = typeof item.startTime === "string" ? Date.parse(item.startTime) : NaN;
    if (typeof item.finalUrl !== "string" || item.finalUrl !== d.url || !(started >= d.began - DOWNLOAD_ITEM_SLACK_MS) || (item.incognito === true) !== this.jobDownload(d)
      || this.hiddenDownloads.has(d.item) || [...this.downloads].some(([g, o]) => g !== guid && o.item === d.item)) return CHROME_COPY.notOwn;
    return null;
  }

  /** The download work of a connection that runs on after its call (a copy, a removal of Chrome's copy, a cancel). */
  private readonly work = new Map<Conn, Set<Promise<unknown>>>();
  private track(c: Conn, p: Promise<unknown>): void {
    let set = this.work.get(c);
    if (!set) this.work.set(c, (set = new Set()));
    const s = set;
    s.add(p);
    void p.catch(() => {}).finally(() => { s.delete(p); if (!s.size && this.work.get(c) === s) this.work.delete(c); });
  }

  /**
   * C13, the order at the job's end: true once the model has no download of `c` (also one that left it while Chrome
   * runs its item) and none of its download work runs, false after `ms`.
   */
  async downloadsSettled(c: Conn, ms: number): Promise<boolean> {
    const busy = () => [...this.downloads.values()].some((d) => d.conn === c) || [...this.endedTies.values()].some((e) => e.d.conn === c) || (this.work.get(c)?.size ?? 0) > 0;
    for (const end = Date.now() + ms; busy(); await sleep(50)) if (Date.now() >= end) return false;
    return true;
  }

  /** A download of a triggered job's connection: its items are the job window's incognito ones (C11, the job window). */
  private jobDownload(d: Download): boolean { return this.jobConn(d.conn); }

  /**
   * The copy's and the cancel's item of a download with no tied item (board ab-v16.94.36). chrome.downloads.search's `url`
   * matches the URL before the redirects (measured), so the search is by the start (itemsOfTime), and the item is the
   * one whose `finalUrl` is the download's URL. Only when it is the one item of that time whose `finalUrl` or `url` is the
   * download's URL, it started at most DOWNLOAD_ITEM_SLACK_MS before the model got Page.downloadWillBegin and at most
   * DOWNLOAD_ITEM_LATE_MS after it (board ab-v16.94.37), and it is no incognito item, no item of the act and no item that
   * another download holds or held; else none, and the client hears "canceled" at the end of the wait. The removal of
   * Chrome's copy never takes this item.
   */
  private async untiedItem(guid: string, d: Download): Promise<any> {
    const items = await this.itemsOfTime(d);
    if (items === null) return undefined;
    const ofUrl = items.filter((i) => i.finalUrl === d.url || i.url === d.url);
    const [item] = ofUrl;
    if (ofUrl.length !== 1 || item.finalUrl !== d.url || !(itemTime(item.startTime) >= d.began - DOWNLOAD_ITEM_SLACK_MS) || (item.incognito === true) !== this.jobDownload(d)
      || this.hiddenDownloads.has(item.id) || this.endedItems.has(item.id) || [...this.downloads].some(([g, o]) => g !== guid && o.item === item.id)) return undefined;
    return item;
  }

  /**
   * Chrome's items of the download's time (board ab-v16.94.37): one downloads.search by the start (DOWNLOAD_ITEM_SLACK_MS
   * before the model got Page.downloadWillBegin, or later, as otherItemOfUrl), without an item that started more than
   * DOWNLOAD_ITEM_LATE_MS after the model got the event (a later download's, N4) or that ended before it (an earlier
   * download's, N3: a repeat of the URL), and without an interrupted item: Chrome gives a canceled or failed item no
   * `endTime`, and it is never the item of a download that the model copies or cancels (review-210 B1). An item with no
   * start or no end stays. Null when the answer is no list.
   */
  private async itemsOfTime(d: Download): Promise<any[] | null> {
    const items = await this.bridge.call<unknown>("downloads.search", [{ startedAfter: new Date(d.began - DOWNLOAD_ITEM_SLACK_MS - 1).toISOString() }]);
    if (!Array.isArray(items)) return null;
    return items.filter((i) => typeof i === "object" && i !== null && i.state !== "interrupted"
      && !(itemTime(i.startTime) > d.began + DOWNLOAD_ITEM_LATE_MS) && !(itemTime(i.endTime) < d.began));
  }

  /**
   * Board ab-v16.94.37 (N2): the copy and the cancel by the tied item's id take no item while Chrome has an item of the
   * download's time (itemsOfTime), other than the tied one, whose final URL (as the tie reads it) is the download's URL and
   * that no download of the same scope holds or held (endedItems): an item of another scope's download, or of a download
   * that the model does not follow (a tab with no client). Two downloads in a race can take each other's item
   * (onDownloadItem), so the tied item may be that one's. Also when the answer is no list; a failed search throws. Two
   * downloads of one scope and one URL may share an item: those items stop nothing. The reason (NO_CANCEL), else null.
   */
  private async foreignItem(d: Download): Promise<string | null> {
    const items = await this.itemsOfTime(d);
    if (items === null) return NO_CANCEL.noList;
    const scope = d.conn.scope;
    return items.some((i) => i.id !== d.item && itemFinalUrl(i) === d.url && this.endedItems.get(i.id)?.scope !== scope
      && ![...this.downloads.values()].some((o) => o.item === i.id && o.conn.scope === scope)) ? NO_CANCEL.otherItem : null;
  }

  /**
   * The download leaves the model. Its item stays its scope's (endedItems) for DOWNLOAD_ITEM_SLACK_MS after this end, also
   * when no download runs (a repeat of the URL after a canceled download; review-210 B1), and after that while a download
   * runs that began at most DOWNLOAD_ITEM_SLACK_MS after this end; for a later download the item ended before it began.
   */
  private endDownload(guid: string, d: Download): void {
    const now = Date.now();
    clearTimeout(d.timer);
    this.downloads.delete(guid);
    if (d.item !== undefined) this.endedItems.set(d.item, { scope: d.conn.scope, at: now });
    const first = Math.min(now, ...[...this.downloads.values()].map((o) => o.began));
    for (const [id, e] of this.endedItems) if (e.at < first - DOWNLOAD_ITEM_SLACK_MS) this.endedItems.delete(id);
  }

  /**
   * Board ab-v16.94.38: the model's own end of a download that Chrome will not end for its client: a cancel of the model
   * that cancels no item (cancelTied, Browser.cancelDownload; N5: a stream may never end), or a download whose tab's events
   * stop (endTabDownloads). The download leaves the model (endDownload: its item's record stays DOWNLOAD_ITEM_SLACK_MS),
   * and its client hears "canceled" at once. Not for a download that Chrome reported complete: finish ends it. The log
   * line names the scope and the step, never a path or a URL.
   */
  private ownEnd(guid: string, d: Download, what: string): void {
    if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
    this.log(`relay: a download of scope ${d.conn.scope} is reported as canceled: ${what}`);
    this.leaveOwn(guid, d);
    if (d.conn.download?.events) d.conn.event(undefined, "Browser.downloadProgress", { guid, totalBytes: 0, receivedBytes: 0, state: "canceled" });
  }

  /**
   * The model's own end of a download (ownEnd, the connection's end): it leaves the model, and its tied item stays in
   * endedTies. When Chrome already reported that item complete, no later event of it comes: the removal of Chrome's copy
   * goes now (removeEnded). A remote admission's download leaves at its connection's end only from close's finally:
   * endTabDownloads during close's detaches ends none of them (connEnding).
   */
  private leaveOwn(guid: string, d: Download): void {
    this.endDownload(guid, d);
    if (d.conn.admission === "remote" && !this.conns.has(d.conn) && d.itemEnd === undefined) this.track(d.conn, this.cancelAtEnd(d));
    if (d.item === undefined) return;
    if (d.itemEnd === "complete") { this.track(d.conn, this.removeEnded(guid, d)); return; }
    const now = Date.now();
    for (const [id, e] of this.endedTies) if (e.at < now - this.endedTiesMs) this.endedTies.delete(id);
    this.endedTies.set(d.item, { guid, d, at: now });
    for (const id of this.endedTies.keys()) { if (this.endedTies.size <= this.endedTiesMax) break; this.endedTies.delete(id); }
  }

  /**
   * C11's bounds of a remote admission's download (REMOTE_DOWNLOAD_MAX_MS, REMOTE_DOWNLOAD_MAX_BYTES). The own end goes
   * before the cancel: Chrome's end of the cancelled item would end the download with no line.
   */
  private async boundEnd(guid: string, d: Download, bound: "time" | "size"): Promise<void> {
    if (this.downloads.get(guid) !== d || d.ending || d.bound || this.connEnding(d)) return;
    d.bound = true;
    const why = await this.tiedWhy(d);
    if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
    this.ownEnd(guid, d, `it ran past the ${bound} bound${why === null ? "" : `; the model cancels no item (${why}), and Chrome's download runs on`}`);
    if (why === null && d.itemEnd === undefined) await this.bridge.call("downloads.cancel", [d.item]).catch(() => {});
  }

  /** A remote admission's download whose connection's end (close) has begun: only that end acts on it. */
  private connEnding(d: Download): boolean { return d.conn.admission === "remote" && !this.conns.has(d.conn); }

  /** C11, a remote connection's end. An item that Chrome reported ended meanwhile has left endedTies: no cancel. */
  private async cancelAtEnd(d: Download): Promise<void> {
    const why = await this.tiedWhy(d);
    if (why !== null) { this.log(`relay: Chrome's download of scope ${d.conn.scope} runs on: its connection ended, and the model cancels no item (${why})`); return; }
    if (this.endedTies.get(d.item!)?.d === d) await this.bridge.call("downloads.cancel", [d.item]).catch(() => {});
  }

  /**
   * Browser.cancelDownload's rule without ownItem's untied item, for the cancels that no client asked for: a search by the
   * URL can find the operator's or another scope's download. Null: d.item is the download's own.
   */
  private async tiedWhy(d: Download): Promise<string | null> {
    if (d.item === undefined) return NO_CANCEL.noTiedItem;
    try { return await this.foreignItem(d); } catch { return NO_CANCEL.searchFailed; }
  }

  /**
   * Board ab-v16.94.38 (review-210 N2): the tab's events stop, so Chrome sends no end of its running downloads to the
   * model: the tab closed or left the model (removed), or it carries no debugger (detached: the model's detach at the
   * end of its last session or of its connection, and Chrome's debugger.onDetach). A download's events come from the
   * debugger of the tab where it began, and a later debugger of the tab gets none of them (not measured). Each such
   * download ends as the model's own end (ownEnd). A download of an open connection of a remote admission stays
   * (byItem): Chrome ends a new tab whose first navigation is a download right after that download begins (measured,
   * Chromium 156, 2026-12-07), and then completes the file. Chrome's item ends it (followByItem).
   */
  private endTabDownloads(tabId: number): void {
    for (const [guid, d] of [...this.downloads]) {
      if (d.tab !== tabId || d.byItem || d.ending) continue;
      if (d.conn.admission !== "remote" || !this.conns.has(d.conn)) { this.ownEnd(guid, d, "its tab closed or carries no debugger"); continue; }
      d.byItem = true;
      if (d.itemEnd) this.endByItem(guid, d, d.itemEnd);
      else this.track(d.conn, this.followByItem(guid, d));
    }
  }

  private endByItem(guid: string, d: Download, state: "complete" | "interrupted"): void {
    if (this.downloads.get(guid) !== d || d.ending) return;
    if (state === "complete") { this.track(d.conn, this.finish(guid, d, { guid, totalBytes: 0, receivedBytes: 0, state: "completed" })); return; }
    this.endDownload(guid, d);
    if (d.conn.download?.events) d.conn.event(undefined, "Browser.downloadProgress", { guid, totalBytes: 0, receivedBytes: 0, state: "canceled" });
  }

  /**
   * The bound of a byItem download: keptDownloadMs from its tab's end, then the model ends it on its own and cancels its
   * tied item (tiedWhy), so a stream ends with no cancel of the client, and endedItems does not keep growing behind it.
   * downloads.onChanged gives no bytesReceived: the client's progress and REMOTE_DOWNLOAD_MAX_BYTES read this poll. An item
   * that only the copy's search found (untiedItem) can end the download here, but it is never the removal's or the cancel's.
   */
  private async followByItem(guid: string, d: Download): Promise<void> {
    let bytes = -1;
    for (const end = Date.now() + this.keptDownloadMs; Date.now() < end; await sleep(BY_ITEM_POLL_MS)) {
      if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
      let item: any;
      try { item = d.item !== undefined ? (await this.bridge.call<any[]>("downloads.search", [{ id: d.item }]))?.[0] : await this.untiedItem(guid, d); } catch { item = undefined; }
      if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
      if (item?.state === "complete") return this.endByItem(guid, d, "complete");
      if (item?.state === "interrupted" && d.item !== undefined) return this.endByItem(guid, d, "interrupted");
      const got = item?.bytesReceived;
      if (Number.isSafeInteger(got) && got !== bytes && d.conn.download?.events) {
        bytes = got;
        d.conn.event(undefined, "Browser.downloadProgress", { guid, totalBytes: Number.isSafeInteger(item.totalBytes) ? item.totalBytes : 0, receivedBytes: got, state: "inProgress" });
      }
      if (Number.isSafeInteger(got) && got > this.remoteDownloadMaxBytes) return this.boundEnd(guid, d, "size");
    }
    if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
    const why = await this.tiedWhy(d);
    if (this.downloads.get(guid) !== d || d.ending || this.connEnding(d)) return;
    // The own end first: Chrome's end of the cancelled item would end the download with no line.
    this.ownEnd(guid, d, `its tab closed, and it did not end within the download wait${why === null ? "" : `; the model cancels no item (${why}), and Chrome's download runs on`}`);
    if (why === null && d.itemEnd === undefined) await this.bridge.call("downloads.cancel", [d.item]).catch(() => {});
  }

  private async ownItem(guid: string, d: Download): Promise<{ id?: unknown; why: string | null }> {
    try {
      if (d.item !== undefined) { const why = await this.foreignItem(d); return why === null ? { id: d.item, why } : { why }; }
      const id = (await this.untiedItem(guid, d))?.id;
      return id === undefined ? { why: NO_CANCEL.noOwnItem } : { id, why: null };
    } catch { return { why: NO_CANCEL.searchFailed }; }
  }

  /**
   * C11, the remote scope's folder: Chrome's copy of a remote admission's download that left the model before Chrome
   * completed its tied item (leaveOwn), at that item's complete state. Only the tied item, by its id, through
   * removeChromeCopy's checks.
   */
  private async removeEnded(guid: string, d: Download): Promise<void> {
    if (d.conn.admission !== "remote" || this.chromeDownloads === null || d.item === undefined) return;
    let item: ChromeItem | null = null;
    try {
      const [found] = await this.bridge.call<any[]>("downloads.search", [{ id: d.item }]);
      if (found?.state === "complete" && found.filename) item = found;
    } catch (e) { this.log(`relay: download search failed (${(e as NodeJS.ErrnoException).code ?? "error"})`); }
    await this.removeChromeCopy(guid, d, item);
  }

  /**
   * Board ab-v16.94.7.10: Chrome's items that started at most DOWNLOAD_ITEM_SLACK_MS before the model got
   * Page.downloadWillBegin, or later (one downloads.search). When one of them other than the tied item has the download's
   * URL as its `finalUrl` or its `url`, the tied item may be that other download's (two downloads in a race; also one
   * that the model does not follow, of a tab with no client), so the reason; also when the search fails. Else null.
   */
  private async otherItemOfUrl(d: Download, own: ChromeItem): Promise<string | null> {
    try {
      const items = await this.bridge.call<unknown>("downloads.search", [{ startedAfter: new Date(d.began - DOWNLOAD_ITEM_SLACK_MS - 1).toISOString() }]);
      if (!Array.isArray(items)) return CHROME_COPY.searchFailed;
      return items.some((i) => i?.id !== own.id && (i?.finalUrl === d.url || i?.url === d.url)) ? CHROME_COPY.sameUrl : null;
    } catch { return CHROME_COPY.searchFailed; }
  }

  /**
   * Tie Chrome's new item to the first download of the model with its URL that has none. chrome.downloads' `url` is the URL
   * before redirects, CDP's the URL after them (the item's `finalUrl`). A download takes only an item whose `finalUrl` is
   * its URL (board ab-v16.94.7.10 for a remote admission, ab-v16.94.36 for a local one: an item whose `url` only is its URL
   * is another download's, one that the server redirected; the removal of Chrome's copy takes only this item). A local
   * download ties an item with no `finalUrl` by its `url`, as before.
   */
  private onDownloadItem(item: any): void {
    for (const [guid, d] of this.downloads) {
      const same = typeof item.finalUrl === "string" ? item.finalUrl === d.url : d.conn.admission === "local" && d.url === item.url;
      // C11, the job window: an incognito item is only a job's download's, and a job's download has only an incognito item.
      if (d.item !== undefined || !same || (item.incognito === true) !== this.jobDownload(d)) continue;
      d.item = item.id;
      if (d.conn.download?.behavior === "deny") this.track(d.conn, this.cancelTied(guid, d, "deny"));
      return;
    }
  }

  /**
   * A download that Chrome marks as dangerous waits for a person; agent mode cancels it and reports it canceled, so
   * download.path() does not wait. Also an item of a download that the model ended on its own (endedTies; review-211 B1):
   * its client heard "canceled" then. An item that Chrome reports ended leaves endedTies; when it is complete, a remote
   * admission's Chrome copy goes (removeEnded). The download that holds the item notes the end, and a byItem download
   * ends by it.
   */
  private onDownloadChange(delta: any): void {
    const state = delta.state?.current;
    if (state === "complete" || state === "interrupted") {
      const ended = this.endedTies.get(delta.id);
      this.endedTies.delete(delta.id);
      if (state === "complete" && ended) this.track(ended.d.conn, this.removeEnded(ended.guid, ended.d));
      for (const [guid, d] of [...this.downloads]) {
        if (d.item !== delta.id) continue;
        d.itemEnd = state;
        if (d.byItem) this.endByItem(guid, d, state);
      }
    }
    const danger = delta.danger?.current;
    if (!danger || SAFE_DANGER.has(danger)) return;
    for (const [guid, d] of this.downloads) if (d.item === delta.id) this.track(d.conn, this.cancelTied(guid, d, "danger"));
    const ended = this.endedTies.get(delta.id);
    if (ended) this.track(ended.d.conn, this.cancelTied(ended.guid, ended.d, "danger"));
  }

  /**
   * Board ab-v16.94.38 (review-210): the model's immediate cancel of a download's tied item, for the client's deny behavior
   * and for an item that Chrome marks as dangerous. In a tie race the tied item can be another scope's download's or one
   * of a tab with no client, so the model cancels it only when Chrome has no other item of its final URL in its time that
   * no download of its scope holds (foreignItem, as the copy and Browser.cancelDownload). Else, and when that search fails
   * or gives no list, it cancels no item, and the client hears "canceled" at once (ownEnd). After a cancel, a dangerous
   * item's download ends at once, as before; the deny behavior's ends at Chrome's canceled event, as before. A download
   * that Chrome ended in the meantime (its canceled event, or finish: complete) is left as it is. A download that the
   * model ended on its own (endedTies: its tab closed during the check, or before a danger mark) still gets the cancel of
   * its item when the check passes, and its client, which heard "canceled" then, hears nothing more (review-211 B1).
   */
  private async cancelTied(guid: string, d: Download, kind: "deny" | "danger"): Promise<void> {
    let why: string | null;
    try { why = await this.foreignItem(d); } catch { why = NO_CANCEL.searchFailed; }
    const ownEnded = this.endedTies.get(d.item!)?.d === d;
    if (d.ending || (this.downloads.get(guid) !== d && !ownEnded)) return;
    if (why !== null) return this.ownEnd(guid, d, `${kind === "deny" ? "the deny behavior" : "the cancel of a dangerous file"} cancels no item (${why})`);
    if (ownEnded) this.endedTies.delete(d.item!);
    this.bridge.call("downloads.cancel", [d.item]).catch(() => {});
    if (kind === "deny" || ownEnded) return;
    this.endDownload(guid, d);
    if (d.conn.download?.events) d.conn.event(undefined, "Browser.downloadProgress", { guid, totalBytes: 0, receivedBytes: 0, state: "canceled" });
  }

  // ------------------------------------------------------------------ permissions and content settings

  /** The connection's scope's list covers the host (C11: a grant reaches no host off its own scope's list). */
  private coveredFor(c: Conn, host: string): boolean {
    return covers(this.entriesOf(c.scope) ?? [], host);
  }

  private queueSettings(step: () => Promise<unknown>): Promise<unknown> {
    const run = this.settings.then(step);
    this.settings = run.catch((e) => this.log(`relay: content settings failed: ${e.message}`));
    return run;
  }

  /**
   * Set each content-setting type again: the grants of the open connections that their own scope's list still covers,
   * and automatic downloads for each entry of every list (C11). A content setting acts on the whole profile, so a grant
   * of one scope applies to another scope's tab on the same host, when that scope's list holds the host too.
   */
  private async rebuild(types: Iterable<string>): Promise<void> {
    for (const type of types) {
      await this.bridge.call("contentSettings.clear", [type]);
      const patterns = new Set<string>();
      if (type === "automaticDownloads") for (const d of this.allowlist?.union() ?? []) patterns.add(`*://*.${d}/*`);
      for (const c of this.conns) for (const g of c.grants) if (g.type === type && this.coveredFor(c, /^[^:]+:\/\/(?:\*\.)?([^:/]+)/.exec(g.pattern)?.[1] ?? "")) patterns.add(g.pattern);
      for (const primaryPattern of patterns) await this.bridge.call("contentSettings.set", [type, { primaryPattern, setting: "allow" }]);
    }
  }

  /** A window call acts only on a window that holds a tab of the connection's scope. */
  private async windowInScope(c: Conn, windowId: unknown, tabIds: number[] = []): Promise<any> {
    if (typeof windowId !== "number") throw new Error(TEXT.noWindow);
    const inWindow = await this.bridge.call<any[]>("tabs.query", [{ windowId }]);
    // The act window (and each window of an incognito tab) is in no window lookup (C11, the refusals).
    if (inWindow.some((t) => t?.incognito === true || this.hiddenTabs.has(t?.id))) throw new Error(TEXT.noWindow);
    if (!inWindow.some((t) => this.tabs.get(t.id)?.scope === c.scope)) throw new Error(TEXT.noWindow);
    tabIds.push(...inWindow.map((t) => t.id));
    return this.bridge.call("windows.get", [windowId]);
  }

  // ------------------------------------------------------------------ the model's calls

  private readonly handlers: Record<string, Handler> = {
    "Browser.getVersion": async () => {
      const ua = this.info?.userAgent ?? "";
      const version = this.info?.fullVersion || /Chrome\/([\d.]+)/.exec(ua)?.[1] || "";
      return { protocolVersion: "1.3", product: `Chrome/${version}`, revision: "", userAgent: ua, jsVersion: "" };
    },
    "Browser.close": async (c) => {
      // A client never ends the shared agent browser: Browser.close ends this connection only, after its answer.
      setTimeout(() => { c.socket.close(...CLOSE.browserClose); }, 0);
      return {};
    },
    "Browser.setDownloadBehavior": async (c, p) => {
      c.download = { behavior: String(p.behavior), path: p.downloadPath, events: !!p.eventsEnabled };
      return {};
    },
    "Browser.cancelDownload": async (c, p) => {
      // Board ab-v16.94.37 (N1): only the download's own item. The tied item, unless Chrome has another item of its final
      // URL that no download of its scope holds (foreignItem: the tie may have taken that download's item); with no tied
      // item, the one item that the copy would take (untiedItem). Else (also when a search fails) no item: the answer is
      // {}, as CDP's. With a cancel the client hears the download's end at Chrome's event (or finish's, when Chrome had
      // reported it complete). Board ab-v16.94.38 (review-210 N5): when it cancels no item, the client hears "canceled" at
      // once (ownEnd), so a download that never ends (a stream) does not leave the client waiting.
      const d = this.downloads.get(p.guid);
      if (!d || d.conn !== c) return {};
      const own = await this.ownItem(p.guid, d);
      if (this.connEnding(d)) return {};
      if (own.why === null) await this.bridge.call("downloads.cancel", [own.id]).catch(() => {});
      else this.ownEnd(p.guid, d, `Browser.cancelDownload cancels no item (${own.why})`);
      return {};
    },
    "Browser.grantPermissions": async (c, p) => {
      // The blanket Chrome's receiver grants nothing (its lists' union is empty): the model refuses each grant (C11).
      if (this.blanket) throw new Error(BLANKET_TEXT.grants);
      let patterns: string[];
      if (p.origin) {
        let u: URL;
        try { u = new URL(String(p.origin)); } catch { throw new Error(TEXT.notAllowed(String(p.origin))); }
        if (!this.coveredFor(c, u.hostname)) throw new Error(TEXT.notAllowed(u.hostname));
        patterns = [`${u.protocol}//${u.host}/*`];
      } else if (this.classScope(c.scope)) throw new Error(REPO_TEXT.grantNoOrigin);
      else patterns = (this.entriesOf(c.scope) ?? []).map((d) => `*://*.${d}/*`); // no origin: the scope's list
      const names: string[] = Array.isArray(p.permissions) ? p.permissions.map(String) : [];
      for (const name of names) if (!PERMISSIONS[name]) throw new Error(TEXT.permission(name));
      await this.clipboardChange(names.map((n) => PERMISSIONS[n]), () => this.queueSettings(async () => {
        for (const name of names) for (const pattern of patterns) {
          await this.bridge.call("contentSettings.set", [PERMISSIONS[name], { primaryPattern: pattern, setting: "allow" }]);
          c.grants.push({ type: PERMISSIONS[name], pattern });
        }
      }));
      return {};
    },
    "Browser.resetPermissions": async (c) => {
      const types = new Set(c.grants.map((g) => g.type));
      c.grants = [];
      await this.clipboardChange(types, () => this.queueSettings(() => this.rebuild(types)));
      return {};
    },
    "Browser.getWindowForTarget": async (c, p, _sid, page) => {
      const tab = p.targetId ? this.scoped(c, p.targetId) : page;
      if (!tab) throw new Error(TEXT.noTarget);
      const t = await this.bridge.call("tabs.get", [tab.id]);
      const w = await this.bridge.call("windows.get", [t.windowId]);
      return { windowId: t.windowId, bounds: { left: w.left, top: w.top, width: w.width, height: w.height, windowState: w.state } };
    },
    "Browser.getWindowBounds": async (c, p) => {
      const w = await this.windowInScope(c, p.windowId);
      return { bounds: { left: w.left, top: w.top, width: w.width, height: w.height, windowState: w.state } };
    },
    "Browser.setWindowBounds": async (c, p) => {
      const tabIds: number[] = [];
      await this.windowInScope(c, p.windowId, tabIds);
      const b = p.bounds ?? {}, update: Record<string, unknown> = {};
      for (const k of ["left", "top", "width", "height"]) if (b[k] !== undefined) update[k] = b[k];
      if (b.windowState) update.state = b.windowState;
      const change = async () => {
        // Any client's window change can change which window is on top (a "normal" state brings a minimized one up):
        // the front page is unknown (C11). It can move or resize a window: no kept geometry stays.
        if (Object.keys(update).length && this.front) this.setCover(this.front);
        this.front = null; this.frontWindow = null;
        for (const t of this.tabs.values()) this.dropGeo(t);
        if (Object.keys(update).length) await this.bridge.call("windows.update", [p.windowId, update]);
      };
      // With the paths on, the window moves only after the activation step that runs (a path that plays) and after the
      // catch-ups of its pages (review-68 B3).
      if (this.windowPerPage && this.paths === "on") await this.afterSteps(tabIds, change);
      else await change();
      return {};
    },
    "Target.setAutoAttach": async (c, p, sid) => {
      c.autoAttach = !!p.autoAttach; c.waitOnStart = !!p.waitForDebuggerOnStart; c.autoParent = sid;
      if (c.autoAttach) for (const tab of this.scopeTabs(c.scope)) await this.autoAttach(c, tab).catch((e) => this.log(`relay: attach of tab ${tab.id} failed: ${e.message}`));
      return {};
    },
    "Target.setDiscoverTargets": async (c, p) => {
      c.discover = !!p.discover;
      if (c.discover) for (const tab of this.scopeTabs(c.scope)) c.event(undefined, "Target.targetCreated", { targetInfo: await this.targetInfo(tab) });
      return {};
    },
    "Target.getTargets": async (c) => {
      const targetInfos = [];
      for (const tab of this.scopeTabs(c.scope)) targetInfos.push(await this.targetInfo(tab));
      return { targetInfos };
    },
    "Target.getTargetInfo": async (c, p) => {
      if (p.targetId) return { targetInfo: await this.targetInfo(this.scoped(c, p.targetId)) };
      return { targetInfo: { targetId: "agentwatch-browser", type: "browser", title: "", url: "", attached: true, canAccessOpener: false } };
    },
    "Target.getBrowserContexts": async () => ({ browserContextIds: [] }),
    "Target.createTarget": async (c, p) => {
      if (p.browserContextId && p.browserContextId !== DEFAULT_CONTEXT) throw new Error(TEXT.noContext);
      // C10: Chrome starts the first request of a tabs.create URL before the receiver can hold the tab. So the tab opens
      // at about:blank and gets the client's URL after the hold, as Playwright's newPage and goto do. With one window
      // per page (Linux) every page opens in a window of its own that takes no focus (C10's newWindow), also when the
      // client asks for a tab or a background tab: a background tab's page is hidden and draws nothing.
      const url = p.url && p.url !== "about:blank" ? String(p.url) : null;
      // C11, the job window: a triggered job's tab is the first tab of its own private window, never a tab of tabs.create.
      const job = this.jobConn(c);
      if (job && !this.jobPort) throw new Error(JOB_WINDOW_TEXT.noPort);
      const windowId = !job && !this.windowPerPage && !p.newWindow && p.background === true ? await this.lastWindow(c) : undefined;
      const flight = (async () => {
        if (job) return this.jobWindow(c, url);
        const own = this.windowPerPage || p.newWindow || (windowId === undefined && this.unfocusedFirstWindow && !(await this.hasNormalWindow()));
        // The scope is the second arg (C10): the receiver puts the tab under the scope's list before it answers, or
        // answers `no list for this scope` (the client gets it as -32000, C11) and opens no tab.
        const created = own ? (await this.bridge.call("windows.create", [this.bounded({ url: "about:blank", focused: false }), c.scope])).tabs[0]
          : await this.bridge.call("tabs.create", [{ url: "about:blank", active: !p.background, ...(windowId === undefined ? {} : { windowId }) }, c.scope]);
        // A line (or an end_scope) in the same read as the answer can have dropped the scope (review-58 B1): then the
        // tab never joins it. It is a tab of no scope for the model (its tabs.onCreated waits, then releases and
        // detaches it), and the receiver's sweep closes it.
        if (this.noListFor(c.scope)) throw new Error(NO_LIST_FOR_SCOPE);
        const tab = this.tabOf(created.id);
        if (Number.isInteger(created.windowId)) this.newTabOnTop(tab, created.windowId, true);
        tab.scope = c.scope; tab.claimed = true; tab.navigateTo = url;
        if (this.conns.has(c)) tab.owner = c;
        await this.seenEvent(tab);
        tab.targetId ??= await this.targetIdOf(tab.id);
        return tab;
      })();
      this.creating.add(flight);
      let tab: Tab;
      try { tab = await flight; } finally { this.creating.delete(flight); }
      if (job) await this.jobCookies(c, tab);
      if (!this.conns.has(c)) return this.unanswered(c, tab);
      for (const o of this.conns) if (o.discover && o.scope === c.scope) o.event(undefined, "Target.targetCreated", { targetInfo: await this.targetInfo(tab) });
      if (!this.conns.has(c)) return this.unanswered(c, tab);
      // The creator owns the new tab; Playwright expects Target.attachedToTarget before this answer. A client that waits
      // for the target gets the URL after its runIfWaitingForDebugger (forward), any other client at once.
      if (c.autoAttach) {
        const waiting = c.waitOnStart && tab.held;
        try { await this.autoAttach(c, tab, waiting); } catch (e) {
          if (!this.conns.has(c)) return this.unanswered(c, tab);
          throw e;
        }
        if (!waiting) void this.navigate(tab);
      } else {
        if (tab.held) this.release(tab);
        await this.navigate(tab, c);
        if (tab.attached && !tab.sessions.size) await this.detach(tab);
        if (!this.conns.has(c)) return this.unanswered(c, tab);
      }
      return { targetId: tab.targetId };
    },
    "Target.closeTarget": async (c, p) => {
      // The receiver's close (C10: Target.closeTarget through chrome.debugger, no beforeunload), in its removal queue,
      // with its window rule; the client gets the receiver's answer, an error of the window rule too. The rest of a
      // collected part of the tab goes first (review-126 B3), within STAGE_FLUSH_MS; with nothing to flush, tabs.remove
      // goes in the call's own turn (review-126b R3).
      const tab = this.scoped(c, p.targetId);
      const flush = this.stageFlush(tab);
      if (flush) await flush;
      await this.bridge.call("tabs.remove", [tab.id]);
      return { success: true };
    },
    "Target.activateTarget": async (c, p) => {
      const tab = this.scoped(c, p.targetId);
      // With the paths on it goes through the activation step: behind the chain and its tab's gate, and it answers after the step (C11).
      if (this.windowPerPage && this.pathsOn()) await this.chainStep(tab, "activateTarget");
      else await this.bridge.call("tabs.update", [tab.id, { active: true }]);
      return {};
    },
    "Target.attachToTarget": async (c, p, sid) => ({ sessionId: await this.newSession(c, this.scoped(c, p.targetId), sid, false, false) }),
    "Target.detachFromTarget": async (c, p) => {
      if (!c.sessions.has(p.sessionId)) throw new Error(TEXT.noSession);
      await this.endSession(c, p.sessionId);
      return {};
    },
    "Target.attachToBrowserTarget": async (c) => {
      const sessionId = newSessionId();
      c.browserSessions.add(sessionId);
      return { sessionId };
    },
    // On a page session with one window per page only (route): the page draws in its window, so focus emulation
    // would only make it report the focus while another page has it.
    [FOCUS_EMULATION]: async () => ({}),
    // The client's mark of a secret (C11, the input stage, the paste; board ab-t30.22), on the tab's own page session:
    // with the stage on, a step of the tab's gate that the stage answers; with the switch off, {} (no text pastes).
    [SECRET_INPUT]: async (c, p, sid, tab) => {
      if (!tab || !sid || !c.sessions.has(sid)) throw new Error(TEXT.generic(SECRET_INPUT));
      if (typeof p?.enabled !== "boolean") throw new Error("enabled must be true or false");
      if (!this.stage) return {};
      return new Promise<object>((resolve, reject) => this.forward(tab, undefined, SECRET_INPUT, { enabled: p.enabled }, (b: any) => (b.error ? reject(new Error(b.error.message)) : resolve(b.result ?? {}))));
    },
    // The sign-in act (C11): only a model with the act routes them here (route), on the root and on a browser session.
    "AgentBrowser.signIn": async (c, p) => {
      if (this.blanket) throw new Error(BLANKET_TEXT.signIns);
      if (!this.signInHost) throw new Error(TEXT.generic("AgentBrowser.signIn"));
      return this.signInHost.signIn({ scope: c.scope, admission: c.admission }, p && typeof p === "object" ? p : {});
    },
    "AgentBrowser.signIns": async (c) => {
      if (this.blanket) throw new Error(BLANKET_TEXT.signIns);
      if (!this.signInHost) throw new Error(TEXT.generic("AgentBrowser.signIns"));
      return this.signInHost.signIns({ scope: c.scope, admission: c.admission });
    },
  };
}
