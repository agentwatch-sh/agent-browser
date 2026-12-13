// The travel's bundle (the Mac profiles design, 6.3; C12, the travel: the export and the import): the export of a repo
// profile's cookies, storage and granted sign-ins into one plain JSON, and its import into a travel's folder or back into
// the repo profile. Fakes only (travel-fakes.ts): no browser, no network; every host, cookie and value is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import type { RecordFields } from "../src/service/signins/seal.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import type { Stage1c } from "../src/service/stage1c.ts";
import { cookieParams, EXPORT_DEADLINE_MS, receiverPortOf, type TravelSend, EXPORT_WAIT_MS, exportBundle, importBundle, STORAGE_MAX, travelledSignIns, type Bundle, type TravelledSignIn } from "../src/service/travel/bundle.ts";
import { BUNDLE_MAX } from "../src/service/travel/seal.ts";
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

test("the travel's tab sessions of the service's own never ask for a minimized window: each windows.create of the export, the way out and the way back has the seed's createData with no state", async () => {
  const creates: unknown[] = [];
  const seen = <T extends ReturnType<typeof world>>(w: T): T => {
    const call = w.chrome.call.bind(w.chrome);
    w.chrome.call = (async (op: string, args: unknown[], o: { wait: number }) => {
      if (op === "windows.create") creates.push(structuredClone(args));
      return call(op, args, o);
    }) as typeof w.chrome.call;
    return w;
  };
  const src = seen(world());
  src.receiver.storages.set("https://a.example", A_STORAGE);
  const plain = ok(await exportBundle({ chrome: src.chrome, repo: REPO, origins: () => ["https://a.example"], log: src.push })).plain;
  for (const back of [false, true]) {
    const dst = seen(world(back ? COOKIES : []));
    await importBundle({ repo: REPO, plain, chrome: dst.chrome, back, send: fakeSend(), log: dst.push });
  }
  assert.ok(creates.length >= 3, "the export, the way out and the way back each open one");
  for (const c of creates) assert.deepEqual(c, [{ url: "about:blank", focused: false, incognito: true }, "seed", "fetch"]);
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
  const got = await importBundle({ repo: REPO, plain, chrome: dst.chrome, back: false, send: fakeSend(), log: dst.push });
  assert.deepEqual(got, []);
  assert.deepEqual(dst.timeline, ["import", "import", "Storage.setCookies"]);
  const imports = dst.receiver.requests.filter((q) => q.op === "import").map((q) => [q.body.state.domain, q.body.state.origin, q.body.state.cookies.map((c: any) => c.name).sort()]);
  assert.deepEqual(imports, [["a.example", "https://a.example", ["sid", "wide"]], ["b.example", "https://b.example", ["part"]]]);
  assert.deepEqual(dst.receiver.storages.get("https://a.example"), A_STORAGE);
  assert.deepEqual(byKey(dst.jar.cookies), byKey(COOKIES), "host-only, domain, partitioned, httpOnly, sameSite, expires and session cookies as they left");
  assert.ok(dst.jar.commands.every((c) => c !== "Storage.clearCookies"), "the way out clears nothing");
});

test("back: the storage imports first, then clearCookies; a cookie that the bundle lacks is gone; sign-ins in the bundle are not returned", async () => {
  const src = world();
  src.receiver.storages.set("https://a.example", A_STORAGE);
  const plain = ok(await exportBundle({ chrome: src.chrome, repo: REPO, origins: () => ["https://a.example"], log: src.push })).plain;

  const dst = world([...COOKIES, { name: "dropped", value: "VAL-dropped-5", domain: "a.example", path: "/", session: true }]);
  const got = await importBundle({ repo: REPO, plain, chrome: dst.chrome, back: true, send: fakeSend(), log: dst.push });
  assert.deepEqual(got, []);
  assert.deepEqual(dst.timeline.slice(0, 2), ["import", "Storage.clearCookies"]);
  assert.deepEqual(byKey(dst.jar.cookies), byKey(COOKIES));
  assert.ok(!dst.jar.cookies.some((c) => c.name === "dropped"));
});

test("the way out's import gives the travelled sign-ins back to the caller", async () => {
  const w = world([]);
  const list = travelledSignIns(stubStore([field("c-1", "one", [REPO])]) as any, REPO) as TravelledSignIn[];
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [], storage: [], too_large: [], sign_ins: list, idle_stop_minutes: 12 };
  const got = await importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: false, send: fakeSend(), log: w.push });
  assert.deepEqual(got, list);
});

test("a bundle with a wrong shape, and an import that the receiver or the check refuses, fail the import", async () => {
  const w = world([]);
  const imp = (b: unknown) => importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(b)), chrome: w.chrome, back: false, send: fakeSend(), log: w.push });
  await assert.rejects(imp({ v: 2, repo: REPO, cookies: [], storage: [], too_large: [] }), /bundle/);
  await assert.rejects(imp({ v: 1, repo: REPO, cookies: "x", storage: [], too_large: [] }), /bundle/);
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from("{"), chrome: w.chrome, back: false, send: fakeSend(), log: w.push }), /bundle/);
  await assert.rejects(imp({ v: 1, repo: REPO, cookies: [], storage: [{ origin: "https://a.example", storage: { local: 1 } }], too_large: [] }), /refused/);
  const send = fakeSend();
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify({ v: 1, repo: REPO, cookies: [], storage: [{ origin: "https://a.example", storage: emptyStorage() }], too_large: [] })), chrome: w.chrome, back: false, log: w.push,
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
  await importBundle({ repo: REPO, plain: out.plain, chrome: dst.chrome, back: false, send: fakeSend(), log: dst.push });
  await importBundle({ repo: REPO, plain: out.plain, chrome: dst.chrome, back: true, send: fakeSend(), log: dst.push });
  const lines = [...w.log, ...dst.log];
  assert.ok(lines.length > 0);
  const secrets = ["VAL-", "STORE-SECRET", "PW-SECRET", "user-of-", "sid", "tab"];
  for (const l of lines) for (const s of secrets) assert.ok(!l.includes(s), `a log line holds ${s}: ${l}`);
});

const boxCookies: CdpCookie[] = [
  { name: "keep", value: "VAL-keep-6", domain: "a.example", path: "/", session: true },
  { name: "boxsess", value: "VAL-box-7", domain: "a.example", path: "/", session: true },
  { name: "agentwatch_t", value: "VAL-aw-8", domain: "a.example", path: "/", session: true },
  { name: "other", value: "VAL-other-9", domain: "box.invalid", path: "/", session: true },
];

test("the final setCookies drops the box's own cookies by the check's rule and logs the count", async () => {
  const src = world(boxCookies);
  const plain = ok(await exportBundle({ chrome: src.chrome, repo: REPO, origins: () => ["https://a.example"], log: src.push })).plain;
  const dst = world([]);
  await importBundle({ repo: REPO, plain, chrome: dst.chrome, back: false, send: fakeSend(["boxsess"]), log: dst.push });
  assert.deepEqual(dst.jar.cookies.map((c) => c.name), ["keep"]);
  assert.ok(dst.log.some((l) => /, 3 cookies dropped\b/.test(l)), dst.log.join("|"));
});

test("back: every origin is checked before the jar is cleared; one bad origin leaves the jar as it was", async () => {
  const w = world(COOKIES);
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [], too_large: [], storage: [{ origin: "https://a.example", storage: emptyStorage() }, { origin: "https://x.example", storage: { local: 1 } }] };
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: true, send: fakeSend(), log: w.push }), /refused/);
  assert.deepEqual(w.jar.commands, []);
  assert.deepEqual(w.receiver.requests, []);
  assert.deepEqual(byKey(w.jar.cookies), byKey(COOKIES));
});

test("back: a failing storage import sends no clearCookies, so the repo profile keeps its other cookies", async () => {
  const w = world(COOKIES);
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [COOKIES[0]], too_large: [], storage: [{ origin: "https://a.example", storage: A_STORAGE }, { origin: "https://b.example", storage: B_STORAGE }] };
  const send = fakeSend();
  let n = 0;
  const failing: TravelSend = { check: send.check, importTo: (port, checked, wait, imported) => (++n === 2 ? Promise.resolve({ counts: {}, errors: 1 }) : send.importTo(port, checked, wait, imported)) };
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: true, send: failing, log: w.push }), /import failed/);
  assert.equal(n, 2);
  assert.ok(!w.timeline.includes("Storage.clearCookies") && !w.timeline.includes("Storage.setCookies"), w.timeline.join());
});

test("stored: the origins of the storage that came in, in the bundle's order, once the import is done; an origin on the box's own host is not among them", async () => {
  const w = world([]);
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [], too_large: [], storage: [{ origin: "https://b.example", storage: B_STORAGE }, { origin: "https://box.invalid", storage: A_STORAGE }, { origin: "https://a.example", storage: A_STORAGE }] };
  const seen: string[][] = [];
  await importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: false, send: fakeSend(), stored: (o) => seen.push(o), log: w.push });
  assert.deepEqual(seen, [["https://b.example", "https://a.example"]]);
  const send = fakeSend();
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: false, stored: (o) => seen.push(o), log: w.push,
    send: { check: send.check, importTo: async () => ({ counts: {}, errors: 1 }) } }), /import/);
  assert.equal(seen.length, 1, "a failed import reports nothing");
});

test("the real importTo of stage 1c fits TravelSend, and the port of a travel's Chrome is a ReceiverPort that carries the imported callback", async () => {
  type Real = Stage1c["importTo"];
  const fits = (real: Real): TravelSend["importTo"] => real;
  assert.equal(typeof fits, "function");
  const w = world([]);
  const port = receiverPortOf(w.chrome.port);
  assert.equal(port.isUp(), true);
  const bundle: Bundle = { v: 1, repo: REPO, cookies: [COOKIES[0]], too_large: [], storage: [{ origin: "https://a.example", storage: emptyStorage() }] };
  const seen: [string, number][] = [];
  await importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: false, send: fakeSend(), imported: (d, n) => seen.push([d, n]), log: w.push });
  assert.deepEqual(seen, [["a.example", 1]]);
});

test("a bundle near the limit drops one more storage when the too_large names push it over", async () => {
  const origins = Array.from({ length: 9 }, (_, i) => `https://h${i}.example`);
  const run = async (pad: number) => {
    const w = world([{ ...COOKIES[0], value: "p".repeat(pad) }]);
    origins.forEach((o, i) => w.receiver.storages.set(o, { ...emptyStorage(), local: { k: "x".repeat(8_300_000 - (8 - i) * 50_000) } }));
    return ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => origins, log: w.push }));
  };
  const first = await run(10);
  const pad = BUNDLE_MAX + 1 - first.plain.length + 10;
  const r = await run(pad);
  assert.ok(r.plain.length <= BUNDLE_MAX);
  assert.deepEqual(r.tooLarge, ["https://h8.example", "https://h7.example"]);
});

test("an export_storage answer for another origin, or with neither storage nor tooLarge, fails the export", async () => {
  for (const answer of [{ origin: "https://other.example", storage: emptyStorage() }, { origin: "https://a.example" }]) {
    const w = world();
    w.receiver.request = async () => answer;
    await assert.rejects(exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example"], log: w.push }), /export_storage/);
  }
});

test("the read stops once the running total passes the limit: the rest go to too_large", async () => {
  const w = world([{ ...COOKIES[0], value: "p".repeat(5000) }]);
  const origins = Array.from({ length: 10 }, (_, i) => `https://h${i}.example`);
  origins.forEach((o) => w.receiver.storages.set(o, { ...emptyStorage(), local: { k: "x".repeat(8_388_500) } }));
  const r = ok(await exportBundle({ chrome: w.chrome, repo: REPO, origins: () => origins, log: w.push }));
  assert.equal(w.receiver.requests.length, 8);
  assert.ok(r.tooLarge.includes("https://h8.example") && r.tooLarge.includes("https://h9.example"));
  assert.ok(r.plain.length <= BUNDLE_MAX);
});

test("an export past its deadline fails; the wait of one request is cut to what is left", async () => {
  assert.equal(EXPORT_DEADLINE_MS, 600_000);
  const w = world([]);
  let t = 0;
  const request = w.receiver.request.bind(w.receiver);
  w.receiver.request = async (op, body, ms) => { t += 400_000; return request(op, body, ms); };
  await assert.rejects(exportBundle({ chrome: w.chrome, repo: REPO, origins: () => ["https://a.example", "https://b.example", "https://c.example"], now: () => t, log: w.push }), /deadline/);
  assert.equal(w.receiver.requests.length, 2);
  assert.deepEqual(w.receiver.requests.map((q) => q.ms), [120_000, 120_000]);
});

test("a sign-in record that is not approved, is not granted to the repo, or has a wrong agent object fails the import", async () => {
  const good = { fields: field("c-1", "one", [REPO]), username: "u", password: "p" };
  const bad = (f: Record<string, unknown>) => ({ ...good, fields: { ...good.fields, ...f } });
  const imp = (s: unknown) => importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify({ v: 1, repo: REPO, cookies: [], storage: [], too_large: [], sign_ins: [s] })), chrome: world([]).chrome, back: false, send: fakeSend(), log: () => {} });
  await imp(good);
  for (const f of [{ approved: false }, { repos: null }, { repos: ["other/repo"] }, { by: "agent" }, { by: "agent", agent: { repo: 1, scope: "s" } }, { by: "operator", agent: { repo: null, scope: "s" } }, { by: "other" }]) {
    await assert.rejects(imp(bad(f)), /wrong shape/, JSON.stringify(f));
  }
  await imp(bad({ by: "agent", agent: { repo: REPO, scope: "s" } }));
});

test("a bundle of another repo is refused before anything is touched", async () => {
  const w = world(COOKIES);
  const plain = Buffer.from(JSON.stringify({ v: 1, repo: "other/repo", cookies: [], storage: [], too_large: [] }));
  await assert.rejects(importBundle({ repo: REPO, plain, chrome: w.chrome, back: true, send: fakeSend(), log: w.push }), /repo/);
  assert.deepEqual(w.jar.commands, []);
});

test("an origin on the box's own host is skipped, with its cookies, and counted; the normal origin imports and the way back clears once", async () => {
  const w = world([{ name: "old", value: "VAL-old-1", domain: "a.example", path: "/", session: true }]);
  const bundle: Bundle = {
    v: 1, repo: REPO, too_large: [],
    cookies: [COOKIES[0], { name: "own", value: "VAL-own-2", domain: "box.invalid", path: "/", session: true }],
    storage: [{ origin: "https://box.invalid", storage: A_STORAGE }, { origin: "https://a.example", storage: B_STORAGE }],
  };
  await importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bundle)), chrome: w.chrome, back: true, send: fakeSend(), log: w.push });
  assert.deepEqual(w.receiver.requests.map((q) => q.body.state.origin), ["https://a.example"]);
  assert.deepEqual(w.timeline, ["import", "Storage.clearCookies", "Storage.setCookies"]);
  assert.deepEqual(w.jar.cookies.map((c) => c.name), ["sid"]);
  assert.ok(w.log.some((l) => /, 1 origins skipped\b/.test(l)) && w.log.every((l) => !l.includes("box.invalid")), w.log.join("|"));
  const bad: Bundle = { ...bundle, storage: [{ origin: "https://a.example", storage: { local: 1 } }] };
  await assert.rejects(importBundle({ repo: REPO, plain: Buffer.from(JSON.stringify(bad)), chrome: w.chrome, back: true, send: fakeSend(), log: w.push }), /refused/, "another refusal still fails");
});
