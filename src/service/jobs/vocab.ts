// Contract C13 (docs/contracts/C13.md). Each value here is also in test/vectors/jobs.json, and a test keeps them equal.

import { OPERATOR_INCOGNITO_STEP, SERVICE_GIVES_STEP } from "../unit/access.ts";

export const LIMITS = {
  body_bytes: 16384,
  client_ref_chars: { min: 1, max: 64 },
  expires_in_s: { min: 60, max: 604800, default: 172800 },
  callers: 16,
  result_bytes: 5242880,
  store_bytes: 1073741824,
  keep_s: 2592000,
  handle_chars: { min: 3, max: 100 },
  page_wait_s: 30,
  download_wait_s: 60,
  job_s: 120,
  sample_wait_s: 5,
  poll_after_s: { running: 10, min: 15, max: 300, unknown: 60 },
  retry_after_s: { unavailable: 30 },
  gates_max_age_s: 90,
  history_items: 1000,
} as const;

export const PURGE_EVERY_MS = 3_600_000;

export const JOB_ID = /^tj_[a-z2-7]{25}[aeimquy4]$/;
export const KEY = /^abj1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
export const CALLER_ID = /^jc_[a-z2-7]{25}[aeimquy4]$/;
export const CLIENT_REF = /^[A-Za-z0-9._:-]{1,64}$/;
export const KIND_FORM = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/;
export const TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;

export const STATES = ["queued", "running", "done", "failed", "cancelled", "expired"] as const;
export type JobState = (typeof STATES)[number];
export const ENDED: ReadonlySet<string> = new Set(["done", "failed", "cancelled", "expired"]);
export const OPEN: ReadonlySet<string> = new Set(["queued", "running"]);

/** C13's order: a job's wait_reason is the first one that holds. */
export const WAIT_REASONS = [
  { reason: "kind_paused", end: "unknown" },
  { reason: "operator_hold", end: "unknown" },
  { reason: "browser_off", end: "unknown" },
  { reason: "gates_unknown", end: "unknown" },
  { reason: "battery", end: "unknown" },
  { reason: "quiet_window", end: "known" },
  { reason: "browser_held", end: "unknown" },
  { reason: "browser_starting", end: "unknown" },
  { reason: "extension_update", end: "unknown" },
  { reason: "incognito_access", end: "unknown" },
  { reason: "one_at_a_time", end: "unknown" },
  { reason: "private_window", end: "unknown" },
] as const;
export type WaitReason = (typeof WAIT_REASONS)[number]["reason"];
export const BOX_GATES = ["operator_hold", "browser_off", "gates_unknown", "battery", "quiet_window"] as const;

/**
 * C13, the job window: the sentences of `extension_update`, `incognito_access` (with the access check's step after it),
 * `private_window` and a job window that a failed `job_end` left. `jobs_get`'s two texts hold each one that applies, in
 * the order of the wait reasons, in place of "Triggered jobs are ready.".
 */
export const JOB_WINDOW_TEXTS = {
  extension_update: "Triggered jobs wait: the running agent Chrome has an older agent extension with no job window; the agent Chrome's next start loads the new one (a stop and a start of the agent browser give it now; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold).",
  incognito_access: "Triggered jobs wait: the agent extension lacks incognito access in the agent Chrome.",
  private_window: "Another private window is open in the agent browser: a sign-in act, a PageFetch, a card payment (it holds the window until the operator answers it), or the operator's own private window.",
  left: (why: string) => `A triggered job's private window did not close in the agent Chrome (${why}). The service tries again every 30 s; a stop and a start of the agent browser end it; while triggered jobs are on, that Stop also holds all triggered jobs until the operator releases the hold.`,
} as const;
/** The access check's steps of a missing incognito access (C12): the service's next start (Linux), the operator's switch (the Mac). */
export const INCOGNITO_STEPS = { service: SERVICE_GIVES_STEP, operator: OPERATOR_INCOGNITO_STEP } as const;
export const incognitoText = (step: string) => `${JOB_WINDOW_TEXTS.incognito_access} ${step}`;
/** The reasons of C13's event `jobs_waiting`, in the order of the wait reasons. */
export const WAITING_REASONS = ["extension_update", "incognito_access"] as const;
export type WaitingReason = (typeof WAITING_REASONS)[number];
export type BoxGate = (typeof BOX_GATES)[number];

export const RESULT_STATES = ["ready", "acknowledged", "purged", "deleted"] as const;
export type ResultState = (typeof RESULT_STATES)[number];
export const KIND_STATES = ["open", "held", "paused", "off"] as const;
export const PAUSED_ON_BOX = "paused_on_box";

export const FAILURE_CODES = [
  { code: "signed_out", pauses: true },
  { code: "authwall", pauses: true },
  { code: "checkpoint", pauses: true },
  { code: "captcha", pauses: true },
  { code: "warning", pauses: true },
  { code: "not_found", pauses: false },
  { code: "not_a_profile", pauses: false },
  { code: "link_mismatch", pauses: false },
  { code: "no_pdf_menu", pauses: false },
  { code: "page_changed", pauses: false },
  { code: "download_timeout", pauses: false },
  { code: "download_not_held", pauses: false },
  { code: "file_invalid", pauses: false },
  { code: "file_too_large", pauses: false },
  { code: "timeout", pauses: false },
  { code: "browser_error", pauses: false },
  { code: "window_not_minimized", pauses: false },
  { code: "popup_not_supported", pauses: false },
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number]["code"];
export const STOP_CODES: ReadonlySet<string> = new Set(FAILURE_CODES.filter((f) => f.pauses).map((f) => f.code));
export const isFailureCode = (x: unknown): x is FailureCode => typeof x === "string" && FAILURE_CODES.some((f) => f.code === x);

export const END_CODES = [
  { code: "cancelled_by_caller", state: "cancelled" },
  { code: "cancelled_on_box", state: "cancelled" },
  { code: "key_revoked", state: "cancelled" },
  { code: "kind_off", state: "cancelled" },
  { code: "expired", state: "expired" },
] as const;
export type EndCode = (typeof END_CODES)[number]["code"];

export const ERRORS = {
  bad_request: { status: 400, retry: false },
  unauthorized: { status: 401, retry: false },
  forbidden: { status: 403, retry: false },
  unknown_job: { status: 404, retry: false },
  method_not_allowed: { status: 405, retry: false },
  client_ref_conflict: { status: 409, retry: false },
  not_done: { status: 409, retry: false },
  no_result: { status: 409, retry: false },
  job_running: { status: 409, retry: false },
  result_gone: { status: 410, retry: false },
  too_large: { status: 413, retry: false },
  invalid_params: { status: 422, retry: false },
  rate_limited: { status: 429, retry: true },
  kind_paused: { status: 503, retry: false },
  kind_off: { status: 503, retry: false },
  unavailable: { status: 503, retry: true },
  store_full: { status: 507, retry: false },
} as const;
export type ErrorCode = keyof typeof ERRORS;

export const MESSAGES = {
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
  } satisfies Record<FailureCode, string>,
  ended: {
    cancelled_by_caller: "The caller cancelled the job before its start.",
    cancelled_on_box: "The job was cancelled on the box before its start.",
    key_revoked: "The caller's key was revoked before the job started.",
    kind_off: "The kind was turned off on the box before the job started.",
    expired: "The job did not start before its expires_at.",
  } satisfies Record<EndCode, string>,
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
} as const;
export const badRequestText = (what: string) => `The request is not valid: ${what}.`;
export const invalidParamsText = (field: string) => `The field ${field} is not valid for this kind.`;
export const codeMessage = (code: string): string | null =>
  (Object.hasOwn(MESSAGES.failed, code) ? MESSAGES.failed[code as FailureCode] : Object.hasOwn(MESSAGES.ended, code) ? MESSAGES.ended[code as EndCode] : null);

export const JOBS_REALM = 'Bearer realm="agent-browser-jobs"';

export const iso = (s: number) => new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
/** Null also for a time of the form that is no real date (2026-02-30T00:00:00Z). */
export function secondsOf(t: unknown): number | null {
  if (typeof t !== "string" || !TIME.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) && iso(ms / 1000) === t ? ms / 1000 : null;
}

export const pollAfter = (notBefore: number | null, now: number) =>
  notBefore === null ? LIMITS.poll_after_s.unknown : Math.min(LIMITS.poll_after_s.max, Math.max(LIMITS.poll_after_s.min, Math.ceil(notBefore - now)));
