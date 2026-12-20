// `agent-browser relay --socket <path>`: agent mode's CDP endpoint (contract C11 in chrome-extension's
// docs/protocol.md, the master). The agentwatch daemon starts it with the agent Chrome's unit. Its standard input
// and output carry the bridge (C10), one JSON object per line; its standard error is the log. Clients connect to
// ws+unix://<socket>:/devtools/browser/<scope>. When standard input ends, the relay closes every connection, removes
// its socket and ends. It is the only way to drive the agent browser (board ab-v16.9.3: the CDP proxy is gone). With --peer-check
// (peer.ts; board ab-v16.51) the relay admits a connection only from a process of its scope's agentwatch session.

import { createServer, STATUS_CODES, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { chmodSync, rmSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Duplex, Readable, Writable } from "node:stream";
import { WebSocketServer, type ServerOptions } from "ws";
import { socketAlive } from "../cdp.ts";
import { Bridge, MAX_REQUEST, type BridgeRequest } from "./bridge.ts";
import { CLOSE, Model, NOT_READY } from "./model.ts";
import { PEER_UNREAD, PeerGate, sessionRefusal, startPeerCheck, type Peer } from "./peer.ts";
import { REMOTE_SCOPE, SCOPE, type Root, type Roots } from "./scopes.ts";
import { leaseCloseReason, leaseRefusal, type RelayLease } from "./lease.ts";
import type { StageClipboard, StageFiles } from "./stage.ts";
import type { WatchFile } from "./secret-hide.ts";
import { ticketOf } from "../service/mcp/ticket.ts";
import { MAX_RESULT } from "../service/link/carrier.ts";

export { SCOPE };
export const NOT_FOUND = "Not found. Connect a CDP client to /devtools/browser/<scope>.";
export const FROM_PAGE = "A web page cannot connect to the agent browser.";
/** C11's 403 of a remote scope (stage 5 T2, board ab-v16.94.7.3): no CDP path but the MCP's own ticket connection. */
export const REMOTE_ONLY_MCP = "A session of another box reaches this agent browser only through its MCP.";
/** C11, the control-off rule. */
export const CONTROL_OFF = "The agent browser is off: the operator turned agent control off.";
/** C12, the start needs a site. */
export const NO_SITES = "The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.";
/**
 * The most bytes that the relay holds for one client (C11, when a connection ends): twice the link's largest answer
 * (MAX_RESULT, C10), so that one such answer never closes a client that reads.
 */
export const MAX_BUFFERED = 2 * MAX_RESULT;
/**
 * ws's close timer (C11, when a connection ends): it starts at each close, and the close frame waits behind the bytes
 * that the client does not read; ws's default holds them for 30 s.
 */
export const CLOSE_WAIT_MS = 5000;

/**
 * `windowPerPage`: one window per page (the model's default: Linux only). `unfocusedFirstWindow`: a new tab of a Chrome
 * with no normal window opens in a window that takes no focus (the model's default: the Mac only). `peerCheck`: true
 * runs the peer check with its self-test (--peer-check); the tests give a gate of their own, with a fake reader.
 */
export type RelayOptions = { socket: string; input: Readable; output: Writable; log: (line: string) => void; maxRequest?: number; downloadWaitMs?: number; windowPerPage?: boolean; unfocusedFirstWindow?: boolean; peerCheck?: boolean | PeerGate;
  /** Tests only: MAX_BUFFERED and CLOSE_WAIT_MS. */
  maxBuffered?: number;
  closeWaitMs?: number;
  /** The input stage's build switch (stage.ts): the tests' option; with none, the switch (on since board ab-t30.24). */
  stage?: boolean;
  /** Tests only: the model's RELAY_SLOW_CALL_MS. */
  slowCallMs?: number;
  /** C13: the model takes remote scopes also with no tickets (a job's scope `jobs/<kind>`, whose only connection is the service's own). */
  remoteScopes?: boolean;
  /** The models apply a line's `addresses` (C4; scopes.ts, parseScopes): the service's relay; never the relay of `agent-browser relay`. */
  addresses?: boolean;
  /** The model's random source (the tests: a seeded one, so that the stage's draws are the same in each run). */
  random?: () => number;
  /** The clipboard of the stage's paste (board ab-t30.19): the service's own display's owner, or the live rows' door (cli.ts). */
  clipboard?: StageClipboard | null;
  /** The scopes' folders of the stage's files (board ab-t30.12.2): the live rows' door (cli.ts); the service sets its own later. */
  files?: StageFiles | null;
  /**
   * The service's in-process bridge (stage 1b part 2 of the self-contained agent browser, board ab-v16.94.9): with it the
   * relay's model sends its requests to `transport.send` and takes the answers and the daemon's lines from the handlers
   * that `transport.bind` gets, in place of the standard output and input lines; `input` and `output` are then unused.
   */
  transport?: RelayTransport;
  /**
   * The service's MCP tickets (stage 1d part 2b of the self-contained agent browser, board ab-v16.94.5): a connection
   * from the service's own pid (`pid`) is admitted only with a live one-time ticket of its scope in the query, in place
   * of the walk (C11, the MCP inside the service); a ticket from any other pid admits nothing.
   */
  tickets?: RelayTickets;
  /**
   * The service's start at a use (board ab-v16.94.11): an upgrade that step 4 refuses because the link is down or the
   * allowlist is not confirmed yet goes to `wake(scope, peer, ticket)`. The service first runs the checks that it can make
   * while Chrome is down (steps 5 to 8 from its own snapshot) and gives their answer at once; only an upgrade that would
   * pass every check but the link waits while the service starts Chrome; then the checks run again. While `stopping()`
   * (the service stops Chrome for lack of use, or a start of Chrome runs with its move of the agent extension: board
   * ab-v16.81), step 4 counts the link as down.
   */
  use?: RelayUse;
  /**
   * The merge guard's hosts beside GitHub's (board ab-v16.99; C11, the merge guard): only the service's --test gives one, a
   * *.localhost stand-in of GitHub for the live check. The relay of the old path never has one.
   */
  mergeGuardHosts?: readonly string[];
  /**
   * The carrier of the remote MCP path (stage 5 T4, board ab-v16.94.7.5; C11, the remote MCP path): only the service's,
   * and only with its switch on. With it the carrier rule runs at each accept; a plain request of a peer that the rule
   * admits goes to `request` (the remote admission), and its upgrade gets the 403. Every other peer is as without it.
   */
  carrier?: RelayCarrier;
  /**
   * The blanket Chrome (board ab-4wh.3): the service's second agent Chrome, with its own empty profile, for the one local
   * scope with the operator's blanket approval. The relay then has a second model on its own bridge (`transport`: the
   * blanket link's carrier), whose lines may give that scope "*" (scopes.ts). `scope()` names the blanket scope now, or
   * null: an upgrade of that scope reaches only the second model (its connections see only the blanket Chrome's tabs),
   * and no other scope ever reaches it. The peer check admits a scope only by its own model's line (the main line for
   * every scope but the blanket scope, the blanket line for the blanket scope only).
   */
  blanket?: { transport: RelayTransport; scope: () => string | null; addressCheck?: (host: string) => Promise<string | null> };
  /**
   * The repo profiles (C11, the repo profiles): a model for each profile key, on that profile's own link (`transport`),
   * made at the key's first use; `made` gets each new model. `of(scope)` names the scope's profile now, or null: the
   * main model (or the blanket model for the blanket scope). A scope reaches only the model of its profile, and the peer
   * check admits it only by that model's line. `none(scope)`: the 503 text of a scope that has no profile now (C11, a
   * scope with no profile), or null; such a scope gets it at step 4, waits for no start and reaches no model.
   */
  profiles?: { of: (scope: string) => string | null; transport: (key: string) => RelayTransport; made?: (key: string, model: Model) => void; addressCheck?: (host: string) => Promise<string | null>; none?: (scope: string) => string | null;
    /**
     * C11, the travel: true for a remote scope that only a travel's Chrome serves. With no travel (`of` gives null) such a scope
     * has no model: it reaches neither the main model, nor a repo profile's, nor the blanket model. A travel's key is
     * `t-` and 16 hex digits; its model parses the line's remote scopes with "*".
     */
    travelOnly?: (scope: string) => boolean };
  /**
   * The service's sessions (boards ab-4wh.9 and ab-4wh.10; C11, the peer check): the roots of every local session of the
   * service's last set_sessions, and of each session that ended since (board ab-4wh.11), by scope, and the roots of no
   * scope under NO_SCOPE (board ab-4wh.12: C12's context_roots, the Mac's dropped case twins). With or without the
   * blanket Chrome they stop the walk and count for the defensive root rules at all times, also while a line is not
   * there or does not carry them yet (a link down, a push that the receiver has not confirmed, a scope that the main line
   * leaves out), but they admit no connection (RootState.read's context). The service calls the relay's
   * `sessionsChanged()` after each change of them. The relay of `agent-browser relay` has none.
   */
  sessions?: () => Roots;
  lease?: RelayLease;
  /** C11, the control-off rule. */
  controlOff?: () => boolean;
  /** C12, `uses`. */
  liveScope?: (scope: string) => boolean;
  /** C11, type_secret, a restart: the service's file of the watched tabs, for the main model only. */
  watchFile?: WatchFile;
  /**
   * C12's check of a program's scope (C11, a program's scope): only the service's, only with its feature `programs`. A
   * scope that `is` names (`prog.` in any letter case) takes the check right after step 3, at once, also while the relay is
   * not ready; it then reaches only its program's profile model (never the main or the blanket model), and the check takes
   * the place of the session check.
   */
  programs?: RelayPrograms };
/** See RelayOptions.programs. */
export type RelayPrograms = {
  is(scope: string): boolean;
  /**
   * The check and the program's own 503s: null admits the peer to steps 4, 5, 7 and 8 (and the start at a use); else the
   * answer. `gone` aborts when the connection's socket ends or closes (C12, the bound of the checks).
   */
  check(scope: string, peer: Peer, gone: AbortSignal): Promise<[number, string] | [503, string, number] | null>;
  /** The answer of a request that passed the check, null for its upgrade: then the hook that its connection's close calls, if any. */
  done(scope: string, answer: [number, string] | null): (() => void) | undefined;
  /** Right before the upgrade of a peer that passed the check: its refusal when the scope's item changed since, else null. */
  recheck?(scope: string, peer: Peer): [number, string] | null;
};
/** admit's mark of a program's scope after step 3: the check runs, then admit again with the program's flag. */
type ProgramMark = { program: string; peer: Peer };
const isMark = (a: unknown): a is ProgramMark => a !== null && typeof a === "object" && !Array.isArray(a) && Object.hasOwn(a, "program");
/** The carrier rule's verdict of a peer: the carrier (its pid), or why it is none. */
export type CarrierVerdict = { ok: true; pid: number } | { ok: false; reason: string };
/** The hook of the carrier's plain requests (src/service/mcp/remote.ts) and the carrier rule (src/service/admission.ts). */
export type RelayCarrier = {
  rule(socket: Socket): Promise<CarrierVerdict>;
  request(req: IncomingMessage, res: ServerResponse): void;
  /** A plain request on the MCP path (`/mcp` or below) of a peer that is no carrier: the rule's reason, for the log. */
  notCarrier?(reason: string): void;
};
/**
 * The service's start at a use: see RelayOptions.use. `wake` answers null (check again) or the answer to give at once
 * (the service's 403 or 503: the checks it made, the lease's 503 with its Retry-After in seconds, or a start that failed).
 */
export type RelayUse = { stopping(): boolean; wake(scope: string, peer: Peer | null, ticket: string | null): Promise<[number, string] | [503, string, number] | null> };
/** The agents' traffic on the endpoint (board ab-v16.94.11): see Relay.traffic. */
export type RelayTraffic = { agents: number; busy: number; quietFor: number };
/**
 * The blanket scope's texts of step 4 (C11, the blanket profile; board ab-4wh): its model's link is the blanket link. The
 * service's start at a use gives `old` for a blanket receiver whose hello has no feature `blanket`.
 */
export const BLANKET_NOT_READY = {
  link: "The agent browser is not ready: the blanket profile's extension is not connected.",
  old: "The agent browser is not ready: the blanket profile's extension is too old for the blanket profile.",
} as const;
/** The texts of step 4 for which an upgrade waits for the service's start at a use. */
const WAKES: ReadonlySet<string> = new Set([NOT_READY.link, NOT_READY.allowlist, BLANKET_NOT_READY.link]);
/** C11, the repo profiles: a profile's link whose receiver's hello has no `repo_scopes`. */
export const PROFILE_NOT_READY = {
  old: "The agent browser is not ready: this repo's extension is too old for per-repo profiles.",
} as const;
/**
 * Step 4's text of a scope's model: the blanket model's link or line that is not there names the blanket profile's
 * extension, and so does its receiver that is too old (C11, the readiness of a blanket scope: one of the two blanket
 * texts; board ab-4wh.7, the vectors' blanketTooOld).
 */
const stepFour = (model: Model, why: string): string => {
  if (!model.blanket) return why;
  if (why === NOT_READY.link || why === NOT_READY.allowlist) return BLANKET_NOT_READY.link;
  return why === NOT_READY.old ? BLANKET_NOT_READY.old : why;
};
/** C12's travel key: the key of a travel's profile on the serving box. */
const TRAVEL_KEY = /^t-[0-9a-f]{16}$/;
/** The ticket check of the service's MCP connections (src/service/mcp/ticket.ts). */
export type RelayTickets = { readonly pid: number; take(ticket: string, scope: string, peerPid: number): boolean };
/** The calls between the model and the service's carrier: the same messages as the stdio lines of C10, as objects. */
export type RelayTransport = {
  send(line: string, msg: BridgeRequest): void;
  bind(to: { answer(msg: { id?: unknown; ok?: unknown; data?: unknown; error?: unknown }): void; daemon(msg: unknown): void }): void;
};
/**
 * `traffic()` (board ab-v16.94.11), the main model's use: `agents`, its open connections that the walk admitted (an MCP's
 * own ticket connection is none); `busy`, the messages of those connections that the model handles now; `quietFor`, the
 * ms since the last such message came or ended (Infinity before one). Nothing of the model's own (its bridge calls, a
 * tab's events) and nothing of an MCP's own connection counts (review-120b O2), and nothing of the blanket model's
 * connections: they count only in `blanketTraffic` (board ab-4wh.24).
 */
export type Relay = { model: Model; closed: Promise<void>; stop: () => Promise<void>; peer: PeerGate | null; traffic: () => RelayTraffic;
  /** The blanket Chrome's model (RelayOptions.blanket), or null. */
  blanketModel: Model | null;
  /** The service's sessions or its blanket scope changed (RelayOptions.sessions): the gate reads its roots again. */
  sessionsChanged: () => void;
  /** The blanket model's own traffic, as `traffic` (an MCP's own connection is none: board ab-4wh.28). */
  blanketTraffic: () => RelayTraffic;
  /** The model of a repo profile (RelayOptions.profiles), made at the first call for its key; null without profiles. */
  profileModel: (key: string) => Model | null;
  /** A profile model's own traffic, as `traffic`. */
  profileTraffic: (key: string) => RelayTraffic;
  /** The time (ms since 1970-01-01T00:00:00Z on the box's clock) of the use that profileTraffic's quietFor counts from, or null before one. */
  profileUseAt: (key: string) => number | null;
  /** A travel's end (C12): its model stops and goes, with its line. */
  forgetProfile: (key: string) => void;
  closeForLease: (holder: string, untilMs: number) => number;
  scopeUses: () => Map<string, { cdp: number; calls: number; last: number | null }>;
  forgetScope: (scope: string) => void;
  /** C11, when a connection ends: `browser.control: false`. */
  closeForControlOff: () => number };

/**
 * The answer to a request that gets no connection, or the request's scope (and with the peer check the root that
 * admits it), in C11's order of the checks: (1) the Origin's 403; (2) the 404; (3) with the peer check, the 503 of a
 * failed self-test, else the peer's 403 of a peer that the relay could not read at the accept; (4) the "not ready"
 * 503s; with the peer check (5) the no-list 503 of a scope that the last line does not name, (6) the session check's
 * 403, (7) the no-list 503 of a named scope with no list; without it, the no-list 503 of a scope that the last line
 * gives no list. A browser's WebSocket always carries an Origin header. With `tickets` (the service), a connection from
 * the service's own pid passes step 6 only with a live ticket of its scope (C11, the MCP inside the service), and no
 * root admits it; each ticket in a request is gone after this check. A remote scope, `<box>/<session>` (stage 5 T2,
 * board ab-v16.94.7.3), has no CDP path: only the service's own pid with a live ticket of that scope (the MCP's browser
 * inside the service) passes; every other peer gets REMOTE_ONLY_MCP right after step 3 (with no peer check after step
 * 2; a relay with no tickets has no own pid), and the own pid with no such ticket gets it at step 6. A remote scope is
 * its own scope: a local scope with its box part's name never matches it.
 */
function admit(req: IncomingMessage, modelOf: (scope: string) => Model | null, gate: PeerGate | null, tickets?: RelayTickets, use?: RelayUse, carrier?: number, controlOff?: () => boolean, noProfile?: (scope: string) => string | null, program?: { is: (scope: string) => boolean; passed: boolean }): { scope: string; root: Root | null; own?: true; model: Model } | [number, string] | [number, string, string] | ProgramMark {
  if (req.headers.origin !== undefined) return [403, FROM_PAGE];
  const m = /^\/devtools\/browser\/(.*)$/.exec(new URL(req.url ?? "/", "http://relay").pathname);
  if (req.method !== "GET" || !m || !(SCOPE.test(m[1]) || REMOTE_SCOPE.test(m[1]))) return [404, NOT_FOUND];
  const scope = m[1];
  // C12, a program's scope (C11, a program's scope): its check comes right after step 3, at once, also while the relay
  // is not ready; once it passed, the scope takes steps 4, 5, 7 and 8 with no session check.
  const prog = program !== undefined && program.is(scope);
  if (prog && !program.passed) {
    // Steps 2 and 3 as for each scope: a scope of the remote shape gets the remote scope's 403 there.
    const remote = REMOTE_SCOPE.test(scope);
    if (carrier !== undefined) return [403, remote ? REMOTE_ONLY_MCP : sessionRefusal(carrier)];
    if (!gate) return remote ? [403, REMOTE_ONLY_MCP] : [503, NOT_READY.noList];
    if (gate.failed !== null) return [503, NOT_READY.cannotRead];
    const peer = gate.peerOf(req.socket);
    if (!peer) return [403, PEER_UNREAD];
    if (remote && (!tickets || peer.pid !== tickets.pid)) return [403, REMOTE_ONLY_MCP];
    return { program: scope, peer };
  }
  // The model of the scope (board ab-4wh.3): the blanket scope's is the blanket Chrome's, each other scope's the main one.
  // With repo profiles, a scope of a profile gets that profile's model (C11, the repo profiles).
  const model = modelOf(scope);
  // A scope of a profile whose model cannot be had reaches no other model.
  if (model === null) return [503, NOT_READY.noList];
  const remote = REMOTE_SCOPE.test(scope);
  // The carrier (stage 5 T4; C11, the remote MCP path) gets no CDP path: T2's 403 for a remote scope, the session's 403 for a local one.
  if (carrier !== undefined) return [403, remote ? REMOTE_ONLY_MCP : sessionRefusal(carrier)];
  if (remote && !gate) return [403, REMOTE_ONLY_MCP];
  // Step 4, with the scope for the service's start at a use (a stop by use that runs counts as a link that is down).
  const notReady = () => (controlOff?.() ? CONTROL_OFF : null) ?? noProfile?.(scope) ?? model.notReady() ?? (use?.stopping() ? NOT_READY.link : null);
  if (!gate) {
    const why = notReady();
    if (why) return [503, stepFour(model, why), scope];
    return model.noList(scope) ? [503, NOT_READY.noList] : { scope, root: null, model };
  }
  if (gate.failed !== null) return [503, NOT_READY.cannotRead];
  const peer = gate.peerOf(req.socket);
  if (!peer) return [403, PEER_UNREAD];
  if (remote && (!tickets || peer.pid !== tickets.pid)) return [403, REMOTE_ONLY_MCP];
  const why = notReady();
  if (why) return [503, stepFour(model, why), scope];
  if (!model.named(scope)) return [503, NOT_READY.noList];
  if (prog) return model.noList(scope) ? [503, NOT_READY.noList] : { scope, root: null, model };
  if (tickets) {
    const ticket = ticketOf(req.url ?? "");
    const ticketOk = ticket !== null && tickets.take(ticket, scope, peer.pid);
    if (peer.pid === tickets.pid) {
      if (!ticketOk) return [403, remote ? REMOTE_ONLY_MCP : sessionRefusal(peer.pid)];
      return model.noList(scope) ? [503, NOT_READY.noList] : { scope, root: null, own: true, model };
    }
  }
  const root = gate.check(scope, peer);
  if (!root) return [403, sessionRefusal(peer.pid)];
  return model.noList(scope) ? [503, NOT_READY.noList] : { scope, root, model };
}

export async function startRelay(o: RelayOptions): Promise<Relay> {
  if (Buffer.byteLength(o.socket) > 103) throw new Error(`the socket path is longer than 103 bytes: ${o.socket}`);
  if (await socketAlive(o.socket)) throw new Error(`a relay already serves ${o.socket}`);
  rmSync(o.socket, { force: true });
  // The peer check's self-test runs before the endpoint socket listens (C11). A failed one fails closed: the relay
  // still serves, and each upgrade gets the 503 of step 3.
  const gate = o.peerCheck instanceof PeerGate ? o.peerCheck : o.peerCheck ? await startPeerCheck(o.socket, o.log) : null;
  const bridge = new Bridge(o.transport ? (line, msg) => o.transport!.send(line, msg) : (line) => { o.output.write(`${line}\n`); }, { maxRequest: o.maxRequest });
  // The blanket Chrome's model (board ab-4wh.3): each model's line admits only its own scopes, the main line every scope
  // but the blanket scope and the blanket line the blanket scope only, read with the blanket scope of now. Without the
  // blanket Chrome the main line admits as it is. The roots of every local session of the service (o.sessions; boards
  // ab-4wh.9 and ab-4wh.10), with or without the blanket Chrome, stop the walk and count for the defensive root rules at
  // all times, so a line that is not there or does not carry a session's roots (a link down, a push not confirmed yet, a
  // scope that the main line leaves out) leaves none of them out: a process of a nested session whose roots the service
  // holds, or under a root that two such sessions name, never passes as another scope. The daemon sends no item for a
  // launch name that two live sessions share, but it sends their roots in set_sessions' context_roots, and the service
  // gives them under NO_SCOPE (peer.ts; C12; board ab-4wh.12): they stop the walk too, and admit nothing.
  const blanket = o.blanket, profiles = o.profiles;
  /** A scope's profile key, null for none, or undefined when `of` threw: such a scope reaches no model. */
  const profileOf = (scope: string): string | null | undefined => {
    if (!profiles) return null;
    try { return profiles.of(scope); } catch (e) { o.log(`relay: the profile of a scope cannot be read (${(e as Error).message})`); return undefined; }
  };
  let mainLine: Roots = new Map(), blanketLine: Roots = new Map();
  const profileLines = new Map<string, Roots>();
  const gateRoots = () => {
    if (!gate) return;
    const context = o.sessions?.() ?? new Map();
    if (!blanket && !profiles) { gate.setRoots(mainLine, context); return; }
    const b = blanket?.scope() ?? null;
    const keyOf = (scope: string) => (scope === b ? null : profileOf(scope));
    const own = new Map([...mainLine].filter(([scope]) => scope !== b && keyOf(scope) === null));
    for (const [key, line] of profileLines) for (const [scope, roots] of line) if (keyOf(scope) === key) own.set(scope, roots);
    const held = b === null ? undefined : blanketLine.get(b);
    if (b !== null && held) own.set(b, held);
    gate.setRoots(own, context);
  };
  const onRoots = (roots: Roots, own: boolean) => {
    if (own) blanketLine = roots; else mainLine = roots;
    gateRoots();
  };
  const modelOpts = { downloadWaitMs: o.downloadWaitMs, windowPerPage: o.windowPerPage, unfocusedFirstWindow: o.unfocusedFirstWindow, peerCheck: gate !== null, remoteScopes: o.tickets !== undefined || o.remoteScopes === true, addresses: o.addresses === true,
    ...(o.stage !== undefined ? { stage: o.stage } : {}), ...(o.random ? { random: o.random } : {}), ...(o.clipboard ? { clipboard: o.clipboard } : {}),
    ...(o.files ? { files: o.files } : {}), ...(o.mergeGuardHosts ? { mergeGuardHosts: o.mergeGuardHosts } : {}), ...(o.slowCallMs !== undefined ? { slowCallMs: o.slowCallMs } : {}) };
  const model = new Model(bridge, o.log, { ...modelOpts, onRoots: (roots) => onRoots(roots, false), ...(o.watchFile ? { watchFile: o.watchFile } : {}) });
  const blanketBridge = blanket ? new Bridge((line, msg) => blanket.transport.send(line, msg), { maxRequest: o.maxRequest }) : null;
  // A remote scope is never a blanket scope (C12: "blanket" of a remote item is ignored), so the blanket model has none.
  const blanketModel = blanket && blanketBridge ? new Model(blanketBridge, (line) => o.log(`blanket: ${line}`), { ...modelOpts, remoteScopes: false, blanket: true, onRoots: (roots) => onRoots(roots, true), inputLock: model.stageLock,
    ...(blanket.addressCheck ? { addressCheck: blanket.addressCheck } : {}) }) : null;
  let ended = false;
  const profileModels = new Map<string, Model>();
  /** A hook that throws reads as true: a remote scope never falls back to the main model. */
  const travelOnly = (scope: string): boolean => {
    if (!profiles?.travelOnly) return false;
    try { return profiles.travelOnly(scope); } catch (e) { o.log(`relay: the travel of a scope cannot be read (${(e as Error).message})`); return true; }
  };
  const profileModel = (key: string): Model | null => {
    if (!profiles) return null;
    const had = profileModels.get(key);
    if (had || ended) return had ?? null;
    let m: Model | null = null;
    try {
      const t = profiles.transport(key);
      const b = new Bridge((line, msg) => t.send(line, msg), { maxRequest: o.maxRequest });
      const travel = TRAVEL_KEY.test(key);
      const made = new Model(b, (line) => o.log(`profile ${key}: ${line}`), { ...modelOpts, profile: true, ...(travel ? { travel, remoteScopes: true } : {}), onRoots: (roots) => { profileLines.set(key, roots); gateRoots(); },
        ...(profiles.addressCheck ? { addressCheck: profiles.addressCheck } : {}) });
      m = made;
      t.bind({ answer: (msg) => b.answer(msg), daemon: (msg) => { if (msg && typeof msg === "object") made.onDaemon(msg); } });
      profiles.made?.(key, made);
    } catch (e) {
      o.log(`relay: the model of the profile ${key} cannot be made (${(e as Error).message})`);
      m?.stop();
      return null;
    }
    profileModels.set(key, m);
    return m;
  };
  const programs = o.programs;
  const modelOf = (scope: string): Model | null => {
    // A program's scope reaches only its program's profile model (C12, the routing).
    if (programs?.is(scope)) { const key = profileOf(scope); return typeof key === "string" ? profileModel(key) : null; }
    if (blanketModel && scope === blanket!.scope()) return blanketModel;
    const key = profileOf(scope);
    if (key === undefined) return null;
    if (key === null && REMOTE_SCOPE.test(scope) && travelOnly(scope)) return null;
    return key === null ? model : profileModel(key);
  };
  // The gate's first roots: the service's sessions may have come before the agent door opened (ab-4wh.9, ab-4wh.10).
  gateRoots();
  const maxPayload = o.maxRequest ?? MAX_REQUEST;
  const maxBuffered = o.maxBuffered ?? MAX_BUFFERED;
  /** A scope with no profile now: its 503 text, or null. A hook that throws gives the no-list 503 (no model). */
  const noProfile = profiles?.none ? (scope: string): string | null => {
    try { return profiles.none!(scope); } catch (e) { o.log(`relay: the profile of a scope cannot be read (${(e as Error).message})`); return NOT_READY.noList; }
  } : undefined;

  const programOf = (passed: boolean) => (programs ? { is: (scope: string) => programs.is(scope), passed } : undefined);
  /** A refusal of a program's check (its own 503s carry a Retry-After). */
  const checked = (scope: string, peer: Peer, socket: Duplex): Promise<[number, string] | [503, string, number] | null> => {
    // An upgrade's socket that Node's server handed over is half-open: a client that leaves shows only its end, no close.
    const left = new AbortController();
    const leave = () => left.abort();
    socket.once("end", leave).once("close", leave);
    return programs!.check(scope, peer, left.signal)
      .catch((e) => { o.log(`relay: the check of a program's scope failed (${(e as Error).name})`); return [403, PEER_UNREAD] as [number, string]; })
      .finally(() => { socket.off("end", leave).off("close", leave); });
  };
  const plain = (req: IncomingMessage, res: ServerResponse, program?: string) => {
    // Only the WebSocket upgrade gets a connection.
    const a = admit(req, modelOf, gate, o.tickets, o.use, undefined, o.controlOff, noProfile, programOf(program !== undefined));
    if (isMark(a)) {
      void checked(a.program, a.peer, req.socket).then((r) => {
        if (r === null) { plain(req, res, a.program); return; }
        res.writeHead(r[0], { "Content-Type": "text/plain", ...(r.length === 3 ? { "Retry-After": String(r[2]) } : {}) }).end(r[1]);
      });
      return;
    }
    const held = Array.isArray(a) ? null : leaseRefusal(o.lease, a.scope);
    if (held) { if (program !== undefined) programs!.done(program, [503, held.body]); res.writeHead(503, { "Content-Type": "text/plain", "Retry-After": String(held.retryAfter) }).end(held.body); return; }
    const [status, body] = Array.isArray(a) ? a : [404, NOT_FOUND];
    if (program !== undefined) programs!.done(program, [status, body]);
    res.writeHead(status, { "Content-Type": "text/plain" }).end(body);
  };
  // The carrier rule's verdict of each connection, read at its accept (stage 5 T4): only with the carrier's switch on.
  const carrier = o.carrier;
  const verdicts = new WeakMap<object, Promise<CarrierVerdict>>();
  const verdictOf = (socket: object): Promise<CarrierVerdict> => verdicts.get(socket) ?? Promise.resolve({ ok: false, reason: "no carrier rule ran for this connection" });
  // With the carrier, a request with no Host header gets the remote path's 403 (or the endpoint's 404), not Node's 400.
  const http = createServer(carrier ? { requireHostHeader: false } : {}, (req, res) => {
    if (!carrier) { plain(req, res); return; }
    void verdictOf(req.socket).then((v) => {
      if (v.ok) { carrier.request(req, res); return; }
      if (/^\/mcp(\/|\?|$)/.test(req.url ?? "")) carrier.notCarrier?.(v.reason);
      plain(req, res);
    });
  });
  // A longer client message closes its connection with 1009.
  // ws 8.23 takes closeTimeout; @types/ws 8.18 does not name it, so the options are no object literal at the call.
  const wsOptions = {
    noServer: true, perMessageDeflate: false, maxPayload, closeTimeout: o.closeWaitMs ?? CLOSE_WAIT_MS,
  } satisfies ServerOptions & { closeTimeout: number };
  const wss = new WebSocketServer(wsOptions);
  // The peer read, at each accept, before the relay reads the request (C11, step 3).
  if (gate) http.on("connection", (socket) => gate.accept(socket));
  // The carrier rule, at each accept, before the relay reads the request: a rule that throws admits no carrier.
  if (carrier) http.on("connection", (socket: Socket) => { verdicts.set(socket, carrier.rule(socket).catch((e) => ({ ok: false as const, reason: `the carrier rule failed (${(e as Error).message})` }))); });
  // Each model's agents' traffic, apart from every other model's: see Relay.traffic.
  type Count = { agents: number; busy: number; last: number | null; at: number | null };
  const counts = new Map<Model, Count>();
  const countOf = (m: Model): Count => { let c = counts.get(m); if (!c) counts.set(m, c = { agents: 0, busy: 0, last: null, at: null }); return c; };
  const now = () => performance.now();
  const trafficOf = (m: Model | null | undefined): RelayTraffic => {
    const c = m ? counts.get(m) : undefined;
    return c ? { agents: c.agents, busy: c.busy, quietFor: c.last === null ? Infinity : now() - c.last } : { agents: 0, busy: 0, quietFor: Infinity };
  };
  const byScope = new Map<string, { cdp: number; last: number | null }>();
  /** The upgrades that wait for the service's start at a use: the relay's stop ends them. */
  const waiting = new Set<{ destroy(): void }>();
  http.on("upgrade", (req, socket, head) => {
    if (!carrier) { upgraded(req, socket, head); return; }
    // The carrier's upgrade gets the 403 (stage 5 T4): the carrier rule's verdict first.
    socket.on("error", () => {});
    waiting.add(socket);
    void verdictOf(req.socket).then((v) => { waiting.delete(socket); upgraded(req, socket, head, v.ok ? v.pid : undefined); });
  });
  function upgraded(req: IncomingMessage, socket: Duplex, head: Buffer, carrierPid?: number, program?: string): void {
    const a = admit(req, modelOf, gate, o.tickets, o.use, carrierPid, o.controlOff, noProfile, programOf(program !== undefined));
    // C12, a program's scope: its check waits for the service manager's query; then the same upgrade goes on with it passed.
    if (isMark(a)) {
      socket.on("error", () => {});
      waiting.add(socket);
      void checked(a.program, a.peer, socket).then((r) => {
        waiting.delete(socket);
        if (r !== null) { upgrade(r); return; }
        if (ended || socket.destroyed) { gate?.release(socket); socket.destroy(); return; }
        upgraded(req, socket, head, undefined, a.program);
      });
      return;
    }
    // The service's start at a use (board ab-v16.94.11): the service's own checks answer at once; an upgrade that passes
    // them waits, then the checks run again.
    if (o.use && Array.isArray(a) && a.length === 3 && WAKES.has(a[1])) {
      const again = () => { const b = admit(req, modelOf, gate, o.tickets, o.use, undefined, o.controlOff, noProfile, programOf(program !== undefined)); return isMark(b) ? [503, NOT_READY.noList] as [number, string] : b; };
      // Node's server takes its error handler off an upgraded socket: a client's reset during the wait must not throw.
      socket.on("error", () => {});
      waiting.add(socket);
      void o.use.wake(a[2], gate?.peerOf(req.socket) ?? null, ticketOf(req.url ?? "")).then((r) => upgrade(r ?? again()), () => upgrade(again()));
      return;
    }
    upgrade(a);
    function upgrade(a: Exclude<ReturnType<typeof admit>, ProgramMark> | [503, string, number]): void {
      // The check runs once, at the upgrade: the peer's pidfd closes now, in every path.
      waiting.delete(socket);
      const peer = gate?.peerOf(req.socket) ?? null;
      gate?.release(socket);
      if (ended || socket.destroyed) { socket.destroy(); return; }
      const refuse = (status: number, body: string, extra = "") => {
        if (program !== undefined) programs!.done(program, [status, body]);
        socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Type: text/plain\r\n${extra}Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      };
      if (Array.isArray(a)) { refuse(a[0], a[1], typeof a[2] === "number" ? `Retry-After: ${a[2]}\r\n` : ""); return; }
      const held = leaseRefusal(o.lease, a.scope);
      if (held) { refuse(503, held.body, `Retry-After: ${held.retryAfter}\r\n`); return; }
      const changed = program !== undefined && peer !== null ? programs!.recheck?.(program, peer) ?? null : null;
      if (changed) { refuse(changed[0], changed[1]); return; }
      wss.handleUpgrade(req, socket, head, (ws) => {
        const closed = program !== undefined ? programs!.done(program, null) : undefined;
        if (closed) ws.once("close", closed);
        // Local (C11, the sign-in act's check 1): the agent door is a Unix socket of this user, admitted by its checks above; a
        // connection with the MCP's ticket has its MCP session's admission, which is local (the MCP port's uid check, walk
        // and token). A remote scope's connection (stage 5 T2) is the MCP's own for a session of another box: remote.
        // The model that admitted it (board ab-4wh.3: the blanket scope's is the blanket Chrome's).
        const model = a.model;
        const conn = model.open(a.scope, { send: (text) => {
          if (ws.readyState !== ws.OPEN) return;
          if (ws.bufferedAmount + Buffer.byteLength(text) > maxBuffered) unread(); else ws.send(text);
        }, close: (code, reason) => ws.close(code, reason) }, a.root, REMOTE_SCOPE.test(a.scope) ? "remote" : "local");
        function unread(): void {
          o.log(`relay: connection ${conn.id}: its client did not read its replies; the relay closes it`);
          ws.close(...CLOSE.unread);
          // Not at once: a send can come from inside a loop of the model over this connection's sessions.
          queueMicrotask(() => { void model.close(conn); });
        }
        // An agent's connection counts by being open and by its messages; an MCP's own ticket connection not at all (its
        // tool calls count on the MCP path; its Playwright sends commands of its own, for example at a child target).
        const agent = !a.own;
        const count = agent ? countOf(model) : null;
        if (count) count.agents++;
        let mine: { cdp: number; last: number | null } | null = null;
        if (agent && (o.liveScope?.(a.scope) ?? true)) {
          mine = byScope.get(a.scope) ?? { cdp: 0, last: null };
          byScope.set(a.scope, mine);
          mine.cdp++;
          mine.last = Date.now();
        }
        const touch = () => { if (mine) mine.last = Date.now(); };
        ws.once("close", () => { if (count) count.agents--; if (mine) mine.cdp--; });
        ws.on("message", (data) => {
          let msg: unknown;
          try { msg = JSON.parse(String(data)); } catch { o.log(`relay: a message of ${String(data).length} bytes is not JSON`); return; }
          touch();
          if (!count) { void model.onMessage(conn, msg).finally(touch); return; }
          count.busy++;
          count.last = now(); count.at = Date.now();
          void model.onMessage(conn, msg).finally(() => { count.busy--; count.last = now(); count.at = Date.now(); touch(); });
        });
        // A message above MAX_REQUEST: ws closes the connection with 1009 and reports it here.
        ws.on("error", (e) => o.log(`relay: connection ${conn.id}: ${e.message}`));
        ws.on("close", () => { void model.close(conn); });
      });
    }
  }

  // The socket is created private: no moment exists in which another user could connect to it.
  const umask = process.umask(0o077);
  try { await new Promise<void>((resolve, reject) => { http.once("error", reject); http.listen(o.socket, resolve); }); }
  finally { process.umask(umask); }
  chmodSync(o.socket, 0o600);
  const inode = statSync(o.socket).ino;

  const traffic = (): RelayTraffic => trafficOf(model);
  const scopeUses = () => new Map([...byScope].map(([scope, e]) => [scope, { cdp: e.cdp, calls: 0, last: e.last }]));
  const forgetScope = (scope: string) => { byScope.delete(scope); };
  const forgetProfile = (key: string) => {
    const m = profileModels.get(key);
    profileModels.delete(key);
    profileLines.delete(key);
    m?.stop();
    gateRoots();
  };
  const models = () => [model, ...(blanketModel ? [blanketModel] : []), ...profileModels.values()];
  const closeForLease = (holder: string, untilMs: number): number => {
    const close = [1008, leaseCloseReason(untilMs)] as const;
    return models().reduce((n, m) => n + m.closeOtherScopes(holder, close), 0);
  };
  const blanketTraffic = (): RelayTraffic => trafficOf(blanketModel);
  const profileTraffic = (key: string): RelayTraffic => trafficOf(profileModels.get(key));
  const profileUseAt = (key: string): number | null => { const m = profileModels.get(key); return (m && counts.get(m)?.at) ?? null; };
  const closeForControlOff = (): number => models().reduce((n, m) => n + m.closeEvery(CLOSE.controlOff), 0);
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= (async () => {
    ended = true;
    // An upgrade that waits gets no answer: its socket closes, so the server's close does not wait for it.
    for (const w of waiting) w.destroy();
    waiting.clear();
    for (const m of models()) m.stop();
    await new Promise<void>((r) => { wss.close(() => r()); });
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
    // Remove the socket only while it is still this relay's.
    if (statSync(o.socket, { throwIfNoEntry: false })?.ino === inode) rmSync(o.socket, { force: true });
    o.log("relay: stopped");
  })();

  // The blanket Chrome's bridge is always the service's carrier (board ab-4wh.3).
  if (blanket && blanketBridge && blanketModel) blanket.transport.bind({ answer: (msg) => blanketBridge.answer(msg), daemon: (msg) => { if (msg && typeof msg === "object") blanketModel.onDaemon(msg); } });
  if (o.transport) {
    // In the service: the carrier calls the model directly; the relay ends at its stop.
    o.transport.bind({ answer: (msg) => bridge.answer(msg), daemon: (msg) => { if (msg && typeof msg === "object") model.onDaemon(msg); } });
    o.log(`relay: ready on ${o.socket} (pid ${process.pid}; ${model.windowPerPage ? "one window per page" : "pages in tabs"}; the bridge in this process)`);
    let ended!: () => void;
    const closed = new Promise<void>((resolve) => { ended = resolve; });
    return { model, blanketModel, closed, stop: () => stop().then(() => ended()), peer: gate, traffic, blanketTraffic, profileModel, profileTraffic, profileUseAt, sessionsChanged: gateRoots, closeForLease, closeForControlOff, scopeUses, forgetScope, forgetProfile };
  }
  const lines = createInterface({ input: o.input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let msg: any;
    try { msg = JSON.parse(line); } catch { o.log(`relay: a line of ${line.length} bytes from the daemon is not JSON`); return; }
    if (msg?.t === "res") bridge.answer(msg);
    else if (msg && typeof msg === "object") model.onDaemon(msg);
  });
  const closed = new Promise<void>((resolve) => { lines.once("close", () => { void stop().then(resolve); }); });
  o.log(`relay: ready on ${o.socket} (pid ${process.pid}; ${model.windowPerPage ? "one window per page" : "pages in tabs"})`);
  return { model, blanketModel, closed, stop, peer: gate, traffic, blanketTraffic, profileModel, profileTraffic, profileUseAt, sessionsChanged: gateRoots, closeForLease, closeForControlOff, scopeUses, forgetScope, forgetProfile };
}
