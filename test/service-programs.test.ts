// The programs through the real service (C12, "The programs" and "Who connects to a program's scope"; C11, "A
// program's scope"): the service on the fake unit world of the repo profiles' tests, with a host that gives each fake
// profile Chrome a shim on its own link (link-<key>.sock), each shim with a fake receiver behind it. No real Chrome or
// Xvfb runs.

import { after, test } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { startService, type ServiceOptions } from "../src/service/service.ts";
import { keepEnd, RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_TEXT } from "../src/service/profiles/registry.ts";
import { REPO_PROFILES_FEATURE } from "../src/service/control.ts";
import { programKey, PROGRAMS_FEATURE } from "../src/service/programs/item.ts";
import { PROGRAM_SENTENCE, PROGRAM_TEXT, PROGRAM_WHY, REMOVE_TEXT } from "../src/service/programs/texts.ts";
import { NOT_READY } from "../src/relay/model.ts";
import { REMOTE_ONLY_MCP } from "../src/relay/endpoint.ts";
import { sessionRefusal } from "../src/relay/peer.ts";
import { systemdProgramQuery } from "../src/service/programs/check.ts";
import { request as httpRequest } from "node:http";
import { STARTS_HELD_TEXT } from "../src/service/starts-held.ts";
import { raw } from "./fake-bridge.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { FakeReceiver, until } from "./fake-bridge.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const SHIM_PID = 4242;
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const A = "acme.web";
const BOX = { hosts: ["box.example"], cookie_names: ["box_login"] };

const startOf = (pid: number | "self") => {
  const st = readFileSync(`/proc/${pid}/stat`, "latin1");
  return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]);
};
const me = () => [{ pid: process.pid, start: startOf("self") }];
const item = (scope: string, repo: string | null, roots = me()) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null });
/** A program's item of this box (Linux: `unit`). */
const prog = (name: string, o: { hosts?: string[]; sign_in?: "seed" | "send" | "none"; unit?: string } = {}) => ({
  name, scope: `prog.${name}`, key: programKey(name), unit: o.unit ?? `${name}.service`, exe: "/usr/bin/node", argv: ["/usr/bin/node", "--disable-sigusr1", "/opt/example/worker.js"],
  hosts: o.hosts ?? ["example.com"], sign_in: o.sign_in ?? "seed",
});

/** The session cookies that a shim's session_cookies_read gives (C2's form; made-up names and values). */
const SHIM_SESSION = [
  { name: "made-up-shim-sid", value: "made-up-shim-sid-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  { name: "made-up-shim-other", value: "made-up-shim-other-value", domain: "other.example", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  // The box's own cookies (BOX's cookie_names, the prefix agentwatch): never written to disk.
  { name: "box_login", value: "made-up-shim-box-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  { name: "agentwatch-made-up", value: "made-up-shim-aw-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
];
const shimData = (q: any) => (q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "import" ? { cookies_set: 1 } : q.op === "session_cookies_read" ? { cookies: SHIM_SESSION }
  : q.op === "session_cookies_set" ? { set: q.cookies.length, failed: 0 } : q.op === "cookies_remove" ? { removed: 1, failed: 0 } : {});

/** A shim on `path` for a fake Chrome: its hello with `features`, a fake receiver behind its bridge, set_scopes answered ok. */
function shimOn(path: string, features: string[]) {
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
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: shimData(q) })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr, main, scopes: () => main.filter((q) => q.op === "set_scopes") };
}
type Shim = ReturnType<typeof shimOn>;

export type SvcOptions = { repoScopes?: boolean; features?: string[]; programs?: ServiceOptions["programs"]; before?: (w: World, dir: string) => void; extra?: Partial<ServiceOptions> };

async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: SvcOptions = {}) {
  const w = new World();
  const dir = tempDir("programs-svc-");
  mkdirSync(join(dir, "lists"));
  o.before?.(w, dir);
  const tools = new FakeTools();
  const logs: string[] = [];
  const peerOf = { parent: 0 };
  const peerReader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM_PID ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true as const, pid: SHIM_PID }) },
    blanket: { chrome: seams, addressCheck: async () => null, peerReader },
    profiles: { repoScopes: o.repoScopes ?? true, chrome: seams, peerReader, addressCheck: async () => null },
    ...(o.programs ? { programs: o.programs } : {}),
    ...o.extra,
  });
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const keys = new Set<string>([A]);
  const shims = new Map<string, Shim[]>();
  const pids = new Map<string, number>();
  const host = setInterval(() => {
    for (const [key, profile, sock] of [["main", w.paths.profile, join(dir, "link.sock")], ...[...keys].map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])]) {
      const c = onProfile(profile), had = pids.get(key) ?? 0, list = shims.get(key) ?? [];
      if (c && c.pid !== had) {
        pids.set(key, c.pid);
        if (key !== "main") peerOf.parent = c.pid;
        list.at(-1)?.s.destroy();
        list.push(shimOn(sock, key === "main" ? ["scopes"] : o.features ?? ["scopes", RECEIVER_REPO_SCOPES]));
        shims.set(key, list);
      } else if (!c && had !== 0) { pids.set(key, 0); list.at(-1)?.s.destroy(); }
    }
  }, 5);
  const events: Record<string, any>[] = [];
  s.state.attach((ev) => { events.push(ev); });
  t.after(async () => { clearInterval(host); for (const l of shims.values()) for (const x of l) x.s.destroy(); await s.stop(); rmSync(dir, { recursive: true, force: true }); w.close(); });
  const config = async (extra: Record<string, unknown> = {}) => { await s.state.handle({ ...CONFIG, ...extra } as any); await s.profiles?.part.settled(); };
  const sessions = async (items: any[], programs?: any[], remote: any[] = []) => s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: items, remote, box: BOX, ...(programs ? { programs } : {}) } as any);
  const watch = (key: string) => { keys.add(key); };
  return Object.assign(s, { w, dir, logs, shims, events, onProfile, profileOf, config, sessions, watch, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}`, shim: (key: string) => shims.get(key)?.at(-1) });
}

const linux = process.platform !== "linux";

test("the service's hello lists programs only beside repo_profiles: a service whose pinned receiver has no repo_scopes lists neither and reads no programs", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const features = x.state.hello.features as string[];
  assert.ok(features.includes(REPO_PROFILES_FEATURE) && features.includes(PROGRAMS_FEATURE), features.join());
  const old = await svc(t, { repoScopes: false });
  const without = old.state.hello.features as string[];
  assert.ok(!without.includes(REPO_PROFILES_FEATURE) && !without.includes(PROGRAMS_FEATURE), without.join());
  assert.deepEqual(await old.sessions([], [{ name: "bad name" }]), { data: {} }, "no check of programs");
  assert.ok(!Object.hasOwn(old.state.status(), "programs"));
});

test("a program's profile: its link gets the shape of stage 1c (its scope with its list, default null, no \"*\"), so a receiver with no repo_scopes serves it; its row has repo null and its scope; the main Chrome never starts", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t, { features: ["scopes"] });
  const p = prog("mj-worker", { hosts: ["example.com", "cdn.example.net"] });
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null, "the start of the program's profile");
  assert.ok(x.onProfile(x.profileOf(p.key)), "the program's Chrome");
  assert.equal(x.onProfile(x.w.paths.profile), undefined, "no main Chrome");
  const sh = x.shim(p.key)!;
  assert.deepEqual(sh.scopes().map((q) => ({ lists: q.lists, scopes: q.scopes, default: q.default, operator: q.operator, exclude: Object.hasOwn(q, "exclude") })),
    [{ lists: { [p.key]: ["example.com", "cdn.example.net"] }, scopes: { [p.scope]: p.key }, default: null, operator: "*", exclude: false }]);
  const m = x.agent.relay.profileModel(p.key)!;
  assert.ok(m.named(p.scope) && !m.noList(p.scope) && m.sitesOf(p.scope) === 2, "the model's line gives the scope its list");
  const row = (x.state.status() as any).profiles.find((r: any) => r.key === p.key);
  assert.deepEqual([row.repo, row.scopes, row.state], [null, [p.scope], "ready"]);
});

test("the end of a program: a set_sessions with no item closes its tabs (end_scope) and stops its Chrome with the reason program; no folder goes, no ended scope is written, and the same item later is served again", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null);
  const m = x.agent.relay.profileModel(p.key)!;
  assert.ok(m.named(p.scope) && !m.noList(p.scope));
  const mark = x.events.length;
  assert.deepEqual(await x.sessions([]), { data: {} }, "a snapshot with no field programs");
  await until(() => !x.onProfile(x.profileOf(p.key)) && x.events.slice(mark).some((e) => e.ev === "stopped"), "the stop of the program's Chrome", 20_000);
  assert.ok(m.noList(p.scope), "end_scope reached the profile's model");
  assert.deepEqual(x.events.slice(mark).filter((e) => e.ev === "stopped"), [{ t: "ev", ev: "stopped", reason: "program", profile: p.key }]);
  assert.ok(existsSync(join(x.w.paths.state, "profiles", p.key)), "the folder stays");
  const ended = join(x.w.paths.state, "ended-scopes.json");
  assert.ok(!existsSync(ended) || !JSON.parse(readFileSync(ended, "utf8")).ended.includes(p.scope), "no ended scope");
  assert.ok(!x.state.ended.has(p.scope));
  await x.sessions([], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null, "the same item is served at once");
  await until(() => m.named(p.scope) && !m.noList(p.scope), "the line names the scope again", 20_000);
});

test("the cap counts a program's Chrome as a repo profile's: a program's Chrome with no use stops for a session's start at max_profiles 1, and a program's start at the cap with each Chrome in use gets the cap's text that names programs", { skip: linux, timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  x.watch(p.key);
  writeFileSync(join(x.dir, "lists", `${A}.json`), JSON.stringify({ allow: [], repo: "acme/web" }));
  await x.config({ max_profiles: 1 });
  await x.sessions([item("a1", "acme/web")], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null);
  const mark = x.events.length;
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    await until(() => !x.onProfile(x.profileOf(p.key)) && x.events.slice(mark).some((e) => e.ev === "stopped"), "the program's Chrome stops for the cap", 20_000);
    assert.deepEqual(x.events.slice(mark).filter((e) => e.ev === "stopped"), [{ t: "ev", ev: "stopped", reason: "cap", profile: p.key }]);
    assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), CAP_TEXT);
  } finally { await a1.close(); }
});

test("a program whose list name a list file or a session's list takes has no list (fail closed): no profile, no scope in any object, and operator_text names the cause while it holds", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  await x.config({ max_profiles: 4 });
  writeFileSync(join(x.dir, "lists", `${p.key}.json`), JSON.stringify({ allow: ["example.com"] }));
  await x.sessions([], [p]);
  const st = x.state.status() as any;
  assert.ok(st.operator_text.includes(PROGRAM_SENTENCE.listFile(p.name, p.key)), st.operator_text);
  assert.equal(x.profiles!.registry.has(p.key), null, "no part of its profile");
  rmSync(join(x.dir, "lists", `${p.key}.json`));
  await x.sessions([], [p], [{ scope: "box1/r1", box: "box1", list: p.key, mcp_token: "a".repeat(64) }]);
  assert.ok(!(x.state.status() as any).operator_text.includes(PROGRAM_SENTENCE.listFile(p.name, p.key)), "the file's sentence goes with its cause");
  await x.sessions([], [p]);
  assert.ok(x.profiles!.registry.has(p.key), "its own list: the profile's part");
});

test("no travel takes a program's profile: the origin's start of a program's scope gets no_session", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  const a = x.travel!.origin!.take({ t: "req", id: "r1", op: "travel_take", by: DAEMON, box: "mac1", kind: "start", session: p.scope, scope: "m1", peer_key: "A".repeat(43) + "=" } as any) as any;
  assert.deepEqual([a.error, a.refusal], ["travel_refused", { reason: "no_session" }]);
});

// ------------------------------------------------------------------ the check at each accept, through the agent door

const NODE = realpathSync(process.execPath);
const END = `process.stdin.on("end", () => process.exit(0)); process.stdin.resume(); setInterval(() => {}, 1000);`;
/** The program and its child: each prints its pid and starts the next script with the rest of its arguments. */
const HOP = (name: string) => `const { spawn } = require("node:child_process"); console.log(JSON.stringify({ ${name}: process.pid })); spawn(process.execPath, ["-e", ...process.argv.slice(1)], { stdio: "inherit" }); ${END}`;
const PROGRAM = HOP("program"), MIDDLE = HOP("middle");
/** A double fork: the driver starts detached, and its parent exits at once, so the driver's parent is a subreaper. */
const ORPHAN = `const { spawn } = require("node:child_process"); spawn(process.execPath, ["-e", ...process.argv.slice(1)], { stdio: "inherit", detached: true }).unref(); process.exit(0);`;
/** The driver: one WebSocket upgrade of the agent door's scope; it prints the answer's status and body, and holds a 101's connection. */
const DRIVER = `const [sock, scope, mode] = process.argv.slice(1); const s = require("node:net").connect(sock); let buf = "", told = false;
s.on("connect", () => s.write("GET /devtools/browser/" + scope + " HTTP/1.1\\r\\nHost: x\\r\\n" + (mode === "plain" ? "Connection: close\\r\\n\\r\\n" : "Upgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n")));
let closed = false;
const dechunk = (b) => { let out = "", i = 0; for (;;) { const j = b.indexOf("\\r\\n", i); if (j < 0) return out; const n = parseInt(b.slice(i, j), 16); if (!n) return out; out += b.slice(j + 2, j + 2 + n); i = j + 4 + n; } };
const tell = () => { const i = buf.indexOf("\\r\\n\\r\\n"); if (told || i < 0) return; const head = buf.slice(0, i), status = Number(head.split(" ")[1]), len = /Content-Length: (\\d+)/i.exec(head), chunked = /Transfer-Encoding: chunked/i.test(head);
  let body = buf.slice(i + 4); if (status !== 101 && ((len && Buffer.byteLength(body) < Number(len[1])) || (chunked && !closed))) return; if (chunked) body = dechunk(body);
  told = true; console.log(JSON.stringify({ driver: process.pid, status, body: status === 101 ? "" : body })); };
s.on("data", (d) => { buf += d; tell(); }); s.on("end", () => { closed = true; tell(); }); s.on("error", () => {});
let ended = false; process.stdin.on("end", () => { ended = true; if (told) process.exit(0); }); process.stdin.resume(); setInterval(() => { if (ended && told) process.exit(0); }, 100);`;

const trees: ChildProcess[] = [];
const treePids: number[] = [];
after(() => {
  for (const c of trees) c.stdin?.end();
  for (const pid of treePids) try { process.kill(pid, "SIGKILL"); } catch {}
});
/** A program's tree (program, a child with another command, the driver) that connects to `scope`; its item's argv is `argvOf(...)`. */
function connectTree(sock: string, scope: string, named?: { pids: Map<string, number>; name: string }, o: { mode?: "plain"; orphan?: boolean } = {}): Promise<{ child: ChildProcess; program: number; driver: number; status: number; body: string }> {
  const args = o.orphan ? ["-e", ORPHAN, DRIVER, sock, scope] : ["-e", PROGRAM, MIDDLE, DRIVER, sock, scope, ...(o.mode ? [o.mode] : [])];
  const child = spawn(NODE, args, { stdio: ["pipe", "pipe", "inherit"] });
  trees.push(child);
  // The service manager names the program (this child) before its driver connects.
  if (named) named.pids.set(named.name, child.pid!);
  const got: Record<string, any> = {};
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`no answer in 60 s: ${JSON.stringify(got)}`)), 60_000);
    createInterface({ input: child.stdout! }).on("line", (l) => {
      const line = JSON.parse(l);
      for (const k of ["program", "middle", "driver"]) if (typeof line[k] === "number") treePids.push(line[k]);
      Object.assign(got, line);
      if (got.status !== undefined && (o.orphan || got.program !== undefined)) { clearTimeout(t); resolve({ child, program: got.program, driver: got.driver, status: got.status, body: got.body }); }
    });
  });
}
const argvOf = (sock: string, scope: string, mode?: "plain") => [NODE, "-e", PROGRAM, MIDDLE, DRIVER, sock, scope, ...(mode ? [mode] : [])];
/** The program's item whose command is the tree's, and the query's pid of its unit: the program of the last tree. */
function bound(x: { dir: string }, name: string, o: { sign_in?: "seed" | "send" | "none"; unit?: string; mode?: "plain" } = {}) {
  const sock = join(x.dir, "cdp.sock"), p = prog(name, o);
  return { ...p, exe: NODE, argv: argvOf(sock, p.scope, o.mode) };
}
const query = (pids: Map<string, number>): NonNullable<NonNullable<ServiceOptions["programs"]>["query"]> => async (item) => ({ ok: true, pid: pids.get(item.name) ?? 0, id: item.unit ?? null });

test("a program connects through its child's child (another command): the check passes, its Chrome starts at the use, the upgrade gets 101, and its row counts the connection; the service itself gets rule 2's 403; a prog. scope with no item gets the no-list 503 with no row; no log line holds the item's command", { skip: linux, timeout: 120_000 }, async (t) => {
  const pids = new Map<string, number>();
  const x = await svc(t, { programs: { query: query(pids), ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  const row = () => (x.state.status() as any).programs.find((r: any) => r.scope === p.scope);
  assert.deepEqual(row(), { name: p.name, scope: p.scope, key: p.key, runs: null, connections: 0, last_admit: null, last_refusal: null, removing: false });
  // The service itself: the walk starts at its own pid.
  const own = await raw(x.url(p.scope));
  assert.deepEqual([own.status, own.body], [403, PROGRAM_TEXT.rule(p.name, 1, PROGRAM_WHY.notRunning(p.name))], "no pid yet: rule 1");
  assert.deepEqual([row().runs, row().last_refusal.reason], [false, "not_running"]);
  // The program's tree: the query names its program's pid once it runs.
  const start = Date.now();
  const r = await connectTree(join(x.dir, "cdp.sock"), p.scope, { pids, name: p.name });
  assert.deepEqual([r.status, r.body], [101, ""], "the upgrade");
  assert.ok(x.onProfile(x.profileOf(p.key)), "the program's Chrome started at the use");
  const after1 = row();
  assert.deepEqual([after1.runs, after1.connections, after1.last_refusal], [true, 1, null]);
  assert.ok(typeof after1.last_admit === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(after1.last_admit) && Date.parse(after1.last_admit) >= Math.floor(start / 1000) * 1000);
  const self = await raw(x.url(p.scope));
  assert.deepEqual([self.status, self.body], [403, PROGRAM_TEXT.rule(p.name, 2, PROGRAM_WHY.service)], "the service's own process");
  assert.equal(row().last_refusal.reason, "service");
  r.child.stdin!.end();
  await until(() => row().connections === 0, "the connection's close", 20_000);
  // A prog. scope with no item: the no-list 503 at once, with no check and no row.
  const none = await raw(x.url("prog.other"));
  assert.deepEqual([none.status, none.body], [503, NOT_READY.noList]);
  assert.deepEqual((x.state.status() as any).programs.map((r: any) => r.scope), [p.scope]);
  const progLines = x.logs.filter((l) => l.startsWith("programs:"));
  assert.ok(progLines.some((l) => l.includes("rule 2") && l.includes("service")), progLines.join("\n"));
  for (const l of x.logs) for (const a of [PROGRAM, DRIVER]) assert.ok(!l.includes(a.slice(0, 60)), `no command in the log: ${l}`);
  for (const l of progLines) assert.ok(!l.includes(NODE), `no exe in the programs' log: ${l}`);
});

test("the order after the check: a peer that passed gets the program's 503s in C12's order, each with its row's word: no repo profiles (no start), no list, the recording lease, starts_held, then the cap; a refusal before rule 1's query (a reserved unit) leaves runs as it was", { skip: linux, timeout: 180_000 }, async (t) => {
  const pids = new Map<string, number>();
  const x = await svc(t, { programs: { query: query(pids), ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker");
  x.watch(p.key);
  writeFileSync(join(x.dir, "lists", `${A}.json`), JSON.stringify({ allow: [], repo: "acme/web" }));
  const sock = join(x.dir, "cdp.sock");
  const row = () => (x.state.status() as any).programs.find((r: any) => r.scope === p.scope);
  const tryOnce = async () => { const r = await connectTree(sock, p.scope, { pids, name: p.name }); r.child.stdin!.end(); return [r.status, r.body]; };
  // The shared way: no repo profiles, and no start.
  await x.config();
  await x.sessions([], [p]);
  assert.deepEqual(await tryOnce(), [503, PROGRAM_TEXT.noProfiles]);
  assert.deepEqual([row().runs, row().last_refusal.reason, typeof row().last_admit], [true, "no_profiles", "string"], "the check passed first");
  assert.deepEqual(x.w.named("chromium"), [], "no Chrome starts");
  // No list: a list file of the key's name.
  await x.config({ max_profiles: 4 });
  writeFileSync(join(x.dir, "lists", `${p.key}.json`), JSON.stringify({ allow: [] }));
  await x.sessions([], [p]);
  assert.deepEqual(await tryOnce(), [503, NOT_READY.noList]);
  assert.equal(row().last_refusal.reason, "no_list");
  rmSync(join(x.dir, "lists", `${p.key}.json`));
  // The recording lease of a session.
  await x.sessions([item("a1", "acme/web")], [p]);
  assert.deepEqual(await x.state.handle({ t: "req", id: "l1", op: "set_lease", by: DAEMON, scope: "a1", until_ms: Date.now() + 60_000 } as any), { data: {} });
  const leased = await tryOnce();
  assert.ok(leased[0] === 503 && String(leased[1]).startsWith("The agent browser is held by another session's recording until"), JSON.stringify(leased));
  assert.equal(row().last_refusal.reason, "lease");
  assert.deepEqual(await x.state.handle({ t: "req", id: "l2", op: "set_lease", by: DAEMON, scope: null } as any), { data: {} });
  // starts_held: the gate holds the start of the program's Chrome.
  await x.config({ max_profiles: 4, starts_held: { gate: "battery", until_ms: null } });
  assert.deepEqual(await tryOnce(), [503, STARTS_HELD_TEXT.battery]);
  assert.equal(row().last_refusal.reason, "held");
  assert.equal(x.onProfile(x.profileOf(p.key)), undefined);
  // The cap: one profile, in use by a session's connection.
  await x.config({ max_profiles: 1 });
  const a1 = await CDPConnection.connect(x.url("a1"), 60_000);
  try {
    assert.deepEqual(await tryOnce(), [503, CAP_TEXT]);
    assert.equal(row().last_refusal.reason, "cap");
  } finally { await a1.close(); }
  // A reserved unit: the refusal comes before rule 1's query, so runs stays.
  await x.sessions([item("a1", "acme/web")], [{ ...p, unit: "agentwatch-extra.service" }]);
  assert.deepEqual(await tryOnce(), [403, PROGRAM_TEXT.reservedName(p.name, "agentwatch-extra.service")]);
  assert.deepEqual([row().runs, row().last_refusal.reason], [true, "reserved"]);
});

// ------------------------------------------------------------------ the seed and the send

test("the seed of a program's profile: seed_hosts takes a program's key; the first start's copy takes only the hosts of the entry that are the item's, and only with sign_in seed; send and none copy nothing (seed.json none); with no entry at the first start the profile has none for good", { skip: linux, timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  const s = prog("seeded", { hosts: ["example.com", "cdn.example.net"] }), b = prog("sender", { sign_in: "send" }), n = prog("nothing", { sign_in: "none" }), late = prog("late");
  for (const p of [s, b, n, late]) x.watch(p.key);
  const seeds = x.profiles!.seeds;
  const reads: [string, string[]][] = [];
  const read = seeds.read.bind(seeds);
  // A read with hosts at a first start would start the shared profile's Chrome for the copy: this test records it only.
  seeds.read = async (key, hosts, signal) => { reads.push([key, [...hosts]]); if (hosts.length === 0 || !seeds.first(key)) await read(key, hosts, signal); };
  await x.config({ max_profiles: 4, seed_hosts: { [s.key]: ["example.com", "other.example.org"], [b.key]: ["example.com"], [n.key]: ["example.com"] } });
  assert.deepEqual(x.profiles!.part.seedHostsOf(s.key), ["example.com", "other.example.org"], "a program's key is a key of seed_hosts");
  await x.sessions([], [s, b, n, late]);
  for (const p of [s, b, n, late]) assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null, p.name);
  assert.deepEqual(reads, [[s.key, ["example.com"]], [b.key, []], [n.key, []], [late.key, []]]);
  const seed = (key: string) => JSON.parse(readFileSync(join(x.w.paths.state, "profiles", key, "seed.json"), "utf8"));
  for (const p of [b, n, late]) assert.deepEqual([seed(p.key).state, seed(p.key).hosts], ["none", []], p.name);
  // A later entry moves no cookie into a profile whose first start found none.
  await x.config({ max_profiles: 4, seed_hosts: { [late.key]: ["example.com"] } });
  await x.profiles!.registry.has(late.key)!.stopFor("idle");
  assert.equal(await x.profiles!.registry.wake(late.key, { agent: true }), null);
  assert.deepEqual(reads.at(-1), [late.key, ["example.com"]]);
  assert.deepEqual(seed(late.key).state, "none", "none for good");
});

test("the send to a program's profile: only a key of an item of the last set_sessions with sign_in seed or send, and only a domain that an item's host covers; each other key gets its text, and the send goes on", { skip: linux, timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  const s = prog("seeded"), b = prog("sender", { sign_in: "send" }), n = prog("nothing", { sign_in: "none" }), o = prog("elsewhere", { hosts: ["app.example.com"] }), gone = prog("gone");
  for (const p of [s, b, n, o]) x.watch(p.key);
  const v = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8")).repoProfiles.imports.find((i: any) => i.req.id === "rpi1");
  const payload = v.req.payload;
  await x.config({ max_profiles: 4, seed_hosts: { [gone.key]: ["example.com"] } });
  await x.sessions([], [s, b, n, o]);
  const a = await x.state.handle({ t: "req", id: "i1", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload, profiles: [s.key, b.key, n.key, o.key, gone.key] } as any) as any;
  const items = a.data.profiles;
  assert.deepEqual(items.map((i: any) => [i.key, i.ok]), [[s.key, true], [b.key, true], [n.key, false], [o.key, false], [gone.key, false]]);
  assert.equal(items[2].error, `The sign-in for example.com was not sent: the program ${n.name} takes no sign-in.`);
  assert.equal(items[3].error, `The sign-in for example.com was not sent: the program ${o.name} does not use that site.`);
  assert.equal(items[4].error, "The sign-in for example.com was not sent: the agent browser has no profile of that name.", "a key of seed_hosts with no item");
  for (const p of [s, b]) assert.equal(x.shims.get(p.key)!.flatMap((sh) => sh.main).filter((q) => q.op === "import").length, 1, `${p.name}'s profile got the import`);
  assert.equal(x.onProfile(x.profileOf(n.key)), undefined, "no start for a refused key");
  const sendProfiles = await x.state.handle({ t: "req", id: "sp", op: "send_profiles", by: { kind: "daemon", user: "ann", via: "daemon" }, domain: "example.com" } as any) as any;
  assert.ok(!sendProfiles.data.profiles.some((k: string) => k.startsWith("prog-")), "send_profiles gives no program's key");
});

test("a program's profile keeps its sign-ins on disk through the real service: after a send's import its receiver gets session_cookies_read with the service's ends and session_cookies_set with today's end for the item's hosts only, none of the box; program-hosts.json (0600) holds the hosts; a set_sessions with fewer hosts sends cookies_remove with keep at the next start", { skip: linux, timeout: 120_000 }, async (t) => {
  const x = await svc(t, { features: ["scopes", RECEIVER_REPO_SCOPES, "session_cookies", "cookies_keep"] });
  const b = prog("sender", { sign_in: "send", hosts: ["example.com", "example.net"] });
  x.watch(b.key);
  const v = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8")).repoProfiles.imports.find((i: any) => i.req.id === "rpi1");
  await x.config({ max_profiles: 4 });
  await x.sessions([], [b]);
  const a = await x.state.handle({ t: "req", id: "i1", op: "import", by: { kind: "operator", user: "ann", via: "send" }, payload: v.req.payload, profiles: [b.key] } as any) as any;
  assert.deepEqual(a.data.profiles.map((i: any) => [i.key, i.ok]), [[b.key, true]]);
  const main = () => x.shims.get(b.key)!.flatMap((sh) => sh.main);
  // The write after the import's answer, then the stop's read and write: the send's start had no use, so release stopped it.
  assert.deepEqual(main().map((q) => q.op), ["set_scopes", "import", "session_cookies_read", "session_cookies_set", "session_cookies_read", "session_cookies_set"]);
  const kept = main().filter((q) => q.op === "session_cookies_set");
  const ends = [keepEnd(Date.now() - 60_000), keepEnd(Date.now())];
  for (const q of kept) {
    assert.deepEqual(q.cookies.map((c: any) => c.name), ["made-up-shim-sid"], "only the item's hosts, none of the box");
    assert.ok(ends.includes(q.expires), `today's end: ${q.expires}`);
  }
  for (const q of main().filter((q) => q.op === "session_cookies_read")) assert.ok(Array.isArray(q.ends) && q.ends.length === 31 && ends.includes(q.ends[0]), "the read asks for the service's ends");
  const file = join(x.w.paths.state, "profiles", b.key, "program-hosts.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hosts: ["example.com", "example.net"] });
  // The send's start stopped again; the item loses example.net, and the next start removes its cookies.
  await until(() => !x.onProfile(x.profileOf(b.key)));
  await x.sessions([], [{ ...b, hosts: ["example.com"] }]);
  assert.equal(await x.profiles!.registry.wake(b.key, { agent: true }), null);
  assert.deepEqual(main().filter((q) => q.op === "cookies_remove").map((q) => [q.hosts, q.keep]), [[["example.net"], ["example.com"]]]);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hosts: ["example.com"] });
  assert.ok(!x.logs.some((l) => SHIM_SESSION.some((c) => l.includes(c.name) || l.includes(c.value))), "no log line holds a cookie's name or value");
});

// ------------------------------------------------------------------ the removal

const OPERATOR = { kind: "operator", user: "ann", via: "web" };
const remove = (x: { state: { handle: (r: any) => any } }, key: string) => x.state.handle({ t: "req", id: "rm", op: "program_remove", by: OPERATOR, program: key });
const recordOf = (x: { w: World }) => join(x.w.paths.state, "programs-removing.json");

test("program_remove: refused while an item has the key; after the snapshot that leaves it out, the Chrome stops, the folder goes, the key leaves the record (0600) and the answer comes after that; the profile's row goes", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null);
  const dir = join(x.w.paths.state, "profiles", p.key);
  assert.ok(existsSync(dir));
  assert.deepEqual(await remove(x, p.key), { error: "this program is still in set_sessions" });
  assert.ok(existsSync(dir) && x.onProfile(x.profileOf(p.key)), "nothing changed");
  await x.sessions([], []);
  assert.deepEqual(await remove(x, p.key), { data: {} });
  assert.ok(!existsSync(dir), "the folder is gone at the answer");
  assert.equal(x.onProfile(x.profileOf(p.key)), undefined);
  assert.deepEqual(JSON.parse(readFileSync(recordOf(x), "utf8")), { keys: [] });
  assert.equal(statSync(recordOf(x)).mode & 0o777, 0o600);
  assert.ok(!(x.state.status() as any).profiles.some((r: any) => r.key === p.key), "no row of the removed profile");
  assert.deepEqual(await remove(x, programKey("never")), { data: {} }, "a key with no folder");
});

test("a failed delete keeps the key in the record: the answer names it, the row says removing, operator_text names it, the program gets no profile and its connection the removal's 503; each set_sessions that names the key and each start of the service try again", { skip: linux || process.getuid?.() === 0, timeout: 120_000 }, async (t) => {
  const pids = new Map<string, number>();
  const x = await svc(t, { programs: { query: query(pids), ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), null);
  const dir = join(x.w.paths.state, "profiles", p.key), locked = join(dir, "locked");
  mkdirSync(locked);
  writeFileSync(join(locked, "f"), "x");
  chmodSync(locked, 0o500);
  t.after(() => { try { chmodSync(locked, 0o700); } catch {} });
  await x.sessions([], []);
  const a = await remove(x, p.key);
  assert.deepEqual(a, { error: REMOVE_TEXT.left(p.key, "EACCES") });
  assert.deepEqual(JSON.parse(readFileSync(recordOf(x), "utf8")), { keys: [p.key] });
  await x.sessions([], [p]);
  const st = x.state.status() as any;
  assert.equal(st.programs[0].removing, true);
  assert.ok(st.operator_text.includes(PROGRAM_SENTENCE.removing(p.key, "EACCES")), st.operator_text);
  assert.equal(x.profiles!.registry.has(p.key), null, "no profile while the key is in the record");
  const r = await connectTree(join(x.dir, "cdp.sock"), p.scope, { pids, name: p.name });
  r.child.stdin!.end();
  assert.deepEqual([r.status, r.body], [503, PROGRAM_TEXT.removing(p.name)]);
  assert.equal((x.state.status() as any).programs[0].last_refusal.reason, "removing");
  // The next set_sessions that names the key tries the delete again, after its answer.
  chmodSync(locked, 0o700);
  assert.deepEqual(await x.sessions([], [p]), { data: {} });
  await until(() => !existsSync(dir), "the delete after the answer", 20_000);
  await until(() => (x.state.status() as any).programs[0].removing === false, "the key leaves the record", 20_000);
  assert.ok(x.profiles!.registry.has(p.key), "the item has its profile again");
  assert.ok(!(x.state.status() as any).operator_text.includes("is not all deleted"));
});

test("the service's start deletes each key of the record again; a record that cannot be written refuses the removal and changes nothing", { skip: linux, timeout: 60_000 }, async (t) => {
  const key = programKey("left-over");
  const x = await svc(t, { before: (w) => {
    mkdirSync(join(w.paths.state, "profiles", key, "profile"), { recursive: true, mode: 0o700 });
    chmodSync(join(w.paths.state, "profiles"), 0o700);
    writeFileSync(join(w.paths.state, "programs-removing.json"), JSON.stringify({ keys: [key] }), { mode: 0o600 });
  } });
  assert.ok(!existsSync(join(x.w.paths.state, "profiles", key)), "the start deleted it");
  assert.deepEqual(JSON.parse(readFileSync(recordOf(x), "utf8")), { keys: [] });
  // A record that cannot be written: a folder in its place.
  const p = prog("mj-worker");
  mkdirSync(join(x.w.paths.state, "profiles", p.key), { recursive: true, mode: 0o700 });
  rmSync(recordOf(x));
  mkdirSync(join(recordOf(x), "in-the-way"), { recursive: true });
  const a = await remove(x, p.key) as any;
  assert.match(a.error, new RegExp(`^The profile ${p.key} of the program was not removed: E[A-Z]+\\.$`));
  assert.ok(existsSync(join(x.w.paths.state, "profiles", p.key)), "nothing changed");
});

// ------------------------------------------------------------------ the status's rows and the endpoint

test("the endpoint of a program's scope: its URL on the agent door, the same while the program does not run and at each read, for the scope of an item of the last set_sessions only (no such session for another case, a scope with no item and an item that left)", { skip: linux, timeout: 60_000 }, async (t) => {
  const x = await svc(t);
  const p = prog("mj-worker");
  const endpoint = (scope: string) => x.state.handle({ t: "req", id: "ep", op: "endpoint", by: DAEMON, scope } as any);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  const url = `ws+unix://${join(x.dir, "cdp.sock")}:/devtools/browser/${p.scope}`;
  assert.deepEqual(await endpoint(p.scope), { data: { url } }, "no Chrome runs");
  assert.deepEqual(await endpoint(p.scope), { data: { url } }, "the same URL again");
  assert.equal(x.w.named("chromium").length, 0, "the read starts nothing");
  for (const other of ["Prog.mj-worker", "prog.other"]) assert.deepEqual(await endpoint(other), { error: "no such session" }, other);
  await x.sessions([], []);
  assert.deepEqual(await endpoint(p.scope), { error: "no such session" }, "the item left");
});

test("the rows of status: one for each item in the items' order, with no URL, path or command; connections counts the open connections; a failed query is cannot_read, another command is command_changed, and control off after the check is not_ready", { skip: linux, timeout: 120_000 }, async (t) => {
  const pids = new Map<string, number>();
  let fail = false;
  const q = query(pids);
  const x = await svc(t, { programs: { query: async (item) => (fail ? { ok: false, why: "the service manager's query failed" } : q(item)), ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker"), other = prog("other-one");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [other, p]);
  const sock = join(x.dir, "cdp.sock");
  const rows = () => (x.state.status() as any).programs;
  assert.deepEqual(rows().map((r: any) => r.name), [other.name, p.name], "the items' order");
  for (const r of rows()) assert.deepEqual(Object.keys(r), ["name", "scope", "key", "runs", "connections", "last_admit", "last_refusal", "removing"]);
  const one = await connectTree(sock, p.scope, { pids, name: p.name });
  const two = await connectTree(sock, p.scope, { pids, name: p.name });
  assert.deepEqual([one.status, two.status], [101, 101]);
  assert.equal(rows()[1].connections, 2);
  one.child.stdin!.end();
  await until(() => rows()[1].connections === 1, "one connection closed", 20_000);
  two.child.stdin!.end();
  await until(() => rows()[1].connections === 0, "both closed", 20_000);
  fail = true;
  const f = await connectTree(sock, p.scope);
  f.child.stdin!.end();
  assert.deepEqual([f.status, f.body], [403, PROGRAM_TEXT.cannotRead(p.name, "the service manager's query failed")]);
  assert.deepEqual([rows()[1].last_refusal.reason, rows()[1].runs], ["cannot_read", true], "a failed query leaves runs as it was");
  fail = false;
  await x.sessions([], [other, { ...p, argv: [...p.argv, "--more"] }]);
  const c = await connectTree(sock, p.scope, { pids, name: p.name });
  c.child.stdin!.end();
  assert.deepEqual([c.status, c.body], [403, PROGRAM_TEXT.rule(p.name, 3, PROGRAM_WHY.argv)]);
  assert.equal(rows()[1].last_refusal.reason, "command_changed");
  await x.sessions([], [other, p]);
  await x.config({ max_profiles: 4, control: false });
  const off = await connectTree(sock, p.scope, { pids, name: p.name });
  off.child.stdin!.end();
  assert.equal(off.status, 503);
  assert.equal(rows()[1].last_refusal.reason, "not_ready");
  const text = JSON.stringify(rows());
  for (const s of [NODE, sock, "ws+unix", "/devtools/"]) assert.ok(!text.includes(s), `no ${s} in a row`);
});

// ------------------------------------------------------------------ the review's round: the item at the check's end, the real accept path

test("rule 4's item through the agent door: a set_sessions that changes the item while the check's query waits refuses the peer with rule 4's item text (changed), and no Chrome starts", { skip: linux, timeout: 120_000 }, async (t) => {
  const pids = new Map<string, number>();
  const q = query(pids);
  let hold: Promise<void> | null = null;
  const x = await svc(t, { programs: { query: async (item) => { if (hold) { const h = hold; hold = null; await h; } return q(item); }, ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  let release!: () => void;
  hold = new Promise((r) => { release = r; });
  const tree = connectTree(join(x.dir, "cdp.sock"), p.scope, { pids, name: p.name });
  await until(() => hold === null, "the check's query waits", 20_000);
  await x.sessions([], [{ ...p, argv: [...p.argv, "--new"] }]);
  release();
  const r = await tree;
  r.child.stdin!.end();
  assert.deepEqual([r.status, r.body], [403, PROGRAM_TEXT.rule(p.name, 4, PROGRAM_WHY.item)]);
  const row = (x.state.status() as any).programs[0];
  assert.deepEqual([row.last_refusal.reason, row.last_admit], ["changed", null]);
  assert.deepEqual(x.w.named("chromium"), [], "no Chrome starts");
});

/** A plain GET of the agent door's `path` from this process (the service itself): its status and body. */
function plainGet(sock: string, path: string): Promise<[number, string]> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath: sock, path, method: "GET" }, (res) => { let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => resolve([res.statusCode!, b])); });
    req.on("error", reject);
    req.end();
  });
}

test("the real accept path refuses each peer with its text and its word, and starts no Chrome: a stranger of this user outside the tree, a changed command, a unit whose Id (a fake systemctl's) is reserved, a plain request (the program's after its check, and the service's own), and the remote shape of a prog. scope", { skip: linux, timeout: 180_000 }, async (t) => {
  const pids = new Map<string, number>();
  const q = query(pids);
  const dir = tempDir("programs-systemctl-");
  const systemctl = join(dir, "systemctl");
  writeFileSync(systemctl, "#!/bin/sh\nprintf 'Id=agent-browser.service\\nMainPID=4242\\n'\n");
  chmodSync(systemctl, 0o700);
  const x = await svc(t, { programs: { query: (item) => (item.name === "aliased" ? systemdProgramQuery(item.unit!, { systemctl }) : q(item)), ownPids: async () => [0, 0] } });
  const sock = join(x.dir, "cdp.sock");
  const p = bound(x, "mj-worker"), changed = bound(x, "changed"), aliased = bound(x, "aliased"), plain = bound(x, "plainer", { mode: "plain" });
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p, { ...changed, argv: [...changed.argv, "--more"] }, aliased, plain]);
  const word = (scope: string) => (x.state.status() as any).programs.find((r: any) => r.scope === scope).last_refusal?.reason ?? null;
  const once = async (scope: string, name?: string, o: { mode?: "plain"; orphan?: boolean } = {}) => {
    const r = await connectTree(sock, scope, name ? { pids, name } : undefined, o);
    r.child.stdin!.end();
    return [r.status, r.body];
  };
  // The program of p runs (its tree's program), and a stranger outside every tree connects.
  const holder = await connectTree(sock, "prog.nothing", { pids, name: p.name });
  assert.deepEqual([holder.status, holder.body], [503, NOT_READY.noList], "a prog. scope with no item");
  assert.deepEqual(await once(p.scope, undefined, { orphan: true }), [403, PROGRAM_TEXT.rule(p.name, 2, PROGRAM_WHY.notInTree)]);
  assert.equal(word(p.scope), "not_in_tree");
  holder.child.stdin!.end();
  assert.deepEqual(await once(changed.scope, changed.name), [403, PROGRAM_TEXT.rule(changed.name, 3, PROGRAM_WHY.argv)]);
  assert.equal(word(changed.scope), "command_changed");
  assert.deepEqual(await once(aliased.scope, aliased.name), [403, PROGRAM_TEXT.reservedName(aliased.name, "agent-browser.service")]);
  assert.equal(word(aliased.scope), "reserved");
  // A plain request: the program's passes the check, then gets the relay's answer (no start at a use); the service's own fails rule 2.
  // The program's tree stays up through the service's own request: once it ends, rule 1 fails first (its pid's start time).
  const pt = await connectTree(sock, plain.scope, { pids, name: plain.name }, { mode: "plain" });
  assert.deepEqual([pt.status, pt.body], [503, NOT_READY.link]);
  assert.equal(word(plain.scope), "not_ready");
  assert.equal(typeof (x.state.status() as any).programs.find((r: any) => r.scope === plain.scope).last_admit, "string", "the check passed");
  assert.deepEqual(await plainGet(sock, `/devtools/browser/${plain.scope}`), [403, PROGRAM_TEXT.rule(plain.name, 2, PROGRAM_WHY.service)]);
  assert.equal(word(plain.scope), "service");
  pt.child.stdin!.end();
  // The remote shape: C11's step 3 gives the remote scope's 403 before the program's steps, so no check runs.
  assert.deepEqual(await once(`${p.scope}/s1`, p.name), [403, REMOTE_ONLY_MCP]);
  assert.equal(word(p.scope), "not_in_tree", "no check of the program ran");
  assert.deepEqual(x.w.named("chromium"), [], "no Chrome starts");
});

test("the carrier of the remote MCP path gets C11's step 2 answers for a prog. scope (the session's 403 with its pid, the remote scope's 403 for the remote shape), with no check of the program and no Chrome", { skip: linux, timeout: 120_000 }, async (t) => {
  const dir = tempDir("programs-carrier-");
  const commandFile = join(dir, "gateway-command.json");
  const gw = { pid: 0 };
  const x = await svc(t, { programs: { query: async () => ({ ok: true, pid: 0, id: null }), ownPids: async () => [0, 0] },
    extra: { mcp: { listen: { port: 0 } }, gateway: { mainPid: async () => gw.pid, commandFile } } });
  assert.ok(x.logs.some((l) => l.includes("the agent door has the carrier rule of the remote MCP path")), x.logs.filter((l) => l.includes("carrier")).join("\n"));
  const p = prog("mj-worker");
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p]);
  const sock = join(x.dir, "cdp.sock");
  const asGateway = (scope: string): Promise<[number, string, number]> => {
    writeFileSync(commandFile, JSON.stringify({ v: 1, interpreter: NODE, args: ["-e", DRIVER, sock, scope] }), { mode: 0o600 });
    const child = spawn(NODE, ["-e", DRIVER, sock, scope], { stdio: ["pipe", "pipe", "inherit"] });
    trees.push(child);
    gw.pid = child.pid!;
    treePids.push(child.pid!);
    return new Promise((resolve) => createInterface({ input: child.stdout! }).once("line", (l) => { const o = JSON.parse(l); child.stdin!.end(); resolve([o.status, o.body, child.pid!]); }));
  };
  const [status, body, pid] = await asGateway(p.scope);
  assert.deepEqual([status, body], [403, sessionRefusal(pid)]);
  const remote = await asGateway(`${p.scope}/s1`);
  assert.deepEqual([remote[0], remote[1]], [403, REMOTE_ONLY_MCP]);
  assert.equal((x.state.status() as any).programs[0].last_refusal, null, "no check of the program ran");
  assert.deepEqual(x.w.named("chromium"), [], "no Chrome starts");
});

// ------------------------------------------------------------------ the bound of the checks

/**
 * A stranger: on the test's command socket (not stdin: a double fork's parent exits, and Node then closes the pipe of its
 * stdin) "open <n>" opens n upgrades of the scope and "close <i>" closes the i-th; it prints each answer with its index.
 */
const FLOOD = `const [sock, scope, cmd] = process.argv.slice(1); const net = require("node:net"); const socks = [];
const open = () => { const i = socks.length, s = net.connect(sock); socks.push(s); let buf = "", told = false;
  s.on("connect", () => s.write("GET /devtools/browser/" + scope + " HTTP/1.1\\r\\nHost: x\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n"));
  s.on("data", (d) => { buf += d; const j = buf.indexOf("\\r\\n\\r\\n"); if (told || j < 0) return; const head = buf.slice(0, j), len = /Content-Length: (\\d+)/i.exec(head), body = buf.slice(j + 4);
    if (len && Buffer.byteLength(body) < Number(len[1])) return; told = true; console.log(JSON.stringify({ i, status: Number(head.split(" ")[1]), body })); });
  s.on("error", () => {}); };
console.log(JSON.stringify({ stranger: process.pid }));
require("node:readline").createInterface({ input: net.connect(cmd).on("error", () => process.exit(0)) }).on("line", (l) => { const [verb, n] = l.split(" "); if (verb === "open") for (let k = 0; k < Number(n); k++) open(); else if (verb === "close") socks[Number(n)].destroy(); }).on("close", () => process.exit(0));`;

test("the bound of the checks through the agent door: a stranger's flood of 20 connections to a program's scope runs one service manager query at a time (a fake systemctl's calls in flight), 8 wait and the rest get the busy 503 at once with the word busy; a waiting connection that closes leaves the queue; another program's scope is not held; the program's own connection right after the flood is admitted", { skip: linux, timeout: 180_000 }, async (t) => {
  const pids = new Map<string, number>();
  const dir = tempDir("programs-flood-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const systemctl = join(dir, "systemctl"), mainPid = join(dir, "main-pid");
  writeFileSync(systemctl, `#!/bin/sh\nprintf 'Id=%s\\nMainPID=%s\\n' "$6" "$(cat '${mainPid}')"\n`);
  chmodSync(systemctl, 0o700);
  let inFlight = 0, most = 0, calls = 0;
  let hold: Promise<void> | null = null;
  const others = query(pids);
  const x = await svc(t, { programs: { query: async (item) => {
    if (item.name !== "mj-worker") return others(item);
    calls++; inFlight++; most = Math.max(most, inFlight);
    try {
      if (hold) await hold;
      writeFileSync(mainPid, String(pids.get(item.name) ?? 0));
      return await systemdProgramQuery(item.unit!, { systemctl });
    } finally { inFlight--; }
  }, ownPids: async () => [0, 0] } });
  const p = bound(x, "mj-worker"), other = prog("other-one");
  x.watch(p.key);
  await x.config({ max_profiles: 4 });
  await x.sessions([], [p, other]);
  const sock = join(x.dir, "cdp.sock");
  const row = () => (x.state.status() as any).programs.find((r: any) => r.scope === p.scope);
  // The program runs and holds a connection.
  const first = await connectTree(sock, p.scope, { pids, name: p.name });
  assert.deepEqual([first.status, first.body], [101, ""]);
  const before = calls;
  // The stranger (a double fork, outside the program's tree): its first connection's query waits, then 19 more come.
  let release!: () => void;
  hold = new Promise((r) => { release = r; });
  const answers = new Map<number, { status: number; body: string }>();
  const commands = createServer();
  const commanded = new Promise<Socket>((r) => commands.once("connection", r));
  await new Promise<void>((r) => commands.listen(join(dir, "cmd.sock"), r));
  t.after(() => { commands.close(); });
  const flood = spawn(NODE, ["-e", ORPHAN, FLOOD, sock, p.scope, join(dir, "cmd.sock")], { stdio: ["pipe", "pipe", "inherit"] });
  trees.push(flood);
  createInterface({ input: flood.stdout! }).on("line", (l) => {
    const o = JSON.parse(l);
    if (typeof o.stranger === "number") treePids.push(o.stranger); else answers.set(o.i, { status: o.status, body: o.body });
  });
  const command = await commanded;
  const send = (line: string) => command.write(`${line}\n`);
  send("open 1");
  await until(() => inFlight === 1, "the first check's query", 20_000);
  send("open 19");
  await until(() => answers.size >= 11, "the busy answers", 20_000);
  const busy = { status: 503, body: PROGRAM_TEXT.busy(p.name) };
  assert.deepEqual([...answers.values()], Array.from({ length: 11 }, () => busy), "11 busy answers at once");
  assert.deepEqual([calls - before, inFlight], [1, 1], "one query, which waits");
  assert.deepEqual([row().last_refusal.reason, row().runs], ["busy", true]);
  // Another program's scope: its check runs while the first scope's check waits.
  const o = await raw(x.url(other.scope));
  assert.deepEqual([o.status, o.body], [403, PROGRAM_TEXT.rule(other.name, 1, PROGRAM_WHY.notRunning(other.name))]);
  assert.deepEqual([answers.size, inFlight], [11, 1], "8 still wait");
  // A waiting connection closes: its place goes to a new connection, which waits too.
  const gone = Array.from({ length: 20 }, (_, i) => i).find((i) => i !== 0 && !answers.has(i))!;
  send(`close ${gone}`);
  await new Promise((r) => setTimeout(r, 300));
  send("open 1");
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!answers.has(20), "the new connection waits: no busy 503");
  release();
  await until(() => answers.size === 20, "each answer", 60_000);
  const refused = { status: 403, body: PROGRAM_TEXT.rule(p.name, 2, PROGRAM_WHY.notInTree) };
  const late = [...answers].filter(([, a]) => a.status !== 503).map(([i, a]) => [i, a]);
  assert.equal(late.length, 9, JSON.stringify(late));
  for (const [i, a] of late) assert.deepEqual(a, refused, `the check of ${i}`);
  assert.ok(!answers.has(gone) && answers.has(20), "no answer for the one that left");
  assert.deepEqual([calls - before, most], [9, 1], "9 queries, one at a time");
  assert.equal(row().last_refusal.reason, "not_in_tree");
  // The program's own connection right after the flood.
  const second = await connectTree(sock, p.scope, { pids, name: p.name });
  assert.deepEqual([second.status, second.body], [101, ""]);
  assert.equal(row().last_refusal, null);
  command.end();
  first.child.stdin!.end();
  second.child.stdin!.end();
});
