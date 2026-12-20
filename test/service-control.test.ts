// The service's control door (contract C12, docs/contracts/C12.md; board ab-v16.94.2, stage 1a of the self-contained
// agent browser): the lines, the hellos, the order of the checks, the line limit, the log rule and the event stream,
// for the stage 1a service and for its fake (`--fake`), against the vectors of test/vectors/control.json. The door
// runs in this process with an admission that admits each connection; test/service-admission.test.ts checks the
// admission with real processes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { addressesMarked, CONTEXT_ROOTS_FEATURE, CONTEXT_ROOTS_MAX, CONTROL_MAX_LINE, ControlDoor, encodeLine, eventFits, fieldFits, forFeature, OPS, SIGN_INS_AGENT_OPS, SIGN_INS_USERNAME_OPS, type Admit, type Handler } from "../src/service/control.ts";
import { NO_SCOPE } from "../src/relay/peer.ts";
import { commitOf, defaultControlDoor, LATER_OPS, packageInfo, serviceHello, serviceParts, Stage1a, STAGE_1A_OPS, STAGE_1A_TEXTS, STAGE_1B2_OPS } from "../src/service/service.ts";
import type { ScopeFiles } from "../src/relay/scope-files.ts";
import { STAGE_1C_OPS } from "../src/service/stage1c.ts";
import { STAGE_1B1_OPS } from "../src/service/unit/part.ts";
import { SignInsPart, STAGE_1E1_OPS } from "../src/service/signins/part.ts";
import { LEASE_OPS } from "../src/service/lease.ts";
import { FAKE_STATE, FakeService, serviceRunFolders, startFake } from "../src/service/fake.ts";
import { closesWithin, DAEMON_HELLO, daemonClient, sleep, type DaemonClient } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const keysOf = (o: object) => Object.keys(o).sort();
const READ_KEYS: Record<string, string[]> = {
  // The key remote comes only with the hello's remote_scopes (C12's feature rule; stage 5 T4): stage 1a's service has none.
  status: ["agent_text", "chrome_kind", "chrome_pid", "chrome_version", "endpoint", "extension_version", "last_stop", "lists", "mcp", "operator_text", "prompts", "sessions", "state", "update"],
  endpoint: ["url"],
};
const AGENT_DOOR = "/run/user/1000/agent-browser/cdp.sock";
const admitAll: Admit = async () => ({ ok: true });

type Door = { door: ControlDoor; path: string; logs: string[]; close: () => Promise<void> };
async function openDoor(handler: Handler, o: { admit?: Admit; maxLine?: number } = {}): Promise<Door> {
  const dir = tempDir("ab-ctl-");
  const path = join(dir, "control.sock");
  const logs: string[] = [];
  let door: ControlDoor;
  // The folder goes also when the open throws (N10).
  try { door = await ControlDoor.open({ path, admit: o.admit ?? admitAll, handler, log: (l) => logs.push(l), maxLine: o.maxLine }); }
  catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
  return { door, path, logs, close: async () => { await door.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
const stage1a = () => new Stage1a({ agentDoor: { url: (scope) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${scope}`, state: () => ({ form: "pidfd" }) } });
/** Stage 1a with a part that lists remote_scopes (stage 5 T4: the MCP part, while its carrier rule can run), so status gives remote. */
const stage1aRemote = () => new Stage1a({ agentDoor: { url: (scope) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${scope}`, state: () => ({ form: "pidfd" }) }, parts: [{ ops: {}, features: () => ["remote_scopes"] }] });

/** A client past the hellos: the service's hello first, then the daemon's. */
async function hello(path: string): Promise<{ c: DaemonClient; hello: any }> {
  const c = await daemonClient(path);
  const h = await c.next();
  c.send(DAEMON_HELLO);
  return { c, hello: h };
}

// ------------------------------------------------------------------ the hello

test("the service's hello is its first line after the admission: v 1, side service, the package's version, the commit that it runs, and the features ([] for stage 1a, [\"fake\",\"mcp_token\",\"remote_scopes\",\"sign_ins\"] with commit null for the fake)", async () => {
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  assert.deepEqual(packageInfo(), { version: VERSION, commit: head }, "this checkout's version and commit");
  const real = await openDoor(stage1a());
  const fake = await openDoor(new FakeService({}));
  try {
    const a = await daemonClient(real.path);
    const ha = await a.next();
    assert.deepEqual(ha, { t: "hello", v: 1, side: "service", version: VERSION, commit: head, features: [] });
    assert.equal(a.lines.length, 1, "nothing before the daemon's hello");
    const b = await daemonClient(fake.path);
    const hb = await b.next();
    const vector = control.hellos.find((h: any) => h.line.features.includes("fake")).line;
    assert.deepEqual(hb, { ...vector, version: VERSION }, "the fake's hello: the vector's, with this package's version");
    assert.deepEqual(hb.features, ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs"], "the fake's features: fake, mcp_token (the token design), remote_scopes (stage 5 T4), sign_ins (the stored sign-ins), repo_profiles (the repo profiles) starts_held (the Mac profiles design, 5.6) and programs (the programs)");
    a.end(); b.end();
  } finally { await real.close(); await fake.close(); }
});

test("the commit of the service: a folder named by a 40-hex commit (agentwatch's install), a git checkout's HEAD, else null", () => {
  const dir = tempDir("ab-commit-");
  try {
    const pinned = join(dir, "0123456789abcdef0123456789abcdef01234567");
    mkdirSync(pinned);
    assert.equal(commitOf(pinned), "0123456789abcdef0123456789abcdef01234567");
    const plain = join(dir, "plain");
    mkdirSync(plain);
    assert.equal(commitOf(plain), null);
    assert.equal(commitOf(ROOT), execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim());
    assert.deepEqual(serviceHello("1.2.3", null, ["fake"]), { t: "hello", v: 1, side: "service", version: "1.2.3", commit: null, features: ["fake"] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the daemon's hello: a hello whose side is not daemon or whose v is not 1 closes the connection with no answer; a newer daemon's hello (a field and a feature) is taken; a request before the hello closes it", async () => {
  const d = await openDoor(stage1a());
  try {
    const status = { t: "req", id: "s1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } };
    for (const bad of control.badHellos.filter((h: any) => h.reader === "service")) {
      const c = await daemonClient(d.path);
      await c.next();
      c.send(bad.line); c.send(status);
      assert.equal(await closesWithin(c), true, bad.note);
      assert.equal(c.lines.length, 1, `${bad.note}: no answer`);
    }
    const v2 = await daemonClient(d.path);
    await v2.next();
    v2.send({ ...DAEMON_HELLO, v: 2 }); v2.send(status);
    assert.equal(await closesWithin(v2), true, "a hello with v 2");
    assert.equal(v2.lines.length, 1, "no answer after a hello with v 2");
    const early = await daemonClient(d.path);
    await early.next();
    early.send(status);
    assert.equal(await closesWithin(early), true, "a request before the daemon's hello");
    assert.equal(early.lines.length, 1);
    const newer = await daemonClient(d.path);
    await newer.next();
    newer.send(control.hellos.find((h: any) => h.newer).line);
    newer.send(status);
    assert.equal((await newer.answer("s1")).ok, true, "a newer hello is taken");
    newer.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ the lines

test("a line that is not a JSON object, a request with no string id, or bytes that are not UTF-8 close the connection; a line whose t the service does not know is ignored", async () => {
  const d = await openDoor(stage1a());
  try {
    for (const [what, bytes] of [["not JSON", "{not json\n"], ["an array", "[1]\n"], ["a number", "7\n"], ["null", "null\n"],
      ["a request with no id", JSON.stringify({ t: "req", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } }) + "\n"],
      ["a request with a number id", JSON.stringify({ t: "req", id: 7, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } }) + "\n"],
      ["bytes that are not UTF-8", Buffer.from([0x7b, 0xff, 0xfe, 0x7d, 0x0a])]] as const) {
      const { c } = await hello(d.path);
      c.send(bytes as any);
      assert.equal(await closesWithin(c), true, what);
      assert.equal(c.lines.length, 1, `${what}: no answer`);
    }
    const { c } = await hello(d.path);
    c.send({ t: "later_kind", x: 1 });
    c.send({ t: "res", id: "x", ok: true, data: {} });
    c.send({ t: "ev", ev: "later_event" });
    c.send({ t: "req", id: "k1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    assert.equal((await c.answer("k1")).ok, true, "the connection stays after lines it ignores");
    c.end();
  } finally { await d.close(); }
});

test("each answer and event is one compact UTF-8 line: no ASCII escape of a character that UTF-8 holds", async () => {
  assert.equal(encodeLine({ s: "é✓ü" }), "{\"s\":\"é✓ü\"}\n");
  const handler: Handler = { hello: serviceHello("1.0.0", null, []), has: () => true, handle: () => ({ data: { text: "Größe ✓" } }) };
  const d = await openDoor(handler);
  try {
    const { c } = await hello(d.path);
    c.send({ t: "req", id: "u1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    assert.deepEqual((await c.answer("u1")).data, { text: "Größe ✓" });
    d.door.emit({ t: "ev", ev: "error", op: "import", user: "ann", domain: "bücher.example", counts: {} });
    await c.next((l) => l.t === "ev");
    const raw = c.bytes().toString("utf8");
    assert.ok(raw.includes("Größe ✓") && raw.includes("bücher.example"), "the characters as UTF-8");
    assert.doesNotMatch(raw, /\\u[0-9a-fA-F]{4}/, "no ASCII escape");
    assert.ok(raw.split("\n").slice(0, -1).every((l) => !/\n/.test(l) && !/^\s|\s$/.test(l)), "compact lines");
    c.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ the vectors

/**
 * Run the request vectors and the bad request vectors in their order on one connection; each answer by id. With `status`,
 * a `status` after each vector that has one (board ab-v16.97.11), whose answer's data has the vector's keys.
 */
async function runVectors(path: string, o: { status?: boolean } = {}): Promise<{ c: DaemonClient; answers: Map<string, any> }> {
  const { c } = await hello(path);
  const answers = new Map<string, any>();
  for (const v of [...control.requests, ...control.badRequests]) {
    c.send(v.req);
    answers.set(v.req.id, await c.answer(v.req.id));
    if (!o.status || v.status === undefined) continue;
    c.send({ t: "req", id: `${v.req.id}-status`, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    const data = (await c.answer(`${v.req.id}-status`)).data;
    assert.deepEqual(Object.fromEntries(Object.keys(v.status).map((k) => [k, data[k]])), v.status, `${v.note}: the status after it`);
  }
  return { c, answers };
}
/** The vectors that have a status after them (board ab-v16.97.11). */
const STATUS_PROBES = control.requests.filter((v: any) => v.status !== undefined).length;

test("the fake answers every request vector and every bad request vector as the vectors say, in their order on one connection, and sends the events of its own rules", async () => {
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR }));
  try {
    const { c, answers } = await runVectors(d.path, { status: true });
    for (const v of [...control.requests, ...control.badRequests]) assert.deepEqual(answers.get(v.req.id), v.res, v.note);
    // Each request has one answer, and each status after a vector too.
    assert.ok(STATUS_PROBES >= 1, "a vector with a status after it");
    const res = c.lines.filter((l) => l.t === "res");
    assert.equal(res.length, control.requests.length + control.badRequests.length + STATUS_PROBES, "one answer for each request");
    // The events of the fake's own rules: the allow and the dismissal close the prompts; the stop of a ready browser.
    const evs = c.lines.filter((l) => l.t === "ev");
    const p1 = control.state.prompts[0], p2 = control.state.prompts[1];
    assert.deepEqual(evs, [
      { t: "ev", ev: "prompt", id: "p1", state: "closed", host: p1.host, scope: "web-1", list: p1.list, from: null, warnings: [] },
      { t: "ev", ev: "prompt", id: "p2", state: "closed", host: p2.host, scope: "web-1", list: p2.list, from: null, warnings: [] },
      { t: "ev", ev: "stopped", reason: "stop", by: control.requests.find((v: any) => v.req.id === "r12").req.by },
      // The stored sign-ins: each change of the store's state (s6 open, s25 locked, s29 open, s43 locked, s52 none).
      ...["open", "locked", "open", "locked", "none"].map((state) => ({ t: "ev", ev: "sign_ins", state, pane_key: control.state.sign_ins.pane_key })),
    ]);
    c.end();
  } finally { await d.close(); }
});

// The repo profiles (C12, the fake service): the fake's own lines of the vectors (repoProfiles.fake), on a new fake whose
// clock is the vectors' time. Each line gets its answer, its events in their order (an event of the store's state goes out
// after the answer of an unlock or a set-up, so a status read after each line collects them), and the status's keys of the
// part after it: the cap, the rows, send_profiles with its kept set, the sends, the grant's seals in both ways, start and stop.
test("the fake's repo profiles answer the vectors' fake lines: the cap, the rows by the sessions, send_profiles by the opened records (also while the store is locked), the import per profile with its error event, the grant's seals, start, stop and the way back", async () => {
  const fake = control.repoProfiles.fake;
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR, now: () => new Date(fake.at) }));
  try {
    const { c } = await hello(d.path);
    for (const line of fake.lines) {
      const before = c.lines.length;
      c.send(line.req);
      assert.deepEqual(await c.answer(line.req.id), line.res, line.note);
      c.send({ t: "req", id: `${line.req.id}-status`, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
      const data = (await c.answer(`${line.req.id}-status`)).data;
      const got = c.lines.slice(before);
      assert.deepEqual(got.filter((l) => l.t === "ev"), line.events, `${line.note}: the events`);
      // C12, the send: the error event goes out before the answer line (a stop's event comes after its answer, as before).
      if (line.req.op === "import" && line.events.length) assert.ok(got.findIndex((l) => l.t === "ev") < got.findIndex((l) => l.t === "res"), `${line.note}: the event before the answer`);
      if (line.status === undefined) continue;
      assert.deepEqual(Object.fromEntries(Object.keys(line.status).map((k) => [k, data[k]])), line.status, `${line.note}: the status after it`);
    }
    c.end();
  } finally { await d.close(); }
});

// C12, the fake: a `ready` of a profile with no row of its own is its first start, with its entry of seed_hosts.
test("the fake's first start of a profile: a ready on its standard input keeps a row with the lowest free display and the seed of its entry of seed_hosts (none with no entry); a later seed_hosts changes no row", () => {
  const fake = control.repoProfiles.fake;
  const F = fake.firstStart;
  const service = new FakeService({ agentDoor: AGENT_DOOR, now: () => new Date(fake.at) });
  const run = (lines: any[]) => { for (const l of lines) assert.deepEqual(service.handle(l.req), "error" in l.res ? { error: l.res.error } : { data: l.res.data }, l.req.id); };
  const keysOf8 = (want: Record<string, unknown>) => { const data = (service.handle({ t: "req", id: "s", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } } as any) as any).data; return Object.fromEntries(Object.keys(want).map((k) => [k, data[k]])); };
  run(F.lines);
  for (const ev of F.stdin) { assert.ok(eventFits(ev), "the standard input takes it"); service.observe(ev); }
  assert.deepEqual(keysOf8(F.status), F.status, F.note);
  run(F.later);
  assert.deepEqual(keysOf8(F.statusLater), F.statusLater, `${F.note}: after the later lines`);
  assert.ok(F.status.profiles.some((r: any) => r.seed.state === "done" && !control.repoProfiles.fake.profiles.some((p: any) => p.key === r.key)), "a first start with an entry");
  assert.ok(F.status.profiles.some((r: any) => r.seed.state === "none" && r.state === "ready"), "a first start with no entry");
});

test("the fake's standard input: an event with profile goes to each connection and changes that made-up profile's row; an event with a bad profile is dropped", async () => {
  const fake = control.repoProfiles.fake;
  const service = new FakeService({ agentDoor: AGENT_DOOR, now: () => new Date(fake.at) });
  const by = { kind: "daemon", user: "ann", via: "config" } as const;
  service.handle({ t: "req", id: "c1", op: "config", by, enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: 4 } as any);
  const stopped = { t: "ev", ev: "stopped", reason: "exit", profile: "owner.repo" };
  assert.ok(eventFits(stopped) && !eventFits({ ...stopped, profile: "not a key" }));
  service.observe(stopped);
  const row = (k: string) => ((service.handle({ t: "req", id: "s", op: "status", by: { ...by, via: "daemon" } } as any) as any).data.profiles as any[]).find((r) => r.key === k);
  assert.deepEqual([row("owner.repo").state, row("owner.repo").pid, row("owner.repo").last_stop], ["stopped", null, { reason: "exit", at: fake.at, by: null }]);
  service.observe({ t: "ev", ev: "ready", chrome_pid: 5200, chrome_version: "157.0.7000.1-1", extension_version: "0.3.18", endpoint: { form: "pidfd" }, profile: "owner.repo" });
  assert.deepEqual([row("owner.repo").state, row("owner.repo").pid, row("owner.repo").display], ["ready", 5200, 101]);
});

// C12, the fake: its shared_profile_remove removes nothing (it has no folder); in the shared way its state `ready` stands
// for the shared profile's Chrome that runs.
test("the fake's shared_profile_remove: the refusal of a Chrome that runs in the shared way while its state is ready, {} after a stop by use, and {} with repo profiles", () => {
  const service = new FakeService({ agentDoor: AGENT_DOOR });
  const remove = (id: string) => service.handle({ t: "req", id, op: "shared_profile_remove", by: { kind: "operator", user: "ann", via: "web" } } as any);
  assert.ok(service.has("shared_profile_remove"), "the fake has the op");
  assert.deepEqual(remove("x1"), { error: control.repoProfiles.texts.removeRuns }, "a new fake: the state ready");
  service.observe({ t: "ev", ev: "stopped", reason: "idle" });
  assert.deepEqual(remove("x2"), { data: {} }, "after a stop by use: the state off");
  service.handle({ t: "req", id: "c1", op: "start", by: { kind: "token", user: "ann", via: "cli" } } as any);
  assert.deepEqual(remove("x3"), { error: control.repoProfiles.texts.removeRuns }, "after a start: the state ready again");
  service.handle({ t: "req", id: "c2", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: null, chrome_args: [], max_profiles: 4 } as any);
  assert.deepEqual(remove("x4"), { data: {} }, "with repo profiles");
});

// The programs (C12, the fake's part of the programs): the lines of test/vectors/programs.json on a new fake of each system.
test("the fake's programs answer the vectors' lines on each system: the items' rules, the prefix, program_remove and the rows of status", async () => {
  const V = JSON.parse(readFileSync(new URL("./vectors/programs.json", import.meta.url), "utf8"));
  for (const platform of ["linux", "darwin"] as const) {
    const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR, platform }));
    try {
      const { c, hello: h } = await hello(d.path);
      assert.ok(h.features.includes(V.feature) && h.features.includes("repo_profiles"), "the feature, with repo_profiles");
      for (const line of V[platform]) {
        c.send(line.req);
        const want = JSON.parse(JSON.stringify(line.res).replaceAll("<agent door>", AGENT_DOOR));
        assert.deepEqual(await c.answer(line.req.id), want, `${platform}: ${line.note}`);
        if (line.status === undefined) continue;
        c.send({ t: "req", id: `${line.req.id}-status`, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
        assert.deepEqual((await c.answer(`${line.req.id}-status`)).data.programs, line.status.programs, `${platform}: ${line.note}: the rows`);
      }
      c.end();
    } finally { await d.close(); }
  }
});

// The blanket profile's lines (C12, the blanket profile; board ab-4wh.7): a service whose hello has no feature
// blanket_scope takes the field as a field that it does not know. The real service with the part answers the vectors'
// requests (test/service-blanket-door.test.ts).
test("the vectors' blanket lines: the fake and the stage 1a service have no feature blanket_scope; each answers withoutFeature (no blanket key in status's sessions) and refuses each bad line", async () => {
  const V = control.blanket;
  assert.equal(V.feature, "blanket_scope");
  for (const [name, make] of [["the fake", () => new FakeService({ agentDoor: AGENT_DOOR })], ["stage 1a", stage1a]] as const) {
    const d = await openDoor(make());
    try {
      const { c, hello: h } = await hello(d.path);
      assert.ok(!h.features.includes(V.feature), `${name}: no feature ${V.feature}`);
      for (const v of [...V.withoutFeature, ...V.badRequests]) {
        c.send(v.req);
        assert.deepEqual(await c.answer(v.req.id), v.res, `${name}: ${v.note}`);
        if (!v.sessionKeys) continue;
        c.send({ t: "req", id: `${v.req.id}-status`, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
        const data = (await c.answer(`${v.req.id}-status`)).data;
        assert.ok(data.sessions.length > 0, `${name}: the sessions`);
        for (const r of data.sessions) assert.deepEqual(Object.keys(r), v.sessionKeys, `${name}: ${v.note}: the keys of ${r.scope}`);
      }
      c.end();
    } finally { await d.close(); }
  }
});

// The mark of a session (C12, the mark): agentwatch marks an issue-triage session with `addresses` on its item. Unlike
// `blanket`, the shape step refuses no value of the key; the service reads each value but true as the mark (fail closed).
const MARK_VALUES: unknown[] = [false, true, "false", "", 0, 1, null, [], ["10.0.1.1"], {}, { on: true }];
test("the mark: the shape step takes a session's addresses of every type, also with blanket; addressesMarked reads it as marked unless true or absent; the fake and the stage 1a service answer each such set_sessions {}", async () => {
  const item = { scope: "w", repo: "a/b", roots: [{ pid: 101, start: 5000 }], cgroup: null, lifetime_id: "lt-w", mcp_token: null };
  assert.equal(addressesMarked(item), false, "no key: no mark");
  for (const v of MARK_VALUES) {
    assert.ok(fieldFits("sessions", [{ ...item, addresses: v }]), `the shape step takes ${JSON.stringify(v)}`);
    assert.ok(fieldFits("sessions", [{ ...item, addresses: v, blanket: true }]), `with blanket: ${JSON.stringify(v)}`);
    assert.equal(addressesMarked({ ...item, addresses: v }), v !== true, `the mark of ${JSON.stringify(v)}`);
  }
  assert.ok(!fieldFits("sessions", [{ ...item, addresses: false, blanket: "yes" }]), "blanket keeps its own rule");
  for (const [name, make] of [["the fake", () => new FakeService({ agentDoor: AGENT_DOOR })], ["stage 1a", stage1a]] as const) {
    const d = await openDoor(make());
    try {
      const { c } = await hello(d.path);
      for (const [i, v] of MARK_VALUES.entries()) {
        const id = `mark-${i}`;
        c.send({ t: "req", id, op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [{ ...item, addresses: v }], remote: [], box: { hosts: [], cookie_names: [] } });
        assert.deepEqual(await c.answer(id), { t: "res", id, ok: true, data: {} }, `${name}: ${JSON.stringify(v)}`);
      }
      c.send({ t: "req", id: "mark-st", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
      assert.deepEqual((await c.answer("mark-st")).data.sessions.map((s: any) => s.scope), ["w"], `${name}: the snapshot is in force`);
      c.end();
    } finally { await d.close(); }
  }
});

// The roots of no scope (C12, `context_roots` of set_sessions; board ab-4wh.12): the door checks the field's shape for
// every service (a bad field refuses the whole snapshot, which the service then keeps); only a service whose hello lists
// the feature holds the roots, which the relay's gate takes as roots that admit nothing (Stage1a.contextRoots, NO_SCOPE).
test("the vectors' contextRoots lines: a service with the feature context_roots holds each line's roots of no scope (held) and keeps its old ones at a bad line; the fake and stage 1a alone have no feature and hold none; every service refuses each bad line and a field of more than max roots", async () => {
  const V = control.contextRoots;
  assert.equal(V.feature, CONTEXT_ROOTS_FEATURE);
  assert.equal(V.max, CONTEXT_ROOTS_MAX, "the vectors' limit is the door's");
  const base = V.requests[0].req;
  const roots = (n: number) => Array.from({ length: n }, (_, i) => ({ pid: 2 + i, start: i }));
  const sized = (id: string, n: number) => ({ ...base, id, context_roots: roots(n) });
  const url = (scope: string) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${scope}`;
  const withFeature = () => new Stage1a({ agentDoor: { url, state: () => ({ form: "pidfd" }) }, contextRoots: true });
  for (const [name, make, has] of [["the service (the feature)", withFeature, true], ["the fake", () => new FakeService({ agentDoor: AGENT_DOOR }), false], ["stage 1a alone", stage1a, false]] as const) {
    const handler = make();
    const held = () => (handler instanceof Stage1a ? handler.contextRoots().get(NO_SCOPE) ?? [] : null);
    const d = await openDoor(handler);
    try {
      const { c, hello: h } = await hello(d.path);
      assert.equal(h.features.includes(V.feature), has, `${name}: the feature ${V.feature}`);
      for (const v of has ? V.requests : V.withoutFeature) {
        c.send(v.req);
        assert.deepEqual(await c.answer(v.req.id), v.res, `${name}: ${v.note}`);
        if (held() !== null) assert.deepEqual(held(), v.held, `${name}: ${v.note}: the roots of no scope`);
      }
      // A line with max roots passes; then each bad line, and one with max + 1 roots, gets bad request, and the old
      // snapshot stays (the roots of the line with max roots).
      c.send(sized("cr-max", V.max));
      assert.deepEqual(await c.answer("cr-max"), { t: "res", id: "cr-max", ok: true, data: {} }, `${name}: max roots`);
      const before = held();
      if (before !== null) assert.equal(before.length, has ? V.max : 0, `${name}: the line with max roots`);
      for (const v of [...V.badRequests, { note: "max + 1 roots", req: sized("cr-over", V.max + 1), res: { t: "res", id: "cr-over", ok: false, error: "bad request" } }]) {
        c.send(v.req);
        assert.deepEqual(await c.answer(v.req.id), v.res, `${name}: ${v.note}`);
        assert.deepEqual(held(), before, `${name}: ${v.note}: the old snapshot stays`);
      }
      c.end();
    } finally { await d.close(); }
  }
  // The shape rule by itself (fieldFits), and only on set_sessions: another op ignores the field as one that it does not know.
  assert.ok(fieldFits("context_roots", []) && fieldFits("context_roots", roots(V.max)) && !fieldFits("context_roots", roots(V.max + 1)));
  for (const bad of [null, {}, [null], [{ pid: 1, start: 0 }], [{ pid: 2, start: -1 }], [{ pid: 2 }], [{ pid: 2 ** 53, start: 0 }], [{ pid: 2, start: 0.5 }]]) assert.ok(!fieldFits("context_roots", bad), JSON.stringify(bad));
  const d = await openDoor(stage1a());
  try {
    const { c } = await hello(d.path);
    c.send({ t: "req", id: "st", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" }, context_roots: "no list" });
    assert.equal((await c.answer("st")).ok, true, "status ignores the field");
    c.end();
  } finally { await d.close(); }
});

// Board ab-v16.97.11: while agentwatch's gate browser.sign_ins is off, the daemon's first op of the stored sign-ins at a
// connect is one sign_ins_lock (kind daemon), with no sign_ins before it on that connection and none since the start.
test("the fake answers {} to a sign_ins_lock by the daemon as the first op of the stored sign-ins on a new connection, before any sign_ins since its start; the state stays none and no sign_ins event comes", async () => {
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR }));
  try {
    const { c } = await hello(d.path);
    c.send({ t: "req", id: "g1", op: "sign_ins_lock", by: { kind: "daemon", user: "ann", via: "daemon" } });
    assert.deepEqual(await c.answer("g1"), { t: "res", id: "g1", ok: true, data: {} });
    c.send({ t: "req", id: "g2", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    assert.deepEqual((await c.answer("g2")).data.sign_ins, { state: "none", records: 0, acts: 0, pane_key: control.state.sign_ins.pane_key, stopped: [], unprotected: null });
    // The store still takes its first snapshot after the lock.
    c.send({ t: "req", id: "g3", op: "sign_ins", by: { kind: "daemon", user: "ann", via: "daemon" }, key: null, records: [] });
    assert.deepEqual(await c.answer("g3"), { t: "res", id: "g3", ok: true, data: { records: 0 } });
    await sleep(50);
    assert.deepEqual(c.lines.filter((l) => l.t === "ev"), [], "no event");
    c.end();
  } finally { await d.close(); }
});

// review-112 B5: each case of a protection that does not hold runs on a new fake with that reason (--unprotected).
test("the fake with a protection that does not hold answers each case of the vectors' unprotected, and its status gives the reason", async () => {
  // Board ab-v16.97.2 (open point 5 of PR #112): the case where both protections fail runs with its first reason, dumpable.
  assert.deepEqual(control.unprotected.cases.map((x: any) => x.reason).sort(), ["dumpable", "dumpable", "signal"]);
  for (const k of control.unprotected.cases) {
    const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR, unprotected: k.reason }));
    try {
      const { c } = await hello(d.path);
      for (const v of k.requests) { c.send(v.req); assert.deepEqual(await c.answer(v.req.id), v.res, v.note); }
      c.send({ t: "req", id: "st", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
      assert.deepEqual((await c.answer("st")).data.sign_ins, k.sign_ins, `${k.note}: status`);
      c.end();
    } finally { await d.close(); }
  }
  assert.throws(() => new FakeService({ unprotected: "other" as any }), /dumpable or signal/);
});

// The daemon lead's condition of review-118b: the fake keeps the service's queue and its bound, and a wrong passphrase's 2 s.
test("the fake answers the vectors' busy case: three unlocks wait behind one with the wrong passphrase, which answers 2 s after its turn; the last gets the busy text first, at once", async () => {
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR, now: () => new Date(Date.parse("2026-11-10T20:00:00Z")) }));
  try {
    const { c } = await hello(d.path);
    for (const v of control.busy.first) { c.send(v.req); assert.deepEqual(await c.answer(v.req.id), v.res, v.note); }
    const t0 = Date.now();
    c.send(control.busy.pipelined.map((v: any) => JSON.stringify(v.req)).join("\n") + "\n");
    const busy = await c.answer("busy-8");
    assert.ok(Date.now() - t0 < 500, "the busy text at once");
    assert.deepEqual(busy, control.busy.pipelined[3].res);
    for (const v of control.busy.pipelined) assert.deepEqual(await c.answer(v.req.id, 10_000), v.res, v.note);
    assert.ok(Date.now() - t0 >= 1990, "the wrong passphrase 2 s after its turn");
    assert.deepEqual(c.lines.filter((l) => l.t === "res" && /^busy-[5-8]$/.test(l.id)).map((l) => l.id), control.busy.order);
    c.end();
  } finally { await d.close(); }
});

// review-118 B2 and note 7: the fake keeps a rid as the service does, and it ignores a field that an op does not take.
test("the fake keeps a seal's rid until that seal can no longer open (its at 60 s ahead, the same line at its clock + 121 s), takes no rid of the stale seal, and ignores a record field on an op that takes none", async () => {
  let t = Date.parse("2026-11-10T20:00:00Z");
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR, now: () => new Date(t) }));
  try {
    const { c } = await hello(d.path);
    const OPR = { kind: "operator", user: "ann", via: "web" }, DMN = { kind: "daemon", user: "ann", via: "daemon" };
    const ask = async (id: string, op: string, fields: Record<string, unknown>, by: object = OPR) => { c.send({ t: "req", id, op, by, ...fields }); return c.answer(id); };
    assert.equal((await ask("f1", "sign_ins", { key: control.state.sign_ins.key, records: [] }, DMN)).ok, true);
    const sealed = { text: "aw1:dGVzdCBzZWFsIG9mIHRoZSBmYWtl", sender: "AAAA", rid: "QWhlYWRPZlRoZUNsb2NrMQ", at: "2026-11-10T20:01:00Z" };
    assert.deepEqual((await ask("f2", "sign_ins_unlock", { sealed })).data, {});
    assert.deepEqual((await ask("f3", "sign_ins_lock", { record: {} })).data, {}, "a record field on the lock is ignored");
    t += 121_000;
    assert.equal((await ask("f4", "sign_ins_unlock", { sealed })).error, "the sealed value cannot be opened", "the same line at its clock + 121 s");
    // review-118b open point 3: the fake takes no rid of the vectors' stale seal, as the service takes none of a seal that its time refuses.
    const rid = "U3RhbGVTZWFsUmlkT2ZUaGVGYWtl";
    assert.equal((await ask("f5", "sign_ins_unlock", { sealed: { ...sealed, text: control.state.sign_ins.stale_seal, rid, at: "2026-11-10T20:02:01Z" } })).error, "the sealed value cannot be opened", "the stale seal");
    assert.deepEqual((await ask("f6", "sign_ins_unlock", { sealed: { ...sealed, rid, at: "2026-11-10T20:02:01Z" } })).data, {}, "its rid was not taken");
    c.end();
  } finally { await d.close(); }
});

test("the stage 1a service answers each vector of its five ops as the vectors say, and each vector of another op unsupported (C12's ops of stage 1a); it sends no event", async () => {
  assert.deepEqual([...STAGE_1A_OPS].sort(), ["config", "endpoint", "session_ended", "set_sessions", "status"]);
  // Stage 1c's part adds its seven ops (test/service-stage1c.test.ts), stage 1b part 1's part start and stop
  // (test/service-unit-part.test.ts), stage 1b part 2's part sender (test/service-native.test.ts), and stage 1e part 1's
  // part the stored sign-ins' eight ops (board ab-v16.97.2; test/service-signins.test.ts). No later op is left.
  assert.deepEqual(LATER_OPS, {});
  assert.deepEqual([...STAGE_1B1_OPS], ["start", "stop"]);
  assert.deepEqual([...STAGE_1B2_OPS], ["sender"]);
  assert.deepEqual([...STAGE_1A_OPS, ...STAGE_1C_OPS, ...STAGE_1B1_OPS, ...STAGE_1B2_OPS, ...STAGE_1E1_OPS, ...SIGN_INS_AGENT_OPS, ...SIGN_INS_USERNAME_OPS, ...LEASE_OPS].sort(), Object.keys(OPS).sort(), "each op of C12 once");
  const d = await openDoor(stage1a());
  try {
    const { c, answers } = await runVectors(d.path);
    for (const v of [...control.requests, ...control.badRequests]) {
      const got = answers.get(v.req.id);
      if (!(STAGE_1A_OPS as readonly string[]).includes(v.req.op)) {
        assert.deepEqual(got, { t: "res", id: v.req.id, ok: false, error: "unsupported" }, `${v.note}: stage 1a has no ${v.req.op}`);
      } else if (v.res.ok && Object.hasOwn(READ_KEYS, v.req.op)) {
        assert.equal(got.ok, true, v.note);
        assert.deepEqual(keysOf(got.data), READ_KEYS[v.req.op], `${v.note}: the keys of C12's data`);
      } else assert.deepEqual(got, v.res, v.note);
    }
    assert.equal(c.lines.filter((l) => l.t === "res").length, control.requests.length + control.badRequests.length, "one answer for each request");
    await sleep(50);
    assert.deepEqual(c.lines.filter((l) => l.t === "ev"), [], "no event in stage 1a");
    c.end();
  } finally { await d.close(); }
});

test("board ab-v16.94.28 (review-164 B1): the service's parts on the Mac (serviceParts with darwin true, no sign-ins part) answer each op that no part has unsupported through the control door, and give the end of a name that goes to no part to the stage's files (nameEnded); on Linux the same ops get unsupported and nothing reaches the files", async () => {
  for (const darwin of [true, false]) {
    const ended: string[] = [];
    const files = { nameEnded: (scope: string) => { ended.push(scope); } } as unknown as ScopeFiles;
    const parts = serviceParts({ stage1c: null, part: null, mcp: null, signIns: null, darwin, files: () => files });
    const d = await openDoor(new Stage1a({ agentDoor: { url: (scope) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${scope}`, state: () => ({ form: "pidfd" }) }, parts, foldCase: darwin }));
    try {
      const { c } = await hello(d.path);
      const by = { kind: "daemon", user: "ann", via: "daemon" };
      for (const op of STAGE_1E1_OPS) {
        c.send({ t: "req", id: op, op, by });
        assert.deepEqual(await c.answer(op), { t: "res", id: op, ok: false, error: "unsupported" }, `${darwin ? "the Mac" : "Linux"}: ${op}`);
      }
      // The order of ab-v16.94.26 N1: the snapshot names web-1; then the end of WEB-1, which on the Mac goes to no part.
      c.send({ ...control.requests.find((v: any) => v.req.op === "set_sessions").req, id: "ss" });
      assert.equal((await c.answer("ss")).ok, true);
      c.send({ t: "req", id: "e", op: "session_ended", by, scope: "WEB-1" });
      assert.equal((await c.answer("e")).ok, true);
      assert.deepEqual(ended, darwin ? ["WEB-1"] : [], darwin ? "the Mac: the stage's files get the end" : "Linux: no part of the stage's files");
      c.end();
    } finally { await d.close(); }
  }
});

test("the stage 1a status: state off, the agent's text and the operator's text as two keys (I2), no Chrome fact, the endpoint's form, the MCP state none, the sessions of the last set_sessions after session_ended, no list, no prompt, no stop", async () => {
  assert.doesNotMatch(STAGE_1A_TEXTS.agent_text, /\b(stop|start|restart)/i, "I2");
  assert.notEqual(STAGE_1A_TEXTS.agent_text, STAGE_1A_TEXTS.operator_text);
  const d = await openDoor(stage1a());
  try {
    const { c } = await hello(d.path);
    const by = { kind: "daemon", user: "ann", via: "daemon" };
    c.send({ t: "req", id: "a", op: "status", by: { kind: "token", user: "ann", via: "cli" } });
    const empty = (await c.answer("a")).data;
    assert.deepEqual(empty.sessions, [], "no session before set_sessions");
    c.send(control.requests.find((v: any) => v.req.op === "set_sessions").req);
    c.send({ t: "req", id: "e", op: "session_ended", by, scope: "web-1" });
    c.send({ t: "req", id: "s", op: "status", by });
    c.send({ t: "req", id: "u", op: "endpoint", by, scope: "shell-2" });
    const s = (await c.answer("s")).data;
    assert.deepEqual(s, {
      state: "off", agent_text: STAGE_1A_TEXTS.agent_text, operator_text: STAGE_1A_TEXTS.operator_text,
      chrome_kind: null, chrome_version: null, chrome_pid: null, extension_version: null, update: null,
      endpoint: { form: "pidfd" }, mcp: { state: "none", address: null, sessions: {} },
      sessions: [{ scope: "shell-2", repo: null, list: null, mcp_token: false }, { scope: "web-2", repo: "owner/repo", list: null, mcp_token: false }, { scope: "tool-4", repo: null, list: null, mcp_token: true }], lists: [], last_stop: null, prompts: [],
      // No key remote: stage 1a's hello has no remote_scopes (C12's feature rule; stage 5 T4).
    });
    assert.deepEqual((await c.answer("u")).data, { url: `ws+unix://${AGENT_DOOR}:/devtools/browser/shell-2` });
    c.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ the connection tokens (board ab-v16.94.5; the token design, board ab-v16.94.10)

test("a refused set_sessions (each bad line of mcp_token, b22 to b32) gets the fixed bad request, which echoes no field of the line, and the service and the fake keep their old snapshot", async () => {
  const strs = (x: unknown): string[] => typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap(strs) : x && typeof x === "object" ? Object.values(x).flatMap(strs) : [];
  const r3 = control.requests.find((v: any) => v.req.id === "r3").req;
  const bad = control.badRequests.filter((v: any) => v.req.op === "set_sessions" && /^b(2[2-9]|3[0-2])$/.test(v.req.id));
  assert.equal(bad.length, 11, "the bad lines b22 to b32");
  const own = { kind: "daemon", user: "ann", via: "daemon" };
  const want = r3.sessions.map((s: any) => [s.scope, s.mcp_token !== null]);
  for (const make of [stage1a, () => new FakeService({ agentDoor: AGENT_DOOR })]) {
    const d = await openDoor(make());
    try {
      const { c } = await hello(d.path);
      c.send(r3);
      assert.equal((await c.answer("r3")).ok, true);
      for (const v of bad) {
        c.send(v.req);
        const a = await c.answer(v.req.id);
        assert.deepEqual(a, v.res, v.note);
        // The scan of the answer: no scope, lifetime id, fingerprint or token of the line (each string of 4 characters or more).
        const fields = strs([v.req.sessions, v.req.remote]).filter((s) => s.length >= 4);
        for (const f of fields) assert.ok(!JSON.stringify(a).includes(f), `${v.note}: the answer holds ${f}`);
        c.send({ t: "req", id: `s-${v.req.id}`, op: "status", by: own });
        const s = (await c.answer(`s-${v.req.id}`)).data;
        assert.deepEqual(s.sessions.map((x: any) => [x.scope, x.mcp_token]), want, `${v.note}: the old snapshot stays`);
      }
      c.end();
      // No log line holds a fingerprint or a token of the vectors (C12's log rule).
      const secret = [...control.testTokens.flatMap((t: any) => [t.token, t.fingerprint]), ...bad.flatMap((v: any) => strs([v.req.sessions, v.req.remote]).filter((x) => /^[0-9a-fA-F]{63,65}$|^abt1_/.test(x)))];
      for (const l of d.logs) for (const x of secret) assert.ok(!l.includes(x), `a log line holds ${x}: ${l}`);
    } finally { await d.close(); }
  }
});

// ------------------------------------------------------------------ the remote items of set_sessions (board ab-v16.94.7.1, stage 5 T1)

const NEW_REMOTE_BAD = ["b54", "b55", "b56", "b57", "b58", "b59"];

test("the remote items' field rule (C12; Q8, the service's own fence): <box>/<session> with its box part as box, a list name, a fingerprint never null, at most 64 items of one box", () => {
  const fp = (n: number) => n.toString(16).padStart(64, "0");
  const item = (scope: string, box: string, n: number, o: Record<string, unknown> = {}) => ({ scope, box, list: "mac-grant", mcp_token: fp(n), ...o });
  const ofBox = (box: string, k: number, from = 0) => Array.from({ length: k }, (_, i) => item(`${box}/web-${i + 1}`, box, from + i + 1));
  assert.equal(fieldFits("remote", []), true, "no remote item");
  assert.equal(fieldFits("remote", [item("linuxbox/web-9", "linuxbox", 1)]), true, "one remote item");
  assert.equal(fieldFits("remote", ofBox("linuxbox", 64)), true, "64 items of one box");
  assert.equal(fieldFits("remote", [...ofBox("linuxbox", 64), ...ofBox("buildbox", 64, 64)]), true, "64 items of each of two boxes");
  assert.equal(fieldFits("remote", ofBox("linuxbox", 65)), false, "65 items of one box");
  assert.equal(fieldFits("remote", [...ofBox("buildbox", 1), ...ofBox("linuxbox", 65, 1)]), false, "65 items of one box among others");
  for (const [why, x] of [
    ["no /", item("web-9", "linuxbox", 1)],
    ["two /", item("linuxbox/web/9", "linuxbox", 1)],
    ["a box part that is not box", item("buildbox/web-9", "linuxbox", 1)],
    ["a box part that is box only in another case", item("LinuxBox/web-9", "linuxbox", 1)],
    ["an empty box part", item("/web-9", "", 1)],
    ["a list with a /", item("linuxbox/web-9", "linuxbox", 1, { list: "linuxbox/mac-grant" })],
    ["a list that is no name", item("linuxbox/web-9", "linuxbox", 1, { list: "" })],
    ["a list null", item("linuxbox/web-9", "linuxbox", 1, { list: null })],
    ["a null token", item("linuxbox/web-9", "linuxbox", 1, { mcp_token: null })],
    ["no token", { scope: "linuxbox/web-9", box: "linuxbox", list: "mac-grant" }],
    ["an uppercase token", item("linuxbox/web-9", "linuxbox", 1, { mcp_token: "A".repeat(64) })],
    ["a box that is no string", item("linuxbox/web-9", "linuxbox", 1, { box: 7 })],
  ] as const) assert.equal(fieldFits("remote", [x]), false, why);
  assert.equal(fieldFits("remote", {}), false, "no list");
});

test("the new remote bad lines (b54 to b59) get the fixed bad request, which echoes no field of the line, from the service and the fake; each keeps its old snapshot, and the service's status keeps r16's remote items", async () => {
  const strs = (x: unknown): string[] => typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap(strs) : x && typeof x === "object" ? Object.values(x).flatMap(strs) : [];
  const r16 = control.requests.find((v: any) => v.req.id === "r16").req;
  const bad = control.badRequests.filter((v: any) => NEW_REMOTE_BAD.includes(v.req.id));
  assert.deepEqual(bad.map((v: any) => v.req.id), NEW_REMOTE_BAD, "the new bad lines");
  const boxes = new Set(r16.remote.map((x: any) => x.box));
  assert.equal(boxes.size, 2, "r16: the remote items of two boxes");
  const own = { kind: "daemon", user: "ann", via: "daemon" };
  const wantRemote = r16.remote.map((x: any) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: true }));
  for (const [name, make] of [["service", stage1aRemote], ["fake", () => new FakeService({ agentDoor: AGENT_DOOR })]] as const) {
    const d = await openDoor(make());
    try {
      const { c } = await hello(d.path);
      c.send(r16);
      assert.deepEqual(await c.answer("r16"), { t: "res", id: "r16", ok: true, data: {} }, `${name}: r16`);
      for (const v of bad) {
        c.send(v.req);
        const a = await c.answer(v.req.id);
        assert.deepEqual(a, v.res, `${name}: ${v.note}`);
        for (const f of strs(v.req.remote).filter((s) => s.length >= 4)) assert.ok(!JSON.stringify(a).includes(f), `${name}: ${v.note}: the answer holds ${f}`);
        c.send({ t: "req", id: `s-${v.req.id}`, op: "status", by: own });
        const s = (await c.answer(`s-${v.req.id}`)).data;
        assert.deepEqual(s.sessions.map((x: any) => x.scope), r16.sessions.map((x: any) => x.scope), `${name}: ${v.note}: the old sessions stay`);
        assert.deepEqual(s.remote, wantRemote, `${name}: ${v.note}: the old remote items stay`);
      }
      c.end();
      const secret = [...r16.remote, ...bad.flatMap((v: any) => v.req.remote)].map((x: any) => x.mcp_token).filter((t: unknown) => typeof t === "string");
      for (const l of d.logs) for (const x of secret) assert.ok(!l.includes(x), `${name}: a log line holds ${x}: ${l}`);
    } finally { await d.close(); }
  }
});

test("status: remote holds each remote item of the last set_sessions as {scope, box, list, mcp_token: true}, in its order, never a fingerprint; a snapshot with no remote item empties it (C12, status; with the hello's remote_scopes)", async () => {
  const r3 = control.requests.find((v: any) => v.req.id === "r3").req;
  const r16 = control.requests.find((v: any) => v.req.id === "r16").req;
  const own = { kind: "daemon", user: "ann", via: "daemon" };
  const d = await openDoor(stage1aRemote());
  try {
    const { c } = await hello(d.path);
    const status = async (id: string) => { c.send({ t: "req", id, op: "status", by: own }); return (await c.answer(id)).data; };
    assert.deepEqual((await status("s0")).remote, [], "no set_sessions yet: no remote item");
    c.send(r16);
    assert.equal((await c.answer("r16")).ok, true);
    const s = await status("s1");
    assert.deepEqual(s.remote, r16.remote.map((x: any) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: true })), "each remote item, with mcp_token true");
    for (const x of s.remote) assert.deepEqual(Object.keys(x), ["scope", "box", "list", "mcp_token"], `${x.scope}: the four keys`);
    const text = JSON.stringify(s);
    for (const x of [...r16.remote, ...r16.sessions]) if (x.mcp_token !== null) assert.ok(!text.includes(x.mcp_token), `the status holds no fingerprint (${x.scope})`);
    assert.deepEqual(s.sessions.map((x: any) => [x.scope, x.mcp_token]), r16.sessions.map((x: any) => [x.scope, x.mcp_token !== null]), "the local sessions as before");
    // A remote scope is no local session: no endpoint for it (stage 5's T2 adds its path).
    c.send({ t: "req", id: "e1", op: "endpoint", by: own, scope: "linuxbox/web-9" });
    assert.deepEqual(await c.answer("e1"), { t: "res", id: "e1", ok: false, error: "bad request" }, "endpoint's scope takes the local pattern only");
    c.send(r3);
    assert.equal((await c.answer("r3")).ok, true);
    assert.deepEqual((await status("s2")).remote, [], "r3 has no remote item");
    c.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ the line limit and the log rule

test("the line limit: a line of CONTROL_MAX_LINE bytes with its newline is read; a longer one closes the connection, also before its newline comes, and neither is logged", { timeout: 120_000 }, async () => {
  assert.equal(CONTROL_MAX_LINE, 33_619_968);
  const d = await openDoor(stage1a());
  try {
    /** A status request of `id` whose line, with its newline, has `total` bytes. */
    const sized = (id: string, total: number) => {
      const head = { t: "req", id, op: "status", by: { kind: "daemon", user: "ann", via: "daemon" }, pad: "" };
      const line = JSON.stringify({ ...head, pad: "x".repeat(total - 1 - Buffer.byteLength(JSON.stringify(head))) });
      assert.equal(Buffer.byteLength(line) + 1, total);
      return line + "\n";
    };
    const ok = await hello(d.path);
    ok.c.send(sized("big", CONTROL_MAX_LINE));
    assert.equal((await ok.c.answer("big", 30_000)).ok, true, "a line at the limit is read");
    ok.c.end();
    const over = await hello(d.path);
    over.c.send(sized("over", CONTROL_MAX_LINE + 1));
    assert.equal(await closesWithin(over.c, 30_000), true, "a line one byte longer closes the connection");
    assert.equal(over.c.lines.length, 1, "no answer");
    const open = await hello(d.path);
    open.c.send("x".repeat(CONTROL_MAX_LINE + 10));
    assert.equal(await closesWithin(open.c, 30_000), true, "a longer line closes before its newline comes");
    assert.ok(d.logs.every((l) => !l.includes("xxxxxxxx")), "no log line holds a line's content");
  } finally { await d.close(); }
});

test("the log rule: the service logs each act with its provenance, and no log line holds a field of a request (no page, cookie, URL path or payload), a line that it refused for its shape, or a lifetime id", async () => {
  const strs = (x: unknown): string[] => typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap(strs) : x && typeof x === "object" ? Object.values(x).flatMap(strs) : [];
  // Every string of a request's fields (not t, id, op or by), and of the fake's state of prompts (lifetime ids).
  const secrets = new Set<string>();
  // Open point 7 of PR #112: the unprotected cases' lines too.
  const lines = [...control.requests, ...control.badRequests, ...control.unprotected.cases.flatMap((c: any) => c.requests)];
  // C12: the service logs each op of the stored sign-ins with the credential's id and name (board ab-v16.97.2).
  const named = new Set<string>(lines.flatMap((v: any) => [v.req.record?.id, v.req.record?.name, v.req.credential, ...(Array.isArray(v.req.records) ? v.req.records.flatMap((r: any) => [r.id, r.name]) : [])]).filter((x): x is string => typeof x === "string"));
  for (const v of lines) {
    const { t, id, op, by, ...fields } = v.req;
    // The words of provenance are logged by design (a record file of the stored sign-ins holds "by":"operator"), and so is
    // the record's other `by`, "offer", in a fixed error text (`an offer needs a new id`, review-112).
    for (const s of strs(fields)) if (s.length >= 4 && !named.has(s) && !["operator", "offer", "token", "daemon", "config", "send"].includes(s)) secrets.add(s);
  }
  secrets.add("lt-1a2b");
  // The plain values that the seals hold (the canaries) are secrets too.
  for (const s of control.signInScan.canaries) secrets.add(s);
  const T0 = Date.parse("2026-11-10T20:00:00Z");
  const stores: string[] = [];
  // The real store of the stored sign-ins (board ab-v16.97.2): the vectors' test pane key and clock, so its seals open.
  const signIns = () => {
    const dir = tempDir("ab-ctl-signins-");
    stores.push(dir);
    return new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) }, parts: [new SignInsPart({ stateFolder: join(dir, "state"), log: () => {}, protections: () => null, now: () => new Date(T0), paneSecret: Buffer.from(control.paneSeal.pane_secret_hex, "hex") })] });
  };
  try {
  for (const make of [stage1a, () => new FakeService({ agentDoor: AGENT_DOOR }), signIns]) {
    const d = await openDoor(make());
    try {
      const { c } = await runVectors(d.path);
      for (const v of control.unprotected.cases.flatMap((k: any) => k.requests)) { c.send({ ...v.req, id: `u-${v.req.id}` }); await c.answer(`u-${v.req.id}`, 30_000); }
      c.send({ t: "req", id: "bad-shape", op: "list_set", by: { kind: "operator", user: "ann", via: "web" }, list: "secret-list-name", add: "not-a-list", remove: [] });
      await c.answer("bad-shape");
      // N8: a user with a newline or a control character is a bad request, so no log line gets it.
      for (const [id, user] of [["u1", "ann\ncontrol: forged-line"], ["u2", "ann\u0007forged-bell"]]) {
        c.send({ t: "req", id, op: "config", by: { kind: "daemon", user, via: "config" }, enabled: true, control: true, chrome_bin: null, chrome_args: [] });
        assert.deepEqual(await c.answer(id), { t: "res", id, ok: false, error: "bad request" });
      }
      c.end();
      for (const l of d.logs) for (const s of secrets) assert.ok(!l.includes(s), `a log line holds ${JSON.stringify(s)}: ${l}`);
      assert.ok(d.logs.every((l) => !l.includes("secret-list-name") && !l.includes("not-a-list")), "a refused line is never logged");
      assert.ok(d.logs.every((l) => !l.includes("forged")), "no forged log line");
      // An act is logged with its provenance; a read is not an act.
      assert.ok(d.logs.some((l) => l === "control: config by daemon ann via config: ok"), d.logs.join("\n"));
      assert.ok(d.logs.some((l) => l === "control: session_ended by daemon ann via daemon: ok"), d.logs.join("\n"));
      assert.ok(!d.logs.some((l) => / status by /.test(l)), "a read is not logged");
    } finally { await d.close(); }
  }
  } finally { for (const dir of stores) rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the event stream

test("the event stream: an event goes to each connection past the hellos, and to no connection that has not sent its hello; no event is kept for a later reader", async () => {
  const d = await openDoor(stage1a());
  try {
    const { c: a } = await hello(d.path);
    const early = await daemonClient(d.path);
    await early.next();
    await sleep(50);
    const ev = control.events[0].ev;
    assert.equal(d.door.emit(ev), 1, "one connection past the hellos");
    assert.deepEqual(await a.next((l) => l.t === "ev"), ev);
    early.send(DAEMON_HELLO);
    early.send({ t: "req", id: "z", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    await early.answer("z");
    assert.deepEqual(early.lines.filter((l) => l.t === "ev"), [], "no event that came before its hello");
    assert.equal(d.door.emit(ev), 2);
    await early.next((l) => l.t === "ev");
    a.end(); early.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ the fake: its own rules, its standard input, --refuse

test("the fake's own rules: a start in the state off sends the vectors' first ready event, an ended scope is held until the next set_sessions, endpoint names --agent-door, and the state is the vectors'", async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(FAKE_STATE)), control.state, "the fake's state is the vectors' state");
  const d = await openDoor(new FakeService({}));
  try {
    const { c } = await hello(d.path);
    const op = { kind: "operator", user: "ann", via: "web" };
    const own = { kind: "daemon", user: "ann", via: "daemon" };
    c.send({ t: "req", id: "1", op: "stop", by: op });
    await c.next((l) => l.t === "ev" && l.ev === "stopped");
    c.send({ t: "req", id: "2", op: "status", by: own });
    const s = (await c.answer("2")).data;
    assert.equal(s.state, "off");
    assert.deepEqual([s.chrome_pid, s.agent_text], [null, control.state.texts.off.agent_text]);
    assert.deepEqual(keysOf(s.last_stop), ["at", "by", "reason"]);
    assert.deepEqual([s.last_stop.reason, s.last_stop.by], ["stop", op]);
    assert.match(s.last_stop.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
    c.send({ t: "req", id: "3", op: "start", by: { kind: "token", user: "ann", via: "cli" } });
    assert.deepEqual(await c.next((l) => l.t === "ev" && l.ev === "ready"), control.events[0].ev);
    c.send({ t: "req", id: "4", op: "session_ended", by: own, scope: "web-1" });
    c.send({ t: "req", id: "5", op: "launch_check", by: own, scope: "web-1" });
    assert.equal(typeof (await c.answer("5")).data.refusal, "string");
    c.send({ ...control.requests.find((v: any) => v.req.op === "set_sessions").req, id: "6" });
    c.send({ t: "req", id: "7", op: "launch_check", by: own, scope: "web-1" });
    assert.deepEqual((await c.answer("7")).data, { refusal: null });
    c.send({ t: "req", id: "8", op: "endpoint", by: own, scope: "web-1" });
    assert.deepEqual((await c.answer("8")).data, { url: `ws+unix://${control.state.agent_door}:/devtools/browser/web-1` });
    // An allow whose host or list is not the open prompt's now: this prompt is gone, and the prompt stays open.
    for (const [id, host, list] of [["9", "other.example", "owner-repo"], ["10", "login.example", "other-repo"]]) {
      c.send({ t: "req", id, op: "prompt_allow", by: op, prompt: "p1", host, list });
      assert.deepEqual(await c.answer(id), { t: "res", id, ok: false, error: "this prompt is gone" });
    }
    c.send({ t: "req", id: "11", op: "prompt_allow", by: op, prompt: "p1", host: "login.example", list: "owner-repo" });
    assert.equal((await c.answer("11")).ok, true, "the prompt was still open");
    c.end();
  } finally { await d.close(); }
});

test("the fake's list_set and lists_get have the service's address entries: the routing, the canonical form, a refused spelling, the cap and the removal; prompt_allow answers as list_set does; the status's lists are names", async () => {
  const d = await openDoor(new FakeService({ agentDoor: AGENT_DOOR }));
  try {
    const { c } = await hello(d.path);
    const op = { kind: "operator", user: "ann", via: "web" };
    const own = { kind: "daemon", user: "ann", via: "daemon" };
    const more = Array.from({ length: 31 }, (_, i) => `10.0.2.${i + 1}`);
    c.send({ t: "req", id: "1", op: "list_set", by: op, list: "owner-repo", add: ["b.example", "10.0.1.1", "[FE80::1]", "010.0.1.1", ...more], remove: ["old.example"] });
    const a = await c.answer("1");
    assert.deepEqual([a.data.allow, a.data.addresses.length, a.data.addresses.slice(0, 2), a.data.addresses.at(-1)], [["a.example", "b.example"], 32, ["10.0.1.1", "10.0.2.1"], "fe80::1"]);
    assert.deepEqual(a.data.refused, [{ entry: "010.0.1.1", reason: "write the address as four decimal numbers with no leading zero" }, { entry: "10.0.2.31", reason: "a list takes at most 32 addresses" }]);
    c.send({ t: "req", id: "2", op: "list_set", by: op, list: "owner-repo", add: [], remove: ["[fe80::1]", ...more, "bad entry"] });
    assert.deepEqual((await c.answer("2")).data, { allow: ["a.example", "b.example"], addresses: ["10.0.1.1"], refused: [] });
    c.send({ t: "req", id: "3", op: "lists_get", by: own });
    assert.deepEqual((await c.answer("3")).data.lists, [{ name: "owner-repo", repo: "owner/repo", allow: ["a.example", "b.example"], addresses: ["10.0.1.1"], sessions: [], error: "" }]);
    c.send({ t: "req", id: "4", op: "prompt_allow", by: op, prompt: "p1", host: "login.example", list: "owner-repo" });
    assert.deepEqual((await c.answer("4")).data, { allow: ["a.example", "b.example", "login.example"], addresses: ["10.0.1.1"], refused: [] });
    c.send({ t: "req", id: "5", op: "status", by: own });
    assert.deepEqual((await c.answer("5")).data.lists, ["owner-repo"]);
    c.end();
  } finally { await d.close(); }
});

test("the fake follows the start and the stop by use where C12 says it does (board ab-v16.94.11): its config takes idle_stop_minutes by the service's rule, its status gives it, and it runs no stop by use (a test sends stopped idle on its standard input)", async () => {
  const d = await openDoor(new FakeService({}));
  try {
    const { c } = await hello(d.path);
    const cfg = { kind: "daemon", user: "ann", via: "config" }, own = { kind: "daemon", user: "ann", via: "daemon" };
    const grace = async (id: string) => { c.send({ t: "req", id, op: "status", by: own }); return (await c.answer(id)).data.idle_stop_minutes; };
    assert.equal(await grace("s0"), 10, "the default before any config");
    const base = { t: "req", op: "config", by: cfg, enabled: true, control: true, chrome_bin: null, chrome_args: [] };
    let n = 0;
    for (const [v, want] of [[3, 3], [1440, 1440], [0, 10], [1441, 10], [2.5, 10], ["5", 10], [null, 10], [7, 7]] as const) {
      c.send({ ...base, id: `c${++n}`, idle_stop_minutes: v });
      await c.answer(`c${n}`);
      assert.equal(await grace(`g${n}`), want, JSON.stringify(v));
    }
    c.send({ ...base, id: "c-none" });
    await c.answer("c-none");
    assert.equal(await grace("g-none"), 10, "a config with no key: the default");
    await sleep(50);
    assert.equal(c.lines.filter((l) => l.t === "ev").length, 0, "no stop by use of its own");
    c.end();
  } finally { await d.close(); }
});

test("review-120 note 7: a stopped idle on the fake's standard input sets its state to off and its last_stop to idle with no by, as the service's", async () => {
  const dir = tempDir("ab-fake-idle-");
  const input = new PassThrough();
  const fake = await startFake({ controlDoor: join(dir, "control.sock"), input, log: () => {} });
  try {
    const { c } = await hello(join(dir, "control.sock"));
    const own = { kind: "daemon", user: "ann", via: "daemon" };
    c.send({ t: "req", id: "s0", op: "status", by: own });
    assert.equal((await c.answer("s0")).data.state, "ready");
    input.write(JSON.stringify({ t: "ev", ev: "stopped", reason: "idle" }) + "\n");
    await c.next((l) => l.t === "ev" && l.ev === "stopped" && l.reason === "idle");
    c.send({ t: "req", id: "s1", op: "status", by: own });
    const s = (await c.answer("s1")).data;
    assert.deepEqual([s.state, s.chrome_pid, s.agent_text, s.last_stop.reason, s.last_stop.by], ["off", null, control.state.texts.off.agent_text, "idle", null]);
    c.end();
  } finally { await fake.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("board ab-v16.119: a receiver_off on the fake's standard input goes to each connection, and the fake's status still gives receiver_off null (C12: it reads no agent profile)", async () => {
  const dir = tempDir("ab-fake-off-");
  const input = new PassThrough();
  const fake = await startFake({ controlDoor: join(dir, "control.sock"), input, log: () => {} });
  try {
    const { c } = await hello(join(dir, "control.sock"));
    const own = { kind: "daemon", user: "ann", via: "daemon" };
    c.send({ t: "req", id: "s0", op: "status", by: own });
    const before = (await c.answer("s0")).data;
    assert.equal(before.receiver_off, null, "null at the start");
    for (const { ev } of control.events.filter((v: any) => v.ev.ev === "receiver_off")) {
      input.write(JSON.stringify(ev) + "\n");
      assert.deepEqual(await c.next((l) => l.t === "ev" && l.ev === "receiver_off" && JSON.stringify(l) === JSON.stringify(ev)), ev);
    }
    c.send({ t: "req", id: "s1", op: "status", by: own });
    assert.deepEqual((await c.answer("s1")).data, before, "null after the events, and no other change of the status");
    c.end();
  } finally { await fake.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the fake sends each event line of its standard input to each connection past the hellos, and drops each other line without logging it", async () => {
  const dir = tempDir("ab-fake-");
  const input = new PassThrough();
  const logs: string[] = [];
  const fake = await startFake({ controlDoor: join(dir, "control.sock"), input, log: (l) => logs.push(l) });
  try {
    const { c } = await hello(join(dir, "control.sock"));
    await c.next((l) => l.t === "hello");
    await sleep(50);
    const bad = [
      "not json at all secret-word",
      JSON.stringify({ t: "ev", ev: "later_event", count: 1 }),
      JSON.stringify({ ...control.events[2].ev, url: "https://example.com/secret-path" }),
      JSON.stringify({ t: "req", id: "x", op: "status" }),
      JSON.stringify({ t: "ev", ev: "prompt", id: "p1" }),
    ];
    for (const l of bad) input.write(l + "\n");
    for (const { ev } of control.events) input.write(JSON.stringify(ev) + "\n");
    for (const { ev } of control.events) assert.deepEqual(await c.next((l) => l.t === "ev" && JSON.stringify(l) === JSON.stringify(ev)), ev);
    await sleep(50);
    assert.equal(c.lines.filter((l) => l.t === "ev").length, control.events.length, "only the events of the event table");
    assert.ok(logs.some((l) => /dropped a line of its standard input/.test(l)));
    assert.ok(logs.every((l) => !l.includes("secret")), logs.join("\n"));
    c.end();
  } finally { await fake.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the fake with --refuse sends the refused line of rule 2 of the vectors and closes; the fake refuses the default path of control.sock", async () => {
  const dir = tempDir("ab-fake-");
  const fake = await startFake({ controlDoor: join(dir, "control.sock"), refuse: true, log: () => {} });
  try {
    const c = await daemonClient(join(dir, "control.sock"));
    assert.equal(await closesWithin(c), true);
    assert.deepEqual(c.lines, [control.refused.find((r: any) => /rule 2/.test(r.line.reason)).line]);
    assert.equal((statSync(join(dir, "control.sock")).mode & 0o777), 0o600, "the socket's mode");
  } finally { await fake.stop(); rmSync(dir, { recursive: true, force: true }); }
  const def = defaultControlDoor({ XDG_RUNTIME_DIR: "/run/user/1000" }, "linux", "/nonexistent-home");
  assert.equal(def, "/run/user/1000/agent-browser/control.sock");
  assert.equal(defaultControlDoor({}, "darwin", "/Users/user"), "/Users/user/.cache/agent-browser/run/control.sock");
});

test("the fake never listens in the service's run folder (B2): the run folders with and with no XDG_RUNTIME_DIR, the real folder through a link in a parent folder, and no folder made there", async () => {
  // With no XDG_RUNTIME_DIR, Linux's default run folder is /run/user/<uid>/agent-browser.
  assert.deepEqual(serviceRunFolders({}, "linux", "/h", 1234), ["/run/user/1234/agent-browser"]);
  assert.deepEqual(serviceRunFolders({ XDG_RUNTIME_DIR: "/x/run" }, "linux", "/h", 1234), ["/run/user/1234/agent-browser", "/x/run/agent-browser"]);
  assert.deepEqual(serviceRunFolders({ XDG_RUNTIME_DIR: "/x/run" }, "darwin", "/Users/user", 501), ["/Users/user/.cache/agent-browser/run"]);
  // A temp folder stands in for the run root (never the real /run/user/<uid>/agent-browser).
  const dir = tempDir("ab-run-");
  try {
    const root = join(dir, "run"), link = join(dir, "L");
    mkdirSync(root, { mode: 0o700 });
    symlinkSync(root, link);
    const runFolder = join(root, "agent-browser");
    for (const path of [join(runFolder, "control.sock"), join(link, "agent-browser", "control.sock"), join(link, "agent-browser", "other.sock"), join(dir, "L", ".", "agent-browser", "x.sock")]) {
      await assert.rejects(startFake({ controlDoor: path, log: () => {}, refusedFolders: [runFolder] }), /never takes the place of the service/, path);
    }
    assert.throws(() => statSync(runFolder), /ENOENT/, "no folder made in the run folder's place");
    // The run folder exists: the same check after links.
    mkdirSync(runFolder, { mode: 0o700 });
    await assert.rejects(startFake({ controlDoor: join(link, "agent-browser", "control.sock"), log: () => {}, refusedFolders: [runFolder] }), /never takes the place of the service/);
    // Another folder is fine.
    const fake = await startFake({ controlDoor: join(dir, "ok", "control.sock"), log: () => {}, refusedFolders: [runFolder] });
    await fake.stop();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the line rules (B1), the folder, the admission limit

test("the line rules (B1): each badLines vector closes the connection (a BOM, a CR LF, a lone surrogate's bytes); a last line with no newline before the end gets no answer and the connection closes; many lines in one read get their answers in order", async () => {
  for (const make of [stage1a, () => new FakeService({})]) {
    const d = await openDoor(make());
    try {
      for (const v of control.badLines) {
        const { c } = await hello(d.path);
        c.send(Buffer.from(v.hex, "hex"));
        assert.equal(await closesWithin(c), true, v.note);
        assert.equal(c.lines.length, 1, `${v.note}: no answer`);
      }
      // Many lines in one read: each one answered, in order.
      const many = await hello(d.path);
      const by = { kind: "daemon", user: "ann", via: "daemon" };
      many.c.send(["m1", "m2", "m3"].map((id) => JSON.stringify({ t: "req", id, op: "status", by }) + "\n").join(""));
      await many.c.answer("m3");
      assert.deepEqual(many.c.lines.filter((l) => l.t === "res").map((l) => l.id), ["m1", "m2", "m3"]);
      many.c.end();
      // A last line with no newline, then the end of the stream: no answer; the connection closes.
      const last = await hello(d.path);
      last.c.send(JSON.stringify({ t: "req", id: "tail", op: "status", by }));
      last.c.socket.end();
      assert.equal(await closesWithin(last.c), true, "the end of the stream closes the connection");
      assert.deepEqual(last.c.lines.filter((l) => l.t === "res"), [], "no answer to bytes after the last newline");
    } finally { await d.close(); }
  }
});

test("a peer that half-closes in the same write as its request gets the whole answer, also one much larger than the socket's buffer (review-102 B1)", async () => {
  const big = "x".repeat(4_000_000);
  const handler: Handler = { hello: stage1a().hello, has: (op) => op === "status", handle: () => ({ data: { big } }) };
  const d = await openDoor(handler);
  try {
    const bytes = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const sock = connect(d.path);
      sock.on("error", reject);
      sock.on("data", (b: Buffer) => chunks.push(b));
      sock.on("close", () => resolve(Buffer.concat(chunks)));
      // After the service's hello: the daemon's hello, one request and the end of the stream, in one write.
      sock.once("data", () => { sock.end(encodeLine(DAEMON_HELLO) + encodeLine({ t: "req", id: "big", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } })); });
    });
    const lines = bytes.toString("utf8").split("\n");
    assert.equal(lines.length, 3, "the hello, the answer, and nothing after the answer's newline");
    const res = JSON.parse(lines[1]);
    assert.equal(res.id, "big");
    assert.equal(res.data.big.length, big.length, "the whole answer");
    assert.ok(d.logs.includes("control: connection 1 closed: the end of the stream"));
  } finally { await d.close(); }
});

test("the control door's folder: a new folder gets mode 0700; a folder that the group or others can enter stops the open", async () => {
  const dir = tempDir("ab-fold-");
  try {
    const made = join(dir, "made");
    const door = await ControlDoor.open({ path: join(made, "control.sock"), admit: admitAll, handler: stage1a(), log: () => {} });
    assert.equal(statSync(made).mode & 0o777, 0o700);
    await door.stop();
    const open = join(dir, "open");
    mkdirSync(open);
    chmodSync(open, 0o755);
    // A door that opens by mistake is stopped at once, so the test fails and does not hang.
    const r = await ControlDoor.open({ path: join(open, "control.sock"), admit: admitAll, handler: stage1a(), log: () => {} })
      .then(async (d) => { await d.stop(); return "the door opened"; }, (e: Error) => e.message);
    assert.match(r, /must be a folder of this user with mode 0700/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the admission limit (N9): at most 4 connections are checked at a time; one more gets the refused line with its reason and closes; the 4 go on", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let calls = 0;
  const d = await openDoor(stage1a(), { admit: async () => { calls++; await held; return { ok: true }; } });
  try {
    const waiting = await Promise.all([1, 2, 3, 4].map(() => daemonClient(d.path)));
    await sleep(100);
    assert.equal(calls, 4);
    const over = await daemonClient(d.path);
    assert.equal(await closesWithin(over), true);
    assert.deepEqual(over.lines, [{ t: "refused", reason: "The control door checks 4 other connections now, so it refuses this one: connect again." }]);
    assert.equal(calls, 4, "the admission did not run for the fifth");
    release();
    for (const c of waiting) assert.equal((await c.next()).t, "hello");
    // The limit counts only the checks that run: a new connection is checked again.
    const after = await daemonClient(d.path);
    assert.equal((await after.next()).t, "hello");
    for (const c of [...waiting, after]) c.end();
  } finally { await d.close(); }
});

// The blanket template on the Mac (C12, the blanket profile on the Mac; board ab-4wh.16): its op is apart from the
// requests' table, so the fake and the stage 1a service have no op blanket_setup and no feature, and answer it
// `unsupported` through the real door, also for the operator. The Mac's service with the part answers the vectors'
// requests (test/service-blanket-mac.test.ts).
test("the vectors' blanketSetup lines: the fake and the stage 1a service have no feature blanket_setup and answer withoutFeature (unsupported) through the door", async () => {
  const V = control.blanketSetup;
  assert.equal(V.feature, "blanket_setup");
  assert.ok(!Object.hasOwn(OPS, "blanket_setup"), "apart from the requests' table");
  for (const [name, make] of [["the fake", () => new FakeService({ agentDoor: AGENT_DOOR })], ["stage 1a", stage1a]] as const) {
    const d = await openDoor(make());
    try {
      const { c, hello: h } = await hello(d.path);
      assert.ok(!h.features.includes(V.feature), `${name}: no feature ${V.feature}`);
      for (const v of V.withoutFeature) {
        c.send(v.req);
        assert.deepEqual(await c.answer(v.req.id), v.res, `${name}: ${v.note}`);
      }
      c.end();
    } finally { await d.close(); }
  }
});

const SECRET_TEXT = "a value that no log line may hold";
const AT = { kind: "daemon", user: "u", via: "daemon" };
function partsRig(foldCase: boolean) {
  const calls: string[] = [], logs: string[] = [];
  const throwAt: { set?: number[]; end?: number[]; name?: number[]; badName?: number[] } = {};
  const value = (i: number) => (throwAt.badName?.includes(i) ? Object.assign(new Error(SECRET_TEXT), { name: SECRET_TEXT }) : [new RangeError(SECRET_TEXT), new TypeError(SECRET_TEXT), SECRET_TEXT][i]);
  const parts = [0, 1, 2].map((i) => ({
    ops: {},
    features: () => ["remote_scopes"],
    setSessions: () => { calls.push(`set ${i}`); if (throwAt.set?.includes(i)) throw value(i); },
    sessionEnded: (s: string) => { calls.push(`end ${i} ${s}`); if (throwAt.end?.includes(i)) throw value(i); },
    nameEnded: (s: string) => { calls.push(`name ${i} ${s}`); if (throwAt.name?.includes(i)) throw new RangeError(SECRET_TEXT); },
  }));
  const svc = new Stage1a({ agentDoor: { url: (s) => `url:${s}`, state: () => ({ form: "pidfd" }) }, parts, foldCase, log: (l) => logs.push(l) });
  let id = 0;
  const set = (sessions: string[], remote: string[] = []) => svc.handle({ t: "req", id: ++id, op: "set_sessions", by: AT,
    sessions: sessions.map((scope, i) => ({ scope, repo: null, roots: [{ pid: 100 + i, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null })),
    remote: remote.map((scope, i) => ({ scope, box: scope.split("/")[0], list: "grant", mcp_token: String(i + 1).padStart(64, "0") })), box: { hosts: [], cookie_names: [] } } as any);
  const end = (scope: string) => svc.handle({ t: "req", id: ++id, op: "session_ended", by: AT, scope } as any);
  return { set, end, calls, logs, throwAt };
}

test("board ab-4wh.18 (n1): when two parts throw at set_sessions, at session_ended or at a remote end, every part runs, the first error is the answer, and each later error gets one log line with its name, never its message or a thrown value", () => {
  const later = (op: string, kind: string) => `service: ${op}: one more part failed after the first error (${kind})`;
  const logs: string[] = [];
  let r = partsRig(false);
  r.throwAt.set = [0, 1, 2];
  assert.throws(() => r.set(["s1"]), RangeError, "set_sessions answers the first error");
  assert.deepEqual(r.calls, ["set 0", "set 1", "set 2"]);
  assert.deepEqual(r.logs, [later("set_sessions", "TypeError"), later("set_sessions", "string")]);
  logs.push(...r.logs);
  r = partsRig(false);
  r.set(["s1"]);
  r.throwAt.end = [0, 2];
  assert.throws(() => r.end("s1"), RangeError, "session_ended answers the first error");
  assert.deepEqual(r.calls.slice(3), ["end 0 s1", "end 1 s1", "end 2 s1"]);
  assert.deepEqual(r.logs, [later("session_ended", "string")]);
  logs.push(...r.logs);
  r = partsRig(false);
  r.set(["s1"]);
  Object.assign(r.throwAt, { set: [0, 1], badName: [1] });
  assert.throws(() => r.set(["s1"]), RangeError);
  assert.deepEqual(r.logs, [later("set_sessions", "Error")], "an error whose name is any text");
  logs.push(...r.logs);
  r = partsRig(false);
  r.set([], ["b/x", "b/y"]);
  r.calls.length = 0;
  Object.assign(r.throwAt, { end: [1], set: [0] });
  assert.throws(() => r.set([], []), TypeError, "the first error: the end of b/x at part 1, not the set's RangeError");
  assert.deepEqual(r.calls, ["end 0 b/x", "end 1 b/x", "end 2 b/x", "end 0 b/y", "end 1 b/y", "end 2 b/y", "set 0", "set 1", "set 2"]);
  assert.deepEqual(r.logs, [later("set_sessions", "TypeError"), later("set_sessions", "RangeError")]);
  logs.push(...r.logs);
  for (const l of logs) assert.ok(!l.includes(SECRET_TEXT), l);
});

test("board ab-4wh.18 (n2): on the Mac the end of a case twin's name reaches every part's nameEnded although one throws, and a remote end that throws at set_sessions keeps the snapshot from no part", () => {
  const mac = partsRig(true);
  mac.set(["md-x"]);
  mac.throwAt.name = [0];
  assert.throws(() => mac.end("MD-X"), RangeError, "session_ended answers the part's error");
  assert.deepEqual(mac.calls.slice(3), ["name 0 MD-X", "name 1 MD-X", "name 2 MD-X"], "every part records the name");
  const linux = partsRig(false);
  linux.set([], ["b/x"]);
  linux.calls.length = 0;
  linux.throwAt.end = [0];
  assert.throws(() => linux.set([], []), RangeError, "set_sessions answers the end's error");
  assert.deepEqual(linux.calls, ["end 0 b/x", "end 1 b/x", "end 2 b/x", "set 0", "set 1", "set 2"], "the parts get the snapshot after the end");
});

// ------------------------------------------------------------------ an event for the daemons that list a feature (C12, the feature travel_pay)

test("an event that names a feature (the serving Mac's `pay`: C12, the feature travel_pay) goes only to a daemon whose hello lists it; an event with no feature goes to each connection; the line holds no extra field", async () => {
  const d = await openDoor(stage1a());
  try {
    const hello = (features: string[]) => ({ ...DAEMON_HELLO, features });
    const has = await daemonClient(d.path); await has.next(); has.send(hello(["travel", "travel_pay"]));
    const lacks = await daemonClient(d.path); await lacks.next(); lacks.send(hello(["travel"]));
    const none = await daemonClient(d.path); await none.next(); none.send(DAEMON_HELLO);
    const status = { t: "req", id: "s1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } };
    for (const c of [has, lacks, none]) { c.send(status); await c.answer("s1"); }
    const pay = { t: "ev", ev: "pay", state: "start" };
    assert.equal(d.door.emit(forFeature(pay, "travel_pay")), 1, "one connection got it");
    assert.equal(d.door.emit({ t: "ev", ev: "sign_ins", state: "open", pane_key: null }), 3, "an event with no feature goes to each connection");
    await sleep(50);
    const pays = (c: DaemonClient) => c.lines.filter((l) => l.ev === "pay");
    assert.deepEqual(pays(has), [pay]);
    assert.deepEqual([pays(lacks).length, pays(none).length], [0, 0]);
    assert.deepEqual([has, lacks, none].map((c) => c.lines.filter((l) => l.ev === "sign_ins").length), [1, 1, 1]);
    for (const c of [has, lacks, none]) c.end();
  } finally { await d.close(); }
});

test("on a Mac with the payment act (travel_pay on), card_seal and pay_approve answer unsupported through the control door, the vectors' own requests included", async () => {
  const dir = tempDir("ab-ctl-travel-pay-ops-");
  try {
    const on = new SignInsPart({ stateFolder: join(dir, "state"), log: () => {}, protections: () => null, now: () => new Date("2026-11-10T20:00:00Z"), paneSecret: Buffer.from(control.paneSeal.pane_secret_hex, "hex"), travelPay: () => true });
    const d = await openDoor(new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) }, parts: [on] }));
    try {
      const c = await daemonClient(d.path); await c.next(); c.send({ ...DAEMON_HELLO, features: ["travel_pay"] });
      const status = { t: "req", id: "s1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } };
      c.send(status); await c.answer("s1");
      for (const op of ["card_seal", "pay_approve"]) {
        const v = control.cardPay.requests.find((x: any) => x.req.op === op);
        assert.ok(v, `the vectors hold a ${op} request`);
        c.send({ ...v.req, id: op });
        assert.deepEqual(await c.answer(op), { t: "res", id: op, ok: false, error: "unsupported" }, op);
      }
      c.end();
    } finally { await d.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the serving Mac's part (C12, the feature travel_pay): its hello lists travel_pay and never card_pay; card_seal and pay_approve get unsupported; its `pay` event reaches only a daemon whose hello lists travel_pay; with the option off it lists neither", async () => {
  const dir = tempDir("ab-ctl-travel-pay-");
  try {
    const make = (on: boolean) => new SignInsPart({ stateFolder: join(dir, `state-${on}`), log: () => {}, protections: () => null, now: () => new Date("2026-11-10T20:00:00Z"), paneSecret: Buffer.from(control.paneSeal.pane_secret_hex, "hex"), travelPay: () => on });
    const on = make(true), off = make(false);
    assert.deepEqual(on.features().filter((f) => f === "travel_pay" || f === "card_pay"), ["travel_pay"]);
    assert.deepEqual(off.features().filter((f) => f === "travel_pay" || f === "card_pay"), []);
    for (const part of [on, off]) assert.ok(!Object.hasOwn(part.ops, "card_seal") && !Object.hasOwn(part.ops, "pay_approve"), "both ops are unsupported");
    const stage = new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) }, parts: [on] });
    assert.ok(!stage.has("card_seal") && !stage.has("pay_approve"), "the ops get unsupported");
    const d = await openDoor(stage);
    try {
      const has = await daemonClient(d.path); await has.next(); has.send({ ...DAEMON_HELLO, features: ["travel_pay"] });
      const lacks = await daemonClient(d.path); await lacks.next(); lacks.send(DAEMON_HELLO);
      const status = { t: "req", id: "s1", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } };
      for (const c of [has, lacks]) { c.send(status); await c.answer("s1"); }
      on.emitTravelPay({ t: "ev", ev: "pay", state: "start" });
      await sleep(50);
      assert.deepEqual(has.lines.filter((l) => l.ev === "pay"), [{ t: "ev", ev: "pay", state: "start" }]);
      assert.equal(lacks.lines.filter((l) => l.ev === "pay").length, 0);
      has.end(); lacks.end();
    } finally { await d.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
