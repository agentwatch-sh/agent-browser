// The Mac helper tab probe: one on-screen run on the Mac of `download`'s helper tab (README, "Redirect hops", the
// helper tab per mode; C11, one window per page, "A background tab on the Mac"). test/live/README.md, "The Mac helper
// tab probe", says what it measures, which windows it opens and how to read its JSON.
//
//   node test/live/mac-helper-tab-probe/probe.ts [--two-windows] [--popup]

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { homedir, hostname, release, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { AgentBrowser, type Tab } from "../../../src/browser.ts";
import { BIN, manifestPath, writeHostFiles } from "../../../src/service/link/manifest.ts";
import { folderExtensionId, unpackAgentPackage } from "../../../src/service/package/crx.ts";
import { RECEIVER_ID } from "../../../src/service/package/pins.ts";
import { runClass, type ToolRun } from "../../../src/service/signins/mac-tools.ts";
import { atEnd, done } from "../../temp-dirs.ts";
import { StandInDaemon } from "../agent-mode/daemon.ts";
import { wsPathKept, wsUrl } from "../agent-mode/external.ts";
import { callErrorClass, chromeVersionOf, FRONT_JXA, frontPid, GIVE_BACK_JXA, giveBackOf, jxaArgs } from "../mac-signin-window-probe/parts.ts";
import {
  CALL_MS, CASE_MIN_MS, CHROME_START_MS, CLOSE_WAIT_MS, COMMAND_MS, FRONT_SAMPLER_JXA, GIVE_BACK_MAX, HOLD_ENV, LINK_MS, LIST, MAC_CHROME, MAX_SOCKET_PATH,
  NOT_NORMAL_WINDOW, OSASCRIPT, PDF, PROBE_VERSION, QUICK_MS, RESERVE_MS, SCOPE, SCOPES, SETTLE_MS, SETUP_SETTLE_MS, STANDIN_BROWSER, TEXT_MAX, TIME_LIMIT_MS,
  USAGE, WATCH_SW, MAC_BUNDLE, downloadPrefs, downloadsCheck, sampledAfter, caseOneChecks, casePopupChecks, caseTwoChecks, checkResult, chromeArgs, clean, errorClass, extensionIdOf, factsOf, frontOf, holdMs,
  hostLetter, lineOf, maskResult, offHopText, outsideText, parseArgs, parseSampler, parsePs, passOf, planLines, resultOf, sameShim, scrub, shimsOf, siteAnswer,
  splitFrames, watchManifest,
  type CaseJson, type CaseName, type Check, type CommandJson, type Facts, type Meta, type Platform, type PsRow, type SiteRow, type WatchWindow,
} from "./parts.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const t0 = Date.now();
const elapsed = () => Date.now() - t0;
const HOLD = process.platform === "linux" && process.env[HOLD_ENV] !== undefined ? process.env[HOLD_ENV]! : null;
const HOLD_MS = HOLD !== null ? holdMs(HOLD) : null;
const timeLeft = () => TIME_LIMIT_MS - RESERVE_MS - elapsed();
const MAC = process.platform === "darwin";
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

let meta: Meta = { version: PROBE_VERSION, commit: "unknown", dirty: null };
let platform: Platform | null = null;
let stage = "args";
let cases: CaseName[] = ["one"];
let dir: string | null = null;
let server: Server | null = null;
let port = 0;
const words: string[] = [];
const chromes = new Set<ChildProcess>();
const tools = new Set<ChildProcess>();
let chromeStarts = 0, toolRuns = 0, killedGroups = 0;
let daemon: StandInDaemon | null = null;
const libs = new Set<AgentBrowser>();
let sampler: ChildProcess | null = null;
let samplerText = "";
let pipe: Pipe | null = null;
let chromeChild: ChildProcess | null = null;
let chromePid: number | null = null;
let twoId: string | null = null;
let front0: number | null = null;
let asks = 0;
let watchSession: string | null = null;
let chrome: Record<string, unknown> | null = null;
let receiver: Record<string, unknown> | null = null;
let watch: Record<string, unknown> | null = null;
let front: Record<string, unknown> | null = null;
const runs: Partial<Record<CaseName, CaseJson>> = {};
let checks: Check[] | null = null;
let dry: Record<string, unknown> | null = null;
let printed = false;
const shims = new Map<number, number>();
const siteRows: SiteRow[] = [];
let chromeDownloads = "";
let relaySock = "", url = "", stateCli = "", stateLib = "", allowFile = "", downloads = "";

const origin = (h: "a" | "b" | "c") => `http://${h}.localhost:${port}`;

function finish(o: { ok: boolean; reason: string | null; detail?: string | null; cleanup?: unknown }, code: number): void {
  if (printed) return;
  printed = true;
  const r = resultOf({ meta, platform, ok: o.ok, pass: checks ? passOf(checks) : null, stage, reason: o.reason, detail: o.detail ?? null, ms: elapsed(), cases,
    chrome, receiver, watch, front, runs: Object.keys(runs).length ? runs : null, checks, dry, cleanup: o.cleanup ?? null });
  const s = scrub(r, words);
  let out: Record<string, unknown> = { ...s.value, redacted: s.count };
  const bad = checkResult(out);
  if (bad) {
    const m = maskResult(out);
    const places = m.masked.join(", ").replace(/[^A-Za-z0-9 _.,<>\[\]]/g, "").slice(0, 300);
    const masked = { ...m.value, ok: false, detail: `the check masked: ${places}` };
    out = checkResult(masked) === null ? masked
      : { ...resultOf({ meta, platform, ok: false, pass: null, stage: "output", reason: "the result failed its check", detail: `the value at ${bad}`.replace(/[^A-Za-z0-9 .<>\[\]]/g, ""), ms: elapsed(), cases, cleanup: o.cleanup ?? null }), redacted: s.count };
    code = 1;
  }
  const lines = Array.isArray(out.checks) ? (out.checks as Check[]).map(lineOf) : [];
  if (lines.length) process.stderr.write(`${lines.join("\n")}\n`);
  setTimeout(() => process.exit(code), 2000).unref();
  process.stdout.write(`${JSON.stringify(out)}\n`, () => process.exit(code));
}

const running = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
function signalGroup(c: ChildProcess, sig: NodeJS.Signals): boolean {
  let had = false;
  if (c.pid) { try { process.kill(-c.pid, sig); had = true; } catch {} }
  try { c.kill(sig); } catch {}
  return had;
}

function cleanupSync(): { left: number; folderRemoved: boolean | null } {
  let left = 0;
  for (const c of chromes) { if (running(c)) left++; if (signalGroup(c, "SIGKILL")) killedGroups++; }
  for (const c of tools) { left++; signalGroup(c, "SIGKILL"); }
  if (sampler && running(sampler)) { left++; signalGroup(sampler, "SIGKILL"); }
  if (daemon && running(daemon.relay)) { left++; try { daemon.relay.kill("SIGKILL"); } catch {} }
  if (shims.size) {
    const rows = psRowsSync();
    for (const [pid, age] of shims) if (rows && sameShim(rows, pid, age, BIN)) { left++; try { process.kill(pid, "SIGKILL"); } catch {} }
  }
  try { server?.close(); server?.closeAllConnections(); } catch {}
  let folderRemoved: boolean | null = null;
  if (dir) { try { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch {} folderRemoved = !existsSync(dir); done(dir); }
  return { left, folderRemoved };
}

process.on("uncaughtException", (e) => crash(e));
process.on("unhandledRejection", (e) => crash(e));
function crash(e: unknown): void {
  if (printed) return;
  const c = cleanupSync();
  const kind = e instanceof Error && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : "Value";
  finish({ ok: false, reason: "an uncaught error stopped the probe", detail: `an uncaught ${kind}: ${clean(message(e), words)}`, cleanup: { atStop: true, leftAtStop: c.left, folderRemoved: c.folderRemoved } }, 1);
}
function stopAtLimit(reason: string): void {
  if (printed) return;
  const c = cleanupSync();
  finish({ ok: false, reason, cleanup: { atStop: true, leftAtStop: c.left, folderRemoved: c.folderRemoved } }, 1);
}
const hardTimer = setTimeout(() => stopAtLimit(`the time limit of ${TIME_LIMIT_MS / 1000} s for the whole run`), TIME_LIMIT_MS);
hardTimer.unref();

function runTool(cmd: string, args: readonly string[], ms: number, env?: NodeJS.ProcessEnv): Promise<ToolRun> {
  const start = Date.now();
  return new Promise((resolve) => {
    let stdout = "", stderr = "", timedOut = false, settled = false;
    let exit: number | null = null, signal: string | null = null;
    let c: ChildProcess;
    const settle = (r: { exit: number | null; signal: string | null; spawnError: string | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tools.delete(c);
      resolve({ ...r, timedOut, stopped: null, stdout, stderr, ms: Date.now() - start });
    };
    const timer = setTimeout(() => { timedOut = true; signalGroup(c, "SIGKILL"); setTimeout(() => settle({ exit, signal, spawnError: null }), 1000).unref(); }, ms);
    try { c = spawn(cmd, args, { cwd: dir ?? tmpdir(), detached: true, stdio: ["ignore", "pipe", "pipe"], ...(env ? { env } : {}) }); }
    catch (e) { clearTimeout(timer); return resolve({ exit: null, signal: null, timedOut: false, stopped: null, spawnError: (e as { code?: string }).code ?? "error", stdout: "", stderr: "", ms: 0 }); }
    tools.add(c);
    toolRuns++;
    c.stdout!.on("data", (d: Buffer) => { if (stdout.length < TEXT_MAX) stdout += d.toString("utf8").slice(0, TEXT_MAX - stdout.length); });
    c.stderr!.on("data", (d: Buffer) => { if (stderr.length < TEXT_MAX) stderr += d.toString("utf8").slice(0, TEXT_MAX - stderr.length); });
    c.on("error", (e) => settle({ exit: null, signal: null, spawnError: (e as { code?: string }).code ?? "error" }));
    c.on("exit", (code, sig) => { exit = code; signal = sig; setTimeout(() => settle({ exit, signal, spawnError: null }), 1000).unref(); });
    c.on("close", (code, sig) => settle({ exit: code ?? exit, signal: sig ?? signal, spawnError: null }));
  });
}

const PS = "/bin/ps", PS_ARGS = ["-A", "-o", "pid=,ppid=,etime=,command="];
function psRowsSync(): PsRow[] | null {
  try { return parsePs(execFileSync(PS, PS_ARGS, { encoding: "utf8", timeout: 2000, maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] })); } catch { return null; }
}
async function psRows(): Promise<PsRow[] | null> {
  const r = await runTool(PS, PS_ARGS, QUICK_MS);
  return runClass(r) === "ok" ? parsePs(r.stdout) : null;
}

function readMeta(): Meta {
  const git = (args: string[]) => {
    try { return execFileSync("git", ["--no-optional-locks", "-C", ROOT, ...args], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; }
  };
  const head = git(["rev-parse", "HEAD"]), status = git(["status", "--porcelain", "--untracked-files=no"]);
  return { version: PROBE_VERSION, commit: head && /^[0-9a-f]{40}$/.test(head) ? head : "unknown", dirty: status === null ? null : status.length > 0 };
}

const smallEnv = (): NodeJS.ProcessEnv => ({ HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: tmpdir() });

class CallError extends Error {}

class Pipe {
  private next = 1;
  private readonly waits = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private rest: Buffer = Buffer.alloc(0);
  closed = false;
  private readonly w: Writable;
  constructor(w: Writable, r: Readable) {
    this.w = w;
    w.on("error", () => this.close());
    r.on("error", () => this.close());
    r.on("close", () => this.close());
    r.on("data", (d: Buffer) => {
      let s: { frames: string[]; rest: Buffer };
      try { s = splitFrames(this.rest, d); } catch { this.close(); return; }
      this.rest = s.rest;
      for (const f of s.frames) this.frame(f);
    });
  }
  private frame(text: string): void {
    let m: any;
    try { m = JSON.parse(text); } catch { return; }
    if (typeof m?.id !== "number") return;
    const w = this.waits.get(m.id);
    if (!w) return;
    this.waits.delete(m.id);
    clearTimeout(w.timer);
    if (m.error) w.reject(new CallError(String(m.error?.message ?? "error")));
    else w.resolve(m.result ?? {});
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waits.values()) { clearTimeout(w.timer); w.reject(new CallError("the pipe closed")); }
    this.waits.clear();
  }
  send(method: string, params: object = {}, sessionId?: string, ms = CALL_MS): Promise<any> {
    if (this.closed) return Promise.reject(new CallError("the pipe closed"));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waits.delete(id); reject(new CallError("timeout")); }, ms);
      this.waits.set(id, { resolve, reject, timer });
      try { this.w.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`); }
      catch { this.waits.delete(id); clearTimeout(timer); reject(new CallError("the pipe closed")); }
    });
  }
}

function startOnPipe(bin: string, args: string[], env: NodeJS.ProcessEnv): { c: ChildProcess; pipe: Pipe } {
  const c = spawn(bin, args, { cwd: dir!, detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env });
  chromes.add(c);
  chromeStarts++;
  c.on("error", () => {});
  return { c, pipe: new Pipe(c.stdio[3] as Writable, c.stdio[4] as Readable) };
}

async function stopChrome(c: ChildProcess, p: Pipe, waitMs = CLOSE_WAIT_MS): Promise<{ how: string; groupLeft: boolean }> {
  let how = "gone";
  if (running(c)) {
    await p.send("Browser.close", {}, undefined, Math.min(3000, waitMs)).catch(() => {});
    const end = Date.now() + waitMs;
    while (running(c) && Date.now() < end) await sleep(50);
    how = "closed";
    if (running(c)) {
      signalGroup(c, "SIGTERM");
      const end2 = Date.now() + 2000;
      while (running(c) && Date.now() < end2) await sleep(50);
      how = "terminated";
      if (running(c)) { signalGroup(c, "SIGKILL"); how = "killed"; const end3 = Date.now() + 2000; while (running(c) && Date.now() < end3) await sleep(50); }
    }
  }
  p.close();
  let groupLeft = false;
  if (c.pid) { try { process.kill(-c.pid, 0); groupLeft = true; process.kill(-c.pid, "SIGKILL"); killedGroups++; } catch {} }
  if (!running(c)) chromes.delete(c);
  return { how, groupLeft };
}

function startSite(): Promise<void> {
  return new Promise((resolve, reject) => {
    server = createServer((req, res) => {
      const remote = req.socket.remoteAddress ?? "";
      if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1") { res.writeHead(403); res.end(); return; }
      const host = req.headers.host;
      siteRows.push({ host: hostLetter(host, port), path: req.url ?? "/", mode: (req.headers["sec-fetch-mode"] as string | undefined) ?? null });
      req.resume();
      const a = siteAnswer(req.url ?? "/", host, port);
      res.writeHead(a.status, a.headers);
      res.end(a.body);
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { port = (server!.address() as { port: number }).port; resolve(); });
  });
}

function get(path: string, host: string): Promise<{ status: number; to: string | null; body: Buffer } | { failed: string }> {
  return new Promise((resolve) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET", headers: { host }, timeout: 3000 }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => {
        let to: string | null = null;
        try { to = res.headers.location ? hostLetter(new URL(res.headers.location).host, port) : null; } catch { to = "bad"; }
        resolve({ status: res.statusCode ?? 0, to, body: Buffer.concat(parts) });
      });
    });
    req.on("error", (e) => resolve({ failed: clean((e as { code?: string }).code ?? "error") }));
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function readFront(): Promise<number | null> {
  if (!MAC) return null;
  return frontPid(await runTool(OSASCRIPT, jxaArgs(FRONT_JXA), QUICK_MS, smallEnv()));
}
const lastFront = (): number | null => parseSampler(samplerText).samples.at(-1)?.pid ?? null;

async function giveBackIfTaken(): Promise<boolean> {
  if (!MAC || !front0 || front0 === chromePid || asks >= GIVE_BACK_MAX) return false;
  const now = sampler && running(sampler) ? lastFront() : await readFront();
  if (now !== chromePid) return false;
  asks++;
  giveBackOf(await runTool(OSASCRIPT, jxaArgs(GIVE_BACK_JXA, [String(front0)]), QUICK_MS, smallEnv()));
  await sleep(400);
  return true;
}

function startSampler(): void {
  sampler = spawn(OSASCRIPT, jxaArgs(FRONT_SAMPLER_JXA, [String(TIME_LIMIT_MS), String(chromePid), MAC_BUNDLE]), { cwd: dir!, detached: true, stdio: ["ignore", "pipe", "ignore"], env: smallEnv() });
  sampler.on("error", () => {});
  sampler.stdout!.on("data", (d: Buffer) => { if (samplerText.length < TEXT_MAX) samplerText += d.toString("utf8"); });
}

async function evaluate(session: string, expression: string, awaitPromise = false): Promise<any> {
  const r = await pipe!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise }, session);
  if (r?.exceptionDetails) throw new CallError("a script of the probe failed");
  return r?.result?.value;
}

async function devModeOn(): Promise<string> {
  let target: string | null = null;
  try {
    target = (await pipe!.send("Target.createTarget", { url: "chrome://extensions/", background: true })).targetId as string;
    const s = (await pipe!.send("Target.attachToTarget", { targetId: target, flatten: true })).sessionId as string;
    let ready = false;
    for (const e = Date.now() + 5000; !ready && Date.now() < e;) { ready = (await evaluate(s, "typeof chrome === 'object' && !!chrome.developerPrivate").catch(() => false)) === true; if (!ready) await sleep(150); }
    if (!ready) return "no developerPrivate";
    return await evaluate(s, "(async () => { try { await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }); return 'ok'; } catch (e) { return 'refused'; } })()", true);
  } catch (e) { return `failed: ${callErrorClass(message(e))}`; }
  finally { if (target) await pipe!.send("Target.closeTarget", { targetId: target }).catch(() => {}); }
}

async function loadUnpacked(path: string): Promise<{ load: string; id: string | null }> {
  try { const r = await pipe!.send("Extensions.loadUnpacked", { path }, undefined, 15_000); return { load: "ok", id: typeof r?.id === "string" ? r.id : null }; }
  catch (e) { return { load: callErrorClass(message(e)), id: null }; }
}

// An extension's worker stays up while a CDP session is attached to it (no idle stop): the probe keeps this one.
async function watchWorker(id: string): Promise<string | null> {
  for (const e = Date.now() + 6000; Date.now() < e;) {
    const t = await pipe!.send("Target.getTargets", {}).catch(() => null);
    const sw = (t?.targetInfos ?? []).find((i: any) => i?.type === "service_worker" && i.url === `chrome-extension://${id}/sw.js`);
    if (sw) {
      const session = (await pipe!.send("Target.attachToTarget", { targetId: sw.targetId, flatten: true }).catch(() => null))?.sessionId ?? null;
      if (session) {
        for (const e2 = Date.now() + 2000; Date.now() < e2;) { if ((await evaluate(session, "typeof self.watch === 'object'").catch(() => false)) === true) return session; await sleep(100); }
      }
    }
    await sleep(250);
  }
  return null;
}

async function watchCall(expression: string): Promise<any> {
  if (!watchSession || !pipe) return null;
  return evaluate(watchSession, expression, true).catch(() => null);
}
const snapshot = async (): Promise<{ boot: string; windows: WatchWindow[] } | null> => watchCall("self.watch.snapshot()");

async function windowOfUrl(part: string): Promise<{ id: number; type: string | null } | null> {
  const tabs = await daemon!.ask("tabs.query", [{}]).catch(() => null);
  const t = Array.isArray(tabs) ? tabs.find((x: any) => typeof x?.url === "string" && x.url.includes(part)) : null;
  if (!t || !Number.isInteger(t.windowId)) return null;
  const w = await daemon!.ask("windows.get", [t.windowId]).catch(() => null);
  return { id: t.windowId, type: typeof w?.type === "string" ? w.type : null };
}

type Answer = { ok: boolean | null; code: string | null; message: string | null; value: any; ms: number };

async function cli(args: string[], cdpUrl = url): Promise<Answer> {
  const r = await runTool(process.execPath, ["--disable-sigusr1", BIN, ...args, "--cdp-url", cdpUrl, "--state-dir", stateCli, "--allowlist", allowFile, "--json"], COMMAND_MS, smallEnv());
  let j: any = null;
  try { j = JSON.parse(r.stdout.trim().split("\n").at(-1) ?? ""); } catch {}
  if (!j || typeof j.ok !== "boolean") return { ok: null, code: null, message: `no answer (${runClass(r)})`, value: null, ms: r.ms };
  return j.ok ? { ok: true, code: null, message: null, value: j, ms: r.ms } : { ok: false, code: String(j.error?.code ?? ""), message: String(j.error?.message ?? ""), value: null, ms: r.ms };
}

async function lib<T>(fn: () => Promise<T>): Promise<Answer> {
  const start = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const value = await Promise.race([fn(), new Promise<never>((_, j) => { timer = setTimeout(() => j(new Error("timeout")), COMMAND_MS); })]);
    return { ok: true, code: null, message: null, value, ms: Date.now() - start };
  } catch (e) {
    return { ok: false, code: typeof (e as { code?: unknown }).code === "string" ? (e as { code: string }).code : null, message: message(e), value: null, ms: Date.now() - start };
  } finally { clearTimeout(timer); }
}

async function measure(window: number | null, run: () => Promise<Answer>): Promise<{ answer: Answer; facts: Facts }> {
  const before = await snapshot(), mark = await watchCall("self.watch.mark()");
  const siteFrom = siteRows.length, opsFrom = daemon!.log.length, start = Date.now();
  const answer = await run();
  await sleep(SETTLE_MS);
  const since = mark ? await watchCall(`self.watch.since(${Number(mark.seq)})`) : null;
  const after = await snapshot();
  const end = Date.now();
  for (const e = end + 2000; sampler && running(sampler) && !sampledAfter(parseSampler(samplerText), end) && Date.now() < e;) await sleep(50);
  const restarted = !mark || !since || since.boot !== mark.boot || before?.boot !== mark.boot || after?.boot !== mark.boot;
  return {
    answer,
    facts: factsOf({ before: before?.windows ?? null, after: after?.windows ?? null, events: since?.events ?? null, restarted, window,
      sampler: sampler ? parseSampler(samplerText) : null, alive: !!sampler && running(sampler), t0: start, t1: end, chromePid, site: siteRows.slice(siteFrom), ops: daemon!.log.slice(opsFrom) }),
  };
}

const commandJson = (m: { answer: Answer; facts: Facts }, more: Partial<CommandJson>): CommandJson => ({
  ok: m.answer.ok, code: m.answer.code, class: m.answer.ok === false ? errorClass(m.answer.message ?? "") : null, text: null,
  status: Number.isInteger(m.answer.value?.status) ? m.answer.value.status : null, bytes: Number.isInteger(m.answer.value?.bytes) ? m.answer.value.bytes : null,
  fileRight: null, fileLeft: null, ms: m.answer.ms, facts: m.facts, ...more,
});
const fileIs = (path: string, want: Buffer) => { try { return readFileSync(path).equals(want); } catch { return false; } };

async function settleSetup(): Promise<void> {
  await sleep(SETUP_SETTLE_MS);
  if (await giveBackIfTaken()) await sleep(300);
}

async function caseOne(): Promise<CaseJson> {
  const r: CaseJson = { setup: "ok", commands: { on: null, off: null }, window: null, windowType: null };
  const opened = await cli(["open", `${origin("a")}/opener?c=one`, "--name", "opener"]);
  if (opened.ok !== true) { r.setup = `open: ${opened.ok === null ? "no answer" : errorClass(opened.message ?? "")}`; return r; }
  await settleSetup();
  const w = await windowOfUrl("/opener?c=one");
  r.window = w?.id ?? null; r.windowType = w?.type ?? null;
  const onPath = join(downloads, "on.pdf"), offPath = join(downloads, "off.pdf"), offUrl = `${origin("a")}/hop-off?d=2`;
  const on = await measure(r.window, () => cli(["download", "opener", `${origin("a")}/hop-on?d=1`, onPath]));
  r.commands.on = commandJson(on, { fileRight: fileIs(onPath, PDF) });
  const off = await measure(r.window, () => cli(["download", "opener", offUrl, offPath]));
  r.commands.off = commandJson(off, { text: off.answer.message === offHopText(offUrl), fileLeft: existsSync(offPath) || existsSync(`${offPath}.part`) });
  await cli(["close", "opener"]);
  return r;
}

async function connectLib(): Promise<AgentBrowser> {
  const b = await AgentBrowser.connect({ stateDir: stateLib, cdpUrl: url, allow: [...LIST], log: () => {} });
  libs.add(b);
  return b;
}

async function caseTwo(): Promise<{ json: CaseJson; id: string | null }> {
  const r: CaseJson = { setup: "ok", commands: { download: null }, window: null, windowType: null };
  let id: string | null = null;
  let b: AgentBrowser | null = null;
  const opened: Tab[] = [];
  try {
    b = await connectLib();
    const x = await b.open(`${origin("a")}/opener?c=two`);
    opened.push(x);
    const y = await b.open(`${origin("a")}/opener?c=two-last`, { newWindow: true });
    opened.push(y);
    await settleSetup();
    const wx = await b.windowOf(x.targetId), wy = await b.windowOf(y.targetId);
    r.window = wy;
    r.windowType = (await windowOfUrl("/opener?c=two-last"))?.type ?? null;
    if (wx === wy) { r.setup = "the two tabs are in one window"; return { json: r, id }; }
    id = x.targetId.slice(0, 8);
    const path = join(downloads, "two.pdf");
    const m = await measure(wy, () => lib(() => x.download(`${origin("a")}/hop-on?d=3`, path)));
    r.commands.download = commandJson(m, { text: m.answer.message === outsideText(id), fileLeft: existsSync(path) });
  } catch (e) {
    if (!r.commands.download) r.setup = `set-up: ${errorClass(message(e))}`;
  } finally {
    for (const t of opened.reverse()) await lib(() => t.close());
    if (b) { await b.disconnect().catch(() => {}); libs.delete(b); }
  }
  return { json: r, id };
}

async function casePopup(): Promise<CaseJson> {
  const r: CaseJson = { setup: "ok", commands: { download: null }, window: null, windowType: null };
  let b: AgentBrowser | null = null;
  const opened: Tab[] = [];
  try {
    b = await connectLib();
    const x = await b.open(`${origin("a")}/opener?c=popup`);
    opened.push(x);
    await x.click("#popup");
    let target: string | null = null;
    for (const e = Date.now() + 10_000; !target && Date.now() < e;) {
      const { targetInfos } = await b.conn.send("Target.getTargets");
      target = (targetInfos as { type: string; url: string; targetId: string }[]).find((t) => t.type === "page" && t.url === `${origin("a")}/popup`)?.targetId ?? null;
      if (!target) await sleep(200);
    }
    if (!target) { r.setup = "the popup did not open"; return r; }
    const p = await b.attach(target);
    opened.push(p);
    await settleSetup();
    r.window = await b.windowOf(target);
    r.windowType = (await windowOfUrl("/popup"))?.type ?? null;
    if (r.windowType !== "popup") { r.setup = `the popup's window is not a popup window (${r.windowType ?? "not read"})`; return r; }
    const path = join(downloads, "popup.pdf");
    const m = await measure(null, () => lib(() => p.download(`${origin("a")}/report.pdf?d=4`, path)));
    r.commands.download = commandJson(m, { text: (m.answer.message ?? "").includes(NOT_NORMAL_WINDOW), fileLeft: existsSync(path) });
  } catch (e) {
    if (!r.commands.download) r.setup = `set-up: ${errorClass(message(e))}`;
  } finally {
    for (const t of opened.reverse()) await lib(() => t.close());
    if (b) { await b.disconnect().catch(() => {}); libs.delete(b); }
  }
  return r;
}

meta = readMeta();
words.push(homedir(), ROOT, ROOT.replace(/\/$/, ""), tmpdir(), process.execPath);
try { words.push(userInfo().username); } catch {}
try { const h = hostname(); words.push(h, h.split(".")[0]); } catch {}
platform = { os: process.platform, arch: process.arch, node: process.versions.node, release: release() };
const parsed = parseArgs(process.argv.slice(2));
if ("error" in parsed) {
  process.stderr.write(`mac-helper-tab-probe: ${parsed.error}\n${USAGE}\n`);
  finish({ ok: false, reason: `a bad argument: ${parsed.error}` }, 2);
} else if (HOLD !== null && HOLD_MS === null) {
  process.stderr.write(`mac-helper-tab-probe: ${HOLD_ENV} must be a whole number of ms from 1000 to 30000\n`);
  finish({ ok: false, reason: `${HOLD_ENV} names no time limit that the seam may take` }, 2);
} else {
  cases = parsed.cases;
  await main().catch(crash);
}

async function main(): Promise<void> {
  stage = "platform";
  if (!MAC && process.platform !== "linux") return finish({ ok: false, reason: `not the Mac: the probe has no run for ${clean(process.platform)}` }, 0);
  if (MAC) process.stderr.write(`${planLines(cases).join("\n")}\n`);

  stage = "folder";
  dir = mkdtempSync(join(tmpdir(), "abhtp-"));
  atEnd(dir, () => { cleanupSync(); });
  words.push(dir);
  try { words.push(realpathSync(dir)); } catch {}
  relaySock = join(dir, "relay.sock");
  const linkSock = join(dir, "link.sock");
  if (!wsPathKept(relaySock) || Buffer.byteLength(linkSock) > MAX_SOCKET_PATH || Buffer.byteLength(relaySock) > MAX_SOCKET_PATH)
    return end("the temp folder's path cannot carry the relay's socket (its characters or its length)");
  url = wsUrl(relaySock, SCOPE);
  stateCli = join(dir, "state-cli"); stateLib = join(dir, "state-lib"); downloads = join(dir, "downloads"); allowFile = join(dir, "allow.json");
  for (const d of [stateCli, stateLib, downloads]) mkdirSync(d, { mode: 0o700 });
  writeFileSync(allowFile, JSON.stringify({ allow: [...LIST] }), { mode: 0o600 });

  stage = "receiver";
  const recvDir = join(dir, "agent-package");
  const pkg = unpackAgentPackage(recvDir);
  receiver = { version: pkg.version, idMatch: folderExtensionId(recvDir) === RECEIVER_ID, devMode: null, load: null, loadedId: null, link: null, linkMs: null, hosts: null, hellos: null };

  stage = "watch";
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const der = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const watchId = extensionIdOf(der), watchDir = join(dir, "watch");
  mkdirSync(watchDir, { mode: 0o700 });
  writeFileSync(join(watchDir, "manifest.json"), watchManifest(der.toString("base64")), { mode: 0o600 });
  writeFileSync(join(watchDir, "sw.js"), WATCH_SW, { mode: 0o600 });
  watch = { load: null, idMatch: null, worker: null };

  stage = "site";
  await startSite();

  stage = "host";
  const profile = join(dir, "profile");
  mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 });
  chromeDownloads = join(dir, "chrome-downloads");
  mkdirSync(chromeDownloads, { mode: 0o700 });
  writeFileSync(join(profile, "Default", "Preferences"), downloadPrefs(chromeDownloads), { mode: 0o600 });
  const host = writeHostFiles({ state: dir, profile, socket: linkSock });

  stage = "daemon";
  daemon = new StandInDaemon({ daemonSocket: linkSock, relaySocket: relaySock, relayBin: BIN, scopes: SCOPES, relayLog: () => {} });
  for (const e = Date.now() + 10_000; !existsSync(relaySock) && running(daemon.relay) && Date.now() < e;) await sleep(100);
  if (!existsSync(relaySock)) return end("the relay did not start");

  if (!MAC) {
    stage = "dry";
    dry = await dryRun(recvDir, watchDir, watchId, host);
    return end("not the Mac (linux): the dry run made the folder, the receiver's package, the watch extension, the host files, the site, the stand-in daemon and the relay, checked the site, ran the pipe client against a stand-in browser and stopped it both ways; the Chrome run needs the Mac");
  }

  stage = "chrome";
  chrome = { found: existsSync(MAC_CHROME), started: false, start: null, version: null, ms: null, giveBack: null };
  if (!chrome.found) return end("Google Chrome is not in the Applications folder");
  front0 = await readFront();
  const started = Date.now();
  const launched = startOnPipe(MAC_CHROME, chromeArgs(profile, `http://127.0.0.1:${port}/start`), smallEnv());
  pipe = launched.pipe;
  chromeChild = launched.c;
  chromePid = launched.c.pid ?? null;
  try {
    const v = await pipe.send("Browser.getVersion", {}, undefined, CHROME_START_MS);
    Object.assign(chrome, { started: true, start: "ok", version: chromeVersionOf(v?.product), ms: Date.now() - started });
  } catch (e) {
    chrome.start = callErrorClass(message(e));
    return end("the probe's Chrome did not start or answer on its pipe");
  }
  front = { start: frontOf(front0, chromePid), sampler: null, agent: null, samples: null, beats: null, asks: 0 };
  if (front0 && front0 !== chromePid) {
    let took = false;
    for (const e = Date.now() + 3000; Date.now() < e;) { if ((await readFront()) === chromePid) { took = true; break; } await sleep(150); }
    if (took) await giveBackIfTaken();
    chrome.giveBack = { took, back: frontOf(await readFront(), chromePid) };
  }

  stage = "extensions";
  receiver.devMode = await devModeOn();
  const rl = await loadUnpacked(recvDir);
  receiver.load = rl.load; receiver.loadedId = rl.id === null ? null : rl.id === RECEIVER_ID;
  const wl = await loadUnpacked(watchDir);
  watch.load = wl.load; watch.idMatch = wl.id === null ? null : wl.id === watchId;
  if (wl.load === "ok") { watchSession = await watchWorker(watchId); watch.worker = watchSession ? "ok" : "no worker"; }
  if (rl.load !== "ok") return end("the receiver did not load");

  stage = "link";
  const linkStart = Date.now();
  receiver.link = await daemon.linkUp(LINK_MS);
  receiver.linkMs = Date.now() - linkStart;
  receiver.hosts = daemon.log.filter((l) => / host connected$/.test(l)).length;
  receiver.hellos = daemon.log.filter((l) => / hello v/.test(l)).length;
  if (!receiver.link) return end("the receiver did not link to the stand-in daemon");
  const rows = await psRows();
  if (rows && chromePid) for (const pid of shimsOf(rows, chromePid, BIN)) shims.set(pid, rows.find((r) => r.pid === pid)!.ageS);
  await sleep(500);

  stage = "sampler";
  startSampler();
  for (const e = Date.now() + 5000; !parseSampler(samplerText).samples.length && running(sampler!) && Date.now() < e;) await sleep(50);
  front.sampler = parseSampler(samplerText).samples.length ? "ok" : running(sampler!) ? "no sample" : "ended";
  front.agent = parseSampler(samplerText).agent;

  for (const c of cases) {
    stage = `case-${c}`;
    if (c !== "one" && timeLeft() < CASE_MIN_MS) { runs[c] = { setup: "skipped: the run's time limit is near", commands: {}, window: null, windowType: null }; continue; }
    try {
      if (c === "one") runs.one = await caseOne();
      if (c === "two") { const t = await caseTwo(); runs.two = t.json; twoId = t.id; }
      if (c === "popup") runs.popup = await casePopup();
    } catch (e) {
      runs[c] = { setup: `an error: ${errorClass(message(e))}`, commands: runs[c]?.commands ?? {}, window: null, windowType: null };
    }
  }
  return end(null);
}

async function dryRun(recvDir: string, watchDir: string, watchId: string, host: { wrapper: string; manifest: string }): Promise<Record<string, unknown>> {
  const manifest = (() => { try { return JSON.parse(readFileSync(manifestPath(join(dir!, "profile")), "utf8")); } catch { return null; } })();
  const watchKey = (() => { try { return JSON.parse(readFileSync(join(watchDir, "manifest.json"), "utf8")).key as string; } catch { return null; } })();
  const out: Record<string, unknown> = {
    receiver: { idFromKey: folderExtensionId(recvDir) === RECEIVER_ID },
    watch: { idFromKey: watchKey !== null && extensionIdOf(Buffer.from(watchKey, "base64")) === watchId, worker: readFileSync(join(watchDir, "sw.js"), "utf8") === WATCH_SW },
    host: { wrapper: (statSync(host.wrapper).mode & 0o777) === 0o700, manifest: manifest?.path === host.wrapper && JSON.stringify(manifest?.allowed_origins) === JSON.stringify([`chrome-extension://${RECEIVER_ID}/`]),
      downloads: (() => { try { return JSON.parse(readFileSync(join(dir!, "profile", "Default", "Preferences"), "utf8")).download?.default_directory === chromeDownloads; } catch { return false; } })() },
  };
  const g = async (path: string, h: string) => { const r = await get(path, h); return "failed" in r ? r : { status: r.status, to: r.to, pdf: r.body.equals(PDF) }; };
  out.site = {
    start: await g("/start", `127.0.0.1:${port}`), opener: await g("/opener?c=dry", `a.localhost:${port}`), pdf: await g("/report.pdf", `c.localhost:${port}`),
    hopOn: await g("/hop-on", `a.localhost:${port}`), hopOff: await g("/hop-off", `a.localhost:${port}`), wrongHost: await g("/opener", `localhost:${port}`), missing: await g("/x", `a.localhost:${port}`),
  };
  out.relay = { socket: existsSync(relaySock), running: running(daemon!.relay) };
  // With no receiver the relay answers 503 (not ready): the CLI's and the library's flags reach it.
  const c = await cli(["tabs"]);
  const l = await lib(() => connectLib());
  const none = await cli(["tabs"], wsUrl(join(dir!, "none.sock"), SCOPE));
  out.wiring = { cli: c.ok === false ? c.code : String(c.ok), lib: l.ok === false ? l.code : String(l.ok), cliClass: c.ok === false ? errorClass(c.message ?? "") : null,
    cli503: /HTTP 503/.test(c.message ?? ""), lib503: /HTTP 503/.test(l.message ?? ""), noSocket503: /HTTP 503/.test(none.message ?? ""), noSocketClass: none.ok === false ? errorClass(none.message ?? "") : null };
  stage = "dry-pipe";
  const env = { PATH: "/usr/bin:/bin" };
  const a = startOnPipe(process.execPath, ["-e", STANDIN_BROWSER], env);
  const version = chromeVersionOf((await a.pipe.send("Browser.getVersion")).product);
  const unknown = await a.pipe.send("Target.getTargets").then(() => "answered", (e) => callErrorClass(message(e)));
  const closes = await stopChrome(a.c, a.pipe, 1000);
  const b = startOnPipe(process.execPath, ["-e", STANDIN_BROWSER, "stay"], env);
  await b.pipe.send("Browser.getVersion");
  const stays = await stopChrome(b.c, b.pipe, 300);
  const late = await b.pipe.send("Browser.getVersion").then(() => "answered", (e) => callErrorClass(message(e)));
  out.pipe = { version, unknown, closes, stays, late };
  stage = "dry";
  if (HOLD_MS !== null) {
    stage = "dry-hold";
    const h = startOnPipe(process.execPath, ["-e", STANDIN_BROWSER, "stay"], env);
    await h.pipe.send("Browser.getVersion");
    process.stderr.write(`dry-hold: stand-in pid ${h.c.pid} relay pid ${daemon!.relay.pid}\n`);
    // The seam's limit counts from here, not from the start: the dry run before it takes seconds more on a loaded box.
    const holdLimit = HOLD_MS;
    setTimeout(() => stopAtLimit(`the time limit of ${holdLimit / 1000} s for the dry hold`), holdLimit);
    setInterval(() => {}, 1000);
    await new Promise<never>(() => {});
  }
  return out;
}

async function end(notRun: string | null): Promise<void> {
  const at = stage;
  stage = "cleanup";
  for (const b of libs) await b.disconnect().catch(() => {});
  libs.clear();
  if (sampler && running(sampler)) { signalGroup(sampler, "SIGTERM"); for (const e = Date.now() + 2000; running(sampler) && Date.now() < e;) await sleep(50); if (running(sampler)) signalGroup(sampler, "SIGKILL"); }
  if (front && sampler) { const r = parseSampler(samplerText); Object.assign(front, { samples: r.samples.length, beats: r.beats.length, windowReads: r.windows.length }); }
  if (front) front.asks = asks;
  let relayExit: number | null = null;
  if (daemon) relayExit = await daemon.stop().catch(() => null);
  if (chromeChild && pipe && chrome) chrome.stopped = await stopChrome(chromeChild, pipe);
  let shimsLeft = 0;
  if (shims.size) {
    await sleep(1000);
    const rows = await psRows();
    const left = rows ? [...shims].filter(([pid, age]) => sameShim(rows, pid, age, BIN)).map(([pid]) => pid) : [];
    for (const pid of left) { try { process.kill(pid, "SIGTERM"); } catch {} }
    if (left.length) await sleep(1000);
    const rows2 = await psRows();
    for (const pid of left) if (rows2 && sameShim(rows2, pid, shims.get(pid)!, BIN)) { shimsLeft++; try { process.kill(pid, "SIGKILL"); } catch {} }
  }
  const leftAtEnd = [...chromes].filter(running).length + tools.size + (sampler && running(sampler) ? 1 : 0) + (daemon && running(daemon.relay) ? 1 : 0);
  for (const c of chromes) signalGroup(c, "SIGKILL");
  for (const c of tools) signalGroup(c, "SIGKILL");
  await new Promise<void>((r) => { if (!server) return r(); server.close(() => r()); server.closeAllConnections(); });
  server = null;
  let stray: number | null = null;
  if (chromeDownloads) { try { stray = readdirSync(chromeDownloads).length; } catch {} }
  rmSync(dir!, { recursive: true, force: true, maxRetries: 3 });
  const folderRemoved = !existsSync(dir!);
  done(dir!);
  const cleanup = { chromes: chromeStarts, tools: toolRuns, killedGroups, relayExit, shims: shims.size, shimsLeft, leftAtEnd, folderRemoved };
  if (MAC && runs.one) {
    checks = [...caseOneChecks(runs.one ?? null), ...(cases.includes("two") ? caseTwoChecks(runs.two ?? null, twoId) : []), ...(cases.includes("popup") ? casePopupChecks(runs.popup ?? null) : []),
      downloadsCheck(chromeStarts > 0 ? stray : null)];
  }
  const tidy = leftAtEnd === 0 && folderRemoved && shimsLeft === 0;
  if (notRun) { stage = at; return finish({ ok: false, reason: notRun, cleanup }, 0); }
  if (!tidy) return finish({ ok: false, reason: "a Chrome, a tool, the relay, a host shim or the folder was left at the end", cleanup }, 0);
  const unrun = cases.filter((c) => runs[c]?.setup !== "ok");
  stage = "done";
  finish({ ok: unrun.length === 0, reason: unrun.length ? `the set-up of case ${unrun.join(", ")} did not hold: ${unrun.map((c) => runs[c]?.setup ?? "not run").join("; ")}` : null, cleanup }, 0);
}
