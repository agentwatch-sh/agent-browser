// The travel's seal (src/service/travel/seal.ts; the design, 6.5; C12, "The seal and the bundle"): the key note and the
// bundle's parts. TEST keys only: each key here is a new X25519 key of the test.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, generateKeyPairSync, randomBytes } from "node:crypto";
import { BUNDLE_MAX, COUNT_MAX, NOTE_MAX, openNote, openParts, PART_MAX, PART_PLAIN, sealNote, sealParts, type Binding } from "../src/service/travel/seal.ts";
import { setupAuthR, type Pair } from "../src/service/travel/hpke.ts";
import { bindingInfo, publicRaw } from "../src/service/signins/seal.ts";

const pair = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const ORIGIN = pair(), SERVING = pair(), OWN = pair(), OTHER = pair();
const OUT: Binding = { travel: "t-0123456789abcdef", dir: "out", repo: "owner/repo", origin: ORIGIN.pub, serving: SERVING.pub };
const BACK: Binding = { ...OUT, dir: "back" };
const MiB = 1024 * 1024;
/** The texts that a failure may have: none holds a key, a value or a plain text. */
const FIXED = new Set(["not a binding", "the keys do not fit the binding", "not a seal number", "the bundle is too large", "not a key", "not a note",
  "the note does not open", "not a part", "the parts do not open"]);
const fails = (f: () => unknown, what: string) => assert.throws(f, (e: unknown) => e instanceof Error && FIXED.has(e.message), what);

test("the values: a part of at most 524288 bytes holds 524240 plain bytes; 256 parts; a bundle of 64 MiB; a note of 4096 characters", () => {
  assert.deepEqual([PART_MAX, PART_PLAIN, COUNT_MAX, BUNDLE_MAX, NOTE_MAX], [524_288, 524_240, 256, 67_108_864, 4096]);
  assert.equal(PART_MAX - PART_PLAIN, 32 + 16);
  assert.ok(Math.ceil(BUNDLE_MAX / PART_PLAIN) <= COUNT_MAX);
});

test("a part is enc || AES-256-GCM under the context's exported key; its nonce is 8 zero bytes || the index, its AD the label, travel, dir, seal, index and count", () => {
  const plain = randomBytes(PART_PLAIN + 10);
  const parts = sealParts(OUT, 7, plain, ORIGIN, OWN.pub);
  assert.equal(parts.length, 2);
  const enc = parts[0].subarray(0, 32);
  assert.ok(parts[1].subarray(0, 32).equals(enc));
  const info = bindingInfo("browser-travel", { travel: OUT.travel, dir: "out", repo: OUT.repo, origin: ORIGIN.pub.toString("base64"), serving: SERVING.pub.toString("base64"), seal: "7" });
  assert.equal(info.toString("latin1").split("\u0000")[0], "agentwatch-browser-travel-v1");
  const key = setupAuthR({ enc, skR: OWN, pkS: ORIGIN.pub, info, aead: 0x0002 }).export(Buffer.from("agentwatch-browser-travel-parts-v1"), 32);
  const got = parts.map((p, i) => {
    const nonce = Buffer.concat([Buffer.alloc(8), Buffer.from([0, 0, 0, i])]);
    const d = createDecipheriv("aes-256-gcm", key, nonce);
    d.setAAD(Buffer.from(JSON.stringify(["agentwatch-browser-travel-part-v1", OUT.travel, "out", 7, i, 2])));
    d.setAuthTag(p.subarray(p.length - 16));
    return Buffer.concat([d.update(p.subarray(32, p.length - 16)), d.final()]);
  });
  assert.equal(got[0].length, PART_PLAIN);
  assert.ok(Buffer.concat(got).equals(plain));
});

test("3 MiB: 7 parts of at most 524288 bytes that open to the same bytes", () => {
  const plain = randomBytes(3 * MiB);
  const parts = sealParts(OUT, 1, plain, ORIGIN, OWN.pub);
  assert.equal(parts.length, 7);
  for (const p of parts.slice(0, 6)) assert.equal(p.length, PART_MAX);
  assert.ok(parts[6].length <= PART_MAX);
  assert.ok(openParts(OUT, 1, parts, OWN, ORIGIN.pub).equals(plain));
  // The way back: the serving box seals, to the origin's own key.
  const back = sealParts(BACK, 1, plain, SERVING, OWN.pub);
  assert.equal(back.length, 7);
  assert.ok(openParts(BACK, 1, back, OWN, SERVING.pub).equals(plain));
});

test("an empty bundle is one part; over 67108864 bytes throws", () => {
  const parts = sealParts(OUT, 1, Buffer.alloc(0), ORIGIN, OWN.pub);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].length, 32 + 16);
  assert.equal(openParts(OUT, 1, parts, OWN, ORIGIN.pub).length, 0);
  fails(() => sealParts(OUT, 1, Buffer.alloc(BUNDLE_MAX + 1), ORIGIN, OWN.pub), "over 64 MiB");
});

test("none of these opens: two parts swapped, a changed byte, a missing or an extra part, a part of seal 1 among seal 2's, another travel, dir, repo or key, another sender", () => {
  const plain = randomBytes(3 * PART_PLAIN - 5);
  const eph = pair();
  const s1 = sealParts(OUT, 1, plain, ORIGIN, OWN.pub, eph);
  const s2 = sealParts(OUT, 2, plain, ORIGIN, OWN.pub, eph);
  assert.ok(s1[0].subarray(0, 32).equals(s2[0].subarray(0, 32)), "the same enc: only the info tells the seals apart");
  assert.ok(openParts(OUT, 2, s2, OWN, ORIGIN.pub).equals(plain));
  const open = (parts: Buffer[], o: { b?: Binding; seal?: number; me?: Pair; from?: Buffer } = {}) => () => openParts(o.b ?? OUT, o.seal ?? 2, parts, o.me ?? OWN, o.from ?? ORIGIN.pub);
  fails(open([s2[1], s2[0], s2[2]]), "two parts swapped");
  for (const [i, at] of [[0, 0], [0, 40], [1, 100], [2, s2[2].length - 1]]) {
    const parts = s2.map((p) => Buffer.from(p));
    parts[i][at] ^= 1;
    fails(open(parts), `a changed byte: part ${i}, byte ${at}`);
  }
  fails(open([s2[0], s2[1]]), "the last part missing");
  fails(open([s2[0], s2[2]]), "a middle part missing");
  fails(open([...s2, s2[2]]), "an extra part");
  fails(open([...s2, sealParts(OUT, 2, Buffer.alloc(1), ORIGIN, OWN.pub, eph)[0]]), "an extra part of the same seal's context");
  fails(open([s2[0], s1[1], s2[2]]), "a part of seal 1 among seal 2's");
  fails(open([s2[0], sealParts(OUT, 2, plain, ORIGIN, OWN.pub)[1], s2[2]]), "a part of another seal 2");
  fails(open(s1), "seal 1's parts as seal 2");
  fails(open(s2, { seal: 3 }), "another seal number");
  fails(open(s2, { b: { ...OUT, travel: "t-0123456789abcdee" } }), "another travel");
  fails(open(s2, { b: BACK, from: SERVING.pub }), "another dir");
  fails(open(s2, { b: { ...OUT, repo: "owner/other" } }), "another repo");
  fails(open(s2, { b: { ...OUT, serving: OTHER.pub } }), "another serving key");
  fails(open(s2, { me: OTHER }), "another own key");
  fails(open(s2, { from: OTHER.pub }), "another sender, not the binding's");
  // Another sender with its own key in its binding: the receiver opens with its own binding and the pinned key.
  const forged = sealParts({ ...OUT, origin: OTHER.pub }, 2, plain, OTHER, OWN.pub, eph);
  fails(open(forged), "another sender");
  fails(open(forged, { b: { ...OUT, origin: OTHER.pub }, from: ORIGIN.pub }), "another sender, the pinned key given");
});

test("the form: no part or more than 256, a part over 524288 bytes or under 48, more than 64 MiB in all, a seal outside 1 to 2^31 - 1, a binding that does not fit", () => {
  const parts = sealParts(OUT, 1, randomBytes(100), ORIGIN, OWN.pub);
  fails(() => openParts(OUT, 1, [], OWN, ORIGIN.pub), "no part");
  fails(() => openParts(OUT, 1, Array(COUNT_MAX + 1).fill(parts[0]), OWN, ORIGIN.pub), "257 parts");
  fails(() => openParts(OUT, 1, [Buffer.concat([parts[0], Buffer.alloc(PART_MAX - parts[0].length + 1)])], OWN, ORIGIN.pub), "a part over 524288 bytes");
  fails(() => openParts(OUT, 1, [parts[0].subarray(0, 47)], OWN, ORIGIN.pub), "a part under 48 bytes");
  const full = Buffer.alloc(PART_MAX);
  parts[0].copy(full, 0, 0, 32);
  fails(() => openParts(OUT, 1, Array(Math.ceil(BUNDLE_MAX / PART_PLAIN) + 1).fill(full), OWN, ORIGIN.pub), "more than 64 MiB in all");
  for (const seal of [0, -1, 1.5, 2 ** 31, Number.NaN]) {
    fails(() => sealParts(OUT, seal, Buffer.alloc(1), ORIGIN, OWN.pub), `seal ${seal}`);
    fails(() => openParts(OUT, seal, parts, OWN, ORIGIN.pub), `seal ${seal}`);
  }
  assert.equal(sealParts(OUT, 2 ** 31 - 1, Buffer.alloc(1), ORIGIN, OWN.pub).length, 1);
  fails(() => sealParts(OUT, 1, Buffer.alloc(1), SERVING, OWN.pub), "the serving box seals the way out");
  fails(() => sealParts(BACK, 1, Buffer.alloc(1), ORIGIN, OWN.pub), "the origin seals the way back");
  fails(() => sealParts({ ...OUT, dir: "up" as "out" }, 1, Buffer.alloc(1), ORIGIN, OWN.pub), "another dir");
  fails(() => sealParts({ ...OUT, origin: ORIGIN.pub.subarray(1) }, 1, Buffer.alloc(1), ORIGIN, OWN.pub), "a key of 31 bytes");
  fails(() => sealParts({ ...OUT, travel: "" }, 1, Buffer.alloc(1), ORIGIN, OWN.pub), "no travel");
  fails(() => sealParts({ ...OUT, repo: "owner/répo" }, 1, Buffer.alloc(1), ORIGIN, OWN.pub), "a repo that is not printable ASCII");
});

test("the note: at most 4096 characters; it opens only with the pinned sender key and the same binding", () => {
  // The way out: the serving box sends its own key's public half to the origin.
  const note = sealNote(OUT, OWN.pub, SERVING, ORIGIN.pub);
  assert.ok(note.length <= NOTE_MAX);
  assert.equal(Buffer.from(note, "base64").toString("base64"), note);
  assert.ok(openNote(OUT, note, ORIGIN, SERVING.pub).equals(OWN.pub));
  assert.notEqual(sealNote(OUT, OWN.pub, SERVING, ORIGIN.pub), note, "a new ephemeral key for each note");
  // The way back: the origin sends its own key's public half to the serving box.
  const back = sealNote(BACK, OWN.pub, ORIGIN, SERVING.pub);
  assert.ok(openNote(BACK, back, SERVING, ORIGIN.pub).equals(OWN.pub));
  fails(() => openNote(OUT, back, ORIGIN, SERVING.pub), "a back note as an out note");

  fails(() => openNote(OUT, note, ORIGIN, OTHER.pub), "another pinned key");
  fails(() => openNote(OUT, note, OTHER, SERVING.pub), "another recipient");
  for (const b of [{ ...OUT, travel: "t-0123456789abcdee" }, { ...OUT, repo: "owner/other" }, { ...OUT, origin: OTHER.pub }]) {
    fails(() => openNote(b, note, b.origin === OTHER.pub ? OTHER : ORIGIN, SERVING.pub), "another binding");
  }
  // Another sender with its own key in its binding.
  const forged = sealNote({ ...OUT, serving: OTHER.pub }, OWN.pub, OTHER, ORIGIN.pub);
  fails(() => openNote(OUT, forged, ORIGIN, SERVING.pub), "another sender");
  const changed = Buffer.from(note, "base64");
  changed[40] ^= 1;
  fails(() => openNote(OUT, changed.toString("base64"), ORIGIN, SERVING.pub), "a changed byte");
  fails(() => openNote(OUT, "A".repeat(NOTE_MAX + 4), ORIGIN, SERVING.pub), "over 4096 characters");
  fails(() => openNote(OUT, `${note} `, ORIGIN, SERVING.pub), "not base64 in its one form");
  fails(() => openNote(OUT, note.slice(0, -4), ORIGIN, SERVING.pub), "a short note");
  fails(() => openNote(OUT, 7 as unknown as string, ORIGIN, SERVING.pub), "not a string");
  fails(() => sealNote(OUT, OWN.pub.subarray(1), SERVING, ORIGIN.pub), "an own key of 31 bytes");
  fails(() => sealNote(OUT, OWN.pub, ORIGIN, SERVING.pub), "the origin sends the out note");
});
