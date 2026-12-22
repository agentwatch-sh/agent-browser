// The part of one repo profile (C12 and C11, the repo profiles; the per-repo profiles design,
// docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, sections 4.2 to 4.4), from the blanket part
// (../blanket/part.ts): its link, its start at a use (the Chrome, the receiver's hello with `repo_scopes`, the profile's
// set_scopes and the model's line), its stop by use, its fail-closed watch, its stops and its status row. The registry
// (registry.ts) holds one part for each key, with the cap.

import { isDeepStrictEqual } from "node:util";
import type { By } from "../control.ts";
import type { ReceiverPort } from "../receiver.ts";
import { RECEIVER_ADDRESSES, type AllowlistLine } from "../lists/scopes.ts";
import { Carrier } from "../link/carrier.ts";
import { LinkReceiverPort, NativeLink, NOT_CONNECTED_TEXT, type LinkPeerCheck } from "../link/link.ts";
import { versionAtLeast } from "../jobs/tabs.ts";
import { linkPeerCheck } from "../link/peer.ts";
import { PointerOps, xWorld, type XDisplay } from "../link/pointer-ops.ts";
import { FAIL_HOLD_MS, FAIL_HOLD_TEXT, holdOffEnd, isoOf, USE_RETRY_MS, useFailed } from "../unit/part.ts";
import { WRITE_WAIT_STOPS, type StopWrites } from "../unit/close-all.ts";
import { KILL_WAIT_MS, TERM_GRACE_MS } from "../unit/unit.ts";
import { PUSH_RETRY_MS, SCOPES_ADDRESSES_TEXT } from "../stage1c.ts";
import type { PeerReader } from "../../relay/peer.ts";
import type { Root } from "../../relay/scopes.ts";
import { PROFILE_NOT_READY, type RelayTransport } from "../../relay/endpoint.ts";
import type { HeldAnswer } from "../starts-held.ts";
import { listShaped, type ProfilePaths } from "./key.ts";
import type { ProfileChrome } from "./chrome.ts";
import { droppedHosts, type ProgramHostsFile } from "./program-hosts.ts";
import { cookieFor, type CdpCookie } from "./seed.ts";

/** The receiver's feature that takes a set_scopes with "*" for each local scope (C11, the receiver's part). */
export const RECEIVER_REPO_SCOPES = "repo_scopes";
/** The receiver's feature that takes a remote scope's "*" in the repo shape (C4, 0.3.23): only a travel's link has one. */
export const RECEIVER_TRAVEL_SCOPES = "travel_scopes";
/** C12: each start waits up to 30 s for the receiver's hello on the profile's link. */
export const PROFILE_HELLO_WAIT_MS = 30_000;
/** Linux: how long a start waits for Chrome to unpack the pinned receiver after an older first hello (C12, the Chrome and its display). */
export const PROFILE_RECEIVER_FOLDER_WAIT_MS = 10_000;
/** The wait for the confirm of the set_scopes and the model's readiness after the hello. */
export const PROFILE_READY_WAIT_MS = 30_000;
/** set_scopes' wait for an ok (C4). */
export const PROFILE_SCOPES_WAIT_MS = 10_000;
/** The fail-closed watch: a profile's Chrome whose link stays down this long stops. */
export const PROFILE_WATCH_MS = 60_000;
/** C12, the seed: a copy has at most 30 s; the seed's step before the set_scopes (beforeScopes) gets no more. */
export const PROFILE_SEED_STEP_MS = 30_000;
/** After that bound the step still clears the profile's cookies (seed.ts): no set_scopes goes before its end, at most this long. */
export const PROFILE_SEED_CLEAR_WAIT_MS = 10_000;
/** C11, the readiness: a request that waits for a profile's first start (the copy and the start) waits at most 60 s. */
export const FIRST_USE_WAIT_MS = 60_000;
/**
 * C11, the start at a use: an agent's use of a repo profile waits at most 60 s in all from its request, for the folder's
 * check, the cap's stop and the start, first or not (Profiles.wake); the start goes on after it.
 */
export const PROFILE_USE_WAIT_MS = 60_000;
/** C11, the readiness: the 503 of a request that waited past FIRST_USE_WAIT_MS; the copy and the start go on. */
export const FIRST_USE_TEXT = "The agent browser could not get ready: the first use of this repo's browser takes more than 60 s; connect again in a minute.";
/** C12, the Mac: the watch's note of a Chrome that started with no window and has no receiver link yet. */
export const PROFILE_QUIET_NOTE_MS = 15_000;
/** The Mac: how often the idle check reads ProfileKit.newerVersion at most (as MAC_VERSION_EVERY_MS). */
export const PROFILE_VERSION_EVERY_MS = 60_000;
/** C12, the session cookies across a stop: the read before a stop has at most 2 s, and the stop waits no longer. */
export const PROFILE_SESSION_READ_MS = 2_000;
/** C12, the session cookies across a stop: the set at the next start has at most 5 s. */
export const PROFILE_SESSION_SET_MS = 5_000;
/** The Mac's read (the Mac kit): the minimized fetch window alone can take up to 2 s (20 reads 100 ms apart). */
export const PROFILE_SESSION_READ_MS_MAC = 8_000;
/** The Mac's set (the Mac kit). */
export const PROFILE_SESSION_SET_MS_MAC = 10_000;
/**
 * C12: a set that runs out holds the start until its own end, at most this long more, so it never lands in Chrome after
 * the start's set_scopes or a send's import.
 */
export const PROFILE_SESSION_SET_LATE_MS = 10_000;
/** C12, the session cookies on disk: a write's end is the start of its UTC day + this many days + DISK_KEEP_MARK_S. */
export const DISK_KEEP_END_DAYS = 31;
/** An HTTP Expires date has whole seconds, so the half second marks the service's own ends (C4, the field ends). */
export const DISK_KEEP_MARK_S = 0.5;
/** C12, the session cookies on disk: the write's turn while the Chrome runs and its link is up. */
export const DISK_KEEP_EVERY_MS = 10 * 60_000;
/**
 * C12: the writes at the service's own stop, each read and set together, before any Chrome stops. The service's unit
 * stops the service 10 s after its SIGTERM (TimeoutStopSec=10): this, then a Chrome's close of at most 0.5 s
 * (CLOSE_SHUTDOWN_MS) and its stop of at most 5 s + 2 s.
 */
export const DISK_KEEP_SHUTDOWN_MS = 2_000;
/**
 * The Mac: launchd stops the service 20 s after its SIGTERM (its default ExitTimeOut, when the job's plist sets none):
 * this, then a Chrome's close of at most 2 s (CLOSE_SHUTDOWN_MS_MAC) and its stop of at most 5 s + 2 s. With
 * --exit-timeout the plist's ExitTimeOut holds a wait for the last write after the close too (exitWaitMs).
 */
export const DISK_KEEP_SHUTDOWN_MS_MAC = 8_000;
/** C12, the stops on a Mac: with --exit-timeout the service's own stop ends at least this long before launchd's end. */
export const EXIT_SPARE_MS = 3_000;
/**
 * C12, the stops on a Mac: with --exit-timeout, how long after `elapsedMs` of the service's own stop a wait for the last
 * write may still end, so that a Chrome's 5 s + 2 s of signals end EXIT_SPARE_MS before the timeout; 0 when none may.
 */
export const exitWaitMs = (exitTimeoutS: number, elapsedMs: number): number =>
  Math.max(0, exitTimeoutS * 1000 - EXIT_SPARE_MS - TERM_GRACE_MS - KILL_WAIT_MS - elapsedMs);
/**
 * Profiles.shutdown's option at the service's own stop, `elapsedMs` after its start: a bound only on a Mac with
 * --exit-timeout and time left (exitWaitMs); Linux never waits there, as its unit gives the stop 10 s.
 */
export function shutdownWait(o: { darwin: boolean; exitTimeoutS: number | undefined; elapsedMs: number }): { waitMs?: number } {
  const waitMs = o.darwin && o.exitTimeoutS !== undefined ? exitWaitMs(o.exitTimeoutS, o.elapsedMs) : 0;
  return waitMs > 0 ? { waitMs } : {};
}
const DAY_S = 86_400;
/** The end of a write at the wall time `ms`: the start of its UTC day + DISK_KEEP_END_DAYS days + DISK_KEEP_MARK_S. */
export const keepEnd = (ms: number): number => Math.floor(ms / (DAY_S * 1000)) * DAY_S + DISK_KEEP_END_DAYS * DAY_S + DISK_KEEP_MARK_S;
/** The receiver refuses an end that is not later than its clock (C4), so an end that near is not asked for. */
export const DISK_KEEP_ENDS_LEAD_S = 60;
/** The ends that the writes of the last DISK_KEEP_END_DAYS days gave, today's first, each at least DISK_KEEP_ENDS_LEAD_S ahead of `ms`. */
export const keepEnds = (ms: number): number[] =>
  Array.from({ length: DISK_KEEP_END_DAYS }, (_, i) => keepEnd(ms) - i * DAY_S).filter((e) => e >= ms / 1000 + DISK_KEEP_ENDS_LEAD_S);

/**
 * `use: false`: a start with no use (the send). `agent`: an agent's use, which C12's starts_held holds. `quiet`: a travel's
 * export or import at the origin (C12, the lease at the origin): it starts the Chrome of an away profile for that work
 * alone, with no use, no event, no seed and no share of the cap, and it skips held().
 */
export type WakeOptions = { use?: boolean; agent?: boolean; quiet?: boolean };

/**
 * A cause of the whole box that a start of the profile's Chrome found (C12, the status: the Mac's folder of the
 * profiles): the use gets the box's 503, with no failed start of the profile and no `stopped` of its own.
 */
export class ProfileBoxCause extends Error {}

export type ProfileState = "stopped" | "starting" | "ready" | "failed";

/** A row's text for an agent (C12, the status of the repo profiles). */
export const PROFILE_AGENT_TEXT: Readonly<Record<ProfileState, string>> = {
  stopped: "The agent browser is not running; it gets ready when an agent uses it.",
  starting: "The agent browser is getting ready; try again in a few seconds.",
  ready: "The agent browser is ready.",
  failed: "The agent browser of this repo could not get ready; the next use tries again.",
};

/** The reasons of a failed start, and the operator's sentences (C12). */
export const PROFILE_TEXT = {
  noHello: "this repo's extension did not connect in 30 s",
  tooOld: "this repo's extension is too old for per-repo profiles",
  noConfirm: "this repo's extension did not confirm the repo's sessions",
  noModel: "the relay has no model for this repo now",
  refused: (n: number) => `this repo's extension refused ${n} item(s) of the repo's sessions, so they have no "*" there`,
  exited: "Chrome exited",
  operatorFailed: (key: string, reason: string) => `The last start of the profile ${key} failed: ${reason.replace(/[.\s]+$/, "")}.`,
  operatorCap: (key: string, count: number, max: number) => `The agent browser did not start the profile ${key}: ${count} profiles ran, each in use, and browser.max_profiles is ${max}.`,
} as const;

/**
 * A profile's stops. `idle`, `cap`, `stop` (the daemon's, with its `by`), `receiver_missing` (the watch),
 * `failed_closed` (a cause of the whole box) and `program` (the end of a program: C12, the programs) send `stopped` when a
 * Chrome ran; `off` (enabled false), `switch` (a config that changes the way), `shutdown` (the service's stop) and `travel`
 * (the end of a quiet start) send none.
 */
export type ProfileStop = "idle" | "cap" | "stop" | "off" | "switch" | "shutdown" | "receiver_missing" | "failed_closed" | "travel" | "program";
const EVENT_STOPS: ReadonlySet<ProfileStop> = new Set(["idle", "cap", "stop", "receiver_missing", "failed_closed", "program"]);

/** C12's events of a profile (with `profile`), as the registry gives them out. */
export type ProfileEvent = { kind: "ready" | "stopped" | "chrome" | "receiver_off"; profile: string; reason?: string; by?: By | null; chrome_pid?: number | null; version?: string | null; update?: string | null; reasons?: number[] };

export type ProfileSeed = { state: "none" | "done" | "failed"; hosts: string[] };
/** C12's item of status's `profiles`, its keys in the contract's order. */
export type ProfileRow = {
  key: string; repo: string | null; state: ProfileState; agent_text: string; pid: number | null; display: number | null; scopes: string[];
  last_use: string | null; last_stop: { reason: string; at: string; by: By | null } | null; hold_off_until: string | null; seed: ProfileSeed;
  receiver_off: { reason: string; reasons: number[]; chrome_pid: number | null; at: string } | null; cookie_loss: { domain: string; at: string; imported: string }[];
  /** With the feature `travel`: the key of the travel that holds the profile away, or null (the registry adds it). */
  travel?: string | null;
};

/**
 * A scope of the profile's set_scopes: a local scope with its session's roots, which gets "*", and the addresses of its
 * list (C12, the scopes that get addresses); in the profile `jobs` a job's scope with its kind's list.
 */
export type ProfileScope = { scope: string; roots: readonly Root[]; list?: { name: string; hosts: readonly string[] }; addresses?: readonly string[] };

export type ProfilePort = ReceiverPort & { features(): ReadonlySet<string> };
export type ProfileModelView = { notReady(): string | null; named(scope: string): boolean };
/** The Mac's calls of a profile's Chrome (mac-chrome.ts; the Mac profiles design, 5.1 and 5.2); Linux has none. */
export type ProfileMacCalls = {
  /** The running Chrome started with no window. */
  startedQuiet(): boolean;
  /**
   * The watch's 15 s note: the Chrome starts again with its window, and later starts open one until linked(). `gated`:
   * the start is an agent's use, so the gate's hold keeps the Chrome as it is.
   */
  windowRestart(o: { gated: boolean }): Promise<void>;
  /** A receiver's hello on the profile's link. */
  linked(): void;
  /** After a start with no hello: true when the Chrome stopped, got the template's copy again and started once more. */
  reseat(o: { gated: boolean }): Promise<boolean>;
  /** After the re-seat's start with no hello: the start's reason when the copy is off again (the template goes), else null. */
  afterReseat(): string | null;
};
/** `stop`'s StopWrites: the Mac's wait for the last write (mac-chrome.ts); the Linux Chrome takes none. */
export type ProfileChromeView = Pick<ProfileChrome, "start" | "running" | "chromeId" | "display"> & { stop(why: string, w?: StopWrites & { noClose?: string }): Promise<boolean> } & Partial<ProfileMacCalls>;

/** What the service makes for a key (task 4's wiring): its Chrome, its link's port and listener, and its model. */
export type ProfileKit = {
  /**
   * C12, the lease at the origin: C11's away text while a travel holds the profile, else null. Read first in held() and in
   * a wake that is no quiet one: the profile starts no Chrome for a use or a seed.
   */
  away?: () => string | null;
  chrome: ProfileChromeView;
  port: ProfilePort;
  /** The relay's model of the profile (Relay.profileModel): made, and so bound to its link, before the first start. */
  model: () => ProfileModelView | null;
  link?: { start(): Promise<void>; stop(): Promise<void>; dropConnection(): void };
  /** The box's own names: the set_scopes's `exclude` (C4). */
  exclude?: () => readonly string[];
  /** The receiver feature that the profile's link needs for its scopes: RECEIVER_REPO_SCOPES by default (a travel's is RECEIVER_TRAVEL_SCOPES). */
  scopesFeature?: string;
  /**
   * Linux only: the receiver version of the current hello, the pinned version, and whether the profile's Extensions folder
   * holds the pinned one. Chrome applies a receiver update only at its next start.
   */
  staleReceiver?: { version(): string | null; pinned: string; onDisk(): boolean };
  /**
   * The seed's read (C12, the seed: the copy reads the shared profile's cookies before the profile's own Chrome starts):
   * it runs at each start that starts the Chrome, right before that Chrome's start. A throw is logged, and the start goes
   * on. The signal aborts at a stop of the profile.
   */
  beforeStart?: (signal: AbortSignal) => Promise<void>;
  /**
   * The seed's place (C12, the seed: the copy writes through the profile's receiver before its set_scopes): it runs at each
   * start that starts the Chrome, after the receiver's hello, and no set_scopes goes before its end. A throw is logged,
   * and the start goes on: a failed copy is no failed start. Past PROFILE_SEED_STEP_MS the signal aborts and the start
   * goes on: the step then counts as a failed copy.
   */
  beforeScopes?: (signal: AbortSignal) => Promise<void>;
  /** The profile's next start is its first (C12, the seed: its folder has no seed.json): a request waits for it at most 60 s. */
  firstStart?: () => boolean;
  /** The profile's Chrome's version and the box's update state, for C12's `chrome` after each `ready`. */
  chromeFacts?: () => { version: string | null; update: string | null };
  /**
   * Whether Chrome turned the receiver off in the profile (unit/access.ts, receiverOff): its reasons, or null (not off, or
   * not known). Read when a receiver did not link: a start with no hello, and the watch's stop.
   */
  offRead?: () => { reasons: number[]; reason: "developer_mode" | "other" } | null;
  /**
   * The Mac: why the profile's Chrome should stop for a newer version of the operator's Chrome (mac-chrome.ts,
   * macVersionStop), or null. Read at the idle check with no use, at most every PROFILE_VERSION_EVERY_MS.
   */
  newerVersion?: () => string | null;
  /**
   * C12, the session cookies across a stop: the running Chrome's cookies of its default context, and a set of cookies
   * into it, through the receiver's ops or the profile's model (session-cookies.ts). A set through the ops answers its
   * counts. A travel's kit has none. `readMs` and `setMs`: the bounds of each call, PROFILE_SESSION_READ_MS and
   * PROFILE_SESSION_SET_MS when absent (Linux); the Mac kit gives the Mac's.
   */
  sessionCookies?: {
    /** `ends` (C4, with `cookies_keep`): the read also gives the persistent cookies with one of these ends. */
    read(waitMs: number, ends?: readonly number[]): Promise<CdpCookie[]>;
    set(cookies: readonly CdpCookie[], waitMs: number, keep?: CookieKeep): Promise<SessionSetCounts | void>;
    readMs?: number; setMs?: number;
    /** The receiver's ops and its hello's `cookies_keep` (C4): `ends`, `keep` of a set and `remove` need both. */
    keeps?(): boolean;
    /** C4's `cookies_remove`. */
    remove?(hosts: readonly string[], keep: readonly string[], waitMs: number): Promise<{ removed: number; failed: number }>;
    /** DISK_KEEP_SHUTDOWN_MS when absent (Linux); the Mac kit gives the Mac's. */
    shutdownMs?: number;
  };
  /**
   * C12, the session cookies on disk: whether a cookie is the box's own (the import's rule, by the last set_sessions' box),
   * or null before a box is known (then no write runs). A repo profile's and a program's kit have it.
   */
  boxCookie?: () => ((c: { name: string; domain: string }) => boolean) | null;
  /**
   * C12, a program's profile: the item of the last set_sessions with the profile's key while it has a profile, else null.
   * Only a program's kit has it, and with it `programHosts`, the profile's program-hosts.json.
   */
  program?: () => { hosts: readonly string[]; sign_in: string } | null;
  programHosts?: ProgramHostsFile;
};

/** The counts of a set of session cookies through the receiver's op (C4's `session_cookies_set`). */
export type SessionSetCounts = { set: number; failed: number };
/** A set's `expires` (seconds since 1970) for the cookies that `covers` takes (C12, the session cookies on disk). */
export type CookieKeep = { expires: number; covers: (c: { name: string; domain: string }) => boolean };

/**
 * The profile's use now (C12, the use): `inUse`, the ms since the last use, and that use's time on the box's clock (ms
 * since 1970), or null before one. A use on a ready Chrome reaches the part only here: it needs no wake.
 */
export type ProfileUse = { inUse: boolean; quietFor: number; at?: number | null };

export type ProfilePartOptions = ProfileKit & {
  key: string;
  log: (line: string) => void;
  event: (ev: ProfileEvent) => void;
  use: () => ProfileUse;
  /** idle_stop_minutes in ms. */
  idleMs: () => number;
  repo?: () => string | null;
  clock?: () => number;
  wall?: () => number;
  sleep?: (ms: number) => Promise<void>;
  helloWaitMs?: number;
  readyWaitMs?: number;
  seedStepMs?: number;
  firstUseWaitMs?: number;
  scopesRetryMs?: number;
  /** The registry's `held` (C12's starts_held): read for an agent's use right before a start of the Chrome. */
  gate?: () => HeldAnswer | null;
};

export type ProfileLink = { link: NativeLink; carrier: Carrier; port: LinkReceiverPort; transport: RelayTransport; peer: LinkPeerCheck };

/**
 * A profile's native link (C12, the link): its socket, its carrier and port, and its peer check, which admits only a shim
 * whose parent is that profile's Chrome by pid, start time and `--user-data-dir`. The link does not listen yet. `pointer`:
 * C10's X pointer ops of the carrier on the profile's own display (C11, the repo profiles: the input stage); with none
 * they answer `no display`.
 */
export function profileLink(o: { key: string; paths: ProfilePaths; chrome: () => { pid: number; start: number | null } | null; reader: PeerReader | { failed: string };
  cmdline: (pid: number) => string[]; log: (line: string) => void; uid?: number; platform?: NodeJS.Platform;
  pointer?: { display: () => XDisplay | null; xdotool: string | null } }): ProfileLink {
  const log = (l: string) => o.log(`profile ${o.key}: ${l}`);
  const peer = linkPeerCheck({ reader: o.reader, chrome: o.chrome, profile: o.paths.profile, cmdline: o.cmdline, ...(o.uid !== undefined ? { uid: o.uid } : {}), ...(o.platform ? { platform: o.platform } : {}) });
  let link: NativeLink | null = null;
  const world = o.pointer ? xWorld(o.pointer) : null;
  const ops = world ? new PointerOps(world) : null;
  const carrier = new Carrier({ send: (p) => link?.sendBridge(p) ?? false, log,
    ...(ops && world ? { pointer: { answer: (r) => ops.answer(r), pending: (id) => ops.pending(id), busy: () => ops.working(), kill: (k) => world.kill(k) } } : {}) });
  link = new NativeLink({ path: o.paths.socket, log, carrier, peer });
  const port = new LinkReceiverPort(link, carrier);
  const transport: RelayTransport = { send: (line, msg) => carrier.fromModel(line, msg), bind: (to) => carrier.bind(to) };
  return { link, carrier, port, transport, peer };
}

/**
 * The reason of a failed cookie read or set for the log: a fixed text, never the error's own text (a CDP or receiver error
 * can quote a cookie, also cut or escaped, so no scrub of the text is safe).
 */
export function cookieWhy(e: unknown): string {
  const text = String((e as Error)?.message ?? e);
  if (text === NOT_CONNECTED_TEXT || text === "not connected") return "not connected";
  const name = (e as Error)?.name;
  return `an error (${typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "Error"})`;
}

/** One call of the session cookies: `ended()` gives its result once its own promise has settled, else null. */
export function cookieCall<T>(f: () => Promise<T>): { run: Promise<void>; ended: () => { ok: true; value: T } | { ok: false; why: string } | null } {
  const box: { r: { ok: true; value: T } | { ok: false; why: string } | null } = { r: null };
  const run = Promise.resolve().then(f).then((value) => { box.r = { ok: true, value }; }, (e) => { box.r = { ok: false, why: cookieWhy(e) }; });
  return { run, ended: () => box.r };
}

/**
 * The cookies of a read that a write sets (C12, the session cookies on disk): its session cookies and its persistent
 * ones that `covers` takes. The read gives a written cookie back as persistent; its set takes it in C2's session form,
 * and `expires` gives the end.
 */
export const diskCookies = (cookies: readonly CdpCookie[], covers: (c: { name: string; domain: string }) => boolean): CdpCookie[] =>
  cookies.filter((c) => c !== null && typeof c === "object" && (c.session === true || (typeof c.expires === "number" && c.expires > 0)) && covers(c))
    .map((c) => (c.session === true ? c : { ...c, session: true, expires: -1 }));

export class ProfilePart {
  readonly key: string;
  private readonly o: ProfilePartOptions;
  private readonly clock: () => number;
  private readonly wall: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private scopes: ProfileScope[] = [];
  private stateNow: ProfileState = "stopped";
  private failure = "";
  private failureHeld = false;
  /** The answer of the last failed start and its time: the requests of USE_RETRY_MS get it at once. */
  private failed: { answer: string; at: number } | null = null;
  /** C12: one `stopped` start_failed for a run of failed starts, until a start works. */
  private failTold = false;
  /** No set_scopes goes while the seed's place runs. */
  private holdScopes = false;
  private holdStale = false;
  private useCount = 0;
  /** A start with no use (C12: the send is no use): the use count at its start, until release(). */
  private noUse: { mark: number; at: number } | null = null;
  /** The time of the last fail-closed stop: a use starts again only after FAIL_HOLD_MS. */
  private holdAt: number | null = null;
  /** The body that the current link confirmed, or null. */
  private confirmed: Record<string, unknown> | null = null;
  private lastLine = "";
  private refusedBy = 0;
  private refusedHeld = false;
  private resend: ReturnType<typeof setTimeout> | null = null;
  private hello = 0;
  private starting: Promise<string | HeldAnswer | null> | null = null;
  /** The start that runs is the profile's first (firstStart), and its stop's abort of the seed's steps. */
  private first = false;
  private startAbort: AbortController | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** A start during which a stop came ends with no more acts. */
  private stopsAsked = 0;
  private linkOn = false;
  private closed = false;
  private lastUse = 0;
  private lastUseWall: number | null = null;
  /** C12, the stops on a Mac: the part clock's time at the end of the last travel's import into this Chrome. */
  private importAt: number | null = null;
  /** C12, the stops on a Mac: the count of the urgent stops; one that comes ends the wait of each stop before it. */
  private urgentStops = 0;
  private lastStop: { reason: string; at: string; by: By | null } | null = null;
  private linkDownAt: number | null = null;
  private seed: ProfileSeed = { state: "none", hosts: [] };
  private off: ProfileRow["receiver_off"] = null;
  /** The Chrome (`pid:start`) whose `receiver_off` went out: one event for each Chrome. */
  private offTold: string | null = null;
  private chromeTold = "";
  private versionAt: number | null = null;
  /** A quiet start runs (WakeOptions.quiet): its failure sends no event and sets no hold. */
  private quietStart = false;
  /** The running Chrome began with a quiet start: it counts for no cap and sends no event; its release stops it. */
  private quietRun = false;
  /**
   * C12, the session cookies across a stop: the session cookies that the last stop read, until a start that set them
   * is ready. Memory only: never in a file, a log line, a row or an event.
   */
  private kept: CdpCookie[] | null = null;
  /** The running Chrome's start has not run its set of `kept` yet: a stop then reads nothing, and `kept` stays. */
  private setDue = false;
  /** C12, the session cookies on disk: the clock time of the last write, or of the start's ready; its turn is DISK_KEEP_EVERY_MS later. */
  private keepAt: number | null = null;
  /** C12: one lock orders the profile's writes, removals and send imports (always taken after `chain`, never before it). */
  private cookieChain: Promise<unknown> = Promise.resolve();
  /** A program's last item (memory only): the write before the stop at the end of a program uses it. */
  private lastItem: { hosts: string[]; sign_in: string } | null = null;
  /** The service's own stop: the writes ran (Profiles.writeBeforeStop). */
  private shutdownWritten = false;
  /** C12, the stops on a Mac: the part clock's latest end of any wait, which the service's own stop with --exit-timeout sets. */
  private waitUntil = Infinity;

  constructor(o: ProfilePartOptions) {
    this.o = o;
    this.key = o.key;
    this.clock = o.clock ?? (() => performance.now());
    this.wall = o.wall ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
    o.port.attach({ up: () => this.onUp(), down: () => this.onDown(), blocked: () => {} });
  }

  private serial<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }

  state(): ProfileState {
    if (this.starting) return "starting";
    if (this.stateNow === "ready" && !this.o.chrome.running()) return "stopped";
    return this.stateNow;
  }

  counts(): boolean { return !this.quietStart && !this.quietRun && (this.starting !== null || this.o.chrome.running()); }

  used(): void { this.useCount++; this.lastUse = this.clock(); this.lastUseWall = this.wall(); }

  /** The end of a travel's import into the profile's Chrome (C12, the stops on a Mac: a write that a stop waits for). */
  wrote(): void { this.importAt = this.clock(); }

  /** C12, the stops on a Mac: the part clock's time of the Chrome's last write that the service knows, or null. */
  private lastWriteAt(): { at: number; what: string } | null {
    let u: ProfileUse;
    try { u = this.o.use(); } catch { u = { inUse: false, quietFor: Infinity }; }
    const now = this.clock();
    const use = u.inUse ? now : Math.max(this.lastUseWall === null ? -Infinity : this.lastUse, now - u.quietFor);
    const imported = this.importAt ?? -Infinity, at = Math.max(use, imported);
    return Number.isFinite(at) ? { at, what: imported > use ? "the end of a travel's import into it" : "its last use" } : null;
  }

  // ------------------------------------------------------------------ the scopes

  private body(): Record<string, unknown> {
    if (listShaped(this.key)) {
      const lists: Record<string, string[]> = {}, scopes: Record<string, string> = {};
      for (const s of this.scopes) if (s.list) { lists[s.list.name] = [...s.list.hosts]; scopes[s.scope] = s.list.name; }
      return { lists, scopes, default: null, operator: "*" };
    }
    let exclude: string[] = [];
    try { exclude = [...(this.o.exclude?.() ?? [])]; } catch {}
    const addresses: Record<string, string[]> = {};
    let withAddresses = false;
    try { withAddresses = this.o.port.features().has(RECEIVER_ADDRESSES); } catch {}
    if (withAddresses) for (const s of this.scopes) if (s.addresses?.length) addresses[s.scope] = [...new Set(s.addresses)];
    return { lists: {}, scopes: Object.fromEntries(this.scopes.map((s) => [s.scope, "*"])), default: null, operator: "*", exclude, ...(Object.keys(addresses).length ? { addresses } : {}) };
  }

  private line(body: Record<string, unknown>): AllowlistLine {
    const roots: Record<string, Root[]> = {};
    for (const s of this.scopes) if (s.roots.length) roots[s.scope] = s.roots.map((r) => ({ pid: r.pid, start: r.start }));
    return { t: "allowlist", ...body, roots } as unknown as AllowlistLine;
  }

  /** The profile's scopes now, in the order of `sessions`: the next set_scopes and line name only them. */
  push(scopes: readonly ProfileScope[]): void {
    this.scopes = scopes.map((s) => ({ scope: s.scope, roots: s.roots.map((r) => ({ pid: r.pid, start: r.start })), ...(s.list ? { list: { name: s.list.name, hosts: [...s.list.hosts] } } : {}),
      ...(s.addresses?.length ? { addresses: [...s.addresses] } : {}) }));
    if (this.o.program) this.programItem();
    if (this.o.programHosts) void this.dropHosts();
    if (!this.o.port.isUp()) return;
    const body = this.body();
    if (this.confirmed !== null && isDeepStrictEqual(body, this.confirmed)) { this.writeLine(body); return; }
    void this.send();
  }

  /** The current body on the current link; after its ok in time with no refused item, the model's line. */
  private async send(): Promise<void> {
    if (this.closed || this.holdScopes || this.holdStale || !this.o.port.isUp()) return;
    if (!listShaped(this.key) && !this.o.port.features().has(this.o.scopesFeature ?? RECEIVER_REPO_SCOPES)) return;
    const hello = this.hello, body = this.body();
    this.confirmed = null;
    let data: Record<string, unknown>;
    try { data = await this.o.port.request("set_scopes", body, PROFILE_SCOPES_WAIT_MS); }
    catch (e) {
      this.o.log(`profile ${this.key}: the extension did not confirm the scopes: ${String((e as Error).message ?? e).slice(0, 200)}`);
      this.resendLater();
      return;
    }
    if (hello !== this.hello || !this.o.port.isUp() || !isDeepStrictEqual(body, this.body())) return;
    const refused = Number.isSafeInteger(data?.refused) ? (data.refused as number) : 0;
    if (refused !== 0 && !listShaped(this.key)) {
      this.refusedBy = refused;
      this.refusedHeld = Object.hasOwn(body, "addresses");
      this.o.log(`profile ${this.key}: the extension refused ${refused} item(s) of the scopes' object; the scopes are not confirmed`);
      this.resendLater();
      return;
    }
    this.refusedBy = 0;
    this.confirmed = body;
    this.lastLine = "";
    this.writeLine(body);
  }

  /** As stage 1c's watch: while the link is up, an object with no ok in time goes again after PUSH_RETRY_MS. */
  private resendLater(): void {
    if (this.resend !== null || this.closed) return;
    this.resend = setTimeout(() => {
      this.resend = null;
      if (this.closed || !this.o.port.isUp() || (this.confirmed !== null && isDeepStrictEqual(this.confirmed, this.body()))) return;
      void this.send();
    }, this.o.scopesRetryMs ?? PUSH_RETRY_MS);
    this.resend.unref?.();
  }

  private writeLine(body: Record<string, unknown>): void {
    const line = this.line(body), text = JSON.stringify(line);
    if (text === this.lastLine) return;
    this.lastLine = text;
    this.o.port.allowlist(line);
  }

  private onUp(): void {
    this.hello++;
    this.linkDownAt = null;
    this.off = null;
    this.offTold = null;
    this.confirmed = null;
    try { this.o.chrome.linked?.(); } catch {}
    void this.send();
  }

  private onDown(): void {
    this.confirmed = null;
    this.linkDownAt = this.clock();
    this.exitCheck();
  }

  /** A Chrome that ended with no stop of the service (a crash, or a kill by the daemon's memory guard). */
  private exitCheck(): void {
    if (this.stateNow !== "ready" || this.starting || this.o.chrome.running()) return;
    const quiet = this.quietRun;
    this.quietRun = false;
    this.stateNow = "stopped";
    this.confirmed = null;
    this.o.log(`profile ${this.key}: the Chrome ended with no stop of the service; the next use starts it`);
    this.dropKept("its Chrome ended by itself");
    if (!quiet) this.stoppedEvent("exit", null);
    try { this.o.link?.dropConnection(); } catch {}
  }

  private stoppedEvent(reason: string, by: By | null): void {
    this.lastStop = { reason, at: isoOf(this.wall()), by: by ? { ...by } : null };
    this.o.event({ kind: "stopped", profile: this.key, reason, by: by ? { ...by } : null });
  }

  // ------------------------------------------------------------------ the start at a use

  /** The Chrome runs, the link is up, its receiver confirmed the scopes of now, and the model is ready and names them. */
  ready(): boolean {
    if (!this.o.chrome.running() || !this.o.port.isUp() || this.confirmed === null || !isDeepStrictEqual(this.confirmed, this.body())) return false;
    try {
      const m = this.o.model();
      return m !== null && m.notReady() === null && this.scopes.every((s) => m.named(s.scope));
    } catch (e) {
      this.o.log(`profile ${this.key}: the model cannot be read (${String((e as Error).message ?? e).slice(0, 200)})`);
      return false;
    }
  }

  /** The answer that a use gets at once, with no start: a failed start's for USE_RETRY_MS, the hold after a watch's stop. */
  held(): string | null {
    const away = this.away();
    if (away !== null) return away;
    if (this.starting) return null;
    if (this.failed && this.clock() - this.failed.at < USE_RETRY_MS) return this.failed.answer;
    if (this.failHold()) return FAIL_HOLD_TEXT;
    return null;
  }

  private away(): string | null {
    try { return this.o.away?.() ?? null; } catch { return null; }
  }

  /** The hold-off after a fail-closed stop (C12). */
  failHold(): boolean { return this.holdAt !== null && !this.o.chrome.running() && this.clock() - this.holdAt < FAIL_HOLD_MS; }

  /** C12, a row's `hold_off_until`. */
  holdOffUntil(): string | null {
    const at = this.holdAt;
    if (at === null || !this.failHold()) return null;
    return holdOffEnd(this.wall() + at + FAIL_HOLD_MS - this.clock());
  }

  /**
   * The start at a use: null when the start is ready, or a stop ended it, or the service stops (the caller's checks run
   * again); else the 503's text. `use: false` (C12: the send is no use): no last use, and a Chrome that this start
   * starts stops again at release() unless a scope took a use meanwhile.
   */
  wake(o: WakeOptions & { agent: true }): Promise<string | HeldAnswer | null>;
  wake(o?: WakeOptions & { agent?: false }): Promise<string | null>;
  wake(o: WakeOptions): Promise<string | HeldAnswer | null>;
  wake(o: WakeOptions = {}): Promise<string | HeldAnswer | null> {
    const quiet = o.quiet === true;
    const use = o.use !== false && !quiet;
    if (this.closed) return Promise.resolve(null);
    if (!quiet) {
      // Before a joined start too: a quiet start of an away profile is no start for a use.
      const away = this.away();
      if (away !== null) return Promise.resolve(away);
    }
    if (this.starting) {
      if (use) this.used();
      // An agent's wait has its bound in Profiles.wake, from its request.
      if (o.agent === true) return this.starting;
      // A joined start that the gate held was an agent's: the gate never holds a send or a job.
      return this.waitFirst(this.starting).then((r) => (r !== null && typeof r !== "string" ? this.wake(o) : r));
    }
    const held = quiet ? null : this.held();
    if (held !== null) return Promise.resolve(held);
    // A travel's quiet start for its import is the Chrome of the travel's first use: a use adopts it (C12, the travel).
    if (use && this.quietRun && this.o.chrome.running()) { this.quietRun = false; this.noUse = null; }
    if (use) this.used();
    if (this.ready()) return Promise.resolve(null);
    const run = this.startOnce(use, o.agent === true, quiet).finally(() => { if (this.starting === run) this.starting = null; });
    this.starting = run;
    return o.agent === true ? run : this.waitFirst(run);
  }

  /** A start runs, and it is the profile's first (C11, the readiness: FIRST_USE_TEXT). */
  startsFirst(): boolean { return this.first; }

  /** A request's wait for a first start (C11, the readiness): past FIRST_USE_WAIT_MS it gets FIRST_USE_TEXT, and the start goes on. */
  private waitFirst(run: Promise<string | HeldAnswer | null>): Promise<string | HeldAnswer | null> {
    if (!this.first) return run;
    const end = this.clock() + (this.o.firstUseWaitMs ?? FIRST_USE_WAIT_MS);
    let over = false;
    const settled = run.then(() => { over = true; }, () => { over = true; });
    return (async () => {
      while (!over && this.clock() < end) await Promise.race([settled, this.sleep(50)]);
      return over ? run : FIRST_USE_TEXT;
    })();
  }

  /** The end of the work of a start with no use: its Chrome stops (`idle`) unless a scope took a use since that start. */
  async release(): Promise<void> {
    const n = this.noUse;
    this.noUse = null;
    if (n === null || this.closed || !this.o.chrome.running()) return;
    const quiet = this.quietRun;
    if (!quiet) {
      let u: { inUse: boolean; quietFor: number };
      try { u = this.o.use(); } catch { u = { inUse: false, quietFor: Infinity }; }
      if (this.useCount !== n.mark || u.inUse || u.quietFor < this.clock() - n.at) return;
    }
    this.o.log(`profile ${this.key}: the Chrome started with no use, and no agent used it since; stopping it (its folder stays)`);
    await this.stopFor(quiet ? "travel" : "idle");
  }

  private fail(reason: string, answer = useFailed(reason), held = false): string {
    this.o.log(`profile ${this.key}: the start failed: ${reason}`);
    if (this.quietStart) return answer;
    this.stateNow = "failed";
    this.failure = reason;
    this.failureHeld = held;
    this.failed = { answer, at: this.clock() };
    if (!this.failTold) { this.failTold = true; this.stoppedEvent("start_failed", null); }
    return answer;
  }

  private async startOnce(use: boolean, agent: boolean, quiet: boolean): Promise<string | HeldAnswer | null> {
    const before = { state: this.stateNow, failure: this.failure };
    this.quietStart = quiet;
    // A quiet start is the travel's: it leaves the profile's own failure, hold and failed-start window as they are.
    if (!quiet) {
      this.stateNow = "starting";
      this.failure = "";
      this.failed = null;
      this.holdAt = null;
    }
    let first = false;
    try { first = !quiet && this.o.firstStart?.() === true; } catch {}
    this.first = first;
    // A travel's export or import carries the profile's state: a set from before it would be older than that state.
    if (quiet) this.dropKept("a travel's start of the profile");
    this.holdScopes = (this.o.beforeScopes !== undefined || this.o.sessionCookies !== undefined) && !quiet;
    const abort = new AbortController();
    this.startAbort = abort;
    // The use count at the wake that began this start: a scope's use during the start keeps its Chrome at release().
    const mark = { mark: this.useCount, at: this.clock() };
    let marked = false;
    try {
      // A held start, and one that a cause of the whole box ends, change nothing of the row.
      const keep = () => { this.stateNow = before.state; this.failure = before.failure; };
      const r = await this.startSteps(use, agent, quiet, keep, abort.signal, () => { if (!use) { this.noUse = mark; marked = true; } if (quiet) this.quietRun = true; });
      if (marked && this.noUse === mark && (r !== null || !this.o.chrome.running())) this.noUse = null;
      return r;
    } finally {
      this.quietStart = false;
      this.holdScopes = false;
      this.holdStale = false;
      this.first = false;
      if (this.startAbort === abort) this.startAbort = null;
    }
  }

  /** `agent`: an agent's use, whose start the gate holds. */
  private async startSteps(use: boolean, agent: boolean, quiet: boolean, keep: () => void, signal: AbortSignal, starts: () => void): Promise<string | HeldAnswer | null> {
    const stops = this.stopsAsked;
    const still = () => !this.closed && this.stopsAsked === stops;
    const chrome = this.o.chrome;
    let ran = false, gate: HeldAnswer | null = null;
    try {
      // The model binds its link's carrier when it is made, so the hello that comes next reaches it.
      if (this.o.model() === null) return this.fail(PROFILE_TEXT.noModel);
      await this.serial(async () => {
        if (!still()) return;
        if (!this.linkOn && this.o.link) { await this.o.link.start(); this.linkOn = true; }
        ran = chrome.running();
        if (!ran) {
          // A Chrome that ended while this wake waited: the gate holds its start too.
          gate = agent && !quiet ? this.o.gate?.() ?? null : null;
          if (gate !== null) return;
          starts();
          if (!quiet) this.setDue = true;
          if (this.o.beforeStart && !quiet) {
            try { await this.o.beforeStart(signal); }
            catch (e) { this.o.log(`profile ${this.key}: the seed's read failed (${String((e as Error).message ?? e).slice(0, 200)}); the start goes on`); }
            if (!still()) return;
          }
        }
        if (!ran && this.o.staleReceiver) this.holdStale = true;
        await chrome.start();
      });
    } catch (e) {
      if (still() && e instanceof ProfileBoxCause) {
        keep();
        this.o.log(`profile ${this.key}: the start found a cause of the whole box (${e.message}); no Chrome starts`);
        return useFailed(e.message);
      }
      if (still()) return this.fail((e as Error).message);
      if (this.stateNow === "starting") this.stateNow = "stopped";
      return null;
    }
    if (!still()) return null;
    if (gate !== null) { keep(); return gate; }
    const stopIt = () => this.serial(async () => { await chrome.stop("its start failed"); try { this.o.link?.dropConnection(); } catch {} });
    const helloMs = this.o.helloWaitMs ?? PROFILE_HELLO_WAIT_MS;
    let why: string = PROFILE_TEXT.exited, noted = false, tried = false, reseated = false;
    for (let from = this.clock(); ;) {
      // C12, the Mac: one 15 s note and one re-seat for each start that starts the Chrome.
      const note = !ran && !noted && PROFILE_QUIET_NOTE_MS < helloMs && chrome.windowRestart !== undefined && chrome.startedQuiet?.() === true;
      const end = from + (note ? PROFILE_QUIET_NOTE_MS : helloMs);
      while (still() && chrome.running() && !this.o.port.isUp() && this.clock() < end) await this.sleep(50);
      if (!still()) return null;
      if (this.o.port.isUp() || !chrome.running()) { why = PROFILE_TEXT.exited; break; }
      why = PROFILE_TEXT.noHello;
      let step: () => Promise<boolean>;
      if (note) {
        noted = true;
        this.o.log(`profile ${this.key}: no receiver linked on the Chrome with no window in 15 s; it starts again with its window, and later starts open one until a receiver links`);
        step = () => chrome.windowRestart!({ gated: agent }).then(() => true);
      } else {
        this.checkOff();
        if (ran || !chrome.reseat || tried) break;
        tried = true;
        step = () => chrome.reseat!({ gated: agent });
      }
      let again = false;
      try { again = await this.serial(step); }
      catch (e) {
        if (!still()) return null;
        const t = this.fail((e as Error).message);
        await stopIt();
        return t;
      }
      if (!still()) return null;
      if (!note) { if (!again) break; reseated = true; }
      from = this.clock();
    }
    if (!this.o.port.isUp()) {
      if (reseated && chrome.afterReseat) {
        // The off read comes after the stop: Chrome writes its files at a clean exit.
        await stopIt();
        if (!still()) return null;
        let off: string | null = null;
        try { off = chrome.afterReseat(); } catch {}
        return this.fail(off ?? why);
      }
      const t = this.fail(why);
      await stopIt();
      return t;
    }
    if (!ran && this.o.staleReceiver) {
      const sr = this.o.staleReceiver;
      const old = sr.version();
      if (old !== null && !versionAtLeast(old, sr.pinned)) {
        const end = this.clock() + PROFILE_RECEIVER_FOLDER_WAIT_MS;
        while (still() && chrome.running() && !sr.onDisk() && this.clock() < end) await this.sleep(100);
        if (!still()) return null;
        if (chrome.running() && !sr.onDisk()) {
          this.o.log(`profile ${this.key}: its receiver ${old} is older than the pinned ${sr.pinned} and Chrome has not unpacked the pinned one in ${PROFILE_RECEIVER_FOLDER_WAIT_MS / 1000} s; the start goes on with this Chrome`);
        } else if (chrome.running()) {
          this.o.log(`profile ${this.key}: its receiver ${old} is older than the pinned ${sr.pinned}; Chrome applies the new one at its next start, so it starts again before any use`);
          try {
            await this.serial(async () => { await chrome.stop("its receiver is older than the pinned one", { noClose: "the Chrome had no use yet; it starts again for the pinned receiver" }); try { this.o.link?.dropConnection(); } catch {} });
            if (!still()) return null;
            await this.serial(async () => { if (still()) await chrome.start(); });
          } catch (e) {
            if (!still()) return null;
            const t = this.fail((e as Error).message);
            await stopIt();
            return t;
          }
          if (!still()) return null;
          for (const end2 = this.clock() + helloMs; still() && chrome.running() && !this.o.port.isUp() && this.clock() < end2;) await this.sleep(50);
          if (!still()) return null;
          if (!this.o.port.isUp()) {
            const t = this.fail(chrome.running() ? PROFILE_TEXT.noHello : PROFILE_TEXT.exited);
            await stopIt();
            return t;
          }
          const now = sr.version();
          if (now !== null && !versionAtLeast(now, sr.pinned)) this.o.log(`profile ${this.key}: its receiver ${now} is still older than the pinned ${sr.pinned} after the second start; the start goes on with this Chrome`);
        }
      }
    }
    this.holdStale = false;
    if (!listShaped(this.key) && !this.o.port.features().has(this.o.scopesFeature ?? RECEIVER_REPO_SCOPES)) {
      const t = this.fail(PROFILE_TEXT.tooOld, PROFILE_NOT_READY.old);
      await stopIt();
      return t;
    }
    if (this.holdScopes) {
      if (!ran && this.o.beforeScopes) await this.seedStep(signal);
      if (!ran && still()) await this.setKept(still);
      if (still()) await this.dropHosts(still);
      if (!ran && still() && this.first && this.seed.state === "done") await this.lock(() => this.keepWrite("after the seed's copy", Infinity, still));
      this.holdScopes = false;
      if (!still()) return null;
    }
    if (this.confirmed === null || !isDeepStrictEqual(this.confirmed, this.body())) { this.refusedBy = 0; void this.send(); }
    const readyEnd = this.clock() + (this.o.readyWaitMs ?? PROFILE_READY_WAIT_MS);
    while (still() && !this.ready() && this.refusedBy === 0 && chrome.running() && this.clock() < readyEnd) await this.sleep(50);
    if (!still()) return null;
    if (this.refusedBy !== 0) { const t = this.fail(PROFILE_TEXT.refused(this.refusedBy), undefined, this.refusedHeld); await stopIt(); return t; }
    if (!this.ready()) { const t = this.fail(chrome.running() ? PROFILE_TEXT.noConfirm : PROFILE_TEXT.exited); await stopIt(); return t; }
    this.stateNow = "ready";
    this.keepAt = this.clock();
    if (!quiet) this.failTold = false;
    if (!quiet && !this.setDue) this.kept = null;
    if (use) this.used();
    if (!ran && !quiet) {
      this.o.log(`profile ${this.key}: ready`);
      this.o.event({ kind: "ready", profile: this.key, chrome_pid: chrome.chromeId()?.pid ?? null });
      this.chromeEvent();
    }
    return null;
  }

  /** The seed's place with its bound (C12: a copy has at most 30 s): past it the step's signal aborts, and the start goes on. */
  private async seedStep(signal: AbortSignal): Promise<void> {
    const step = new AbortController();
    const onStop = () => step.abort();
    signal.addEventListener("abort", onStop);
    let over = false;
    const run = (async () => {
      try { await this.o.beforeScopes!(step.signal); }
      catch (e) { this.o.log(`profile ${this.key}: the seed's step failed (${String((e as Error).message ?? e).slice(0, 200)}); the start goes on`); }
      finally { over = true; }
    })();
    const ms = this.o.seedStepMs ?? PROFILE_SEED_STEP_MS, end = this.clock() + ms;
    try {
      while (!over && !step.signal.aborted && this.clock() < end) await Promise.race([run, this.sleep(50)]);
      if (!over && !step.signal.aborted) {
        this.o.log(`profile ${this.key}: the seed's step ran past ${Math.round(ms / 1000)} s; the start goes on`);
        // The reason "late" makes the step a failed copy (seed.ts); a stop's abort has none.
        step.abort("late");
        const clearEnd = this.clock() + PROFILE_SEED_CLEAR_WAIT_MS;
        while (!over && !signal.aborted && this.clock() < clearEnd) await Promise.race([run, this.sleep(50)]);
      }
    } finally { signal.removeEventListener("abort", onStop); }
  }

  /** C12's `chrome` of the profile: once for each version and update state that its running Chrome has. */
  private chromeEvent(): void {
    let f: { version: string | null; update: string | null } | null = null;
    try { f = this.o.chromeFacts?.() ?? null; } catch {}
    if (f === null) return;
    const key = JSON.stringify(f);
    if (key === this.chromeTold) return;
    this.chromeTold = key;
    this.o.event({ kind: "chrome", profile: this.key, version: f.version, update: f.update });
  }

  /** The off read of the running Chrome's profile: an off read sets the row's `receiver_off`, and its event goes once for each Chrome. */
  private checkOff(): void {
    let r: { reasons: number[]; reason: "developer_mode" | "other" } | null = null;
    try { r = this.o.offRead?.() ?? null; } catch {}
    if (r === null) return;
    const id = this.o.chrome.chromeId(), chromeKey = id ? `${id.pid}:${id.start}` : "";
    this.off = { reason: r.reason, reasons: [...r.reasons], chrome_pid: id?.pid ?? null, at: isoOf(this.wall()) };
    if (this.offTold === chromeKey) return;
    this.offTold = chromeKey;
    this.o.event({ kind: "receiver_off", profile: this.key, reason: r.reason, reasons: [...r.reasons], chrome_pid: id?.pid ?? null });
  }

  /** The seed's result (C12, the seed), for the row. */
  setSeed(seed: ProfileSeed): void { this.seed = { state: seed.state, hosts: [...seed.hosts] }; }

  // ------------------------------------------------------------------ the session cookies across a stop

  private begin<T>(f: () => Promise<T>) { return cookieCall(f); }

  /** Waits for `call`'s end at most `ms` on the part's clock, while `alive`: true when it ended. */
  private async waitEnd(call: { run: Promise<void>; ended: () => unknown }, ms: number, alive: () => boolean): Promise<boolean> {
    const end = this.clock() + ms;
    while (call.ended() === null && alive() && this.clock() < end) await Promise.race([call.run, this.sleep(50)]);
    return call.ended() !== null;
  }

  private keptText(): string { return this.kept === null || this.kept.length === 0 ? "none are kept" : `the ${this.kept.length} kept before stay`; }

  /**
   * The read before a stop (C12, the session cookies across a stop): the running Chrome's session cookies replace `kept`,
   * and the write to disk uses the same read, under the profile's lock.
   */
  private async readKept(why: ProfileStop, quiet: boolean): Promise<void> {
    const io = this.o.sessionCookies;
    // The service's own stop: its memory ends with it, and its write ran before any Chrome stopped (shutdownWrite).
    if (!io || quiet || why === "shutdown" || !this.o.chrome.running()) return;
    if (this.setDue && this.kept !== null) {
      this.o.log(`profile ${this.key}: its Chrome stops before its start set the ${this.kept.length} session cookies kept from its last stop; they stay for its next start`);
      return;
    }
    if (!this.o.port.isUp()) { this.o.log(`profile ${this.key}: its session cookies are not read before the stop (the extension is not linked); ${this.keptText()}`); return; }
    const last = why === "program";
    await this.lock(async () => {
      const ms = io.readMs ?? PROFILE_SESSION_READ_MS, from = this.clock();
      const ends = this.keeper(last) !== null ? keepEnds(this.wall()) : undefined;
      const call = this.begin(() => io.read(ms, ends));
      // A read that runs out is not waited for: a late Storage.getCookies changes nothing, and its Chrome stops next.
      await this.waitEnd(call, ms, () => true);
      const r = call.ended() ?? { ok: false, why: `no answer in ${ms / 1000} s` };
      if (!r.ok || !Array.isArray(r.value)) {
        this.o.log(`profile ${this.key}: its session cookies could not be read before the stop (${r.ok ? "no list of cookies" : r.why}); ${this.keptText()}`);
        return;
      }
      this.kept = r.value.filter((c) => c !== null && typeof c === "object" && c.session === true);
      this.o.log(`profile ${this.key}: kept ${this.kept.length} session cookies in memory for its next start`);
      if (ends === undefined) return;
      // The stop goes on whatever the write does.
      try { await this.keepSet("before its Chrome stops", r.value, from, Infinity, () => true, last); }
      catch (e) { this.keepFailed("before its Chrome stops", cookieWhy(e)); }
    });
  }

  /** The set at a start, after the receiver's hello and before the set_scopes. */
  private async setKept(still: () => boolean): Promise<void> {
    const io = this.o.sessionCookies, hosts = this.o.program ? this.programItem()?.hosts ?? null : null;
    // A program's profile sets only the kept cookies of its item's hosts (C12): a host that left it gets none back.
    const kept = this.kept !== null && hosts !== null ? this.kept.filter((c) => hosts.some((h) => cookieFor(c, h))) : this.kept;
    if (io && kept !== null && kept.length > 0) {
      const ms = io.setMs ?? PROFILE_SESSION_SET_MS, n = kept.length;
      // The command's own bound covers the hold too: a real call (seed.ts ownTabCommand, or the receiver's op) rejects at its
      // bound while Chrome can still run the set, so only a bound past the hold lets the call's end be Chrome's answer.
      const covers = this.keeper();
      const call = this.begin(() => io.set(kept, ms + PROFILE_SESSION_SET_LATE_MS, covers ? { expires: keepEnd(this.wall()), covers } : undefined));
      let late = false;
      if (!(await this.waitEnd(call, ms, still)) && still()) {
        // The bound drops a late answer, not the command: Chrome can still run it, so no set_scopes or import goes before its end.
        late = true;
        await this.waitEnd(call, PROFILE_SESSION_SET_LATE_MS, still);
      }
      // A stop during the set: the set stays for the next start.
      if (!still()) return;
      const r = call.ended(), bound = ms / 1000;
      const c = r?.ok ? r.value : undefined, part = c && Number.isSafeInteger(c.set) && Number.isSafeInteger(c.failed) && c.set < n ? c : null;
      this.o.log(r === null ? `profile ${this.key}: the ${n} session cookies kept from its last stop could not be set (no answer in ${bound} s, and no end of the set ${PROFILE_SESSION_SET_LATE_MS / 1000} s later); the start goes on`
        : r.ok ? `profile ${this.key}: set ${part ? `${part.set} of ` : ""}the ${n} session cookies kept from its last stop${part ? ` (${part.failed} could not be set)` : ""}${late ? `, after its ${bound} s bound (the start waited for the set's end)` : ""}`
        : `profile ${this.key}: the ${n} session cookies kept from its last stop could not be set (${late ? `no answer in ${bound} s; the start waited for the set's end` : r.why})`);
    }
    this.setDue = false;
  }

  private dropKept(why: string): void {
    const n = this.kept?.length ?? 0;
    this.kept = null;
    this.setDue = false;
    if (n > 0) this.o.log(`profile ${this.key}: ${why} drops the ${n} session cookies kept from its last stop`);
  }

  /** The profile's removal (C12, the session cookies across a stop): the kept set goes. */
  forgetKept(): void { this.dropKept("the profile's removal"); }

  // ------------------------------------------------------------------ the session cookies on disk (C12)

  /** `f` under the profile's lock of its cookie steps. */
  private lock<T>(f: () => Promise<T>): Promise<T> {
    const p = this.cookieChain.then(f, f);
    this.cookieChain = p.catch(() => {});
    return p;
  }

  /** A program's item of the last set_sessions; `last`: else the last item that the part saw (the end of a program). */
  private programItem(last = false): { hosts: readonly string[]; sign_in: string } | null {
    let x: { hosts: readonly string[]; sign_in: string } | null = null;
    try { x = this.o.program?.() ?? null; } catch {}
    if (x !== null) { this.lastItem = { hosts: [...x.hosts], sign_in: x.sign_in }; return x; }
    return last ? this.lastItem : null;
  }

  /**
   * Which cookies the profile writes to disk now, or null for no write: the receiver lists `cookies_keep`, the box is
   * known, and the Chrome is no quiet one; a repo profile every cookie but the box's own, a program's profile (`sign_in`
   * `seed` or `send`) the cookies that its item's hosts get by the seed's cookie rule.
   */
  private keeper(last = false): ((c: { name: string; domain: string }) => boolean) | null {
    const io = this.o.sessionCookies;
    if (!io?.keeps || this.quietRun || this.quietStart) return null;
    let box: ((c: { name: string; domain: string }) => boolean) | null = null;
    try { if (!io.keeps()) return null; box = this.o.boxCookie?.() ?? null; } catch { return null; }
    if (box === null) return null;
    const own = box;
    if (!this.o.program) return (c) => !own(c);
    const x = this.programItem(last);
    if (x === null || (x.sign_in !== "seed" && x.sign_in !== "send")) return null;
    const hosts = [...x.hosts];
    return (c) => !own(c) && hosts.some((h) => cookieFor(c, h));
  }

  private keepFailed(why: string, what: string): void {
    this.o.log(`profile ${this.key}: its cookies were not written to disk ${why} (${what}); the next write tries again`);
  }

  /** The write (C12), under the profile's lock: the read with the service's ends, then the set. `total`: both together. */
  private async keepWrite(why: string, total = Infinity, alive: () => boolean = () => true, last = false): Promise<void> {
    const io = this.o.sessionCookies;
    if (!io || this.closed || this.keeper(last) === null || !this.o.chrome.running() || !this.o.port.isUp()) return;
    this.keepAt = this.clock();
    const from = this.clock(), ms = Math.min(io.readMs ?? PROFILE_SESSION_READ_MS, total);
    const call = this.begin(() => io.read(ms, keepEnds(this.wall())));
    await this.waitEnd(call, ms, alive);
    const r = call.ended() ?? { ok: false, why: `no answer in ${ms / 1000} s` };
    if (!r.ok || !Array.isArray(r.value)) { this.keepFailed(why, r.ok ? "the read gave no list of cookies" : `the read: ${r.why}`); return; }
    await this.keepSet(why, r.value, from, total, alive, last);
  }

  /** The set of a write: the cookies of the read that the profile keeps now (read again here), each with today's end. */
  private async keepSet(why: string, cookies: readonly CdpCookie[], from: number, total: number, alive: () => boolean, last: boolean): Promise<void> {
    const io = this.o.sessionCookies, covers = this.keeper(last);
    if (!io || covers === null) return;
    this.keepAt = this.clock();
    const mine = diskCookies(cookies, covers);
    if (mine.length === 0) return;
    const ms = Math.min(io.setMs ?? PROFILE_SESSION_SET_MS, total - (this.clock() - from));
    if (!(ms > 0)) { this.keepFailed(why, "no time is left for the set"); return; }
    const end = keepEnd(this.wall());
    const call = this.begin(() => io.set(mine, ms, { expires: end, covers }));
    await this.waitEnd(call, ms, alive);
    const r = call.ended() ?? { ok: false, why: `no answer in ${ms / 1000} s` };
    if (!r.ok) { this.keepFailed(why, `the set: ${r.why}`); return; }
    const n = mine.length, c = r.value, part = c && Number.isSafeInteger(c.set) && Number.isSafeInteger(c.failed) && c.set < n ? c : null;
    this.o.log(`profile ${this.key}: wrote ${part ? `${part.set} of ` : ""}the ${n} cookies that it keeps on disk, each with the end ${isoOf(end * 1000)} (${why})${part ? `; ${part.failed} could not be set` : ""}`);
  }

  /** A send's import into the profile, under the profile's lock, then the write: the send's answer comes after both. */
  sendImport<T>(f: () => Promise<T>): Promise<T> {
    return this.lock(async () => {
      const r = await f();
      // The send's answer stands whatever the write does.
      try { await this.keepWrite("after a send's import"); }
      catch (e) { this.keepFailed("after a send's import", cookieWhy(e)); }
      return r;
    });
  }

  /**
   * The service's own stop (C12): the write before any Chrome stops, the read and the set within the shutdown bound,
   * also the wait for the lock. A step that gets the lock after the bound does nothing.
   */
  async shutdownWrite(): Promise<void> {
    const io = this.o.sessionCookies;
    if (this.shutdownWritten || !io || this.closed || !this.o.chrome.running() || !this.o.port.isUp() || this.keeper() === null) return;
    this.shutdownWritten = true;
    const end = this.clock() + (io.shutdownMs ?? DISK_KEEP_SHUTDOWN_MS);
    let over = false, done = false;
    // No one waits for a step that runs past the bound: its own catch logs a failure.
    const step = this.lock(async () => { if (!over) await this.keepWrite("before the service stops", end - this.clock()); })
      .catch((e) => this.keepFailed("before the service stops", cookieWhy(e))).finally(() => { done = true; });
    while (!done && this.clock() < end) await Promise.race([step, this.sleep(50)]);
    over = true;
  }

  /**
   * The hosts that left the program: each host of program-hosts.json that no host of the item covers goes to
   * cookies_remove with the item's hosts as `keep`, under the profile's lock, while the Chrome runs and its link is up.
   */
  private dropHosts(alive: () => boolean = () => true): Promise<void> {
    return this.lock(() => this.dropHostsOnce(alive))
      .catch((e) => this.o.log(`profile ${this.key}: the check of the hosts that left the program failed (${(e as Error)?.name ?? "Error"})`));
  }

  private writeHosts(file: ProgramHostsFile, hosts: readonly string[]): void {
    try { file.write(hosts); } catch (e) { this.o.log(`profile ${this.key}: program-hosts.json cannot be written (${(e as NodeJS.ErrnoException)?.code ?? (e as Error)?.name ?? "Error"})`); }
  }

  private async dropHostsOnce(alive: () => boolean): Promise<void> {
    const io = this.o.sessionCookies, file = this.o.programHosts;
    if (!io?.remove || !file || this.closed || !this.o.chrome.running() || !this.o.port.isUp()) return;
    const x = this.programItem();
    let on = false;
    try { on = io.keeps?.() === true; } catch {}
    if (x === null || !on) return;
    const now = x.sign_in === "none" ? [] : [...x.hosts];
    const had = file.read();
    if ("error" in had) {
      this.o.log(`profile ${this.key}: its program-hosts.json cannot be read (${had.error}); no cookie is removed, and the file gets the item's hosts`);
      this.writeHosts(file, now);
      return;
    }
    const dropped = droppedHosts(had.hosts, now);
    if (dropped.length > 0) {
      const ms = (io.setMs ?? PROFILE_SESSION_SET_MS) + PROFILE_SESSION_SET_LATE_MS;
      const call = this.begin(() => io.remove!(dropped, now, ms));
      await this.waitEnd(call, ms, alive);
      const r = call.ended() ?? { ok: false, why: alive() ? `no answer in ${ms / 1000} s` : "a stop came first" };
      if (!r.ok) {
        this.o.log(`profile ${this.key}: the cookies of ${dropped.length} host(s) that left the program were not removed (${r.why}); program-hosts.json stays, and the next set_sessions or start tries again`);
        return;
      }
      const gone = (c: { domain: string }) => dropped.some((h) => cookieFor(c, h)) && !now.some((h) => cookieFor(c, h));
      if (this.kept !== null) this.kept = this.kept.filter((c) => !gone(c));
      if (r.value.failed > 0) {
        this.o.log(`profile ${this.key}: removed ${r.value.removed} cookies of ${dropped.length} host(s) that left the program, and ${r.value.failed} could not be removed; program-hosts.json stays, and the next set_sessions or start tries again`);
        return;
      }
      this.o.log(`profile ${this.key}: removed ${r.value.removed} cookies of ${dropped.length} host(s) that left the program`);
    }
    if (isDeepStrictEqual(had.hosts, now)) return;
    this.writeHosts(file, now);
  }

  // ------------------------------------------------------------------ the stops

  /**
   * A stop of the profile's Chrome, its Xvfb and its proxy; the folder stays. `folderGoes`: the caller removes the folder
   * right after (a program's removal, a travel's end), so on a Mac the stop does not wait for the last write, and it ends
   * a wait that runs (C12, the stops). The service's own stop waits only with a bound (shutdown's `waitMs`).
   */
  stopFor(why: ProfileStop, by: By | null = null, o: { folderGoes?: boolean } = {}): Promise<void> {
    const waits = (WRITE_WAIT_STOPS.has(why) || (why === "shutdown" && Number.isFinite(this.waitUntil))) && o.folderGoes !== true;
    if (!waits) this.urgentStops++;
    const urgent = this.urgentStops, last = waits ? this.lastWriteAt() : null;
    const writes: StopWrites = { last: () => last && { ago: this.clock() - last.at, what: last.what }, cut: () => this.urgentStops !== urgent, ...(waits ? { until: () => this.waitUntil } : {}) };
    const quiet = this.quietRun;
    this.quietRun = false;
    this.stopsAsked++;
    this.startAbort?.abort();
    // The mark of a start with no use belongs to the Chrome that this stop ends.
    this.noUse = null;
    this.confirmed = null;
    if (this.stateNow === "ready" || this.stateNow === "starting") this.stateNow = why === "receiver_missing" ? "failed" : "stopped";
    if (why === "receiver_missing") { this.holdAt = this.clock(); this.failure = ""; }
    // C12: a config that changes the way ends the failed start's sentence and its holds.
    if (why === "switch") {
      this.failed = null; this.failure = ""; this.failTold = false; this.holdAt = null;
      if (this.stateNow === "failed") this.stateNow = "stopped";
    }
    const chrome = this.o.chrome;
    return this.serial(async () => {
      await this.readKept(why, quiet);
      const ran = await chrome.stop(why, writes);
      try { this.o.link?.dropConnection(); } catch {}
      if (ran && !quiet && EVENT_STOPS.has(why)) this.stoppedEvent(why, why === "stop" ? by : null);
    }).catch((e) => this.o.log(`profile ${this.key}: the stop failed (${(e as Error).message})`));
  }

  /**
   * The service's stop: the Chrome stops (no event), and the link closes. `waitMs` (a Mac with --exit-timeout): every wait
   * for the last write, also one that runs, ends at most this long after the call, and the stop itself waits too.
   */
  async shutdown(o: { waitMs?: number } = {}): Promise<void> {
    if (o.waitMs !== undefined && o.waitMs > 0) this.waitUntil = Math.min(this.waitUntil, this.clock() + o.waitMs);
    await this.stopFor("shutdown");
    this.closed = true;
    if (this.resend !== null) { clearTimeout(this.resend); this.resend = null; }
    if (this.linkOn && this.o.link) { this.linkOn = false; await this.o.link.stop().catch((e) => this.o.log(`profile ${this.key}: the link did not stop cleanly (${(e as Error).message})`)); }
  }

  /** The stop by use and the fail-closed watch (C12): the registry runs it for each part. */
  async idleCheck(): Promise<void> {
    if (this.closed) return;
    if (this.starting) return;
    if (!this.o.chrome.running()) { this.exitCheck(); return; }
    if (this.o.port.isUp()) this.linkDownAt = null;
    else {
      this.linkDownAt ??= this.clock();
      if (this.clock() - this.linkDownAt >= PROFILE_WATCH_MS) {
        this.o.log(`profile ${this.key}: the extension has not been linked for ${PROFILE_WATCH_MS / 1000} s; stopping the Chrome (its folder stays)`);
        this.linkDownAt = null;
        this.checkOff();
        await this.stopFor("receiver_missing");
        return;
      }
    }
    if (this.o.port.isUp() && !this.setDue && this.keepAt !== null && this.clock() - this.keepAt >= DISK_KEEP_EVERY_MS && this.keeper() !== null) {
      await this.serial(() => this.lock(() => this.keepWrite("at its 10 min turn")));
      if (this.closed || this.starting || !this.o.chrome.running()) return;
    }
    let u: { inUse: boolean; quietFor: number };
    try { u = this.o.use(); } catch { u = { inUse: false, quietFor: Infinity }; }
    if (u.inUse) { this.used(); return; }
    // A start with no use waits for its release(), which stops it.
    if (this.noUse !== null) return;
    if (this.o.newerVersion && (this.versionAt === null || this.clock() - this.versionAt >= PROFILE_VERSION_EVERY_MS)) {
      this.versionAt = this.clock();
      let why: string | null = null;
      try { why = this.o.newerVersion(); } catch {}
      if (why !== null) {
        this.o.log(`profile ${this.key}: ${why}; the Chrome stops (its folder stays), and the next use starts the new version`);
        await this.stopFor("idle");
        return;
      }
    }
    const ms = this.o.idleMs();
    if (this.clock() - this.lastUse < ms || u.quietFor < ms) return;
    this.o.log(`profile ${this.key}: no agent used the Chrome for ${Math.round(ms / 60_000)} min; stopping it (its folder stays)`);
    await this.stopFor("idle");
  }

  /** The ms since the last use of the Chrome: 0 in use now (the idle rule's two clocks). */
  quietFor(): number {
    let u: { inUse: boolean; quietFor: number };
    try { u = this.o.use(); } catch { u = { inUse: false, quietFor: Infinity }; }
    return u.inUse ? 0 : Math.min(this.clock() - this.lastUse, u.quietFor);
  }

  /** The Chrome runs as a quiet one (a travel's import or export): no use, no share of the cap. */
  quietRunning(): boolean { return this.quietRun && this.o.chrome.running(); }

  /** The Chrome runs now, whatever started it. */
  chromeRunning(): boolean { return this.o.chrome.running(); }
  chromePid(): number | null { return this.o.chrome.chromeId()?.pid ?? null; }

  /** In use now (the cap's rule): a start that runs, or the profile's use. */
  inUse(): boolean {
    if (this.starting) return true;
    try { return this.o.use().inUse; } catch { return false; }
  }

  // ------------------------------------------------------------------ status

  /** The operator's sentence of a failed last start, until the next start. */
  note(): string | null {
    if (this.stateNow !== "failed" || !this.failure) return null;
    return PROFILE_TEXT.operatorFailed(this.key, this.failure) + (this.failureHeld ? ` ${SCOPES_ADDRESSES_TEXT}` : "");
  }

  /** C12, a row's `last_use`. */
  private lastUseOf(): string | null {
    let at: number | null = null;
    try { at = this.o.use().at ?? null; } catch {}
    const own = this.lastUseWall;
    const last = own === null ? at : at === null ? own : Math.max(own, at);
    return last === null ? null : isoOf(last);
  }

  status(): ProfileRow {
    const state = this.state(), id = this.o.chrome.chromeId();
    let repo: string | null = null;
    try { repo = this.o.repo?.() ?? null; } catch {}
    return {
      key: this.key, repo, state, agent_text: PROFILE_AGENT_TEXT[state], pid: id?.pid ?? null, display: this.o.chrome.display(), scopes: this.scopes.map((s) => s.scope),
      last_use: this.lastUseOf(), last_stop: this.lastStop ? { ...this.lastStop, by: this.lastStop.by ? { ...this.lastStop.by } : null } : null,
      hold_off_until: this.holdOffUntil(), seed: { state: this.seed.state, hosts: [...this.seed.hosts] }, receiver_off: this.off ? { ...this.off, reasons: [...this.off.reasons] } : null, cookie_loss: [],
    };
  }
}
