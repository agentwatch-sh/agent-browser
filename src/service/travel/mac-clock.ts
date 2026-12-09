// The serving Mac's clock and its hold against idle sleep (the Mac profiles design, 6.6; C12, the travel: the serving
// box). CLOCK_MONOTONIC counts the time of a sleep; Node's own clock there does not, so a lease's end is read here.

import { execFile, spawn as nodeSpawn } from "node:child_process";
import { underNodeTest } from "../../options.ts";
import type { MacLib, MacProcs } from "../mac.ts";

export const CLOCK_MONOTONIC = 6;
export const CLOCK_UPTIME_RAW = 8;
/** A gap this long between the two clocks is a sleep. */
export const SLEEP_JUMP_MS = 30_000;
const POWER_READ_MS = 60_000;
const AC_POWER = /Now drawing from 'AC Power'/;

/** `now` counts sleep (CLOCK_MONOTONIC), `uptime` does not (CLOCK_UPTIME_RAW); `boot` is kern.bootsessionuuid. All in ms. */
export type TravelClock = { now(): number; uptime(): number; boot(): string | null };

export function macTravelClock(lib: MacLib, procs: MacProcs): TravelClock {
  const ms = (id: number): number => {
    const ns = lib.clock_gettime_nsec_np(id);
    if (ns === 0n) throw new Error(`clock_gettime_nsec_np(${id}) gave no time`);
    return Number(ns / 1_000_000n);
  };
  return { now: () => ms(CLOCK_MONOTONIC), uptime: () => ms(CLOCK_UPTIME_RAW), boot: () => procs.bootId() };
}

export function sleepJump(prev: { now: number; uptime: number }, cur: { now: number; uptime: number }): number {
  return Math.max(0, (cur.now - prev.now) - (cur.uptime - prev.uptime));
}

export type Spawned = { kill(): unknown; once(event: "exit", fn: () => void): unknown };
export type KeepAwakeOptions = {
  spawn?: (file: string, args: string[]) => Spawned;
  /** The text of `/usr/bin/pmset -g ps`; rejects when the read fails. */
  pmset?: () => Promise<string>;
  timer?: (fn: () => void, ms: number) => { stop(): void };
  log?: (line: string) => void;
};

/**
 * `/usr/bin/caffeinate -i -w <pid>` for each held pid, only while the power reads AC. A failed read, an unknown text
 * and Battery Power all end it.
 */
export class KeepAwake {
  private readonly o: KeepAwakeOptions;
  private readonly wanted = new Set<number>();
  private readonly running = new Map<number, Spawned>();
  private timer: { stop(): void } | null = null;
  private closed = false;
  private failedLogged = false;

  constructor(o: KeepAwakeOptions = {}) { this.o = o; }

  hold(pid: number): void {
    if (this.closed || !Number.isSafeInteger(pid) || pid <= 0) return;
    this.wanted.add(pid);
    this.timer ??= (this.o.timer ?? defaultTimer)(() => { void this.check(); }, POWER_READ_MS);
    void this.check();
  }

  release(pid: number): void {
    this.wanted.delete(pid);
    this.end(pid);
    if (this.wanted.size === 0) this.stopTimer();
  }

  close(): void {
    this.closed = true;
    this.wanted.clear();
    for (const pid of [...this.running.keys()]) this.end(pid);
    this.stopTimer();
  }

  async check(): Promise<void> {
    if (this.closed || this.wanted.size === 0) return;
    let ac = false;
    try { ac = AC_POWER.test(await (this.o.pmset ?? readPower)()); this.failedLogged = false; } catch {
      if (!this.failedLogged) { this.failedLogged = true; (this.o.log ?? (() => {}))("travel: the power source cannot be read; no caffeinate runs"); }
    }
    if (!ac) { for (const pid of [...this.running.keys()]) this.end(pid); return; }
    for (const pid of this.wanted) {
      if (this.closed || this.running.has(pid)) continue;
      try {
        const child = (this.o.spawn ?? defaultSpawn)("/usr/bin/caffeinate", ["-i", "-w", String(pid)]);
        this.running.set(pid, child);
        child.once("exit", () => { if (this.running.get(pid) === child) this.running.delete(pid); });
      } catch { /* the next read tries again */ }
    }
  }

  private end(pid: number): void {
    const child = this.running.get(pid);
    if (!child) return;
    this.running.delete(pid);
    try { child.kill(); } catch { /* it ended */ }
  }

  private stopTimer(): void { this.timer?.stop(); this.timer = null; }
}

const defaultTimer = (fn: () => void, ms: number) => { const t = setInterval(fn, ms); t.unref(); return { stop: () => clearInterval(t) }; };
const defaultSpawn = (file: string, args: string[]): Spawned => {
  if (underNodeTest()) throw new Error("no caffeinate under node --test");
  return nodeSpawn(file, args, { stdio: "ignore" });
};
const readPower = (): Promise<string> => new Promise((resolve, reject) => {
  if (underNodeTest()) { reject(new Error("no pmset under node --test")); return; }
  execFile("/usr/bin/pmset", ["-g", "ps"], { timeout: 10_000 }, (e, out) => (e ? reject(e) : resolve(out)));
});
