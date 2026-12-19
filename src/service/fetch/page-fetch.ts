// PageFetch in the service (contract C11, "PageFetch"; the PageFetch design, docs/superpowers/specs/2026-11-15-page-
// fetch-design.md, sections 5.1 to 5.9; board ab-v16.102, stage 2). An agent gives one URL; the service loads it in a clean
// private window of the agent Chrome that no client sees, waits until the page has rendered, converts the live DOM to
// markdown with Defuddle in an isolated world of the tab, ends the window, and answers the markdown with a short header.
//
// The order: the arguments; the scope's fetch list in strict mode (board ab-v16.113: the URL must match an entry); a read
// on from the scope's memory (an `offset` past 0); the address rule (address.ts), before the rate and any window; the
// scope's rate; the receiver's `fetch` feature and the readiness; the one private window (lock.ts,
// shared with the sign-in act); the window (C10's windows.create with the mark `fetch`), its tab hidden, the service's own
// session on it (the guard on every request of the tab, its frames and its workers, the dialogs, the downloads), the
// move outside the screen; the navigation, the ready wait and the challenge check; the conversion; a caller's step on the
// open page (`agent-browser page-capture`; the service passes none); the end (C4's fetch_end: the service never closes
// the window itself); the memory, the answer and the one log line.
//
// Strict mode (board ab-v16.113): a caller that passes a fetch list (the option fetchList; `agent-browser page-fetch`,
// src/page-fetch-cli.ts, always does; the service passes none, so its PageFetch is C11's) fetches only URLs that match
// its entries (fetch-list.ts). The guard then also fails each request of the window that matches no entry or that is no
// GET or HEAD (and counts it), and a request of the main document that the list refuses ends the fetch. The address rule
// stays on top. The answer's header gets the line `Fetch list: strict (<n> requests blocked)`. Each text of strict mode
// names the list file, never the URL, its query or its fragment. With page-capture's asset setting (the option assets)
// an off-list asset (assetUrl) whose host passes the address rule goes on, and it is not counted as blocked; an off-list
// socket to a host that is not on the list counts as blocked, and the fetch goes on.
//
// No input: the service sends no Input.* event and no key, grants no permission and answers no prompt. The log line holds
// the scope, the host, the result, the HTTP status, the time, the size, the downloads that started and the WebSockets and
// WebTransports that the page opened: never a URL path, a query or the page's text.

import { randomBytes } from "node:crypto";
import type { ActScreen } from "../signins/act.ts";
import { MARK_TITLE, call } from "../signins/act-page.ts";
import { outsideScreen } from "../signins/act-rules.ts";
import { checkUrl, hostOf, systemResolve, type HostCheck, type Resolve } from "./address.ts";
import { fetchListAllows } from "./fetch-list.ts";
import { CHECK_PAGE_NOTE, CHECK_READ, CONSENT_LAYER_NOTE, challengeOf, checkArgs, convertExpression, defuddleBundle, looksLikeCheckPage, type CheckRead, type Converted } from "./fetch-page.ts";
import type { Release, WindowLock } from "./lock.ts";
import { PDF_MEMORY_BYTES, PdfError, pdfMarkdown, readPdf, type ReadPdfOptions, type PdfText } from "./pdf-text.ts";

/** The tool's name (the operator's name, C11). */
export const PAGE_FETCH = "PageFetch";
/** The receiver's hello feature of the fetch window (C4): the service tests for membership in the hello's list. */
export const FETCH_FEATURE = "fetch";
/** The bridge's error of a window while another private window is open (C10). */
const PRIVATE_WINDOW = "another private window is open";

/** The first values (C11; the design, sections 5.1, 5.5 and 5.8). */
export const FETCH_LIMITS = {
  /** The longest wait for ready, from the navigation's start. */
  readyMs: 30_000,
  /** The whole fetch, from the window's turn to the conversion's answer. */
  wholeMs: 60_000,
  /** Ready: no navigation has started for this long. */
  settleMs: 2_000,
  /** Ready: no network request of the tab has been open for this long. */
  quietMs: 500,
  /** The most navigations of the main frame after the first (redirects and the page's own). */
  navigations: 10,
  /**
   * The most different hosts (scheme and host) in one fetch: each request to another host fails, and the fetch goes on;
   * a request of the main document to another host ends the fetch (`blocked`; board ab-v16.105).
   */
  hosts: 64,
  /** The end: fetch_end, once more after 500 ms, waits at most this long in all. */
  endMs: 20_000,
  /** C4: fetch_end's wait from its send. */
  receiverMs: 9_000,
  /** Each CDP command of the service's own session waits at most this long. */
  cdpMs: 30_000,
  /** The move of the window outside the screen. */
  moveMs: 3_000,
  /** A frame, a worker or a popup whose guard failed: Chrome reports its end within this long, else it is live. */
  goneMs: 500,
  /** The longest wait for the private window behind other fetches and acts. */
  waitMs: 600_000,
  /** The scope's rate: at most `rate` fetches in `rateMs`. */
  rate: 30,
  rateMs: 600_000,
  /** The scope's memory of results: each for this long, at most `memoryCount`. */
  memoryMs: 900_000,
  memoryCount: 20,
  /** One answer holds at most this many characters of markdown. */
  partChars: 100_000,
  /** `main` with fewer characters than this converts the whole page instead. */
  fallbackChars: 200,
  /** The service keeps at most this many characters of one result. */
  keepChars: 5_000_000,
  /** A PDF's bytes: at most 25 MB (`too_large` above). */
  pdfBytes: 25 * 1024 * 1024,
  /** A PDF's read may raise the service's resident memory by at most this many bytes (`too_large` above; pdf-text.ts). */
  pdfMemory: PDF_MEMORY_BYTES,
} as const;
/** A PDF's bytes come through the stream in parts of at most this many bytes (each answer stays far below the link's 8 MiB line). */
export const PDF_PART_BYTES = 1024 * 1024;
type Limits = { -readonly [K in keyof typeof FETCH_LIMITS]: number };

export type FetchCode = "refused" | "blocked" | "timeout" | "too_large" | "busy" | "unavailable";
/**
 * An answer with its parts (`agent-browser page-fetch --json`): `text` is the MCP answer (the header, an empty line, the
 * markdown); `part` is null for a whole answer, else its characters and the next part's offset (null at the last part);
 * `blocked` is null with no fetch list.
 */
export type FetchAnswer = {
  text: string; url: string; title: string; status: number | null; kind: "html" | "pdf"; mode: "main" | "whole"; fallback: boolean;
  length: number; cut: boolean; part: { from: number; to: number; next: number | null } | null; notes: string[]; blocked: number | null; markdown: string;
  /** True when the header has CHECK_PAGE_NOTE. */
  checkPage: boolean;
};

/**
 * A step on the open page (`agent-browser page-capture`): it runs after the ready wait and the reads, before the window's
 * end, and only for a page that the fetch gives (never for an answer from the memory). The guard stays on each request
 * meanwhile. Its own limit `ms` ends it: the window ends then in any case.
 */
export type FetchStep<T> = { ms: number; run(page: FetchStepPage): Promise<T> };
export type FetchStepPage = {
  readonly kind: "html" | "pdf";
  /** One CDP command of STEP_METHODS on the tab's own session; after the step's end (its limit too) each send fails. */
  send(method: string, params?: Record<string, unknown>): Promise<any>;
};
/**
 * The step's end: its value, or `timeout` (its limit), `failed` (its own error), `changed` (while it ran, the main frame
 * started a navigation, or a cause that ends a fetch came: a value of that time can show another page).
 */
export type FetchStepOutcome<T> = { ok: true; value: T } | { ok: false; why: "timeout" | "failed" | "changed"; error?: unknown };
type StepRun = { step: FetchStep<unknown>; outcome: FetchStepOutcome<unknown> | null };
/** A tool error (C11): its code and one plain sentence. */
export class FetchRefusal extends Error {
  readonly code: FetchCode;
  constructor(code: FetchCode, sentence: string) { super(`Not fetched (${code}): ${sentence}`); this.code = code; }
}
const no = (code: FetchCode, sentence: string): never => { throw new FetchRefusal(code, sentence); };

/**
 * A fetch list (board ab-v16.113): its normalized entries (fetch-list.ts; [] refuses every URL), and its name for the texts
 * (the allow file's name, never a path of the box), which never hold the URL, its query or its fragment.
 */
export type FetchList = { readonly entries: readonly string[]; readonly name: string };

/**
 * page-capture's asset setting (src/page-capture-assets.ts). `pass`: false when an off-list socket of this run denied the
 * host. `socket`: the host of an off-list socket (null when its URL gives none); `blocked` goes on, `end` ends the fetch.
 */
export type FetchAssets = { pass(host: string): boolean; socket(host: string | null): "blocked" | "end" };
export const ASSET_TYPES: ReadonlySet<string> = new Set(["Image", "Stylesheet", "Font", "Script"]);

/** The caller: the MCP session's scope and how its request was admitted. */
export type FetchCaller = { scope: string; admission: "local" | "remote" };
type Args = { url: string; host: string; mode: "main" | "whole"; offset: number };
type Front = { host: string; list: FetchList | null };

/** What the model gives PageFetch (model.ts, actPort): its bridge, the hiding of its tabs and their events. */
export interface FetchModelPort {
  notReady(): string | null;
  /** The generation of the model's link: each link end and each new link (a new hello, a new Chrome) moves it. */
  link(): number;
  call<T = any>(op: string, args?: unknown[], o?: { wait?: number }): Promise<T>;
  hide(tabId: number): void;
  listen(fn: (ev: Record<string, any>) => void): () => void;
}
/** The receiver's channel main (C4) for the fetch window, and its hello's features. */
export interface FetchReceiver {
  features(): ReadonlySet<string>;
  request(op: "fetch_end", body: Record<string, unknown>, waitMs: number): Promise<Record<string, unknown>>;
}

export type PageFetchOptions = {
  model: FetchModelPort; receiver: FetchReceiver; lock: WindowLock;
  /** The X level (Linux): the move of the fetch window outside the screen; null: no move. */
  screen: ActScreen | null;
  log: (line: string) => void;
  /** The box's resolver (tests: a fake). */
  resolve?: Resolve;
  /** Defuddle's script (tests: a fake). */
  bundle?: () => string;
  /** pdf.js's read of a PDF in its worker thread (pdf-text.ts; tests: a fake). */
  readPdf?: (bytes: Uint8Array, o: ReadPdfOptions) => Promise<PdfText>;
  /**
   * Strict mode (board ab-v16.113): the calling scope's fetch list at the call, or null (no fetch list: PageFetch takes any
   * public URL, as C11 says). The service passes none; `agent-browser page-fetch` passes its allow file's. Absent: null.
   */
  fetchList?: (scope: string) => FetchList | null;
  /**
   * Strict mode only: page-capture's asset setting (src/page-capture-assets.ts). `pass` gets each asset's host after its
   * address rule and before its Fetch.continueRequest, because the command's address proxy serves only the list's hosts
   * and those.
   */
  assets?: FetchAssets;
  /** Tests only: shorter limits, a clock, and the live tests' one local server. */
  limits?: Partial<Limits>;
  now?: () => number;
  admit?: (u: URL) => boolean;
};

/**
 * One fetched page in the scope's memory; `checkPage`: a bot check page's status and title (board ab-v16.107), so the
 * header gets CHECK_PAGE_NOTE; `consentLayer`: the conversion's safety rule kept a consent layer (board ab-v16.109), so
 * the header gets CONSENT_LAYER_NOTE, after CHECK_PAGE_NOTE when both apply.
 */
type Result = { url: string; title: string; status: number | null; kind: "html" | "pdf"; whole: boolean; fallback: boolean; markdown: string; cut: boolean; downloads: number; checkPage: boolean; consentLayer: boolean;
  /** Strict mode (board ab-v16.113): the requests that the fetch list blocked; null for a fetch with no fetch list. */
  blocked: number | null };

/**
 * A PDF main document (board ab-v16.103): its response is held at Fetch's response stage while the service reads its
 * bytes; then the state is `read` (the bytes), `large` (past pdfBytes) or `failed` (the stream failed, or the fetch ended).
 */
type PdfState = { state: "reading" } | { state: "read"; bytes: Buffer } | { state: "large" } | { state: "failed" };
/** The media type of a Content-Type value, in lower case (`application/pdf; charset=x` gives `application/pdf`). */
const mediaType = (v: unknown) => (typeof v === "string" ? v.split(";")[0].trim().toLowerCase() : null);
/** One header of a paused response's headers (Fetch's [{name, value}]), by its name in any case. */
const headerOf = (headers: unknown, name: string): string | null => {
  if (!Array.isArray(headers)) return null;
  const h = headers.find((x) => typeof x?.name === "string" && x.name.toLowerCase() === name);
  return typeof h?.value === "string" ? h.value : null;
};
const PDF_TYPE = "application/pdf";

/** The fetch's state while it runs. */
type Run = {
  scope: string; url: string; mode: "main" | "whole";
  window: number | null; tab: number | null; frame: string | null;
  /** The model's link of the window's windows.create: Chrome gives tab ids again after a restart, so an id is a tab of this link only. */
  link: number | null;
  /** The tab's popups: each is closed. */
  popups: Set<number>;
  navs: number; navAt: number; loaded: boolean; status: number | null; mime: string | null;
  open: Set<string>; quietAt: number;
  frameUrls: Set<string>;
  hosts: Map<string, Promise<HostCheck>>;
  refusedMain: string | null; refusedSocket: string | null; sockets: number; tooMany: boolean; tabGone: boolean; unguarded: boolean; navError: string | null;
  /** A request of the main document to a host past the fetch's host limit (board ab-v16.105): the fetch ends, `blocked`. */
  tooManyHosts: boolean;
  /** The child sessions (frames and workers) that Chrome detached. */
  gone: Set<string>;
  /** Each dedicated worker's session and its target id, which is the request id of the worker's script. */
  workers: Map<string, string>;
  /** The scripts of workers whose end no session of the fetch reports (no network reads, or detached): never open. */
  unseen: Set<string>;
  /** The children and popups whose failed guard waits to know whether Chrome ended them: the page is not ready meanwhile. */
  deciding: number;
  guarded: number; dialogs: number; downloads: number; done: boolean;
  /** The main document's PDF (its response held at the response stage), and its URL after redirects. */
  pdf: PdfState | null; pdfUrl: string | null;
  /** The end of the whole limit (performance.now()). */
  endAt: number;
  /** Strict mode (board ab-v16.113): the scope's fetch list at the call, or null; the requests that it blocked; a request of the main document that it refused. */
  list: FetchList | null; blocked: number; refusedList: "address" | "method" | null;
  /** Strict mode: a WebSocket or a WebTransport whose URL is not on the fetch list. */
  refusedSocketList: boolean;
  assets: FetchAssets | null;
};

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
/** A step reads and captures only: a Fetch, Target, Network, Runtime or Input command could undo the guard or act in the page. */
export const STEP_METHODS: ReadonlySet<string> = new Set(["Page.getLayoutMetrics", "Page.captureScreenshot"]);
const STEP_LATE = new Error("timeout");
const MAX_TITLE = 300;
const LOST = "The agent browser lost its fetch window before the page was ready.";

export class PageFetch {
  private readonly o: PageFetchOptions;
  private readonly limits: Limits;
  private readonly now: () => number;
  private readonly resolve: Resolve;
  private readonly memory = new Map<string, { key: string; at: number; result: Result }[]>();
  private readonly rates = new Map<string, number[]>();
  /** The last fetch's window did not end (its fetch_end failed): the window's next holder ends it first (lock.ts). */
  private endFailed = false;

  constructor(o: PageFetchOptions) {
    this.o = o;
    this.limits = { ...FETCH_LIMITS, ...o.limits };
    this.now = o.now ?? Date.now;
    this.resolve = o.resolve ?? systemResolve;
  }

  /** The tool's call for one MCP request: the answer's text, or a FetchRefusal with C11's text. */
  async fetch(c: FetchCaller, args: Record<string, unknown>): Promise<string> {
    return (await this.fetchAnswer(c, args)).text;
  }

  /**
   * C12, the start needs a site (C11, PageFetch: the order of a call, steps 1 to 4): the text of a read on from the memory,
   * or null for a call that passes them; a refusal is a FetchRefusal. Its step 4 takes no entry of the rate: the call's
   * fetch after the browser gate takes it.
   */
  async checkCall(c: FetchCaller, args: Record<string, unknown>): Promise<string | null> {
    return (await this.steps(c, args, "gate"))?.text ?? null;
  }

  /**
   * C11, a scope with no profile: steps 1 to 3 alone, with no read on from the memory, so a call that they pass gets the
   * scope's own refusal after them.
   */
  async checkFront(c: FetchCaller, args: Record<string, unknown>): Promise<void> {
    await this.steps(c, args, "front");
  }

  /**
   * The call with the answer's parts too (`agent-browser page-fetch --json`); its text is fetch()'s. With a step, `step`
   * is its end, or null when no window ran it (an answer from the memory).
   */
  async fetchAnswer(c: FetchCaller, args: Record<string, unknown>): Promise<FetchAnswer>;
  async fetchAnswer<T>(c: FetchCaller, args: Record<string, unknown>, step: FetchStep<T>): Promise<FetchAnswer & { step: FetchStepOutcome<T> | null }>;
  async fetchAnswer(c: FetchCaller, args: Record<string, unknown>, step?: FetchStep<unknown>): Promise<FetchAnswer & { step?: FetchStepOutcome<unknown> | null }> {
    if (!step) return (await this.steps(c, args, "fetch"))!;
    const s: StepRun = { step, outcome: null };
    const a = (await this.steps(c, args, "fetch", s))!;
    return { ...a, step: s.outcome };
  }

  private async steps(c: FetchCaller, args: Record<string, unknown>, until: "front" | "gate" | "fetch", step?: StepRun): Promise<FetchAnswer | null> {
    const t0 = performance.now();
    let result = "ok", status: number | null = null, size = 0, from = "", downloads = 0, sockets = 0, blocked = 0, passed = false;
    const at: Front = { host: "none", list: null };
    // The memory and the rate of every scope lose their old entries at each call (also a scope that does not come back).
    this.prune();
    try {
      const { a, key, kept } = await this.front(c, args, at, until !== "front");
      const list = at.list;
      if (kept) { from = " (from memory)"; status = kept.status; const out = this.answer(kept, a.offset); size = out.text.length; return out; }
      if (until === "front") { passed = true; return null; }
      this.take(c.scope, until === "gate");
      if (until === "gate") { passed = true; return null; }
      const r = await this.turn(c.scope, a.url, a.mode, list, (d, w, b) => { downloads = d; sockets = w; blocked = b; }, step);
      status = r.status;
      this.remember(c.scope, key, r);
      const out = this.answer(r, a.offset);
      size = out.text.length;
      return out;
    } catch (e) {
      result = e instanceof FetchRefusal ? e.code : "failed";
      throw e;
    } finally {
      if (!passed) this.logCall(c.scope, at, result, from, status, t0, size, downloads, sockets, blocked);
    }
  }

  /** C11, PageFetch: the order of a call, steps 1 to 3. */
  private async front(c: FetchCaller, args: Record<string, unknown>, at: Front, memory = true): Promise<{ a: Args; key: string; kept: Result | null }> {
    if (c.admission !== "local") no("unavailable", "PageFetch works only for sessions of this box.");
    const a = this.args(args);
    at.host = a.host;
    // Strict mode: the scope's fetch list at the call. The URL must match an entry, before the read on, the address
    // rule, the rate and any window: a refused URL costs no fetch and no lookup of its host.
    // Each text of strict mode names the list file, never the URL, its query or its fragment.
    const list = at.list = this.o.fetchList?.(c.scope) ?? null;
    if (list !== null && list.entries.length === 0) no("refused", `The fetch list in ${list.name} has no entry, so PageFetch fetches no URL.`);
    if (list !== null && !fetchListAllows(list.entries, a.url)) no("refused", `The URL is not on the fetch list in ${list.name}.`);
    const key = `${a.mode} ${a.url}`;
    // A read on: an offset past 0 reads the scope's memory of the same URL and mode, with no second fetch. In strict
    // mode only a result that a fetch in strict mode made, and whose final URL is on the list now.
    if (memory && a.offset > 0) {
      const kept = this.remembered(c.scope, key);
      if (kept && (list === null || (kept.blocked !== null && fetchListAllows(list.entries, kept.url)))) return { a, key, kept };
    }
    // The address rule before the rate and any window: a refused URL costs no fetch.
    const check = await checkUrl(a.url, this.resolve, { main: true, admit: this.o.admit });
    if (!check.ok) no("refused", `The host ${check.why}; ${NEVER_LOCAL}`);
    return { a, key, kept: null };
  }

  private logCall(scope: string, at: Front, result: string, from: string, status: number | null, t0: number, size: number, downloads: number, sockets: number, blocked: number): void {
    this.o.log(`page-fetch: scope ${scope}, host ${at.host}, result ${result}${from}, status ${status ?? "none"}, ${Math.round(performance.now() - t0)} ms, ${size} characters, ${downloads} downloads, ${sockets} websockets${at.list === null ? "" : `, ${blocked} blocked by the fetch list`}`);
  }

  // ---------------------------------------------------------------- the arguments, the memory, the rate

  private args(args: Record<string, unknown>): Args {
    const url = args.url;
    if (typeof url !== "string" || url.length === 0) no("refused", "Give the URL of a page as the argument url.");
    let u: URL;
    try { u = new URL(url as string); } catch { return no("refused", "The URL must be an absolute http or https URL."); }
    if (u.protocol !== "http:" && u.protocol !== "https:") no("refused", "The URL must use http or https.");
    const mode = args.mode === undefined ? "main" : args.mode;
    if (mode !== "main" && mode !== "whole") no("refused", "mode must be main or whole.");
    const offset = args.offset === undefined ? 0 : args.offset;
    if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) no("refused", "offset must be a whole number of 0 or more.");
    return { url: u.href, host: hostOf(u), mode: mode as "main" | "whole", offset: offset as number };
  }

  /** The old entries of every scope go: the results after 15 minutes, the rate's fetches after 10 minutes. */
  private prune(): void {
    const now = this.now();
    for (const [scope, list] of this.memory) {
      const kept = list.filter((m) => now - m.at < this.limits.memoryMs);
      if (kept.length) this.memory.set(scope, kept); else this.memory.delete(scope);
    }
    for (const [scope, list] of this.rates) {
      const kept = list.filter((t) => now - t < this.limits.rateMs);
      if (kept.length) this.rates.set(scope, kept); else this.rates.delete(scope);
    }
  }

  /** Tests: the results and the rate entries that the service keeps, over all scopes. */
  kept(): { results: number; scopes: number; rates: number } {
    let results = 0, rates = 0;
    for (const l of this.memory.values()) results += l.length;
    for (const l of this.rates.values()) rates += l.length;
    return { results, scopes: new Set([...this.memory.keys(), ...this.rates.keys()]).size, rates };
  }

  private remembered(scope: string, key: string): Result | null {
    const now = this.now();
    const list = (this.memory.get(scope) ?? []).filter((m) => now - m.at < this.limits.memoryMs);
    if (list.length) this.memory.set(scope, list); else this.memory.delete(scope);
    return list.find((m) => m.key === key)?.result ?? null;
  }

  private remember(scope: string, key: string, result: Result): void {
    const now = this.now();
    const list = (this.memory.get(scope) ?? []).filter((m) => now - m.at < this.limits.memoryMs && m.key !== key);
    list.push({ key, at: now, result });
    this.memory.set(scope, list.slice(-this.limits.memoryCount));
  }

  /** The scope's rate: a fetch past it gets `busy` with the time to wait. */
  private take(scope: string, check = false): void {
    const now = this.now();
    const list = (this.rates.get(scope) ?? []).filter((t) => now - t < this.limits.rateMs);
    if (list.length >= this.limits.rate) {
      this.rates.set(scope, list);
      const wait = Math.max(1, Math.ceil((list[0] + this.limits.rateMs - now) / 1000));
      no("busy", `This session made ${this.limits.rate} fetches in ${Math.round(this.limits.rateMs / 60_000)} minutes; try again in ${wait} s.`);
    }
    if (check) return;
    list.push(now);
    this.rates.set(scope, list);
  }

  /** The answer: the header, then the part of the markdown from `offset`; with its parts. */
  private answer(r: Result, offset: number): FetchAnswer {
    const total = r.markdown.length;
    if (offset > 0 && offset >= total) no("refused", `offset ${offset} is past the end of the page's ${total} characters.`);
    const end = Math.min(total, offset + this.limits.partChars);
    const lines = [
      `URL: ${r.url}`,
      `Title: ${r.title}`,
      `Status: ${r.status ?? "none"}`,
      `Kind: ${r.kind}`,
      `Mode: ${r.fallback ? `whole (main gave fewer than ${this.limits.fallbackChars} characters)` : r.whole ? "whole" : "main"}`,
      `Length: ${total} characters${r.cut ? ` (the service keeps at most ${this.limits.keepChars} characters of a page)` : ""}`,
    ];
    if (offset > 0 || end < total) lines.push(`Part: characters ${offset} to ${end}${end < total ? `; the next part starts at offset ${end}` : "; the last part"}`);
    if (r.blocked !== null) lines.push(`Fetch list: strict (${r.blocked} ${r.blocked === 1 ? "request" : "requests"} blocked)`);
    const head = lines.length;
    if (r.checkPage) lines.push(CHECK_PAGE_NOTE);
    if (r.consentLayer) lines.push(CONSENT_LAYER_NOTE);
    const notes = lines.slice(head);
    const markdown = r.markdown.slice(offset, end);
    return {
      text: `${lines.join("\n")}\n\n${markdown}`,
      url: r.url, title: r.title, status: r.status, kind: r.kind, mode: r.whole ? "whole" : "main", fallback: r.fallback, length: total, cut: r.cut,
      part: offset > 0 || end < total ? { from: offset, to: end, next: end < total ? end : null } : null,
      notes, blocked: r.blocked, markdown, checkPage: r.checkPage,
    };
  }

  // ---------------------------------------------------------------- the window's turn

  /** The feature and the readiness, the window's turn, then the fetch, which holds the window at most its whole limit and its end. */
  private async turn(scope: string, url: string, mode: "main" | "whole", list: FetchList | null, counts: (downloads: number, sockets: number, blocked: number) => void, step?: StepRun): Promise<Result> {
    this.usable();
    const release = await this.o.lock.fetch(this.limits.waitMs);
    if (release === "busy") no("busy", "Eight fetches already wait for the agent browser's private window; try again later.");
    if (release === "timeout") no("busy", `PageFetch waited ${Math.round(this.limits.waitMs / 60_000)} minutes for the agent browser's private window; try again later.`);
    try {
      this.usable();
      return await this.run(scope, url, mode, list, counts, step);
    } finally {
      const left = this.endFailed;
      this.endFailed = false;
      (release as Release)(left ? () => this.endLeft() : undefined);
    }
  }

  /** The end of a fetch window that did not end, which the window's next holder (an act or a fetch) runs before its own. */
  private async endLeft(): Promise<void> {
    try {
      await this.o.receiver.request("fetch_end", {}, this.limits.receiverMs);
      this.o.log("page-fetch: the left fetch window ended before the next private window");
    } catch (e) {
      this.o.log(`page-fetch: the left fetch window did not end before the next private window (${(e as Error).message === "timeout" ? "timeout" : "the receiver's answer"})`);
    }
  }

  private usable(): void {
    if (!this.o.receiver.features().has(FETCH_FEATURE)) no("unavailable", "The agent extension has no fetch window; it needs a newer release.");
    const notReady = this.o.model.notReady();
    // C11's readiness text, a whole sentence ("The agent browser is not ready: ...").
    if (notReady !== null) no("unavailable", notReady);
  }

  // ---------------------------------------------------------------- the fetch

  private async run(scope: string, url: string, mode: "main" | "whole", list: FetchList | null, counts: (downloads: number, sockets: number, blocked: number) => void, step?: StepRun): Promise<Result> {
    const r: Run = { scope, url, mode, window: null, tab: null, frame: null, link: null, popups: new Set(), navs: 0, navAt: 0, loaded: false, status: null, mime: null,
      open: new Set(), quietAt: 0, frameUrls: new Set(), hosts: new Map(), refusedMain: null, refusedSocket: null, sockets: 0, tooMany: false, tooManyHosts: false, tabGone: false, unguarded: false, workers: new Map(), unseen: new Set(),
      navError: null, gone: new Set(), deciding: 0, guarded: 0, dialogs: 0, downloads: 0, done: false, pdf: null, pdfUrl: null,
      endAt: performance.now() + this.limits.wholeMs, list, blocked: 0, refusedList: null, refusedSocketList: false, assets: list !== null ? this.o.assets ?? null : null };
    const off = this.o.model.listen((ev) => this.onEvent(r, ev));
    let opened = false, timer: NodeJS.Timeout | undefined;
    try {
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new FetchRefusal("timeout", `The page did not finish within ${this.limits.wholeMs / 1000} s.`)), this.limits.wholeMs);
      });
      // The page's work runs on after the limit until its next step sees the end (stopped): its own end is caught here.
      const work = this.page(r, () => { opened = true; });
      work.catch(() => {});
      const res = await Promise.race([work, limit]);
      if (step) { clearTimeout(timer); step.outcome = await this.step(r, res, step.step); }
      return res;
    } catch (e) {
      if (this.otherLink(r)) no("unavailable", LOST);
      throw e;
    } finally {
      clearTimeout(timer);
      r.done = true;
      counts(r.downloads, r.sockets, r.blocked);
      if (opened) await this.end(r);
      off();
    }
  }

  /** A step on the open page within its own limit; r.done is still false, so the guard holds each request meanwhile. */
  private async step(r: Run, res: Result, step: FetchStep<unknown>): Promise<FetchStepOutcome<unknown>> {
    const navs = r.navs, loaded = r.loaded;
    let timer: NodeJS.Timeout | undefined, over = false;
    const page: FetchStepPage = {
      kind: res.kind,
      send: (method, params = {}) => {
        if (over) return Promise.reject(new Error("the step ended"));
        if (!STEP_METHODS.has(method)) return Promise.reject(new Error(`a step does not send ${method.slice(0, 60)}`));
        return this.send(r, method, params);
      },
    };
    try {
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(STEP_LATE), step.ms); });
      const value = await Promise.race([Promise.resolve().then(() => step.run(page)), late]);
      if (r.navs !== navs || (loaded && !r.loaded)) return { ok: false, why: "changed" };
      try { this.stopped(r); } catch (e) { return { ok: false, why: "changed", error: e }; }
      return { ok: true, value };
    } catch (e) {
      return e === STEP_LATE ? { ok: false, why: "timeout" } : { ok: false, why: "failed", error: e };
    } finally {
      clearTimeout(timer);
      over = true;
    }
  }

  private lost(r: Run): boolean { return r.tabGone || this.otherLink(r); }
  private otherLink(r: Run): boolean { return r.link !== null && this.o.model.link() !== r.link; }

  private call<T = any>(r: Run, op: string, args: unknown[] = [], o: { wait?: number } = {}): Promise<T> {
    if (this.otherLink(r)) return Promise.reject(new Error("the link changed"));
    return this.o.model.call<T>(op, args, o);
  }

  private send(r: Run, method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    if (this.lost(r)) return Promise.reject(new Error("the fetch tab is gone"));
    return this.sendTo(r, r.tab!, method, params, sessionId);
  }

  private sendTo(r: Run, tabId: number, method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    return this.call(r, "debugger.sendCommand", [sessionId ? { tabId, sessionId } : { tabId }, method, params], { wait: this.limits.cdpMs });
  }

  /** An evaluation in a new isolated world of the tab's current document (a navigation drops each world). */
  private async evaluate<T>(r: Run, expression: string, tabId = r.tab!, frame = r.frame): Promise<T> {
    const w = await this.sendTo(r, tabId, "Page.createIsolatedWorld", { frameId: frame, worldName: `aw-fetch-${randomBytes(4).toString("hex")}`, grantUniversalAccess: false });
    const v = await this.sendTo(r, tabId, "Runtime.evaluate", { expression, contextId: w?.executionContextId, returnByValue: true, awaitPromise: false });
    if (!w || v?.exceptionDetails) throw new Error("the read failed");
    return v?.result?.value as T;
  }

  private async page(r: Run, opened: () => void): Promise<Result> {
    const m = this.o.model;
    // The fetch window: incognito, the mark fetch, the caller's scope, at about:blank, with no focus (C10), 1280 by 900
    // pixels: the conversion's removal of hidden elements reads the computed style at this width, so a responsive page's
    // desktop content counts as shown (board ab-v16.110; the daemon lead's condition).
    let w: any;
    r.link = m.link();
    try { w = await this.call(r, "windows.create", [{ url: "about:blank", focused: false, incognito: true, width: 1280, height: 900 }, r.scope, "fetch"]); }
    catch (e) {
      const why = (e as Error).message;
      if (why === "timeout") opened();
      if (why === PRIVATE_WINDOW) no("busy", "A private window of the operator is open in the agent browser; try again after it closes.");
      // The receiver's error, so that a window that never opens has its reason in the log (board ab-v16.94.31).
      this.o.log(`page-fetch: the fetch window did not open (windows.create failed: ${whyOf(e)})`);
      return no("unavailable", "The agent browser could not open its fetch window.");
    }
    opened();
    const tab = w?.tabs?.[0]?.id;
    if (!Number.isInteger(w?.id) || !Number.isInteger(tab) || w.incognito !== true) {
      this.o.log(`page-fetch: the fetch window did not open (windows.create gave ${!Number.isInteger(w?.id) ? "no window" : !Number.isInteger(tab) ? "no tab" : "a window that is not incognito"})`);
      no("unavailable", "The agent browser could not open its fetch window.");
    }
    r.window = w.id; r.tab = tab;
    m.hide(tab);
    try {
      // The service's own session on the tab: the guard (Fetch, every URL at the request stage) and the frames and
      // workers attached before they run, each with the same guard; downloads denied.
      await this.call(r, "debugger.attach", [tab]);
      await this.send(r, "Page.enable");
      await this.send(r, "Network.enable");
      await this.send(r, "Network.setBypassServiceWorker", { bypass: true });
      await this.send(r, "Page.setDownloadBehavior", { behavior: "deny" }).catch(() => {});
      // The response stage of every document too: a PDF main document is read there, before Chrome's PDF viewer or a
      // download can take it (board ab-v16.103, D1); every other response goes on at once.
      await this.send(r, "Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }] });
      await this.send(r, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
      const tree = await this.send(r, "Page.getFrameTree");
      r.frame = tree?.frameTree?.frame?.id ?? null;
    } catch { return no("unavailable", "The agent browser could not hold its fetch window."); }
    if (!r.frame) no("unavailable", "The agent browser could not hold its fetch window.");
    await this.moveOff(r);
    // The navigation: Page.navigate answers when the navigation commits or fails; the ready wait bounds it.
    r.navAt = performance.now(); r.loaded = false;
    const t0 = performance.now();
    void this.send(r, "Page.navigate", { url: r.url }).then((a) => { if (typeof a?.errorText === "string" && a.errorText) r.navError = a.errorText; }, () => {});
    let nextRead = 0, onCheck: string | null = null, shownTitle = "";
    for (;;) {
      // A PDF ends the wait first, before every other end (D1: Chrome's PDF viewer or a denied download ends the tab's
      // session once the response reaches Chrome): its read runs to its end, within the whole limit.
      if (r.pdf && r.pdf.state !== "reading") break;
      if (r.pdf) { if (r.done) this.stopped(r); await sleep(25); continue; }
      // A PDF that the network domain reports with no held response (no bytes): before the lost window's text.
      if (r.mime === PDF_TYPE) no("unavailable", "The agent browser could not read the PDF.");
      this.stopped(r);
      const now = performance.now(), atLimit = now - t0 >= this.limits.readyMs;
      const ready = r.loaded && now - r.navAt >= this.limits.settleMs && r.open.size === 0 && now - r.quietAt >= this.limits.quietMs && r.deciding === 0;
      // A navigation that failed (no answer, a refused name, a TLS error); one that a later navigation replaced waits on.
      // The receiver's rule blocked the page or a redirect before the guard saw it (a redirect to a refused IP literal):
      // Chrome gives no URL of it, so the text names none.
      if (r.navError === "net::ERR_BLOCKED_BY_CLIENT") no("refused", "The page or a redirect went to an address that the agent browser blocks; PageFetch never reaches the box itself or a private network.");
      if (r.navError && r.navError !== "net::ERR_ABORTED") no("timeout", `The page did not load (${r.navError}).`);
      if ((ready || atLimit) && now >= nextRead) {
        if (!r.loaded) no("timeout", `The page did not load within ${this.limits.readyMs / 1000} s.`);
        const read = await this.evaluate<CheckRead>(r, `(${CHECK_READ})(${checkArgs().map((a) => JSON.stringify(a)).join(", ")})`).catch(() => null);
        // A PDF response that came while the check read ran (review N2): the PDF's path above, not the page's.
        if (r.pdf) continue;
        this.stopped(r);
        const ch = read ? challengeOf(read, [...r.frameUrls]) : null;
        if (ch && "click" in ch) no("blocked", `The page shows a check that needs a person's click (${ch.click}); PageFetch never clicks.`);
        if (ch && "check" in ch) {
          onCheck = ch.check;
          if (atLimit) no("blocked", `The page stayed on a check page (${onCheck}) for ${this.limits.readyMs / 1000} s.`);
          nextRead = performance.now() + 1000;
        } else if (read) { shownTitle = String(read.title ?? ""); break; }
        else if (atLimit) no("timeout", `The page did not load within ${this.limits.readyMs / 1000} s.`);
      }
      await sleep(50);
    }
    if (r.pdf) return await this.pdfResult(r, r.pdf);
    // The conversion: Defuddle in a new isolated world of the rendered page.
    let bundle: string;
    try { bundle = (this.o.bundle ?? defuddleBundle)(); } catch { return no("unavailable", "The agent browser could not load its converter."); }
    let out: Converted | null;
    try { out = await this.evaluate<Converted>(r, convertExpression(bundle, r.url, r.mode, this.limits.fallbackChars)); } catch { out = null; }
    this.stopped(r);
    if (!out || typeof out.content !== "string") return no("unavailable", "The agent browser could not convert the page.");
    const cut = out.content.length > this.limits.keepChars;
    return {
      url: typeof out.url === "string" && out.url ? out.url : r.url,
      title: String(out.title ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE),
      status: r.status, kind: "html", whole: out.whole === true, fallback: out.fallback === true,
      markdown: cut ? out.content.slice(0, this.limits.keepChars) : out.content, cut, downloads: r.downloads,
      checkPage: looksLikeCheckPage(r.status, shownTitle), consentLayer: out.consentLayer === true,
      blocked: r.list === null ? null : r.blocked,
    };
  }

  /** The causes that end a fetch while it runs, in this order. */
  private stopped(r: Run): void {
    if (r.done) no("timeout", `The page did not finish within ${this.limits.wholeMs / 1000} s.`);
    if (r.refusedMain) no("refused", `The page went on to another address, and the host ${r.refusedMain}; ${NEVER_LOCAL}`);
    if (r.refusedList === "address") no("refused", `The page went on to an address that is not on the fetch list in ${r.list!.name}.`);
    if (r.refusedList === "method") no("refused", `The page sent a request of its document with a method other than GET or HEAD, which the fetch list in ${r.list!.name} never lets go.`);
    if (r.refusedSocketList) no("refused", `The page opened a connection to an address that is not on the fetch list in ${r.list!.name}.`);
    if (r.refusedSocket) no("refused", `The page opened a connection, and the host ${r.refusedSocket}; ${NEVER_LOCAL}`);
    if (r.tooMany) no("blocked", `The page went through more than ${this.limits.navigations} navigations.`);
    if (r.tooManyHosts) no("blocked", `The page went on to more than ${this.limits.hosts} hosts.`);
    if (r.unguarded) no("unavailable", "The agent browser could not guard a frame, a worker or a popup of the page.");
    if (this.lost(r)) no("unavailable", LOST);
  }

  // ---------------------------------------------------------------- PDFs (board ab-v16.103)

  /** A PDF main document's response at the response stage: its bytes through a stream, at most pdfBytes; then the request fails. */
  private async takePdf(r: Run, id: string, headers: unknown): Promise<void> {
    const max = this.limits.pdfBytes;
    const declared = Number(headerOf(headers, "content-length") ?? NaN);
    const encoded = (headerOf(headers, "content-encoding") ?? "identity").trim().toLowerCase() !== "identity";
    let stream: string | null = null;
    // The state goes to the run only after the stream's close and the request's fail have gone (the fetch can end then).
    let end: PdfState = { state: "failed" };
    try {
      // A Content-Length above the limit (with no content encoding): too large, with no byte read.
      if (!encoded && Number.isFinite(declared) && declared > max) { end = { state: "large" }; return; }
      const s = await this.send(r, "Fetch.takeResponseBodyAsStream", { requestId: id });
      stream = typeof s?.stream === "string" ? s.stream : null;
      if (!stream) throw new Error("no stream");
      const parts: Buffer[] = [];
      let size = 0;
      for (;;) {
        if (r.done) throw new Error("the fetch ended");
        const c = await this.send(r, "IO.read", { handle: stream, size: PDF_PART_BYTES });
        const part = Buffer.from(typeof c?.data === "string" ? c.data : "", c?.base64Encoded === true ? "base64" : "utf8");
        size += part.length;
        // Past the limit: no more reads (a stream with no Content-Length, or a wrong one).
        if (size > max) { end = { state: "large" }; return; }
        parts.push(part);
        if (c?.eof === true) break;
      }
      end = { state: "read", bytes: Buffer.concat(parts, size) };
    } catch { end = { state: "failed" }; }
    finally {
      if (stream) await this.send(r, "IO.close", { handle: stream }).catch(() => {});
      // The response never reaches Chrome: no PDF viewer, no download (Page.navigate answers net::ERR_ABORTED).
      void this.send(r, "Fetch.failRequest", { requestId: id, errorReason: "Aborted" }).catch(() => {});
      r.pdf = end;
    }
  }

  /** The answer of a PDF: pdf.js's text of each page (pdf-text.ts), in its worker thread, within the whole limit. */
  private async pdfResult(r: Run, p: PdfState): Promise<Result> {
    if (p.state === "large") no("too_large", `The PDF is larger than ${+(this.limits.pdfBytes / (1024 * 1024)).toFixed(1)} MB.`);
    if (p.state !== "read") return no("unavailable", "The agent browser could not read the PDF.");
    let text: PdfText;
    try { text = await (this.o.readPdf ?? readPdf)(p.bytes, { timeoutMs: r.endAt - performance.now(), keepChars: this.limits.keepChars, memoryBytes: this.limits.pdfMemory }); }
    catch (e) {
      if (e instanceof PdfError && e.kind === "password") no("unavailable", "The PDF needs a password; PageFetch reads no protected PDF.");
      if (e instanceof PdfError && e.kind === "memory") no("too_large", `The PDF needs more than ${+(this.limits.pdfMemory / (1024 * 1024)).toFixed(1)} MB of memory to read.`);
      if (e instanceof PdfError && e.kind === "timeout") no("timeout", `The page did not finish within ${this.limits.wholeMs / 1000} s.`);
      return no("unavailable", "The agent browser could not read the PDF.");
    }
    const markdown = pdfMarkdown(text.pages);
    const cut = text.cut || markdown.length > this.limits.keepChars;
    return {
      url: r.pdfUrl ?? r.url,
      title: text.title.replace(/\s+/g, " ").trim().slice(0, MAX_TITLE),
      status: r.status, kind: "pdf", whole: r.mode === "whole", fallback: false,
      markdown: markdown.length > this.limits.keepChars ? markdown.slice(0, this.limits.keepChars) : markdown, cut, downloads: r.downloads,
      checkPage: false, // a PDF is no bot check page: no check read runs for it
      consentLayer: false, // and no conversion of a DOM runs for it
      blocked: r.list === null ? null : r.blocked,
    };
  }

  /** The window outside the screen (Linux: the X level, as the sign-in act's window), before the page loads. */
  private async moveOff(r: Run): Promise<void> {
    const screen = this.o.screen;
    if (!screen) return;
    const size = screen.size();
    if (!size) no("unavailable", "The agent browser could not keep its fetch window off the screen.");
    const marker = `aw-fetch-${randomBytes(8).toString("hex")}`;
    await this.evaluate(r, call(MARK_TITLE, marker)).catch(() => null);
    for (const end = performance.now() + this.limits.moveMs; performance.now() < end && !this.otherLink(r);) {
      if ((await screen.moveOff(marker).catch(() => 0)) > 0) {
        const placed = await this.call(r, "windows.get", [r.window]).catch(() => null);
        if (placed && outsideScreen(placed, size!)) return;
      }
      await sleep(100);
    }
    no("unavailable", "The agent browser could not keep its fetch window off the screen.");
  }

  /** C4's fetch_end, once more after 500 ms when it fails, within the end's limit; the receiver ends a left window before the next one. */
  private async end(r: Run): Promise<void> {
    const until = performance.now() + this.limits.endMs;
    for (let tryNo = 1; ; tryNo++) {
      const left = Math.max(1, until - performance.now());
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), left); });
      try { await Promise.race([this.o.receiver.request("fetch_end", {}, Math.min(this.limits.receiverMs, left)), late]); return; }
      catch (e) {
        if (tryNo === 1 && until - performance.now() > 500) { await sleep(500); continue; }
        this.o.log(`page-fetch: fetch_end failed${tryNo === 1 ? " at the end's limit" : " twice"} (${(e as Error).message === "timeout" ? "timeout" : "the receiver's answer"}); the next private window or the receiver's start ends the fetch window`);
        this.endFailed = true;
        return;
      } finally { clearTimeout(timer); }
    }
  }

  // ---------------------------------------------------------------- the tab's events

  private onEvent(r: Run, ev: Record<string, any>): void {
    if (r.done || r.tab === null || this.otherLink(r)) return;
    switch (ev.ev) {
      case "debugger.onEvent": {
        const tab = ev.source?.tabId;
        if (tab === r.tab) this.onCdp(r, String(ev.method), ev.params ?? {}, typeof ev.source?.sessionId === "string" ? ev.source.sessionId : undefined);
        // Each request of a popup fails: the popup closes, and it loads nothing. In strict mode one that the fetch list
        // refuses counts as blocked too.
        else if (r.popups.has(tab) && ev.method === "Fetch.requestPaused" && typeof ev.params?.requestId === "string") {
          r.guarded++;
          if (r.list !== null && this.offList(r, String(ev.params.request?.url ?? ""), ev.params.request?.method) !== null) r.blocked++;
          void this.sendTo(r, tab, "Fetch.failRequest", { requestId: ev.params.requestId, errorReason: "BlockedByClient" }).catch(() => {});
        }
        return;
      }
      case "debugger.onDetach": if (ev.source?.tabId === r.tab) r.tabGone = true; return;
      case "tabs.onRemoved": if (ev.tabId === r.tab) r.tabGone = true; r.popups.delete(ev.tabId); return;
      case "tabs.onReplaced": if (ev.removedTabId === r.tab) r.tabGone = true; return;
      case "webNavigation.onCreatedNavigationTarget": if (ev.details?.sourceTabId === r.tab) this.onPopup(r, ev.details?.tabId); return;
      case "tabs.onCreated": if (ev.tab?.incognito === true && ev.tab?.openerTabId === r.tab) this.onPopup(r, ev.tab?.id); return;
      case "downloads.onCreated":
        // Downloads are denied (Page.setDownloadBehavior), and the receiver cancels each download of a fetch window (C10):
        // the service only counts an incognito download that starts while the fetch runs, for its log line.
        if (ev.item?.incognito === true) r.downloads++;
        return;
      case "bridge.tooLarge":
        // A paused request too large for the link: the guard cannot read it, so it fails.
        if (ev.tabId === r.tab && ev.of === "debugger.onEvent" && ev.method === "Fetch.requestPaused" && typeof ev.requestId === "string") {
          r.guarded++;
          void this.sendTo(r, r.tab!, "Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }, typeof ev.sessionId === "string" ? ev.sessionId : undefined).catch(() => {});
        }
        return;
    }
  }

  private onCdp(r: Run, method: string, p: any, session: string | undefined): void {
    const now = performance.now();
    switch (method) {
      case "Fetch.requestPaused": this.guard(r, p, session); return;
      case "Target.attachedToTarget": this.onChild(r, p); return;
      case "Target.detachedFromTarget": if (typeof p.sessionId === "string") { r.gone.add(p.sessionId); this.unseen(r, p.sessionId, now); } return;
      case "Page.javascriptDialogOpening":
        // A dialog (alert, confirm, prompt, beforeunload) is dismissed.
        r.dialogs++;
        void this.send(r, "Page.handleJavaScriptDialog", { accept: false }, session).catch(() => {});
        return;
      case "Network.webSocketCreated": case "Network.webTransportCreated":
        // A WebSocket or a WebTransport of the tab, a frame or a worker is no request of the guard. In the service the
        // receiver's rule blocks each one in a fetch tab (C5), and the page goes on. `agent-browser page-fetch` has no
        // receiver (board ab-v16.113): there a socket to a host on its fetch list opens (Chrome's host resolver rules stop
        // every other host). The service counts each one for the log line. In strict mode a socket whose URL is not on the
        // fetch list ends the fetch (with no lookup of its host), except with page-capture's asset setting (below); one
        // whose host fails the address rule (within the fetch's host limit) ends it too.
        r.sockets++;
        if (typeof p.url !== "string") return;
        // Chromium 156's Network.setBlockedURLs does not stop a socket: with page-capture's asset setting only the
        // command's proxy keeps it from its host, also from a host whose asset passed.
        if (r.list !== null && !socketOnList(r.list.entries, p.url)) {
          if (r.assets?.socket(socketHost(p.url)) === "blocked") { r.blocked++; return; }
          r.refusedSocketList = true;
          return;
        }
        void this.check(r, p.url).then((c) => { if (!c.ok && !("over" in c && c.over) && !r.refusedSocket) r.refusedSocket = c.why; });
        return;
      case "Network.loadingFinished": case "Network.loadingFailed":
        // A request of the tab ends when any session of the fetch reports its end: Chrome reports the start of a dedicated
        // worker's script in the tab's session and its end in the worker's session, both with the worker's target id.
        this.ended(r, p.requestId, now);
        return;
    }
    if (session !== undefined) return;
    switch (method) {
      case "Page.frameNavigated":
        if (!p.frame?.parentId) { r.navAt = now; r.loaded = false; }
        else if (typeof p.frame?.url === "string") r.frameUrls.add(p.frame.url);
        return;
      case "Page.navigatedWithinDocument": if (p.frameId === r.frame) r.navAt = now; return;
      case "Page.loadEventFired": r.loaded = true; return;
      case "Network.requestWillBeSent": if (typeof p.requestId === "string" && !r.unseen.has(p.requestId)) r.open.add(p.requestId); return;
      case "Network.responseReceived":
        if (p.type === "Document" && p.frameId === r.frame && Number.isInteger(p.response?.status)) { r.status = p.response.status; r.mime = mediaType(p.response?.mimeType); }
        return;
    }
  }

  /** A request of the tab that ended: the tab's count drops it, and the quiet time starts when no request is open. */
  private ended(r: Run, id: unknown, now: number): void {
    if (typeof id === "string" && r.open.delete(id) && r.open.size === 0) r.quietAt = now;
  }

  /** A worker whose session reports no end of its script (no network reads, or Chrome detached it): its script is never open. */
  private unseen(r: Run, session: string, now: number): void {
    const id = r.workers.get(session);
    if (id === undefined) return;
    r.unseen.add(id);
    this.ended(r, id, now);
  }

  /**
   * The address rule of one URL of the fetch, each host checked once in the fetch, at most `hosts` different hosts (the
   * box's resolver runs on a small shared pool): a request to another host fails (`over`), and the fetch goes on; the
   * guard ends the fetch for a request of the main document to another host (board ab-v16.105).
   */
  private check(r: Run, url: string): Promise<HostCheck & { over?: true }> {
    let u: URL;
    try { u = new URL(url); } catch { return Promise.resolve({ ok: false, why: "a URL that the service cannot read" }); }
    if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return Promise.resolve({ ok: true });
    const key = `${u.protocol}//${u.host}`;
    let c = r.hosts.get(key);
    if (!c) {
      if (r.hosts.size >= this.limits.hosts) return Promise.resolve({ ok: false, why: `${u.hostname} is past the limit of ${this.limits.hosts} hosts in one fetch`, over: true });
      c = checkUrl(url, this.resolve, { admit: this.o.admit });
      r.hosts.set(key, c);
    }
    return c;
  }

  /**
   * Strict mode (board ab-v16.113): why the fetch list refuses a request, `address` (its URL matches no entry) or
   * `method` (no GET and no HEAD), or null. data:, blob: and about: pass, as the address rule passes them.
   */
  private offList(r: Run, url: string, method: unknown): "address" | "method" | null {
    let u: URL;
    try { u = new URL(url); } catch { return "address"; }
    if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:") return null;
    if (!fetchListAllows(r.list?.entries ?? [], u)) return "address";
    return method === "GET" || method === "HEAD" ? null : "method";
  }

  /**
   * The guard: each paused request of the tab, its frames and its workers passes the address rule, else it fails. In
   * strict mode the fetch list comes first: a request that it refuses fails at once (no lookup of its host), and a request
   * of the main document that it refuses ends the fetch. The one exception is an asset of page-capture's setting
   * (assetUrl), whose host gets the address rule.
   */
  private guard(r: Run, p: any, session: string | undefined): void {
    const id = p.requestId;
    if (typeof id !== "string") return;
    // The response stage (only the tab's own session asks for it, for documents): a request that the guard let through.
    if (p.responseStatusCode !== undefined || p.responseErrorReason !== undefined) { this.onResponse(r, p, session); return; }
    const fail = () => { r.guarded++; void this.send(r, "Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" }, session).catch(() => {}); };
    const main = session === undefined && p.resourceType === "Document" && p.frameId === r.frame;
    if (main) {
      r.navs++; r.navAt = performance.now();
      if (r.navs > this.limits.navigations + 1) { r.tooMany = true; fail(); return; }
    }
    const url = String(p.request?.url ?? "");
    if (r.list !== null) {
      const off = this.offList(r, url, p.request?.method);
      const asset = off === "address" && r.assets !== null && !main ? assetUrl(url, p) : null;
      if (asset !== null) {
        void this.check(r, asset.href).then((c) => {
          // pass() only after the check: a socket that came during the check has denied the host by then.
          if (!c.ok || !r.assets!.pass(hostOf(asset))) { r.blocked++; fail(); return; }
          void this.send(r, "Fetch.continueRequest", { requestId: id }, session).catch(() => {});
        });
        return;
      }
      if (off !== null) {
        r.blocked++;
        if (main && r.refusedList === null) r.refusedList = off;
        fail();
        return;
      }
    }
    void this.check(r, url).then((c) => {
      if (c.ok) { void this.send(r, "Fetch.continueRequest", { requestId: id }, session).catch(() => {}); return; }
      // A host past the limit fails its request, and the fetch goes on; a request of the main document to such a host
      // ends the fetch (`blocked`; board ab-v16.105, re-check 168B note 4): else the main frame commits Chrome's error
      // page, and the answer would hold it with ok. The same in strict mode: the fetch list comes first (above).
      if (main && "over" in c && c.over) r.tooManyHosts = true;
      else if (main) r.refusedMain = c.why;
      fail();
    });
  }

  /**
   * A document's response, held before Chrome takes it: the main frame's PDF (type application/pdf, no redirect) is read
   * (takePdf); every other response goes on at once (board ab-v16.103).
   */
  private onResponse(r: Run, p: any, session: string | undefined): void {
    const id = p.requestId as string;
    const status = Number(p.responseStatusCode);
    const redirect = status >= 300 && status < 400 && headerOf(p.responseHeaders, "location") !== null;
    const main = session === undefined && p.resourceType === "Document" && p.frameId === r.frame && p.responseErrorReason === undefined;
    if (!main || redirect || r.pdf || mediaType(headerOf(p.responseHeaders, "content-type")) !== PDF_TYPE) {
      void this.send(r, "Fetch.continueRequest", { requestId: id }, session).catch(() => {});
      return;
    }
    r.pdf = { state: "reading" };
    r.status = Number.isInteger(status) ? status : null;
    r.mime = PDF_TYPE;
    r.pdfUrl = typeof p.request?.url === "string" ? p.request.url : null;
    void this.takePdf(r, id, p.responseHeaders);
  }

  /** A frame or a worker that Chrome attached before it runs: the same guard, its own children, then it runs. */
  private onChild(r: Run, p: any): void {
    const child = p.sessionId;
    if (typeof child !== "string") return;
    if (typeof p.targetInfo?.url === "string" && p.targetInfo.type === "iframe") r.frameUrls.add(p.targetInfo.url);
    if (p.targetInfo?.type === "worker" && typeof p.targetInfo.targetId === "string") r.workers.set(child, p.targetInfo.targetId);
    const kind = p.targetInfo?.type === "iframe" ? "frame" : typeof p.targetInfo?.type === "string" ? String(p.targetInfo.type).slice(0, 20) : "target";
    void (async () => {
      let step = "Fetch.enable", viaFrame = false;
      try {
        // The guard and the child's own children (each waits for its guard too), or no run (fail closed).
        try { await this.send(r, "Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, child); }
        catch (e) {
          // A dedicated worker whose session has no Fetch domain (Chrome's -32601; the fourth live run) loads through its
          // frame's network stack, where the frame's own guard (the tab's or a frame's Fetch) holds each of its requests.
          if (p.targetInfo?.type !== "worker" || !noMethod(e)) throw e;
          viaFrame = true;
        }
        step = "Target.setAutoAttach";
        try { await this.send(r, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, child); }
        catch (e) { if (!viaFrame || !noMethod(e)) throw e; }
        if (viaFrame) this.o.log("page-fetch: a worker of the fetch has no Fetch domain; its frame's guard holds its requests");
      } catch (e) {
        if (r.done) return;
        // A child that Chrome detached (a frame that ended, a worker that stopped, a frame that the receiver blocked before
        // it loaded) never runs: no failure of the guard. A live child with no guard ends the fetch, and it never runs.
        if (await this.goneSoon(r, () => r.gone.has(child))) { this.o.log(`page-fetch: a ${kind} of the fetch ended before its guard (${step})`); return; }
        if (!r.done) { this.o.log(`page-fetch: a ${kind} of the fetch got no guard (${step} failed: ${whyOf(e)})`); r.unguarded = true; }
        return;
      }
      // The child's WebSocket reads: defence in depth (the receiver's rule blocks each WebSocket and WebTransport of a fetch
      // tab, C5), so a failure is logged (also Chrome's -32601 of a worker with no Fetch domain), and the child runs with
      // its guard. A worker with no network reads reports no end of its script: the ready wait does not wait for it.
      await this.send(r, "Network.enable", {}, child).catch((e) => {
        this.unseen(r, child, performance.now());
        if (!r.done && !r.gone.has(child)) this.o.log(`page-fetch: a ${kind} of the fetch runs with no WebSocket reads (Network.enable failed: ${whyOf(e)})`);
      });
      if (p.targetInfo?.type === "iframe") await this.send(r, "Page.enable", {}, child).catch(() => {});
      await this.send(r, "Runtime.runIfWaitingForDebugger", {}, child).catch(() => {});
    })();
  }

  /** A popup of the fetch tab: the service's own session on it, and its close from an isolated world; one that the service cannot hold ends the fetch. */
  private onPopup(r: Run, tabId: unknown): void {
    if (!Number.isInteger(tabId) || r.popups.has(tabId as number) || tabId === r.tab) return;
    const id = tabId as number;
    this.o.model.hide(id);
    r.popups.add(id);
    void (async () => {
      let step = "debugger.attach";
      try {
        await this.call(r, "debugger.attach", [id]);
        step = "Fetch.enable";
        await this.sendTo(r, id, "Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
        step = "Page.getFrameTree";
        const tree = await this.sendTo(r, id, "Page.getFrameTree");
        step = "window.close";
        await this.evaluate(r, "window.close()", id, tree?.frameTree?.frame?.id ?? null);
      } catch (e) {
        if (r.done) return;
        // A popup that closed (its window.close, or Chrome) is gone: no failure. A live popup with no hold ends the fetch.
        if (await this.goneSoon(r, () => !r.popups.has(id))) { this.o.log(`page-fetch: a popup of the fetch closed before its hold ended (${step})`); return; }
        if (!r.done) { this.o.log(`page-fetch: a popup of the fetch got no guard (${step} failed: ${whyOf(e)})`); r.unguarded = true; }
      }
    })();
  }

  /** A frame's, a worker's or a popup's end, which Chrome reports a moment after a command to it failed. */
  private async goneSoon(r: Run, gone: () => boolean): Promise<boolean> {
    r.deciding++;
    try {
      for (const end = performance.now() + this.limits.goneMs; ;) {
        if (gone()) return true;
        if (performance.now() >= end) return false;
        await sleep(25);
      }
    } finally { r.deciding--; }
  }
}

/**
 * Strict mode: a socket's URL is on the fetch list when its https form is (`wss:` as `https:`; a `ws:` socket is never on
 * it, as an `http:` URL is not), by the list's own match.
 */
function socketOnList(entries: readonly string[], url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol === "wss:") return fetchListAllows(entries, `https:${url.slice(url.indexOf(":") + 1)}`);
  return u.protocol === "https:" && fetchListAllows(entries, u);
}

function socketHost(url: string): string | null {
  try { return hostOf(new URL(url)) || null; } catch { return null; }
}

function assetUrl(url: string, p: any): URL | null {
  if (p.request?.method !== "GET" || !ASSET_TYPES.has(p.resourceType)) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  return u.protocol === "https:" && u.port === "" && u.username === "" && u.password === "" ? u : null;
}

/** Chrome's answer for a method that the target does not have (-32601). */
const noMethod = (e: unknown) => /"code":-32601\b/.test(String((e as Error)?.message ?? e));
/** An error's text for a log line: no URL, at most 160 characters. */
const whyOf = (e: unknown) => String((e as Error)?.message ?? e).replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, "<a URL>").slice(0, 160);

/** The end of each sentence of the address rule's refusals. */
const NEVER_LOCAL = "PageFetch never reaches the box itself or a private network.";
