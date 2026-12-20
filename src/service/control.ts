// The control door of `agent-browser service` (contract C12, docs/contracts/C12.md, the master; board ab-v16.94.2,
// stage 1a of the self-contained agent browser). A Unix socket, control.sock, with mode 0600 in a folder of mode 0700.
// Only the agentwatch daemon process connects (the admission: admission.ts). After the admission each side sends its
// hello; then the daemon sends requests, and the service sends one answer for each request and the events. One JSON
// object per line, in compact UTF-8, of at most CONTROL_MAX_LINE bytes with its newline.
//
// This file holds the door and the rules of its lines; it knows no op's work. A Handler (the stage 1a service in
// service.ts, the fake in fake.ts) does each op after the door's checks, in C12's order: the op (`unsupported`), the
// shape of `by` and of the fields (`bad request`), then the kind (`not the operator`, else `bad request`).
//
// The log rule (C12): no log line holds page content, a cookie, a URL path, a payload, a token or a token's fingerprint
// (`mcp_token` of set_sessions, the token design). The door logs the admission's
// result, each act with its provenance (the op, the kind, the user and the via; never a field), and the closes. A line
// that the door refuses for its size or its shape is never logged.

import { chmodSync, lstatSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { dirname } from "node:path";
import { socketAlive } from "../cdp.ts";
import { isAnyScope, REMOTE_SCOPE, SCOPE } from "../relay/scopes.ts";
import { JOB_BOX, JOB_KIND_NAMES } from "./jobs/kinds.ts";
import { hostOrNull } from "./lists/hosts.ts";
import { PROGRAM_KEY } from "./programs/item.ts";
import { isPayKind, PAY_BODY, PAY_KINDS, payFieldFits } from "./pay/wire.ts";
import { CALLER_ID, JOB_ID, LIMITS as JOB_LIMITS, secondsOf, WAITING_REASONS } from "./jobs/vocab.ts";

/** The longest line, with its newline: the 33,554,432 bytes of a C2 payload and 64 KiB more (C12, the door). */
export const CONTROL_MAX_LINE = 33_619_968;

export const KINDS = ["operator", "token", "daemon"] as const;
export const VIAS = ["web", "send", "cli", "config", "daemon"] as const;
export type By = { kind: (typeof KINDS)[number]; user: string; via: (typeof VIAS)[number] };
export type Req = { t: "req"; id: string; op: string; by: By; [field: string]: unknown };
export const ERR = { unsupported: "unsupported", bad: "bad request", notOperator: "not the operator", gone: "this prompt is gone", noSession: "no such session" } as const;
/** agentwatch's user pattern (C12, provenance): no newline and no control character reaches a log line from `user`. */
export const USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
/** At most this many admissions run at a time (C12, who connects); one more connection is refused. */
export const MAX_ADMISSIONS = 4;
export const admissionLimitText = (n: number) => `The control door checks ${n} other connections now, so it refuses this one: connect again.`;

const OWN = ["daemon"] as const, ACT = ["operator"] as const, START = ["operator", "token"] as const;
/** `sign_ins_lock`: the operator, or the daemon at the uninstall and at the gate's off (also at a connect while the gate is off); `sign_in_seal` with `"offer":true`: only an agent's offer. */
const LOCK = ["operator", "daemon"] as const, OFFER = ["token"] as const;
/** Each op of C12's table: its fields (the shape step) and the kinds that it takes (null: any kind, the reads). */
export const OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] | null }>> = {
  config: { fields: ["enabled", "control", "chrome_bin", "chrome_args"], kinds: OWN },
  set_sessions: { fields: ["sessions", "remote", "box"], kinds: OWN },
  session_ended: { fields: ["scope"], kinds: OWN },
  launch_check: { fields: ["scope"], kinds: OWN },
  list_set: { fields: ["list", "add", "remove"], kinds: ACT },
  prompt_allow: { fields: ["prompt", "host", "list"], kinds: ACT },
  prompt_dismiss: { fields: ["prompt"], kinds: ACT },
  import: { fields: ["payload"], kinds: ACT },
  start: { fields: [], kinds: START },
  stop: { fields: [], kinds: START },
  status: { fields: [], kinds: null },
  lists_get: { fields: [], kinds: null },
  prompts_get: { fields: [], kinds: null },
  endpoint: { fields: ["scope"], kinds: null },
  sender: { fields: [], kinds: null },
  // The stored sign-ins (C12, "The stored sign-ins"; board ab-v16.97.1): only a service with the feature sign_ins has them.
  sign_ins_setup: { fields: ["sealed"], kinds: ACT },
  sign_ins_unlock: { fields: ["sealed"], kinds: ACT },
  sign_ins_lock: { fields: [], kinds: LOCK },
  sign_ins_rekey: { fields: ["sealed"], kinds: ACT },
  sign_in_seal: { fields: ["record", "offer", "sealed"], kinds: ACT },
  sign_in_reseal: { fields: ["record"], kinds: ACT },
  // The operator's "Start again" of a stopped credential (review-112 B4); its field is not `id`, a line key.
  sign_in_start_again: { fields: ["credential"], kinds: ACT },
  sign_ins: { fields: ["key", "records"], kinds: OWN },
  sign_in_fix: { fields: ["record", "scope"], kinds: OFFER },
  sign_in_agent_seal: { fields: ["record", "scope", "sealed"], kinds: OFFER },
  // The username fix (C12, the feature sign_ins_username): an agent proposes, and only the operator's click writes.
  sign_in_username_fix: { fields: ["credential", "scope", "sealed"], kinds: OFFER },
  sign_in_username_show: { fields: ["fix", "viewer"], kinds: ACT },
  sign_in_username_approve: { fields: ["fix"], kinds: ACT },
  set_lease: { fields: ["scope", "until_ms"], kinds: OWN },
};
/**
 * The ops of the card payments (C12, "The card payments"; board ab-sta.5): only a service whose hello has the feature
 * `card_pay` has them (signins/part.ts), so they are apart from C12's table of the requests (OPS). Both are operator acts.
 */
export const PAY_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] }>> = {
  card_seal: { fields: ["sealed"], kinds: ACT },
  pay_approve: { fields: ["request", "sealed"], kinds: ACT },
};
/** The ops of the stored sign-ins (the feature `sign_ins`). */
/**
 * The op of the blanket template on the Mac (C12, the blanket profile on the Mac; board ab-4wh.16): only a service whose
 * hello has the feature `blanket_setup` has it (blanket/part.ts), so it is apart from C12's table of the requests (OPS),
 * as the card payments' ops are. It is an operator act.
 */
export const BLANKET_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] }>> = {
  blanket_setup: { fields: [], kinds: ACT },
};
/**
 * The ops of the repo profiles (C12, the receivers of a send; the removal of the shared profile): only a service whose
 * hello has the feature `repo_profiles` has them, so they are apart from C12's table of the requests (OPS).
 */
export const PROFILE_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] | null }>> = {
  send_profiles: { fields: ["domain"], kinds: null },
  shared_profile_remove: { fields: [], kinds: ACT },
};
/**
 * The op of the programs (C12, the programs: the removal): only a service whose hello has the feature `programs` has it,
 * so it is apart from C12's table of the requests (OPS). It is an operator act.
 */
export const PROGRAM_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] }>> = {
  program_remove: { fields: ["program"], kinds: ACT },
};
/** C12, the repo profiles: the events that carry the field `profile` with repo profiles. */
export const PROFILE_EVENTS: readonly string[] = ["ready", "stopped", "chrome", "receiver_off"];
/** `profiles` of `import` (C12, the field rules): 1 to 256 strings (a grant's most keys), each once, each of the scope pattern. */
export const profilesFit = (v: unknown): boolean => Array.isArray(v) && v.length >= 1 && v.length <= 256 && v.every((k) => typeof k === "string" && SCOPE.test(k)) && new Set(v).size === v.length;
/**
 * C13, "The additions to C12": apart from OPS, as PAY_OPS, because only a service whose hello has `triggered_jobs` has
 * them. The door takes any kind for `jobs_callers`, `jobs_kinds` and `jobs_hold`: the part refuses a widening without
 * `kind: operator`, after it applies the lowering part (C13, provenance).
 */
export const JOBS_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] | null }>> = {
  jobs_callers: { fields: ["callers"], kinds: null },
  jobs_kinds: { fields: ["enabled", "kinds"], kinds: null },
  jobs_gates: { fields: ["gates"], kinds: OWN },
  jobs_hold: { fields: ["hold"], kinds: null },
  jobs_pause: { fields: ["job_kind"], kinds: null },
  jobs_resume: { fields: ["job_kind"], kinds: ACT },
  jobs_cancel: { fields: ["job"], kinds: null },
  jobs_result_delete: { fields: ["job"], kinds: ACT },
  jobs_get: { fields: [], kinds: null },
};
export const SIGN_IN_OPS = ["sign_ins_setup", "sign_ins_unlock", "sign_ins_lock", "sign_ins_rekey", "sign_in_seal", "sign_in_reseal", "sign_in_start_again", "sign_ins"] as const;
/** The ops of the agent's edits (the feature `sign_ins_agent`, with `sign_ins`). */
export const SIGN_INS_AGENT_OPS = ["sign_in_fix", "sign_in_agent_seal"] as const;
/** The ops of the username fix (the feature `sign_ins_username`, with `sign_ins`). */
export const SIGN_INS_USERNAME_OPS = ["sign_in_username_fix", "sign_in_username_show", "sign_in_username_approve"] as const;
/** The reads: no act, so the door does not log them. */
export const READS: ReadonlySet<string> = new Set(["status", "lists_get", "prompts_get", "endpoint", "sender", "jobs_get", "send_profiles"]);

/** Each event of C12's event table and its fields (`stopped` with the reason `stop` also has `by`). */
export const EVENTS: Readonly<Record<string, readonly string[]>> = {
  ready: ["chrome_pid", "chrome_version", "extension_version", "endpoint"],
  prompt: ["id", "state", "host", "scope", "list", "from", "warnings"],
  stopped: ["reason"],
  chrome: ["version", "update"],
  error: ["op", "user", "domain", "counts"],
  sign_in: ["phase", "act", "scope", "repo", "id", "name", "origin", "at"],
  sign_ins: ["state", "pane_key"],
  // Board ab-v16.118's event (unit/part.ts); from board ab-v16.119 the fake's standard input takes it too (eventFits).
  receiver_off: ["reason", "reasons", "chrome_pid"],
  // C12, the event failed_closed: only with repo profiles.
  failed_closed: ["state"],
};
/** C13's event: apart from EVENTS, as JOBS_OPS from OPS. Its `by` is null for a stop code. */
export const JOBS_EVENTS: Readonly<Record<string, readonly string[]>> = { jobs_paused: ["job_kind", "code", "at", "by"], jobs_waiting: ["reason", "operator_text", "at"] };

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === "string");
const text1 = (x: unknown) => typeof x === "string" && x.length > 0;
const scope = (x: unknown) => typeof x === "string" && SCOPE.test(x);
const strOrNull = (x: unknown) => x === null || typeof x === "string";
const isRoot = (r: unknown) => isObj(r) && Number.isSafeInteger(r.pid) && (r.pid as number) >= 2 && Number.isSafeInteger(r.start) && (r.start as number) >= 0;
/** `mcp_token` (the token design): null, or the fingerprint of a connection token, the 64 lowercase hex digits of a SHA-256. */
export const FINGERPRINT = /^[0-9a-f]{64}$/;
const fingerprintOrNull = (x: unknown) => x === null || (typeof x === "string" && FINGERPRINT.test(x));
/** At most this many items of `remote` have one `box` (C12, the field rules; the stage 5 plan's Q8: the service's own fence). */
export const REMOTE_MAX_PER_BOX = 64;
/**
 * `context_roots` of set_sessions (C12, the field rules; board ab-4wh.12): the hello's feature, and the limit of its items.
 * The field is optional; it holds the roots of the local sessions that no item names (a launch name that two live
 * sessions share), with no scope, and the relay's gate takes them as roots that admit no connection (C11).
 */
export const CONTEXT_ROOTS_FEATURE = "context_roots";
/**
 * The hello's feature of the repo profiles (C12, the repo profiles: the feature): on Linux, while the pinned receiver has
 * `repo_scopes`. With it `config` takes `max_profiles` and `seed_hosts` (profiles/config.ts).
 */
export const REPO_PROFILES_FEATURE = "repo_profiles";
export const CONTEXT_ROOTS_MAX = 1024;
/**
 * A remote item (C12, the field rules; board ab-v16.94.7.1): its scope is C11's remote scope `<box>/<session>` whose box
 * part is its `box`, its list is a list name (the scope pattern), and its `mcp_token` is a fingerprint, never null.
 */
const remoteItem = (x: unknown) => isObj(x) && typeof x.scope === "string" && REMOTE_SCOPE.test(x.scope) && typeof x.box === "string"
  && x.scope.slice(0, x.scope.indexOf("/")) === x.box && x.box.toLowerCase() !== JOB_BOX && scope(x.list) && typeof x.mcp_token === "string" && FINGERPRINT.test(x.mcp_token);
/** C12, the field rules: to a service whose hello lists `travel`, a `remote` item can have `travel` (a travel's key); any other form is a bad request. */
const remoteTravelFits = (v: unknown) => Array.isArray(v) && v.every((x) => !isObj(x) || !Object.hasOwn(x, "travel") || isTravelKey(x.travel));
/** No box has more than REMOTE_MAX_PER_BOX items. */
function perBoxFits(items: readonly Record<string, unknown>[]): boolean {
  const count = new Map<unknown, number>();
  for (const x of items) {
    const n = (count.get(x.box) ?? 0) + 1;
    if (n > REMOTE_MAX_PER_BOX) return false;
    count.set(x.box, n);
  }
  return true;
}

const exactly = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));
const jobKind = (x: unknown) => typeof x === "string" && JOB_KIND_NAMES.includes(x);
const once = (xs: unknown[]) => new Set(xs).size === xs.length;
/** C13, the field rules of the additions. */
function jobsFieldFits(f: string, v: unknown): boolean {
  switch (f) {
    case "callers": return Array.isArray(v) && v.length <= JOB_LIMITS.callers && v.every((c) => isObj(c) && exactly(c, ["caller_id", "fingerprint", "job_kinds"])
      && typeof c.caller_id === "string" && CALLER_ID.test(c.caller_id) && typeof c.fingerprint === "string" && FINGERPRINT.test(c.fingerprint)
      && Array.isArray(c.job_kinds) && c.job_kinds.every(jobKind) && once(c.job_kinds))
      && once(v.map((c) => c.caller_id)) && once(v.map((c) => c.fingerprint));
    case "kinds": return Array.isArray(v) && v.every((k) => isObj(k) && exactly(k, ["job_kind", "on"]) && jobKind(k.job_kind) && typeof k.on === "boolean") && once(v.map((k) => k.job_kind));
    case "gates": return isObj(v) && exactly(v, ["quiet_until", "battery"]) && (v.quiet_until === null || secondsOf(v.quiet_until) !== null) && typeof v.battery === "boolean";
    case "hold": return typeof v === "boolean";
    case "job_kind": return jobKind(v);
    case "job": return typeof v === "string" && JOB_ID.test(v);
    default: return fieldFits(f, v);
  }
}

// ---- The travel (C12, the repo profiles, the travel; the Mac profiles design, part 3) ----

/** C12: the daemon's hello lists it too, and the travel's events go only to such a daemon. */
export const TRAVEL_FEATURE = "travel";
/** Apart from OPS: the fake has none of them (C12). */
export const TRAVEL_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] | null }>> = {
  travel_key_new: { fields: [], kinds: OWN },
  travel_key: { fields: ["key"], kinds: OWN },
  travel_take: { fields: ["box", "kind"], kinds: OWN },
  travel_sent: { fields: ["send", "outcome", "code", "data"], kinds: OWN },
  travel_end: { fields: ["travel", "mode", "why"], kinds: null },
};
/** C12, the fake: the two ops that only `agent-browser service --fake --travel` has (the test clock, a remote scope's call); kind `daemon`. */
export const FAKE_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] | null }>> = {
  fake_clock: { fields: ["advance_ms"], kinds: OWN },
  fake_call: { fields: ["scope"], kinds: OWN },
};
/** The most that one `fake_clock` moves the fake's time: a day. */
export const FAKE_CLOCK_MAX_MS = 86_400_000;
function fakeFieldFits(f: string, v: unknown): boolean {
  return f === "advance_ms" ? Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= FAKE_CLOCK_MAX_MS : f === "scope" && typeof v === "string" && REMOTE_SCOPE.test(v);
}
export const TRAVEL_KINDS = ["start", "key", "ready", "part", "imported", "renew", "end", "gone", ...PAY_KINDS] as const;
export type TravelKind = (typeof TRAVEL_KINDS)[number];
export const isTravelKind = (k: unknown): k is TravelKind => (TRAVEL_KINDS as readonly unknown[]).includes(k);
/** C12, the travel's kinds; `end` with `too_large` also has `mib`. */
export const TRAVEL_BODY: Readonly<Record<TravelKind, readonly string[]>> = {
  start: ["session"], key: ["travel", "dir", "note"], ready: ["travel", "dir", "seal", "count"], part: ["travel", "dir", "seal", "index"],
  imported: ["travel", "dir", "seal"], renew: ["travel", "renewal"], end: ["travel", "mode", "reason"], gone: ["travel", "reason"], ...PAY_BODY,
};
export const TRAVEL_START_EXTRA = ["scope", "peer_key"] as const;
export const TRAVEL_ANSWER: Readonly<Record<TravelKind, readonly string[]>> = {
  start: ["travel", "repo", "joined"], key: [], ready: [], part: ["travel", "dir", "seal", "index", "count", "part"], imported: [], renew: ["renewal", "end"], end: [], gone: [], pay_ask: [], pay_card: [], pay_done: [],
};
export const TRAVEL_OUTCOMES = ["ok", "refused", "unreachable", "too_old", "busy"] as const;
/** `travel_refused` with `away` also has `box` and `back_by_ms`. */
export const TRAVEL_REFUSAL: Readonly<Record<string, readonly string[]>> = {
  travel_refused: ["reason"], travel_unknown: [], travel_ended: [], travel_seal_stale: ["seal"], travel_part_missing: [], pay_refused: ["reason"],
};
export const TRAVEL_REASONS = ["no_session", "access_off", "no_grant", "no_pin", "key_changed", "key_damaged", "in_use", "away", "stopped", "shared_mode"] as const;
export const END_REASONS = ["take_back", "revoke", "discard", "too_large", "failed"] as const;
export const GONE_REASONS = ["end_passed", "reboot", "renewal_refused", "switch_off", "failed"] as const;
export const END_WHYS = ["take_back", "revoke", "discard", "switch_off", "serve_off", "quiet"] as const;
/** C12's bounds of the travel's fields: `part` is the base64 of at most 524288 sealed bytes, so at most 699052 characters. */
export const TRAVEL_LIMITS = { seal: 2 ** 31 - 1, count: 256, note: 4096, part: 524_288, partChars: 699_052, bundle: 67_108_864 } as const;
export const isTravelKey = (k: unknown): k is string => typeof k === "string" && /^t-[0-9a-f]{16}$/.test(k);
/** C12: unique on its connection; the 8 hex digits are the service run's (travel/carrier.ts). */
export const SEND_ID = /^s-[0-9a-f]{8}-[1-9][0-9]{0,15}$/;
/** Also a newer peer's code or reason: a side ignores what it does not know (C12, the hello). */
const WORD = /^[a-z][a-z0-9_]{0,63}$/;
const intIn = (v: unknown, lo: number, hi: number) => Number.isSafeInteger(v) && (v as number) >= lo && (v as number) <= hi;
const oneOf = (list: readonly string[]) => (v: unknown) => typeof v === "string" && list.includes(v);
export function base64Bytes(v: unknown, maxChars: number): Buffer | null {
  if (typeof v !== "string" || v.length > maxChars || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  const b = Buffer.from(v, "base64");
  return b.toString("base64") === v ? b : null;
}
export const isKey32 = (v: unknown) => base64Bytes(v, 44)?.length === 32;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

export function travelFieldFits(f: string, v: unknown): boolean {
  switch (f) {
    case "box": return typeof v === "string" && SCOPE.test(v) && v.toLowerCase() !== JOB_BOX;
    case "kind": return isTravelKind(v);
    case "session": case "repo": return scope(v);
    case "peer_key": return isKey32(v);
    case "travel": return isTravelKey(v);
    case "dir": return v === "out" || v === "back";
    case "seal": return intIn(v, 1, TRAVEL_LIMITS.seal);
    case "count": return intIn(v, 1, TRAVEL_LIMITS.count);
    case "index": return intIn(v, 0, TRAVEL_LIMITS.count - 1);
    case "renewal": return intIn(v, 1, Number.MAX_SAFE_INTEGER);
    case "note": return (base64Bytes(v, TRAVEL_LIMITS.note)?.length ?? 0) > 0;
    case "part": { const b = base64Bytes(v, TRAVEL_LIMITS.partChars); return b !== null && b.length > 0 && b.length <= TRAVEL_LIMITS.part; }
    case "mode": return v === "back" || v === "drop";
    case "why": return oneOf(END_WHYS)(v);
    case "mib": return intIn(v, 0, Number.MAX_SAFE_INTEGER);
    case "send": return typeof v === "string" && SEND_ID.test(v);
    case "outcome": return oneOf(TRAVEL_OUTCOMES)(v);
    case "code": return v === null || (typeof v === "string" && WORD.test(v));
    case "data": return isObj(v);
    case "joined": case "end": return typeof v === "boolean";
    case "back_by_ms": return intIn(v, 0, Number.MAX_SAFE_INTEGER);
    case "reason": return typeof v === "string" && WORD.test(v);
    default: return fieldFits(f, v);
  }
}

/** C12, the field rules: the shape step checks no field outside its row. */
export function travelBodyFits(kind: TravelKind, o: Record<string, unknown>): boolean {
  const fields = [...TRAVEL_BODY[kind], ...(kind === "end" && o.reason === "too_large" ? ["mib"] : [])];
  // The payment kinds' fields are their own (C12, the payment kinds): `code` and `state` differ from the carrier's.
  if (isPayKind(kind)) return fields.every((f) => Object.hasOwn(o, f) && (f === "travel" ? isTravelKey(o[f]) : payFieldFits(f, o[f])));
  if (!fields.every((f) => Object.hasOwn(o, f) && travelFieldFits(f, o[f]))) return false;
  if (kind === "end") return oneOf(END_REASONS)(o.reason);
  if (kind === "gone") return oneOf(GONE_REASONS)(o.reason);
  return true;
}

export function travelAnswerFits(kind: TravelKind, data: Record<string, unknown>): boolean {
  return TRAVEL_ANSWER[kind].every((f) => Object.hasOwn(data, f) && travelFieldFits(f, data[f])) && (kind !== "part" || (data.index as number) < (data.count as number));
}

export function refusalFields(code: string, r: Record<string, unknown>): readonly string[] {
  return [...(TRAVEL_REFUSAL[code] ?? []), ...(code === "travel_refused" && r.reason === "away" ? ["box", "back_by_ms"] : [])];
}
/** A newer peer's code or reason carries only what C11's text of another code names (texts.ts). */
export function refusalFits(code: string, r: unknown): boolean {
  if (!isObj(r)) return false;
  if (!Object.hasOwn(TRAVEL_REFUSAL, code)) return true;
  return refusalFields(code, r).every((f) => Object.hasOwn(r, f) && travelFieldFits(f, r[f]));
}

function travelRequestFits(req: Record<string, unknown>): boolean {
  if (req.op === "travel_take") {
    if (!isTravelKind(req.kind)) return false;
    return travelBodyFits(req.kind, req) && (req.kind !== "start" || TRAVEL_START_EXTRA.every((f) => Object.hasOwn(req, f) && travelFieldFits(f, req[f])));
  }
  if (req.op === "travel_sent") {
    if (Object.hasOwn(req, "peer_key") && !isKey32(req.peer_key)) return false;
    if (req.outcome === "refused") return typeof req.code === "string" && refusalFits(req.code, req.data);
    return req.code === null;
  }
  return true;
}

/** Only to a daemon whose hello lists `travel` (C12): never by the door's emit to every connection. */
export const TRAVEL_EVENTS: Readonly<Record<string, readonly string[]>> = {
  travel_send: ["send", "box", "kind"],
  travel: ["travel", "role", "box", "repo", "state", "parts", "back_by_ms", "since", "at"],
};
const ROLE_STATES: Readonly<Record<string, readonly string[]>> = { origin: ["away", "returning", "ended", "lost"], serving: ["asking", "receiving", "live", "returning", "ended", "lost"] };
export function travelEventFits(ev: unknown): boolean {
  if (!isObj(ev) || ev.t !== "ev") return false;
  const keys = Object.keys(ev).sort();
  const same = (want: string[]) => keys.length === want.length && want.sort().every((k, i) => k === keys[i]);
  if (ev.ev === "travel_send") {
    if (!isTravelKind(ev.kind) || !travelFieldFits("send", ev.send) || !travelFieldFits("box", ev.box)) return false;
    return same(["t", "ev", ...TRAVEL_EVENTS.travel_send, ...TRAVEL_BODY[ev.kind], ...(ev.kind === "end" && ev.reason === "too_large" ? ["mib"] : [])]) && travelBodyFits(ev.kind, ev);
  }
  if (ev.ev === "travel") {
    const serving = ev.role === "serving";
    const parts = ev.parts as Record<string, unknown>;
    return same(["t", "ev", ...TRAVEL_EVENTS.travel, ...(serving ? ["scopes"] : [])]) && Object.hasOwn(ROLE_STATES, ev.role as string)
      && isTravelKey(ev.travel) && travelFieldFits("box", ev.box) && scope(ev.repo) && ROLE_STATES[ev.role as string].includes(ev.state as string)
      && isObj(parts) && exactly(parts, ["done", "all"]) && intIn(parts.done, 0, TRAVEL_LIMITS.count) && intIn(parts.all, 0, TRAVEL_LIMITS.count) && (parts.done as number) <= (parts.all as number)
      && (serving ? ev.back_by_ms === null && ev.since === null : travelFieldFits("back_by_ms", ev.back_by_ms) && intIn(ev.since, 0, Number.MAX_SAFE_INTEGER)) && typeof ev.at === "string" && ISO_UTC.test(ev.at)
      && (!serving || (Array.isArray(ev.scopes) && ev.scopes.every((x) => typeof x === "string" && REMOTE_SCOPE.test(x))));
  }
  return false;
}

// ---- The operator's view of an agent's tab (C12, "The operator's view of an agent's tab"; C11, the captcha click) ----

/** C12: the daemon's hello lists it too, and the view's events go only to such a daemon. */
export const TAB_VIEW_FEATURE = "tab_view";
/** Apart from OPS: the fake has none of them (C12). Both are operator acts. */
export const VIEW_OPS: Readonly<Record<string, { readonly fields: readonly string[]; readonly kinds: readonly string[] }>> = {
  tab_view: { fields: ["scope", "mode"], kinds: ACT },
  tab_input: { fields: ["view", "seq", "event"], kinds: ACT },
};
export const VIEW_EVENTS: Readonly<Record<string, readonly string[]>> = {
  tab_frame: ["view", "seq", "w", "h", "bytes", "jpeg"],
  tab_view_end: ["view", "scope", "tab", "reason"],
};
export const VIEW_END_REASONS = ["stop", "time", "tab_gone", "session_ended", "link", "daemon", "service_stop", "error"] as const;
export const VIEW_ID = /^v-[0-9a-f]{8}$/;
const VIEW_TAB = /^[A-Za-z0-9_-]{1,64}$/;
/** A host in lowercase: dot-separated labels of 1 to 63 of `a-z`, `0-9` and `-` (no dash at an end), 253 characters at most. */
const VIEW_SITE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
export const VIEW_KEYS: readonly string[] = ["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];
export const VIEW_BUTTONS = ["left", "middle", "right"] as const;
export const VIEW_WHEEL_MAX = 2000;
export const VIEW_TEXT_MAX = 64;
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** C12, the forms of `event` of `tab_input`: exactly the keys of one form. */
export function viewEventFits(e: unknown): boolean {
  if (!isObj(e)) return false;
  if (e.kind === "mouse") {
    if (e.type === "move") return exactly(e, ["kind", "type", "x", "y"]) && finite(e.x) && finite(e.y);
    if (e.type === "down" || e.type === "up") return exactly(e, ["kind", "type", "x", "y", "button"]) && finite(e.x) && finite(e.y) && (VIEW_BUTTONS as readonly unknown[]).includes(e.button);
    if (e.type === "wheel") return exactly(e, ["kind", "type", "x", "y", "dx", "dy"]) && finite(e.x) && finite(e.y) && finite(e.dx) && finite(e.dy) && Math.abs(e.dx) <= VIEW_WHEEL_MAX && Math.abs(e.dy) <= VIEW_WHEEL_MAX;
    return false;
  }
  if (e.kind === "key") {
    if (e.type === "down" || e.type === "up") return exactly(e, ["kind", "type", "key"]) && typeof e.key === "string" && (VIEW_KEYS.includes(e.key) || [...e.key].length === 1);
    if (e.type === "text") return exactly(e, ["kind", "type", "text"]) && typeof e.text === "string" && e.text.length > 0 && [...e.text].length <= VIEW_TEXT_MAX;
  }
  return false;
}
export function viewFieldFits(f: string, v: unknown): boolean {
  switch (f) {
    case "tab": return typeof v === "string" && VIEW_TAB.test(v);
    case "site": return typeof v === "string" && VIEW_SITE.test(v);
    case "seq": return Number.isSafeInteger(v) && (v as number) >= 1;
    case "mode": return v === "start" || v === "stop";
    case "limit_ms": return Number.isSafeInteger(v) && (v as number) >= 1;
    case "view": return typeof v === "string" && VIEW_ID.test(v);
    case "event": return viewEventFits(v);
    default: return fieldFits(f, v);
  }
}
/** `limit_ms` goes with `"start"` and with nothing else; `tab` or `site` (one of them) with `"start"`, `tab` with `"stop"` (C12). */
const viewRequestFits = (req: Record<string, unknown>) => {
  if (req.op !== "tab_view") return true;
  const start = req.mode === "start", tab = Object.hasOwn(req, "tab"), site = Object.hasOwn(req, "site");
  if (Object.hasOwn(req, "limit_ms") !== start || (tab ? !viewFieldFits("tab", req.tab) : false) || (site ? !viewFieldFits("site", req.site) : false)) return false;
  return start ? tab !== site : tab && !site;
};

/** C12's field rules (the shape step), one field at a time: false when the field breaks its rule. */
export function fieldFits(f: string, v: unknown): boolean {
  switch (f) {
    case "scope": case "list": return scope(v);
    // `blanket` (C12, the blanket profile; board ab-4wh.3): absent, or a boolean.
    // `addresses` (C12, the mark) has no rule here on purpose: any value passes, and addressesMarked reads it (fail closed).
    case "sessions": return Array.isArray(v) && v.every((s) => isObj(s) && scope(s.scope) && strOrNull(s.repo) && Array.isArray(s.roots) && s.roots.every(isRoot) && strOrNull(s.cgroup) && strOrNull(s.lifetime_id) && fingerprintOrNull(s.mcp_token)
      && (s.blanket === undefined || typeof s.blanket === "boolean"));
    case "remote": return Array.isArray(v) && v.every(remoteItem) && perBoxFits(v);
    // Board ab-4wh.12: at most CONTEXT_ROOTS_MAX roots, each by C11's root rule (an optional field: checkRequest).
    case "context_roots": return Array.isArray(v) && v.length <= CONTEXT_ROOTS_MAX && v.every(isRoot);
    case "box": return isObj(v) && strings(v.hosts) && strings(v.cookie_names);
    case "enabled": case "control": return typeof v === "boolean";
    case "chrome_bin": return strOrNull(v);
    case "chrome_args": case "add": case "remove": return strings(v);
    case "prompt": case "host": return text1(v);
    case "payload": return isObj(v);
    case "sealed": return isObj(v) && ["text", "sender", "rid", "at"].every((k) => typeof v[k] === "string");
    case "record": return isObj(v) && ["id", "name", "origin", "path"].every((k) => typeof v[k] === "string") && strings(v.send_to);
    case "offer": return typeof v === "boolean";
    case "key": return v === null || isObj(v);
    case "records": return Array.isArray(v) && v.every(isObj);
    case "credential": return typeof v === "string" && /^c-[0-9a-f]{8}$/.test(v);
    // The username fix (C12, the field rules): the store checks the fix's form; the card's key is a sender key's form.
    case "fix": return isObj(v);
    case "viewer": return typeof v === "string" && /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v, "base64").toString("base64") === v;
    // A payment request's id (C12, the card payments): 16 lowercase hex digits.
    case "request": return typeof v === "string" && /^[0-9a-f]{16}$/.test(v);
    case "until_ms": return Number.isSafeInteger(v) && (v as number) >= 0;
    // `domain` of send_profiles (C12, the repo profiles): C2's rule of a payload's domain.
    case "domain": return typeof v === "string" && hostOrNull(v) === v;
    case "program": return typeof v === "string" && PROGRAM_KEY.test(v);
    default: return true;
  }
}

/**
 * C12, the mark of an item of `sessions`: its scope gets no IP address. An item with no key `addresses`, or with `true`,
 * has no mark; `false` and every other value (a string, a number, null, a list, an object) mark it.
 */
export const addressesMarked = (item: object): boolean => Object.hasOwn(item, "addresses") && (item as { addresses?: unknown }).addresses !== true;

/**
 * C12's rules of a whole snapshot (the token design): one fingerprint at most once in `sessions` and `remote` together,
 * one scope at most once in `sessions` and one remote scope at most once in `remote`, and no fingerprint on an item whose
 * `lifetime_id` is null. The daemon sends no item for a launch name that two live sessions have, so a snapshot with two
 * items of one scope is a bad request. Only for a request whose fields passed fieldFits.
 */
export function snapshotFits(req: Record<string, unknown>): boolean {
  const sessions = req.sessions as Record<string, unknown>[], remote = req.remote as Record<string, unknown>[];
  const once = (xs: unknown[]) => new Set(xs).size === xs.length;
  const prints = [...sessions, ...remote].map((x) => x.mcp_token).filter((t) => t !== null);
  return once(prints) && once(sessions.map((s) => s.scope)) && once(remote.map((x) => x.scope)) && sessions.every((s) => s.lifetime_id !== null || s.mcp_token === null);
}

/** The shape of provenance (R7): exactly `kind`, `user` and `via`, each of its set. */
export function byFits(by: unknown): by is By {
  return isObj(by) && Object.keys(by).length === 3 && (KINDS as readonly unknown[]).includes(by.kind) && typeof by.user === "string" && USER.test(by.user) && (VIAS as readonly unknown[]).includes(by.via);
}

function leaseFits(req: Record<string, unknown>): boolean {
  if (!Object.hasOwn(req, "scope")) return false;
  if (req.scope === null) return !Object.hasOwn(req, "until_ms") || fieldFits("until_ms", req.until_ms);
  return isAnyScope(req.scope) && Object.hasOwn(req, "until_ms") && fieldFits("until_ms", req.until_ms);
}

/** C12's order of the checks: the op (`has`: the ops that this service has), the shape, then the kind; null passes. */
export function checkRequest(req: Record<string, unknown>, has: (op: string) => boolean): string | null {
  const jobs = typeof req.op === "string" && Object.hasOwn(JOBS_OPS, req.op);
  const travel = typeof req.op === "string" && Object.hasOwn(TRAVEL_OPS, req.op);
  const view = typeof req.op === "string" && Object.hasOwn(VIEW_OPS, req.op);
  const fake = typeof req.op === "string" && Object.hasOwn(FAKE_OPS, req.op);
  const known = typeof req.op === "string" ? (Object.hasOwn(OPS, req.op) ? OPS[req.op] : Object.hasOwn(PAY_OPS, req.op) ? PAY_OPS[req.op] : Object.hasOwn(BLANKET_OPS, req.op) ? BLANKET_OPS[req.op] : Object.hasOwn(PROFILE_OPS, req.op) ? PROFILE_OPS[req.op] : Object.hasOwn(PROGRAM_OPS, req.op) ? PROGRAM_OPS[req.op] : jobs ? JOBS_OPS[req.op] : travel ? TRAVEL_OPS[req.op] : view ? VIEW_OPS[req.op] : fake ? FAKE_OPS[req.op] : null) : null;
  const op = known && has(req.op as string) ? known : null;
  if (!op) return ERR.unsupported;
  const fits = jobs ? jobsFieldFits : travel ? travelFieldFits : view ? viewFieldFits : fake ? fakeFieldFits : fieldFits;
  const fields = req.op === "set_lease" ? leaseFits(req) : op.fields.every((f) => Object.hasOwn(req, f) && fits(f, req[f]));
  if (!byFits(req.by) || !fields || (travel && !travelRequestFits(req)) || (view && !viewRequestFits(req))) return ERR.bad;
  // `limit_ms` of `tab_view`: present only with "start", and then a positive integer.
  if (view && req.op === "tab_view" && req.mode === "start" && !viewFieldFits("limit_ms", req.limit_ms)) return ERR.bad;
  // The optional `context_roots` (board ab-4wh.12): a bad one refuses the whole snapshot, as a bad root of an item does.
  if (req.op === "set_sessions" && ((Object.hasOwn(req, "context_roots") && !fieldFits("context_roots", req.context_roots)) || !snapshotFits(req))) return ERR.bad;
  // The optional `travel` of a remote item: only a service with the feature `travel` (it has the op travel_key) checks it.
  if (req.op === "set_sessions" && has("travel_key") && !remoteTravelFits(req.remote)) return ERR.bad;
  // The optional `profiles` of import: only a service with the repo profiles (it has their op) checks it.
  if (req.op === "import" && Object.hasOwn(req, "profiles") && has("send_profiles") && !profilesFit(req.profiles)) return ERR.bad;
  // An offer of a stored sign-in takes only an agent's kind; every other seal is the operator's act.
  const kinds = req.op === "sign_in_seal" && req.offer === true ? OFFER : op.kinds;
  if (kinds !== null && !kinds.includes((req.by as By).kind)) return kinds === ACT ? ERR.notOperator : ERR.bad;
  return null;
}

/** The extra fields of the end of a sign-in act (review-112: counts in place of hosts, and the stop of the credential). */
export const SIGN_IN_END = ["result", "ms", "blocked", "guarded", "stopped_now"] as const;
/**
 * An event of C12's table with exactly its fields, and a `by` of the right shape for a stop (the fake's standard input).
 * With repo profiles an event of PROFILE_EVENTS also has `profile`, a key of the scope pattern.
 * A stop also has `by`, and the end of a sign-in act also has the fields of SIGN_IN_END; a refusal's end that the service
 * sends after refusal ends that it did not send (the rate of the refusal ends) also has `dropped`, a positive count.
 */
export function eventFits(ev: unknown): boolean {
  if (!isObj(ev) || ev.t !== "ev" || typeof ev.ev !== "string" || !Object.hasOwn(EVENTS, ev.ev)) return false;
  const end = ev.ev === "sign_in" && ev.phase === "end";
  const profile = PROFILE_EVENTS.includes(ev.ev) && Object.hasOwn(ev, "profile");
  if (profile && !(typeof ev.profile === "string" && SCOPE.test(ev.profile))) return false;
  const want = ["t", "ev", ...EVENTS[ev.ev], ...(ev.ev === "stopped" && ev.reason === "stop" ? ["by"] : []), ...(end ? SIGN_IN_END : []), ...(end && Object.hasOwn(ev, "dropped") ? ["dropped"] : []), ...(profile ? ["profile"] : [])].sort();
  const keys = Object.keys(ev).sort();
  if (Object.hasOwn(ev, "dropped") && !(Number.isSafeInteger(ev.dropped) && (ev.dropped as number) >= 1)) return false;
  return keys.length === want.length && keys.every((k, i) => k === want[i]) && (ev.by === undefined || byFits(ev.by));
}

/** C13, the events of the additions. */
export function jobsEventFits(ev: unknown): boolean {
  if (!isObj(ev) || ev.t !== "ev" || typeof ev.ev !== "string" || !Object.hasOwn(JOBS_EVENTS, ev.ev)) return false;
  const want = ["t", "ev", ...JOBS_EVENTS[ev.ev]].sort();
  const keys = Object.keys(ev).sort();
  if (!(keys.length === want.length && keys.every((k, i) => k === want[i]))) return false;
  if (ev.ev === "jobs_waiting") {
    const reason = ev.reason === null || (typeof ev.reason === "string" && (WAITING_REASONS as readonly string[]).includes(ev.reason));
    return reason && (ev.reason === null ? ev.operator_text === null : typeof ev.operator_text === "string" && ev.operator_text !== "") && typeof ev.at === "string" && secondsOf(ev.at) !== null;
  }
  return ev.by === null || byFits(ev.by);
}

/** One line: compact JSON (JSON.stringify writes each character that UTF-8 holds as it is) and a newline. */
export const encodeLine = (o: unknown) => `${JSON.stringify(o)}\n`;

/** The service's hello (C12, the hello). `commit` is for the daemon's pin check only. */
/** The feature of an event that only a daemon with that feature in its hello gets (C12: the serving Mac's `pay` goes only to `travel_pay`). */
const EVENT_FEATURE = new WeakMap<object, string>();
/** Marks `ev` for the daemons whose hello lists `feature`; the line on the wire is `ev` as it is. */
export function forFeature<T extends Record<string, unknown>>(ev: T, feature: string): T {
  EVENT_FEATURE.set(ev, feature);
  return ev;
}

/** The feature that marks an event (the daemons whose hello lists it get it), or null (tests, the door's own checks). */
export const eventFeature = (ev: object): string | null => EVENT_FEATURE.get(ev) ?? null;

export const serviceHello = (version: string, commit: string | null, features: readonly string[]) =>
  ({ t: "hello", v: 1, side: "service", version, commit, features: [...features] });

/**
 * The answer of an op that passed the door's checks: its data, or an error of C12 (`this prompt is gone`); a travel's
 * refusal also has its fields (C12, the carrier: `{"t":"res","id":"<id>","ok":false,"error":"<code>","refusal":{...}}`).
 */
export type Answer = { data: Record<string, unknown> } | { error: string; refusal?: Record<string, unknown> };
export type DaemonPeer = { features: readonly string[]; closed: Promise<void> };

/** What a service does with each op (the stage 1a service, the fake). */
export interface Handler {
  readonly hello: Record<string, unknown>;
  /** The ops that this service has; each other op gets `unsupported`. */
  has(op: string): boolean;
  /**
   * An op that passed the door's checks; an op that waits (stage 1c's import) answers with a promise. `from`: the
   * connection's daemon as onHello got it (C12, the travel: its ops count only on the connection that got travel_key).
   */
  handle(req: Req, from?: DaemonPeer): Answer | Promise<Answer>;
  /** The door gives the handler its event stream at the open. */
  attach?(emit: (ev: Record<string, unknown>) => void): void;
  /**
   * A daemon's hello came on a connection (C12: the card payments' `pay_request` goes again after each new hello);
   * `send` writes an event to that connection alone (C12, the event failed_closed); `daemon` gives its hello's features
   * and the connection's close (C12, the travel: its events go only to a daemon whose hello lists `travel`).
   */
  onHello?(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void;
}

/** The admission of one accepted socket: it reads the peer at once (before any await), then decides. */
export type Admit = (socket: Socket) => Promise<{ ok: true; pid?: number } | { ok: false; reason: string }>;

export type ControlDoorOptions = { path: string; admit: Admit; handler: Handler; log: (line: string) => void; maxLine?: number; maxAdmissions?: number };

/** One line reader with C12's limit: `onLine` gets each line's bytes (no newline); `onTooLong` ends the reading. */
export class LineReader {
  private parts: Buffer[] = [];
  private size = 0;
  private done = false;
  private readonly max: number;
  private readonly onLine: (line: Buffer) => boolean;
  private readonly onTooLong: () => void;
  /** `onLine` returns false to stop the reading (the connection closes). */
  constructor(max: number, onLine: (line: Buffer) => boolean, onTooLong: () => void) { this.max = max; this.onLine = onLine; this.onTooLong = onTooLong; }

  push(chunk: Buffer): void {
    let at = 0;
    while (!this.done && at < chunk.length) {
      const nl = chunk.indexOf(10, at);
      const end = nl < 0 ? chunk.length : nl;
      // A line holds at most max - 1 bytes before its newline.
      if (this.size + (end - at) > this.max - 1) { this.done = true; this.parts = []; this.onTooLong(); return; }
      if (nl < 0) { this.parts.push(chunk.subarray(at)); this.size += chunk.length - at; return; }
      const line = this.parts.length ? Buffer.concat([...this.parts, chunk.subarray(at, nl)]) : chunk.subarray(at, nl);
      this.parts = []; this.size = 0; at = nl + 1;
      if (!this.onLine(line)) { this.done = true; return; }
    }
  }
}

/** Strict UTF-8 (C12, the lines): bytes that are not UTF-8 throw, and a byte order mark stays in the text (so JSON.parse refuses it). */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `pending`: the answers that the connection still waits for; `ended`: the peer ended its side, and the door closes after them. */
type Conn = { n: number; socket: Socket; ready: boolean; pending: number; ended: boolean; peer?: DaemonPeer };

export class ControlDoor {
  readonly path: string;
  private readonly server: Server;
  private readonly o: ControlDoorOptions;
  private readonly conns = new Set<Conn>();
  /** Every socket that is still open, also a refused one that waits for its close. */
  private readonly sockets = new Set<Socket>();
  private readonly inode: number;
  private count = 0;
  /** The admissions that run now (MAX_ADMISSIONS). */
  private checking = 0;
  private stopping: Promise<void> | undefined;
  /** Events emitted while an op runs go out after its answer. */
  private handling: Record<string, unknown>[] | null = null;

  private constructor(o: ControlDoorOptions, server: Server, inode: number) {
    this.o = o; this.path = o.path; this.server = server; this.inode = inode;
  }

  /**
   * Listen on `path`: its folder is created with mode 0700, or it must be a folder of this user that no other user can
   * enter; a socket that another process serves stops the open; the socket is created private (mode 0600).
   */
  static async open(o: ControlDoorOptions): Promise<ControlDoor> {
    if (Buffer.byteLength(o.path) > 103) throw new Error(`the control door's path is longer than 103 bytes: ${o.path}`);
    const dir = dirname(o.path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = lstatSync(dir);
    if (!st.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o077) !== 0) throw new Error(`the control door's folder must be a folder of this user with mode 0700: ${dir}`);
    if (await socketAlive(o.path)) throw new Error(`a service already serves ${o.path}`);
    rmSync(o.path, { force: true });
    let door!: ControlDoor;
    // allowHalfOpen: a peer that ends its side still gets the answers that the door owes it (the door ends its side after them).
    const server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, (socket) => door.accept(socket));
    const umask = process.umask(0o077);
    try { await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(o.path, resolve); }); }
    finally { process.umask(umask); }
    chmodSync(o.path, 0o600);
    door = new ControlDoor(o, server, statSync(o.path).ino);
    o.handler.attach?.((ev) => { door.emit(ev); });
    o.log(`control: ready on ${o.path}`);
    return door;
  }

  /** C13, the gates' age. */
  connected(): number {
    let n = 0;
    for (const c of this.conns) if (c.ready && !c.socket.destroyed) n++;
    return n;
  }

  /**
   * Send an event to each connection past the hellos (with `forFeature`, to each of them whose daemon's hello lists the
   * feature); the number of connections that got it. No event is kept.
   */
  emit(ev: Record<string, unknown>): number {
    if (this.handling) { this.handling.push(ev); return 0; }
    const feature = EVENT_FEATURE.get(ev);
    let n = 0;
    for (const c of this.conns) if (c.ready && !c.socket.destroyed && (feature === undefined || c.peer?.features.includes(feature))) { c.socket.write(encodeLine(ev)); n++; }
    return n;
  }

  private close(c: Conn, why: string): void {
    if (!this.conns.has(c)) return;
    this.conns.delete(c);
    c.socket.destroy();
    this.o.log(`control: connection ${c.n} closed: ${why}`);
  }

  /** The peer's end of the stream, with no answer owed: end the socket, so that the answers already written still go
   * out whole (a destroy drops the bytes that the socket has not sent yet; review-102 B1). */
  private finish(c: Conn): void {
    if (!this.conns.has(c)) return;
    this.conns.delete(c);
    c.socket.end();
    this.o.log(`control: connection ${c.n} closed: the end of the stream`);
  }

  private accept(socket: Socket): void {
    const c: Conn = { n: ++this.count, socket, ready: false, pending: 0, ended: false };
    this.conns.add(c);
    this.sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => { this.conns.delete(c); this.sockets.delete(socket); });
    // At most maxAdmissions checks at a time: one more connection gets the refused line with its reason.
    const limit = this.o.maxAdmissions ?? MAX_ADMISSIONS;
    let admission: ReturnType<Admit>;
    if (this.checking >= limit) admission = Promise.resolve({ ok: false, reason: admissionLimitText(limit) });
    else {
      this.checking++;
      // The admission reads the peer now, at the accept, before the door reads any byte.
      try { admission = this.o.admit(socket); } catch (e) { admission = Promise.resolve({ ok: false, reason: `The control door cannot check the program that connects (${(e as Error).message}), so it admits no connection.` }); }
      admission = admission.finally(() => { this.checking--; });
    }
    void admission.then((r) => {
      if (!this.conns.has(c)) return;
      if (!r.ok) {
        this.conns.delete(c);
        socket.end(encodeLine({ t: "refused", reason: r.reason }));
        setTimeout(() => socket.destroy(), 1000).unref();
        this.o.log(`control: connection ${c.n} refused: ${r.reason}`);
        return;
      }
      this.o.log(`control: connection ${c.n} admitted${r.pid !== undefined ? ` (pid ${r.pid})` : ""}`);
      socket.write(encodeLine(this.o.handler.hello));
      this.read(c);
    }, (e) => { this.close(c, `the admission failed (${(e as Error).message})`); });
  }

  private read(c: Conn): void {
    let helloRead = false;
    const reader = new LineReader(this.o.maxLine ?? CONTROL_MAX_LINE, (bytes) => {
      // A CR (a line that ends in CR LF, say) breaks the compact-line rule.
      if (bytes.includes(13)) { this.close(c, "a line that is not compact (it holds a CR)"); return false; }
      let msg: unknown;
      try { msg = JSON.parse(utf8.decode(bytes)); } catch { this.close(c, "a line that is not a JSON object"); return false; }
      if (!isObj(msg)) { this.close(c, "a line that is not a JSON object"); return false; }
      if (!helloRead) {
        if (msg.t === "hello") {
          if (msg.v !== 1) { this.close(c, "a hello whose v is not 1"); return false; }
          if (msg.side !== "daemon") { this.close(c, "a hello whose side is not daemon"); return false; }
          helloRead = true; c.ready = true;
          const features = Array.isArray(msg.features) ? msg.features.filter((f): f is string => typeof f === "string") : [];
          const closed = new Promise<void>((resolve) => { if (c.socket.destroyed) resolve(); else c.socket.once("close", () => resolve()); });
          c.peer = { features, closed };
          try { this.o.handler.onHello?.((ev) => { if (!c.socket.destroyed) c.socket.write(encodeLine(ev)); }, c.peer); } catch (e) { this.o.log(`control: the hello's work failed: ${(e as Error).name}`); }
          return true;
        }
        if (msg.t === "req") { this.close(c, "a request before the daemon's hello"); return false; }
        return true;
      }
      if (msg.t !== "req") return true; // a line whose t the door does not take (a newer side's line, a res, an ev)
      if (typeof msg.id !== "string") { this.close(c, "a request with no string id"); return false; }
      this.request(c, msg);
      return true;
    }, () => { this.close(c, `a line longer than ${this.o.maxLine ?? CONTROL_MAX_LINE} bytes`); });
    c.socket.on("data", (d: Buffer) => reader.push(d));
    // Bytes after the last newline are not a line: at the end of the stream the door drops them and closes, after the
    // answers that it still owes (a peer that half-closes after its request still gets its answer).
    c.socket.on("end", () => {
      if (c.pending === 0) { this.finish(c); return; }
      c.ended = true;
    });
    c.socket.resume();
  }

  private request(c: Conn, req: Record<string, unknown>): void {
    const id = req.id as string;
    const error = checkRequest(req, (op) => this.o.handler.has(op));
    if (error) { this.answer(c, req, { t: "res", id, ok: false, error }, error, []); return; }
    const events: Record<string, unknown>[] = [];
    this.handling = events;
    let a: Answer | Promise<Answer>;
    try { a = this.o.handler.handle(req as Req, c.peer); }
    catch (e) { a = { error: ERR.bad }; this.o.log(`control: ${req.op} failed: ${(e as Error).name}`); }
    finally { this.handling = null; }
    const res = (x: Answer) => ("error" in x ? { t: "res", id, ok: false, error: x.error, ...(x.refusal ? { refusal: x.refusal } : {}) } : { t: "res", id, ok: true, data: x.data });
    if (!(a instanceof Promise)) { this.answer(c, req, res(a), null, events); return; }
    // An op that waits answers later; the other requests of the connection get their answers meanwhile (by their id).
    c.pending++;
    void a.catch((e) => { this.o.log(`control: ${req.op} failed: ${(e as Error).name}`); return { error: ERR.bad } as Answer; }).then((x) => {
      c.pending--;
      this.answer(c, req, res(x), null, events);
      if (c.ended && c.pending === 0) this.finish(c);
    });
  }

  /** Log an act with its provenance (a read and a request that the shape step refused are not), write the answer, then the op's events. */
  private answer(c: Conn, req: Record<string, unknown>, answer: Record<string, unknown>, error: string | null, events: Record<string, unknown>[]): void {
    if (error !== ERR.unsupported && error !== ERR.bad && !READS.has(req.op as string)) {
      const by = req.by as By;
      this.o.log(`control: ${req.op} by ${by.kind} ${by.user} via ${by.via}: ${answer.ok ? "ok" : answer.error}`);
    }
    if (!c.socket.destroyed) c.socket.write(encodeLine(answer));
    for (const ev of events) this.emit(ev);
  }

  /** Close the door: each connection, the server, and the socket while it is still this door's. */
  stop(): Promise<void> {
    return this.stopping ??= (async () => {
      for (const s of [...this.sockets]) s.destroy();
      this.conns.clear();
      await new Promise<void>((r) => this.server.close(() => r()));
      if (statSync(this.path, { throwIfNoEntry: false })?.ino === this.inode) rmSync(this.path, { force: true });
      this.o.log("control: stopped");
    })();
  }
}
