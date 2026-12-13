// The seed of a repo profile (C12, the repo profiles: the seed's hosts, the cookie rule, the seed; the per-repo profiles
// design, docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md, 11.4). At a profile's first start (its folder
// has no seed.json) the service copies from the shared profile the cookies that Chrome would send to the hosts of the
// profile's entry in `seed_hosts`, in two steps of the profile's start (part.ts): the read, before the profile's own
// Chrome starts, through the shared profile's model on the copy's Chrome (the shared profile's Chrome, which runs for the
// copy only: readShared); the write, after the profile receiver's hello and before its set_scopes, through that
// receiver's `import`. A copy that fails clears the profile's cookies (C12: what a failed clear leaves). seed.json
// keeps the result (never a cookie's name or value), so no profile gets a copy twice. The copy takes no site storage.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WAIT_MAX_MS } from "../link/carrier.ts";
import { writeJson } from "../lists/files.ts";
import type { ProfileSeed } from "./part.ts";

export const SEED_FILE = "seed.json";
/** C12: a copy (its read and its write together) has at most 30 s. */
export const SEED_COPY_MS = 30_000;
/** The clear of a failed copy, after the copy's 30 s: it ends before the profile's set_scopes. */
export const SEED_CLEAR_MS = 5_000;
/** An import still in flight at the copy's bound: the clear waits this much more for its answer, so none lands after it. */
export const SEED_IMPORT_GRACE_MS = 2_000;

export type SeedResult = ProfileSeed;
/** A cookie of `Storage.getCookies` (CDP's `Network.Cookie`), as the read gives it. */
export type CdpCookie = {
  name: string; value: string; domain: string; path: string; expires?: number; httpOnly?: boolean; secure?: boolean; session?: boolean;
  sameSite?: string; partitionKey?: unknown;
};
/** One import of the write: a C2 payload of one domain (the receiver's import first removes the cookies of its domain). */
export type SeedImport = { domain: string; payload: Record<string, unknown>; hosts: string[] };

const NONE: SeedResult = Object.freeze({ state: "none", hosts: [] }) as SeedResult;
const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
/** RFC 6265's domain-match: the host is the domain, or it ends with "." and the domain. */
const domainMatch = (host: string, d: string) => host === d || host.endsWith(`.${d}`);

/**
 * C12, the cookie rule: Chrome would send the cookie to `host` or to a host under it. A host-only cookie (a domain with
 * no leading ".") goes to its host only; a domain cookie goes to its domain and each host under it.
 */
export function cookieFor(c: { domain: string }, host: string): boolean {
  const d = bare(c.domain);
  if (!c.domain.startsWith(".")) return domainMatch(d, host);
  return domainMatch(d, host) || domainMatch(host, d);
}

/** The cookies of `cookies` that the cookie rule lets into a profile whose entry in seed_hosts is `hosts`. */
export function seedCookies<T extends { domain: string }>(cookies: readonly T[], hosts: readonly string[]): T[] {
  return cookies.filter((c) => typeof c?.domain === "string" && hosts.some((h) => cookieFor(c, h)));
}

const SAME_SITE: Readonly<Record<string, string>> = { Strict: "strict", Lax: "lax", None: "no_restriction" };

/** A cookie of the read in C2's form (the form of an operator's send), or null when it has not the shape of one. */
export function c2Cookie(c: CdpCookie): Record<string, unknown> | null {
  if (!c || typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string" || typeof c.path !== "string" || bare(c.domain) === "") return null;
  const session = c.session === true || !(typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0);
  const out: Record<string, unknown> = {
    name: c.name, value: c.value, domain: c.domain, path: c.path, hostOnly: !c.domain.startsWith("."), secure: c.secure === true, httpOnly: c.httpOnly === true,
    session, sameSite: typeof c.sameSite === "string" && Object.hasOwn(SAME_SITE, c.sameSite) ? SAME_SITE[c.sameSite] : "unspecified",
    ...(session ? {} : { expirationDate: c.expires }),
  };
  const pk = c.partitionKey as Record<string, unknown> | undefined;
  if (pk && typeof pk === "object" && typeof pk.topLevelSite === "string") {
    out.partitionKey = { topLevelSite: pk.topLevelSite, ...(typeof pk.hasCrossSiteAncestor === "boolean" ? { hasCrossSiteAncestor: pk.hasCrossSiteAncestor } : {}) };
  }
  return out;
}

/**
 * The write's imports: one for each cookie domain that no other cookie domain of the copy is under, with each cookie of
 * that domain and under it. So no import removes a cookie that another import of the copy set (C4: an import first
 * removes every cookie of its domain and its subdomains). `hosts` of each: the named hosts that its cookies serve.
 */
export function seedImports(cookies: readonly CdpCookie[], hosts: readonly string[]): SeedImport[] {
  const kept = seedCookies(cookies, hosts).map((c) => ({ c, c2: c2Cookie(c) })).filter((x): x is { c: CdpCookie; c2: Record<string, unknown> } => x.c2 !== null);
  const domains = [...new Set(kept.map((x) => bare(x.c.domain)))];
  const roots = domains.filter((d) => !domains.some((o) => o !== d && domainMatch(d, o))).sort();
  return roots.map((root) => {
    const mine = kept.filter((x) => domainMatch(bare(x.c.domain), root));
    return {
      domain: root,
      payload: { v: 1, domain: root, url: `https://${root}/`, origin: `https://${root}`, cookies: mine.map((x) => x.c2), storage: { local: {}, session: {}, idb: [], caches: [] } },
      hosts: hosts.filter((h) => mine.some((x) => cookieFor(x.c, h))),
    };
  });
}

/** The profile's seed.json: its result, or null when the folder has none (the next start is the profile's first). */
export function readSeedFile(dir: string): SeedResult | null {
  const file = join(dir, SEED_FILE);
  let raw: string;
  try { raw = readFileSync(file, "utf8"); }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : { ...NONE, hosts: [] }; }
  try {
    const v = JSON.parse(raw);
    if (v && (v.state === "none" || v.state === "done" || v.state === "failed") && Array.isArray(v.hosts) && v.hosts.every((h: unknown) => typeof h === "string")) return { state: v.state, hosts: [...v.hosts] };
  } catch {}
  // A damaged file still marks the copy as run: no profile gets a copy twice.
  return { ...NONE, hosts: [] };
}

/** Where the read gets the shared profile's cookies (the copy's Chrome: readShared). */
export type SeedSource = {
  /** The shared profile's folder is there (C12: after its removal later seeds copy nothing). */
  exists(): boolean;
  read(signal: AbortSignal, deadline: number): Promise<CdpCookie[]>;
};
/** The new profile's side of the write. */
export type SeedTarget = {
  /** C4's `import` through the profile's receiver (stage 1c's import path: the C2 check and the box's own sign-in cookies). */
  import(payload: Record<string, unknown>, waitMs: number): Promise<{ cookies_set: number }>;
  /** `Storage.clearCookies` through the profile's model. */
  clear(waitMs: number): Promise<void>;
};
export type SeedOptions = {
  /** The profile's folder (`<state>/profiles/<key>`). */
  dir: (key: string) => string;
  source: SeedSource;
  log: (line: string) => void;
  /** Each result that the write keeps, for the profile's status row. */
  result?: (key: string, r: SeedResult) => void;
  copyMs?: number;
  clearMs?: number;
  clock?: () => number;
};

/** `deadline`: the copy's one bound, from the start of its read (the clock's time). */
type Plan = { kind: "none" } | { kind: "failed"; hosts: string[]; why: string; deadline: number } | { kind: "copy"; hosts: string[]; cookies: CdpCookie[]; deadline: number };

function bounded<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error("no answer in time")), Math.max(0, ms)); t.unref?.(); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

/** The seeds of the repo profiles: one read at a time through the copy's Chrome. */
export class ProfileSeeds {
  private readonly o: SeedOptions;
  private readonly clock: () => number;
  private readonly plans = new Map<string, Plan>();
  private chain: Promise<unknown> = Promise.resolve();
  private reads = 0;

  constructor(o: SeedOptions) {
    this.o = o;
    this.clock = o.clock ?? (() => performance.now());
  }

  /** The profile's next start is its first (C12: its folder has no seed.json). */
  first(key: string): boolean { return !existsSync(join(this.o.dir(key), SEED_FILE)); }

  /** The result that the profile's seed.json keeps, or none. */
  result(key: string): SeedResult { return readSeedFile(this.o.dir(key)) ?? { ...NONE, hosts: [] }; }

  /** A copy's read runs or waits for the copy's Chrome (C12: the shared profile is not removed meanwhile). */
  copying(): boolean { return this.reads > 0; }

  /**
   * The read (ProfileKit.beforeStart): at a first start, the shared profile's cookies for the profile's hosts. A stop
   * (the signal) leaves no plan, so the next start is still the first.
   */
  async read(key: string, hosts: readonly string[], signal: AbortSignal): Promise<void> {
    this.plans.delete(key);
    if (!this.first(key)) return;
    if (hosts.length === 0 || !this.o.source.exists()) { this.plans.set(key, { kind: "none" }); return; }
    this.reads++;
    const run = async (): Promise<Plan | null> => {
      if (signal.aborted) return null;
      const deadline = this.clock() + (this.o.copyMs ?? SEED_COPY_MS);
      const late = new AbortController();
      const stop = () => late.abort();
      signal.addEventListener("abort", stop);
      try {
        // The shared profile went (its removal) while this read waited for its turn.
        if (!this.o.source.exists()) return { kind: "none" };
        const cookies = await this.o.source.read(late.signal, deadline);
        if (signal.aborted) return null;
        return { kind: "copy", hosts: [...hosts], cookies: seedCookies(cookies, hosts), deadline };
      } catch (e) {
        if (signal.aborted) return null;
        return { kind: "failed", hosts: [...hosts], why: String((e as Error)?.message ?? e).slice(0, 200), deadline };
      } finally { signal.removeEventListener("abort", stop); }
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    try {
      const plan = await p;
      if (plan) this.plans.set(key, plan);
      if (plan?.kind === "failed") this.o.log(`profile ${key}: the copy of its first cookies could not read the shared profile (${plan.why})`);
    } finally { this.reads--; }
  }

  /**
   * The write (ProfileKit.beforeScopes): the read's cookies through the profile's receiver within the copy's one bound,
   * or, at the bound or a failure, the clear of the profile's cookies after the import in flight has ended; then seed.json
   * and the row. The step's signal aborts with the reason "late" past the part's bound (a failed copy, cleared), or at a
   * stop (no seed.json: the next start is the first again).
   */
  async write(key: string, target: SeedTarget, signal: AbortSignal): Promise<void> {
    const plan = this.plans.get(key);
    this.plans.delete(key);
    if (!plan || !this.first(key)) return;
    let kept = false;
    const keep = (r: SeedResult) => {
      if (kept) return;
      kept = true;
      try { writeJson(join(this.o.dir(key), SEED_FILE), { v: 1, state: r.state, hosts: r.hosts }); }
      catch (e) { this.o.log(`profile ${key}: seed.json cannot be written (${(e as NodeJS.ErrnoException).code ?? (e as Error).name})`); }
      try { this.o.result?.(key, { state: r.state, hosts: [...r.hosts] }); } catch {}
      this.o.log(`profile ${key}: the copy of its first cookies: ${r.state}${r.hosts.length ? ` (${r.hosts.join(", ")})` : ""}`);
    };
    const late = () => { if (signal.reason === "late") keep({ state: "failed", hosts: plan.kind === "none" ? [] : plan.hosts }); };
    signal.addEventListener("abort", late);
    try {
      if (plan.kind === "none") { keep({ state: "none", hosts: [] }); return; }
      const isLate = () => signal.aborted && signal.reason === "late";
      const fail = async (why: string): Promise<void> => {
        if (signal.aborted && signal.reason !== "late") return;
        let clearFailed: string | null = null;
        try { await target.clear(this.o.clearMs ?? SEED_CLEAR_MS); }
        catch (e) { clearFailed = String((e as Error)?.message ?? e).slice(0, 200); }
        this.o.log(clearFailed === null
          ? `profile ${key}: the copy of its first cookies failed (${why}); its cookies are cleared, so it starts empty`
          : `profile ${key}: the copy of its first cookies failed (${why}), and the clear of its cookies failed (${clearFailed})`);
        keep({ state: "failed", hosts: plan.hosts });
      };
      if (plan.kind === "failed") { await fail("the read failed"); return; }
      const wrote = new Set<string>();
      const over = `the copy ran past its ${Math.round((this.o.copyMs ?? SEED_COPY_MS) / 1000)} s`;
      for (const imp of seedImports(plan.cookies, plan.hosts)) {
        if (isLate()) { await fail(over); return; }
        if (signal.aborted) return;
        const left = plan.deadline - this.clock();
        if (left <= 0) { await fail(over); return; }
        let set = 0;
        try { set = (await bounded(target.import(imp.payload, left), left + SEED_IMPORT_GRACE_MS)).cookies_set; }
        catch (e) { await fail(`an import of ${imp.domain} failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`); return; }
        if (Number.isSafeInteger(set) && set > 0) for (const h of imp.hosts) wrote.add(h);
      }
      if (isLate()) { await fail(over); return; }
      if (signal.aborted) return;
      keep({ state: "done", hosts: plan.hosts.filter((h) => wrote.has(h)) });
    } finally { signal.removeEventListener("abort", late); }
  }

  /**
   * C12's seedProfile in one call, for a profile whose Chrome is not part of the copy (tests and tools): the read, then
   * the write, with the result.
   */
  async seed(key: string, hosts: readonly string[], target: SeedTarget, signal: AbortSignal = new AbortController().signal): Promise<SeedResult> {
    await this.read(key, hosts, signal);
    await this.write(key, target, signal);
    return this.result(key);
  }
}

/** A Chrome's bridge ops that the service's own tab session needs (model.ts, actPort; C4's fetch_end on its link). */
export type OwnTabChrome = {
  /** One bridge op of the Chrome's model (model.ts, actPort().call). */
  call<T = any>(op: string, args: unknown[], o: { wait: number }): Promise<T>;
  /** No client sees the tab (model.ts, actPort().hide). */
  hide?(tab: number): void;
  /** C4's fetch_end on the Chrome's link: it closes the fetch window. */
  fetchEnd(waitMs: number): Promise<unknown>;
  /**
   * The fetch window asks to open minimized (C10, the fetch window's step 4: on a Mac only, best effort). Only the seed's
   * read and clear on a Mac set it; the travel bundle never does.
   */
  minimized?: boolean;
};

/**
 * One CDP command on a tab session of the service's own (a fetch window of C10, at about:blank, which no client sees),
 * then fetch_end. The tab is no site's: `Storage.getCookies` and `Storage.clearCookies` with no browser context act on
 * the Chrome's default context.
 */
export async function ownTabCommand<T = any>(c: OwnTabChrome, method: string, params: Record<string, unknown>, waitMs: () => number): Promise<T> {
  // C10: the receiver answers `bad wait` to a wait that is not an integer from 1 to WAIT_MAX_MS.
  const wait = (op: string) => {
    const ms = waitMs();
    if (!(ms > 0)) throw new Error(`no time is left for ${op}`);
    return { wait: Math.min(WAIT_MAX_MS, Math.ceil(ms)) };
  };
  let opened = false;
  try {
    let w: any;
    const data = { url: "about:blank", focused: false, incognito: true, ...(c.minimized === true ? { state: "minimized" } : {}) };
    try { w = await c.call<any>("windows.create", [data, "seed", "fetch"], wait("windows.create")); }
    catch (e) {
      // The receiver still runs a create whose wait ran out, and can open the window later; it runs fetch_end after it.
      if ((e as Error)?.message === "timeout") opened = true;
      throw e;
    }
    opened = true;
    const tab = w?.tabs?.[0]?.id;
    if (!Number.isInteger(tab)) throw new Error("the fetch window has no tab");
    c.hide?.(tab);
    await c.call("debugger.attach", [tab], wait("debugger.attach"));
    return await c.call<T>("debugger.sendCommand", [{ tabId: tab }, method, params], wait("debugger.sendCommand"));
  } finally {
    if (opened) await c.fetchEnd(Math.max(1000, Math.min(5000, waitMs()))).catch(() => {});
  }
}

/** What readShared needs of the copy's Chrome. */
export type SharedChrome = OwnTabChrome & {
  /** The shared profile's Chrome runs now for another reason (then the copy uses it and stops nothing). */
  running(): boolean;
  /** Its start for the copy only (no event, no use, no write into its Preferences): null, or why it did not start. */
  start(): Promise<string | null>;
  /** Its stop after the copy (no event). */
  stop(): Promise<void>;
  /** The main link's receiver is up, with the fetch window's feature (C10, the fetch window). */
  ready(): boolean;
  sleep(ms: number): Promise<void>;
  clock(): number;
};

/**
 * The copy's read (C12, the seed): `Storage.getCookies` on a tab session of the service's own in the shared profile's
 * Chrome (the receiver has no export op, C4). The Chrome starts for the copy only and stops after it, unless it ran
 * already. Throws when the cookies cannot be read by `deadline` (the clock's time).
 */
export async function readShared(c: SharedChrome, signal: AbortSignal, deadline: number): Promise<CdpCookie[]> {
  const left = () => Math.max(0, deadline - c.clock());
  const ran = c.running();
  if (!ran) {
    const why = await c.start();
    if (why !== null) throw new Error(`the shared profile's Chrome did not start: ${why}`);
  }
  try {
    while (!c.ready()) {
      if (signal.aborted) throw new Error("stopped");
      if (left() === 0) throw new Error("the shared profile's extension did not connect in time");
      await c.sleep(50);
    }
    if (signal.aborted) throw new Error("stopped");
    const r = await ownTabCommand<any>(c, "Storage.getCookies", {}, left);
    if (!Array.isArray(r?.cookies)) throw new Error("Storage.getCookies gave no cookies");
    return r.cookies as CdpCookie[];
  } finally {
    if (!ran) await c.stop().catch(() => {});
  }
}
