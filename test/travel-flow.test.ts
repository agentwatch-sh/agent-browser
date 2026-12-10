// The flow of one direction (src/service/travel/flow.ts; the Mac profiles design, 6.5; C12, the travel's kinds `key`,
// `ready`, `part` and `imported`). TEST keys and made-up bytes only; the two sides meet over FakeLink.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicRaw } from "../src/service/signins/seal.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import type { Outcome, TravelKind } from "../src/service/travel/carrier.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { Receiver, Sender } from "../src/service/travel/flow.ts";
import { PART_PLAIN, sealNote, type Binding } from "../src/service/travel/seal.ts";
import { FakeLink, receiverHandler, retry, senderHandler } from "./travel-fakes.ts";

const pair = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const ORIGIN = pair(), SERVING = pair();
const TRAVEL = "t-0123456789abcdef";
const OUT: Binding = { travel: TRAVEL, dir: "out", repo: "owner/repo", origin: ORIGIN.pub, serving: SERVING.pub };
const BIG = PART_PLAIN * 39 + 17;
const tmp = (t: TestContext) => { const d = mkdtempSync(join(tmpdir(), "travel-flow-test-")); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };
const tick = () => new Promise<void>((r) => setImmediate(r));
async function until(f: () => boolean) { for (let i = 0; i < 100_000 && !f(); i++) await tick(); assert.ok(f(), "the condition came"); }
const ok = (data: Record<string, unknown> = {}): Outcome => ({ outcome: "ok", data, peer_key: null });

type Wrap = (kind: TravelKind, body: Record<string, unknown>, real: () => Promise<Outcome>) => Promise<Outcome>;

/** The origin seals (dir out), the serving box pulls; `wrap` sits on the receiver's sends. */
function rig(t: TestContext, o: { size: number; folder?: boolean; retries?: number; untilFn?: (f: () => Promise<Outcome>) => Promise<Outcome>; alive?: () => boolean; wrap?: Wrap; take?: (plain: Buffer) => Promise<void>; pay?: () => Buffer | null; onNote?: (pay: Buffer | null) => void }) {
  const plain = randomBytes(o.size);
  let plains = 0;
  const log: string[] = [];
  const link = new FakeLink();
  const dir = o.folder === false ? null : join(tmp(t), "travel-out");
  const sender = new Sender({
    dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => { plains++; return Buffer.from(plain); },
    send: link.sender("a"), until: o.untilFn ?? retry(o.retries ?? 1), alive: () => true, log: (l) => log.push(l),
    ...(o.onNote ? { onNote: o.onNote } : {}),
  });
  const taken: Buffer[] = [];
  const requests: { kind: TravelKind; body: Record<string, unknown> }[] = [];
  let inFlight = 0, maxInFlight = 0;
  const real = link.sender("b");
  const receiver = new Receiver({
    dir: "out", binding: () => OUT, me: () => SERVING, peer: ORIGIN.pub, until: o.untilFn ?? retry(o.retries ?? 1), alive: o.alive ?? (() => true), log: (l) => log.push(l),
    send: async (kind, body) => {
      if (kind === "part") requests.push({ kind, body });
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      try { return await (o.wrap ? o.wrap(kind, body, () => real(kind, body)) : real(kind, body)); } finally { inFlight--; }
    },
    take: async (p) => { taken.push(p); await o.take?.(p); },
    ...(o.pay ? { pay: o.pay } : {}),
  });
  link.on("a", senderHandler(sender, TRAVEL, "out"));
  link.on("b", receiverHandler(receiver));
  return { plain, plains: () => plains, log, link, sender, receiver, dir, taken, requests, maxInFlight: () => maxInFlight };
}
const indexes = (r: { requests: { body: Record<string, unknown> }[] }) => r.requests.map((q) => `${q.body.seal}:${q.body.index}`);
async function run(r: ReturnType<typeof rig>) { await r.receiver.ask(); await r.sender.settled(); await r.receiver.finished(); }

test("the pull asks 0 to n - 1 in order, one at a time, and the bundle comes out whole", async (t) => {
  const r = rig(t, { size: PART_PLAIN * 3 + 5 });
  await run(r);
  assert.deepEqual(indexes(r), ["1:0", "1:1", "1:2", "1:3"]);
  assert.equal(r.maxInFlight(), 1);
  assert.equal(r.taken.length, 1);
  assert.deepEqual(r.link.sent.map((s) => s.kind).filter((k) => k !== "part"), ["key", "ready", "imported"]);
  assert.deepEqual(r.link.sent.find((s) => s.kind === "ready")?.body, { travel: TRAVEL, dir: "out", seal: 1, count: 4 });
  assert.deepEqual(r.link.sent.find((s) => s.kind === "imported")?.body, { travel: TRAVEL, dir: "out", seal: 1 });
  assert.deepEqual(r.receiver.progress(), { done: 0, all: 4 }, "the parts go after the import");
});

test("unreachable at part 37: the next ask is 37, and the bundle still comes out whole", async (t) => {
  let failed = false;
  const r = rig(t, { size: BIG, wrap: async (kind, body, real) => {
    if (kind === "part" && body.index === 37 && !failed) { failed = true; return { outcome: "unreachable" }; }
    return real();
  } });
  await r.receiver.ask();
  await r.sender.settled();
  await r.receiver.finished();
  assert.deepEqual(r.receiver.progress(), { done: 37, all: 40 });
  assert.equal(indexes(r).at(-1), "1:37");
  assert.equal(r.taken.length, 0);
  // The sender's retry of `ready` (the same seal) or the receiver's own resend goes on where the pull stopped.
  r.receiver.ready(1, 40);
  await r.receiver.finished();
  assert.deepEqual(indexes(r).slice(-4), ["1:37", "1:37", "1:38", "1:39"]);
  assert.equal(indexes(r).filter((x) => x === "1:0").length, 1, "no part before 37 is asked again");
  assert.equal(r.taken.length, 1);
  assert.ok(r.taken[0].length === BIG && r.taken[0].every((x) => x === 0), "zero after the import");
});

test("a retry through `until` asks the same index again", async (t) => {
  let failed = 0;
  const r = rig(t, { size: PART_PLAIN * 4 + 1, retries: 3, wrap: async (kind, body, real) => {
    if (kind === "part" && body.index === 2 && failed < 2) { failed++; return { outcome: "busy" }; }
    return real();
  } });
  await run(r);
  assert.deepEqual(indexes(r), ["1:0", "1:1", "1:2", "1:2", "1:2", "1:3", "1:4"]);
  assert.equal(r.taken.length, 1);
});

test("a higher seal at part 37: the parts go, the pull starts at 0; a lower or the same seal changes nothing", async (t) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  let held = false;
  const r = rig(t, { size: BIG, wrap: async (kind, body, real) => {
    const out = await real();
    if (kind === "part" && body.seal === 1 && body.index === 37 && !held) { held = true; await gate; }
    return out;
  } });
  await r.receiver.ask();
  await until(() => held);
  assert.equal(r.receiver.progress().done, 37);
  // The receiver asks again (a new own key), the sender seals 2, and its `ready` comes while part 37 is in flight.
  await r.receiver.ask();
  await r.sender.settled();
  assert.equal(r.sender.seal(), 2);
  assert.deepEqual(r.receiver.progress(), { done: 0, all: 40 }, "the parts of seal 1 are gone");
  const asked = r.requests.length;
  r.receiver.ready(1, 40);
  r.receiver.ready(2, 40);
  assert.equal(r.requests.length, asked, "a lower or the same seal asks nothing");
  assert.deepEqual(r.receiver.progress(), { done: 0, all: 40 });
  release();
  await r.receiver.finished();
  const after = indexes(r).slice(asked);
  assert.deepEqual(after, Array.from({ length: 40 }, (_, i) => `2:${i}`), "the pull of seal 2 starts at 0");
  assert.equal(r.taken.length, 1);
  assert.equal(r.taken[0].length, BIG);
});

test("`part` of an old seal: travel_seal_stale with the current seal; past count or with no seal: travel_part_missing", async (t) => {
  const r = rig(t, { size: PART_PLAIN * 2 + 1, folder: false });
  assert.deepEqual(r.sender.part(1, 0), { code: "travel_part_missing" }, "no seal yet");
  const own = pair();
  assert.equal(await r.sender.note(sealNote(OUT, own.pub, SERVING, ORIGIN.pub)), "sealed");
  assert.equal(await r.sender.note(sealNote(OUT, own.pub, SERVING, ORIGIN.pub)), "sealed");
  await r.sender.settled();
  assert.equal(r.sender.seal(), 2);
  assert.deepEqual(r.sender.part(1, 0), { code: "travel_seal_stale", seal: 2 });
  assert.deepEqual(r.sender.part(3, 0), { code: "travel_seal_stale", seal: 2 });
  const p = r.sender.part(2, 2);
  assert.ok("part" in p && p.count === 3);
  assert.deepEqual(r.sender.part(2, 3), { code: "travel_part_missing" });
  assert.deepEqual(r.sender.part(2, -1), { code: "travel_part_missing" });
});

test("the same note: no new seal; a new note: seal + 1 and the old files gone; the parts are 0600 in 0700", async (t) => {
  const r = rig(t, { size: PART_PLAIN + 1 });
  const dir = r.dir as string;
  const a = sealNote(OUT, pair().pub, SERVING, ORIGIN.pub);
  assert.equal(await r.sender.note(a), "sealed");
  assert.equal(await r.sender.note(a), "same");
  await r.sender.settled();
  assert.equal(r.sender.seal(), 1);
  assert.deepEqual(readdirSync(dir).sort(), ["1-0.part", "1-1.part", "seal.json"]);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600, f);
  const b = sealNote(OUT, pair().pub, SERVING, ORIGIN.pub);
  assert.equal(await r.sender.note(b), "sealed");
  await r.sender.settled();
  assert.equal(r.sender.seal(), 2);
  assert.deepEqual(readdirSync(dir).sort(), ["2-0.part", "2-1.part", "seal.json"]);
  assert.equal(JSON.parse(readFileSync(join(dir, "seal.json"), "utf8")).seal, 2);
  assert.deepEqual(r.link.sent.filter((s) => s.kind === "ready").map((s) => s.body.seal), [1, 2]);
});

test("a note that does not open gives `bad` and no seal: another key, another direction, no travel key, a bundle that fails", async (t) => {
  const r = rig(t, { size: 10 });
  assert.equal(await r.sender.note("AAAA"), "bad");
  const other = pair();
  assert.equal(await r.sender.note(sealNote({ ...OUT, serving: other.pub }, pair().pub, other, ORIGIN.pub)), "bad");
  assert.equal(r.sender.seal(), 0);
  const noKey = new Sender({ dir: "out", binding: () => OUT, me: () => null, peer: SERVING.pub, folder: null, plain: async () => Buffer.alloc(1), send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(await noKey.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub)), "bad");
  const failing = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: null, plain: async () => { throw new Error("export failed"); }, send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(await failing.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub)), "bad");
  assert.equal(failing.seal(), 0);
  assert.equal(r.link.sent.length, 0);
});

test("`imported` of an old or a newer seal changes nothing, of the current one the folder goes", async (t) => {
  const r = rig(t, { size: PART_PLAIN + 1 });
  const dir = r.dir as string;
  await r.sender.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub));
  await r.sender.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub));
  await r.sender.settled();
  assert.equal(r.sender.imported(1), false);
  assert.equal(r.sender.imported(3), false);
  assert.ok(existsSync(dir));
  assert.ok("part" in r.sender.part(2, 0));
  assert.equal(r.sender.imported(2), true);
  assert.equal(existsSync(dir), false);
  assert.deepEqual(r.sender.part(2, 0), { code: "travel_part_missing" });
  assert.equal(r.sender.imported(2), false);
});

test("`restore()`: parts on disk answer pulls after a start; the same note is still the same; a new note is the next seal", async (t) => {
  const r = rig(t, { size: PART_PLAIN + 1 });
  const dir = r.dir as string;
  const note = sealNote(OUT, pair().pub, SERVING, ORIGIN.pub);
  await r.sender.note(note);
  await r.sender.settled();
  const again = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => randomBytes(10), send: async () => ok(), alive: () => true, log: () => {} });
  assert.deepEqual(again.part(1, 0), { code: "travel_part_missing" }, "before restore nothing is known");
  assert.equal(again.restore(), true);
  assert.equal(again.seal(), 1);
  const p = again.part(1, 1);
  assert.ok("part" in p && p.count === 2);
  assert.equal(await again.note(note), "same");
  assert.equal(await again.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub)), "sealed");
  assert.equal(again.seal(), 2);
  // A folder that is not a sealed state, or one that lacks a part, is not restored.
  const empty = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: join(tmp(t), "none"), plain: async () => Buffer.alloc(0), send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(empty.restore(), false);
  const memory = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: null, plain: async () => Buffer.alloc(0), send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(memory.restore(), false);
  rmSync(join(dir, "2-0.part"));
  const lacking = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => Buffer.alloc(0), send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(lacking.restore(), false);
});

test("after `take` the own key and the opened bytes are zero; a `take` that throws sends no `imported`", async (t) => {
  const kept: Buffer[] = [];
  const r = rig(t, { size: 4096, take: async (p) => { kept.push(p); assert.ok(p.some((x) => x !== 0), "the bytes are whole while take runs"); } });
  await r.receiver.ask();
  assert.equal(r.receiver.holdsKey(), true);
  await r.sender.settled();
  await r.receiver.finished();
  assert.equal(r.receiver.holdsKey(), false);
  assert.ok(kept[0].every((x) => x === 0));
  assert.ok(r.link.sent.some((s) => s.kind === "imported"));

  const bad = rig(t, { size: 4096, take: async () => { throw new Error("import failed"); } });
  await run(bad);
  assert.equal(bad.link.sent.some((s) => s.kind === "imported"), false);
  assert.ok(bad.taken[0].every((x) => x === 0));
  assert.equal(bad.receiver.holdsKey(), false);
  assert.ok(bad.log.some((l) => /import failed/.test(l)));
});

test("a part that another seal or another index answers, or that is changed, does not import", async (t) => {
  const r = rig(t, { size: PART_PLAIN + 1, wrap: async (kind, body, real) => {
    const o = await real();
    if (kind === "part" && body.index === 1 && o.outcome === "ok") {
      const part = Buffer.from(o.data.part as string, "base64");
      part[part.length - 1] ^= 1;
      return { ...o, data: { ...o.data, part: part.toString("base64") } };
    }
    return o;
  } });
  await run(r);
  assert.equal(r.taken.length, 0);
  assert.equal(r.link.sent.some((s) => s.kind === "imported"), false);
  const wrong = rig(t, { size: PART_PLAIN + 1, wrap: async (kind, _body, real) => {
    const o = await real();
    return kind === "part" && o.outcome === "ok" ? { ...o, data: { ...o.data, index: 0 } } : o;
  } });
  await run(wrong);
  assert.equal(wrong.taken.length, 0);
  assert.ok(wrong.log.some((l) => /does not fit/.test(l)));
});

test("a refusal of a part (travel_seal_stale) stops the pull and the sender's next `ready` starts it again", async (t) => {
  const r = rig(t, { size: PART_PLAIN * 2 + 1, wrap: async (kind, body, real) => (kind === "part" && body.index === 1 && body.seal === 1
    ? { outcome: "refused", code: "travel_seal_stale", data: { seal: 2 } } : real()) });
  await r.receiver.ask();
  await r.sender.settled();
  await r.receiver.finished();
  assert.deepEqual(r.receiver.progress(), { done: 1, all: 3 });
  await r.receiver.ask();
  await r.sender.settled();
  await r.receiver.finished();
  assert.equal(r.taken.length, 1);
});

test("no log line holds a part, a note, a key, the travel's key or a byte of the bundle", async (t) => {
  const r = rig(t, { size: PART_PLAIN + 5, retries: 3 });
  await run(r);
  const secrets = [r.plain.subarray(0, 24).toString("base64"), r.plain.subarray(0, 12).toString("hex"), TRAVEL, ORIGIN.pub.toString("base64"), SERVING.pub.toString("base64")];
  for (const s of r.link.sent.filter((x) => x.kind === "key").map((x) => String(x.body.note))) secrets.push(s);
  assert.ok(r.log.length > 0);
  for (const l of r.log) for (const s of secrets) assert.ok(!l.includes(s), `a log line holds a secret: ${l}`);
});

const PEER_DOWN = (kind: TravelKind, body: Record<string, unknown>, seal: number, index: number) => kind === "part" && body.seal === seal && body.index === index;

test("a higher seal during a slow part ends the old retry at once, with the carrier's own until", async (t) => {
  let now = 0;
  // Only the carrier's backoff waits (at most 60 s) move the clock; its race against the deadline does not.
  const carrier = new TravelCarrier({ log: () => {}, clock: () => now, sleep: (ms) => new Promise((res) => { setTimeout(() => { if (ms <= 60_000) now += ms; res(); }, 1); }) });
  let slow = 0;
  const r = rig(t, { size: PART_PLAIN * 2 + 1, untilFn: (f) => carrier.until(f, 600_000), wrap: async (kind, body, real) => {
    if (PEER_DOWN(kind, body, 1, 1)) { slow++; return { outcome: "unreachable" }; }
    return real();
  } });
  await r.receiver.ask();
  await until(() => slow >= 2);
  await r.receiver.ask();
  await r.sender.settled();
  await r.receiver.finished();
  assert.equal(r.taken.length, 1, "the pull of seal 2 ran");
  assert.ok(now < 120_000, `the old retry ended at once, not at its deadline (clock ${now})`);
  assert.ok(slow <= 6, `the old seal was asked ${slow} times`);
});

test("a note that repeats after `imported` seals nothing; only a new note seals again", async (t) => {
  const r = rig(t, { size: 10 });
  await run(r);
  const note = String(r.link.sent.find((s) => s.kind === "key")?.body.note);
  assert.equal(r.plains(), 1);
  assert.equal(existsSync(r.dir as string), false);
  assert.equal(await r.sender.note(note), "same");
  await r.sender.settled();
  assert.equal(r.plains(), 1, "no export");
  assert.equal(existsSync(r.dir as string), false, "no new files");
  assert.equal(r.sender.seal(), 1);
  assert.equal(await r.sender.note(sealNote(OUT, pair().pub, SERVING, ORIGIN.pub)), "sealed");
  assert.equal(r.sender.seal(), 2);
});

test("a higher ready during take: the take that completed is confirmed for both seals, and nothing is imported twice", async (t) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((res) => { release = res; });
  let inTake = false;
  const r = rig(t, { size: PART_PLAIN + 1, take: async () => { inTake = true; await gate; } });
  await r.receiver.ask();
  await until(() => inTake);
  await r.receiver.ask();
  await r.sender.settled();
  assert.equal(r.sender.seal(), 2);
  release();
  await r.receiver.finished();
  assert.equal(r.taken.length, 1);
  assert.deepEqual(r.link.sent.filter((s) => s.kind === "imported").map((s) => s.body.seal), [1, 2]);
  assert.ok(r.requests.every((q) => q.body.seal === 1), "seal 2 is not pulled");
  assert.equal(existsSync(r.dir as string), false, "the sender's parts are gone");
  assert.equal(r.receiver.holdsKey(), false);
});

test("a ready of a newer seal after the import is confirmed, not pulled; an older one is ignored", async (t) => {
  const r = rig(t, { size: 10 });
  await run(r);
  const before = r.link.sent.length;
  r.receiver.ready(1, 1);
  assert.equal(r.link.sent.length, before);
  r.receiver.ready(5, 2);
  await until(() => r.link.sent.some((s) => s.kind === "imported" && s.body.seal === 5));
  assert.equal(r.requests.length, 1);
});

test("an alive() that turns false mid-pull zeroes the parts and drops the own key; so does a missing travel key at the end", async (t) => {
  let live = true;
  const r = rig(t, { size: PART_PLAIN * 4 + 1, alive: () => live, wrap: async (kind, body, real) => { if (kind === "part" && body.index === 2) live = false; return real(); } });
  await r.receiver.ask();
  await r.sender.settled();
  await r.receiver.finished();
  assert.deepEqual(r.receiver.progress(), { done: 0, all: 0 });
  assert.equal(r.receiver.holdsKey(), false);
  assert.equal(r.taken.length, 0);

  let key: Pair | null = SERVING;
  const link = new FakeLink();
  const sender = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: null, plain: async () => randomBytes(10), send: link.sender("a"), alive: () => true, log: () => {} });
  const receiver = new Receiver({ dir: "out", binding: () => OUT, me: () => key, peer: ORIGIN.pub, alive: () => true, log: () => {}, take: async () => {},
    send: async (kind, body) => { const o = await link.sender("b")(kind, body); if (kind === "part") key = null; return o; } });
  link.on("a", senderHandler(sender, TRAVEL, "out"));
  link.on("b", receiverHandler(receiver));
  await receiver.ask();
  await sender.settled();
  await receiver.finished();
  assert.equal(receiver.holdsKey(), false);
  assert.deepEqual(receiver.progress(), { done: 0, all: 0 });
});

test("a seal outside 1 to 2^31 - 1 is refused by the receiver and by restore()", async (t) => {
  const requests: TravelKind[] = [];
  const receiver = new Receiver({ dir: "out", binding: () => OUT, me: () => SERVING, peer: ORIGIN.pub, send: async (kind) => { requests.push(kind); return ok(); }, alive: () => true, log: () => {}, take: async () => {} });
  await receiver.ask();
  receiver.ready(2 ** 31, 1);
  receiver.ready(0, 1);
  assert.deepEqual(receiver.progress(), { done: 0, all: 0 });
  assert.deepEqual(requests, ["key"]);
  const dir = tmp(t);
  writeFileSync(join(dir, "seal.json"), JSON.stringify({ v: 1, seal: 2 ** 31, count: 1, note: "x" }));
  writeFileSync(join(dir, `${2 ** 31}-0.part`), "x");
  const s = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => Buffer.alloc(0), send: async () => ok(), alive: () => true, log: () => {} });
  assert.equal(s.restore(), false);
  assert.equal(s.seal(), 0);
});

test("restore() refuses a damaged seal.json, a bad count or a bad note, and removes the folder's parts; it sweeps strays and sets state after", async (t) => {
  const mk = (meta: string | null, names: string[]) => {
    const dir = tmp(t);
    if (meta !== null) writeFileSync(join(dir, "seal.json"), meta);
    for (const n of names) writeFileSync(join(dir, n), "x");
    const s = new Sender({ dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => Buffer.alloc(0), send: async () => ok(), alive: () => true, log: () => {} });
    return { dir, s };
  };
  for (const meta of ["{", JSON.stringify({ v: 1, seal: 1, count: 0, note: "n" }), JSON.stringify({ v: 1, seal: 1, count: 257, note: "n" }), JSON.stringify({ v: 1, seal: 1, count: 1, note: 5 }), null]) {
    const { dir, s } = mk(meta, ["1-0.part", "2-0.part"]);
    assert.equal(s.restore(), false, String(meta));
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".part")), [], "no part is left");
    assert.equal(s.seal(), 0);
  }
  const good = JSON.stringify({ v: 1, seal: 2, count: 2, note: "n" });
  const { dir, s } = mk(good, ["1-0.part", "2-0.part", "2-1.part", "2-2.part"]);
  assert.equal(s.restore(), true);
  assert.deepEqual(readdirSync(dir).sort(), ["2-0.part", "2-1.part", "seal.json"], "a part of another seal and one at an index of count or more go");
  assert.equal(s.seal(), 2);
});

test("a peer's refusal code reaches the log only when it is one of C12's codes", async (t) => {
  const r = rig(t, { size: 10, wrap: async (kind, body, real) => (kind === "part" ? { outcome: "refused", code: "VAL-secret-code", data: {} } : real()) });
  await run(r);
  assert.ok(r.log.every((l) => !l.includes("VAL-secret-code")));
  assert.ok(r.log.some((l) => /another code/.test(l)));
  const known = rig(t, { size: 10, wrap: async (kind, body, real) => (kind === "part" ? { outcome: "refused", code: "travel_ended", data: {} } : real()) });
  await run(known);
  assert.ok(known.log.some((l) => l.includes("travel_ended")));
});

test("the pay key: the receiver's note carries it and the sender hands it on after the seal; no key gives null; a newer note gives the newer key", async (t) => {
  const seen: (Buffer | null)[] = [];
  const PAY = pair(), NEWER = pair();
  let pay: Buffer | null = PAY.pub;
  const r = rig(t, { size: 100, pay: () => pay, onNote: (k) => seen.push(k) });
  await run(r);
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.equals(PAY.pub));
  assert.equal(r.taken.length, 1, "the bundle still comes out whole");
  // A restart of the receiver's side: a new note with no pay key, then one with a newer key.
  pay = null;
  await run(r);
  pay = NEWER.pub;
  await run(r);
  assert.equal(seen.length, 3);
  assert.equal(seen[1], null);
  assert.ok(seen[2]!.equals(NEWER.pub));
});

test("a callback of the pay key that throws leaves the seal and one log line without a key", async (t) => {
  const r = rig(t, { size: 100, pay: () => pair().pub, onNote: () => { throw new Error("boom"); } });
  await run(r);
  assert.equal(r.taken.length, 1);
  assert.ok(r.log.includes("travel flow (out): the pay key of a note could not be kept"));
});
