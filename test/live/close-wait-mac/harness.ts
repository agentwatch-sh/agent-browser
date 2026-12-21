// The Mac close-wait check (C12, the stops on a Mac): one short unattended run on a Mac with Google Chrome, after the
// change that makes a stop that is not urgent wait for Chrome's last cookie write. A Mac Chrome keeps its profile after
// its last window, so close_all makes it write no cookies; only its commit timer does, at most 30 s after a change.
//
//   node test/live/close-wait-mac/harness.ts run
//
// It runs the service's real stop path: a repo profile's ProfilePart over the real Mac kit (profiles/mac-kit.ts: its
// MacProfileChrome through `open -n -g`, the copy of the agent template, its native link with the Mac's peer reader and
// the service's own host shim of this checkout), with the pinned receiver (agent.crx) in <state>/agent-package-blanket.
// Its state folder is a new temp folder (mode 0700); it uses no operator profile, no state of the box's agent browser
// and nothing in ~/.config/agentwatch/.
//
// The agent template needs the operator's one Load unpacked. This run has no operator, so it makes the template itself
// with CDP on its own temp template profile, as the job window check loaded the receiver on the Mac Studio: Google
// Chrome with --remote-debugging-pipe and --enable-unsafe-extension-debugging, Extensions.loadUnpacked of the package
// folder with incognito access, developer mode and the incognito allow through chrome://extensions' developerPrivate,
// then Browser.close, so Chrome itself writes its Secure Preferences. When the template's files do not then hold the
// load as the service needs it (blanket/template.ts, checkLoad: location 4, the folder, developer mode, the allow), the
// run exits 3 with the word template-refused and the reason: then this Chrome needs the operator's Load unpacked once
// (test/live/service-blanket-mac/check.ts makes such a template).
//
// The page is the check's own: the profile's Chrome reaches the network only through a SOCKS5 stand-in of its address
// proxy (parts.ts), which serves close-wait.test and refuses every other name. A page opens in the profile's Chrome by
// a second start of the app's binary on the same profile, which hands its URL to the running Chrome and exits.
//
//   case idle: the page sets a persistent cookie and a localStorage value; 1.5 s later the part stops the profile by
//     idle, which must wait about 30 s; the next start's read page must find both.
//   case stop: the same with the operator's stop, which is urgent: no wait; the cookie is expected lost.
//
// It prints one line per case and a last line, ok or FAIL. Exit: 0 when every case passed; 1 on a failed case, an error,
// the time limit or a process left; 2 for a refusal (not the Mac, node:ffi, the peer reader's self test); 3 for
// template-refused. A finally stops each process whose arguments hold the temp folder's path (SIGTERM, SIGKILL after
// 5 s), checks that none is left, and removes the temp folder. The opened page window can come to the front: the run
// is for an unattended Mac.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { parsePs } from "../../../src/agent.ts";
import { selfTest } from "../../../src/relay/peer.ts";
import { SharedPackageFolder } from "../../../src/service/blanket/package-folder.ts";
import { BlanketTemplate, checkLoad, COMPONENT_LOCATIONS } from "../../../src/service/blanket/template.ts";
import { BIN } from "../../../src/service/link/manifest.ts";
import { loadMacLib, MacProcs } from "../../../src/service/mac.ts";
import { agentPackageDiffers } from "../../../src/service/package/crx.ts";
import { RECEIVER_ID } from "../../../src/service/package/pins.ts";
import { macProfileKit, type MacProfilesFolder } from "../../../src/service/profiles/mac-kit.ts";
import { ProfilePart } from "../../../src/service/profiles/part.ts";
import { BLANKET_PACKAGE_FOLDER, macStart } from "../../../src/service/unit/mac-chrome.ts";
import type { SessionFiles } from "../../../src/service/unit/sessions.ts";
import { DEFAULT_CONFIG, macChromeArgs } from "../../../src/service/unit/unit.ts";
import { CASES, KEY, LIMIT_MS, PAGE_MS, START_MS, USE_TO_STOP_MS, otherExtensions, pageServer, splitFrames, verdict, waitedOf, type CaseResult } from "./parts.ts";

const say = (text: string) => process.stdout.write(`close-wait-mac: ${text}\n`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function refuse(text: string, code = 2): never { process.stderr.write(`close-wait-mac: ${text}\n`); process.exit(code); }

if (process.platform !== "darwin") refuse("this check runs on the Mac only (its pure parts run in test/close-wait-mac-harness.test.ts)");
if (process.argv[2] !== "run" || process.argv.length !== 3) refuse("usage: node test/live/close-wait-mac/harness.ts run");

/** A CDP client on Chrome's pipe (fd 3 to Chrome, fd 4 from it). */
class Pipe {
  private next = 1;
  private rest: Buffer = Buffer.alloc(0);
  private readonly waits = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly w: Writable;
  constructor(w: Writable, r: Readable) {
    this.w = w;
    const end = () => { for (const x of this.waits.values()) { clearTimeout(x.timer); x.reject(new Error("the pipe closed")); } this.waits.clear(); };
    w.on("error", end); r.on("error", end); r.on("close", end);
    r.on("data", (d: Buffer) => {
      let s;
      try { s = splitFrames(this.rest, d); } catch { end(); return; }
      this.rest = s.rest;
      for (const f of s.frames) {
        let m: any;
        try { m = JSON.parse(f); } catch { continue; }
        const x = typeof m?.id === "number" ? this.waits.get(m.id) : undefined;
        if (!x) continue;
        this.waits.delete(m.id);
        clearTimeout(x.timer);
        if (m.error) x.reject(new Error(String(m.error?.message ?? "error"))); else x.resolve(m.result ?? {});
      }
    });
  }
  send(method: string, params: object = {}, sessionId?: string, ms = 10_000): Promise<any> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waits.delete(id); reject(new Error("timeout")); }, ms);
      this.waits.set(id, { resolve, reject, timer });
      try { this.w.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); }
      catch { this.waits.delete(id); clearTimeout(timer); reject(new Error("the pipe closed")); }
    });
  }
}

const dir = realpathSync(mkdtempSync("/tmp/cw-"));
chmodSync(dir, 0o700);
const state = join(dir, "state"), run = join(dir, "run");
for (const d of [state, run]) mkdirSync(d, { mode: 0o700 });
const logs: string[] = [];
const log = (line: string) => { logs.push(line); process.stderr.write(`  service: ${line}\n`); };
const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME ?? "" };
const children: ChildProcess[] = [];
let part: ProfilePart | null = null, linkStop: (() => Promise<void>) | null = null;
const server = pageServer({ log });
let cleaning: Promise<number> | null = null;

/** The processes whose arguments hold the temp folder's path (only this run's). */
function ours(): number[] {
  let out = "";
  try { out = execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,command="], { encoding: "utf8", timeout: 5_000 }); } catch { return []; }
  return parsePs(out).filter((r) => r.pid !== process.pid && r.command.includes(dir)).map((r) => r.pid);
}

/** The finally: the part's own stop, then every process of the temp folder, the check of what is left, the folder. */
function cleanup(): Promise<number> {
  return cleaning ??= (async () => {
    await Promise.race([part?.shutdown() ?? Promise.resolve(), sleep(20_000)]).catch(() => {});
    await Promise.race([linkStop?.() ?? Promise.resolve(), sleep(5_000)]).catch(() => {});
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
    say(left.length ? `left: ${left.length} process(es) of the temp folder still run (pids ${left.join(", ")}); the folder stays` : "left: no process of this run runs");
    if (left.length === 0) rmSync(dir, { recursive: true, force: true });
    return left.length;
  })();
}

for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => { say(`stopped by ${sig}`); void cleanup().then(() => process.exit(1)); });
const limit = setTimeout(() => { say(`the time limit (${LIMIT_MS / 1000} s) passed`); void cleanup().then(() => process.exit(1)); }, LIMIT_MS);

/** The agent template by CDP on its own profile (the operator's Load unpacked, with no operator). Its why, or null. */
async function makeTemplate(template: BlanketTemplate, binary: string, pkg: SharedPackageFolder): Promise<string | null> {
  mkdirSync(join(template.profile, "Default"), { recursive: true, mode: 0o700 });
  writeFileSync(join(template.profile, "Default", "Preferences"), JSON.stringify({ extensions: { ui: { developer_mode: true } } }), { mode: 0o600 });
  pkg.beforeStart("the check's template");
  // The Mac Studio, 2026-12-21: with network and no proxy this template held another extension (`other`, which checkLoad
  // refuses); the suspect is an extension that Chrome downloads into a new profile (its default apps, a machine-wide or
  // policy list). The service's own set-up runs behind a proxy; here a closed port stands in for it, so no download comes.
  const args = [...macChromeArgs(template.profile, DEFAULT_CONFIG, 1280, 900, [], { quiet: true }), "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--disable-default-apps", "--proxy-server=socks5://127.0.0.1:9"];
  const chrome = spawn(binary, args, { cwd: dir, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
  children.push(chrome);
  chrome.on("error", () => {});
  const exited = new Promise<void>((r) => chrome.once("exit", () => r()));
  const p = new Pipe(chrome.stdio[3] as Writable, chrome.stdio[4] as Readable);
  try {
    try { await p.send("Browser.getVersion", {}, undefined, 20_000); } catch { return "the template's Chrome did not answer on its pipe"; }
    let r: any = null;
    for (const withParam of [true, false]) {
      r = await p.send("Extensions.loadUnpacked", { path: template.packageFolder, ...(withParam ? { enableInIncognito: true } : {}) }, undefined, 15_000).catch(() => null);
      if (r) break;
    }
    if (!r) return "Extensions.loadUnpacked failed (Google Chrome refused the receiver unpacked)";
    if (r.id !== RECEIVER_ID) return "the loaded extension's ID is not the receiver's";
    const id = JSON.stringify(RECEIVER_ID);
    const set = `(async () => { try { await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }); await chrome.developerPrivate.updateExtensionConfiguration({ extensionId: ${id}, incognitoAccess: true }); const i = await chrome.developerPrivate.getExtensionInfo(${id}); return !!(i && i.incognitoAccess && i.incognitoAccess.isActive); } catch (e) { return false; } })()`;
    let allowed = false;
    // Trap (the quiet-start check, 2026-12-07): a windowless Chrome refused a hidden target right after the load.
    for (const end = Date.now() + 10_000; !allowed && Date.now() < end;) {
      const t: string | null = (await p.send("Target.createTarget", { url: "chrome://extensions/", hidden: true }).catch(() => null))?.targetId ?? null;
      if (t === null) { await sleep(300); continue; }
      try {
        const s: string | null = (await p.send("Target.attachToTarget", { targetId: t, flatten: true }).catch(() => null))?.sessionId ?? null;
        if (s === null) continue;
        const ev = async (expression: string) => (await p.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, s).catch(() => null))?.result?.value;
        for (const e2 = Date.now() + 4_000; (await ev("typeof chrome === 'object' && !!chrome.developerPrivate")) !== true && Date.now() < e2;) await sleep(150);
        allowed = (await ev(set)) === true;
      } finally { await p.send("Target.closeTarget", { targetId: t }).catch(() => {}); }
    }
    if (!allowed) return "chrome://extensions did not turn on developer mode and the incognito allow";
    await p.send("Browser.close").catch(() => {});
    await Promise.race([exited, sleep(15_000)]);
  } finally {
    if (chrome.exitCode === null && chrome.signalCode === null) { try { process.kill(-chrome.pid!, "SIGTERM"); } catch {} await Promise.race([exited, sleep(5_000)]); }
    pkg.ended("the check's template");
  }
  template.refresh();
  const load = checkLoad(template.profile, template.packageFolder);
  if (load.ok) return null;
  const files = prefsOf(template.profile);
  const others = load.why !== "other" ? "" : files.length < 2 ? ": a preference file is unreadable" : `: ${otherExtensions(files, RECEIVER_ID, COMPONENT_LOCATIONS).join("; ") || "none listed"}`;
  return `the template's files do not hold the load as the service needs it (${load.why}${"reasons" in load && load.reasons ? `: ${load.reasons.join(",")}` : ""}${others})`;
}

function prefsOf(profile: string): unknown[] {
  const out: unknown[] = [];
  for (const name of ["Secure Preferences", "Preferences"]) {
    try { out.push(JSON.parse(readFileSync(join(profile, "Default", name), "utf8"))); } catch {}
  }
  return out;
}

async function main(): Promise<number> {
  const lib = await loadMacLib();
  if ("failed" in lib) refuse(lib.failed);
  const procs = new MacProcs(lib);
  const peer = await selfTest(join(run, "link.sock"));
  if ("failed" in peer) refuse(`the peer reader's self test failed: ${peer.failed}`);
  const mac = macStart({ state });
  const pkg = new SharedPackageFolder({ write: () => mac.blanketPackage!(), differs: () => agentPackageDiffers(join(state, BLANKET_PACKAGE_FOLDER)), log });
  const launch = (profile: string, extra: readonly string[], q: { quiet: boolean; windowSwitches?: boolean }) =>
    ({ app: mac.app("", profile), args: macChromeArgs(profile, DEFAULT_CONFIG, 1280, 900, extra, q), chromeArgs: [] as string[] });
  const template = new BlanketTemplate({
    state, procs, log, kill: (pid, sig) => { try { process.kill(pid, sig); } catch {} },
    // Its set-up never runs here (makeTemplate is the check's own), so its proxy never starts.
    launch: (profile, extra) => launch(profile, extra, { quiet: false }), open: (b, a, how) => mac.open(b, a, how), pkg,
    proxy: { start: async () => { throw new Error("no set-up in this check"); }, stop: async () => {}, listening: () => false },
  });
  const app = mac.app("", template.profile);
  say(`Google Chrome ${app.version}; the receiver is the pinned agent.crx; the state folder is a new temp folder`);
  const why = await makeTemplate(template, app.binary, pkg);
  if (why !== null) { say(`template-refused: ${why}`); return 3; }
  say("the agent template holds the receiver's load (made by CDP, no operator)");

  let port: { isUp(): boolean } | null = null;
  const kit = macProfileKit({
    state, linkSocket: join(run, "link.sock"), procs, reader: peer.reader, shim: { node: process.execPath, bin: BIN },
    launch, open: (b, a) => mac.open(b, a), template, pkg,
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
    const c = spawn(kit.chrome.macApp()!.binary, [`--user-data-dir=${kit.paths.profile}`, url], { cwd: dir, stdio: "ignore", env });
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
