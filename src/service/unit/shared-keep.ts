// C12, the session cookies across a stop: the shared profile's write. The unit's stop calls beforeStop under the unit's
// lock, so this lock is always taken after the unit's, never before it. No cookie's name or value reaches a log line.

import { cookieCall, cookieWhy, diskCookies, DISK_KEEP_EVERY_MS, DISK_KEEP_SHUTDOWN_MS, keepEnd, keepEnds, PROFILE_SESSION_READ_MS, PROFILE_SESSION_SET_MS, type ProfileKit } from "../profiles/part.ts";
import { isoOf } from "./part.ts";

export type SharedKeepOptions = {
  io: NonNullable<ProfileKit["sessionCookies"]>;
  /** `pid:start`; null also while it runs for a repo profile's copy, or when the service no longer owns the unit. */
  chrome: () => string | null;
  up: () => boolean;
  /** stage1c.ts boxOwn: null before a box is known. */
  boxCookie: () => ((c: { name: string; domain: string }) => boolean) | null;
  log: (line: string) => void;
  clock?: () => number;
  wall?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export class SharedKeep {
  private readonly o: SharedKeepOptions;
  private readonly clock: () => number;
  private readonly wall: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private turnFor: string | null = null;
  private keepAt: number | null = null;
  private turning = false;
  private closed = false;

  constructor(o: SharedKeepOptions) {
    this.o = o;
    this.clock = o.clock ?? (() => performance.now());
    this.wall = o.wall ?? (() => Date.now());
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
  }

  lock<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }

  sendImport<T>(f: () => Promise<T>): Promise<T> {
    return this.lock(async () => {
      try { return await f(); }
      finally { if (!this.closed) await this.safeWrite("after a send's import"); }
    });
  }

  async beforeStop(why: string): Promise<void> {
    if (this.closed || this.covers() === null) return;
    await this.lock(() => this.safeWrite(`before its Chrome stops (${why})`));
  }

  /** The unit part's watch calls it each second and must not wait for a write. */
  turn(): void {
    if (this.closed || this.turning) return;
    const id = this.o.chrome();
    if (id === null) { this.turnFor = null; return; }
    if (id !== this.turnFor) { this.turnFor = id; this.keepAt = this.clock(); return; }
    if (this.keepAt !== null && this.clock() - this.keepAt < DISK_KEEP_EVERY_MS) return;
    if (this.covers() === null) return;
    this.turning = true;
    void this.lock(() => this.safeWrite("at its 10 min turn")).finally(() => { this.turning = false; });
  }

  /** The bound covers the wait for the lock too: a step that gets the lock after it does nothing. */
  async shutdownWrite(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.covers() === null) return;
    const end = this.clock() + (this.o.io.shutdownMs ?? DISK_KEEP_SHUTDOWN_MS);
    let over = false, done = false;
    const step = this.lock(async () => { if (!over) await this.safeWrite("before the service stops", end - this.clock()); }).finally(() => { done = true; });
    while (!done && this.clock() < end) await Promise.race([step, this.sleep(50)]);
    over = true;
  }

  private covers(): ((c: { name: string; domain: string }) => boolean) | null {
    try {
      if (this.o.chrome() === null || !this.o.up() || this.o.io.keeps?.() !== true) return null;
      const own = this.o.boxCookie();
      return own === null ? null : (c) => !own(c);
    } catch { return null; }
  }

  private failed(why: string, what: string): void {
    this.o.log(`shared profile: its cookies were not written to disk ${why} (${what}); the next write tries again`);
  }

  private async safeWrite(why: string, total = Infinity): Promise<void> {
    try { await this.write(why, total); } catch (e) { this.failed(why, cookieWhy(e)); }
  }

  private async waitEnd(call: { run: Promise<void>; ended: () => unknown }, ms: number): Promise<boolean> {
    const end = this.clock() + ms;
    while (call.ended() === null && this.clock() < end) await Promise.race([call.run, this.sleep(50)]);
    return call.ended() !== null;
  }

  /** `total` bounds the read and the set together. */
  private async write(why: string, total: number): Promise<void> {
    const io = this.o.io;
    if (this.covers() === null) return;
    this.keepAt = this.clock();
    const from = this.clock(), ms = Math.min(io.readMs ?? PROFILE_SESSION_READ_MS, total);
    const read = cookieCall(() => io.read(ms, keepEnds(this.wall())));
    await this.waitEnd(read, ms);
    const r = read.ended() ?? { ok: false, why: `no answer in ${ms / 1000} s` };
    if (!r.ok || !Array.isArray(r.value)) { this.failed(why, r.ok ? "the read gave no list of cookies" : `the read: ${r.why}`); return; }
    const covers = this.covers();
    if (covers === null) { this.failed(why, "the link or the box went away after the read"); return; }
    const mine = diskCookies(r.value, covers);
    if (mine.length === 0) return;
    const setMs = Math.min(io.setMs ?? PROFILE_SESSION_SET_MS, total - (this.clock() - from));
    if (!(setMs > 0)) { this.failed(why, "no time is left for the set"); return; }
    const end = keepEnd(this.wall());
    const set = cookieCall(() => io.set(mine, setMs, { expires: end, covers }));
    await this.waitEnd(set, setMs);
    const s = set.ended() ?? { ok: false, why: `no answer in ${setMs / 1000} s` };
    if (!s.ok) { this.failed(why, `the set: ${s.why}`); return; }
    const n = mine.length, c = s.value, part = c && Number.isSafeInteger(c.set) && Number.isSafeInteger(c.failed) && c.set < n ? c : null;
    this.o.log(`shared profile: wrote ${part ? `${part.set} of ` : ""}the ${n} cookies that it keeps on disk, each with the end ${isoOf(end * 1000)} (${why})${part ? `; ${part.failed} could not be set` : ""}`);
  }
}
