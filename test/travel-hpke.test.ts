// HPKE's auth mode (src/service/travel/hpke.ts) against RFC 9180's own test vector: test/vectors/hpke-auth.json, copied
// from the RFC's text, Appendix A.1.3 (DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, mode 2). The vector's keys
// are the RFC's published test keys. The file holds the RFC's hex values in base64 (its `encoding`), and its
// `regression_aead2` is not the RFC's: see its `source`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { authDecap, keySchedule, setupAuthR, setupAuthS, testHooks, type Pair } from "../src/service/travel/hpke.ts";
import { privateKeyOf, publicRaw } from "../src/service/signins/seal.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/hpke-auth.json", import.meta.url), "utf8"));
const S = V.setup;
const bytes = (b: string) => Buffer.from(b, "base64");
const pairOf = (sk: string): Pair => { const key = privateKeyOf(bytes(sk)); return { key, pub: publicRaw(key) }; };
const E = pairOf(S.skEm), R = pairOf(S.skRm), SND = pairOf(S.skSm);
const INFO = bytes(S.info);
const fresh = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const fails = (f: () => unknown, text: string, what?: string) => assert.throws(f, (e: unknown) => e instanceof Error && e.message === text, what);
const vectorSender = (aead: 0x0001 | 0x0002) => testHooks.setupAuthS({ pkR: R.pub, info: INFO, skS: SND, aead }, E);
const vectorReceiver = (aead: 0x0001 | 0x0002) => setupAuthR({ enc: bytes(S.enc), skR: R, pkS: SND.pub, info: INFO, aead });
/** Seal and open from sequence 0 to the last of `rows`, and check each row's ct and pt at its sequence. */
function sequences(aead: 0x0001 | 0x0002, rows: { sequence_number: number; pt: string; aad: string; ct: string }[]) {
  const s = vectorSender(aead), r = vectorReceiver(aead);
  const at = new Map(rows.map((x) => [x.sequence_number, x]));
  for (let seq = 0; seq <= Math.max(...at.keys()); seq++) {
    const x = at.get(seq);
    const aad = x ? bytes(x.aad) : Buffer.from(`Count-${seq}`), pt = x ? bytes(x.pt) : Buffer.from("filler");
    const ct = s.seal(aad, pt);
    if (x) assert.equal(ct.toString("base64"), x.ct, `sequence ${seq}`);
    const back = r.open(aad, ct);
    assert.ok(back.equals(pt), `sequence ${seq}`);
  }
}

test("the vector is A.1.3: mode 2, DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM; its secret keys give its public keys", () => {
  assert.deepEqual([S.mode, S.kem_id, S.kdf_id, S.aead_id], [2, 32, 1, 1]);
  assert.equal(E.pub.toString("base64"), S.pkEm);
  assert.equal(R.pub.toString("base64"), S.pkRm);
  assert.equal(SND.pub.toString("base64"), S.pkSm);
});

test("A.1.3 with skEm, skSm and skRm: authEncap gives enc and shared_secret, authDecap the same, keySchedule key, base_nonce and exporter_secret", () => {
  const { shared, enc } = testHooks.authEncap(R.pub, SND, E);
  assert.equal(enc.toString("base64"), S.enc);
  assert.equal(shared.toString("base64"), S.shared_secret);
  assert.equal(authDecap(enc, R, SND.pub).toString("base64"), S.shared_secret);
  const ks = keySchedule(shared, INFO, 0x0001);
  assert.equal(ks.key.toString("base64"), S.key);
  assert.equal(ks.baseNonce.toString("base64"), S.base_nonce);
  assert.equal(ks.exporter.toString("base64"), S.exporter_secret);
});

test("A.1.3.1: each ct of the sequences 0, 1, 255 and 256, and open gives each pt", () => {
  assert.deepEqual(V.encryptions.map((x: any) => x.sequence_number), [0, 1, 255, 256]);
  assert.equal(vectorSender(0x0001).enc.toString("base64"), S.enc);
  sequences(0x0001, V.encryptions);
});

test("A.1.3.2: each exported value", () => {
  assert.equal(V.exports.length, 3);
  const s = vectorSender(0x0001), r = vectorReceiver(0x0001);
  for (const x of V.exports) {
    assert.equal(s.export(bytes(x.exporter_context), x.L).toString("base64"), x.exported_value);
    assert.equal(r.export(bytes(x.exporter_context), x.L).toString("base64"), x.exported_value);
  }
  fails(() => s.export(Buffer.alloc(0), 0), "not an export length");
  fails(() => s.export(Buffer.alloc(0), 255 * 32 + 1), "not an export length");
});

test("another pkS, another info or a changed byte does not open", () => {
  const x = V.encryptions[0];
  const open = (o: { pkS?: Buffer; info?: Buffer; enc?: Buffer; aad?: Buffer; ct?: Buffer; skR?: Pair }) =>
    setupAuthR({ enc: o.enc ?? bytes(S.enc), skR: o.skR ?? R, pkS: o.pkS ?? SND.pub, info: o.info ?? INFO, aead: 0x0001 }).open(o.aad ?? bytes(x.aad), o.ct ?? bytes(x.ct));
  assert.equal(open({}).toString("base64"), x.pt);
  const NO = "the seal does not open";
  fails(() => open({ pkS: fresh().pub }), NO);
  fails(() => open({ pkS: E.pub }), NO);
  fails(() => open({ skR: fresh() }), NO);
  fails(() => open({ info: Buffer.concat([INFO, Buffer.from([0])]) }), NO);
  fails(() => open({ aad: bytes(V.encryptions[1].aad) }), NO);
  for (const at of [0, 20, bytes(x.ct).length - 1]) { const ct = bytes(x.ct); ct[at] ^= 1; fails(() => open({ ct }), NO); }
  const enc = bytes(S.enc); enc[5] ^= 1;
  fails(() => open({ enc }), NO);
  fails(() => open({ ct: bytes(x.ct).subarray(0, 15) }), NO);
  fails(() => open({ enc: bytes(S.enc).subarray(1) }), "the key agreement fails");
  // The sequence: a receiver whose first open was the sequence 1 ct does not open sequence 0's next.
  const r = vectorReceiver(0x0001);
  fails(() => r.open(bytes(V.encryptions[1].aad), bytes(V.encryptions[1].ct)), NO);
  assert.equal(r.open(bytes(x.aad), bytes(x.ct)).toString("base64"), x.pt);
  fails(() => r.open(bytes(x.aad), bytes(x.ct)), NO);
});

test("AES-256-GCM (aead 2) by the same path: a 32-byte key, a round trip, and no open under aead 1", () => {
  const recipient = fresh(), sender = fresh();
  const s = setupAuthS({ pkR: recipient.pub, info: INFO, skS: sender, aead: 0x0002 });
  assert.equal(s.enc.length, 32);
  const shared = authDecap(s.enc, recipient, sender.pub);
  assert.equal(keySchedule(shared, INFO, 0x0002).key.length, 32);
  const ct = s.seal(Buffer.from("ad"), Buffer.from("plain"));
  assert.equal(setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0002 }).open(Buffer.from("ad"), ct).toString(), "plain");
  fails(() => setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0001 }).open(Buffer.from("ad"), ct), "the seal does not open");
  assert.notDeepEqual(s.export(Buffer.from("x"), 32), setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0001 }).export(Buffer.from("x"), 32));
});

test("aead 2's regression vector (this repository's own values from A.1.3's keys, not the RFC's): key schedule, sequences, exports", () => {
  const G = V.regression_aead2;
  assert.ok(G.source.startsWith("NOT from RFC 9180"));
  assert.equal(G.aead_id, 2);
  const { shared, enc } = testHooks.authEncap(R.pub, SND, E);
  assert.equal(enc.toString("base64"), S.enc);
  const ks = keySchedule(shared, INFO, 0x0002);
  assert.deepEqual([ks.key.toString("base64"), ks.baseNonce.toString("base64"), ks.exporter.toString("base64")], [G.key, G.base_nonce, G.exporter_secret]);
  assert.equal(ks.key.length, 32);
  sequences(0x0002, G.encryptions);
  const s = vectorSender(0x0002), r = vectorReceiver(0x0002);
  for (const x of G.exports) {
    assert.equal(s.export(bytes(x.exporter_context), x.L).toString("base64"), x.exported_value);
    assert.equal(r.export(bytes(x.exporter_context), x.L).toString("base64"), x.exported_value);
  }
});

test("a low-order public key throws", () => {
  fails(() => setupAuthS({ pkR: Buffer.alloc(32), info: INFO, skS: SND, aead: 0x0001 }), "the key agreement fails");
  fails(() => authDecap(Buffer.alloc(32), R, SND.pub), "the key agreement fails");
});

test("the roles (RFC 9180, 5.2): a sender has enc, seal and export; a receiver open and export; a closed context refuses each call", () => {
  const s = vectorSender(0x0001), r = vectorReceiver(0x0001);
  assert.deepEqual(Object.keys(s).sort(), ["close", "enc", "export", "seal"]);
  assert.deepEqual(Object.keys(r).sort(), ["close", "export", "open"]);
  const x = V.encryptions[0];
  const ct = s.seal(bytes(x.aad), bytes(x.pt));
  const exported = s.export(Buffer.alloc(0), 32);
  s.close();
  r.close();
  r.close();
  const CLOSED = "the context is closed";
  fails(() => s.seal(bytes(x.aad), bytes(x.pt)), CLOSED);
  fails(() => s.export(Buffer.alloc(0), 32), CLOSED);
  fails(() => r.open(bytes(x.aad), ct), CLOSED);
  fails(() => r.export(Buffer.alloc(0), 32), CLOSED);
  assert.equal(exported.toString("base64"), V.exports[0].exported_value, "an exported value is the caller's own copy");
});

test("a fixed ephemeral key is a test hook only: setupAuthS and authEncap take none, and outside node --test the hooks throw", () => {
  const s = setupAuthS({ pkR: R.pub, info: INFO, skS: SND, aead: 0x0001, eph: E } as Parameters<typeof setupAuthS>[0]);
  assert.notEqual(s.enc.toString("base64"), S.enc);
  const code = `import { testHooks } from ${JSON.stringify(new URL("../src/service/travel/hpke.ts", import.meta.url).href)};
    for (const f of [() => testHooks.authEncap(), () => testHooks.setupAuthS()]) { try { f(); console.log("ran"); } catch (e) { console.log(e.message); } }`;
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.stdout, "a test hook only\na test hook only\n", run.stderr);
});
