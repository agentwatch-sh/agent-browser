// The serving Mac's clock and its hold against idle sleep (the Mac profiles design, 6.6; C12, the travel: the serving
// box). A fake libSystem and a fake spawn: nothing runs caffeinate, pmset or sysctl.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { MacLib } from "../src/service/mac.ts";
import { MacProcs } from "../src/service/mac.ts";
import { CLOCK_MONOTONIC, CLOCK_UPTIME_RAW, KeepAwake, macTravelClock, sleepJump, SLEEP_JUMP_MS, type Spawned } from "../src/service/travel/mac-clock.ts";

const AC = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true\n";
const BATTERY = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging; 3:10 remaining present: true\n";

function fakeLib(ns: Record<number, bigint>, boot = "BOOT-A"): MacLib {
  const none = () => { throw new Error("not read"); };
  return {
    proc_pidinfo: none, proc_pidfdinfo: none, proc_pidpath: none, proc_listallpids: none, sysctl: none,
    sysctlbyname(name: Buffer, old: Buffer, length: Buffer) {
      if (name.toString() !== "kern.bootsessionuuid\0") return -1;
      const v = Buffer.from(`${boot}\0`);
      v.copy(old);
      length.writeBigUInt64LE(BigInt(v.length));
      return 0;
    },
    clock_gettime_nsec_np: (id: number) => ns[id] ?? 0n,
  } as MacLib;
}

test("the Mac's clock: now is clock_gettime_nsec_np(6) in ms, uptime is clock 8, boot is kern.bootsessionuuid", () => {
  assert.equal(CLOCK_MONOTONIC, 6);
  assert.equal(CLOCK_UPTIME_RAW, 8);
  const ns: Record<number, bigint> = { 6: 5_000_123_456_789n, 8: 1_000_000_000n };
  const lib = fakeLib(ns);
  const clock = macTravelClock(lib, new MacProcs(lib));
  assert.equal(clock.now(), 5_000_123);
  assert.equal(clock.uptime(), 1_000);
  assert.equal(clock.boot(), "BOOT-A");
  ns[6] = 5_000_999_000_000n;
  assert.equal(clock.now(), 5_000_999, "each read asks the kernel again");
});

test("a clock call that fails (0 ns) throws: a lease is never counted on a clock that gave nothing", () => {
  const lib = fakeLib({});
  const clock = macTravelClock(lib, new MacProcs(lib));
  assert.throws(() => clock.now(), /clock_gettime_nsec_np/);
  assert.throws(() => clock.uptime(), /clock_gettime_nsec_np/);
});

test("sleepJump: the time that the uptime clock did not count between two reads; at least SLEEP_JUMP_MS is a sleep", () => {
  assert.equal(SLEEP_JUMP_MS, 30_000);
  assert.equal(sleepJump({ now: 1000, uptime: 500 }, { now: 61_000, uptime: 60_500 }), 0);
  assert.equal(sleepJump({ now: 1000, uptime: 500 }, { now: 1000 + 40 * 60_000, uptime: 500 }), 40 * 60_000);
  assert.equal(sleepJump({ now: 1000, uptime: 500 }, { now: 1100, uptime: 1000 }), 0, "never negative");
});

class FakeSpawn {
  readonly runs: { file: string; args: string[]; killed: boolean; exit: () => void }[] = [];
  readonly spawn = (file: string, args: string[]): Spawned => {
    let onExit = () => {};
    const run = { file, args, killed: false, exit: () => onExit() };
    this.runs.push(run);
    return { kill: () => { run.killed = true; onExit(); }, once: (_e, fn) => { onExit = fn; } };
  };
  alive() { return this.runs.filter((r) => !r.killed); }
}

function rig(power: () => Promise<string>) {
  const sp = new FakeSpawn();
  const logs: string[] = [];
  const timers: { fn: () => void; ms: number; stopped: boolean }[] = [];
  const k = new KeepAwake({
    spawn: sp.spawn, pmset: power, log: (l) => logs.push(l),
    timer: (fn, ms) => { const t = { fn, ms, stopped: false }; timers.push(t); return { stop: () => { t.stopped = true; } }; },
  });
  return { k, sp, logs, timers };
}

test("KeepAwake runs /usr/bin/caffeinate -i -w <pid> only while pmset says AC Power, ends it at Battery Power and at release, and runs none after a failed read", async () => {
  let reading: () => Promise<string> = async () => AC;
  const { k, sp, timers } = rig(() => reading());
  k.hold(4101);
  await k.check();
  assert.deepEqual(sp.alive().map((r) => [r.file, r.args]), [["/usr/bin/caffeinate", ["-i", "-w", "4101"]]]);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 60_000, "the power is read every 60 s");
  await k.check();
  assert.equal(sp.runs.length, 1, "one caffeinate for one pid, however often the power is read");

  reading = async () => BATTERY;
  await k.check();
  assert.equal(sp.alive().length, 0, "Battery Power: caffeinate ends");
  reading = async () => AC;
  await k.check();
  assert.equal(sp.alive().length, 1, "AC Power again: it runs again");

  reading = async () => { throw new Error("pmset failed"); };
  await k.check();
  assert.equal(sp.alive().length, 0, "a failed read: none runs");
  reading = async () => "no power line at all\n";
  await k.check();
  assert.equal(sp.alive().length, 0, "a text that names no power: none runs");

  reading = async () => AC;
  k.hold(4102);
  await k.check();
  assert.deepEqual(sp.alive().map((r) => r.args[2]), ["4101", "4102"]);
  k.release(4101);
  assert.deepEqual(sp.alive().map((r) => r.args[2]), ["4102"], "release ends that pid's caffeinate only");
  k.release(4102);
  assert.equal(sp.alive().length, 0);
  assert.equal(timers[0].stopped, true, "no pid held: the timer stops");
});

test("KeepAwake: a hold that starts before the power read ends spawns nothing after a release; close ends everything", async () => {
  let release: (s: string) => void = () => {};
  const { k, sp } = rig(() => new Promise<string>((r) => { release = r; }));
  k.hold(4201);
  const pending = k.check();
  k.release(4201);
  release(AC);
  await pending;
  assert.equal(sp.runs.length, 0);
  k.hold(4202);
  const c = k.check();
  release(AC);
  await c;
  assert.equal(sp.alive().length, 1);
  k.close();
  assert.equal(sp.alive().length, 0);
  k.hold(4203);
  await k.check();
  assert.equal(sp.runs.length, 1, "a closed KeepAwake holds nothing");
});

test("KeepAwake: a caffeinate that ends by itself (its pid ended) is started again at the next read while the pid is held", async () => {
  const { k, sp } = rig(async () => AC);
  k.hold(4301);
  await k.check();
  sp.runs[0].exit();
  await k.check();
  assert.equal(sp.runs.length, 2);
});

test("KeepAwake under node --test, with no seam given, runs nothing: the default spawn and the default pmset refuse", async () => {
  const k = new KeepAwake({});
  k.hold(4401);
  await k.check();
  k.close();
});
