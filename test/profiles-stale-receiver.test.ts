// C12, the repo profiles' starts on Linux: a Chrome whose first hello names a receiver older than the pinned one
// starts once more before any use. Fake Chrome, fake link, fake clock: no real Chrome runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ProfilePart, RECEIVER_REPO_SCOPES, type ProfileEvent, type ProfilePort } from "../src/service/profiles/part.ts";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";

const PINNED = "0.3.33", OLD = "0.3.32";
const KEY = "acme.web";

function rig(o: { versions: string[]; folderAt?: number | null; withKit?: boolean; nullVersion?: boolean }) {
  let now = 0, running = false, up = false, starts = 0, events!: ReceiverEvents;
  const order: string[] = [], logs: string[] = [], evs: ProfileEvent[] = [];
  const port: ProfilePort & { version(): string | null } = {
    attach: (e: ReceiverEvents) => { events = e; }, isUp: () => up, features: () => new Set(["scopes", "bridge", RECEIVER_REPO_SCOPES]),
    version: () => (up && !o.nullVersion ? o.versions[Math.min(starts, o.versions.length) - 1]! : null),
    request: async (op: string) => { order.push(op); return { rules: 1, closed: 0, refused: 0 }; },
    allowlist: (_l: AllowlistLine) => {}, endScope: () => {},
  } as never;
  const chrome = {
    running: () => running, chromeId: () => (running ? { pid: 100 + starts, start: 1 } : null), display: () => null,
    start: async () => { starts++; order.push("start"); running = true; up = true; events.up(); },
    stop: async (why: string, w?: { noClose?: string }) => { order.push(`stop ${why}${w?.noClose ? " noClose" : ""}`); running = false; if (up) { up = false; events.down(); } return true; },
  };
  const t0 = { at: 0 };
  const part = new ProfilePart({
    key: KEY, chrome, port, model: () => ({ notReady: () => (up ? null : "not ready"), named: () => true }),
    log: (l) => logs.push(l), event: (e) => evs.push(e), use: () => ({ inUse: false, quietFor: Infinity }), idleMs: () => 600_000,
    clock: () => now, wall: () => now, sleep: async (ms) => { now += ms; await new Promise((r) => setImmediate(r)); },
    ...(o.withKit === false ? {} : { staleReceiver: { version: () => port.version(), pinned: PINNED, onDisk: () => o.folderAt !== null && o.folderAt !== undefined && now >= t0.at + o.folderAt } }),
  });
  return { part, order, logs, evs, starts: () => starts, now: () => now };
}

const LINE = (old: string) => `profile ${KEY}: its receiver ${old} is older than the pinned ${PINNED}; Chrome applies the new one at its next start, so it starts again before any use`;
const GO_ON = (why: string) => `profile ${KEY}: ${why}; the start goes on with this Chrome`;

test("an old first hello and the pinned version on disk: one stop, one more start, ready on the new receiver, the line once, no stopped event, no use before the restart", async () => {
  const r = rig({ versions: [OLD, PINNED], folderAt: 2_000 });
  assert.equal(await r.part.wake(), null);
  assert.deepEqual(r.order.slice(0, 3), ["start", "stop its receiver is older than the pinned one noClose", "start"]);
  assert.equal(r.order.filter((x) => x === "start").length, 2);
  assert.equal(r.order.indexOf("set_scopes") > 2 || r.order.indexOf("set_scopes") === -1, true, r.order.join(","));
  assert.equal(r.logs.filter((l) => l === LINE(OLD)).length, 1, r.logs.join("\n"));
  assert.equal(r.evs.some((e) => e.kind === "stopped"), false);
  assert.equal(r.evs.filter((e) => e.kind === "ready").length, 1);
  await r.part.shutdown();
});

test("an old first hello and no version folder in 10 s: no restart and one go-on line", async () => {
  const r = rig({ versions: [OLD], folderAt: null });
  assert.equal(await r.part.wake(), null);
  assert.equal(r.starts(), 1);
  assert.equal(r.logs.filter((l) => l === GO_ON(`its receiver ${OLD} is older than the pinned ${PINNED} and Chrome has not unpacked the pinned one in 10 s`)).length, 1, r.logs.join("\n"));
  assert.ok(r.now() >= 10_000 && r.now() < 11_000, `waited about 10 s: ${r.now()}`);
  await r.part.shutdown();
});

test("the second start's hello is again old: no second restart and one go-on line", async () => {
  const r = rig({ versions: [OLD, OLD], folderAt: 0 });
  assert.equal(await r.part.wake(), null);
  assert.equal(r.starts(), 2);
  assert.equal(r.logs.filter((l) => l === LINE(OLD)).length, 1);
  assert.equal(r.logs.filter((l) => l === GO_ON(`its receiver ${OLD} is still older than the pinned ${PINNED} after the second start`)).length, 1, r.logs.join("\n"));
  assert.equal(r.evs.some((e) => e.kind === "stopped"), false);
  await r.part.shutdown();
});

test("a current first hello: no restart and no extra line", async () => {
  const r = rig({ versions: [PINNED], folderAt: 0 });
  assert.equal(await r.part.wake(), null);
  assert.equal(r.starts(), 1);
  assert.equal(r.logs.some((l) => l.includes("older than the pinned")), false);
  await r.part.shutdown();
});

test("a kit with no staleReceiver (the Mac's): an old hello changes nothing", async () => {
  const r = rig({ versions: [OLD], folderAt: 0, withKit: false });
  assert.equal(await r.part.wake(), null);
  assert.equal(r.starts(), 1);
  assert.equal(r.logs.some((l) => l.includes("older than the pinned")), false);
  await r.part.shutdown();
});

test("the restart's stop passes noClose and the log has no loss line", async () => {
  const r = rig({ versions: [OLD, PINNED], folderAt: 0 });
  assert.equal(await r.part.wake(), null);
  assert.ok(r.order.includes("stop its receiver is older than the pinned one noClose"), r.order.join(","));
  assert.equal(r.logs.some((l) => l.includes("may be lost")), false);
  await r.part.shutdown();
});

test("a hello with a null version: no restart", async () => {
  const r = rig({ versions: [OLD], folderAt: 0, nullVersion: true });
  assert.equal(await r.part.wake(), null);
  assert.equal(r.starts(), 1);
  assert.equal(r.logs.some((l) => l.includes("older than the pinned")), false);
  await r.part.shutdown();
});

test("a stop during the 10 s poll ends the start with no restart and no hang", async () => {
  const r = rig({ versions: [OLD], folderAt: null });
  const w = r.part.wake();
  await new Promise((x) => setImmediate(x));
  await new Promise((x) => setImmediate(x));
  await Promise.race([r.part.shutdown(), new Promise((_, rej) => setTimeout(() => rej(new Error("hang")), 2_000))]);
  await Promise.race([w, new Promise((_, rej) => setTimeout(() => rej(new Error("hang")), 2_000))]);
  assert.equal(r.starts(), 1);
  assert.equal(r.logs.some((l) => l.includes("starts again before any use")), false);
});
