// The repo profiles in the service (C12 and C11, the repo profiles; the per-repo profiles plan, task 4): the switch by
// `config`'s `max_profiles`, the seed's hosts of `seed_hosts`, each profile's scopes from the last set_sessions, the
// stops of the old way at a switch, the ops `start` and `stop` with repo profiles, `status`'s keys and the profiles'
// events. The registry (registry.ts) holds the parts; service.ts makes each profile's kit and routes the uses.

import { REPO_PROFILES_FEATURE, type Answer, type Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import type { ReceiverPort } from "../receiver.ts";
import { STATE_TEXTS } from "../unit/part.ts";
import { capAfter, seedHostsAfter } from "./config.ts";
import type { ProfileEvent, ProfileScope } from "./part.ts";
import type { Profiles } from "./registry.ts";

/** C12, the stops: `start` with repo profiles. */
export const START_NONE_TEXT = "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.";
/** C11, a scope with no profile: the 503 of a scope of the list `unread-repo` while the repo profiles run. */
export const UNREAD_TEXT = "The agent browser is not ready for a session whose repo cannot be read yet; try again in a minute.";
/** C11, a scope with no profile: the sentence of its PageFetch's tool error (`Not fetched (unavailable): ...`). */
export const UNREAD_FETCH_TEXT = "This session's repo cannot be read yet; try again in a minute.";

/** A live local scope of the last set_sessions, with its roots and its profile (null: none). */
export type LocalScope = { scope: string; roots: readonly { pid: number; start: number }[]; key: string | null };

export type RepoProfilesOptions = {
  profiles: Profiles;
  /** The hello lists `repo_profiles` (Linux, while the pinned receiver has `repo_scopes`): else `config`'s keys are not read. */
  feature: boolean;
  /** The live local scopes with their profiles (stage1c.ts, localScopes). */
  scopes: () => readonly LocalScope[];
  /** After a switch of the way: the main link's object, the list copies and the prompts follow it (stage1c.ts, modeChanged). */
  modeChanged: () => void;
  /** The switch to repo profiles: each Chrome of the shared way stops with no event (the main Chrome, the blanket Chrome). */
  stopShared: () => Promise<void>;
  /** The ops `start` and `stop` of the shared way (the Chrome unit's). */
  shared: { start(req: Req): Promise<Answer>; stop(req: Req): Promise<Answer> } | null;
  /** The receiver port of a profile that the service made, or null. */
  port: (key: string) => ReceiverPort | null;
  /** The keys of C12's `ready` beside `chrome_pid` and `profile`. */
  readyFacts: (key: string) => { chrome_version: string | null; extension_version: string | null; endpoint: unknown };
  log: (line: string) => void;
};

const keyText = (k: unknown) => String(JSON.stringify(k) ?? k).slice(0, 80);

export class RepoProfilesPart implements ServicePart {
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>> = {};
  /** The ops `start` and `stop`, ahead of the Chrome unit's: C12's rules with repo profiles, else the unit's own. */
  readonly front: ServicePart;
  private readonly o: RepoProfilesOptions;
  /** The cap in force, or null while the service runs the shared profile. */
  private cap: number | null = null;
  private seeds = new Map<string, string[]>();
  private config: Record<string, unknown> | null = null;
  private pushed = new Map<string, string[]>();
  private emitFn: (ev: Record<string, unknown>) => void = () => {};
  private switching: Promise<void> = Promise.resolve();

  constructor(o: RepoProfilesOptions) {
    this.o = o;
    o.profiles.onEvent((ev) => this.emitFn(this.line(ev)));
    const shared = o.shared;
    this.front = { ops: shared ? { start: (req) => this.startOp(req, shared), stop: (req) => this.stopOp(req, shared) } : {} };
  }

  /** The repo profiles run: the last `config` has a cap. */
  on(): boolean { return this.cap !== null; }

  /** C12, the seed's hosts: the entry of `key` in the last config's `seed_hosts`, [] with none. */
  seedHostsOf(key: string): string[] { return [...(this.seeds.get(key) ?? [])]; }

  /** The end of the last switch's stops. */
  settled(): Promise<void> { return this.switching; }

  features(): readonly string[] { return this.o.feature ? [REPO_PROFILES_FEATURE] : []; }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emitFn = emit; }

  private line(ev: ProfileEvent): Record<string, unknown> {
    const profile = ev.profile;
    switch (ev.kind) {
      case "ready": {
        const f = this.o.readyFacts(profile);
        return { t: "ev", ev: "ready", chrome_pid: ev.chrome_pid ?? null, chrome_version: f.chrome_version, extension_version: f.extension_version, endpoint: f.endpoint, profile };
      }
      case "stopped": return { t: "ev", ev: "stopped", reason: ev.reason, ...(ev.reason === "stop" && ev.by ? { by: { ...ev.by } } : {}), profile };
      case "chrome": return { t: "ev", ev: "chrome", version: ev.version ?? null, update: ev.update ?? null, profile };
      default: return { t: "ev", ev: "receiver_off", reason: ev.reason, reasons: [...(ev.reasons ?? [])], chrome_pid: ev.chrome_pid ?? null, profile };
    }
  }

  onConfig(keys: Record<string, unknown>): void {
    this.config = keys;
    if (!this.o.feature) return;
    const before = this.cap, after = capAfter(before, keys);
    if (Object.hasOwn(keys, "max_profiles") && keys.max_profiles !== null && after !== keys.max_profiles) {
      this.o.log(`profiles: config's max_profiles ${keyText(keys.max_profiles)} is no whole number from 1 to 64; the way and the cap stay`);
    }
    this.seeds = after === null ? new Map() : seedHostsAfter(keys, (k) => this.o.log(`profiles: config's seed_hosts names no host for the key ${keyText(k)}`));
    if ((before === null) !== (after === null)) {
      this.cap = after;
      this.switchWay(after !== null);
    } else if (after !== null && after !== before) {
      this.cap = after;
      this.o.profiles.setMax(after);
    }
    if (after !== null && keys.enabled === false) void this.o.profiles.stopAll("off");
  }

  /** C12, the switch: each Chrome of the old way stops with no event; the next use starts a Chrome of the new way. */
  private switchWay(toRepo: boolean): void {
    this.o.log(toRepo ? `profiles: the service runs a profile for each repo now (max_profiles ${this.cap})` : "profiles: the service runs the shared profile now");
    if (toRepo) this.o.profiles.setMax(this.cap);
    this.o.modeChanged();
    this.push();
    const stops = Promise.all([this.o.profiles.stopAll("switch"), toRepo ? this.o.stopShared() : Promise.resolve()]).then(() => {});
    this.switching = stops.catch((e) => this.o.log(`profiles: a stop of the switch failed (${(e as Error).message})`));
  }

  setSessions(): void { this.push(); }

  /** C12: session_ended closes the scope's tabs in its profile (end_scope on its link), then its set_scopes leaves it out. */
  sessionEnded(scope: string): void {
    for (const [key, scopes] of this.pushed) {
      if (!scopes.includes(scope)) continue;
      try { this.o.port(key)?.endScope(scope); } catch (e) { this.o.log(`profile ${key}: end_scope failed (${(e as Error).name})`); }
    }
    this.push();
  }

  /**
   * Each profile's scopes of now: a scope that moved leaves its old profile's set_scopes, so its tabs there close (C4's
   * sweep). In the shared way no profile names a scope.
   */
  private push(): void {
    const next = new Map<string, ProfileScope[]>();
    if (this.on()) for (const s of this.o.scopes()) if (s.key !== null) next.set(s.key, [...(next.get(s.key) ?? []), { scope: s.scope, roots: s.roots }]);
    for (const key of new Set([...this.pushed.keys(), ...next.keys()])) {
      try { this.o.profiles.of(key).push(next.get(key) ?? []); } catch (e) { this.o.log(`profile ${key}: its scopes could not be set (${(e as Error).message})`); }
    }
    this.pushed = new Map([...next].map(([k, v]) => [k, v.map((s) => s.scope)]));
  }

  private async startOp(req: Req, shared: NonNullable<RepoProfilesOptions["shared"]>): Promise<Answer> {
    if (this.on()) return { error: START_NONE_TEXT };
    return shared.start(req);
  }

  /** The daemon's `stop`: with repo profiles each profile's Chrome stops too (`stopped` with its `by` for each that ran). */
  private async stopOp(req: Req, shared: NonNullable<RepoProfilesOptions["shared"]>): Promise<Answer> {
    const a = await shared.stop(req);
    if (!this.on() || "error" in a) return a;
    await this.o.profiles.stopAll("stop", req.by ? { ...req.by } : null);
    return a;
  }

  status(): Record<string, unknown> {
    if (!this.o.feature) return {};
    if (!this.on()) return { max_profiles: null, profiles: null };
    const state = this.config?.enabled === true && this.config.control !== false ? "ready" : "off";
    return {
      state, ...STATE_TEXTS[state], max_profiles: this.cap, profiles: this.o.profiles.rows(),
      chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: null, prompts: [],
    };
  }

  notes(): { agent: string[]; operator: string[] } {
    return { agent: [], operator: this.on() ? this.o.profiles.notes() : [] };
  }
}

