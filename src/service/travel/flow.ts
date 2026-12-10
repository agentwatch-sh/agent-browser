// The flow of one direction of a travel (the Mac profiles design, 6.5; C12, the travel: the carrier's kinds `key`,
// `ready`, `part` and `imported`). The Sender seals a bundle for each new key note and answers the pulls; the Receiver
// asks with a key note and pulls the parts one at a time. Neither logs a part, a note, a key or a travel's key: only counts.

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { privateKeyOf, publicRaw, zero } from "../signins/seal.ts";
import type { Pair } from "./hpke.ts";
import type { Outcome, TravelKind } from "./carrier.ts";
import { TRAVEL_LIMITS, TRAVEL_REFUSAL } from "../control.ts";
import { COUNT_MAX, NOTE_MAX, openNoteKeys, openParts, PART_MAX, sealNote, sealParts, type Binding } from "./seal.ts";

export type Dir = "out" | "back";
type Send = (kind: TravelKind, body: Record<string, unknown>) => Promise<Outcome>;
/** The carrier's `until` bound to the sender's own deadline: it resends after `unreachable` and `busy`. */
type Until = (f: () => Promise<Outcome>) => Promise<Outcome>;
const once: Until = (f) => f();

const PART_FILE = /^(\d+)-(\d+)\.part$/;
const SEAL_FILE = "seal.json";
const isSeal = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= TRAVEL_LIMITS.seal;
/** A peer's code goes in a log line only when it is one of C12's. */
const shown = (o: Outcome): string => (o.outcome === "refused" ? ` ${Object.hasOwn(TRAVEL_REFUSAL, o.code) ? o.code : "another code"}` : "");
const isCount = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= COUNT_MAX;

export type PartAnswer = { part: string; count: number } | { code: "travel_seal_stale"; seal: number } | { code: "travel_part_missing" };

export type SenderOptions = {
  dir: Dir; binding: () => Binding; me: () => Pair | null; peer: Buffer;
  /** The way out's origin keeps its parts here (0600 in 0700) until `imported`; null keeps them in memory. */
  folder: string | null;
  plain: () => Promise<Buffer>;
  send: Send;
  until?: Until;
  alive: () => boolean;
  log: (line: string) => void;
  /** After each seal of a note: the pay key's public half that the note carried, or null (the origin pins it; C12, the pay key). */
  onNote?: (pay: Buffer | null) => void;
};
export type ReceiverOptions = {
  dir: Dir; binding: () => Binding; me: () => Pair | null; peer: Buffer;
  send: Send;
  until?: Until;
  /** The pay key's public half for the note of `out` (C12, the pay key), or null for none. */
  pay?: () => Buffer | null;
  take: (plain: Buffer) => Promise<void>;
  alive: () => boolean;
  log: (line: string) => void;
};

export class Sender {
  private readonly o: SenderOptions;
  private current = 0;
  private count = 0;
  private lastNote: string | null = null;
  /** The parts of the current seal when `folder` is null. */
  private mem: Buffer[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private readying: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(o: SenderOptions) { this.o = o; }

  /** After it no seal stores a part (a seal that waits for its export seals nothing); the parts on disk stay for the caller to remove. */
  close(): void { this.closed = true; }

  seal(): number { return this.current; }

  /** Resolves when every note's sealing and every `ready` that it started have ended (the tests wait on it). */
  async settled(): Promise<void> {
    for (;;) {
      const q = this.queue, r = this.readying;
      await q;
      await r;
      if (q === this.queue && r === this.readying) return;
    }
  }

  note(note: string): Promise<"sealed" | "same" | "bad"> {
    const run = this.queue.then(() => this.take(note));
    this.queue = run.catch(() => {});
    return run;
  }

  private async take(note: string): Promise<"sealed" | "same" | "bad"> {
    if (note === this.lastNote) return "same";
    const b = this.o.binding();
    const me = this.o.me();
    if (b.dir !== this.o.dir || me === null) { this.o.log("travel flow: a note cannot open: no key or another direction"); return "bad"; }
    let own: Buffer, pay: Buffer | null;
    try { ({ own, pay } = openNoteKeys(b, note, me, this.o.peer)); } catch { this.o.log("travel flow: a note did not open"); return "bad"; }
    let plain: Buffer | null = null;
    try {
      plain = await this.o.plain();
      if (this.closed) throw new Error("the sender is closed");
      const seal = this.current + 1;
      this.store(seal, sealParts(b, seal, plain, me, own), note);
      try { this.o.onNote?.(pay); } catch { this.o.log(`travel flow (${this.o.dir}): the pay key of a note could not be kept`); }
      this.o.log(`travel flow (${this.o.dir}): sealed ${this.count} parts, seal ${seal}`);
    } catch {
      this.o.log(`travel flow (${this.o.dir}): the bundle could not be sealed`);
      return "bad";
    } finally { zero(plain, own); }
    const seal = this.current, count = this.count;
    this.readying = this.ready(seal, count);
    return "sealed";
  }

  private async ready(seal: number, count: number): Promise<void> {
    const b = this.o.binding();
    const until = this.o.until ?? once;
    // A newer note makes this seal's `ready` pointless: its own `ready` goes instead.
    const o = await until(async () => (this.current === seal && this.o.alive()
      ? this.o.send("ready", { travel: b.travel, dir: this.o.dir, seal, count })
      : { outcome: "ok", data: {}, peer_key: null }));
    if (o.outcome !== "ok") this.o.log(`travel flow (${this.o.dir}): ready of seal ${seal}: ${o.outcome}`);
  }

  part(seal: number, index: number): PartAnswer {
    if (this.current === 0) return { code: "travel_part_missing" };
    if (seal !== this.current) return { code: "travel_seal_stale", seal: this.current };
    if (!Number.isInteger(index) || index < 0 || index >= this.count) return { code: "travel_part_missing" };
    let bytes: Buffer;
    if (this.o.folder === null) bytes = this.mem[index];
    else { try { bytes = readFileSync(join(this.o.folder, `${seal}-${index}.part`)); } catch { return { code: "travel_part_missing" }; } }
    return { part: bytes.toString("base64"), count: this.count };
  }

  /** True when `seal` is the current one: its parts go (and the folder with them). An old or newer seal changes nothing. */
  imported(seal: number): boolean {
    if (this.current === 0 || seal !== this.current || this.count === 0) return false;
    // lastNote stays: C12 says a repeat does no harm, so a repeated note after `imported` must not seal again.
    this.drop();
    return true;
  }

  /**
   * After a start of the service: the parts of `seal.json` in the folder answer the pulls again. A folder that cannot
   * be trusted loses its parts (they are sealed to an own key that no receiver holds any more).
   */
  restore(): boolean {
    const dir = this.o.folder;
    if (dir === null || !existsSync(dir)) return false;
    try {
      let meta: any = null;
      try { meta = JSON.parse(readFileSync(join(dir, SEAL_FILE), "utf8")); } catch { /* damaged or missing */ }
      let good = meta?.v === 1 && isSeal(meta.seal) && isCount(meta.count) && typeof meta.note === "string" && meta.note.length <= NOTE_MAX;
      for (let i = 0; good && i < meta.count; i++) good = existsSync(join(dir, `${meta.seal}-${i}.part`));
      if (!good) { this.sweep(0, 0); return false; }
      this.sweep(meta.seal, meta.count);
      this.current = meta.seal;
      this.count = meta.count;
      this.lastNote = meta.note;
      return true;
    } catch { return false; }
  }

  private store(seal: number, parts: Buffer[], note: string): void {
    const dir = this.o.folder;
    if (dir === null) {
      for (const p of this.mem) zero(p);
      this.mem = parts;
    } else {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      parts.forEach((p, i) => writeFileSync(join(dir, `${seal}-${i}.part`), p, { mode: 0o600 }));
      const tmp = join(dir, `${SEAL_FILE}.tmp`);
      writeFileSync(tmp, JSON.stringify({ v: 1, seal, count: parts.length, note }), { mode: 0o600 });
      renameSync(tmp, join(dir, SEAL_FILE));
      for (const p of parts) zero(p);
      this.sweep(seal, parts.length);
    }
    this.current = seal;
    this.count = parts.length;
    this.lastNote = note;
  }

  /** Every part file but those of seal `keep` with an index below `count` (keep 0: all of them). */
  private sweep(keep: number, count: number): void {
    const dir = this.o.folder;
    if (dir === null) return;
    for (const name of readdirSync(dir)) {
      const m = PART_FILE.exec(name);
      if (m && (Number(m[1]) !== keep || Number(m[2]) >= count)) unlinkSync(join(dir, name));
    }
  }

  private drop(): void {
    for (const p of this.mem) zero(p);
    this.mem = [];
    this.count = 0;
    const dir = this.o.folder;
    if (dir === null || !existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (PART_FILE.test(name) || name === SEAL_FILE || name === `${SEAL_FILE}.tmp`) unlinkSync(join(dir, name));
    }
    try { rmdirSync(dir); } catch { /* a file that is not ours stays, with its folder */ }
  }
}

export class Receiver {
  private readonly o: ReceiverOptions;
  private own: Pair | null = null;
  private seal = 0;
  private count = 0;
  private parts: Buffer[] = [];
  private closed = false;
  /** Each change of seal or of own key: an answer that comes after one belongs to the past. */
  private gen = 0;
  private running: Promise<void> | null = null;
  private done = false;
  /** After an import: the highest seal that the sender was told of. */
  private confirmed = 0;

  constructor(o: ReceiverOptions) { this.o = o; }

  holdsKey(): boolean { return this.own !== null; }

  progress(): { done: number; all: number } { return { done: this.parts.length, all: this.count }; }

  /** Resolves when no pull runs. */
  async finished(): Promise<void> {
    while (this.running) await this.running;
  }

  /** A new own key for this bundle, and its note to the sender; each call starts the bundle again. */
  async ask(): Promise<void> {
    const me = this.o.me();
    if (me === null) throw new Error("no travel key");
    const b = this.o.binding();
    this.reset();
    this.closed = false;
    // The KeyObject cannot be zeroed; the secret bytes that made it are, and the reference goes at the end of the bundle.
    const secret = randomBytes(32);
    try {
      const key = privateKeyOf(secret);
      this.own = { key, pub: publicRaw(key) };
    } finally { zero(secret); }
    const note = sealNote(b, this.own.pub, me, this.o.peer, this.o.pay?.() ?? null);
    const gen = this.gen;
    const o = await (this.o.until ?? once)(() => (gen === this.gen && this.o.alive() ? this.o.send("key", { travel: b.travel, dir: this.o.dir, note }) : Promise.resolve({ outcome: "ok", data: {}, peer_key: null } as Outcome)));
    if (o.outcome !== "ok") this.o.log(`travel flow (${this.o.dir}): key note: ${o.outcome}${shown(o)}`);
  }

  /** A higher `seal` makes the parts go and the pull start at 0; the same or a lower one changes nothing but a stopped pull goes on. */
  ready(seal: number, count: number): void {
    if (this.closed || !isSeal(seal) || !isCount(count)) return;
    if (this.done) {
      // A newer seal after the import carries the same bundle: the sender hears that it is not needed, and nothing is pulled.
      if (seal > this.confirmed) { this.confirmed = seal; void this.confirm(seal); }
      return;
    }
    if (this.own === null) return;
    if (seal > this.seal) {
      this.clear();
      this.seal = seal;
      this.count = count;
      this.gen++;
    } else if (seal < this.seal || count !== this.count) return;
    this.start();
  }

  close(): void {
    this.closed = true;
    this.reset();
  }

  private reset(): void {
    this.clear();
    this.seal = 0;
    this.count = 0;
    this.own = null;
    this.done = false;
    this.confirmed = 0;
    this.gen++;
  }

  private clear(): void {
    for (const p of this.parts) zero(p);
    this.parts = [];
  }

  private start(): void {
    if (this.running) return;
    const run = this.pull().catch(() => { this.o.log(`travel flow (${this.o.dir}): the pull failed`); }).finally(() => { if (this.running === run) this.running = null; });
    this.running = run;
  }

  private async pull(): Promise<void> {
    const until = this.o.until ?? once;
    while (!this.closed && this.own !== null && this.seal > 0 && this.o.alive()) {
      const gen = this.gen, seal = this.seal, count = this.count, index = this.parts.length;
      if (index === count) { await this.finish(); continue; }
      const b = this.o.binding();
      const o = await until(() => (gen === this.gen ? this.o.send("part", { travel: b.travel, dir: this.o.dir, seal, index }) : Promise.resolve({ outcome: "ok", data: {}, peer_key: null } as Outcome)));
      if (gen !== this.gen) continue;
      if (o.outcome !== "ok") {
        // `travel_seal_stale`: the sender's `ready` of its newer seal comes.
        this.o.log(`travel flow (${this.o.dir}): part ${index}: ${o.outcome}${shown(o)}`);
        return;
      }
      const d = o.data;
      if (d.seal !== seal || d.index !== index || d.count !== count || typeof d.part !== "string" || d.part.length > TRAVEL_LIMITS.partChars) { this.o.log(`travel flow (${this.o.dir}): part ${index}: an answer that does not fit`); return; }
      const bytes = Buffer.from(d.part, "base64");
      if (bytes.length > PART_MAX || bytes.toString("base64") !== d.part) { this.o.log(`travel flow (${this.o.dir}): part ${index}: an answer that does not fit`); return; }
      this.parts.push(bytes);
      this.o.log(`travel flow (${this.o.dir}): part ${index + 1} of ${count}`);
    }
    if (!this.closed && this.own !== null && !this.o.alive()) this.reset();
  }

  private async confirm(seal: number): Promise<void> {
    const b = this.o.binding();
    const o = await (this.o.until ?? once)(() => this.o.send("imported", { travel: b.travel, dir: this.o.dir, seal }));
    if (o.outcome !== "ok") this.o.log(`travel flow (${this.o.dir}): imported: ${o.outcome}${shown(o)}`);
  }

  private async finish(): Promise<void> {
    const gen = this.gen, seal = this.seal, own = this.own;
    const b = this.o.binding();
    const me = this.o.me();
    if (own === null || me === null) { this.reset(); return; }
    let plain: Buffer | null = null;
    let taken = false;
    try {
      try { plain = openParts(b, seal, this.parts, own, this.o.peer); } catch { this.o.log(`travel flow (${this.o.dir}): the parts do not open`); this.clear(); this.seal = 0; this.count = 0; return; }
      try { await this.o.take(plain); taken = true; } catch { this.o.log(`travel flow (${this.o.dir}): the import failed`); return; }
    } finally {
      zero(plain);
      if (gen === this.gen) { this.clear(); this.own = null; }
    }
    if (!taken) return;
    // A higher `ready` that came during `take` carries the bundle that the take just imported (C12: never imported twice):
    // the sender hears `imported` for both seals, and the newer seal is not pulled.
    const newer = gen !== this.gen && this.seal > seal ? this.seal : 0;
    if (gen !== this.gen) this.reset();
    this.done = true;
    this.confirmed = Math.max(seal, newer);
    await this.confirm(seal);
    if (newer > 0) await this.confirm(newer);
  }
}
