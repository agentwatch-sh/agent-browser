// The lease at the origin (the Mac profiles design, 6.6 and 6.9; C12, the travel: "The lease at the origin"). A repo
// profile that travels to a Mac is away: `<profile>/travel.json` (0600) is the truth, its Chrome starts for no use and no
// seed, and the sealed parts of the way out wait in `travel-out/` until `imported`. The way back's bundle is imported
// into the profile in a quiet Chrome (no event, no share of the cap), and a loss leaves the profile as it left.
//
// Each box counts the lease on its own clock (`clock`), never the wall clock, which only gives the displays.
// No log line holds a part, a key note, a travel's key, a cookie, a storage value or a sign-in value.

import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ERR, isKey32, isTravelKey, travelFieldFits, type Answer, type Req } from "../control.ts";
import { NO_REPO } from "../lists/hosts.ts";
import { isProgramKey, JOBS } from "../profiles/key.ts";
import type { Profiles } from "../profiles/registry.ts";
import { exportBundle, importBundle, type TravelChrome, type TravelledSignIn, type TravelSend } from "./bundle.ts";
import type { Outcome, TravelCarrier, TravelKind } from "./carrier.ts";
import { errorName } from "./common.ts";
import type { CardBuffers } from "../pay/request.ts";
import { sealCard, SealedRequests, zeroCard } from "./card-seal.ts";
import { Receiver, Sender } from "./flow.ts";
import type { TravelKey } from "./key.ts";
import type { TravelRole, TravelRow } from "./part.ts";
import type { Binding } from "./seal.ts";
import { hhmmUtc, ORIGIN_TEXT } from "./texts.ts";

/** C12: the lease lasts 30 min from the receipt of `start`, renewed every 5 min by the serving box. */
export const LEASE_MS = 1_800_000;
export const RENEW_MS = 300_000;
/** C12: `returning` lasts at most 10 min from the first `ready` back, also past the lease's end. */
export const RETURNING_MS = 600_000;
/** The service's tick: it reads an unreadable lease record again, and ends a lease whose end passed. */
export const TICK_MS = 15_000;
/** C11: the away 503's `Retry-After`. */
export const AWAY_RETRY_AFTER_S = 60;
export const TRAVEL_FILE = "travel.json";
export const OUT_FOLDER = "travel-out";
/** How long the resends of `imported` back go on after the import. */
const CONFIRM_MS = 60_000;

/** `sealed`: the public ids of the requests whose card was sealed, at most `SEALED_KEPT`, the oldest dropped first. */
/** `pay_key`: the public half of the serving box's pay key (C12, the pay key); no key when the Mac sent none. */
export type OriginLease = { v: 1; travel: string; box: string; peer_key: string; state: "away" | "returning"; out_seal: number; started_at: string; pay_key?: string; sealed?: string[] };

/**
 * What the origin's payment part reads of a lease (C12, the payment kinds): the box that the repo is away to, its key, whether
 * the lease is `away` (not `returning`) and the pay key that it pinned.
 */
export type PayLease = { travel: string; box: string; repo: string; away: boolean; payKey: Buffer | null };
/** The origin's answer to `pay_ask` and `pay_done` (pay/origin-pay.ts); the lease's own checks came first in `take`. */
export interface OriginPayPort {
  ask(lease: PayLease, req: Req): Answer | Promise<Answer>;
  done(lease: PayLease, req: Req): Answer;
  /** The lease went back or ended: each request of the travel before its end gets its end. */
  leaseOver(travel: string): void;
  /** A request of the travel is still held (one after its card outlives the lease until its Unknown timer). */
  holdsTravel(travel: string): boolean;
  /** A `pay_done` of a held request whose lease is gone: its answer, or null when no such request is held. */
  lateDone(req: Req): Answer | null;
}

export type OriginOptions = {
  profiles: Profiles;
  /** The key of the profile of a session's scope, or null. */
  profileOf: (scope: string) => string | null;
  /** `<state>/profiles/<key>`. */
  dir: (key: string) => string;
  key: TravelKey;
  carrier: Pick<TravelCarrier, "send" | "until">;
  /** The tab session and receiver port of the profile's Chrome, which runs (a quiet wake), or null. */
  chrome: (key: string) => TravelChrome | null;
  origins: (key: string) => string[];
  signIns: (key: string) => TravelledSignIn[] | "locked";
  send: TravelSend;
  /** The last config's `control`. */
  control: () => boolean;
  /** The origin's `idle_stop_minutes`: it rides in the sealed bundle (C12). */
  idleMinutes: () => number;
  /** The origin's payment part (pay/origin-pay.ts), read at each use: it exists only with the card side. */
  pay?: () => OriginPayPort | null;
  /** The event `travel` at each change of a row. */
  emit: (row: TravelRow) => void;
  /** Each import's domain and its count of cookies set (a profile's `cookie_loss` record). */
  imported?: (key: string, domain: string, cookiesSet: number) => void;
  log: (line: string) => void;
  clock?: () => number;
  wall?: () => number;
  random?: (n: number) => Buffer;
};

type Failure = { code: "too_large"; mib: number } | { code: "failed" };
type Live = {
  key: string;
  lease: OriginLease;
  /** On `clock`: the lease's end, and the end of `returning`. */
  end: number;
  returningEnd: number | null;
  /** The end of the resends of this travel's last message (on `clock`). */
  until: number;
  /** `travel_end` back came: each `renew` answers `end: true`. */
  taking: boolean;
  /** The way out's import is confirmed: the back note may go. */
  outConfirmed: boolean;
  failure: Failure | null;
  notes: string[];
  sender: Sender;
  receiver: Receiver;
  /** The quiet jobs (an export, an import) that run now: a lift waits for them, so no local use joins their Chrome. */
  working: number;
  /** The lease is over but its lift waits (a job runs, or the file cannot be removed): the profile stays held. */
  pending: { state: "ended" | "lost"; announce: boolean } | null;
  /** The way back's import finished: a loss that came during it became a normal end. */
  imported: boolean;
  /** The record was damaged: the loss gets the damaged-record sentence. */
  damaged: boolean;
  /** The record could not be read (not ENOENT): the profile stays held and each tick reads it again. */
  unreadable: boolean;
};
type Done = { travel: string; box: string; key: string; state: "ended" | "lost"; since: string; at: string; parts: { done: number; all: number }; backByMs: number; notes: string[]; damaged: boolean };

const ZERO32 = Buffer.alloc(32);
const isoOf = (ms: number) => new Date(ms).toISOString();
const unknownTravel: Answer = { error: "travel_unknown", refusal: {} };
const endedTravel: Answer = { error: "travel_ended", refusal: {} };
const SEALED_KEPT = 256;
const noFile = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "ENOENT";

export class OriginTravels implements TravelRole {
  private readonly o: OriginOptions;
  private readonly clock: () => number;
  private readonly wall: () => number;
  private readonly random: (n: number) => Buffer;
  private readonly live = new Map<string, Live>();
  /** The last ended or lost travel of each profile, until the profile's next travel. */
  private readonly done = new Map<string, Done>();
  /** The profiles whose unreadable record was logged: one line for each run of failed reads. */
  private readonly unreadLogged = new Set<string>();
  /** The requests whose card was sealed (the card's seal): one seal for each request. */
  private readonly sealed = new SealedRequests();

  constructor(o: OriginOptions) {
    this.o = o;
    this.clock = o.clock ?? (() => performance.now());
    this.wall = o.wall ?? (() => Date.now());
    this.random = o.random ?? randomBytes;
  }

  // ------------------------------------------------------------------ the gate that the profile's part reads

  /** The box that holds the profile `key` away, and the end that the pane shows (ms since 1970); null: no lease. */
  away(key: string): { box: string; backByMs: number } | null {
    this.tick();
    const l = this.live.get(key);
    return l ? { box: l.lease.box, backByMs: this.backBy(l) } : null;
  }

  awayText(key: string): string | null {
    const a = this.away(key);
    return a ? ORIGIN_TEXT.away(a.box, hhmmUtc(a.backByMs)) : null;
  }

  /** The key of the travel that holds the profile away, or null. */
  travelOf(key: string): string | null { return this.live.get(key)?.lease.travel ?? null; }

  /** C12: whole ms since 1970. */
  private backBy(l: Live): number { return Math.round(this.wall() + (Math.max(l.end, l.returningEnd ?? 0) - this.clock())); }

  // ------------------------------------------------------------------ the role's door

  holds(travel: string): boolean { return this.find(travel) !== null; }

  /** A payment request of the travel outlives its lease: a `pay_done` of it still comes here. */
  holdsPay(travel: string): boolean { return this.o.pay?.()?.holdsTravel(travel) ?? false; }

  rows(): TravelRow[] {
    return [...[...this.live.values()].filter((l) => !l.unreadable), ...this.done.values()].sort((a, b) => a.key.localeCompare(b.key)).map((x) => ("lease" in x ? this.rowOf(x) : this.doneRow(x)));
  }

  /** The operator's sentences (C12): a loss, a locked store and each origin that did not travel. */
  notes(): string[] {
    const out: string[] = [];
    for (const key of [...new Set([...this.live.keys(), ...this.done.keys()])].sort()) {
      const d = this.done.get(key), l = this.live.get(key);
      if (d?.state === "lost") out.push(d.damaged ? ORIGIN_TEXT.damaged(d.key) : ORIGIN_TEXT.lost(d.key, d.box, hhmmUtc(Date.parse(d.since))));
      if (l?.unreadable) out.push(ORIGIN_TEXT.unreadable(key, TICK_MS / 1000));
      out.push(...(l?.notes ?? d?.notes ?? []));
    }
    return out;
  }

  /** After travel_key on each connection: a lease whose way out is confirmed sends a new back note (C12). */
  connected(): void {
    for (const l of this.live.values()) if (l.outConfirmed && !l.receiver.holdsKey()) void this.askBack(l);
  }

  take(req: Req): Answer | Promise<Answer> {
    this.tick();
    const kind = req.kind as TravelKind;
    if (kind === "start") return this.start(req);
    const found = this.find(req.travel as string);
    const refused = found === null || ("lease" in found ? found.lease.box : found.box) !== req.box ? unknownTravel
      : "state" in found && (found.state === "ended" || found.state === "lost") ? endedTravel
        : (found as Live).pending !== null ? endedTravel : null;
    if (refused !== null) return (kind === "pay_done" ? this.o.pay?.()?.lateDone(req) : null) ?? refused;
    const l = found as Live;
    switch (kind) {
      case "key": return req.dir !== "out" ? unknownTravel : l.lease.state === "away" ? this.noteOut(l, req.note as string) : { data: {} };
      case "part": return req.dir === "out" ? this.partOut(l, req) : unknownTravel;
      case "imported": return req.dir === "out" ? this.importedOut(l, req.seal as number) : unknownTravel;
      case "ready": return req.dir === "back" ? this.readyBack(l, req.seal as number, req.count as number) : unknownTravel;
      case "renew": return this.renew(l, req.renewal as number);
      case "gone": this.lose(l); return { data: {} };
      case "pay_ask": case "pay_done": return this.payKind(l, kind, req);
      default: return { error: ERR.bad };
    }
  }

  private payKind(l: Live, kind: "pay_ask" | "pay_done", req: Req): Answer | Promise<Answer> {
    const port = this.o.pay?.() ?? null;
    if (port === null) return { error: ERR.unsupported };
    const lease = this.payLease(l);
    return kind === "pay_ask" ? port.ask(lease, req) : port.done(lease, req);
  }

  private payLease(l: Live): PayLease {
    return { travel: l.lease.travel, box: l.lease.box, repo: l.key, away: l.lease.state === "away", payKey: this.payKeyOf(l.lease.travel) };
  }

  /** The lease of a travel as the payment part reads it, or null when no live lease holds that travel. */
  payFacts(travel: string): PayLease | null {
    const l = this.find(travel);
    return l === null || !("lease" in l) || l.pending !== null || l.unreadable ? null : this.payLease(l);
  }

  /** Past the provenance's check of a drop (travel-part.ts): `back` asks the way back, `drop` ends the lease at once. */
  end(req: Req): Answer {
    const found = this.find(req.travel as string);
    if (found === null) return { error: "no such travel" };
    if (!("lease" in found) || found.pending !== null) return { data: {} };
    const l = found;
    if (req.mode === "back") {
      l.taking = true;
      this.sendEnd(l, "back", reasonOf(req.why));
    } else {
      this.lift(l, "ended");
      this.sendEnd(l, "drop", "discard");
    }
    return { data: {} };
  }

  // ------------------------------------------------------------------ the lease

  private start(req: Req): Answer {
    const refuse = (reason: string, more: Record<string, unknown> = {}): Answer => ({ error: "travel_refused", refusal: { reason, ...more } });
    const box = req.box as string;
    const peer = req.peer_key as string;
    const key = this.o.profileOf(req.session as string);
    // C12, the programs: no travel takes a program's profile.
    if (key === null || key === NO_REPO || key === JOBS || isProgramKey(key)) return refuse("no_session");
    if (!this.o.control()) return refuse("stopped");
    if (this.o.key.me() === null) return refuse("key_damaged");
    const had = this.live.get(key);
    if (had) {
      if (had.lease.box !== box || had.lease.state !== "away") return refuse("away", { box: had.lease.box, back_by_ms: this.backBy(had) });
      if (had.lease.peer_key !== peer) return refuse("key_changed");
      return { data: { travel: had.lease.travel, repo: key, joined: true } };
    }
    // No await from this use check to the write of the lease: a wake of the profile either began (its start is a use) or
    // finds the lease at the part's gate.
    if (this.o.profiles.of(key).inUse()) return refuse("in_use");
    const lease: OriginLease = { v: 1, travel: `t-${this.random(8).toString("hex")}`, box, peer_key: peer, state: "away", out_seal: 0, started_at: isoOf(this.wall()) };
    try { this.writeLease(key, lease); } catch (e) {
      this.o.log(`travel origin: the lease of the profile ${key} could not be written (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`);
      return refuse("stopped");
    }
    const l = this.build(key, lease);
    this.live.set(key, l);
    this.done.delete(key);
    this.o.log(`travel origin: the profile ${key} is away`);
    this.changed(l);
    void this.o.profiles.of(key).stopFor("idle");
    return { data: { travel: lease.travel, repo: key, joined: false } };
  }

  /** The service's start: each lease on disk holds its profile away for a whole lease from now (C12). */
  restore(): void {
    for (const key of this.o.profiles.keys()) this.adopt(key);
  }

  private adopt(key: string): void {
    let lease: OriginLease | null | "damaged";
    try { lease = this.readLease(key); } catch (e) {
      // Fail closed: a lease may exist, so the profile stays held, and each tick reads the record again.
      if (!this.unreadLogged.has(key)) {
        this.unreadLogged.add(key);
        this.o.log(`travel origin: the file ${TRAVEL_FILE} of the profile ${key} cannot be read (${(e as NodeJS.ErrnoException).code ?? errorName(e)}); the profile stays held and the service reads it again`);
      }
      const l = this.build(key, this.placeholder());
      l.unreadable = true;
      this.live.set(key, l);
      this.o.profiles.of(key);
      return;
    }
    this.unreadLogged.delete(key);
    if (lease === null) { this.sweepOut(key); return; }
    if (lease === "damaged") {
      this.o.log(`travel origin: the file ${TRAVEL_FILE} of the profile ${key} is damaged; it counts as a loss`);
      const l = this.build(key, this.placeholder());
      l.damaged = true;
      this.live.set(key, l);
      this.done.delete(key);
      this.o.profiles.of(key);
      this.lose(l);
      return;
    }
    const l = this.build(key, lease);
    this.sealed.load(lease.travel, lease.sealed ?? []);
    if (lease.state === "returning") { l.returningEnd = this.clock() + RETURNING_MS; l.until = l.returningEnd; }
    const kept = l.sender.restore();
    l.outConfirmed = lease.out_seal > 0 && !kept;
    this.live.set(key, l);
    this.done.delete(key);
    this.o.profiles.of(key);
    this.o.log(`travel origin: the profile ${key} is still away (${lease.state})`);
    this.changed(l);
  }

  /** A crash between the removal of `travel.json` and of `travel-out` leaves sealed parts that no lease owns. */
  private sweepOut(key: string): void {
    const folder = join(this.o.dir(key), OUT_FOLDER);
    try { lstatSync(folder); } catch { return; }
    // rmSync removes a link as a link and never follows it.
    try { rmSync(folder, { recursive: true, force: true }); this.o.log(`travel origin: ${OUT_FOLDER} of the profile ${key} had no lease; it is removed`); } catch (e) {
      this.o.log(`travel origin: ${OUT_FOLDER} of the profile ${key} cannot be removed (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`);
    }
  }

  /** The lease of a record that cannot be used: no box, no key; only its profile is known. */
  private placeholder(): OriginLease {
    return { v: 1, travel: `t-${this.random(8).toString("hex")}`, box: "unknown", peer_key: ZERO32.toString("base64"), state: "away", out_seal: 0, started_at: isoOf(this.wall()) };
  }

  /** Each lease whose end is past: a loss (no `ready` back by the end, no import in `returning`). */
  tick(): void {
    const now = this.clock();
    for (const l of [...this.live.values()]) {
      if (l.unreadable) { this.live.delete(l.key); this.adopt(l.key); continue; }
      if (l.pending !== null) { if (l.working === 0) this.lift(l, l.pending.state, true); continue; }
      if (l.lease.state === "away" ? now >= l.end : l.returningEnd !== null && now >= l.returningEnd) this.lose(l);
    }
  }

  private renew(l: Live, renewal: number): Answer {
    if (l.lease.state === "away") l.end = Math.max(l.end, this.clock() + LEASE_MS);
    l.until = Math.max(l.until, l.end);
    return { data: { renewal, end: l.taking || l.lease.state === "returning" } };
  }

  private build(key: string, lease: OriginLease): Live {
    const peer = Buffer.from(lease.peer_key, "base64");
    const binding = (dir: "out" | "back"): Binding => ({ travel: lease.travel, dir, repo: key, origin: this.o.key.me()?.pub ?? ZERO32, serving: peer });
    const now = this.clock();
    const l: Live = {
      key, lease, end: now + LEASE_MS, returningEnd: null, until: now + LEASE_MS, taking: false, outConfirmed: false, failure: null, notes: [],
      working: 0, pending: null, imported: false, damaged: false, unreadable: false,
      sender: null as unknown as Sender, receiver: null as unknown as Receiver,
    };
    const common = {
      me: () => this.o.key.me(), peer, log: this.o.log,
      alive: () => this.live.get(key) === l,
      until: (f: () => Promise<Outcome>) => this.o.carrier.until(f, Math.max(0, l.until - this.clock())),
    };
    l.sender = new Sender({
      ...common, dir: "out", binding: () => binding("out"), folder: join(this.o.dir(key), OUT_FOLDER), onNote: (pay) => this.pinPay(l, pay),
      send: (kind, body) => this.send(l, kind, body), plain: () => this.exportOut(l),
    });
    l.receiver = new Receiver({
      ...common, dir: "back", binding: () => binding("back"),
      send: (kind, body) => this.send(l, kind, body), take: (plain) => this.importBack(l, plain),
    });
    return l;
  }

  private send(l: Live, kind: TravelKind, body: Record<string, unknown>): Promise<Outcome> {
    const p = this.o.carrier.send(l.lease.box, kind, body);
    if (kind === "part") void p.then((o) => { if (o.outcome === "ok" && this.live.get(l.key) === l) this.changed(l); }, () => {});
    return p;
  }

  // ------------------------------------------------------------------ the way out

  private noteOut(l: Live, note: string): Answer {
    // C12: the answer is {} at once; the export and the sealing run after it.
    void l.sender.note(note).then(async (r) => {
      if (this.live.get(l.key) !== l) return;
      if (r === "sealed") { l.lease.out_seal = l.sender.seal(); this.persist(l); return; }
      if (r === "bad" && l.failure !== null) await this.failOut(l, l.failure);
    }).catch((e) => this.o.log(`travel origin: the way out of the profile ${l.key} failed (${errorName(e)})`));
    return { data: {} };
  }

  /** C12, the pay key: the newest note's key while the way out runs; after `imported` the travel takes no new one. */
  private pinPay(l: Live, pay: Buffer | null): void {
    if (l.outConfirmed || l.lease.state !== "away") return;
    if (pay === null) delete l.lease.pay_key; else l.lease.pay_key = pay.toString("base64");
  }

  /** The pay key's public half that the lease of `travel` pinned, or null (a lease that is not away holds none for a payment). */
  payKeyOf(travel: string): Buffer | null {
    const l = this.find(travel);
    if (l === null || !("lease" in l) || l.pending !== null || l.unreadable || l.lease.state !== "away" || l.lease.pay_key === undefined) return null;
    return Buffer.from(l.lease.pay_key, "base64");
  }

  /**
   * The card's seal for one request of the travel (C12): the origin's travel key to the pinned pay key. It fills `card`
   * with zeros before it returns or throws; it throws with no lease away, no pay key pinned, or a second seal of the request.
   */
  sealCard(travel: string, r: { request: string; origin: string; amount: string; currency: string; card: string; order: string }, card: CardBuffers): string {
    try {
      const pay = this.payKeyOf(travel), me = this.o.key.me(), l = this.find(travel);
      if (pay === null || me === null || l === null || !("lease" in l)) throw new Error("no pay key is pinned for the travel");
      const peer = Buffer.from(l.lease.peer_key, "base64");
      const sealed = sealCard(this.sealed, { travel, repo: l.key, request: r.request, origin: r.origin, amount: r.amount, currency: r.currency, card: r.card, order: r.order, originKey: me.pub, servingKey: peer }, card, me, pay);
      l.lease.sealed = [...(l.lease.sealed ?? []), r.request].slice(-SEALED_KEPT);
      try { this.writeLease(l.key, l.lease); } catch (e) { throw new Error(`the seal's record cannot be written (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`); }
      return sealed;
    } finally { zeroCard(card); }
  }

  private exportOut(l: Live): Promise<Buffer> { return this.work(l, () => this.exportNow(l)); }

  private async exportNow(l: Live): Promise<Buffer> {
    l.failure = null;
    try {
      const chrome = await this.quietChrome(l.key);
      const r = await exportBundle({
        chrome, repo: l.key, origins: () => this.o.origins(l.key), signIns: () => this.o.signIns(l.key), idleMinutes: this.o.idleMinutes(), log: this.o.log,
      });
      if ("mib" in r) { l.failure = { code: "too_large", mib: r.mib }; throw new Error("the bundle is too large"); }
      l.notes = [...(r.signIns === "locked" ? [ORIGIN_TEXT.locked(l.key, l.lease.box)] : []), ...r.tooLarge.map((origin) => ORIGIN_TEXT.tooLargeOrigin(l.key, l.lease.box, origin))];
      return r.plain;
    } catch (e) {
      l.failure ??= { code: "failed" };
      throw e;
    } finally { await this.release(l.key); }
  }

  /** C12: a bundle over 64 MiB or a failed export ends the travel with `end` drop; the profile is free at once. */
  private async failOut(l: Live, f: Failure): Promise<void> {
    this.o.log(`travel origin: the profile ${l.key} does not travel (${f.code})`);
    l.failure = null;
    this.lift(l, "ended");
    this.sendEnd(l, "drop", f.code, f.code === "too_large" ? { mib: f.mib } : {});
  }

  private partOut(l: Live, req: Req): Answer {
    const r = l.sender.part(req.seal as number, req.index as number);
    if ("code" in r) return { error: r.code, refusal: "seal" in r ? { seal: r.seal } : {} };
    return { data: { travel: l.lease.travel, dir: "out", seal: req.seal, index: req.index, count: r.count, part: r.part } };
  }

  private importedOut(l: Live, seal: number): Answer {
    if (l.sender.imported(seal)) {
      l.outConfirmed = true;
      this.o.log(`travel origin: the way out of the profile ${l.key} is imported`);
      void this.askBack(l);
    }
    return { data: {} };
  }

  // ------------------------------------------------------------------ the way back

  private async askBack(l: Live): Promise<void> {
    if (this.live.get(l.key) !== l) return;
    try { await l.receiver.ask(); } catch (e) { this.o.log(`travel origin: no back note for the profile ${l.key} (${errorName(e)})`); }
  }

  private readyBack(l: Live, seal: number, count: number): Answer {
    if (l.lease.state === "away") {
      l.lease.state = "returning";
      l.returningEnd = this.clock() + RETURNING_MS;
      l.until = Math.max(l.until, l.returningEnd);
      this.persist(l);
      this.o.log(`travel origin: the profile ${l.key} is returning`);
      this.changed(l);
      this.payOver(l.lease.travel);
    }
    l.receiver.ready(seal, count);
    return { data: {} };
  }

  private async importBack(l: Live, plain: Buffer): Promise<void> {
    await this.work(l, () => this.importNow(l, plain));
    if (!l.imported) return;
    // `imported` back goes in the receiver's own turn; then the row says `ended`.
    const d = this.done.get(l.key);
    if (d !== undefined && d.travel === l.lease.travel) void l.receiver.finished().then(() => this.announce(d));
  }

  /** A quiet job: a lift of the lease waits until it ends and its Chrome has stopped. */
  private async work<T>(l: Live, f: () => Promise<T>): Promise<T> {
    l.working++;
    try { return await f(); } finally {
      l.working--;
      if (l.working === 0 && l.pending !== null && this.live.get(l.key) === l) this.lift(l, l.pending.state, l.pending.announce);
    }
  }

  private async importNow(l: Live, plain: Buffer): Promise<void> {
    try {
      const chrome = await this.quietChrome(l.key);
      // A loss that came while the Chrome started: nothing of that bundle comes in.
      if (this.live.get(l.key) !== l) throw new Error("the lease ended");
      try {
        await importBundle({
          plain, repo: l.key, chrome, back: true, send: this.o.send, log: this.o.log,
          ...(this.o.imported ? { imported: (domain: string, set: number) => this.o.imported!(l.key, domain, set) } : {}),
        });
      } finally { this.o.profiles.wrote(l.key); }
    } catch (e) {
      this.o.log(`travel origin: the import of the profile ${l.key} failed (${errorName(e)})`);
      // C12: a failed import asks for a new note, within `returning`; the receiver gives its failure first.
      void l.receiver.finished().then(() => this.askBack(l));
      throw e;
    } finally { await this.release(l.key); }
    if (this.live.get(l.key) !== l) return;
    l.until = Math.max(l.until, this.clock() + CONFIRM_MS);
    // The state came back: a loss that came during the import (the end of returning, a gone) ends as a normal end. A drop of
    // the operator keeps its own rule (discard). The lift runs when the job's Chrome has stopped (work).
    if (l.pending === null || l.pending.state === "lost") { l.pending = { state: "ended", announce: false }; l.imported = true; }
  }

  // ------------------------------------------------------------------ the end

  private lose(l: Live): void {
    if (this.live.get(l.key) !== l || l.pending !== null) return;
    l.receiver.close();
    this.o.log(`travel origin: the state of the profile ${l.key} did not come back; the profile is used as it left`);
    this.lift(l, "lost");
  }

  /**
   * The lease is over: the profile's file and `travel-out` go and the part's gate opens. `announce: false` leaves the row's
   * event to the caller. Gives the new record of the profile's last travel, or null when the lease was already over.
   */
  private lift(l: Live, state: "ended" | "lost", announce = true): Done | null {
    if (this.live.get(l.key) !== l) return null;
    // The sender first: a seal that waits for its export stores no part after the folder goes.
    l.sender.close();
    // A job that runs keeps the gate; its end lifts (work). So does a record that cannot be removed: the next tick tries again.
    if (l.working > 0) { l.pending ??= { state, announce }; return null; }
    try {
      const file = join(this.o.dir(l.key), TRAVEL_FILE);
      // A damaged record may be no file (a link or a folder): rmSync removes a link and not its target.
      if (l.damaged) rmSync(file, { recursive: true, force: true }); else unlinkSync(file);
    } catch (e) {
      if (!noFile(e)) {
        this.o.log(`travel origin: the lease file of the profile ${l.key} cannot be removed (${(e as NodeJS.ErrnoException).code ?? errorName(e)}); the profile stays held and the service tries again`);
        l.pending ??= { state, announce };
        return null;
      }
    }
    this.live.delete(l.key);
    this.sealed.forget(l.lease.travel);
    this.payOver(l.lease.travel);
    try { rmSync(join(this.o.dir(l.key), OUT_FOLDER), { recursive: true, force: true }); } catch (e) { this.o.log(`travel origin: travel-out of the profile ${l.key} cannot be removed (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`); }
    const parts = state === "ended" && l.lease.state === "returning" ? l.receiver.progress() : { done: 0, all: 0 };
    const d: Done = { travel: l.lease.travel, box: l.lease.box, key: l.key, state, since: l.lease.started_at, at: isoOf(this.wall()), parts, backByMs: this.backBy(l), notes: l.notes, damaged: l.damaged };
    this.done.set(l.key, d);
    l.pending = null;
    if (announce) this.announce(d);
    return d;
  }

  private payOver(travel: string): void {
    try { this.o.pay?.()?.leaseOver(travel); } catch (e) { this.o.log(`travel origin: the payment requests of a travel could not end (${errorName(e)})`); }
  }

  private announce(d: Done): void {
    this.emitRow({ ...this.doneRow(d), at: isoOf(this.wall()) });
  }

  /** C12: `end` goes to the serving box until the sender's deadline; the lease does not wait for it. */
  private sendEnd(l: Live, mode: "back" | "drop", reason: string, more: Record<string, unknown> = {}): void {
    const key = l.key, box = l.lease.box, travel = l.lease.travel;
    const left = Math.max(l.end - this.clock(), CONFIRM_MS);
    void this.o.carrier.until(() => this.o.carrier.send(box, "end", { travel, mode, reason, ...more }), left)
      .then((o) => { if (o.outcome !== "ok") this.o.log(`travel origin: end ${mode} of the profile ${key}: ${o.outcome}`); })
      .catch((e) => this.o.log(`travel origin: end ${mode} of the profile ${key} failed (${errorName(e)})`));
  }

  // ------------------------------------------------------------------ the Chrome, the file and the rows

  private async quietChrome(key: string): Promise<TravelChrome> {
    const why = await this.o.profiles.wake(key, { quiet: true });
    if (why !== null) throw new Error("the Chrome of the travel did not start");
    const chrome = this.o.chrome(key);
    if (chrome === null) throw new Error("the Chrome of the travel has no tab session");
    return chrome;
  }

  private async release(key: string): Promise<void> {
    await this.o.profiles.release(key).catch((e) => this.o.log(`travel origin: the quiet Chrome of the profile ${key} did not stop (${errorName(e)})`));
  }

  private find(travel: string): Live | Done | null {
    if (!isTravelKey(travel)) return null;
    for (const l of this.live.values()) if (!l.unreadable && l.lease.travel === travel) return l;
    for (const d of this.done.values()) if (d.travel === travel) return d;
    return null;
  }

  private writeLease(key: string, lease: OriginLease): void {
    const dir = this.o.dir(key), file = join(dir, TRAVEL_FILE), tmp = `${file}.tmp`;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(lease), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  }

  private persist(l: Live): void {
    try { this.writeLease(l.key, l.lease); } catch (e) { this.o.log(`travel origin: the lease file of the profile ${l.key} cannot be written (${(e as NodeJS.ErrnoException).code ?? errorName(e)})`); }
  }

  /** The lease on disk; null with none; "damaged" for a record that is no lease. A read error other than ENOENT throws. */
  private readLease(key: string): OriginLease | null | "damaged" {
    const file = join(this.o.dir(key), TRAVEL_FILE);
    let regular = false;
    try { regular = lstatSync(file).isFile(); } catch (e) { if (noFile(e)) return null; throw e; }
    if (!regular) return "damaged";
    let text: string;
    try { text = readFileSync(file, "utf8"); } catch (e) { if (noFile(e)) return null; throw e; }
    try { return shape(JSON.parse(text), (why) => this.o.log(`travel origin: the file ${TRAVEL_FILE} of the profile ${key} ${why}; the profile takes no payment`)) ?? "damaged"; } catch { return "damaged"; }
  }

  private rowOf(l: Live): TravelRow {
    const parts = l.lease.state === "returning" ? l.receiver.progress() : { done: 0, all: 0 };
    return { travel: l.lease.travel, role: "origin", box: l.lease.box, repo: l.key, state: l.lease.state, parts, back_by_ms: this.backBy(l), since: Date.parse(l.lease.started_at), at: isoOf(this.wall()) };
  }

  private doneRow(d: Done): TravelRow {
    return { travel: d.travel, role: "origin", box: d.box, repo: d.key, state: d.state, parts: { ...d.parts }, back_by_ms: d.backByMs, since: Date.parse(d.since), at: d.at };
  }

  private changed(l: Live): void { this.emitRow(this.rowOf(l)); }

  private emitRow(row: TravelRow): void {
    try { this.o.emit(row); } catch (e) { this.o.log(`travel origin: an event could not be sent (${errorName(e)})`); }
  }
}

/** C12: `end`'s reasons that the operator's ways give; the others are the serving box's. */
const reasonOf = (why: unknown): string => (why === "revoke" || why === "discard" ? why : "take_back");

function shape(x: unknown, dropped: (why: string) => void): OriginLease | null {
  if (x === null || typeof x !== "object" || Array.isArray(x)) return null;
  const f = { ...(x as Record<string, unknown>) };
  const keys = Object.keys(f).filter((k) => k !== "pay_key" && k !== "sealed").sort().join();
  if (keys !== "box,out_seal,peer_key,started_at,state,travel,v" || f.v !== 1) return null;
  if (!isTravelKey(f.travel) || !travelFieldFits("box", f.box) || !isKey32(f.peer_key)) return null;
  if (f.state !== "away" && f.state !== "returning") return null;
  if (!Number.isSafeInteger(f.out_seal) || (f.out_seal as number) < 0) return null;
  if (typeof f.started_at !== "string" || !Number.isFinite(Date.parse(f.started_at))) return null;
  // A field that serves only payments never costs the travel: a bad one reads as no pinned key.
  if ("pay_key" in f && !isKey32(f.pay_key)) { delete f.pay_key; dropped("holds a pay key that is no key"); }
  if ("sealed" in f && !(Array.isArray(f.sealed) && f.sealed.length <= SEALED_KEPT && f.sealed.every((i) => typeof i === "string" && i.length > 0 && i.length <= 64))) {
    delete f.sealed; delete f.pay_key; dropped("holds a list of sealed requests that is no list");
  }
  return f as unknown as OriginLease;
}
