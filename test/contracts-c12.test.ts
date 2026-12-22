// Contract C12 (the control door between the service and the agentwatch daemon) and the format of the MCP's allow
// list (a part of C11), board task ab-v16.94.1: docs/contracts/C12.md and docs/contracts/mcp-allow-list.md are their
// masters, and test/vectors/control.json and test/vectors/mcp-allow-list.json their vectors. Stage 1a (board
// ab-v16.94.2) builds the service's control door: test/service-*.test.ts run the real service and its fake against the
// same vectors, and agentwatch's stage 2 (the daemon's client) tests against them too. The small reference rules below
// follow the text, so a vector that breaks a rule fails here first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createPrivateKey, createPublicKey, diffieHellman } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { hostOrNull } from "../src/service/lists/hosts.ts";
import { ADDRESS_CAP_REASON, ADDRESS_SKIPPED_MANY_TEXT, ADDRESS_SKIPPED_ONE_TEXT, ADDRESSES_DAMAGED_TEXT, MAX_ADDRESSES } from "../src/service/lists/lists.ts";
import { RECEIVER_ADDRESSES } from "../src/service/lists/scopes.ts";
import { SCOPES_ADDRESSES_TEXT } from "../src/service/stage1c.ts";
import { addressesMarked, END_WHYS } from "../src/service/control.ts";
import { checkBoxHosts } from "../src/service/signin/payload.ts";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
// A missing file reads as "", so each assertion fails on its own (tests first).
const readOr = (p: string) => { try { return read(p); } catch { return ""; } };
const C12 = readOr("docs/contracts/C12.md");
const ALLOW = readOr("docs/contracts/mcp-allow-list.md");
const control = JSON.parse(read("test/vectors/control.json"));
const allowV = JSON.parse(read("test/vectors/mcp-allow-list.json"));
const endpoint = JSON.parse(read("test/vectors/endpoint.json"));
const SCOPE = new RegExp(endpoint.scope.pattern);
// The stored sign-ins (board ab-v16.97.1): C11's part on the sign-in act gives the results of the act, and the service
// design (2026-11-09) gains the rows of the sign-in design's section 10.
const C11 = readOr("docs/contracts/C11.md");
const SERVICE_DESIGN = readOr("docs/superpowers/specs/2026-11-09-self-contained-agent-browser-design.md");

const flat = (t: string) => t.replace(/\s+/g, " ");
const says = (text: string, s: string) => flat(text).includes(flat(s));
/** Board ab-4wh.17: C12's text of `service stop --blanket` (the command, stage 1b part 1), exactly. */
const STOP_BLANKET_C12 = "`agent-browser service stop --blanket --state-folder <folder>` (board ab-4wh.17; C11, the blanket profile) stops the blanket Chrome after a crash of the service, with no service running: agentwatch's unit runs it as its `ExecStopPost` on Linux, and the daemon runs it on Linux and the Mac once when the control door closes with no stop of the service that the daemon asked for. It does what the service's start does for the blanket profile (the blanket profile, below): it stops each Chrome of this user whose arguments hold `--user-data-dir=<folder>/blanket/profile` or the set-up Chrome's `--user-data-dir=<folder>/blanket-template/profile` as a whole argument, as `stop --all` stops a Chrome, and it deletes `<folder>/blanket` with no link followed; the template stays. It reads no pid file and no other state of the dead service (the state folder's mark of `stop --all` still applies: `unit.json`, or on the Mac also `agent-package-blanket/`), and it never stops the main Chrome, the unit's Xvfb or a Chrome on another profile. When `<folder>` is no state folder of the service (the rule of `stop --all`), it stops and deletes nothing. Before it acts, and again before each round of signals and before the delete, it reads the processes of this user (`/proc` on Linux, libSystem on the Mac): a process whose arguments hold `service` and `--state-folder` with that folder (as given or by its real path; on the Mac in any case) is a service that runs (a run of `service stop` is none), and then it stops and deletes nothing more. A socket file is no sign of a service. Its exit codes: 0 when it stopped what it found or found nothing (after a normal stop too: the service's own stop ends the blanket Chrome and deletes its folder); 1 when a Chrome on those profiles still runs or the folder is still there; 2 for a refused argument; 3 for a refused state folder; 4 while a service runs on the folder; 5 when it cannot tell whether one runs (the processes cannot be listed; `/proc` is mounted with `hidepid` other than 0 (such a `/proc` hides the service, which is not dumpable, or refuses its reads) or with `subset=pid` (it hides only the entries that are not a process's; the command refuses it too), or `/proc/self/mountinfo` cannot be read; a read of a process's `stat`, `status` or `cmdline` fails for another reason than the process's end, for example `EACCES`; the user of a process cannot be read; a process of this user that can be the service, whose program is node or cannot be read, has arguments that cannot be read (a process in its exit is none: on Linux its `stat` flags hold `PF_EXITING`, and its arguments and its program go with its memory before it is a zombie); or a service names its state folder by a relative path). With 2, 3, 4 or 5 it writes exactly one line on standard error (when a service's start halts its acts, it drops the lines of those acts); with 0 or 1 it writes a line for each link that it refuses, as `stop --all` does, and with 1 also a line for each thing that is left; no line names a path. When a root Chrome that it signalled has ended, or when it deleted the folder, it writes one line on standard output that names them, for example `Stopped the blanket Chrome: Chrome pid <pid>; deleted the blanket folder` (`set-up Chrome pid <pid>` for the set-up Chrome); the line names no Chrome that got no signal or still runs.";
/** The operator's sentence on the Mac while the agent Chrome waits for its extension (board ab-v16.94.19), as C12 quotes it. */
const MAC_LOAD_SENTENCE = "The agent extension did not connect to the agent Chrome. If it is not loaded there yet: in the agent Chrome open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder `<state folder>/agent-package` (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'.";
const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
const keysOf = (o: object) => Object.keys(o).sort();
// The part of a text from a bold heading to the next bold heading, or "" when it is missing.
function part(text: string, heading: string) {
  const start = text.indexOf(`**${heading}`);
  if (start < 0) return "";
  const next = text.indexOf("\n**", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}
// The rows of the Markdown table under a header line: each code span of the first cell -> the other cells.
function table(text: string, header: string) {
  const lines = text.split("\n");
  const at = lines.indexOf(header);
  assert.ok(at >= 0, `the table ${header}`);
  const rows = new Map<string, string[]>();
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith("| ")) break;
    const cells = line.slice(2, -2).split(" | ").map((c) => c.trim());
    // The names before the first " (": a note in parentheses names no row.
    for (const m of cells[0].split(" (")[0].matchAll(/`([^`]+)`/g)) rows.set(m[1], cells.slice(1));
  }
  return rows;
}
const spans = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);


// ---- C12: the reference of the door's rules, each rule from a sentence that C12 states ----

const KINDS = ["operator", "token", "daemon"];
const VIAS = ["web", "send", "cli", "config", "daemon"];
const ERRORS = ["unsupported", "bad request", "not the operator", "this prompt is gone", "no such session"];
// The errors of the stored sign-ins (C12, the stored sign-ins), and the template of the rules of `record`.
const STORE_ERRORS = [
  "the stored sign-ins have no snapshot yet", "the store is set up already", "the store is not set up", "the store is locked",
  "the sealed value cannot be opened", "the passphrase does not open the store", "the passphrase has fewer than 16 characters",
  "the store's key file is not valid", "the stored sign-in was removed", "there is no stored sign-in with this id",
  "the stored sign-in cannot be opened",
  // review-112: the names and ids of the store.
  "another stored sign-in has this name", "an offer needs a new id",
  // The daemon lead's condition of review-118b: the bound of the queue.
  "the store is busy; try again",
];
/** The errors of the agent's edits (C12, the feature sign_ins_agent): their vectors are the vectors' signInsAgent. */
const AGENT_ERRORS = [
  "this change needs the operator's approval", "the stored sign-in waits for the operator's approval",
  "the session's list does not cover the stored sign-in's host", "an agent cannot replace this stored sign-in", "a new stored sign-in needs a new id",
];
/** The errors of the username fix (C12, the feature sign_ins_username): their vectors are the vectors' signInsUsername. */
const USERNAME_ERRORS = [
  "the new username is empty", "the new username has more than 256 characters", "the new username holds a control character",
  "the new username has white space at its start or its end", "the username fix cannot be opened", "this username fix is gone", "the viewer key is not valid",
];
const RECORD_ERROR = "the stored sign-in is not valid (field <field>)";
// review-112 B5: a protection of the service's memory that does not hold (the design, section 5.5), with its reason.
const UNPROTECTED_ERROR = "the service's memory is not protected (<reason>)";
const REASONS = ["dumpable", "signal"];
const unprotectedError = (reason: string) => UNPROTECTED_ERROR.replace("<reason>", reason);
const recordError = (field: string) => RECORD_ERROR.replace("<field>", field);
const isRecordError = (e: unknown) => typeof e === "string" && /^the stored sign-in is not valid \(field (id|name|origin|path|send_to)\)$/.test(e);
/** agentwatch's user pattern (C12, provenance): a `user` that does not match is a bad request. */
const USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/;
const LINE_KEYS = ["t", "v", "id", "op", "by"];
const strings = (x: unknown) => Array.isArray(x) && x.every((s) => typeof s === "string");
const text1 = (x: unknown) => typeof x === "string" && x.length > 0;
// The field rules of the shape step: each sentence of C12's part, and the check that it states. The test below asserts
// that the part holds exactly these bullets, so the reference takes no rule that C12 does not state.
const RULES = part(C12, "The field rules (the shape step).");
const PATTERN = /`(\^[^`]+\$)`/.exec(RULES)?.[1] ?? "^$";
const scope = (x: unknown) => typeof x === "string" && new RegExp(PATTERN).test(x);
/** C11's remote scope (stage 5), by its words: two names of the scope pattern with one `/`. */
const remoteScope = (x: unknown) => typeof x === "string" && x.split("/").length === 2 && x.split("/").every(scope);
const isRoot = (r: any) => isObj(r) && Number.isSafeInteger(r.pid) && r.pid >= 2 && Number.isSafeInteger(r.start) && r.start >= 0;
/** `mcp_token` (the token design): null, or the 64 lowercase hex digits of a SHA-256. */
const FINGERPRINT = /^[0-9a-f]{64}$/;
const fingerprintOrNull = (x: unknown) => x === null || (typeof x === "string" && FINGERPRINT.test(x));
const onceEach = (list: unknown[]) => new Set(list).size === list.length;
/** The limit of the items of `context_roots` (board ab-4wh.12), as the field rules state it. */
const CONTEXT_ROOTS_MAX = 1024;
/** The snapshot's rules of the token design: one fingerprint once, one scope once in each list, no fingerprint with a null lifetime id. */
function snapshotFits(req: any): boolean {
  const ss = Array.isArray(req.sessions) ? req.sessions.filter(isObj) : [];
  const rs = Array.isArray(req.remote) ? req.remote.filter(isObj) : [];
  const fps = [...ss, ...rs].map((x: any) => x.mcp_token).filter((t: unknown) => typeof t === "string");
  return onceEach(fps) && onceEach(ss.map((s: any) => s.scope)) && onceEach(rs.map((x: any) => x.scope)) && ss.every((s: any) => s.lifetime_id !== null || s.mcp_token === null);
}
// A rule checks one field (f, its value), or the whole request against the fields of its row (whole).
type FieldRule = [string, (f: string, v: any) => boolean | null, ((req: any, fields: string[]) => boolean)?];
const FIELD_RULES: FieldRule[] = [
  ["A request carries each field of its row of the requests (for `config`, the four fields that it names), except the optional `context_roots` of `set_sessions` (below). A request that omits one of them gets `bad request`. The shape step checks no field outside its row: a side ignores a field that it does not know, and `config` passes agentwatch's other `browser.*` keys as data.",
    () => null, (req, fields) => fields.every((f) => Object.hasOwn(req, f))],
  // Board ab-v16.94.7.1 (stage 5 T1; the plan's Q8, the service's own fence): the remote items' patterns, token and count.
  ["`scope` and `list` at the top level of a request, and `sessions[].scope`, match C11's scope pattern, `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. `remote[].scope` matches C11's remote scope pattern, and its box part is `remote[].box`; `remote[].list` matches the scope pattern. A remote item's `mcp_token` is 64 lowercase hex digits, never `null`. At most 64 items of `remote` have one `box`. No item's `box` is `jobs` in any letter case: that box is the scope of a triggered job (`jobs/<kind>`), and the daemon never sends it.",
    (f, v) => (f === "scope" || f === "list" ? scope(v)
      : f === "remote" ? Array.isArray(v) && v.every((x: any) => !isObj(x) || (remoteScope(x.scope) && x.scope.split("/")[0] === x.box && String(x.box).toLowerCase() !== "jobs" && scope(x.list) && typeof x.mcp_token === "string" && FINGERPRINT.test(x.mcp_token)))
        && [...new Set(v.filter(isObj).map((x: any) => x.box))].every((b) => v.filter((x: any) => isObj(x) && x.box === b).length <= 64)
      : null)],
  ["A root (`roots` of `set_sessions`, and each item of `context_roots`) follows C11's root rule: an object with an integer `pid` from 2 to 2^53 - 1 and an integer `start` from 0 to 2^53 - 1. One root that breaks it makes the whole request a bad request (C11's line drops such an item; a snapshot of the daemon is never applied in part).", () => null],
  ["`sessions` is a list of objects with a `scope`, a `repo` (a string or `null`), `roots` (a list of roots), a `cgroup` (a string or `null`), a `lifetime_id` (a string or `null`) and an `mcp_token`. `remote` is a list of objects with the strings `scope`, `box` and `list` and an `mcp_token`. `box` is an object with the lists of strings `hosts` and `cookie_names`.",
    (f, v) => f === "sessions" ? Array.isArray(v) && v.every((s: any) => isObj(s) && scope(s.scope) && (s.repo === null || typeof s.repo === "string") && Array.isArray(s.roots) && s.roots.every(isRoot) && (s.cgroup === null || typeof s.cgroup === "string") && (s.lifetime_id === null || typeof s.lifetime_id === "string"))
      : f === "remote" ? Array.isArray(v) && v.every((x: any) => isObj(x) && typeof x.scope === "string" && typeof x.box === "string" && typeof x.list === "string")
      : f === "box" ? isObj(v) && strings(v.hosts) && strings(v.cookie_names) : null],
  // Board ab-4wh.12 (aw-lead's shape, 2026-11-26): the roots of the local sessions that no item names, with no scope.
  ["`context_roots` (board ab-4wh.12) is optional. It is a list of at most 1024 roots, and it names no scope: the roots of the local sessions that no item of `sessions` names (today the sessions of a launch name that two live sessions have, below). A `context_roots` that is not a list, or that has more than 1024 items, makes the whole request a bad request. The daemon sends it only to a service whose hello lists the feature `context_roots`. Such a service holds each of its roots as a root of the relay's gate that admits no connection (C11, the service's sessions), and each `set_sessions` replaces them: after a snapshot without the field, the service holds none of the field's roots. A service without the feature (the fake) checks the field and keeps no root of it.",
    () => null, (req, fields) => !fields.includes("sessions") || !Object.hasOwn(req, "context_roots") || (Array.isArray(req.context_roots) && req.context_roots.length <= CONTEXT_ROOTS_MAX && req.context_roots.every(isRoot))],
  // The token design (board ab-v16.94.10; this stage, board ab-v16.94.5): the fingerprint of each session's connection token, never the token.
  ["`mcp_token` (of an item of `sessions` or of `remote`) is `null` or 64 lowercase hex digits: the fingerprint of the session's connection token, the lowercase hex SHA-256 of the token's ASCII bytes (the connection tokens, below). It is never the token itself.",
    (f, v) => (f === "sessions" || f === "remote" ? Array.isArray(v) && v.every((x: any) => !isObj(x) || fingerprintOrNull(x.mcp_token)) : null)],
  // The mark (C12, the mark): the shape step takes every value of a session's `addresses`, so the rule checks nothing.
  ["`addresses` of an item of `sessions` (the mark, in the part of stage 1c, below) is optional, and the shape step refuses no value of it, unlike `blanket`: with no key or with `true` the item has no mark, and with `false` or any other value (a string, a number, `null`, a list or an object) the item is marked, so a value that the service does not know fails closed.",
    () => null],
  ["One fingerprint appears at most once in a snapshot (in `sessions` and `remote` together). One scope appears at most once in `sessions`, and one remote scope at most once in `remote` (stage 5): the daemon sends no item for a launch name that two live sessions have, so neither of them gets a list or a token. To a service whose hello lists `context_roots`, the daemon sends their roots in `context_roots` (above). The daemon sends `session_ended` for a launch name only when the last live session of that name ends: when one of two live sessions of a name ends, its next snapshot names the survivor with the survivor's own `lifetime_id` and an `mcp_token` that is the fingerprint of the token that the daemon minted at the survivor's own launch, or `null` when it minted none then (a session launched while the name was shared has none, so agentwatch writes no MCP entry for it: its client sends no `Authorization` header and gets the first 401 of C11's step 7, and only a request with a bearer gets the second 401). An item with `\"lifetime_id\":null` has `\"mcp_token\":null`. A snapshot that breaks one of these rules gets `bad request`, and the service keeps its old snapshot.",
    () => null, (req, fields) => !fields.includes("sessions") || snapshotFits(req)],
  ["`enabled` and `control` are booleans; `chrome_bin` is a string or `null`; `chrome_args` is a list of strings.",
    (f, v) => (f === "enabled" || f === "control" ? typeof v === "boolean" : f === "chrome_bin" ? v === null || typeof v === "string" : f === "chrome_args" ? strings(v) : null)],
  ["`add` and `remove` are lists of strings, and each entry is checked later by the host rules (`list_set`, below). `prompt` and `host` are strings of one character or more.",
    (f, v) => (f === "add" || f === "remove" ? strings(v) : f === "prompt" || f === "host" ? text1(v) : null)],
  ["`payload` is an object. The shape step checks no more of it: the C2 check comes after the kind check, so an `import` with a token's kind gets `not the operator`, whatever its payload.",
    (f, v) => (f === "payload" ? isObj(v) : null)],
  ["`sealed` (the pane's seal) is an object with the strings `text`, `sender`, `rid` and `at`. `record` is an object with the strings `id`, `name`, `origin` and `path` and the list of strings `send_to`. `offer` is a boolean. The shape step checks no more of them: the rules of the stored sign-ins (below) come after the kind check.",
    (f, v) => f === "sealed" ? isObj(v) && ["text", "sender", "rid", "at"].every((k) => typeof v[k] === "string")
      : f === "record" ? isObj(v) && ["id", "name", "origin", "path"].every((k) => typeof v[k] === "string") && strings(v.send_to)
      : f === "offer" ? typeof v === "boolean" : null],
  ["`key` is `null` or an object, and `records` is a list of objects. The shape step checks no more of them: a key or a record that breaks the rules of the stored sign-ins breaks only itself (below).",
    (f, v) => (f === "key" ? v === null || isObj(v) : f === "records" ? Array.isArray(v) && v.every(isObj) : null)],
  // review-112 B4: the field of sign_in_start_again is `credential`, because `id` is a line key.
  ["`credential` is a string of `c-` and 8 lowercase hex digits: a credential's id, as in a record. Its name is not `id`, because `id` is a line key.",
    (f, v) => (f === "credential" ? typeof v === "string" && /^c-[0-9a-f]{8}$/.test(v) : null)],
  // The username fix (the feature sign_ins_username): the store checks the fix's form; the card's key has a sender key's form.
  ["`fix` (the feature `sign_ins_username`) is an object. The shape step checks no more of it: a `fix` that breaks the form of a username fix gets `the username fix cannot be opened` (the stored sign-ins, below). `viewer` (the same feature) is a public key in the form of the `sender` of a pane's seal: the standard base64 of 32 bytes, in its one spelling.",
    (f, v) => (f === "fix" ? isObj(v) : f === "viewer" ? typeof v === "string" && /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v, "base64").toString("base64") === v : null)],
  // The recording lease: set_lease's own scope rule (a whole rule: the field rule of `scope` above is for each other op).
  ["`scope` of `set_lease` is `null` or matches C11's scope pattern or C11's remote scope pattern.",
    () => null, (req) => req.op !== "set_lease" || req.scope === null || scope(req.scope) || remoteScope(req.scope)],
  ["`until_ms` is a non-negative integer of at most 2^53 - 1: a time in milliseconds since 1970-01-01T00:00:00Z, read on the clock of the box (the daemon and the service run on one box). With `\"scope\": null` it may be omitted.",
    (f, v) => (f === "until_ms" ? Number.isSafeInteger(v) && v >= 0 : null)],
  // The repo profiles (the per-repo profiles design, part 1): the send's receivers, checked only with the feature.
  ["`profiles` of `import` is optional, and only a service whose hello lists `repo_profiles` checks it (the repo profiles, below). It is a list of 1 to 256 strings, each once, and each matches C11's scope pattern: as many keys as a grant's `repos` may hold. The cap `max_profiles` bounds the Chromes that run at once, not the keys: the send imports into one profile at a time, and a start that the cap refuses fails only that profile's import. A `profiles` that breaks this makes the whole request a bad request.",
    () => null, (req) => req.op !== "import" || !Object.hasOwn(req, "profiles") || profilesFit(req.profiles)],
  ["`domain` of `send_profiles` follows C2's rule of a payload's `domain`: a host that the host rules give back as it is. Only a service whose hello lists `repo_profiles` has the op (the repo profiles, below).",
    (f, v) => (f === "domain" ? typeof v === "string" && hostOrNull(v) === v : null)],
  // The programs (the operator's approval, 2026-12-13): the field of set_sessions (its items' rules are the reference of
  // the programs, below) and the field of program_remove, each only with the feature.
  ["`programs` of `set_sessions` is optional, and only a service whose hello lists `programs` checks it, by the rules of its items (the programs, below): a `programs` that breaks one of them makes the whole request a bad request. Such a service also takes a `sessions` item or a `remote` item whose scope starts with `prog.`, in any letter case, and a `session_ended` or a `launch_check` with such a scope, as a break of this rule: that prefix is the programs' (the programs, below).",
    () => null, (req) => (req.op === "session_ended" || req.op === "launch_check" ? !progScope(req.scope)
      : req.op !== "set_sessions" || ((!Object.hasOwn(req, "programs") || programsFit(req.programs, "unit", req.box?.hosts)) && ![req.sessions, req.remote].some((l) => Array.isArray(l) && l.some(progSession))))],
  ["`program` of `program_remove` is a program's key: `prog-` and 16 lowercase hex digits. Only a service whose hello lists `programs` has the op (the programs, below).",
    (f, v) => (f === "program" ? typeof v === "string" && PROGRAM_KEY.test(v) : null)],
];
/** `profiles` of `import` (C12, the field rules): 1 to 256 strings (a grant's most keys), each once, each of the scope pattern. */
function profilesFit(v: unknown): boolean {
  return Array.isArray(v) && v.length >= 1 && v.length <= 256 && v.every(scope) && new Set(v).size === v.length;
}
const fieldFits = (f: string, v: unknown) => FIELD_RULES.every(([, check]) => check(f, v) !== false);
const requestFits = (req: any, fields: string[]) => FIELD_RULES.every(([, , whole]) => !whole || whole(req, fields));
// Each op of C12: its fields (from C12's table) and the kinds that it takes (null: any kind).
const OWN = ["daemon"], ACT = ["operator"], START = ["operator", "token"];
// sign_ins_lock: the operator, or the daemon at the uninstall and at the gate's off (also at a connect while the gate is
// off); sign_in_seal with "offer":true: only kind token.
const LOCK = ["operator", "daemon"], OFFER = ["token"];
const SIGN_IN_OPS = ["sign_ins_setup", "sign_ins_unlock", "sign_ins_lock", "sign_ins_rekey", "sign_in_seal", "sign_in_reseal", "sign_in_start_again", "sign_ins"];
const AGENT_OPS = ["sign_in_fix", "sign_in_agent_seal"];
/** The ops of the username fix (C12, the feature sign_ins_username): its vectors are the vectors' signInsUsername. */
const USERNAME_OPS = ["sign_in_username_fix", "sign_in_username_show", "sign_in_username_approve"];
const OPS: Record<string, { fields: string[]; kinds: string[] | null }> = {
  sign_ins_setup: { kinds: ACT, fields: ["sealed"] },
  sign_ins_unlock: { kinds: ACT, fields: ["sealed"] },
  sign_ins_lock: { kinds: LOCK, fields: [] },
  sign_ins_rekey: { kinds: ACT, fields: ["sealed"] },
  sign_in_seal: { kinds: ACT, fields: ["record", "offer", "sealed"] },
  sign_in_reseal: { kinds: ACT, fields: ["record"] },
  sign_in_start_again: { kinds: ACT, fields: ["credential"] },
  sign_ins: { kinds: OWN, fields: ["key", "records"] },
  sign_in_fix: { kinds: OFFER, fields: ["record", "scope"] },
  sign_in_agent_seal: { kinds: OFFER, fields: ["record", "scope", "sealed"] },
  sign_in_username_fix: { kinds: OFFER, fields: ["credential", "scope", "sealed"] },
  sign_in_username_show: { kinds: ACT, fields: ["fix", "viewer"] },
  sign_in_username_approve: { kinds: ACT, fields: ["fix"] },
  config: { kinds: OWN, fields: ["enabled", "control", "chrome_bin", "chrome_args"] },
  set_sessions: { kinds: OWN, fields: ["sessions", "remote", "box"] },
  session_ended: { kinds: OWN, fields: ["scope"] },
  launch_check: { kinds: OWN, fields: ["scope"] },
  list_set: { kinds: ACT, fields: ["list", "add", "remove"] },
  prompt_allow: { kinds: ACT, fields: ["prompt", "host", "list"] },
  prompt_dismiss: { kinds: ACT, fields: ["prompt"] },
  import: { kinds: ACT, fields: ["payload"] },
  start: { kinds: START, fields: [] },
  stop: { kinds: START, fields: [] },
  status: { kinds: null, fields: [] },
  lists_get: { kinds: null, fields: [] },
  prompts_get: { kinds: null, fields: [] },
  endpoint: { kinds: null, fields: ["scope"] },
  sender: { kinds: null, fields: [] },
  set_lease: { kinds: OWN, fields: ["scope", "until_ms"] },
};
// The Mac profiles design, part 3: the ops of the feature travel, rows of the requests' table apart from OPS (the fake
// has none of them, and their vectors come with the travel's code).
const TRAVEL_OPS: Record<string, { fields: string[]; kinds: string[] | null }> = {
  travel_key_new: { kinds: ["daemon"], fields: [] },
  travel_key: { kinds: ["daemon"], fields: ["key"] },
  travel_take: { kinds: ["daemon"], fields: ["box", "kind"] },
  travel_sent: { kinds: ["daemon"], fields: ["send", "outcome", "code", "data"] },
  travel_end: { kinds: ["operator", "token", "daemon"], fields: ["travel", "mode", "why"] },
};
// The operator's captcha click: the ops of the feature tab_view, rows of the requests' table apart from OPS (the fake has none).
const VIEW_OPS: Record<string, { fields: string[]; kinds: string[] | null }> = {
  tab_view: { kinds: ["operator"], fields: ["scope", "mode"] },
  tab_input: { kinds: ["operator"], fields: ["view", "seq", "event"] },
};
const VIEW_EVENTS: Record<string, string[]> = { tab_frame: ["view", "seq", "w", "h", "bytes", "jpeg"], tab_view_end: ["view", "scope", "tab", "reason"] };
const byFits = (by: any) => isObj(by) && keysOf(by).join() === "kind,user,via" && KINDS.includes(by.kind) && typeof by.user === "string" && USER.test(by.user) && VIAS.includes(by.via);
type Prompt = { id: string; host: string; list: string };
// The service's error for a request, in C12's order (null: the service applies it). `scopes`: the scopes of the last
// set_sessions less the ones that ended since (for endpoint's `no such session`).
function serviceError(req: any, state: { prompts: Prompt[]; scopes?: Set<string> }): string | null {
  const o = OPS[req.op];
  if (!o) return "unsupported";
  const lease = req.op === "set_lease";
  const fields = lease && req.scope === null && !Object.hasOwn(req, "until_ms") ? ["scope"] : o.fields;
  if (!byFits(req.by) || !requestFits(req, fields) || !fields.every((f) => (lease && f === "scope") || fieldFits(f, req[f]))) return "bad request";
  const kinds = req.op === "sign_in_seal" && req.offer === true ? OFFER : o.kinds;
  if (kinds !== null && !kinds.includes(req.by.kind)) return kinds === ACT ? "not the operator" : "bad request";
  const p = state.prompts.find((x) => x.id === req.prompt);
  if (req.op === "prompt_dismiss" && !p) return "this prompt is gone";
  if (req.op === "prompt_allow" && (!p || p.host !== req.host || p.list !== req.list)) return "this prompt is gone";
  if (req.op === "endpoint" && state.scopes && !state.scopes.has(req.scope)) return "no such session";
  return null;
}
// ---- The stored sign-ins: the reference of C12's rules (the part "The stored sign-ins") ----
// The vectors' fake values (state.sign_ins): the fake opens no seal and makes no key, so the reference answers the same
// fixed values, and it checks each rule that needs no key: the rules of `record`, the order of the checks, the snapshot,
// the state, the `rid` of a pane's seal, the KDF bounds, the fields that the service seals, the generation and the
// removed ids.
const LOOPBACK = (h: string) => h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1";
/** `origin`: a URL origin as the WHATWG URL parser gives it, `https:`, or `http:` with a loopback host. */
function originFits(o: unknown): boolean {
  if (typeof o !== "string" || !URL.canParse(o)) return false;
  const u = new URL(o);
  return u.origin === o && (u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK(u.hostname)));
}
/** The first field of `record` that breaks its rule, in the order of C12's text, or null. */
function recordBreaks(r: any): string | null {
  if (!/^c-[0-9a-f]{8}$/.test(r.id)) return "id";
  if (!scope(r.name)) return "name";
  if (!originFits(r.origin)) return "origin";
  // review-118 note 8: printable ASCII only, as the binding needs.
  if (!/^\/[\x20-\x7e]*$/.test(r.path) || /[?#]/.test(r.path)) return "path";
  if (!r.send_to.includes(r.origin) || !r.send_to.every(originFits) || new Set(r.send_to).size !== r.send_to.length) return "send_to";
  return null;
}
const B64URL = /^[A-Za-z0-9_-]+$/;
/** The KDF bounds of a `key`: scrypt, N a power of two from 2^15 to 2^18, r 8, p 1, a salt of 16 bytes. */
function kdfFits(key: any): boolean {
  const k = key?.kdf;
  return isObj(k) && k.name === "scrypt" && Number.isSafeInteger(k.n) && k.n >= 2 ** 15 && k.n <= 2 ** 18 && (k.n & (k.n - 1)) === 0 && k.r === 8 && k.p === 1
    && typeof k.salt === "string" && B64URL.test(k.salt) && Buffer.from(k.salt, "base64url").length === 16;
}
/** A `key` that the service takes: a string `public`, an object `wrapped` of the strings `iv`, `ct` and `tag`, and the KDF bounds. */
const keyFits = (key: any) => isObj(key) && key.v === 1 && typeof key.public === "string" && isObj(key.wrapped) && ["iv", "ct", "tag"].every((k) => typeof key.wrapped[k] === "string") && kdfFits(key);
/** The form of a pane's seal's `rid` and `at` (C12, the pane's seal). */
const RID = /^[A-Za-z0-9_-]{22,64}$/, AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/;
/** An `at` of that form that is a real time in UTC (open point 8 of PR #112): the date and the time exist. */
const realTime = (at: string) => { const t = Date.parse(at); return Number.isFinite(t) && new Date(t).toISOString() === (at.length === 20 ? `${at.slice(0, 19)}.000Z` : at); };
type Store = { snap: null | { key: any; records: any[] }; open: boolean; openPublic: string | null; highest: Map<string, number>; removed: Set<string>; rids: Set<string>; unprotected: string | null; sessions: Map<string, string | null>; fixes: Set<string> };
const newStore = (unprotected: string | null = null): Store => ({ snap: null, open: false, openPublic: null, highest: new Map(), removed: new Set(), rids: new Set(), unprotected, sessions: new Map(), fixes: new Set() });
/** JSON with sorted keys at each level. */
const canonicalJson = (x: unknown): string => Array.isArray(x) ? `[${x.map(canonicalJson).join(",")}]`
  : isObj(x) ? `{${keysOf(x).map((k) => `${JSON.stringify(k)}:${canonicalJson(x[k])}`).join(",")}}` : JSON.stringify(x) ?? "undefined";
/** C12, the show: a key that X25519 refuses (a key of low order) gives no shared secret but zeros, for each scalar. */
function lowOrder(viewer: string): boolean {
  const priv = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), Buffer.alloc(32, 9)]), format: "der", type: "pkcs8" });
  try {
    const pub = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), Buffer.from(viewer, "base64")]), format: "der", type: "spki" });
    return diffieHellman({ privateKey: priv, publicKey: pub }).every((b) => b === 0);
  } catch { return true; }
}
/** Another approved record of the last snapshot has this name (C12, names and ids). */
const nameTaken = (st: Store, id: string, name: string) => (st.snap?.records ?? []).some((x: any) => x.id !== id && x.name === name && x.approved === true);
const storeState = (st: Store) => (st.open ? "open" : st.snap && st.snap.key !== null ? "locked" : "none");
/** A record of the last snapshot that opens, as far as the fake values tell: its gen, and no removed id. */
const opens = (st: Store, x: any) => Number.isSafeInteger(x.gen) && x.gen >= 1 && x.gen >= (st.highest.get(x.id) ?? 0) && !st.removed.has(x.id);
/** The scope's list (the vectors' lists: no-repo for no repo, else the list of the lowercased repo) covers a host: an entry covers itself and each subdomain. */
const listOf = (repo: string | null): string[] => (repo === null ? control.state.lists.find((l: any) => l.name === "no-repo") : control.state.lists.find((l: any) => typeof l.repo === "string" && l.repo.toLowerCase() === repo.toLowerCase()))?.allow ?? [];
const listCovers = (repo: string | null, host: string) => listOf(repo).some((e: string) => host === e || host.endsWith(`.${e}`));
/** C12's subdomain rule: the same scheme and port, and the old host or a host that ends with "." and the old host. */
const subdomain = (origin: string, next: string) => { const a = new URL(origin), b = new URL(next); return a.protocol === b.protocol && a.port === b.port && (b.hostname === a.hostname || b.hostname.endsWith(`.${a.hostname}`)); };
const sameJson = (a: unknown, b: unknown): boolean => Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]))
  : isObj(a) ? isObj(b) && keysOf(a).join() === keysOf(b).join() && keysOf(a).every((k) => sameJson(a[k], b[k])) : a === b;
/** C12, the operator's approval of a fix: a new name of a record not by an agent, a new origin off the subdomain rule, a change of the mark, or another by, approved, repos or agent. */
function needsOperator(old: any, r: any): boolean {
  if (r.name !== old.name && old.by !== "agent") return true;
  if (r.origin !== old.origin && !subdomain(old.origin, r.origin)) return true;
  if (r.send_to.some((o: string) => !old.send_to.includes(o) && !subdomain(old.origin, o))) return true;
  if ((r.agent_typing === true) !== (old.agent_typing === true)) return true;
  return ["by", "approved", "repos", "agent"].some((k) => Object.hasOwn(r, k) && (!Object.hasOwn(old, k) || !sameJson(r[k], old[k])));
}
/** The fields that the service seals (C12): v 1, the next gen, repos null, and the mark and agent only when present. */
function sealAs(st: Store, S: any, r: any, o: { by: string; typing: boolean; send_to: string[]; agent?: unknown }) {
  const gen = (st.highest.get(r.id) ?? 0) + 1;
  st.highest.set(r.id, gen);
  const record = { v: 1, id: r.id, gen, name: r.name, origin: r.origin, path: r.path, send_to: [...o.send_to], repos: null, by: o.by, approved: true, ...(o.typing ? { agent_typing: true } : {}), ...(o.agent !== undefined ? { agent: o.agent } : {}) };
  return { data: { record, sealed: S.sealed } };
}
/**
 * C12's answer of an op of the stored sign-ins after the kind check: the rules of record, the snapshot, the state, the
 * protections, the pane's seal, then the op's own checks (review-112: the order of each op's own checks).
 */
function storeAnswer(req: any, st: Store, S: any): { error: string } | { data: Record<string, unknown> } {
  const err = (error: string) => ({ error });
  if (["sign_in_seal", "sign_in_reseal", ...AGENT_OPS].includes(req.op)) { const f = recordBreaks(req.record); if (f) return err(recordError(f)); }
  if (req.op === "sign_ins_lock") { st.open = false; return { data: {} }; }
  if (req.op === "sign_ins") {
    // A record that breaks its shape still holds its id (a string) for the removed ids (review-112).
    const ids = new Set(req.records.map((r: any) => r.id));
    for (const r of st.snap?.records ?? []) if (!ids.has(r.id)) st.removed.add(r.id);
    for (const r of req.records) if (Number.isSafeInteger(r.gen) && r.gen >= 1 && r.gen > (st.highest.get(r.id) ?? 0)) st.highest.set(r.id, r.gen);
    if (req.key === null || req.key.public !== st.openPublic) st.open = false;
    st.snap = { key: req.key, records: req.records };
    return { data: { records: req.records.length } };
  }
  if (!st.snap) return err("the stored sign-ins have no snapshot yet");
  const state = storeState(st);
  // The pane's seal: the form of rid and at, a rid seen in the last 120 s, and the vectors' seal more than 120 s from the clock.
  const seal = () => {
    if (!RID.test(req.sealed.rid) || !AT.test(req.sealed.at) || !realTime(req.sealed.at) || req.sealed.text === S.stale_seal || st.rids.has(req.sealed.rid)) return false;
    st.rids.add(req.sealed.rid);
    return true;
  };
  const sealed = err("the sealed value cannot be opened");
  // The vectors' seal texts of a new passphrase of fewer than 16 characters: the set-up's and the rekey's.
  const short = (text: string) => text === S.short_passphrase || text === S.short_rekey;
  const unprotected = st.unprotected === null ? null : err(unprotectedError(st.unprotected));
  switch (req.op) {
    case "sign_ins_setup":
      if (st.snap.key !== null || st.open) return err("the store is set up already");
      if (unprotected) return unprotected;
      if (!seal()) return sealed;
      if (short(req.sealed.text)) return err("the passphrase has fewer than 16 characters");
      st.open = true; st.openPublic = S.key.public;
      return { data: { key: S.key } };
    case "sign_ins_unlock":
      if (st.open) return { data: {} };
      if (st.snap.key === null) return err("the store is not set up");
      if (unprotected) return unprotected;
      if (!seal()) return sealed;
      if (!keyFits(st.snap.key)) return err("the store's key file is not valid");
      if (req.sealed.text === S.wrong_passphrase) return err("the passphrase does not open the store");
      st.open = true; st.openPublic = st.snap.key.public;
      return { data: {} };
    case "sign_ins_rekey":
      if (state === "none" || st.snap.key === null) return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      if (!seal()) return sealed;
      // The new passphrase's length first (the vectors' short_passphrase also holds an old one that does not open).
      if (short(req.sealed.text)) return err("the passphrase has fewer than 16 characters");
      if (!keyFits(st.snap.key)) return err("the store's key file is not valid");
      if (req.sealed.text === S.wrong_passphrase) return err("the passphrase does not open the store");
      return { data: { key: S.rekeyed } };
    case "sign_in_seal": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      if (!seal()) return sealed;
      const r = req.record;
      const offer = req.offer === true;
      if (st.removed.has(r.id)) return err("the stored sign-in was removed");
      // Open point 10 of PR #112: also an id that has a highest gen (of a sign_ins, or of the service's own seal since).
      if (offer && (st.snap.records.some((x: any) => x.id === r.id) || st.highest.has(r.id))) return err("an offer needs a new id");
      if (!offer && nameTaken(st, r.id, r.name)) return err("another stored sign-in has this name");
      const gen = (st.highest.get(r.id) ?? 0) + 1;
      st.highest.set(r.id, gen);
      const record = { v: 1, id: r.id, gen, name: r.name, origin: r.origin, path: r.path, send_to: offer ? [r.origin] : [...r.send_to], repos: null, by: offer ? "offer" : "operator", approved: !offer };
      return { data: { record, sealed: S.sealed } };
    }
    case "sign_in_reseal": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      const r = req.record;
      const old = st.snap.records.find((x: any) => x.id === r.id);
      if (!old) return err("there is no stored sign-in with this id");
      if (!opens(st, old)) return err("the stored sign-in cannot be opened");
      if (nameTaken(st, r.id, r.name)) return err("another stored sign-in has this name");
      return sealAs(st, S, r, { by: old.by, typing: r.agent_typing === true, send_to: r.send_to, agent: old.agent });
    }
    // The agent's edits (C12, the calling session, the field fix and an agent's seal; the feature sign_ins_agent).
    case "sign_in_fix": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      const r = req.record;
      if (!st.sessions.has(req.scope)) return err("no such session");
      const old = st.snap.records.find((x: any) => x.id === r.id);
      // C12, the list of a fix.
      if (!old || !originFits(old.origin) || !Array.isArray(old.send_to) || !old.send_to.every(originFits) || ![old.origin, ...old.send_to].every((o: string) => listCovers(st.sessions.get(req.scope)!, new URL(o).hostname))) return err("there is no stored sign-in with this id");
      if (old.approved === false) return err("the stored sign-in waits for the operator's approval");
      if (!opens(st, old)) return err("the stored sign-in cannot be opened");
      if (nameTaken(st, r.id, r.name)) return err("another stored sign-in has this name");
      if (needsOperator(old, r)) return err("this change needs the operator's approval");
      return sealAs(st, S, r, { by: old.by, typing: old.agent_typing === true, send_to: r.send_to, agent: old.agent });
    }
    case "sign_in_agent_seal": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      if (!seal()) return sealed;
      const r = req.record;
      if (!st.sessions.has(req.scope)) return err("no such session");
      const repo = st.sessions.get(req.scope)!;
      if (!listCovers(repo, new URL(r.origin).hostname)) return err("the session's list does not cover the stored sign-in's host");
      if (st.removed.has(r.id)) return err("the stored sign-in was removed");
      const held = st.snap.records.find((x: any) => x.id === r.id);
      if (held) {
        if (held.by !== "agent" || !isObj(held.agent) || held.agent.repo !== (repo === null ? null : repo.toLowerCase())) return err("an agent cannot replace this stored sign-in");
        if (!opens(st, held) || !originFits(held.origin)) return err("the stored sign-in cannot be opened");
        if (!listCovers(repo, new URL(held.origin).hostname)) return err("the session's list does not cover the stored sign-in's host");
      } else if (st.highest.has(r.id)) return err("a new stored sign-in needs a new id");
      if (nameTaken(st, r.id, r.name)) return err("another stored sign-in has this name");
      return sealAs(st, S, r, { by: "agent", typing: true, send_to: [r.origin], agent: { repo: repo === null ? null : repo.toLowerCase(), scope: req.scope } });
    }
    // The username fix (C12, the feature sign_ins_username), with the fake's values: the vectors' stand-in seal texts of the
    // four rules of a new username, and a fix that opens only as the vectors gave it (the fixes of their answers).
    case "sign_in_username_fix": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      if (!seal()) return sealed;
      const rule = ([[S.empty_username, "the new username is empty"], [S.long_username, "the new username has more than 256 characters"], [S.control_username, "the new username holds a control character"], [S.space_username, "the new username has white space at its start or its end"]] as const).find(([t]) => t === req.sealed.text);
      if (rule) return err(rule[1]);
      if (!st.sessions.has(req.scope)) return err("no such session");
      const old = st.snap.records.find((x: any) => x.id === req.credential);
      if (!old || !originFits(old.origin) || !Array.isArray(old.send_to) || !old.send_to.every(originFits) || ![old.origin, ...old.send_to].every((o: string) => listCovers(st.sessions.get(req.scope)!, new URL(o).hostname))) return err("there is no stored sign-in with this id");
      if (old.approved === false) return err("the stored sign-in waits for the operator's approval");
      if (!opens(st, old)) return err("the stored sign-in cannot be opened");
      const fix = S.fixOf(old.id, old.gen, req.scope);
      st.fixes.add(canonicalJson(fix));
      return { data: { fix } };
    }
    case "sign_in_username_show": case "sign_in_username_approve": {
      if (state === "none") return err("the store is not set up");
      if (state === "locked") return err("the store is locked");
      if (!st.fixes.has(canonicalJson(req.fix))) return err("the username fix cannot be opened");
      const f = req.fix;
      const old = st.snap.records.find((x: any) => x.id === f.credential);
      if (Date.parse(f.expires) <= S.clock || !old || st.removed.has(f.credential) || old.gen !== f.gen || (st.highest.get(f.credential) ?? 0) !== f.gen) return err("this username fix is gone");
      if (req.op === "sign_in_username_show") return lowOrder(req.viewer) ? err("the viewer key is not valid") : { data: { shown: S.shown } };
      if (!opens(st, old)) return err("the stored sign-in cannot be opened");
      return sealAs(st, S, old, { by: old.by, typing: old.agent_typing === true, send_to: old.send_to, agent: old.agent });
    }
    case "sign_in_start_again":
      // review-112 B4: it needs no state; an id that the last snapshot does not hold gets the reseal's text.
      // Open point 9 of PR #112: a removed id is no credential, also when a later sign_ins holds its file again.
      if (!st.snap.records.some((x: any) => x.id === req.credential) || st.removed.has(req.credential)) return err("there is no stored sign-in with this id");
      return { data: {} };
  }
  throw new Error(`not an op of the stored sign-ins: ${req.op}`);
}

/** C12's line rules for the bytes of one line (with its newline): true when the line closes the connection. */
function lineCloses(bytes: Buffer): boolean {
  const line = bytes.subarray(0, bytes.length - 1);
  if (bytes[bytes.length - 1] !== 10 || line.includes(10) || line.includes(13)) return true;
  if (line[0] === 0xef && line[1] === 0xbb && line[2] === 0xbf) return true;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(line); } catch { return true; }
  let msg: unknown;
  try { msg = JSON.parse(text); } catch { return true; }
  return !isObj(msg) || (msg.t === "req" && typeof msg.id !== "string");
}
// Each event of C12 and its fields (stopped with the reason stop also has by).
// The Mac profiles design, part 3: the events of the feature travel, rows of the event table apart from EVENTS (their
// vectors come with the travel's code).
const TRAVEL_EVENTS: Record<string, string[]> = {
  travel_send: ["send", "box", "kind"],
  travel: ["travel", "role", "box", "repo", "state", "parts", "back_by_ms", "since", "at"],
};
const EVENTS: Record<string, string[]> = {
  ready: ["chrome_pid", "chrome_version", "extension_version", "endpoint"],
  prompt: ["id", "state", "host", "scope", "list", "from", "warnings"],
  stopped: ["reason"],
  chrome: ["version", "update"],
  error: ["op", "user", "domain", "counts"],
  sign_in: ["phase", "act", "scope", "repo", "id", "name", "origin", "at"],
  sign_ins: ["state", "pane_key"],
  // Board ab-v16.118; its vectors from board ab-v16.119.
  receiver_off: ["reason", "reasons", "chrome_pid"],
  // Only with repo profiles: its vectors are repoProfiles.events.
  failed_closed: ["state"],
};
/** C12's bound of `reasons` and the disable reason of developer mode (the event table's row of `receiver_off`). */
const OFF_REASONS_MAX = 8, DEVELOPER_MODE = 16777216;
// An event's fields, with the extra fields of a stop (`by`) and of a sign-in act's end (`result`, `ms`, `blocked`, `guarded`,
// `stopped_now`: review-112 B1 and B4).
const END_KEYS = ["result", "ms", "blocked", "guarded", "stopped_now"];
const eventKeys = (ev: any) => ["ev", "t", ...EVENTS[ev.ev], ...(ev.ev === "stopped" && ev.reason === "stop" ? ["by"] : []), ...(ev.ev === "sign_in" && ev.phase === "end" ? END_KEYS : []),
  ...(ev.ev === "sign_in" && ev.phase === "end" && Object.hasOwn(ev, "dropped") ? ["dropped"] : [])].sort();
// The Mac profiles design, part 3: each text as part 3's TRAVEL changed it.
const sayAll =(text: string, list: string[], what = "C12") => { for (const s of list) assert.ok(says(text, programsNow(travelNow(s))), `${what} says: ${s}`); };

test("C12's master is this file (board ab-v16.94.1): new, two parties, its source, the stages, and no use before stage 1", () => {
  assert.ok(C12.startsWith("# C12. The control door (agent-browser's service <-> the agentwatch daemon)\n"), "the heading");
  sayAll(C12, [
    "This file is the master for C12. C12 is new in board task ab-v16.94.1, stage 0 of the self-contained agent browser.",
    "It binds this repository (the service, `agent-browser service`) and agentwatch (its daemon), and no other.",
    "Its source is the design `docs/superpowers/specs/2026-11-09-self-contained-agent-browser-design.md`, section 7.1: the daemon lead's proposal and review (R1, R7, m1, C4, C7 and C8), the operator's answers of 2026-11-10 (its section 19), and the daemon lead's answers to stage 0's choices (2026-11-10).",
    "The vectors: `test/vectors/control.json`.",
    "| The door, its admission, the hello, the service's answers and its events | agent-browser's service | stage 1 (boards ab-v16.94.2 to ab-v16.94.5), off by default |",
    "| The client, its check of the service, the provenance and the requests | the agentwatch daemon | stage 2, off by default |",
    "Nothing uses C12 before stage 1. The old daemon path stays the default, and it does not change, until stage 3 turns the switch on for a box (with the operator's approval).",
    "The switch moves the parties of C4 and C10 from the daemon to the service on that box; C12 is how the daemon then talks to the service.",
  ]);
});

test("C12 states the door: compact UTF-8 lines, the daemon's own size check (413), and the log rule", () => {
  sayAll(part(C12, "The door."), [
    "A Unix socket with mode 0600, `control.sock`, in the service's run folder (mode 0700): `$XDG_RUNTIME_DIR/agent-browser/` on Linux, `~/.cache/agent-browser/run/` on the Mac. A path is at most 103 bytes. The door has no TCP port.",
    "One JSON object per line, in compact UTF-8 with a newline at its end: no ASCII escapes of characters that UTF-8 can hold (with them a valid C2 payload can grow to three times its size).",
    "A line is at most `CONTROL_MAX_LINE = 33619968` bytes (the 33,554,432 bytes of a C2 payload and 64 KiB more).",
    "The daemon measures each line before it sends it. When a line is longer than `CONTROL_MAX_LINE`, the daemon does not send it, and it answers its own caller with a 413. So the service never has to close the control connection for a line's size. A side that still reads a longer line closes the connection.",
    "The daemon sends the requests. The service sends the answers and the events. The service sends no request.",
    "No side logs page content, a cookie, a URL path, a payload, a token, a token's fingerprint, a username, a password, a passphrase, a wrapped key, a sealed record, a pane's seal or a form value in any log line. A line that a side refuses for its size or its shape is never logged.",
  ]);
  // The stored sign-ins' log rule (board ab-v16.97.1): the old sentence is gone.
  assert.ok(!says(C12, "No side logs page content, a cookie, a URL path or a payload in any log line."), "the door's log rule names the stored sign-ins' values");
  // review-112: the log rules name the wrapped key (the `wrapped` part of key.json).
  assert.ok(!says(C12, "a passphrase, a sealed record, a pane's seal or a form value in any log line"), "the door's log rule names the wrapped key");
  assert.ok(!says(C12, "a payload, a token or a token's fingerprint in any log line"), "the door's log rule names the token and the stored sign-ins' values together (the merge of the two)");
  assert.equal(control.constants.CONTROL_MAX_LINE, 33554432 + 65536, "the C2 limit and 64 KiB");
  for (const v of [...control.requests, ...control.badRequests]) {
    const line = JSON.stringify(v.req);
    assert.ok(!/\\u[0-9a-fA-F]{4}/.test(line), `${v.note}: compact UTF-8, no ASCII escape`);
    assert.ok(Buffer.byteLength(line) + 1 <= control.constants.CONTROL_MAX_LINE, v.note);
  }
});

test("C12 states who connects (R1, m1): the MainPID and its pidfd, the parent, argv[1:] and the exe from agentwatch's file, the same process, a refused peer, and the daemon's check of the service", () => {
  const who = part(C12, "Who connects: only the agentwatch daemon process itself (the daemon lead's R1).");
  sayAll(who, [
    "At each accept the service reads the peer (`SO_PEERCRED` and `SO_PEERPIDFD` on Linux) and admits it only when all of these hold:",
    "1. The service gets the MainPID of agentwatch's unit from the user's systemd at this accept, and it holds a pidfd of the MainPID itself. A daemon restart changes the MainPID.",
    "2. The peer is the MainPID itself, or a direct child of it: the peer's parent pid is the MainPID, and the parent's start time (field 22 of `/proc/<ppid>/stat`) equals the MainPID's start time, read in the same check.",
    "(If agentwatch's unit makes the daemon itself its MainPID, the child case goes, and this file changes first.)",
    "3. The peer is the daemon's command. The service reads the expected command from a file that agentwatch's daemon writes at its start, before it connects, so an agentwatch update needs no restart of the service.",
    "It compares the peer's command line (`/proc/<pid>/cmdline`) from argv[1] on: argv[0] is the interpreter's path in uv's cache, which changes with the script's dependencies (agentwatch runs a uv script).",
    "It also checks the peer's executable (`/proc/<pid>/exe`) against the interpreter that the file names.",
    "4. The peer is the same process during the whole check: the service holds its pidfd, and the peer's start time is the same before and after the reads, and not earlier than its parent's (start times count in clock ticks, so a child can start in its parent's tick). Its parent pid is the same before and after the reads. After the checks the service reads the MainPID again, and it must be the same.",
    "The service checks at most 4 connections at a time. A connection over that limit gets the refused line with its reason (`The control door checks 4 other connections now, so it refuses this one: connect again.`), and the service closes it.",
    "A process of agentwatch's cgroup is not enough. A child that the daemon forks and that connects itself has the daemon, not the MainPID, as its parent, and it is refused. The daemon never passes its connection to another process.",
    "The service's own pid never passes. No agent-browser CLI command is a control client.",
    "A peer that fails a rule of 1 to 4 gets one line `{\"t\":\"refused\",\"reason\":\"<text>\"}` that names the rule, and the service closes the connection and logs the reason.",
    "When the check cannot run, the door refuses (the daemon lead's m1). If the systemd query fails, or the daemon runs with no systemd user unit, the service sends the same line with the reason, closes the connection, and logs the reason.",
    "The daemon shows that line in `agentwatch health`. The service never admits by a weaker rule.",
    "The daemon checks the service too. Before it sends its hello, the daemon admits the peer of `control.sock` only when that peer is the MainPID of `agent-browser.service`, by a pidfd and its start time.",
    "Else it closes the connection and sends nothing: a process of the same user that replaced `control.sock` would otherwise get sign-in payloads and list acts.",
    // Board ab-v16.94.6: the Mac's admission is built (not run on a Mac yet).
    // Board ab-v16.52: the peer by LOCAL_PEERTOKEN (before: LOCAL_PEERPID).
    "On the Mac (board ab-v16.94.6; built, not run on a Mac yet) the service reads the peer with `LOCAL_PEERTOKEN` and `LOCAL_PEERCRED` and its start time with `proc_pidinfo` at the accept, gets the job's pid from `launchctl print gui/<uid>/<agentwatch's label>` (its top-level `pid` line) at each accept, reads the parents and the start times with `proc_pidinfo`, the command line with `sysctl` (`KERN_PROCARGS2`) and the executable with `proc_pidpath`, and applies the same rules.",
    // Board ab-v16.52: the token's pid version against the pid's p_idversion, in place of the wall-clock rule of board
    // ab-v16.94.19 (review-145 N2) and its clock-step limit (board ab-v16.94.21, review-147 note 2).
    "A peer whose `p_idversion` (`PROC_PIDUNIQIDENTIFIERINFO`, read after the other reads of the accept) is not the token's pid version is a peer that the service cannot read (rule 4; board ab-v16.52): another process got the pid after the token's read.",
    "No clock takes part, so a step of the Mac's clock changes no answer (board ab-v16.52).",
    // The review's M3: exec, from the xnu source.
    "From the xnu source, not measured: an exec gives the process a new `p_idversion` and keeps its `p_uniqueid` and its start time, so a peer that execs between the token's read and the last read is a peer that the service cannot read (fail closed), and an exec never makes a parent look later than its child.",
    "A `launchctl` that fails, or a job with no `pid` line, is rule 1's failed query.",
    "The Mac has no pidfd: rule 1 reads the job's start time, and rule 4 reads the peer's start time and parent, the job's pid and the job's start time again after the checks.",
    // Board ab-v16.52: rule 4's order on the Mac is p_uniqueid, which launchd has too.
    "On the Mac rule 4 orders the peer after its parent by `p_uniqueid` (`PROC_PIDUNIQIDENTIFIERINFO`), not by the start times.",
    "The job's own parent is launchd (pid 1): the service cannot read its start time (another user's process), but it reads its `p_uniqueid`, which is 1 (measured, board ab-v16.52), so launchd is earlier than every peer.",
    "There `--daemon-unit` is agentwatch's launchd label, by default `com.agentwatch`.",
  ]);
  assert.ok(!says(who, "(its `pid` line) at each accept, reads the parent and the start time with `proc_pidinfo` and the command line with `sysctl` (`KERN_PROCARGS2`), and applies the same rules (stage 4; not run on the Mac yet)"), "board ab-v16.94.6: the old Mac sentence is gone");
  assert.ok(!says(who, "which the service's unit file names"), "the expected command comes from agentwatch's file, not from the unit file");
  for (const old of ["the moment right before the `LOCAL_PEERPID` read", "That moment and the start time are both times of the wall clock", "whose start time a process of another user cannot read: it counts as earlier than every peer"]) assert.ok(!says(who, old), `board ab-v16.52: no "${old}"`);
  for (const r of control.refused) {
    assert.deepEqual(keysOf(r.line), ["reason", "t"], r.note);
    assert.equal(r.line.t, "refused", r.note);
    assert.ok(typeof r.line.reason === "string" && r.line.reason.length > 0, r.note);
  }
  assert.ok(control.refused.some((r: any) => /rule [1-4]/.test(r.line.reason)), "a refused line that names a failed rule (D3)");
});

test("C12 states the hello (C7): its two shapes, v 1, the commit for the pin only, the side check, a new v, additive features, fake, --hello, and no request before the hellos", () => {
  sayAll(part(C12, "The hello (the daemon lead's C7)."), [
    "After the admission each side sends its hello as its first line:",
    "The service: `{\"t\":\"hello\",\"v\":1,\"side\":\"service\",\"version\":\"<agent-browser version>\",\"commit\":\"<commit or null>\",\"features\":[...]}`.",
    "The daemon: `{\"t\":\"hello\",\"v\":1,\"side\":\"daemon\",\"version\":\"<agentwatch version>\",\"features\":[...]}`.",
    "`v` is the version of this door's lines: 1. `version` is the side's package version.",
    "The service's `commit` is the 40-hex commit of agent-browser that it runs, or `null` when it cannot tell; the daemon compares it with its pin (the design, section 7.3). The `commit` is for the pin check only, never for trust.",
    "The daemon refuses a hello whose `side` is not `\"service\"`, and the service refuses a hello whose `side` is not `\"daemon\"`: each closes the connection.",
    "A side that reads a hello whose `v` is not 1 closes the connection and sends no request and no answer; the daemon shows it in `agentwatch health`. A new `v` is a new door, not an additive change.",
    "Fields and features are only added, never changed: a side ignores a field and a feature that it does not know.",
    "A request for an op that the service does not have gets `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"unsupported\"}`. So an older service and a newer daemon (or the reverse) degrade, with no lock-step bump.",
    "Feature names: `fake` (the hello of `agent-browser service --fake`, a scripted state with no Chrome, for agentwatch's hermetic tests), `mcp_token` (the service checks each MCP request's connection token against the `mcp_token` of `set_sessions`: the connection tokens, below), `remote_scopes` (stage 5: the service serves the remote MCP path for the `remote` items of `set_sessions`, and gives the key `remote` of `status`; the connection tokens, below), `sign_ins` (the stored sign-ins, from stage 1e part 1: their eight ops, their two events and the key `sign_ins` of `status`), `context_roots` (board ab-4wh.12: the service takes the field `context_roots` of `set_sessions`, the field rules below), `blanket_scope` (board ab-4wh.3: the field `blanket` of `set_sessions` and the keys of the blanket profile, below), `blanket_setup` (board ab-4wh.16: the op `blanket_setup` and the key `blanket_template` of `status`, on the Mac: the blanket profile on the Mac, below), `recording_lease` (the op `set_lease` and the key `lease` of `status`: the recording lease, below), `start_needs_sites` (a scope with no site starts no Chrome: the start needs a site, below), `start_hold` (while `control` is `false`, only the operator's acts start Chrome: the start hold, below) and `scope_uses` (the key `uses` of `status`: each scope's uses, below). A stage that adds an op or a field adds its feature name to this list first.",
    "`agent-browser service --hello` prints the service's hello as one line and exits, with no service running.",
    "The daemon sends no request before it has read the service's hello, and the service answers no request before it has read the daemon's hello.",
  ].map(fetchStartNow));
  assert.ok(!says(C12, "for agentwatch's hermetic tests). A stage that adds"), "the feature names gain sign_ins");
  const FEATURES = ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "start_needs_sites", "start_hold", "pagefetch_starts", "repo_profiles", "starts_held", "sign_ins_username", "programs"];
  const sides = new Set<string>();
  for (const { note, line, newer } of control.hellos) {
    assert.equal(line.t, "hello", note);
    assert.equal(line.v, 1, note);
    assert.ok(["service", "daemon"].includes(line.side), note);
    sides.add(line.side);
    assert.ok(typeof line.version === "string" && line.version.length > 0, note);
    assert.ok(strings(line.features), note);
    const want = line.side === "service" ? ["commit", "features", "side", "t", "v", "version"] : ["features", "side", "t", "v", "version"];
    if (newer) {
      for (const k of want) assert.ok(Object.hasOwn(line, k), `${note}: ${k}`);
      assert.ok(keysOf(line).some((k) => !want.includes(k)) && line.features.some((f: string) => !FEATURES.includes(f)), `${note}: a field and a feature that a reader ignores`);
    } else {
      assert.deepEqual(keysOf(line), want, note);
      for (const f of line.features) assert.ok(FEATURES.includes(f), `${note}: a feature of C12: ${f}`);
    }
    if (line.side === "service") assert.ok(line.commit === null || /^[0-9a-f]{40}$/.test(line.commit), `${note}: the commit`);
  }
  assert.deepEqual([...sides].sort(), ["daemon", "service"], "both sides");
  assert.ok(control.hellos.some((h: any) => h.line.features.includes("fake")), "the hello of --fake");
  assert.deepEqual(control.hellos.find((h: any) => h.line.features.includes("fake")).line.features, ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs"], "the fake's hello has the features mcp_token (the token design), remote_scopes (stage 5 T4), sign_ins (the stored sign-ins), sign_ins_agent (the agent's edits), repo_profiles, starts_held and sign_ins_username (the username fix)");
  assert.deepEqual(control.hellos.find((h: any) => h.line.side === "service" && !h.line.features.includes("fake")).line.features, [], "the service of stages 1a to 1c: no feature mcp_token before its token check");
  // A reader closes at a hello of the wrong side or another v (D2, F9).
  const closes = (reader: string, line: any) => line.v !== 1 || line.side !== (reader === "daemon" ? "service" : "daemon");
  for (const h of control.badHellos) assert.equal(closes(h.reader, h.line), h.closes, h.note);
  assert.ok(control.badHellos.some((h: any) => h.reader === "daemon" && h.line.side !== "service" && h.line.v === 1), "the daemon reads a hello that is not the service's");
  assert.ok(control.badHellos.some((h: any) => h.reader === "service" && h.line.side !== "daemon" && h.line.v === 1), "the service reads a hello that is not the daemon's");
  assert.ok(control.badHellos.some((h: any) => h.line.v !== 1), "a hello with another v");
  for (const { line } of control.hellos) assert.equal(closes(line.side === "service" ? "daemon" : "service", line), false, "a good hello does not close");
});

test("C12 states the lines, the line keys, an unknown ev, the field rules (exactly), and provenance (R7) with the order of the service's checks", () => {
  sayAll(part(C12, "The lines."), [
    "A request: `{\"t\":\"req\",\"id\":\"<id>\",\"op\":\"<op>\",\"by\":{\"kind\":\"<kind>\",\"user\":\"<user>\",\"via\":\"<via>\"},...}`, with the op's fields at the top level, as in C4. `id` is a string, unique on its connection.",
    "An answer: `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":true,\"data\":{...}}` or `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"<text>\"}`. The service answers each request once.",
    "An event: `{\"t\":\"ev\",\"ev\":\"<event>\",...}`, with the event's fields at the top level.",
    "No op field uses a line key: `t`, `v`, `id`, `op` or `by`.",
    "A line that is not a JSON object, or a request with no string `id`, closes the connection.",
    "A request with an op that the service does not have gets `unsupported` (the hello, above).",
    "A request whose `by` breaks the shape of provenance (below), or whose fields break the field rules (below), gets `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"bad request\"}`.",
    "A line is strict UTF-8, with no byte order mark and no CR: a line that is not valid UTF-8 (for example the bytes `ED A0 80` of a lone surrogate), a line that starts with a byte order mark (`EF BB BF`), and a line that holds a CR (byte `0D`, for example a line that ends in CR LF) break the compact-line rule, and each closes the connection.",
    "Bytes after the last newline are not a line: a side does not answer them. At the end of the stream it drops them and closes the connection. Many lines can come in one read: a side takes each of them, in order.",
    "A side ignores a line whose `t` it does not know: a newer side can add a kind of line. The daemon ignores an event whose `ev` it does not know, as it ignores a field that it does not know: a newer service can add an event.",
  ]);
  // The field rules: the part holds exactly the reference's bullets, so the reference takes its rules only from C12.
  assert.ok(says(RULES, "The service checks each field of a request with these rules, and with no other rule, before it checks the kind:"), "the field rules' lead sentence");
  const bullets = RULES.split("\n- ").slice(1).map((b) => flat(b).trim());
  assert.deepEqual(bullets, FIELD_RULES.map(([s]) => programsNow(travelNow(s))), "the field rules are exactly the reference's (as part 3's TRAVEL and the programs changed them)");
  assert.equal(PATTERN, endpoint.scope.pattern, "C12's scope pattern is C11's");
  // No op field is a line key (D1).
  for (const [op, o] of Object.entries(OPS)) for (const f of o.fields) assert.ok(!LINE_KEYS.includes(f), `${op}: ${f} is no line key`);
  sayAll(part(C12, "Provenance (the daemon lead's R7)."), [
    "Each request carries one shape of provenance: `\"by\":{\"kind\":\"operator\"|\"token\"|\"daemon\",\"user\":\"<user>\",\"via\":\"web\"|\"send\"|\"cli\"|\"config\"|\"daemon\"}`.",
    "`kind: operator` only when the gateway's field is present with `\"login\":\"password\"`: the gateway adds `\"operator\":{\"user\":...,\"login\":\"password\"}` to the daemon's op only after its password-login check.",
    "The daemon refuses a list change, an allow, a dismissal, an import or an operator act of the stored sign-ins without it. A caller with the API token (an agent, or `agentwatch browser ...` in a terminal) never produces it. Stage 2 tests that an `operator` key in an HTTP body never gives `kind: operator`.",
    "`kind: token` for a start, a stop or a read with the API token (for a start and a stop, today's rule), for an agent's offer of a stored sign-in (`sign_in_seal` with `\"offer\":true`; the stored sign-ins, below), and for an agent's field fix (`sign_in_fix`) and an agent's own seal of a sign-in (`sign_in_agent_seal`).",
    "`kind: daemon` for the daemon's own requests: `config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, `set_lease`, the `sign_ins_lock` of the uninstall and of the gate's off (also at a connect while the gate is off), and the daemon's own reads.",
    "`browser.control` is a key of agentwatch's config file, so it comes in `config` with `kind: daemon` and `via: config`. The daemon's other own requests have `via: daemon`.",
    "`user` is the agentwatch user: the login's user for `operator`, the token's user for `token`, and the daemon's own user for `daemon`. It matches agentwatch's user pattern, `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`; a `user` that does not match breaks the shape of provenance (so no log line gets a newline or a control character from it).",
    "`via` is where the act came from: `web` (the web viewer), `send` (the operator extension's send, C9), `cli` (the agentwatch CLI), `config` (the config file), `daemon` (the daemon itself).",
    "The service checks a request in this order: its op (`unsupported`); the shape of its `by` and its fields (`bad request`); then its kind.",
    "The service applies an operator act (`list_set`, `prompt_allow`, `prompt_dismiss`, `import`, `sign_ins_setup`, `sign_ins_unlock`, `sign_ins_rekey`, `sign_in_reseal`, `sign_in_start_again`, and `sign_in_seal` with `\"offer\":false`) only with `kind: operator`; any other kind gets `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"not the operator\"}`.",
    "It applies `start` and `stop` only with `kind: operator` or `kind: token`, `sign_ins_lock` only with `kind: operator` or `kind: daemon`, `sign_in_seal` with `\"offer\":true`, `sign_in_fix` and `sign_in_agent_seal` only with `kind: token`, and the daemon's own requests (`config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, `set_lease`) only with `kind: daemon`; another kind gets `bad request`. The reads (`status`, `lists_get`, `prompts_get`, `endpoint`, `sender`) take any kind.",
    "The service does not check `via`: it logs it.",
    "The service takes provenance only from the control door, never from a client request (C11), and it logs each act with its provenance.",
  ]);
  // The old sentences of provenance are gone (board ab-v16.97.1).
  for (const s of [
    "The daemon refuses a list change, an allow, a dismissal or an import without it.",
    "The service applies an operator act (`list_set`, `prompt_allow`, `prompt_dismiss`, `import`) only with `kind: operator`",
    "and the daemon's own requests (`config`, `set_sessions`, `session_ended`, `launch_check`) only with `kind: daemon`",
  ]) assert.ok(!says(C12, s), `C12 no longer says: ${s}`);
});

test("C12's table of requests names exactly the ops of the reference, with their fields, and states each row", () => {
  const rows = table(C12, "| Op | Fields | What the service does, and its answer's `data` |");
  assert.deepEqual([...rows.keys()].sort(), [...Object.keys(OPS), ...Object.keys(TRAVEL_OPS), ...Object.keys(VIEW_OPS)].sort(), "the ops, with the travel's and the view's");
  for (const [op, cells] of rows) {
    const named = spans(cells[0]).filter((s) => /^[a-z_]+$/.test(s));
    const o = OPS[op] ?? TRAVEL_OPS[op] ?? VIEW_OPS[op];
    for (const f of o.fields) assert.ok(named.includes(f), `${op}: the field ${f}`);
    if (o.fields.length === 0) assert.equal(cells[0], "none", `${op}: no field`);
  }
  assert.deepEqual(spans(rows.get("list_set")![0]), ["list", "add", "remove"], "list_set: add and remove, no whole list");
  assert.equal(rows.get("set_sessions")![0], programsNow("`sessions` (`[{\"scope\",\"repo\",\"roots\":[{\"pid\",\"start\"}],\"cgroup\",\"lifetime_id\",\"mcp_token\",\"addresses\"}]`, with `addresses` optional: the mark), `remote` (`[{\"scope\",\"box\",\"list\",\"mcp_token\"}]`, the sessions of other boxes; non-empty only to a service whose hello lists `remote_scopes`), `box` (`{\"hosts\",\"cookie_names\"}`), `context_roots` (optional: `[{\"pid\",\"start\"}]`, the roots of local sessions that no item names; only to a service whose hello lists `context_roots`)"), "the shape of sessions (with each session's lifetime id: D11, and its mcp_token: the token design), remote and box");
  sayAll(C12, [
    "Applies agentwatch's `browser.*` config keys, as data. The daemon sends it at each connect and at each change. `chrome_bin` keeps the way back to Chromium with `--load-extension`; `control: false` makes the endpoint and the MCP path answer their 503 and closes the endpoint's open connections (C11, from stage 3), and holds every start but the operator's (the start hold, below); `enabled: false` stops the browser; `idle_stop_minutes` is the grace time of the stop by use (below).",
    "A complete snapshot. The service builds the scopes, the list of each scope (by repo), the `set_scopes` object (C4) and the model's roots. No scope object goes out before the first complete snapshot (the daemon lead's C4). The roots of `context_roots` become roots of the relay's gate that admit no connection (the field rules; C11, the service's sessions).",
    "Ends the scope: closes its tabs (`end_scope`, the receiver's sweep), drops its roots from the model's line (the relay's gate and the MCP path's walk keep them as roots that admit no connection until the next `set_sessions`: C11, the service's sessions), closes its MCP connections, ends its MCP sessions and, after its answer, once the scope's MCP workers have stopped, removes its MCP folder with its files (C11), removes its list copy, and records the ended scope.",
    "Today's `launch_refusal`.",
    "`data`: `{\"refusal\":\"<text>\"}` while an ended scope of that name is held in memory only, else `{\"refusal\":null}`. The daemon asks before each launch. If the service does not answer in 2 s, the daemon refuses only a name that ended since its own start, with a text that says to try again.",
    "Adds the entries of `add` to one list and removes those of `remove`, as the gateway's list route does today: it never replaces the whole list, so an allow between the daemon's read and its `list_set` stays.",
    "Checks each entry of `add` with the rule of a list entry (a host name by the host rules, or an IP address by the address rule: the address entries, in the part of stage 1c, below), writes the list file, and the next `set_scopes` carries its hosts.",
    "`data`: `{\"allow\":[\"<host>\"],\"addresses\":[\"<address>\"],\"refused\":[{\"entry\":\"<entry>\",\"reason\":\"<text>\"}]}`, with the list's hosts and addresses after the change (`addresses` is `[]` for a list with none).",
    "Adds the prompt's host to the prompt's list, as a `list_set` with that one host, and answers as `list_set` does.",
    "`host` and `list` are what the operator saw: when they are not the prompt's host and list now, or the service does not know the prompt, the answer is the error `this prompt is gone`.",
    "Dismisses the prompt. The service owns the prompts and their dismissals. A prompt that the service does not know gets the error `this prompt is gone`.",
    "Checks the payload (C2), drops the box's own sign-in cookies (the hosts and names of `set_sessions`), sends `import` to the receiver (C4), and answers the counts of C4's `import`. Nothing is written to disk.",
    "Starts or stops Chrome and Xvfb, for the daemon's own needs (the switch-off, the uninstall, `stop --all`), for tests, for the operator's Start in the web viewer (`kind: operator`) and for an agent's start (`kind: token`: the CLI's `agentwatch browser start` and its start at a use, `POST /api/browser/start`). The operator answered Q5 on board item ab-1n8: start and stop are automatic, by use (the start and the stop by use, below; board ab-v16.94.11): an agent's `start` is a start at a use. On the Mac a `start` of `kind: token` asks for no window, and one of `kind: operator` opens the window, also on a running Chrome with none (the Mac, below).",
    "the state (`off`, `starting`, `ready` or `failed closed`), with an agent's text and an operator's text for each state (I2: no agent's text names a stop or a start)",
    "Chrome's kind, version, pid and update state, and the extension's version; the endpoint's state (the peer check's form, or why it cannot run); the MCP's state; the sessions and lists that the service has; the last stop with its reason and time; the open prompts; the update state; the grace time of the stop by use; with the feature `sign_ins`, the stored sign-ins' state.",
    // The eight ops of the stored sign-ins (board ab-v16.97.1; the sign-in design, section 6.2; review-112 B4).
    "| `sign_ins_setup` (operator) | `sealed` | Sets up the store with the passphrase of the pane's seal: makes the store key, wraps its private half, and opens the store (the stored sign-ins, below). `data`: `{\"key\":{...}}`, the content of `key.json`, which the daemon writes. |",
    "| `sign_ins_unlock` (operator) | `sealed` | Opens the store: unwraps the wrapped key of the last `sign_ins` with the passphrase of the pane's seal. `data`: `{}`. |",
    "| `sign_ins_lock` (`kind: operator`, or `kind: daemon` for the uninstall and when the operator turns agentwatch's gate `browser.sign_ins` off (also at a connect while the gate is off)) | none | Locks the store: the service drops the open private half. `data`: `{}`. |",
    "| `sign_ins_rekey` (operator) | `sealed` | Checks the old passphrase of the pane's seal against the wrapped key of the last `sign_ins`, and wraps the open private half again with the new one. `data`: `{\"key\":{...}}`, the new content of `key.json`. |",
    "| `sign_in_seal` (operator; `kind: token` for an offer) | `record`, `offer`, `sealed` | Seals the username and the password of the pane's seal (or of the offer command's seal) to the store's public half, with the plain fields as the seal's additional data. `data`: `{\"record\":{...},\"sealed\":{...}}`: the ten plain fields as the service sealed them, and the sealed part, which the daemon writes as one record file. |",
    "| `sign_in_reseal` (operator) | `record` | Opens the record of `record.id` in the last `sign_ins` and seals its values again with the fields of `record`. `data`: as for `sign_in_seal`. |",
    "| `sign_in_start_again` (operator) | `credential` | The operator's \"Start again\": clears the stop of the credential and its count of failed results in a row (the stored sign-ins, below). `data`: `{}`. |",
    "| `sign_ins` | `key`, `records` | A complete snapshot of the store's files, as `set_sessions` is of the sessions: the content of `key.json` (`null` while the store is not set up) and each record file. The service replaces its last snapshot. `data`: `{\"records\":<count>}`. |",
    "| `lists_get`, `prompts_get` | none | The lists and the old single list (read only); the open prompts, each with its recipients. |",
    "The endpoint's URL for the scope (for `agentwatch browser endpoint` and `env`). A scope that the service does not have (no session of the last `set_sessions` has it, or it ended) gets the error `no such session`, not a URL.",
    "The sender's ID, its version and its package (C1, C9).",
    "Stage 1a (board ab-v16.94.2) fixes the keys of the `data` of `status`, `lists_get`, `prompts_get`, `endpoint` and `sender` in the part \"The data of the reads\", below, with the daemon lead's review. They include:",
    "It keeps each session's `lifetime_id` (agentwatch's id of that run of the session) for the recipients of a prompt.",
    "It keeps each session's `mcp_token` (the fingerprint of the session's connection token, or `null`) in memory only, for the token check of the MCP path (C11). The service drops a session's fingerprint with the session, and closes the MCP connections of a session that the snapshot drops or whose `mcp_token` changed.",
    "the agent's text and the operator's text of a state as two separate keys, because the gateway gives the operator's text only to a password login;",
    "each prompt's recipients, the session name and the lifetime id of each session that the block stopped, because the daemon sends them the allow notice (today's gateway does, at an allow);",
    "the MCP's state, for `agentwatch health`.",
    "The design's table names the prompt's field `id`; here it is `prompt`, because `id` is the request's id.",
    "The design's table names a field `providers` for `list_set` too. No list has providers: the operator chose the allow prompt, not a list of sign-in providers (board item ab-pbk). So `list_set` has no such field, and a later rule can add it as an additive field.",
    "The design's `list_set` names the whole list (`allow`); here it adds and removes (the daemon lead's change of 2026-11-10).",
  ]);
  for (const e of [...ERRORS, ...STORE_ERRORS, ...AGENT_ERRORS, ...USERNAME_ERRORS, RECORD_ERROR, UNPROTECTED_ERROR]) assert.ok(C12.includes("`" + e + "`") || C12.includes(`"error":"${e}"`), `C12 names the error ${e}`);
  // The username fix (C12, the feature sign_ins_username): its three rows.
  sayAll(C12, [
    "| `sign_in_username_fix` (`kind: token`; the feature `sign_ins_username`) | `credential`, `scope`, `sealed` | An agent proposes a new username for the approved record of `credential` in the last `sign_ins`: opens the agent's command's seal of the new username, checks it and the record, and seals the new username with the store key as a username fix, which waits for the operator's approval (the username fix, in the stored sign-ins, below). It changes no record: only the operator's `sign_in_username_approve` writes the new username. `scope` is the calling session's scope, which the daemon fills. `data`: `{\"fix\":{...}}`, the username fix, which the daemon keeps for the operator. |",
    "| `sign_in_username_show` (operator; the feature `sign_ins_username`) | `fix`, `viewer` | Opens the username fix and seals its new username to `viewer`, the one-time public key of the operator's card in the Browser pane, so that only that card can show it (the username fix, below). It writes nothing. `data`: `{\"shown\":{\"text\",\"sender\",\"rid\",\"at\"}}`. |",
    "| `sign_in_username_approve` (operator; the feature `sign_ins_username`) | `fix` | The operator's one click: opens the username fix and the record of its `credential`, and seals the record again with the new username, the record's own password and the record's own plain fields (the username fix, below). `data`: as for `sign_in_seal`. |",
  ]);
  // The agent's edits (C12, the feature sign_ins_agent): their two rows.
  sayAll(C12, [
    "| `sign_in_fix` (`kind: token`; the feature `sign_ins_agent`) | `record`, `scope` | An agent's field fix: opens the approved record of `record.id` in the last `sign_ins` and seals its own values again with the fields of `record`, by the rules of the field fix (the stored sign-ins, below). The username and the password never change. `scope` is the calling session's scope, which the daemon fills. `data`: as for `sign_in_seal`. |",
    "| `sign_in_agent_seal` (`kind: token`; the feature `sign_ins_agent`) | `record`, `scope`, `sealed` | An agent stores a sign-in: seals the username and the password of the agent's command's seal as an approved record that the agent stored, or as new values of an agent's record of the calling session's repo (the stored sign-ins, below). `scope` is the calling session's scope, which the daemon fills. `data`: as for `sign_in_seal`. |",
  ]);
});

// Board ab-v16.94.25: on the Mac (APFS ignores case) two scopes whose names differ only in case would share one folder.
const CASE_CLASH = [
  "On the Mac the service gives no scope to a name of the snapshot that differs from another of its names only in case (board ab-v16.94.25): APFS ignores case, so the two scopes would share their folders (`<state>/mcp/<scope>/`, `<state>/scope-files/<scope>/` and `<state>/session-lists/<scope>/`).",
  // review-159 N1: the ASCII pattern holds for the names of sessions. Board ab-v16.94.7.9 (note 11 of the review of #196;
  // before: "...; a `remote` item gets no MCP session before stage 5's remote token, so it makes no folder."): from stage 5
  // a remote scope has an MCP folder, and its scope is ASCII too.
  "The names of `sessions` and the scopes of `remote` items follow the scope patterns, which are ASCII, so no two of them differ only in Unicode normalization. From stage 5 a remote scope's MCP sessions have the folder `<state>/mcp-remote/<box>/<session>/`, which the remote scope's end removes (C11, the scope's folder).",
  // review-159 N2 (before: ... (a scope of the last `set_sessions`, not ended since) ...)
  "Of such names the one that the service already has (the scope of a session of the last `set_sessions` that has not ended since, or of a `remote` item of it) stays, and each other name is dropped; when the service has none of them, each of them is dropped.",
  "The service keeps no session and no `remote` item of a dropped name, as if the snapshot did not name it: the name has no browser, no MCP session, no MCP folder, no list and no endpoint (`no such session`), and the status's `sessions` does not list it.",
  // Board ab-4wh.12: the dropped session's roots stay in the relay's gate, as roots that admit nothing.
  "The service itself adds the roots of each dropped session to the roots of `context_roots`, so they admit no connection (board ab-4wh.12): the daemon cannot tell which name the service drops.",
  // review-159 N2 (before: ... for each dropped name; the rest of the snapshot is in force. ...)
  "The service writes a log line and a sentence of the status's `operator_text` for each dropped name; the sentence stays until the next `set_sessions` that does not drop the name, or until the name's `session_ended`.",
  "The rest of the snapshot is in force. On Linux each name stays.",
];
test("board ab-v16.94.25: C12 says that on the Mac set_sessions gives no scope to a name that differs from another only in case, and the service does so: the scope that it has stays, a new pair goes whole, the parts get the snapshot without them; on Linux each stays", async () => {
  const row = table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions");
  assert.ok(row, "the row of set_sessions");
  for (const s of CASE_CLASH) assert.ok(says(row![1], s), `the row of set_sessions says: ${s}`);
  const { Stage1a } = await import("../src/service/service.ts");
  const make = (foldCase: boolean) => {
    const got: any[] = [], logs: string[] = [];
    // features: the hello's remote_scopes, so status gives remote (C12's feature rule; stage 5 T4).
    const part = { ops: {}, setSessions: (req: any) => got.push(req), features: () => ["remote_scopes"] };
    const svc = new Stage1a({ agentDoor: { url: (s: string) => `url:${s}`, state: () => ({ form: "pidfd" as const }) }, parts: [part], foldCase, log: (l: string) => logs.push(l) });
    let id = 0;
    const set = (scopes: string[], remote: string[] = []) => svc.handle({ t: "req", id: ++id, op: "set_sessions", by: { kind: "daemon", user: "u", via: "daemon" },
      sessions: scopes.map((scope, i) => ({ scope, repo: null, roots: [{ pid: 100 + i, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null })),
      remote: remote.map((scope, i) => ({ scope, box: scope.split("/")[0], list: "grant-b", mcp_token: String(i + 1).padStart(64, "0") })), box: { hosts: [], cookie_names: [] } } as any);
    const scopes = () => (svc.status().sessions as any[]).map((s) => s.scope);
    const last = () => got[got.length - 1];
    return { svc, set, scopes, last, logs };
  };
  const mac = make(true);
  assert.deepEqual(mac.set(["s1"]), { data: {} });
  assert.deepEqual(mac.set(["s1", "S1", "b2"]), { data: {} }, "the answer is {}");
  assert.deepEqual(mac.scopes(), ["s1", "b2"], "the scope that the service has stays: S1 is dropped");
  assert.deepEqual(mac.last().sessions.map((s: any) => s.scope), ["s1", "b2"], "the parts get the snapshot without S1");
  assert.deepEqual(mac.svc.handle({ t: "req", id: 90, op: "endpoint", scope: "S1", by: { kind: "daemon", user: "u", via: "daemon" } } as any), { error: "no such session" });
  assert.deepEqual(mac.svc.handle({ t: "req", id: 91, op: "endpoint", scope: "s1", by: { kind: "daemon", user: "u", via: "daemon" } } as any), { data: { url: "url:s1" } });
  assert.equal(mac.svc.liveScope("S1"), false);
  assert.deepEqual([...mac.svc.roots().keys()], ["s1", "b2"], "no roots of S1");
  assert.equal(mac.logs.length, 1);
  assert.match(mac.logs[0], /scope S1 .*s1.* only in case/, "a log line names the dropped scope and the other");
  const note = mac.svc.status().operator_text as string;
  assert.match(note, /The scope S1 has no agent browser: on this Mac its name and s1 differ only in case/, "the operator's text says it");
  assert.doesNotMatch(mac.svc.status().agent_text as string, /S1/, "the agent's text names no scope");
  // A new pair, with no name that the service has: each goes; a remote item goes the same way.
  mac.set(["s1", "a.b", "A.B", "x"], ["b/X", "b/x"]);
  assert.deepEqual(mac.scopes(), ["s1", "x"], "a.b and A.B go, and the remote b/X and b/x go the same way");
  assert.deepEqual(mac.last().remote, [], "no remote item of a dropped name");
  assert.equal(mac.logs.length, 5, "a log line for each dropped name");
  // The next snapshot without the clash gives the scope back, and the note goes.
  mac.set(["S1"]);
  assert.deepEqual(mac.scopes(), ["S1"]);
  assert.doesNotMatch(mac.svc.status().operator_text as string, /differ only in case/);
  // On Linux each name stays: no log line, no note.
  const linux = make(false);
  linux.set(["s1", "S1"], ["b/s2"]);
  assert.deepEqual(linux.scopes(), ["s1", "S1"]);
  assert.deepEqual(linux.last().remote.map((x: any) => x.scope), ["b/s2"]);
  assert.equal(linux.logs.length, 0);
  assert.doesNotMatch(linux.svc.status().operator_text as string, /differ only in case/);
});

// Review-159 B1: on the Mac the end of a dropped name must not reach the live scope's folders (the parts remove by name).
const SHADOW_END = [
  "On the Mac a `session_ended` of a name that the service does not have, whose lower-case form is that of a name that it has (the scope of a session or of a `remote` item), goes to no part (board ab-v16.94.25, review-159 B1): on APFS the folders of that name are the live scope's, so the service removes no folder, closes no tab and ends no MCP session for it.",
  // board ab-v16.94.26, review-159b N1 (before: It records the ended name in memory and writes a log line. ...)
  "It records the ended name in memory and in the file of ended scopes (C4 rule 2; board ab-v16.94.26), and writes a log line. On Linux each `session_ended` goes to the parts.",
];
test("review-159 B1 (board ab-v16.94.25): C12 says that on the Mac the session_ended of a name whose lower-case form is a live name's goes to no part, and the service does so: with s1 live and S1 dropped, S1's end leaves s1's three folders, its worker and its MCP session; s1's own end goes to the parts; on Linux each end goes; review-159b N1 (board ab-v16.94.26): the file of ended scopes records such a name, also s1 when the set_sessions with only S1 comes before s1's session_ended", async () => {
  const row = table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("session_ended");
  assert.ok(row, "the row of session_ended");
  for (const s of SHADOW_END) assert.ok(says(row![1], s), `the row of session_ended says: ${s}`);
  const { Stage1a } = await import("../src/service/service.ts");
  const by = { kind: "daemon", user: "u", via: "daemon" };
  const make = (foldCase: boolean) => {
    // A part on a fake APFS: the parts remove a scope's three folders by name, and APFS ignores case.
    const folders = new Set(["mcp/s1", "scope-files/s1", "session-lists/s1"]), workers = new Set(["s1"]), mcpSessions = new Set(["s1"]);
    const ends: string[] = [], logs: string[] = [], book: string[] = [];
    const part = { ops: {}, setSessions: () => {}, sessionEnded: (scope: string) => {
      ends.push(scope);
      book.push(scope);
      for (const f of ["mcp", "scope-files", "session-lists"]) folders.delete(`${f}/${scope.toLowerCase()}`);
      workers.delete(scope); mcpSessions.delete(scope);
    }, nameEnded: (scope: string) => { book.push(scope); } };
    const svc = new Stage1a({ agentDoor: { url: (s: string) => s, state: () => ({ form: "pidfd" as const }) }, parts: [part], foldCase, log: (l: string) => logs.push(l) });
    let id = 0;
    const set = (scopes: string[], remote: string[] = []) => svc.handle({ t: "req", id: ++id, op: "set_sessions", by,
      sessions: scopes.map((scope, i) => ({ scope, repo: null, roots: [{ pid: 100 + i, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null })),
      remote: remote.map((scope, i) => ({ scope, box: scope.split("/")[0], list: "grant-b", mcp_token: String(i + 1).padStart(64, "0") })), box: { hosts: [], cookie_names: [] } } as any);
    const end = (scope: string) => svc.handle({ t: "req", id: ++id, op: "session_ended", scope, by } as any);
    return { svc, set, end, folders, workers, mcpSessions, ends, logs, book };
  };
  const mac = make(true);
  mac.set(["s1"]);
  mac.set(["s1", "S1"]);
  assert.match(mac.svc.status().operator_text as string, /The scope S1 has no agent browser/);
  mac.logs.length = 0;
  assert.deepEqual(mac.end("S1"), { data: {} });
  assert.deepEqual(mac.ends, [], "no part gets the end of S1");
  assert.deepEqual([...mac.folders].sort(), ["mcp/s1", "scope-files/s1", "session-lists/s1"], "s1's three folders stay");
  assert.ok(mac.workers.has("s1") && mac.mcpSessions.has("s1"), "s1's worker and MCP session stay");
  assert.equal(mac.svc.liveScope("s1"), true);
  assert.ok(mac.svc.ended.has("S1"), "the end is recorded in memory");
  assert.deepEqual(mac.book, ["S1"], "and in the file of ended scopes (the part's nameEnded)");
  assert.equal(mac.logs.length, 1);
  assert.match(mac.logs[0], /session_ended: the end of the scope S1 goes to no part: .*s1/, "one log line");
  assert.doesNotMatch(mac.svc.status().operator_text as string, /The scope S1 has no agent browser/, "the sentence goes at the name's end");
  // A name with the lower-case form of a remote item's scope: its end goes to no part either.
  mac.set(["s1"], ["b/r2"]);
  mac.end("b/R2");
  assert.deepEqual(mac.ends, [], "no part gets the end of R2");
  // The live scope's own end goes to the parts, as before.
  mac.end("s1");
  assert.deepEqual(mac.ends, ["s1"]);
  assert.equal(mac.folders.size, 0, "s1's folders go at its own end");
  // A name with no live name of its lower-case form goes to the parts (no folder of a live scope is its).
  mac.end("Q1");
  assert.deepEqual(mac.ends, ["s1", "Q1"]);
  // review-159b N1: s1 live and S1 dropped; s1 ends, and the set_sessions with only S1 comes before s1's session_ended.
  const n1 = make(true);
  n1.set(["s1"]);
  n1.set(["s1", "S1"]);
  n1.set(["S1"]);
  n1.end("s1");
  assert.deepEqual(n1.ends, [], "no part gets the end of s1: on APFS its folders are S1's");
  assert.deepEqual(n1.book, ["s1"], "the file of ended scopes records s1");
  assert.deepEqual([...n1.folders].sort(), ["mcp/s1", "scope-files/s1", "session-lists/s1"], "S1's three folders stay");
  assert.equal(n1.svc.liveScope("S1"), true);
  // On Linux each end goes to the parts.
  const linux = make(false);
  linux.set(["s1", "S1"]);
  linux.end("S1");
  assert.deepEqual(linux.ends, ["S1"]);
  assert.deepEqual(linux.book, ["S1"]);
  assert.equal(linux.logs.length, 0);
});

const has0 = (f: (v: any) => boolean) => [...control.requests, ...control.badRequests].some(f);
test("each request vector fits C12, gets its answer, and each bad request vector gets the error of C12's order", () => {
  const ids = new Set<string>();
  const ops = new Set<string>();
  // The scopes of the last set_sessions that applied, less the ones that ended since (for endpoint, A1).
  let scopes = new Set<string>();
  // The store of the stored sign-ins, by the reference of C12's rules (the vectors run in their order on one connection).
  const store = newStore();
  // The cases of review-112 that need the order of the vectors: an unlock while the store is open, a reseal of a removed
  // id, and a record that broke its shape for one snapshot and still opens after (its id was not removed).
  const seen = new Set<string>();
  const broken = new Set<string>();
  // Board ab-v16.97.11: the ids of a record that a sign_ins held as only its id (agentwatch's placeholder for a record file
  // that the daemon cannot read).
  const onlyId = new Set<string>();
  for (const { note, req, res, status } of [...control.requests, ...control.badRequests]) {
    if (req.op === "sign_ins_unlock" && store.open && res.ok) seen.add("unlock while open");
    if (req.op === "sign_in_reseal" && store.removed.has(req.record?.id) && store.snap?.records.some((x: any) => x.id === req.record.id) && res.error === "the stored sign-in cannot be opened") seen.add("reseal of a removed id");
    if (req.op === "sign_in_reseal" && broken.has(req.record?.id) && res.ok) seen.add("a broken shape removes nothing");
    // review-112b: the vectors that only the order shows (Start again while locked, a record that breaks its shape, a key
    // file with no public or no wrapped half).
    if (req.op === "sign_in_start_again" && storeState(store) === "locked" && res.ok) seen.add("start again while locked");
    // R24: an offer holds no name; only an approved record does (the lead's merge commit: s53).
    if (req.op === "sign_in_reseal" && res.ok && store.snap?.records.some((x: any) => x.id !== req.record?.id && x.name === req.record?.name && x.approved !== true)) seen.add("an offer holds no name");
    if (req.op === "sign_in_reseal" && store.snap?.records.some((x: any) => x.id === req.record?.id && !Number.isSafeInteger(x.gen)) && res.error === "the stored sign-in cannot be opened") seen.add("a broken shape does not open");
    // review-118 note 9: a key whose v is not 1.
    if (req.op === "sign_ins_unlock" && isObj(store.snap?.key) && store.snap.key.v !== 1 && res.error === "the store's key file is not valid") seen.add("unlock with a key whose v is not 1");
    for (const half of ["public", "wrapped"]) if (req.op === "sign_ins_unlock" && isObj(store.snap?.key) && !Object.hasOwn(store.snap.key, half) && res.error === "the store's key file is not valid") seen.add(`unlock with a key with no ${half}`);
    if (req.op === "sign_ins" && res.ok) for (const r of req.records) if (!Number.isSafeInteger(r.gen)) broken.add(r.id);
    // Board ab-v16.97.11: agentwatch's placeholders, a record of only its id and a key of only {"v":0}.
    if (req.op === "sign_in_reseal" && onlyId.has(req.record?.id) && res.ok) seen.add("a record of only its id removes nothing");
    const v0 = isObj(store.snap?.key) && keysOf(store.snap.key).join() === "v" && store.snap.key.v === 0;
    if (v0 && req.op === "sign_ins_unlock" && res.error === "the store's key file is not valid") seen.add("unlock with the key {\"v\":0}");
    if (v0 && req.op === "sign_ins_setup" && res.error === "the store is set up already") seen.add("set-up with the key {\"v\":0}");
    if (req.op === "sign_ins" && res.ok) for (const r of req.records) if (isObj(r) && keysOf(r).join() === "id") onlyId.add(r.id);
    // Open points 8, 9 and 10 of PR #112 (board ab-v16.97.2).
    if (req.op === "sign_in_seal" && req.offer === true && store.highest.has(req.record?.id) && !store.snap?.records.some((x: any) => x.id === req.record.id) && res.error === "an offer needs a new id") seen.add("an offer with an id sealed since the last snapshot");
    if (isObj(req.sealed) && AT.test(req.sealed.at) && !realTime(req.sealed.at) && res.error === "the sealed value cannot be opened") seen.add("an at that is no real time");
    if (req.op === "sign_in_start_again" && store.removed.has(req.credential) && store.snap?.records.some((x: any) => x.id === req.credential) && res.error === "there is no stored sign-in with this id") seen.add("start again of a removed id whose file came back");
    assert.equal(req.t, "req", note);
    assert.ok(typeof req.id === "string" && !ids.has(req.id), `${note}: a unique id`);
    ids.add(req.id);
    assert.equal(res.t, "res", note);
    assert.equal(res.id, req.id, note);
    if (res.ok) {
      assert.deepEqual(keysOf(res), ["data", "id", "ok", "t"], note);
      assert.ok(isObj(res.data), `${note}: data is an object`);
    } else {
      assert.deepEqual(keysOf(res), ["error", "id", "ok", "t"], note);
      assert.ok(ERRORS.includes(res.error) || STORE_ERRORS.includes(res.error) || isRecordError(res.error), `${note}: an error of C12`);
    }
    let error = serviceError(req, { ...control.state, scopes });
    if (error === null && SIGN_IN_OPS.includes(req.op)) {
      const a = storeAnswer(req, store, control.state.sign_ins);
      if ("error" in a) error = a.error;
      else assert.deepEqual(res.data, a.data, `${note}: the data of C12's rules`);
    }
    assert.equal(error, res.ok ? null : res.error, note);
    if (res.ok && req.op === "set_sessions") scopes = new Set(req.sessions.map((x: any) => x.scope));
    if (res.ok && req.op === "session_ended") scopes.delete(req.scope);
    // A vector's status: the keys of status after its line (board ab-v16.97.11), by the reference of C12's rules.
    if (status !== undefined) {
      assert.deepEqual(keysOf(status), ["sign_ins"], `${note}: the status keys`);
      assert.deepEqual([status.sign_ins.state, status.sign_ins.records], [storeState(store), store.snap?.records.length ?? 0], `${note}: the state and the records of C12's rules`);
      if (isObj(store.snap?.key) && keysOf(store.snap.key).join() === "v" && store.snap.key.v === 0 && status.sign_ins.state === "locked") seen.add("the key {\"v\":0} is locked in status");
    }
  }
  assert.deepEqual([...seen].sort(), ["a broken shape does not open", "a broken shape removes nothing", "a record of only its id removes nothing", "an at that is no real time", "an offer holds no name", "an offer with an id sealed since the last snapshot", "reseal of a removed id", "set-up with the key {\"v\":0}", "start again of a removed id whose file came back", "start again while locked", "the key {\"v\":0} is locked in status", "unlock while open", "unlock with a key whose v is not 1", "unlock with a key with no public", "unlock with a key with no wrapped", "unlock with the key {\"v\":0}"], "the vectors of review-112, review-112b, open points 8 to 10 of PR #112, review-118 and board ab-v16.97.11 that need the order");
  // A1: endpoint for a scope that the service does not have, and for a scope that ended: no such session.
  assert.ok(has0((v) => v.req.op === "endpoint" && v.req.scope === "web-3" && v.res.error === "no such session"), "endpoint: a scope never named");
  assert.ok(has0((v) => v.req.op === "endpoint" && control.requests.some((r: any) => r.req.op === "session_ended" && r.req.scope === v.req.scope) && v.res.error === "no such session"), "endpoint: a scope that ended");
  // N8: a user that breaks the pattern is a bad request.
  assert.ok(has0((v) => typeof v.req.by?.user === "string" && !USER.test(v.req.by.user) && /\n/.test(v.req.by.user) && v.res.error === "bad request"), "a user with a newline");
  for (const { req, res } of control.requests) {
    ops.add(req.op);
    if (req.op === "list_set" || req.op === "prompt_allow") assert.ok(strings(res.data.allow) && strings(res.data.addresses) && Array.isArray(res.data.refused), `${req.id}: allow, addresses and refused`);
  }
  for (const op of ["config", "set_sessions", "session_ended", "launch_check", "list_set", "prompt_allow", "prompt_dismiss", "import", "start", "stop"]) assert.ok(ops.has(op), `a vector for ${op}`);
  const has = (f: (v: any) => boolean) => [...control.requests, ...control.badRequests].some(f);
  assert.ok(has((v) => v.req.op === "config" && v.req.by.via === "config" && v.req.control === false), "browser.control in config, via config");
  assert.ok(has((v) => v.req.op === "set_sessions" && v.req.sessions.length > 1 && v.req.remote.length === 0), "a complete snapshot, no remote scope before stage 5");
  assert.ok(has((v) => v.req.op === "import" && v.req.by.kind === "operator" && v.req.by.via === "send"), "an import from the send");
  assert.ok(has((v) => v.req.op === "start" && v.req.by.kind === "token" && v.res.ok), "a start with the token: today's rule");
  assert.ok(has((v) => v.req.op === "stop" && v.req.by.kind === "token" && v.res.ok), "a stop with the token: today's rule until ab-v16.94.11");
  for (const op of ["list_set", "prompt_allow", "import"]) assert.ok(has((v) => v.req.op === op && v.req.by?.kind !== "operator" && v.res.error === "not the operator"), `${op} by another kind`);
  for (const e of ERRORS) assert.ok(has((v) => v.res.error === e), `a vector of ${e}`);
  assert.ok(has((v) => v.req.op === "launch_check" && typeof v.res.data?.refusal === "string") && has((v) => v.req.op === "launch_check" && v.res.data?.refusal === null), "launch_check: a refusal and none");
  // D9: the host or the list that the operator saw is not the prompt's now.
  for (const f of ["host", "list"]) assert.ok(has((v) => v.req.op === "prompt_allow" && control.state.prompts.some((p: any) => p.id === v.req.prompt && p[f] !== v.req[f]) && v.res.error === "this prompt is gone"), `prompt_allow: another ${f}`);
  // F8: list_set adds and removes; the old form with the whole list is a bad request.
  assert.ok(has((v) => v.req.op === "list_set" && Object.hasOwn(v.req, "allow") && !Object.hasOwn(v.req, "add") && v.res.error === "bad request"), "list_set: the old whole-list form");
  // B3: each field rule has a bad vector.
  assert.ok(has((v) => v.req.op === "session_ended" && !scope(v.req.scope) && v.res.error === "bad request"), "a scope that breaks the pattern");
  assert.ok(has((v) => v.req.op === "set_sessions" && v.req.sessions.some((s: any) => s.roots.some((r: any) => !isRoot(r))) && v.res.error === "bad request"), "a root that breaks C11's root rule");
  assert.ok(has((v) => v.req.op === "config" && !strings(v.req.chrome_args) && v.res.error === "bad request"), "chrome_args that is not a list of strings");
  assert.ok(has((v) => v.req.op === "import" && v.req.by.kind === "token" && isObj(v.req.payload) && v.res.error === "not the operator"), "an import's payload is only checked as an object before the kind");
});

test("C12's event table names exactly the events of the reference, each event vector has their fields only, with no URL path, page or cookie, and an unknown ev is ignored", () => {
  const rows = table(C12, "| Event | Fields |");
  assert.deepEqual([...rows.keys()].sort(), [...Object.keys(EVENTS), ...Object.keys(TRAVEL_EVENTS), ...Object.keys(VIEW_EVENTS)].sort());
  for (const [ev, cells] of rows) for (const f of EVENTS[ev] ?? TRAVEL_EVENTS[ev] ?? VIEW_EVENTS[ev]) assert.ok(spans(cells[0]).includes(f), `${ev}: the field ${f}`);
  const seen = new Set<string>();
  for (const { note, ev } of control.events) {
    assert.equal(ev.t, "ev", note);
    const fields = EVENTS[ev.ev];
    assert.ok(fields, `${note}: an event of C12`);
    seen.add(ev.ev);
    assert.deepEqual(keysOf(ev), eventKeys(ev), note);
    if (ev.ev === "stopped") assert.ok(["receiver_missing", "sessions_unread", "start_failed", "stop", "idle"].includes(ev.reason), note);
    if (ev.by !== undefined) assert.ok(byFits(ev.by), `${note}: the stop's provenance`);
    if (ev.ev === "prompt") assert.ok(["open", "changed", "closed"].includes(ev.state) && strings(ev.warnings), note);
    if (ev.ev === "ready") assert.ok(isObj(ev.endpoint) && (["pidfd", "stat", "mac"].includes(ev.endpoint.form) ? keysOf(ev.endpoint).join() === "form" : ev.endpoint.form === null && typeof ev.endpoint.reason === "string"), note);
    // receiver_off (board ab-v16.119): at most 8 integers greater than 0; developer_mode with 16777216 among them, and
    // with fewer than 8 only then; chrome_pid an integer or null.
    if (ev.ev === "receiver_off") {
      assert.ok(Array.isArray(ev.reasons) && ev.reasons.length <= OFF_REASONS_MAX && ev.reasons.every((r: unknown) => Number.isSafeInteger(r) && (r as number) > 0), `${note}: reasons`);
      assert.ok(ev.reasons.includes(DEVELOPER_MODE) ? ev.reason === "developer_mode" : ev.reason === "other" || (ev.reason === "developer_mode" && ev.reasons.length === OFF_REASONS_MAX), `${note}: reason`);
      assert.ok(ev.chrome_pid === null || (Number.isSafeInteger(ev.chrome_pid) && ev.chrome_pid > 0), `${note}: chrome_pid`);
    }
    assert.ok(!/"(url|path|page|cookie|cookies)"/.test(JSON.stringify(ev)), `${note}: no URL, path, page or cookie`);
  }
  for (const { ev } of control.repoProfiles?.events ?? []) if (ev.ev === "failed_closed") seen.add(ev.ev);
  assert.deepEqual([...seen].sort(), Object.keys(EVENTS).sort(), "every event has a vector");
  for (const reason of ["receiver_missing", "sessions_unread", "start_failed", "stop", "idle"]) assert.ok(control.events.some((v: any) => v.ev.ev === "stopped" && v.ev.reason === reason), `stopped: ${reason}`);
  // receiver_off (board ab-v16.119): each reason, and chrome_pid as an integer and as null.
  for (const reason of ["developer_mode", "other"]) assert.ok(control.events.some((v: any) => v.ev.ev === "receiver_off" && v.ev.reason === reason), `receiver_off: ${reason}`);
  for (const pid of ["number", "null"]) assert.ok(control.events.some((v: any) => v.ev.ev === "receiver_off" && (pid === "null" ? v.ev.chrome_pid === null : typeof v.ev.chrome_pid === "number")), `receiver_off: chrome_pid ${pid}`);
  // F9: an event that the daemon does not know is ignored.
  assert.ok(control.newerEvents.length > 0, "a vector of an unknown ev");
  for (const v of control.newerEvents) assert.equal(!Object.hasOwn(EVENTS, v.ev.ev), v.ignored, `${v.note}: the daemon ignores an ev that it does not know`);
  sayAll(C12, [
    "`reason`: `receiver_missing`, `sessions_unread`, `start_failed`, `stop` or `idle`; for `stop`, `by` (the stop's provenance). The daemon sees each fail-closed stop (the daemon lead's C4). `idle` is a stop by use, no fault: the daemon shows it as `idle: starts at the next use`, never as a fail-closed alert.",
    "`id`, `state` (`open`, `changed` or `closed`), `host`, `scope`, `list`, `from`, `warnings`; no URL path; the per-host limit of once in 10 s stays",
    "`op`, `user`, `domain`, `counts`; never a page, a cookie or a URL path",
  ]);
});

test("C12 states what happens when the daemon drops, and the vectors' part", () => {
  sayAll(part(C12, "When the daemon drops (a daemon restart or stop)."), [
    "The service goes on. Chrome, the endpoint and the last `set_sessions` stay, and the walk refuses each root that is gone.",
    "The event stream keeps no event for a later reader.",
    "At each connect the daemon reads `status`, which gives the state, the last stop with its reason and time, the open prompts and the update state, so the daemon still sees a `stopped` event that it missed.",
    "The next complete `set_sessions` is the truth again.",
  ]);
  assert.ok(says(part(C12, "The vectors."), "`test/vectors/control.json` holds lines of each kind"), "C12 names its vectors");
});

// ---- Stage 1a (board ab-v16.94.2): the expected command, the data of the reads, the ops of stage 1a, the command, the fake ----

test("C12 names the path and the format of the daemon's expected command (rule 3's file): agentwatch writes it, the service reads it at each accept", () => {
  assert.ok(says(part(C12, "Who connects"), "The part \"The daemon's expected command\", below, names the file's path and its format."), "rule 3 points to the part");
  sayAll(part(C12, "The daemon's expected command (rule 3's file; board ab-v16.94.2)."), [
    "agentwatch's daemon writes this file at its start, before it connects. The service reads it at each accept, so a new file takes effect at the next connection, with no restart of the service.",
    "The path: `$XDG_CONFIG_HOME/agent-browser/daemon-command.json`, or `~/.config/agent-browser/daemon-command.json` when `XDG_CONFIG_HOME` is not set, on Linux and on the Mac. agentwatch's unit passes `--daemon-command <file>` and `--daemon-unit <unit>` explicitly (the command, below): a systemd user unit's environment can lack the user's `XDG_CONFIG_HOME`.",
    "The format: one JSON object in UTF-8, `{\"v\":1,\"interpreter\":\"<path>\",\"args\":[\"<argument>\",...]}`. `v` is 1.",
    "`interpreter` is the absolute, resolved path (`realpath`) of the daemon's interpreter, because `/proc/<pid>/exe` resolves links: a path through a link never matches.",
    "`args` is the daemon's command line from argv[1] on, one string for each argument, in order. The daemon takes `args` from `/proc/self/cmdline`, not from Python's `sys.argv` (which drops the interpreter's flags; `-m` changes argv[0]). The service ignores a key that it does not know.",
    "When the interpreter is replaced on disk, `/proc/<pid>/exe` ends with ` (deleted)`: the door then refuses the daemon (rule 3) until the daemon restarts and writes the file again.",
    "The service opens it once, with no link followed (`O_NOFOLLOW`), and checks the open file (`fstat`), so the file that it checks is the file that it reads.",
    "The check: the target of the peer's `/proc/<pid>/exe` equals `interpreter`, and the peer's `/proc/<pid>/cmdline` from argv[1] on equals `args`, with the same count and each argument the same.",
    "The file is a regular file, not a link, owned by the service's user, and not writable by its group or by others (agentwatch writes it with mode 0600).",
    "A file that is missing, that breaks one of these rules, or whose content breaks the format fails rule 3 at each connection: the refused line names rule 3 and the reason.",
  ]);
  // The example in the text has the format: v 1, an absolute interpreter, args a list of strings, and no box path.
  const m = /`(\{"v":1,"interpreter":"\/[^`]+\})`/.exec(part(C12, "The daemon's expected command"));
  assert.ok(m, "an example of the file");
  const ex = JSON.parse(m![1]);
  assert.deepEqual(keysOf(ex), ["args", "interpreter", "v"]);
  assert.ok(ex.interpreter.startsWith("/") && strings(ex.args) && ex.args.length > 0);
  assert.ok(!/\/home\//.test(m![1]), "no box path in the example");
});

// The keys of the data of each read, from C12's table (stage 1a): a key with an object or a list of objects in braces names
// its inner keys too.
const READS: Record<string, string[]> = {
  // remote: the key of a service whose hello lists remote_scopes (stage 5 T4), as the fake's and the vectors' status.
  // receiver_off: board ab-v16.118's field, in the row from board ab-v16.119. cookie_loss: board ab-dbm.
  // hold_off_until: the end of the hold-off after a fail-closed stop. starts_held: the key of the feature starts_held (the
  // Mac profiles design, 5.6), as the fake's status.
  // programs: the key of the feature programs, as the fake's status.
  status: ["agent_text", "chrome_kind", "chrome_pid", "chrome_version", "cookie_loss", "endpoint", "extension_version", "hold_off_until", "idle_stop_minutes", "last_stop", "lists", "max_profiles", "mcp", "operator_text", "profiles", "programs", "prompts", "receiver_off", "remote", "sessions", "sign_ins", "starts_held", "state", "update"],
  lists_get: ["lists", "old_allow"],
  prompts_get: ["prompts"],
  endpoint: ["url"],
  sender: ["id", "package", "version"],
};
/** The keys of the feature repo_profiles (C12, the repo profiles): outside the status row, as lease; the fake has them. */
const REPO_STATUS_KEYS = ["max_profiles", "profiles"];
const PROMPT_KEYS = ["from", "host", "id", "list", "recipients", "repo", "scopes", "warnings"];
/** The top-level keys of a row's shape in C12's table of the data of the reads, in the order of the text. */
const top = (shape: string) => [...shape.slice(1, -1).matchAll(/"([a-z_]+)"(:(\[\{[^\]]*\]|\{[^}]*\}))?/g)].map((x) => x[1]);
const LIST_KEYS = ["addresses", "allow", "error", "name", "repo", "sessions"];

test("C12 fixes the keys of the data of the reads (D11): the agent's text and the operator's text as two keys, each prompt's recipients with the session name and the lifetime id, and a transport-neutral MCP state", () => {
  const rows = table(C12, "| Read | Its answer's `data` |");
  assert.deepEqual([...rows.keys()].sort(), Object.keys(READS).sort(), "the five reads");
  // The top-level keys of each row's shape, in the order of the text (top).
  // `uses` is the key of the feature scope_uses only: the vectors and the fake have none. `starts_held` is the key of the
  // feature starts_held, outside the row (the data of the reads), as the keys of repo_profiles; so is `programs`.
  for (const [op, [cell]] of rows) assert.deepEqual(top(spans(cell)[0]).filter((k) => k !== "uses").sort(), READS[op].filter((k) => !REPO_STATUS_KEYS.includes(k) && k !== "starts_held" && k !== "programs"), `${op}: its keys`);
  assert.equal(spans(rows.get("prompts_get")![0])[0], "{\"prompts\":[{\"id\",\"host\",\"list\",\"repo\",\"scopes\",\"from\",\"warnings\",\"recipients\":[{\"session\",\"lifetime_id\"}]}]}");
  assert.equal(spans(rows.get("lists_get")![0])[0], "{\"lists\":[{\"name\",\"repo\",\"allow\",\"addresses\",\"sessions\",\"error\"}],\"old_allow\"}");
  assert.equal(spans(rows.get("sender")![0])[0], "{\"id\",\"version\",\"package\":{\"name\",\"sha256\",\"base64\"}}");
  sayAll(part(C12, "The data of the reads (stage 1a)."), [
    "`state` is `off`, `starting`, `ready` or `failed closed`. `agent_text` is the state's text for an agent, and `operator_text` is the state's text for the operator: two keys, so the gateway drops `operator_text` for a caller with no password login. No `agent_text` names a stop or a start (I2).",
    "`chrome_kind`, `chrome_version` and `chrome_pid` are Chrome's kind, version and pid, and `extension_version` is the agent extension's version. Each one is `null` while the service does not have that fact (no Chrome runs).",
    "`update` is Chrome's update state, as the `update` of the `chrome` event, or `null`: it is the update state of the requests' table and of a daemon's connect.",
    "`endpoint` is the endpoint's state, as in the `ready` event: `{\"form\":\"<form>\"}` or `{\"form\":null,\"reason\":\"<text>\"}`.",
    "`mcp` is the MCP's state, for `agentwatch health`: `{\"state\":\"<state>\",\"address\":<text or null>,\"sessions\":{\"<scope>\":<count>}}`. `state` is `none` while the service serves no MCP (before stage 1d, and from stage 1d while its MCP path is off), and then `address` is `null`. From stage 1d `state` is also `ready` while the service serves the MCP with its admission and its token check, and `closed` while the service closes each MCP connection with no answer (only under a test switch since board ab-v16.94.32; before it, the Mac until its peer reader was measured), each with the MCP's `address` (C11: `127.0.0.1:<port>`); and `failed` when the service could not open its MCP path, with the `address` `null`. The daemon shows `address` as it is. `sessions` counts the open MCP sessions of each scope (board ab-v16.94.24), so that agentwatch's Browser pane can say \"connected\": it holds only the scopes with at least one open MCP session, and it is `{}` when the service has none (in each `state`). An MCP session is open from the answer to its `initialize` (with its `Mcp-Session-Id`) until it ends (C11). The key is additive: a daemon that does not know it ignores it.",
    "`sessions` holds each session of the last `set_sessions`, as `{\"scope\",\"repo\",\"list\",\"mcp_token\"}`: `list` is the name of the scope's list, or `null` while the scope has no list, and `mcp_token` is `true` while the session's item has a fingerprint, else `false`: `status` never gives the fingerprint. `lists` holds the names of the lists that the service has.",
    "`remote` holds each remote item of the last `set_sessions`, as `{\"scope\",\"box\",\"list\",\"mcp_token\":true}`.",
    "`sign_ins` is the stored sign-ins' state, `{\"state\",\"records\",\"acts\",\"pane_key\",\"stopped\",\"unprotected\"}`, on the Mac with `taskport_shared_s` and `act_window` too (the stored sign-ins, below). A service whose hello has no feature `sign_ins` gives no key `sign_ins`.",
    "`last_stop` is `null`, or `{\"reason\",\"at\",\"by\"}`: the reason of the last `stopped` event, its time in UTC (ISO 8601, for example `2026-11-10T06:30:00Z`), and its `by` (`null` for a reason other than `stop`).",
    "Each prompt has its `id`, `host` and `list`, the list's `repo` (or `null`), the `scopes` that its blocks came from, its `from` host (or `null`), its `warnings`, and its `recipients`: the session name (`session`) and the lifetime id (`lifetime_id`) of each session that a block of the prompt stopped, from that session's `lifetime_id` in `set_sessions`. The daemon sends each recipient the allow notice. No log line holds a lifetime id.",
    "`lists_get`: each list with its `name`, its `repo` (or `null`), its entries (`allow`, as `list_set` names them), its address entries (`addresses`, as `list_set` names them; `[]` for a list with none), the scopes that use it (`sessions`), and its read error (`error`, `\"\"` when it has none); `old_allow` is the old single list, read only (`[]` when it cannot be read).",
    "`endpoint`: `url` is the endpoint's URL for the scope, as a client gives it to Playwright (C11).",
    "`sender`: `id` is the sender's extension ID, `version` its version, and `package` the sender package (C1): its file `name`, its `sha256` (64 hex digits) and its bytes in `base64`.",
  ]);
  // The status row of the requests' table keeps the MCP's state with no port number or URL form (the lead's transport rule).
  assert.ok(!/"port"|mcp_port|http:\/\/127/.test(part(C12, "The data of the reads")), "no MCP port or URL in the data's keys");
});

test("the read vectors (q1 to q5) have exactly the keys of C12's data, and status keeps the agent's and the operator's texts apart", () => {
  const reads = control.requests.filter((v: any) => Object.hasOwn(READS, v.req.op));
  assert.deepEqual(reads.map((v: any) => v.req.op).sort(), Object.keys(READS).sort(), "one vector for each read");
  for (const { note, req, res } of reads) {
    assert.ok(res.ok, note);
    assert.deepEqual(keysOf(res.data), READS[req.op], note);
  }
  const data = (op: string) => reads.find((v: any) => v.req.op === op).res.data;
  const status = data("status");
  assert.ok(["off", "starting", "ready", "failed closed"].includes(status.state));
  assert.ok(text1(status.agent_text) && text1(status.operator_text), "two texts");
  assert.doesNotMatch(status.agent_text, /\b(stop|start|restart)/i, "I2: the agent's text names no stop and no start");
  assert.deepEqual(status.mcp, { state: "none", address: null, sessions: {} }, "the MCP's state before stage 1d (the only vector of mcp now), with no open MCP session (board ab-v16.94.24)");
  // The stored sign-ins' state (the fake has the feature sign_ins): q1 comes before any op of the store.
  assert.deepEqual(status.sign_ins, { state: "none", records: 0, acts: 0, pane_key: control.state.sign_ins.pane_key, stopped: [], unprotected: null }, "the store's state, with no credential's name");
  assert.deepEqual(keysOf(status.endpoint), ["form"]);
  for (const s of status.sessions) assert.deepEqual(keysOf(s), ["list", "mcp_token", "repo", "scope"]);
  // mcp_token in status: true or false for each session of the snapshot, never the fingerprint (the token design).
  const items = control.requests.find((v: any) => v.req.op === "set_sessions").req.sessions;
  assert.deepEqual(status.sessions.map((s: any) => [s.scope, s.mcp_token]), items.map((s: any) => [s.scope, s.mcp_token !== null]), "status's mcp_token: whether the item has a fingerprint");
  assert.ok(status.sessions.some((s: any) => s.mcp_token === true) && status.sessions.some((s: any) => s.mcp_token === false), "both values");
  assert.ok(!/[0-9a-f]{64}/.test(JSON.stringify(status.sessions)), "no fingerprint in status");
  assert.ok(strings(status.lists));
  assert.equal(status.last_stop, null);
  for (const p of [...status.prompts, ...data("prompts_get").prompts]) {
    assert.deepEqual(keysOf(p), PROMPT_KEYS);
    assert.ok(p.recipients.length > 0, "a prompt names its recipients");
    for (const r of p.recipients) assert.deepEqual(keysOf(r), ["lifetime_id", "session"]);
  }
  assert.deepEqual(status.prompts, data("prompts_get").prompts, "status gives the open prompts as prompts_get does");
  // Each recipient is a session of the snapshot, with its lifetime id from set_sessions (D11).
  const snap = control.requests.find((v: any) => v.req.op === "set_sessions").req.sessions;
  for (const p of status.prompts) for (const r of p.recipients) assert.ok(snap.some((s: any) => s.scope === r.session && s.lifetime_id === r.lifetime_id), `${p.id}: ${r.session}`);
  for (const l of data("lists_get").lists) assert.deepEqual(keysOf(l), LIST_KEYS);
  assert.ok(Array.isArray(data("lists_get").old_allow));
  const ep = reads.find((v: any) => v.req.op === "endpoint");
  assert.equal(ep.res.data.url, `ws+unix://${control.state.agent_door}:/devtools/browser/${ep.req.scope}`);
  const sender = data("sender");
  assert.match(sender.id, /^[a-p]{32}$/);
  assert.deepEqual(keysOf(sender.package), ["base64", "name", "sha256"]);
  assert.equal(createHash("sha256").update(Buffer.from(sender.package.base64, "base64")).digest("hex"), sender.package.sha256, "the package's sha256");
  // A set_sessions whose session has no lifetime_id is a bad request (b18).
  assert.ok(control.badRequests.some((v: any) => v.req.op === "set_sessions" && v.req.sessions.some((s: any) => !Object.hasOwn(s, "lifetime_id")) && v.res.error === "bad request"), "a session with no lifetime_id");
});

test("C12 states the ops of stage 1a and the ops that stage 1c adds: unsupported only for the ops of a later stage, and no Chrome, no list and no MCP in stage 1a", () => {
  sayAll(part(C12, "The ops of stage 1a."), [
    "Stage 1a's service (board ab-v16.94.2) has the ops `config`, `set_sessions`, `session_ended`, `status` and `endpoint`.",
    "Stage 1c (board ab-v16.94.4) adds the ops `launch_check`, `list_set`, `prompt_allow`, `prompt_dismiss`, `import`, `lists_get` and `prompts_get`, with the lists, the scopes, the prompts and the sign-ins (the part \"The lists, the scopes, the prompts and the sign-ins (stage 1c)\", below). Each stage adds its ops to the service's table.",
    "The service answers each other op of the requests' table `unsupported`, as the hello says for an op that a service does not have, until a later stage adds that op: `start` and `stop` come with the Chrome unit (stage 1b part 1, board ab-v16.94.3), `sender` with the agent package (stage 1b part 2, board ab-v16.94.9), and `sign_ins_setup`, `sign_ins_unlock`, `sign_ins_lock`, `sign_ins_rekey`, `sign_in_seal`, `sign_in_reseal`, `sign_in_start_again` and `sign_ins` with the stored sign-ins (stage 1e part 1, board ab-v16.97.2).",
    "Stages 1a to 1d add no feature name: the daemon's client (stage 2) needs each of their ops, and stage 2 comes after them. Stage 1e part 1 adds the feature name `sign_ins` with its ops (the stored sign-ins, below), because stage 2's client can come before stage 1e.",
    "Stage 1a has no Chrome, no list and no MCP. `config` and `set_sessions` keep their data in memory. `session_ended` drops the scope's session and records the ended scope in memory.",
    "Its `status` gives the state `off`, `null` for each fact of Chrome and the extension, the `mcp` state `none`, no list and no prompt. Its event stream sends no event, because each event comes from Chrome or a later stage.",
    "From stage 1c, `status` gives each session with its list, the lists and the open prompts, and stage 1c's sentences in the two texts (below). The state stays `off` until stage 1b. The event stream sends stage 1c's `prompt` and `error` events.",
    "`agent-browser service --fake` (below) has every op of the requests' table.",
  ]);
  // Each op of the requests' table is in one sentence once: stage 1a's, stage 1c's, or a later stage's.
  const p = flat(part(C12, "The ops of stage 1a."));
  const cut = (a: string, b: string) => p.slice(p.indexOf(a), p.indexOf(b));
  const opsIn = (t: string) => spans(t).filter((x) => Object.hasOwn(OPS, x));
  const a = opsIn(cut("Stage 1a's service", "Stage 1c (board")), c = opsIn(cut("Stage 1c (board", "The service answers")), later = opsIn(cut("The service answers", "Stages 1a to 1d add no feature name"));
  assert.deepEqual(a, ["config", "set_sessions", "session_ended", "status", "endpoint"]);
  assert.deepEqual(c, ["launch_check", "list_set", "prompt_allow", "prompt_dismiss", "import", "lists_get", "prompts_get"]);
  assert.deepEqual(later, ["start", "stop", "sender", ...SIGN_IN_OPS]);
  assert.ok(!says(C12, "These stages add no feature name"), "stage 1e adds a feature name");
  // set_lease comes with its feature recording_lease (the recording lease), not with a stage of this part.
  // The agent's edits come with their feature sign_ins_agent (the stored sign-ins), not with a stage either.
  // The username fix comes with its feature sign_ins_username (the stored sign-ins), not with a stage either.
  assert.deepEqual([...a, ...c, ...later, "set_lease", ...AGENT_OPS, ...USERNAME_OPS].sort(), Object.keys(OPS).sort(), "every op once");
});

test("C12 states the part of stage 1c: the files, a session's repo, the object, the end of a session, the list copy, the texts, the prompts and their events, the dismissals, the import, the error event, later answers and the log", () => {
  const P = part(C12, "The lists, the scopes, the prompts and the sign-ins (stage 1c).");
  sayAll(P, [
    "The service talks to the receiver (C4) and to the model (C10) through one receiver port. In stage 1c the service has no native link: it sends no `set_scopes` and no `import`, and the model gets no allowlist line, until stage 1b part 2 (board ab-v16.94.9) puts the port on the native link.",
    "The lists are today's files in the folder of `--lists-folder`, in today's format with one more key: `<list>.json`, `{\"allow\":[<host>...],\"addresses\":[<address>...],\"repo\":\"<owner>/<repo>\"|null}`. The service writes `addresses` only when the list holds an address, so a list with no address keeps today's bytes (the address entries, below). Only the owner of the Chrome unit writes them (the design, section 13.2), so the service takes no file lock.",
    "A `repo` string that is not an `owner/repo` says that the daemon cannot read the session's repo yet: the scope gets the list `unread-repo`, which is always empty, and the service reads no file of that name.",
    "The service sends `set_scopes` with `default` `null` and `operator` `\"*\"` (C4). It keeps C4's rules 1 and 2 of the tabs of a session that ended: no object before the first complete `set_sessions`, the file of ended scopes and the restart gate. An ok in time is an ok within 10 s on the same link. Only then does the model get the allowlist line, with each session's roots. With no ok in time, the service sends its current object again every 10 s.",
    "At `session_ended` the service writes the file of ended scopes first, then sends `end_scope` to the model (not for a scope that another live session holds), then sends the object without the scope.",
    "The list copy of a scope is `<state>/session-lists/<scope>/allowlist.json`, `{\"allow\":[<host>...]}`: the hosts of the scope's list, for agent-browser's CLI.",
    "At the same times it removes each copy that it wrote whose scope the object no longer names (also a launch name that two live sessions have: the daemon sends no item for it, by the field rules) or names with no list, `unread-repo` or a list with no file, so the CLI refuses that session and never reads an old list's hosts.",
    "A session's `list` in the status is the list that the current object gives its scope, or `null` while the object gives none (a launch that the restart gate holds, an ended name). A launch name that two live sessions have has no session in the status: the daemon sends no item for it (the field rules), so neither session gets a list.",
    "`launch_check`'s refusal is today's text: \"A session named <scope> ended a moment ago, and the agent browser could not record it (<error>). Choose another name, or wait until the agent browser confirms its lists.\" The vectors' `r6` gives it with the error `the file of ended scopes cannot be written: ENOSPC`, and the fake answers so.",
    "Each entry of `refused` has the host rules' reason, for example `paste the host only` (the vectors' `r7`).",
    "`list_set` changes nothing and answers an error for the list `unread-repo` (`the list unread-repo is always empty, so it takes no entry`), for a list file that it cannot read (`the list file of <list> cannot be read, so the service does not change it`), and for a write that fails (`the list file of <list> cannot be written: <kind>`).",
    "The agent's text gets only \"The agent browser's extension has not confirmed the lists yet.\" while a receiver is there and has not confirmed the current object.",
    "A blocked report (the receiver's `blocked`, or the model's `daemon.blocked`) goes on at most once in 10 s for each host, across scopes and sources, and the service keeps at most 256 hosts for this.",
    "A `closed` event names the prompt's host, its first scope and its list, with `from` `null` and `warnings` empty.",
    "A dismissal holds 24 hours and outlives a restart of the service: `prompt-dismissals.json` keeps at most 500. When the service cannot write a dismissal, `prompt_dismiss` answers the error `the dismissal cannot be written: <kind>`, and the prompt stays open.",
    "Before the first `set_sessions`, or with no box host, it answers `the sign-in send is not valid (field box_hosts)`. It drops each cookie whose name is one of `box.cookie_names` or starts with `agentwatch` (today's rule), and each cookie that a box host would get.",
    "After an `import` whose answer holds errors, the service sends the `error` event: `op` is `import`, `user` is the act's user, `domain` is the payload's domain, and `counts` is `{\"errors\":<their number>}` (never their texts, which can name a cookie). The event goes out before the `import`'s answer line, when the receiver's answer comes.",
    "An answer can come after the answers of later requests: an `import` answers when the receiver answers, and the service answers the other requests of the connection in that time. The daemon matches each answer by its `id`. When the daemon ends its side of the connection, it still gets the answers that the service owes it; then the service ends its side.",
    "No log line holds an entry of a `list_set`, a refused entry, a lifetime id, a cookie, a storage value or a payload.",
  ]);
  for (const old of ["(also a name that two live sessions share)", "while the object gives none (a launch name that two live sessions have,"]) assert.ok(!says(C12, old), `C12: no ${old} (review-113 B1)`);
  // The texts that the part names are the code's (one text on both sides).
  const r7 = control.requests.find((v: any) => v.req.id === "r7");
  assert.deepEqual(r7.res.data.refused, [{ entry: "https://bad/x", reason: "paste the host only" }], "r7: the host rules' reason");
  assert.ok(!/\/home\//.test(P), "no box path");
});

test("C12 states the address entries of a list: the file's key, list_set's routing, the cap and the reasons, the read's texts, the name-only paths, the scopes that get addresses and each link's condition, and an older service's write; the texts and r7a and r7b are the code's", () => {
  const P = part(C12, "The lists, the scopes, the prompts and the sign-ins (stage 1c).");
  sayAll(P, [
    "A list can hold IP addresses next to its host names, in the list file's key `addresses` (the operator's decision of 2026-12-20: any address that the operator lists, with no floor, so loopback and the box's own addresses too).",
    "The rule of an address is the shared vectors' `addresses.json` (`addressOrder`, `listEntryOrder`, `canonicalNote` and `cap`), which the receiver and agentwatch share",
    "`list_set` routes each entry of `add` and of `remove` by the vectors' `listEntryOrder`: an entry that starts with `[`, holds `:` and no `://`, or whose last label is a number goes to the address rule and to `addresses`; every other entry goes to the host rules and to `allow`.",
    `A list holds at most ${MAX_ADDRESSES} addresses: each address of a change beyond them is refused with the reason \`${ADDRESS_CAP_REASON}\`, and the addresses that fit are kept.`,
    "`prompt_allow` answers as `list_set` does, so its `data` has `addresses` too.",
    `An \`addresses\` that is not a list, or a list of more than ${MAX_ADDRESSES} entries, applies as no address, the hosts still apply, and the list's \`error\` gets \`${ADDRESSES_DAMAGED_TEXT}\``,
    `\`${ADDRESS_SKIPPED_ONE_TEXT}\`, or \`${ADDRESS_SKIPPED_MANY_TEXT.replace("{count}", "<count>")}\``,
    "Every name-only path keeps the host rules alone, so it still refuses each IP address with `an IP address is not allowed` (an IPv6 address without brackets with `a port is not allowed`, as before): `prompt_allow`, `prompt_dismiss`, `import`, a blocked report (no prompt for an IP host), each agent path that names a host, `exclude` and a program's hosts.",
    "The service gives addresses only to the scope of an ordinary local session, those of its scope's list (the list of its repo, or `no-repo`), in the shared profile and in a repo profile; never to a job's scope, a program's scope, a remote scope (a travel's too), the blanket scope, the operator's marked tabs (`operator`) or a scope with no list (`unread-repo` too).",
    "On each link (the shared Chrome's, each repo profile's) the service's `set_scopes` holds C4's `addresses`, `{\"<scope>\":[<address>...]}` for those scopes, only while the hello of that link's receiver lists the feature `addresses`, and only while one of those scopes has an address.",
    "The model's allowlist line of that link holds the same key under the same condition, so the relay and the receiver never disagree: with a receiver that lacks the feature, no key goes and the relay allows no address, so the address stays blocked.",
    "The copy of a scope that gets addresses (the address entries, below) has `\"addresses\":[<address>...]` beside `allow` while its list holds one, also with no receiver of the feature `addresses`.",
    "A service of a version before the address entries reads such a list file as its hosts, and its next write of the list file drops `addresses`: the list gets narrower, never wider.",
  ]);
  const addressesV = JSON.parse(read("test/vectors/chrome-extension-f53be5b/addresses.json"));
  assert.deepEqual([addressesV.cap, addressesV.capReason], [MAX_ADDRESSES, ADDRESS_CAP_REASON], "the cap of the shared vectors");
  assert.equal(RECEIVER_ADDRESSES, "addresses", "the receiver's feature that C12 names");
  sayAll(P, [
    "A list's sites are its hosts and the addresses that the scope gets: a list that holds only addresses is no list with no site. So the start needs a site (below) and the MCP path's step 8 (C11) count the hosts and the addresses together.",
    `("The agent extension did not confirm the lists: <error>.", followed by "${SCOPES_ADDRESSES_TEXT}" when the refused object held \`addresses\`: the address entries, below)`,
  ]);
  for (const e of ADDRESSES_C12) assert.ok(says(C12, e.text) && !says(C12, `${e.old} The list files`), `the repo profiles' copy: ${e.text.slice(0, 80)}`);
  const r7a = control.requests.find((v: any) => v.req.id === "r7a"), r7b = control.requests.find((v: any) => v.req.id === "r7b");
  assert.equal(r7a.res.data.addresses.length, MAX_ADDRESSES, "r7a fills the list");
  assert.deepEqual(r7a.res.data.refused.map((x: any) => x.reason), ["write the address as four decimal numbers with no leading zero", ADDRESS_CAP_REASON], "r7a: another spelling and the cap");
  assert.deepEqual(r7b.res.data.addresses, [], "r7b empties the addresses");
  const at = (id: string) => control.requests.findIndex((v: any) => v.req.id === id);
  assert.ok(at("r7") < at("r7a") && at("r7a") < at("r7b") && at("r7b") < at("r8"), "r7a and r7b run between r7 and r8, so r8's list is r7's");
});

// The mark (agentwatch's lead confirmed it on 2026-12-20): a session that agentwatch marks gets no IP address, per scope
// in the shared profile and profile-wide in a repo profile; the moment a marked session starts is stated from the code.
test("C12 states the mark: the set_sessions row, the field rule (any value, fail closed), the marked scope's paths, per scope in the shared profile and profile-wide in a repo profile, the push at its change, the start of a marked session, and agentwatch's issue-triage sessions; the code reads the mark so", () => {
  const P = part(C12, "The lists, the scopes, the prompts and the sign-ins (stage 1c).");
  assert.ok(says(table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions")![1], "An item of `sessions` can carry `addresses`, the mark of a session that gets no IP address (the field rules; the mark, in the part of stage 1c, below)."), "the set_sessions row");
  sayAll(P, [
    "An item of `set_sessions`' `sessions` can carry `addresses`: with no key or with `true` its scope gets addresses as above, and with `false` or any other value its scope is marked (the field rules, above).",
    "A marked scope gets no address anywhere: none in `set_scopes`' `addresses`, none in the model's allowlist line, none in its list copy and none for type_secret, and its sites (the start needs a site, and the MCP path's step 8) are its hosts only.",
    "agentwatch sends `\"addresses\": false` for each issue-triage session, which works on untrusted issue text.",
    "In the shared profile the mark acts on the marked scope only: another scope of the same list keeps its addresses.",
    "In a repo profile the mark acts on the whole profile: one Chrome serves every session of the repo, so its address proxy cannot tell the marked session's connections from the others'.",
    "While a live session of the profile is marked, no scope of that profile gets addresses: the profile's `set_scopes` and its model's line hold no `addresses`, no list copy of its scopes holds one, type_secret takes none, and the profile's address proxy lists no address (C11, the address proxy's `listed`).",
    "When no live session of the profile is marked any more (its `session_ended`, a `set_sessions` that drops it, or one that drops its mark), the profile's next push gives its scopes their addresses again, and the proxy lists them again at its next connection.",
    "A `set_sessions` or a `session_ended` that changes the mark sends each object that it changes again: the shared link's object, or the object of the marked session's repo profile.",
    "From the `set_sessions` on, the profile's address proxy refuses each new `CONNECT` to the address by its address rule alone: an address of a private, loopback or link-local range, or of the box's own interfaces (a public address passes the proxy as any IP literal does, and only the receiver and the relay refuse it).",
    "The receiver applies it: its closing rule closes each tab of the profile whose host is the address (a scope's `\"*\"` covers the public host class only, and no scope has the address now), its guard sends a later navigation to the address away, its rules of the address go, and it removes the service workers, as for a list that loses an entry (C4, C5).",
    "After the receiver's ok in time the model's line holds no `addresses`, so layer 1 refuses a client's call that loads the address, and type_secret refuses a record of it.",
    "A connection that the proxy opened before the `set_sessions` stays open until one of its sides ends it: the proxy judges a connection only at its `CONNECT`.",
  ]);
  for (const [v, marked] of [[undefined, false], [true, false], [false, true], ["true", true], [1, true], [null, true], [[], true], [{}, true]] as const) {
    const item = v === undefined ? { scope: "s" } : { scope: "s", addresses: v };
    assert.equal(addressesMarked(item), marked, `the code's mark of ${JSON.stringify(v)}`);
  }
});

test("C12 states the ops of stage 1b part 2 (board ab-v16.94.9): sender and its data, extension_version, the agent package, the native link, the receiver port, the model and the watch; the values are the code's", async () => {
  const P = part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9).");
  sayAll(P, [
    "Stage 1b part 2 adds the native link, the agent package and the model to the service (the design, sections 5.1, 5.3 and 5.4), and the op `sender`: the service no longer answers it `unsupported`. Now no op of stages 1a to 1d gets `unsupported` from the service; only the ops of the stored sign-ins do, until stage 1e part 1 (the stored sign-ins, below). The stage adds no feature name, as the part of stage 1a says.",
    "`id` is the sender's ID, `bpfkgknpndlpkcffmaaelkfcbpackiip`. `version` is the version in the manifest of that commit's `operator/` folder (`0.2.5`), not the receiver's version. `package` is a zip of that folder: its `name` is `agentwatch-sender-<version>.zip`, its `sha256` is the SHA-256 of the zip's bytes, and `base64` holds the bytes.",
    "When the service cannot read the folder, `sender` answers the error `the sender package cannot be read: <kind>`. The fake gives the vectors' empty zip.",
    "`extension_version` (in `status` and in the `ready` event) is the receiver's version from the hello of the link's current connection.",
    "With no connection (before the first hello, and after the link drops until the next hello) it is the version of the agent package that the service gave this Chrome at its start (also a start with the package file of the last start, which the service uses only while its staged CRX has the pinned SHA-256), or `null` (an adopted Chrome, or a Chromium of `chrome_bin`).",
    "Before each start of Google Chrome from the tools folder, the service checks the CRX against the pinned SHA-256 and ID, copies it into `agent-crx/` in the tools folder, and writes Chrome's external extensions file next to the copy's binary (`extensions/<receiver ID>.json`).",
    "The link socket is `link.sock` in the folder of `control.sock`, with mode 0600.",
    "The link admits only a shim whose parent is the service's Chrome, by pid and start time, on the agent profile. After it writes the manifest, the service ends the old owner's host by the rule of the design's build note 7, through a pidfd.",
    "On the Mac (board ab-v16.94.6) the link reads its peer as the control door does there, and the service ends no old host: it has no pidfd.",
    "Stage 1c's `set_scopes`, `import`, allowlist line, `end_scope` and blocked reports use this link now, with the rules of stage 1c's part (below): the push, its 10 s wait, the import's waits and the `prompt` events.",
    "one request of channel `main` at a time, a bridge channel that never waits behind an import, parts of at most 700,000 bytes, the joins of result parts, `MAX_BYTES_IN_FLIGHT`, the waits and the deadline answers.",
    "`daemon.pointerAt`, `daemon.movePointer` and `daemon.blocked` are calls inside the service, with C10's checks. The X pointer is the Chrome unit's own Xvfb.",
  ]);
  // The stored sign-ins (board ab-v16.97.1): their eight ops get `unsupported` until stage 1e part 1, so the old sentence is gone.
  assert.ok(!says(C12, "Now no op of the requests' table gets `unsupported` from the service."), "the stored sign-ins' ops stay unsupported until stage 1e");
  // The values that the part names are the code's.
  const { SENDER_ID, RECEIVER_ID, CHROME_EXTENSION_COMMIT, NATIVE_HOST_NAME } = await import("../src/service/package/pins.ts");
  const { senderData } = await import("../src/service/package/sender.ts");
  const { PART_BYTES } = await import("../src/service/link/parts.ts");
  const { linkSocketFor } = await import("../src/service/main.ts");
  const real = senderData();
  assert.ok(says(P, `\`${SENDER_ID}\``) && says(P, `\`${RECEIVER_ID}\``) && says(P, `\`${CHROME_EXTENSION_COMMIT.slice(0, 7)}\``) && says(P, `\`${NATIVE_HOST_NAME}\``));
  assert.ok(says(P, `(\`${real.version}\`)`), "the sender's version");
  assert.equal(PART_BYTES, 700_000);
  assert.equal(linkSocketFor("/run/x/agent-browser/control.sock"), "/run/x/agent-browser/link.sock");
  // The vectors' sender has the real ID, version and name; only its zip is the fake's empty one.
  const q5 = control.requests.find((v: any) => v.req.op === "sender");
  assert.deepEqual([q5.res.data.id, q5.res.data.version, q5.res.data.package.name], [real.id, real.version, real.package.name]);
  assert.deepEqual(control.state.sender, q5.res.data);
});

test("C12 states the ops of stage 1b part 1 (board ab-v16.94.3): start and stop, their answers after the work, the owner rule's error, the events of the Chrome unit, the values of Chrome's facts, and the command's new flags", () => {
  sayAll(part(C12, "The ops of stage 1b part 1 (board ab-v16.94.3)."), [
    "Stage 1b part 1 adds the Chrome unit to the service (the design, sections 5.1, 5.6 and 13.2) and the ops `start` and `stop`: the service no longer answers them `unsupported`. Each other op that stage 1a answers `unsupported` stays so until its stage.",
    "`start` starts Chrome and Xvfb and answers when they run, with `data` `{}`, or with the start's error text (for example a refused switch of `chrome_args`, or that Google Chrome is being installed into the tools folder). `stop` stops them and answers when they are gone, with `data` `{}`.",
    "A `start` or a `stop` while the service does not own the Chrome unit (the design, section 13.2) gets the error `the agent-browser service does not own the agent browser now`, and the service changes nothing.",
    "A `start` and a `stop` answer when their work ends, so their answer can come after the answer of a later request and after their events: the daemon matches each answer by its `id`. A daemon that half-closes the connection after a request still gets that answer; the service closes the connection after its last answer.",
    "`ready` comes when Chrome and Xvfb run after a `start`, a restart by the service's supervisor, an adoption at the service's start, or a Chrome move. Each start of Chrome sends one `ready` with its new `chrome_pid`, and no Chrome gets a second one: a `start`, a start at a use (board ab-v16.94.11), a restart by the supervisor, the start of a wanted Chrome at the first `config` after an adoption that found no live Chrome (or at the service's start, when that `config` came before the adoption ended), a move and the way back of a failed move; the daemon follows Chrome's pid (its memory guard) from these events. A start that moves the agent extension (stage 1b part 2, the agent package) sends its one `ready` for the final Chrome only. Stage 1b part 1 has no native link and no agent package (stage 1b part 2), so `extension_version` is `null`, and with no receiver the fail-closed watch stops Chrome 60 s after the last confirm on it, with the `stopped` reason `receiver_missing`.",
    "`chrome` comes when the version or the update state of the running Chrome changes.",
    "`stopped` comes at a `stop` that stopped a running Chrome (with the stop's `by`), at a stop of the fail-closed watch (`receiver_missing` or `sessions_unread`), and once after three failed starts or early exits (an exit within 5 minutes) in a row (`start_failed`). From board ab-v16.94.11 it also comes at a stop by use (`idle`), and once for a run of failed starts at a use (`start_failed`). A `config` with `enabled: false` stops Chrome with no event, also one that came before the service's start ended (the adopted Chrome then stops).",
    "`state` is `ready` while Chrome and Xvfb run; `starting` during a start (a start at a use from its first moment), while the supervisor starts a wanted Chrome again, and while a wanted Chrome waits for the first `config`; `failed closed` after a stop of the fail-closed watch; else `off` (also after a stop by use: `last_stop` gives its reason `idle`). After a stop of the fail-closed watch, only a `start` or a use starts Chrome again: a later `config` starts nothing, and `state` stays `failed closed`.",
    "`chrome_kind` is `google-chrome` (Google Chrome stable from the tools folder, when `chrome_bin` is empty or `null`) or `chromium` (the Chromium of `chrome_bin`): the kinds of the unit record.",
    "`chrome_version` is the version of the tools folder's copy, in the form of Google's index (`a.b.c.d-r`, for example `157.0.7000.1-1`), or `null` when the service does not know it (a Chromium of `chrome_bin`). The `ready` and `chrome` events carry the same value.",
    "`update` is `null` while no Google Chrome of the tools folder runs; else `current`, `pending` (a newer copy waits for the next stop by use, and the next start runs it; the move after the idle hour, when no client holds a connection or after 24 h, stays the floor), `moving` (a move or the probation of its new copy runs), or `failed` (the last move failed, and the last good copy runs). A service from before board ab-v16.94.11 sends `waiting` in place of `pending`.",
  ]);
  // Board ab-v16.94.6: the service's job, the agent Chrome and its version on the Mac.
  sayAll(part(C12, "The command (stage 1b part 1)."), [
    "On the Mac (board ab-v16.94.6; built, not run on a Mac yet) `--service-unit` is the service's own launchd label, by default `com.agentwatch.agent-browser`: the service owns while `launchctl print gui/<uid>/<label>` gives `state = running` and the service's pid.",
    "The Chrome unit runs the operator's own `Google Chrome.app`, or the app whose binary `chrome_bin` names, a second time on the profile of the state folder, through `open -n -g`, and it finds the new Chrome's main process on that profile within 15 s.",
    "It starts no Xvfb and no X pointer, installs and updates no Chrome copy, and writes no external extensions file: the operator loads the agent package unpacked, once for each agent profile.",
    "It refuses a profile in a default user-data folder of Chrome or Chromium.",
    "The unit record names no display, and `chrome_version` is the app's version on disk at the start (`a.b.c.d`).",
    // The Mac profiles design, 5.3: one give-back watcher for every agent Chrome (MAC_PROFILES).
    profilesNow("The give-back watcher runs for as long as the agent Chrome runs."),
    // Review-145 B1: only a newer operator's Chrome and a newer version on disk; an agent ahead never starts again.
    "When the operator's running Chrome runs a newer version than the agent Chrome (the operator's relaunch after an update), and the app's version on disk is newer than the agent Chrome's too, the service starts the agent Chrome again at a moment with no agent's client, no request in flight and no send: `ready` goes out, and no `stopped`.",
    "An agent Chrome that runs ahead of the operator's Chrome (it started while the operator's Chrome waited for \"Relaunch to update\") does not start again.",
    // Review-145 B2 and review-145b N6: stop --all on the Mac.
    "`agent-browser service stop --all` reads the processes there with libSystem; when libSystem does not load, or `proc_listallpids` fails, it stops nothing and exits with an error.",
    // Board ab-v16.94.19: the folder of the agent package for the operator's "Load unpacked", and the watch's wait for it.
    "The folder that the operator loads is `agent-package/` in the state folder (board ab-v16.94.19): before each start of the agent Chrome the service checks the pinned CRX and writes its files there, the same files and bytes as the CRX, when a file of the folder differs or is missing (the first start, a new pin).",
    "Chrome loads an unpacked extension from its folder at each start, so a new pin needs no new load.",
    "A write that fails fails the start.",
    "The fail-closed watch waits up to 5 minutes, not 60 s, for the first receiver of an agent Chrome on which no receiver has linked yet; once a receiver has linked on it, the 60 s rule holds.",
    `After 15 s with no receiver the service logs what the operator does, and \`operator_text\` gets the sentence "${MAC_LOAD_SENTENCE}" while that Chrome runs, and in the state \`failed closed\` after the watch stopped it.`,
  ]);
  assert.ok(!says(C12, "when libSystem does not load, it stops nothing and exits with an error"), "review-145b N6: the old sentence is gone");
  assert.ok(!says(C12, "When the operator's running Chrome runs another version than the agent Chrome"), "review-145 B1: the old rule is gone");
  sayAll(part(C12, "The command (stage 1b part 1)."), [
    "`agent-browser service` takes two more flags: `--tools-dir <folder>` (required, with no default), the tools folder of Google Chrome (today's `~/.local/share/agentwatch-tools/`, which agentwatch's unit gives); and `--service-unit <unit>`, the service's own unit, whose state decides the owner (the design, section 13.2), by default `agent-browser.service`. The Chrome unit keeps its files in the folder of `--state-folder` (stage 1c's flag, the agent browser's state folder): the profile, `unit.json`, the X auth file, `chrome-update.json` and `watch.json`.",
    "The service owns the Chrome unit only while its own unit is `active`, `activating` or `deactivating` and the unit's MainPID is the service. When it does not own at its start, it closes its control door and exits with status 1. When it finds later that it no longer owns, it stops its owner parts and exits with status 1. Chrome and Xvfb stay, for the next owner.",
    "`agent-browser service stop --all --state-folder <folder>` stops the Chrome unit with no service running (the uninstall, and the Mac's open point 3 of the design's section 17): each Chrome on the profile and the unit's Xvfb, of this user only. It finds them also when `<folder>`, or their own arguments, name the folder through a link: it compares the real paths. It writes no file. After all its stops (the Xvfb's too) it removes the session files and the HTTP cache of the unit's profile while `<folder>/sessions-mark.json` is there as a regular file, and of each repo profile `<key>` while `<folder>/sessions-mark-<key>.json` is, by the rule of the agent profile's session files and HTTP cache (above): the same three folders, no link followed from `<folder>` down, the mark removed only when no folder fails, and nothing while a process of this user has the profile as its `--user-data-dir=`, as given or by its real path, or while the profile's `SingletonLock` names a live process of this user that is no zombie (by the rule above); a lock that cannot be read for another reason gives the `could not be removed (<code>)` line and keeps the mark. It does so only when `<folder>`, as given, is a real folder (no link) of the user that runs the command; it needs no `unit.json`. Else, with a mark there, it removes nothing, the marks stay, and it writes `service stop --all: the state folder is no real folder of this user (<why>), so no session file or HTTP cache is removed, and the marks stay`. Its other lines: `service stop --all: the session files and the HTTP cache of the unit's profile are removed after a triggered job's tab (<n> files)` (`1 file` for one), `service stop --all: the session files and the HTTP cache of the unit's profile could not be removed (<code>); the mark stays, and the service's next start tries again`, and `service stop --all: a process still runs on the unit's profile after the stop, so its session files and HTTP cache stay, and the mark too; the service's next start tries again`, with `the profile <key>` in place of `the unit's profile` for a repo profile. No line names a path or a file. A removal that fails or waits keeps exit 0.",
    // Board ab-4wh.17: the blanket Chrome's stop after a crash of the service.
    STOP_BLANKET_C12,
    "`--test` serves the real service for the live harness only: the service owns with no systemd unit, the MainPID of rule 1 is the service's parent (the harness), and it needs `--test-display`. It is refused when a folder is missing or is a default folder, and when `--test-display` names a reserved display (0, 90, 147, 190, 191 or 192: the harnesses' list). Its test-only `--test-chrome-source` names a local folder and a test key in place of Google's index. Its test-only `--test-gateway-pid <pid>` (stage 5) takes the place of `--gateway-label`, with `--gateway-command`: the carrier rule reads that pid as the gateway job's pid, the live harness's fake gateway (no unit and no job). The service refuses it outside `--test`. agentwatch never passes these flags.",
  ]);
  // The vectors use the values that this part fixes.
  assert.equal(control.state.chrome.kind, "google-chrome");
  assert.match(control.state.chrome.version, /^\d+(\.\d+){3}-\d+$/);
  for (const v of control.events.filter((e: any) => e.ev.ev === "ready")) assert.equal(v.ev.chrome_version, control.state.chrome.version);
  for (const v of control.events.filter((e: any) => e.ev.ev === "chrome")) assert.ok(["current", "pending", "moving", "failed", null].includes(v.ev.update) && v.ev.version === control.state.chrome.version);
  assert.ok(["current", "pending", "moving", "failed", null].includes(control.state.update));
});

// Board ab-4wh.17: `service stop --blanket` in C12's list of the service's commands (the command, stage 1b part 1).
test("board ab-4wh.17: C12's text of service stop --blanket is the code's: its argv, its exit codes, its lines, the profiles it stops", async () => {
  const { SERVICE_USAGE } = await import("../src/service/main.ts");
  const { STOP_BLANKET_EXIT, stopBlanketLine } = await import("../src/service/unit/stop-blanket.ts");
  const P = part(C12, "The command (stage 1b part 1).");
  assert.ok(says(P, STOP_BLANKET_C12));
  assert.ok(SERVICE_USAGE.includes("agent-browser service stop --blanket --state-folder FOLDER"));
  assert.deepEqual({ ...STOP_BLANKET_EXIT }, { done: 0, left: 1, usage: 2, folder: 3, live: 4, unknown: 5 });
  assert.ok(says(P, "Its exit codes: 0 when it stopped what it found or found nothing") && says(P, "1 when a Chrome on those profiles still runs or the folder is still there; 2 for a refused argument; 3 for a refused state folder; 4 while a service runs on the folder; 5 when it cannot tell whether one runs"));
  assert.equal(stopBlanketLine({ code: 0, stopped: [["Chrome", 4242]], deleted: true }), "Stopped the blanket Chrome: Chrome pid 4242; deleted the blanket folder\n");
  assert.ok(says(P, "`Stopped the blanket Chrome: Chrome pid <pid>; deleted the blanket folder`"));
  // The review's fix round: the fail-safe reads of /proc (I1, m1) and the stdout line (I2) are the code's.
  const code = read("src/service/unit/stop-blanket.ts") + read("src/service/unit/procs.ts");
  for (const [text, inCode] of [["`/proc` is mounted with `hidepid` other than 0", "hidepid="], ["or with `subset=pid` (it hides only the entries that are not a process's; the command refuses it too)", "subset=pid"], ["the user of a process cannot be read", "the user of pid ${pid} cannot be read"], ["fails for another reason than the process's end, for example `EACCES`", 'code !== "ENOENT" && code !== "ESRCH"'],
    // Board ab-4wh.21 (point 1): only the proc mount at /proc counts, as the text and the log line say.
    ["`/proc` is mounted with", 'split(" ")[4] !== "/proc"'],
    // Board ab-4wh.26: a process in its exit is none (PF_EXITING in its stat flags).
    ["(a process in its exit is none: on Linux its `stat` flags hold `PF_EXITING`", "const ended = (pid: number) => procs.exiting(pid) || procs.stat(pid) === null;"]] as const) {
    assert.ok(says(P, text) && code.includes(inCode), text);
  }
  assert.equal(stopBlanketLine({ code: 4, stopped: [], deleted: false }), "", "no line when nothing ended and nothing went");
  // The new text sits right after stop --all's, in the same part.
  assert.ok(P.indexOf("`agent-browser service stop --all --state-folder <folder>`") < P.indexOf("`agent-browser service stop --blanket --state-folder <folder>`"));
});

test("C12 states the command of stage 1a and the fake service (the daemon lead's C10): the flags, the fake's admission, its own rules and its events from standard input", () => {
  sayAll(part(C12, "The command (stage 1a)."), [
    "agentwatch's unit runs `agent-browser service --agent-door <address> --lists-folder <folder> --state-folder <folder> [--control-door <path>] [--daemon-unit <unit>] [--daemon-command <file>]`. Nothing starts it before stage 2, and no install step of this repository writes a unit for it.",
    "`--lists-folder` (required, from stage 1c): the folder of the lists, `CONFIG_DIR/browser/lists/` (the design, section 7.5). The old single list is `allowlist.json` in its parent folder. It has no default, so the service never reads the lists of a folder that the unit did not give.",
    "`--state-folder` (required, from stage 1c): the agent browser's state folder (the design, section 5.2). The service keeps `ended-scopes.json`, `session-lists/<scope>/allowlist.json` and `prompt-dismissals.json` in it. It has no default.",
    "`--agent-door` (required): the agent door's address, which the daemon gives (today's endpoint path during the move: the design, section 13). In stage 1a it is the path of a Unix socket, and the agent door is today's endpoint with today's peer check (C11).",
    "`--control-door`: the path of `control.sock`. The default is `control.sock` in the run folder (the door, above).",
    "`--daemon-unit`: agentwatch's unit, whose MainPID rule 1 reads. The default is `agentwatch.service`.",
    "`--daemon-command`: the file of the daemon's expected command. The default is its path above.",
    "`--hello` prints the hello and exits (the hello, above). `--fake` serves the fake (below).",
    "The service runs until `SIGTERM` or `SIGINT`, and then it removes its sockets.",
  ]);
  sayAll(part(C12, "The fake service (`--fake`; the daemon lead's C10)."), [
    "`agent-browser service --fake --control-door <path>` serves the control door for agentwatch's hermetic tests, with the scripted state of the vectors (the `state` of `test/vectors/control.json`) and no Chrome. Its code is `src/service/fake.ts`.",
    "Its hello has `\"commit\":null` and the features `fake`, `mcp_token`, `remote_scopes`, `sign_ins` and `sign_ins_agent`. It has every op of the requests' table, and it gives each request vector its answer when the vectors run in their order on one connection.",
    "It takes `mcp_token` by the field rules and keeps it for each session of the last `set_sessions`, in memory only, and its `status` gives `mcp_token` (`true` or `false`) for each session. It serves no MCP.",
    "It admits each connection that reaches its socket: the socket has mode 0600 in a folder of mode 0700, and the fake holds no list, no sign-in, no Chrome and no data of the user. It never listens in the service's run folder: the folder of the default `control.sock`, and on Linux also `/run/user/<uid>/agent-browser/` (the default when `XDG_RUNTIME_DIR` is not set). It compares the real folder of its socket (after links, before and after it makes the folder) with each of them, so it never takes the place of the service. With `--refuse`, each connection gets the refused line of rule 2 of the vectors, and the fake closes it.",
    "Its own rules where the vectors stop: it starts in the state `ready`. A `start` in the state `off` sends the vectors' first `ready` event, and a `stop` in the state `ready` sends `stopped` with the reason `stop` and the stop's `by`. An allow or a dismissal closes the prompt, with a `prompt` event in the state `closed`. `session_ended` holds the ended scope until the next `set_sessions`. `endpoint` gives the URL of the address of `--agent-door` (no agent door listens), else of the vectors' address.",
    "Each line on its standard input that is an event of the event table, with exactly its fields, goes to each connection that has sent its hello. The fake drops each other line. So a test sends the events that it needs.",
    "After its socket listens, the fake prints one line on its standard output, `{\"t\":\"listening\"}`, so that a test waits for that line.",
  ]);
  assert.ok(says(part(C12, "The vectors."), "Its `set_sessions` lines carry `mcp_token`, and its bad lines `b22` to `b32` break each rule of `mcp_token`, each with the fixed `bad request` answer. `r14` is the daemon's snapshot while two live sessions have one launch name: it has no item for that name. `r15` is its next snapshot after one of them ended, with no `session_ended`: it names the survivor with its own `lifetime_id` and `\"mcp_token\":null`. Its `contextRoots` (board ab-4wh.12) holds the lines of `context_roots`: `requests` for a service whose hello lists the feature, each with the roots of no scope that the service then holds (`held`), `withoutFeature` for a service without it, `badRequests`, and `max`, the limit of the field's items, from which a reader builds the line with one item more. Its `testTokens` are made-up test values in a token's form, with their fingerprints: the door never carries a token."));
  assert.ok(!says(C12, "Its hello has `\"commit\":null` and the feature `fake`."), "the fake's old hello sentence is gone");
  assert.ok(says(part(C12, "The vectors."), "Its `state` is the service's state for these lines and the fake's state at its start; the reads (`q1` to `q5`) give the keys of the data of the reads. Its `badLines` are lines as bytes (in hex) that close the connection: a byte order mark, a CR, and bytes that are not UTF-8."));
  // The vectors' state holds the prompts of the reference (id, host, list) and the fake's other facts.
  for (const p of control.state.prompts) assert.deepEqual(keysOf(p), PROMPT_KEYS, p.id);
  assert.equal(control.state.state, "ready", "the fake starts ready");
  assert.deepEqual(control.state.mcp, { state: "none", address: null, sessions: {} });
});

test("C12 states the recipients' lifetime ids (B4): the run that the block stopped, a new run with a new set_sessions, null passes through, and no feature name for lifetime_id", () => {
  sayAll(part(C12, "The data of the reads (stage 1a)."), [
    "A recipient's `lifetime_id` is the one of the run that the block stopped: the session's `lifetime_id` in the `set_sessions` in force when the block happened, not a later one. A new run of a session comes with a new `set_sessions` that carries its new `lifetime_id`. A session whose `lifetime_id` is `null` is still a recipient, with `\"lifetime_id\":null`.",
  ]);
  sayAll(part(C12, "The ops of stage 1a."), [
    "The field `lifetime_id` of `set_sessions` (stage 1a) comes with no feature name either, although the hello says that a stage that adds a field adds its feature name first: the daemon's client (stage 2) comes after stage 1, so no daemon talks to a service without it.",
  ]);
  // A vector of a recipient whose lifetime id is null: its session has null in set_sessions.
  const snap = control.requests.find((v: any) => v.req.op === "set_sessions").req.sessions;
  const nulls = control.state.prompts.flatMap((p: any) => p.recipients).filter((r: any) => r.lifetime_id === null);
  assert.ok(nulls.length > 0, "a recipient with a null lifetime id");
  for (const r of nulls) assert.ok(snap.some((s: any) => s.scope === r.session && s.lifetime_id === null), r.session);
  assert.ok(!/MCP port/.test(C12), "no MCP port in C12 (B3)");
});

// ---- The connection tokens (board ab-v16.94.5, build task 1 of the token design, board ab-v16.94.10): C12's part, the field and its vectors ----

const TOKEN_HEADING = "The connection tokens (from stage 1d, board ab-v16.94.5; the token design, board ab-v16.94.10).";
// The part's lead paragraph and its bullets, in order: the part holds exactly these.
const TOKEN_PART: string[] = [
  `**${TOKEN_HEADING}** The token design is \`docs/superpowers/specs/2026-11-10-mcp-connection-tokens-design.md\`, with the operator's answers of 2026-11-10. agentwatch's daemon mints a connection token for each session that it launches while the rules of the token design's section 9.1 hold (agentwatch launches the session with a lifetime id and the switch on, also when the session's repo has no list or a list with no site: board ab-v16.104, the PageFetch design, section 5.2; the service's hello has the feature \`mcp_token\`; the \`LISTEN\` line of the MCP path's TCP port has the user's uid; the client takes the entry's form). It writes the token into the session's MCP entry only after the service took the token's fingerprint (rule 6). The service never gets a token: \`set_sessions\` carries only each token's fingerprint, in the session's own item (\`mcp_token\`). C11 states the token check of the MCP path (its admission, step 7).`,
  "No new op and no provenance change: `set_sessions` stays `kind: daemon`.",
  "The daemon sends `mcp_token` in each item of `sessions`, to every service: the fingerprint of the session's token, or `null` for a session that has no token. An item with no `mcp_token` gets `bad request` (the field rules). The daemon writes no MCP entry for a service whose hello has no feature `mcp_token`, and it then sends `null` for each session.",
  "The service keeps the fingerprints of the last `set_sessions` in memory only, never on disk, and it drops a session's fingerprint with the session. Its log and its `status` name a scope and say whether the session has a token, never a fingerprint.",
  "The `bad request` answer to `set_sessions` never echoes the snapshot or any field of it: no scope, no lifetime id and no fingerprint.",
  "Before a launch with the entry, the daemon waits up to 5 s for the answer to the `set_sessions` that carries the session's fingerprint. At a failure (`bad request`, or no answer in 5 s) it writes no entry file, it launches the session without the entry, and its next snapshot carries `\"mcp_token\":null` for that session.",
  "When a `set_sessions` that drops a session or a remote fingerprint fails (`bad request`, or no answer in 5 s), the daemon sends its current snapshot again after 1 s, then with a delay that doubles up to 60 s, and at each reconnect. A `bad request` on such a snapshot is a fault: the daemon's health line is red. \"Drops\" compares with the last snapshot that the service took, so the daemon sends again until the service takes a snapshot without that session or that fingerprint. Each resend is the current snapshot, so it also carries each later change. The daemon may send every failed snapshot again in the same way, and the service takes each one as it takes any `set_sessions`.",
  "Each item of `remote` (the sessions of other boxes; non-empty only to a service whose hello lists `remote_scopes`) carries its remote session's fingerprint in the same field (stage 5: the calling box's daemon mints the remote token).",
  "The service's hello gets the feature `mcp_token` in stage 1d, with the MCP path and its token check. The hello lists it while `status`'s `mcp` state is `ready`, and only then; `agent-browser service --hello` serves no MCP, so its hello has no `mcp_token`. The service opens its MCP path before its control door, so its `mcp` state is fixed before its first hello and stays the same for the service's run: each connection of a run gets the same features, and a hello with no `mcp_token` means no MCP until the service's next start. The daemon waits for no other line. Before stage 1d the service takes the field by the field rules and gives it in `status`, and it serves no MCP.",
  // Board ab-v16.94.7.5 (stage 5 T4; Q5): the hello's remote_scopes.
  "The service's hello gets the feature `remote_scopes` in stage 5 (Q5 of the plan `docs/superpowers/plans/2026-11-16-stage-5-remote-scopes.md`), listed only while the carrier rule can run: the switch is on (`--gateway-label` and `--gateway-command`, the command of stage 5, below), the peer reader is ready, and the MCP path serves (C11, the remote MCP path). It is fixed at the service's start, as `mcp_token` is. agentwatch sends `\"remote\":[]` to a service whose hello does not list it, and the browser grant's pane says why.",
];

test("C12's part on the connection tokens holds exactly its sentences, after the part of stage 1b part 2 and before the part of stage 1c (the token design, section 13)", () => {
  const P = part(C12, TOKEN_HEADING);
  assert.ok(P, "the part");
  const items = P.trim().split("\n- ").map((x) => flat(x).trim());
  assert.deepEqual(items, TOKEN_PART.map(flat), "the part holds exactly its sentences, in order");
  assert.ok(C12.indexOf("**The ops of stage 1b part 2 (board ab-v16.94.9).**") < C12.indexOf(`**${TOKEN_HEADING}**`), "after the part of stage 1b part 2");
  assert.ok(C12.indexOf(`**${TOKEN_HEADING}**`) < C12.indexOf("**The lists, the scopes, the prompts and the sign-ins (stage 1c).**"), "before the part of stage 1c");
  // No token, no box path and no MCP port in the part (C12's own rules).
  assert.ok(!/abt1_[A-Za-z0-9_-]/.test(C12) && !/\/home\//.test(P) && !/MCP port/.test(P));
});

const sha256 = (s: string) => createHash("sha256").update(s, "ascii").digest("hex");
const setSessionsLines = () => [...control.requests, ...control.badRequests].filter((v: any) => v.req.op === "set_sessions");
const strsOf = (x: unknown): string[] => typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap(strsOf) : isObj(x) ? Object.values(x).flatMap(strsOf) : [];
/** The fields of a set_sessions line that its answer must not echo: each scope, lifetime id and mcp_token (and a remote item's box and list). */
const lineFields = (req: any) => [...(Array.isArray(req.sessions) ? req.sessions : []), ...(Array.isArray(req.remote) ? req.remote : [])]
  .flatMap((x: any) => strsOf([x.scope, x.lifetime_id, x.mcp_token, x.box, x.list])).filter((s) => s.length >= 4);
const echoes = (res: unknown, fields: string[]) => fields.filter((f) => JSON.stringify(res).includes(f));

test("the test tokens are made-up values in a token's form (abt1_ and 43 base64url characters, 32 bytes of their own ASCII label), each with its fingerprint (the lowercase hex SHA-256 of its ASCII bytes)", () => {
  assert.ok(control.testTokens.length >= 2, "two test tokens");
  for (const t of control.testTokens) {
    assert.match(t.token, /^abt1_[A-Za-z0-9_-]{43}$/, t.name);
    const raw = Buffer.from(t.token.slice(5), "base64url");
    assert.equal(raw.length, 32, `${t.name}: 32 bytes`);
    assert.equal(raw.toString("base64url"), t.token.slice(5), `${t.name}: the canonical base64url of its bytes`);
    assert.ok(/^test, not a token: [ -~]+$/.test(raw.toString("latin1")), `${t.name}: its bytes name it a test value`);
    assert.equal(t.fingerprint, sha256(t.token), `${t.name}: the fingerprint`);
  }
  assert.ok(says(control.testTokensNote, "none is a real token"), "the note names them test values");
});

test("the set_sessions vectors carry mcp_token: a good line with two fingerprints and nulls, and a bad line for each rule of mcp_token, each with the fixed bad request answer (the token design, section 13)", () => {
  const fp = (name: string) => control.testTokens.find((t: any) => t.name === name).fingerprint;
  const token = (name: string) => control.testTokens.find((t: any) => t.name === name).token;
  const good = control.requests.filter((v: any) => v.req.op === "set_sessions");
  for (const { note, req } of good) {
    for (const s of req.sessions) assert.ok(Object.hasOwn(s, "mcp_token") && fingerprintOrNull(s.mcp_token), `${note}: ${s.scope} carries its mcp_token`);
    assert.ok(snapshotFits(req), note);
  }
  const r3 = good.find((v: any) => v.req.id === "r3").req.sessions;
  assert.deepEqual(r3.filter((s: any) => s.mcp_token !== null).map((s: any) => [s.scope, s.mcp_token]), [["web-1", fp("web-1")], ["tool-4", fp("tool-4")]], "r3: two sessions with their own fingerprints");
  assert.ok(r3.some((s: any) => s.lifetime_id === null && s.mcp_token === null), "r3: a session with no lifetime id has no fingerprint");
  const bad = control.badRequests.filter((v: any) => v.req.op === "set_sessions");
  for (const v of bad) assert.deepEqual(v.res, { t: "res", id: v.req.id, ok: false, error: "bad request" }, `${v.note}: the fixed answer`);
  const items = (v: any) => [...v.req.sessions, ...v.req.remote];
  // Each rule has a bad line that breaks it.
  const by = (what: string, f: (v: any) => boolean) => assert.ok(bad.some((v: any) => f(v)), what);
  by("63 hex digits", (v) => items(v).some((x: any) => typeof x.mcp_token === "string" && /^[0-9a-f]{63}$/.test(x.mcp_token)));
  by("65 hex digits in a remote item", (v) => v.req.remote.some((x: any) => /^[0-9a-f]{65}$/.test(x.mcp_token)));
  by("uppercase hex", (v) => items(v).some((x: any) => typeof x.mcp_token === "string" && /^[0-9A-F]{64}$/.test(x.mcp_token) && /[A-F]/.test(x.mcp_token)));
  by("a token in place of its fingerprint (never on the door)", (v) => items(v).some((x: any) => x.mcp_token === token("web-1")));
  by("an item with no mcp_token", (v) => v.req.sessions.some((s: any) => !Object.hasOwn(s, "mcp_token")) && v.req.sessions.every((s: any) => !Object.hasOwn(s, "mcp_token") || fingerprintOrNull(s.mcp_token)));
  by("one fingerprint in two items", (v) => v.req.sessions.length === 2 && v.req.sessions[0].mcp_token !== null && v.req.sessions[0].mcp_token === v.req.sessions[1].mcp_token && v.req.sessions[0].scope !== v.req.sessions[1].scope);
  by("one scope in two items (each with no fingerprint)", (v) => v.req.sessions.length === 2 && v.req.sessions[0].scope === v.req.sessions[1].scope && v.req.sessions.every((s: any) => s.mcp_token === null));
  by("a fingerprint with the lifetime id null", (v) => v.req.sessions.some((s: any) => s.lifetime_id === null && FINGERPRINT.test(s.mcp_token ?? "")));
  by("one fingerprint in a session and in a remote item", (v) => v.req.sessions.some((s: any) => v.req.remote.some((x: any) => x.mcp_token === s.mcp_token && s.mcp_token !== null)));
  by("one remote scope in two remote items", (v) => v.req.remote.length === 2 && v.req.remote[0].scope === v.req.remote[1].scope && v.req.remote[0].mcp_token !== v.req.remote[1].mcp_token);
  by("a remote item with no mcp_token (review-113)", (v) => v.req.remote.length > 0 && v.req.remote.some((x: any) => !Object.hasOwn(x, "mcp_token")) && v.req.sessions.length === 0);
  // Board ab-v16.94.7.1 (stage 5 T1): each rule of a remote item has a bad line that breaks only it.
  const remoteBad = (what: string, f: (x: any) => boolean) => by(what, (v) => v.req.remote.length === 1 && f(v.req.remote[0]) && v.req.sessions.length === 0);
  remoteBad("a remote scope with no /", (x) => !x.scope.includes("/") && scope(x.scope) && FINGERPRINT.test(x.mcp_token));
  remoteBad("a remote scope with two /", (x) => x.scope.split("/").length === 3 && x.scope.startsWith(`${x.box}/`) && FINGERPRINT.test(x.mcp_token));
  remoteBad("a box part that is not box", (x) => remoteScope(x.scope) && x.scope.split("/")[0] !== x.box && FINGERPRINT.test(x.mcp_token));
  remoteBad("a list with a /", (x) => remoteScope(x.scope) && x.scope.startsWith(`${x.box}/`) && x.list.includes("/") && FINGERPRINT.test(x.mcp_token));
  remoteBad("a remote item with the mcp_token null", (x) => remoteScope(x.scope) && x.scope.startsWith(`${x.box}/`) && scope(x.list) && x.mcp_token === null);
  by("65 remote items of one box", (v) => v.req.remote.length === 65 && new Set(v.req.remote.map((x: any) => x.box)).size === 1 && v.req.remote.every((x: any) => remoteScope(x.scope) && x.scope.startsWith(`${x.box}/`) && scope(x.list) && FINGERPRINT.test(x.mcp_token)) && snapshotFits(v.req));
  // review-113 B1: the daemon sends no item for a launch name that two live sessions have (r14 and its live sessions).
  const shared = good.find((v: any) => Array.isArray(v.live));
  assert.ok(shared, "a set_sessions vector with the daemon's live sessions (r14)");
  const names = shared.live.map((s: any) => s.scope);
  assert.ok(names.some((n: string) => names.indexOf(n) !== names.lastIndexOf(n)), "two live sessions with one launch name");
  assert.deepEqual(shared.req.sessions.map((s: any) => s.scope), names.filter((n: string) => names.indexOf(n) === names.lastIndexOf(n)), "an item for each launch name of one live session only");
  for (const s of shared.req.sessions) assert.equal(s.lifetime_id, shared.live.find((x: any) => x.scope === s.scope).lifetime_id, `${s.scope}: its lifetime id`);
  assert.deepEqual(shared.res, { t: "res", id: shared.req.id, ok: true, data: {} });
  // The bad request answer echoes no field of the refused snapshot (14.1: the scan of the answer), and the scan reads its text (its twin).
  for (const v of bad) assert.deepEqual(echoes(v.res, lineFields(v.req)), [], `${v.note}: no field of the line in the answer`);
  const planted = bad.map((v: any) => ({ ...v.res, error: `bad request: ${lineFields(v.req)[0]}` }));
  for (const [i, v] of bad.entries()) assert.notDeepEqual(echoes(planted[i], lineFields(v.req)), [], `${v.note}: the scan finds a planted field (its twin)`);
  // No line of the door carries a token, except b24, which shows a token in place of its fingerprint (a bad request).
  const withToken = [...control.requests, ...control.badRequests, ...control.events].filter((v: any) => /abt1_/.test(JSON.stringify(v.req ?? v.ev)) || /abt1_/.test(JSON.stringify(v.res ?? null)));
  assert.deepEqual(withToken.map((v: any) => v.req?.id), ["b24"], "only b24 carries a token, and its answer does not");
  assert.ok(!/abt1_/.test(JSON.stringify(control.state)) && !/abt1_/.test(JSON.stringify(control.hellos)), "no token in the state or the hellos");
  assert.ok(/abt1_/.test(JSON.stringify({ ...control.events[0], ev: { ...control.events[0].ev, chrome_version: token("web-1") } })), "the token scan finds a planted token (its twin)");
  assert.ok(bad.length >= 11 && bad.every((v: any) => /^b(2[2-9]|3[0-2]|5[4-9]|60)$/.test(v.req.id) || ["b15", "b18"].includes(v.req.id)), "the bad set_sessions lines b15, b18, b22 to b32 and b54 to b60");
  assert.equal(setSessionsLines().length, good.length + bad.length);
});

// Open point 6 (the daemon lead's decision): the daemon sends session_ended for a launch name only when the last live
// session of that name ends, and its next snapshot names the survivor with the survivor's own lifetime id and token.
test("C12 states the daemon's rule for a launch name that two live sessions had (open point 6), and r15 follows it after r14", () => {
  assert.ok(says(C12, "The daemon sends `session_ended` for a launch name only when the last live session of that name ends: when one of two live sessions of a name ends, its next snapshot names the survivor with the survivor's own `lifetime_id` and an `mcp_token` that is the fingerprint of the token that the daemon minted at the survivor's own launch, or `null` when it minted none then (a session launched while the name was shared has none, so agentwatch writes no MCP entry for it: its client sends no `Authorization` header and gets the first 401 of C11's step 7, and only a request with a bearer gets the second 401)."), "C12: the daemon's rule of open point 6");
  const at = (id: string) => control.requests.findIndex((v: any) => v.req.id === id);
  const r14 = control.requests[at("r14")], r15 = control.requests[at("r15")];
  assert.ok(r15 && at("r15") > at("r14"), "r15 follows r14");
  // No session_ended for web-5 between them: a live session of that name is left.
  assert.ok(!control.requests.slice(at("r14"), at("r15")).some((v: any) => v.req.op === "session_ended" && v.req.scope === r15.ended.scope), "no session_ended for the shared name");
  const left = r14.live.filter((s: any) => !(s.scope === r15.ended.scope && s.lifetime_id === r15.ended.lifetime_id));
  assert.deepEqual(r15.live, left, "r15's live sessions: r14's, less the one that ended");
  const survivor = r15.req.sessions.find((s: any) => s.scope === r15.ended.scope);
  assert.ok(survivor, "r15 names the survivor");
  assert.equal(survivor.lifetime_id, r15.live.find((s: any) => s.scope === r15.ended.scope).lifetime_id, "the survivor's own lifetime id");
  assert.notEqual(survivor.lifetime_id, r15.ended.lifetime_id, "not the lifetime id of the session that ended");
  assert.equal(survivor.mcp_token, null, "a session launched while the name was shared has no token");
  assert.deepEqual(r15.req.sessions.map((s: any) => s.scope).sort(), r15.live.map((s: any) => s.scope).sort(), "an item for each live launch name, each once");
  assert.ok(snapshotFits(r15.req), "r15 fits the snapshot rules");
  assert.deepEqual(r15.res, { t: "res", id: "r15", ok: true, data: {} });
});

test("the line rules' vectors (badLines, B1): a byte order mark, a CR and bytes that are not UTF-8 each close the connection, by the reference of C12's line rules", () => {
  assert.ok(Array.isArray(control.badLines) && control.badLines.length >= 3);
  for (const v of control.badLines) {
    const bytes = Buffer.from(v.hex, "hex");
    assert.equal(lineCloses(bytes), v.closes, v.note);
    assert.equal(v.closes, true, v.note);
  }
  const lines = control.badLines.map((v: any) => Buffer.from(v.hex, "hex"));
  assert.ok(lines.some((b: Buffer) => b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf), "a BOM line");
  assert.ok(lines.some((b: Buffer) => b.includes(13)), "a CR LF line");
  assert.ok(lines.some((b: Buffer) => b.includes(Buffer.from([0xed, 0xa0, 0x80]))), "a lone surrogate's bytes");
  // Without its BOM, its CR or its bad bytes each line is a good request: only the rule closes it.
  const req = Buffer.from(JSON.stringify(control.requests.find((v: any) => v.req.op === "status").req) + "\n");
  assert.equal(lineCloses(req), false);
});

// ---- The MCP's allow list: the reference of the format ----

const NEVER = ["core-install", "storage", "devtools", "testing", "config"];
const UNSAFE = "browser_run_code_unsafe";
// A property that names a file or a path: a string (or a list of strings) whose name or description says so.
const speaksOfFile = (k: string, p: any) => isObj(p) && (p.type === "string" || (p.type === "array" && p.items?.type === "string")) && /file|path|folder|directory/i.test(`${k} ${p.description ?? ""}`);
// The service's own tools (the stored sign-ins, board ab-v16.97.1): the value that the format's text gives, in every list.
const SERVICE_TOOLS_TEXT = /They are exactly these seven, in every list:\s*```json\s*(\{.*?\})\s*```/s.exec(ALLOW)?.[1] ?? null;
/** The press and hold (board ab-t30.34; C11, the press and hold): an input tool, which a remote admission and a blanket scope get. */
const HOLD_TOOL = "browser_press_hold";
const SERVICE_TOOLS = SERVICE_TOOLS_TEXT === null ? null : JSON.parse(SERVICE_TOOLS_TEXT);
const REMOTE_TOOL_ERROR = { isError: true, text: "Not signed in: Stored sign-ins work only for sessions of this box." };
/** PageFetch's own refusal of a remote admission (board ab-v16.102; C11, PageFetch). */
const REMOTE_FETCH_ERROR = { isError: true, text: "Not fetched (unavailable): PageFetch works only for sessions of this box." };
/** The payment's own refusal of a remote admission (board goal ab-sta; C11, the card payment). */
const REMOTE_PAY_ERROR = { isError: true, text: "Not paid: Payments work only for sessions of this box." };
/** type_secret's own check 1 for a remote admission (C11, type_secret). */
const REMOTE_TYPE_ERROR = { isError: true, text: "Not typed: Stored sign-ins work only for sessions of this box." };
function brokenRules(list: any, pinned: { name: string; inputSchema: any }[], pin: string) {
  const out = new Set<string>();
  const service = list.service_tools ?? {};
  for (const n of Object.keys(service)) if (pinned.some((t) => t.name === n)) out.add("no service tool is a tool of the pinned tools/list");
  if (JSON.stringify(service) !== JSON.stringify(SERVICE_TOOLS)) out.add("service_tools is exactly the service's own tools");
  if (list.package !== "@playwright/mcp" || list.version !== pin) out.add("version is the pin");
  if (list.capabilities.some((c: string) => NEVER.includes(c))) out.add("no core-install, storage, devtools, testing or config");
  const names = pinned.map((t) => t.name);
  for (const n of names) if (Object.hasOwn(list.tools, n) === Object.hasOwn(list.refused, n)) out.add("each tool in tools or refused, once");
  for (const n of [...Object.keys(list.tools), ...Object.keys(list.refused)]) if (!names.includes(n)) out.add("each tool in tools or refused, once");
  if (!Object.hasOwn(list.refused, UNSAFE) || Object.hasOwn(list.tools, UNSAFE)) out.add("browser_run_code_unsafe in refused");
  for (const [n, r] of Object.entries<any>(list.tools)) {
    const p = pinned.find((t) => t.name === n);
    if (p && JSON.stringify(r.schema) !== JSON.stringify(p.inputSchema)) out.add("each schema equals the pinned schema");
    const props = r.schema?.properties ?? {};
    if (r.keys.some((k: string) => !Object.hasOwn(props, k))) out.add("keys are properties of the schema");
    if (r.paths.some((k: string) => !r.keys.includes(k))) out.add("paths are keys");
    for (const k of r.keys) if (speaksOfFile(k, props[k]) && !r.paths.includes(k)) out.add("a file or path key is in paths");
  }
  return [...out].sort();
}
function callAnswer(list: any, call: { name: string; arguments: Record<string, unknown> }, folder: string, realpath: Record<string, string> = {}, admission: "local" | "remote" = "local") {
  const service = list.service_tools ?? {};
  if (Object.hasOwn(service, call.name)) {
    // The service answers its own tools itself: a remote admission gets the sign-in act's check 1, whatever the arguments
    // (PageFetch: its own refusal).
    if (admission === "remote" && call.name !== HOLD_TOOL) return call.name === "PageFetch" ? REMOTE_FETCH_ERROR : call.name.startsWith("browser_pay") ? REMOTE_PAY_ERROR : call.name === "type_secret" ? REMOTE_TYPE_ERROR : REMOTE_TOOL_ERROR;
    for (const k of Object.keys(call.arguments ?? {})) if (!service[call.name].keys.includes(k)) return { code: -32602, message: `Not available in the agent browser: the argument ${k} of ${call.name}` };
    return "service";
  }
  const r = Object.hasOwn(list.tools, call.name) ? list.tools[call.name] : null;
  if (!r) return { code: -32601, message: `Not available in the agent browser: ${call.name}` };
  for (const k of Object.keys(call.arguments ?? {})) if (!r.keys.includes(k)) return { code: -32602, message: `Not available in the agent browser: the argument ${k} of ${call.name}` };
  for (const k of r.paths) {
    if (!Object.hasOwn(call.arguments, k)) continue;
    for (const p of ([] as unknown[]).concat(call.arguments[k])) {
      if (!String(realpath[String(p)] ?? "").startsWith(folder)) return { code: -32602, message: `Not available in the agent browser: ${k} must name a file in the session's folder ${folder}` };
    }
  }
  return "pass";
}
/** The names of `tools/list`: the pinned tools that `tools` names, in the pinned order, and the service's own tools for a local admission. */
const toolsList = (list: any, pinned: { name: string }[], admission: "local" | "remote") =>
  [...pinned.map((t) => t.name).filter((n) => Object.hasOwn(list.tools, n)), ...Object.keys(list.service_tools ?? {}).filter((n) => admission === "local" || n === HOLD_TOOL)];

test("the allow list's format: the master file, why, the file's fields, what the service does and the test of stage 1d", () => {
  assert.ok(ALLOW.startsWith("# The MCP's allow list (a part of C11)\n"), "the heading");
  for (const s of [
    "This file is the master for the format of the MCP's allow list. It is a part of C11 (`docs/contracts/C11.md`, the MCP inside the service).",
    "Its source is the design `docs/superpowers/specs/2026-11-09-self-contained-agent-browser-design.md`, section 8.2, and the operator's answer Q4 of 2026-11-10 (the standard Playwright MCP, pinned, under the allow list; the design's section 19).",
    "Stage 1d (board ab-v16.94.5) writes the first list for the pinned version of `@playwright/mcp`, and its test.",
    "Stage 1d's first list, `src/service/mcp/allow-list.json`, is for `@playwright/mcp` 0.0.83: it holds the 24 tools of that version's `tools/list` other than `browser_run_code_unsafe`, as M3's part C did for 0.0.85 (the self-contained design, section 8.2). Stage 0 adds no package. The vectors of the format: `test/vectors/mcp-allow-list.json`.",
    "each tool of the pinned version's `tools/list` is in `tools` or in `refused`, once;",
    "`browser_run_code_unsafe` is in `refused`;",
    "The service serves only the tools and the argument keys that the list names, not every tool except some. So a new tool or a new argument in a newer `@playwright/mcp` reaches no client until a review adds it to the list.",
    "One JSON file for the one pinned version of `@playwright/mcp`, in this repository.",
    "`package` is `@playwright/mcp`. `version` is the exact pinned version, the same as the pin in `package.json`.",
    "`capabilities` names the MCP's capabilities that the service turns on, explicitly: the ones that give the tools of `tools`. It never names `core-install`, `storage`, `devtools`, `testing` or `config`.",
    "`tools` maps each allowed tool to its rule. `keys` lists each argument key that the service passes. `paths` lists each key of `keys` that names a file or a path. `schema` is the tool's input schema in the pinned version's `tools/list`, as it is.",
    "`refused` maps each other tool of the pinned version's `tools/list` to the reason why the service never serves it.",
    "`browser_run_code_unsafe` is always in `refused`: it runs a client's JavaScript in the MCP server's process, which inside the service holds the lists, the native link and the control door's state.",
    "Each tool of the pinned version's `tools/list` is in `tools` or in `refused`, and in only one of them.",
    "`tools/list`: the service drops each tool that `tools` does not name, and adds each tool of `service_tools` for a request with a local admission while the service has the part that serves it (the sign-in act for `browser_sign_in` and `browser_sign_ins`, PageFetch for `PageFetch`, the payment act for `browser_pay` and `browser_pay_status`); a request that a remote token admitted gets no tool of `service_tools`.",
    "`tools/call` of a tool that neither `tools` nor `service_tools` names: the service refuses it before the call reaches the MCP's code, with the JSON-RPC error `-32601` and the message `Not available in the agent browser: <tool>`.",
    // The service's own tools (board ab-v16.97.1; the sign-in design, section 10).
    "The stored sign-ins design (`docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md`, board ab-v16.95, section 10) adds the service's own tools, `service_tools`; their MCP build is board ab-v16.97.5, with stage 1d.",
    "`service_tools` maps each of the service's own tools to its rule: `keys` (each argument key that the service takes), a `description` and a `schema` (the tool's input schema). They are no tools of `@playwright/mcp`: the service answers them itself (C11, the sign-in act, PageFetch, the card payment, the press and hold and type_secret). They are exactly these seven, in every list:",
    // Board ab-t30.34: the press and hold, an input tool.
    "Board ab-t30.34 (a press-and-hold check) adds the service's own tool `browser_press_hold`, an input tool (C11, the press and hold).",
    "`browser_press_hold` (C11, the press and hold; board ab-t30.34) is input, as the MCP's own input tools are: the rules above for a remote admission and for a blanket scope do not apply to it.",
    "`tools/call` of a tool of `service_tools`: the service answers it itself, and the call never reaches the MCP's code. For a request that a remote token admitted, the answer of `browser_sign_in` and `browser_sign_ins` is the tool error of the sign-in act's check 1, a result with `isError: true` and the text `Not signed in: Stored sign-ins work only for sessions of this box.`, and the answer of `PageFetch` is the tool error `Not fetched (unavailable): PageFetch works only for sessions of this box.`, and the answer of `browser_pay` and `browser_pay_status` is the tool error `Not paid: Payments work only for sessions of this box.`, whatever its arguments. For a request with a local admission, `arguments` that is not a JSON object, or an argument key that the tool's `keys` does not name, gets its `-32602` answer above; else the service runs the sign-in act's method, PageFetch or the payment act for the MCP session's scope (C11, the sign-in act, PageFetch and the card payment).",
    "The service's own tools are in a `tools/list` only for a request with a local admission while the service has the part that serves each of them (C11), and `browser_press_hold` for each admission (below), after the tools of `tools`, each as `{\"name\",\"description\",\"inputSchema\"}` with its `description` and its `schema`. While the service does not have that part, a `tools/call` of the tool with a local admission gets the `-32601` answer of a tool that `tools` does not name.",
    "no name of `service_tools` is a tool of the pinned version's `tools/list`;",
    "`service_tools` is exactly the value that this file gives;",
    "`tools/call` with an argument key that the tool's `keys` does not name: the service refuses it before the call reaches the MCP's code, with the JSON-RPC error `-32602` and the message `Not available in the agent browser: the argument <key> of <tool>`.",
    "An argument whose key is in the tool's `paths`: the service refuses it when the path is outside the scope's folder, `<state>/mcp/<scope>/`, after `realpath` (C11), with the JSON-RPC error `-32602` and the message `Not available in the agent browser: <key> must name a file in the session's folder <folder>`.",
    "The MCP answers `initialize` and `tools/list` with no CDP connection (the design, section 18), so the test needs no Chrome. It fails when any of these is false:",
    "each `schema` equals that tool's input schema in the pinned version, so any change of a tool fails the test, and each bump of the pin needs a new review of the list;",
    "each key of `keys` is a property of its tool's `schema`, and each key of `paths` is a key of `keys`;",
    "each string property whose schema speaks of a file or a path (its name or its description) is in `paths`, or is left out of `keys`, with no exception for a string whose values an `enum` or a `const` fixes, with the `type` `string` or with no `type`;",
    "`capabilities` names none of `core-install`, `storage`, `devtools`, `testing` and `config`.",
  ]) assert.ok(says(ALLOW, cardTravelAllow(s)), `the allow list's format says: ${s}`);
  // The file's example shape in the text is the vector's list shape.
  const m = /```json\s*(\{.*?\})\s*```/s.exec(ALLOW);
  assert.ok(m, "the text shows the file's fields");
  assert.deepEqual(keysOf(JSON.parse(m![1])), keysOf(allowV.list), "the same fields as the example list");
  // The old sentences of tools/list and of an unknown tool are gone (board ab-v16.97.1).
  for (const s of ["`tools/list`: the service drops each tool that `tools` does not name.", "`tools/call` of a tool that `tools` does not name:"]) assert.ok(!says(ALLOW, s), `the format no longer says: ${s}`);
  // The service's own tools: exactly browser_sign_in (name) and browser_sign_ins (no argument), each with its schema.
  assert.ok(SERVICE_TOOLS, "the text gives the value of service_tools");
  assert.deepEqual(Object.keys(SERVICE_TOOLS), ["browser_sign_in", "browser_sign_ins", "PageFetch", "browser_pay", "browser_pay_status", "browser_press_hold", "type_secret"]);
  // type_secret (C11, type_secret): name, field (username or password) and target (required), element as browser_click's.
  assert.deepEqual(SERVICE_TOOLS.type_secret.keys, ["name", "field", "element", "target", "tab"]);
  assert.deepEqual(SERVICE_TOOLS.type_secret.schema.required, ["name", "field"]);
  assert.deepEqual(SERVICE_TOOLS.type_secret.schema.properties.field.enum, ["username", "password"]);
  // Board ab-t30.34: browser_press_hold takes ref (required, a snapshot ref), element and maxMs (1000 to 20000).
  assert.deepEqual(SERVICE_TOOLS.browser_press_hold.keys, ["element", "ref", "maxMs"]);
  assert.deepEqual(SERVICE_TOOLS.browser_press_hold.schema.required, ["ref"]);
  assert.equal(SERVICE_TOOLS.browser_press_hold.schema.properties.ref.pattern, "^(f[0-9]+)?e[0-9]+$");
  assert.deepEqual([SERVICE_TOOLS.browser_press_hold.schema.properties.maxMs.minimum, SERVICE_TOOLS.browser_press_hold.schema.properties.maxMs.maximum], [1000, 20000]);
  for (const [n, r] of Object.entries<any>(SERVICE_TOOLS)) {
    assert.deepEqual(keysOf(r), ["description", "keys", "schema"], n);
    assert.ok(text1(r.description) && !/\b(stop|start|restart)/i.test(r.description), `${n}: a description that names no stop or start (I2)`);
    assert.deepEqual(r.keys, Object.keys(r.schema.properties), `${n}: its keys are the properties of its schema`);
    assert.equal(r.schema.additionalProperties, false, `${n}: no other argument`);
  }
  assert.deepEqual(SERVICE_TOOLS.browser_sign_in.keys, ["name"]);
  assert.deepEqual(SERVICE_TOOLS.browser_sign_in.schema.required, ["name"]);
  assert.deepEqual(SERVICE_TOOLS.browser_sign_ins.keys, []);
  // Board ab-v16.102: PageFetch takes url (required), mode (main or whole) and offset (a whole number of 0 or more).
  assert.deepEqual(SERVICE_TOOLS.PageFetch.keys, ["url", "mode", "offset"]);
  assert.deepEqual(SERVICE_TOOLS.PageFetch.schema.required, ["url"]);
  assert.deepEqual(SERVICE_TOOLS.PageFetch.schema.properties.mode.enum, ["main", "whole"]);
  assert.deepEqual([SERVICE_TOOLS.PageFetch.schema.properties.offset.type, SERVICE_TOOLS.PageFetch.schema.properties.offset.minimum], ["integer", 0]);
});

test("each allow list vector follows the format: the example breaks no rule, each bad list breaks exactly its rule, each call gets the format's answer", () => {
  assert.deepEqual(brokenRules(allowV.list, allowV.pinnedTools, allowV.pin), [], "the example list");
  assert.ok(Object.hasOwn(allowV.list.refused, UNSAFE));
  const rules = new Set<string>();
  for (const b of allowV.badLists) {
    // A bad list can carry its own pinned tools/list (a newer version with a tool of a service tool's name).
    assert.deepEqual(brokenRules(b.list, b.pinnedTools ?? allowV.pinnedTools, allowV.pin), [b.breaks], b.note);
    rules.add(b.breaks);
  }
  assert.equal(rules.size, 10, "each rule of the format's test has a bad list (the rule \"once\" has two: a tool in neither and a tool in both)");
  for (const r of ["no service tool is a tool of the pinned tools/list", "service_tools is exactly the service's own tools"]) assert.ok(rules.has(r), `a bad list of the rule: ${r}`);
  const answers = new Set<string>();
  for (const c of allowV.calls) {
    assert.deepEqual(callAnswer(allowV.list, c.call, allowV.folder, c.realpath, c.admission ?? "local"), c.answer, c.note);
    answers.add(c.answer === "pass" || c.answer === "service" ? c.answer : c.answer.isError ? "tool error" : String(c.answer.code));
  }
  assert.deepEqual([...answers].sort(), ["-32601", "-32602", "pass", "service", "tool error"]);
  // The service's own tools: run for a local admission, the tool error of check 1 for a remote one (each tool), and the key check.
  for (const n of ["browser_sign_in", "browser_sign_ins", "PageFetch", "browser_pay", "browser_pay_status", "type_secret"]) {
    assert.ok(allowV.calls.some((c: any) => c.call.name === n && (c.admission ?? "local") === "local" && c.answer === "service"), `${n}: a local call runs`);
    assert.ok(allowV.calls.some((c: any) => c.call.name === n && c.admission === "remote" && c.answer.isError === true), `${n}: a remote call gets check 1`);
  }
  assert.ok(allowV.calls.some((c: any) => c.call.name === "browser_sign_in" && c.admission === "remote" && Object.keys(c.call.arguments).some((k) => k !== "name")), "a remote call with another key still gets check 1");
  assert.ok(allowV.calls.some((c: any) => c.call.name === "browser_sign_in" && (c.admission ?? "local") === "local" && c.answer.code === -32602), "a local call with another key gets -32602");
  assert.ok(allowV.calls.some((c: any) => c.call.name === "browser_sign_in" && (c.admission ?? "local") === "local" && !Object.hasOwn(c.call.arguments, "name") && c.answer === "service"), "a local call with no name runs the act's method, and check 2 refuses it (review-112b)");
  // tools/list: the service's own tools for a local admission only.
  assert.deepEqual(allowV.toolsLists.map((t: any) => t.admission).sort(), ["local", "remote"]);
  for (const t of allowV.toolsLists) assert.deepEqual(t.names, toolsList(allowV.list, allowV.pinnedTools, t.admission), t.note);
  assert.ok(allowV.toolsLists.find((t: any) => t.admission === "remote").names.every((n: string) => !Object.hasOwn(SERVICE_TOOLS ?? {}, n) || n === HOLD_TOOL), "no service tool but browser_press_hold for a remote admission");
  // Board ab-t30.34: the press and hold runs for a local and a remote admission, and its keys are checked for both.
  for (const a of ["local", "remote"]) assert.ok(allowV.calls.some((c: any) => c.call.name === HOLD_TOOL && (c.admission ?? "local") === a && c.answer === "service"), `browser_press_hold: a ${a} call runs`);
  assert.ok(allowV.calls.some((c: any) => c.call.name === HOLD_TOOL && c.admission === "remote" && c.answer.code === -32602), "browser_press_hold: a remote call with another key gets -32602");
  assert.ok(allowV.calls.some((c: any) => c.call.name === UNSAFE && c.answer.code === -32601), "the unsafe tool is refused");
  assert.ok(allowV.calls.some((c: any) => c.realpath && Object.entries(c.realpath).some(([a, b]) => a.startsWith(allowV.folder) && !String(b).startsWith(allowV.folder)) && c.answer !== "pass"), "a link that leaves the folder");
  assert.ok(allowV.calls.some((c: any) => c.realpath && Object.values(c.realpath).some((b) => String(b).startsWith(allowV.folder.slice(0, -1)) && !String(b).startsWith(allowV.folder)) && c.answer !== "pass"), "a folder with the same start");
});

// ---- The stored sign-ins (board ab-v16.97.1; the stored sign-ins design, section 10) ----
// C12's part "The stored sign-ins" is the contract that stage 1e part 1 (board ab-v16.97.2) and agentwatch's client
// follow. The tests assert each sentence of the part exactly, and that the part holds no other text; they assert the
// changed sentences in the other parts; and the reference above (storeAnswer) checks the vectors against the part's rules.

// The text of a part with no Markdown markup: no list marker, no table rule, one space for each run of white space.
const clean = (text: string) => text.split("\n").filter((l) => !/^\|(?: --- \|)+$/.test(l.trim())).map((l) => l.trim().replace(/^(?:- |\d+\. )/, "")).join(" ").replace(/\s+/g, " ").trim();
const STORE_HEADING = "The stored sign-ins (from stage 1e part 1; board ab-v16.97.2).";
// Every sentence of the part, in order (a list item is one item). The part holds exactly these, and no other text.
const STORE_ITEMS: string[] = [
  "**The stored sign-ins (from stage 1e part 1; board ab-v16.97.2).** The design is `docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md` (board ab-v16.95), sections 5, 6 and 8, with the operator's answers of 2026-11-10 (board item ab-8w8: Q1 a, Q2 b, Q3 b, Q4 a). The service holds the open store key and no file of the store. The daemon holds the store's files and no open key, and no plain value reaches it. Nothing uses this part before stage 1e part 1, and no session uses a stored sign-in before stage 3.",
  "The feature. The service has the eight ops of the stored sign-ins (`sign_ins_setup`, `sign_ins_unlock`, `sign_ins_lock`, `sign_ins_rekey`, `sign_in_seal`, `sign_in_reseal`, `sign_in_start_again` and `sign_ins`), the events `sign_in` and `sign_ins`, and the key `sign_ins` of `status` only with the feature name `sign_ins` in its hello. A service whose hello does not have it answers the eight ops `unsupported`, sends neither event and gives no key `sign_ins`. The daemon sends the eight ops only to a service whose hello has it. From stage 1e part 1 the service's hello on Linux has the feature `sign_ins`, also the hello of `agent-browser service --hello`, and from stage 4 (board ab-v16.97.14) the Mac's hello has it too.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The agent's edits (the operator's two requests of 2026-12-03). The service has two more ops, `sign_in_fix` (the field fix, below) and `sign_in_agent_seal` (an agent's seal, below), and takes a change of the origin in `sign_in_reseal`, only with the feature name `sign_ins_agent` in its hello, which comes only with `sign_ins`. A service whose hello does not have it answers the two ops `unsupported`, and its `sign_in_reseal` refuses a change of the origin. The daemon sends the two ops, and a change of the origin in `sign_in_reseal`, only to a service whose hello has it. The service's hello has it on Linux and on the Mac. The vectors' `signInsAgent` holds the lines of the two ops, each refusal of them, and the lines for a service without the feature.",
  "Words. A credential is one stored sign-in. The store is the credentials of one OS user on one box: `key.json` and one record file for each credential in agentwatch's token store, `tokens/agent-browser/sign-ins/` (0600 files in a 0700 folder), which only the daemon writes. The store key is an X25519 key pair: its private half is on disk only wrapped, with a key that scrypt gives from the passphrase. The pane key is an X25519 key pair that the service makes at each start: its private half is only in the service's memory, and its public half is no secret.",
  "The state. `none`: the store is not open, and the last `sign_ins` has no key, or no `sign_ins` came since the service's start. `locked`: the last `sign_ins` has a key, and the service holds no open private half. `open`: the service holds the open private half in its memory. Only `sign_ins_setup` and `sign_ins_unlock` open the store. `sign_ins_lock`, a `sign_ins` whose `key` is `null` or whose `key.public` is not the open key's public half, and each stop of the service drop the open private half. A restart of the daemon, and a stop and a start of Chrome, do not drop it.",
  "The order at each connect while agentwatch's gate `browser.sign_ins` is on: `config`, `set_sessions`, then `sign_ins`, before any other op of the stored sign-ins. While the gate is off the daemon sends no op of the stored sign-ins except one `sign_ins_lock` (`kind: daemon`) when the gate goes off, and at a connect while the gate is off and the store has a key, and no `sign_ins`; the service keeps its last snapshot and its removed ids, so the gate's off removes no id. When the gate goes on again, the daemon's next `sign_ins` is a full snapshot as at a connect. While the gate is on, the daemon sends `sign_ins` again at each change of the store's files.",
  "The pane's seal (`sealed`). The Browser pane, and the offer command and the store command on an agent's side, seal each plain value to the pane key's public half with agentwatch's Secret box seal (`screen-seal.js`, `sealPayload`) before the value leaves them. `text` is the seal's text (`sealed` in the answer of `sealPayload`: `aw1:` and base64url), `sender` its sender key (`senderPublicB64` in that answer: standard base64), `rid` a random request id of 22 to 64 base64url characters, and `at` the seal's time in UTC (ISO 8601). The seal's binding has the purpose `browser-sign-in` and the fields `op` (the request's op), `rid` and `at`, and for `sign_in_seal` also `id`, `name`, `origin`, `path` and `send_to` (from `record`) and `offer`, so a seal for a request with `\"offer\":true` never opens for a request with `\"offer\":false`, and the reverse, and a seal for one credential's `id` never opens for another `id`. Each value of the binding is a string: `send_to` is its origins joined with one space, `offer` is `\"true\"` or `\"false\"`, and `at` is the seal's time in ISO 8601. The sealed object is `{\"passphrase\":\"<text>\"}` for `sign_ins_setup` and `sign_ins_unlock`, `{\"old\":\"<text>\",\"new\":\"<text>\"}` for `sign_ins_rekey`, and `{\"username\":\"<text>\",\"password\":\"<text>\"}` for `sign_in_seal` and `sign_in_agent_seal`. The binding of `sign_in_agent_seal` has the fields of `sign_in_seal` with no `offer`: `op`, `rid`, `at`, `id`, `name`, `origin`, `path` and `send_to`.",
  "The binding's bytes. The service builds them as `bindingInfo` of `screen-seal.js` does (agentwatch's `mail_crypto.Binding.info`): `agentwatch-browser-sign-in-v1`, one NUL byte, then the fields as JSON with sorted keys and no spaces. Each name and value is printable ASCII (the bytes 0x20 to 0x7E): the rules of `record` keep its fields to it. The service opens a seal as `mail_crypto.open_payload` does: HPKE (RFC 9180) base mode with DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and ChaCha20-Poly1305, with the binding's bytes as the info and no additional data; then the sender tag, HMAC-SHA256 over the info and the JSON, with a key from HKDF-SHA256 of X25519 of the pane key and the `sender` key; then the JSON object. The service does not check the JSON's padding: `screen-seal.js` pads it with spaces to a multiple of 256 bytes, and `mail_crypto.seal_payload` does not pad.",
  "The service opens a pane's seal only with the binding that it builds from the request. A seal that does not open with that binding, a seal whose `at` is more than 120 s from the service's clock (before or after it), a seal whose `rid` the service keeps, a `rid` that is not 22 to 64 base64url characters, an `at` that is not a time in UTC of the form `2026-11-10T20:00:00Z` or `2026-11-10T20:00:00.000Z`, and an `at` of that form that is no real time (for example `2026-02-30T20:00:00Z`) get `the sealed value cannot be opened`, one text for each case. The service keeps the `rid` of each seal whose `rid` and `at` have their form and whose `at` is within 120 s of its clock, until that seal can no longer open: until its `at` is more than 120 s in the past and at least 120 s have passed since the service first saw the `rid`. The clock of these checks never goes back: it is the highest time that the service's clock gave, so a step back of the clock lets no seal whose `rid` the service dropped open again. A new start of the service makes a new pane key, so a seal to an older one does not open: the pane gets the new public half from `status` or from the `sign_ins` event, and seals again.",
  "The passphrase. `sign_ins_setup` and `sign_ins_rekey` refuse a new passphrase of fewer than 16 characters with `the passphrase has fewer than 16 characters`; `sign_ins_rekey` checks the new passphrase's length before the old passphrase. A passphrase that does not open the wrapped key gets `the passphrase does not open the store` 2 s after the op's turn began. The service runs one `sign_ins_setup`, `sign_ins_unlock` or `sign_ins_rekey` at a time, in the order that they came, and it begins the next one only after that answer, so an op that waits for its turn answers later. At most two of them wait behind the one that runs: one more gets `the store is busy; try again` at once, before its other checks, with no derivation and no wait. Each op ends within about 3 s (two derivations with N = 2^18, or the 2 s of a passphrase that does not open the key), so an answer of these ops comes within about 9 s of its request, and the daemon waits 15 s for it. On the Mac a `sign_ins_setup` or a `sign_ins_unlock` also waits for its fresh read first (the protections, below): at most 2 s from its request, while it waits for its turn, so there an answer comes within about 11 s.",
  "A lock during a derivation. A `sign_ins_lock` wins over each `sign_ins_setup`, `sign_ins_unlock` or `sign_ins_rekey` that came before it and has not answered, also one that waits for its turn or derives its key (the design, section 5.2: the operator's \"Lock\" locks the store at once): the op opens nothing. The service reads its count of locks when such a request comes. After its derivation each of the three checks the lock and the last `sign_ins` again. `sign_ins_setup` answers `the store is set up already` and gives no key when the last `sign_ins` has a key by then; else it answers its `key` (the daemon writes it), and the store stays closed when a lock came. `sign_ins_unlock` whose passphrase opens the key answers `the store is not set up` when the last `sign_ins` has no key by then, and `the store is locked` when a lock came or the key's `public` is not the public half of the key that the passphrase opened. `sign_ins_rekey` answers `the store is not set up` or `the store is locked`, by the state, and gives no key, when the store is no longer open with the key that it checked.",
  "The protections. The service opens the store only in a process where both protections of the design's section 5.5 hold: the process is not dumpable (`prctl(PR_SET_DUMPABLE, 0)` at its start), and the protection of board ab-v16.96 holds (hold SIGUSR1 at start; disable the inspector signal). When one does not hold, `sign_ins_setup` and `sign_ins_unlock` get `the service's memory is not protected (<reason>)`, with the reason `dumpable` (the call failed) or `signal` (the protection of board ab-v16.96 does not hold); `dumpable` comes first when both fail. `status` gives the same reason (the status, below). On the Mac (board ab-v16.97.8) `dumpable` means that a check of the Mac's protected start does not hold: at its start the service calls `ptrace(PT_DENY_ATTACH)` and `setrlimit(RLIMIT_CORE, 0)`, and checks that its Node has no `get-task-allow` entitlement, that SIP is enabled, that DevToolsSecurity is disabled and (board ab-v16.97.15) that the right `system.privilege.taskport` holds (`security authorizationdb read system.privilege.taskport`): with it a debugger of the same user gets no task port (`deny`), or needs the user's password, at each request or once with a shared timeout of at most 36000 s (10 hours: the right's default, which the Mac run of 2026-11-27 read). A form that the read does not state in full (no `authenticate-user` key, no `shared` key, or a timeout below 0) does not hold. A form that can grant the right with no password, or to a user outside the group, does not hold: an `entitled`, `entitled-group`, `vpn-entitled-group`, `allow-root` or `session-owner` key whose value is not false, or a `mechanisms` key. A check of the start that does not hold keeps `dumpable` until the service starts again. After the start a background reader reads DevToolsSecurity and the right again every 10 s, and no op and no `status` waits for it; `sign_ins_setup` and `sign_ins_unlock` wait for one fresh read first, and for each read that runs at their request. The protection does not hold while the last read of either tool failed or came late (after 1.5 s), or while the last read is older than 25 s; the next read that holds clears it. A read of enabled, or a form of the right that does not hold, makes `dumpable` hold until the service starts again: a task port that a debugger took then stays good. Each reading that does not hold locks an open store at once: the state goes to `locked`, and the `sign_ins` event goes. Not seen, stated plainly: an enable, an attach and a disable within one period of 10 s; and the shared credential after the operator typed the password at a debugger's prompt: for the right's timeout a debugger of the same user can then attach with no new prompt, while DevToolsSecurity still reads disabled.",
  "`key` is the content of `key.json`: `{\"v\":1,\"public\":\"<base64url>\",\"kdf\":{\"name\":\"scrypt\",\"n\":<N>,\"r\":8,\"p\":1,\"salt\":\"<base64url>\"},\"wrapped\":{\"iv\":\"<base64url>\",\"ct\":\"<base64url>\",\"tag\":\"<base64url>\"}}`. `sign_ins_setup` makes it with N = 131072 (2^17) and a new salt of 16 bytes, and wraps the private half with AES-256-GCM under the scrypt key (`maxmem` 257 MiB: scrypt needs 128 times r times (N + 2) bytes and more, so N = 2^18 does not derive under 256 MiB). The service takes the KDF values of a `key` only within these bounds: `name` `scrypt`, N a power of two from 32768 (2^15) to 262144 (2^18), r 8, p 1, and a salt of 16 bytes. Outside them, `sign_ins_unlock` and `sign_ins_rekey` get `the store's key file is not valid`, and no derivation runs. A `key` whose `v` is not 1, with no string `public`, or with no object `wrapped` of the strings `iv`, `ct` and `tag`, gets the same text. Such a `key` still counts as a key: the state is `locked`, and `sign_ins_setup` gets `the store is set up already`.",
  "The record. A record file is `{\"v\":1,\"id\",\"gen\",\"name\",\"origin\",\"path\",\"send_to\",\"repos\",\"by\",\"approved\",\"state\",\"added\",\"changed\",\"sealed\"}`. The seal binds its plain fields `v`, `id`, `gen`, `name`, `origin`, `path`, `send_to`, `repos`, `by` and `approved` as its additional data. With the answer Q2 b, `repos` is `null` in the file, not absent as the design's section 5.3 says: so each field of the additional data is in the file, and the service reads the additional data from the file alone. `state`, `added` and `changed` are the daemon's, for the Browser pane: they are outside the seal, and no decision of the service reads them. `sealed` is `{\"epk\",\"iv\",\"ct\",\"tag\"}` in base64url: an ephemeral X25519 key; HKDF-SHA256 to a 32-byte key from two shared secrets, the ephemeral key's with the store's public half and the store's private half's with the store's public half (as HPKE's auth mode does, with the store key as the sender and the recipient), so only the open store key makes a seal that opens, not a program that reads the `public` of `key.json`; and AES-256-GCM over `{\"username\":<text>,\"password\":<text>,\"totp\":null}`.",
  "The rules of `record`. A `record` that breaks one gets `the stored sign-in is not valid (field <field>)`, which names the field, never a value. `id` is `c-` and 8 lowercase hex digits; the daemon makes it. `name` matches C11's scope pattern. `origin` is a URL origin as the WHATWG URL parser gives it: `https:`, or `http:` with a loopback host (`localhost`, a host that ends in `.localhost`, or `127.0.0.1`), for tests. `path` starts with `/`, holds no `?` and no `#`, and holds printable ASCII only (the bytes 0x20 to 0x7E), as the binding needs. `send_to` holds `origin`, and only origins by the rule of `origin`, each once.",
  // type_secret (the operator's decision of 2026-12-03; C11, type_secret): the mark of a record.
  "The mark of type_secret (the operator's decision of 2026-12-03; C11, type_secret). A record file can hold `\"agent_typing\":true`: the operator allows agents to type its username and password with C11's MCP tool type_secret. A record with no such field, or with `false`, reads `false`, and type_secret refuses it. The seal binds the mark too: with `true`, the additional data has one more element at its end, the string `agent_typing`; with `false` or no field it is the ten plain fields as before, so each record sealed before the mark opens as before, and a file whose mark a program changed (from `true` to `false` or the reverse) does not open. A `record` of `sign_in_seal`, `sign_in_reseal`, `sign_in_fix` or `sign_in_agent_seal` can have `agent_typing`, a boolean (else the rules of `record` give the field `agent_typing`); no field is `false`. The mark is a widening only as `true`. An operator act seals the request's mark: `sign_in_seal` with `kind: operator`, and `sign_in_reseal` (an operator act). An offer (`sign_in_seal` with `\"offer\":true` and `kind: token`) seals no mark, whatever its `record` holds, and a later approval by the operator's `sign_in_reseal` decides it. An agent's seal (`sign_in_agent_seal`, below) always seals the mark, whatever its `record` holds: the agent knew the values already. A field fix (`sign_in_fix`, below) seals the record's own mark and refuses a change of it. A seal with `false` or no field is a lowering: the record then has no mark. The answer's `record` holds `\"agent_typing\":true` only when the service sealed the mark, so the daemon writes a record that opens. The daemon offers the mark in the Browser pane only to a service whose hello has the feature `type_secret`, and C11's `AgentBrowser.signIns` shows it as `agent_typing` (the feature `sign_ins_paths`). Each call of type_secret that passes its checks counts in the credential's times of acts in the last hour (C11, type_secret's rate), in the service's own file, and not in the acts of `status`.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The agent's record (the operator's request of 2026-12-03: an agent stores a sign-in itself; the feature `sign_ins_agent`). A record that an agent stored (`sign_in_agent_seal`, below) has `by` `\"agent\"` and one more plain field, `agent`: `{\"repo\":\"<owner>/<repo>\"|null,\"scope\":\"<scope>\"}`, the repo (as the service lowercases it, or `null` for a session with no repo) and the scope of the session that stored its values. So `by` is `\"operator\"`, `\"offer\"` or `\"agent\"`. A record with `by` `\"agent\"` has `agent`, an object with exactly these two keys whose `scope` matches C11's scope pattern, and a record with another `by` has no `agent`: else the record breaks its shape. The seal binds `agent` too: with it, the additional data has one more element at its end (after the mark's element, when the record has the mark), the list `[\"agent\",<repo>,<scope>]`. A record with no `agent` has the additional data as before, so each record sealed before it opens as before, and a file from which a program removed `agent`, or in which it changed `agent` or `by`, does not open. `agent` says who stored the values, for the Browser pane, and decides only who may replace them (an agent's seal, below): it limits no use. With the answer Q2 b, each scope whose list covers the record's hosts may use it, as each credential (C11, the sign-in act and type_secret).",
  "Names and ids. A name is unique in the store among the approved records (`approved` `true`): an offer can have the name of a credential, and the operator gives it another name at the approval (the design, section 6.3). `sign_in_seal` with `kind: operator`, `sign_in_reseal`, `sign_in_fix` and `sign_in_agent_seal` get `another stored sign-in has this name` when another `id` of the last `sign_ins` has that `name` and `approved` `true`. Two approved records of one name in a snapshot each break, so the sign-in act's check 2 finds neither (C11). An offer gets its own new id, and an offer never changes or replaces a credential (the design, section 6.3): an offer with an `id` that the last `sign_ins` holds, or that has a highest `gen` in the service (from a `sign_ins`, or from its own seal also since the last `sign_ins`), gets `an offer needs a new id`.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The calling session (the feature `sign_ins_agent`). `sign_in_fix` and `sign_in_agent_seal` name the calling session's `scope`. The daemon fills it from its own walk of the caller (the daemon's part, below), never from an agent's argument. A `scope` that the service does not have as a local session gets `no such session`: as for `endpoint`, no item of `sessions` of the last `set_sessions` names it, or it ended since. A `remote` item never counts: its scope breaks the scope pattern, so the shape step gives `bad request`. The scope's list is the list of its session's repo (the lists, the scopes, the prompts and the sign-ins, above). The two ops read the list's file as it is now. C11's sign-in act, type_secret and `AgentBrowser.signIns` read the lists that the receiver confirmed, so they can differ until the receiver confirms a list change. The list covers a host when one of its entries is the host, or the host is a subdomain of the entry, as for C11's sign-in act. A session whose repo the daemon cannot read yet has the list `unread-repo`, which is always empty, so its list covers no host. With repo profiles the grant (the repo profiles, below) decides the uses, the field fix and an agent's seal.",
  "The field fix (the operator's request of 2026-12-03: \"fix any field except password/username\"; `sign_in_fix`). An agent changes the plain fields of an approved record. The service opens the record and seals its own username and password again, so a fix never changes them. The fix's `record` reads as a `record` of `sign_in_reseal` (no `agent_typing` reads `false`), and it can also hold `by`, `approved`, `repos` and `agent`. A fix takes these changes: a new `name` for an agent's record of the calling session's repo (it stays unique: names and ids, above), a new `path`, and a new `origin` and new origins in `send_to` (origins that the record's `send_to` does not hold) that follow the subdomain rule. An origin that the fix removes from `send_to` needs no rule, and `send_to` still holds `origin` (the rules of `record`).",
  "The subdomain rule. A new origin has the scheme and the port of the record's `origin` before the fix, and its host is that origin's host, or ends with `.` and that host. It is a plain compare of strings, with no list of public suffixes. For a record of the origin `https://personal.com.ar`, the origins `https://personal.com.ar` and `https://login.personal.com.ar` follow the rule, and `https://com.ar` (a parent domain), `https://other.com.ar` (a sibling), `https://evilpersonal.com.ar` and `https://login.personal.com.ar:8443` (another port) do not.",
  "The operator's approval of a fix. Each other change of a fix needs the operator: a new `name` for a record that is not an agent's record of the calling session's repo (`by` `\"agent\"` and that repo as its `agent.repo`), a new origin that does not follow the subdomain rule, a change of the mark, and a `by`, `approved`, `repos` or `agent` whose value is not the record's own (as JSON values). Such a fix gets `this change needs the operator's approval`, and the service seals nothing. The daemon can then ask the operator, whose one click sends `sign_in_reseal` with `kind: operator` and the same `record` (the daemon's part, below). A fix that gets this text passed each other check of the fix, so the same `record` passes `sign_in_reseal` too while the snapshot and the state stay. `sign_in_reseal` seals the record's own `by` and `agent`, `approved` `true` and `repos` `null` (a service whose hello lists `repo_profiles` seals the grant: the repo profiles, below), whatever its `record` holds: so the operator's approval can change the name, the origin, `send_to` and the mark (and the grant), and no other of these fields.",
  "The list of a fix (a rule that the agent-browser lead added to the agreed rules, and the daemon lead's change). A fix also needs the scope's list to show the record before the fix, by the rule of C11's `AgentBrowser.signIns`: the list covers the host of its `origin` and each host of its `send_to`. Else it gets `there is no stored sign-in with this id`, the answer of an unknown id, so a fix tells an agent of no record that its scope may not use, and of no offer of such a record that waits. A new origin by the subdomain rule is on the list too, because an entry covers each subdomain.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The whole store. The other checks of the two ops read the whole store, not only the records that the scope's list shows: a name is unique in the store (names and ids, above), so the name checks of a fix and of an agent's seal, and the answers of an agent's seal about an `id` (a removed id, a record that it cannot replace, an agent's record of the calling session's repo that does not open or whose host the list does not cover, an id that is not new), can tell an agent that a record outside its list has that name or that `id`.",
  "The offer that waits. A fix of a record whose `approved` is `false` gets `the stored sign-in waits for the operator's approval`.",
  "What a fix seals. `v` 1, the next `gen`, the `id`, `name`, `origin`, `path` and `send_to` of `record`, `repos` `null` (with the feature `repo_profiles`, the record's own grant: the repo profiles, below), the record's own `by`, `agent` and mark, and `approved` `true`. The answer's `record` holds them, as for `sign_in_seal`.",
  "An agent's seal (the operator's request of 2026-12-03: \"store this username/password field yourself\"; `sign_in_agent_seal`). An agent stores a sign-in whose username and password it knows. The agent's store command (the daemon's verb) reads the two values from its standard input, never from an argument, and seals them to the pane key as the offer command does (the pane's seal, above), so no value goes into an argument, a log line or the terminal. The scope's list must cover the host of `record.origin`, else `the session's list does not cover the stored sign-in's host`. A removed `id` gets `the stored sign-in was removed`. An `id` that the last `sign_ins` holds asks to replace the values of that record: the record must have `by` `\"agent\"` and the calling session's repo as its `agent.repo`, else `an agent cannot replace this stored sign-in`; it must open, else `the stored sign-in cannot be opened`; and the scope's list must cover the host of its `origin` too, else `the session's list does not cover the stored sign-in's host`. Two sessions with no repo share the list `no-repo`, so `null` counts as one repo. So an agent never replaces the values of an operator's record, of an offer, or of an agent's record of another repo. An `id` that the last `sign_ins` does not hold must be new, as an offer's: an `id` with a highest `gen` in the service gets `a new stored sign-in needs a new id`. The name is new among the approved records, or it is the name of the record that the seal replaces (names and ids, above).",
  "What an agent's seal seals. The values of the pane's seal, `v` 1, the next `gen`, the `id`, `name`, `origin` and `path` of `record`, `send_to` `[<origin>]`, `repos` `null` (with the feature `repo_profiles`, `[<key>]` of the calling session's profile: the grant, the repo profiles, below), `by` `\"agent\"`, `approved` `true`, the mark, and `agent` with the session's repo and `scope`, whatever the request holds. The record is usable at once (C11, the sign-in act and type_secret). The answer's `record` holds them, as for `sign_in_seal`, so the daemon has the name, the origin and `agent` for its notice to the operator and for the Browser pane's \"stored by <session>\" with Remove.",
  // The username fix (the feature sign_ins_username; the daemon lead's proposal and its two sentences of the review).
  "The username fix (the operator's request: an agent corrects the username of a stored sign-in whose password is right; the daemon lead's proposal, which the agent-browser lead agreed; the feature `sign_ins_username`). An agent proposes a new username for a record, and only the operator's one click in the Browser pane writes it: the record gets the new username and keeps its password, and the password never reaches the agent. The service has the ops `sign_in_username_fix`, `sign_in_username_show` and `sign_in_username_approve` only with the feature name `sign_ins_username` in its hello, which comes only with `sign_ins`. A service whose hello does not have it answers the three ops `unsupported`. The daemon sends the three ops only to a service whose hello has it.",
  "Where the new username goes. The agent's command seals the new username to the pane key, so only the service opens it. The service seals it again with the open store key, as a username fix that the daemon keeps and cannot open. For the operator's card, the service seals it to the card's own one-time key, so only that card opens it. So the plain new username is only in the agent's command, in the service's memory for the time of each of the three ops, and in the operator's card: never on a line of this door, in the daemon, in the gateway or in a log line. The service keeps no fix and no copy of the new username (the service seals only while the store is open, below): the daemon keeps the sealed fix, as it keeps the record files.",
  "The agent's seal of a username fix. The sealed object is `{\"username\":\"<text>\"}`. The service reads only `username`: a `password` in the object changes nothing. The binding has the purpose `browser-sign-in` and the fields `op` (`sign_in_username_fix`), `rid`, `at`, `id` (the request's `credential`) and `field` (`username`), so the seal never opens for another op, for another record or for another field. The rules of the pane's seal hold (above): a seal that does not open with that binding, an `at` more than 120 s from the service's clock, a `rid` that the service keeps, a `rid` or an `at` of another form, and an object with no string `username` get `the sealed value cannot be opened`.",
  "The new username. It has 1 to 256 characters (Unicode code points), and no character of the Unicode general categories Cc, Cf, Cs, Zl and Zp (for example a line feed, a zero-width space or a mark of the text's direction), and no white space (the Unicode general category Zs) at its start or at its end, so the operator's card shows the text that the record gets. An empty username gets `the new username is empty`, a longer one gets `the new username has more than 256 characters`, and one with such a character gets `the new username holds a control character`, and one with white space at its start or its end gets `the new username has white space at its start or its end`. The service never compares the new username with the record's own username: no answer tells whether they are the same.",
  "`sign_in_username_fix` (`kind: token`). `scope` is the calling session's scope, which the daemon fills from its walk (the calling session, above): a `scope` that the service does not have as a local session gets `no such session`, as for `sign_in_fix`. The record of `credential` must be in the last `sign_ins`, else `there is no stored sign-in with this id`. The scope's list must show the record by the rule of the list of a fix (above; with repo profiles, the grant), else the same `there is no stored sign-in with this id`: so the op tells an agent of no record that its scope may not use. An offer that waits gets `the stored sign-in waits for the operator's approval`. The record must open, else `the stored sign-in cannot be opened` (also for a removed id). Each approved record can get a username fix: an operator's record, an offer that the operator approved, and an agent's record of any repo, because only the operator's click writes. The op seals no record, and its `data` is `{\"fix\":{...}}`.",
  "The username fix (`fix`). `{\"v\":1,\"id\":\"u-<16 hex>\",\"credential\":\"c-<8 hex>\",\"gen\":<gen>,\"scope\":\"<scope>\",\"expires\":\"<time>\",\"sealed\":{\"epk\",\"iv\",\"ct\",\"tag\"}}`. The service makes `id` from 16 random lowercase hex digits. `gen` is the `gen` of the record that the service opened, `scope` is the request's `scope`, and `expires` is the service's time plus 24 hours, by the clock of the seal's checks (which never goes back), in UTC (ISO 8601). `sealed` is the record's seal (the record, above), made with the open store key over `{\"username\":\"<text>\"}`, with the additional data `[\"agentwatch-browser-sign-in-username-fix-v1\",<v>,<id>,<credential>,<gen>,<scope>,<expires>]` as compact JSON. So only the open store key makes a fix that opens, a fix whose plain field a program changed does not open, and a fix never opens as a record, or a record as a fix. The daemon keeps the fix as the service gave it, and sends it back unchanged in `sign_in_username_show` and `sign_in_username_approve`.",
  "`sign_in_username_show` (operator). The operator's card in the Browser pane makes an X25519 key pair for each show, and `viewer` is its public half. The service opens and checks the fix (the checks of a fix, below), then seals `{\"username\":\"<text>\"}` to `viewer` as `screen-seal.js`'s `sealPayload` seals (the pane's seal, above, in the other direction): with a fresh sender key, with the JSON padded with spaces to a multiple of 256 bytes (so the sealed text does not show the username's length), with the purpose `browser-sign-in`, and with the binding fields `op` (`sign_in_username_show`), `fix` (the fix's `id`), `id` (the fix's `credential`), `rid` (22 random base64url characters) and `at` (the service's time, in UTC). `data`: `{\"shown\":{\"text\",\"sender\",\"rid\",\"at\"}}`, the fields of a pane's seal. The card opens `shown` with its private half and with the binding that it builds from the fix of the card and the `rid` and `at` of `shown`, as `mail_crypto.open_payload` opens a seal. A `viewer` that X25519 refuses (a key of low order) gets `the viewer key is not valid`. Each show makes a new seal and writes nothing.",
  "`sign_in_username_approve` (operator). The operator's one click. The service opens and checks the fix (below), opens the record of its `credential` (else `the stored sign-in cannot be opened`), and seals the record again: `v` 1, the next `gen`, the record's own `id`, `name`, `origin`, `path`, `send_to`, `by`, `agent` (when the record has one) and mark, `approved` `true`, and `repos` `null` (with the feature `repo_profiles`, the record's own grant), over `{\"username\":<the fix's username>,\"password\":<the record's password>,\"totp\":null}`. `data`: as for `sign_in_seal`. The daemon writes the record file, with `added` and `changed` by its rules, as after a `sign_in_reseal`. The credential's stop, its count of failed results in a row and the times of its acts stay (start again, below). The approval checks no session and no list: the operator decides.",
  "The checks of a fix (`sign_in_username_show` and `sign_in_username_approve`). A `fix` that does not have the form of a username fix, or that does not open with the open store key, gets `the username fix cannot be opened`. A fix whose `expires` is not later than the service's clock, whose `credential` the last `sign_ins` does not hold or is a removed id, or whose `gen` is not the `gen` of that record in the last `sign_ins` or not the highest `gen` that the service saw for that id, gets `this username fix is gone`. So each seal of the record after the fix (a field fix, a reseal, an agent's seal, an approval of another username fix) ends the fix, and one fix is approved at most once. A request with no approval is never applied: only `sign_in_username_approve` with `kind: operator` writes the new username, and an agent never produces that kind (provenance, above).",
  "The order of the checks of the username fix. After the kind, the service checks the snapshot (`the stored sign-ins have no snapshot yet`) and the state (`the store is not set up` in the state `none`, `the store is locked` in the state `locked`). Then it checks, for `sign_in_username_fix`, the agent's seal, the new username, the scope, the id, the list, the offer that waits, then whether the record opens; for `sign_in_username_show`, the fix, then `viewer`; for `sign_in_username_approve`, the fix, then whether the record opens. The first check that fails gives its error.",
  "What an agent gets back from a username fix. The agent's command gets only the daemon's plain sentence: the new username waits for the operator's approval, or the text of the refusal. No answer and no notice that reaches an agent holds the password, the record's own username, the new username, a seal or the fix.",
  "The lines and the log of the username fix. With the feature `sign_ins_username`, more lines hold a seal than the lines that hold a seal (below) name. The request line of `sign_in_username_fix` holds a pane's seal. Its answer, and the request lines of `sign_in_username_show` and `sign_in_username_approve`, hold a sealed fix. The answer of `sign_in_username_show` holds a seal to the card's key, and the answer of `sign_in_username_approve` holds a sealed record. No line holds a plain username or password. The service logs each of the three ops with its provenance, the credential's id and name and the fix's `id` (for `sign_in_username_fix` also the `scope`), and never the username.",
  "The daemon's part of the username fix (the daemon lead's work, not in this repository). The command `agentwatch browser sign-in-set NAME --username-stdin` reads the new username from its standard input only, never from an argument, so no value goes into an argument, a log line or the terminal. The daemon's socket gives the command the pane key and an id for NAME: the id of the approved record of that name, else a stand-in id that stays the same for that name, so the answer tells an agent nothing of a record that its list does not show (the service's list check answers both `there is no stored sign-in with this id`). The command seals the new username with the binding of `sign_in_username_fix`. The daemon fills `scope` from its walk, and sends the op with `kind: token`. The daemon keeps the answer's `fix` until its `expires`, at most one fix for each record (a newer fix of the record replaces the older one), and it drops the fix at each other change of the record. The Browser pane's card names the record (its name and origin from the daemon's file) and the session (`fix.scope`), and shows the new username as plain text, never as HTML. For each show, the card makes a fresh X25519 key pair in the tab (a WebCrypto key whose private half cannot be exported and never leaves the tab), sends `sign_in_username_show` through the gateway's password login, and opens `shown` itself. Approve sends `sign_in_username_approve` with `kind: operator` (the gateway's field: provenance, above) and the kept fix, and the daemon writes the answer's record file and sends the next `sign_ins`. Refuse drops the kept fix, and nothing goes to the service. After each kept fix, the daemon tells the operator (a notice and a push) with the session and the record's name, never a value. After the operator's answer, it tells the session that asked.",
  "The vectors' `signInsUsername`. Its `requests` run in their order on a new fake or service whose hello has the feature: a fix with its answer, each refusal of the three ops, a show and an approval with their answers, and a second approval of the same fix (`this username fix is gone`). Its `withoutFeature` holds the three ops to a service whose hello does not have the feature (`unsupported`). Each pane's seal of its lines is a seal of `screen-seal.js` with fixed test keys, with the canaries of `signInScan`. `test/vectors/gen-sign-ins-username.mjs` writes the lines and their seals, with the tests' copy of `sealPayload`, and `sign-in-seals.mjs` gives the same seals with agentwatch's own `screen-seal.js`. The service makes each `fix`, `shown` and sealed record from new random bytes, so a test sends the service's own fix in the later lines in place of the vectors' `fix`. A line that sends an earlier fix has `fix_of`, the id of the line whose answer holds that fix, and it can have `fix_change`, the keys that the line changes in that fix (merged over the fix). The test sends the service's own fix of the line that `fix_of` names, with the same `fix_change` merged over it.",
  "The order of the checks. After the kind, the service checks a request of the stored sign-ins in this order: the queue (`sign_ins_setup`, `sign_ins_unlock` and `sign_ins_rekey`); the rules of `record`; the snapshot; the state; the protections (`sign_ins_setup` and `sign_ins_unlock`); the pane's seal; then the op's own checks. The first check that fails gives its error. The op's own checks come in this order: for `sign_ins_setup` the new passphrase's length; for `sign_ins_unlock` the `key` (its form and its KDF bounds), then the passphrase; for `sign_ins_rekey` the new passphrase's length, the `key`, then the old passphrase; for `sign_in_seal` a removed id, an offer's id, then the name; for `sign_in_reseal` the id, whether the record opens, then the name; for `sign_in_fix` the scope, the id, the list, the offer that waits, whether the record opens, the name, then the operator's approval; for `sign_in_agent_seal` the scope, the list, a removed id, the id (a new id, or the owner of the record that it replaces, then whether that record opens, then whether the list covers its host), then the name.",
  "The snapshot and the state. Before the first `sign_ins` since the service's start, `sign_ins_setup`, `sign_ins_unlock`, `sign_ins_rekey`, `sign_in_seal`, `sign_in_reseal`, `sign_in_fix`, `sign_in_agent_seal` and `sign_in_start_again` get `the stored sign-ins have no snapshot yet`. `sign_ins_setup` while the last `sign_ins` has a key, or while the store is open, gets `the store is set up already`. `sign_ins_unlock` while the store is open answers `{}` and changes nothing; while the last `sign_ins` has no key it gets `the store is not set up`. `sign_ins_rekey`, `sign_in_seal`, `sign_in_reseal`, `sign_in_fix` and `sign_in_agent_seal` get `the store is not set up` in the state `none` and `the store is locked` in the state `locked`. `sign_ins_rekey` gets `the store is not set up` also while the last `sign_ins` has no key. `sign_ins_lock` answers `{}` in each state, and `sign_in_start_again` needs no state.",
  "The fields that the service seals. The service seals each record with `v` 1, `repos` `null` (the operator's answer Q2 b: a credential names no repos; with the feature `repo_profiles`, the grant: the repo profiles, below), and a `gen` one higher than the highest `gen` that it saw for that `id` (in a `sign_ins` or in its own seal), or 1 for an `id` that it never saw. `sign_in_seal` with `kind: operator` seals `by` `\"operator\"` and `approved` `true`. An agent's offer (`sign_in_seal` with `\"offer\":true`; the operator's answer Q3 b: an agent that holds a credential may offer it once, for the operator's approval) seals `by` `\"offer\"`, `approved` `false` and `send_to` `[<origin>]`, whatever the request holds. `sign_in_reseal` seals the values of the open record again with the fields of `record`, the record's own `by` and `agent`, and `approved` `true`: a change, or the operator's approval of an offer. So only the operator's approval, in the seal, makes an offer usable (C11, the sign-in act, check 5). The answer's `record` holds the ten plain fields as the service sealed them, so the daemon writes a record that opens. A service whose hello lists `repo_profiles` seals `repos` by the grant (the repo profiles, below).",
  "The service seals only while the store is open, with the public half that it derives from its open private half, never with the `public` of a `key`. It keeps no copy of a value that it opens or seals.",
  "The op's own checks. `sign_in_seal` with the `id` of a removed credential gets `the stored sign-in was removed`. `sign_in_reseal` and `sign_in_fix` with an `id` that the last `sign_ins` does not hold get `there is no stored sign-in with this id`, and with a record that does not open (its tag, its shape, a `gen` lower than the highest that the service saw, or a removed id) `the stored sign-in cannot be opened`. `sign_in_reseal` takes a change of the origin (the operator's requests of 2026-12-03): the operator's act is the approval. Its other rules stay.",
  "Start again. `sign_in_start_again` is the operator's \"Start again\" in the Browser pane (C11, the sign-in act's lockout guard). It clears the stop of the credential `credential` and its count of failed results in a row; the times of its acts in the last hour stay. It answers `{}`, also for a credential that is not stopped. A `credential` that the last `sign_ins` does not hold gets `there is no stored sign-in with this id`. A removed id is no credential: `stopped` in `status` never names it, and `sign_in_start_again` with it gets `there is no stored sign-in with this id`, also when a later `sign_ins` holds its file again. When an id becomes a removed id, the service drops its stop, its count and the times of its acts from its file.",
  "The snapshot. `sign_ins` replaces the service's last snapshot of the store: its key and its records. A record that breaks the record's shape, or that does not open at its use, breaks only itself. Each `id` of the last snapshot that a new `sign_ins` does not hold is a removed id from then on. A record that breaks its shape still holds its `id` (a string) for this rule, so a file that is bad for a short time removes nothing for good. The answer's `records` is the number of records in the request.",
  "The service's own file. In the folder of `--state-folder`, `sign-ins-state.json` keeps the highest `gen` of each `id`, the removed ids, and for each credential the count of its failed results in a row, its stop and the times of its acts in the last hour (C11, the sign-in act). It holds ids and numbers only, no secret. A file that the service cannot read at its start (for example a damaged one) counts as no file, as on a new box (the design, section 5.6), and the service logs the error's kind. When a write fails, the service keeps its state in memory and logs the error's kind.",
  "The lines that hold a seal. Only the request lines of `sign_ins_setup`, `sign_ins_unlock`, `sign_ins_rekey`, `sign_in_seal` and `sign_in_agent_seal` hold a pane's seal. Only the request line of `sign_ins` and the answers of `sign_in_seal`, `sign_in_reseal`, `sign_in_fix` and `sign_in_agent_seal` hold a sealed record. Only the request line of `sign_ins` and the answers of `sign_ins_setup` and `sign_ins_rekey` hold a wrapped key. No line holds a plain passphrase, username or password.",
  "The events. `sign_ins` comes at each change of the state, with the state and the pane key's public half. `sign_in` comes from the sign-in act's method, `AgentBrowser.signIn` (C11), for each request, also for each call of the MCP tool `browser_sign_in` that reaches the method (C11). A call that a remote token admitted never gets past the method's check 1 (C11): it sends check 1's one refusal `end`, with the result `remote`. `act` is an id of 16 lowercase hex digits that the service makes at random for the request. An act sends a `start` (`phase` `start`) and an `end` (`phase` `end`) with its `act`. A request that a check before the act refuses (C11, checks 1 to 7) is no act: it sends one `end` with its own `act` and no `start`, within the rate of the refusal ends (below). `scope` is the caller's scope, `repo` its session's `repo` in the last `set_sessions` (or `null`), `id`, `name` and `origin` are the credential's (`null` for a refusal by check 1 or 2, which names no credential), and `at` is the time in UTC (ISO 8601). An `end` also has `result` (C11's result), `ms` (the time in milliseconds), `blocked` and `guarded` (the number of requests that the act's block and its guard stopped), and `stopped_now` (`true` when the act's result stopped the credential: C11's lockout guard). A refusal's `end` that the service sends after refusal ends of the same scope that it did not send also has `dropped`, their number (the rate of the refusal ends, below).",
  "The rate of the refusal ends (PR #112's open point 11; the daemon lead's rule). The service sends at most 10 `end` events with no `start` (refusal ends) for one scope in any 60 s. It sends no further refusal end of that scope, and it counts each one that it does not send. The next refusal end of the scope that it sends after such ones carries `dropped`, their number, and it sends that one only when at least 60 s have passed since its last refusal end of the scope; the count then starts again. Each scope has its own rate, an act's `start` and `end` are outside it, and each refused request still gets its answer and its log line. The vectors' `refusalRate` gives a run of refusals and the ends that go.",
  "No host of a blocked request. No event, prompt or log line names the host of a request that the act's block or its guard stopped, because a host that the page chooses can carry the password. A block of the list rules (C4, C5) in an act tab or its popups makes no blocked-site prompt, no `prompt` event and no blocked report that names its host: the service counts it in the act's `blocked`.",
  "What the daemon does with them. The live view sends no frame and plays no input from a `start` to the `end` with the same `act`, or for 60 s after a `start` with no such `end`. An `end` whose `act` had no `start` ends no blank. An `end` with the result `locked` gives the operator one Web Push, at most one in an hour. An `end` with `stopped_now` `true` shows the credential as stopped in the Browser pane. The daemon keeps the last 200 acts (a `start` with its `end`) and, apart from them, the last 50 refusals (an `end` with no `start`) in its own state, and the Browser pane shows the last 20 of each credential.",
  "The status. `sign_ins` in `status` is `{\"state\",\"records\",\"acts\",\"pane_key\",\"stopped\",\"unprotected\"}`: the state, the number of records of the last `sign_ins`, the number of acts that started since the service's start (a refusal by a check before the act is no act), the pane key's public half (standard base64), the ids of the stopped credentials (a list, empty when none), and the reason of a protection that does not hold (`dumpable` or `signal`: the protections, above), or `null` while both hold. It names no name and no origin of a credential. On the Mac only (board ab-v16.97.15) it has two more keys: `taskport_shared_s`, the shared timeout in seconds (0 or more) of the right `system.privilege.taskport` by the last read that the service could parse (the protections, above), or `null` when that right is not shared, has no such timeout, or no read could be parsed; and `act_window`, `\"on_screen\"`: the act window is on the screen for the act's seconds (C11, the sign-in act). The Browser pane on the Mac says both: lock the stored sign-ins before the password at a debugger's prompt (Developer Tools Access) and keep them locked for that timeout after it; and each stored sign-in shows one Chrome window with no focus for the act's seconds. A status with no `act_window` (Linux) has the act window off the screen.",
  "The daemon's part. The daemon applies an operator act of the stored sign-ins only with the gateway's field (provenance, above), and it logs each one with its user, the op, and the credential's id and name. It takes an offer's source from its walk of the offer command's peer pid (`SO_PEERCRED`) to its session, never from a field of the request, and it sends the offer with `kind: token`. It checks the service before its hello (who connects, above), so only the real service gets a seal.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The daemon's part of the agent's edits (the feature `sign_ins_agent`; the daemon lead's work, not in this repository). The daemon fills the `scope` of `sign_in_fix` and `sign_in_agent_seal` from its walk of the command's peer pid to its session, as it takes an offer's source, never from an agent's argument, and it sends both with `kind: token`. Its store command reads the two values from its standard input. When a fix gets `this change needs the operator's approval`, the daemon can ask the operator, and the operator's one click sends `sign_in_reseal` with `kind: operator` and the fix's `record`. Before the click the daemon shows the operator the old and the new `name`, the old and the new `origin`, the old and the new `send_to`, and the mark before and after. After each `sign_in_fix` that seals a record, as after each agent's seal, the daemon tells the operator (a notice and a push) with the session that did it, and the Browser pane shows a record of an agent's seal as stored by its `agent.scope`, with Remove.",
  // The agent's edits (the operator's two requests of 2026-12-03; the feature sign_ins_agent).
  "The rename of an operator's record. An agent that renamed an operator's record (for example `bank` to `bank-old`) could then store its own values under the old name with an agent's seal, so that each later use of that name types the agent's values: a sign-in to the agent's own account on the real site. So a fix that gives a record whose `by` is not `\"agent\"` a new name gets `this change needs the operator's approval`, and the operator's one click decides it; an agent renames the agent's records of its own session's repo freely, and the rename of an agent's record of another repo needs the operator too (the same swap across repos). The daemon's notice after each fix and each agent's seal stays.",
  "The session's repo. The sign-in act takes the caller's scope from the walk, and the scope's list from its session's `repo` in the last `set_sessions`. With the answer Q2 b it needs no other field of `set_sessions`, and no `repo_key` (the token design, section 11).",
  "The log. No log line of either side holds a username, a password, a passphrase, a wrapped key (the `wrapped` part of `key.json`), a sealed record, a pane's seal, a form value, a page's text, a URL path or a query. The service logs each op of the stored sign-ins with its provenance and the credential's id and name (for `sign_in_fix` and `sign_in_agent_seal` also the `scope`), and one line for each request of the sign-in act's method (C11).",
];

test("C12's part on the stored sign-ins holds exactly its sentences, after the part of stage 1c and before the event stream", () => {
  const p = part(C12, STORE_HEADING);
  // The Mac profiles design, part 3: the items as part 3's TRAVEL changed them.
  const items = STORE_ITEMS.map(travelNow);
  for (const s of items) assert.ok(says(p, s), `C12 says: ${s}`);
  assert.equal(clean(p), items.join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${STORE_HEADING}`);
  assert.ok(C12.indexOf("**The lists, the scopes, the prompts and the sign-ins (stage 1c).**") < at && at < C12.indexOf("**The event stream (service to daemon; the daemon lead's C8).**"), "the part's place");
  // Each error of the store is in the part, once, as a code span; and each code span holds no line break (C12 names its texts whole).
  for (const e of [...STORE_ERRORS, ...USERNAME_ERRORS, RECORD_ERROR, UNPROTECTED_ERROR]) assert.ok(p.includes("`" + e + "`"), `the part names ${e} whole, as a code span`);
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/\/home\//.test(p), "no box path");
});

test("C12 states the stored sign-ins in its other parts: the field rules, the events' rows, the status key, the fake's rules and the vectors", () => {
  sayAll(C12, [
    "| `sign_in` | `phase` (`start` or `end`), `act`, `scope`, `repo`, `id`, `name`, `origin`, `at`; for `end` also `result`, `ms`, `blocked`, `guarded` and `stopped_now`, and `dropped` on a refusal's `end` after ends of its scope that the rate did not send; never a username, a password, a form value, a URL path or the host of a blocked request |",
    "| `sign_ins` | `state` (`none`, `locked` or `open`), `pane_key` (the pane key's public half) |",
  ]);
  sayAll(part(C12, "The fake service (`--fake`; the daemon lead's C10)."), [
    "Its stored sign-ins (the feature `sign_ins`; the vectors' `state.sign_ins`). The fake opens no seal, makes no key and seals nothing, so it checks no binding and no seal's time on its own clock.",
    "It follows the rules of the state, of the errors, of the names and ids and of the fields that the service seals (the stored sign-ins, above), and the rules of the form of `rid` and `at`, of an `at` that is no real time and of a `rid` that it keeps (until the seal's `at` is more than 120 s in the past by the fake's clock and at least 120 s have passed since it first saw the `rid`).",
    "`sign_ins_setup` answers the vectors' `key`, and `sign_ins_rekey` their `rekeyed`. `sign_ins_unlock` opens the store, except with a seal whose `text` is the vectors' `wrong_passphrase`, which gets `the passphrase does not open the store` 2 s after the op's turn began, as the service answers it. The fake keeps the service's queue: one `sign_ins_setup`, `sign_ins_unlock` or `sign_ins_rekey` at a time, at most two that wait, and `the store is busy; try again` at once for one more.",
    "A seal whose `text` is the vectors' `short_passphrase` or `short_rekey` stands for a new passphrase of fewer than 16 characters (`short_rekey` in `sign_ins_rekey`, with an old passphrase that does not open the store), and a seal whose `text` is the vectors' `stale_seal` stands for a seal more than 120 s from the service's clock: the fake takes no `rid` of it, as the service takes none of a seal that its time refuses.",
    "`sign_in_seal`, `sign_in_reseal`, `sign_in_fix` and `sign_in_agent_seal` answer the fields that the service seals and the vectors' `sealed`. `sign_in_fix` and `sign_in_agent_seal` take the session and its repo from the fake's last `set_sessions`, and the session's list from the fake's lists as the service does: the list `no-repo` for a session with no repo, the list of its repo as the service lowercases it, no list for a repo that it cannot read, and no list for a scope that two sessions share. A record of a `sign_ins` does not open in the fake only for its `gen` (lower than the highest, or not a whole number of 1 or more) or its removed `id`, and the record that an agent's seal replaces also for an `origin` that breaks the rules of `record`.",
    "The fake runs no act, so its `status` gives `acts` 0 and `stopped` `[]`. With `--unprotected dumpable` or `--unprotected signal`, it answers as a process where that protection does not hold (the vectors' `unprotected`).",
    "Each change of the state sends a `sign_ins` event with the vectors' `pane_key`.",
  ]);
  assert.ok(!says(C12, "so it checks no passphrase's length, no seal's time and no binding"), "the fake's vectors show the passphrase's length and a seal's time (review-112)");
  // Board ab-v16.97.2: the old sentences are gone.
  assert.ok(!says(C12, "and the rules of the form of `rid` and `at` and of a `rid` that it saw.") && !says(C12, "(each on a new fake with `--unprotected`), and its") && !says(C12, "(`maxmem` 256 MiB)") && !says(C12, "an offer with an `id` that the last `sign_ins` holds gets"), "the old sentences of board ab-v16.97.2's changes");
  // review-118b: the old sentences of the last change are gone.
  assert.ok(!says(C12, "which gets `the passphrase does not open the store` at once") && !says(C12, "A `sign_ins_lock` that comes while a `sign_ins_setup`, `sign_ins_unlock` or `sign_ins_rekey` derives its key wins"), "the old sentences of review-118b's change");
  // review-118: the old sentences of the fix round are gone.
  assert.ok(!says(C12, "a seal whose `rid` the service saw in the last 120 s") && !says(C12, "2 s after the request.") && !says(C12, "an ephemeral X25519 key, the shared secret with the store's public half, HKDF-SHA256 to a 32-byte key,") && !says(C12, "which ends in spaces up to a multiple of 256 bytes") && !says(C12, "of a `rid` that it saw."), "the old sentences of review-118's fix round");
  sayAll(part(C12, "The vectors."), [
    "Its `state.sign_ins` holds the fake values of the stored sign-ins, its `unprotected` the cases of a protection that does not hold (each on a new fake with `--unprotected` and the case's `reason`; in the case where both protections fail the `reason` is `dumpable`, which comes first), with seals that the service refuses for their form, so the protections come before the pane's seal, and its `signInScan` the canaries of the scan: no line of the vectors holds a canary in one of the forms of the sign-in act's guard (C11), and only the lines that the stored sign-ins name hold a seal.",
    "Each pane's seal of its lines is a seal that agentwatch's `screen-seal.js` (`sealPayload`) made with fixed test keys, to the test pane key of `paneSeal`, whose private half is a test value; `paneSeal` also holds one seal with its binding, the binding's bytes, its test keys and its payload, for the tests of both sides.",
    "The real service gives each line of the stored sign-ins its answer too, except the values that it makes from new random bytes (the `key` of `sign_ins_setup` and `sign_ins_rekey`, and the `sealed` of `sign_in_seal` and `sign_in_reseal`): the daemon writes the service's own answers, so a test sends them in the later `sign_ins` in place of the vectors' `key`, `rekeyed` and `sealed`. Its `busy` holds the case of a full queue, on a new fake or service: its `first` lines run in their order, each after its answer; then its `pipelined` lines go in one write, and `order` gives their ids in the order of their answers (the last line gets `the store is busy; try again` first).",
  ]);
  // The fake's hello has the feature (the vectors' hello of --fake).
  assert.ok(control.hellos.some((h: any) => h.line.commit === null && h.line.features.join() === "fake,mcp_token,remote_scopes,sign_ins,sign_ins_agent,repo_profiles,starts_held,sign_ins_username,programs"), "the fake's hello has fake, mcp_token, remote_scopes, sign_ins and sign_ins_agent (and sign_ins_username and programs)");
  assert.ok(control.hellos.some((h: any) => h.line.side === "service" && !h.line.features.includes("sign_ins")), "a service hello with no sign_ins");
});

const has1 = (f: (v: any) => boolean) => [...control.requests, ...control.badRequests].some(f);
test("each op of the stored sign-ins has a vector with fake values and its answer, a vector of a refused kind, and each error of the store a vector", () => {
  for (const op of SIGN_IN_OPS) {
    assert.ok(has1((v) => v.req.op === op && v.res.ok), `${op}: a good request`);
    assert.ok(has1((v) => v.req.op === op && ["not the operator", "bad request"].includes(v.res.error) && v.req.by && !(op === "sign_in_seal" && v.req.offer === true ? OFFER : OPS[op].kinds!).includes(v.req.by.kind)), `${op}: a refused kind`);
  }
  // The busy text has its vector in `busy` (a full queue needs lines in one write).
  const inBusy = (e: string) => (control.busy?.pipelined ?? []).some((v: any) => v.res.error === e);
  for (const e of STORE_ERRORS) assert.ok(has1((v) => v.res.error === e) || inBusy(e), `a vector of ${e}`);
  // review-112: the passphrase's 16 characters (also before the old passphrase of a rekey), a seal more than 120 s old,
  // a rid and an at of the wrong form, a key with no public or no wrapped, the names and ids, and Start again.
  const S = control.state.sign_ins;
  for (const [op, text] of [["sign_ins_setup", S.short_passphrase], ["sign_ins_rekey", S.short_rekey]]) assert.ok(has1((v) => v.req.op === op && v.req.sealed?.text === text && v.res.error === "the passphrase has fewer than 16 characters"), `${op}: fewer than 16 characters`);
  const stale = control.requests.find((v: any) => v.req.sealed?.text === S.stale_seal);
  assert.ok(stale && stale.res.error === "the sealed value cannot be opened", "a seal more than 120 s old");
  assert.ok(control.requests.filter((v: any) => isObj(v.req.sealed) && AT.test(v.req.sealed.at) && realTime(v.req.sealed.at) && v !== stale).every((v: any) => Date.parse(v.req.sealed.at) - Date.parse(stale.req.sealed.at) > 120_000), "the stale seal's at is more than 120 s before the others");
  assert.ok(has1((v) => isObj(v.req.sealed) && !RID.test(v.req.sealed.rid) && v.res.error === "the sealed value cannot be opened"), "a rid of the wrong form");
  assert.ok(has1((v) => isObj(v.req.sealed) && RID.test(v.req.sealed.rid) && !AT.test(v.req.sealed.at) && v.res.error === "the sealed value cannot be opened"), "an at of the wrong form");
  assert.ok(has1((v) => v.req.op === "sign_ins" && isObj(v.req.key) && !Object.hasOwn(v.req.key, "public")), "a key with no public");
  assert.ok(has1((v) => v.req.op === "sign_ins" && isObj(v.req.key) && !Object.hasOwn(v.req.key, "wrapped")), "a key with no wrapped");
  assert.ok(has1((v) => v.req.op === "sign_in_seal" && v.req.offer === false && v.res.error === "another stored sign-in has this name") && has1((v) => v.req.op === "sign_in_reseal" && v.res.error === "another stored sign-in has this name"), "a name in use: a seal and a reseal");
  assert.ok(has1((v) => v.req.op === "sign_in_seal" && v.req.offer === true && v.res.error === "an offer needs a new id"), "an offer with the id of a credential");
  assert.ok(has1((v) => v.req.op === "sign_in_start_again" && v.res.ok) && has1((v) => v.req.op === "sign_in_start_again" && v.res.error === "there is no stored sign-in with this id") && has1((v) => v.req.op === "sign_in_start_again" && v.res.error === "the stored sign-ins have no snapshot yet"), "Start again: a credential, no such id, no snapshot");
  assert.ok(has1((v) => v.req.op === "sign_in_start_again" && typeof v.req.credential === "string" && v.res.error === "bad request"), "Start again: a credential of the wrong form");
  assert.ok(has1((v) => v.req.op === "sign_in_start_again" && !Object.hasOwn(v.req, "credential") && v.res.error === "bad request"), "Start again: no credential field (review-112b)");
  for (const f of ["id", "name", "origin", "path", "send_to"]) assert.ok(has1((v) => v.res.error === recordError(f)), `a vector of the rule of ${f}`);
  assert.ok(has1((v) => v.req.op === "sign_in_reseal" && /[^\x20-\x7e]/.test(v.req.record?.path ?? "") && v.res.error === recordError("path")), "a reseal's path outside printable ASCII (review-118 note 8)");
  // The offer (Q3 b): sealed by "offer", approved false and send_to [origin], whatever the request holds.
  const offer = control.requests.find((v: any) => v.req.op === "sign_in_seal" && v.req.offer === true && v.res.ok);
  assert.ok(offer, "a good offer");
  assert.ok(offer.req.by.kind === "token" && offer.req.record.send_to.length > 1 && offer.req.record.approved === true && offer.req.record.by === "operator" && Array.isArray(offer.req.record.repos), "the offer's request holds other values");
  assert.deepEqual([offer.res.data.record.by, offer.res.data.record.approved, offer.res.data.record.send_to, offer.res.data.record.repos], ["offer", false, [offer.req.record.origin], null], "the offer's seal");
  // The approval of the offer: sign_in_reseal keeps its by, seals approved true and gen + 1.
  const approval = control.requests.find((v: any) => v.req.op === "sign_in_reseal" && v.res.ok && v.req.record.id === offer.req.record.id);
  assert.ok(approval && approval.res.data.record.by === "offer" && approval.res.data.record.approved === true && approval.res.data.record.gen === offer.res.data.record.gen + 1, "the approval is in the seal");
  // Q2 b: every record that the service seals has repos null, and so does each record file of a snapshot (R3). A record of
  // only its id is agentwatch's placeholder for a file that the daemon cannot read (board ab-v16.97.11), no record file.
  for (const v of control.requests.filter((x: any) => x.req.op === "sign_ins")) for (const r of v.req.records) if (keysOf(r).join() !== "id") assert.equal(r.repos, null, `${v.req.id}: a record file with repos null`);
  assert.ok(control.requests.some((v: any) => v.req.op === "sign_ins" && v.req.records.some((r: any) => keysOf(r).join() === "id")), "a record of only its id");
  for (const v of control.requests.filter((x: any) => x.res.ok && x.res.data?.record)) assert.equal(v.res.data.record.repos, null, `${v.req.id}: repos null`);
  // The order of the checks: the snapshot before the state, and the rules of record before the snapshot.
  const first = control.requests.findIndex((v: any) => v.req.op === "sign_ins");
  assert.ok(control.requests.slice(0, first).some((v: any) => SIGN_IN_OPS.includes(v.req.op) && v.res.error === "the stored sign-ins have no snapshot yet"), "an op before the first snapshot");
  // The generation, the removed id, the KDF bounds and the replay each have their case.
  assert.ok(control.requests.some((v: any) => v.req.op === "sign_ins" && v.req.key !== null && !kdfFits(v.req.key)), "a key outside the KDF bounds");
  assert.ok(control.requests.some((v: any) => v.req.op === "sign_ins" && v.req.records.some((r: any) => control.requests.some((w: any) => w.req.op === "sign_ins" && w.req.records.some((q: any) => q.id === r.id && q.gen > r.gen)))), "an old copy of a record");
  const rids = control.requests.filter((v: any) => v.req.sealed).map((v: any) => v.req.sealed.rid);
  assert.ok(rids.some((r: string, i: number) => rids.indexOf(r) !== i), "a replayed rid");
  // Each pane's seal of the vectors has the form of C12: aw1: text, a sender key, a rid and a time (except the seals of
  // the wrong form, which the service cannot open).
  for (const v of [...control.requests, ...control.badRequests].filter((x: any) => isObj(x.req.sealed) && typeof x.req.sealed.rid === "string" && RID.test(x.req.sealed.rid) && AT.test(x.req.sealed.at))) {
    assert.match(v.req.sealed.text, /^aw1:[A-Za-z0-9_-]+$/, v.req.id);
    assert.match(v.req.sealed.rid, /^[A-Za-z0-9_-]{22,64}$/, v.req.id);
    assert.match(v.req.sealed.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/, v.req.id);
    assert.equal(Buffer.from(v.req.sealed.sender, "base64").length, 32, v.req.id);
  }
});

// The agent's edits (C12, the feature sign_ins_agent): the vectors' signInsAgent run on a new fake or service, by the
// reference of C12's rules.
test("the vectors' signInsAgent follow C12's agent's edits: each line gets the reference's answer, each op has a good line and a refused kind, each error of the edits a line, an id off the session's list gets the answer of an unknown id, and a service without the feature answers unsupported", () => {
  const A = control.signInsAgent;
  assert.equal(A.feature, "sign_ins_agent");
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "The feature name `sign_ins_agent` (the operator's two requests of 2026-12-03) joins that list too"), "C12 names the feature");
  assert.ok(!says(C12, "a change of the origin needs a new seal of the password"), "the old error of sign_in_reseal is gone");
  const st = newStore();
  const ids = new Set<string>();
  const seen = new Set<string>();
  for (const { note, req, res } of A.requests) {
    assert.ok(typeof req.id === "string" && !ids.has(req.id), `${note}: a unique id`);
    ids.add(req.id);
    assert.equal(res.id, req.id, note);
    const held = st.snap?.records.find((x: any) => x.id === req.record?.id);
    if (req.op === "sign_in_fix" && !held && res.error === "there is no stored sign-in with this id") seen.add("an unknown id");
    if (req.op === "sign_in_fix" && held && res.error === "there is no stored sign-in with this id") seen.add(listCovers(st.sessions.get(req.scope) ?? null, new URL(held.origin).hostname) ? "a send_to host off the list" : "an id off the list");
    if (req.op === "sign_in_fix" && held?.by === "agent" && res.ok && req.record.send_to.some((o: string) => !held.send_to.includes(o))) seen.add("a fix that adds to an agent's send_to");
    if (req.op === "sign_in_reseal" && held?.by === "agent" && req.record.agent_typing === true && res.ok) seen.add("the operator's reseal of an agent's record with the mark");
    if (req.op === "sign_in_reseal" && held && held.origin !== req.record.origin && res.ok) seen.add("a reseal that changes the origin");
    if (req.op === "sign_in_agent_seal" && held && res.ok) seen.add("a re-store of the same repo's agent record");
    if (req.op === "sign_in_agent_seal" && held?.by === "operator" && res.error === "an agent cannot replace this stored sign-in") seen.add("a store over an operator's record");
    if (req.op === "sign_in_agent_seal" && held?.by === "agent" && res.error === "an agent cannot replace this stored sign-in") seen.add("a store over another repo's agent record");
    // The list check of the new origin gives the same text.
    if (req.op === "sign_in_agent_seal" && held?.by === "agent" && res.error === "the session's list does not cover the stored sign-in's host" && st.sessions.has(req.scope)) {
      const repo = st.sessions.get(req.scope)!;
      if (originFits(req.record.origin) && listCovers(repo, new URL(req.record.origin).hostname) && isObj(held.agent) && held.agent.repo === (repo === null ? null : repo.toLowerCase()) && opens(st, held) && originFits(held.origin) && !listCovers(repo, new URL(held.origin).hostname)) seen.add("a store over its repo's agent record off the list");
    }
    if (req.op === "sign_in_fix" && !st.sessions.has(req.scope) && control.signInsAgent.requests.some((v: any) => v.req.op === "session_ended" && v.req.scope === req.scope) && res.error === "no such session") seen.add("a session that ended");
    let error = serviceError(req, { ...control.state, scopes: new Set(st.sessions.keys()) });
    if (error === null && [...SIGN_IN_OPS, ...AGENT_OPS].includes(req.op)) {
      const a = storeAnswer(req, st, control.state.sign_ins);
      if ("error" in a) error = a.error;
      else assert.deepEqual(res.data, a.data, `${note}: the data of C12's rules`);
    }
    assert.equal(error, res.ok ? null : res.error, note);
    if (!res.ok) assert.ok([...ERRORS, ...STORE_ERRORS, ...AGENT_ERRORS].includes(res.error), `${note}: an error of C12`);
    if (res.ok && req.op === "set_sessions") st.sessions = new Map(req.sessions.map((x: any) => [x.scope, x.repo]));
    if (res.ok && req.op === "session_ended") st.sessions.delete(req.scope);
  }
  assert.deepEqual([...seen].sort(), ["a fix that adds to an agent's send_to", "a re-store of the same repo's agent record", "a reseal that changes the origin", "a send_to host off the list", "a session that ended", "a store over an operator's record", "a store over another repo's agent record", "a store over its repo's agent record off the list", "an id off the list", "an unknown id", "the operator's reseal of an agent's record with the mark"]);
  const lines = A.requests;
  for (const op of AGENT_OPS) {
    assert.ok(lines.some((v: any) => v.req.op === op && v.res.ok), `${op}: a good line`);
    assert.ok(lines.some((v: any) => v.req.op === op && v.req.by.kind !== "token" && v.res.error === "bad request"), `${op}: a refused kind`);
    assert.ok(lines.some((v: any) => v.req.op === op && v.res.error === "no such session"), `${op} or the fix: a scope that is no session`);
  }
  for (const e of AGENT_ERRORS) assert.ok(lines.some((v: any) => v.res.error === e), `a line of ${e}`);
  assert.ok(lines.some((v: any) => v.req.op === "sign_in_fix" && !scope(v.req.scope) && v.res.error === "bad request"), "a remote scope breaks the scope pattern");
  // The daemon lead's change: sign_in_fix never names the list's text; only sign_in_agent_seal does.
  assert.ok(lines.filter((v: any) => v.res.error === "the session's list does not cover the stored sign-in's host").every((v: any) => v.req.op === "sign_in_agent_seal"));
  // What an agent's seal seals, whatever the request holds.
  const stored = lines.find((v: any) => v.req.op === "sign_in_agent_seal" && v.res.ok && v.req.record.send_to.length > 1);
  assert.ok(stored && stored.req.record.agent_typing === false && stored.req.record.by === "operator", "the request holds other values");
  assert.deepEqual([stored.res.data.record.by, stored.res.data.record.approved, stored.res.data.record.agent_typing, stored.res.data.record.send_to, stored.res.data.record.agent], ["agent", true, true, [stored.req.record.origin], { repo: "owner/repo", scope: stored.req.scope }]);
  // A service without the feature.
  assert.deepEqual(A.withoutFeature.map((v: any) => v.req.op), AGENT_OPS);
  for (const v of A.withoutFeature) assert.equal(v.res.error, "unsupported", v.note);
});

// The username fix (C12, the feature sign_ins_username): the vectors' signInsUsername run on a new fake or service, by the
// reference of C12's rules with the fake's values (the fake's fix of a record, its stand-in shown seal and sealed parts).
const USERNAME_TEXTS = {
  hello: "The feature name `sign_ins_username` (the operator's request: an agent corrects the username of a stored sign-in, and the password stays; the daemon lead's proposal, which the agent-browser lead agreed) joins that list too: the ops `sign_in_username_fix` (an agent proposes a new username), `sign_in_username_show` (the operator's card shows it) and `sign_in_username_approve` (the operator's one click writes it) (the username fix, in the stored sign-ins, below). The service's hello has it with `sign_ins`, on Linux and on the Mac. A run fixes it at its start, so `agent-browser service --hello` lists it too, with `sign_ins`.",
  provenance: "With the feature `sign_ins_username`, `kind: token` is also the kind of an agent's proposal of a new username (`sign_in_username_fix`): the service applies it only with `kind: token`, and another kind gets `bad request`. `sign_in_username_show` and `sign_in_username_approve` are operator acts: the service applies them only with `kind: operator`, and another kind gets `not the operator`.",
  fake: "Its username fixes (the feature `sign_ins_username`; the username fix, above). Its hello also has the feature `sign_ins_username`. The fake opens no seal and seals nothing: a pane's seal whose `text` is the vectors' `empty_username`, `long_username`, `control_username` or `space_username` stands for such a new username, and each other seal that passes the fake's rules of `rid` and `at` stands for a new username that its rules take. Its `sign_in_username_fix` takes the session, its repo and its list as its `sign_in_fix` does, and answers its own fix of that record, for any record: `id` is `u-` and the first 16 hex digits of the SHA-256 of `fake username fix <credential> <gen> <scope>` (the record's id, its `gen` and the request's `scope`), `expires` is `state.sign_ins.fix_expires` (far in the future), and `sealed` is `state.sign_ins.fix_sealed`. Its `sign_in_username_show` answers the vectors' `shown`, and its `sign_in_username_approve` answers the fields that the service seals and the vectors' `sealed`. A fix opens in the fake only when it is the fake's own fix of its `credential`, `gen` and `scope`, unchanged (its keys can come in any order). So the vectors' fixes are exactly the fake's fixes. The fake follows the other rules of the username fix: the checks of a fix and the order of the checks.",
};
/** The fake's fix of a record (the vectors' fixes): its id from the credential, the gen and the scope, and the stand-ins. */
const fakeFixOf = (credential: string, gen: number, scope: string) => ({ v: 1, id: `u-${createHash("sha256").update(`fake username fix ${credential} ${gen} ${scope}`).digest("hex").slice(0, 16)}`, credential, gen, scope, expires: control.state.sign_ins.fix_expires, sealed: control.state.sign_ins.fix_sealed });

test("the vectors' signInsUsername follow C12's username fix: each line gets the reference's answer, each op has a good line and a refused kind, each error of the username fix a line, an id off the session's list gets the answer of an unknown id, and a service without the feature answers unsupported", () => {
  const U = control.signInsUsername;
  assert.equal(U.feature, "sign_ins_username");
  sayAll(C12, [USERNAME_TEXTS.hello, USERNAME_TEXTS.provenance]);
  assert.ok(says(part(C12, "The fake service (`--fake`; the daemon lead's C10)."), USERNAME_TEXTS.fake), "the fake's part");
  const S = { ...control.state.sign_ins, fixOf: fakeFixOf, clock: Date.parse("2026-11-10T20:00:00Z") };
  const st = newStore();
  const ids = new Set<string>();
  const seen = new Set<string>();
  for (const { note, req, res } of U.requests) {
    assert.ok(typeof req.id === "string" && !ids.has(req.id), `${note}: a unique id`);
    ids.add(req.id);
    assert.equal(res.id, req.id, note);
    const held = st.snap?.records.find((x: any) => x.id === req.credential);
    if (req.op === "sign_in_username_fix" && !held && res.error === "there is no stored sign-in with this id") seen.add(st.removed.has(req.credential) ? "a removed record" : "an unknown id");
    if (req.op === "sign_in_username_fix" && held && res.error === "there is no stored sign-in with this id") seen.add("an id off the list");
    if (req.op === "sign_in_username_approve" && res.error === "this username fix is gone") seen.add(st.removed.has(req.fix.credential) ? "the fix of a removed record" : "a second approval");
    if (req.op === "sign_in_username_fix" && res.error === "the sealed value cannot be opened") seen.add(req.sealed.text === control.state.sign_ins.stale_seal ? "a stale seal" : "a kept rid");
    let error = serviceError(req, { ...control.state, scopes: new Set(st.sessions.keys()) });
    if (error === null && [...SIGN_IN_OPS, ...USERNAME_OPS].includes(req.op)) {
      const a = storeAnswer(req, st, S);
      if ("error" in a) error = a.error;
      else assert.deepEqual(res.data, a.data, `${note}: the data of C12's rules`);
    }
    assert.equal(error, res.ok ? null : res.error, note);
    if (!res.ok) assert.ok([...ERRORS, ...STORE_ERRORS, ...AGENT_ERRORS, ...USERNAME_ERRORS].includes(res.error), `${note}: an error of C12`);
    if (res.ok && req.op === "set_sessions") st.sessions = new Map(req.sessions.map((x: any) => [x.scope, x.repo]));
  }
  for (const s of ["an unknown id", "an id off the list", "a removed record", "a second approval", "the fix of a removed record", "a stale seal", "a kept rid"]) assert.ok(seen.has(s), `a line of ${s}`);
  const lines = U.requests;
  for (const op of USERNAME_OPS) {
    assert.ok(lines.some((v: any) => v.req.op === op && v.res.ok), `${op}: a good line`);
    assert.ok(lines.some((v: any) => v.req.op === op && ["bad request", "not the operator"].includes(v.res.error)), `${op}: a refused kind`);
    assert.ok(lines.some((v: any) => v.req.op === op && v.res.error === "the store is locked"), `${op}: the store is locked`);
  }
  for (const e of [...USERNAME_ERRORS, "no such session", "the stored sign-in waits for the operator's approval", "the stored sign-ins have no snapshot yet", "the store is not set up"]) assert.ok(lines.some((v: any) => v.res.error === e), `a line of ${e}`);
  // The approval keeps the record's own fields, by and password (the vectors' record of the fix's record, at the next gen).
  const approved = lines.find((v: any) => v.req.op === "sign_in_username_approve" && v.res.ok);
  const before = lines.find((v: any) => v.req.op === "sign_in_seal" && v.res.ok && v.res.data.record.id === approved.res.data.record.id).res.data.record;
  assert.deepEqual(approved.res.data.record, { ...before, gen: before.gen + 1 }, "the record's own fields at the next gen");
  // Each line that sends an earlier fix names it, for the real service's own fix.
  for (const v of lines.filter((x: any) => x.fix_of)) {
    const from = lines.find((x: any) => x.req.id === v.fix_of);
    assert.ok(from?.res.ok && from.req.op === "sign_in_username_fix", `${v.req.id}: fix_of names a good fix`);
    assert.deepEqual(v.req.fix, { ...from.res.data.fix, ...(v.fix_change ?? {}) }, `${v.req.id}: the fix of ${v.fix_of}`);
  }
  assert.deepEqual(U.withoutFeature.map((v: any) => v.req.op), USERNAME_OPS);
  for (const v of U.withoutFeature) assert.equal(v.res.error, "unsupported", v.note);
});

test("the username fix's vectors: test/vectors/gen-sign-ins-username.mjs gives the committed control.json", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const gen = fileURLToPath(new URL("./vectors/gen-sign-ins-username.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [gen, "--print"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.deepEqual(JSON.parse(out), control, "the generator's file is the committed one");
  const boardId = /\b(ab|age)-[a-z0-9]{2,}(\.[0-9]+)*\b/;
  assert.doesNotMatch(readOr("test/vectors/gen-sign-ins-username.mjs"), boardId);
  assert.doesNotMatch(JSON.stringify(control.signInsUsername ?? null), boardId);
});

// The scans of the stored sign-ins: the canaries in the five forms of the guard (C11), and the places of the seals (C12).
const FORMS = (s: string) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1), Buffer.from(s).toString("base64"), Buffer.from(s).toString("base64url")];
const holdsCanary = (text: string, canaries: string[]) => canaries.some((c) => FORMS(c).some((f) => text.includes(f)));
const isPaneSeal = (o: unknown) => isObj(o) && keysOf(o).join() === "at,rid,sender,text";
const isSealedRecord = (o: unknown) => isObj(o) && keysOf(o).join() === "ct,epk,iv,tag";
const isWrapped = (o: unknown) => isObj(o) && keysOf(o).join() === "ct,iv,tag";
/** The paths of each object in x that matches. */
function places(x: unknown, match: (o: unknown) => boolean, at = ""): string[] {
  if (Array.isArray(x)) return x.flatMap((y, i) => places(y, match, `${at}[]`));
  if (!isObj(x)) return [];
  return [...(match(x) ? [at] : []), ...Object.entries(x).flatMap(([k, y]) => places(y, match, `${at}.${k}`))];
}
const FOUR = ["sign_ins_setup", "sign_ins_unlock", "sign_ins_rekey", "sign_in_seal", "sign_in_agent_seal", "sign_in_username_fix"];
/** Each seal in a line that C12 does not name for it (C12, the lines that hold a seal). */
function sealBreaks(v: { req: any; res: any }): string[] {
  const out: string[] = [];
  const want = (got: string[], ok: string[], what: string) => { for (const g of got) if (!ok.includes(g)) out.push(`${v.req.id}: ${what} at ${g}`); };
  want(places(v.req, isPaneSeal), FOUR.includes(v.req.op) ? [".sealed"] : [], "a pane's seal in the request");
  // C12, the username fix: a sealed fix in the fix's answer and in the requests of the show and the approval.
  want(places(v.req, isSealedRecord), v.req.op === "sign_ins" ? [".records[].sealed"] : ["sign_in_username_show", "sign_in_username_approve"].includes(v.req.op) ? [".fix.sealed"] : [], "a sealed record in the request");
  want(places(v.req, isWrapped), v.req.op === "sign_ins" ? [".key.wrapped"] : [], "a wrapped key in the request");
  want(places(v.res, isPaneSeal), v.req.op === "sign_in_username_show" ? [".data.shown"] : [], "a pane's seal in the answer");
  want(places(v.res, isSealedRecord), ["sign_in_seal", "sign_in_reseal", ...AGENT_OPS, "sign_in_username_approve"].includes(v.req.op) ? [".data.sealed"] : v.req.op === "sign_in_username_fix" ? [".data.fix.sealed"] : [], "a sealed record in the answer");
  want(places(v.res, isWrapped), ["sign_ins_setup", "sign_ins_rekey"].includes(v.req.op) ? [".data.key.wrapped"] : [], "a wrapped key in the answer");
  return out;
}

test("the stored sign-ins' scan: no line of the vectors holds a canary in one of its five forms, and only the lines that C12 names hold a seal; each scan finds its planted twin", () => {
  const scan = control.signInScan;
  assert.ok(isObj(scan) && strings(scan.canaries) && scan.canaries.length >= 3, "the canaries: a username, a password and a passphrase");
  const { signInScan, ...lines } = control;
  assert.equal(holdsCanary(JSON.stringify(lines), scan.canaries), false, "no line holds a canary");
  // The twin: a canary planted in an answer, in each of the five forms, is found.
  for (const c of scan.canaries) for (const f of FORMS(c)) assert.equal(holdsCanary(JSON.stringify({ ...lines, planted: { res: { data: { text: `x${f}x` } } } }), [c]), true, `the scan finds ${JSON.stringify(f)}`);
  // Open point 7 of PR #112: the unprotected cases' lines too.
  const all = [...control.requests, ...control.badRequests, ...control.unprotected.cases.flatMap((c: any) => c.requests), ...control.busy.first, ...control.busy.pipelined, ...control.signInsAgent.requests, ...control.signInsAgent.withoutFeature, ...control.signInsUsername.requests, ...control.signInsUsername.withoutFeature];
  assert.ok(all.some((v) => /^ag/.test(v.req.id) && v.req.op === "sign_in_agent_seal" && places(v.req, isPaneSeal).length > 0), "the scan reads the lines of the agent's edits");
  assert.ok(all.some((v) => /^un/.test(v.req.id) && v.req.op === "sign_in_username_show" && places(v.res, isPaneSeal).length > 0), "the scan reads the lines of the username fix");
  assert.ok(all.some((v) => /^u-/.test(v.req.id) && places(v.req, isPaneSeal).length > 0), "the scan reads the unprotected lines");
  for (const v of all) assert.deepEqual(sealBreaks(v), [], v.note);
  for (const { note, ev } of control.events) assert.deepEqual([...places(ev, isPaneSeal), ...places(ev, isSealedRecord), ...places(ev, isWrapped)], [], `${note}: no seal in an event`);
  // Each kind of seal is in the vectors where C12 names it, so the scan reads real lines.
  assert.ok(all.some((v) => places(v.req, isPaneSeal).length > 0) && all.some((v) => places(v.req, isSealedRecord).length > 0) && all.some((v) => places(v.res, isSealedRecord).length > 0) && all.some((v) => places(v.res, isWrapped).length > 0), "the vectors hold each kind of seal");
  // The twin: a pane's seal in a lock, a sealed record in a status answer and a wrapped key in a seal's answer are found.
  const seal = all.find((v) => v.req.op === "sign_ins_unlock" && isPaneSeal(v.req.sealed))!.req.sealed;
  assert.notDeepEqual(sealBreaks({ req: { id: "t1", op: "sign_ins_lock", by: {}, sealed: seal }, res: { data: {} } }), [], "a pane's seal in a lock");
  assert.notDeepEqual(sealBreaks({ req: { id: "t2", op: "status", by: {} }, res: { data: { x: control.state.sign_ins.sealed } } }), [], "a sealed record in a status");
  assert.notDeepEqual(sealBreaks({ req: { id: "t3", op: "sign_in_seal", by: {}, sealed: seal }, res: { data: { key: control.state.sign_ins.key } } }), [], "a wrapped key in a seal's answer");
});

// The daemon lead's condition of review-118b: the bound of the queue, with its own vectors (lines in one write).
test("the vectors' busy: a full queue on a new fake or service: three unlocks wait behind a running one with a passphrase that does not open the key, and the last gets the busy text first, at once", () => {
  const b = control.busy;
  assert.ok(isObj(b) && Array.isArray(b.first) && Array.isArray(b.pipelined) && Array.isArray(b.order), "first, pipelined and order");
  assert.deepEqual(b.first.map((v: any) => v.req.op), ["sign_ins", "sign_ins_setup", "sign_ins", "sign_ins_lock"]);
  assert.deepEqual(b.pipelined.map((v: any) => v.req.op), ["sign_ins_unlock", "sign_ins_unlock", "sign_ins_unlock", "sign_ins_unlock"]);
  assert.equal(b.pipelined[0].req.sealed.text, control.state.sign_ins.wrong_passphrase, "the running one: the vectors' wrong passphrase, which waits 2 s");
  assert.equal(b.pipelined[0].res.error, "the passphrase does not open the store");
  assert.deepEqual(b.pipelined.slice(1, 3).map((v: any) => v.res), b.pipelined.slice(1, 3).map((v: any) => ({ t: "res", id: v.req.id, ok: true, data: {} })), "the two that wait open the store, then find it open");
  assert.deepEqual(b.pipelined[3].res, { t: "res", id: b.pipelined[3].req.id, ok: false, error: "the store is busy; try again" });
  assert.deepEqual(b.order, [b.pipelined[3].req.id, ...b.pipelined.slice(0, 3).map((v: any) => v.req.id)], "the busy answer comes first");
  // The reference, line by line: the first lines and the order of the others' checks (the busy line has none).
  const store = newStore();
  for (const v of b.first) { const a = storeAnswer(v.req, store, control.state.sign_ins); assert.deepEqual("error" in a ? { t: "res", id: v.req.id, ok: false, error: a.error } : { t: "res", id: v.req.id, ok: true, data: a.data }, v.res, v.note); }
  for (const v of b.pipelined.slice(0, 3)) { const a = storeAnswer(v.req, store, control.state.sign_ins); assert.deepEqual("error" in a ? a.error : null, v.res.ok ? null : v.res.error, v.note); }
  assert.equal(new Set([...b.first, ...b.pipelined].map((v: any) => v.req.id)).size, 8, "unique ids");
  assert.ok(says(part(C12, "The vectors."), "Its `busy` holds the case of a full queue"), "C12 names them");
});

// Board ab-v16.97.2 (open point 1 of PR #112): the shared vector of a real seal of agentwatch's screen-seal.js.
test("the vectors' paneSeal: the test pane key (its private half a test value, its public half the vectors' pane_key) and one seal of screen-seal.js with its binding, the binding's bytes of C12, its test keys and its payload", () => {
  const P = control.paneSeal;
  assert.ok(isObj(P) && P.note.startsWith("TEST keys and values only, never a real key or secret."), "named a test value");
  const label = (l: string) => createHash("sha256").update(`test, not a key: ${l}`).digest("hex");
  assert.equal(P.pane_secret_hex, label("the pane key of the stored sign-ins' vectors"), "the test pane key comes from its label");
  assert.equal(P.pane_key, control.state.sign_ins.pane_key);
  const v = P.vector;
  assert.deepEqual(keysOf(v), ["ephemeral_secret_hex", "fields", "info_hex", "payload", "purpose", "sealed", "sender_public_b64", "sender_secret_hex"]);
  assert.deepEqual([v.ephemeral_secret_hex, v.sender_secret_hex], [label("ephemeral paneSeal"), label("sender paneSeal")], "test keys from their labels");
  assert.equal(v.purpose, "browser-sign-in");
  assert.deepEqual(keysOf(v.fields), ["at", "id", "name", "offer", "op", "origin", "path", "rid", "send_to"], "the binding of sign_in_seal (C12), with the credential's id (board ab-v16.97.4)");
  assert.match(v.fields.id, /^c-[0-9a-f]{8}$/, "a credential's id");
  assert.ok(Object.values(v.fields).every((x) => typeof x === "string" && /^[\x20-\x7e]*$/.test(x as string)), "printable ASCII text");
  assert.equal(v.fields.send_to.split(" ").length, 2, "send_to: its origins joined with one space");
  // C12's bytes: agentwatch-browser-sign-in-v1, one NUL byte, the fields as JSON with sorted keys and no spaces.
  assert.equal(Buffer.from(v.info_hex, "hex").toString("latin1"), `agentwatch-browser-sign-in-v1\u0000{${keysOf(v.fields).map((n) => `${JSON.stringify(n)}:${JSON.stringify(v.fields[n])}`).join(",")}}`);
  assert.match(v.sealed, /^aw1:[A-Za-z0-9_-]+$/);
  assert.equal(Buffer.from(v.sealed.slice(4), "base64url").length, 32 + 32 + 256 + 16, "enc, the sender tag, the JSON padded to 256 bytes, the AEAD tag");
  assert.equal(Buffer.from(v.sender_public_b64, "base64").length, 32);
  assert.ok(/not-a-secret/.test(v.payload.password) && /[^\x00-\x7f]/.test(v.payload.password) && !holdsCanary(JSON.stringify(v), control.signInScan.canaries), "a test payload with UTF-8, and no canary");
});

// The results of the sign-in act: the codes of C11's table of what the agent sees.
function actResults(): string[] {
  const lines = C11.split("\n");
  const at = lines.indexOf("| The cause | The result | The text |");
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 2)) { if (!l.startsWith("| ")) break; out.push(spans(l.slice(2, -2).split(" | ")[1])[0]); }
  return out;
}

// The results of C11's checks before the act (the rows of its table whose cause names a check): a refusal, no act.
function checkResults(): string[] {
  const lines = C11.split("\n");
  const at = lines.indexOf("| The cause | The result | The text |");
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 2)) { if (!l.startsWith("| ")) break; const [cause, result] = l.slice(2, -2).split(" | "); if (/\(check \d\)/.test(cause)) out.push(spans(result)[0]); }
  return out;
}

test("the stored sign-ins' events: sign_in with its act id and phase, C11's result at its end (also an end with no start), counts and no host, and sign_ins with the state and the pane key; no event holds a value", () => {
  const results = actResults();
  const refusals = checkResults();
  assert.ok(results.includes("signed_in") && results.includes("locked"), "C11's results");
  // Check 7 gives `busy` three times: another act, a triggered job, and a PageFetch that holds the window.
  assert.deepEqual(refusals, ["remote", "not_ready", "no_such_name", "not_allowed", "locked", "cannot_open", "stopped", "hour_limit", "busy", "busy", "busy"], "the results of checks 1 to 7");
  const signIns = control.events.filter((v: any) => v.ev.ev === "sign_in").map((v: any) => v.ev);
  const starts = new Map<string, { id: string; scope: string }>(signIns.filter((e: any) => e.phase === "start").map((e: any) => [e.act, e]));
  for (const ev of signIns) {
    assert.ok(["start", "end"].includes(ev.phase), ev.phase);
    // review-112 B3: an act id of 16 lowercase hex digits in each phase.
    assert.match(ev.act, /^[0-9a-f]{16}$/, "the act id");
    const named = ev.id !== null;
    assert.ok(scope(ev.scope) && (ev.repo === null || typeof ev.repo === "string"), JSON.stringify(ev));
    assert.ok(named ? /^c-[0-9a-f]{8}$/.test(ev.id) && scope(ev.name) && originFits(ev.origin) : ev.name === null && ev.origin === null, `the credential, or null for each of its fields: ${JSON.stringify(ev)}`);
    assert.match(ev.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    if (ev.phase === "end") {
      assert.ok(results.includes(ev.result), `a result of C11: ${ev.result}`);
      // review-112 B1: counts, never a host.
      assert.ok(Number.isSafeInteger(ev.ms) && ev.ms >= 0 && Number.isSafeInteger(ev.blocked) && ev.blocked >= 0 && Number.isSafeInteger(ev.guarded) && ev.guarded >= 0, "the time and two counts");
      assert.equal(typeof ev.stopped_now, "boolean", "stopped_now");
      if (ev.stopped_now) assert.ok(["not_accepted", "timeout", "second_factor"].includes(ev.result), "only a result of the lockout guard stops a credential");
      const start = starts.get(ev.act);
      if (refusals.includes(ev.result)) assert.ok(!start, `${ev.result}: a refusal by a check is no act, so its act id has no start`);
      else assert.ok(start && start.id === ev.id && start.scope === ev.scope, `${ev.result}: the end of the start with its act id`);
      if (!named) assert.ok(["remote", "not_ready", "no_such_name"].includes(ev.result), `${ev.result}: only checks 1 and 2 name no credential`);
      // Open point 6 of PR #112: and an end of check 1 or 2 names none (R22 in both directions).
      if (["remote", "not_ready", "no_such_name"].includes(ev.result)) assert.ok(!named, `${ev.result}: a refusal by check 1 or 2 names no credential`);
      // review-112b: check 7 refuses only after its wait of at most 60 s for the act before it.
      if (ev.result === "busy") assert.ok(ev.ms >= 60_000, "busy: the end comes after the wait of 60 s");
    }
  }
  const ends = signIns.filter((e: any) => e.phase === "end");
  for (const s of starts.values()) assert.ok(ends.some((e: any) => e.act === (s as any).act), "each start has its end");
  assert.ok(ends.some((e: any) => e.result === "signed_in" && e.blocked > 0 && e.guarded > 0), "an end that counts requests of the block and of the guard");
  assert.ok(ends.some((e: any) => e.result === "locked" && !starts.has(e.act)), "a refusal at check 4: an end with no start");
  assert.ok(ends.some((e: any) => e.id === null && e.result === "no_such_name"), "a refusal at check 2: an end that names no credential");
  assert.ok(ends.some((e: any) => e.stopped_now === true), "an end that stops its credential");
  // A refusal with no start runs while an act of the same credential runs: only the act id tells them apart (B3).
  assert.ok(ends.some((e: any) => !starts.has(e.act) && [...starts.values()].some((s: any) => s.id === e.id && s.scope === e.scope)), "a refusal of the same credential and scope as an act");
  assert.ok(!/tracker\.example|"blocked":\[/.test(JSON.stringify(control.events)), "no event names a blocked host");
  for (const ev of control.events.filter((v: any) => v.ev.ev === "sign_ins").map((v: any) => v.ev)) {
    assert.ok(["none", "locked", "open"].includes(ev.state), ev.state);
    assert.equal(ev.pane_key, control.state.sign_ins.pane_key);
    assert.equal(Buffer.from(ev.pane_key, "base64").length, 32, "the pane key's public half: 32 bytes in standard base64");
  }
  assert.ok(!holdsCanary(JSON.stringify(control.events), control.signInScan?.canaries ?? ["\u0000"]), "no event holds a canary");
});

// Board ab-v16.97.15, part 2 (the store and the act on the Mac; the Mac design note's 7.4 sentences 5 to 8, the
// pane's key act_window; aw-lead's explicit OK of 2026-11-27 before the merge): each changed text of C12, old, then new.
// A new text that holds its old one adds a sentence. after9715 gives an older table's pinned text as C12 says it now.
const V16_97_15_C12: { why: string; old: string; text: string }[] = [
  { why: "sentence 5: the Mac's hello has sign_ins", old: "From stage 1e part 1 the service's hello on Linux has the feature `sign_ins`, also the hello of `agent-browser service --hello`. On the Mac its hello has no `sign_ins` until stage 4 (board ab-v16.97.14; C11, the sign-in act).", text: "From stage 1e part 1 the service's hello on Linux has the feature `sign_ins`, also the hello of `agent-browser service --hello`, and from stage 4 (board ab-v16.97.14) the Mac's hello has it too." },
  { why: "sentence 6: the protections on the Mac: the taskport right, the background reader, its age bound and its latch", old: "checks that its Node has no `get-task-allow` entitlement, that SIP is enabled and that DevToolsSecurity is disabled. Each later check reads DevToolsSecurity again, and after one read of enabled the protection does not hold until the service starts again. The check is DevToolsSecurity's state only: it is not measured whether a debugger of the same user can attach with no new prompt after the operator typed the password once (the right `system.privilege.taskport`, believed to be shared with a timeout). Until stage 4 (board ab-v16.97.14) the service on the Mac only logs this result: it has no store, and its status gives no dumpable reason. The Mac check of board ab-v16.97.14 reads `security authorizationdb read system.privilege.taskport` and records the result before the store turns on.", text: "checks that its Node has no `get-task-allow` entitlement, that SIP is enabled, that DevToolsSecurity is disabled and (board ab-v16.97.15) that the right `system.privilege.taskport` holds (`security authorizationdb read system.privilege.taskport`): with it a debugger of the same user gets no task port (`deny`), or needs the user's password, at each request or once with a shared timeout of at most 36000 s (10 hours: the right's default, which the Mac run of 2026-11-27 read). A check of the start that does not hold keeps `dumpable` until the service starts again. After the start a background reader reads DevToolsSecurity and the right again every 10 s, and no op and no `status` waits for it; `sign_ins_setup` and `sign_ins_unlock` wait for one fresh read first. The protection does not hold while the last read of either tool failed or came late (after 1.5 s), or while the last read is older than 25 s; the next read that holds clears it. A read of enabled, or a form of the right that does not hold, makes `dumpable` hold until the service starts again: a task port that a debugger took then stays good. Each reading that does not hold locks an open store at once: the state goes to `locked`, and the `sign_ins` event goes. Not seen, stated plainly: an enable, an attach and a disable within one period of 10 s; and the shared credential after the operator typed the password at a debugger's prompt: for the right's timeout a debugger of the same user can then attach with no new prompt, while DevToolsSecurity still reads disabled." },
  { why: "sentence 7 and the pane's key: the status's two Mac keys", old: "the protections, above), or `null` while both hold. It names no name and no origin of a credential.", text: "the protections, above), or `null` while both hold. It names no name and no origin of a credential. On the Mac only (board ab-v16.97.15) it has two more keys: `taskport_shared_s`, the shared timeout in seconds of the right `system.privilege.taskport` by the last read that the service could parse (the protections, above), or `null` when the right is not shared or no read could be parsed; and `act_window`, `\"on_screen\"`: the act window is on the screen for the act's seconds (C11, the sign-in act). The Browser pane on the Mac says both: lock the stored sign-ins before the password at a debugger's prompt (Developer Tools Access) and keep them locked for that timeout after it; and each stored sign-in shows one Chrome window with no focus for the act's seconds. A status with no `act_window` (Linux) has the act window off the screen." },
  { why: "the status's list: the Mac's two keys", old: "`sign_ins` is the stored sign-ins' state, `{\"state\",\"records\",\"acts\",\"pane_key\",\"stopped\",\"unprotected\"}` (the stored sign-ins, below).", text: "`sign_ins` is the stored sign-ins' state, `{\"state\",\"records\",\"acts\",\"pane_key\",\"stopped\",\"unprotected\"}`, on the Mac with `taskport_shared_s` and `act_window` too (the stored sign-ins, below)." },
  { why: "sentence 8: the access check's Mac sentence: the sign-in act needs incognito access", old: "and on the Mac, where neither PageFetch nor the sign-in act runs yet, \"PageFetch and the sign-in act need incognito access when they come to the Mac; a file input needs access to local files\".", text: "and on the Mac, where PageFetch does not run yet (board ab-v16.97.15), \"the sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; a file input needs access to local files\"." },
];
// The review's fix round of board ab-v16.97.15 (C1, M2, M3 and M4; aw-lead's explicit OK of 2026-11-27): each changed
// text of C12, old (V16_97_15_C12's or C12's before the round), then new.
const V16_97_15_R1: { why: string; old: string; text: string }[] = [
  { why: "M4: on the Mac a set-up or an unlock waits for its fresh read first (at most 2 s), so an answer comes within about 11 s", old: "Each op ends within about 3 s (two derivations with N = 2^18, or the 2 s of a passphrase that does not open the key), so an answer of these ops comes within about 9 s of its request, and the daemon waits 15 s for it.", text: "Each op ends within about 3 s (two derivations with N = 2^18, or the 2 s of a passphrase that does not open the key), so an answer of these ops comes within about 9 s of its request, and the daemon waits 15 s for it. On the Mac a `sign_ins_setup` or a `sign_ins_unlock` also waits for its fresh read first (the protections, below): at most 2 s from its request, while it waits for its turn, so there an answer comes within about 11 s." },
  { why: "M2: a form that the read does not state in full does not hold", old: "the Mac run of 2026-11-27 read). A check of the start that does not hold keeps `dumpable` until the service starts again.", text: "the Mac run of 2026-11-27 read). A form that the read does not state in full (no `shared` key, or a timeout below 0) does not hold. A check of the start that does not hold keeps `dumpable` until the service starts again." },
  { why: "C1: the set-up and the unlock also wait for each read that runs at their request", old: "`sign_ins_setup` and `sign_ins_unlock` wait for one fresh read first.", text: "`sign_ins_setup` and `sign_ins_unlock` wait for one fresh read first, and for each read that runs at their request." },
  { why: "M3: taskport_shared_s is 0 or more, null when the right is not shared or has no such timeout", old: "`taskport_shared_s`, the shared timeout in seconds of the right `system.privilege.taskport` by the last read that the service could parse (the protections, above), or `null` when the right is not shared or no read could be parsed;", text: "`taskport_shared_s`, the shared timeout in seconds (0 or more) of the right `system.privilege.taskport` by the last read that the service could parse (the protections, above), or `null` when that right is not shared, has no such timeout, or no read could be parsed;" },
];
// Board ab-v16.97.17 (a taskport right with no authenticate-user key fails closed; aw-lead's explicit OK of 2026-11-28):
// the changed text of C12, old, then new.
const V16_97_17_C12: { why: string; old: string; text: string }[] = [
  { why: "point 1: a class user right with no authenticate-user key does not hold", old: "A form that the read does not state in full (no `shared` key, or a timeout below 0) does not hold.", text: "A form that the read does not state in full (no `authenticate-user` key, no `shared` key, or a timeout below 0) does not hold." },
];
const after9717 = (s: string) => {
  let t = flat(s);
  for (const e of V16_97_17_C12) if (t.includes(flat(e.old)) && !t.includes(flat(e.text))) t = t.replace(flat(e.old), flat(e.text));
  // Board ab-v16.97.19 appended its sentence to the one of board ab-v16.97.17.
  const end = flat(V16_97_17_C12[0].text);
  if (t.includes(end) && !t.includes(end + " " + flat(V16_97_19_C12))) t = t.replace(end, end + " " + flat(V16_97_19_C12));
  return t;
};
/** A text as the fix round of board ab-v16.97.15 and board ab-v16.97.17 changed it. */
const after9715r1 = (s: string) => {
  let t = flat(s);
  for (const e of V16_97_15_R1) if (t.includes(flat(e.old)) && !t.includes(flat(e.text))) t = t.replace(flat(e.old), flat(e.text));
  return after9717(t);
};
/** A text of an older table as board ab-v16.97.15 and its fix round changed it (a text that has the new sentence already stays). */
const after9715 = (s: string) => {
  let t = flat(s);
  for (const e of V16_97_15_C12) if (t.includes(flat(e.old)) && !t.includes(flat(e.text))) t = t.replace(flat(e.old), flat(e.text));
  return after9715r1(t);
};
test("board ab-v16.97.15, the review's fix round: C12 says the Mac's wait for the fresh read and its time bound, the forms that the read does not state in full, the wait for each read that runs, and taskport_shared_s of 0 or more, exactly, and no old text", () => {
  assert.equal(V16_97_15_R1.length, 4);
  for (const e of V16_97_15_R1) {
    // Board ab-v16.97.17 changed M2's text (V16_97_17_C12): as C12 says it now.
    assert.ok(says(C12, after9717(e.text)), `${e.why}: C12 says: ${e.text.slice(0, 160)}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.why}: the old text is gone: ${e.old.slice(0, 120)}`);
  }
  assert.ok(STORE_ITEMS.some((i) => flat(i).includes(flat(V16_97_15_R1[0].text))), "the passphrase's item holds the Mac's time bound");
});
test("board ab-v16.97.17: C12 names the taskport form with no authenticate-user key among the forms that do not hold, exactly, and no old text; the code gives it another form", async () => {
  assert.equal(V16_97_17_C12.length, 1);
  for (const e of V16_97_17_C12) {
    assert.ok(says(C12, e.text), `${e.why}: C12 says: ${e.text}`);
    assert.ok(!says(C12, e.old), `${e.why}: the old text is gone: ${e.old}`);
    assert.ok(STORE_ITEMS.some((i) => flat(i).includes(flat(e.text))), "the part's list holds it");
  }
  const mt = await import("../src/service/signins/mac-tools.ts");
  assert.equal(mt.taskportMeaning({ class: "user", rule: null, authenticateUser: null, shared: true, timeout: 36000 }), "another form");
});
// Board ab-v16.97.19 (authd keys that can widen the taskport right fail closed; aw-lead's explicit OK of 2026-11-28): the added C12 text.
const V16_97_19_C12 = "A form that can grant the right with no password, or to a user outside the group, does not hold: an `entitled`, `entitled-group`, `vpn-entitled-group`, `allow-root` or `session-owner` key whose value is not false, or a `mechanisms` key.";
test("board ab-v16.97.19: C12 names the authd keys that widen the taskport right once, right after the forms that the read does not state in full; the code gives them another form", async () => {
  assert.ok(says(C12, V16_97_17_C12[0].text + " " + V16_97_19_C12), "C12 says the new sentence after the old one");
  assert.equal(flat(C12).split(flat(V16_97_19_C12)).length - 1, 1, "once");
  assert.ok(STORE_ITEMS.some((i) => flat(i).includes(flat(V16_97_19_C12))), "the part's list holds it");
  const mt = await import("../src/service/signins/mac-tools.ts");
  assert.equal(mt.taskportMeaning({ class: "user", rule: null, authenticateUser: true, shared: true, timeout: 36000 }, true), "another form");
  assert.equal(mt.taskportMeaning({ class: "user", rule: null, authenticateUser: true, shared: true, timeout: 36000 }, false), "a password once, shared for its timeout");
});
/** The Mac's <needs> of the access check from board ab-v16.97.15 (sentence 8). */
const V16_97_15_NEEDS_MAC = "the sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; a file input needs access to local files";
test("board ab-v16.97.15 part 2: C12 says the Mac's hello with sign_ins, the Mac's protections (the taskport right, the background reader, its age bound and its latch), the status's two Mac keys and the access check's Mac sentence, exactly, and no old text; the code's constants are C12's", async () => {
  assert.equal(V16_97_15_C12.length, 5);
  for (const e of V16_97_15_C12) {
    // The fix round changed sentences 6 and 7 (V16_97_15_R1): each as C12 says it now.
    assert.ok(says(C12, after9715r1(e.text)), `${e.why}: C12 says: ${e.text.slice(0, 160)}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.why}: the old text is gone: ${e.old.slice(0, 120)}`);
  }
  const p = part(C12, STORE_HEADING);
  for (const gone of ["until stage 4", "only logs this result", "before the store turns on", "The check is DevToolsSecurity's state only"]) assert.ok(!says(p, gone), `no ${gone}`);
  // The code's numbers and texts are C12's.
  const pr = await import("../src/service/signins/protect.ts");
  assert.equal(pr.TASKPORT_TIMEOUT_MAX, 36000);
  assert.equal(pr.MAC_READ_EVERY_MS, 10_000);
  assert.equal(pr.MAC_READING_MAX_AGE_MS, 25_000);
  assert.equal(pr.MAC_CHECK_MS, 1500);
  assert.ok(says(p, "at most 36000 s") && says(p, "every 10 s") && says(p, "older than 25 s") && says(p, "after 1.5 s"));
  const a = await import("../src/service/unit/access.ts");
  // The job window design: <needs> names the triggered jobs too (JOB_WINDOW, below).
  assert.equal(a.ACCESS_NEEDS.mac, jobWindowNeeds(V16_97_15_NEEDS_MAC));
  const main = await import("../src/service/main.ts");
  assert.deepEqual(main.serviceFeatures("darwin"), ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username"], "the Mac's hello has sign_ins, sign_ins_paths, sign_ins_agent and sign_ins_username");
});

// Board ab-v16.97.8, part 2 (the Mac's protected start; aw-lead's OK before the merge): the changed texts of the stored
// sign-ins' part, exactly; an empty `old` is a new text, and each old text is gone. The old and new texts go to aw-lead
// with the PR. The source's log lines and the reason name `dumpable` match them (test/service-mac-protect.test.ts).
const MAC_PROTECTED_START_C12 = [
  { old: "On the Mac its hello has no `sign_ins` until stage 4 (C11, the sign-in act).", text: "On the Mac its hello has no `sign_ins` until stage 4 (board ab-v16.97.14; C11, the sign-in act)." },
  { old: "", text: "On the Mac (board ab-v16.97.8) `dumpable` means that a check of the Mac's protected start does not hold: at its start the service calls `ptrace(PT_DENY_ATTACH)` and `setrlimit(RLIMIT_CORE, 0)`, and checks that its Node has no `get-task-allow` entitlement, that SIP is enabled and that DevToolsSecurity is disabled. Each later check reads DevToolsSecurity again, and after one read of enabled the protection does not hold until the service starts again. The check is DevToolsSecurity's state only: it is not measured whether a debugger of the same user can attach with no new prompt after the operator typed the password once (the right `system.privilege.taskport`, believed to be shared with a timeout). Until stage 4 (board ab-v16.97.14) the service on the Mac only logs this result: it has no store, and its status gives no dumpable reason. The Mac check of board ab-v16.97.14 reads `security authorizationdb read system.privilege.taskport` and records the result before the store turns on." },
];
test("board ab-v16.97.8 part 2: C12's stored sign-ins give the Mac's protected start under the reason dumpable, and no sign_ins on the Mac until board ab-v16.97.14", () => {
  const p = part(C12, STORE_HEADING);
  for (const c of MAC_PROTECTED_START_C12) {
    // Board ab-v16.97.15 changed both texts (V16_97_15_C12): the hello's sentence is gone whole (sentence 5 says the
    // Mac's hello now), and the protections' text is as C12 says it now.
    if (c.text === "On the Mac its hello has no `sign_ins` until stage 4 (board ab-v16.97.14; C11, the sign-in act).") {
      assert.ok(!says(C12, c.text) && says(p, V16_97_15_C12[0].text), "board ab-v16.97.15's sentence 5 took its place");
      continue;
    }
    assert.ok(says(p, after9715(c.text)), `C12 says: ${c.text}`);
    if (c.old) assert.ok(!says(C12, c.old), `the old text is gone: ${c.old}`);
    assert.ok(STORE_ITEMS.some((i) => flat(i).includes(after9715(c.text))), "the part's list holds it");
  }
});

// review-112 B5: the protections of the service's memory. Each case runs on a new fake with `--unprotected <reason>`.
test("the cases of a protection that does not hold: sign_ins_setup and sign_ins_unlock get the error with its reason, and status gives the reason", () => {
  const cases = control.unprotected?.cases ?? [];
  assert.deepEqual([...new Set(cases.map((c: any) => c.reason))].sort(), REASONS, "a case for each reason");
  // Open point 5 of PR #112: a case where both fail, whose reason is the first (dumpable), and each refusal of a protection
  // comes with a seal that the service refuses for its form (the protections come before the pane's seal).
  for (const c of cases) assert.equal(c.reason, REASONS.find((r) => c.failing.includes(r)), `${c.note}: the reason is the first that fails`);
  assert.ok(cases.some((c: any) => c.failing.length === 2 && c.reason === "dumpable"), "both fail: dumpable");
  for (const c of cases) for (const v of c.requests) if (v.res.error === unprotectedError(c.reason)) assert.ok(!RID.test(v.req.sealed.rid) || !AT.test(v.req.sealed.at), `${v.req.id}: a seal of the wrong form`);
  const ops = new Set<string>();
  for (const c of cases) {
    const store = newStore(c.reason);
    for (const { note, req, res } of c.requests) {
      let error = serviceError(req, { ...control.state, scopes: new Set() });
      if (error === null && SIGN_IN_OPS.includes(req.op)) {
        const a = storeAnswer(req, store, control.state.sign_ins);
        if ("error" in a) error = a.error;
        else assert.deepEqual(res.data, a.data, `${note}: the data`);
      }
      assert.equal(error, res.ok ? null : res.error, note);
      if (!res.ok && res.error === unprotectedError(c.reason)) ops.add(req.op);
    }
    assert.deepEqual(c.sign_ins, { state: storeState(store), records: store.snap?.records.length ?? 0, acts: 0, pane_key: control.state.sign_ins.pane_key, stopped: [], unprotected: c.reason }, `${c.note}: status`);
  }
  assert.deepEqual([...ops].sort(), ["sign_ins_setup", "sign_ins_unlock"], "both ops refuse");
  assert.equal(newStore().unprotected, null, "the vectors' other lines run where both protections hold");
});

// review-112 B4: the sign-in design's table of C12 ops (its section 6.2) names the op that the contract added.
test("the sign-in design's section 6.2 names sign_in_start_again, which the contract added (review-112 B4)", () => {
  const design = readOr("docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md");
  const s62 = design.slice(design.indexOf("### 6.2 "), design.indexOf("### 6.3 "));
  sayAll(s62, ["| `sign_in_start_again` | `credential` (the credential's id; C12 names the field `credential`, because `id` is a line key) | `kind: operator` | clears the credential's stop and its count of results in a row (section 7.7: the operator's \"Start again\"); the times of its acts in the last hour stay; answers `{}`. The contract added this op (review-112 B4): this table had no op for \"Start again\" |"], "the sign-in design");
});

// review-118 note 11 and B1, B2: the sign-in design's section 5.2 says what the service does (the daemon lead asked for maxmem).
test("the sign-in design's section 5.2 says maxmem 257 MiB, the 120 s of a pane's seal in both directions with the rid kept until the seal cannot open, and the record's second shared secret (review-118)", () => {
  const design = readOr("docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md");
  const s52 = design.slice(design.indexOf("### 5.2 "), design.indexOf("### 5.3 "));
  sayAll(s52, [
    "so the service passes `maxmem` = 257 MiB: scrypt needs 128 times r times (N + 2) bytes and more, so N = 2^18 does not derive under 256 MiB (measured; board ab-v16.97.2).",
    "refuses a time more than 120 s from its clock (before or after it) and a request id that it keeps, and only then uses the values. It keeps the request id of each seal that it takes until that seal can no longer open: until its time is more than 120 s in the past and at least 120 s after the service first saw the id (review-118 B2; C12 is the master).",
    "two shared secrets (the ephemeral key's with the store's public key, and the store's private key's with the store's public key, as HPKE's auth mode does, so only the open store key makes a seal that opens: review-118 B1)",
  ], "the sign-in design");
  assert.ok(!says(s52, "`maxmem` = 256 MiB") && !says(s52, "refuses a time more than 120 s old"), "the old sentences are gone");
});

test("the service design (2026-11-09) gains the rows of the stored sign-ins (the sign-in design, section 10)", () => {
  sayAll(SERVICE_DESIGN, [
    "| Stored sign-ins | none | section 5 of the sign-in design (`2026-11-10-stored-sign-in-credentials-design.md`) |",
    "| `sign_ins_setup {sealed}`, `sign_ins_unlock {sealed}`, `sign_ins_rekey {sealed}`, `sign_in_seal {record, offer, sealed}`, `sign_in_reseal {record}`, `sign_in_start_again {credential}` (operator; an offer with `kind: token`), `sign_ins_lock` (operator, or the daemon at the uninstall) | The stored sign-ins (C12; the sign-in design, section 6.2): the set-up, the unlock, a new passphrase, the seal and the new seal of a record, the operator's \"Start again\" of a stopped credential, the lock. Only sealed text crosses the door. |",
    "| `sign_ins {key, records}` | A complete snapshot of the store's files, at each connect after `set_sessions` and at each change. |",
    "| `sign_in` | the act's `phase` (`start` or `end`) and its act id, the scope, the repo, the credential's id, name and origin, and the time; at the end also the result, the time, the numbers of the requests that the block and the guard stopped (no host), and whether the act stopped the credential; never a username, a password or a form value |",
    "| `sign_ins` | the store's state and the pane key's public half |",
    "| Stored sign-ins | none | sealed records in agentwatch's token store; the open store key only in the service's memory, after the operator's unlock; the pane key, so that agentwatch gets only sealed text (the sign-in design, section 5) |",
    "| The service's memory | none | board ab-v16.96 (hold SIGUSR1 at start; disable the inspector signal), non-dumpable, `LimitCORE=0` (the sign-in design, section 5.5) |",
    "; stage 1e (the sign-in design, section 13): the stored sign-ins' store and the sign-in act, off by default",
  ]);
});

// ---- Board ab-v16.94.11: the start and the stop by use (the operator's answer Q5 on board item ab-1n8; the daemon lead's five
// needs) ----

// Each changed or new text of C12, C11 and the service design, exactly; each old text that it replaced is gone (an empty
// `old` is a new text). The list of old and new texts is in the PR's body for the daemon lead.
const USE_RULE: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the start and stop row: the daemon's own needs", "old": "| `start`, `stop` (`kind: operator` or `token`) | none | Starts or stops Chrome and Xvfb. The operator answered Q5 on board item ab-1n8: start and stop become automatic, by use (board ab-v16.94.11). Until then today's rule stays (the API token may start and stop). `data`: `{}`. |", "text": "| `start`, `stop` (`kind: operator` or `token`) | none | Starts or stops Chrome and Xvfb, for the daemon's own needs (the switch-off, the uninstall, `stop --all`), for tests, for the operator's Start in the web viewer (`kind: operator`) and for an agent's start (`kind: token`: the CLI's `agentwatch browser start` and its start at a use, `POST /api/browser/start`). The operator answered Q5 on board item ab-1n8: start and stop are automatic, by use (the start and the stop by use, below; board ab-v16.94.11): an agent's `start` is a start at a use. On the Mac a `start` of `kind: token` asks for no window, and one of `kind: operator` opens the window, also on a running Chrome with none (the Mac, below). `data`: `{}`. |"},
  {"file": "C12", "why": "config: the grace time (need 3)", "old": "`enabled: false` stops the browser. `data`: `{}`. |", "text": "`enabled: false` stops the browser; `idle_stop_minutes` is the grace time of the stop by use (below). `data`: `{}`. |"},
  {"file": "C12", "why": "status: the grace time (need 3)", "old": "the last stop with its reason and time; the open prompts; the update state; with the feature `sign_ins`, the stored sign-ins' state. |", "text": "the last stop with its reason and time; the open prompts; the update state; the grace time of the stop by use; with the feature `sign_ins`, the stored sign-ins' state. |"},
  // Board ab-v16.119 added receiver_off to this row's text (as stage 5 T4 added remote), and board ab-dbm cookie_loss.
  {"file": "C12", "why": "the keys of status (need 3)", "old": "| `status` | `{\"state\",\"agent_text\",\"operator_text\",\"chrome_kind\",\"chrome_version\",\"chrome_pid\",\"extension_version\",\"update\",\"endpoint\",\"mcp\",\"sessions\",\"lists\",\"last_stop\",\"prompts\",\"sign_ins\"}` |", "text": "| `status` | `{\"state\",\"agent_text\",\"operator_text\",\"chrome_kind\",\"chrome_version\",\"chrome_pid\",\"extension_version\",\"update\",\"endpoint\",\"mcp\",\"sessions\",\"remote\",\"lists\",\"last_stop\",\"prompts\",\"sign_ins\",\"idle_stop_minutes\",\"receiver_off\",\"cookie_loss\"}` |"},
  {"file": "C12", "why": "the key idle_stop_minutes (need 3)", "old": "", "text": "- `idle_stop_minutes` is the grace time of the stop by use in minutes, as the service applies it (the start and the stop by use, below)."},
  {"file": "C12", "why": "ready at each start at a use (need 2)", "old": "Each start of Chrome sends one `ready` with its new `chrome_pid`, and no Chrome gets a second one: a `start`, a restart by the supervisor,", "text": "Each start of Chrome sends one `ready` with its new `chrome_pid`, and no Chrome gets a second one: a `start`, a start at a use (board ab-v16.94.11), a restart by the supervisor,"},
  {"file": "C12", "why": "stopped: idle, and start_failed at a use (needs 1 and 5)", "old": "in a row (`start_failed`). A `config` with `enabled: false` stops Chrome with no event,", "text": "in a row (`start_failed`). From board ab-v16.94.11 it also comes at a stop by use (`idle`), and once for a run of failed starts at a use (`start_failed`). A `config` with `enabled: false` stops Chrome with no event,"},
  {"file": "C12", "why": "the state starting at a start at a use (need 2); off after a stop by use; a use after a fail-closed stop", "old": "`state` is `ready` while Chrome and Xvfb run; `starting` during a start, while the supervisor starts a wanted Chrome again, and while a wanted Chrome waits for the first `config`; `failed closed` after a stop of the fail-closed watch; else `off`. After a stop of the fail-closed watch, only a `start` starts Chrome again: a later `config` starts nothing, and `state` stays `failed closed`.", "text": "`state` is `ready` while Chrome and Xvfb run; `starting` during a start (a start at a use from its first moment), while the supervisor starts a wanted Chrome again, and while a wanted Chrome waits for the first `config`; `failed closed` after a stop of the fail-closed watch; else `off` (also after a stop by use: `last_stop` gives its reason `idle`). After a stop of the fail-closed watch, only a `start` or a use starts Chrome again: a later `config` starts nothing, and `state` stays `failed closed`."},
  {"file": "C12", "why": "update pending until the next stop by use (need 4)", "old": "else `current`, `waiting` (a newer copy waits for the idle hour and for the clients to leave), `moving` (a move or the probation of its new copy runs), or `failed` (the last move failed, and the last good copy runs).", "text": "else `current`, `pending` (a newer copy waits for the next stop by use, and the next start runs it; the move after the idle hour, when no client holds a connection or after 24 h, stays the floor), `moving` (a move or the probation of its new copy runs), or `failed` (the last move failed, and the last good copy runs). A service from before board ab-v16.94.11 sends `waiting` in place of `pending`."},
  {"file": "C12", "why": "the event table: stopped idle (need 1)", "old": "| `stopped` | `reason`: `receiver_missing`, `sessions_unread`, `start_failed` or `stop`; for `stop`, `by` (the stop's provenance). The daemon sees each fail-closed stop (the daemon lead's C4). |", "text": "| `stopped` | `reason`: `receiver_missing`, `sessions_unread`, `start_failed`, `stop` or `idle`; for `stop`, `by` (the stop's provenance). The daemon sees each fail-closed stop (the daemon lead's C4). `idle` is a stop by use, no fault: the daemon shows it as `idle: starts at the next use`, never as a fail-closed alert. |"},
  {"file": "C12", "why": "the new part: the start and the stop by use (needs 1 to 5)", "old": "", "text": "**The start and the stop by use (board ab-v16.94.11).** The operator answered Q5 on board item ab-1n8 (2026-11-10, confirmed): \"starts/stops should be automatic. when all agents stop using the browser it stops. when at least 1 agent uses it, it starts. the control plane layer is always active to receive data from any agent at all times. but chrome can start/stop at will.\" The service's doors (the agent door, the control door and the MCP path) run at all times and take each request, also while Chrome does not run; Chrome and Xvfb run only while agents use them. - The use. Only an agent's real activity, and the operator's send, is a use: nothing of the service's own keeps Chrome up. An agent uses the browser while its client connection of the agent door is open (a CDP client that the walk admitted: a stop of Chrome would break that client, so it counts by being open), while a client message of such a connection runs, while a tool call of an MCP session runs, and while a request waits for the browser (below); the operator's send (`import`) is a use while it runs. The time since the last such client message, send or tool call counts too, so a use between two checks of the service is not lost. An MCP session counts only by its tool calls, while Chrome runs and at step 8 (C11). A tool call that the MCP runs (not a call of one of the service's own tools) whose client closed its connection is no use from that close on, also when the MCP runs it on to its answer (C11); a call of one of the service's own tools with a local admission stays a use until its method ends (the sign-in act's method, or PageFetch's), also after its client's close (C11, the sign-in act and PageFetch). An open MCP session, its other requests (`initialize`, `tools/list`, `ping`, a notification, a GET and a DELETE) and the MCP's own connection to the agent door are no use: that connection counts neither by being open nor by its messages, because its Playwright sends commands of its own (for example when a page attaches a child target). The model's own bridge calls (its content-settings calls at each allowlist line, its steps at a link up), the pushes of the lists and their confirms, and a tab's events are no use. - The start at a use. An upgrade of the agent door, or a tool call of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`, goes to the start at a use; another request of the MCP path then passes step 8 with no start (C11). First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that no confirm can name (a scope that two live sessions share), the session check with the roots of the scope's sessions in `set_sessions`, and a scope with no list (not on the MCP path: there a scope with no list, or with a list with no site, passes, and each tool call of it starts Chrome; board ab-v16.104). Their answer comes at once: the request is not held, and it is no use. A live session's scope that the next object leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes these checks: only a push and its confirm, which need Chrome, name it. Only a request that would pass every check but the link starts Chrome and Xvfb (one start for all the requests that wait), and it waits until the browser takes it and the line names its scope, at most 60 s in all (the wait for a stop by use that runs, the start and the readiness); then its checks run again (C11). With no `config` yet, or with `enabled: false`, a use starts nothing. After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own. - An `import` (the operator's send) starts Chrome too, before its wait for the receiver, also with `control: false` and with no live session: it is the operator's own act on the browser's profile, not an agent's request, and `control: false` closes only the agents' doors. With `enabled: false` it starts nothing. When its start fails, the import answers at once with the send's text of that error. In the hold-off after a fail-closed stop (below) it starts nothing and answers at once with the send's text of that moment, `the agent extension is not connected`. - `state` is `starting` from the first moment of a start at a use, and while a request waits for the end of a stop by use. Each start at a use sends `ready` with its new `chrome_pid`. - A start at a use that fails. Each request that waits for it gets the 503 `The agent browser could not get ready: <reason>.` (C11), where `<reason>` is the start's error text, as `start` answers it. `stopped` with the reason `start_failed` goes out once for a run of failed starts at a use, until a start works, and `last_stop` carries it. The operator's text gets `The last start at an agent's use failed: <reason>.` For 10 s after a failed start at a use, a request gets the same 503 at once, with no new start; a `config` that changed ends that time. A stop that comes during the start (the daemon's `stop`, also during the wait for an install, or `enabled: false`) is that stop, not a failed start: no `start_failed`, no hold-off, and the request gets that moment's answer. - The stop by use. When Chrome runs and no agent used the browser for the grace time, the service stops Chrome and Xvfb (the owner rule first) and sends `stopped` with the reason `idle` and no `by`; `last_stop` carries it, and `state` is `off`. The profile stays on disk, so sign-ins and cookies stay. No stop comes while an agent's client connection is open, while a client message, a send or a tool call runs, or while a start, a stop or a move of Chrome runs. A request that comes during the stop waits for its end, then starts Chrome again. An open MCP session stays open over a stop by use: at its next tool call the request waits for the start at a use, and the MCP's browser connects again with a new ticket (C11). - The grace time. `config` takes it as data from agentwatch's `browser.idle_stop_minutes`, in the key `idle_stop_minutes`: a whole number of minutes from 1 to 1440. With no key, with `null` or with another value, the grace time is 10 minutes, and the service logs another value. `status` gives the grace time in force (`idle_stop_minutes`). The grace time counts from the last use, from each `start` and each start at a use, and for an adopted Chrome from the service's start; a start of the service's own (a restart by the supervisor, a move) does not start it again. - No crash. A stop by use is no fault: the unit record says `wanted: false`, so the supervisor starts nothing after it, and the fail-closed watch counts no Chrome. - After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time a request gets that moment's answer at once (C11's readiness 503), with no start, and `state` stays `failed closed`. A run of fail-closed stops of Chromes that a use started sends its `stopped` once: each later stop of the run sets `last_stop` only, until a Chrome stays up past the watch's 60 s. - The update. A newer Google Chrome that waits shows as `pending` in `update`, in `status` and in the `chrome` event: it moves at the next stop by use, and the next start runs it on its probation. The move after the idle hour stays the floor. - `start` and `stop` stay for the daemon's own needs (the switch-off, the uninstall, `stop --all`), for tests, for the operator's Start and for an agent's start (`kind: token`, a start at a use). A use after a `stop` starts Chrome again."},
  {"file": "C12", "why": "the fake (rule 5)", "old": "`endpoint` gives the URL of the address of `--agent-door` (no agent door listens), else of the vectors' address.", "text": "`endpoint` gives the URL of the address of `--agent-door` (no agent door listens), else of the vectors' address. Its `config` takes `idle_stop_minutes` by the service's rule, and its `status` gives it. It runs no start and no stop by use (no agent door listens): a test sends `stopped` with the reason `idle` on its standard input, and then its `state` is `off` and its `last_stop` carries the reason `idle` with no `by`, as the service's."},
  {"file": "C12", "why": "the vectors", "old": "", "text": "From board ab-v16.94.11 its `config` line `r1` carries `idle_stop_minutes`, its `status` answer gives `idle_stop_minutes`, and its events hold a `stopped` with the reason `idle` and a `chrome` event with the `update` `pending`."},
  {"file": "C11", "why": "the endpoint holds an upgrade only for the start at a use", "old": "The relay never holds an upgrade, and no side retries for the client:", "text": "The relay never holds an upgrade (the service holds one only for its start at a use, below), and no side retries for the client:"},
  {"file": "C11", "why": "the start at a use before the upgrade (rule 1; need 5)", "old": "", "text": "- The start at a use (the service; board ab-v16.94.11; C12, the start and the stop by use). In the service, an upgrade that step 4 refuses with `its extension is not connected` or `its extension has not confirmed the allowlist`, of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`, goes to the service's start at a use. First the service makes steps 5 to 7 from its own snapshot, while Chrome is down, in their order: a scope that no confirm can name (a scope that two live sessions share) gets the no-list 503; the session check with the roots of the scope's sessions in `set_sessions` (a connection from the service's own pid passes only with a live ticket of its scope) gets the session's 403; a scope with no list gets the no-list 503. Each comes at once, with no wait and no start. A live session's scope that the next `set_scopes` leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes step 5: only a push and its confirm, which need Chrome, name it. Only an upgrade that passes them waits: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the upgrades that wait), and the upgrade waits until the service is ready and its line names the scope, at most 60 s in all (also the wait for a stop by use that runs, and the start). Then steps 1 to 8 run again, and the client gets their answer: the connection, or the 503 of that moment. - While the service stops Chrome for lack of use, step 4 gives `its extension is not connected`, so a new upgrade waits for the stop's end, then starts Chrome again. - A start at a use that fails gives each upgrade that waits for it 503 `The agent browser could not get ready: <reason>.`, where `<reason>` is the start's error text (C12's answer of `start`). For 10 s after it, an upgrade gets that 503 at once, with no new start. After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time an upgrade gets the 503 of that moment at once. - No other answer waits: the Origin's 403, the 404, step 3's answers, an extension too old, the roots without `--peer-check`, a scope that no session of the last `set_sessions` has, `browser.control: false`, the no-list 503 and the session's 403 come at once, as above. The relay of the old path (`agent-browser relay`) never waits. - An upgrade whose client leaves while it waits gets no answer, and no connection opens for it. At the service's stop, the socket of each upgrade that waits closes. - An MCP session stays open over a stop by use: its next tool call starts Chrome at step 8 of the MCP path, and the MCP's browser connects again with a new ticket (the MCP inside the service, below)."},
  {"file": "C11", "why": "the MCP path waits at step 8 (rule 1)", "old": "8. The readiness and the scope's list: the 503s of steps 4, 5 and 7 before the upgrade, with their texts. On the MCP path a scope whose list has no site gets the no-list 503 too", "text": "8. The readiness: the 503s of step 4 before the upgrade, with their texts. A scope with no list, or with a list with no site, gets no 503 at this step (below). While this step would refuse with `its extension is not connected` or `its extension has not confirmed the allowlist` (Chrome is down, or its lists are not confirmed yet), a scope that no confirm can name gets the no-list 503 at once from the service's own snapshot (the start at a use, above); else the request passes this step with no start, and a request that needs no browser (`initialize`, `tools/list`, `ping`, a notification, a GET, a DELETE) goes on. Only a `tools/call` that the allow list takes then goes to the service's start at a use, as an upgrade does: it starts Chrome and waits, then steps 3 to 8 run again; a start that failed, or a check that still fails, gives its answer to that call. A tool call whose client leaves while it waits never reaches the MCP. On the MCP path a scope with no list, or with a list with no site, passes this step for every request"},
  {"file": "SD", "why": "section 5.6: start and stop are automatic", "old": "The operator answered Q5 (section 19): start and stop become automatic, by use (board ab-v16.94.11). The service process itself starts with its unit at login.", "text": "The operator answered Q5 (section 19): start and stop are automatic, by use (board ab-v16.94.11; C12, the start and the stop by use): a request that needs the browser starts Chrome and Xvfb, and they stop when no agent used them for the grace time (agentwatch's `browser.idle_stop_minutes`, 10 minutes by default). Only an agent's real activity counts: nothing of the service's own keeps Chrome up. The service process itself starts with its unit at login."},
  {"file": "SD", "why": "section 5.6: the update at the next stop by use", "old": "- **Update**: the service checks Google's index every 12 hours and moves Chrome when idle (today's rule). It reports", "text": "- **Update**: the service checks Google's index every 12 hours and moves Chrome when idle (today's rule): at the next stop by use, after which the next start runs the new copy (board ab-v16.94.11), or after the idle hour (the floor). It reports"},
  {"file": "SD", "why": "section 19: the details that the board task picked", "old": "", "text": "Board ab-v16.94.11 picked these details (C12, the start and the stop by use; C11, the start at a use): the use is only an agent's real activity: an agent's open client connection of the agent door, a client message, a send or an MCP tool call that runs, and a request that waits for the browser (an open MCP session, the MCP's own connection and the service's own calls are no use); the grace time is agentwatch's `browser.idle_stop_minutes`, a whole number of minutes from 1 to 1440, 10 by default; a request waits at most 60 s for a start at a use; a start at a use that fails gives its reason to the waiting requests, and for 10 s to each new one with no new start."},
];
const USE_HEADING = "The start and the stop by use (board ab-v16.94.11).";
/** The status row after the key `uses` (the feature scope_uses): a row of an earlier board reads as it is now. */
const ROW_USES = { old: '"cookie_loss"}` |', text: '"cookie_loss","uses"}` (`uses` with the feature `scope_uses` only) |' };
/** Board ab-t30.34: the sentence of the use of browser_press_hold, after the use of the service's own tools (a text of an earlier board as it is now). */
const HOLD_USE = { old: "also after its client's close (C11, the sign-in act and PageFetch). An open MCP session", text: "also after its client's close (C11, the sign-in act and PageFetch). A call of `browser_press_hold` with each admission stays a use until it ends, also after its client's close (C11, the press and hold; board ab-t30.34). An open MCP session" };
// Board ab-xxh: on the Mac an end of the agent Chrome that no stop of the service caused is a stop by use (aw-lead's OK
// before the merge). Each changed or new text of C12, exactly; each old text that the new one does not hold is gone. A
// changed text of an earlier board reads as it is now through useNow, and the new item of the part comes after "No crash.".
const MAC_END: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the stopped bullet of stage 1b part 1: the Mac's end gives idle, never start_failed", "old": "before the service's start ended (the adopted Chrome then stops).", "text": "before the service's start ended (the adopted Chrome then stops). On the Mac (board ab-xxh) an end of the agent Chrome that no stop of the service caused is a stop by use (`idle`), not an early exit: no run of such ends gives `start_failed` (the start and the stop by use, the Mac's end)."},
  {"file": "C12", "why": "the start at a use: on the Mac a use starts Chrome after such an end", "old": "After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own.", "text": "After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own; on the Mac a use starts Chrome after an end that no stop caused (the Mac's end, below)."},
  {"file": "C12", "why": "the new item of the start and the stop by use: the Mac's end", "old": "", "text": "The Mac's end (board ab-xxh). On the Mac the agent Chrome is a child of launchd, so the service cannot tell a quit by the operator (Command-Q, or the last window closed) from a crash. Each end of the agent Chrome that no stop of the service caused is a stop by use, also soon after its start, and no supervisor starts Chrome again. The first of these takes the end: the service's check each second (after the owner rule), the supervisor's check, and a start of Chrome. Then the unit record says `wanted: false`, `stopped` goes out once with the reason `idle` and no `by`, and `last_stop` carries it; at a start, that `stopped` comes before the start's `ready`. `state` is `off` from the end until a start (`starting`), also before the end is taken. The end is no failure: no run of such ends gives `start_failed`, also when Chrome crashes again and again soon after each start. The end also ends a run of fail-closed stops (below), so the next fail-closed stop sends its `stopped`. The service logs one line for each end, with Chrome's pid and, for a Chrome that the service started, its seconds since that start, so such crashes stay visible in the log. The gone Chrome's link goes down at once, as after a crash on Linux, and the give-back watcher ends. The next use starts Chrome (the start at a use, above), also a use before the end is taken; a request that waits while Chrome ends starts it once. An agent whose client connection was open at the end gets what it gets at each end of its Chrome (C11, when a connection ends). A start that takes the end and then fails leaves Chrome off: the record already says `wanted: false`, so no supervisor starts it, and a start at a use that fails keeps its rules (above). The limit: a service that did not run at the end, or that starts in the second before the end is taken, reads `wanted: true` in the record and starts Chrome at the first `config` (the start of a wanted Chrome). On Linux the supervisor starts Chrome again after its backoff, as before."},
  {"file": "C12", "why": "the event table: stopped idle at the Mac's end", "old": "never as a fail-closed alert. |", "text": "never as a fail-closed alert. On the Mac `idle` also comes at an end of the agent Chrome that no stop of the service caused (board ab-xxh). |"},
  {"file": "C12", "why": "the Mac's paragraph of the command: no supervisor starts the agent Chrome again", "old": "The give-back watcher runs for as long as the agent Chrome runs.", "text": "The give-back watcher runs for as long as the agent Chrome runs. An end of the agent Chrome that no stop of the service caused is a stop by use (board ab-xxh; the start and the stop by use, the Mac's end, above): no supervisor starts the agent Chrome again, and a later start comes as after a stop by use."}
];
const MAC_END_ITEM = MAC_END[2].text;
/** Board ab-4wh.8 (the review's M3, aw-lead's OK): the stop by use keeps Xvfb on Linux while the blanket Chrome runs. */
const XVFB_STOP_BY_USE = { old: "the service stops Chrome and Xvfb (the owner rule first) and sends", text: "the service stops Chrome and Xvfb (the owner rule first; on Linux Xvfb stays while the blanket Chrome runs: the blanket profile, below) and sends" };
/** Board ab-4wh.25 (aw-lead's OK, 2026-11-28): C12's three texts of the unit's Xvfb while the blanket Chrome's start runs. */
const XVFB_START_RUNS: { why: string; old: string; text: string }[] = [
  { why: "the stop by use", old: "on Linux Xvfb stays while the blanket Chrome runs: the blanket profile, below)", text: "on Linux Xvfb stays while the blanket Chrome runs or its start runs: the blanket profile, below)" },
  { why: "the blanket profile, item 9 (The start at a use)", old: "unit's Xvfb, which the unit keeps up while either Chrome runs, with the external extensions file", text: "unit's Xvfb, which the unit keeps up while either Chrome runs or its start runs, with the external extensions file" },
  { why: "the blanket profile, item 10 (The stop)", old: "On Linux the unit's Xvfb runs while either Chrome runs (board ab-4wh.8). The stop by use of one Chrome keeps the other Chrome and Xvfb.", text: "On Linux the unit's Xvfb runs while either Chrome runs or its start runs (board ab-4wh.8). The stop by use of one Chrome keeps the other Chrome and Xvfb, also while the other Chrome's start runs. The main Chrome's stop by use decides this when it begins: a start of the blanket Chrome that comes during that stop waits for its end, and then starts Xvfb again (board ab-4wh.25)." },
];
/**
 * A text of an earlier board as it is now: board ab-t30.34's use of browser_press_hold, board ab-xxh's texts (MAC_END),
 * board ab-4wh.8's stop by use (XVFB_STOP_BY_USE) and board ab-4wh.25's word of it (XVFB_START_RUNS).
 */
/** The repo profiles: config's row names max_profiles before its data (a row of an earlier board reads as it is now). */
const ROW_CONFIG_REPO = { old: "the grace time of the stop by use (below). `data`: `{}`. |", text: "the grace time of the stop by use (below). With the feature `repo_profiles`, `max_profiles` switches the service to a profile for each repo, and `seed_hosts` names the hosts of each profile's copy (the repo profiles, below). `data`: `{}`. |" };
/** The repo profiles: status's row names the rows of the profiles at its end. */
const ROW_STATUS_REPO = { old: "with the feature `sign_ins`, the stored sign-ins' state. |", text: "with the feature `sign_ins`, the stored sign-ins' state. With the feature `repo_profiles`, the rows of the repo profiles (the repo profiles, below). |" };
/** The key hold_off_until: the status row has it after last_stop, and the hold-off's item names it. */
const ROW_HOLD_OFF = { old: '"last_stop","prompts"', text: '"last_stop","hold_off_until","prompts"' };
const FAIL_HOLD_END = { old: "with no start, and `state` stays `failed closed`.", text: "with no start, `state` stays `failed closed`, and `status` gives the end of that time in `hold_off_until` (the data of the reads, above)." };
// The programs (the operator's approval, 2026-12-13; the part "The programs", at the end of this file): the texts of
// earlier parts that they change. Here, because changedNow and other readers of the parts as they are now use them at load.
/** Each text of an earlier part of C12 (or of C11: `file`) that the programs change or add; a new text (`old` "") comes right after `after`. */
const PROGRAMS_CHANGED: { file?: "C11"; why: string; old: string; text: string; after?: string }[] = [
  { why: "the hello: the feature programs", old: "", after: "hello lists `tab_view` too: the service sends the two events only to a daemon whose hello lists it.", text: "The feature name `programs` (the operator's approval of 2026-12-13: programs that the operator approves use the agent browser) joins that list too: the field `programs` of `set_sessions`, the op `program_remove` and the key `programs` of `status` (the programs, below). The service's hello has it on Linux and on the Mac, only in the hello on the control door, and only in a hello that lists `repo_profiles`. The daemon sends `programs` only to a service whose hello lists it: an older service gets no such field and admits no program, so it fails closed." },
  { why: "the field rules: programs is optional, as context_roots", old: "except the optional `context_roots` of `set_sessions` (below).", text: "except the optional `context_roots` and `programs` of `set_sessions` (below)." },
  { why: "provenance: program_remove is an operator act", old: "", after: "`sign_in_username_show` and `sign_in_username_approve` are operator acts: the service applies them only with `kind: operator`, and another kind gets `not the operator`.", text: "With the feature `programs`, `program_remove` is an operator act: the service applies it only with `kind: operator`, and another kind gets `not the operator` (the programs, below)." },
  { why: "the requests: the fields of set_sessions", old: "the roots of local sessions that no item names; only to a service whose hello lists `context_roots`)", text: "the roots of local sessions that no item names; only to a service whose hello lists `context_roots`), `programs` (optional: `[{\"name\",\"scope\",\"key\",\"label\",\"exe\",\"argv\",\"hosts\",\"sign_in\"}]`, with `\"unit\"` in place of `\"label\"` on Linux, the programs that the operator approved; only to a service whose hello lists `programs`)" },
  { why: "the requests: what set_sessions does with programs", old: "each item of each of them is dropped. `data`: `{}`. |", text: "each item of each of them is dropped. With the feature `programs`, each item of `programs` gives a program its scope, its list and its profile, and a snapshot that leaves an item out closes that program's tabs and stops its Chrome (the programs, below). `data`: `{}`. |" },
  { why: "the requests: the rows of status", old: "With the feature `repo_profiles`, the rows of the repo profiles (the repo profiles, below). |", text: "With the feature `repo_profiles`, the rows of the repo profiles (the repo profiles, below). With the feature `programs`, the rows of the programs (the programs, below). |" },
  { why: "the data of the reads: the key programs of status, outside the row as the keys of repo_profiles", old: "", after: "a row for each travel that the service holds (the travel, below).", text: "`status` gets the key `programs` (with the feature `programs` only): a row for each item of `programs` of the last `set_sessions` (the programs, below)." },
  { why: "the door: no log line holds a program's command or the names of its environment", old: "a pane's seal or a form value in any log line.", text: "a pane's seal, a form value, or a program's `exe`, `argv` or the names of its environment (the programs, below) in any log line." },
  { why: "the hello: --hello, programs comes only in the hello on the control door", old: "`starts_held` and `travel` also come", text: "`starts_held`, `travel` and `programs` also come" },
  { why: "the start at a use: a program's scope goes to it too", old: "the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`", text: "the link is down or the allowlist is not confirmed yet (C11), of a scope of a session or of an item of `programs` of the last `set_sessions` while `control` is not `false`" },
  { file: "C11", why: "C11, the start at a use: a program's scope goes to it too", old: "of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`", text: "of a scope of a session or of an item of `programs` of C12's last `set_sessions` (a program's scope, below) while `browser.control` is not `false`" },
  { why: "the event stream: the stop reason of the end of a program", old: "With the feature `travel` the service also sends `travel_send` and `travel` (the travel, above).", text: "With the feature `travel` the service also sends `travel_send` and `travel` (the travel, above). With the feature `programs` `stopped` also has the reason `program`: the end of a program stopped its profile's Chrome (the programs, above)." },
  { why: "the fake service: its programs", old: "", after: "so the lines of `signInsAgent` hold for a new fake; and it copies no cookie.", text: "Its programs (the programs, above). Its hello also has the feature `programs` (with `repo_profiles`). It checks `programs` and the prefix `prog.` by the service's rules (the field rules, above), on its own box's kind (`unit` on Linux, `label` on the Mac), and answers a break as the service does: `bad request`, and its old snapshot stays. It keeps the items in memory only, and runs no check of a connection (no agent door listens). Its `program_remove` removes nothing (the fake has no folder): `not the operator` for another kind than `operator`, `this program is still in set_sessions` for the key of an item of its last `set_sessions`, else `{}`. Its `status` gives `programs`: a row for each item of its last `set_sessions`, with `runs` `null`, `connections` 0, `last_admit` `null`, `last_refusal` `null` and `removing` `false`. Its `endpoint` gives the URL of an item's scope." },
];
/** A text of an earlier part as it is now: each old text of PROGRAMS_CHANGED reads as its new text (once). */
const programsNow = (t: string) => PROGRAMS_CHANGED.filter((e) => e.old).reduce((x, e) => (x.includes(flat(e.text)) ? x : x.replace(flat(e.old), () => flat(e.text))), flat(t));
const changedNow = (t: string) => programsNow([ROW_USES, HOLD_USE, ...MAC_END.filter((e) => e.old), XVFB_STOP_BY_USE, XVFB_START_RUNS[0], ...START_RULES.filter((e) => e.old), ...LEASE_ORDER, ...FETCH_START, ...FETCH_CHECKS, ROW_CONFIG_REPO, ROW_STATUS_REPO, ROW_HOLD_OFF, FAIL_HOLD_END].reduce((x, e) => x.replace(flat(e.old), flat(e.text)), flat(t)));
/** As changedNow, with board ab-xxh's new item of the part after "No crash." (in a flat text, an item starts with " - "). */
// Also the texts of the Mac profiles design (MAC_PROFILES), with its item of the gate's starts after the start hold.
const useNow = (t: string) => programsNow(profilesNow(changedNow(t).replace("and the fail-closed watch counts no Chrome.", `and the fail-closed watch counts no Chrome. - ${flat(MAC_END_ITEM)}`)
  .replace(" - An `import` (the operator's send) starts Chrome too,", ` - ${flat(START_NEEDS_SITES)} - ${flat(START_HOLD)} - ${profilesItem("The starts that a gate holds")} - An \`import\` (the operator's send) starts Chrome too,`)));
const USE_PART: string[] = [
  "**The start and the stop by use (board ab-v16.94.11).** The operator answered Q5 on board item ab-1n8 (2026-11-10, confirmed): \"starts/stops should be automatic. when all agents stop using the browser it stops. when at least 1 agent uses it, it starts. the control plane layer is always active to receive data from any agent at all times. but chrome can start/stop at will.\" The service's doors (the agent door, the control door and the MCP path) run at all times and take each request, also while Chrome does not run; Chrome and Xvfb run only while agents use them.",
  "The use. Only an agent's real activity, and the operator's send, is a use: nothing of the service's own keeps Chrome up. An agent uses the browser while its client connection of the agent door is open (a CDP client that the walk admitted: a stop of Chrome would break that client, so it counts by being open), while a client message of such a connection runs, while a tool call of an MCP session runs, and while a request waits for the browser (below); the operator's send (`import`) is a use while it runs. The time since the last such client message, send or tool call counts too, so a use between two checks of the service is not lost. An MCP session counts only by its tool calls, while Chrome runs and at step 8 (C11). A tool call that the MCP runs (not a call of one of the service's own tools) whose client closed its connection is no use from that close on, also when the MCP runs it on to its answer (C11); a call of one of the service's own tools with a local admission stays a use until its method ends (the sign-in act's method, or PageFetch's), also after its client's close (C11, the sign-in act and PageFetch). An open MCP session, its other requests (`initialize`, `tools/list`, `ping`, a notification, a GET and a DELETE) and the MCP's own connection to the agent door are no use: that connection counts neither by being open nor by its messages, because its Playwright sends commands of its own (for example when a page attaches a child target). The model's own bridge calls (its content-settings calls at each allowlist line, its steps at a link up), the pushes of the lists and their confirms, and a tab's events are no use.",
  "The start at a use. An upgrade of the agent door, or a tool call of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`, goes to the start at a use; another request of the MCP path then passes step 8 with no start (C11). First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that no confirm can name (a scope that two live sessions share), the session check with the roots of the scope's sessions in `set_sessions`, and a scope with no list (not on the MCP path: there a scope with no list, or with a list with no site, passes, and each tool call of it starts Chrome; board ab-v16.104). Their answer comes at once: the request is not held, and it is no use. A live session's scope that the next object leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes these checks: only a push and its confirm, which need Chrome, name it. Only a request that would pass every check but the link starts Chrome and Xvfb (one start for all the requests that wait), and it waits until the browser takes it and the line names its scope, at most 60 s in all (the wait for a stop by use that runs, the start and the readiness); then its checks run again (C11). With no `config` yet, or with `enabled: false`, a use starts nothing. After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own.",
  "An `import` (the operator's send) starts Chrome too, before its wait for the receiver, also with `control: false` and with no live session: it is the operator's own act on the browser's profile, not an agent's request, and `control: false` closes only the agents' doors. With `enabled: false` it starts nothing. When its start fails, the import answers at once with the send's text of that error. In the hold-off after a fail-closed stop (below) it starts nothing and answers at once with the send's text of that moment, `the agent extension is not connected`.",
  "`state` is `starting` from the first moment of a start at a use, and while a request waits for the end of a stop by use. Each start at a use sends `ready` with its new `chrome_pid`.",
  "A start at a use that fails. Each request that waits for it gets the 503 `The agent browser could not get ready: <reason>.` (C11), where `<reason>` is the start's error text, as `start` answers it. `stopped` with the reason `start_failed` goes out once for a run of failed starts at a use, until a start works, and `last_stop` carries it. The operator's text gets `The last start at an agent's use failed: <reason>.` For 10 s after a failed start at a use, a request gets the same 503 at once, with no new start; a `config` that changed ends that time. A stop that comes during the start (the daemon's `stop`, also during the wait for an install, or `enabled: false`) is that stop, not a failed start: no `start_failed`, no hold-off, and the request gets that moment's answer.",
  "The stop by use. When Chrome runs and no agent used the browser for the grace time, the service stops Chrome and Xvfb (the owner rule first) and sends `stopped` with the reason `idle` and no `by`; `last_stop` carries it, and `state` is `off`. The profile stays on disk, so sign-ins and cookies stay. No stop comes while an agent's client connection is open, while a client message, a send or a tool call runs, or while a start, a stop or a move of Chrome runs. A request that comes during the stop waits for its end, then starts Chrome again. An open MCP session stays open over a stop by use: at its next tool call the request waits for the start at a use, and the MCP's browser connects again with a new ticket (C11).",
  "The grace time. `config` takes it as data from agentwatch's `browser.idle_stop_minutes`, in the key `idle_stop_minutes`: a whole number of minutes from 1 to 1440. With no key, with `null` or with another value, the grace time is 10 minutes, and the service logs another value. `status` gives the grace time in force (`idle_stop_minutes`). The grace time counts from the last use, from each `start` and each start at a use, and for an adopted Chrome from the service's start; a start of the service's own (a restart by the supervisor, a move) does not start it again.",
  "No crash. A stop by use is no fault: the unit record says `wanted: false`, so the supervisor starts nothing after it, and the fail-closed watch counts no Chrome.",
  "After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time a request gets that moment's answer at once (C11's readiness 503), with no start, and `state` stays `failed closed`. A run of fail-closed stops of Chromes that a use started sends its `stopped` once: each later stop of the run sets `last_stop` only, until a Chrome stays up past the watch's 60 s.",
  "The update. A newer Google Chrome that waits shows as `pending` in `update`, in `status` and in the `chrome` event: it moves at the next stop by use, and the next start runs it on its probation. The move after the idle hour stays the floor.",
  "`start` and `stop` stay for the daemon's own needs (the switch-off, the uninstall, `stop --all`), for tests, for the operator's Start and for an agent's start (`kind: token`, a start at a use). A use after a `stop` starts Chrome again.",
];

// Review-120's fix round (board ab-v16.94.11): each text that the round changed, from the PR's first head (old) to the
// round's text (new); each old text is gone. The PR body's part "Review round 1" lists them for the daemon lead.
const USE_RULE_R1: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "B1, B2, P1, P2 and notes 1, 3 to 6 and 11: the part on the start and the stop by use", "old": "**The start and the stop by use (board ab-v16.94.11).** The operator answered Q5 on board item ab-1n8 (2026-11-10, confirmed): \"starts/stops should be automatic. when all agents stop using the browser it stops. when at least 1 agent uses it, it starts. the control plane layer is always active to receive data from any agent at all times. but chrome can start/stop at will.\" The service's doors (the agent door, the control door and the MCP path) run at all times and take each request, also while Chrome does not run; Chrome and Xvfb run only while agents use them. - The use. An agent uses the browser while a client connection of the agent door is open (a CDP client of the endpoint, the MCP's own among them), while a bridge request or a send (`import`) runs, while an MCP session is open, and while a request waits for the browser (below). The time since the last request or send counts too, so a use between two checks of the service is not lost. - The start at a use. An upgrade of the agent door, or a request of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11) waits when its scope is a session of the last `set_sessions` and `control` is not `false`: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the requests that wait), and the request waits until the browser takes it, at most 60 s; then its checks run again (C11). An `import` starts Chrome too, before its wait for the receiver. With no `config` yet, or with `enabled: false`, a use starts nothing. - `state` is `starting` from the first moment of a start at a use, and each start at a use sends `ready` with its new `chrome_pid`. - A start at a use that fails. Each request that waits for it gets the 503 `The agent browser could not get ready: <reason>.` (C11), where `<reason>` is the start's error text, as `start` answers it. `stopped` with the reason `start_failed` goes out once for a run of failed starts at a use, until a start works, and `last_stop` carries it. The operator's text gets `The last start at an agent's use failed: <reason>.` For 10 s after a failed start at a use, a request gets the same 503 at once, with no new start. - The stop by use. When Chrome runs and no agent used the browser for the grace time, the service stops Chrome and Xvfb (the owner rule first) and sends `stopped` with the reason `idle` and no `by`; `last_stop` carries it, and `state` is `off`. The profile stays on disk, so sign-ins and cookies stay. No stop comes while a client connection is open, while a request or a send runs, or while a start, a stop or a move of Chrome runs. A request that comes during the stop waits for its end, then starts Chrome again. - The grace time. `config` takes it as data from agentwatch's `browser.idle_stop_minutes`, in the key `idle_stop_minutes`: a whole number of minutes from 1 to 1440. With no key, with `null` or with another value, the grace time is 10 minutes, and the service logs another value. `status` gives the grace time in force (`idle_stop_minutes`). The grace time counts from the last use, from each start of Chrome, and for an adopted Chrome from the service's start. - No crash. A stop by use is no fault: the unit record says `wanted: false`, so the supervisor starts nothing after it, and the fail-closed watch counts no Chrome. - The update. A newer Google Chrome that waits shows as `pending` in `update`, in `status` and in the `chrome` event: it moves at the next stop by use, and the next start runs it on its probation. The move after the idle hour stays the floor. - `start` and `stop` stay for the daemon's own needs (the switch-off, the uninstall, `stop --all`) and for tests. A use after a `stop`, or after a stop of the fail-closed watch, starts Chrome again.", "text": "**The start and the stop by use (board ab-v16.94.11).** The operator answered Q5 on board item ab-1n8 (2026-11-10, confirmed): \"starts/stops should be automatic. when all agents stop using the browser it stops. when at least 1 agent uses it, it starts. the control plane layer is always active to receive data from any agent at all times. but chrome can start/stop at will.\" The service's doors (the agent door, the control door and the MCP path) run at all times and take each request, also while Chrome does not run; Chrome and Xvfb run only while agents use them. - The use. Only an agent's real activity, and the operator's send, is a use: nothing of the service's own keeps Chrome up. An agent uses the browser while its client connection of the agent door is open (a CDP client that the walk admitted: a stop of Chrome would break that client, so it counts by being open), while a client message of such a connection runs, while a tool call of an MCP session runs, and while a request waits for the browser (below); the operator's send (`import`) is a use while it runs. The time since the last such client message, send or tool call counts too, so a use between two checks of the service is not lost. An MCP session counts only by its tool calls, while Chrome runs and at step 8 (C11). A tool call that the MCP runs (not a call of one of the service's own tools) whose client closed its connection is no use from that close on, also when the MCP runs it on to its answer (C11); a call of one of the service's own tools with a local admission stays a use until its method ends (the sign-in act's method, or PageFetch's), also after its client's close (C11, the sign-in act and PageFetch). An open MCP session, its other requests (`initialize`, `tools/list`, `ping`, a notification, a GET and a DELETE) and the MCP's own connection to the agent door are no use: that connection counts neither by being open nor by its messages, because its Playwright sends commands of its own (for example when a page attaches a child target). The model's own bridge calls (its content-settings calls at each allowlist line, its steps at a link up), the pushes of the lists and their confirms, and a tab's events are no use. - The start at a use. An upgrade of the agent door, or a tool call of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`, goes to the start at a use; another request of the MCP path then passes step 8 with no start (C11). First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that no confirm can name (a scope that two live sessions share), the session check with the roots of the scope's sessions in `set_sessions`, and a scope with no list (not on the MCP path: there a scope with no list, or with a list with no site, passes, and each tool call of it starts Chrome; board ab-v16.104). Their answer comes at once: the request is not held, and it is no use. A live session's scope that the next object leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes these checks: only a push and its confirm, which need Chrome, name it. Only a request that would pass every check but the link starts Chrome and Xvfb (one start for all the requests that wait), and it waits until the browser takes it and the line names its scope, at most 60 s in all (the wait for a stop by use that runs, the start and the readiness); then its checks run again (C11). With no `config` yet, or with `enabled: false`, a use starts nothing. After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own. - An `import` (the operator's send) starts Chrome too, before its wait for the receiver, also with `control: false` and with no live session: it is the operator's own act on the browser's profile, not an agent's request, and `control: false` closes only the agents' doors. With `enabled: false` it starts nothing. When its start fails, the import answers at once with the send's text of that error. In the hold-off after a fail-closed stop (below) it starts nothing and answers at once with the send's text of that moment, `the agent extension is not connected`. - `state` is `starting` from the first moment of a start at a use, and while a request waits for the end of a stop by use. Each start at a use sends `ready` with its new `chrome_pid`. - A start at a use that fails. Each request that waits for it gets the 503 `The agent browser could not get ready: <reason>.` (C11), where `<reason>` is the start's error text, as `start` answers it. `stopped` with the reason `start_failed` goes out once for a run of failed starts at a use, until a start works, and `last_stop` carries it. The operator's text gets `The last start at an agent's use failed: <reason>.` For 10 s after a failed start at a use, a request gets the same 503 at once, with no new start; a `config` that changed ends that time. A stop that comes during the start (the daemon's `stop`, also during the wait for an install, or `enabled: false`) is that stop, not a failed start: no `start_failed`, no hold-off, and the request gets that moment's answer. - The stop by use. When Chrome runs and no agent used the browser for the grace time, the service stops Chrome and Xvfb (the owner rule first) and sends `stopped` with the reason `idle` and no `by`; `last_stop` carries it, and `state` is `off`. The profile stays on disk, so sign-ins and cookies stay. No stop comes while an agent's client connection is open, while a client message, a send or a tool call runs, or while a start, a stop or a move of Chrome runs. A request that comes during the stop waits for its end, then starts Chrome again. An open MCP session stays open over a stop by use: at its next tool call the request waits for the start at a use, and the MCP's browser connects again with a new ticket (C11). - The grace time. `config` takes it as data from agentwatch's `browser.idle_stop_minutes`, in the key `idle_stop_minutes`: a whole number of minutes from 1 to 1440. With no key, with `null` or with another value, the grace time is 10 minutes, and the service logs another value. `status` gives the grace time in force (`idle_stop_minutes`). The grace time counts from the last use, from each `start` and each start at a use, and for an adopted Chrome from the service's start; a start of the service's own (a restart by the supervisor, a move) does not start it again. - No crash. A stop by use is no fault: the unit record says `wanted: false`, so the supervisor starts nothing after it, and the fail-closed watch counts no Chrome. - After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time a request gets that moment's answer at once (C11's readiness 503), with no start, and `state` stays `failed closed`. A run of fail-closed stops of Chromes that a use started sends its `stopped` once: each later stop of the run sets `last_stop` only, until a Chrome stays up past the watch's 60 s. - The update. A newer Google Chrome that waits shows as `pending` in `update`, in `status` and in the `chrome` event: it moves at the next stop by use, and the next start runs it on its probation. The move after the idle hour stays the floor. - `start` and `stop` stay for the daemon's own needs (the switch-off, the uninstall, `stop --all`), for tests, for the operator's Start and for an agent's start (`kind: token`, a start at a use). A use after a `stop` starts Chrome again."},
  {"file": "C12", "why": "note 7: the fake's state after a stopped idle", "old": "a test sends `stopped` with the reason `idle` on its standard input.", "text": "a test sends `stopped` with the reason `idle` on its standard input, and then its `state` is `off` and its `last_stop` carries the reason `idle` with no `by`, as the service's."},
  {"file": "C11", "why": "B1, B3, P1, P2 and note 1: the start at a use before the upgrade", "old": "- The start at a use (the service; board ab-v16.94.11; C12, the start and the stop by use). In the service, an upgrade that step 4 refuses with `its extension is not connected` or `its extension has not confirmed the allowlist`, of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`, waits: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the upgrades that wait), and the upgrade waits until the service is ready, at most 60 s. Then steps 1 to 8 run again, and the client gets their answer: the connection, or the 503 of that moment. - While the service stops Chrome for lack of use, step 4 gives `its extension is not connected`, so a new upgrade waits for the stop's end, then starts Chrome again. - A start at a use that fails gives each upgrade that waits for it 503 `The agent browser could not get ready: <reason>.`, where `<reason>` is the start's error text (C12's answer of `start`). For 10 s after it, an upgrade gets that 503 at once, with no new start. - No other answer waits: the Origin's 403, the 404, step 3's answers, an extension too old, the roots without `--peer-check`, a scope that no session of the last `set_sessions` has, `browser.control: false`, the no-list 503 and the session's 403 come at once, as above. The relay of the old path (`agent-browser relay`) never waits.", "text": "- The start at a use (the service; board ab-v16.94.11; C12, the start and the stop by use). In the service, an upgrade that step 4 refuses with `its extension is not connected` or `its extension has not confirmed the allowlist`, of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`, goes to the service's start at a use. First the service makes steps 5 to 7 from its own snapshot, while Chrome is down, in their order: a scope that no confirm can name (a scope that two live sessions share) gets the no-list 503; the session check with the roots of the scope's sessions in `set_sessions` (a connection from the service's own pid passes only with a live ticket of its scope) gets the session's 403; a scope with no list gets the no-list 503. Each comes at once, with no wait and no start. A live session's scope that the next `set_scopes` leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes step 5: only a push and its confirm, which need Chrome, name it. Only an upgrade that passes them waits: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the upgrades that wait), and the upgrade waits until the service is ready and its line names the scope, at most 60 s in all (also the wait for a stop by use that runs, and the start). Then steps 1 to 8 run again, and the client gets their answer: the connection, or the 503 of that moment. - While the service stops Chrome for lack of use, step 4 gives `its extension is not connected`, so a new upgrade waits for the stop's end, then starts Chrome again. - A start at a use that fails gives each upgrade that waits for it 503 `The agent browser could not get ready: <reason>.`, where `<reason>` is the start's error text (C12's answer of `start`). For 10 s after it, an upgrade gets that 503 at once, with no new start. After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time an upgrade gets the 503 of that moment at once. - No other answer waits: the Origin's 403, the 404, step 3's answers, an extension too old, the roots without `--peer-check`, a scope that no session of the last `set_sessions` has, `browser.control: false`, the no-list 503 and the session's 403 come at once, as above. The relay of the old path (`agent-browser relay`) never waits. - An upgrade whose client leaves while it waits gets no answer, and no connection opens for it. At the service's stop, the socket of each upgrade that waits closes. - An MCP session stays open over a stop by use: its next tool call starts Chrome at step 8 of the MCP path, and the MCP's browser connects again with a new ticket (the MCP inside the service, below)."},
  {"file": "C11", "why": "B1 and B3: step 8 of the MCP path", "old": "8. The readiness and the scope's list: the 503s of steps 4, 5 and 7 before the upgrade, with their texts. A request that this step refuses with `its extension is not connected` or `its extension has not confirmed the allowlist` waits for the service's start at a use, as an upgrade does (the start at a use, above), with no body timeout while it waits; then steps 3 to 8 run again, and a start that failed gives its 503 here.", "text": "8. The readiness: the 503s of step 4 before the upgrade, with their texts. A scope with no list, or with a list with no site, gets no 503 at this step (below). While this step would refuse with `its extension is not connected` or `its extension has not confirmed the allowlist` (Chrome is down, or its lists are not confirmed yet), a scope that no confirm can name gets the no-list 503 at once from the service's own snapshot (the start at a use, above); else the request passes this step with no start, and a request that needs no browser (`initialize`, `tools/list`, `ping`, a notification, a GET, a DELETE) goes on. Only a `tools/call` that the allow list takes then goes to the service's start at a use, as an upgrade does: it starts Chrome and waits, then steps 3 to 8 run again; a start that failed, or a check that still fails, gives its answer to that call. A tool call whose client leaves while it waits never reaches the MCP."},
  {"file": "SD", "why": "note 8: section 7.1, the start and stop row", "old": "| `start`, `stop` (`by.kind`: `operator` or `token`) | Starts or stops Chrome and Xvfb. Today's rule stays during the move (the API token may start and stop); Q5 asks about a change. |", "text": "| `start`, `stop` (`by.kind`: `operator` or `token`) | Starts or stops Chrome and Xvfb, for the daemon's own needs (the switch-off, the uninstall, `stop --all`) and for tests: the operator answered Q5 (section 19), and in the service start and stop are automatic, by use (C12, the start and the stop by use; board ab-v16.94.11). |"},
  {"file": "SD", "why": "note 8: section 11, the security row of start and stop", "old": "| Start and stop | the API token or a web login (#643 open) | unchanged during the move; each op names its caller's kind; Q5 asks about a change |", "text": "| Start and stop | the API token or a web login (#643 open) | automatic, by use (Q5's answer, section 19; board ab-v16.94.11): only an agent's real activity starts Chrome or keeps it up; the control door's `start` and `stop` stay for the daemon's own needs, each op with its caller's kind |"},
  {"file": "SD", "why": "note 8: section 5.6, start and stop", "old": "- **Start and stop** of the agent browser (Chrome and Xvfb) keep today's rule during the move. The control door takes them from the daemon. The daemon takes them from a password login or from the API token, as today (an agent's `endpoint` wait sends a start). Each op names its caller's kind (section 7.1), so the service logs who asked. The operator answered Q5 (section 19): start and stop are automatic, by use (board ab-v16.94.11; C12, the start and the stop by use): a request that needs the browser starts Chrome and Xvfb, and they stop when no agent used them for the grace time (agentwatch's `browser.idle_stop_minutes`, 10 minutes by default). The service process itself starts with its unit at login.", "text": "- **Start and stop** of the agent browser (Chrome and Xvfb) keep today's rule on the old path, until a box switches. In the service they are automatic, by use (below); the control door takes `start` and `stop` from the daemon for its own needs (the switch-off, the uninstall, `stop --all`) and for tests, from a password login or from the API token. Each op names its caller's kind (section 7.1), so the service logs who asked. The operator answered Q5 (section 19): start and stop are automatic, by use (board ab-v16.94.11; C12, the start and the stop by use): a request that needs the browser starts Chrome and Xvfb, and they stop when no agent used them for the grace time (agentwatch's `browser.idle_stop_minutes`, 10 minutes by default). Only an agent's real activity counts: nothing of the service's own keeps Chrome up. The service process itself starts with its unit at login."},
  {"file": "SD", "why": "note 8: section 1, the move", "old": "The move keeps today's rule for start and stop; Q5 asks the operator about a change.", "text": "The old path keeps today's rule for start and stop; in the service they are automatic, by use (Q5's answer, section 19)."},
  {"file": "SD", "why": "note 8: section 14, what changes", "old": "The rule for start and stop stays as today during the move; Q5 asks the operator about a change.", "text": "The rule for start and stop stays as today on the old path; in the service they are automatic, by use (Q5's answer, section 19; board ab-v16.94.11)."},
  {"file": "SD", "why": "B2 and P1: section 19, the details that the board task picked", "old": "Board ab-v16.94.11 picked these details (C12, the start and the stop by use; C11, the start at a use): the use is an open client connection of the agent door (the MCP's own among them), a bridge request or a send that runs, an MCP session, and a request that waits for the browser; the grace time is agentwatch's `browser.idle_stop_minutes`, a whole number of minutes from 1 to 1440, 10 by default; a request waits at most 60 s for a start at a use; a start at a use that fails gives its reason to the waiting requests, and for 10 s to each new one with no new start.", "text": "Board ab-v16.94.11 picked these details (C12, the start and the stop by use; C11, the start at a use): the use is only an agent's real activity: an agent's open client connection of the agent door, a client message, a send or an MCP tool call that runs, and a request that waits for the browser (an open MCP session, the MCP's own connection and the service's own calls are no use); the grace time is agentwatch's `browser.idle_stop_minutes`, a whole number of minutes from 1 to 1440, 10 by default; a request waits at most 60 s for a start at a use; a start at a use that fails gives its reason to the waiting requests, and for 10 s to each new one with no new start."},
];
test("review-120: C12, C11 and the service design say each text of the fix round exactly, and no replaced text", () => {
  const files: Record<string, string> = { C12, C11, SD: SERVICE_DESIGN };
  assert.equal(USE_RULE_R1.length, 10);
  for (const e of USE_RULE_R1) {
    assert.ok(says(files[e.file], useNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  // Note 8: no row of the design says any more that Q5 asks about a change.
  assert.ok(!/Q5 asks (the operator )?about a change/.test(flat(SERVICE_DESIGN)), "the design's stale rows are gone");
});

// After the narrow re-check (review-120b): each text that the change made, from the round's head 714c4e2 (old) to the
// change (new); each old text that the new one does not hold is gone. The PR body's part "After the narrow re-check"
// lists them for the daemon lead.
const USE_RULE_R2: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "O1, O2 and the send: the use", "old": "- The use. Only an agent's real activity is a use: nothing of the service's own keeps Chrome up. An agent uses the browser while its client connection of the agent door is open (a CDP client that the walk admitted: a stop of Chrome would break that client, so it counts by being open), while a client message of any connection of the agent door (the MCP's own among them) runs, while a send (`import`) runs, while a tool call of an MCP session runs, and while a request waits for the browser (below). The time since the last client message, send or tool call counts too, so a use between two checks of the service is not lost. An open MCP session and the MCP's own connection to the agent door count only by their requests and their messages. The model's own bridge calls (its content-settings calls at each allowlist line, its steps at a link up), the pushes of the lists and their confirms, and a tab's events are no use.", "text": "- The use. Only an agent's real activity, and the operator's send, is a use: nothing of the service's own keeps Chrome up. An agent uses the browser while its client connection of the agent door is open (a CDP client that the walk admitted: a stop of Chrome would break that client, so it counts by being open), while a client message of such a connection runs, while a tool call of an MCP session runs, and while a request waits for the browser (below); the operator's send (`import`) is a use while it runs. The time since the last such client message, send or tool call counts too, so a use between two checks of the service is not lost. An MCP session counts only by its tool calls, while Chrome runs and at step 8 (C11). A tool call that the MCP runs (not a call of one of the service's own tools) whose client closed its connection is no use from that close on, also when the MCP runs it on to its answer (C11); a call of one of the service's own tools with a local admission stays a use until its method ends (the sign-in act's method, or PageFetch's), also after its client's close (C11, the sign-in act and PageFetch). An open MCP session, its other requests (`initialize`, `tools/list`, `ping`, a notification, a GET and a DELETE) and the MCP's own connection to the agent door are no use: that connection counts neither by being open nor by its messages, because its Playwright sends commands of its own (for example when a page attaches a child target). The model's own bridge calls (its content-settings calls at each allowlist line, its steps at a link up), the pushes of the lists and their confirms, and a tab's events are no use."},
  {"file": "C12", "why": "F1 and O1: the start at a use", "old": "- The start at a use. An upgrade of the agent door, or a request of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`, goes to the start at a use. First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that its object does not name, the session check with the roots of `set_sessions`, and a scope with no list (on the MCP path also a list with no site). Their answer comes at once: the request is not held, and it is no use. Only a request that would pass every check but the link starts Chrome and Xvfb (one start for all the requests that wait), and it waits until the browser takes it, at most 60 s in all (the wait for a stop by use that runs, the start and the readiness); then its checks run again (C11). With no `config` yet, or with `enabled: false`, a use starts nothing. After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own.", "text": "- The start at a use. An upgrade of the agent door, or a tool call of the MCP path, that the readiness refuses because the link is down or the allowlist is not confirmed yet (C11), of a scope of a session of the last `set_sessions` while `control` is not `false`, goes to the start at a use; another request of the MCP path then passes step 8 with no start (C11). First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that no confirm can name (a scope that two live sessions share), the session check with the roots of the scope's sessions in `set_sessions`, and a scope with no list (not on the MCP path: there a scope with no list, or with a list with no site, passes, and each tool call of it starts Chrome; board ab-v16.104). Their answer comes at once: the request is not held, and it is no use. A live session's scope that the next object leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes these checks: only a push and its confirm, which need Chrome, name it. Only a request that would pass every check but the link starts Chrome and Xvfb (one start for all the requests that wait), and it waits until the browser takes it and the line names its scope, at most 60 s in all (the wait for a stop by use that runs, the start and the readiness); then its checks run again (C11). With no `config` yet, or with `enabled: false`, a use starts nothing. After a crash, a use waits for the supervisor's start after its backoff and starts no Chrome of its own."},
  {"file": "C12", "why": "the send in the hold-off", "old": "- An `import` (the operator's send) starts Chrome too, before its wait for the receiver, also with `control: false` and with no live session: it is the operator's own act on the browser's profile, not an agent's request, and `control: false` closes only the agents' doors. With `enabled: false` it starts nothing. When its start fails, the import answers at once with the send's text of that error.", "text": "- An `import` (the operator's send) starts Chrome too, before its wait for the receiver, also with `control: false` and with no live session: it is the operator's own act on the browser's profile, not an agent's request, and `control: false` closes only the agents' doors. With `enabled: false` it starts nothing. When its start fails, the import answers at once with the send's text of that error. In the hold-off after a fail-closed stop (below) it starts nothing and answers at once with the send's text of that moment, `the agent extension is not connected`."},
  {"file": "C11", "why": "F1: the start at a use before the upgrade", "old": "- The start at a use (the service; board ab-v16.94.11; C12, the start and the stop by use). In the service, an upgrade that step 4 refuses with `its extension is not connected` or `its extension has not confirmed the allowlist`, of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`, goes to the service's start at a use. First the service makes steps 5 to 7 from its own snapshot, while Chrome is down, in their order: a scope that the object of its next `set_scopes` does not name gets the no-list 503; the session check with the roots of `set_sessions` (a connection from the service's own pid passes only with a live ticket of its scope) gets the session's 403; a scope with no list gets the no-list 503. Each comes at once, with no wait and no start. Only an upgrade that passes them waits: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the upgrades that wait), and the upgrade waits until the service is ready, at most 60 s in all (also the wait for a stop by use that runs, and the start). Then steps 1 to 8 run again, and the client gets their answer: the connection, or the 503 of that moment.", "text": "- The start at a use (the service; board ab-v16.94.11; C12, the start and the stop by use). In the service, an upgrade that step 4 refuses with `its extension is not connected` or `its extension has not confirmed the allowlist`, of a scope of a session of C12's last `set_sessions` while `browser.control` is not `false`, goes to the service's start at a use. First the service makes steps 5 to 7 from its own snapshot, while Chrome is down, in their order: a scope that no confirm can name (a scope that two live sessions share) gets the no-list 503; the session check with the roots of the scope's sessions in `set_sessions` (a connection from the service's own pid passes only with a live ticket of its scope) gets the session's 403; a scope with no list gets the no-list 503. Each comes at once, with no wait and no start. A live session's scope that the next `set_scopes` leaves out only for the restart gate (a launch after the service's start) or for rule 2 (a name that ended while Chrome was off) passes step 5: only a push and its confirm, which need Chrome, name it. Only an upgrade that passes them waits: when Chrome does not run, the service starts Chrome and Xvfb (one start for all the upgrades that wait), and the upgrade waits until the service is ready and its line names the scope, at most 60 s in all (also the wait for a stop by use that runs, and the start). Then steps 1 to 8 run again, and the client gets their answer: the connection, or the 503 of that moment."},
  {"file": "C11", "why": "O1: the MCP session over a stop by use", "old": "- An MCP session stays open over a stop by use: at its next tool call the request waits at step 8 of the MCP path, and the MCP's browser connects again with a new ticket (the MCP inside the service, below).", "text": "- An MCP session stays open over a stop by use: its next tool call starts Chrome at step 8 of the MCP path, and the MCP's browser connects again with a new ticket (the MCP inside the service, below)."},
  {"file": "C11", "why": "O1: step 8 of the MCP path", "old": "8. The readiness and the scope's list: the 503s of steps 4, 5 and 7 before the upgrade, with their texts. A request that this step refuses with `its extension is not connected` or `its extension has not confirmed the allowlist` goes to the service's start at a use, as an upgrade does (the start at a use, above): a scope with no list, or a list with no site, gets the no-list 503 at once first; else the request waits, with no body timeout while it waits; then steps 3 to 8 run again, and a start that failed gives its 503 here. A request whose client leaves while it waits never reaches the MCP.", "text": "8. The readiness: the 503s of step 4 before the upgrade, with their texts. A scope with no list, or with a list with no site, gets no 503 at this step (below). While this step would refuse with `its extension is not connected` or `its extension has not confirmed the allowlist` (Chrome is down, or its lists are not confirmed yet), a scope that no confirm can name gets the no-list 503 at once from the service's own snapshot (the start at a use, above); else the request passes this step with no start, and a request that needs no browser (`initialize`, `tools/list`, `ping`, a notification, a GET, a DELETE) goes on. Only a `tools/call` that the allow list takes then goes to the service's start at a use, as an upgrade does: it starts Chrome and waits, then steps 3 to 8 run again; a start that failed, or a check that still fails, gives its answer to that call. A tool call whose client leaves while it waits never reaches the MCP."},
];
test("review-120b: C12 and C11 say each text of the change exactly (F1, O1, O2 and the send in the hold-off), and no replaced text", () => {
  const files: Record<string, string> = { C12, C11, SD: SERVICE_DESIGN };
  assert.equal(USE_RULE_R2.length, 6);
  for (const e of USE_RULE_R2) {
    assert.ok(says(files[e.file], useNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(says(C12, "An MCP session counts only by its tool calls, while Chrome runs and at step 8 (C11)."));
  assert.ok(says(C11, "a request that needs no browser (`initialize`, `tools/list`, `ping`, a notification, a GET, a DELETE) goes on"));
});

test("board ab-v16.94.11: C12, C11 and the service design say each new text of the start and the stop by use exactly, and no replaced text", () => {
  const files: Record<string, string> = { C12, C11, SD: SERVICE_DESIGN };
  assert.equal(USE_RULE.length, 19);
  for (const e of USE_RULE) {
    assert.ok(says(files[e.file], useNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  // C12 stays transport-neutral: it names no MCP port.
  assert.ok(!/MCP port|--test-mcp-port|agent-browser-mcp\.socket/.test(C12), "C12 names no MCP port");
});

test("board ab-v16.94.11: C12's part on the start and the stop by use holds exactly its sentences, before the event stream; no agent's text in it names a command", () => {
  const P = part(C12, USE_HEADING);
  assert.ok(P, "the part");
  const items = P.trim().split("\n- ").map((x) => flat(x).trim());
  // Board ab-xxh: the Mac's end is the item after "No crash.".
  const now = USE_PART.map(changedNow);
  now.splice(now.findIndex((x) => x.startsWith("No crash.")) + 1, 0, flat(MAC_END_ITEM));
  now.splice(now.findIndex((x) => x.startsWith("The start at a use.")) + 1, 0, flat(START_NEEDS_SITES), flat(START_HOLD));
  // The Mac profiles design, 5.6: the starts that a gate holds is the item after the start hold.
  now.splice(now.indexOf(flat(START_HOLD)) + 1, 0, profilesItem("The starts that a gate holds"));
  assert.deepEqual(items, now.map((x) => programsNow(profilesNow(x))), "the part holds exactly its sentences, in order");
  // Board ab-t30.34: the use of browser_press_hold with each admission, and the old end of the sentence is gone.
  assert.ok(says(C12, HOLD_USE.text) && !says(C12, HOLD_USE.old));
  assert.ok(C12.indexOf(`**${USE_HEADING}**`) < C12.indexOf("**The event stream (service to daemon; the daemon lead's C8).**"), "before the event stream");
  assert.ok(!/\/home\//.test(P) && !/MCP port/.test(P));
});

test("board ab-xxh: C12 says each text of the Mac's end exactly (the stopped bullet, the start at a use, the new item after No crash., the event row, the Mac's paragraph), and no replaced text; C11 states no restart by a supervisor", () => {
  assert.equal(MAC_END.length, 5);
  for (const e of MAC_END) {
    assert.ok(says(C12, profilesNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  // The changed sentences keep their old words at their start, so the texts of earlier boards still hold (useNow).
  for (const e of MAC_END.filter((x) => x.old)) assert.ok(flat(e.text).startsWith(flat(e.old).replace(/ \|$/, "").replace(/\.$/, "")), e.why);
  assert.ok(!/supervisor/.test(C11), "C11 names no supervisor's start again");
});

test("board ab-v16.94.11: the values and texts of the contracts are the code's: the grace time, the wait, the retry, the failed start's texts, the state texts, and the vectors' lines", async () => {
  const p = await import("../src/service/unit/part.ts");
  assert.deepEqual([p.IDLE_STOP_DEFAULT_MINUTES, p.IDLE_STOP_MAX_MINUTES, p.USE_WAIT_MS, p.USE_RETRY_MS, p.FAIL_HOLD_MS], [10, 1440, 60_000, 10_000, 60_000]);
  assert.ok(says(C12, "a use starts Chrome again at most once in 60 s") && says(C11, "a use starts Chrome again at most once in 60 s"));
  assert.equal(p.useFailed("<reason>"), "The agent browser could not get ready: <reason>.");
  assert.ok(says(C12, "`The agent browser could not get ready: <reason>.`") && says(C11, "503 `The agent browser could not get ready: <reason>.`"));
  assert.ok(says(C12, "The operator's text gets `The last start at an agent's use failed: <reason>.`"));
  // I2: no agent's text of a state names a stop or a start; the operator's texts name no start on the Browser page.
  for (const t of Object.values(p.STATE_TEXTS)) {
    assert.doesNotMatch(t.agent_text, /\b(stop|start|restart)/i);
    assert.doesNotMatch(t.operator_text, /Browser page/);
  }
  assert.deepEqual(control.state.texts.off, p.STATE_TEXTS.off, "the vectors' texts of off are the service's");
  // The vectors: config r1 carries the grace time, status q1 gives it, a stopped idle and a chrome pending event.
  const r1 = control.requests.find((v: any) => v.req.id === "r1").req;
  assert.equal(r1.idle_stop_minutes, 10);
  assert.equal(control.requests.find((v: any) => v.req.id === "q1").res.data.idle_stop_minutes, 10);
  assert.ok(control.events.some((v: any) => v.ev.ev === "stopped" && v.ev.reason === "idle" && Object.keys(v.ev).length === 3));
  assert.ok(control.events.some((v: any) => v.ev.ev === "chrome" && v.ev.update === "pending"));
});

test("board ab-v16.94.19: the Mac's Load-unpacked values in C12 are the code's: the folder, the watch's waits, the operator's sentence", async () => {
  const crx = await import("../src/service/package/crx.ts");
  const watch = await import("../src/service/unit/watch.ts");
  const unitPart = await import("../src/service/unit/part.ts");
  assert.equal(crx.PACKAGE_FOLDER, "agent-package");
  assert.deepEqual([watch.LOAD_HOLD_MS, watch.LOAD_NOTE_MS, watch.RECEIVER_MISSING_MS], [5 * 60_000, 15_000, 60_000]);
  // The code's sentence with the state folder's placeholder is C12's, the folder in backticks there.
  const code = `The agent extension did not connect to the agent Chrome. If it is not loaded there yet: ${unitPart.loadNote("<state folder>")}.`;
  assert.equal(code, MAC_LOAD_SENTENCE.replace(/`/g, ""));
  assert.ok(says(part(C12, "The command (stage 1b part 1)."), MAC_LOAD_SENTENCE));
});

test("board ab-v16.116: C12 says the Mac's sentences after the Load unpacked sentence when Chrome turned the receiver off, the reason of developer mode, the reads and the link-up that clears them, and the send's two texts; they are the code's, and C12's Load unpacked sentence stays", async () => {
  const unitPart = await import("../src/service/unit/part.ts") as Record<string, any>;
  const access = await import("../src/service/unit/access.ts");
  const send = await import("../src/service/signin/send-text.ts");
  const P = part(C12, "The command (stage 1b part 1).");
  assert.ok(says(P, MAC_LOAD_SENTENCE), "the Load unpacked sentence stays");
  assert.equal(access.DEVELOPER_MODE_REASON, 1 << 24);
  const off = /and after it one more: "(Chrome turned the agent extension off [^"]*?)" when the reasons hold 16777216 \(1 << 24: an unpacked extension while developer mode is off\), else "(Chrome lists the agent extension [^"]*?)", where `<reasons>` is `disable reason <n>`, or `disable reasons <n>, <n>` for more than one\./.exec(flat(P));
  assert.ok(off, "C12 names both sentences and <reasons>");
  assert.equal(unitPart.RECEIVER_OFF_TEXT, off[1]);
  assert.equal(unitPart.receiverOffNote([16777216]), off[1]);
  assert.equal(unitPart.receiverOffNote([1]), off[2].replace("<reasons>", "disable reason 1"));
  assert.equal(unitPart.receiverOffNote([1, 4096]), off[2].replace("<reasons>", "disable reasons 1, 4096"));
  for (const s of [
    "When the service's latest read of the agent profile says that Chrome turned the receiver off (board ab-v16.116: the receiver's entry, from `Default/Secure Preferences` when that file holds it, else from `Default/Preferences`, has a `disable_reasons` value that is not 0;",
    "`operator_text` gets that sentence in each state, also after a receiver linked on that Chrome and while no Chrome runs,",
    "The read writes no file. It comes after 15 s with no receiver, at the end of a use's or a send's wait with no receiver, at the watch's stop of a Chrome with no receiver, and at a status read while an agent Chrome runs with the Load unpacked sentence or after an off read, at most every 30 s.",
    "The latest read decides, whichever agent Chrome it was for, until a receiver links again: a link-up clears it.",
    "A file that cannot be read or is not a JSON object, an entry with no such reason, and no entry give no off read. The agent's text gets no sentence.",
  ]) assert.ok(says(P, s), s);
  assert.equal(unitPart.ACCESS_REREAD_MS, 30_000);
  // The send's two texts, in the import's paragraph, are sendText's with the service's off texts.
  const L = part(C12, "The lists, the scopes, the prompts and the sign-ins (stage 1c).");
  const texts = /the text is `(The sign-in for <domain> was not sent: [^`]*?)` on the Mac, and `(The sign-in for <domain> was not sent: [^`]*?)` on Linux\./.exec(flat(L));
  assert.ok(texts, "C12 names the send's two texts");
  assert.equal(send.sendText("<domain>", send.RECEIVER_OFF_SEND_TEXT.mac).text, texts[1]);
  assert.equal(send.sendText("<domain>", send.RECEIVER_OFF_SEND_TEXT.linux).text, texts[2]);
  assert.ok(says(L, "When the 45 s wait ends with no receiver and the service's read of the agent profile then says that Chrome turned the receiver off (board ab-v16.116;"));
  assert.ok(says(L, "A failed import answers the Browser pane's text of the send (today's `send_text`), for example `The agent browser did not answer the sign-in for <domain> in time: it can be sent in part or in full.`"), "the old sentence stays");
});

test("board ab-v16.118: C12 names the receiver_off event (its row, when it comes, the read right before a start, its bound of reasons) and the status field receiver_off (its form, its at in last_stop's form, its clear rule); they are the code's, and no sentence of board ab-v16.116 changes", async () => {
  const access = await import("../src/service/unit/access.ts");
  const row = table(C12, "| Event | Fields |").get("receiver_off");
  assert.ok(row, "the event table's row");
  assert.equal(row![0], "`reason` (`developer_mode` when the receiver's `disable_reasons` hold 16777216, also past the first 8, else `other`), `reasons` (at most 8 integers, each > 0: the first 8 of the receiver's `disable_reasons` values that are integers greater than 0), `chrome_pid` (an integer, or `null`); board ab-v16.118");
  assert.equal(access.OFF_REASONS_MAX, 8);
  assert.equal(access.DEVELOPER_MODE_REASON, 16777216);
  assert.deepEqual(access.offFields([16777216], 7), { reason: "developer_mode", reasons: [16777216], chrome_pid: 7 });
  assert.deepEqual(access.offFields([1, 2, 3, 4, 5, 6, 7, 8, 9], null), { reason: "other", reasons: [1, 2, 3, 4, 5, 6, 7, 8], chrome_pid: null });
  assert.deepEqual(access.offFields([0, -1, 1.5, 1, 2, 3, 4, 5, 6, 7, 8, 16777216], 7), { reason: "developer_mode", reasons: [1, 2, 3, 4, 5, 6, 7, 8], chrome_pid: 7 }, "reason from all the values; reasons: the first 8 integers greater than 0");
  sayAll(part(C12, "The ops of stage 1b part 1"), [
    "`receiver_off` (board ab-v16.118) comes at most once for each agent Chrome, at the first read of the agent profile that says that Chrome turned the receiver off (the reads of board ab-v16.116, in \"The command (stage 1b part 1)\" and at the end of an `import`'s wait with no receiver), and from board ab-v16.118 also at a read right before each start of Chrome, after the service's own writes into the profile, on Linux and on the Mac.",
    "The event says that the profile said off at that read: a read right before a start shows the profile as Chrome left it at its last exit.",
    "That read counts for the Chrome that the start starts: its event has `chrome_pid` `null`, that Chrome's later reads send no second one, and on the Mac `operator_text` gets the sentences of the off read at once.",
    "Else `chrome_pid` is the pid of the agent Chrome that the read is for (also one that the watch has just stopped), or `null` for a read while no Chrome runs. A read while no Chrome runs sends it only when the off state begins there (no event since the last clear); while the off state goes on, it sends nothing.",
    "A read that says not off, or a receiver's link-up, ends that state, and a later off read sends it again. A read whose result is unknown sends nothing and ends nothing.",
    // Board ab-v16.119: "each >= 0" became "each > 0" here and in the event row (the code and the vectors: > 0).
    "`reasons` holds at most 8 integers, each > 0: the first 8 of the values that are integers greater than 0; `reason` comes from all of them.",
  ]);
  const D = part(C12, "The data of the reads (stage 1a).");
  sayAll(D, [
    "`receiver_off` (board ab-v16.118) is `null`, or `{\"reason\",\"reasons\",\"chrome_pid\",\"at\"}` while the service's latest read of the agent profile says that Chrome turned the receiver off: that read's `reason`, `reasons` and `chrome_pid`, as in the `receiver_off` event (below), and its time in UTC (`at`, ISO 8601 in the form of `last_stop`'s `at`, for example `2026-11-24T12:19:45Z`).",
    "A read that says not off, or a receiver's link-up, makes it `null`; a read whose result is unknown keeps the field as it is. On the Mac each `status` makes the status read of the off check first (at most every 30 s). So a daemon that missed the event sees the state at its connect.",
    // Board ab-v16.119 changed the sentence after this one (the status row, the fake and the vectors; its test below).
    "The key is additive, as `mcp`'s `sessions`: a daemon that does not know it ignores it.",
  ]);
  // last_stop's form of `at`, which receiver_off's `at` takes (the part's isoNow gives both; test/service-mac.test.ts).
  assert.ok(says(D, "(ISO 8601, for example `2026-11-10T06:30:00Z`)"));
  // Added sentences only: the sentences of board ab-v16.116 stay (board ab-v16.119 added receiver_off to the status row).
  assert.ok(says(part(C12, "The command (stage 1b part 1)."), "The read writes no file. It comes after 15 s with no receiver, at the end of a use's or a send's wait with no receiver, at the watch's stop of a Chrome with no receiver, and at a status read while an agent Chrome runs with the Load unpacked sentence or after an off read, at most every 30 s."));
});

// Board ab-v16.119 (review-118 open point (a)): the sentence of board ab-v16.118 that said the status row, the fake's
// `status` and the vectors had no `receiver_off`, then the new sentences.
const V16_119_OLD = "The status row of the table above, the fake's `status` and the vectors do not have it yet.";
const V16_119_TEXT = [
  "The key is additive, as `mcp`'s `sessions`: a daemon that does not know it ignores it. From board ab-v16.119 the status row of the table above has it.",
  "The fake's `status` gives it as `null`, also after a `receiver_off` event on its standard input: the fake reads no agent profile.",
  "The vectors give it as `null` in the status read `q1`, and their events hold `receiver_off` with each `reason`.",
];
/** The top-level keys of C12's status row (the data of the reads), in the row's order. */
const statusRow = () => top(spans(table(C12, "| Read | Its answer's `data` |").get("status")![0])[0]);

test("board ab-v16.119: C12's status row has receiver_off after idle_stop_minutes, its bullet says that the row, the fake's status and the vectors have it, the vectors' q1 gives it null, and the fake's status is the vectors'", async () => {
  const D = part(C12, "The data of the reads (stage 1a).");
  assert.ok(!says(C12, V16_119_OLD), "the old sentence is gone");
  sayAll(D, V16_119_TEXT);
  // The fake's own rules (review of board ab-v16.119, M1): its standard input's receiver_off and its status.
  assert.ok(says(part(C12, "The fake service (`--fake`; the daemon lead's C10)."), "as the service's. A `receiver_off` line on its standard input goes to each connection as the event, and its `status` keeps `receiver_off` `null`: the fake reads no agent profile (board ab-v16.119)."), "the fake's part");
  // Board ab-dbm put cookie_loss after receiver_off.
  assert.deepEqual(statusRow().slice(-4, -2), ["idle_stop_minutes", "receiver_off"], "the row: receiver_off after idle_stop_minutes, as the unit part gives it");
  const q1 = control.requests.find((v: any) => v.req.id === "q1");
  assert.equal(q1.res.data.receiver_off, null, "q1: no off read");
  assert.ok(q1.note.includes("receiver_off null, board ab-v16.119"), "q1's note names it");
  // The fake's status answers q1 (test/service-control.test.ts runs every vector); here its keys are the row's.
  const { FakeService } = await import("../src/service/fake.ts");
  const fake = new FakeService({});
  const data = (fake.handle(q1.req as any) as { data: Record<string, unknown> }).data;
  assert.deepEqual(keysOf(data), [...statusRow().filter((k) => k !== "uses"), ...REPO_STATUS_KEYS, "starts_held", "programs"].sort(), "the fake's status has the row's keys but uses (the feature scope_uses only), and the keys of repo_profiles, starts_held and programs");
  assert.equal(data.receiver_off, null);
});

test("board ab-v16.119 (review-118 M7): the keys of the real service's status are C12's status row, so a key that the code adds without the row fails here; the service's parts give them (the Chrome unit, the lists, the MCP path, the stored sign-ins), and remote only with the hello's remote_scopes", { skip: process.platform !== "linux", timeout: 90_000 }, async () => {
  const { rmSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { Stage1a, startService } = await import("../src/service/service.ts");
  const { FakeTools, World } = await import("./fake-unit-world.ts");
  const { tempDir } = await import("./temp-dirs.ts");
  const row = [...statusRow()].sort();
  const w = new World();
  const tools = new FakeTools();
  const dir = tempDir("ab-c12-status-");
  // The service as agentwatch starts it on Linux (as test/service-card-pay.test.ts's wiring test): the lists, the Chrome
  // unit in a fake world, the native link, the MCP path and the stored sign-ins; no Chrome starts.
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ({ active: "active", sub: "running", mainPid: process.pid }), tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true, pid: 4242 }) },
    mcp: { listen: { port: 0 } },
    signIns: { protections: () => null },
    // The carrier's switch (stage 5 T4): the hello lists remote_scopes where the carrier rule can run (pidfd_open and
    // SO_PEERPIDFD); no gateway job runs, and no connection comes.
    gateway: { mainPid: async () => null, commandFile: join(dir, "gateway-command.json") },
  } as any);
  try {
    const features = (s.state.hello as { features: string[] }).features;
    assert.ok(features.includes("sign_ins"), "the stored sign-ins' part");
    assert.ok(s.part !== null && s.mcp !== null, "the Chrome unit's part and the MCP part");
    // remote is the key of a service whose hello lists remote_scopes (C12's feature rule; stage 5 T4). Where the carrier
    // rule cannot run, the hello has no remote_scopes and the service's own status has no remote: then only the part
    // below that lists only remote_scopes (over the same parts of this service) covers the remote rule.
    const remote = features.includes("remote_scopes");
    // `lease` is the key of the feature recording_lease (C12, the data of the reads), outside the row, as `blanket_template`
    // of the feature blanket_setup is.
    assert.ok(features.includes("recording_lease"), "the lease's part");
    // `max_profiles` and `profiles` are the keys of the feature repo_profiles (C12, the data of the reads), which the
    // hello lists while the pinned receiver has repo_scopes.
    assert.ok(features.includes("repo_profiles"), "the repo profiles' part");
    // `starts_held` is the key of the feature starts_held (the Mac profiles design, 5.6), which the Chrome unit's part lists.
    assert.ok(features.includes("starts_held"), "the Chrome unit's part");
    // `travel_key` and `travels` are the keys of the feature travel (C12, the travel), which the hello lists from the sign-ins' task.
    assert.ok(features.includes("travel"), "the travel's part");
    // `programs` is the key of the feature programs (C12, the programs), which the hello lists beside repo_profiles.
    assert.ok(features.includes("programs"), "the programs' part");
    const leased = [...row, "lease", "max_profiles", "profiles", "programs", "starts_held", "travel_key", "travels"].sort();
    assert.deepEqual(keysOf(s.state.status()), remote ? leased : leased.filter((k) => k !== "remote"), "the service's own status");
    const parts = (s.state as any).parts;
    const withRemote = new Stage1a({ agentDoor: { url: (x: string) => `url:${x}`, state: () => ({ form: "pidfd" as const }) }, parts: [...parts, { ops: {}, features: () => ["remote_scopes"] }] });
    assert.deepEqual(keysOf(withRemote.status()), leased, "the service's parts with the hello's remote_scopes");
  } finally { await s.stop(); w.close(); rmSync(dir, { recursive: true, force: true }); }
});

test("board ab-v16.94.33: C12's failed-closed text after a Mac Chrome's first-link wait is the code's, and it names the 5 minutes (the Mac check B1.3)", async () => {
  const unitPart = await import("../src/service/unit/part.ts") as Record<string, any>;
  const text = unitPart.FAILED_CLOSED_FIRST_LINK_TEXT as string;
  assert.equal(text, "The agent browser stopped itself: its extension did not confirm the site lists in 5 minutes, the wait for a new agent Chrome's first link on this Mac (no allowlist block without it). The next use by an agent starts it again.");
  const P = part(C12, "The command (stage 1b part 1).");
  assert.ok(says(P, `once a receiver has linked on it, the 60 s rule holds. After the watch stopped such a Chrome, in the state \`failed closed\`, \`operator_text\` names that wait: "${text}" (board ab-v16.94.33; the Mac check B1.3: the stop came at 301 s, and the text said 60 s). After 15 s with no receiver`));
  // The 60 s text stays for Linux and for a Chrome on which a receiver linked.
  assert.match(unitPart.STATE_TEXTS["failed closed"].operator_text, /did not confirm the site lists in 60 s/);
});

test("board ab-v16.94.6: the Mac's values in C12 are the code's: the launchd labels, the wait for the new Chrome, the default folders", async () => {
  const mac = await import("../src/service/mac.ts");
  const unit = await import("../src/service/unit/unit.ts");
  const chrome = await import("../src/service/unit/mac-chrome.ts");
  assert.deepEqual([mac.MAC_DAEMON_LABEL, mac.MAC_SERVICE_LABEL], ["com.agentwatch", "com.agentwatch.agent-browser"]);
  assert.ok(says(C12, "by default `com.agentwatch`.") && says(C12, "by default `com.agentwatch.agent-browser`"));
  assert.equal(unit.MAC_FIND_MS, 15_000);
  assert.ok(says(C12, "finds the new Chrome's main process on that profile within 15 s"));
  assert.deepEqual([...chrome.DEFAULT_FOLDERS], ["Google/Chrome", "Google/Chrome Beta", "Google/Chrome Dev", "Google/Chrome Canary", "Chromium"], "the default user-data folders of Chrome and Chromium");
  // Review-145 N8: `chrome_version` on the Mac is `a.b.c.d`, as C12 says, and nothing else.
  assert.ok(chrome.MAC_VERSION_RE.test("156.0.8078.80") && !chrome.MAC_VERSION_RE.test("156.0.8078") && !chrome.MAC_VERSION_RE.test("156.0.8078.80-1"));
  assert.ok(says(C12, "`chrome_version` is the app's version on disk at the start (`a.b.c.d`)"));
});

// Board ab-v16.94.34 (review-205; the daemon lead's correction: Chrome gives an unpacked extension access to local files
// by itself): the last sentence of board ab-t30.27's bullet was false on the Mac. The old sentence, then the new text;
// V16_94_34 (below) lists it for the daemon lead.
const V16_94_34_ADOPTED = { old: "A Chrome that the service adopts (it runs from an earlier service) gets the access only at its next start.", text: "On Linux, a Chrome that the service adopts (it runs from an earlier service) gets the access only at its next start. Where the receiver's entry comes from `Default/Secure Preferences` (the Mac), the service's write does not give the incognito access: only the operator's switch 'Allow in Incognito' in chrome://extensions gives it. Chrome gives an unpacked extension (the Mac's) access to local files by itself (the receiver's access check, below)." };
// Board ab-t30.27: the agent package gets access to local files. The old sentence, then the new text (the PR's body
// lists both for the daemon lead).
const T30_27: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the receiver's access to local files before each start (newAllowFileAccess in the profile's Preferences); review-153 N9: a bullet of its own after the package's start error, with the error of a failed write; N8: an adopted Chrome", "old": "", "text": "- The receiver's access to local files (board ab-t30.27). Before each start of Chrome the service writes `extensions.settings.<receiver ID>.newAllowFileAccess` as `true` (chrome://extensions' \"Allow access to file URLs\") into the profile's `Default/Preferences`. No Chrome runs on the profile then, a new file replaces the old one, and every other key of the file stays. A file that is not a JSON object stays as it is, fails no start, and the service logs that the receiver has no access to local files. A write of the file that fails fails the start with `could not make the downloads folder: <code>` (the same write sets the downloads' folder). Chrome gives a packed extension no access to local files by default, and without it Chrome answers the receiver's `DOM.setFileInputFiles` with `Not allowed`. A Chrome that the service adopts (it runs from an earlier service) gets the access only at its next start."},
];
test("board ab-t30.27: C12 says the receiver's access to local files exactly, in a bullet of its own after the agent package (review-153 N9); the key, the log's words and the failed write's error are the code's", () => {
  const P = part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9).");
  // Board ab-v16.94.34 changed the bullet's last sentence (V16_94_34_ADOPTED).
  for (const e of T30_27) assert.ok(says(P, e.text.replace(V16_94_34_ADOPTED.old, V16_94_34_ADOPTED.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
  // The package's sentences stay as they were (no new text before its start error), and the new bullet follows them.
  assert.ok(says(P, "(`extensions/<receiver ID>.json`). Chrome then installs the receiver at its start. A `start` whose check or write fails answers the start's error text with the reason"));
  assert.ok(flat(P).indexOf("The service gives no package to a Chromium of `chrome_bin`. - The receiver's access to local files (board ab-t30.27).") > 0, "its own bullet after the package");
  const unit = readOr("src/service/unit/unit.ts");
  assert.ok(unit.includes("incognito: true, newAllowFileAccess: true }"), "the unit writes the key that C12 names");
  assert.ok(unit.includes("the receiver has no access to local files"), "the log line's words");
  assert.equal(unit.split("throw new StartError(`could not make the downloads folder: ${").length, 3, "a failed write gives C12's error, on Linux and on the Mac");
});

// Board ab-v16.81: a start moves the agent extension to the staged CRX (Chrome installs a newer CRX only at its next
// start). The old text (none: new sentences in the agent package's bullet), then the new text (the PR's body lists both
// for the daemon lead). They come after the package's start error: the sentences before it stay as they were (above).
const V16_81: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the move of the agent extension at a start: the delayed install, the wait for the first hello, one more start before the answer and before ready, no loop; the Mac and a Chromium unchanged", "old": "", "text": "At the first start after the package changes, Chrome runs the receiver that the profile holds. It installs the new CRX only at its next start (a delayed install; board ab-v16.81). So a start of Chrome waits up to 30 s for the first hello of the new Chrome's receiver. This applies to the op `start`, a start at an agent's use and the start of an `import` (the operator's send). When that hello is older than the package, the service stops Chrome and starts it once more, before the start answers and before `ready`. The first Chrome gets no `ready` and no `stopped` event, and an agent's request waits for the end of the start. When the next hello is older too, the service logs a warning and starts nothing more. On the Mac, and for a Chromium of `chrome_bin`, the start does not wait."},
  {"file": "C12", "why": "review-200 note 3: the rule of one ready for each start names the move's exception", "old": "", "text": "A start that moves the agent extension (stage 1b part 2, the agent package) sends its one `ready` for the final Chrome only."},
  {"file": "C11", "why": "review-200 notes 1 and 2: step 4 counts a start that runs as the link down (C12's gate), so the 503 of that moment stays", "old": "", "text": "- While a start of Chrome runs (C12, the agent package: its wait for the receiver's hello and its second start), step 4 gives `its extension is not connected` too, so a new upgrade waits for the start's end."},
];
test("board ab-v16.81: C12's agent package says the move of the agent extension at a start, after the package's start error; the wait, the log's words and the gate are the code's", () => {
  const P = part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9).");
  for (const e of V16_81) assert.ok(says(e.file === "C11" ? C11 : e.file === "C12" && !e.why.startsWith("review-200") ? P : C12, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
  // Review-200: the rule's exception right after its list of starts; C11's sentence as the last item of the start at a use.
  assert.ok(says(C12, "from these events. " + V16_81[1].text + " Stage 1b part 1 has no native link"), "the exception in the rule of one ready");
  assert.ok(says(C11, "a new ticket (the MCP inside the service, below). " + V16_81[2].text + " - A client message is at most"), "C11's step 4 item after the MCP session's");
  assert.ok(!says(C12, "So the op `start` and a start at an agent's use wait up to 30 s"), "the old sentence without the import is gone");
  assert.ok(says(P, "does not match its pinned SHA-256. ...`. " + V16_81[0].text + " The service gives no package to a Chromium of `chrome_bin`."), "between the start error and the Chromium's sentence");
  const code = readOr("src/service/unit/part.ts");
  assert.ok(code.includes("export const RECEIVER_HELLO_WAIT_MS = 30_000;"), "the 30 s of C12");
  assert.ok(code.includes("waits for Chrome's next start (the staged package is ${staged}); starting Chrome once more"), "the move's log line");
  assert.ok(code.includes("unit: warning: the agent extension did not move to ${staged}"), "the warning of a second older hello");
  const service = readOr("src/service/service.ts");
  assert.ok(service.includes("stopping: () => part!.idleStopping || part!.startHolds"), "the agent door counts the link as down while a start runs");
  assert.ok(service.includes("part?.idleStopping || part?.startHolds ? NOT_READY.link"), "so does the MCP path");
});

// Board ab-v16.94.31: the receiver's access check of an adopted Chrome. The old sentence (none: a new bullet), then the
// new text (the PR's body lists it for the daemon lead).
const V16_94_31: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the receiver's access check (a bullet of its own after the access to local files): at the adoption and at each link-up, a read of the profile's files; the operator's sentences and the log lines; no write while Chrome runs, no refused adoption, no new key", "old": "", "text": "- The receiver's access check (board ab-v16.94.31). The sign-in act and PageFetch open their windows in incognito, so they need the receiver's incognito access (`extensions.settings.<receiver ID>.incognito`, which the same write sets as `true` before each start of Chrome), and a file input needs its access to local files. At the adoption of a running Chrome and at each link-up of a receiver (the first check of the fail-closed watch that sees a receiver's link on the running Chrome), the service reads the two keys from the profile's `Default/Secure Preferences` when that file holds the receiver's entry, else from `Default/Preferences`. It writes neither file while Chrome runs, and it never refuses an adoption. A key that is not `true` is missing, also when no file holds the receiver's entry. A file that cannot be read or is not a JSON object makes the access unknown, not missing. While that Chrome runs, `operator_text` gets the sentence \"The agent extension lacks <access> in the agent Chrome (PageFetch and the sign-in act need incognito access; a file input needs access to local files). The service's next start of the agent Chrome gives this access: a stop and a start of the agent browser give it now.\", where `<access>` is `incognito access`, `access to local files` or `incognito access and access to local files`; while the access is unknown it gets the sentence \"The service cannot read the agent Chrome's Preferences, so it does not know whether the agent extension has incognito access and access to local files.\" The agent's text gets no sentence, and the status gets no new key. The service writes a log line for the first result of each Chrome, unless that result finds the access, and for each change of the result: `unit: at the <when> the receiver lacks <access> in the profile \"<folder>\" (Chrome pid <pid>); the service's next Chrome start gives it`, `unit: at the <when> the receiver's incognito access and access to local files are unknown (the profile \"<folder>\": <why>)` or `unit: at the <when> the receiver has incognito access and access to local files in the profile \"<folder>\" (Chrome pid <pid>)`, where `<when>` is `adoption` or `link-up` and `<folder>` is the profile's folder name, with no other part of its path. The service's next start of Chrome (for example after a stop by use) writes the keys, as above."},
];
test("board ab-v16.94.31: C12's receiver's access check is a bullet of its own after the receiver's access to local files and before the native link, with none of board ab-v16.94.31's old text; the keys and the read's order (Secure Preferences first) are the code's", async () => {
  const P = flat(part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9)."));
  // The bullet's text is board ab-v16.94.34's now (below): the old text is gone.
  for (const e of V16_94_31) assert.ok(!says(P, e.text), `${e.file}, ${e.why}: the old text is gone`);
  // The bullet follows board ab-t30.27's (its last sentence is board ab-v16.94.34's), before the native link.
  assert.ok(P.indexOf("by itself (the receiver's access check, below). - The receiver's access check (board ab-v16.94.31") > 0, "its own bullet after the access to local files");
  assert.ok(P.indexOf("The receiver's access check (board ab-v16.94.31") < P.indexOf("- The native link."));
  const a = await import("../src/service/unit/access.ts");
  assert.deepEqual([a.ACCESS_KEYS.incognito.key, a.ACCESS_KEYS.file.key], ["incognito", "newAllowFileAccess"]);
  const code = readOr("src/service/unit/access.ts");
  assert.ok(code.includes('[["Secure Preferences", join(dirname(preferences), "Secure Preferences")], ["Preferences", preferences]]'), "Secure Preferences first, then Preferences");
  // The sentences and the log lines: board ab-v16.94.34's test (below).
  assert.ok(P.split(" ").every((w) => !w.startsWith("/home/")), "no box path");
});

// Board ab-v16.94.34: the receiver's access check after the Mac sitting of 2026-11-17 (Secure Preferences holds the
// receiver's entry there; Chrome writes its files some seconds after a change; an extension reload's new hello can come
// within one check of the watch). The old text, then the new text (the PR's body lists both for the daemon lead).
const V16_94_34: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the receiver's access check: a link-up is also a new hello on the same Chrome's link; a read every 30 s while the result is missing or unknown, and none after ok until the next link-up or Chrome; the step of the sentence and of the line by the file that the receiver's entry comes from (the Mac's Secure Preferences: the operator's switch 'Allow in Incognito'; the access to local files: the service's step everywhere); the when re-read", "old": V16_94_31[0].text, "text": "- The receiver's access check (board ab-v16.94.31; board ab-v16.94.34). The sign-in act and PageFetch open their windows in incognito, so they need the receiver's incognito access (`extensions.settings.<receiver ID>.incognito`, which the same write sets as `true` before each start of Chrome), and a file input needs its access to local files. At the adoption of a running Chrome and at each link-up of a receiver (a check of the fail-closed watch that sees a receiver's link on the running Chrome after none, or a new hello on that link since its last check), the service reads the two keys from the profile's `Default/Secure Preferences` when that file holds the receiver's entry, else from `Default/Preferences`. Chrome writes these files some seconds after a change, so while the result is missing or unknown the service reads them again every 30 s, also with no new link-up. After a result that finds the access, it reads them again only at the next link-up or for the next Chrome. It writes neither file while Chrome runs, and it never refuses an adoption. A key that is not `true` is missing, also when no file holds the receiver's entry. A file that cannot be read or is not a JSON object makes the access unknown, not missing. While that Chrome runs, `operator_text` gets the sentence \"The agent extension lacks <access> in the agent Chrome (PageFetch and the sign-in act need incognito access; a file input needs access to local files). <step>\", where `<access>` is `incognito access`, `access to local files` or `incognito access and access to local files`. When the incognito access is missing and the receiver's entry comes from `Default/Secure Preferences` (the Mac: Chrome keeps it in that protected file there, and drops the service's write of `Default/Preferences`), or no file holds it on the Mac, the service cannot give the incognito access, and `<step>` is \"In the agent Chrome, open chrome://extensions, click Details of the agent extension and turn on 'Allow in Incognito'.\" or, when the access to local files is missing too, \"In the agent Chrome, open chrome://extensions, click Details of the agent extension and turn on 'Allow in Incognito'. The service's next start of the agent Chrome gives the access to local files: a stop and a start of the agent browser give it now.\" In all other cases (the entry comes from `Default/Preferences`, as on Linux with the packed CRX; no file holds it and the system is not the Mac; or only the access to local files is missing), `<step>` is \"The service's next start of the agent Chrome gives this access: a stop and a start of the agent browser give it now.\" Chrome gives an unpacked extension (the Mac's) access to local files by itself: it writes that key some seconds after the load, and the read every 30 s then finds it. While the access is unknown it gets the sentence \"The service cannot read the agent Chrome's Preferences, so it does not know whether the agent extension has incognito access and access to local files.\" The agent's text gets no sentence, and the status gets no new key. The service writes a log line for the first result of each Chrome, unless that result finds the access, and for each change of the result: `unit: at the <when> the receiver lacks <access> in the profile \"<folder>\" (Chrome pid <pid>); <gives>`, `unit: at the <when> the receiver's incognito access and access to local files are unknown (the profile \"<folder>\": <why>)` or `unit: at the <when> the receiver has incognito access and access to local files in the profile \"<folder>\" (Chrome pid <pid>)`, where `<when>` is `adoption`, `link-up` or `re-read` (the read every 30 s), `<gives>` is `the service's next Chrome start gives it`, or, when the service cannot give the incognito access, `only the operator's switch in chrome://extensions gives it` (only the incognito access is missing) or `only the operator's switch in chrome://extensions gives the incognito access, and the service's next Chrome start gives the access to local files` (both are missing), and `<folder>` is the profile's folder name, with no other part of its path. The service's next start of Chrome (for example after a stop by use) writes the keys, as above."},
  {"file": "C12", "why": "the Mac's Load unpacked sentence adds the incognito switch after the load, so one sitting gives both", "old": "The agent extension did not connect to the agent Chrome. If it is not loaded there yet: in the agent Chrome open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder `<state folder>/agent-package` (Command-Shift-G in that dialog takes a path).", "text": "The agent extension did not connect to the agent Chrome. If it is not loaded there yet: in the agent Chrome open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder `<state folder>/agent-package` (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'."},
  {"file": "C12", "why": "review-205: the last sentence of the receiver's access to local files was false on the Mac", "old": V16_94_34_ADOPTED.old, "text": V16_94_34_ADOPTED.text},
  {"file": "C12", "why": "the reason of that step, after the sentence", "old": "", "text": "The last step of that sentence (board ab-v16.94.34) gives the incognito access in the same sitting: on the Mac only the operator can give it (the receiver's access check, above)."},
];
// Board ab-v16.105: the operator's sentence of a missing access says what needs each access on each system (the daemon
// lead's note of 2026-11-20: on the Mac neither PageFetch nor the sign-in act runs yet). The old text, then the new text
// (the PR's body lists both for the daemon lead).
const V16_105_NEEDS = {
  linux: "PageFetch and the sign-in act need incognito access; a file input needs access to local files",
  mac: "PageFetch and the sign-in act need incognito access when they come to the Mac; a file input needs access to local files",
};
const V16_105: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the receiver's access check: the operator's sentence names what needs each access on the system (<needs>): Linux keeps its text; the Mac's says that PageFetch and the sign-in act need the incognito access when they come to the Mac", "old": "\"The agent extension lacks <access> in the agent Chrome (PageFetch and the sign-in act need incognito access; a file input needs access to local files). <step>\", where `<access>` is `incognito access`, `access to local files` or `incognito access and access to local files`.", "text": "\"The agent extension lacks <access> in the agent Chrome (<needs>). <step>\", where `<access>` is `incognito access`, `access to local files` or `incognito access and access to local files`, and `<needs>` says what needs each access on the system (board ab-v16.105): on Linux \"" + V16_105_NEEDS.linux + "\", and on the Mac, where neither PageFetch nor the sign-in act runs yet, \"" + V16_105_NEEDS.mac + "\"."},
];
/** A text of board ab-v16.94.34 as board ab-v16.105 changed it. */
const after105 = (s: string) => {
  let t = flat(s);
  for (const f of V16_105) { const o = flat(f.old); if (o && t.includes(o)) t = t.replace(o, flat(f.text)); }
  return t;
};
test("board ab-v16.105: C12's sentence of a missing access says what needs each access on each system exactly, and no old text; <needs> is the code's on Linux and on the Mac, and the service passes the Mac's flag", async () => {
  const P = flat(part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9)."));
  assert.equal(V16_105.length, 1);
  for (const e of V16_105) {
    // Board ab-v16.97.15 changed the Mac's <needs> (V16_97_15_C12, sentence 8): the text as C12 says it now.
    assert.ok(says(P, after9715(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  const a = await import("../src/service/unit/access.ts");
  // The job window design: <needs> names the triggered jobs too (JOB_WINDOW, below).
  const linux = jobWindowNeeds(V16_105_NEEDS.linux), mac = jobWindowNeeds(V16_97_15_NEEDS_MAC);
  assert.deepEqual(a.ACCESS_NEEDS, { linux, mac });
  const missing: import("../src/service/unit/access.ts").ReceiverAccess = { state: "missing", missing: ["incognito"], gives: "service" };
  assert.ok(a.accessNote(missing)!.includes(`in the agent Chrome (${linux}). `), "no flag: Linux");
  assert.ok(a.accessNote(missing, { mac: false })!.includes(`in the agent Chrome (${linux}). `), "Linux");
  assert.ok(a.accessNote(missing, { mac: true })!.includes(`in the agent Chrome (${mac}). `), "the Mac");
  for (const [needs, system] of [[linux, "on Linux"], [mac, "on the Mac"]]) assert.ok(says(C12, `${system} "${needs}"`), `C12 says the code's <needs> ${system}`);
  const code = readOr("src/service/unit/part.ts");
  assert.ok(code.includes("accessNote(a.result, { mac: !!this.o.mac })"), "the unit part passes the Mac's flag, as for the read");
});

test("board ab-v16.94.34: C12 says the receiver's access check exactly, with the re-read, the link-up by a new hello and the step by the file that holds the receiver's entry, and no old text; the Mac's Load unpacked sentence names the incognito switch; the sentences, the line forms and the 30 s are the code's", async () => {
  const P = flat(part(C12, "The ops of stage 1b part 2 (board ab-v16.94.9)."));
  const M = flat(part(C12, "The command (stage 1b part 1)."));
  for (const e of V16_94_34) {
    // The bullet's sentence of a missing access is board ab-v16.105's now (above).
    // The job window design: <needs> ends with the triggered jobs (JOB_WINDOW, below).
    assert.ok(says(e.text.startsWith("- The receiver's access check") || e.text === V16_94_34_ADOPTED.text ? P : M, jobWindowNow(after9715(after105(e.text)))), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(P.indexOf("by itself (the receiver's access check, below). - The receiver's access check (board ab-v16.94.31; board ab-v16.94.34).") > 0, "the bullet stays after the access to local files");
  const a = await import("../src/service/unit/access.ts");
  const unitPart = await import("../src/service/unit/part.ts");
  assert.equal(unitPart.ACCESS_REREAD_MS, 30_000, "the 30 s of C12");
  // The operator's sentence: <access> and <step>, each form, by who gives the incognito access. The daemon lead's
  // correction: the operator's switch is only 'Allow in Incognito'; the access to local files gets the service's step
  // on every system (Chrome gives an unpacked extension that access by itself). No <switches>.
  const sentence = /`operator_text` gets the sentence "(The agent extension lacks <access> .*?\. <step>)", where/.exec(P)?.[1];
  assert.ok(sentence, "C12 names the sentence of a missing key");
  const service = /`<step>` is "(The service's next start of the agent Chrome gives this access: [^"]*? give it now\.)"/.exec(P)?.[1];
  const operator = /`<step>` is "(In the agent Chrome, open chrome:\/\/extensions, [^"]*?'Allow in Incognito'\.)" or, when/.exec(P)?.[1];
  const both = /when the access to local files is missing too, "(In the agent Chrome, [^"]*? give it now\.)"/.exec(P)?.[1];
  assert.ok(service && operator && both, "C12 names the three steps");
  assert.equal(a.SERVICE_GIVES_STEP, service);
  assert.equal(a.OPERATOR_INCOGNITO_STEP, operator);
  assert.equal(`${a.OPERATOR_INCOGNITO_STEP} ${a.SERVICE_FILES_STEP}`, both);
  const bullet = P.slice(P.indexOf("- The receiver's access check (board ab-v16.94.31"), P.indexOf("- The native link."));
  assert.ok(!bullet.includes("<switches>") && !bullet.includes("'Allow access to file URLs'"), "no <switches> and no switch of the access to local files");
  const forms: [("incognito" | "file")[], string][] = [[["incognito"], "incognito access"], [["file"], "access to local files"], [["incognito", "file"], "incognito access and access to local files"]];
  // Board ab-v16.105: <needs> is Linux's here (accessNote with no flag); the Mac's: board ab-v16.105's test (above).
  // The job window design: <needs> names the triggered jobs too (jobWindowNeeds, below).
  const note = (words: string, step: string) => sentence.replace("<access>", words).replace("<needs>", jobWindowNeeds(V16_105_NEEDS.linux)).replace("<step>", step);
  for (const [keys, words] of forms) {
    assert.equal(a.accessNote({ state: "missing", missing: keys, gives: "service" }), note(words, service), words);
    assert.ok(P.includes("`" + words + "`"), `C12 names the form ${words}`);
  }
  assert.equal(a.accessNote({ state: "missing", missing: ["incognito"], gives: "operator" }), note("incognito access", operator), "the Mac: incognito");
  assert.equal(a.accessNote({ state: "missing", missing: ["incognito", "file"], gives: "operator" }), note("incognito access and access to local files", both), "the Mac: both");
  const unknown = /While the access is unknown it gets the sentence "(.*?)" The agent's text/.exec(P)?.[1];
  assert.equal(a.ACCESS_UNKNOWN_NOTE, unknown);
  assert.equal(a.accessNote({ state: "unknown", why: "x" }), unknown);
  assert.equal(a.accessNote({ state: "ok" }), null);
  // The log lines: the three templates, in C12's order, with <when>, <access>, <gives>, <folder>, <pid> and <why>.
  const lines = [...P.matchAll(/`(unit: at the <when> [^`]+)`/g)].map((m) => m[1]);
  assert.equal(lines.length, 3);
  const gives = {
    service: "the service's next Chrome start gives it",
    incognito: "only the operator's switch in chrome://extensions gives it",
    both: "only the operator's switch in chrome://extensions gives the incognito access, and the service's next Chrome start gives the access to local files",
  } as const;
  for (const g of Object.values(gives)) assert.ok(P.includes("`" + g + "`"), `C12 names <gives> ${g}`);
  const fill = (t: string, when: string, access: string, why: string, giver: string) => t.replace("<when>", when).replace("<access>", access).replace("<gives>", giver).replace("<folder>", "profile").replace("<pid>", "7").replace("<why>", why);
  for (const when of ["adoption", "link-up", "re-read"] as const) {
    assert.ok(P.includes("`" + when + "`"), `C12 names <when> ${when}`);
    for (const [keys, words] of forms) assert.equal(a.accessLine(when, { state: "missing", missing: keys, gives: "service" }, "/srv/state/profile", 7), fill(lines[0], when, words, "", gives.service));
    assert.equal(a.accessLine(when, { state: "missing", missing: ["incognito"], gives: "operator" }, "/srv/state/profile", 7), fill(lines[0], when, "incognito access", "", gives.incognito));
    assert.equal(a.accessLine(when, { state: "missing", missing: ["incognito", "file"], gives: "operator" }, "/srv/state/profile", 7), fill(lines[0], when, "incognito access and access to local files", "", gives.both));
    assert.equal(a.accessLine(when, { state: "unknown", why: "Preferences is not a JSON object" }, "/srv/state/profile", 7), fill(lines[1], when, "", "Preferences is not a JSON object", ""));
    assert.equal(a.accessLine(when, { state: "ok" }, "/srv/state/profile", 7), fill(lines[2], when, "", "", ""));
  }
  // The Mac's Load unpacked sentence is the code's (board ab-v16.94.19's test checks the whole sentence).
  assert.ok(unitPart.loadNote("<state folder>").endsWith(", then click Details of the agent extension and turn on 'Allow in Incognito'"));
  assert.ok(P.split(" ").every((w) => !w.startsWith("/home/")), "no box path");
});

// Board ab-v16.94.24: C12's status counts the open MCP sessions of each scope, for agentwatch's Browser pane. The old
// sentence, then the new text (the PR's body lists both for the daemon lead).
const V16_94_24: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "status.mcp's shape gains the key sessions", "old": "`mcp` is the MCP's state, for `agentwatch health`: `{\"state\":\"<state>\",\"address\":<text or null>}`.", "text": "`mcp` is the MCP's state, for `agentwatch health`: `{\"state\":\"<state>\",\"address\":<text or null>,\"sessions\":{\"<scope>\":<count>}}`."},
  {"file": "C12", "why": "the new sentences of sessions, after the address's", "old": "", "text": "The daemon shows `address` as it is. " + "`sessions` counts the open MCP sessions of each scope (board ab-v16.94.24), so that agentwatch's Browser pane can say \"connected\": it holds only the scopes with at least one open MCP session, and it is `{}` when the service has none (in each `state`). An MCP session is open from the answer to its `initialize` (with its `Mcp-Session-Id`) until it ends (C11). The key is additive: a daemon that does not know it ignores it."},
  {"file": "C12", "why": "review-158 N1: an older service gives no sessions, and the key has no feature name", "old": "", "text": "The key is additive: a daemon that does not know it ignores it. " + "A service from before board ab-v16.94.24 gives no `sessions` in `mcp`: the daemon then knows no count, and it does not read the missing key as `{}` (no open MCP session). The key comes with no feature name, although the hello says that a stage that adds a field adds its feature name first: a service that has the key gives it in each `status` and in each `state`, so the key itself tells the daemon whether the service counts, and no request of the daemon depends on it."},
];
test("board ab-v16.94.24: C12's status.mcp says the open MCP sessions of each scope exactly, and no old shape; the service, the fake and the vectors give sessions {} with no open MCP session", async () => {
  const P = part(C12, "The data of the reads (stage 1a).");
  for (const e of V16_94_24) {
    assert.ok(says(P, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  // The status row of the requests' table keeps its top-level keys: sessions is a key inside mcp.
  assert.ok(says(table(C12, "| Read | Its answer's `data` |").get("status")![0], "\"endpoint\",\"mcp\",\"sessions\""));
  const status = control.requests.find((v: any) => v.req.op === "status").res.data;
  assert.deepEqual([status.mcp.sessions, control.state.mcp.sessions], [{}, {}], "the vectors: no open MCP session");
  const { FAKE_STATE } = await import("../src/service/fake.ts");
  assert.deepEqual(FAKE_STATE.mcp.sessions, {}, "the fake serves no MCP, so its count is {}");
  assert.ok(readOr("src/service/service.ts").includes("mcp: { state: \"none\", address: null, sessions: {} }"), "the service's status before its MCP part");
  // Review-158 N1: no feature name for the key: the hello's feature names stay fake, mcp_token and sign_ins (stage 5 T4 adds remote_scopes for remote).
  assert.ok(!/`mcp_sessions`|feature `sessions`/.test(C12), "no feature name for the key");
  assert.deepEqual(control.hellos.filter((h: any) => h.line.side === "service").map((h: any) => h.line.features), [[], ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs"], ["start_needs_sites", "start_hold", "pagefetch_starts"]], "the hellos' vectors keep their features");
});

// Board ab-v16.104: every agent gets the agent browser's MCP with its browser tools, and an off-list page goes to the
// operator (the PageFetch design, sections 5.2 and 5.13). Each changed sentence of C12 (old, then new; an empty old is a
// new sentence); the PR body lists them for the daemon lead.
const V16_104: { why: string; old: string; text: string }[] = [
  { why: "the checks at a use: on the MCP path a scope with no list, or a list with no site, passes, and each tool call starts Chrome", old: "(on the MCP path only for a `tools/call` of a tool other than `PageFetch`, and there also a list with no site: a call of `PageFetch` in such a scope starts Chrome; board ab-v16.104)", text: "First the service makes the checks that it can make while Chrome is down, from its own snapshot (C11): a scope that no confirm can name (a scope that two live sessions share), the session check with the roots of the scope's sessions in `set_sessions`, and a scope with no list (not on the MCP path: there a scope with no list, or with a list with no site, passes, and each tool call of it starts Chrome; board ab-v16.104)." },
  { why: "the connection tokens: agentwatch mints a token also for a session whose repo has no list or a list with no site", old: "the switch on; the session's repo's list has a site;", text: "agentwatch's daemon mints a connection token for each session that it launches while the rules of the token design's section 9.1 hold (agentwatch launches the session with a lifetime id and the switch on, also when the session's repo has no list or a list with no site: board ab-v16.104, the PageFetch design, section 5.2; the service's hello has the feature `mcp_token`;" },
  { why: "a blocked report: a list with no site counts, and the allow writes the list's file", old: "", text: "A list with no site counts: a session whose repo has no list file, or a list file with no site, has its repo's list in the object, so a report of its scope makes a prompt that names that list, and the operator's allow (`prompt_allow`) writes the list's file with the host as its first site (board ab-v16.104; the PageFetch design, section 5.13)." },
];
/** C12 and C11, the start rules. The old parenthesis of the start at a use is the end of V16_104's first text. */
const START_RULES: { file: string; why: string; old: string; text: string }[] = [
  { file: "C12", why: "the hello's feature names: blanket_setup is no longer the last", old: "the keys of the blanket profile, below) and `blanket_setup`", text: "the keys of the blanket profile, below), `blanket_setup`" },
  { file: "C12", why: "the hello's feature names: the two new ones", old: "", text: "below), `start_needs_sites` (a scope with no site starts no Chrome: the start needs a site, below), `start_hold` (while `control` is `false`, only the operator's acts start Chrome: the start hold, below) and `scope_uses` (the key `uses` of `status`: each scope's uses, below). A stage that adds an op or a field adds its feature name to this list first." },
  { file: "C12", why: "--hello: both features come only in the hello on the control door", old: "`blanket_setup` and `context_roots` come only in the hello on the control door", text: "`start_needs_sites`, `start_hold` and `scope_uses` come only in the hello on the control door" },
  { file: "C12", why: "the config row", old: "`control: false` makes the endpoint and the MCP path answer their 503 (C11, from stage 3);", text: "`control: false` makes the endpoint and the MCP path answer their 503 and closes the endpoint's open connections (C11, from stage 3), and holds every start but the operator's (the start hold, below);" },
  { file: "C12", why: "the start at a use: the MCP path's parenthesis", old: V16_104[0].text.slice(V16_104[0].text.indexOf("(not on the MCP path"), -1), text: "(not on the MCP path: there a scope with no list, or with a list with no site, passes while Chrome runs, and starts no Chrome: the start needs a site, below)" },
  { file: "C12", why: "the new item: the start needs a site", old: "", text: "The start needs a site. A start at a use that a scope with no list, or with a list with no site, would cause (a local scope by its repo's list, a remote scope by its item's list) does not happen: the upgrade of the agent door and the tool call of the MCP path get 503 `The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.` at once (C11), and it is no use. While Chrome runs (started by the use of another scope or by the operator), such a scope is admitted as before (C11: it can open `about:blank` only), and its tool calls run, also PageFetch. So the PageFetch of such a scope works only while the agent browser already runs. The blanket scope's list is `*`: the rule does not touch it." },
  { file: "C12", why: "the new item: the start hold", old: "", text: "The start hold. While the last `config` has `control: false` (the operator's Stop), the service starts Chrome and Xvfb only for the operator's own acts: a `start` of kind `operator`, and an `import` (the operator's send, as above). It starts nothing else: no start at a use (the endpoint and the MCP path answer the 503 of `control: false`, C11), no `start` of kind `token` (its answer is the error `The agent browser is off: the operator turned agent control off.`), no start of a wanted Chrome at a `config`, no restart by the supervisor after a crash, and no restart by a move of the receiver, a version change on the Mac or an update. Each of them waits: from the next `config` with `control` not `false`, its own rule applies again. At the `config` that sets `control: false`, the service closes each open connection of the agent door (C11). The hold stops no Chrome that runs: the daemon's `stop` does that. While the hold keeps Chrome off, `state` is `off`." },
  { file: "C11", why: "the control-off rule: the close at its config", old: "step 8 of the MCP path's admission (below). Today the endpoint does not exist then", text: "step 8 of the MCP path's admission (below). At the `config` that sets it, the service closes each open connection of the agent door, also the MCP's own, with 1008, `The agent browser is off: the operator turned agent control off.` (When a connection ends, below). Today the endpoint does not exist then" },
  { file: "C11", why: "the start at a use: the checks while Chrome is down", old: "a scope with no list gets the no-list 503. Each comes at once, with no wait and no start.", text: "a scope with no list gets the no-list 503; with the feature `start_needs_sites` (C12), a scope whose list has no site gets 503 `The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.`. Each comes at once, with no wait and no start. On the MCP path, a tool call of a scope with no list or with a list with no site gets the same 503 at step 8 while Chrome does not run. The shared vector: `useChecks` in `test/vectors/endpoint.json`." },
  { file: "C11", why: "the start at a use: no other answer waits", old: "`browser.control: false`, the no-list 503 and the session's 403 come at once", text: "`browser.control: false`, the no-list 503, the 503 of a scope whose list has no site and the session's 403 come at once" },
  { file: "C11", why: "when a connection ends: control false", old: "", text: "- `browser.control: false` (C12, `config`; the start hold): at the `config` that sets it, the relay closes each open connection, of every scope, with 1008, `The agent browser is off: the operator turned agent control off.`. Its targets are detached as at any close, and the tabs stay. The shared vector: `controlCloses` in `test/vectors/endpoint.json`." },
];
/** C12, the start needs a site: C11's step 8 and PageFetch's local admission are in test/contracts-c11.test.ts. */
const FETCH_START: { file: string; why: string; old: string; text: string }[] = [
  { file: "C12", why: "the hello's feature names: pagefetch_starts", old: "the start hold, below) and `scope_uses` (the key `uses` of `status`: each scope's uses, below)", text: "the start hold, below), `pagefetch_starts` (a call of `PageFetch` of a local scope with no site starts Chrome as a use: the start needs a site, below) and `scope_uses` (the key `uses` of `status`: each scope's uses, below)" },
  { file: "C12", why: "--hello: pagefetch_starts comes only in the hello on the control door", old: "on each of them, also on `context_roots`, from that hello.", text: "on each of them, also on `context_roots`, from that hello. `pagefetch_starts` and `mac_quiet_start` also come only in the hello on the control door." },
  { file: "C12", why: "the start at a use: the MCP path's parenthesis", old: "passes while Chrome runs, and starts no Chrome: the start needs a site, below)", text: "passes while Chrome runs, and only its `PageFetch` starts Chrome: the start needs a site, below)" },
  { file: "C12", why: "the start needs a site: with pagefetch_starts, a PageFetch call is a start at a use after its steps 1 to 3", old: "the upgrade of the agent door and the tool call of the MCP path get 503 `The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.` at once (C11), and it is no use. While Chrome runs (started by the use of another scope or by the operator), such a scope is admitted as before (C11: it can open `about:blank` only), and its tool calls run, also PageFetch. So the PageFetch of such a scope works only while the agent browser already runs.", text: "the upgrade of the agent door and the call of a browser tool of the MCP path get 503 `The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.` at once (C11), and it is no use. With the feature `pagefetch_starts`, a call of `PageFetch` of such a local scope is the one exception. While Chrome is down or its lists are not confirmed yet (C11, step 8), the service first makes steps 1 to 3 of PageFetch's order of a call (C11, PageFetch): a call that they refuse gets its tool error at once, starts nothing and is no use. A call that they pass goes to the start at a use (above) as the call of a scope with a site does, with the same holds and waits (the start hold, `enabled`, and the wait of at most 60 s), and the stop by use counts it as a use. PageFetch itself does not change (C11, PageFetch). While Chrome runs (started by a use or by the operator), such a scope is admitted as before (C11: it can open `about:blank` only), and its tool calls run." },
  { file: "C11", why: "the start at a use: with pagefetch_starts, a PageFetch call of a scope with no site", old: "On the MCP path, a tool call of a scope with no list or with a list with no site gets the same 503 at step 8 while Chrome does not run.", text: "On the MCP path, a call of a browser tool of a scope with no list or with a list with no site gets the same 503 at step 8 while Chrome does not run; with the feature `pagefetch_starts` (C12), a call of `PageFetch` of such a local scope goes to the start at a use as the call of a scope with a site does, after PageFetch's steps 1 to 3 (PageFetch, below; C12, the start needs a site)." },
];
/** C12, the start needs a site: steps 1 to 4 before the gate, the read on from the memory, the gone client (C11's own in test/contracts-c11.test.ts). */
const FETCH_CHECKS: { file: string; why: string; old: string; text: string }[] = [
  { file: "C12", why: "the start needs a site: steps 1 to 4, a read on from the memory, a client that has gone", old: "the service first makes steps 1 to 3 of PageFetch's order of a call (C11, PageFetch): a call that they refuse gets its tool error at once, starts nothing and is no use.", text: "the service first makes steps 1 to 4 of PageFetch's order of a call (C11, PageFetch): a call that they refuse gets its tool error at once, starts nothing and is no use. A read on that step 2 serves gets its answer at once in the same way, and a call whose client or MCP session has gone by then starts nothing." },
  { file: "C11", why: "the start at a use: PageFetch's steps 1 to 4", old: "after PageFetch's steps 1 to 3 (PageFetch, below; C12, the start needs a site).", text: "after PageFetch's steps 1 to 4 (PageFetch, below; C12, the start needs a site)." },
  { file: "C12", why: "the hello's feature names: pagefetch_starts only with PageFetch", old: "starts Chrome as a use: the start needs a site, below) and `scope_uses`", text: "starts Chrome as a use: the start needs a site, below; the service's hello has it only with PageFetch, on Linux with the native link and the Chrome unit) and `scope_uses`" },
];
const fetchChecksNow = (t: string) => FETCH_CHECKS.reduce((x, e) => x.replace(flat(e.old), flat(e.text)), flat(t));
const fetchStartNow = (t: string) => fetchChecksNow(FETCH_START.reduce((x, e) => x.replace(flat(e.old), flat(e.text)), flat(t)));
const START_NEEDS_SITES = fetchStartNow(START_RULES[5].text), START_HOLD = START_RULES[6].text;
test("a PageFetch call of a scope with no site starts the agent browser: C12 and C11 say each new text exactly, and no old text; start_needs_sites keeps its text, and pagefetch_starts is a new feature of the control door's hello and of the hello vectors", async () => {
  const files: Record<string, string> = { C12, C11 };
  for (const e of FETCH_START) {
    assert.ok(says(files[e.file], programsNow(e.file === "C12" ? profilesNow(fetchChecksNow(e.text)) : fetchChecksNow(e.text))), `${e.file}, ${e.why}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(says(C12, "`start_needs_sites` (a scope with no site starts no Chrome: the start needs a site, below)"), "start_needs_sites keeps its text");
  const { START_FEATURES } = await import("../src/service/unit/part.ts");
  assert.deepEqual(START_FEATURES, ["start_needs_sites", "start_hold", "pagefetch_starts"]);
  const hello = control.hellos.find((h: any) => h.line.features.includes("pagefetch_starts"));
  assert.ok(hello, "a hello vector names pagefetch_starts");
  assert.deepEqual([hello.line.side, hello.line.features], ["service", [...START_FEATURES]], hello.note);
});
test("a PageFetch call of a scope with no site: steps 1 to 4 before the gate, a read on from the memory and a client that has gone start nothing: C12 and C11 say each new text exactly, and no old text", () => {
  const files: Record<string, string> = { C12, C11 };
  for (const e of FETCH_CHECKS) {
    assert.ok(says(files[e.file], e.text), `${e.file}, ${e.why}`);
    assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(!says(C12, "steps 1 to 3 of PageFetch's order of a call"), "C12 names steps 1 to 4");
});
/** The lease's 503 before the start at a use (agentwatch's lead's OK): each changed text of C11 and C12, exactly. */
const LEASE_ORDER: { file: string; why: string; old: string; text: string }[] = [
  { file: "C11", why: "the start at a use: the steps from the service's own snapshot", old: "First the service makes steps 5 to 7 from its own snapshot, while Chrome is down, in their order:", text: "First the service makes steps 5 to 8 from its own snapshot, while Chrome is down, in their order:" },
  { file: "C11", why: "the start at a use: the lease's 503 at once", old: "Add a site to the repo's list first.`. Each comes at once, with no wait and no start.", text: "Add a site to the repo's list first.`; while another scope holds the recording lease (C12, `set_lease`), the lease's 503 with its `Retry-After` (step 8). Each comes at once, with no wait and no start." },
  { file: "C11", why: "the start at a use: no other answer waits", old: "the 503 of a scope whose list has no site and the session's 403 come at once", text: "the 503 of a scope whose list has no site, the lease's 503 (with its Retry-After) and the session's 403 come at once" },
  { file: "C12", why: "the recording lease, the first bullet: no start for a refused request", old: "and refuses each new one (C11, the recording lease). The MCP path's connections", text: "and refuses each new one (C11, the recording lease), also while Chrome does not run: a request that the lease refuses starts no Chrome (C11, the start at a use). The MCP path's connections" },
];
const leaseOrderNow = (t: string) => LEASE_ORDER.reduce((x, e) => x.replace(flat(e.old), flat(e.text)), flat(t));
test("the lease's 503 before the start at a use: C11 and C12 say each changed text exactly, and no old text", () => {
  const files: Record<string, string> = { C12, C11 };
  assert.equal(LEASE_ORDER.length, 4);
  for (const e of LEASE_ORDER) {
    assert.ok(says(files[e.file], e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
});
test("board ab-v16.104: C12 says each changed sentence exactly, and no old text; the service's use rule on the MCP path refuses only a scope that no confirm can name", () => {
  assert.equal(V16_104.length, 3);
  for (const e of V16_104) {
    assert.ok(says(C12, changedNow(e.text)), `C12, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old) assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  // The blocked report's sentences stay in their order: the rule, then the list with no site, then the limit of 20.
  const at = (t: string) => flat(C12).indexOf(flat(t));
  const rule = at("A report makes a prompt only when its scope has a list in the current object, that list does not cover the host, and the operator has not dismissed the host for that list.");
  assert.ok(rule >= 0 && at(V16_104[2].text) > rule && at("The service keeps one prompt for each host and list, and at most 20 (the oldest closes).") > at(V16_104[2].text), "the order of the blocked report's sentences");
  const service = readOr("src/service/service.ts");
  assert.ok(service.includes("return !v || !v.nameable ? NOT_READY.noList : null;") && !service.includes("tool !== PAGE_FETCH"), "the service's checks at a use on the MCP path");
});

// Board ab-v16.94.30: the Mac's MCP socket from launchd. C12 names agentwatch's side, the Sockets entry of the service's
// job, exactly; C11 gives the rules. C12 stays transport-neutral: it names no MCP port.
const MAC_MCP_SOCKET_C12 = "- On the Mac (board ab-v16.94.30; built, not run on a Mac yet) agentwatch's plist of the service's job, `com.agentwatch.agent-browser`, has the `Sockets` entry `agent-browser-mcp`: `SockNodeName` `127.0.0.1`, `SockServiceName` the MCP path's TCP port, `SockType` `stream` and `SockFamily` `IPv4`. The service takes that socket with `launch_activate_socket` and uses exactly one fd (C11 gives the rules). With no such entry, the service serves no MCP, writes a log line, and `status`'s `mcp` state is `none`. When launchd gives no fd or more than one, or when the take fails in another way, the service serves no MCP, writes a log line, and the `mcp` state is `failed`.";
test("board ab-v16.94.30: C12's command part says the Sockets entry agent-browser-mcp of the Mac's job exactly, after the Mac's job and before stop --all; the code's names; C12 names no MCP port", async () => {
  const P = part(C12, "The command (stage 1b part 1).");
  assert.ok(says(P, MAC_MCP_SOCKET_C12), MAC_MCP_SOCKET_C12.slice(0, 120));
  const f = flat(P), mac = f.indexOf("- On the Mac (board ab-v16.94.6; built, not run on a Mac yet) `--service-unit`"), it = f.indexOf(flat(MAC_MCP_SOCKET_C12)), stop = f.indexOf("- `agent-browser service stop --all --state-folder <folder>`");
  assert.ok(mac >= 0 && it > mac && stop > it, `the order (${mac}, ${it}, ${stop})`);
  const ls = await import("../src/service/mcp/launchd-socket.ts"), mac2 = await import("../src/service/mac.ts");
  assert.ok(says(C12, `job, \`${mac2.MAC_SERVICE_LABEL}\`, has the \`Sockets\` entry \`${ls.MCP_SOCKET_KEY}\``));
  assert.ok(!/MCP port|--test-mcp-port|agent-browser-mcp\.socket/.test(C12), "C12 names no MCP port");
});

// Board ab-v16.97.11: the service's side of agentwatch's stored sign-ins gate `browser.sign_ins` (agentwatch age-q8t.8).
// Each changed text of C12, old then new, with the daemon lead's explicit OK of each (2026-11-16; the board's comments).
const V16_97_11: { why: string; old: string; text: string }[] = [
  {
    why: "the provenance list: the daemon's sign_ins_lock of the uninstall and of the gate's off",
    old: "`kind: daemon` for the daemon's own requests: `config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, the uninstall's `sign_ins_lock`, and the daemon's own reads.",
    text: "`kind: daemon` for the daemon's own requests: `config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, `set_lease`, the `sign_ins_lock` of the uninstall and of the gate's off (also at a connect while the gate is off), and the daemon's own reads.",
  },
  {
    why: "the ops table row of sign_ins_lock",
    old: "| `sign_ins_lock` (`kind: operator`, or `kind: daemon` for the uninstall) | none |",
    text: "| `sign_ins_lock` (`kind: operator`, or `kind: daemon` for the uninstall and when the operator turns agentwatch's gate `browser.sign_ins` off (also at a connect while the gate is off)) | none | Locks the store: the service drops the open private half. `data`: `{}`. |",
  },
  {
    why: "the order at each connect, and the gate's off",
    old: "The order at each connect: `config`, `set_sessions`, then `sign_ins`, before any other op of the stored sign-ins.",
    text: "The order at each connect while agentwatch's gate `browser.sign_ins` is on: `config`, `set_sessions`, then `sign_ins`, before any other op of the stored sign-ins. While the gate is off the daemon sends no op of the stored sign-ins except one `sign_ins_lock` (`kind: daemon`) when the gate goes off, and at a connect while the gate is off and the store has a key, and no `sign_ins`; the service keeps its last snapshot and its removed ids, so the gate's off removes no id. When the gate goes on again, the daemon's next `sign_ins` is a full snapshot as at a connect.",
  },
  {
    why: "the resend at each change of the store's files: only while the gate is on (review-188 B1; the daemon lead's OK at 04dab32)",
    old: "The daemon sends `sign_ins` again at each change of the store's files.",
    text: "While the gate is on, the daemon sends `sign_ins` again at each change of the store's files.",
  },
  {
    why: "the daemon's own state: the last 200 acts and the last 50 refusals",
    old: "The daemon keeps the last 200 `sign_in` events in its own state",
    text: "The daemon keeps the last 200 acts (a `start` with its `end`) and, apart from them, the last 50 refusals (an `end` with no `start`) in its own state, and the Browser pane shows the last 20 of each credential.",
  },
];
test("board ab-v16.97.11: C12 says each text of the stored sign-ins gate exactly (the provenance list, the ops table row of sign_ins_lock, the order, the daemon's acts and refusals), and no old text", async () => {
  assert.equal(V16_97_11.length, 5);
  for (const e of V16_97_11) {
    assert.ok(says(C12, travelNow(e.text)), `C12, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  // Each text is in its own part: the provenance list, the ops table, and the part on the stored sign-ins.
  assert.ok(says(part(C12, "Provenance (the daemon lead's R7)."), travelNow(V16_97_11[0].text)), "the provenance list");
  assert.ok(C12.split("\n").includes(V16_97_11[1].text), "the ops table row, on one line");
  assert.deepEqual(table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("sign_ins_lock")?.[0], "none", "the row keeps its op name and its fields");
  const store = part(C12, "The stored sign-ins (from stage 1e part 1; board ab-v16.97.2).");
  for (const e of V16_97_11.slice(2)) assert.ok(says(store, e.text), `the part on the stored sign-ins: ${e.why}`);
  // The code: sign_ins_lock takes kind daemon, and the comment at the kinds names the gate's off.
  const code = await import("../src/service/control.ts");
  assert.deepEqual([...code.OPS.sign_ins_lock.kinds!], ["operator", "daemon"], "the code's kinds of sign_ins_lock");
  assert.deepEqual([...code.OPS.sign_ins_lock.kinds!], OPS.sign_ins_lock.kinds, "the reference's kinds of sign_ins_lock");
  assert.ok(says(readOr("src/service/control.ts"), "/** `sign_ins_lock`: the operator, or the daemon at the uninstall and at the gate's off (also at a connect while the gate is off);"), "the comment at LOCK in control.ts");
});

// Board ab-v16.94.7.1 (stage 5 T1; the plan docs/superpowers/plans/2026-11-16-stage-5-remote-scopes.md, task T1): the
// remote items of set_sessions get their patterns, their token and their count (the plan's Q8: the service's own fence),
// and status lists them. Each changed text of C12, old then new, exactly; the old text is gone; the PR's body lists them
// for the daemon lead's explicit OK.
const V16_94_7_1: { why: string; old: string; text: string }[] = [
  {
    why: "the field rules: the remote items' patterns, token and count (lines 167 to 169)",
    old: "`remote[].scope` and `remote[].list` are strings, and the shape step checks no pattern for them: `remote` stays empty until stage 5, which gives a remote scope a `<box>/` part (the self-contained design, section 9) and changes this rule first.",
    text: "`remote[].scope` matches C11's remote scope pattern, and its box part is `remote[].box`; `remote[].list` matches the scope pattern. A remote item's `mcp_token` is 64 lowercase hex digits, never `null`. At most 64 items of `remote` have one `box`.",
  },
  {
    why: "the requests' table, the fields of set_sessions (line 242)",
    old: "`remote` (`[{\"scope\",\"box\",\"list\",\"mcp_token\"}]`, empty until stage 5)",
    text: "`remote` (`[{\"scope\",\"box\",\"list\",\"mcp_token\"}]`, the sessions of other boxes; non-empty only to a service whose hello lists `remote_scopes`)",
  },
  {
    why: "the connection tokens: the remote items (lines 504 and 505)",
    old: "Each item of `remote` carries its remote session's fingerprint in the same field (stage 5: the calling box's daemon mints the remote token). `remote` stays empty until stage 5.",
    text: "Each item of `remote` (the sessions of other boxes; non-empty only to a service whose hello lists `remote_scopes`) carries its remote session's fingerprint in the same field (stage 5: the calling box's daemon mints the remote token).",
  },
  {
    why: "the data of the reads: status's remote (after line 313)",
    old: "",
    text: "- `remote` holds each remote item of the last `set_sessions`, as `{\"scope\",\"box\",\"list\",\"mcp_token\":true}`.",
  },
];
test("board ab-v16.94.7.1: C12 says each text of the remote items exactly (the field rule, the fields of set_sessions, the connection tokens, status's remote), no old text, and the code's rule and status follow it", async () => {
  assert.equal(V16_94_7_1.length, 4);
  for (const e of V16_94_7_1) {
    assert.ok(says(C12, travelNow(e.text)), `C12, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old) assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  assert.ok(!says(C12, "empty until stage 5") && !says(C12, "stays empty until stage 5"), "no text says that remote stays empty until stage 5");
  // Each text is in its own part: the field rules, the requests' table, the connection tokens, the data of the reads.
  assert.ok(says(RULES, travelNow(V16_94_7_1[0].text)), "the field rules");
  assert.ok(says(table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions")![0], V16_94_7_1[1].text), "the row of set_sessions");
  assert.ok(says(part(C12, TOKEN_HEADING), V16_94_7_1[2].text), "the part on the connection tokens");
  const reads = part(C12, "The data of the reads (stage 1a).");
  assert.ok(says(reads, travelNow(V16_94_7_1[3].text)), "the data of the reads");
  assert.ok(flat(reads).indexOf(flat("- `sessions` holds each session of the last `set_sessions`")) < flat(reads).indexOf(travelNow(V16_94_7_1[3].text)), "after the bullet of sessions");
  // The code: the remote items' rule is the reference's for each remote vector line, and the service's status gives remote.
  const code = await import("../src/service/control.ts");
  const remoteLines = [...control.requests, ...control.badRequests].filter((v: any) => v.req.op === "set_sessions" && v.req.remote.length > 0);
  assert.ok(remoteLines.length >= 8, "the remote lines of the vectors");
  for (const v of remoteLines) assert.equal(code.fieldFits("remote", v.req.remote), fieldFits("remote", v.req.remote), `${v.req.id}: the code's rule of remote is the reference's`);
  assert.ok(remoteLines.some((v: any) => v.res.ok && new Set(v.req.remote.map((x: any) => x.box)).size === 2), "a good line with the remote items of two boxes");
  const { Stage1a } = await import("../src/service/service.ts");
  const svc = new Stage1a({ agentDoor: { url: (x: string) => x, state: () => ({ form: "pidfd" }) } as any, parts: [{ ops: {}, features: () => ["remote_scopes"] }] });
  const good = remoteLines.find((v: any) => v.res.ok)!;
  svc.handle(good.req);
  assert.deepEqual(svc.status().remote, good.req.remote.map((x: any) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: true })), "status's remote");
});

// Board ab-v16.94.7.3 (stage 5 T2; the plan docs/superpowers/plans/2026-11-16-stage-5-remote-scopes.md, task T2, and the
// lead's notes of the review of T1): the remote item's list and its place in set_scopes (the daemon lead's rule), the
// end of a remote scope at its drop (Q7), and the Mac's case rule for the box parts. The PR's body lists each new text for
// the daemon lead's explicit OK.
const REMOTE_T2 = {
  list: "Each `remote` item's scope gets the list that the item names (`remote[].list`), never a repo's list, and each `set_scopes` object names it while the item lives, except while C4's rule 2 or the restart gate keeps it out, as for a local scope. The service sends `default` `null`, so a remote scope that an object leaves out has no list.",
  end: "A snapshot that drops a `remote` item ends that scope as `session_ended` ends a local one (stage 5, Q7): the file of ended scopes records it first (C4 rule 2), its tabs close (`end_scope`), its MCP sessions end, and the next `set_scopes` leaves it out.",
  box: "The box parts of `remote` follow the same rule (stage 5): two boxes whose names differ only in case, for example `LinuxBox` and `linuxbox`, are one box on APFS, and the limit of 64 items of one `box` would count them as two. Of such boxes the one that the service already has (the box of a `remote` item of the last `set_sessions`) stays, and each item of each other box is dropped; when the service has none of them, each item of each of them is dropped.",
};
test("board ab-v16.94.7.3: C12's set_sessions row says each new text of T2 exactly: a remote item's own list in each object (the daemon lead's rule), the end at its drop (Q7), the Mac's case rule for the box parts", () => {
  const row = table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions");
  assert.ok(row, "the row of set_sessions");
  for (const s of Object.values(REMOTE_T2)) assert.ok(says(row![1], s), `the row of set_sessions says: ${s}`);
});

test("board ab-v16.94.7.3: on the Mac two boxes that differ only in case are one group: the box that the service has stays, a new pair goes whole, a remote scope that differs only in case goes, and a box part that equals a local scope's name is no clash; on Linux each stays", async () => {
  const { Stage1a } = await import("../src/service/service.ts");
  const by = { kind: "daemon", user: "u", via: "daemon" };
  const make = (foldCase: boolean) => {
    const got: any[] = [], logs: string[] = [];
    // features: the hello's remote_scopes, so status gives remote (C12's feature rule; stage 5 T4).
    const part = { ops: {}, setSessions: (req: any) => got.push(req), features: () => ["remote_scopes"] };
    const svc = new Stage1a({ agentDoor: { url: (s: string) => `url:${s}`, state: () => ({ form: "pidfd" as const }) }, parts: [part], foldCase, log: (l: string) => logs.push(l) });
    let id = 0;
    const set = (scopes: string[], remote: string[]) => svc.handle({ t: "req", id: ++id, op: "set_sessions", by,
      sessions: scopes.map((scope, i) => ({ scope, repo: null, roots: [{ pid: 100 + i, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null })),
      remote: remote.map((scope, i) => ({ scope, box: scope.split("/")[0], list: "grant", mcp_token: String(i + 1).padStart(64, "0") })), box: { hosts: [], cookie_names: [] } } as any);
    const remote = () => (svc.status().remote as any[]).map((x) => x.scope);
    return { svc, set, remote, got, logs };
  };
  const mac = make(true);
  mac.set(["linuxbox"], ["LinuxBox/web-1"]);
  assert.deepEqual(mac.remote(), ["LinuxBox/web-1"]);
  mac.set(["linuxbox"], ["LinuxBox/web-1", "linuxbox/web-2", "linuxbox/web-3"]);
  assert.deepEqual(mac.remote(), ["LinuxBox/web-1"], "the box that the service has stays; each item of the other box goes");
  assert.deepEqual(mac.got.at(-1).remote.map((x: any) => x.scope), ["LinuxBox/web-1"], "the parts get the snapshot without them");
  assert.deepEqual((mac.svc.status().sessions as any[]).map((s) => s.scope), ["linuxbox"], "a local scope with the box part's name is no clash");
  assert.equal(mac.logs.length, 2, "a log line for each dropped item");
  assert.match(mac.logs[0], /scope linuxbox\/web-2 .*box linuxbox .*LinuxBox.* only in case/);
  const note = mac.svc.status().operator_text as string;
  assert.match(note, /The scope linuxbox\/web-2 has no agent browser: on this Mac its box linuxbox and LinuxBox differ only in case, so they would share one folder\./);
  // A new pair of boxes, with no box that the service has: each item of each goes.
  mac.set([], ["LinuxBox/web-1", "Mac2/a", "mac2/b"]);
  assert.deepEqual(mac.remote(), ["LinuxBox/web-1"]);
  // Two remote scopes that differ only in case (one box): the one that the service has stays.
  mac.set([], ["LinuxBox/web-1", "LinuxBox/WEB-1"]);
  assert.deepEqual(mac.remote(), ["LinuxBox/web-1"]);
  // The next snapshot without the clash takes the other box, and the notes go.
  mac.set([], ["linuxbox/web-2"]);
  assert.deepEqual(mac.remote(), ["linuxbox/web-2"]);
  assert.doesNotMatch(mac.svc.status().operator_text as string, /differ only in case/);
  // On Linux each box stays.
  const linux = make(false);
  linux.set([], ["LinuxBox/web-1", "linuxbox/web-2"]);
  assert.deepEqual(linux.remote(), ["LinuxBox/web-1", "linuxbox/web-2"]);
  assert.equal(linux.logs.length, 0);
});

test("board ab-v16.94.7.3 (Q7): a set_sessions that drops a remote item ends the scope at each part before the parts get the snapshot, as session_ended does; on the Mac the drop of a remote scope whose case twin is live goes to no part (nameEnded only); a kept item ends nothing", async () => {
  const { Stage1a } = await import("../src/service/service.ts");
  const by = { kind: "daemon", user: "u", via: "daemon" };
  const make = (foldCase: boolean) => {
    const order: string[] = [];
    const part = { ops: {}, setSessions: (req: any) => order.push(`set ${req.remote.map((x: any) => x.scope).join(",")}`), sessionEnded: (s: string) => order.push(`end ${s}`), nameEnded: (s: string) => order.push(`name ${s}`) };
    const svc = new Stage1a({ agentDoor: { url: (s: string) => `url:${s}`, state: () => ({ form: "pidfd" as const }) }, parts: [part], foldCase });
    let id = 0;
    const set = (remote: string[]) => svc.handle({ t: "req", id: ++id, op: "set_sessions", by, sessions: [{ scope: "box1", repo: null, roots: [{ pid: 100, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null }],
      remote: remote.map((scope, i) => ({ scope, box: scope.split("/")[0], list: "grant", mcp_token: String(i + 1).padStart(64, "0") })), box: { hosts: [], cookie_names: [] } } as any);
    return { svc, set, order };
  };
  const linux = make(false);
  linux.set(["box1/web-9", "box1/web-8"]);
  linux.set(["box1/web-8"]);
  assert.deepEqual(linux.order, ["set box1/web-9,box1/web-8", "end box1/web-9", "set box1/web-8"]);
  assert.ok(linux.svc.ended.has("box1/web-9"), "the service records the end");
  linux.set(["box1/web-8"]);
  assert.deepEqual(linux.order.slice(3), ["set box1/web-8"], "a kept item ends nothing");
  // On the Mac: box1/web-9 is live; the next snapshot has box1/WEB-9 only: on APFS the old name's folders are the new one's.
  const mac = make(true);
  mac.set(["box1/web-9"]);
  mac.set(["box1/WEB-9"]);
  assert.deepEqual(mac.order, ["set box1/web-9", "name box1/web-9", "set box1/WEB-9"]);
});

// Board ab-v16.94.7.5 (stage 5 T4; the plan docs/superpowers/plans/2026-11-16-stage-5-remote-scopes.md, task T4 and Q5):
// the hello's feature remote_scopes and the carrier's switch on the command line (the plan's texts), and this task's own:
// the status's key remote with the feature (T1's review note), the fake's feature and remote items, and the test flag of
// the live check. Each text exactly; each old text is gone; the PR's body lists them, old then new, for the daemon lead's
// explicit OK. The code follows the words.
const T4_C12: { why: string; plan: boolean; old: string; text: string }[] = [
  { plan: true, why: "the feature names: remote_scopes",
    old: "against the `mcp_token` of `set_sessions`: the connection tokens, below), and `sign_ins`",
    text: "`remote_scopes` (stage 5: the service serves the remote MCP path for the `remote` items of `set_sessions`, and gives the key `remote` of `status`; the connection tokens, below)" },
  { plan: true, why: "the hello's remote_scopes (Q5)", old: "",
    text: "- The service's hello gets the feature `remote_scopes` in stage 5 (Q5 of the plan `docs/superpowers/plans/2026-11-16-stage-5-remote-scopes.md`), listed only while the carrier rule can run: the switch is on (`--gateway-label` and `--gateway-command`, the command of stage 5, below), the peer reader is ready, and the MCP path serves (C11, the remote MCP path). It is fixed at the service's start, as `mcp_token` is. agentwatch sends `\"remote\":[]` to a service whose hello does not list it, and the browser grant's pane says why." },
  { plan: true, why: "the command of stage 5: --gateway-label and --gateway-command", old: "",
    text: "**The command (stage 5).** `agent-browser service` takes the carrier's switch (C11, the remote MCP path): `[--gateway-label <label> --gateway-command <file>]`. agentwatch's install passes both only when stage 5 is on (Q4). - `--gateway-label`: the launchd label of the gateway's job, whose pid the carrier rule reads at each accept of the agent door (rule 1). It goes with `--gateway-command`. On Linux it gives no carrier: a Linux serving box comes later. - `--gateway-command`: the file of the gateway's command, in the form of the daemon's expected command (above): the gateway writes it at its start, and the service reads it at each accept (rule 3). - With no `--gateway-label` the agent door has no carrier, and the hello has no `remote_scopes`. An empty value, or one of `--gateway-label` and `--gateway-command` without the other, is a usage error, and the service does not start. A label that names no running gateway job, or a command file that does not give the running gateway's command, gives no carrier (fail closed)." },
  { plan: false, why: "the data of the reads: the status row names remote",
    old: "\"endpoint\",\"mcp\",\"sessions\",\"lists\"",
    text: "\"endpoint\",\"mcp\",\"sessions\",\"remote\",\"lists\"" },
  { plan: false, why: "the data of the reads: remote only with the feature (T1's review note)", old: "",
    text: "- `remote` holds each remote item of the last `set_sessions`, as `{\"scope\",\"box\",\"list\",\"mcp_token\":true}`. A service whose hello has no feature `remote_scopes` gives no key `remote` (stage 5 T4)." },
  { plan: false, why: "--test: the carrier's test flag (the brief's change to the plan: no unit)",
    old: "index. agentwatch never passes these flags.",
    text: "Its test-only `--test-gateway-pid <pid>` (stage 5) takes the place of `--gateway-label`, with `--gateway-command`: the carrier rule reads that pid as the gateway job's pid, the live harness's fake gateway (no unit and no job). The service refuses it outside `--test`. agentwatch never passes these flags." },
  { plan: false, why: "the fake's hello: remote_scopes",
    old: "the features `fake`, `mcp_token` and `sign_ins`.",
    text: "Its hello has `\"commit\":null` and the features `fake`, `mcp_token`, `remote_scopes`, `sign_ins` and `sign_ins_agent`." },
  { plan: false, why: "the fake's remote items and status", old: "",
    text: "- It takes the `remote` items of `set_sessions` by the field rules and keeps them, in memory only, and its `status` gives them in `remote`, as the service's does. It serves no remote MCP path." },
];
test("board ab-v16.94.7.5: C12 says T4's texts exactly (the hello's remote_scopes, the command of stage 5, the status's remote with its feature, the test flag, the fake), each old text is gone, and the code follows them", async () => {
  for (const e of T4_C12) {
    assert.ok(says(C12, travelNow(e.text)), `C12, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old) assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  assert.ok(says(table(C12, "| Read | Its answer's `data` |").get("status")![0], T4_C12[3].text), "the status row");
  assert.ok(says(part(C12, "The data of the reads (stage 1a)."), travelNow(T4_C12[4].text)), "the remote bullet in the data of the reads");
  assert.ok(says(part(C12, "The fake service (`--fake`; the daemon lead's C10)."), T4_C12[7].text), "the fake's part");
  const fake = await import("../src/service/fake.ts");
  assert.deepEqual([...fake.FAKE_FEATURES], ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs"]);
  const main = await import("../src/service/main.ts");
  assert.match(main.SERVICE_USAGE, /\[--gateway-label LABEL --gateway-command FILE\]/);
  assert.match(main.SERVICE_USAGE, /\[--test-gateway-pid PID\]/);
  // The status of the vectors (q1) names remote: the fake lists remote_scopes.
  const q1 = control.requests.find((v: any) => v.req.id === "q1").res.data;
  assert.deepEqual(q1.remote, [], "q1: no remote item");
});

// Board ab-v16.94.7.9 (stage 5: the text slips of T4's review; notes 3 and 11 of the review of #196): the command of
// stage 5 says what gatewayOption does with a bad value (a usage error: the service does not start), and the row of
// set_sessions says that a remote scope's MCP sessions have a folder (T3's scopeFolder). Each new text exactly; each old
// text is gone; the PR's body lists them, old then new, for the daemon lead's explicit OK. The code follows the words.
const S5_TEXTFIX_C12 = [
  { why: "the command of stage 5: a bad value is a usage error, or gives no carrier (note 3)",
    old: "A missing or wrong value gives no carrier (fail closed).",
    text: "An empty value, or one of `--gateway-label` and `--gateway-command` without the other, is a usage error, and the service does not start. A label that names no running gateway job, or a command file that does not give the running gateway's command, gives no carrier (fail closed)." },
  { why: "set_sessions: a remote scope's MCP folder (note 11)",
    old: "a `remote` item gets no MCP session before stage 5's remote token, so it makes no folder.",
    text: "The names of `sessions` and the scopes of `remote` items follow the scope patterns, which are ASCII, so no two of them differ only in Unicode normalization. From stage 5 a remote scope's MCP sessions have the folder `<state>/mcp-remote/<box>/<session>/`, which the remote scope's end removes (C11, the scope's folder)." },
];
test("board ab-v16.94.7.9: C12 says what the code does with a bad gateway value and that a remote scope's MCP sessions have the folder <state>/mcp-remote/<box>/<session>/; each old text is gone", async () => {
  for (const e of S5_TEXTFIX_C12) {
    assert.ok(says(C12, e.text), `C12, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  assert.ok(says(part(C12, "The command (stage 5)."), S5_TEXTFIX_C12[0].text), "in the command of stage 5");
  assert.ok(says(table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions")![1], S5_TEXTFIX_C12[1].text), "in the row of set_sessions");
  const { gatewayOption } = await import("../src/service/main.ts");
  const { UsageError } = await import("../src/errors.ts");
  const bad: [string, Record<string, string>, RegExp][] = [
    ["an empty label", { "gateway-label": "", "gateway-command": "/c/f.json" }, /--gateway-label is empty/],
    ["an empty command file", { "gateway-label": "x", "gateway-command": "" }, /--gateway-command is empty/],
    ["the label alone", { "gateway-label": "x" }, /--gateway-label goes with --gateway-command/],
    ["the command file alone", { "gateway-command": "/c/f.json" }, /--gateway-command goes with --gateway-label/],
  ];
  for (const [what, v, why] of bad) assert.throws(() => gatewayOption(v, false), (e: unknown) => e instanceof UsageError && why.test((e as Error).message), what);
  const { scopeFolder } = await import("../src/service/mcp/transport.ts");
  assert.equal(scopeFolder("/state", "box1/web-9"), "/state/mcp-remote/box1/web-9/", "a remote scope's folder");
  assert.equal(scopeFolder("/state", "web-9"), "/state/mcp/web-9/", "a local scope's folder");
});

// ---- Board goal ab-sta, Task 1: the card payments (the secure card checkout design, sections 6, 7 and 10) ----
// C12's new part "The card payments" holds exactly the items of CARD_PAY, in order, after the stored sign-ins and before
// the start and the stop by use. Its tables name the plan's ops and events with their fields, and the vectors'
// cardPay follow the part: the kind rule, the errors, the record's plain fields, the events' fields, the page-order
// hash, the feature, and no card value.
const CARD_PAY_HEADING = "The card payments (board goal ab-sta; the secure card checkout design).";
const CARD_PAY: { why: string; text: string }[] = [
  { why: "the card payments, item 1 (board ab-sta.7: CARD_ACT_C12)", text: "**The card payments (board goal ab-sta; the secure card checkout design).** The design is `docs/superpowers/specs/2026-11-21-secure-card-checkout-design.md`, sections 6, 7 and 10, with the operator's answers of 2026-11-21 (board item ab-uzv: Q1 to Q4). A card is a record of the stored sign-ins' store (above), under the same store key and passphrase (Q4). The payment act is C11's (the card payment). This part fixes the contract: the service has it only with the option `--card-pay` of agent-browser's command (C11, the card payment; board ab-sta.7), and the daemon lead builds agentwatch's part." },
  { why: "the card payments, item 2 (board ab-sta.7: CARD_ACT_C12)", text: "The feature. The service has the ops `card_seal` and `pay_approve` and the events `pay_request`, `pay_result` and `pay` only with the feature name `card_pay` in its hello, next to the feature `sign_ins`. A service whose hello does not have it answers both ops `unsupported` and sends none of the three events, and the daemon sends both ops only to a service whose hello has it. Only the hello of a service that agent-browser's command starts with `--card-pay` (on Linux, off by default) has the feature `card_pay`; agentwatch does not start the service so yet, and the fake's hello never has it." },
  { why: "the card payments, the Linux service has the card side only", text: "The Linux service has the card side only. With `--card-pay` it keeps the ops `card_seal` and `pay_approve`, the events `pay_request`, `pay_result` and `pay`, and the store's cards, and it never runs the payment act: each `browser_pay` call gets the Linux text of C11's table (the Linux rule) at once, with no window, no card read, no event and no `pay_request`." },
  { why: "the card payments, item 3", text: "Both ops are operator acts. The service applies `card_seal` and `pay_approve` only with `kind: operator` (provenance, above), and any other kind gets `not the operator`. For `pay_approve` this rule, not the seal alone, makes the operator's approval: the pane key's public half is no secret, so a program can seal to it." },
  { why: "the card payments, item 4", text: "The record kind `card`." },
  { why: "the card payments, item 5", text: "A card's record file is `{\"v\":1,\"kind\":\"card\",\"id\",\"gen\",\"name\",\"brand\",\"state\",\"added\",\"changed\",\"sealed\"}`. Its plain fields are the name, the brand and the state; no plain field holds a digit of the card's number." },
  { why: "the card payments, item 6", text: "The seal binds the plain fields `v`, `kind`, `id`, `gen`, `name` and `brand` as its additional data. `state`, `added` and `changed` are the daemon's, for the Browser pane, outside the seal, as in a sign-in's record. `sealed` is the sign-in record's `{\"epk\",\"iv\",\"ct\",\"tag\"}` with the same store key, over `{\"holder\":<text>,\"number\":<text>,\"expiry\":<text>,\"csc\":<text>,\"postal\":<text>}`. The store keeps the security code with the card (Q1)." },
  { why: "the card payments, item 7", text: "`kind` is in the seal's additional data. A sign-in's record has no `kind`, and a card's record has `\"kind\":\"card\"`, so the seal of a card never opens as a sign-in's, and the reverse. The sign-in act refuses a card: a record with a `kind` is no stored sign-in for its check 2 (C11). The payment act refuses a sign-in: it takes only a record whose `kind` is `card` (C11, the card payment, check 4)." },
  { why: "the card payments, item 8", text: "The rules of a card. `id` is `card-` and 8 lowercase hex digits, which the service makes at random. `name` matches C11's scope pattern. `brand` is `visa`, `mastercard`, `amex`, `discover` or `other`, which the service reads from the number's first digits. In the sealed values, `number` is 12 to 19 digits with a valid check digit (Luhn), `expiry` is `MM/YY`, `csc` is 3 or 4 digits, `holder` is printable text of at most 100 characters, and `postal` is printable text of at most 16 characters. A value that breaks a rule gets `the card is not valid (field <field>)`, which names the field, never a value." },
  { why: "the card payments, item 9", text: "A `sign_ins` snapshot holds a card's file as one more record, by the rules of the snapshot (above). The first build holds one card (the lead's call): the daemon writes the record of each new `card_seal` and removes the file of the card before it, so that card's `id` becomes a removed id." },
  { why: "the card payments, item 10", text: "The payment's requests (daemon to service)." },
  { why: "the card payments, item 11", text: "| The payment's op | Fields | What the service does, and its answer's `data` |" },
  { why: "the card payments, item 12", text: "| `card_seal` (operator) | `sealed` | Opens the pane's seal of the card form, checks the rules of a card, and seals a new card record with the store's open key: `v` 1, `kind` `card`, a new `id`, `gen` 1, the `name` and the `brand`. `data`: `{\"record\":{...},\"sealed\":{...}}`: the six plain fields as the service sealed them, and the sealed part, which the daemon writes as one record file. |" },
  { why: "the card payments, item 13", text: "| `pay_approve` (operator) | `request`, `sealed` | The operator's Approve or Refuse of one payment request in the Browser pane. Checks the pane's seal against the service's own request, then starts the act (C11) or ends the request. `data`: `{}`. |" },
  { why: "the card payments, item 14", text: "The fields. `sealed` has the shape of the pane's seal (above). `request` is the request's id, 16 lowercase hex digits. A field of another form is a `bad request`." },
  { why: "the card payments, item 15 (board ab-sta.5: the daemon lead's point a at the OK of PR #224, the binding's op)", text: "The pane's seal of the card form. The Browser pane seals `{\"name\":<text>,\"holder\":<text>,\"number\":<text>,\"expiry\":<text>,\"csc\":<text>,\"postal\":<text>}` to the pane key, as the pane's seal (above) with the purpose `browser-sign-in` and only the fields `op`, `rid` and `at`. The pane checks the number's check digit before the seal, and no value leaves the tab unsealed. The binding's `op` keeps the seals apart: a pane's seal of a sign-in (`op` `sign_in_seal`) never opens as `card_seal`, and a seal of the card form (`op` `card_seal`) never opens as `sign_in_seal` or as another op of the stored sign-ins. The vectors' `cardPay.opBinding` give a seal made for each of the two ops that the other op refuses with `the sealed value cannot be opened`." },
  { why: "the card payments, item 16", text: "The pane's seal of an approval. The pane seals `{\"answer\":\"approve\"}` or `{\"answer\":\"refuse\"}` to the pane key with the purpose `browser-pay` (not `browser-sign-in`), the fields `op`, `rid` and `at` of the seal rules, and the binding fields `request` (the request id), `origin`, `amount`, `currency`, `card` (the card's name) and `order` (the page-order hash), each as the `pay_request` event gave it. The binding's bytes are the pane's seal's, with `agentwatch-browser-pay-v1` in place of `agentwatch-browser-sign-in-v1`. The rules of `rid` and `at` are the pane's seal's." },
  { why: "the card payments, item 17", text: "The checks of the two ops. After the kind, the service checks them in this order: the snapshot and the state (with the texts of the stored sign-ins, above); for `card_seal` the seal, then the rules of a card; for `pay_approve` the request, then the seal. A `request` that the service does not know, or whose request ended, expired or had an answer, gets `this payment request is gone`. A seal whose `rid` or `at` breaks the seal rules gets `the sealed value cannot be opened`. An approval's seal that does not open with the binding of the service's own request gets `this approval does not match the payment request`; that request then ends (C11), and no act starts." },
  { why: "the card payments, item 18", text: "The payment's events (service to daemon)." },
  { why: "the card payments, item 19", text: "| The payment's event | Fields |" },
  { why: "the card payments, item 20 (board ab-sta.14: CARD_HOSTED_C12)", text: "| `pay_request` | `id`, `scope`, `origin`, `provider_origin` (only when the page pays through a provider's hosted page; C11 now stops such a page, so the service never sends it), `order` (`lines`, `total`, `currency`, and `delivery` only when the page shows a delivery name or email), `description`, `card`, `expires`, `earlier` (a list of `state`, `text` and `at`); never a value of the card, a URL path or a query |" },
  { why: "the card payments, item 21", text: "| `pay_result` | `id`, `scope`, `origin`, `state` (`paid`, `declined`, `unknown` or `stopped`), `text`, `at`, `alert`; never a value of the card, an order line, a description, a URL path or a query |" },
  { why: "the card payments, item 22", text: "| `pay` | `state` (`start` or `end`) |" },
  { why: "the card payments, item 23", text: "`pay_request` comes once for each payment request, when the service has read the page's order and found its total equal to the request's amount and currency. `id` is the request's id, 16 lowercase hex digits that the service makes at random. `scope` is the caller's scope and `origin` the merchant's origin. `order` is the page's order as the act read it, as plain text: `lines` is a list of at most 50 texts of at most 200 characters each, with no line that holds the card's last four digits, a run of four or more of the number's digits or its expiry (C11's filter), `total` and `currency` are the request's `amount` and `currency`, and `delivery` is `{\"name\":<text>,\"email\":<text>}` with only the ones that the page shows. `description` is the agent's text, `card` the card's name, and `expires` the end of the wait for the operator's answer in UTC (ISO 8601), 10 minutes after the request's first `pay_request`. `earlier` holds each result of the same origin in the last 24 hours from the service's keep (C11), the newest first, as `{\"state\":\"<state>\",\"text\":\"<text>\",\"at\":\"<time>\"}`; it is `[]` when there is none." },
  { why: "the card payments, item 24", text: "The service sends each `pay_request` that still waits again after each new hello of the daemon (a daemon restart), with the same `id` and the same fields except `earlier`, which it reads again. A `pay_request` of an `id` that the daemon holds replaces it." },
  { why: "the card payments, item 25", text: "`pay_result` comes once for each payment request that sent a `pay_request`, at the request's end: also for the operator's refusal, the expiry, a cancel and an approval that does not match. `id` is the `pay_request`'s id, and `scope` and `origin` are its. `state` and `text` are the result's state and text of C11's table, with no `Not paid: ` before the text and no line of the block after it. `at` is the result's time in UTC (ISO 8601). `alert` is `true` for each `unknown` and for `Paid, but the merchant's confirmation shows <amount>`, else `false`. A `pay_result` that the daemon missed is in the `earlier` of the origin's next `pay_request`." },
  { why: "the card payments, item 26", text: "The page-order hash. The binding's `order` is the lowercase hex SHA-256 of the UTF-8 bytes of the event's `order` as compact JSON with sorted keys at each level and no ASCII escapes (as the lines of the door), with no `delivery` key when the page shows none. A change of a line, of the total or of the delivery changes the hash; a countdown or a banner is no part of the order. The vectors' `cardPay.orderHash` gives an order and its hash." },
  { why: "the card payments, item 27", text: "`pay` comes with `state` `start` right before the payment act's first key, and with `state` `end` at the act's end (C11). The live view sends no frame and plays no input from a `start` to the next `end`, or for 5 minutes after a `start` with no `end` (the act's longest time from its first key, C11). An `end` with no `start` before it ends no blank." },
  { why: "the card payments, item 28", text: "The lines that hold a seal. The request lines of `card_seal` and `pay_approve` hold a pane's seal, and the answer of `card_seal` and the request line of `sign_ins` hold a sealed card. No line holds a plain value of the card." },
  { why: "the card payments, item 29", text: "The log. The service logs each of the two ops with its provenance and the card's id and name or the request's id. No log line of either side holds a value of the card, a pane's seal, a sealed card, the page's order or the agent's description." },
  { why: "the card payments, item 30 (board ab-sta.5: the daemon lead's point b at the OK of PR #224, the bare host)", text: "The daemon's part (the daemon lead's later work, not in this repository): the card form, the approval screen in plain text (never HTML) with the page's words and the agent's words apart, the Web Push `A payment waits for your approval in the Browser pane.` with the origin as its bare host (no scheme, no path and no query, as `pay_result` carries no path or query), the amount, and no card value, the earlier results of `earlier` on the approval screen, the end of the approval screen at each `pay_result`, an alert to the operator at once for each `pay_result` whose `alert` is `true`, and the blank of the live view on `pay`. The daemon sends `card_seal` and `pay_approve` only with the gateway's field (provenance, above)." },
  { why: "the card payments, item 31 (board ab-sta.5: the vectors' opBinding; board ab-sta.18: test/vectors/pay-seal.json)", text: "The vectors. `test/vectors/control.json`'s `cardPay` holds the lines of this part: each op with its answer for a service whose hello has the feature `card_pay`, the `unsupported` answer of a service without it, the events, `orderHash`, `payDoneCodes` (each code of a `pay_done` of the travel, with its state, its row of C11's table of results and the value that the row's text holds) and `opBinding` (a request of each op whose seal was made for the other op). Its seals and sealed parts are stand-ins of the right form, no real seal and no value of a card, except the two seals of `opBinding`: real seals of stand-in values to the vectors' test pane key, which no value of a card is in. `test/vectors/pay-seal.json` holds the pane's seal of an approval. Its `seals` are two real seals that agentwatch's Browser pane made, `{\"answer\":\"approve\"}` and `{\"answer\":\"refuse\"}` with the purpose `browser-pay`, to the vectors' test pane key. They bind the first `pay_request` of `cardPay` and its page-order hash, and each has its binding's bytes. They are the seals of agentwatch's `agentwatch/tests/fixtures/card_pay_answer_seal.json` byte for byte, so the tests of the two sides open the same seals. Its `refused` cases must not open: a seal of the purpose `browser-sign-in`, another `amount`, another `order`, the label `agentwatch-browser-pay-v2` in place of `agentwatch-browser-pay-v1`, and another order of the binding's fields." },
];
/** The plan's events and their fields (Task 1's Interfaces, and review-224's pay_result and earlier); `provider_origin` is optional, and so is `order.delivery`. */
const PAY_EVENTS: Record<string, { want: string[]; optional: string[] }> = {
  pay_request: { want: ["id", "scope", "origin", "order", "description", "card", "expires", "earlier"], optional: ["provider_origin", "box", "travel"] },
  pay_result: { want: ["id", "scope", "origin", "state", "text", "at", "alert"], optional: ["box", "travel"] },
  pay: { want: ["state"], optional: [] },
};
/** The texts of C11's table of the card payment (the cell of the text, with no code span marks). */
const payTexts = () => { const p = part(C11, "The card payment (board goal ab-sta; the secure card checkout design)."); return p.split("\n").filter((l) => l.startsWith("| ") && l.split(" | ").length === 3).map((l) => { const c = l.slice(2, -2).split(" | "); return { state: c[1].replaceAll("`", ""), text: c[2].replace(/^`|`$/g, "") }; }); };
/** A text of the table with its placeholders filled (`<x>` stands for any value). */
const fitsText = (t: string, filled: string) => new RegExp(`^${t.split(/<[a-z]+>/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+")}$`).test(filled);
/** Compact JSON with sorted keys at each level and no ASCII escapes (C12, the page-order hash). */
const canon = (x: unknown): string => Array.isArray(x) ? `[${x.map(canon).join(",")}]` : isObj(x) ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon(x[k])}`).join(",")}}` : JSON.stringify(x);
const orderHash = (o: unknown) => createHash("sha256").update(canon(o), "utf8").digest("hex");
const PANE_SEAL = (s: any) => isObj(s) && keysOf(s).join() === "at,rid,sender,text" && /^aw1:[A-Za-z0-9_-]+$/.test(s.text) && /^[A-Za-z0-9+/]+=*$/.test(s.sender) && /^[A-Za-z0-9_-]{22,64}$/.test(s.rid) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(s.at);

test("board goal ab-sta: C12's part on the card payments holds exactly the items of CARD_PAY, in order, after the stored sign-ins", () => {
  const p = part(C12, CARD_PAY_HEADING);
  const items = cardTravelItems12(CARD_PAY.map((e) => e.text));
  for (const t of items) assert.ok(says(p, t), `C12: ${t.slice(0, 120)}`);
  assert.equal(clean(p), items.join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${CARD_PAY_HEADING}`);
  assert.ok(at > C12.indexOf(`**${STORE_HEADING}`) && C12.indexOf("\n**", at + 2) === C12.indexOf("\n**The start and the stop by use (board ab-v16.94.11).**"), "after the stored sign-ins, before the start and the stop by use");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/\/home\/|\/Users\//.test(p), "no box path");
  assert.ok(!/\d(?:[ -]?\d){11,}/.test(p), "no card number");
});

test("board goal ab-sta: the card payments' tables name the plan's ops (card_seal, pay_approve: operator only) and events (pay_request, pay) with their fields", () => {
  const ops = table(C12, "| The payment's op | Fields | What the service does, and its answer's `data` |");
  assert.deepEqual([...ops.keys()], ["card_seal", "pay_approve"]);
  assert.deepEqual(spans(ops.get("card_seal")![0]), ["sealed"]);
  assert.deepEqual(spans(ops.get("pay_approve")![0]), ["request", "sealed"]);
  const evs = table(C12, "| The payment's event | Fields |");
  assert.deepEqual([...evs.keys()], Object.keys(PAY_EVENTS));
  for (const [ev, f] of Object.entries(PAY_EVENTS)) for (const k of [...f.want, ...f.optional]) assert.ok(spans(evs.get(ev)![0]).includes(k), `${ev}: the field ${k}`);
  for (const k of ["lines", "total", "currency", "delivery"]) assert.ok(spans(evs.get("pay_request")![0]).includes(k), `pay_request's order: ${k}`);
  assert.deepEqual(spans(evs.get("pay")![0]), ["state", "start", "end"]);
  // The main tables do not change: the new ops and events come only with the feature card_pay.
  const main = table(C12, "| Op | Fields | What the service does, and its answer's `data` |");
  for (const op of ["card_seal", "pay_approve"]) assert.ok(!main.has(op), `${op} is not in the requests' table`);
  assert.ok(!table(C12, "| Event | Fields |").has("pay_request"), "pay_request is not in the event table");
});

test("board goal ab-sta: the vectors' cardPay follow the part: the feature, the kind rule, the errors, the record, the events, the page-order hash, and no card value", () => {
  const v = control.cardPay;
  assert.ok(isObj(v), "control.json has cardPay");
  assert.equal(v.feature, "card_pay");
  for (const h of control.hellos) assert.ok(!h.line.features.includes("card_pay"), `${h.note}: no hello of the vectors has card_pay (only --card-pay gives it)`);
  const errors = new Set<string>();
  for (const { note, req, res } of v.requests) {
    assert.ok(["card_seal", "pay_approve"].includes(req.op), note);
    assert.ok(byFits(req.by), `${note}: provenance`);
    assert.equal(res.t, "res", note);
    assert.equal(res.id, req.id, note);
    const shape = req.op === "card_seal" ? keysOf(req).join() === "by,id,op,sealed,t" && PANE_SEAL(req.sealed) : keysOf(req).join() === "by,id,op,request,sealed,t" && /^[0-9a-f]{16}$/.test(req.request) && PANE_SEAL(req.sealed);
    if (!shape) { assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "bad request" }, `${note}: a field of another form`); errors.add(res.error); continue; }
    if (req.by.kind !== "operator") { assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "not the operator" }, `${note}: operator only`); errors.add(res.error); continue; }
    if (res.ok === false) { errors.add(res.error); continue; }
    if (req.op === "pay_approve") { assert.deepEqual(res.data, {}, note); continue; }
    assert.deepEqual(keysOf(res.data), ["record", "sealed"], note);
    const r = res.data.record;
    assert.deepEqual(keysOf(r), ["brand", "gen", "id", "kind", "name", "v"], `${note}: the six plain fields of the seal`);
    assert.ok(r.v === 1 && r.kind === "card" && r.gen === 1 && /^card-[0-9a-f]{8}$/.test(r.id) && SCOPE.test(r.name) && ["visa", "mastercard", "amex", "discover", "other"].includes(r.brand), note);
    assert.deepEqual(keysOf(res.data.sealed), ["ct", "epk", "iv", "tag"], note);
  }
  for (const k of ["operator", "token", "daemon"]) assert.ok(v.requests.some((x: any) => x.req.op === "pay_approve" && x.req.by.kind === k), `pay_approve by ${k}`);
  assert.ok(v.requests.some((x: any) => x.req.op === "card_seal" && x.req.by.kind !== "operator" && x.res.error === "not the operator"), "card_seal by another kind");
  for (const e of ["bad request", "not the operator", "this payment request is gone", "this approval does not match the payment request"]) assert.ok(errors.has(e), `a vector of ${e}`);
  const approved = v.requests.find((x: any) => x.req.op === "pay_approve" && x.res.ok === true);
  assert.ok(v.requests.some((x: any) => x !== approved && x.req.request === approved.req.request && x.res.error === "this payment request is gone"), "a used request id is gone");
  for (const { note, req, res } of v.withoutFeature) {
    assert.ok(["card_seal", "pay_approve"].includes(req.op) && req.by.kind === "operator", note);
    assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "unsupported" }, `${note}: a service without the feature`);
  }
  assert.deepEqual(v.withoutFeature.map((x: any) => x.req.op).sort(), ["card_seal", "pay_approve"]);
  const seen = new Set<string>();
  for (const { note, ev } of v.events) {
    assert.equal(ev.t, "ev", note);
    const f = PAY_EVENTS[ev.ev];
    assert.ok(f, `${note}: an event of the part`);
    seen.add(ev.ev);
    const keys = keysOf(ev).filter((k) => k !== "t" && k !== "ev");
    assert.deepEqual(keys.filter((k) => !f.optional.includes(k)), [...f.want].sort(), note);
    if (ev.ev === "pay") { assert.ok(["start", "end"].includes(ev.state), note); continue; }
    if (ev.ev === "pay_result") {
      assert.ok(/^[0-9a-f]{16}$/.test(ev.id) && SCOPE.test(ev.scope) && typeof ev.alert === "boolean", note);
      assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(ev.at), `${note}: at in UTC`);
      const row = payTexts().find((r) => fitsText(r.text, ev.text));
      assert.ok(row, `${note}: a text of C11's table`);
      assert.equal(ev.state, row!.state, `${note}: the state of its row`);
      assert.equal(ev.alert, ev.state === "unknown" || ev.text.startsWith("Paid, but "), `${note}: alert for each unknown and for Paid, but`);
      assert.ok(!ev.text.startsWith("Not paid: "), note);
      continue;
    }
    assert.ok(Array.isArray(ev.earlier) && ev.earlier.every((x: any) => keysOf(x).join() === "at,state,text" && payTexts().some((r) => r.state === x.state && fitsText(r.text, x.text))), `${note}: earlier holds results of C11's table`);
    assert.ok(/^[0-9a-f]{16}$/.test(ev.id) && SCOPE.test(ev.scope) && SCOPE.test(ev.card) && typeof ev.description === "string" && ev.description.length <= 500, note);
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(ev.expires), `${note}: expires in UTC`);
    assert.ok(keysOf(ev.order).join() === "currency,delivery,lines,total" || keysOf(ev.order).join() === "currency,lines,total", `${note}: the order's keys`);
    assert.ok(strings(ev.order.lines) && ev.order.lines.length <= 50 && ev.order.lines.every((l: string) => l.length <= 200), note);
    assert.ok(/^(0|[1-9][0-9]{0,8})(\.[0-9]{1,2})?$/.test(ev.order.total) && /^[A-Z]{3}$/.test(ev.order.currency), note);
    if (ev.order.delivery !== undefined) assert.ok(isObj(ev.order.delivery) && keysOf(ev.order.delivery).every((k) => k === "name" || k === "email"), note);
    assert.ok(!/"(url|path|cookie|cookies)"/.test(JSON.stringify(ev)), `${note}: no URL, path or cookie`);
  }
  assert.deepEqual([...seen].sort(), Object.keys(PAY_EVENTS).sort(), "every event has a vector");
  assert.ok(v.events.some((x: any) => x.ev.ev === "pay_request" && x.ev.provider_origin !== undefined) && v.events.some((x: any) => x.ev.ev === "pay_request" && x.ev.order.delivery === undefined), "a provider's hosted page, and a page with no delivery");
  assert.ok(v.events.some((x: any) => x.ev.ev === "pay_request" && x.ev.earlier.length > 0), "a pay_request with an earlier result");
  // review-224 B1: a pay_result for each request that had a pay_request, also for an end before the act; alert for Paid, but and for Unknown.
  const results = v.events.filter((x: any) => x.ev.ev === "pay_result").map((x: any) => x.ev);
  for (const r of v.events.filter((x: any) => x.ev.ev === "pay_request")) assert.ok(results.some((x: any) => x.id === r.ev.id && x.origin === r.ev.origin), `a pay_result for ${r.ev.id}`);
  for (const st of ["paid", "unknown", "stopped"]) assert.ok(results.some((x: any) => x.state === st), `a pay_result ${st}`);
  assert.ok(results.some((x: any) => x.state === "paid" && x.alert) && results.some((x: any) => x.state === "paid" && !x.alert), "Paid, but (alert) and Paid (no alert)");
  assert.ok(results.some((x: any) => x.text === "The operator refused this payment."), "a refusal before the act");
  // The page-order hash: the reference gives the vectors' hash; a changed line changes it.
  assert.equal(orderHash(v.orderHash.order), v.orderHash.hash, "the page-order hash");
  assert.equal(orderHash(v.orderHash.otherLine.order), v.orderHash.otherLine.hash, "the hash of the order with another line");
  assert.notEqual(v.orderHash.hash, v.orderHash.otherLine.hash);
  assert.ok(v.events.some((x: any) => x.ev.ev === "pay_request" && orderHash(x.ev.order) === v.orderHash.hash), "the hash is of an event's order");
  assert.ok(/[^\x00-\x7f]/.test(canon(v.orderHash.order)), "the order holds a character outside ASCII, with no ASCII escape");
  // The pay_done codes (the re-check's follow-up): each code of the rule, unique, with a state and a row of C11's table.
  const C11TXT = read("docs/contracts/C11.md");
  const c11cells = C11TXT.split("\n").filter((l) => l.startsWith("| ") && l.endsWith(" |")).map((l) => l.split(" | ")[0].slice(2));
  assert.ok(Array.isArray(v.payDoneCodes) && v.payDoneCodes.length >= 20, "payDoneCodes holds the list");
  assert.equal(new Set(v.payDoneCodes.map((c: any) => c.code)).size, v.payDoneCodes.length, "each code once");
  for (const c of v.payDoneCodes) {
    assert.match(c.code, /^[a-z0-9_]{1,40}$/, `the code ${c.code}`);
    assert.ok(["paid", "declined", "unknown", "stopped"].includes(c.state), `${c.code}: a state`);
    assert.ok(c11cells.includes(c.row), `${c.code}: a cause of C11's table: ${c.row}`);
    assert.ok(c.value === null || typeof c.value === "string", `${c.code}: a value or null`);
  }
  for (const c of ["paid", "declined", "refused", "expired", "mismatch", "locked", "late_start", "no_answer", "travel_ended", "too_soon", "cancelled"]) assert.ok(v.payDoneCodes.some((x: any) => x.code === c), `the code ${c}, named by C12`);
  assert.ok(v.payDoneCodes.find((x: any) => x.code === "late_start").row.startsWith("The 90 s of a travelled call ran out"), "the bound's row");
  // No card number of any kind in the vectors of the part: no run of 12 or more digits, also in groups.
  assert.ok(!/\d(?:[ -]?\d){11,}/.test(JSON.stringify(v)), "no card number");
});

test("board ab-sta.5: the vectors' cardPay.opBinding follow the part: a request of each op whose real seal was made for the other op, refused with the sealed value cannot be opened; no value of a card", () => {
  const o = control.cardPay.opBinding;
  assert.ok(isObj(o) && Array.isArray(o.cases) && typeof o.note === "string");
  assert.deepEqual(o.cases.map((c: any) => [c.req.op, c.madeFor.fields.op]).sort(), [["card_seal", "sign_in_seal"], ["sign_in_seal", "card_seal"]]);
  for (const c of o.cases) {
    assert.ok(byFits(c.req.by) && c.req.by.kind === "operator", c.note);
    assert.ok(PANE_SEAL(c.req.sealed), `${c.note}: a pane's seal`);
    assert.equal(c.madeFor.purpose, "browser-sign-in");
    assert.equal(c.madeFor.fields.rid, c.req.sealed.rid);
    assert.equal(c.madeFor.fields.at, c.req.sealed.at);
    assert.deepEqual(keysOf(c.madeFor.fields), c.madeFor.fields.op === "card_seal" ? ["at", "op", "rid"] : ["at", "id", "name", "offer", "op", "origin", "path", "rid", "send_to"], `${c.note}: the binding's fields of its op`);
    assert.deepEqual(c.res, { t: "res", id: c.req.id, ok: false, error: "the sealed value cannot be opened" });
    if (c.payload !== undefined) assert.deepEqual(keysOf(c.payload), ["csc", "expiry", "holder", "name", "number", "postal"], "the card form's keys");
  }
  assert.ok(!/\d(?:[ -]?\d){11,}/.test(JSON.stringify(o)), "no card number");
  for (const canary of control.signInScan.canaries as string[]) assert.ok(!JSON.stringify(o).includes(canary), "the canaries only sealed");
});

// Board ab-sta.7 (the secure card checkout, Task 5b): the feature card_pay comes only with the service's option
// `--card-pay` (off by default; agentwatch does not pass it). C12 says each text of CARD_ACT_C12 exactly, and each old
// text is gone; the values are the code's.
const CARD_ACT_C12: { why: string; old: string; text: string }[] = [
  { why: "the card payments, item 1: the service has it only with --card-pay", old: "This part fixes the contract: the service builds it later (the plan's Task 4), and the daemon lead builds agentwatch's part.", text: "This part fixes the contract: the service has it only with the option `--card-pay` of agent-browser's command (C11, the card payment; board ab-sta.7), and the daemon lead builds agentwatch's part." },
  { why: "the card payments, item 2: only a hello of a service started with --card-pay has the feature", old: "No hello has the feature `card_pay` yet, also not the fake's.", text: "Only the hello of a Linux service that agent-browser's command starts with `--card-pay` (off by default) has the feature `card_pay`; the hello of a Mac that it starts with `--card-pay` has `travel_pay` and never `card_pay` (below); agentwatch does not start the service so yet, and the fake's hello never has it." },
];
test("board ab-sta.7: C12 says that only a service started with --card-pay has the feature card_pay, exactly (CARD_ACT_C12); each old text is gone; the fake never has it; the values are the code's", async () => {
  for (const e of CARD_ACT_C12) {
    assert.ok(says(C12, e.text), `${e.why}: ${e.text.slice(0, 120)}`);
    assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  const { serviceFeatures } = await import("../src/service/main.ts");
  const { FAKE_FEATURES } = await import("../src/service/fake.ts");
  assert.ok(!serviceFeatures("linux").includes("card_pay") && serviceFeatures("linux", true).includes("card_pay"));
  assert.ok(!(FAKE_FEATURES as readonly string[]).includes("card_pay"), "the fake's hello never has it");
});

// Board ab-sta.14 (the card payment's hosted payment page stops, C11): no pay_request names a provider's origin any more.
// C12 says it in the field's own words; the field stays in the table and in the vectors (its form for the daemon).
const CARD_HOSTED_C12: { why: string; old: string; text: string }[] = [
  { why: "the card payments, item 20: the service never sends provider_origin", old: "`provider_origin` (only when the page pays through a provider's hosted page)", text: "`provider_origin` (only when the page pays through a provider's hosted page; C11 now stops such a page, so the service never sends it)" },
];
test("board ab-sta.14: C12 says that the service never sends provider_origin, exactly (CARD_HOSTED_C12); the old text is gone; the values are the code's", () => {
  for (const e of CARD_HOSTED_C12) {
    assert.ok(says(C12, e.text), `${e.why}: ${e.text.slice(0, 120)}`);
    assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  assert.ok(!/provider_origin/.test(readOr("src/service/pay/request.ts").replace(/\/\/.*$/gm, "")), "the service's pay_request has no provider_origin");
});


// ---- Board goal ab-4wh, Task 1 (ab-4wh.1): the blanket profile (docs/superpowers/specs/2026-11-25-blanket-profile-design.md) ----
// Today's cut for Linux (aw-lead's proposal, agreed with ab-lead on 2026-11-25). C12's new part "The blanket profile"
// holds exactly the items of BLANKET_C12, in order, after the start and the stop by use and before the event stream.
// Its names are the code's (the host name, the manifest's folder, the wrapper, the link socket, the shared profile, the
// list copy), and its refusals point to C11's texts. The build of board ab-4wh.3 adds the feature, the status keys and
// the vectors with its code.
const BLANKET_C12_HEADING = "The blanket profile (board ab-4wh; the blanket profile design).";
const BLANKET_C12: { file: "C12 part"; why: string; text: string }[] = [
  { file: "C12 part", why: "the blanket profile, item 1 (the heading and its paragraph)", text: "**The blanket profile (board ab-4wh; the blanket profile design).** The design is `docs/superpowers/specs/2026-11-25-blanket-profile-design.md`, today's cut for Linux (aw-lead's proposal, agreed with ab-lead on 2026-11-25). The operator gives one session a blanket approval: it may open any public host, but only in the blanket Chrome, a second agent Chrome on a new folder, with its own receiver and native link. The other sessions keep their lists and the shared profile (`<state>/profile`). C11 (the blanket profile) states the routing and the limits, and C4 (the blanket profile) the receiver's `\"*\"`. Board ab-4wh.3 builds this part of the service on Linux, and board ab-4wh.16 on the Mac (the blanket profile on the Mac, below)." },
  { file: "C12 part", why: "the blanket profile, item 2 (The feature)", text: "The feature. The service's hello has the feature name `blanket_scope` when it has this part. agentwatch sends `blanket` only to a service whose hello lists it. A service without it ignores the field, as a field that it does not know. On the Mac the hello also has the feature `blanket_setup` (the blanket profile on the Mac, below)." },
  { file: "C12 part", why: "the blanket profile, item 3 (The field)", text: "The field. An item of `sessions` can carry one more field, `blanket`: `true` gives that one scope a blanket approval, and `false` or no field gives none (a normal scope). A `blanket` that is not a boolean gets `bad request` (the field rules). The daemon sets it only from the operator's switch on the Browser pane's `/browser/<session>`, behind the password login; an agent and the API token never set it." },
  { file: "C12 part", why: "the blanket profile, item 4 (Local scopes only)", text: "Local scopes only. The service ignores `blanket` in a `remote` item: the remote scope runs as today with its own list, and `operator_text` gets the sentence \"The session <scope> of another box has a blanket approval, which works only for a session of this box; it runs with its own list.\"" },
  { file: "C12 part", why: "the blanket profile, item 5 (One blanket scope per box)", text: "One blanket scope per box. The blanket scope of the last `set_sessions` that the service took keeps the blanket Chrome. Each other item with `\"blanket\": true` runs as a normal scope with its repo's list in the shared profile, and `operator_text` gets the sentence \"The session <scope> has a blanket approval, but the session <holder> has the box's one blanket Chrome; <scope> runs with its repo's list.\" When no item had it, the first item with `\"blanket\": true` in the order of `sessions` gets it." },
  { file: "C12 part", why: "the blanket profile, item 6 (The blanket scope)", text: "The blanket scope. The service leaves the blanket scope out of the main link's `set_scopes`, so the sweep closes its tabs in the shared profile (C4). On the blanket link it sends a `set_scopes` that gives the scope `\"*\"` (C4, the blanket profile) and names no other scope, with an empty `lists`, `default` `null`, `operator` `null` and `exclude`: the box's own names (its host name and its full name, normalized as C5 writes an entry), which the scope may not open (C4, the blanket profile; on the Linux server the full name resolves to a loopback address through `/etc/hosts`). The service writes no list copy for the blanket scope: agentwatch's CLI writes `{\"allow\":[\"*\"]}` into the scope's list copy, `<state>/session-lists/<scope>/allowlist.json`, as it writes every list copy on its path, and passes `--allowlist` as today (C11, the client). At each `set_sessions` and each list change the service skips the blanket scope (the list copy, above), so it never overwrites the CLI's `\"*\"`; it still removes the scope's folder at the scope's end. The scope's endpoint and its MCP go to the blanket Chrome (C11)." },
  { file: "C12 part", why: "the blanket profile, item 7 (The blanket folder)", text: "The blanket folder. `<state>/blanket/` holds the blanket Chrome's user-data-dir, `<state>/blanket/profile`, and its `HOME`, `<state>/blanket/home`, with its downloads. At the blanket scope's first start (the first since the scope became the blanket scope, or since the service's start) the service deletes the folder when it is there, and makes it new and empty (mode 0700); on the Mac it then copies the blanket template's two preference files into it (the blanket profile on the Mac, below). A start after a stop by use reuses it: the session lives, so its cookies stay for the session's life. The service deletes the folder at the scope's end (below), at the daemon's `stop`, at `enabled: false` and at the service's start, so a crash leaves nothing for the next run." },
  { file: "C12 part", why: "the blanket profile, item 8 (The second link)", text: "The second link. The blanket link's socket is `link-blanket.sock` in the folder of `link.sock`, with mode 0600. Before each start the service writes the host manifest of `sh.agentwatch.browser` into `<state>/blanket/profile/NativeMessagingHosts/`; it names the wrapper `agent-browser-host-blanket` in the state folder, which gives the shim that socket and the blanket profile. The blanket link admits only a shim whose parent is the blanket Chrome, by pid and start time, on the blanket profile, and the main link admits only the main Chrome's shim. So the service knows the profile of a link from its socket and from the shim's parent, not from the receiver. It sends `\"*\"` only on the blanket link, and it sends no `import` and no request of the sign-in act, of the pay act or of PageFetch's fetch window there." },
  // Board ab-4wh.6 adds the address proxy's sentences after "with the external extensions file, so with no hand step,".
  { file: "C12 part", why: "the blanket profile, item 9 (The start at a use)", text: "The start at a use. A use of the blanket scope (the start and the stop by use, above) starts the blanket Chrome, not the main Chrome; the operator's switch alone starts nothing. The service makes the folder new at the scope's first start (the blanket folder, above), starts the blanket Chrome (on Linux from the same Google Chrome copy on the unit's Xvfb, which the unit keeps up while either Chrome runs or its start runs, with the external extensions file, so with no hand step; on the Mac as the blanket profile on the Mac says, below), with its address proxy (C11, the blanket profile): the proxy starts right before the blanket Chrome, and it stops after the Chrome's stop, its end or a failed start, or at most 2 s after the Chrome exits by itself. A start whose config's `chrome_args` hold `--no-proxy-server`, `--proxy-server`, `--proxy-pac-url`, `--proxy-auto-detect`, `--proxy-bypass-list`, `--webrtc-ip-handling-policy`, `--load-extension` or `--disable-extensions-except` (Chromium loads an unpacked extension from the last two, and an extension's `proxy` permission wins over the command line; Google Chrome ignores both, and the blanket Chrome's receiver comes from the external extensions file, on the Mac from the blanket template's load) fails with the reason `the config's chrome_args hold --<switch>, which would take the blanket Chrome past its address proxy`; it reads each element's switch name as the refused switches of `chrome_args` are read (white space trimmed, every leading `-` and `/` gone, the name ending at the first `=`, any case), so `-Proxy-Server=...` and `/proxy-server` fail too. The main Chrome takes them as today. So with `chrome_bin` set to Chromium and the receiver through `--load-extension` in `chrome_args` (the way back, `config` above), every blanket start fails with this reason (fail closed). The service waits up to 30 s for the receiver's hello on the blanket link, and sends the `set_scopes`. A hello with no feature `blanket` (C4) fails the start. A start waits for an end of the blanket Chrome that runs. A start that fails gives the start at a use's 503 (above) and the `blanket_state` `failed`. On Linux (board ab-4wh.8) a use of the blanket scope starts the unit's Xvfb alone when it does not run, and then the blanket Chrome on it. The main agent Chrome does not start: `state` and `chrome_pid` tell only the main Chrome (for example `off` and `null`). A later use of another scope starts the main Chrome on the same Xvfb. No route goes between the two Chromes. On the Mac a use of the blanket scope starts only the blanket Chrome." },
  { file: "C12 part", why: "the blanket profile, item 10 (The stop)", text: "The stop. The blanket Chrome stops by use after the same grace time (`idle_stop_minutes`), and the folder stays: the next use starts the blanket Chrome again on it, with the session's cookies. The daemon's `stop` and `enabled: false` stop the blanket Chrome and delete the folder; `start` starts the main Chrome only. On Linux the unit's Xvfb runs while either Chrome runs or its start runs (board ab-4wh.8). The stop by use of one Chrome keeps the other Chrome and Xvfb, also while the other Chrome's start runs. The main Chrome's stop by use decides this when it begins: a start of the blanket Chrome that comes during that stop waits for its end, and then starts Xvfb again (board ab-4wh.25). Each Chrome's stop by use counts only the use of its own scopes (the use: the start and the stop by use, above): the blanket scope's open connections, its client messages and its MCP tool calls keep no main Chrome from its stop by use, and another scope's use keeps no blanket Chrome from its stop by use (board ab-4wh.24). Xvfb stops at the later of the two stops; while the main Chrome does not run, it also stops at the service's next check (each second) after the blanket Chrome exits by itself or its start fails. The daemon's `stop`, `enabled: false`, a fail-closed stop of the main Chrome and its move to a new Google Chrome copy stop both Chromes and Xvfb. At the service's own stop the blanket Chrome ends, and Xvfb stops with it when the main Chrome does not run. No supervisor starts a blanket Chrome again after a crash: the next use starts it again." },
  { file: "C12 part", why: "the blanket profile, item 11 (The end)", text: "The end. The blanket scope ends at `session_ended` of its scope, and at a `set_sessions` that leaves the scope out or names it with no `\"blanket\": true`. After the answer, the service closes the scope's connections and MCP sessions of the blanket Chrome, stops that Chrome, and deletes the folder. A scope whose switch goes off then runs with its repo's list in the shared profile. A scope whose switch goes on during its session loses its tabs in the shared profile and its open connections, and its next use goes to the blanket Chrome." },
  { file: "C12 part", why: "the blanket profile, item 12 (The service's start)", text: "The service's start. The service stops each Chrome on the blanket profile that runs (it adopts none), and it deletes the folder. On the Mac it also stops a Chrome on the blanket template's profile (the set-up Chrome; it adopts none), and the template stays." },
  { file: "C12 part", why: "the blanket profile, item 13 (The status)", text: "The status. With the feature `blanket_scope`, each item of `status`'s `sessions` has one more key, `blanket`: `true` for the blanket scope, else `false`. The blanket scope's item also has `blanket_state`: `starting`, `ready`, `stopped` (no blanket Chrome runs) or `failed` (the last start failed), and its `list` is `null`. While `blanket_state` is `failed`, `operator_text` gets the sentence \"The blanket Chrome of the session <scope> could not start: <reason>.\" The agent's text gets no sentence. A service whose hello has no feature `blanket_scope` gives neither key. The fields of `sessions` (the data of the reads, above) get the two keys with the build of board ab-4wh.3." },
  { file: "C12 part", why: "the blanket profile, item 14 (No event)", text: "No event. The blanket Chrome sends no `ready`, `stopped` or `chrome` event: the events of the table below stay the main Chrome's. The daemon reads the blanket Chrome's state from `status`." },
  { file: "C12 part", why: "the blanket profile, item 15 (The import and the send)", text: "The import and the send. `import` names no scope: the service sends it only on the main link, so the operator's send and the sign-in act's move reach only the shared profile. The blanket scope has no stored sign-in, no card pay and no PageFetch either: C11 (the blanket profile) gives each refusal its own text." },
  { file: "C12 part", why: "the blanket profile on the Mac (board ab-4wh.16)", text: "The blanket profile on the Mac (board ab-4wh.16; the design's section 13 and its companion note `docs/superpowers/specs/2026-11-26-blanket-profile-mac-design.md`). Google Chrome on the Mac loads the receiver only through a person's Load unpacked: it ignores `--load-extension`, it deletes a load of CDP's `Extensions.loadUnpacked` at its next start, and it turns off a packed CRX from outside the Chrome Web Store. So the operator loads the receiver once into the blanket template, a profile at `<state>/blanket-template/profile`, and each blanket folder starts with a copy of two of its files. The pinned agent package, unpacked, is in `<state>/agent-package-blanket/`: the service writes it as it writes `agent-package/` (the Mac, below), before each set-up and each blanket start, while no blanket Chrome and no set-up Chrome runs. The op `blanket_setup` has no field and is an operator act: only a service whose hello has the feature `blanket_setup` has it, so it is apart from the requests' table, as the card payments' ops are. The service applies it only with `kind: operator`, and any other kind gets `not the operator`; a service whose hello has no such feature answers it `unsupported`. The daemon sends it only from the operator's button `Set up blanket profile` on the Browser pane, behind the password login, and only to a service whose hello lists `blanket_setup`. The answer comes at once (`data`: `{}`), and the set-up runs after it: the service stops a blanket Chrome that runs (its folder stays), writes the package folder, makes the template folder new (mode 0700) with the blanket folder's keys and no extension key, and starts the set-up Chrome with `open -n -a <app>` (no `-g`) on the template's profile, with the agent Chrome's flags on the Mac and the flags of an address proxy that answers each `CONNECT` with `02`, with no lookup, before the config's `chrome_args`. As at a blanket start, a config whose `chrome_args` hold a switch that the blanket start refuses (the start at a use, above) fails the set-up, before the start and at the late read, and a set-up Chrome whose arguments do not hold the closed proxy's four flags exactly, or hold another such switch, stops, and the set-up fails. So no request of a page of the set-up Chrome passes the proxy; the traffic that bypasses the blanket Chrome's proxy or reaches the box's resolver without it (C11, the blanket profile: \"The limits, stated plainly\") does so for the set-up Chrome too. While it runs, a second `blanket_setup` changes nothing, and a blanket start fails. Every 5 s the service reads the template's receiver entry and developer mode, from `Default/Secure Preferences` when that file holds them, else from `Default/Preferences`. When the entry has a `path` whose real path is that of `agent-package-blanket/`, `location` 4 and no disable reason, `extensions.ui.developer_mode` is `true`, and neither file holds an entry of another extension but Chrome's own (a `location` of 5 or 10), the service stops the set-up Chrome and reads the files again: the template is ready. An entry of another extension with another `location`, or with none, refuses the template (the service cannot change Secure Preferences: its MACs). An unpacked entry (`location` 4) gives its folder as an absolute path, and the copy keeps that path, so each blanket Chrome would load that extension. A packed entry's files are in the template's `Default/Extensions/`, which the copy does not take: the rule refuses such an entry, and an entry with no `location`, as a precaution. A read that fails (Chrome writes the file at that moment) ends nothing: the service reads again 5 s later. With no such entry in 10 minutes, or with a set-up Chrome that closes first, the service stops the set-up Chrome and reads the files once more: when they hold the load, the template is ready, else the set-up has failed. At the blanket scope's first start the service reads the template's files again, as the set-up reads them, and copies no template that fails that read (one that holds another extension makes `blanket_template` `failed` with that reason). It copies the template's `Default/Preferences` and `Default/Secure Preferences` into `<state>/blanket/profile/Default/` (no link followed, each a JSON object of at most 8 MiB, Secure Preferences byte for byte), writes the keys of the blanket folder (the downloads folder, no password saving, no leak check, no autofill) into the copy's `Preferences`, and writes no extension key. It starts the blanket Chrome with `open -n -g -a <app> --args`, the agent Chrome's flags on the Mac (the Mac, below), `--user-data-dir=<state>/blanket/profile` and the address proxy's flags before the config's `chrome_args`, with the give-back guard of a start and a give-back watcher while it runs. It finds the blanket Chrome's main process as it finds the agent Chrome's, within 15 s, and checks that its arguments hold each flag of the address proxy of this start exactly, with no other value of those switches; else it stops that process. It holds the process by pid and start time. With no hello on the blanket link in 30 s, it stops the blanket Chrome and then reads the copy's receiver entry (as the off read of the agent Chrome on the Mac, below): when Chrome turned the receiver off, or the copy holds no entry, it deletes the template folder, also when the copy holds an entry of another extension. The operator's Chrome (the Mac, below) is never a Chrome on a profile inside the state folder. The blanket Chrome stops for a newer version of the operator's Chrome as the agent Chrome starts again for it, at a moment with no use of its scope, and its folder stays: the next use starts the new version. The reasons of a failed start on the Mac include `the blanket profile is not set up on this Mac; the Browser pane gives the steps`, `the blanket profile's set-up runs`, `the blanket Chrome did not come up on its profile within 15 s after open`, `the blanket Chrome did not get its address proxy's flags`, `the blanket template holds an extension that is not the agent extension; the Browser pane gives the steps to set it up again` and `Chrome turned the agent extension off in the blanket profile; the Browser pane gives the steps to set it up again`. With the feature `blanket_setup`, `status` has the key `blanket_template`: `none` (no template whose files hold the load), `setting_up`, `ready` or `failed` (the last set-up failed). `operator_text` gets, while `blanket_template` is `none` and a local item of `set_sessions` has `\"blanket\": true`: \"The blanket profile is not set up on this Mac. Click Set up blanket profile in the Browser pane; in the Chrome window that opens on this Mac's screen, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path). Load no other extension there. The service closes that window when the extension is loaded.\", where `<folder>` is the absolute path of `<state>/agent-package-blanket`; after an off read that sentence starts with \"Chrome turned the agent extension off in the blanket profile (a Chrome update can do this).\" While `setting_up`: \"The set-up Chrome of the blanket profile is open on this Mac's screen: in it, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path). Load no other extension there. It closes when the extension is loaded, or after 10 minutes.\" While `failed`: \"The set-up of the blanket profile did not finish: <reason>. Click Set up blanket profile in the Browser pane to try again.\", where `<reason>` is `the extension was not loaded in 10 minutes`, `the set-up Chrome closed before the extension was loaded`, `the extension was not loaded from the folder agent-package-blanket`, `Developer mode is off`, `Chrome turned the extension off (disable reason <n>)` (`disable reasons <n>, <n>` for more than one), `the template's preference files cannot be read`, `the template holds an extension that is not the agent extension; set it up again and load only the folder agent-package-blanket`, `the set-up Chrome did not get its closed proxy's flags`, `the folder agent-package-blanket could not be written (<code>)` or `the set-up Chrome could not start (<why>)`, where `<why>` can also be the refusal of a switch in the config's `chrome_args`. The agent's text gets no sentence. The template stays at the daemon's `stop` and at `enabled: false`: it holds no site data. `agent-browser service stop --all` stops a set-up Chrome too, and on the Mac a state folder with `agent-package-blanket/` and no unit record is a state folder of the service." },
  { file: "C12 part", why: "the blanket profile, item 16 (The daemon's part (aw-lead's work, not in this repository))", text: "The daemon's part (aw-lead's work, not in this repository): the operator's switch on `/browser/<session>` behind the password login; the field in `set_sessions`; at most one session with the switch on for each box; local sessions only; the end at the session's end; the keys of `status` in the Browser pane and in `agentwatch health`; the CLI and the skill text; on a Mac (board ab-4wh.16), the button `Set up blanket profile` on `/browser`, which sends `blanket_setup`, a card of the box with `blanket_template` and its sentences, and a note beside a session's blanket switch while the template is not `ready`." },
  { file: "C12 part", why: "the blanket profile, item 17 (The vectors)", text: "The vectors. Board ab-4wh.3 adds the lines of this part to `test/vectors/control.json`." },
];
/** The repo profiles: the blanket part's paragraph ends with its pointer to the new part. */
BLANKET_C12[0].text += " With repo profiles (the repo profiles, below) each session uses its repo's profile, no session has a blanket scope, and this part serves the shared profile only.";

test("board goal ab-4wh: C12's part on the blanket profile holds exactly the items of BLANKET_C12, in order, after the start and the stop by use, before the event stream", () => {
  const p = part(C12, BLANKET_C12_HEADING);
  assert.ok(p, "the part");
  for (const e of BLANKET_C12) assert.ok(says(p, profilesNow(e.text)), `C12, ${e.why}: ${e.text.slice(0, 120)}`);
  assert.equal(clean(p), BLANKET_C12.map((e) => profilesNow(e.text)).join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${BLANKET_C12_HEADING}`);
  assert.ok(at > C12.indexOf(`**${USE_HEADING}**`) && C12.indexOf("\n**", at + 2) === C12.indexOf(`\n**${REPO_HEADING}`), "after the start and the stop by use, right before the repo profiles");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/(?<![\w>])\/home\/|\/Users\//.test(p), "no box path");
  // The part changes no root format and no existing field: the requests' table and the event table stay as they are.
  assert.ok(!table(C12, "| Event | Fields |").has("blanket"), "the event table stays the main Chrome's");
  // Board ab-4wh.16: the Mac's part is in; "the Mac comes later" is gone.
  assert.ok(!says(p, "The Mac comes later") && says(p, "Board ab-4wh.3 builds this part of the service on Linux, and board ab-4wh.16 on the Mac (the blanket profile on the Mac, below)."));
});

// Board ab-4wh.8 (aw-lead's OK of the two texts, 2026-11-27): the start of Xvfb alone replaces the fix-forward sentence
// of board ab-4wh.3 ("On Linux today (board ab-4wh.3) a use of the blanket scope also starts the main agent Chrome,
// ...").
const BLANKET_OLD_MAIN_START = "On Linux today (board ab-4wh.3) a use of the blanket scope also starts the main agent Chrome, for the unit's Xvfb, and no route goes between the two Chromes; the start of Xvfb alone comes later.";
const BLANKET_XVFB_START = "On Linux (board ab-4wh.8) a use of the blanket scope starts the unit's Xvfb alone when it does not run, and then the blanket Chrome on it. The main agent Chrome does not start: `state` and `chrome_pid` tell only the main Chrome (for example `off` and `null`). A later use of another scope starts the main Chrome on the same Xvfb. No route goes between the two Chromes.";
/** Board ab-4wh.24 (aw-lead's OK, 2026-11-27): each Chrome's stop by use counts only the use of its own scopes. */
const BLANKET_STOP_OWN_USE = "Each Chrome's stop by use counts only the use of its own scopes (the use: the start and the stop by use, above): the blanket scope's open connections, its client messages and its MCP tool calls keep no main Chrome from its stop by use, and another scope's use keeps no blanket Chrome from its stop by use (board ab-4wh.24).";
/** Board ab-4wh.8: the rule of the unit's Xvfb while either Chrome runs, in the item of the stop (with ab-4wh.24's and ab-4wh.25's words). */
const BLANKET_XVFB_STOP = "On Linux the unit's Xvfb runs while either Chrome runs or its start runs (board ab-4wh.8). The stop by use of one Chrome keeps the other Chrome and Xvfb, also while the other Chrome's start runs. The main Chrome's stop by use decides this when it begins: a start of the blanket Chrome that comes during that stop waits for its end, and then starts Xvfb again (board ab-4wh.25). " + BLANKET_STOP_OWN_USE + " Xvfb stops at the later of the two stops; while the main Chrome does not run, it also stops at the service's next check (each second) after the blanket Chrome exits by itself or its start fails. The daemon's `stop`, `enabled: false`, a fail-closed stop of the main Chrome and its move to a new Google Chrome copy stop both Chromes and Xvfb. At the service's own stop the blanket Chrome ends, and Xvfb stops with it when the main Chrome does not run.";
/** Board ab-4wh.16: the Mac has no Xvfb, so a use of the blanket scope there starts only the blanket Chrome. */
const BLANKET_MAC_START = "On the Mac a use of the blanket scope starts only the blanket Chrome.";

test("board ab-4wh.8: C12 says that a use of the blanket scope starts the unit's Xvfb alone, not the main agent Chrome, and that Xvfb runs while either Chrome runs; the old sentence of ab-4wh.3 is gone; the service does so", () => {
  const p = part(C12, BLANKET_C12_HEADING);
  assert.ok(says(p, BLANKET_XVFB_START) && says(p, BLANKET_XVFB_STOP), "C12's two texts");
  assert.ok(!says(C12, BLANKET_OLD_MAIN_START) && !says(C12, "the start of Xvfb alone comes later"), "the old sentence is gone");
  // The review's M3 (aw-lead's OK): the stop by use of the part on the start and the stop by use names the kept Xvfb.
  assert.ok(says(part(C12, USE_HEADING), `The stop by use. When Chrome runs and no agent used the browser for the grace time, ${changedNow(XVFB_STOP_BY_USE.text)}`), "the stop by use keeps Xvfb for the blanket Chrome");
  assert.ok(!says(C12, XVFB_STOP_BY_USE.old), "the old words of the stop by use are gone");
  const item = BLANKET_C12.find((e) => e.why.includes("(The start at a use)"))!;
  assert.ok(item.text.endsWith(`${BLANKET_XVFB_START} ${BLANKET_MAC_START}`), "it ends the item of the start at a use, with the Mac's sentence (board ab-4wh.16)");
  const stop = BLANKET_C12.find((e) => e.why.includes("(The stop)"))!;
  assert.ok(stop.text.includes(`\`start\` starts the main Chrome only. ${BLANKET_XVFB_STOP} No supervisor starts`), "the rule of Xvfb in the item of the stop");
  // The code: the blanket scope's use runs the unit's start of Xvfb for the blanket Chrome (never the main Chrome's start
  // at a use) before the blanket Chrome on Linux; on the Mac nothing (board ab-4wh.16).
  const svc = read("src/service/service.ts");
  assert.ok(svc.includes("const unitForBlanket = darwin ? () => Promise.resolve(null) : () => part!.wakeForBlanket();"), "the unit's start for a blanket use");
  assert.ok(svc.includes("blanketPart!.wake(scope, unitForBlanket)"), "the blanket wake takes it");
  assert.ok(svc.includes('if (why === "stop" || why === "off" || (!darwin && why !== "idle")) blanketPart?.stopFor(why);'), "the main Chrome's stop by use leaves the blanket Chrome");
  const blanketPart = read("src/service/blanket/part.ts");
  assert.ok(blanketPart.indexOf("const why = await unit()") < blanketPart.indexOf("await chrome.start(scope)"), "the unit first, then the blanket Chrome");
  const unitPart = read("src/service/unit/part.ts");
  assert.ok(unitPart.includes("try { return await this.unit.stop({ keepXvfb: why === \"idle\", why, last, cut: () => this.closed || this.urgentStops !== urgent, ...(begins ? { begins } : {}), ...(before ? { before } : {}) }); }"), "only the stop by use keeps Xvfb");
});

test("board ab-4wh.24: C12 says that each Chrome's stop by use counts only the use of its own scopes; the service's main use signal reads the main model's traffic and the main Chrome's MCP tool calls, and the blanket Chrome's reads the blanket model's agents' traffic and the blanket scope's MCP tool calls (board ab-4wh.28)", () => {
  const p = part(C12, BLANKET_C12_HEADING);
  assert.ok(says(p, `starts Xvfb again (board ab-4wh.25). ${BLANKET_STOP_OWN_USE} Xvfb stops at the later of the two stops;`), "the sentence in the item of the stop");
  // The code's tests: test/blanket-scope.test.ts, test/service-mcp-blanket.test.ts and test/service-blanket-door.test.ts.
  const endpoint = read("src/relay/endpoint.ts");
  assert.ok(endpoint.includes("const count = agent ? countOf(model) : null;") && endpoint.includes("if (count) count.agents++;") && endpoint.includes("if (!count) { void model.onMessage(conn, msg).finally(touch); return; }"), "each model's traffic: its agents only");
  assert.ok(endpoint.includes("const traffic = (): RelayTraffic => trafficOf(model);") && endpoint.includes("const blanketTraffic = (): RelayTraffic => trafficOf(blanketModel);"), "the relay's main and blanket traffic");
  const transport = read("src/service/mcp/transport.ts");
  assert.ok(transport.includes("using = this.chromeUse(scope);") && transport.includes("if (this.o.blanket?.(scope)) return this.use.blanket;") && transport.includes("if (key === null) return this.use.main;"), "the transport's counts of each Chrome");
  const svc = read("src/service/service.ts");
  assert.ok(svc.includes("const t = agent?.traffic();") && svc.includes('if (mcp && mcp.activity().calls > 0) n.push("mcp");') && svc.includes("relay.blanketTraffic(), m = mcp?.activity(\"blanket\");"), "the two signals");
  assert.ok(svc.includes("inUse: (!!u && (u.agents > 0 || u.busy > 0)) || (m?.calls ?? 0) > 0, quietFor: Math.min(u?.quietFor ?? Infinity, m?.quietFor ?? Infinity)"), "the blanket signal counts the blanket scope's tool calls");
});

test("board ab-4wh.25: C12 says each of its three texts of the unit's Xvfb while the blanket Chrome's start runs, exactly, and no old text; the service does so: the unit's stop decides under its lock as it begins and logs that one choice, and the blanket Chrome's start counts as a use of Xvfb; the hold-off's 503 is no contract text", async () => {
  for (const e of XVFB_START_RUNS) {
    assert.ok(says(C12, e.text), `C12, ${e.why}`);
    assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  const unit = read("src/service/unit/unit.ts");
  const stop = unit.slice(unit.indexOf("async stop(o: { keepXvfb?: boolean; begins?: (xvfbStays: boolean) => void; before?: () => Promise<void>; why?: string } & StopWrites = {}): Promise<boolean> {"));
  assert.ok(stop.indexOf("const keep = o.keepXvfb === true && this.aliveChild(this.xvfb) && this.xvfbUsed();") < stop.indexOf("try { o.begins?.(keep); } catch {}") && stop.indexOf("try { o.begins?.(keep); } catch {}") < stop.indexOf("await this.stopChild(chrome"), "the choice first, under the lock");
  assert.ok(stop.includes("if (keep && this.aliveChild(this.xvfb)) {") && !unit.includes("stays: the blanket Chrome runs on it"), "the stop acts on that choice, with no second line");
  assert.ok(read("src/service/blanket/part.ts").includes("usesXvfb(): boolean { return this.starting !== null || this.o.chrome.running(); }"), "its start runs: a use of Xvfb");
  const p = await import("../src/service/unit/part.ts");
  assert.ok(!says(C12, p.FAIL_HOLD_TEXT) && !says(C11, p.FAIL_HOLD_TEXT) && !says(C12, "the agent browser's Xvfb does not run") && !says(C11, "the agent browser's Xvfb does not run"), "neither contract quotes the hold-off's 503");
});

// The vectors' blanket lines (board ab-4wh.7; C12's item 17, "The vectors."): the feature, the field rules, the holder of
// the box's one blanket Chrome by C12's rule (replayed here from the lines), the status keys and the operator's sentences.
test("board ab-4wh.7: the vectors' blanket lines follow C12's part: the feature, the field, one blanket scope per box, the remote item, the end, the status keys and the sentences", () => {
  const p = part(C12, BLANKET_C12_HEADING);
  const v = control.blanket;
  assert.ok(isObj(v), "control.json has blanket");
  assert.equal(v.feature, "blanket_scope");
  assert.ok(says(p, "The service's hello has the feature name `blanket_scope` when it has this part."));
  for (const h of control.hellos) assert.ok(!h.line.features.includes(v.feature), `${h.note}: no hello of the vectors has ${v.feature} (the fake has no such part)`);
  // C12's sentences, with the names in place of <scope> and <holder>.
  const SECOND = "The session <scope> has a blanket approval, but the session <holder> has the box's one blanket Chrome; <scope> runs with its repo's list.";
  const REMOTE = "The session <scope> of another box has a blanket approval, which works only for a session of this box; it runs with its own list.";
  for (const t of [SECOND, REMOTE]) assert.ok(says(p, `"${t}"`), `C12's sentence: ${t}`);
  const STATES = ["starting", "ready", "stopped", "failed"];
  for (const st of STATES) assert.ok(says(p, `\`${st}\``), `C12's blanket_state ${st}`);
  // The field rules: absent or a boolean; any other value is a bad request.
  const fieldOk = (req: any) => (req.sessions ?? []).every((x: any) => !Object.hasOwn(x, "blanket") || typeof x.blanket === "boolean");
  assert.ok(says(p, "A `blanket` that is not a boolean gets `bad request` (the field rules)."));
  for (const { note, req, res } of v.badRequests) {
    assert.equal(req.op, "set_sessions", note);
    assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "bad request" }, note);
    const broken = req.sessions.filter((x: any) => Object.hasOwn(x, "blanket") && typeof x.blanket !== "boolean");
    assert.equal(broken.length, 1, `${note}: one item breaks the rule`);
    assert.ok(fieldOk({ sessions: req.sessions.map((x: any) => (broken.includes(x) ? { ...x, blanket: true } : x)) }), `${note}: no other break`);
  }
  for (const { note, req, res } of [...v.requests, ...v.withoutFeature]) {
    assert.ok(byFits(req.by), `${note}: provenance`);
    assert.deepEqual(res, { t: "res", id: req.id, ok: true, data: {} }, note);
    assert.ok(fieldOk(req), `${note}: the field rules`);
  }
  // C12's rule of the one blanket scope, replayed: the holder of the last set_sessions keeps it while its item still has
  // "blanket": true; else the first such local item (in the order of sessions) gets it; a remote item's is ignored.
  let holder: string | null = null, live: any[] = [];
  const seen = new Set<string>();
  for (const { note, req, status, operator } of v.requests) {
    let remote: any[] = [];
    if (req.op === "set_sessions") { live = req.sessions; remote = req.remote ?? []; }
    else { assert.equal(req.op, "session_ended", note); live = live.filter((x) => x.scope !== req.scope); }
    const blanket = live.filter((x) => x.blanket === true).map((x) => x.scope);
    const before: string | null = holder;
    holder = holder !== null && blanket.includes(holder) ? holder : blanket[0] ?? null;
    if (before !== null && holder !== before) seen.add(req.op === "session_ended" ? "the end at session_ended" : "the end at a blanket false");
    if (before !== null && holder === before && blanket[0] !== holder) seen.add("the holder keeps it");
    if (remote.some((x) => x.blanket === true)) seen.add("a remote item's blanket");
    const want = live.map((x) => (x.scope === holder ? { scope: x.scope, list: null, blanket: true, blanket_state: "stopped" } : { scope: x.scope, blanket: false }));
    assert.deepEqual(status.sessions, want, `${note}: the status by C12's rule`);
    const sentences = [...blanket.filter((sc) => sc !== holder).map((sc) => SECOND.replaceAll("<scope>", sc).replace("<holder>", holder!)), ...remote.filter((x) => x.blanket === true).map((x) => REMOTE.replace("<scope>", x.scope))];
    assert.deepEqual(operator, sentences, `${note}: the operator's sentences`);
    for (const r of status.sessions) assert.deepEqual(keysOf(r), r.blanket ? ["blanket", "blanket_state", "list", "scope"] : ["blanket", "scope"], `${note}: the part's keys`);
  }
  for (const what of ["the holder keeps it", "the end at a blanket false", "the end at session_ended", "a remote item's blanket"]) assert.ok(seen.has(what), `a line for ${what}`);
  // A service without the feature gives neither key: the items keep the keys of the data of the reads (q1).
  const q1 = control.requests.find((x: any) => x.req.id === "q1").res.data.sessions;
  for (const { sessionKeys } of v.withoutFeature) for (const r of q1) assert.deepEqual(Object.keys(r), sessionKeys, "the keys of q1's sessions");
  assert.ok(says(p, "A service whose hello has no feature `blanket_scope` gives neither key."));
});

test("board goal ab-4wh: C12's blanket names are the code's: the host name and its manifest's folder, the wrapper beside today's, the link socket beside link.sock, the shared profile, the list copy", async () => {
  const { NATIVE_HOST_NAME } = await import("../src/service/package/pins.ts");
  const { manifestPath, wrapperPath } = await import("../src/service/link/manifest.ts");
  const { linkSocketFor } = await import("../src/service/main.ts");
  const { unitPaths } = await import("../src/service/unit/paths.ts");
  const { basename, dirname, join } = await import("node:path");
  const p = flat(part(C12, BLANKET_C12_HEADING));
  assert.ok(p.includes(`writes the host manifest of \`${NATIVE_HOST_NAME}\` into \`<state>/blanket/profile/NativeMessagingHosts/\``));
  assert.equal(dirname(manifestPath("/s/blanket/profile")), "/s/blanket/profile/NativeMessagingHosts", "the manifest's folder in a profile");
  assert.ok(p.includes(`the wrapper \`${basename(wrapperPath("/s"))}-blanket\` in the state folder`), "the blanket wrapper is today's name with -blanket");
  assert.ok(p.includes(`\`link-blanket.sock\` in the folder of \`${basename(linkSocketFor("/run/control.sock"))}\``));
  assert.equal(unitPaths("/s", "/t").profile, join("/s", "profile"));
  assert.ok(p.includes("the shared profile (`<state>/profile`)"));
  // The list copy is the one that C12 names for every scope (stage 1c), with the client's "*".
  assert.ok(says(C12, "`session-lists/<scope>/allowlist.json`") && p.includes("The service writes no list copy for the blanket scope: agentwatch's CLI writes `{\"allow\":[\"*\"]}` into the scope's list copy, `<state>/session-lists/<scope>/allowlist.json`, as it writes every list copy on its path"));
  // The service's list copies come from lists/copies.ts (the file that skips the blanket scope in the build of board ab-4wh.3).
  assert.ok(read("src/service/lists/copies.ts").length > 0);
});

test("board goal ab-4wh: C12's blanket rules agree with C11 and the design note: the feature, one scope per box, the remote item, the folder, the start and the stop, status", () => {
  const p = flat(part(C12, BLANKET_C12_HEADING));
  const C11P = flat(part(C11, "The blanket profile (board ab-4wh; the blanket profile design)."));
  assert.ok(C11P.length > 0, "C11's part");
  // The refusals that C12 points to are in C11's part, and the readiness's feature is C4's.
  assert.ok(p.includes("C11 (the blanket profile) gives each refusal its own text") && C11P.includes("`Not fetched (unavailable): PageFetch does not work for a session with a blanket approval;"));
  assert.ok(p.includes("A hello with no feature `blanket` (C4) fails the start.") && C11P.includes("its receiver's hello on the blanket link has the feature `blanket` (C4)"));
  // The grace time is the one of the start and the stop by use; a stop by use keeps the folder for the session's life.
  assert.ok(p.includes("after the same grace time (`idle_stop_minutes`), and the folder stays") && flat(part(C12, USE_HEADING)).includes("in the key `idle_stop_minutes`"));
  assert.ok(p.includes("A start after a stop by use reuses it: the session lives, so its cookies stay for the session's life.") && p.includes("The service deletes the folder at the scope's end (below), at the daemon's `stop`, at `enabled: false` and at the service's start"));
  // The design note says the same rules.
  const design = flat(readOr("docs/superpowers/specs/2026-11-25-blanket-profile-design.md"));
  for (const w of [
    "**The feature.** The service's hello has the feature `blanket_scope`.",
    "Each other blanket item runs as a normal scope with its repo's list in the shared profile, and `status` says why. When no item had it, the first blanket item in the order of `sessions` gets it.",
    "A `remote` item's `blanket` is ignored: the remote scope runs as today with its own list, and `status` says why.",
    "The blanket scope's item also gets `\"blanket_state\"`: `starting`, `ready`, `stopped` or `failed`.",
    "The blanket Chrome sends no `ready`, `stopped` or `chrome` event: those stay the main Chrome's.",
  ]) assert.ok(design.includes(flat(w)), `the design note: ${w.slice(0, 100)}`);
});

// Board ab-4wh.12 (aw-lead's shape, mails m841ef6b and m1bb6f20, 2026-11-26): `context_roots` of set_sessions, the roots
// of the local sessions that no item names, with no scope. The vectors follow the field rules of the reference (above),
// C12 states the feature, the limit and the Mac's dropped names, and the code's limit and feature are C12's.
test("board ab-4wh.12: the vectors' contextRoots follow C12's field rules (the reference's serviceError), C12 names the feature and the limit, and the code's constants and the service's hello are C12's", async () => {
  const v = control.contextRoots;
  assert.ok(isObj(v), "control.json has contextRoots");
  assert.equal(v.feature, "context_roots");
  // Board ab-4wh.16 (the review's m5): the list names blanket_scope and blanket_setup after context_roots.
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "`context_roots` (board ab-4wh.12: the service takes the field `context_roots` of `set_sessions`, the field rules below), `blanket_scope` (board ab-4wh.3:"), "the hello's feature names");
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "the keys of the blanket profile, below), `blanket_setup` (board"), "the hello's feature names: blanket_setup");
  for (const h of control.hellos) assert.ok(!h.line.features.includes(v.feature), `${h.note}: no hello of the vectors has ${v.feature} (the fake takes no roots)`);
  const n = Number(/It is a list of at most (\d+) roots, and it names no scope/.exec(flat(RULES))?.[1]);
  assert.equal(v.max, n, "the vectors' max is C12's limit");
  assert.equal(CONTEXT_ROOTS_MAX, n, "the reference's limit is C12's");
  const code = await import("../src/service/control.ts");
  assert.deepEqual([code.CONTEXT_ROOTS_FEATURE, code.CONTEXT_ROOTS_MAX], [v.feature, n], "the code's feature and limit");
  // The review of ab-4wh.12, m1: `--hello` lists only the features that a run fixes at its start (main.ts's
  // serviceFeatures); each other feature that C12's sentence names is one that a part of the running service gives.
  assert.ok(!says(RULES, "a snapshot without the field holds none."), "m2: the old words are gone");
  const HELLO_ONLY = "Without `--fake` it lists only the features that a run fixes at its start (`sign_ins`, `sign_ins_paths`, `sign_ins_agent` and `type_secret` on Linux, and `card_pay` with `--card-pay`): `mcp_token`, `remote_scopes`, `blanket_scope`, `blanket_setup`, `context_roots`, `recording_lease`, `start_needs_sites`, `start_hold` and `scope_uses` come only in the hello on the control door, so the daemon decides on each of them, also on `context_roots`, from that hello.";
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "`agent-browser service --hello` prints the service's hello as one line and exits, with no service running. " + HELLO_ONLY), "m1: C12's --hello sentence");
  const { serviceFeatures } = await import("../src/service/main.ts");
  const { SIGN_INS_FEATURE, CARD_PAY_FEATURE, TYPE_SECRET_FEATURE, SIGN_INS_PATHS_FEATURE, SIGN_INS_AGENT_FEATURE, SIGN_INS_USERNAME_FEATURE } = await import("../src/service/signins/part.ts");
  const { BLANKET_FEATURE } = await import("../src/service/blanket/part.ts");
  assert.deepEqual([serviceFeatures("linux", false), serviceFeatures("linux", true), serviceFeatures("darwin", false)], [[SIGN_INS_FEATURE, SIGN_INS_PATHS_FEATURE, SIGN_INS_AGENT_FEATURE, SIGN_INS_USERNAME_FEATURE, TYPE_SECRET_FEATURE], [SIGN_INS_FEATURE, SIGN_INS_PATHS_FEATURE, SIGN_INS_AGENT_FEATURE, SIGN_INS_USERNAME_FEATURE, TYPE_SECRET_FEATURE, CARD_PAY_FEATURE], [SIGN_INS_FEATURE, SIGN_INS_PATHS_FEATURE, SIGN_INS_AGENT_FEATURE, SIGN_INS_USERNAME_FEATURE]], "--hello's features: sign_ins_paths, sign_ins_agent and sign_ins_username with sign_ins; type_secret on Linux only");
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "A run fixes it at its start, so `agent-browser service --hello` lists it too, with `sign_ins`."), "the username fix's feature in --hello");
  assert.deepEqual([SIGN_INS_FEATURE, CARD_PAY_FEATURE, BLANKET_FEATURE, TYPE_SECRET_FEATURE], ["sign_ins", "card_pay", "blanket_scope", "type_secret"], "the parts' names");
  const mcpPart = read("src/service/mcp/part.ts");
  assert.ok(mcpPart.includes('return this.state().state === "ready" ? ["mcp_token", ...(this.remote ? ["remote_scopes"] : [])] : [];'), "the MCP part gives mcp_token and remote_scopes");
  const base = v.requests[0].req;
  const sized = (id: string, k: number) => ({ ...base, id, context_roots: Array.from({ length: k }, (_, i) => ({ pid: 2 + i, start: i })) });
  // A service with the feature holds the line's roots (each set_sessions replaces them); one without it holds none.
  for (const [lines, feature] of [[v.requests, true], [v.withoutFeature, false]] as const) for (const { note, req, res, held } of lines) {
    assert.equal(req.op, "set_sessions", note);
    assert.equal(serviceError(req, { prompts: [] }), null, `${note}: the reference takes it`);
    assert.deepEqual(res, { t: "res", id: req.id, ok: true, data: {} }, note);
    assert.deepEqual(held, feature ? req.context_roots ?? [] : [], `${note}: held`);
  }
  assert.ok(v.requests.some((x: any) => !Object.hasOwn(x.req, "context_roots")), "a line without the field");
  for (const { note, req, res } of v.badRequests) {
    assert.equal(serviceError(req, { prompts: [] }), "bad request", `${note}: the reference refuses it`);
    assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "bad request" }, note);
    assert.equal(serviceError({ ...req, context_roots: [] }, { prompts: [] }), null, `${note}: only the field breaks a rule`);
  }
  assert.equal(serviceError(sized("m", v.max), { prompts: [] }), null, "max roots");
  assert.equal(serviceError(sized("m1", v.max + 1), { prompts: [] }), "bad request", "max + 1 roots");
  // The code's door gives the reference's answer to each line.
  for (const req of [...v.requests, ...v.withoutFeature, ...v.badRequests].map((x: any) => x.req).concat([sized("m", v.max), sized("m1", v.max + 1)])) {
    assert.equal(code.checkRequest(req, () => true), serviceError(req, { prompts: [] }), `${req.id}: the code's door is the reference's`);
  }
  // The Mac's dropped names: the row says that the service adds their roots, and the service does so.
  const row = table(C12, "| Op | Fields | What the service does, and its answer's `data` |").get("set_sessions")!;
  assert.ok(says(row[1], "The service itself adds the roots of each dropped session to the roots of `context_roots`, so they admit no connection (board ab-4wh.12): the daemon cannot tell which name the service drops."));
  const svc = read("src/service/service.ts");
  assert.ok(svc.includes("...(req.sessions as Session[]).filter((s) => this.clashes.has(s.scope)).flatMap((s) => s.roots)]"), "the service adds the dropped sessions' roots");
  assert.ok(svc.includes("parts, foldCase: darwin, log: o.log, contextRoots: true,"), "the real service has the feature");
});

// ---- Board ab-4wh.16: the blanket profile on the Mac (the design's section 13; its companion note) ----
// C12's new item gives the code's texts exactly (the operator's sentences, the reasons, the start's reasons), the op's
// place beside the card payments' (apart from the requests' table, an operator act), the feature, the button's label and
// the folders; C11 names the Mac's peer check of the address proxy, and the code has it.
test("board ab-4wh.16: C12's item of the blanket profile on the Mac gives the code's sentences, reasons, op, feature and folders exactly, and C11 names the Mac's peer check that the code has", async () => {
  const T = await import("../src/service/blanket/template.ts");
  const P = await import("../src/service/blanket/part.ts");
  const Ch = await import("../src/service/blanket/chrome.ts");
  const Ctl = await import("../src/service/control.ts");
  const M = await import("../src/service/unit/mac-chrome.ts");
  const Mac = await import("../src/service/mac.ts");
  const p = flat(part(C12, BLANKET_C12_HEADING));
  const item = p.slice(p.indexOf("The blanket profile on the Mac (board ab-4wh.16;"), p.indexOf("The daemon's part (aw-lead's work"));
  assert.ok(item.length > 3000, "the item");
  // The operator's sentences, with C12's placeholders.
  for (const s of [T.TEMPLATE_TEXT.none("<folder>"), T.TEMPLATE_TEXT.settingUp("<folder>"), T.TEMPLATE_TEXT.failed("<reason>"), T.TEMPLATE_TEXT.offLead.trim()]) assert.ok(item.includes(`"${s}`), `the sentence: ${s.slice(0, 80)}`);
  assert.ok(T.TEMPLATE_TEXT.none("<folder>").includes("Click Set up agent template in the Browser pane") && item.includes("the operator's button `Set up agent template`"), "the button's label (aw-lead)");
  assert.ok(T.TEMPLATE_TEXT.none("<folder>").includes("in the Chrome window that opens on this Mac's screen"), "the window on this Mac's screen (aw-lead)");
  // The set-up's reasons and the start's reasons.
  for (const r of [T.SETUP_REASON.timeout, T.SETUP_REASON.closed, T.SETUP_REASON.folder, T.SETUP_REASON.devOff, T.SETUP_REASON.incognito, T.SETUP_REASON.off([0]).replace("0", "<n>"), T.SETUP_REASON.unread, T.SETUP_REASON.other, T.SETUP_REASON.flags, T.SETUP_REASON.package("<code>"), T.SETUP_REASON.start("<why>")]) assert.ok(item.includes(`\`${r}\``), `the reason: ${r}`);
  // The review's fix round: the closed proxy's limits, the refused chrome_args and flags, and Chrome's own extensions.
  assert.ok(item.includes("answers each `CONNECT` with `02`, with no lookup, before the config's `chrome_args`") && item.includes("the traffic that bypasses the blanket Chrome's proxy or reaches the box's resolver without it (C11, the blanket profile: \"The limits, stated plainly\") does so for the set-up Chrome too") && !item.includes("reaches no network"));
  assert.ok(item.includes("(a `location` of 5 or 10)") && JSON.stringify(T.COMPONENT_LOCATIONS) === "[5,10]");
  assert.ok(item.includes("A read that fails (Chrome writes the file at that moment) ends nothing: the service reads again 5 s later.") && !item.includes("or a read that fails, the service stops"));
  assert.equal(T.SETUP_REASON.off([1, 2]), "Chrome turned the extension off (disable reasons 1, 2)");
  for (const r of [T.TEMPLATE_START.none, T.TEMPLATE_START.settingUp, T.TEMPLATE_START.other, Ch.MAC_FLAGS_TEXT, P.BLANKET_TEXT.macOff, "the blanket Chrome did not come up on its profile within 15 s after open"]) assert.ok(item.includes(`\`${r}\``), `the start's reason: ${r}`);
  // The op, its kind and its feature; the status key and its values.
  assert.equal(P.SETUP_FEATURE, "blanket_setup");
  assert.deepEqual(Ctl.BLANKET_OPS, { blanket_setup: { fields: [], kinds: ["operator"] } });
  assert.ok(!Object.hasOwn(Ctl.OPS, "blanket_setup") && !table(C12, "| Op | Fields | What the service does, and its answer's `data` |").has("blanket_setup"), "apart from the requests' table");
  assert.ok(item.includes("The op `blanket_setup` has no field and is an operator act: only a service whose hello has the feature `blanket_setup` has it"));
  assert.ok(item.includes("`status` has the key `blanket_template`: `none` (no template whose files hold the load), `setting_up`, `ready` or `failed`"));
  // The folders, the limits and the code's constants.
  assert.equal(M.BLANKET_PACKAGE_FOLDER, "agent-package-blanket");
  assert.ok(item.includes("`<state>/agent-package-blanket/`") && item.includes("`<state>/blanket-template/profile`"));
  assert.ok(item.includes("Every 5 s") && T.SETUP_POLL_MS === 5_000 && item.includes("in 10 minutes") && T.SETUP_WAIT_MS === 600_000 && item.includes("at most 8 MiB") && T.PREFS_MAX_BYTES === 8 << 20 && T.UNPACKED === 4);
  // C11: the Mac's peer check of the address proxy, which mac.ts has.
  const c11 = flat(C11);
  assert.ok(c11.includes("on the Mac a socket of the blanket Chrome's own processes, its main process and that process's children, read with libSystem as the MCP path reads a socket there"));
  assert.equal(typeof Mac.macTreeTcpReader, "function");
  assert.ok(c11.includes("An enterprise policy of the box (`ProxySettings`, `ProxyOverrideRules`, `WebRtcIPHandling`) would override the flags or add rules to them"));
  assert.ok(!c11.includes("The Mac comes later") && !p.includes("The Mac comes later"));
  // The review's m7: who can use the proxy, on each system.
  assert.ok(c11.includes("On Linux a process of the operator's uid can use the proxy, and it gains nothing by it; on the Mac only the blanket Chrome's own processes can"));
});

// ---- Board ab-4wh.19: the re-check points of ab-4wh.16 (points 2-5) ----
// The off read sees an off receiver also when the copy holds another extension's entry (point 2); "neither file holds an
// entry of another extension" (point 3); the set-up's proxy limits are C11's, by a reference that C11's item answers
// (point 4); the refusal of another extension's entry says what is known of an unpacked and a packed entry (point 5).
test("board ab-4wh.19: C12's blanket profile on the Mac states the off read with another extension's entry, \"neither file holds\", the set-up's limits by C11's list, and what the copy does with an unpacked and a packed entry", async () => {
  const T = await import("../src/service/blanket/template.ts");
  const p = flat(part(C12, BLANKET_C12_HEADING));
  const item = p.slice(p.indexOf("The blanket profile on the Mac (board ab-4wh.16;"), p.indexOf("The daemon's part (aw-lead's work"));
  // Point 2: the text and the code's off read.
  assert.ok(item.includes("when Chrome turned the receiver off, or the copy holds no entry, it deletes the template folder, also when the copy holds an entry of another extension."));
  assert.equal(typeof T.receiverOffIn, "function");
  // Point 3.
  assert.ok(item.includes("and neither file holds an entry of another extension but Chrome's own (a `location` of 5 or 10)") && !item.includes("either file holds no entry"));
  // Point 4: the reference, no second copy of the list, and C11's item that it names holds each limit of the list.
  assert.ok(item.includes("(C11, the blanket profile: \"The limits, stated plainly\")") && !item.includes("Chrome's DNS-over-HTTPS requests and its Cast discovery bypass it"));
  const c11 = flat(C11);
  const at = c11.indexOf("The limits, stated plainly. Chrome's Cast discovery (multicast, and the fetch of a device's description) and Chrome's DNS-over-HTTPS requests bypass the proxy");
  assert.ok(at >= 0, "C11's limits of the blanket profile");
  const limits = c11.slice(at);
  assert.ok(limits.includes("A page's `dns-prefetch` still reaches the box's resolver, with no connection."), "the dns-prefetch lookup");
  // Point 5: the unpacked entry's path, the packed entry's folder, the precaution; the old claim is gone.
  assert.ok(item.includes("An unpacked entry (`location` 4) gives its folder as an absolute path, and the copy keeps that path, so each blanket Chrome would load that extension."));
  assert.ok(item.includes("A packed entry's files are in the template's `Default/Extensions/`, which the copy does not take: the rule refuses such an entry, and an entry with no `location`, as a precaution."));
  assert.ok(!item.includes("its copy would load that extension in each blanket Chrome") && T.UNPACKED === 4);
});

// ---- Board ab-dbm: the status key cookie_loss (the guard of the sent sign-ins' cookies) ----
// Each changed or new text of C12, exactly; each old text that it replaced is gone (an empty `old` is a new text). The
// list of old and new texts goes to the daemon lead.
const DBM_ROW_OLD = "| `status` | `{\"state\",\"agent_text\",\"operator_text\",\"chrome_kind\",\"chrome_version\",\"chrome_pid\",\"extension_version\",\"update\",\"endpoint\",\"mcp\",\"sessions\",\"remote\",\"lists\",\"last_stop\",\"prompts\",\"sign_ins\",\"idle_stop_minutes\",\"receiver_off\"}` |";
const DBM_TEXTS: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the keys of status: cookie_loss", "old": DBM_ROW_OLD, "text": "| `status` | `{\"state\",\"agent_text\",\"operator_text\",\"chrome_kind\",\"chrome_version\",\"chrome_pid\",\"extension_version\",\"update\",\"endpoint\",\"mcp\",\"sessions\",\"remote\",\"lists\",\"last_stop\",\"prompts\",\"sign_ins\",\"idle_stop_minutes\",\"receiver_off\",\"cookie_loss\",\"uses\"}` (`uses` with the feature `scope_uses` only) |"},
  {"file": "C12", "why": "the key cookie_loss: the record, the count, the drop, the skip", "old": "", "text": "- `cookie_loss` (board ab-dbm) is a list of `{\"domain\",\"at\",\"imported\"}`, `[]` when it has none: each domain of a sent sign-in whose cookies a count found gone from the agent profile, with the time in UTC of the count that found the drop (`at`) and the time of the domain's last import (`imported`), both ISO 8601 in the form of `last_stop`'s `at`. The service keeps the domain of each import (the operator's send and the sign-in act's move), the number of cookies that the receiver set (`cookies_set` of C4's `import`) and the import's time in `sign-in-cookies.json` of its state folder (mode 0600; never a cookie's name or value), so the record outlives a restart of the service. 60 s after each `ready` of the agent Chrome and after each import (Chrome writes cookie changes into the profile's cookie file in batches; on Linux 20 s to 40 s after the change, measured), the service counts the rows of each recorded domain and of its subdomains in the cookie file of its own agent profile (`<profile>/Default/Cookies`; never the blanket profile): it opens the file read-only and immutable (with no lock), selects only a count for each domain by `host_key`, and never copies the file or its journal. The file can hold fewer cookies than `cookies_set` (for example, Chrome can keep session cookies in memory only), so the warning compares counts of the file only: a domain whose earlier count is 0 gets no warning. One count is pending at a time: a new `ready` or import in the 60 s moves it, and so does an import that runs when it is due. Each count writes one log line with its time and the count of each domain. A domain whose count falls to 0 from above 0 gets one warning line, an item of `cookie_loss` and a sentence of `operator_text`, `The agent profile has no cookie of the sign-in for <domain> any more (sent at <imported>, found at <at>): send that sign-in again.`; the item and the sentence stay, also over a restart of the service, until the next import of that domain. A count that cannot run (no cookie file, an SQLite error, a journal that is not empty, or a file that changed during the read) writes one log line, and gives no warning and no item. On Linux the read is measured (Chromium 156); on the Mac it is not measured yet. The key is additive, as `mcp`'s `sessions`: a daemon that does not know it ignores it. A service from before board ab-dbm, or one with no Chrome unit or no native link, gives no `cookie_loss`, and no event comes with it: the daemon reads it with `status`. The fake's `status` gives it as `[]`: the fake reads no agent profile and imports nothing. The vectors give it as `[]` in the status read `q1`."},
  {"file": "C12", "why": "the fake's cookie_loss", "old": "", "text": "and its `status` keeps `receiver_off` `null`: the fake reads no agent profile (board ab-v16.119). Its `status` gives `cookie_loss` `[]` (board ab-dbm)."},
];

test("board ab-dbm: C12 has each text of cookie_loss and none of the old row; the row ends with cookie_loss; the code's sentence, file, wait and table are the text's; q1 and the fake give []", async () => {
  for (const e of DBM_TEXTS) {
    assert.ok(says(C12, changedNow(e.text)), `${e.why}: the new text`);
    if (e.old) assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  assert.deepEqual(statusRow().slice(-2), ["cookie_loss", "uses"], "the row: cookie_loss, then uses");
  const D = part(C12, "The data of the reads (stage 1a).");
  assert.ok(says(D, DBM_TEXTS[1].text), "the bullet is in the data of the reads");
  const G = await import("../src/service/signin/cookie-guard.ts");
  // The operator's sentence, with the text's placeholders.
  assert.ok(says(DBM_TEXTS[1].text, `\`${G.lossSentence({ domain: "<domain>", at: "<at>", imported: "<imported>" })}\``), "the code's sentence");
  assert.equal(G.COOKIE_RECORD, "sign-in-cookies.json");
  assert.equal(G.CHECK_DELAY_MS, 60_000);
  assert.equal(G.cookieFile("<profile>"), "<profile>/Default/Cookies");
  const q1 = control.requests.find((v: any) => v.req.id === "q1");
  assert.deepEqual(q1.res.data.cookie_loss, [], "q1: no loss");
  assert.ok(q1.note.includes("cookie_loss [], board ab-dbm"), "q1's note names it");
  const { FakeService } = await import("../src/service/fake.ts");
  const data = (new FakeService({}).handle(q1.req as any) as { data: Record<string, unknown> }).data;
  assert.deepEqual(data.cookie_loss, []);
});

// ---- The status key hold_off_until: the end of the hold-off after a stop of the fail-closed watch ----
// Each changed or new text of C12, exactly; each old text that it replaced is gone (an empty `old` is a new text). The
// list of old and new texts goes to the daemon lead.
const HOLD_OFF_BULLET = "- `hold_off_until` is `null`, or the end of the hold-off after a stop of the fail-closed watch (the start and the stop by use, below) in UTC, ISO 8601 in the form of `last_stop`'s `at` (for example `2026-11-10T06:31:01Z`). The service rounds the end up to a whole second (an end on a whole second stays as it is), so the daemon never sees the end early. The key is not `null` exactly while the hold-off holds: at most 60 s from that stop, and only while Chrome does not run. In that time a use of a scope that is not a blanket scope starts no Chrome and gets its answer at once. So agentwatch's Browser pane can say that a use waits until that time: on Linux for each scope, and on the Mac for each scope except the blanket scope, whose use starts the blanket Chrome at once. The key is additive: a daemon that does not know it ignores it. It comes with no feature name, although the hello says that a stage that adds a field adds its feature name first. A service that has the key gives it in each `status`, so the key itself tells the daemon whether the service gives the end. No request of the daemon depends on it. No event carries it: the end is a time, and the daemon compares it with its own clock. The fake's `status` gives it as `null`: the fake runs no fail-closed watch. The vectors give it as `null` in the status read `q1`, and as an end in the row `held.repo` of `repoProfiles.rows`.";
const HOLD_OFF_ROW = "`hold_off_until` is `null`, or the end of the profile's own hold-off after its fail-closed watch stopped its Chrome, by the rules of the top-level `hold_off_until` for that profile's Chrome: while it is not `null`, a use of the profile's scopes starts no Chrome and gets its answer at once. The profile's hold-off begins when that stop begins, and `last_stop` takes its `at` when the stop ends. So the end can come less than 60 s after the row's `last_stop` `at`, and the daemon takes the end from this key, never from `last_stop`.";
const HOLD_OFF_ROW_OLD = "| `status` | `{\"state\",\"agent_text\",\"operator_text\",\"chrome_kind\",\"chrome_version\",\"chrome_pid\",\"extension_version\",\"update\",\"endpoint\",\"mcp\",\"sessions\",\"remote\",\"lists\",\"last_stop\",\"prompts\",\"sign_ins\",\"idle_stop_minutes\",\"receiver_off\",\"cookie_loss\",\"uses\"}` (`uses` with the feature `scope_uses` only) |";
const HOLD_OFF_TEXTS: { why: string; old: string; text: string }[] = [
  { why: "the keys of status", old: HOLD_OFF_ROW_OLD, text: changedNow(HOLD_OFF_ROW_OLD) },
  { why: "the key hold_off_until", old: "", text: HOLD_OFF_BULLET },
  { why: "the reads: the top-level keys with repo profiles", old: "With repo profiles, `chrome_pid`, `last_stop`, `receiver_off` and `cookie_loss` are `null`.", text: "With repo profiles, `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`." },
  { why: "the hold-off after a fail-closed stop", old: "After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time a request gets that moment's answer at once (C11's readiness 503), with no start, and `state` stays `failed closed`.", text: `After a stop of the fail-closed watch, a use starts Chrome again at most once in 60 s: in that time a request gets that moment's answer at once (C11's readiness 503), ${FAIL_HOLD_END.text}` },
  { why: "the repo profiles: the row's keys", old: "`{\"key\",\"repo\",\"state\",\"agent_text\",\"pid\",\"display\",\"scopes\",\"last_use\",\"last_stop\",\"seed\",\"receiver_off\",\"cookie_loss\"}`", text: "`{\"key\",\"repo\",\"state\",\"agent_text\",\"pid\",\"display\",\"scopes\",\"last_use\",\"last_stop\",\"hold_off_until\",\"seed\",\"receiver_off\",\"cookie_loss\"}`" },
  { why: "the repo profiles: the row's hold_off_until", old: "", text: `- ${HOLD_OFF_ROW}` },
  { why: "the repo profiles: the top-level keys", old: "With repo profiles the top-level `chrome_pid`, `last_stop`, `receiver_off` and `cookie_loss` are `null`: the rows hold them.", text: "With repo profiles the top-level `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`: the rows hold them." },
  { why: "the fake's hold_off_until", old: "", text: "Its `status` gives `hold_off_until` `null`, also in each row of `profiles`: the fake runs no fail-closed watch." },
  { why: "the fake's repo profiles: the top-level keys", old: "and the top-level `chrome_pid`, `last_stop`, `receiver_off` and `cookie_loss` are `null`.", text: "and the top-level `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`." },
];

test("hold_off_until: C12 has each text and none of the old ones; the key follows last_stop in the status row and in a row of the repo profiles; the code's hold-off is the text's 60 s; q1 and the fake give null, also in the fake's rows; a vectors' row in its hold-off", async () => {
  assert.equal(HOLD_OFF_TEXTS.length, 9);
  for (const e of HOLD_OFF_TEXTS) {
    assert.ok(says(C12, e.text), `${e.why}: the new text`);
    if (e.old) assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  const row = statusRow();
  assert.equal(row[row.indexOf("last_stop") + 1], "hold_off_until", "the status row: after last_stop");
  assert.equal(ROW_KEYS[ROW_KEYS.indexOf("last_stop") + 1], "hold_off_until", "a profile's row: after last_stop");
  // Each bullet follows the bullet of last_stop.
  const D = flat(part(C12, "The data of the reads (stage 1a)."));
  assert.ok(D.indexOf("- `last_stop` is `null`") < D.indexOf(flat(HOLD_OFF_BULLET)) && D.indexOf(flat(HOLD_OFF_BULLET)) < D.indexOf("- `idle_stop_minutes` is"), "the bullet after last_stop's");
  const R = flat(REPO_PART());
  assert.ok(R.indexOf("as the top-level `last_stop`. - ") + "as the top-level `last_stop`. - ".length === R.indexOf(HOLD_OFF_ROW), "the row's bullet after last_stop's");
  assert.ok(says(part(C12, USE_HEADING), FAIL_HOLD_END.text), "the hold-off's item names the key");
  assert.doesNotMatch(HOLD_OFF_TEXTS.map((e) => e.text).join(" "), BOARD_ID, "no board ID in the new texts");
  const p = await import("../src/service/unit/part.ts");
  assert.ok(says(HOLD_OFF_BULLET, `at most ${p.FAIL_HOLD_MS / 1000} s from that stop`), "the code's hold-off");
  const q1 = control.requests.find((v: any) => v.req.id === "q1");
  assert.equal(q1.res.data.hold_off_until, null, "q1: no hold-off");
  assert.ok(q1.note.includes("(hold_off_until null)"), "q1's note names it");
  const { FakeService } = await import("../src/service/fake.ts");
  const fake = new FakeService({});
  const status = () => (fake.handle({ ...q1.req, id: "st" } as any) as { data: Record<string, any> }).data;
  assert.equal(status().hold_off_until, null, "the fake's status");
  fake.handle({ t: "req", id: "c", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: 4 } as any);
  const repo = status();
  assert.equal(repo.hold_off_until, null, "the fake's status with repo profiles");
  assert.ok(repo.profiles.length > 0 && repo.profiles.every((r: any) => r.hold_off_until === null), "the fake's rows");
  // A row of the vectors in its hold-off: failed after the watch's stop, its end 60 s after that stop, rounded up.
  const held = listOr(repoV().rows).filter((r: any) => r.hold_off_until !== null);
  assert.equal(held.length, 1, "a row in its hold-off");
  assert.ok(says(HOLD_OFF_BULLET, `the row \`${held[0].key}\` of \`repoProfiles.rows\``), "the bullet names that row");
  assert.deepEqual([held[0].state, held[0].last_stop.reason, held[0].pid], ["failed", "receiver_missing", null]);
  assert.equal(Date.parse(held[0].hold_off_until) - Date.parse(held[0].last_stop.at), 61_000, "a stop after a whole second: its end rounds up");
});

test("the start rules: C12 and C11 say each new text exactly, and no replaced text; the code's texts, close and feature names are the contracts'", async () => {
  const files: Record<string, string> = { C12, C11 };
  assert.equal(START_RULES.length, 11);
  for (const e of START_RULES) {
    assert.ok(says(files[e.file], fetchStartNow(leaseOrderNow(e.text))), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(files[e.file], e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  const items = part(C12, USE_HEADING).trim().split("\n- ").map((x) => flat(x).trim());
  const at = items.findIndex((x) => x.startsWith("The start at a use."));
  assert.ok(at >= 0 && items[at + 1].startsWith("The start needs a site.") && items[at + 2].startsWith("The start hold.") && items[at + 3].startsWith("The starts that a gate holds (") && items[at + 4].startsWith("An `import`"), "the order of the items");
  const { CONTROL_OFF, NO_SITES } = await import("../src/relay/endpoint.ts");
  const { CLOSE } = await import("../src/relay/model.ts");
  const { START_FEATURES } = await import("../src/service/unit/part.ts");
  assert.ok(says(START_NEEDS_SITES, `503 \`${NO_SITES}\``) && says(C11, `503 \`${NO_SITES}\``), "the 503 of a scope with no site");
  assert.ok(says(START_HOLD, `the error \`${CONTROL_OFF}\``), "the token start's error");
  assert.ok(says(C11, `${CLOSE.controlOff[0]}, \`${CLOSE.controlOff[1]}\``) && CLOSE.controlOff[1] === CONTROL_OFF, "the close at control false");
  for (const f of START_FEATURES) assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), `\`${f}\` (`), `C12 names the feature ${f}`);
  const { serviceFeatures } = await import("../src/service/main.ts");
  for (const [p, c] of [["linux", false], ["linux", true], ["darwin", false]] as const) assert.ok(!serviceFeatures(p, c).some((f: string) => (START_FEATURES as readonly string[]).includes(f)), "only in the hello on the control door");
});

test("C13's job scope and O25 in C12: no remote item has the box jobs; the agent profile's history while triggered jobs are on, with the kept value's file of the code", async () => {
  for (const s of ["No item's `box` is `jobs` in any letter case: that box is the scope of a triggered job (`jobs/<kind>`), and the daemon never sends it.",
    "With `--triggered-jobs` the same write before each start of Chrome sets `history.saving_disabled` to `true`, so Chrome keeps no browsing history of any tab of the agent profile; back and forward in a tab still work.",
    "Before the first such write the service keeps the key's earlier value (or that the profile had no such key) in `<state>/history-pref.json` (mode 0600).",
    "At the first start of Chrome with no `--triggered-jobs` after that, the write gives the profile the kept value back, or removes the key when the profile had none, and then the service removes the file."])
    // The job window design: each sentence of the history as JOB_WINDOW changed it (no write; the give-back stays).
    assert.ok(says(C12, jobWindowNow(s)), s);
  const u = await import("../src/service/unit/unit.ts");
  assert.equal(u.HISTORY_FILE, "history-pref.json");
  const k = await import("../src/service/jobs/kinds.ts");
  assert.equal(k.JOB_BOX, "jobs");
  assert.ok(control.badRequests.some((v: any) => v.req.op === "set_sessions" && v.req.remote.some((x: any) => x.box === "jobs") && v.res.error === "bad request"), "a vector of it");
});

test("type_secret: C12 names the feature and the mark, and the code's mark is C12's: the binding, the rule of record, the offer, the answer and the hour", async () => {
  const p = part(C12, STORE_HEADING);
  for (const s of [
    "A record with no such field, or with `false`, reads `false`, and type_secret refuses it.",
    "with `true`, the additional data has one more element at its end, the string `agent_typing`; with `false` or no field it is the ten plain fields as before",
    "An offer (`sign_in_seal` with `\"offer\":true` and `kind: token`) seals no mark, whatever its `record` holds",
    "The daemon offers the mark in the Browser pane only to a service whose hello has the feature `type_secret`, and C11's `AgentBrowser.signIns` shows it as `agent_typing` (the feature `sign_ins_paths`).",
  ]) assert.ok(says(p, s), `C12 says: ${s}`);
  const hello = part(C12, "The hello (the daemon lead's C7).");
  assert.ok(says(hello, "The feature name `type_secret` (the operator's decision of 2026-12-03; C11, type_secret) joins that list: the field `agent_typing` of a record of the stored sign-ins, the mark of C11's MCP tool type_secret (the stored sign-ins, below). The service's hello has it with `sign_ins` on Linux only, until a Mac check of C11's type_secret, rule 8."), "the feature name");
  assert.ok(says(hello, "The feature name `sign_ins_paths` (the daemon lead's request of 2026-12-03) joins that list too: the answer of C11's `AgentBrowser.signIns` (the list that `agentwatch browser sign-ins` shows) gives each stored sign-in's `path`, its `send_to` and its mark `agent_typing` (a boolean) next to its name and origin, never a value. The service's hello has it with `sign_ins`, on Linux and on the Mac."), "the list's paths");
  const { SIGN_INS_PATHS_FEATURE } = await import("../src/service/signins/part.ts");
  assert.equal(SIGN_INS_PATHS_FEATURE, "sign_ins_paths");
  const { recordAd, RECORD_LABEL } = await import("../src/service/signins/seal.ts");
  const { recordBreaks, recordFields } = await import("../src/service/signins/store.ts");
  const { TYPE_SECRET_FEATURE } = await import("../src/service/signins/part.ts");
  assert.equal(TYPE_SECRET_FEATURE, "type_secret");
  const r = { v: 1, id: "c-0000000a", gen: 1, name: "staging", origin: "https://login.example", path: "/", send_to: ["https://login.example"], repos: null, by: "operator", approved: true };
  assert.equal(recordAd(r).toString(), JSON.stringify([RECORD_LABEL, 1, "c-0000000a", 1, "staging", "https://login.example", "/", ["https://login.example"], null, "operator", true]), "no mark: the ten fields as before");
  assert.equal(recordAd({ ...r, agent_typing: true }).toString(), JSON.stringify([RECORD_LABEL, 1, "c-0000000a", 1, "staging", "https://login.example", "/", ["https://login.example"], null, "operator", true, "agent_typing"]), "the mark: one more element");
  assert.equal(recordBreaks({ ...r, agent_typing: "yes" }), "agent_typing", "the rule of record");
  assert.equal(recordBreaks({ ...r, agent_typing: false }), null);
  const file = { ...r, sealed: {} };
  assert.equal(recordFields(file)?.agent_typing, undefined, "no field reads false");
  assert.equal(recordFields({ ...file, agent_typing: false })?.agent_typing, undefined, "false reads false");
  assert.equal(recordFields({ ...file, agent_typing: true })?.agent_typing, true);
  assert.equal(recordFields({ ...file, agent_typing: "true" }), null, "another value breaks the record's shape");
});

// ---- The repo profiles (the per-repo profiles design, part 1; Linux) ----
// docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, approved by the operator on 2026-12-04, and the plan
// docs/superpowers/plans/2026-12-04-per-repo-profiles-part-1.md, task 1. C12's new part holds exactly the items of
// REPO_C12, in order, after the blanket profile and before the event stream. The old parts keep their rules for a service
// with no `max_profiles`, and each of them points to the new part with one sentence (REPO_* below). The vectors are
// test/vectors/control.json's `repoProfiles`, which test/vectors/gen-repo-profiles.mjs writes; the reference below
// replays them by the part's rules.
const REPO_HEADING = "The repo profiles (the per-repo profiles design, part 1; Linux).";
const REPO_C12: string[] = [
  "**The repo profiles (the per-repo profiles design, part 1; Linux).** The design is `docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md`, part 1, approved by the operator on 2026-12-04 after the daemon lead's review. Each repo's sessions get an agent Chrome of their own: an instance of the same Chrome binary on a profile folder of its own, with its own receiver, native link, model and Xvfb. It starts at a use of the repo's sessions and stops when they do not use it. No cookie, site storage, history or download of one repo reaches another repo's sessions. This part holds only while the last `config` has the key `max_profiles` (the switch, below). With no such key each other part of this file stays as it is: the shared profile (`<state>/profile`) serves every local scope. C11 (the repo profiles) states the routing and the refusals, and the contract of the triggered jobs states their profile. The change of 2026-12-04 (the design, section 11) holds in this part. The operator's words (2026-12-04): \"On means any site; the site lists go. With access on, the agent opens any site in its repo's own Chrome profile. The per-repo site lists, the blocked-site prompts and full browsing go away. Stored passwords stay per repo, site by site.\" So with repo profiles a scope has no list of its own (the access, below), a stored sign-in names the repos that use it (the grant, below), and the daemon names the hosts of each profile's copy (the seed's hosts, below). The shared profile keeps the lists, the prompts and the blanket scope exactly as they are.",
  "The feature. The service's hello has the feature name `repo_profiles` when it has this part, on Linux only, and only while the receiver of the agent package that it pins has the feature `repo_scopes` (C11, the repo profiles): so a daemon never switches a box whose receivers answer each use with C11's 503 of an old receiver. It comes only in the hello on the control door, as `blanket_scope` does, and such a hello lists `context_roots` too (the access, below). The daemon sends `max_profiles`, `seed_hosts`, the field `profiles` of `import`, the `repos` of a `record` (the grant, below) and the ops `send_profiles` and `shared_profile_remove` only to a service whose hello lists it. A service without it ignores these fields, as fields that it does not know, and answers each of these two ops `unsupported`.",
  "The switch. `config` takes `max_profiles` as data from agentwatch's `browser.max_profiles`: the most profile Chromes that may run at once. Only a whole number from 1 to 64 turns repo profiles on, with that cap, and a later one changes the cap. `max_profiles` `null` is the way back to the shared profile, and so is a `config` with no such key (an older daemon). Each other value changes nothing: the service keeps the way and the cap that it has (the shared profile when it has none yet), and it logs the value. So a bad value never changes the way. A `config` that changes the way switches the service: it stops each Chrome of the old way with no event, and the next use starts a Chrome of the new way. No sign-in moves: the shared profile stays on disk as it was, unused, and a sign-in made in a repo profile stays in that profile. A switch back runs the shared profile with its old sign-ins, unless the operator removed it (the removal of the shared profile, below).",
  "The profile of a scope. Each local scope of the last `set_sessions` has the profile of its list (stage 1c, a session's repo): the list name of its repo, or `no-repo` for a session with no repo. The profile's key is that name. The scope of a triggered job (`jobs/<kind>`) has the profile `jobs`, which exists only with `--triggered-jobs`. A scope of the list `unread-repo` has no profile: it starts no Chrome and reaches none (C11, the repo profiles). No scope has the blanket Chrome (the blanket scope, below). So two sessions of one repo share their repo's profile, and the sessions of two repos never share one. A residual (the design's threats): every session with no repo shares the profile `no-repo` (managers, cron jobs, shells in the home folder, repos with no GitHub remote), as such sessions share the list `no-repo` in the shared profile. No key is `unread-repo` or `blanket`: a repo's list name holds a `.`, or it is `r-` and 16 hex digits.",
  "The access. The daemon decides which sessions get an agent browser: one switch for each repo, and one for `no-repo`, off by default, that only the operator sets (the daemon's part, below). The daemon puts no session of a repo with access off into `set_sessions`, so the service never has its scope; the service has no switch of its own. The daemon puts the roots of each such session, and of each other local session that it leaves out of `set_sessions`, in `context_roots` (the field rules, above). So the walk of C11's session check stops at the root of a nested session (a session started in another session's pane), and a process of that session never gets the scope of the session above it, nor that scope's profile; by C11's ancestor rule the root of the session above then admits no connection while the nested root lives, as for each nested root. A daemon that leaves such a root out lets a process of that session under a root of another scope pass as that scope (C11, the service's sessions): it gets that scope's profile, with its cookies and its granted sign-ins. A turn-off of a repo's access leaves that repo's live sessions out of the next `set_sessions`, never in a `session_ended`: so no name goes into the file of ended scopes, and each such scope goes as a scope that a snapshot leaves out goes (the requests' row of `set_sessions`: its tabs close by the sweep, its connections close and its MCP sessions end). A turn-on gives the same live session its scope again at the next `set_sessions`, in its repo's profile. With repo profiles a local scope has no list: its list is `\"*\"`, the blanket class of C4 (each host of the public host class that is no name of `exclude`, the box's own names), and its agent opens any such site in its repo's profile. Each profile's Chrome reaches the network only through an address proxy of its own (C11, the repo profiles), started and stopped with that Chrome as the blanket Chrome's proxy is (the blanket profile, above), and a start whose `chrome_args` hold a switch that the blanket Chrome refuses fails with the reason `the config's chrome_args hold --<switch>, which would take the repo's Chrome past its address proxy`. So with repo profiles the service makes no blocked-site prompt, sends no `prompt` event, keeps no dismissal and makes no blocked report of a host off a list; `status`'s `prompts` is `[]`. It writes each local scope's list copy as `{\"allow\":[\"*\"]}`. The list files, `lists_get`, `list_set` and `status`'s `lists` stay as stage 1c says, and no list decides a site of a repo profile. The scope of a triggered job keeps its kind's list (the jobs profile, below).",
  "The folder. Each profile has the folder `<state>/profiles/<key>/` (mode 0700). It holds the Chrome's user-data-dir, `<state>/profiles/<key>/profile`, and its `HOME`, `<state>/profiles/<key>/home`, with Chrome's `Downloads`. Unlike the blanket folder, it stays at each stop, at the service's start, at the daemon's `stop`, at `enabled: false` and at the switch: it holds the repo's sign-ins. The uninstall's own rules decide the folders (agentwatch's part). Before each start of a profile's Chrome the service writes the shared profile's keys into the profile's `Default/Preferences`: the downloads folder, no password saving, no leak check, no autofill, and the receiver's incognito access and access to local files (the ops of stage 1b part 2, above). It writes `history.saving_disabled` only into the profile `jobs` (the jobs profile, below).",
  "The Chrome and its display. A profile's Chrome runs the same binary as the shared profile's (the tools folder's Google Chrome copy, or the Chromium of `chrome_bin`), with the same arguments, the same refused switches of `chrome_args`, and `--user-data-dir=<state>/profiles/<key>/profile`. On Linux each running profile has an Xvfb of its own, on a free display of the unit's range, with an X auth file of its own. The service starts that Xvfb with the profile's Chrome and stops it after that Chrome's stop. So each profile has its own X pointer and clipboard (C11, the repo profiles). The external extensions file installs the receiver in each profile, and each start waits up to 30 s for the receiver's hello on the profile's link (the agent package, above).",
  "The link. Each profile has a native link of its own, as the blanket profile's second link. Before each start the service writes the host manifest of `sh.agentwatch.browser` into `<state>/profiles/<key>/profile/NativeMessagingHosts/`; it names the wrapper `agent-browser-host-<key>` in the state folder, which gives the shim that profile's socket. The socket is `link-<key>.sock` in the folder of `link.sock`, with mode 0600. When its path would be longer than 103 bytes, its name is `link-`, the first 16 hex digits of the SHA-256 of the key, and `.sock`. The link admits only a shim whose parent is that profile's Chrome, by pid, start time and `--user-data-dir`. So the service knows a link's profile from its socket and from kernel facts, never from the receiver.",
  "The model. Each profile has a model of its own, whose bridge goes on that profile's link, with its own readiness, tab map, input lock and fail-closed watch. The service sends each profile's `set_scopes` only on that profile's link: it names only that profile's scopes, each with `\"*\"`, in the shape of C4's change for repo profiles (C11, the repo profiles): `lists` `{}`, `default` `null`, `operator` `\"*\"` and the box's own names in `exclude`. The profile `jobs` keeps the shape of stage 1c, with each job's scope and its kind's list (the jobs profile, below). `session_ended` closes the scope's tabs in its profile, and the recording lease closes the connections of every other scope in every profile. The file of ended scopes stays as stage 1c says; the lists, the list copies, the prompts and the dismissals follow the access (above).",
  "The start and the stop by use. The rules of the start and the stop by use (above) hold for each profile's Chrome on its own. A use of a scope starts only its profile's Chrome and that Chrome's Xvfb. Each profile's Chrome stops by use after `idle_stop_minutes` with no use of its own, with the `stopped` reason `idle`, and its folder stays. The start hold, `enabled: false`, a failed start's 503 and its 10 s, and the fail-closed watch's stop and its 60 s are each profile's own. The start needs no site: a scope of a profile has the list `\"*\"` (the access, above). An operator's send is no use: a profile whose Chrome starts only for a send stops again after it (the send, below). After a crash of a profile's Chrome only that profile's connections end (C11). No supervisor starts that Chrome again: `stopped` goes out with the reason `exit`, and the next use starts it.",
  "The cap. At most `max_profiles` profile Chromes run at once, and a profile whose start runs counts. The copy's Chrome (the seed, below) does not count. A start at the cap first stops the running profile that has no use now and whose last use is the oldest (`stopped` with the reason `cap`), then starts. A job that runs is a use of `jobs`, so the cap never stops the Chrome of `jobs` during a job. When each running profile has a use, the start does not happen: each request that waits for it gets the cap's refusal at once, a 503 with `Retry-After: 60` (C11, the repo profiles): `The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.` The refusal is no use. `operator_text` gets the sentence \"The agent browser did not start the profile <key>: <count> profiles ran, each in use, and browser.max_profiles is <max>.\" until that profile's next start, or the next `config` that changes the way. A `config` with a lower cap stops the running profiles that have no use, the oldest last use first, until their count is at the cap (the reason `cap`). A profile in use runs on, and no start comes while the count is at or over the cap with each profile in use.",
  "The seed's hosts. `config` takes `seed_hosts` as data, `{\"<key>\":[\"<host>\",...]}`: the hosts that the daemon names for each profile's copy (its policy: the daemon's part, below). Each `config` replaces the last `seed_hosts`, and a `config` with no such key names no host. A key is a profile's key (the profile of a scope, above, or `jobs`), and its value is a list of 1 to 64 hosts, each in the form of a list's entry (C5) and each once. A key or a value that breaks this names no host for that key, a `seed_hosts` that is no object names none at all, and the service logs each such key (never a host). The service reads the entry of a profile at its first start (the seed, below), so an entry that changes later moves no cookie. A service that runs the shared profile reads no `seed_hosts`.",
  "The cookie rule. A cookie goes into a profile by its copy only when Chrome would send it to a host of the profile's entry in `seed_hosts` or to a host under one (RFC 6265's domain-match): a host-only cookie whose host is such a host, and a domain cookie whose domain is such a host or a parent domain of a named host. A send has no such filter (the send, below).",
  "The seed. A profile's first start is a start while its folder has no `seed.json` (below). At the first start of a profile the service copies cookies into it from the shared profile: only the cookies that the cookie rule (above) lets into the profile. A profile with no entry in `seed_hosts` gets no copy: its Chrome starts with no copy, and its `seed.json` says `none`. The copy reads them before the profile's own Chrome starts, through the shared profile's model (`Storage.getCookies` on a tab session of its own; the receiver has no export op, C4), on the copy's Chrome: the shared profile's Chrome on the unit's Xvfb, which the service starts for the copy only and stops after it. No scope uses the copy's Chrome, it sends no event, and the service writes nothing into the shared profile's Preferences for it. The copy writes the cookies through the new profile's receiver `import` (C4), before the profile's `set_scopes`. The copies of several profiles run one at a time through the copy's Chrome. A copy has at most 30 s, and a copy that does not end in that time fails. A failed copy is no failed start: the profile starts empty, because the service then clears its cookies (`Storage.clearCookies` through the profile's model) before its `set_scopes`. A request that waits for a first start waits for the copy and the start together, within the 60 s of the start at a use (C11); a request that waits past them gets 503 `The agent browser could not get ready: the first use of this repo's browser takes more than 60 s; connect again in a minute.`, and the copy and the start go on for the next request. The copy takes no site storage (`localStorage`, IndexedDB): a site that keeps its sign-in there needs the operator's send again. The service makes the copy itself, as the box's user: the daemon and the root gateway never read a profile. The service keeps the result in `<state>/profiles/<key>/seed.json` (mode 0600; never a cookie's name or value) for each of `done`, `failed` and `none`. So the result outlives a restart of the service, and no profile gets a copy twice.",
  "The removal of the shared profile. The op `shared_profile_remove` has no field and is an operator act: any other kind gets `not the operator`. Only a service whose hello has the feature has it, so it is apart from the requests' table, as `send_profiles` is. The daemon sends it at the operator's \"Remove the old shared profile\" (the daemon's part, below). The service removes the shared profile's folder, `<state>/profile`, with its cookies, site storage and history; the daemon and the root gateway never touch a profile's folder. A copy and a start of the shared profile's Chrome see the whole folder or none of it: one that comes during the removal waits for its end. The service refuses the op while the copy of a seed runs, with `The shared profile was not removed: a repo's browser copies its first cookies from it now; try again in a minute.`, and while the shared profile's Chrome runs for another reason (a use while the service runs the shared profile, or a Chrome of the old way that the switch has not stopped yet), with `The shared profile was not removed: its Chrome runs now; try again when it has stopped.` The service first moves the folder aside, to `<state>/profile.removed-<pid>-<ms>`, then deletes it, so a copy or a start sees the whole folder or none. A removal that fails before the move answers the refusal `The shared profile was not removed: <reason>.`, with its cause (for example `EACCES`), and the folder stays whole. A delete that fails after the move answers the refusal `The shared profile's old data was not all deleted: <reason>; the service deletes it at its next start or the next removal.`: the shared profile is gone (a later start of its Chrome gets a fresh folder), and each later `shared_profile_remove` and each start of the service delete each such folder. `data`: `{}` when the folder and each such folder are gone, also when the folder is not there. After the removal later seeds copy nothing: a profile's first start writes `seed.json` `none` (the status's `seed`: the shared profile has no folder). And `max_profiles` `null` (the way back) then runs a fresh, empty shared profile: its Chrome makes the folder new at its next start, with no sign-in.",
  "The status. With the feature, each `status` has the keys `max_profiles` and `profiles` (the data of the reads, above). `max_profiles` is the cap in force, or `null` while the service runs the shared profile. `profiles` is `null` while the service runs the shared profile, else a list of rows, one for each profile that has a folder, a live scope or a running Chrome, in the order of their keys: `{\"key\",\"repo\",\"state\",\"agent_text\",\"pid\",\"display\",\"scopes\",\"last_use\",\"last_stop\",\"hold_off_until\",\"seed\",\"receiver_off\",\"cookie_loss\"}`.",
  "`key` is the profile's key. `repo` is the lowercase `owner/repo` of its list (the list file's `repo`, else a live session's), or `null` (`no-repo`, `jobs`, and a profile whose repo the service cannot tell).",
  "`state` is `stopped` (no Chrome runs on the profile), `starting` (a start runs, with its copy), `ready` (its Chrome and its Xvfb run) or `failed` (its last start failed, or its fail-closed watch stopped it; until its next start).",
  "`agent_text` is the text of the row's state for an agent: `The agent browser is not running; it gets ready when an agent uses it.` for `stopped`, `The agent browser is getting ready; try again in a few seconds.` for `starting`, `The agent browser is ready.` for `ready`, and `The agent browser of this repo could not get ready; the next use tries again.` for `failed`. The daemon gives an agent this text with its row.",
  "`pid` is the pid of the profile's Chrome, and `display` the number of its X display (for example `101`). Each is `null` while that does not run. agentwatch's live view and recording take the profile's display.",
  "`scopes` holds the profile's live local scopes, in the order of `sessions`, and for `jobs` the scope of a job that runs.",
  "`last_use` is the time of the last use of the profile's scopes in UTC, ISO 8601 in the form of `last_stop`'s `at`, or `null` with no use since the service's start. `last_stop` is `null`, or the `{\"reason\",\"at\",\"by\"}` of the profile's last `stopped` event, as the top-level `last_stop`.",
  HOLD_OFF_ROW,
  "`seed` is `{\"state\",\"hosts\"}`. `state` is `none` (no copy ran: the profile has not started yet, the shared profile has no folder, or `seed_hosts` named no host for it), `done` or `failed`. With `done`, `hosts` holds the hosts of its entry in `seed_hosts` whose cookies the copy wrote (at least one cookie each); with `failed`, the hosts that it was to copy; with `none`, it is `[]`.",
  "`receiver_off` is `null`, or the `{\"reason\",\"reasons\",\"chrome_pid\",\"at\"}` of the latest off read of the profile, by the rules of the top-level `receiver_off` for that profile's Chrome. So a daemon that missed the event sees the state at its connect.",
  "`cookie_loss` is the profile's list of `{\"domain\",\"at\",\"imported\"}`, `[]` when it has none, by the rules of the top-level `cookie_loss` for that profile: the service counts the cookies of each domain that a send or the sign-in act's move put into the profile, in that profile's cookie file, and it keeps the record in `<state>/profiles/<key>/sign-in-cookies.json`. `operator_text` gets the sentence \"The profile <key> has no cookie of the sign-in for <domain> any more (sent at <imported>, found at <at>): send that sign-in again.\" for each item, by the same rules.",
  "With repo profiles the top-level `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`: the rows hold them. `sign-in-cookies.json` of the state folder stays the shared profile's. `chrome_kind`, `chrome_version` and `update` stay the box's: one Chrome copy serves every profile. `extension_version` is the version of the agent package that the service gives each profile's Chrome, or `null` (a Chromium of `chrome_bin`). `state` is `ready` while the service takes uses (the last `config` has `enabled` `true` and `control` not `false`), `failed closed` for a cause of the whole box, else `off`; each row gives its own Chrome's state. A cause of the whole box is one that no start of a profile mends: the folder `<state>/profiles/` cannot be made, or it is not the service user's with mode 0700; or the folder of `link.sock` takes no new socket. While it holds, no profile starts, a use gets the 503 of a failed start with the cause, `agent_text` is `The agent browser is not running: it cannot keep the repos' browsers apart now, so it closed for safety.`, and `operator_text` names the cause.",
  "`operator_text` gets the sentence \"The last start of the profile <key> failed: <reason>.\" for each profile whose last start failed, until that profile's next start, or the next `config` that changes the way.",
  "The daemon gives an agent's `status` only the row whose `scopes` hold the agent's scope (no row for a scope with no profile), with that row's `agent_text`, never another repo's key, scopes or last use. Only the operator's view gets the whole list (the daemon's part, below).",
  "The events. With repo profiles the events `ready`, `stopped`, `chrome` and `receiver_off` have one more field, `profile`: the profile's key. Each profile's Chrome sends its own events by the rules of the events (the ops of stage 1b part 1, above): one `ready` at each start, with its `chrome_pid`, and its own `stopped`, `chrome` and `receiver_off`. The daemon's memory guard follows each profile's pid from them. `stopped` has three more reasons there: `cap` (the cap, above), `exit` (the profile's Chrome ended with no stop of the service: a crash, or a kill by the daemon's memory guard) and `failed_closed` (a cause of the whole box stopped it; the next use after the cause is gone starts it again). Neither `cap` nor `exit` is a fault: the next use starts that profile again. The box's failed closed state sends the event `failed_closed` (the events table, below). A profile's `stopped` with `failed_closed` is no notice of its own: the box's `failed_closed` `on` is the one notice. The daemon's `stop` sends a `stopped` with the reason `stop` for each profile whose Chrome it stopped. The copy's Chrome sends no event.",
  "The send. With repo profiles `import` takes the optional field `profiles` (the field rules, above): the keys of the profiles that the send goes to, which the operator chose on the Browser pane. With no `profiles`, the send goes to the profiles that `send_profiles` gives for the payload's `domain` (the receivers of a send, below). The service checks the payload once (C2, and the box's own sign-in cookies), then imports it into each profile in turn: in the order of `profiles`, else in the order of the keys, one import at a time, each with the waits and the texts of stage 1c. Each profile's import takes all the cookies of the payload (C2: one domain), with no filter. A profile whose Chrome does not run starts for its import (with its copy at its first start), also under the start hold, and stops again after it (the `stopped` reason `idle`) unless a scope of it took a use meanwhile: the send is no use. A start that the cap refuses fails that profile's import with `The sign-in for <domain> was not sent: the agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.`, and the send goes on. A key that is no profile's key (a repo's list name, `no-repo`, or `jobs` while triggered jobs are on: the profile of a scope, above) gets `The sign-in for <domain> was not sent: the agent browser has no profile of that name.` A key whose profile has no folder yet must also be one that the daemon names: the profile of a session of the last `set_sessions`, a key of the last `seed_hosts`, or `jobs`. Each other such key gets the same text, and the service makes no folder for it. A named key needs no live session. Its profile then starts for the send in this order: the copy by its entry of `seed_hosts` (the seed, above), the start of its Chrome, then the import. A trap for the daemon: a profile's first start writes `seed.json` also with no entry in `seed_hosts` (`none`), also a first start for a send, and no later entry moves a cookie into that profile. So the daemon puts `seed_hosts` into the `config` that switches to repo profiles (each `config` replaces it), never only into a later one. With no profile to send to, the answer is the error `The sign-in for <domain> was not sent: no repo has a stored sign-in for this site; pick the repos that get it.` `data`: `{\"profiles\":[...]}`, one item for each profile in that order: `{\"key\",\"ok\":true,\"data\":{...}}` with the counts of C4's `import`, or `{\"key\",\"ok\":false,\"error\":\"<text>\"}` with the send's text of that profile's failure. When an item has `ok` `false` or its counts hold errors, the `error` event goes out once, before the answer line: its `counts` has the number of the failed profiles and of the errors of the counts. The service never sends the import to the blanket Chrome. A service that runs the shared profile ignores `profiles` and answers as stage 1c says.",
  "The receivers of a send. The op `send_profiles` has the field `domain` (the field rules, above) and takes any kind: it is a read, as `lists_get` is. The daemon asks it only for the operator's pane (the send on the Browser pane), never for an agent or a caller with the API token, because its answer names other repos' keys; the daemon enforces this rule, and the service takes any kind. Only a service whose hello has the feature has it, so it is apart from the requests' table, as the card payments' ops are. It answers `{\"profiles\":[\"<key>\",...]}`, in the order of the keys: each profile with a granted sign-in for `domain` (the grant, below), that is each key that the `repos` of an approved record of the last `sign_ins` holds, when a host of that record (of its `origin` or of an origin of its `send_to`) domain-matches `domain` (RFC 6265: the host is `domain`, or it ends with `.` and `domain`). It counts only a record whose seal opened. While the store is open the service opens each record of each `sign_ins` (and of the last one at an unlock), keeps none of its values, and keeps in memory the `id`, the `gen` and the plain fields of each record that opened, and of each record that it seals itself. A record of the last `sign_ins` counts only while that kept set holds its `id` and its `gen` with the same plain fields. While the store is not open the service uses the kept set, and with no kept set (no opening since the service's start) it answers `[]`. A removed `id`, and a `gen` lower than the highest that the service saw for that `id`, never count. So a record file that a program changed counts for no profile, also while the store is locked. A record that breaks its shape, and a key of `repos` that is no repo's list name and not `no-repo`, count for no profile. With no such profile it answers `{\"profiles\":[]}`, and the daemon's pane makes the operator pick the receivers (the daemon's part, below). An `import` with that `domain` and no `profiles` goes to this set. While the service runs the shared profile it answers `{\"profiles\":null}`.",
  "The grant (the design, 11.2). A stored sign-in's `repos` (the stored sign-ins, above) names the profiles whose scopes may use it: a list of keys, each a repo's list name (it holds a `.`, or it is `r-` and 16 hex digits) or `no-repo`. `null` and `[]` name no repo. A service whose hello lists `repo_profiles` reads `repos` in the `record` of `sign_in_seal`, `sign_in_reseal`, `sign_in_fix` and `sign_in_agent_seal`: absent, `null`, or a list of at most 256 such keys, each once; else the rules of `record` give the field `repos`. It seals the keys sorted, and a list with no key as `null`.",
  "The seal in both ways (the design, 11.2: \"Both modes\"). A service whose hello lists `repo_profiles` seals `repos` by these rules while it runs repo profiles and while it runs the shared profile, and only repo profiles read it (the use, below). So the operator's grant card can run before the switch, no stored sign-in stops at the switch, and a way back and a later switch keep each grant. `sign_in_seal` with `kind: operator` seals the `repos` of `record` (`null` for a `record` with no field `repos`). An offer seals `null`. `sign_in_reseal` seals the `repos` of `record`, or the open record's own `repos` for a `record` with no field `repos`: so the operator's approval of an offer sets its grant, and a `repos` of `null` or `[]` takes each repo off the record (a revoke to no repo). A field fix seals the record's own `repos`, and a fix that changes them gets `this change needs the operator's approval`, as before. An agent's seal seals `[<key>]`, the key of the calling session's profile (the profile of a scope, above, in both ways), whatever the request holds.",
  "The use. With repo profiles each use of a stored sign-in also needs the key of the scope's profile in the record's `repos`: the sign-in act and type_secret (C11: the plain field at check 2, and the seal, which binds it, at the record's opening), an agent's list of its sign-ins (C11's `AgentBrowser.signIns`), and a field fix, where the grant takes the place of the list of a fix, with the same text. A record that is not granted to the scope's profile gets the texts of a record whose host the scope's list does not cover. The other checks of a use stay, with the scope's list `\"*\"` (the access, above): type_secret's rule of the frames (the record's `origin` or an origin of its `send_to`) and the act's own window. An agent's seal checks the list `\"*\"`, so each host of the blanket class passes, and its other checks stay. A scope of `unread-repo` has no key: it uses no stored sign-in, and its agent's seal gets `the session's list does not cover the stored sign-in's host`. In the shared profile each rule of a use stays as the stored sign-ins say.",
  "The seal binds `repos` (a plain field of its additional data), so a record file whose `repos` a program changed does not open, and no record file that an agent writes grants a repo. A limit: each record that a service without the feature sealed has `repos` `null`, so no repo uses it until the operator grants it (the daemon's grant card, which can run before the switch: the daemon's part, below). The service grants nothing on its own.",
  "The jobs profile. With `--triggered-jobs` the triggered jobs run in the profile `jobs` (the jobs profile of their contract): a job's scope goes to that profile's model, its copy takes the hosts of the entry `jobs` of `seed_hosts`, a send reaches it when the operator names it in `profiles` (no grant names `jobs`), and its Chrome counts to the cap. The write of `history.saving_disabled` (the agent profile's history while triggered jobs are on, above) goes only into the profile `jobs`, before each start of its Chrome. The service writes no history key into another profile, so each repo profile keeps the operator's history setting. The kept value of `<state>/history-pref.json` stays the shared profile's, and its rule applies only at a start of the shared profile's Chrome while the service runs the shared profile. The rule of the session files and the HTTP cache (the agent profile's session files and HTTP cache after a triggered job, above) holds for the profile `jobs`, with `<state>/sessions-mark-jobs.json`: after each stop of its Chrome, at its end by itself (after its helpers, at most 2 s), right before each spawn of its Chrome, in the sweep at the service's start, and at the end of `agent-browser service stop --all`. A link at `<state>/profiles` or at `<state>/profiles/jobs` is never followed: the removal fails with `ENOTDIR`, and the mark stays. While a process on the profile holds the files after an end, the service writes `profile jobs: a process still runs on the profile after its Chrome's end, so its session files and HTTP cache stay; the service tries again every 5 s` once for that end; a removal that fails writes the agent profile's failure line with `profile jobs:` in place of `unit:`, once for that end. After either, the service tries every 5 s, but not while a start of its Chrome runs, until the removal, a start whose Chrome passes the start's settle check, the service's stop, or a failed start of the service. Each start of its Chrome tries once right before its spawn; when the files stay, the retry stays on, so a start whose Chrome does not run keeps it.",
  "The remote items. Until part 3 of the design (a repo's profile that travels to another box), a `remote` item of `set_sessions` gets no browser while repo profiles run. At the switch to repo profiles each live remote scope ends as a dropped remote item ends (the file of ended scopes first, C4's rule 2; `end_scope`; its MCP sessions end), and `operator_text` gets the sentence \"The session <scope> of another box gets no agent browser on this box while each repo has a browser of its own.\" for each such item. From then on the service keeps no `remote` item: no scope, no list, no MCP session and no folder. `status`'s `remote` holds none, and each later item gets the same sentence. The daemon sends `\"remote\":[]` while it sends `max_profiles`. The remote MCP path answers such a scope as a remote scope that the last `set_sessions` does not list (C11). This rule leaves the scope of a triggered job (`jobs/<kind>`) and its own remote admission as they are (the jobs profile, above).",
  "A scope's move. A `set_sessions` that gives a live scope another profile (its repo changed, for example from `no-repo` to its repo when its launch folder became a repo) moves it. The old profile's next `set_scopes` and allowlist line leave the scope out, so its tabs there close (the sweep, C4) and its connections there close (C11, the repo profiles). Its MCP sessions stay, and its next use goes to its new profile. A scope that moves to `unread-repo` has no profile from then on.",
  "The blanket scope. With repo profiles no session has a blanket scope (the design, 11.9, O8): the service reads an item's `\"blanket\": true` as no such field, and the scope uses its repo's profile, with any site of the blanket class (the access, above). The blanket Chrome serves the shared profile only: the switch to repo profiles stops it with each Chrome of the old way, and after the switch back the blanket scope's next use starts it. The daemon sends no `\"blanket\"` field and no full browsing while it sends a cap (the daemon's part, below).",
  "The stops. The daemon's `stop`, `enabled: false`, the switch, a move to a new Google Chrome copy and the service's own stop stop every profile's Chrome and its Xvfb; the folders stay. A fail-closed stop of one profile's Chrome stops only that Chrome. `start` starts no profile: it changes nothing and answers the error `With per-repo profiles a repo's browser starts at its sessions' use; start starts none.` Each profile's Chrome starts at a use of its scopes. A newer Google Chrome copy moves when no profile's Chrome runs, and the move after the idle hour stays the floor. A repo profile's Xvfb runs with `-auth <state>/profiles/<key>/xauth` and its Chrome with `--user-data-dir=<state>/profiles/<key>/profile`; the service's start stops each such process and adopts none. `agent-browser service stop --all` stops them too. A limit: an older service (a rollback of this service) does not know `<state>/profiles/`, so it does not stop a profile's Chrome that a crash left running, and it leaves the folders; agentwatch's uninstall handles `<state>/profiles/` (the daemon's part, below). Another limit of a rollback: an older service opens a granted record (it reads `repos` and ignores it), but its seal, reseal or field fix seals `repos` `null`, so a grant is lost at an older service's next seal of that record.",
  "The session cookies across a stop. Chrome drops a profile's session cookies (the cookies with no expiry) at each stop of its Chrome, and some sites keep a sign-in only in them. So before each stop of a repo profile's Chrome by the service (by use, also the stop after a send, the cap, a newer version, the switch, `enabled: false`, the daemon's `stop`, a cause of the whole box and the end of a program) while that Chrome runs and its link is up, the service reads that Chrome's cookies through the profile's model (`Storage.getCookies` on a tab session of its own, as the seed reads) and keeps each with `session` `true`. The read has at most 2 s, 8 s on a Mac. A read that fails or runs out, a stop with no link (the fail-closed watch's) and a stop before the start's set (below) keep the set that the service kept before, and the stop goes on. The service keeps the set in its memory only, by the profile's key: never in a file, in a log line (counts only), in a status row or in an event. At the profile's next start that starts its Chrome, after the receiver's hello and before the profile's `set_scopes` (so before its first use and before the import of a send), the service sets them again with `Storage.setCookies` (at most 5 s, 10 s on a Mac), and it forgets them when that start is ready. A set that runs out holds the start until Chrome answers it, at most 10 s more, so it does not land after the `set_scopes` or an import; past that cap the start goes on. With a receiver whose hello lists `session_cookies` (C4) the read and the set use its ops `session_cookies_read` and `session_cookies_set` instead, with no window; the receiver runs the requests of channel main one at a time, so a set that runs out still ends in Chrome before the `set_scopes` or an import. With an older receiver they use the tab session of its own (a fetch window, minimized on a Mac). A send's import then replaces the cookies of its domain as before. The service's own stop, a crash of the profile's Chrome, a start of the profile for a travel's export or import, and the profile's removal (`program_remove`) lose the set in memory: the next start sets none from memory (the cookies on disk stay: below). A travel's own Chrome and the blanket Chrome keep none, and neither does the profile `jobs`: its read would open the copy's minimized window at each stop of a jobs Chrome, and a job's pages run in a private window of their own. On disk (for programs the operator's request of 2026-12-16; for repo profiles the operator's answer of 2026-12-16: on disk, for repo profiles and programs, so that nothing is lost). While the profile's receiver's hello lists `cookies_keep` (C4, the receiver 0.3.30), the service also writes the session cookies of a repo profile (a repo's key or `no-repo`) and of a program's profile into the profile's own cookie store as persistent cookies, so that Chrome keeps them on disk. A repo profile writes each of them except the box's own cookies (the import's rule: each cookie whose name is one of `box.cookie_names` or starts with `agentwatch`, and each cookie that a box host would get). A program's profile writes only while an item of the last `set_sessions` has its key with `sign_in` `seed` or `send` (the programs, below), and only the cookies that a host of the item gets by the seed's cookie rule (above), also without the box's own cookies. The shared profile of the one-profile way (`<state>/profile`) writes as a repo profile does while the hello of its receiver on the main link lists `cookies_keep`: each of its session cookies and each cookie with one of the service's own ends, except the box's own cookies (the shared profile's write, below). The profile `jobs`, a travel's own Chrome, a start of a profile for a travel's export or import, the blanket Chrome and the shared profile's Chrome for a repo profile's copy (the seed, above) get no write, as before. The write reads with `session_cookies_read` and `ends` (at most 2 s, 8 s on a Mac) and sets each cookie of the read that it writes with `session_cookies_set` and `expires` = today's end (at most 5 s, 10 s on a Mac). The end of a write is the start of the current UTC day + 31 days + 0.5 s: the half second marks the service's own ends, because an HTTP `Expires` date has whole seconds (C4, the field `ends`). `ends` holds the ends that the writes of the last 31 days gave (the starts of today and of the 30 days before, each + 31 days + 0.5 s, each at least 60 s ahead), so the read also gives back each cookie that an earlier write made persistent, and the write gives it today's end: a cookie that the service wrote ends 30 to 31 days after its last write. No other persistent cookie reaches the service. The write runs after the answer of each import into the profile (a send's import, and the seed's copy), before each stop of its Chrome (with the read above), at the service's own stop, and every 10 minutes while its Chrome runs and its link is up, but not while the start's set is still due. The send's answer waits for its write: at most 7 s more, 18 s on a Mac, and more while another write of that profile runs. A write that fails or runs out writes a log line, and the next write tries again. One lock of each profile orders its writes (each read with its set), the removals of the hosts that leave a program (below) and the imports of a send, so no removal and no import lands between a write's read and its set, and the write reads the item's hosts again after its read. At the end of a program (a `set_sessions` that leaves its item out) the write before that stop uses the hosts and the `sign_in` of the last item. The memory keep above stays as the fallback. The start's set gives each kept cookie that a write would write today's end too, so it never turns a stored cookie back into a session cookie, and in a program's profile it sets only the kept cookies that a host of the item gets. At the service's own stop the writes of all profiles and of the shared profile run first, together, before any Chrome stops (also before the blanket Chrome's stop), with at most 2 s in all, 8 s on a Mac; then the stops run as before. The stop of each Chrome has at most 5 s after its SIGTERM and 2 s after a SIGKILL, and the profiles stop together. So on Linux the service's stop takes at most 2 s + 7 s = 9 s of the 10 s that its unit gives it (`TimeoutStopSec=10`), and on the Mac at most 8 s + 7 s = 15 s of the 20 s that launchd gives it (launchd's default `ExitTimeOut`: the job's plist sets none); with repo profiles the blanket Chrome does not run, and in the one-profile way only the blanket Chrome stops after the writes (the shared profile's Chrome stays). The shared profile's write (the one-profile way; the operator's answer of 2026-12-16: nothing is lost). It runs after the answer of each send's import into the shared profile (the op `import` while the service runs the shared profile: the answer waits for the write, at most 7 s more, 18 s on a Mac, and more while another write of the shared profile runs); before each stop of its Chrome by the service while that Chrome runs and its link is up (the stop by use, the daemon's `stop`, `enabled: false`, the switch to repo profiles, and the stop of a move: to a newer Google Chrome copy and its way back, of the agent extension, and on the Mac to a newer version of the operator's Chrome), but not before the fail-closed watch's stop, which stops at once as before and does not wait for the lock (as a repo profile's stop with no link; the 10 minute turn bounds what it loses); every 10 minutes while its Chrome runs and its link is up; and at the service's own stop, together with the profiles' writes and within the same bound (above). The service's own stop leaves the shared profile's Chrome running for the next owner (it runs detached), and the write still runs, so a reboot after it finds the newest cookies on disk. The write before a stop runs under the unit's lock while the Chrome still runs, so no start comes between the write and the stop. The stop waits for the shared profile's lock (below) at most 7 s, 18 s on a Mac, while a send's import or another write holds it; when the lock does not come in that time, the stop goes on with no write and writes a log line, and an import that still runs then fails as before. With the lock, the write has its own bound: at most 7 s more, 18 s on a Mac. One lock orders the shared profile's writes (each read with its set), the imports of a send and the sign-in act's moves into it, so no import lands between a write's read and its set. A write that fails or runs out writes a log line (counts only), and the next write tries again; a write never fails a send or a stop. The shared profile keeps no set in memory: the write before each stop puts its session cookies on disk. With no write (a hello with no `cookies_keep`, no box known yet, a stop with no link, the fail-closed watch's stop, a stop whose wait for the lock ran out, a crash, the Mac's end, or a service that no longer owns the Chrome unit) its session cookies still end with its Chrome. On the Mac the shared profile's Chrome is the service's own instance of the operator's Google Chrome.app on `<state>/profile`, with the receiver that the operator loaded unpacked, so it writes too, with the Mac's bounds. The limits. Chrome writes cookie changes into the profile's cookie file in batches (on Linux 20 s to 40 s after the change, measured: `cookie_loss`, above), so a crash of Chrome or of the box in that time loses the newest write. A tab's `sessionStorage` still ends with its tab. A repo whose access the operator turns off keeps its folder with its cookies, as it keeps its persistent cookies today. No log line, answer, status row or event holds a cookie's name or value (counts only), and no file of the service holds one: the profile's own Chrome cookie store does. The hosts that leave a program (programs only). The service keeps `<state>/profiles/<key>/program-hosts.json` (mode 0600, `{\"hosts\":[\"<host>\",...]}`): the item's hosts that it applied last, never a cookie. A missing file counts as no hosts, and for this rule an item whose `sign_in` is `none` has no hosts. At each `set_sessions` that names the item, while the receiver's hello lists `cookies_keep`, each host of the file that no host of the item covers is dropped. The service sends `cookies_remove` (C4) with the dropped hosts as `hosts` and the item's hosts as `keep` at once when the profile's Chrome runs and its link is up, else at its next start, after the receiver's hello and before its `set_scopes`. The receiver removes each cookie, session or persistent, that a dropped host gets by the cookie rule and that no host of `keep` gets, also a parent domain's cookie such as `.labs.example` for the host `app.labs.example` (the cookies that the write keeps), and the service drops them from the set in memory too. The service writes the item's hosts into the file only after a `cookies_remove` that answered with `failed` 0, or when no host was dropped. A removal that fails, that gets no answer in 15 s (20 s on a Mac) or whose `failed` is above 0 leaves the file as it is, with a log line of the counts, and the next `set_sessions` or start sends it again. A file that the service cannot read or parse: the service logs it, removes nothing, and writes the item's hosts into it (the decided choice). The cookies of a host that left the item before the damage then get no new end from a write, so they end within 31 days. The file's write never makes the profile's folder, so a removal that still waits when `program_remove` deletes the folder writes no file, and the waiting steps of a closed profile do nothing. A host leaves an item only by the operator's new Allow (agentwatch's replace of the binding), so this runs rarely. The removal of the program (`program_remove`) deletes the folder with its cookies, as above. The protection of the stored cookies (repo profiles, the shared profile and programs). On Linux the agent Chrome, also the shared profile's, runs with `--password-store=basic`, so Chrome encrypts the stored cookies with its fixed key, and any process of the same OS user can read them. On the Mac the agent Chrome is the operator's Google Chrome.app (the shared profile's Chrome is the service's own instance of it), and the service adds no `--use-mock-keychain` (the config's `chrome_args` could add it), so the key is the item \"Chrome Safe Storage\" of the user's login keychain, the same key as the operator's own Chrome: another program of the same user gets it only through the keychain's access prompt or by code inside Chrome, and with automatic login the keychain opens at boot.",
  "The daemon's part (agentwatch's work, not in this repository): `browser.max_profiles` (an integer; the default 6 on Linux), sent in `config` only to a service whose hello lists `repo_profiles`, with `null` as the way back, and `\"remote\":[]` while it sends a cap; the access switch of each repo and of `no-repo` (off by default, the operator's act only, behind the password login), with no item in `set_sessions` for a session of a repo with access off, the roots of each session that it leaves out of `set_sessions` in `context_roots` (the access, above), and a turn-off that leaves that repo's live sessions out of `set_sessions`, never in a `session_ended` (the access, above); no `\"blanket\"` field, no full browsing, no list editor and no blocked-site prompt while it sends a cap; `seed_hosts` by its own policy (the design's migration at the switch, 11.8, is a proposal that waits for the operator's OK); the grant on the Browser pane: each stored sign-in's `repos`, sealed by the operator's `sign_in_seal` or `sign_in_reseal` and sent only to a service whose hello lists `repo_profiles`, with one grant card, which can run before the switch (the seal in both ways, the grant, above; no record that a service without the feature sealed has a grant), and the new `repos` on the approval of a field fix that changes them; the Browser pane's Profiles table for the operator (the repo, the state, the scopes, the last use, and the copy's result with its hosts); an agent's `status` with its own row only; the send's receiving profiles on the pane from `send_profiles`, with an untick and, when it gives `[]`, the operator's pick, sent as `profiles`, and a result for each profile; `send_profiles` only for the operator's pane (the receivers of a send, above); \"Remove the old shared profile\" behind the password login and a confirm, which sends `shared_profile_remove` (the removal of the shared profile, above); the memory guard on each profile's pid; the live view and the recording on the profile's display; the CLI shows the cap's text as it comes, with no retry loop; the uninstall stops each Chrome on `<state>/profiles/` and handles its folders.",
  "The vectors. `test/vectors/control.json` has `repoProfiles`, which `test/vectors/gen-repo-profiles.mjs` writes: the feature, the caps of `max_profiles` from each way, the entries of `seed_hosts` after a `config`, the lines of one connection of a service whose hello lists the feature and that has no profile folder (each with the keys of this part of the status after it), the rows of `profiles` in each form, the sends with the grants in force (each record of them stands for a record whose seal opened while the store was open, except a record that breaks its shape), their receivers and answers, the answers of `send_profiles` by the grants, the events, the bad requests (among them a `profiles` of 257 keys), the lines of `shared_profile_remove` with its kinds and its texts, and the fake's two made-up profiles with its lines (the fake service, below): among them the grant's seals in repo profiles and in the shared way (a list of 256 keys and one of 257, the sorted seal, `[]` and `null` as `null`, a reseal with no field `repos`, an offer's approval, the field fix with the grant, an agent's seal of a host off the session's list, and the refusal of a scope of `unread-repo`), the kept set of `send_profiles` while the store is locked, and a first start with its entry of `seed_hosts`. Each pane's seal of the fake's lines is the seal of the line of the stored sign-ins' vectors whose binding it has, so its binding holds. The generator also gives the fake's hello the feature, and the status read `q1` the keys `max_profiles` and `profiles`.",
];
const REPO_CAP = "The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
const REPO_UNREAD = "The agent browser is not ready for a session whose repo cannot be read yet; try again in a minute.";
const REPO_PROXY_SWITCH = "the config's chrome_args hold --<switch>, which would take the repo's Chrome past its address proxy";
const REPO_SEND_CAP = "The sign-in for <domain> was not sent: the agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
const REPO_SEND_NO_PROFILE = "The sign-in for <domain> was not sent: the agent browser has no profile of that name.";
const REPO_SEND_NO_RECEIVER = "The sign-in for <domain> was not sent: no repo has a stored sign-in for this site; pick the repos that get it.";
const REPO_OP_CAP = "The agent browser did not start the profile <key>: <count> profiles ran, each in use, and browser.max_profiles is <max>.";
const REPO_OP_FAILED = "The last start of the profile <key> failed: <reason>.";
const REPO_OP_REMOTE = "The session <scope> of another box gets no agent browser on this box while each repo has a browser of its own.";
const REPO_START_NONE = "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.";
const REPO_FIRST_USE = "The agent browser could not get ready: the first use of this repo's browser takes more than 60 s; connect again in a minute.";
const REPO_ROW_FAILED = "The agent browser of this repo could not get ready; the next use tries again.";
const REPO_BOX_FAILED = "The agent browser is not running: it cannot keep the repos' browsers apart now, so it closed for safety.";
const REPO_OP_LOSS = "The profile <key> has no cookie of the sign-in for <domain> any more (sent at <imported>, found at <at>): send that sign-in again.";
const REPO_TEXT_OFF = "The agent browser is not running; it gets ready when an agent uses it.";
const REPO_TEXT_STARTING = "The agent browser is getting ready; try again in a few seconds.";
const REPO_TEXT_READY = "The agent browser is ready.";
const REPO_REMOVE_COPY = "The shared profile was not removed: a repo's browser copies its first cookies from it now; try again in a minute.";
const REPO_REMOVE_RUNS = "The shared profile was not removed: its Chrome runs now; try again when it has stopped.";
const REPO_REMOVE_FAILED = "The shared profile was not removed: <reason>.";
const REPO_REMOVE_LEFT = "The shared profile's old data was not all deleted: <reason>; the service deletes it at its next start or the next removal.";
const REPO_HELLO = "The feature name `repo_profiles` (the per-repo profiles design, part 1) joins that list too: the keys `max_profiles` and `seed_hosts` of `config`, the field `profiles` of `import`, the `repos` of a `record`, the keys `max_profiles` and `profiles` of `status`, the ops `send_profiles` and `shared_profile_remove` and the field `profile` of four events (the repo profiles, below). The service's hello has it on Linux only, and only in the hello on the control door, as `blanket_scope`.";
const REPO_FIELD_RULE = "`profiles` of `import` is optional, and only a service whose hello lists `repo_profiles` checks it (the repo profiles, below). It is a list of 1 to 256 strings, each once, and each matches C11's scope pattern: as many keys as a grant's `repos` may hold. The cap `max_profiles` bounds the Chromes that run at once, not the keys: the send imports into one profile at a time, and a start that the cap refuses fails only that profile's import. A `profiles` that breaks this makes the whole request a bad request.";
const REPO_DOMAIN_RULE = "`domain` of `send_profiles` follows C2's rule of a payload's `domain`: a host that the host rules give back as it is. Only a service whose hello lists `repo_profiles` has the op (the repo profiles, below).";
const REPO_ROW_CONFIG = "With the feature `repo_profiles`, `max_profiles` switches the service to a profile for each repo, and `seed_hosts` names the hosts of each profile's copy (the repo profiles, below).";
const REPO_ROW_IMPORT = "With repo profiles it takes the optional field `profiles`, imports into each profile, and answers one result for each profile (the repo profiles, below).";
const REPO_ROW_STATUS = "With the feature `repo_profiles`, the rows of the repo profiles (the repo profiles, below).";
const REPO_READS = "`status` gets the keys `max_profiles` and `profiles` (with the feature `repo_profiles` only): both `null` while the service runs the shared profile, else the cap in force and the rows of the repo profiles (the repo profiles, below). With repo profiles, `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`.";
const REPO_HISTORY = "With repo profiles the write goes only into the profile `jobs` (the repo profiles, below).";
const REPO_LINK = "With repo profiles each profile has a link of its own (the repo profiles, below).";
const REPO_EVENTS = "With repo profiles the events `ready`, `stopped`, `chrome` and `receiver_off` carry one more field, `profile`, and `stopped` has the reasons `cap`, `exit` and `failed_closed` too (the repo profiles, above).";
const REPO_SIGNINS_USE = "With repo profiles the grant (the repo profiles, below) decides the uses, the field fix and an agent's seal.";
const REPO_SIGNINS_SEAL = "A service whose hello lists `repo_profiles` seals `repos` by the grant (the repo profiles, below).";
const REPO_FAKE_HELLO = "Its hello also has the feature `repo_profiles` (the repo profiles, above), with the fake's own rules of it below.";
const REPO_FAKE = "Its repo profiles (the repo profiles, above). Its `config` takes `max_profiles` and `seed_hosts` by the service's rules, and its `status` gives `max_profiles` and `profiles`. With repo profiles its rows are the two made-up profiles of the vectors (`repoProfiles.fake`), with their scripted facts, a row for each profile that started since the fake's start (below), and a `stopped` row for each other profile of a session of its last `set_sessions`; the `scopes` of each row are that `set_sessions`'s, and the top-level `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`. Its `send_profiles` answers by the grants of the records of its last `sign_ins` and the kept set, as the service's: the fake opens no seal, so a record counts as opened when it came in a `sign_ins` while the fake's store was open (or was in the last one at an unlock), or from the fake's own seal, and it does not shut for its `gen` or its removed `id`. Its `import` answers one item for each receiver: C4's counts of all the payload's cookies, or the error of a key that is no profile's key, with the `error` event; it starts no Chrome, so the cap never refuses a send. Its `start` answers the error of `start` with repo profiles. Its `stop` stops each profile of its rows that is `ready`: the row is then `stopped`, with that `last_stop`, and `stopped` goes out with the reason `stop`, its `by` and `profile`. Its `shared_profile_remove` removes nothing (the fake has no folder): it answers `{}` with repo profiles, and in the shared way while its state is `off`; in the shared way while its state is `ready` it answers the refusal of a shared profile's Chrome that runs. An event `ready`, `stopped`, `chrome` or `receiver_off` with the field `profile` on its standard input goes to each connection, and its `ready` or `stopped` changes that profile's row. A `ready` of a profile's key (a key of a grant, or `jobs` with `--triggered-jobs`) that has no row of its own is that profile's first start: the fake keeps a row for it from then, `ready`, with the event's pid and the lowest display from 101 that no row holds, and with the `seed` `done` and the hosts of its entry in the last `seed_hosts` (as if the copy wrote a cookie of each), or `none` and `[]` with no entry. A later `seed_hosts` changes no row's `seed`. While its last `config` has the key `max_profiles` (a cap or `null`), its stored sign-ins seal by the grant in both ways (the grant, above): the rules of `record` read `repos`, the operator's seal and reseal seal the `repos` of `record` (a reseal with no field `repos` keeps the record's own), an offer seals `null`, a field fix the record's own, and an agent's seal `[<key>]` of the calling session's profile. With repo profiles its field fix reads the grant in the place of the list of a fix, and its agent's seal takes each host of the public host class (the fake knows no name of the box) from a scope with a profile; a scope of `unread-repo` gets the list's refusal. A limit of the fake: after a `config` with no key `max_profiles`, and on a new fake, it seals `repos` `null` and reads its lists, as a service without the feature, so the lines of `signInsAgent` hold for a new fake; and it copies no cookie.";
/** The blanket part's pointer (BLANKET_C12's first item ends with it). */
const REPO_BLANKET = "With repo profiles (the repo profiles, below) each session uses its repo's profile, no session has a blanket scope, and this part serves the shared profile only.";
const BOARD_ID = /\b(ab|age)-[a-z0-9]{2,}(\.[0-9]+)*\b/;
const REPO_PART = () => part(C12, REPO_HEADING);
const repoV = () => objectOr(control.repoProfiles);
const objectOr = (x: unknown): Record<string, any> => (isObj(x) ? x : {});
const listOr = (x: unknown): any[] => (Array.isArray(x) ? x : []);
/** An owner/repo, as C12's lists read it (stage 1c, a session's repo); any other string is a repo that cannot be read yet. */
const ownerRepo = (x: unknown) => typeof x === "string" && /^[^/\s]+\/[^/\s]+$/.test(x.trim());
/** C12, a session's repo: the list name of a lowercase owner/repo (`<owner>.<repo>`, or `r-` and 16 hex digits). */
function listNameOf(repo: string): string {
  const at = repo.indexOf("/");
  const dotted = `${repo.slice(0, at)}.${repo.slice(at + 1)}`;
  return SCOPE.test(dotted) ? dotted : `r-${createHash("sha256").update(repo).digest("hex").slice(0, 16)}`;
}
/** C12, the profile of a scope: the key of a session's repo, or null for a scope of `unread-repo`. */
const profileOf = (repo: unknown): string | null => (repo === null ? "no-repo" : ownerRepo(repo) ? listNameOf(String(repo).trim().toLowerCase()) : null);
/** C12, the switch: the cap after a `config` (null: the shared profile); another value keeps the cap before. */
function capAfter(cap: number | null, cfg: Record<string, unknown>): number | null {
  if (!Object.hasOwn(cfg, "max_profiles") || cfg.max_profiles === null) return null;
  const n = cfg.max_profiles;
  return Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 64 ? (n as number) : cap;
}
const ROW_KEYS = ["key", "repo", "state", "agent_text", "pid", "display", "scopes", "last_use", "last_stop", "hold_off_until", "seed", "receiver_off", "cookie_loss"];
const ROW_STATES = ["stopped", "starting", "ready", "failed"];
const ROW_AGENT: Record<string, string> = { stopped: REPO_TEXT_OFF, starting: REPO_TEXT_STARTING, ready: REPO_TEXT_READY, failed: REPO_ROW_FAILED };
const SEED_STATES = ["none", "done", "failed"];
const STOP_REASONS = ["receiver_missing", "sessions_unread", "start_failed", "stop", "idle", "cap", "exit", "failed_closed"];
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
/** C12, the grant: a key of a grant (a repo's list name: it holds a ".", or it is r- and 16 hex digits; or no-repo). */
const grantKey = (k: unknown): k is string => typeof k === "string" && SCOPE.test(k) && (k === "no-repo" || k.includes(".") || /^r-[0-9a-f]{16}$/.test(k));
/** C12, the send: a profile's key (a grant's key, or jobs while triggered jobs are on). */
const profileKey = (k: string, jobsOn: boolean) => grantKey(k) || (k === "jobs" && jobsOn);
/** RFC 6265's domain-match: the host is the domain, or it ends with "." and the domain. */
const domainMatches = (host: string, d: string) => host === d || host.endsWith(`.${d}`);
/**
 * C12, the receivers of a send: in the order of the keys, each key of a grant that the `repos` of an approved record of
 * the record's shape holds, when a host of the record (its origin or an origin of its send_to) domain-matches the domain.
 */
function grantReceivers(recordFields: (x: Record<string, unknown>) => any, records: any[], d: string): string[] {
  const out = new Set<string>();
  for (const x of records) {
    const r = isObj(x) ? recordFields(x) : null;
    if (!r || r.approved !== true || !Array.isArray(r.repos)) continue;
    if (![r.origin, ...r.send_to].some((o: string) => domainMatches(new URL(o).hostname, d))) continue;
    for (const k of r.repos) if (grantKey(k)) out.add(k);
  }
  return [...out].sort();
}
/** C12, the cookie rule (RFC 6265's domain-match): a host-only cookie by its host, a domain cookie by its domain or a parent domain of a named host. */
function cookieGoes(entries: string[], c: any): boolean {
  const d = String(c.domain).replace(/^\.+/, "").toLowerCase();
  return entries.some((e) => d === e || d.endsWith(`.${e}`)) || (c.hostOnly !== true && entries.some((e) => e.endsWith(`.${d}`)));
}
const withDomain = (t: string, d: string) => t.replace("<domain>", d);
/** The form of one row of `profiles` (C12, the status); `w` names it. */
function rowFits(r: any, w: string): void {
  assert.deepEqual(keysOf(r), [...ROW_KEYS].sort(), w);
  assert.ok(SCOPE.test(r.key) && !["unread-repo", "blanket"].includes(r.key), `${w}: a key`);
  if (r.key === "no-repo" || r.key === "jobs") assert.equal(r.repo, null, w);
  else assert.ok(r.repo === null || (ownerRepo(r.repo) && r.repo === r.repo.toLowerCase() && listNameOf(r.repo) === r.key), `${w}: the repo of the key`);
  assert.ok(ROW_STATES.includes(r.state), w);
  assert.equal(r.agent_text, ROW_AGENT[r.state], `${w}: the agent's text of its state`);
  const int = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
  if (r.state === "stopped" || r.state === "failed") assert.ok(r.pid === null && r.display === null, `${w}: no Chrome runs`);
  if (r.state === "ready") assert.ok(int(r.pid) && int(r.display), `${w}: its Chrome and its Xvfb run`);
  if (r.state === "starting") assert.ok((r.pid === null || int(r.pid)) && (r.display === null || int(r.display)), w);
  assert.ok(strings(r.scopes), w);
  if (r.key === "jobs") assert.ok(r.scopes.every((s: string) => s.startsWith("jobs/")), `${w}: the scope of a job`);
  else assert.ok(r.scopes.every((s: string) => SCOPE.test(s)), `${w}: local scopes`);
  assert.ok(r.last_use === null || ISO.test(r.last_use), w);
  if (r.last_stop !== null) {
    assert.deepEqual(keysOf(r.last_stop), ["at", "by", "reason"], w);
    assert.ok(STOP_REASONS.includes(r.last_stop.reason) && ISO.test(r.last_stop.at), w);
    assert.ok(r.last_stop.reason === "stop" ? byFits(r.last_stop.by) : r.last_stop.by === null, `${w}: by only for stop`);
  }
  if (r.hold_off_until !== null) {
    assert.ok(ISO.test(r.hold_off_until) && r.state === "failed" && r.pid === null && r.last_stop?.reason === "receiver_missing", `${w}: a hold-off after the watch's stop`);
    const ms = Date.parse(r.hold_off_until) - Date.parse(r.last_stop.at);
    // The profile's hold-off begins with its stop, and last_stop's at comes at the stop's end.
    assert.ok(ms > 0 && ms <= 61_000, `${w}: at most 60 s after the stop, rounded up`);
  }
  assert.deepEqual(keysOf(r.seed), ["hosts", "state"], w);
  assert.ok(SEED_STATES.includes(r.seed.state) && strings(r.seed.hosts), w);
  if (r.seed.state === "none") assert.deepEqual(r.seed.hosts, [], `${w}: no copy, no host`);
  else assert.ok(r.seed.hosts.length > 0, `${w}: the hosts of the copy`);
  if (r.receiver_off !== null) {
    assert.deepEqual(keysOf(r.receiver_off), ["at", "chrome_pid", "reason", "reasons"], `${w}: receiver_off`);
    assert.ok(["developer_mode", "other"].includes(r.receiver_off.reason) && Array.isArray(r.receiver_off.reasons) && r.receiver_off.reasons.length <= 8 && ISO.test(r.receiver_off.at), w);
  }
  assert.ok(Array.isArray(r.cookie_loss), `${w}: cookie_loss`);
  for (const x of r.cookie_loss) assert.ok(keysOf(x).join() === "at,domain,imported" && ISO.test(x.at) && ISO.test(x.imported), `${w}: a cookie loss`);
}

test("the repo profiles: C12's part holds exactly the items of REPO_C12, in order, after the blanket profile and before the event stream, with no code span over a line break, no box path and no board ID", () => {
  const p = REPO_PART();
  assert.ok(p, "the part");
  // The Mac profiles design, part 2: the changed items as they are now, and the item of the Mac after the stops; part 3:
  // the item of the travel after the remote items.
  const now = REPO_C12.map(profilesNow);
  now.splice(now.findIndex((x) => x.startsWith("The stops.")) + 1, 0, profilesItem("The repo profiles on the Mac"));
  now.splice(now.findIndex((x) => x.startsWith("The remote items.")) + 1, 0, ...travelItem("The travel (the Mac profiles design, part 3).").split(TRAVEL_SUB_ITEM));
  // The job window design: each item as JOB_WINDOW changed it; then as UPDATE_START changed it.
  const items = now.map((x) => stopCloseNow(updateStartNow(jobWindowNow(x))));
  for (const s of items) assert.ok(says(p, s), `C12 says: ${s.slice(0, 120)}`);
  assert.equal(clean(p), items.join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${REPO_HEADING}`);
  assert.equal(C12.lastIndexOf("\n**", at - 2), C12.indexOf(`\n**${BLANKET_C12_HEADING}`), "after the blanket profile");
  // The programs (the operator's approval, 2026-12-13) come right after the part, and the event stream right after them.
  assert.equal(C12.indexOf("\n**", at + 2), C12.indexOf(`\n**${PROGRAMS_HEADING}`), "right before the programs, which come right before the event stream");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/(?<![\w>])\/home\/|\/Users\//.test(p), "no box path");
  assert.doesNotMatch(p, BOARD_ID, "no board ID");
  // The interface of the plan's task 1 and the decisions of its fix round, each in the part.
  for (const s of ["`repo_profiles`", "Only a whole number from 1 to 64 turns repo profiles on, with that cap", "`max_profiles` `null` is the way back to the shared profile",
    "Each other value changes nothing: the service keeps the way and the cap that it has", `\`{${ROW_KEYS.map((k) => `"${k}"`).join(",")}}\``,
    "`state` is `stopped` (no Chrome runs on the profile), `starting`", "`seed` is `{\"state\",\"hosts\"}`. `state` is `none`", "With repo profiles the top-level `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`: the rows hold them.",
    "`failed closed` for a cause of the whole box", "With repo profiles the events `ready`, `stopped`, `chrome` and `receiver_off` have one more field, `profile`: the profile's key.",
    "With repo profiles `import` takes the optional field `profiles`", "one item for each profile in that order", "The daemon gives an agent's `status` only the row whose `scopes` hold the agent's scope",
    "The op `send_profiles` has the field `domain`", "An operator's send is no use: a profile whose Chrome starts only for a send stops again after it", "A copy has at most 30 s",
    "for each of `done`, `failed` and `none`", "and a profile whose start runs counts", "A job that runs is a use of `jobs`, so the cap never stops the Chrome of `jobs` during a job.",
    "At the switch to repo profiles each live remote scope ends as a dropped remote item ends", "This rule leaves the scope of a triggered job (`jobs/<kind>`) and its own remote admission as they are",
    "A limit: an older service (a rollback of this service) does not know `<state>/profiles/`", "until that profile's next start, or the next `config` that changes the way"])
    assert.ok(says(p, s), `the interface: ${s}`);
  // One cookie rule, named once, and pointed to from the copy; the send has no filter.
  assert.equal(flat(p).split("The cookie rule. ").length, 2, "the rule once");
  assert.equal(flat(p).split("the cookie rule (above)").length, 2, "the copy points to it");
  // The change of 2026-12-04 (the design, section 11): each decision in the part, and no old sentence of a list.
  for (const s of ["The change of 2026-12-04 (the design, section 11) holds in this part.", "The daemon puts no session of a repo with access off into `set_sessions`",
    "the service has no switch of its own", "its list is `\"*\"`, the blanket class of C4", "Each profile's Chrome reaches the network only through an address proxy of its own",
    "`" + REPO_PROXY_SWITCH + "`", "`status`'s `prompts` is `[]`", "It writes each local scope's list copy as `{\"allow\":[\"*\"]}`", "The start needs no site",
    "`config` takes `seed_hosts` as data, `{\"<key>\":[\"<host>\",...]}`", "Each `config` replaces the last `seed_hosts`", "A profile with no entry in `seed_hosts` gets no copy",
    "Each profile's import takes all the cookies of the payload (C2: one domain), with no filter.", "each key that the `repos` of an approved record of the last `sign_ins` holds",
    "domain-matches `domain` (RFC 6265: the host is `domain`, or it ends with `.` and `domain`)", "With no such profile it answers `{\"profiles\":[]}`",
    "A stored sign-in's `repos` (the stored sign-ins, above) names the profiles whose scopes may use it", "An agent's seal seals `[<key>]`, the key of the calling session's profile",
    "each use of a stored sign-in also needs the key of the scope's profile in the record's `repos`",
    "An agent's seal checks the list `\"*\"`, so each host of the blanket class passes", "The service grants nothing on its own.", "With repo profiles no session has a blanket scope (the design, 11.9, O8)",
    "its copy takes the hosts of the entry `jobs` of `seed_hosts`", "the design's migration at the switch, 11.8, is a proposal that waits for the operator's OK"])
    assert.ok(says(p, s), `the change: ${s.slice(0, 80)}`);
  // The final points of the re-check: the seal in both ways, the nested session's roots, the revoke, the kept set of
  // send_profiles, the receiver's feature behind the hello, an import to a key with no folder, and the fake's grants.
  for (const s of ["A service whose hello lists `repo_profiles` seals `repos` by these rules while it runs repo profiles and while it runs the shared profile, and only repo profiles read it",
    "So the operator's grant card can run before the switch, no stored sign-in stops at the switch",
    "The daemon puts the roots of each such session, and of each other local session that it leaves out of `set_sessions`, in `context_roots`",
    "A daemon that leaves such a root out lets a process of that session under a root of another scope pass as that scope",
    "`null` and `[]` name no repo.", "the open record's own `repos` for a `record` with no field `repos`", "a `repos` of `null` or `[]` takes each repo off the record (a revoke to no repo)",
    "It counts only a record whose seal opened.", "keeps in memory the `id`, the `gen` and the plain fields of each record that opened, and of each record that it seals itself",
    "While the store is not open the service uses the kept set, and with no kept set (no opening since the service's start) it answers `[]`.",
    "So a record file that a program changed counts for no profile, also while the store is locked.",
    "and only while the receiver of the agent package that it pins has the feature `repo_scopes` (C11, the repo profiles)", "such a hello lists `context_roots` too",
    "A key whose profile has no folder yet must also be one that the daemon names: the profile of a session of the last `set_sessions`, a key of the last `seed_hosts`, or `jobs`.",
    "Each other such key gets the same text, and the service makes no folder for it.", "the copy by its entry of `seed_hosts` (the seed, above), the start of its Chrome, then the import",
    "So the daemon puts `seed_hosts` into the `config` that switches to repo profiles (each `config` replaces it), never only into a later one.",
    "the roots of each session that it leaves out of `set_sessions` in `context_roots` (the access, above)", "with one grant card, which can run before the switch",
    "a list of 256 keys and one of 257, the sorted seal, `[]` and `null` as `null`, a reseal with no field `repos`"])
    assert.ok(says(p, s), `the final points: ${s.slice(0, 80)}`);
  // The daemon lead's last points: the removal of the shared profile, the access's turn-off, send_profiles only for the
  // operator's pane, the residual of no-repo and the rollback limit of a grant.
  for (const s of ["The removal of the shared profile. The op `shared_profile_remove` has no field and is an operator act: any other kind gets `not the operator`.",
    "Only a service whose hello has the feature has it, so it is apart from the requests' table, as `send_profiles` is.",
    "The service removes the shared profile's folder, `<state>/profile`, with its cookies, site storage and history; the daemon and the root gateway never touch a profile's folder.",
    "The service refuses the op while the copy of a seed runs, with `" + REPO_REMOVE_COPY + "`", "and while the shared profile's Chrome runs for another reason",
    "with `" + REPO_REMOVE_RUNS + "`", "The service first moves the folder aside, to `<state>/profile.removed-<pid>-<ms>`, then deletes it, so a copy or a start sees the whole folder or none.",
    "A removal that fails before the move answers the refusal `" + REPO_REMOVE_FAILED + "`", "and the folder stays whole.",
    "A delete that fails after the move answers the refusal `" + REPO_REMOVE_LEFT + "`: the shared profile is gone (a later start of its Chrome gets a fresh folder), and each later `shared_profile_remove` and each start of the service delete each such folder.",
    "`data`: `{}` when the folder and each such folder are gone, also when the folder is not there.",
    "After the removal later seeds copy nothing: a profile's first start writes `seed.json` `none`",
    "And `max_profiles` `null` (the way back) then runs a fresh, empty shared profile", "A switch back runs the shared profile with its old sign-ins, unless the operator removed it",
    "the ops `send_profiles` and `shared_profile_remove` only to a service whose hello lists it", "and answers each of these two ops `unsupported`",
    "A turn-off of a repo's access leaves that repo's live sessions out of the next `set_sessions`, never in a `session_ended`: so no name goes into the file of ended scopes",
    "A turn-on gives the same live session its scope again at the next `set_sessions`, in its repo's profile.",
    "The daemon asks it only for the operator's pane (the send on the Browser pane), never for an agent or a caller with the API token, because its answer names other repos' keys; the daemon enforces this rule, and the service takes any kind.",
    "A residual (the design's threats): every session with no repo shares the profile `no-repo` (managers, cron jobs, shells in the home folder, repos with no GitHub remote)",
    "Another limit of a rollback: an older service opens a granted record (it reads `repos` and ignores it), but its seal, reseal or field fix seals `repos` `null`, so a grant is lost at an older service's next seal of that record.",
    "\"Remove the old shared profile\" behind the password login and a confirm, which sends `shared_profile_remove`", "`send_profiles` only for the operator's pane",
    "a turn-off that leaves that repo's live sessions out of `set_sessions`, never in a `session_ended`", "the lines of `shared_profile_remove` with its kinds and its texts"])
    assert.ok(says(p, s), `the last points: ${s.slice(0, 80)}`);
  for (const s of ["The seal in the shared profile.", "It reads the records' plain fields and opens none", "A repo's key needs no live session and no folder",
    "with one grant card at the switch (no record sealed before it has a grant)", "or the open record's own `repos` when `record` has none",
    "a turn-off that ends the scopes of that repo's live sessions", "and answers `send_profiles` `unsupported`"])
    assert.ok(!says(p, s), `no old sentence: ${s}`);
  for (const s of ["the profile's list covers", "whose list covers the payload's `domain`", "and to `jobs` when a site of a kind does so", "The start needs a site,", "this part stays for the blanket scope",
    "For `jobs` the list is the sites of the kinds"])
    assert.ok(!says(p, s), `no old sentence: ${s}`);
});

test("the repo profiles: the stops name the processes of a repo profile by their -auth and --user-data-dir (agentwatch's uninstall finds them so), and the service's start stops each and adopts none", () => {
  const line = "A repo profile's Xvfb runs with `-auth <state>/profiles/<key>/xauth` and its Chrome with `--user-data-dir=<state>/profiles/<key>/profile`; the service's start stops each such process and adopts none.";
  assert.ok(says(REPO_PART(), line), "C12's repo profiles: the line of the processes");
  assert.ok(REPO_C12.some((item) => item.startsWith("The stops.") && item.includes(line)), "in the item of the stops");
});

test("the repo profiles: C12's old places keep their rules and point to the new part: the hello, the field rules, the requests' rows, the data of the reads, the history pref, the native link, the blanket profile, the event stream and the fake", () => {
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), profilesNow(REPO_HELLO)), "the hello's feature name");
  assert.ok(says(RULES, REPO_FIELD_RULE) && says(RULES, REPO_DOMAIN_RULE), "the field rules of profiles and domain");
  const rows = table(C12, "| Op | Fields | What the service does, and its answer's `data` |");
  assert.ok(says(rows.get("config")![1], profilesNow(`the grace time of the stop by use (below). ${REPO_ROW_CONFIG} \`data\`: \`{}\`.`)), "config's row");
  assert.ok(says(rows.get("import")![1], `Nothing is written to disk. ${REPO_ROW_IMPORT}`), "import's row");
  assert.deepEqual(spans(rows.get("import")![0]), ["payload"], "import's fields stay payload: profiles is optional (the field rules)");
  assert.ok(!rows.has("send_profiles") && !rows.has("shared_profile_remove"), "send_profiles and shared_profile_remove are apart from the requests' table");
  assert.ok(says(rows.get("status")![1], `the stored sign-ins' state. ${REPO_ROW_STATUS}`), "status's row");
  const stored = part(C12, "The stored sign-ins (from stage 1e part 1");
  assert.ok(says(stored, `so its list covers no host. ${REPO_SIGNINS_USE}`) && says(stored, `so the daemon writes a record that opens. ${REPO_SIGNINS_SEAL}`), "the stored sign-ins point to the grant");
  const reads = part(C12, "The data of the reads (stage 1a).");
  assert.ok(says(reads, REPO_READS), "the keys max_profiles and profiles, outside the row as lease");
  assert.ok(!spans(table(C12, "| Read | Its answer's `data` |").get("status")![0])[0].includes("\"profiles\""), "the status row stays as it is");
  const ops = part(C12, "The ops of stage 1b part 2 (");
  assert.ok(says(ops, jobWindowNow(`and then the service removes the file. A file that it cannot read counts as no key. ${REPO_HISTORY}`)), "the history pref (as the job window design changed it)");
  assert.ok(says(ops, `and the service ends no old host: it has no pidfd. ${REPO_LINK}`), "the native link");
  assert.ok(says(part(C12, BLANKET_C12_HEADING), `(the blanket profile on the Mac, below). ${REPO_BLANKET}`), "the blanket profile's paragraph");
  assert.ok(BLANKET_C12[0].text.endsWith(REPO_BLANKET));
  assert.ok(says(part(C12, "The event stream (service to daemon; the daemon lead's C8)."), REPO_EVENTS), "the event stream");
  const fake = part(C12, "The fake service (`--fake`; the daemon lead's C10).");
  assert.ok(says(fake, `when the vectors run in their order on one connection. ${REPO_FAKE_HELLO}`) && says(fake, REPO_FAKE), "the fake's hello and its rules");
  for (const t of [REPO_HELLO, REPO_FIELD_RULE, REPO_DOMAIN_RULE, REPO_ROW_CONFIG, REPO_ROW_IMPORT, REPO_ROW_STATUS, REPO_READS, REPO_HISTORY, REPO_LINK, REPO_BLANKET, REPO_EVENTS, REPO_FAKE_HELLO, REPO_FAKE, REPO_SIGNINS_USE, REPO_SIGNINS_SEAL]) {
    assert.ok(/\(the repo profiles, (below|above)\)/.test(t), `a pointer: ${t.slice(0, 80)}`);
    assert.doesNotMatch(t, BOARD_ID);
  }
  // The shared profile's rules stay for a service with no max_profiles.
  // The job window design: the shared profile's history rule is no write now (JOB_WINDOW, below).
  for (const s of ["The other sessions keep their lists and the shared profile (`<state>/profile`).", "With `--triggered-jobs` the same write before each start of Chrome sets `history.saving_disabled` to `true`, so Chrome keeps no browsing history of any tab of the agent profile; back and forward in a tab still work.",
    "The link socket is `link.sock` in the folder of `control.sock`, with mode 0600.", "Checks the payload (C2), drops the box's own sign-in cookies (the hosts and names of `set_sessions`), sends `import` to the receiver (C4), and answers the counts of C4's `import`."])
    assert.ok(says(C12, jobWindowNow(s)), `the old rule stays: ${s.slice(0, 80)}`);
});

test("the repo profiles: the texts. The agent's texts name no stop or start (I2), C11 and C12 give the cap's refusal and the first use alike, the send's texts have the form of stage 1c's, the rows' texts are the code's state texts, and the vectors hold C12's texts", async () => {
  const p = REPO_PART();
  for (const t of [REPO_CAP, REPO_FIRST_USE, REPO_ROW_FAILED, REPO_BOX_FAILED, REPO_TEXT_OFF, REPO_TEXT_STARTING, REPO_TEXT_READY]) assert.ok(!/\b(stop|stops|stopped|start|starts|started|restart)\b/i.test(t), `I2: ${t}`);
  for (const t of [REPO_CAP, REPO_FIRST_USE]) assert.ok(p.includes("`" + t + "`") && C11.includes("`" + t + "`"), `C12 and C11 give it in a code span: ${t}`);
  assert.ok(!/\b(stop|stops|stopped|start|starts|started|restart)\b/i.test(REPO_UNREAD) && C11.includes("`" + REPO_UNREAD + "`"), "I2, and C11 gives the 503 of unread-repo");
  assert.ok(says(p, "a 503 with `Retry-After: 60`") && says(C11, "with the header `Retry-After: 60`"), "Retry-After 60 in both");
  assert.ok(says(C12, "`The sign-in for <domain> was not sent: the agent extension of the agent browser is turned off in the agent Chrome.`"), "stage 1c's send text");
  for (const t of [REPO_SEND_CAP, REPO_SEND_NO_PROFILE, REPO_SEND_NO_RECEIVER]) {
    assert.ok(t.startsWith("The sign-in for <domain> was not sent: "), t);
    assert.ok(p.includes("`" + t + "`"), `in a code span: ${t}`);
  }
  assert.ok(REPO_SEND_CAP.endsWith(REPO_CAP.charAt(0).toLowerCase() + REPO_CAP.slice(1)), "the send's cap text holds the cap's refusal");
  for (const t of [REPO_START_NONE, REPO_ROW_FAILED, REPO_BOX_FAILED, REPO_TEXT_OFF, REPO_TEXT_STARTING, REPO_TEXT_READY]) assert.ok(p.includes("`" + t + "`"), `in a code span: ${t}`);
  for (const t of [REPO_OP_CAP, REPO_OP_FAILED, REPO_OP_REMOTE, REPO_OP_LOSS]) assert.ok(says(p, `"${t}"`), `the operator's sentence: ${t}`);
  // The rows' texts of stopped, starting and ready are the agent's texts of the box's states off, starting and ready.
  const { STATE_TEXTS } = await import("../src/service/unit/part.ts");
  assert.deepEqual([REPO_TEXT_OFF, REPO_TEXT_STARTING, REPO_TEXT_READY], [STATE_TEXTS.off.agent_text, STATE_TEXTS.starting.agent_text, STATE_TEXTS.ready.agent_text]);
  const T = objectOr(repoV().texts);
  assert.deepEqual(T, {
    cap: REPO_CAP, retryAfterSeconds: 60, unread: REPO_UNREAD, sendCap: REPO_SEND_CAP, sendNoProfile: REPO_SEND_NO_PROFILE, sendNoReceiver: REPO_SEND_NO_RECEIVER,
    operatorCap: REPO_OP_CAP, operatorStartFailed: REPO_OP_FAILED, operatorRemote: REPO_OP_REMOTE, operatorLoss: REPO_OP_LOSS, startNone: REPO_START_NONE, firstUse: REPO_FIRST_USE, boxFailed: REPO_BOX_FAILED,
    removeCopy: REPO_REMOVE_COPY, removeRuns: REPO_REMOVE_RUNS, removeFailed: REPO_REMOVE_FAILED, removeLeft: REPO_REMOVE_LEFT,
    rowAgent: ROW_AGENT,
  }, "the vectors' texts");
});

test("the repo profiles' vectors: the feature, the hellos (the fake has it, the stage 1a service has not), q1's keys, and the cap after each config by C12's switch", () => {
  const v = repoV();
  assert.equal(v.feature, "repo_profiles");
  assert.ok(says(REPO_PART(), profilesNow("The service's hello has the feature name `repo_profiles` when it has this part, on Linux only, and only while the receiver of the agent package that it pins has the feature `repo_scopes`")));
  assert.ok(isObj(v.hello) && v.hello.t === "hello" && v.hello.side === "service" && v.hello.features.includes(v.feature), "a service's hello with the feature");
  const fakeHello = control.hellos.find((h: any) => h.line.features.includes("fake"));
  assert.ok(fakeHello.line.features.includes("repo_profiles"), "the fake's hello lists it");
  for (const h of control.hellos) if (h !== fakeHello) assert.ok(!h.line.features.includes("repo_profiles"), `${h.note}: no other hello lists it`);
  const q1 = control.requests.find((x: any) => x.req.id === "q1").res.data;
  assert.deepEqual([q1.max_profiles, q1.profiles], [null, null], "q1: the fake in the shared way");
  const cases = listOr(v.configValues);
  assert.ok(cases.length >= 10, "the cases");
  for (const c of cases) assert.equal(c.cap, capAfter(c.from, c.absent ? {} : { max_profiles: c.value }), c.note);
  for (const [what, ok] of [["a way back by null", (c: any) => c.from !== null && c.value === null && !c.absent], ["a way back by no key", (c: any) => c.absent],
    ["another value that keeps the shared profile", (c: any) => c.from === null && c.cap === null && !c.absent && c.value !== null], ["another value that keeps a cap", (c: any) => c.from !== null && c.cap === c.from && c.value !== c.from],
    ["a new cap", (c: any) => c.from !== null && c.cap !== null && c.cap !== c.from]] as const)
    assert.ok(cases.some(ok as (c: any) => boolean), `a case: ${what}`);
});

test("the repo profiles' vectors: the lines of one connection follow C12's part: the switch both ways, each scope's profile, the rows, unread-repo, a scope's move, the remote item and its end at the switch, and the top-level keys", () => {
  const v = repoV();
  const lines = listOr(v.requests);
  assert.ok(lines.length >= 8, "the lines");
  let cap: number | null = null, live: any[] = [], remote: any[] = [], prev = new Map<string, string | null>();
  const seen = new Set<string>();
  for (const { note, req, res, status, operator, moved, ended } of lines) {
    assert.ok(byFits(req.by), `${note}: provenance`);
    assert.equal(serviceError(req, { prompts: [] }), null, `${note}: the reference takes it`);
    assert.deepEqual(res, { t: "res", id: req.id, ok: true, data: {} }, note);
    const before: number | null = cap;
    if (req.op === "config") {
      cap = capAfter(cap, req);
      if (cap === before && Object.hasOwn(req, "max_profiles") && req.max_profiles !== null) seen.add("another value");
    } else if (req.op === "set_sessions") { live = req.sessions; remote = req.remote; }
    else { assert.equal(req.op, "session_ended", note); live = live.filter((x) => x.scope !== req.scope); }
    if (before === null && cap !== null) seen.add("the switch on");
    if (before !== null && cap === null) seen.add(Object.hasOwn(req, "max_profiles") ? "the way back by null" : "the way back by no key");
    // The rows: one for each profile with a live scope (no Chrome starts in these lines, so no profile has a folder).
    const by = new Map<string, { repo: string | null; scopes: string[] }>();
    for (const s of live) {
      const k = profileOf(s.repo);
      if (k === null) { seen.add("a scope of unread-repo"); continue; }
      const r = by.get(k) ?? { repo: k === "no-repo" ? null : String(s.repo).trim().toLowerCase(), scopes: [] };
      r.scopes.push(s.scope);
      by.set(k, r);
    }
    const rows = [...by.keys()].sort().map((k) => ({ key: k, repo: by.get(k)!.repo, state: "stopped", agent_text: REPO_TEXT_OFF, pid: null, display: null, scopes: by.get(k)!.scopes, last_use: null, last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] }));
    if (rows.some((r) => r.key.startsWith("r-"))) seen.add("the r- key");
    if (live.some((s) => typeof s.repo === "string" && s.repo !== s.repo.toLowerCase())) seen.add("a repo in capitals");
    const want: Record<string, unknown> = cap === null
      ? { state: "off", chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: [], max_profiles: null, profiles: null }
      : { state: "ready", chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: null, max_profiles: cap, profiles: rows };
    assert.deepEqual(status, want, `${note}: the status's keys of the part`);
    // The remote items: in repo profiles each item of the last set_sessions has the sentence; at the switch the live ones end.
    const sentences: string[] = cap === null ? [] : remote.map((x: any) => REPO_OP_REMOTE.replace("<scope>", x.scope));
    if (sentences.length) seen.add("a remote item");
    assert.deepEqual(operator, sentences, `${note}: the operator's sentences`);
    const ends: string[] = before === null && cap !== null && req.op === "config" ? remote.map((x: any) => x.scope) : [];
    if (ends.length) seen.add("a remote scope's end at the switch");
    assert.deepEqual(ended ?? [], ends, `${note}: the ends at the switch`);
    const now = new Map(live.map((s) => [s.scope, profileOf(s.repo)]));
    const moves: { scope: string; from: string | null | undefined; to: string | null }[] = cap === null || req.op === "config" ? [] : [...now].filter(([sc, k]) => prev.has(sc) && prev.get(sc) !== null && prev.get(sc) !== k).map(([sc, k]) => ({ scope: sc, from: prev.get(sc), to: k }));
    if (moves.length) seen.add("a scope's move");
    assert.deepEqual(moved ?? [], moves, `${note}: the moves`);
    if (req.op !== "config") prev = now;
  }
  for (const what of ["the switch on", "the way back by null", "the way back by no key", "another value", "a scope of unread-repo", "the r- key", "a repo in capitals", "a remote item", "a remote scope's end at the switch", "a scope's move"])
    assert.ok(seen.has(what), `a line with ${what}`);
  for (const { note, req, res } of listOr(v.withoutFeature)) {
    assert.ok(Object.hasOwn(req, "max_profiles"), note);
    assert.deepEqual(res, { t: "res", id: req.id, ok: true, data: {} }, note);
  }
  assert.ok(listOr(v.withoutFeature).length >= 1, "withoutFeature");
});

test("the repo profiles' vectors: each row of profiles (the forms, and the fake's two made-up profiles) has C12's keys and one of C12's forms; each state, seed state and stop reason has a row; the fake's code holds the vectors' profiles", async () => {
  const rows = listOr(repoV().rows);
  assert.ok(rows.length >= 5, "the rows");
  const states = new Set<string>(), seeds = new Set<string>(), reasons = new Set<string>();
  for (const r of rows) {
    rowFits(r, `the row ${r.key}`);
    states.add(r.state);
    seeds.add(r.seed.state);
    if (r.last_stop) reasons.add(r.last_stop.reason);
  }
  for (const s of ROW_STATES) assert.ok(states.has(s), `a row in the state ${s}`);
  for (const s of SEED_STATES) assert.ok(seeds.has(s), `a row with the seed ${s}`);
  for (const s of ["idle", "cap", "exit", "stop"]) assert.ok(reasons.has(s), `a row whose last stop is ${s}`);
  assert.ok(rows.some((r) => r.key === "jobs") && rows.some((r) => r.key === "no-repo"), "the rows of jobs and no-repo");
  assert.ok(rows.some((r) => r.receiver_off !== null) && rows.some((r) => r.cookie_loss.length > 0), "a row with receiver_off and a row with cookie_loss");
  assert.ok(rows.some((r) => r.hold_off_until !== null), "a row in its hold-off");
  const fake = objectOr(repoV().fake);
  const made = listOr(fake.profiles);
  assert.equal(made.length, 2, "two made-up profiles");
  for (const r of made) rowFits(r, `the fake's row ${r.key}`);
  const { FAKE_PROFILES } = await import("../src/service/fake.ts");
  assert.deepEqual(FAKE_PROFILES, made, "the fake's code holds them");
});

test("the repo profiles' vectors: each send goes to C12's receivers in C12's order, each profile takes all the payload's cookies, its answer has one item for each receiver, and the error event counts the failed profiles and the errors", async () => {
  const v = repoV();
  const { recordFields } = await import("../src/service/signins/store.ts");
  const grants = listOr(v.grants);
  const sends = listOr(v.imports);
  assert.ok(sends.length >= 5 && grants.length >= 5, "the sends and the grants");
  const counts = keysOf(control.requests.find((x: any) => x.req.id === "r10").res.data);
  const seen = new Set<string>();
  for (const { note, jobsOn, capRefuses, req, receivers, res, errorEvent } of sends) {
    assert.equal(req.op, "import", note);
    assert.equal(serviceError(req, { prompts: [] }), null, `${note}: the reference takes it`);
    const domain = req.payload.domain;
    const want = Object.hasOwn(req, "profiles") ? req.profiles : grantReceivers(recordFields, grants, domain);
    assert.deepEqual(receivers, want, `${note}: the receivers`);
    if (!Object.hasOwn(req, "profiles") && want.length) seen.add("the receivers of the grants");
    if (!Object.hasOwn(req, "profiles") && want.length && !grants.some((g: any) => [g.origin, ...g.send_to].some((o: string) => new URL(o).hostname === domain))) seen.add("a parent domain of a host");
    if (want.length === 0) {
      assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: withDomain(REPO_SEND_NO_RECEIVER, domain) }, `${note}: no receiver`);
      assert.equal(errorEvent, undefined, note);
      seen.add("no receiver");
      continue;
    }
    assert.ok(res.ok === true && keysOf(res.data).join() === "profiles", note);
    assert.deepEqual(res.data.profiles.map((x: any) => x.key), want, `${note}: one item for each receiver, in order`);
    let errors = 0;
    for (const x of res.data.profiles) {
      if (!profileKey(x.key, jobsOn === true)) { assert.deepEqual(x, { key: x.key, ok: false, error: withDomain(REPO_SEND_NO_PROFILE, domain) }, `${note}: ${x.key} is no profile`); seen.add("no profile"); errors++; continue; }
      if ((capRefuses ?? []).includes(x.key)) { assert.deepEqual(x, { key: x.key, ok: false, error: withDomain(REPO_SEND_CAP, domain) }, `${note}: the cap refuses ${x.key}`); seen.add("the cap"); errors++; continue; }
      assert.deepEqual(keysOf(x), ["data", "key", "ok"], `${note}: ${x.key}`);
      assert.equal(x.ok, true);
      assert.deepEqual(keysOf(x.data), counts, `${note}: C4's counts`);
      assert.equal(x.data.cookies_set, req.payload.cookies.length, `${note}: ${x.key} takes all the cookies (no filter)`);
      if (x.key === "jobs") seen.add("the jobs profile that the operator names");
      errors += x.data.errors.length;
    }
    if (errors > 0) assert.deepEqual(errorEvent, { t: "ev", ev: "error", op: "import", user: req.by.user, domain, counts: { errors } }, `${note}: one error event`);
    else assert.equal(errorEvent, undefined, `${note}: no error event`);
    if (res.data.profiles.some((x: any) => !x.ok) && errors > 0) seen.add("an error event of failed profiles");
  }
  for (const what of ["the receivers of the grants", "a parent domain of a host", "the jobs profile that the operator names", "no receiver", "no profile", "the cap", "an error event of failed profiles"]) assert.ok(seen.has(what), `a send with ${what}`);
  // The grants count only an approved record of the record's shape, with a key of a repo, and no key of jobs.
  for (const [what, ok] of [["an offer that waits", (g: any) => g.approved === false], ["a record that breaks its shape", (g: any) => recordFields(g) === null], ["repos null", (g: any) => g.repos === null],
    ["a key of no repo", (g: any) => Array.isArray(g.repos) && g.repos.some((k: unknown) => !grantKey(k))], ["the key jobs", (g: any) => Array.isArray(g.repos) && g.repos.includes("jobs")]] as const)
    assert.ok(grants.some(ok as (g: any) => boolean), `a grant with ${what}`);
  // The cookie rule of the copy on its own: a host-only cookie by its host; a domain cookie by its domain or as a parent of a named host.
  const c = (domain: string, hostOnly: boolean) => ({ domain, hostOnly });
  assert.deepEqual([c("example.com", true), c(".example.com", false), c("app.example.com", true), c("www.example.com", true), c(".sub.app.example.com", false), c(".other.com", false)].map((x) => cookieGoes(["app.example.com"], x)), [false, true, true, false, true, false]);
});

test("the repo profiles' vectors: send_profiles answers the receivers of the grants in the order of the keys, [] with none, null in the shared way, takes any kind, and each bad request breaks only its field rule", async () => {
  const v = repoV();
  const { recordFields } = await import("../src/service/signins/store.ts");
  const asks = listOr(v.sendProfiles);
  assert.ok(asks.length >= 5, "the asks");
  for (const { note, noGrants, shared, req, res } of asks) {
    assert.equal(req.op, "send_profiles", note);
    assert.ok(byFits(req.by) && FIELD_RULES.every(([, check]) => check("domain", req.domain) !== false), `${note}: provenance and the domain rule`);
    const want = shared ? null : grantReceivers(recordFields, noGrants ? [] : listOr(v.grants), req.domain);
    assert.deepEqual(res, { t: "res", id: req.id, ok: true, data: { profiles: want } }, note);
    const twin = listOr(v.imports).find((i: any) => !Object.hasOwn(i.req, "profiles") && i.req.payload.domain === req.domain);
    if (twin && !shared && !noGrants) assert.deepEqual(want, twin.receivers, `${note}: the receivers of the send`);
  }
  assert.ok(asks.some((a: any) => a.shared) && asks.some((a: any) => a.req.by.kind !== "daemon"), "the shared way, and another kind");
  assert.ok(asks.some((a: any) => !a.shared && a.res.data.profiles.length === 0), "an empty list");
  const bad = listOr(v.badRequests);
  assert.ok(bad.length >= 10, "the bad requests");
  for (const { note, req, res } of bad) {
    assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "bad request" }, note);
    if (req.op === "import") {
      assert.equal(serviceError(req, { prompts: [] }), "bad request", note);
      assert.equal(serviceError({ ...req, profiles: ["owner.repo"] }, { prompts: [] }), null, `${note}: no other break`);
    } else {
      assert.equal(req.op, "send_profiles", note);
      assert.ok(byFits(req.by) && FIELD_RULES.some(([, check]) => check("domain", req.domain) === false), `${note}: the domain rule refuses it`);
    }
  }
  for (const [what, ok] of [["not a list", (b: any) => b.req.op === "import" && !Array.isArray(b.req.profiles)], ["empty", (b: any) => Array.isArray(b.req.profiles) && b.req.profiles.length === 0],
    ["257 keys", (b: any) => Array.isArray(b.req.profiles) && b.req.profiles.length === 257], ["a key twice", (b: any) => Array.isArray(b.req.profiles) && b.req.profiles.length > 1 && new Set(b.req.profiles).size < b.req.profiles.length],
    ["a key off the pattern", (b: any) => Array.isArray(b.req.profiles) && b.req.profiles.some((x: unknown) => typeof x === "string" && !SCOPE.test(x))],
    ["a key that is no string", (b: any) => Array.isArray(b.req.profiles) && b.req.profiles.some((x: unknown) => typeof x !== "string")],
    ["a domain in capitals", (b: any) => b.req.op === "send_profiles" && typeof b.req.domain === "string" && /[A-Z]/.test(b.req.domain)], ["a domain that is no string", (b: any) => b.req.op === "send_profiles" && typeof b.req.domain !== "string"]] as const)
    assert.ok(bad.some(ok as (b: any) => boolean), `a bad request: ${what}`);
});

// C12, the removal of the shared profile: no field, an operator act (any other kind: not the operator), only with the
// feature (a service without it: unsupported), and its refusals in the form of the other refused acts' texts.
test("the repo profiles' vectors: shared_profile_remove has no field, takes only the operator's kind, answers {}, and a service without the feature answers unsupported; C12 gives its texts, and the fake answers it", async () => {
  const { checkRequest, OPS: CODE_OPS, PROFILE_OPS } = await import("../src/service/control.ts");
  assert.deepEqual(PROFILE_OPS.shared_profile_remove, { fields: [], kinds: ["operator"] }, "the code's op, apart from OPS");
  assert.ok(!Object.hasOwn(CODE_OPS, "shared_profile_remove"), "apart from the requests' table in the code too");
  const lines = listOr(repoV().sharedProfileRemove);
  assert.ok(lines.length >= 5, "the lines");
  const seen = new Set<string>();
  for (const { note, withoutFeature, req, res } of lines) {
    assert.equal(req.op, "shared_profile_remove", note);
    assert.ok(byFits(req.by), `${note}: provenance`);
    const want = withoutFeature ? "unsupported" : req.by.kind === "operator" ? null : "not the operator";
    assert.deepEqual(res, want === null ? { t: "res", id: req.id, ok: true, data: {} } : { t: "res", id: req.id, ok: false, error: want }, note);
    assert.equal(checkRequest(req, (op) => !withoutFeature || !Object.hasOwn(PROFILE_OPS, op)), want, `${note}: the door's checks`);
    const extra = Object.keys(req).some((k) => !["t", "id", "op", "by"].includes(k));
    seen.add(withoutFeature ? "unsupported" : want === null ? (extra ? "a field that it does not have" : "the operator") : `${req.by.kind}: ${want}`);
  }
  for (const what of ["the operator", "a field that it does not have", "token: not the operator", "daemon: not the operator", "unsupported"]) assert.ok(seen.has(what), `a line: ${what}`);
  const p = REPO_PART();
  for (const t of [REPO_REMOVE_COPY, REPO_REMOVE_RUNS, REPO_REMOVE_FAILED]) {
    assert.ok(t.startsWith("The shared profile was not removed: "), t);
    assert.ok(p.includes("`" + t + "`"), `in a code span: ${t}`);
  }
  // Both answers of a failed removal are refusals (ok false, the text as the error): before the move, and after it.
  assert.ok(says(p, "A removal that fails before the move answers the refusal `" + REPO_REMOVE_FAILED + "`"), "the refusal before the move");
  assert.ok(says(p, "A delete that fails after the move answers the refusal `" + REPO_REMOVE_LEFT + "`"), "the refusal after the move");
  assert.ok(says(p, "`data`: `{}` when the folder and each such folder are gone, also when the folder is not there."), "{} when all is gone");
  const { REMOVE_TEXT } = await import("../src/service/profiles/wiring.ts");
  assert.deepEqual([REMOVE_TEXT.failed("<reason>"), REMOVE_TEXT.left("<reason>"), REMOVE_TEXT.copy, REMOVE_TEXT.runs], [REPO_REMOVE_FAILED, REPO_REMOVE_LEFT, REPO_REMOVE_COPY, REPO_REMOVE_RUNS], "the service's texts");
  // The fake removes nothing: {} with repo profiles, and in the shared way the refusal of a Chrome that runs while its state is ready.
  const fake = listOr(objectOr(repoV().fake).lines).filter((l: any) => l.req.op === "shared_profile_remove");
  assert.ok(fake.some((l: any) => l.res.ok === true) && fake.some((l: any) => l.res.error === REPO_REMOVE_RUNS) && fake.some((l: any) => l.res.error === "not the operator"), "the fake's lines");
  assert.ok(says(REPO_FAKE, "Its `shared_profile_remove` removes nothing (the fake has no folder): it answers `{}` with repo profiles"), "C12's fake part");
  const { PROFILE_TEXTS } = await import("../src/service/fake.ts");
  assert.equal(PROFILE_TEXTS.removeRuns, REPO_REMOVE_RUNS, "the fake's text");
});

test("the repo profiles' vectors: the entries of seed_hosts after a config follow C12's rule: a profile's key, 1 to 64 hosts of a list entry's form, each once; a bad key or value names no host, and no object names none", async () => {
  const { normalizeEntry } = await import("../src/relay/scopes.ts");
  const seedKey = (k: string) => grantKey(k) || k === "jobs";
  function entriesAfter(cfg: Record<string, unknown>): Record<string, string[]> {
    if (!Object.hasOwn(cfg, "seed_hosts") || !isObj(cfg.seed_hosts)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, hs] of Object.entries(cfg.seed_hosts)) {
      if (seedKey(k) && Array.isArray(hs) && hs.length >= 1 && hs.length <= 64 && hs.every((h) => typeof h === "string" && normalizeEntry(h) === h) && new Set(hs).size === hs.length) out[k] = [...hs];
    }
    return out;
  }
  const cases = listOr(repoV().seedHosts);
  assert.ok(cases.length >= 6, "the cases");
  for (const c of cases) assert.deepEqual(c.entries, entriesAfter(c.absent ? {} : { seed_hosts: c.value }), c.note);
  for (const [what, ok] of [["no key", (c: any) => c.absent], ["no object", (c: any) => !c.absent && !isObj(c.value)], ["the key jobs", (c: any) => isObj(c.value) && Object.hasOwn(c.value, "jobs")],
    ["a bad key beside a good one", (c: any) => isObj(c.value) && Object.keys(c.entries).length > 0 && Object.keys(c.value).length > Object.keys(c.entries).length], ["65 hosts", (c: any) => isObj(c.value) && Object.values(c.value).some((h) => Array.isArray(h) && h.length === 65)]] as const)
    assert.ok(cases.some(ok as (c: any) => boolean), `a case with ${what}`);
});

test("the repo profiles' vectors: the events ready, stopped, chrome and receiver_off carry profile, with the reasons cap, exit and failed_closed; failed_closed carries only its state, on and off; the fake's standard input takes them, and the receiver's version is the pinned one", async () => {
  const evs = listOr(repoV().events);
  const kinds = new Set<string>(), reasons = new Set<string>(), states: string[] = [];
  const { eventFits } = await import("../src/service/control.ts");
  const { AGENT_VERSION } = await import("../src/service/package/pins.ts");
  for (const { note, ev } of evs) {
    if (ev.ev === "failed_closed") {
      assert.deepEqual(keysOf(ev), eventKeys(ev), `${note}: no profile, no text, no cause`);
      assert.ok(["on", "off"].includes(ev.state), note);
      assert.ok(eventFits(ev), `${note}: the fake's standard input takes it`);
      states.push(ev.state);
      continue;
    }
    assert.ok(["ready", "stopped", "chrome", "receiver_off"].includes(ev.ev), note);
    assert.deepEqual(keysOf(ev), [...eventKeys(ev), "profile"].sort(), `${note}: the fields and profile`);
    assert.ok(SCOPE.test(ev.profile), note);
    assert.ok(eventFits(ev), `${note}: the fake's standard input takes it`);
    if (ev.ev === "ready") assert.equal(ev.extension_version, AGENT_VERSION, `${note}: the pinned receiver`);
    if (ev.ev === "stopped") { assert.ok(STOP_REASONS.includes(ev.reason), note); reasons.add(ev.reason); }
    kinds.add(ev.ev);
  }
  for (const k of ["ready", "stopped", "chrome", "receiver_off"]) assert.ok(kinds.has(k), `an event ${k}`);
  for (const r of ["cap", "exit", "idle", "stop", "failed_closed"]) assert.ok(reasons.has(r), `a stopped event with the reason ${r}`);
  assert.deepEqual(states, ["on", "off"], "the state's start and its end");
  assert.ok(!eventFits({ ...evs[0].ev, profile: "not a key" }), "a profile off the scope pattern");
  assert.ok(!eventFits({ t: "ev", ev: "failed_closed", state: "on", profile: "owner.repo" }), "failed_closed has no profile");
  // The daemon lead's rules of the event: the config's off, and the on of a new connection.
  const row = table(C12, "| Event | Fields |").get("failed_closed")![0];
  for (const t of ["`off` once when a check finds that state ended, also at a `config` that stops the uses (`enabled` `false`, `control` `false`, the switch to the shared profile).",
    "A control-door connection that opens while the state holds gets `on` once, after its hello."]) assert.ok(says(row, t), `the row says: ${t}`);
  assert.ok(!table(C12, "| Event | Fields |").get("stopped")![0].includes("`cap`"), "the event table stays the shared profile's");
});

test("the repo profiles' vectors: the fake's lines answer by C12's part: the cap kept at another value, the rows by the sessions, the receivers of its grants, all the cookies, the error event, start and stop, and the way back", () => {
  const fake = objectOr(repoV().fake);
  const lines = listOr(fake.lines);
  assert.ok(ISO.test(fake.at) && lines.length >= 10, "the clock and the lines");
  const ops = new Set(lines.map((l: any) => l.req.op));
  for (const op of ["config", "set_sessions", "sign_ins", "send_profiles", "import", "start", "stop", "shared_profile_remove"]) assert.ok(ops.has(op), `a line of ${op}`);
  for (const { note, req, res, status, events } of lines) {
    assert.ok(byFits(req.by), note);
    if (res.ok && isObj(status) && isObj(status) && Array.isArray(status.profiles)) for (const r of status.profiles) rowFits(r, `${note}: ${r.key}`);
    for (const ev of events) assert.ok(isObj(ev) && ev.t === "ev", note);
    if (req.op === "start") assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: REPO_START_NONE }, note);
  }
});

// The grant (C12, the grant: the seal in both ways) and the kept set of send_profiles (C12, the receivers of a send),
// replayed over the fake's lines: what each seal seals as `repos`, the fix's grant, the agent's seal in repo profiles,
// and the receivers of the records whose seal opened, also while the store is locked.
test("the repo profiles' vectors: the fake's seals follow C12's grant (the 256 keys, the sorted seal, [] and null as null, a reseal with no field repos, an offer's approval, the fix's grant, the agent's seal in both ways) and its send_profiles counts only the kept set, also while the store is locked", async () => {
  const { recordFields } = await import("../src/service/signins/store.ts");
  const lines = listOr(objectOr(repoV().fake).lines);
  const sealedRepos = (x: unknown) => (Array.isArray(x) && x.length > 0 ? [...x].sort() : null);
  const reposFit = (x: unknown) => x === undefined || x === null || (Array.isArray(x) && x.length <= 256 && x.every(grantKey) && new Set(x).size === x.length);
  const plain = (r: any) => JSON.stringify([r.v, r.id, r.gen, r.name, r.origin, r.path, r.send_to, r.repos, r.by, r.approved, r.agent_typing === true, r.agent ?? null]);
  let grants = false, cap: number | null = null, open = false, keys = new Map<string, string | null>(), snap: any[] = [];
  const kept = new Map<string, string>(), highest = new Map<string, number>(), removed = new Set<string>(), seen = new Set<string>();
  const shut = (x: any) => !Number.isSafeInteger(x.gen) || x.gen < 1 || x.gen < (highest.get(x.id) ?? 0) || removed.has(x.id);
  const keep = () => { if (open) for (const x of snap) { const r = recordFields(x); if (r && !shut(x)) kept.set(r.id, plain(r)); } };
  const SEALS = ["sign_in_seal", "sign_in_reseal", "sign_in_fix", "sign_in_agent_seal"];
  for (const { note, req, res } of lines) {
    if (req.op === "config") { cap = capAfter(cap, req); grants = Object.hasOwn(req, "max_profiles"); }
    else if (req.op === "set_sessions") keys = new Map(req.sessions.map((x: any) => [x.scope, profileOf(x.repo)]));
    else if (req.op === "sign_ins") {
      const ids = new Set(req.records.map((r: any) => r.id));
      for (const r of snap) if (!ids.has(r.id)) removed.add(r.id);
      for (const r of req.records) if (Number.isSafeInteger(r.gen) && r.gen > (highest.get(r.id) ?? 0)) highest.set(r.id, r.gen);
      snap = req.records;
      keep();
    } else if (req.op === "sign_ins_setup" || req.op === "sign_ins_unlock") { if (res.ok) { open = true; keep(); } }
    else if (req.op === "sign_ins_lock") open = false;
    else if (req.op === "send_profiles") {
      if (cap === null) { assert.deepEqual(res.data, { profiles: null }, note); continue; }
      const counted = snap.filter((x) => { const r = recordFields(x); return r !== null && !shut(x) && kept.get(r.id) === plain(r); });
      assert.deepEqual(res.data.profiles, grantReceivers(recordFields, counted, req.domain), `${note}: the receivers of the kept set`);
      if (!open) seen.add("send_profiles while the store is locked");
      if (snap.some((x) => { const r = recordFields(x); return r !== null && kept.has(r.id) && kept.get(r.id) !== plain(r); })) seen.add("a record that a program changed");
      if (snap.some((x) => { const r = recordFields(x); return r !== null && !kept.has(r.id); })) seen.add("a record that no opening saw");
    } else if (SEALS.includes(req.op)) {
      const own = snap.find((x) => x.id === req.record.id);
      const key = typeof req.scope === "string" ? keys.get(req.scope) : undefined;
      if (grants && !reposFit(req.record.repos)) {
        assert.deepEqual(res, { t: "res", id: req.id, ok: false, error: "the stored sign-in is not valid (field repos)" }, note);
        if (Array.isArray(req.record.repos) && req.record.repos.length > 256) seen.add("257 keys");
        continue;
      }
      if (req.op === "sign_in_fix" && cap !== null && !(typeof key === "string" && Array.isArray(own?.repos) && own.repos.includes(key))) {
        assert.equal(res.error, "there is no stored sign-in with this id", `${note}: the grant takes the place of the list`);
        seen.add(key === null ? "the fix of a scope of unread-repo" : "the fix of a record not granted");
        continue;
      }
      if (req.op === "sign_in_agent_seal" && cap !== null && key === null) {
        assert.equal(res.error, "the session's list does not cover the stored sign-in's host", note);
        seen.add("the agent's seal of a scope of unread-repo");
        continue;
      }
      if (!res.ok) {
        assert.ok(req.op === "sign_in_fix" && Object.hasOwn(req.record, "repos") && res.error === "this change needs the operator's approval", `${note}: a fix that changes the grant`);
        seen.add("a fix that changes the grant");
        continue;
      }
      const want: unknown = !grants ? null : req.op === "sign_in_seal" ? (req.offer === true ? null : sealedRepos(req.record.repos))
        : req.op === "sign_in_reseal" ? (Object.hasOwn(req.record, "repos") ? sealedRepos(req.record.repos) : sealedRepos(own.repos))
        : req.op === "sign_in_fix" ? sealedRepos(own.repos) : [key];
      assert.deepEqual(res.data.record.repos, want, `${note}: the grant that it seals`);
      assert.equal(res.data.record.gen, (highest.get(req.record.id) ?? 0) + 1, `${note}: the next gen`);
      highest.set(req.record.id, res.data.record.gen);
      kept.set(req.record.id, plain(res.data.record));
      const asked = req.record.repos;
      if (Array.isArray(asked) && asked.length === 256) seen.add("256 keys");
      if (Array.isArray(asked) && asked.length > 1 && JSON.stringify(asked) !== JSON.stringify([...asked].sort())) seen.add("the sorted seal");
      if (req.op === "sign_in_reseal" && Array.isArray(asked) && asked.length === 0) seen.add("[] as null");
      if (req.op === "sign_in_reseal" && asked === null) seen.add("null as null");
      if (req.op === "sign_in_reseal" && !Object.hasOwn(req.record, "repos") && Array.isArray(own.repos)) seen.add("a reseal with no field repos");
      if (req.op === "sign_in_reseal" && own.by === "offer" && Array.isArray(want)) seen.add("an offer's approval with its grant");
      if (req.op === "sign_in_fix") seen.add("a fix that keeps its grant");
      if (req.op === "sign_in_seal") seen.add("the operator's seal");
      if (req.op === "sign_in_agent_seal" && JSON.stringify(asked) !== JSON.stringify(want)) seen.add(cap === null ? "an agent's seal in the shared way" : "an agent's seal in repo profiles");
    }
  }
  for (const what of ["256 keys", "257 keys", "the sorted seal", "[] as null", "null as null", "a reseal with no field repos", "an offer's approval with its grant", "a fix that keeps its grant",
    "a fix that changes the grant", "the fix of a record not granted", "the fix of a scope of unread-repo", "the operator's seal", "an agent's seal in repo profiles", "an agent's seal in the shared way",
    "the agent's seal of a scope of unread-repo", "send_profiles while the store is locked", "a record that a program changed", "a record that no opening saw"])
    assert.ok(seen.has(what), `a line with ${what}`);
  // The first start: its seed by the entry of seed_hosts, none with no entry, and no change by a later seed_hosts.
  const F = objectOr(objectOr(repoV().fake).firstStart);
  for (const r of listOr(objectOr(F.status).profiles)) rowFits(r, `the first start's row ${r.key}`);
  assert.deepEqual(F.statusLater, F.status, "a later seed_hosts changes no row's seed");
  const seeds = objectOr(F.lines?.[0]?.req?.seed_hosts);
  for (const ev of listOr(F.stdin)) {
    const r = listOr(objectOr(F.status).profiles).find((x: any) => x.key === ev.profile);
    assert.deepEqual(r.seed, Object.hasOwn(seeds, ev.profile) ? { state: "done", hosts: seeds[ev.profile] } : { state: "none", hosts: [] }, `${ev.profile}: the seed of its entry`);
    assert.equal(r.pid, ev.chrome_pid, ev.profile);
  }
});

test("the repo profiles' vectors: test/vectors/gen-repo-profiles.mjs gives the committed control.json", async () => {
  const { execFileSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const gen = fileURLToPath(new URL("./vectors/gen-repo-profiles.mjs", import.meta.url));
  const out = execFileSync(process.execPath, [gen, "--print"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.deepEqual(JSON.parse(out), control, "the generator's file is the committed one");
  assert.doesNotMatch(readOr("test/vectors/gen-repo-profiles.mjs"), BOARD_ID);
  assert.doesNotMatch(JSON.stringify(control.repoProfiles ?? null), BOARD_ID);
  assert.ok(!readOr("test/vectors/gen-repo-profiles.mjs").includes("0.3.18"), "the receiver's version comes from the pins");
});

// ---- The repo profiles on the Mac (the Mac profiles design, part 2) ----
// docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md (5.1 to 5.9) and the plan
// docs/superpowers/plans/2026-12-08-mac-profiles-part-2.md, task 1, with the lead's answers to its open points. Each
// changed or new text of C12, exactly; each old text that the new one does not hold is gone. A row with no old is a new
// item, and MAC_PROFILES_AFTER gives the end of the item right before it. The plan's pair 16 (the incognito step of the
// set-up sentences, with the daemon lead's one name, the agent template) came with the agent template's code, and its C4
// pair is in chrome-extension.
const MAC_PROFILES: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the hello's feature list: repo_profiles on Linux and on the Mac (the Mac profiles design, 5.8)", "old": "The service's hello has it on Linux only, and only in the hello on the control door, as `blanket_scope`.", "text": "The service's hello has it on Linux and on the Mac, and only in the hello on the control door, as `blanket_scope`."},
  {"file": "C12", "why": "the hello's feature list: the new item of starts_held (the Mac profiles design, 5.6)", "old": "", "text": "The feature name `starts_held` (the Mac profiles design, 5.6) joins that list too: the key `starts_held` of `config` and of `status` (the starts that a gate holds, below). The service's hello has it on Linux and on the Mac."},
  {"file": "C12", "why": "--hello: starts_held comes only in the hello on the control door (the Mac profiles design, 5.6)", "old": "`pagefetch_starts` and `mac_quiet_start` also come only in the hello on the control door.", "text": "`pagefetch_starts`, `mac_quiet_start` and `starts_held` also come only in the hello on the control door."},
  {"file": "C12", "why": "the row config: starts_held holds each start except the operator's start and send (the Mac profiles design, 5.6)", "old": "names the hosts of each profile's copy (the repo profiles, below). `data`: `{}`.", "text": "names the hosts of each profile's copy (the repo profiles, below). With the feature `starts_held`, `starts_held` holds each start except the operator's `start` and send (`import`) while a gate of the daemon holds (the starts that a gate holds, below). `data`: `{}`."},
  {"file": "C12", "why": "the start and the stop by use: the new item of the starts that a gate holds (the Mac profiles design, 5.6)", "old": "", "text": "The starts that a gate holds (the Mac profiles design, 5.6). With the feature `starts_held`, `config` takes `starts_held` as data: `null`, or `{\"gate\":\"quiet\"|\"battery\",\"until_ms\":<int>|null}`. `gate` names the daemon's gate that holds (a quiet window, or the battery at 25% or less), and `until_ms` is its end in ms since 1970 (UTC), or `null` when its end is not known. A `config` with no such key holds nothing. While it is not `null` it holds each start that the start hold holds (above), except the operator's `start` and send (`import`): of a profile's Chrome, the shared profile's Chrome and the blanket Chrome. Running Chromes and their connections stay, and their requests pass. A request that would start a Chrome then gets C11's 503 of `starts_held` at once (for a quiet window with `until_ms` `null`: `The agent browser starts no browser in a quiet window; try again later.` with `Retry-After: 60`). It holds a `start` of kind `token` too, as the start hold holds it (above); its error is the gate's text, in the same words as C11's 503 of `starts_held`, not the start hold's text. It holds no triggered job (the gates of the triggered jobs hold it). A `starts_held` of another form keeps the last hold, and the service logs that, with no value in the line. While it keeps a Chrome off, `state` is `off` (a row of the repo profiles: `stopped`), and `status` says why, never as a stop by use: its key `starts_held` (the data of the reads, above) gives the hold in force, `{\"gate\",\"until_ms\"}`, or `null`, so the daemon shows the gate, not `idle: starts at the next use`. A hold sends no `stopped` event. With the feature the daemon sends no `control: false` for its gates: `control: false` then means only the operator's Stop (the start hold, above). `test/vectors/control.json` has `startsHeld`: a `config` of each form and the 503 of each."},
  {"file": "C12", "why": "the repo profiles, the feature: on Linux and on the Mac (the Mac profiles design, 5.8)", "old": "when it has this part, on Linux only, and only while the receiver", "text": "when it has this part, on Linux and on the Mac, and only while the receiver"},
  {"file": "C12", "why": "the repo profiles, the Chrome and its display: on the Mac the template's copy installs the receiver (the Mac profiles design, 5.1)", "old": "The external extensions file installs the receiver in each profile, and each start waits up to 30 s for the receiver's hello on the profile's link (the agent package, above).", "text": "On Linux the external extensions file installs the receiver in each profile, and on the Mac the copy of the agent template does (the repo profiles on the Mac, below). Each start waits up to 30 s for the receiver's hello on the profile's link (the agent package, above). On Linux Chrome applies a new receiver only at its next start, so a start whose first hello names a version older than the pinned receiver waits at most 10 s until Chrome has the pinned version in the profile's Extensions folder and starts that Chrome once more before any use; when the version does not come, or the next hello is again older, the start goes on with it, and its log says so."},
  {"file": "C12", "why": "the repo profiles, the seed: the copy's Chrome on the Mac and its incognito allow (the Mac profiles design, 5.8)", "old": "on the copy's Chrome: the shared profile's Chrome on the unit's Xvfb, which the service starts for the copy only and stops after it.", "text": "on the copy's Chrome: the shared profile's Chrome (on Linux on the unit's Xvfb, on the Mac through `open -n -g` with its window behind the front app), which the service starts for the copy only and stops after it. On the Mac the copy's private window needs the shared profile's 'Allow in Incognito' (the Mac, below): without it the copy fails."},
  {"file": "C12", "why": "the repo profiles, the status row's state: an Xvfb only on Linux (the Mac profiles design, 5.2)", "old": "`ready` (its Chrome and its Xvfb run)", "text": "`ready` (its Chrome runs, and on Linux its Xvfb)"},
  {"file": "C12", "why": "the repo profiles, the status row's display: null on the Mac (the Mac profiles design, 5.2)", "old": "Each is `null` while that does not run.", "text": "Each is `null` while that does not run, and on the Mac `display` is always `null`."},
  {"file": "C12", "why": "the repo profiles: the new item of the repo profiles on the Mac (the Mac profiles design, part 2: 5.1, 5.2, 5.5)", "old": "", "text": "The repo profiles on the Mac (the Mac profiles design, part 2). On the Mac each profile's Chrome is one more instance of the operator's Google Chrome app (or of the app of `chrome_bin`), started as the blanket Chrome on the Mac (above): `open -n -g -a <app> --args --user-data-dir=<state>/profiles/<key>/profile`, the agent Chrome's flags on the Mac, then `--no-startup-window` for a start with no window (the Mac, below), the four flags of the profile's own address proxy before the config's `chrome_args`, and last `about:blank` for a start with its window. The service finds its main process within 15 s, checks that its arguments hold each flag of this start's address proxy exactly (else it stops that process), and holds it by pid and start time; the proxy's peer check reads only that Chrome's own processes. It has no Xvfb and no X pointer. Its receiver comes from the agent template (the blanket template, above): at the profile's first start (no `Default/Secure Preferences` yet) the service copies the template's two files into it, as the blanket copy. Before each start it writes into `Default/Preferences` the downloads folder, no password saving, no leak check and no autofill, and for `jobs` `history.saving_disabled`; never an extension key, and never `Secure Preferences`. While the template is not `ready`, each start of a profile's Chrome fails with `this Mac's agent template is not set up; the Browser pane gives the steps`, and the service stays in repo mode. When a start gets no hello in 30 s and the profile's receiver entry is turned off, missing, or of another folder, the service stops that Chrome, copies the template's two files into the profile again, writes its keys and starts it once more: its cookies, site storage, history and the receiver's storage stay; its site settings, zoom and site engagement go. When that start gets no hello either and its entry is again turned off, missing or of another folder, the template goes (`blanket_template` `none`), and the start fails with that sentence. Each profile's Chrome loads `<state>/agent-package-blanket/`. The quiet start (the Mac, below) holds for each profile on its own, with that folder and, for a profile with no `Last Version`, the template's `Last Version` in its place; each profile has its own 15 s note. A profile's Chrome stops for a newer version of the operator's Chrome by the blanket Chrome's rule, at a moment with no use (`stopped` with the reason `idle`); its folder stays. An end that no stop of the service caused (the operator's quit, a crash) sends `stopped` with the reason `exit`, as on Linux. The reasons of a failed start include `the repo's Chrome did not come up on its profile within 15 s after open` and `the repo's Chrome did not get its address proxy's flags`. On a Mac the cap and the idle stop bound the Chromes: no memory guard runs there. `<state>/profiles/` holds `.metadata_never_index` and has a sticky Time Machine exclusion, as the job store of the triggered jobs (an exclusion that the service cannot add or read is a cause of the whole box: the status, above; Spotlight skips the folder by that file only, with no `.noindex` name)."},
  {"file": "C12", "why": "the repo profiles, the daemon's part: max_profiles null by default on every box (the Mac profiles design, 5.5)", "old": "`browser.max_profiles` (an integer; the default 6 on Linux)", "text": "`browser.max_profiles` (a whole number from 1 to 64; `null` by default on Linux and on the Mac, so only the operator's whole number turns repo mode on; on both Macs the operator sets 3, the answer of 2026-12-08)"},
  {"file": "C12", "why": "the repo profiles, the daemon's part: the memory guard and the display on Linux, the button Set up agent template and starts_held (the Mac profiles design, 5.5, 5.6, 5.9)", "old": "the memory guard on each profile's pid; the live view and the recording on the profile's display;", "text": "the memory guard on each profile's pid (Linux with systemd only); the live view and the recording on the profile's display (Linux); on a Mac the agent template's set-up button `Set up agent template` and its status line (the line gives the `none` sentence with its incognito step, also in repo mode: the blanket profile on the Mac, above), and `starts_held` from the quiet gate and the battery gate, with no `control: false` for a gate (the starts that a gate holds, above);"},
  {"file": "C12", "why": "the blanket profile on the Mac: the template's incognito allow, and the template is the Mac's agent template (the Mac profiles design, 5.1)", "old": "So the operator loads the receiver once into the blanket template, a profile at `<state>/blanket-template/profile`, and each blanket folder starts with a copy of two of its files.", "text": "So the operator loads the receiver once into the blanket template, a profile at `<state>/blanket-template/profile`, with 'Allow in Incognito', and each blanket folder starts with a copy of two of its files. It is the Mac's agent template: each repo profile's folder there starts with the same copy (the repo profiles on the Mac, below)."},
  {"file": "C12", "why": "the blanket profile on the Mac: the package folder's pin waits while a Chrome loads it (the Mac profiles design, 5.1)", "old": "before each set-up and each blanket start, while no blanket Chrome and no set-up Chrome runs.", "text": "before each set-up, each blanket start and each start of a repo profile's Chrome, only while no Chrome that loads it runs (the blanket Chrome, the set-up Chrome, a repo profile's Chrome): a new pin waits until then, and while it waits `status` names it with no new key: `operator_text` gets the sentence \"The agent extension <version> waits: this Mac's agent Chromes load it from one folder, and the service writes it when none of them runs.\", where `<version>` is the version of the new pin."},
  {"file": "C12", "why": "the blanket profile on the Mac: the set-up's read needs the incognito allow (the Mac profiles design, 5.1)", "old": "`location` 4 and no disable reason, `extensions.ui.developer_mode` is `true`,", "text": "`location` 4, no disable reason and `incognito` `true` (the operator's 'Allow in Incognito'), `extensions.ui.developer_mode` is `true`,"},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the none sentence: the incognito step, and one name, the agent template (the Mac profiles design, 5.1, 5.9)", "old": "\"The blanket profile is not set up on this Mac. Click Set up blanket profile in the Browser pane; in the Chrome window that opens on this Mac's screen, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path). Load no other extension there. The service closes that window when the extension is loaded.\"", "text": "\"The agent template is not set up on this Mac. Click Set up agent template in the Browser pane; in the Chrome window that opens on this Mac's screen, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'. Load no other extension there. The service closes that window when the extension is loaded.\""},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the off read's lead: a copy of the agent template (the Mac profiles design, 5.9)", "old": "after an off read that sentence starts with \"Chrome turned the agent extension off in the blanket profile (a Chrome update can do this).\"", "text": "after an off read that sentence starts with \"Chrome turned the agent extension off in a copy of the agent template (a Chrome update can do this).\""},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the setting_up sentence: the incognito step, and one name, the agent template (the Mac profiles design, 5.1, 5.9)", "old": "\"The set-up Chrome of the blanket profile is open on this Mac's screen: in it, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path). Load no other extension there. It closes when the extension is loaded, or after 10 minutes.\"", "text": "\"The set-up Chrome of the agent template is open on this Mac's screen: in it, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder <folder> (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'. Load no other extension there. It closes when the extension is loaded, or after 10 minutes.\""},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the failed sentence: one name, the agent template (the Mac profiles design, 5.9)", "old": "\"The set-up of the blanket profile did not finish: <reason>. Click Set up blanket profile in the Browser pane to try again.\"", "text": "\"The set-up of the agent template did not finish: <reason>. Click Set up agent template in the Browser pane to try again.\""},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the op's button: Set up agent template (the Mac profiles design, 5.9)", "old": "The daemon sends it only from the operator's button `Set up blanket profile` on the Browser pane,", "text": "The daemon sends it only from the operator's button `Set up agent template` on the Browser pane,"},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the start's reasons of the template: one name, the agent template (the Mac profiles design, 5.9)", "old": "`the blanket profile is not set up on this Mac; the Browser pane gives the steps`, `the blanket profile's set-up runs`,", "text": "`this Mac's agent template is not set up; the Browser pane gives the steps`, `the agent template's set-up runs`,"},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the start's reason of another extension: one name, the agent template (the Mac profiles design, 5.9)", "old": "`the blanket template holds an extension that is not the agent extension; the Browser pane gives the steps to set it up again`", "text": "`the agent template holds an extension that is not the agent extension; the Browser pane gives the steps to set it up again`"},
  {"file": "C12", "why": "the blanket profile on the Mac: pair 16, the daemon's part: the button Set up agent template (the Mac profiles design, 5.9)", "old": "the button `Set up blanket profile` on `/browser`, which sends `blanket_setup`,", "text": "the button `Set up agent template` on `/browser`, which sends `blanket_setup`,"},
  {"file": "C12", "why": "the blanket profile on the Mac: the set-up sentence also in repo mode, with one name, the agent template (the Mac profiles design, 5.9)", "old": "while `blanket_template` is `none` and a local item of `set_sessions` has `\"blanket\": true`:", "text": "while `blanket_template` is `none` and a local item of `set_sessions` has `\"blanket\": true`, or while the service runs repo profiles (also only while `blanket_template` is `none`; in repo mode the template, its sentence and its button have one name, the agent template, and the button is `Set up agent template`):"},
  {"file": "C12", "why": "the blanket profile on the Mac: the reason of a set-up with no incognito allow (the Mac profiles design, 5.9)", "old": "`Developer mode is off`,", "text": "`Developer mode is off`, `the extension has no access in Incognito`,"},
  {"file": "C12", "why": "the blanket profile on the Mac: the blanket Chrome's pid in the one give-back watcher's set (the Mac profiles design, 5.3)", "old": "with the give-back guard of a start and a give-back watcher while it runs.", "text": "with the give-back guard of a start; while it runs, its pid is in the set of the service's one give-back watcher (the Mac, below)."},
  {"file": "C12", "why": "the Mac's end: the gone Chrome's pid leaves the give-back watcher's set (the Mac profiles design, 5.3)", "old": "as after a crash on Linux, and the give-back watcher ends.", "text": "as after a crash on Linux, and its pid leaves the set of the give-back watcher."},
  {"file": "C12", "why": "the Mac's paragraph of the command: one give-back watcher for every agent Chrome (the Mac profiles design, 5.3)", "old": "The give-back watcher runs for as long as the agent Chrome runs.", "text": "One give-back watcher runs for the service while an agent Chrome runs on the Mac: the agent Chrome, the blanket Chrome, each repo profile's Chrome and the copy's Chrome of a seed. It reads `give-back-agents.json` in the state folder each second: the pid and start time of each agent Chrome that runs, which the service writes (atomic, mode 0600) at its own start and at each start and stop of an agent Chrome. A front app whose pid is in that set and that runs the app's bundle is an agent Chrome: the watcher never gives the front back to it, and a click on the window of any agent Chrome is the operator's. The service ends the watcher when the set is empty."},
  {"file": "C12", "why": "the Mac's quiet start: each repo profile's Chrome has its rules on its own (the Mac profiles design, 5.2)", "old": "and its part has no 15 s note.", "text": "and its part has no 15 s note. Each repo profile's Chrome on the Mac has the rules of this item on its own (the repo profiles on the Mac, above)."},
  {"file": "C12", "why": "the repo profiles, the status: the Mac's Time Machine exclusion is a cause of the whole box (the Mac profiles design, 5.5)", "old": "or it is not the service user's with mode 0700; or the folder of `link.sock` takes no new socket.", "text": "or it is not the service user's with mode 0700; on the Mac, the service cannot add or read the folder's Time Machine exclusion (the repo profiles on the Mac, below); or the folder of `link.sock` takes no new socket."},
  {"file": "C12", "why": "the data of the reads: the status key starts_held (the Mac profiles design, 5.6)", "old": "", "text": "`status` gets the key `starts_held` (with the feature `starts_held` only): `null`, or the hold in force from the last `config`, `{\"gate\",\"until_ms\"}`, while a gate of the daemon holds the starts (the starts that a gate holds, below)."},
  {"file": "C12", "why": "the fake service: its hello has starts_held, its config takes the key by the service's rule, and its status gives it (the Mac profiles design, 5.6)", "old": "Its hello also has the feature `repo_profiles` (the repo profiles, above), with the fake's own rules of it below.", "text": "Its hello also has the feature `repo_profiles` (the repo profiles, above), with the fake's own rules of it below. Its hello also has the feature `starts_held` (the starts that a gate holds, above): its `config` takes `starts_held` by the service's rule, and its `status` gives it."},
];
const MAC_PROFILES_AFTER: [string, number][] = [
  ["The service's hello has it on Linux and on the Mac, and only in the hello on the control door, as `blanket_scope`.", 1],
  ["While the hold keeps Chrome off, `state` is `off`.", 4],
  ["so a grant is lost at an older service's next seal of that record.", 10],
  ["With repo profiles, `chrome_pid`, `last_stop`, `hold_off_until`, `receiver_off` and `cookie_loss` are `null`.", 31],
];

/** A text of an earlier part as it is now: each old text of MAC_PROFILES, then of part 3's TRAVEL, reads as its new text. */
// C12, the stops (chrome-extension's C4, the close before a stop; the receiver 0.3.33): before a signal the service closes
// every window of the Chrome through its receiver, so Chrome writes its last batch of cookie and site-data changes, which
// a SIGTERM drops; the service's own stop gives the close 0.5 s on Linux and 2 s on a Mac.
const STOP_CLOSE: { why: string; old: string; text: string }[] = [
  { why: "the step before a stop's signal, and its fallback",
    old: "the folders stay. A fail-closed stop of one profile's Chrome stops only that Chrome.",
    text: "the folders stay. Before the service signals a Chrome that it stops (a profile's, a travel's, the shared profile's or the blanket Chrome, but not at the blanket Chrome's end, whose folder goes), it sends `close_all` (chrome-extension's C4, the close before a stop; the receiver 0.3.33) when that Chrome's receiver is linked and its hello lists `close_all`, waits at most 3 s for the answer and at most 1 s more for the Chrome's exit (at the service's own stop both together at most 0.5 s on Linux and 2 s on a Mac), and signals only a Chrome that still runs; the request goes only on the link's connection of the stop's ask. On a Mac the `jobs` profile's Chrome gets no `close_all`: it starts with no window and its job windows are private, so the receiver would first open a window (minimized, in the Dock), and a Mac Chrome writes nothing at its last window's close; its log says so in one line, and the stop signals it as before (a stop that is not urgent first waits, below). With no link, no feature or a failed request it signals at once, as before; then, and also when the answer says that the receiver could not list the windows or closed fewer than it had to (`listed` false, or `closed` below `windows`), its log says that what the Chrome's pages wrote in the last seconds may be lost. A fail-closed stop of one profile's Chrome stops only that Chrome." },
  { why: "the service's own stop: the close's time in each Chrome's stop",
    old: "The stop of each Chrome has at most 5 s after its SIGTERM and 2 s after a SIGKILL, and the profiles stop together.",
    text: "The stop of each Chrome has at most 0.5 s for its close on Linux and 2 s on a Mac (the stops, above), then at most 5 s after its SIGTERM and 2 s after a SIGKILL, and the profiles stop together." },
  { why: "the service's own stop: the close's time in the sums",
    old: "So on Linux the service's stop takes at most 2 s + 7 s = 9 s of the 10 s that its unit gives it (`TimeoutStopSec=10`), and on the Mac at most 8 s + 7 s = 15 s of the 20 s that launchd",
    text: "So on Linux the service's stop takes at most 2 s + 0.5 s + 7 s = 9.5 s of the 10 s that its unit gives it (`TimeoutStopSec=10`), and on the Mac at most 8 s + 2 s + 7 s = 17 s of the 20 s that launchd" },
];
// The manager and agentwatch's lead, 2026-12-21 (aw-lead's explicit OK of this text, 2026-12-21): on a Mac the close makes
// Chrome write no cookies (a Mac Chrome keeps its profile after its last window), so a stop that is not urgent waits for
// Chrome's commit timer, at most 30 s after a change.
const MAC_STOP_WAIT = {
  old: "may be lost. A fail-closed stop of one profile's Chrome stops only that Chrome.",
  text: "may be lost. On a Mac, a stop that is not urgent also waits after the close until 31 s after the Chrome's last write that the service knows (its last use, or the end of a travel's import into it), at most 31 s: Chrome writes its cookies at most 30 s after a change, and a Mac Chrome keeps its profile after its last window. The stops that wait are a profile's or a travel's stop by idle, cap, program or travel, and the shared profile's and the blanket Chrome's stop by use or for a restart (a new Chrome version or extension, a Chrome with no window); a stop just before the Chrome's folder goes (a program's removal, a travel's end) does not wait. The service's own stop, a fail-closed stop, receiver_missing, the switch-off and the operator's stop do not wait, and each of them ends a wait that runs. A fail-closed stop of one profile's Chrome stops only that Chrome.",
};
// The manager's decision of 2026-12-22 (aw-lead OKs this text before the merge): a close whose link closes while it runs
// is a close under way (the Chrome side closed the link at both measured stops of a travel's Chrome on a Mac), and with
// --exit-timeout (the plist's ExitTimeOut) the service's own stop on a Mac waits for the last write too.
const OWN_STOP: { why: string; old: string; text: string }[] = [
  { why: "the stops: a close whose link closes while it runs",
    old: "With no link, no feature or a failed request it signals at once, as before;",
    text: "A request that fails because the link's connection closed while it ran (the Chrome side can close it as the windows close) counts as a close under way: the stop waits for the Chrome's exit as after an answer, within the same bounds, and signals only a Chrome that still runs; its log says that the link closed during the close, and, when the stop signals the Chrome, that what the Chrome's pages wrote in the last seconds may be lost. With no link, no feature or another failed request it signals at once, as before;" },
  { why: "the stops on a Mac: the service's own stop waits with --exit-timeout",
    old: "The service's own stop, a fail-closed stop, receiver_missing, the switch-off and the operator's stop do not wait, and each of them ends a wait that runs.",
    text: "The service's own stop waits too, but only with the option `--exit-timeout <seconds>` of agent-browser's command, which agentwatch's plist gives with the same value as its launchd `ExitTimeOut` (a whole number from 1 to 3600; an empty or other value is a usage error, and the service does not start). Then each Mac Chrome that it stops waits as a stop that is not urgent does (a profile's, also the `jobs` profile's, and a travel's; the shared profile's Chrome stays running, and the blanket Chrome, whose folder goes at the service's stop, does not wait), and each wait, also one that runs, ends at the latest 10 s before that time, counted from the start of the service's stop (5 s + 2 s for the signals, and 3 s to spare). The profiles stop together, so the longest wait bounds the stop. Without the option, or when that time has passed, the service's own stop does not wait; on Linux the option changes nothing, and the service logs that in one line. A fail-closed stop, receiver_missing, the switch-off and the operator's stop do not wait, and each of them, and the service's own stop when it does not wait, ends a wait that runs." },
  { why: "the shutdown budget: the default ExitTimeOut only without the plist's",
    old: "(launchd's default `ExitTimeOut`: the job's plist sets none)",
    text: "(launchd's default `ExitTimeOut`, when the job's plist sets none)" },
  { why: "the shutdown budget: the plist's ExitTimeOut with --exit-timeout",
    old: "and in the one-profile way only the blanket Chrome stops after the writes (the shared profile's Chrome stays).",
    text: "and in the one-profile way only the blanket Chrome stops after the writes (the shared profile's Chrome stays). With `--exit-timeout` (the stops, above) launchd gives the plist's `ExitTimeOut` in place of the 20 s; the waits for the last write come after the close and end at the latest 10 s before it, counted from the start of the service's stop, so the stops of the Chromes end at least 3 s before it." },
];
/** A text as OWN_STOP changed it; a text that holds a new text already stays as it is. */
const ownStopNow = (t: string) => OWN_STOP.reduce((x, e) => (x.includes(flat(e.text)) ? x : x.replace(flat(e.old), () => flat(e.text))), flat(t));
/** A text as MAC_STOP_WAIT, then OWN_STOP changed it. */
const macStopWaitNow = (t: string) => ownStopNow(flat(t).replace(flat(MAC_STOP_WAIT.old), () => flat(MAC_STOP_WAIT.text)));
/** A text as STOP_CLOSE, then MAC_STOP_WAIT and OWN_STOP changed it. */
const stopCloseNow = (t: string) => macStopWaitNow(STOP_CLOSE.reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t)));

test("C12's stops: the close of every window before a stop's signal, its bounds and its fallback, exactly; the old texts are gone; the values are the code's; no board ID", async () => {
  const c = await import("../src/service/unit/close-all.ts");
  const part = await import("../src/service/profiles/part.ts");
  const unit = await import("../src/service/unit/unit.ts");
  for (const e of STOP_CLOSE) {
    assert.ok(says(C12, macStopWaitNow(e.text)), `${e.why}: the new text`);
    assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  assert.deepEqual([c.CLOSE_ALL_FEATURE, c.CLOSE_ALL_OP], ["close_all", "close_all"], "the receiver's feature and request");
  assert.deepEqual([c.CLOSE_ALL_WAIT_MS, c.CLOSE_SETTLE_MS, c.CLOSE_SHUTDOWN_MS, c.CLOSE_SHUTDOWN_MS_MAC], [3_000, 1_000, 500, 2_000], "the 3 s, the 1 s, and the service's own stop's 0.5 s and 2 s");
  assert.deepEqual([unit.TERM_GRACE_MS, unit.KILL_WAIT_MS], [5_000, 2_000], "the 5 s after a SIGTERM and the 2 s after a SIGKILL");
  assert.equal(part.DISK_KEEP_SHUTDOWN_MS + c.CLOSE_SHUTDOWN_MS + unit.TERM_GRACE_MS + unit.KILL_WAIT_MS, 9_500, "Linux: 9.5 s of the 10 s");
  assert.equal(part.DISK_KEEP_SHUTDOWN_MS_MAC + c.CLOSE_SHUTDOWN_MS_MAC + unit.TERM_GRACE_MS + unit.KILL_WAIT_MS, 17_000, "the Mac: 17 s of the 20 s");
  assert.doesNotMatch(JSON.stringify(STOP_CLOSE), BOARD_ID);
});

test("C12's stops on a Mac: a stop that is not urgent waits after the close until 31 s after the Chrome's last known write, at most 31 s; the urgent stops do not wait and end a wait; the old text is gone; the values are the code's; no board ID", async () => {
  const c = await import("../src/service/unit/close-all.ts");
  assert.ok(says(C12, ownStopNow(MAC_STOP_WAIT.text)), "the new text, as OWN_STOP changed it");
  assert.ok(!says(C12, MAC_STOP_WAIT.old), "the old text is gone");
  assert.equal(c.WRITE_WAIT_MS, 31_000, "the 31 s");
  assert.deepEqual([...c.WRITE_WAIT_STOPS].sort(), ["cap", "idle", "move", "program", "travel"], "idle, cap, program and travel; the shared profile's and the blanket Chrome's stop by use is idle, and their restart is move");
  assert.doesNotMatch(JSON.stringify(MAC_STOP_WAIT), BOARD_ID);
});

test("C12's stops: a close whose link closes while it runs is a close under way; on a Mac the service's own stop waits for the last write with --exit-timeout, 10 s before that time at the latest; each text exactly, the replaced texts gone, the values the code's; no board ID", async () => {
  const part = await import("../src/service/profiles/part.ts");
  const unit = await import("../src/service/unit/unit.ts");
  const main = await import("../src/service/main.ts");
  const p = REPO_PART();
  for (const e of OWN_STOP) {
    assert.ok(says(p, e.text), `${e.why}: the new text`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.why}: the old text is gone`);
  }
  assert.equal(part.EXIT_SPARE_MS + unit.TERM_GRACE_MS + unit.KILL_WAIT_MS, 10_000, "10 s before that time: 5 s + 2 s for the signals, and 3 s to spare");
  assert.equal(part.exitWaitMs(60, 8_000), 42_000, "counted from the start of the service's stop");
  assert.equal(main.EXIT_TIMEOUT_MAX_S, 3600, "a whole number from 1 to 3600");
  for (const v of ["", "0", "3601", "6.5"]) assert.throws(() => main.exitTimeoutOption({ "exit-timeout": v }), v);
  assert.deepEqual([main.exitTimeoutOption({ "exit-timeout": "1" }), main.exitTimeoutOption({ "exit-timeout": "3600" })], [1, 3600]);
  const svc = read("src/service/service.ts");
  assert.ok(svc.includes("await profiles?.shutdown(shutdownWait({ darwin, exitTimeoutS: o.exitTimeoutS, elapsedMs: performance.now() - begun }));"), "the service gives the profiles' stops the time left, on a Mac only");
  assert.deepEqual([part.shutdownWait({ darwin: true, exitTimeoutS: 60, elapsedMs: 8_000 }), part.shutdownWait({ darwin: false, exitTimeoutS: 60, elapsedMs: 0 })], [{ waitMs: 42_000 }, {}], "Linux never waits");
  assert.doesNotMatch(JSON.stringify(OWN_STOP), BOARD_ID);
});

test("C12's stops on a Mac: the service's stop before a program's folder goes and the serving box's stop before a travel's folder goes do not wait; the program's end and the way back keep the wait", () => {
  const svc = read("src/service/service.ts");
  assert.ok(svc.includes("await registry.has(key)?.stopFor(\"program\", null, { folderGoes: true });\n        await forgetProgram(key);"), "the program's removal");
  assert.ok(svc.includes("void registry.has(item.key)?.stopFor(\"program\");"), "the program's end, whose folder stays");
  const serving = read("src/service/travel/serving.ts");
  assert.ok(serving.includes("if (!(await this.stopChrome(t, { folderGoes: true })) || !this.removeFile(join(this.o.state, TRAVEL_DIR, t.travel))) {"), "the travel's end");
  assert.equal(serving.split("folderGoes: true").length - 1, 1, "only the travel's end");
});
const profilesNow = (t: string) => travelNow(MAC_PROFILES.filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t)));
/** The new item of MAC_PROFILES that starts with these words, as part 3's TRAVEL changed it. */
const profilesItem = (start: string) => travelNow(MAC_PROFILES.find((e) => !e.old && e.text.startsWith(start))!.text);

test("the Mac profiles design, part 2: C12 says each text of MAC_PROFILES exactly (as part 3's TRAVEL, the job window's JOB_WINDOW and UPDATE_START changed it), each new item in its place, and no replaced text; no board ID", () => {
  assert.equal(MAC_PROFILES.length, 33);
  for (const e of MAC_PROFILES) {
    assert.ok(says(C12, updateStartNow(programsNow(jobWindowNow(travelNow(e.text))))), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  for (const [end, at] of MAC_PROFILES_AFTER) assert.ok(flat(C12).includes(updateStartNow(jobWindowNow(travelNow(`${flat(end)} - ${flat(MAC_PROFILES[at].text)}`)))), `right after its item: ${MAC_PROFILES[at].why}`);
  assert.ok(!MAC_PROFILES.some((e) => e.text.includes("<open point")) && !C12.includes("<open point"), "each open point has the lead's answer");
  assert.doesNotMatch(JSON.stringify(MAC_PROFILES), BOARD_ID);
});

test("the starts that a gate holds (the Mac profiles design, 5.6): the vectors' startsHeld, read by startsHeldAfter and heldAnswer as C12 says; each 503 is C11's text, and the hello of the fake and of a service with the feature list starts_held", async () => {
  const S = await import("../src/service/starts-held.ts");
  const v = control.startsHeld;
  assert.equal(v.feature, S.STARTS_HELD_FEATURE);
  assert.ok(v.hello.side === "service" && v.hello.features.includes(v.feature), "a service's hello with the feature");
  assert.ok(control.hellos.find((h: any) => h.line.features.includes("fake")).line.features.includes(v.feature), "the fake's hello");
  assert.equal(control.requests.find((x: any) => x.req.id === "q1").res.data.starts_held, null, "q1: the fake with no hold");
  const item = profilesItem("The starts that a gate holds");
  assert.ok(item.includes("`null`, or `{\"gate\":\"quiet\"|\"battery\",\"until_ms\":<int>|null}`") && item.includes("A `config` with no such key holds nothing.") && item.includes("A `starts_held` of another form keeps the last hold, and the service logs that, with no value in the line."));
  let held: unknown = null;
  const forms = new Set<string>();
  for (const c of v.configs) {
    assert.deepEqual(c.res, { t: "res", id: c.req.id, ok: true, data: {} }, c.note);
    const { t, id, op, by, ...keys } = c.req;
    const logs: string[] = [];
    const after = S.startsHeldAfter(held as never, keys, (l) => logs.push(l));
    assert.deepEqual(after, c.held, c.note);
    assert.equal(logs.length, c.bad ? 1 : 0, c.note);
    if (c.bad) {
      assert.deepEqual(after, held, `${c.note}: the last hold stays`);
      const value = JSON.stringify(keys.starts_held);
      for (const bit of [value, ...(isObj(keys.starts_held) ? Object.values(keys.starts_held).filter((x) => x !== null).map(String) : [String(keys.starts_held)])]) assert.ok(!logs[0].includes(bit), `${c.note}: no value in the line: ${logs[0]}`);
    }
    forms.add(!Object.hasOwn(keys, "starts_held") ? "no key" : keys.starts_held === null ? "null" : c.bad ? "bad" : `${keys.starts_held.gate} ${keys.starts_held.until_ms === null ? "null" : "end"}`);
    held = after;
  }
  assert.deepEqual([...forms].sort(), ["bad", "battery null", "no key", "null", "quiet end", "quiet null"], "a config of each form");
  const c11 = flat(C11);
  const gates = new Set<string>();
  for (const a of v.answers) {
    assert.equal(a.status, 503, a.note);
    assert.deepEqual(S.heldAnswer(a.held, a.now), { text: a.body, retryAfter: a.retryAfter }, a.note);
    const form = a.held.gate === "quiet" && a.held.until_ms !== null ? S.STARTS_HELD_TEXT.quietUntil("<HH:MM>") : a.body;
    assert.ok(c11.includes(`503 \`${form}\``), `${a.note}: C11's text`);
    if (a.held.gate === "battery" || a.held.until_ms === null) assert.equal(a.retryAfter, 60, a.note);
    else assert.equal(a.retryAfter, Math.max(1, Math.ceil((a.held.until_ms - a.now) / 1000)), `${a.note}: the whole seconds to until_ms, at least 1`);
    gates.add(`${a.held.gate} ${a.held.until_ms === null ? "null" : "end"}`);
  }
  assert.deepEqual([...gates].sort(), ["battery end", "battery null", "quiet end", "quiet null"], "the 503 of each form");
  assert.ok(item.includes(`\`${S.STARTS_HELD_TEXT.quiet}\` with \`Retry-After: 60\``), "C12's text of a quiet window with no end");
  for (const st of v.starts) {
    if (st.req.by.kind === "operator") { assert.equal(st.res.ok, true, st.note); continue; }
    assert.deepEqual(st.res, { t: "res", id: st.req.id, ok: false, error: S.heldAnswer(st.held, 0).text }, `${st.note}: the gate's text, in C11's words`);
  }
  assert.ok(item.includes("its error is the gate's text, in the same words as C11's 503 of `starts_held`"));
  assert.doesNotMatch(JSON.stringify(v), BOARD_ID);
});

test("the agent template (the Mac profiles design, 5.1, 5.9): the code's operator sentences and start reasons are C12's pair 16, with the incognito step and one name, the agent template, and its button Set up agent template", async () => {
  const T = await import("../src/service/blanket/template.ts");
  const row = (why: string) => MAC_PROFILES.find((e) => e.why.includes(`pair 16, ${why}`))!.text;
  assert.equal(`"${T.TEMPLATE_TEXT.none("<folder>")}"`, row("the none sentence"));
  assert.equal(`"${T.TEMPLATE_TEXT.settingUp("<folder>")}"`, row("the setting_up sentence"));
  assert.equal(`"${T.TEMPLATE_TEXT.failed("<reason>")}"`, row("the failed sentence"));
  assert.ok(row("the off read's lead").endsWith(` "${T.TEMPLATE_TEXT.offLead.trim()}"`));
  const step = "choose the folder <folder> (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'. Load no other extension there.";
  for (const s of [T.TEMPLATE_TEXT.none("<folder>"), T.TEMPLATE_TEXT.settingUp("<folder>")]) assert.ok(s.includes(step), s.slice(0, 80));
  for (const s of [T.TEMPLATE_TEXT.none("<folder>"), T.TEMPLATE_TEXT.settingUp("<folder>"), T.TEMPLATE_TEXT.failed("<reason>")]) assert.ok(says(C12, `"${s}"`), `C12 gives the sentence: ${s.slice(0, 80)}`);
  assert.ok(says(C12, "the operator's button `Set up agent template` on the Browser pane") && says(C12, "the button `Set up agent template` on `/browser`"), "the button's label");
  assert.ok(!says(C12, "Set up blanket profile") && !says(C12, "The blanket profile is not set up") && !says(C12, "the blanket template holds"), "no old name of the template or its button");
  for (const r of [T.TEMPLATE_START.none, T.TEMPLATE_START.settingUp, T.TEMPLATE_START.other]) assert.ok(says(C12, `\`${r}\``), `the start's reason: ${r}`);
  assert.equal(T.TEMPLATE_START.none, T.TEMPLATE_START.profile, "the blanket Chrome's and a profile's start reason: one text");
  assert.equal(T.SETUP_REASON.incognito, "the extension has no access in Incognito");
  assert.ok(says(C12, `\`Developer mode is off\`, \`${T.SETUP_REASON.incognito}\`,`), "the list of set-up reasons");
  assert.ok(profilesItem("The repo profiles on the Mac").includes(`each start of a profile's Chrome fails with \`${T.TEMPLATE_START.profile}\``) && says(C12, `\`${T.TEMPLATE_START.profile}\``), "a profile's start reason");
});

// ---- The travel (the Mac profiles design, part 3) ----
// docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md (section 6) and the plan
// docs/superpowers/plans/2026-12-08-mac-profiles-part-3.md, task 1, with the lead's answers to its open points and the
// daemon lead's later notes. Each changed or new text of C12, exactly; each old text that the new one does not hold
// is gone. A row with no old is a new item, and TRAVEL_AFTER gives the end of the item right before it.
const TRAVEL: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the hello's feature list: the new item of travel (the Mac profiles design, 6.4, 6.5)", "old": "", "text": "The feature name `travel` (the Mac profiles design, part 3) joins that list too: the ops `travel_key_new`, `travel_key`, `travel_take`, `travel_sent` and `travel_end`, the events `travel_send` and `travel`, the keys `travel_key` and `travels` of `status`, and the field `travel` of a `remote` item and of a row of `profiles` (the travel, below). The service's hello has it on Linux and on the Mac. The daemon's hello lists `travel` too: the service sends the two events only to a daemon whose hello lists it."},
  {"file": "C12", "why": "--hello: travel comes only in the hello on the control door (the Mac profiles design, 6.4)", "old": "`pagefetch_starts`, `mac_quiet_start` and `starts_held` also come", "text": "`pagefetch_starts`, `mac_quiet_start`, `starts_held` and `travel` also come"},
  {"file": "C12", "why": "the field rules: a remote item's travel (the Mac profiles design, 6.8)", "old": "`remote[].list` matches the scope pattern.", "text": "`remote[].list` matches the scope pattern. To a service whose hello lists `travel`, a `remote` item can have `travel`, a travel's key: `t-` and 16 lowercase hex digits."},
  {"file": "C12", "why": "the data of the reads: a remote item's travel in status (the Mac profiles design, 6.8)", "old": "as `{\"scope\",\"box\",\"list\",\"mcp_token\":true}`.", "text": "as `{\"scope\",\"box\",\"list\",\"mcp_token\":true}`, with `travel` when the item has one."},
  {"file": "C12", "why": "the data of the reads: the new item of the status keys travel_key and travels (the Mac profiles design, 6.5, 6.6)", "old": "", "text": "`status` gets the keys `travel_key` and `travels` (with the feature `travel` only): the travel key's state, and a row for each travel that the service holds (the travel, below)."},
  {"file": "C12", "why": "the repo profiles, the status: a row's travel while the profile is away (the Mac profiles design, 6.6)", "old": "\"seed\",\"receiver_off\",\"cookie_loss\"}`.", "text": "\"seed\",\"receiver_off\",\"cookie_loss\"}`, with the feature `travel` also `travel`: `null`, or the key of the travel that holds the profile away (the travel, below); while it is not `null`, the row's `state` is `stopped` and its `agent_text` is C11's away text."},
  {"file": "C12", "why": "the event stream: travel_send and travel (the Mac profiles design, 6.4, 6.6)", "old": "and `stopped` has the reasons `cap`, `exit` and `failed_closed` too (the repo profiles, above).", "text": "and `stopped` has the reasons `cap`, `exit` and `failed_closed` too (the repo profiles, above). With the feature `travel` the service also sends `travel_send` and `travel` (the travel, above)."},
  {"file": "C12", "why": "the log rule: no travel part, key note, travel key or route body field (the Mac profiles design, 6.5)", "old": "a cookie, a storage value or a payload.", "text": "a cookie, a storage value, a payload, a travel part, a key note, a travel key or a field of a travel route's body."},
  {"file": "C12", "why": "the stored sign-ins, the events: a travelled scope with stored sign-ins passes check 1 (the Mac profiles design, 6.8)", "old": "A call that a remote token admitted never gets past the method's check 1 (C11): it sends", "text": "A call that a remote token admitted never gets past the method's check 1 (C11), unless its scope has a travel (C11, the travel): it sends"},
  {"file": "C12", "why": "the starts that a gate holds: never a travel's export or import, on either box and in either direction; a travel's Chrome and a new travel's start (the Mac profiles design, 6.11)", "old": "except the operator's `start` and send (`import`): of a profile's Chrome, the shared profile's Chrome and the blanket Chrome.", "text": "except the operator's `start` and send (`import`) and each export and import of a travel, on either box and in either direction (the origin's export on the way out, the serving box's import on the way out, the serving box's export on the way back and the origin's import on the way back: the travel, below): of a profile's Chrome, a travel's Chrome, the shared profile's Chrome and the blanket Chrome. It holds a new travel's start on the serving box: the service answers the first call with the gate's 503 and sends no `start`."},
  {"file": "C12", "why": "the row config: starts_held holds no export and no import of a travel (the Mac profiles design, 6.11)", "old": "`starts_held` holds each start except the operator's `start` and send (`import`) while a gate of the daemon holds", "text": "`starts_held` holds each start except the operator's `start` and send (`import`) and each export and import of a travel, on either box and in either direction (the travel, below), while a gate of the daemon holds"},
  {"file": "C12", "why": "the Mac's one give-back watcher: each travel's Chrome too (the Mac profiles design, 6.11)", "old": "each repo profile's Chrome and the copy's Chrome of a seed.", "text": "each repo profile's Chrome, each travel's Chrome and the copy's Chrome of a seed."},
  {"file": "C12", "why": "the repo profiles, the stops: stop --all stops each travel's Chrome and deletes travel.noindex (the Mac profiles design, 6.10)", "old": "`agent-browser service stop --all` stops them too. A limit:", "text": "`agent-browser service stop --all` stops them too, and each Chrome on `<state>/travel.noindex/t-<16 hex>/profile`; then it deletes `<state>/travel.noindex` with no link followed (the travel, above). A limit:"},
  {"file": "C12", "why": "the repo profiles, the daemon's part: the remote items to a service with travel while a cap is sent (the Mac profiles design, 6.12)", "old": "with `null` as the way back, and `\"remote\":[]` while it sends a cap;", "text": "with `null` as the way back, and, while it sends a cap, `\"remote\":[]` to a service whose hello lacks `travel` (to one whose hello lists it, the `remote` items, with `travel` once a travel holds them: the travel, above);"},
  {"file": "C12", "why": "the repo profiles, the remote items: a browser only through a travel (the Mac profiles design, 6.12)", "old": "The remote items. Until part 3 of the design (a repo's profile that travels to another box), a `remote` item of `set_sessions` gets no browser while repo profiles run.", "text": "The remote items. With the feature `travel` a `remote` item gets a browser only through a travel, in both ways, never in a Chrome of this box's own profiles (the travel, below); the rest of this item holds for a service whose hello lacks `travel`. Without it, a `remote` item of `set_sessions` gets no browser while repo profiles run."},
  {"file": "C12", "why": "the repo profiles: the new item of the travel (the Mac profiles design, part 3: 6.1 to 6.12)", "old": "", "text": "The travel (the Mac profiles design, part 3). A travel moves one repo profile's state (its cookies, the `localStorage` and IndexedDB of its origins, and the stored sign-ins whose `repos` hold its key) from its box (the origin) to a fresh folder on a Mac whose `browser.remote_serve` is on (the serving box), and back. Its key is `t-` and 16 lowercase hex digits, made by the origin. The daemons and the gateways carry its messages and keep none of its state: each clock, wait and resend is the service's. - The travel key. `travel_key_new` (`kind: daemon`, no field) answers `{\"key\":{\"v\":1,\"secret\":\"<base64>\",\"public\":\"<base64>\"}}` (a new X25519 pair, 32 bytes each) for agentwatch's `tokens/agent-browser/travel-key.json`, in force only after a `travel_key` gives it back; while a key is in force, and after a `travel_key` of `{\"v\":0}` on the connection, it errors with `travel key exists`. The daemon sends it only when it holds no key file, before `travel_key`, and never for a damaged file, so a damaged file refuses travels and is never replaced in silence. `travel_key` (`kind: daemon`, field `key`) comes at each connect after `config` and `set_sessions`, before any other travel op but that `travel_key_new`, and answers `{\"public\":\"<base64>\"}`, or `{\"public\":null}` for `{\"v\":0}` or a `public` that is not its `secret`'s: then each travel gets `key_damaged`. The public half goes in this answer and in `status`, never in the hello. - The carrier. The event `travel_send` (`send`, unique on its connection; `box`, the peer's; `kind`; the kind's body fields) goes only to a daemon whose hello lists `travel`, and again on the next connection while it has no outcome. The op `travel_sent` (`kind: daemon`: `send`; `outcome` `ok`, `refused`, `unreachable`, `too_old` or `busy`; `code` or `null`; `data`, the answer's fields with `ok`, the refusal's fields with `refused`, else `{}`; for `start` `peer_key`, this box's pin of the peer's travel key) answers `{}`. The op `travel_take` (`kind: daemon`: `box`, `kind`, the kind's body fields, for `start` also `scope` and `peer_key`) gets the kind's answer fields at once, or the error of a code with its fields in `refusal` beside `error`: `{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"<code>\",\"refusal\":{...}}`, with `{}` for a code with no field; the long work runs after the answer. After `unreachable` or `busy` a sender waits 5 s, doubled to at most 60 s, until its own deadline; after `too_old` it sends that message no more. The daemon waits 12 s for the answer of `travel_take` and 5 s for each other travel op. It gives each `travel_send` a `travel_sent` within 45 s (`unreachable` when its gateway gave none), and `busy` while 16 sends of the service wait. - The kinds (body; answer; where it arrives): `start` (`session`; `travel`, `repo`, `joined`; the origin), `key` (`travel`, `dir`, `note`; none; the sender of `dir`), `ready` (`travel`, `dir`, `seal`, `count`; none; the receiver of `dir`), `part` (`travel`, `dir`, `seal`, `index`; these, `count` and `part`; the sender), `imported` (`travel`, `dir`, `seal`; none; the sender), `renew` (`travel`, `renewal`; `renewal`, `end`; the origin), `end` (`travel`, `mode`, `reason`, with `too_large` also `mib`; none; the serving box), `gone` (`travel`, `reason`; none; the origin). `end`'s `mode` is `back` or `drop`, and its `reason` `take_back`, `revoke`, `discard`, `too_large` or `failed`; `gone`'s `reason` is `end_passed`, `reboot`, `renewal_refused`, `switch_off` or `failed`. `dir` is `out` (the origin seals) or `back`; `seal` is 1 to 2^31 - 1, one more at each new seal; `renewal` is an integer from 1; `count` is 1 to 256; `index` is below `count`; `note` is base64 of at most 4096 characters, and `part` base64 of at most 524288 sealed bytes (at most 699052 characters). The codes: `travel_refused` with `reason` (`no_session`, `access_off`, `no_grant`, `no_pin`, `key_changed`, `key_damaged`, `in_use`, `away` with `box` and `back_by_ms`, `stopped`, `shared_mode`), `travel_unknown`, `travel_ended`, `travel_seal_stale` with `seal`, and `travel_part_missing`. A repeat does no harm: one repo's `start` from one box gives the same travel (`joined` `true`), a new note makes a new seal, a higher `seal` replaces the parts received, and `part` is a read. - `travel_end` (`travel`; `mode` `back` or `drop`; `why` `take_back`, `revoke`, `discard`, `switch_off`, `serve_off` or `quiet`; `kind: operator`, `token` or `daemon`) ends a travel by the way back or with none. The daemon sends `quiet` with `back` for each travel that its service serves (5 minutes before each quiet window: today 09:55Z and 20:25Z, Monday to Friday, on a Mac where the windows apply), and for each travel that its service starts to serve from then until the window opens again: the service has no calendar of them. A `drop` at the origin (the early discard) takes only `kind: operator`, and its confirm is the daemon's. On the serving box a `drop` takes only `kind: daemon` with `why` `switch_off` or `serve_off`, after the daemon's limit for the way back. Any other `drop` gets `not the operator`. A travel that the service does not hold gets `no such travel`. `data`: `{}`. - The seal and the bundle (the design, 6.5). HPKE (RFC 9180) auth mode, DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-256-GCM: the receiver of a `dir` sends the public half of an own key (in memory only) in `key`'s note, sealed from its travel key to the sender's pinned one; the sender seals the bundle from its travel key to that own key, in parts of at most 524240 plain bytes, each AES-256-GCM under the context's exported key and bound to the travel, `dir`, `seal`, its index and the count. The info binds both travel keys' public halves (the auth mode binds them too), the travel, `dir`, the repo key, and a bundle's `seal`. The bundle is JSON of at most 64 MiB: `v`, `repo`, `cookies`, `storage`, `too_large` and, on the way out only, `sign_ins` and `idle_stop_minutes`. A part, a key note, a travel key, a pay key and a sealed card go only in the travel's lines and where this item keeps them (the pay key's public half in `travel.json`, its private half in the serving box's memory), never in an argument, an event, a status or a log. - The export and the import (the design, 6.2 and 6.3): the cookies by `Storage.getCookies`; the storage by C4's `export_storage` (`max_bytes` 8388608, only to a receiver with the feature `export_storage`, with C4's wait of 120 s) of the 64 newest origins of `<state>/profiles/<key>/origins.json` (0600: the origins of the main frames that the profile's tabs committed, newest first, at most 512), on the serving box's way back, of the travel folder's `origins.json` (the travel's commits newest first, then the bundle's origins; the same rules), else of the `https` origins of its cookies' hosts; at most 8 MiB for each origin and 64 MiB in all (cookies alone over it end the travel with `too_large`); the granted stored sign-ins only while the store is open. The Chrome of an export or an import starts for that work alone (no use, no event, no share of the cap), and `starts_held` holds no export and no import of a travel, on either box and in either direction; it holds a new travel's start on the serving box (the starts that a gate holds, above). - The lease at the origin. `<state>/profiles/<key>/travel.json` (0600) is the truth; the outgoing parts wait in `travel-out/` beside it until `imported`. Once the way-out import is confirmed, and again after each start of the service while the lease holds, the origin sends `key` with `dir` `back`. The serving box keeps the latest such note. `start` gets `no_session` (no profile), `stopped` (`control` `false`), `key_damaged`, `in_use` (a use) or `away` (away to another box, or `returning`); else the service writes `travel.json`, answers, and stops the profile's Chrome (`stopped` with `idle`). The lease ends 30 minutes after `start`'s receipt on the origin's clock; a `renew` received at `r` moves it to `r` plus 30 minutes when later. While it holds, the profile starts no Chrome for a use or a seed, a local use gets C11's away 503, and a send gets `The sign-in for <domain> was not sent: this repo's browser is on another box now (<box>).` At `ready` back the lease is `returning` for at most 10 minutes, also past its end; then the import, `imported` back and `ended`; no bundle is imported twice. A loss (no `ready` back by the end, no import in `returning`, or a `gone`): the profile is used as it left, `travel` goes with `lost`, each later message of that travel gets `travel_ended`, and `operator_text` gets `The browser state of the repo <repo> did not come back from <box>: its changes there since <HH:MM> UTC are lost, and the repo uses its state from before the trip.` until the repo's next travel. `travel_end` `back` sends `end` back, and each `renew` answers `end` `true` until `ready` back; `drop` ends the lease at once and sends `end` drop. A start of the service keeps `travel.json` and counts a whole lease from that start. A job of the lease (an export, an import) runs in a quiet Chrome; a loss or a `drop` that comes while it runs waits for its end and for its Chrome's stop, and the profile stays away until then, and until `travel.json` is removed (the service tries again at each tick). A loss (not a `drop`) that comes while the way back's import runs stands only if that import fails; if it ends well, the travel ends as a normal end (`ended`, `imported` back, no `lost` and no sentence of a loss). A `travel.json` that is damaged (no lease in its shape, or no regular file) counts as a loss: the profile is used as it left, `travel` goes with `lost`, and `operator_text` gets `The travel record of the repo <repo> was damaged: the repo uses its state from before the trip, and its changes on another box, if any, are lost.` A `travel.json` that the service cannot read (a read error other than a missing file) keeps the profile away; the service logs it, reads it again at every tick (every 15 seconds), and `operator_text` gets `The travel record of the repo <repo> cannot be read: this repo's agent browser stays on hold until it can (the agent browser tries again every 15 seconds).` until a read works; then the lease is freed or kept as the record says. - The serving box. In the shared way it refuses each travel (`shared_mode`). The folder `<state>/travel.noindex/t-<16 hex>/` (0700) holds `profile`, `home`, `parts` (the way back's outgoing parts only), `origins.json` (0600, the export, above) and `lease.json` (0600: its end on the Mac's CLOCK_MONOTONIC, `kern.bootsessionuuid`, the origin's pinned travel key (`peer_key`) and the latest back note; all public); `travel.noindex` has `.metadata_never_index` and a sticky Time Machine exclusion, as the job store of the triggered jobs. Each incoming part stays in memory only and goes right after its import, so nothing of an incoming bundle touches the disk. The travel's Chrome is a repo profile's Chrome on the Mac (above) on that folder, under the travel's key, with `\"*\"` for each scope and the box's names in `exclude` (the receiver's feature `travel_scopes`), a share of the cap, and `caffeinate -i -w <pid>` while `pmset -g ps` reads AC power. The service sends the repo shape with a remote scope's `\"*\"` only on a travel's link, never on the shared profile's link or a repo profile's link, as the operator's words forbid a remote scope in this box's own profiles: a receiver cannot tell its profile (C4), so this rule of the service is the only guard. Its scopes are the `remote` items that name it, or whose first call started or joined it; its sign-ins stay in memory only, serve only the travel's scopes, and are filled with zeros at the travel's end. Its end is the send time of `start`, then of each confirmed `renew`, plus 30 minutes; it sends `renew` every 5 minutes in `receiving` and `live`, and its daemon forwards each such `renew`, in `receiving` as in `live`. The way back starts at its end less 5 minutes at the latest, at an `end`, `travel_end` or `renew` answer that asks it, and when no `remote` item names it and its Chrome had no use for the smaller `idle_stop_minutes` of the two boxes. The folder goes at `imported` back, 10 minutes after `ready` back, or at once: at `end` drop (after `too_large` or `failed` the scope's next call gets that code's text), at `travel_end` drop (`gone` with `switch_off`), at a `renew` refused with `travel_ended` (`gone` with `renewal_refused`, no way back), and at an end passed before `ready` back (`gone` with `end_passed`). At its start the service stops each Chrome on a travel folder, keeps each folder whose end is ahead on the same boot (with no sign-ins), and deletes each other one (`gone` with `end_passed` or `reboot`). A failed import of the way out, or a travel folder that cannot be made, ends the travel at once: the serving box deletes its side and sends `gone` with `failed`. - The status and the event. `travel_key` is `{\"state\":\"none\"|\"ok\"|\"damaged\",\"public\":<base64 or null>}`. `travels` holds a row for each travel that the service holds, as the event `travel` at each change: `{\"travel\",\"role\",\"box\",\"repo\",\"state\",\"parts\":{\"done\",\"all\"},\"back_by_ms\",\"at\"}`, with `scopes` at the serving box. `role` is `origin` or `serving`; `state` is `away`, `returning`, `ended` or `lost` at the origin, and `asking`, `receiving`, `live`, `returning`, `ended` or `lost` at the serving box; `back_by_ms` is the origin's end in ms since 1970, for display (`null` at the serving box); `at` is ISO 8601 in UTC. At the origin `operator_text` also names a travel whose store was locked, with `The stored sign-ins of the repo <repo> did not travel to <box>: the store of sign-ins was locked. Unlock it in the Browser pane before the next travel.` and each origin over its limit, with `The storage of <origin> did not travel to <box> with the repo <repo>: it is over the limit (8 MiB for an origin, 64 MiB in all).` `test/vectors/control.json` has `travel`: a line of each op, event and refusal, and the status keys."},
  {"file": "C12", "why": "the stored sign-ins, the calling session: an agent stores no sign-in in a travel; its store command runs on the origin (the Mac profiles design, 6.8)", "old": "A `remote` item never counts: its scope breaks the scope pattern, so the shape step gives `bad request`.", "text": "A `remote` item never counts: its scope breaks the scope pattern, so the shape step gives `bad request`. So an agent stores no sign-in in a travel (the travel, below): a travel's sign-ins come only from its origin's store. An agent's store command (agentwatch's `browser sign-in-store`) runs on the box of its own session, the origin. Its daemon takes the session from its walk of the command, never from a `remote` item. So the sign-in goes into the origin's store and comes with the repo's next travel."},
  {"file": "C12", "why": "the requests' table: the row of travel_key_new (the Mac profiles design, 6.5)", "old": "", "text": "| `travel_key_new` (`kind: daemon`; the feature `travel`) | none | Makes a new travel key pair for agentwatch's `tokens/agent-browser/travel-key.json`, in force only after a `travel_key` gives it back (the travel, below). `data`: `{\"key\":{...}}`. |"},
  {"file": "C12", "why": "the requests' table: the row of travel_key (the Mac profiles design, 6.5)", "old": "", "text": "| `travel_key` (`kind: daemon`; the feature `travel`) | `key` | Takes the travel key at each connect, after `config` and `set_sessions` and before any other travel op but that `travel_key_new` (the travel, below). `data`: `{\"public\":<base64 or null>}`. |"},
  {"file": "C12", "why": "the requests' table: the row of travel_take (the Mac profiles design, 6.4)", "old": "", "text": "| `travel_take` (`kind: daemon`; the feature `travel`) | `box`, `kind`, the kind's body fields; for `start` also `scope` and `peer_key` | A message of a peer's service: the service answers at once, and the long work runs after the answer (the travel, below). `data`: the kind's answer fields; a refusal is the error of its code, with its fields in `refusal`. |"},
  {"file": "C12", "why": "the requests' table: the row of travel_sent (the Mac profiles design, 6.4)", "old": "", "text": "| `travel_sent` (`kind: daemon`; the feature `travel`) | `send`, `outcome`, `code`, `data`; for `start` also `peer_key` | The outcome of a `travel_send` of the service (the travel, below). `data`: `{}`. |"},
  {"file": "C12", "why": "the requests' table: the row of travel_end (the Mac profiles design, 6.6, 6.10)", "old": "", "text": "| `travel_end` (`kind: operator`, `token` or `daemon`; the feature `travel`) | `travel`, `mode`, `why` | Ends a travel by the way back or with none; a `drop` at the origin only from the operator, on the serving box only from the daemon at a switch-off (the travel, below). `data`: `{}`. |"},
  {"file": "C12", "why": "the event table: the row of travel_send (the Mac profiles design, 6.4)", "old": "", "text": "| `travel_send` | `send`, `box`, `kind` and the kind's body fields; with the feature `travel` only, and only to a daemon whose hello lists `travel` (the repo profiles, the travel, above) |"},
  {"file": "C12", "why": "the event table: the row of travel (the Mac profiles design, 6.6)", "old": "", "text": "| `travel` | `travel`, `role`, `box`, `repo`, `state`, `parts`, `back_by_ms`, `at`, and `scopes` at the serving box; with the feature `travel` only, at each change of a travel (the repo profiles, the travel, above) |"},
  {"file": "C12", "why": "the ops of stage 1a: the fake has every op of the requests' table but the travel's (the Mac profiles design, part 3)", "old": "`agent-browser service --fake` (below) has every op of the requests' table.", "text": "`agent-browser service --fake` (below) has every op of the requests' table, and the five ops of the travel only with `--travel` (its hello then lists `travel`)."},
  {"file": "C12", "why": "the fake service: every op of the requests' table but the travel's (the Mac profiles design, part 3)", "old": "It has every op of the requests' table, and it gives each request vector its answer", "text": "It has every op of the requests' table, and the five ops of the travel only with `--travel` (its hello then lists `travel`: the fake's travel, below), and it gives each request vector its answer"},
  {"file": "C12", "why": "the fake service: the fake's travel with --travel, both roles, the fixed bundle and the test clock", "old": "- It takes `mcp_token` by the field rules and keeps it for each session of the last `set_sessions`", "text": "- The fake's travel (`--travel`; the Mac profiles design, part 3). Only with the flag `--travel`: its hello lists `travel` (after its other features), it has the five ops of the travel, its `status` has `travel_key` and `travels`, a row of `profiles` and a `remote` item of its `status` have `travel`, and a `travel` event or a `travel_send` event goes to a daemon whose hello lists `travel`, on the connection that got `travel_key`. It runs the real part, the real flow, the real seal and the real bundle of the travel in both roles: the origin of its repo profiles (the profile of a session of the last `set_sessions`: it takes no use of a profile, so it never gives `in_use`) and the serving box (its repo profiles are on while its `config` has a cap, else its first call gets the `shared_mode` text). The serving box refuses a new travel's first call as the service does, and sends no `start`: while its `config` has `starts_held` with a hold, the call gets the gate's 503 text and its `Retry-After` (for a hold with an end, at the test clock's time, so `until_ms` is a time of that clock), and while its `config` has a cap and the profiles that run (each profile row that is `ready` in its `status`, and each travel's Chrome that runs) are as many as the cap, the call gets the cap's refusal (the repo profiles' text, `Retry-After: 60`); the hold is read first. A call of a scope whose travel is live gets neither. Each profile and each travel holds one fixed bundle, with no real value: the cookie `fake_sid` of the host `travel.example` with the value `FAKE-COOKIE-VALUE`, the storage of the origin `https://travel.example` with one `local` key, and no stored sign-in. Its parts are sealed and carried as the service's, so the daemon's routes carry real-shaped parts. Its travel key pair from `travel_key_new` is the vectors' stand-in (`travel.keyFile`), its send ids have the run part `0a1b2c3d`, and its first travel is `t-0123456789abcdef` (each later one is that number plus one). Its state is a temp folder of its own, and it goes at its stop. It has a test clock for the whole travel (the lease, the renew, the way back and each 10-minute end, with the 15-second tick): the clock starts at 2026-12-08T10:00:00Z and moves only by `fake_clock`. Two ops that only this fake has, both `kind: daemon`, listed only with `--travel` (else `unsupported`): `fake_clock` (`advance_ms`, an integer from 1 to 86400000; it runs the ticks and the waits that fall in that time, and `data` is `{\"at\":<ISO 8601 UTC time of the clock after it>}`) and `fake_call` (`scope`, a remote scope: a call of that scope at the serving role, as the scope's first call or a later one; `data` is `{\"text\",\"retry_after\"}`, both `null` when the scope's browser runs, else the text of the 503 and its `Retry-After`; a call that still waits for the origin gets the text of the first call's wait, and the answer that ends it comes with the next `fake_call` of that scope, because the fake cannot move time inside a call). The fake carries nothing between boxes: the daemon's test takes each `travel_send` to the peer as a `travel_take` and gives the outcome as a `travel_sent`. - It takes `mcp_token` by the field rules and keeps it for each session of the last `set_sessions`"},
  {"file": "C12", "why": "provenance, the kinds: the travel's ops of kind daemon (the Mac profiles design, 6.4, 6.5)", "old": "`kind: daemon` for the daemon's own requests: `config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, `set_lease`, the `sign_ins_lock`", "text": "`kind: daemon` for the daemon's own requests: `config`, `set_sessions`, `session_ended`, `launch_check`, `sign_ins`, `set_lease`, `travel_key_new`, `travel_key`, `travel_take`, `travel_sent`, the `sign_ins_lock`"},
  {"file": "C12", "why": "provenance, the order of the checks: the travel's ops of kind daemon, and travel_end with any kind (the Mac profiles design, 6.4, 6.6)", "old": "`sign_ins`, `set_lease`) only with `kind: daemon`; another kind gets `bad request`.", "text": "`sign_ins`, `set_lease`, `travel_key_new`, `travel_key`, `travel_take`, `travel_sent`) only with `kind: daemon`, and `travel_end` with any kind (its `drop`: the travel item); another kind gets `bad request`."},
];
const TRAVEL_AFTER: [string, number][] = [
  ["(the starts that a gate holds, below). The service's hello has it on Linux and on the Mac.", 0],
  ["`config`, `{\"gate\",\"until_ms\"}`, while a gate of the daemon holds the starts (the starts that a gate holds, below).", 4],
  ["This rule leaves the scope of a triggered job (`jobs/<kind>`) and its own remote admission as they are (the jobs profile, above).", 15],
];

/** A text of an earlier part as it is now: each old text of TRAVEL reads as its new text. */
const travelNow = (t: string) => [...TRAVEL, ...CARD_TRAVEL_TRAVEL].filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));
/** The new item of TRAVEL that starts with these words. */
const travelItem = (start: string) => cardTravelC12(TRAVEL.find((e) => !e.old && e.text.startsWith(start))!.text);
/** In a flat new item of TRAVEL, the start of each sub-item (a " - " before a number is a minus). */
const TRAVEL_SUB_ITEM = / - (?=[A-Z`])/;

test("the Mac profiles design, part 3: C12 says each text of TRAVEL exactly, each new item in its place, and no replaced text; no board ID", () => {
  assert.equal(TRAVEL.length, 29);
  for (const e of TRAVEL) {
    assert.ok(says(C12, programsNow(cardTravelC12(e.text))), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  for (const [end, at] of TRAVEL_AFTER) assert.ok(flat(C12).includes(`${flat(end)} - ${cardTravelC12(TRAVEL[at].text)}`), `right after its item: ${TRAVEL[at].why}`);
  assert.ok(!TRAVEL.some((e) => e.text.includes("<open point")) && !C12.includes("<open point"), "each open point has the lead's answer");
  assert.doesNotMatch(JSON.stringify(TRAVEL), BOARD_ID);
});

// ---- The card payments through the travel (the card-through-travel design, 4.3, 4.7) ----
// docs/superpowers/specs/2026-12-09-card-pay-through-travel-design.md. Each changed or new text of C12's part on the card
// payments, exactly: an entry with `old` replaces that text in the item that holds it, and an entry with `after` is a
// new item right after the item that starts with `after`. The part holds exactly the items of CARD_PAY with these
// changes. The code follows.
const CARD_TRAVEL_C12: { why: string; old?: string; text: string; after?: string }[] = [
  { why: "the card payments through the travel, change 0", old: "the events `pay_request`, `pay_result` and `pay`, and the store's cards, and it never runs the payment act", text: "the events `pay_request` and `pay_result`, and the store's cards, and it never runs the payment act" },
  { why: "the card payments through the travel, new item 1", after: "The Linux service has the card side only.", text: "The serving Mac and the feature `travel_pay`. The payment act and the event `pay` come only from a serving Mac (C11, the card payment through the travel). A card payment through the travel runs only between services whose hello has the feature name `travel_pay`: the origin side (a Linux service with `--card-pay`, which lists `card_pay` and `travel_pay`) and the serving side (a Mac with `--card-pay`, which lists `travel_pay` and never `card_pay`; C11 says when the Mac starts with the act off and lists no `travel_pay`). The feature comes only with the feature `travel`. The daemon's hello lists `travel_pay` too, and the service sends the kinds `pay_ask`, `pay_card` and `pay_done`, the fields `box` and `travel` of `pay_request` and `pay_result`, and the event `pay` of a Mac only to a daemon whose hello lists it. A serving Mac holds no card and no approval: it answers `card_seal` and `pay_approve` `unsupported`, and of the payment events it sends `pay` alone. The name `travel_pay` is the daemon lead's, confirmed. A service whose hello lacks it answers each of the kinds `pay_ask`, `pay_card` and `pay_done` `unsupported`, runs no payment act, and sends `pay_request` and `pay_result` with no `box` and no `travel`; a service whose daemon's hello lacks it sends no payment kind and answers `pay_ask` `unsupported`." },
  { why: "the card payments through the travel, change 2", old: "`expires`, `earlier` (a list of `state`, `text` and `at`); never a value of the card, a URL path or a query |", text: "`expires`, `earlier` (a list of `state`, `text` and `at`); with the feature `travel_pay` also `box` (the serving Mac's name, or `null`) and `travel` (the travel's key, or `null`), both `null` for a payment that is no travel's; never a value of the card, a URL path or a query |" },
  { why: "the card payments through the travel, change 3", old: "`text`, `at`, `alert`; never a value of the card, an order line, a description, a URL path or a query |", text: "`text`, `at`, `alert`; with the feature `travel_pay` also `box` and `travel`, as `pay_request` has them; never a value of the card, an order line, a description, a URL path or a query |" },
  { why: "the card payments through the travel, new item 4", after: "`pay_result` comes once for each payment request", text: "The fields `box` and `travel`. For a payment through the travel, `box` is the serving Mac's name, as the event `travel` gives it, and `travel` is the travel's key (`t-` and 16 lowercase hex digits); for a payment that is no travel's both are `null`. The `scope` of a travelled payment's `pay_request` and `pay_result` is the session's own name on the origin, as `pay_ask` carries it. The `pay_result` of a travelled payment comes from the origin at the end of the request, also for an end that a `pay_done` gives and for the Unknown of the travel (the repo profiles, the travel)." },
  { why: "the card payments through the travel, change 5", old: "and the blank of the live view on `pay`. The daemon sends `card_seal` and `pay_approve` only with the gateway's field (provenance, above).", text: "and the blank of the live view on `pay`. With the feature `travel_pay` it also carries `pay_ask`, `pay_card` and `pay_done` as the other kinds of the travel (the repo profiles, the travel); on the origin's approval screen, for a `pay_request` whose `box` is not `null`, the line `Pays on <box>: this repo's browser is there now.` and the box's name in the Web Push; and on a serving Mac's Browser pane, while the Mac's `pay` event says `start`, the line `A payment window is on this Mac's screen now.` The daemon sends `card_seal` and `pay_approve` only with the gateway's field (provenance, above)." },
  { why: "the card payments through the travel, the review round: the feature card_pay comes with the events pay_request and pay_result", old: "and the events `pay_request`, `pay_result` and `pay` only with the feature name `card_pay` in its hello, next to the feature `sign_ins`. A service whose hello does not have it answers both ops `unsupported` and sends none of the three events,", text: "and the events `pay_request` and `pay_result` only with the feature name `card_pay` in its hello, next to the feature `sign_ins`. A service whose hello does not have it answers both ops `unsupported` and sends neither event," },
  { why: "the card payments through the travel, the review round: card_pay is a Linux feature", old: "Only the hello of a service that agent-browser's command starts with `--card-pay` (on Linux, off by default) has the feature `card_pay`; agentwatch does not start the service so yet, and the fake's hello never has it.", text: "Only the hello of a Linux service that agent-browser's command starts with `--card-pay` (off by default) has the feature `card_pay`; the hello of a Mac that it starts with `--card-pay` has `travel_pay` and never `card_pay` (below); agentwatch does not start the service so yet, and the fake's hello never has it." },
  { why: "the card payments through the travel, the review round: the pay event only to a daemon with travel_pay", old: "An `end` with no `start` before it ends no blank.", text: "An `end` with no `start` before it ends no blank. A serving Mac sends `pay` only to a daemon whose hello lists `travel_pay`." },
  { why: "the card payments through the travel, the review round: the order hash of a travelled payment", old: "The vectors' `cardPay.orderHash` gives an order and its hash.", text: "For a payment through the travel the binding's `order` is the hash of the order of the origin's `pay_request`, after the origin's digit filter, as for any payment; the card's seal (the travel, below) binds the hash of the order that `pay_ask` carries, as the serving Mac read it, before any digit filter (C11, the order and the digit filter). The vectors' `cardPay.orderHash` gives an order and its hash." },
  { why: "the card payments through the travel, the review round: the daemon's setting, the skill text and the card form", old: "The daemon sends `card_seal` and `pay_approve` only with the gateway's field (provenance, above).", text: "The daemon sends `card_seal` and `pay_approve` only with the gateway's field (provenance, above). It passes `--card-pay` from a per-box setting, `browser.card_pay`, off by default (the card side on a Linux box, the act on a Mac, where C11's reading of the power decides). The skill text says: pay only on the repo's Mac server (`agent-browser-<box>`) with the whole checkout there, read `browser_pay_status` for the result, and never pay again after an unknown result. The Browser pane's card form is fixed (a desktop Chrome offered to save the test card) before any real card entry." },
];
/** The travel item of C12 and its log rule, as the card payments through the travel change them. */
const CARD_TRAVEL_TRAVEL: { old: string; text: string }[] = [
  { old: '"back_by_ms","at"}`, with `scopes` at the serving box.', text: '"back_by_ms","since","at"}`, with `scopes` at the serving box.' },
  { old: "(`null` at the serving box); `at` is ISO 8601 in UTC. At the origin", text: "(`null` at the serving box); `since` is the start of the trip in ms since 1970 (the lease's start), the same on a live row and on an `ended` or `lost` row (`null` at the serving box); `at` is ISO 8601 in UTC, the time of the change (on a `lost` row, the time of the loss). At the origin" },
  { old: "`parts`, `back_by_ms`, `at`, and `scopes` at the serving box; with the feature `travel` only", text: "`parts`, `back_by_ms`, `since`, `at`, and `scopes` at the serving box; with the feature `travel` only" },
  { old: "a travel part, a key note, a travel key or a field of a travel route's body.", text: "a travel part, a key note, a travel key, a pay key (either half), a sealed card or a field of a travel route's body." },
  { old: "A part, a key note, a travel key, a pay key and a sealed card go only in the travel's lines and where this item keeps them (the pay key's public half in `travel.json`, its private half in the serving box's memory), never in an argument, an event, a status or a log.", text: "A part, a key note, a travel key, a pay key and a sealed card go only in the travel's lines and where this item keeps them (the pay key's public half in `travel.json`, its private half in the serving box's memory), never in an argument, an event, a status or a log. No log line holds the `order` of a `pay_ask`, or another field of a pay body (the log rule, above). - The pay key (the card-through-travel design, 4.2; the feature `travel_pay`). A serving box with the payment act makes a pay key at each travel's start: an X25519 key pair whose private half stays only in its memory. It puts the public half in the note of its `key` with `dir` `out`, next to the bundle's own key, so the seal of the note proves both. The origin pins the public half in `travel.json` (it is public). After a new seal of the way out (a restart of the serving box during the way out) the origin pins the key of the newest note, and after `imported` (the travel is live) it takes no new pay key for that travel. The private half goes at the travel's end and at a restart of the serving service; after a restart the scope's payments refuse until the repo's next travel. `travel.json` also keeps an optional `sealed` list, the public ids of the requests whose card the origin sealed (at most 256, the oldest dropped first), so one seal per request holds across a restart of the origin's service. A `pay_key` that is no key reads as no pinned key: the travel stays, and its payments refuse (`no_pay_key`). - The payment kinds (the feature `travel_pay`; the design, 4.3; in the form of the kinds above): `pay_ask` (`travel`, `request`, `scope`, `origin`, `card`, `amount`, `currency`, `description`, `order`; `{}`; the origin), `pay_card` (`travel`, `request`, `sealed`; none; the serving box) and `pay_done` (`travel`, `request`, `state`, `code`, `value`, `at`, `alert`; none; the origin, and the serving box for the origin's own). `request` is 16 lowercase hex digits that the serving box makes at random. `scope` is the session's own name on the origin, as the origin knows it (the serving box takes it from its scope `<box>/<session>`: the part after the `<box>/`), and the origin checks that a session of that name is live in the travel's repo. `origin`, `card`, `amount`, `currency`, `description` and `order` are the fields of the same names of `pay_request` (the card payments, above), with `card` the card's name and `order` the page's order as the serving box read it, with no digit filter (C11, the order and the digit filter); the origin builds its `pay_request` from them, with `box` and `travel`, and the filter on the lines that it shows. An `amount` (or an order's `total`) outside that rule (more than nine digits before the point or more than two after it) breaks the field's rule, and the side that reads the line refuses it as it refuses another bad field. `sealed` is base64 of at most 4096 characters (a first value). `state`, `at` and `alert` are those of `pay_result`. `code` is a code of at most 40 characters (lowercase letters, digits and `_`), never free text: it names one row of C11's table of results, and the vectors' `cardPay.payDoneCodes` hold the full list, each code with its row (for example `paid`, `declined`, `refused`, `expired`, `mismatch` and `locked` are in it), and `value` is `null` or the one value that the row's text holds (the order number, or the confirmation's amount), at most 64 characters. The side that reads a `pay_done` maps `code` and `value` to the text of that row, so no free text crosses the link. A code that the reading side does not know (the two boxes can run different versions) is no row: the serving box gives the agent C11's text of an unknown result (`The payment's result is unknown. Do not pay again: check the merchant's mail or account.`), and the origin keeps it as `unknown` with `alert` `true`, as when no `pay_done` came (a newer serving box's code can mean that the act ran). No kind holds a card value, a URL path or a query. The serving box sends `pay_ask` and, once its request ends after `pay_ask` went, exactly one `pay_done`: at the act's end, and with `state` `stopped` for each other end after `pay_ask` went: before the origin's `{}` (the bound of C11's travelled call, a cancel, the end of the wait for `{}`), after `{}` and before `pay_card` (the end of the wait for `pay_card`, the travel's end), and after `pay_card` with no press (a card that comes too late or for a request that no longer waits, a travel's end less than 10 minutes ahead, a card that does not open, the end of its wait, the travel's end). The origin ends its `pay_request` on a `pay_done` with `state` `stopped`: the approval screen goes, a later `pay_approve` of that request gets `this payment request is gone`, no card is sealed, and the origin keeps the end as a result (C11, the keep of a travelled payment) with no alert for the bound's end; a `pay_done` of a request that the origin does not hold changes nothing. The origin sends `pay_card` and, for an end with no card (the operator's refusal, the expiry, a seal that does not match, or a locked store), `pay_done` with `state` `stopped` and the code of that end; the serving box ends its request with C11's text of that code. A `pay_ask` that the origin refuses gets the code `pay_refused` with `reason` `lease` (the lease is not away to that box with that travel, or it is `returning`), `no_pay_key` (the origin pinned no pay key for the travel), `session_gone` (no session of that `scope` is live in the travel's repo), `locked`, `no_card`, `card_unopened` or `busy` (another payment request of the whole travel waits, whichever scope asked), and `unsupported`, `travel_unknown` or `travel_ended` as each kind does. The serving box turns each reason, and the carrier's `too_old` and `refused`, into the text of C11's table (the origin's refusals). A repeat does no harm: one `request` of one travel gets one answer, and the origin keeps one `pay_request` for it. A `pay_ask` of a request that already ended gets `{}` and then that request's `pay_done` again (its end), with no new `pay_request`. - The card's seal (the design, 4.3 step 8). HPKE (RFC 9180) auth mode with the suites of the bundle's seal, from the origin's travel key to the pinned pay key. The origin opens the card in its memory only after the operator's approval applied and the lease was checked again, seals it once for one request, and fills its own buffers of the card with zeros at once. The carrier can send the same sealed bytes again, and the origin never seals one request's card twice. The info binds the fixed label `agentwatch-browser-travel-card-v1`, both travel keys' public halves, the travel, the repo key, the request, the origin, the amount, the currency, the card's name and the hash of `pay_ask`'s order, with no filter (the card payments, above). The serving box builds the info from its own request, so a card of another request or with other values does not open, and the request ends with the text `This approval does not match the payment request`. A sealed card goes only in a `pay_card` line, never in an argument, an event, a status, a file or a log, and the serving box keeps the opened values only in buffers of its memory. - The times and the ends of a payment (the design, 4.3 and 4.5). The serving box starts a payment only while its travel's end on its own clock is at least 10 minutes ahead (step 2), and opens a `pay_card` only while that end is at least 10 minutes ahead (step 9). The wait for the operator is the 10 minutes of the card payments (above), and the serving box's own wait for `pay_card` ends one minute after them at the latest (11 minutes at most): it ends with C11's text of an origin that does not answer when the link or the origin is gone, and with C11's text of an operator who did not answer when it runs out. The link is gone when the carrier's binding of the travel stays lost for the carrier's resend window of 60 seconds (a first value). A restart of the service of the repo's own box gives the serving box no signal: its wait ends at its 11 minutes with the text of an operator who did not answer. The serving box sends its `pay_done` by the carrier's resend rules until the origin answers it or 11 minutes pass, also after the travel's end, and its way back starts only after that answer, or when the way back must start at the latest. After the approval the origin sends the same `pay_card` again while the approval's 10 minutes run, and the serving box opens no card after its wait ends; it opens one card for each `request` and refuses a `request` that ended. A request is a use of the travel, so no idle end comes during it, and the serving box does not stop the travel's Chrome while a request runs: a way back that starts then waits, the request ends by its own rules first, and then the way back starts. A forced sleep of the serving Mac follows the act's rules: the Mac's clock counts it, and at the wake an act before the press ends by C11's limits of time (it stops, empties the fields and zeroes the card), and after the press its result is `unknown` (C11). When the travel ends before the card reaches the serving box, the serving box ends the request with the text `The repo's browser left this box before the payment.`, the origin ends its request, and a later `pay_approve` of that request gets `this payment request is gone`. After the open and before the press the act stops, empties the fields and zeroes the card. After the press the act ends by C11's rules (`paid`, `declined` or `unknown`), and then the way back starts. - Unknown. When the origin has sent a `pay_card` and no `pay_done` of that request comes at all within 10 minutes of the approval (the link went down, or the serving box slept or restarted after the press), the origin sends its `pay_result` with `state` `unknown`, `alert` `true` and the text `The payment's result is unknown. Do not pay again: check the merchant's mail or account.`, keeps it as C11's keep says, and ends its request. A request whose card went stays held until that time also when its lease ends, and a `pay_done` of it that comes in that time settles it with its own result. The rule applies only when no `pay_done` of the request came at all: the serving box sends one for each end after `pay_ask` went, also an end with no press (the kinds, above). A `pay_done` that comes later changes nothing." },
];

/** The items of C12's card payments part with the changes of CARD_TRAVEL_C12: each old text is in exactly one item, and each new item comes right after the item that starts with its `after`. */
function cardTravelItems12(items: string[]): string[] {
  const out = items.map(flat);
  for (const e of CARD_TRAVEL_C12.filter((x) => x.old !== undefined)) {
    const at = out.flatMap((x, i) => (x.includes(flat(e.old!)) ? [i] : []));
    assert.equal(at.length, 1, `exactly one item holds the old text of: ${e.why}`);
    out[at[0]] = out[at[0]].replace(flat(e.old!), () => flat(e.text));
  }
  for (const e of CARD_TRAVEL_C12.filter((x) => x.after !== undefined)) {
    const at = out.findIndex((x) => x.startsWith(flat(e.after!)));
    assert.ok(at >= 0, `the item before: ${e.why}`);
    out.splice(at + 1, 0, flat(e.text));
  }
  return out;
}
/** The allow list's texts of the remote answer and of the Linux rule, as the card payments through the travel change them. */
const CARD_TRAVEL_ALLOW: { old: string; text: string }[] = [
  { old: "and the answer of `browser_pay` and `browser_pay_status` is the tool error `Not paid: Payments work only for sessions of this box.`, whatever its arguments.", text: "and, for a remote scope with no travel, the answer of `browser_pay` and `browser_pay_status` is the tool error `Not paid: Payments work only for sessions of this box.`, whatever its arguments." },
  { old: "`Not paid: Payments do not run on this box (a Linux server). Tell the operator that this payment needs a Mac.`", text: "`Not paid: Payments do not run on this box (a Linux server). If your session has the repo's Mac server (agent-browser-<box>), do the whole checkout there and pay there. Else tell the operator that this payment needs a Mac.`" },
  { old: "a request that a remote token admitted gets no tool of `service_tools`.", text: "a request that a remote token admitted gets no tool of `service_tools`, except on a serving Mac (below)." },
  { old: "The service's own tools are in a `tools/list` only for a request with a local admission while the service has the part that serves each of them (C11),", text: "The service's own tools are in a `tools/list` only for a request with a local admission (and, on a serving Mac, for each remote scope: below) while the service has the part that serves each of them (C11)," },
];
const cardTravelAllow = (t: string) => CARD_TRAVEL_ALLOW.reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));
// agentwatch's lead, 2026-12-21: agentwatch sends no `quiet` travel_end; only C12's text still said that it did.
const TRAVEL_END_QUIET = {
  old: "The daemon sends `quiet` with `back` for each travel that its service serves (5 minutes before each quiet window: today 09:55Z and 20:25Z, Monday to Friday, on a Mac where the windows apply), and for each travel that its service starts to serve from then until the window opens again: the service has no calendar of them.",
  text: "The daemon sends no `quiet`: no quiet window of a Mac ends a travel, and the service has no calendar of such windows. The service still takes `quiet`: a `back` with it ends the travel as a `back` with `take_back` does.",
};
// agentwatch's lead, 2026-12-21: an open but idle session of another box held a travel away for hours.
const TRAVEL_IDLE_NAMED = {
  old: "and when no `remote` item names it and its Chrome had no use for the smaller `idle_stop_minutes` of the two boxes.",
  text: "and when its Chrome had no use for the smaller `idle_stop_minutes` of the two boxes, also while a `remote` item names it: when its folder goes, that item's next call starts a new travel (C11, the travel).",
};
/** A text of the travel item as the card payments through the travel, the daemon's end of `quiet` and the idle way back change it. */
const cardTravelC12 = (t: string) => [...CARD_TRAVEL_TRAVEL, TRAVEL_END_QUIET, TRAVEL_IDLE_NAMED].reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));

test("C12's idle way back: it runs also while a remote item names the travel, and the old text is gone", () => {
  assert.ok(says(C12, TRAVEL_IDLE_NAMED.text), "the new text");
  assert.ok(!says(C12, TRAVEL_IDLE_NAMED.old), "the old text is gone");
  assert.doesNotMatch(JSON.stringify(TRAVEL_IDLE_NAMED), BOARD_ID);
});

test("C12's travel_end: the daemon sends no quiet, the service still takes it as a back with take_back, and the old text is gone", () => {
  assert.ok(says(C12, TRAVEL_END_QUIET.text), "the new text");
  assert.ok(!says(C12, TRAVEL_END_QUIET.old), "the old text is gone");
  assert.ok((END_WHYS as readonly string[]).includes("quiet"), "the shape step still takes quiet");
  assert.doesNotMatch(JSON.stringify(TRAVEL_END_QUIET), BOARD_ID);
});

test("the card payments through the travel: C12 says each text of CARD_TRAVEL_C12 and CARD_TRAVEL_TRAVEL exactly, each old text is gone, the pins of the design's wire, and no board ID", () => {
  const p = part(C12, CARD_PAY_HEADING);
  for (const e of CARD_TRAVEL_C12) {
    assert.ok(says(C12, e.text), `C12, ${e.why}: ${e.text.slice(0, 120)}`);
    if (e.old !== undefined && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `C12, ${e.why}: the old text is gone`);
  }
  for (const e of CARD_TRAVEL_TRAVEL) {
    assert.ok(says(C12, e.text), `C12, the travel: ${e.text.slice(0, 120)}`);
    if (!flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), "C12, the travel: the old text is gone");
  }
  const travel = flat(cardTravelC12(travelItem("The travel (the Mac profiles design, part 3).")));
  for (const s of ["an X25519 key pair whose private half stays only in its memory", "in the note of its `key` with `dir` `out`, next to the bundle's own key", "The origin pins the public half in `travel.json` (it is public).", "`travel.json` also keeps an optional `sealed` list, the public ids of the requests whose card the origin sealed (at most 256, the oldest dropped first), so one seal per request holds across a restart of the origin's service.", "A `pay_key` that is no key reads as no pinned key: the travel stays, and its payments refuse (`no_pay_key`).",
    "`pay_ask` (`travel`, `request`, `scope`, `origin`, `card`, `amount`, `currency`, `description`, `order`; `{}`; the origin)", "`pay_card` (`travel`, `request`, `sealed`; none; the serving box)", "`pay_done` (`travel`, `request`, `state`, `code`, `value`, `at`, `alert`; none; the origin, and the serving box for the origin's own)",
    "HPKE (RFC 9180) auth mode with the suites of the bundle's seal, from the origin's travel key to the pinned pay key", "`agentwatch-browser-travel-card-v1`", "the origin never seals one request's card twice", "at least 10 minutes ahead (step 2)", "at least 10 minutes ahead (step 9)",
    "`The payment's result is unknown. Do not pay again: check the merchant's mail or account.`"]) {
    assert.ok(travel.includes(flat(s)), s);
  }
  assert.ok(says(C12, "a travel key, a pay key (either half), a sealed card or a field of a travel route's body."), "the log rule gains a pay key and a sealed card");
  assert.ok(says(p, "`box` (the serving Mac's name, or `null`) and `travel` (the travel's key, or `null`), both `null` for a payment that is no travel's"), "pay_request has box and travel");
  assert.ok(says(p, "`Pays on <box>: this repo's browser is there now.`") && says(p, "`A payment window is on this Mac's screen now.`"), "the daemon's lines");
  assert.ok(says(p, "The payment act and the event `pay` come only from a serving Mac") && says(p, "`travel_pay`"), "the act and the event pay come only from a serving Mac, behind travel_pay");
  // The review round (the daemon lead's M1 to M4, S2 to S5, the minors; the build lead's I1, I3, I4).
  assert.ok(says(p, "which lists `travel_pay` and never `card_pay`") && says(p, "it answers `card_seal` and `pay_approve` `unsupported`") && says(p, "The daemon's hello lists `travel_pay` too") && says(p, "only to a daemon whose hello lists it") && says(p, "A serving Mac sends `pay` only to a daemon whose hello lists `travel_pay`."), "M2, S4: the Mac lists travel_pay and not card_pay, answers the card ops unsupported, sends pay only to a daemon with travel_pay");
  assert.ok(!says(C12, "(on Linux, off by default)") && says(C12, "Only the hello of a Linux service that agent-browser's command starts with `--card-pay` (off by default) has the feature `card_pay`"), "I3: no stale Linux scope");
  assert.ok(says(p, "The `scope` of a travelled payment's `pay_request` and `pay_result` is the session's own name on the origin"), "M3: the scope of a travelled payment");
  for (const s of ["`scope` is the session's own name on the origin, as the origin knows it", "the origin checks that a session of that name is live in the travel's repo", "`session_gone` (no session of that `scope` is live in the travel's repo)", "`busy` (another payment request of the whole travel waits, whichever scope asked)",
    "`unsupported`, `travel_unknown` or `travel_ended` as each kind does", "`code` is a code of at most 40 characters (lowercase letters, digits and `_`), never free text", "so no free text crosses the link", "exactly one `pay_done`: at the act's end, and with `state` `stopped` for each other end after `pay_ask` went: before the origin's `{}` (the bound of C11's travelled call, a cancel, the end of the wait for `{}`), after `{}` and before `pay_card` (the end of the wait for `pay_card`, the travel's end), and after `pay_card` with no press", "The origin ends its `pay_request` on a `pay_done` with `state` `stopped`: the approval screen goes, a later `pay_approve` of that request gets `this payment request is gone`, no card is sealed", "a `pay_done` of a request that the origin does not hold changes nothing", "the vectors' `cardPay.payDoneCodes` hold the full list, each code with its row", "A code that the reading side does not know (the two boxes can run different versions) is no row: the serving box gives the agent C11's text of an unknown result (`The payment's result is unknown. Do not pay again: check the merchant's mail or account.`), and the origin keeps it as `unknown` with `alert` `true`, as when no `pay_done` came (a newer serving box's code can mean that the act ran).", "the card's name and the hash of `pay_ask`'s order, with no filter (the card payments, above)", "No log line holds the `order` of a `pay_ask`, or another field of a pay body (the log rule, above).", "the serving box sends one for each end after `pay_ask` went, also an end with no press",
    "the filter on the lines that it shows", "An `amount` (or an order's `total`) outside that rule (more than nine digits before the point or more than two after it) breaks the field's rule, and the side that reads the line refuses it as it refuses another bad field", "(11 minutes at most)", "the serving box does not stop the travel's Chrome while a request runs", "A forced sleep of the serving Mac follows the act's rules", "The rule applies only when no `pay_done` of the request came at all"]) {
    assert.ok(travel.includes(flat(s)), s);
  }
  assert.ok(says(p, "the binding's `order` is the hash of the order of the origin's `pay_request`, after the origin's digit filter") && says(p, "the card's seal (the travel, below) binds the hash of the order that `pay_ask` carries"), "the digit filter and the order hash");
  assert.ok(says(p, "a per-box setting, `browser.card_pay`, off by default") && says(p, "never pay again after an unknown result") && says(p, "The Browser pane's card form is fixed"), "the daemon's part: the setting, the skill text, the card form");
  assert.ok(!says(p, "the events `pay_request`, `pay_result` and `pay`, and the store's cards"), "the Linux service sends no pay event");
  assert.doesNotMatch(JSON.stringify([CARD_TRAVEL_C12.map((e) => e.text), CARD_TRAVEL_TRAVEL.map((e) => e.text)]), BOARD_ID);
  assert.doesNotMatch(JSON.stringify([CARD_TRAVEL_C12.map((e) => e.text), CARD_TRAVEL_TRAVEL.map((e) => e.text)]), /\/home\/|\/Users\//);
});

// ---- The job window (triggered jobs in a private window) ----
// docs/superpowers/specs/2026-12-08-job-private-window-design.md (sections 4, 5 and 7), with the daemon lead's review
// and the manager's decisions D1 to D5. Each changed or new text of C12, exactly; each old text that the new one does
// not hold is gone. The code's <needs> (src/service/unit/access.ts) and its history write follow with the engine (the
// design's build step 4).
const JOB_WINDOW: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C12", "why": "the receiver's access check: <needs> ends with triggered jobs on each system, and the profile that a job needs the access in on each box (the job window design, 5)", "old": "sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; a file input needs access to local files\".", "text": "sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; a file input needs access to local files\". In each, \"triggered jobs need incognito access\" comes right before the file input's item (the job window of the triggered jobs' contract): on Linux \"PageFetch and the sign-in act need incognito access; triggered jobs need incognito access; a file input needs access to local files\", and on the Mac \"the sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; triggered jobs need incognito access; a file input needs access to local files\". A triggered job needs the incognito access in the profile that runs it: on Linux in the shared agent profile, or with repo profiles in the profile `jobs`, which gets the same incognito write before each start of its Chrome; on the Mac in the shared profile, where only the operator's switch 'Allow in Incognito' gives it, or with repo profiles in the profile `jobs`, from the agent template, whose set-up waits for `incognito` `true` (the blanket profile on the Mac, below)."},
  {"file": "C12", "why": "the agent profile's history while triggered jobs are on: the service writes no history.saving_disabled (the job window design, 4, D2)", "old": "With `--triggered-jobs` the same write before each start of Chrome sets `history.saving_disabled` to `true`, so Chrome keeps no browsing history of any tab of the agent profile; back and forward in a tab still work.", "text": "The service writes no `history.saving_disabled` into the shared agent profile: a triggered job's pages run in a private window (the job window of the triggered jobs' contract), so the agent profile keeps the operator's history setting."},
  {"file": "C12", "why": "the agent profile's history while triggered jobs are on: the kept value is an earlier service's (the job window design, 4)", "old": "Before the first such write the service keeps the key's earlier value (or that the profile had no such key) in `<state>/history-pref.json` (mode 0600).", "text": "An earlier service with `--triggered-jobs` set the key to `true` before each start of Chrome, and kept the key's earlier value (or that the profile had no such key) in `<state>/history-pref.json` (mode 0600)."},
  {"file": "C12", "why": "the agent profile's history while triggered jobs are on: the give-back at the first start of Chrome with this rule, also with --triggered-jobs (the job window design, 4)", "old": "At the first start of Chrome with no `--triggered-jobs` after that, the write gives the profile the kept value back, or removes the key when the profile had none, and then the service removes the file.", "text": "At the first start of Chrome of a service with this rule while that file is there, also with `--triggered-jobs`, the write gives the profile the kept value back, or removes the key when the profile had none, and then the service removes the file."},
  {"file": "C12", "why": "the agent profile's history while triggered jobs are on: with repo profiles the write stays in the profile jobs, where the private window makes it harmless, and the give-back is only the shared profile's (the job window design, D2; the lead's decision 1)", "old": "With repo profiles the write goes only into the profile `jobs` (the repo profiles, below).", "text": "With repo profiles the write goes only into the profile `jobs` (the repo profiles, below); with the job window it does no harm there, and the give-back of this rule applies only to the shared profile's kept value."},
  {"file": "C12", "why": "the agent profile's session files and HTTP cache after a triggered job: no new mark; a left mark only (the job window design, 4)", "old": "Before a job's tab opens, the service writes `<state>/sessions-mark.json` (mode 0600); a mark that it cannot write fails the tab's open.", "text": "The service writes no new mark: a triggered job's pages run in a private window (the job window of the triggered jobs' contract), which leaves no session entry and no disk cache in the profile. A mark `<state>/sessions-mark.json` (mode 0600) that an earlier service wrote before a job's tab stays until its removal."},
  {"file": "C12", "why": "the jobs profile: the rule of a left mark of its session files and HTTP cache (the job window design, 4)", "old": "The rule of the session files and the HTTP cache (the agent profile's session files and HTTP cache after a triggered job, above) holds for the profile `jobs`,", "text": "The rule of a left mark of the session files and the HTTP cache (the agent profile's session files and HTTP cache after a triggered job, above: the service writes no new mark) holds for the profile `jobs`,"},
  {"file": "C12", "why": "the pointer line of C13: C13 adds events now, jobs_paused and jobs_waiting (the daemon lead's S8)", "old": "adds requests, an event and a hello feature to this door.", "text": "adds requests, events and a hello feature to this door."},
  {"file": "C12", "why": "the seed: a clear that fails after a failed copy", "old": "A failed copy is no failed start: the profile starts empty, because the service then clears its cookies (`Storage.clearCookies` through the profile's model) before its `set_scopes`.", "text": "A failed copy is no failed start: the service then clears the profile's cookies (`Storage.clearCookies` through the profile's model) before its `set_scopes`, so the profile starts empty. When that clear fails too, the service logs both causes and the profile still starts, with the cookies that the copy's imports wrote (none when the copy failed before its first import); its `seed.json` says `failed` all the same."},
];

/** The job window design's <needs>: "triggered jobs need incognito access" right before the file input's item. */
const jobWindowNeeds = (needs: string) => needs.replace("; a file input needs access to local files", "; triggered jobs need incognito access; a file input needs access to local files");
/** A text of an earlier part as it is now: each old text of JOB_WINDOW reads as its new text. */
const jobWindowNow = (t: string) => JOB_WINDOW.filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));

test("the job window: C12 says each text of JOB_WINDOW exactly and no replaced text; no board ID, and C13 only in its pointer line", () => {
  assert.equal(JOB_WINDOW.length, 9);
  for (const e of JOB_WINDOW) {
    assert.ok(says(C12, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(!JOB_WINDOW.some((e) => e.text.includes("<open point")) && !C12.includes("<open point"), "each open point has the lead's answer");
  assert.doesNotMatch(JSON.stringify(JOB_WINDOW), BOARD_ID);
  assert.ok(!JOB_WINDOW.some((e) => e.text.includes("C13")), "C12 names C13 only in its pointer line");
});

test("the job window: C12 writes no history key into the shared profile and no new session mark, gives the kept value back at the first start with this rule, keeps the write of the profile jobs, and its <needs> names the triggered jobs and the profile on each box", () => {
  for (const s of ["sets `history.saving_disabled` to `true`, so", "a mark that it cannot write fails the tab's open"]) assert.ok(!says(C12, s), s);
  // The lead's decision: the profile jobs keeps its write; the job window makes it harmless, and the give-back is the shared profile's.
  for (const s of ["The write of `history.saving_disabled` (the agent profile's history while triggered jobs are on, above) goes only into the profile `jobs`, before each start of its Chrome.",
    "It writes `history.saving_disabled` only into the profile `jobs` (the jobs profile, below).", "and for `jobs` `history.saving_disabled`; never an extension key, and never `Secure Preferences`."])
    assert.ok(says(C12, s), s);
  const ops = part(C12, "The ops of stage 1b part 2 (");
  for (const s of ["The service writes no `history.saving_disabled` into the shared agent profile: a triggered job's pages run in a private window",
    "With repo profiles the write goes only into the profile `jobs` (the repo profiles, below); with the job window it does no harm there, and the give-back of this rule applies only to the shared profile's kept value.",
    "At the first start of Chrome of a service with this rule while that file is there, also with `--triggered-jobs`, the write gives the profile the kept value back",
    "The service writes no new mark: a triggered job's pages run in a private window",
    "stays until its removal. While the mark is there, the service removes each regular file of `<profile>/Default/Sessions/`",
    "In each, \"triggered jobs need incognito access\" comes right before the file input's item",
    "on Linux \"PageFetch and the sign-in act need incognito access; triggered jobs need incognito access; a file input needs access to local files\"",
    "on the Mac \"the sign-in act needs incognito access; PageFetch needs it when it comes to the Mac; triggered jobs need incognito access; a file input needs access to local files\"",
    "on Linux in the shared agent profile, or with repo profiles in the profile `jobs`, which gets the same incognito write before each start of its Chrome",
    "on the Mac in the shared profile, where only the operator's switch 'Allow in Incognito' gives it, or with repo profiles in the profile `jobs`, from the agent template, whose set-up waits for `incognito` `true`"])
    assert.ok(says(ops, s), s);
  assert.ok(says(REPO_PART(), "The rule of a left mark of the session files and the HTTP cache"), "the profile jobs: a left mark only");
});

// ---- The travel's lines (the Mac profiles design, part 3; the plan's task 6) ----
// A reference of the travel item's words: the kinds' body and answer fields and the codes' fields come from C12's own
// sentences, so a vector that breaks them fails here first. The service runs the same lines in
// test/service-travel-door.test.ts.
const travelSub = (start: string) => travelItem("The travel (the Mac profiles design, part 3).").split(TRAVEL_SUB_ITEM).find((s) => s.startsWith(start)) ?? "";
/** The kinds' rows: "`start` (`session`; `travel`, `repo`, `joined`; the origin)", each body, answer and place. */
function travelKinds(): Map<string, { body: string[]; answer: string[]; at: string }> {
  const text = travelSub("The kinds (body; answer; where it arrives):");
  const out = new Map<string, { body: string[]; answer: string[]; at: string }>();
  for (const m of text.matchAll(/`([a-z]+)` \(([^;()]*); ([^;()]*); ([^;()]*)\)/g)) {
    const body = spans(m[2].split(", with ")[0]);
    const answer = m[3] === "none" ? [] : [...(m[3].startsWith("these") ? body : []), ...spans(m[3])];
    out.set(m[1], { body, answer, at: m[4] });
  }
  return out;
}
const TRAVEL_KEY_RULE = /^t-[0-9a-f]{16}$/;
const strictB64 = (s: unknown, max: number) => typeof s === "string" && /^[A-Za-z0-9+/]*={0,2}$/.test(s) && s.length % 4 === 0 && Buffer.from(s, "base64").toString("base64") === s && Buffer.from(s, "base64").length <= max;

test("the travel (part 3): the vectors' travel lines follow C12's words: the kinds' body and answer fields, the codes' refusal fields, the kinds of the ops, the events and the status keys", () => {
  const kinds = travelKinds();
  assert.deepEqual([...kinds.keys()], ["start", "key", "ready", "part", "imported", "renew", "end", "gone"]);
  assert.deepEqual(kinds.get("start"), { body: ["session"], answer: ["travel", "repo", "joined"], at: "the origin" });
  assert.deepEqual(kinds.get("part")!.answer, ["travel", "dir", "seal", "index", "count", "part"]);
  assert.deepEqual(kinds.get("end")!.body, ["travel", "mode", "reason"]);
  const codesText = travelSub("The kinds (body; answer; where it arrives):");
  // Where a kind arrives: the origin seals `out` and the serving box `back`.
  const placeOf = (at: string, dir: unknown) => at === "the origin" ? "origin" : at === "the serving box" ? "serving"
    : at === "the sender of `dir`" || at === "the sender" ? (dir === "out" ? "origin" : "serving") : at === "the receiver of `dir`" ? (dir === "out" ? "serving" : "origin") : null;
  assert.deepEqual([...kinds.values()].map((k) => k.at), ["the origin", "the sender of `dir`", "the receiver of `dir`", "the sender", "the sender", "the origin", "the serving box", "the origin"]);
  const codes = new Map<string, string[]>([["travel_refused", ["reason"]], ["travel_unknown", []], ["travel_ended", []], ["travel_seal_stale", ["seal"]], ["travel_part_missing", []]]);
  assert.ok(says(codesText, "The codes: `travel_refused` with `reason` (`no_session`, `access_off`, `no_grant`, `no_pin`, `key_changed`, `key_damaged`, `in_use`, `away` with `box` and `back_by_ms`, `stopped`, `shared_mode`), `travel_unknown`, `travel_ended`, `travel_seal_stale` with `seal`, and `travel_part_missing`."));
  const reasons = ["no_session", "access_off", "no_grant", "no_pin", "key_changed", "key_damaged", "in_use", "away", "stopped", "shared_mode"];
  assert.ok(says(travelSub("The carrier."), "`{\"t\":\"res\",\"id\":\"<id>\",\"ok\":false,\"error\":\"<code>\",\"refusal\":{...}}`, with `{}` for a code with no field"));
  const V = control.travel;
  assert.equal(V.feature, "travel");
  assert.deepEqual(V.hello.features, ["travel"]);
  assert.ok(V.daemonHello.side === "daemon" && V.daemonHello.features.includes("travel"));
  assert.doesNotMatch(JSON.stringify(V), BOARD_ID);
  assert.ok(TRAVEL_KEY_RULE.test(V.holds.origin[0]) && TRAVEL_KEY_RULE.test(V.holds.serving[0]));
  // The key file: v 1 and two 32-byte halves in base64.
  assert.deepEqual(keysOf(V.keyFile), ["public", "secret", "v"]);
  assert.ok(V.keyFile.v === 1 && strictB64(V.keyFile.secret, 32) && Buffer.from(V.keyFile.secret, "base64").length === 32 && Buffer.from(V.keyFile.public, "base64").length === 32);
  // Named fields only; a newer reason of travel_refused (a newer peer's) has its `reason` alone.
  const refusalFits = (code: string, r: any) => isObj(r) && keysOf(r).join() === [...(codes.get(code) ?? []), ...(code === "travel_refused" && r.reason === "away" ? ["box", "back_by_ms"] : [])].sort().join()
    && (code !== "travel_refused" || typeof r.reason === "string");
  const ops = (v: any) => v.req.op;
  for (const v of [...V.requests, ...V.refusals]) {
    const o = TRAVEL_OPS[ops(v)];
    assert.ok(o, v.note);
    assert.ok(o.kinds === null || o.kinds.includes(v.req.by.kind) || (v.res.ok === false && v.res.error === "bad request"), `${v.note}: its kind`);
    assert.ok(["origin", "serving", null].includes(v.role), v.note);
    assert.equal(v.res.id, v.req.id);
    if (v.req.op === "travel_take" && !kinds.has(v.req.kind)) assert.equal(v.res.error, "bad request", `${v.note}: a kind of no row`);
    if (v.req.op === "travel_take" && kinds.has(v.req.kind)) {
      const k = kinds.get(v.req.kind)!;
      for (const f of [...k.body, ...(v.req.kind === "start" ? ["scope", "peer_key"] : [])]) assert.ok(Object.hasOwn(v.req, f), `${v.note}: ${f}`);
      if (v.role !== null) assert.equal(v.role, placeOf(k.at, v.req.dir), `${v.note}: the place`);
      if (v.res.ok) assert.deepEqual(keysOf(v.res.data), [...k.answer].sort(), `${v.note}: the answer's fields`);
    }
    if (v.res.ok === false && codes.has(v.res.error)) assert.ok(refusalFits(v.res.error, v.res.refusal), `${v.note}: the refusal`);
    if (v.res.ok === false && !codes.has(v.res.error)) assert.ok(!Object.hasOwn(v.res, "refusal"), `${v.note}: no refusal with another error`);
    if (v.req.op === "travel_end") assert.ok(TRAVEL_KEY_RULE.test(v.req.travel) && ["back", "drop"].includes(v.req.mode), v.note);
  }
  // Each code has a refusal line; each reason is on the side that C12 names: a start at the origin gets only the
  // reasons of the lease at the origin, and the other reasons come only as a send's refusal. shared_mode never crosses
  // the link (the daemon lead): the serving box in the shared way answers the first call itself (C11) and sends no start.
  assert.deepEqual([...new Set(V.refusals.map((v: any) => v.res.error))].sort(), [...codes.keys()].sort());
  const lease = travelSub("The lease at the origin.");
  assert.ok(says(lease, "`start` gets `no_session` (no profile), `stopped` (`control` `false`), `key_damaged`, `in_use` (a use) or `away`"));
  assert.ok(says(C11, "the shared way gives 503 `The agent browser of this box takes no travel: its repos have no own browsers.` with `Retry-After: 60`."));
  const atStart = ["no_session", "stopped", "key_damaged", "in_use", "away"];
  const refused = V.refusals.filter((v: any) => v.res.error === "travel_refused");
  for (const v of refused) assert.ok(v.role === "origin" && v.req.kind === "start" && atStart.includes(v.res.refusal.reason), `${v.note}: its side`);
  assert.deepEqual(refused.map((v: any) => v.res.refusal.reason).sort(), [...atStart].sort());
  const bySend = V.sent.filter((v: any) => v.outcome?.outcome === "refused" && v.outcome.code === "travel_refused").map((v: any) => v.outcome.data.reason);
  assert.deepEqual(bySend.filter((r: string) => reasons.includes(r) && !atStart.includes(r)).sort(), ["access_off", "key_changed", "no_grant", "no_pin"]);
  assert.ok(!JSON.stringify({ ...V, note: "" }).includes("shared_mode"), "no line of shared_mode");
  assert.ok(!V.refusals.some((v: any) => v.req.id === "tr42"), "the id of the removed line stays unused");
  // travel_end's provenance: a drop at the origin only from the operator; on the serving box only the daemon's switch_off or serve_off.
  for (const v of V.requests.filter((x: any) => x.req.op === "travel_end" && x.req.mode === "drop")) {
    const at = V.holds.origin.includes(v.req.travel) ? "origin" : "serving";
    const allowed = at === "origin" ? v.req.by.kind === "operator" : v.req.by.kind === "daemon" && ["switch_off", "serve_off"].includes(v.req.why);
    assert.deepEqual(v.res.ok ? true : v.res.error, allowed ? true : "not the operator", v.note);
  }
  for (const v of V.badRequests) assert.deepEqual(v.res, { t: "res", id: v.req.id, ok: false, error: "bad request" }, v.note);
  // The carrier: each travel_send has exactly its kind's body fields; each outcome is of C12's words. A send id is unique
  // on its connection, also over a restart of the service: s-, the run's 8 lowercase hex digits, -, and its number.
  for (const v of V.sent) {
    assert.match(v.event.send, /^s-[0-9a-f]{8}-[1-9][0-9]*$/, `${v.note}: the send id`);
    const k = kinds.get(v.event.kind)!;
    const want = ["t", "ev", "send", "box", "kind", ...k.body, ...(v.event.reason === "too_large" ? ["mib"] : [])].sort();
    assert.deepEqual(keysOf(v.event), want, `${v.note}: the event's fields`);
    assert.equal(v.req.op, "travel_sent");
    assert.ok(["ok", "refused", "unreachable", "too_old", "busy"].includes(v.req.outcome), v.note);
    assert.equal(v.req.code === null, v.req.outcome !== "refused", `${v.note}: code with refused only`);
    if (v.outcome?.outcome === "ok" && v.res.ok) assert.deepEqual(keysOf(v.outcome.data), [...k.answer].sort(), `${v.note}: the answer's fields`);
    if (v.outcome?.outcome === "refused" && codes.has(v.outcome.code)) assert.ok(refusalFits(v.outcome.code, v.outcome.data), v.note);
  }
  // The event travel and the status keys, as the status item gives them.
  const status = travelSub("The status and the event.");
  assert.ok(says(status, "`{\"travel\",\"role\",\"box\",\"repo\",\"state\",\"parts\":{\"done\",\"all\"},\"back_by_ms\",\"since\",\"at\"}`, with `scopes` at the serving box."));
  assert.ok(says(status, "`since` is the start of the trip in ms since 1970 (the lease's start), the same on a live row and on an `ended` or `lost` row (`null` at the serving box)"));
  const states = { origin: ["away", "returning", "ended", "lost"], serving: ["asking", "receiving", "live", "returning", "ended", "lost"] } as Record<string, string[]>;
  for (const ev of V.events) {
    assert.deepEqual(keysOf(ev), ["at", "back_by_ms", "box", "ev", "parts", "repo", "role", "since", "state", "t", "travel", ...(ev.role === "serving" ? ["scopes"] : [])].sort());
    assert.ok(states[ev.role].includes(ev.state) && keysOf(ev.parts).join() === "all,done" && (ev.role === "serving" ? ev.back_by_ms === null && ev.since === null : Number.isSafeInteger(ev.back_by_ms) && Number.isSafeInteger(ev.since) && ev.since >= 0), ev.role);
    assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(ev.at), "at in UTC");
  }
  assert.deepEqual(V.status.travels, V.events.map(({ t, ev, ...row }: any) => row));
  assert.ok(says(status, "`travel_key` is `{\"state\":\"none\"|\"ok\"|\"damaged\",\"public\":<base64 or null>}`."));
  assert.deepEqual(keysOf(V.status.travel_key), ["damaged", "none", "ok"]);
  for (const [state, row] of Object.entries(V.status.travel_key) as [string, any][]) assert.ok(row.state === state && (state === "ok" ? row.public === V.keyFile.public : row.public === null), state);
  assert.deepEqual(V.withoutFeature.map((v: any) => v.req.op).sort(), Object.keys(TRAVEL_OPS).sort());
  for (const v of V.withoutFeature) assert.equal(v.res.error, "unsupported", v.note);
});

test("the travel (part 3): texts.ts holds C11's and C12's travel texts exactly", async () => {
  const { ORIGIN_TEXT, SERVING_TEXT } = await import("../src/service/travel/texts.ts");
  const inC11 = (t: string) => says(C11, `\`${t}\``);
  const inC12 = (t: string) => says(C12, `\`${t}\``);
  assert.ok(inC11(ORIGIN_TEXT.away("<box>", "<HH:MM>")) && inC12(ORIGIN_TEXT.lost("<repo>", "<box>", "<HH:MM>")));
  assert.ok(inC12(`The sign-in for <domain> was not sent: ${ORIGIN_TEXT.sendAway("<box>")}.`));
  assert.ok(inC12(ORIGIN_TEXT.locked("<repo>", "<box>")) && inC12(ORIGIN_TEXT.tooLargeOrigin("<repo>", "<box>", "<origin>")) && inC12(ORIGIN_TEXT.damaged("<repo>")) && inC12(ORIGIN_TEXT.unreadable("<repo>", 15)));
  for (const t of [SERVING_TEXT.gettingReady, SERVING_TEXT.sharedMode, SERVING_TEXT.inUse, SERVING_TEXT.away("<box>", "<HH:MM>"), SERVING_TEXT.stopped, SERVING_TEXT.unreachable, SERVING_TEXT.tooOld, SERVING_TEXT.moved("<why>"), SERVING_TEXT.signInsLost]) assert.ok(inC11(t), t);
  for (const [code, why] of Object.entries(SERVING_TEXT.why)) {
    const text = typeof why === "function" ? why("<n>") : why;
    assert.ok(says(C11, `\`${code}\`, \`${text}\``) || says(C11, `\`${code}\` and \`key_changed\`, \`${text}\``), `${code}: ${text}`);
  }
  assert.ok(says(C11, `each other code: \`${SERVING_TEXT.otherCode("<code>")}\``));
  assert.equal(SERVING_TEXT.retryAfterSeconds, 60);
  // The refusals' texts by code: busy and unreachable share one; too_old and an older daemon (travel_unsupported) one.
  assert.equal(SERVING_TEXT.refused("busy"), SERVING_TEXT.unreachable);
  assert.equal(SERVING_TEXT.refused("travel_unsupported"), SERVING_TEXT.tooOld);
  assert.equal(SERVING_TEXT.refused("travel_refused", { reason: "no_grant" }), SERVING_TEXT.moved(SERVING_TEXT.why.no_grant));
  assert.equal(SERVING_TEXT.refused("travel_refused", { reason: "away", box: "mac2", back_by_ms: Date.UTC(2026, 11, 8, 10, 30) }), "The agent browser of this repo is on another box now (mac2); it comes back by 10:30 UTC.");
  assert.equal(SERVING_TEXT.refused("too_large", { mib: 70 }), "The agent browser did not move this repo's browser to this box: its state is 70 MiB, more than the 64 MiB that a move takes.");
  assert.equal(SERVING_TEXT.refused("travel_ended"), "The agent browser did not move this repo's browser to this box: its own box refused the move (travel_ended).");
  assert.equal(SERVING_TEXT.refused("travel_refused", { reason: "later_reason" }), "The agent browser did not move this repo's browser to this box: its own box refused the move (later_reason).", "a newer reason");
});

// ---- The status line of a Save dialog of a job's download (Linux; C11, a job's download) ----
const SAVE_DIALOG_LINE = "A Save dialog of a job's download may stay open on the agent browser's display until the agent Chrome restarts; it ends at the next idle stop.";
const SAVE_DIALOG_ITEM = "**A Save dialog of a job's download (Linux; C11, a job's download; the job code `download_not_held`).** After a job ends `failed` with `download_not_held`, `status`'s operator text gets the sentence `" + SAVE_DIALOG_LINE + "` It comes once, whatever the number of such jobs, and it stays until the agent Chrome that ran at that end stops (also by the stop by use, above) or another Chrome runs; it is no event and no part of the agent's text. On the Mac and with a repo's profiles the status has no such sentence.";

test("a Save dialog of a job's download: C12 says the operator sentence and its end exactly, after the part on the start and the stop by use; C11's stated limit points to it; no board ID", () => {
  assert.ok(says(C12, SAVE_DIALOG_ITEM));
  assert.ok(flat(C12).includes(`${flat(SAVE_DIALOG_ITEM)} **The recording lease.**`), "the paragraph right after the part on the start and the stop by use");
  assert.ok(says(C11, "On Linux the service's status carries one operator sentence for such a dialog until the agent Chrome stops or restarts (C12, the stop by use). This item holds on Linux and on the Mac alike."));
  assert.doesNotMatch(SAVE_DIALOG_ITEM, /\bab-[a-z0-9.]+\b/);
});

// The moves that wait for a moment with no client connection (`update`'s move after the idle hour, the Mac's start at a
// newer version) do not count the MCP's own ticket connection (test/service-move-clients.test.ts): `uses`' item `cdp`
// says so.
const MOVE_CLIENTS: { file: string; why: string; old: string; text: string }[] = [
  { file: "C12", why: "`uses`, `cdp`: the MCP's own connection is no client connection for the moves that wait for none", old: "The MCP's own connection to the agent door is no use, so it does not count.", text: "The MCP's own connection to the agent door is no use, so it does not count. It is also no client connection for the moves that wait for a moment with no client connection (`update`'s move after the idle hour, and on the Mac the start of the agent Chrome at a newer version), so an idle MCP session never holds them back. Such a move closes that connection, and the MCP connects again at its next tool call, with a new state of its own: the selected tab and the snapshot refs of before are gone. These moves also wait while a tool call or a job of such a connection runs, and until the traffic of the agents and of the MCP has been quiet for 60 seconds." },
];

test("the moves that wait for no client connection: C12's `uses` says, in its item `cdp`, that the MCP's own connection is none, exactly, with no board ID", () => {
  assert.equal(MOVE_CLIENTS.length, 1);
  for (const e of MOVE_CLIENTS) assert.ok(says(C12, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
  assert.ok(flat(C12).includes(`the upgrades that wait for the browser. ${flat(MOVE_CLIENTS[0].text)} - \`calls\` counts the scope's MCP tool calls`), "in the item `cdp`, before the item `calls`");
  assert.equal(flat(C12).split(flat(MOVE_CLIENTS[0].old)).length, 2, "the old sentence once, at the start of the new text");
  assert.doesNotMatch(JSON.stringify(MOVE_CLIENTS), BOARD_ID);
});

// A start after a Chrome update on the Mac: a triggered job's cold start right after an update (2026-12-15) opened a
// window that served nothing, as its receiver linked 7 s later. The quiet start has no condition on the Chrome version
// now; the 15 s rule covers an update that turns the receiver off. The fourth entry maps the end of MAC_PROFILES' pin.
const UPDATE_START: { file: string; why: string; old: string; text: string }[] = [
  { file: "C12", why: "the Mac's quiet start: no condition on the start's Chrome version", old: "and developer mode is on; the start's Chrome version is the profile's `Last Version` (Chrome 158's first start after 157 turned the unpacked receiver off); and no Chrome that started with no window", text: "and developer mode is on; and no Chrome that started with no window" },
  { file: "C12", why: "the Mac's quiet start: a start after a Chrome update goes with no window, and the 15 s rule covers an update that turns the receiver off", old: "and later starts open one until a receiver links`. A `start` of `kind: operator`, the start of a wanted Chrome", text: "and later starts open one until a receiver links`. A start after a Chrome update also goes with no window: this 15 s rule covers an update that turns the receiver off, as Chrome 158's first start after 157 did. A `start` of `kind: operator`, the start of a wanted Chrome" },
  { file: "C12", why: "the Mac's quiet start: the blanket Chrome keeps its window for its part with no 15 s note, not for a missing `Last Version`", old: "The blanket Chrome on the Mac keeps its window at a use: its folder is made new from the template's two preference files, so it has no `Last Version`, and its part has no 15 s note.", text: "The blanket Chrome on the Mac keeps its window at a use: its part has no 15 s note." },
  { file: "C12", why: "the Mac's quiet start: the end of the blanket Chrome's sentence, as MAC_PROFILES pins it", old: "and its part has no 15 s note.", text: "its part has no 15 s note." },
  { file: "C12", why: "the repo profiles on the Mac: the quiet start takes no `Last Version` of the template", old: "with that folder and, for a profile with no `Last Version`, the template's `Last Version` in its place; each profile has its own 15 s note.", text: "with that folder; each profile has its own 15 s note." },
];
/** A text of an earlier part as it is now: each old text of UPDATE_START, then of ADDRESSES_C12, reads as its new text. */
const updateStartNow = (t: string) => [...UPDATE_START, ...ADDRESSES_C12].reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));
/** A scope's addresses (C12, the address entries): the repo profiles' access item gives the list copy's key. */
const ADDRESSES_C12: { old: string; text: string }[] = [
  { old: "for each profile whose last start failed, until that profile's next start, or the next `config` that changes the way.",
    text: "for each profile whose last start failed, until that profile's next start, or the next `config` that changes the way. When the receiver refused items of the start's object and that object held `addresses`, the sentence is followed by \"The update held IP address rules.\" (the address entries, above)." },
  { old: "It writes each local scope's list copy as `{\"allow\":[\"*\"]}`.",
    text: "It writes each local scope's list copy as `{\"allow\":[\"*\"]}`, and as `{\"allow\":[\"*\"],\"addresses\":[<address>...]}` while the scope's list holds an address and no live session of its profile is marked (the address entries, above)." },
];

test("a start after a Chrome update on the Mac: C12 says each text of UPDATE_START exactly, each old text is gone, no `Last Version` and no version condition in the quiet start; no board ID", () => {
  assert.equal(UPDATE_START.length, 5);
  for (const e of UPDATE_START) {
    assert.ok(says(C12, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C12, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(!says(C12, "`Last Version`"), "C12 names no `Last Version`");
  assert.ok(!says(C12, "Chrome version is the profile's"), "the quiet start has no version condition");
  assert.doesNotMatch(JSON.stringify(UPDATE_START), BOARD_ID);
});

// ---- The programs (the operator's approval, 2026-12-13) ----
// Programs that the operator approves use the agent browser, not only agentwatch's sessions: the operator approved the
// design (its draft 6, in the agentwatch lead's folder) on 2026-12-13. Text first: C12's two new parts hold exactly
// PROGRAMS_WHO and PROGRAMS_C12, each changed text of an earlier part is PROGRAMS_CHANGED's, and the reference below
// states the item's rules. Each service whose hello lists repo_profiles lists programs too, so the cap's texts of the
// repo profiles name programs (C12, C11 and the vectors).
const PROGRAMS_WHO_HEADING = "Who connects to a program's scope (the programs; the operator's approval, 2026-12-13).";
const PROGRAMS_HEADING = "The programs (the operator's approval, 2026-12-13).";
const PROGRAMS_WHO: string[] = [
  "**Who connects to a program's scope (the programs; the operator's approval, 2026-12-13).** A program's scope (the programs, below) admits a connection on the agent door only from the program that the operator approved and from the processes that it starts. The service checks each connection to that scope at its accept, with the reads of the control door's rules, right after C11's step 3 (C11, a program's scope), in the order below, and admits the peer only when the reserved rule (below) and all of these hold:",
  "The service manager names the program's pid now, read at this accept with the item's `unit` or `label`. On Linux that is one query, `systemctl --user show --property=Id --property=MainPID -- <unit>`, whose lines `Id=<id>` and `MainPID=<pid>` the service reads; on the Mac it is the top-level `pid` line of `launchctl print gui/<uid>/<label>`. The service gives each query 2 s, as the control door's `systemctl` query. On Linux the service holds a pidfd of that pid; on both systems it reads that process's start time, and on the Mac its `p_uniqueid`. A unit or a label that is not loaded, or that has no pid (on Linux a `MainPID` of 0; on the Mac a job with no `pid` line, or the exit of `launchctl print` for a label that launchd does not have, status 113, not measured yet), gives the reason `the program <name> does not run now`. A query that fails in another way, or that gives no answer in 2 s, is a check that cannot run (below). A program that restarts has a new pid, and the next accept reads it.",
  "The peer is that pid, or a process under it: the walk from the peer through its parents (field 4 of `/proc/<pid>/stat`; `pbi_ppid` on the Mac) reaches that pid with the start time of rule 1 (on the Mac with its `p_uniqueid`), by the stop rules of C11's walk (at most 32 hops; a parent whose start time is later than its child's, on the Mac whose `p_uniqueid` is later, is no parent). That pid is the walk's only root: no root of a session and no cgroup counts, on either system. A walk that starts at the service's own pid, or reaches it, refuses: the service and the processes that it starts never pass.",
  "The program's process (the pid of rule 1, not the peer) runs the item's command: the target of `/proc/<pid>/exe` (on the Mac `proc_pidpath`) is the UTF-8 bytes of the item's `exe`, and `/proc/<pid>/cmdline` split at each NUL, with the NUL at its end dropped (on the Mac the arguments of `KERN_PROCARGS2`), from argv[0] on is the item's `argv`: the same count, and each argument the UTF-8 bytes of its string, byte for byte. A path or an argument that is not UTF-8 never matches. So a child with another command passes rule 3, as the node driver of Python's Playwright does. A read of the program's process that fails while that process lives fails rule 3 too.",
  "The peer and the program's process are each the same process during the whole check: on Linux the service holds a pidfd of each, and each start time is the same before and after the reads; on the Mac each start time and parent is the same before and after the reads, and the program's `p_uniqueid` is not later than the peer's (the control door's rule 4 on the Mac). After the checks the service manager names the same pid again, and the scope's item of the last `set_sessions` is the same as at the check's start (its key, its `unit` or `label`, its `exe` and its `argv`).",
  "The reserved rule. The service admits no connection to the scope of a program that is agentwatch's or the agent browser's own, by its name or by its pid:",
  "By name. On Linux a unit whose name, as written, starts with `agentwatch` or `agent-browser` (`agentwatch.service`, `agentwatch-gateway.service`, `agent-browser.service`), and the same rule for the `Id` of rule 1's query, so an alias of such a unit is refused too. On the Mac a label that, in lowercase, is `com.agentwatch` or `sh.agentwatch`, or starts with `com.agentwatch.` or `sh.agentwatch.` (agentwatch's daemon `com.agentwatch`, its gateway `com.agentwatch.gateway`, and the service's job `com.agentwatch.agent-browser`). On both systems the unit or the label that `--daemon-unit`, `--service-unit` or `--gateway-label` names (on the Mac in lowercase). agentwatch refuses the same names at the request (the programs, below).",
  "By pid. Rule 1's pid is the pid that the service manager names for the unit or the label of `--daemon-unit` (the one that the control door reads) or of `--service-unit` (the service's own), or it is the service's own pid or a process that the service runs under (its parent, or a parent of that, up to pid 1). When the service manager's query for the pid of `--daemon-unit` or `--service-unit` fails, the check cannot run, also for a program that does not run: the connection gets the refusal of a program that the door cannot read (`cannot_read`).",
  "The refusal by name: `The agent door admits no connection to the scope of the program <name>: its job or unit <id> is agentwatch's or the agent browser's.`, where `<id>` is the item's `unit` or `label`, or the `Id` of rule 1's query. The refusal by pid: `The agent door admits no connection to the scope of the program <name>: its process is agentwatch's daemon, the agent browser's service or a process that the service runs under.`",
  "The order. A connection whose scope starts with `prog.`, in any letter case, takes these steps right after C11's step 3, and its first refusal is its answer:",
  "A scope that no item of the last `set_sessions` has gets C11's no-list 503 at once, as a scope that no `allowlist` line names (`The agent browser is not ready: the allowlist has no list for this scope.`), with no check. It has no row in the status.",
  "The bound of the checks. For each program's scope at most 1 check runs at a time, so a flood of connections runs at most one chain of the service manager's queries for each scope at a time. A connection that comes while a check of its scope runs waits for its turn, in the order of arrival, and at most 8 connections wait for each scope. Each other connection gets 503 `The agent browser is busy with the checks of the program <name>; try again in a moment.` at once, with no check. A waiting connection whose socket closes leaves the queue. The check of a waiting connection runs at its turn, with the peer that the accept read, and reads the scope's item then: when no item has the scope, the connection gets the no-list 503. The queue of one scope never holds the check of another scope. So a process of the same OS user that floods a scope can make the program's own connections wait or get that 503, but it cannot make the service run more queries at once.",
  "The check, each refusal with C11's 403: the reserved rule by name with the item's `unit` or `label`; rule 1's query; the reserved rule by the query's `Id` and by its pid; then rules 1 to 4.",
  "Only for a peer that passed the check, the program's 503s (the programs, below), in this order: no repo profiles, a removal that is not complete, no list, the recording lease, `starts_held`, and a relay or a profile that is not ready; then the cap, and the start at a use.",
  "A refusal before rule 1's query, and a query of rule 1 that fails, leave the row's `runs` as it was (the programs, the status, below).",
  "A peer that fails a rule of 1 to 4 gets C11's 403 with the text `The agent door admits only the program <name> and the processes that it starts: rule <n> failed (<reason>).`, which names the rule. The reasons: rule 1 `the program <name> does not run now`, `the service cannot hold a pidfd of the program's pid` and `the service cannot read the start time of the program's pid`; rule 2 `it is not the program's process or a process that it started` and `it is the service itself or a process that the service started`; rule 3 `the program's executable changed since the operator's approval` and `the program's command line changed since the operator's approval`; rule 4 `the peer changed during the check`, `the service cannot read the peer and hold its pidfd`, `the program's pid changed during the check` and `the program's item changed during the check`.",
  "When the check cannot run (no peer reader, no `pidfd_open`, a kernel with no `SO_PEERPIDFD`, no reader of a process's command line on the Mac, a query of rule 1 that fails or gives no answer in 2 s, another system), the service refuses with C11's 403 and the text `The agent door cannot read the program that connects (<reason>), so it admits no connection to the scope of the program <name>.` It never admits by a weaker rule. Rule 4 needs the peer's pidfd on Linux, so on a Linux kernel with no `SO_PEERPIDFD` (before 6.5) the service admits no program at all.",
  "The service logs each refusal with the program's name, its fixed word and the rule's reason, never the item's `exe` or `argv` or a URL. The status's row of the program keeps the refusal as that word (the programs, below).",
];
const PROGRAMS_C12: string[] = [
  "**The programs (the operator's approval, 2026-12-13).** The operator approved on 2026-12-13 that the agent browser works with the third-party programs that the operator approves, not only with agentwatch's sessions. A program that a service manager runs (on Linux a systemd user unit, on the Mac a launchd job) gets a scope, a list and a Chrome profile of its own, and it connects to the endpoint by its own check (who connects to a program's scope, above). The binding is agentwatch's: an agent only asks, the operator's password login approves, and the gateway keeps the record and gives it to the daemon (the daemon's part, below). C11 (a program's scope) states what a program's connection gets.",
  "The feature. The service's hello lists `programs` (the hello, above) only while it has this part. The fake service lists it too, with its own rules (the fake service, below). The field, the op and the status key are additive: the hello's `v` stays 1.",
  "The item. `set_sessions` takes the optional field `programs` (the field rules, above): a list of at most 64 items, one for each program that the operator approved on this box. On Linux an item is `{\"name\":\"<name>\",\"scope\":\"prog.<name>\",\"key\":\"prog-<16 hex>\",\"unit\":\"<unit>\",\"exe\":\"<path>\",\"argv\":[\"<argument>\",...],\"hosts\":[\"<host>\",...],\"sign_in\":\"seed\"}`, and on the Mac `label` takes the place of `unit`. The service checks each of these rules itself. Its rules:",
  "`name` is 1 to 59 characters of `[A-Za-z0-9._-]`, the first a letter or a digit.",
  "`scope` is `prog.` and the name. `key` is `prog-` and the first 16 lowercase hex digits of the SHA-256 of the name's UTF-8 bytes. An item whose `scope` or `key` is not its name's breaks the rules.",
  "An item has exactly one of `unit` and `label`, of the box's own kind: `unit` on Linux, `label` on the Mac. `unit` is the name of a systemd user unit: 1 to 255 characters of `[A-Za-z0-9:_.@-]`, the first a letter or a digit, that end with `.service`. The service passes `--` before it to `systemctl`. `label` is a launchd label: 1 to 255 characters of `[A-Za-z0-9._-]`, the first a letter or a digit; its job is `gui/<uid>/<label>`.",
  "`exe` and `argv` are the program's command, as agentwatch read them from the running process at the operator's request (`/proc/<pid>/exe` and `/proc/<pid>/cmdline` on Linux, `proc_pidpath` and `KERN_PROCARGS2` on the Mac), never from a unit file or a plist. `exe` is an absolute path of at most 4096 bytes, and an `exe` that ends with ` (deleted)` (a file that an update replaced: C11, a program's scope) breaks the rules. `argv` is the whole command line from argv[0] on: 1 to 256 strings, with at most 32768 bytes in all (the UTF-8 bytes of its strings together). On Linux agentwatch splits `/proc/<pid>/cmdline` at each NUL and drops the NUL at its end, as rule 3 does. Each string of them is UTF-8 and holds no NUL character, so a path or an argument that is not UTF-8 cannot be bound.",
  "`hosts` is the list of the program's scope: 1 to 64 hosts, each once, each a host that the host rules give back as it is (as `domain` of `send_profiles`, the field rules, above). A host covers itself and each host under it, as a list's entry does (C5). The host rules refuse a host of one label, for example `com`. The service has no list of public suffixes (as the subdomain rule, above): agentwatch refuses a host that is a public suffix, for example `co.uk`, at the request (the daemon's part, below).",
  "No host of an item is a box host, a host under a box host, or a parent domain of a box host: the box hosts are the `box.hosts` of the same request, as `import` reads them (above). A `programs` with an item needs `box.hosts` that `import` takes: at least one host, each a bare hostname or IP address (field `box_hosts`).",
  "`sign_in` is the operator's choice of the program's sign-in: `seed`, `send` or `none` (the sign-in, below).",
  "An item has no pid and no start time: the service reads them itself at each accept (who connects to a program's scope, above). The service ignores a field of an item that it does not know.",
  "A `programs` that is no list, that has more than 64 items, that has an item that breaks one of these rules, or that has two items with the same name in any letter case, the same `unit` or the same `label`, makes the whole request a bad request, and the service keeps its old snapshot (the field rules, above).",
  "The scope and the key. A program's scope is `prog.` and its name. No session and no `remote` item has such a scope: agentwatch refuses a session name with that prefix in any letter case, and a service whose hello lists `programs` takes a `sessions` item or a `remote` item with that prefix as a bad request (the field rules, above). A program's key is its profile's key. It has no `.`, so no repo's list name takes it (a repo's list name holds a `.`, or it is `r-` and 16 hex digits), and it is neither `no-repo` nor `jobs` (the repo profiles, above).",
  "The list. The list name of a program's scope is its key, and its list is the item's `hosts`, from no list file, as a job's list is its kind's (the jobs profile, above). When a list file has that name, or a session or a `remote` item uses it, the scope has no list (fail closed): its connections get C11's no-list 503, the service logs the cause, and `operator_text` gets the sentence \"The program <name> has no list: the list file <list>.json has its list name.\" or \"The program <name> has no list: a session or a remote item uses its list name <list>.\" while the cause holds.",
  "The profile and the routing. Each program has a profile of its own, `<state>/profiles/<key>/`, with its own Chrome, receiver, native link, model and display, by the rules of a repo profile (the repo profiles, above) except where this part says otherwise. The connections of its scope go only to its profile's model. Its link gets the shape of stage 1c, as the profile `jobs` does: its scope with its list, `default` `null`, and no `\"*\"` scope, so a receiver without `repo_scopes` serves it. Its Chrome starts at a use of its scope (a connection that passed the check) and stops by use after `idle_stop_minutes` with no use. The service never routes a program's scope to the shared profile, to the blanket Chrome or to another profile. The profile's row of `profiles` has `repo` `null` and the program's scope in `scopes`.",
  "Repo profiles only. A program needs repo profiles: while the service runs the shared profile (no `max_profiles`), each connection to a program's scope that passed the check gets 503 `The agent browser serves no program on this box: a program needs per-repo profiles (browser.max_profiles).`, with no start (the order, above).",
  "The cap. A program's Chrome counts toward `max_profiles` while it runs, as a repo profile's Chrome does, and an open connection of its scope is a use, so the cap never stops it during a connection. Each service whose hello lists `repo_profiles` lists `programs` too (the hello, above), so the cap's refusal names programs (the repo profiles, the cap, above): the cap's 503 (C11, the repo profiles) is `The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.`, and the send's text of the cap is `The sign-in for <domain> was not sent: the agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.`",
  "What a program's scope does not have. No travel takes a program's profile: a travel moves only the repo profile of a session (the travel, above), and no `remote` item names a program's scope. Its scope has no MCP path (C11, a program's scope), no blocked-site prompt (the repo profiles make none) and no stored sign-in: a grant's key is a repo's list name or `no-repo` (the grant, above), so no record is granted to a program's key, and the sign-in act and type_secret find no record for its scope.",
  "The recording lease and the starts that a gate holds. The recording lease (above) and `starts_held` (the starts that a gate holds, above) hold for a program's scope as for each scope: while a session holds the lease, the relay closes the program's connections and refuses its upgrades with the lease's 503, and `starts_held` holds the starts of its Chrome. The program connects again later.",
  "The sign-in. The operator chooses it at the approval, and the item's `sign_in` carries it:",
  "`seed`: at the profile's first start the copy of the seed (above) copies from the shared profile only the cookies of the program's hosts, by the cookie rule (above), so it also copies the cookies of a parent domain of a host (the host `app.example.com` copies the sign-in of `.example.com`). The copy drops the box's own cookies as `import` does (above): each cookie whose name is one of `box.cookie_names` or starts with `agentwatch`, and each cookie that a box host would get. The copy takes the hosts of the key's entry in `seed_hosts` that are hosts of the item: a key of `seed_hosts` can be a program's key. The daemon puts that entry into a `config` before the first `set_sessions` that names the program: else the profile's first start finds no entry, its `seed.json` says `none`, and no later entry moves a cookie into it. A host that the item gains later gets no copy. The operator's send also reaches the profile (below).",
  "`send`: no copy; the operator's send reaches the profile (below).",
  "`none`: no copy and no send.",
  "With `send` or `none` the profile gets no copy, whatever `seed_hosts` holds, and its `seed.json` says `none`. With `seed` or `send` the profile keeps the program's sign-ins on disk across restarts of the service, crashes of its Chrome and reboots (the session cookies across a stop, above).",
  "The send to a program's profile. The operator's send (the send, above) can name a program's key in `profiles` only while an item of the last `set_sessions` has that key, and only when that item's `sign_in` is `seed` or `send`. It is the operator's act, as each send is (`import` takes only `kind: operator`), and the service checks each of these rules itself. A key of the last `seed_hosts` is a named key for a send (the send, above), but for a program's key that rule holds only together with this one: a program's key of `seed_hosts` that no item of the last `set_sessions` has gets `The sign-in for <domain> was not sent: the agent browser has no profile of that name.`, as each key with no item, and so does a key of the removal record (the removal, below). An item whose `sign_in` is `none` gets `The sign-in for <domain> was not sent: the program <name> takes no sign-in.`, and a send whose `domain` no host of the item covers gets `The sign-in for <domain> was not sent: the program <name> does not use that site.` Each of these texts is that profile's item of the answer, and the send goes on. The profile starts for the import as a repo profile does. `send_profiles` never gives a program's key.",
  "The end of a program. A `set_sessions` that leaves an item out (also one with no `programs`, and each snapshot of a restarted daemon before the gateway's push: the daemon's part, below) closes the tabs of the program's scope (`end_scope`) and its connections, and stops its profile's Chrome (`stopped` with the reason `program`, the end of a program: the event stream, below). It writes no entry into the file of ended scopes (`ended-scopes.json`), so a later item with the same name is served at once. It removes no folder: a later item with the same name uses the profile as it was. The daemon sends no `session_ended` and no `launch_check` with a program's scope, and a service whose hello lists `programs` answers such a request `bad request` (the field rules, above).",
  "The removal. The op `program_remove` has the field `program`, a program's key (the field rules, above). It is an operator act, as `shared_profile_remove` is: the service applies it only with `kind: operator`, and another kind gets `not the operator` (provenance, above). Only a service whose hello lists `programs` has it, so it is apart from the requests' table, as `send_profiles` is. The daemon sends it with the operator's provenance at the operator's Remove, after a `set_sessions` that leaves the item out. While an item of the last `set_sessions` has that key, the service refuses it with `this program is still in set_sessions` and changes nothing. Else the service first writes the key into the removal record, `<state>/programs-removing.json` (mode 0600, `{\"keys\":[\"<key>\",...]}`: the keys whose removal runs or failed); a write that fails answers `The profile <key> of the program was not removed: <reason>.`, and nothing changes. Then it closes the scope's tabs and stops the profile's Chrome when they are still there (`stopped` with the reason `program` when its Chrome ran), removes the folder `<state>/profiles/<key>/` with no link followed, takes the key out of the record, and only then answers: `data`: `{}` when the folder is gone, also when it was not there. A delete that fails, and a record that the service cannot write after the folder went, keep the key in the record; the service logs it, and the answer is `The profile <key> of the program was not all removed: <reason>; its key stays reserved, and the service tries again at its next start, at the next program_remove and at each set_sessions that names it.` A record that the service cannot read at its start, or that is not of that form, counts as empty, and the service logs it. So a key whose delete had failed can get its old folder, with its cookies, back when the operator approves that name again; the `profiles` row of the key still shows the folder, and the pane offers Remove. The service tries the delete of each key of the record again at each of its starts, at each `program_remove`, and after the answer of each `set_sessions` that has an item with that key. While a key is in the record, a program of that key gets no profile: each connection to its scope that passed the check gets 503 `The agent browser cannot serve the program <name> yet: the removal of its old profile is not complete.` (the order, above), the program's row has `removing` `true`, and `operator_text` gets the sentence \"The profile <key> of a removed program is not all deleted: <reason>.\" The daemon keeps such an item in `set_sessions`: the 503 keeps its scope closed, and each `set_sessions` that names the key tries the delete again. A Remove in the pane while the daemon cannot reach the service sends no `program_remove`: the folder stays, and a later item of the same name gets the same key and that folder with its cookies. The `profiles` row of the key shows the folder, and the pane offers Remove again (the daemon's part, below).",
  "The endpoint. A program's URL is `ws+unix://<the agent door's socket>:/devtools/browser/prog.<name>`, stable while its item lives. `endpoint` gives it for the scope of an item of the last `set_sessions`, also while the program does not run (agentwatch's `agentwatch browser endpoint --program <name>`), and `no such session` for each other scope. The URL is no secret: the check is the gate.",
  "The status. With the feature, `status` has the key `programs`: a list of rows, one for each item of the last `set_sessions`, in the order of the items: `{\"name\",\"scope\",\"key\",\"runs\",\"connections\",\"last_admit\",\"last_refusal\",\"removing\"}`.",
  "`runs` is `true` or `false` by the answer of rule 1's query at the scope's last accept whose query gave one (a pid, or none: not loaded, or no pid), and `null` before such an accept since the service's start. A refusal before that query, and a query that fails or gives no answer in 2 s, leave it as it was; then `last_refusal` names `cannot_read` for the failed query.",
  "`connections` is the number of the scope's open connections.",
  "`last_admit` is the time of the last connection of the scope that passed the check (the reserved rule and rules 1 to 4) in UTC, in the form of `last_stop`'s `at`, or `null`.",
  "`last_refusal` is `null`, or the `{\"reason\",\"at\"}` of the last refused connection of the scope, until a later connection of the scope gets its upgrade. Its `reason` is one fixed word, in the order of the checks (the order, above): `busy` (the bound of the checks, above), `reserved` (the reserved rule, by name or by pid), `not_running` (rule 1: not loaded, or no pid), `cannot_read` (rule 1's other reasons, a query that fails or takes more than 2 s, and a check that cannot run), `not_in_tree` and `service` (rule 2), `command_changed` (rule 3), `changed` (rule 4), `no_profiles` (repo profiles only, above), `removing` (the removal, above), `no_list` (the list, above), `lease` (the recording lease), `held` (`starts_held`), `not_ready` (a relay or a profile that is not ready, or a failed start: C11's 503s of step 4 and of the start at a use) or `cap` (the cap, above). A scope that no item has gets no row, so no word names it.",
  "`removing` is `true` while the item's key is in the removal record (the removal, above), else `false`.",
  "A row holds no URL, no path, no `exe` and no `argv`. The program's profile has its own row of `profiles` (above). The daemon gives the rows only to the operator's view, never to an agent's `status`.",
  "The daemon's part (agentwatch's work, not in this repository): an agent's request (`agentwatch browser program request <name> --unit <unit>|--label <label> --site <host>...`), with the command read from the running process; the names of the program's environment variables and its working folder, read at the request, which the pane shows and rule 3 does not compare (C11, a program's scope); the Browser pane's request, with that command and the session that asked; the approval, the decline and the removal only by the password login of the daemon's own user, not another operator login of the box, bound to the request's id and digest; the record in the gateway's store, which reaches the daemon only from the gateway; at the request, the refusal of the reserved names (who connects to a program's scope, above: the same names by the same rules), of a session name that starts with `prog.` in any letter case, of a host that is a public suffix (for example `co.uk`), and of a command that is not UTF-8; `programs` in `set_sessions` only to a service whose hello lists `programs`, and only with a non-empty `box.hosts`, with each item left out that a host of that `box.hosts` touches (an item host that is a box host, under one, or a parent of one), so that one item never makes every session's update a bad request; a `remote` item whose `box` starts with `prog.` in any letter case left out, as a job's scope is; for `seed`, the key's entry in `seed_hosts` before the first `set_sessions` that names the program; after a restart of the daemon, no `programs` until the gateway's push (the programs' tabs close: fail closed), or its docs name that gap; `program_remove` with the operator's provenance after the `set_sessions` that leaves the item out; an item whose row has `removing` `true` kept in `set_sessions` (the 503 keeps it closed, and each such `set_sessions` tries the delete again); the pane's Remove offered again while the `profiles` row of a removed program's key still shows its folder; `agentwatch browser endpoint --program <name>`, with no change of state; and the pane's rows of the programs, with their hosts, their endpoint, the approving login and its time.",
  "The vectors. `test/vectors/programs.json` holds good and bad items with their answers on each system, the keys of three names, the reserved names on both systems, the lines of `program_remove` with their kinds and their texts, and the rows of the fake; `test/contracts-programs.test.ts` reads it. `test/vectors/control.json` has the fake's hello with the feature, and `programs` `[]` in its status read `q1`.",
];

// The texts of the programs, exactly; <name>, <id>, <n>, <reason>, <domain>, <key> and <list> are filled at their use.
const PROG_RESERVED = "The agent door admits no connection to the scope of the program <name>: its job or unit <id> is agentwatch's or the agent browser's.";
const PROG_RESERVED_PID = "The agent door admits no connection to the scope of the program <name>: its process is agentwatch's daemon, the agent browser's service or a process that the service runs under.";
const PROG_RULE = "The agent door admits only the program <name> and the processes that it starts: rule <n> failed (<reason>).";
const PROG_CANNOT_READ = "The agent door cannot read the program that connects (<reason>), so it admits no connection to the scope of the program <name>.";
/** The reasons of each rule (C12, who connects to a program's scope). */
const PROG_WHY: Record<1 | 2 | 3 | 4, string[]> = {
  1: ["the program <name> does not run now", "the service cannot hold a pidfd of the program's pid", "the service cannot read the start time of the program's pid"],
  2: ["it is not the program's process or a process that it started", "it is the service itself or a process that the service started"],
  3: ["the program's executable changed since the operator's approval", "the program's command line changed since the operator's approval"],
  4: ["the peer changed during the check", "the service cannot read the peer and hold its pidfd", "the program's pid changed during the check", "the program's item changed during the check"],
};
const PROG_NO_LIST = "The agent browser is not ready: the allowlist has no list for this scope.";
const PROG_BUSY = "The agent browser is busy with the checks of the program <name>; try again in a moment.";
const PROG_NO_PROFILES = "The agent browser serves no program on this box: a program needs per-repo profiles (browser.max_profiles).";
const PROG_REMOVING = "The agent browser cannot serve the program <name> yet: the removal of its old profile is not complete.";
const PROG_CAP = "The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
const PROG_SEND_CAP = "The sign-in for <domain> was not sent: the agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
const PROG_SEND_NO_PROFILE = "The sign-in for <domain> was not sent: the agent browser has no profile of that name.";
const PROG_SEND_NONE = "The sign-in for <domain> was not sent: the program <name> takes no sign-in.";
const PROG_SEND_OFF_SITE = "The sign-in for <domain> was not sent: the program <name> does not use that site.";
const PROG_REMOVE_BOUND = "this program is still in set_sessions";
const PROG_REMOVE_NOT = "The profile <key> of the program was not removed: <reason>.";
const PROG_REMOVE_LEFT = "The profile <key> of the program was not all removed: <reason>; its key stays reserved, and the service tries again at its next start, at the next program_remove and at each set_sessions that names it.";
const PROG_OP_LIST_FILE = "The program <name> has no list: the list file <list>.json has its list name.";
const PROG_OP_LIST_USED = "The program <name> has no list: a session or a remote item uses its list name <list>.";
const PROG_OP_REMOVING = "The profile <key> of a removed program is not all deleted: <reason>.";
const PROG_ROW_KEYS = ["name", "scope", "key", "runs", "connections", "last_admit", "last_refusal", "removing"];
/** The fixed words of a row's last refusal, in the order of the checks, each with what gives it. */
const PROG_WORDS: Record<string, string> = {
  busy: "the bound of the checks, above", reserved: "the reserved rule, by name or by pid", not_running: "rule 1: not loaded, or no pid", cannot_read: "rule 1's other reasons, a query that fails or takes more than 2 s, and a check that cannot run",
  not_in_tree: "rule 2", service: "rule 2", command_changed: "rule 3", changed: "rule 4", no_profiles: "repo profiles only, above", removing: "the removal, above",
  no_list: "the list, above", lease: "the recording lease", held: "`starts_held`", not_ready: "a relay or a profile that is not ready, or a failed start: C11's 503s of step 4 and of the start at a use", cap: "the cap, above",
};

// The reference of an item of `programs` (C12, the programs: the item), with the field rules' bullet that points to it.
const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,58}$/;
const PROGRAM_KEY = /^prog-[0-9a-f]{16}$/;
/** A program's key: `prog-` and the first 16 lowercase hex digits of the SHA-256 of the name's UTF-8 bytes. */
const programKey = (name: string) => `prog-${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 16)}`;
const PROGRAM_UNIT = /^[A-Za-z0-9][A-Za-z0-9:_.@-]{0,254}$/;
const PROGRAM_LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const SIGN_IN_CHOICES = ["seed", "send", "none"];
/** A UTF-8 string with no NUL (a lone surrogate has no UTF-8 form). */
const utf8NoNul = (s: unknown): s is string => typeof s === "string" && !s.includes("\0") && Buffer.from(s, "utf8").toString("utf8") === s;
const domainCovers = (entry: string, host: string) => host === entry || host.endsWith(`.${entry}`);
/** One item, on a box of `kind` (`unit` on Linux, `label` on the Mac), with the box hosts as `import` reads them. */
function programItemFits(x: unknown, kind: "unit" | "label", box: string[]): boolean {
  if (!isObj(x)) return false;
  const other = kind === "unit" ? "label" : "unit";
  if (typeof x.name !== "string" || !PROGRAM_NAME.test(x.name) || x.scope !== `prog.${x.name}` || x.key !== programKey(x.name)) return false;
  if (Object.hasOwn(x, other) || typeof x[kind] !== "string") return false;
  if (kind === "unit" ? !(PROGRAM_UNIT.test(x.unit) && x.unit.endsWith(".service")) : !PROGRAM_LABEL.test(x.label)) return false;
  if (!utf8NoNul(x.exe) || !x.exe.startsWith("/") || Buffer.byteLength(x.exe) > 4096 || x.exe.endsWith(" (deleted)")) return false;
  if (!Array.isArray(x.argv) || x.argv.length < 1 || x.argv.length > 256 || !x.argv.every(utf8NoNul) || x.argv.reduce((n: number, a: string) => n + Buffer.byteLength(a), 0) > 32768) return false;
  if (!Array.isArray(x.hosts) || x.hosts.length < 1 || x.hosts.length > 64 || new Set(x.hosts).size !== x.hosts.length) return false;
  if (!x.hosts.every((h: unknown) => typeof h === "string" && hostOrNull(h) === h && !box.some((b) => domainCovers(h, b) || domainCovers(b, h)))) return false;
  return SIGN_IN_CHOICES.includes(x.sign_in);
}
/** `programs` of `set_sessions`: at most 64 items, each by the item's rules, no two names that differ only in case, no unit or label twice. */
function programsFit(v: unknown, kind: "unit" | "label" = "unit", boxHosts: unknown = []): boolean {
  if (!Array.isArray(v) || v.length > 64) return false;
  if (v.length === 0) return true;
  let box: string[];
  try { box = checkBoxHosts(boxHosts); } catch { return false; }
  const once = (xs: unknown[]) => new Set(xs).size === xs.length;
  return v.every((x) => programItemFits(x, kind, box)) && once(v.map((x: any) => x.name.toLowerCase())) && once(v.map((x: any) => x[kind]));
}
/** A scope with the programs' prefix, in any letter case. */
const progScope = (s: unknown) => typeof s === "string" && s.toLowerCase().startsWith("prog.");
/** A `sessions` or `remote` item whose scope has the programs' prefix. */
const progSession = (s: unknown) => isObj(s) && progScope(s.scope);

test("the programs: C12's part on who connects to a program's scope holds exactly PROGRAMS_WHO, right after the daemon's expected command and right before the hello, with no code span over a line break, no box path and no board ID", () => {
  const p = part(C12, PROGRAMS_WHO_HEADING);
  assert.ok(p, "the part");
  for (const s of PROGRAMS_WHO) assert.ok(says(p, s), `C12 says: ${s.slice(0, 120)}`);
  assert.equal(clean(p), PROGRAMS_WHO.join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${PROGRAMS_WHO_HEADING}`);
  assert.equal(C12.lastIndexOf("\n**", at - 2), C12.indexOf("\n**The daemon's expected command (rule 3's file;"), "after the daemon's expected command");
  assert.equal(C12.indexOf("\n**", at + 2), C12.indexOf("\n**The hello (the daemon lead's C7).**"), "right before the hello");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/(?<![\w>])\/home\/|\/Users\//.test(p), "no box path");
  assert.doesNotMatch(p, BOARD_ID, "no board ID");
  // The four rules, in the control door's order, the reserved rule (by name and by pid), the order and the failed query.
  for (const s of ["`systemctl --user show --property=Id --property=MainPID -- <unit>`", "the top-level `pid` line of `launchctl print gui/<uid>/<label>`",
    "The service gives each query 2 s, as the control door's `systemctl` query.", "gives the reason `the program <name> does not run now`",
    "A query that fails in another way, or that gives no answer in 2 s, is a check that cannot run (below).",
    "That pid is the walk's only root: no root of a session and no cgroup counts, on either system.",
    "A walk that starts at the service's own pid, or reaches it, refuses", "The program's process (the pid of rule 1, not the peer) runs the item's command",
    "split at each NUL, with the NUL at its end dropped", "the same count, and each argument the UTF-8 bytes of its string, byte for byte",
    "A path or an argument that is not UTF-8 never matches.", "After the checks the service manager names the same pid again, and the scope's item of the last `set_sessions` is the same as at the check's start",
    "On Linux a unit whose name, as written, starts with `agentwatch` or `agent-browser`", "the same rule for the `Id` of rule 1's query, so an alias of such a unit is refused too",
    "On the Mac a label that, in lowercase, is `com.agentwatch` or `sh.agentwatch`, or starts with `com.agentwatch.` or `sh.agentwatch.`",
    "`--daemon-unit`, `--service-unit` or `--gateway-label`", "agentwatch refuses the same names at the request",
    "or it is the service's own pid or a process that the service runs under", "A scope that no item of the last `set_sessions` has gets C11's no-list 503 at once",
    "the reserved rule by name with the item's `unit` or `label`; rule 1's query; the reserved rule by the query's `Id` and by its pid; then rules 1 to 4",
    "no repo profiles, a removal that is not complete, no list, the recording lease, `starts_held`, and a relay or a profile that is not ready; then the cap, and the start at a use",
    "A refusal before rule 1's query, and a query of rule 1 that fails, leave the row's `runs` as it was", "on a Linux kernel with no `SO_PEERPIDFD` (before 6.5) the service admits no program at all",
    "It never admits by a weaker rule.", "never the item's `exe` or `argv` or a URL",
    "For each program's scope at most 1 check runs at a time", "at most 8 connections wait for each scope", "waits for its turn, in the order of arrival",
    "A waiting connection whose socket closes leaves the queue.", "The queue of one scope never holds the check of another scope.",
    "The check of a waiting connection runs at its turn, with the peer that the accept read, and reads the scope's item then"])
    assert.ok(says(p, s), `the rule: ${s}`);
  // Each text in a code span, and each reason of each rule.
  for (const t of [PROG_RESERVED, PROG_RESERVED_PID, PROG_RULE, PROG_CANNOT_READ, PROG_NO_LIST, PROG_BUSY]) assert.ok(p.includes("`" + t + "`"), `in a code span: ${t}`);
  // The bound of the checks comes before the check, right after the scope with no item.
  assert.ok(flat(p).indexOf("The bound of the checks.") > flat(p).indexOf("A scope that no item of the last `set_sessions` has") && flat(p).indexOf("The bound of the checks.") < flat(p).indexOf("The check, each refusal with C11's 403"), "the bound's place in the order");
  for (const [n, list] of Object.entries(PROG_WHY)) for (const why of list) assert.ok(flat(p).includes("`" + why + "`"), `rule ${n}: ${why}`);
  assert.ok(says(p, `The reasons: rule 1 \`${PROG_WHY[1][0]}\`,`), "the reasons start with rule 1");
});

test("the programs: C12's part holds exactly PROGRAMS_C12, right after the repo profiles and right before the event stream, with no code span over a line break, no box path and no board ID", () => {
  const p = part(C12, PROGRAMS_HEADING);
  assert.ok(p, "the part");
  for (const s of PROGRAMS_C12) assert.ok(says(p, s), `C12 says: ${s.slice(0, 120)}`);
  assert.equal(clean(p), PROGRAMS_C12.join(" "), "the part holds no other text");
  const at = C12.indexOf(`**${PROGRAMS_HEADING}`);
  assert.equal(C12.lastIndexOf("\n**", at - 2), C12.indexOf(`\n**${REPO_HEADING}`), "after the repo profiles");
  assert.equal(C12.indexOf("\n**", at + 2), C12.indexOf("\n**The event stream (service to daemon; the daemon lead's C8).**"), "right before the event stream");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(!/(?<![\w>])\/home\/|\/Users\//.test(p), "no box path");
  assert.doesNotMatch(p, BOARD_ID, "no board ID");
  // The decisions of the approval, each in the part.
  for (const s of ["a list of at most 64 items", "`name` is 1 to 59 characters of `[A-Za-z0-9._-]`, the first a letter or a digit",
    "that has two items with the same name in any letter case, the same `unit` or the same `label`", "`key` is `prog-` and the first 16 lowercase hex digits of the SHA-256 of the name's UTF-8 bytes",
    "An item whose `scope` or `key` is not its name's breaks the rules.", "An item has exactly one of `unit` and `label`, of the box's own kind",
    "never from a unit file or a plist", "`argv` is the whole command line from argv[0] on", "An item has no pid and no start time: the service reads them itself at each accept",
    "The service checks each of these rules itself.", "the first a letter or a digit, that end with `.service`. The service passes `--` before it to `systemctl`.",
    "`exe` is an absolute path of at most 4096 bytes, and an `exe` that ends with ` (deleted)`", "1 to 256 strings, with at most 32768 bytes in all",
    "so a path or an argument that is not UTF-8 cannot be bound", "each a host that the host rules give back as it is (as `domain` of `send_profiles`, the field rules, above)",
    "A host covers itself and each host under it, as a list's entry does (C5).", "agentwatch refuses a host that is a public suffix, for example `co.uk`, at the request",
    "No host of an item is a box host, a host under a box host, or a parent domain of a box host", "A `programs` with an item needs `box.hosts` that `import` takes",
    "The fake service lists it too, with its own rules (the fake service, below).", "takes a `sessions` item or a `remote` item with that prefix as a bad request",
    "the hello's `v` stays 1", "It has no `.`, so no repo's list name takes it", "and it is neither `no-repo` nor `jobs`",
    "The list name of a program's scope is its key", "the scope has no list (fail closed)", "Its link gets the shape of stage 1c, as the profile `jobs` does",
    "so a receiver without `repo_scopes` serves it", "The service never routes a program's scope to the shared profile",
    "A program's Chrome counts toward `max_profiles` while it runs", "Each service whose hello lists `repo_profiles` lists `programs` too (the hello, above), so the cap's refusal names programs",
    "No travel takes a program's profile", "no record is granted to a program's key", "hold for a program's scope as for each scope",
    "so it also copies the cookies of a parent domain of a host", "The daemon puts that entry into a `config` before the first `set_sessions` that names the program",
    "its `seed.json` says `none`, and no later entry moves a cookie into it", "`send_profiles` never gives a program's key.",
    "With `send` or `none` the profile gets no copy, whatever `seed_hosts` holds", "It removes no folder: a later item with the same name uses the profile as it was.",
    "The copy drops the box's own cookies as `import` does (above): each cookie whose name is one of `box.cookie_names` or starts with `agentwatch`, and each cookie that a box host would get.",
    "only while an item of the last `set_sessions` has that key, and only when that item's `sign_in` is `seed` or `send`", "the service checks each of these rules itself",
    "A key of the last `seed_hosts` is a named key for a send (the send, above), but for a program's key that rule holds only together with this one",
    "(`stopped` with the reason `program`", "It writes no entry into the file of ended scopes (`ended-scopes.json`), so a later item with the same name is served at once.",
    "The daemon sends no `session_ended` and no `launch_check` with a program's scope", "It is an operator act, as `shared_profile_remove` is: the service applies it only with `kind: operator`, and another kind gets `not the operator`",
    "The daemon sends it with the operator's provenance at the operator's Remove, after a `set_sessions` that leaves the item out.", "and only then answers: `data`: `{}`",
    "While a key is in the record, a program of that key gets no profile", "the program's row has `removing` `true`, and `operator_text` gets the sentence",
    "The service tries the delete of each key of the record again at each of its starts, at each `program_remove`, and after the answer of each `set_sessions` that has an item with that key.",
    "`ws+unix://<the agent door's socket>:/devtools/browser/prog.<name>`", "The URL is no secret: the check is the gate.",
    "A row holds no URL, no path, no `exe` and no `argv`.", "The daemon gives the rows only to the operator's view, never to an agent's `status`.",
    "after a restart of the daemon, no `programs` until the gateway's push (the programs' tabs close: fail closed)",
    "`runs` is `true` or `false` by the answer of rule 1's query at the scope's last accept whose query gave one", "a query that fails or gives no answer in 2 s, leave it as it was; then `last_refusal` names `cannot_read` for the failed query",
    "and so does a key of the removal record (the removal, below)", "`{\"keys\":[\"<key>\",...]}`", "A record that the service cannot read at its start, or that is not of that form, counts as empty, and the service logs it. So a key whose delete had failed can get its old folder, with its cookies, back when the operator approves that name again; the `profiles` row of the key still shows the folder, and the pane offers Remove.",
    "A delete that fails, and a record that the service cannot write after the folder went, keep the key in the record",
    "`last_admit` is the time of the last connection of the scope that passed the check (the reserved rule and rules 1 to 4)",
    "until a later connection of the scope gets its upgrade", "A scope that no item has gets no row, so no word names it.",
    "the names of the program's environment variables and its working folder, read at the request, which the pane shows and rule 3 does not compare",
    "only by the password login of the daemon's own user, not another operator login of the box", "the refusal of the reserved names",
    "`test/vectors/programs.json` holds good and bad items with their answers on each system", "`test/contracts-programs.test.ts` reads it"])
    assert.ok(says(p, s), `the decision: ${s.slice(0, 80)}`);
  for (const t of [PROG_NO_PROFILES, PROG_REMOVING, PROG_CAP, PROG_SEND_CAP, PROG_SEND_NO_PROFILE, PROG_SEND_NONE, PROG_SEND_OFF_SITE, PROG_REMOVE_BOUND, PROG_REMOVE_NOT, PROG_REMOVE_LEFT]) assert.ok(p.includes("`" + t + "`"), `in a code span: ${t}`);
  for (const t of [PROG_OP_LIST_FILE, PROG_OP_LIST_USED, PROG_OP_REMOVING]) assert.ok(says(p, `"${t}"`), `the operator's sentence: ${t}`);
  assert.ok(says(p, "`" + JSON.stringify(PROG_ROW_KEYS).replace("[", "{").replace("]", "}") + "`"), "the row's keys");
  // Each fixed word with what gives it, in the order of the checks, and no other word.
  const words = flat(p).slice(flat(p).indexOf("Its `reason` is one fixed word"), flat(p).indexOf("A scope that no item has gets no row"));
  for (const [w, why] of Object.entries(PROG_WORDS)) assert.ok(words.includes("`" + w + "` (" + why + ")") || words.includes("`" + w + "` and `service` (" + why + ")") || words.includes("`" + w + "` (rule 2)"), `the fixed word ${w}: ${why}`);
  const order = Object.keys(PROG_WORDS).map((w) => words.indexOf("`" + w + "`"));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the words in the order of the checks");
});

test("the programs: C12's other parts say each text of PROGRAMS_CHANGED exactly, each new text in its place, and no replaced text; no board ID", () => {
  assert.equal(PROGRAMS_CHANGED.length, 13);
  for (const e of PROGRAMS_CHANGED) {
    const file = e.file === "C11" ? C11 : C12;
    assert.ok(says(file, e.text), `${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(file, e.old), `${e.why}: the old text is gone`);
    if (e.after) assert.ok(flat(file).includes(`${flat(e.after)} - ${flat(e.text)}`), `${e.why}: right after ${e.after.slice(0, 80)}`);
    assert.ok(e.old || /\(the programs, (below|above)\)/.test(e.text), `${e.why}: a new text points to the part`);
  }
  assert.doesNotMatch(JSON.stringify(PROGRAMS_CHANGED), BOARD_ID);
  // The field rules end with the two bullets of the programs (the reference's FIELD_RULES holds them exactly).
  const bullets = RULES.split("\n- ").slice(1).map((b) => flat(b).trim());
  assert.ok(bullets.at(-2)!.startsWith("`programs` of `set_sessions` is optional") && bullets.at(-1)!.startsWith("`program` of `program_remove` is a program's key"), "the last two field rules");
  // program_remove is apart from the requests' table, as send_profiles is; the status key is outside the row, as the keys of repo_profiles.
  const rows = table(C12, "| Op | Fields | What the service does, and its answer's `data` |");
  assert.ok(!rows.has("program_remove"), "program_remove is apart from the requests' table");
  assert.ok(!spans(table(C12, "| Read | Its answer's `data` |").get("status")![0])[0].includes("\"programs\""), "the status row stays as it is");
  assert.ok(says(part(C12, "The hello (the daemon lead's C7)."), "The feature name `programs`"), "the hello names the feature");
});

test("the programs: the texts. No text that a program or an agent reads names a stop or a start (I2); the cap's texts with the feature have the form of the repo profiles' texts, which stay for a service without it; the rule's text has the form of the control door's", async () => {
  for (const t of [PROG_RESERVED, PROG_RESERVED_PID, PROG_RULE, PROG_CANNOT_READ, PROG_NO_PROFILES, PROG_REMOVING, PROG_BUSY, PROG_CAP, PROG_SEND_NONE, PROG_SEND_OFF_SITE, ...Object.values(PROG_WHY).flat()])
    assert.ok(!/\b(stop|stops|stopped|start|starts|started|restart)\b/i.test(t.replace(/the processes that it starts|a process that (it|the service) started|the start time/g, "")), `I2: ${t}`);
  // The cap: the same sentence with "repos and programs", and the send's text ends with it, as the repo profiles' send text does.
  assert.ok(PROG_SEND_CAP.endsWith(PROG_CAP.charAt(0).toLowerCase() + PROG_CAP.slice(1)), "the send's cap text holds the cap's refusal");
  // Each service that lists repo_profiles lists programs too: the repo profiles' cap texts are the programs' texts.
  assert.deepEqual([REPO_CAP, REPO_SEND_CAP], [PROG_CAP, PROG_SEND_CAP], "one cap text, which names programs");
  assert.ok(!C12.includes("runs the most repos that") && !C11.includes("runs the most repos that"), "no cap text without programs");
  for (const t of [PROG_CAP, PROG_NO_PROFILES]) assert.ok(C12.includes("`" + t + "`"), `C12: ${t}`);
  // The rule's text has the control door's and the carrier's form, with the agent door and the program.
  assert.match(PROG_RULE, /^The agent door admits only the program <name> and the processes that it starts: rule <n> failed \(<reason>\)\.$/);
  assert.match(PROG_CANNOT_READ, /^The agent door cannot read the program that connects \(<reason>\), so /);
  const { refusedRule, carrierRefused } = await import("../src/service/admission.ts");
  assert.ok(refusedRule(2, "x").endsWith(": rule 2 failed (x).") && carrierRefused(2, "x").endsWith(": rule 2 failed (x)."), "the form of the control door's and the carrier's rules");
  assert.ok(PROG_WHY[1].includes("the program <name> does not run now"), "rule 1 names the program that does not run");
});

test("the programs: the reference of an item: a good item fits on its box, each broken rule makes set_sessions a bad request, the key is prog- and 16 hex digits of the name's SHA-256, no other key class takes it, and a session's scope with the prefix in any case is refused", () => {
  const item = (o: Record<string, unknown> = {}) => ({ name: "mj-worker", scope: "prog.mj-worker", key: programKey("mj-worker"), unit: "example-mj.service", exe: "/usr/bin/node", argv: ["/usr/bin/node", "--disable-sigusr1", "/opt/example/worker.js"], hosts: ["example.com"], sign_in: "seed", ...o });
  const set = (programs: unknown, sessions: unknown[] = [], remote: unknown[] = []) => ({ t: "req", id: "p1", op: "set_sessions", by: { kind: "daemon", user: "u", via: "daemon" }, sessions, remote, box: { hosts: ["agent.box.example"], cookie_names: [] }, programs });
  const fits = (req: any) => requestFits(req, OPS.set_sessions.fields);
  assert.ok(fits(set([item()])) && fits(set([])), "a good item, and no program");
  assert.ok(fits((({ programs, ...r }) => r)(set([]))), "no field");
  assert.ok(programsFit([item({ unit: undefined, label: "com.example.mj-worker" })].map((x) => (({ unit, ...r }) => r)(x)), "label", ["agent.box.example"]), "a Mac item with its label");
  // The key: the first 16 lowercase hex digits of the SHA-256 of the name's UTF-8 bytes.
  assert.equal(programKey("mj-worker"), `prog-${createHash("sha256").update(Buffer.from("mj-worker", "utf8")).digest("hex").slice(0, 16)}`);
  assert.match(programKey("mj-worker"), PROGRAM_KEY);
  assert.notEqual(programKey("MJ-worker"), programKey("mj-worker"), "the key of each name's own bytes");
  // No other key class takes a program's key: no repo's list name (a "." or r- and 16 hex digits), no no-repo, no jobs.
  for (const name of ["a", "mj-worker", "x".repeat(59), "A.b_c-d"]) {
    const k = programKey(name);
    assert.ok(!k.includes(".") && SCOPE.test(k) && k !== "no-repo" && k !== "jobs" && !grantKey(k), `the key of ${name}`);
    assert.ok(SCOPE.test(`prog.${name}`), `the scope of ${name} is a scope`);
  }
  assert.ok(!SCOPE.test(`prog.${"x".repeat(60)}`), "a name of 60 characters gives no scope");
  // Each broken rule.
  const bad: [string, unknown][] = [
    ["a name of 60 characters", [item({ name: "x".repeat(60), scope: `prog.${"x".repeat(60)}`, key: programKey("x".repeat(60)) })]],
    ["a name that starts with a dot", [item({ name: ".mj", scope: "prog..mj", key: programKey(".mj") })]],
    ["a name with a slash", [item({ name: "mj/w", scope: "prog.mj/w", key: programKey("mj/w") })]],
    ["a scope that is not the name's", [item({ scope: "prog.other" })]], ["a scope in another case", [item({ scope: "PROG.mj-worker" })]],
    ["a key that is not the name's", [item({ key: programKey("other") })]], ["a key in uppercase", [item({ key: programKey("mj-worker").toUpperCase() })]],
    ["both unit and label", [item({ label: "com.example.mj" })]], ["a label on Linux", [(({ unit, ...r }) => ({ ...r, label: "com.example.mj" }))(item())]],
    ["a unit that is no service", [item({ unit: "example.timer" })]], ["a unit that starts with a hyphen", [item({ unit: "-x.service" })]],
    ["a relative exe", [item({ exe: "node" })]], ["an exe with a NUL", [item({ exe: "/usr/bin/no\0de" })]], ["an exe that ends with ' (deleted)'", [item({ exe: "/usr/bin/node (deleted)" })]],
    ["an exe of 4097 bytes", [item({ exe: `/${"e".repeat(4096)}` })]], ["an exe that is not UTF-8", [item({ exe: "/usr/bin/\ud800" })]],
    ["no argv", [item({ argv: [] })]], ["an argument with a NUL", [item({ argv: ["/usr/bin/node", "a\0b"] })]], ["257 arguments", [item({ argv: Array.from({ length: 257 }, () => "/a") })]],
    ["32769 bytes of argv", [item({ argv: [`/${"a".repeat(32768)}`] })]], ["an argument that is not UTF-8", [item({ argv: ["/usr/bin/node", "\udc80"] })]], ["no host", [item({ hosts: [] })]],
    ["a host of one label", [item({ hosts: ["com"] })]], ["a host in uppercase", [item({ hosts: ["Example.com"] })]], ["a box host", [item({ hosts: ["agent.box.example"] })]],
    ["a host under a box host", [item({ hosts: ["x.agent.box.example"] })]], ["a parent domain of a box host", [item({ hosts: ["box.example"] })]],
    ["two items with the same unit", [item(), item({ name: "other", scope: "prog.other", key: programKey("other") })]],
    ["65 hosts", [item({ hosts: Array.from({ length: 65 }, (_, i) => `h${i}.example.com`) })]], ["a host twice", [item({ hosts: ["example.com", "example.com"] })]],
    ["a host that is no list entry", [item({ hosts: ["https://example.com/"] })]], ["another sign-in choice", [item({ sign_in: "copy" })]],
    ["two names that differ only in case", [item(), item({ name: "MJ-worker", scope: "prog.MJ-worker", key: programKey("MJ-worker"), unit: "other.service" })]],
    ["65 items", Array.from({ length: 65 }, (_, i) => item({ name: `p${i}`, scope: `prog.p${i}`, key: programKey(`p${i}`), unit: `p${i}.service` }))],
    ["no list", item()], ["an item that is no object", ["mj-worker"]],
  ];
  for (const [what, v] of bad) assert.ok(!fits(set(v)), `a bad request: ${what}`);
  assert.ok(fits(set(Array.from({ length: 64 }, (_, i) => item({ name: `p${i}`, scope: `prog.p${i}`, key: programKey(`p${i}`), unit: `p${i}.service` })))), "64 items");
  assert.ok(fits(set([item({ argv: [`/${"a".repeat(32767 - 255)}`, ...Array.from({ length: 255 }, () => "b")], exe: `/${"e".repeat(4095)}` })])), "256 arguments of 32768 bytes, an exe of 4096 bytes");
  assert.ok(!fits({ ...set([item()]), box: { hosts: [], cookie_names: [] } }), "an item with no box host");
  assert.ok(fits(set([item({ hosts: Array.from({ length: 64 }, (_, i) => `h${i}.example.com`) })])), "64 hosts");
  // A session's scope with the programs' prefix, in any letter case, is a bad request; the prefix alone in a longer word is not.
  const session = (scope: string) => ({ scope, repo: null, roots: [], cgroup: null, lifetime_id: null, mcp_token: null });
  for (const s of ["prog.x", "Prog.x", "PROG.mj-worker"]) assert.ok(!fits(set([], [session(s)])), `a session ${s}`);
  for (const s of ["prog-x", "program.x", "progx"]) assert.ok(fits(set([], [session(s)])), `a session ${s} passes`);
  const remote = (box: string) => ({ scope: `${box}/s1`, box, list: "l1", mcp_token: "c".repeat(64) });
  assert.ok(!fits(set([], [], [remote("Prog.box")])) && fits(set([], [], [remote("progbox")])), "a remote item with the prefix, and one without");
  const ended = (op: string, scope: string) => ({ t: "req", id: "e1", op, by: { kind: "daemon", user: "u", via: "daemon" }, scope });
  for (const op of ["session_ended", "launch_check"]) assert.ok(!requestFits(ended(op, "prog.mj-worker"), OPS[op].fields) && requestFits(ended(op, "progx"), OPS[op].fields), `${op} with the prefix`);
  assert.ok(!control.requests.some((v: any) => Object.hasOwn(v.req, "programs") || (v.req.op === "set_sessions" && Array.isArray(v.req.sessions) && v.req.sessions.some(progSession))), "no vector of today breaks the new rule");
  // program_remove's field.
  assert.ok(fieldFits("program", programKey("mj-worker")) && !fieldFits("program", "prog-0123") && !fieldFits("program", "mj-worker") && !fieldFits("program", programKey("a").toUpperCase()), "the field program");
});

test("the programs: the jobs and units that the check refuses are the code's: agentwatch's daemon and the service by their default names, under the prefixes of C12's text", async () => {
  const mac = await import("../src/service/mac.ts");
  const owner = await import("../src/service/unit/owner.ts");
  const p = flat(part(C12, PROGRAMS_WHO_HEADING));
  const macReserved = (label: string) => ["com.agentwatch", "sh.agentwatch"].some((p) => label.toLowerCase() === p || label.toLowerCase().startsWith(`${p}.`));
  const linuxReserved = (unit: string) => unit.startsWith("agentwatch") || unit.startsWith("agent-browser");
  for (const l of [mac.MAC_DAEMON_LABEL, mac.MAC_SERVICE_LABEL, "com.agentwatch.gateway"]) { assert.ok(macReserved(l), l); assert.ok(p.includes("`" + l + "`"), `C12 names ${l}`); }
  for (const u of ["agentwatch.service", owner.SERVICE_UNIT, "agentwatch-gateway.service"]) { assert.ok(linuxReserved(u), u); assert.ok(p.includes("`" + u + "`"), `C12 names ${u}`); }
  for (const l of ["com.example.mj-worker", "com.agentwatchx", "sh.agentwatchx"]) assert.ok(!macReserved(l), `${l} is no job of agentwatch`);
  // The code's rule is this reference (the vectors' names: test/contracts-programs.test.ts).
  const { reservedName } = await import("../src/service/programs/item.ts");
  for (const l of [mac.MAC_DAEMON_LABEL, mac.MAC_SERVICE_LABEL, "com.agentwatch.gateway", "SH.AgentWatch.x", "com.example.mj-worker", "com.agentwatchx"]) assert.equal(reservedName("label", l), macReserved(l), l);
  for (const u of ["agentwatch.service", owner.SERVICE_UNIT, "Agentwatch.service", "example.service"]) assert.equal(reservedName("unit", u), linuxReserved(u), u);
  assert.ok(says(C12, "There `--daemon-unit` is agentwatch's launchd label, by default `com.agentwatch`."), "the control door's default label");
});

// C12, the session cookies on disk (repo profiles and programs; the operator's request and answer of 2026-12-16): the text
// holds the decided values, and the protection facts that it states hold in the code: Linux's agent Chrome runs with
// --password-store=basic, and the service adds no --use-mock-keychain.
test("the session cookies on disk: C12's text holds the decided values (the quantized end, the ends of the read, the turn, the stop's bounds and sums, the removal with keep, the file), and the protection facts hold in the code", async () => {
  const p = REPO_PART();
  for (const s of [
    "the service also writes the session cookies of a repo profile (a repo's key or `no-repo`) and of a program's profile into the profile's own cookie store as persistent cookies",
    "While the profile's receiver's hello lists `cookies_keep` (C4, the receiver 0.3.30)",
    "A repo profile writes each of them except the box's own cookies (the import's rule: each cookie whose name is one of `box.cookie_names` or starts with `agentwatch`, and each cookie that a box host would get).",
    "The end of a write is the start of the current UTC day + 31 days + 0.5 s",
    "`ends` holds the ends that the writes of the last 31 days gave (the starts of today and of the 30 days before, each + 31 days + 0.5 s, each at least 60 s ahead)",
    "a cookie that the service wrote ends 30 to 31 days after its last write. No other persistent cookie reaches the service.",
    "and every 10 minutes while its Chrome runs and its link is up, but not while the start's set is still due.",
    "The send's answer waits for its write: at most 7 s more, 18 s on a Mac",
    "One lock of each profile orders its writes (each read with its set), the removals of the hosts that leave a program (below) and the imports of a send",
    "At the end of a program (a `set_sessions` that leaves its item out) the write before that stop uses the hosts and the `sign_in` of the last item.",
    "At the service's own stop the writes of all profiles and of the shared profile run first, together, before any Chrome stops (also before the blanket Chrome's stop), with at most 2 s in all, 8 s on a Mac",
    "So on Linux the service's stop takes at most 2 s + 7 s = 9 s of the 10 s that its unit gives it (`TimeoutStopSec=10`), and on the Mac at most 8 s + 7 s = 15 s of the 20 s that launchd gives it (launchd's default `ExitTimeOut`: the job's plist sets none)",
    "so a crash of Chrome or of the box in that time loses the newest write. A tab's `sessionStorage` still ends with its tab.",
    "and no file of the service holds one: the profile's own Chrome cookie store does.",
    "`<state>/profiles/<key>/program-hosts.json` (mode 0600, `{\"hosts\":[\"<host>\",...]}`)",
    "and for this rule an item whose `sign_in` is `none` has no hosts.",
    "The service sends `cookies_remove` (C4) with the dropped hosts as `hosts` and the item's hosts as `keep`",
    "only after a `cookies_remove` that answered with `failed` 0, or when no host was dropped.",
    "A removal that fails, that gets no answer in 15 s (20 s on a Mac) or whose `failed` is above 0 leaves the file as it is",
    "A file that the service cannot read or parse: the service logs it, removes nothing, and writes the item's hosts into it (the decided choice).",
    "The file's write never makes the profile's folder",
    "On Linux the agent Chrome, also the shared profile's, runs with `--password-store=basic`, so Chrome encrypts the stored cookies with its fixed key, and any process of the same OS user can read them.",
    "and the service adds no `--use-mock-keychain` (the config's `chrome_args` could add it), so the key is the item \"Chrome Safe Storage\" of the user's login keychain, the same key as the operator's own Chrome",
    "for repo profiles the operator's answer of 2026-12-16: on disk, for repo profiles and programs, so that nothing is lost",
    "The shared profile of the one-profile way (`<state>/profile`) writes as a repo profile does while the hello of its receiver on the main link lists `cookies_keep`",
    "the blanket Chrome and the shared profile's Chrome for a repo profile's copy (the seed, above) get no write, as before.",
    "and in the one-profile way only the blanket Chrome stops after the writes (the shared profile's Chrome stays).",
    "the answer waits for the write, at most 7 s more, 18 s on a Mac, and more while another write of the shared profile runs",
    "The service's own stop leaves the shared profile's Chrome running for the next owner (it runs detached), and the write still runs, so a reboot after it finds the newest cookies on disk.",
    "The write before a stop runs under the unit's lock while the Chrome still runs, so no start comes between the write and the stop",
    "One lock orders the shared profile's writes (each read with its set), the imports of a send and the sign-in act's moves into it",
    "The shared profile keeps no set in memory: the write before each stop puts its session cookies on disk.",
    "its session cookies still end with its Chrome.",
    "with the receiver that the operator loaded unpacked, so it writes too, with the Mac's bounds.",
    "but not before the fail-closed watch's stop, which stops at once as before and does not wait for the lock (as a repo profile's stop with no link; the 10 minute turn bounds what it loses)",
    "The stop waits for the shared profile's lock (below) at most 7 s, 18 s on a Mac, while a send's import or another write holds it; when the lock does not come in that time, the stop goes on with no write and writes a log line, and an import that still runs then fails as before. With the lock, the write has its own bound: at most 7 s more, 18 s on a Mac.",
    "The protection of the stored cookies (repo profiles, the shared profile and programs). On Linux the agent Chrome, also the shared profile's, runs with `--password-store=basic`",
    "On the Mac the agent Chrome is the operator's Google Chrome.app (the shared profile's Chrome is the service's own instance of it), and the service adds no `--use-mock-keychain`",
  ]) assert.ok(says(p, stopCloseNow(s)), `C12 says: ${s}`);
  const part = await import("../src/service/profiles/part.ts");
  assert.deepEqual([part.DISK_KEEP_END_DAYS, part.DISK_KEEP_MARK_S, part.DISK_KEEP_ENDS_LEAD_S, part.DISK_KEEP_EVERY_MS, part.DISK_KEEP_SHUTDOWN_MS, part.DISK_KEEP_SHUTDOWN_MS_MAC], [31, 0.5, 60, 600_000, 2_000, 8_000], "the code's values of the text");
  assert.deepEqual([part.PROFILE_SESSION_READ_MS, part.PROFILE_SESSION_SET_MS, part.PROFILE_SESSION_READ_MS_MAC, part.PROFILE_SESSION_SET_MS_MAC], [2_000, 5_000, 8_000, 10_000], "the read's 2 s and 8 s, the set's 5 s and 10 s: a send's answer waits at most 7 s more, 18 s on a Mac");
  assert.deepEqual([part.PROFILE_SESSION_SET_MS + part.PROFILE_SESSION_SET_LATE_MS, part.PROFILE_SESSION_SET_MS_MAC + part.PROFILE_SESSION_SET_LATE_MS], [15_000, 20_000], "the removal's 15 s and 20 s");
  const { PROGRAM_HOSTS_FILE } = await import("../src/service/profiles/program-hosts.ts");
  const { COOKIES_KEEP_FEATURE } = await import("../src/service/profiles/session-cookies.ts");
  assert.deepEqual([PROGRAM_HOSTS_FILE, COOKIES_KEEP_FEATURE], ["program-hosts.json", "cookies_keep"]);
  const unit = readFileSync(new URL("../src/service/unit/unit.ts", import.meta.url), "utf8");
  assert.match(unit, /const argv = \[binary, `--user-data-dir=\$\{profile\}`, \.\.\.AGENT_ARGS, "--password-store=basic",/, "Linux's agent Chrome: --password-store=basic");
  const src = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? src(new URL(`${d.name}/`, dir)) : d.name.endsWith(".ts") ? [readFileSync(new URL(d.name, dir), "utf8")] : []));
  assert.ok(!src(new URL("../src/", import.meta.url)).some((t) => t.includes("mock-keychain")), "the service adds no --use-mock-keychain");
});
