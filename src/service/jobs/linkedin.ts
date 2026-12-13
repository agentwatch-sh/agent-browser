// C13, `linkedin.profile-pdf`: its steps, its stop codes and what the job never does. The rules that tell a page come
// from C13's text only (a path, a password field, a CAPTCHA, an alert, the HTTP status, the "More" of the top card, the
// "Save to PDF" of its menu); the first live run on a box checks them against the site.

import type { JobScript, ScriptContext } from "./kinds.ts";
import { PageError, type JobTab, type Miss, type PageFacts, type Target } from "./page.ts";
import { LIMITS, STOP_CODES, type FailureCode } from "./vocab.ts";

export const MORE: Target = Object.freeze({ names: Object.freeze(["More", "More actions"]), where: "top" });
export const SAVE_PDF: Target = Object.freeze({ names: Object.freeze(["Save to PDF"]), where: "menu" });

export const POLL_MS = 500;
/** `menuMs`: from the click on "More" to its menu's "Save to PDF". Tests only give other values. */
export type Waits = { readonly pageMs: number; readonly menuMs: number; readonly downloadMs: number };
export const WAITS: Waits = Object.freeze({ pageMs: LIMITS.page_wait_s * 1000, menuMs: 5_000, downloadMs: LIMITS.download_wait_s * 1000 });
/** A page of another kind must read the same in two reads this far apart after its load: a site's own route can still move it. */
export const SETTLE_MS = 1_000;

const SIGN_IN = new Set(["login", "uas", "signup"]);
/** A false stop pauses the kind until the operator resumes it. */
const WARNING_WORDS = ["restrict", "suspend", "unusual activity"];

const decoded = (s: string) => { try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); } };

/** The handle of a profile link, as sent (C13: its letter case and a trailing `/` do not count). */
export const handleOf = (link: string): string => new URL(link).pathname.split("/").filter(Boolean)[1] ?? "";

export type Verdict = FailureCode | "profile" | "blank";

/** C13's steps 2 and 3 for one read: a stop code, `not_found`, another page, the profile of the handle, or no page yet. */
export function judge(f: PageFacts, handle: string): Verdict {
  let u: URL;
  try { u = new URL(f.url); } catch { return "not_a_profile"; }
  if (u.href === "about:blank") return "blank";
  // Chrome's own error page: the link did not load (a network error, or a hop that the scope's list blocked).
  if (u.protocol === "chrome-error:") return "browser_error";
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

/** The job's time is over (job_s, or the service's stop): no further step and no press. */
function step(ctx: ScriptContext): void { if (ctx.signal.aborted) throw new PageError("the job's time is over"); }

/** After a step that found nothing to do: a stop page that shows now (a code that pauses the kind) gives its code, else `code`. */
async function stopOr(tab: JobTab, handle: string, code: FailureCode): Promise<FailureCode> {
  try { const v = judge(await tab.read([]), handle); return isStop(v) && STOP_CODES.has(v) ? v : code; } catch { return code; }
}

/** Steps 1 to 3: the page that the link opened, within `page_wait_s`; the read before the press of More, or a code. */
async function waitForPage(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits): Promise<FailureCode | PageFacts> {
  let last: Verdict | null = null, same = 0, ready = 0;
  for (let waited = 0; ; waited += POLL_MS) {
    step(ctx);
    const f = await tab.read([MORE]);
    const v = judge(f, handle);
    if (isStop(v)) return v;
    const more = v === "profile" && f.found[0] > 0;
    // The More is in the HTML before the page's scripts run: a press before the load can reach no click handler.
    ready = more && f.loaded ? ready + 1 : 0;
    if (ready >= 2) return f;
    same = v === last && f.loaded ? same + POLL_MS : 0;
    last = v;
    if ((v === "not_a_profile" || v === "link_mismatch") && same >= SETTLE_MS) return v;
    if (waited >= w.pageMs) {
      if (more) { ctx.log("the page did not finish its load in its wait; the job presses More"); return f; }
      ctx.log(v === "profile" ? "the profile's top card has no More" : "the page did not settle in its wait");
      return v === "profile" ? "page_changed" : v === "blank" ? "timeout" : v;
    }
    await ctx.sleep(POLL_MS);
  }
}

const missLine = (what: string, miss: Miss) => `${what}: ${miss === "none" ? "no match" : miss === "many" ? "more than one match" : "another element is on top of it"}; nothing is pressed`;

/** C13, step 5: the capture also takes a response of this type. */
export const PDF_TYPES: readonly string[] = ["application/pdf"];

/** The menu wait's end with no "Save to PDF", from its last read: numbers only. */
const noMenuLine = (f: PageFacts) => `after the press of More: ${f.menus[0] > 0 ? `${f.menus[0]} new menu(s) with ${f.items[0]} item(s), none named Save to PDF` : "no new menu showed"}`
  + `; the page has ${f.loaded ? "" : "not "}loaded`;

/** The read right after a press of "Save to PDF" that missed: numbers only. */
const missFactsLine = (f: PageFacts) => `after the miss of Save to PDF: ${f.menus[0]} new menu(s) with ${f.items[0]} item(s), ${f.found[0]} named Save to PDF`
  + `; the page has ${f.loaded ? "" : "not "}loaded; the tab is ${f.hidden ? "hidden" : "shown"}`;

/** A press of the top card's More: null, or the code of its miss. */
async function pressMore(ctx: ScriptContext, tab: JobTab, handle: string): Promise<FailureCode | null> {
  const more = await tab.click(MORE);
  if (more === null) return null;
  ctx.log(missLine("the top card's More", more));
  return stopOr(tab, handle, "page_changed");
}

/** Reads of the menu every POLL_MS for at most `menuMs`: a stop code, true when "Save to PDF" shows, else the last read. `first`: the first read. */
async function menuWait(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits, first?: (f: PageFacts) => void): Promise<FailureCode | true | PageFacts> {
  for (let waited = 0; ; waited += POLL_MS) {
    step(ctx);
    const f = await tab.read([SAVE_PDF]);
    if (waited === 0) first?.(f);
    const v = judge(f, handle);
    if (isStop(v)) return v;
    if (f.found[0] > 0) return true;
    if (waited >= w.menuMs) return f;
    await ctx.sleep(POLL_MS);
  }
}

/** The menu's wait that found no "Save to PDF": its stop code, or `no_pdf_menu` with the line of its last read. */
function noPdfMenu(ctx: ScriptContext, menu: FailureCode | PageFacts): FailureCode {
  if (typeof menu === "string") return menu;
  ctx.log(noMenuLine(menu));
  return "no_pdf_menu";
}

/** The press of "Save to PDF" with the capture: the file, a code, or a miss (`none`, `covered`) that C13 lets the job press again. */
async function pressSave(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits): Promise<{ file: Buffer } | { code: FailureCode } | { miss: "none" | "covered" }> {
  step(ctx);
  const got = await tab.clickForFile(SAVE_PDF, { waitMs: w.downloadMs, maxBytes: LIMITS.result_bytes, types: PDF_TYPES });
  if ("miss" in got) {
    ctx.log(missLine("the menu's Save to PDF", got.miss));
    return got.miss === "many" ? { code: await stopOr(tab, handle, "no_pdf_menu") } : { miss: got.miss };
  }
  if ("code" in got && got.code === "download_timeout") return { code: await stopOr(tab, handle, "download_timeout") };
  return got;
}

/**
 * Steps 4 to 6: the two clicks and the file. A stop that shows meanwhile ends the job with its code. `page`: the read
 * before the press. A menu that closed before the press of "Save to PDF" gets at most one more press of each (step 5).
 */
async function takeFile(ctx: ScriptContext, tab: JobTab, handle: string, w: Waits, page: PageFacts): Promise<{ file: Buffer } | { code: FailureCode }> {
  step(ctx);
  ctx.log(`the job presses the top card's More (the tab: ${page.width} x ${page.height}, ${page.hidden ? "hidden" : "shown"})`);
  let code = await pressMore(ctx, tab, handle);
  if (code !== null) return { code };
  let menu = await menuWait(ctx, tab, handle, w);
  if (menu !== true) return { code: noPdfMenu(ctx, menu) };
  const first = await pressSave(ctx, tab, handle, w);
  if (!("miss" in first)) return first;
  menu = await menuWait(ctx, tab, handle, w, (f) => ctx.log(missFactsLine(f)));
  if (typeof menu === "string") return { code: menu };
  if (menu !== true) {
    // A More pressed while its menu shows can close that menu.
    if (menu.menus[0] > 0) return { code: noPdfMenu(ctx, menu) };
    step(ctx);
    ctx.log("no new menu showed again; the job presses the top card's More once more");
    code = await pressMore(ctx, tab, handle);
    if (code !== null) return { code };
    menu = await menuWait(ctx, tab, handle, w);
    if (menu !== true) return { code: noPdfMenu(ctx, menu) };
  }
  const again = await pressSave(ctx, tab, handle, w);
  return "miss" in again ? { code: await stopOr(tab, handle, "no_pdf_menu") } : again;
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
    tab = await ctx.pages.open(link, { signal: ctx.signal, log: (line) => ctx.log(line) });
    const page = await waitForPage(ctx, tab, handle, w);
    if (typeof page === "string") return { code: page };
    return await takeFile(ctx, tab, handle, w, page);
  } catch (e) {
    if (ctx.signal.aborted) return { code: "timeout" };
    ctx.log(e instanceof PageError ? e.message : `a step failed (${(e as Error).name})`);
    return { code: "browser_error" };
  } finally {
    await tab?.close();
  }
};

export const linkedinScript: JobScript = profilePdfScript();
