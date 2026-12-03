// Contract C13 (triggered jobs; a draft, C13 is a working number): docs/contracts/C13.md and test/vectors/jobs.json.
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
const KINDS = Object.keys(L.pace ?? {});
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
// C13, the kinds of v1: the pattern, and the WHATWG URL parser's serialization is the link as sent.
const validLink = (x: unknown) => {
  if (typeof x !== "string" || !form("linkedin_url").test(x)) return false;
  try { return new URL(x).href === x; } catch { return false; }
};
const profile = (h: string) => `https://www.linkedin.com/in/${h}`;

// ---- the head and the parts ----

test("C13's head: the master, a working number, a draft that nothing uses before the operator's yes, its source, the four parts and the vectors", () => {
  const head = part(C13, "The master of C13");
  for (const s of ["This file is the master for C13.", "C13 is a working number: the daemon lead gives the number.",
    "nothing is built, and nothing uses C13 before the operator's yes to the triggered-jobs design.",
    "the triggered-jobs design, draft 2 (2026-12-02)", "this file takes the stricter value and lists it under \"Open points\" at the end.",
    "The vectors: `test/vectors/jobs.json`."]) assert.ok(says(head, s), s);
  const parts = rows(C13, "| Part | Side | What it does |").map((c) => c[1]);
  assert.deepEqual(parts, ["a caller (a server of another party)", "agentwatch's gateway on the box", "agent-browser's service", "the agentwatch daemon, over C12"]);
  assert.match(V.contract ?? "", /^C13 \(a working number\), docs\/contracts\/C13\.md/);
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
    "An agent may never approve, resume or widen", "never resumes a kind, never releases a hold, and never deletes a result.",
    "it applies each widening (a new or widened caller, a new key, a kind on, the feature on, a pace that widens, a resume, the release of a hold) and each delete of a result only with `kind: operator`",
    "A lowering takes any kind"]) assert.ok(says(agents, s), s);
});

// ---- the tables against the vectors ----

test("the states, the wait reasons with their order and end, the result states, the kind states and the box gates are the vectors'", () => {
  assert.deepEqual([...table(C13, "| State | Meaning | The keys that are not null |").keys()], V.states);
  const reasons = rows(C13, "| Reason | End | When |");
  assert.deepEqual(reasons.map((c) => spans(c[0])[0]), REASONS.map((r) => r.reason), "the order of the wait reasons");
  assert.deepEqual(reasons.map((c) => c[1]), REASONS.map((r) => r.end), "the end of each reason");
  assert.deepEqual([...table(C13, "| Result state | Meaning |").keys()], V.resultStates);
  assert.deepEqual([...table(C13, "| Kind state | `reason` |").keys()], V.kindStates);
  const gates = /`box\.gates` lists the gates that hold every kind now, in the order of the wait reasons: ([^.]+)\./.exec(flat(C13));
  assert.ok(gates, "the box gates' sentence");
  assert.deepEqual(spans(gates[1]), V.boxGates);
  const order = REASONS.map((r) => r.reason);
  assert.deepEqual([...V.boxGates].sort((a: string, b: string) => order.indexOf(a) - order.indexOf(b)), V.boxGates, "the box gates in the order of the reasons");
  for (const p of V.pauseCodes) assert.ok(C13.includes(`\`${p}\``), p);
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
});

test("each failure code of C13 has the vectors' pause flag, and each end code the vectors' state", () => {
  const f = table(C13, "| Failure code | Kind pauses | Meaning | Advice for the caller (the caller's own retry table decides) |");
  assert.deepEqual([...f.keys()], FAILURES.map((x) => x.code));
  for (const x of FAILURES) assert.equal(f.get(x.code)![0], x.pauses ? "yes" : "no", x.code);
  const e = table(C13, "| End code | State | When |");
  assert.deepEqual([...e.keys()], END_CODES.map((x) => x.code));
  for (const x of END_CODES) assert.deepEqual(spans(e.get(x.code)![0]), [x.state], x.code);
  assert.deepEqual(Object.keys(V.messages.failed), FAILURES.map((x) => x.code));
  assert.deepEqual(Object.keys(V.messages.ended), END_CODES.map((x) => x.code));
  // bad_request and invalid_params name the field in their message; each other code has one fixed sentence.
  assert.deepEqual(Object.keys(V.messages.errors).sort(), ERRORS.map((x) => x.code).filter((c) => c !== "bad_request" && c !== "invalid_params").sort());
});

test("each limit of C13's table is the vectors' value, and so are the pace bounds of each kind", () => {
  const t = table(C13, "| Limit | Value | What it limits, and who applies it |");
  const names = Object.keys(L).filter((k) => k !== "pace");
  assert.deepEqual([...t.keys()], names, "the table names each limit of the vectors, in their order");
  const values = (x: unknown): number[] => (typeof x === "number" ? [x] : isObj(x) ? Object.values(x).flatMap(values) : []);
  for (const n of names) assert.deepEqual(ints(t.get(n)![0]).sort((a, b) => a - b), values(L[n]).sort((a, b) => a - b), n);
  const pace = table(C13, "| Kind | `gap_s` | `jitter_s` | `max_per_24h` |");
  assert.deepEqual([...pace.keys()], KINDS);
  for (const k of KINDS) {
    const cells = pace.get(k)!;
    ["gap_s", "jitter_s", "max_per_24h"].forEach((f, i) => {
      const b = L.pace[k][f];
      assert.deepEqual(ints(cells[i]), [b.min, b.max, b.default].filter((x) => x !== null), `${k} ${f}`);
      if (b.default === null) assert.ok(cells[i].includes("none (the default)"), `${k} ${f}: no default`);
    });
  }
  for (const s of [`at most ${L.body_bytes} bytes`, `A source address that got ${L.refusals_per_source.count} of the gateway's own refusals in the last ${L.refusals_per_source.window_s} s`,
    `at most ${L.key_requests_per_60s} requests of the key in any 60 s`, `\`429 queue_full\` with \`Retry-After: ${L.retry_after_s.queue_full}\``,
    `\`503 unavailable\` with \`Retry-After: ${L.retry_after_s.unavailable}\``, `\`purge_at\` is \`ended_at\` plus ${L.keep_s} s (30 days)`,
    `a whole number from ${L.expires_in_s.min} to ${L.expires_in_s.max}, by default ${L.expires_in_s.default}`,
    `10 while \`running\`; while \`queued\`, the seconds to \`not_before\` (rounded up), at least ${L.poll_after_s.min} and at most ${L.poll_after_s.max}, and ${L.poll_after_s.unknown} when \`not_before\` is null`,
    `the last \`jobs_gates\` is more than ${L.gates_max_age_s} s old`, `at least every ${L.gates_every_s} s`, `${L.sample_wait_s} s after its start the job ends \`done\``,
    `Wait for the page, at most ${L.page_wait_s} s.`, `Wait for the file, at most ${L.download_wait_s} s`, `The whole job has a limit of ${L.job_s} s from its start`,
    `${L.store_bytes} bytes of result files`, `\`callers\` is a list of at most ${L.callers} objects`, `\`jobs\` holds at most ${L.history_items} jobs`,
    `\`max_open_jobs\` is a whole number from ${L.max_open_jobs.min} to ${L.max_open_jobs.max}`, `The handle is ${L.handle_chars.min} to ${L.handle_chars.max} characters`])
    assert.ok(says(C13, s), s);
});

test("the forms of C13 are the vectors': each pattern is in the text, each valid value matches, and each invalid one does not", () => {
  for (const name of ["job_id", "key", "caller_id", "client_ref", "kind", "linkedin_url"]) {
    const f = V.forms[name];
    assert.ok(C13.includes(`\`${f.pattern}\``), `the pattern of ${name}`);
    for (const x of f.valid ?? []) assert.match(x, form(name), `${name}: ${x}`);
    for (const x of f.invalid ?? []) assert.doesNotMatch(x, form(name), `${name}: ${x}`);
  }
  for (const x of V.forms.linkedin_url.valid) assert.ok(validLink(x), x);
  for (const x of V.forms.linkedin_url.invalid) assert.ok(!validLink(x), x);
  for (const x of ["%2e%2e", "example%2Eperson", "example%2fperson", "example%5cperson", "example%3fperson", "example%23person", "example%00person", "example%0aperson", "example%20person"])
    assert.ok(V.forms.linkedin_url.invalid.includes(profile(x)), `an invalid vector for ${x}`);
  assert.ok(V.forms.linkedin_url.valid.some((x: string) => /%[89A-Fa-f][0-9A-Fa-f]/.test(x)), "a valid link with a handle that is not ASCII");
  // No escape may stand for an ASCII character (a browser reads %2e%2e as ..); each escape of a byte 0x80 to 0xFF passes.
  for (let b = 0; b < 256; b++) for (const hex of [b.toString(16).padStart(2, "0"), b.toString(16).padStart(2, "0").toUpperCase()])
    assert.equal(validLink(profile(`example%${hex}person`)), b >= 0x80, hex);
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
    assert.ok(c.max_open_jobs >= L.max_open_jobs.min && c.max_open_jobs <= L.max_open_jobs.max);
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
    if (a.status === 404 && a.body === null) { assert.deepEqual(a.headers, { "content-length": "0" }, id); continue; }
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
    assert.ok(code === null || ["kind_off", "kind_paused", "queue_full", "store_full"].includes(code), v.id);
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
              : !key || !form("key").test(key) || !caller ? "unauthorized"
                : caller.sources.length > 0 && !onList(caller.sources, v.source) ? "forbidden"
                  : g.key_requests_60s >= L.key_requests_per_60s ? `rate_limited ${60 - g.oldest_key_request_age_s}`
                    : size > L.body_bytes ? "too_large"
                      : g.service !== "up" ? `unavailable ${L.retry_after_s.unavailable}` : "forward";
    const got = v.answer.forward ? "forward" : v.answer.body === null ? v.answer.status : [v.answer.body.error.code, v.answer.body.error.retry_after_s].filter((x) => x !== null).join(" ");
    assert.equal(got, expect, `${v.id}: ${v.note}`);
  }
  const order = part(C13, "The gateway's admission");
  for (const s of ["1. The tunnel and the switch.", "2. The path.", "3. The source address's refusals.", "4. No `Cookie` header and no `Origin` header", "5. Exactly one `Authorization` header",
    "6. The key's fingerprint is a caller's", "7. The source address is on the caller's list", "8. The key's rate", "9. The body", "10. The forward."]) assert.ok(says(order, s), s);
});

// ---- the pace ----

// C13, the pace and the gates: the rule of a queued job at the head of the queue.
function paceRule(now: string, g: any) {
  const t = ms(now);
  const gapEnd = g.last_end === null ? -Infinity : ms(g.last_end) + (g.gap_s + g.extra) * 1000;
  const inWindow = g.max_per_24h === null ? [] : g.starts.map(ms).filter((s: number) => s > t - L.window_s * 1000 && s <= t).sort((a: number, b: number) => a - b);
  const capEnd = g.max_per_24h !== null && inWindow.length >= g.max_per_24h ? inWindow[inWindow.length - g.max_per_24h] + L.window_s * 1000 : -Infinity;
  const gatesUnknown = !g.connected || t - ms(g.gates_at) > L.gates_max_age_s * 1000;
  const quietEnd = g.quiet_until === null ? -Infinity : ms(g.quiet_until);
  const holds: Record<string, boolean> = {
    kind_paused: g.paused, operator_hold: g.hold, gates_unknown: gatesUnknown, battery: g.battery,
    quiet_window: quietEnd > t, daily_cap: capEnd > t, gap: gapEnd > t, site_in_use: g.site_in_use, browser_starting: g.browser_starting, one_at_a_time: g.running,
  };
  const ends: Record<string, number> = { quiet_window: quietEnd, daily_cap: capEnd, gap: gapEnd };
  const held = REASONS.filter((r) => holds[r.reason]);
  const wait_reason = held[0]?.reason ?? null;
  const not_before = held.some((r) => r.end === "unknown") ? null : iso(Math.max(t, ...held.map((r) => ends[r.reason])));
  return { wait_reason, not_before, poll_after_s: pollAfter(not_before, now) };
}

test("the pace cases follow C13's rule of the queue: the gap and its extra, the cap's window, the gates, the order of the reasons and the poll advice", () => {
  for (const c of V.pace.cases) {
    const g = c.given, b = L.pace[g.job_kind];
    assert.ok(b, c.id);
    for (const f of ["gap_s", "jitter_s"]) assert.ok(g[f] >= b[f].min && g[f] <= b[f].max, `${c.id}: ${f} inside the kind's bounds`);
    assert.ok(g.max_per_24h === null ? b.max_per_24h.default === null : g.max_per_24h >= b.max_per_24h.min && g.max_per_24h <= b.max_per_24h.max, c.id);
    assert.ok(Number.isSafeInteger(g.extra) && g.extra >= 0 && g.extra <= g.jitter_s, `${c.id}: the extra from 0 to jitter_s`);
    for (const s of g.starts) assert.ok(isTime(s) && ms(s) <= ms(c.now), c.id);
    assert.deepEqual(paceRule(c.now, g), c.expect, `${c.id}: ${c.note}`);
  }
  const notes = V.pace.cases.map((c: any) => c.note).join(" | ");
  for (const s of ["the lowest extra", "the highest extra", "over 90 s ago", "exactly 24 hours ago", "a quiet window", "another job runs"]) assert.ok(notes.includes(s), s);
  for (const r of REASONS) assert.ok(V.pace.cases.some((c: any) => c.expect.wait_reason === r.reason), `a pace case of ${r.reason}`);
  const rule = part(C13, "The pace and the gates");
  for (const s of ["1. `wait_reason` is the first reason of the order (the wait reasons, above) that holds now, or null.",
    "2. `not_before` is null while a reason of unknown end holds. Else it is the latest of now and the ends of the reasons that hold (`quiet_until`, the cap's end, the gap's end).",
    "3. `poll_after_s` is the seconds from now to `not_before`, rounded up, at least 15 and at most 300, and 60 when `not_before` is null.",
    "The extra is a whole number of seconds from 0 to `jitter_s`, both included", "the window from `t` minus 86400 s (not included) to `t`",
    "So with 60 s and 30 s there is no wait when the last job ended more than 90 s ago."]) assert.ok(says(rule, s), s);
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
const SPLIT = "a lowering only, else `not the operator`";
function cellAnswer(cell: string, change: string | null): string | null {
  if (cell === "yes") return null;
  if (cell === SPLIT) return change === "widening" ? "not the operator" : null;
  const m = /^`([^`]+)`$/.exec(cell);
  assert.ok(m, `a cell of the provenance table: ${cell}`);
  return m[1];
}
type Stored = { callers: any[]; enabled: boolean; kinds: any[]; hold: boolean };
const startStored = (): Stored => ({
  callers: V.state.callers.map(({ name, ...c }: any) => c), enabled: V.state.enabled, hold: V.state.hold,
  kinds: V.state.kinds.map((k: any) => ({ job_kind: k.job_kind, on: k.on, gap_s: k.gap_s, jitter_s: k.jitter_s, max_per_24h: k.max_per_24h })),
});
// C13, the provenance of the additions: a widening against the stored approvals.
function changeOf(r: any, st: Stored): string | null {
  const cap = (x: number | null) => (x === null ? Infinity : x);
  switch (r.op) {
    case "jobs_callers":
      return r.callers.some((c: any) => {
        const old = st.callers.find((o) => o.caller_id === c.caller_id);
        return !old || old.fingerprint !== c.fingerprint || c.job_kinds.some((k: string) => !old.job_kinds.includes(k)) || c.max_open_jobs > old.max_open_jobs;
      }) ? "widening" : "lowering";
    case "jobs_kinds":
      return (r.enabled && !st.enabled) || r.kinds.some((k: any) => {
        const old = st.kinds.find((o) => o.job_kind === k.job_kind);
        return (k.on && !old?.on) || (old && (k.gap_s < old.gap_s || k.jitter_s < old.jitter_s || cap(k.max_per_24h) > cap(old.max_per_24h)));
      }) ? "widening" : "lowering";
    case "jobs_hold": return r.hold === false && st.hold ? "widening" : "lowering";
    default: return null;
  }
}
const kindOk = (k: unknown) => typeof k === "string" && KINDS.includes(k);
// C13, the field rules of the additions (the shape step).
function shapeOk(r: any): boolean {
  switch (r.op) {
    case "jobs_callers": {
      const cs = r.callers;
      if (!Array.isArray(cs) || cs.length > L.callers) return false;
      const ok = cs.every((c: any) => isObj(c) && form("caller_id").test(c.caller_id) && typeof c.fingerprint === "string" && FINGERPRINT.test(c.fingerprint)
        && Array.isArray(c.job_kinds) && c.job_kinds.every(kindOk) && new Set(c.job_kinds).size === c.job_kinds.length
        && Number.isSafeInteger(c.max_open_jobs) && c.max_open_jobs >= L.max_open_jobs.min && c.max_open_jobs <= L.max_open_jobs.max);
      return ok && new Set(cs.map((c: any) => c.caller_id)).size === cs.length && new Set(cs.map((c: any) => c.fingerprint)).size === cs.length;
    }
    case "jobs_kinds": {
      if (typeof r.enabled !== "boolean" || !Array.isArray(r.kinds)) return false;
      const inside = (v: unknown, b: any) => Number.isSafeInteger(v) && (v as number) >= b.min && (v as number) <= b.max;
      const ok = r.kinds.every((k: any) => isObj(k) && kindOk(k.job_kind) && typeof k.on === "boolean" && inside(k.gap_s, L.pace[k.job_kind].gap_s) && inside(k.jitter_s, L.pace[k.job_kind].jitter_s)
        && (k.max_per_24h === null ? L.pace[k.job_kind].max_per_24h.default === null : inside(k.max_per_24h, L.pace[k.job_kind].max_per_24h)));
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
  ...V.control.badRequests, ...V.control.provenance,
];
const byOk = (b: any) => PROV_KINDS.includes(b.kind) && ["web", "send", "cli", "config", "daemon"].includes(b.via) && /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(b.user);
const OP_ERRORS = ["no such job", "the job runs", "the job has no result"];

test("the additions to C12: the requests' table and the provenance table name exactly the ops of the vectors, with their fields", () => {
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
  assert.deepEqual(keysIn(spans(OPS.get("jobs_callers")![0])[1]), ["caller_id", "fingerprint", "job_kinds", "max_open_jobs"]);
  assert.deepEqual(keysIn(spans(OPS.get("jobs_kinds")![0])[2]), ["job_kind", "on", "gap_s", "jitter_s", "max_per_24h"]);
  assert.deepEqual(keysIn(spans(OPS.get("jobs_gates")![0])[1]), ["quiet_until", "battery"]);
  for (const s of ["takes `--triggered-jobs` (no value)", "The hello: the feature name `triggered_jobs`", "an older service answers them `unsupported` (C12's hello)"]) assert.ok(says(ADD, s), s);
});

test("each cell of the provenance table has its vectors (a lowering and a widening where a cell splits), and each vector gets the cell's answer", () => {
  for (const [op, cells] of PROV) for (const kind of PROV_KINDS) {
    const vs = V.control.provenance.filter((v: any) => v.op === op && v.kind === kind);
    assert.ok(vs.length > 0, `${op} with ${kind}`);
    if (cells[kind] === SPLIT) for (const c of ["lowering", "widening"]) assert.ok(vs.some((v: any) => v.change === c), `${op} with ${kind}: a ${c}`);
  }
  for (const v of V.control.provenance) {
    const st = startStored();
    if (v.given?.hold !== undefined) st.hold = v.given.hold;
    assert.equal(v.req.op, v.op, v.req.id);
    assert.equal(v.req.by.kind, v.kind, v.req.id);
    assert.ok(byOk(v.req.by) && shapeOk(v.req), v.req.id);
    assert.equal(changeOf(v.req, st), v.change, `${v.req.id}: the change class`);
    const expect = cellAnswer(PROV.get(v.op)![v.kind], v.change);
    if (expect) assert.deepEqual(v.res, { t: "res", id: v.req.id, ok: false, error: expect }, v.req.id);
    else assert.equal(v.res.ok, true, v.req.id);
  }
  const prov = part(ADD, "Provenance of the additions.");
  for (const s of ["It does not trust the daemon alone for a widening: it compares each snapshot with its stored approvals.",
    "A request with one widening in it is a widening as a whole. The service applies no part of a refused request.",
    "`jobs_gates` carries the daemon's facts (the quiet window, the battery), so only `kind: daemon` sends it."]) assert.ok(says(prov, s), s);
});

test("each control line of the steps gets the answer of the field rules and the provenance table, against the approvals that the steps before it stored", () => {
  const st = startStored();
  let n = 0;
  for (const s of V.steps.filter((x: any) => x.control)) {
    const r = s.control;
    assert.equal(s.res.id, r.id);
    assert.ok(byOk(r.by) && shapeOk(r), r.id);
    const expect = cellAnswer(PROV.get(r.op)![r.by.kind], changeOf(r, st));
    if (expect) assert.deepEqual(s.res, { t: "res", id: r.id, ok: false, error: expect }, `${r.id}: ${s.note}`);
    else assert.ok(s.res.ok === true || OP_ERRORS.includes(s.res.error), `${r.id}: ${s.note}`);
    if (s.res.ok && r.op === "jobs_callers") st.callers = r.callers;
    if (s.res.ok && r.op === "jobs_kinds") { st.enabled = r.enabled; st.kinds = r.kinds; }
    if (s.res.ok && r.op === "jobs_hold") st.hold = r.hold;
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
  assert.equal(V.control.maxCallers, L.callers);
  const many = (n: number) => ({ op: "jobs_callers", callers: Array.from({ length: n }, (_, i) => ({ caller_id: "jc_" + base32(createHash("sha256").update(`c${i}`).digest().subarray(0, 16)), fingerprint: sha256(`k${i}`), job_kinds: [], max_open_jobs: 1 })) });
  assert.equal(shapeOk(many(L.callers)), true);
  assert.equal(shapeOk(many(L.callers + 1)), false);
  const rules = part(ADD, "The field rules of the additions");
  for (const s of ["`callers` is a list of at most 16 objects", "One `caller_id` and one fingerprint appear at most once in a snapshot.", "It is never the key.",
    "inside the kind's pace bounds. One kind appears at most once.", "`gates` is an object with exactly `quiet_until`", "`hold` is a boolean.",
    "A snapshot that breaks one of these rules gets `bad request`, and the service keeps its old snapshot."]) assert.ok(says(rules, s), s);
});

test("the event of the additions: its table's fields, and each event vector with only those fields", () => {
  const ev = table(ADD, "| Event | Fields |");
  assert.deepEqual([...ev.keys()], ["jobs_paused"]);
  const fields = ev.get("jobs_paused")![0].split(/, (?![^(]*\))/).map((p) => spans(p)[0]);
  assert.deepEqual(fields, ["job_kind", "code", "at", "by"]);
  const evs = [...V.control.events.map((e: any) => e.ev), ...V.steps.flatMap((s: any) => s.effects?.events ?? [])];
  assert.ok(evs.length >= 2);
  for (const e of evs) {
    assert.deepEqual(keysOf(e), ["ev", "t", ...fields].sort());
    assert.ok(kindOk(e.job_kind));
    assert.ok(STOP_CODES.includes(e.code) || V.pauseCodes.includes(e.code));
    assert.equal(e.by === null, STOP_CODES.includes(e.code), "by is null for a stop code");
    assert.ok(isTime(e.at));
  }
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
    "`no_pdf_menu` does not pause the kind on the box", "one item on the box's Needs You list"]) assert.ok(says(pause, s), s);
  const site = part(C13, "The pace and the gates");
  assert.ok(says(site, "no start of a kind with sites while a tab of a Chrome that the service runs (the agent Chrome and the blanket Chrome), in a scope that is not the job's, has a top-level URL whose host is a site of the kind or a subdomain of it."));
  const open = rows(C13, "| # | For | Point | This file's choice |");
  assert.ok(open.length >= 10);
  open.forEach((c, i) => {
    assert.equal(c[0], `O${i + 1}`);
    assert.ok(["the daemon lead", "this repository's lead", "the operator"].includes(c[1]), c[0]);
  });
  for (const who of ["the daemon lead", "this repository's lead", "the operator"]) assert.ok(open.some((c) => c[1] === who), who);
});

test("C13 states the order of the service's checks and of a submit's checks", () => {
  const service = part(C13, "The service's jobs path (on the agent door).");
  for (const s of ["1. The switch: with no `--triggered-jobs`", "2. The snapshots: before the service has its first `jobs_kinds`", "3. The feature: while the last `jobs_kinds` has `\"enabled\": false`",
    "4. The service is ready: before its first `jobs_callers` and `jobs_gates` since its start (applied or refused)", "5. Exactly one `Host` header, `localhost`, and no `Cookie` and no `Origin` header",
    "6. The route and the method", "7. The key:", "8. The query and the body:", "9. The call's own checks"]) assert.ok(says(service, s), s);
  const submit = part(C13, "Submit a job: `POST /jobs/v1/jobs`.");
  for (const s of ["1. The body and its fields", "2. The kind: a kind of the service and of the caller's `job_kinds`, else `403 forbidden`.", "3. The repeat:",
    "4. The params: the kind's check, else `422 invalid_params`.", "5. The kind's state on the box: off, `503 kind_off`; paused, `503 kind_paused`.",
    "6. The caller's open jobs:", "7. The store:", "8. `202 Accepted`"]) assert.ok(says(submit, s), s);
});

test("C13 states the end of a job's copies, the browser's one start, the restart, the revoke, the purge with no flag, the retry, the lockout, the body and the Host", () => {
  const kinds = part(C13, "The kinds of v1.");
  for (const s of ["At each end state of a job that opened a tab, the service removes Chrome's own copy of the job's download from the agent profile's downloads folder",
    "removes the job's item from Chrome's download list, and keeps no history entry of the job's tab in the agent profile.",
    "So the box keeps no link and no file of the job outside the store. The way that the service keeps the history free is an open point (O25).",
    "the service makes one attempt to start it for the job", "A failed attempt ends the job `failed` with `browser_error`", "such a job is no start for the cap and no end for the gap"])
    assert.ok(says(kinds, s), s);
  for (const s of ["A job that runs when the service stops (a crash, a restart, a stop of the box) ends `failed` with `browser_error` at the service's next start",
    "and the service deletes each of its result files at once (their `result.state` becomes `deleted`)",
    "It does so whenever the store folder exists, also with no `--triggered-jobs`: a removed flag keeps no file past its `purge_at`.",
    "a retry of a job that ended (also a failed one) needs a new `client_ref`", "No answer of the service counts, so a staging test that gets the service's `403` for a kind does not lock out a production caller on the same host.",
    "it sends nothing to the service before the body is complete", "the gateway's forward sets `Host: localhost`, and the fake does the same before its checks.",
    "So no job runs while another automated use of the site has a tab open in the agent browser. The cap and the gap count only the jobs.",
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
