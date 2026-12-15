// Contract C13 (triggered jobs, v1, a draft): docs/contracts/C13.md and test/vectors/jobs.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { fileURLToPath } from "node:url";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const readOr = (p: string) => { try { return read(p); } catch { return ""; } };
const C13 = readOr("docs/contracts/C13.md");
const C12 = readOr("docs/contracts/C12.md");
const RAW = readOr("test/vectors/jobs.json");
const V: any = RAW ? JSON.parse(RAW) : {};
const SELF = readFileSync(new URL(import.meta.url), "utf8");

const flat = (t: string) => t.replace(/\s+/g, " ");
const says = (text: string, s: string) => flat(text).includes(flat(s));
const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
const keysOf = (o: object) => Object.keys(o).sort();
const spans = (cell: string) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const ints = (cell: string) => [...cell.replace(/`[^`]*`/g, "").matchAll(/\d+/g)].map((m) => Number(m[0]));
function part(text: string, heading: string) {
  const start = text.indexOf(`**${heading}`);
  if (start < 0) return "";
  const next = text.indexOf("\n**", start + 1);
  return text.slice(start, next < 0 ? undefined : next);
}
function rows(text: string, header: string, from = 0) {
  const lines = text.split("\n");
  const at = lines.findIndex((l, i) => i >= from && l === header);
  assert.ok(at >= 0, `the table ${header}`);
  const out: string[][] = [];
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith("| ")) break;
    out.push(line.slice(2, -2).split(" | ").map((c) => c.trim()));
  }
  return out;
}
function table(text: string, header: string) {
  const map = new Map<string, string[]>();
  for (const cells of rows(text, header)) for (const name of spans(cells[0].split(" (")[0])) map.set(name, cells.slice(1));
  return map;
}
const keysIn = (span: string) => [...span.matchAll(/"([a-z_0-9]+)"/g)].map((m) => m[1]);
function bulletKeys(text: string, key: string) {
  const at = flat(text).indexOf(`- \`${key}\` `);
  assert.ok(at >= 0, `the bullet of ${key}`);
  const m = /`(\{"[^`]+\})`/.exec(flat(text).slice(at));
  assert.ok(m, `the keys of ${key}`);
  return keysIn(m[1]);
}

const ERRORS: { code: string; status: number; retry: boolean }[] = V.errors ?? [];
const ERROR = new Map(ERRORS.map((e) => [e.code, e]));
const FAILURES: { code: string; pauses: boolean }[] = V.failureCodes ?? [];
const STOP_CODES = FAILURES.filter((f) => f.pauses).map((f) => f.code);
const END_CODES: { code: string; state: string }[] = V.endCodes ?? [];
const REASONS: { reason: string; end: string }[] = V.waitReasons ?? [];
const L: any = V.limits ?? {};
const KINDS: string[] = (V.kinds ?? []).map((k: any) => k.kind);
const TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const ms = (t: string) => new Date(t).getTime();
const iso = (n: number) => new Date(n).toISOString().replace(/\.000Z$/, "Z");
const isTime = (t: unknown) => typeof t === "string" && TIME.test(t) && iso(ms(t)) === t;
const form = (name: string) => new RegExp(V.forms?.[name]?.pattern ?? "^$");
const FINGERPRINT = /^[0-9a-f]{64}$/;
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
// RFC 4648, lower case, no padding (C13, the job id).
function base32(buf: Buffer) {
  let bits = 0, value = 0, s = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { s += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return bits > 0 ? s + B32[(value << (5 - bits)) & 31] : s;
}
// C13, the job object: poll_after_s.
const pollAfter = (notBefore: string | null, now: string) =>
  notBefore === null ? L.poll_after_s.unknown : Math.min(L.poll_after_s.max, Math.max(L.poll_after_s.min, Math.ceil((ms(notBefore) - ms(now)) / 1000)));
// C13, the kinds of v1: the pattern, the WHATWG URL parser's serialization is the link as sent, and the handle's bytes are
// strict UTF-8 (TextDecoder's fatal mode follows the WHATWG decoder: no overlong form, no surrogate, nothing over U+10FFFF).
const handleBytes = (h: string) => {
  const out: number[] = [];
  for (let i = 0; i < h.length;) {
    if (h[i] === "%") { out.push(parseInt(h.slice(i + 1, i + 3), 16)); i += 3; } else { out.push(h.charCodeAt(i)); i++; }
  }
  return Uint8Array.from(out);
};
const strictUtf8 = (b: Uint8Array) => { try { new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b); return true; } catch { return false; } };
const validLink = (x: unknown) => {
  if (typeof x !== "string" || !form("linkedin_url").test(x)) return false;
  try { if (new URL(x).href !== x) return false; } catch { return false; }
  return strictUtf8(handleBytes(x.slice("https://www.linkedin.com/in/".length).replace(/\/$/, "")));
};
const profile = (h: string) => `https://www.linkedin.com/in/${h}`;

// ---- the head and the parts ----

test("C13's head: the master, v1 and a draft until the daemon lead's OK, its sources with the operator's answer, the four parts and the vectors", () => {
  const head = part(C13, "The master of C13");
  for (const s of ["**The master of C13 (v1, a draft).** This file is the master for C13.", "The file is v1, a draft until the daemon lead's OK: nothing is built.",
    "the triggered-jobs design, draft 2 (2026-12-02)", "the operator's answer to the design (2026-12-03), a yes with two changes: the box holds no count limit of jobs, and only one job runs at a time; and the operator can approve a caller on a primary box and a fallback box",
    "this file takes the stricter value and lists it under \"Open points\" at the end.", "The vectors: `test/vectors/jobs.json`."]) assert.ok(says(head, s), s);
  assert.ok(!/working number|the number is open/.test(C13), "the number is fixed");
  const parts = rows(C13, "| Part | Side | What it does |");
  assert.deepEqual(parts.map((c) => c[1]), ["a caller (a server of another party)", "agentwatch's gateway on the box", "agent-browser's service", "the agentwatch daemon, over C12"]);
  assert.ok(!parts.some((c) => /pace/.test(c[2])), "no pace in the parts");
  assert.match(V.contract ?? "", /^C13, docs\/contracts\/C13\.md: .* v1, a draft until the daemon lead's OK/);
});

test("C12.md has one pointer line to C13, and names C13 nowhere else", () => {
  const line = "**C13.** `docs/contracts/C13.md` (triggered jobs) adds requests, an event and a hello feature to this door.";
  assert.equal(C12.split("\n").filter((l) => l.includes("C13")).length, 1);
  // The job window design: C13 adds events now (JOB_WINDOW_C12, below).
  assert.ok(C12.split("\n").includes(jobWindowNow(line)), "the pointer line");
});

test("C13 states who approves, the key, and what an agent may never do", () => {
  const approvals = rows(C13, "| Approval | Where | What the operator sets |").map((c) => c[0].slice(0, 3));
  assert.deepEqual(approvals, ["A1.", "A2.", "A3.", "A4."]);
  assert.ok(says(C13, "Only the operator approves. An agent reads and lowers, and never approves, resumes or widens."));
  const key = part(C13, "The key.");
  assert.ok(key.includes(`\`${V.forms.key.pattern}\``), "the key's pattern");
  for (const s of ["keeps only its fingerprint: the lowercase hex SHA-256 of the key's ASCII bytes",
    "A key never goes in mail, an argv, a log line, a URL or a line of the control door.",
    "\"New key\" gives the caller a new key: the old key stops at once. \"Revoke\" ends the caller.",
    "No agentwatch credential (a password login, an API token `abt1_`, a test login, a link) opens them"]) assert.ok(says(key, s), s);
  const agents = part(C13, "What an agent may do, and what it may never do.");
  for (const s of ["it may read the jobs, pause a kind, hold all triggered jobs, cancel a queued job, and revoke a caller.",
    "An agent may never approve, resume or widen", "never resumes a kind, never releases a hold, and never deletes a result by itself: only its revoke of a caller deletes that caller's unconfirmed result files (the revoke, above).",
    "it applies each widening (a new or widened caller, a new key, a kind on, the feature on, a resume, the release of a hold) and each delete of a result (`jobs_result_delete`) only with `kind: operator`",
    "A lowering takes any kind"]) assert.ok(says(agents, s), s);
});

// ---- the tables against the vectors ----

test("the states, the wait reasons with their order and end, the result states, the kind states and the box gates are the vectors'", () => {
  assert.deepEqual([...table(C13, "| State | Meaning | The keys that are not null |").keys()], V.states);
  const reasons = rows(C13, "| Reason | End | When |");
  // The job window design: the vectors' wait reasons in C13's order now (jobWindowReasons, below).
  assert.deepEqual(reasons.map((c) => spans(c[0])[0]), jobWindowReasons(REASONS).map((r) => r.reason), "the order of the wait reasons");
  assert.deepEqual(reasons.map((c) => c[1]), jobWindowReasons(REASONS).map((r) => r.end), "the end of each reason");
  assert.deepEqual([...table(C13, "| Result state | Meaning |").keys()], V.resultStates);
  assert.deepEqual([...table(C13, "| Kind state | `reason` |").keys()], V.kindStates);
  const gates = /`box\.gates` lists the gates that hold every kind now, in the order of the wait reasons: ([^.]+)\./.exec(flat(C13));
  assert.ok(gates, "the box gates' sentence");
  assert.deepEqual(spans(gates[1]), V.boxGates);
  const order = REASONS.map((r) => r.reason);
  assert.deepEqual([...V.boxGates].sort((a: string, b: string) => order.indexOf(a) - order.indexOf(b)), V.boxGates, "the box gates in the order of the reasons");
  for (const p of V.pauseCodes) assert.ok(C13.includes(`\`${p}\``), p);
  assert.deepEqual(V.pauseCodes, ["paused_on_box"]);
  assert.ok(says(C13, "| `paused` | The stop code that paused the kind, or `paused_on_box` |"));
  assert.ok(says(C13, "| `held` | The first gate of `box.gates`: a gate of the box holds every kind now |"));
  assert.ok(says(C13, "| `open` | `null`: no pause and no gate of the box holds the kind now |"), "browser_held leaves a kind open");
});

test("each error code of C13 has the vectors' status and Retry-After, and the vectors have no other code", () => {
  const t = table(C13, "| Code | Status | Retry-After | Answered by | When |");
  assert.deepEqual([...t.keys()], ERRORS.map((e) => e.code));
  for (const e of ERRORS) {
    const [status, retry] = t.get(e.code)!;
    assert.equal(Number(status), e.status, e.code);
    assert.equal(retry, e.retry ? "yes" : "no", e.code);
  }
  assert.ok(says(C13, "`{\"error\":{\"code\":\"<code>\",\"message\":\"<one sentence>\",\"retry_after_s\":<seconds or null>}}`"));
  assert.ok(says(t.get("unavailable")![3], "Nothing is stored: each answers it only before anything is stored for the request."), "unavailable stores nothing");
  for (const c of ["unauthorized", "forbidden"]) assert.ok(says(t.get(c)![3], "On either box a configuration error: no retry and no fallback; the caller reports it"), c);
});

test("each failure code of C13 has the vectors' pause flag, and each end code the vectors' state", () => {
  const f = table(C13, "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |");
  // The job window on a Mac: the two new codes after browser_error, until the engine's vectors (jobWindowMacFailures).
  assert.deepEqual([...f.keys()], jobDownloadFailures(jobWindowMacFailures(FAILURES)).map((x) => x.code));
  for (const x of FAILURES) assert.equal(f.get(x.code)![0], x.pauses ? "yes" : "no", x.code);
  const e = table(C13, "| End code | State | When |");
  assert.deepEqual([...e.keys()], END_CODES.map((x) => x.code));
  for (const x of END_CODES) assert.deepEqual(spans(e.get(x.code)![0]), [x.state], x.code);
  assert.ok(END_CODES.some((x) => x.code === "cancelled_on_box") && !/cancelled_by_operator/.test(RAW), "one neutral code for each cancel on the box");
  for (const [code, cells] of f) if (!cells[2].startsWith("Final")) assert.ok(says(cells[2], "a new `client_ref`"), code);
  assert.deepEqual(Object.keys(V.messages.failed), FAILURES.map((x) => x.code));
  assert.deepEqual(Object.keys(V.messages.ended), END_CODES.map((x) => x.code));
  // bad_request and invalid_params name the field in their message; each other code has one fixed sentence.
  assert.deepEqual(Object.keys(V.messages.errors).sort(), ERRORS.map((x) => x.code).filter((c) => c !== "bad_request" && c !== "invalid_params").sort());
});

test("each limit of C13's table is the vectors' value, and the box holds no count limit of jobs", () => {
  const t = table(C13, "| Limit | Value | What it limits, and who applies it |");
  const names = Object.keys(L);
  assert.deepEqual([...t.keys()], names, "the table names each limit of the vectors, in their order");
  const values = (x: unknown): number[] => (typeof x === "number" ? [x] : isObj(x) ? Object.values(x).flatMap(values) : []);
  for (const n of names) assert.deepEqual(ints(t.get(n)![0]).sort((a, b) => a - b), values(L[n]).sort((a, b) => a - b), n);
  for (const gone of ["max_open_jobs", "window_s", "pace"]) assert.ok(!(gone in L), gone);
  for (const s of [`at most ${L.body_bytes} bytes`, `A source address that got ${L.refusals_per_source.count} of the gateway's own refusals in the last ${L.refusals_per_source.window_s} s`,
    `at most ${L.key_requests_per_60s} requests of the key in any 60 s`, `\`503 unavailable\` with \`Retry-After: ${L.retry_after_s.unavailable}\``, `\`purge_at\` is \`ended_at\` plus ${L.keep_s} s (30 days)`,
    `a whole number from ${L.expires_in_s.min} to ${L.expires_in_s.max}, by default ${L.expires_in_s.default}`,
    `10 while \`running\`; while \`queued\`, the seconds to \`not_before\` (rounded up), at least ${L.poll_after_s.min} and at most ${L.poll_after_s.max}, and ${L.poll_after_s.unknown} when \`not_before\` is null`,
    `the last \`jobs_gates\` is more than ${L.gates_max_age_s} s old`, `at least every ${L.gates_every_s} s`, `${L.sample_wait_s} s after its start the job ends \`done\``,
    `Wait for the page, at most ${L.page_wait_s} s.`, `Wait for the file, at most ${L.download_wait_s} s`, `The whole job has a limit of ${L.job_s} s from its start`,
    `${L.store_bytes} bytes of result files`, `\`callers\` is a list of at most ${L.callers} objects`, `\`jobs\` holds at most ${L.history_items} jobs`,
    `The handle is ${L.handle_chars.min} to ${L.handle_chars.max} characters`, `plus ${L.clock_margin_s} s for the clocks in each case`,
    "The box holds no count limit of jobs: no limit of the jobs of a kind in a time, no gap between two jobs, and no limit of a caller's open jobs.",
    "A count limit of a kind's use (for example a daily limit) is the caller's own, and the caller applies it (the operator's answer, 2026-12-03). The one limit of the box is one job at a time.",
    "The daily limit of 20 jobs is the caller's, and the caller applies it (the operator's answer, 2026-12-03): the box holds no count limit and runs one job at a time."])
    assert.ok(says(C13, s), s);
  assert.deepEqual(V.kinds.map((k: any) => [k.kind, k.browser]), [["linkedin.profile-pdf", true], ["test.sample-pdf", false]]);
  assert.ok(says(C13, "- No browser and no site: 5 s after its start"), "test.sample-pdf needs no browser");
  for (const k of V.kinds) {
    assert.ok(says(C13, `\`${k.kind}\`${k.kind === "test.sample-pdf" ? " (for staging and for the caller's tests)" : ""}. Its sites: ${k.sites.length ? k.sites.map((x: string) => `\`${x}\``).join(", ") : "none"}. Its result limit: ${k.max_result_bytes} bytes.`), k.kind);
  }
});

test("the forms of C13 are the vectors': each pattern is in the text, each valid value matches, and each invalid one does not", () => {
  for (const name of ["job_id", "key", "caller_id", "client_ref", "kind", "linkedin_url"]) {
    const f = V.forms[name];
    assert.ok(C13.includes(`\`${f.pattern}\``), `the pattern of ${name}`);
    for (const x of f.valid ?? []) assert.match(x, form(name), `${name}: ${x}`);
    // Some invalid links match the pattern: the URL parser or the strict UTF-8 of the handle refuses them (validLink).
    if (name !== "linkedin_url") for (const x of f.invalid ?? []) assert.doesNotMatch(x, form(name), `${name}: ${x}`);
  }
  for (const x of V.forms.linkedin_url.valid) assert.ok(validLink(x), x);
  for (const x of V.forms.linkedin_url.invalid) assert.ok(!validLink(x), x);
  for (const x of ["%2e%2e", "example%2Eperson", "example%2fperson", "example%5cperson", "example%3fperson", "example%23person", "example%00person", "example%0aperson", "example%20person",
    "example%C0%AEperson", "example%FF%FEperson", "example%ED%A0%80person", "example%F4%90%80%80person", "example%80person", "example%C3person", "example-person%C3"])
    assert.ok(V.forms.linkedin_url.invalid.includes(profile(x)), `an invalid vector for ${x}`);
  assert.ok(V.forms.linkedin_url.valid.some((x: string) => /%[89A-Fa-f][0-9A-Fa-f]/.test(x)), "a valid link with a handle that is not ASCII");
  // No escape may stand for an ASCII character (a browser reads %2e%2e as ..), and no single byte 0x80 to 0xFF is UTF-8 by itself.
  const hexes = (b: number) => [b.toString(16).padStart(2, "0"), b.toString(16).padStart(2, "0").toUpperCase()];
  for (let b = 0; b < 256; b++) for (const hex of hexes(b)) {
    assert.equal(validLink(profile(`example%${hex}person`)), false, hex);
    assert.equal(validLink(profile(`example%C3%${hex}person`)), b >= 0x80 && b <= 0xbf, `C3 ${hex}`);
    assert.equal(validLink(profile(`example%E0%${hex}%80person`)), b >= 0xa0 && b <= 0xbf, `E0 ${hex}: no overlong form`);
    assert.equal(validLink(profile(`example%ED%${hex}%80person`)), b >= 0x80 && b <= 0x9f, `ED ${hex}: no surrogate`);
  }
  for (const s of ["decodes the handle (each escape to its byte) as strict UTF-8", "an overlong form (`%C0%AE`), a surrogate (`%ED%A0%80`), a byte that UTF-8 never uses (`%FF%FE`)"])
    assert.ok(says(C13, s), s);
  for (const x of V.forms.time.valid) assert.ok(isTime(x), x);
  for (const x of V.forms.time.invalid) assert.ok(!isTime(x), x);
  // The tail of a job id and of a key: 128 bits in 26 base32 characters, 256 bits in 43 base64url characters.
  for (let i = 0; i < 64; i++) {
    const id = createHash("sha256").update(`id ${i}`).digest().subarray(0, 16);
    assert.match("tj_" + base32(id), form("job_id"));
    assert.match("abj1_" + createHash("sha256").update(`key ${i}`).digest().toString("base64url"), form("key"));
  }
});
test("the test keys are made-up values of the key's form (32 bytes of their own ASCII label), each with its fingerprint", () => {
  assert.ok(V.testKeys.length >= 2);
  for (const t of V.testKeys) {
    assert.match(t.key, form("key"));
    const raw = Buffer.from(t.key.slice(5), "base64url");
    assert.equal(raw.length, 32);
    assert.equal(raw.toString("base64url"), t.key.slice(5), "the canonical base64url of its bytes");
    assert.match(raw.toString("latin1"), /^test, not a key: [ -~]+$/, "its bytes name it a test value");
    assert.equal(t.fingerprint, sha256(t.key));
  }
  assert.ok(says(V.testKeysNote, "none is a real key"));
  for (const c of V.state.callers) assert.ok(V.testKeys.some((t: any) => t.fingerprint === c.fingerprint && t.caller_id === c.caller_id), c.name);
});

test("the sample PDF of test.sample-pdf: its bytes, size and SHA-256, a PDF, under the result limit", () => {
  const b = Buffer.from(V.samplePdf.base64, "base64");
  assert.equal(b.length, V.samplePdf.bytes);
  assert.equal(sha256(b), V.samplePdf.sha256);
  assert.equal(b.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(b.length >= 1 && b.length <= L.result_bytes);
  assert.ok(says(C13, "the fixed small PDF of the vectors' `samplePdf`"));
});

// ---- the job objects ----

const JOB_KEYS = (() => {
  const m = /Each job object has exactly these keys, with `null` for a key that is not in force: `(\{[^`]+\})`/.exec(flat(C13));
  return m ? keysIn(m[1]) : [];
})();
const ALWAYS = ["job_id", "kind", "client_ref", "state", "created_at", "expires_at"];
// C13's states table marks an optional key with "(or null".
const STATE_KEYS = (() => {
  const out = new Map<string, Map<string, boolean>>();
  for (const [state, [, cell]] of table(C13, "| State | Meaning | The keys that are not null |")) {
    const m = new Map<string, boolean>();
    for (const x of cell.matchAll(/`([a-z_]+)`( \(or null)?/g)) if (JOB_KEYS.includes(x[1])) m.set(x[1], !x[2]);
    out.set(state, m);
  }
  return out;
})();
function checkJob(j: any, now: string | null, what: string) {
  assert.deepEqual(Object.keys(j), JOB_KEYS, `${what}: the keys of a job object, in their order`);
  assert.match(j.job_id, form("job_id"), what);
  assert.ok(KINDS.includes(j.kind), what);
  assert.match(j.client_ref, form("client_ref"), what);
  assert.ok(V.states.includes(j.state), what);
  const keys = STATE_KEYS.get(j.state)!;
  for (const k of JOB_KEYS) {
    if (ALWAYS.includes(k)) assert.notEqual(j[k], null, `${what}: ${k}`);
    else if (!keys.has(k)) assert.equal(j[k], null, `${what}: ${k} is null in ${j.state}`);
    else if (keys.get(k)) assert.notEqual(j[k], null, `${what}: ${k} in ${j.state}`);
  }
  for (const k of ["created_at", "not_before", "expires_at", "started_at", "ended_at", "purge_at"]) if (j[k] !== null) assert.ok(isTime(j[k]), `${what}: ${k}`);
  if (j.started_at) assert.ok(ms(j.created_at) <= ms(j.started_at), what);
  if (j.ended_at) assert.ok(ms(j.started_at ?? j.created_at) <= ms(j.ended_at), what);
  if (j.ended_at) assert.equal(j.purge_at, iso(ms(j.ended_at) + L.keep_s * 1000), `${what}: purge_at`);
  const life = (ms(j.expires_at) - ms(j.created_at)) / 1000;
  assert.ok(life >= L.expires_in_s.min && life <= L.expires_in_s.max, `${what}: expires_at`);
  if (j.state === "expired") assert.equal(j.ended_at, j.expires_at, what);
  if (j.state === "running") assert.equal(j.poll_after_s, L.poll_after_s.running, what);
  if (j.state === "queued") {
    if (j.wait_reason !== null) assert.ok(REASONS.some((r) => r.reason === j.wait_reason), what);
    if (now) assert.equal(j.poll_after_s, pollAfter(j.not_before, now), `${what}: poll_after_s`);
  }
  if (j.state === "failed") { assert.ok(FAILURES.some((f) => f.code === j.code), what); assert.equal(j.message, V.messages.failed[j.code], what); }
  if (j.state === "cancelled" || j.state === "expired") {
    assert.ok(END_CODES.some((e) => e.code === j.code && e.state === j.state), what);
    assert.equal(j.message, V.messages.ended[j.code], what);
  }
  if (j.state === "done") {
    assert.deepEqual(Object.keys(j.result), ["state", "content_type", "filename", "bytes", "sha256"], what);
    assert.ok(V.resultStates.includes(j.result.state), what);
    assert.equal(j.result.content_type, "application/pdf");
    assert.equal(j.result.filename, "Profile.pdf");
    assert.ok(Number.isSafeInteger(j.result.bytes) && j.result.bytes >= 1 && j.result.bytes <= L.result_bytes, what);
    assert.match(j.result.sha256, FINGERPRINT, what);
  }
}
const httpVectors = (): { id: string; request: any; answer: any; now: string }[] => [
  ...V.steps.filter((s: any) => s.request).map((s: any) => ({ ...s, now: V.state.now })),
  ...V.alone.map((s: any) => ({ ...s, now: s.given.now ?? V.state.now })),
  ...V.gateway.vectors.map((s: any) => ({ ...s, now: V.state.now })),
];

test("each job object of the vectors has exactly the job object's keys, the keys of its state, and the rules of its times, codes and messages", () => {
  assert.deepEqual(JOB_KEYS, ["job_id", "kind", "client_ref", "state", "wait_reason", "code", "message", "created_at", "not_before", "expires_at", "started_at", "ended_at", "purge_at", "result", "poll_after_s"]);
  assert.deepEqual([...STATE_KEYS.keys()], V.states);
  let n = 0;
  for (const j of V.state.jobs) { checkJob(j.job, V.state.now, `state ${j.job.job_id}`); n++; }
  for (const v of httpVectors()) if (isObj(v.answer.body) && "job_id" in v.answer.body) { checkJob(v.answer.body, v.now, v.id); n++; }
  assert.ok(n >= 30, "the vectors hold many job objects");
  for (const s of V.states) assert.ok(V.state.jobs.some((j: any) => j.job.state === s), `the state holds a job in the state ${s}`);
  // A purged record goes with its file, so no job object of a caller shows `purged`.
  for (const r of V.resultStates) if (r !== "purged") assert.ok(V.state.jobs.some((j: any) => j.job.result?.state === r), r);
});

test("the vectors' state: each caller's fingerprint is a test key's, each job has a caller, each id is unique, and the new ids are unused", () => {
  const ids = V.state.jobs.map((j: any) => j.job.job_id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of V.state.newJobIds) { assert.match(id, form("job_id")); assert.ok(!ids.includes(id), id); }
  const callers = new Set(V.state.callers.map((c: any) => c.caller_id));
  for (const j of V.state.jobs) assert.ok(callers.has(j.caller_id), j.job.job_id);
  for (const c of V.state.callers) {
    assert.match(c.caller_id, form("caller_id"));
    assert.match(c.fingerprint, FINGERPRINT);
    assert.deepEqual(keysOf(c), ["caller_id", "fingerprint", "job_kinds", "name"]);
    for (const k of c.job_kinds) assert.ok(KINDS.includes(k), k);
  }
  assert.ok(isTime(V.state.now));
});

// ---- the HTTP answers ----

const allowOf = (path: string) => {
  const p = path.split("?")[0];
  return p === "/jobs/v1/jobs" ? "POST" : p === "/jobs/v1/kinds" ? "GET" : /^\/jobs\/v1\/jobs\/[^/]+(\/result)?$/.test(p) ? "GET, DELETE" : null;
};
const callerOf = (as: string | undefined) => V.state.callers.find((c: any) => c.name === as);

test("each HTTP answer fits C13: the error body with its status and Retry-After, the 401's header, the 405's Allow, the 202's Location, the headers of JSON and of the file, and the 404 with no body", () => {
  const seen = new Set<string>();
  for (const v of httpVectors()) {
    const { request: q, answer: a, id } = v;
    assert.ok(["GET", "POST", "DELETE", "PUT", "PATCH"].includes(q.method), id);
    assert.ok(q.path.startsWith("/jobs/v1/"), id);
    assert.equal(q.headers.host, V.example.host, id);
    assert.equal(q.headers["user-agent"], V.example.user_agent, id);
    for (const h of Object.keys(q.headers)) assert.equal(h, h.toLowerCase(), `${id}: header names in lower case`);
    if (a.forward) { assert.deepEqual(keysOf(a), ["forward"], id); continue; }
    seen.add(String(a.status));
    for (const h of Object.keys(a.headers)) assert.equal(h, h.toLowerCase(), `${id}: header names in lower case`);
    if ([404, 502, 504].includes(a.status) && a.body === null) { assert.deepEqual(a.headers, { "content-length": "0" }, id); continue; }
    if (a.status === 204) { assert.deepEqual(a.headers, { "cache-control": "no-store" }, id); assert.equal(a.body, null, id); continue; }
    if (a.bodyBase64 !== undefined) {
      const b = Buffer.from(a.bodyBase64, "base64");
      assert.deepEqual(a.headers, { "content-type": "application/pdf", "content-length": String(b.length), "content-disposition": 'attachment; filename="Profile.pdf"', "x-content-sha256": sha256(b), "cache-control": "no-store" }, id);
      assert.equal(a.status, 200, id);
      continue;
    }
    assert.equal(a.headers["content-type"], "application/json", id);
    assert.equal(a.headers["cache-control"], "no-store", id);
    if (isObj(a.body) && "error" in a.body) {
      const e = a.body.error;
      assert.deepEqual(Object.keys(a.body), ["error"], id);
      assert.deepEqual(Object.keys(e), ["code", "message", "retry_after_s"], id);
      const row = ERROR.get(e.code);
      assert.ok(row, `${id}: a known code`);
      assert.equal(a.status, row.status, `${id}: the status of ${e.code}`);
      if (row.retry) {
        assert.ok(Number.isSafeInteger(e.retry_after_s) && e.retry_after_s >= 1, id);
        assert.equal(a.headers["retry-after"], String(e.retry_after_s), id);
      } else {
        assert.equal(e.retry_after_s, null, id);
        assert.equal(a.headers["retry-after"], undefined, id);
      }
      assert.match(e.message, /^[A-Z][^\n]{0,198}\.$/, `${id}: one sentence`);
      if (e.code === "bad_request") assert.match(e.message, /^The request is not valid: .+\.$/, id);
      else if (e.code === "invalid_params") assert.match(e.message, /^The field params\.[a-z_]+ is not valid for this kind\.$/, id);
      else assert.equal(e.message, V.messages.errors[e.code], id);
      if (e.code === "unauthorized") assert.equal(a.headers["www-authenticate"], 'Bearer realm="agent-browser-jobs"', id);
      else assert.equal(a.headers["www-authenticate"], undefined, id);
      if (e.code === "method_not_allowed") assert.equal(a.headers.allow, allowOf(q.path), id);
      else assert.equal(a.headers.allow, undefined, id);
      const extra = Object.keys(a.headers).filter((h) => !["content-type", "cache-control", "retry-after", "www-authenticate", "allow"].includes(h));
      assert.deepEqual(extra, [], id);
      continue;
    }
    assert.ok([200, 202].includes(a.status), id);
    if (a.status === 202) {
      assert.equal(a.headers.location, `/jobs/v1/jobs/${a.body.job_id}`, id);
      assert.equal(a.body.state, "queued", id);
      assert.equal(a.body.created_at, v.now, id);
    } else assert.equal(a.headers.location, undefined, id);
  }
  for (const s of ["200", "202", "204", "400", "401", "403", "404", "405", "409", "410", "413", "422", "429", "503", "507"]) assert.ok(seen.has(s), `a vector of the status ${s}`);
  for (const e of ERRORS) assert.ok(httpVectors().some((v) => v.answer.body?.error?.code === e.code), `a vector of ${e.code}`);
});

// C13, submit a job, and the kinds of v1.
function submitShape(q: any): string | null {
  if (q.bodyText !== undefined) return "bad_request";
  const ct = String(q.headers["content-type"] ?? "");
  if (!/^application\/json(; ?charset=utf-8)?$/i.test(ct)) return "bad_request";
  if (q.path.includes("?")) return "bad_request";
  const b = q.body;
  if (!isObj(b)) return "bad_request";
  if (Object.keys(b).some((k) => !["kind", "params", "client_ref", "expires_in_s"].includes(k))) return "bad_request";
  if (typeof b.kind !== "string" || !form("kind").test(b.kind) || !isObj(b.params) || typeof b.client_ref !== "string" || !form("client_ref").test(b.client_ref)) return "bad_request";
  if ("expires_in_s" in b && !(Number.isSafeInteger(b.expires_in_s) && b.expires_in_s >= L.expires_in_s.min && b.expires_in_s <= L.expires_in_s.max)) return "bad_request";
  return null;
}
function paramsField(kind: string, p: Record<string, unknown>): string | null {
  const fields = kind === "test.sample-pdf" ? ["url", "fail_with"] : ["url"];
  const other = Object.keys(p).find((k) => !fields.includes(k));
  if (other) return `params.${other}`;
  if (!validLink(p.url)) return "params.url";
  if ("fail_with" in p && !FAILURES.some((f) => f.code === p.fail_with)) return "params.fail_with";
  return null;
}

test("each submit of the steps follows C13's order: the shape (400), the kind of the key (403), the repeat (200 or 409), the params (422), then the kind's state and the limits", () => {
  let n = 0;
  for (const v of [...V.steps.filter((s: any) => s.request), ...V.alone]) {
    const q = v.request;
    if (q.method !== "POST" || q.path.split("?")[0] !== "/jobs/v1/jobs" || v.answer.status === 401 || q.bodyBytes !== undefined) continue;
    n++;
    const code = v.answer.body?.error?.code ?? null;
    const shape = submitShape(q);
    if (shape) { assert.equal(code, "bad_request", v.id); continue; }
    assert.notEqual(code, "bad_request", v.id);
    const caller = callerOf(v.as);
    if (!caller.job_kinds.includes(q.body.kind)) { assert.equal(code, "forbidden", v.id); continue; }
    assert.notEqual(code, "forbidden", v.id);
    if (code === "client_ref_conflict" || v.answer.status === 200) continue;
    const field = paramsField(q.body.kind, q.body.params);
    if (field) { assert.equal(code, "invalid_params", v.id); assert.ok(v.answer.body.error.message.includes(field), `${v.id}: names ${field}`); continue; }
    assert.notEqual(code, "invalid_params", v.id);
    assert.ok(code === null || ["kind_off", "kind_paused", "store_full"].includes(code), v.id);
  }
  assert.ok(n >= 25, "the steps hold many submits");
  for (const v of V.steps.filter((s: any) => s.request?.method === "POST")) {
    if (v.answer.status === 200) assert.equal(v.answer.body.client_ref, v.request.body.client_ref, v.id);
  }
});

// A caller's source addresses are IPs or CIDRs (C13, the gateway's admission, check 7).
function onList(list: string[], addr: string) {
  const b = new BlockList();
  const family = (a: string) => (isIP(a) === 6 ? "ipv6" : "ipv4");
  for (const e of list) {
    const [a, len] = e.split("/");
    if (len) b.addSubnet(a, Number(len), family(a)); else b.addAddress(a, family(a));
  }
  return b.check(addr, family(addr));
}

test("the gateway's admission vectors follow C13's order of its checks", () => {
  const callers = V.gateway.callers;
  for (const v of V.gateway.vectors) {
    const q = v.request, g = v.given;
    const auth = q.headers.authorization as string | string[] | undefined;
    const key = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7) : null;
    const caller = key && form("key").test(key) ? callers.find((c: any) => c.fingerprint === sha256(key)) : undefined;
    const size = q.bodyBytes ?? 0;
    const expect =
      v.via !== "tunnel" || g.feature !== "on" ? 404
        : /%2e|%2f/i.test(q.path) || q.path.split("/").some((p: string) => p === "." || p === "..") ? 404
          : g.refusals_600s >= L.refusals_per_source.count ? `rate_limited ${L.refusals_per_source.window_s - g.oldest_refusal_age_s}`
            : q.headers.cookie !== undefined || q.headers.origin !== undefined ? "forbidden"
              : !key || !form("key").test(key) ? "unauthorized"
                : !g.callers ? `unavailable ${L.retry_after_s.unavailable}`
                : !caller ? "unauthorized"
                : caller.sources.length > 0 && !onList(caller.sources, v.source) ? "forbidden"
                  : g.key_requests_60s >= L.key_requests_per_60s ? `rate_limited ${60 - g.oldest_key_request_age_s}`
                    : size > L.body_bytes ? "too_large"
                      : g.service === "down" ? `unavailable ${L.retry_after_s.unavailable}`
                        : g.service === "reset" ? 502 : g.service === "silent" ? 504 : "forward";
    const got = v.answer.forward ? "forward" : v.answer.body === null ? v.answer.status : [v.answer.body.error.code, v.answer.body.error.retry_after_s].filter((x) => x !== null).join(" ");
    assert.equal(got, expect, `${v.id}: ${v.note}`);
  }
  for (const [given, status] of [[{ callers: false }, 503], [{ service: "reset" }, 502], [{ service: "silent" }, 504]] as const)
    assert.ok(V.gateway.vectors.some((v: any) => Object.entries(given).every(([k, x]) => v.given[k] === x) && v.answer.status === status), `a vector of ${JSON.stringify(given)}`);
  for (const s of ["Before the gateway has them since its start, the request gets `503 unavailable` with `Retry-After: 30` here, never `401`",
    "While the daemon reconnects, the gateway keeps its last callers; the service checks the key again, so a revoke still holds at the service.",
    "The gateway answers `503 unavailable` only before it hands the request to the service",
    "After the first byte goes to the socket, a reset or an incomplete answer head gives `502` with no body, and no answer head within 30 s gives `504` with no body",
    "The access log writes the path of `/jobs/v1/` without its query string"]) assert.ok(says(C13, s), s);
  const order = part(C13, "The gateway's admission");
  for (const s of ["1. The tunnel and the switch.", "2. The path.", "3. The source address's refusals.", "4. No `Cookie` header and no `Origin` header", "5. Exactly one `Authorization` header",
    "6. The key's fingerprint is a caller's", "7. The source address is on the caller's list", "8. The key's rate", "9. The body", "10. The forward."]) assert.ok(says(order, s), s);
});

// ---- the queue and the two boxes ----

// C13, the queue and the gates: the rule of each queued job.
function queueRule(now: string, g: any) {
  const t = ms(now);
  const order = [...g.queue].sort((a: any, b: any) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.job_id < b.job_id ? -1 : 1));
  const gatesUnknown = !g.connected || t - ms(g.gates_at) > L.gates_max_age_s * 1000;
  const quiet = g.quiet_until !== null && ms(g.quiet_until) > t;
  const out = new Map<string, any>();
  let earlier = false;
  for (const j of order) {
    if (ms(j.expires_at) <= t) { out.set(j.job_id, { job_id: j.job_id, state: "expired", wait_reason: null, not_before: null, poll_after_s: null }); continue; }
    const kind = V.kinds.find((k: any) => k.kind === j.kind), paused = g.paused.includes(j.kind), browserHeld = g.browser_held && kind.browser;
    // The job window's waits hold each job of a kind that needs the agent browser and has sites (C13, the wait reasons).
    const window = kind.browser && kind.sites.length > 0, update = window && g.extension_update, incognito = window && g.incognito_access;
    const turn = !paused && !browserHeld && !update && !incognito && !earlier && g.running === null;
    const holds: Record<string, boolean> = {
      kind_paused: paused, operator_hold: g.hold, browser_off: g.browser_off, gates_unknown: gatesUnknown, battery: g.battery, quiet_window: quiet, browser_held: browserHeld && !quiet,
      browser_starting: turn && g.browser_starting, extension_update: update, incognito_access: incognito,
      one_at_a_time: g.running !== null || earlier, private_window: turn && !g.browser_starting && g.private_window,
    };
    if (!paused && !browserHeld && !update && !incognito) earlier = true;
    const held = REASONS.filter((r) => holds[r.reason]);
    const not_before = held.some((r) => r.end === "unknown") ? null : quiet ? g.quiet_until : now;
    out.set(j.job_id, { job_id: j.job_id, state: "queued", wait_reason: held[0]?.reason ?? null, not_before, poll_after_s: pollAfter(not_before, now) });
  }
  return g.queue.map((j: any) => out.get(j.job_id));
}

test("the queue cases follow C13's rule of each queued job: one at a time over the kinds, the queue's order, the gates, the order of the reasons, the expiry and the poll advice", () => {
  assert.deepEqual(REASONS.map((r) => r.reason), ["kind_paused", "operator_hold", "browser_off", "gates_unknown", "battery", "quiet_window", "browser_held", "browser_starting", "extension_update", "incognito_access", "one_at_a_time", "private_window"]);
  assert.deepEqual(REASONS.filter((r) => r.end === "known").map((r) => r.reason), ["quiet_window"]);
  for (const c of V.queue.cases) {
    assert.ok(isTime(c.now), c.id);
    for (const j of c.given.queue) { assert.match(j.job_id, form("job_id"), c.id); assert.ok(KINDS.includes(j.kind) && isTime(j.created_at) && isTime(j.expires_at) && ms(j.created_at) <= ms(c.now), c.id); }
    assert.deepEqual(keysOf(c.given), ["battery", "browser_held", "browser_off", "browser_starting", "connected", "extension_update", "gates_at", "hold", "incognito_access", "paused", "private_window", "queue", "quiet_until", "running"], c.id);
    assert.deepEqual(queueRule(c.now, c.given), c.expect, `${c.id}: ${c.note}`);
  }
  const kindsOf = (c: any) => new Set(c.given.queue.map((j: any) => j.kind).concat(c.given.running ? [c.given.running.kind] : []));
  assert.ok(V.queue.cases.some((c: any) => kindsOf(c).size === 2 && c.expect.some((e: any) => e.wait_reason === "one_at_a_time")), "one at a time over two kinds");
  for (const r of REASONS) assert.ok(V.queue.cases.some((c: any) => c.expect.some((e: any) => e.wait_reason === r.reason)), `a queue case of ${r.reason}`);
  assert.ok(V.queue.cases.some((c: any) => c.expect.some((e: any) => e.state === "expired")), "the expiry");
  assert.ok(V.queue.cases.some((c: any) => c.given.browser_held && c.expect.some((e: any) => e.wait_reason === "browser_held") && c.expect.some((e: any) => e.wait_reason === null)),
    "browser_held holds no job of a kind with no browser");
  assert.ok(V.queue.cases.some((c: any) => c.given.browser_held && c.given.quiet_until !== null
    && c.expect.some((e: any) => c.given.queue.find((j: any) => j.job_id === e.job_id).kind === "linkedin.profile-pdf" && e.wait_reason === "quiet_window" && e.not_before === c.given.quiet_until)),
    "a quiet window's known end wins over browser_held");
  assert.ok(V.queue.cases.some((c: any) => c.expect.some((e: any) => e.wait_reason === "quiet_window" && e.not_before === c.given.quiet_until)), "the quiet window with its end");
  const rule = part(C13, "The queue and the gates");
  for (const s of ["1. `wait_reason` is the first reason of the order (the wait reasons, above) that holds the job now, or null.",
    "2. `not_before` is null while a reason of unknown end holds. Else it is `quiet_until` while the quiet window holds, and now when nothing holds. It is the earliest start: a job can start later.",
    "3. `poll_after_s` is the seconds from now to `not_before`, rounded up, at least 15 and at most 300, and 60 when `not_before` is null.",
    "One at a time: one running job on the box, for all kinds together. The queue starts its jobs in the order of `created_at` (then of `job_id`). A job whose kind is paused does not hold a job of another kind.",
    "The gates are facts of the box that the daemon gives: on a box where the operator's quiet rules do not apply and that has no battery, only the hold, the browser's switch, C12's start hold and the gates' age can hold a job.",
    "When the operator or an agent stops the agent browser (its Stop), the daemon sends `jobs_hold` `true` itself, as a lowering with the provenance of that actor. Only a `jobs_hold` with `false` and `kind: operator` releases the hold.",
    "The service does not store it: it ends with a `config` that has `enabled` `true`.",
    "a job of a kind that needs the agent browser waits `browser_held`. Such a job holds no job of another kind: a job of `test.sample-pdf` runs. In a quiet window the job gives the first reason of the order that holds it, with a null `not_before` when any reason of unknown end holds it (for example `battery` or `one_at_a_time`), else `quiet_until`. The held job still holds no job of another kind, so a later job of `test.sample-pdf` can give `quiet_until` too. At `quiet_until` the first job that nothing holds then starts. The service does not store the start hold either: it ends with a `config` that has `control` `true`."])
    assert.ok(says(rule, s), s);
  const reasons = table(C13, "| Reason | End | When |");
  assert.ok(says(reasons.get("browser_held")![1], "It does not count while a gate with a known end holds (`quiet_window`): the job gives the first reason of the order that holds it (the rule of each queued job, below)."), "browser_held: the first reason of the order");
  assert.equal(reasons.get("browser_starting")![1], "The agent browser starts for the job: one attempt for each job, and a new one when a failed attempt keeps the job queued (the kinds of v1, below)");
});

// C13, the two boxes: the class of a box's answer to a submit, after the earlier answers for the same client_ref.
function boxClass(a: any, earlier: string[]) {
  const sure = (!a.sent && a.status === null) || (a.body === "cloudflare" && a.status === 530) || (a.body === "error" && a.code === "unavailable");
  if (sure) return earlier.every((c) => c === "fallback") ? "fallback" : "repeat";
  if (a.status === 401 || a.status === 403) return "report";
  if (a.body === "job" || a.body === "error" || (a.body === "empty" && a.status === 404)) return "final";
  return "repeat";
}
// C13, the two boxes: one job at a time over both boxes.
function otherBoxFrom(list: any[]) {
  const until = list.map((j) => {
    if (j.state === "queued") return ms(j.expires_at) + L.job_s * 1000;
    if (j.state === "running") return ms(j.started_at) + L.job_s * 1000;
    if (j.state === null) return ms(j.submitted_at) + (j.expires_in_s + L.job_s) * 1000;
    assert.ok(["done", "failed", "cancelled", "expired"].includes(j.state), j.state);
    return null;
  }).filter((x): x is number => x !== null);
  return until.length ? iso(Math.max(...until) + L.clock_margin_s * 1000) : null;
}

test("the two boxes: the class of each answer to a submit, a client_ref that stays with its box, the wait after a repeat, and one job at a time over both boxes", () => {
  const t = rows(C13, "| Answer of a box to a submit | Class | What the caller does |");
  assert.deepEqual(t.map((c) => spans(c[1])[0]), ["fallback", "repeat", "report", "final"]);
  for (const x of ["`530`", "`503 unavailable`", "DNS, a refused TCP connect, a TLS handshake failure"]) assert.ok(t[0][0].includes(x), x);
  for (const x of ["`502` or `504` of the box's gateway or of Cloudflare", "Cloudflare's `524`", "a read timeout or a reset after the request was sent", "each other answer that is not this file's JSON and that this table does not list"])
    assert.ok(t[1][0].includes(x), x);
  for (const x of ["`401`", "`403`"]) assert.ok(t[2][0].includes(x), x);
  for (const x of ["`503 kind_paused`", "`503 kind_off`", "`507 store_full`", "`429 rate_limited`", "a `404` with no body"]) assert.ok(t[3][0].includes(x), x);
  assert.ok(t[3][2].includes("After `429 rate_limited` it sends the same `client_ref` again to the same box after `Retry-After`"));
  const cases = (pred: (a: any) => boolean, cls: string) => assert.ok(V.boxes.answers.some((v: any) => pred(v.answer) && v.class === cls), cls);
  cases((a) => a.body === "empty" && a.status === 502, "repeat");
  cases((a) => a.body === "empty" && a.status === 504, "repeat");
  cases((a) => a.body === "cloudflare" && ![502, 504, 524, 530, 401, 403].includes(a.status), "repeat");
  cases((a) => a.code === "rate_limited" && a.retry_after_s > 0, "final");
  for (const v of V.boxes.answers) {
    assert.ok(v.answer.body !== "error" || ERROR.get(v.answer.code)?.status === v.answer.status, `${v.id}: a code of this file with its status`);
    assert.equal(boxClass(v.answer, []), v.class, `${v.id}: ${v.note}`);
  }
  for (const c of ["fallback", "repeat", "report", "final"]) assert.ok(V.boxes.answers.some((v: any) => v.class === c), c);
  for (const s of V.boxes.sequences) {
    const seen: string[] = [];
    for (const a of s.answers) { assert.equal(boxClass(a.answer, seen), a.class, `${s.id}: ${s.note}`); seen.push(a.class); }
  }
  assert.ok(V.boxes.sequences.some((s: any) => s.answers[0].class === "repeat" && s.answers.slice(1).some((a: any) => boxClass(a.answer, []) === "fallback" && a.class === "repeat")),
    "after a repeat, a refused connect, a 530 or a 503 unavailable is not sure for that client_ref");
  assert.ok(V.boxes.sequences.some((s: any) => s.answers[0].answer.code === "rate_limited" && s.answers[1]?.answer.body === "job"), "after 429, the same client_ref again on the same box");
  for (const w of V.boxes.workJobs) {
    const of = new Map<string, string[]>();
    let final = false;
    for (const j of w.jobs) {
      const prev = of.get(j.client_ref);
      if (j.box === "primary") {
        assert.equal(boxClass(j.answer, prev ?? []), j.class, `${w.id}: ${w.note}`);
        of.set(j.client_ref, [...(prev ?? []), j.class]);
        if (j.class === "final") final = true;
      } else {
        assert.equal(j.box, "fallback", w.id);
        assert.ok(prev && prev.length > 0 && prev.every((c) => c === "fallback") && !final, `${w.id}: the fallback box only after a fallback answer of the primary box, and never after a final one`);
        assert.equal(boxClass(j.answer, []), j.class, w.id);
      }
    }
  }
  assert.ok(V.boxes.workJobs.some((w: any) => w.jobs.filter((j: any) => j.box === "primary" && j.class === "final").length >= 2 && w.jobs.every((j: any) => j.box === "primary")), "after a final answer the work goes to the primary box again");
  const g = V.boxes.giveUp;
  assert.equal(g.new_job_from, iso(ms(g.submitted_at) + (g.expires_in_s + L.job_s + L.clock_margin_s) * 1000));
  for (const o of V.boxes.otherBox) assert.equal(otherBoxFrom(o.jobs), o.from, `${o.id}: ${o.note}`);
  for (const st of ["queued", "running", "done", null]) assert.ok(V.boxes.otherBox.some((o: any) => o.jobs.some((j: any) => j.state === st)), `a last known state ${st}`);
  const boxes = part(C13, "The two boxes");
  for (const s of ["Each box is a whole box of this file: its own host, its own key (A3 on that box mints it), its own approvals, queue, store and purge.",
    "A job id is valid only on the box that took it", "The caller sends each new job to the primary box.",
    "A `client_ref` that got a `repeat` or a `final` answer stays with that box. For it, a later answer of the `fallback` class is a `repeat`: the box can have taken the job before it went down.",
    "it never sends that `client_ref` to the other box.", "as a new job with a new `client_ref`, to either box, only after that job's latest end: the first submit's time plus its `expires_in_s`, plus `job_s`, plus 60 s.",
    "a `queued` job can run until its `expires_at` plus `job_s`, a `running` job until its `started_at` plus `job_s`, plus 60 s for the clocks in each case; an ended job holds nothing",
    "a job there opens no window in front and takes no focus", "The fallback box gets work only after a `fallback` answer of the primary box for that work.",
    "a new job of the same work goes to the primary box again, never to the fallback box; while the primary box's kind is paused or off, the caller waits for the operator.",
    "A pause of `linkedin.profile-pdf` is a state of the site's account, which both boxes share."]) assert.ok(says(boxes, s), s);
});

// ---- the additions to C12 ----

const ADD = C13.slice(Math.max(0, C13.indexOf("**The additions to C12")));
const OPS = table(ADD, "| Op | Fields | What the service does, and its answer's `data` |");
const PROV_KINDS = ["operator", "token", "daemon"];
const PROV = (() => {
  const m = new Map<string, Record<string, string>>();
  for (const c of rows(ADD, "| Op | `operator` | `token` | `daemon` |")) m.set(spans(c[0])[0], { operator: c[1], token: c[2], daemon: c[3] });
  return m;
})();
const SPLIT = "a lowering; a widening gets `not the operator` (its lowering part applies)";
function cellAnswer(cell: string, change: string | null): string | null {
  if (cell === "yes") return null;
  if (cell === SPLIT) return change === "widening" ? "not the operator" : null;
  const m = /^`([^`]+)`$/.exec(cell);
  assert.ok(m, `a cell of the provenance table: ${cell}`);
  return m[1];
}
type Stored = { callers: any[]; enabled: boolean; kinds: any[]; hold: boolean };
const startStored = (given: any = {}): Stored => ({
  callers: V.state.callers.map(({ name, ...c }: any) => c), enabled: V.state.enabled, hold: V.state.hold,
  kinds: V.state.kinds.map((k: any) => ({ job_kind: k.job_kind, on: k.on })), ...given,
});
// C13, the provenance of the additions: a widening against the stored approvals.
function changeOf(r: any, st: Stored): string | null {
  switch (r.op) {
    case "jobs_callers":
      return r.callers.some((c: any) => {
        const old = st.callers.find((o) => o.caller_id === c.caller_id);
        return !old || old.fingerprint !== c.fingerprint || c.job_kinds.some((k: string) => !old.job_kinds.includes(k));
      }) ? "widening" : "lowering";
    case "jobs_kinds":
      return (r.enabled && !st.enabled) || r.kinds.some((k: any) => k.on && !st.kinds.find((o) => o.job_kind === k.job_kind)?.on) ? "widening" : "lowering";
    case "jobs_hold": return r.hold === false && st.hold ? "widening" : "lowering";
    default: return null;
  }
}
// C13, the provenance of the additions: the stored approvals after a line; a refused widening applies its lowering part.
function applyLine(r: any, st: Stored, accepted: boolean): Stored {
  const next = { ...st };
  if (r.op === "jobs_callers") next.callers = accepted ? r.callers : r.callers.flatMap((c: any) => {
    const old = st.callers.find((o) => o.caller_id === c.caller_id);
    // A refused New key still stops the old fingerprint: the caller has no valid key until the operator's act.
    return old ? [{ caller_id: c.caller_id, fingerprint: old.fingerprint === c.fingerprint ? old.fingerprint : null, job_kinds: c.job_kinds.filter((k: string) => old.job_kinds.includes(k)) }] : [];
  });
  if (r.op === "jobs_kinds") {
    next.enabled = accepted ? r.enabled : r.enabled && st.enabled;
    next.kinds = accepted ? r.kinds : r.kinds.map((k: any) => ({ job_kind: k.job_kind, on: k.on && !!st.kinds.find((o) => o.job_kind === k.job_kind)?.on }));
  }
  if (r.op === "jobs_hold" && accepted) next.hold = r.hold;
  return next;
}
const opPart = (op: string, st: Stored) =>
  op === "jobs_callers" ? { callers: st.callers } : op === "jobs_kinds" ? { enabled: st.enabled, kinds: st.kinds } : op === "jobs_hold" ? { hold: st.hold } : undefined;
const kindOk = (k: unknown) => typeof k === "string" && KINDS.includes(k);
// C13, the field rules of the additions (the shape step).
function shapeOk(r: any): boolean {
  switch (r.op) {
    case "jobs_callers": {
      const cs = r.callers;
      if (!Array.isArray(cs) || cs.length > L.callers) return false;
      const ok = cs.every((c: any) => isObj(c) && keysOf(c).join() === "caller_id,fingerprint,job_kinds" && form("caller_id").test(c.caller_id) && typeof c.fingerprint === "string" && FINGERPRINT.test(c.fingerprint)
        && Array.isArray(c.job_kinds) && c.job_kinds.every(kindOk) && new Set(c.job_kinds).size === c.job_kinds.length);
      return ok && new Set(cs.map((c: any) => c.caller_id)).size === cs.length && new Set(cs.map((c: any) => c.fingerprint)).size === cs.length;
    }
    case "jobs_kinds": {
      if (typeof r.enabled !== "boolean" || !Array.isArray(r.kinds)) return false;
      const ok = r.kinds.every((k: any) => isObj(k) && keysOf(k).join() === "job_kind,on" && kindOk(k.job_kind) && typeof k.on === "boolean");
      return ok && new Set(r.kinds.map((k: any) => k.job_kind)).size === r.kinds.length;
    }
    case "jobs_gates": return isObj(r.gates) && keysOf(r.gates).join() === "battery,quiet_until" && (r.gates.quiet_until === null || isTime(r.gates.quiet_until)) && typeof r.gates.battery === "boolean";
    case "jobs_hold": return typeof r.hold === "boolean";
    case "jobs_pause": case "jobs_resume": return kindOk(r.job_kind);
    case "jobs_cancel": case "jobs_result_delete": return typeof r.job === "string" && form("job_id").test(r.job);
    case "jobs_get": return true;
    default: return false;
  }
}
const allLines = () => [
  ...V.steps.filter((s: any) => s.control).map((s: any) => ({ note: s.note, req: s.control, res: s.res })),
  ...V.control.badRequests, ...V.control.provenance, ...V.control.replay,
  ...V.control.configStop.lines.filter((l: any) => l.req),
];
const byOk = (b: any) => PROV_KINDS.includes(b.kind) && ["web", "send", "cli", "config", "daemon"].includes(b.via) && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(b.user);
const OP_ERRORS = ["no such job", "the job runs", "the job has no result"];

test("the additions to C12: the requests' table and the provenance table name exactly the ops of the vectors, with their fields and their kinds", () => {
  const ops = [...OPS.keys()];
  assert.deepEqual(ops, ["jobs_callers", "jobs_kinds", "jobs_gates", "jobs_hold", "jobs_pause", "jobs_resume", "jobs_cancel", "jobs_result_delete", "jobs_get"]);
  assert.deepEqual([...PROV.keys()], ops);
  assert.deepEqual([...new Set(allLines().map((l: any) => l.req.op))].sort(), [...ops].sort(), "each op has a vector");
  const fields: Record<string, string[]> = { jobs_callers: ["callers"], jobs_kinds: ["enabled", "kinds"], jobs_gates: ["gates"], jobs_hold: ["hold"], jobs_pause: ["job_kind"], jobs_resume: ["job_kind"], jobs_cancel: ["job"], jobs_result_delete: ["job"], jobs_get: [] };
  for (const op of ops) {
    const cell = OPS.get(op)![0];
    assert.deepEqual(cell === "none" ? [] : spans(cell).filter((s) => !s.startsWith("[") && !s.startsWith("{")), fields[op], op);
    for (const l of allLines().filter((x: any) => x.req.op === op)) assert.deepEqual(keysOf(l.req), ["by", "id", "op", "t", ...fields[op]].sort(), `${l.req.id}: the fields of ${op}`);
  }
  assert.deepEqual(keysIn(spans(OPS.get("jobs_callers")![0])[1]), ["caller_id", "fingerprint", "job_kinds"]);
  assert.deepEqual(keysIn(spans(OPS.get("jobs_kinds")![0])[2]), ["job_kind", "on"]);
  assert.deepEqual(keysIn(spans(OPS.get("jobs_gates")![0])[1]), ["quiet_until", "battery"]);
  const rowOf = (op: string) => rows(ADD, "| Op | Fields | What the service does, and its answer's `data` |").find((c) => spans(c[0])[0] === op)![0];
  for (const op of ops) {
    const note = /\(([^)]*)\)$/.exec(rowOf(op))?.[1] ?? null;
    const yes = PROV_KINDS.filter((k) => PROV.get(op)![k] === "yes");
    if (note === "operator") assert.deepEqual(yes, ["operator"], op);
    else if (note === "any kind: a lowering") assert.deepEqual(yes, PROV_KINDS, op);
    else assert.equal(note, null, op);
  }
  for (const op of ["jobs_pause", "jobs_cancel"]) assert.ok(rowOf(op).endsWith("(any kind: a lowering)"), op);
  assert.ok(says(OPS.get("jobs_pause")![1], "with the reason `paused_on_box`"));
  assert.ok(says(OPS.get("jobs_cancel")![1], "Cancels a queued job with `cancelled_on_box`."));
  for (const s of ["takes `--triggered-jobs` (no value)", "The hello: the feature name `triggered_jobs`", "an older service answers them `unsupported` (C12's hello)"]) assert.ok(says(ADD, s), s);
});

function checkProvLine(v: any, what: string) {
  const st = startStored(v.given);
  assert.equal(v.req.op, v.op, what);
  assert.equal(v.req.by.kind, v.kind, what);
  assert.ok(byOk(v.req.by) && shapeOk(v.req), what);
  assert.equal(changeOf(v.req, st), v.change, `${what}: the change class`);
  const expect = cellAnswer(PROV.get(v.op)![v.kind], v.change);
  if (expect) assert.deepEqual(v.res, { t: "res", id: v.req.id, ok: false, error: expect }, what);
  else assert.equal(v.res.ok, true, what);
  const after = opPart(v.op, applyLine(v.req, st, v.res.ok === true));
  assert.deepEqual(v.applied, after, `${what}: the stored approvals after the line`);
  return { st, after };
}

test("each cell of the provenance table has its vectors, each vector gets the cell's answer, and a refused widening applies its lowering part", () => {
  for (const [op, cells] of PROV) for (const kind of PROV_KINDS) {
    const vs = V.control.provenance.filter((v: any) => v.op === op && v.kind === kind);
    assert.ok(vs.length > 0, `${op} with ${kind}`);
    if (cells[kind] === SPLIT) for (const c of ["lowering", "widening"]) assert.ok(vs.some((v: any) => v.change === c), `${op} with ${kind}: a ${c}`);
    if (cells[kind] === SPLIT && op !== "jobs_hold") assert.ok(vs.some((v: any) => {
      if (v.change !== "widening" || v.res.ok) return false;
      return JSON.stringify(v.applied) !== JSON.stringify(opPart(op, startStored(v.given)));
    }), `${op} with ${kind}: a refused widening with a lowering part`);
  }
  for (const v of V.control.provenance) checkProvLine(v, v.req.id);
  for (const v of V.control.provenance.filter((x: any) => x.op === "jobs_cancel")) assert.deepEqual(v.effects, { cancelled: [{ job_id: v.req.job, code: "cancelled_on_box" }] }, v.req.id);
  for (const v of V.control.provenance.filter((x: any) => x.op === "jobs_callers")) {
    const callers = new Map(v.applied.callers.map((c: any) => [c.caller_id, c]));
    const cancelled: any[] = [], deleted: string[] = [];
    for (const { caller_id, job } of V.state.jobs) {
      const c: any = callers.get(caller_id);
      if (job.state === "queued" && (!c || !c.job_kinds.includes(job.kind))) cancelled.push({ job_id: job.job_id, code: c ? "kind_off" : "key_revoked" });
      if (!c && job.state === "done" && job.result?.state === "ready") deleted.push(job.job_id);
    }
    assert.deepEqual(v.effects?.cancelled ?? [], cancelled, `${v.req.id}: the jobs that it ends`);
    assert.deepEqual(v.effects?.deleted ?? [], deleted, `${v.req.id}: the files that it deletes`);
  }
  for (const v of [...V.control.provenance, ...V.control.replay].filter((x: any) => x.req.op === "jobs_kinds")) {
    const on = (k: string) => v.applied.enabled && v.applied.kinds.some((x: any) => x.job_kind === k && x.on);
    const cancelled = V.state.jobs.filter(({ job }: any) => job.state === "queued" && !on(job.kind)).map(({ job }: any) => ({ job_id: job.job_id, code: "kind_off" }));
    assert.deepEqual(v.effects?.cancelled ?? [], cancelled, `${v.req.id}: the jobs that it ends`);
  }
  assert.ok(says(OPS.get("jobs_kinds")![1], "After the line, also a refused one, each queued job of a kind that is off after it, or of each kind while `enabled` is `false`, ends `cancelled` with `kind_off`."));
  for (const v of V.control.provenance.filter((x: any) => x.op === "jobs_result_delete")) assert.deepEqual(v.effects?.deleted ?? [], v.res.ok ? [v.req.job] : [], `${v.req.id}: the file that it deletes`);
  const lost = V.control.provenance.filter((x: any) => x.op === "jobs_callers" && x.effects?.cancelled.some((c: any) => c.code === "kind_off"));
  for (const kind of PROV_KINDS) assert.ok(lost.some((v: any) => v.kind === kind), `${kind}: a kind that a caller loses`);
  const newKey = V.control.provenance.filter((x: any) => x.op === "jobs_callers" && !x.res.ok && x.applied.callers.some((c: any) => c.fingerprint === null));
  assert.deepEqual(newKey.map((v: any) => v.kind).sort(), ["daemon", "token"], "a refused New key for each kind that gets not the operator");
  assert.ok(says(OPS.get("jobs_callers")![1], "A kind that a caller loses ends the caller's queued jobs of that kind `cancelled` with `kind_off` at once; a running one finishes."));
  const prov = part(ADD, "Provenance of the additions.");
  for (const s of ["It does not trust the daemon alone for a widening: it compares each snapshot with its stored approvals.",
    "A request with one widening in it is a widening as a whole: without `kind: operator` it gets `not the operator`. The service then applies its lowering part and keeps the stored value of each widening part.",
    "So an agent's revoke never fails because the same snapshot holds a refused widening.",
    "A refused \"New key\" (a new fingerprint without `kind: operator`) still stops the old fingerprint at once: the caller has no valid key until an operator act gives it the new one.",
    "`jobs_gates` carries the daemon's facts (the quiet window, the battery), so only `kind: daemon` sends it."]) assert.ok(says(prov, s), s);
});

test("the replay at a connect: the daemon sends a stored operator act with that act's by, and never a widening with kind daemon", () => {
  for (const v of V.control.replay) {
    const { after } = checkProvLine({ ...v, op: v.req.op, kind: v.req.by.kind, change: changeOf(v.req, startStored(v.given)) }, v.req.id);
    assert.deepEqual(v.applied, after);
  }
  const [act, asDaemon] = V.control.replay;
  assert.deepEqual(act.req.by, { kind: "operator", user: act.req.by.user, via: "web" });
  assert.deepEqual({ ...act.req, id: null, by: null }, { ...asDaemon.req, id: null, by: null }, "the same snapshot");
  assert.equal(act.res.ok, true);
  assert.equal(asDaemon.res.ok, false);
  const prov = part(ADD, "Provenance of the additions.");
  for (const s of ["The daemon keeps, with its stored snapshot of `jobs_callers`, of `jobs_kinds` and of `jobs_hold`, the `by` of the last operator act in it that the service has not answered with `ok`.",
    "So an operator act that no connected service took (for example the feature turned on before the service has the flag) arrives at the next connect with its own provenance",
    "The daemon never gives `kind: operator` to a snapshot that holds no operator act, and it replays an operator act only within 24 hours (86400 s) of the act: after that it sends the snapshot with `kind: daemon`, and the page shows the act as \"not applied: act again\".",
    "an agent with that user's file access can edit the daemon's record of the acts or the service's store. C13 adds no defence against that"]) assert.ok(says(prov, s), s);
  assert.equal(L.replay_s, 86400);
});

test("a C12 config and a Stop: control false sets no hold and gives browser_held until control true, enabled false gives browser_off until enabled true, a Stop holds, and only the operator releases", () => {
  let hold: boolean = V.state.hold;
  let browserOff = false, browserHeld = false;
  for (const l of V.control.configStop.lines) {
    if (l.config) {
      assert.deepEqual(l.by, { kind: "daemon", user: l.by.user, via: "config" }, l.note);
      browserOff = l.config.enabled === false;
      browserHeld = l.config.control === false;
    } else {
      const st = startStored({ hold });
      const expect = cellAnswer(PROV.get("jobs_hold")![l.req.by.kind], changeOf(l.req, st));
      assert.equal(l.res.ok, expect === null, l.note);
      if (l.res.ok) hold = l.req.hold;
    }
    assert.equal(l.hold, hold, l.note);
    assert.equal(l.browser_off, browserOff, l.note);
    assert.equal(l.browser_held, browserHeld, l.note);
  }
  const lines = V.control.configStop.lines;
  assert.ok(lines.some((l: any) => l.config?.control === false && l.hold === false && l.browser_off === false && l.browser_held === true), "control false sets no hold, and gives browser_held while no gate of the box holds");
  assert.ok(lines.some((l: any, i: number) => l.config?.control === true && i > 0 && lines[i - 1].browser_held && !l.browser_held), "control true ends it");
  assert.ok(lines.some((l: any) => l.config?.enabled === false && l.browser_off === true), "enabled false gives browser_off");
  assert.ok(lines.some((l: any, i: number) => l.config?.enabled === true && i > 0 && lines[i - 1].browser_off && !l.browser_off), "enabled true clears it");
  for (const kind of ["token", "operator"]) assert.ok(lines.some((l: any) => l.req?.hold === true && l.req.by.kind === kind && l.res.ok), `a Stop by ${kind} sends jobs_hold true`);
  assert.ok(says(OPS.get("jobs_hold")![1], "and `true` at a Stop of the agent browser by the operator or by an agent, with that actor's provenance"));
  assert.ok(!/config` with `control` or `enabled` `false` sets/.test(flat(C13)), "no hold from a config");
});

test("each control line of the steps gets the answer of the field rules and the provenance table, against the approvals that the steps before it stored", () => {
  let st = startStored();
  let n = 0;
  for (const s of V.steps.filter((x: any) => x.control)) {
    const r = s.control;
    assert.equal(s.res.id, r.id);
    assert.ok(byOk(r.by) && shapeOk(r), r.id);
    const expect = cellAnswer(PROV.get(r.op)![r.by.kind], changeOf(r, st));
    if (expect) assert.deepEqual(s.res, { t: "res", id: r.id, ok: false, error: expect }, `${r.id}: ${s.note}`);
    else assert.ok(s.res.ok === true || OP_ERRORS.includes(s.res.error), `${r.id}: ${s.note}`);
    if (["jobs_callers", "jobs_kinds", "jobs_hold"].includes(r.op)) st = applyLine(r, st, s.res.ok === true);
    n++;
  }
  assert.ok(n >= 15);
  for (const e of OP_ERRORS) assert.ok(ADD.includes(`\`${e}\``), e);
});

test("each bad line breaks a field rule of the additions and gets bad request; the limit of the callers", () => {
  for (const b of V.control.badRequests) {
    assert.ok(byOk(b.req.by), b.note);
    assert.equal(shapeOk(b.req), false, b.note);
    assert.deepEqual(b.res, { t: "res", id: b.req.id, ok: false, error: "bad request" }, b.note);
  }
  assert.ok(V.control.badRequests.some((b: any) => b.req.callers?.some((c: any) => "max_open_jobs" in c)), "no limit of open jobs");
  assert.ok(V.control.badRequests.some((b: any) => b.req.kinds?.some((k: any) => "gap_s" in k || "max_per_24h" in k)), "no pace of a kind");
  assert.equal(V.control.maxCallers, L.callers);
  const many = (n: number) => ({ op: "jobs_callers", callers: Array.from({ length: n }, (_, i) => ({ caller_id: "jc_" + base32(createHash("sha256").update(`c${i}`).digest().subarray(0, 16)), fingerprint: sha256(`k${i}`), job_kinds: [] })) });
  assert.equal(shapeOk(many(L.callers)), true);
  assert.equal(shapeOk(many(L.callers + 1)), false);
  const rules = part(ADD, "The field rules of the additions");
  for (const s of ["`callers` is a list of at most 16 objects with exactly a `caller_id`, a `fingerprint` and `job_kinds`.", "One `caller_id` and one fingerprint appear at most once in a snapshot.", "It is never the key.",
    "`kinds` is a list of objects with exactly a `job_kind` and a boolean `on`. One kind appears at most once.", "`gates` is an object with exactly `quiet_until`", "`hold` is a boolean.",
    "A snapshot that breaks one of these rules gets `bad request`, and the service keeps its old snapshot."]) assert.ok(says(rules, s), s);
});

test("the event of the additions: its table's fields, and each event vector with only those fields", () => {
  const ev = table(ADD, "| Event | Fields |");
  // The job window design adds jobs_waiting (its own test, below); its vectors follow with the engine.
  assert.deepEqual([...ev.keys()], ["jobs_paused", "jobs_waiting"]);
  const fields = ev.get("jobs_paused")![0].split(/, (?![^(]*\))/).map((p) => spans(p)[0]);
  assert.deepEqual(fields, ["job_kind", "code", "at", "by"]);
  const all = [...V.control.events.map((e: any) => e.ev), ...V.steps.flatMap((s: any) => s.effects?.events ?? []), ...V.control.provenance.flatMap((v: any) => v.effects?.events ?? [])];
  const evs = all.filter((e: any) => e.ev === "jobs_paused");
  assert.ok(evs.length >= 5);
  // jobs_waiting: its fields, each reason of C13 and null, and the reason's sentence (or null with null).
  const waiting = all.filter((e: any) => e.ev === "jobs_waiting");
  assert.deepEqual(all.filter((e: any) => e.ev !== "jobs_paused" && e.ev !== "jobs_waiting"), []);
  assert.deepEqual([...new Set(waiting.map((e: any) => e.reason))], ["extension_update", "incognito_access", null]);
  for (const e of waiting) {
    assert.deepEqual(keysOf(e), ["at", "ev", "operator_text", "reason", "t"]);
    assert.ok(isTime(e.at));
    assert.equal(e.operator_text === null, e.reason === null);
    if (e.reason === "extension_update") assert.equal(e.operator_text, JOB_WINDOW_WORDS.extension_update);
    if (e.reason === "incognito_access") assert.ok(e.operator_text.startsWith(`${JOB_WINDOW_WORDS.incognito_access} `), "with the access check's step");
  }
  for (const e of evs) {
    assert.deepEqual(keysOf(e), ["ev", "t", ...fields].sort());
    assert.ok(kindOk(e.job_kind));
    assert.ok(STOP_CODES.includes(e.code) || V.pauseCodes.includes(e.code));
    assert.equal(e.by === null, STOP_CODES.includes(e.code), "by is null for a stop code");
    if (e.by !== null) assert.ok(byOk(e.by));
    assert.ok(isTime(e.at));
  }
  for (const v of V.control.provenance.filter((x: any) => x.op === "jobs_pause")) assert.deepEqual(v.effects.events[0].by, v.req.by, `${v.req.id}: by keeps the provenance`);
  assert.ok(says(ev.get("jobs_paused")![0], "for the daemon, never for the caller, who sees only `paused_on_box`"));
});

test("the read jobs_get: the keys of its data and of its items are C13's, and it never gives a link, a file, a key or a fingerprint", () => {
  const read = table(ADD, "| Read | Its answer's `data` |");
  const keys = keysIn(read.get("jobs_get")![0]);
  const step = V.steps.find((s: any) => s.control?.op === "jobs_get");
  const d = step.res.data;
  assert.deepEqual(Object.keys(d), keys);
  const part2 = part(ADD, "The data of the read `jobs_get`.");
  assert.deepEqual(Object.keys(d.store), bulletKeys(part2, "store"));
  for (const k of d.kinds) assert.deepEqual(Object.keys(k), bulletKeys(part2, "kinds"));
  for (const c of d.callers) assert.deepEqual(Object.keys(c), bulletKeys(part2, "callers"));
  for (const j of d.jobs) assert.deepEqual(Object.keys(j), bulletKeys(part2, "jobs"));
  assert.ok(d.jobs.length <= L.history_items);
  const order = d.jobs.map((j: any) => [j.created_at, j.job_id]);
  assert.deepEqual(order, [...order].sort((a: string[], b: string[]) => (a[0] !== b[0] ? (a[0] < b[0] ? 1 : -1) : a[1] < b[1] ? 1 : -1)), "newest first");
  const text = JSON.stringify(d);
  assert.ok(!/linkedin\.com\/in\/|abj1_|%PDF/.test(text), "no link, no key, no file");
  for (const t of V.testKeys) assert.ok(!text.includes(t.fingerprint), "no fingerprint");
  assert.ok(says(part2, "The read never gives a link, a parameter, a file, a key or a fingerprint."));
});

test("the kinds' answer: its keys, a count of the caller's open jobs of the kind, and no pace", () => {
  const m = /"kinds": \[\s*\{([^}]+)\}/.exec(part(C13, "The kinds: `GET /jobs/v1/kinds`."));
  assert.ok(m, "the example");
  const exampleKeys = keysIn(m[1].replace(/: [^,\n]+/g, ""));
  for (const v of V.steps.filter((s: any) => s.request?.path === "/jobs/v1/kinds" && s.answer.status === 200)) {
    for (const k of v.answer.body.kinds) {
      assert.deepEqual(Object.keys(k), exampleKeys, v.id);
      assert.ok(Number.isSafeInteger(k.open_jobs) && k.open_jobs >= 0, v.id);
    }
  }
  assert.deepEqual(exampleKeys, ["kind", "state", "reason", "paused_at", "next_start_at", "max_result_bytes", "open_jobs"]);
  assert.ok(says(C13, "`open_jobs` counts the caller's jobs of the kind that are `queued` or `running`. It is a count, not a limit."));
});

// ---- the text's other rules ----

test("C13 states the job store and the purge, the link's life, the logs, the pause and the open points", () => {
  const store = part(C13, "The job store and the purge.");
  for (const s of ["`<state>/jobs.noindex/` in the service's state folder", "mode 0700", "it holds an empty file `.metadata_never_index`, so Spotlight skips it",
    "Each file in it has mode 0600 from its creation", "`tmutil addexclusion <folder>`, without `-p`", "it checks it at each start (`tmutil isexcluded`)",
    "the jobs path answers `503 unavailable`, and `jobs_get` gives the state `failed closed`", "a job's record holds the link only while the job is `queued` or `running`.",
    "the HMAC-SHA-256 of the canonical params with the store's own random key", "at each start of the service and every hour",
    "with the result limit of each open job held in reserve"]) assert.ok(says(store, s), s);
  for (const s of ["No log line of the gateway holds the `Authorization` header, a key, a fingerprint, a request or answer body, a link, a handle, a `client_ref`, a parameter or the content of a file, also in the access log.",
    "No log line of the service holds a key, a fingerprint, a link, a handle, a `client_ref`, a parameter or the content of a file."]) assert.ok(says(C13, s), s);
  const pause = part(C13, "The pause, the hold and the stop");
  for (const s of ["Only the operator resumes, in the web viewer. Nothing resumes by itself, also not a restart of the service",
    "`no_pdf_menu` does not pause the kind on the box", "one item on the box's Needs You list",
    "An agent's pause (`jobs_paused` with `paused_on_box` and a `by` of `kind: token`) and a hold that an agent sets give the operator one notice line and no Needs You item",
    "The feature's switch is one operator act: the page's \"Triggered jobs on\" sets the gateway's switch (the gateway's check 1), the service's flag `--triggered-jobs` (its install) and `enabled` of `jobs_kinds`. The page shows one state, with the reason when the three differ."])
    assert.ok(says(pause, s), s);
  for (const gone of ["site_in_use", "daily_cap", "queue_full", "max_open_jobs", "gap_s", "jitter_s", "max_per_24h", "started_24h", "The pace and the gates"]) assert.ok(!C13.includes(gone), gone);
  // The bad lines of the vectors hold max_open_jobs, gap_s and max_per_24h on purpose: the box has no such field.
  for (const gone of ["site_in_use", "daily_cap", "queue_full", "jitter_s", "started_24h"]) assert.ok(!RAW.includes(gone), gone);
  const open = rows(C13, "| # | For | Point | This file's choice |");
  const decided = rows(C13, "| # | Who decided | Point | The decision |");
  const num = (c: string[]) => Number(c[0].slice(1));
  for (const t of [open, decided]) assert.deepEqual(t.map(num), [...t.map(num)].sort((a, b) => a - b), "in the order of their numbers");
  const all = [...open, ...decided].map(num).sort((a, b) => a - b);
  const gone = [15, 18, 21];
  assert.deepEqual(all, Array.from({ length: 32 }, (_, i) => i + 1).filter((i) => !gone.includes(i)), "each point once; O15, O18 and O21 are gone");
  assert.ok(says(C13, "O15, O18 and O21 are gone: the operator's answer (2026-12-03) removed the pace, the wait for a tab of the kind's site and the open-job limit."));
  assert.deepEqual(decided.map((c) => c[0]), ["O1", "O2", "O3", "O4", "O5", "O6", "O7", "O8", "O9", "O10", "O11", "O12", "O13", "O14", "O16", "O17", "O19",
    "O20", "O22", "O23", "O24", "O25", "O26", "O27", "O28", "O29", "O30", "O31"]);
  for (const c of decided) assert.ok(["the daemon lead", "the operator (2026-12-03)", "the caller's lead and the daemon lead", "this repository's lead"].includes(c[1]), c[0]);
  assert.deepEqual(open.map((c) => c[0]), ["O32"]);
  for (const c of open) assert.equal(c[1], "this repository's lead", c[0]);
  assert.ok(says(C13, "The open rows are work before the first live run of a kind on a box, not before this file's merge."));
  assert.equal(decided.find((c) => c[0] === "O28")?.[1], "the caller's lead and the daemon lead");
  assert.ok(says(decided.find((c) => c[0] === "O29")![3], "`paused_on_box` for each pause on the box; `jobs_paused.by` keeps the provenance for the daemon"));
  assert.ok(says(decided.find((c) => c[0] === "O31")![3], "no hold from a C12 `config`: `jobs_hold` `true` at a Stop, and `browser_off` while `enabled` is `false`"));
  assert.ok(says(decided.find((c) => c[0] === "O23")![3], "At most 16 callers on a box"));
  assert.equal(decided.find((c) => c[0] === "O16")![3], "One attempt for each job, and a new one when a failed attempt keeps the job queued (the kinds of v1); each other failed attempt ends the job `failed` with `browser_error`");
  for (const t of ["`jobs/<kind>`, a remote scope whose box `jobs` is reserved (C12 refuses a remote item of that box)", "only while a job of the kind runs", "the job's connection has the remote admission"])
    assert.ok(says(decided.find((c) => c[0] === "O10")![3], t), t);
  // The job window design: O25's decision is the job window, in place of the history write, the session mark and
  // browser_restart (JOB_WINDOW, below).
  assert.ok(says(decided.find((c) => c[0] === "O25")![3], jobWindowText("O25: the job window")), "O25: the job window");
});

test("C13 states the order of the service's checks and of a submit's checks", () => {
  const service = part(C13, "The service's jobs path (on the agent door).");
  for (const s of ["1. The switch: with no `--triggered-jobs`", "2. The snapshots: before the service has its first `jobs_kinds`", "3. The feature: while the last `jobs_kinds` has `\"enabled\": false`",
    "4. The service is ready: before its first `jobs_callers` and `jobs_gates` since its start (applied or refused)", "5. Exactly one `Host` header, `localhost`, and no `Cookie` and no `Origin` header",
    "6. The route and the method", "7. The key:", "8. The query and the body:", "9. The call's own checks"]) assert.ok(says(service, s), s);
  const submit = part(C13, "Submit a job: `POST /jobs/v1/jobs`.");
  for (const s of ["1. The body and its fields", "2. The kind: a kind of the service and of the caller's `job_kinds`, else `403 forbidden`.", "3. The repeat:",
    "4. The params: the kind's check, else `422 invalid_params`.", "5. The kind's state on the box: off, `503 kind_off`; paused, `503 kind_paused`.",
    "6. The store:", "7. `202 Accepted`", "The box holds no limit of a caller's open jobs"]) assert.ok(says(submit, s), s);
});

test("C13 states the end of a job's copies, the browser's one start, the restart, the revoke, the purge with no flag, the retry, the lockout, the body and the Host", () => {
  const kinds = part(C13, "The kinds of v1.");
  for (const s of ["its name is `jobs/<kind>` (for example `jobs/linkedin.profile-pdf`), a remote scope of C11 whose box `jobs` is reserved",
    "Each `set_scopes` object names the scope only while a job of the kind runs; at the job's end the scope ends as a session's scope does (C4's rule 2, `end_scope`).",
    "The job's one connection to the model is the service's own, of a remote admission (C11)."]) assert.ok(says(kinds, s), s);
  assert.ok(!C13.includes("@job:"), "the old scope name is gone");
  // The job window design: the copies at the job's end as JOB_WINDOW says them (below); the history item and its
  // wait for one new stop are gone with browser_restart.
  for (const s of [jobWindowText("the kinds of v1: the copies at the job's end"),
    "the service makes one attempt to start it for the job",
    "A failed attempt keeps the job `queued`, with no failure, only when the service stops or the job store closes during the attempt (the job store and the purge, below), when the last C12 `config` has `control` `false` or `enabled` `false` at the attempt's end (C12's start hold, the browser's switch), or, with C12's repo profiles, when the attempt itself fails with the cap's refusal or the first start's 60 s text (C12, the seed). The job then makes a new attempt when a start can run. Each other failed attempt ends the job `failed` with `browser_error`"])
    assert.ok(says(kinds, s), s.slice(0, 120));
  assert.ok(!says(kinds, "after the hold it waits for one new stop"), "no wait for a stop of Chrome");
  for (const s of ["A job that runs when the service stops (a crash, a restart, a stop of the box) ends `failed` with `browser_error` at the service's next start",
    "and the service deletes each of its result files at once (their `result.state` becomes `deleted`)",
    "It does so whenever the store folder exists, also with no `--triggered-jobs`: a removed flag keeps no file past its `purge_at`.",
    "a retry of a job that ended (also a failed one) needs a new `client_ref`", "No answer of the service counts, so a staging test that gets the service's `403` for a kind does not lock out a production caller on the same host.",
    "it sends nothing to the service before the body is complete", "the gateway's forward sets `Host: localhost`, and the fake does the same before its checks.",
    "| `deleted` | The file was deleted on the box before a confirm: the operator's delete, or a revoke of the caller |"])
    assert.ok(says(C13, s), s);
  const retry = FAILURES.filter((f) => !f.pauses && rows(C13, "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |").find((c) => spans(c[0])[0] === f.code)![3].startsWith("Retry later"));
  assert.ok(retry.length >= 5);
  for (const f of retry) assert.ok(rows(C13, "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |").find((c) => spans(c[0])[0] === f.code)![3].includes("with a new `client_ref`"), f.code);
  const restart = V.alone.find((a: any) => a.given.restart);
  assert.equal(restart.answer.body.code, "browser_error");
  assert.equal(restart.answer.body.ended_at, restart.given.now);
});

test("the generator gives the committed vectors, byte for byte", () => {
  const out = execFileSync(process.execPath, [fileURLToPath(new URL("./vectors/gen-jobs.mjs", import.meta.url))], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  assert.equal(out, RAW);
});

test("the text, the vectors and this test hold no board ID, no host but the made-up ones, and no personal data", () => {
  const board = /\b(ab|age)-[a-z0-9]{2,}(\.[0-9]+)*\b/;
  const GEN = readOr("test/vectors/gen-jobs.mjs");
  assert.ok(GEN.length > 0);
  for (const [name, text] of [["C13.md", C13], ["jobs.json", RAW], ["gen-jobs.mjs", GEN], ["this test", SELF]]) assert.doesNotMatch(text, board, name);
  for (const [name, text] of [["gen-jobs.mjs", GEN], ["this test", SELF]]) {
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, `${name}: no email address`);
    assert.doesNotMatch(text, /\/home\/|\/Users\//, `${name}: no home path`);
  }
  for (const [name, raw] of [["C13.md", C13], ["jobs.json", RAW]]) {
    // A pattern's escaped dot (`\.`, in JSON `\\.`) reads as a dot.
    const text = raw.replace(/\\+\./g, ".");
    const hosts = [...text.matchAll(/https?:\/\/(?:[^/@\s"'`]*@)?([^/\s"'`?#:]+)/g)].map((m) => m[1].toLowerCase());
    assert.ok(hosts.length > 0, name);
    for (const h of hosts) assert.ok([...V.madeUp.hosts, "<mac-box>.agentwatch.sh"].includes(h), `${name}: the host ${h}`);
    for (const m of text.matchAll(/[A-Za-z0-9.-]+\.agentwatch\.sh/g)) assert.equal(m[0], V.example.host, `${name}: ${m[0]}`);
    assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, `${name}: no email address`);
    assert.doesNotMatch(text, /\/home\/|\/Users\/|~\//, `${name}: no home path`);
    for (const m of text.matchAll(/\bcaller-[a-z]+\b/g)) assert.ok(V.madeUp.callers.includes(m[0]), `${name}: the caller ${m[0]}`);
    for (const m of text.matchAll(/linkedin\.com\/in\/([^/?#"\s`)]*)/gi)) assert.ok(V.madeUp.handles.includes(m[1]) || m[1] === "<handle>" || m[1] === "(", `${name}: the handle ${m[1]}`);
    for (const m of text.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g)) {
      const ip = m.slice(1, 5).map(Number);
      const doc = (ip[0] === 192 && ip[1] === 0 && ip[2] === 2) || (ip[0] === 198 && ip[1] === 51 && ip[2] === 100) || (ip[0] === 203 && ip[1] === 0 && ip[2] === 113);
      assert.ok(doc, `${name}: the address ${m[0]} is of a documentation range`);
    }
  }
  const sources = [...V.madeUp.sources, ...V.gateway.callers.flatMap((c: any) => c.sources), ...V.gateway.vectors.map((v: any) => v.source)];
  for (const s of sources) assert.ok(V.madeUp.sources.includes(s) && (/^(192\.0\.2|198\.51\.100|203\.0\.113)\./.test(s) || /^2001:db8:/.test(s)), s);
  for (const c of V.state.callers) assert.ok(V.madeUp.callers.includes(c.name));
});

// ---- The jobs profile (C12, the repo profiles; the per-repo profiles design, part 1) ----
// C13's new part holds exactly the items of JOBS_PROFILE, in order, right after the kinds of v1 and right before the job
// store. The old places keep their rules for a service with no `max_profiles` (C12, the switch), and each of them points
// to the new part with one sentence.
const JOBS_PROFILE_HEADING = "The jobs profile (with C12's repo profiles).";
const JOBS_PROFILE: string[] = [
  "**The jobs profile (with C12's repo profiles).** While C12's `config` has `max_profiles` (C12, the repo profiles), the triggered jobs run in the profile `jobs`: an agent Chrome of its own on the folder `<state>/profiles/jobs/`, with its own receiver, link, model and display, apart from the profile of each repo. With no `max_profiles` each rule of this file stays as it is, with the shared profile.",
  "Each job's scope `jobs/<kind>` goes to the model of the profile `jobs`, and its tab opens there. No agent's scope reaches that profile, and a job's tab never opens in an agent's profile.",
  "The agent browser's start for a job (the kinds of v1, above) starts the Chrome of the profile `jobs`, which counts to C12's cap. When that start would pass the cap while each running profile has a use, no start can run: the job waits `browser_held` and makes no attempt.",
  "At the profile's first start, its copy from the shared profile takes the cookies of the hosts that the daemon names for `jobs` in `seed_hosts` (C12, the seed's hosts), and none with no such entry. The operator's send of a site of a kind reaches the profile `jobs` when the operator names it (C12, the send): no stored sign-in's grant names `jobs`. Each job's scope keeps its kind's list (above), also while the agents' scopes have none (C12, the access).",
  "The history (O25). The service writes `history.saving_disabled` `true` only into the `Preferences` of the profile `jobs`, before each start of its Chrome; each repo's profile keeps the operator's history setting. So `browser_restart` concerns only the Chrome of the profile `jobs`, which no agent uses: no agent's tab can hold it. The mark of its session files and HTTP cache is `<state>/sessions-mark-jobs.json`, and their removal concerns only the profile `jobs` (C12, the jobs profile).",
  "The copies at the job's end (the kinds of v1, above) concern the downloads folder and History of the profile `jobs`.",
];
const JOBS_PROFILE_HISTORY = "With C12's repo profiles the jobs run in the profile `jobs` (the jobs profile, below).";
const JOBS_PROFILE_RESTART = "With C12's repo profiles it concerns only the Chrome of the profile `jobs` (the jobs profile, below).";
const JOBS_PROFILE_HELD = "With C12's repo profiles a start of the profile `jobs` that the cap refuses holds the job too (the jobs profile, below).";
const JOBS_PROFILE_O25 = "With C12's repo profiles the write goes only into the profile `jobs` (the jobs profile).";
const cleanText = (text: string) => text.split("\n").filter((l) => !/^\|(?: --- \|)+$/.test(l.trim())).map((l) => l.trim().replace(/^(?:- |\d+\. )/, "")).join(" ").replace(/\s+/g, " ").trim();

test("the jobs profile: C13's part holds exactly the items of JOBS_PROFILE, in order, right after the kinds of v1 and right before the job store, with no code span over a line break", () => {
  const p = part(C13, JOBS_PROFILE_HEADING);
  assert.ok(p, "the part");
  // The Mac profiles design, 5.7: the item of the profile jobs on the Mac is the last item. The job window design: each
  // item as JOB_WINDOW changed it.
  const now = [...JOBS_PROFILE, profilesItem("On the Mac (the Mac profiles design, 5.7)")].map(jobWindowNow);
  for (const s of now) assert.ok(says(p, s), `C13 says: ${s.slice(0, 120)}`);
  assert.equal(cleanText(p), now.join(" "), "the part holds no other text");
  const at = C13.indexOf(`**${JOBS_PROFILE_HEADING}`);
  assert.equal(C13.lastIndexOf("\n**", at - 2), C13.indexOf("\n**The kinds of v1."), "right after the kinds of v1");
  assert.equal(C13.indexOf("\n**", at + 2), C13.indexOf("\n**The job store and the purge.**"), "right before the job store");
  assert.ok(p.split("\n").every((l) => (l.match(/`/g) ?? []).length % 2 === 0), "no code span over a line break");
  assert.ok(at < C13.indexOf("**The additions to C12"), "before the additions to C12");
});

test("the jobs profile: C13's old places keep their rules and point to the new part: the job window (once the history, O25) of the kinds, browser_held and the row of O25, and browser_restart is gone; C12 says the same", () => {
  const kinds = part(C13, "The kinds of v1.");
  // The job window design: the job window's item takes the place of the history item, with the same pointer.
  assert.ok(says(kinds, `${jobWindowText("the kinds of v1: the history item goes")} ${JOBS_PROFILE_HISTORY}`), "the job window of the kinds");
  const reasons = table(C13, "| Reason | End | When |");
  assert.ok(!reasons.has("browser_restart") && !says(C13, JOBS_PROFILE_RESTART), "browser_restart is gone (the job window design)");
  assert.ok(reasons.get("browser_held")![1].endsWith(JOBS_PROFILE_HELD), "browser_held");
  const o25 = rows(C13, "| # | Who decided | Point | The decision |").find((c) => c[0] === "O25")!;
  assert.ok(o25[3].endsWith(jobWindowNow(JOBS_PROFILE_O25)), "the row of O25");
  for (const t of [JOBS_PROFILE_HISTORY, JOBS_PROFILE_RESTART, JOBS_PROFILE_HELD]) assert.ok(t.includes("(the jobs profile, below)"), t);
  // C12's part says the jobs profile's rules too; it names C13 only in its one pointer line.
  for (const s of ["The jobs profile. With `--triggered-jobs` the triggered jobs run in the profile `jobs` (the jobs profile of their contract)",
    "The write of `history.saving_disabled` (the agent profile's history while triggered jobs are on, above) goes only into the profile `jobs`",
    "its copy takes the hosts of the entry `jobs` of `seed_hosts`, a send reaches it when the operator names it in `profiles` (no grant names `jobs`)",
    "The profile `jobs` keeps the shape of stage 1c, with each job's scope and its kind's list (the jobs profile, below)."])
    assert.ok(says(C12, s), `C12 says: ${s.slice(0, 80)}`);
});

// ---- The repo profiles on the Mac (the Mac profiles design, part 2) ----
// docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md (5.6, 5.7) and the plan
// docs/superpowers/plans/2026-12-08-mac-profiles-part-2.md, task 1, with the lead's answers to its open points. Each
// changed or new text of C13, exactly; each old text that the new one does not hold is gone. A row with no old is a new
// item, and MAC_PROFILES_AFTER gives the end of the item right before it.
const MAC_PROFILES: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the jobs profile: the new item of the profile jobs on the Mac (the Mac profiles design, 5.7)", "old": "", "text": "On the Mac (the Mac profiles design, 5.7) the profile `jobs` starts from the agent template, as each repo profile there (C12, the repo profiles on the Mac), with the write of `history.saving_disabled` into its `Preferences` before each start, the rule of its session files and HTTP cache, and its share of the cap. It never travels to another box, and no grant names it."},
  {"file": "C13", "why": "the queue and the gates, C12's start hold: control false for the gates only to a service with no starts_held (the Mac profiles design, 5.6)", "old": "(the operator's Stop; the daemon sends it also while a start gate holds and no Chrome runs, each quiet window and each battery gate)", "text": "(the operator's Stop; to a service whose hello lacks C12's `starts_held` the daemon sends it also while a start gate holds and no Chrome runs, each quiet window and each battery gate)"},
  {"file": "C13", "why": "the queue and the gates, C12's start hold: starts_held holds no job (the Mac profiles design, 5.6)", "old": "The service does not store the start hold either: it ends with a `config` that has `control` `true`.", "text": "The service does not store the start hold either: it ends with a `config` that has `control` `true`. C12's `starts_held` holds no job: the quiet window and the battery, above, hold it."},
];
const MAC_PROFILES_AFTER: [string, number][] = [
  ["The copies at the job's end (the kinds of v1, above) concern the downloads folder and History of the profile `jobs`.", 0],
];

/** The new item of MAC_PROFILES that starts with these words. */
const profilesItem = (start: string) => travelNow(MAC_PROFILES.find((e) => !e.old && e.text.startsWith(start))!.text);

test("the Mac profiles design, part 2: C13 says each text of MAC_PROFILES exactly (as part 3's TRAVEL and the job window's JOB_WINDOW changed it), each new item in its place, and no replaced text", () => {
  assert.equal(MAC_PROFILES.length, 3);
  for (const e of MAC_PROFILES) {
    assert.ok(says(C13, jobWindowNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  for (const [end, at] of MAC_PROFILES_AFTER) assert.ok(flat(C13).includes(jobWindowNow(`${flat(end)} - ${flat(MAC_PROFILES[at].text)}`)), `right after its item: ${MAC_PROFILES[at].why}`);
  assert.ok(!MAC_PROFILES.some((e) => e.text.includes("<open point")) && !C13.includes("<open point"), "each open point has the lead's answer");
});

// ---- The travel (the Mac profiles design, part 3) ----
// docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md (section 6) and the plan
// docs/superpowers/plans/2026-12-08-mac-profiles-part-3.md, task 1, with the lead's answers to its open points and the
// daemon lead's later notes. Each changed or new text of C13, exactly; each old text that the new one does not hold
// is gone. A row with no old is a new item.
const TRAVEL: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the jobs profile on the Mac: a travel never carries jobs; the cap on a serving Mac (the Mac profiles design, 6.1, 6.8)", "old": "It never travels to another box, and no grant names it.", "text": "It never travels to another box (C12, the travel: a travel carries a repo profile, never `jobs`), and no grant names it. On a serving Mac its Chrome and each travel's Chrome share the cap."},
];
const TRAVEL_BOARD_ID = /\b(ab|age)-[a-z0-9]{2,}(\.[0-9]+)*\b/;

/** A text of an earlier part as it is now: each old text of TRAVEL reads as its new text. */
const travelNow = (t: string) => TRAVEL.filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));

test("the Mac profiles design, part 3: C13 says each text of TRAVEL exactly and no replaced text; no board ID", () => {
  assert.equal(TRAVEL.length, 1);
  for (const e of TRAVEL) {
    assert.ok(says(C13, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(!TRAVEL.some((e) => e.text.includes("<open point")) && !C13.includes("<open point"), "each open point has the lead's answer");
  assert.doesNotMatch(JSON.stringify(TRAVEL), TRAVEL_BOARD_ID);
});

// ---- The job window (triggered jobs in a private window) ----
// docs/superpowers/specs/2026-12-08-job-private-window-design.md (sections 3 to 7), with the daemon lead's review and the
// manager's decisions D1 to D5. Each changed or new text of C13, exactly; each old text that the new one does not hold
// is gone. A row with no old is a new item, and JOB_WINDOW_AFTER gives the end of the item right before it. The vectors
// and the engine's vocabulary follow with the engine (the design's build step 4); until then jobWindowReasons reads the
// vectors' wait reasons in C13's new order.
const JOB_WINDOW: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the wait reasons: browser_restart goes; extension_update and incognito_access come right before one_at_a_time, and private_window last (the job window design, 3 and 4)", "old": "| `browser_restart` | unknown | The agent browser runs a Chrome that keeps the browsing history: it stops for the job at the first moment with no client and no agent's tab (the kinds of v1, below). With C12's repo profiles it concerns only the Chrome of the profile `jobs` (the jobs profile, below). | | `one_at_a_time` | unknown | Another job runs on the box, or an earlier job of the queue starts first |", "text": "| `extension_update` | unknown | The job's kind needs the agent browser, and the receiver's hello has no feature `job`: the running Chrome holds an older receiver after a new pin, so the job window cannot open (the kinds of v1, below). `operator_text` and `agent_text` of `jobs_get` get \"Triggered jobs wait: the running agent Chrome has an older agent extension with no job window; the agent Chrome's next start loads the new one (a stop and a start of the agent browser give it now; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold).\" It holds only the kinds that need the agent browser, as `browser_held` does: a job of `test.sample-pdf` is not held by it. It is no entry of `gates` (`box.gates`, and `gates` of `jobs_get`), and the kind's state stays `open`. No job ends because of it: the queue goes on when its cause goes. | | `incognito_access` | unknown | The job's kind needs the agent browser, and the receiver lacks incognito access in the profile that runs the job: the service's access check (C12) says so, or the receiver answers `not allowed in incognito` (the kinds of v1, below). It is a gate of the box, not a failure of each job: it holds the queue of such kinds with plain words, and the kind does not pause. `operator_text` and `agent_text` of `jobs_get` get \"Triggered jobs wait: the agent extension lacks incognito access in the agent Chrome.\" with the access check's step (on a Mac: the operator's switch 'Allow in Incognito'; on Linux: the service's next start of the agent Chrome gives it). It holds only the kinds that need the agent browser, as `browser_held` does: a job of `test.sample-pdf` is not held by it. It is no entry of `gates` (`box.gates`, and `gates` of `jobs_get`), and the kind's state stays `open`. No job ends because of it: the queue goes on when its cause goes. | | `one_at_a_time` | unknown | Another job runs on the box, or an earlier job of the queue starts first | | `private_window` | unknown | The job's turn has come, and its job window cannot open now (the kinds of v1, below): the service holds the one private window for a sign-in act, a PageFetch or a card payment, or a sign-in act or a card payment waits for it, or an earlier PageFetch asked first (C11's order); the receiver answers `another private window is open` (an incognito tab is open, also the operator's own, or Chrome still holds a private context), and the service tries again at most every 5 s; or a job window that a failed `job_end` left stays. Its words: \"Another private window is open in the agent browser: a sign-in act, a PageFetch, a card payment (it holds the window until the operator answers it), or the operator's own private window.\" |"},
  {"file": "C13", "why": "the two boxes: the fallback box's job runs in a job window, minimized and with no focus (the job window design, 4, D1)", "old": "Its tab is a background tab (the kinds of v1), and while the agent browser starts for it the job waits `browser_starting`. The measurement that this start shows no window is an open point (O30) before the live run on that box.", "text": "Its tab is in a job window, which on a Mac opens with `state` `minimized` and `focused` `false` (the kinds of v1), and while the agent browser starts for it the job waits `browser_starting`. The measurement that this start and the job window show no window in front is an open point (O30) before the live run on that box."},
  {"file": "C13", "why": "the kinds of v1: the job's tab is the first tab of the job window; only job_end closes the window and that tab, and the job may still close a popup tab of the job's tab (the job window design, 1 and 3; the lead's decision 2)", "old": "The tab is a background tab (C11, one window per page): it never takes the operator's focus. The service closes the tab at the job's end, and each tab that the job's tab opened.", "text": "The tab is the first tab of the job window (below), a private window that never takes the operator's focus. Only `job_end` closes the job window and its first tab, the job's tab, with each tab that is still open, at the job's end (the order at the job's end, below); the job may still close a popup tab of the job's tab (a tab whose `Fetch` or auto-attach failed, below)."},
  {"file": "C13", "why": "the kinds of v1: the history item goes with browser_restart; the job window in its place: the window, the cookies in, queued until the window opens, the waits and the ends at the open (the job window design, 3, D2)", "old": "The history (O25): a job of a kind with sites runs only on a Chrome that the service started with history saving off (C12, the agent profile's history while triggered jobs are on). A Chrome that keeps the history (one that ran before the service's start) stops once for the job, while the job stays `queued` (`browser_restart`). The service looks each second for a moment with no client (no connection of the agent browser's model), no tab of a scope other than a job's in the model (the model keeps a scope's tabs after its last connection closes, until the scope ends), and none of the other holds of the stop by use, and stops Chrome then. The wait also ends with no stop when no Chrome runs (another stop came) or when the service started the running Chrome (with history saving off, or with a Preferences file that it could not change); the job's start then starts Chrome with history saving off, or uses the running one. A hold of the agent browser (C12's start hold or the browser's switch) also ends the wait with no stop: the job stays `queued`, and after the hold it waits for one new stop. A Preferences file that the service cannot change, a Chrome that still keeps the history after that start, or a stop that cannot run ends the job `failed` with `browser_error`.", "text": "The job window (the job window design). Each job of a kind with sites runs in a job window: a private (incognito) window of the agent Chrome that the receiver opens for the job, as it opens the sign-in act's window and PageFetch's fetch window (C11, the job window: C10's `windows.create` with the mark `job`, `focused` `false`, and on a Mac `state` `minimized`). At the job's start the model copies the cookies of the kind's sites (each site and its subdomains) from the default context into the job window's store (C4's `job_cookies`), before the job's navigation. Nothing goes back: Chrome drops the cookies that the site sets during the job with the private context. The job's tab is an agent tab of the job's scope in that window, and a tab that it opens is a job tab of the same scope. The job stays `queued` until its window opens: it becomes `running` (its `started_at`) at the window's open, after the agent browser's start for it. No job runs in a window of the default context. The job holds the one private window (C11) from its start until its `job_end` answers. The service writes no session mark for a job and no `history.saving_disabled` into the shared profile (C12): Chrome keeps no history row, no downloads row, no favicon, no session entry and no disk cache of a private window (O25). At the window's open, while the service holds the one private window for a sign-in act, a PageFetch or a card payment, or a sign-in act or a card payment waits for it, or an earlier PageFetch asked first (C11's order), or the receiver answers `another private window is open` (an incognito tab is open, also the operator's own, or the probe of store `\"1\"` finds a private context that Chrome still holds), the job waits `private_window`, and the service tries again at most every 5 s. While the service's access check (C12) says that the receiver lacks incognito access in the profile that runs the job, or the receiver answers `not allowed in incognito`, the job waits `incognito_access`. While the receiver's hello has no feature `job` (the running Chrome holds an older receiver after a new pin), the job waits `extension_update`. No job ends because of these three waits: the queue goes on when their cause goes. `no list for this scope`, `rules not removed`, a result that is no incognito window with a tab, a failed write of the copy's key, a link change during the op, and a failed `job_cookies` end the job `failed` with `browser_error`, as a failure of the agent browser, with `ended_at` the time of the failure, and `started_at` the window's open, or the time of the failure when no window opened."},
  {"file": "C13", "why": "the kinds of v1: the new item of the order at the job's end, with job_end and its retry (the job window design, 3: M1)", "old": "", "text": "The order at the job's end. C11's rule finds Chrome's copy of a download through its Chrome item, and a private context's items go when its last window closes. So at the end of each job that opened a job window, also after an error: (1) the capture ends; (2) the job cancels each download of its tabs that is not finished (C10's `downloads.cancel`, at most `CANCEL_WAIT_MS`, 3 s), and the model's handling of each download of the job's tabs ends, with C11's removal of Chrome's copy or its log line; (3) only then the service sends C4's `job_end`. A `job_end` that came first would leave the PDF in the downloads folder. `job_end` first cancels each incognito download that is still in progress, then closes each job tab (each tab of a job window, each job popup), and Chrome drops the private context with its cookies, storage and cache. The service sends `job_end` once more after 500 ms when it fails, at most 20 s in all. The job's caller waits only 10 s for `job_cookies` and `job_end`: so the service sends neither while its own import to that Chrome runs, and its wait starts at the import's end. The job's scope then ends (C4's rule 2, `end_scope`). A link change and the receiver's start end a job window too."},
  {"file": "C13", "why": "the kinds of v1: the new item of a job_end that fails: after 20 s the lock goes, the left window, the operator's text (the job window design, 4: M2)", "old": "", "text": "A `job_end` that fails. After 20 s of failures the service logs it, keeps the window as a left job window, releases the one private window, and sends `job_end` again every 30 s until the wait ends. The next act window, fetch window or job window ends a left job window before it opens. While the left window stays, `operator_text` and `agent_text` of `jobs_get` get \"A triggered job's private window did not close in the agent Chrome (<why>). The service tries again every 30 s; a stop and a start of the agent browser end it; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold.\", and later jobs wait `private_window` under that sentence. The wait ends at the first `job_end` answer `{\"closed\":<n>}` (also 0), at the next act, fetch or job window's open that ended the left window, at the receiver's start (its sweep), or at the Chrome's end. The job's own end state does not change: its script decided it."},
  {"file": "C13", "why": "the kinds of v1: one job's script at a time also waits for the last job's job_end (the job window design, 4)", "old": "One job's script at a time: the next job starts only after the last job's script ended (its tab closed, its scope ended), or 30 s after the last job's end; until then it waits `one_at_a_time`.", "text": "One job's script at a time: the next job starts only after the last job's script ended (its tab closed, its scope ended), or 30 s after the last job's end, and only after the last job's `job_end` answered or failed for 20 s (the order at the job's end, above); until then it waits `one_at_a_time`."},
  {"file": "C13", "why": "the kinds of v1: the copies at the job's end: Chrome's copy before job_end, no item in the default list, and the crash limit (the job window design, 3)", "old": "The copies at the job's end. At each end state of a job that opened a tab, the service removes Chrome's own copy of the job's download from the agent profile's downloads folder by the rule that removes that copy for a remote scope's download (C11, the MCP's output folder), keeps no entry of the job's tab in History's `urls` table of the agent profile, and removes Chrome's session files and HTTP cache of the agent profile once no Chrome runs on it (O25). The job's item in Chrome's download list stays: no op of C10 removes it. What can stay too: C11's rule removes nothing when the service finds no item that it can tie to the download, when another item has the download's URL, or when the search fails; and after a crash or a stop of the service during the job, the service's next start has no download item to find. In these cases Chrome's copy of the file stays in the agent profile as well. Nothing of this file removes the item or such a copy: they stay until the operator removes them.", "text": "The copies at the job's end. At each end state of a job that opened a job window, the service removes Chrome's own copy of the job's download from the agent profile's downloads folder by the rule that removes that copy for a remote scope's download (C11, the MCP's output folder), before its `job_end` (the order at the job's end, above). The job's pages leave no entry in History, `Favicons`, `Sessions/` or the HTTP cache of the agent profile, and the job's download item lives only in the private context's download list, so it goes with the context at `job_end` (O25). What can stay: C11's rule removes nothing when the service finds no item that it can tie to the download, when another item has the download's URL, or when the search fails; and after a crash (of Chrome or of the service) or a stop of the service during the job, a `.crdownload` or a finished copy can stay in the downloads folder with no item that ties it to the job. In these cases Chrome's copy of the file stays in the agent profile. Nothing of this file removes such a copy: it stays until the operator removes it."},
  {"file": "C13", "why": "the jobs profile: the write of history.saving_disabled stays; browser_restart goes; no new mark, a left mark still removes; no agent's act or fetch waits for its job window (the job window design, 4; the lead's decision 1)", "old": "So `browser_restart` concerns only the Chrome of the profile `jobs`, which no agent uses: no agent's tab can hold it. The mark of its session files and HTTP cache is `<state>/sessions-mark-jobs.json`, and their removal concerns only the profile `jobs` (C12, the jobs profile).", "text": "The service writes no new mark of the session files and HTTP cache of the profile `jobs`; a mark `<state>/sessions-mark-jobs.json` that an earlier service left still removes them, and that removal concerns only the profile `jobs` (C12, the jobs profile). The job window is a private window of the Chrome of the profile `jobs`, so no agent's sign-in act or PageFetch waits for it (C11, the one private window)."},
  {"file": "C13", "why": "the jobs profile: the copies at the job's end concern its downloads folder only (the job window design, 3)", "old": "The copies at the job's end (the kinds of v1, above) concern the downloads folder and History of the profile `jobs`.", "text": "The copies at the job's end (the kinds of v1, above) concern the downloads folder of the profile `jobs`."},
  {"file": "C13", "why": "the jobs profile on the Mac: the write of history.saving_disabled stays, a left mark only, and the incognito access from the agent template (the job window design, 4 and 5; the lead's decision 1)", "old": "the rule of its session files and HTTP cache, and its share of the cap.", "text": "the rule of a left mark of its session files and HTTP cache, the receiver's incognito access from the agent template (its set-up waits for `incognito` `true`: C12), and its share of the cap."},
  {"file": "C13", "why": "the vectors: the queue cases of the new reasons in place of browser_restart (the job window design, 3)", "old": "`browser_held`, `browser_starting` and `browser_restart`.", "text": "`browser_held`, `browser_starting`, `extension_update`, `incognito_access` and `private_window`."},
  {"file": "C13", "why": "O30: the job window on a Mac, minimized with no focus, and the one unattended measurement before any job uses it (the job window design, 4, D1)", "old": "a measurement that this start shows no window, before the live run on that box |", "text": "a measurement that this start shows no window, before the live run on that box. The job window on a Mac opens with `state` `minimized` and `focused` `false` (the job window design, D1: the manager, in the operator's name, 2026-12-08); one unattended measurement on the Mac Studio, through the manager and with no operator step, comes before any job uses it: no window in front, no focus change and what the Dock shows, at the window's open, a navigation in it, a `window.open` popup from its tab, a download from the minimized window and a close of the window during a download |"},
  {"file": "C13", "why": "O25: the job window in place of the history write, the session mark and browser_restart; the one-time erase of the left download items; the favicon limit (the job window design, 3, 6, D2, D5)", "old": "No C10 change. With `--triggered-jobs` the service writes `history.saving_disabled` `true` into the agent profile's `Preferences` before each start of Chrome, so Chrome saves no history of any tab of that profile (measured on Chromium 156, in History's `urls` table only, not the list of recently closed tabs: a tab's `Page.resetNavigationHistory` alone leaves its visit there); the job's tab gets `Page.resetNavigationHistory` before its close, and a job of a kind with sites runs only on a Chrome that the service started with the pref written (`browser_restart`). Chrome's copy goes by C11's rule. The job's download item, and what C11's rule leaves, stay until the operator removes them. Chrome's session files (`Default/Sessions/`) keep each tab's links, also with history saving off and after the tab's `Page.resetNavigationHistory` and close (the first live run, 2026-12-07: 13 copies of the job's link in one file after the agent Chrome's stop). So before a job's tab opens the service writes a mark into its state folder, and a mark that it cannot write fails the job. While the mark is there the service removes the files of that folder, then the mark, at each end of that profile's Chrome, before each start of a Chrome on it and at its own start, and never while a process runs on that profile (C12, the agent profile's session files). The lost restore of the agent tabs and the loss of the profile's whole HTTP cache after such a stop are accepted. Not measured: the list of recently closed tabs. Chrome's HTTP cache (`Default/Cache/Cache_Data/` of the profile: its keys hold the top frame's site and each request's full URL, and its `index-dir/` keeps the 64-bit hashes of those keys) also keeps the job's link, also with `Network.setCacheDisabled` on the job's sessions: that call only bypasses the cache's reads (measured on Chromium 156, 2026-12-07: the same 6 entries with the call and without it). So the same mark also removes each regular file of that folder and of its `index-dir/`, at the same moments and by the same rule (C12, the agent profile's session files and HTTP cache); a folder that fails does not stop the removal in the other folders. `--disk-cache-dir` is a refused switch of `chrome_args` (C12), so the cache stays in the profile. Not measured: the Mac's cache backend, and a real site's own stores in the profile (its service worker's CacheStorage, IndexedDB, Local Storage, the Code Cache).", "text": "The job window (the kinds of v1; the job window design, 2026-12-08). A job's pages run in a private window, and Chrome keeps no history row, no downloads row, no favicon, no session entry and no disk cache of a private window: its download items, HTTP cache, site storage and recently closed tabs stay in memory and go with the private context at `job_end` (not measured yet: the Linux harness test, with history saving on in the shared agent profile, and the re-check run must find 0 rows in History's `urls`, `downloads` and `downloads_url_chains`, and no hit in `Favicons`, `Sessions/` and `Cache/Cache_Data/`; in the profile `jobs`, which keeps its write, 0 rows proves nothing). The service writes no `history.saving_disabled` into the shared agent profile and no new session mark. `browser_restart` is gone, and no removal of a job's traces waits for a moment with no client. Only `extension_update` (once after a new pin) and, on Linux, `incognito_access` of an adopted Chrome wait for the agent Chrome's next start, which an open client connection delays until the stop by use or the operator's stop and start. Chrome's copy goes by C11's rule before `job_end` (the order at the job's end). What C11's rule leaves, and a `.crdownload` or a finished copy after a crash, stay until the operator removes them. Before the job window (the first live run, 2026-12-07) a job's tab left its link in Chrome's session files (`Default/Sessions/`) and HTTP cache (`Default/Cache/Cache_Data/`), also with history saving off, and its download item in History's `downloads` rows; a mark that an earlier service left still removes those session files and that HTTP cache at the agent Chrome's next end, while no Chrome runs (C12, the agent profile's session files and HTTP cache). At its first `ready` of a Chrome whose receiver has the feature `job`, the service erases each download item of the default context whose start falls in the time of a job of its store (from `started_at` to `ended_at`) and whose `referrer` host is on that job's kind's sites, by C10's `downloads.erase`, and logs the count only. It erases only an item whose file is gone (the search's `exists` false). When it is done, it writes the profile's name into `<state>/jobs-items-erased` (mode 0600), so it runs once for each profile that ran jobs. A job whose store record the purge removed gets no erase: its item stays. A limit: the erase can also erase an agent's own download item of the kind's sites (for `linkedin.profile-pdf` a `linkedin.com` item) that started during a job: the item only, not the file. The favicon rows of a job's page from before the job window stay, a stated limit: no Chrome view lists a page with no history row."},
  {"file": "C13", "why": "O25: with repo profiles the service still writes history.saving_disabled into the profile jobs, and the job window is a private window of its Chrome (the job window design, 4; the lead's decision 1; the daemon lead's M4)", "old": "With C12's repo profiles the write goes only into the profile `jobs` (the jobs profile).", "text": "With C12's repo profiles the service still writes `history.saving_disabled` into the profile `jobs` (the jobs profile), and the job window is a private window of that profile's Chrome."},
  {"file": "C13", "why": "the read jobs_get, state: the sentences of the waits and of a left job window keep the state ready, in operator_text and agent_text (the daemon lead's M3)", "old": "`ready`, or `failed closed` (the store's checks failed, or a write of the store failed), with an agent's text and an operator's text, as C12's `status`.", "text": "`ready`, or `failed closed` (the store's checks failed, or a write of the store failed), with an agent's text and an operator's text, as C12's `status`. The sentences of `extension_update` and `incognito_access` (the wait reasons, above) and of a left job window (the kinds of v1, above) are such texts. While one of these sentences applies, `jobs_get` keeps `state` `ready`, and its `operator_text` and `agent_text` are that sentence in place of \"Triggered jobs are ready.\" (more than one: in the order of the wait reasons, one space apart)."},
  {"file": "C13", "why": "the events of the additions: the new row of jobs_waiting, which the daemon maps to a Needs You item (the daemon lead's S8; the lead's choice)", "old": "", "text": "| `jobs_waiting` | `reason` (`extension_update` or `incognito_access`: the first of the two, in the order of the wait reasons, that a queued job waits for now; `null` when no queued job waits for either), `operator_text` (that reason's sentence, as the wait reasons give it; `null` with a `null` `reason`), `at` (the time of the change); the service sends it when such a wait begins or its reason changes (also at each connect of the daemon while a reason holds) and with `reason` `null` when the wait ends; the daemon puts one item on the Needs You list while `reason` is not `null` and takes it away at `null` |"},
  {"file": "C13", "why": "the additions to C12, the hello: the feature triggered_jobs with the events below (the daemon lead's S8)", "old": "(the service serves the jobs path, the requests and the event below).", "text": "(the service serves the jobs path, the requests and the events below)."},
  {"file": "C13", "why": "the vectors: a jobs_get answer with each new sentence, and jobs_waiting with each reason and its null end (the daemon lead's S6 and S8)", "old": "the effect of a C12 `config` and of a Stop on the jobs, and the events.", "text": "the effect of a C12 `config` and of a Stop on the jobs, and the events (also `jobs_waiting` with each of its two reasons and with `reason` `null`), and a `jobs_get` answer with each sentence of `extension_update`, `incognito_access` and a left job window, with `state` `ready`."},
];
const JOB_WINDOW_AFTER: [string, number][] = [
  ["With C12's repo profiles the jobs run in the profile `jobs` (the jobs profile, below).", 4],
  ["A link change and the receiver's start end a job window too.", 5],
  ["| `jobs_paused` | `job_kind`, `code` (a stop code, or `paused_on_box`), `at` (the time of the pause), `by` (`null` for a stop code, else the provenance of the `jobs_pause`: for the daemon, never for the caller, who sees only `paused_on_box`); the daemon puts one item on the Needs You list for a stop code and one notice line for an agent's pause |", 16],
];
// C12's pair of the job window (test/contracts-c12.test.ts, JOB_WINDOW) that the C12 texts pinned in this file hold.
const JOB_WINDOW_C12: { old: string; text: string }[] = [
  {"old": "adds requests, an event and a hello feature to this door.", "text": "adds requests, events and a hello feature to this door."},
];
/** The words of the three new wait reasons and of a left job window, as the job window design gives them. */
const JOB_WINDOW_WORDS = {
  extension_update: "Triggered jobs wait: the running agent Chrome has an older agent extension with no job window; the agent Chrome's next start loads the new one (a stop and a start of the agent browser give it now; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold).",
  incognito_access: "Triggered jobs wait: the agent extension lacks incognito access in the agent Chrome.",
  private_window: "Another private window is open in the agent browser: a sign-in act, a PageFetch, a card payment (it holds the window until the operator answers it), or the operator's own private window.",
  left: "A triggered job's private window did not close in the agent Chrome (<why>). The service tries again every 30 s; a stop and a start of the agent browser end it; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold.",
} as const;

/** A text of an earlier part as it is now: each old text of TRAVEL, then of JOB_WINDOW (and JOB_WINDOW_C12), reads as its new text. */
const jobWindowNow = (t: string) => jobWindowMacNow([...JOB_WINDOW, ...JOB_WINDOW_C12].filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), travelNow(t)));
/** The text of JOB_WINDOW whose place starts with these words. */
const jobWindowText = (why: string) => jobWindowMacNow(JOB_WINDOW.find((e) => e.why.startsWith(why))!.text);
/** The vectors' wait reasons in C13's order of the job window: no browser_restart, extension_update and incognito_access
 * right before one_at_a_time, and private_window last, each of unknown end. Vectors that hold them already stay. */
function jobWindowReasons(list: { reason: string; end: string }[]) {
  if (list.some((r) => r.reason === "private_window")) return list;
  const out = list.filter((r) => r.reason !== "browser_restart");
  out.splice(out.findIndex((r) => r.reason === "one_at_a_time"), 0, { reason: "extension_update", end: "unknown" }, { reason: "incognito_access", end: "unknown" });
  return [...out, { reason: "private_window", end: "unknown" }];
}

test("the job window: C13 says each text of JOB_WINDOW exactly, each new item in its place, and no replaced text; no board ID", () => {
  assert.equal(JOB_WINDOW.length, 19);
  for (const e of JOB_WINDOW) {
    assert.ok(says(C13, jobWindowMacNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  for (const [end, at] of JOB_WINDOW_AFTER) {
    const text = jobWindowMacNow(JOB_WINDOW[at].text);
    assert.ok(flat(C13).includes(`${flat(end)}${text.startsWith("|") ? " " : " - "}${text}`), `right after its item or row: ${JOB_WINDOW[at].why}`);
  }
  assert.ok(!JOB_WINDOW.some((e) => e.text.includes("<open point")) && !C13.includes("<open point"), "each open point has the lead's answer");
  assert.doesNotMatch(JSON.stringify(JOB_WINDOW), TRAVEL_BOARD_ID);
  for (const e of JOB_WINDOW_C12) assert.ok(says(C12, e.text) && !says(C12, e.old), `C12 says it: ${e.text.slice(0, 80)}`);
});

test("the job window: the wait reasons in the design's order with their words, only for the kinds that need the agent browser; no browser_restart, and the history write only into the profile jobs", () => {
  const reasons = rows(C13, "| Reason | End | When |");
  assert.deepEqual(reasons.map((c) => spans(c[0])[0]), ["kind_paused", "operator_hold", "browser_off", "gates_unknown", "battery", "quiet_window", "browser_held", "browser_starting", "extension_update", "incognito_access", "one_at_a_time", "private_window"]);
  assert.deepEqual(reasons.map((c) => spans(c[0])[0]), jobWindowReasons(REASONS).map((r) => r.reason), "the vectors, read in this order");
  const when = new Map(reasons.map((c) => [spans(c[0])[0], c]));
  for (const r of ["extension_update", "incognito_access", "private_window"] as const) {
    assert.equal(when.get(r)![1], "unknown", r);
    assert.ok(says(when.get(r)![2], `"${JOB_WINDOW_WORDS[r]}"`), `${r}: its words`);
  }
  assert.ok(says(when.get("incognito_access")![2], `"${JOB_WINDOW_WORDS.incognito_access}" with the access check's step (on a Mac: the operator's switch 'Allow in Incognito'; on Linux: the service's next start of the agent Chrome gives it).`));
  for (const r of ["extension_update", "incognito_access"] as const) {
    assert.ok(says(when.get(r)![2], "No job ends because of it: the queue goes on when its cause goes."), r);
    assert.ok(when.get(r)![2].startsWith("The job's kind needs the agent browser, and ")
      && says(when.get(r)![2], "It holds only the kinds that need the agent browser, as `browser_held` does: a job of `test.sample-pdf` is not held by it."), `${r}: only the kinds that need the agent browser`);
    assert.ok(says(when.get(r)![2], "It is no entry of `gates` (`box.gates`, and `gates` of `jobs_get`), and the kind's state stays `open`."), `${r}: no gate entry, the kind open`);
    assert.ok(says(when.get(r)![2], `\`operator_text\` and \`agent_text\` of \`jobs_get\` get "${JOB_WINDOW_WORDS[r]}"`), `${r}: both texts`);
  }
  assert.ok(says(when.get("private_window")![2], "the service tries again at most every 5 s; or a job window that a failed `job_end` left stays."));
  assert.ok(says(when.get("private_window")![2], "the service holds the one private window for a sign-in act, a PageFetch or a card payment, or a sign-in act or a card payment waits for it, or an earlier PageFetch asked first (C11's order);"), "private_window: C11's order");
  const state = part(ADD, "The data of the read `jobs_get`.");
  assert.ok(says(state, "While one of these sentences applies, `jobs_get` keeps `state` `ready`, and its `operator_text` and `agent_text` are that sentence in place of \"Triggered jobs are ready.\" (more than one: in the order of the wait reasons, one space apart)."), "the shape of the texts");
  assert.equal(flat(C13).split("browser_restart").length, 2, "browser_restart only where O25 says that it is gone");
  assert.ok(says(C13, "`browser_restart` is gone, and no removal of a job's traces waits for a moment with no client. Only `extension_update` (once after a new pin) and, on Linux, `incognito_access` of an adopted Chrome wait for the agent Chrome's next start"));
  assert.ok(says(C13, "in the profile `jobs`, which keeps its write, 0 rows proves nothing)") && says(C13, "A limit: the erase can also erase an agent's own download item of the kind's sites"), "O25: what the tests prove, and the erase's limit");
  for (const s of ["into the agent profile's `Preferences` before each start of Chrome", "the pref written"]) assert.ok(!says(C13, s), s);
  // The lead's decision: the profile jobs keeps its write of history.saving_disabled, which the job window makes harmless.
  assert.ok(says(part(C13, JOBS_PROFILE_HEADING), "The history (O25). The service writes `history.saving_disabled` `true` only into the `Preferences` of the profile `jobs`, before each start of its Chrome;"));
  assert.ok(says(C13, "The service writes no session mark for a job and no `history.saving_disabled` into the shared profile (C12)"));
});

test("the job window: the window's open, the job queued until it opens, the order at the job's end, a job_end that fails, and one job at a time until job_end", () => {
  const kinds = part(C13, "The kinds of v1.");
  const open = jobWindowText("the kinds of v1: the history item goes");
  for (const s of ["The job stays `queued` until its window opens: it becomes `running` (its `started_at`) at the window's open, after the agent browser's start for it.",
    "No job runs in a window of the default context.", "the job waits `private_window`, and the service tries again at most every 5 s.", "the job waits `incognito_access`.",
    "the job waits `extension_update`.", "No job ends because of these three waits: the queue goes on when their cause goes.",
    "and a failed `job_cookies` end the job `failed` with `browser_error`", "(C4's `job_cookies`), before the job's navigation.",
    "with `ended_at` the time of the failure, and `started_at` the window's open, or the time of the failure when no window opened."]) assert.ok(open.includes(flat(s)), s);
  const end = jobWindowText("the kinds of v1: the new item of the order at the job's end");
  const steps = ["(1) the capture ends;", "(2) the job cancels each download of its tabs that is not finished", "with C11's removal of Chrome's copy or its log line;", "(3) only then the service sends C4's `job_end`."].map((s) => end.indexOf(s));
  assert.ok(steps.every((at, i) => at >= 0 && (i === 0 || at > steps[i - 1])), "the order at the job's end");
  assert.ok(end.includes("The service sends `job_end` once more after 500 ms when it fails, at most 20 s in all."));
  const failed = jobWindowText("the kinds of v1: the new item of a job_end that fails");
  for (const s of ["After 20 s of failures the service logs it, keeps the window as a left job window, releases the one private window, and sends `job_end` again every 30 s until the wait ends.",
    "The wait ends at the first `job_end` answer `{\"closed\":<n>}` (also 0), at the next act, fetch or job window's open that ended the left window, at the receiver's start (its sweep), or at the Chrome's end.",
    `"${JOB_WINDOW_WORDS.left}", and later jobs wait \`private_window\` under that sentence.`, "The job's own end state does not change: its script decided it."]) assert.ok(failed.includes(flat(s)), s);
  assert.ok(says(kinds, "and only after the last job's `job_end` answered or failed for 20 s (the order at the job's end, above); until then it waits `one_at_a_time`."));
  for (const s of [open, end, failed]) assert.ok(says(kinds, s), s.slice(0, 80));
  // The lead's decision: only job_end closes the job window and its first tab; the job may still close a popup tab.
  assert.ok(says(kinds, "Only `job_end` closes the job window and its first tab, the job's tab, with each tab that is still open, at the job's end (the order at the job's end, below); the job may still close a popup tab of the job's tab"));
  assert.ok(says(kinds, "when one of them fails, the job closes that tab."), "the rule of a popup whose Fetch or auto-attach failed stays");
});

// The daemon lead's review of the receiver (its OK with no re-check): the job's 10 s waits behind the service's import, and
// the one-time erase only of an item whose file is gone.
const JOB_WINDOW_RECEIVER_REVIEW = [
  "The job's caller waits only 10 s for `job_cookies` and `job_end`: so the service sends neither while its own import to that Chrome runs, and its wait starts at the import's end.",
  "It erases only an item whose file is gone (the search's `exists` false).",
];

test("the job window after the daemon lead's review of the receiver: the job's waits start at the end of the service's import (in the order at the job's end), and the one-time erase takes only an item whose file is gone (in O25)", () => {
  const [imp, gone] = JOB_WINDOW_RECEIVER_REVIEW;
  const end = jobWindowText("the kinds of v1: the new item of the order at the job's end");
  assert.ok(end.includes(`at most 20 s in all. ${imp} The job's scope then ends`), "the import's sentence, right after job_end's tries");
  assert.ok(says(part(C13, "The kinds of v1."), end));
  const o25 = rows(C13, "| # | Who decided | Point | The decision |").find((c) => c[0] === "O25")![3];
  assert.ok(says(o25, `by C10's \`downloads.erase\`, and logs the count only. ${gone} When it is done`), "the erase's sentence, in O25");
  assert.doesNotMatch(JSON.stringify(JOB_WINDOW_RECEIVER_REVIEW), TRAVEL_BOARD_ID);
});

test("the job window: the event jobs_waiting, its fields, when the service sends it, and the hello's events", () => {
  const ev = table(ADD, "| Event | Fields |");
  const cell = ev.get("jobs_waiting")![0];
  assert.deepEqual(cell.split(/, (?![^(]*\))/).map((p) => spans(p)[0]), ["reason", "operator_text", "at"]);
  for (const s of ["`reason` (`extension_update` or `incognito_access`: the first of the two, in the order of the wait reasons, that a queued job waits for now; `null` when no queued job waits for either)",
    "the service sends it when such a wait begins or its reason changes (also at each connect of the daemon while a reason holds) and with `reason` `null` when the wait ends",
    "the daemon puts one item on the Needs You list while `reason` is not `null` and takes it away at `null`"]) assert.ok(says(cell, s), s);
  assert.ok(says(C13, "the service serves the jobs path, the requests and the events below"), "the hello names the events");
  assert.ok(says(C13, "the events (also `jobs_waiting` with each of its two reasons and with `reason` `null`), and a `jobs_get` answer with each sentence of `extension_update`, `incognito_access` and a left job window, with `state` `ready`."), "the vectors' text");
});

// ---- The job window on a Mac (the job window design, section 12: the Mac measurement and its fix) ----
// Each changed or new text of C13, exactly; each old text that the new one does not hold is gone. A row with no old is a
// new row or paragraph, and JOB_WINDOW_MAC_AFTER gives the end of the row right before it. The vectors and the engine's
// vocabulary follow with the build; until then jobWindowMacFailures reads the vectors' failure codes with the two new
// codes of the Mac after browser_error.
const JOB_WINDOW_MAC: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the two boxes: the fallback box's job window on a Mac opens minimized with no focus, as C11 gives it (the job window design, 12)", "old": "which on a Mac opens with `state` `minimized` and `focused` `false` (the kinds of v1), and while the agent browser starts for it the job waits `browser_starting`.", "text": "which on a Mac opens minimized with no focus (the kinds of v1), and while the agent browser starts for it the job waits `browser_starting`."},
  {"file": "C13", "why": "the kinds of v1: the job window's create on each box, as C11's job window on the Mac gives it (the job window design, 12)", "old": "(C11, the job window: C10's `windows.create` with the mark `job`, `focused` `false`, and on a Mac `state` `minimized`)", "text": "(C11, the job window: C10's `windows.create` with the mark `job`, on Linux with `focused` `false`, and on a Mac minimized with no focus, as C11's job window on the Mac gives it)"},
  {"file": "C13", "why": "the kinds of v1: on a Mac the receiver 0.3.25, the two codes, the tab for a page's new window and the page script's limit; Linux unchanged (the job window design, 12)", "old": "`started_at` the window's open, or the time of the failure when no window opened.", "text": "`started_at` the window's open, or the time of the failure when no window opened. On a Mac (C11, the job window on the Mac and the job page's new windows on the Mac, from receiver 0.3.25): a receiver before 0.3.25 counts as one with no feature `job`, so the job waits `extension_update`; the receiver's answer `job window not minimized` ends the job `failed` with `window_not_minimized`; a use of a page's new window that C11's page script does not support (its queued entry `unsupported`, a URL of a scheme that C11 refuses for a page's new window, or one tab more than C11's limit of a job's new windows) ends the job `failed` with `popup_not_supported` at once, with no wait for `download_timeout`; and a tab that the relay opens for a page's new window is a tab that the job's tab opened (the capture, below). A stated limit: the job's pages run with C11's page script, so a page can tell that its `window.open`, `window.focus` and `requestFullscreen` changed and that its window has one more property (the queue's, which no enumeration lists), and a new page of the job has no `window.opener`. On Linux none of this applies."},
  {"file": "C13", "why": "the capture: on a Mac the relay's tab for a page's new window is a tab that the job's tab opened; Linux unchanged (the job window design, 12)", "old": "the job's scope (C5; a popup takes its opener's scope, C10).", "text": "the job's scope (C5; a popup takes its opener's scope, C10). On a Mac a tab that the relay opens for a page's new window (C11, the job page's new windows on the Mac) is such a tab: the relay shows it to the job's connection with the tab of the page's call as its `openerId`, attached and held before its navigation, so these rules hold for it as they are. On Linux a page's popup stays the tab that Chrome opens."},
  {"file": "C13", "why": "the failure codes: the new row window_not_minimized (the job window design, 12)", "old": "", "text": "| `window_not_minimized` | no | On a Mac the job window did not end minimized: the receiver answered `job window not minimized` (C11, the job window on the Mac) | Retry later with a new `client_ref`; tell the agentwatch team |"},
  {"file": "C13", "why": "the failure codes: the new row popup_not_supported (the job window design, 12)", "old": "", "text": "| `popup_not_supported` | no | On a Mac a page of the job used its new window in a way that C11's page script does not support (C11, the job page's new windows on the Mac) | Retry later with a new `client_ref`; tell the agentwatch team |"},
  {"file": "C13", "why": "the failure codes: agentwatch's page and agentwatch jobs show the two codes at the pin of receiver 0.3.25 (the job window design, 12)", "old": "", "text": "The two codes of the Mac come with receiver 0.3.25 (C11). agentwatch's \"Triggered jobs\" page and `agentwatch jobs` show them with their meaning, at the pin that carries that receiver."},
  {"file": "C13", "why": "O30: the job window on a Mac opens minimized with no focus (D1), as C11 gives it (the job window design, 12)", "old": "The job window on a Mac opens with `state` `minimized` and `focused` `false` (the job window design, D1: the manager, in the operator's name, 2026-12-08);", "text": "The job window on a Mac opens minimized with no focus (the job window design, D1: the manager, in the operator's name, 2026-12-08);"},
  {"file": "C13", "why": "O30: the first Mac run, its causes and the fix; the next run with the LinkedIn Save to PDF through the page script (the job window design, 12)", "old": "a download from the minimized window and a close of the window during a download |", "text": "a download from the minimized window and a close of the window during a download. The first run (2026-12-09, Google Chrome 158) found the window normal on the screen and a `window.open` popup in front; the job window design's section 12 gives the causes in Chromium's code and the fix (C11, the job window on the Mac and the job page's new windows on the Mac). The next unattended Mac run (the harness, with no sign-in) checks the fix; the LinkedIn Save to PDF with C11's page script runs in the re-check with the real service after it (the job window design, section 8), before any job uses the job window on a Mac |"}
];
const JOB_WINDOW_MAC_AFTER: [string, number][] = [
  ["| `browser_error` | no | The agent browser failed during the job, did not start for it, or stopped with the service | Retry later with a new `client_ref` |", 4],
];
/** A text of the job window as the Mac's fix changed it: each old text of JOB_WINDOW_MAC reads as its new text. */
const jobWindowMacNow = (t: string) => jobDownloadNow(JOB_WINDOW_MAC.filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t)));
/** The vectors' failure codes with the two codes of the Mac after browser_error; vectors that hold them already stay. */
function jobWindowMacFailures(list: { code: string; pauses: boolean }[]) {
  if (list.some((f) => f.code === "window_not_minimized")) return list;
  return [...list, { code: "window_not_minimized", pauses: false }, { code: "popup_not_supported", pauses: false }];
}

test("the job window on a Mac: C13 says each text of JOB_WINDOW_MAC exactly, each new row in its place, and no replaced text; no board ID", () => {
  assert.equal(JOB_WINDOW_MAC.length, 9);
  for (const e of JOB_WINDOW_MAC) {
    assert.ok(says(C13, jobDownloadLinkNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  for (const [end, at] of JOB_WINDOW_MAC_AFTER) assert.ok(flat(C13).includes(`${flat(end)} ${flat(JOB_WINDOW_MAC[at].text)} ${flat(JOB_WINDOW_MAC[at + 1].text)} ${flat(JOB_WINDOW_MAC[at + 2].text)}`), "the two rows right after browser_error, then the paragraph");
  assert.doesNotMatch(JSON.stringify(JOB_WINDOW_MAC), TRAVEL_BOARD_ID);
});

test("the job window on a Mac: the two codes and their place, the receiver 0.3.25, the relay's tab as a tab that the job's tab opened, the limit, and Linux unchanged", () => {
  const f = table(C13, "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |");
  for (const c of ["window_not_minimized", "popup_not_supported"]) {
    assert.equal(f.get(c)![0], "no", `${c} does not pause the kind`);
    assert.ok(f.get(c)![2].startsWith("Retry later with a new `client_ref`"), `${c}: retry later`);
  }
  assert.ok(says(f.get("window_not_minimized")![1], "the receiver answered `job window not minimized`"));
  const kinds = part(C13, "The kinds of v1.");
  for (const s of ["a receiver before 0.3.25 counts as one with no feature `job`, so the job waits `extension_update`;",
    "the receiver's answer `job window not minimized` ends the job `failed` with `window_not_minimized`;",
    "ends the job `failed` with `popup_not_supported` at once, with no wait for `download_timeout`;",
    "and a new page of the job has no `window.opener`. On Linux none of this applies.",
    "the relay shows it to the job's connection with the tab of the page's call as its `openerId`, attached and held before its navigation, so these rules hold for it as they are."]) assert.ok(says(kinds, s), s);
  assert.ok(!says(C13, "`focused` `false`, and on a Mac `state` `minimized`") && !says(C13, "opens with `state` `minimized` and `focused` `false`"), "no old shape of the Mac's window");
});

// ---- A job's download from the network (the job window design, section 12: the second Mac measurement) ----
// In a private window Chrome asks where to save each download, so the job takes its file at its Fetch hold and fails the
// request. Each changed or new text of C13, exactly; each old text that the new one does not hold is gone. A row with no
// old is a new paragraph or row. The vectors and the engine's vocabulary follow with the build; until then
// jobDownloadFailures reads the vectors' failure codes with download_not_held right after download_timeout.
const JOB_DOWNLOAD: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the capture: it takes the first download that comes to its hold (the job window design, 12)", "old": "The capture takes the first download that begins after the press", "text": "The capture takes the first download that comes to its hold after the press (the job's download from the network, below)"},
  {"file": "C13", "why": "the capture: one download per job; each other one is failed at the hold, or cancelled when Chrome started it (the job window design, 12)", "old": "is cancelled at once, and the service log gets one line for each", "text": "is failed at its hold with no read, or cancelled at once when Chrome started it (the job's download from the network, below), and the service log gets one line for each"},
  {"file": "C13", "why": "the kinds of v1: the new paragraph of the job's download from the network: the hold of the job's own tabs, a download response, the read and the fail, the name, the limit, a download that did not pass the hold, the limits; Linux and the Mac alike (the job window design, 12)", "old": "", "text": "The job's download from the network (the job window design, section 12; C11, a job's download). In a private window Chrome asks where to save each download, and on a Mac its Save panel brings the minimized job window on the screen (C11). So the job's file never becomes a download of Chrome: from the attach of the job's tab and of each tab that it opened to that tab's close, the job's `Fetch` holds the response of each Document request of the tab's frames at its response stage, for the job's own tabs only (no other request type, never a tab of another scope), and each such response that is no download goes on at once (`Fetch.continueRequest`), as a redirect hop does. A download response is one that Chrome would save by its own rule for a navigation (`NavigationURLLoaderImpl`: `download_utils::MustDownload`, or a type that `blink::IsSupportedMimeType` does not know and no plugin takes), with a status that Chrome saves (200, 201, 202, 203 or 206: `HandleSuccessfulServerResponse`, `components/download/internal/common/download_utils.cc`), and: a `Content-Disposition` whose type is `attachment` (any case); or a media type (the `Content-Type` without its parameters, any case) that Blink does not render by `IsSupportedMimeType` of `third_party/blink/common/mime_util/mime_util.cc` (tag `158.0.8127.108`), which the job follows with that file's own tables: the supported image types, the supported non-image types (for example `application/json`, `application/xml`, `application/rss+xml`, `application/atom+xml`, `application/xhtml+xml` and `image/svg+xml`), the JavaScript types, each `text/*` type but the unsupported text types (for example `text/csv`, `text/calendar`, `text/vcard`, `text/rtf` and `text/tab-separated-values`, which Chrome saves), and each `application/*+json` type are shown, and `application/pdf` is shown too (Chrome's PDF viewer takes it); or, while the capture runs, a type that the kind's capture names (below). For the media types of `media::IsSupportedMediaMimeType` the job counts each `audio/*` and `video/*` type as shown: a stated limit, as Chrome saves a media type that it cannot play. The capture takes such a response by the rules above, with its place from the paused request's session and `frameId`: the job reads its body with `Fetch.takeResponseBodyAsStream` and `IO.read` in parts of at most 1,048,576 bytes into a new file (mode 0600, never over a file) in the job's own folder (the folder of the job's tab, mode 0700, which goes at the tab's close), closes the stream (`IO.close`) and fails the request (`Fetch.failRequest` with `Aborted`), so Chrome starts no download and asks no path. The file's name comes from the response: `Content-Disposition`'s `filename*` (UTF-8) or `filename`, else the last segment of the URL's path, else `download`; the job keeps the part after the last `/` or `\\`, drops each control character and each of `:*?\"<>|`, drops leading dots and spaces, cuts the name to 200 bytes of UTF-8 at the end of a character, and takes `download` when nothing is left. The body's limit is the kind's result limit: a `Content-Length` above it, with no content encoding, reads no byte, and a stream stops at the part that passes it; the job then fails the request, removes its part of the file and ends `failed` with `file_too_large`. A read that fails (for example, Chrome ended the tab's session) ends the job `browser_error`. The read is inside the job's wait for the file and its limit of the whole job. The job's result, its tie to the job's tab and the capture's log lines stay as above. Each other response goes on at the hold, and Chrome decides: a response of another status with `Content-Disposition: attachment` becomes a download that Chrome interrupts at once (`HandleSuccessfulServerResponse`), and a response with no `Content-Type`, or one to which Chrome's sniffing gives another type than its header (for example `text/plain` with binary bytes), can become a download, as the hold reads only the header. A download that Chrome starts in a tab of the job all the same, from the tab's open to its close while the job runs (a `Page.downloadWillBegin` that no response at the hold explains), also each of these, did not pass the hold: the job cancels it at once (C10's `downloads.cancel`, as before) and ends `failed` with `download_not_held`. Chrome may still report a download of a response that the job took (a link with `download`: its `Page.downloadWillBegin` after the failed request, then its `Page.downloadProgress` `canceled` at once). A download of the URL of a response that the job took or failed in the last 2 s (first value), whose `Page.downloadProgress` says `canceled` within 1 s (first value) of its `Page.downloadWillBegin`, is that response's: the job still cancels it (C10's `downloads.cancel`): an echo after 1 s when Chrome has not cancelled it itself; every other download at once, and only its end code differs, as it ends the job with no `download_not_held`. Each other download, also one of that URL in those 2 s, ends the job `download_not_held`. Stated limits: a site can see that its request failed after its body went (for example, a tab that a page opened for the download stays open and blank, where Chrome closes a new tab whose first navigation is a download); and a download with no network response at the hold does not pass it, so it ends the job `download_not_held`: a `blob:` or `data:` URL, a file that a page's service worker gives (the worker answers the request), also one that a page starts from a user gesture through its service worker, and a file that a page writes itself. This holds on Linux and on the Mac alike."},
  {"file": "C13", "why": "the order at the job's end: a job_end that came first leaves only a copy of a download that did not pass the hold (the job window design, 12)", "old": "A `job_end` that came first would leave the PDF in the downloads folder.", "text": "A `job_end` that came first could leave Chrome's copy of a download that did not pass the job's hold in the downloads folder."},
  {"file": "C13", "why": "the copies at the job's end: Chrome's copy only of a download that did not pass the hold (the job window design, 12)", "old": "removes Chrome's own copy of the job's download from the agent profile's downloads folder", "text": "removes Chrome's own copy of a download of the job's tabs that did not pass the job's hold (the job's download from the network, above) from the agent profile's downloads folder"},
  {"file": "C13", "why": "linkedin.profile-pdf, step 5: its capture also takes a response of type application/pdf (the job window design, 12)", "old": "5. Click \"Save to PDF\" with the download capture. A menu", "text": "5. Click \"Save to PDF\" with the download capture; the capture also takes a response of type `application/pdf` (the job's download from the network). A menu"},
  {"file": "C13", "why": "linkedin.profile-pdf, step 6: download_not_held at once (the job window design, 12)", "old": "6. Wait for the file, at most 60 s, else `download_timeout`. The file", "text": "6. Wait for the file, at most 60 s, else `download_timeout`; a download that did not pass the job's hold: `download_not_held` at once. The file"},
  {"file": "C13", "why": "the failure codes: the new row download_not_held, right after download_timeout (the job window design, 12)", "old": "", "text": "| `download_not_held` | no | Chrome started a download in a tab of the job that did not pass the job's hold; in a private window Chrome then asks where to save it (C11, a job's download) | Retry later with a new `client_ref`; tell the agentwatch team |"},
  {"file": "C13", "why": "the failure codes: agentwatch's page and agentwatch jobs show download_not_held at the pin that takes a job's download from the network (the job window design, 12)", "old": "at the pin that carries that receiver.", "text": "at the pin that carries that receiver. The code `download_not_held` comes with the agent-browser pin that takes a job's download from the network (C11, a job's download): agentwatch's \"Triggered jobs\" page and `agentwatch jobs` show it with its meaning at that pin."},
];
const FAILURE_HEAD = "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |";
/** A text of an earlier part as this change makes it: each old text of JOB_DOWNLOAD reads as its new text. */
function jobDownloadNow(t: string): string {
  return jobDownloadLinkNow(JOB_DOWNLOAD.filter((e) => e.old).reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t)));
}
/** The failure codes with download_not_held right after download_timeout; a list that holds it already stays. */
function jobDownloadFailures(list: { code: string; pauses: boolean }[]) {
  if (list.some((f) => f.code === "download_not_held")) return list;
  const at = list.findIndex((f) => f.code === "download_timeout") + 1;
  return [...list.slice(0, at), { code: "download_not_held", pauses: false }, ...list.slice(at)];
}

test("a job's download from the network: C13 says each text of JOB_DOWNLOAD exactly, the paragraph and the row in their places, and no replaced text; no board ID", () => {
  assert.equal(JOB_DOWNLOAD.length, 9);
  for (const e of JOB_DOWNLOAD) {
    assert.ok(says(C13, jobDownloadLinkNow(e.text)), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    if (e.old && !flat(e.text).includes(flat(e.old))) assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  const para = jobDownloadLinkNow(JOB_DOWNLOAD[2].text), row = flat(JOB_DOWNLOAD[7].text);
  assert.ok(flat(C13).includes(`On Linux a page's popup stays the tab that Chrome opens. ${para} No retry inside the service: the caller decides each retry.`), "the paragraph after the capture's rules");
  assert.ok(flat(C13).includes(`| \`download_timeout\` | no | No file in 60 s | Retry later with a new \`client_ref\` | ${row} | \`file_invalid\``), "the row right after download_timeout");
  assert.equal(flat(C13).split("The job's download from the network (the job window design").length, 2, "one paragraph");
  assert.doesNotMatch(JSON.stringify(JOB_DOWNLOAD), TRAVEL_BOARD_ID);
});

test("a job's download from the network: the hold of the job's own tabs only, a download response by Chrome's own rule (its status, Blink's types, the media limit), the read and the fail, the name, the limit, what Chrome decides for the rest, download_not_held, the 2 s and 1 s of a taken URL with its cancel, the limits, and both boxes", () => {
  const para = flat(JOB_DOWNLOAD[2].text);
  for (const s of ["from the attach of the job's tab and of each tab that it opened to that tab's close, the job's `Fetch` holds the response of each Document request of the tab's frames at its response stage, for the job's own tabs only (no other request type, never a tab of another scope)",
    "each such response that is no download goes on at once (`Fetch.continueRequest`)",
    "a `Content-Disposition` whose type is `attachment` (any case)",
    "with a status that Chrome saves (200, 201, 202, 203 or 206: `HandleSuccessfulServerResponse`, `components/download/internal/common/download_utils.cc`)",
    "that Blink does not render by `IsSupportedMimeType` of `third_party/blink/common/mime_util/mime_util.cc` (tag `158.0.8127.108`), which the job follows with that file's own tables",
    "each `text/*` type but the unsupported text types (for example `text/csv`, `text/calendar`, `text/vcard`, `text/rtf` and `text/tab-separated-values`, which Chrome saves), and each `application/*+json` type are shown",
    "the job counts each `audio/*` and `video/*` type as shown: a stated limit, as Chrome saves a media type that it cannot play.",
    "a response of another status with `Content-Disposition: attachment` becomes a download that Chrome interrupts at once (`HandleSuccessfulServerResponse`)",
    "or one to which Chrome's sniffing gives another type than its header (for example `text/plain` with binary bytes), can become a download, as the hold reads only the header.",
    "the job reads its body with `Fetch.takeResponseBodyAsStream` and `IO.read` in parts of at most 1,048,576 bytes into a new file (mode 0600, never over a file) in the job's own folder",
    "closes the stream (`IO.close`) and fails the request (`Fetch.failRequest` with `Aborted`), so Chrome starts no download and asks no path.",
    "cuts the name to 200 bytes of UTF-8 at the end of a character, and takes `download` when nothing is left.",
    "The body's limit is the kind's result limit: a `Content-Length` above it, with no content encoding, reads no byte, and a stream stops at the part that passes it; the job then fails the request, removes its part of the file and ends `failed` with `file_too_large`.",
    "A read that fails (for example, Chrome ended the tab's session) ends the job `browser_error`.",
    "The job's result, its tie to the job's tab and the capture's log lines stay as above.",
    "the job cancels it at once (C10's `downloads.cancel`, as before) and ends `failed` with `download_not_held`.",
    "whose `Page.downloadProgress` says `canceled` within 1 s (first value) of its `Page.downloadWillBegin`, is that response's: the job still cancels it (C10's `downloads.cancel`): an echo after 1 s when Chrome has not cancelled it itself; every other download at once, and only its end code differs, as it ends the job with no `download_not_held`.",
    "Each other download, also one of that URL in those 2 s, ends the job `download_not_held`.",
    "Stated limits: a site can see that its request failed after its body went",
    "a file that a page's service worker gives (the worker answers the request), also one that a page starts from a user gesture through its service worker",
    "This holds on Linux and on the Mac alike."]) assert.ok(para.includes(flat(s)), s);
  const f = table(C13, FAILURE_HEAD);
  assert.deepEqual(f.get("download_not_held"), ["no", "Chrome started a download in a tab of the job that did not pass the job's hold; in a private window Chrome then asks where to save it (C11, a job's download)", "Retry later with a new `client_ref`; tell the agentwatch team"]);
  assert.ok(!says(C13, "would leave the PDF in the downloads folder") && !says(C13, "copy of the job's download from the agent profile's downloads folder"), "no copy of the job's own file in Chrome's folder");
  assert.deepEqual(jobDownloadFailures([{ code: "download_timeout", pauses: false }, { code: "file_invalid", pauses: false }]).map((x) => x.code), ["download_timeout", "download_not_held", "file_invalid"]);
});

// ---- A link with download in a job page on the Mac (C11, the job page's new windows on the Mac; the Mac run of 2026-12-09) ----
// The changed text of the job's download from the network, exactly; the old text is gone. The code follows with the build.
const JOB_DOWNLOAD_LINK: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the job's download from the network: on a Mac the file of a link with download of a blob: or data: URL that C11's page script read comes as the relay's event, and the capture takes it as a download of its page's tab (its folder, its name, its limit, its read error); the tab that the relay opened for a link with download takes its main response whatever its type, and the kind's types add nothing on either path (its review)", "old": "job `download_not_held`: a `blob:` or `data:` URL, a file that a page's service worker gives (the worker answers the request), also one that a page starts from a user gesture through its service worker, and a file that a page writes itself. This holds on Linux and on the Mac alike.", "text": "job `download_not_held`: a `blob:` or `data:` URL (on a Mac, but for a link with `download` whose file C11's page script read: below), a file that a page's service worker gives (the worker answers the request), also one that a page starts from a user gesture through its service worker, and a file that a page writes itself. This holds on Linux and on the Mac alike. On a Mac the file of a link with `download` of a `blob:` or `data:` URL that C11's page script read (C11, the job page's new windows on the Mac) comes to the job's connection as an event of the relay that names the page's tab, and the capture takes it by the rules above as a download of that tab (the job's tab or a tab that the job's tab opened after the press), with no list check of its own: its page passed the list. The job writes its bytes into a new file of the job's own folder (mode 0600, never over a file) named `download`. Its `too large`, or more bytes than the kind's result limit, ends the job `failed` with `file_too_large`, and its `unread` ends it `browser_error`. Any other such file is not taken, with its class's log line. On a Mac a tab that the relay opened for a link with `download` of the page's origin (C11's `download` entry, which the relay names to the job's connection before the tab's attach) takes its main frame's response at a status that Chrome saves as the download whatever its type, as Chrome's attribute saves it; each other response of that tab, and each response of another tab, keeps the rules above. On both paths of such a link (that tab, and the file that the page script read) the kind's types add nothing, as Chrome saves each type there: the kind's own check of the file judges it (for `linkedin.profile-pdf`, its first bytes, else `file_invalid`)."},
  {"file": "C13", "why": "the kinds of v1 on a Mac: a URL that C11 refuses for a page's new window, by its scheme or its length, ends the job popup_not_supported (its review)", "old": "a URL of a scheme that C11 refuses for a page's new window,", "text": "a URL that C11 refuses for a page's new window (its scheme, or more than 8,192 characters),"},
  {"file": "C13", "why": "the kinds of v1 on a Mac, the stated limit: the queue's property is non-enumerable (its review)", "old": "has one more property (the queue's, which no enumeration lists)", "text": "has one more property (the queue's, a non-enumerable one)"},
];
/** A text of an earlier part as this change makes it: each old text of JOB_DOWNLOAD_LINK, then of O30_MEASURED, reads as its new text. */
function jobDownloadLinkNow(t: string): string {
  return o30MeasuredNow(JOB_DOWNLOAD_LINK.reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t)));
}

test("a link with download on the Mac: C13 says the text of JOB_DOWNLOAD_LINK exactly, in the paragraph of the job's download from the network, and no replaced text; no board ID", () => {
  assert.equal(JOB_DOWNLOAD_LINK.length, 3);
  const at = [JOB_DOWNLOAD[2].text, JOB_WINDOW_MAC[2].text, JOB_WINDOW_MAC[2].text];
  JOB_DOWNLOAD_LINK.forEach((e, i) => {
    assert.ok(says(C13, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
    assert.ok(jobDownloadLinkNow(at[i]).includes(flat(e.text)), `${e.why}: in its paragraph`);
  });
  assert.doesNotMatch(JSON.stringify(JOB_DOWNLOAD_LINK), TRAVEL_BOARD_ID);
});

test("a link with download on the Mac: a blob: or data: URL still ends download_not_held but for C11's link, whose file comes as the relay's event; the capture takes it by its place with no list check of its own, into the job's folder as download; too large and the kind's limit give file_too_large, unread browser_error; another one is not taken", () => {
  const t = flat(JOB_DOWNLOAD_LINK[0].text);
  for (const s of ["job `download_not_held`: a `blob:` or `data:` URL (on a Mac, but for a link with `download` whose file C11's page script read: below),",
    "This holds on Linux and on the Mac alike. On a Mac the file of a link with `download` of a `blob:` or `data:` URL that C11's page script read (C11, the job page's new windows on the Mac) comes to the job's connection as an event of the relay that names the page's tab,",
    "the capture takes it by the rules above as a download of that tab (the job's tab or a tab that the job's tab opened after the press), with no list check of its own: its page passed the list.",
    "The job writes its bytes into a new file of the job's own folder (mode 0600, never over a file) named `download`.",
    "Its `too large`, or more bytes than the kind's result limit, ends the job `failed` with `file_too_large`, and its `unread` ends it `browser_error`.",
    "Any other such file is not taken, with its class's log line."]) assert.ok(t.includes(flat(s)), s);
});

test("a link with download on the Mac, its review: the tab that the relay opened for such a link takes its main response whatever its type, named before its attach; on both paths the kind's types add nothing and the kind's check of the file judges it; a URL that C11 refuses by its length ends the job as one refused by its scheme; the queue's property is non-enumerable", () => {
  const t = flat(JOB_DOWNLOAD_LINK[0].text);
  for (const s of ["On a Mac a tab that the relay opened for a link with `download` of the page's origin (C11's `download` entry, which the relay names to the job's connection before the tab's attach) takes its main frame's response at a status that Chrome saves as the download whatever its type, as Chrome's attribute saves it;",
    "each other response of that tab, and each response of another tab, keeps the rules above.",
    "On both paths of such a link (that tab, and the file that the page script read) the kind's types add nothing, as Chrome saves each type there: the kind's own check of the file judges it (for `linkedin.profile-pdf`, its first bytes, else `file_invalid`)."]) assert.ok(t.includes(flat(s)), s);
  const kinds = part(C13, "The kinds of v1.");
  assert.ok(says(kinds, "(its queued entry `unsupported`, a URL that C11 refuses for a page's new window (its scheme, or more than 8,192 characters), or one tab more than C11's limit of a job's new windows) ends the job `failed` with `popup_not_supported` at once"));
  assert.ok(says(kinds, "has one more property (the queue's, a non-enumerable one)") && !says(C13, "no enumeration lists"));
});

// ---- The job's press on a Mac and the second press of More (the Mac run of 2026-12-13) ----
// Each changed text of C13, exactly; each old text that the new one does not hold is gone. The code follows with the build.
const JOB_PRESS_AGAIN: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the kinds of v1: a click waits at most 1500 ms for Chrome's answer of its move (C11, a job tab on the Mac), above the hold of about 1 s measured on Chromium 156", "old": "click, and the click's download capture. While the capture runs,", "text": "click, and the click's download capture. A click moves the pointer to its point, checks the point again, and then presses there; it waits at most 1500 ms for Chrome's answer of that move, and then it checks and presses all the same: a minimized window draws no frames, and Chrome can hold the move there (C11, a job tab on the Mac). The bound is above the hold of about 1 s that Chromium 156 gave such a move at times, in a headless background tab after its menu showed (measured, 2026-12-13: 1010 to 1018 ms), so the second check sees the page after the move there. On the Mac the move can get no answer at all (C11, a job tab on the Mac), so each click can wait the full 1500 ms; a job's at most four clicks stay far inside its 120 s limit. The bound's measure is of Chromium 156 in a headless tab; the Mac's case is Google Chrome 158 with a minimized window. While the capture runs,"},
  {"file": "C13", "why": "linkedin.profile-pdf, step 5: more than one Save to PDF at once; a menu that closes before the press of Save to PDF: the facts of a new read, the menu again, More once more, at most once", "old": "A menu with no \"Save to PDF\": `no_pdf_menu`. 6.", "text": "A menu with no \"Save to PDF\": `no_pdf_menu`. More than one \"Save to PDF\" in the menu: `no_pdf_menu` at once. When the menu closes before the press of \"Save to PDF\" (the press finds no match, or another element on top of it), the job logs the facts of a new read (numbers only: the new menus, their items, the matches, whether the page has loaded and whether the tab is hidden), and it reads the menu again for at most 5 s. When \"Save to PDF\" shows again, the job clicks it once more. When no new menu shows at the end of that read, the job clicks the top card's \"More\" once more, waits for the menu again (at most 5 s) and clicks \"Save to PDF\" once more. This happens at most once in a job; after it, a miss of \"Save to PDF\" is `no_pdf_menu`, and a top card with no \"More\" is `page_changed`. 6."},
  {"file": "C13", "why": "linkedin.profile-pdf: each of the two clicks at most twice (step 5)", "old": "it clicks only \"More\" and \"Save to PDF\"; it never solves", "text": "it clicks only \"More\" and \"Save to PDF\", each at most twice (step 5); it never solves"},
];

test("the job's press on a Mac and the second press of More: C13 says each text of JOB_PRESS_AGAIN exactly, in the kinds of v1, and no replaced text; no board ID", () => {
  assert.equal(JOB_PRESS_AGAIN.length, 3);
  const kinds = part(C13, "The kinds of v1.");
  for (const e of JOB_PRESS_AGAIN) {
    assert.ok(says(kinds, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.doesNotMatch(JSON.stringify(JOB_PRESS_AGAIN), TRAVEL_BOARD_ID);
});

test("the job's press on a Mac: the code's bound of a move's answer is C13's", async () => {
  const { MOVE_ANSWER_MS } = await import("../src/service/jobs/page.ts");
  assert.ok(says(part(C13, "The kinds of v1."), `it waits at most ${MOVE_ANSWER_MS} ms for Chrome's answer of that move`), "the bound");
});

// ---- O30 decided: the Mac measurements (run 6 on the Mac Studio; the fallback box's run of 2026-12-15) ----
// Each changed text of C13, exactly; each old text is gone. O30's row moved from the open points to the decided points
// with its first three cells and its whole text; its second text is the row's new end.
const O30_MEASURED: { file: string; why: string; old: string; text: string }[] = [
  {"file": "C13", "why": "the two boxes: the fallback box's item points to O30, which records the measurement", "old": "The measurement that this start and the job window show no window in front is an open point (O30) before the live run on that box.", "text": "O30 (below) records the measurement that this start and the job window show no window in front."},
  {"file": "C13", "why": "O30, decided: run 6 on the Mac Studio passed the fix; on the fallback box a job through the real service started the agent Chrome with no window; the first start after Chrome's update showed one window with no focus, and C12's start after a Chrome update", "old": "before any job uses the job window on a Mac |", "text": "before any job uses the job window on a Mac. Run 6 on the Mac Studio (the harness) passed the fix. On the fallback box, a MacBook with Google Chrome 159 (2026-12-15), a `linkedin.profile-pdf` job through the real service started the agent Chrome with no window (`--no-startup-window`): no agent window on the screen and the front app never the agent Chrome; the Dock showed a second Google Chrome while the agent Chrome ran. The job before it, the first start after Chrome's update from 158 to 159, showed one window on the screen until the idle stop, with no focus; C12 now has a start after a Chrome update go with no window too (its 15 s rule covers an update that turns the receiver off). |"},
];
/** A text of an earlier part as this change makes it: each old text of O30_MEASURED reads as its new text. */
function o30MeasuredNow(t: string): string {
  return O30_MEASURED.reduce((x, e) => x.replace(flat(e.old), () => flat(e.text)), flat(t));
}

test("O30 decided: C13 says each text of O30_MEASURED exactly, the sentence in the fallback box's item and the row's new end in O30's row of the decided points, and no replaced text; no board ID", () => {
  assert.equal(O30_MEASURED.length, 2);
  for (const e of O30_MEASURED) {
    assert.ok(says(C13, e.text), `${e.file}, ${e.why}: ${e.text.slice(0, 160)}`);
    assert.ok(!says(C13, e.old), `${e.file}, ${e.why}: the old text is gone`);
  }
  assert.ok(says(part(C13, "The two boxes"), `the job waits \`browser_starting\`. ${O30_MEASURED[0].text}`), "in the item of the fallback box");
  const o30 = rows(C13, "| # | Who decided | Point | The decision |").find((c) => c[0] === "O30");
  assert.ok(o30, "O30 is a decided point");
  assert.deepEqual(o30.slice(0, 3), ["O30", "this repository's lead", "The fallback box has the operator's screen: a job there opens no window in front and takes no focus"]);
  assert.ok(`${o30[3]} |`.endsWith(flat(O30_MEASURED[1].text)), "the row's new end, in O30's row");
  assert.ok(o30[3].startsWith("The job waits `browser_starting` while the agent browser starts; a measurement that this start shows no window, before the live run on that box."), "the row's present text stays");
  assert.doesNotMatch(JSON.stringify(O30_MEASURED), TRAVEL_BOARD_ID);
});
