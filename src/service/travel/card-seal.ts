// The card's seal (C12, "The card's seal"; the card-through-travel design, 4.3 steps 8 and 9): HPKE auth mode from the
// origin's travel key to the serving Mac's pay key, one seal for one request. The info is bindingInfo's fixed label
// `agentwatch-browser-travel-card-v1` and the fields below. The card's values cross as one buffer of five length-prefixed
// fields; every buffer that holds them is filled with zeros where the code holds it.
//
// Every function throws on each failure, with no key, card value or sealed byte in its message.

import { bindingInfo, zero } from "../signins/seal.ts";
import type { CardBuffers } from "../pay/request.ts";
import { setupAuthR, setupAuthS, testHooks as hpkeHooks, testOnly, type Pair } from "./hpke.ts";

/** A `pay_card`'s `sealed`: at most 4096 base64 characters (C12). */
export const SEALED_MAX = 4096;
const AEAD = 0x0002;
const ENC = 32, TAG = 16, KEY = 32;
const EMPTY = Buffer.alloc(0);
const FIELDS = ["holder", "number", "expiry", "csc", "postal"] as const;
/** The plain card: five u16 lengths and values; no field is longer than the sealed text can hold. */
const PLAIN_MAX = Math.floor(SEALED_MAX / 4) * 3 - ENC - TAG;
const HEX64 = /^[0-9a-f]{64}$/;
const isKey = (k: unknown): k is Buffer => Buffer.isBuffer(k) && k.length === KEY;

/**
 * The fields of the info. `originKey` and `servingKey` are the public halves of the origin's and the serving box's travel
 * keys; `origin` is the request's merchant origin; `order` is the lowercase hex hash of `pay_ask`'s order, with no filter.
 */
export type CardBinding = {
  travel: string; repo: string; request: string; origin: string; amount: string; currency: string; card: string; order: string;
  originKey: Buffer; servingKey: Buffer;
};

function infoOf(b: CardBinding): Buffer {
  const str = (v: unknown) => typeof v === "string" && v.length > 0;
  if (b === null || typeof b !== "object" || !isKey(b.originKey) || !isKey(b.servingKey) || ![b.travel, b.repo, b.request, b.origin, b.amount, b.currency, b.card].every(str)
    || typeof b.order !== "string" || !HEX64.test(b.order)) throw new Error("not a binding");
  try {
    return bindingInfo("browser-travel-card", {
      travel: b.travel, repo: b.repo, origin_key: b.originKey.toString("base64"), serving_key: b.servingKey.toString("base64"),
      request: b.request, origin: b.origin, amount: b.amount, currency: b.currency, card: b.card, order: b.order,
    });
  } catch { throw new Error("not a binding"); }
}

/** The requests whose card the origin sealed: a request seals once, whatever the carrier sends again. */
export class SealedRequests {
  private readonly ids = new Map<string, Set<string>>();

  /** True the first time for a request, false after. */
  claim(travel: string, request: string): boolean {
    const set = this.ids.get(travel) ?? new Set<string>();
    this.ids.set(travel, set);
    if (set.has(request)) return false;
    set.add(request);
    return true;
  }

  /** The ids that `travel.json` kept: the adopt of a lease after a restart. */
  load(travel: string, ids: readonly string[]): void { this.ids.set(travel, new Set(ids)); }

  /** The travel's end. */
  forget(travel: string): void { this.ids.delete(travel); }
}

function pack(card: CardBuffers): Buffer {
  const parts = FIELDS.map((n) => card[n]);
  if (!parts.every((p) => Buffer.isBuffer(p) && p.length < 0x10000)) throw new Error("not a card");
  const size = parts.reduce((n, p) => n + 2 + p.length, 0);
  if (size > PLAIN_MAX) throw new Error("the card is too large");
  const out = Buffer.alloc(size);
  let at = 0;
  for (const p of parts) { out.writeUInt16BE(p.length, at); p.copy(out, at + 2); at += 2 + p.length; }
  return out;
}

function unpack(plain: Buffer): CardBuffers {
  const out: Buffer[] = [];
  try {
    let at = 0;
    for (let i = 0; i < FIELDS.length; i++) {
      if (at + 2 > plain.length) throw new Error("x");
      const n = plain.readUInt16BE(at);
      if (at + 2 + n > plain.length) throw new Error("x");
      out.push(Buffer.from(plain.subarray(at + 2, at + 2 + n)));
      at += 2 + n;
    }
    if (at !== plain.length) throw new Error("x");
    return { holder: out[0], number: out[1], expiry: out[2], csc: out[3], postal: out[4] };
  } catch { zero(...out); throw new Error("the card does not open"); }
}

export const zeroCard = (c: CardBuffers): void => { zero(c.holder, c.number, c.expiry, c.csc, c.postal); };

type Setup = typeof setupAuthS;
function sealWith(setup: Setup, once: SealedRequests, b: CardBinding, card: CardBuffers, from: Pair, to: Buffer): string {
  let plain: Buffer | null = null;
  try {
    const info = infoOf(b);
    if (!isKey(to) || !from.pub.equals(b.originKey)) throw new Error("the keys do not fit the binding");
    plain = pack(card);
    if (!once.claim(b.travel, b.request)) throw new Error("the request's card was sealed");
    const ctx = setup({ pkR: to, info, skS: from, aead: AEAD });
    try { return Buffer.concat([ctx.enc, ctx.seal(EMPTY, plain)]).toString("base64"); } finally { ctx.close(); }
  } finally {
    // The origin's buffers go to zeros at once, whether the seal worked or not.
    zero(plain);
    zeroCard(card);
  }
}

/**
 * The origin's seal of one request's card to the pay key `to`; `from` is the origin's travel key (its public half is the
 * binding's `originKey`). It fills `card` with zeros before it returns or throws. A second seal of the same request
 * throws, and a binding that does not fit throws with no seal made.
 */
export const sealCard = (once: SealedRequests, b: CardBinding, card: CardBuffers, from: Pair, to: Buffer): string => sealWith(setupAuthS, once, b, card, from, to);

/** A fixed ephemeral key (hpke.ts, testHooks), for the tests only. */
export const testHooks = {
  sealCard(once: SealedRequests, b: CardBinding, card: CardBuffers, from: Pair, to: Buffer, eph: Pair): string {
    testOnly();
    return sealWith((o) => hpkeHooks.setupAuthS(o, eph), once, b, card, from, to);
  },
};

/**
 * The serving Mac's open: `b` is built from its own request, `from` is the origin's pinned travel key (the binding's
 * `originKey`), `pay` its pay key's pair. A card of another request, another value or another key does not open. The
 * buffers that it returns are the caller's to fill with zeros.
 */
export function openCard(b: CardBinding, sealed: string, pay: Pair, from: Buffer): CardBuffers {
  const info = infoOf(b);
  if (!isKey(from) || !from.equals(b.originKey)) throw new Error("the keys do not fit the binding");
  if (typeof sealed !== "string" || sealed.length > SEALED_MAX) throw new Error("not a sealed card");
  const blob = Buffer.from(sealed, "base64");
  if (blob.length < ENC + TAG || blob.toString("base64") !== sealed) throw new Error("not a sealed card");
  let ctx: ReturnType<typeof setupAuthR> | null = null;
  let plain: Buffer | null = null;
  try {
    ctx = setupAuthR({ enc: blob.subarray(0, ENC), skR: pay, pkS: from, info, aead: AEAD });
    plain = ctx.open(EMPTY, blob.subarray(ENC));
    return unpack(plain);
  } catch { throw new Error("the card does not open"); } finally { zero(plain); ctx?.close(); }
}
