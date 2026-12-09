// The source of test/vectors/jobs.json (C13): node test/vectors/gen-jobs.mjs > test/vectors/jobs.json
// test/contracts-c13.test.ts checks that its output is the committed file, byte for byte.
import { createHash } from "node:crypto";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const B32 = "abcdefghijklmnopqrstuvwxyz234567";
function base32(buf) {
  let bits = 0, value = 0, s = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { s += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) s += B32[(value << (5 - bits)) & 31];
  return s;
}
// Made-up values: the bytes of each id and key are its own ASCII label, padded with dots.
const pad = (label, n) => { const b = Buffer.from(label, "ascii"); if (b.length > n) throw new Error(`label too long: ${label}`); return Buffer.concat([b, Buffer.alloc(n - b.length, ".")]); };
const jobId = (label) => "tj_" + base32(pad("test " + label, 16));
const callerId = (label) => "jc_" + base32(pad("test caller " + label, 16));
const key = (label) => "abj1_" + pad("test, not a key: " + label, 32).toString("base64url");
const fp = (k) => sha256(Buffer.from(k, "ascii"));

const T = (s) => new Date(s).getTime();
const iso = (ms) => new Date(ms).toISOString().replace(/\.000Z$/, "Z");
const add = (s, sec) => iso(T(s) + sec * 1000);
const DAY = 86400;
const KEEP = 30 * DAY;
const RESULT_BYTES = 5242880;

function samplePdf() {
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
  ];
  let s = "%PDF-1.4\n% test data: a blank page\n";
  const offs = [];
  for (const o of objs) { offs.push(Buffer.byteLength(s)); s += o; }
  const xref = Buffer.byteLength(s);
  s += "xref\n0 4\n0000000000 65535 f \n" + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  s += "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  const b = Buffer.from(s, "latin1");
  return { base64: b.toString("base64"), bytes: b.length, sha256: sha256(b) };
}
const PDF = samplePdf();

const LI = "linkedin.profile-pdf";
const TS = "test.sample-pdf";
const NOW = "2026-12-03T14:05:00Z";
const HOST = "mac-example.agentwatch.sh";
const UA = "example-jobs-client/1.0";
const profile = (h) => `https://www.linkedin.com/in/${h}`;

const callers = {
  production: { name: "caller-production", caller_id: callerId("prod"), key: key("production-1"), job_kinds: [LI], sources: ["192.0.2.10", "2001:db8::/64"] },
  staging: { name: "caller-staging", caller_id: callerId("stag"), key: key("staging-1"), job_kinds: [LI, TS], sources: ["192.0.2.0/28"] },
};
for (const c of Object.values(callers)) c.fingerprint = fp(c.key);
const otherKeys = { rotated: key("production-2"), unknown: key("unknown-1"), third: key("third-1") };

const MESSAGES = {
  failed: {
    signed_out: "The site showed its sign-in page, so the kind is paused until the operator resumes it.",
    authwall: "The site showed its authwall, so the kind is paused until the operator resumes it.",
    checkpoint: "The site showed a security checkpoint, so the kind is paused until the operator resumes it.",
    captcha: "The site showed a CAPTCHA, so the kind is paused until the operator resumes it.",
    warning: "The site showed a warning or a restriction banner, so the kind is paused until the operator resumes it.",
    not_found: "The site showed that the page does not exist.",
    not_a_profile: "The link opened a page that is not a profile.",
    link_mismatch: "The link opened another profile.",
    no_pdf_menu: "The menu of the profile has no item to save it as a PDF.",
    page_changed: "The top card of the profile has no menu.",
    download_timeout: "No file came within 60 seconds.",
    download_not_held: "The agent browser started a download of the job's pages that the job could not take.",
    file_invalid: "The file is empty or is not a PDF.",
    file_too_large: "The file is larger than the result limit of the kind.",
    timeout: "The job took more than 120 seconds.",
    browser_error: "The agent browser failed during the job.",
    window_not_minimized: "The job window on the Mac did not stay minimized.",
    popup_not_supported: "A page of the job used a new window in a way that the job cannot follow.",
  },
  ended: {
    cancelled_by_caller: "The caller cancelled the job before its start.",
    cancelled_on_box: "The job was cancelled on the box before its start.",
    key_revoked: "The caller's key was revoked before the job started.",
    kind_off: "The kind was turned off on the box before the job started.",
    expired: "The job did not start before its expires_at.",
  },
  errors: {
    unauthorized: "The request needs a valid key of a caller.",
    forbidden: "The request is not allowed for this key.",
    unknown_job: "This key has no job with this id.",
    method_not_allowed: "This path does not take this method.",
    client_ref_conflict: "A job of this caller has this client_ref with another kind or other params.",
    not_done: "The job has not ended yet.",
    no_result: "The job ended with no result.",
    job_running: "The job runs now, so it cannot be cancelled.",
    result_gone: "The result file is gone.",
    too_large: "The request body is larger than 16384 bytes.",
    rate_limited: "Too many requests: try again after retry_after_s seconds.",
    kind_paused: "The kind is paused until the operator resumes it.",
    kind_off: "The kind is off on this box.",
    unavailable: "The job service is not available now: try again after retry_after_s seconds.",
    store_full: "The result store of the box is full.",
  },
};
const badRequest = (what) => `The request is not valid: ${what}.`;
const invalidParams = (field) => `The field ${field} is not valid for this kind.`;

function job(o) {
  const j = {
    job_id: o.job_id, kind: o.kind, client_ref: o.client_ref, state: o.state, wait_reason: null, code: null, message: null,
    created_at: o.created_at, not_before: null, expires_at: o.expires_at ?? add(o.created_at, o.expires_in_s ?? 172800),
    started_at: o.started_at ?? null, ended_at: o.ended_at ?? null, purge_at: null, result: null, poll_after_s: null,
  };
  if (o.state === "queued") { j.wait_reason = o.wait_reason ?? null; j.not_before = o.not_before ?? null; j.poll_after_s = o.poll_after_s; }
  if (o.state === "running") j.poll_after_s = 10;
  if (o.state === "done") j.result = { state: o.result_state ?? "ready", content_type: "application/pdf", filename: "Profile.pdf", bytes: PDF.bytes, sha256: PDF.sha256 };
  if (o.state === "failed") { j.code = o.code; j.message = MESSAGES.failed[o.code]; }
  if (o.state === "cancelled" || o.state === "expired") { j.code = o.code; j.message = MESSAGES.ended[o.code]; }
  if (o.state === "expired") j.ended_at = j.expires_at;
  if (j.ended_at) j.purge_at = add(j.ended_at, KEEP);
  return j;
}
const P = callers.production, S = callers.staging;
const jobs = {
  done: job({ job_id: jobId("p-done"), kind: LI, client_ref: "read-000123", state: "done", created_at: "2026-12-03T14:00:02Z", started_at: "2026-12-03T14:01:10Z", ended_at: "2026-12-03T14:01:19Z" }),
  run: job({ job_id: jobId("p-run"), kind: LI, client_ref: "read-000124", state: "running", created_at: "2026-12-03T14:04:40Z", started_at: "2026-12-03T14:04:50Z" }),
  queued: job({ job_id: jobId("p-queued"), kind: LI, client_ref: "read-000125", state: "queued", created_at: "2026-12-03T14:04:55Z", wait_reason: "one_at_a_time", poll_after_s: 60 }),
  ack: job({ job_id: jobId("p-ack"), kind: LI, client_ref: "read-000101", state: "done", result_state: "acknowledged", created_at: "2026-12-02T09:10:00Z", started_at: "2026-12-02T09:11:05Z", ended_at: "2026-12-02T09:11:14Z" }),
  failed: job({ job_id: jobId("p-failed"), kind: LI, client_ref: "read-000110", state: "failed", code: "not_found", created_at: "2026-12-02T15:00:00Z", started_at: "2026-12-02T15:01:00Z", ended_at: "2026-12-02T15:01:06Z" }),
  cancelled: job({ job_id: jobId("p-cancel"), kind: LI, client_ref: "read-000111", state: "cancelled", code: "cancelled_by_caller", created_at: "2026-12-02T16:00:00Z", ended_at: "2026-12-02T16:00:20Z" }),
  expired: job({ job_id: jobId("p-expired"), kind: LI, client_ref: "read-000112", state: "expired", code: "expired", created_at: "2026-11-30T08:00:00Z", expires_in_s: 60 }),
  deleted: job({ job_id: jobId("p-deleted"), kind: LI, client_ref: "read-000113", state: "done", result_state: "deleted", created_at: "2026-12-01T10:00:00Z", started_at: "2026-12-01T10:01:00Z", ended_at: "2026-12-01T10:01:08Z" }),
  sFailed: job({ job_id: jobId("s-failed"), kind: TS, client_ref: "staging-0001", state: "failed", code: "captcha", created_at: "2026-12-03T13:39:58Z", started_at: "2026-12-03T13:40:01Z", ended_at: "2026-12-03T13:40:06Z" }),
  sQueued: job({ job_id: jobId("s-queued"), kind: TS, client_ref: "staging-0002", state: "queued", created_at: "2026-12-03T13:45:00Z", wait_reason: "kind_paused", poll_after_s: 60 }),
};
const owner = { done: P, run: P, queued: P, ack: P, failed: P, cancelled: P, expired: P, deleted: P, sFailed: S, sQueued: S };
const params = {
  done: { url: profile("example-person-1a2b3c") }, run: { url: profile("example-person-2b3c4d") }, queued: { url: profile("example-person-3c4d5e") },
  sFailed: { url: profile("example-person-7a8b9c"), fail_with: "captcha" }, sQueued: { url: profile("example-person-7a8b9c") },
};
const newJobIds = [jobId("p-new"), jobId("s-new")];

const inDay = (t, now = NOW) => t !== null && T(t) > T(now) - DAY * 1000 && T(t) <= T(now);

const clone = (x) => JSON.parse(JSON.stringify(x));
const JSONH = { "content-type": "application/json", "cache-control": "no-store" };
const auth = (k) => ({ authorization: `Bearer ${k}` });
const reqHeaders = (k, extra = {}) => ({ host: HOST, "user-agent": UA, ...(k ? auth(k) : {}), ...extra });
const postHeaders = (k, extra = {}) => reqHeaders(k, { "content-type": "application/json", ...extra });
const err = (status, code, message, retry = null, extraHeaders = {}) => ({
  status, headers: { ...JSONH, ...(retry !== null ? { "retry-after": String(retry) } : {}), ...extraHeaders },
  body: { error: { code, message: message ?? MESSAGES.errors[code], retry_after_s: retry } },
});
const noBody = { status: 404, headers: { "content-length": "0" }, body: null };
const ok = (status, body, extra = {}) => ({ status, headers: { ...JSONH, ...extra }, body });
const WWW = { "www-authenticate": 'Bearer realm="agent-browser-jobs"' };

const steps = [];
let n = 0;
const http = (note, as, request, answer) => steps.push({ id: `c${++n}`, note, as: callers[as].name, request, answer });
let k = 0;
const control = (note, line, res, effects) => steps.push({ id: `k${++k}`, note, control: line, res, ...(effects ? { effects } : {}) });
const by = (kind, via) => ({ kind, user: "ann", via });
const get = (as, path, kk = callers[as].key) => ({ method: "GET", path, headers: reqHeaders(kk), body: null });
const del = (as, path) => ({ method: "DELETE", path, headers: reqHeaders(callers[as].key), body: null });
const post = (as, body, path = "/jobs/v1/jobs", headers) => ({ method: "POST", path, headers: headers ?? postHeaders(callers[as].key), body });

const kindItem = (o) => ({ kind: o.kind, state: o.state, reason: o.reason ?? null, paused_at: o.paused_at ?? null, next_start_at: o.next_start_at ?? null, max_result_bytes: RESULT_BYTES, open_jobs: o.open_jobs });
const callerItem = (c) => ({ caller_id: c.caller_id, fingerprint: c.fingerprint, job_kinds: c.job_kinds });
const kindsLine = (li, ts) => [{ job_kind: LI, on: li }, { job_kind: TS, on: ts }];

function readData(o) {
  const all = [...o.jobs].sort((a, b) => (a[0].created_at < b[0].created_at ? 1 : a[0].created_at > b[0].created_at ? -1 : a[0].job_id < b[0].job_id ? 1 : -1));
  const open = all.filter(([j]) => j.state === "queued" || j.state === "running");
  return {
    state: "ready", agent_text: "Triggered jobs are ready.", operator_text: "Triggered jobs are ready.",
    store: { bytes: all.filter(([j]) => j.result?.state === "ready").reduce((s, [j]) => s + j.result.bytes, 0), reserved_bytes: open.length * RESULT_BYTES, max_bytes: 1073741824, excluded: true },
    gates: o.gates,
    kinds: o.kinds,
    callers: o.callers.map((c) => ({ caller_id: c.caller_id, open_jobs: open.filter(([, x]) => x === c).length, jobs_24h: all.filter(([j, x]) => x === c && inDay(j.created_at, o.now)).length, last_use_at: o.lastUse })),
    jobs: all.map(([j, c]) => ({ job_id: j.job_id, job_kind: j.kind, caller_id: c.caller_id, client_ref: j.client_ref, state: j.state, wait_reason: j.wait_reason, code: j.code, created_at: j.created_at, started_at: j.started_at, ended_at: j.ended_at, purge_at: j.purge_at, result_state: j.result ? j.result.state : null, bytes: j.result ? j.result.bytes : null })),
  };
}
const readKind = (kind, on, state, reason, paused_at, sites) => ({ job_kind: kind, on, state, reason, paused_at, next_start_at: null, max_result_bytes: RESULT_BYTES, sites });

// ---- the steps ----
http("the kinds of the production key: the LinkedIn kind is open; a job runs on the box, so its next start is not known now", "production", get("production", "/jobs/v1/kinds"),
  ok(200, { kinds: [kindItem({ kind: LI, state: "open", open_jobs: 2 })], box: { gates: [] } }));
http("the kinds of the staging key: test.sample-pdf is paused by the stop code of its last job", "staging", get("staging", "/jobs/v1/kinds"),
  ok(200, { kinds: [kindItem({ kind: LI, state: "open", open_jobs: 0 }), kindItem({ kind: TS, state: "paused", reason: "captcha", paused_at: "2026-12-03T13:40:06Z", open_jobs: 1 })], box: { gates: [] } }));
for (const [name, label] of [["done", "done, result ready"], ["run", "running"], ["queued", "queued behind the running job"], ["ack", "done, result acknowledged"], ["failed", "failed, a final code"], ["cancelled", "cancelled by the caller"], ["expired", "expired"], ["deleted", "done, result deleted on the box before the confirm"]])
  http(`the status of a job: ${label}`, "production", get("production", `/jobs/v1/jobs/${jobs[name].job_id}`), ok(200, clone(jobs[name])));
http("a job of another caller is unknown to this key", "production", get("production", `/jobs/v1/jobs/${jobs.sFailed.job_id}`), err(404, "unknown_job"));
http("an id that is not of the job id form is unknown", "production", get("production", "/jobs/v1/jobs/tj_NOT-AN-ID"), err(404, "unknown_job"));
http("the staging caller sees its own failed job: a stop code", "staging", get("staging", `/jobs/v1/jobs/${jobs.sFailed.job_id}`), ok(200, clone(jobs.sFailed)));
http("a queued job of a paused kind waits with the reason kind_paused", "staging", get("staging", `/jobs/v1/jobs/${jobs.sQueued.job_id}`), ok(200, clone(jobs.sQueued)));
http("the result of a done job: the file bytes, unchanged", "production", get("production", `/jobs/v1/jobs/${jobs.done.job_id}/result`),
  { status: 200, headers: { "content-type": "application/pdf", "content-length": String(PDF.bytes), "content-disposition": 'attachment; filename="Profile.pdf"', "x-content-sha256": PDF.sha256, "cache-control": "no-store" }, bodyBase64: PDF.base64 });
for (const [name, status, code] of [["queued", 409, "not_done"], ["run", 409, "not_done"], ["failed", 409, "no_result"], ["cancelled", 409, "no_result"], ["expired", 409, "no_result"], ["ack", 410, "result_gone"], ["deleted", 410, "result_gone"]])
  http(`the result of a job in the state ${jobs[name].state}${jobs[name].result ? ` (${jobs[name].result.state})` : ""}`, "production", get("production", `/jobs/v1/jobs/${jobs[name].job_id}/result`), err(status, code));

const newP = job({ job_id: newJobIds[0], kind: LI, client_ref: "read-000126", state: "queued", created_at: NOW, wait_reason: "one_at_a_time", poll_after_s: 60 });
const submitP = { kind: LI, params: { url: profile("example-person-4d5e6f") }, client_ref: "read-000126" };
http("a new job: 202 with Location; it waits for the running job", "production", post("production", submitP), ok(202, clone(newP), { location: `/jobs/v1/jobs/${newP.job_id}` }));
http("the same submit again (a lost answer): 200 with the same job", "production", post("production", submitP), ok(200, clone(newP)));
http("the same client_ref with other params: a trailing / is another value", "production", post("production", { ...submitP, params: { url: profile("example-person-4d5e6f") + "/" } }), err(409, "client_ref_conflict"));
http("a retry of an ended job with its old client_ref gets the old job: a retry needs a new client_ref", "production", post("production", { kind: LI, params: params.done, client_ref: "read-000123" }), ok(200, clone(jobs.done)));
http("bad params: the message names the field", "production", post("production", { kind: LI, params: { url: profile("example-person-5e6f7a") + "?trk=x" }, client_ref: "read-000127" }), err(422, "invalid_params", invalidParams("params.url")));
http("a body that is not JSON", "production", { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key), bodyText: "{\"kind\":" }, err(400, "bad_request", badRequest("the body is not a JSON object")));
http("an unknown field", "production", post("production", { ...submitP, client_ref: "read-000128", priority: 1 }), err(400, "bad_request", badRequest("the field priority is unknown")));
http("a missing field", "production", post("production", { params: submitP.params, client_ref: "read-000128" }), err(400, "bad_request", badRequest("the field kind is missing")));
http("a client_ref with a space", "production", post("production", { ...submitP, client_ref: "read 000128" }), err(400, "bad_request", badRequest("the field client_ref is not valid")));
http("a client_ref of 65 characters", "production", post("production", { ...submitP, client_ref: "r".repeat(65) }), err(400, "bad_request", badRequest("the field client_ref is not valid")));
http("expires_in_s under 60", "production", post("production", { ...submitP, client_ref: "read-000128", expires_in_s: 59 }), err(400, "bad_request", badRequest("the field expires_in_s is not valid")));
http("expires_in_s over 604800", "production", post("production", { ...submitP, client_ref: "read-000128", expires_in_s: 604801 }), err(400, "bad_request", badRequest("the field expires_in_s is not valid")));
http("expires_in_s that is not a whole number", "production", post("production", { ...submitP, client_ref: "read-000128", expires_in_s: 60.5 }), err(400, "bad_request", badRequest("the field expires_in_s is not valid")));
http("a Content-Type that is not JSON", "production", post("production", { ...submitP, client_ref: "read-000128" }, "/jobs/v1/jobs", postHeaders(P.key, { "content-type": "text/plain" })), err(400, "bad_request", badRequest("the Content-Type is not application/json")));
http("a query string", "production", post("production", { ...submitP, client_ref: "read-000128" }, "/jobs/v1/jobs?debug=1"), err(400, "bad_request", badRequest("the request has a query string")));
http("a GET with a body", "production", { method: "GET", path: "/jobs/v1/kinds", headers: postHeaders(P.key), body: {} }, err(400, "bad_request", badRequest("this method takes no body")));
http("a kind that is not on this key", "production", post("production", { kind: TS, params: { url: profile("example-person-4d5e6f") }, client_ref: "read-000128" }), err(403, "forbidden"));
http("a kind that does not exist gets the same answer", "production", post("production", { kind: "example.other-kind", params: {}, client_ref: "read-000128" }), err(403, "forbidden"));
for (const [why, p, field] of [
  ["a field that the kind does not have", { url: profile("example-person-4d5e6f"), mode: "fast" }, "params.mode"],
  ["the host without www", { url: "https://linkedin.com/in/example-person-4d5e6f" }, "params.url"],
  ["http in place of https", { url: "http://www.linkedin.com/in/example-person-4d5e6f" }, "params.url"],
  ["a handle of 2 characters", { url: profile("ex") }, "params.url"],
  ["a fragment", { url: profile("example-person-4d5e6f") + "#top" }, "params.url"],
  ["another path of the site", { url: "https://www.linkedin.com/company/example-company" }, "params.url"],
  ["another site", { url: "https://www.example.com/in/example-person-4d5e6f" }, "params.url"],
  ["a % that does not start two hex digits", { url: profile("example-person-%zz") }, "params.url"],
  ["escaped dots, which a browser reads as ..", { url: profile("%2e%2e") }, "params.url"],
  ["an escape of an ASCII character (a slash)", { url: profile("example%2fperson") }, "params.url"],
  ["an overlong form of a dot, which strict UTF-8 refuses", { url: profile("example%C0%AEperson") }, "params.url"],
  ["no url", {}, "params.url"],
])
  http(`invalid params: ${why}`, "production", post("production", { kind: LI, params: p, client_ref: "read-000128" }), err(422, "invalid_params", invalidParams(field)));

const cancelledQ = job({ ...jobs.queued, state: "cancelled", code: "cancelled_by_caller", ended_at: NOW });
http("cancel a queued job", "production", del("production", `/jobs/v1/jobs/${jobs.queued.job_id}`), ok(200, clone(cancelledQ)));
http("cancel it again: the job, unchanged", "production", del("production", `/jobs/v1/jobs/${jobs.queued.job_id}`), ok(200, clone(cancelledQ)));
http("cancel a running job", "production", del("production", `/jobs/v1/jobs/${jobs.run.job_id}`), err(409, "job_running"));
http("cancel a job that ended: the job, unchanged", "production", del("production", `/jobs/v1/jobs/${jobs.done.job_id}`), ok(200, clone(jobs.done)));
http("confirm a result: the box deletes the file", "production", del("production", `/jobs/v1/jobs/${jobs.done.job_id}/result`), { status: 204, headers: { "cache-control": "no-store" }, body: null });
const ackDone = clone(jobs.done); ackDone.result.state = "acknowledged";
http("the status after the confirm", "production", get("production", `/jobs/v1/jobs/${jobs.done.job_id}`), ok(200, ackDone));
http("the result after the confirm", "production", get("production", `/jobs/v1/jobs/${jobs.done.job_id}/result`), err(410, "result_gone"));
http("confirm again: 204, the file is already gone", "production", del("production", `/jobs/v1/jobs/${jobs.done.job_id}/result`), { status: 204, headers: { "cache-control": "no-store" }, body: null });
http("confirm a result of a cancelled job", "production", del("production", `/jobs/v1/jobs/${jobs.queued.job_id}/result`), err(409, "no_result"));
http("confirm a result of a running job", "production", del("production", `/jobs/v1/jobs/${jobs.run.job_id}/result`), err(409, "not_done"));
http("confirm a result of another caller's job", "production", del("production", `/jobs/v1/jobs/${jobs.sFailed.job_id}/result`), err(404, "unknown_job"));
for (const [method, path, allow] of [["PUT", "/jobs/v1/jobs", "POST"], ["GET", "/jobs/v1/jobs", "POST"], ["POST", "/jobs/v1/kinds", "GET"], ["PATCH", `/jobs/v1/jobs/${jobs.done.job_id}`, "GET, DELETE"], ["POST", `/jobs/v1/jobs/${jobs.done.job_id}/result`, "GET, DELETE"]])
  http(`${method} on ${path.replace(jobs.done.job_id, "{job_id}")}`, "production", { method, path, headers: reqHeaders(P.key), body: null }, err(405, "method_not_allowed", null, null, { allow }));
http("a path of no route: 404 with no body", "production", get("production", "/jobs/v1/other"), noBody);
http("a path with one part more: 404 with no body", "production", get("production", `/jobs/v1/jobs/${jobs.done.job_id}/result/more`), noBody);
http("test.sample-pdf with an unknown fail_with: params come before the kind's pause", "staging", post("staging", { kind: TS, params: { url: profile("example-person-7a8b9c"), fail_with: "no_such_code" }, client_ref: "staging-0003" }), err(422, "invalid_params", invalidParams("params.fail_with")));
http("a new job of a paused kind", "staging", post("staging", { kind: TS, params: { url: profile("example-person-7a8b9c") }, client_ref: "staging-0003" }), err(503, "kind_paused"));
http("the repeat of a submit of a job that waits in a paused kind: 200 with that job", "staging", post("staging", { kind: TS, params: params.sQueued, client_ref: "staging-0002" }), ok(200, clone(jobs.sQueued)));
const newS = job({ job_id: newJobIds[1], kind: LI, client_ref: "staging-0004", state: "queued", created_at: NOW, expires_in_s: 3600, wait_reason: "one_at_a_time", poll_after_s: 60 });
http("the staging caller's LinkedIn job", "staging", post("staging", { kind: LI, params: { url: profile("example-person-6f7a8b") }, client_ref: "staging-0004", expires_in_s: 3600 }), ok(202, clone(newS), { location: `/jobs/v1/jobs/${newS.job_id}` }));

control("an agent holds all triggered jobs (a lowering act)", { t: "req", id: "k1", op: "jobs_hold", by: by("token", "cli"), hold: true }, { t: "res", id: "k1", ok: true, data: {} });
http("the kinds while the hold holds", "production", get("production", "/jobs/v1/kinds"),
  ok(200, { kinds: [kindItem({ kind: LI, state: "held", reason: "operator_hold", open_jobs: 2 })], box: { gates: ["operator_hold"] } }));
http("a queued job names the hold", "production", get("production", `/jobs/v1/jobs/${newP.job_id}`), ok(200, { ...clone(newP), wait_reason: "operator_hold" }));
control("an agent cannot release the hold (a widening act)", { t: "req", id: "k2", op: "jobs_hold", by: by("token", "cli"), hold: false }, { t: "res", id: "k2", ok: false, error: "not the operator" });
control("the operator releases the hold (password login)", { t: "req", id: "k3", op: "jobs_hold", by: by("operator", "web"), hold: false }, { t: "res", id: "k3", ok: true, data: {} });
control("the daemon's gate facts", { t: "req", id: "k4", op: "jobs_gates", by: by("daemon", "daemon"), gates: { quiet_until: null, battery: false } }, { t: "res", id: "k4", ok: true, data: {} });
control("the LinkedIn kind goes off (a lowering act): its queued jobs end cancelled, kind_off; the running job finishes",
  { t: "req", id: "k5", op: "jobs_kinds", by: by("daemon", "daemon"), enabled: true, kinds: kindsLine(false, true) },
  { t: "res", id: "k5", ok: true, data: {} }, { cancelled: [{ job_id: newP.job_id, code: "kind_off" }, { job_id: newS.job_id, code: "kind_off" }] });
const offP = job({ ...newP, state: "cancelled", code: "kind_off", ended_at: NOW });
http("the queued job after the kind's off", "production", get("production", `/jobs/v1/jobs/${newP.job_id}`), ok(200, clone(offP)));
http("a new job of a kind that is off", "production", post("production", { kind: LI, params: { url: profile("example-person-5e6f7a") }, client_ref: "read-000129" }), err(503, "kind_off"));
http("the kinds: off", "production", get("production", "/jobs/v1/kinds"),
  ok(200, { kinds: [kindItem({ kind: LI, state: "off", open_jobs: 1 })], box: { gates: [] } }));
control("the daemon turns the kind on again with no operator: a widening, refused", { t: "req", id: "k6", op: "jobs_kinds", by: by("daemon", "daemon"), enabled: true, kinds: kindsLine(true, true) },
  { t: "res", id: "k6", ok: false, error: "not the operator" });
control("the staging caller is revoked (a lowering act): its key stops at once, its queued jobs end cancelled, key_revoked, and its results are deleted",
  { t: "req", id: "k7", op: "jobs_callers", by: by("daemon", "daemon"), callers: [callerItem(P)] },
  { t: "res", id: "k7", ok: true, data: {} }, { cancelled: [{ job_id: jobs.sQueued.job_id, code: "key_revoked" }], deleted: [] });
http("the revoked key", "staging", get("staging", "/jobs/v1/kinds"), err(401, "unauthorized", null, null, WWW));
control("New key for the production caller: a new fingerprint is a widening, so it needs the operator; the old key stops at once",
  { t: "req", id: "k8", op: "jobs_callers", by: by("operator", "web"), callers: [{ ...callerItem(P), fingerprint: fp(otherKeys.rotated) }] },
  { t: "res", id: "k8", ok: true, data: {} });
http("the old key after New key", "production", get("production", "/jobs/v1/kinds"), err(401, "unauthorized", null, null, WWW));
http("the new key sees the caller's jobs", "production", get("production", `/jobs/v1/jobs/${jobs.run.job_id}`, otherKeys.rotated), ok(200, clone(jobs.run)));
control("an agent pauses a kind (the API token): a lowering act", { t: "req", id: "k9", op: "jobs_pause", by: by("token", "cli"), job_kind: LI }, { t: "res", id: "k9", ok: true, data: {} },
  { events: [{ t: "ev", ev: "jobs_paused", job_kind: LI, code: "paused_on_box", at: NOW, by: by("token", "cli") }] });
control("an agent cannot resume a kind", { t: "req", id: "k10", op: "jobs_resume", by: by("token", "cli"), job_kind: LI }, { t: "res", id: "k10", ok: false, error: "not the operator" });
control("the operator resumes the kind (password login)", { t: "req", id: "k11", op: "jobs_resume", by: by("operator", "web"), job_kind: LI }, { t: "res", id: "k11", ok: true, data: {} });
control("an agent cannot cancel a running job", { t: "req", id: "k12", op: "jobs_cancel", by: by("token", "cli"), job: jobs.run.job_id }, { t: "res", id: "k12", ok: false, error: "the job runs" });
control("a cancel of a job that the service does not have", { t: "req", id: "k13", op: "jobs_cancel", by: by("operator", "web"), job: jobId("p-none") }, { t: "res", id: "k13", ok: false, error: "no such job" });
control("an agent cannot delete a result", { t: "req", id: "k14", op: "jobs_result_delete", by: by("token", "cli"), job: jobs.done.job_id }, { t: "res", id: "k14", ok: false, error: "not the operator" });
control("the operator deletes a result that is already gone: ok", { t: "req", id: "k15", op: "jobs_result_delete", by: by("operator", "web"), job: jobs.done.job_id }, { t: "res", id: "k15", ok: true, data: {} });
control("the operator's delete of a result of a failed job", { t: "req", id: "k16", op: "jobs_result_delete", by: by("operator", "web"), job: jobs.failed.job_id }, { t: "res", id: "k16", ok: false, error: "the job has no result" });

const sQrev = job({ ...jobs.sQueued, state: "cancelled", code: "key_revoked", ended_at: NOW });
const offS = job({ ...newS, state: "cancelled", code: "kind_off", ended_at: NOW });
control("the read of the jobs (for the web viewer's page and agentwatch jobs): never a link, a file or a fingerprint", { t: "req", id: "k17", op: "jobs_get", by: by("token", "cli") },
  { t: "res", id: "k17", ok: true, data: readData({
    now: NOW, gates: [], lastUse: NOW,
    jobs: [[offS, S], [offP, P], [sQrev, S], [cancelledQ, P], [jobs.run, P], [ackDone, P], [jobs.sFailed, S], [jobs.cancelled, P], [jobs.failed, P], [jobs.ack, P], [jobs.deleted, P], [jobs.expired, P]],
    callers: [P],
    kinds: [readKind(LI, false, "off", null, null, ["linkedin.com"]), readKind(TS, true, "paused", "captcha", "2026-12-03T13:40:06Z", [])],
  }) });
control("the feature goes off on the box (a lowering act)", { t: "req", id: "k18", op: "jobs_kinds", by: by("daemon", "daemon"), enabled: false, kinds: [{ job_kind: TS, on: true }] }, { t: "res", id: "k18", ok: true, data: {} });
http("every path answers 404 with no body while the feature is off", "production", get("production", "/jobs/v1/kinds", otherKeys.rotated), noBody);

// ---- single calls ----
const alone = [];
alone.push({ id: "a1", note: "the store has no room for the result limit of the new job's kind: 507", given: { store_bytes: 1073741824 - RESULT_BYTES + 1, reserved_bytes: 0 }, as: P.name,
  request: post("production", { kind: LI, params: { url: profile("example-person-5e6f7a") }, client_ref: "read-000130" }), answer: err(507, "store_full") });
alone.push({ id: "a2", note: "the service has had no jobs_callers, jobs_kinds or jobs_gates since its start: 503", given: { snapshots: false }, as: P.name,
  request: get("production", "/jobs/v1/kinds"), answer: err(503, "unavailable", null, 30) });
alone.push({ id: "a3", note: "a queued job that has not started by its expires_at ends expired, with ended_at its expires_at (the fake ends no other job by the clock)", given: { now: add(jobs.queued.expires_at, 1) }, as: P.name,
  request: get("production", `/jobs/v1/jobs/${jobs.queued.job_id}`), answer: ok(200, job({ ...jobs.queued, state: "expired", code: "expired" })) });
alone.push({ id: "a4", note: "the service's own check of the body size, for a body that reaches it over 16384 bytes", given: {}, as: P.name,
  request: { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key, { "content-length": "16385" }), bodyBytes: 16385 }, answer: err(413, "too_large") });
const restartAt = add(NOW, 30);
alone.push({ id: "a5", note: "the service restarted while a job ran: at its next start the job ends failed, browser_error", given: { now: restartAt, restart: true }, as: P.name,
  request: get("production", `/jobs/v1/jobs/${jobs.run.job_id}`), answer: ok(200, job({ ...jobs.run, state: "failed", code: "browser_error", ended_at: restartAt })) });

// ---- the gateway's admission (agentwatch's side), each from a fresh state ----
const g = [];
const gw = (note, given, source, via, request, answer) => g.push({ id: `g${g.length + 1}`, note, given, source, via, request, answer });
const fresh = { key_requests_60s: 0, refusals_600s: 0, service: "up", feature: "on", callers: true };
gw("a request that passes: the gateway passes it to the service", fresh, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds"), { forward: true });
gw("a source address inside the caller's CIDR (IPv6)", fresh, "2001:db8::25", "tunnel", get("production", "/jobs/v1/kinds"), { forward: true });
gw("a source address inside the caller's CIDR (IPv4)", fresh, "192.0.2.14", "tunnel", get("staging", "/jobs/v1/kinds"), { forward: true });
gw("a source address just outside the caller's CIDR", fresh, "192.0.2.16", "tunnel", get("staging", "/jobs/v1/kinds"), err(403, "forbidden"));
gw("off the tunnel: 404 with no body, as when the feature is off", fresh, "192.0.2.10", "direct", get("production", "/jobs/v1/kinds"), noBody);
gw("the feature's switch is off", { ...fresh, feature: "off" }, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds"), noBody);
gw("an encoded slash", fresh, "192.0.2.10", "tunnel", get("production", "/jobs/v1/jobs%2Fx"), noBody);
gw("an encoded dot", fresh, "192.0.2.10", "tunnel", get("production", "/jobs/v1/%2e%2e/kinds"), noBody);
gw("a path with a dot part", fresh, "192.0.2.10", "tunnel", get("production", "/jobs/v1/../v1/kinds"), noBody);
gw("a cookie", fresh, "192.0.2.10", "tunnel", { ...get("production", "/jobs/v1/kinds"), headers: reqHeaders(P.key, { cookie: "a=b" }) }, err(403, "forbidden"));
gw("an Origin header", fresh, "192.0.2.10", "tunnel", { ...get("production", "/jobs/v1/kinds"), headers: reqHeaders(P.key, { origin: "https://www.example.com" }) }, err(403, "forbidden"));
gw("no key", fresh, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null), body: null }, err(401, "unauthorized", null, null, WWW));
gw("two Authorization headers", fresh, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null, { authorization: [`Bearer ${P.key}`, `Bearer ${P.key}`] }), body: null }, err(401, "unauthorized", null, null, WWW));
gw("a key that is not of the form", fresh, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null, { authorization: "Bearer abj1_short" }), body: null }, err(401, "unauthorized", null, null, WWW));
gw("another scheme", fresh, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null, { authorization: `Basic ${P.key}` }), body: null }, err(401, "unauthorized", null, null, WWW));
gw("a key of the form that no caller has", fresh, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds", otherKeys.unknown), err(401, "unauthorized", null, null, WWW));
gw("an agentwatch API token never opens these paths", fresh, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null, { authorization: "Bearer abt1_dGVzdCwgbm90IGEgdG9rZW46IHdlYi0xLi4uLi4uLi4" }), body: null }, err(401, "unauthorized", null, null, WWW));
gw("a source address that is not on the caller's list", fresh, "198.51.100.7", "tunnel", get("production", "/jobs/v1/kinds"), err(403, "forbidden"));
gw("the 61st request of the key in 60 s", { ...fresh, key_requests_60s: 60, oldest_key_request_age_s: 48 }, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds"), err(429, "rate_limited", null, 12));
gw("a source address with 10 of the gateway's own refusals in 10 minutes", { ...fresh, refusals_600s: 10, oldest_refusal_age_s: 420 }, "198.51.100.7", "tunnel", get("production", "/jobs/v1/kinds"), err(429, "rate_limited", null, 180));
gw("a body over 16384 bytes", fresh, "192.0.2.10", "tunnel", { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key, { "content-length": "16385" }), bodyBytes: 16385 }, err(413, "too_large"));
gw("a body of 16384 bytes passes", fresh, "192.0.2.10", "tunnel", { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key, { "content-length": "16384" }), bodyBytes: 16384 }, { forward: true });
gw("a chunked body over 16384 bytes: the gateway counts it before the forward", fresh, "192.0.2.10", "tunnel", { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key, { "transfer-encoding": "chunked" }), bodyBytes: 16385 }, err(413, "too_large"));
gw("a chunked body of 200 bytes passes, read whole before the forward", fresh, "192.0.2.10", "tunnel", { method: "POST", path: "/jobs/v1/jobs", headers: postHeaders(P.key, { "transfer-encoding": "chunked" }), bodyBytes: 200 }, { forward: true });
gw("the service does not answer", { ...fresh, service: "down" }, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds"), err(503, "unavailable", null, 30));
gw("the gateway has no callers of the daemon since its start: 503, never 401", { ...fresh, callers: false }, "192.0.2.10", "tunnel", get("production", "/jobs/v1/kinds"), err(503, "unavailable", null, 30));
gw("no callers yet, and a key that is not of the form: check 5 comes first", { ...fresh, callers: false }, "192.0.2.10", "tunnel", { method: "GET", path: "/jobs/v1/kinds", headers: reqHeaders(null, { authorization: "Bearer abj1_short" }), body: null }, err(401, "unauthorized", null, null, WWW));
gw("a reset after the first byte went to the agent door: 502 with no body", { ...fresh, service: "reset" }, "192.0.2.10", "tunnel", post("production", { kind: LI, params: { url: profile("example-person-5e6f7a") }, client_ref: "read-000131" }), { status: 502, headers: { "content-length": "0" }, body: null });
gw("no answer head within 30 s: 504 with no body", { ...fresh, service: "silent" }, "192.0.2.10", "tunnel", post("production", { kind: LI, params: { url: profile("example-person-5e6f7a") }, client_ref: "read-000131" }), { status: 504, headers: { "content-length": "0" }, body: null });

// ---- the queue cases ----
const qjob = (label, kind, created_at, expires_in_s = 172800) => ({ job_id: jobId(label), kind, created_at, expires_at: add(created_at, expires_in_s) });
const qA = qjob("q-li-1", LI, "2026-12-03T14:00:00Z"), qB = qjob("q-ts-1", TS, "2026-12-03T14:01:00Z"), qC = qjob("q-li-2", LI, "2026-12-03T14:02:00Z");
const [qTie1, qTie2] = [qjob("q-ts-2", TS, "2026-12-03T14:03:00Z"), qjob("q-li-3", LI, "2026-12-03T14:03:00Z")].sort((a, b) => (a.job_id < b.job_id ? -1 : 1));
const qQuiet1 = qjob("q-li-4", LI, "2026-12-03T10:00:00Z"), qQuiet2 = qjob("q-ts-3", TS, "2026-12-03T10:10:00Z");
const qOld = qjob("q-li-5", LI, "2026-12-03T13:00:00Z", 3600);
const qbase = { running: null, paused: [], hold: false, browser_off: false, quiet_until: null, battery: false, gates_at: "2026-12-03T14:04:30Z", connected: true, browser_held: false, browser_starting: false, extension_update: false, incognito_access: false, private_window: false };
const qc = [];
const queueCase = (note, given, expect, now = NOW) => qc.push({ id: `q${qc.length + 1}`, note, now, given: { ...qbase, ...given }, expect });
const waits = (j, wait_reason, not_before, poll_after_s) => ({ job_id: j.job_id, state: "queued", wait_reason, not_before, poll_after_s });
const starts = (j, now = NOW) => waits(j, null, now, 15);
const unknown = (j, reason) => waits(j, reason, null, 60);
queueCase("one at a time over two kinds: a job of one kind runs, so a job of the other kind waits", { running: { kind: LI }, queue: [qB] }, [unknown(qB, "one_at_a_time")]);
queueCase("the queue order over two kinds: the oldest job starts first, and the others wait", { queue: [qA, qB, qC] }, [starts(qA), unknown(qB, "one_at_a_time"), unknown(qC, "one_at_a_time")]);
queueCase("the same created_at: the lower job_id starts first", { queue: [qTie2, qTie1] }, [unknown(qTie2, "one_at_a_time"), starts(qTie1)]);
queueCase("a paused kind holds only its own jobs: a job of the other kind starts", { paused: [TS], queue: [qB, qC] }, [unknown(qB, "kind_paused"), starts(qC)]);
queueCase("a quiet window while Chrome runs (no start hold): the first job waits until its end, and the end of the next one is not known", { gates_at: "2026-12-03T10:19:40Z", quiet_until: "2026-12-03T11:00:00Z", queue: [qQuiet1, qQuiet2] },
  [waits(qQuiet1, "quiet_window", "2026-12-03T11:00:00Z", 300), unknown(qQuiet2, "quiet_window")], "2026-12-03T10:20:00Z");
queueCase("a quiet window that ends in 10 s: poll_after_s is at least 15", { gates_at: "2026-12-03T10:59:40Z", quiet_until: "2026-12-03T11:00:00Z", queue: [qQuiet1] },
  [waits(qQuiet1, "quiet_window", "2026-12-03T11:00:00Z", 15)], "2026-12-03T10:59:50Z");
queueCase("the battery gate", { battery: true, queue: [qA] }, [unknown(qA, "battery")]);
queueCase("the hold", { hold: true, queue: [qA] }, [unknown(qA, "operator_hold")]);
queueCase("the operator's switch of the agent browser is off (C12 config enabled false)", { browser_off: true, queue: [qA] }, [unknown(qA, "browser_off")]);
queueCase("the gates are 91 s old: not known", { gates_at: "2026-12-03T14:03:29Z", queue: [qA] }, [unknown(qA, "gates_unknown")]);
queueCase("the gates are 90 s old: still known", { gates_at: "2026-12-03T14:03:30Z", queue: [qA] }, [starts(qA)]);
queueCase("no control connection: the gates are not known", { connected: false, queue: [qA] }, [unknown(qA, "gates_unknown")]);
queueCase("the order of the reasons: the kind's pause, then the box's gates in their order", { paused: [LI], hold: true, browser_off: true, battery: true, quiet_until: "2026-12-03T14:30:00Z", queue: [qA, qB] },
  [unknown(qA, "kind_paused"), unknown(qB, "operator_hold")]);
queueCase("the agent browser starts for the first job: browser_starting, and the next job waits for it", { browser_starting: true, queue: [qA, qB] }, [unknown(qA, "browser_starting"), unknown(qB, "one_at_a_time")]);
queueCase("the receiver's hello has no feature job (the running Chrome holds an older receiver after a new pin): each queued job of a kind with sites waits extension_update with no failure, and holds no job of a kind with no browser", { extension_update: true, queue: [qA, qB, qC] },
  [unknown(qA, "extension_update"), starts(qB), unknown(qC, "extension_update")]);
queueCase("the receiver lacks incognito access in the profile that runs the jobs: each queued job of a kind with sites waits incognito_access, and holds no job of a kind with no browser", { incognito_access: true, queue: [qA, qB, qC] },
  [unknown(qA, "incognito_access"), starts(qB), unknown(qC, "incognito_access")]);
queueCase("the order of the reasons of the job window: extension_update before incognito_access, and both after the box's gates", { extension_update: true, incognito_access: true, battery: true, queue: [qA, qC] },
  [unknown(qA, "battery"), unknown(qC, "battery")]);
queueCase("both waits of the job window: extension_update comes first", { extension_update: true, incognito_access: true, queue: [qA] }, [unknown(qA, "extension_update")]);
queueCase("the first job's turn has come, and its job window waits for the one private window (a sign-in act, a PageFetch, a card payment, the operator's own private window, or a left job window): private_window, and the next job waits for it", { private_window: true, queue: [qA, qB] },
  [unknown(qA, "private_window"), unknown(qB, "one_at_a_time")]);
queueCase("the expiry: a job past its expires_at ends expired and holds no other job", { queue: [qOld, qB] },
  [{ job_id: qOld.job_id, state: "expired", wait_reason: null, not_before: null, poll_after_s: null }, starts(qB)]);
queueCase("C12's start hold (control false): a job of a kind that needs the agent browser waits browser_held and holds no job of a kind with no browser", { browser_held: true, queue: [qA, qB] }, [unknown(qA, "browser_held"), starts(qB)]);
queueCase("a quiet window with C12's start hold and no Chrome (the daemon's control false): the known end wins over browser_held; the held job still holds no job of a kind with no browser, so that job gives the window's end too (each not_before is the earliest start; at the end the first job that nothing holds starts)",
  { gates_at: "2026-12-03T10:19:40Z", quiet_until: "2026-12-03T11:00:00Z", browser_held: true, queue: [qQuiet1, qQuiet2] },
  [waits(qQuiet1, "quiet_window", "2026-12-03T11:00:00Z", 300), waits(qQuiet2, "quiet_window", "2026-12-03T11:00:00Z", 300)], "2026-12-03T10:20:00Z");

// ---- the job window's sentences (jobs_get keeps state ready) ----
const WAIT_TEXTS = {
  extension_update: "Triggered jobs wait: the running agent Chrome has an older agent extension with no job window; the agent Chrome's next start loads the new one (a stop and a start of the agent browser give it now; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold).",
  incognito_access: "Triggered jobs wait: the agent extension lacks incognito access in the agent Chrome.",
  incognito_steps: {
    service: "The service's next start of the agent Chrome gives this access: a stop and a start of the agent browser give it now.",
    operator: "In the agent Chrome, open chrome://extensions, click Details of the agent extension and turn on 'Allow in Incognito'.",
  },
  private_window: "Another private window is open in the agent browser: a sign-in act, a PageFetch, a card payment (it holds the window until the operator answers it), or the operator's own private window.",
  left: "A triggered job's private window did not close in the agent Chrome (<why>). The service tries again every 30 s; a stop and a start of the agent browser end it; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold.",
};
const leftText = (why) => WAIT_TEXTS.left.replace("<why>", why);
const readTexts = (t) => ({ state: "ready", agent_text: t, operator_text: t });
const waiting = {
  note: "jobs_get on the state of the steps' start (its queued job of linkedin.profile-pdf) with the job window's facts of given: the receiver's hello has no feature job (extension_update), the access check finds no incognito access with its step (incognito_access), a job window that a failed job_end left with its why (left). state stays ready, and both texts are each sentence that applies, in the order of the wait reasons, one space apart.",
  texts: WAIT_TEXTS,
  cases: [
    { note: "an older receiver", given: { extension_update: true, incognito_access: false, step: "service", left: null }, read: readTexts(WAIT_TEXTS.extension_update) },
    { note: "no incognito access on Linux", given: { extension_update: false, incognito_access: true, step: "service", left: null }, read: readTexts(`${WAIT_TEXTS.incognito_access} ${WAIT_TEXTS.incognito_steps.service}`) },
    { note: "no incognito access on the Mac", given: { extension_update: false, incognito_access: true, step: "operator", left: null }, read: readTexts(`${WAIT_TEXTS.incognito_access} ${WAIT_TEXTS.incognito_steps.operator}`) },
    { note: "a left job window", given: { extension_update: false, incognito_access: false, step: "service", left: "timeout" }, read: readTexts(leftText("timeout")) },
    { note: "all three, in the order of the wait reasons", given: { extension_update: true, incognito_access: true, step: "service", left: "job not closed" },
      read: readTexts(`${WAIT_TEXTS.extension_update} ${WAIT_TEXTS.incognito_access} ${WAIT_TEXTS.incognito_steps.service} ${leftText("job not closed")}`) },
  ],
};

// ---- the two boxes ----
const cf = (status) => ({ sent: true, status, body: "cloudflare", code: null });
const typed = (status, code) => ({ sent: true, status, body: "error", code });
const noAnswer = (sent, failure) => ({ sent, status: null, body: null, code: null, failure });
const theJob = (status) => ({ sent: true, status, body: "job", code: null });
const boxAnswers = [
  ["a DNS failure: the request is never sent", noAnswer(false, "dns"), "fallback"],
  ["a refused TCP connect", noAnswer(false, "connect_refused"), "fallback"],
  ["a TLS handshake failure", noAnswer(false, "tls"), "fallback"],
  ["Cloudflare's 530: the tunnel is down", cf(530), "fallback"],
  ["503 unavailable: nothing is stored", typed(503, "unavailable"), "fallback"],
  ["Cloudflare's 502: the origin can drop the connection after it took the request", cf(502), "repeat"],
  ["Cloudflare's 504", cf(504), "repeat"],
  ["Cloudflare's 524", cf(524), "repeat"],
  ["a read timeout after the request was sent", noAnswer(true, "read_timeout"), "repeat"],
  ["a reset after the request was sent", noAnswer(true, "reset"), "repeat"],
  ["401 unauthorized: a configuration error", typed(401, "unauthorized"), "report"],
  ["403 forbidden: a configuration error", typed(403, "forbidden"), "report"],
  ["a 403 page of Cloudflare's own (a client header that Cloudflare refuses): a configuration error", cf(403), "report"],
  ["202: the box took the job", theJob(202), "final"],
  ["200: the same job again", theJob(200), "final"],
  ["503 kind_paused", typed(503, "kind_paused"), "final"],
  ["503 kind_off", typed(503, "kind_off"), "final"],
  ["507 store_full", typed(507, "store_full"), "final"],
  ["400 bad_request", typed(400, "bad_request"), "final"],
  ["409 client_ref_conflict", typed(409, "client_ref_conflict"), "final"],
  ["413 too_large", typed(413, "too_large"), "final"],
  ["422 invalid_params", typed(422, "invalid_params"), "final"],
  ["429 rate_limited: the same client_ref again to the same box after Retry-After", { ...typed(429, "rate_limited"), retry_after_s: 12 }, "final"],
  ["a 404 with no body: the feature is off on the box", { sent: true, status: 404, body: "empty", code: null }, "final"],
  ["the gateway's 502 with no body: a reset after the request went to the service", { sent: true, status: 502, body: "empty", code: null }, "repeat"],
  ["the gateway's 504 with no body: no answer head within 30 s", { sent: true, status: 504, body: "empty", code: null }, "repeat"],
  ["another page of Cloudflare's own (520), which the table does not list", cf(520), "repeat"],
].map(([note, answer, cls], i) => ({ id: `b${i + 1}`, note, answer, class: cls }));
const seqs = [
  ["a repeat, then a refused connect, Cloudflare's 530 and 503 unavailable: none of them is sure for this client_ref; then the box gives the job",
    [[cf(524), "repeat"], [noAnswer(false, "connect_refused"), "repeat"], [cf(530), "repeat"], [typed(503, "unavailable"), "repeat"], [theJob(200), "final"]]],
  ["a sure \"not taken\" first: the job may go to the other box", [[cf(530), "fallback"], [typed(503, "unavailable"), "fallback"]]],
  ["a final answer, then a sure \"not taken\": the client_ref stays with its box", [[typed(429, "rate_limited"), "final"], [cf(530), "repeat"]]],
  ["a repeat, then a typed refusal of the submit: the repeats end", [[noAnswer(true, "read_timeout"), "repeat"], [typed(503, "kind_paused"), "final"]]],
  ["429 rate_limited: final; after Retry-After the same submit goes again to the same box", [[{ ...typed(429, "rate_limited"), retry_after_s: 12 }, "final"], [theJob(202), "final"]]],
].map(([note, list], i) => ({ id: `s${i + 1}`, note, answers: list.map(([answer, cls]) => ({ answer, class: cls })) }));
const workJobs = [
  ["the kind is paused on the primary box: each new job of the same work goes to the primary box again, never to the fallback box",
    [["primary", "read-000200", typed(503, "kind_paused"), "final"], ["primary", "read-000201", typed(503, "kind_paused"), "final"], ["primary", "read-000202", theJob(202), "final"]]],
  ["the primary box is not reachable: after a fallback answer the work goes to the fallback box",
    [["primary", "read-000203", cf(530), "fallback"], ["fallback", "read-000203", theJob(202), "final"]]],
  ["a repeat binds the client_ref to the primary box; a new job after the latest end of that job goes to the primary box first",
    [["primary", "read-000204", cf(524), "repeat"], ["primary", "read-000204", noAnswer(false, "connect_refused"), "repeat"], ["primary", "read-000205", noAnswer(false, "connect_refused"), "fallback"], ["fallback", "read-000205", theJob(202), "final"]]],
].map(([note, list], i) => ({ id: `w${i + 1}`, note, jobs: list.map(([box, client_ref, answer, cls]) => ({ box, client_ref, answer, class: cls })) }));
const firstSubmit = { submitted_at: NOW, expires_in_s: 600 };
const giveUp = { note: "the caller gives up a client_ref that got a repeat answer: the same work goes again, as a new job with a new client_ref, to either box only after that job's latest end", ...firstSubmit, new_job_from: add(NOW, 600 + 120 + 60) };
const otherBox = [
  ["a queued job: its expires_at, plus job_s, plus 60 s", [{ state: "queued", expires_at: "2026-12-03T15:05:00Z" }], "2026-12-03T15:08:00Z"],
  ["a running job: its started_at, plus job_s, plus 60 s", [{ state: "running", started_at: "2026-12-03T14:04:50Z" }], "2026-12-03T14:07:50Z"],
  ["an ended job holds nothing", [{ state: "done" }, { state: "failed" }, { state: "cancelled" }, { state: "expired" }], null],
  ["a submit with no sure answer: queued, with expires_at the first submit's time plus its expires_in_s", [{ state: null, ...firstSubmit }], "2026-12-03T14:18:00Z"],
  ["several jobs: the latest of their times", [{ state: "queued", expires_at: "2026-12-03T14:30:00Z" }, { state: "running", started_at: "2026-12-03T14:04:50Z" }, { state: "done" }], "2026-12-03T14:33:00Z"],
].map(([note, jobsOn, from], i) => ({ id: `o${i + 1}`, note, jobs: jobsOn, from }));

// ---- the C12 additions: the lines that break a field rule ----
const badReqs = [];
const kid = (i) => `x${i}`;
let bi = 0;
const bad = (note, line) => { line.id = kid(++bi); badReqs.push({ note, req: line, res: { t: "res", id: line.id, ok: false, error: "bad request" } }); };
const D = by("daemon", "daemon"), O = by("operator", "web"), K = by("token", "cli");
bad("a key in place of its fingerprint", { t: "req", op: "jobs_callers", by: O, callers: [{ ...callerItem(P), fingerprint: P.key }] });
bad("one fingerprint twice", { t: "req", op: "jobs_callers", by: O, callers: [callerItem(P), { ...callerItem(S), fingerprint: P.fingerprint }] });
bad("one caller_id twice", { t: "req", op: "jobs_callers", by: O, callers: [callerItem(P), { ...callerItem(S), caller_id: P.caller_id }] });
bad("a caller_id that is not of the form", { t: "req", op: "jobs_callers", by: O, callers: [{ ...callerItem(P), caller_id: "caller-production" }] });
bad("a limit of open jobs: the box holds none, so the field is unknown", { t: "req", op: "jobs_callers", by: O, callers: [{ ...callerItem(P), max_open_jobs: 5 }] });
bad("a kind that the service does not have", { t: "req", op: "jobs_callers", by: O, callers: [{ ...callerItem(P), job_kinds: [LI, "example.other-kind"] }] });
bad("one kind twice in a caller", { t: "req", op: "jobs_callers", by: O, callers: [{ ...callerItem(P), job_kinds: [LI, LI] }] });
bad("a gap between jobs: the box holds none, so the field is unknown", { t: "req", op: "jobs_kinds", by: O, enabled: true, kinds: [{ job_kind: LI, on: true, gap_s: 60 }, { job_kind: TS, on: true }] });
bad("a daily cap: the box holds none, so the field is unknown", { t: "req", op: "jobs_kinds", by: O, enabled: true, kinds: [{ job_kind: LI, on: true, max_per_24h: 20 }] });
bad("one kind twice", { t: "req", op: "jobs_kinds", by: O, enabled: true, kinds: [{ job_kind: LI, on: true }, { job_kind: LI, on: false }] });
bad("a quiet_until that is not UTC with Z", { t: "req", op: "jobs_gates", by: D, gates: { quiet_until: "2026-12-03T11:00:00+01:00", battery: false } });
bad("a gate that is not a boolean", { t: "req", op: "jobs_gates", by: D, gates: { quiet_until: null, battery: "no" } });
bad("the hold in jobs_gates: it has its own op", { t: "req", op: "jobs_gates", by: D, gates: { quiet_until: null, battery: false, hold: true } });
bad("a hold that is not a boolean", { t: "req", op: "jobs_hold", by: O, hold: "yes" });
bad("a pause of a kind that the service does not have", { t: "req", op: "jobs_pause", by: K, job_kind: "example.other-kind" });
bad("a cancel with an id that is not of the form", { t: "req", op: "jobs_cancel", by: O, job: "read-000125" });

// ---- the provenance of the additions: each op with each kind; a lowering, a widening and a widening with a lowering part where the cell splits ----
const OK = { ok: true, data: {} };
const NOT_OP = { ok: false, error: "not the operator" };
const BAD = { ok: false, error: "bad request" };
const thirdCaller = { caller_id: callerId("thrd"), fingerprint: fp(otherKeys.third), job_kinds: [TS] };
const startRead = readData({
  now: NOW, gates: [], lastUse: null,
  jobs: Object.entries(jobs).map(([name, j]) => [j, owner[name]]),
  callers: [P, S],
  kinds: [readKind(LI, true, "open", null, null, ["linkedin.com"]), readKind(TS, true, "paused", "captcha", "2026-12-03T13:40:06Z", [])],
});
const line = (op, kind, fields, id) => ({ t: "req", id, op, by: kind === "operator" ? O : kind === "token" ? K : D, ...fields });
const prov = [];
let pi = 0;
const pv = (op, kind, change, fields, res, extra = {}) => {
  const id = `v${++pi}`;
  prov.push({ op, kind, change, ...(extra.given ? { given: extra.given } : {}), req: line(op, kind, fields, id), res: { t: "res", id, ...res }, ...(extra.applied ? { applied: extra.applied } : {}), ...(extra.effects ? { effects: extra.effects } : {}) });
};
const kindOff = (a) => {
  const cancelled = Object.values(jobs).filter((j) => j.state === "queued" && (!a.enabled || !a.kinds.some((k) => k.job_kind === j.kind && k.on))).map((j) => ({ job_id: j.job_id, code: "kind_off" }));
  return cancelled.length ? { effects: { cancelled } } : {};
};
for (const kind of ["operator", "token", "daemon"]) {
  const op = kind === "operator";
  const k = by(kind, kind === "operator" ? "web" : kind === "token" ? "cli" : "daemon");
  pv("jobs_callers", kind, "lowering", { callers: [callerItem(P)] }, OK, { applied: { callers: [callerItem(P)] }, effects: { cancelled: [{ job_id: jobs.sQueued.job_id, code: "key_revoked" }], deleted: [] } });
  pv("jobs_callers", kind, "widening", { callers: [callerItem(P), callerItem(S), thirdCaller] }, op ? OK : NOT_OP, { applied: { callers: op ? [callerItem(P), callerItem(S), thirdCaller] : [callerItem(P), callerItem(S)] } });
  pv("jobs_callers", kind, "widening", { callers: [callerItem(P), thirdCaller] }, op ? OK : NOT_OP, { applied: { callers: op ? [callerItem(P), thirdCaller] : [callerItem(P)] }, effects: { cancelled: [{ job_id: jobs.sQueued.job_id, code: "key_revoked" }], deleted: [] } });
  pv("jobs_kinds", kind, "lowering", { enabled: true, kinds: kindsLine(true, false) }, OK, { applied: { enabled: true, kinds: kindsLine(true, false) }, effects: { cancelled: [{ job_id: jobs.sQueued.job_id, code: "kind_off" }] } });
  pv("jobs_kinds", kind, "widening", { enabled: true, kinds: kindsLine(true, true) }, op ? OK : NOT_OP, { given: { enabled: false }, applied: { enabled: op, kinds: kindsLine(true, true) }, ...kindOff({ enabled: op, kinds: kindsLine(true, true) }) });
  pv("jobs_kinds", kind, "widening", { enabled: true, kinds: kindsLine(false, true) }, op ? OK : NOT_OP, { given: { kinds: kindsLine(true, false) }, applied: { enabled: true, kinds: op ? kindsLine(false, true) : kindsLine(false, false) }, ...kindOff({ enabled: true, kinds: op ? kindsLine(false, true) : kindsLine(false, false) }) });
  pv("jobs_gates", kind, null, { gates: { quiet_until: null, battery: true } }, kind === "daemon" ? OK : BAD);
  pv("jobs_hold", kind, "lowering", { hold: true }, OK, { applied: { hold: true } });
  pv("jobs_hold", kind, "widening", { hold: false }, op ? OK : NOT_OP, { given: { hold: true }, applied: { hold: !op } });
  pv("jobs_pause", kind, null, { job_kind: LI }, OK, { effects: { events: [{ t: "ev", ev: "jobs_paused", job_kind: LI, code: "paused_on_box", at: NOW, by: k }] } });
  pv("jobs_resume", kind, null, { job_kind: TS }, op ? OK : NOT_OP);
  pv("jobs_cancel", kind, null, { job: jobs.queued.job_id }, OK, { effects: { cancelled: [{ job_id: jobs.queued.job_id, code: "cancelled_on_box" }] } });
  pv("jobs_result_delete", kind, null, { job: jobs.done.job_id }, op ? OK : NOT_OP, op ? { effects: { deleted: [jobs.done.job_id] } } : {});
  pv("jobs_get", kind, null, {}, { ok: true, data: startRead });
}
const rotatedP = { ...callerItem(P), fingerprint: fp(otherKeys.rotated) };
const sLosesTs = { ...callerItem(S), job_kinds: [LI] };
const pGainsTs = { ...callerItem(P), job_kinds: [LI, TS] };
const lostTs = { cancelled: [{ job_id: jobs.sQueued.job_id, code: "kind_off" }], deleted: [] };
for (const kind of ["operator", "token", "daemon"]) {
  const op = kind === "operator";
  pv("jobs_callers", kind, "lowering", { callers: [callerItem(P), sLosesTs] }, OK, { applied: { callers: [callerItem(P), sLosesTs] }, effects: lostTs });
  pv("jobs_callers", kind, "widening", { callers: [rotatedP, callerItem(S)] }, op ? OK : NOT_OP, { applied: { callers: [op ? rotatedP : { ...callerItem(P), fingerprint: null }, callerItem(S)] } });
  pv("jobs_callers", kind, "widening", { callers: [pGainsTs, sLosesTs] }, op ? OK : NOT_OP, { applied: { callers: [op ? pGainsTs : callerItem(P), sLosesTs] }, effects: lostTs });
}

// ---- the replay at a connect, and the hold that a C12 config sets ----
const replay = [
  { note: "the operator turned the feature on while no service with the flag was connected: at the next connect the daemon sends its stored snapshot with the by of that act, and the service applies it",
    given: { enabled: false }, req: line("jobs_kinds", "operator", { enabled: true, kinds: kindsLine(true, true) }, "r1"), res: { t: "res", id: "r1", ...OK }, applied: { enabled: true, kinds: kindsLine(true, true) } },
  { note: "the same snapshot with kind daemon would lose the operator's act: the widening is refused",
    given: { enabled: false }, req: line("jobs_kinds", "daemon", { enabled: true, kinds: kindsLine(true, true) }, "r2"), res: { t: "res", id: "r2", ...NOT_OP }, applied: { enabled: false, kinds: kindsLine(true, true) }, ...kindOff({ enabled: false, kinds: kindsLine(true, true) }) },
  { note: "each operator act of the snapshot got its ok: the daemon sends it with kind daemon, and it widens nothing",
    given: {}, req: line("jobs_callers", "daemon", { callers: [callerItem(P), callerItem(S)] }, "r3"), res: { t: "res", id: "r3", ...OK }, applied: { callers: [callerItem(P), callerItem(S)] } },
];
const DC = by("daemon", "config");
const configStop = {
  note: "One fake from the state of the steps' start, its lines in their order: config is the control and enabled keys of a C12 config line (kind daemon, via config; its other keys as C12 says), and req a jobs_hold of the daemon; hold is the service's stored hold after the line, browser_off whether the wait reason browser_off holds, and browser_held whether the wait reason browser_held holds a job of a kind that needs the agent browser.",
  lines: [
    { note: "C12's start hold: the daemon sends control false (a Stop, or a start gate while no Chrome runs); no stored hold, and with no gate of the box the jobs of a kind that needs the agent browser wait browser_held (in a quiet window of jobs_gates browser_held does not count: they give the first reason of the order)", config: { control: false, enabled: true }, by: DC, hold: false, browser_off: false, browser_held: true },
    { note: "the operator's switch of the agent browser goes off: browser_off, which the service does not store; control true ends browser_held", config: { control: true, enabled: false }, by: DC, hold: false, browser_off: true, browser_held: false },
    { note: "the switch goes on again: browser_off ends", config: { control: true, enabled: true }, by: DC, hold: false, browser_off: false, browser_held: false },
    { note: "an agent's Stop of the agent browser: the daemon sends jobs_hold true with the agent's provenance", req: line("jobs_hold", "token", { hold: true }, "h1"), res: { t: "res", id: "h1", ...OK }, hold: true, browser_off: false, browser_held: false },
    { note: "an agent cannot release the hold", req: line("jobs_hold", "token", { hold: false }, "h2"), res: { t: "res", id: "h2", ...NOT_OP }, hold: true, browser_off: false, browser_held: false },
    { note: "the operator releases it (password login)", req: line("jobs_hold", "operator", { hold: false }, "h3"), res: { t: "res", id: "h3", ...OK }, hold: false, browser_off: false, browser_held: false },
    { note: "the operator's Stop of the agent browser: the daemon sends jobs_hold true with the operator's provenance", req: line("jobs_hold", "operator", { hold: true }, "h4"), res: { t: "res", id: "h4", ...OK }, hold: true, browser_off: false, browser_held: false },
  ],
};

const vectors = {
  contract: "C13, docs/contracts/C13.md: the triggered jobs, API v1, and its additions to C12. v1, a draft until the daemon lead's OK: nothing is built. test/vectors/gen-jobs.mjs makes this file. Every value is made up: the box host, the caller names, the keys (their bytes are their own ASCII label), the ids, the profile handles, the source addresses (documentation ranges) and the PDF. A caller's client and a fake of the service (and of the gateway's admission) both use these vectors. Header names are in lower case (HTTP ignores the case of a header name); a header with a list of values is that many header lines. The requests are as the caller sends them, with the caller's Host: the gateway's forward sets Host: localhost and drops the caller's other headers, and a fake of the service does the same before its checks.",
  example: { base_url: `https://${HOST}/jobs/v1`, host: HOST, user_agent: UA },
  madeUp: {
    callers: ["caller-production", "caller-staging"],
    handles: ["example-person-1a2b3c", "example-person-2b3c4d", "example-person-3c4d5e", "example-person-4d5e6f", "example-person-5e6f7a", "example-person-6f7a8b", "example-person-7a8b9c", "example-person-%zz", "example%C3%A9-person", "example.person", "example-" + "x".repeat(92), "example-" + "x".repeat(93), "exa", "ex",
      "%2e%2e", "example%2Eperson", "example%2fperson", "example%5cperson", "example%3fperson", "example%23person", "example%00person", "example%0aperson", "example%20person", "example%7Fperson",
      "example%E2%82%AC-person", "example%C0%AEperson", "example%FF%FEperson", "example%ED%A0%80person", "example%F4%90%80%80person", "example%80person", "example%C3person", "example-person%C3"],
    hosts: [HOST, "www.linkedin.com", "linkedin.com", "www.example.com"],
    sources: ["192.0.2.10", "192.0.2.14", "192.0.2.16", "192.0.2.0/28", "2001:db8::/64", "2001:db8::25", "198.51.100.7"],
  },
  forms: {
    job_id: { pattern: "^tj_[a-z2-7]{25}[aeimquy4]$", note: "tj_ and 26 characters of lowercase base32 (RFC 4648, no padding): 128 random bits", valid: Object.values(jobs).map((j) => j.job_id).concat(newJobIds), invalid: ["tj_NOT-AN-ID", "tj_k7m2q9x4v8b1n5c6d0f2g4h8jw", "tj_" + "a".repeat(25) + "b", "tj_" + "a".repeat(25), "TJ_" + "a".repeat(26)] },
    key: { pattern: "^abj1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$", note: "abj1_ and 43 base64url characters (no padding): 256 random bits", valid: [P.key, S.key, otherKeys.rotated, otherKeys.unknown, otherKeys.third], invalid: ["abj1_short", "abt1_dGVzdCwgbm90IGEgdG9rZW46IHdlYi0xLi4uLi4uLi4", "abj1_" + "A".repeat(42) + "B", "abj1_" + "A".repeat(44)] },
    caller_id: { pattern: "^jc_[a-z2-7]{25}[aeimquy4]$", note: "jc_ and 26 characters of lowercase base32: the daemon's id of a caller, never reused", valid: [P.caller_id, S.caller_id, thirdCaller.caller_id], invalid: ["caller-production", "jc_" + "a".repeat(25) + "b"] },
    fingerprint: { pattern: "^[0-9a-f]{64}$", note: "the lowercase hex SHA-256 of the key's ASCII bytes" },
    client_ref: { pattern: "^[A-Za-z0-9._:-]{1,64}$", valid: ["read-000123", "staging-0001", "a", "A.b_c:d-9", "r".repeat(64)], invalid: ["", "read 000128", "r".repeat(65), "read/1", "read-ä"] },
    time: { pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$", note: "RFC 3339 in UTC with Z, whole seconds", valid: [NOW], invalid: ["2026-12-03T14:05:00.000Z", "2026-12-03T15:05:00+01:00", "2026-12-03 14:05:00Z"] },
    kind: { pattern: "^[a-z][a-z0-9-]*\\.[a-z][a-z0-9-]*$" },
    linkedin_url: {
      pattern: "^https://www\\.linkedin\\.com/in/(?=[A-Za-z0-9_%-]{3,100}/?$)[A-Za-z0-9_-]*(?:%[89A-Fa-f][0-9A-Fa-f][A-Za-z0-9_-]*)*/?$",
      note: "and the WHATWG URL parser's serialization of the link is the link as sent, and the handle's bytes (each escape to its byte) are strict UTF-8",
      valid: [profile("example-person-1a2b3c"), profile("example-person-1a2b3c") + "/", profile("exa"), profile("example%C3%A9-person"), profile("example%E2%82%AC-person"), profile("example-" + "x".repeat(92))],
      invalid: ["https://linkedin.com/in/example-person-4d5e6f", "http://www.linkedin.com/in/example-person-4d5e6f", profile("ex"), profile("example-" + "x".repeat(93)), profile("example-person-4d5e6f") + "#top", profile("example-person-4d5e6f") + "?trk=x", "https://www.linkedin.com/company/example-company", "https://www.example.com/in/example-person-4d5e6f", profile("example-person-%zz"), profile("example-person-1a2b3c") + "//", profile("example.person"), "https://WWW.LINKEDIN.COM/in/example-person-1a2b3c", "https://www.linkedin.com:443/in/example-person-1a2b3c", "https://@www.linkedin.com/in/example-person-1a2b3c",
        profile("%2e%2e"), profile("example%2Eperson"), profile("example%2fperson"), profile("example%5cperson"), profile("example%3fperson"), profile("example%23person"), profile("example%00person"), profile("example%0aperson"), profile("example%20person"), profile("example%7Fperson"),
        profile("example%C0%AEperson"), profile("example%FF%FEperson"), profile("example%ED%A0%80person"), profile("example%F4%90%80%80person"), profile("example%80person"), profile("example%C3person"), profile("example-person%C3")],
    },
  },
  testKeys: [
    { caller: P.name, caller_id: P.caller_id, key: P.key, fingerprint: P.fingerprint },
    { caller: S.name, caller_id: S.caller_id, key: S.key, fingerprint: S.fingerprint },
    { caller: P.name, caller_id: P.caller_id, key: otherKeys.rotated, fingerprint: fp(otherKeys.rotated), note: "the production caller's key after New key" },
    { caller: null, caller_id: null, key: otherKeys.unknown, fingerprint: fp(otherKeys.unknown), note: "a key of the form that no caller has" },
    { caller: null, caller_id: thirdCaller.caller_id, key: otherKeys.third, fingerprint: thirdCaller.fingerprint, note: "the key of a third caller that the provenance vectors add" },
  ],
  testKeysNote: "Made-up test values in the form of a caller key (abj1_ and 43 base64url characters, 32 bytes): the bytes of each one are its own ASCII label, so none is a real key. fingerprint: the lowercase hex SHA-256 of the key's ASCII bytes, as jobs_callers carries it. The control door never carries a key.",
  states: ["queued", "running", "done", "failed", "cancelled", "expired"],
  waitReasons: [
    { reason: "kind_paused", end: "unknown" }, { reason: "operator_hold", end: "unknown" }, { reason: "browser_off", end: "unknown" }, { reason: "gates_unknown", end: "unknown" }, { reason: "battery", end: "unknown" },
    { reason: "quiet_window", end: "known" }, { reason: "browser_held", end: "unknown" }, { reason: "browser_starting", end: "unknown" }, { reason: "extension_update", end: "unknown" }, { reason: "incognito_access", end: "unknown" },
    { reason: "one_at_a_time", end: "unknown" }, { reason: "private_window", end: "unknown" },
  ],
  resultStates: ["ready", "acknowledged", "purged", "deleted"],
  kindStates: ["open", "held", "paused", "off"],
  boxGates: ["operator_hold", "browser_off", "gates_unknown", "battery", "quiet_window"],
  pauseCodes: ["paused_on_box"],
  errors: [
    { code: "bad_request", status: 400, retry: false }, { code: "unauthorized", status: 401, retry: false }, { code: "forbidden", status: 403, retry: false },
    { code: "unknown_job", status: 404, retry: false }, { code: "method_not_allowed", status: 405, retry: false },
    { code: "client_ref_conflict", status: 409, retry: false }, { code: "not_done", status: 409, retry: false }, { code: "no_result", status: 409, retry: false }, { code: "job_running", status: 409, retry: false },
    { code: "result_gone", status: 410, retry: false }, { code: "too_large", status: 413, retry: false }, { code: "invalid_params", status: 422, retry: false },
    { code: "rate_limited", status: 429, retry: true },
    { code: "kind_paused", status: 503, retry: false }, { code: "kind_off", status: 503, retry: false }, { code: "unavailable", status: 503, retry: true },
    { code: "store_full", status: 507, retry: false },
  ],
  failureCodes: [
    { code: "signed_out", pauses: true }, { code: "authwall", pauses: true }, { code: "checkpoint", pauses: true }, { code: "captcha", pauses: true }, { code: "warning", pauses: true },
    { code: "not_found", pauses: false }, { code: "not_a_profile", pauses: false }, { code: "link_mismatch", pauses: false }, { code: "no_pdf_menu", pauses: false },
    { code: "page_changed", pauses: false }, { code: "download_timeout", pauses: false }, { code: "download_not_held", pauses: false }, { code: "file_invalid", pauses: false }, { code: "file_too_large", pauses: false },
    { code: "timeout", pauses: false }, { code: "browser_error", pauses: false },
    { code: "window_not_minimized", pauses: false }, { code: "popup_not_supported", pauses: false },
  ],
  endCodes: [
    { code: "cancelled_by_caller", state: "cancelled" }, { code: "cancelled_on_box", state: "cancelled" }, { code: "key_revoked", state: "cancelled" },
    { code: "kind_off", state: "cancelled" }, { code: "expired", state: "expired" },
  ],
  messages: MESSAGES,
  limits: {
    body_bytes: 16384,
    client_ref_chars: { min: 1, max: 64 },
    expires_in_s: { min: 60, max: 604800, default: 172800 },
    callers: 16,
    key_requests_per_60s: 60,
    refusals_per_source: { count: 10, window_s: 600 },
    result_bytes: RESULT_BYTES,
    store_bytes: 1073741824,
    keep_s: KEEP,
    handle_chars: { min: 3, max: 100 },
    page_wait_s: 30,
    download_wait_s: 60,
    job_s: 120,
    sample_wait_s: 5,
    poll_after_s: { running: 10, min: 15, max: 300, unknown: 60 },
    retry_after_s: { unavailable: 30 },
    gates_every_s: 60,
    gates_max_age_s: 90,
    clock_margin_s: 60,
    answer_head_s: 30,
    replay_s: DAY,
    history_items: 1000,
  },
  kinds: [{ kind: LI, sites: ["linkedin.com"], max_result_bytes: RESULT_BYTES, browser: true }, { kind: TS, sites: [], max_result_bytes: RESULT_BYTES, browser: false }],
  samplePdf: PDF,
  samplePdfNote: "The fixed small PDF of test.sample-pdf (made-up test data: one blank page). The service and a fake give these bytes for a done job of test.sample-pdf, and a fake gives them for each done job of its state.",
  state: {
    note: "The fake's state at the start of the steps, on a fixed clock (now): the steps run in their order, on one fake, and no job starts or ends by the clock during them. The callers, the kinds, enabled and the hold are the service's stored approvals. newJobIds are the ids of the new jobs, in their order.",
    now: NOW,
    enabled: true,
    hold: false,
    callers: [P, S].map((c) => ({ name: c.name, ...callerItem(c) })),
    kinds: [
      { job_kind: LI, on: true, paused: null },
      { job_kind: TS, on: true, paused: { code: "captcha", at: "2026-12-03T13:40:06Z" } },
    ],
    gates: { quiet_until: null, battery: false, at: "2026-12-03T14:04:30Z" },
    jobs: Object.entries(jobs).map(([name, j]) => ({ caller_id: owner[name].caller_id, params: params[name] ?? null, job: j })),
    paramsNote: "params: the params of the job's submit, from which the fake makes the params' digest for the repeat of a submit (null: no step repeats it). The service keeps no link after a job's end: only that digest.",
    newJobIds,
  },
  steps,
  alone,
  aloneNote: "Single calls: each one on a new fake with the state of the steps' start, and given in place of its values (store_bytes and reserved_bytes of the result store, snapshots false for a service with no snapshot of the daemon since its start, now for a later clock, restart true for a start of the service after the state).",
  queue: {
    note: "The rule of each queued job (C13, the queue and the gates): each case gives the queued jobs (in any order: the queue's order is by created_at, then by job_id), the running job (or null), the paused kinds, the hold, the gates (quiet_until, battery, the time of the last jobs_gates, the control connection), C12's start hold (browser_held: it holds each job of a kind whose browser is true in kinds), the agent browser's start for the first job that can start, the job window's facts (extension_update and incognito_access: they hold each job of a kind whose browser is true and that has sites) and the first job's wait for the one private window (private_window); expect gives, for each queued job in the order of given, its state, wait_reason (null: nothing holds it), not_before and poll_after_s.",
    cases: qc,
  },
  gateway: {
    note: "The gateway's admission (agentwatch's side), each vector on its own from given: the count of the key's requests in the last 60 s, the count of the gateway's own refusals (a bad or unknown key, a source address, a cookie, an Origin) to the source address in the last 10 minutes, the service's state (up; down: the socket refuses the connection; reset: a reset after the first byte went to the socket; silent: no answer head within 30 s), the feature's switch, and callers (false: the gateway has no callers of the daemon since its start). source: the caller's address (CF-Connecting-IP on the tunnel's socket); via: tunnel, or direct for a request that does not come through the tunnel. bodyBytes: the size of the body, also of a chunked one. forward: the gateway passes the request, with its whole body, on to the agent door.",
    callers: [P, S].map((c) => ({ name: c.name, fingerprint: c.fingerprint, sources: c.sources })),
    vectors: g,
  },
  boxes: {
    note: "The two boxes (C13): the class of a box's answer to a submit, for a caller's client. answer: sent (false: the request never went out), status (null: no HTTP answer), body (job: the job object of this file; error: an error body of this file, with its code; empty: a 404 of this file, or a 502 or 504 of the box's gateway, with no body; cloudflare: a page of Cloudflare's own, no JSON body of this file), failure (with no HTTP answer). class: fallback (a sure 'not taken': the job may go to the other box), repeat (the same submit again, with the same client_ref, to the same box only), report (a configuration error: no retry, no fallback), final (the job stays with this box). answers holds the class of a client_ref's first answer; sequences the classes of one client_ref's answers in their order; workJobs the boxes of the jobs of one work, in their order (box: primary or fallback); giveUp the earliest time of a new job for the same work after a repeat; otherBox, for the last known states of the caller's jobs on one box, the earliest time from which the other box may get a job (null: they hold nothing).",
    answers: boxAnswers,
    sequences: seqs,
    workJobs,
    giveUp,
    otherBox,
  },
  control: {
    note: "The lines of C13's additions to C12. The steps hold good lines (k1 and on). badRequests break a field rule. provenance holds each op with each kind of provenance, and a lowering, a widening and a widening with a lowering part where C13's provenance table splits a cell; change names the class of the line against the state; applied is the op's part of the stored approvals after the line, and effects what the line ends or sends. replay holds lines of the replay at a connect. Each line of provenance and replay runs on a new fake with the state of the steps' start (given: the stored values in place of the state's), with its answer. configStop holds the effect of a C12 config and of a Stop of the agent browser on the jobs.",
    badRequests: badReqs,
    provenance: prov,
    maxCallers: 16,
    events: [
      { note: "a stop code pauses a kind: the daemon puts one item on the Needs You list", ev: { t: "ev", ev: "jobs_paused", job_kind: TS, code: "captcha", at: "2026-12-03T13:40:06Z", by: null } },
      { note: "an agent's pause: the code is neutral, and by keeps the provenance for the daemon", ev: { t: "ev", ev: "jobs_paused", job_kind: LI, code: "paused_on_box", at: NOW, by: by("token", "cli") } },
      { note: "a queued job waits extension_update: the daemon puts one item on the Needs You list", ev: { t: "ev", ev: "jobs_waiting", reason: "extension_update", operator_text: WAIT_TEXTS.extension_update, at: NOW } },
      { note: "a queued job waits incognito_access (Linux: the service's next start gives the access)", ev: { t: "ev", ev: "jobs_waiting", reason: "incognito_access", operator_text: `${WAIT_TEXTS.incognito_access} ${WAIT_TEXTS.incognito_steps.service}`, at: NOW } },
      { note: "a queued job waits incognito_access (the Mac: the operator's switch)", ev: { t: "ev", ev: "jobs_waiting", reason: "incognito_access", operator_text: `${WAIT_TEXTS.incognito_access} ${WAIT_TEXTS.incognito_steps.operator}`, at: NOW } },
      { note: "the wait ends: the daemon takes the item away", ev: { t: "ev", ev: "jobs_waiting", reason: null, operator_text: null, at: NOW } },
    ],
    waiting,
    replay,
    configStop,
  },
};
process.stdout.write(JSON.stringify(vectors, null, 1) + "\n");
