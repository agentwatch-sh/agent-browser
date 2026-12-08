// The travel key (C12, the repo profiles, the travel: "The travel key"; the Mac profiles design, 6.5): travel_key_new
// makes a pair that is in force only after travel_key gives it back; a damaged file refuses each travel and is never
// replaced in silence.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync } from "node:crypto";
import { KEY_EXISTS, TravelKey, type TravelKeyFile } from "../src/service/travel/key.ts";

const PKCS8 = Buffer.from("302e020100300506032b656e04220420", "hex");
const SPKI = Buffer.from("302a300506032b656e032100", "hex");
const publicOf = (secret: Buffer) => Buffer.from(createPublicKey(createPrivateKey({ key: Buffer.concat([PKCS8, secret]), format: "der", type: "pkcs8" })).export({ format: "der", type: "spki" }).subarray(SPKI.length));
const b64 = (b: Buffer) => b.toString("base64");
const strictB64 = (s: string, n: number) => /^[A-Za-z0-9+/]*={0,2}$/.test(s) && Buffer.from(s, "base64").length === n && Buffer.from(s, "base64").toString("base64") === s;
function otherFile(): TravelKeyFile {
  const { privateKey } = generateKeyPairSync("x25519");
  const secret = Buffer.from(privateKey.export({ format: "der", type: "pkcs8" }).subarray(PKCS8.length));
  return { v: 1, secret: b64(secret), public: b64(publicOf(secret)) };
}

test("make gives a 32-byte secret and its public half, in force only after take; a second make then gives `travel key exists`", () => {
  const k = new TravelKey();
  assert.equal(KEY_EXISTS, "travel key exists");
  const f = k.make();
  assert.ok(!("error" in f));
  const file = f as TravelKeyFile;
  assert.deepEqual(Object.keys(file).sort(), ["public", "secret", "v"]);
  assert.equal(file.v, 1);
  assert.ok(strictB64(file.secret, 32) && strictB64(file.public, 32), "standard base64 of 32 bytes each");
  assert.equal(file.public, b64(publicOf(Buffer.from(file.secret, "base64"))), "the public half is the secret's");
  assert.equal(k.state(), "none", "not in force before take");
  assert.equal(k.me(), null);
  assert.deepEqual(k.status(), { state: "none", public: null });
  // A second make before the take: a new pair, still not in force.
  const again = k.make() as TravelKeyFile;
  assert.notEqual(again.secret, file.secret);
  assert.deepEqual(k.take(again), { public: again.public });
  assert.equal(k.state(), "ok");
  const me = k.me()!;
  assert.equal(b64(me.pub), again.public);
  // The pair works: X25519 with another key gives the same secret both ways.
  const other = generateKeyPairSync("x25519");
  const otherPub = Buffer.from(other.publicKey.export({ format: "der", type: "spki" }).subarray(SPKI.length));
  assert.deepEqual(diffieHellman({ privateKey: me.key, publicKey: other.publicKey }), diffieHellman({ privateKey: other.privateKey, publicKey: createPublicKey({ key: Buffer.concat([SPKI, me.pub]), format: "der", type: "spki" }) }));
  assert.equal(otherPub.length, 32);
  assert.deepEqual(k.make(), { error: KEY_EXISTS }, "a key is in force");
  // A new connection changes nothing while the key is in force.
  k.connected();
  assert.deepEqual(k.make(), { error: KEY_EXISTS });
});

test("take of `{\"v\":0}`, no object, another secret's public half or 31 bytes: public null, damaged; status never holds the secret", () => {
  const good = otherFile(), other = otherFile();
  const short = Buffer.from(good.secret, "base64").subarray(0, 31);
  const bad: [string, unknown][] = [
    ["the daemon's damaged file", { v: 0 }],
    ["no object", null],
    ["a string", "key"],
    ["another secret's public half", { v: 1, secret: good.secret, public: other.public }],
    ["a secret of 31 bytes", { v: 1, secret: b64(short), public: good.public }],
    ["a public half of 31 bytes", { v: 1, secret: good.secret, public: b64(Buffer.from(good.public, "base64").subarray(0, 31)) }],
    ["base64url in place of base64", { v: 1, secret: Buffer.from(good.secret, "base64").toString("base64url"), public: good.public }],
    ["another v", { ...good, v: 2 }],
    ["no public", { v: 1, secret: good.secret }],
  ];
  for (const [why, file] of bad) {
    const k = new TravelKey();
    assert.deepEqual(k.take(file), { public: null }, why);
    assert.equal(k.state(), "damaged", why);
    assert.equal(k.me(), null, why);
    assert.deepEqual(k.status(), { state: "damaged", public: null }, why);
  }
  // A damaged take after a good one: the key goes out of force.
  const k = new TravelKey();
  assert.deepEqual(k.take(good), { public: good.public });
  assert.deepEqual(k.status(), { state: "ok", public: good.public });
  assert.ok(!JSON.stringify(k.status()).includes(good.secret), "status never holds the secret");
  assert.deepEqual(k.take({ v: 0 }), { public: null });
  assert.equal(k.state(), "damaged");
  assert.equal(k.me(), null);
  // A field that the service does not know is ignored.
  const n = new TravelKey();
  assert.deepEqual(n.take({ ...good, note: "a newer daemon's field" }), { public: good.public });
});

test("after a take of a damaged file on the connection, make gives `travel key exists` (a damaged file is never replaced in silence); on the next connection it makes a pair", () => {
  const k = new TravelKey();
  k.take({ v: 0 });
  assert.deepEqual(k.make(), { error: KEY_EXISTS });
  k.take({ v: 1, secret: "x", public: "y" });
  assert.deepEqual(k.make(), { error: KEY_EXISTS }, "any damaged take on the connection");
  k.connected();
  assert.equal(k.state(), "damaged", "the state stays until the next travel_key");
  const f = k.make();
  assert.ok(!("error" in f), "the daemon holds no key file now: a new pair");
  assert.deepEqual(k.take(f), { public: (f as TravelKeyFile).public });
  assert.equal(k.state(), "ok");
});

test("a take of a good file replaces the key in force and the pair that make made", () => {
  const k = new TravelKey();
  const made = k.make() as TravelKeyFile;
  const a = otherFile();
  assert.deepEqual(k.take(a), { public: a.public });
  assert.equal(b64(k.me()!.pub), a.public);
  const b = otherFile();
  assert.deepEqual(k.take(b), { public: b.public });
  assert.equal(b64(k.me()!.pub), b.public);
  assert.deepEqual(k.make(), { error: KEY_EXISTS });
  assert.notEqual(made.public, b.public);
});
