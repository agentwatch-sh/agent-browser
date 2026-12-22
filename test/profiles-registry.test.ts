// The repo profiles' parts and their registry (C12 and C11, the repo profiles; the per-repo profiles plan, task 3): a
// wake starts only its profile (the Chrome, the receiver's hello with `repo_scopes`, the repo-shaped set_scopes, the line
// with the roots); the stop by use of each profile on its own; the cap (the profile idle the longest stops; all in use:
// C11's refusal); a crash ends only its own profile; the fail-closed watch; the stops; the rows and the operator's
// sentences; the link of a profile admits only its own Chrome. Fakes only: no Chrome, no Xvfb, no socket.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ReceiverError, type ReceiverEvents } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { FIRST_USE_TEXT, ProfileBoxCause, PROFILE_AGENT_TEXT, PROFILE_QUIET_NOTE_MS, PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_LATE_MS, PROFILE_SESSION_SET_MS_MAC, PROFILE_TEXT, PROFILE_VERSION_EVERY_MS, DISK_KEEP_END_DAYS, DISK_KEEP_ENDS_LEAD_S, DISK_KEEP_EVERY_MS, DISK_KEEP_MARK_S, DISK_KEEP_SHUTDOWN_MS, DISK_KEEP_SHUTDOWN_MS_MAC, keepEnd, keepEnds, profileLink, RECEIVER_REPO_SCOPES, type ProfileKit, type ProfileMacCalls, type ProfilePort } from "../src/service/profiles/part.ts";
import { ProfileChrome } from "../src/service/profiles/chrome.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT, Profiles, type ProfileEvent } from "../src/service/profiles/registry.ts";
import type { HeldAnswer } from "../src/service/starts-held.ts";
import { profilePaths } from "../src/service/profiles/key.ts";
import { PROFILE_NOT_READY } from "../src/relay/endpoint.ts";
import { FAIL_HOLD_TEXT, useFailed } from "../src/service/unit/part.ts";
import { WHY } from "../src/service/link/peer.ts";
import { NativeLink, LinkReceiverPort } from "../src/service/link/link.ts";
import { c2Cookie, cookieFor, type CdpCookie, type OwnTabChrome } from "../src/service/profiles/seed.ts";
import { cdpSessionCookie, COOKIES_KEEP_FEATURE, sessionCookieCalls, SESSION_COOKIES_FEATURE, type SessionCookiePort } from "../src/service/profiles/session-cookies.ts";
import { PROGRAM_HOSTS_FILE, programHostsFile, type ProgramHostsFile } from "../src/service/profiles/program-hosts.ts";
import { FakeJar } from "../src/service/travel/fake.ts";
import type { StopWrites } from "../src/service/unit/close-all.ts";
import { tempDir } from "./temp-dirs.ts";

const settle = () => new Promise((r) => setImmediate(r));
const A = "acme.web", B = "other.tool", C = "third.repo";
const T0 = Date.parse("2026-12-05T10:00:00Z");
const iso = (ms: number) => new Date(T0 + ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const V = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8")).repoProfiles;

/** A profile's receiver port: set_scopes answers ok (with a `refused` count), the lines and end_scopes are kept. */
class FakePort implements ProfilePort {
  events!: ReceiverEvents;
  up = false;
  feats = new Set<string>();
  refusedCount = 0;
  /** The next set_scopes requests that get no answer in time. */
  late = 0;
  readonly requests: { op: string; body: any }[] = [];
  readonly lines: AllowlistLine[] = [];
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  features() { return this.feats; }
  request(op: "set_scopes" | "import", body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.up) return Promise.reject(new ReceiverError("down", "the agent extension is not connected"));
    this.requests.push({ op, body: JSON.parse(JSON.stringify(body)) });
    if (op === "set_scopes" && this.late > 0) { this.late--; return Promise.reject(new ReceiverError("timeout", "no answer in time")); }
    return Promise.resolve({ rules: 1, closed: 0, refused: this.refusedCount });
  }
  allowlist(line: AllowlistLine) { this.lines.push(JSON.parse(JSON.stringify(line))); }
  endScope() {}
  hello(features: string[]) { this.feats = new Set(features); this.up = true; this.events.up(); }
  drop() { this.up = false; this.events.down(); }
  pushes() { return this.requests.filter((r) => r.op === "set_scopes").map((r) => r.body); }
}

/** A profile's Chrome as the part sees it: a start makes its receiver say hello (unless `hello` is null). */
class FakeChrome {
  runs = false;
  readonly calls: string[] = [];
  hello: string[] | null = ["scopes", "bridge", RECEIVER_REPO_SCOPES];
  fail: string | null = null;
  gate: Promise<void> | null = null;
  stopGate: Promise<void> | null = null;
  private readonly port: FakePort;
  readonly pid: number;
  constructor(port: FakePort, pid: number) { this.port = port; this.pid = pid; }
  running() { return this.runs; }
  chromeId() { return this.runs ? { pid: this.pid, start: 77 } : null; }
  display() { return this.runs ? this.pid - 5000 : null; }
  async start() {
    this.calls.push("start");
    if (this.fail) throw new Error(this.fail);
    if (this.gate) await this.gate;
    if (this.runs) return;
    this.runs = true;
    if (this.hello) { const f = this.hello; setImmediate(() => { if (this.runs) this.port.hello(f); }); }
  }
  /** Each stop's bound of a wait (StopWrites' until, read at the stop), or null. */
  readonly untils: (number | null)[] = [];
  async stop(why: string, w: StopWrites = {}) { this.calls.push(`stop ${why}`); this.untils.push(w.until?.() ?? null); if (this.stopGate) await this.stopGate; const ran = this.runs; this.runs = false; if (this.port.up) this.port.drop(); return ran; }
  crash() { this.runs = false; this.port.drop(); }
}

const modelOf = (port: FakePort) => ({
  notReady: () => (port.up && port.lines.length ? null : "not ready"),
  named: (scope: string) => { const l = port.lines.at(-1) as any; return !!l && Object.hasOwn(l.scopes, scope); },
});

function rig(o: { max?: unknown; folders?: string[]; scopesRetryMs?: number; helloWaitMs?: number; held?: () => HeldAnswer | null; boxCheck?: () => Promise<unknown>; away?: (key: string) => { travel: string; text: string } | null } = {}) {
  let now = 0, pid = 5100;
  const kits = new Map<string, { port: FakePort; chrome: FakeChrome }>();
  const uses = new Map<string, boolean>(), quiet = new Map<string, number>();
  /** The clock time of a key's last use as the relay and the MCP count it (an agent's message, a tool call): no wake. */
  const traffic = new Map<string, number>();
  const hooks = new Map<string, () => Promise<void>>(), modelFail = new Set<string>(), modelNull = new Set<string>(), modelBad = new Set<string>();
  const extras = new Map<string, Partial<ProfileKit>>();
  const events: ProfileEvent[] = [], logs: string[] = [];
  const losses = new Map<string, { domain: string; at: string; imported: string }[]>();
  const box = { cause: (): string | null => null, takes: true };
  /** after(): each runs once when the fake clock reaches its time. */
  const timers: { at: number; f: () => void }[] = [];
  const fire = () => { for (const t of timers.filter((x) => x.at <= now)) { timers.splice(timers.indexOf(t), 1); t.f(); } };
  const reg = new Profiles({
    cookieLoss: (key) => losses.get(key) ?? [],
    boxCause: () => box.cause(), takes: () => box.takes, ...(o.held ? { held: o.held } : {}), ...(o.boxCheck ? { boxCheck: o.boxCheck } : {}), ...(o.away ? { away: o.away } : {}),
    max: (o.max ?? 2) as number, log: (l) => logs.push(l), clock: () => now, wall: () => T0 + now, ...(o.folders ? { folders: () => o.folders! } : {}),
    sleep: async () => { now += 50; fire(); await settle(); }, helloWaitMs: o.helloWaitMs ?? 2000, readyWaitMs: 2000, ...(o.scopesRetryMs !== undefined ? { scopesRetryMs: o.scopesRetryMs } : {}),
    idle: { ms: () => 600_000, everyMs: 3_600_000 },
    use: (key) => {
      const t = traffic.get(key);
      return t === undefined ? { inUse: uses.get(key) ?? false, quietFor: quiet.get(key) ?? Infinity } : { inUse: uses.get(key) ?? false, quietFor: now - t, at: T0 + t };
    },
    repo: (key) => (key === A ? "acme/web" : null),
    make: (key) => {
      const port = new FakePort(), chrome = new FakeChrome(port, ++pid);
      kits.set(key, { port, chrome });
      const hook = hooks.get(key);
      const model = () => {
        if (modelFail.has(key)) throw new Error("the model cannot be made");
        if (modelNull.has(key)) return null;
        if (modelBad.has(key)) return { notReady: () => null, named: (): boolean => { throw new Error("the model broke"); } };
        return modelOf(port);
      };
      return { chrome, port, model, exclude: () => ["mybox"], ...(hook ? { beforeScopes: hook } : {}), ...extras.get(key) };
    },
  });
  reg.onEvent((e) => events.push(e));
  const failedClosed: ("on" | "off")[] = [];
  reg.onFailedClosed((s) => failedClosed.push(s));
  const kit = (key: string) => { reg.of(key); return kits.get(key)!; };
  return { reg, kit, uses, quiet, message: (key: string) => { traffic.set(key, now); }, hooks, modelFail, modelNull, modelBad, extras, events, logs, losses, box, failedClosed, advance: (ms: number) => { now += ms; fire(); }, now: () => now,
    after: (ms: number, f: () => void) => { timers.push({ at: now + ms, f }); }, done: () => reg.shutdown() };
}

test("C11's texts: the cap's refusal and its Retry-After, the row's texts for an agent (the vectors' texts)", () => {
  assert.equal(CAP_TEXT, V.texts.cap);
  assert.equal(CAP_RETRY_AFTER_S, V.texts.retryAfterSeconds);
  assert.deepEqual(PROFILE_AGENT_TEXT, V.texts.rowAgent);
  assert.equal(PROFILE_TEXT.operatorCap("<key>", "<count>" as any, "<max>" as any), V.texts.operatorCap);
  assert.equal(PROFILE_TEXT.operatorFailed("<key>", "<reason>"), V.texts.operatorStartFailed);
});

test("a wake starts only that profile: its Chrome, the receiver's hello, the repo-shaped set_scopes with exclude, then the line with the roots; the other profile is not touched", async () => {
  const r = rig();
  try {
    const a = r.kit(A), b = r.kit(B);
    r.reg.of(A).push([{ scope: "a1", roots: [{ pid: 101, start: 5 }] }, { scope: "a2", roots: [] }]);
    r.reg.of(B).push([{ scope: "b1", roots: [{ pid: 201, start: 6 }] }]);
    assert.equal(a.port.requests.length + b.port.requests.length, 0, "no push while no Chrome runs");
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(a.chrome.calls, ["start"]);
    assert.deepEqual(b.chrome.calls, [], "the other profile is not touched");
    const body = { lists: {}, scopes: { a1: "*", a2: "*" }, default: null, operator: "*", exclude: ["mybox"] };
    assert.deepEqual(a.port.pushes().at(-1), body);
    assert.deepEqual(a.port.lines.at(-1), { t: "allowlist", ...body, roots: { a1: [{ pid: 101, start: 5 }] } });
    assert.equal(b.port.requests.length, 0);
    assert.deepEqual(r.events, [{ kind: "ready", profile: A, chrome_pid: a.chrome.pid }]);
    // A second wake while it is ready starts nothing.
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(a.chrome.calls, ["start"]);
    const rows = r.reg.rows();
    assert.deepEqual(rows.map((x) => x.key), [A, B], "the rows in the order of their keys");
    assert.deepEqual(rows[0], { key: A, repo: "acme/web", state: "ready", agent_text: V.texts.rowAgent.ready, pid: a.chrome.pid, display: a.chrome.pid - 5000, scopes: ["a1", "a2"],
      last_use: iso(r.now()), last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] });
    assert.deepEqual(Object.keys(rows[0]), Object.keys(V.rows[0]), "the row's keys and their order (C12)");
    assert.deepEqual([rows[1].state, rows[1].agent_text, rows[1].pid, rows[1].display, rows[1].last_use, rows[1].repo], ["stopped", V.texts.rowAgent.stopped, null, null, null, null]);
    // A push while ready: the new scope's set_scopes goes at once, and a wake waits for its confirm.
    r.reg.of(A).push([{ scope: "a1", roots: [{ pid: 101, start: 5 }] }, { scope: "a2", roots: [] }, { scope: "a3", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(a.port.pushes().at(-1).scopes, { a1: "*", a2: "*", a3: "*" });
    assert.ok(modelOf(a.port).named("a3"));
    // A change of the roots alone writes the line again, with no set_scopes.
    const pushes = a.port.pushes().length;
    r.reg.of(A).push([{ scope: "a1", roots: [{ pid: 102, start: 9 }] }, { scope: "a2", roots: [] }, { scope: "a3", roots: [] }]);
    await settle();
    assert.equal(a.port.pushes().length, pushes);
    assert.deepEqual((a.port.lines.at(-1) as any).roots, { a1: [{ pid: 102, start: 9 }] });
    assert.throws(() => r.reg.of("unread-repo"), /not a profile key/);
  } finally { await r.done(); }
});

test("the stop by use stops one profile after idle_stop_minutes with no use, with the reason idle, and keeps the others; a use or a recent message keeps a profile", async () => {
  const r = rig({ max: 3 });
  try {
    for (const k of [A, B, C]) { r.reg.of(k).push([{ scope: `${k.split(".")[0]}-1`, roots: [] }]); assert.equal(await r.reg.wake(k), null); }
    r.uses.set(B, true);
    r.quiet.set(C, 1_000);
    r.advance(600_001);
    await r.reg.idleCheck();
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs, r.kit(C).chrome.runs], [false, true, true]);
    assert.ok(r.kit(A).chrome.calls.at(-1)!.startsWith("stop"));
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "idle", by: null }]);
    const row = r.reg.rows().find((x) => x.key === A)!;
    assert.deepEqual([row.state, row.last_stop], ["stopped", { reason: "idle", at: iso(r.now()), by: null }]);
    // B's use counts as its last use; with no use now it stops only after the grace time from then.
    r.uses.set(B, false);
    r.advance(1_000);
    await r.reg.idleCheck();
    assert.equal(r.kit(B).chrome.runs, true);
    // used() is a use of the key now.
    r.advance(599_000);
    r.reg.used(B);
    await r.reg.idleCheck();
    assert.equal(r.kit(B).chrome.runs, true);
  } finally { await r.done(); }
});

test("the service's own stop with --exit-timeout: shutdown({ waitMs }) gives each running profile's stop the bound of its wait, waitMs after the call on the part's clock; without it the stop has none", async () => {
  const r = rig({ max: 3 });
  try {
    for (const k of [A, B]) { r.reg.of(k).push([{ scope: `${k.split(".")[0]}-1`, roots: [] }]); assert.equal(await r.reg.wake(k), null); }
    const at = r.now();
    await r.reg.shutdown({ waitMs: 12_000 });
    assert.deepEqual([r.kit(A).chrome.calls.at(-1), r.kit(B).chrome.calls.at(-1)], ["stop shutdown", "stop shutdown"]);
    assert.deepEqual([r.kit(A).chrome.untils.at(-1), r.kit(B).chrome.untils.at(-1)], [at + 12_000, at + 12_000]);
  } finally { await r.done(); }
  const n = rig();
  try {
    n.reg.of(A).push([{ scope: "acme-1", roots: [] }]);
    assert.equal(await n.reg.wake(A), null);
    await n.reg.shutdown();
    assert.deepEqual([n.kit(A).chrome.calls.at(-1), n.kit(A).chrome.untils.at(-1)], ["stop shutdown", null]);
  } finally { await n.done(); }
});

test("a use of a ready profile's Chrome that starts nothing (an agent's message through the agent door, an MCP tool call: no wake) moves the row's last_use to that use's time; a status read alone moves nothing; the stop by use counts from that use", async () => {
  const r = rig();
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    r.advance(18_000);
    assert.equal(await r.reg.wake(A, { agent: true }), null);
    const t1 = r.now();
    assert.equal(r.reg.rows()[0].last_use, iso(t1), "the start at a use");
    r.advance(74_000);
    r.message(A);
    const t2 = r.now();
    assert.equal(r.reg.rows()[0].last_use, iso(t2), "the second use, on the ready Chrome");
    r.advance(130_000);
    r.message(A);
    const t3 = r.now();
    r.advance(5_000);
    assert.equal(r.reg.rows()[0].last_use, iso(t3), "the third use");
    r.advance(60_000);
    await r.reg.idleCheck();
    assert.deepEqual([r.reg.rows()[0].last_use, r.reg.rows()[0].last_use], [iso(t3), iso(t3)], "status reads and an idle check with no use move nothing");
    r.advance(t3 + 600_000 - 1 - r.now());
    await r.reg.idleCheck();
    assert.equal(r.kit(A).chrome.runs, true, "the stop by use counts from the last use, not from the start");
    r.advance(1);
    await r.reg.idleCheck();
    assert.equal(r.kit(A).chrome.runs, false);
    const row = r.reg.rows()[0];
    assert.deepEqual([row.last_use, row.last_stop], [iso(t3), { reason: "idle", at: iso(t3 + 600_000), by: null }]);
  } finally { await r.done(); }
});

test("at the cap a wake first stops the running profile with no use now and the oldest last use (the reason cap), then starts", async () => {
  const r = rig({ max: 2 });
  try {
    assert.equal(await r.reg.wake(A), null);
    r.advance(1_000);
    assert.equal(await r.reg.wake(B), null);
    r.advance(1_000);
    assert.equal(await r.reg.wake(C), null);
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs, r.kit(C).chrome.runs], [false, true, true]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "cap", by: null }]);
    // B in use: the next start at the cap stops C, though B's last use is older.
    r.uses.set(B, true);
    r.advance(1_000);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs, r.kit(C).chrome.runs], [true, true, false]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped").map((e) => [e.profile, e.reason]), [[A, "cap"], [C, "cap"]]);
  } finally { await r.done(); }
});

test("with every running profile in use, a wake answers C11's refusal at once and starts nothing; the refusal is no use; the operator's sentence stays until that profile's next start; a start that runs counts", async () => {
  const r = rig({ max: 2 });
  try {
    assert.equal(await r.reg.wake(A), null);
    assert.equal(await r.reg.wake(B), null);
    r.uses.set(A, true); r.uses.set(B, true);
    assert.equal(await r.reg.wake(C), CAP_TEXT);
    assert.deepEqual(r.kit(C).chrome.calls, [], "no start");
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs], [true, true]);
    assert.equal(r.reg.rows().find((x) => x.key === C)!.last_use, null, "the refusal is no use");
    assert.deepEqual(r.reg.notes(), [PROFILE_TEXT.operatorCap(C, 2, 2)]);
    assert.equal(r.reg.notes()[0], "The agent browser did not start the profile third.repo: 2 profiles ran, each in use, and browser.max_profiles is 2.");
    r.uses.set(A, false);
    assert.equal(await r.reg.wake(C), null);
    assert.deepEqual(r.reg.notes(), [], "the sentence goes at the profile's next start");
    // A start that runs counts toward the cap (and is never the cap's stop).
    const s = rig({ max: 1 });
    try {
      let open!: () => void;
      s.kit(A).chrome.gate = new Promise((res) => { open = res; });
      const first = s.reg.wake(A);
      await settle();
      assert.equal(await s.reg.wake(B), CAP_TEXT);
      open();
      assert.equal(await first, null);
    } finally { await s.done(); }
  } finally { await r.done(); }
});

test("a set_scopes with no answer in time, or a refused one, goes again after the resend's wait while the link is up, until an ok confirms it (as stage 1c's watch); with the link down nothing goes", async () => {
  const r = rig({ scopesRetryMs: 20 });
  try {
    const part = r.reg.of(A), k = r.kit(A);
    part.push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    k.port.late = 2;
    part.push([{ scope: "a1", roots: [] }, { scope: "a2", roots: [] }]);
    await settle();
    assert.equal(part.ready(), false, "not confirmed");
    const end = Date.now() + 5_000;
    while (!part.ready() && Date.now() < end) await new Promise((res) => setTimeout(res, 5));
    assert.equal(part.ready(), true, "the third send of the object confirms it");
    assert.deepEqual(k.port.pushes().slice(-3).map((b) => Object.keys(b.scopes)), [["a1", "a2"], ["a1", "a2"], ["a1", "a2"]]);
    assert.deepEqual(Object.keys((k.port.lines.at(-1) as any).scopes), ["a1", "a2"]);
    // A refused object goes again too; a link that is down gets nothing.
    k.port.refusedCount = 1;
    part.push([{ scope: "a1", roots: [] }]);
    const n = k.port.pushes().length;
    await new Promise((res) => setTimeout(res, 60));
    assert.ok(k.port.pushes().length > n, "the refused object went again");
    k.port.drop();
    const m = k.port.requests.length;
    await new Promise((res) => setTimeout(res, 60));
    assert.equal(k.port.requests.length, m, "no send while the link is down");
  } finally { await r.done(); }
});

test("capFull and noteCap: a wake of a key that the cap would refuse (each running profile in use); capFull is a pure check, and noteCap sets the operator's sentence for it, also with no part of that key yet; a profile with no use, or one that runs, is no refusal", async () => {
  const r = rig({ max: 1 });
  try {
    r.kit(A);
    assert.equal(await r.reg.wake(A), null);
    r.uses.set(A, true);
    assert.equal(r.reg.capFull("jobs"), true);
    assert.deepEqual(r.reg.notes(), [], "capFull sets no sentence");
    assert.equal(r.reg.noteCap("jobs"), true);
    assert.equal(r.reg.has("jobs"), null, "no part is made");
    assert.deepEqual(r.reg.notes(), [PROFILE_TEXT.operatorCap("jobs", 1, 1)]);
    assert.equal(r.reg.capFull(A), false, "a profile that runs");
    assert.equal(r.reg.noteCap(A), false);
    r.uses.set(A, false);
    assert.equal(r.reg.capFull("jobs"), false, "the profile with no use would stop for it");
    assert.equal(r.reg.noteCap("jobs"), false);
  } finally { await r.done(); }
});

// C12, a cause of the whole box: the start at the cap checks it again after the stop of the profile idle the longest.
test("a cause of the whole box that comes during the cap's stop: the wake answers the failed start's 503 with the cause and starts no Chrome; its first detection stops each running profile, and a wake after the cause starts again", async () => {
  const r = rig({ max: 1 });
  try {
    assert.equal(await r.reg.wake(A), null);
    let n = 0;
    r.box.cause = () => (n++ === 0 ? null : "a made-up cause");
    assert.equal(await r.reg.wake(B), useFailed("a made-up cause"));
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs], [false, false], "A stopped for the cap, and B did not start");
    assert.ok(r.logs.some((l) => l.includes("a cause of the whole box holds (a made-up cause)")), r.logs.join("\n"));
    r.box.cause = () => null;
    r.advance(11_000);
    assert.equal(await r.reg.wake(B), null);
    assert.equal(r.kit(B).chrome.runs, true);
    // A cause while B runs: its first detection stops B (its stopped event), and each wake gets the 503.
    const before = r.events.length;
    r.box.cause = () => "another made-up cause";
    assert.equal(await r.reg.wake(B), useFailed("another made-up cause"));
    for (let i = 0; i < 20; i++) await settle();
    assert.equal(r.kit(B).chrome.runs, false, "the running profile stops");
    assert.deepEqual(r.events.slice(before).filter((e) => e.kind === "stopped").map((e) => [e.profile, e.reason, e.by]), [[B, "failed_closed", null]]);
  } finally { await r.done(); }
});

// C12, a cause of the whole box: the event failed_closed follows the box's failed closed state, and each profile Chrome
// that the state stops sends its own stopped.
test("the box's failed closed state: on once at its start, also with no profile Chrome; none while it holds; off once when the cause is gone; on again when it comes back; one stopped failed_closed for each running profile and none for a stopped one; last_stop carries it", async () => {
  const r = rig({ max: 3 });
  try {
    assert.equal(await r.reg.wake(A), null);
    assert.equal(await r.reg.wake(B), null);
    await r.reg.of(B).stopFor("idle");
    r.reg.of(C);
    const before = r.events.length;
    r.box.cause = () => "a made-up cause";
    await r.reg.idleCheck();
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual(r.failedClosed, ["on"]);
    assert.equal(r.kit(A).chrome.runs, false);
    assert.deepEqual(r.events.slice(before).map((e) => [e.kind, e.profile, e.reason, e.by]), [["stopped", A, "failed_closed", null]], "only the running profile");
    const row = r.reg.rows().find((x) => x.key === A)!;
    assert.deepEqual([row.state, row.last_stop?.reason, row.last_stop?.by], ["stopped", "failed_closed", null]);
    assert.equal(r.reg.rows().find((x) => x.key === B)!.last_stop?.reason, "idle", "the stopped profile keeps its last stop");
    assert.ok(r.logs.some((l) => l.includes("each profile's Chrome stops for a cause of the whole box (a made-up cause)")), r.logs.join("\n"));
    await r.reg.idleCheck();
    assert.equal(await r.reg.wake(A), useFailed("a made-up cause"));
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual(r.failedClosed, ["on"], "no repeat while it holds");
    r.box.cause = () => null;
    await r.reg.idleCheck();
    await r.reg.idleCheck();
    assert.deepEqual(r.failedClosed, ["on", "off"]);
    const mid = r.events.length, logs = r.logs.length;
    r.box.cause = () => "a made-up cause";
    await r.reg.idleCheck();
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual(r.failedClosed, ["on", "off", "on"], "a new start of the state");
    assert.deepEqual(r.events.slice(mid), [], "no profile Chrome ran");
    assert.ok(!r.logs.slice(logs).some((l) => l.includes("each profile's Chrome stops")), "no stop to log");
    assert.ok(r.logs.slice(logs).some((l) => l.includes("a cause of the whole box holds (a made-up cause)")));
  } finally { await r.done(); }
});

// C12, the status: the state is failed closed only while the repo profiles run and the last config takes uses.
test("a cause of the whole box while the service takes no uses (the shared way, enabled false): no event failed_closed and no log while no profile Chrome runs; on when it takes uses again with the cause, and off when it takes none again", async () => {
  const r = rig();
  try {
    r.box.takes = false;
    r.box.cause = () => "a made-up cause";
    await r.reg.idleCheck();
    await r.reg.idleCheck();
    assert.deepEqual([r.failedClosed, r.logs.filter((l) => l.includes("whole box"))], [[], []]);
    r.box.takes = true;
    await r.reg.idleCheck();
    assert.deepEqual(r.failedClosed, ["on"]);
    r.box.takes = false;
    await r.reg.idleCheck();
    assert.deepEqual(r.failedClosed, ["on", "off"]);
    r.box.cause = () => null;
    await r.reg.idleCheck();
    assert.deepEqual(r.failedClosed, ["on", "off"]);
  } finally { await r.done(); }
});

test("the cap's oldest last use counts a use of a ready Chrome that starts nothing (an agent's message, an MCP tool call: no wake): a wake at the cap and a lower cap stop the profile that started later but has no use since", async () => {
  const r = rig({ max: 2 });
  try {
    assert.equal(await r.reg.wake(A), null);
    r.advance(1_000);
    assert.equal(await r.reg.wake(B), null);
    r.advance(4_000);
    r.message(A);
    r.advance(1_000);
    assert.equal(await r.reg.wake(C), null);
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs, r.kit(C).chrome.runs], [true, false, true]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: B, reason: "cap", by: null }]);
    // A's use is the newest now: a lower cap stops C first.
    r.advance(1_000);
    r.message(A);
    r.advance(1_000);
    r.reg.setMax(1);
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(C).chrome.runs], [true, false]);
  } finally { await r.done(); }
});

test("a lower cap (setMax) stops the running profiles with no use, the oldest last use first, until their count is at the cap; a profile in use runs on", async () => {
  const r = rig({ max: 3 });
  try {
    for (const k of [A, B, C]) { assert.equal(await r.reg.wake(k), null); r.advance(1_000); }
    r.uses.set(A, true);
    r.reg.setMax(1);
    await r.reg.idleCheck();
    for (let i = 0; i < 20; i++) await settle();
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs, r.kit(C).chrome.runs], [true, false, false]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped").map((e) => [e.profile, e.reason]), [[B, "cap"], [C, "cap"]]);
  } finally { await r.done(); }
});

test("a profile's crash ends only its own profile: stopped with the reason exit for it alone, the other stays ready, and the next wake starts it again", async () => {
  const r = rig();
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    r.reg.of(B).push([{ scope: "b1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    assert.equal(await r.reg.wake(B), null);
    r.kit(A).chrome.crash();
    await settle();
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "exit", by: null }]);
    assert.equal(modelOf(r.kit(A).port).notReady(), "not ready");
    assert.equal(modelOf(r.kit(B).port).notReady(), null, "the other profile's model stays ready");
    assert.deepEqual(r.kit(B).chrome.calls, ["start"]);
    const rows = r.reg.rows();
    assert.deepEqual([rows[0].state, rows[0].last_stop?.reason, rows[1].state], ["stopped", "exit", "ready"]);
    // The idle check finds no second end.
    await r.reg.idleCheck();
    assert.equal(r.events.filter((e) => e.kind === "stopped").length, 1);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(r.kit(A).chrome.calls, ["start", "start"]);
    assert.deepEqual(r.kit(A).port.pushes().at(-1).scopes, { a1: "*" });
    assert.equal(r.events.filter((e) => e.kind === "ready" && e.profile === A).length, 2);
  } finally { await r.done(); }
});

test("a failed start: its reason in the 503 and in the operator's sentence, stopped with start_failed, the row failed; the next 10 s get that answer at once; then a use starts it again", async () => {
  const r = rig();
  try {
    r.kit(A).chrome.fail = "Chrome exited at start (exit 1)";
    const t = await r.reg.wake(A);
    assert.equal(t, useFailed("Chrome exited at start (exit 1)"));
    assert.deepEqual(r.events, [{ kind: "stopped", profile: A, reason: "start_failed", by: null }]);
    const row = r.reg.rows()[0];
    assert.deepEqual([row.state, row.agent_text, row.last_stop?.reason], ["failed", V.texts.rowAgent.failed, "start_failed"]);
    assert.deepEqual(r.reg.notes(), [PROFILE_TEXT.operatorFailed(A, "Chrome exited at start (exit 1)")]);
    r.kit(A).chrome.fail = null;
    r.advance(5_000);
    assert.equal(await r.reg.wake(A), t, "within 10 s: the same answer, no new start");
    assert.equal(r.kit(A).chrome.calls.filter((c) => c === "start").length, 1);
    r.advance(5_001);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(r.reg.notes(), []);
    // At the cap, the answer of a start that failed in the last 10 s comes first: no other profile stops for it.
    const s = rig({ max: 1 });
    try {
      s.kit(A).chrome.fail = "no";
      const failed = await s.reg.wake(A);
      assert.equal(await s.reg.wake(B), null);
      assert.equal(await s.reg.wake(A), failed);
      assert.equal(s.kit(B).chrome.runs, true);
      assert.equal(s.events.filter((e) => e.kind === "stopped" && e.reason === "cap").length, 0);
    } finally { await s.done(); }
  } finally { await r.done(); }
});

test("a receiver whose hello has no repo_scopes: C11's too-old 503, its Chrome stops, the row is failed; the profile jobs needs no repo_scopes and keeps its kinds' lists", async () => {
  const r = rig();
  try {
    r.kit(A).chrome.hello = ["scopes", "bridge"];
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), PROFILE_NOT_READY.old);
    assert.equal(PROFILE_NOT_READY.old, "The agent browser is not ready: this repo's extension is too old for per-repo profiles.");
    assert.equal(r.kit(A).chrome.runs, false);
    assert.equal(r.kit(A).port.pushes().length, 0, "no set_scopes with \"*\" to an old receiver");
    assert.deepEqual(r.reg.notes(), [PROFILE_TEXT.operatorFailed(A, PROFILE_TEXT.tooOld)]);
    const jobs = r.kit("jobs");
    jobs.chrome.hello = ["scopes", "bridge"];
    r.reg.of("jobs").push([{ scope: "jobs/linkedin.profile-pdf", roots: [], list: { name: "jobs_linkedin_profile-pdf", hosts: ["linkedin.com"] } }]);
    assert.equal(await r.reg.wake("jobs"), null);
    assert.deepEqual(jobs.port.pushes().at(-1), { lists: { "jobs_linkedin_profile-pdf": ["linkedin.com"] }, scopes: { "jobs/linkedin.profile-pdf": "jobs_linkedin_profile-pdf" }, default: null, operator: "*" });
  } finally { await r.done(); }
});

test("an answer with refused items (the receiver applies a \"*\" as null) and a receiver that does not say hello in 30 s fail the start, and the Chrome stops", async () => {
  const r = rig();
  try {
    r.kit(A).port.refusedCount = 1;
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), useFailed(PROFILE_TEXT.refused(1)));
    assert.equal(r.kit(A).chrome.runs, false);
    r.kit(B).chrome.hello = null;
    assert.equal(await r.reg.wake(B), useFailed(PROFILE_TEXT.noHello));
    assert.equal(r.kit(B).chrome.runs, false);
  } finally { await r.done(); }
});

test("the fail-closed watch: a profile whose link stays down 60 s while its Chrome runs stops (receiver_missing), its row is failed, and a use in the next 60 s gets the hold text with no start", async () => {
  const r = rig();
  try {
    assert.equal(await r.reg.wake(A), null);
    assert.equal(await r.reg.wake(B), null);
    r.uses.set(A, true);
    r.kit(A).port.drop();
    await r.reg.idleCheck();
    r.advance(60_000);
    await r.reg.idleCheck();
    assert.equal(r.kit(A).chrome.runs, false);
    assert.equal(r.kit(B).chrome.runs, true);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "receiver_missing", by: null }]);
    assert.equal(r.reg.rows()[0].state, "failed");
    assert.equal(await r.reg.wake(A), FAIL_HOLD_TEXT);
    assert.equal(r.kit(A).chrome.calls.filter((c) => c === "start").length, 1);
    r.advance(60_001);
    assert.equal(await r.reg.wake(A), null);
  } finally { await r.done(); }
});

test("a row's hold_off_until: null before a stop and while the watch's stop runs; after it the stop's start + 60 s, rounded up to a whole second, also when last_stop's at is later; null once 60 s passed, and while its Chrome runs again", async () => {
  const r = rig();
  let release = () => {};
  try {
    const row = () => r.reg.rows().find((x) => x.key === A)!;
    assert.equal(await r.reg.wake(A), null);
    assert.equal(row().hold_off_until, null, "no stop yet");
    r.uses.set(A, true);
    r.kit(A).port.drop();
    await r.reg.idleCheck();
    // The watch's stop begins 1.5 s past a whole second of the wall clock (T0 is a whole second), and its Chrome ends 2 s later.
    r.advance(60_000 + 1500 - (r.now() % 1000));
    const at = r.now();
    r.kit(A).chrome.stopGate = new Promise<void>((x) => { release = x; });
    const check = r.reg.idleCheck();
    for (let i = 0; i < 100 && !r.kit(A).chrome.calls.includes("stop receiver_missing"); i++) await settle();
    assert.ok(r.kit(A).chrome.runs, "the stop runs");
    assert.equal(row().hold_off_until, null, "while the stop runs its Chrome runs");
    r.advance(2000);
    release();
    await check;
    assert.equal(r.kit(A).chrome.runs, false);
    assert.deepEqual([row().state, row().last_stop], ["failed", { reason: "receiver_missing", at: iso(at + 2000), by: null }]);
    assert.equal(row().hold_off_until, iso(at + 60_500), "60 s from the stop's start, rounded up: never early");
    assert.equal(Date.parse(row().hold_off_until!) - Date.parse(row().last_stop!.at), 59_000, "less than 60 s after last_stop's at");
    r.advance(57_999);
    assert.equal(row().hold_off_until, iso(at + 60_500), "the same end until the hold-off ends");
    assert.equal(await r.reg.wake(A), FAIL_HOLD_TEXT);
    r.advance(1);
    assert.equal(row().hold_off_until, null, "the hold-off ended");
    assert.equal(await r.reg.wake(A), null);
    assert.equal(r.kit(A).chrome.runs, true);
    assert.equal(row().hold_off_until, null, "its Chrome runs again");
  } finally { release(); await r.done(); }
});

test("the stops: the daemon's stop sends stopped with its by for each profile whose Chrome it stopped; enabled false and the switch send none; a stop during a start ends that start", async () => {
  const r = rig();
  try {
    assert.equal(await r.reg.wake(A), null);
    r.kit(B);
    const by = { kind: "token" as const, user: "ann", via: "cli" as const };
    await r.reg.stopAll("stop", by);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "stop", by }]);
    assert.deepEqual(r.reg.rows()[0].last_stop, { reason: "stop", at: iso(r.now()), by });
    assert.equal(await r.reg.wake(A), null);
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A), null);
    await r.reg.stopAll("switch");
    assert.equal(r.events.filter((e) => e.kind === "stopped").length, 1, "no event for off or the switch");
    assert.equal(r.kit(A).chrome.runs, false);
    // A stop during a start: the start ends, and nothing runs after it.
    let open!: () => void;
    r.kit(B).chrome.gate = new Promise((res) => { open = res; });
    const w = r.reg.wake(B);
    await settle();
    const stop = r.reg.stopAll("stop", by);
    open();
    assert.equal(await w, null);
    await stop;
    for (let i = 0; i < 10; i++) await settle();
    assert.equal(r.kit(B).chrome.runs, false);
    assert.equal(r.reg.rows()[1].state, "stopped");
  } finally { await r.done(); }
});

test("the link of profile A admits only a shim whose parent is A's Chrome, by its pid, its start time and its --user-data-dir; B's shim gets the parent refusal", async () => {
  const pa = profilePaths("/s", A, "/run/ab/link.sock"), pb = profilePaths("/s", B, "/run/ab/link.sock");
  const procs: Record<number, { ppid: number; start: number; state: string; argv: string[] }> = {
    300: { ppid: 1, start: 30, state: "S", argv: ["/opt/chrome", `--user-data-dir=${pa.profile}`] },
    400: { ppid: 1, start: 40, state: "S", argv: ["/opt/chrome", `--user-data-dir=${pb.profile}`] },
    301: { ppid: 300, start: 31, state: "S", argv: ["/usr/bin/node", "bin", "host"] },
    401: { ppid: 400, start: 41, state: "S", argv: ["/usr/bin/node", "bin", "host"] },
  };
  let peerPid = 0;
  const reader = { form: "stat", peer: () => ({ pid: peerPid, uid: 1000, pidfd: null, start: procs[peerPid]?.start ?? null }), proc: (pid: number) => procs[pid] ? { ppid: procs[pid].ppid, start: procs[pid].start, state: procs[pid].state } : null,
    cgroup: () => null, poll: () => 0, fdinfoPid: () => 0, close: () => {} } as any;
  const socket = { _handle: { fd: 7 } } as any;
  let chromeA: { pid: number; start: number } = { pid: 300, start: 30 };
  const logs: string[] = [];
  const mk = (key: string, paths: typeof pa, chrome: () => { pid: number; start: number }) =>
    profileLink({ key, paths, chrome, reader, cmdline: (pid) => procs[pid]?.argv ?? [], log: (l) => logs.push(l), uid: 1000, platform: "linux" });
  const la = mk(A, pa, () => chromeA), lb = mk(B, pb, () => ({ pid: 400, start: 40 }));
  assert.ok(la.link instanceof NativeLink && la.port instanceof LinkReceiverPort);
  assert.equal(typeof la.transport.send, "function");
  peerPid = 301;
  assert.deepEqual(await la.peer(socket), { ok: true, pid: 301 });
  assert.deepEqual(await lb.peer(socket), { ok: false, reason: WHY.parent });
  peerPid = 401;
  assert.deepEqual(await lb.peer(socket), { ok: true, pid: 401 });
  assert.deepEqual(await la.peer(socket), { ok: false, reason: WHY.parent });
  // A's Chrome of another start time (a reused pid) is not A's Chrome.
  peerPid = 301;
  chromeA = { pid: 300, start: 29 };
  assert.deepEqual(await la.peer(socket), { ok: false, reason: WHY.parentStart });
  // A Chrome that A's link holds, but on B's folder, is not A's.
  peerPid = 401;
  chromeA = { pid: 400, start: 40 };
  assert.deepEqual(await la.peer(socket), { ok: false, reason: WHY.profile });
});

test("one stopped start_failed for a run of failed starts at a use, until a start works; then a failed start sends a new one", async () => {
  const r = rig();
  try {
    const fails = () => r.events.filter((e) => e.kind === "stopped" && e.reason === "start_failed").length;
    r.kit(A).chrome.fail = "Chrome exited at start (exit 1)";
    assert.equal(await r.reg.wake(A), useFailed("Chrome exited at start (exit 1)"));
    r.advance(10_001);
    assert.equal(await r.reg.wake(A), useFailed("Chrome exited at start (exit 1)"));
    assert.equal(r.kit(A).chrome.calls.filter((c) => c === "start").length, 2, "two starts");
    assert.equal(fails(), 1, "one event for the run");
    const first = r.reg.rows()[0].last_stop;
    assert.equal(first?.reason, "start_failed");
    r.kit(A).chrome.fail = null;
    r.advance(10_001);
    assert.equal(await r.reg.wake(A), null);
    await r.reg.stopAll("off");
    r.kit(A).chrome.fail = "no";
    assert.equal(await r.reg.wake(A), useFailed("no"));
    assert.equal(fails(), 2, "a start worked: the next failed start sends its event");
  } finally { await r.done(); }
});

test("a start with no use (the send is no use): no last use; the stop by use waits for release(), which stops it with idle unless a scope took a use since", async () => {
  const r = rig();
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A, { use: false }), null);
    assert.equal(r.kit(A).chrome.runs, true);
    assert.equal(r.reg.rows()[0].last_use, null, "no use");
    assert.deepEqual(r.events, [{ kind: "ready", profile: A, chrome_pid: r.kit(A).chrome.pid }]);
    r.advance(600_001);
    await r.reg.idleCheck();
    assert.equal(r.kit(A).chrome.runs, true, "the stop by use leaves it to release()");
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, false);
    assert.deepEqual(r.events.at(-1), { kind: "stopped", profile: A, reason: "idle", by: null });
    // A use during the work keeps the Chrome.
    assert.equal(await r.reg.wake(A, { use: false }), null);
    assert.equal(await r.reg.wake(A), null);
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, true);
    // So does an agent's open connection, or a message since the start.
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A, { use: false }), null);
    r.uses.set(A, true);
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, true);
    r.uses.set(A, false);
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A, { use: false }), null);
    r.advance(1_000);
    r.quiet.set(A, 500);
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, true);
    r.quiet.delete(A);
    // A Chrome that ran for a use before the start with no use stays at its release.
    assert.equal(await r.reg.wake(A, { use: false }), null);
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, true);
    // The cap refuses a start with no use as any start.
    const s = rig({ max: 1 });
    try {
      assert.equal(await s.reg.wake(B), null);
      s.uses.set(B, true);
      assert.equal(await s.reg.wake(A, { use: false }), CAP_TEXT);
    } finally { await s.done(); }
  } finally { await r.done(); }
});

test("the seed's place: at a start that starts the Chrome it runs after the receiver's hello and before any set_scopes (also a push during it waits); a throw is logged and the start goes on", async () => {
  const r = rig();
  try {
    const seen: string[] = [];
    r.hooks.set(A, async () => {
      const port = r.kit(A).port;
      seen.push(`up ${port.up}, set_scopes ${port.pushes().length}`);
      r.reg.of(A).push([{ scope: "a1", roots: [] }, { scope: "a2", roots: [] }]);
      await settle();
      seen.push(`after a push: set_scopes ${port.pushes().length}`);
    });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(seen, ["up true, set_scopes 0", "after a push: set_scopes 0"]);
    assert.deepEqual(r.kit(A).port.pushes().map((b) => Object.keys(b.scopes)), [["a1", "a2"]], "one set_scopes after the seed's place, with the scopes of now");
    // A wake while ready, and a start of a Chrome that runs, do not run it again: the link drops while the Chrome runs,
    // so the next wake runs a start, which finds the Chrome running and waits only for the hello again.
    assert.equal(await r.reg.wake(A), null);
    assert.equal(seen.length, 2);
    const a = r.kit(A);
    a.port.drop();
    setImmediate(() => a.port.hello(["scopes", "bridge", RECEIVER_REPO_SCOPES]));
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(a.chrome.calls, ["start", "start"], "the second wake ran a start on the running Chrome");
    assert.equal(seen.length, 2, "a start of a Chrome that runs does not run the seed's place");
    assert.equal(r.events.filter((e) => e.kind === "ready").length, 1, "and sends no second ready");
    // The next start runs it again (the seed's own record decides whether it copies).
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A), null);
    assert.equal(seen.length, 4);
    r.hooks.set(B, async () => { throw new Error("the copy failed"); });
    assert.equal(await r.reg.wake(B), null);
    assert.ok(r.logs.some((l) => l.includes("profile other.tool: the seed's step failed (the copy failed); the start goes on")), r.logs.join("\n"));
  } finally { await r.done(); }
});

test("a config that changes the way ends the failed start's sentence and its 10 s hold; a model that cannot be made fails the start, and no row stays starting", async () => {
  const r = rig();
  try {
    r.kit(A).chrome.fail = "no";
    assert.equal(await r.reg.wake(A), useFailed("no"));
    assert.equal(r.reg.notes().length, 1);
    await r.reg.stopAll("switch");
    assert.deepEqual(r.reg.notes(), []);
    assert.equal(r.reg.rows()[0].state, "stopped");
    r.kit(A).chrome.fail = null;
    assert.equal(await r.reg.wake(A), null, "no hold of 10 s after the switch");
    r.modelFail.add(B);
    assert.equal(await r.reg.wake(B), useFailed("the model cannot be made"));
    assert.equal(r.reg.rows()[1].state, "failed");
    assert.deepEqual(r.kit(B).chrome.calls, [], "no Chrome starts with no model");
  } finally { await r.done(); }
});

test("setMax takes only a whole number from 1 to 64: any other value changes nothing, with a log line", async () => {
  const r = rig({ max: 2 });
  try {
    assert.equal(await r.reg.wake(A), null);
    assert.equal(await r.reg.wake(B), null);
    for (const bad of [0, 65, 1.5, -1, Number.NaN, "1", null, undefined, true]) r.reg.setMax(bad);
    await settle();
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.runs], [true, true], "the cap stays 2");
    assert.equal(r.logs.filter((l) => l.includes("is no whole number from 1 to 64; the cap stays 2")).length, 9);
    r.reg.setMax(64);
    r.uses.set(A, true); r.uses.set(B, true);
    assert.equal(await r.reg.wake(C), null, "the cap is 64 now");
  } finally { await r.done(); }
});

test("two wakes of one key at the same time start one Chrome", async () => {
  const r = rig();
  try {
    const [x, y] = await Promise.all([r.reg.wake(A), r.reg.wake(A)]);
    assert.deepEqual([x, y], [null, null]);
    assert.deepEqual(r.kit(A).chrome.calls, ["start"]);
    assert.equal(r.events.filter((e) => e.kind === "ready").length, 1);
  } finally { await r.done(); }
});

test("a model that the relay does not give (null) fails the start at once with a plain reason; a model that throws in the readiness check leaves no row starting", async () => {
  const r = rig();
  try {
    r.modelNull.add(A);
    const t0 = r.now();
    assert.equal(await r.reg.wake(A), useFailed(PROFILE_TEXT.noModel));
    assert.equal(r.now(), t0, "at once: no wait of 30 s");
    assert.deepEqual(r.kit(A).chrome.calls, [], "no Chrome starts with no model");
    assert.equal(r.reg.rows()[0].state, "failed");
    r.modelBad.add(B);
    r.reg.of(B).push([{ scope: "b1", roots: [] }]);
    assert.equal(await r.reg.wake(B), useFailed(PROFILE_TEXT.noConfirm));
    assert.equal(r.reg.rows()[1].state, "failed", "the throw of the check is no start that runs on");
    assert.ok(r.logs.some((l) => l.includes("profile other.tool: the model cannot be read (the model broke)")), r.logs.join("\n"));
  } finally { await r.done(); }
});

test("the constructor checks max as setMax does: a bad value keeps the default 6, with a log line", async () => {
  const r = rig({ max: 0 });
  try {
    assert.ok(r.logs.some((l) => l.includes("max_profiles 0 is no whole number from 1 to 64; the cap stays 6")), r.logs.join("\n"));
    for (const k of ["a.one", "b.two", "c.three", "d.four", "e.five", "f.six"]) { assert.equal(await r.reg.wake(k), null); r.uses.set(k, true); }
    assert.equal(await r.reg.wake("g.seven"), CAP_TEXT, "the cap is 6");
  } finally { await r.done(); }
});

test("the rows: a profile with a folder and no part has a stopped row; the setter of seed and each row's cookie_loss from its guard, with C12's sentence of each item; the events chrome (once for each version) and receiver_off (once for each Chrome)", async () => {
  const r = rig({ folders: ["zz.old", "not a key", A] });
  try {
    r.extras.set(A, { chromeFacts: () => ({ version: "157.0.7000.1-1", update: "current" }) });
    r.extras.set(B, { offRead: () => ({ reason: "developer_mode", reasons: [16777216] }) });
    r.reg.of(A);
    assert.deepEqual(r.reg.rows().map((x) => [x.key, x.state]), [[A, "stopped"], ["zz.old", "stopped"]], "a folder's key that is no profile key has no row");
    assert.deepEqual(r.reg.rows()[1], { key: "zz.old", repo: null, state: "stopped", agent_text: PROFILE_AGENT_TEXT.stopped, pid: null, display: null, scopes: [], last_use: null, last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] });
    r.reg.of(A).setSeed({ state: "done", hosts: ["a.example"] });
    r.losses.set(A, [{ domain: "a.example", at: iso(5), imported: iso(1) }]);
    r.losses.set("zz.old", [{ domain: "b.example", at: iso(7), imported: iso(2) }]);
    assert.deepEqual(r.reg.rows().find((x) => x.key === "zz.old")!.cookie_loss, [{ domain: "b.example", at: iso(7), imported: iso(2) }], "a folder's row too");
    assert.deepEqual(r.reg.notes(), [
      V.texts.operatorLoss.replace("<key>", A).replace("<domain>", "a.example").replace("<imported>", iso(1)).replace("<at>", iso(5)),
      V.texts.operatorLoss.replace("<key>", "zz.old").replace("<domain>", "b.example").replace("<imported>", iso(2)).replace("<at>", iso(7)),
    ], "C12's sentence of each item");
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(r.events.filter((e) => e.kind === "chrome"), [{ kind: "chrome", profile: A, version: "157.0.7000.1-1", update: "current" }]);
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A), null);
    assert.equal(r.events.filter((e) => e.kind === "chrome").length, 1, "the same version and update: no second chrome");
    const row = r.reg.rows()[0];
    assert.deepEqual([row.seed, row.cookie_loss], [{ state: "done", hosts: ["a.example"] }, [{ domain: "a.example", at: iso(5), imported: iso(1) }]]);
    // B's receiver does not link: the off read sets the row and sends receiver_off once for that Chrome.
    r.kit(B).chrome.hello = null;
    assert.equal(await r.reg.wake(B), useFailed(PROFILE_TEXT.noHello));
    const off = r.events.filter((e) => e.kind === "receiver_off");
    assert.deepEqual(off, [{ kind: "receiver_off", profile: B, reason: "developer_mode", reasons: [16777216], chrome_pid: r.kit(B).chrome.pid }]);
    const offRow = r.reg.rows().find((x) => x.key === B)!.receiver_off!;
    assert.deepEqual({ ...offRow, at: "" }, { reason: "developer_mode", reasons: [16777216], chrome_pid: r.kit(B).chrome.pid, at: "" });
    assert.match(offRow.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    // A receiver that links clears it.
    r.advance(11_000);
    r.kit(B).chrome.hello = ["scopes", "bridge", RECEIVER_REPO_SCOPES];
    assert.equal(await r.reg.wake(B), null);
    assert.equal(r.reg.rows().find((x) => x.key === B)!.receiver_off, null);
  } finally { await r.done(); }
});

test("a start with no use that fails leaves no mark, so the stop by use stops the Chrome of a later use; a wake with no use during a stop marks the new Chrome, and release() stops it", async () => {
  const r = rig();
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    r.kit(A).chrome.fail = "no";
    assert.equal(await r.reg.wake(A, { use: false }), useFailed("no"));
    r.kit(A).chrome.fail = null;
    r.advance(10_001);
    assert.equal(await r.reg.wake(A), null);
    r.advance(600_001);
    await r.reg.idleCheck();
    assert.equal(r.kit(A).chrome.runs, false, "the stop by use stops the Chrome of the use");
    assert.deepEqual(r.events.at(-1), { kind: "stopped", profile: A, reason: "idle", by: null });
    // A Chrome that runs for a use; a stop comes, and a send's wake (no use) comes during that stop.
    assert.equal(await r.reg.wake(A), null);
    const stop = r.reg.of(A).stopFor("idle");
    const woke = r.reg.wake(A, { use: false });
    await stop;
    assert.equal(await woke, null);
    assert.equal(r.kit(A).chrome.runs, true, "the send's start started a new Chrome after the stop");
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, false, "the new Chrome of a start with no use stops at release()");
  } finally { await r.done(); }
});

test("the seed's read runs right before the Chrome's start, not at a start of a Chrome that runs; a stop aborts it and starts no Chrome", async () => {
  const r = rig();
  try {
    const seen: string[] = [];
    let hold: (() => void) | null = null;
    r.extras.set(A, {
      beforeStart: async (signal: AbortSignal) => {
        seen.push(`read: Chrome runs ${r.kit(A).chrome.runs}`);
        if (hold === null) return;
        await new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve()); });
        seen.push(`aborted ${signal.aborted}`);
      },
    });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(seen, ["read: Chrome runs false"]);
    assert.deepEqual(r.kit(A).chrome.calls, ["start"]);
    // A start on a Chrome that runs (its link dropped) reads nothing.
    const a = r.kit(A);
    a.port.drop();
    setImmediate(() => a.port.hello(["scopes", "bridge", RECEIVER_REPO_SCOPES]));
    assert.equal(await r.reg.wake(A), null);
    assert.equal(seen.length, 1);
    // A stop during the read aborts it: the start ends with no Chrome.
    await r.reg.stopAll("off");
    hold = () => {};
    const woke = r.reg.wake(A);
    for (let i = 0; i < 5 && seen.length < 2; i++) await settle();
    assert.equal(seen.length, 2);
    await r.reg.stopAll("stop");
    assert.equal(await woke, null);
    assert.deepEqual(seen.slice(2), ["aborted true"]);
    assert.equal(a.chrome.runs, false, "no Chrome starts after a stop during the read");
  } finally { await r.done(); }
});

test("the seed's step has 30 s: past it its signal aborts and the start goes on (a failed copy, no failed start); a step that ends in time keeps its own result", async () => {
  const r = rig();
  try {
    let aborted = false;
    const order: string[] = [];
    r.extras.set(A, {
      beforeScopes: (signal: AbortSignal) => new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          aborted = signal.reason === "late";
          // The seed's clear after its bound: it ends before the set_scopes.
          void (async () => { for (let i = 0; i < 3; i++) await settle(); order.push(`clear, set_scopes ${r.kit(A).port.pushes().length}`); resolve(); })();
        });
      }),
    });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    const t0 = r.now();
    assert.equal(await r.reg.wake(A), null, "no failed start");
    assert.equal(aborted, true, "the step's signal aborts with the reason late");
    assert.deepEqual(order, ["clear, set_scopes 0"], "the step's clear before the set_scopes");
    assert.ok(r.now() - t0 >= 30_000, "the step had its 30 s");
    assert.ok(r.logs.some((l) => l.includes("profile acme.web: the seed's step ran past 30 s; the start goes on")), r.logs.join("\n"));
    assert.equal(r.reg.rows()[0].state, "ready");
    assert.deepEqual(r.kit(A).port.pushes().map((b) => Object.keys(b.scopes)), [["a1"]], "the set_scopes after the step");
  } finally { await r.done(); }
});

test("a request that waits for a first start gets C11's 503 of the first use after 60 s, and the copy and the start go on for the next request", async () => {
  const r = rig();
  try {
    let go: () => void = () => {};
    let first = true;
    r.extras.set(A, {
      firstStart: () => first,
      beforeStart: () => (first ? new Promise<void>((resolve) => { go = () => { first = false; resolve(); }; }) : Promise.resolve()),
    });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    const t0 = r.now();
    const w1 = r.reg.wake(A);
    assert.equal(await w1, FIRST_USE_TEXT);
    assert.ok(r.now() - t0 >= 60_000);
    assert.equal(FIRST_USE_TEXT, V.texts.firstUse);
    assert.equal(r.reg.rows()[0].state, "starting", "the start goes on");
    const w2 = r.reg.wake(A);
    go();
    assert.equal(await w2, null);
    assert.equal(r.reg.rows()[0].state, "ready");
    // A start that is no first start has no such bound of its own (its hello and its confirm have theirs).
    await r.reg.stopAll("off");
    assert.equal(await r.reg.wake(A), null);
  } finally { await r.done(); }
});

// C11, the start at a use: an agent's use of a repo profile waits at most 60 s in all from its request (the folder's check,
// the cap's stop and the start, first or not); then the caller's checks run again, or a first start's request gets C11's
// 503 of the first use; the start goes on.

test("an agent's use of a start that is no first start, whose hello never comes, gets its answer at 60 s from the request (the caller's checks run again); the start goes on", async () => {
  const r = rig({ helloWaitMs: 120_000 });
  try {
    r.kit(A).chrome.hello = null;
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    const t0 = r.now();
    assert.equal(await r.reg.wake(A, { agent: true }), null);
    const took = r.now() - t0;
    assert.ok(took >= 60_000 && took < 60_500, `answered at ${took} ms`);
    assert.equal(r.reg.rows()[0].state, "starting", "the start goes on");
    await until(() => r.reg.rows()[0].state === "failed");
    assert.ok(r.now() - t0 >= 120_000, "the start had its own hello wait");
  } finally { await r.done(); }
});

test("an agent's first use behind a folder check of 40 s and a slow start gets C11's 503 of the first use at 60 s from the request; the start goes on", async () => {
  const at = { t0: 0 };
  const r = rig({ boxCheck: async () => { while (r.now() - at.t0 < 40_000) { r.advance(50); await settle(); } } });
  let go: () => void = () => {};
  try {
    let first = true;
    r.extras.set(A, {
      firstStart: () => first,
      beforeStart: () => (first ? new Promise<void>((resolve) => { go = () => { first = false; resolve(); }; }) : Promise.resolve()),
    });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    at.t0 = r.now();
    assert.equal(await r.reg.wake(A, { agent: true }), FIRST_USE_TEXT);
    const took = r.now() - at.t0;
    assert.ok(took >= 60_000 && took < 60_500, `answered at ${took} ms`);
    assert.equal(r.reg.rows()[0].state, "starting", "the start goes on");
    go();
    await until(() => r.reg.rows()[0].state === "ready");
  } finally { go(); await r.done(); }
});

test("an agent's use that waits for the cap's stop of an idle profile, whose stop is slow, gets its answer at 60 s from the request; the start goes on after the stop", async () => {
  const r = rig({ max: 1 });
  let stopped: () => void = () => {};
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    r.reg.of(B).push([{ scope: "b1", roots: [] }]);
    assert.equal(await r.reg.wake(A, { agent: true }), null);
    r.kit(A).chrome.stopGate = new Promise<void>((resolve) => { stopped = resolve; });
    const t0 = r.now();
    const got = await Promise.race([r.reg.wake(B, { agent: true }), new Promise((resolve) => { setTimeout(() => resolve("no answer"), 5_000).unref(); })]);
    assert.equal(got, null);
    const took = r.now() - t0;
    assert.ok(took >= 60_000 && took < 60_500, `answered at ${took} ms`);
    assert.deepEqual(r.kit(B).chrome.calls, [], "B waits for A's stop");
    stopped();
    await until(() => r.kit(B).chrome.running());
  } finally { stopped(); await r.done(); }
});

test("an agent's use of a cold start of 2 s gets the connection at its end, as before", async () => {
  const r = rig();
  let go: () => void = () => {};
  try {
    r.kit(A).chrome.gate = new Promise<void>((resolve) => { go = resolve; });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    const t0 = r.now();
    const use = r.reg.wake(A, { agent: true });
    await settle();
    r.advance(2_000);
    go();
    assert.equal(await use, null);
    assert.ok(r.now() - t0 < 3_000, `answered at ${r.now() - t0} ms`);
    assert.equal(r.reg.rows()[0].state, "ready");
    assert.ok(r.kit(A).port.isUp());
  } finally { go(); await r.done(); }
});

// ------------------------------------------------------------------ the Mac's calls (the Mac profiles design, 5.1 and 5.2)

/** The Mac's calls on a fake Chrome: each call's name and the clock at it. */
function macCalls(r: ReturnType<typeof rig>, key: string, o: Partial<ProfileMacCalls> & { quiet?: boolean } = {}) {
  const chrome = r.kit(key).chrome as FakeChrome & Partial<ProfileMacCalls>, calls: string[] = [];
  /** Each restart's `gated`, and whether the Chrome ran at afterReseat(). */
  const gates: string[] = [], afterRuns: boolean[] = [];
  let quiet = o.quiet ?? false;
  chrome.startedQuiet = () => chrome.runs && quiet;
  const restart = o.windowRestart ?? (async () => { calls.push(`windowRestart ${r.now()}`); quiet = false; });
  chrome.windowRestart = async (g) => { gates.push(`windowRestart ${g?.gated}`); return restart(g); };
  chrome.linked = o.linked ?? (() => { calls.push("linked"); });
  chrome.reseat = async (g) => { gates.push(`reseat ${g?.gated}`); if (!o.reseat) return false; calls.push(`reseat ${r.now()}`); return o.reseat(g); };
  if (o.afterReseat) chrome.afterReseat = () => { calls.push("afterReseat"); afterRuns.push(chrome.runs); return o.afterReseat!(); };
  return { chrome, calls, gates, afterRuns };
}

test("the Mac: a quiet start with no hello at 15 s calls windowRestart() once, then waits 30 s more; a start with a window has no note", async () => {
  const r = rig({ helloWaitMs: 30_000 });
  try {
    const { chrome, calls } = macCalls(r, A, { quiet: true });
    chrome.hello = null;
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    const t0 = r.now();
    assert.equal(await r.reg.wake(A), useFailed(PROFILE_TEXT.noHello));
    assert.deepEqual(calls, [`windowRestart ${t0 + PROFILE_QUIET_NOTE_MS}`]);
    assert.equal(r.now() - t0, PROFILE_QUIET_NOTE_MS + 30_000, "30 s more after the restart");
    assert.ok(r.logs.includes(`profile ${A}: no receiver linked on the Chrome with no window in 15 s; it starts again with its window, and later starts open one until a receiver links`));
    // With a window: no note, the hello wait is 30 s.
    const s = rig({ helloWaitMs: 30_000 });
    try {
      const b = macCalls(s, B, { quiet: false });
      b.chrome.hello = null;
      const t1 = s.now();
      assert.equal(await s.reg.wake(B), useFailed(PROFILE_TEXT.noHello));
      assert.deepEqual([b.calls, s.now() - t1], [[], 30_000]);
    } finally { await s.done(); }
    // A hello after the restart: the start is ready.
    const q = rig({ helloWaitMs: 30_000 });
    try {
      const c = macCalls(q, C, { quiet: true, windowRestart: async () => { c.chrome.hello = ["scopes", "bridge", RECEIVER_REPO_SCOPES]; q.kit(C).port.hello(c.chrome.hello); } });
      c.chrome.hello = null;
      q.reg.of(C).push([{ scope: "c1", roots: [] }]);
      assert.equal(await q.reg.wake(C), null);
      assert.ok(c.calls.includes("linked"));
    } finally { await q.done(); }
  } finally { await r.done(); }
});

test("the Mac: no hello in 30 s calls reseat() once; a second no-hello gives afterReseat()'s text in the 503, else the no-hello text; a reseat() that gives false ends the start with the no-hello text", async () => {
  const off = "this Mac's agent template is not set up; the Browser pane gives the steps";
  const cases: { name: string; reseat: () => Promise<boolean>; after: string | null; want: string; calls: (t0: number) => string[] }[] = [
    { name: "off again", reseat: async () => true, after: off, want: useFailed(off), calls: (t0) => [`reseat ${t0 + 30_000}`, "afterReseat"] },
    { name: "not off", reseat: async () => true, after: null, want: useFailed(PROFILE_TEXT.noHello), calls: (t0) => [`reseat ${t0 + 30_000}`, "afterReseat"] },
    { name: "no re-seat", reseat: async () => false, after: off, want: useFailed(PROFILE_TEXT.noHello), calls: (t0) => [`reseat ${t0 + 30_000}`] },
  ];
  for (const c of cases) {
    const r = rig({ helloWaitMs: 30_000 });
    try {
      const m = macCalls(r, A, { reseat: c.reseat, afterReseat: () => c.after });
      m.chrome.hello = null;
      const t0 = r.now();
      assert.equal(await r.reg.wake(A), c.want, c.name);
      assert.deepEqual(m.calls, c.calls(t0), c.name);
      assert.equal(r.now() - t0, c.name === "no re-seat" ? 30_000 : 60_000, c.name);
      assert.equal(m.chrome.runs, false, `${c.name}: the Chrome stops`);
      assert.deepEqual(m.afterRuns, c.name === "no re-seat" ? [] : [false], `${c.name}: afterReseat() reads the copy after the stop`);
      assert.deepEqual(r.events.filter((e) => e.kind === "stopped").map((e) => e.reason), ["start_failed"], c.name);
    } finally { await r.done(); }
  }
  // A re-seat that throws: its reason fails the start.
  const r = rig({ helloWaitMs: 30_000 });
  try {
    const m = macCalls(r, A, { reseat: async () => { throw new Error("the copy of the agent template failed"); } });
    m.chrome.hello = null;
    assert.equal(await r.reg.wake(A), useFailed("the copy of the agent template failed"));
    assert.equal(m.chrome.runs, false);
  } finally { await r.done(); }
  // A hello after the re-seat: ready, and afterReseat() is not called.
  const q = rig({ helloWaitMs: 30_000 });
  try {
    const m = macCalls(q, A, { reseat: async () => { q.kit(A).port.hello(["scopes", "bridge", RECEIVER_REPO_SCOPES]); return true; }, afterReseat: () => off });
    m.chrome.hello = null;
    q.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await q.reg.wake(A), null);
    assert.ok(!m.calls.includes("afterReseat"));
  } finally { await q.done(); }
  // A wake of a Chrome that runs with its link down started no Chrome: no note and no re-seat.
  const p = rig({ helloWaitMs: 30_000 });
  try {
    const m = macCalls(p, A, { quiet: true, reseat: async () => true, afterReseat: () => off });
    p.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await p.reg.wake(A), null);
    m.chrome.hello = null;
    p.kit(A).port.drop();
    assert.equal(await p.reg.wake(A), useFailed(PROFILE_TEXT.noHello));
    assert.deepEqual(m.calls, ["linked"]);
  } finally { await p.done(); }
});

test("the Mac: a hello calls linked()", async () => {
  const r = rig();
  try {
    const m = macCalls(r, A);
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(m.calls, ["linked"]);
  } finally { await r.done(); }
});

test("the Mac: newerVersion() stops the profile (stopped idle, the folder stays) only with no use, at most every 60 s", async () => {
  const r = rig();
  try {
    let why: string | null = "the operator's Chrome runs 159.0.1.1 and 159.0.1.1 is on disk, newer than the repo's Chrome's 158.0.8127.37";
    let reads = 0;
    r.extras.set(A, { newerVersion: () => { reads++; return why; } });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    r.uses.set(A, true);
    await r.reg.idleCheck();
    assert.deepEqual([reads, r.kit(A).chrome.runs], [0, true], "in use: no read, no stop");
    r.uses.set(A, false);
    await r.reg.idleCheck();
    assert.deepEqual([reads, r.kit(A).chrome.runs], [1, false]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [{ kind: "stopped", profile: A, reason: "idle", by: null }]);
    assert.deepEqual(r.kit(A).chrome.calls, ["start", "stop idle"]);
    assert.ok(r.logs.includes(`profile ${A}: ${why}; the Chrome stops (its folder stays), and the next use starts the new version`));
    assert.equal(await r.reg.wake(A), null);
    await r.reg.idleCheck();
    assert.deepEqual([reads, r.kit(A).chrome.runs], [1, true], "not again within 60 s");
    why = null;
    r.advance(PROFILE_VERSION_EVERY_MS);
    await r.reg.idleCheck();
    assert.deepEqual([reads, r.kit(A).chrome.runs], [2, true], "no newer version: no stop");
  } finally { await r.done(); }
});

const HELD: HeldAnswer = { text: "The agent browser starts no browser in a quiet window; try again later.", retryAfter: 60 };
const until = async (f: () => boolean) => { for (let i = 0; i < 100_000 && !f(); i++) await settle(); };

test("C12's starts_held: an agent's use that would start a profile's Chrome gets the gate's text at once, with no stopped event, no failed row and no 10 s hold-off; a send and a triggered job start; an agent's use of a running Chrome passes", async () => {
  let gate: HeldAnswer | null = HELD;
  const r = rig({ held: () => gate });
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A, { agent: true }), HELD);
    assert.deepEqual([r.kit(A).chrome.calls, r.events, r.reg.rows()[0].state, r.reg.notes()], [[], [], "stopped", []]);
    assert.equal(await r.reg.wake(B, { use: false }), null, "the operator's send starts");
    assert.equal(r.kit(B).chrome.runs, true);
    assert.equal(await r.reg.wake("jobs"), null, "a triggered job starts");
    assert.equal(await r.reg.wake(B, { agent: true }), null, "its Chrome runs: no start, no hold");
    gate = null;
    assert.equal(await r.reg.wake(A, { agent: true }), null, "no 10 s of a failed start's answer");
  } finally { await r.done(); }
});

test("C12's starts_held: a held first start runs no seed read (it would start the shared profile's Chrome), and a Chrome that ends while the wake waits does not start again", async () => {
  const r = rig({ held: () => HELD });
  try {
    let reads = 0;
    r.extras.set(A, { firstStart: () => true, beforeStart: async () => { reads++; } });
    assert.equal(await r.reg.wake(A, { agent: true }), HELD);
    assert.deepEqual([reads, r.kit(A).chrome.calls], [0, []]);
    // B's Chrome runs with its link down; the wake waits for the link's start, and the Chrome ends meanwhile.
    let go!: () => void;
    r.extras.set(B, { link: { start: () => new Promise<void>((res) => { go = res; }), stop: async () => {}, dropConnection: () => {} } });
    const b = r.kit(B);
    b.chrome.runs = true;
    const w = r.reg.wake(B, { agent: true });
    await until(() => go !== undefined);
    b.chrome.runs = false;
    go();
    assert.equal(await w, HELD);
    assert.deepEqual(b.chrome.calls, [], "no start");
  } finally { await r.done(); }
});

test("C12's starts_held: an agent's use of a running Chrome whose idle stop waits in its queue gets the gate's answer, Retry-After and all, when the stop ends; no Chrome starts", async () => {
  let gate: HeldAnswer | null = null;
  const r = rig({ held: () => gate });
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    const a = r.kit(A);
    let open!: () => void;
    a.chrome.stopGate = new Promise<void>((res) => { open = res; });
    const stop = r.reg.of(A).stopFor("idle");
    gate = HELD;
    assert.equal(a.chrome.runs, true, "the Chrome still runs: the service's check before the wake passes");
    const w = r.reg.wake(A, { agent: true });
    await settle();
    open();
    await stop;
    assert.equal(await w, HELD, "the whole answer: the door gives its Retry-After");
    assert.deepEqual(a.chrome.calls, ["start", "stop idle"], "no start inside the hold");
    assert.notEqual(r.reg.rows()[0].state, "failed");
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped").map((e) => e.reason), ["idle"]);
  } finally { await r.done(); }
});

test("C12's starts_held: a send that joins an agent's start that the gate holds starts the Chrome on its own", async () => {
  let gate: HeldAnswer | null = HELD;
  const r = rig({ held: () => gate });
  try {
    // A's Chrome runs with its link down; the agent's wake waits for the link's start, and the Chrome ends meanwhile.
    let go!: () => void;
    r.extras.set(A, { link: { start: () => new Promise<void>((res) => { go = res; }), stop: async () => {}, dropConnection: () => {} } });
    const a = r.kit(A);
    a.chrome.runs = true;
    const agent = r.reg.wake(A, { agent: true });
    await until(() => go !== undefined);
    const send = r.reg.wake(A, { use: false });
    a.chrome.runs = false;
    go();
    assert.equal(await agent, HELD);
    assert.equal(await send, null, "the send's own start");
    assert.deepEqual([a.chrome.calls, a.chrome.runs], [["start"], true]);
    gate = null;
  } finally { await r.done(); }
});

test("a start that finds a cause of the whole box (the Mac's folder guard) takes the box's path: its 503, failed_closed on, no stopped start_failed, no failed row and no sentence of a failed start", async () => {
  const r = rig();
  try {
    const cause = "a made-up cause of the folder";
    const a = r.kit(A);
    a.chrome.start = async () => { a.chrome.calls.push("start"); r.box.cause = () => cause; throw new ProfileBoxCause(cause); };
    assert.equal(await r.reg.wake(A, { agent: true }), useFailed(cause));
    assert.deepEqual(r.failedClosed, ["on"]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), []);
    assert.notEqual(r.reg.rows()[0].state, "failed");
    assert.deepEqual(r.reg.notes(), []);
    assert.equal(await r.reg.wake(A, { agent: true }), useFailed(cause), "the next use: the box's 503");
    assert.equal(a.chrome.calls.filter((c) => c === "start").length, 1, "with no start");
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [], "the box's stop of a Chrome that did not run sends nothing");
    r.box.cause = () => null;
    a.chrome.start = FakeChrome.prototype.start.bind(a.chrome);
    assert.equal(await r.reg.wake(A, { agent: true }), null, "no 10 s of a failed start's answer");
    assert.deepEqual(r.failedClosed, ["on", "off"]);
  } finally { await r.done(); }
});

test("each wake awaits boxCheck before it reads the cause of the whole box", async () => {
  const order: string[] = [];
  let open!: () => void;
  const r = rig({ boxCheck: () => { order.push("check"); return new Promise<void>((res) => { open = res; }); } });
  try {
    r.box.cause = () => { order.push("cause"); return null; };
    const w = r.reg.wake(A);
    await settle();
    assert.deepEqual(order, ["check"]);
    assert.deepEqual(r.kit(A).chrome.calls, []);
    open();
    assert.equal(await w, null);
    assert.equal(order[1], "cause");
  } finally { await r.done(); }
});

test("the wake's types: only agent: true gives the gate's answer, and a boolean agent may", () => {
  const typeOnly = (reg: Profiles, part: ReturnType<Profiles["of"]>, flag: boolean) => {
    // @ts-expect-error an agent of a boolean may be true, so the answer may be the gate's
    const a: Promise<string | null> = reg.wake(A, { agent: flag });
    // @ts-expect-error the part's wake has the same overloads
    const b: Promise<string | null> = part.wake({ agent: flag });
    const c: Promise<string | null> = reg.wake(A, { use: false, agent: false });
    const d: Promise<string | HeldAnswer | null> = reg.wake(A, { agent: true });
    return [a, b, c, d];
  };
  assert.equal(typeof typeOnly, "function");
});

test("C12's starts_held: at the cap a held agent's use stops no idle profile", async () => {
  let gate: HeldAnswer | null = null;
  const r = rig({ max: 1, held: () => gate });
  try {
    assert.equal(await r.reg.wake(A), null);
    gate = HELD;
    assert.equal(await r.reg.wake(B, { agent: true }), HELD);
    assert.deepEqual([r.kit(A).chrome.runs, r.kit(B).chrome.calls], [true, []]);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), []);
  } finally { await r.done(); }
});

test("the Mac: the restarts of an agent's start ask the gate (gated), a send's and a job's do not", async () => {
  for (const [name, o, want] of [["agent", { agent: true }, true], ["send", { use: false }, false], ["job", {}, false]] as const) {
    const r = rig({ helloWaitMs: 30_000 });
    try {
      const m = macCalls(r, A, { quiet: true });
      m.chrome.hello = null;
      await r.reg.wake(A, o);
      assert.deepEqual(m.gates, [`windowRestart ${want}`, `reseat ${want}`], name);
    } finally { await r.done(); }
  }
});

test("the Mac: a stop or a switch during the stop after the re-seat's start ends the start with no failed row and no stopped start_failed", async () => {
  for (const why of ["switch", "stop"] as const) {
    const r = rig({ helloWaitMs: 30_000 });
    try {
      const m = macCalls(r, A, { reseat: async () => true, afterReseat: () => "this Mac's agent template is not set up; the Browser pane gives the steps" });
      m.chrome.hello = null;
      let open!: () => void;
      m.chrome.stopGate = new Promise<void>((res) => { open = res; });
      const w = r.reg.wake(A);
      await until(() => m.chrome.calls.includes("stop its start failed"));
      const stop = r.reg.stopAll(why, why === "stop" ? { kind: "operator", user: "ann", via: "web" } : null);
      open();
      assert.equal(await w, null, why);
      await stop;
      assert.deepEqual(r.events.filter((e) => e.kind === "stopped"), [], why);
      assert.notEqual(r.reg.rows()[0].state, "failed", why);
      assert.ok(!m.calls.includes("afterReseat"), why);
    } finally { await r.done(); }
  }
});

test("Linux's profile Chrome has none of the Mac's calls", () => {
  for (const m of ["startedQuiet", "windowRestart", "linked", "reseat", "afterReseat"]) assert.equal(typeof (ProfileChrome.prototype as unknown as Record<string, unknown>)[m], "undefined", m);
});

// ---- The travel's lease at the origin (the Mac profiles design, 6.6): the away gate and the quiet wake ----

const AWAY_TEXT = "The agent browser of this repo is on another box now (mac1); it comes back by 10:30 UTC.";
const AWAY = { travel: "t-0123456789abcdef", text: AWAY_TEXT };

test("an away profile: a wake gets the away text with no start, no use and no event; the kit's away is read first, before the failed start's hold and the gate; the rows say stopped with the travel", async () => {
  let away: typeof AWAY | null = AWAY;
  const r = rig({ held: () => HELD, away: (k) => (k === A ? away : null) });
  try {
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), AWAY_TEXT);
    assert.equal(await r.reg.wake(A, { agent: true }), AWAY_TEXT, "before the gate's answer");
    assert.equal(await r.reg.wake(A, { use: false }), AWAY_TEXT, "a send's start too");
    assert.deepEqual([r.kit(A).chrome.calls, r.events, r.reg.rows()[0].last_use], [[], [], null]);
    const row = r.reg.rows().find((x) => x.key === A)!;
    assert.deepEqual([row.state, row.agent_text, row.pid, row.display, (row as any).travel], ["stopped", AWAY_TEXT, null, null, AWAY.travel]);
    assert.equal((r.reg.rows().find((x) => x.key === B) ?? { travel: null } as any).travel, null);
    away = null;
    assert.equal(await r.reg.wake(B), null, "another profile runs");
    assert.equal((r.reg.rows().find((x) => x.key === B) as any).travel, null, "with the lease feature each row has travel");
    assert.equal(await r.reg.wake(A, { agent: true }), HELD, "no lease: the gate speaks again");
  } finally { await r.done(); }
});

test("an away part with a kit's own away (no registry option): held() and wake() read it first", async () => {
  const r = rig();
  try {
    r.extras.set(A, { away: () => AWAY_TEXT });
    assert.equal(await r.reg.wake(A), AWAY_TEXT);
    assert.deepEqual(r.kit(A).chrome.calls, []);
    assert.equal(r.reg.of(A).held(), AWAY_TEXT);
  } finally { await r.done(); }
});

test("a quiet wake of an away profile starts its Chrome (the away gate and the failed start's hold are skipped), sends no ready, chrome or stopped event, runs no seed step, takes no use and counts for no cap; its release stops it with travel and no event", async () => {
  const seeds: string[] = [];
  const r = rig({ max: 1, away: (k) => (k === A ? AWAY : null) });
  try {
    r.hooks.set(A, async () => { seeds.push("beforeScopes"); });
    r.extras.set(A, { beforeStart: async () => { seeds.push("beforeStart"); }, chromeFacts: () => ({ version: "1.2.3", update: null }) });
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A, { quiet: true }), null);
    assert.equal(r.kit(A).chrome.runs, true);
    assert.deepEqual([seeds, r.events], [[], []], "no seed, no event");
    assert.equal(r.reg.rows().find((x) => x.key === A)!.last_use, null, "no use");
    // The cap's count: one running profile fills max 1, yet B starts and A is not asked to stop.
    assert.equal(await r.reg.wake(B), null);
    assert.equal(r.kit(B).chrome.runs, true);
    assert.equal(r.kit(A).chrome.runs, true, "the quiet Chrome shares no cap");
    assert.ok(!r.kit(A).chrome.calls.includes("stop cap"));
    // The stop of the idle check never takes it: its release does.
    r.advance(600_001);
    await r.reg.release(A);
    assert.equal(r.kit(A).chrome.runs, false);
    assert.equal(r.kit(A).chrome.calls.at(-1), "stop travel");
    assert.ok(!r.events.some((e) => e.profile === A), "no event of A at all");
  } finally { await r.done(); }
});

test("a quiet wake skips a failed start's hold and the gate and the cap's refusal; a failed quiet start sends no stopped start_failed", async () => {
  const r = rig({ max: 1, held: () => HELD });
  try {
    assert.equal(await r.reg.wake(B, { use: false }), null);
    r.uses.set(B, true);
    assert.equal(await r.reg.wake(A, { quiet: true, agent: true } as any), null, "the cap and the gate do not hold a quiet start");
    assert.equal(r.kit(A).chrome.runs, true);
    await r.reg.release(A);
    r.kit(A).chrome.fail = "boom";
    const why = await r.reg.wake(A, { quiet: true });
    assert.equal(typeof why, "string");
    assert.ok(!r.events.some((e) => e.profile === A && e.kind === "stopped"), "no stopped event");
    r.kit(A).chrome.fail = null;
    assert.equal(await r.reg.wake(A, { quiet: true }), null, "no hold after a failed quiet start");
  } finally { await r.done(); }
});

test("a quiet start leaves the fail-closed hold and the failed-start window alone: after the hold and a quiet export, the first local use still waits for the hold's end", async () => {
  const r = rig();
  try {
    assert.equal(await r.reg.wake(A), null);
    r.uses.set(A, true);
    r.kit(A).port.drop();
    await r.reg.idleCheck();
    r.advance(60_000);
    await r.reg.idleCheck();
    assert.equal(await r.reg.wake(A), FAIL_HOLD_TEXT);
    r.advance(1_000);
    assert.equal(await r.reg.wake(A, { quiet: true }), null);
    await r.reg.release(A);
    assert.equal(await r.reg.wake(A), FAIL_HOLD_TEXT, "the hold stays after a quiet start");
    r.advance(60_001);
    assert.equal(await r.reg.wake(A), null);
  } finally { await r.done(); }
});

test("a quiet start leaves a failed start's 10 s answer, and a quiet start that fails does not set the row to failed", async () => {
  const r = rig();
  try {
    r.kit(A).chrome.fail = "first";
    const why = await r.reg.wake(A);
    assert.equal(typeof why, "string");
    assert.equal(await r.reg.wake(A, { quiet: true }) === null, false);
    assert.equal(await r.reg.wake(A), why, "the failed start's answer stays after a quiet start");
    r.kit(A).chrome.fail = null;
    assert.equal(await r.reg.wake(A, { quiet: true }), null);
    await r.reg.release(A);
    assert.equal(await r.reg.wake(A), why, "still inside the window");
    // A profile that never failed: a quiet failure keeps the row stopped and gives no operator sentence.
    const s = rig();
    try {
      s.kit(B).chrome.fail = "quiet only";
      assert.equal(typeof await s.reg.wake(B, { quiet: true }), "string");
      assert.equal(s.reg.rows().find((x) => x.key === B)!.state, "stopped");
      assert.deepEqual(s.reg.notes(), []);
    } finally { await s.done(); }
  } finally { await r.done(); }
});

// ---- C12, the session cookies across a stop ----
// The fake jar is a Chrome's: a stop or a crash drops each session cookie. Names and values are made up.

const SID = { name: "made-up-sid", value: "made-up-sid-value", domain: "suno.example", path: "/", secure: true, httpOnly: true, session: true };
const KEEP = { name: "made-up-keep", value: "made-up-keep-value", domain: ".suno.example", path: "/", secure: true, httpOnly: false, session: false, expires: 2_000_000_000 };

/**
 * A jar for `key` behind its kit's sessionCookies; set before the key's first r.kit. `slow`: that call answers after `ms`
 * on the rig's clock (a set lands in the jar then). `landed`: the port's ops before each set that landed. `mac`: the Mac
 * kit's bounds.
 */
function jarFor(r: ReturnType<typeof rig>, key: string, o: { mac?: boolean } = {}) {
  const jar = { cookies: [] as any[], reads: 0, sets: [] as string[][], readFail: null as string | null, setFail: null as string | null, hang: null as "read" | "set" | null, setAt: [] as number[],
    slow: null as { op: "read" | "set"; ms: number } | null, landed: [] as string[][], waits: [] as number[],
    /** A site sets a cookie: one of the same name goes. */
    put: (...cs: any[]) => { for (const c of cs) jar.cookies = [...jar.cookies.filter((x) => x.name !== c.name), structuredClone(c)]; } };
  const land = (cookies: readonly any[]) => {
    jar.landed.push(r.kit(key).port.requests.map((q) => q.op));
    jar.sets.push(cookies.map((c) => c.name));
    for (const c of cookies) jar.cookies = [...jar.cookies.filter((x) => x.name !== c.name), structuredClone(c)];
  };
  r.extras.set(key, { sessionCookies: {
    read: async (ms) => {
      jar.reads++; jar.waits.push(ms);
      if (jar.hang === "read") return new Promise(() => {});
      if (jar.readFail) throw new Error(jar.readFail);
      const now = structuredClone(jar.cookies), slow = jar.slow;
      return slow?.op === "read" ? new Promise((res) => r.after(slow.ms, () => res(now))) : now;
    },
    set: async (cookies, ms) => {
      jar.setAt.push(r.kit(key).port.pushes().length); jar.waits.push(ms);
      if (jar.hang === "set") return new Promise(() => {});
      if (jar.setFail) throw new Error(jar.setFail);
      const slow = jar.slow;
      // As the real call (ownTabCommand): it rejects at its own bound, and Chrome still runs the set later.
      if (slow?.op === "set") return new Promise((res, rej) => { if (slow.ms > ms) r.after(ms, () => rej(new Error("timeout"))); r.after(slow.ms, () => { land(cookies); res(); }); });
      land(cookies);
    },
    ...(o.mac ? { readMs: PROFILE_SESSION_READ_MS_MAC, setMs: PROFILE_SESSION_SET_MS_MAC } : {}),
  } });
  const k = r.kit(key);
  const stop = k.chrome.stop.bind(k.chrome), crash = k.chrome.crash.bind(k.chrome);
  const drop = () => { jar.cookies = jar.cookies.filter((c) => c.session !== true); };
  k.chrome.stop = async (why: string) => { const ran = await stop(why); drop(); return ran; };
  k.chrome.crash = () => { crash(); drop(); };
  return { jar, k, names: () => jar.cookies.map((c) => c.name).sort() };
}

/** No log line holds a cookie's name or value. */
const noCookieInLogs = (logs: string[]) => {
  for (const s of [SID.name, SID.value, KEEP.name, KEEP.value]) assert.ok(!logs.some((l) => l.includes(s)), `no log line holds ${s}`);
};

test("the session cookies across a stop: a send into a stopped profile (its Chrome starts with no use, the import sets a session and a persistent cookie, release stops it), then a use: the session cookie is set again before the first set_scopes; the idle stop after 10 min keeps it the same way; the service's own stop reads nothing", async () => {
  const r = rig();
  try {
    const { jar, k, names } = jarFor(r, A);
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A, { use: false }), null, "the send's start with no use");
    jar.put(SID, KEEP);
    await r.reg.release(A);
    assert.equal(k.chrome.running(), false, "release stopped it");
    assert.deepEqual(names(), [KEEP.name], "Chrome dropped the session cookie at its stop");
    assert.equal(jar.reads, 1, "one read before the stop");
    const before = k.port.pushes().length;
    assert.equal(await r.reg.wake(A), null, "a use starts it again");
    assert.deepEqual(jar.sets, [[SID.name]], "only the session cookie is set");
    assert.deepEqual(jar.setAt, [before], "set before the start's first set_scopes");
    assert.deepEqual(names(), [KEEP.name, SID.name].sort());
    // The idle stop after 10 min: read, then set again at the next start.
    r.advance(600_001);
    await r.reg.idleCheck();
    assert.equal(k.chrome.running(), false, "the idle stop");
    assert.deepEqual(names(), [KEEP.name]);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name], [SID.name]]);
    assert.deepEqual(names(), [KEEP.name, SID.name].sort());
    // A sign-out before a stop: the next start sets nothing.
    jar.cookies = jar.cookies.filter((c) => c.name !== SID.name);
    await r.reg.stopAll("stop");
    assert.equal(await r.reg.wake(A), null);
    assert.equal(jar.sets.length, 2, "an empty read replaces the kept set");
    const reads = jar.reads;
    await r.done();
    assert.equal(jar.reads, reads, "the service's own stop reads nothing");
    noCookieInLogs(r.logs);
    assert.ok(r.logs.includes(`profile ${A}: kept 1 session cookies in memory for its next start`) && r.logs.includes(`profile ${A}: set the 1 session cookies kept from its last stop`), r.logs.join("\n"));
  } finally { await r.done(); }
});

test("the session cookies across a stop: the cap's stop keeps them, and the stopped profile's next start sets them", async () => {
  const r = rig({ max: 1 });
  try {
    const { jar, k, names } = jarFor(r, A);
    r.kit(B);
    assert.equal(await r.reg.wake(A), null);
    jar.put(SID, KEEP);
    assert.equal(await r.reg.wake(B), null, "B starts: the cap stops A");
    assert.equal(k.chrome.running(), false);
    assert.deepEqual(r.events.filter((e) => e.kind === "stopped").map((e) => [e.profile, e.reason]), [[A, "cap"]]);
    assert.deepEqual(names(), [KEEP.name]);
    assert.equal(await r.reg.wake(A), null, "A starts: the cap stops B");
    assert.deepEqual(jar.sets, [[SID.name]]);
    assert.deepEqual(names(), [KEEP.name, SID.name].sort());
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop: a read that fails or runs out stops at once and keeps nothing new; the next start sets nothing; a stop during the start's set keeps the older set for the start after it", async () => {
  const r = rig();
  try {
    const { jar, k } = jarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.put(SID);
    jar.readFail = "not connected";
    await r.reg.stopAll("stop");
    assert.equal(k.chrome.running(), false, "the stop happened");
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [], "nothing to set");
    jar.readFail = null;
    jar.put(SID);
    jar.hang = "read";
    const t0 = r.now();
    await r.reg.stopAll("stop");
    assert.equal(k.chrome.running(), false, "the stop goes on after the read's bound");
    assert.ok(r.now() - t0 <= 2_100, `within the read's 2 s: ${r.now() - t0}`);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [], "nothing to set after a read that ran out");
    // A good read, then a stop while the next start's set hangs: the set stays for the start after.
    jar.hang = null;
    jar.put(SID);
    await r.reg.stopAll("stop");
    jar.hang = "set";
    const waking = r.reg.wake(A);
    for (let i = 0; i < 50 && jar.setAt.length === 0; i++) await settle();
    assert.equal(jar.setAt.length, 1, "the set began");
    const reads = jar.reads;
    await r.reg.stopAll("stop");
    await waking;
    assert.equal(jar.reads, reads, "no read before that stop");
    jar.hang = null;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name]], "the older set at the start after");
    assert.ok(r.logs.includes(`profile ${A}: its session cookies could not be read before the stop (not connected); none are kept`), r.logs.join("\n"));
    assert.ok(r.logs.includes(`profile ${A}: its session cookies could not be read before the stop (no answer in 2 s); none are kept`), r.logs.join("\n"));
    // A set whose error quotes a cookie: the line gives no name or value.
    jar.put(SID);
    await r.reg.stopAll("stop");
    jar.setFail = `Invalid cookie fields: ${SID.name}=${SID.value}`;
    assert.equal(await r.reg.wake(A), null, "a failed set is no failed start");
    assert.ok(r.logs.includes(`profile ${A}: the 1 session cookies kept from its last stop could not be set (an error (Error))`), r.logs.join("\n"));
    // A long value that an error quotes cut or escaped: no part of it reaches a line.
    const long = { ...SID, value: "v".repeat(10) + "Q7xLONGCOOKIEVALUE".repeat(20) };
    jar.cookies = []; jar.put(long);
    await r.reg.stopAll("stop");
    jar.setFail = `Invalid cookie fields: ${long.name}=${encodeURIComponent(long.value.slice(0, 150))}`;
    assert.equal(await r.reg.wake(A), null);
    assert.ok(!r.logs.some((l) => l.includes("Q7xLONG")), "no fragment of a quoted value");
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop: a crash carries nothing, the watch's stop with no link reads nothing, and a travel's quiet start drops the kept set", async () => {
  const r = rig();
  try {
    const { jar, k, names } = jarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.put(SID);
    await r.reg.stopAll("stop");
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name]], "a stop carries it");
    k.chrome.crash();
    await r.reg.idleCheck();
    assert.ok(r.events.some((e) => e.kind === "stopped" && e.reason === "exit"));
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name]], "a crash carries nothing");
    assert.deepEqual(names(), []);
    // The fail-closed watch: the link is down for 60 s, so nothing is read.
    jar.put(SID);
    k.port.drop();
    r.advance(60_001);
    await r.reg.idleCheck();
    assert.ok(r.events.some((e) => e.kind === "stopped" && e.reason === "receiver_missing"));
    const reads = jar.reads;
    r.advance(60_001);
    assert.equal(await r.reg.wake(A), null);
    assert.equal(jar.reads, reads);
    assert.deepEqual(jar.sets, [[SID.name]], "the watch's stop carries nothing");
    // A kept set, then a travel's quiet start: dropped.
    jar.put(SID);
    await r.reg.stopAll("stop");
    assert.equal(await r.reg.wake(A, { quiet: true }), null);
    assert.deepEqual(jar.sets, [[SID.name]], "a quiet start sets nothing");
    await r.reg.release(A);
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name]], "the quiet start dropped the kept set");
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop: a program's removal drops them, so its next start sets none", async () => {
  const P = "prog-0123456789abcdef";
  const r = rig();
  try {
    const { jar } = jarFor(r, P);
    assert.equal(await r.reg.wake(P), null);
    jar.put(SID);
    await r.reg.of(P).stopFor("program");
    assert.equal(await r.reg.wake(P), null);
    assert.deepEqual(jar.sets, [[SID.name]], "the end of a program keeps them");
    jar.put(SID);
    await r.reg.of(P).stopFor("program");
    await r.reg.forget(P);
    // The removal's new part, behind a new kit.
    const again = jarFor(r, P);
    assert.equal(await r.reg.wake(P), null);
    assert.deepEqual(again.jar.sets, [], "the removal dropped them");
    assert.ok(r.logs.includes(`profile ${P}: the profile's removal drops the 1 session cookies kept from its last stop`), r.logs.join("\n"));
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

/** The last log line of the start's set of the kept session cookies. */
const setLine = (logs: string[]) => logs.filter((l) => l.includes("session cookies kept from its last stop") && !l.includes("Chrome stops before")).at(-1);

test("the session cookies across a stop: the Mac kit's bounds (the read 8 s, the set 10 s) and Linux's (2 s, 5 s): a read that answers after 3 s is kept on a Mac part and runs out on a Linux part; a set that answers after 6 s is in time on a Mac part, and runs out on a Linux part, whose start waits for its end", async () => {
  for (const mac of [true, false]) {
    const r = rig(), w = mac ? "a Mac part" : "a Linux part";
    try {
      const { jar, k } = jarFor(r, A, { mac });
      assert.equal(await r.reg.wake(A), null);
      jar.put(SID);
      jar.slow = { op: "read", ms: 3_000 };
      const t0 = r.now();
      await r.reg.stopAll("stop");
      const took = r.now() - t0;
      assert.equal(k.chrome.running(), false, `${w}: the stop`);
      assert.ok(mac ? took >= 3_000 && took <= 3_100 : took <= 2_100, `${w}: the stop waited ${took} ms for the read`);
      jar.slow = null;
      assert.equal(await r.reg.wake(A), null);
      assert.deepEqual(jar.sets, mac ? [[SID.name]] : [], `${w}: the read that answered after 3 s`);
      assert.ok(r.logs.includes(mac ? `profile ${A}: kept 1 session cookies in memory for its next start` : `profile ${A}: its session cookies could not be read before the stop (no answer in 2 s); none are kept`), r.logs.join("\n"));
      // A set that answers after 6 s.
      jar.put(SID);
      await r.reg.stopAll("stop");
      jar.slow = { op: "set", ms: 6_000 };
      const ops = k.port.requests.map((q) => q.op), t1 = r.now();
      assert.equal(await r.reg.wake(A), null);
      assert.ok(r.now() - t1 >= 6_000, `${w}: the start waited for the set`);
      assert.deepEqual(jar.landed.at(-1), ops, `${w}: the set landed before the start's set_scopes`);
      assert.equal(setLine(r.logs), mac ? `profile ${A}: set the 1 session cookies kept from its last stop`
        : `profile ${A}: set the 1 session cookies kept from its last stop, after its 5 s bound (the start waited for the set's end)`, r.logs.join("\n"));
      assert.deepEqual(jar.waits, mac ? [8_000, 20_000, 8_000, 20_000] : [2_000, 2_000, 15_000], `${w}: each call's own bound (a set's covers the hold)`);
      noCookieInLogs(r.logs);
    } finally { await r.done(); }
  }
});

test("the session cookies across a stop: a set that runs out (no answer in 5 s) and lands later holds the start until its end, so it lands before the start's set_scopes and before a send's import", async () => {
  const r = rig();
  try {
    const { jar, k } = jarFor(r, A);
    r.reg.of(A).push([{ scope: "a1", roots: [] }]);
    assert.equal(await r.reg.wake(A), null);
    jar.put(SID);
    await r.reg.stopAll("stop");
    jar.slow = { op: "set", ms: 6_000 };
    const ops = k.port.requests.map((q) => q.op);
    // A send (wiring.ts, sendOne): its start with no use, then its import.
    assert.equal(await r.reg.wake(A, { use: false }), null);
    await k.port.request("import", { state: {} });
    // A set that the start did not wait for lands here, after both.
    r.advance(PROFILE_SESSION_SET_LATE_MS);
    assert.deepEqual(jar.landed, [ops], "the set landed before the start's set_scopes and the send's import");
    assert.deepEqual(k.port.requests.map((q) => q.op).slice(ops.length), ["set_scopes", "import"]);
    assert.equal(setLine(r.logs), `profile ${A}: set the 1 session cookies kept from its last stop, after its 5 s bound (the start waited for the set's end)`);
    await r.reg.release(A);
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop: a set that never ends holds the start at most 10 s past its own 5 s, then the start goes on with one line and is ready; a stop during that hold keeps the set for the next start", async () => {
  const r = rig();
  try {
    const { jar, k } = jarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.put(SID);
    await r.reg.stopAll("stop");
    jar.hang = "set";
    const pushes = k.port.pushes().length, t0 = r.now();
    assert.equal(await r.reg.wake(A), null, "the start goes on");
    const took = r.now() - t0;
    assert.ok(took >= 5_000 + PROFILE_SESSION_SET_LATE_MS && took <= 5_000 + PROFILE_SESSION_SET_LATE_MS + 300, `the hold's cap: ${took} ms`);
    assert.equal(k.port.pushes().length, pushes + 1, "the start's set_scopes after the cap");
    assert.equal(r.reg.of(A).state(), "ready");
    assert.equal(setLine(r.logs), `profile ${A}: the 1 session cookies kept from its last stop could not be set (no answer in 5 s, and no end of the set 10 s later); the start goes on`);
    // A stop during the hold (past the set's 5 s): the set stays for the next start.
    jar.hang = null;
    jar.put(SID);
    await r.reg.stopAll("stop");
    jar.hang = "set";
    const t1 = r.now();
    const waking = r.reg.wake(A);
    await until(() => r.now() - t1 > 6_000);
    assert.ok(r.now() - t1 < 5_000 + PROFILE_SESSION_SET_LATE_MS, "in the hold");
    const reads = jar.reads;
    await r.reg.stopAll("stop");
    assert.equal(await waking, null);
    assert.equal(jar.reads, reads, "no read before that stop");
    assert.ok(r.logs.includes(`profile ${A}: its Chrome stops before its start set the 1 session cookies kept from its last stop; they stay for its next start`), r.logs.join("\n"));
    jar.hang = null;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(jar.sets, [[SID.name]], "the start after it sets them");
    noCookieInLogs(r.logs);
  } finally { await r.done(); }
});

// ---- C12, the session cookies across a stop, with the receiver's ops (C4's session_cookies) ----
// The real sessionCookieCalls on a FakeJar (Chrome's jar and CDP's Storage commands). Names and values are made up.

const OP_SID: CdpCookie = { name: "made-up-op-sid", value: "made-up-op-sid-value", domain: "suno.example", path: "/", expires: -1, session: true, secure: true, httpOnly: true, sameSite: "Lax" };
const OP_PART: CdpCookie = {
  name: "made-up-op-part", value: "made-up-op-part-value", domain: ".suno.example", path: "/app", expires: -1, session: true, secure: true, httpOnly: false, sameSite: "None",
  partitionKey: { topLevelSite: "https://top.example", hasCrossSiteAncestor: false },
};
const OP_KEEP: CdpCookie = { name: "made-up-op-keep", value: "made-up-op-keep-value", domain: ".suno.example", path: "/", expires: 2_000_000_000, session: false, secure: true, httpOnly: false, sameSite: "Strict" };
/** The two session cookies in C2's form, as the set sends them: no expirationDate. */
const OP_SID_C2 = { name: OP_SID.name, value: OP_SID.value, domain: "suno.example", path: "/", hostOnly: true, secure: true, httpOnly: true, session: true, sameSite: "lax" };
const OP_PART_C2 = {
  name: OP_PART.name, value: OP_PART.value, domain: ".suno.example", path: "/app", hostOnly: false, secure: true, httpOnly: false, session: true, sameSite: "no_restriction",
  partitionKey: { topLevelSite: "https://top.example", hasCrossSiteAncestor: false },
};
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
const C2_SAME_SITE: Record<string, string> = { Strict: "strict", Lax: "lax", None: "no_restriction" };
const DETAIL_SAME_SITE: Record<string, string> = { strict: "Strict", lax: "Lax", no_restriction: "None" };
/** A cookie of the jar as chrome.cookies gives it (C2's form, with storeId). */
const asC2 = (c: CdpCookie) => ({
  name: c.name, value: c.value, domain: c.domain, hostOnly: !c.domain.startsWith("."), path: c.path, secure: c.secure === true, httpOnly: c.httpOnly === true,
  sameSite: C2_SAME_SITE[c.sameSite ?? ""] ?? "unspecified", session: c.session === true, ...(c.session === true ? {} : { expirationDate: c.expires }), storeId: "0",
  ...(c.partitionKey ? { partitionKey: structuredClone(c.partitionKey) } : {}),
});
/** A C2 cookie as Storage.setCookies takes it, by the rule of chrome.cookies.set's details (a `url`; a `domain` only when not hostOnly). */
const setDetail = (c: Record<string, any>) => ({
  name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly,
  ...(c.hostOnly ? { url: `${c.secure ? "https" : "http"}://${String(c.domain).replace(/^\./, "")}${c.path}` } : { domain: c.domain }),
  ...(DETAIL_SAME_SITE[c.sameSite] ? { sameSite: DETAIL_SAME_SITE[c.sameSite] } : {}),
  ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
});

/**
 * The real sessionCookieCalls of `key` (set before its first r.kit), wired as the service wires them: the own tab (`tab`
 * gets each of its calls: the fetch window, CDP's command, fetch_end) and the receiver's ops on the profile's link (`ops`
 * gets each request; `setAt`, the start's set_scopes before each set). `recv`: `all` answers the read with the
 * persistent cookies too, and `extra` after them; `fail` refuses each op with that text; `hang` never answers that op;
 * `failed` counts the last items of a set as failed; `answer` replaces the set's answer. `ops`: AGENT_SESSION_COOKIES's
 * place. A stop drops each session cookie of the jar, as Chrome's.
 */
function opJarFor(r: ReturnType<typeof rig>, key: string, o: { ops?: boolean; feature?: boolean } = {}) {
  const jar = new FakeJar(), tab: string[] = [], ops: { op: string; body: any; wait: number }[] = [], setAt: number[] = [];
  const recv = { all: false, extra: [] as unknown[], fail: null as string | null, hang: null as string | null, failed: 0, answer: null as Record<string, unknown> | null };
  const own = {
    call: async (op: string, args: unknown[]) => {
      tab.push(op);
      if (op === "windows.create") return { tabs: [{ id: 7 }] };
      if (op === "debugger.sendCommand") return jar.command(args[1] as string, args[2] as Record<string, any>);
      return {};
    },
    fetchEnd: async () => { tab.push("fetch_end"); return {}; },
  } as OwnTabChrome;
  const port: SessionCookiePort = {
    features: () => r.kit(key).port.features(),
    request: async (op, body, wait) => {
      ops.push({ op, body: structuredClone(body), wait });
      if (op === "session_cookies_set") setAt.push(r.kit(key).port.pushes().length);
      if (recv.hang === op) return new Promise(() => {});
      if (recv.fail !== null) throw new ReceiverError("refused", recv.fail);
      if (op === "session_cookies_read") return { cookies: [...jar.cookies.filter((c) => recv.all || c.session === true).map(asC2), ...recv.extra] };
      if (op === "session_cookies_set") {
        const list = body.cookies as Record<string, any>[];
        // The receiver's rule: an item that is not a session cookie of C2's form, or that has an expirationDate, makes the whole list a bad request.
        if (!Array.isArray(list) || list.some((c) => !c || typeof c !== "object" || "expirationDate" in c || c.session !== true || typeof c.hostOnly !== "boolean" || typeof c.name !== "string"
          || typeof c.path !== "string" || !c.path.startsWith("/"))) {
          throw new ReceiverError("refused", "bad request");
        }
        const ok = list.slice(0, list.length - recv.failed);
        jar.command("Storage.setCookies", { cookies: ok.map(setDetail) });
        return recv.answer ?? { set: ok.length, failed: list.length - ok.length };
      }
      throw new Error(`the fake receiver has no ${op}`);
    },
  };
  r.extras.set(key, { sessionCookies: sessionCookieCalls(() => own, () => port, o.ops ?? true) });
  const k = r.kit(key);
  if (o.feature !== false) k.chrome.hello = [...k.chrome.hello!, SESSION_COOKIES_FEATURE];
  const stop = k.chrome.stop.bind(k.chrome);
  k.chrome.stop = async (why: string) => { const ran = await stop(why); jar.cookies = jar.cookies.filter((c) => c.session !== true); return ran; };
  return { jar, k, tab, ops, setAt, recv, names: () => jar.cookies.map((c) => c.name).sort() };
}

/** No log line holds a name or a value of the ops' cookies. */
const noOpCookieInLogs = (logs: string[]) => {
  for (const s of [OP_SID, OP_PART, OP_KEEP].flatMap((c) => [c.name, c.value])) assert.ok(!logs.some((l) => l.includes(s)), `no log line holds ${s}`);
};

test("cdpSessionCookie is c2Cookie's inverse for a session cookie, and gives null for a persistent cookie or an item that has not C2's form", () => {
  const plain: CdpCookie = { name: "made-up-plain", value: "v", domain: "a.example", path: "/", expires: -1, session: true, secure: false, httpOnly: false };
  for (const c of [OP_SID, OP_PART, plain]) assert.deepEqual(cdpSessionCookie(c2Cookie(c)), c, c.name);
  assert.deepEqual(c2Cookie(OP_SID), OP_SID_C2);
  assert.deepEqual(c2Cookie(OP_PART), OP_PART_C2);
  assert.equal(cdpSessionCookie(c2Cookie(OP_KEEP)), null, "a persistent cookie");
  assert.equal(cdpSessionCookie({ ...OP_SID_C2, session: false, expirationDate: 2_000_000_000 }), null);
  const { hostOnly: _h, ...noHostOnly } = OP_SID_C2;
  for (const bad of [null, "x", 1, noHostOnly, { ...OP_SID_C2, domain: "." }, { ...OP_SID_C2, value: 1 }, { ...OP_SID_C2, session: "true" }]) assert.equal(cdpSessionCookie(bad), null, JSON.stringify(bad));
});

test("the session cookies across a stop with the receiver's ops: with session_cookies in the hello the stop reads with session_cookies_read and the next start sets with session_cookies_set (C2's form, no expirationDate, only the session cookies) before its first set_scopes; no own-tab command runs, so no fetch window opens", async () => {
  const r = rig();
  try {
    const { jar, k, tab, ops, setAt, names } = opJarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.cookies = structuredClone([OP_SID, OP_PART, OP_KEEP]);
    await r.reg.stopAll("stop");
    assert.equal(k.chrome.running(), false);
    assert.deepEqual(ops.map((q) => [q.op, q.body]), [["session_cookies_read", {}]]);
    assert.ok(ops[0].wait > 1_900 && ops[0].wait <= 2_000, `the read's bound: ${ops[0].wait}`);
    assert.deepEqual(names(), [OP_KEEP.name], "Chrome dropped the session cookies at its stop");
    const before = k.port.pushes().length;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set"]);
    assert.deepEqual(ops[1].body, { cookies: [OP_SID_C2, OP_PART_C2] });
    assert.ok(ops[1].wait > 14_900 && ops[1].wait <= 15_000, `the set's own bound covers the hold: ${ops[1].wait}`);
    assert.deepEqual(setAt, [before], "set before the start's first set_scopes");
    assert.deepEqual(jar.cookies.filter((c) => c.session === true).sort(byName), [OP_SID, OP_PART].sort(byName), "each is back as it was");
    assert.deepEqual(tab, [], "no own-tab command: no fetch window");
    assert.ok(r.logs.includes(`profile ${A}: kept 2 session cookies in memory for its next start`), r.logs.join("\n"));
    assert.equal(setLine(r.logs), `profile ${A}: set the 2 session cookies kept from its last stop`);
    noOpCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop with the receiver's ops: a persistent cookie, or an item that has not C2's form, in the read's answer is not kept", async () => {
  const r = rig();
  try {
    const { jar, ops, recv } = opJarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.cookies = structuredClone([OP_SID, OP_KEEP]);
    recv.all = true;
    recv.extra = [{ name: "made-up-no-form", value: "made-up-no-form-value", domain: "suno.example", path: "/", session: true }];
    await r.reg.stopAll("stop");
    assert.ok(r.logs.includes(`profile ${A}: kept 1 session cookies in memory for its next start`), r.logs.join("\n"));
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set"]);
    assert.deepEqual(ops[1].body, { cookies: [OP_SID_C2] }, "only the session cookie");
    assert.equal(setLine(r.logs), `profile ${A}: set the 1 session cookies kept from its last stop`);
    noOpCookieInLogs(r.logs);
    assert.ok(!r.logs.some((l) => l.includes("made-up-no-form")));
  } finally { await r.done(); }
});

test("the session cookies across a stop with the receiver's ops: a hello with no session_cookies, or the pin's flag off, keeps today's own tab (the fetch window, CDP's Storage commands, fetch_end) and sends no op", async () => {
  const OWN = ["windows.create", "debugger.attach", "debugger.sendCommand", "fetch_end"];
  for (const c of [{ feature: false, ops: true }, { feature: true, ops: false }]) {
    const r = rig(), w = c.feature ? "the flag off" : "no session_cookies in the hello";
    try {
      const { jar, tab, ops, names } = opJarFor(r, A, c);
      assert.equal(await r.reg.wake(A), null);
      jar.cookies = structuredClone([OP_SID, OP_KEEP]);
      await r.reg.stopAll("stop");
      assert.deepEqual(tab, OWN, `${w}: the read on the own tab`);
      assert.equal(await r.reg.wake(A), null);
      assert.deepEqual(tab, [...OWN, ...OWN], `${w}: the set on the own tab`);
      assert.deepEqual(ops, [], `${w}: no op`);
      assert.deepEqual(names(), [OP_KEEP.name, OP_SID.name].sort());
      assert.equal(setLine(r.logs), `profile ${A}: set the 1 session cookies kept from its last stop`);
      noOpCookieInLogs(r.logs);
    } finally { await r.done(); }
  }
});

test("the session cookies across a stop with the receiver's ops: an op that fails or runs out has today's outcomes: the stop goes on at once and keeps nothing new, a stop during the start's set keeps the older set for the start after it, and each line gives a fixed reason with no name or value", async () => {
  const r = rig();
  try {
    const { jar, k, tab, ops, recv } = opJarFor(r, A);
    const sets = () => ops.filter((q) => q.op === "session_cookies_set").length, reads = () => ops.filter((q) => q.op === "session_cookies_read").length;
    assert.equal(await r.reg.wake(A), null);
    // A read that the receiver refuses with a text that quotes a cookie.
    jar.cookies = structuredClone([OP_SID]);
    recv.fail = `bad cookie ${OP_SID.name}=${OP_SID.value}`;
    await r.reg.stopAll("stop");
    assert.equal(k.chrome.running(), false, "the stop happened");
    assert.ok(r.logs.includes(`profile ${A}: its session cookies could not be read before the stop (an error (ReceiverError)); none are kept`), r.logs.join("\n"));
    recv.fail = null;
    assert.equal(await r.reg.wake(A), null);
    assert.equal(sets(), 0, "nothing to set");
    // A read that never ends: the stop goes on after its 2 s.
    jar.cookies = structuredClone([OP_SID]);
    recv.hang = "session_cookies_read";
    const t0 = r.now();
    await r.reg.stopAll("stop");
    assert.equal(k.chrome.running(), false, "the stop goes on after the read's bound");
    assert.ok(r.now() - t0 <= 2_100, `within the read's 2 s: ${r.now() - t0}`);
    assert.ok(r.logs.includes(`profile ${A}: its session cookies could not be read before the stop (no answer in 2 s); none are kept`), r.logs.join("\n"));
    recv.hang = null;
    assert.equal(await r.reg.wake(A), null);
    assert.equal(sets(), 0, "nothing to set after a read that ran out");
    // A good read, then a stop while the next start's set hangs: the set stays for the start after.
    jar.cookies = structuredClone([OP_SID]);
    await r.reg.stopAll("stop");
    recv.hang = "session_cookies_set";
    const waking = r.reg.wake(A);
    await until(() => sets() === 1);
    const readsBefore = reads();
    await r.reg.stopAll("stop");
    await waking;
    assert.equal(reads(), readsBefore, "no read before that stop");
    assert.ok(r.logs.includes(`profile ${A}: its Chrome stops before its start set the 1 session cookies kept from its last stop; they stay for its next start`), r.logs.join("\n"));
    recv.hang = null;
    assert.equal(await r.reg.wake(A), null);
    assert.equal(sets(), 2);
    assert.deepEqual(ops.at(-1)!.body, { cookies: [OP_SID_C2] }, "the older set at the start after");
    assert.deepEqual(jar.cookies, [OP_SID]);
    // A set that the receiver refuses with a text that quotes a cookie: a fixed reason, and the start goes on.
    await r.reg.stopAll("stop");
    recv.fail = `bad cookie ${OP_SID.name}=${OP_SID.value}`;
    assert.equal(await r.reg.wake(A), null, "a failed set is no failed start");
    assert.equal(setLine(r.logs), `profile ${A}: the 1 session cookies kept from its last stop could not be set (an error (ReceiverError))`);
    assert.deepEqual(tab, [], "no own-tab command");
    noOpCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop with the receiver's ops: a set whose answer has failed items gives the counts in its line, never a name or a value", async () => {
  const r = rig();
  try {
    const { jar, recv } = opJarFor(r, A);
    assert.equal(await r.reg.wake(A), null);
    jar.cookies = structuredClone([OP_SID, OP_PART]);
    await r.reg.stopAll("stop");
    recv.failed = 1;
    assert.equal(await r.reg.wake(A), null);
    assert.equal(setLine(r.logs), `profile ${A}: set 1 of the 2 session cookies kept from its last stop (1 could not be set)`);
    assert.deepEqual(jar.cookies, [OP_SID]);
    noOpCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop with the receiver's ops: each call takes the current hello: ops at the read and a hello with no session_cookies at the set (the own tab sets), and the reverse (the own tab reads, the op sets)", async () => {
  const OWN = ["windows.create", "debugger.attach", "debugger.sendCommand", "fetch_end"];
  const r = rig();
  try {
    const { jar, k, tab, ops, names } = opJarFor(r, A);
    const withOps = [...k.chrome.hello!], without = withOps.filter((f) => f !== SESSION_COOKIES_FEATURE);
    assert.equal(await r.reg.wake(A), null);
    jar.cookies = structuredClone([OP_SID, OP_PART, OP_KEEP]);
    await r.reg.stopAll("stop");
    assert.deepEqual([ops.map((q) => q.op), tab], [["session_cookies_read"], []], "the read through the op");
    k.chrome.hello = without;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual([ops.map((q) => q.op), tab], [["session_cookies_read"], OWN], "the set on the own tab");
    assert.deepEqual(jar.cookies.filter((c) => c.session === true).sort(byName), [OP_SID, OP_PART].sort(byName));
    // The reverse: the own tab reads, the op sets.
    await r.reg.stopAll("stop");
    assert.deepEqual([ops.map((q) => q.op), tab], [["session_cookies_read"], [...OWN, ...OWN]], "the read on the own tab");
    k.chrome.hello = withOps;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual([ops.map((q) => q.op), tab.length], [["session_cookies_read", "session_cookies_set"], 8], "the set through the op");
    assert.deepEqual([...ops[1].body.cookies].sort(byName), [OP_SID_C2, OP_PART_C2].sort(byName), "C2's form");
    assert.deepEqual(names(), [OP_KEEP.name, OP_PART.name, OP_SID.name].sort());
    noOpCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the session cookies across a stop with the receiver's ops: the op set sends a path with no leading / as /, leaves out a cookie whose partitionKey C2's form cannot carry (no unpartitioned copy) and counts it as not set; the line has the partial form whenever fewer than the kept are set", async () => {
  // Kept by an own-tab read: a path that is no absolute path, and an older CDP's partitionKey (a string).
  const ODD = { ...OP_SID, name: "made-up-op-odd", value: "made-up-op-odd-value", path: "app" };
  const OLD_PART = { ...OP_PART, name: "made-up-op-old-part", value: "made-up-op-old-part-value", partitionKey: "https://top.example" } as CdpCookie;
  const r = rig();
  try {
    const { jar, k, ops, recv } = opJarFor(r, A, { feature: false });
    const without = [...k.chrome.hello!];
    assert.equal(await r.reg.wake(A), null);
    jar.cookies = structuredClone([OP_SID, ODD, OLD_PART]);
    await r.reg.stopAll("stop");
    assert.ok(r.logs.includes(`profile ${A}: kept 3 session cookies in memory for its next start`), r.logs.join("\n"));
    k.chrome.hello = [...without, SESSION_COOKIES_FEATURE];
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(ops.map((q) => q.op), ["session_cookies_set"]);
    assert.deepEqual(ops[0].body, { cookies: [OP_SID_C2, { ...OP_SID_C2, name: ODD.name, value: ODD.value, path: "/" }] }, "the odd path as /, no cookie of the old partition");
    assert.equal(setLine(r.logs), `profile ${A}: set 2 of the 3 session cookies kept from its last stop (1 could not be set)`);
    assert.ok(!jar.cookies.some((c) => c.name === OLD_PART.name), "no unpartitioned copy");
    // An answer whose counts do not add up to the kept: never the line of a whole set.
    jar.cookies = structuredClone([OP_SID, OP_PART]);
    await r.reg.stopAll("stop");
    recv.answer = { set: 1, failed: 0 };
    assert.equal(await r.reg.wake(A), null);
    assert.equal(setLine(r.logs), `profile ${A}: set 1 of the 2 session cookies kept from its last stop (0 could not be set)`);
    noOpCookieInLogs(r.logs);
    assert.ok(!r.logs.some((l) => l.includes("made-up-op-odd") || l.includes("made-up-op-old-part")));
  } finally { await r.done(); }
});

// ---- C12, the session cookies on disk: repo profiles and programs (the receiver's cookies_keep) ----
// The real sessionCookieCalls on a FakeJar behind a fake receiver with C4's ops: `expires` makes each cookie of a set
// persistent, a read with `ends` also gives each persistent cookie within 0.001 s of one of them, `cookies_remove` takes
// the cookies of its hosts by the cookie rule except those of `keep`, and a stop of the Chrome drops each session cookie
// and keeps each persistent one, as Chrome's disk does. Names and values are made up.

const PK = "prog-00112233aabbccdd", PSCOPE = "prog.vedlo-browser";
const HOSTS = ["suno.example", "app.labs.example", "eleven.example"];
const sc = (name: string, domain: string, o: Partial<CdpCookie> = {}): CdpCookie =>
  ({ name, value: `${name}-value`, domain, path: "/", expires: -1, session: true, secure: true, httpOnly: true, sameSite: "Lax", ...o });
const MINE = sc("made-up-keep-sid", "suno.example");
const MINE_SUB = sc("made-up-keep-studio", ".studio.suno.example");
/** A cookie of a parent domain of the host app.labs.example: the seed's cookie rule lets it in. */
const PARENT = sc("made-up-keep-parent", ".labs.example");
const ELEVEN = sc("made-up-keep-eleven", "eleven.example");
const OTHER = sc("made-up-keep-other", "other.example");
const LATER = sc("made-up-keep-later", "suno.example", { path: "/later" });
/** A site's own persistent cookie: a whole second, so no read with ends gives it. */
const STORED = sc("made-up-keep-stored", ".suno.example", { session: false, expires: 2_000_000_000 });
/** The box's own cookies (the import's rule): a name of box.cookie_names, the prefix agentwatch, a cookie of a box host. */
const BOX_NAME = sc("made-up-box_login", "suno.example"), BOX_PREFIX = sc("agentwatch-made-up", "suno.example"), BOX_HOST = sc("made-up-keep-boxhost", "box.example");
const ALL_KEEP = [MINE, MINE_SUB, PARENT, ELEVEN, OTHER, LATER, STORED, BOX_NAME, BOX_PREFIX, BOX_HOST];
const DAY_S = 86_400;
const boxOwn = (c: { name: string; domain: string }) => c.name === BOX_NAME.name || c.name.startsWith("agentwatch") || c.domain.replace(/^\./, "") === "box.example";

/** No log line holds a name or a value of the keep's cookies. */
const noKeepCookieInLogs = (logs: string[]) => {
  for (const s of ALL_KEEP.flatMap((c) => [c.name, c.value])) assert.ok(!logs.some((l) => l.includes(s)), `no log line holds ${s}`);
};

type KeepOp = { op: string; body: any; wait: number; pushes: number; at: number; seq?: number };
/** The order of the ops of all profiles of a test. */
let keepSeq = 0;

/**
 * A profile `key` (set before its first r.kit) with the real sessionCookieCalls on a FakeJar. A program's profile by
 * default: `item` is its item of the last set_sessions (`gone`: none), `file` its program-hosts.json (a fake one by
 * default: `files`); `repo`: a repo profile (no item, no file). `recv.fail` refuses that op, `recv.hang` never answers
 * it, `recv.slow` answers that op after that many ms of the rig's clock (a read takes its cookies at the call), and
 * `recv.removeFailed` answers cookies_remove with that `failed`. `feature: false`: no cookies_keep in the hello; `box:
 * false`: no box known yet. `mac`: the Mac kit's bounds.
 */
function keepJarFor(r: ReturnType<typeof rig>, key: string, o: { repo?: boolean; feature?: boolean; box?: boolean; sign_in?: string; hosts?: string[]; jar?: FakeJar; file?: ProgramHostsFile; mac?: boolean; extra?: Partial<ProfileKit> } = {}) {
  const jar = o.jar ?? new FakeJar(), ops: KeepOp[] = [], logged: string[] = [];
  const recv = { fail: null as string | null, hang: null as string | null, slow: null as { op: string; ms: number } | null, removeFailed: 0, hangUntil: null as Promise<void> | null };
  const item = { hosts: [...(o.hosts ?? HOSTS)], sign_in: o.sign_in ?? "send", gone: false };
  const files = { hosts: null as string[] | null, bad: null as string | null, writes: 0 };
  const file: ProgramHostsFile = o.file ?? {
    read: () => (files.bad !== null ? { error: files.bad } : { hosts: [...(files.hosts ?? [])] }),
    write: (h) => { files.hosts = [...h]; files.writes++; files.bad = null; },
  };
  const answer = (op: string, body: any): any => {
    if (op === "session_cookies_read") {
      const ends = Array.isArray(body.ends) ? (body.ends as number[]) : null;
      return { cookies: jar.cookies.filter((c) => c.session === true || (ends !== null && ends.some((e) => Math.abs((c.expires ?? 0) - e) <= 0.001))).map(asC2) };
    }
    if (op === "session_cookies_set") {
      const list = body.cookies as Record<string, any>[];
      // The receiver's rules (C4): C2's session form only; `expires` a time later than now and at most 400 days ahead.
      const nowS = (T0 + r.now()) / 1000;
      if (list.some((c) => "expirationDate" in c || c.session !== true) || (Object.hasOwn(body, "expires") && !(typeof body.expires === "number" && body.expires > nowS && body.expires - nowS <= 400 * DAY_S))) {
        throw new ReceiverError("refused", "bad request");
      }
      jar.command("Storage.setCookies", { cookies: list.map((c) => ({ ...setDetail(c), ...(Object.hasOwn(body, "expires") ? { expires: body.expires } : {}) })) });
      return { set: list.length, failed: 0 };
    }
    if (op === "cookies_remove") {
      const hosts = body.hosts as string[], keep = (body.keep ?? []) as string[];
      const gone = jar.cookies.filter((c) => hosts.some((h) => cookieFor(c, h)) && !keep.some((h) => cookieFor(c, h)));
      jar.cookies = jar.cookies.filter((c) => !gone.includes(c));
      return { removed: gone.length - recv.removeFailed, failed: recv.removeFailed };
    }
    throw new Error(`the fake receiver has no ${op}`);
  };
  const port: SessionCookiePort = {
    features: () => r.kit(key).port.features(),
    request: async (op, body, wait) => {
      ops.push({ op, body: structuredClone(body), wait, pushes: r.kit(key).port.pushes().length, at: r.now(), seq: keepSeq++ });
      if (recv.hang === op) return new Promise(() => {});
      if (recv.fail === op) throw new ReceiverError("refused", `cookies failed ${MINE.name}=${MINE.value}`);
      const slow = recv.slow;
      if (slow?.op === op) { const a = answer(op, body); return new Promise((res) => r.after(slow.ms, () => res(a))); }
      return answer(op, body);
    },
  };
  const calls = sessionCookieCalls(() => null, () => port, true, (l) => logged.push(l));
  r.extras.set(key, {
    sessionCookies: { ...calls, ...(o.mac ? { readMs: PROFILE_SESSION_READ_MS_MAC, setMs: PROFILE_SESSION_SET_MS_MAC, shutdownMs: DISK_KEEP_SHUTDOWN_MS_MAC } : {}) },
    boxCookie: () => (o.box === false ? null : boxOwn),
    ...(o.repo ? {} : { program: () => (item.gone ? null : { hosts: [...item.hosts], sign_in: item.sign_in }), programHosts: file }), ...o.extra,
  });
  const k = r.kit(key);
  k.chrome.hello = [...k.chrome.hello!, SESSION_COOKIES_FEATURE, ...(o.feature === false ? [] : [COOKIES_KEEP_FEATURE])];
  const stop = k.chrome.stop.bind(k.chrome), crash = k.chrome.crash.bind(k.chrome);
  const drop = () => { jar.cookies = jar.cookies.filter((c) => c.session !== true); };
  k.chrome.stop = async (why: string) => { ops.push({ op: `stop ${why}`, body: null, wait: 0, pushes: 0, at: r.now(), seq: keepSeq++ }); const ran = await stop(why); drop(); return ran; };
  k.chrome.crash = () => { crash(); drop(); };
  /** A set_sessions that names the item: the registry's push of its scope (with its list for a program). */
  const push = () => r.reg.of(key).push(o.repo ? [{ scope: "a1", roots: [] }] : [{ scope: PSCOPE, roots: [], list: { name: key, hosts: [...item.hosts] } }]);
  const stored = () => jar.cookies.filter((c) => c.session !== true).map((c) => c.name).sort();
  const sets = () => ops.filter((q) => q.op === "session_cookies_set");
  const of = (name: string) => jar.cookies.find((c) => c.name === name);
  return { jar, k, ops, recv, item, files, push, stored, sets, of, logged, names: () => jar.cookies.map((c) => c.name).sort(), cookieOps: () => ops.filter((q) => !q.op.startsWith("stop")) };
}

const byNames = (cs: readonly { name: string }[]) => cs.map((c) => c.name).sort();
const wallNow = (r: ReturnType<typeof rig>) => T0 + r.now();
const settled = async (n = 20) => { for (let i = 0; i < n; i++) await settle(); };

test("the end of a write is quantized: the start of its UTC day + 31 days + 0.5 s, the same all day and one day more after midnight; the read's ends are the 31 ends of the last 31 days' writes, each still ahead", () => {
  const day = Date.parse("2026-12-05T00:00:00Z") / 1000;
  assert.deepEqual([DISK_KEEP_END_DAYS, DISK_KEEP_MARK_S], [31, 0.5]);
  assert.equal(keepEnd(Date.parse("2026-12-05T00:00:00Z")), day + 31 * DAY_S + 0.5);
  assert.equal(keepEnd(Date.parse("2026-12-05T23:59:59.999Z")), day + 31 * DAY_S + 0.5, "the same all day");
  assert.equal(keepEnd(Date.parse("2026-12-06T00:00:00Z")), day + 32 * DAY_S + 0.5, "one day more after midnight");
  const at = Date.parse("2026-12-05T13:00:00Z"), ends = keepEnds(at);
  assert.equal(ends.length, 31);
  assert.equal(ends[0], keepEnd(at));
  assert.equal(ends[30], keepEnd(at) - 30 * DAY_S, "the end of a write 30 days ago");
  assert.ok(ends.every((e) => e > at / 1000 && e % 1 === 0.5), "each ahead, each with the half second");
  assert.ok(!ends.includes(keepEnd(at) - 31 * DAY_S), "a write 31 days ago has ended");
});

test("a program's profile: after a send's import the write reads with the ends and sets the cookies that the item's hosts get (a parent domain's too) with today's end, none of another host and none of the box; a stop writes the new ones too and keeps the set in memory; the start's set gives the hosts' kept cookies the end and sets no other", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    x.push();
    assert.equal(await r.reg.wake(PK, { use: false }), null, "a send's start with no use");
    await r.reg.of(PK).sendImport(async () => { x.jar.cookies = structuredClone([MINE, MINE_SUB, PARENT, ELEVEN, OTHER, STORED, BOX_NAME, BOX_PREFIX]); });
    assert.deepEqual(x.cookieOps().map((q) => q.op), ["session_cookies_read", "session_cookies_set"], "one read, one set, after the import");
    assert.deepEqual(x.ops[0].body, { ends: keepEnds(wallNow(r)) }, "the read asks for the service's ends");
    const w = x.sets()[0];
    assert.deepEqual(byNames(w.body.cookies), byNames([MINE, MINE_SUB, PARENT, ELEVEN]), "only the hosts' cookies, none of the box");
    assert.equal(w.body.expires, keepEnd(wallNow(r)), "today's end");
    assert.deepEqual(x.stored(), byNames([MINE, MINE_SUB, PARENT, ELEVEN, STORED]), "persistent now");
    // The site sets a new session cookie; the release's stop reads (with the ends), keeps it in memory and writes it.
    x.jar.cookies.push(structuredClone(LATER));
    x.ops.length = 0;
    await r.reg.release(PK);
    assert.equal(x.k.chrome.running(), false, "release stopped it");
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set", "stop idle"], "the write before the Chrome's stop");
    assert.deepEqual(byNames(x.ops[1].body.cookies), byNames([MINE, MINE_SUB, PARENT, ELEVEN, LATER]), "the stop's write renews the written ones and adds the new one");
    assert.deepEqual(x.names(), byNames([MINE, MINE_SUB, PARENT, ELEVEN, LATER, STORED]), "on disk across the stop; the other session cookies went");
    assert.ok(r.logs.includes(`profile ${PK}: kept 4 session cookies in memory for its next start`), r.logs.join("\n"));
    // The start's set: the kept cookie of a host gets the end, and a kept cookie of another host or of the box is not set.
    x.ops.length = 0;
    const before = x.k.port.pushes().length;
    assert.equal(await r.reg.wake(PK), null);
    assert.deepEqual(x.ops.map((q) => [q.op, byNames(q.body.cookies ?? []), Object.hasOwn(q.body, "expires")]),
      [["session_cookies_set", [LATER.name], true], ["session_cookies_set", byNames([BOX_NAME, BOX_PREFIX]), false]], "the box's own as session cookies, no cookie of another host");
    assert.ok(x.ops.every((q) => q.pushes === before), "before the start's first set_scopes");
    assert.equal(x.of(LATER.name)!.session, false, "the start's set left the stored cookie persistent");
    assert.ok(r.logs.some((l) => l.startsWith(`profile ${PK}: wrote the 4 cookies that it keeps on disk, each with the end `) && l.endsWith("(after a send's import)")), r.logs.join("\n"));
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the renew: a cookie with an end of the service's form comes back in the read and gets today's end; one with a whole second or another fraction is not read; a write after midnight gives one day more", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    r.uses.set(PK, true);
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    const old = keepEnd(wallNow(r)) - 5 * DAY_S;
    x.jar.cookies = structuredClone([sc("made-up-old", "suno.example", { session: false, expires: old }), sc("made-up-whole", "suno.example", { session: false, expires: old - 0.5 }),
      sc("made-up-fraction", "suno.example", { session: false, expires: old + 0.123 })]);
    r.advance(DISK_KEEP_EVERY_MS);
    await r.reg.idleCheck();
    assert.deepEqual(x.sets().map((q) => byNames(q.body.cookies)), [["made-up-old"]], "only the cookie of the service's form is read and set");
    assert.equal(x.of("made-up-old")!.expires, keepEnd(wallNow(r)), "renewed to today's end");
    assert.equal(x.of("made-up-whole")!.expires, old - 0.5, "a site's own end stays");
    assert.equal(x.of("made-up-fraction")!.expires, old + 0.123);
    // Across a UTC day: the next write gives the next day's end, and its read still asks for yesterday's end.
    const yesterday = keepEnd(wallNow(r));
    r.advance(Date.parse("2026-12-06T00:00:01Z") - wallNow(r));
    await r.reg.idleCheck();
    assert.equal(x.sets().at(-1)!.body.expires, yesterday + DAY_S);
    assert.ok(x.ops.filter((q) => q.op === "session_cookies_read").at(-1)!.body.ends.includes(yesterday));
    assert.equal(x.of("made-up-old")!.expires, yesterday + DAY_S);
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("a repo profile writes too: every session cookie and every cookie of the service's form except the box's own (a name of box.cookie_names, the prefix agentwatch, a box host's cookie); its start's set gives the end to all but the box's own; the log holds no name or value", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, A, { repo: true });
    x.push();
    assert.equal(await r.reg.wake(A, { use: false }), null);
    const written = keepEnd(wallNow(r)) - 2 * DAY_S;
    await r.reg.of(A).sendImport(async () => {
      x.jar.cookies = structuredClone([MINE, OTHER, sc("made-up-written", "other.example", { session: false, expires: written }), STORED, BOX_NAME, BOX_PREFIX, BOX_HOST]);
    });
    const w = x.sets()[0];
    assert.deepEqual(byNames(w.body.cookies), byNames([MINE, OTHER, { name: "made-up-written" }]), "all hosts, the written one renewed, none of the box, no site's own persistent cookie");
    assert.equal(w.body.expires, keepEnd(wallNow(r)));
    x.jar.cookies.push(structuredClone(LATER));
    await r.reg.release(A);
    assert.deepEqual(x.stored(), byNames([MINE, OTHER, { name: "made-up-written" }, LATER, STORED]), "on disk across the stop; the box's session cookies went");
    // The start's set: the box's kept cookies as session cookies, the others with the end.
    x.ops.length = 0;
    assert.equal(await r.reg.wake(A), null);
    assert.deepEqual(x.ops.map((q) => [q.op, byNames(q.body.cookies ?? []), Object.hasOwn(q.body, "expires")]),
      [["session_cookies_set", [LATER.name], true], ["session_cookies_set", byNames([BOX_NAME, BOX_PREFIX, BOX_HOST]), false]]);
    noKeepCookieInLogs(r.logs);
    noKeepCookieInLogs(x.logged);
  } finally { await r.done(); }
});

test("no write without the receiver's cookies_keep, with no box known, for sign_in none or with no item: the memory keep only, and the start's set has no expires", async () => {
  for (const c of [{ feature: false }, { box: false }, { sign_in: "none" }, { gone: true }, { repo: true, feature: false }, { repo: true, box: false }] as const) {
    const r = rig();
    try {
      const key = "repo" in c ? A : PK;
      const x = keepJarFor(r, key, { ...("feature" in c ? { feature: false } : {}), ...("box" in c ? { box: false } : {}), ...("sign_in" in c ? { sign_in: c.sign_in } : {}), ...("repo" in c ? { repo: true } : {}) });
      if ("gone" in c) x.item.gone = true;
      r.uses.set(key, true);
      x.push();
      assert.equal(await r.reg.wake(key), null);
      await r.reg.of(key).sendImport(async () => { x.jar.cookies = structuredClone([MINE, OTHER]); });
      r.advance(DISK_KEEP_EVERY_MS);
      await r.reg.idleCheck();
      assert.equal(x.cookieOps().length, 0, `${JSON.stringify(c)}: no write after an import or at a turn`);
      await r.reg.stopAll("stop");
      assert.deepEqual(x.cookieOps().map((q) => [q.op, q.body]), [["session_cookies_read", {}]], "the stop's read for the memory keep only, with no ends");
      assert.deepEqual(x.stored(), [], "nothing on disk");
      assert.equal(await r.reg.wake(key), null);
      assert.ok(x.sets().every((q) => !Object.hasOwn(q.body, "expires")), "the start's set has no expires");
      noKeepCookieInLogs(r.logs);
    } finally { await r.done(); }
  }
});

test("the seed's copy is written at once, before the start's set_scopes, in a program's and in a repo profile", async () => {
  for (const repo of [false, true]) {
    const r = rig();
    try {
      const key = repo ? A : PK;
      const x = keepJarFor(r, key, { repo, sign_in: "seed", extra: {
        firstStart: () => true,
        beforeScopes: async () => { x.jar.cookies.push(structuredClone(MINE), structuredClone(BOX_NAME)); r.reg.of(key).setSeed({ state: "done", hosts: ["suno.example"] }); },
      } });
      x.push();
      assert.equal(await r.reg.wake(key), null);
      assert.deepEqual(x.sets().map((q) => [byNames(q.body.cookies), q.pushes]), [[[MINE.name], 0]], "before the first set_scopes, none of the box");
      assert.ok(r.logs.some((l) => l.startsWith(`profile ${key}: wrote the 1 cookies that it keeps on disk`) && l.endsWith("(after the seed's copy)")), r.logs.join("\n"));
    } finally { await r.done(); }
  }
});

test("the service's own stop: the writes of all profiles run first, together, before any Chrome stops, within 2 s (8 s with the Mac kit); the memory ends, and the stops come after", async () => {
  assert.deepEqual([DISK_KEEP_SHUTDOWN_MS, DISK_KEEP_SHUTDOWN_MS_MAC], [2_000, 8_000]);
  const r = rig();
  try {
    const x = keepJarFor(r, PK), y = keepJarFor(r, A, { repo: true });
    x.push(); y.push();
    assert.equal(await r.reg.wake(PK), null);
    assert.equal(await r.reg.wake(A), null);
    x.jar.cookies = structuredClone([MINE, OTHER]);
    y.jar.cookies = structuredClone([OTHER, BOX_NAME]);
    await r.reg.shutdown();
    const all = [...x.ops, ...y.ops];
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set", "stop shutdown"]);
    assert.deepEqual(y.ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set", "stop shutdown"]);
    const lastSet = Math.max(...all.filter((q) => q.op === "session_cookies_set").map((q) => q.seq!)), firstStop = Math.min(...all.filter((q) => q.op.startsWith("stop")).map((q) => q.seq!));
    assert.ok(lastSet < firstStop, "each write before any Chrome's stop");
    assert.deepEqual([x.stored(), y.stored()], [[MINE.name], [OTHER.name]], "on disk after the service's stop");
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
  // A set that never answers, or a lock that a write holds: the stop goes on at the bound.
  for (const [mac, bound] of [[false, DISK_KEEP_SHUTDOWN_MS], [true, DISK_KEEP_SHUTDOWN_MS_MAC]] as const) {
    const r2 = rig();
    try {
      const x = keepJarFor(r2, PK, { mac });
      x.push();
      assert.equal(await r2.reg.wake(PK), null);
      x.jar.cookies = structuredClone([MINE]);
      x.recv.hang = "session_cookies_set";
      const t0 = r2.now();
      await r2.reg.shutdown();
      assert.equal(x.k.chrome.running(), false, "the Chrome stopped");
      assert.ok(x.ops.find((q) => q.op === "stop shutdown")!.at - t0 <= bound + 100, `${mac ? "Mac" : "Linux"}: the stop within ${bound} ms`);
      assert.ok(x.sets()[0].wait <= bound, `the set's own bound: ${x.sets()[0].wait}`);
      assert.ok(r2.logs.some((l) => l.startsWith(`profile ${PK}: its cookies were not written to disk before the service stops (the set: no answer in`)), r2.logs.join("\n"));
    } finally { await r2.done(); }
  }
});

test("every 10 minutes while its Chrome runs and its link is up the write runs; a write that fails logs a fixed reason and waits for its next turn; no turn while the link is down; a turn that comes during a start's set waits for that start", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    r.uses.set(PK, true);
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    x.jar.cookies = structuredClone([MINE, OTHER]);
    r.advance(DISK_KEEP_EVERY_MS - 1_000);
    await r.reg.idleCheck();
    assert.equal(x.cookieOps().length, 0, "no write before its turn");
    r.advance(1_000);
    await r.reg.idleCheck();
    assert.deepEqual(x.cookieOps().map((q) => q.op), ["session_cookies_read", "session_cookies_set"], "the turn's write");
    assert.equal(DISK_KEEP_EVERY_MS, 600_000);
    x.jar.cookies.push(structuredClone(LATER));
    x.recv.fail = "session_cookies_read";
    x.ops.length = 0;
    r.advance(DISK_KEEP_EVERY_MS);
    await r.reg.idleCheck();
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_read"]);
    assert.ok(r.logs.includes(`profile ${PK}: its cookies were not written to disk at its 10 min turn (the read: an error (ReceiverError)); the next write tries again`), r.logs.join("\n"));
    x.recv.fail = null;
    r.advance(60_000);
    await r.reg.idleCheck();
    assert.equal(x.ops.length, 1, "it waits for the next turn");
    r.advance(DISK_KEEP_EVERY_MS - 60_000);
    await r.reg.idleCheck();
    assert.ok(byNames(x.sets()[0].body.cookies).includes(LATER.name), "the next turn writes");
    x.ops.length = 0;
    r.advance(DISK_KEEP_EVERY_MS);
    x.k.port.drop();
    await r.reg.idleCheck();
    assert.equal(x.ops.length, 0, "no write while the link is down");
    // A stop, then a start whose set of the kept cookies hangs: a turn that comes meanwhile writes nothing.
    x.k.port.hello([...x.k.chrome.hello!]);
    x.jar.cookies.push(structuredClone(MINE_SUB));
    await r.reg.stopAll("stop");
    x.ops.length = 0;
    x.recv.hang = "session_cookies_set";
    const waking = r.reg.wake(PK);
    for (let i = 0; i < 50 && x.ops.length === 0; i++) await settle();
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_set"], "the start's set runs");
    await r.reg.idleCheck();
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_set"], "no turn during the start's set");
    x.recv.hang = null;
    assert.equal(await waking, null);
    r.advance(DISK_KEEP_EVERY_MS);
    await r.reg.idleCheck();
    assert.equal(x.ops.filter((q) => q.op === "session_cookies_read").length, 1, "the turn after the start");
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the end of a program: an item that a set_sessions leaves out while its Chrome runs gives one write, with the last item's hosts, before the stop", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    x.jar.cookies = structuredClone([MINE, OTHER]);
    x.item.gone = true;
    r.reg.of(PK).push([]);
    await r.reg.of(PK).stopFor("program");
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set", "stop program"]);
    assert.deepEqual(byNames(x.sets()[0].body.cookies), [MINE.name]);
    assert.deepEqual(x.stored(), [MINE.name]);
  } finally { await r.done(); }
});

test("one lock: a set_sessions that drops a host during a write's read leaves that host's cookies out of the set and then removes them; an import during a turn's read waits, so the turn's set never writes over the import", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    x.files.hosts = [...HOSTS];
    r.uses.set(PK, true);
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    x.jar.cookies = structuredClone([MINE, ELEVEN]);
    x.recv.slow = { op: "session_cookies_read", ms: 500 };
    r.advance(DISK_KEEP_EVERY_MS);
    r.after(100, () => { x.item.hosts = ["suno.example", "app.labs.example"]; x.push(); });
    await r.reg.idleCheck();
    await settled();
    assert.deepEqual(x.cookieOps().map((q) => q.op), ["session_cookies_read", "session_cookies_set", "cookies_remove"], "the removal waits for the write");
    assert.deepEqual(byNames(x.sets()[0].body.cookies), [MINE.name], "the dropped host's cookie is not set");
    assert.deepEqual(x.names(), [MINE.name], "and the removal took it");
    // An import that comes while a turn's read runs waits for the turn's set.
    x.ops.length = 0;
    x.jar.cookies = structuredClone([{ ...MINE, value: "made-up-keep-sid-value-old" }]);
    const imp: Promise<void>[] = [];
    r.advance(DISK_KEEP_EVERY_MS);
    r.after(100, () => { imp.push(r.reg.of(PK).sendImport(async () => { x.ops.push({ op: "import", body: null, wait: 0, pushes: 0, at: r.now() }); x.jar.cookies = structuredClone([MINE]); })); });
    await r.reg.idleCheck();
    assert.equal(imp.length, 1, "the import came during the turn");
    await imp[0];
    assert.deepEqual(x.ops.map((q) => q.op), ["session_cookies_read", "session_cookies_set", "import", "session_cookies_read", "session_cookies_set"]);
    assert.equal(x.of(MINE.name)!.value, MINE.value, "the import's value is on disk");
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the hosts that leave a program: while the Chrome runs a set_sessions with fewer hosts sends cookies_remove with the dropped hosts and the item's hosts as keep, the set in memory drops them, and only then program-hosts.json takes the item's hosts", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK, { hosts: ["suno.example", "studio.suno.example", "app.labs.example", "eleven.example"] });
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    assert.deepEqual(x.files.hosts, ["suno.example", "studio.suno.example", "app.labs.example", "eleven.example"], "a missing file: no hosts, none dropped");
    x.jar.cookies = structuredClone([MINE, MINE_SUB, PARENT, ELEVEN, sc("made-up-keep-eleven-sub", ".a.eleven.example", { session: false, expires: 2_000_000_000 }), OTHER]);
    // studio.suno.example is under suno.example: no dropped host. app.labs.example and eleven.example go; suno stays as keep.
    x.item.hosts = ["suno.example"];
    x.push();
    await settled();
    const rm = x.ops.filter((q) => q.op === "cookies_remove");
    assert.deepEqual(rm.map((q) => q.body), [{ hosts: ["app.labs.example", "eleven.example"], keep: ["suno.example"] }]);
    assert.deepEqual(x.names(), byNames([MINE, MINE_SUB, OTHER]), "the dropped hosts' cookies and the parent domain's went, session or persistent");
    assert.deepEqual(x.files.hosts, ["suno.example"]);
    assert.ok(r.logs.includes(`profile ${PK}: removed 3 cookies of 2 host(s) that left the program`), r.logs.join("\n"));
    // The set in memory: a stop keeps the session cookies, and a removal drops those of a host that leaves.
    await r.reg.stopAll("stop");
    x.item.hosts = ["studio.suno.example"];
    x.push();
    x.ops.length = 0;
    assert.equal(await r.reg.wake(PK), null);
    assert.deepEqual(x.sets().map((q) => byNames(q.body.cookies)), [[MINE_SUB.name]], "the start sets no kept cookie of a host that left");
    assert.deepEqual(x.ops.filter((q) => q.op === "cookies_remove").at(-1)!.body, { hosts: ["suno.example"], keep: ["studio.suno.example"] });
    const writes = x.files.writes;
    x.push();
    await settled();
    assert.equal(x.files.writes, writes, "the same hosts again: no write");
    noKeepCookieInLogs(r.logs);
  } finally { await r.done(); }
});

test("the hosts that leave a program: an item whose sign_in is none has no hosts, so each host of the file goes and the file then holds []; a removal with failed above 0 keeps the file", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    x.files.hosts = [...HOSTS];
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    x.jar.cookies = structuredClone([MINE, ELEVEN]);
    x.recv.removeFailed = 1;
    x.item.hosts = ["suno.example"];
    x.push();
    await settled();
    assert.deepEqual(x.files.hosts, HOSTS, "failed above 0: the file stays");
    assert.ok(r.logs.includes(`profile ${PK}: removed 0 cookies of 2 host(s) that left the program, and 1 could not be removed; program-hosts.json stays, and the next set_sessions or start tries again`), r.logs.join("\n"));
    x.recv.removeFailed = 0;
    x.item.sign_in = "none";
    x.push();
    await settled();
    assert.deepEqual(x.ops.filter((q) => q.op === "cookies_remove").at(-1)!.body, { hosts: HOSTS, keep: [] });
    assert.deepEqual(x.files.hosts, []);
    assert.deepEqual(x.names(), [], "no cookie of the program's hosts stays");
  } finally { await r.done(); }
});

test("the hosts that leave a program: with the Chrome stopped the removal waits for its next start (after the hello, before its set_scopes), also after a restart of the service, whose file holds them; a removal that fails leaves the file; a stop during a start's removal goes on at once", async () => {
  const jar = new FakeJar();
  const disk = { hosts: null as string[] | null, writes: 0 };
  const file: ProgramHostsFile = { read: () => ({ hosts: [...(disk.hosts ?? [])] }), write: (h) => { disk.hosts = [...h]; disk.writes++; } };
  const r = rig();
  try {
    const x = keepJarFor(r, PK, { jar, file });
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    assert.deepEqual(disk.hosts, HOSTS);
    jar.cookies = structuredClone([MINE, ELEVEN]);
    await r.reg.stopAll("stop");
    assert.deepEqual(x.stored(), byNames([MINE, ELEVEN]), "the stop's write");
    x.item.hosts = ["suno.example", "app.labs.example"];
    x.push();
    await settled();
    assert.equal(x.ops.filter((q) => q.op === "cookies_remove").length, 0, "nothing while the Chrome is stopped");
    assert.deepEqual(disk.hosts, HOSTS);
  } finally { await r.done(); }
  // A restart of the service: a new registry, the same disk (the persistent cookies and the file).
  const r2 = rig();
  try {
    const y = keepJarFor(r2, PK, { jar, file, hosts: ["suno.example", "app.labs.example"] });
    y.push();
    y.recv.fail = "cookies_remove";
    assert.equal(await r2.reg.wake(PK), null, "a removal that fails is no failed start");
    assert.deepEqual(y.ops.filter((q) => q.op === "cookies_remove").map((q) => [q.body, q.pushes]), [[{ hosts: ["eleven.example"], keep: ["suno.example", "app.labs.example"] }, 0]], "after the hello, before the first set_scopes");
    assert.deepEqual(disk.hosts, HOSTS, "no answer: the file stays");
    assert.ok(r2.logs.includes(`profile ${PK}: the cookies of 1 host(s) that left the program were not removed (an error (ReceiverError)); program-hosts.json stays, and the next set_sessions or start tries again`), r2.logs.join("\n"));
    // A stop during the next start's removal: the removal stops waiting, and the stop goes on at once.
    y.recv.fail = null;
    await r2.reg.stopAll("stop");
    y.recv.hang = "cookies_remove";
    const waking = r2.reg.wake(PK);
    for (let i = 0; i < 50 && y.ops.filter((q) => q.op === "cookies_remove").length < 2; i++) await settle();
    const t0 = r2.now();
    await r2.reg.stopAll("stop");
    assert.equal(await waking, null);
    assert.ok(r2.now() - t0 < 2_000, `the stop did not wait for the removal's 15 s: ${r2.now() - t0}`);
    assert.equal(y.k.chrome.running(), false);
    assert.deepEqual(disk.hosts, HOSTS, "the file stays");
    y.recv.hang = null;
    assert.equal(await r2.reg.wake(PK), null);
    assert.deepEqual(y.names(), [MINE.name], "the next start removed the dropped host's stored cookie");
    assert.deepEqual(disk.hosts, ["suno.example", "app.labs.example"], "after the answer");
    noKeepCookieInLogs(r2.logs);
  } finally { await r2.done(); }
});

test("the hosts that leave a program: a program-hosts.json that cannot be read removes nothing and gets the item's hosts; a closed profile's waiting removal does nothing; the file's write never makes the profile's folder", async () => {
  const r = rig();
  try {
    const x = keepJarFor(r, PK);
    x.files.hosts = [...HOSTS];
    x.push();
    assert.equal(await r.reg.wake(PK), null);
    x.jar.cookies = structuredClone([MINE, ELEVEN]);
    x.files.bad = "EACCES";
    x.item.hosts = ["suno.example"];
    x.push();
    await settled();
    assert.equal(x.ops.filter((q) => q.op === "cookies_remove").length, 0, "nothing removed");
    assert.deepEqual(x.files.hosts, ["suno.example"], "the file gets the item's hosts");
    assert.ok(r.logs.includes(`profile ${PK}: its program-hosts.json cannot be read (EACCES); no cookie is removed, and the file gets the item's hosts`), r.logs.join("\n"));
    assert.deepEqual(x.names(), byNames([MINE, ELEVEN]), "the old host's cookie stays (it ends within 31 days)");
    // A removal that waits behind a send's import when the profile closes (program_remove's end of the part) does nothing.
    let release!: () => void;
    const held = r.reg.of(PK).sendImport(() => new Promise<void>((res) => { release = res; }));
    x.item.hosts = ["eleven.example"];
    x.push();
    const writes = x.files.writes;
    await r.reg.forget(PK);
    release();
    await held;
    await settled();
    assert.equal(x.ops.filter((q) => q.op === "cookies_remove").length, 0, "the closed profile's waiting removal did nothing");
    assert.equal(x.files.writes, writes);
  } finally { await r.done(); }
  const dir = join(tempDir("program-hosts-gone-"), "profiles", PK);
  assert.throws(() => programHostsFile(dir).write(["suno.example"]), (e: NodeJS.ErrnoException) => e.code === "ENOENT");
  assert.throws(() => statSync(dir), "no folder made");
});

test("program-hosts.json: mode 0600, the hosts only; a missing file is no hosts, and a damaged file or one of another form cannot be read", () => {
  const dir = tempDir("program-hosts-");
  const f = programHostsFile(dir);
  assert.deepEqual(f.read(), { hosts: [] }, "a missing file");
  f.write(["suno.example", "eleven.example"]);
  const path = join(dir, PROGRAM_HOSTS_FILE);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { hosts: ["suno.example", "eleven.example"] });
  assert.deepEqual(f.read(), { hosts: ["suno.example", "eleven.example"] });
  for (const bad of ["{", "[]", "{\"hosts\":\"suno.example\"}", "{\"hosts\":[1]}", "{\"hosts\":[\"Suno.Example\"]}"]) {
    writeFileSync(path, bad);
    assert.ok("error" in f.read(), bad);
  }
});

test("the set's two requests (the cookies with an end, and the others): each runs also when the other fails; a failure is logged with a fixed reason and its cookies count as not set; when each fails the set fails", async () => {
  const sent: any[] = [], logged: string[] = [];
  let refuse = "expires";
  const port: SessionCookiePort = {
    features: () => new Set([SESSION_COOKIES_FEATURE, COOKIES_KEEP_FEATURE]),
    request: async (op, body) => {
      sent.push(structuredClone(body));
      if (refuse === "both" || (refuse === "expires" && Object.hasOwn(body, "expires"))) throw new ReceiverError("refused", `bad request ${MINE.name}`);
      return { set: (body.cookies as unknown[]).length, failed: 0 };
    },
  };
  const calls = sessionCookieCalls(() => null, () => port, true, (l) => logged.push(l));
  const keep = { expires: keepEnd(Date.now()), covers: (c: { name: string }) => c.name === MINE.name };
  assert.deepEqual(await calls.set([MINE, OTHER], 5_000, keep), { set: 1, failed: 1 });
  assert.deepEqual(sent.map((b) => [byNames(b.cookies), Object.hasOwn(b, "expires")]), [[[MINE.name], true], [[OTHER.name], false]], "the second request ran");
  assert.deepEqual(logged, ["a session_cookies_set of 1 cookies with an end failed (an error (ReceiverError)); its cookies count as not set"]);
  refuse = "both";
  await assert.rejects(calls.set([MINE, OTHER], 5_000, keep), ReceiverError);
  noKeepCookieInLogs(logged);
});

test("the read's ends are each at least 60 s ahead: a write in the last minute of a UTC day leaves out the end that comes at midnight", () => {
  assert.equal(DISK_KEEP_ENDS_LEAD_S, 60);
  const early = Date.parse("2026-12-05T23:58:59Z"), late = Date.parse("2026-12-05T23:59:30Z");
  assert.equal(keepEnds(early).length, 31);
  const ends = keepEnds(late);
  assert.equal(ends.length, 30, "the end at midnight is 30.5 s ahead");
  assert.ok(!ends.includes(Date.parse("2026-12-06T00:00:00Z") / 1000 + 0.5));
  assert.ok(ends.every((e) => e >= late / 1000 + DISK_KEEP_ENDS_LEAD_S));
});

test("the write after a send's import never fails the send: its exception is logged with a fixed reason and the import's answer stands; a write that throws before a stop does not keep the Chrome from its stop", async () => {
  const r = rig();
  let boom = false;
  try {
    const x = keepJarFor(r, A, { repo: true, extra: { boxCookie: () => (c: { name: string }) => { if (boom) throw new Error(`boom ${MINE.name}=${MINE.value} ${c.name}`); return false; } } });
    x.push();
    assert.equal(await r.reg.wake(A, { use: false }), null);
    boom = true;
    const answer = await r.reg.of(A).sendImport(async () => { x.jar.cookies = structuredClone([MINE]); return { counts: { cookies_set: 1 } }; });
    assert.deepEqual(answer, { counts: { cookies_set: 1 } }, "the send's answer stands");
    assert.ok(r.logs.includes(`profile ${A}: its cookies were not written to disk after a send's import (an error (Error)); the next write tries again`), r.logs.join("\n"));
    await r.reg.release(A);
    assert.equal(x.k.chrome.running(), false, "the Chrome stopped");
    assert.ok(r.logs.includes(`profile ${A}: its cookies were not written to disk before its Chrome stops (an error (Error)); the next write tries again`), r.logs.join("\n"));
    noKeepCookieInLogs(r.logs);
  } finally { boom = false; await r.done(); }
});

test("the write at the service's own stop catches its own failure: the step logs it with a fixed reason, shutdownWrite does not reject, and no rejection goes unhandled", async () => {
  const unhandled: unknown[] = [];
  const on = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", on);
  const r = rig();
  try {
    const x = keepJarFor(r, A, { repo: true, extra: { boxCookie: () => () => { throw new Error(`boom ${MINE.name}=${MINE.value}`); } } });
    x.push();
    assert.equal(await r.reg.wake(A), null);
    x.jar.cookies = structuredClone([MINE]);
    // The read answers within the bound, and the set's step then throws.
    x.recv.slow = { op: "session_cookies_read", ms: DISK_KEEP_SHUTDOWN_MS - 100 };
    let threw = false;
    await r.reg.of(A).shutdownWrite().catch(() => { threw = true; });
    await settled(50);
    assert.equal(threw, false, "shutdownWrite does not reject");
    assert.deepEqual(unhandled, [], "no unhandled rejection");
    assert.ok(r.logs.includes(`profile ${A}: its cookies were not written to disk before the service stops (an error (Error)); the next write tries again`), r.logs.join("\n"));
    noKeepCookieInLogs(r.logs);
  } finally { process.off("unhandledRejection", on); await r.done(); }
});

test("a refused start whose object held addresses: the operator's note names the address rules after the reason; the agent's answer stays; with no addresses no such sentence", async () => {
  const { SCOPES_ADDRESSES_TEXT } = await import("../src/service/stage1c.ts");
  const r = rig();
  try {
    r.kit(A).chrome.hello = ["scopes", "bridge", RECEIVER_REPO_SCOPES, "addresses"];
    r.kit(A).port.refusedCount = 1;
    r.reg.of(A).push([{ scope: "a1", roots: [], addresses: ["10.0.1.1"] }]);
    assert.equal(await r.reg.wake(A), useFailed(PROFILE_TEXT.refused(1)), "the agent's answer as it is");
    assert.ok(Object.hasOwn(r.kit(A).port.pushes().at(-1), "addresses"), "the refused object held addresses");
    assert.deepEqual(r.reg.notes(), [`${PROFILE_TEXT.operatorFailed(A, PROFILE_TEXT.refused(1))} ${SCOPES_ADDRESSES_TEXT}`]);
    r.kit(B).port.refusedCount = 1;
    r.reg.of(B).push([{ scope: "b1", roots: [] }]);
    assert.equal(await r.reg.wake(B), useFailed(PROFILE_TEXT.refused(1)));
    assert.deepEqual(r.reg.notes().filter((n) => n.includes(B)), [PROFILE_TEXT.operatorFailed(B, PROFILE_TEXT.refused(1))], "no addresses: no sentence");
  } finally { await r.done(); }
});
