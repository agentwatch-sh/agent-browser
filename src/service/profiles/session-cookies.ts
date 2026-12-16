// The session cookies of a repo profile across the service's stops of its Chrome (C12, the session cookies across a
// stop): the read of the running Chrome's session cookies before a stop, and their set at the next start. With a
// receiver whose hello lists `session_cookies` (C4) they go through its ops of channel main, with no window; with an
// older receiver through the profile's model on a tab session of the service's own (seed.ts, ownTabCommand). The kept
// form is CDP's cookie (the part keeps them in memory only, part.ts); the ops' C2 form converts at this edge. With
// `cookies_keep` too, a program's profile sets the cookies of its hosts with `expires`, so Chrome keeps them on disk,
// and `cookies_remove` takes the cookies of a host that left the program (C12). No cookie's name or value reaches a log
// line here.

import { AGENT_SESSION_COOKIES } from "../package/pins.ts";
import { cookieParams } from "../travel/bundle.ts";
import { c2Cookie, ownTabCommand, type CdpCookie, type OwnTabChrome } from "./seed.ts";
import type { CookieKeep, ProfileKit, SessionSetCounts } from "./part.ts";

/** The receiver's hello feature of the ops `session_cookies_read` and `session_cookies_set` (C4). */
export const SESSION_COOKIES_FEATURE = "session_cookies";
/** The receiver's hello feature of `expires` on `session_cookies_set` and of `cookies_remove` (C4, receiver 0.3.30). */
export const COOKIES_KEEP_FEATURE = "cookies_keep";

/** The profile's link as the ops need it: its hello's features and one request of channel main. */
export type SessionCookiePort = {
  features(): ReadonlySet<string>;
  request(op: string, body: Record<string, unknown>, waitMs: number): Promise<any>;
};

const SAME_SITE_CDP: Readonly<Record<string, string>> = { strict: "Strict", lax: "Lax", no_restriction: "None" };

/** The inverse of seed.ts c2Cookie for a session cookie; a persistent item gives null, so it is never kept. */
export function cdpSessionCookie(c: unknown): CdpCookie | null {
  if (!c || typeof c !== "object") return null;
  const x = c as Record<string, unknown>;
  if (x.session !== true || typeof x.name !== "string" || typeof x.value !== "string" || typeof x.domain !== "string" || typeof x.path !== "string" || typeof x.hostOnly !== "boolean") return null;
  const bare = x.domain.replace(/^\./, "");
  if (bare === "") return null;
  const out: CdpCookie = {
    name: x.name, value: x.value, domain: x.hostOnly ? bare : `.${bare}`, path: x.path, expires: -1, session: true, secure: x.secure === true, httpOnly: x.httpOnly === true,
  };
  if (typeof x.sameSite === "string" && Object.hasOwn(SAME_SITE_CDP, x.sameSite)) out.sameSite = SAME_SITE_CDP[x.sameSite];
  const pk = x.partitionKey as Record<string, unknown> | undefined;
  if (pk && typeof pk === "object" && typeof pk.topLevelSite === "string") {
    out.partitionKey = { topLevelSite: pk.topLevelSite, ...(typeof pk.hasCrossSiteAncestor === "boolean" ? { hasCrossSiteAncestor: pk.hasCrossSiteAncestor } : {}) };
  }
  return out;
}

/** cdpSessionCookie, and a persistent item of a read with `ends` (C4) with its end. */
export function cdpReadCookie(c: unknown): CdpCookie | null {
  if (!c || typeof c !== "object") return null;
  const x = c as Record<string, unknown>;
  if (x.session === true) return cdpSessionCookie(c);
  if (x.session !== false || typeof x.expirationDate !== "number" || !Number.isFinite(x.expirationDate) || x.expirationDate <= 0) return null;
  const out = cdpSessionCookie({ ...x, session: true });
  return out === null ? null : { ...out, expires: x.expirationDate, session: false };
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
/** A fixed reason for a log line: never an error's own text, which can quote a cookie. */
const reasonOf = (e: unknown) => { const n = (e as Error)?.name; return `an error (${typeof n === "string" && /^[A-Za-z]{1,40}$/.test(n) ? n : "Error"})`; };
/** c2Cookie carries this partitionKey (none, or an object with a string topLevelSite). */
const carried = (pk: unknown) => pk === undefined || pk === null || (typeof pk === "object" && typeof (pk as Record<string, unknown>).topLevelSite === "string");

/**
 * The kit's `sessionCookies` of a profile whose own-tab session `tab` gives (null: the profile has no model or no link)
 * and whose link `port` gives (null: no link). `ops`: the pinned receiver has the ops (AGENT_SESSION_COOKIES); each call
 * then uses them while the current hello lists SESSION_COOKIES_FEATURE.
 */
export function sessionCookieCalls(tab: () => OwnTabChrome | null, port: () => SessionCookiePort | null = () => null,
  ops: boolean = AGENT_SESSION_COOKIES, log: (line: string) => void = () => {}): NonNullable<ProfileKit["sessionCookies"]> {
  const own = (): OwnTabChrome => {
    const c = tab();
    if (!c) throw new Error("the profile has no model");
    return c;
  };
  const withOps = (): SessionCookiePort | null => {
    if (!ops) return null;
    const p = port();
    return p !== null && p.features().has(SESSION_COOKIES_FEATURE) ? p : null;
  };
  const withKeep = (): SessionCookiePort | null => { const p = withOps(); return p !== null && p.features().has(COOKIES_KEEP_FEATURE) ? p : null; };
  const left = (ms: number) => { const end = performance.now() + ms; return () => Math.max(0, end - performance.now()); };
  const waitOf = (t: () => number) => { const ms = t(); if (!(ms > 0)) throw new Error("no time is left"); return ms; };
  return {
    read: async (ms, ends) => {
      const t = left(ms), p = withOps();
      if (p) {
        const withEnds = ends !== undefined && ends.length > 0 && p.features().has(COOKIES_KEEP_FEATURE);
        const r = await p.request("session_cookies_read", withEnds ? { ends: [...ends] } : {}, waitOf(t));
        if (!Array.isArray(r?.cookies)) throw new Error("session_cookies_read gave no cookies");
        return (r.cookies as unknown[]).map(withEnds ? cdpReadCookie : cdpSessionCookie).filter((c): c is CdpCookie => c !== null);
      }
      const r = await ownTabCommand<any>(own(), "Storage.getCookies", {}, t);
      if (!Array.isArray(r?.cookies)) throw new Error("Storage.getCookies gave no cookies");
      return r.cookies as CdpCookie[];
    },
    set: async (cookies, ms, keep?: CookieKeep): Promise<SessionSetCounts | void> => {
      const t = left(ms), p = withOps();
      if (p) {
        // c2Cookie gives a cookie whose `session` is true no expirationDate: the op refuses a list with one. One item
        // that is not C2's form makes the op refuse the whole list, so a path gets "/" as cookieParams gives it.
        // c2Cookie drops a partitionKey that it cannot carry, and such a cookie sent unpartitioned would reach every
        // top-level site: it stays out.
        const list = cookies.filter((c) => c?.session === true && carried(c.partitionKey))
          .map((c) => c2Cookie({ ...c, path: typeof c.path === "string" && c.path.startsWith("/") ? c.path : "/" }))
          .filter((c): c is Record<string, unknown> => c !== null);
        const dropped = cookies.length - list.length;
        if (list.length === 0) return { set: 0, failed: dropped };
        // `expires` holds for a whole request (C4), so the cookies that the profile keeps on disk go in a request of their own.
        const kept = keep && p.features().has(COOKIES_KEEP_FEATURE) ? list.filter((c) => keep.covers(c as { name: string; domain: string })) : [];
        const rest = list.filter((c) => !kept.includes(c));
        const parts = ([[kept, { expires: keep?.expires }], [rest, {}]] as const).filter(([part]) => part.length > 0);
        let set = 0, failed = dropped, first: unknown = null, errors = 0;
        // Each request runs, also after the other failed; only when each failed does the set fail.
        for (const [part, extra] of parts) {
          try {
            const r = await p.request("session_cookies_set", { cookies: part, ...extra }, waitOf(t));
            if (!count(r?.set) || !count(r?.failed)) throw new Error("session_cookies_set gave no counts");
            set += r.set; failed += r.failed;
          } catch (e) {
            errors++; first ??= e; failed += part.length;
            if (parts.length > 1) log(`a session_cookies_set of ${part.length} cookies${"expires" in extra ? " with an end" : ""} failed (${reasonOf(e)}); its cookies count as not set`);
          }
        }
        if (errors > 0 && errors === parts.length) throw first;
        return { set, failed };
      }
      await ownTabCommand(own(), "Storage.setCookies", { cookies: cookieParams(cookies) }, t);
    },
    keeps: () => withKeep() !== null,
    remove: async (hosts, keep, ms) => {
      const p = withKeep();
      if (!p) throw new Error("the receiver has no cookies_remove");
      const r = await p.request("cookies_remove", { hosts: [...hosts], keep: [...keep] }, ms);
      if (!count(r?.removed) || !count(r?.failed)) throw new Error("cookies_remove gave no counts");
      return { removed: r.removed, failed: r.failed };
    },
  };
}
