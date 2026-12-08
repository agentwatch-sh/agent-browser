// HPKE's auth mode (src/service/travel/hpke.ts) against RFC 9180's own test vector: test/vectors/hpke-auth.json, copied
// from the RFC's text, Appendix A.1.3 (DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, mode 2). The vector's keys
// are the RFC's published test keys.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { authDecap, authEncap, keySchedule, setupAuthR, setupAuthS, type Pair } from "../src/service/travel/hpke.ts";
import { privateKeyOf, publicRaw } from "../src/service/signins/seal.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/hpke-auth.json", import.meta.url), "utf8"));
const S = V.setup;
const hex = (h: string) => Buffer.from(h, "hex");
const pairOf = (sk: string): Pair => { const key = privateKeyOf(hex(sk)); return { key, pub: publicRaw(key) }; };
const E = pairOf(S.skEm), R = pairOf(S.skRm), SND = pairOf(S.skSm);
const INFO = hex(S.info);
const fresh = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
/** The texts that a failure may have: none holds a key, a value or a plain text. */
const FIXED = new Set(["the seal does not open", "the key agreement fails", "not an export length"]);
const fails = (f: () => unknown) => assert.throws(f, (e: unknown) => e instanceof Error && FIXED.has(e.message));

test("the vector is A.1.3: mode 2, DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM; its secret keys give its public keys", () => {
  assert.deepEqual([S.mode, S.kem_id, S.kdf_id, S.aead_id], [2, 32, 1, 1]);
  assert.equal(E.pub.toString("hex"), S.pkEm);
  assert.equal(R.pub.toString("hex"), S.pkRm);
  assert.equal(SND.pub.toString("hex"), S.pkSm);
});

test("A.1.3 with skEm, skSm and skRm: authEncap gives enc and shared_secret, authDecap the same, keySchedule key, base_nonce and exporter_secret", () => {
  const { shared, enc } = authEncap(R.pub, SND, E);
  assert.equal(enc.toString("hex"), S.enc);
  assert.equal(shared.toString("hex"), S.shared_secret);
  assert.equal(authDecap(enc, R, SND.pub).toString("hex"), S.shared_secret);
  const ks = keySchedule(shared, INFO, 0x0001);
  assert.equal(ks.key.toString("hex"), S.key);
  assert.equal(ks.baseNonce.toString("hex"), S.base_nonce);
  assert.equal(ks.exporter.toString("hex"), S.exporter_secret);
});

test("A.1.3.1: each ct, and open gives each pt", () => {
  assert.deepEqual(V.encryptions.map((x: any) => x.sequence_number), [0, 1]);
  const s = setupAuthS({ pkR: R.pub, info: INFO, skS: SND, aead: 0x0001, eph: E });
  assert.equal(s.enc.toString("hex"), S.enc);
  const r = setupAuthR({ enc: s.enc, skR: R, pkS: SND.pub, info: INFO, aead: 0x0001 });
  for (const x of V.encryptions) {
    const ct = s.seal(hex(x.aad), hex(x.pt));
    assert.equal(ct.toString("hex"), x.ct, `sequence ${x.sequence_number}`);
    assert.equal(r.open(hex(x.aad), hex(x.ct)).toString("hex"), x.pt, `sequence ${x.sequence_number}`);
  }
});

test("A.1.3.2: each exported value", () => {
  assert.equal(V.exports.length, 3);
  const s = setupAuthS({ pkR: R.pub, info: INFO, skS: SND, aead: 0x0001, eph: E });
  const r = setupAuthR({ enc: hex(S.enc), skR: R, pkS: SND.pub, info: INFO, aead: 0x0001 });
  for (const x of V.exports) {
    assert.equal(s.export(hex(x.exporter_context), x.L).toString("hex"), x.exported_value);
    assert.equal(r.export(hex(x.exporter_context), x.L).toString("hex"), x.exported_value);
  }
  fails(() => s.export(Buffer.alloc(0), 0));
  fails(() => s.export(Buffer.alloc(0), 255 * 32 + 1));
});

test("another pkS, another info or a changed byte does not open", () => {
  const x = V.encryptions[0];
  const open = (o: { pkS?: Buffer; info?: Buffer; enc?: Buffer; aad?: Buffer; ct?: Buffer; skR?: Pair }) =>
    setupAuthR({ enc: o.enc ?? hex(S.enc), skR: o.skR ?? R, pkS: o.pkS ?? SND.pub, info: o.info ?? INFO, aead: 0x0001 }).open(o.aad ?? hex(x.aad), o.ct ?? hex(x.ct));
  assert.equal(open({}).toString("hex"), x.pt);
  fails(() => open({ pkS: fresh().pub }));
  fails(() => open({ pkS: E.pub }));
  fails(() => open({ skR: fresh() }));
  fails(() => open({ info: Buffer.concat([INFO, Buffer.from([0])]) }));
  fails(() => open({ aad: hex(V.encryptions[1].aad) }));
  for (const at of [0, 20, hex(x.ct).length - 1]) { const ct = hex(x.ct); ct[at] ^= 1; fails(() => open({ ct })); }
  const enc = hex(S.enc); enc[5] ^= 1;
  fails(() => open({ enc }));
  fails(() => open({ ct: hex(x.ct).subarray(0, 15) }));
  fails(() => open({ enc: hex(S.enc).subarray(1) }));
  // The sequence: a receiver whose first open was the sequence 1 ct does not open sequence 0's next.
  const r = setupAuthR({ enc: hex(S.enc), skR: R, pkS: SND.pub, info: INFO, aead: 0x0001 });
  fails(() => r.open(hex(V.encryptions[1].aad), hex(V.encryptions[1].ct)));
  assert.equal(r.open(hex(x.aad), hex(x.ct)).toString("hex"), x.pt);
  fails(() => r.open(hex(x.aad), hex(x.ct)));
});

test("AES-256-GCM (aead 2) by the same path: a 32-byte key, a round trip, and no open under aead 1", () => {
  const recipient = fresh(), sender = fresh();
  const s = setupAuthS({ pkR: recipient.pub, info: INFO, skS: sender, aead: 0x0002 });
  assert.equal(s.enc.length, 32);
  const shared = authDecap(s.enc, recipient, sender.pub);
  assert.equal(keySchedule(shared, INFO, 0x0002).key.length, 32);
  const ct = s.seal(Buffer.from("ad"), Buffer.from("plain"));
  assert.equal(setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0002 }).open(Buffer.from("ad"), ct).toString(), "plain");
  fails(() => setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0001 }).open(Buffer.from("ad"), ct));
  assert.notDeepEqual(s.export(Buffer.from("x"), 32), setupAuthR({ enc: s.enc, skR: recipient, pkS: sender.pub, info: INFO, aead: 0x0001 }).export(Buffer.from("x"), 32));
});

test("a low-order public key throws", () => {
  fails(() => authEncap(Buffer.alloc(32), SND));
  fails(() => authDecap(Buffer.alloc(32), R, SND.pub));
});
