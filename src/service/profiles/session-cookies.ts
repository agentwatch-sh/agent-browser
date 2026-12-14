// The session cookies of a repo profile across the service's stops of its Chrome (C12, the session cookies across a
// stop): the read of the running Chrome's cookies before a stop, and their set at the next start, through the profile's
// model on a tab session of the service's own (seed.ts, ownTabCommand). The part (part.ts) keeps them in memory only and
// bounds each call; no cookie's name or value reaches a log line here.

import { cookieParams } from "../travel/bundle.ts";
import { ownTabCommand, type CdpCookie, type OwnTabChrome } from "./seed.ts";
import type { ProfileKit } from "./part.ts";

/** The kit's `sessionCookies` of a profile whose own-tab session `tab` gives (null: the profile has no model or no link). */
export function sessionCookieCalls(tab: () => OwnTabChrome | null): NonNullable<ProfileKit["sessionCookies"]> {
  const own = (): OwnTabChrome => {
    const c = tab();
    if (!c) throw new Error("the profile has no model");
    return c;
  };
  const left = (ms: number) => { const end = performance.now() + ms; return () => Math.max(0, end - performance.now()); };
  return {
    read: async (ms) => {
      const r = await ownTabCommand<any>(own(), "Storage.getCookies", {}, left(ms));
      if (!Array.isArray(r?.cookies)) throw new Error("Storage.getCookies gave no cookies");
      return r.cookies as CdpCookie[];
    },
    set: async (cookies, ms) => {
      await ownTabCommand(own(), "Storage.setCookies", { cookies: cookieParams(cookies) }, left(ms));
    },
  };
}
