// The travel key: C12, the repo profiles, the travel ("The travel key"); the Mac profiles design, 6.5. The daemon keeps
// the file (agentwatch's tokens/agent-browser/travel-key.json); the service keeps the pair in memory only.

import { randomBytes, type KeyObject } from "node:crypto";
import { isKey32 } from "../control.ts";
import { privateKeyOf, publicRaw, zero } from "../signins/seal.ts";

/** The same shape as the seal's key pair (part 3's seal, not on this branch yet). */
export type Pair = { key: KeyObject; pub: Buffer };
export type TravelKeyFile = { v: 1; secret: string; public: string };
export type TravelKeyState = "none" | "ok" | "damaged";
export const KEY_EXISTS = "travel key exists";

export class TravelKey {
  private readonly random: (n: number) => Buffer;
  private inForce: Pair | null = null;
  private damaged = false;
  /** C12: `travel key exists` also after a travel_key of a damaged file on the connection. */
  private damagedHere = false;

  constructor(o: { random?: (n: number) => Buffer } = {}) { this.random = o.random ?? randomBytes; }

  /** C12: in force only after a travel_key gives it back. */
  make(): TravelKeyFile | { error: typeof KEY_EXISTS } {
    if (this.inForce !== null || this.damagedHere) return { error: KEY_EXISTS };
    const secret = this.random(32);
    try {
      return { v: 1, secret: secret.toString("base64"), public: publicRaw(privateKeyOf(secret)).toString("base64") };
    } finally { zero(secret); }
  }

  /** A damaged file is never replaced in silence (C12): it leaves no key in force until a good file comes. */
  take(file: unknown): { public: string | null } {
    const pair = pairOf(file);
    this.inForce = pair;
    this.damaged = pair === null;
    if (this.damaged) this.damagedHere = true;
    return { public: pair ? pair.pub.toString("base64") : null };
  }

  /** The daemon sends travel_key_new only when it holds no file, so a damaged take of an earlier connection no longer counts. */
  connected(): void { this.damagedHere = false; }

  state(): TravelKeyState { return this.inForce ? "ok" : this.damaged ? "damaged" : "none"; }

  me(): Pair | null { return this.inForce; }

  status(): { state: TravelKeyState; public: string | null } {
    return { state: this.state(), public: this.inForce ? this.inForce.pub.toString("base64") : null };
  }
}

function pairOf(file: unknown): Pair | null {
  if (file === null || typeof file !== "object" || Array.isArray(file)) return null;
  const f = file as Record<string, unknown>;
  if (f.v !== 1 || !isKey32(f.secret) || !isKey32(f.public)) return null;
  const secret = Buffer.from(f.secret as string, "base64");
  try {
    const key = privateKeyOf(secret);
    const pub = publicRaw(key);
    return pub.toString("base64") === f.public ? { key, pub } : null;
  } catch { return null; } finally { zero(secret); }
}
