// The model inside the service over the native link (stage 1b part 2 of the self-contained agent browser, board
// ab-v16.94.9; the design, sections 5.1 and 5.4; C4, C10, C12): the relay's model with no change of its rules, its
// bridge as calls on the carrier, the carrier's parts on the link, and stage 1c's receiver port on the same link. A
// fake shim connects to the link socket and carries the lines to the relay tests' fake receiver (test/fake-bridge.ts)
// and answers channel main itself, as the agent package does. The last tests start the real service with the link.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { startRelay, type Relay } from "../src/relay/endpoint.ts";
import { Carrier } from "../src/service/link/carrier.ts";
import { LinkReceiverPort, NativeLink } from "../src/service/link/link.ts";
import { manifestPath, wrapperPath } from "../src/service/link/manifest.ts";
import { WHY } from "../src/service/link/peer.ts";
import { RECEIVER_ID } from "../src/service/package/pins.ts";
import { senderData } from "../src/service/package/sender.ts";
import { startService } from "../src/service/service.ts";
import { checkRequest, ERR } from "../src/service/control.ts";
import { Stage1c } from "../src/service/stage1c.ts";
import { jobScope } from "../src/service/jobs/kinds.ts";
import { JOB_FEATURE, ServiceJobWindows, type JobScopes } from "../src/service/jobs/tabs.ts";
import type { JobPages } from "../src/service/jobs/page.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { HISTORY_FILE } from "../src/service/unit/unit.ts";
import { FakeReceiver } from "./fake-bridge.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { tempDir } from "./temp-dirs.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error("timed out"); await sleep(5); } };
const HELLO = { t: "hello", v: 2, version: "0.3.6", channels: ["main", "bridge"], features: ["scopes"] };
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };

/** A fake shim and agent package: the bridge to the fake receiver, channel main answered here. */
class FakeShim {
  readonly s: Socket;
  readonly fr = new FakeReceiver();
  readonly main: any[] = [];
  readonly lines: any[] = [];
  /** The answer to a main request (default: set_scopes ok, import counts). */
  answerMain: (req: any) => object | null = (req) => req.op === "job_cookies" ? { count: 2 } : req.op === "job_end" ? { closed: 1 } : req.op === "set_scopes" ? { rules: Object.keys(req.scopes ?? {}).length, closed: 0, refused: 0 } : { cookies_removed: 0, cookies_set: 2, tabs_closed: 0, local: 0, session: 0, idb_databases: 0, idb_records: 0, cache_entries: 0, errors: [] };
  private buf = "";
  private readonly open = new Map<string, Buffer[]>();
  constructor(path: string) {
    this.s = connect(path);
    this.s.on("error", () => {});
    this.s.on("data", (d) => { this.buf += d; for (let i; (i = this.buf.indexOf("\n")) >= 0;) { this.part(JSON.parse(this.buf.slice(0, i))); this.buf = this.buf.slice(i + 1); } });
    // The fake receiver's res and ev lines (with "ch":"bridge") go back on the link.
    this.fr.input.on("data", (d) => this.s.write(d));
  }
  send(o: object) { this.s.write(`${JSON.stringify(o)}\n`); }
  private part(p: any) {
    this.lines.push(p);
    const key = `${p.ch ?? "main"} ${p.id}`;
    const parts = this.open.get(key) ?? [];
    parts.push(Buffer.from(p.b64, "base64"));
    this.open.set(key, parts);
    if (parts.length < p.n) return;
    this.open.delete(key);
    const req = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (p.ch === "bridge") { this.fr.output.write(`${JSON.stringify(req)}\n`); return; }
    this.main.push(req);
    const data = this.answerMain(req);
    if (data) this.send({ t: "res", id: req.id, ok: true, data });
  }
}

/** The link, the carrier, the model (the relay's endpoint in its in-process form) and stage 1c on one receiver port. */
async function rig(t: { after: (f: () => Promise<void> | void) => void }, o: { remoteScopes?: boolean } = {}) {
  const dir = tempDir("ab-native-");
  const logs: string[] = [], events: any[] = [];
  let port!: LinkReceiverPort;
  const carrier: Carrier = new Carrier({ send: (p) => link.sendBridge(p), log: (l) => logs.push(l), blocked: (b) => port.blocked(b) });
  const link: NativeLink = new NativeLink({ path: join(dir, "link.sock"), peer: async () => ({ ok: true, pid: 4242 }), log: (l) => logs.push(l), carrier });
  port = new LinkReceiverPort(link, carrier);
  const stage1c = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), receiver: port, log: (l) => logs.push(l) });
  stage1c.attach((ev) => events.push(ev));
  await link.start();
  const relay: Relay = await startRelay({ socket: join(dir, "cdp.sock"), input: null as never, output: null as never, log: (l) => logs.push(l), peerCheck: true, windowPerPage: false, ...o,
    transport: { send: (line, msg) => carrier.fromModel(line, msg), bind: (to) => carrier.bind(to) } });
  const shims: FakeShim[] = [];
  t.after(async () => { stage1c.stop(); await relay.stop(); carrier.stop(); for (const s of shims) s.s.destroy(); await link.stop(); rmSync(dir, { recursive: true, force: true }); });
  const shim = async () => { const s = new FakeShim(join(dir, "link.sock")); shims.push(s); await new Promise((r) => s.s.once("connect", r)); s.send(HELLO); return s; };
  const sessions = (list: Record<string, string[]>) => {
    mkdirSync(join(dir, "lists"), { recursive: true });
    for (const [name, allow] of Object.entries(list)) writeFileSync(join(dir, "lists", `${name}.json`), JSON.stringify({ allow, repo: "owner/repo" }));
    stage1c.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [{ scope: "web-1", repo: "owner/repo", roots: [{ pid: process.pid, start: 1 }], cgroup: null, lifetime_id: "lt-1", mcp_token: null }], remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any);
  };
  return { dir, logs, events, link, carrier, port, stage1c, relay, model: relay.model, shim, sessions };
}

/**
 * The service's job windows on the rig's model (src/service/jobs/tabs.ts) with the service's port on the link: the job's
 * window with the kind's cookies (C4's job_cookies on channel main), then its tab, as the engine runs them.
 */
function jobWindows(r: Awaited<ReturnType<typeof rig>>, o: { using?: (d: 1 | -1) => void; scopes?: JobScopes; model?: () => any } = {}) {
  const lock = new WindowLock();
  const w = new ServiceJobWindows({ scopes: o.scopes ?? r.stage1c, model: o.model ?? (() => r.model), ...(o.using ? { using: o.using } : {}), lock: () => lock, link: () => r.port, log: (l) => r.logs.push(l),
    limits: { retryMs: 20, totalMs: 300 } });
  r.model.setJobWindow({ sites: (scope) => (scope.startsWith("jobs/") ? ["linkedin.com"] : null), cookies: async (tab, domain) => (await r.port.job("job_cookies", { tab, domain }, 10_000)).count as number, minimized: false });
  const window = (p: JobPages) => p.window!({ signal: new AbortController().signal, waiting: () => {}, granted: () => {} });
  /** The window, then the tab: the open's error is the window's why. */
  const open = async (job: string, url = "https://www.linkedin.com/in/example-person-1a2b3c") => {
    const p = w.pages(jobScope("linkedin.profile-pdf"), ["linkedin.com"], job);
    const o2 = await window(p);
    if (o2.t !== "open") { await p.endWindow!(); throw new Error(o2.t === "failed" ? o2.why : o2.t); }
    return { p, tab: await p.open(url, { signal: new AbortController().signal }) };
  };
  return { w, lock, window, open };
}

test("the model's link-up steps go over the native link as bridge parts, and the fake receiver's answers come back: the model is linked", async (t) => {
  const r = await rig(t);
  const s = await r.shim();
  await until(() => s.fr.requests.some((q) => q.op === "debugger.getTargets"));
  const ops = s.fr.requests.map((q) => q.op);
  assert.ok(ops.indexOf("bridge.info") < ops.indexOf("bridge.tabScopes") && ops.indexOf("bridge.tabScopes") < ops.indexOf("debugger.getTargets"), ops.join(" "));
  assert.ok(s.lines.filter((p) => p.ch === "bridge").length >= 3, "the bridge requests went as parts with ch bridge");
  assert.ok(s.fr.daemonRequests.length === 0, "no daemon op reaches the receiver");
  assert.equal(r.carrier.up(), true);
});

test("stage 1c's set_scopes goes on channel main through the receiver port; its ok in time gives the model the allowlist line with the roots", async (t) => {
  const r = await rig(t);
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed());
  const set = s.main.find((q) => q.op === "set_scopes");
  assert.deepEqual({ lists: set.lists, scopes: set.scopes, default: set.default, operator: set.operator }, { lists: { "owner.repo": ["a.example"] }, scopes: { "web-1": "owner.repo" }, default: null, operator: "*" });
  assert.ok(s.lines.filter((p) => p.id === set.id).every((p) => !("ch" in p)), "channel main: no ch");
  await until(() => r.model.named("web-1"));
  assert.equal(r.model.noList("web-1"), false);
  await until(() => r.model.notReady() === null);
});

test("a client of the model gets its answers from the receiver over the link, and an off-list navigation is a blocked report through daemon.blocked to the prompts", async (t) => {
  const r = await rig(t);
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.model.notReady() === null && r.model.named("web-1"));
  const sent: any[] = [];
  const conn = r.model.open("web-1", { send: (text) => sent.push(JSON.parse(text)), close: () => {} }, { pid: process.pid, start: 1 });
  void r.model.onMessage(conn, { id: 1, method: "Browser.getVersion" });
  await until(() => sent.some((m) => m.id === 1));
  assert.match(sent.find((m) => m.id === 1).result.userAgent, /Chrome/);
  void r.model.onMessage(conn, { id: 2, method: "Target.createTarget", params: { url: "https://b.example/x" } });
  await until(() => sent.some((m) => m.id === 2));
  assert.ok(sent.find((m) => m.id === 2).error, "the off-list navigation is refused");
  await until(() => r.events.some((e) => e.ev === "prompt"));
  const p = r.events.find((e) => e.ev === "prompt");
  assert.deepEqual({ state: p.state, host: p.host, scope: p.scope, list: p.list, from: p.from }, { state: "open", host: "b.example", scope: "web-1", list: "owner.repo", from: null });
  assert.equal(s.fr.daemonRequests.length, 0, "daemon.blocked never reaches the receiver");
});

test("the receiver's blocked notice reaches the prompts through the port; an import goes on channel main and gives the receiver's counts", async (t) => {
  const r = await rig(t);
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed());
  s.send({ t: "blocked", tab: 9, host: "c.example", scope: "web-1", from: "a.example" });
  await until(() => r.events.some((e) => e.ev === "prompt" && e.host === "c.example"));
  const counts = await r.port.request("import", { state: { domain: "x.example" } }, 10_000);
  assert.equal(counts.cookies_set, 2);
  assert.equal(s.main.at(-1).op, "import");
});

test("a drop of the shim is a link down for the model and the receiver port; a new shim is a new link with a new push", async (t) => {
  const r = await rig(t);
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed());
  s.s.destroy();
  await until(() => !r.port.isUp() && !r.carrier.up());
  assert.notEqual(r.model.notReady(), null);
  const s2 = await r.shim();
  await until(() => s2.main.some((q) => q.op === "set_scopes") && r.stage1c.listsConfirmed());
  await until(() => r.model.notReady() === null);
});

test("C13: a job's window opens through the receiver (windows.create with the mark job) in the scope jobs/linkedin.profile-pdf, which the object names with the kind's sites only while the job runs, on a connection of the remote admission; the kind's cookies go on channel main before the tab's navigation, and job_end after the tab's end", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  const SCOPE = jobScope("linkedin.profile-pdf"), LIST = "jobs_linkedin_profile-pdf";
  const admissions: string[] = [];
  const open = r.model.open.bind(r.model);
  r.model.open = (scope, socket, root, admission) => { admissions.push(`${scope} ${admission}`); return open(scope, socket, root, admission); };
  let uses = 0;
  const j = jobWindows(r, { using: (d) => { uses += d; } });
  const { p, tab } = await j.open("job-1");
  const named = s.main.filter((q) => q.op === "set_scopes").at(-1);
  assert.deepEqual([named.scopes[SCOPE], named.lists[LIST], named.scopes["web-1"]], [LIST, ["linkedin.com"], "owner.repo"], "the object names the job's scope with the kind's sites");
  assert.deepEqual(s.fr.sent("windows.create").map((q) => q.args), [[{ url: "about:blank", incognito: true, focused: false }, SCOPE, "job"]], "the job window, in the job's scope");
  assert.equal(s.fr.sent("tabs.create").length, 0);
  const jobTab = [...s.fr.jobTabs][0];
  assert.deepEqual(s.main.filter((q) => q.op === "job_cookies").map((q) => [q.tab, q.domain]), [[jobTab, "linkedin.com"]], "the cookies into the job tab");
  assert.deepEqual([admissions, uses, j.lock.held()], [[`${SCOPE} remote`], 1, "job"]);
  assert.ok(s.fr.sent("debugger.sendCommand", "Page.navigate").length === 1, "the link goes to the tab");
  await tab.close();
  assert.ok(s.fr.sent("debugger.sendCommand", "Page.resetNavigationHistory").length === 1, "the tab's history goes before its close");
  assert.equal(s.fr.sent("tabs.remove").length, 0, "only job_end closes the job window's tab");
  assert.equal(uses, 0);
  assert.equal(s.main.filter((q) => q.op === "job_end").length, 0, "no job_end before the engine's end");
  await p.endWindow!();
  assert.deepEqual([s.main.filter((q) => q.op === "job_end").length, j.lock.held()], [1, null]);
  await until(() => { const last = s.main.filter((q) => q.op === "set_scopes").at(-1); return !Object.hasOwn(last.scopes, SCOPE) && !Object.hasOwn(last.lists, LIST) && r.stage1c.listsConfirmed(); });
  assert.equal(r.model.noList(SCOPE), true, "the job's scope has no list after the job");
  assert.deepEqual(JSON.parse(readFileSync(join(r.dir, "state", "ended-scopes.json"), "utf8")).ended, [], "the confirm pruned the ended job scope");
  // The next job of the kind gets its scope again, and one right after the end of the last one (C4 rule 2).
  for (const job of ["job-2", "job-3"]) {
    const again = await j.open(job);
    assert.equal(r.model.noList(SCOPE), false);
    await again.p.end!();
    await again.p.endWindow!();
  }
  assert.equal(s.fr.sent("windows.create").length, 3);
});

test("C13, the job window behind the service's import (the receiver's channel main runs one request at a time): an import at the job's start and at its end; job_cookies and job_end wait for it, each with its whole wait from its end, so the job opens and ends with no failure and no left window", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  const j = jobWindows(r);
  const answer = s.answerMain;
  s.answerMain = (q) => (q.op === "import" ? null : answer(q));
  const ops = () => s.main.map((q) => q.op).filter((op) => op !== "set_scopes");
  // At the job's start: the push of the job's scope (set_scopes) and job_cookies wait behind the import, so the window
  // opens after it, with its cookies.
  const imp1 = r.port.request("import", { state: {} }, 30_000);
  await until(() => ops().includes("import"));
  const opening = j.open("job-imp");
  await sleep(400);
  assert.deepEqual([ops(), s.fr.sent("windows.create").length], [["import"], 0], "nothing of the job while the import runs");
  s.send({ t: "res", id: s.main.find((q) => q.op === "import").id, ok: true, data: {} });
  await imp1;
  const { p } = await opening;
  assert.deepEqual(ops(), ["import", "job_cookies"]);
  await p.end!();
  // At the job's end: job_end waits for the import, longer than its whole time (300 ms here), and still ends the window.
  const imp2 = r.port.request("import", { state: {} }, 30_000);
  await until(() => ops().filter((op) => op === "import").length === 2);
  const ending = p.endWindow!();
  await sleep(700);
  assert.deepEqual(ops(), ["import", "job_cookies", "import"], "no job_end while the import runs");
  s.send({ t: "res", id: s.main.filter((q) => q.op === "import")[1].id, ok: true, data: {} });
  await imp2;
  await ending;
  assert.deepEqual(ops(), ["import", "job_cookies", "import", "job_end"]);
  assert.equal(j.w.left(), null, "no left window");
  assert.ok(!r.logs.some((l) => l.includes("job_end failed")), r.logs.join("\n"));
});

test("C13: a list file with a job's list name, or a remote item that uses that name, ends the job's open at once with a text that names it (fail closed, no wait until job_s); the job's scope gets no list and no list copy, and a remote item's row keeps the file's list", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const s = await r.shim();
  mkdirSync(join(r.dir, "lists"), { recursive: true });
  const file = join(r.dir, "lists", "jobs_linkedin_profile-pdf.json");
  writeFileSync(file, JSON.stringify({ allow: ["b.example"], repo: null }));
  const token = "9b02720efda0d5b7d07668db748060c1448f31f0b8f01806e3ea3c00007c24fe";
  const item = { scope: "box1/web-1", box: "box1", list: "jobs_linkedin_profile-pdf", mcp_token: token };
  const cases: [string, unknown[], boolean, RegExp][] = [
    ["the file, no session", [], true, /the list file jobs_linkedin_profile-pdf\.json has its list name/],
    ["the file and a remote item", [item], true, /the list file jobs_linkedin_profile-pdf\.json has its list name/],
    ["a remote item, no file", [item], false, /a session or a remote item uses its list name jobs_linkedin_profile-pdf/],
  ];
  for (const [what, remote, withFile, text] of cases) {
    if (!withFile) rmSync(file);
    r.stage1c.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [], remote, box: { hosts: [], cookie_names: [] } } as any);
    await until(() => r.stage1c.listsConfirmed());
    const pushes = s.main.filter((q) => q.op === "set_scopes").length;
    const t0 = Date.now();
    await assert.rejects(jobWindows(r).open(`job-${what}`, "https://www.linkedin.com/in/x-y-z"), text, what);
    assert.ok(Date.now() - t0 < 1000, `${what}: at once`);
    await until(() => r.stage1c.listsConfirmed());
    assert.ok(!s.main.filter((q) => q.op === "set_scopes").slice(pushes).some((q) => typeof q.scopes["jobs/linkedin.profile-pdf"] === "string"), `${what}: no object gives the job's scope a list`);
    const last = s.main.filter((q) => q.op === "set_scopes").at(-1);
    if (remote.length) assert.equal(last.scopes["box1/web-1"], "jobs_linkedin_profile-pdf", `${what}: the remote item keeps its list`);
    if (withFile && remote.length) assert.deepEqual(last.lists["jobs_linkedin_profile-pdf"], ["b.example"], `${what}: the file's list`);
    const copies = join(r.dir, "state", "session-lists");
    assert.ok(!existsSync(copies) || !readdirSync(copies, { recursive: true }).some((n) => String(n).startsWith("jobs")), `${what}: no list copy of the job's scope`);
  }
  assert.equal([...s.fr.sent("tabs.create"), ...s.fr.sent("windows.create")].length, 0, "no tab");
});

test("C13: a job's row is its own: a late end of the last job never ends the scope of the next job of the kind", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  const SCOPE = jobScope("linkedin.profile-pdf");
  await r.stage1c.jobStarts("job-1", SCOPE, ["linkedin.com"]);
  await r.stage1c.jobStarts("job-2", SCOPE, ["linkedin.com"]);
  const ended: string[] = [];
  const endScope = r.port.endScope.bind(r.port);
  r.port.endScope = (scope) => { ended.push(scope); endScope(scope); };
  r.stage1c.jobEnds("job-1");
  await until(() => r.stage1c.listsConfirmed());
  assert.deepEqual(ended, [], "no end_scope while the next job has the scope");
  assert.equal(s.main.filter((q) => q.op === "set_scopes").at(-1).scopes[SCOPE], "jobs_linkedin_profile-pdf");
  assert.equal(r.model.noList(SCOPE), false);
  r.stage1c.jobEnds("job-1");
  assert.deepEqual(ended, [], "a second end of the same job changes nothing");
  r.stage1c.jobEnds("job-2");
  await until(() => r.stage1c.listsConfirmed() && !Object.hasOwn(s.main.filter((q) => q.op === "set_scopes").at(-1).scopes, SCOPE));
  assert.deepEqual(ended, [SCOPE]);
});

test("C13: at a job's end its tab's end and its window's end (job_end) take its row whatever its script does: a script that never closes its tab leaves no row after the next job's end, and its late open adds none; a second open of a job is refused", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  const SCOPE = jobScope("linkedin.profile-pdf");
  let uses = 0;
  const j = jobWindows(r, { using: (d) => { uses += d; } });
  const named = () => Object.hasOwn(s.main.filter((q) => q.op === "set_scopes").at(-1).scopes, SCOPE);
  const { p: first } = await j.open("job-1");
  assert.equal(uses, 1);
  // A job opens one tab: a second open is refused and leaves the first one as it is.
  await assert.rejects(first.open("https://www.linkedin.com/in/example-person-1a2b3c", { signal: new AbortController().signal }), /a job opens one tab/);
  assert.equal(uses, 1);
  assert.equal(named(), true);
  // The engine at job 1's end; its script never closes the tab.
  await first.end!();
  assert.equal(uses, 0, "the job's connection closed");
  assert.equal(s.fr.sent("debugger.sendCommand", "Page.resetNavigationHistory").length, 1, "the tab's history goes before its close");
  assert.equal(named(), true, "the row stays until job_end");
  await first.endWindow!();
  await until(() => !named() && r.stage1c.listsConfirmed());
  // The next job of the kind, to its end: no row of job 1 keeps the scope.
  const second = await j.open("job-2");
  assert.equal(named(), true);
  await second.tab.close();
  await second.p.endWindow!();
  await until(() => !named() && r.stage1c.listsConfirmed());
  assert.equal(r.model.noList(SCOPE), true, "the scope has no list after the next job's end");
  // Job 1's script opens late: no row, no tab.
  const pushes = s.main.filter((q) => q.op === "set_scopes").length;
  await assert.rejects(first.open("https://www.linkedin.com/in/example-person-1a2b3c", { signal: new AbortController().signal }), /the job's time is over/);
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(!s.main.filter((q) => q.op === "set_scopes").slice(pushes).some((q) => Object.hasOwn(q.scopes, SCOPE)), "no row for the late open");
  assert.equal(s.fr.sent("windows.create").length, 2, "two windows: one for each job");
});

test("C13: with the link down a job's scope gets no wait: the open fails at once, and a link that goes down during the wait fails it too; the job's own end runs also when the connection's close fails", async (t) => {
  const r = await rig(t, { remoteScopes: true });
  const j = jobWindows(r);
  const t0 = Date.now();
  await assert.rejects(j.open("job-1", "https://www.linkedin.com/in/x-y-z"), /the agent browser's link is down/);
  assert.ok(Date.now() - t0 < 1000, "at once");
  const s = await r.shim();
  r.sessions({ "owner.repo": ["a.example"] });
  await until(() => r.stage1c.listsConfirmed());
  s.answerMain = () => null;
  const waiting = j.open("job-2", "https://www.linkedin.com/in/x-y-z");
  await until(() => s.main.filter((q) => q.op === "set_scopes").some((q) => Object.hasOwn(q.scopes, "jobs/linkedin.profile-pdf")));
  s.s.destroy();
  await assert.rejects(waiting, /the agent browser's link is down/);
  // A model whose close fails: the use count and the job's end still run (a finally).
  let uses = 0;
  const ends: string[] = [];
  const fake = {
    notReady: () => null, noList: () => false,
    open: (_scope: string, socket: { send(text: string): void }) => ({ socket }),
    onMessage: async (c: { socket: { send(text: string): void } }, msg: { id: number }) => { c.socket.send(JSON.stringify({ id: msg.id, error: { message: "made-up failure" } })); },
    close: async () => { throw new Error("made-up close failure"); },
  };
  (fake as any).actPort = () => ({ link: () => 1 });
  const broken = jobWindows(r, { scopes: { jobStarts: async () => {}, jobEnds: (job) => { ends.push(job); } }, model: () => fake, using: (d) => { uses += d; } });
  await assert.rejects(broken.open("job-3", "https://www.linkedin.com/in/x-y-z"), /made-up failure/);
  assert.deepEqual([uses, ends], [0, ["job-3"]]);
});

// ------------------------------------------------------------------ the real service with the link

const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };

test("the service with the link: link.sock (0600) and the host files of its shim; sender gives the pinned sender package; a peer that is not the service's Chrome is refused", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-svc-link-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const logs: string[] = [];
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "the test gives no pidfd" }, xdotool: null },
  });
  try {
    assert.equal(statSync(join(dir, "link.sock")).mode & 0o777, 0o600);
    assert.ok(logs.some((l) => /service: ready \(pid \d+; the Chrome unit runs, with the native link\)/.test(l)));
    const manifest = JSON.parse(readFileSync(manifestPath(w.paths.profile), "utf8"));
    assert.deepEqual(manifest, { name: "sh.agentwatch.browser", description: "agent-browser link", path: wrapperPath(w.paths.state), type: "stdio", allowed_origins: [`chrome-extension://${RECEIVER_ID}/`] });
    assert.match(readFileSync(wrapperPath(w.paths.state), "utf8"), new RegExp(`AGENT_BROWSER_LINK_SOCKET='${join(dir, "link.sock").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}'`));
    // The service's sender op (any kind may read it), on its control door, with this process as the daemon: no
    // expected command file exists, so the door refuses it; the op is checked on the handler instead.
    assert.deepEqual(await s.state.handle({ t: "req", id: "q5", op: "sender", by: DAEMON } as any), { data: senderData() });
    // This process is not the service's Chrome's child: the link refuses it and logs the reason.
    const c = connect(join(dir, "link.sock"));
    c.on("error", () => {});
    c.write(`${JSON.stringify(HELLO)}\n`);
    await until(() => logs.some((l) => l.startsWith("link: refused 1 peer(s)")));
    assert.ok(logs.some((l) => l.includes(WHY.noChrome) || l.includes(WHY.parent)), logs.filter((l) => l.startsWith("link:")).join("; "));
    assert.equal(s.link?.connected(), false);
    // status: no Chrome runs, so no extension version.
    assert.equal((s.state.status() as any).extension_version, null);
    c.destroy();
  } finally { await s.stop(); }
  assert.equal(existsSync(join(dir, "link.sock")), false, "the link socket goes at the stop");
});

test("the service with no link option keeps stage 1b part 1's form: no link socket and no host files; sender still answers", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-svc-nolink-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
  });
  try {
    assert.equal(s.link, null);
    assert.equal(existsSync(manifestPath(w.paths.profile)), false);
    assert.equal(((await s.state.handle({ t: "req", id: "q5", op: "sender", by: DAEMON } as any)) as any).data.id, "bpfkgknpndlpkcffmaaelkfcbpackiip");
  } finally { await s.stop(); }
});

test("the service's wiring: a shim on its link gets stage 1c's set_scopes, the model takes the confirmed line, the watch's port says confirmed, and the status's extension version is the receiver's", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-svc-wire-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const x = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-nolisten", "tcp", "-auth", w.paths.xauth, "-screen", "0", "1280x900x24"] });
  const ch = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`, "about:blank"] });
  const { writeJsonDurable } = await import("../src/service/unit/record.ts");
  writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, display_size: [1280, 900], xvfb_pid: x.pid, xvfb_start: x.start, chrome_pid: ch.pid, chrome_start: ch.start, chrome: { kind: "chromium", version: "" }, chrome_bin: "/usr/bin/chromium" });
  mkdirSync(join(dir, "lists"));
  writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["a.example"], repo: "owner/repo" }));
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true, pid: 4242 }) },
  });
  const shim = new FakeShim(join(dir, "link.sock"));
  try {
    await new Promise((r) => shim.s.once("connect", r));
    shim.send(HELLO);
    s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [{ scope: "web-1", repo: "owner/repo", roots: [{ pid: process.pid, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null }], remote: [], box: { hosts: [], cookie_names: [] } } as any);
    await until(() => shim.main.some((q) => q.op === "set_scopes"));
    const watchPort = (s.part as any).o.link;
    await until(() => watchPort.confirmed() === true);
    assert.equal(watchPort.ready(), true);
    const model = (s.agent as any).relay.model;
    await until(() => model.named("web-1") && model.notReady() === null);
    assert.equal((s.state.status() as any).extension_version, "0.3.6");
    assert.ok(shim.fr.requests.some((q) => q.op === "bridge.info"), "the model's bridge goes to the shim");
  } finally { shim.s.destroy(); await s.stop(); }
});

test("the service's wiring with --triggered-jobs: the engine's job window opens through the receiver in the scope jobs/linkedin.profile-pdf with the kind's sites and cookies, and its job_end goes at its end; the receiver's hello without the feature job gives extension_update; a remote item of box jobs is a bad request", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("tjobs-svc-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const x = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-nolisten", "tcp", "-auth", w.paths.xauth, "-screen", "0", "1280x900x24"] });
  const ch = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`, "about:blank"] });
  const { writeJsonDurable } = await import("../src/service/unit/record.ts");
  writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, display_size: [1280, 900], xvfb_pid: x.pid, xvfb_start: x.start, chrome_pid: ch.pid, chrome_start: ch.start, chrome: { kind: "chromium", version: "" }, chrome_bin: "/usr/bin/chromium" });
  mkdirSync(join(dir, "lists"));
  writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["a.example"], repo: "owner/repo" }));
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true, pid: 4242 }) },
    triggeredJobs: { timeMachine: null, autoStart: false },
  });
  const shim = new FakeShim(join(dir, "link.sock"));
  try {
    await new Promise((r) => shim.s.once("connect", r));
    shim.send(HELLO);
    const sessions = (remote: unknown[]) => ({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [{ scope: "web-1", repo: "owner/repo", roots: [{ pid: process.pid, start: 1 }], cgroup: null, lifetime_id: null, mcp_token: null }], remote, box: { hosts: [], cookie_names: [] } });
    await s.state.handle(sessions([]) as any);
    const model = (s.agent as any).relay.model;
    await until(() => model.named("web-1") && model.notReady() === null);
    const browser = (s.jobs!.engine as any).browser;
    assert.equal(browser.window().extension_update, true, "a receiver with no feature job: extension_update");
    shim.send({ ...HELLO, features: [...HELLO.features, JOB_FEATURE] });
    await until(() => browser.window().extension_update === false);
    const pages = (s.jobs!.engine as any).pages(jobScope("linkedin.profile-pdf"), ["linkedin.com"], "job-1");
    assert.deepEqual(await pages.window({ signal: new AbortController().signal, waiting: () => {}, granted: () => {} }), { t: "open" });
    const tab = await pages.open("https://www.linkedin.com/in/example-person-1a2b3c", { signal: new AbortController().signal });
    assert.deepEqual(shim.fr.sent("windows.create").map((q) => q.args.slice(1)), [["jobs/linkedin.profile-pdf", "job"]]);
    assert.equal(shim.fr.sent("tabs.create").length, 0);
    assert.deepEqual(shim.main.filter((q) => q.op === "set_scopes").at(-1).lists["jobs_linkedin_profile-pdf"], ["linkedin.com"]);
    assert.deepEqual(shim.main.filter((q) => q.op === "job_cookies").map((q) => q.domain), ["linkedin.com"]);
    await tab.close();
    await pages.endWindow();
    assert.equal(shim.main.filter((q) => q.op === "job_end").length, 1);
    const token = "9b02720efda0d5b7d07668db748060c1448f31f0b8f01806e3ea3c00007c24fe";
    // The control door's shape step (C12): the daemon never sends such an item, and the service refuses it.
    const has = () => true;
    assert.equal(checkRequest(sessions([{ scope: "box1/web-9", box: "box1", list: "owner.repo", mcp_token: token }]), has), null);
    assert.equal(checkRequest(sessions([{ scope: "jobs/linkedin.profile-pdf", box: "jobs", list: "owner.repo", mcp_token: token }]), has), ERR.bad);
    assert.equal(checkRequest(sessions([{ scope: "Jobs/web-9", box: "Jobs", list: "owner.repo", mcp_token: token }]), has), ERR.bad, "also in another case");
  } finally { shim.s.destroy(); await s.stop(); }
});

test("C12 with the job window: a service with --triggered-jobs writes no history.saving_disabled into the shared profile, and at its first Chrome start gives back the value that an earlier service kept, then removes the file", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("tjobs-svc-history-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  // An earlier service turned history saving off and kept the profile's own value (false).
  mkdirSync(join(w.paths.profile, "Default"), { recursive: true, mode: 0o700 });
  writeFileSync(w.paths.preferences, JSON.stringify({ history: { saving_disabled: true } }));
  mkdirSync(w.paths.state, { recursive: true, mode: 0o700 });
  writeFileSync(join(w.paths.state, HISTORY_FILE), JSON.stringify({ had: true, value: false }), { mode: 0o600 });
  mkdirSync(join(dir, "lists"));
  const tools = new FakeTools();
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true, pid: 4242 }) },
    triggeredJobs: { timeMachine: null, autoStart: false },
  });
  try {
    await s.state.handle({ t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] } as any);
    await s.state.handle({ t: "req", id: "st", op: "start", by: { kind: "token", user: "ann", via: "cli" } } as any);
    await until(() => w.named("chromium").length === 1, 10_000);
    assert.deepEqual(JSON.parse(readFileSync(w.paths.preferences, "utf8")).history, { saving_disabled: false }, "the kept value is back");
    assert.equal(existsSync(join(w.paths.state, HISTORY_FILE)), false, "and the file is gone");
  } finally { await s.stop(); }
});
