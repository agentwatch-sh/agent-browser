// The flow of one direction (src/service/travel/flow.ts; the Mac profiles design, 6.5; C12, the travel's kinds `key`,
// `ready`, `part` and `imported`). TEST keys and made-up bytes only; the two sides meet over FakeLink.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicRaw } from "../src/service/signins/seal.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import type { Outcome, TravelKind } from "../src/service/travel/carrier.ts";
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
function rig(t: TestContext, o: { size: number; folder?: boolean; retries?: number; wrap?: Wrap; take?: (plain: Buffer) => Promise<void> }) {
  const plain = randomBytes(o.size);
  const log: string[] = [];
  const link = new FakeLink();
  const dir = o.folder === false ? null : join(tmp(t), "travel-out");
  const sender = new Sender({
    dir: "out", binding: () => OUT, me: () => ORIGIN, peer: SERVING.pub, folder: dir, plain: async () => Buffer.from(plain),
    send: link.sender("a"), until: retry(o.retries ?? 1), alive: () => true, log: (l) => log.push(l),
  });
  const taken: Buffer[] = [];
  const requests: { kind: TravelKind; body: Record<string, unknown> }[] = [];
  let inFlight = 0, maxInFlight = 0;
  const real = link.sender("b");
  const receiver = new Receiver({
    dir: "out", binding: () => OUT, me: () => SERVING, peer: ORIGIN.pub, until: retry(o.retries ?? 1), alive: () => true, log: (l) => log.push(l),
    send: async (kind, body) => {
      if (kind === "part") requests.push({ kind, body });
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      try { return await (o.wrap ? o.wrap(kind, body, () => real(kind, body)) : real(kind, body)); } finally { inFlight--; }
    },
    take: async (p) => { taken.push(p); await o.take?.(p); },
  });
  link.on("a", senderHandler(sender, TRAVEL, "out"));
  link.on("b", receiverHandler(receiver));
  return { plain, log, link, sender, receiver, dir, taken, requests, maxInFlight: () => maxInFlight };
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
