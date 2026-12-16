// The send to several repo profiles, its receivers by the grants, the seed and the removal of the shared profile through
// the real service (C12, the repo profiles: the send, the receivers of a send, the seed, the removal of the shared
// profile; the per-repo profiles plan, task 5): the service on the fake unit world, with a host that gives each fake
// Chrome a shim on its own link and a fake receiver behind it. No real Chrome or Xvfb runs; every cookie, sign-in and
// value is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { checkRequest, type Req } from "../src/service/control.ts";
import { startService, type ServiceOptions } from "../src/service/service.ts";
import { keepEnd, RECEIVER_REPO_SCOPES } from "../src/service/profiles/part.ts";
import { REMOVE_TEXT, sweepRemovedShared } from "../src/service/profiles/wiring.ts";
import { manifestPath } from "../src/service/link/manifest.ts";
import { KDF } from "../src/service/signins/seal.ts";
import { TEXT } from "../src/service/signins/store.ts";
import { HISTORY_FILE } from "../src/service/unit/unit.ts";
import type { PeerReader } from "../src/relay/peer.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { FakeReceiver, until } from "./fake-bridge.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { paneSeal } from "./sign-in-seal.ts";
import { tempDir } from "./temp-dirs.ts";

const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const V = control.repoProfiles;
const PANE_SECRET = Buffer.from(control.paneSeal.pane_secret_hex, "hex");
const [USER, PASS, PASSPHRASE] = control.signInScan.canaries as string[];
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const OP = { kind: "operator", user: "ann", via: "web" };
const SHIM_PID = 4242;
const CONFIG = { t: "req", id: "cfg", op: "config", by: { kind: "daemon", user: "ann", via: "config" }, enabled: true, control: true, chrome_bin: "/usr/bin/chromium", chrome_args: [] };
const ACTIVE: UnitState = { active: "active", sub: "running", mainPid: process.pid };
const KEYS = ["owner.repo", "other.tool", "no-repo", "jobs"];
const SHARED_COOKIES = [
  { name: "sid", value: "made-up-sid", domain: "example.com", path: "/", secure: true, httpOnly: true, session: true, sameSite: "Lax" },
  { name: "dom", value: "made-up-dom", domain: ".example.com", path: "/", secure: true, httpOnly: false, session: false, expires: 2_000_000_000, sameSite: "None" },
  { name: "elsewhere", value: "made-up-else", domain: "other.example.org", path: "/", secure: true, httpOnly: true, session: true },
];

const startOf = (pid: number | "self") => {
  const st = readFileSync(`/proc/${pid}/stat`, "latin1");
  return Number(st.slice(st.lastIndexOf(")") + 2).split(" ")[19]);
};
const me = () => [{ pid: process.pid, start: startOf("self") }];
const GONE = [{ pid: 999_999, start: 1 }];
const item = (scope: string, repo: string | null, roots = me()) => ({ scope, repo, roots, cgroup: null, lifetime_id: null, mcp_token: null });

/** C4's import counts of a payload, as a receiver would answer them, with `errors`. */
const counts = (state: any, errors: string[]) => ({
  cookies_removed: 0, cookies_set: state.cookies.length, tabs_closed: 0, local: Object.keys(state.storage.local).length, session: Object.keys(state.storage.session).length,
  idb_databases: 0, idb_records: 0, cache_entries: 0, errors: [...errors],
});

/** A shim on `path` for a fake Chrome: its hello with `features`, a fake receiver behind its bridge, and the main ops answered. */
function shimOn(path: string, features: string[], importErrors: () => string[], answer: (q: any) => any = () => undefined) {
  const fr = new FakeReceiver();
  fr.waitRule = true;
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
      const data = q.op === "set_scopes" ? { rules: 1, closed: 0, refused: 0 } : q.op === "import" ? counts(q.state, importErrors()) : answer(q) ?? {};
      if (!s.destroyed) s.write(`${JSON.stringify({ t: "res", id: q.id, ok: true, data })}\n`);
    }
  });
  fr.input.on("data", (d) => { if (!s.destroyed) s.write(d); });
  s.once("connect", () => s.write(`${JSON.stringify({ t: "hello", v: 2, version: "0.3.19", channels: ["main", "bridge"], features })}\n`));
  return { s, fr, main, ops: () => main.map((q) => q.op), imports: () => main.filter((q) => q.op === "import") };
}
type Shim = ReturnType<typeof shimOn>;

async function svc(t: { after: (f: () => Promise<void> | void) => void }, o: { repoScopes?: boolean; signIns?: boolean; mainFetch?: boolean; importErrors?: string[]; jobs?: boolean; cookieGuard?: ServiceOptions["cookieGuard"]; onShim?: (key: string, sh: Shim) => void;
  profileFeatures?: string[]; mainFeatures?: string[]; answer?: (q: any) => any } = {}) {
  const w = new World();
  const dir = tempDir("repo-profiles-import-");
  mkdirSync(join(dir, "lists"));
  const tools = new FakeTools();
  const logs: string[] = [];
  const peerOf = { parent: 0 };
  const peerReader: PeerReader = {
    form: "stat", peer: () => ({ pid: SHIM_PID, uid: w.uid, pidfd: null, start: 77 }),
    proc: (pid) => (pid === SHIM_PID ? { ppid: peerOf.parent, start: 77, state: "S" } : w.procs.stat(pid)),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
  const seams = { spawn: (a: string[], e: Record<string, string>) => w.spawn(a, e), kill: (p: number, sig: NodeJS.Signals) => w.kill(p, sig), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) };
  const errors = { list: o.importErrors ?? [] };
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: (l) => logs.push(l), mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => ACTIVE, tools, procs: w.procs, part: { unit: w.deps(tools, { displays: { first: 173, last: 178 } }), firstCheckMs: 3_600_000, usePollMs: 5, watchMs: 20 } },
    link: { socket: join(dir, "link.sock"), pidfds: { failed: "none" }, xdotool: null, peer: async () => ({ ok: true as const, pid: SHIM_PID }) },
    blanket: { chrome: seams, addressCheck: async () => null, peerReader },
    profiles: { repoScopes: o.repoScopes ?? true, chrome: seams, peerReader, addressCheck: async () => null },
    ...(o.signIns ? { signIns: { protections: () => null, paneSecret: PANE_SECRET, kdfN: KDF.minN } as ServiceOptions["signIns"] } : {}),
    ...(o.jobs ? { triggeredJobs: { timeMachine: null, autoStart: false } } : {}),
    ...(o.cookieGuard ? { cookieGuard: o.cookieGuard } : {}),
  });
  const profileOf = (key: string) => join(w.paths.state, "profiles", key, "profile");
  const onProfile = (profile: string) => w.named("chromium").find((p) => p.argv.includes(`--user-data-dir=${profile}`));
  const shims = new Map<string, Shim[]>();
  const pids = new Map<string, number>();
  /** At each new Chrome on the shared profile: its native host manifest was in place. */
  const mainManifest: boolean[] = [];
  const watched = () => [["main", w.paths.profile, join(dir, "link.sock")], ...KEYS.map((k) => [k, profileOf(k), join(dir, `link-${k}.sock`)])];
  const host = setInterval(() => {
    for (const [key, profile, sock] of watched()) {
      const c = onProfile(profile), had = pids.get(key) ?? 0, list = shims.get(key) ?? [];
      if (c && c.pid !== had) {
        pids.set(key, c.pid);
        if (key !== "main") peerOf.parent = c.pid;
        else mainManifest.push(existsSync(manifestPath(w.paths.profile)));
        list.at(-1)?.s.destroy();
        const sh = shimOn(sock, key === "main" ? ["scopes", ...(o.mainFetch ? ["fetch"] : []), ...(o.mainFeatures ?? [])] : o.profileFeatures ?? ["scopes", RECEIVER_REPO_SCOPES], () => errors.list, o.answer);
        if (key === "main") {
          // The copy's read: a fetch window of the service's own, its tab, and Storage.getCookies of the shared profile.
          sh.fr.op = ({ op, args }) => {
            if (op === "windows.create" && args[2] === "fetch") return { id: 60, state: "normal", focused: false, incognito: true, tabs: [{ id: 61, windowId: 60, incognito: true }] };
            if (op === "debugger.attach" && args[0] === 61) return { already: false };
            if (op === "debugger.sendCommand" && args[1] === "Storage.getCookies") return { cookies: SHARED_COOKIES };
            return undefined;
          };
        }
        if (key !== "main") o.onShim?.(key, sh);
        list.push(sh);
        shims.set(key, list);
      } else if (!c && had !== 0) { pids.set(key, 0); list.at(-1)?.s.destroy(); }
    }
  }, 5);
  const events: Record<string, any>[] = [];
  s.state.attach((ev) => { events.push(ev); });
  t.after(async () => { clearInterval(host); for (const l of shims.values()) for (const x of l) x.s.destroy(); await s.stop(); w.close(); });
  const config = async (extra: Record<string, unknown> = {}) => { await s.state.handle({ ...CONFIG, ...extra } as any); await s.profiles?.part.settled(); };
  const sessions = async (items: any[]) => { await s.state.handle({ t: "req", id: "s", op: "set_sessions", by: DAEMON, sessions: items, remote: [], box: { hosts: ["box.example"], cookie_names: [] } } as any); };
  let n = 0;
  const ask = (op: string, fields: Record<string, unknown> = {}, by: Record<string, string> = OP) => s.state.handle({ t: "req", id: `q${++n}`, op, by, ...fields } as Req) as Promise<any>;
  return Object.assign(s, { w, dir, logs, shims, events, errors, mainManifest, onProfile, profileOf, config, sessions, ask, url: (scope: string) => `ws+unix://${join(dir, "cdp.sock")}:/devtools/browser/${scope}`, shim: (key: string) => shims.get(key)?.at(-1) });
}

/**
 * A program of another session: a child that connects to `url` and holds the connection (one process is in one session
 * only, so a second scope's client is a child, whose pid is that session's root). It stops in the test's finally.
 */
async function client(url: () => string): Promise<{ child: ChildProcess; root: { pid: number; start: number }[]; connect(): Promise<void> }> {
  const cdp = new URL("../src/cdp.ts", import.meta.url).pathname;
  const code = `import { CDPConnection } from ${JSON.stringify(cdp)}; process.stdin.once("data", async (d) => { try { await CDPConnection.connect(String(d).trim(), 60000); process.stdout.write("connected\\n"); } catch (e) { process.stdout.write("failed " + e.message + "\\n"); } }); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "ignore"] });
  await new Promise((r) => setTimeout(r, 300));
  return {
    child, root: [{ pid: child.pid!, start: startOf(child.pid!) }],
    connect: () => new Promise<void>((resolve, reject) => {
      child.stdout!.once("data", (d) => (String(d).startsWith("connected") ? resolve() : reject(new Error(String(d)))));
      child.stdin!.write(`${url()}\n`);
    }),
  };
}

const vec = (id: string) => (V.imports as any[]).find((x) => x.req.id === id);
const sendOf = (v: any) => { const { t, id, op, by, ...fields } = v.req; return fields; };

test("a send with profiles reaches only those profiles, in their order, each with all the payload's cookies; at the cap with each running profile in use one profile's import fails with the cap's line and the others go; a key of no profile gets its line; one error event before the answer (the vectors' rpi1)", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 2 });
  // Two sibling programs: a session's root that is an ancestor of another session's root admits no connection.
  const web = await client(() => x.url("web-1")), other = await client(() => x.url("n1"));
  t.after(() => { web.child.kill("SIGKILL"); other.child.kill("SIGKILL"); });
  await x.sessions([item("web-1", "owner/repo", web.root), item("n1", null, other.root), item("o1", "other/tool", GONE)]);
  const conns: CDPConnection[] = [];
  try {
    await web.connect();
    await other.connect();
    const v = vec("rpi1");
    x.events.length = 0;
    const a = await x.ask("import", sendOf(v), v.req.by);
    assert.deepEqual(a, { data: v.res.data });
    assert.deepEqual(x.events.filter((e) => e.ev === "error"), [v.errorEvent]);
    assert.equal(x.onProfile(x.profileOf("other.tool")), undefined, "the cap refused other.tool's start");
    for (const key of ["owner.repo", "no-repo"]) {
      const imp = x.shim(key)!.imports();
      assert.equal(imp.length, 1, key);
      assert.deepEqual(imp[0].state.cookies, v.req.payload.cookies, `${key} takes all the payload's cookies (no filter)`);
    }
    assert.ok(x.onProfile(x.profileOf("owner.repo")) && x.onProfile(x.profileOf("no-repo")), "a profile in use runs on after the send");
    // The shared way: the field profiles is ignored, and the send goes to the shared profile's receiver (stage 1c).
    await x.config({});
    const shared = await x.ask("import", { ...sendOf(v), profiles: ["owner.repo"] }, v.req.by);
    assert.ok(!("profiles" in (shared.data ?? {})), JSON.stringify(shared));
  } finally { for (const c of conns) await c.close().catch(() => {}); }
});

// C12, a profile's `cookie_loss`: the record of each domain that a send gave the profile, in its own folder; the count of
// that profile's own cookie file; the row's items and C12's sentence; the top level stays null, and the state folder's
// record stays the shared profile's.
test("a profile's cookie_loss: a send records its domain in <state>/profiles/<key>/sign-in-cookies.json (mode 0600) and not in the state folder's record; the profile's own cookie file is counted; a count that falls to 0 gives the row's item, the warning line and C12's sentence; the top-level cookie_loss stays null", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const counts = new Map<string, number>(), files: string[] = [];
  const x = await svc(t, { cookieGuard: { delayMs: 3_600_000, wall: () => Date.parse("2026-12-05T10:00:00Z"), count: (file, domains) => { files.push(file); return { ok: true, counts: new Map(domains.map((d) => [d, counts.get(d) ?? 0])) }; } } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo")]);
  const v = vec("rpi1");
  const domain = v.req.payload.domain;
  const a = await x.ask("import", { ...sendOf(v), profiles: ["owner.repo"] }, v.req.by);
  assert.deepEqual(a.data.profiles.map((p: any) => [p.key, p.ok]), [["owner.repo", true]], JSON.stringify(a));
  const record = join(x.w.paths.state, "profiles", "owner.repo", "sign-in-cookies.json");
  assert.deepEqual(JSON.parse(readFileSync(record, "utf8")).domains.map((e: any) => [e.domain, e.cookies_set, e.count, e.lost]), [[domain, v.req.payload.cookies.length, null, null]]);
  assert.equal(statSync(record).mode & 0o777, 0o600);
  assert.equal(existsSync(join(x.w.paths.state, "sign-in-cookies.json")), false, "the state folder's record stays the shared profile's");
  const guard = x.profiles!.guard("owner.repo")!;
  counts.set(domain, 3);
  guard.check();
  assert.deepEqual(files, [join(x.profileOf("owner.repo"), "Default", "Cookies")], "the profile's own cookie file");
  assert.deepEqual((x.state.status() as any).profiles.find((r: any) => r.key === "owner.repo").cookie_loss, [], "no loss at the baseline");
  counts.set(domain, 0);
  guard.check();
  const st = x.state.status() as any;
  const loss = { domain, at: "2026-12-05T10:00:00Z", imported: "2026-12-05T10:00:00Z" };
  assert.deepEqual(st.profiles.find((r: any) => r.key === "owner.repo").cookie_loss, [loss]);
  assert.equal(st.cookie_loss, null, "the top level stays null");
  assert.ok(st.operator_text.includes(V.texts.operatorLoss.replace("<key>", "owner.repo").replace("<domain>", domain).replace("<imported>", loss.imported).replace("<at>", loss.at)), st.operator_text);
  assert.ok(x.logs.some((l) => l.startsWith(`signin: WARNING 2026-12-05T10:00:00Z: the profile owner.repo has no cookie of the sign-in for ${domain} any more`)), x.logs.join("\n"));
  // The next send of that domain ends the item.
  await x.ask("import", { ...sendOf(v), profiles: ["owner.repo"] }, v.req.by);
  assert.deepEqual((x.state.status() as any).profiles.find((r: any) => r.key === "owner.repo").cookie_loss, []);
});

/** The store set up and open, with the vectors' grants that a service can seal, as the daemon's snapshot. */
async function grants(x: Awaited<ReturnType<typeof svc>>): Promise<void> {
  const files: any[] = [];
  const store = x.state as any;
  const paneKey = (await x.ask("status", {}, DAEMON)).data.sign_ins.pane_key;
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z");
  assert.ok((await x.ask("sign_ins", { key: null, records: [] }, DAEMON)).data);
  const setup = await x.ask("sign_ins_setup", { sealed: paneSeal(paneKey, { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }, { at }) });
  assert.ok(setup.data?.key, JSON.stringify(setup));
  for (const g of V.grants as any[]) {
    if (g.gen !== 1 || g.repos?.includes("not a key")) continue;
    const offer = g.by === "offer";
    const record = { id: g.id, name: g.name, origin: g.origin, path: g.path, send_to: g.send_to, repos: g.repos };
    const a = await x.ask("sign_in_seal", { record, offer, sealed: paneSeal(paneKey, { username: USER, password: PASS }, { op: "sign_in_seal", record, offer }, { at }) }, offer ? { kind: "token", user: "ann", via: "cli" } : OP);
    assert.ok(a.data, `${g.id}: ${JSON.stringify(a)}`);
    files.push({ ...a.data.record, state: a.data.record.approved ? "usable" : "offered", added: { at, by: "ann", via: "web" }, changed: null, sealed: a.data.sealed });
  }
  assert.ok((await x.ask("sign_ins", { key: setup.data.key, records: files }, DAEMON)).data);
  void store;
}

test("a send with no profiles goes to send_profiles's profiles (the grants), in the order of the keys; a stopped profile starts with no use for its import and stops again after it; send_profiles answers by the grants and null in the shared way; a site that no grant names gets the error (the vectors' rpi2, rpi3, rpi6 and sendProfiles)", { skip: process.platform !== "linux", timeout: 180_000 }, async (t) => {
  const x = await svc(t, { signIns: true, importErrors: ["a cookie that Chrome did not take"] });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo", GONE), item("n1", null, GONE), item("o1", "other/tool", GONE)]);
  await grants(x);
  for (const s of (V.sendProfiles as any[]).filter((y) => !y.shared && !y.noGrants)) {
    assert.deepEqual(await x.ask("send_profiles", { domain: s.req.domain }, s.req.by), { data: s.res.data }, s.note);
  }
  const v = vec("rpi2");
  x.events.length = 0;
  assert.deepEqual(await x.ask("import", sendOf(v), v.req.by), { data: v.res.data });
  assert.deepEqual(x.events.filter((e) => e.ev === "error"), [v.errorEvent]);
  for (const key of v.receivers as string[]) {
    assert.deepEqual(x.shim(key)!.imports().map((q) => q.state.cookies.length), [4], key);
    assert.equal(x.onProfile(x.profileOf(key)), undefined, `${key} stops again after the send`);
  }
  assert.deepEqual(x.events.filter((e) => e.ev === "stopped").map((e) => [e.profile, e.reason]).sort(), (v.receivers as string[]).map((k) => [k, "idle"]).sort(), "the stop after a send is idle");
  x.errors.list = [];
  const v3 = vec("rpi3");
  assert.deepEqual(await x.ask("import", sendOf(v3), v3.req.by), { data: v3.res.data });
  const v6 = vec("rpi6");
  assert.deepEqual(await x.ask("import", sendOf(v6), v6.req.by), { error: v6.res.error });
  const v5 = vec("rpi5");
  assert.deepEqual(await x.ask("import", sendOf(v5), v5.req.by), { data: v5.res.data }, "jobs is no profile while triggered jobs are off");
  await x.config({});
  const shared = (V.sendProfiles as any[]).find((y) => y.shared);
  assert.deepEqual(await x.ask("send_profiles", { domain: shared.req.domain }, shared.req.by), { data: shared.res.data });
});

test("a send to the profile jobs with triggered jobs on reaches it only when the operator names it in profiles, after the copy of jobs' seed_hosts entry at its first start; send_profiles never lists jobs, since no grant names it (the vectors' rpi4); the copy's start of the shared Chrome leaves the shared profile's history pref and its kept value as they are", { skip: process.platform !== "linux", timeout: 180_000 }, async (t) => {
  const x = await svc(t, { jobs: true, signIns: true, mainFetch: true });
  // The shared profile's history pref and its kept value (O25): the copy's start of the shared Chrome changes neither.
  const sharedPrefs = join(x.w.paths.profile, "Default", "Preferences"), kept = join(x.w.paths.state, HISTORY_FILE);
  mkdirSync(join(x.w.paths.profile, "Default"), { recursive: true });
  writeFileSync(sharedPrefs, JSON.stringify({ history: { saving_disabled: true } }));
  writeFileSync(kept, JSON.stringify({ had: true, value: false }), { mode: 0o600 });
  await x.config({ max_profiles: 4, seed_hosts: { jobs: ["example.com"] } });
  await x.sessions([item("web-1", "owner/repo", GONE), item("n1", null, GONE), item("o1", "other/tool", GONE)]);
  await grants(x);
  const v = vec("rpi4");
  assert.equal(v.jobsOn, true);
  for (const domain of [v.req.payload.domain, "example.com", "example.org", "example.net"]) {
    const a = await x.ask("send_profiles", { domain }, DAEMON);
    assert.ok(Array.isArray(a.data?.profiles) && !a.data.profiles.includes("jobs"), `${domain}: ${JSON.stringify(a)}`);
  }
  const at = new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z");
  const paneKey = (await x.ask("status", {}, DAEMON)).data.sign_ins.pane_key;
  const record = { id: "c-6b000001", name: "jobs-site", origin: "https://www.linkedin.com", path: "/login", send_to: ["https://www.linkedin.com"], repos: ["jobs"] };
  const seal = await x.ask("sign_in_seal", { record, offer: false, sealed: paneSeal(paneKey, { username: USER, password: PASS }, { op: "sign_in_seal", record, offer: false }, { at }) });
  assert.deepEqual(seal, { error: TEXT.record("repos") }, "no grant can name jobs");
  // With no profiles the send has no receiver: jobs gets nothing, and no Chrome of jobs starts.
  const { profiles: _named, ...unnamed } = sendOf(v);
  assert.deepEqual(await x.ask("import", unnamed, v.req.by), { error: V.texts.sendNoReceiver.replace("<domain>", v.req.payload.domain) });
  assert.equal(x.shim("jobs"), undefined);
  // Another profile named: jobs gets nothing.
  await x.ask("import", { ...sendOf(v), profiles: ["no-repo"] }, v.req.by);
  assert.equal(x.shim("jobs"), undefined);
  // jobs named: its first start copies its entry's cookies before its set_scopes, then the send's import; it stops again after.
  assert.deepEqual(await x.ask("import", sendOf(v), v.req.by), { data: v.res.data });
  const sh = x.shim("jobs")!;
  assert.deepEqual(sh.ops().filter((op) => op === "import" || op === "set_scopes").slice(0, 3), ["import", "set_scopes", "import"]);
  assert.deepEqual(sh.imports()[0].state.cookies.map((k: any) => k.name).sort(), ["dom", "sid"], "the copy of jobs' seed_hosts entry");
  assert.deepEqual(sh.imports()[1].state.cookies, v.req.payload.cookies, "the send's cookies, all of them");
  assert.deepEqual((x.state.status() as any).profiles.find((r: any) => r.key === "jobs").seed, { state: "done", hosts: ["example.com"] });
  assert.ok(x.mainManifest.length > 0, "the shared Chrome ran for the copy");
  assert.deepEqual([JSON.parse(readFileSync(sharedPrefs, "utf8")), JSON.parse(readFileSync(kept, "utf8"))], [{ history: { saving_disabled: true } }, { had: true, value: false }]);
  assert.equal(JSON.parse(readFileSync(join(x.profileOf("jobs"), "Default", "Preferences"), "utf8")).history?.saving_disabled, true, "history saving off in the jobs profile");
  const end = Date.now() + 20_000;
  while (x.onProfile(x.profileOf("jobs")) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.onProfile(x.profileOf("jobs")), undefined, "the jobs Chrome stops again after the send");
});

test("the seed: a profile's first start copies the shared profile's cookies of its seed_hosts entry (the copy's Chrome starts for the copy only, with no event, and stops), imports them before its set_scopes, and its row and seed.json say done; a profile with no entry gets none; the next start copies nothing", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mainFetch: true });
  mkdirSync(x.w.paths.profile, { recursive: true });
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  await x.sessions([item("web-1", "owner/repo"), item("n1", null, GONE)]);
  x.events.length = 0;
  const c = await CDPConnection.connect(x.url("web-1"), 60_000);
  try {
    const sh = x.shim("owner.repo")!;
    assert.deepEqual(sh.ops().slice(0, 2), ["import", "set_scopes"], "the copy's import before the profile's set_scopes");
    assert.deepEqual(sh.imports()[0].state.cookies.map((k: any) => k.name).sort(), ["dom", "sid"], "only the cookies for the entry's hosts");
    assert.equal(sh.imports()[0].state.domain, "example.com");
    const main = x.shims.get("main")!.at(-1)!;
    assert.ok(main.fr.requests.some((r) => r.op === "debugger.sendCommand" && r.args[1] === "Storage.getCookies"), "the read through the shared profile's model");
    assert.ok(main.ops().includes("fetch_end"), "its fetch window ends");
    assert.equal(x.onProfile(x.w.paths.profile), undefined, "the copy's Chrome stopped");
    assert.deepEqual(x.events.filter((e) => ["ready", "stopped", "chrome"].includes(e.ev) && e.profile === undefined), [], "the copy's Chrome sends no event");
    const row = () => (x.state.status() as any).profiles.find((r: any) => r.key === "owner.repo");
    assert.deepEqual(row().seed, { state: "done", hosts: ["example.com"] });
    assert.deepEqual(JSON.parse(readFileSync(join(x.w.paths.state, "profiles", "owner.repo", "seed.json"), "utf8")), { v: 1, state: "done", hosts: ["example.com"] });
    const prefs = join(x.w.paths.profile, "Default", "Preferences");
    assert.equal(existsSync(prefs), false, "nothing written into the shared profile's Preferences");
  } finally { await c.close().catch(() => {}); }
  // A profile with no entry: none, with no read.
  const reads = () => x.shims.get("main")?.flatMap((m) => m.fr.requests).filter((r) => r.op === "debugger.sendCommand").length ?? 0;
  const before = reads();
  await x.sessions([item("web-1", "owner/repo", GONE), item("n1", null)]);
  const d = await CDPConnection.connect(x.url("n1"), 60_000);
  try {
    assert.equal(reads(), before);
    assert.deepEqual((x.state.status() as any).profiles.find((r: any) => r.key === "no-repo").seed, { state: "none", hosts: [] });
    assert.deepEqual(x.shim("no-repo")!.imports(), []);
  } finally { await d.close().catch(() => {}); }
});

test("shared_profile_remove: an operator act of a service with the feature; refused while a copy runs or the shared profile's Chrome runs; {} also with no folder; a later first start copies nothing; the way back runs a fresh, empty shared profile (the vectors' sharedProfileRemove)", { skip: process.platform !== "linux", timeout: 180_000 }, async (t) => {
  for (const r of V.sharedProfileRemove as any[]) {
    const has = (op: string) => !r.withoutFeature || op !== "shared_profile_remove";
    const e = checkRequest(r.req, has);
    if (!r.res.ok) { if (e !== null) { assert.equal(e, r.res.error, r.note); continue; } }
    else assert.equal(e, null, r.note);
  }
  const without = await svc(t, { repoScopes: false });
  assert.equal(without.state.has("shared_profile_remove"), false, "a service without the feature has no such op");
  assert.equal(without.state.has("send_profiles"), false);
  const x = await svc(t);
  assert.deepEqual(await x.ask("shared_profile_remove"), { data: {} }, "no folder");
  // The shared way: a use starts the shared profile's Chrome, and the removal is refused while it runs.
  await x.config({});
  await x.sessions([item("web-1", "owner/repo"), item("n1", null, GONE)]);
  writeFileSync(join(x.dir, "lists", "owner.repo.json"), JSON.stringify({ allow: ["example.com"], repo: "owner/repo" }));
  await x.sessions([item("web-1", "owner/repo"), item("n1", null, GONE)]);
  const c = await CDPConnection.connect(x.url("web-1"), 60_000);
  assert.ok(x.onProfile(x.w.paths.profile), "the shared profile's Chrome runs");
  assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.runs });
  await c.close().catch(() => {});
  await x.ask("stop", {}, DAEMON);
  // Repo profiles, a copy that runs: the read waits for a receiver that has no fetch window's feature.
  writeFileSync(join(x.w.paths.profile, "marker"), "made-up");
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  const waiting = CDPConnection.connect(x.url("web-1"), 60_000).catch(() => null);
  const end = Date.now() + 20_000;
  while (!x.profiles!.seeds.copying() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.profiles!.seeds.copying(), true);
  assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.copy });
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] }, enabled: false });
  await (await waiting)?.close().catch(() => {});
  const end2 = Date.now() + 20_000;
  while ((x.profiles!.seeds.copying() || x.onProfile(x.w.paths.profile)) && Date.now() < end2) await new Promise((r) => setTimeout(r, 20));
  assert.equal(existsSync(join(x.w.paths.state, "profiles", "owner.repo", "seed.json")), false, "a stopped copy leaves the first start for later");
  assert.deepEqual(await x.ask("shared_profile_remove"), { data: {} });
  assert.equal(existsSync(x.w.paths.profile), false, "the shared profile's folder is gone");
  // A later first start copies nothing: none.
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  const d = await CDPConnection.connect(x.url("web-1"), 60_000);
  try {
    assert.deepEqual((x.state.status() as any).profiles.find((r: any) => r.key === "owner.repo").seed, { state: "none", hosts: [] });
    assert.deepEqual(x.shim("owner.repo")!.imports(), []);
  } finally { await d.close().catch(() => {}); }
  // The way back: a fresh, empty shared profile, whose native host manifest is in place before its Chrome starts.
  await x.config({});
  const starts = x.mainManifest.length;
  const e = await CDPConnection.connect(x.url("web-1"), 60_000);
  try {
    assert.ok(existsSync(x.w.paths.profile), "its Chrome made the folder new");
    assert.equal(existsSync(join(x.w.paths.profile, "marker")), false, "with nothing of the old folder");
    assert.deepEqual(x.mainManifest.slice(starts), [true], "the manifest before the shared Chrome's start");
  } finally { await e.close().catch(() => {}); }
});

test("the removal's refusals: a failure before the move keeps the folder whole; a delete that fails after the move gives C12's second refusal and leaves the moved folder; each later removal and the service's start delete it again (only that name form); {} only when the folder and each such folder are gone", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  await x.config({ max_profiles: 4 });
  const state = x.w.paths.state;
  const left = () => readdirSync(state).filter((n) => n.startsWith("profile.removed-")).sort();
  mkdirSync(x.w.paths.profile, { recursive: true });
  writeFileSync(join(x.w.paths.profile, "marker"), "made-up");
  // Before the move: the state folder takes no rename.
  chmodSync(state, 0o500);
  try { assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.failed("EACCES") }); }
  finally { chmodSync(state, 0o700); }
  assert.ok(existsSync(join(x.w.paths.profile, "marker")), "the folder stays whole");
  assert.deepEqual(left(), []);
  // After the move: a folder in it takes no delete.
  const locked = join(x.w.paths.profile, "locked");
  mkdirSync(locked);
  writeFileSync(join(locked, "file"), "made-up");
  chmodSync(locked, 0o500);
  const unlock = () => { for (const n of left()) if (existsSync(join(state, n, "locked"))) chmodSync(join(state, n, "locked"), 0o700); };
  try {
    assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.left("EACCES") });
    assert.equal(existsSync(x.w.paths.profile), false, "the folder moved aside");
    assert.equal(left().length, 1);
    assert.match(left()[0], new RegExp(`^profile\\.removed-${process.pid}-\\d+$`));
    assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.left("EACCES") }, "a later removal deletes it again, and fails again");
  } finally { unlock(); }
  // A link in the folder's place: the refusal before the move, and nothing moves; the link's target keeps its data.
  const target = join(x.dir, "elsewhere-profile");
  mkdirSync(target);
  writeFileSync(join(target, "Cookies"), "made-up");
  symlinkSync(target, x.w.paths.profile);
  const was = left();
  assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.failed("its folder is a link, not a folder") });
  assert.ok(lstatSync(x.w.paths.profile).isSymbolicLink() && existsSync(join(target, "Cookies")), "the link and its target stay");
  assert.deepEqual(left(), was, "nothing moved");
  rmSync(x.w.paths.profile);
  writeFileSync(x.w.paths.profile, "a file in the folder's place");
  assert.deepEqual(await x.ask("shared_profile_remove"), { error: REMOVE_TEXT.failed("its folder is not a folder") });
  assert.ok(existsSync(x.w.paths.profile));
  rmSync(x.w.paths.profile);
  mkdirSync(join(state, "profile.removed-other"));
  mkdirSync(join(state, "profile.removed-1-2-3"));
  writeFileSync(join(state, "profile.removed-4-5"), "a file of the form");
  assert.deepEqual(await x.ask("shared_profile_remove"), { data: {} }, "the folder and each such folder are gone");
  assert.deepEqual(left(), ["profile.removed-1-2-3", "profile.removed-4-5", "profile.removed-other"], "only a folder of that name form goes");
  // The service's start deletes such a folder too.
  mkdirSync(join(state, "profile.removed-7-8", "Default"), { recursive: true });
  const logs: string[] = [];
  assert.equal(await sweepRemovedShared(x.w.paths.profile, (l) => logs.push(l)), 1);
  assert.deepEqual(left(), ["profile.removed-1-2-3", "profile.removed-4-5", "profile.removed-other"]);
});

test("a start of the shared profile's Chrome while a copy runs waits for the copy's stop and then starts a Chrome of its own: it never takes the copy's Chrome", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  mkdirSync(x.w.paths.profile, { recursive: true });
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  await x.sessions([item("web-1", "owner/repo"), item("n1", null, GONE)]);
  const waiting = CDPConnection.connect(x.url("web-1"), 60_000).catch(() => null);
  const end = Date.now() + 20_000;
  while (!(x.profiles!.seeds.copying() && x.onProfile(x.w.paths.profile)) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  const copyPid = x.onProfile(x.w.paths.profile)?.pid;
  assert.ok(copyPid, "the copy's Chrome runs");
  let done = false;
  const start = x.part!.startBrowser(null).then((a) => { done = true; return a; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(done, false, "the start waits while the copy runs");
  await x.profiles!.registry.stopAll("off");
  assert.deepEqual(await start, { data: {} });
  const now = x.onProfile(x.w.paths.profile);
  assert.ok(now && now.pid !== copyPid, "a Chrome of its own, not the copy's");
  assert.ok(x.part!.unit.running());
  await (await waiting)?.close().catch(() => {});
  await x.ask("stop", {}, DAEMON);
});

test("a daemon stop during a seed's copy stops the copy's Chrome with no event of its own (C12: the copy's Chrome sends no event)", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t);
  mkdirSync(x.w.paths.profile, { recursive: true });
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  await x.sessions([item("web-1", "owner/repo"), item("n1", null, GONE)]);
  // The read waits for a receiver that has no fetch window's feature: the copy runs until the stop.
  const waiting = CDPConnection.connect(x.url("web-1"), 60_000).catch(() => null);
  const end = Date.now() + 20_000;
  while (!(x.profiles!.seeds.copying() && x.onProfile(x.w.paths.profile)) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(x.onProfile(x.w.paths.profile), "the copy's Chrome runs");
  x.events.length = 0;
  assert.deepEqual(await x.ask("stop", {}, DAEMON), { data: {} });
  const end2 = Date.now() + 20_000;
  while ((x.profiles!.seeds.copying() || x.onProfile(x.w.paths.profile)) && Date.now() < end2) await new Promise((r) => setTimeout(r, 20));
  assert.equal(x.onProfile(x.w.paths.profile), undefined, "the copy's Chrome stopped");
  assert.deepEqual(x.events.filter((e) => e.profile === undefined && ["stopped", "ready", "chrome"].includes(e.ev)), [], "no event of the copy's Chrome");
  await (await waiting)?.close().catch(() => {});
});

// C12, the session cookies across a stop: the fake Chrome of owner.repo keeps a jar (CDP's form) that a stop of the Chrome
// leaves without its session cookies; its receiver answers the own-tab session's Storage.getCookies and Storage.setCookies.
test("the session cookies across a stop: a send into a stopped profile (a start with no use, the import, the stop after it), then a use: the session cookie is set again before the start's set_scopes; no log line, status, event or file of the state folder holds a cookie's name or value", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const NAME = "made-up-sess-name", VALUE = "made-up-sess-value", KEEP = "made-up-keep-name", KEEP_VALUE = "made-up-keep-value";
  let jar: any[] = [];
  const put = (c: any) => { jar = [...jar.filter((x) => !(x.name === c.name && x.domain === c.domain && x.path === c.path)), c]; };
  const sets: { names: string[]; scopesBefore: number }[] = [];
  let shimNow: Shim | null = null, folded = 0;
  // The receiver's import of the send writes into the jar; C2's form to CDP's.
  const fold = () => {
    const imps = shimNow?.imports() ?? [];
    for (; folded < imps.length; folded++) for (const c of imps[folded].state.cookies) {
      put({ name: c.name, value: c.value, domain: c.hostOnly ? c.domain : `.${String(c.domain).replace(/^\./, "")}`, path: c.path, secure: c.secure, httpOnly: c.httpOnly, session: c.session === true, ...(c.session ? {} : { expires: c.expirationDate }) });
    }
  };
  const x = await svc(t, { onShim: (key, sh) => {
    if (key !== "owner.repo") return;
    fold();
    // A new Chrome on the profile: Chrome dropped the session cookies at the last one's stop.
    jar = jar.filter((c) => c.session !== true);
    shimNow = sh; folded = 0;
    sh.fr.op = ({ op, args }) => {
      if (op === "windows.create" && args[2] === "fetch") return { id: 70, state: "normal", focused: false, incognito: true, tabs: [{ id: 71, windowId: 70, incognito: true }] };
      if (op === "debugger.attach" && args[0] === 71) return { already: false };
      if (op === "debugger.sendCommand" && args[1] === "Storage.getCookies") { fold(); return { cookies: structuredClone(jar) }; }
      if (op === "debugger.sendCommand" && args[1] === "Storage.setCookies") {
        sets.push({ names: args[2].cookies.map((c: any) => c.name), scopesBefore: sh.ops().filter((o) => o === "set_scopes").length });
        for (const c of args[2].cookies) put({ name: c.name, value: c.value, domain: c.domain ?? new URL(c.url).hostname, path: c.path, secure: c.secure, httpOnly: c.httpOnly, session: c.expires === undefined, ...(c.expires === undefined ? {} : { expires: c.expires }) });
        return {};
      }
      return undefined;
    };
  } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo")]);
  const v = vec("rpi1");
  const payload = { ...v.req.payload, cookies: [
    { name: NAME, value: VALUE, domain: "example.com", path: "/", hostOnly: true, secure: true, httpOnly: true, session: true, sameSite: "lax" },
    { name: KEEP, value: KEEP_VALUE, domain: ".example.com", path: "/", hostOnly: false, secure: true, httpOnly: true, session: false, expirationDate: 2_000_000_000, sameSite: "lax" },
  ] };
  x.events.length = 0;
  const a = await x.ask("import", { payload, profiles: ["owner.repo"] }, v.req.by);
  assert.deepEqual(a.data.profiles.map((p: any) => [p.key, p.ok]), [["owner.repo", true]], JSON.stringify(a));
  assert.equal(x.profiles!.registry.has("owner.repo")!.chromeRunning(), false, "the stop after the send");
  assert.ok(x.logs.includes("profile owner.repo: kept 1 session cookies in memory for its next start"), x.logs.join("\n"));
  assert.deepEqual(sets, [], "nothing to set at the send's own start");
  // An agent's use starts it again.
  assert.equal(await x.profiles!.registry.wake("owner.repo"), null);
  assert.deepEqual(sets, [{ names: [NAME], scopesBefore: 0 }], "the session cookie, before the start's set_scopes");
  assert.deepEqual(jar.map((c) => c.name).sort(), [KEEP, NAME].sort(), "both cookies in the new Chrome");
  assert.ok(x.shim("owner.repo")!.ops().includes("set_scopes"));
  // No line, row, event or file names a cookie.
  const texts = [x.logs.join("\n"), JSON.stringify(x.state.status()), JSON.stringify(x.events)];
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : d.isFile() ? [join(dir, d.name)] : []));
  for (const f of walk(x.w.paths.state)) if (statSync(f).size < 4_000_000) texts.push(readFileSync(f, "latin1"));
  for (const s of [NAME, VALUE, KEEP, KEEP_VALUE]) assert.ok(!texts.some((txt) => txt.includes(s)), `nothing holds ${s}`);
});

test("the session cookies across a stop: the profile jobs keeps none: a stop of a jobs Chrome reads no cookie and opens no fetch window", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const seen: string[] = [];
  const x = await svc(t, { onShim: (key, sh) => {
    if (key !== "jobs") return;
    sh.fr.op = ({ op, args }) => {
      if (op === "windows.create" || (op === "debugger.sendCommand" && String(args[1]).startsWith("Storage."))) seen.push(op === "windows.create" ? `windows.create ${String(args[2])}` : String(args[1]));
      return undefined;
    };
  } });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo")]);
  assert.equal(await x.profiles!.registry.wake("jobs"), null, "the jobs Chrome starts");
  assert.equal(x.profiles!.registry.has("jobs")!.chromeRunning(), true);
  await x.profiles!.registry.stopAll("stop");
  assert.equal(x.profiles!.registry.has("jobs")!.chromeRunning(), false, "the jobs Chrome stopped");
  assert.deepEqual(seen, [], "no read of cookies and no fetch window at the stop");
  assert.ok(!x.logs.some((l) => l.startsWith("profile jobs:") && l.includes("session cookies")), x.logs.filter((l) => l.startsWith("profile jobs:")).join("\n"));
});

// C12, the session cookies on disk (the operator's answer of 2026-12-16): a repo profile writes every session cookie except
// the box's own, with the service's ends and today's end; the profile jobs and the shared profile get no cookie op.
const DISK = ["scopes", RECEIVER_REPO_SCOPES, "session_cookies", "cookies_keep"];
const DISK_COOKIES = [
  { name: "made-up-disk-sid", value: "made-up-disk-sid-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  { name: "made-up-disk-other", value: "made-up-disk-other-value", domain: "other.example.org", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  { name: "agentwatch-made-up", value: "made-up-disk-aw-value", domain: "example.com", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
  { name: "made-up-disk-box", value: "made-up-disk-box-value", domain: "box.example", hostOnly: true, path: "/", secure: true, httpOnly: true, sameSite: "lax", session: true },
];
const diskAnswer = (q: any) => (q.op === "session_cookies_read" ? { cookies: DISK_COOKIES } : q.op === "session_cookies_set" ? { set: q.cookies.length, failed: 0 } : undefined);

test("the session cookies on disk through the real service: a send into a repo profile is followed by a read with the service's ends and a set with today's end of every session cookie but the box's own (the prefix agentwatch, a box host's cookie); no line holds a cookie", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { profileFeatures: DISK, answer: diskAnswer });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo")]);
  const v = vec("rpi1");
  const a = await x.ask("import", { ...sendOf(v), profiles: ["owner.repo"] }, v.req.by);
  assert.deepEqual(a.data.profiles.map((p: any) => [p.key, p.ok]), [["owner.repo", true]], JSON.stringify(a));
  const main = x.shims.get("owner.repo")!.flatMap((sh) => sh.main);
  assert.deepEqual(main.map((q) => q.op), ["set_scopes", "import", "session_cookies_read", "session_cookies_set", "session_cookies_read", "session_cookies_set"], "after the import, and before the stop after the send");
  const ends = [keepEnd(Date.now() - 60_000), keepEnd(Date.now())];
  for (const q of main.filter((m) => m.op === "session_cookies_read")) assert.ok(q.ends.length === 31 && ends.includes(q.ends[0]), "the service's ends");
  for (const q of main.filter((m) => m.op === "session_cookies_set")) {
    assert.deepEqual(q.cookies.map((c: any) => c.name).sort(), ["made-up-disk-other", "made-up-disk-sid"], "every host, none of the box");
    assert.ok(ends.includes(q.expires), `today's end: ${q.expires}`);
  }
  for (const c of DISK_COOKIES) assert.ok(!x.logs.some((l) => l.includes(c.name) || l.includes(c.value)), `no log line holds ${c.name}`);
});

test("the shared profile's write never reaches the copy's Chrome: a repo profile's first start copies through the shared Chrome with cookies_keep in its hello, and no cookie op goes on the main link, also at the copy's stop", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { mainFetch: true, mainFeatures: ["session_cookies", "cookies_keep"], answer: diskAnswer });
  mkdirSync(x.w.paths.profile, { recursive: true });
  await x.config({ max_profiles: 4, seed_hosts: { "owner.repo": ["example.com"] } });
  await x.sessions([item("web-1", "owner/repo")]);
  const c = await CDPConnection.connect(x.url("web-1"), 60_000);
  try {
    assert.deepEqual(x.shim("owner.repo")!.imports()[0].state.cookies.map((k: any) => k.name).sort(), ["dom", "sid"], "the copy ran");
    assert.equal(x.onProfile(x.w.paths.profile), undefined, "the copy's Chrome stopped");
    const ops = x.shims.get("main")!.flatMap((sh) => sh.ops());
    assert.ok(ops.includes("fetch_end"), ops.join());
    assert.deepEqual(ops.filter((op) => op.includes("cookies")), [], "no write into the copy's Chrome");
  } finally { await c.close().catch(() => {}); }
});

test("the session cookies on disk: the profile jobs sends no cookie op, also with cookies_keep in its hello", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const x = await svc(t, { jobs: true, profileFeatures: DISK, answer: diskAnswer });
  await x.config({ max_profiles: 4 });
  await x.sessions([item("web-1", "owner/repo")]);
  assert.equal(await x.profiles!.registry.wake("jobs"), null);
  await x.profiles!.registry.stopAll("stop");
  assert.deepEqual(x.shims.get("jobs")!.flatMap((sh) => sh.ops()).filter((op) => op.includes("cookies")), [], "the profile jobs");
});

test("the shared profile of the one-profile way writes through the real service: a send's import is followed by a read with the service's ends and a set with today's end of every session cookie but the box's own; the service's own stop writes once more and leaves the shared Chrome running; a hello with no cookies_keep gets no cookie op", { skip: process.platform !== "linux", timeout: 120_000 }, async (t) => {
  const y = await svc(t, { mainFeatures: ["session_cookies", "cookies_keep"], answer: diskAnswer });
  await y.config();
  await y.sessions([item("web-1", "owner/repo")]);
  await y.state.handle({ t: "req", id: "st", op: "start", by: { kind: "token", user: "ann", via: "cli" } } as any);
  await until(() => y.shim("main"), "the shared profile's link");
  const v = vec("rpi1");
  const a = await y.ask("import", sendOf(v), v.req.by);
  assert.ok(a.data && !("error" in a), JSON.stringify(a));
  const main = () => y.shims.get("main")!.flatMap((sh) => sh.main).filter((q) => q.op !== "set_scopes");
  assert.deepEqual(main().map((q) => q.op), ["import", "session_cookies_read", "session_cookies_set"], "the write after the import, before its answer");
  const chrome = y.onProfile(y.w.paths.profile)!;
  await y.stop();
  assert.deepEqual(main().map((q) => q.op), ["import", "session_cookies_read", "session_cookies_set", "session_cookies_read", "session_cookies_set"], "the write at the service's own stop");
  assert.ok(y.w.alive(chrome.pid), "the service's own stop leaves the shared Chrome running");
  const ends = [keepEnd(Date.now() - 60_000), keepEnd(Date.now())];
  for (const q of main().filter((m) => m.op === "session_cookies_read")) assert.ok(q.ends.length === 31 && ends.includes(q.ends[0]), "the service's ends");
  for (const q of main().filter((m) => m.op === "session_cookies_set")) {
    assert.deepEqual(q.cookies.map((c: any) => c.name).sort(), ["made-up-disk-other", "made-up-disk-sid"], "every host, none of the box");
    assert.ok(ends.includes(q.expires), `today's end: ${q.expires}`);
  }
  assert.ok(y.logs.some((l) => l.startsWith("shared profile: wrote the 2 cookies that it keeps on disk") && l.endsWith("(before the service stops)")), y.logs.join("\n"));
  for (const c of DISK_COOKIES) assert.ok(!y.logs.some((l) => l.includes(c.name) || l.includes(c.value)), `no log line holds ${c.name}`);
  const z = await svc(t, { mainFeatures: ["session_cookies"], answer: diskAnswer });
  await z.config();
  await z.sessions([item("web-1", "owner/repo")]);
  await z.state.handle({ t: "req", id: "st", op: "start", by: { kind: "token", user: "ann", via: "cli" } } as any);
  await until(() => z.shim("main"), "the shared profile's link");
  await z.ask("import", sendOf(v), v.req.by);
  await z.stop();
  const ops = z.shims.get("main")!.flatMap((sh) => sh.ops());
  assert.ok(ops.includes("import"), ops.join());
  assert.deepEqual(ops.filter((op) => op.includes("cookies")), [], "no cookies_keep: no write");
});
