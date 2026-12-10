// The card's seal (src/service/travel/card-seal.ts; C12, "The card's seal"; the card-through-travel design, 4.3 steps 8
// and 9) and the pay key (pay-key.ts). The keys of the vector are RFC 9180's published test keys (Appendix A.1.3, in
// test/vectors/hpke-auth.json): the origin's travel key is the RFC's sender key, the pay key its receiver key, the ephemeral
// key its own. The card is the published test card 4242424242424242, never a real one.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { openCard, SEALED_MAX, SealedRequests, sealCard, testHooks, type CardBinding } from "../src/service/travel/card-seal.ts";
import { setupAuthR, type Pair } from "../src/service/travel/hpke.ts";
import { PayKey } from "../src/service/travel/pay-key.ts";
import { bindingInfo, privateKeyOf, publicRaw } from "../src/service/signins/seal.ts";
import type { CardBuffers } from "../src/service/pay/request.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/hpke-auth.json", import.meta.url), "utf8")).setup;
const bytes = (b: string) => Buffer.from(b, "base64");
const pairOf = (sk: string): Pair => { const key = privateKeyOf(bytes(sk)); return { key, pub: publicRaw(key) }; };
const fresh = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const EPH = pairOf(V.skEm), ORIGIN = pairOf(V.skSm), PAY = pairOf(V.skRm);
const SERVING = pairOf(Buffer.alloc(32, 9).toString("base64"));
const HASH = "0123456789abcdef".repeat(4);
const BIND: CardBinding = {
  travel: "t-0123456789abcdef", repo: "owner/repo", request: "00ff00ff00ff00ff", origin: "https://shop.example", amount: "12.50", currency: "USD", card: "test card",
  order: HASH, originKey: ORIGIN.pub, servingKey: SERVING.pub,
};
const card = (): CardBuffers => ({ holder: Buffer.from("A Tester"), number: Buffer.from("4242424242424242"), expiry: Buffer.from("12/34"), csc: Buffer.from("123"), postal: Buffer.from("12345") });
const text = (c: CardBuffers) => JSON.stringify([c.holder, c.number, c.expiry, c.csc, c.postal].map((b) => b.toString()));
const fails = (f: () => unknown, message: string, what?: string) => assert.throws(f, (e: unknown) => e instanceof Error && e.message === message, what);
const NO_OPEN = "the card does not open";
/** The vector: the RFC's keys, the fixed binding above, the test card. An independent HPKE script (Python's cryptography package) gave the same bytes. */
const VECTOR = "I/uVJXGhSiXj1ngUDNDl60eglhuxivz4WJblRTwxLnatGGzEDMOGv4kQsBZ0g7EJofeE9X5bSkaK6hXnTE7zmPsSDnrBPSXK1x5zMIF+QCJS1eWP7/H1mHXaQ3czEtg=";

test("the info is the fixed label, a NUL and the fields with sorted names; the keys are both travel keys' public halves", () => {
  const sealed = testHooks.sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub, EPH);
  const blob = bytes(sealed);
  assert.ok(blob.subarray(0, 32).equals(EPH.pub), "enc is the ephemeral key's public half: the RFC's enc");
  assert.equal(blob.subarray(0, 32).toString("base64"), V.enc);
  const info = bindingInfo("browser-travel-card", {
    travel: BIND.travel, repo: BIND.repo, origin_key: ORIGIN.pub.toString("base64"), serving_key: SERVING.pub.toString("base64"),
    request: BIND.request, origin: BIND.origin, amount: BIND.amount, currency: BIND.currency, card: BIND.card, order: HASH,
  });
  assert.equal(info.toString("latin1").split("\u0000")[0], "agentwatch-browser-travel-card-v1");
  const ctx = setupAuthR({ enc: blob.subarray(0, 32), skR: PAY, pkS: ORIGIN.pub, info, aead: 0x0002 });
  const plain = ctx.open(Buffer.alloc(0), blob.subarray(32));
  const parts: string[] = [];
  for (let at = 0; at < plain.length;) { const n = plain.readUInt16BE(at); parts.push(plain.subarray(at + 2, at + 2 + n).toString()); at += 2 + n; }
  assert.deepEqual(parts, ["A Tester", "4242424242424242", "12/34", "123", "12345"]);
});

test("the vector: a fixed binding, the RFC's keys and the test card give these sealed bytes", () => {
  const sealed = testHooks.sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub, EPH);
  assert.equal(sealed, VECTOR);
  assert.ok(sealed.length <= SEALED_MAX);
  assert.equal(text(openCard(BIND, VECTOR, PAY, ORIGIN.pub)), text(card()));
});

test("a real seal uses a new ephemeral key each time and opens to the card", () => {
  const a = sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub), b = sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub);
  assert.notEqual(a, b);
  assert.equal(text(openCard(BIND, a, PAY, ORIGIN.pub)), text(card()));
});

test("the card does not open with another request, origin, amount, currency, card name, order, travel, repo, key or sender", () => {
  const sealed = sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub);
  const other = fresh();
  const changed: [string, Partial<CardBinding>][] = [
    ["request", { request: "00ff00ff00ff00fe" }], ["origin", { origin: "https://shop.example:8443" }], ["amount", { amount: "12.51" }], ["currency", { currency: "EUR" }],
    ["card name", { card: "other card" }], ["order", { order: "f".repeat(64) }], ["travel", { travel: "t-0123456789abcdee" }], ["repo", { repo: "owner/other" }],
    ["serving key", { servingKey: other.pub }],
  ];
  for (const [what, c] of changed) fails(() => openCard({ ...BIND, ...c }, sealed, PAY, ORIGIN.pub), NO_OPEN, what);
  fails(() => openCard(BIND, sealed, other, ORIGIN.pub), NO_OPEN, "another pay key");
  const forger = fresh();
  fails(() => openCard({ ...BIND, originKey: forger.pub }, sealed, PAY, forger.pub), NO_OPEN, "another sender key");
  fails(() => openCard(BIND, sealed, PAY, forger.pub), "the keys do not fit the binding", "the pinned key is not the binding's");
  const bad = bytes(sealed);
  for (const at of [0, 40, bad.length - 1]) { const x = Buffer.from(bad); x[at] ^= 1; fails(() => openCard(BIND, x.toString("base64"), PAY, ORIGIN.pub), NO_OPEN, `byte ${at}`); }
});

test("one seal for each request: a second seal of the same request throws, another request or travel seals", () => {
  const once = new SealedRequests();
  sealCard(once, BIND, card(), ORIGIN, PAY.pub);
  fails(() => sealCard(once, BIND, card(), ORIGIN, PAY.pub), "the request's card was sealed");
  sealCard(once, { ...BIND, request: "00ff00ff00ff00fe" }, card(), ORIGIN, PAY.pub);
  sealCard(once, { ...BIND, travel: "t-0123456789abcdee" }, card(), ORIGIN, PAY.pub);
  once.forget(BIND.travel);
  sealCard(once, BIND, card(), ORIGIN, PAY.pub);
});

test("the origin's buffers of the card are zeros after a seal, and after a seal that fails", () => {
  const zeros = (c: CardBuffers) => [c.holder, c.number, c.expiry, c.csc, c.postal].every((b) => b.every((x) => x === 0));
  const once = new SealedRequests();
  const a = card();
  sealCard(once, BIND, a, ORIGIN, PAY.pub);
  assert.ok(zeros(a));
  assert.equal(a.number.length, 16, "the buffers keep their length");
  const b = card();
  fails(() => sealCard(once, BIND, b, ORIGIN, PAY.pub), "the request's card was sealed");
  assert.ok(zeros(b), "a second seal");
  for (const c of [{ ...BIND, order: "short" }, { ...BIND, originKey: SERVING.pub }, { ...BIND, amount: "12.5é" }]) {
    const d = card();
    assert.throws(() => sealCard(new SealedRequests(), c, d, ORIGIN, PAY.pub));
    assert.ok(zeros(d), "a binding that does not fit");
  }
  const e = card();
  fails(() => sealCard(new SealedRequests(), BIND, e, ORIGIN, PAY.pub.subarray(1)), "the keys do not fit the binding");
  assert.ok(zeros(e), "a pay key of 31 bytes");
});

test("a failed binding does not use up the request", () => {
  const once = new SealedRequests();
  assert.throws(() => sealCard(once, { ...BIND, order: "short" }, card(), ORIGIN, PAY.pub));
  sealCard(once, BIND, card(), ORIGIN, PAY.pub);
});

test("the form: a card over the sealed text's room, a sealed text over 4096 characters, one that is not base64 or too short", () => {
  const big = card();
  big.holder = Buffer.alloc(3000, 65);
  fails(() => sealCard(new SealedRequests(), BIND, big, ORIGIN, PAY.pub), "the card is too large");
  const sealed = sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub);
  fails(() => openCard(BIND, sealed + "A".repeat(SEALED_MAX), PAY, ORIGIN.pub), "not a sealed card", "too long");
  fails(() => openCard(BIND, "not base64!", PAY, ORIGIN.pub), "not a sealed card");
  fails(() => openCard(BIND, Buffer.alloc(47).toString("base64"), PAY, ORIGIN.pub), "not a sealed card", "under 48 bytes");
  fails(() => openCard(BIND, 5 as unknown as string, PAY, ORIGIN.pub), "not a sealed card");
});

test("no message of a failure holds a card value, a key or a sealed byte", () => {
  const sealed = sealCard(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub);
  const messages: string[] = [];
  for (const f of [() => openCard({ ...BIND, amount: "1.00" }, sealed, PAY, ORIGIN.pub), () => sealCard(new SealedRequests(), { ...BIND, order: "x" }, card(), ORIGIN, PAY.pub)]) {
    try { f(); } catch (e) { messages.push((e as Error).message); }
  }
  assert.equal(messages.length, 2);
  for (const m of messages) { assert.ok(!m.includes("4242") && !m.includes(sealed.slice(0, 12)) && !m.includes(PAY.pub.toString("base64"))); }
});

test("a fixed ephemeral key is a test hook only: sealCard takes none, and outside node --test the hook throws", () => {
  const loose = sealCard as unknown as (...a: unknown[]) => string;
  assert.ok(!bytes(loose(new SealedRequests(), BIND, card(), ORIGIN, PAY.pub, EPH)).subarray(0, 32).equals(EPH.pub));
  const code = `import { testHooks } from ${JSON.stringify(new URL("../src/service/travel/card-seal.ts", import.meta.url).href)};
    try { testHooks.sealCard(); console.log("ran"); } catch (e) { console.log(e.message); }`;
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.stdout, "a test hook only\n", run.stderr);
});

test("the pay key: a new X25519 pair; its public half is a copy; close drops the pair, and the secret bytes are zeros", () => {
  let secret: Buffer | null = null;
  const k = new PayKey((n) => { secret = Buffer.alloc(n, 7); return secret; });
  const pub = k.pub()!;
  assert.equal(pub.length, 32);
  pub.fill(0);
  assert.ok(!k.pub()!.equals(Buffer.alloc(32)), "a copy");
  assert.ok(k.pair() !== null);
  assert.ok(secret!.some((x) => x !== 0));
  k.close();
  assert.equal(k.pub(), null);
  assert.equal(k.pair(), null);
  assert.ok(secret!.every((x) => x === 0));
  k.close();
  assert.notDeepEqual(new PayKey().pub(), new PayKey().pub());
});
