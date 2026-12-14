// Triggered jobs (contract C13, docs/contracts/C13.md): the job store's modes and its macOS seam, the purge, the restart
// rule, the key check, the runs of the queue (test.sample-pdf, a kind with no script, the browser's one start, the
// limits of a job and of its file), the service with no --triggered-jobs, and the carrier's route to the jobs path. Each
// store is in a temp state folder; no test starts a browser or opens a site.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, lutimesSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { request } from "node:http";
import { connect } from "node:net";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { startFake } from "../src/service/fake.ts";
import { daemonClient, DAEMON_HELLO } from "./fake-daemon.ts";
import { NOT_FOUND, startRelay } from "../src/relay/endpoint.ts";
import { checkRequest, JOBS_OPS } from "../src/service/control.ts";
import { END_GRACE_MS, INCOGNITO_RETRY_MS, JobEngine, newJobId, STORE_CLOSED, WINDOW_RETRY_MS, type EngineOptions } from "../src/service/jobs/engine.ts";
import { jobsAnswer } from "../src/service/jobs/http.ts";
import { kindRegistry, SAMPLE_PDF, type JobScript } from "../src/service/jobs/kinds.ts";
import type { JobPages, WindowOutcome } from "../src/service/jobs/page.ts";
import { carrierRequests, JobsPart, openJobsPart } from "../src/service/jobs/part.ts";
import { seedJobs, type SeedState } from "../src/service/jobs/seed.ts";
import { JobStore, jobsFolderOf, macTimeMachine, NEVER_INDEX, type TimeMachine } from "../src/service/jobs/store.ts";
import { incognitoText, INCOGNITO_STEPS, JOB_WINDOW_TEXTS, LIMITS } from "../src/service/jobs/vocab.ts";
import { NotOwnerAtStart, Stage1a, startService } from "../src/service/service.ts";
import { serviceFeatures } from "../src/service/main.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";
import { CDPConnection } from "../src/cdp.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { FIRST_USE_TEXT, RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_PROGRAMS_TEXT } from "../src/service/profiles/registry.ts";
import { HISTORY_FILE } from "../src/service/unit/unit.ts";
import { sessionsMark } from "../src/service/unit/sessions.ts";
import { FakeReceiver, raw, until } from "./fake-bridge.ts";
import { FETCH_FEATURE } from "../src/service/fetch/page-fetch.ts";
import { JOB_FEATURE } from "../src/service/jobs/tabs.ts";
import { JOB_LINK_DOWN } from "../src/service/stage1c.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/jobs.json", import.meta.url), "utf8"));
const [PROD, STAGING] = [V.testKeys[0], V.testKeys[1]];
const LI = "linkedin.profile-pdf", TS = "test.sample-pdf";
const T0 = Date.parse("2026-12-03T15:00:00Z");
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const EXCLUDED: TimeMachine = { isExcluded: async () => true, addExclusion: async () => {} };
const LINK = "https://www.linkedin.com/in/example-person-1a2b3c";

/** A state with both test callers, both kinds on and not paused, fresh gates, and `jobs`. */
const state = (now: number, jobs: SeedState["jobs"] = []): SeedState => ({
  now: iso(now), enabled: true, hold: false,
  callers: [
    { caller_id: PROD.caller_id, fingerprint: PROD.fingerprint, job_kinds: [LI] },
    { caller_id: STAGING.caller_id, fingerprint: STAGING.fingerprint, job_kinds: [LI, TS] },
  ],
  kinds: [{ job_kind: LI, on: true, paused: null }, { job_kind: TS, on: true, paused: null }],
  gates: { quiet_until: null, battery: false, at: iso(now) }, jobs, newJobIds: [],
});

/** An engine on a temp store with a clock and waits that the test moves. */
async function world(o: { flag?: boolean; dir?: string; seed?: SeedState | null; engine?: Partial<EngineOptions>; tm?: TimeMachine | null } = {}) {
  const dir = o.dir ?? tempDir("tjobs-unit-");
  const logs: string[] = [], events: any[] = [];
  const log = (l: string) => logs.push(l);
  const clock = { now: T0 };
  const waits = new Set<{ until: number; done: () => void }>();
  const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    const w = { until: clock.now + ms, done: () => { waits.delete(w); resolve(); } };
    waits.add(w);
    signal.addEventListener("abort", () => { waits.delete(w); reject(new Error("aborted")); }, { once: true });
  });
  const store = await JobStore.open({ stateFolder: dir, create: o.flag !== false, timeMachine: o.tm === undefined ? EXCLUDED : o.tm, log });
  const engine = new JobEngine({ store: store ?? { failed: "no store", excluded: null }, flag: o.flag !== false, log, clock: () => clock.now, sleep, connected: () => true, ...o.engine });
  engine.attach((ev) => events.push(ev));
  if (o.seed !== null && engine.storeOpen && o.flag !== false) seedJobs(engine, o.seed ?? state(T0));
  const advance = async (ms: number) => {
    clock.now += ms;
    for (const w of [...waits]) if (w.until <= clock.now) w.done();
    await flush();
  };
  const call = (method: string, path: string, key: string | null, body?: unknown) => {
    const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    const raw = ["Host", "localhost", ...(key ? ["Authorization", `Bearer ${key}`] : []), ...(body !== undefined ? ["Content-Type", "application/json"] : [])];
    const a = jobsAnswer(engine, { method, target: path, rawHeaders: raw, body: bytes, tooLarge: false });
    const json = a.headers["Content-Type"] === "application/json" ? JSON.parse(a.body.toString()) : null;
    return { ...a, json };
  };
  const submit = (key: string, kind: string, ref: string, params: Record<string, unknown> = { url: LINK }) => call("POST", "/jobs/v1/jobs", key, { kind, params, client_ref: ref });
  const op = (o: Record<string, unknown>) => engine.op({ t: "req", id: "x", by: { kind: "operator", user: "ann", via: "web" }, ...o } as never);
  return { dir, logs, events, clock, engine, store, advance, call, submit, op, close: () => { engine.stop(); if (!o.dir) rmSync(dir, { recursive: true, force: true }); } };
}
const recOf = (w: { engine: JobEngine }, id: string) => w.engine.storeForSeed!.records.get(id)!;
const modeOf = (p: string) => statSync(p).mode & 0o7777;

// ------------------------------------------------------------------ the store's modes and the macOS seam

test("the store: <state>/jobs.noindex with mode 0700, the empty Spotlight marker, and each file of mode 0600 from its creation", async () => {
  const w = await world();
  try {
    const folder = jobsFolderOf(w.dir);
    assert.equal(modeOf(folder), 0o700);
    assert.equal(statSync(join(folder, NEVER_INDEX)).size, 0, "the marker is empty");
    const a = w.submit(STAGING.key, TS, "s-1");
    assert.equal(a.status, 202);
    await flush();
    await w.advance(5000);
    assert.equal(recOf(w, a.json.job_id).state, "done");
    const names = readdirSync(folder);
    assert.ok(names.includes(`${a.json.job_id}.pdf`) && names.includes(`${a.json.job_id}.json`) && names.includes("approvals.json") && names.includes("store.key"), names.join(" "));
    for (const n of names) assert.equal(modeOf(join(folder, n)), 0o600, `${n} has mode 0600`);
    assert.ok(!names.some((n) => n.startsWith(".tmp-")), "no temp file stays");
  } finally { w.close(); }
});

test("the store fails closed for a folder of another mode, a link, or an exclusion that cannot be added or read; the jobs path answers 503 and jobs_get says failed closed", async () => {
  const cases: [string, (dir: string) => void, TimeMachine | null, RegExp][] = [
    ["another mode", (d) => { mkdirSync(jobsFolderOf(d), { mode: 0o755 }); chmodSync(jobsFolderOf(d), 0o755); }, null, /has the mode 755, not 700/],
    ["a link", (d) => { mkdirSync(join(d, "elsewhere"), { mode: 0o700 }); symlinkSync(join(d, "elsewhere"), jobsFolderOf(d)); }, null, /is a link/],
    ["an exclusion that cannot be added", () => {}, { isExcluded: async () => false, addExclusion: async () => { throw new Error("tmutil addexclusion failed (1)"); } }, /exclusion cannot be added/],
    ["an exclusion that cannot be read", (d) => { mkdirSync(jobsFolderOf(d), { mode: 0o700 }); }, { isExcluded: async () => { throw new Error("tmutil isexcluded failed (1)"); }, addExclusion: async () => {} }, /cannot be read or added/],
  ];
  for (const [what, make, tm, reason] of cases) {
    const dir = tempDir("tjobs-closed-");
    make(dir);
    const w = await world({ dir, tm, seed: null });
    try {
      assert.ok(!w.engine.storeOpen, what);
      const read: any = w.op({ op: "jobs_get" });
      assert.equal(read.data.state, "failed closed", what);
      assert.match(read.data.operator_text, reason, what);
      assert.equal(read.data.store.excluded, tm ? false : null, `${what}: the exclusion`);
      assert.deepEqual(w.op({ op: "jobs_kinds", enabled: true, kinds: [] }), { error: STORE_CLOSED }, what);
      assert.deepEqual(w.op({ op: "jobs_callers", callers: [] }), { error: STORE_CLOSED }, what);
      assert.ok("data" in w.op({ op: "jobs_gates", gates: { quiet_until: null, battery: false } }), `${what}: the gates need no store`);
      const a = w.call("GET", "/jobs/v1/kinds", PROD.key);
      assert.equal(a.status, 503, `${what}: the jobs path`);
      assert.equal(a.headers["Retry-After"], "30");
    } finally { w.close(); rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a state folder that the service cannot read keeps the store closed, also with no flag: the service's start goes on", async () => {
  const dir = tempDir("tjobs-locked-");
  const state = join(dir, "state");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o000);
  try {
    const s = await JobStore.open({ stateFolder: state, create: false, timeMachine: null, log: () => {} });
    assert.ok(s && "failed" in s && /cannot be read \(EACCES\)/.test(s.failed), JSON.stringify(s));
    const part = await openJobsPart({ stateFolder: state, flag: false, timeMachine: null, log: () => {} });
    assert.ok(part && !part.engine!.storeOpen && part.features().length === 0);
    part.stop();
  } finally { chmodSync(state, 0o700); rmSync(dir, { recursive: true, force: true }); }
});

test("the macOS seam: tmutil's sticky exclusion with no -p at the folder's creation, its check at each start (again when it is gone), and on Linux no tmutil (excluded null)", async () => {
  const dir = tempDir("tjobs-tm-");
  const bin = join(dir, "bin"), calls = join(dir, "calls.txt"), state = join(dir, "excluded");
  mkdirSync(bin);
  writeFileSync(join(bin, "tmutil"), `#!/bin/sh\necho "$@" >> ${calls}\nif [ "$1" = addexclusion ]; then touch ${state}; exit 0; fi\nif [ -f ${state} ]; then echo "[Excluded]    $2"; else echo "[Included]    $2"; fi\n`, { mode: 0o700 });
  const tm = macTimeMachine(join(bin, "tmutil"));
  try {
    const s1 = await JobStore.open({ stateFolder: join(dir, "state"), create: true, timeMachine: tm, log: () => {} });
    assert.ok(s1 && !("failed" in s1) && s1.excluded === true);
    const folder = jobsFolderOf(join(dir, "state"));
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [`addexclusion ${folder}`, `isexcluded ${folder}`], "addexclusion with no -p, then the check");
    rmSync(state);
    const s2 = await JobStore.open({ stateFolder: join(dir, "state"), create: true, timeMachine: tm, log: () => {} });
    assert.ok(s2 && !("failed" in s2) && s2.excluded === true, "a lost exclusion is added again at the start");
    assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n").slice(2), [`isexcluded ${folder}`, `addexclusion ${folder}`, `isexcluded ${folder}`]);
    const gone = await JobStore.open({ stateFolder: join(dir, "state"), create: true, timeMachine: macTimeMachine(join(dir, "no-such-tmutil")), log: () => {} });
    assert.ok(gone && "failed" in gone && gone.excluded === false, "no tmutil keeps the store closed");
    const linux = await openJobsPart({ stateFolder: join(dir, "linux"), flag: true, timeMachine: null, log: () => {} });
    try { assert.equal((linux!.engine!.op({ t: "req", id: "g", op: "jobs_get", by: { kind: "daemon", user: "ann", via: "daemon" } }) as any).data.store.excluded, null); }
    finally { linux!.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the store at its open: a record that cannot be read is skipped (its log line names only the job id), a result file that no record holds and a temp file of a stopped write go, and approvals that cannot be read keep the store closed", async () => {
  const dir = tempDir("tjobs-open-");
  try {
    const w = await world({ dir });
    const a = w.submit(STAGING.key, TS, "o-1");
    await flush();
    await w.advance(5000);
    w.close();
    const folder = jobsFolderOf(dir);
    const bad = "tj_bbbbbbbbbbbbbbbbbbbbbbbbbq", orphan = "tj_cccccccccccccccccccccccccq";
    writeFileSync(join(folder, `${bad}.json`), JSON.stringify({ v: 1, job_id: bad, state: "queued", params: { url: LINK } }), { mode: 0o600 });
    writeFileSync(join(folder, `${orphan}.pdf`), SAMPLE_PDF, { mode: 0o600 });
    writeFileSync(join(folder, ".tmp-0123456789abcdef"), "{}", { mode: 0o600 });
    const logs: string[] = [];
    const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
    assert.ok(store && !("failed" in store));
    assert.deepEqual([...store.records.keys()], [a.json.job_id]);
    assert.deepEqual(logs, [`jobs: the record of the job ${bad} cannot be read, so the store skips it`]);
    assert.ok(!existsSync(join(folder, `${orphan}.pdf`)) && !existsSync(join(folder, ".tmp-0123456789abcdef")));
    assert.ok(existsSync(join(folder, `${a.json.job_id}.pdf`)), "a ready result stays");
    writeFileSync(join(folder, "approvals.json"), JSON.stringify({ v: 1, enabled: true, hold: false, kinds: [], pauses: {}, callers: [{ caller_id: PROD.caller_id, fingerprint: "abc", job_kinds: [] }] }));
    const closed = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: () => {} });
    assert.ok(closed && "failed" in closed && /approvals file is not valid/.test(closed.failed));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the purge and the restart rule

test("the purge: a record whose purge_at passed goes with its file; a delete that fails leaves the record with the result state purged until the next purge", async () => {
  const w = await world();
  try {
    const a = w.submit(STAGING.key, TS, "p-1");
    await flush();
    await w.advance(5000);
    const id = a.json.job_id, folder = jobsFolderOf(w.dir);
    assert.ok(existsSync(join(folder, `${id}.pdf`)));
    const purgeAt = Date.parse(recOf(w, id).purge_at!);
    assert.equal(purgeAt - Date.parse(recOf(w, id).ended_at!), 2_592_000_000, "30 days");
    w.clock.now = purgeAt;
    chmodSync(folder, 0o500);
    try {
      assert.equal(w.call("GET", `/jobs/v1/jobs/${id}`, STAGING.key).json.result.state, "purged", "the record stays, purged");
    } finally { chmodSync(folder, 0o700); }
    const gone = w.call("GET", `/jobs/v1/jobs/${id}`, STAGING.key);
    assert.equal(gone.status, 404);
    assert.equal(gone.json.error.code, "unknown_job");
    assert.ok(!existsSync(join(folder, `${id}.pdf`)) && !existsSync(join(folder, `${id}.json`)), "no file and no record");
    assert.equal(w.submit(STAGING.key, TS, "p-1").status, 202, "its client_ref is free again");
  } finally { w.close(); }
});

test("the restart rule: a running job ends failed with browser_error at the next start; with no --triggered-jobs each queued job ends cancelled with kind_off, and the purge still runs", async () => {
  const dir = tempDir("tjobs-restart-");
  try {
    const w = await world({ dir, engine: { kinds: kindRegistry({ [TS]: async () => new Promise(() => {}) }) } });
    // Each submit a second later: the queue's order is by created_at, then by the (random) job_id.
    const old = w.submit(STAGING.key, LI, "r-3");
    await flush();
    w.clock.now += 1000;
    const run = w.submit(STAGING.key, TS, "r-1");
    w.clock.now += 1000;
    const wait = w.submit(STAGING.key, TS, "r-2");
    await flush();
    assert.equal(recOf(w, run.json.job_id).state, "running");
    assert.equal(recOf(w, wait.json.job_id).state, "queued");
    w.close();
    const purgeAt = Date.parse(recOf(w, old.json.job_id).purge_at!);
    const logs: string[] = [];
    const store = await JobStore.open({ stateFolder: dir, create: false, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
    assert.ok(store && !("failed" in store));
    const later = T0 + 60_000;
    const e = new JobEngine({ store, flag: false, log: (l) => logs.push(l), clock: () => later });
    const r = store.records.get(run.json.job_id)!, q = store.records.get(wait.json.job_id)!;
    assert.deepEqual([r.state, r.code, r.ended_at, r.params], ["failed", "browser_error", iso(later), null]);
    assert.deepEqual([q.state, q.code, q.ended_at, q.params], ["cancelled", "kind_off", iso(later), null]);
    assert.ok(!JSON.stringify([...store.records.values()]).includes("linkedin.com/in/"), "no link stays in the store");
    assert.equal(jobsAnswer(e, { method: "GET", target: "/jobs/v1/kinds", rawHeaders: ["Host", "localhost"], body: Buffer.alloc(0), tooLarge: false }).status, 404, "no flag: the 404 of check 1");
    const purged = new JobEngine({ store, flag: false, log: () => {}, clock: () => purgeAt });
    assert.ok(!store.records.has(old.json.job_id), "the purge at a start with no flag");
    purged.stop(); e.stop();
    assert.equal(await openJobsPart({ stateFolder: tempDir("tjobs-none-"), flag: false, timeMachine: null, log: () => {} }), null, "no flag and no folder: no part and no folder made");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the key check

test("the key check: the SHA-256 of the key's ASCII bytes against each fingerprint; a key of no caller, a revoked key and a key of another form get 401; no log line holds a key or a fingerprint", async () => {
  const w = await world();
  try {
    assert.equal(createHash("sha256").update(PROD.key, "ascii").digest("hex"), PROD.fingerprint);
    assert.equal(w.call("GET", "/jobs/v1/kinds", PROD.key).status, 200);
    for (const k of [V.testKeys[3].key, "abj1_short", `${PROD.key}x`, null]) {
      const a = w.call("GET", "/jobs/v1/kinds", k);
      assert.equal(a.status, 401, String(k));
      assert.equal(a.headers["WWW-Authenticate"], 'Bearer realm="agent-browser-jobs"');
    }
    const two = jobsAnswer(w.engine, { method: "GET", target: "/jobs/v1/kinds", rawHeaders: ["Host", "localhost", "Authorization", `Bearer ${PROD.key}`, "Authorization", `Bearer ${PROD.key}`], body: Buffer.alloc(0), tooLarge: false });
    assert.equal(two.status, 401, "two Authorization headers");
    assert.ok("data" in w.op({ op: "jobs_callers", callers: [{ caller_id: STAGING.caller_id, fingerprint: STAGING.fingerprint, job_kinds: [TS] }] }));
    assert.equal(w.call("GET", "/jobs/v1/kinds", PROD.key).status, 401, "the revoked key stops at once");
    const text = w.logs.join("\n");
    for (const k of V.testKeys) { assert.ok(!text.includes(k.key), "no key"); assert.ok(!text.includes(k.fingerprint), "no fingerprint"); }
  } finally { w.close(); }
});

test("a refused New key (no kind operator) stops the old key at once, the new key waits for the operator's act, and the caller keeps its jobs", async () => {
  const done = "tj_hhhhhhhhhhhhhhhhhhhhhhhhhq";
  const sha256 = createHash("sha256").update(SAMPLE_PDF).digest("hex");
  const w = await world({ seed: state(T0, [{ caller_id: PROD.caller_id, params: null, job: {
    job_id: done, kind: LI, client_ref: "nk-0", state: "done", code: null, created_at: iso(T0 - 60_000), expires_at: iso(T0 + 86_400_000),
    started_at: iso(T0 - 50_000), ended_at: iso(T0 - 40_000), purge_at: iso(T0 + 86_400_000), result: { state: "ready", bytes: SAMPLE_PDF.length, sha256 } } }]) });
  const all = () => JSON.parse(JSON.stringify([...w.engine.storeForSeed!.records]));
  try {
    const a = w.submit(PROD.key, LI, "nk-1");
    const jobs = all();
    const rotated = V.testKeys[2];
    const agent = (o: Record<string, unknown>) => w.engine.op({ t: "req", id: "a", by: { kind: "token", user: "ann", via: "cli" }, ...o } as never);
    const snapshot = [{ caller_id: PROD.caller_id, fingerprint: rotated.fingerprint, job_kinds: [LI] }, { caller_id: STAGING.caller_id, fingerprint: STAGING.fingerprint, job_kinds: [LI, TS] }];
    assert.deepEqual(agent({ op: "jobs_callers", callers: snapshot }), { error: "not the operator" });
    assert.deepEqual(w.engine.storeForSeed!.approvals.callers[0], { caller_id: PROD.caller_id, fingerprint: null, job_kinds: [LI] });
    assert.equal(w.call("GET", "/jobs/v1/kinds", PROD.key).status, 401, "the old key stops at once");
    assert.equal(w.call("GET", "/jobs/v1/kinds", rotated.key).status, 401, "the new key waits for the operator");
    assert.deepEqual(all(), jobs, "the refused New key ends no job and deletes no file");
    assert.deepEqual(agent({ op: "jobs_callers", callers: [{ ...snapshot[0], fingerprint: PROD.fingerprint }, snapshot[1]] }), { error: "not the operator" }, "the old key never comes back without the operator");
    assert.equal(w.call("GET", "/jobs/v1/kinds", PROD.key).status, 401);
    assert.ok("data" in w.op({ op: "jobs_callers", callers: snapshot }), "the operator's act");
    assert.deepEqual(all(), jobs, "the caller keeps its jobs");
    const queued = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, rotated.key).json;
    assert.deepEqual([queued.job_id, queued.state, queued.code], [a.json.job_id, "queued", null], "the new key sees the caller's queued job");
    const file = w.call("GET", `/jobs/v1/jobs/${done}/result`, rotated.key);
    assert.ok(file.status === 200 && file.body.equals(SAMPLE_PDF), "and collects its file");
    assert.ok(w.logs.some((l) => l === `jobs: the key of the caller ${PROD.caller_id} stops; its new key waits for the operator`));
    for (const k of V.testKeys) assert.ok(!w.logs.join("\n").includes(k.fingerprint), "no fingerprint in the log");
  } finally { w.close(); }
});

test("a kind that a caller gains with no kind operator is refused: the stored kinds stay; the lowering part of the same snapshot applies, and a kind that a caller loses ends its queued jobs with kind_off", async () => {
  const w = await world({ engine: { kinds: kindRegistry({ [TS]: async () => new Promise(() => {}), [LI]: async () => new Promise(() => {}) }) } });
  try {
    const run = w.submit(STAGING.key, TS, "g-1");
    await flush();
    w.clock.now += 1000;
    const wait = w.submit(STAGING.key, TS, "g-2");
    const li = w.submit(STAGING.key, LI, "g-3");
    const daemon = (o: Record<string, unknown>) => w.engine.op({ t: "req", id: "d", by: { kind: "daemon", user: "ann", via: "daemon" }, ...o } as never);
    const answer = daemon({ op: "jobs_callers", callers: [{ caller_id: PROD.caller_id, fingerprint: PROD.fingerprint, job_kinds: [LI, TS] }, { caller_id: STAGING.caller_id, fingerprint: STAGING.fingerprint, job_kinds: [LI] }] });
    assert.deepEqual(answer, { error: "not the operator" });
    assert.deepEqual(w.engine.storeForSeed!.approvals.callers.map((c) => c.job_kinds), [[LI], [LI]], "the gain waits; the loss applies");
    assert.deepEqual([recOf(w, wait.json.job_id).state, recOf(w, wait.json.job_id).code], ["cancelled", "kind_off"]);
    assert.equal(recOf(w, run.json.job_id).state, "running", "a running job finishes");
    assert.equal(recOf(w, li.json.job_id).state, "queued", "a job of a kind that the caller keeps stays");
    assert.equal(w.call("GET", `/jobs/v1/jobs/${wait.json.job_id}`, STAGING.key).json.message, V.messages.ended.kind_off);
    assert.equal(w.submit(PROD.key, TS, "g-4").status, 403, "the kind that the caller did not get");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ the runs

test("test.sample-pdf: queued, running after its start, done after 5 s with the sample PDF; the result with its SHA-256, the confirm that deletes the file", async () => {
  const w = await world();
  try {
    const a = w.submit(STAGING.key, TS, "t-1");
    assert.equal(a.status, 202);
    assert.equal(a.headers.Location, `/jobs/v1/jobs/${a.json.job_id}`);
    await flush();
    const running = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json;
    assert.deepEqual([running.state, running.started_at, running.poll_after_s], ["running", iso(T0), 10]);
    await w.advance(4999);
    assert.equal(recOf(w, a.json.job_id).state, "running");
    await w.advance(1);
    const done = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json;
    assert.deepEqual([done.state, done.ended_at, done.result.state, done.result.bytes, done.result.sha256], ["done", iso(T0 + 5000), "ready", V.samplePdf.bytes, V.samplePdf.sha256]);
    assert.equal(recOf(w, a.json.job_id).params, null, "no link after the end");
    const file = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}/result`, STAGING.key);
    assert.ok(file.body.equals(SAMPLE_PDF));
    assert.equal(file.headers["X-Content-SHA256"], V.samplePdf.sha256);
    assert.equal(w.call("DELETE", `/jobs/v1/jobs/${a.json.job_id}/result`, STAGING.key).status, 204);
    assert.ok(!existsSync(join(jobsFolderOf(w.dir), `${a.json.job_id}.pdf`)), "the confirm deleted the file");
    assert.equal(w.call("GET", `/jobs/v1/jobs/${a.json.job_id}/result`, STAGING.key).json.error.code, "result_gone");
  } finally { w.close(); }
});

test("one job at a time over the kinds, in the queue's order; a stop code in fail_with fails the job, pauses only test.sample-pdf and sends jobs_paused with by null", async () => {
  const w = await world();
  try {
    const a = w.submit(STAGING.key, TS, "o-1", { url: LINK, fail_with: "captcha" });
    w.clock.now += 1000;
    const b = w.submit(STAGING.key, TS, "o-2");
    await flush();
    assert.equal(w.call("GET", `/jobs/v1/jobs/${b.json.job_id}`, STAGING.key).json.wait_reason, "one_at_a_time");
    await w.advance(5000);
    const fa = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json;
    assert.deepEqual([fa.state, fa.code, fa.message], ["failed", "captcha", V.messages.failed.captcha]);
    assert.deepEqual(w.events, [{ t: "ev", ev: "jobs_paused", job_kind: TS, code: "captcha", at: fa.ended_at, by: null }]);
    const fb = w.call("GET", `/jobs/v1/jobs/${b.json.job_id}`, STAGING.key).json;
    assert.deepEqual([fb.state, fb.wait_reason], ["queued", "kind_paused"], "the paused kind's job waits");
    assert.equal(w.submit(STAGING.key, TS, "o-3").json.error.code, "kind_paused");
    const kinds = w.call("GET", "/jobs/v1/kinds", STAGING.key).json.kinds;
    assert.deepEqual(kinds.map((k: any) => [k.kind, k.state, k.reason]), [[LI, "open", null], [TS, "paused", "captcha"]], "no other kind pauses");
    const failNoPause = w.submit(STAGING.key, LI, "o-4");
    await flush();
    assert.deepEqual([recOf(w, failNoPause.json.job_id).state, recOf(w, failNoPause.json.job_id).code], ["failed", "browser_error"], "a kind with no script ends browser_error at its start");
    assert.equal(w.events.length, 1, "browser_error pauses nothing");
  } finally { w.close(); }
});

test("the limits of a run: job_s (120 s) ends a script that does not answer with timeout; a file that is not a PDF, or over the result limit, fails; a script that throws is browser_error", async () => {
  const outcomes: Record<string, JobScript> = {
    slow: async () => new Promise(() => {}),
    text: async () => ({ file: Buffer.from("not a pdf") }),
    big: async () => ({ file: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5_242_880)]) }),
    throws: async () => { throw new Error("a page failed"); },
  };
  for (const [what, script] of Object.entries(outcomes)) {
    const w = await world({ engine: { kinds: kindRegistry({ [TS]: script }) } });
    try {
      const a = w.submit(STAGING.key, TS, `l-${what}`);
      await flush();
      await w.advance(120_000);
      const r = recOf(w, a.json.job_id);
      assert.deepEqual([r.state, r.code], ["failed", { slow: "timeout", text: "file_invalid", big: "file_too_large", throws: "browser_error" }[what]], what);
      assert.equal(r.result, null, what);
      assert.ok(!existsSync(join(jobsFolderOf(w.dir), `${a.json.job_id}.pdf`)), `${what}: no file`);
    } finally { w.close(); }
  }
});

test("the agent browser's one start for a job of a browser kind: the job waits browser_starting; a failed start ends it failed with browser_error at that time; a start that works runs the script", async () => {
  for (const ok of [false, true]) {
    let up = false, starts = 0, release!: () => void;
    const browser = { ready: () => up, canStart: () => true, start: () => new Promise<string | null>((r) => { starts++; release = () => { up = ok; r(ok ? null : "Chrome did not start"); }; }) };
    const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
    try {
      const a = w.submit(PROD.key, LI, `b-${ok}`);
      await flush();
      assert.equal(w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key).json.wait_reason, "browser_starting");
      w.clock.now += 7000;
      release();
      await flush();
      const r = recOf(w, a.json.job_id);
      if (ok) assert.deepEqual([r.state, r.result?.state], ["done", "ready"]);
      else assert.deepEqual([r.state, r.code, r.started_at, r.ended_at], ["failed", "browser_error", iso(T0 + 7000), iso(T0 + 7000)]);
      assert.equal(starts, 1, "one attempt for the job");
    } finally { w.close(); }
  }
});

test("a queued job expires at its expires_at with ended_at its expires_at; it holds no other job, and the queue starts the next one", async () => {
  const w = await world({ engine: { kinds: kindRegistry({ [TS]: async (ctx) => { await ctx.sleep(70_000); return { file: SAMPLE_PDF }; } }) } });
  try {
    const run = w.submit(STAGING.key, TS, "e-1");
    await flush();
    w.clock.now += 1000;
    const late = w.call("POST", "/jobs/v1/jobs", STAGING.key, { kind: TS, params: { url: LINK }, client_ref: "e-2", expires_in_s: 60 });
    w.clock.now += 1000;
    const next = w.submit(STAGING.key, TS, "e-3");
    await flush();
    assert.equal(recOf(w, run.json.job_id).state, "running");
    await w.advance(69_000);
    const r = recOf(w, late.json.job_id);
    assert.deepEqual([r.state, r.code, r.ended_at, r.params], ["expired", "expired", iso(T0 + 61_000), null]);
    assert.equal(recOf(w, run.json.job_id).state, "done");
    assert.deepEqual([recOf(w, next.json.job_id).state, recOf(w, next.json.job_id).started_at], ["running", iso(T0 + 71_000)]);
  } finally { w.close(); }
});

test("a write of the store that fails closes the store: one log line, the jobs path's 503, jobs_get's failed closed with the reason, no retry; the next start ends the job that stayed running on disk", async () => {
  const dir = tempDir("tjobs-enospc-");
  try {
    const w = await world({ dir, engine: { kinds: kindRegistry({ [TS]: async (ctx) => { await ctx.sleep(10_000); return { file: SAMPLE_PDF }; } }) } });
    const a = w.submit(STAGING.key, TS, "w-1");
    await flush();
    w.clock.now += 1000;
    w.call("POST", "/jobs/v1/jobs", STAGING.key, { kind: TS, params: { url: LINK }, client_ref: "w-2", expires_in_s: 60 });
    assert.equal(recOf(w, a.json.job_id).state, "running");
    const store = w.engine.storeForSeed!;
    store.put = () => { throw Object.assign(new Error("no space left on the device"), { code: "ENOSPC" }); };
    const before = w.logs.length;
    await w.advance(10_000);
    assert.equal(w.engine.storeOpen, false);
    assert.deepEqual(w.logs.slice(before), ["jobs: the job store is closed: a write failed (ENOSPC); the next start of the service opens it again"]);
    const kinds = w.call("GET", "/jobs/v1/kinds", STAGING.key);
    assert.deepEqual([kinds.status, kinds.headers["Retry-After"], kinds.json.error.code], [503, "30", "unavailable"]);
    const read: any = w.op({ op: "jobs_get" });
    assert.equal(read.data.state, "failed closed");
    assert.match(read.data.operator_text, /a write of the job store failed \(ENOSPC\)/);
    assert.deepEqual(w.op({ op: "jobs_hold", hold: true }), { error: STORE_CLOSED });
    w.clock.now += 3_600_000;
    w.engine.tick();
    w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key);
    assert.equal(w.logs.length, before + 1, "no retry and no more lines: the expired job and the sweep wait for the next start");
    w.close();
    const reopened = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: () => {} });
    assert.ok(reopened && !("failed" in reopened));
    assert.equal(reopened.records.get(a.json.job_id)!.state, "running", "on disk the job still runs");
    const e = new JobEngine({ store: reopened, flag: true, log: () => {}, clock: () => w.clock.now });
    assert.deepEqual([reopened.records.get(a.json.job_id)!.state, reopened.records.get(a.json.job_id)!.code], ["failed", "browser_error"]);
    e.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a body nested deeper than the strict parse's bound gets 400 bad_request (never the 503 of a thrown RangeError); 32 levels still parse", async () => {
  const w = await world();
  try {
    const post = (params: string) => jobsAnswer(w.engine, { method: "POST", target: "/jobs/v1/jobs", rawHeaders: ["Host", "localhost", "Authorization", `Bearer ${STAGING.key}`, "Content-Type", "application/json"],
      body: Buffer.from(`{"kind":"test.sample-pdf","params":${params},"client_ref":"deep-1"}`), tooLarge: false });
    const deep = `{"url":"${LINK}","x":${"[".repeat(8000)}${"]".repeat(8000)}}`;
    assert.ok(Buffer.byteLength(deep) < 16384);
    const a = post(deep);
    assert.deepEqual([a.status, JSON.parse(a.body.toString()).error.message], [400, "The request is not valid: the body is not a JSON object."]);
    const ok = post(`{"url":"${LINK}","x":${"[".repeat(30)}${"]".repeat(30)}}`);
    assert.deepEqual([ok.status, JSON.parse(ok.body.toString()).error.message], [422, "The field params.x is not valid for this kind."], "32 levels: the body, params and 30 more");
    assert.equal(post(`{"url":"${LINK}","x":${"[".repeat(31)}${"]".repeat(31)}}`).status, 400);
  } finally { w.close(); }
});

test("the part writes nothing to the store before start(), which the service calls after its owner check; an op waits for start()", async () => {
  const dir = tempDir("tjobs-owner-");
  try {
    const w = await world({ dir, engine: { kinds: kindRegistry({ [TS]: async () => new Promise(() => {}) }) } });
    const a = w.submit(STAGING.key, TS, "own-1");
    await flush();
    w.close();
    const folder = jobsFolderOf(dir);
    const recordFile = join(folder, `${a.json.job_id}.json`);
    const text = readFileSync(recordFile, "utf8");
    writeFileSync(join(folder, ".tmp-00112233445566ff"), "{}", { mode: 0o600 });
    const part = new JobsPart({ stateFolder: dir, flag: true, timeMachine: EXCLUDED, log: () => {}, clock: () => T0 });
    await flush();
    assert.equal(part.engine, null);
    assert.equal(readFileSync(recordFile, "utf8"), text, "the running job is not ended");
    assert.ok(existsSync(join(folder, ".tmp-00112233445566ff")), "a write of the live service is not touched");
    const answered: any[] = [];
    void Promise.resolve(part.ops.jobs_get({ t: "req", id: "g", op: "jobs_get", by: { kind: "daemon", user: "ann", via: "daemon" } } as never)).then((x) => { answered.push(x); });
    await flush();
    assert.equal(answered.length, 0, "the op waits");
    await part.start();
    await flush();
    assert.equal(answered[0].data.jobs.find((j: any) => j.job_id === a.json.job_id).state, "failed");
    assert.ok(!existsSync(join(folder, ".tmp-00112233445566ff")));
    part.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the service's start opens the job store only after its owner check: a start that does not own the unit leaves a running job and a temp file as they are; one that owns runs the start rule", { timeout: 30_000 }, async () => {
  const world0 = new World();
  const dir = tempDir("tjobs-owner-svc-");
  try {
    const w = await world({ dir: world0.paths.state, engine: { kinds: kindRegistry({ [TS]: async () => new Promise(() => {}) }) } });
    const a = w.submit(STAGING.key, TS, "own-2");
    await flush();
    assert.equal(recOf(w, a.json.job_id).state, "running");
    w.close();
    const folder = jobsFolderOf(world0.paths.state);
    const recordFile = join(folder, `${a.json.job_id}.json`), temp = join(folder, ".tmp-00112233445566ee");
    const text = readFileSync(recordFile, "utf8");
    writeFileSync(temp, "{}", { mode: 0o600 });
    mkdirSync(join(dir, "lists"));
    const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
    const tools = new FakeTools();
    const start = (owner: UnitState) => startService({
      agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
      lists: { listsFolder: join(dir, "lists"), stateFolder: world0.paths.state },
      unit: { paths: world0.paths, owner: async () => owner, tools, procs: world0.procs, part: { unit: world0.deps(tools), firstCheckMs: 3_600_000 } },
      triggeredJobs: { timeMachine: null, autoStart: false },
    });
    await assert.rejects(start({ ...ACTIVE, active: "inactive" }), NotOwnerAtStart);
    assert.equal(readFileSync(recordFile, "utf8"), text, "the running job is not ended");
    assert.ok(existsSync(temp), "a write of the live service is not touched");
    const s = await start(ACTIVE);
    try {
      assert.deepEqual([JSON.parse(readFileSync(recordFile, "utf8")).state, existsSync(temp)], ["failed", false], "the owner's start opens the store");
    } finally { await s.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); world0.close(); }
});

test("a record file that the store cannot read goes once its mtime is older than keep_s, with one log line and no content", async () => {
  const dir = tempDir("tjobs-unfit-");
  try {
    const w = await world({ dir });
    w.close();
    const folder = jobsFolderOf(dir);
    const old = "tj_dddddddddddddddddddddddddq", fresh = "tj_eeeeeeeeeeeeeeeeeeeeeeeeeq";
    for (const [id, days] of [[old, 31], [fresh, 29]] as const) {
      writeFileSync(join(folder, `${id}.json`), JSON.stringify({ v: 1, job_id: id, params: { url: LINK } }), { mode: 0o600 });
      const t = (T0 - days * 86_400_000) / 1000;
      utimesSync(join(folder, `${id}.json`), t, t);
    }
    const logs: string[] = [];
    const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
    assert.ok(store && !("failed" in store));
    const clock = { now: T0 };
    const e = new JobEngine({ store, flag: true, log: (l) => logs.push(l), clock: () => clock.now, connected: () => true });
    assert.ok(!existsSync(join(folder, `${old}.json`)) && existsSync(join(folder, `${fresh}.json`)));
    assert.equal(logs.filter((l) => l.includes(old)).length, 2, "the skip at the open, and the delete");
    assert.match(logs.at(-1)!, new RegExp(`the record file of the job ${old}, which the store cannot read, is deleted: it is older than 30 days`));
    clock.now += 2 * 86_400_000;
    e.tick();
    assert.ok(!existsSync(join(folder, `${fresh}.json`)));
    assert.ok(!logs.join("\n").includes("linkedin.com"), "no content in the log");
    e.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the store reads its key and its approvals only as files: a link in their place, also a broken one, keeps the store closed with its own reason; a folder with the name of a temp file or a result file stays, with one log line, and the store opens", async () => {
  for (const [name, reason] of [["store.key", "the store's key file is not a file"], ["approvals.json", "the store's approvals file is not a file"]] as const) {
    const dir = tempDir("tjobs-filelink-");
    try {
      const w = await world({ dir });
      w.close();
      const folder = jobsFolderOf(dir), elsewhere = join(dir, `elsewhere-${name}`);
      renameSync(join(folder, name), elsewhere);
      symlinkSync(elsewhere, join(folder, name));
      const linked = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: () => {} });
      assert.deepEqual(linked && "failed" in linked ? linked.failed : null, reason, `${name}: a link to the file`);
      rmSync(join(folder, name));
      symlinkSync(join(dir, "missing"), join(folder, name));
      const broken = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: () => {} });
      assert.deepEqual(broken && "failed" in broken ? broken.failed : null, reason, `${name}: a broken link`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const dir = tempDir("tjobs-folders-");
  try {
    const w = await world({ dir });
    w.close();
    const folder = jobsFolderOf(dir);
    const names = [".tmp-00112233445566aa", "tj_iiiiiiiiiiiiiiiiiiiiiiiiiq.pdf"];
    for (const n of names) mkdirSync(join(folder, n));
    const logs: string[] = [];
    const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
    assert.ok(store && !("failed" in store), `the store opens: ${store && "failed" in store ? store.failed : ""}`);
    for (const n of names) assert.ok(lstatSync(join(folder, n)).isDirectory(), `${n} stays`);
    assert.deepEqual(logs, names.map((n) => `jobs: ${n} in the store's folder is not a file, so the store leaves it`));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a link in the place of a record file is no record: a broken link keeps the store open, a link to a record is not read, and both go after keep_s with the target left", async () => {
  const dir = tempDir("tjobs-link-");
  try {
    const w = await world({ dir });
    w.close();
    const folder = jobsFolderOf(dir);
    const broken = "tj_fffffffffffffffffffffffffq", linked = "tj_gggggggggggggggggggggggggq";
    const target = join(dir, "elsewhere.json");
    writeFileSync(target, JSON.stringify({
      v: 1, job_id: linked, kind: TS, caller_id: STAGING.caller_id, client_ref: "lk-1", state: "failed", code: "timeout", created_at: iso(T0 - 60_000),
      expires_at: iso(T0), started_at: iso(T0 - 50_000), ended_at: iso(T0 - 40_000), purge_at: iso(T0 + 86_400_000), result: null, params: null, digest: null,
    }), { mode: 0o600 });
    symlinkSync(join(dir, "missing.json"), join(folder, `${broken}.json`));
    symlinkSync(target, join(folder, `${linked}.json`));
    const t = (T0 - 31 * 86_400_000) / 1000;
    for (const id of [broken, linked]) lutimesSync(join(folder, `${id}.json`), t, t);
    const logs: string[] = [];
    const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log: (l) => logs.push(l) });
    assert.ok(store && !("failed" in store), `the store opens: ${store && "failed" in store ? store.failed : ""}`);
    assert.deepEqual([store.records.has(broken), store.records.has(linked)], [false, false]);
    assert.deepEqual([...store.unfit.keys()].sort(), [broken, linked]);
    const e = new JobEngine({ store, flag: true, log: (l) => logs.push(l), clock: () => T0, connected: () => true });
    for (const id of [broken, linked]) assert.equal(lstatSync(join(folder, `${id}.json`), { throwIfNoEntry: false }), undefined, `${id}: the link goes`);
    assert.ok(existsSync(target), "the link's target stays");
    e.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("browser_held while no start can run (no config yet, the hold-off): a job of a browser kind waits with no attempt and holds no job of test.sample-pdf; its one attempt comes when a start can run", async () => {
  let can = false, up = false, starts = 0;
  const browser = { ready: () => up, canStart: () => can, start: async () => { starts++; up = true; return null; } };
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(STAGING.key, LI, "c-1");
    w.clock.now += 1000;
    const b = w.submit(STAGING.key, TS, "c-2");
    await flush();
    const held = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json;
    assert.deepEqual([held.state, held.wait_reason, held.not_before, held.poll_after_s, starts], ["queued", "browser_held", null, 60, 0]);
    assert.equal(recOf(w, b.json.job_id).state, "running", "the older held job holds no job of a kind with no browser");
    await w.advance(5000);
    assert.deepEqual([recOf(w, b.json.job_id).state, recOf(w, a.json.job_id).state, starts], ["done", "queued", 0]);
    can = true;
    w.engine.tick();
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, starts], ["done", 1]);
  } finally { w.close(); }
});

test("browser_held while the last config has control false (C12's start hold), also while Chrome runs: test.sample-pdf runs, the kind's next_start_at is not known, and a config with control true ends it", async () => {
  let starts = 0;
  const browser = { ready: () => true, canStart: () => true, start: async () => { starts++; return null; } };
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    w.engine.onConfig({ enabled: true, control: false });
    const a = w.submit(STAGING.key, LI, "h-1");
    w.clock.now += 1000;
    const b = w.submit(STAGING.key, TS, "h-2");
    await flush();
    assert.equal(w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json.wait_reason, "browser_held");
    assert.equal(recOf(w, b.json.job_id).state, "running");
    await w.advance(5000);
    assert.deepEqual([recOf(w, b.json.job_id).state, recOf(w, a.json.job_id).state], ["done", "queued"]);
    const kinds = w.call("GET", "/jobs/v1/kinds", STAGING.key).json;
    assert.deepEqual(kinds.kinds.map((k: any) => [k.kind, k.state, k.next_start_at]), [[LI, "open", null], [TS, "open", iso(w.clock.now)]]);
    assert.deepEqual(kinds.box.gates, [], "no gate of the box");
    const end = iso(w.clock.now + 600_000);
    w.op({ op: "jobs_gates", gates: { quiet_until: end, battery: false } });
    const inWindow = w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json;
    assert.deepEqual([inWindow.wait_reason, inWindow.not_before, inWindow.poll_after_s], ["quiet_window", end, 300], "a quiet window's known end wins");
    assert.equal(w.call("GET", "/jobs/v1/kinds", STAGING.key).json.kinds[0].next_start_at, end);
    w.op({ op: "jobs_gates", gates: { quiet_until: null, battery: false } });
    w.engine.onConfig({ enabled: true, control: true });
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, starts], ["done", 0]);
  } finally { w.close(); }
});

test("a hold that comes during a job's start (control false) leaves the job waiting browser_held with no failure; the start after the hold runs it", async () => {
  let up = false, starts = 0, release!: (why: string | null) => void;
  const browser = { ready: () => up, canStart: () => true, start: () => new Promise<string | null>((r) => { starts++; release = r; }) };
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(STAGING.key, LI, "s-1");
    await flush();
    const wait = () => w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, STAGING.key).json.wait_reason;
    assert.equal(wait(), "browser_starting");
    w.engine.onConfig({ enabled: true, control: false });
    release(null);
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).code, wait(), starts], ["queued", null, "browser_held", 1]);
    assert.ok(w.logs.includes(`jobs: job ${a.json.job_id} (${LI}): a hold of the agent browser came during its start; the job waits`));
    w.engine.onConfig({ enabled: true, control: true });
    await flush();
    assert.equal(starts, 2, "the job's start after the hold");
    up = true;
    release(null);
    await flush(); await flush();
    assert.equal(recOf(w, a.json.job_id).state, "done");
  } finally { w.close(); }
});

test("a start whose answer the browser holds (C12's cap refusal of the profile jobs) leaves the job queued with no failure; while no start can run it waits browser_held, and the next start runs it", async () => {
  const CAP = "the cap's refusal (made up)";
  let up = false, can = true, starts = 0, answer: string | null = CAP;
  // The cap fills while the start runs: the start's answer is the refusal, and from then on no start can run.
  const browser = { ready: () => up, canStart: () => can, start: async () => { starts++; if (answer === null) up = true; else can = false; return answer; }, held: (why: string) => why === CAP };
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "cap-1");
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).code, starts], ["queued", null, 1]);
    assert.equal(w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key).json.wait_reason, "browser_held");
    assert.ok(w.logs.includes(`jobs: job ${a.json.job_id} (${LI}): the agent browser did not start now (${CAP}); the job waits`), w.logs.join("\n"));
    can = true; answer = null;
    w.engine.tick();
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, starts], ["done", 2]);
  } finally { w.close(); }
});

// C12, the cap of the profile jobs: canStart is a pure check, which the engine reads only for a queued job of a kind
// with the browser; the operator's sentence comes only at a tick that holds such a job browser_held.
test("the engine reads canStart only for a queued job of a kind with the browser, and calls holding only at a tick that holds such a job browser_held", async () => {
  let can = false, asked = 0, holding = 0;
  const browser = { ready: () => false, canStart: () => { asked++; return can; }, start: async () => null, holding: () => { holding++; } };
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    for (let i = 0; i < 3; i++) w.engine.tick();
    await flush();
    assert.deepEqual([asked, holding], [0, 0], "no queued job: no read, no sentence");
    const b = w.submit(STAGING.key, TS, "c-free");
    await flush();
    await w.advance(5000);
    assert.equal(recOf(w, b.json.job_id).state, "done");
    assert.deepEqual([asked, holding], [0, 0], "a job of a kind with no browser: no read");
    const a = w.submit(STAGING.key, LI, "c-held");
    await flush();
    assert.equal(recOf(w, a.json.job_id).state, "queued");
    assert.ok(asked > 0, "a queued job of a kind with the browser reads canStart");
    const before = holding;
    assert.ok(before > 0, "the tick that holds it calls holding");
    w.engine.tick();
    assert.equal(holding, before + 1, "each tick that holds it");
  } finally { w.close(); }
});

test("a cancel while the agent browser starts for the job: the job ends cancelled, and the start's end neither runs it nor fails it", async () => {
  let up = false, starts = 0, release!: () => void;
  const browser = { ready: () => up, canStart: () => true, start: () => new Promise<string | null>((r) => { starts++; release = () => { up = true; r(null); }; }) };
  let runs = 0;
  const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: async () => { runs++; return { file: SAMPLE_PDF }; } }) } });
  try {
    const a = w.submit(PROD.key, LI, "x-1");
    await flush();
    assert.equal(w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key).json.wait_reason, "browser_starting");
    const c = w.call("DELETE", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key);
    assert.deepEqual([c.status, c.json.state, c.json.code], [200, "cancelled", "cancelled_by_caller"]);
    release();
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).code, starts, runs], ["cancelled", "cancelled_by_caller", 1, 0]);
  } finally { w.close(); }
});

test("the fake's standard input forwards a jobs_paused line only with --triggered-jobs", { timeout: 30_000 }, async () => {
  const ev = V.control.events[1].ev;
  for (const jobs of [false, true]) {
    const dir = tempDir("tjobs-stdin-");
    const input = new PassThrough(), logs: string[] = [];
    const f = await startFake({ controlDoor: join(dir, "run", "control.sock"), ...(jobs ? { agentDoor: join(dir, "door", "agent.sock"), triggeredJobs: true } : {}), input, log: (l) => logs.push(l), refusedFolders: [] });
    const c = await daemonClient(join(dir, "run", "control.sock"));
    try {
      await c.next((l) => l.t === "hello");
      c.send(DAEMON_HELLO);
      await new Promise((r) => setTimeout(r, 50));
      input.write(`${JSON.stringify(ev)}\n`);
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(c.lines.some((l) => l.ev === "jobs_paused"), jobs, `with the flag: ${jobs}`);
      assert.equal(logs.some((l) => l.includes("dropped a line of its standard input")), !jobs);
    } finally { c.end(); await f.stop(); rmSync(dir, { recursive: true, force: true }); }
  }
});

test("the fake (--fake --triggered-jobs): a jobs_waiting line of its standard input goes out as it is, and its jobs_get then gives that reason's sentence with state ready; the line with reason null ends it", { timeout: 30_000 }, async () => {
  const dir = tempDir("tjobs-stdin-w-");
  const input = new PassThrough();
  const f = await startFake({ controlDoor: join(dir, "run", "control.sock"), agentDoor: join(dir, "door", "agent.sock"), triggeredJobs: true, input, log: () => {}, refusedFolders: [] });
  const c = await daemonClient(join(dir, "run", "control.sock"));
  try {
    await c.next((l) => l.t === "hello");
    c.send(DAEMON_HELLO);
    await new Promise((r) => setTimeout(r, 50));
    const read = async (id: string) => { c.send({ t: "req", id, op: "jobs_get", by: { kind: "token", user: "ann", via: "cli" } }); return (await c.next((l) => l.t === "res" && l.id === id)).data; };
    const waits = V.control.events.filter((e: any) => e.ev.ev === "jobs_waiting").map((e: any) => e.ev);
    for (const ev of waits) {
      input.write(`${JSON.stringify(ev)}\n`);
      await c.next((l) => l.ev === "jobs_waiting" && l.operator_text === ev.operator_text);
      const d = await read(`r-${waits.indexOf(ev)}`);
      assert.deepEqual([d.state, d.operator_text, d.agent_text], ["ready", ev.operator_text ?? "Triggered jobs are ready.", ev.operator_text ?? "Triggered jobs are ready."], ev.reason ?? "null");
      if (ev.reason) assert.equal(d.jobs.find((j: any) => j.state === "queued" && j.job_kind === LI)?.wait_reason, ev.reason);
    }
    assert.equal(c.lines.filter((l) => l.ev === "jobs_waiting").length, waits.length, "the fake's engine sends no line of its own");
  } finally { c.end(); await f.stop(); rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the service with and without the flag

test("with no --triggered-jobs the service is as before: no feature, no op of the additions, the carrier's /jobs/v1/ gets the 404 with no body", async () => {
  assert.deepEqual(serviceFeatures("linux"), ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username", "type_secret"]);
  assert.deepEqual(serviceFeatures("linux", false, true), ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username", "type_secret", "triggered_jobs"]);
  const dir = tempDir("tjobs-off-");
  try {
    mkdirSync(jobsFolderOf(dir), { mode: 0o700 });
    const off = await openJobsPart({ stateFolder: dir, flag: false, timeMachine: null, log: () => {} });
    const on = await openJobsPart({ stateFolder: join(dir, "on"), flag: true, timeMachine: null, log: () => {} });
    try {
      const plain = new Stage1a({ agentDoor: { url: () => "", state: () => ({ form: "pidfd" }) }, parts: [off!] });
      assert.deepEqual((plain.hello as any).features, []);
      for (const op of Object.keys(JOBS_OPS)) assert.equal(checkRequest({ t: "req", id: "1", op, by: { kind: "operator", user: "ann", via: "web" } }, (x) => plain.has(x)), "unsupported", op);
      const flagged = new Stage1a({ agentDoor: { url: () => "", state: () => ({ form: "pidfd" }) }, parts: [on!] });
      assert.deepEqual((flagged.hello as any).features, ["triggered_jobs"]);
      assert.equal(checkRequest({ t: "req", id: "1", op: "jobs_get", by: { kind: "token", user: "ann", via: "cli" } }, (x) => flagged.has(x)), null);
      assert.equal(checkRequest({ t: "req", id: "1", op: "jobs_gates", by: { kind: "operator", user: "ann", via: "web" }, gates: { quiet_until: null, battery: false } }, (x) => flagged.has(x)), "bad request", "jobs_gates is the daemon's");
      assert.equal(checkRequest({ t: "req", id: "1", op: "jobs_resume", by: { kind: "token", user: "ann", via: "cli" }, job_kind: TS }, (x) => flagged.has(x)), "not the operator");
    } finally { off!.stop(); on!.stop(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the carrier's route: its /jobs/v1/ requests go to the jobs path (the 404 with no body with no part), its other requests to the remote MCP path; another peer's /jobs/v1/ gets the endpoint's 404", { timeout: 30_000 }, async () => {
  const dir = tempDir("tjobs-carrier-");
  const sock = join(dir, "cdp.sock");
  const w = await world();
  const carrier = { now: true };
  const seen: string[] = [];
  const part = new JobsPart({ engine: w.engine, log: () => {} });
  const remote = { remoteRequest: (req: any, res: any) => { seen.push(req.url); res.writeHead(200).end("remote"); } };
  let route = carrierRequests(part, remote);
  const relay = await startRelay({
    socket: sock, input: new PassThrough(), output: new Writable({ write(_c, _e, d) { d(); } }), log: () => {},
    carrier: { rule: async () => (carrier.now ? { ok: true as const, pid: 4242 } : { ok: false as const, reason: "a test peer" }), request: (req: any, res: any) => route(req, res) },
  } as never);
  const get = (path: string, auth: string | null) => new Promise<{ status: number; type: string | undefined; body: string }>((resolve, reject) => {
    const q = request({ socketPath: sock, path, headers: { host: "localhost", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode!, type: res.headers["content-type"], body }));
    });
    q.on("error", reject);
    q.end();
  });
  try {
    const ok = await get("/jobs/v1/kinds", PROD.key);
    assert.deepEqual([ok.status, ok.type], [200, "application/json"]);
    assert.equal(JSON.parse(ok.body).kinds[0].kind, LI);
    assert.equal((await get("/mcp/box1/web-9", null)).body, "remote");
    route = carrierRequests(null, null);
    assert.deepEqual(await get("/jobs/v1/kinds", PROD.key), { status: 404, type: undefined, body: "" }, "no part: the 404 with no body");
    assert.deepEqual(await get("/mcp/box1/web-9", null), { status: 404, type: "text/plain", body: NOT_FOUND });
    carrier.now = false;
    assert.deepEqual(await get("/jobs/v1/kinds", PROD.key), { status: 404, type: "text/plain", body: NOT_FOUND }, "another peer: the endpoint's 404");
    assert.deepEqual(seen, ["/mcp/box1/web-9"]);
  } finally { await relay.stop(); w.close(); rmSync(dir, { recursive: true, force: true }); }
});

const BIN = new URL("../bin/agent-browser.js", import.meta.url).pathname;
const runNode = (args: string[], env: NodeJS.ProcessEnv = process.env) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
  execFile(process.execPath, args, { timeout: 30_000, env }, (e, stdout, stderr) => resolve({ code: e ? (e as any).code ?? 1 : 0, stdout, stderr }));
});

test("the command: --hello lists triggered_jobs only with --triggered-jobs (also with --fake); --fake --triggered-jobs needs --agent-door; the fake as a process serves the jobs path and removes its store at its stop", { timeout: 60_000 }, async () => {
  const plain = JSON.parse((await runNode([BIN, "service", "--hello"])).stdout);
  assert.ok(!plain.features.includes("triggered_jobs"));
  const on = JSON.parse((await runNode([BIN, "service", "--hello", "--triggered-jobs"])).stdout);
  assert.deepEqual(on.features, [...plain.features, "triggered_jobs"]);
  const fake = JSON.parse((await runNode([BIN, "service", "--hello", "--fake", "--triggered-jobs"])).stdout);
  assert.deepEqual(fake.features, ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs", "triggered_jobs"]);
  const dir = tempDir("tjobs-cli-");
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  const controlDoor = join(dir, "run", "control.sock"), agentDoor = join(dir, "door", "agent.sock");
  try {
    const no = await runNode([BIN, "service", "--fake", "--control-door", controlDoor, "--triggered-jobs"]);
    assert.notEqual(no.code, 0);
    assert.match(no.stderr, /--fake --triggered-jobs needs --agent-door/);
    const child = spawn(process.execPath, [BIN, "service", "--fake", "--control-door", controlDoor, "--agent-door", agentDoor, "--triggered-jobs"], { env: { ...process.env, TMPDIR: tmp }, stdio: ["pipe", "pipe", "pipe"] });
    const exited = new Promise<number | null>((r) => child.once("exit", (c) => r(c)));
    try {
      await new Promise<void>((resolve, reject) => {
        let out = "";
        child.stdout.on("data", (d) => { out += d; if (out.includes('{"t":"listening"}')) resolve(); });
        child.once("exit", () => reject(new Error("the fake exited")));
      });
      assert.equal(readdirSync(tmp).length, 1, "the fake's store folder");
      assert.equal(modeOf(agentDoor), 0o600);
      const kinds = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const q = request({ socketPath: agentDoor, path: "/jobs/v1/kinds", headers: { host: "mac-example.agentwatch.sh", authorization: `Bearer ${PROD.key}` }, agent: false }, (res) => {
          let body = "";
          res.on("data", (c) => { body += c; });
          res.on("end", () => resolve({ status: res.statusCode!, body }));
        });
        q.on("error", reject);
        q.end();
      });
      assert.equal(kinds.status, 200);
      assert.deepEqual(JSON.parse(kinds.body), V.steps.find((x: any) => x.id === "c1").answer.body);
    } finally { child.kill("SIGTERM"); }
    assert.equal(await exited, 0);
    assert.deepEqual(readdirSync(tmp), [], "the fake removed its store");
    assert.ok(!existsSync(agentDoor), "and its socket");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("newJobId gives the job id's form from 128 random bits", () => {
  for (let i = 0; i < 200; i++) assert.match(newJobId(), /^tj_[a-z2-7]{25}[aeimquy4]$/);
  assert.equal(newJobId(Buffer.alloc(16, 0)), "tj_aaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(lstatSync(new URL("./vectors/jobs.json", import.meta.url)).isFile(), true);
});

test("the next job starts only after the last job's script ended (its tab closed, its scope ended), or after END_GRACE_MS; meanwhile it waits one_at_a_time", async () => {
  const browser = { ready: () => true, canStart: () => true, start: async () => null };
  for (const ends of [true, false]) {
    let release!: () => void;
    const late = new Promise<void>((r) => { release = r; });
    let runs = 0;
    // The first run ignores the abort: it ends when the test releases it, or never.
    const script: JobScript = async () => { if (++runs === 1) await (ends ? late : new Promise(() => {})); return { file: SAMPLE_PDF }; };
    const w = await world({ engine: { browser, kinds: kindRegistry({ [LI]: script }) } });
    try {
      const a = w.submit(PROD.key, LI, "e-1", { url: `${LINK}1` });
      await flush();
      w.clock.now += 1000;
      const b = w.submit(PROD.key, LI, "e-2", { url: `${LINK}2` });
      await flush();
      await w.advance(LIMITS.job_s * 1000 - 1000);
      const gates = () => w.engine.op({ t: "req", id: "g", by: { kind: "daemon", user: "ann", via: "daemon" }, op: "jobs_gates", gates: { quiet_until: null, battery: false } } as never);
      gates();
      assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).code], ["failed", "timeout"]);
      assert.deepEqual([recOf(w, b.json.job_id).state, w.call("GET", `/jobs/v1/jobs/${b.json.job_id}`, PROD.key).json.wait_reason], ["queued", "one_at_a_time"], "the next job waits for the script's end");
      if (ends) release(); else { await w.advance(END_GRACE_MS); gates(); }
      await flush();
      w.engine.tick();
      await flush();
      assert.deepEqual([recOf(w, b.json.job_id).state, runs], ["done", 2], ends ? "the script's end starts the next job" : "END_GRACE_MS ends the wait");
      assert.equal(w.logs.some((l) => l.endsWith(`its script did not end within ${END_GRACE_MS / 1000} s of the job's end`)), !ends);
    } finally { w.close(); }
  }
});

/**
 * C13, the job window, with no browser: a fake of the engine's pages whose window waits for the test (`next`: the
 * outcome of each window's call, in order; a promise holds it), and a record of each step of each job.
 */
function fakeWindows(o: { outcomes?: (WindowOutcome | Promise<WindowOutcome>)[]; locked?: Promise<void> } = {}) {
  const steps: string[] = [];
  const outcomes = [...(o.outcomes ?? [])];
  let endWindow: Promise<void> = Promise.resolve();
  const pages = (scope: string, sites: readonly string[], job: string): JobPages => ({
    window: async (w) => {
      steps.push(`window ${job} ${scope} ${sites.join(",")}`);
      if (o.locked) { w.waiting(); await Promise.race([o.locked, new Promise((r) => w.signal.addEventListener("abort", r, { once: true }))]); if (w.signal.aborted) { steps.push(`aborted ${job}`); return { t: "aborted" }; } }
      w.granted();
      return outcomes.shift() ?? { t: "open" };
    },
    open: async () => { steps.push(`open ${job}`); return { read: async () => { throw new Error("no read"); }, click: async () => null, clickForFile: async () => ({ code: "download_timeout" }), close: async () => {} }; },
    end: async () => { steps.push(`end ${job}`); },
    endWindow: async () => { steps.push(`endWindow ${job}`); await endWindow; steps.push(`ended ${job}`); },
  });
  return { steps, pages, holdEnd: (p: Promise<void>) => { endWindow = p; } };
}
const UP = { ready: () => true, canStart: () => true, start: async () => null };

test("C13: at a job's end the engine ends the job's tab (JobPages.end) whatever its script does, also while the script still runs, then its window (endWindow: job_end, the lock, the scope)", async () => {
  for (const never of [false, true]) {
    const f = fakeWindows();
    const script: JobScript = async (ctx) => { if (never) await new Promise(() => {}); else await ctx.sleep(1000); return { file: SAMPLE_PDF }; };
    const w = await world({ engine: { browser: UP, pages: f.pages, kinds: kindRegistry({ [LI]: script }) } });
    try {
      const a = w.submit(PROD.key, LI, `end-${never}`);
      await flush();
      const id = a.json.job_id;
      assert.deepEqual(f.steps, [`window ${id} jobs/${LI} linkedin.com`], "not while the job runs");
      await w.advance(never ? LIMITS.job_s * 1000 : 1000);
      if (never) await w.advance(END_GRACE_MS);
      await flush();
      assert.equal(recOf(w, id).state, never ? "failed" : "done", never ? "a script that never ends" : "a script that ended");
      assert.deepEqual(f.steps, [`window ${id} jobs/${LI} linkedin.com`, `end ${id}`, `endWindow ${id}`, `ended ${id}`]);
    } finally { w.close(); }
  }
});

test("C13, the job window: the job stays queued until its window opens and is running from the window's open; the next job waits one_at_a_time until the last job's endWindow (job_end) ended; test.sample-pdf opens no window", async () => {
  let opened!: (o: WindowOutcome) => void;
  const f = fakeWindows({ outcomes: [new Promise<WindowOutcome>((r) => { opened = r; })] });
  let endNow!: () => void;
  f.holdEnd(new Promise<void>((r) => { endNow = r; }));
  const w = await world({ engine: { browser: UP, pages: f.pages, kinds: kindRegistry({ [LI]: async (ctx) => { await ctx.pages!.open(String(ctx.params.url), { signal: ctx.signal }); return { file: SAMPLE_PDF }; } }) } });
  try {
    const a = w.submit(PROD.key, LI, "w-1");
    await flush();
    w.clock.now += 3000;
    const b = w.submit(STAGING.key, TS, "w-2");
    await flush();
    const wait = (id: string, key = PROD.key) => w.call("GET", `/jobs/v1/jobs/${id}`, key).json;
    assert.deepEqual([wait(a.json.job_id).state, wait(a.json.job_id).wait_reason, wait(b.json.job_id, STAGING.key).wait_reason], ["queued", null, "one_at_a_time"], "queued while its window opens");
    opened({ t: "open" });
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).started_at], ["done", iso(T0)], "started_at is the window's open (its turn), not the job's end");
    assert.equal(wait(b.json.job_id, STAGING.key).wait_reason, "one_at_a_time", "the next job waits for the job_end");
    endNow();
    await flush();
    w.engine.tick();
    await flush();
    assert.equal(recOf(w, b.json.job_id).state, "running", "test.sample-pdf runs after the job_end");
    assert.ok(!f.steps.some((x) => x.includes(b.json.job_id)), "a kind with no sites opens no window");
    assert.deepEqual(f.steps.filter((x) => x.includes(a.json.job_id)), [`window ${a.json.job_id} jobs/${LI} linkedin.com`, `open ${a.json.job_id}`, `end ${a.json.job_id}`, `endWindow ${a.json.job_id}`, `ended ${a.json.job_id}`]);
  } finally { w.close(); }
});

test("C13, private_window: while another holder has the one private window the job waits private_window (no failure, the next job one_at_a_time); the receiver's 'another private window is open' keeps it queued and it tries again after WINDOW_RETRY_MS; a hold ends the wait for the window", async () => {
  let free!: () => void;
  const f = fakeWindows({ locked: new Promise<void>((r) => { free = r; }), outcomes: [{ t: "wait", reason: "private_window" }, { t: "open" }] });
  const w = await world({ engine: { browser: UP, pages: f.pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "p-1");
    w.clock.now += 1000;
    const b = w.submit(STAGING.key, TS, "p-2");
    await flush();
    const wait = (id: string, key = PROD.key) => w.call("GET", `/jobs/v1/jobs/${id}`, key).json;
    assert.deepEqual([wait(a.json.job_id).wait_reason, wait(a.json.job_id).not_before, wait(b.json.job_id, STAGING.key).wait_reason], ["private_window", null, "one_at_a_time"]);
    free();
    await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, wait(a.json.job_id).wait_reason], ["queued", "private_window"], "the receiver's refusal: no failure");
    assert.ok(w.logs.includes(`jobs: job ${a.json.job_id} (${LI}) waits private_window`));
    w.engine.tick();
    await flush();
    assert.equal(f.steps.filter((x) => x.startsWith("window")).length, 1, "no new try before WINDOW_RETRY_MS");
    w.clock.now += WINDOW_RETRY_MS;
    w.engine.tick();
    await flush(); await flush();
    assert.equal(f.steps.filter((x) => x.startsWith("window")).length, 2);
    assert.equal(recOf(w, a.json.job_id).state, "done");
  } finally { w.close(); }
  // A hold while the job waits for the window: the wait ends, the job waits operator_hold, and nothing of it stays.
  const g = fakeWindows({ locked: new Promise<void>(() => {}) });
  const h = await world({ engine: { browser: UP, pages: g.pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = h.submit(PROD.key, LI, "p-3");
    await flush();
    h.op({ op: "jobs_hold", hold: true });
    await flush(); await flush();
    assert.deepEqual([h.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key).json.wait_reason, g.steps.at(-1)], ["operator_hold", `ended ${a.json.job_id}`]);
    assert.ok(g.steps.includes(`aborted ${a.json.job_id}`));
  } finally { h.close(); }
});

test("C13, a job window that fails: browser_error with started_at the window's open when a window may be open (its endWindow runs before the next job), else the time of the failure", async () => {
  for (const opened of [true, false]) {
    let endNow!: () => void, fail!: () => void;
    const f = fakeWindows({ outcomes: [new Promise<WindowOutcome>((r) => { fail = () => r({ t: "failed", opened, why: "the job window did not get the kind's cookies (cookies failed)" }); })] });
    f.holdEnd(new Promise<void>((r) => { endNow = r; }));
    const w = await world({ engine: { browser: UP, pages: f.pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
    try {
      const a = w.submit(PROD.key, LI, "f-1");
      await flush();
      w.clock.now += 2000;
      const b = w.submit(STAGING.key, TS, "f-2");
      fail();
      await flush();
      const r = recOf(w, a.json.job_id);
      assert.deepEqual([r.state, r.code, r.started_at, r.ended_at], ["failed", "browser_error", iso(opened ? T0 : T0 + 2000), iso(T0 + 2000)]);
      assert.ok(w.logs.some((l) => l === `jobs: job ${a.json.job_id} (${LI}): its job window did not open: the job window did not get the kind's cookies (cookies failed)`));
      assert.equal(w.call("GET", `/jobs/v1/jobs/${b.json.job_id}`, STAGING.key).json.wait_reason, opened ? "one_at_a_time" : null);
      endNow();
      await flush();
      assert.deepEqual(f.steps.filter((x) => x.includes(a.json.job_id)), [`window ${a.json.job_id} jobs/${LI} linkedin.com`, `end ${a.json.job_id}`, `endWindow ${a.json.job_id}`, `ended ${a.json.job_id}`]);
    } finally { w.close(); }
  }
});

test("C13, extension_update and incognito_access: the browser's facts hold each queued job of a kind with sites (never test.sample-pdf, no gate, the kind open); jobs_get keeps state ready with their sentences; jobs_waiting at each change and at a daemon's hello; the receiver's 'not allowed in incognito' holds the queue for INCOGNITO_RETRY_MS", async () => {
  const facts = { extension_update: true, incognito_access: true, step: INCOGNITO_STEPS.operator };
  const f = fakeWindows({ outcomes: [{ t: "wait", reason: "incognito_access" }, { t: "open" }] });
  const w = await world({ engine: { browser: { ...UP, window: () => facts }, pages: f.pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "g-1");
    w.clock.now += 1000;
    const c = w.submit(PROD.key, LI, "g-2");
    const b = w.submit(STAGING.key, TS, "g-3");
    await flush();
    const wait = (id: string, key = PROD.key) => w.call("GET", `/jobs/v1/jobs/${id}`, key).json.wait_reason;
    assert.deepEqual([wait(a.json.job_id), wait(c.json.job_id), recOf(w, b.json.job_id).state], ["extension_update", "extension_update", "running"], "each queued job of the kind; test.sample-pdf runs");
    const read = () => w.op({ op: "jobs_get" }) as any;
    const both = `${JOB_WINDOW_TEXTS.extension_update} ${incognitoText(INCOGNITO_STEPS.operator)}`;
    assert.deepEqual([read().data.state, read().data.agent_text, read().data.operator_text, read().data.gates, read().data.kinds.find((k: any) => k.job_kind === LI).state], ["ready", both, both, [], "open"], "both sentences, in the order of the wait reasons");
    assert.deepEqual(w.events.filter((e) => e.ev === "jobs_waiting"), [{ t: "ev", ev: "jobs_waiting", reason: "extension_update", operator_text: JOB_WINDOW_TEXTS.extension_update, at: iso(T0 + 1000) }]);
    facts.extension_update = false;
    w.engine.tick();
    assert.deepEqual([wait(a.json.job_id), read().data.operator_text], ["incognito_access", incognitoText(INCOGNITO_STEPS.operator)]);
    assert.deepEqual(w.events.filter((e) => e.ev === "jobs_waiting").at(-1), { t: "ev", ev: "jobs_waiting", reason: "incognito_access", operator_text: incognitoText(INCOGNITO_STEPS.operator), at: iso(T0 + 1000) });
    const hello: any[] = [];
    w.engine.onHello((ev) => hello.push(ev));
    assert.deepEqual(hello.map((e) => e.reason), ["incognito_access"], "a daemon's hello gets it again");
    facts.incognito_access = false;
    await w.advance(5000);
    w.engine.tick();
    await flush();
    // The receiver says 'not allowed in incognito': the queue waits incognito_access with no failure, then tries again.
    assert.deepEqual([recOf(w, a.json.job_id).state, wait(a.json.job_id), wait(c.json.job_id)], ["queued", "incognito_access", "incognito_access"]);
    w.clock.now += INCOGNITO_RETRY_MS;
    w.engine.tick();
    await flush(); await flush();
    assert.equal(recOf(w, a.json.job_id).state, "done");
    assert.deepEqual(w.events.filter((e) => e.ev === "jobs_waiting").at(-1), { t: "ev", ev: "jobs_waiting", reason: null, operator_text: null, at: iso(T0 + 6000 + INCOGNITO_RETRY_MS) }, "the wait's end");
    assert.deepEqual([read().data.agent_text, read().data.operator_text], ["Triggered jobs are ready.", "Triggered jobs are ready."]);
  } finally { w.close(); }
});

test("C13's O25, the one-time erase: at each tick while the browser is ready, the engine gives the browser the store's jobs of a kind with sites that started and ended (their times and the kind's sites)", async () => {
  const got: unknown[] = [];
  let up = false;
  const ended = (label: string, kind: string, started: string | null, endedAt: string | null): SeedState["jobs"][number] => ({
    caller_id: STAGING.caller_id, params: null,
    job: { job_id: newJobId(Buffer.from(label.padEnd(16, "-"))), kind, client_ref: label, state: endedAt ? "failed" : "queued", code: endedAt ? "not_found" : null, created_at: iso(T0 - 60_000), expires_at: iso(T0 + 3_600_000),
      started_at: started, ended_at: endedAt, purge_at: endedAt ? iso(T0 + 86_400_000) : null, result: null },
  });
  const w = await world({ seed: state(T0, [ended("e-li", LI, iso(T0 - 50_000), iso(T0 - 45_000)), ended("e-ts", TS, iso(T0 - 40_000), iso(T0 - 39_000)), ended("e-q", LI, null, null)]),
    engine: { browser: { ready: () => up, canStart: () => true, start: async () => null, erase: (jobs) => { got.push(jobs); } } } });
  try {
    w.engine.tick();
    assert.deepEqual(got, [], "not while the browser is not ready");
    up = true;
    w.engine.tick();
    assert.deepEqual(got, [[{ started_at: iso(T0 - 50_000), ended_at: iso(T0 - 45_000), sites: ["linkedin.com"] }]]);
  } finally { w.close(); }
});

test("C13, the fix round: the window's open has the job's time from its turn (a window that never opens ends the job browser_error and its window), and a cancel during the open frees it", async () => {
  for (const how of ["time", "cancel"] as const) {
    const steps: string[] = [];
    const pages = (_s: string, _x: readonly string[], job: string): JobPages => ({
      window: async (w) => {
        w.granted();
        await new Promise((r) => w.signal.addEventListener("abort", r, { once: true }));
        steps.push(`aborted ${job}`);
        return { t: "failed", opened: false, why: "the job's time is over" };
      },
      open: async () => { throw new Error("no tab"); },
      end: async () => { steps.push(`end ${job}`); },
      endWindow: async () => { steps.push(`endWindow ${job}`); },
    });
    const w = await world({ engine: { browser: UP, pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
    try {
      const a = w.submit(PROD.key, LI, `t-${how}`);
      await flush();
      const id = a.json.job_id;
      if (how === "time") await w.advance(LIMITS.job_s * 1000);
      else assert.equal(w.call("DELETE", `/jobs/v1/jobs/${id}`, PROD.key).status, 200);
      await flush(); await flush();
      assert.deepEqual([recOf(w, id).state, recOf(w, id).code], how === "time" ? ["failed", "browser_error"] : ["cancelled", "cancelled_by_caller"], how);
      assert.deepEqual(steps, [`aborted ${id}`, `end ${id}`, `endWindow ${id}`], how);
    } finally { w.close(); }
  }
});

test("C13, the fix round: the waits of the window do not flap: after 'not allowed in incognito' the queue keeps incognito_access (and one jobs_waiting) through its tries until a window opens; after 'another private window is open' the job keeps its pages for its next try and logs its wait once", async () => {
  const made: string[] = [];
  const f = fakeWindows({ outcomes: [{ t: "wait", reason: "incognito_access" }, { t: "wait", reason: "incognito_access" }, { t: "open" }] });
  const pages = (s: string, x: readonly string[], job: string) => { made.push(job); return f.pages(s, x, job); };
  const w = await world({ engine: { browser: UP, pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "m3-1");
    await flush();
    const wait = () => w.call("GET", `/jobs/v1/jobs/${a.json.job_id}`, PROD.key).json.wait_reason;
    const reasons: string[] = [wait()];
    for (let i = 0; i < 2; i++) {
      w.clock.now += INCOGNITO_RETRY_MS;
      w.engine.tick();
      reasons.push(wait());
      await flush(); await flush();
    }
    assert.equal(recOf(w, a.json.job_id).state, "done");
    assert.deepEqual(reasons.slice(0, 2), ["incognito_access", "incognito_access"], "the reason stays during each try");
    assert.deepEqual(w.events.filter((e) => e.ev === "jobs_waiting").map((e) => e.reason), ["incognito_access", null], "one wait, one end");
    assert.deepEqual(made, [a.json.job_id], "one pages object for all tries");
  } finally { w.close(); }
  const g = fakeWindows({ outcomes: [{ t: "wait", reason: "private_window" }, { t: "wait", reason: "private_window" }, { t: "open" }] });
  const made2: string[] = [];
  const h = await world({ engine: { browser: UP, pages: (s, x, job) => { made2.push(job); return g.pages(s, x, job); }, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = h.submit(PROD.key, LI, "m3-2");
    await flush();
    for (let i = 0; i < 2; i++) { h.clock.now += WINDOW_RETRY_MS; h.engine.tick(); await flush(); await flush(); }
    assert.equal(recOf(h, a.json.job_id).state, "done");
    assert.equal(h.logs.filter((l) => l === `jobs: job ${a.json.job_id} (${LI}) waits private_window`).length, 1, "its wait logged once");
    assert.deepEqual(made2, [a.json.job_id], "one pages object for all tries");
    assert.deepEqual(g.steps.filter((x) => x.startsWith("endWindow")).length, 1, "one end of its window");
  } finally { h.close(); }
});

test("C13, the fix round: started_at is the window's open when the pages say it (opened), not the time of the job's turn", async () => {
  let open!: () => void;
  const pages = (_s: string, _x: readonly string[], job: string): JobPages => ({
    window: async (w) => { w.granted(); await new Promise<void>((r) => { open = r; }); w.opened?.(); await new Promise<void>((r) => { open = r; }); return { t: "open" }; },
    open: async () => { throw new Error("no tab"); }, end: async () => {}, endWindow: async () => {},
  });
  const w = await world({ engine: { browser: UP, pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "m4-1");
    await flush();
    w.clock.now += 3000;
    open(); await flush();
    w.clock.now += 4000;
    open(); await flush(); await flush();
    assert.equal(recOf(w, a.json.job_id).started_at, iso(T0 + 3000));
  } finally { w.close(); }
});

test("C13, the fix round: after the script's overrun (END_GRACE_MS) the engine still waits, at most END_CLOSE_MS, for the tab's end before endWindow (job_end)", async () => {
  const steps: string[] = [];
  let tabEnded!: () => void;
  const pages = (_s: string, _x: readonly string[], job: string): JobPages => ({
    window: async (w) => { w.granted(); return { t: "open" }; },
    open: async () => { throw new Error("no tab"); },
    end: () => new Promise<void>((r) => { tabEnded = () => { steps.push(`end ${job}`); r(); }; }),
    endWindow: async () => { steps.push(`endWindow ${job}`); },
  });
  const w = await world({ engine: { browser: UP, pages, kinds: kindRegistry({ [LI]: () => new Promise(() => {}) }) } });
  try {
    const a = w.submit(PROD.key, LI, "m6-1");
    await flush();
    await w.advance(LIMITS.job_s * 1000);
    await w.advance(END_GRACE_MS);
    assert.deepEqual(steps, [], "no job_end while the tab's end runs");
    tabEnded();
    await flush();
    assert.deepEqual(steps, [`end ${a.json.job_id}`, `endWindow ${a.json.job_id}`]);
  } finally { w.close(); }
});

test("C13, a job window that a failed job_end left: jobs_get keeps state ready and gives its sentence while the browser says it stays", async () => {
  let left: string | null = "timeout";
  const w = await world({ engine: { browser: { ...UP, left: () => left }, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const read = () => (w.op({ op: "jobs_get" }) as any).data;
    assert.deepEqual([read().state, read().agent_text, read().operator_text], ["ready", JOB_WINDOW_TEXTS.left("timeout"), JOB_WINDOW_TEXTS.left("timeout")]);
    left = null;
    assert.equal(read().operator_text, "Triggered jobs are ready.");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ C12's repo profiles: the jobs profile (C13)

const ACTIVE_UNIT: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const SHIM = 4242;
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACME = "acme.web", JOB_SCOPE = `jobs/${LI}`, JOB_LIST = "jobs_linkedin_profile-pdf";
const procStart = (pid: number | "self") => { const st = readFileSync(`/proc/${pid}/stat`, "latin1"); return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]); };
const session = (scope: string, repo: string | null) => ({ scope, repo, roots: [{ pid: process.pid, start: procStart("self") }], cgroup: null, lifetime_id: null, mcp_token: null });

/** A shim on a profile's link for a fake Chrome: its hello, a fake receiver behind its bridge, each main op answered ok unless `ok` refuses it. */
function shimOn(path: string, features: string[], ok: (q: any) => boolean = () => true) {
  const fr = new FakeReceiver();
  const s = connect(path);
  const main: any[] = [];
  s.on("error", () => {});
  let buf = "";
  const open = new Map<string, Buffer[]>();
  s.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const p = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      const key = `${p.ch ?? "main"} ${p.id}`;
      const parts = open.get(key) ?? []; parts.push(Buffer.from(p.b64, "base64")); open.set(key, parts);
      if (parts.length < p.n) continue;
      open.delete(key);
      const q = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (p.ch === "bridge") { fr.output.write(`${JSON.stringify(q)}\n`); continue; }
      main.push(q);
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "job_cookies" ? { count: 2 } : q.op === "job_end" ? { closed: 1 } : {};
      const answer = ok(q) ? { t: "res", id: q.id, ok: true, data } : { t: "res", id: q.id, ok: false, error: "a made-up failure" };
      if (!s.destroyed) s.write(`${JSON.stringify(answer)}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr, main, scopes: () => main.filter((q) => q.op === "set_scopes") };
}

/**
 * The service on the fake unit world with --triggered-jobs: a host gives each fake Chrome (the shared one, acme.web's and
 * jobs') a shim on its own link. The kind linkedin.profile-pdf's script waits for `beforeOpen`, opens the job's tab
 * through the service's own pages and holds it until `gate.open()`. `jobsOk` answers the jobs shim's main ops;
 * `copyGate` holds the shared profile's fetch window of a copy (its shim then has the fetch feature). No real Chrome or
 * Xvfb runs, and no site is opened.
 */
async function jobsService(t: { after: (f: () => Promise<void> | void) => void }, o: { before?: (w: World) => void; jobsOk?: (q: any) => boolean; beforeOpen?: Promise<void>; jobRefusal?: string;
  copyGate?: Promise<void>; seams?: { scopesRetryMs?: number; firstUseWaitMs?: number; jobReadyMs?: number } } = {}) {
  const w = new World();
  const dir = tempDir("tjobs-profiles-");
  mkdirSync(join(dir, "lists"));
  o.before?.(w);
  const tools = new FakeTools();
  const logs: string[] = [];
  const peerOf = { parent: 0 };
  const peerReader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
  const gate = { open: () => {}, opened: 0 };
  const script: JobScript = async (ctx) => {
    await o.beforeOpen;
    const tab = await ctx.pages!.open(String(ctx.params.url), { signal: ctx.signal }).catch((e: Error) => { ctx.log(e.message); throw e; });
    gate.opened++;
    try { await new Promise<void>((r) => { gate.open = r; }); } finally { await tab.close(); }
    return { file: SAMPLE_PDF };
  };
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE_UNIT, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true as const, pid: SHIM }) },
    blanket: { chrome: seams, addressCheck: async () => null, peerReader },
    profiles: { repoScopes: true, chrome: seams, peerReader, addressCheck: async () => null, ...o.seams },
    triggeredJobs: { timeMachine: null, connected: () => true, kinds: kindRegistry({ [LI]: script }) },
  });
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const shims = new Map<string, ReturnType<typeof shimOn>[]>();
  const pids = new Map<string, number>();
  const watched = () => [["main", w.paths.profile, join(dir, "link.sock")], ...[ACME, "jobs"].map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])];
  const host = setInterval(() => {
    for (const [key, profile, sock] of watched()) {
      const c = onProfile(profile), had = pids.get(key) ?? 0, list = shims.get(key) ?? [];
      if (c && c.pid !== had) {
        pids.set(key, c.pid);
        if (key !== "main") peerOf.parent = c.pid;
        list.at(-1)?.s.destroy();
        const sh = key === "main" ? shimOn(sock, ["scopes", JOB_FEATURE, ...(o.copyGate ? [FETCH_FEATURE] : [])]) : shimOn(sock, ["scopes", RECEIVER_REPO_SCOPES, JOB_FEATURE], key === "jobs" ? o.jobsOk : undefined);
        if (o.jobRefusal) sh.fr.jobRefusal = o.jobRefusal;
        if (key === "main" && o.copyGate) {
          // The copy's read: its fetch window waits for the gate; the shared profile has no cookie.
          sh.fr.op = async ({ op, args }) => {
            if (op === "windows.create" && args[2] === "fetch") { await o.copyGate; return { id: 60, state: "normal", focused: false, incognito: true, tabs: [{ id: 61, windowId: 60, incognito: true }] }; }
            if (op === "debugger.attach" && args[0] === 61) return { already: false };
            if (op === "debugger.sendCommand" && args[1] === "Storage.getCookies") return { cookies: [] };
            return undefined;
          };
        }
        list.push(sh);
        shims.set(key, list);
      } else if (!c && had !== 0) { pids.set(key, 0); list.at(-1)?.s.destroy(); }
    }
  }, 5);
  t.after(async () => { clearInterval(host); gate.open(); for (const l of shims.values()) for (const x of l) x.s.destroy(); await s.stop(); w.close(); });
  const engine = s.jobs!.engine!;
  seedJobs(engine, state(Date.now()));
  let n = 0;
  const submit = () => {
    const raw0 = ["Host", "localhost", "Authorization", `Bearer ${PROD.key}`, "Content-Type", "application/json"];
    const a = jobsAnswer(engine, { method: "POST", target: "/jobs/v1/jobs", rawHeaders: raw0, body: Buffer.from(JSON.stringify({ kind: LI, params: { url: LINK }, client_ref: `p-${++n}` })), tooLarge: false });
    assert.equal(a.status, 202, a.body.toString());
    return JSON.parse(a.body.toString()).job_id as string;
  };
  const job = (id: string) => engine.storeForSeed!.records.get(id)!;
  const wait = (id: string) => JSON.parse(jobsAnswer(engine, { method: "GET", target: `/jobs/v1/jobs/${id}`, rawHeaders: ["Host", "localhost", "Authorization", `Bearer ${PROD.key}`], body: Buffer.alloc(0), tooLarge: false }).body.toString()).wait_reason;
  const config = async (extra: Record<string, unknown> = {}) => { await s.state.handle({ ...CONFIG, ...extra } as any); await s.profiles?.part.settled(); };
  const sessions = (items: any[]) => s.state.handle({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: items, remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
  const creates = (key: string) => (shims.get(key) ?? []).flatMap((x) => [...x.fr.sent("tabs.create"), ...x.fr.sent("windows.create")]);
  const prefs = (profile: string) => JSON.parse(readFileSync(join(profile, "Default", "Preferences"), "utf8"));
  return Object.assign(s, { w, dir, logs, gate, engine, submit, job, wait, config, sessions, creates, prefs, onProfile, profileOf, shim: (key: string) => shims.get(key)?.at(-1), shims, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}` });
}

test("with repo profiles a job's tab opens in the profile jobs and never in an agent's profile; the jobs profile's set_scopes keeps the job's scope with its kind's list; history saving off goes only into the jobs profile; an agent's tab holds no job (no browser_restart); without repo profiles the job runs in the shared profile as today", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t, { before: (w) => {
    // The operator's own history setting in acme.web's profile: the jobs profile's write never reaches it.
    const d = join(w.paths.state, "profiles", ACME, "profile", "Default");
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(join(w.paths.state, "profiles"), 0o700);
    chmodSync(join(w.paths.state, "profiles", ACME), 0o700);
    writeFileSync(join(d, "Preferences"), JSON.stringify({ history: { saving_disabled: false } }));
  } });
  await x.config({ max_profiles: 4 });
  await x.sessions([session("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    await a1.send("Target.createTarget", { url: "https://news.example.org/" });
    const id = x.submit();
    await until(() => x.gate.opened === 1, "the job's tab", 30_000);
    assert.equal(x.job(id).state, "running");
    assert.ok(x.onProfile(x.profileOf("jobs")), "the Chrome of the profile jobs");
    assert.equal(x.onProfile(x.w.paths.profile), undefined, "no Chrome of the shared profile");
    assert.deepEqual(x.creates("jobs").map((q) => q.args[1]), [JOB_SCOPE], "the job's one tab, in the profile jobs");
    assert.deepEqual(x.creates(ACME).map((q) => q.args[1]), ["a1"], "the agent's tab only: no tab of the job in acme.web's profile");
    const body = x.shim("jobs")!.scopes().at(-1)!;
    assert.deepEqual([body.lists, body.scopes, body.default, body.operator], [{ [JOB_LIST]: ["linkedin.com"] }, { [JOB_SCOPE]: JOB_LIST }, null, "*"], "the job's scope with its kind's list");
    for (const q of x.shim(ACME)!.scopes()) assert.ok(!Object.hasOwn(q.scopes, JOB_SCOPE), "acme.web's objects never name the job's scope");
    assert.ok(!x.logs.some((l) => l.includes("waits for a stop of the agent browser")), "an agent's tab holds no stop for the job");
    // O25: history saving off only in the jobs profile; acme.web keeps the operator's value; the shared profile's file is not made.
    assert.equal(x.prefs(x.profileOf("jobs")).history?.saving_disabled, true);
    assert.deepEqual(x.prefs(x.profileOf(ACME)).history, { saving_disabled: false });
    assert.equal(existsSync(join(x.w.paths.state, HISTORY_FILE)), false);
    x.gate.open();
    await until(() => x.job(id).state === "done", "the job's end", 30_000);
    await until(() => Object.keys(x.shim("jobs")!.scopes().at(-1)!.scopes).length === 0, "the jobs profile's object without the job's scope", 20_000);
  } finally { await a1.close().catch(() => {}); }
  // Without repo profiles: the job's scope goes on the shared profile's link, as before, and the jobs profile gets nothing.
  await x.config({});
  await until(() => !x.onProfile(x.profileOf("jobs")), "the switch's stop of the jobs Chrome", 20_000);
  const before = x.creates("jobs").length;
  const id2 = x.submit();
  await until(() => x.gate.opened === 2, "the job's tab in the shared profile", 30_000);
  assert.deepEqual(x.creates("main").map((q) => q.args[1]), [JOB_SCOPE]);
  assert.equal(x.creates("jobs").length, before, "nothing in the jobs profile");
  assert.ok(x.shim("main")!.scopes().some((q) => q.scopes[JOB_SCOPE] === JOB_LIST), "the shared link names the job's scope");
  // C12: no history.saving_disabled write into the shared profile (the job window), and no kept value.
  assert.equal(x.prefs(x.w.paths.profile).history, undefined, "the shared profile's start with triggered jobs on writes no history key");
  assert.equal(existsSync(join(x.w.paths.state, HISTORY_FILE)), false);
  x.gate.open();
  await until(() => x.job(id2).state === "done", "the job's end", 30_000);
});

test("C13, the job window through the service: each job's tab is the first tab of a windows.create with the mark job in its scope, the kind's cookies come before the script (job_cookies for linkedin.com), job_end after the tab's end, then end_scope; no session mark; on the jobs Chrome and on the shared Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t);
  const jobsMark = sessionsMark(x.w.paths.state, "jobs"), sharedMark = sessionsMark(x.w.paths.state);
  const marks = () => [existsSync(jobsMark), existsSync(sharedMark)];
  const order = (key: string) => {
    const sh = x.shim(key)!;
    return sh.main.filter((q) => q.op === "job_cookies" || q.op === "job_end").map((q) => (q.op === "job_cookies" ? `cookies ${q.domain}` : "job_end"));
  };
  await x.config({ max_profiles: 4 });
  await x.sessions([]);
  const id = x.submit();
  await until(() => x.gate.opened === 1, "the job's tab on the jobs Chrome", 30_000);
  const w = x.shim("jobs")!.fr.sent("windows.create");
  assert.deepEqual(w.map((q) => q.args), [[{ url: "about:blank", incognito: true, focused: false }, JOB_SCOPE, "job"]], "the job window (Linux: no state)");
  assert.deepEqual(order("jobs"), ["cookies linkedin.com"], "the kind's cookies, before the job's navigation");
  assert.ok(x.shim("jobs")!.fr.jobTabs.has(x.shim("jobs")!.main.find((q) => q.op === "job_cookies").tab), "into the job window's tab");
  assert.equal(x.shim("jobs")!.fr.sent("tabs.create").length, 0, "no tab of the default context");
  assert.deepEqual(marks(), [false, false], "no session mark");
  x.gate.open();
  await until(() => x.job(id).state === "done" && order("jobs").includes("job_end"), "the job's end", 30_000);
  assert.deepEqual(order("jobs"), ["cookies linkedin.com", "job_end"]);
  await x.config({});
  await until(() => !x.onProfile(x.profileOf("jobs")), "the switch's stop of the jobs Chrome", 20_000);
  const id2 = x.submit();
  await until(() => x.gate.opened === 2, "the job's tab on the shared Chrome", 30_000);
  assert.deepEqual(x.shim("main")!.fr.sent("windows.create").map((q) => q.args[2]), ["job"]);
  assert.deepEqual(order("main"), ["cookies linkedin.com"]);
  x.gate.open();
  await until(() => x.job(id2).state === "done" && order("main").includes("job_end"), "the job's end", 30_000);
  assert.deepEqual(marks(), [false, false], "no session mark");
});

// C12, a cause of the whole box with repo profiles: a job's start is a use of the profile jobs, so a job waits
// browser_held while the cause holds, the running jobs Chrome stops, and the job runs once the cause is gone.
test("a cause of the whole box holds a job browser_held with no attempt and stops the running jobs Chrome; once the cause is gone the job runs in the profile jobs again", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 120_000 }, async (t) => {
  const x = await jobsService(t);
  await x.config({ max_profiles: 4 });
  const first = x.submit();
  await until(() => x.gate.opened === 1, "the first job's tab", 30_000);
  x.gate.open();
  await until(() => x.job(first).state === "done", "the first job's end", 30_000);
  assert.ok(x.onProfile(x.profileOf("jobs")), "the jobs Chrome runs");
  const folder = join(x.w.paths.state, "profiles");
  chmodSync(folder, 0o755);
  let id = "";
  try {
    id = x.submit();
    await until(() => !x.onProfile(x.profileOf("jobs")), "the stop of the jobs Chrome", 20_000);
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual([x.job(id).state, x.wait(id)], ["queued", "browser_held"]);
    assert.equal(x.onProfile(x.profileOf("jobs")), undefined, "no start of the profile jobs");
    assert.equal(x.gate.opened, 1);
  } finally { chmodSync(folder, 0o700); }
  await until(() => x.gate.opened === 2, "the job's run once the cause is gone", 30_000);
  assert.ok(x.onProfile(x.profileOf("jobs")), "the profile jobs started again");
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
});

test("the cap and the jobs profile: no cap sentence of jobs while no job is queued; a start of jobs that the cap refuses holds the job browser_held with no attempt; once a profile is idle the job starts jobs (the idle one stops for it); a job that runs is a use of jobs, so the cap refuses an agent's start and never stops the jobs Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t);
  await x.config({ max_profiles: 1 });
  await x.sessions([session("a1", "acme/web")]);
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  // The engine's ticks with no queued job: no cap sentence of the profile jobs.
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!(x.state.status() as any).operator_text.includes("did not start the profile jobs"), "no sentence with no queued job");
  const id = x.submit();
  await flush();
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual([x.job(id).state, x.wait(id)], ["queued", "browser_held"]);
  assert.equal(x.onProfile(x.profileOf("jobs")), undefined, "no attempt: no Chrome of jobs");
  assert.ok(!x.logs.some((l) => l.endsWith("the agent browser did not start")), x.logs.join("\n"));
  assert.ok((x.state.status() as any).operator_text.includes("The agent browser did not start the profile jobs: 1 profiles ran, each in use, and browser.max_profiles is 1."), "C12's cap sentence");
  await a1.close();
  await until(() => x.gate.opened === 1, "the job's run once acme.web is idle", 30_000);
  assert.equal(x.onProfile(x.profileOf(ACME)), undefined, "the idle profile stopped for the start of jobs");
  const refused = await raw(x.url("a1"));
  // The hello lists programs beside repo_profiles, so the cap's refusal names programs (C12, the programs: the cap).
  assert.deepEqual([refused.status, refused.body, refused.headers?.["retry-after"]], [503, CAP_PROGRAMS_TEXT, "60"]);
  assert.ok(x.onProfile(x.profileOf("jobs")), "the jobs Chrome runs on during its job");
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
});

test("C13's incognito_access through the service: a jobs profile whose Preferences file the service cannot change gives the receiver no incognito access; its 'not allowed in incognito' holds the job incognito_access with no failure, and jobs_get says it", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t, { jobRefusal: "not allowed in incognito", before: (w) => {
    const d = join(w.paths.state, "profiles", "jobs", "profile", "Default");
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(join(w.paths.state, "profiles"), 0o700);
    chmodSync(join(w.paths.state, "profiles", "jobs"), 0o700);
    writeFileSync(join(d, "Preferences"), "not a JSON object (made up)");
  } });
  await x.config({ max_profiles: 4 });
  const id = x.submit();
  await until(() => x.wait(id) === "incognito_access", "the wait", 30_000);
  assert.deepEqual([x.job(id).state, x.job(id).code, x.gate.opened], ["queued", null, 0]);
  assert.ok(x.logs.some((l) => l.includes("profile jobs: the Preferences file is not a JSON object") && l.includes("the triggered jobs wait incognito_access")), x.logs.join("\n"));
  const read = (x.engine.op({ t: "req", id: "g", by: { kind: "daemon", user: "ann", via: "daemon" }, op: "jobs_get" } as never) as any).data;
  assert.equal(read.operator_text, incognitoText(INCOGNITO_STEPS.service));
});

test("a set_scopes of the profile jobs that fails goes again after the resend's wait, and the job runs; a job's scope that the profile never confirms ends the job's wait at its bound: the job fails browser_error, not timeout, and jobs is no use any more", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  let refusals = 1;
  const x = await jobsService(t, { seams: { scopesRetryMs: 200, jobReadyMs: 1500 }, jobsOk: (q) => !(q.op === "set_scopes" && Object.hasOwn(q.scopes, JOB_SCOPE) && refusals-- > 0) });
  await x.config({ max_profiles: 4 });
  const id = x.submit();
  await until(() => x.gate.opened === 1, "the job's tab after the resend", 30_000);
  assert.ok(x.shim("jobs")!.scopes().filter((q) => Object.hasOwn(q.scopes, JOB_SCOPE)).length >= 2, "the object went again");
  assert.ok(x.logs.some((l) => l.startsWith("profile jobs: the extension did not confirm the scopes")), x.logs.join("\n"));
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
  refusals = Infinity;
  const at = Date.now();
  const id2 = x.submit();
  await until(() => x.job(id2).state === "failed", "the end of the job's wait", 30_000);
  assert.deepEqual([x.job(id2).code, x.gate.opened], ["browser_error", 1]);
  assert.ok(Date.now() - at < 20_000, "at the wait's bound, well before job_s");
  assert.ok(x.logs.includes(`jobs: job ${id2} (${LI}): its job window did not open: ${JOB_LINK_DOWN}`), x.logs.filter((l) => l.startsWith("jobs:")).join("\n"));
  await until(() => !Object.hasOwn(x.shim("jobs")!.scopes().at(-1)!.scopes, JOB_SCOPE), "the object without the job's scope", 20_000);
  assert.equal(x.profiles!.registry.has("jobs")!.inUse(), false, "jobs is no use after the job");
});

test("a first start of jobs whose copy runs past the first use's wait holds the job with no failure; the start goes on, and the job runs at its end", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  let release!: () => void;
  const copyGate = new Promise<void>((r) => { release = r; });
  const x = await jobsService(t, { copyGate, seams: { firstUseWaitMs: 300 }, before: (w) => { mkdirSync(w.paths.profile, { recursive: true }); } });
  await x.config({ max_profiles: 4, seed_hosts: { jobs: ["example.com"] } });
  await x.sessions([]);
  const id = x.submit();
  await until(() => x.logs.some((l) => l === `jobs: job ${id} (${LI}): the agent browser did not start now (${FIRST_USE_TEXT}); the job waits`), "the job held at the first use's wait", 20_000);
  assert.deepEqual([x.job(id).state, x.job(id).code], ["queued", null]);
  release();
  await until(() => x.gate.opened === 1, "the job's run once the copy ended", 30_000);
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
});

test("a job is a use of jobs from its start, also before its tab opens: the cap refuses an agent's start and does not stop the jobs Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  let go!: () => void;
  const beforeOpen = new Promise<void>((r) => { go = r; });
  const x = await jobsService(t, { beforeOpen });
  await x.config({ max_profiles: 1 });
  await x.sessions([session("a1", "acme/web")]);
  const id = x.submit();
  await until(() => x.job(id).state === "running", "the job's run", 30_000);
  assert.equal(x.profiles!.registry.has("jobs")!.inUse(), true, "a use before the job's tab");
  const refused = await raw(x.url("a1"));
  assert.deepEqual([refused.status, refused.body], [503, CAP_PROGRAMS_TEXT]);
  assert.ok(x.onProfile(x.profileOf("jobs")), "the jobs Chrome runs on");
  go();
  await until(() => x.gate.opened === 1, "the job's tab", 30_000);
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
});

test("a job's end sends end_scope on the link of the profile jobs; while another job's row has the same scope (a late end) no end_scope goes and the object keeps the scope", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t);
  await x.config({ max_profiles: 4 });
  const id = x.submit();
  await until(() => x.gate.opened === 1, "the job's tab", 30_000);
  const port = x.profiles!.kit("jobs")!.link.port;
  const ends: string[] = [], endScope = port.endScope.bind(port);
  port.endScope = (scope: string) => { ends.push(scope); endScope(scope); };
  x.gate.open();
  await until(() => x.job(id).state === "done" && ends.length === 1, "the job's end_scope", 30_000);
  assert.deepEqual(ends, [JOB_SCOPE]);
  const js = x.profiles!.part.jobScopes;
  await js.jobStarts("tj_made_up_a", JOB_SCOPE, ["linkedin.com"]);
  await js.jobStarts("tj_made_up_b", JOB_SCOPE, ["linkedin.com"]);
  js.jobEnds("tj_made_up_a");
  assert.deepEqual(ends, [JOB_SCOPE], "no end_scope while the other row has the scope");
  assert.ok(Object.hasOwn(x.shim("jobs")!.scopes().at(-1)!.scopes, JOB_SCOPE));
  js.jobEnds("tj_made_up_b");
  assert.deepEqual(ends, [JOB_SCOPE, JOB_SCOPE]);
  await until(() => !Object.hasOwn(x.shim("jobs")!.scopes().at(-1)!.scopes, JOB_SCOPE), "the object without the scope", 20_000);
});

test("a start of jobs after a crash of its Chrome writes history saving off again before the next job runs (O25)", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await jobsService(t);
  await x.config({ max_profiles: 4 });
  const id = x.submit();
  await until(() => x.gate.opened === 1, "the job's tab", 30_000);
  x.gate.open();
  await until(() => x.job(id).state === "done", "the job's end", 30_000);
  const file = join(x.profileOf("jobs"), "Default", "Preferences");
  writeFileSync(file, JSON.stringify({ ...x.prefs(x.profileOf("jobs")), history: { saving_disabled: false } }));
  const pid = x.onProfile(x.profileOf("jobs"))!.pid;
  x.w.end(pid);
  await until(() => !x.onProfile(x.profileOf("jobs")), "the crash", 20_000);
  const id2 = x.submit();
  await until(() => x.gate.opened === 2, "the next job's tab", 30_000);
  assert.notEqual(x.onProfile(x.profileOf("jobs"))!.pid, pid, "a new Chrome of jobs");
  assert.equal(x.prefs(x.profileOf("jobs")).history?.saving_disabled, true);
  x.gate.open();
  await until(() => x.job(id2).state === "done", "the next job's end", 30_000);
});

test("C13 on a Mac: a job window that the receiver could not minimize ends the job window_not_minimized; a page's new window that the job cannot follow ends it popup_not_supported at once, before its script ends", async () => {
  const f = fakeWindows({ outcomes: [{ t: "failed", opened: true, why: "job window not minimized", code: "window_not_minimized" }] });
  const w = await world({ engine: { browser: UP, pages: f.pages, kinds: kindRegistry({ [LI]: async () => ({ file: SAMPLE_PDF }) }) } });
  try {
    const a = w.submit(PROD.key, LI, "mac-1");
    await flush(); await flush();
    assert.deepEqual([recOf(w, a.json.job_id).state, recOf(w, a.json.job_id).code], ["failed", "window_not_minimized"]);
  } finally { w.close(); }
  let tell!: (c: "popup_not_supported") => void;
  const g = fakeWindows();
  const pages = (scope: string, sites: readonly string[], job: string): JobPages => ({ ...g.pages(scope, sites, job), failure: () => new Promise((r) => { tell = r; }) });
  const v = await world({ engine: { browser: UP, pages, kinds: kindRegistry({ [LI]: async () => { await new Promise(() => {}); return { file: SAMPLE_PDF }; } }) } });
  try {
    const b = v.submit(PROD.key, LI, "mac-2");
    await flush();
    tell("popup_not_supported");
    await flush(); await flush();
    assert.deepEqual([recOf(v, b.json.job_id).state, recOf(v, b.json.job_id).code], ["failed", "popup_not_supported"]);
  } finally { v.close(); }
});

test("C13: a job that ends download_not_held tells the browser seam once (the Linux status line), and no other code does", async () => {
  for (const [code, told] of [["download_not_held", 1], ["download_timeout", 0], ["browser_error", 0]] as const) {
    let calls = 0;
    const w = await world({ engine: { browser: { ...UP, saveDialog: () => { calls++; } }, kinds: kindRegistry({ [LI]: async () => ({ code }) }) } });
    try {
      const a = w.submit(PROD.key, LI, `held-${code}`);
      await flush(); await flush();
      assert.deepEqual([recOf(w, a.json.job_id).code, calls], [code, told], code);
    } finally { w.close(); }
  }
});
