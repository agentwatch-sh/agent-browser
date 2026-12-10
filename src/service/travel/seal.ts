// The travel's seal (the design, 6.5; C12, "The seal and the bundle"): the key note and the bundle's parts, by HPKE's
// auth mode (hpke.ts) with AES-256-GCM.
//
// Every function throws on each failure, with no key, value or plain text in its message.

import { createCipheriv, createDecipheriv } from "node:crypto";
import { bindingInfo, zero } from "../signins/seal.ts";
import { TRAVEL_LIMITS } from "../control.ts";
import { setupAuthR, setupAuthS, testHooks as hpkeHooks, testOnly, type Pair, type SenderContext } from "./hpke.ts";

/** A part's sealed bytes: enc (32), then at most PART_PLAIN bytes and the tag (16). */
export const PART_MAX = TRAVEL_LIMITS.part;
export const PART_PLAIN = 524_240;
export const BUNDLE_MAX = TRAVEL_LIMITS.bundle;
export const COUNT_MAX = TRAVEL_LIMITS.count;
/** The note's base64 characters (C12, `key`). */
export const NOTE_MAX = TRAVEL_LIMITS.note;

/**
 * `origin` and `serving` are the public halves of the origin's and the serving box's travel keys, whatever the `dir`. On
 * `out` the origin seals the parts and the serving box the note; on `back` the reverse.
 */
export type Binding = { travel: string; dir: "out" | "back"; repo: string; origin: Buffer; serving: Buffer };

const AEAD = 0x0002;
const ENC = 32, TAG = 16, KEY = 32;
const NOTE_LEN = ENC + KEY + TAG;
/** An `out` note with a pay key (C12, the pay key): the own key, then the pay key. */
const NOTE_PAY_LEN = NOTE_LEN + KEY;
const EMPTY = Buffer.alloc(0);
const PARTS_LABEL = Buffer.from("agentwatch-browser-travel-parts-v1");
const PART_LABEL = "agentwatch-browser-travel-part-v1";

const isKey = (k: unknown): k is Buffer => Buffer.isBuffer(k) && k.length === ENC;
function fieldsOf(b: Binding): Record<string, string> {
  if (b === null || typeof b !== "object" || typeof b.travel !== "string" || !b.travel || typeof b.repo !== "string" || !b.repo
    || (b.dir !== "out" && b.dir !== "back") || !isKey(b.origin) || !isKey(b.serving)) throw new Error("not a binding");
  return { travel: b.travel, dir: b.dir, repo: b.repo, origin: b.origin.toString("base64"), serving: b.serving.toString("base64") };
}
const partsSender = (b: Binding) => (b.dir === "out" ? b.origin : b.serving);
const noteSender = (b: Binding) => (b.dir === "out" ? b.serving : b.origin);
function fits(key: unknown, want: Buffer): void {
  if (!isKey(key) || !key.equals(want)) throw new Error("the keys do not fit the binding");
}
function sealFits(seal: number): void {
  if (!Number.isInteger(seal) || seal < 1 || seal > TRAVEL_LIMITS.seal) throw new Error("not a seal number");
}
const bundleInfo = (f: Record<string, string>, seal: number) => bindingInfo("browser-travel", { ...f, seal: String(seal) });
const nonceOf = (index: number) => { const n = Buffer.alloc(12); n.writeUInt32BE(index, 8); return n; };
const partAd = (b: Binding, seal: number, index: number, count: number) => Buffer.from(JSON.stringify([PART_LABEL, b.travel, b.dir, seal, index, count]));

/**
 * The note of `dir`'s receiver: the public half of its own key for this bundle, from its travel key to the sender's pinned
 * one. On `out` only, `pay` (the serving box's pay key) rides next to it, so the one seal proves both.
 */
export function sealNote(b: Binding, own: Buffer, from: Pair, to: Buffer, pay: Buffer | null = null): string {
  const f = fieldsOf(b);
  if (!isKey(own) || (pay !== null && (!isKey(pay) || b.dir !== "out"))) throw new Error("not a key");
  fits(from.pub, noteSender(b));
  fits(to, partsSender(b));
  const ctx = setupAuthS({ pkR: to, info: bindingInfo("browser-travel-note", f), skS: from, aead: AEAD });
  try { return Buffer.concat([ctx.enc, ctx.seal(EMPTY, pay === null ? own : Buffer.concat([own, pay]))]).toString("base64"); } finally { ctx.close(); }
}

/**
 * The own key's public half that a note holds, and the pay key's when the note of `out` has one; `from` is the pinned
 * travel key of `dir`'s receiver. A replayed note of the same binding opens: the parts then go to an own key that their
 * receiver no longer holds, a denial of service only.
 */
export function openNoteKeys(b: Binding, note: string, me: Pair, from: Buffer): { own: Buffer; pay: Buffer | null } {
  const f = fieldsOf(b);
  fits(from, noteSender(b));
  fits(me.pub, partsSender(b));
  if (typeof note !== "string") throw new Error("not a note");
  if (note.length > NOTE_MAX) throw new Error("the note is too long");
  const blob = Buffer.from(note, "base64");
  if ((blob.length !== NOTE_LEN && !(b.dir === "out" && blob.length === NOTE_PAY_LEN)) || blob.toString("base64") !== note) throw new Error("not a note");
  let ctx: ReturnType<typeof setupAuthR> | null = null;
  try {
    ctx = setupAuthR({ enc: blob.subarray(0, ENC), skR: me, pkS: from, info: bindingInfo("browser-travel-note", f), aead: AEAD });
    const plain = ctx.open(EMPTY, blob.subarray(ENC));
    try { return { own: Buffer.from(plain.subarray(0, KEY)), pay: plain.length > KEY ? Buffer.from(plain.subarray(KEY)) : null }; } finally { zero(plain); }
  } catch { throw new Error("the note does not open"); } finally { ctx?.close(); }
}

/** The own key's public half that a note holds (a pay key beside it is not read). */
export const openNote = (b: Binding, note: string, me: Pair, from: Buffer): Buffer => openNoteKeys(b, note, me, from).own;

type SenderSetup = Parameters<typeof setupAuthS>[0];
function partsOf(b: Binding, seal: number, plain: Buffer, from: Pair, to: Buffer, setup: (o: SenderSetup) => SenderContext): Buffer[] {
  const f = fieldsOf(b);
  sealFits(seal);
  fits(from.pub, partsSender(b));
  if (!Buffer.isBuffer(plain) || plain.length > BUNDLE_MAX) throw new Error("the bundle is too large");
  const ctx = setup({ pkR: to, info: bundleInfo(f, seal), skS: from, aead: AEAD });
  let key: Buffer | null = null;
  try {
    key = ctx.export(PARTS_LABEL, KEY);
    const count = Math.max(1, Math.ceil(plain.length / PART_PLAIN));
    const parts: Buffer[] = [];
    for (let i = 0; i < count; i++) {
      const c = createCipheriv("aes-256-gcm", key, nonceOf(i), { authTagLength: TAG });
      c.setAAD(partAd(b, seal, i, count));
      parts.push(Buffer.concat([ctx.enc, c.update(plain.subarray(i * PART_PLAIN, (i + 1) * PART_PLAIN)), c.final(), c.getAuthTag()]));
    }
    return parts;
  } finally { zero(key); ctx.close(); }
}

/** The parts of one seal of a bundle, to the own key `to` of `dir`'s receiver. */
export const sealParts = (b: Binding, seal: number, plain: Buffer, from: Pair, to: Buffer): Buffer[] => partsOf(b, seal, plain, from, to, setupAuthS);

/** A fixed ephemeral key (hpke.ts, testHooks), for the tests only. */
export const testHooks = {
  sealParts(b: Binding, seal: number, plain: Buffer, from: Pair, to: Buffer, eph: Pair): Buffer[] {
    testOnly();
    return partsOf(b, seal, plain, from, to, (o) => hpkeHooks.setupAuthS(o, eph));
  },
};

/** The bundle of one seal's parts, all of them in their order; `from` is the pinned travel key of `dir`'s sender. */
export function openParts(b: Binding, seal: number, parts: readonly Buffer[], me: Pair, from: Buffer): Buffer {
  const f = fieldsOf(b);
  sealFits(seal);
  fits(from, partsSender(b));
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > COUNT_MAX) throw new Error("not a part count");
  let size = 0;
  for (const p of parts) {
    if (!Buffer.isBuffer(p) || p.length < ENC + TAG || p.length > PART_MAX) throw new Error("not a part");
    size += p.length - ENC - TAG;
  }
  if (size > BUNDLE_MAX) throw new Error("the bundle is too large");
  const enc = parts[0].subarray(0, ENC);
  if (!parts.every((p) => p.subarray(0, ENC).equals(enc))) throw new Error("the parts do not open");
  // One buffer of at most BUNDLE_MAX bytes, by the check above.
  const out = Buffer.alloc(size);
  let key: Buffer | null = null, ctx: ReturnType<typeof setupAuthR> | null = null;
  try {
    ctx = setupAuthR({ enc, skR: me, pkS: from, info: bundleInfo(f, seal), aead: AEAD });
    key = ctx.export(PARTS_LABEL, KEY);
    let at = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const d = createDecipheriv("aes-256-gcm", key, nonceOf(i), { authTagLength: TAG });
      d.setAAD(partAd(b, seal, i, parts.length));
      d.setAuthTag(p.subarray(p.length - TAG));
      const head = d.update(p.subarray(ENC, p.length - TAG));
      at += head.copy(out, at);
      zero(head);
      const tail = d.final();
      at += tail.copy(out, at);
      zero(tail);
    }
    return out;
  } catch {
    zero(out);
    throw new Error("the parts do not open");
  } finally { zero(key); ctx?.close(); }
}
