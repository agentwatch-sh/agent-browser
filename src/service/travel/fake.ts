// The fake service's travel (C12, "The fake service"; the Mac profiles design, part 3): the real part, the real origin
// and serving roles, the real flow, seal and bundle, on a test clock, with no Chrome and no network. Each repo profile
// holds one fixed bundle (a cookie of a test host and the storage of one origin), so the daemon's routes carry real-shaped,
// really sealed parts. Its state folder is a temp folder of its own.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPayload } from "../signin/payload.ts";
import type { Answer, Req } from "../control.ts";
import type { Profiles } from "../profiles/registry.ts";
import type { CdpCookie } from "../profiles/seed.ts";
import type { ReceiverPort } from "../receiver.ts";
import type { ServicePart } from "../part.ts";
import type { HeldAnswer } from "../starts-held.ts";
import type { TravelChrome, TravelSend } from "./bundle.ts";
import { TravelCarrier } from "./carrier.ts";
import { errorName } from "./common.ts";
import { TravelKey } from "./key.ts";
import { OriginTravels, TICK_MS } from "./origin.ts";
import { TravelPart } from "./part.ts";
import { travelItemsPart } from "./routing.ts";
import { ServingTravels, type Asked, type TravelChromes } from "./serving.ts";
import { SERVING_TEXT } from "./texts.ts";

/** The test clock's first wall time: the vectors' time of the travel's events. */
export const FAKE_TRAVEL_T0 = Date.parse("2026-12-08T10:00:00Z");
/** The vectors' stand-in secret of the travel key (test/vectors/control.json, travel.keyFile): `travel_key_new` gives its pair. */
export const FAKE_TRAVEL_SECRET = "YSBzdGFuZC1pbiB0cmF2ZWwga2V5LCB0ZXN0IG9ubHk=";
/** The run part of the send ids (the vectors': `s-0a1b2c3d-<n>`). */
const RUN_PART = "0a1b2c3d";
/** The first travel's key is the vectors' `t-0123456789abcdef`; each later one is that number plus one. */
const FIRST_TRAVEL = 0x0123456789abcdefn;
const CLOCK_BASE = 1_000_000;

/** The fixed bundle: no real cookie, storage or sign-in value. */
export const FAKE_BUNDLE = {
  origin: "https://travel.example",
  cookies: [{ name: "fake_sid", value: "FAKE-COOKIE-VALUE", domain: "travel.example", path: "/", expires: 1900000000, httpOnly: true, secure: true, session: false, sameSite: "Lax" }] as CdpCookie[],
  storage: { local: { fake_theme: "FAKE-STORAGE-VALUE" }, session: {}, idb: [], caches: [] } as Record<string, unknown>,
};

const settle = async (rounds = 8): Promise<void> => { for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r)); };

/** Virtual time: `sleep` settles only when `advance` reaches it. */
class TestClock {
  mono = CLOCK_BASE;
  private sleepers: { at: number; run: () => void }[] = [];
  readonly now = (): number => this.mono;
  readonly wall = (): number => FAKE_TRAVEL_T0 + (this.mono - CLOCK_BASE);
  readonly sleep = (ms: number): Promise<void> => new Promise((run) => { this.sleepers.push({ at: this.mono + Math.max(0, ms), run }); });
  earliest(): number { return this.sleepers.reduce((m, s) => Math.min(m, s.at), Infinity); }
  fire(): void {
    const due = this.sleepers.filter((s) => s.at <= this.mono);
    this.sleepers = this.sleepers.filter((s) => s.at > this.mono);
    for (const s of due) s.run();
  }
}

const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
const under = (host: string, d: string) => host === d || host.endsWith(`.${d}`);
const SAME_SITE_OUT: Record<string, string> = { strict: "Strict", lax: "Lax", no_restriction: "None" };

/** The cookie jar and the receiver of one Chrome (Storage.getCookies, setCookies, clearCookies; export_storage and C6's import). */
export class FakeJar {
  cookies: CdpCookie[] = [];
  storages = new Map<string, Record<string, unknown>>();

  command(method: string, params: Record<string, any>): any {
    if (method === "Storage.getCookies") return { cookies: structuredClone(this.cookies) };
    if (method === "Storage.clearCookies") { this.cookies = []; return {}; }
    if (method === "Storage.setCookies") {
      for (const p of params.cookies as Record<string, any>[]) this.put(fromParam(p));
      return {};
    }
    throw new Error(`the fake has no ${method}`);
  }

  private put(c: CdpCookie): void {
    this.cookies = this.cookies.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path && JSON.stringify(x.partitionKey) === JSON.stringify(c.partitionKey)));
    this.cookies.push(c);
  }

  request(op: string, body: Record<string, any>): any {
    if (op === "export_storage") {
      const s = this.storages.get(body.origin as string);
      return { origin: body.origin, storage: s === undefined ? { local: {}, session: {}, idb: [], caches: [] } : structuredClone(s), skipped: [] };
    }
    if (op === "import") {
      const st = body.state as Record<string, any>;
      this.cookies = this.cookies.filter((c) => !under(bare(c.domain), st.domain));
      for (const c of st.cookies as Record<string, any>[]) {
        this.put({
          name: c.name, value: c.value, domain: c.hostOnly ? bare(c.domain) : c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly,
          session: c.session, expires: c.session ? -1 : c.expirationDate, sameSite: SAME_SITE_OUT[c.sameSite], ...(c.partitionKey ? { partitionKey: structuredClone(c.partitionKey) } : {}),
        } as CdpCookie);
      }
      this.storages.set(st.origin, structuredClone(st.storage));
      return { cookies_set: st.cookies.length, local: Object.keys(st.storage.local).length, session: Object.keys(st.storage.session).length, idb_databases: st.storage.idb.length, cache_entries: 0, errors: [] };
    }
    throw new Error(`the fake receiver has no ${op}`);
  }
}

/** Chrome's rule: a `domain` makes a domain cookie (a leading dot), a `url` a host-only cookie of its host. */
function fromParam(p: Record<string, any>): CdpCookie {
  const u = typeof p.url === "string" ? new URL(p.url) : null;
  const domain = u ? u.hostname : (p.domain.startsWith(".") ? p.domain : `.${p.domain}`);
  const session = !(typeof p.expires === "number" && p.expires > 0);
  return {
    name: p.name, value: p.value, domain, path: u ? (p.path ?? u.pathname) : p.path, expires: session ? -1 : p.expires, session,
    httpOnly: p.httpOnly === true, secure: p.secure ?? (u ? u.protocol === "https:" : false), sameSite: p.sameSite,
    ...(p.partitionKey ? { partitionKey: structuredClone(p.partitionKey) } : {}),
  } as CdpCookie;
}

function chromeOf(jar: FakeJar): TravelChrome {
  return {
    async call(op: string, args: unknown[]): Promise<any> {
      if (op === "windows.create") return { tabs: [{ id: 7 }] };
      if (op === "debugger.attach") return {};
      if (op === "debugger.sendCommand") return jar.command(args[1] as string, args[2] as Record<string, any>);
      throw new Error(`the fake chrome has no ${op}`);
    },
    async fetchEnd() { return {}; },
    port: { isUp: () => true, features: () => new Set(["export_storage"]), request: async (op: string, body: Record<string, unknown>) => jar.request(op, body) },
  } as unknown as TravelChrome;
}

/** The fixed bundle in a profile's jar. */
function bundledJar(): FakeJar {
  const jar = new FakeJar();
  jar.cookies = structuredClone(FAKE_BUNDLE.cookies);
  jar.storages.set(FAKE_BUNDLE.origin, structuredClone(FAKE_BUNDLE.storage));
  return jar;
}

export type FakeTravelOptions = {
  /** The profile key of a session's scope, or null (no session, `no-repo`). */
  profileOf: (scope: string) => string | null;
  /** The last config's `control`. */
  control: () => boolean;
  /** The serving box's switch: repo profiles on. */
  repoMode: () => boolean;
  /** The last config's idle_stop_minutes. */
  idleMinutes: () => number;
  /** The last set_sessions' `box`: the hosts and the cookie names that a send refuses. */
  boxOf: () => { hosts: string[]; cookie_names: string[] };
  /** A scope is a live remote item. */
  listed: (scope: string) => boolean;
  /** The remote items name this travel. */
  named: (travel: string) => boolean;
  /** The 503 of the last config's starts_held at the test clock's time, or null (no hold). */
  held: (wallMs: number) => HeldAnswer | null;
  /** The last config's max_profiles (a cap), or null. */
  cap: () => number | null;
  /** The profiles of the fake service that run (its ready rows); each running travel's Chrome counts besides. */
  profilesRunning: () => number;
  log: (line: string) => void;
};

export class FakeTravel {
  readonly part: TravelPart;
  readonly origin: OriginTravels;
  readonly serving: ServingTravels;
  /** The part that hands each set_sessions' remote items to the serving role (routing.ts). */
  readonly items: ServicePart;
  private readonly root: string;
  private readonly clock = new TestClock();
  private readonly o: FakeTravelOptions;
  private readonly profileJars = new Map<string, FakeJar>();
  private readonly travelJars = new Map<string, FakeJar>();
  private readonly running = new Set<string>();
  private readonly lastUse = new Map<string, number>();
  private readonly late = new Map<string, Asked>();
  private lastTick = CLOCK_BASE;
  private issued = 0;
  private stopped = false;

  constructor(o: FakeTravelOptions) {
    this.o = o;
    this.root = mkdtempSync(join(tmpdir(), "agent-browser-fake-travel-"));
    const state = join(this.root, "state");
    mkdirSync(join(state, "profiles"), { recursive: true, mode: 0o700 });
    const key = new TravelKey({ random: () => Buffer.from(FAKE_TRAVEL_SECRET, "base64") });
    const carrier = new TravelCarrier({ log: o.log, clock: this.clock.now, sleep: this.clock.sleep, random: () => Buffer.from(RUN_PART, "hex") });
    const send: TravelSend = {
      check: (payload) => {
        // The check needs a box host: the last set_sessions' hosts, else a made-up one.
        const { hosts, cookie_names } = o.boxOf();
        try { return checkPayload(payload, hosts.length > 0 ? hosts : ["box.invalid"], cookie_names); } catch (e) { return { error: (e as Error).message }; } },
      async importTo(port: ReceiverPort, checked, _waitMs, imported) {
        const counts = await port.request("import", { state: checked.state }, 120_000);
        imported?.(checked.state.domain, Number(counts.cookies_set));
        return { counts, errors: Array.isArray(counts.errors) ? counts.errors.length : 0 };
      },
    };
    // The surface of the registry that the origin reads: no use, a quiet Chrome that always starts.
    const profiles = {
      of: () => ({ inUse: () => false, stopFor: async () => true }),
      keys: () => [] as string[],
      wake: async () => null,
      release: async () => {},
    } as unknown as Profiles;
    this.origin = new OriginTravels({
      profiles, profileOf: o.profileOf, dir: (k) => join(state, "profiles", k), key, carrier,
      chrome: (k) => chromeOf(this.profileJar(k)),
      origins: () => [FAKE_BUNDLE.origin], signIns: () => [], send, control: o.control, idleMinutes: o.idleMinutes,
      emit: (row) => this.part.changed(row), log: o.log,
      clock: this.clock.now, wall: this.clock.wall, random: (n) => this.random(n),
    });
    const chromes: TravelChromes = {
      wake: async (travel, w) => { this.running.add(travel); if (!w.quiet) this.lastUse.set(travel, this.clock.now()); return null; },
      stop: async (travel) => { this.running.delete(travel); },
      pid: (travel) => (this.running.has(travel) ? 5200 + (parseInt(travel.slice(-4), 16) % 100) : null),
      quietFor: (travel) => { const u = this.lastUse.get(travel); return u === undefined ? Infinity : this.clock.now() - u; },
      chrome: (travel) => (this.running.has(travel) ? chromeOf(this.travelJar(travel)) : null),
      capFull: () => { const cap = o.cap(); return cap !== null && this.running.size + o.profilesRunning() >= cap; },
    };
    this.serving = new ServingTravels({
      state, linkSocket: join(this.root, "run", "link.sock"), clock: { now: this.clock.now, uptime: this.clock.now, boot: () => "fake-boot" }, key, carrier,
      chromes, folder: { ensure: async () => { mkdirSync(join(state, "travel.noindex"), { recursive: true, mode: 0o700 }); return null; } },
      keepAwake: { hold: () => {}, release: () => {} },
      repoMode: o.repoMode, held: () => o.held(this.clock.wall()), idleMinutes: o.idleMinutes, named: o.named, listed: o.listed, send,
      signIns: () => {}, emit: (row) => this.part.changed(row), log: o.log,
      wall: this.clock.wall, sleep: this.clock.sleep,
    });
    this.part = new TravelPart({ key, carrier, origin: this.origin, serving: this.serving, feature: true, log: o.log });
    this.items = travelItemsPart(this.serving);
    try { this.origin.restore(); } catch (e) { this.removeRoot(); throw e; }
  }

  /** The travel keys: the vectors' `t-0123456789abcdef`, then each next number. */
  private random(n: number): Buffer {
    const b = Buffer.alloc(n);
    b.writeBigUInt64BE(FIRST_TRAVEL + BigInt(this.issued++));
    return b;
  }

  private profileJar(key: string): FakeJar {
    let j = this.profileJars.get(key);
    if (j === undefined) { j = bundledJar(); this.profileJars.set(key, j); }
    return j;
  }

  private travelJar(travel: string): FakeJar {
    let j = this.travelJars.get(travel);
    if (j === undefined) { j = new FakeJar(); this.travelJars.set(travel, j); }
    return j;
  }

  /** The jar of a profile (its key) or of a travel (`t-` and 16 hex digits): the live object, so a test can change what a trip carries. */
  jar(key: string): FakeJar { return key.startsWith("t-") ? this.travelJar(key) : this.profileJar(key); }

  /** The test clock's wall time now (ms since 1970). */
  wallNow(): number { return this.clock.wall(); }

  /**
   * Moves the clock by `ms`: at each step each sleeper that is due wakes, and the service's tick runs each 15 s of that time, as
   * its own timer does. Nothing else moves the fake's time.
   */
  async advance(ms: number): Promise<void> {
    const target = this.clock.mono + ms;
    await settle();
    for (let steps = 0; !this.stopped && steps < 1_000_000; steps++) {
      const nextTick = this.lastTick + TICK_MS;
      const next = Math.min(nextTick, this.clock.earliest());
      if (next > target) break;
      this.clock.mono = Math.max(this.clock.mono, next);
      this.clock.fire();
      if (this.clock.mono >= nextTick) {
        this.lastTick = this.clock.mono;
        this.origin.tick();
        await this.serving.tick().catch((e) => this.o.log(`travel serving: a tick failed (${errorName(e)})`));
      }
      await settle();
    }
    this.clock.mono = Math.max(this.clock.mono, target);
    this.clock.fire();
    await settle();
  }

  /**
   * A call of a remote scope of `box` at the serving role (the scope's first call, and each later one): the answer that the
   * agent's call gets. A call that still waits for the origin gets the text of the first call's 60 s wait, and the answer that
   * ends it later is the answer of the scope's next call (the fake runs no 60 s wait: the daemon's tests cannot move time inside a call).
   */
  async call(scope: string): Promise<Asked> {
    const late = this.late.get(scope);
    if (late !== undefined) { this.late.delete(scope); return late; }
    const box = scope.slice(0, scope.indexOf("/"));
    const waiting: Asked = { text: SERVING_TEXT.gettingReady, retryAfter: SERVING_TEXT.retryAfterSeconds };
    let waited = false;
    const run = this.serving.ask(scope, box).then((a) => { if (waited) this.late.set(scope, a); return a; });
    run.catch((e) => this.o.log(`travel serving: a call failed (${errorName(e)})`));
    return Promise.race([run, settle(40).then(() => { waited = true; return waiting; })]);
  }

  /** The part's answer of an op of the travel. */
  op(req: Req, from: Parameters<TravelPart["ops"][string]>[1]): Answer | Promise<Answer> { return this.part.ops[req.op as string](req, from); }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.part.stop();
    this.serving.stop();
    this.removeRoot();
  }

  private removeRoot(): void {
    try { rmSync(this.root, { recursive: true, force: true }); } catch (e) { this.o.log(`fake: the travel's temp folder was not removed (${errorName(e)})`); }
  }
}
