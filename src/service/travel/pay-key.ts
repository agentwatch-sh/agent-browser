// The pay key of one travel on the serving Mac (C12, "The pay key"; the card-through-travel design, 4.2): an X25519 pair
// whose private half lives only in memory. The secret bytes are zeroed at `close`; the KeyObject made from them cannot be.

import { randomBytes } from "node:crypto";
import { privateKeyOf, publicRaw, zero } from "../signins/seal.ts";
import type { Pair } from "./hpke.ts";

export class PayKey {
  private secret: Buffer | null;
  private own: Pair | null;

  constructor(random: (n: number) => Buffer = randomBytes) {
    this.secret = random(32);
    const key = privateKeyOf(this.secret);
    this.own = { key, pub: publicRaw(key) };
  }

  /** The public half (a copy), or null after `close`. */
  pub(): Buffer | null { return this.own ? Buffer.from(this.own.pub) : null; }

  pair(): Pair | null { return this.own; }

  /** The private half goes: the bytes are zeroed and the key is dropped. */
  close(): void {
    zero(this.secret);
    this.secret = null;
    this.own = null;
  }
}
