// The programs through the real service (C12, "The programs" and "Who connects to a program's scope"; C11, "A
// program's scope"): the service on the fake unit world of the repo profiles' tests, with a host that gives each fake
// profile Chrome a shim on its own link (link-<key>.sock), each shim with a fake receiver behind it. No real Chrome or
// Xvfb runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import { startService } from "../src/service/service.ts";
import { RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { CAP_PROGRAMS_TEXT } from "../src/service/profiles/registry.ts";
import { REPO_PROFILES_FEATURE } from "../src/service/control.ts";
import { programKey, PROGRAMS_FEATURE } from "../src/service/programs/item.ts";
import { PROGRAM_SENTENCE } from "../src/service/programs/texts.ts";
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
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data: q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "import" ? { cookies_set: 1 } : {} })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr, main, scopes: () => main.filter((q) => q.op === "set_scopes") };
}
type Shim = ReturnType<typeof shimOn>;

export type SvcOptions = { repoScopes?: boolean; features?: string[]; before?: (w: World, dir: string) => void };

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
    assert.equal(await x.profiles!.registry.wake(p.key, { agent: true }), CAP_PROGRAMS_TEXT);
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
