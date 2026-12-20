// Stage 1c of the self-contained agent browser (board ab-v16.94.4): the lists, the scopes, the prompts and the sign-ins
// inside `agent-browser service`, behind the receiver port (src/service/receiver.ts). The service's stage 1a handler
// runs with stage 1c's part, a fake of the receiver port and a fake clock; the last tests run it behind the real control
// door (contract C12) and against the vectors. The cases are agentwatch's reference cases of
// tests/daemon/browser/test_service.py (the push of set_scopes and the line, set_sessions, session_ended and the list
// copies, the list change, the import, on_blocked and the status of the lists), ported. Each test uses temp folders
// only: never the operator's lists, state or sockets. Every payload is a test payload made here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { OPS, ControlDoor, SIGN_INS_AGENT_OPS, SIGN_INS_USERNAME_OPS, type Admit, type Req } from "../src/service/control.ts";
import { LATER_OPS, STAGE_1B2_OPS, Stage1a, STAGE_1A_OPS } from "../src/service/service.ts";
import { STAGE_1B1_OPS } from "../src/service/unit/part.ts";
import { STAGE_1E1_OPS } from "../src/service/signins/part.ts";
import { LEASE_OPS } from "../src/service/lease.ts";
import { NO_RECEIVER, ReceiverError, type ReceiverEvents, type ReceiverPort } from "../src/service/receiver.ts";
import { AGENT_LISTS_WAIT, SCOPES_ADDRESSES_TEXT, DISMISS_WRITE_ERROR, IMPORT_WAIT_MS, LAUNCH_HELD_TEXT, LIST_DAMAGED_ERROR, LISTS_FOLDER_TEXT, PUSH_RETRY_MS, SCOPES_ERROR_TEXT, SET_SCOPES_WAIT_MS, Stage1c, STAGE_1C_OPS, UNREAD_LIST_ERROR, UNREAD_TEXT, type Clock, type Stage1cOptions } from "../src/service/stage1c.ts";
import { ADDRESS_CAP_REASON, ADDRESSES_DAMAGED_TEXT, addressSkippedText, DAMAGED_TEXT } from "../src/service/lists/lists.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { RECEIVER_MISSING_TEXT, RECEIVER_OFF_SEND_TEXT, RECEIVER_WAIT_MS } from "../src/service/signin/send-text.ts";
import { MAX_SEND_BYTES } from "../src/service/signin/payload.ts";
import { DAEMON_HELLO, daemonClient, sleep } from "./fake-daemon.ts";
import { fakeApfs } from "./fake-apfs.ts";
import { harness } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const SENTINEL = "s3cr3t-SENTINEL-cookie-value-7f3a";
const STORAGE_SENTINEL = "s3cr3t-SENTINEL-storage-value-91c2";
const I2 = /\b(stop|start|restart)/i;
const OPERATOR_HINT = /(?:\bbrowser (?:stop|start)\b|\bstop and start\b|\bagentwatch restart\b)|Update it\./i;
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/** A fake clock: its timers run only when a test moves it. */
class FakeClock implements Clock {
  t = 0;
  private n = 0;
  private readonly timers = new Map<number, { at: number; f: () => void }>();
  now() { return this.t; }
  setTimeout(f: () => void, ms: number) { const id = ++this.n; this.timers.set(id, { at: this.t + ms, f }); return id; }
  clearTimeout(h: unknown) { this.timers.delete(h as number); }
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.timers].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].f();
      await settle();
    }
    this.t = end;
    await settle();
  }
}

type Pending = { op: string; body: any; wait: number; resolve: (d: any) => void; reject: (e: Error) => void };
/** A fake of the receiver port: `mode` answers each set_scopes (ok, a refusal, a timeout, or held for the test). */
class FakeReceiver implements ReceiverPort {
  events!: ReceiverEvents;
  up = false;
  mode: "ok" | "hold" | "refuse" | "timeout" = "ok";
  importMode: "ok" | "hold" | ReceiverError = "ok";
  refuseText = "tabs: not closed";
  refused = 0;
  importCounts: Record<string, unknown> = { cookies_removed: 0, cookies_set: 4, tabs_closed: 0, local: 1, session: 1, idb_databases: 1, idb_records: 1, cache_entries: 1, errors: [] };
  readonly requests: Pending[] = [];
  readonly lines: AllowlistLine[] = [];
  readonly ends: string[] = [];
  readonly order: string[] = [];
  /** The hello's features (C4): a test adds `addresses`. */
  readonly feats = new Set<string>();
  features() { return this.feats; }
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  request(op: "set_scopes" | "import", body: Record<string, unknown>, wait: number): Promise<Record<string, unknown>> {
    if (!this.up) return Promise.reject(new ReceiverError("down", "the agent extension is not connected"));
    return new Promise((resolve, reject) => {
      const p: Pending = { op, body: JSON.parse(JSON.stringify(body)), wait, resolve, reject };
      this.requests.push(p);
      this.order.push(op);
      const mode = op === "set_scopes" ? this.mode : this.importMode;
      if (mode === "ok") resolve(op === "set_scopes" ? { rules: 1, closed: 0, refused: this.refused } : { ...this.importCounts });
      else if (mode === "refuse") reject(new ReceiverError("refused", this.refuseText));
      else if (mode === "timeout") reject(new ReceiverError("timeout", "timeout"));
      else if (mode instanceof ReceiverError) reject(mode);
    });
  }
  allowlist(line: AllowlistLine) { this.lines.push(JSON.parse(JSON.stringify(line))); this.order.push("line"); }
  endScope(scope: string) { this.ends.push(scope); this.order.push(`end ${scope}`); }
  connect() { this.up = true; this.events.up(); }
  drop() { this.up = false; this.events.down(); }
  pushes() { return this.requests.filter((r) => r.op === "set_scopes").map((r) => r.body); }
  imports() { return this.requests.filter((r) => r.op === "import"); }
}

type Rig = { dir: string; lists: string; state: string; clock: FakeClock; rx: FakeReceiver; part: Stage1c; svc: Stage1a; logs: string[]; evs: any[]; done: () => void;
  req: (op: string, fields?: Record<string, unknown>, kind?: string) => Promise<any> };
let ids = 0;
function rig(o: { receiver?: ReceiverPort; before?: (dir: string) => void; writeEnded?: (p: string, v: unknown) => void; foldCase?: boolean; receiverOff?: () => string | null; keep?: Stage1cOptions["keep"]; extra?: Partial<Stage1cOptions> } = {}): Rig {
  const dir = tempDir("ab-1c-");
  const lists = join(dir, "config", "browser", "lists"), state = join(dir, "state");
  o.before?.(dir);
  const clock = new FakeClock(), rx = new FakeReceiver(), logs: string[] = [], evs: any[] = [];
  const part = new Stage1c({ listsFolder: lists, stateFolder: state, receiver: o.receiver ?? rx, log: (l) => logs.push(l), clock, wall: () => 1000 + clock.t / 1000, writeEnded: o.writeEnded, ...(o.receiverOff ? { receiverOff: o.receiverOff } : {}), ...(o.keep ? { keep: o.keep } : {}), ...o.extra });
  // The second part lists remote_scopes (the MCP part's while its carrier rule can run; stage 5 T4), so status gives remote (C12's feature rule).
  const svc = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part, { ops: {}, features: () => ["remote_scopes"] }], foldCase: o.foldCase });
  svc.attach((ev) => evs.push(ev));
  const req = async (op: string, fields: Record<string, unknown> = {}, kind?: string) => {
    const k = kind ?? (OPS[op].kinds === null ? "daemon" : OPS[op].kinds![0]);
    const r = { t: "req", id: `r${++ids}`, op, by: { kind: k, user: "ann", via: k === "operator" ? "web" : "daemon" }, ...fields } as Req;
    return await svc.handle(r);
  };
  return { dir, lists, state, clock, rx, part, svc, logs, evs, req, done: () => { part.stop(); rmSync(dir, { recursive: true, force: true }); } };
}
function withRig(f: (r: Rig) => Promise<void>, o?: Parameters<typeof rig>[0]): () => Promise<void> {
  return async () => { const r = rig(o); try { await f(r); } finally { r.done(); } };
}
const sess = (scope: string, repo: string | null = "a/b", roots: [number, number][] = [[101, 5000]], lifetime_id: string | null = `lt-${scope}`, mcp_token: string | null = null) =>
  ({ scope, repo, roots: roots.map(([pid, start]) => ({ pid, start })), cgroup: null, lifetime_id, mcp_token });
const BOX = { hosts: ["box.localhost"], cookie_names: ["__Host-session"] };
const setSessions = (r: Rig, sessions: unknown[], box = BOX) => r.req("set_sessions", { sessions, remote: [], box });
const W = sess("w");
const W_BODY = { lists: { "a.b": [] as string[] }, scopes: { w: "a.b" }, default: null, operator: "*" };
const writeList = (r: Rig, name: string, body: unknown) => { mkdirSync(r.lists, { recursive: true }); writeFileSync(join(r.lists, `${name}.json`), typeof body === "string" ? body : JSON.stringify(body)); };
const ended = (r: Rig) => JSON.parse(readFileSync(join(r.state, "ended-scopes.json"), "utf8"));
const copyOf = (r: Rig, scope: string) => { const p = join(r.state, "session-lists", scope, "allowlist.json"); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
const status = async (r: Rig) => (await r.req("status")).data;
const filesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const failingDisk = (disk: { failing: boolean }) => (p: string, v: unknown) => {
  if (disk.failing) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(v));
};

// ------------------------------------------------------------------ the ops and the port

test("stage 1c adds its seven ops to the service's table; start and stop come with stage 1b part 1's part, sender with stage 1b part 2's, and each op of C12 is in one place", withRig(async (r) => {
  assert.deepEqual([...STAGE_1C_OPS].sort(), ["import", "launch_check", "list_set", "lists_get", "prompt_allow", "prompt_dismiss", "prompts_get"]);
  assert.deepEqual(Object.keys(r.part.ops).sort(), [...STAGE_1C_OPS].sort());
  // Stage 1e part 1 (board ab-v16.97.2) added the last later ops, the stored sign-ins' (their part: signins/part.ts).
  assert.deepEqual(LATER_OPS, {});
  assert.deepEqual([...STAGE_1A_OPS, ...STAGE_1C_OPS, ...STAGE_1B1_OPS, ...STAGE_1B2_OPS, ...STAGE_1E1_OPS, ...SIGN_INS_AGENT_OPS, ...SIGN_INS_USERNAME_OPS, ...LEASE_OPS].sort(), Object.keys(OPS).sort());
  for (const op of STAGE_1C_OPS) assert.equal(r.svc.has(op), true, op);
  for (const op of [...STAGE_1E1_OPS, ...SIGN_INS_AGENT_OPS, ...SIGN_INS_USERNAME_OPS]) assert.equal(r.svc.has(op), false, `${op}: only a service with the stored sign-ins' part has it`);
  assert.equal(new Stage1a({ agentDoor: { url: (s) => s, state: () => ({ form: "pidfd" }) } }).has("list_set"), false, "a service with no part");
}));

test("the receiver port with no native link (NO_RECEIVER, until stage 1b part 2): never up, so no object goes and the model gets no line", withRig(async (r) => {
  await setSessions(r, [W]);
  await settle();
  assert.equal(NO_RECEIVER.isUp(), false);
  await assert.rejects(NO_RECEIVER.request("set_scopes", {}, 10), (e: any) => e instanceof ReceiverError && e.kind === "down");
  assert.equal(r.part.listsConfirmed(), false);
}, { receiver: NO_RECEIVER }));

// ------------------------------------------------------------------ item 2: the scopes, the push and the line

test("no set_scopes before the first complete set_sessions (C4 rule 1); then a hello sends the book's object with C4's 10 s wait", withRig(async (r) => {
  r.rx.connect();
  await settle();
  assert.deepEqual<Pending[]>(r.rx.requests, [], "no object before the first set_sessions");
  assert.equal(r.part.sessionsRead(), false);
  await setSessions(r, [W]);
  await settle();
  assert.equal(SET_SCOPES_WAIT_MS, 10_000);
  assert.equal(PUSH_RETRY_MS, 10_000);
  assert.deepEqual(r.rx.requests.map((x) => [x.op, x.body, x.wait]), [["set_scopes", W_BODY, 10_000]]);
  assert.equal(r.part.listsConfirmed(), true);
  assert.equal(r.part.sessionsRead(), true);
}));

test("every hello pushes the object again; zero sessions push empty objects", withRig(async (r) => {
  await setSessions(r, []);
  r.rx.connect();
  await settle();
  r.rx.drop();
  r.rx.connect();
  await settle();
  assert.deepEqual(r.rx.pushes(), [{ lists: {}, scopes: {}, default: null, operator: "*" }, { lists: {}, scopes: {}, default: null, operator: "*" }]);
}));

test("only an ok in time writes the line, with the roots; a refusal or a timeout writes none, names the error for the operator, and goes again after 10 s", async () => {
  for (const mode of ["refuse", "timeout"] as const) {
    const r = rig();
    try {
      await setSessions(r, [W]);
      r.rx.mode = mode;
      r.rx.connect();
      await settle();
      assert.deepEqual(r.rx.lines, [], mode);
      assert.equal(r.part.listsConfirmed(), false);
      const error = mode === "refuse" ? "tabs: not closed" : "timeout";
      const s = await status(r);
      assert.ok(s.operator_text.includes("The agent extension did not confirm the lists: " + error), s.operator_text);
      assert.equal(SCOPES_ERROR_TEXT.replace("{error}", error), "the agent extension did not confirm the lists: " + error);
      assert.ok(s.agent_text.includes(AGENT_LISTS_WAIT) && !s.agent_text.includes(error), "the agent's text says the lists wait, and no error text");
      await r.clock.advance(PUSH_RETRY_MS - 1);
      assert.equal(r.rx.pushes().length, 1);
      r.rx.mode = "ok";
      await r.clock.advance(1);
      assert.equal(r.rx.pushes().length, 2);
      assert.deepEqual(r.rx.lines, [{ t: "allowlist", ...W_BODY, roots: { w: [{ pid: 101, start: 5000 }] } }]);
      const s2 = await status(r);
      assert.ok(!s2.operator_text.includes("did not confirm"), "the error goes with the ok");
      assert.ok(!s2.agent_text.includes(AGENT_LISTS_WAIT));
      assert.equal(r.part.listsConfirmed(), true);
    } finally { r.done(); }
  }
});

test("the receiver's error text that holds $&, $$, $` or $' goes into the operator's text as it is", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.mode = "refuse";
  r.rx.refuseText = "tabs: a$&b $$ c$`d e$'f";
  r.rx.connect();
  await settle();
  const s = await status(r);
  assert.ok(s.operator_text.includes("The agent extension did not confirm the lists: tabs: a$&b $$ c$`d e$'f"), s.operator_text);
}));

test("a list that the receiver refuses goes again every 10 s, and a confirmation ends the retries", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.mode = "refuse";
  r.rx.connect();
  await settle();
  await r.clock.advance(3.5 * PUSH_RETRY_MS);
  assert.equal(r.rx.pushes().length, 4, "at 0, 10, 20 and 30 s");
  r.rx.mode = "ok";
  await r.clock.advance(PUSH_RETRY_MS);
  assert.equal(r.part.listsConfirmed(), true);
  const n = r.rx.pushes().length;
  await r.clock.advance(180_000);
  assert.equal(r.rx.pushes().length, n, "no push after the ok");
}));

test("a list file that changed outside the service goes to the receiver at the next check (every 10 s while the link is up)", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  assert.equal(r.rx.pushes().length, 1);
  await r.clock.advance(PUSH_RETRY_MS);
  assert.equal(r.rx.pushes().length, 1, "nothing changed: no push");
  writeList(r, "a.b", { allow: ["hand.localhost"], repo: "a/b" });
  assert.equal(r.part.listsConfirmed(), false, "the current object is not the confirmed one");
  await r.clock.advance(PUSH_RETRY_MS);
  assert.deepEqual(r.rx.pushes().at(-1)!.lists, { "a.b": ["hand.localhost"] });
  assert.equal(r.part.listsConfirmed(), true);
}));

test("a push on its way confirms nothing; a change meanwhile waits for it, and only the newest object counts", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.mode = "hold";
  r.rx.connect();
  await settle();
  assert.equal(r.part.listsConfirmed(), false);
  await r.req("list_set", { list: "a.b", add: ["a.example"], remove: [] });
  await r.req("list_set", { list: "a.b", add: ["b.example"], remove: [] });
  await settle();
  assert.equal(r.rx.pushes().length, 1, "one push at a time");
  r.rx.requests[0].resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.equal(r.rx.pushes().length, 2);
  assert.deepEqual(r.rx.pushes()[1].lists, { "a.b": ["a.example", "b.example"] });
  assert.equal(r.part.listsConfirmed(), false);
  r.rx.requests[1].resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.equal(r.part.listsConfirmed(), true);
  assert.deepEqual(r.rx.lines.map((l) => l.lists["a.b"]), [[], ["a.example", "b.example"]], "each ok writes its line");
}));

test("C13: a job's wait for its scope's line ends at once with a text that names the list file when the line gives the scope no list (a list file of its list name came after the job's start)", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  assert.equal(r.part.listsConfirmed(), true);
  r.rx.mode = "refuse";
  let error: Error | null = null;
  r.part.jobStarts("job-1", "jobs/linkedin.profile-pdf", ["linkedin.com"]).catch((e: Error) => { error = e; });
  await settle();
  assert.equal(r.rx.lines.length, 1, "no line for the refused push");
  writeList(r, "jobs_linkedin_profile-pdf", { allow: ["b.example"], repo: null });
  r.rx.mode = "ok";
  await r.clock.advance(PUSH_RETRY_MS);
  assert.equal(r.rx.lines.length, 2);
  assert.equal(r.rx.lines[1].scopes["jobs/linkedin.profile-pdf"], null, "the line gives the job's scope no list");
  assert.match((error as Error | null)?.message ?? "", /the list file jobs_linkedin_profile-pdf\.json has its list name/);
}));

test("an ok after a link change writes no line: only the new link's push does", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.mode = "hold";
  r.rx.connect();
  await settle();
  r.rx.drop();
  r.rx.mode = "ok";
  r.rx.connect();
  await settle();
  r.rx.requests[0].resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.equal(r.rx.lines.length, 1, "the line of the new link's push only");
  assert.equal(r.part.listsConfirmed(), true);
}));

test("a root change writes the last confirmed object with the new roots at once, with no new set_scopes; the same roots write nothing; before the first ok on a link nothing", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  assert.equal(r.rx.lines.length, 1);
  await setSessions(r, [sess("w", "a/b", [[101, 5000], [102, 5001]])]);
  assert.equal(r.rx.pushes().length, 1, "no new set_scopes");
  assert.deepEqual(r.rx.lines.at(-1)!.roots, { w: [{ pid: 101, start: 5000 }, { pid: 102, start: 5001 }] });
  await setSessions(r, [sess("w", "a/b", [[101, 5000], [102, 5001]])]);
  assert.equal(r.rx.lines.length, 2, "the same roots write no line");
  r.rx.drop();
  await setSessions(r, [sess("w", "a/b", [[103, 5002]])]);
  assert.equal(r.rx.lines.length, 2, "no line while the link is down");
  r.rx.mode = "hold";
  r.rx.connect();
  await settle();
  await setSessions(r, [sess("w", "a/b", [[201, 6000]])]);
  assert.equal(r.rx.lines.length, 2, "no line before the first ok of the new link");
  r.rx.requests.at(-1)!.resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.deepEqual(r.rx.lines.at(-1)!.roots, { w: [{ pid: 201, start: 6000 }] });
}));

test("a session's end: the file first, then end_scope to the model, then the push without it; the ok prunes the file", withRig(async (r) => {
  await setSessions(r, [W, sess("x", "a/b", [[104, 5003]])]);
  r.rx.connect();
  await settle();
  r.rx.order.length = 0;
  await r.req("session_ended", { scope: "x" });
  assert.equal(r.rx.order[0], "end x");
  await settle();
  assert.deepEqual(r.rx.order.slice(1), ["set_scopes", "line"]);
  assert.deepEqual(r.rx.lines.at(-1)!.scopes, { w: "a.b" });
  assert.deepEqual(ended(r), { ended: [] });
}));

test("the file of ended scopes is written before end_scope goes", async () => {
  const seen: unknown[] = [];
  const r = rig();
  try {
    await setSessions(r, [W, sess("x")]);
    r.rx.mode = "hold";
    r.rx.connect();
    await settle();
    const orig = r.rx.endScope.bind(r.rx);
    r.rx.endScope = (s) => { seen.push(ended(r)); orig(s); };
    await r.req("session_ended", { scope: "x" });
    assert.deepEqual(seen, [{ ended: ["x"] }]);
  } finally { r.done(); }
});

test("board ab-v16.94.26 (review-159b N1): on the Mac (a fake of APFS for the list copies), in the order s1 live, S1 dropped; s1 ends; set_sessions with only S1; then session_ended s1, the file of ended scopes records s1 and the object goes again, and nothing of S1 goes: no end_scope, S1's list copy and its name in the object stay; on Linux s1's end goes to the parts", async () => {
  for (const mac of [true, false]) {
    const r = rig({ foldCase: mac });
    const apfs = mac ? fakeApfs(join(r.state, "session-lists")) : null;
    try {
      writeList(r, "a.b", { allow: ["a.example"], repo: "a/b" });
      const S1 = sess("S1", "a/b", [[102, 2]]);
      await setSessions(r, [sess("s1")]);
      await setSessions(r, [sess("s1"), S1]);
      r.rx.connect();
      await settle();
      // s1 ends; the set_sessions with only S1 comes before s1's session_ended.
      await setSessions(r, [S1]);
      await settle();
      assert.deepEqual(copyOf(r, "S1"), { allow: ["a.example"] }, "S1 has its list copy");
      r.rx.mode = "hold";
      const n = r.rx.pushes().length;
      await r.req("session_ended", { scope: "s1" });
      await settle();
      assert.deepEqual(ended(r), { ended: ["s1"] }, "the file of ended scopes records s1");
      assert.equal(r.rx.pushes().length, n + 1, "the object goes again");
      assert.deepEqual(r.rx.pushes().at(-1)!.scopes, { S1: "a.b" }, "S1 stays in the object");
      if (mac) {
        assert.deepEqual(r.rx.ends, [], "no end_scope: on APFS the model would remove S1's folder of the stage's files");
        assert.deepEqual(copyOf(r, "S1"), { allow: ["a.example"] }, "S1's list copy stays");
      } else assert.deepEqual(r.rx.ends, ["s1"], "on Linux the end goes to the parts");
      // The ok in time prunes the name, as at each end.
      r.rx.requests.at(-1)!.resolve({ rules: 1, closed: 0, refused: 0 });
      await settle();
      assert.deepEqual(ended(r), { ended: [] });
    } finally { apfs?.restore(); r.done(); }
  }
});

test("no end_scope for a scope that another live session holds, but the push still goes", withRig(async (r) => {
  await setSessions(r, [sess("x"), sess("x", "c/d", [[102, 2]]), W]);
  r.rx.connect();
  await settle();
  const n = r.rx.pushes().length;
  await r.req("session_ended", { scope: "x" });
  await settle();
  assert.deepEqual(r.rx.ends, []);
  assert.equal(r.rx.pushes().length, n + 1);
}));

test("an ok for an object from before the end writes a line without the scope; the next push goes at once", withRig(async (r) => {
  await setSessions(r, [W, sess("x", "a/b", [[104, 5003]])]);
  r.rx.mode = "hold";
  r.rx.connect();
  await settle();
  await r.req("session_ended", { scope: "x" });
  r.rx.requests[0].resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.deepEqual(r.rx.lines[0].scopes, { w: "a.b" });
  assert.deepEqual(Object.keys(r.rx.lines[0].roots!), ["w"]);
  assert.equal(r.rx.pushes().length, 2);
  r.rx.requests[1].resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  assert.deepEqual(r.rx.lines[1].scopes, { w: "a.b" });
  assert.deepEqual(ended(r), { ended: [] });
}));

test("a freed name sends the next set_scopes at once (the restart gate and the names of the file)", async () => {
  const r = rig({ before: (dir) => { mkdirSync(join(dir, "state"), { recursive: true }); writeFileSync(join(dir, "state", "ended-scopes.json"), JSON.stringify({ ended: ["x"] })); } });
  try {
    await setSessions(r, [sess("x"), W]);
    r.rx.connect();
    await settle();
    assert.deepEqual(r.rx.pushes().map((b) => Object.keys(b.scopes).sort()), [["w"], ["w", "x"]]);
    assert.deepEqual(ended(r), { ended: [] });
  } finally { r.done(); }
});

test("a prune whose write failed goes to the receiver again after 10 s and logs that once; the fixed disk prunes and frees the name", async () => {
  const disk = { failing: true };
  const r = rig({
    before: (dir) => { mkdirSync(join(dir, "state"), { recursive: true }); writeFileSync(join(dir, "state", "ended-scopes.json"), JSON.stringify({ ended: ["x"] })); },
    writeEnded: failingDisk(disk),
  });
  try {
    await setSessions(r, [sess("x", null), W]);
    r.rx.connect();
    await settle();
    assert.deepEqual(r.rx.pushes().map((b) => Object.keys(b.scopes).sort()), [["w"]]);
    await r.clock.advance(4 * PUSH_RETRY_MS);
    assert.ok(r.rx.pushes().length >= 4);
    assert.equal(r.logs.filter((l) => /the prune of the ended names could not be written/.test(l)).length, 1);
    disk.failing = false;
    await r.clock.advance(PUSH_RETRY_MS);
    assert.deepEqual(ended(r), { ended: [] });
    assert.deepEqual(r.rx.lines.at(-1)!.scopes, { w: "a.b", x: "no-repo" });
    const n = r.rx.pushes().length;
    await r.clock.advance(3 * PUSH_RETRY_MS);
    assert.equal(r.rx.pushes().length, n);
  } finally { r.done(); }
});

test("launch_check: null for a free name; while an ended name is held in memory only (its write failed), today's refusal with the write's error", async () => {
  const disk = { failing: false };
  const r = rig({ writeEnded: failingDisk(disk) });
  try {
    await setSessions(r, [W]);
    assert.deepEqual((await r.req("launch_check", { scope: "web-3" })).data, { refusal: null });
    await r.req("session_ended", { scope: "w" });
    assert.deepEqual((await r.req("launch_check", { scope: "w" })).data, { refusal: null }, "in the file: no refusal");
    disk.failing = true;
    await setSessions(r, [sess("v")]);
    await r.req("session_ended", { scope: "v" });
    const refusal = (await r.req("launch_check", { scope: "v" })).data.refusal;
    assert.equal(refusal, LAUNCH_HELD_TEXT.replace("{name}", "v").replace("{error}", "the file of ended scopes cannot be written: ENOSPC"));
    assert.equal(refusal, "A session named v ended a moment ago, and the agent browser could not record it (the file of ended scopes cannot be written: ENOSPC). Choose another name, or wait until the agent browser confirms its lists.");
    const r6 = control.requests.find((v: any) => v.req.id === "r6").res.data.refusal;
    assert.equal(r6, LAUNCH_HELD_TEXT.replace("{name}", "web-1").replace("{error}", "the file of ended scopes cannot be written: ENOSPC"), "the vectors' r6 is the service's text (review-102 B2)");
    assert.doesNotMatch(refusal, I2, "I2: the caller is often an agent");
    disk.failing = false;
    await setSessions(r, []);
    assert.deepEqual((await r.req("launch_check", { scope: "v" })).data, { refusal: null }, "the next write holds the name");
  } finally { r.done(); }
});

test("a session whose repo the daemon cannot read yet (a repo that is no owner/repo) gets the always empty unread-repo list", withRig(async (r) => {
  writeList(r, "no-repo", { allow: ["x.example"], repo: null });
  await setSessions(r, [sess("s", ""), sess("m", null)]);
  r.rx.connect();
  await settle();
  assert.deepEqual(r.rx.pushes()[0], { lists: { "no-repo": ["x.example"], "unread-repo": [] }, scopes: { m: "no-repo", s: "unread-repo" }, default: null, operator: "*" });
  const lists = (await r.req("lists_get")).data.lists;
  assert.deepEqual(lists.find((l: any) => l.name === "unread-repo"), { name: "unread-repo", repo: null, allow: [], addresses: [], sessions: ["s"], error: UNREAD_TEXT });
}));

// ------------------------------------------------------------------ item 1: the lists, list_set, lists_get and the list copies

test("list_set adds and removes entries of one list (never the whole list), writes today's file, answers the list and the refused entries, and the next set_scopes carries it", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  const a = await r.req("list_set", { list: "a.b", add: ["X.com", "bad entry"], remove: [] });
  assert.deepEqual(a, { data: { allow: ["x.com"], addresses: [], refused: [{ entry: "bad entry", reason: "whitespace is not allowed" }] } });
  assert.deepEqual(JSON.parse(readFileSync(join(r.lists, "a.b.json"), "utf8")), { allow: ["x.com"], repo: "a/b" }, "the repo of the list's live session");
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1), { ...W_BODY, lists: { "a.b": ["x.com"] } });
  assert.equal(r.part.listsConfirmed(), true);
  assert.deepEqual(await r.req("list_set", { list: "a.b", add: ["y.com"], remove: [] }), { data: { allow: ["x.com", "y.com"], addresses: [], refused: [] } }, "an add keeps the other entries");
  assert.deepEqual(await r.req("list_set", { list: "a.b", add: [], remove: ["x.com", "y.com"] }), { data: { allow: [], addresses: [], refused: [] } });
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1), W_BODY);
  assert.ok(r.logs.includes("lists: list a.b changed: 1 entries, 0 addresses, 1 refused"));
  assert.ok(r.logs.every((l) => !l.includes("bad entry") && !l.includes("x.com")), "no entry in a log line");
}));

test("list_set of no-repo writes the repo null; a list that no session uses keeps the repo null; the old single list stays as it is", withRig(async (r) => {
  mkdirSync(join(r.lists, ".."), { recursive: true });
  writeFileSync(join(r.lists, "..", "allowlist.json"), JSON.stringify({ allow: ["old.localhost"] }));
  assert.deepEqual(await r.req("list_set", { list: "no-repo", add: ["a.localhost"], remove: [] }), { data: { allow: ["a.localhost"], addresses: [], refused: [] } });
  assert.deepEqual(JSON.parse(readFileSync(join(r.lists, "no-repo.json"), "utf8")), { allow: ["a.localhost"], repo: null });
  await r.req("list_set", { list: "c.d", add: ["c.localhost"], remove: [] });
  assert.equal(JSON.parse(readFileSync(join(r.lists, "c.d.json"), "utf8")).repo, null);
  assert.deepEqual(JSON.parse(readFileSync(join(r.lists, "..", "allowlist.json"), "utf8")), { allow: ["old.localhost"] });
  assert.deepEqual((await r.req("lists_get")).data.old_allow, ["old.localhost"]);
}));

test("list_set refuses the unread-repo list and a list file that cannot be read (which stays as it is); a field that is not a list of text is a bad request at the door", withRig(async (r) => {
  assert.deepEqual(await r.req("list_set", { list: "unread-repo", add: ["x.example"], remove: [] }), { error: UNREAD_LIST_ERROR });
  writeList(r, "a.b", "{not json");
  assert.deepEqual(await r.req("list_set", { list: "a.b", add: ["x.example"], remove: [] }), { error: LIST_DAMAGED_ERROR.replace("{name}", "a.b") });
  assert.equal(readFileSync(join(r.lists, "a.b.json"), "utf8"), "{not json");
  assert.equal(existsSync(join(r.lists, "unread-repo.json")), false);
}));

test("lists_get: each list that has a file or that a live session uses, with its repo, its entries, its sessions and its error; the old single list read only", withRig(async (r) => {
  writeList(r, "c.d", { allow: ["c.localhost"], repo: "c/d" });
  writeList(r, "e.f", "{");
  await setSessions(r, [W, sess("v", "a/b"), sess("m", null)]);
  const d = (await r.req("lists_get")).data;
  assert.deepEqual(d, {
    lists: [
      { name: "a.b", repo: "a/b", allow: [], addresses: [], sessions: ["v", "w"], error: "" },
      { name: "c.d", repo: "c/d", allow: ["c.localhost"], addresses: [], sessions: [], error: "" },
      { name: "e.f", repo: null, allow: [], addresses: [], sessions: [], error: DAMAGED_TEXT },
      { name: "no-repo", repo: null, allow: [], addresses: [], sessions: ["m"], error: "" },
    ],
    old_allow: [],
  });
  const s = await status(r);
  assert.deepEqual(s.lists, ["a.b", "c.d", "e.f", "no-repo"]);
}));

test("list_set takes address entries: a host to allow, an address to addresses in its canonical form, the cap; the file holds addresses only with one; lists_get gives them; with a receiver that lacks the feature addresses no address reaches set_scopes or the model's line; the list copy holds them and the start's sites count them; none reaches a log line", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  const a = await r.req("list_set", { list: "a.b", add: ["x.com", "10.0.1.1", "[FE80::1]", "010.0.1.1", "10.0.0.0/8", "example.com:443"], remove: [] });
  assert.deepEqual(a, { data: { allow: ["x.com"], addresses: ["10.0.1.1", "fe80::1"], refused: [
    { entry: "010.0.1.1", reason: "write the address as four decimal numbers with no leading zero" },
    { entry: "10.0.0.0/8", reason: "a range is not allowed" },
    { entry: "example.com:443", reason: "a port is not allowed" },
  ] } });
  assert.deepEqual(JSON.parse(readFileSync(join(r.lists, "a.b.json"), "utf8")), { allow: ["x.com"], addresses: ["10.0.1.1", "fe80::1"], repo: "a/b" });
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1), { ...W_BODY, lists: { "a.b": ["x.com"] } });
  assert.deepEqual(copyOf(r, "w"), { allow: ["x.com"], addresses: ["10.0.1.1", "fe80::1"] }, "the copy of an ordinary session's scope holds its list's addresses");
  assert.ok(r.rx.lines.length > 0 && !JSON.stringify(r.rx.lines).includes("10.0.1.1") && !JSON.stringify(r.rx.lines).includes("fe80"), "no address in the model's line");
  assert.deepEqual([r.part.entriesOf("w"), r.part.useView("w").sites], [["x.com"], 3], "a list's addresses count as its sites (C12, the start needs a site)");
  assert.deepEqual((await r.req("lists_get")).data.lists, [{ name: "a.b", repo: "a/b", allow: ["x.com"], addresses: ["10.0.1.1", "fe80::1"], sessions: ["w"], error: "" }]);
  assert.deepEqual((await status(r)).lists, ["a.b"], "the status's lists: the names only");
  const more = Array.from({ length: 31 }, (_, i) => `10.0.2.${i + 1}`);
  const c = await r.req("list_set", { list: "a.b", add: ["y.com", ...more], remove: [] });
  assert.deepEqual([c.data.allow, c.data.addresses.length, c.data.refused], [["x.com", "y.com"], 32, [{ entry: "10.0.2.31", reason: ADDRESS_CAP_REASON }]], "2 held and 30 of the 31 new fit; the 31st new one is refused; the hosts still change");
  const e = await r.req("list_set", { list: "a.b", add: [], remove: ["[fe80::1]", "x.com", ...more, "10.0.1.1", "bad entry", "010.0.1.1"] });
  assert.deepEqual(e, { data: { allow: ["y.com"], addresses: [], refused: [] } });
  assert.equal(readFileSync(join(r.lists, "a.b.json"), "utf8"), '{\n  "allow": [\n    "y.com"\n  ],\n  "repo": "a/b"\n}\n', "no key addresses with no address: today's bytes");
  assert.ok(r.logs.includes("lists: list a.b changed: 1 entries, 2 addresses, 3 refused"));
  assert.ok(r.logs.every((l) => !l.includes("10.0.") && !l.includes("fe80") && !l.includes("FE80")), "no address in a log line");
}));

test("lists_get gives a list's address errors: entries that are not canonical are counted, an addresses that cannot be read applies as none and its hosts still apply; list_set keeps such a file as it is", withRig(async (r) => {
  writeList(r, "c.d", { allow: ["c.localhost"], addresses: ["10.0.0.1", "010.0.0.1", 7, "[::1]"], repo: "c/d" });
  const damaged = JSON.stringify({ allow: ["e.localhost"], addresses: "10.0.0.1", repo: null });
  writeList(r, "e.f", damaged);
  await setSessions(r, [sess("v", "e/f")]);
  const d = (await r.req("lists_get")).data;
  assert.deepEqual(d.lists, [
    { name: "c.d", repo: "c/d", allow: ["c.localhost"], addresses: ["10.0.0.1"], sessions: [], error: addressSkippedText(3) },
    { name: "e.f", repo: "e/f", allow: ["e.localhost"], addresses: [], sessions: ["v"], error: ADDRESSES_DAMAGED_TEXT },
  ]);
  assert.ok((await status(r)).operator_text.includes(ADDRESSES_DAMAGED_TEXT), "the operator's text names the error");
  assert.deepEqual(await r.req("list_set", { list: "e.f", add: ["x.example"], remove: [] }), { error: LIST_DAMAGED_ERROR.replace("{name}", "e.f") });
  assert.equal(readFileSync(join(r.lists, "e.f.json"), "utf8"), damaged);
}));

test("a damaged list fails closed for its own repo and the push goes on; a lists folder that cannot be read makes every list empty; the operator's text names both", withRig(async (r) => {
  writeList(r, "c.d", { allow: ["c.localhost"], repo: "c/d" });
  writeList(r, "a.b", "{");
  await setSessions(r, [W, sess("v", "c/d")]);
  r.rx.connect();
  await settle();
  assert.deepEqual(r.rx.pushes()[0].lists, { "a.b": [], "c.d": ["c.localhost"] });
  assert.equal(r.part.listsConfirmed(), true);
  let s = await status(r);
  assert.ok(s.operator_text.includes(`List a.b: ${DAMAGED_TEXT}.`), s.operator_text);
  assert.ok(!s.agent_text.includes(DAMAGED_TEXT));
  rmSync(r.lists, { recursive: true });
  writeFileSync(r.lists, "x");
  await setSessions(r, [W, sess("v", "c/d")]); // the object changed (its lists read empty now): it goes
  await settle();
  s = await status(r);
  assert.ok(s.operator_text.includes(LISTS_FOLDER_TEXT.replace("{kind}", "ENOTDIR").replace(/^./, (c) => c.toUpperCase())), s.operator_text);
  assert.deepEqual(r.rx.pushes().at(-1)?.lists ?? {}, { "a.b": [], "c.d": [] }, "every list applies as empty");
}));

test("the list copy of each named scope whose list has a file: written at set_sessions and at each list change, none for a list with no file, removed at the scope's end", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], repo: "a/b" });
  await setSessions(r, [W, sess("m", null)]);
  assert.deepEqual(copyOf(r, "w"), { allow: ["a.example"] });
  assert.equal(copyOf(r, "m"), null, "no-repo has no file: no copy");
  await r.req("list_set", { list: "a.b", add: ["b.example"], remove: [] });
  assert.deepEqual(copyOf(r, "w"), { allow: ["a.example", "b.example"] });
  await r.req("list_set", { list: "no-repo", add: ["n.example"], remove: [] });
  assert.deepEqual(copyOf(r, "m"), { allow: ["n.example"] });
  await r.req("session_ended", { scope: "w" });
  assert.equal(existsSync(join(r.state, "session-lists", "w")), false);
  assert.deepEqual(copyOf(r, "m"), { allow: ["n.example"] }, "no other copy goes");
}));

test("a copy goes when its scope's list has no file any more or its scope leaves the object, so the CLI never reads an old list's hosts (review-102 note 5)", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], repo: "a/b" });
  await setSessions(r, [W, sess("v")]);
  assert.deepEqual(copyOf(r, "w"), { allow: ["a.example"] });
  assert.deepEqual(copyOf(r, "v"), { allow: ["a.example"] });
  await setSessions(r, [sess("w", "c/d"), sess("v")]); // w's list is now c.d, which has no file
  assert.equal(copyOf(r, "w"), null, "a list with no file: no copy");
  assert.deepEqual(copyOf(r, "v"), { allow: ["a.example"] }, "no other copy goes");
  await setSessions(r, [sess("w", "c/d")]); // v leaves the object with no session_ended
  assert.equal(copyOf(r, "v"), null, "a scope out of the object: no copy");
  await setSessions(r, [W]);
  assert.deepEqual(copyOf(r, "w"), { allow: ["a.example"] }, "back on a list with a file: the copy again");
}));

test("the end of a name that another live session holds keeps its copy; an end before the first complete read removes no copy", async () => {
  const pre = (dir: string) => { mkdirSync(join(dir, "state", "session-lists", "x"), { recursive: true }); writeFileSync(join(dir, "state", "session-lists", "x", "allowlist.json"), "{}"); };
  let r = rig({ before: pre });
  try {
    await r.req("session_ended", { scope: "x" });
    assert.equal(existsSync(join(r.state, "session-lists", "x", "allowlist.json")), true, "before the first complete read");
    await setSessions(r, [sess("x"), sess("x", "c/d")]);
    await r.req("session_ended", { scope: "x" });
    assert.equal(existsSync(join(r.state, "session-lists", "x", "allowlist.json")), true, "a live session holds the name");
    await setSessions(r, []);
    await r.req("session_ended", { scope: "x" });
    assert.equal(existsSync(join(r.state, "session-lists", "x")), false);
  } finally { r.done(); }
});

// ------------------------------------------------------------------ item 3: the blocked-site prompts

async function blockedRig(r: Rig) {
  writeList(r, "a.b", { allow: ["app.example"], repo: "a/b" });
  await setSessions(r, [sess("worker", "a/b", [[101, 1]], "life1"), sess("w2", "a/b", [[102, 2]], null)]);
  r.rx.connect();
  await settle();
}

test("a blocked report makes one prompt with its list, its warnings and its recipients; the prompt event goes on the control door; prompts_get and status hold it", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "accounts.google.com", scope: "worker", from: "app.example" });
  const [p] = (await r.req("prompts_get")).data.prompts;
  assert.deepEqual(p, { id: p.id, host: "accounts.google.com", list: "a.b", repo: "a/b", scopes: ["worker"], from: "app.example",
    warnings: [{ kind: "shared", text: p.warnings[0].text }], recipients: [{ session: "worker", lifetime_id: "life1" }] });
  assert.deepEqual(r.evs, [{ t: "ev", ev: "prompt", id: p.id, state: "open", host: "accounts.google.com", scope: "worker", list: "a.b", from: "app.example", warnings: p.warnings }]);
  assert.deepEqual((await status(r)).prompts, [p]);
  assert.ok((await status(r)).operator_text.includes("1 blocked site waits for your answer on the Browser page."));
  assert.ok(!(await status(r)).agent_text.includes("blocked site"));
  assert.ok(r.logs.includes("prompts: blocked a navigation to accounts.google.com"));
}));

test("the recipients: the session that a block stopped with the lifetime id of its run then; a later run's block adds its own; a null lifetime id is still a recipient", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "blocked.example", scope: "worker", from: null });
  await setSessions(r, [sess("worker", "a/b", [[201, 3]], "life2"), sess("w2", "a/b", [[102, 2]], null)]);
  await r.clock.advance(10_000);
  r.rx.events.blocked({ host: "blocked.example", scope: "worker", from: null });
  await r.clock.advance(10_000);
  r.rx.events.blocked({ host: "blocked.example", scope: "w2", from: null });
  const [p] = (await r.req("prompts_get")).data.prompts;
  assert.deepEqual(p.recipients, [{ session: "worker", lifetime_id: "life1" }, { session: "worker", lifetime_id: "life2" }, { session: "w2", lifetime_id: null }]);
  assert.ok(r.logs.every((l) => !l.includes("life1") && !l.includes("life2")), "no lifetime id in a log line");
}));

test("no prompt for a host that the list covers, a scope with no list now, or a report within 10 s of the last one of its host (across sources)", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "www.app.example", scope: "worker", from: null });
  r.rx.events.blocked({ host: "x.example", scope: "nobody", from: null });
  r.rx.events.blocked({ host: "y.example", scope: null, from: null });
  assert.deepEqual((await r.req("prompts_get")).data.prompts, []);
  r.clock.t += 10_000;
  r.rx.events.blocked({ host: "y.example", scope: "worker", from: "listed.example" });
  r.clock.t += 6000;
  r.rx.events.blocked({ host: "y.example", scope: "w2", from: null }); // the model's daemon.blocked: dropped by the limit
  const [p] = (await r.req("prompts_get")).data.prompts;
  assert.deepEqual(p.scopes, ["worker"]);
}));

test("prompt_allow adds the prompt's host to its list as a list_set does, closes the prompt with its event, and the next set_scopes carries it", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
  const [p] = (await r.req("prompts_get")).data.prompts;
  r.evs.length = 0;
  const a = await r.req("prompt_allow", { prompt: p.id, host: "login.example", list: "a.b" });
  assert.deepEqual(a, { data: { allow: ["app.example", "login.example"], addresses: [], refused: [] } });
  assert.deepEqual(r.evs, [{ t: "ev", ev: "prompt", id: p.id, state: "closed", host: "login.example", scope: "worker", list: "a.b", from: null, warnings: [] }]);
  assert.deepEqual((await r.req("prompts_get")).data.prompts, []);
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1)!.lists["a.b"], ["app.example", "login.example"]);
}));

test("prompt_allow of a prompt that the service does not know, or whose host or list is not the one that the operator saw, is this prompt is gone; nothing changes", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
  const [p] = (await r.req("prompts_get")).data.prompts;
  for (const f of [{ prompt: "p-gone", host: "login.example", list: "a.b" }, { prompt: p.id, host: "other.example", list: "a.b" }, { prompt: p.id, host: "login.example", list: "c.d" }]) {
    assert.deepEqual(await r.req("prompt_allow", f), { error: "this prompt is gone" }, JSON.stringify(f));
  }
  assert.deepEqual(JSON.parse(readFileSync(join(r.lists, "a.b.json"), "utf8")).allow, ["app.example"]);
  assert.equal((await r.req("prompts_get")).data.prompts.length, 1);
}));

test("prompt_dismiss closes the prompt, and its host stays dismissed for that list (the dismissals file in the state folder); an unknown prompt is gone", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
  const [p] = (await r.req("prompts_get")).data.prompts;
  r.evs.length = 0;
  assert.deepEqual(await r.req("prompt_dismiss", { prompt: p.id }), { data: {} });
  assert.deepEqual(r.evs.map((e) => [e.state, e.id]), [["closed", p.id]]);
  assert.deepEqual(await r.req("prompt_dismiss", { prompt: p.id }), { error: "this prompt is gone" });
  r.clock.t += 10_000;
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
  assert.deepEqual((await r.req("prompts_get")).data.prompts, [], "dismissed");
  assert.ok(existsSync(join(r.state, "prompt-dismissals.json")));
}));

test("a dismissal that cannot be written is an error, and the prompt stays open", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
  const [p] = (await r.req("prompts_get")).data.prompts;
  mkdirSync(join(r.state, "prompt-dismissals.json"), { recursive: true }); // a folder in its place: the rename fails
  const a = await r.req("prompt_dismiss", { prompt: p.id });
  assert.match(a.error, new RegExp("^" + DISMISS_WRITE_ERROR.replace("{kind}", "E[A-Z]+") + "$"));
  assert.equal((await r.req("prompts_get")).data.prompts.length, 1);
}));

test("a list change that covers a prompt's host, or the end of its scope's session, closes the prompt with its event", withRig(async (r) => {
  await blockedRig(r);
  r.rx.events.blocked({ host: "a.login.example", scope: "worker", from: null });
  r.clock.t += 10_000;
  r.rx.events.blocked({ host: "b.example", scope: "w2", from: null });
  r.evs.length = 0;
  await r.req("list_set", { list: "a.b", add: ["login.example"], remove: [] });
  assert.deepEqual(r.evs.map((e) => [e.state, e.host]), [["closed", "a.login.example"]]);
  await r.req("session_ended", { scope: "w2" });
  assert.deepEqual(r.evs.map((e) => [e.state, e.host]), [["closed", "a.login.example"], ["closed", "b.example"]]);
  assert.deepEqual((await r.req("prompts_get")).data.prompts, []);
}));

// ------------------------------------------------------------------ item 4: the sign-in import (C2 to C6)

const cookie = (over: Record<string, unknown> = {}) => ({ name: "sid", value: SENTINEL, domain: ".site.localhost", hostOnly: false, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: false, expirationDate: 1893456000.5, ...over });
const payload = (over: Record<string, unknown> = {}) => ({
  v: 1, domain: "site.localhost", url: "https://www.site.localhost/app/private-path?x=1", origin: "https://www.site.localhost",
  cookies: [cookie(), cookie({ name: "__Host-session" }), cookie({ name: "agentwatch_board" })],
  storage: { local: { token: STORAGE_SENTINEL }, session: {}, idb: [], caches: [] }, ...over,
});

test("import checks the payload, drops the box's own cookies (set_sessions' box), sends C4's import with its 120 s wait, and answers C4's counts; nothing is written to disk and no log line holds the payload", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  const before = filesIn(r.state);
  const a = await r.req("import", { payload: payload() });
  assert.deepEqual(a, { data: r.rx.importCounts });
  const [imp] = r.rx.imports();
  assert.equal(imp.wait, IMPORT_WAIT_MS);
  assert.equal(IMPORT_WAIT_MS, 120_000);
  assert.deepEqual(imp.body.state.cookies.map((c: any) => c.name), ["sid"], "the box's cookie names and agentwatch's prefix drop");
  assert.equal(imp.body.state.cookies[0].value, SENTINEL, "the payload reaches the receiver");
  assert.deepEqual(Object.keys(imp.body.state).sort(), ["cookies", "domain", "origin", "storage", "url", "v"]);
  assert.deepEqual(filesIn(r.state), before, "no file");
  const text = r.logs.join("\n");
  for (const s of [SENTINEL, STORAGE_SENTINEL, "private-path", "__Host-session", "agentwatch_board"]) assert.ok(!text.includes(s), s);
  assert.ok(r.logs.some((l) => l.startsWith("signin: imported a sign-in for site.localhost: 4 cookies set, 2 box cookies dropped")), text);
  assert.deepEqual(r.rx.pushes().at(-1), W_BODY, "a send adds its site to no list");
  assert.equal(existsSync(join(r.lists, "site.localhost.json")), false);
}));

test("an import with errors in its counts sends the error event: op, user, domain and the count of errors, never a cookie or a store name", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  r.rx.importCounts = { ...r.rx.importCounts, errors: ["sid: bad value", "store x: failed"] };
  await r.req("import", { payload: payload() });
  assert.deepEqual(r.evs.filter((e) => e.ev === "error"), [{ t: "ev", ev: "error", op: "import", user: "ann", domain: "site.localhost", counts: { errors: 2 } }]);
}));

// Board ab-dkr (the receiver 0.3.17; C4, C6 step 1): the import's count cookies_out_of_scope (the cookies of other
// sites that a read of Chrome gave and that the removal kept) goes at the end of the import line only when it is above
// 0. It is no problem of the import: the answer is C4's counts unchanged, and no error event goes out.
test("board ab-dkr: the import line names cookies_out_of_scope only above 0, and the count is no problem: the answer is unchanged and no error event goes out", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  const line = "signin: imported a sign-in for site.localhost: 4 cookies set, 2 box cookies dropped, 2 storage keys, 1 databases, 1 cache entries, 0 problems";
  for (const [kept, end] of [[undefined, ""], [0, ""], [3, ", 3 cookies of other sites kept (the read of Chrome gave them)"], [1, ", 1 cookies of other sites kept (the read of Chrome gave them)"], ["3", ""], [-2, ""], [2.5, ""]] as const) {
    r.rx.importCounts = { cookies_removed: 0, ...(kept === undefined ? {} : { cookies_out_of_scope: kept }), cookies_set: 4, tabs_closed: 0, local: 1, session: 1, idb_databases: 1, idb_records: 1, cache_entries: 1, errors: [] };
    r.logs.length = 0;
    assert.deepEqual(await r.req("import", { payload: payload() }), { data: r.rx.importCounts }, `kept ${kept}`);
    assert.deepEqual(r.logs.filter((l) => l.startsWith("signin: imported")), [line + end], `kept ${kept}`);
  }
  assert.deepEqual(r.evs.filter((e) => e.ev === "error"), [], "no error event");
  // With problems too, the error event counts only the errors.
  r.rx.importCounts = { ...r.rx.importCounts, cookies_out_of_scope: 5, errors: ["sid: bad value"] };
  await r.req("import", { payload: payload() });
  assert.deepEqual(r.evs.filter((e) => e.ev === "error"), [{ t: "ev", ev: "error", op: "import", user: "ann", domain: "site.localhost", counts: { errors: 1 } }]);
  assert.ok(r.logs.at(-1)?.endsWith(", 1 problems, 5 cookies of other sites kept (the read of Chrome gave them)"), String(r.logs.at(-1)));
}));

test("a failed import answers the Browser pane's text of the send: a step after the swap, the swap, a step before it, a timeout, a drop, and a link that is gone", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  const cases: [ReceiverError, string][] = [
    [new ReceiverError("refused", "write storage"), 'The sign-in for site.localhost was sent, but the import did not complete: the step "write storage" failed after the cookies were set, so the site\'s page storage can be missing.'],
    [new ReceiverError("refused", "cookies"), 'The sign-in for site.localhost failed during the step "cookies": its cookies in the agent browser can be partly replaced. Send it again.'],
    [new ReceiverError("refused", "close tabs"), 'The sign-in for site.localhost was not sent: the step "close tabs" failed (a page of the site stayed open). Nothing changed.'],
    [new ReceiverError("timeout"), "The agent browser did not answer the sign-in for site.localhost in time: it can be sent in part or in full."],
    [new ReceiverError("dropped"), "The agent browser did not answer the sign-in for site.localhost in time: it can be sent in part or in full."],
    [new ReceiverError("down"), "The sign-in for site.localhost was not sent: the agent extension is not connected."],
  ];
  for (const [e, text] of cases) {
    r.rx.importMode = e;
    assert.deepEqual(await r.req("import", { payload: payload() }), { error: text }, `${e.kind} ${e.message}`);
  }
  assert.ok(!filesIn(r.lists).includes("site.localhost.json"));
}));

test("C12, the shared profile's write: a send's import runs inside the keep's sendImport (its write after the import, before the answer), also one that fails; the sign-in act's move runs under the keep's lock", async () => {
  const calls: string[] = [];
  let rx: FakeReceiver | null = null;
  const keep: NonNullable<Stage1cOptions["keep"]> = {
    sendImport: async <T>(f: () => Promise<T>): Promise<T> => {
      calls.push(`send ${rx!.imports().length}`);
      try { return await f(); } finally { await settle(); calls.push(`write ${rx!.imports().length}`); }
    },
    lock: async <T>(f: () => Promise<T>): Promise<T> => {
      calls.push(`lock ${rx!.imports().length}`);
      try { return await f(); } finally { calls.push(`unlock ${rx!.imports().length}`); }
    },
  };
  const r = rig({ keep });
  rx = r.rx;
  try {
    await setSessions(r, [W]);
    r.rx.connect();
    await settle();
    const a = await r.req("import", { payload: payload() }).then((x) => { calls.push("answer"); return x; });
    assert.deepEqual(a, { data: r.rx.importCounts });
    assert.deepEqual(calls, ["send 0", "write 1", "answer"], "the import inside, the write before the answer");
    calls.length = 0;
    r.rx.importMode = new ReceiverError("timeout");
    assert.match((await r.req("import", { payload: payload() })).error, /in time/);
    assert.deepEqual(calls, ["send 1", "write 2"], "a failed import gets its write too");
    calls.length = 0;
    r.rx.importMode = "ok";
    assert.equal(await r.part.moveSignIn(payload()), true);
    assert.deepEqual(calls, ["lock 2", "unlock 3"], "the act's move under the lock, with no write of its own");
  } finally { r.done(); }
});

test("an import waits at most 45 s for the receiver's hello: a hello at 30 s imports; none says the extension did not connect", withRig(async (r) => {
  await setSessions(r, [W]);
  assert.equal(RECEIVER_WAIT_MS, 45_000);
  const late = r.req("import", { payload: payload() });
  await settle();
  await r.clock.advance(30_000);
  r.rx.connect();
  assert.deepEqual(await late, { data: r.rx.importCounts });
  r.rx.drop();
  const none = r.req("import", { payload: payload() });
  await settle();
  await r.clock.advance(44_999);
  assert.equal(r.rx.imports().length, 1);
  await r.clock.advance(1);
  assert.deepEqual(await none, { error: `The sign-in for site.localhost was not sent: ${RECEIVER_MISSING_TEXT.replace(/^The/, "the").replace(/\.$/, "")}.` });
}));

// Board ab-v16.116: the unit part's read of the agent profile (unit/part.ts receiverOffText) gives the text of a receiver
// that Chrome turned off; the send names it in place of RECEIVER_MISSING_TEXT, in the sendText shape.
const OFF: { text: string | null; calls: number; throws: boolean } = { text: null, calls: 0, throws: false };
test("board ab-v16.116: a send whose 45 s wait ends with no receiver names a receiver that Chrome turned off (the Mac's and Linux's texts); with no off result, a call that throws, or a hello in time, the send is as before", withRig(async (r) => {
  await setSessions(r, [W]);
  const wait = async () => {
    const p = r.req("import", { payload: payload() });
    await settle();
    await r.clock.advance(RECEIVER_WAIT_MS);
    return p;
  };
  OFF.calls = 0;
  for (const [system, text] of Object.entries(RECEIVER_OFF_SEND_TEXT)) {
    OFF.text = text;
    assert.deepEqual(await wait(), { error: `The sign-in for site.localhost was not sent: ${text.replace(/^The/, "the").replace(/\.$/, "")}.` }, system);
  }
  assert.deepEqual(await wait(), { error: "The sign-in for site.localhost was not sent: the agent extension of the agent browser is turned off in the agent Chrome." });
  OFF.text = RECEIVER_OFF_SEND_TEXT.mac;
  assert.deepEqual(await wait(), { error: "The sign-in for site.localhost was not sent: the agent extension of the agent browser is turned off in the agent Chrome; the Browser pane gives the steps to load it again." });
  assert.equal(OFF.calls, 4, "one read for each wait that ended with no receiver");
  // Not off (null), or a read that throws: RECEIVER_MISSING_TEXT as today.
  const missing = { error: `The sign-in for site.localhost was not sent: ${RECEIVER_MISSING_TEXT.replace(/^The/, "the").replace(/\.$/, "")}.` };
  OFF.text = null;
  assert.deepEqual(await wait(), missing);
  OFF.throws = true;
  assert.deepEqual(await wait(), missing);
  OFF.throws = false;
  // A hello in time: the import goes, with no read.
  OFF.text = RECEIVER_OFF_SEND_TEXT.mac;
  const n = OFF.calls;
  const late = r.req("import", { payload: payload() });
  await settle();
  await r.clock.advance(30_000);
  r.rx.connect();
  assert.deepEqual(await late, { data: r.rx.importCounts });
  assert.equal(OFF.calls, n);
  // A long domain keeps the whole off text in SEND_TEXT_MAX.
  const long = `${"a".repeat(60)}.localhost`;
  r.rx.drop();
  const p = r.req("import", { payload: payload({ domain: long, url: `https://www.${long}/`, origin: `https://www.${long}`, cookies: [] }) });
  await settle();
  await r.clock.advance(RECEIVER_WAIT_MS);
  const e = (await p).error as string;
  assert.ok(e.startsWith("The sign-in for ") && e.endsWith(" was not sent: the agent extension of the agent browser is turned off in the agent Chrome; the Browser pane gives the steps to load it again.") && e.length <= 300, e);
  // A stopped part: the not-connected text at once, with no read.
  const m = OFF.calls;
  r.part.stop();
  assert.deepEqual(await r.req("import", { payload: payload() }), { error: "The sign-in for site.localhost was not sent: the agent extension is not connected." });
  assert.equal(OFF.calls, m);
}, { receiverOff: () => { OFF.calls++; if (OFF.throws) throw new Error("x"); return OFF.text; } }));

test("board ab-v16.116: with no unit part (no receiverOff), a send's wait with no receiver keeps RECEIVER_MISSING_TEXT", withRig(async (r) => {
  await setSessions(r, [W]);
  const none = r.req("import", { payload: payload() });
  await settle();
  await r.clock.advance(RECEIVER_WAIT_MS);
  assert.deepEqual(await none, { error: `The sign-in for site.localhost was not sent: ${RECEIVER_MISSING_TEXT.replace(/^The/, "the").replace(/\.$/, "")}.` });
}));

test("an import needs no list push: it goes when set_scopes fails", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.mode = "timeout";
  r.rx.connect();
  await settle();
  assert.deepEqual(await r.req("import", { payload: payload() }), { data: r.rx.importCounts });
}));

test("the name-only paths keep the host rules alone: a blocked report of an IP host makes no prompt and an IP from is no from, prompt_allow of an IP host is gone, an import for an IP domain is refused; prompt_allow answers as list_set does, with the list's addresses", withRig(async (r) => {
  await blockedRig(r);
  assert.deepEqual((await r.req("list_set", { list: "a.b", add: ["10.0.1.1", "::1"], remove: [] })).data.addresses, ["10.0.1.1", "::1"]);
  r.evs.length = 0;
  for (const host of ["10.0.1.1", "127.0.0.1", "[::1]", "::1", "0x0a000101", "10.0.1.2"]) { r.clock.t += 10_000; r.rx.events.blocked({ host, scope: "worker", from: null }); }
  assert.deepEqual((await r.req("prompts_get")).data.prompts, [], "no prompt for an IP host, listed or not");
  assert.deepEqual(r.evs, []);
  assert.ok(r.logs.every((l) => !l.includes("blocked a navigation to 10.") && !l.includes("blocked a navigation to ::1")), "an IP host is no blocked report");
  assert.deepEqual(await r.req("prompt_allow", { prompt: "p-x", host: "10.0.1.2", list: "a.b" }), { error: "this prompt is gone" });
  r.rx.events.blocked({ host: "login.example", scope: "worker", from: "10.0.1.1" });
  const [p] = (await r.req("prompts_get")).data.prompts;
  assert.equal(p.from, null, "an IP host is no from");
  assert.deepEqual(await r.req("prompt_allow", { prompt: p.id, host: "login.example", list: "a.b" }), { data: { allow: ["app.example", "login.example"], addresses: ["10.0.1.1", "::1"], refused: [] } });
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1)!.lists["a.b"], ["app.example", "login.example"], "the push holds the hosts only");
  assert.deepEqual(await r.req("import", { payload: payload({ domain: "10.0.1.1", url: "https://10.0.1.1/app", origin: "https://10.0.1.1" }) }), { error: "the sign-in send is not valid (field domain)" });
  assert.equal(r.rx.imports().length, 0);
}));

test("an import before set_sessions, or with no box host, is refused (field box_hosts); a payload over the limit is too large; a send of the box's domain is refused; none reaches the receiver", withRig(async (r) => {
  r.rx.connect();
  assert.deepEqual(await r.req("import", { payload: payload() }), { error: "the sign-in send is not valid (field box_hosts)" });
  await setSessions(r, [W], { hosts: [], cookie_names: [] });
  assert.deepEqual(await r.req("import", { payload: payload() }), { error: "the sign-in send is not valid (field box_hosts)" });
  await setSessions(r, [W], { hosts: ["www.site.localhost"], cookie_names: [] });
  assert.deepEqual(await r.req("import", { payload: payload() }), { error: "the sign-in send is not valid (field domain)" });
  await setSessions(r, [W]);
  const big = payload();
  (big.storage.local as any).pad = "x".repeat(MAX_SEND_BYTES);
  assert.deepEqual(await r.req("import", { payload: big }), { error: `a sign-in send is at most ${MAX_SEND_BYTES} bytes` });
  assert.deepEqual(await r.req("import", { payload: { ...payload(), cookies: [cookie({ value: 5 })] } }), { error: "the sign-in send is not valid (field cookies[0].value)" });
  assert.equal(r.rx.imports().length, 0);
}));

test("sends run one at a time: the second waits for the first", withRig(async (r) => {
  await setSessions(r, [W]);
  r.rx.connect();
  await settle();
  r.rx.importMode = "hold";
  const first = r.req("import", { payload: payload() });
  const second = r.req("import", { payload: payload() });
  await settle();
  assert.equal(r.rx.imports().length, 1);
  r.rx.imports()[0].reject(new ReceiverError("refused", "cookies"));
  assert.match((await first).error, /failed during the step "cookies"/);
  await settle();
  assert.equal(r.rx.imports().length, 2);
  r.rx.imports()[1].resolve({ ...r.rx.importCounts });
  assert.deepEqual(await second, { data: r.rx.importCounts });
}));

// ------------------------------------------------------------------ item 5: the status texts (I2)

test("status with stage 1c: C12's keys, the sessions with the list that the object gives them (null while it gives none), the lists and the prompts; no agent's text names a stop or a start (I2)", withRig(async (r) => {
  // m has a fingerprint (the token design): status says true, and never gives the fingerprint.
  const m = sess("m", null, undefined, undefined, "a".repeat(64));
  await setSessions(r, [W, m]);
  await setSessions(r, [W, m, sess("z", "c/d")]); // z is a launch: the gate holds it
  const s = await status(r);
  assert.deepEqual(Object.keys(s).sort(), ["agent_text", "chrome_kind", "chrome_pid", "chrome_version", "endpoint", "extension_version", "last_stop", "lists", "mcp", "operator_text", "prompts", "remote", "sessions", "state", "update"]);
  assert.deepEqual(s.sessions, [{ scope: "w", repo: "a/b", list: "a.b", mcp_token: false }, { scope: "m", repo: null, list: "no-repo", mcp_token: true }, { scope: "z", repo: "c/d", list: null, mcp_token: false }]);
  assert.ok(!JSON.stringify(s).includes("a".repeat(64)), "status gives no fingerprint");
  // Each note that the part can add: no agent's note names a stop or a start, and the operator's notes stay out of the agent's text.
  r.rx.mode = "refuse";
  r.rx.connect();
  writeList(r, "a.b", "{");
  r.rx.events.blocked({ host: "x.example", scope: "w", from: null });
  await settle();
  const t = await status(r);
  assert.doesNotMatch(t.agent_text, I2);
  assert.doesNotMatch(t.agent_text, OPERATOR_HINT);
  assert.doesNotMatch(AGENT_LISTS_WAIT, I2);
  for (const n of r.part.notes().operator) assert.ok(!t.agent_text.includes(n), n);
  assert.ok(t.agent_text.startsWith("The agent browser is not running."));
  assert.ok(t.operator_text.startsWith("The agent browser is not running:"));
}));

// ------------------------------------------------------------------ the control door: the vectors, the half-close and the log rule

const admitAll: Admit = async () => ({ ok: true });
async function doorRig(o: { receiver?: ReceiverPort } = {}) {
  const dir = tempDir("ab-1c-door-");
  const lists = join(dir, "config", "browser", "lists");
  mkdirSync(lists, { recursive: true });
  writeFileSync(join(lists, "owner-repo.json"), JSON.stringify({ allow: ["a.example", "old.example"], repo: null }));
  const logs: string[] = [];
  const part = new Stage1c({ listsFolder: lists, stateFolder: join(dir, "state"), receiver: o.receiver ?? NO_RECEIVER, log: (l) => logs.push(l) });
  const svc = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///run/user/1000/agent-browser/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part] });
  const path = join(dir, "control.sock");
  const door = await ControlDoor.open({ path, admit: admitAll, handler: svc, log: (l) => logs.push(l) });
  const c = await daemonClient(path);
  await c.next();
  c.send(DAEMON_HELLO);
  return { dir, logs, c, close: async () => { part.stop(); await door.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test("the stage 1c service behind the control door: the vectors of its ops that its own state can give (r5, r7 to r7b, the kinds, the gone prompts, the old form of list_set) get the vectors' answers, and its reads have C12's keys", async () => {
  const d = await doorRig();
  try {
    const want = new Map<string, any>();
    for (const v of [...control.requests, ...control.badRequests]) if (["r3", "r5", "r7", "r7a", "r7b", "b1", "b2", "b3", "b10", "b12", "b13", "b14"].includes(v.req.id)) want.set(v.req.id, v.res);
    for (const v of [...control.requests, ...control.badRequests]) if (want.has(v.req.id)) d.c.send(v.req);
    for (const [id, res] of want) assert.deepEqual(await d.c.answer(id), res, id);
    for (const [id, op, keys] of [["q2", "lists_get", ["lists", "old_allow"]], ["q3", "prompts_get", ["prompts"]]] as const) {
      d.c.send(control.requests.find((v: any) => v.req.id === id).req);
      const a = await d.c.answer(id);
      assert.equal(a.ok, true, op);
      assert.deepEqual(Object.keys(a.data).sort(), [...keys].sort(), op);
    }
    const lists = (await d.c.answer("q2")).data.lists;
    assert.deepEqual(lists.map((l: any) => Object.keys(l).sort()), lists.map(() => ["addresses", "allow", "error", "name", "repo", "sessions"]));
    d.c.end();
  } finally { await d.close(); }
});

test("a peer that half-closes after its import still gets the answer, then the door closes (the import answers later)", async () => {
  const rx = new FakeReceiver();
  rx.importMode = "hold";
  const d = await doorRig({ receiver: rx });
  try {
    d.c.send({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [W], remote: [], box: BOX });
    await d.c.answer("s");
    rx.connect();
    d.c.send({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload: payload() });
    d.c.send({ t: "req", id: "st", op: "status", by: { kind: "daemon", user: "ann", via: "daemon" } });
    assert.equal((await d.c.answer("st")).ok, true, "a later request gets its answer while the import waits");
    d.c.socket.end();
    await sleep(100);
    assert.equal(d.c.isClosed(), false, "the door waits for the answer it owes");
    rx.imports()[0].resolve({ ...rx.importCounts });
    assert.deepEqual(await d.c.answer("i"), { t: "res", id: "i", ok: true, data: rx.importCounts });
    await d.c.closed;
    assert.ok(d.logs.includes("control: import by operator ann via send: ok"));
  } finally { await d.close(); }
});

test("an import whose answer holds errors: the error event goes out before the import's answer line (C12, the error event; review-102 note 1)", async () => {
  const rx = new FakeReceiver();
  rx.importCounts = { ...rx.importCounts, errors: ["e1", "e2"] };
  const d = await doorRig({ receiver: rx });
  try {
    d.c.send({ t: "req", id: "s", op: "set_sessions", by: { kind: "daemon", user: "ann", via: "daemon" }, sessions: [W], remote: [], box: BOX });
    await d.c.answer("s");
    rx.connect();
    d.c.send({ t: "req", id: "i", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload: payload() });
    assert.equal((await d.c.answer("i")).ok, true);
    const at = (want: (l: any) => boolean) => d.c.lines.findIndex(want);
    const ev = at((l) => l.t === "ev" && l.ev === "error" && l.op === "import");
    assert.ok(ev >= 0, "the error event");
    assert.ok(ev < at((l) => l.t === "res" && l.id === "i"), "before the import's answer");
    d.c.end();
  } finally { await d.close(); }
});

test("the log rule: no log line of stage 1c holds a cookie or storage value, a URL path, a lifetime id, a refused entry or a list entry of an act", async () => {
  const rx = new FakeReceiver();
  const d = await doorRig({ receiver: rx });
  try {
    const by = { kind: "daemon", user: "ann", via: "daemon" }, op = { kind: "operator", user: "ann", via: "web" };
    d.c.send({ t: "req", id: "s", op: "set_sessions", by, sessions: [sess("web-1", "owner/repo", [[3100, 6000]], "lt-secret-1"), sess("web-2", null, [[3200, 6100]], "lt-secret-2")], remote: [], box: BOX });
    await d.c.answer("s");
    rx.connect();
    await settle();
    rx.events.blocked({ host: "blocked.example", scope: "web-1", from: null });
    d.c.send({ t: "req", id: "l", op: "list_set", by: op, list: "owner.repo", add: ["kept-entry.example", "https://refused-entry/x"], remove: ["gone-entry.example"] });
    d.c.send({ t: "req", id: "i", op: "import", by: { ...op, via: "send" }, payload: payload() });
    d.c.send({ t: "req", id: "e", op: "session_ended", by, scope: "web-2" });
    for (const id of ["l", "i", "e"]) await d.c.answer(id);
    const text = d.logs.join("\n");
    for (const s of [SENTINEL, STORAGE_SENTINEL, "private-path", "lt-secret-1", "lt-secret-2", "kept-entry", "refused-entry", "gone-entry"]) assert.ok(!text.includes(s), `a log line holds ${s}:\n${text}`);
    assert.ok(d.logs.includes("control: list_set by operator ann via web: ok"));
    d.c.end();
  } finally { await d.close(); }
});

// ------------------------------------------------------------------ stage 5 T2: the remote scope (board ab-v16.94.7.3)

/** A remote item of set_sessions (C12; stage 5): `<box>/<session>`, its box, its grant's list and a made-up fingerprint. */
const remoteItem = (scope: string, list = "grant-box1", n = 1) => ({ scope, box: scope.slice(0, scope.indexOf("/")), list, mcp_token: String(n).padStart(64, "0") });
const setAll = (r: Rig, sessions: unknown[], remote: unknown[]) => r.req("set_sessions", { sessions, remote, box: BOX });

test("stage 5 T2 (the daemon lead's rule): set_scopes names each remote scope of the last set_sessions with the list that its item names, in every object while its item lives, never a repo's list and never the default; the line has no roots for it", withRig(async (r) => {
  writeList(r, "grant-box1", { allow: ["b.example"], repo: null });
  r.rx.connect();
  await setAll(r, [W, sess("box1", "a/b", [[102, 5001]])], [remoteItem("box1/web-9")]);
  await settle();
  const want = { lists: { "a.b": [], "grant-box1": ["b.example"] }, scopes: { box1: "a.b", "box1/web-9": "grant-box1", w: "a.b" }, default: null, operator: "*" };
  assert.deepEqual(r.rx.pushes().at(-1), want);
  assert.deepEqual(r.rx.lines.at(-1)!.roots, { box1: [{ pid: 102, start: 5001 }], w: [{ pid: 101, start: 5000 }] }, "no roots for the remote scope");
  // Each later object names it while its item lives: a list change, a second remote item, a new link.
  writeList(r, "grant-box1", { allow: ["b.example", "c.example"], repo: null });
  await r.req("list_set", { list: "grant-box1", add: ["d.example"], remove: [] });
  await setAll(r, [W, sess("box1", "a/b", [[102, 5001]])], [remoteItem("box1/web-9"), remoteItem("box2/web-9", "grant-box2", 2)]);
  r.rx.drop();
  r.rx.connect();
  await settle();
  for (const body of r.rx.pushes()) {
    assert.equal(body.default, null, "the default list is never a remote scope's");
    assert.equal(body.scopes["box1/web-9"], "grant-box1", "named with its item's list in every object");
  }
  assert.deepEqual(r.rx.pushes().at(-1).scopes, { box1: "a.b", "box1/web-9": "grant-box1", "box2/web-9": "grant-box2", w: "a.b" });
  assert.deepEqual(r.rx.pushes().at(-1).lists["grant-box2"], [], "a grant's list with no file is empty (fail closed)");
  // The status lists the remote item, and the lists view names the remote scope as a user of its grant's list.
  const lists = (await r.req("lists_get")).data.lists;
  assert.deepEqual(lists.find((l: any) => l.name === "grant-box1").sessions, ["box1/web-9"]);
}));

// Stage 5, the receiver 0.3.10 (board ab-v16.94.7.7): the model's daemon.blocked takes a remote scope (C10's vector bl44),
// so a remote scope's blocked report reaches the prompts: its list is the one that its item names.
test("stage 5 (bl44): a blocked report of a remote scope makes a prompt of its item's list, with no repo and no recipient; a remote scope with no item makes none", withRig(async (r) => {
  writeList(r, "grant-box1", { allow: ["b.example"], repo: null });
  r.rx.connect();
  await setAll(r, [W], [remoteItem("box1/web-9")]);
  await settle();
  r.rx.events.blocked({ host: "a.example", scope: "box1/web-9", from: null });
  r.rx.events.blocked({ host: "c.example", scope: "box2/web-9", from: null });
  const prompts = (await r.req("prompts_get")).data.prompts;
  assert.deepEqual(prompts.map((p: any) => [p.host, p.list, p.repo, p.scopes, p.from, p.recipients]), [["a.example", "grant-box1", null, ["box1/web-9"], null, []]]);
}));

test("stage 5 T2 (Q7): a set_sessions that drops a remote item ends its scope as session_ended ends a local one: the file of ended scopes first, end_scope to the model, and the scope leaves set_scopes in the same step; a local scope with the box part's name stays", withRig(async (r) => {
  await setAll(r, [W, sess("box1", "a/b", [[102, 5001]])], [remoteItem("box1/web-9")]);
  r.rx.connect();
  await settle();
  const seen: unknown[] = [];
  const orig = r.rx.endScope.bind(r.rx);
  r.rx.endScope = (s) => { seen.push(ended(r)); orig(s); };
  r.rx.order.length = 0;
  await setAll(r, [W, sess("box1", "a/b", [[102, 5001]])], []);
  assert.deepEqual(seen, [{ ended: ["box1/web-9"] }], "the file holds the name before end_scope goes");
  assert.deepEqual(r.rx.ends, ["box1/web-9"], "end_scope of the remote scope only (no prefix match: box1 stays)");
  assert.equal(r.rx.order[0], "end box1/web-9");
  await settle();
  assert.deepEqual(r.rx.order.slice(1), ["set_scopes", "line"]);
  for (const body of r.rx.pushes().slice(-1)) assert.deepEqual(body.scopes, { box1: "a.b", w: "a.b" });
  assert.deepEqual(r.rx.lines.at(-1)!.scopes, { box1: "a.b", w: "a.b" });
  assert.deepEqual(ended(r), { ended: [] }, "the ok in time prunes it");
  assert.equal(r.svc.ended.has("box1/web-9"), true, "the service records the end");
  assert.deepEqual((await status(r)).remote, []);
  // A snapshot that keeps the item ends nothing.
  await setAll(r, [W], [remoteItem("box1/web-8")]);
  await setAll(r, [W], [remoteItem("box1/web-8")]);
  assert.deepEqual(r.rx.ends, ["box1/web-9"], "a snapshot that keeps an item ends nothing; a local session that a snapshot drops ends only at its session_ended");
}));

// ------------------------------------------------------------------ the addresses of a scope (C12, the scopes that get addresses)

test("set_scopes and the model's line give addresses only to an ordinary local session's scope, from its list, and only while the receiver lists the feature addresses: never a job's scope, a remote item or unread-repo", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], addresses: ["10.0.1.1", "::1"], repo: "a/b" });
  writeList(r, "no-repo", { allow: ["n.example"], addresses: ["127.0.0.1"], repo: null });
  writeList(r, "c.d", { allow: ["c.example"], repo: "c/d" });
  r.rx.feats.add("addresses");
  await r.req("set_sessions", { sessions: [W, sess("m", null), sess("u", "not a repo"), sess("v", "c/d")], remote: [{ scope: "box1/web-9", box: "box1", list: "a.b", mcp_token: null }], box: BOX });
  r.rx.connect();
  await settle();
  const job = r.part.jobStarts("job-1", "jobs/linkedin.profile-pdf", ["linkedin.com"]);
  await settle();
  await job;
  const body = r.rx.pushes().at(-1);
  assert.deepEqual(Object.keys(body.scopes).sort(), ["box1/web-9", "jobs/linkedin.profile-pdf", "m", "u", "v", "w"]);
  assert.deepEqual(body.addresses, { w: ["10.0.1.1", "::1"], m: ["127.0.0.1"] }, "the ordinary sessions' scopes whose list holds an address");
  assert.deepEqual(r.rx.lines.at(-1)!.addresses, body.addresses, "the model's line holds the same addresses");
  assert.equal(r.part.listsConfirmed(), true);
}));

test("the blanket scope is in no object of the main link, so its list's addresses never reach it", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], addresses: ["10.0.1.1"], repo: "a/b" });
  r.rx.feats.add("addresses");
  await setSessions(r, [W, sess("bl")]);
  r.rx.connect();
  await settle();
  const body = r.rx.pushes().at(-1);
  assert.deepEqual([Object.keys(body.scopes), body.addresses], [["w"], { w: ["10.0.1.1"] }]);
  assert.equal(copyOf(r, "bl"), null, "no copy of the service's for the blanket scope");
}, { extra: { blanketScope: () => "bl" } }));

test("without the receiver's feature addresses, or with no address on a scope's list, the object and the line hold no key addresses; a list change sends the addresses at once; an ended scope leaves the line's addresses", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], repo: "a/b" });
  await setSessions(r, [W, sess("w2")]);
  r.rx.connect();
  await settle();
  assert.equal(Object.hasOwn(r.rx.pushes().at(-1), "addresses"), false, "no address on the list");
  await r.req("list_set", { list: "a.b", add: ["10.0.1.1"], remove: [] });
  await settle();
  assert.equal(Object.hasOwn(r.rx.pushes().at(-1), "addresses"), false, "a receiver without the feature gets no key");
  assert.equal(Object.hasOwn(r.rx.lines.at(-1)!, "addresses"), false, "and the model's line none");
  // The same link's next hello lists the feature (a reload of the receiver): the next push holds the addresses.
  r.rx.feats.add("addresses");
  r.rx.connect();
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1).addresses, { w: ["10.0.1.1"], w2: ["10.0.1.1"] });
  assert.equal(r.part.listsConfirmed(), true);
  await r.req("list_set", { list: "a.b", add: ["[::1]"], remove: [] });
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1).addresses, { w: ["10.0.1.1", "::1"], w2: ["10.0.1.1", "::1"] }, "a list change goes at once");
  assert.deepEqual(r.rx.lines.at(-1)!.addresses, { w: ["10.0.1.1", "::1"], w2: ["10.0.1.1", "::1"] });
  // The line of a body from before an end drops the ended scope's addresses with its scope.
  const before = r.rx.pushes().at(-1);
  r.rx.mode = "hold";
  await r.req("session_ended", { scope: "w2" });
  const line = r.part.book.line(before, true);
  assert.deepEqual([Object.keys(line.scopes), line.addresses], [["w"], { w: ["10.0.1.1", "::1"] }]);
  await settle();
  assert.deepEqual(r.rx.pushes().at(-1).addresses, { w: ["10.0.1.1", "::1"] });
  r.rx.mode = "ok";
  r.rx.requests.at(-1)!.resolve({ rules: 1, closed: 0, refused: 0 });
  await settle();
  await r.req("list_set", { list: "a.b", add: [], remove: ["10.0.1.1", "::1"] });
  await settle();
  assert.equal(Object.hasOwn(r.rx.pushes().at(-1), "addresses"), false, "no key once the list holds no address");
}));

test("the list copies: an ordinary session's scope gets {\"allow\",\"addresses\"} while its list holds an address, else {\"allow\"}; with repo profiles {\"allow\":[\"*\"],\"addresses\"}; unread-repo gets none; each list change calls listsChanged", async () => {
  const changed: number[] = [];
  let repo = false;
  const r = rig({ extra: { repoMode: () => repo, listsChanged: () => changed.push(1) } });
  try {
    writeList(r, "a.b", { allow: ["a.example"], addresses: ["10.0.1.1"], repo: "a/b" });
    writeList(r, "c.d", { allow: ["c.example"], repo: "c/d" });
    await setSessions(r, [W, sess("v", "c/d"), sess("u", "not a repo")]);
    assert.deepEqual([copyOf(r, "w"), copyOf(r, "v"), copyOf(r, "u")], [{ allow: ["a.example"], addresses: ["10.0.1.1"] }, { allow: ["c.example"] }, null]);
    await r.req("list_set", { list: "c.d", add: ["192.168.1.254"], remove: [] });
    assert.deepEqual(copyOf(r, "v"), { allow: ["c.example"], addresses: ["192.168.1.254"] });
    assert.equal(changed.length, 1);
    repo = true;
    r.part.modeChanged();
    assert.deepEqual([copyOf(r, "w"), copyOf(r, "v"), copyOf(r, "u")], [{ allow: ["*"], addresses: ["10.0.1.1"] }, { allow: ["*"], addresses: ["192.168.1.254"] }, { allow: ["*"] }]);
    await r.req("list_set", { list: "a.b", add: [], remove: ["10.0.1.1"] });
    assert.deepEqual(copyOf(r, "w"), { allow: ["*"] }, "no key once the list holds no address");
    assert.equal(changed.length, 2);
    assert.deepEqual([r.part.addressesOfScope("v"), r.part.addressesOfScope("u"), r.part.addressesOfScope("gone")], [["192.168.1.254"], [], []]);
  } finally { r.done(); }
});

test("a list's addresses count as its sites (C12, the start needs a site): a list that holds only addresses has sites for an ordinary session's scope, also while no receiver takes them; a remote item of the same list and unread-repo count none", withRig(async (r) => {
  writeList(r, "a.b", { allow: [], addresses: ["10.0.1.1", "::1"], repo: "a/b" });
  await r.req("set_sessions", { sessions: [W, sess("u", "not a repo")], remote: [{ scope: "box1/web-9", box: "box1", list: "a.b", mcp_token: null }], box: BOX });
  assert.deepEqual([r.part.useView("w"), r.part.useView("box1/web-9").sites, r.part.useView("u").sites], [{ named: true, nameable: true, list: "a.b", sites: 2 }, 0, 0]);
  await r.req("list_set", { list: "a.b", add: ["x.example"], remove: ["::1"] });
  assert.equal(r.part.useView("w").sites, 2, "one host and one address");
}));

test("a refusal of an object that held addresses: the operator's text names the address rules after the receiver's error; the agent's text stays; a refusal with no addresses and a timeout name none", async () => {
  for (const [mode, withAddress, named] of [["refuse", true, true], ["refuse", false, false], ["timeout", true, false]] as const) {
    const r = rig();
    try {
      writeList(r, "a.b", { allow: ["a.example"], ...(withAddress ? { addresses: ["10.0.1.1"] } : {}), repo: "a/b" });
      r.rx.feats.add("addresses");
      r.rx.refuseText = "the rule update failed";
      await setSessions(r, [W]);
      r.rx.mode = mode;
      r.rx.connect();
      await settle();
      assert.equal(Object.hasOwn(r.rx.pushes().at(-1), "addresses"), withAddress);
      const s = await status(r);
      const error = mode === "refuse" ? "the rule update failed" : "timeout";
      const text = `The agent extension did not confirm the lists: ${error}.${named ? ` ${SCOPES_ADDRESSES_TEXT}` : ""}`;
      assert.ok(s.operator_text.includes(text), `${mode} ${withAddress}: ${s.operator_text}`);
      assert.equal(s.operator_text.includes(SCOPES_ADDRESSES_TEXT), named, `${mode} ${withAddress}`);
      assert.ok(s.agent_text.includes(AGENT_LISTS_WAIT) && !s.agent_text.includes("IP address") && !s.agent_text.includes(error), "the agent's text as it is");
      r.rx.mode = "ok";
      await r.clock.advance(PUSH_RETRY_MS);
      assert.ok(!(await status(r)).operator_text.includes("did not confirm the lists"), "an ok clears it");
    } finally { r.done(); }
  }
  assert.equal(SCOPES_ADDRESSES_TEXT, "The update held IP address rules.");
});

test("prompt_allow goes through list_set's change, so it calls listsChanged too (the repo profiles push again)", async () => {
  const changed: string[] = [];
  const r = rig({ extra: { listsChanged: () => changed.push("changed") } });
  try {
    await blockedRig(r);
    r.rx.events.blocked({ host: "login.example", scope: "worker", from: null });
    const [p] = (await r.req("prompts_get")).data.prompts;
    const before = changed.length;
    await r.req("prompt_allow", { prompt: p.id, host: "login.example", list: "a.b" });
    assert.equal(changed.length, before + 1);
    await r.req("prompt_allow", { prompt: p.id, host: "login.example", list: "a.b" });
    assert.equal(changed.length, before + 1, "a prompt that is gone changes no list");
  } finally { r.done(); }
});

// ------------------------------------------------------------------ the mark (C12, the mark: a session that gets no address)

test("the mark in the shared profile: a marked scope gets no address in set_scopes, the model's line, its list copy, the model's type_secret port and step 8, or the start's sites, while another scope of the same list keeps them", async () => {
  const r = rig();
  // The service's relay: the peer check (the line holds the sessions' roots) and the option addresses.
  const h = await harness({ addresses: true, peerCheck: true });
  try {
    writeList(r, "a.b", { allow: ["a.example"], addresses: ["10.0.1.1", "::1"], repo: "a/b" });
    r.rx.feats.add("addresses");
    await setSessions(r, [W, { ...sess("m"), addresses: false }]);
    r.rx.connect();
    await settle();
    const body = r.rx.pushes().at(-1);
    assert.deepEqual([body.scopes, body.addresses], [{ m: "a.b", w: "a.b" }, { w: ["10.0.1.1", "::1"] }], "the marked scope keeps its list's hosts and gets no address");
    const line = r.rx.lines.at(-1)!;
    assert.deepEqual(line.addresses, { w: ["10.0.1.1", "::1"] }, "the model's line holds the same addresses");
    assert.deepEqual([copyOf(r, "m"), copyOf(r, "w")], [{ allow: ["a.example"] }, { allow: ["a.example"], addresses: ["10.0.1.1", "::1"] }]);
    assert.deepEqual([r.part.useView("m").sites, r.part.useView("w").sites], [1, 3], "the marked scope's sites are its hosts only");
    // The relay's model takes the service's line: type_secret's port and the MCP path's step 8 read it.
    await h.ready(line);
    assert.deepEqual([h.relay.model.typePort().addresses("m"), h.relay.model.typePort().addresses("w")], [[], ["10.0.1.1", "::1"]]);
    assert.deepEqual([h.relay.model.sitesOf("m"), h.relay.model.sitesOf("w")], [1, 3]);
    // A list that holds only addresses is no list with no site for the marked scope.
    await r.req("list_set", { list: "a.b", add: [], remove: ["a.example"] });
    assert.deepEqual([r.part.useView("m").sites, r.part.useView("w").sites], [0, 2]);
  } finally { await h.close(); r.done(); }
});

test("the mark in the shared profile: every value but true marks the scope; a set_sessions that sets or drops the mark pushes the object at once, and one that changes nothing pushes nothing; the marked scope's end leaves the other scope's addresses", withRig(async (r) => {
  writeList(r, "a.b", { allow: ["a.example"], addresses: ["10.0.1.1"], repo: "a/b" });
  r.rx.feats.add("addresses");
  await setSessions(r, [W, sess("m")]);
  r.rx.connect();
  await settle();
  const both = { w: ["10.0.1.1"], m: ["10.0.1.1"] };
  assert.deepEqual(r.rx.pushes().at(-1).addresses, both, "no key: no mark");
  for (const [v, marked] of [[false, true], [true, false], ["true", true], [true, false], [null, true], [true, false], [0, true], [true, false], [{}, true], [true, false], [[], true]] as const) {
    const before = r.rx.pushes().length;
    await setSessions(r, [W, { ...sess("m"), addresses: v }]);
    await settle();
    assert.equal(r.rx.pushes().length, before + 1, `a push at the mark's change to ${JSON.stringify(v)}`);
    assert.deepEqual(r.rx.pushes().at(-1).addresses, marked ? { w: ["10.0.1.1"] } : both, JSON.stringify(v));
    assert.deepEqual(r.rx.lines.at(-1)!.addresses, marked ? { w: ["10.0.1.1"] } : both, `the line: ${JSON.stringify(v)}`);
    assert.deepEqual(copyOf(r, "m"), marked ? { allow: ["a.example"] } : { allow: ["a.example"], addresses: ["10.0.1.1"] }, `the copy: ${JSON.stringify(v)}`);
  }
  const before = r.rx.pushes().length;
  await setSessions(r, [W, { ...sess("m"), addresses: "no" }]);
  await settle();
  assert.equal(r.rx.pushes().length, before, "another mark's value changes no object: no push");
  await r.req("session_ended", { scope: "m" });
  await settle();
  assert.deepEqual([Object.keys(r.rx.pushes().at(-1).scopes), r.rx.pushes().at(-1).addresses], [["w"], { w: ["10.0.1.1"] }]);
}));
