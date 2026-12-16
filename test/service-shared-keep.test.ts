// The shared profile's write of its session cookies to disk (C12, the session cookies across a stop: the shared
// profile's write). The keep runs on the real sessionCookieCalls and a FakeJar behind a fake receiver with C4's ops
// (`expires` makes a set's cookies persistent; a read with `ends` also gives each persistent cookie within 0.001 s of one
// of them), with a clock of the test's own. The unit part's stops run on the fake unit world. No real Chrome runs; every
// cookie is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeJar } from "../src/service/travel/fake.ts";
import { COOKIES_KEEP_FEATURE, SESSION_COOKIES_FEATURE, sessionCookieCalls, type SessionCookiePort } from "../src/service/profiles/session-cookies.ts";
import { DISK_KEEP_EVERY_MS, DISK_KEEP_SHUTDOWN_MS, DISK_KEEP_SHUTDOWN_MS_MAC, keepEnd, keepEnds, PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_MS_MAC } from "../src/service/profiles/part.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import { ReceiverError } from "../src/service/receiver.ts";
import { SharedKeep } from "../src/service/unit/shared-keep.ts";
import { UnitPart, type StopWhy } from "../src/service/unit/part.ts";
import { Owner, type UnitState } from "../src/service/unit/owner.ts";
import { FakeTools, World } from "./fake-unit-world.ts";

const T0 = Date.parse("2026-12-16T10:00:00Z");
const DAY_S = 86_400;
const sc = (name: string, domain: string, o: Partial<CdpCookie> = {}): CdpCookie =>
  ({ name, value: `${name}-value`, domain, path: "/", expires: -1, session: true, secure: true, httpOnly: true, sameSite: "Lax", ...o });
const SID = sc("made-up-shared-sid", "site.example");
const SUB = sc("made-up-shared-sub", ".app.site.example");
/** A cookie that an earlier write made persistent: an end of the service's form, from yesterday's write. */
const OLD = sc("made-up-shared-old", "other.example", { session: false, expires: keepEnd(T0 - DAY_S * 1000) });
/** A site's own persistent cookie: a whole second, so no read with ends gives it. */
const STORED = sc("made-up-shared-stored", ".site.example", { session: false, expires: 2_000_000_000 });
/** The box's own cookies (the import's rule): a name of box.cookie_names, the prefix agentwatch, a cookie of a box host. */
const BOX_NAME = sc("made-up-box_login", "site.example"), BOX_PREFIX = sc("agentwatch-made-up", "site.example"), BOX_HOST = sc("made-up-shared-boxhost", "box.example");
const NEW = sc("made-up-shared-new", "site.example");
const IMPORTED_VALUE = "made-up-imported-value";
const ALL = [SID, SUB, OLD, STORED, BOX_NAME, BOX_PREFIX, BOX_HOST, NEW];
const boxOwn = (c: { name: string; domain: string }) => c.name === BOX_NAME.name || c.name.startsWith("agentwatch") || c.domain.replace(/^\./, "") === "box.example";
const settle = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

const C2_SAME_SITE: Record<string, string> = { Strict: "strict", Lax: "lax", None: "no_restriction" };
const DETAIL_SAME_SITE: Record<string, string> = { strict: "Strict", lax: "Lax", no_restriction: "None" };
/** A cookie of the jar as chrome.cookies gives it (C2's form). */
const asC2 = (c: CdpCookie) => ({
  name: c.name, value: c.value, domain: c.domain, hostOnly: !c.domain.startsWith("."), path: c.path, secure: c.secure === true, httpOnly: c.httpOnly === true,
  sameSite: C2_SAME_SITE[c.sameSite ?? ""] ?? "unspecified", session: c.session === true, ...(c.session === true ? {} : { expirationDate: c.expires }), storeId: "0",
});
/** A C2 cookie as Storage.setCookies takes it. */
const setDetail = (c: Record<string, any>) => ({
  name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly,
  ...(c.hostOnly ? { url: `${c.secure ? "https" : "http"}://${String(c.domain).replace(/^\./, "")}${c.path}` } : { domain: c.domain }),
  ...(DETAIL_SAME_SITE[c.sameSite] ? { sameSite: DETAIL_SAME_SITE[c.sameSite] } : {}),
});

/**
 * The keep with its fakes. `recv.fail` refuses that op with a text that quotes a cookie, `recv.hang` never answers it,
 * `recv.hold` answers it (its cookies taken at the call) only at `recv.release()`. `t.auto`: each wait of the keep moves
 * the clock. `keep: false`: no cookies_keep in the hello; `box: false`: no box known; `mac`: the Mac's bounds.
 */
function keepRig(o: { keep?: boolean; box?: boolean; mac?: boolean } = {}) {
  const t = { now: 0, auto: false };
  const jar = new FakeJar();
  const ops: { op: string; body: any; wait: number }[] = [];
  const logs: string[] = [];
  const recv = { fail: null as string | null, hang: null as string | null, hold: null as string | null, release: null as (() => void) | null };
  const st = { chrome: "100:5" as string | null, up: true, box: o.box !== false };
  const features = new Set(["scopes", SESSION_COOKIES_FEATURE, ...(o.keep === false ? [] : [COOKIES_KEEP_FEATURE])]);
  const answer = (op: string, body: any): any => {
    if (op === "session_cookies_read") {
      const ends = Array.isArray(body.ends) ? (body.ends as number[]) : null;
      return { cookies: jar.cookies.filter((c) => c.session === true || (ends !== null && ends.some((e) => Math.abs((c.expires ?? 0) - e) <= 0.001))).map(asC2) };
    }
    if (op === "session_cookies_set") {
      const list = body.cookies as Record<string, any>[];
      if (list.some((c) => "expirationDate" in c || c.session !== true)) throw new ReceiverError("refused", "bad request");
      jar.command("Storage.setCookies", { cookies: list.map((c) => ({ ...setDetail(c), ...(Object.hasOwn(body, "expires") ? { expires: body.expires } : {}) })) });
      return { set: list.length, failed: 0 };
    }
    throw new Error(`the fake receiver has no ${op}`);
  };
  const port: SessionCookiePort = {
    features: () => (st.up ? features : new Set<string>()),
    request: async (op, body, wait) => {
      ops.push({ op, body: structuredClone(body), wait });
      if (recv.hang === op) return new Promise(() => {});
      if (recv.fail === op) throw new ReceiverError("refused", `cookies failed ${SID.name}=${SID.value}`);
      const a = answer(op, body);
      if (recv.hold === op) { recv.hold = null; await new Promise<void>((r) => { recv.release = r; }); }
      return a;
    },
  };
  const io = { ...sessionCookieCalls(() => null, () => port, true, (l) => logs.push(`shared profile: ${l}`)), ...(o.mac ? { readMs: PROFILE_SESSION_READ_MS_MAC, setMs: PROFILE_SESSION_SET_MS_MAC, shutdownMs: DISK_KEEP_SHUTDOWN_MS_MAC } : {}) };
  const keep = new SharedKeep({
    io, chrome: () => st.chrome, up: () => st.up, boxCookie: () => (st.box ? boxOwn : null), log: (l) => logs.push(l),
    clock: () => t.now, wall: () => T0 + t.now, sleep: () => new Promise((r) => setImmediate(() => { if (t.auto) t.now += 50; r(undefined); })),
  });
  const of = (name: string) => jar.cookies.find((c) => c.name === name);
  const cookieOps = () => ops.map((q) => q.op);
  return { t, jar, ops, logs, recv, st, keep, of, cookieOps };
}

/** No log line holds a name or a value of the test's cookies. */
const noCookieInLogs = (logs: string[]) => {
  for (const s of [...ALL.flatMap((c) => [c.name, c.value]), IMPORTED_VALUE]) assert.ok(!logs.some((l) => l.includes(s)), `no log line holds ${s}`);
};

test("after a send's import: the write reads with the service's ends and sets each session cookie and each cookie of the service's form but the box's own, with today's end; the send's answer comes after the set; a site's own stored cookie is not read", async () => {
  const r = keepRig();
  r.jar.cookies = [SID, SUB, OLD, STORED, BOX_NAME, BOX_PREFIX, BOX_HOST].map((c) => ({ ...c }));
  const a = await r.keep.sendImport(async () => { r.jar.cookies.push({ ...NEW }); return "counts"; });
  assert.equal(a, "counts");
  assert.deepEqual(r.cookieOps(), ["session_cookies_read", "session_cookies_set"], "the write, before the send's answer");
  const [read, set] = r.ops;
  assert.deepEqual(read.body.ends, keepEnds(T0), "the ends of the last 31 days' writes");
  assert.equal(read.body.ends.length, 31);
  assert.equal(set.body.expires, keepEnd(T0), "today's end");
  assert.deepEqual(set.body.cookies.map((c: any) => c.name).sort(), [NEW.name, OLD.name, SID.name, SUB.name].sort(), "none of the box, not the site's own stored cookie");
  for (const c of [SID, SUB, OLD, NEW]) assert.deepEqual([r.of(c.name)?.session, r.of(c.name)?.expires], [false, keepEnd(T0)], `${c.name} is on disk with today's end`);
  for (const c of [BOX_NAME, BOX_PREFIX, BOX_HOST]) assert.equal(r.of(c.name)?.session, true, `${c.name} stays a session cookie`);
  assert.equal(r.of(STORED.name)?.expires, STORED.expires, "the site's own end stays");
  assert.deepEqual(r.logs, ["shared profile: wrote the 4 cookies that it keeps on disk, each with the end 2027-01-16T00:00:00Z (after a send's import)"]);
  noCookieInLogs(r.logs);
});

test("a write never fails a send or a stop: a refused read (its text quotes a cookie) logs a fixed reason; an import that throws still gets its write and its error; the next write tries again", async () => {
  const r = keepRig();
  r.jar.cookies = [{ ...SID }];
  r.recv.fail = "session_cookies_read";
  assert.equal(await r.keep.sendImport(async () => "counts"), "counts", "the send's answer stands");
  r.recv.fail = "session_cookies_set";
  await r.keep.beforeStop("stop");
  await assert.rejects(r.keep.sendImport(async () => { throw new ReceiverError("timeout", "timeout"); }), (e: any) => e instanceof ReceiverError && e.kind === "timeout", "the import's own error");
  assert.deepEqual(r.logs, [
    "shared profile: its cookies were not written to disk after a send's import (the read: an error (ReceiverError)); the next write tries again",
    "shared profile: its cookies were not written to disk before its Chrome stops (stop) (the set: an error (ReceiverError)); the next write tries again",
    "shared profile: its cookies were not written to disk after a send's import (the set: an error (ReceiverError)); the next write tries again",
  ]);
  r.recv.fail = null;
  await r.keep.beforeStop("idle");
  assert.deepEqual([r.of(SID.name)?.session, r.logs.at(-1)], [false, "shared profile: wrote the 1 cookies that it keeps on disk, each with the end 2027-01-16T00:00:00Z (before its Chrome stops (idle))"]);
  noCookieInLogs(r.logs);
});

test("no write without the receiver's cookies_keep, with no box known, with no Chrome of the shared profile (also the copy's Chrome) or with the link down: no cookie op at all", async () => {
  const cases: [string, Parameters<typeof keepRig>[0], (r: ReturnType<typeof keepRig>) => void][] = [
    ["no cookies_keep", { keep: false }, () => {}],
    ["no box", { box: false }, () => {}],
    ["no Chrome, or the copy's", {}, (r) => { r.st.chrome = null; }],
    ["the link down", {}, (r) => { r.st.up = false; }],
  ];
  for (const [what, o, set] of cases) {
    const r = keepRig(o);
    r.jar.cookies = [{ ...SID }];
    set(r);
    assert.equal(await r.keep.sendImport(async () => "counts"), "counts");
    await r.keep.beforeStop("stop");
    r.keep.turn();
    r.t.now += DISK_KEEP_EVERY_MS;
    r.keep.turn();
    await settle();
    await r.keep.shutdownWrite();
    assert.deepEqual(r.ops, [], what);
    assert.deepEqual(r.logs, [], what);
    assert.equal(r.of(SID.name)?.session, true, what);
  }
});

test("every 10 minutes while its Chrome runs and its link is up: the turn counts from the first sight of a Chrome, never waits for its write, skips while the link is down, moves with each write, and starts again for a new Chrome", async () => {
  const r = keepRig();
  try {
    r.jar.cookies = [{ ...SID }];
    const writes = () => r.ops.filter((q) => q.op === "session_cookies_set").length;
    r.keep.turn();
    r.t.now += DISK_KEEP_EVERY_MS - 1;
    r.keep.turn();
    await settle();
    assert.equal(r.ops.length, 0, "not before 10 min");
    r.t.now += 1;
    r.recv.hold = "session_cookies_read";
    assert.equal(r.keep.turn(), undefined);
    await settle();
    assert.deepEqual(r.cookieOps(), ["session_cookies_read"], "the turn's read runs, and the turn did not wait for it");
    r.keep.turn();
    await settle();
    assert.equal(r.ops.length, 1, "one write at a time");
    r.recv.release!();
    await settle();
    assert.equal(writes(), 1);
    assert.equal(r.logs.at(-1), "shared profile: wrote the 1 cookies that it keeps on disk, each with the end 2027-01-16T00:00:00Z (at its 10 min turn)");
    r.t.now += DISK_KEEP_EVERY_MS;
    r.st.up = false;
    r.keep.turn();
    await settle();
    assert.equal(writes(), 1, "no turn while the link is down");
    r.st.up = true;
    r.keep.turn();
    await settle();
    assert.equal(writes(), 2, "the overdue turn runs when the link is up again");
    r.t.now += DISK_KEEP_EVERY_MS / 2;
    await r.keep.sendImport(async () => "counts");
    assert.equal(writes(), 3);
    r.t.now += DISK_KEEP_EVERY_MS - 1;
    r.keep.turn();
    await settle();
    assert.equal(writes(), 3, "the write after the import moved the turn");
    r.st.chrome = "200:9";
    r.t.now += 1;
    r.keep.turn();
    await settle();
    assert.equal(writes(), 3, "a new Chrome's first sight starts the turn again");
    r.t.now += DISK_KEEP_EVERY_MS;
    r.keep.turn();
    await settle();
    assert.equal(writes(), 4);
    noCookieInLogs(r.logs);
  } finally { r.recv.release?.(); }
});

test("one lock: an import that comes during a turn's read waits for the turn's set, so that set never writes over the import; the write after the import writes the imported cookie", async () => {
  const r = keepRig();
  try {
    r.jar.cookies = [{ ...SID }];
    r.keep.turn();
    r.t.now += DISK_KEEP_EVERY_MS;
    r.recv.hold = "session_cookies_read";
    r.keep.turn();
    await settle();
    assert.deepEqual(r.cookieOps(), ["session_cookies_read"]);
    let imported = false;
    const send = r.keep.sendImport(async () => {
      imported = true;
      r.jar.command("Storage.setCookies", { cookies: [setDetail({ ...asC2(SID), value: IMPORTED_VALUE })] });
      return "counts";
    });
    await settle();
    assert.equal(imported, false, "the import waits for the turn's write");
    r.recv.release!();
    assert.equal(await send, "counts");
    assert.equal(imported, true);
    assert.deepEqual(r.cookieOps(), ["session_cookies_read", "session_cookies_set", "session_cookies_read", "session_cookies_set"]);
    assert.deepEqual([r.of(SID.name)?.value, r.of(SID.name)?.session, r.of(SID.name)?.expires], [IMPORTED_VALUE, false, keepEnd(T0 + DISK_KEEP_EVERY_MS)], "the import's value is on disk");
    noCookieInLogs(r.logs);
  } finally { r.recv.release?.(); }
});

test("the service's own stop: one write within 2 s (8 s with the Mac's bounds), also the wait for the lock; the keep stops no Chrome, and no write runs after it", async () => {
  const r = keepRig();
  r.jar.cookies = [{ ...SID }];
  await r.keep.shutdownWrite();
  assert.deepEqual(r.cookieOps(), ["session_cookies_read", "session_cookies_set"]);
  assert.equal(r.logs.at(-1), "shared profile: wrote the 1 cookies that it keeps on disk, each with the end 2027-01-16T00:00:00Z (before the service stops)");
  assert.equal(r.st.chrome, "100:5", "the shared Chrome stays");
  await r.keep.shutdownWrite();
  await r.keep.sendImport(async () => "counts");
  await r.keep.beforeStop("stop");
  r.t.now += DISK_KEEP_EVERY_MS;
  r.keep.turn();
  r.keep.turn();
  await settle();
  assert.equal(r.ops.length, 2, "no write after the service's own stop");
  for (const [mac, bound] of [[false, DISK_KEEP_SHUTDOWN_MS], [true, DISK_KEEP_SHUTDOWN_MS_MAC]] as const) {
    // A set that never answers: the write ends at the bound.
    const h = keepRig({ mac });
    h.jar.cookies = [{ ...SID }];
    h.t.auto = true;
    h.recv.hang = "session_cookies_set";
    await h.keep.shutdownWrite();
    assert.ok(h.t.now >= bound - 100 && h.t.now <= bound + 200, `${mac ? "Mac" : "Linux"}: ${h.t.now} ms`);
    assert.ok(h.ops[0].wait <= bound && h.ops[0].wait > bound - 1000, `the read's wait: ${h.ops[0].wait}`);
    // A lock that another step holds: the bound counts its wait, and nothing goes after it.
    const l = keepRig({ mac });
    l.jar.cookies = [{ ...SID }];
    l.t.auto = true;
    void l.keep.lock(() => new Promise(() => {}));
    await l.keep.shutdownWrite();
    assert.ok(l.t.now >= bound && l.t.now <= bound + 100, `${mac ? "Mac" : "Linux"}, the lock's wait: ${l.t.now} ms`);
    assert.deepEqual(l.ops, []);
  }
  assert.deepEqual([DISK_KEEP_SHUTDOWN_MS, DISK_KEEP_SHUTDOWN_MS_MAC], [2_000, 8_000]);
});

// ------------------------------------------------------------------ the unit part's stops

const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const CONFIG = { enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The unit part on the fake world with a keep that records each beforeStop at its end: its kind, and whether Chrome still ran and the unit's lock was held. */
async function unitRig(o: { watchLimitMs?: number } = {}) {
  const w = new World();
  const tools = new FakeTools();
  const logs: string[] = [];
  const calls: { why: StopWhy; alive: boolean; locked: boolean }[] = [];
  let part!: UnitPart;
  const keep = {
    turns: 0, throws: false,
    async beforeStop(why: StopWhy) {
      const id = part.unit.chromeId();
      // A write takes time: the stop must wait for its end.
      await sleep(20);
      calls.push({ why, alive: id !== null && w.alive(id.pid), locked: part.unit.locked });
      if (keep.throws) throw new Error("made-up");
    },
    turn() { keep.turns++; },
  };
  part = new UnitPart({
    paths: w.paths, procs: w.procs, tools, log: (l) => logs.push(l),
    owner: new Owner(async () => ACTIVE, (l) => logs.push(l)),
    endpoint: () => ({ form: "pidfd" }), sessionsComplete: () => true,
    unit: { ...w.deps(tools, { displays: { first: 173, last: 175 } }) },
    clock: () => w.now, wall: () => T0 + w.now,
    superviseMs: 10, watchMs: 5, watchLimitMs: o.watchLimitMs ?? 100 * 3_600_000, firstCheckMs: 100 * 3_600_000,
    use: { now: () => [], quietFor: () => Infinity },
    keep,
  });
  await part.begin();
  part.onConfig(CONFIG);
  const start = async () => {
    assert.deepEqual(await part.startBrowser(null), { data: {} });
    return w.named("chromium")[0].pid;
  };
  const gone = async (pid: number) => { for (let i = 0; i < 400 && w.alive(pid); i++) await sleep(5); assert.equal(w.alive(pid), false, "Chrome stopped"); };
  return { w, part, logs, calls, keep, start, gone, close: async () => { await part.stop(); w.close(); } };
}

test("each stop of the shared Chrome by the service awaits the keep's write first, under the unit's lock while Chrome still runs: the daemon's stop, enabled false, the switch to repo profiles, the stop by use, the fail-closed watch and a move; a write that throws stops nothing less", async () => {
  const r = await unitRig();
  try {
    const kinds: StopWhy[] = [];
    const check = (why: StopWhy) => {
      kinds.push(why);
      assert.deepEqual(r.calls.at(-1), { why, alive: true, locked: true }, `${why}: the write before the stop`);
      assert.equal(r.calls.length, kinds.length, `${why}: one write`);
    };
    let pid = await r.start();
    assert.deepEqual(await r.part.stopBrowser({ kind: "operator", user: "ann", via: "web" }), { data: {} });
    await r.gone(pid);
    check("stop");
    pid = await r.start();
    r.part.onConfig({ ...CONFIG, enabled: false });
    await r.gone(pid);
    check("off");
    r.part.onConfig(CONFIG);
    pid = await r.start();
    await r.part.stopForSwitch();
    await r.gone(pid);
    check("off");
    pid = await r.start();
    r.w.now += 10 * 60_000;
    await r.gone(pid);
    check("idle");
    pid = await r.start();
    r.part.mover.revert({ old: "157.0.0.0", new: "158.0.0.0", deadline: 0, stops: r.part.unit.stopCount, pid }, "made-up");
    await r.gone(pid);
    check("move");
    r.keep.throws = true;
    for (let i = 0; i < 400 && r.w.named("chromium").length === 0; i++) await sleep(5);
    pid = r.w.named("chromium")[0]?.pid ?? (await r.start());
    assert.deepEqual(await r.part.stopBrowser(null), { data: {} });
    await r.gone(pid);
    assert.equal(r.calls.at(-1)!.why, "stop", "a write that throws: the stop goes on");
    assert.ok(r.keep.turns > 0, "the watch's check gives the keep its turn");
  } finally { await r.close(); }
  // The fail-closed watch's stop (here with no receiver: the keep then writes nothing, but its call comes first).
  const v = await unitRig({ watchLimitMs: 60_000 });
  try {
    const pid = await v.start();
    while (v.part.watch.missingFor() === null) await sleep(2);
    v.w.now += 61_000;
    await v.gone(pid);
    assert.deepEqual(v.calls, [{ why: "watch", alive: true, locked: true }]);
  } finally { await v.close(); }
});
