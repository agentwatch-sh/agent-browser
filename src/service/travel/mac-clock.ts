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

export type Spawned = { kill(): unknown; once(event: "exit", fn: () => void): unknown; once(event: "error", fn: (e: unknown) => void): unknown };
export type KeepAwakeOptions = {
  spawn?: (file: string, args: string[]) => Spawned;
  /** The text of `/usr/bin/pmset -g ps`; rejects when the read fails. */
  pmset?: () => Promise<string>;
  /** Whether the process `pid` lives. */
  alive?: (pid: number) => boolean;
  timer?: (fn: () => void, ms: number) => { stop(): void };
  log?: (line: string) => void;
};

/**
 * `/usr/bin/caffeinate -i -w <pid>` for each held pid, only while the power reads AC. A failed read, an unknown text
 * and Battery Power all end it. A hold belongs to an owner (a travel), so its release needs no read of the pid.
 */
export class KeepAwake {
  private readonly o: KeepAwakeOptions;
  private readonly owners = new Map<string, number>();
  private readonly running = new Map<number, Spawned>();
  private timer: { stop(): void } | null = null;
  private closed = false;
  private failedLogged = false;

  constructor(o: KeepAwakeOptions = {}) { this.o = o; }

  hold(owner: string, pid: number): void {
    if (this.closed || !Number.isSafeInteger(pid) || pid <= 0) return;
    this.owners.set(owner, pid);
    this.timer ??= (this.o.timer ?? defaultTimer)(() => { void this.check(); }, POWER_READ_MS);
    void this.check();
  }

  release(owner: string): void {
    const pid = this.owners.get(owner);
    if (pid === undefined) return;
    this.owners.delete(owner);
    if (![...this.owners.values()].includes(pid)) this.end(pid);
    if (this.owners.size === 0) this.stopTimer();
  }

  close(): void {
    this.closed = true;
    this.owners.clear();
    for (const pid of [...this.running.keys()]) this.end(pid);
    this.stopTimer();
  }

  async check(): Promise<void> {
    if (this.closed || this.owners.size === 0) return;
    let ac = false;
    try { ac = AC_POWER.test(await (this.o.pmset ?? readPower)()); this.failedLogged = false; } catch {
      if (!this.failedLogged) { this.failedLogged = true; this.log("travel: the power source cannot be read; no caffeinate runs"); }
    }
    if (!ac) { for (const pid of [...this.running.keys()]) this.end(pid); return; }
    for (const pid of new Set(this.owners.values())) {
      if (this.closed || this.running.has(pid)) continue;
      if (!(this.o.alive ?? isAlive)(pid)) { this.gone(pid); continue; }
      try {
        const child = (this.o.spawn ?? defaultSpawn)("/usr/bin/caffeinate", ["-i", "-w", String(pid)]);
        this.running.set(pid, child);
        // caffeinate -w ends by itself when its pid ends: that ends the hold.
        child.once("exit", () => { if (this.running.get(pid) === child) { this.running.delete(pid); this.gone(pid); } });
        child.once("error", (e) => {
          if (this.running.get(pid) === child) this.running.delete(pid);
          this.log(`travel: caffeinate failed (${(e as NodeJS.ErrnoException)?.code ?? "error"})`);
        });
      } catch { /* the next read tries again */ }
    }
  }

  private gone(pid: number): void {
    for (const [owner, p] of [...this.owners]) if (p === pid) this.owners.delete(owner);
    if (this.owners.size === 0) this.stopTimer();
  }

  private log(line: string): void { (this.o.log ?? (() => {}))(line); }

  private end(pid: number): void {
    const child = this.running.get(pid);
    if (!child) return;
    this.running.delete(pid);
    try { child.kill(); } catch { /* it ended */ }
  }

  private stopTimer(): void { this.timer?.stop(); this.timer = null; }
}

const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};
const defaultTimer = (fn: () => void, ms: number) => { const t = setInterval(fn, ms); t.unref(); return { stop: () => clearInterval(t) }; };
const defaultSpawn = (file: string, args: string[]): Spawned => {
  if (underNodeTest()) throw new Error("no caffeinate under node --test");
  return nodeSpawn(file, args, { stdio: "ignore" });
};
/** The text of `/usr/bin/pmset -g ps`; it rejects under node --test. */
export const readPower = (): Promise<string> => new Promise((resolve, reject) => {
  if (underNodeTest()) { reject(new Error("no pmset under node --test")); return; }
  execFile("/usr/bin/pmset", ["-g", "ps"], { timeout: 10_000 }, (e, out) => (e ? reject(e) : resolve(out)));
});
