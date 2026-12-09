// C13, "The kinds of v1". A kind exists only as code of this repository (C13's approval A1): no caller adds one.

import { linkedinScript } from "./linkedin.ts";
import type { JobPages } from "./page.ts";
import { isFailureCode, LIMITS, type FailureCode } from "./vocab.ts";

/**
 * `start` answers null when the browser started, else why not. `canStart` is false while no attempt can run (C12
 * `control` false, no `config` yet, the hold-off after a fail-closed stop): with no Chrome, C13's `browser_held`.
 * `held`: an answer of `start` that holds the job (`browser_held`, no failure), as C12's cap refusal of the profile
 * `jobs` does. `canStart` is a pure check: the engine reads it only for a queued job of a kind with the browser, and
 * calls `holding` at a tick that holds such a job `browser_held` (C12: the operator's sentence of the cap of the profile
 * `jobs`). C13, the job window, on the ready Chrome that runs the jobs: `window` says whether its receiver's hello lacks
 * the feature `job` (`extension_update`) and whether the access check finds no incognito access (`incognito_access`,
 * with the check's step); `left` is the why of a job window that a failed `job_end` left, while it stays; `erase` gets
 * the jobs of the store for the one-time erase of C13's O25 (it runs at most once for each profile).
 */
export type JobBrowser = { ready(): boolean; canStart(): boolean; start(): Promise<string | null>; held?(why: string): boolean; holding?(): void;
  window?(): { extension_update: boolean; incognito_access: boolean; step: string }; left?(): string | null; erase?(jobs: readonly ErasableJob[]): void;
  /** A job ended `download_not_held`: on Linux a Save dialog of its download may stay open (C12's status line). */
  saveDialog?(): void };
/** A job of the store with its time and its kind's sites (C13's O25, the one-time erase). */
export type ErasableJob = { readonly started_at: string; readonly ended_at: string; readonly sites: readonly string[] };

export type ScriptContext = {
  readonly params: Readonly<Record<string, unknown>>;
  /** Aborts at `job_s` and at the service's stop. */
  readonly signal: AbortSignal;
  sleep(ms: number): Promise<void>;
  readonly browser: JobBrowser;
  /** C13's O10: `jobs/<kind>`, a remote scope whose box `jobs` no remote item of set_sessions may have (C12). */
  readonly scope: string;
  readonly sites: readonly string[];
  /** The tabs of the job's scope on the agent browser; null while the service has none. */
  readonly pages: JobPages | null;
  log(line: string): void;
};
export type ScriptOutcome = { readonly file: Buffer } | { readonly code: FailureCode };
export type JobScript = (ctx: ScriptContext) => Promise<ScriptOutcome>;

export type KindDef = {
  readonly kind: string;
  readonly sites: readonly string[];
  readonly max_result_bytes: number;
  readonly filename: "Profile.pdf";
  readonly content_type: "application/pdf";
  readonly browser: boolean;
  /** `params.<field>` of the first field that the check refuses, or null. */
  check(params: Readonly<Record<string, unknown>>): string | null;
  readonly script: JobScript | null;
};

export const LINKEDIN = "linkedin.profile-pdf";
export const SAMPLE = "test.sample-pdf";
export const JOB_KIND_NAMES: readonly string[] = Object.freeze([LINKEDIN, SAMPLE]);
export const JOB_BOX = "jobs";
export const jobScope = (kind: string) => `${JOB_BOX}/${kind}`;
export const isJobScope = (scope: string) => scope.startsWith(`${JOB_BOX}/`);

/** The vectors' `samplePdf`: made-up test data, one blank page. */
export const SAMPLE_PDF: Buffer = Buffer.from(
  "JVBERi0xLjQKJSB0ZXN0IGRhdGE6IGEgYmxhbmsgcGFnZQoxIDAgb2JqCjw8IC9UeXBlIC9DYXRhbG9nIC9QYWdlcyAyIDAgUiA+PgplbmRvYmoKMiAwIG9iago8PCAvVHlwZSAvUGFnZXMgL0tpZHMgWzMgMCBSXSAvQ291bnQgMSA+PgplbmRvYmoKMyAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDYxMiA3OTJdID4+CmVuZG9iagp4cmVmCjAgNAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMzUgMDAwMDAgbiAKMDAwMDAwMDA4NCAwMDAwMCBuIAowMDAwMDAwMTQxIDAwMDAwIG4gCnRyYWlsZXIKPDwgL1NpemUgNCAvUm9vdCAxIDAgUiA+PgpzdGFydHhyZWYKMjEyCiUlRU9GCg==",
  "base64");

const PROFILE = "https://www.linkedin.com/in/";
const LINK = /^https:\/\/www\.linkedin\.com\/in\/(?=[A-Za-z0-9_%-]{3,100}\/?$)[A-Za-z0-9_-]*(?:%[89A-Fa-f][0-9A-Fa-f][A-Za-z0-9_-]*)*\/?$/;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Only for a handle that LINK took: it holds no character outside ASCII. */
function handleBytes(h: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < h.length;) {
    if (h[i] === "%") { out.push(parseInt(h.slice(i + 1, i + 3), 16)); i += 3; } else { out.push(h.charCodeAt(i)); i++; }
  }
  return Uint8Array.from(out);
}

/** C13: also the WHATWG parser's serialization, and strict UTF-8 of the handle's bytes (ignoreBOM keeps a BOM as a character). */
export function profileLink(x: unknown): x is string {
  if (typeof x !== "string" || !LINK.test(x)) return false;
  try { if (new URL(x).href !== x) return false; } catch { return false; }
  try { strictUtf8.decode(handleBytes(x.slice(PROFILE.length).replace(/\/$/, ""))); } catch { return false; }
  return true;
}

function paramsCheck(optional: Readonly<Record<string, (v: unknown) => boolean>>) {
  return (params: Readonly<Record<string, unknown>>): string | null => {
    if (!profileLink(params.url)) return "params.url";
    for (const [k, ok] of Object.entries(optional)) if (Object.hasOwn(params, k) && !ok(params[k])) return `params.${k}`;
    for (const k of Object.keys(params)) if (k !== "url" && !Object.hasOwn(optional, k)) return `params.${k}`;
    return null;
  };
}

const sampleScript: JobScript = async (ctx) => {
  await ctx.sleep(LIMITS.sample_wait_s * 1000);
  const fail = ctx.params.fail_with;
  return isFailureCode(fail) ? { code: fail } : { file: SAMPLE_PDF };
};

const REGISTRY: readonly KindDef[] = Object.freeze([
  { kind: LINKEDIN, sites: Object.freeze(["linkedin.com"]), max_result_bytes: LIMITS.result_bytes, filename: "Profile.pdf", content_type: "application/pdf", browser: true, check: paramsCheck({}), script: linkedinScript },
  { kind: SAMPLE, sites: Object.freeze([]), max_result_bytes: LIMITS.result_bytes, filename: "Profile.pdf", content_type: "application/pdf", browser: false, check: paramsCheck({ fail_with: isFailureCode }), script: sampleScript },
]);

export function kindRegistry(scripts: Readonly<Record<string, JobScript | null>> = {}): ReadonlyMap<string, KindDef> {
  return new Map(REGISTRY.map((k) => [k.kind, Object.hasOwn(scripts, k.kind) ? { ...k, script: scripts[k.kind] } : k]));
}
