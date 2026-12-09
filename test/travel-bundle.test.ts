// The travel's bundle (the Mac profiles design, 6.3; C12, the travel: the export and the import): the export of a repo
// profile's cookies, storage and granted sign-ins into one plain JSON, and its import into a travel's folder or back into
// the repo profile. Fakes only (travel-fakes.ts): no browser, no network; every host, cookie and value is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { RecordFields } from "../src/service/signins/seal.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import { cookieParams, EXPORT_WAIT_MS, exportBundle, importBundle, STORAGE_MAX, travelledSignIns, type Bundle, type TravelledSignIn } from "../src/service/travel/bundle.ts";
import { emptyStorage, FakeJar, FakeReceiver, fakeSend, fakeTravelChrome } from "./travel-fakes.ts";

const REPO = "owner/repo";
const COOKIES: CdpCookie[] = [
  { name: "sid", value: "VAL-sid-1", domain: "a.example", path: "/app", expires: 1900000000, httpOnly: true, secure: true, session: false, sameSite: "Lax" },
  { name: "part", value: "VAL-part-2", domain: ".b.example", path: "/", expires: 1900000001, httpOnly: false, secure: true, session: false, sameSite: "None", partitionKey: { topLevelSite: "https://top.example", hasCrossSiteAncestor: false } },
  { name: "tmp", value: "VAL-tmp-3", domain: "c.example", path: "/", expires: -1, httpOnly: false, secure: false, session: true },
  { name: "wide", value: "VAL-wide-4", domain: ".a.example", path: "/", expires: -1, httpOnly: true, secure: true, session: true, sameSite: "Strict" },
];
const A_STORAGE = { local: { theme: "STORE-SECRET-9" }, session: { tab: "STORE-SECRET-8" }, idb: [], caches: [] };
const B_STORAGE = { local: { lang: "STORE-SECRET-7" }, session: {}, idb: [], caches: [] };
const norm = (x: unknown) => JSON.parse(JSON.stringify(x));
const byKey = (cs: CdpCookie[]) => norm(cs).sort((x: CdpCookie, y: CdpCookie) => `${x.domain}${x.name}`.localeCompare(`${y.domain}${y.name}`));

function world(cookies: readonly CdpCookie[] = COOKIES) {
  const jar = new FakeJar();
  jar.cookies = structuredClone([...cookies]);
  const receiver = new FakeReceiver(jar);
  const chrome = fakeTravelChrome(jar, receiver);
  const log: string[] = [];
  const timeline: string[] = [];
  const request = receiver.request.bind(receiver);
  receiver.request = async (op, body, ms) => { timeline.push(op); return request(op, body, ms); };
  const command = jar.command.bind(jar);
  jar.command = (m, p) => { timeline.push(m); return command(m, p); };
  return { jar, receiver, chrome, log, timeline, push: (l: string) => log.push(l) };
}
const ok = (r: Awaited<ReturnType<typeof exportBundle>>) => { assert.ok("plain" in r, "the export gave a bundle"); return r; };
const parse = (plain: Buffer): Bundle => JSON.parse(plain.toString("utf8"));

test("the values", () => { assert.deepEqual([STORAGE_MAX, EXPORT_WAIT_MS], [8_388_608, 120_000]); });

test("the export: every cookie and the storage of each origin by export_storage with max_bytes 8388608 and a 120 s wait; `skipped` goes to the log as a count", async () => {
  const w = world();
  w.receiver.storages.set("https://a.example", A_STORAGE);
  w.receiver.skipped.set("https://a.example", ["db one", "cache two"]);
  w.receiver.storages.set("https://b.example", B_STORAGE);
  const r = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example", "https://b.example"], log: w.push }));
  const b = parse(r.plain);
  assert.equal(b.v, 1);
  assert.equal(b.repo, REPO);
  assert.deepEqual(byKey(b.cookies), byKey(COOKIES), "all four cookies, httpOnly, partitioned, host-only and session");
  assert.deepEqual(b.storage, [{ origin: "https://a.example", storage: A_STORAGE }, { origin: "https://b.example", storage: B_STORAGE }]);
  assert.deepEqual(b.too_large, []);
  assert.deepEqual(r.tooLarge, []);
  assert.equal(r.signIns, "none");
  assert.deepEqual(w.receiver.requests.map((q) => [q.op, q.body, q.ms]), [
    ["export_storage", { origin: "https://a.example", max_bytes: 8_388_608 }, 120_000],
    ["export_storage", { origin: "https://b.example", max_bytes: 8_388_608 }, 120_000],
  ]);
  assert.ok(w.log.some((l) => /\b2 skipped\b/.test(l)), "the count of what was skipped");
  assert.ok(w.log.every((l) => !l.includes("db one") && !l.includes("cache two")));
  assert.equal(w.chrome.fetchEnds, w.chrome.windows, "each tab session of the service's own ends");
});

test("the export reads the 64 newest origins and no more", async () => {
  const w = world([]);
  const origins = Array.from({ length: 70 }, (_, i) => `https://h${i}.example`);
  ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => origins, log: w.push }));
  assert.deepEqual(w.receiver.requests.map((q) => q.body.origin), origins.slice(0, 64));
});

test("`tooLarge`: the origin gives cookies only and goes in `too_large`", async () => {
  const w = world();
  w.receiver.storages.set("https://a.example", { tooLarge: { stage: "read", bytes: 9_000_000, largest: null } });
  w.receiver.storages.set("https://b.example", B_STORAGE);
  const r = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example", "https://b.example"], log: w.push }));
  const b = parse(r.plain);
  assert.deepEqual(b.too_large, ["https://a.example"]);
  assert.deepEqual(r.tooLarge, ["https://a.example"]);
  assert.deepEqual(b.storage.map((s) => s.origin), ["https://b.example"]);
  assert.equal(b.cookies.length, 4, "its cookies still travel");
});

test("no origins: the `https` origins of the cookies' hosts", async () => {
  const w = world();
  ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => [], log: w.push }));
  assert.deepEqual(w.receiver.requests.map((q) => q.body.origin), ["https://a.example", "https://b.example", "https://c.example"]);
});

test("no export_storage in the receiver's hello: the export fails and asks nothing", async () => {
  const w = world();
  w.receiver.features.clear();
  await assert.rejects(exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example"], log: w.push }), /export_storage/);
  assert.deepEqual(w.receiver.requests, []);
  assert.deepEqual(w.jar.commands, []);
});

test("a failed export_storage fails the export: no state is dropped silently", async () => {
  const w = world();
  w.receiver.request = async () => { throw new Error("no answer in time"); };
  await assert.rejects(exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example"], log: w.push }), /no answer in time/);
});

test("over 67108864 bytes the largest storage goes first; cookies alone over it give `{ mib }`", async () => {
  const w = world();
  const origins = Array.from({ length: 9 }, (_, i) => `https://h${i}.example`);
  origins.forEach((o, i) => w.receiver.storages.set(o, { ...emptyStorage(), local: { k: "x".repeat(8_300_000 - i * 50_000) } }));
  const r = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => origins, log: w.push }));
  assert.ok(r.plain.length <= 67_108_864);
  assert.deepEqual(r.tooLarge, ["https://h0.example"], "the largest only");
  const b = parse(r.plain);
  assert.deepEqual(b.too_large, ["https://h0.example"]);
  assert.equal(b.storage.length, 8);

  const big = world([{ ...COOKIES[0], value: "v".repeat(68_000_000) }]);
  const over = await exportBundle({ chrome: big.chrome, repo: REPO, origins: () => [], log: big.push });
  assert.ok("mib" in over && over.mib >= 65 && over.mib <= 66, JSON.stringify(over));
});

const field = (id: string, name: string, repos: string[] | null): RecordFields => ({ v: 1, id, gen: 1, name, origin: "https://a.example", path: "/login", send_to: ["https://a.example"], repos, by: "operator", approved: true });
function stubStore(records: RecordFields[], o: { locked?: boolean; stopped?: string[] } = {}) {
  const opened: Buffer[] = [];
  return {
    opened,
    usable: () => records,
    named: (name: string) => { const f = records.find((r) => r.name === name); return f ? { fields: f, file: { id: f.id } } : null; },
    openForUse: (x: Record<string, unknown>) => {
      if (o.locked) return { refused: "locked" as const };
      const username = Buffer.from(`user-of-${x.id}`), password = Buffer.from(`PW-SECRET-${x.id}`);
      opened.push(username, password);
      return { username, password };
    },
    limit: (id: string) => (o.stopped?.includes(id) ? "stopped" as const : null),
  };
}

test("the sign-ins: records whose repos hold the repo key and that are not stopped; the buffers are zeroed", () => {
  const rs = [field("c-1", "one", [REPO]), field("c-2", "two", ["other/repo"]), field("c-3", "three", null), field("c-4", "four", [REPO, "x/y"]), field("c-5", "five", [REPO])];
  const store = stubStore(rs, { stopped: ["c-5"] });
  const got = travelledSignIns(store as any, REPO);
  assert.ok(Array.isArray(got));
  assert.deepEqual((got as TravelledSignIn[]).map((s) => [s.fields.id, s.username, s.password]), [["c-1", "user-of-c-1", "PW-SECRET-c-1"], ["c-4", "user-of-c-4", "PW-SECRET-c-4"]]);
  assert.ok(store.opened.length > 0 && store.opened.every((b) => b.every((x) => x === 0)), "the value buffers are zeroed");
  assert.equal(travelledSignIns(stubStore(rs, { locked: true }) as any, REPO), "locked");
  assert.deepEqual(travelledSignIns(stubStore([field("c-2", "two", ["other/repo"])], { locked: true }) as any, REPO), [], "no granted record: nothing to lock");
});

test("the way out holds the sign-ins and idle_stop_minutes; a locked store gives `locked`; the way back holds neither", async () => {
  const w = world();
  const list = travelledSignIns(stubStore([field("c-1", "one", [REPO])]) as any, REPO) as TravelledSignIn[];
  const out = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => [], signIns: () => list, idleMinutes: 15, log: w.push }));
  assert.equal(out.signIns, "sent");
  const b = parse(out.plain);
  assert.equal(b.sign_ins?.length, 1);
  assert.equal(b.idle_stop_minutes, 15);

  const locked = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => [], signIns: () => "locked", idleMinutes: 15, log: w.push }));
  assert.equal(locked.signIns, "locked");
  assert.ok(!("sign_ins" in parse(locked.plain)));

  const none = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => [], signIns: () => [], log: w.push }));
  assert.equal(none.signIns, "none");

  const back = parse(ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => [], log: w.push })).plain);
  assert.ok(!("sign_ins" in back) && !("idle_stop_minutes" in back));
});

test("cookieParams: a host-only cookie goes by `url` with no `domain`, a domain cookie by `.domain`, a session cookie has no `expires`", () => {
  const p = cookieParams(COOKIES);
  assert.deepEqual(p[0], { name: "sid", value: "VAL-sid-1", url: "https://a.example/app", path: "/app", secure: true, httpOnly: true, sameSite: "Lax", expires: 1900000000 });
  assert.ok(!("domain" in p[0]));
  assert.equal(p[1].domain, ".b.example");
  assert.ok(!("url" in p[1]));
  assert.deepEqual(p[1].partitionKey, { topLevelSite: "https://top.example", hasCrossSiteAncestor: false });
  assert.equal(p[1].sameSite, "None");
  assert.equal(p[2].url, "http://c.example/", "an insecure host-only cookie goes by http");
  assert.ok(!("expires" in p[2]) && !("expires" in p[3]), "a session cookie has no expires");
  assert.equal(cookieParams([{ ...COOKIES[0], expires: -1, session: false }])[0].expires, undefined, "Chrome's -1 is no date");
});

test("the import into an empty jar: one C4 import for each origin with storage, then setCookies of all; each cookie ends as it left", async () => {
  const src = world();
  src.receiver.storages.set("https://a.example", A_STORAGE);
  src.receiver.storages.set("https://b.example", B_STORAGE);
  const plain = ok(await exportBundle({ chrome: src.chrome, repo: REPO, origins: () => ["https://a.example", "https://b.example"], log: src.push })).plain;

  const dst = world([]);
  const got = await importBundle({ plain, chrome: dst.chrome, back: false, send: fakeSend(), log: dst.push });
  assert.deepEqual(got, []);
  assert.deepEqual(dst.timeline, ["import", "import", "Storage.setCookies"]);
  const imports = dst.receiver.requests.filter((q) => q.op === "import").map((q) => [q.body.state.domain, q.body.state.origin, q.body.state.cookies.map((c: any) => c.name).sort()]);
  assert.deepEqual(imports, [["a.example", "https://a.example", ["sid", "wide"]], ["b.example", "https://b.example", ["part"]]]);
  assert.deepEqual(dst.receiver.storages.get("https://a.example"), A_STORAGE);
  assert.deepEqual(byKey(dst.jar.cookies), byKey(COOKIES), "host-only, domain, partitioned, httpOnly, sameSite, expires and session cookies as they left");
  assert.ok(dst.jar.commands.every((c) => c !== "Storage.clearCookies"), "the way out clears nothing");
});

test("back: clearCookies first; a cookie that the bundle lacks is gone; sign-ins in the bundle are not returned", async () => {
  const src = world();
  src.receiver.storages.set("https://a.example", A_STORAGE);
  const plain = ok(await exportBundle({ chrome: src.chrome, repo: REPO, origins: () => ["https://a.example"], log: src.push })).plain;

  const dst = world([...COOKIES, { name: "dropped", value: "VAL-dropped-5", domain: "a.example", path: "/", session: true }]);
  const got = await importBundle({ plain, chrome: dst.chrome, back: true, send: fakeSend(), log: dst.push });
  assert.deepEqual(got, []);
  assert.deepEqual(dst.timeline.slice(0, 2), ["Storage.clearCookies", "import"]);
  assert.deepEqual(byKey(dst.jar.cookies), byKey(COOKIES));
  assert.ok(!dst.jar.cookies.some((c) => c.name === "dropped"));
});

test("the way out's import gives the travelled sign-ins back to the caller", async () => {
  const w = world([]);
  const list = travelledSignIns(stubStore([field("c-1", "one", [REPO])]) as any, REPO) as TravelledSignIn[];
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [], storage: [], too_large: [], sign_ins: list, idle_stop_minutes: 12 };
  const got = await importBundle({ plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: false, send: fakeSend(), log: w.push });
  assert.deepEqual(got, list);
});

test("a bundle with a wrong shape, and an import that the receiver or the check refuses, fail the import", async () => {
  const w = world([]);
  const imp = (b: unknown) => importBundle({ plain: Buffer.from(JSON.stringify(b)), chrome: w.chrome, back: false, send: fakeSend(), log: w.push });
  await assert.rejects(imp({ v: 2, repo: REPO, cookies: [], storage: [], too_large: [] }), /bundle/);
  await assert.rejects(imp({ v: 1, repo: REPO, cookies: "x", storage: [], too_large: [] }), /bundle/);
  await assert.rejects(importBundle({ plain: Buffer.from("{"), chrome: w.chrome, back: false, send: fakeSend(), log: w.push }), /bundle/);
  await assert.rejects(imp({ v: 1, repo: REPO, cookies: [], storage: [{ origin: "https://a.example", storage: { local: 1 } }], too_large: [] }), /refused/);
  const send = fakeSend();
  await assert.rejects(importBundle({ plain: Buffer.from(JSON.stringify({ v: 1, repo: REPO, cookies: [], storage: [{ origin: "https://a.example", storage: emptyStorage() }], too_large: [] })), chrome: w.chrome, back: false, log: w.push,
    send: { check: send.check, importTo: async () => ({ counts: {}, errors: 2 }) } }), /import/);
  assert.deepEqual(w.jar.commands, [], "no setCookies after a failed import");
});

test("no log line holds a cookie, a storage value or a sign-in value", async () => {
  const w = world();
  w.receiver.storages.set("https://a.example", A_STORAGE);
  w.receiver.skipped.set("https://a.example", ["db one"]);
  const list = travelledSignIns(stubStore([field("c-1", "one", [REPO])]) as any, REPO) as TravelledSignIn[];
  const out = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example"], signIns: () => list, idleMinutes: 10, log: w.push }));
  const dst = world([]);
  await importBundle({ plain: out.plain, chrome: dst.chrome, back: false, send: fakeSend(), log: dst.push });
  await importBundle({ plain: out.plain, chrome: dst.chrome, back: true, send: fakeSend(), log: dst.push });
  const lines = [...w.log, ...dst.log];
  assert.ok(lines.length > 0);
  const secrets = ["VAL-", "STORE-SECRET", "PW-SECRET", "user-of-", "sid", "tab"];
  for (const l of lines) for (const s of secrets) assert.ok(!l.includes(s), `a log line holds ${s}: ${l}`);
});
