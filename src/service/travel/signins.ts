// The sign-ins of one travel on the serving box (C12, the travel; the Mac profiles design, 6.12): the travel's granted
// records with their values, in memory only, in buffers that `clear()` zeroes at every end of the travel. The sign-in act and
// type_secret of the travel's scopes read them through the store's two interfaces; this box's own store is never reached.

import type { ActStore } from "../signins/act.ts";
import type { RecordFields } from "../signins/seal.ts";
import { FAILED_RESULTS, granted, HOUR_LIMIT, HOUR_MS, IN_A_ROW, type StoreState } from "../signins/store.ts";
import type { TypeStore } from "../signins/type-secret.ts";
import type { TravelledSignIn } from "./bundle.ts";
import { SERVING_TEXT } from "./texts.ts";

type Held = { fields: RecordFields; username: Buffer; password: Buffer };
type Count = { fails: number; stopped: boolean; hour: number[] };

export class TravelSignIns implements ActStore, TypeStore {
  private readonly repo: string;
  private readonly protects: () => boolean;
  private readonly now: () => Date;
  private held: Held[] | null;
  private readonly counts = new Map<string, Count>();

  /** `records: null`: the sign-ins that this box lost when its service restarted. A record's strings go to empty once copied. */
  constructor(o: { repo: string; records: TravelledSignIn[] | null; protects: () => boolean; now?: () => Date }) {
    this.repo = o.repo;
    this.protects = o.protects;
    this.now = o.now ?? (() => new Date());
    this.held = o.records === null ? null : o.records.map((r) => {
      const h = { fields: r.fields, username: Buffer.from(r.username, "utf8"), password: Buffer.from(r.password, "utf8") };
      r.username = ""; r.password = "";
      return h;
    });
  }

  /** The text of a call after a restart, or null while the travel holds its sign-ins. */
  lost(): string | null { return this.held === null ? SERVING_TEXT.signInsLost : null; }

  state(): StoreState {
    if (this.held === null) return "locked";
    if (!this.protects()) return "locked";
    return this.approved().length === 0 ? "none" : "open";
  }

  /** The records granted to the travel's repo; a name that two records share breaks both, as the store does. */
  private approved(): Held[] {
    const all = (this.held ?? []).filter((h) => h.fields.approved && granted(h.fields, this.repo));
    const count = new Map<string, number>();
    for (const h of all) count.set(h.fields.name, (count.get(h.fields.name) ?? 0) + 1);
    return all.filter((h) => count.get(h.fields.name) === 1);
  }

  named(name: string): { fields: RecordFields; file: Record<string, unknown> } | null {
    const h = this.approved().find((x) => x.fields.name === name);
    return h ? { fields: h.fields, file: { id: h.fields.id } } : null;
  }

  usable(): RecordFields[] { return this.approved().map((h) => h.fields); }

  /** The travel's records are the sealed set already. */
  opened(r: RecordFields): boolean { return this.approved().some((h) => h.fields.id === r.id); }

  openForUse(x: Record<string, unknown>): { username: Buffer; password: Buffer } | { refused: "locked" | "cannot_open" } {
    if (this.state() === "locked" || this.held === null) return { refused: "locked" };
    const h = this.approved().find((y) => y.fields.id === x.id);
    if (!h) return { refused: "cannot_open" };
    return { username: Buffer.from(h.username), password: Buffer.from(h.password) };
  }

  limit(id: string): "stopped" | "hour_limit" | null {
    const c = this.counts.get(id);
    if (!c) return null;
    if (c.stopped) return "stopped";
    const t = this.now().getTime();
    return c.hour.filter((x) => t - x < HOUR_MS).length >= HOUR_LIMIT ? "hour_limit" : null;
  }

  private count(id: string): Count {
    const c = this.counts.get(id) ?? { fails: 0, stopped: false, hour: [] };
    this.counts.set(id, c);
    return c;
  }

  actStarted(id: string): void { this.count(id).hour.push(this.now().getTime()); }

  typed(id: string): void { this.count(id).hour.push(this.now().getTime()); }

  actEnded(id: string, result: string): boolean {
    const c = this.count(id);
    if (result === "signed_in") { c.fails = 0; return false; }
    if (!FAILED_RESULTS.has(result)) return false;
    c.fails++;
    if (c.fails >= IN_A_ROW && !c.stopped) { c.stopped = true; return true; }
    return false;
  }

  /** The travel's end, on every end path: each value's buffer goes to zeros, the records and the hour's counts go. */
  clear(): void {
    for (const h of this.held ?? []) { h.username.fill(0); h.password.fill(0); }
    this.held = null;
    this.counts.clear();
  }
}

/** The travels' sign-ins of one service: one set for each travel, made at the way out's import, gone at the travel's end. */
export class TravelSignInBook {
  private readonly sets = new Map<string, TravelSignIns>();
  private readonly o: { protects: () => boolean; now?: () => Date };

  constructor(o: { protects: () => boolean; now?: () => Date }) { this.o = o; }

  /** The serving box's `signIns` hook: a list is the travel's new set, null is its end. */
  hook(travel: string, repo: string | null, list: TravelledSignIn[] | null): void {
    this.sets.get(travel)?.clear();
    this.sets.delete(travel);
    if (list !== null && repo !== null) this.sets.set(travel, new TravelSignIns({ repo, records: list, ...this.o }));
  }

  /** The travel's set; a travel with none (its service restarted) gets the lost set, which no call opens. */
  of(travel: string, repo: string): TravelSignIns {
    return this.sets.get(travel) ?? new TravelSignIns({ repo, records: null, ...this.o });
  }

  has(travel: string): boolean { return this.sets.has(travel); }

  /** The store that a travel's act and type_secret hold: each call reads the travel's set of that moment. */
  storeOf(travel: string, repoOf: () => string | null): ActStore & TypeStore {
    const cur = () => this.of(travel, repoOf() ?? "");
    return {
      state: () => cur().state(), lost: () => cur().lost(), named: (n) => cur().named(n), usable: () => cur().usable(), opened: (r) => cur().opened(r),
      openForUse: (x) => cur().openForUse(x), limit: (id) => cur().limit(id), actStarted: (id) => cur().actStarted(id), actEnded: (id, r) => cur().actEnded(id, r),
      typed: (id) => cur().typed(id),
    };
  }
}
