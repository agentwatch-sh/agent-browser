// The registry of the repo profiles (C12 and C11, the repo profiles: the start and the stop by use, the cap; the
// per-repo profiles design, section 4.4): one part for each profile key (part.ts), made at the key's first use, and
// at most `max_profiles` profile Chromes at once.

import { isTravelKey, type By } from "../control.ts";
import { useFailed } from "../unit/part.ts";
import { lossSentence, type CookieLoss } from "../signin/cookie-guard.ts";
import type { HeldAnswer } from "../starts-held.ts";
import type { TravelChrome } from "../travel/bundle.ts";
import type { TravelChromes } from "../travel/serving.ts";
import { SERVING_TEXT } from "../travel/texts.ts";
import { isProfileKey, isProgramKey } from "./key.ts";
import { FIRST_USE_TEXT, ProfilePart, PROFILE_AGENT_TEXT, PROFILE_TEXT, PROFILE_USE_WAIT_MS, type ProfileEvent, type ProfileKit, type ProfileRow, type ProfileSeed, type ProfileStop, type ProfileUse, type WakeOptions } from "./part.ts";

export type { ProfileEvent, ProfileRow } from "./part.ts";

/** C11, the cap's refusal: a 503 with `Retry-After: 60`. It names programs: each service with repo profiles lists `programs` (C12). */
export const CAP_TEXT = "The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
export const CAP_RETRY_AFTER_S = 60;
/** agentwatch's default of `browser.max_profiles` on Linux (the design's O1). */
export const DEFAULT_MAX_PROFILES = 6;
export const MAX_PROFILES_LIMIT = 64;
/** A key that no part has: `capFull` of it asks the cap for a start that no part holds yet. */
const NEW_TRAVEL = "t-new";
export const PROFILES_IDLE_CHECK_MS = 15_000;

export type ProfilesOptions = {
  /** The kit of a new key: the registry calls it once for each key, at the key's first use. */
  make: (key: string) => ProfileKit;
  max?: number;
  log: (line: string) => void;
  /** A profile's use now (C12, the use): an agent's connection or message of its model, an MCP tool call, a job. */
  use?: (key: string) => ProfileUse;
  /** idle_stop_minutes in ms, and the period of the check. */
  idle?: { ms: () => number; everyMs?: number };
  /** The lowercase `owner/repo` of a key, or null. */
  repo?: (key: string) => string | null;
  /** The keys of the profiles that have a folder (C12, the status: a row for each), read at each `rows()`. */
  folders?: () => readonly string[];
  /** The seed's result that a profile's folder keeps (seed.json), for its row: read when the part is made, and for a folder's row. */
  seed?: (key: string) => ProfileSeed;
  clock?: () => number;
  wall?: () => number;
  sleep?: (ms: number) => Promise<void>;
  helloWaitMs?: number;
  readyWaitMs?: number;
  firstUseWaitMs?: number;
  /** Tests only: in place of PROFILE_USE_WAIT_MS. */
  useWaitMs?: number;
  scopesRetryMs?: number;
  /** C12, a cause of the whole box, or null: while one holds no profile starts, and a use gets a failed start's 503 with it. */
  boxCause?: () => string | null;
  /** C12, the status: the repo profiles run and the last config takes uses; only then is the box failed closed. */
  takes?: () => boolean;
  /** C12, a profile's `cookie_loss` (its guard's items), for its row and its sentences. */
  cookieLoss?: (key: string) => CookieLoss[];
  /** C12's starts_held: the 503's text and Retry-After while a gate holds the starts, else null. It holds an agent's use only. */
  held?: () => HeldAnswer | null;
  /**
   * C12, the lease at the origin: the travel's key and C11's away text while a travel holds the profile `key`, else null. A
   * wake that is no quiet one gets the text, and the profile's row says `stopped` with the travel (the key `travel`).
   */
  away?: (key: string) => { travel: string; text: string } | null;
  /** Awaited at each wake before boxCause is read: the Mac's check of its folder of the profiles (mac-kit.ts, MacProfilesFolder.ensure). */
  boxCheck?: () => Promise<unknown>;
};

/**
 * The oldest last use first, by ProfilePart.quietFor: the part clock and the use's quietFor, the pair of the stop by use. A
 * use of a ready Chrome moves no part clock's own last use, and the row's wall time is on another clock.
 */
const oldestUseFirst = (parts: ProfilePart[]): ProfilePart[] =>
  parts.map((p) => ({ p, quiet: p.quietFor() })).sort((a, b) => b.quiet - a.quiet).map((x) => x.p);

export class Profiles {
  private readonly o: ProfilesOptions;
  private readonly parts = new Map<string, ProfilePart>();
  private readonly listeners: ((ev: ProfileEvent) => void)[] = [];
  private readonly boxListeners: ((state: "on" | "off") => void)[] = [];
  /** The operator's sentence of a start that the cap refused, by key, until that key's next start. */
  private readonly capNotes = new Map<string, string>();
  private max: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private writes: Promise<void> | null = null;
  /** A cause of the whole box held at the last check: its first detection stops each running profile. */
  private boxDown = false;
  /** C12, the event failed_closed. */
  private failedClosed = false;

  constructor(o: ProfilesOptions) {
    this.o = o;
    this.max = DEFAULT_MAX_PROFILES;
    if (o.max !== undefined) this.setMax(o.max);
    if (o.idle) { this.timer = setInterval(() => { void this.idleCheck(); }, o.idle.everyMs ?? PROFILES_IDLE_CHECK_MS); this.timer.unref?.(); }
  }

  /** The part of `key`, made at its first call. Throws for a name that is no profile key or travel key. */
  of(key: string): ProfilePart {
    const had = this.parts.get(key);
    if (had) return had;
    if (!isProfileKey(key) && !isTravelKey(key)) throw new Error("not a profile key");
    const o = this.o;
    const part = new ProfilePart({
      ...o.make(key), key, log: o.log, event: (ev) => this.emit(ev),
      use: () => o.use?.(key) ?? { inUse: false, quietFor: Infinity }, idleMs: () => o.idle?.ms() ?? Infinity,
      ...(o.repo ? { repo: () => o.repo!(key) } : {}), ...(o.clock ? { clock: o.clock } : {}), ...(o.wall ? { wall: o.wall } : {}), ...(o.sleep ? { sleep: o.sleep } : {}),
      ...(o.helloWaitMs !== undefined ? { helloWaitMs: o.helloWaitMs } : {}), ...(o.readyWaitMs !== undefined ? { readyWaitMs: o.readyWaitMs } : {}),
      ...(o.firstUseWaitMs !== undefined ? { firstUseWaitMs: o.firstUseWaitMs } : {}), ...(o.scopesRetryMs !== undefined ? { scopesRetryMs: o.scopesRetryMs } : {}),
      ...(o.held ? { gate: o.held } : {}),
      ...(o.away ? { away: () => this.awayOf(key)?.text ?? null } : {}),
    });
    this.parts.set(key, part);
    const seed = isProfileKey(key) ? this.seedOf(key) : null;
    if (seed) part.setSeed(seed);
    return part;
  }

  private awayOf(key: string): { travel: string; text: string } | null {
    try { return this.o.away?.(key) ?? null; } catch (e) { this.o.log(`profiles: the lease of the profile ${key} cannot be read (${(e as Error).message})`); return null; }
  }

  private seedOf(key: string): ProfileSeed | null {
    try { return this.o.seed?.(key) ?? null; } catch (e) { this.o.log(`profiles: the seed's result of the profile ${key} cannot be read (${(e as Error).message})`); return null; }
  }

  onEvent(fn: (ev: ProfileEvent) => void): void { this.listeners.push(fn); }

  /** C12's event failed_closed: `on` at each start of the box's failed closed state, `off` at its end. */
  onFailedClosed(fn: (state: "on" | "off") => void): void { this.boxListeners.push(fn); }

  private emit(ev: ProfileEvent): void {
    for (const fn of this.listeners) { try { fn({ ...ev }); } catch (e) { this.o.log(`profiles: an event's handler failed (${(e as Error).message})`); } }
  }

  used(key: string): void { this.parts.get(key)?.used(); }

  /**
   * The start at a use of `key` (C12, the cap): null when the start is ready, or a stop ended it, or the service stops (the
   * caller's checks run again); else the 503's text. At the cap the running profile with no use now and the oldest last
   * use stops first; with each running profile in use, CAP_TEXT. `use: false`: a start with no use (ProfilePart.wake).
   * `agent`: an agent's use (the agent door's upgrade, an MCP tool call), which C12's starts_held holds; never a send or
   * a triggered job. A held use gets the gate's answer: no use, no failed start and no stop for the cap. An agent's use
   * waits at most PROFILE_USE_WAIT_MS from this call; then it gets null, or FIRST_USE_TEXT while a first start runs.
   */
  wake(key: string, o: WakeOptions & { agent: true }): Promise<string | HeldAnswer | null>;
  wake(key: string, o?: WakeOptions & { agent?: false }): Promise<string | null>;
  wake(key: string, o: WakeOptions): Promise<string | HeldAnswer | null>;
  async wake(key: string, o: WakeOptions = {}): Promise<string | HeldAnswer | null> {
    if (this.closed) return null;
    if (o.agent !== true) return this.wakeSteps(key, o);
    const end = this.clock() + (this.o.useWaitMs ?? PROFILE_USE_WAIT_MS);
    const run = this.wakeSteps(key, o);
    let over = false;
    const settled = run.then(() => { over = true; }, () => { over = true; });
    while (!over && this.clock() < end) await Promise.race([settled, this.sleep(50)]);
    if (over) return run;
    // The bound can pass in the folder's check or the cap's stop, before any start: then the caller's checks give the
    // answer of that moment (C11), not FIRST_USE_TEXT.
    return this.parts.get(key)?.startsFirst() ? FIRST_USE_TEXT : null;
  }

  private async wakeSteps(key: string, o: WakeOptions): Promise<string | HeldAnswer | null> {
    if (this.o.boxCheck) await this.o.boxCheck().catch(() => this.o.log("profiles: the check of the cause of the whole box failed"));
    const r = await this.wakeOnce(key, o);
    // A start that found a cause of the whole box (ProfileBoxCause) gave the box's 503: its failed_closed goes out now.
    if (typeof r === "string") this.boxCause();
    return r;
  }

  private clock(): number { return (this.o.clock ?? (() => performance.now()))(); }

  private sleep(ms: number): Promise<void> {
    return this.o.sleep ? this.o.sleep(ms) : new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  }

  /**
   * boxCheck with no use, at the switch to repo profiles: on the Mac its first read of the folder's Time Machine exclusion
   * runs tmutil up to three times (30 s each at most), and a wake meanwhile joins that read (MacProfilesFolder.ensure).
   */
  checkBox(): void {
    const check = this.o.boxCheck;
    if (!check || this.closed) return;
    void check().then(() => { this.boxCause(); }, () => this.o.log("profiles: the check of the cause of the whole box failed"));
  }

  private async wakeOnce(key: string, o: WakeOptions): Promise<string | HeldAnswer | null> {
    if (this.closed) return null;
    const box = this.boxCause();
    if (box !== null) return useFailed(box);
    const part = this.of(key);
    // A quiet start (a travel's export or import) is no use: no gate, no hold, no cap.
    if (o.quiet) return part.wake(o);
    const held = part.held();
    if (held !== null) return held;
    for (;;) {
      if (part.counts()) return part.wake(o);
      const gate = o.agent ? this.o.held?.() ?? null : null;
      if (gate !== null) return gate;
      const live = [...this.parts.values()].filter((p) => p !== part && p.counts());
      if (live.length < this.max) {
        this.capNotes.delete(key);
        return part.wake(o);
      }
      const idle = oldestUseFirst(live.filter((p) => !p.inUse()));
      if (idle.length === 0) {
        this.capNotes.set(key, PROFILE_TEXT.operatorCap(key, live.length, this.max));
        this.o.log(`profiles: the start of the profile ${key} is refused: ${live.length} profiles run, each in use (max_profiles ${this.max})`);
        return CAP_TEXT;
      }
      this.o.log(`profiles: the profile ${idle[0].key} stops for the start of the profile ${key} (max_profiles ${this.max})`);
      await idle[0].stopFor("cap");
      if (this.closed) return null;
      const late = this.boxCause();
      if (late !== null) return useFailed(late);
    }
  }

  boxCause(): string | null {
    const cause = this.boxCauseNow();
    if (this.closed) return cause;
    const failed = cause !== null && (this.o.takes?.() ?? true);
    if (failed !== this.failedClosed) {
      this.failedClosed = failed;
      if (failed) this.o.log(`profiles: a cause of the whole box holds (${cause}); no profile starts until it is gone`);
      else if (cause === null) this.o.log("profiles: the cause of the whole box is gone; the profiles start at their next use");
      for (const fn of this.boxListeners) { try { fn(failed ? "on" : "off"); } catch (e) { this.o.log(`profiles: an event's handler failed (${(e as Error).message})`); } }
    }
    if (cause !== null && !this.boxDown) {
      if ([...this.parts.values()].some((p) => p.counts())) this.o.log(`profiles: each profile's Chrome stops for a cause of the whole box (${cause})`);
      void this.stopAll("failed_closed");
    }
    this.boxDown = cause !== null;
    return cause;
  }

  /** The state at the last check; no check runs. */
  failedClosedNow(): boolean { return this.failedClosed; }

  /**
   * No event and no stop (the jobs' canStart reads it: jobs/kinds.ts); on the Mac the read of the folder's cause can begin
   * a new check of the folder (mac-kit.ts, MacProfilesFolder.cause).
   */
  boxCauseNow(): string | null {
    try { return this.o.boxCause?.() ?? null; } catch (e) { return `the folders of the profiles cannot be read (${(e as NodeJS.ErrnoException).code ?? "an error"})`; }
  }

  /** A wake of `key` now would get CAP_TEXT. A pure check: noteCap gives the operator's sentence. */
  capFull(key: string): boolean { return this.capLive(key) !== null; }

  /** When a wake of `key` now would get CAP_TEXT, the operator's sentence names it, as at a refused wake; true then. */
  noteCap(key: string): boolean {
    const live = this.capLive(key);
    if (live === null) return false;
    this.capNotes.set(key, PROFILE_TEXT.operatorCap(key, live, this.max));
    return true;
  }

  /** The count of the running profiles when each is in use and they fill the cap for a start of `key`, else null. */
  private capLive(key: string): number | null {
    if (this.closed) return null;
    const part = this.parts.get(key);
    if (part?.counts()) return null;
    const live = [...this.parts.values()].filter((p) => p !== part && p.counts());
    return live.length >= this.max && live.every((p) => p.inUse()) ? live.length : null;
  }

  /** The end of the work of `key`'s start with no use (ProfilePart.release). */
  release(key: string): Promise<void> { return this.parts.get(key)?.release() ?? Promise.resolve(); }

  /** The end of a travel's import into `key`'s Chrome (ProfilePart.wrote). */
  wrote(key: string): void { this.parts.get(key)?.wrote(); }

  /**
   * A new cap (C12: a whole number from 1 to 64; another value changes nothing): a lower one stops the running profiles
   * with no use, the oldest last use first, until their count is at it.
   */
  setMax(n: unknown): void {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_PROFILES_LIMIT) {
      this.o.log(`profiles: max_profiles ${String(JSON.stringify(n) ?? n).slice(0, 40)} is no whole number from 1 to ${MAX_PROFILES_LIMIT}; the cap stays ${this.max}`);
      return;
    }
    this.max = n;
    void this.trim();
  }

  private async trim(): Promise<void> {
    for (;;) {
      const live = [...this.parts.values()].filter((p) => p.counts());
      if (this.closed || live.length <= this.max) return;
      const idle = oldestUseFirst(live.filter((p) => !p.inUse()));
      if (idle.length === 0) return;
      await idle[0].stopFor("cap");
    }
  }

  async idleCheck(): Promise<void> {
    if (this.boxCause() !== null) return;
    await Promise.all([...this.parts.values()].map((p) => p.idleCheck().catch((e) => this.o.log(`profiles: the check of the profile ${p.key} failed (${(e as Error).message})`))));
  }

  /** Stop every profile's Chrome (the daemon's `stop` with its `by`, `enabled: false`, the switch); the folders stay. */
  async stopAll(why: ProfileStop, by: By | null = null): Promise<void> {
    if (why === "switch") this.capNotes.clear();
    await Promise.all([...this.parts.values()].map((p) => p.stopFor(why, by)));
  }

  /**
   * C12, the service's own stop: each profile's write of its cookies to disk, all together and each within its bound,
   * before any Chrome stops (the service calls it before the blanket Chrome's stop too). One run for the stop.
   */
  writeBeforeStop(): Promise<void> {
    this.writes ??= Promise.all([...this.parts.values()].map((p) => p.shutdownWrite().catch((e) => this.o.log(`profile ${p.key}: its write before the service's stop failed (${(e as Error).name})`)))).then(() => {});
    return this.writes;
  }

  /**
   * The service's stop: the writes first (writeBeforeStop), then every profile's Chrome stops with no event, and each link
   * closes. `waitMs`: ProfilePart.shutdown's (a Mac with --exit-timeout).
   */
  async shutdown(o: { waitMs?: number } = {}): Promise<void> {
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.writeBeforeStop();
    await Promise.all([...this.parts.values()].map((p) => p.shutdown(o)));
  }

  /** The part of `key` when the service made one; no part is made. */
  has(key: string): ProfilePart | null { return this.parts.get(key) ?? null; }

  /** status's `profiles`: a row for each profile that the service made or that has a folder, in the order of their keys. */
  rows(): ProfileRow[] {
    return this.keys().map((k) => {
      const row = { ...(this.parts.get(k)?.status() ?? this.folderRow(k)), cookie_loss: this.lossOf(k) };
      if (!this.o.away) return row;
      const a = this.awayOf(k);
      return a ? { ...row, state: "stopped" as const, agent_text: a.text, pid: null, display: null, travel: a.travel } : { ...row, travel: null };
    });
  }

  /** The keys of the profiles that the registry made or that have a folder, in the order of their keys. */
  keys(): string[] {
    let folders: readonly string[] = [];
    try { folders = this.o.folders?.() ?? []; } catch (e) { this.o.log(`profiles: the folders of the profiles cannot be read (${(e as Error).message})`); }
    return [...new Set([...this.parts.keys(), ...folders].filter(isProfileKey))].sort();
  }

  /** A travel's end, or a program's removal (C12, the removal): its part closes and goes. */
  async forget(key: string): Promise<void> {
    if (!isTravelKey(key) && !isProgramKey(key)) return;
    const part = this.parts.get(key);
    this.parts.delete(key);
    this.capNotes.delete(key);
    part?.forgetKept();
    await part?.shutdown();
  }

  /**
   * The travel's Chromes (C12, the travel: the serving box): a travel is a part under its own key, so the cap counts it. A
   * wake with `quiet` is the import's or the export's (no use, no cap); another is a use. A travel's row is the travels'
   * (travel/serving.ts), never one of `profiles`.
   */
  travelChromes(chrome: (travel: string) => TravelChrome | null): TravelChromes {
    return {
      wake: async (travel, w) => {
        // A use that is refused (the cap, a gate, a failed start) leaves no quiet Chrome behind: it would run with no share of
        // the cap. The travel waits, and its next use starts the Chrome by the cap's rule.
        const part = this.parts.get(travel), quiet = !w.quiet && part?.quietRunning() === true;
        const r = w.quiet ? await this.wake(travel, { quiet: true }) : await this.wake(travel, { agent: true });
        if (quiet && r !== null) await part!.stopFor("travel");
        // Serving.use admits at null with no check of its own: past the use's bound (in the folder's check, the cap's stop or
        // the start) the Chrome is not ready yet (C11, the first call).
        if (r === null && !w.quiet && this.parts.get(travel)?.ready() !== true) return SERVING_TEXT.gettingReady;
        return r === null || typeof r === "string" ? r : r.text;
      },
      stop: (travel, o) => this.parts.get(travel)?.stopFor("travel", null, o ?? {}) ?? Promise.resolve(),
      wrote: (travel) => this.wrote(travel),
      pid: (travel) => this.parts.get(travel)?.chromePid() ?? null,
      quietFor: (travel) => this.parts.get(travel)?.quietFor() ?? Infinity,
      chrome: (travel) => (this.parts.get(travel)?.chromeRunning() ? chrome(travel) : null),
      capFull: () => this.capFull(NEW_TRAVEL),
    };
  }

  private lossOf(key: string): CookieLoss[] {
    try { return (this.o.cookieLoss?.(key) ?? []).map((l) => ({ ...l })); }
    catch (e) { this.o.log(`profiles: the record of the sent sign-ins of the profile ${key} cannot be read (${(e as Error).message})`); return []; }
  }

  private folderRow(key: string): ProfileRow {
    let repo: string | null = null;
    try { repo = this.o.repo?.(key) ?? null; } catch {}
    const seed = this.seedOf(key) ?? { state: "none", hosts: [] };
    return { key, repo, state: "stopped", agent_text: PROFILE_AGENT_TEXT.stopped, pid: null, display: null, scopes: [], last_use: null, last_stop: null, hold_off_until: null, seed: { state: seed.state, hosts: [...seed.hosts] }, receiver_off: null, cookie_loss: [] };
  }

  /** The operator's sentences of the profiles (C12: the cap's refusal, a failed last start, a sent sign-in's lost cookies). */
  notes(): string[] {
    const out: string[] = [];
    for (const k of [...new Set([...this.keys(), ...this.capNotes.keys()])].filter(isProfileKey).sort()) {
      const cap = this.capNotes.get(k);
      if (cap) out.push(cap);
      const n = this.parts.get(k)?.note();
      if (n) out.push(n);
      for (const l of this.lossOf(k)) out.push(lossSentence(l, k));
    }
    return out;
  }
}
