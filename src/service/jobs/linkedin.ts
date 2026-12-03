// C13, `linkedin.profile-pdf`: its steps, its stop codes and what the job never does. The rules that tell a page come
// from C13's text only (a path, a password field, a CAPTCHA, an alert, the HTTP status, the "More" of the top card, the
// "Save to PDF" of its menu); the first live run on a box checks them against the site.

import type { JobScript, ScriptContext } from "./kinds.ts";
import { PageError, type JobTab, type PageFacts, type Target } from "./page.ts";
import { LIMITS, type FailureCode } from "./vocab.ts";

export const MORE: Target = Object.freeze({ names: Object.freeze(["More", "More actions"]), where: "top" });
export const SAVE_PDF: Target = Object.freeze({ names: Object.freeze(["Save to PDF"]), where: "page" });

export const POLL_MS = 500;
/** `menuMs`: from the click on "More" to its menu's "Save to PDF". Tests only give other values. */
export type Waits = { readonly pageMs: number; readonly menuMs: number; readonly downloadMs: number };
export const WAITS: Waits = Object.freeze({ pageMs: LIMITS.page_wait_s * 1000, menuMs: 5_000, downloadMs: LIMITS.download_wait_s * 1000 });
/** A page of another kind must read the same in two reads this far apart after its load: a site's own route can still move it. */
export const SETTLE_MS = 1_000;

const SIGN_IN = new Set(["login", "uas", "signup"]);
const WARNING_WORDS = ["restrict", "warning", "suspend", "unusual activity", "temporarily limited", "violat"];

const decoded = (s: string) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } };

/** The handle of a profile link, as sent (C13: its letter case and a trailing `/` do not count). */
export const handleOf = (link: string): string => new URL(link).pathname.split("/").filter(Boolean)[1] ?? "";

export type Verdict = FailureCode | "profile" | "blank";

/** C13's steps 2 and 3 for one read: a stop code, `not_found`, another page, the profile of the handle, or no page yet. */
export function judge(f: PageFacts, handle: string): Verdict {
  let u: URL;
  try { u = new URL(f.url); } catch { return "not_a_profile"; }
  if (u.href === "about:blank") return "blank";
  const parts = u.pathname.split("/").filter(Boolean);
  const first = decoded(parts[0] ?? "");
  if (first === "authwall") return "authwall";
  if (f.captcha) return "captcha";
  if (first === "checkpoint") return "checkpoint";
  if (SIGN_IN.has(first) || f.password) return "signed_out";
  if (f.alerts.some((a) => WARNING_WORDS.some((w) => a.includes(w)))) return "warning";
  if (f.status === 404 || f.status === 410 || first === "404") return "not_found";
  if (first !== "in" || parts.length < 2) return "not_a_profile";
  return decoded(parts[1]) === decoded(handle) ? "profile" : "link_mismatch";
}

const isStop = (v: Verdict): v is Exclude<FailureCode, "not_a_profile" | "link_mismatch"> => v !== "profile" && v !== "blank" && v !== "not_a_profile" && v !== "link_mismatch";

/** Steps 1 to 3: the page that the link opened, within `page_wait_s`. */
async function waitForPage(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits): Promise<FailureCode | null> {
  let last: Verdict | null = null, same = 0;
  for (let waited = 0; ; waited += POLL_MS) {
    const f = await tab.read([MORE]);
    const v = judge(f, handle);
    if (isStop(v)) return v;
    if (v === "profile" && f.found[0]) return null;
    same = v === last && f.loaded ? same + POLL_MS : 0;
    last = v;
    if ((v === "not_a_profile" || v === "link_mismatch") && same >= SETTLE_MS) return v;
    if (waited >= w.pageMs) {
      ctx.log(v === "profile" ? "the profile's top card has no More" : "the page did not settle in its wait");
      return v === "profile" ? "page_changed" : v === "blank" ? "timeout" : v;
    }
    await ctx.sleep(POLL_MS);
  }
}

/** Steps 4 to 6: the two clicks and the file. A stop that shows meanwhile ends the job with its code. */
async function takeFile(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits): Promise<{ file: Buffer } | { code: FailureCode }> {
  if (!(await tab.click(MORE))) return { code: "page_changed" };
  for (let waited = 0; ; waited += POLL_MS) {
    const f = await tab.read([SAVE_PDF]);
    const v = judge(f, handle);
    if (isStop(v)) return { code: v };
    if (f.found[0]) break;
    if (waited >= w.menuMs) return { code: "no_pdf_menu" };
    await ctx.sleep(POLL_MS);
  }
  const got = await tab.clickForFile(SAVE_PDF, { waitMs: w.downloadMs, maxBytes: LIMITS.result_bytes });
  if (got === null) return { code: "no_pdf_menu" };
  return got;
}

export const profilePdfScript = (w: Waits = WAITS): JobScript => async (ctx) => {
  if (ctx.pages === null) {
    ctx.log("the service has no tab of a job's scope on the agent browser");
    return { code: "browser_error" };
  }
  const link = String(ctx.params.url);
  const handle = handleOf(link);
  let tab: JobTab | null = null;
  try {
    tab = await ctx.pages.open(link, { signal: ctx.signal });
    const stop = await waitForPage(ctx, tab, handle, w);
    if (stop !== null) return { code: stop };
    return await takeFile(ctx, tab, handle, w);
  } catch (e) {
    if (ctx.signal.aborted) return { code: "timeout" };
    ctx.log(e instanceof PageError ? e.message : `a step failed (${(e as Error).name})`);
    return { code: "browser_error" };
  } finally {
    await tab?.close();
  }
};

export const linkedinScript: JobScript = profilePdfScript();
