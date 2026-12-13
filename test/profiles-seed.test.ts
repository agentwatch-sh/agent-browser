// The seed of a repo profile (C12, the repo profiles: the cookie rule, the seed; the per-repo profiles plan, task 5): only
// the cookies that Chrome would send to the hosts of the profile's entry in seed_hosts move, seed.json and the row keep
// the result, a profile with no entry gets none, a failed copy clears the profile's cookies and says failed, and no
// profile gets a copy twice. The read runs on the shared profile's Chrome before the profile's Chrome starts; the write
// goes through the profile's receiver before its set_scopes. Fakes only, with made-up cookies.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { c2Cookie, cookieFor, ownTabCommand, ProfileSeeds, readSeedFile, readShared, SEED_FILE, seedCookies, seedImports, type CdpCookie, type OwnTabChrome, type SeedTarget, type SharedChrome } from "../src/service/profiles/seed.ts";
import { checkPayload } from "../src/service/signin/payload.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { Profiles } from "../src/service/profiles/registry.ts";
import { ReceiverError, type ReceiverEvents } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { tempDir } from "./temp-dirs.ts";
import { BridgeError } from "../src/relay/bridge.ts";
import { WAIT_MAX_MS, waitOf } from "../src/service/link/carrier.ts";

const settle = () => new Promise((r) => setImmediate(r));
const cookie = (name: string, domain: string, o: Partial<CdpCookie> = {}): CdpCookie => ({ name, value: `made-up-${name}`, domain, path: "/", secure: true, httpOnly: true, session: true, sameSite: "Lax", ...o });

const SHARED: CdpCookie[] = [
  cookie("host", "example.com"),
  cookie("dom", ".example.com"),
  cookie("login", "login.example.org"),
  cookie("parent", ".example.org"),
  cookie("deep", "a.login.example.org", { session: false, expires: 2_000_000_000 }),
  cookie("other", "other.example.org"),
  cookie("far", ".far.example"),
  cookie("wwwhost", "www.example.net"),
];

test("the cookie rule: a host-only cookie of a named host or a host under one, a domain cookie of such a host or of a parent domain of a named host", () => {
  const hosts = ["example.com", "login.example.org"];
  assert.deepEqual(seedCookies(SHARED, hosts).map((c) => c.name), ["host", "dom", "login", "parent", "deep"]);
  assert.equal(cookieFor({ domain: "other.example.org" }, "login.example.org"), false, "a sibling host-only cookie");
  assert.equal(cookieFor({ domain: ".example.org" }, "login.example.org"), true, "a parent domain's cookie goes to the named host");
  assert.equal(cookieFor({ domain: "example.org" }, "login.example.org"), false, "a host-only cookie of the parent does not");
  assert.equal(cookieFor({ domain: ".sub.example.com" }, "example.com"), true, "a domain cookie of a host under the named host");
  assert.equal(cookieFor({ domain: "badexample.com" }, "example.com"), false, "no suffix match without a dot");
});

test("the write's imports: one for each cookie domain that no other is under, each a C2 payload that the box rule takes, with the hosts that its cookies serve", () => {
  const imps = seedImports(SHARED, ["example.com", "login.example.org"]);
  assert.deepEqual(imps.map((i) => [i.domain, (i.payload.cookies as any[]).map((c) => c.name), i.hosts]), [
    ["example.com", ["host", "dom"], ["example.com"]],
    ["example.org", ["login", "parent", "deep"], ["login.example.org"]],
  ]);
  for (const i of imps) {
    const { state, dropped } = checkPayload(i.payload, ["box.example"], []);
    assert.equal(dropped, 0);
    assert.equal(state.cookies.length, (i.payload.cookies as any[]).length);
  }
  assert.deepEqual(c2Cookie(cookie("deep", "a.login.example.org", { session: false, expires: 2_000_000_000, sameSite: "Strict" })), {
    name: "deep", value: "made-up-deep", domain: "a.login.example.org", path: "/", hostOnly: true, secure: true, httpOnly: true, session: false, sameSite: "strict", expirationDate: 2_000_000_000,
  });
  assert.equal(c2Cookie(cookie("dom", ".example.com", { sameSite: undefined }))!.sameSite, "unspecified");
  assert.equal(c2Cookie({ name: 1 } as any), null);
});

test("one bound for the read and the write: a copy whose read leaves no time for its write imports nothing, clears the profile's cookies and is failed", async () => {
  const f = sides();
  const dir = tempDir("profiles-seed-bound-");
  let now = 0;
  const s = new ProfileSeeds({ dir: (k) => join(dir, k), source: { exists: () => true, read: async () => { now += 29_000; return SHARED; } }, log: () => {}, clock: () => now });
  await s.read("owner.repo", ["example.com"], new AbortController().signal);
  now += 2_000; // the profile's Chrome starts and its receiver says hello
  await s.write("owner.repo", f.target, new AbortController().signal);
  assert.deepEqual(f.calls, ["clear"]);
  assert.deepEqual(s.result("owner.repo"), { state: "failed", hosts: ["example.com"] });
});

/** The fake copy's Chrome and the fake profile side: what each step did. */
function sides(o: { cookies?: CdpCookie[]; readFails?: string; importFails?: string; shared?: boolean } = {}) {
  const calls: string[] = [];
  const imports: Record<string, unknown>[] = [];
  let reading = 0, most = 0;
  const source = {
    exists: () => o.shared !== false,
    read: async () => {
      reading++; most = Math.max(most, reading); calls.push("read");
      await settle();
      reading--;
      if (o.readFails) throw new Error(o.readFails);
      return (o.cookies ?? SHARED).map((c) => ({ ...c }));
    },
  };
  const target: SeedTarget = {
    import: async (payload) => {
      calls.push(`import ${payload.domain}`);
      if (o.importFails) throw new Error(o.importFails);
      imports.push(payload);
      return { cookies_set: (payload.cookies as unknown[]).length };
    },
    clear: async () => { calls.push("clear"); },
  };
  return { calls, imports, source, target, most: () => most };
}

function seeds(src: ReturnType<typeof sides>["source"]) {
  const dir = tempDir("profiles-seed-");
  const results: [string, unknown][] = [], logs: string[] = [];
  const s = new ProfileSeeds({ dir: (k) => join(dir, k), source: src, log: (l) => logs.push(l), result: (k, r) => results.push([k, r]) });
  return { s, dir, results, logs, file: (k: string) => join(dir, k, SEED_FILE) };
}

test("a first start copies only the cookies of the entry's hosts and keeps done with the hosts that got a cookie (seed.json 0600, no cookie in it); a later start copies nothing", async () => {
  const f = sides();
  const x = seeds(f.source);
  const key = "owner.repo";
  assert.equal(x.s.first(key), true);
  const r = await x.s.seed(key, ["example.com", "login.example.org", "none.example"], f.target);
  assert.deepEqual(r, { state: "done", hosts: ["example.com", "login.example.org"] });
  assert.deepEqual(f.calls, ["read", "import example.com", "import example.org"]);
  const names = f.imports.flatMap((p) => (p.cookies as any[]).map((c) => c.name));
  assert.deepEqual(names.sort(), ["deep", "dom", "host", "login", "parent"]);
  assert.deepEqual(x.results, [[key, { state: "done", hosts: ["example.com", "login.example.org"] }]]);
  const text = readFileSync(x.file(key), "utf8");
  assert.deepEqual(JSON.parse(text), { v: 1, state: "done", hosts: ["example.com", "login.example.org"] });
  for (const c of SHARED) { assert.ok(!text.includes(c.value)); assert.ok(!text.includes(`"${c.name}"`)); }
  assert.equal(statSync(x.file(key)).mode & 0o777, 0o600);
  assert.ok(!x.logs.some((l) => SHARED.some((c) => l.includes(c.value))), "no log line holds a value");
  // The next start is no first start: no read, no write.
  assert.equal(x.s.first(key), false);
  assert.deepEqual(await x.s.seed(key, ["example.com"], f.target), { state: "done", hosts: ["example.com", "login.example.org"] });
  assert.equal(f.calls.length, 3);
});

test("a profile with no entry in seed_hosts, and any profile after the shared profile's removal, gets none with no read; seed.json says none", async () => {
  const f = sides();
  const x = seeds(f.source);
  assert.deepEqual(await x.s.seed("no-repo", [], f.target), { state: "none", hosts: [] });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(readSeedFile(join(x.dir, "no-repo")), { state: "none", hosts: [] });
  const g = sides({ shared: false });
  const y = seeds(g.source);
  assert.deepEqual(await y.s.seed("owner.repo", ["example.com"], g.target), { state: "none", hosts: [] });
  assert.deepEqual(g.calls, []);
});

test("a failed copy (the read, or an import) clears the profile's cookies and keeps failed with the hosts that it was to copy", async () => {
  for (const o of [{ readFails: "the copy's Chrome did not start" }, { importFails: "timeout" }]) {
    const f = sides(o);
    const x = seeds(f.source);
    const r = await x.s.seed("owner.repo", ["example.com", "login.example.org"], f.target);
    assert.deepEqual(r, { state: "failed", hosts: ["example.com", "login.example.org"] });
    assert.equal(f.calls.at(-1), "clear", JSON.stringify(f.calls));
    assert.deepEqual(JSON.parse(readFileSync(x.file("owner.repo"), "utf8")), { v: 1, state: "failed", hosts: ["example.com", "login.example.org"] });
  }
});

test("the step's abort: past the part's bound (the reason late) the copy is failed, and the clear comes after the import in flight ended; a stop leaves no seed.json, so the next start copies; reads run one at a time", async () => {
  const f = sides();
  const x = seeds(f.source);
  await x.s.read("owner.repo", ["example.com"], new AbortController().signal);
  const late = new AbortController();
  let answer: (v: { cookies_set: number }) => void = () => {};
  const hung: SeedTarget = { import: () => new Promise((r) => { f.calls.push("import"); answer = r; }), clear: async () => { f.calls.push("clear"); } };
  const w = x.s.write("owner.repo", hung, late.signal);
  await settle();
  late.abort("late");
  assert.deepEqual(readSeedFile(join(x.dir, "owner.repo")), { state: "failed", hosts: ["example.com"] }, "failed at the abort");
  await settle();
  assert.equal(f.calls.at(-1), "import", "no clear while the import is in flight");
  answer({ cookies_set: 2 });
  await w;
  assert.equal(f.calls.at(-1), "clear", "the clear after the import's answer: the profile keeps no copied cookie");
  assert.deepEqual(readSeedFile(join(x.dir, "owner.repo")), { state: "failed", hosts: ["example.com"] });
  // A stop during the read: no plan, no seed.json.
  const stop = new AbortController();
  const r = x.s.read("other.tool", ["example.com"], stop.signal);
  stop.abort();
  await r;
  await x.s.write("other.tool", f.target, new AbortController().signal);
  assert.equal(existsSync(x.file("other.tool")), false);
  assert.equal(x.s.first("other.tool"), true);
  // Two reads at once: one at a time through the copy's Chrome; copying() holds while they run.
  const g = sides();
  const y = seeds(g.source);
  const a = y.s.read("a.repo", ["example.com"], new AbortController().signal), b = y.s.read("b.repo", ["example.com"], new AbortController().signal);
  assert.equal(y.s.copying(), true);
  await Promise.all([a, b]);
  assert.equal(g.most(), 1);
  assert.equal(y.s.copying(), false);
});

/**
 * The copy's Chrome: a fake model's bridge and the main link. Its clock has the real clock's form (performance.now(): a
 * fraction). A wait that is not an integer from 1 to WAIT_MAX_MS gets the receiver's `bad wait` (C10: the carrier sends
 * such a wait as it is).
 */
function sharedChrome(o: { running?: boolean; startFails?: string; up?: boolean; now?: number; callMs?: number; createFails?: string; minimized?: boolean } = {}): SharedChrome & { calls: string[]; waits: unknown[]; creates: unknown[] } {
  const calls: string[] = [], waits: unknown[] = [], creates: unknown[] = [];
  let now = o.now ?? 0.375, runs = o.running ?? false;
  return {
    calls, waits, creates,
    ...(o.minimized === undefined ? {} : { minimized: o.minimized }),
    running: () => runs,
    start: async () => { calls.push("start"); if (o.startFails) return o.startFails; runs = true; return null; },
    stop: async () => { calls.push("stop"); runs = false; },
    ready: () => runs && o.up !== false,
    call: async (op: string, args: unknown[], co: { wait: number }): Promise<any> => {
      waits.push(co.wait);
      if (waitOf({ op, wait: co.wait })[1]) throw new BridgeError("bad wait", co.wait);
      now += o.callMs ?? 0;
      calls.push(op === "debugger.sendCommand" ? `${op} ${(args as any[])[1]}` : op);
      if (op === "windows.create") {
        creates.push(structuredClone((args as unknown[])[0]));
        assert.deepEqual(args, [{ url: "about:blank", focused: false, incognito: true, ...(o.minimized ? { state: "minimized" } : {}) }, "seed", "fetch"]);
        if (o.createFails) throw new BridgeError(o.createFails, co.wait);
        return { id: 9, incognito: true, tabs: [{ id: 91 }] };
      }
      if (op === "debugger.sendCommand") return { cookies: SHARED };
      return {};
    },
    hide: (tab: number) => { calls.push(`hide ${tab}`); },
    fetchEnd: async () => { calls.push("fetch_end"); },
    sleep: async (ms: number) => { now += ms; await settle(); },
    clock: () => now,
  };
}

test("the copy's read: the shared profile's Chrome starts for the copy only, Storage.getCookies on a fetch window of the service's own, fetch_end, then its stop; a Chrome that ran stays", async () => {
  const c = sharedChrome();
  assert.equal((await readShared(c, new AbortController().signal, 30_000)).length, SHARED.length);
  assert.deepEqual(c.calls, ["start", "windows.create", "hide 91", "debugger.attach", "debugger.sendCommand Storage.getCookies", "fetch_end", "stop"]);
  const d = sharedChrome({ running: true });
  await readShared(d, new AbortController().signal, 30_000);
  assert.ok(!d.calls.includes("start") && !d.calls.includes("stop"), "a Chrome that ran for another reason stays");
  const e = sharedChrome({ startFails: "Xvfb not found on PATH" });
  await assert.rejects(readShared(e, new AbortController().signal, 30_000), /did not start: Xvfb not found on PATH/);
  const f = sharedChrome({ up: false });
  await assert.rejects(readShared(f, new AbortController().signal, 1_000), /did not connect in time/);
  assert.equal(f.calls.at(-1), "stop", "its Chrome stops after a read that failed");
  const g = sharedChrome({ running: true });
  assert.deepEqual(await ownTabCommand(g, "Storage.clearCookies", {}, () => 5000), { cookies: SHARED });
  assert.deepEqual(g.calls, ["windows.create", "hide 91", "debugger.attach", "debugger.sendCommand Storage.clearCookies", "fetch_end"]);
});

test("on a Mac the own tab's window asks to open minimized: with minimized on, windows.create's createData also holds state minimized and is otherwise the same, for the copy's read and for the clear; off or not given (the travel bundle's path), it has no state", async () => {
  const BLANK = { url: "about:blank", focused: false, incognito: true };
  const r = sharedChrome({ minimized: true });
  assert.equal((await readShared(r, new AbortController().signal, 30_000)).length, SHARED.length);
  assert.deepEqual(r.creates, [{ ...BLANK, state: "minimized" }], "the copy's read");
  assert.deepEqual(r.calls, ["start", "windows.create", "hide 91", "debugger.attach", "debugger.sendCommand Storage.getCookies", "fetch_end", "stop"]);
  const c = sharedChrome({ running: true, minimized: true });
  assert.deepEqual(await ownTabCommand(c, "Storage.clearCookies", {}, () => 5000), { cookies: SHARED });
  assert.deepEqual(c.creates, [{ ...BLANK, state: "minimized" }], "the clear");
  assert.deepEqual(c.calls, ["windows.create", "hide 91", "debugger.attach", "debugger.sendCommand Storage.clearCookies", "fetch_end"]);
  for (const minimized of [false, undefined]) {
    const d = sharedChrome({ running: true, minimized });
    await ownTabCommand(d, "Storage.clearCookies", {}, () => 5000);
    assert.deepEqual(d.creates, [BLANK], `minimized ${String(minimized)}: no state`);
    assert.equal(Object.hasOwn(d.creates[0] as object, "state"), false);
  }
});

test("a copy whose deadline is a fraction (the real clock's form) copies its cookies: each receiver call's wait is an integer from 1 to WAIT_MAX_MS", async () => {
  const c = sharedChrome({ now: 81_234.5678, callMs: 12.34 });
  const f = sides();
  const dir = tempDir("profiles-seed-fraction-");
  const s = new ProfileSeeds({ dir: (k) => join(dir, k), source: { exists: () => true, read: (sig, deadline) => readShared(c, sig, deadline) }, log: () => {}, clock: () => c.clock() });
  assert.deepEqual(await s.seed("owner.repo", ["example.com", "login.example.org"], f.target), { state: "done", hosts: ["example.com", "login.example.org"] });
  assert.deepEqual(f.calls, ["import example.com", "import example.org"]);
  assert.equal(c.waits.length, 3);
  for (const w of c.waits) assert.ok(Number.isInteger(w) && (w as number) >= 1 && (w as number) <= WAIT_MAX_MS, `wait ${String(w)}`);
});

test("the own tab's waits: the time left rounded up, at least 1 and at most WAIT_MAX_MS; with no time left no call goes, and the command fails with its own text", async () => {
  // The clear of a failed copy: its time left is a fraction.
  const g = sharedChrome({ running: true });
  assert.deepEqual(await ownTabCommand(g, "Storage.clearCookies", {}, () => 4999.37), { cookies: SHARED });
  assert.deepEqual(g.calls, ["windows.create", "hide 91", "debugger.attach", "debugger.sendCommand Storage.clearCookies", "fetch_end"]);
  assert.deepEqual(g.waits, [5000, 5000, 5000]);
  const tiny = sharedChrome({ running: true });
  await ownTabCommand(tiny, "Storage.clearCookies", {}, () => 0.2);
  assert.deepEqual(tiny.waits, [1, 1, 1]);
  const long = sharedChrome({ running: true });
  await ownTabCommand(long, "Storage.clearCookies", {}, () => WAIT_MAX_MS + 0.5);
  assert.deepEqual(long.waits, [WAIT_MAX_MS, WAIT_MAX_MS, WAIT_MAX_MS]);
  const none = sharedChrome({ running: true });
  await assert.rejects(ownTabCommand(none, "Storage.clearCookies", {}, () => 0), /^Error: no time is left for windows\.create$/);
  assert.deepEqual(none.calls, [], "no call, and no fetch_end for a window that never opened");
  // The time runs out after the window opened: no later call goes, and fetch_end still closes the window.
  const out = sharedChrome({ running: true });
  const lefts = [3000.5];
  await assert.rejects(ownTabCommand(out, "Storage.clearCookies", {}, () => lefts.shift() ?? 0), /^Error: no time is left for debugger\.attach$/);
  assert.deepEqual(out.calls, ["windows.create", "hide 91", "fetch_end"]);
  assert.deepEqual(out.waits, [3001]);
});

test("a windows.create whose wait ran out (the carrier's timeout) still gets fetch_end, once: the receiver can open the window later; a create that the receiver refused gets none", async () => {
  const late = sharedChrome({ running: true, createFails: "timeout" });
  await assert.rejects(ownTabCommand(late, "Storage.clearCookies", {}, () => 5000), /^Error: timeout$/);
  assert.deepEqual(late.calls, ["windows.create", "fetch_end"]);
  for (const refusal of ["another private window is open", "not allowed in incognito"]) {
    const refused = sharedChrome({ running: true, createFails: refusal });
    await assert.rejects(ownTabCommand(refused, "Storage.clearCookies", {}, () => 5000), (e: Error) => e.message === refusal);
    assert.deepEqual(refused.calls, ["windows.create"], `no fetch_end after "${refusal}"`);
  }
});

test("a fetch window that opens after the service's wait ran out closes: the receiver runs the late create, then fetch_end, in one chain", async () => {
  // The receiver's chain (Receiver.serial): the create waits on the gate, so the carrier's timeout comes first.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const open = new Set<number>(), steps: string[] = [];
  const c: OwnTabChrome = {
    call: async (op: string, _args: unknown[], co: { wait: number }): Promise<any> => {
      assert.equal(op, "windows.create");
      void serial(async () => { await gate; open.add(9); steps.push("the late create opens 9"); });
      throw new BridgeError("timeout", co.wait);
    },
    fetchEnd: () => serial(async () => { steps.push(`fetch_end closes ${open.size}`); open.clear(); return { closed: 1 }; }),
  };
  const run = ownTabCommand(c, "Storage.clearCookies", {}, () => 5000);
  run.catch(() => {});
  await settle();
  release();
  await assert.rejects(run, /^Error: timeout$/);
  assert.deepEqual(steps, ["the late create opens 9", "fetch_end closes 1"]);
  assert.equal(open.size, 0, "no fetch window stays open");
});

test("the log of a failed copy: 'its cookies are cleared' only after a clear that succeeded; a failed clear says that the copy and the clear failed, with the reasons", async () => {
  for (const clearFails of [null, "the profile has no model"]) {
    const seen: string[] = [];
    const dir = tempDir("profiles-seed-log-");
    const s = new ProfileSeeds({ dir: (k) => join(dir, k), source: { exists: () => true, read: async () => { throw new Error("bad wait"); } }, log: (l) => seen.push(l) });
    const target: SeedTarget = { import: async () => { seen.push("import"); return { cookies_set: 1 }; }, clear: async () => { seen.push("clear"); if (clearFails) throw new Error(clearFails); } };
    assert.deepEqual(await s.seed("no-repo", ["example.com"], target), { state: "failed", hosts: ["example.com"] });
    const tail = clearFails
      ? ["clear", "profile no-repo: the copy of its first cookies failed (the read failed), and the clear of its cookies failed (the profile has no model)"]
      : ["clear", "profile no-repo: the copy of its first cookies failed (the read failed); its cookies are cleared, so it starts empty"];
    assert.deepEqual(seen, ["profile no-repo: the copy of its first cookies could not read the shared profile (bad wait)", ...tail, "profile no-repo: the copy of its first cookies: failed (example.com)"]);
  }
});

/** A profile's receiver port for the registry: set_scopes answers ok; imports are kept. */
class Port {
  events!: ReceiverEvents;
  up = false;
  readonly ops: string[] = [];
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  features() { return new Set(["scopes", RECEIVER_REPO_SCOPES]); }
  request(op: "set_scopes" | "import", body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.up) return Promise.reject(new ReceiverError("down"));
    this.ops.push(op === "import" ? `import ${(body.state as any).domain}` : op);
    return Promise.resolve(op === "import" ? { cookies_set: (body.state as any).cookies.length, errors: [] } : { rules: 1, closed: 0, refused: 0 });
  }
  lines: AllowlistLine[] = [];
  allowlist(l: AllowlistLine) { this.lines.push(l); }
  endScope() {}
}

test("through a profile's start: the read before its Chrome starts, the write through its receiver after the hello and before its set_scopes, and its row's seed; the next start copies nothing", async () => {
  const f = sides();
  const dir = tempDir("profiles-seed-reg-");
  let now = 0;
  const order: string[] = [];
  const ports = new Map<string, Port>();
  let reg!: Profiles;
  const s = new ProfileSeeds({ dir: (k) => join(dir, k), source: { exists: () => true, read: async () => { order.push("read"); return f.source.read(); } }, log: () => {}, result: (k, r) => reg.has(k)?.setSeed(r) });
  const hosts = new Map([["owner.repo", ["example.com"]]]);
  reg = new Profiles({
    max: 2, log: () => {}, clock: () => now, sleep: async () => { now += 50; await settle(); }, helloWaitMs: 2000, readyWaitMs: 2000,
    seed: (k) => s.result(k),
    make: (key) => {
      const port = new Port();
      ports.set(key, port);
      let runs = false;
      const chrome = {
        running: () => runs, chromeId: () => (runs ? { pid: 7, start: 1 } : null), display: () => null,
        start: async () => { order.push("chrome start"); runs = true; setImmediate(() => { port.up = true; port.events.up(); }); },
        stop: async () => { const r = runs; runs = false; if (port.up) { port.up = false; port.events.down(); } return r; },
      };
      const target: SeedTarget = {
        import: async (payload) => { order.push(`import ${payload.domain}`); const c = await port.request("import", { state: payload }); return { cookies_set: c.cookies_set as number }; },
        clear: async () => { order.push("clear"); },
      };
      return {
        chrome, port, model: () => ({ notReady: () => (port.lines.length ? null : "no"), named: () => true }),
        firstStart: () => s.first(key),
        beforeStart: (sig) => s.read(key, hosts.get(key) ?? [], sig),
        beforeScopes: (sig) => s.write(key, target, sig),
      };
    },
  });
  mkdirSync(dir, { recursive: true });
  try {
    reg.of("owner.repo").push([{ scope: "w1", roots: [] }]);
    assert.equal(await reg.wake("owner.repo"), null);
    assert.deepEqual(order, ["read", "chrome start", "import example.com"]);
    assert.deepEqual(ports.get("owner.repo")!.ops, ["import example.com", "set_scopes"], "the import before the set_scopes");
    assert.deepEqual(reg.rows()[0].seed, { state: "done", hosts: ["example.com"] });
    await reg.stopAll("off");
    assert.equal(await reg.wake("owner.repo"), null);
    assert.equal(order.filter((x) => x === "read").length, 1, "no second copy");
    // A profile with no entry: none, and its row says so; a folder's row reads seed.json.
    reg.of("no-repo").push([{ scope: "n1", roots: [] }]);
    assert.equal(await reg.wake("no-repo"), null);
    assert.deepEqual(reg.rows().find((r) => r.key === "no-repo")!.seed, { state: "none", hosts: [] });
    const fresh = new Profiles({ log: () => {}, make: () => { throw new Error("no kit"); }, folders: () => ["owner.repo"], seed: (k) => s.result(k) });
    assert.deepEqual(fresh.rows()[0].seed, { state: "done", hosts: ["example.com"] }, "the result outlives a restart of the service");
    await fresh.shutdown();
  } finally { await reg.shutdown(); }
});

test("the operator's reset of a failed first copy: with the profile's Chrome stopped, the removal of its seed.json alone makes its next start a first start, and the copy imports the cookies of its hosts", async () => {
  const dir = tempDir("profiles-seed-reset-");
  let now = 0, readFails: string | null = "bad wait";
  const order: string[] = [];
  let reg!: Profiles;
  const source = { exists: () => true, read: async () => { order.push("read"); if (readFails) throw new Error(readFails); return SHARED.map((c) => ({ ...c })); } };
  const s = new ProfileSeeds({ dir: (k) => join(dir, k), source, log: () => {}, result: (k, r) => reg.has(k)?.setSeed(r) });
  reg = new Profiles({
    max: 2, log: () => {}, clock: () => now, sleep: async () => { now += 50; await settle(); }, helloWaitMs: 2000, readyWaitMs: 2000,
    seed: (k) => s.result(k),
    make: (key) => {
      const port = new Port();
      let runs = false;
      const chrome = {
        running: () => runs, chromeId: () => (runs ? { pid: 7, start: 1 } : null), display: () => null,
        start: async () => { order.push("chrome start"); runs = true; setImmediate(() => { port.up = true; port.events.up(); }); },
        stop: async () => { const r = runs; runs = false; if (port.up) { port.up = false; port.events.down(); } return r; },
      };
      const target: SeedTarget = {
        import: async (payload) => { order.push(`import ${payload.domain}`); const c = await port.request("import", { state: payload }); return { cookies_set: c.cookies_set as number }; },
        clear: async () => { order.push("clear"); },
      };
      return {
        chrome, port, model: () => ({ notReady: () => (port.lines.length ? null : "no"), named: () => true }),
        firstStart: () => s.first(key),
        beforeStart: (sig) => s.read(key, ["example.com"], sig),
        beforeScopes: (sig) => s.write(key, target, sig),
      };
    },
  });
  mkdirSync(dir, { recursive: true });
  const key = "no-repo", folder = join(dir, key);
  try {
    reg.of(key).push([{ scope: "n1", roots: [] }]);
    assert.equal(await reg.wake(key), null);
    assert.deepEqual(order, ["read", "chrome start", "clear"]);
    assert.deepEqual(reg.rows()[0].seed, { state: "failed", hosts: ["example.com"] });
    readFails = null;
    await reg.stopAll("off");
    assert.equal(await reg.wake(key), null);
    assert.equal(order.filter((x) => x === "read").length, 1, "C12: no second copy while seed.json is there");
    await reg.stopAll("off");
    // The rest of the profile's folder stays: its Chrome's profile and the other files.
    mkdirSync(join(folder, "profile", "Default"), { recursive: true });
    writeFileSync(join(folder, "profile", "Default", "Cookies"), "made-up");
    writeFileSync(join(folder, "other.json"), "{}");
    rmSync(join(folder, SEED_FILE));
    assert.equal(s.first(key), true);
    order.length = 0;
    assert.equal(await reg.wake(key), null);
    assert.deepEqual(order, ["read", "chrome start", "import example.com"]);
    assert.deepEqual(reg.rows()[0].seed, { state: "done", hosts: ["example.com"] });
    assert.deepEqual(readSeedFile(folder), { state: "done", hosts: ["example.com"] });
    assert.ok(existsSync(join(folder, "profile", "Default", "Cookies")) && existsSync(join(folder, "other.json")));
  } finally { await reg.shutdown(); }
});
