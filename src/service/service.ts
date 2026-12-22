// `agent-browser service`, stage 1a of the self-contained agent browser (the design
// docs/superpowers/specs/2026-11-09-self-contained-agent-browser-design.md, sections 5, 7.1 and 13.1; contract C12,
// docs/contracts/C12.md; board ab-v16.94.2). One process with two doors: the agent door (today's CDP endpoint with
// today's peer check, agent-door.ts) and the control door (control.sock, control.ts, with the admission of
// admission.ts). Off by default: nothing starts it before stage 2, and no install step of this repository writes a unit
// for it. Stage 1a has no Chrome, no list and no MCP: it has the ops config, set_sessions, session_ended, status and
// endpoint, and it answers each other op of C12 `unsupported` until the stage that adds it (C12, "The ops of stage 1a").
// Each later stage adds a part with its ops (part.ts): stage 1c (board ab-v16.94.4) the lists, the scopes, the prompts
// and the sign-ins (stage1c.ts); stage 1b part 1 (board ab-v16.94.3) the Chrome unit and its owner rule with the ops
// start and stop (unit/part.ts); stage 1b part 2 (board ab-v16.94.9) the native link (link/), the agent package
// (package/) and the model in this process, the X pointer, and the op sender. The connection tokens (board
// ab-v16.94.5, part 1; the token design, board ab-v16.94.10): the door's shape step takes set_sessions' mcp_token (control.ts), the service keeps
// each session's fingerprint in memory only, and status says whether a session has one; the hello gets the feature
// mcp_token with the token check of the MCP path (stage 1d). The MCP path (board ab-v16.94.5, part 2b; mcp/part.ts): off by
// default; with `mcp` (the socket of agent-browser-mcp.socket, or --test's --test-mcp-port) the service opens the MCP port
// before the control door (so the hello's features are fixed before the first hello), the agent door takes the MCP's
// one-time tickets, and status gives the port's state.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NOT_READY, type JobWindowPort, type Model } from "../relay/model.ts";
import { NO_SCOPE, PEER_UNREAD, PeerGate, RootState, sessionRefusal, type Peer, type PeerReader } from "../relay/peer.ts";
import { agentDoorPeerCheck, agentDoorUrl, endpointState, openAgentDoor, type AgentDoor, type EndpointState } from "./agent-door.ts";
import type { Relay } from "../relay/endpoint.ts";
import { carrierAdmission, daemonAdmission, loadPidfdOpen, systemdMainPid } from "./admission.ts";
import { launchdMainPid, loadMacLib, MAC_DAEMON_LABEL, MAC_SERVICE_LABEL, macTcpReader, MacProcs, macTreeTcpReader } from "./mac.ts";
import { appVersion, BLANKET_PACKAGE_FOLDER, blanketVersionStop, chromeVersions, GiveBackSet, macStart } from "./unit/mac-chrome.ts";
import { BlanketTemplate } from "./blanket/template.ts";
import { CONTEXT_ROOTS_FEATURE, ControlDoor, ERR, isTravelKey, serviceHello, type Answer, type DaemonPeer, type Handler, type Req } from "./control.ts";
import { Carrier } from "./link/carrier.ts";
import { moveActivity } from "./unit/updates.ts";
import { McpPart, type McpPartOptions } from "./mcp/part.ts";
import type { PageFetchHost } from "./mcp/transport.ts";
import { LinkReceiverPort, NativeLink, type LinkPeerCheck } from "./link/link.ts";
import { shimArgv, writeHostFiles } from "./link/manifest.ts";
import { endOldHosts, loadPidfds, type Pidfds } from "./link/old-host.ts";
import { linkPeerCheck } from "./link/peer.ts";
import { PointerOps, xWorld } from "./link/pointer-ops.ts";
import { agentPackageDiffers, pinnedLastFile, prepareAgentPackage, receiverUnpacked } from "./package/crx.ts";
import { AGENT_REPO_SCOPES, AGENT_VERSION, RECEIVER_ID } from "./package/pins.ts";
import { senderData, type SenderData } from "./package/sender.ts";
import type { ServicePart } from "./part.ts";
import { ViewPart } from "./view.ts";
import type { ReceiverPort } from "./receiver.ts";
import { SignInsPart, type CardPayOptions } from "./signins/part.ts";
import { ActRefusal, SignInAct } from "./signins/act.ts";
import { TypeRefusal, TypeSecret } from "./signins/type-secret.ts";
import { TypeSecretTabs } from "./signins/watch-file.ts";
import { checkoutLock, PayPrepare } from "./pay/act.ts";
import { PayAct } from "./pay/pay-act.ts";
import { TravelPay } from "./pay/travel.ts";
import { OriginPay } from "./pay/origin-pay.ts";
import { CarrierCards } from "./travel/card-source.ts";
import { PAY_TEXT } from "./pay/texts.ts";
import { payWorld, type PayWorldPort } from "./pay/world.ts";
import { WindowLock } from "./fetch/lock.ts";
import { FETCH_FEATURE, FetchRefusal, PAGE_FETCH, PageFetch, type PageFetchOptions } from "./fetch/page-fetch.ts";
import { actScreen, xScreen } from "./signins/screen.ts";
import type { SignInStoreOptions } from "./signins/store.ts";
import { Stage1c, type Clock } from "./stage1c.ts";
import { normalizeRepo } from "./lists/hosts.ts";
import { LeasePart } from "./lease.ts";
import { ScopeWaits, UsesPart } from "./uses.ts";
import { leaseRefusal } from "../relay/lease.ts";
import { blanketPaths, BlanketChrome, type BlanketChromeDeps } from "./blanket/chrome.ts";
import { AddressProxy, type AddressProxyOptions } from "./blanket/proxy.ts";
import { BlanketPart, type BlanketPartOptions } from "./blanket/part.ts";
import { SharedPackageFolder } from "./blanket/package-folder.ts";
import { boxNames } from "./blanket/box-names.ts";
import { checkHost, systemResolve } from "./fetch/address.ts";
import { BLANKET_NOT_READY, NO_SITES } from "../relay/endpoint.ts";
import { REMOTE_SCOPE, SCOPE } from "../relay/scopes.ts";
import type { EngineOptions } from "./jobs/engine.ts";
import { carrierRequests, JobsPart } from "./jobs/part.ts";
import { isJobScope, JOB_BOX, kindRegistry, type ErasableJob } from "./jobs/kinds.ts";
import { JOB_END, JOB_FEATURE, JOB_MAC_RECEIVER, ServiceJobWindows, versionAtLeast } from "./jobs/tabs.ts";
import { OneTimeErase, SHARED_PROFILE } from "./jobs/erase.ts";
import { INCOGNITO_STEPS } from "./jobs/vocab.ts";
import type { SessionFiles } from "./unit/sessions.ts";
import { macTimeMachine, type TimeMachine } from "./jobs/store.ts";
import { NOT_CONNECTED_TEXT } from "./signin/send-text.ts";
import { CookieGuard, type CookieGuardOptions } from "./signin/cookie-guard.ts";
import { XClipboard } from "./unit/clipboard.ts";
import { ScopeFiles, StateFolder } from "../relay/scope-files.ts";
import { ChromeDownloads } from "../relay/chrome-downloads.ts";
import { realDisplayFs } from "./unit/display.ts";
import { GoogleChromeTools, which, type ChromeTools } from "./unit/google-chrome.ts";
import { Owner, type UnitStateReader } from "./unit/owner.ts";
import { UnitPart, useFailed, type UnitPartOptions } from "./unit/part.ts";
import type { UnitPaths } from "./unit/paths.ts";
import { Procs } from "./unit/procs.ts";
import { signalGroup, type UnitDeps } from "./unit/unit.ts";
import { offFields, receiverOff } from "./unit/access.ts";
import { profilesDir } from "./unit/paths.ts";
import { ProfileChrome, sessionFiles, sweepProfiles, type ProfileChromeDeps } from "./profiles/chrome.ts";
import { isProfileKey, isProgramKey, JOBS, listKey, profilePaths, type ProfilePaths } from "./profiles/key.ts";
import { DISK_KEEP_SHUTDOWN_MS_MAC, FIRST_USE_TEXT, PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_MS_MAC, profileLink, shutdownWait, type ProfileKit, type ProfileLink } from "./profiles/part.ts";
import { keptChrome, SharedKeep, writesBeforeStop } from "./unit/shared-keep.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT, Profiles } from "./profiles/registry.ts";
import { TravelCarrier } from "./travel/carrier.ts";
import { KeepAwake, macTravelClock } from "./travel/mac-clock.ts";
import { byRoute, removeTravelMark, sweepTravelMarks, travelItemsPart, travelScope } from "./travel/routing.ts";
import { ServingTravels, TRAVEL_DIR } from "./travel/serving.ts";
import { SERVING_TEXT } from "./travel/texts.ts";
import { TravelKey } from "./travel/key.ts";
import { AWAY_RETRY_AFTER_S, OriginTravels, TICK_MS } from "./travel/origin.ts";
import { TRAVEL_ON, TravelPart } from "./travel/part.ts";
import { travelledSignIns } from "./travel/bundle.ts";
import { TravelSignInBook, travelHook, travelPick, travelSignIn } from "./travel/signins.ts";
import { boxCause, removeSharedFolder, RepoProfilesPart, sweepRemovedShared, UNREAD_FETCH_TEXT, UNREAD_TEXT } from "./profiles/wiring.ts";
import { ownTabCommand, ProfileSeeds, readShared, type OwnTabChrome, type SeedTarget } from "./profiles/seed.ts";
import { sessionCookieCalls } from "./profiles/session-cookies.ts";
import { programHostsFile } from "./profiles/program-hosts.ts";
import { profileSignIn } from "./profiles/sign-in.ts";
import { macProfileKit, MacProfilesFolder } from "./profiles/mac-kit.ts";
import type { MacProfileChrome } from "./profiles/mac-chrome.ts";
import { heldAnswer, type HeldAnswer } from "./starts-held.ts";
import { ProfileOrigins } from "./travel/origins.ts";
import { ProgramsPart } from "./programs/part.ts";
import { progScope } from "./programs/item.ts";
import { launchdProgramQuery, programCheck, systemdProgramQuery, type ProgramCheckDeps } from "./programs/check.ts";
import { SERVICE_UNIT } from "./unit/owner.ts";

export { serviceHello };

/** The ops of stage 1a (C12, "The ops of stage 1a"). */
export const STAGE_1A_OPS = ["config", "set_sessions", "session_ended", "status", "endpoint"] as const;
/**
 * Each op of C12 that no part of this service has yet, and the stage that adds it; until then it gets `unsupported`. Stage
 * 1e part 1 (board ab-v16.97.2) added the last ones, the stored sign-ins (signins/part.ts, with the feature sign_ins).
 */
export const LATER_OPS: Readonly<Record<string, string>> = {};
/** The op of stage 1b part 2 (C12, "The ops of stage 1b part 2"): the sender package. */
export const STAGE_1B2_OPS = ["sender"] as const;

/** The part of `sender` (C1, C9): the sender's ID, its version and the zip of the pinned commit's operator/ folder, made once. */
export function senderPart(make: () => SenderData = senderData): ServicePart {
  let made: SenderData | null = null;
  return {
    ops: {
      sender: () => {
        try { made ??= make(); } catch (e) { return { error: `the sender package cannot be read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}` }; }
        return { data: { id: made.id, version: made.version, package: { ...made.package } } };
      },
    },
  };
}
/**
 * The service's parts, in their order (startService). On the Mac (`darwin`) the end of a name that goes to no part
 * reaches the stage's files too (nameEnded): the name leaves their record of the scopes that wrote (board ab-v16.94.28,
 * review-162 N1). That part has no op of its own, so each op that no part has still gets `unsupported` (review-164 B1).
 * `files`: the stage's files, once the agent door opens. The tests give `darwin` (the service: process.platform).
 */
export function serviceParts(o: { stage1c: Stage1c | null; part: UnitPart | null; mcp: McpPart | null; signIns: SignInsPart | null; darwin: boolean; files: () => ScopeFiles | null; blanket?: BlanketPart | null; cookies?: CookieGuard | null; lease?: LeasePart | null; uses?: UsesPart | null; view?: ViewPart | null }): ServicePart[] {
  const filesPart: ServicePart = { ops: {}, nameEnded: (scope) => o.files()?.nameEnded(scope) };
  // The blanket part first (board ab-4wh.3): its choice of the blanket scope comes before stage 1c's object, which leaves it out.
  // The guard of the sent sign-ins' cookies (board ab-dbm) after the Chrome unit: its sentences follow the unit's.
  return [...(o.blanket ? [o.blanket] : []), ...(o.stage1c ? [o.stage1c] : []), ...(o.part ? [o.part] : []), ...(o.cookies ? [o.cookies] : []), ...(o.mcp ? [o.mcp] : []), senderPart(), ...(o.signIns ? [o.signIns] : []), ...(o.lease ? [o.lease] : []), ...(o.uses ? [o.uses] : []), ...(o.view ? [o.view] : []), ...(o.darwin ? [filesPart] : [])];
}
/** The texts of stage 1a's one state, `off` (I2: the agent's text names no stop and no start). */
export const STAGE_1A_TEXTS = {
  agent_text: "The agent browser is not running.",
  operator_text: "The agent browser is not running: this agent-browser service has no Chrome yet (stage 1a of the self-contained agent browser).",
} as const;
/** At most this many ended scopes are kept in memory (the oldest goes first). */
const ENDED_MAX = 4096;

// C12, the log: no value in a log line, and an error's name can be set to any text (board ab-4wh.18).
function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  let name: unknown;
  try { name = error.name; } catch { return "Error"; }
  return typeof name === "string" && /^[A-Za-z]{1,64}$/.test(name) ? name : "Error";
}

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HEX40 = /^[0-9a-f]{40}$/;

/**
 * The commit that this checkout runs, for the hello (C12: for the daemon's pin check only, never for trust): the name of
 * a folder that is a 40-hex commit (agentwatch installs each pin at tools/agent-browser/<commit>, with no .git), else the
 * HEAD of a git checkout or worktree (read from its files, with no git process), else null.
 */
export function commitOf(root: string): string | null {
  const name = basename(resolve(root));
  if (HEX40.test(name)) return name;
  try {
    let gitdir = join(root, ".git");
    if (statSync(gitdir).isFile()) {
      const m = /^gitdir: (.+)$/m.exec(readFileSync(gitdir, "utf8"));
      if (!m) return null;
      gitdir = resolve(root, m[1].trim());
    }
    const head = readFileSync(join(gitdir, "HEAD"), "utf8").trim();
    if (HEX40.test(head)) return head;
    const ref = /^ref: (refs\/[A-Za-z0-9._/-]+)$/.exec(head)?.[1];
    if (!ref || ref.includes("..")) return null;
    let common = gitdir;
    try { common = resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim()); } catch {}
    for (const dir of [gitdir, common]) {
      try { const c = readFileSync(join(dir, ref), "utf8").trim(); if (HEX40.test(c)) return c; } catch {}
    }
    for (const line of readFileSync(join(common, "packed-refs"), "utf8").split("\n")) {
      const [sha, refName] = line.trim().split(" ");
      if (refName === ref && HEX40.test(sha)) return sha;
    }
  } catch {}
  return null;
}

/** This package's version (package.json) and the commit that it runs. */
export function packageInfo(): { version: string; commit: string | null } {
  return { version: JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version, commit: commitOf(ROOT) };
}

/** The default path of control.sock (C12, the door): $XDG_RUNTIME_DIR/agent-browser/ on Linux, ~/.cache/agent-browser/run/ on the Mac; null with no run folder. */
export function defaultControlDoor(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string | null {
  if (platform === "darwin") return join(home, ".cache", "agent-browser", "run", "control.sock");
  const run = env.XDG_RUNTIME_DIR;
  return run && isAbsolute(run) ? join(run, "agent-browser", "control.sock") : null;
}

/**
 * The names of a snapshot that the Mac's service drops (C12, set_sessions; board ab-v16.94.25): APFS ignores case, so two
 * scopes whose names differ only in case would share their folders (`<state>/mcp/<scope>/`, `<state>/scope-files/<scope>/`,
 * `<state>/session-lists/<scope>/`). Of the names that are the same in lower case (the names of sessions follow the scope
 * pattern, which is ASCII, so no two differ only in Unicode normalization; a remote item makes no folder before stage 5),
 * the one that the service already has (`had`) stays and each other is dropped; when it has none of them, each is
 * dropped. The map gives each dropped name the other names of its group.
 */
export function caseClashes(names: Iterable<string>, had: ReadonlySet<string>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const n of new Set(names)) groups.set(n.toLowerCase(), [...(groups.get(n.toLowerCase()) ?? []), n]);
  const drop = new Map<string, string[]>();
  for (const group of groups.values()) {
    const stays = group.length > 1 ? group.filter((n) => had.has(n)) : group;
    for (const n of group) if (stays.length !== 1 || n !== stays[0]) drop.set(n, group.filter((m) => m !== n));
  }
  return drop;
}
/** The operator's sentence of the status for a dropped name (caseClashes). */
export const caseClashText = (scope: string, others: readonly string[]) => `The scope ${scope} has no agent browser: on this Mac its name and ${others.join(" and ")} differ only in case, so they would share one folder.`;

/**
 * The remote items of a snapshot that the Mac's service drops for their box part (C12, set_sessions; stage 5 T2, board
 * ab-v16.94.7.3): two boxes whose names differ only in case are one box on APFS, and C12's limit of 64 items of one `box`
 * would count them as two. caseClashes' rule, on the box names: of such boxes the one that the service already has
 * (`had`: the boxes of its remote items) stays, and each item of each other box is dropped; when it has none, each item
 * of each is dropped. The map gives each dropped scope the other boxes of its group.
 */
export function boxClashes(remote: readonly { scope: string; box: string }[], had: ReadonlySet<string>): Map<string, { box: string; others: string[] }> {
  const boxes = caseClashes(remote.map((x) => x.box), had);
  const out = new Map<string, { box: string; others: string[] }>();
  for (const x of remote) { const others = boxes.get(x.box); if (others) out.set(x.scope, { box: x.box, others }); }
  return out;
}
/** The operator's sentence of the status for a remote item that boxClashes dropped. */
export const boxClashText = (scope: string, box: string, others: readonly string[]) => `The scope ${scope} has no agent browser: on this Mac its box ${box} and ${others.join(" and ")} differ only in case, so they would share one folder.`;
/** C12, the remote items: the operator's sentence of a remote item while the repo profiles run. */
export const remoteRefusedText = (scope: string) => `The session ${scope} of another box gets no agent browser on this box while each repo has a browser of its own.`;

/** A session of the last set_sessions; `mcp_token` is the fingerprint of its connection token, or null (C12, the token design: in memory only). */
type Session = { scope: string; repo: string | null; roots: { pid: number; start: number }[]; cgroup: string | null; lifetime_id: string | null; mcp_token: string | null };
/** A remote item of the last set_sessions (stage 5; board ab-v16.94.7.1): `<box>/<session>`, its box, its list and its fingerprint (in memory only). */
type Remote = { scope: string; box: string; list: string; mcp_token: string | null; travel: string | null };

/** The ops of stage 1a, with the service's state in memory. */
export class Stage1a implements Handler {
  private readonly helloOverride: Record<string, unknown> | undefined;
  private readonly pkg: { version: string; commit: string | null };
  private readonly agentDoor: { url(scope: string): string; state(): EndpointState };
  /** agentwatch's browser.* keys of the last `config` (stage 1a keeps them: no Chrome uses them yet). */
  config: Record<string, unknown> | null = null;
  private sessions: Session[] = [];
  /** The `remote` items of the last set_sessions. */
  private remote: Remote[] = [];
  /** On the Mac: the names that the last set_sessions dropped, each with the operator's sentence (caseClashes, boxClashes). */
  private clashes = new Map<string, string>();
  private readonly foldCase: boolean;
  private readonly log: (line: string) => void;
  /** The ended scopes, in memory only (stage 1c's part keeps the file of ended scopes and launch_check). */
  readonly ended = new Set<string>();
  /**
   * The roots of each local session that ended since the last set_sessions (board ab-4wh.11): the relay's gate keeps
   * them as roots that refuse (contextRoots) until the next set_sessions, which names the live sessions again.
   */
  private endedRoots = new Map<string, { pid: number; start: number }[]>();
  /**
   * The roots of no scope of the last set_sessions (board ab-4wh.12; C12, `context_roots`): its `context_roots` (only
   * with the hello's feature) and, on the Mac, the roots of each session whose name it drops for a case twin. The
   * relay's gate keeps them as roots that refuse (contextRoots, under NO_SCOPE); each set_sessions replaces them.
   */
  private noScope: { pid: number; start: number }[] = [];
  /** The hello's feature context_roots (the service, startService): the state takes the field's roots. */
  private readonly takesContextRoots: boolean;
  /** After each set_sessions and session_ended: the relay's gate reads contextRoots again (board ab-4wh.10). */
  private readonly sessionsChanged: () => void;
  /** The repo profiles run (C12, the repo profiles): the service keeps no remote item and reads no item's `blanket`. */
  private readonly repoProfiles: () => boolean;
  /** C12, the travel: this box serves travels, so its remote items stay with the repo profiles on (each goes to a travel's Chrome only). */
  private readonly keepRemote: () => boolean;
  private remoteRefused = new Map<string, string>();

  /** The parts of the later stages, each with its ops (stage 1c's lists, scopes, prompts and sign-ins). */
  private readonly parts: readonly ServicePart[];

  /**
   * `foldCase`: the Mac's rule of the names that differ only in case (caseClashes); `log`: the service's log;
   * `contextRoots`: the hello lists the feature context_roots, and the state takes the field (board ab-4wh.12).
   */
  constructor(o: { agentDoor: { url(scope: string): string; state(): EndpointState }; hello?: Record<string, unknown>; parts?: readonly ServicePart[]; foldCase?: boolean; log?: (line: string) => void; sessionsChanged?: () => void; contextRoots?: boolean; repoProfiles?: () => boolean; keepRemote?: () => boolean }) {
    this.agentDoor = o.agentDoor;
    this.repoProfiles = o.repoProfiles ?? (() => false);
    this.keepRemote = o.keepRemote ?? (() => false);
    this.sessionsChanged = o.sessionsChanged ?? (() => {});
    this.takesContextRoots = o.contextRoots ?? false;
    this.foldCase = o.foldCase ?? false;
    this.log = o.log ?? (() => {});
    this.pkg = packageInfo();
    this.helloOverride = o.hello;
    this.parts = o.parts ?? [];
  }

  /** The hello (C12), read at each connection: each part's features now (the MCP path's `mcp_token` while its port runs). */
  get hello(): Record<string, unknown> {
    return this.helloOverride ?? serviceHello(this.pkg.version, this.pkg.commit, [...this.parts.flatMap((p) => p.features?.() ?? []), ...(this.takesContextRoots ? [CONTEXT_ROOTS_FEATURE] : [])]);
  }

  private partOf(op: string): ServicePart | undefined { return this.parts.find((p) => Object.hasOwn(p.ops, op)); }

  has(op: string): boolean { return (STAGE_1A_OPS as readonly string[]).includes(op) || this.partOf(op) !== undefined; }

  attach(emit: (ev: Record<string, unknown>) => void): void { for (const p of this.parts) p.attach?.(emit); }

  onHello(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void {
    for (const p of this.parts) {
      try { p.onHello?.(send, daemon); } catch (e) { this.log(`service: a part's work at a daemon's hello failed (${errorKind(e)})`); }
    }
  }

  stopParts(): void { for (const p of this.parts) p.stop?.(); }

  /** A complete set_sessions came (the fail-closed watch's sessions_unread). */
  get sessionsComplete(): boolean { return this.sessionsRead; }
  private sessionsRead = false;

  endpointState(): EndpointState { return this.agentDoor.state(); }

  /** The repo of the scope's session in the last set_sessions, or null (C12's `sign_in` event; the sign-in act's log line). */
  repoOf(scope: string): string | null { return this.sessions.find((s) => s.scope === scope)?.repo ?? null; }

  localSession(scope: string): { repo: string | null } | null {
    const s = this.sessions.find((x) => x.scope === scope);
    return s ? { repo: s.repo } : null;
  }

  /**
   * A scope of a session of the last set_sessions (none that ended since), or of a remote item of it (stage 5 T4: the remote
   * MCP path's tool call): only such a scope's use starts Chrome (board ab-v16.94.11).
   */
  liveScope(scope: string): boolean { return this.sessions.some((s) => s.scope === scope) || this.remote.some((x) => x.scope === scope); }

  /**
   * The roots of the sessions of the last set_sessions, by scope: the session check before a start at a use (board
   * ab-v16.94.11). A scope that two sessions share keeps the roots of both.
   */
  roots(): Map<string, { pid: number; start: number }[]> {
    const out = new Map<string, { pid: number; start: number }[]>();
    for (const s of this.sessions) out.set(s.scope, [...(out.get(s.scope) ?? []), ...s.roots.map((r) => ({ ...r }))]);
    return out;
  }

  /**
   * The relay's gate's roots that admit nothing (boards ab-4wh.9 to ab-4wh.12; C11, the peer check): roots(), the roots
   * of each session that ended since the last set_sessions, and the roots of no scope of the last set_sessions (under
   * NO_SCOPE). A root whose process has exited changes no answer.
   */
  contextRoots(): Map<string, { pid: number; start: number }[]> {
    const out = this.roots();
    for (const [scope, list] of this.endedRoots) out.set(scope, [...(out.get(scope) ?? []), ...list.map((r) => ({ ...r }))]);
    if (this.noScope.length > 0) out.set(NO_SCOPE, this.noScope.map((r) => ({ ...r })));
    return out;
  }

  private changed(): void { try { this.sessionsChanged(); } catch (e) { this.log(`service: the gate's roots could not be read again (${(e as Error).message})`); } }

  status(): Record<string, unknown> {
    const data: Record<string, unknown> = {
      state: "off", ...STAGE_1A_TEXTS,
      chrome_kind: null, chrome_version: null, chrome_pid: null, extension_version: null, update: null,
      endpoint: this.agentDoor.state(), mcp: { state: "none", address: null, sessions: {} },
      sessions: this.sessions.map((s) => ({ scope: s.scope, repo: s.repo, list: null, mcp_token: s.mcp_token !== null })), lists: [], last_stop: null, prompts: [],
    };
    // Each remote item, with mcp_token true (the shape step takes no remote item with null): status never gives the
    // fingerprint. Only with the hello's remote_scopes (C12's feature rule; stage 5 T4).
    if ((this.hello.features as string[] | undefined)?.includes("remote_scopes")) data.remote = this.remote.map((x) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: x.mcp_token !== null, ...(x.travel !== null ? { travel: x.travel } : {}) }));
    // Each part gives its keys (the Chrome unit's part gives the state and its two texts), then its sentences for the
    // two texts (I2: no agent's text names a stop or a start).
    for (const p of this.parts) Object.assign(data, p.status?.());
    for (const p of this.parts) if (p.statusSessions && Array.isArray(data.sessions)) data.sessions = p.statusSessions(data.sessions as Record<string, unknown>[]);
    const agent = [data.agent_text as string], operator = [data.operator_text as string];
    for (const p of this.parts) {
      const n = p.notes?.();
      if (n) { agent.push(...n.agent); operator.push(...n.operator); }
    }
    for (const sentence of this.clashes.values()) operator.push(sentence);
    for (const sentence of this.remoteRefused.values()) operator.push(sentence);
    return { ...data, agent_text: agent.join(" "), operator_text: operator.join(" ") };
  }

  /**
   * The end of a scope: C12's session_ended, and the drop of a remote item by set_sessions (stage 5 T2, Q7). On the Mac
   * the end of a name that the service does not have, with the lower-case form of a name that it has, goes to no part
   * (C12; review-159 B1): on APFS its folders are the live scope's, and the parts remove by name. The parts still record
   * the end (nameEnded): the file of ended scopes gets the name (board ab-v16.94.26).
   */
  private endScope(scope: string, op: "session_ended" | "set_sessions" | "config"): void {
    const live = [...this.sessions.map((s) => s.scope), ...this.remote.map((x) => x.scope)];
    const theirs = this.foldCase && !live.includes(scope) ? live.filter((n) => n.toLowerCase() === scope.toLowerCase()) : [];
    for (const s of this.sessions) if (s.scope === scope) this.endedRoots.set(scope, [...(this.endedRoots.get(scope) ?? []), ...s.roots.map((r) => ({ ...r }))]);
    this.sessions = this.sessions.filter((s) => s.scope !== scope);
    this.clashes.delete(scope);
    this.ended.delete(scope);
    this.ended.add(scope);
    if (this.ended.size > ENDED_MAX) this.ended.delete(this.ended.values().next().value!);
    if (theirs.length > 0) {
      this.log(`service: ${op}: the end of the scope ${scope} goes to no part: on the Mac its name and ${theirs.join(" and ")} differ only in case, so its folders are theirs`);
      this.eachPart(op, (p) => p.nameEnded?.(scope));
      return;
    }
    this.eachPart(op, (p) => p.sessionEnded?.(scope));
  }

  /**
   * One hook of every part, in order (the review of ab-4wh.13, m3): a part that throws stops no later part, so each part,
   * also the MCP part's port and its walk, reads a set_sessions or a session_ended on the same terms as the relay's gate
   * (handle's finally): the state's sessions changed before the parts ran. The first error comes again after the last part.
   */
  private eachPart(op: string, hook: (p: ServicePart) => void): void {
    const errors = this.firstError(op);
    for (const p of this.parts) errors.run(() => hook(p));
    errors.end();
  }

  private firstError(op: string): { run(step: () => void): void; end(): void } {
    let failed: { error: unknown } | null = null;
    return {
      run: (step) => {
        try { step(); } catch (error) {
          if (failed) this.log(`service: ${op}: one more part failed after the first error (${errorKind(error)})`);
          else failed = { error };
        }
      },
      end: () => { if (failed) throw failed.error; },
    };
  }

  handle(req: Req, from?: DaemonPeer): Answer | Promise<Answer> {
    if (this.parts.some((p) => p.badRequest?.(req) === true)) return { error: ERR.bad };
    if (req.op !== "set_sessions" && req.op !== "session_ended") return this.op(req, from);
    // After each set_sessions and session_ended the relay's gate reads the roots again (board ab-4wh.10), also when a
    // part throws (the review of ab-4wh.10, m4): the state's sessions changed before the parts ran.
    try { return this.op(req, from); } finally { this.changed(); }
  }

  private op(req: Req, from?: DaemonPeer): Answer | Promise<Answer> {
    switch (req.op) {
      case "config": {
        const { t, id, op, by, ...keys } = req;
        this.config = keys;
        for (const p of this.parts) p.onConfig?.(keys);
        // The switch to repo profiles (C12, the remote items): each live remote scope ends as a dropped remote item ends.
        if (!this.repoProfiles() || this.keepRemote()) { this.remoteRefused = new Map(); return { data: {} }; }
        const gone = this.remote.map((x) => x.scope);
        this.remote = [];
        const errors = this.firstError("config");
        for (const scope of gone) {
          this.remoteRefused.set(scope, remoteRefusedText(scope));
          this.log(`service: config: the remote item ${scope} ends: the repo profiles run`);
          errors.run(() => this.endScope(scope, "config"));
        }
        if (gone.length > 0) this.changed();
        errors.end();
        return { data: {} };
      }
      case "set_sessions": {
        // On the Mac a name that differs from another only in case gets no scope (C12; board ab-v16.94.25), and neither
        // does a remote item whose box differs from another box only in case (stage 5 T2): the service and its parts keep
        // the snapshot without it.
        const remote = (req.remote ?? []) as Remote[];
        const had = new Set([...this.sessions.map((s) => s.scope), ...this.remote.map((x) => x.scope)]);
        this.clashes = new Map();
        if (this.foldCase) {
          for (const [scope, others] of caseClashes([...(req.sessions as Session[]), ...remote].map((s) => s.scope), had)) {
            this.log(`service: set_sessions: the scope ${scope} gets no browser: on the Mac its name and ${others.join(" and ")} differ only in case, so they would share one folder`);
            this.clashes.set(scope, caseClashText(scope, others));
          }
          // The box rule runs on the items that the name rule keeps.
          for (const [scope, { box, others }] of boxClashes(remote.filter((x) => !this.clashes.has(x.scope)), new Set(this.remote.map((x) => x.box)))) {
            this.log(`service: set_sessions: the scope ${scope} gets no browser: on the Mac its box ${box} and ${others.join(" and ")} differ only in case, so they would share one folder`);
            this.clashes.set(scope, boxClashText(scope, box, others));
          }
        }
        this.remoteRefused = new Map();
        const repo = this.repoProfiles(), dropRemote = repo && !this.keepRemote();
        if (dropRemote) for (const x of remote) { this.remoteRefused.set(x.scope, remoteRefusedText(x.scope)); this.log(`service: set_sessions: the remote item ${x.scope} gets no browser: the repo profiles run`); }
        const keptRemote = dropRemote ? [] : remote.filter((x) => !this.clashes.has(x.scope));
        // C12, the blanket scope: with repo profiles an item's "blanket": true reads as no such field.
        const keptSessions = (req.sessions as (Session & { blanket?: unknown })[]).filter((s) => !this.clashes.has(s.scope)).map((s) => {
          if (!repo || !Object.hasOwn(s, "blanket")) return s;
          const { blanket: _, ...rest } = s;
          return rest;
        });
        const kept = this.clashes.size === 0 && !repo ? req : { ...req, sessions: keptSessions, remote: keptRemote };
        const before = this.remote.map((x) => x.scope);
        // The roots of the sessions that ended refuse until now (board ab-4wh.11): this snapshot names the live ones.
        this.endedRoots = new Map();
        // The roots of no scope (board ab-4wh.12): the snapshot's context_roots (with the feature; the door checked their
        // shape), and the roots of each session that the Mac's rule above drops, which still refuse.
        const unnamed = [...(this.takesContextRoots && Array.isArray(req.context_roots) ? req.context_roots as Session["roots"] : []),
          ...(req.sessions as Session[]).filter((s) => this.clashes.has(s.scope)).flatMap((s) => s.roots)];
        this.noScope = unnamed.map((r) => ({ pid: r.pid, start: r.start }));
        this.sessions = (kept.sessions as Session[]).map((s) => ({ scope: s.scope, repo: s.repo, roots: s.roots.map((r) => ({ pid: r.pid, start: r.start })), cgroup: s.cgroup, lifetime_id: s.lifetime_id, mcp_token: s.mcp_token ?? null }));
        this.remote = ((kept.remote ?? []) as Remote[]).map((x) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: x.mcp_token ?? null, travel: isTravelKey(x.travel) ? x.travel : null }));
        this.sessionsRead = true;
        // A remote item that the snapshot drops ends its scope as session_ended ends a local one (stage 5 T2, Q7), before
        // the parts get the snapshot: the file of ended scopes first, then end_scope, and the next object leaves it out.
        const now = new Set(this.remote.map((x) => x.scope));
        // An end or a part that throws stops no other part (the review of ab-4wh.13, m3): the first error comes at the end.
        const errors = this.firstError("set_sessions");
        for (const scope of before) if (!now.has(scope)) errors.run(() => this.endScope(scope, "set_sessions"));
        errors.run(() => this.eachPart("set_sessions", (p) => p.setSessions?.(kept)));
        errors.end();
        return { data: {} };
      }
      case "session_ended":
        this.endScope(req.scope as string, "session_ended");
        return { data: {} };
      case "status": return { data: this.status() };
      case "endpoint":
        // A scope that the service does not have (no session of the last set_sessions, or it ended): no URL (C12).
        if (!this.sessions.some((s) => s.scope === req.scope) && !this.parts.some((p) => p.endpointScope?.(req.scope as string) === true)) return { error: ERR.noSession };
        return { data: { url: this.agentDoor.url(req.scope as string) } };
      default: {
        const part = this.partOf(req.op);
        return part ? part.ops[req.op](req, from) : { error: ERR.unsupported };
      }
    }
  }
}

export type ServiceOptions = {
  /** The agent door's address (--agent-door): in stage 1a a Unix socket path. */
  agentDoor: string;
  /** The path of control.sock (--control-door). */
  controlDoor: string;
  /** agentwatch's unit, whose MainPID rule 1 reads (--daemon-unit; default agentwatch.service). */
  daemonUnit?: string;
  /** The file of the daemon's expected command (--daemon-command). */
  daemonCommand: string;
  log: (line: string) => void;
  /** Tests only: the MainPID in place of the user's systemd. */
  mainPid?: () => Promise<number | null>;
  /**
   * Stage 1c's folders (--lists-folder and --state-folder; agentwatch's unit gives them, with no default): with them the
   * service has the lists, the scopes, the prompts and the sign-ins. `receiver`: the receiver port (stage 1b part 2
   * gives the native link's; with none, NO_RECEIVER).
   */
  lists?: { listsFolder: string; stateFolder: string; receiver?: ReceiverPort };
  /** The Chrome unit (stage 1b part 1): its folders, the owner rule's reader and the test seams. Without it, no Chrome. */
  unit?: UnitOptions;
  /**
   * The native link (stage 1b part 2), with the unit and the lists: the link socket's path (link.sock in the run folder),
   * and the test seams (the pidfd calls; the shim's Node and bin; no X pointer).
   */
  link?: { socket: string; pidfds?: Pidfds | { failed: string }; shim?: { node?: string; bin?: string }; xdotool?: string | null; agentPackage?: string; peer?: LinkPeerCheck };
  /**
   * The MCP path (stage 1d part 2b), with the lists (its state folder): the MCP port's socket (the fd of
   * agent-browser-mcp.socket, or --test's port on 127.0.0.1) and the test seams. Without it, no MCP port (C11: off by default).
   */
  mcp?: { listen: McpPartOptions["listen"] } & Partial<Omit<McpPartOptions, "listen" | "stateFolder" | "log" | "context">>;
  /**
   * The stored sign-ins (stage 1e part 1; C12, "The stored sign-ins"), with the lists (their state folder): the protections
   * of the service's memory (the command's non-dumpable start, or the Mac's protected start with its reader: protect.ts)
   * and the test seams. Without it, the eight ops get `unsupported` and the hello has no feature sign_ins.
   */
  signIns?: Omit<SignInStoreOptions, "stateFolder" | "log">;
  /**
   * Tests only: the card payments (C12, "The card payments"; board ab-sta.5), with the stored sign-ins and the tests' own
   * facts, preparation and act: the ops `card_seal` and `pay_approve`, the payment's events and the hello's feature
   * `card_pay`. main.ts never gives it.
   */
  cardPay?: CardPayOptions;
  /**
   * The card payment (C11, the card payment; C12, the card payments; board ab-sta.7): `--card-pay`, off by default
   * (agentwatch does not pass it). With the stored sign-ins it gives the feature `card_pay`, the real payment requests
   * (pay/request.ts) with the real preparation (pay/act.ts, with the one private window's lock) and act (pay/pay-act.ts)
   * once the native link, the lists and the Chrome unit run, and the MCP path's browser_pay and browser_pay_status.
   * `providerOrigins` and `providerApis`: tests only (the test merchant's provider: its frame origin and its API origin):
   * main.ts gives them only from `--test-provider-origin` and `--test-provider-api` in `--test` mode (*.localhost origins;
   * board ab-sta.8).
   */
  payAct?: { providerOrigins?: readonly string[]; providerApis?: readonly string[] };
  /**
   * The merge guard (board ab-v16.99; C11, the merge guard): its hosts are GitHub's; only `--test` adds a stand-in host
   * (`--test-merge-guard-host`, a *.localhost host), so a test page can never mark or unmark a real host.
   */
  mergeGuard?: { testHosts: readonly string[] };
  /**
   * Tests only (the MCP live check's PageFetch rows, test/live/mcp-live/fetch-service.ts): PageFetch's `admit`, the one
   * local test name that passes the address rule. No CLI flag sets it.
   */
  pageFetch?: Pick<PageFetchOptions, "admit">;
  /** The travel (the Mac profiles design, part 3): `feature` is a test's switch of the hello's feature `travel` (else TRAVEL_ON). */
  travel?: { feature?: boolean };
  /** `--test` only (board ab-v16.97.22). */
  logActWindow?: true;
  /** The input stage (C11, the build switch): the tests' option of the relay's model; else the build switch. */
  stage?: boolean;
  /**
   * The carrier's switch (stage 5 T4, board ab-v16.94.7.5; C11, the remote MCP path; C12, `--gateway-label` and
   * `--gateway-command`): the pid of the gateway's job at each accept (the Mac: launchctl's; `--test`: the harness's fake
   * gateway, `--test-gateway-pid`) and the file of the gateway's command. Without it (the default) the agent door has no
   * carrier and the hello has no `remote_scopes`. With the MCP path only.
   */
  gateway?: { mainPid: () => Promise<number | null>; commandFile: string };
  /** C13, `--triggered-jobs`. Tests only: the engine's seams and the Time Machine's. */
  triggeredJobs?: Partial<Pick<EngineOptions, "clock" | "sleep" | "browser" | "kinds" | "newJobId" | "autoStart" | "connected">> & { timeMachine?: TimeMachine | null };
  /**
   * The blanket profile (board ab-4wh.3; C12, the blanket profile): on Linux with the unit, the lists and the native link,
   * unless `off`. Tests only: the blanket Chrome's and the part's seams, and the address proxy's (board ab-4wh.6: the
   * blanket live check's resolver and its local stand-in of a public host; no CLI flag sets them).
   */
  blanket?: { off?: boolean; chrome?: Partial<Omit<BlanketChromeDeps, "paths">>; part?: Partial<Omit<BlanketPartOptions, "chrome" | "port" | "model" | "removeCopy">>; addressCheck?: (host: string) => Promise<string | null>; peerReader?: PeerReader; proxy?: Partial<Omit<AddressProxyOptions, "log" | "prefix">> };
  /** Tests only: the seams of the guard of the sent sign-ins' cookies (board ab-dbm; signin/cookie-guard.ts). */
  cookieGuard?: Pick<CookieGuardOptions, "delayMs" | "wall" | "count">;
  /**
   * The repo profiles (C12 and C11, the repo profiles): on Linux with the unit, the lists and the native link. Tests only:
   * `repoScopes` in place of the pinned receiver's feature (pins.ts), the seams of each profile's Chrome and address
   * proxy, the profile links' peer reader, the address rule, the period of the idle check, and the waits of a part's
   * resend, of a first use and of a job's scope.
   */
  profiles?: { repoScopes?: boolean; chrome?: Partial<Omit<ProfileChromeDeps, "key" | "paths">>; proxy?: Partial<Omit<AddressProxyOptions, "log" | "prefix">>; peerReader?: PeerReader;
    addressCheck?: (host: string) => Promise<string | null>; idleEveryMs?: number; scopesRetryMs?: number; firstUseWaitMs?: number; useWaitMs?: number; jobReadyMs?: number };
  leaseClock?: Clock;
  /** The service's own unit or launchd label (--service-unit), and the gateway's label (--gateway-label): C12's reserved rule by name. */
  serviceUnit?: string;
  gatewayLabel?: string;
  /**
   * C12, the stops on a Mac: launchd's ExitTimeOut of the service's job in seconds (--exit-timeout). With it the service's
   * own stop waits for each Mac Chrome's last write within that time (profiles/part.ts, exitWaitMs); Linux ignores it.
   */
  exitTimeoutS?: number;
  /**
   * C12, the programs: tests only. `query`: rule 1's query in place of the service manager's; `ownPids`: the pids of
   * --daemon-unit and --service-unit in place of their queries; `linux`: the reads of a process's command in place of /proc.
   */
  programs?: { query?: ProgramCheckDeps["query"]; ownPids?: ProgramCheckDeps["ownPids"]; linux?: ProgramCheckDeps["linux"] };
};
/** The Chrome unit of stage 1b part 1 (src/service/unit/): its folders, the reader of the service's own unit state, and the test seams. */
export type UnitOptions = {
  paths: UnitPaths;
  /** The owner rule's reader (systemd, or `--test`'s). */
  owner: UnitStateReader;
  tools?: ChromeTools;
  procs?: Procs;
  /** Tests and `--test`: the part's other options; `unit` adds to the unit's real displays, processes and programs. */
  part?: Partial<Omit<UnitPartOptions, "unit">> & { unit?: Partial<UnitDeps> };
};
/** `lost` resolves with the reason when the owner rule says that the service no longer owns: the service then stops. */
export type Service = { control: ControlDoor; agent: AgentDoor & { relay: Relay }; state: Stage1a; part: UnitPart | null; link: NativeLink | null; carrier: Carrier | null; mcp: McpPart | null; lost: Promise<string>; stop: () => Promise<void>; lease?: LeasePart;
  /** Null: no flag and no store folder. */
  jobs?: JobsPart | null;
  /** The travel's origin role, its key and carrier (C12, the travel): null while the feature is off or the repo profiles cannot run. */
  travel?: { origin: OriginTravels | null; part: TravelPart; key: TravelKey; carrier: TravelCarrier; signIns: TravelSignInBook };
  /** The blanket profile (board ab-4wh.3): its part, Chrome and link, or null. */
  blanket?: { part: BlanketPart; chrome: BlanketChrome; link: NativeLink; carrier: Carrier } | null;
  /** The guard of the sent sign-ins' cookies (board ab-dbm), or null. */
  cookies?: CookieGuard | null;
  profiles?: { registry: Profiles; part: RepoProfilesPart; kit: (key: string) => { chrome: ProfileChrome | MacProfileChrome; link: ProfileLink; paths: ProfilePaths } | null; seeds: ProfileSeeds;
    /** The guard of a profile's sent sign-ins (C12, a profile's `cookie_loss`), made at its first use. */
    guard: (key: string) => CookieGuard | null } | null };

/** The service does not own the Chrome unit at its start (the design, section 13.2): it exits, and the daemon owns. */
export class NotOwnerAtStart extends Error {}

/**
 * Start the service: the peer check's self-test (the relay's, next to the agent door), the control door with its
 * admission, then the agent door with the same peer reader. A self-test that fails makes both doors fail closed.
 */
export async function startService(o: ServiceOptions): Promise<Service> {
  const t = await agentDoorPeerCheck(o.agentDoor);
  o.log("failed" in t ? `service: the peer check cannot run: ${t.failed}` : `service: the peer check runs (${t.reader.form})`);
  const gate = "failed" in t ? new PeerGate({ failed: t.failed }) : new PeerGate({ reader: t.reader });
  const pidfd = await loadPidfdOpen();
  // The Mac (board ab-v16.94.6): libSystem's reads of processes and sockets (mac.ts), for the unit, the control door's
  // admission, the link's peer check and the MCP port's reader. A load that fails leaves each of them failed closed.
  const darwin = process.platform === "darwin";
  const macLib = darwin ? await loadMacLib() : null;
  const macProcs = macLib && !("failed" in macLib) ? new MacProcs(macLib) : null;
  if (macLib && "failed" in macLib) o.log(`service: the Mac's process reads cannot run: ${macLib.failed}`);
  let agent: (AgentDoor & { relay: Relay }) | null = null;
  /** C13: the jobs whose connection to the model is open, a use of the browser. */
  let jobUses = 0;
  /** C12, the cap: a job that starts or runs is a use of the profile jobs. Set once the jobs part exists, after the registry. */
  let jobsBusy = (): boolean => false;
  let clipboard: XClipboard | null = null;
  // The Chrome unit (stage 1b part 1) and its owner rule: built now, begun only after the owner rule said yes.
  const owner = o.unit ? new Owner(o.unit.owner, o.log) : null;
  let state!: Stage1a;
  const procs = o.unit?.procs ?? macProcs ?? new Procs();
  // The native link, the carrier and the X pointer (stage 1b part 2): with the unit and the lists only.
  const L = o.unit && o.lists && o.link ? o.link : null;
  let part: UnitPart | null = null;
  let stage1c: Stage1c | null = null;
  // The X pointer of C10's daemon ops: the unit's own Xvfb only, while the unit runs (none on the Mac).
  const world = L && !darwin ? xWorld({
    display: () => { const d = part?.unit.xDisplay(); return d && d.size ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; },
    xdotool: L.xdotool !== undefined ? L.xdotool : which("xdotool"),
  }) : null;
  const ops = world ? new PointerOps(world) : null;
  const carrier = L ? new Carrier({
    send: (p) => link!.sendBridge(p), log: o.log, blocked: (b) => port!.blocked(b),
    pointer: ops && world ? { answer: (r) => ops.answer(r), pending: (id) => ops.pending(id), busy: () => ops.working(), kill: (k) => world.kill(k) } : undefined,
  }) : null;
  const link: NativeLink | null = L && o.unit ? new NativeLink({
    path: L.socket, log: o.log, carrier: carrier!,
    peer: L.peer ?? linkPeerCheck({ reader: "failed" in t ? { failed: t.failed } : t.reader, chrome: () => part?.unit.chromeId() ?? null, profile: o.unit.paths.profile, cmdline: (pid) => procs.cmdline(pid) }),
  }) : null;
  const port: LinkReceiverPort | null = link ? new LinkReceiverPort(link, carrier) : null;
  // C12, the session cookies across a stop: the shared profile's write.
  const sharedKeep = link && port && o.unit && o.lists ? new SharedKeep({
    io: {
      ...sessionCookieCalls(() => null, () => ({ features: () => link.features(), request: (op, body, ms) => link.request(op, body, ms) }), undefined, (l) => o.log(`shared profile: ${l}`)),
      ...(darwin ? { readMs: PROFILE_SESSION_READ_MS_MAC, setMs: PROFILE_SESSION_SET_MS_MAC, shutdownMs: DISK_KEEP_SHUTDOWN_MS_MAC } : {}),
    },
    chrome: () => keptChrome(part, owner?.owns === true),
    up: () => port.isUp(),
    boxCookie: () => stage1c?.boxOwn() ?? null,
    log: o.log,
  }) : null;
  // The guard of the sent sign-ins' cookies (board ab-dbm; C12, `cookie_loss`): with the Chrome unit, the native link and
  // the lists. It reads this service's own agent profile only (the unit's profile path), never the blanket profile.
  const cookieGuard = link && o.unit && o.lists ? new CookieGuard({ stateFolder: o.unit.paths.state, profile: o.unit.paths.profile, log: o.log, busy: () => link.importing(), ...o.cookieGuard }) : null;
  // The blanket profile (board ab-4wh.3; C12, the blanket profile): a second Chrome on its own empty folder, its own link
  // (link-blanket.sock) whose peer check admits only the blanket Chrome's shim, its own carrier (with no X pointer: the
  // input goes through CDP, so no X event of the blanket scope can reach a window of the main Chrome) and its own port.
  // Linux, and the Mac (board ab-4wh.16) with its process reads: there the blanket Chrome starts through `open -n -g`, its
  // folder starts with a copy of the blanket template's two preference files (blanket/template.ts), and the address
  // proxy's peer check reads the blanket Chrome's own sockets (mac.ts, macTreeTcpReader).
  const B = L && o.unit && ((!darwin && process.platform === "linux") || (darwin && macProcs !== null)) && !o.blanket?.off ? blanketPaths(o.unit.paths.state, L.socket) : null;
  // The Mac's one give-back watcher for every agent Chrome (the Mac profiles design, 5.3; C12, the Mac).
  const giveBack = darwin && o.unit ? new GiveBackSet({ state: o.unit.paths.state, log: o.log }) : null;
  let blanketPart: BlanketPart | null = null;
  let blanketHeld: (() => { pid: number; start: number | null } | null) | null = null;
  // The Mac's blanket template: its set-up Chrome starts as the blanket Chrome does, with a closed address proxy.
  const macOpen = () => { const m = part?.unit.macStarter(); if (!m) throw new Error("the agent browser is not on the Mac"); return m; };
  // C12: one folder for every Chrome that loads it (the blanket, the set-up and each repo profile's), so a new pin waits
  // while any of them runs.
  const packageFolder = B && darwin ? new SharedPackageFolder({
    write: () => { const p = macOpen().blanketPackage?.(); if (!p) throw new Error("the agent browser is not on the Mac"); return p; },
    differs: () => agentPackageDiffers(join(o.unit!.paths.state, BLANKET_PACKAGE_FOLDER), L?.agentPackage),
    log: o.log,
  }) : null;
  const blanketTemplate = B && darwin && packageFolder ? new BlanketTemplate({
    state: o.unit!.paths.state, procs, log: o.log, kill: signalGroup(procs),
    launch: (profile, extra) => part?.unit.macBlanketLaunch(profile, extra) ?? null,
    open: (bundle, args, how) => macOpen().open(bundle, args, how),
    pkg: packageFolder,
    proxy: new AddressProxy({ log: o.log, prefix: "blanket", closed: true }),
  }) : null;
  const blanketChrome: BlanketChrome | null = B ? new BlanketChrome({
    paths: B, procs, log: o.log,
    launch: (extra) => part?.unit.blanketLaunch(B.profile, B.home, extra) ?? null,
    // The address proxy (board ab-4wh.6): the blanket Chrome reaches the network only through it.
    proxy: new AddressProxy({ log: o.log, prefix: "blanket", ...(darwin && macProcs ? { tcp: macTreeTcpReader(macProcs, () => blanketHeld?.() ?? null), system: "mac" as const } : {}), ...o.blanket?.proxy }),
    hostFiles: () => { writeHostFiles({ state: o.unit!.paths.state, profile: B.profile, socket: B.socket, wrapper: B.wrapper, ...L!.shim }); },
    // Board ab-4wh.8: after each stop of the blanket Chrome, the unit's Xvfb stops when no Chrome runs on it (Linux), the
    // owner rule first (the review's M1).
    ...(!darwin ? { release: () => part?.releaseXvfb() ?? Promise.resolve(false) } : {}),
    closeLink: () => blanketLink,
    ...(blanketTemplate && packageFolder ? {
      mac: {
        launch: (profile: string, extra: readonly string[]) => part?.unit.macBlanketLaunch(profile, extra) ?? null,
        open: (bundle: string, args: string[]) => macOpen().open(bundle, args),
        guard: (bundle: string) => macOpen().guard(bundle),
        template: blanketTemplate,
        pkg: packageFolder,
        ...(giveBack ? { watcher: giveBack.member("blanket", (): string | null => blanketChrome?.macApp()?.bundle ?? null) } : {}),
      },
    } : {}),
    ...o.blanket?.chrome,
  }) : null;
  blanketHeld = () => blanketChrome?.chromeId() ?? null;
  const blanketCarrier = B ? new Carrier({ send: (p) => blanketLink!.sendBridge(p), log: (l) => o.log(`blanket: ${l}`) }) : null;
  const blanketLink: NativeLink | null = B && blanketChrome && blanketCarrier ? new NativeLink({
    path: B.socket, log: (l) => o.log(`blanket: ${l}`), carrier: blanketCarrier,
    // The blanket link's own check, always: the blanket Chrome's pid, start time and profile (never the main link's seam).
    // `peerReader`: tests only, a reader of a fake world in place of the relay's.
    peer: linkPeerCheck({ reader: o.blanket?.peerReader ?? ("failed" in t ? { failed: t.failed } : t.reader), chrome: () => blanketChrome.chromeId(), profile: B.profile, cmdline: (pid) => procs.cmdline(pid) }),
  }) : null;
  const blanketPort: LinkReceiverPort | null = blanketLink ? new LinkReceiverPort(blanketLink, blanketCarrier) : null;
  const pidfds = L ? (L.pidfds ?? await loadPidfds()) : null;
  // PageFetch's condition (below): the hello's pagefetch_starts (C12) follows it from the control door's first hello,
  // which comes before PageFetch exists.
  const fetchOn = port !== null && process.platform === "linux";
  part = o.unit && owner ? new UnitPart({
    paths: o.unit.paths, procs, owner, log: o.log, pageFetch: fetchOn,
    tools: o.unit.tools ?? new GoogleChromeTools({ tools: o.unit.paths.tools, log: o.log }),
    endpoint: () => endpointState(gate), sessionsComplete: () => state.sessionsComplete,
    activity: moveActivity({
      agentClients: () => agent?.clients() ?? 0,
      tools: {
        running: () => (mcp?.activity().calls ?? 0) > 0 || jobUses > 0 || jobsBusy(),
        quietFor: () => Math.min(agent?.traffic().quietFor ?? Infinity, link?.sinceSend() ?? Infinity, mcp?.activity().quietFor ?? Infinity),
      },
      ...(link && carrier ? { link: { inFlight: () => carrier.inFlight(), idleFor: () => carrier.idleFor(), importing: () => link.importing(), sinceSend: () => link.sinceSend() } } : {}),
    }),
    // The use signal of the main Chrome's start and stop by use (board ab-v16.94.11): only an agent's real activity. An
    // agent's open client connection of the agent door, a client message of such a connection that the model handles, a
    // send that runs, an MCP tool call that runs; and the time since the last of these. The MCP's own connection counts
    // neither by being open nor by its messages, and an open MCP session only by its tool calls; nothing of the service's
    // own (the model's bridge calls, the lists' pushes, a tab's events) counts. Only the main model's connections and the
    // tool calls of the scopes that use the main Chrome count (board ab-4wh.24): the blanket scope's connections, messages
    // and tool calls never keep the main Chrome up.
    use: {
      now: () => {
        const n: string[] = [];
        const t = agent?.traffic();
        if (t && t.agents > 0) n.push("client");
        if (t && t.busy > 0) n.push("request");
        if (link?.importing()) n.push("send");
        if (mcp && mcp.activity().calls > 0) n.push("mcp");
        if (jobUses > 0) n.push("job");
        return n;
      },
      quietFor: () => Math.min(agent?.traffic().quietFor ?? Infinity, link?.sinceSend() ?? Infinity, mcp?.activity().quietFor ?? Infinity),
    },
    ...(link ? {
      link: { ready: () => link.ready(), confirmed: () => stage1c?.listsConfirmed() ?? false, busy: () => link.busy(), scopesReady: () => link.scopesReady(), hellos: () => link.hellos(), version: () => link.version() },
      extensionVersion: () => link.version() ?? part?.unit.stagedPackage() ?? null,
      onReady: () => {
        const c = part?.unit.chromeId();
        if (c && pidfds) endOldHosts({ procs, chrome: c, receiverId: RECEIVER_ID, own: shimArgv(L!.shim), pidfds, log: o.log });
        // Board ab-dbm: each ready of the agent Chrome makes a count of the sent sign-ins' cookies due.
        cookieGuard?.started();
      },
      // The blanket Chrome runs on the unit's Xvfb (board ab-4wh.3): on Linux each stop of the unit but its stop by use
      // stops it too; the stop by use keeps Xvfb while the blanket Chrome runs (board ab-4wh.8). On the Mac it needs no
      // Xvfb: only the daemon's stop and enabled false stop it with the agent Chrome (board ab-4wh.16).
      beforeStop: (why) => { world?.kill("unitStop"); if (why === "stop" || why === "off" || (!darwin && why !== "idle")) blanketPart?.stopFor(why); },
      linkDown: () => link.dropConnection(),
      ...(sharedKeep ? { keep: sharedKeep } : {}),
    } : {}),
    // The Mac: the agent Chrome in the give-back watcher's set, and the agent's and the operator's Chrome versions.
    ...(darwin && giveBack ? {
      windowOpen: () => agent?.relay.model.hasNormalWindow() ?? Promise.resolve(true),
      mac: {
        watcher: giveBack.member("agent", () => part?.unit.macApp()?.bundle ?? null),
        versions: (app, pid) => chromeVersions(procs, app, pid, o.unit!.paths.profile, o.unit!.paths.state),
        disk: (app) => appVersion(app.bundle),
      },
    } : {}),
    ...o.unit.part,
    unit: {
      displayFs: realDisplayFs(() => procs.netUnix()), which: (n) => which(n),
      // Board ab-4wh.8: the blanket Chrome uses the unit's Xvfb while it runs or starts (Linux).
      xvfbUser: () => blanketPart?.usesXvfb() ?? false,
      closeLink: () => link,
      ...(L && !darwin ? { hostFiles: () => { writeHostFiles({ state: o.unit!.paths.state, profile: o.unit!.paths.profile, socket: L.socket, ...L.shim }); } } : {}),
      // The Mac: the operator's Google Chrome.app through `open -n -g`, with no staged CRX: the unit writes the agent
      // package's folder in the state folder, and the operator loads it unpacked once (board ab-v16.94.19).
      ...(darwin ? { mac: macStart({ state: o.unit.paths.state, crx: L?.agentPackage }) }
        : L ? { prepare: { run: (copy) => prepareAgentPackage(copy, o.unit!.paths.tools, o.unit!.paths.chromes, L.agentPackage), lastFile: (copy) => pinnedLastFile(copy, o.unit!.paths.tools) } } : {}),
      ...o.unit.part?.unit,
    },
  }) : null;
  // The start at a use (board ab-v16.94.11): only a scope of a live session, and only while agent control is on.
  const model = () => (agent as (AgentDoor & { relay?: { model: { notReady(): string | null; sitesOf(scope: string): number | null; named(scope: string): boolean } } }) | null)?.relay?.model ?? null;
  // A request waits until the model is ready and its line names the scope: a launch after the service's start, or a
  // name that ended while Chrome was off, is named only after a push and its confirm (C4's restart gate and rule 2).
  const modelReady = (scope: string) => () => { const m = model(); return m !== null && m.notReady() === null && m.named(scope); };
  /**
   * C11 and C12, the travel: a remote scope of a box that serves travels runs only in its travel's Chrome. With no travel it
   * has no model, in either way: the main, a repo profile's and the blanket model are never its own.
   */
  const travelRouted = (scope: string): boolean => travelScope(scope, serving !== null);
  /** The scope's use: null when its travel is live and its Chrome runs, else the 503's text with its Retry-After. */
  const travelWake = async (scope: string, waiting: <T>(run: () => Promise<T>) => Promise<T>): Promise<HeldAnswer | null> => {
    const box = scope.slice(0, scope.indexOf("/"));
    const a = await waiting(() => serving!.ask(scope, box));
    return a === null ? null : { text: a.text, retryAfter: a.retryAfter };
  };
  const mayWake = (scope: string) => !!part && state.liveScope(scope) && state.config?.control !== false;
  const peerReader = "failed" in t ? null : t.reader;
  // The checks that the service makes while Chrome is down, before a start at a use (C11's steps 5 to 7 from its own
  // snapshot, in their order): a scope that no confirm can name (a scope that two live sessions share), the session check
  // with the roots of the scope's sessions in set_sessions (the MCP's own pid only with a live ticket of the scope; the
  // roots of a session that ended since refuse, as at the relay's gate: board ab-4wh.11), a scope with no list. Their
  // answer comes at once, with no wait. A live session's scope that the next object leaves out only for the restart gate
  // or for rule 2 passes step 5: only a push and its confirm, which need Chrome, name it.
  const doorRefusal = (scope: string, peer: Peer | null, ticket: string | null): [number, string] | null => {
    const v = stage1c?.useView(scope);
    if (!v || !v.nameable) return [503, NOT_READY.noList];
    if (peer === null || peerReader === null) return [403, PEER_UNREAD];
    if (mcp && peer.pid === process.pid) {
      if (ticket === null || !mcp.tickets.alive(ticket, scope)) return [403, sessionRefusal(peer.pid)];
    } else if (RootState.read(peerReader, state.roots(), state.contextRoots()).check(peerReader, scope, peer) === null) return [403, sessionRefusal(peer.pid)];
    if (v.list === null) return [503, NOT_READY.noList];
    return v.sites === 0 && part?.wouldStart() ? [503, NO_SITES] : null;
  };
  // C12, the start needs a site.
  const siteless = (scope: string) => { const v = stage1c?.useView(scope); return !v || v.list === null || v.sites === 0; };
  // The blanket scope's checks while its Chrome is down (board ab-4wh.3): the session check as for any scope, and no list
  // check (its list is "*", on the blanket link only); then its start at a use.
  // The session check reads the roots of EVERY session of the last set_sessions (board ab-4wh.7, N1), with C11's rules
  // that compare the scopes: a process of a nested session (its root under the blanket root) meets that session's root
  // first, and a root that two scopes name counts for neither; the roots of a session that ended since refuse (board
  // ab-4wh.11). This check runs at a wake only (before a start at a use); every other upgrade meets the relay's gate,
  // which holds the same roots of every session at all times (boards ab-4wh.9 and ab-4wh.10: the agent door's
  // `sessions`, below). The blanket scope's own roots are its blanket item's: a launch name that two live sessions have
  // gets no blanket Chrome (blanket/part.ts, I1), so `state.roots()` gives the holder one item's roots.
  const blanketDoorRefusal = (scope: string, peer: Peer | null, ticket: string | null): [number, string] | null => {
    if (peer === null || peerReader === null) return [403, PEER_UNREAD];
    if (mcp && peer.pid === process.pid) {
      if (ticket === null || !mcp.tickets.alive(ticket, scope)) return [403, sessionRefusal(peer.pid)];
    } else if (RootState.read(peerReader, state.roots(), state.contextRoots()).check(peerReader, scope, peer) === null) return [403, sessionRefusal(peer.pid)];
    return null;
  };
  const scopeWaits = new ScopeWaits((scope) => state.liveScope(scope));
  // C12, the starts that a gate holds: before any wake, so that its 503 is no use and no failed start.
  const heldStart = (starts: () => boolean): HeldAnswer | null => {
    const h = part?.startsHeld ?? null;
    return h !== null && starts() ? heldAnswer(h, Date.now()) : null;
  };
  const blanketStarts = () => !blanketPart!.usesXvfb();
  // C11: the gate's 503 comes before the cap's, as in the registry.
  const profileStarts = (key: string) => () => {
    const registry = profiles;
    if (!registry || registry.boxCauseNow() !== null) return false;
    const p = registry.has(key);
    return p === null || (!p.counts() && p.held() === null);
  };
  const doorWake = async (scope: string, peer: Peer | null, ticket: string | null): Promise<[number, string] | [503, string, number] | null> => {
    // C11, a program's scope: its check ran at the accept, in place of the session check; then the cap and the start.
    if (programsPart && progScope(scope)) return programWake(scope);
    if (!mayWake(scope)) return null;
    const own = !!mcp && peer?.pid === process.pid;
    const waiting = <T>(run: () => Promise<T>): Promise<T> => (own ? run() : scopeWaits.wait(scope, "cdp", run));
    if (travelRouted(scope)) return travelWake(scope, waiting).then((a) => (a === null ? null : [503, a.text, a.retryAfter]));
    if (repoScope(scope)) return profileDoorWake(scope, peer, ticket, waiting);
    const blanket = isBlanket(scope);
    const refused = blanket ? blanketDoorRefusal(scope, peer, ticket) : doorRefusal(scope, peer, ticket);
    if (refused) return refused;
    // C11, the start at a use: step 8.
    const held = leaseRefusal(lease, scope);
    if (held) return [503, held.body, held.retryAfter];
    const gated = heldStart(blanket ? blanketStarts : () => part!.startsAtUse());
    if (gated) return [503, gated.text, gated.retryAfter];
    const why = await waiting(() => (blanket ? blanketPart!.wake(scope, unitForBlanket) : part!.wake(modelReady(scope), { use: true, ...(siteless(scope) ? { noStart: NO_SITES } : {}) })));
    return why === null ? null : typeof why === "string" ? [503, why] : [503, why.text, why.retryAfter];
  };
  // C11, the routing and the readiness: with repo profiles a scope's list is "*", so its start has no list check.
  const profileDoorWake = async (scope: string, peer: Peer | null, ticket: string | null, waiting: <T>(run: () => Promise<T>) => Promise<T>): Promise<[number, string] | [503, string, number] | null> => {
    const key = profileOf(scope);
    if (key === null || !profiles) return [503, unread(scope) ? UNREAD_TEXT : NOT_READY.noList];
    const refused = blanketDoorRefusal(scope, peer, ticket);
    if (refused) return refused;
    const held = leaseRefusal(lease, scope);
    if (held) return [503, held.body, held.retryAfter];
    // C11, the away 503 at the origin: no use, no start.
    const away = origin?.awayText(key) ?? null;
    if (away !== null) return [503, away, AWAY_RETRY_AFTER_S];
    if (state.config?.enabled !== true) return null;
    const gated = heldStart(profileStarts(key));
    if (gated) return [503, gated.text, gated.retryAfter];
    const registry = profiles;
    const why = await waiting(() => registry.wake(key, { agent: true }));
    return why === null ? null : typeof why !== "string" ? [503, why.text, why.retryAfter] : why === CAP_TEXT ? [503, why, CAP_RETRY_AFTER_S] : [503, why];
  };
  // C12, the order: the start at a use of a program's scope that passed its check and its own 503s.
  const programWake = async (scope: string): Promise<[number, string] | [503, string, number] | null> => {
    if (!part || state.config?.control === false) return null;
    const key = profileOf(scope), registry = profiles;
    if (key === null || !registry) return [503, NOT_READY.noList];
    if (state.config?.enabled !== true) return null;
    const gated = heldStart(profileStarts(key));
    if (gated) return [503, gated.text, gated.retryAfter];
    const why = await registry.wake(key, { agent: true });
    return why === null ? null : typeof why !== "string" ? [503, why.text, why.retryAfter] : why === CAP_TEXT ? [503, why, CAP_RETRY_AFTER_S] : [503, why];
  };
  // The MCP path's step 8 while Chrome is down (its steps 1 to 7 made the walk and the token check): a scope that no
  // confirm can name gets the no-list 503 at once; else a request that needs no browser passes with no start, and only a
  // tool call starts Chrome and waits (review-120b O1). A scope with no list, or with a list that has no site: C12, the
  // start needs a site.
  const mcpRefusal = (scope: string): string | null => {
    if (!mayWake(scope) || isBlanket(scope)) return null;
    // C11, the travel: the shared way takes no travel; with repo profiles a tool call starts or joins one (mcpWake).
    if (travelRouted(scope)) return repoOn() ? null : SERVING_TEXT.sharedMode;
    if (repoScope(scope)) return profileOf(scope) !== null ? null : unread(scope) ? UNREAD_TEXT : NOT_READY.noList;
    const v = stage1c?.useView(scope);
    return !v || !v.nameable ? NOT_READY.noList : null;
  };
  const mcpWake = async (scope: string, tool: string): Promise<string | HeldAnswer | null> => {
    if (!mayWake(scope)) return null;
    if (travelRouted(scope)) return travelWake(scope, (run) => scopeWaits.wait(scope, "calls", run));
    if (isBlanket(scope)) return heldStart(blanketStarts) ?? scopeWaits.wait(scope, "calls", () => blanketPart!.wake(scope, unitForBlanket));
    if (repoScope(scope)) {
      const key = profileOf(scope), registry = profiles;
      if (key === null || !registry) return unread(scope) ? UNREAD_TEXT : NOT_READY.noList;
      if (state.config?.enabled !== true) return null;
      const away = origin?.awayText(key) ?? null;
      if (away !== null) return { text: away, retryAfter: AWAY_RETRY_AFTER_S };
      return heldStart(profileStarts(key)) ?? (await scopeWaits.wait(scope, "calls", () => registry.wake(key, { agent: true }))) ?? boxRefusal();
    }
    const refused = mcpRefusal(scope);
    if (refused !== null) return refused;
    const main = () => part!.startsAtUse();
    if (!siteless(scope) || (tool === PAGE_FETCH && SCOPE.test(scope))) return heldStart(main) ?? scopeWaits.wait(scope, "calls", () => part!.wake(modelReady(scope), { use: true }));
    return part!.wouldStart() ? NO_SITES : heldStart(main) ?? scopeWaits.wait(scope, "calls", () => part!.wake(modelReady(scope), { use: true, noStart: NO_SITES }));
  };
  // C11, the away 503 at the origin: `browser_pay_status` reads only the origin's keep and needs no browser, so it passes the 503.
  const awayStatus = (scope: string, tool: string): boolean => {
    if (tool !== "browser_pay_status" || !signIns?.pay || !repoScope(scope)) return false;
    const key = profileOf(scope);
    return key !== null && (origin?.awayText(key) ?? null) !== null;
  };
  // A send in the hold-off after a fail-closed stop gets that moment's answer at once (its extension is not connected),
  // not a wait for a receiver that cannot come (review-120b's note).
  // At its limit while a start of Chrome still runs, a send gets the `starting` text, never the first Chrome's receiver
  // (board ab-v16.81).
  // A send whose wait for the receiver ends with none names a receiver that Chrome turned off in the agent profile (board
  // ab-v16.116): the unit part reads the profile.
  // C12, the repo profiles: while they run no scope has the blanket Chrome, and the main link's object names no local scope.
  let repoPart: RepoProfilesPart | null = null;
  /** The box's own names: the list "*" of a repo profile leaves them out (C12, the access). */
  let profileNames: readonly string[] = [];
  const repoOn = () => repoPart?.on() ?? false;
  if (o.lists) stage1c = new Stage1c({ ...o.lists, ...(port ? { receiver: port } : {}), log: o.log, ...(part && port ? { wake: () => (part!.failClosedHold() ? Promise.resolve(NOT_CONNECTED_TEXT) : part!.wake(() => port.isUp(), { send: true })) } : {}),
    ...(part ? { receiverOff: () => part!.receiverOffText() } : {}), blanketScope: () => (repoOn() ? null : blanketPart?.holder() ?? null), repoMode: repoOn, noRemote: () => serving !== null,
    ...(cookieGuard ? { imported: (domain: string, set: number) => cookieGuard.imported(domain, set) } : {}), ...(sharedKeep ? { keep: sharedKeep } : {}),
    listsChanged: () => repoPart?.listsChanged() });
  const blanketModel = () => (agent as (AgentDoor & { relay: Relay }) | null)?.relay.blanketModel ?? null;
  if (blanketChrome && blanketPort && stage1c) {
    const lists = stage1c;
    // The box's own names, read once: the "*" scope may not open them (C4's `exclude`).
    const names = boxNames();
    blanketPart = new BlanketPart({ chrome: blanketChrome, port: blanketPort, model: blanketModel, removeCopy: (scope) => lists.removeCopy(scope), log: o.log, exclude: () => names,
      // C12, the use (board ab-4wh.28): an MCP's own ticket connection is no use here either; its Playwright sends commands
      // of its own.
      ...(part ? { idle: { ms: () => part!.idleStopMs, use: () => {
        const u = (agent as (AgentDoor & { relay: Relay }) | null)?.relay.blanketTraffic(), m = mcp?.activity("blanket");
        return { inUse: (!!u && (u.agents > 0 || u.busy > 0)) || (m?.calls ?? 0) > 0, quietFor: Math.min(u?.quietFor ?? Infinity, m?.quietFor ?? Infinity) };
      } } } : {}),
      endMcp: (scope) => mcp?.endScopeSessions(scope),
      // The Mac (board ab-4wh.16): the template's op, feature, status key and sentences, and the version stop.
      ...(blanketTemplate ? { template: blanketTemplate, newerVersion: () => blanketNewer(blanketChrome, B!.profile), repoMode: repoOn, packageWaits: () => packageFolder?.waiting() ?? null } : {}),
      ...o.blanket?.part });
  }
  /** The blanket scope of a use (board ab-4wh.3): the scope that has the blanket Chrome now. */
  const isBlanket = (scope: string) => !repoOn() && blanketPart !== null && blanketPart.holder() === scope;
  // The unit's start for a use of the blanket scope: the blanket Chrome needs the unit's Xvfb, which starts alone when it
  // does not run, with no main Chrome (board ab-4wh.8). The Mac has no Xvfb: the blanket Chrome starts alone (board
  // ab-4wh.16).
  const unitForBlanket = darwin ? () => Promise.resolve(null) : () => part!.wakeForBlanket();
  // The Mac: why the blanket Chrome should stop for a newer version, by the agent Chrome's rule (mac-chrome.ts).
  const blanketNewer = (chrome: BlanketChrome, profile: string): string | null => {
    const app = chrome.macApp(), id = chrome.chromeId();
    return app && id ? blanketVersionStop(procs, app, id.pid, profile, o.unit!.paths.state) : null;
  };
  // C12 and C11, the repo profiles (Linux, and the Mac with its process reads and the agent template): they run only while
  // the last config has a cap (wiring.ts).
  let profiles: Profiles | null = null;
  // C12, the lease at the origin: a repo profile that travels is away (travel/origin.ts).
  const travelOn = o.travel?.feature ?? TRAVEL_ON;
  const travelKey = new TravelKey(), travelCarrier = new TravelCarrier({ log: o.log });
  let origin: OriginTravels | null = null;
  // C12, the travel: the serving box (the Mac with repo profiles) runs a remote scope in a travel's Chrome only.
  let serving: ServingTravels | null = null;
  const travelSignIns = new TravelSignInBook({ protects: () => o.signIns?.protections() === null });
  // C11, the card payment through the travel: the serving Mac's payments of a travelled scope (with --card-pay).
  let travelPay: TravelPay | null = null;
  // The serving Mac's card source over the carrier (pay_ask, pay_card, pay_done), and the origin's side of a travelled payment.
  let macCards: CarrierCards | null = null;
  let originPay: OriginPay | null = null;
  let keepAwake: KeepAwake | null = null;
  let profileSeeds: ProfileSeeds | null = null;
  let jobsSessions: SessionFiles | null = null;
  const profileKits = new Map<string, { chrome: ProfileChrome | MacProfileChrome; link: ProfileLink; paths: ProfilePaths }>();
  const closeSessions = () => { for (const k of profileKits.values()) k.chrome.close(); jobsSessions?.close(); };
  const profileGuards = new Map<string, CookieGuard>();
  const profileOrigins = new Map<string, ProfileOrigins>();
  let guardOf: (key: string) => CookieGuard | null = () => null;
  const relayNow = () => (agent as (AgentDoor & { relay: Relay }) | null)?.relay ?? null;
  const macRepo = darwin && macProcs && blanketTemplate && packageFolder && giveBack ? { macProcs, template: blanketTemplate, pkg: packageFolder, giveBack } : null;
  // C12, the programs: the part exists only beside repo_profiles (the hello's feature); null with no repo profiles.
  let programsPart: ProgramsPart | null = null;
  const repoFeature = o.profiles?.repoScopes ?? AGENT_REPO_SCOPES;
  if (L && o.unit && part && stage1c && (process.platform === "linux" || macRepo)) {
    const unitPart = part, lists = stage1c, state0 = o.unit.paths.state;
    const jobsFiles = jobsSessions = sessionFiles({ key: JOBS, paths: profilePaths(state0, JOBS, L.socket), procs, log: o.log });
    const names = boxNames();
    profileNames = names;
    const reader: PeerReader | { failed: string } = o.profiles?.peerReader ?? ("failed" in t ? { failed: t.failed } : t.reader);
    const sharedFolder = o.unit.paths.profile, mainPort = port;
    const seeds = profileSeeds = new ProfileSeeds({
      dir: (key) => profilePaths(state0, key, L.socket).dir, log: o.log,
      result: (key, r) => { profiles?.has(key)?.setSeed(r); },
      source: {
        exists: () => existsSync(sharedFolder),
        read: (signal, deadline) => readShared({
          running: () => unitPart.unit.running(),
          start: () => unitPart.startForCopy(),
          stop: () => unitPart.stopAfterCopy(),
          ready: () => mainPort !== null && mainPort.isUp() && mainPort.features().has(FETCH_FEATURE),
          call: (op, args, co) => { const m = relayNow()?.model; if (!m) throw new Error("the relay has no model"); return m.actPort().call(op, args, co); },
          hide: (tab) => { relayNow()?.model.actPort().hide(tab); },
          fetchEnd: (ms) => (mainPort ? mainPort.fetchEnd({}, ms) : Promise.reject(new Error("no link"))),
          minimized: darwin,
          sleep: (ms) => new Promise((r) => { const tm = setTimeout(r, ms); tm.unref?.(); }),
          clock: () => performance.now(),
        }, signal, deadline),
      },
    });
    // The own-tab session of a repo profile's Chrome (its model's act port and its link's fetch_end), or null.
    const ownTab = (key: string): OwnTabChrome | null => {
      const k = profileKits.get(key), m = relayNow()?.profileModel(key) ?? null;
      if (!k || !m) return null;
      const ap = m.actPort();
      return { call: (op, args, co) => ap.call(op, args, co), hide: (tab) => ap.hide(tab), fetchEnd: (w) => k.link.port.fetchEnd({}, w), minimized: darwin };
    };
    const cookieCalls = (key: string) => sessionCookieCalls(() => ownTab(key), () => {
      const k = profileKits.get(key);
      return k ? { features: () => k.link.port.features(), request: (op, body, ms) => k.link.link.request(op, body, ms) } : null;
    }, undefined, (line) => o.log(`profile ${key}: ${line}`));
    const seedTarget = (key: string): SeedTarget => ({
      import: async (payload, ms) => {
        const k = profileKits.get(key);
        if (!k) throw new Error("the profile has no link");
        const checked = lists.checkSend(payload);
        if ("error" in checked) throw new Error(checked.error);
        const r = await lists.importTo(k.link.port, checked, ms);
        if ("error" in r) throw new Error(r.error);
        return { cookies_set: Number.isSafeInteger(r.counts.cookies_set) ? r.counts.cookies_set as number : 0 };
      },
      clear: async (ms) => {
        const k = profileKits.get(key), m = relayNow()?.profileModel(key) ?? null;
        if (!k || !m) throw new Error("the profile has no model");
        const ap = m.actPort(), end = performance.now() + ms;
        await ownTabCommand({ call: (op, args, co) => ap.call(op, args, co), hide: (tab) => ap.hide(tab), fetchEnd: (w) => k.link.port.fetchEnd({}, w), minimized: darwin },
          "Storage.clearCookies", {}, () => Math.max(0, end - performance.now()));
      },
    });
    guardOf = (key) => {
      const had = profileGuards.get(key);
      if (had || !isProfileKey(key)) return had ?? null;
      const paths = profilePaths(state0, key, L.socket);
      const g = new CookieGuard({ stateFolder: paths.dir, profile: paths.profile, key, log: o.log, busy: () => profileKits.get(key)?.link.link.importing() ?? false, ...o.cookieGuard });
      profileGuards.set(key, g);
      return g;
    };
    const startsHeld = (): HeldAnswer | null => { const h = unitPart.startsHeld; return h === null ? null : heldAnswer(h, Date.now()); };
    // C12, the seed: a program's copy takes only the hosts of its entry that are its item's, and only with sign_in seed.
    const seedHostsFor = (key: string): string[] => {
      const entry = repoPart?.seedHostsOf(key) ?? [];
      return isProgramKey(key) ? programsPart?.seedHosts(key, entry) ?? [] : entry;
    };
    // C12, the session cookies on disk: the box's own cookies stay out of a write; a program's item and its program-hosts.json.
    const programKit = (key: string, dir: string): Pick<ProfileKit, "program" | "programHosts" | "boxCookie"> => ({
      ...(isTravelKey(key) || key === JOBS ? {} : { boxCookie: () => lists.boxOwn() }),
      ...(isProgramKey(key) ? { program: () => programsPart?.byKey(key) ?? null, programHosts: programHostsFile(dir) } : {}),
    });
    const macFolder = macRepo ? new MacProfilesFolder({ state: state0, uid: procs.uid, tm: macTimeMachine(), log: o.log }) : null;
    // C12, the travel: the serving box's folder of the travels, guarded as the folder of the profiles.
    const travelFolder = macRepo && travelOn ? new MacProfilesFolder({ state: state0, uid: procs.uid, tm: macTimeMachine(), log: o.log, folder: join(state0, TRAVEL_DIR) }) : null;
    const macMake = macRepo && macFolder ? macProfileKit({
      state: state0, linkSocket: L.socket, procs, reader, shim: L.shim ?? {},
      launch: (profile, extra, q) => unitPart.unit.macBlanketLaunch(profile, extra, q), open: (bundle, args) => macOpen().open(bundle, args), guard: (bundle) => macOpen().guard(bundle),
      template: macRepo.template, pkg: macRepo.pkg, giveBack: macRepo.giveBack, folder: macFolder, ...(travelFolder ? { travelFolder } : {}), held: () => startsHeld()?.text ?? null, names: () => names,
      seeds, seedHostsOf: (key) => seedHostsFor(key), seedTarget, model: (key) => relayNow()?.profileModel(key) ?? null,
      sessionCookies: cookieCalls,
      jobsSessions: jobsFiles, update: () => unitPart.mover.updateState(), tcp: (root) => macTreeTcpReader(macRepo.macProcs, root), log: o.log,
      addresses: (key) => lists.profileAddresses(key),
    }) : null;
    profiles = new Profiles({
      log: o.log,
      seed: (key) => seeds.result(key),
      boxCause: () => boxCause(state0, dirname(L.socket), procs.uid) ?? macFolder?.cause() ?? null, takes: () => repoPart?.takes() ?? false,
      ...(macFolder ? { boxCheck: () => macFolder.ensure() } : {}),
      cookieLoss: (key) => guardOf(key)?.losses() ?? [],
      held: startsHeld,
      ...(travelOn ? { away: (key: string) => { const text = origin?.awayText(key) ?? null, travel = origin?.travelOf(key) ?? null; return text === null || travel === null ? null : { travel, text }; } } : {}),
      make: (key) => {
        if (macMake) {
          const k = macMake(key);
          profileKits.set(key, { chrome: k.chrome, link: k.link, paths: k.paths });
          return { ...k, ...programKit(key, k.paths.dir) };
        }
        const paths = profilePaths(state0, key, L.socket);
        let native: NativeLink | null = null;
        const chrome = new ProfileChrome({
          key, paths, procs, log: o.log,
          plan: () => unitPart.unit.profilePlan(), display: (xauth) => unitPart.unit.startOwnedXvfb(xauth), launch: (plan, x) => unitPart.unit.profileLaunch(plan, x),
          proxy: new AddressProxy({ log: o.log, prefix: `profile ${key}`, ...(listKey(key) ? { listed: (address: string) => lists.profileAddresses(key).includes(address) } : {}), ...o.profiles?.proxy }),
          hostFiles: () => { writeHostFiles({ state: state0, profile: paths.profile, socket: paths.socket, wrapper: paths.wrapper, ...L.shim }); },
          ...(key === JOBS ? { sessions: jobsFiles } : {}),
          closeLink: () => native,
          ...o.profiles?.chrome,
        });
        const link = profileLink({ key, paths, chrome: () => chrome.chromeId(), reader, cmdline: (pid) => procs.cmdline(pid), log: o.log,
          pointer: {
            display: () => { const d = chrome.xDisplay(); return d ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; },
            xdotool: L.xdotool !== undefined ? L.xdotool : which("xdotool"),
          } });
        native = link.link;
        profileKits.set(key, { chrome, link, paths });
        return {
          chrome, port: link.port, model: () => relayNow()?.profileModel(key) ?? null, exclude: () => names,
          link: { start: () => link.link.start(), stop: () => link.link.stop(), dropConnection: () => link.link.dropConnection() },
          staleReceiver: { version: () => link.port.version(), pinned: AGENT_VERSION, onDisk: () => receiverUnpacked(paths.profile, AGENT_VERSION) },
          chromeFacts: () => ({ version: chrome.version(), update: unitPart.mover.updateState() }),
          firstStart: () => seeds.first(key),
          beforeStart: (signal) => seeds.read(key, seedHostsFor(key), signal),
          beforeScopes: (signal) => seeds.write(key, seedTarget(key), signal),
          // jobs: the read's fetch window would open at each stop of a jobs Chrome (C12, the session cookies across a stop).
          ...(isTravelKey(key) || key === JOBS ? {} : { sessionCookies: cookieCalls(key) }),
          ...programKit(key, paths.dir),
          offRead: () => {
            const r = receiverOff(join(paths.profile, "Default", "Preferences"));
            if (!("off" in r) || !r.off) return null;
            const f = offFields(r.reasons, null);
            return { reason: f.reason, reasons: f.reasons };
          },
        };
      },
      // C12, the use: an agent's connection or message of the profile's model, a tool call of its scopes, a job that runs
      // in the profile jobs; an MCP's own ticket connection is none.
      use: (key) => {
        const relay = relayNow(), u = relay?.profileTraffic(key), m = mcp?.activity({ profile: key }), job = key === JOBS && jobsBusy();
        const at = Math.max(relay?.profileUseAt(key) ?? -Infinity, mcp?.profileUseAt(key) ?? -Infinity);
        return { inUse: job || (!!u && (u.agents > 0 || u.busy > 0)) || (m?.calls ?? 0) > 0, quietFor: Math.min(u?.quietFor ?? Infinity, m?.quietFor ?? Infinity), at: at === -Infinity ? null : at };
      },
      idle: { ms: () => unitPart.idleStopMs, ...(o.profiles?.idleEveryMs ? { everyMs: o.profiles.idleEveryMs } : {}) },
      ...(o.profiles?.scopesRetryMs !== undefined ? { scopesRetryMs: o.profiles.scopesRetryMs } : {}), ...(o.profiles?.firstUseWaitMs !== undefined ? { firstUseWaitMs: o.profiles.firstUseWaitMs } : {}),
      ...(o.profiles?.useWaitMs !== undefined ? { useWaitMs: o.profiles.useWaitMs } : {}),
      repo: (key) => {
        if (isTravelKey(key) || isProgramKey(key)) return null;
        try { if (lists.files.exists(key)) { const r = lists.files.read(key).repo; if (r) return r; } } catch {}
        const s = lists.localScopes().find((x) => x.key === key);
        const repo = s ? state.repoOf(s.scope) : null;
        return repo === null ? null : normalizeRepo(repo);
      },
      folders: () => {
        let names: string[] = [];
        try { names = readdirSync(profilesDir(state0), { withFileTypes: true }).filter((d) => d.isDirectory() && isProfileKey(d.name)).map((d) => d.name); } catch {}
        return names;
      },
    });
    const registry = profiles;
    registry.onEvent((ev) => {
      if (ev.kind === "ready") guardOf(ev.profile)?.started();
      if (ev.kind === "stopped") profileOrigins.get(ev.profile)?.flush();
    });
    // C12, the programs: only beside repo_profiles; its set_sessions comes before the repo profiles' push.
    // C12, who connects to a program's scope: the control door's reads, with the item's unit or label for rule 1.
    const daemonUnit = o.daemonUnit ?? (darwin ? MAC_DAEMON_LABEL : "agentwatch.service");
    const daemonPid = o.mainPid ?? (darwin ? launchdMainPid(daemonUnit) : () => systemdMainPid(daemonUnit));
    const servicePid = async () => (await o.unit!.owner().catch(() => null))?.mainPid ?? null;
    const check = programCheck({
      kind: darwin ? "label" : "unit", reader: "failed" in t ? { failed: t.failed } : t.reader, pidfd,
      query: o.programs?.query ?? ((item) => (darwin ? launchdProgramQuery(item.label!) : systemdProgramQuery(item.unit!))),
      ownPids: o.programs?.ownPids ?? (async () => { const [a, b] = await Promise.all([daemonPid(), servicePid()]); return a === null || b === null ? null : [a, b]; }),
      ownNames: [daemonUnit, o.serviceUnit ?? (darwin ? MAC_SERVICE_LABEL : SERVICE_UNIT), ...(o.gatewayLabel ? [o.gatewayLabel] : [])],
      ...(macLib ? { mac: macProcs ? { argv: (pid: number) => macProcs.procArgs(pid)?.argv ?? null, exe: (pid: number) => macProcs.exeBytes(pid) } : { failed: (macLib as { failed: string }).failed } } : {}),
      ...(o.programs?.linux ? { linux: o.programs.linux } : {}),
    });
    programsPart = repoFeature ? new ProgramsPart({
      feature: true, log: o.log, repoOn, listFile: (name) => lists.files.exists(name), check, state: state0,
      // C12, the removal: the scope's tabs close and the Chrome stops when they are there; the part, its link and its model go.
      stop: async (key, scope) => {
        const k = registry.has(key) ? profileKits.get(key) : undefined;
        if (k && scope !== null) try { k.link.port.endScope(scope); } catch (e) { o.log(`programs: end_scope of the profile ${key} failed (${errorKind(e)})`); }
        await registry.has(key)?.stopFor("program", null, { folderGoes: true });
        await forgetProgram(key);
      },
      changed: () => repoPart?.programsChanged(),
      lease: (scope) => leaseRefusal(lease, scope),
      held: (key) => heldStart(profileStarts(key)),
      ended: (item) => {
        const k = registry.has(item.key) ? profileKits.get(item.key) : undefined;
        try { k?.link.port.endScope(item.scope); } catch (e) { o.log(`programs: end_scope of the program ${item.name} failed (${errorKind(e)})`); }
        void registry.has(item.key)?.stopFor("program");
      },
    }) : null;
    const programs = programsPart;
    repoPart = new RepoProfilesPart({
      profiles: registry, feature: repoFeature, log: o.log, programScopes: () => programs?.profileScopes() ?? [], program: (key) => programs?.byKey(key) ?? null,
      scopes: () => lists.localScopes(), addresses: (scope) => lists.addressesOfScope(scope), modeChanged: () => lists.modeChanged(),
      ...(travelFolder ? { travelScopes: () => serving?.scopes().map((t) => ({ key: t.key, scopes: t.scopes.map((scope) => ({ scope, roots: [] })) })) ?? [] } : {}),
      stopShared: async () => { blanketPart?.stopFor("off"); await unitPart.stopForSwitch(); },
      shared: { start: (req) => unitPart.ops.start(req), stop: (req) => unitPart.ops.stop(req) },
      port: (key) => (registry.has(key) ? profileKits.get(key)?.link.port ?? null : null),
      readyFacts: (key) => {
        const k = profileKits.get(key);
        return { chrome_version: k?.chrome.version() ?? null, extension_version: k?.link.link.version() ?? unitPart.unit.stagedPackage() ?? null, endpoint: endpointState(gate) };
      },
      send: { check: (payload) => lists.checkSend(payload), inTurn: (f) => lists.inTurn(f), importTo: (p, c, rec) => lists.importTo(p, c, undefined, rec), shared: (req) => lists.ops.import(req) },
      imported: (key, domain, set) => guardOf(key)?.imported(domain, set),
      receivers: (domain) => signIns?.store.sendReceivers(domain) ?? [],
      jobs: () => o.triggeredJobs !== undefined,
      jobListTaken: (list) => lists.book.jobListTaken(list),
      ...(o.profiles?.jobReadyMs !== undefined ? { jobReadyMs: o.profiles.jobReadyMs } : {}),
      folder: (key) => existsSync(profilePaths(state0, key, L.socket).dir),
      ...(travelOn ? { away: (key: string) => origin?.away(key) ?? null } : {}),
      shared_profile: {
        busy: () => (seeds.copying() || unitPart.copying ? "copy" : unitPart.unit.running() || unitPart.unit.starting || unitPart.startHolds ? "runs" : null),
        remove: () => removeSharedFolder(sharedFolder, o.log),
      },
    });
    // The own-tab session of a profile's (or a travel's) Chrome: its model's act port and its link's receiver.
    const tabChrome = (key: string) => {
      const k = profileKits.get(key), m = relayNow()?.profileModel(key) ?? null;
      if (!k || !m) return null;
      const ap = m.actPort();
      return {
        call: (op: string, args: unknown[], co?: unknown) => ap.call(op, args, co as never), hide: (tab: number) => ap.hide(tab), fetchEnd: (w: number) => k.link.port.fetchEnd({}, w),
        port: { isUp: () => k.link.port.isUp(), features: () => k.link.port.features(), request: (op: string, body: Record<string, unknown>, ms: number) => k.link.link.request(op, body, ms) },
      };
    };
    // C12, the removal of a program: its part, kit, model and guard go, so its row shows no folder that is gone.
    const forgetProgram = async (key: string): Promise<void> => {
      await registry.forget(key);
      profileKits.get(key)?.chrome.close();
      profileKits.delete(key);
      relayNow()?.forgetProfile(key);
      for (const m of [profileModels, profileFetches, profileLocks, profileActs, profileTypes, payProfiles] as Map<string, unknown>[]) m.delete(key);
      profileClips.get(key)?.close();
      profileClips.delete(key);
      profileGuards.get(key)?.stop();
      profileGuards.delete(key);
    };
    // A travel's end: its part, kit, model and left mark go (the key is never used again).
    const forgetTravel = (travel: string): void => {
      travelSignIns.hook(travel, null, null);
      void registry.forget(travel).catch((e) => o.log(`travel serving: the part of a travel did not close (${errorKind(e)})`));
      profileKits.get(travel)?.chrome.close();
      profileKits.delete(travel);
      relayNow()?.forgetProfile(travel);
      for (const m of [profileModels, profileFetches, profileLocks, profileActs, profileTypes] as Map<string, unknown>[]) m.delete(travel);
      profileClips.get(travel)?.close();
      profileClips.delete(travel);
      payProfiles.delete(travel);
      travelPayKits.delete(travel);
      try { removeTravelMark(state0, travel); } catch (e) { o.log(`travel serving: a left mark of a travel cannot be removed (${errorKind(e)})`); }
    };
    if (travelOn) {
      origin = new OriginTravels({
        profiles: registry, profileOf: (scope) => profileOf(scope), dir: (key) => profilePaths(state0, key, L.socket).dir, key: travelKey, carrier: travelCarrier,
        chrome: tabChrome,
        origins: (key) => profileOrigins.get(key)?.newest() ?? [],
        signIns: (key) => (signIns ? travelledSignIns(signIns.store, key) : []),
        send: { check: (payload) => lists.checkSend(payload), importTo: (p, c, w, rec) => lists.importTo(p, c, w, rec) },
        control: () => state.config?.control !== false,
        pay: () => originPay,
        idleMinutes: () => { const ms = unitPart.idleStopMs; return Number.isFinite(ms) ? Math.round(ms / 60_000) : 0; },
        emit: (row) => travelPart.changed(row), imported: (key, domain, set) => guardOf(key)?.imported(domain, set), log: o.log,
      });
    }
    // C12, the travel: the Mac that serves travels. A travel's Chrome is the registry's part under the travel's key.
    if (travelOn && macRepo && travelFolder && macLib && !("failed" in macLib)) {
      const awake = keepAwake = new KeepAwake({ log: o.log });
      const signInHook = travelHook(travelSignIns, () => serving);
      serving = new ServingTravels({
        state: state0, linkSocket: L.socket, clock: macTravelClock(macLib, macRepo.macProcs), key: travelKey, carrier: travelCarrier,
        chromes: registry.travelChromes((key) => tabChrome(key)), folder: travelFolder, keepAwake: awake,
        repoMode: repoOn, held: startsHeld, idleMinutes: () => Math.round(unitPart.idleStopMs / 60_000),
        listed: (scope) => state.liveScope(scope),
        forgotten: (travel) => forgetTravel(travel),
        send: { check: (payload) => lists.checkSend(payload), importTo: (p, c, w, rec) => lists.importTo(p, c, w, rec) },
        signIns: (travel, list) => { if (list === null) travelPay?.travelEnded(travel); signInHook(travel, list); },
        // C11, C12: a payment request counts as a use of the travel, and the way back waits for it.
        requests: { running: (travel) => travelPay?.running(travel) ?? false, idle: (travel) => travelPay?.idle(travel) ?? Promise.resolve() },
        payAct: () => travelPay !== null,
        pay: () => macCards,
        emit: (row) => travelPart.changed(row), scopesChanged: () => repoPart?.setSessions(), log: o.log,
      });
    }
  }
  const profileOf = (scope: string): string | null => {
    // C12, the programs: a program's scope has its own profile only, never a session's, the shared or the blanket one.
    if (programsPart && progScope(scope)) return programsPart.keyOf(scope);
    if (serving !== null && travelRouted(scope)) return repoOn() ? serving.travelOf(scope) : null;
    return repoOn() && stage1c ? stage1c.profileOfScope(scope) : null;
  };
  const boxRefusal = (): string | null => { const c = profiles?.boxCause() ?? null; return c === null ? null : useFailed(c); };
  const unread = (scope: string): boolean => repoOn() && !!stage1c && stage1c.unreadScope(scope);
  /** Also a scope with no profile (unread-repo, a name that two sessions share): it never falls back to the main model. */
  const repoScope = (scope: string): boolean => repoOn() && SCOPE.test(scope) && state.localSession(scope) !== null;
  // The MCP path (stage 1d part 2b): only with its socket, and with the state folder of the lists.
  // On the Mac the port's reader is libproc's (mac.ts), which the Mac check measured (board ab-v16.94.32).
  const mcpPort = macProcs ? { reader: macTcpReader(macProcs), ...o.mcp?.port } : o.mcp?.port;
  // The carrier rule (stage 5 T4; C11, the remote MCP path): only with the switch and the MCP path, and only while it can
  // run: the peer reader, and on Linux pidfd_open and a kernel with SO_PEERPIDFD, on the Mac its process reads. Else the
  // agent door has no carrier (fail closed), and the hello has no remote_scopes.
  const carrierWhyNot = !o.gateway ? null : (!o.mcp && !o.triggeredJobs) || !o.lists ? "the service has no MCP path" : "failed" in t ? `the peer check cannot run (${t.failed})`
    : darwin ? (macProcs === null ? "the Mac's process reads cannot run" : t.reader.form !== "mac" ? "the peer reader is not the Mac's" : null)
    : process.platform !== "linux" ? `the carrier rule is not built for ${process.platform}`
    : "failed" in pidfd ? `pidfd_open cannot run (${pidfd.failed})` : t.reader.form !== "pidfd" ? "this kernel gives no pidfd of a peer (SO_PEERPIDFD)" : null;
  if (o.gateway && carrierWhyNot !== null) o.log(`service: the agent door has no carrier: ${carrierWhyNot}`);
  const carrierRule = o.gateway && carrierWhyNot === null && !("failed" in t) ? carrierAdmission({
    reader: t.reader, pidfd, mainPid: o.gateway.mainPid, commandFile: o.gateway.commandFile,
    ...(macProcs ? { mac: { argv: (pid: number) => macProcs.procArgs(pid)?.argv ?? null, exe: (pid: number) => macProcs.exeBytes(pid) } } : {}),
  }) : null;
  // The MCP port's walk reads the relay's gate's roots that admit nothing (board ab-4wh.13; C11, the service's sessions):
  // the one source, the state's contextRoots, so an ended session's roots and the roots of no scope refuse there too.
  const mcp = o.mcp && o.lists ? new McpPart({ ...o.mcp, ...(mcpPort ? { port: mcpPort } : {}), stateFolder: o.lists.stateFolder, foldCase: darwin, log: o.log, context: () => state.contextRoots(), ...(carrierRule ? { carrier: true } : {}) }) : null;
  // The card payment (board ab-sta.7; --card-pay): the payment requests now, with the model's facts, the preparation and the
  // act that the service makes once the agent door's model, the native link and the Chrome unit run (below). Until then a
  // request has no window (C11's text), and the MCP path serves neither payment tool.
  let payPrep: PayPrepare | null = null, payActor: PayAct | null = null, payPort: PayWorldPort | null = null;
  // A request keeps the kit of check 6's read: a tab id and a link number are each of one model. C11, one Chrome for each
  // profile: the payment runs in the Chrome of the scope's profile, so a scope that moved to another profile since check 6
  // stops the preparation and the act with the lost window's text.
  type PayKit = { port: PayWorldPort; prep: PayPrepare; actor: PayAct };
  const payProfiles = new Map<string, PayKit>(), payBound = new WeakMap<object, PayKit>(), payReads = new WeakMap<object, PayKit>();
  // C11, the card payment through the travel: the kit of each travel's Chrome on the serving Mac, by the travel's key.
  const travelPayKits = new Map<string, PayKit>();
  const checkoutTurn = new WindowLock();
  const payOf = (scope: string): PayKit | null => {
    return byRoute(travelRouted(scope), () => null, () => {
      if (!repoScope(scope)) return payPort && payPrep && payActor ? { port: payPort, prep: payPrep, actor: payActor } : null;
      const key = profileOf(scope);
      return key === null ? null : payProfiles.get(key) ?? null;
    });
  };
  const payExtra = o.payAct?.providerOrigins ? { providerOrigins: o.payAct.providerOrigins } : {};
  // The test provider's API origins (board ab-sta.8): the preparation's act rules and the act's guard take them.
  const payApis = o.payAct?.providerApis ? { providerApis: o.payAct.providerApis } : {};
  // C11: a Mac has no card side, so no card_pay and no local payment; its payment act is for a travelled scope (below).
  const cardPay: CardPayOptions | undefined = o.cardPay ?? (o.payAct && !darwin && o.signIns && o.lists ? {
    // The model's readiness as it is: null (ready) stays null; only a service with no model yet has the link's text
    // (board ab-sta.8: `notReady() ?? <the link's text>` turned each ready answer into a refusal).
    world: payWorld({
      notReady: (scope) => { const k = payOf(scope); return k ? k.port.notReady(scope) : unread(scope) ? UNREAD_TEXT : NOT_READY.link; },
      entries: (scope) => payOf(scope)?.port.entries(scope) ?? null,
      tabs: async (scope) => {
        const k = payOf(scope);
        if (!k) return [];
        const read = {};
        payReads.set(read, k);
        return (await k.port.tabs(scope))?.map((t) => ({ ...t, read })) ?? null;
      },
    }),
    prepare: (req, card, signal) => {
      // A view with no read of check 6 and no link is a test's own view (a scope with no tab gives no read); a view with a
      // link and no read has the link of no known model.
      const k = req.tab.read !== undefined ? payReads.get(req.tab.read) ?? null : req.tab.link === undefined ? payOf(req.scope) : null;
      if (!k) return Promise.resolve({ stop: req.tab.link === undefined ? PAY_TEXT.noWindow : PAY_TEXT.lostBefore });
      const sameProfile = () => payOf(req.scope)?.port === k.port;
      if (!sameProfile()) return Promise.resolve({ stop: PAY_TEXT.lostBefore });
      payBound.set(req, k);
      return k.prep.prepare(req, card, signal, sameProfile);
    },
    act: (ctx) => {
      const k = payBound.get(ctx.request) ?? null;
      if (!k) return Promise.resolve({ state: "stopped" as const, text: PAY_TEXT.noWindow });
      if (payOf(ctx.request.scope)?.port !== k.port) return Promise.resolve({ state: "stopped" as const, text: PAY_TEXT.lostBefore });
      return k.actor.act(ctx);
    },
    repoOf: (scope) => state.repoOf(scope),
    ...payExtra,
  } : undefined);
  // The stored sign-ins (stage 1e part 1): only with their protections, and with the state folder of the lists.
  const signIns = o.signIns && o.lists ? new SignInsPart({ ...o.signIns, stateFolder: o.lists.stateFolder, log: o.log, ...(cardPay ? { cardPay } : {}),
    // The serving Mac with the payment act lists the feature travel_pay (C12), and no card_pay.
    travelPay: () => travelPay !== null || originPay !== null,
    session: (scope) => {
      const s = state.localSession(scope);
      return s ? { repo: normalizeRepo(s.repo), entries: stage1c?.entriesOf(scope) ?? [], key: stage1c?.profileOfScope(scope) ?? null } : null;
    },
    grants: { seal: () => (repoPart?.features().length ?? 0) > 0, use: repoOn, exclude: () => profileNames } }) : null;
  // C12, C11, the card payment through the travel: the origin's side (a service with --card-pay and the travel): the
  // request of `pay_ask`, its approval and the card's seal, and the keep.
  if (origin !== null && signIns?.pay) {
    const pay = signIns.pay, travels = origin, part = signIns;
    originPay = new OriginPay({
      store: part.store, keep: pay.keep, emit: (ev) => part.emitEvent(ev), carrier: travelCarrier, log: o.log,
      travels: { payFacts: (travel) => travels.payFacts(travel), sealCard: (travel, r, card) => travels.sealCard(travel, r, card) },
      sessionLive: (scope, repo) => repoOn() && state.localSession(scope) !== null && profileOf(scope) === repo,
      ...(cardPay?.now ? { now: cardPay.now } : {}),
      ...(cardPay?.limits ? { limits: { ...(cardPay.limits.waitMs !== undefined ? { waitMs: cardPay.limits.waitMs } : {}), ...(cardPay.limits.approvalMs !== undefined ? { approvalMs: cardPay.limits.approvalMs } : {}) } } : {}),
    });
    pay.attachTravel(originPay);
  }
  // C11, the card payment through the travel: the serving Mac's payment act for a travelled scope, in its travel's Chrome.
  const travelPayOf = (scope: string): PayKit | null => {
    const t = serving !== null && travelRouted(scope) && repoOn() ? serving.travelOf(scope) : null;
    return t === null ? null : travelPayKits.get(t) ?? null;
  };
  if (serving !== null && o.payAct && darwin && signIns) {
    const sv = serving, part = signIns;
    const cards = macCards = new CarrierCards({ carrier: travelCarrier, serving: sv, log: o.log });
    travelPay = new TravelPay({
      facts: {
        travelOf: (scope) => (travelRouted(scope) && repoOn() ? sv.travelOf(scope) : null),
        leftMs: (travel) => sv.leftMs(travel),
        payKey: (travel) => sv.payKey(travel),
        protects: () => o.signIns?.protections() === null,
      },
      world: payWorld({
        notReady: (scope) => travelPayOf(scope)?.port.notReady(scope) ?? NOT_READY.link,
        entries: (scope) => travelPayOf(scope)?.port.entries(scope) ?? null,
        tabs: async (scope) => {
          const k = travelPayOf(scope);
          if (!k) return [];
          const read = {};
          payReads.set(read, k);
          return (await k.port.tabs(scope))?.map((t) => ({ ...t, read })) ?? null;
        },
      }),
      // The card comes over the carrier: pay_ask, pay_card and pay_done (travel/card-source.ts).
      cards,
      prepare: (req, card, signal, limits) => {
        const k = req.tab.read !== undefined ? payReads.get(req.tab.read) ?? null : null;
        const same = () => k !== null && travelPayOf(req.scope)?.port === k.port;
        if (k === null || !same()) return Promise.resolve({ stop: PAY_TEXT.lostBefore });
        payBound.set(req, k);
        return k.prep.prepare(req, card, signal, same, limits);
      },
      act: (ctx) => {
        const k = payBound.get(ctx.request) ?? null;
        if (!k) return Promise.resolve({ state: "stopped" as const, text: PAY_TEXT.noWindow });
        if (travelPayOf(ctx.request.scope)?.port !== k.port) return Promise.resolve({ state: "stopped" as const, text: PAY_TEXT.lostBefore });
        return k.actor.act(ctx);
      },
      emit: (ev) => part.emitTravelPay(ev),
      log: o.log,
      repoOf: (scope) => { const t = sv.travelOf(scope); return t === null ? null : sv.repoOf(t); },
      ...payExtra,
    });
  }
  // The stage's files, once the agent door opens (below).
  let scopeFiles: ScopeFiles | null = null;
  const lease = new LeasePart({ live: (scope) => state.liveScope(scope), close: (holder, untilMs) => agent?.relay.closeForLease(holder, untilMs) ?? 0, log: o.log, ...(o.leaseClock ? { clock: o.leaseClock } : {}) });
  // C11, the operator's view and input in an agent's tab: the scope's own model (never a travel's, which has no local tab).
  const viewPart = new ViewPart({
    live: (scope) => state.liveScope(scope), log: o.log, remote: (scope) => travelRouted(scope),
    port: (scope) => {
      const relay = (agent as (AgentDoor & { relay?: Relay }) | null)?.relay;
      if (!relay) return null;
      const key = repoScope(scope) ? profileOf(scope) : null;
      const m = repoScope(scope) ? (key === null ? null : relay.profileModel(key) ?? null) : isBlanket(scope) ? relay.blanketModel ?? null : relay.model ?? null;
      return m ? m.viewPort() : null;
    },
  });
  const usesPart = new UsesPart({ sources: [
    { read: () => (agent as (AgentDoor & { relay: Relay }) | null)?.relay.scopeUses() ?? new Map(), forget: (scope) => (agent as (AgentDoor & { relay: Relay }) | null)?.relay.forgetScope(scope) },
    { read: () => mcp?.scopeUses() ?? new Map(), forget: (scope) => mcp?.forgetScope(scope) },
    scopeWaits,
  ] });
  // C11, when a connection ends: `browser.control: false`.
  let controlOff = false;
  const controlOffPart: ServicePart = { ops: {}, onConfig: (keys) => {
    const sets = keys.control === false && !controlOff;
    controlOff = keys.control === false;
    if (!sets) return;
    const n = (agent as (AgentDoor & { relay: Relay }) | null)?.relay.closeForControlOff() ?? 0;
    if (n > 0) o.log(`service: control is off: ${n} connection(s) of the agent door closed`);
  } };
  let jobsControl: ControlDoor | null = null;
  const browserUp = () => { const m = model(); return m !== null && m.notReady() === null; };
  // The unit part's wake starts nothing before the first config and while C12 `control` is false (unit/part.ts, wake).
  const browserMayStart = () => state.config !== null && state.config.enabled === true && state.config.control !== false && !part!.failClosedHold();
  const { timeMachine: jobsTm, ...jobsSeams } = o.triggeredJobs ?? {};
  const jobScopes = stage1c;
  // The one private window of the shared Chrome (C11): the sign-in act, PageFetch, the card payment and the job window.
  const windowLock = new WindowLock();
  const profileLocks = new Map<string, WindowLock>();
  const jobKinds = o.triggeredJobs?.kinds ?? kindRegistry();
  /** C11, the job window: the model's part of it on one Chrome, with C4's job_cookies on that Chrome's link. */
  const jobWindowPort = (cookies: (tab: number, domain: string) => Promise<Record<string, unknown>>, windows: () => ServiceJobWindows | null, switched: () => boolean | null): JobWindowPort => ({
    sites: (scope) => (isJobScope(scope) ? jobKinds.get(scope.slice(JOB_BOX.length + 1))?.sites ?? null : null),
    cookies: async (tab, domain) => { const a = await cookies(tab, domain); return Number.isSafeInteger(a?.count) ? a.count as number : 0; },
    minimized: darwin,
    // C11, the job window on the Mac: no focused only for a Chrome whose arguments hold no window switch.
    focusFree: () => darwin && switched() === false,
    opened: (scope) => windows()?.windowOpened(scope),
  });
  const jobsPart = () => profiles?.has(JOBS) ?? null;
  /** C11, the switches on the Mac: a profile's Chrome's arguments hold a window switch; null with no read. */
  const chromeSwitched = (chrome: object): boolean | null =>
    ("macWindowSwitched" in chrome && typeof chrome.macWindowSwitched === "function" ? chrome.macWindowSwitched() : null);
  const jobsMayStart = () => state.config !== null && state.config.enabled === true && state.config.control !== false && !(jobsPart()?.failHold() ?? false) && profiles!.boxCauseNow() === null && !profiles!.capFull(JOBS);
  // C13, the job window: each job's window in the Chrome that runs it, with that Chrome's one private window and link.
  const jobsKit = () => profileKits.get(JOBS) ?? null;
  const sharedWindows = jobScopes ? new ServiceJobWindows({ scopes: jobScopes, model: () => (agent as (AgentDoor & { relay: Relay }) | null)?.relay.model ?? null, using: (d) => { jobUses += d; },
    lock: () => windowLock, link: () => port, log: o.log }) : null;
  const jobsWindows = repoPart && jobsSessions ? new ServiceJobWindows({ scopes: repoPart.jobScopes, model: () => relayNow()?.profileModel(JOBS) ?? null,
    lock: () => profileLocks.get(JOBS) ?? null, link: () => jobsKit()?.link.port ?? null, log: o.log }) : null;
  const jobWindows = () => (jobsWindows && repoOn() ? jobsWindows : sharedWindows);
  const jobModel = (): Model | null => (repoOn() ? relayNow()?.profileModel(JOBS) ?? null : relayNow()?.model ?? null);
  const jobFeatures = (): ReadonlySet<string> => (repoOn() ? jobsKit()?.link.port.features() : port?.features()) ?? new Set();
  const erasers = new Map<string, OneTimeErase>();
  const eraserOf = (name: string) => { let e = erasers.get(name); if (!e) erasers.set(name, e = new OneTimeErase({ state: o.unit!.paths.state, profile: name, log: o.log })); return e; };
  const jobs = o.lists ? new JobsPart({
    stateFolder: o.lists.stateFolder, flag: o.triggeredJobs !== undefined, log: o.log,
    timeMachine: jobsTm !== undefined ? jobsTm : darwin ? macTimeMachine() : null,
    connected: () => (jobsControl?.connected() ?? 0) > 0,
    ...(part ? { browser: {
      ready: () => (repoOn() ? boxRefusal() === null && (jobsPart()?.ready() ?? false) : browserUp()),
      canStart: () => (repoOn() ? jobsMayStart() : browserMayStart()),
      start: () => (repoOn() ? profiles!.wake(JOBS) : part!.wake(browserUp)),
      held: (why: string) => repoOn() && (why === CAP_TEXT || why === FIRST_USE_TEXT),
      holding: () => { if (repoOn()) profiles!.noteCap(JOBS); },
      // C13's extension_update and incognito_access on the Chrome that runs the jobs: its receiver's hello, and the
      // shared profile's access check (the profile jobs gets the incognito write before each start of its Chrome).
      window: () => {
        const gives = repoOn() ? null : part!.incognitoGiver();
        // On a Mac the job window needs receiver 0.3.25 (C11, the job window on the Mac): an older one waits extension_update.
        const old = darwin && !versionAtLeast((repoOn() ? jobsKit()?.link.port.version() : port?.version()) ?? null, JOB_MAC_RECEIVER);
        return { extension_update: !jobFeatures().has(JOB_FEATURE) || old, incognito_access: gives !== null, step: INCOGNITO_STEPS[gives ?? (darwin ? "operator" : "service")] };
      },
      left: () => jobWindows()?.left() ?? null,
      saveDialog: () => { if (!darwin && !repoOn()) part!.noteSaveDialog(); },
      erase: (list: readonly ErasableJob[]) => {
        const m = jobModel();
        if (!o.unit || m === null || m.notReady() !== null || !jobFeatures().has(JOB_FEATURE)) return;
        const ap = m.actPort();
        eraserOf(repoOn() ? JOBS : SHARED_PROFILE).run({ link: ap.link(), call: ap.call, jobs: list });
      },
    } } : {}),
    ...(sharedWindows ? { pages: (scope: string, sites: readonly string[], job: string) => jobWindows()!.pages(scope, sites, job) } : {}),
    ...jobsSeams,
  }) : null;
  jobsBusy = () => jobs?.engine?.browserBusy ?? false;
  const programs = programsPart;
  // The repo profiles' `start` and `stop` come before the unit part's; their status keys after every other part's.
  const travelPart = new TravelPart({ key: travelKey, carrier: travelCarrier, origin, serving, feature: travelOn, pay: () => travelPay !== null || originPay !== null, log: o.log });
  // C12: a lease on disk holds its profile away from the service's start; the part's events go after it exists.
  origin?.restore();
  const travelTimer = origin || serving ? setInterval(() => { origin?.tick(); void serving?.tick().catch((e) => o.log(`travel serving: a tick failed (${errorKind(e)})`)); }, TICK_MS) : null;
  travelTimer?.unref();
  // C12, the travel: the remote items reach the serving box's travels before the repo profiles' scopes are pushed.
  const travelItems: ServicePart | null = serving ? travelItemsPart(serving) : null;
  const parts = [...(travelItems ? [travelItems] : []), ...(repoPart ? [repoPart.front] : []), ...serviceParts({ stage1c, part, mcp, signIns, darwin, files: () => scopeFiles, blanket: blanketPart, cookies: cookieGuard, lease, uses: usesPart, view: viewPart }), ...(programs ? [programs] : []), ...(repoPart ? [repoPart] : []), controlOffPart, ...(jobs ? [jobs] : []), travelPart];
  // The hello's feature context_roots (board ab-4wh.12): the relay's gate takes the roots of no scope of each set_sessions.
  state = new Stage1a({ agentDoor: { url: (scope) => agentDoorUrl(o.agentDoor, scope), state: () => endpointState(gate) }, parts, foldCase: darwin, log: o.log, contextRoots: true, repoProfiles: repoOn, keepRemote: () => serving !== null,
    // After each set_sessions and session_ended, with the blanket scope of now: the relay's gate reads every session's
    // roots again (boards ab-4wh.9 and ab-4wh.10), on every service, with or without the blanket Chrome.
    sessionsChanged: () => (agent as (AgentDoor & { relay: Relay }) | null)?.relay.sessionsChanged() });
  const unit = o.daemonUnit ?? (darwin ? MAC_DAEMON_LABEL : "agentwatch.service");
  // The MCP path opens before the control door (review-115 B1), so its state, and with it the hello's features, is fixed
  // before the first hello (C12). Its MCP connects back to the agent door with a ticket; until the agent door opens, step
  // 8 gives the model's not-ready text of a link that is down. A failed open leaves the state failed (no mcp_token).
  // The sign-in act, once the service makes it (below): the MCP's own tools of the stored sign-ins run through it.
  let act: SignInAct | null = null;
  // type_secret (C11, type_secret), made with the act: the MCP's own tool type_secret runs through it.
  let typeSecret: TypeSecret | null = null;
  // PageFetch, once the service makes it (below; board ab-v16.102): the MCP's own tool PageFetch runs through it. The one
  // private window of the agent Chrome has one lock, which the act and PageFetch share (C11).
  let pageFetch: PageFetch | null = null;
  // C11, one Chrome for each profile: the one private window of PageFetch, the paste and Chrome's downloads are each
  // profile Chrome's own.
  const profileModels = new Map<string, Model>(), profileFetches = new Map<string, PageFetch>(), profileClips = new Map<string, XClipboard>();
  const madeProfile = (key: string, m: Model): void => {
    const kit = profileKits.get(key);
    if (!kit || !o.unit) throw new Error("the profile has no kit");
    profileModels.set(key, m);
    // C13 and C12: the profile jobs and a program's profile never travel. A travel's Chrome records its origins in its folder (ServingTravels), not here.
    const travel = isTravelKey(key);
    if (travel) m.onCommitted((url) => serving?.committed(key, url));
    else if (key !== JOBS && !isProgramKey(key)) {
      const origins = new ProfileOrigins({ dir: kit.paths.dir, log: (l) => o.log(`profile ${key}: ${l}`) });
      profileOrigins.set(key, origins);
      m.onCommitted((url) => origins.committed(url));
    }
    m.setStateFolder(new StateFolder(o.unit.paths.state));
    m.setChromeDownloads(new ChromeDownloads(join(kit.paths.home, "Downloads")));
    if (scopeFiles && m.stageOn) m.setFiles(scopeFiles);
    profileClips.get(key)?.close();
    const clip = new XClipboard({ display: () => { const d = kit.chrome.xDisplay(); return d ? { display: d.display, xauth: d.xauth } : null; }, log: o.log });
    profileClips.set(key, clip);
    m.setClipboard(clip);
    const lock = new WindowLock(), xdotool = L!.xdotool !== undefined ? L!.xdotool : which("xdotool");
    profileLocks.set(key, lock);
    // C11, the job window: the profile jobs runs the triggered jobs with repo profiles.
    if (key === JOBS) m.setJobWindow(jobWindowPort((tab, domain) => kit.link.port.job("job_cookies", { tab, domain }, JOB_END.waitMs), () => jobsWindows,
      () => chromeSwitched(kit.chrome)));
    // C11, the switches on the Mac: each agent's window of a profile's Chrome with no window switch (the profile jobs's).
    if (darwin && part) m.setWindowBounds(() => part!.unit.macWindowBounds(chromeSwitched(kit.chrome)));
    const display = () => { const d = kit.chrome.xDisplay(); return d ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; };
    // A travel's model has no stored sign-in of this box and no card of it (C12, the travel); its act holds the travel's own
    // sign-ins, and on a serving Mac with --card-pay its payment act gets the card from the origin.
    if (!travel) profileFetches.set(key, new PageFetch({
      model: m.actPort(), receiver: { features: () => kit.link.port.features(), request: (_op, body, ms) => kit.link.port.fetchEnd(body, ms) }, lock,
      screen: xScreen({ display, xdotool }),
      log: o.log, ...(o.pageFetch?.admit ? { admit: o.pageFetch.admit } : {}),
    }));
    if (signIns && stage1c && !travel) {
      const p = kit.link.port;
      const s = profileSignIn({
        key, model: m, receiver: { features: () => p.features(), request: (op, body, ms) => p.act(op, body, ms), port: p }, store: signIns.store, lists: stage1c,
        screen: actScreen(darwin, { display, xdotool }), lock, profileOf, repoOf: (scope) => state.repoOf(scope), emit: (ev) => signIns.emitEvent(ev), log: o.log,
        typeSecret: process.platform === "linux", ...(o.logActWindow ? { actWindow: (w: number) => o.log(`sign-in: test: the act window ${w}`) } : {}),
        imported: (domain, set) => guardOf(key)?.imported(domain, set),
      });
      profileActs.set(key, s.act);
      m.setSignIns(s.act);
      if (s.typeSecret) profileTypes.set(key, s.typeSecret);
    }
    if (signIns && stage1c && travel && serving) {
      const p = kit.link.port;
      const s = travelSignIn({
        key, serving, book: travelSignIns, model: m, receiver: { features: () => p.features(), request: (op, body, ms) => p.act(op, body, ms), port: p }, lists: stage1c,
        screen: actScreen(darwin, { display, xdotool }), lock, emit: (ev) => signIns.emitEvent(ev), log: o.log, typeSecret: process.platform === "linux",
        ...(o.logActWindow ? { actWindow: (w: number) => o.log(`sign-in: test: the act window ${w}`) } : {}),
        imported: (domain, set) => guardOf(key)?.imported(domain, set),
      });
      profileActs.set(key, s.act);
      m.setSignIns(s.act);
      if (s.typeSecret) profileTypes.set(key, s.typeSecret);
    }
    if (travel && travelPay) {
      const p = kit.link.port, ap = m.actPort();
      const receiver = { features: () => p.features(), request: (op: "act_rules" | "pay_cookies_copy" | "pay_merchant_block" | "act_end", body: Record<string, unknown>, ms: number) => p.act(op, body, ms) };
      travelPayKits.set(key, {
        port: ap,
        prep: new PayPrepare({ model: ap, receiver, screen: actScreen(darwin, { display, xdotool }), lock: checkoutLock(checkoutTurn, lock), log: o.log, ...payExtra, ...payApis }),
        actor: new PayAct({ model: ap, log: o.log, ...payExtra }),
      });
    }
    if (o.payAct && signIns?.pay && !travel) {
      const p = kit.link.port, ap = m.actPort();
      const receiver = { features: () => p.features(), request: (op: "act_rules" | "pay_cookies_copy" | "pay_merchant_block" | "act_end", body: Record<string, unknown>, ms: number) => p.act(op, body, ms) };
      payProfiles.set(key, {
        port: ap,
        prep: new PayPrepare({ model: ap, receiver, screen: xScreen({ display, xdotool }), lock: checkoutLock(checkoutTurn, lock), log: o.log, ...payExtra, ...payApis }),
        actor: new PayAct({ model: ap, log: o.log, ...payExtra }),
      });
    }
  };
  const profileActs = new Map<string, SignInAct>(), profileTypes = new Map<string, TypeSecret>();
  const actOf = (scope: string): SignInAct | null => {
    return byRoute(travelRouted(scope), () => {
      return travelPick(serving!, scope, profileActs, act);
    }, () => {
      if (!repoScope(scope)) return act;
      const key = profileOf(scope);
      return key === null ? null : profileActs.get(key) ?? null;
    });
  };
  const actHost = {
    signIn: (c: { scope: string; admission: "local" | "remote" }, p: Record<string, unknown>) => {
      const a = actOf(c.scope);
      return a ? a.signIn(c, p) : Promise.reject(new ActRefusal("not_ready", unread(c.scope) ? UNREAD_TEXT : NOT_READY.link));
    },
    signIns: (c: { scope: string; admission: "local" | "remote" }) => {
      const a = actOf(c.scope);
      if (!a) throw new ActRefusal("not_ready", unread(c.scope) ? UNREAD_TEXT : NOT_READY.link);
      return a.signIns(c);
    },
  };
  const typeHost = {
    type: (c: Parameters<TypeSecret["type"]>[0], args: Record<string, unknown>, click: Parameters<TypeSecret["type"]>[2]) => {
      if (travelRouted(c.scope)) {
        const t = travelPick(serving!, c.scope, profileTypes, typeSecret);
        return t ? t.type(c, args, click) : Promise.reject(new TypeRefusal("not_ready", NOT_READY.link));
      }
      const key = repoScope(c.scope) ? profileOf(c.scope) : null;
      const t = repoScope(c.scope) ? (key === null ? null : profileTypes.get(key) ?? null) : typeSecret;
      return t ? t.type(c, args, click) : Promise.reject(new TypeRefusal("not_ready", unread(c.scope) ? UNREAD_TEXT : NOT_READY.link));
    },
  };
  const fetchOf = (scope: string): PageFetch => {
    if (travelRouted(scope)) throw new FetchRefusal("unavailable", NOT_READY.noList);
    if (!repoScope(scope)) return pageFetch!;
    const key = profileOf(scope);
    if (key === null) throw new FetchRefusal("unavailable", unread(scope) ? UNREAD_FETCH_TEXT : NOT_READY.noList);
    relayNow()?.profileModel(key);
    const f = profileFetches.get(key);
    if (!f) throw new FetchRefusal("unavailable", NOT_READY.link);
    return f;
  };
  const fetchHost: PageFetchHost = {
    fetch: (c, args) => fetchOf(c.scope).fetch(c, args),
    // C11, a scope with no profile: its PageFetch gets its tool error after PageFetch's steps 1 to 3.
    checkCall: async (c, args) => {
      if (!repoScope(c.scope) || profileOf(c.scope) !== null) return fetchOf(c.scope).checkCall(c, args);
      await pageFetch!.checkFront(c, args);
      fetchOf(c.scope);
      return null;
    },
  };
  if (mcp) {
    await mcp.open({
      url: (scope) => agentDoorUrl(o.agentDoor, scope),
      act: () => (act ? actHost : null),
      typeSecret: () => (typeSecret ? typeHost : null),
      travelled: (scope) => travelRouted(scope) && repoOn() && serving!.travelOf(scope) !== null,
      fetch: () => (pageFetch ? fetchHost : null),
      // The payment tools (C11, the card payment): only while the service has the payment act (--card-pay).
      pay: () => (payActor && signIns?.pay ? signIns.pay : null),
      payActRuns: process.platform !== "linux",
      travelPay: () => travelPay,
      servingMac: () => serving !== null,
      // The blanket scope (board ab-4wh.3): no service tool but the press and hold, and step 8 reads the blanket model.
      blanket: isBlanket,
      profile: profileOf,
      // The press and hold (C11, browser_press_hold; board ab-t30.34): the scope's model (the blanket model for the blanket
      // scope) while its input stage runs.
      hold: (scope) => {
        const relay = (agent as (AgentDoor & { relay?: Relay }) | null)?.relay;
        if (travelRouted(scope)) return null;
        const key = repoScope(scope) ? profileOf(scope) : null;
        const m = repoScope(scope) ? (key === null ? null : relay?.profileModel(key) ?? null) : isBlanket(scope) ? relay?.blanketModel ?? null : relay?.model ?? null;
        return m !== null && m.stageOn ? m : null;
      },
      readiness: (scope) => {
        // A remote scope of a box that serves travels: its travel's model, never the main one; with no travel it reads as down.
        if (travelRouted(scope)) {
          const key = profileOf(scope), m = key === null ? null : relayNow()?.profileModel(key) ?? null, p = key === null ? null : profiles?.has(key) ?? null;
          const down = m === null || m.notReady() !== null || p === null || !p.ready() || boxRefusal() !== null;
          return { controlOff: state.config?.control === false, notReady: down ? NOT_READY.link : null, sites: m ? m.sitesOf(scope) : null };
        }
        // A scope with no profile reads as down: its refusal (mcpRefusal) gives its own text.
        if (repoScope(scope)) {
          const key = profileOf(scope), m = key === null ? null : relayNow()?.profileModel(key) ?? null, p = key === null ? null : profiles?.has(key) ?? null;
          const down = m === null || m.notReady() !== null || p === null || !p.ready() || boxRefusal() !== null;
          return { controlOff: state.config?.control === false, notReady: down ? NOT_READY.link : null, sites: m ? m.sitesOf(scope) : null };
        }
        if (isBlanket(scope)) {
          const b = blanketModel();
          const down = !b || b.notReady() !== null || !blanketPart!.ready(scope);
          return { controlOff: state.config?.control === false, notReady: down ? BLANKET_NOT_READY.link : null, sites: b ? b.sitesOf(scope) : null };
        }
        const m = model();
        // A stop by use that runs counts as a link that is down (board ab-v16.94.11): the request waits, then starts Chrome.
        // So does a start that runs, with its move of the agent extension (board ab-v16.81): the request waits.
        return { controlOff: state.config?.control === false, notReady: m ? m.notReady() ?? (part?.idleStopping || part?.startHolds ? NOT_READY.link : null) : NOT_READY.link, sites: m ? m.sitesOf(scope) : null };
      },
      ...(part ? { use: { refusal: mcpRefusal, wake: mcpWake, passes: awayStatus } } : {}),
      lease: (scope) => leaseRefusal(lease, scope)?.body ?? null,
      liveScope: (scope) => state.liveScope(scope),
      siteless: (scope) => SCOPE.test(scope) && !isBlanket(scope) && (repoScope(scope) ? profileOf(scope) === null : siteless(scope)),
    });
  }
  // The control door opens next, before the agent door and before any Chrome start (the design's build note 8).
  let control: ControlDoor;
  try {
    control = await ControlDoor.open({
      path: o.controlDoor, handler: state, log: o.log,
      admit: daemonAdmission({
        reader: "failed" in t ? { failed: t.failed } : t.reader, pidfd, mainPid: o.mainPid ?? (darwin ? launchdMainPid(unit) : () => systemdMainPid(unit)), commandFile: o.daemonCommand,
        ...(macLib ? { mac: macProcs ? { argv: (pid: number) => macProcs.procArgs(pid)?.argv ?? null, exe: (pid: number) => macProcs.exeBytes(pid) } : { failed: (macLib as { failed: string }).failed } } : {}),
      }),
    });
  } catch (e) { await mcp?.close(); jobs?.stop(); throw e; }
  jobsControl = control;
  // The owner rule at the start: a service runs only to own (the design, section 13.2). The agent door is an owner part.
  if (owner && !(await owner.check("the service's start"))) {
    state.stopParts();
    await control.stop();
    throw new NotOwnerAtStart(`the service does not own the Chrome unit, so it exits: ${await owner.lost}`);
  }
  giveBack?.start();
  await jobs?.start();
  try {
    // The owner parts of the native link (the design, section 13.2): the host manifest with the service's shim, then the link socket.
    if (link && o.unit) {
      if (Buffer.byteLength(L!.socket) > 103) throw new Error(`the link socket's path is longer than 103 bytes: ${L!.socket}`);
      writeHostFiles({ state: o.unit.paths.state, profile: o.unit.paths.profile, socket: L!.socket, ...L!.shim });
      await link.start();
    }
    // The blanket profile (board ab-4wh.3): the service's start stops each Chrome on the blanket profile and deletes the
    // blanket folder (no adoption: a crash leaves nothing for this run), then the blanket link listens.
    if (blanketChrome && blanketLink) {
      await blanketChrome.sweep();
      // The Mac: a set-up Chrome of an earlier run stops; the template stays, and its files are read (board ab-4wh.16).
      await blanketTemplate?.sweep();
      await blanketLink.start();
    }
    // C12, the stops: in both ways, before any config.
    if (profiles && o.unit) {
      const c = o.profiles?.chrome;
      await sweepProfiles({ state: o.unit.paths.state, procs, log: o.log, sessions: jobsSessions!, ...(c?.kill ? { kill: c.kill } : {}), ...(c?.clock ? { clock: c.clock } : {}), ...(c?.sleep ? { sleep: c.sleep } : {}) });
      await sweepRemovedShared(o.unit.paths.profile, o.log);
      // C12, the removal: each key of the record is deleted again at each start of the service.
      await programsPart?.start();
      // C12, the travel: a folder whose end is ahead on this boot stays (no Chrome runs on it after the sweep).
      await serving?.restore();
      if (serving) sweepTravelMarks(o.unit.paths.state, serving.rows().map((x) => x.travel), o.log);
    }
    // The carrier of the remote MCP path (stage 5 T4): only while the MCP part serves it (the hello lists remote_scopes),
    // or with triggered jobs (C13: the jobs path is the carrier's too).
    const remote = mcp?.remoteReady ? mcp : null;
    const gatewayCarrier = carrierRule && (remote || jobs?.flag) ? {
      rule: carrierRule, request: carrierRequests(jobs, remote),
      notCarrier: (reason: string) => o.log(`service: a request on the agent door's MCP path from a peer that is no carrier gets the 404: ${reason}`),
    } : undefined;
    if (carrierRule && !gatewayCarrier) o.log("service: the agent door has no carrier: the MCP path does not serve");
    if (gatewayCarrier) o.log("service: the agent door has the carrier rule of the remote MCP path");
    // The blanket model's address rule with DNS (PageFetch's rule, fetch/address.ts): a navigation's host whose address is
    // private or loopback is refused before the bridge (board ab-4wh.3).
    const addressCheck = o.blanket?.addressCheck ?? (async (host: string) => { const r = await checkHost(host, systemResolve); return r.ok ? null : r.why; });
    const blanketDoor = blanketPart && blanketCarrier ? { transport: { send: (line: string, msg: Parameters<Carrier["fromModel"]>[1]) => blanketCarrier.fromModel(line, msg), bind: (to: Parameters<Carrier["bind"]>[0]) => blanketCarrier.bind(to) }, scope: () => (repoOn() ? null : blanketPart!.holder()), addressCheck } : undefined;
    const registry = profiles;
    const profileDoor = registry ? {
      of: profileOf, made: madeProfile, addressCheck: o.profiles?.addressCheck ?? addressCheck, none: (scope: string) => (unread(scope) ? UNREAD_TEXT : repoScope(scope) || (travelRouted(scope) && repoOn()) || (programsPart !== null && progScope(scope)) ? boxRefusal() : null),
      travelOnly: travelRouted,
      transport: (key: string) => { registry.of(key); const k = profileKits.get(key); if (!k) throw new Error("the profile has no link"); return k.link.transport; },
    } : undefined;
    // `sessions` (boards ab-4wh.9 to ab-4wh.11): the roots of every local session of the last set_sessions and of each
    // session that ended since; the relay's gate walks and compares the scopes with them at all times, on every service,
    // and each model's line still admits only its own scopes.
    const opened = await openAgentDoor({ address: o.agentDoor, gate, log: o.log, bridge: carrier ? { send: (line, msg) => carrier.fromModel(line, msg), bind: (to) => carrier.bind(to) } : undefined, tickets: mcp?.tickets, ...(jobScopes && o.triggeredJobs ? { remoteScopes: true } : {}), ...(blanketDoor ? { blanket: blanketDoor } : {}), sessions: () => state.contextRoots(), lease, controlOff: () => state.config?.control === false, liveScope: (scope) => state.liveScope(scope),
      ...(profileDoor ? { profiles: profileDoor } : {}),
      // C12, who connects to a program's scope: only beside the feature programs.
      ...(programsPart ? { programs: { is: progScope, check: (scope: string, peer: Peer, gone: AbortSignal) => programsPart!.admit(scope, peer, gone), done: (scope: string, answer: [number, string] | null) => programsPart!.done(scope, answer), recheck: (scope: string, peer: Peer) => programsPart!.recheck(scope, peer) } } : {}),
      ...(part ? { use: { stopping: () => part!.idleStopping || part!.startHolds, wake: doorWake } } : {}), ...(o.mergeGuard ? { mergeGuardHosts: o.mergeGuard.testHosts } : {}),
      ...(o.stage !== undefined ? { stage: o.stage } : {}), ...(gatewayCarrier ? { carrier: gatewayCarrier } : {}), ...(o.lists ? { watchFile: new TypeSecretTabs(o.lists.stateFolder) } : {}) });
    agent = opened;
    // The gate reads every session's roots again (board ab-4wh.9, the review's I1): a set_sessions or session_ended that
    // came while the agent door opened (the relay read the roots once, before its listen) found no relay for the state's
    // `sessionsChanged` hook. No connection is handled before this call: from the listen's callback to here only promise
    // continuations run (startRelay's return, openAgentDoor's return, this await), no I/O callback, so no accept and no
    // upgrade.
    opened.relay.sessionsChanged();
    // The input stage's paste (board ab-t30.19; C11, the paste): the X selection owner of the unit's own Xvfb only, and only
    // while the unit runs (xDisplay: the display that the unit started, with its own X authority file).
    if (part && process.platform === "linux") {
      const unit = part;
      clipboard = new XClipboard({ display: () => { const d = unit.unit.xDisplay(); return d ? { display: d.display, xauth: d.xauth } : null; }, log: o.log });
      opened.relay.model.setClipboard(clipboard);
    }
    // The input stage's files (board ab-t30.12.2; C11, files): each scope's own folder under the state folder's scope-files,
    // which this start removes with every file of an earlier run. Only with the stage on; with it off the start removes the
    // folder and makes none (review-135b N4).
    // The state folder (board ab-t30.27; C11, files): the receiver has access to local files, so the model refuses a client's
    // file path of the agent profile, of the stage's files, or of a folder that holds the state folder.
    if (o.unit) opened.relay.model.setStateFolder(new StateFolder(o.unit.paths.state));
    // Chrome's own copy of a remote scope's download (board ab-v16.94.7.8; C11, the remote scope's folder): the model removes
    // it from the agent profile's downloads folder, through its guard, at the end of its handling of the download.
    if (o.unit) opened.relay.model.setChromeDownloads(new ChromeDownloads(o.unit.paths.downloads));
    // C11, the job window: the shared Chrome's, with C4's job_cookies on its link.
    if (o.triggeredJobs && port) opened.relay.model.setJobWindow(jobWindowPort((tab, domain) => port.job("job_cookies", { tab, domain }, JOB_END.waitMs), () => sharedWindows, () => part?.unit.macWindowSwitched() ?? null));
    // C11, the switches on the Mac: each agent's window of the relay gets the place and size that the switches gave.
    if (darwin && part) opened.relay.model.setWindowBounds(() => part!.unit.macWindowBounds());
    // On the Mac a case twin's first write waits for the removal of the other's folder (board ab-v16.94.26).
    if (o.unit && opened.relay.model.stageOn) opened.relay.model.setFiles(scopeFiles = await ScopeFiles.open(o.unit.paths.state, darwin));
    else if (o.unit) await ScopeFiles.clear(o.unit.paths.state);
    if (scopeFiles) for (const m of profileModels.values()) if (m.stageOn) m.setFiles(scopeFiles);
    // The blanket model (board ab-4wh.3): the same guards of the state folder and the stage's files, the same clipboard
    // (one display), and Chrome's own downloads in the blanket folder's HOME. No sign-in act, no payment, no PageFetch.
    const bm = opened.relay.blanketModel;
    if (bm && B) {
      if (o.unit) bm.setStateFolder(new StateFolder(o.unit.paths.state));
      bm.setChromeDownloads(new ChromeDownloads(B.downloads));
      if (scopeFiles && bm.stageOn) bm.setFiles(scopeFiles);
      if (clipboard) bm.setClipboard(clipboard);
    }
    // The sign-in act (stage 1e part 2, board ab-v16.97.4): with the stored sign-ins, the native link, the lists and the
    // Chrome unit. The model then answers AgentBrowser.signIn and signIns, and the MCP path serves browser_sign_in and
    // browser_sign_ins for a local admission (board ab-v16.97.5); without them the model refuses both methods, and the MCP
    // path lists neither tool (C11).
    if (signIns && link && port && stage1c && part) {
      const model = opened.relay.model, lists = stage1c;
      model.setSignIns(act = new SignInAct({
        model: model.actPort(),
        receiver: { features: () => port.features(), request: (op, body, ms) => port.act(op, body, ms) },
        store: signIns.store,
        // The Mac's act window stays on the screen (board ab-v16.97.15): no X move there.
        screen: actScreen(darwin, {
          display: () => { const d = part?.unit.xDisplay(); return d && d.size ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; },
          xdotool: L!.xdotool !== undefined ? L!.xdotool : which("xdotool"),
        }),
        move: { move: (payload) => lists.moveSignIn(payload) },
        emit: (ev) => signIns.emitEvent(ev),
        log: o.log,
        repoOf: (scope) => state.repoOf(scope),
        lock: windowLock,
        ...(o.logActWindow ? { actWindow: (w: number) => o.log(`sign-in: test: the act window ${w}`) } : {}),
      }));
      // C11, type_secret: Linux only, until the Mac has a check of its rule 8.
      if (process.platform === "linux") typeSecret = new TypeSecret({ model: model.typePort(), store: signIns.store, log: o.log });
    }
    // The payment act (board ab-sta.7; --card-pay): with the stored sign-ins' payment requests, the native link, the lists
    // and the Chrome unit, as the sign-in act. The preparation holds the one private window (the lock of the sign-in act
    // and PageFetch); the receiver's channel main takes the pay act's requests (C4).
    if (o.payAct && signIns?.pay && link && port && stage1c && part) {
      const ap = opened.relay.model.actPort();
      const receiver = { features: () => port.features(), request: (op: "act_rules" | "pay_cookies_copy" | "pay_merchant_block" | "act_end", body: Record<string, unknown>, ms: number) => port.act(op, body, ms) };
      const screen = xScreen({
        display: () => { const d = part?.unit.xDisplay(); return d && d.size ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; },
        xdotool: L!.xdotool !== undefined ? L!.xdotool : which("xdotool"),
      });
      payPort = ap;
      payPrep = new PayPrepare({ model: ap, receiver, screen, lock: checkoutLock(checkoutTurn, windowLock), log: o.log, ...payExtra, ...payApis });
      payActor = new PayAct({ model: ap, log: o.log, ...payExtra });
    }
    // PageFetch (board ab-v16.102; C11, PageFetch): with the native link and the Chrome unit, on Linux (the Mac follows
    // with the Mac service), on its own: not through the stored sign-ins part. Its window stays off the screen at the X
    // level, as the act's window. Without it the MCP path lists no PageFetch, and a call gets the allow list's -32601.
    if (fetchOn && port && part) {
      const unit = part;
      pageFetch = new PageFetch({
        model: opened.relay.model.actPort(),
        receiver: { features: () => port.features(), request: (_op, body, ms) => port.fetchEnd(body, ms) },
        lock: windowLock,
        screen: xScreen({
          display: () => { const d = unit.unit.xDisplay(); return d && d.size ? { display: `:${d.display}`, xauth: d.xauth, size: { width: d.size[0], height: d.size[1] } } : null; },
          xdotool: L!.xdotool !== undefined ? L!.xdotool : which("xdotool"),
        }),
        log: o.log,
        ...(o.pageFetch?.admit ? { admit: o.pageFetch.admit } : {}),
      });
    }
  } catch (e) { state.stopParts(); travelSignIns.clearAll(); serving?.stop(); travelPay?.stop(); await control.stop(); await link?.stop(); await blanketLink?.stop(); await profiles?.shutdown(); closeSessions(); giveBack?.close(); throw e; }
  const door = agent;
  // C10: the carrier's deadlines, each second.
  const expire = carrier ? setInterval(() => { carrier.expire(); blanketCarrier?.expire(); for (const k of profileKits.values()) k.link.carrier.expire(); }, 1000) : null;
  expire?.unref();
  if (part) await part.begin().catch((e) => { closeSessions(); giveBack?.close(); throw e; });
  o.log(`service: ready (pid ${process.pid}; ${part ? `the Chrome unit runs${link ? ", with the native link" : ""}` : "stage 1a: no Chrome"})`);
  let stopping: Promise<void> | undefined;
  return {
    control, agent: door, state, part, link, carrier, mcp, cookies: cookieGuard, lease, jobs, lost: owner ? owner.lost : new Promise<string>(() => {}),
    blanket: blanketPart && blanketChrome && blanketLink && blanketCarrier ? { part: blanketPart, chrome: blanketChrome, link: blanketLink, carrier: blanketCarrier } : null,
    travel: { origin, part: travelPart, key: travelKey, carrier: travelCarrier, signIns: travelSignIns },
    profiles: profiles && repoPart && profileSeeds ? { registry: profiles, part: repoPart, kit: (key: string) => profileKits.get(key) ?? null, seeds: profileSeeds, guard: (key: string) => guardOf(key) } : null,
    stop: () => stopping ??= (async () => {
      const begun = performance.now();
      state.stopParts();
      travelPay?.stop();
      travelSignIns.clearAll();
      serving?.stop();
      sharedWindows?.stop();
      jobsWindows?.stop();
      // C12, the session cookies on disk: the profiles' and the shared profile's writes before any Chrome stops, the
      // blanket Chrome's too; the shared profile's Chrome stays running.
      await writesBeforeStop(profiles, sharedKeep);
      // The blanket Chrome is no one's after the service: it stops, and <state>/blanket goes (C12; board ab-4wh.3).
      await blanketPart?.shutdown();
      await profiles?.shutdown(shutdownWait({ darwin, exitTimeoutS: o.exitTimeoutS, elapsedMs: performance.now() - begun }));
      closeSessions();
      for (const g of profileGuards.values()) g.stop();
      await mcp?.close();
      if (expire) clearInterval(expire);
      if (travelTimer) clearInterval(travelTimer);
      keepAwake?.close();
      await part?.stop();
      await control.stop();
      // The model's last bridge.attachNew [false] goes to the receiver before the link closes (C10).
      await door.stop();
      for (const p of profileOrigins.values()) p.flush();
      clipboard?.close();
      for (const c of profileClips.values()) c.close();
      await link?.flush(500);
      carrier?.stop();
      await link?.stop();
      blanketCarrier?.stop();
      await blanketLink?.stop();
      for (const k of profileKits.values()) k.link.carrier.stop();
      o.log("service: stopped");
    })().finally(() => giveBack?.close()),
  };
}
