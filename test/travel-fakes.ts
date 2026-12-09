// Fakes of the travel's tests (the Mac profiles design, 6.3): a cookie jar behind a tab session of the service's own
// (Storage.getCookies, setCookies, clearCookies, with Chrome's rules for `url` and `domain`) and a receiver (C4's
// export_storage and C6's import). No browser runs; every host, cookie and value is made up.

import { checkPayload } from "../src/service/signin/payload.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import type { ReceiverPort } from "../src/service/receiver.ts";
import type { TravelChrome, TravelSend } from "../src/service/travel/bundle.ts";
import type { Outcome, TravelKind } from "../src/service/travel/carrier.ts";
import type { Dir, Receiver, Sender } from "../src/service/travel/flow.ts";

const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
const under = (host: string, d: string) => host === d || host.endsWith(`.${d}`);
const SAME_SITE_OUT: Record<string, string> = { strict: "Strict", lax: "Lax", no_restriction: "None" };

/** The cookie jar of one Chrome, in the form of `Storage.getCookies`. */
export class FakeJar {
  cookies: CdpCookie[] = [];
  /** Each CDP command that reached the jar, in order. */
  commands: string[] = [];

  command(method: string, params: Record<string, any>): any {
    this.commands.push(method);
    if (method === "Storage.getCookies") return { cookies: this.cookies.map((c) => structuredClone(c)) };
    if (method === "Storage.clearCookies") { this.cookies = []; return {}; }
    if (method === "Storage.setCookies") {
      for (const p of params.cookies as Record<string, any>[]) this.put(this.fromParam(p));
      return {};
    }
    throw new Error(`the fake jar has no ${method}`);
  }

  /** Chrome's rule: a `domain` makes a domain cookie (a leading dot), a `url` a host-only cookie of its host. */
  private fromParam(p: Record<string, any>): CdpCookie {
    if (typeof p.url === "string" && typeof p.domain === "string") throw new Error("url and domain together");
    const u = typeof p.url === "string" ? new URL(p.url) : null;
    const domain = u ? u.hostname : (p.domain.startsWith(".") ? p.domain : `.${p.domain}`);
    const session = !(typeof p.expires === "number" && p.expires > 0);
    return {
      name: p.name, value: p.value, domain, path: u ? (p.path ?? u.pathname) : p.path, expires: session ? -1 : p.expires, session,
      httpOnly: p.httpOnly === true, secure: p.secure ?? (u ? u.protocol === "https:" : false), sameSite: p.sameSite,
      ...(p.partitionKey ? { partitionKey: structuredClone(p.partitionKey) } : {}),
    } as CdpCookie;
  }

  private put(c: CdpCookie): void {
    this.cookies = this.cookies.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path && JSON.stringify(x.partitionKey) === JSON.stringify(c.partitionKey)));
    this.cookies.push(c);
  }

  /** C6's import: the cookies of the domain and under it go first, then the payload's cookies are set. */
  importCookies(domain: string, cookies: Record<string, any>[]): number {
    this.cookies = this.cookies.filter((c) => !under(bare(c.domain), domain));
    for (const c of cookies) {
      this.put({
        name: c.name, value: c.value, domain: c.hostOnly ? bare(c.domain) : c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly,
        session: c.session, expires: c.session ? -1 : c.expirationDate, sameSite: SAME_SITE_OUT[c.sameSite], ...(c.partitionKey ? { partitionKey: structuredClone(c.partitionKey) } : {}),
      } as CdpCookie);
    }
    return cookies.length;
  }
}

export type FakeStorage = Record<string, unknown>;
export const emptyStorage = (): FakeStorage => ({ local: {}, session: {}, idb: [], caches: [] });

/** The receiver of one Chrome: C4's export_storage and C4's import (C6) on the same jar. */
export class FakeReceiver {
  readonly features = new Set<string>(["export_storage"]);
  /** The storage of each origin: what export_storage answers and what an import stores. */
  storages = new Map<string, FakeStorage | { tooLarge: { stage: string; bytes: number; largest: null } }>();
  /** The `skipped` list of an origin's export answer. */
  skipped = new Map<string, string[]>();
  requests: { op: string; body: Record<string, any>; ms: number }[] = [];
  readonly jar: FakeJar;
  constructor(jar: FakeJar) { this.jar = jar; }

  async request(op: string, body: Record<string, unknown>, ms: number): Promise<any> {
    this.requests.push({ op, body: body as Record<string, any>, ms });
    if (op === "export_storage") {
      const origin = body.origin as string;
      const s = this.storages.get(origin);
      if (s === undefined) return { origin, storage: emptyStorage(), skipped: [] };
      if ("tooLarge" in s) return { origin, tooLarge: s.tooLarge };
      return { origin, storage: structuredClone(s), skipped: this.skipped.get(origin) ?? [] };
    }
    if (op === "import") {
      const st = (body.state as Record<string, any>);
      const set = this.jar.importCookies(st.domain, st.cookies);
      this.storages.set(st.origin, structuredClone(st.storage));
      return { cookies_set: set, local: Object.keys(st.storage.local).length, session: Object.keys(st.storage.session).length, idb_databases: st.storage.idb.length, cache_entries: 0, errors: [] };
    }
    throw new Error(`the fake receiver has no ${op}`);
  }
}

/** A travel's Chrome: the tab session of the service's own over the jar, and the receiver's port. */
export function fakeTravelChrome(jar: FakeJar, receiver: FakeReceiver): TravelChrome & { windows: number; fetchEnds: number } {
  const chrome = {
    windows: 0, fetchEnds: 0,
    async call(op: string, args: unknown[]): Promise<any> {
      if (op === "windows.create") { chrome.windows++; return { tabs: [{ id: 7 }] }; }
      if (op === "debugger.attach") return {};
      if (op === "debugger.sendCommand") return jar.command(args[1] as string, args[2] as Record<string, any>);
      throw new Error(`the fake chrome has no ${op}`);
    },
    async fetchEnd() { chrome.fetchEnds++; return {}; },
    port: { isUp: () => true, features: () => receiver.features as ReadonlySet<string>, request: (op: string, body: Record<string, unknown>, ms: number) => receiver.request(op, body, ms) },
  };
  return chrome as any;
}

/** Stage 1c's two seams on the fake receiver: the real payload check (C2) and an import through the port. */
export function fakeSend(boxCookieNames: string[] = []): TravelSend {
  return {
    check(payload) {
      try { return checkPayload(payload, ["box.invalid"], boxCookieNames); }
      catch (e) { return { error: (e as Error).message }; }
    },
    async importTo(port: ReceiverPort, checked, _waitMs, imported) {
      const counts = await port.request("import", { state: checked.state }, 120_000);
      imported?.(checked.state.domain, Number(counts.cookies_set));
      return { counts, errors: Array.isArray(counts.errors) ? counts.errors.length : 0 };
    },
  };
}

export type LinkSide = "a" | "b";
export type LinkHandler = (kind: TravelKind, body: Record<string, unknown>) => Outcome | Promise<Outcome>;

/**
 * The carrier between two services on one box: a side's `travel_send` goes to the other side's `travel_take` handler,
 * and the handler's outcome is the `travel_sent` that comes back. `sent` keeps every message, `down` drops the next ones.
 */
export class FakeLink {
  readonly sent: { from: LinkSide; kind: TravelKind; body: Record<string, unknown> }[] = [];
  /** The next sends from a side that get `unreachable` (the message does not arrive). */
  readonly down: Record<LinkSide, number> = { a: 0, b: 0 };
  private readonly handlers: Record<LinkSide, LinkHandler | null> = { a: null, b: null };

  on(side: LinkSide, handler: LinkHandler): void { this.handlers[side] = handler; }

  sender(from: LinkSide): (kind: TravelKind, body: Record<string, unknown>) => Promise<Outcome> {
    const to: LinkSide = from === "a" ? "b" : "a";
    return async (kind, body) => {
      this.sent.push({ from, kind, body: structuredClone(body) });
      if (this.down[from] > 0) { this.down[from]--; return { outcome: "unreachable" }; }
      const h = this.handlers[to];
      return h ? h(kind, structuredClone(body)) : { outcome: "unreachable" };
    };
  }
}

/** What the serving box's and the origin's routing give a flow object (the carrier's `travel_take`). */
export function senderHandler(s: Sender, travel: string, dir: Dir): LinkHandler {
  return (kind, body) => {
    if (kind === "key") { void s.note(body.note as string); return { outcome: "ok", data: {}, peer_key: null }; }
    if (kind === "part") {
      const r = s.part(body.seal as number, body.index as number);
      if ("code" in r) return { outcome: "refused", code: r.code, data: "seal" in r ? { seal: r.seal } : {} };
      return { outcome: "ok", data: { travel, dir, seal: body.seal, index: body.index, count: r.count, part: r.part }, peer_key: null };
    }
    if (kind === "imported") { s.imported(body.seal as number); return { outcome: "ok", data: {}, peer_key: null }; }
    return { outcome: "refused", code: "travel_unknown", data: {} };
  };
}

export function receiverHandler(r: Receiver): LinkHandler {
  return (kind, body) => {
    if (kind === "ready") { r.ready(body.seal as number, body.count as number); return { outcome: "ok", data: {}, peer_key: null }; }
    return { outcome: "refused", code: "travel_unknown", data: {} };
  };
}

/** The carrier's `until` without its waits: it asks again at once after `unreachable` or `busy`, `tries` times at most. */
export const retry = (tries = 5) => async (f: () => Promise<Outcome>): Promise<Outcome> => {
  let o = await f();
  for (let i = 1; i < tries && (o.outcome === "unreachable" || o.outcome === "busy"); i++) o = await f();
  return o;
};
