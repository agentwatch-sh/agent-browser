// The check of a connection to a program's scope (C12, "Who connects to a program's scope"; C11, "A program's scope"):
// the reserved rule and rules 1 to 4 on Linux with the real peer reader (the relay's self-test), the real pidfd_open and
// the real /proc reads. The program is a real process tree that this test starts: the program (the service manager's
// pid, which the test's query names), a child with another command, and its child (the driver), which connects; as
// Python's Playwright starts its node driver. Rule 1's queries run against a fake systemctl and a fake launchctl.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { loadPidfdOpen } from "../src/service/admission.ts";
import { readPeer, selfTest, type Peer, type PeerReader } from "../src/relay/peer.ts";
import { launchdProgramQuery, parseSystemdShow, programCheck, systemdProgramQuery, type ProgramCheckDeps, type ProgramQuery } from "../src/service/programs/check.ts";
import { programKey, type ProgramItem } from "../src/service/programs/item.ts";
import { PROGRAM_TEXT, PROGRAM_WHY } from "../src/service/programs/texts.ts";
import { tempDir } from "./temp-dirs.ts";

const linux = process.platform === "linux";
const NODE = realpathSync(process.execPath);
/** Each script ends at the end of its standard input (the test's pipe, shared down the tree). */
const END = `process.stdin.on("end", () => process.exit(0)); process.stdin.resume(); setInterval(() => {}, 1000);`;
const DRIVER = `const s = require("node:net").connect(process.argv[1]); s.on("connect", () => console.log(JSON.stringify({ driver: process.pid }))); s.on("error", () => process.exit(1)); ${END}`;
const MIDDLE = `const { spawn } = require("node:child_process"); console.log(JSON.stringify({ middle: process.pid })); spawn(process.execPath, ["-e", process.argv[1], process.argv[2]], { stdio: "inherit" }); ${END}`;
/** A double fork: the driver starts detached, and its parent exits at once. */
const ORPHAN = `const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", process.argv[1], process.argv[2]], { stdio: "inherit", detached: true }).unref(); process.exit(0);`;
const PROGRAM = `const { spawn } = require("node:child_process"); console.log(JSON.stringify({ program: process.pid })); spawn(process.execPath, ["-e", process.argv[1], process.argv[2], process.argv[3]], { stdio: "inherit" }); ${END}`;

type Tree = { child: ChildProcess; pids: Record<string, number> };
const started: ChildProcess[] = [];
const pidsStarted: number[] = [];
after(() => {
  // Each process that this test started: their stdin ends, then a kill of each that is left.
  for (const c of started) c.stdin?.end();
  for (const pid of pidsStarted) try { process.kill(pid, "SIGKILL"); } catch {}
});

/** Start `node -e <script> ...args` with a pipe; resolve with its pid lines (and its children's) once `want` are all there. */
function startTree(args: string[], want: string[]): Promise<Tree> {
  const child = spawn(NODE, args, { stdio: ["pipe", "pipe", "inherit"] });
  started.push(child);
  const pids: Record<string, number> = {};
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no pids ${want.join(",")} in 10 s: ${JSON.stringify(pids)}`)), 10_000);
    createInterface({ input: child.stdout! }).on("line", (l) => {
      const o = JSON.parse(l);
      for (const [k, v] of Object.entries(o)) { pids[k] = v as number; pidsStarted.push(v as number); }
      if (want.every((k) => pids[k] !== undefined)) { clearTimeout(t); resolve({ child, pids }); }
    });
  });
}

type Fixture = { sock: string; server: Server; peers: Peer[]; reader: PeerReader; pidfd: Awaited<ReturnType<typeof loadPidfdOpen>>; next: () => Promise<{ socket: Socket; peer: Peer | null }> };
async function fixture(): Promise<Fixture> {
  const dir = tempDir("ab-progchk-");
  const t = await selfTest(join(dir, "cdp.sock"));
  if ("failed" in t) throw new Error(`the self-test failed: ${t.failed}`);
  const sock = join(dir, "p.sock");
  const queue: Socket[] = [], waiters: ((s: Socket) => void)[] = [];
  const server = createServer((s) => { const w = waiters.shift(); if (w) w(s); else queue.push(s); });
  await new Promise<void>((r) => server.listen(sock, r));
  const peers: Peer[] = [];
  after(() => { for (const p of peers) p.release(t.reader); server.close(); });
  const next = async () => {
    const socket = queue.shift() ?? await new Promise<Socket>((r) => waiters.push(r));
    const fd = (socket as unknown as { _handle: { fd: number } })._handle.fd;
    const peer = readPeer(t.reader, fd, process.getuid!());
    if (peer) peers.push(peer);
    return { socket, peer };
  };
  return { sock, server, peers, reader: t.reader, pidfd: await loadPidfdOpen(), next };
}

const itemOf = (sock: string, o: Partial<ProgramItem> = {}): ProgramItem => ({
  name: "mj-worker", scope: "prog.mj-worker", key: programKey("mj-worker"), unit: "mj-worker.service", exe: NODE, argv: [NODE, "-e", PROGRAM, MIDDLE, DRIVER, sock],
  hosts: ["example.com"], sign_in: "seed", ...o,
});
/** A program's tree whose driver (a grandchild of the program) connects to the fixture's socket. */
const program = (f: Fixture) => startTree(["-e", PROGRAM, MIDDLE, DRIVER, f.sock], ["program", "middle", "driver"]);

function checker(f: Fixture, q: (item: ProgramItem) => Promise<ProgramQuery>, extra: Partial<ProgramCheckDeps> = {}) {
  return programCheck({ kind: "unit", reader: f.reader, pidfd: f.pidfd, query: q, ownPids: async () => [0, 0], ownNames: ["agentwatch.service", "agent-browser.service"], ...extra });
}
const ok = (pid: number, id = "mj-worker.service") => async (): Promise<ProgramQuery> => ({ ok: true, pid, id });

test("rules 1 to 4: a grandchild of the program with another command passes (the driver's case); a restart's new pid passes with no other change; a stranger of the same user outside the tree, and the service itself, fail rule 2", { skip: !linux, timeout: 60_000 }, async () => {
  const f = await fixture();
  const a = await program(f);
  const { peer } = await f.next();
  assert.equal(peer?.pid, a.pids.driver, "the peer is the driver");
  const item = itemOf(f.sock);
  assert.deepEqual(await checker(f, ok(a.pids.program))(item, peer!), { ok: true, runs: true }, "a grandchild with another command");
  // A restart: the program's tree ends, and the service manager names a new pid; its driver passes, with no other change.
  a.child.stdin!.end();
  const b = await program(f);
  const { peer: second } = await f.next();
  assert.deepEqual(await checker(f, ok(b.pids.program))(item, second!), { ok: true, runs: true }, "the restart's new pid");
  // A stranger of this user outside the tree: a driver that left its parent (a double fork), so its parent is a subreaper.
  // Its driver connects while the double fork's parent may still be ending: under a full suite's load the peer's read can
  // race that reparent, and the check refuses by rule 4 (fail closed). Then another stranger goes, at most 3.
  let strangerGot: unknown = null;
  for (let i = 0; i < 3; i++) {
    await startTree(["-e", ORPHAN, DRIVER, f.sock], ["driver"]);
    const { peer: stranger } = await f.next();
    strangerGot = await checker(f, ok(b.pids.program))(item, stranger!);
    const g = strangerGot as { ok: boolean; word?: string };
    if (!(g.ok === false && g.word === "changed")) break;
  }
  assert.deepEqual(strangerGot, { ok: false, word: "not_in_tree", text: PROGRAM_TEXT.rule("mj-worker", 2, PROGRAM_WHY.notInTree), reason: `rule 2: ${PROGRAM_WHY.notInTree}`, runs: true });
  // A process that the service started is no program's: its walk reaches the service first.
  await startTree(["-e", DRIVER, f.sock], ["driver"]);
  const { peer: child } = await f.next();
  assert.equal((await checker(f, ok(b.pids.program))(item, child!) as any).word, "service");
  // The service itself (this process) connects: rule 2's other reason.
  const own = (await import("node:net")).connect(f.sock);
  after(() => own.destroy());
  const { peer: self } = await f.next();
  assert.equal(self?.pid, process.pid);
  const s = await checker(f, ok(b.pids.program))(item, self!) as any;
  assert.deepEqual([s.word, s.text], ["service", PROGRAM_TEXT.rule("mj-worker", 2, PROGRAM_WHY.service)]);
});

test("rule 3 reads the program's process, not the peer: a changed executable or command line fails it with its own reason; rule 4: a pid that the service manager names again differently, or a program whose start time changes during the check (a reused pid), fails it", { skip: !linux, timeout: 60_000 }, async () => {
  const f = await fixture();
  const a = await program(f);
  const { peer } = await f.next();
  const base = itemOf(f.sock);
  const run = (item: ProgramItem, q = ok(a.pids.program), extra: Partial<ProgramCheckDeps> = {}) => checker(f, q, extra)(item, peer!) as Promise<any>;
  const exe = await run({ ...base, exe: `${NODE}x` });
  assert.deepEqual([exe.word, exe.text], ["command_changed", PROGRAM_TEXT.rule("mj-worker", 3, PROGRAM_WHY.exe)]);
  const argv = await run({ ...base, argv: [...base.argv, "--more"] });
  assert.deepEqual([argv.word, argv.text], ["command_changed", PROGRAM_TEXT.rule("mj-worker", 3, PROGRAM_WHY.argv)]);
  const oneByte = await run({ ...base, argv: base.argv.map((x, i) => (i === 1 ? "-E" : x)) });
  assert.equal(oneByte.word, "command_changed", "one byte of an argument");
  // Rule 4: the second query names another pid.
  let n = 0;
  const moved = await run(base, async () => ({ ok: true, pid: n++ === 0 ? a.pids.program : a.pids.middle, id: "mj-worker.service" }));
  assert.deepEqual([moved.word, moved.text], ["changed", PROGRAM_TEXT.rule("mj-worker", 4, PROGRAM_WHY.pid)]);
  // Rule 4: the program's pid holds another process at the end (its start time changes after the walk's read).
  let reads = 0;
  const reused: PeerReader = { ...f.reader, form: f.reader.form, proc: (pid) => { const p = f.reader.proc(pid); if (p && pid === a.pids.program && ++reads >= 3) return { ...p, start: p.start + 1 }; return p; }, peer: (fd) => f.reader.peer(fd), cgroup: (pid) => f.reader.cgroup(pid), poll: (fd) => f.reader.poll(fd), fdinfoPid: (fd) => f.reader.fdinfoPid(fd), close: (fd) => f.reader.close(fd) };
  const r = await run(base, ok(a.pids.program), { reader: reused });
  assert.deepEqual([r.word, r.text], ["changed", PROGRAM_TEXT.rule("mj-worker", 4, PROGRAM_WHY.pid)]);
  assert.deepEqual(await run(base), { ok: true, runs: true }, "the same check with no change passes");
});

test("rule 1 and the reserved rule: a program that does not run, a failed query, a kernel with no SO_PEERPIDFD and a failed query of the own units cannot pass; a reserved unit, a Linux alias by its Id and a reserved pid (the daemon's or the service's MainPID, the service's own pid, a parent of the service) get the reserved texts", { skip: !linux, timeout: 60_000 }, async () => {
  const f = await fixture();
  const a = await program(f);
  const { peer } = await f.next();
  const base = itemOf(f.sock);
  const run = (item: ProgramItem, q: (i: ProgramItem) => Promise<ProgramQuery>, extra: Partial<ProgramCheckDeps> = {}) => checker(f, q, extra)(item, peer!) as Promise<any>;
  assert.deepEqual(await run(base, ok(0)), { ok: false, word: "not_running", text: PROGRAM_TEXT.rule("mj-worker", 1, PROGRAM_WHY.notRunning("mj-worker")), reason: `rule 1: ${PROGRAM_WHY.notRunning("mj-worker")}`, runs: false });
  const failed = await run(base, async () => ({ ok: false, why: "the service manager gave no answer in 2 s" }));
  assert.deepEqual([failed.word, failed.text, Object.hasOwn(failed, "runs")], ["cannot_read", PROGRAM_TEXT.cannotRead("mj-worker", "the service manager gave no answer in 2 s"), false], "a failed query leaves runs as it was");
  const stat = await run(base, ok(a.pids.program), { reader: { ...f.reader, form: "stat", peer: (fd) => f.reader.peer(fd), proc: (pid) => f.reader.proc(pid), cgroup: (pid) => f.reader.cgroup(pid), poll: (fd) => f.reader.poll(fd), fdinfoPid: (fd) => f.reader.fdinfoPid(fd), close: (fd) => f.reader.close(fd) } });
  assert.deepEqual([stat.word, stat.text], ["cannot_read", PROGRAM_TEXT.cannotRead("mj-worker", "this kernel gives no pidfd of a peer (SO_PEERPIDFD)")]);
  assert.equal((await run(base, ok(a.pids.program), { pidfd: { failed: "no pidfd_open" } })).word, "cannot_read");
  assert.equal((await run(base, ok(a.pids.program), { ownPids: async () => null })).word, "cannot_read", "a failed query of the daemon's or the service's unit");
  // That query comes before rule 1 (C12's order: the reserved rule by pid, then rules 1 to 4), also for a program that does not run.
  const notRunning = await run(base, ok(0), { ownPids: async () => null });
  assert.deepEqual([notRunning.word, notRunning.text, notRunning.runs], ["cannot_read", PROGRAM_TEXT.cannotRead("mj-worker", "the service manager's query of the daemon's or the service's own unit failed"), false]);
  // The reserved rule by name: the item's unit, before the query (runs stays).
  const unit = await run({ ...base, unit: "agentwatch-gateway.service" }, ok(a.pids.program));
  assert.deepEqual([unit.word, unit.text, Object.hasOwn(unit, "runs")], ["reserved", PROGRAM_TEXT.reservedName("mj-worker", "agentwatch-gateway.service"), false]);
  assert.equal((await run({ ...base, unit: "my-browser.service" }, ok(a.pids.program), { ownNames: ["my-browser.service"] })).word, "reserved", "a flag's unit");
  // A Linux alias: the query's Id is a reserved unit.
  const alias = await run(base, ok(a.pids.program, "agent-browser.service"));
  assert.deepEqual([alias.word, alias.text], ["reserved", PROGRAM_TEXT.reservedName("mj-worker", "agent-browser.service")]);
  // By pid: the daemon's or the service's MainPID, the service's own pid, a parent of the service.
  const byPid = PROGRAM_TEXT.reservedPid("mj-worker");
  for (const [what, q, extra] of [["the daemon's MainPID", ok(a.pids.program), { ownPids: async () => [a.pids.program, 0] }], ["the service's own pid", ok(process.pid), {}], ["a parent of the service", ok(process.ppid), {}]] as const) {
    const r = await run(base, q, extra);
    assert.deepEqual([r.word, r.text], ["reserved", byPid], what);
  }
});

test("rule 1's queries: systemctl show with Id and MainPID and -- before the unit, MainPID 0 for a unit that is not loaded, a failure or 2 s with no answer for a check that cannot run; launchctl print's pid line, none or status 113 for no pid", { skip: !linux, timeout: 60_000 }, async () => {
  const dir = tempDir("ab-progq-");
  const tool = (name: string, body: string) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\n${body}\n`); chmodSync(p, 0o700); return p; };
  const args = join(dir, "args");
  const show = tool("systemctl", `printf '%s\\n' "$@" > ${args}; case "$6" in run.service) printf 'MainPID=4321\\nId=run.service\\n';; alias.service) printf 'Id=real.service\\nMainPID=77\\n';; none.service) printf 'Id=none.service\\nMainPID=0\\n';; slow.service) sleep 5;; *) exit 1;; esac`);
  assert.deepEqual(await systemdProgramQuery("run.service", { systemctl: show }), { ok: true, pid: 4321, id: "run.service" });
  const { readFileSync } = await import("node:fs");
  assert.deepEqual(readFileSync(args, "utf8").trim().split("\n"), ["--user", "show", "--property=Id", "--property=MainPID", "--", "run.service"]);
  assert.deepEqual(await systemdProgramQuery("alias.service", { systemctl: show }), { ok: true, pid: 77, id: "real.service" });
  assert.deepEqual(await systemdProgramQuery("none.service", { systemctl: show }), { ok: true, pid: 0, id: "none.service" });
  assert.deepEqual(await systemdProgramQuery("bad.service", { systemctl: show }), { ok: false, why: "the service manager's query failed" });
  const t0 = Date.now();
  assert.deepEqual(await systemdProgramQuery("slow.service", { systemctl: show }), { ok: false, why: "the service manager gave no answer in 2 s" });
  assert.ok(Date.now() - t0 < 4000, "the query's bound is 2 s");
  for (const bad of ["MainPID=1\n", "Id=x\n", "Id=x\nMainPID=1\nMainPID=2\n", "Id=x\nMainPID=-1\n"]) assert.equal(parseSystemdShow(bad).ok, false, JSON.stringify(bad));
  const lc = tool("launchctl", `case "$2" in */run.job) printf '%s = {\\n\\tstate = running\\n\\tpid = 555\\n\\tsub = {\\n\\t\\tpid = 9\\n\\t}\\n}\\n' "$2";; */idle.job) printf '%s = {\\n\\tstate = waiting\\n}\\n' "$2";; */gone.job) exit 113;; *) exit 3;; esac`);
  assert.deepEqual(await launchdProgramQuery("run.job", { launchctl: lc, uid: 501 }), { ok: true, pid: 555, id: null });
  assert.deepEqual(await launchdProgramQuery("idle.job", { launchctl: lc, uid: 501 }), { ok: true, pid: 0, id: null });
  assert.deepEqual(await launchdProgramQuery("gone.job", { launchctl: lc, uid: 501 }), { ok: true, pid: 0, id: null });
  assert.equal((await launchdProgramQuery("bad.job", { launchctl: lc, uid: 501 })).ok, false);
});
