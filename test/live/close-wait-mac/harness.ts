// The Mac close-wait check (C12, the stops on a Mac): one short unattended run on a Mac with Google Chrome, after the
// change that makes a stop that is not urgent wait for Chrome's last cookie write. A Mac Chrome keeps its profile after
// its last window, so close_all makes it write no cookies; only its commit timer does, at most 30 s after a change.
//
//   node test/live/close-wait-mac/harness.ts setup --state <dir>   once, with the operator at the Mac
//   node test/live/close-wait-mac/harness.ts run --state <dir>     each run, with no operator
//
// The agent template is the operator's one Load unpacked: `setup` makes it once into the --state folder, and every `run`
// reuses it with no operator. Trap: since Chromium 62a851c4 (2026-04-21) Chrome deletes a CDP-loaded extension at its
// next start, so the check cannot make its template by CDP.
//
// `setup` runs the service's own set-up of the template (blanket/template.ts, BlanketTemplate.setup, with its closed
// address proxy): ONE Chrome window opens on the Mac's screen, and the check prints the operator's steps (Load unpacked of
// <dir>/agent-package-blanket, then 'Allow in Incognito' for it). The set-up waits at most 10 minutes. With a ready
// template, it starts no Chrome.
//
// `run` runs the service's real stop path: a repo profile's ProfilePart over the real Mac kit (profiles/mac-kit.ts: its
// MacProfileChrome through `open -n -g`, the copy of the agent template, its native link with the Mac's peer reader and
// the service's own host shim of this checkout), with the pinned receiver (agent.crx) in <dir>/agent-package-blanket.
// With no ready template, it says template-missing and the reason, and starts no Chrome. The kit's own state folder (the
// profile, the host files), the link socket and the run folder are in a new temp folder (mode 0700); it uses no
// operator profile, no state of the box's agent browser and nothing in ~/.config/agentwatch/.
//
// --state <dir>: a new or empty folder, or one that holds this check's mark file (written at its first use); never in
// ~/.local/share/agentwatch-browser, ~/.config/agentwatch or ~/Library/Application Support. Each use sets its mode to
// 0700. It holds only the template and the package, and it stays after each run. Delete it when the checks end. Its
// lock file (the pid of the command that uses it) keeps a second command off the folder while the first runs: a `run`
// during an operator's `setup` would read a template that is being made.
//
// The page is the check's own: the profile's Chrome reaches the network only through a SOCKS5 stand-in of its address
// proxy (parts.ts), which serves close-wait.test and refuses every other name. A page opens in the profile's Chrome by
// a second start of the app's binary on the same profile, which hands its URL to the running Chrome and exits.
//
//   case idle: the page sets a persistent cookie and a localStorage value; 1.5 s later the part stops the profile by
//     idle, which must wait about 30 s; the next start's read page must find both.
//   case stop: the same with the operator's stop, which is urgent: no wait; the cookie is expected lost.
//
// `run` prints one line per case and a last line, ok or FAIL. Exit: 0 when every case passed (setup: the template is
// ready); 1 on a failed case, an error (in `run`, a missing Google Chrome among them), the time limit or a process
// left; 2 for a refusal (not the Mac, the usage, the --state folder or its lock, node:ffi, the peer reader's self test);
// 3 for template-missing (setup: the set-up failed, a missing Google Chrome among them). A finally stops each process
// of the command (SIGTERM, SIGKILL after 5 s): in `run`, each whose arguments hold the temp folder's path; in `setup`,
// each whose arguments hold the template's --user-data-dir=<profile> as a whole argument. It checks that none is left,
// removes the temp folder (never the --state folder) and its own lock. The opened page window can come to the front:
// the run is for an unattended Mac.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parsePs } from "../../../src/agent.ts";
import { selfTest } from "../../../src/relay/peer.ts";
import { SharedPackageFolder } from "../../../src/service/blanket/package-folder.ts";
import { AddressProxy } from "../../../src/service/blanket/proxy.ts";
import { BlanketTemplate, checkLoad, COMPONENT_LOCATIONS, SETUP_REASON, SETUP_WAIT_MS, TEMPLATE_TEXT } from "../../../src/service/blanket/template.ts";
import { BIN } from "../../../src/service/link/manifest.ts";
import { loadMacLib, MacProcs } from "../../../src/service/mac.ts";
import { agentPackageDiffers } from "../../../src/service/package/crx.ts";
import { RECEIVER_ID } from "../../../src/service/package/pins.ts";
import { macProfileKit, type MacProfilesFolder } from "../../../src/service/profiles/mac-kit.ts";
import { ProfilePart } from "../../../src/service/profiles/part.ts";
import { BLANKET_PACKAGE_FOLDER, macStart } from "../../../src/service/unit/mac-chrome.ts";
import type { SessionFiles } from "../../../src/service/unit/sessions.ts";
import { DEFAULT_CONFIG, macChromeArgs, signalGroup } from "../../../src/service/unit/unit.ts";
import { CASES, KEY, LIMIT_MS, LOCK, MARK, PAGE_MS, SETUP_EXTRA_MS, START_MS, USE_TO_STOP_MS, holdsArg, otherExtensions, pageServer, parseCli, stateRefusal, templateMissing, verdict, waitedOf, type CaseResult } from "./parts.ts";

const say = (text: string) => process.stdout.write(`close-wait-mac: ${text}\n`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const refused = (text: string) => { process.stderr.write(`close-wait-mac: ${text}\n`); return 2; };
function refuse(text: string): never { process.exit(refused(text)); }

if (process.platform !== "darwin") refuse("this check runs on the Mac only (its pure parts run in test/close-wait-mac-harness.test.ts)");
const home = homedir();
const cli = parseCli(process.argv.slice(2), home, process.cwd());
if ("refusal" in cli) refuse(cli.refusal);
const { mode } = cli;

function look(p: string): { dir: boolean; entries: string[]; mark: boolean } | null {
  let st;
  try { st = lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  return { dir: st.isDirectory(), entries: st.isDirectory() ? readdirSync(p) : [], mark: existsSync(join(p, MARK)) };
}

function stateFolder(state: string): string {
  try {
    const first = stateRefusal(state, home, look(state));
    if (first) refuse(first);
    mkdirSync(state, { recursive: true, mode: 0o700 });
    const real = realpathSync(state);
    // A link in a parent can lead into a folder that the rule refuses.
    const again = real === state ? null : stateRefusal(real, home, null);
    if (again) refuse(again);
    chmodSync(real, 0o700);
    if (!existsSync(join(real, MARK))) writeFileSync(join(real, MARK), "the state folder of test/live/close-wait-mac/harness.ts\n", { mode: 0o600 });
    lockFolder(join(real, LOCK));
    return real;
  } catch (e) { refuse(`--state ${state} cannot be used (${(e as NodeJS.ErrnoException).code ?? String((e as Error)?.message ?? e).slice(0, 200)})`); }
}

let lockPath: string | null = null;
const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
};

function lockFolder(path: string): void {
  for (let tries = 0; tries < 3; tries++) {
    try { writeFileSync(path, `${process.pid}\n`, { flag: "wx", mode: 0o600 }); lockPath = path; return; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    let pid = NaN;
    try { pid = Number(readFileSync(path, "utf8").trim()); } catch {}
    if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) refuse(`another run of the check uses the folder ${dirname(path)} (pid ${pid}); when none runs, delete ${path}`);
    try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  refuse(`the lock of --state ${dirname(path)} could not be taken`);
}

function unlock(): void {
  const path = lockPath;
  lockPath = null;
  if (!path) return;
  try { if (readFileSync(path, "utf8").trim() === String(process.pid)) unlinkSync(path); } catch {}
}

const fixed = stateFolder(cli.state);
process.on("exit", unlock);
const logs: string[] = [];
const log = (line: string) => { logs.push(line); process.stderr.write(`  service: ${line}\n`); };
const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME ?? "" };
const children: ChildProcess[] = [];
let dir: string | null = null;
let template: BlanketTemplate | null = null;
let part: ProfilePart | null = null, linkStop: (() => Promise<void>) | null = null;
const server = pageServer({ log });
let cleaning: Promise<number> | null = null;

function ours(): number[] {
  const t = template, d = dir;
  const mine = mode === "run" ? (d ? (c: string) => c.includes(d) : null) : (t ? (c: string) => holdsArg(c, `--user-data-dir=${t.profile}`) : null);
  if (!mine) return [];
  let out = "";
  try { out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 5_000 }); } catch { return []; }
  return parsePs(out).filter((r) => r.pid !== process.pid && mine(r.command)).map((r) => r.pid);
}

function cleanup(): Promise<number> {
  return cleaning ??= (async () => {
    await Promise.race([part?.shutdown() ?? Promise.resolve(), sleep(20_000)]).catch(() => {});
    await Promise.race([linkStop?.() ?? Promise.resolve(), sleep(5_000)]).catch(() => {});
    await Promise.race([template?.shutdown() ?? Promise.resolve(), sleep(20_000)]).catch(() => {});
    await server.proxy.stop().catch(() => {});
    server.close();
    for (const c of children) { try { c.kill("SIGTERM"); } catch {} }
    for (const sig of ["SIGTERM", "SIGKILL"] as const) {
      const pids = ours();
      if (pids.length === 0) break;
      for (const pid of pids) { try { process.kill(pid, sig); } catch {} }
      for (const end = Date.now() + 5_000; ours().length && Date.now() < end;) await sleep(200);
    }
    const left = ours();
    say(left.length ? `left: ${left.length} process(es) of this check still run (pids ${left.join(", ")})${dir ? "; the temp folder stays" : ""}` : "left: no process of this check runs");
    if (left.length === 0 && dir) rmSync(dir, { recursive: true, force: true });
    unlock();
    return left.length;
  })();
}

const limitMs = mode === "setup" ? SETUP_WAIT_MS + SETUP_EXTRA_MS : LIMIT_MS;
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { say(`stopped by ${sig}`); void cleanup().then(() => process.exit(1)); });
const limit = setTimeout(() => { say(`the time limit (${limitMs / 1000} s) passed`); void cleanup().then(() => process.exit(1)); }, limitMs);

function prefsOf(profile: string): unknown[] {
  const out: unknown[] = [];
  for (const name of ["Secure Preferences", "Preferences"]) {
    try { out.push(JSON.parse(readFileSync(join(profile, "Default", name), "utf8"))); } catch {}
  }
  return out;
}

// BlanketTemplate keeps a failed set-up's reason private; its log line is the only place that names it.
const SETUP_FAILED = "blanket: the set-up of the blanket template did not finish: ";

async function setup(t: BlanketTemplate, version: () => string): Promise<number> {
  if (t.refresh()) { say("the template is ready; nothing to do"); return 0; }
  let v: string;
  try { v = version(); } catch (e) { say(`the set-up failed: ${SETUP_REASON.start(String((e as Error)?.message ?? e))}`); return 3; }
  say(`Google Chrome ${v}; the set-up of the agent template opens one Chrome window on this Mac's screen`);
  t.setup(async () => {});
  say(TEMPLATE_TEXT.settingUp(t.packageFolder));
  await t.running();
  if (t.state() === "ready" && t.refresh()) { say("the template is ready"); return 0; }
  const failed = logs.findLast((l) => l.startsWith(SETUP_FAILED));
  say(`the set-up failed: ${failed ? failed.slice(SETUP_FAILED.length) : `the template is ${t.state()}`}`);
  return 3;
}

async function main(): Promise<number> {
  const lib = await loadMacLib();
  if ("failed" in lib) return refused(lib.failed);
  const procs = new MacProcs(lib);
  const mac = macStart({ state: fixed });
  const pkg = new SharedPackageFolder({ write: () => mac.blanketPackage!(), differs: () => agentPackageDiffers(join(fixed, BLANKET_PACKAGE_FOLDER)), log });
  const launch = (profile: string, extra: readonly string[], q: { quiet: boolean; windowSwitches?: boolean }) =>
    ({ app: mac.app("", profile), args: macChromeArgs(profile, DEFAULT_CONFIG, 1280, 900, extra, q), chromeArgs: [] as string[] });
  const group = signalGroup(procs);
  const t = template = new BlanketTemplate({
    state: fixed, procs, log, kill: (pid, sig) => { try { group(pid, sig); } catch {} },
    launch: (profile, extra) => launch(profile, extra, { quiet: false }), open: (b, a, how) => mac.open(b, a, how), pkg,
    proxy: new AddressProxy({ log, prefix: "blanket", closed: true }),
  });
  if (mode === "setup") return setup(t, () => mac.app("", t.profile).version);

  if (!t.refresh()) {
    const files = prefsOf(t.profile);
    say(templateMissing(checkLoad(t.profile, t.packageFolder), files.length < 2 ? null : otherExtensions(files, RECEIVER_ID, COMPONENT_LOCATIONS), fixed));
    return 3;
  }
  const app = mac.app("", t.profile);
  const d = dir = realpathSync(mkdtempSync("/tmp/cw-"));
  chmodSync(d, 0o700);
  const state = join(d, "state"), run = join(d, "run");
  for (const x of [state, run]) mkdirSync(x, { mode: 0o700 });
  const peer = await selfTest(join(run, "link.sock"));
  if ("failed" in peer) return refused(`the peer reader's self test failed: ${peer.failed}`);
  say(`Google Chrome ${app.version}; the receiver is the pinned agent.crx; the agent template (setup's) holds its load; the profile's state folder is a new temp folder`);

  let port: { isUp(): boolean } | null = null;
  const kit = macProfileKit({
    state, linkSocket: join(run, "link.sock"), procs, reader: peer.reader, shim: { node: process.execPath, bin: BIN },
    launch, open: (b, a) => mac.open(b, a), template: t, pkg,
    giveBack: { member: () => ({ tick: () => {}, stop: () => {} }) },
    folder: { ensure: async () => null } as unknown as MacProfilesFolder,
    held: () => null, names: () => [],
    seeds: { first: () => false, read: async () => {}, write: async () => {} }, seedHostsOf: () => [], seedTarget: () => ({}) as never,
    model: () => ({ notReady: () => (port?.isUp() ? null : "the receiver is not linked"), named: () => true }),
    jobsSessions: undefined as unknown as SessionFiles, update: () => null, tcp: () => () => null, log,
    chrome: { proxy: server.proxy },
  })(KEY);
  port = kit.port;
  linkStop = () => kit.link.stop();
  part = new ProfilePart({ ...kit, key: KEY, log, event: () => {}, use: () => ({ inUse: false, quietFor: Infinity }), idleMs: () => 3_600_000 });
  const p = part;
  const wake = async (what: string) => {
    const r = await Promise.race([p.wake(), sleep(START_MS).then(() => "no ready start in 60 s")]);
    if (r !== null) throw new Error(`the ${what} start failed: ${r}`);
  };
  const openPage = (url: string) => {
    const c = spawn(kit.chrome.macApp()!.binary, [`--user-data-dir=${kit.paths.profile}`, url], { cwd: d, stdio: "ignore", env });
    children.push(c);
    c.on("error", () => {});
  };

  await wake("first");
  say(`the profile's Chrome runs (pid ${kit.chrome.chromeId()?.pid}), its receiver linked`);
  const results: CaseResult[] = [];
  for (const c of CASES) {
    const value = randomBytes(6).toString("hex");
    openPage(`http://close-wait.test/set?c=${c.name}&v=${value}`);
    if (!(await server.done(c.name))) throw new Error(`case ${c.name}: the set page did not load in ${PAGE_MS / 1000} s`);
    p.used();
    await sleep(USE_TO_STOP_MS);
    const from = logs.length, t0 = Date.now();
    await p.stopFor(c.why);
    const stopMs = Date.now() - t0;
    const waitedS = waitedOf(logs.slice(from));
    await wake(`case ${c.name}'s next`);
    openPage(`http://close-wait.test/read?c=${c.name}`);
    const report = await server.report(c.name);
    const r: CaseResult = { c, value, stopMs, waitedS, report };
    results.push(r);
    say(verdict(r).line);
  }
  const ok = results.every((r) => verdict(r).pass);
  say(ok ? "ok: the idle stop waited and kept the cookie and the localStorage value; the urgent stop did not wait" : "FAIL: see the lines above");
  return ok ? 0 : 1;
}

let code = 1;
try { code = await main(); }
catch (e) { say(`error: ${String((e as Error)?.message ?? e).slice(0, 300)}`); code = 1; }
finally {
  clearTimeout(limit);
  if ((await cleanup()) > 0 && code === 0) code = 1;
}
process.exit(code);
