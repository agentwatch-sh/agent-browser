// A reload of the agent extension and the fail-closed watch, through the real parts: the native link, the bridge
// carrier and the model, stage 1c's push and the watch, with a test clock for stage 1c and the watch. A fake shim
// stands for the host shim and the receiver: its hellos as the log of a real reload gave them, channel main answered
// here, the bridge through the relay tests' fake receiver.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { startRelay, type Relay } from "../src/relay/endpoint.ts";
import { Carrier } from "../src/service/link/carrier.ts";
import { LinkReceiverPort, NativeLink } from "../src/service/link/link.ts";
import { Stage1c, type Clock } from "../src/service/stage1c.ts";
import { FailClosedWatch, RECEIVER_MISSING_MS, UNCONFIRMED_NOTE_MS, type WatchStop } from "../src/service/unit/watch.ts";
import { jobScope } from "../src/service/jobs/kinds.ts";
import { FakeReceiver } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error("timed out"); await sleep(5); } };
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
/** The receiver 0.3.28 that still ran an older program of it (no feature job), then the program of its manifest. */
const OLD = { t: "hello", v: 2, version: "0.3.28", channels: ["main", "bridge"], features: ["scopes", "act", "fetch", "pay"] };
const NEW = { ...OLD, features: ["scopes", "act", "fetch", "pay", "blanket", "repo_scopes", "export_storage", "travel_scopes", "job", "self_reload"] };
const CHROME = { pid: 4100, start: 777 };

/** The host shim and the receiver: channel main answered here (`answer` null: no answer), the bridge by the fake receiver. */
class Shim {
  readonly s: Socket;
  readonly fr = new FakeReceiver();
  readonly main: any[] = [];
  answer: (req: any) => { ok: true; data: object } | { ok: false; error: string } | null = (req) =>
    ({ ok: true, data: req.op === "set_scopes" ? { rules: Object.keys(req.scopes ?? {}).length, closed: 0, refused: 0 } : {} });
  private buf = "";
  private readonly open = new Map<string, Buffer[]>();
  constructor(path: string) {
    this.s = connect(path);
    this.s.on("error", () => {});
    this.s.on("data", (d) => { this.buf += d; for (let i; (i = this.buf.indexOf("\n")) >= 0;) { this.part(JSON.parse(this.buf.slice(0, i))); this.buf = this.buf.slice(i + 1); } });
    this.fr.input.on("data", (d) => { if (!this.s.destroyed) this.s.write(d); });
  }
  send(o: object) { this.s.write(`${JSON.stringify(o)}\n`); }
  private part(p: any) {
    const key = `${p.ch ?? "main"} ${p.id}`;
    const parts = this.open.get(key) ?? [];
    parts.push(Buffer.from(p.b64, "base64"));
    this.open.set(key, parts);
    if (parts.length < p.n) return;
    this.open.delete(key);
    const req = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (p.ch === "bridge") { this.fr.output.write(`${JSON.stringify(req)}\n`); return; }
    this.main.push(req);
    const a = this.answer(req);
    if (a) this.send({ t: "res", id: req.id, ...a });
  }
}

/** A test clock for stage 1c's timers and the watch: advance() runs each timer that is due, in order. */
function testClock() {
  let t = 5_000_000;
  const timers = new Set<{ at: number; f: () => void }>();
  const clock: Clock = { now: () => t, setTimeout: (f, ms) => { const h = { at: t + ms, f }; timers.add(h); return h; }, clearTimeout: (h) => { timers.delete(h as { at: number; f: () => void }); } };
  const advance = (ms: number) => {
    t += ms;
    for (let due; (due = [...timers].filter((h) => h.at <= t).sort((a, b) => a.at - b.at)[0]);) { timers.delete(due); due.f(); }
  };
  return { clock, now: () => t, advance };
}

async function rig(t: { after: (f: () => Promise<void> | void) => void }) {
  const dir = tempDir("ab-watch-reload-");
  const logs: string[] = [];
  const c = testClock();
  const at = () => `${Math.round((c.now() - 5_000_000) / 1000)} s`;
  const log = (l: string) => logs.push(`${at()} ${l}`);
  const pids = [79272, 79716, 79800, 79900];
  let port!: LinkReceiverPort;
  const carrier: Carrier = new Carrier({ send: (p) => link.sendBridge(p), log, blocked: (b) => port.blocked(b) });
  const link: NativeLink = new NativeLink({ path: join(dir, "link.sock"), peer: async () => ({ ok: true, pid: pids.shift() ?? 4242 }), log, carrier });
  port = new LinkReceiverPort(link, carrier);
  const stage1c = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), receiver: port, log, clock: c.clock });
  await link.start();
  const relay: Relay = await startRelay({ socket: join(dir, "cdp.sock"), input: null as never, output: null as never, log, peerCheck: true, windowPerPage: false, remoteScopes: true,
    transport: { send: (line, msg) => carrier.fromModel(line, msg), bind: (to) => carrier.bind(to) } });
  let chrome: { pid: number; start: number } | null = { ...CHROME };
  const stops: WatchStop[] = [];
  const watch = new FailClosedWatch({
    file: join(dir, "watch.json"), bootId: () => "boot-1", clock: c.now, log,
    link: { ready: () => link.ready(), confirmed: () => stage1c.listsConfirmed(), busy: () => link.busy(), scopesReady: () => link.scopesReady() },
    sessionsComplete: () => stage1c.sessionsRead(), chrome: () => chrome, stop: async (reason) => { stops.push(reason); chrome = null; return true; },
  });
  const shims: Shim[] = [];
  t.after(async () => { stage1c.stop(); await relay.stop(); carrier.stop(); for (const s of shims) s.s.destroy(); await link.stop(); rmSync(dir, { recursive: true, force: true }); });
  mkdirSync(join(dir, "lists"), { recursive: true });
  writeFileSync(join(dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["a.example"], repo: "owner/repo" }));
  stage1c.setSessions({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: [{ scope: "web-1", repo: "owner/repo", roots: [{ pid: process.pid, start: 1 }], cgroup: null, lifetime_id: "lt-1", mcp_token: null }], remote: [], box: { hosts: [], cookie_names: [] } } as any);
  /** A new connection of the host shim; its hellos go at once. */
  const shim = async (...hellos: object[]) => {
    const s = new Shim(join(dir, "link.sock"));
    shims.push(s);
    await new Promise((r) => s.s.once("connect", r));
    for (const h of hellos) s.send(h);
    return s;
  };
  /** `n` seconds of the watch's checks: each second the test clock moves, the link's lines arrive, then one check. */
  const ticks = async (n: number, each?: () => void) => {
    for (let i = 0; i < n; i++) { c.advance(1000); await sleep(10); await watch.tick(); each?.(); }
  };
  const running = () => chrome !== null;
  return { dir, logs, link, port, stage1c, model: relay.model, watch, stops, shim, ticks, running, clock: c };
}

const SCOPES_TAKEN = "lists: the receiver took the lists of";

test("the log of an extension reload (2026-12-14): an old program's link, a new connection that replaces it with two hellos, the confirm, a downloads search on the bridge, then 120 s: Chrome still runs and the lists stay confirmed", { timeout: 30_000 }, async (t) => {
  const r = await rig(t);
  await r.watch.tick();
  const a = await r.shim(OLD);
  a.answer = () => null; // the older program held the push
  await until(() => a.main.some((q) => q.op === "set_scopes"));
  await r.ticks(10);
  assert.equal(r.stops.length, 0, "the old program's push runs: the link is busy");
  const b = await r.shim(NEW, NEW);
  a.s.destroy();
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  assert.equal(b.main.filter((q) => q.op === "set_scopes").length, 2, "one push for each hello: the first one's answer counts for no link");
  assert.deepEqual(await r.model.actPort().call("downloads.search", [{}]), []);
  const unconfirmed: number[] = [];
  await r.ticks(120, () => { if (!r.stage1c.listsConfirmed()) unconfirmed.push(r.clock.now()); });
  assert.deepEqual([r.stops, r.running(), unconfirmed.length], [[], true, 0], r.logs.join("\n"));
  assert.equal(r.logs.filter((l) => l.includes(SCOPES_TAKEN)).length, 1, r.logs.join("\n"));
  assert.ok(r.logs.some((l) => l.endsWith("link: the host shim's connection (pid 79272) closed: a new connection of the host shim replaces it")), r.logs.join("\n"));
  assert.ok(r.logs.some((l) => l.endsWith("lists: the receiver did not confirm the lists: the agent extension disconnected")), "the old program's push ends with a line");
  assert.ok(!r.logs.some((l) => l.includes("watch:")), r.logs.join("\n"));
});

test("a receiver that stays connected and never confirms the lists still gets the watch's stop at 60 s, after a line that names its state", { timeout: 30_000 }, async (t) => {
  const r = await rig(t);
  await r.watch.tick();
  const b = await r.shim(NEW, NEW);
  b.answer = () => ({ ok: false, error: "a made-up refusal" });
  await until(() => b.main.some((q) => q.op === "set_scopes"));
  await r.ticks(RECEIVER_MISSING_MS / 1000 - 1);
  assert.deepEqual(r.stops, []);
  await r.ticks(1);
  assert.deepEqual(r.stops, ["receiver_missing"]);
  assert.ok(b.main.filter((q) => q.op === "set_scopes").length >= 5, "the push went again every 10 s");
  assert.ok(r.logs.some((l) => l.endsWith("lists: the receiver did not confirm the lists: a made-up refusal")));
  const note = `${UNCONFIRMED_NOTE_MS / 1000} s watch: Chrome pid ${CHROME.pid} has run ${UNCONFIRMED_NOTE_MS / 1000} s with no receiver that confirmed the lists (the receiver has not confirmed the current lists); the watch stops it at 60 s`;
  assert.ok(r.logs.includes(note), r.logs.join("\n"));
  assert.ok(r.logs.some((l) => l.endsWith("watch: Chrome ran 60 s with no receiver that confirmed the lists; stopping it (no receiver means no allowlist block)")));
});

test("the cold start of a job with a self_reload of the receiver: the older program links and confirms, its link closes, the new program's connection comes with two hellos, the job's scope is named; Chrome runs on for 120 s", { timeout: 30_000 }, async (t) => {
  const r = await rig(t);
  await r.watch.tick();
  await r.ticks(2);
  const a = await r.shim(OLD);
  await until(() => r.stage1c.listsConfirmed());
  await r.ticks(3);
  // The self_reload: the older program's port closes, so its shim ends; the new program connects a second later.
  a.s.destroy();
  await until(() => !r.link.connected());
  await r.ticks(1);
  await r.shim(NEW, NEW);
  await until(() => r.stage1c.listsConfirmed() && r.model.notReady() === null);
  const SCOPE = jobScope("linkedin.profile-pdf");
  await r.stage1c.jobStarts("job-1", SCOPE, ["linkedin.com"]);
  assert.equal(r.model.noList(SCOPE), false);
  const unconfirmed: number[] = [];
  await r.ticks(120, () => { if (!r.stage1c.listsConfirmed()) unconfirmed.push(r.clock.now()); });
  assert.deepEqual([r.stops, r.running(), unconfirmed.length], [[], true, 0], r.logs.join("\n"));
  assert.ok(r.logs.some((l) => l.endsWith("link: the host shim's connection (pid 79272) closed: the host shim closed it")), r.logs.join("\n"));
});

test("the log's pattern: the lists confirmed, then the receiver's connection closes and no receiver comes back; the close and the state without a confirm each get a line long before the watch's stop", { timeout: 30_000 }, async (t) => {
  const r = await rig(t);
  await r.watch.tick();
  const b = await r.shim(OLD);
  await until(() => r.stage1c.listsConfirmed());
  await r.ticks(8);
  const mark = r.logs.length;
  b.s.destroy();
  await until(() => !r.link.connected());
  await r.ticks(RECEIVER_MISSING_MS / 1000 + 1);
  assert.deepEqual(r.stops, ["receiver_missing"]);
  const lines = r.logs.slice(mark);
  assert.deepEqual(lines, [
    "8 s link: the host shim's connection (pid 79272) closed: the host shim closed it",
    `${8 + UNCONFIRMED_NOTE_MS / 1000} s watch: Chrome pid ${CHROME.pid} has run ${UNCONFIRMED_NOTE_MS / 1000} s with no receiver that confirmed the lists (no receiver holds a linked connection); the watch stops it at 60 s`,
    "68 s watch: Chrome ran 60 s with no receiver that confirmed the lists; stopping it (no receiver means no allowlist block)",
  ]);
});
