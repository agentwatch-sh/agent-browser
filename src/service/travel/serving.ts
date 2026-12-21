// The serving box's part of a travel (the Mac profiles design, 6.6, 6.8 and 6.10; C12, the travel: "The serving box"):
// the folder `<state>/travel.noindex/t-<16 hex>/`, its lease file, the Mac's clock and the ends. The travel's Chrome, its
// model and the routing are the next task's (`TravelChromes`).
//
// The lease counts on the Mac's clock (`TravelClock.now`, which counts a sleep), never on the wall clock. A use and a tick
// read each end before any other step. No log line holds a part, a key note, a travel's key, a cookie, a storage value or a
// sign-in value; incoming parts and sign-ins stay in memory.

import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERR, isKey32, isTravelKey, travelFieldFits, type Answer, type Req } from "../control.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT } from "../profiles/registry.ts";
import { SOCKET_MAX, type ProfilePaths } from "../profiles/key.ts";
import { wrapperPath } from "../link/manifest.ts";
import type { HeldAnswer } from "../starts-held.ts";
import { exportBundle, importBundle, type TravelChrome, type TravelledSignIn, type TravelSend } from "./bundle.ts";
import type { Outcome, TravelCarrier, TravelKind } from "./carrier.ts";
import { errorName } from "./common.ts";
import { TRAVEL_PAY_LIMITS } from "../pay/travel.ts";
import { PAY_TEXT } from "../pay/texts.ts";
import type { CardBuffers } from "../pay/request.ts";
import { openCard, type CardBinding } from "./card-seal.ts";
import { Receiver, Sender } from "./flow.ts";
import { PayKey } from "./pay-key.ts";
import { ProfileOrigins } from "./origins.ts";
import type { TravelKey } from "./key.ts";
import type { KeepAwake, TravelClock } from "./mac-clock.ts";
import { sleepJump, SLEEP_JUMP_MS } from "./mac-clock.ts";
import { LEASE_MS, RENEW_MS } from "./origin.ts";
import type { TravelRole, TravelRow } from "./part.ts";
import type { Binding } from "./seal.ts";
import { SERVING_TEXT } from "./texts.ts";

export const TRAVEL_DIR = "travel.noindex";
export const LEASE_FILE = "lease.json";
/** C12: the way back starts at the end less 5 minutes at the latest. */
export const BACK_EARLY_MS = 300_000;
/** C12: with no `imported` back, the folder goes 10 minutes after `ready` back. */
export const DELETE_AFTER_MS = 600_000;
/** C12: the first call of a travel waits at most 60 s. */
export const FIRST_CALL_MS = 60_000;
/** A `start` that the origin refuses with `in_use` or `away` goes again after these waits (inside the first call's 60 s). */
const BACKOFF_MS = [5_000, 10_000, 20_000];

export type TravelPaths = ProfilePaths & { parts: string; lease: string };

export function travelPaths(state: string, travel: string, linkSocket: string): TravelPaths {
  if (!isTravelKey(travel)) throw new Error("not a travel key");
  const dir = join(state, TRAVEL_DIR, travel), run = dirname(linkSocket);
  let socket = join(run, `link-${travel}.sock`);
  if (Buffer.byteLength(socket) > SOCKET_MAX) socket = join(run, `link-${createHash("sha256").update(travel).digest("hex").slice(0, 16)}.sock`);
  return { dir, profile: join(dir, "profile"), home: join(dir, "home"), wrapper: `${wrapperPath(state)}-${travel}`, socket, xauth: join(dir, "xauth"), parts: join(dir, "parts"), lease: join(dir, LEASE_FILE) };
}

/** C12: all public (no key, no cookie); `back_note` is the latest note of the origin's way back. */
export type ServingLease = {
  v: 1; travel: string; origin: string; repo: string; peer_key: string; scopes: string[];
  state: "asking" | "receiving" | "live" | "returning";
  end_ms: number; boot: string | null; origin_idle_minutes: number | null;
  back_at_ms: number | null;
  back_note: string | null;
};

/** The travel's Chrome (the next task): a repo profile's Chrome on the travel's folder. `wake` gives a 503 text or null. */
export interface TravelChromes {
  wake(travel: string, o: { quiet: boolean }): Promise<string | null>;
  /** `folderGoes`: the travel's folder goes right after, so the stop does not wait for the last write (C12, the stops on a Mac). */
  stop(travel: string, o?: { folderGoes?: boolean }): Promise<void>;
  /** The end of the way out's import into the travel's Chrome: a write that its stop on a Mac waits for (C12, the stops). */
  wrote(travel: string): void;
  pid(travel: string): number | null;
  quietFor(travel: string): number;
  chrome(travel: string): TravelChrome | null;
  capFull(): boolean;
}

/** The serving box's own request, the one that a `pay_card` is opened against (C12, the card's seal): never a card value. */
export type CardWait = { travel: string; request: string; origin: string; amount: string; currency: string; card: string; order: string };

/** The serving Mac's payment part (travel/card-source.ts): the origin's `pay_card` and its own `pay_done` of a request. */
export interface ServingPayPort {
  card(travel: string, request: string, sealed: string): void;
  originDone(travel: string, request: string, code: string, value: string | null): void;
}

export type Asked = null | { text: string; retryAfter: number };

export type ServingOptions = {
  state: string;
  linkSocket: string;
  clock: TravelClock;
  key: TravelKey;
  carrier: Pick<TravelCarrier, "send" | "until">;
  chromes: TravelChromes;
  /** The guard of `<state>/travel.noindex` (mac-kit.ts, MacProfilesFolder with `folder`): a cause, or null. */
  folder: { ensure(): Promise<string | null> };
  keepAwake: Pick<KeepAwake, "hold" | "release">;
  repoMode: () => boolean;
  held: () => HeldAnswer | null;
  idleMinutes: () => number;
  send: TravelSend;
  /** The sign-ins of a travel's import, or null at its end (the next task keeps them in memory only). */
  signIns: (travel: string, list: TravelledSignIn[] | null) => void;
  emit: (row: TravelRow) => void;
  /**
   * The payment requests of a travel (C11, C12: a request counts as a use of the travel, and the way back waits for it):
   * `running` is true while one runs, its act window's end included; `idle` settles when none runs.
   */
  requests?: { running(travel: string): boolean; idle(travel: string): Promise<void> };
  /** A serving Mac with the payment act makes a pay key at each travel's start (C12, the pay key); evaluated at each start. */
  payAct?: () => boolean;
  /** The payment part that takes `pay_card` and the origin's `pay_done`, read at each use. */
  pay?: () => ServingPayPort | null;
  /** The scope is still a live remote item (checked after the origin's answer: a scope that ended meanwhile joins nothing). */
  listed?: (scope: string) => boolean;
  /** After a travel's folder is gone: its part, kit and left mark go (service.ts). */
  forgotten?: (travel: string) => void;
  /** After each change of a travel's scopes (a first call, a join, a drop): the travel's link gets its next set_scopes. */
  scopesChanged?: () => void;
  log: (line: string) => void;
  wall?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type Serving = {
  travel: string; origin: string; repo: string; peer: string; scopes: Set<string>;
  state: ServingLease["state"];
  end: number; boot: string | null; originIdle: number | null; backAt: number | null; backNote: string | null;
  nextRenew: number; renewal: number; renewing: boolean;
  /** An `end` back came before the import was done. */
  wantBack: boolean;
  /** A kept `returning` travel whose parts did not come back: its way back runs again at the next connect. */
  reseal: boolean;
  removing: boolean;
  receiver: Receiver;
  sender: Sender | null;
  /** Gives the first call its answer: null when the travel is live, else a text. */
  ready: Promise<Asked>;
  settle: (a: Asked) => void;
};
type Done = { travel: string; box: string; repo: string; scopes: string[]; state: "ended" | "lost"; at: string };
type Owed = { box: string; travel: string; reason: "end_passed" | "reboot" };

const refuse = (text: string): Asked => ({ text, retryAfter: SERVING_TEXT.retryAfterSeconds });
const unknownTravel: Answer = { error: "travel_unknown", refusal: {} };
const endedTravel: Answer = { error: "travel_ended", refusal: {} };
const isoOf = (ms: number) => new Date(ms).toISOString();

export class ServingTravels implements TravelRole {
  private readonly o: ServingOptions;
  private readonly wall: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly live = new Map<string, Serving>();
  /** Removed travels whose Chrome did not stop or whose folder did not go: each tick tries again. */
  private readonly ending = new Map<string, { t: Serving; state: "ended" | "lost" }>();
  /** The last ended or lost travel of each repo, until the repo's next travel. */
  private readonly done = new Map<string, Done>();
  private readonly starting = new Map<string, Promise<Asked>>();
  /** After an `end` drop with `too_large` or `failed`: the scope's next call gets this text once. */
  private readonly texts = new Map<string, string>();
  /** The travel folder's origins.json of each travel that is live (C12: the way back exports the 64 newest). */
  private readonly origins = new Map<string, ProfileOrigins>();
  /** The pay key of each travel: its private half in memory only, zeroed at the travel's end and at the service's stop. */
  private readonly payKeys = new Map<string, PayKey>();
  /** The requests that wait for their `pay_card`: the open builds its info from these, never from the wire. */
  private readonly cardWaits = new Map<string, CardWait>();
  private ticking = false;
  private stopped = false;
  private owed: Owed[] = [];
  private lastClock: { now: number; uptime: number } | null = null;

  constructor(o: ServingOptions) {
    this.o = o;
    this.wall = o.wall ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => { setTimeout(r, ms).unref(); }));
  }

  // ------------------------------------------------------------------ the scope's door

  travelOf(scope: string): string | null {
    for (const t of this.live.values()) if (t.scopes.has(scope)) return t.travel;
    return null;
  }

  /** A main frame of the travel's Chrome committed `url`. */
  committed(travel: string, url: string): void {
    const t = this.live.get(travel);
    if (t !== undefined && !t.removing) this.originsOf(travel).committed(url);
  }

  private originsOf(travel: string): ProfileOrigins {
    let p = this.origins.get(travel);
    if (p === undefined) {
      p = new ProfileOrigins({ dir: travelPaths(this.o.state, travel, this.o.linkSocket).dir, log: (l) => this.o.log(`travel serving: ${l}`) });
      this.origins.set(travel, p);
    }
    return p;
  }

  /** The time to a live travel's end on the Mac's clock (ms), or null when the travel is not live (C11, the card payment's check 2). */
  leftMs(travel: string): number | null {
    const t = this.live.get(travel);
    return t === undefined || t.removing || t.state !== "live" ? null : t.end - this.o.clock.now();
  }

  /** The travel has a pay key (C12, the pay key; C11, check 2): false after a restart of the service, and at the travel's end. */
  payKey(travel: string): boolean {
    const t = this.live.get(travel);
    return t !== undefined && !t.removing && this.payKeys.get(travel)?.pair() != null;
  }

  /** A request of the travel waits for its `pay_card`: the open builds its info from this request (the source calls it after `pay_ask` went). */
  expectCard(w: CardWait): void {
    if (this.payKey(w.travel)) this.cardWaits.set(`${w.travel}/${w.request}`, { ...w });
  }

  /** The request ended before its card came. */
  forgetCard(travel: string, request: string): void { this.cardWaits.delete(`${travel}/${request}`); }

  /**
   * C12's step 9: the card of a `pay_card` for a request that waits, opened only while the travel's end is at least 10 minutes
   * ahead, with the info that the Mac builds from its own request. Null: no such request waits (a late or repeated
   * `pay_card` changes nothing). Each call ends that request's wait: one card is opened for each request. `end` is C11's text.
   * The values in `card` are the caller's to fill with zeros.
   */
  openCard(travel: string, request: string, sealed: string): { card: CardBuffers } | { end: string } | null {
    const id = `${travel}/${request}`;
    const w = this.cardWaits.get(id);
    if (w === undefined) return null;
    this.cardWaits.delete(id);
    const t = this.live.get(travel), left = this.leftMs(travel), me = this.o.key.me();
    if (t === undefined || left === null) return { end: PAY_TEXT.travelLeft };
    if (left < TRAVEL_PAY_LIMITS.soonMs) return { end: PAY_TEXT.travelSoon };
    const pay = this.payKeys.get(travel)?.pair();
    if (!pay || me === null) return { end: PAY_TEXT.travelRestarted };
    const b: CardBinding = { travel, repo: t.repo, request, origin: w.origin, amount: w.amount, currency: w.currency, card: w.card, order: w.order, originKey: Buffer.from(t.peer, "base64"), servingKey: me.pub };
    try { return { card: openCard(b, sealed, pay, b.originKey) }; } catch { return { end: PAY_TEXT.mismatch }; }
  }

  /** The box of the origin of a live travel (the box that `pay_ask` goes to), or null. */
  originOf(travel: string): string | null {
    const t = this.live.get(travel);
    return t === undefined || t.removing ? null : t.origin;
  }

  /** The repo of a travel that is live or ending, else null. */
  repoOf(travel: string): string | null {
    return (this.live.get(travel) ?? this.ending.get(travel)?.t)?.repo ?? null;
  }

  /**
   * A use of a remote scope of `box` (the scope's first call, and each later one): null when the travel is live and its Chrome
   * runs, else the 503's text. The end is read before any other step.
   */
  async ask(scope: string, box: string): Promise<Asked> {
    await this.ends();
    if (!this.o.repoMode()) return refuse(SERVING_TEXT.sharedMode);
    const text = this.texts.get(scope);
    if (text !== undefined) { this.texts.delete(scope); return refuse(text); }
    const t = this.byScope(scope);
    if (t !== null) return this.use(t);
    if (this.starting.has(scope)) return refuse(SERVING_TEXT.gettingReady);
    const held = this.o.held();
    if (held !== null) return { text: held.text, retryAfter: held.retryAfter };
    if (this.o.chromes.capFull()) return { text: CAP_TEXT, retryAfter: CAP_RETRY_AFTER_S };
    let cause: string | null;
    try { cause = await this.o.folder.ensure(); } catch (e) { this.o.log(`travel serving: the folder of the travels cannot be checked (${errorName(e)})`); return refuse(SERVING_TEXT.gettingReady); }
    if (cause !== null) return refuse(cause);
    if (this.o.key.me() === null) return refuse(SERVING_TEXT.refused("travel_refused", { reason: "key_damaged" }));
    const run = this.begin(scope, box).finally(() => { this.starting.delete(scope); });
    this.starting.set(scope, run);
    return Promise.race([run, this.sleep(FIRST_CALL_MS).then(() => refuse(SERVING_TEXT.gettingReady))]);
  }

  /** The scopes of each travel that is not ending, for the travel's link (`"*"` for each; wiring.ts, travelScopes). */
  scopes(): { key: string; scopes: string[] }[] {
    return [...this.live.values()].filter((t) => !t.removing).map((t) => ({ key: t.travel, scopes: [...t.scopes] }));
  }

  /**
   * The `remote` items of the last set_sessions: an item whose `travel` names a travel that the service holds joins it; a
   * scope that no item lists leaves its travel. It calls no `scopesChanged`: the repo profiles' part pushes the scopes right
   * after (a set_sessions or a session_ended), and its `end_scope` needs the push of before (wiring.ts, sessionEnded).
   */
  items(list: readonly { scope: string; travel?: string | null }[]): void {
    const names = new Set(list.map((x) => x.scope));
    let changed = false;
    for (const t of this.live.values()) {
      if (t.removing) continue;
      for (const s of [...t.scopes]) if (!names.has(s)) { t.scopes.delete(s); changed = true; }
    }
    for (const x of list) {
      const t = typeof x.travel === "string" ? this.live.get(x.travel) : undefined;
      if (t === undefined || t.removing || t.origin !== x.scope.slice(0, x.scope.indexOf("/")) || t.scopes.has(x.scope) || this.travelOf(x.scope) !== null) continue;
      t.scopes.add(x.scope);
      changed = true;
    }
    if (!changed) return;
    for (const t of this.live.values()) if (!t.removing) { this.persist(t); this.changed(t); }
  }

  /** The end of a remote scope (C12, session_ended): it leaves its travel; the travel's link drops it at its next set_scopes. */
  ended(scope: string): void { this.items([...this.known()].filter((x) => x.scope !== scope)); }

  private known(): { scope: string; travel: string }[] {
    return [...this.live.values()].filter((t) => !t.removing).flatMap((t) => [...t.scopes].map((scope) => ({ scope, travel: t.travel })));
  }

  private byScope(scope: string): Serving | null { return this.live.get(this.travelOf(scope) ?? "") ?? null; }

  private async use(t: Serving): Promise<Asked> {
    if (t.state === "returning") return refuse(SERVING_TEXT.goingBack);
    if (t.state !== "live") return refuse(SERVING_TEXT.gettingReady);
    const why = await this.o.chromes.wake(t.travel, { quiet: false });
    if (why !== null) return refuse(why);
    this.hold(t);
    return null;
  }

  private async begin(scope: string, box: string): Promise<Asked> {
    const session = scope.slice(scope.indexOf("/") + 1);
    const deadline = this.o.clock.now() + FIRST_CALL_MS;
    let sentAt = this.o.clock.now();
    const send = () => { sentAt = this.o.clock.now(); return this.o.carrier.send(box, "start", { session }); };
    let o: Outcome;
    for (let i = 0; ; i++) {
      o = await this.o.carrier.until(send, Math.max(0, deadline - this.o.clock.now()));
      const wait = o.outcome === "refused" && o.code === "travel_refused" && (o.data.reason === "in_use" || o.data.reason === "away") ? BACKOFF_MS[i] : undefined;
      if (wait === undefined) break;
      await this.sleep(wait);
    }
    if (o.outcome === "refused") return refuse(SERVING_TEXT.refused(o.code, o.data));
    if (o.outcome !== "ok") return refuse(SERVING_TEXT.refused(o.outcome === "too_old" ? "too_old" : "unreachable"));
    const { travel, repo } = o.data;
    const peer = o.peer_key;
    if (!isTravelKey(travel) || !travelFieldFits("repo", repo) || peer === null || !isKey32(peer)) {
      this.o.log("travel serving: the origin's answer to start does not fit");
      if (isTravelKey(travel)) this.sendGone(box, travel, "failed");
      return refuse(SERVING_TEXT.refused("failed"));
    }
    const listed = this.o.listed?.(scope) ?? true;
    const had = this.live.get(travel);
    if (had) {
      if (had.origin !== box || had.peer !== peer) {
        this.o.log("travel serving: a start joined a travel of another box or key; it is refused");
        return refuse(SERVING_TEXT.refused("failed"));
      }
      if (listed) {
        had.scopes.add(scope);
        this.persist(had);
        this.changed(had);
        this.o.scopesChanged?.();
      }
      const a = await had.ready;
      if (!listed) return refuse(SERVING_TEXT.gettingReady);
      return a !== null ? a : this.use(had);
    }
    return this.create(travel, repo as string, box, peer, listed ? scope : null, sentAt);
  }

  private async create(travel: string, repo: string, box: string, peer: string, scope: string | null, sentAt: number): Promise<Asked> {
    let settle!: (a: Asked) => void;
    const ready = new Promise<Asked>((r) => { settle = r; });
    const t = this.build({ travel, origin: box, repo, peer, scopes: new Set(scope === null ? [] : [scope]), state: "asking", end: sentAt + LEASE_MS, boot: this.bootNow(), originIdle: null, backAt: null, backNote: null, ready, settle });
    t.nextRenew = sentAt + RENEW_MS;
    try {
      const p = travelPaths(this.o.state, travel, this.o.linkSocket);
      for (const d of [p.dir, p.profile, p.home]) { mkdirSync(d, { recursive: true, mode: 0o700 }); chmodSync(d, 0o700); }
      this.writeLease(t);
    } catch (e) {
      this.o.log(`travel serving: the folder of the travel cannot be made (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`);
      this.removeFile(join(this.o.state, TRAVEL_DIR, travel));
      this.sendGone(box, travel, "failed");
      return refuse(SERVING_TEXT.refused("failed"));
    }
    this.live.set(travel, t);
    if (this.o.payAct?.() === true) { try { this.payKeys.set(travel, new PayKey()); } catch { this.o.log("travel serving: the pay key of a travel could not be made"); } }
    this.done.delete(repo);
    this.o.log(`travel serving: the travel of the repo ${repo} starts`);
    this.changed(t);
    this.o.scopesChanged?.();
    this.ask1(t);
    if (scope === null) return refuse(SERVING_TEXT.gettingReady);
    // The import's Chrome is a quiet one: the first call's own wake is a use (the part adopts the Chrome).
    return ready.then((a) => (a !== null ? a : this.use(t)));
  }

  private ask1(t: Serving): void {
    void t.receiver.ask().catch((e) => this.o.log(`travel serving: the key note of a travel failed (${errorName(e)})`));
  }

  // ------------------------------------------------------------------ the role's door

  holds(travel: string): boolean {
    return this.live.has(travel) || this.ending.has(travel) || [...this.done.values()].some((d) => d.travel === travel);
  }

  rows(): TravelRow[] {
    return [...[...this.live.values()].map((t) => this.rowOf(t)), ...this.done.values()].sort((a, b) => a.travel.localeCompare(b.travel)).map((x) => ("travel" in x && "role" in x ? x : this.doneRow(x as Done)));
  }

  /** After travel_key on each connection: the gone that restore() owes, and a new key for each kept way out. */
  connected(): void {
    const owed = this.owed;
    this.owed = [];
    for (const g of owed) this.sendGone(g.box, g.travel, g.reason);
    for (const t of this.live.values()) {
      if (t.reseal && !t.removing) { t.reseal = false; void this.runBack(t); continue; }
      if (t.removing || (t.state !== "asking" && t.state !== "receiving") || t.receiver.holdsKey()) continue;
      if (t.state === "receiving") { t.state = "asking"; this.persist(t); this.changed(t); }
      this.ask1(t);
    }
  }

  async take(req: Req): Promise<Answer> {
    await this.ends();
    const t = this.live.get(req.travel as string);
    if (t === undefined) {
      const d = [...this.done.values()].find((x) => x.travel === req.travel);
      return d !== undefined && d.box === req.box ? endedTravel : unknownTravel;
    }
    if (t.origin !== req.box || t.removing) return unknownTravel;
    switch (req.kind as TravelKind) {
      case "end": return this.endFrom(t, req);
      case "key": return req.dir === "back" ? this.noteBack(t, req.note as string) : unknownTravel;
      case "part": return req.dir === "back" ? this.partBack(t, req) : unknownTravel;
      case "imported": return req.dir === "back" ? this.importedBack(t, req.seal as number) : unknownTravel;
      case "ready": return req.dir === "out" ? this.readyOut(t, req) : unknownTravel;
      case "pay_card": return this.payKind(t, "pay_card", req);
      case "pay_done": return this.payKind(t, "pay_done", req);
      default: return { error: ERR.bad };
    }
  }

  private payKind(t: Serving, kind: "pay_card" | "pay_done", req: Req): Answer {
    const port = this.o.pay?.() ?? null;
    if (port === null) return { error: ERR.unsupported };
    if (kind === "pay_card") port.card(t.travel, req.request as string, req.sealed as string);
    else port.originDone(t.travel, req.request as string, req.code as string, req.value as string | null);
    return { data: {} };
  }

  /** Past the provenance's check of a drop (travel-part.ts): `back` asks the way back, `drop` ends the travel at once. */
  end(req: Req): Answer {
    const t = this.live.get(req.travel as string);
    if (t === undefined) return this.holds(req.travel as string) ? { data: {} } : { error: "no such travel" };
    if (req.mode === "back") this.startBack(t);
    else void this.lose(t, "switch_off");
    return { data: {} };
  }

  private endFrom(t: Serving, req: Req): Answer {
    if (req.mode === "back") { this.startBack(t); return { data: {} }; }
    const reason = req.reason as string;
    const text = reason === "too_large" || reason === "failed" ? SERVING_TEXT.refused(reason, { mib: req.mib }) : null;
    void this.remove(t, "ended", text);
    return { data: {} };
  }

  private readyOut(t: Serving, req: Req): Answer {
    if (t.state === "asking") { t.state = "receiving"; this.persist(t); this.changed(t); }
    t.receiver.ready(req.seal as number, req.count as number);
    return { data: {} };
  }

  private noteBack(t: Serving, note: string): Answer {
    t.backNote = note;
    this.persist(t);
    if (t.state === "returning" && t.sender !== null) void this.sealBack(t, note);
    return { data: {} };
  }

  private partBack(t: Serving, req: Req): Answer {
    if (t.sender === null) return { error: "travel_part_missing", refusal: {} };
    const r = t.sender.part(req.seal as number, req.index as number);
    if ("code" in r) return { error: r.code, refusal: "seal" in r ? { seal: r.seal } : {} };
    return { data: { travel: t.travel, dir: "back", seal: req.seal, index: req.index, count: r.count, part: r.part } };
  }

  private importedBack(t: Serving, seal: number): Answer {
    if (t.sender?.imported(seal)) {
      this.o.log(`travel serving: the way back of the travel of the repo ${t.repo} is imported`);
      void this.remove(t, "ended", null);
    }
    return { data: {} };
  }

  // ------------------------------------------------------------------ the ends and the tick

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      for (const e of [...this.ending.values()]) await this.finish(e.t, e.state);
      await this.ends();
      const now = this.o.clock.now();
      for (const t of [...this.live.values()]) {
        if (t.removing) continue;
        if ((t.state === "receiving" || t.state === "live") && now >= t.nextRenew && !t.renewing) void this.renew(t);
        if (t.state === "live" && (t.wantBack || this.backDue(t, now))) this.startBack(t);
      }
    } finally { this.ticking = false; }
  }

  /** The service's stop: the incoming parts in memory are zeroed, the origins' pending writes go to their files, no tick runs after it. */
  stop(): void {
    this.stopped = true;
    for (const t of [...this.live.values(), ...[...this.ending.values()].map((e) => e.t)]) { t.receiver.close(); t.sender?.close(); }
    for (const p of this.origins.values()) p.flush();
    this.origins.clear();
    for (const k of this.payKeys.values()) k.close();
    this.payKeys.clear();
    this.cardWaits.clear();
  }

  /**
   * Each end that has passed: the Chrome stops first, then the folder goes and `gone` is sent. Read before any use and at
   * each tick; the uptime clock only tells a sleep (SLEEP_JUMP_MS).
   */
  private async ends(): Promise<void> {
    const cur = { now: this.o.clock.now(), uptime: this.o.clock.uptime() };
    if (this.lastClock !== null) {
      const slept = sleepJump(this.lastClock, cur);
      if (slept >= SLEEP_JUMP_MS) this.o.log(`travel serving: the Mac slept for ${Math.round(slept / 60_000)} min`);
    }
    this.lastClock = cur;
    if (this.live.size === 0) return;
    const boot = this.o.clock.boot();
    for (const t of [...this.live.values()]) {
      if (t.removing) continue;
      if (boot !== null && t.boot !== null && boot !== t.boot) { await this.lose(t, "reboot"); continue; }
      if (t.state === "returning" && t.backAt !== null) {
        if (cur.now >= t.backAt + DELETE_AFTER_MS) await this.remove(t, "ended", null);
      } else if (cur.now >= t.end) await this.lose(t, "end_passed");
    }
  }

  private backDue(t: Serving, now: number): boolean {
    if (now >= t.end - BACK_EARLY_MS) return true;
    if (this.o.requests?.running(t.travel) ?? false) return false;
    const idle = Math.min(this.o.idleMinutes(), t.originIdle ?? Infinity) * 60_000;
    return this.o.chromes.quietFor(t.travel) >= idle;
  }

  private async renew(t: Serving): Promise<void> {
    t.renewing = true;
    const s = this.o.clock.now();
    try {
      const o = await this.o.carrier.send(t.origin, "renew", { travel: t.travel, renewal: ++t.renewal });
      if (this.live.get(t.travel) !== t || t.removing) return;
      if (o.outcome === "ok") {
        t.end = s + LEASE_MS;
        t.nextRenew = s + RENEW_MS;
        this.persist(t);
        if (o.data.end === true) this.startBack(t);
      } else if (o.outcome === "refused" && o.code === "travel_ended") {
        await this.lose(t, "renewal_refused");
      }
    } catch (e) {
      this.o.log(`travel serving: a renewal failed (${errorName(e)})`);
    } finally { t.renewing = false; }
  }

  // ------------------------------------------------------------------ the way back

  private startBack(t: Serving): void {
    if (t.removing) return;
    if (t.state === "asking" || t.state === "receiving") { t.wantBack = true; return; }
    if (t.state !== "live") return;
    t.state = "returning";
    this.o.signIns(t.travel, null);
    t.wantBack = false;
    t.sender = this.makeSender(t);
    this.persist(t);
    this.changed(t);
    this.o.log(`travel serving: the way back of the travel of the repo ${t.repo} starts`);
    void this.runBack(t);
  }

  private async runBack(t: Serving): Promise<void> {
    try {
      // A payment request ends by its own rules first (before the press it stops, after it the act ends); then the Chrome stops.
      await this.o.requests?.idle(t.travel);
      if (t.removing) return;
      await this.stopChrome(t);
      if (t.backNote !== null && !t.removing) await this.sealBack(t, t.backNote);
    } catch (e) { this.o.log(`travel serving: the way back failed (${errorName(e)})`); }
  }

  private async sealBack(t: Serving, note: string): Promise<void> {
    const r = await t.sender!.note(note);
    if (r === "bad") this.o.log(`travel serving: the way back of the repo ${t.repo} could not be sealed`);
    else if (r === "sealed") this.changed(t);
  }

  private async exportBack(t: Serving): Promise<Buffer> {
    const why = await this.o.chromes.wake(t.travel, { quiet: true });
    if (why !== null) throw new Error("the Chrome of the travel did not start");
    try {
      const chrome = this.o.chromes.chrome(t.travel);
      if (chrome === null) throw new Error("the Chrome of the travel has no tab session");
      const r = await exportBundle({ chrome, repo: t.repo, origins: () => this.originsOf(t.travel).newest(), log: this.o.log });
      if ("mib" in r) throw new Error("the bundle is too large");
      return r.plain;
    } finally { await this.stopChrome(t); }
  }

  // ------------------------------------------------------------------ the way out's import

  private async importOut(t: Serving, plain: Buffer): Promise<void> {
    try {
      const why = await this.o.chromes.wake(t.travel, { quiet: true });
      if (why !== null) throw new Error("the Chrome of the travel did not start");
      const chrome = this.o.chromes.chrome(t.travel);
      if (chrome === null) throw new Error("the Chrome of the travel has no tab session");
      if (this.live.get(t.travel) !== t || t.removing) throw new Error("the travel ended");
      let idle: number | null = null;
      let list: Awaited<ReturnType<typeof importBundle>>;
      try {
        list = await importBundle({ plain, repo: t.repo, chrome, back: false, send: this.o.send, idle: (m) => { idle = m; },
          stored: (origins) => { if (this.live.get(t.travel) === t && !t.removing) this.originsOf(t.travel).seed(origins); }, log: this.o.log,
        });
      } finally { this.o.chromes.wrote(t.travel); }
      if (this.live.get(t.travel) !== t || t.removing) throw new Error("the travel ended");
      t.originIdle = idle;
      t.state = "live";
      this.persist(t);
      this.o.signIns(t.travel, list);
      this.o.log(`travel serving: the travel of the repo ${t.repo} is live`);
      this.changed(t);
      t.settle(null);
    } catch (e) {
      this.o.log(`travel serving: the import of the travel of the repo ${t.repo} failed (${errorName(e)})`);
      void this.lose(t, "failed", SERVING_TEXT.refused("failed"));
      throw e;
    }
  }

  // ------------------------------------------------------------------ the start of the service

  /**
   * At the service's start: each Chrome on a travel folder stops; a folder whose end is ahead on the same boot stays (with no
   * sign-ins); each other goes, and its `gone` (`reboot`, `end_passed`) is sent after travel_key.
   */
  async restore(): Promise<void> {
    const root = join(this.o.state, TRAVEL_DIR);
    let names: string[];
    try { names = readdirSync(root).sort(); } catch { return; }
    const now = this.o.clock.now(), boot = this.o.clock.boot();
    for (const name of names) {
      if (!isTravelKey(name)) continue;
      const dir = join(root, name);
      let folder = false;
      try { folder = lstatSync(dir).isDirectory(); } catch { continue; }
      if (!folder) { this.removeFile(dir); continue; }
      try { await this.o.chromes.stop(name); } catch (e) {
        this.o.log(`travel serving: a Chrome on a travel folder did not stop (${errorName(e)}); the folder stays`);
        continue;
      }
      const lease = this.readLease(name);
      if (lease === null) { this.o.log("travel serving: a travel folder holds no lease; it goes"); this.removeFile(dir); continue; }
      const reboot = lease.boot !== boot;
      const passed = lease.state === "returning" && lease.back_at_ms !== null ? now >= lease.back_at_ms + DELETE_AFTER_MS : now >= lease.end_ms;
      if (reboot || passed) {
        this.removeFile(dir);
        this.owed.push({ box: lease.origin, travel: name, reason: reboot ? "reboot" : "end_passed" });
        continue;
      }
      this.adopt(lease, now);
    }
  }

  private adopt(lease: ServingLease, now: number): void {
    let settle!: (a: Asked) => void;
    const ready = new Promise<Asked>((r) => { settle = r; });
    const t = this.build({
      travel: lease.travel, origin: lease.origin, repo: lease.repo, peer: lease.peer_key, scopes: new Set(lease.scopes),
      state: lease.state === "receiving" ? "asking" : lease.state, end: lease.end_ms, boot: lease.boot, originIdle: lease.origin_idle_minutes,
      backAt: lease.back_at_ms, backNote: lease.back_note, ready, settle,
    });
    t.nextRenew = now;
    if (t.state === "returning") {
      t.sender = this.makeSender(t);
      t.reseal = !t.sender.restore() && t.backNote !== null;
    }
    if (t.state === "live") settle(null);
    this.live.set(t.travel, t);
    this.o.log(`travel serving: the travel of the repo ${t.repo} is kept (${t.state})`);
    this.changed(t);
    this.o.scopesChanged?.();
  }

  // ------------------------------------------------------------------ the end of a travel

  private async lose(t: Serving, reason: "end_passed" | "reboot" | "renewal_refused" | "switch_off" | "failed", text: string | null = null): Promise<void> {
    if (t.removing) return;
    this.o.log(`travel serving: the travel of the repo ${t.repo} is lost (${reason})`);
    await this.remove(t, "lost", text, reason);
  }

  /** `text`: the scopes' next call gets it once. `gone`: sent after the first try of the removal, whatever its result. */
  private async remove(t: Serving, state: "ended" | "lost", text: string | null, gone: string | null = null): Promise<void> {
    if (t.removing) return;
    t.removing = true;
    this.live.delete(t.travel);
    this.origins.get(t.travel)?.discard();
    this.origins.delete(t.travel);
    this.payKeys.get(t.travel)?.close();
    this.payKeys.delete(t.travel);
    for (const [id, w] of [...this.cardWaits]) if (w.travel === t.travel) this.cardWaits.delete(id);
    t.receiver.close();
    t.sender?.close();
    if (text !== null) for (const s of t.scopes) this.texts.set(s, text);
    t.settle(refuse(text ?? SERVING_TEXT.refused("failed")));
    this.o.signIns(t.travel, null);
    await this.finish(t, state);
    if (gone !== null) this.sendGone(t.origin, t.travel, gone);
  }

  /** The Chrome stops first; a folder never goes under a Chrome that may run. A step that fails is tried again at each tick. */
  private async finish(t: Serving, state: "ended" | "lost"): Promise<void> {
    if (!(await this.stopChrome(t, { folderGoes: true })) || !this.removeFile(join(this.o.state, TRAVEL_DIR, t.travel))) {
      this.ending.set(t.travel, { t, state });
      return;
    }
    this.ending.delete(t.travel);
    try { this.o.forgotten?.(t.travel); } catch (e) { this.o.log(`travel serving: the end of a travel's part failed (${errorName(e)})`); }
    const d: Done = { travel: t.travel, box: t.origin, repo: t.repo, scopes: [...t.scopes], state, at: isoOf(this.wall()) };
    this.done.set(t.repo, d);
    this.o.emit(this.doneRow(d));
  }

  private sendGone(box: string, travel: string, reason: string): void {
    void this.o.carrier.until(() => this.o.carrier.send(box, "gone", { travel, reason }), DELETE_AFTER_MS)
      .then((o) => { if (o.outcome !== "ok") this.o.log(`travel serving: gone (${reason}): ${o.outcome}`); })
      .catch((e) => this.o.log(`travel serving: gone failed (${errorName(e)})`));
  }

  private removeFile(path: string): boolean {
    // rmSync removes a link as a link and never follows it.
    try { rmSync(path, { recursive: true, force: true }); return true; } catch (e) {
      this.o.log(`travel serving: a travel folder cannot be removed (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`);
      return false;
    }
  }

  // ------------------------------------------------------------------ the Chrome, the flow, the file and the rows

  private hold(t: Serving): void {
    const pid = this.o.chromes.pid(t.travel);
    if (pid !== null) this.o.keepAwake.hold(t.travel, pid);
  }

  private async stopChrome(t: Serving, o: { folderGoes?: boolean } = {}): Promise<boolean> {
    this.o.keepAwake.release(t.travel);
    try { await this.o.chromes.stop(t.travel, o); return true; } catch (e) {
      this.o.log(`travel serving: the Chrome of a travel did not stop (${errorName(e)})`);
      return false;
    }
  }

  private bootNow(): string | null {
    try { return this.o.clock.boot(); } catch { return null; }
  }

  private build(f: Pick<Serving, "travel" | "origin" | "repo" | "peer" | "scopes" | "state" | "end" | "boot" | "originIdle" | "backAt" | "backNote" | "ready" | "settle">): Serving {
    const t: Serving = { ...f, nextRenew: 0, renewal: 0, renewing: false, wantBack: false, reseal: false, removing: false, sender: null, receiver: null as unknown as Receiver };
    t.receiver = new Receiver({
      ...this.flow(t), dir: "out", binding: () => this.binding(t, "out"), pay: () => this.payKeys.get(t.travel)?.pub() ?? null,
      send: (kind, body) => this.o.carrier.send(t.origin, kind, body), take: (plain) => this.importOut(t, plain),
    });
    return t;
  }

  private makeSender(t: Serving): Sender {
    return new Sender({
      ...this.flow(t), dir: "back", binding: () => this.binding(t, "back"), folder: travelPaths(this.o.state, t.travel, this.o.linkSocket).parts,
      send: (kind, body) => {
        if (kind === "ready" && t.backAt === null) { t.backAt = this.o.clock.now(); this.persist(t); }
        return this.o.carrier.send(t.origin, kind, body);
      },
      plain: () => this.exportBack(t),
    });
  }

  private flow(t: Serving) {
    return {
      me: () => this.o.key.me(), peer: Buffer.from(t.peer, "base64"), log: this.o.log,
      alive: () => this.live.get(t.travel) === t && !t.removing,
      until: (f: () => Promise<Outcome>) => this.o.carrier.until(f, Math.max(0, Math.max(t.end, (t.backAt ?? 0) + DELETE_AFTER_MS) - this.o.clock.now())),
    };
  }

  private binding(t: Serving, dir: "out" | "back"): Binding {
    const me = this.o.key.me();
    if (me === null) throw new Error("no travel key");
    return { travel: t.travel, dir, repo: t.repo, origin: Buffer.from(t.peer, "base64"), serving: me.pub };
  }

  private leaseOf(t: Serving): ServingLease {
    return {
      v: 1, travel: t.travel, origin: t.origin, repo: t.repo, peer_key: t.peer, scopes: [...t.scopes], state: t.state as ServingLease["state"],
      end_ms: t.end, boot: t.boot, origin_idle_minutes: t.originIdle, back_at_ms: t.backAt, back_note: t.backNote,
    };
  }

  private writeLease(t: Serving): void {
    const file = join(this.o.state, TRAVEL_DIR, t.travel, LEASE_FILE), tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.leaseOf(t)), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  }

  private persist(t: Serving): void {
    if (t.removing) return;
    try { this.writeLease(t); } catch (e) { this.o.log(`travel serving: the lease file of a travel cannot be written (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`); }
  }

  private readLease(travel: string): ServingLease | null {
    const file = join(this.o.state, TRAVEL_DIR, travel, LEASE_FILE);
    try {
      if (!lstatSync(file).isFile()) return null;
      const lease = shape(JSON.parse(readFileSync(file, "utf8")));
      return lease !== null && lease.travel === travel ? lease : null;
    } catch { return null; }
  }

  private rowOf(t: Serving): TravelRow {
    const p = t.state === "returning" || t.state === "live" ? { done: 0, all: 0 } : t.receiver.progress();
    return { travel: t.travel, role: "serving", box: t.origin, repo: t.repo, scopes: [...t.scopes], state: t.state, parts: p, back_by_ms: null, since: null, at: isoOf(this.wall()) };
  }

  private doneRow(d: Done): TravelRow {
    return { travel: d.travel, role: "serving", box: d.box, repo: d.repo, scopes: d.scopes, state: d.state, parts: { done: 0, all: 0 }, back_by_ms: null, since: null, at: d.at };
  }

  private changed(t: Serving): void {
    try { this.o.emit(this.rowOf(t)); } catch (e) { this.o.log(`travel serving: an event could not be sent (${errorName(e)})`); }
  }
}

function shape(x: unknown): ServingLease | null {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return null;
  const f = x as Record<string, unknown>;
  if (Object.keys(f).sort().join() !== "back_at_ms,back_note,boot,end_ms,origin,origin_idle_minutes,peer_key,repo,scopes,state,travel,v" || f.v !== 1) return null;
  if (!isTravelKey(f.travel) || !travelFieldFits("box", f.origin) || !travelFieldFits("repo", f.repo) || !isKey32(f.peer_key)) return null;
  if (!Array.isArray(f.scopes) || !f.scopes.every((s) => typeof s === "string") || !["asking", "receiving", "live", "returning"].includes(f.state as string)) return null;
  if (!Number.isFinite(f.end_ms) || (f.boot !== null && typeof f.boot !== "string")) return null;
  if (f.origin_idle_minutes !== null && !Number.isFinite(f.origin_idle_minutes)) return null;
  if (f.back_at_ms !== null && !Number.isFinite(f.back_at_ms)) return null;
  if (f.back_note !== null && typeof f.back_note !== "string") return null;
  return f as unknown as ServingLease;
}
