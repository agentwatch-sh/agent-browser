// Triggered jobs (contract C13, docs/contracts/C13.md) against the vectors of test/vectors/jobs.json: the `steps`, `alone`,
// `queue` and `control` sections run on the service's jobs path and control door in this process (the real job engine
// with the vectors' state, a fixed clock, a temp state folder and no browser), and the steps run again on the fake
// (`--fake --triggered-jobs`). The client here is the gateway's forward: `Host: localhost`, the key, the body's type and
// length. The `gateway` and `boxes` sections belong to the gateway and the caller.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { join } from "node:path";
import { ControlDoor, eventFits, jobsEventFits, type Handler } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { startFake } from "../src/service/fake.ts";
import { JobEngine, type EngineOptions } from "../src/service/jobs/engine.ts";
import { JobsPart } from "../src/service/jobs/part.ts";
import { FAKE_JOBS_STATE, seedJobs, type SeedJob, type SeedState } from "../src/service/jobs/seed.ts";
import { JOB_KIND_NAMES, kindRegistry, profileLink, SAMPLE_PDF } from "../src/service/jobs/kinds.ts";
import * as W from "../src/service/jobs/vocab.ts";
import { JobStore, type JobRecord } from "../src/service/jobs/store.ts";
import { daemonClient, DAEMON_HELLO, type DaemonClient } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/jobs.json", import.meta.url), "utf8"));
const ms = (t: string) => Date.parse(t);
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const EXCLUDED = { isExcluded: async () => true, addExclusion: async () => {} };
const HEADERS = ["content-type", "cache-control", "content-length", "location", "allow", "www-authenticate", "retry-after", "content-disposition", "x-content-sha256"];

type Rig = {
  engine: JobEngine; part: JobsPart; dir: string; logs: string[]; events: any[];
  http(r: any, o?: { asCaller?: boolean }): Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;
  control(line: any): Promise<any>;
  close(): Promise<void>;
};

/** The vectors' state with `given`'s stored values in its place (C13's control vectors). */
function stateWith(given: any = {}): SeedState {
  const s: SeedState = copy(FAKE_JOBS_STATE);
  if (Object.hasOwn(given, "enabled")) s.enabled = given.enabled;
  if (Object.hasOwn(given, "hold")) s.hold = given.hold;
  if (Object.hasOwn(given, "kinds")) s.kinds = given.kinds.map((k: any) => ({ job_kind: k.job_kind, on: k.on, paused: s.kinds.find((x) => x.job_kind === k.job_kind)?.paused ?? null }));
  return s;
}

/** The service's jobs path and control door on a store in a temp state folder: Stage1a with the jobs part, an HTTP server that is the carrier's route. */
async function rig(o: { state?: SeedState; now?: string; snapshots?: boolean; starting?: string | null; windowWait?: string | null; window?: { extension_update: boolean; incognito_access: boolean; step: string; left: string | null }; browserOff?: boolean; controlOff?: boolean; connected?: boolean; dir?: string; seed?: boolean; engine?: Partial<EngineOptions> } = {}): Promise<Rig> {
  const dir = o.dir ?? tempDir("tjobs-");
  const logs: string[] = [];
  const log = (l: string) => logs.push(l);
  const store = await JobStore.open({ stateFolder: dir, create: true, timeMachine: EXCLUDED, log });
  assert.ok(store && !("failed" in store), "the store opens");
  const state = o.state ?? FAKE_JOBS_STATE;
  const now = ms(o.now ?? state.now);
  const ids = [...state.newJobIds];
  const engine = new JobEngine({ store, flag: true, log, clock: () => now, connected: () => o.connected ?? true, newJobId: () => ids.shift()!, ...o.engine });
  if (o.seed !== false) seedJobs(engine, state, { snapshots: o.snapshots, starting: o.starting, windowWait: o.windowWait, browserOff: o.browserOff, controlOff: o.controlOff });
  // The job window's facts (C13's extension_update, incognito_access and a left window), as the fake seeds them.
  if (o.window) engine.seedState({ window: o.window });
  const part = new JobsPart({ engine, log });
  const handler: Handler = new Stage1a({ agentDoor: { url: () => "", state: () => ({ form: "pidfd" }) }, parts: [part], log });
  const door = await ControlDoor.open({ path: join(dir, "run", "control.sock"), admit: async () => ({ ok: true }), handler, log });
  const socket = join(dir, "run", "agent.sock");
  const server: Server = createServer({ requireHostHeader: false }, (req, res) => part.request(req, res));
  await new Promise<void>((r) => server.listen(socket, r));
  let client: DaemonClient | null = null;
  const events: any[] = [];
  const daemon = async () => {
    if (client) return client;
    client = await daemonClient(join(dir, "run", "control.sock"));
    await client.next((l) => l.t === "hello");
    client.send(DAEMON_HELLO);
    client.socket.on("data", () => {});
    return client;
  };
  return {
    engine, part, dir, logs, events,
    http: (r, h = {}) => send(socket, r, h.asCaller === true),
    control: async (line) => {
      const c = await daemon();
      const before = c.lines.length;
      c.send(line);
      const res = await c.answer(line.id);
      // The events of a request come right after its answer.
      await new Promise((r) => setTimeout(r, 20));
      for (const l of c.lines.slice(before)) if (l.t === "ev") events.push(l);
      return res;
    },
    close: async () => {
      engine.stop();
      (client as DaemonClient | null)?.end();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await door.stop();
      if (!o.dir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** One request on a Unix socket: as the gateway forwards it (Host localhost, the key, the body's type and length), or as the caller sent it. */
function send(socketPath: string, r: any, asCaller: boolean): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const body: Buffer | null = r.bodyBytes !== undefined ? Buffer.alloc(r.bodyBytes, 0x20) : r.bodyText !== undefined ? Buffer.from(r.bodyText) : r.body !== null && r.body !== undefined ? Buffer.from(JSON.stringify(r.body)) : null;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.headers as Record<string, string>)) {
    if (asCaller) { if (k !== "content-length") headers[k] = v; continue; }
    if (k === "authorization" || k === "content-type") headers[k] = v;
  }
  if (!asCaller) headers.host = "localhost";
  if (body) headers["content-length"] = String(body.length);
  return new Promise((resolve, reject) => {
    const q = request({ socketPath, method: r.method, path: r.path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers as Record<string, string>, body: Buffer.concat(chunks) }));
    });
    q.on("error", reject);
    q.end(body ?? undefined);
  });
}

/** The answer against the vector's: its status, each header of the list (present exactly when the vector has it), its body. */
function sameAnswer(got: { status: number; headers: Record<string, string>; body: Buffer }, want: any, what: string): void {
  assert.equal(got.status, want.status, `${what}: the status (${got.body.toString().slice(0, 300)})`);
  for (const h of HEADERS) {
    if (h === "content-length" && !Object.hasOwn(want.headers, h)) continue;
    assert.equal(got.headers[h], want.headers[h], `${what}: the header ${h}`);
  }
  if (want.bodyBase64 !== undefined) assert.ok(got.body.equals(Buffer.from(want.bodyBase64, "base64")), `${what}: the file's bytes`);
  else if (want.body === null) assert.equal(got.body.length, 0, `${what}: no body`);
  else assert.deepEqual(JSON.parse(got.body.toString("utf8")), want.body, `${what}: the body`);
}

const records = (engine: JobEngine): Map<string, JobRecord> => new Map(copy([...engine.storeForSeed!.records]));

/** The effects of a control line on the records `before` it: the jobs that it ended, the results that it deleted, and no other change. */
function sameEffects(engine: JobEngine, before: ReadonlyMap<string, JobRecord>, effects: any, what: string): void {
  const recs = engine.storeForSeed!.records;
  const changed = new Set<string>();
  for (const c of effects?.cancelled ?? []) {
    const r = recs.get(c.job_id)!;
    assert.equal(r.state, c.code === "expired" ? "expired" : "cancelled", `${what}: ${c.job_id} ended`);
    assert.equal(r.code, c.code, `${what}: ${c.job_id}'s code`);
    assert.equal(r.params, null, `${what}: no link after the end`);
    changed.add(c.job_id);
  }
  for (const id of effects?.deleted ?? []) { assert.equal(recs.get(id)!.result!.state, "deleted", `${what}: ${id}'s result is deleted`); changed.add(id); }
  assert.deepEqual([...recs.keys()].sort(), [...before.keys()].sort(), `${what}: no job comes or goes`);
  for (const [id, was] of before) if (!changed.has(id)) assert.deepEqual(recs.get(id), was, `${what}: ${id} stays as it was`);
}

async function runSteps(r: Rig, asCaller: boolean, check?: (step: any) => void): Promise<void> {
  const want: any[] = [];
  for (const s of V.steps) {
    if (s.request) sameAnswer(await r.http(s.request, { asCaller }), s.answer, `${s.id}: ${s.note}`);
    else {
      assert.deepEqual(await r.control(s.control), s.res, `${s.id}: ${s.note}`);
      want.push(...(s.effects?.events ?? []));
    }
    check?.(s);
  }
  assert.deepEqual(r.events, want, "the events of the steps, in their order");
}

// ------------------------------------------------------------------ the code's words are the vectors'

test("the code's forms, words, codes, messages, limits, kinds and sample PDF are the vectors', and the fake's state is the vectors' state", () => {
  for (const [name, re] of [["job_id", W.JOB_ID], ["key", W.KEY], ["caller_id", W.CALLER_ID], ["client_ref", W.CLIENT_REF], ["kind", W.KIND_FORM], ["time", W.TIME]] as const) {
    assert.equal(re.source, V.forms[name].pattern, name);
    for (const x of V.forms[name].valid ?? []) assert.match(x, re, `${name}: ${x}`);
    for (const x of V.forms[name].invalid ?? []) assert.doesNotMatch(x, re, `${name}: ${x}`);
  }
  for (const x of V.forms.linkedin_url.valid) assert.ok(profileLink(x), x);
  for (const x of V.forms.linkedin_url.invalid) assert.ok(!profileLink(x), x);
  assert.deepEqual([...W.STATES], V.states);
  assert.deepEqual(W.WAIT_REASONS.map((r) => ({ ...r })), V.waitReasons);
  assert.deepEqual([...W.BOX_GATES], V.boxGates);
  assert.deepEqual([...W.RESULT_STATES], V.resultStates);
  assert.deepEqual([...W.KIND_STATES], V.kindStates);
  assert.deepEqual([W.PAUSED_ON_BOX], V.pauseCodes);
  assert.deepEqual(W.FAILURE_CODES.map((f) => ({ ...f })), V.failureCodes);
  // The job window on a Mac (C13; the job window design, 12): two codes after browser_error, no pause.
  assert.deepEqual(V.failureCodes.slice(-3), [{ code: "browser_error", pauses: false }, { code: "window_not_minimized", pauses: false }, { code: "popup_not_supported", pauses: false }]);
  assert.equal(V.messages.failed.window_not_minimized, "The job window on the Mac did not stay minimized.");
  assert.equal(V.messages.failed.popup_not_supported, "A page of the job used a new window in a way that the job cannot follow.");
  assert.deepEqual(W.END_CODES.map((e) => ({ ...e })), V.endCodes);
  assert.deepEqual(Object.entries(W.ERRORS).map(([code, e]) => ({ code, ...e })), V.errors);
  assert.deepEqual(W.MESSAGES, V.messages);
  const t = V.control.waiting.texts;
  assert.deepEqual([W.JOB_WINDOW_TEXTS.extension_update, W.JOB_WINDOW_TEXTS.incognito_access, W.JOB_WINDOW_TEXTS.private_window, W.JOB_WINDOW_TEXTS.left("<why>"), W.INCOGNITO_STEPS],
    [t.extension_update, t.incognito_access, t.private_window, t.left, t.incognito_steps], "the job window's sentences");
  for (const [k, v] of Object.entries(W.LIMITS)) assert.deepEqual(v, V.limits[k], k);
  assert.deepEqual([...kindRegistry().values()].map((k) => ({ kind: k.kind, sites: [...k.sites], max_result_bytes: k.max_result_bytes, browser: k.browser })), V.kinds);
  assert.deepEqual(JOB_KIND_NAMES, V.kinds.map((k: any) => k.kind));
  assert.equal(SAMPLE_PDF.toString("base64"), V.samplePdf.base64);
  const { note, paramsNote, ...state } = V.state;
  assert.deepEqual(FAKE_JOBS_STATE, state);
});

// ------------------------------------------------------------------ the steps

test("the steps, in their order, on the service's jobs path and control door: each answer, header, body and effect is the vector's", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    let before = records(r.engine);
    await runSteps(r, false, (s) => {
      if (s.control) sameEffects(r.engine, before, s.effects, s.id);
      before = records(r.engine);
    });
    // No log line holds a key, a fingerprint, a link, a handle or a client_ref (C13, the service's jobs path).
    const text = r.logs.join("\n");
    for (const k of V.testKeys) { assert.ok(!text.includes(k.key), "no key in the log"); assert.ok(!text.includes(k.fingerprint), "no fingerprint in the log"); }
    assert.ok(!/linkedin\.com|example-person|read-0001|staging-000/.test(text), `no link, handle or client_ref in the log:\n${text}`);
  } finally { await r.close(); }
});

test("the steps on the fake (--fake --triggered-jobs): the caller's own requests, whose Host the fake makes localhost", { timeout: 60_000 }, async () => {
  const dir = tempDir("tjobs-fake-");
  const logs: string[] = [];
  const agentDoor = join(dir, "door", "agent.sock"), controlDoor = join(dir, "run", "control.sock");
  const f = await startFake({ controlDoor, agentDoor, triggeredJobs: true, log: (l) => logs.push(l), refusedFolders: [] });
  const c = await daemonClient(controlDoor);
  try {
    const hello = await c.next((l) => l.t === "hello");
    assert.ok(hello.features.includes("triggered_jobs") && hello.features.includes("fake"), "the fake's hello has triggered_jobs");
    c.send(DAEMON_HELLO);
    const events: any[] = [];
    const r = {
      http: (q: any, h: { asCaller?: boolean } = {}) => send(agentDoor, q, h.asCaller === true),
      control: async (line: any) => {
        const before = c.lines.length;
        c.send(line);
        const res = await c.answer(line.id);
        await new Promise((x) => setTimeout(x, 20));
        for (const l of c.lines.slice(before)) if (l.t === "ev") events.push(l);
        return res;
      },
      events,
    } as unknown as Rig;
    await runSteps(r, true);
  } finally { c.end(); await f.stop(); rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ alone

test("alone: each single call on a new service with the state of the steps' start and its given values", { timeout: 60_000 }, async () => {
  for (const a of V.alone) {
    const g = a.given;
    if (g.restart) {
      const dir = tempDir("tjobs-restart-");
      const first = await rig({ dir });
      await first.close();
      const again = await rig({ dir, now: g.now, seed: false });
      try {
        for (const line of [
          { t: "req", id: "s1", op: "jobs_kinds", by: { kind: "daemon", user: "ann", via: "daemon" }, enabled: true, kinds: FAKE_JOBS_STATE.kinds.map((k) => ({ job_kind: k.job_kind, on: k.on })) },
          { t: "req", id: "s2", op: "jobs_callers", by: { kind: "daemon", user: "ann", via: "daemon" }, callers: FAKE_JOBS_STATE.callers.map((c) => ({ caller_id: c.caller_id, fingerprint: c.fingerprint, job_kinds: c.job_kinds })) },
          { t: "req", id: "s3", op: "jobs_gates", by: { kind: "daemon", user: "ann", via: "daemon" }, gates: { quiet_until: null, battery: false } },
        ]) assert.equal((await again.control(line)).ok, true, line.op);
        sameAnswer(await again.http(a.request), a.answer, `${a.id}: ${a.note}`);
      } finally { await again.close(); rmSync(dir, { recursive: true, force: true }); }
      continue;
    }
    const sizes = Object.hasOwn(g, "store_bytes") ? { bytes: g.store_bytes, reserved: g.reserved_bytes } : null;
    const r = await rig({ now: g.now, snapshots: g.snapshots, engine: sizes ? { storeSizes: () => sizes } : {} });
    try { sameAnswer(await r.http(a.request), a.answer, `${a.id}: ${a.note}`); } finally { await r.close(); }
  }
});

// ------------------------------------------------------------------ queue

const RUNNING_ID = "tj_aaaaaaaaaaaaaaaaaaaaaaaaaa";
/** A queue case as a state: the staging caller (both kinds) has every job; each kind is on; the case's pauses, hold and gates. */
function queueState(c: any): { state: SeedState; starting: string | null; windowWait: string | null } {
  const staging = FAKE_JOBS_STATE.callers[1];
  const job = (j: any, state: "queued" | "running", n: number): SeedJob => ({
    caller_id: staging.caller_id, params: { url: "https://www.linkedin.com/in/example-person-1a2b3c" },
    job: { job_id: j.job_id, kind: j.kind, client_ref: `q-${n}`, state, code: null, created_at: j.created_at, expires_at: j.expires_at, started_at: state === "running" ? c.now : null, ended_at: null, purge_at: null, result: null },
  });
  const g = c.given;
  const jobs = g.queue.map((j: any, i: number) => job(j, "queued", i));
  if (g.running) jobs.push(job({ job_id: RUNNING_ID, kind: g.running.kind, created_at: c.now, expires_at: "2026-12-10T00:00:00Z" }, "running", 99));
  const state: SeedState = {
    now: c.now, enabled: true, hold: g.hold, callers: [{ caller_id: staging.caller_id, fingerprint: staging.fingerprint, job_kinds: ["linkedin.profile-pdf", "test.sample-pdf"] }],
    kinds: ["linkedin.profile-pdf", "test.sample-pdf"].map((k) => ({ job_kind: k, on: true, paused: g.paused.includes(k) ? { code: "paused_on_box", at: c.now } : null })),
    gates: { quiet_until: g.quiet_until, battery: g.battery, at: g.gates_at }, jobs, newJobIds: [],
  };
  // The agent browser starts for the first job that can start, or its window waits: the oldest one of a kind that is not
  // paused or held (browser_held, and the job window's extension_update and incognito_access).
  const def = (kind: string) => V.kinds.find((k: any) => k.kind === kind);
  const held = (kind: string) => (g.browser_held && def(kind).browser) || ((g.extension_update || g.incognito_access) && def(kind).browser && def(kind).sites.length > 0);
  const first = [...g.queue].filter((j: any) => ms(j.expires_at) > ms(c.now) && !g.paused.includes(j.kind) && !held(j.kind))
    .sort((a: any, b: any) => (a.created_at !== b.created_at ? (a.created_at < b.created_at ? -1 : 1) : a.job_id < b.job_id ? -1 : 1))[0];
  return { state, starting: g.browser_starting && !g.running && first ? first.job_id : null, windowWait: g.private_window && !g.running && first ? first.job_id : null };
}

test("queue: each case's queued jobs give the vector's state, wait_reason, not_before and poll_after_s on the jobs path", { timeout: 60_000 }, async () => {
  const key = V.testKeys[1].key;
  for (const c of V.queue.cases) {
    const { state, starting, windowWait } = queueState(c);
    const window = c.given.extension_update || c.given.incognito_access ? { extension_update: c.given.extension_update, incognito_access: c.given.incognito_access, step: W.INCOGNITO_STEPS.service, left: null } : undefined;
    const r = await rig({ state, now: c.now, starting, windowWait, window, browserOff: c.given.browser_off, controlOff: c.given.browser_held, connected: c.given.connected });
    try {
      for (const e of c.expect) {
        const got = await r.http({ method: "GET", path: `/jobs/v1/jobs/${e.job_id}`, headers: { authorization: `Bearer ${key}` }, body: null });
        assert.equal(got.status, 200, `${c.id}: ${e.job_id}`);
        const j = JSON.parse(got.body.toString());
        assert.deepEqual({ job_id: j.job_id, state: j.state, wait_reason: j.wait_reason, not_before: j.not_before, poll_after_s: j.poll_after_s }, e, `${c.id}: ${c.note}`);
      }
    } finally { await r.close(); }
  }
});

// ------------------------------------------------------------------ control

const appliedOf = (engine: JobEngine, op: string) => {
  const a = engine.storeForSeed!.approvals;
  return op === "jobs_callers" ? { callers: a.callers } : op === "jobs_kinds" ? { enabled: a.enabled, kinds: a.kinds } : op === "jobs_hold" ? { hold: a.hold } : undefined;
};

test("control: each line that breaks a field rule of the additions gets bad request, and the store keeps its old approvals; 16 callers are the limit", { timeout: 60_000 }, async () => {
  const r = await rig();
  try {
    const before = copy(r.engine.storeForSeed!.approvals);
    for (const b of V.control.badRequests) assert.deepEqual(await r.control(b.req), b.res, b.note);
    assert.deepEqual(r.engine.storeForSeed!.approvals, before, "no bad line changed the approvals");
    const caller = (n: number) => ({ caller_id: `jc_${"a".repeat(24)}${"abcdefghijklmnopqrstuvwxyz"[n]}a`, fingerprint: n.toString(16).padStart(64, "0"), job_kinds: ["test.sample-pdf"] });
    const many = (n: number) => Array.from({ length: n }, (_, i) => caller(i));
    assert.equal(V.control.maxCallers, 16);
    assert.deepEqual(await r.control({ t: "req", id: "m17", op: "jobs_callers", by: { kind: "operator", user: "ann", via: "web" }, callers: many(17) }), { t: "res", id: "m17", ok: false, error: "bad request" });
    assert.deepEqual(await r.control({ t: "req", id: "m16", op: "jobs_callers", by: { kind: "operator", user: "ann", via: "web" }, callers: many(16) }), { t: "res", id: "m16", ok: true, data: {} });
    assert.equal(r.engine.storeForSeed!.approvals.callers.length, 16);
  } finally { await r.close(); }
});

test("control: each cell of the provenance table, and the replay at a connect, on a new service with the given stored values: the answer, the applied approvals and the effects", { timeout: 120_000 }, async () => {
  for (const v of [...V.control.provenance, ...V.control.replay]) {
    const what = `${v.req.op} by ${v.req.by.kind}${v.change ? ` (${v.change})` : ""}${v.note ? `: ${v.note}` : ""}`;
    const r = await rig({ state: stateWith(v.given) });
    try {
      const before = records(r.engine);
      assert.deepEqual(await r.control(v.req), v.res, what);
      if (v.applied) assert.deepEqual(appliedOf(r.engine, v.req.op), v.applied, `${what}: the applied approvals`);
      sameEffects(r.engine, before, v.effects, what);
      assert.deepEqual(r.events, v.effects?.events ?? [], `${what}: the events`);
    } finally { await r.close(); }
  }
});

test("control: a C12 config and a Stop: control false sets no hold and gives browser_held until control true, enabled false gives browser_off until enabled true, a Stop holds, and only the operator releases", { timeout: 60_000 }, async () => {
  const r = await rig();
  const li = V.state.jobs.find((j: any) => j.job.state === "queued" && j.job.kind === "linkedin.profile-pdf").job.job_id;
  try {
    let n = 0;
    for (const l of V.control.configStop.lines) {
      if (l.config) {
        const line = { t: "req", id: `cfg${++n}`, op: "config", by: l.by, enabled: l.config.enabled, control: l.config.control, chrome_bin: null, chrome_args: [] };
        assert.equal((await r.control(line)).ok, true, l.note);
      } else assert.deepEqual(await r.control(l.req), l.res, l.note);
      const read = await r.control({ t: "req", id: `get${n++}`, op: "jobs_get", by: { kind: "daemon", user: "ann", via: "daemon" } });
      assert.equal(r.engine.storeForSeed!.approvals.hold, l.hold, `${l.note}: the stored hold`);
      assert.equal(read.data.gates.includes("browser_off"), l.browser_off, `${l.note}: browser_off`);
      assert.equal(read.data.gates.includes("operator_hold"), l.hold, `${l.note}: the hold gate`);
      const wait = read.data.jobs.find((j: any) => j.job_id === li).wait_reason;
      if (l.browser_held) assert.equal(wait, "browser_held", `${l.note}: browser_held`);
      else assert.notEqual(wait, "browser_held", `${l.note}: no browser_held`);
    }
  } finally { await r.close(); }
});

test("control: the job window's jobs_get answers: state ready, and each sentence that applies in the order of the wait reasons (extension_update, incognito_access with the access check's step, a left job window); the engine's jobs_waiting events are the vectors'", { timeout: 30_000 }, async () => {
  for (const c of V.control.waiting.cases) {
    const r = await rig({ window: { ...c.given, step: W.INCOGNITO_STEPS[c.given.step as "service" | "operator"] } });
    try {
      const a = await r.control({ t: "req", id: "w", op: "jobs_get", by: { kind: "token", user: "ann", via: "cli" } });
      assert.deepEqual({ state: a.data.state, agent_text: a.data.agent_text, operator_text: a.data.operator_text }, c.read, c.note);
    } finally { await r.close(); }
  }
  const events = V.control.events.filter((e: any) => e.ev.ev === "jobs_waiting").map((e: any) => e.ev);
  assert.deepEqual(events.map((e: any) => e.reason), ["extension_update", "incognito_access", "incognito_access", null]);
  for (const [i, given] of [[0, { extension_update: true, incognito_access: false, step: W.INCOGNITO_STEPS.service }], [1, { extension_update: false, incognito_access: true, step: W.INCOGNITO_STEPS.service }],
    [2, { extension_update: false, incognito_access: true, step: W.INCOGNITO_STEPS.operator }]] as const) {
    const r = await rig({ window: { ...given, left: null } });
    const got: any[] = [];
    r.engine.attach((ev) => got.push(ev));
    try {
      r.engine.tick();
      assert.deepEqual(got, [events[i]], `the event of ${events[i].reason}`);
      r.engine.seedState({ window: null });
      r.engine.tick();
      assert.deepEqual(got[1], events[3], "the wait's end");
    } finally { await r.close(); }
  }
});

test("control: the event vectors fit the event table of the additions (never C12's own), and a stop code's pause at a job's end sends the first shape, with by null", { timeout: 30_000 }, async () => {
  for (const e of V.control.events) { assert.ok(jobsEventFits(e.ev), e.note); assert.ok(!eventFits(e.ev), `${e.note}: no C12 event`); }
  assert.ok(!jobsEventFits({ ...V.control.events[0].ev, by: "x" }), "a by that is neither null nor provenance");
  for (const bad of [{ reason: "private_window" }, { reason: null, operator_text: "x" }, { reason: "extension_update", operator_text: null }, { by: null }])
    assert.ok(!jobsEventFits({ ...V.control.events[2].ev, ...bad }), `jobs_waiting: ${JSON.stringify(bad)}`);
  const state: SeedState = copy(FAKE_JOBS_STATE);
  state.kinds = state.kinds.map((k) => ({ ...k, paused: null }));
  state.jobs = [];
  // The run's own wait ends at once; the wait of job_s never ends, so the script answers first.
  const sleep = (ms: number, signal: AbortSignal) => (ms >= 120_000 ? new Promise<void>((_, no) => signal.addEventListener("abort", () => no(new Error("aborted")))) : Promise.resolve());
  const r = await rig({ state, engine: { sleep } });
  const got: any[] = [];
  r.engine.attach((ev) => got.push(ev));
  try {
    const a = await r.http({ method: "POST", path: "/jobs/v1/jobs", headers: { authorization: `Bearer ${V.testKeys[1].key}`, "content-type": "application/json" }, body: { kind: "test.sample-pdf", params: { url: "https://www.linkedin.com/in/example-person-7a8b9c", fail_with: "captcha" }, client_ref: "staging-0009" } });
    assert.equal(a.status, 202);
    await new Promise((x) => setTimeout(x, 50));
    const want = V.control.events[0].ev;
    assert.equal(got.length, 1);
    assert.deepEqual(Object.keys(got[0]), Object.keys(want), "the first shape's keys, in their order");
    assert.deepEqual({ ...got[0], at: want.at }, want);
    assert.equal(got[0].at, FAKE_JOBS_STATE.now, "at: the job's end");
  } finally { await r.close(); }
});
