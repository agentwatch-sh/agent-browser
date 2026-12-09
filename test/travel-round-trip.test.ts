// One box's round trip (the Mac profiles design, 6.3 to 6.5): a repo profile A goes out to a fresh folder B on the
// same box and comes back, through the real bundle (bundle.ts), seal (seal.ts) and flow (flow.ts) over FakeLink.
// Fakes only: no browser, no network; every host, cookie, value and key is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecordFields } from "../src/service/signins/seal.ts";
import { publicRaw } from "../src/service/signins/seal.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import { exportBundle, importBundle, type TravelledSignIn } from "../src/service/travel/bundle.ts";
import { Receiver, Sender } from "../src/service/travel/flow.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import type { Binding } from "../src/service/travel/seal.ts";
import { FakeJar, FakeLink, FakeReceiver, fakeSend, fakeTravelChrome, receiverHandler, retry, senderHandler } from "./travel-fakes.ts";

const REPO = "owner/repo";
const TRAVEL = "t-0123456789abcdef";
const pair = (): Pair => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; };
const COOKIES: CdpCookie[] = [
  { name: "sid", value: "VAL-sid-1", domain: "a.example", path: "/app", expires: 1900000000, httpOnly: true, secure: true, session: false, sameSite: "Lax" },
  { name: "part", value: "VAL-part-2", domain: ".b.example", path: "/", expires: 1900000001, httpOnly: false, secure: true, session: false, sameSite: "None", partitionKey: { topLevelSite: "https://top.example", hasCrossSiteAncestor: false } },
  { name: "tmp", value: "VAL-tmp-3", domain: "c.example", path: "/", expires: -1, httpOnly: false, secure: false, session: true },
];
const A_STORAGE = { local: { theme: "STORE-SECRET-9" }, session: { tab: "STORE-SECRET-8" }, idb: [], caches: [] };
const B_STORAGE = { local: { lang: "STORE-SECRET-7" }, session: {}, idb: [], caches: [] };
const SIGN_IN: TravelledSignIn = {
  fields: { v: 1, id: "c-1", gen: 1, name: "one", origin: "https://a.example", path: "/login", send_to: ["https://a.example"], repos: [REPO], by: "operator", approved: true } as RecordFields,
  username: "user-of-c-1", password: "PW-SECRET-c-1",
};
const norm = (x: unknown) => JSON.parse(JSON.stringify(x));
const byKey = (cs: CdpCookie[]) => norm(cs).sort((x: CdpCookie, y: CdpCookie) => `${x.domain}${x.name}`.localeCompare(`${y.domain}${y.name}`));
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)])) : []);

/** One state folder's world: its jar, its receiver and its Chrome. */
function box() {
  const jar = new FakeJar();
  const receiver = new FakeReceiver(jar);
  return { jar, receiver, chrome: fakeTravelChrome(jar, receiver) };
}

test("one box, two state folders: A's profile goes out to B, B changes it, and the way back puts the changes into A", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "travel-round-trip-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const aOut = join(root, "a-state", "profiles", "owner-repo", "travel-out");
  const bState = join(root, "b-state");
  const bParts = join(bState, "travel.noindex", TRAVEL, "parts");
  mkdirSync(join(root, "a-state"), { recursive: true });
  mkdirSync(bState, { recursive: true });

  const A = box(), B = box();
  A.jar.cookies = structuredClone(COOKIES);
  A.receiver.storages.set("https://a.example", structuredClone(A_STORAGE));
  A.receiver.storages.set("https://b.example", structuredClone(B_STORAGE));
  const ORIGIN = pair(), SERVING = pair();
  const bindingOf = (dir: "out" | "back"): Binding => ({ travel: TRAVEL, dir, repo: REPO, origin: ORIGIN.pub, serving: SERVING.pub });
  const log: string[] = [];
  const push = (l: string) => log.push(l);
  const origins = () => ["https://a.example", "https://b.example"];
  const lost: [string, number][] = [];
  const link = new FakeLink();

  // The way out: A seals, B pulls.
  const gotSignIns: TravelledSignIn[][] = [];
  let aFilesAtTake: string[] = [];
  const outSender = new Sender({
    dir: "out", binding: () => bindingOf("out"), me: () => ORIGIN, peer: SERVING.pub, folder: aOut, send: link.sender("a"), until: retry(), alive: () => true, log: push,
    plain: async () => { const r = await exportBundle({ chrome: A.chrome, repo: REPO, origins, signIns: () => [SIGN_IN], idleMinutes: 15, log: push }); assert.ok("plain" in r); return r.plain; },
  });
  const outReceiver = new Receiver({
    dir: "out", binding: () => bindingOf("out"), me: () => SERVING, peer: ORIGIN.pub, send: link.sender("b"), until: retry(), alive: () => true, log: push,
    take: async (plain) => {
      aFilesAtTake = files(aOut).map((f) => f.slice(aOut.length + 1)).sort();
      gotSignIns.push(await importBundle({ plain, repo: REPO, chrome: B.chrome, back: false, send: fakeSend(), imported: (d, n) => lost.push([d, n]), log: push }));
    },
  });
  link.on("a", senderHandler(outSender, TRAVEL, "out"));
  link.on("b", receiverHandler(outReceiver));
  await outReceiver.ask();
  await outSender.settled();
  await outReceiver.finished();

  assert.deepEqual(aFilesAtTake, ["1-0.part", "seal.json"], "A held its sealed parts until the import");
  assert.equal(existsSync(aOut), false, "A's travel-out goes at imported");
  assert.deepEqual(files(bState), [], "no file of B holds a part");
  assert.deepEqual(byKey(B.jar.cookies), byKey(COOKIES), "B's jar holds every cookie as it left");
  assert.deepEqual(B.receiver.storages.get("https://a.example"), A_STORAGE);
  assert.deepEqual(B.receiver.storages.get("https://b.example"), B_STORAGE);
  assert.deepEqual(gotSignIns, [[SIGN_IN]], "B's take gets the sign-in");
  assert.deepEqual(lost.map(([d]) => d).sort(), ["a.example", "b.example"], "the cookie_loss record's callback runs for each import");
  assert.deepEqual(link.sent.map((s) => s.kind), ["key", "ready", "part", "imported"]);

  // B's changes: a cookie value, a storage value, a dropped cookie.
  B.jar.cookies = B.jar.cookies.filter((c) => c.name !== "tmp").map((c) => (c.name === "sid" ? { ...c, value: "VAL-sid-CHANGED" } : c));
  B.receiver.storages.set("https://a.example", { ...structuredClone(A_STORAGE), local: { theme: "STORE-CHANGED-1" } });

  // The way back: B seals (its parts wait in its travel folder until A confirms), A pulls and replaces its state.
  const link2 = new FakeLink();
  let bPartsAtTake: string[] = [];
  const backSender = new Sender({
    dir: "back", binding: () => bindingOf("back"), me: () => SERVING, peer: ORIGIN.pub, folder: bParts, send: link2.sender("b"), until: retry(), alive: () => true, log: push,
    plain: async () => { const r = await exportBundle({ chrome: B.chrome, repo: REPO, origins, log: push }); assert.ok("plain" in r); return r.plain; },
  });
  const backReceiver = new Receiver({
    dir: "back", binding: () => bindingOf("back"), me: () => ORIGIN, peer: SERVING.pub, send: link2.sender("a"), until: retry(), alive: () => true, log: push,
    take: async (plain) => {
      bPartsAtTake = files(bParts).map((f) => f.slice(bParts.length + 1)).sort();
      assert.deepEqual(await importBundle({ plain, repo: REPO, chrome: A.chrome, back: true, send: fakeSend(), imported: (d, n) => lost.push([d, n]), log: push }), [], "the way back holds no sign-in");
    },
  });
  link2.on("b", senderHandler(backSender, TRAVEL, "back"));
  link2.on("a", receiverHandler(backReceiver));
  await backReceiver.ask();
  await backSender.settled();
  await backReceiver.finished();

  assert.deepEqual(bPartsAtTake, ["1-0.part", "seal.json"]);
  assert.deepEqual(files(bState), [], "B's parts go when A confirms");
  assert.deepEqual(byKey(A.jar.cookies), byKey(B.jar.cookies), "A holds B's changes");
  assert.ok(!A.jar.cookies.some((c) => c.name === "tmp"), "the dropped cookie is gone");
  assert.equal(A.jar.cookies.find((c) => c.name === "sid")?.value, "VAL-sid-CHANGED");
  assert.deepEqual((A.receiver.storages.get("https://a.example") as any).local, { theme: "STORE-CHANGED-1" });
  assert.deepEqual(A.receiver.storages.get("https://b.example"), B_STORAGE);
  assert.equal(A.jar.commands.filter((c) => c === "Storage.clearCookies").length, 1, "the way back clears A's jar once");
  assert.equal(B.jar.commands.filter((c) => c === "Storage.clearCookies").length, 0);
  assert.deepEqual(link2.sent.map((s) => s.kind), ["key", "ready", "part", "imported"]);
  assert.equal(outReceiver.holdsKey() || backReceiver.holdsKey(), false);

  // The log rule: no cookie, storage value, sign-in value, key or travel id in any line of either way.
  assert.ok(log.length > 0);
  const secrets = ["VAL-", "STORE-", "PW-SECRET", "user-of-", TRAVEL, ORIGIN.pub.toString("base64"), SERVING.pub.toString("base64"), ...[...link.sent, ...link2.sent].filter((s) => s.kind === "key").map((s) => String(s.body.note))];
  for (const l of log) for (const s of secrets) assert.ok(!l.includes(s), `a log line holds ${s}: ${l}`);
});
