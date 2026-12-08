// HPKE (RFC 9180) in its auth mode, mode_auth 0x02: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, and AES-128-GCM (aead 1)
// or AES-256-GCM (aead 2) by one code path (the design, 6.5). No PSK: psk and psk_id are empty. RFC 9180's Appendix
// A.1.3 is the test vector (test/vectors/hpke-auth.json).
//
// Every function throws on each failure, with no key, value or plain text in its message.

import { createCipheriv, createDecipheriv, generateKeyPairSync, type KeyObject } from "node:crypto";
import { underNodeTest } from "../../options.ts";
import { dh, KEM_SUITE, labeledExpand, labeledExtract, publicRaw, zero } from "../signins/seal.ts";

export type Aead = 0x0001 | 0x0002;
export type Pair = { key: KeyObject; pub: Buffer };
/** The roles of RFC 9180, 5.2. `close` zeroes the key, the base nonce and the exporter secret; each later call throws. */
export type SenderContext = { enc: Buffer; seal(aad: Buffer, pt: Buffer): Buffer; export(ctx: Buffer, length: number): Buffer; close(): void };
export type ReceiverContext = { open(aad: Buffer, ct: Buffer): Buffer; export(ctx: Buffer, length: number): Buffer; close(): void };

const MODE_AUTH = 0x02;
const N_SECRET = 32, N_H = 32, N_N = 12, N_T = 16;
const EMPTY = Buffer.alloc(0);
const AEADS: Record<Aead, { cipher: "aes-128-gcm" | "aes-256-gcm"; nk: number }> = { 1: { cipher: "aes-128-gcm", nk: 16 }, 2: { cipher: "aes-256-gcm", nk: 32 } };

const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
function aeadOf(aead: Aead) {
  if (aead !== 0x0001 && aead !== 0x0002) throw new Error("not an AEAD");
  return AEADS[aead];
}
const suiteOf = (aead: Aead) => Buffer.concat([Buffer.from("HPKE"), u16(0x0020), u16(0x0001), u16(aead)]);

/** DH(a, pa) and DH(b, pb); an all-zero result throws (RFC 9180, 7.1.4). */
function twoDh(a: KeyObject, pa: Buffer, b: KeyObject, pb: Buffer): Buffer[] {
  const out: Buffer[] = [];
  try {
    out.push(dh(a, pa));
    out.push(dh(b, pb));
    return out;
  } catch { zero(...out); throw new Error("the key agreement fails"); }
}
function newPair(): Pair {
  const { privateKey } = generateKeyPairSync("x25519");
  return { key: privateKey, pub: publicRaw(privateKey) };
}
function extractAndExpand(dhs: Buffer[], kemContext: Buffer): Buffer {
  const ikm = Buffer.concat(dhs);
  let prk: Buffer | null = null;
  try {
    prk = labeledExtract(KEM_SUITE, EMPTY, "eae_prk", ikm);
    return labeledExpand(KEM_SUITE, prk, "shared_secret", kemContext, N_SECRET);
  } finally { zero(ikm, prk, ...dhs); }
}

function encap(pkR: Buffer, skS: Pair, e: Pair): { shared: Buffer; enc: Buffer } {
  const enc = Buffer.from(e.pub);
  return { shared: extractAndExpand(twoDh(e.key, pkR, skS.key, pkR), Buffer.concat([enc, pkR, skS.pub])), enc };
}

/** AuthEncap (RFC 9180, 4.1), with a new ephemeral key. */
export const authEncap = (pkR: Buffer, skS: Pair): { shared: Buffer; enc: Buffer } => encap(pkR, skS, newPair());

/** AuthDecap (RFC 9180, 4.1). */
export function authDecap(enc: Buffer, skR: Pair, pkS: Buffer): Buffer {
  return extractAndExpand(twoDh(skR.key, enc, skR.key, pkS), Buffer.concat([enc, skR.pub, pkS]));
}

/** KeySchedule (RFC 9180, 5.1) of mode_auth with no PSK. */
export function keySchedule(shared: Buffer, info: Buffer, aead: Aead): { key: Buffer; baseNonce: Buffer; exporter: Buffer } {
  const { nk } = aeadOf(aead);
  const suite = suiteOf(aead);
  const context = Buffer.concat([Buffer.from([MODE_AUTH]), labeledExtract(suite, EMPTY, "psk_id_hash", EMPTY), labeledExtract(suite, EMPTY, "info_hash", info)]);
  const secret = labeledExtract(suite, shared, "secret", EMPTY);
  try {
    return { key: labeledExpand(suite, secret, "key", context, nk), baseNonce: labeledExpand(suite, secret, "base_nonce", context, N_N), exporter: labeledExpand(suite, secret, "exp", context, N_H) };
  } finally { zero(secret); }
}

function contextOf(enc: Buffer, shared: Buffer, info: Buffer, aead: Aead) {
  const { cipher } = aeadOf(aead);
  const suite = suiteOf(aead);
  let ks: ReturnType<typeof keySchedule>;
  try { ks = keySchedule(shared, info, aead); } finally { zero(shared); }
  const { key, baseNonce, exporter } = ks;
  let seq = 0, closed = false;
  const nonce = () => {
    if (closed) throw new Error("the context is closed");
    if (seq >= Number.MAX_SAFE_INTEGER) throw new Error("the message limit is reached");
    const n = Buffer.alloc(N_N);
    n.writeBigUInt64BE(BigInt(seq), N_N - 8);
    for (let i = 0; i < N_N; i++) n[i] ^= baseNonce[i];
    return n;
  };
  return {
    enc,
    seal(aad: Buffer, pt: Buffer) {
      const c = createCipheriv(cipher, key, nonce(), { authTagLength: N_T });
      c.setAAD(aad);
      const ct = Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
      seq++;
      return ct;
    },
    open(aad: Buffer, ct: Buffer) {
      const n = nonce();
      if (ct.length < N_T) throw new Error("the seal does not open");
      const d = createDecipheriv(cipher, key, n, { authTagLength: N_T });
      d.setAAD(aad);
      d.setAuthTag(ct.subarray(ct.length - N_T));
      const head = d.update(ct.subarray(0, ct.length - N_T));
      let tail: Buffer;
      try { tail = d.final(); } catch { zero(head); throw new Error("the seal does not open"); }
      seq++;
      try { return Buffer.concat([head, tail]); } finally { zero(head, tail); }
    },
    export(ctx: Buffer, length: number) {
      if (closed) throw new Error("the context is closed");
      if (!Number.isInteger(length) || length < 1 || length > 255 * N_H) throw new Error("not an export length");
      return labeledExpand(suite, exporter, "sec", ctx, length);
    },
    close() {
      closed = true;
      zero(key, baseNonce, exporter);
    },
  };
}

type SenderSetup = { pkR: Buffer; info: Buffer; skS: Pair; aead: Aead };
function sender(o: SenderSetup, e: Pair): SenderContext {
  aeadOf(o.aead);
  const { shared, enc } = encap(o.pkR, o.skS, e);
  const c = contextOf(enc, shared, o.info, o.aead);
  return { enc: c.enc, seal: c.seal, export: c.export, close: c.close };
}

/** SetupAuthS (RFC 9180, 5.1.3), with a new ephemeral key. */
export const setupAuthS = (o: SenderSetup): SenderContext => sender(o, newPair());

/** SetupAuthR (RFC 9180, 5.1.3). */
export function setupAuthR(o: { enc: Buffer; skR: Pair; pkS: Buffer; info: Buffer; aead: Aead }): ReceiverContext {
  aeadOf(o.aead);
  const c = contextOf(Buffer.from(o.enc), authDecap(o.enc, o.skR, o.pkS), o.info, o.aead);
  return { open: c.open, export: c.export, close: c.close };
}

export function testOnly(): void {
  if (!underNodeTest()) throw new Error("a test hook only");
}

/**
 * A fixed ephemeral key, for the test vectors only: two seals under one ephemeral key and one info share their key and
 * their nonces.
 */
export const testHooks = {
  authEncap(pkR: Buffer, skS: Pair, eph: Pair): { shared: Buffer; enc: Buffer } { testOnly(); return encap(pkR, skS, eph); },
  setupAuthS(o: SenderSetup, eph: Pair): SenderContext { testOnly(); return sender(o, eph); },
};
