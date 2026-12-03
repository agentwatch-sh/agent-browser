// The live test of agent mode (board ab-v16.6, part B; the two-modes design, section 12, stage 3). Not part of
// `npm test`. In a private Xvfb it starts a Chromium of its own with chrome-extension's agent package (Linux Chromium
// takes --load-extension), the native host of chrome-extension's live test, a stand-in for the daemon's bridge side
// (daemon.ts) and `agent-browser relay` from a scratch install. Then it runs the probe's Playwright, MCP and
// concurrency cases against the endpoint, with the refusals of contract C11, popups many times, the operator's
// tab-switch condition (ab-vsm Q4: a client switches tabs and drives a tab that is not in front), and agent-browser's
// own commands over the endpoint (--cdp-url). On Linux the relay opens every page in a window of its own and brings
// that window forward for input (ab-v16.28), so the group `windows` drives the anti-detect probe's page
// (test/live/anti-detect/probe.ts) with Playwright, with and without noDefaults, and with the Playwright MCP, and
// checks that the page shows no background-tab signal. Chromium gets --disable-backgrounding-occluded-windows, as
// the anti-detect design needs (docs/research/2026-11-05-anti-detect-drive.md, step 3): without it a covered window
// is hidden and draws nothing. Each scope has its own list (the per-scope build, ab-v16.35): the stand-in daemon
// sends set_scopes with list a (a.localhost) as the default and list b (b.localhost) for the scopes of the group
// `scopes`, which drives two scopes with two lists through Playwright, the Playwright MCP and agent-browser: each
// scope's own list loads, the other's is refused by the relay or blocked by the receiver, popups of every kind many
// times keep their opener's scope, and the end of a scope (end_scope, and a set_scopes without it) closes its tabs and
// its connections while the browser's last window stays. The group `link-up` (ab-v16.40, ab-v16.35) runs last,
// because it closes every other tab: after a relay restart with no link change no CDP state of the old client stays on
// its tab and a client of its scope sees it again, a session that ends while no relay runs loses its tabs, a scope's
// tabs stay over a link drop, and no end_scope, Target.closeTarget or Page.close of the browser's only tabs ends
// Chromium (also two removals at once). The group `peer` (ab-v16.51) runs alone (CASES=peer): the stand-in daemon
// starts the relay with --peer-check and sends the roots of two panes of the run's own tmux server (with the user's
// D-Bus, so that each pane gets its own systemd scope). Playwright, agent-browser and the Playwright MCP under pane A
// connect to scope A; a process of pane B that names scope A is refused; a nohup job and a double fork of pane A are
// admitted by the pane's cgroup while the session lives, and so is a run-shell from pane B through a tmux server that
// pane A started (the stated limit of P2); after the session's end they are refused (the session's 403 before the
// line that drops the scope, the no-list 503 after it, and their open connections close with 1008); a respawned
// pane's old job is refused and its connection closes (1008), while the new pane's process is admitted.
//
//   CHROME_EXTENSION=<a detached worktree of chrome-extension> npm run test:live:agent
//
// Environment: CHROME_EXTENSION (required in the own mode: its agent/ and test/live/host.py are used; the agent folder is copied,
// because Chromium writes _metadata/ into the folder that it loads), CHROMIUM (default /usr/bin/chromium),
// DISPLAY_N (default 118), RUN (an empty folder; run only one suite at a time in each RUN; default, also for an empty
// RUN, a new one in the temp folder; in the own mode its path must have plain characters only, because the relay's
// socket is in it and the ws+unix URL changes other characters; the run gives mode 0700 only to a RUN that it made
// itself), KEEP_RUN (1: the run removes nothing, below), SITE_PORT (the
// probe's site; default 8781, which the cases need; 0 only for the spawn tests of `npm test`: a free port, and no
// check), CASES (default all:
// playwright,marks,switch,create,concurrency,mcp,agent-browser,windows,scopes,link-up; peer only alone; stage only alone: the input
// stage's live rows, stage-live.ts, stage-keys-live.ts and stage-scroll-live.ts, with the relay's stage on, STAGE_REFERENCE for
// its harness rows, STAGE_PERSON for the key and wheel rows against the person, and STAGE_PARTS, default pointer,keys,scroll;
// popup-url, own mode only and not in the default, popup-url-live.ts: it also starts a headless Chromium of its own;
// hop-check, own mode only and not in the default, hop-check-live.ts: its scopes get list hc)
// runs some groups only. The agent
// package must be chrome-extension main c99bebb (0.3.1) or later: the per-scope receiver (parts 1a and 1b: set_scopes,
// the tab-to-scope map, bridge.tabScope and bridge.tabScopes, the removal queue and its window rule, the retry of a
// popup). It uses port 8781 (the probe's site), a free port of its own for the popup site of the group `scopes`, and
// *.localhost hosts only. It drives no Chrome that it did not start (in the external mode only the one whose socket
// RELAY_SOCK names, below) and stops no Chrome that it did not start; it opens no debugging port, and no prompt can
// appear. It prints one line per case and writes <RUN>/results.json; it exits 1 when a case fails. A taken display or
// site port stops it with exit 2 before it makes anything or calls CONTROL. Then the own mode waits for the harness
// lock (one live harness at a time on the box; test/live/README.md) and starts its harness guard, which stops every
// process of the run (Xvfb, Chromium, the relay, the site, the clients) when the run ends, also after a kill -9 of
// the run; a lock that stays taken for HARNESS_LOCK_WAIT seconds (default 1200) stops it with exit 2.
//
// At its end, after it stopped its children and wrote results.json, the run removes the large parts that it made in
// RUN (run-folder.ts; board ab-v16.64): install/ (the scratch npm install, about 47 MB), pack/ (the package tarball),
// home/ and profile/ (Chromium's; the profile is 7-99 MB) and agent/ (the copy of the agent package). logs/, results.json and the small
// outputs stay. When the run made RUN itself (no RUN in the environment), no case failed and the run was not aborted,
// it removes the whole RUN folder and prints that it did. KEEP_RUN=1 keeps everything, and so does a process of the run
// that still runs after the stop (a child, a short call such as CONTROL or the agent-browser CLI, or the group peer's
// tmux servers). The run records a part only after its own mkdir of that path succeeded, a mkdir that fails when
// anything is at the path: a folder that was there before, or that another run in the same RUN made, is never
// recorded (an install/, pack/, agent/ or profile/ that is there stops the run; a home/ that is there is used). It
// removes only the recorded paths, never from a listing of the folder, and never RUN itself when RUN came from the
// environment.
//
// The external mode (boards ab-v16.57 and ab-v16.60) connects to an agent browser that runs already, for example
// agentwatch's test browser (agentwatch tests/live/browser_test_unit.py), and starts no Xvfb, Chromium, stand-in daemon
// or relay:
//
//   RELAY_SOCK=<the endpoint's socket> CONTROL=<an executable> npm run test:live:agent
//
// CONTROL takes `status`, `end-scope <scope>` and `restart-relay` and prints the answer as one JSON object (for
// agentwatch's test browser: its control command with --root); it must control the browser whose socket RELAY_SOCK
// names. Before it connects or makes RUN, the run checks the socket field of CONTROL status against RELAY_SOCK
// with realpathSync and refuses a mismatch or a failed or incomplete status (external.ts). The real daemon takes no
// bridge request of a client and no list of the run, so the cases that used the stand-in's own bridge requests
// (tabs.*, windows.*, debugger.*) or its lines (set_scopes, a link drop, a relay stop) use the endpoint, the probe
// site's log or CONTROL instead, or they are skipped with the reason:
// each such result says so ("adapted" or "skip"). The group `scopes` needs two lists, so it is skipped; the group
// `peer` is refused. The run ends every scope that it used through CONTROL, before the first relay restart and at its
// end, as a session end does (a run that stopped before its first client used no scope, and ends none). A socket in a socket folder of agentwatch (/run/user/<uid>/agentwatch/, also through a
// link; /run/agentwatch; ~/.cache/agentwatch), or a hard link to a socket there, is refused before the run makes its
// folder or connects (external.ts): the suite never runs in the operator's agent browser. The socket must exist when
// the run starts, its path must have plain characters only (the ws+unix URL changes others), and the run connects to its
// real path. The external mode does not check RUN: it puts no socket of a ws+unix URL in RUN. agentwatch's
// relay restart has a backoff (1 s, doubled up to 60 s; a relay that ran 300 s resets it), and the link-up group
// restarts the relay twice: a second run of that group within 5 minutes waits longer for each restart.

import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, appendFileSync, chmodSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { createRequire } from "node:module";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TEXT } from "../../../src/relay/policy.ts";
import { bothFocusedMs, rates, startServer, stepSignals, type Rec } from "../anti-detect/probe.ts";
import { StandInDaemon } from "./daemon.ts";
import { CSV, downloadSite } from "../download-site.ts";
import { shotSite, shotFullSizeChecks } from "../shot-full-size.ts";
import { controlAnswer, controlSocket, externalMode, wsPathKept, wsUrl } from "./external.ts";
import { runFolderEnd } from "./run-folder.ts";
import { pointerCases } from "./pointer-live.ts";
import { stageCases } from "./stage-live.ts";
import { stageKeyCases } from "./stage-keys-live.ts";
import { stageScrollCases } from "./stage-scroll-live.ts";
import { stageScriptCases } from "./stage-script-live.ts";
import { stageFileCases } from "./stage-files-live.ts";
import { stageDragCases } from "./stage-drag-live.ts";
import { stageSwitchCases } from "./stage-switch-live.ts";
import { popupUrlCases } from "./popup-url-live.ts";
import { hopCheckCases } from "./hop-check-live.ts";
import { SCOPE_FILES, STAGE_FILES_ENV } from "../../../src/relay/scope-files.ts";
import { STAGE_TEST_ENV } from "../../../src/relay/stage.ts";
import { STAGE_CLIPBOARD_ENV } from "../../../src/service/unit/clipboard.ts";
import { harnessGuard, reservedDisplay, type HarnessGuard } from "../guard.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
/** True when nothing listens on 127.0.0.1:`port`. */
function portFree(port: number): Promise<boolean> {
  return new Promise((r) => { const s = connect(port, "127.0.0.1"); s.once("connect", () => { s.destroy(); r(false); }); s.once("error", () => r(true)); });
}
const PROBE = join(ROOT, "docs/superpowers/specs/2026-11-03-two-modes-probe");
const EXT = process.env.CHROME_EXTENSION ? resolve(process.env.CHROME_EXTENSION) : "";
/** The external mode: the socket of an endpoint that runs already, and its control (external.ts refuses the live one). */
const mode = externalMode(process.env, {
  uid: process.getuid!(),
  home: homedir(),
  realpath: (p) => { try { return realpathSync(p); } catch { return null; } },
  socket: (p) => { try { return statSync(p).isSocket(); } catch { return false; } },
  id: (p) => { try { const st = statSync(p); return `${st.dev}:${st.ino}`; } catch { return null; } },
  entries: (d) => { try { return readdirSync(d).map((e) => join(d, e)); } catch { return []; } },
  executable: (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } },
});
if (!mode.ok) { process.stderr.write(`${mode.message}\n`); process.exit(2); }
const EXTERNAL = mode.socket ?? "", CONTROL = mode.socket ? (mode as { control: string }).control : "";
if (!EXTERNAL && (!EXT || !existsSync(join(EXT, "agent/manifest.json")) || !existsSync(join(EXT, "test/live/host.py")))) {
  process.stderr.write("usage: CHROME_EXTENSION=<a chrome-extension checkout (a detached worktree)> npm run test:live:agent\n");
  process.exit(2);
}
const CHROMIUM = process.env.CHROMIUM ?? "/usr/bin/chromium";
const DISPLAY_N = Number(process.env.DISPLAY_N ?? 118);
/** The port of the probe's site (site.mjs reads SITE_PORT too). The cases need 8781; 0 is for the spawn tests of
 *  `npm test` (test/agent-live-run-folder.test.ts): the site takes a free port, and the run checks no port. */
if (![undefined, "", "8781", "0"].includes(process.env.SITE_PORT)) {
  process.stderr.write("SITE_PORT must be empty, 8781 or 0 (0 is for spawn tests)\n");
  process.exit(2);
}
const SITE_PORT = Number(process.env.SITE_PORT || 8781);
const CASES = (process.env.CASES ?? "playwright,marks,switch,create,concurrency,mcp,agent-browser,windows,pointer,scopes,link-up").split(",");
/** The group `peer` runs the relay with --peer-check, under which every scope needs its session's roots: so it runs alone. */
if (EXTERNAL && CASES.includes("downloads")) { process.stderr.write("the downloads group uses own mode only; external mode is refused\n"); process.exit(2); }
if (EXTERNAL && CASES.includes("shot-full-size")) { process.stderr.write("the shot-full-size group uses own mode only; external mode is refused\n"); process.exit(2); }
if (EXTERNAL && CASES.includes("popup-url")) { process.stderr.write("the popup-url group uses own mode only; external mode is refused\n"); process.exit(2); }
if (EXTERNAL && CASES.includes("hop-check")) { process.stderr.write("the hop-check group uses own mode only; external mode is refused\n"); process.exit(2); }
const PEER = CASES.includes("peer");
const HOP_CHECK = CASES.includes("hop-check");
if (PEER && CASES.length > 1) { process.stderr.write("the group peer runs alone: CASES=peer\n"); process.exit(2); }
/** The group stage (board ab-t30.9) gives the relay the live rows' doors (a test clipboard and a test folder of files; the build switch turns the stage on since board ab-t30.24), so it runs alone. */
const STAGE = CASES.includes("stage");
if (STAGE && (CASES.length > 1 || EXTERNAL)) { process.stderr.write("the group stage runs alone and in the own mode: CASES=stage\n"); process.exit(2); }
/**
 * Board ab-t30.24: the part switch (STAGE_PARTS=switch) runs the relay as the daemon starts it, with no variable of the
 * stage's tests (the build switch turns the stage on), so it runs alone: the other parts use the live rows' doors.
 */
const STAGE_SWITCH = STAGE && (process.env.STAGE_PARTS ?? "").split(",").includes("switch");
if (STAGE_SWITCH && process.env.STAGE_PARTS !== "switch") { process.stderr.write("the stage's part switch runs alone: STAGE_PARTS=switch\n"); process.exit(2); }
/** True when the run makes RUN itself (no RUN in the environment): then it may remove the whole folder at its end. */
const OWN_RUN = !process.env.RUN;
/** The own mode's relay socket is in RUN, and the client URL must keep its path (external.ts, wsPathKept). */
function runChecked(run: string): string {
  if (EXTERNAL || wsPathKept(join(run, "relay.sock"))) return run;
  process.stderr.write(`RUN=${JSON.stringify(run)}: use a path of letters, digits and ._-/ only (the ws+unix URL changes other characters)\n`);
  process.exit(2);
}
if (!OWN_RUN) runChecked(resolve(process.env.RUN!));
// The early stops: before the run makes anything or calls CONTROL.
const reserved = EXTERNAL ? null : reservedDisplay(DISPLAY_N, "DISPLAY_N");
if (reserved) { process.stderr.write(`${reserved}\n`); process.exit(2); }
if (!EXTERNAL && (existsSync(`/tmp/.X11-unix/X${DISPLAY_N}`) || existsSync(`/tmp/.X${DISPLAY_N}-lock`))) { process.stderr.write(`display :${DISPLAY_N} is taken; set DISPLAY_N\n`); process.exit(2); }
if (SITE_PORT !== 0 && !(await portFree(SITE_PORT))) { process.stderr.write(`port ${SITE_PORT} is taken (the probe's site needs it)\n`); process.exit(2); }
// One status for the identity check, before RUN, connections or destructive CONTROL calls.
// Reuse this answer in the run's metadata; later readiness checks can still read status.
let externalStatus: Record<string, unknown> | undefined;
let initialControlLog = "";
if (EXTERNAL) {
  const t0 = Date.now();
  let stdout = "", stderr = "", exit: number | string = 0;
  try {
    stdout = execFileSync(CONTROL, ["status"], { encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const error = e as { stdout?: string; stderr?: string; status?: number; code?: string; signal?: string; message: string };
    stdout = error.stdout ?? "";
    stderr = error.stderr ?? "";
    exit = error.status ?? error.code ?? error.signal ?? error.message;
  }
  const check = controlSocket(stdout, exit, EXTERNAL);
  if (!check.ok) { process.stderr.write(`${check.message}\n`); process.exit(2); }
  externalStatus = check.status;
  initialControlLog = `${new Date(t0).toISOString()} status: exit ${exit} after ${Date.now() - t0} ms\n${stdout}${stderr}\n`;
}
const RUN = runChecked(resolve(process.env.RUN || mkdtempSync(join(tmpdir(), "ab-agent-live-"))));
const A = "http://a.localhost:8781", B = "http://b.localhost:8781";
/** The relay's refusal of a navigation off the scope's list (C11, layer 1). */
const OFF_LIST = (host: string) => new RegExp(`Not allowed: ${host.replace(/\./g, "\\.")} is not on the allowlist`);
/** The stand-in daemon's lists: list a is the default (every scope that `scopes` does not name), list b for the group `scopes`. */
const SCOPES = PEER ? { lists: { a: ["a.localhost"], b: ["b.localhost"] }, scopes: { pa: "a", pb: "b" } as Record<string, string | null>, default: null }
  : { lists: { a: ["a.localhost"], b: ["b.localhost"], ...(STAGE ? { st: ["a.localhost", "b.localhost"] } : {}), ...(HOP_CHECK ? { hc: ["a.localhost", "c.localhost"] } : {}) },
    scopes: { "sc-b": "b", "sc-b2": "b", "ab-b": "b", "mcp-b": "b", ...(STAGE ? { stage: "st" } : {}), ...(HOP_CHECK ? { "hop-check": "hc", "hop-check-cli": "hc" } : {}) } as Record<string, string | null>, default: "a" };
const RELAY_SOCK = EXTERNAL || join(RUN, "relay.sock"), DAEMON_SOCK = join(RUN, "daemon.sock");
/** The scopes of this run's clients: the external mode ends each through CONTROL (the probe's concurrency script uses s1 to s3). */
const USED = new Set<string>(["s1", "s2", "s3"]);
const url = (scope: string) => { USED.add(scope); return wsUrl(RELAY_SOCK, scope); };
/** The large parts of RUN that this run made; the run removes them at its end (run-folder.ts). */
const made: string[] = [];
/**
 * Make the folder `p` of RUN, a large part, and record it: mkdirSync with no `recursive` fails (EEXIST) when anything
 * is at `p`, also a link or the folder of another run in the same RUN, so the run records only a folder that its own
 * mkdir made. With `reuse`, a folder that is there already is used, and the run does not record it.
 */
function makePart(p: string, reuse = false): string {
  try { mkdirSync(p); } catch (e) { if (reuse && (e as NodeJS.ErrnoException).code === "EEXIST") return p; throw e; }
  made.push(p);
  return p;
}
/** The run's own short processes (execFile: CONTROL, the agent-browser CLI, tmux), until each one exits: a case that
 *  timed out, or a signal, can leave one running at the cleanup, and then the run removes nothing. */
const calls = new Set<ChildProcess>();
function tracked(c: ChildProcess): ChildProcess {
  if (c.pid !== undefined) { calls.add(c); c.once("exit", () => calls.delete(c)); }
  return c;
}
/** True while the group peer's tmux servers (not children of the run: tmux makes its server a daemon) can run. */
let peerUp = false;
/** True once the run's first client can connect (after the ready wait): before it, the run used no scope. */
let clientsStarted = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The value of `p`, or null when it has none in `ms`. */
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, sleep(ms).then(() => null)]);
const COOKIES = /Not available in the agent browser: cookies \(/;
const BLOCKED = /ERR_BLOCKED_BY_CLIENT/;
/** The URL of a tab that the receiver blocked: DNR's error page, or about:blank, where the guard of receiver 0.3.3 and
 *  later (contract C5, layers 2 and 3) sends a navigation that the tab's list does not cover. */
const blockedAt = (u: string) => u.startsWith("chrome-error:") || u === "about:blank";
/** The probe site's log lines (one JSON object per request). */
const siteLines = () => (existsSync(join(RUN, "site-log.jsonl")) ? readFileSync(join(RUN, "site-log.jsonl"), "utf8").split("\n").filter(Boolean) : []);

type Result = { group: string; case: string; status: "pass" | "fail" | "skip"; ms: number; detail?: unknown; error?: string; why?: string; adapted?: string };
const results: Result[] = [];
const say = (r: Result) => console.log(`${r.status.padEnd(7)} ${r.group}: ${r.case} (${r.ms} ms)${r.why ? ` [${r.why}]` : ""}${r.adapted ? ` {adapted: ${r.adapted}}` : ""}: ${r.error ?? JSON.stringify(r.detail ?? null)}`.slice(0, r.adapted ? 700 : 400));
function record(r: Result) { results.push(r); say(r); }
function skip(group: string, name: string, why: string) { record({ group, case: name, status: "skip", ms: 0, why }); }

/** The external mode: one call of CONTROL (its own process), its output in <RUN>/logs/control.log;
 *  the answer's JSON object. */
function control(...args: string[]): Promise<any> {
  return new Promise((done) => {
    const t0 = Date.now();
    tracked(execFile(CONTROL, args, { encoding: "utf8", timeout: 120_000 }, (e, stdout, stderr) => {
      const exit = e ? ((e as any).code ?? e.message) : 0;
      appendFileSync(join(RUN, "logs/control.log"), `${new Date(t0).toISOString()} ${args.join(" ")}: exit ${exit} after ${Date.now() - t0} ms\n${stdout}${stderr}\n`);
      done(controlAnswer(stdout, exit));
    }));
  });
}

/** The external mode: the end of every scope that this run used, as at a session end. Also before the first relay
 *  restart: a relay that does not take the receiver's map back (a relay before part 2) knows no scope of the old one,
 *  so an end_scope after the restart would leave those tabs open. */
async function endRunScopes(when: string) {
  const ended: string[] = [];
  for (const scope of USED) ended.push(`${scope}${(await control("end-scope", scope)).ok ? "" : " (failed)"}`);
  console.log(`ended the run's scopes ${when}: ${ended.join(" ")}`);
}

/** One case: it passes when its value is the wanted one, or, for a refusal, when the error matches. */
async function step(group: string, name: string, fn: () => Promise<unknown>, o: { want?: (d: any) => boolean; refused?: RegExp; ms?: number; adapted?: string } = {}) {
  const t0 = Date.now();
  let detail: unknown, error: string | undefined;
  try {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${(o.ms ?? 20_000) / 1000} s`)), o.ms ?? 20_000); });
    detail = await Promise.race([fn(), limit]).finally(() => clearTimeout(timer));
  } catch (e) { error = String((e as Error)?.message ?? e).split("\n")[0].slice(0, 300); }
  const ok = o.refused ? error !== undefined && o.refused.test(error) : error === undefined && (!o.want || o.want(detail));
  record({ group, case: name, status: ok ? "pass" : "fail", ms: Date.now() - t0, ...(error === undefined ? { detail } : { error }),
    ...(!ok && error === undefined ? { why: "value not as expected" } : {}), ...(o.adapted ? { adapted: o.adapted } : {}) });
}

const children: ChildProcess[] = [];
/** The own mode's harness guard (test/live/guard.ts, board ab-v16.78): the harness lock, and no process of the run
 *  after the run's end, also after a kill -9. The external mode starts no Xvfb or Chromium, and has none. */
let harness: HarnessGuard | undefined;
/** A child of this run, its output in <RUN>/logs/<log>; with `pipe`, its standard input and output are pipes (an MCP server). */
function start(bin: string, args: string[], opts: { env?: NodeJS.ProcessEnv; log: string; pipe?: boolean }): ChildProcess {
  const fd = openSync(join(RUN, "logs", opts.log), "a");
  const child = spawn(bin, args, { env: opts.env ?? process.env, stdio: opts.pipe ? ["pipe", "pipe", fd] : ["ignore", fd, fd] });
  children.push(child);
  harness?.track(child.pid, opts.log.replace(/\.log$/, ""));
  return child;
}
const status = (path: string) => new Promise<number>((r) => { get({ socketPath: RELAY_SOCK, path }, (res) => { res.resume(); r(res.statusCode ?? 0); }).once("error", () => r(0)); });
/** The relay's HTTP answer to a plain request of `path`: its status and body (404 means that the relay would admit the scope). */
const answerOf = (path: string) => new Promise<[number, string]>((r) => {
  get({ socketPath: RELAY_SOCK, path }, (res) => { let b = ""; res.setEncoding("utf8"); res.on("data", (d) => (b += d)).on("end", () => r([res.statusCode ?? 0, b])); }).once("error", () => r([0, ""]));
});
const NO_LIST = "The agent browser is not ready: the allowlist has no list for this scope.";

/** The extension ID that Chrome derives from the manifest's key. */
function extensionId(manifest: { key: string }): string {
  const hex = createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32);
  return [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

// ---------------------------------------------------------------- setup

// The first folder that this mkdir made: RUN (or a folder above it) when the run made RUN.
const first = mkdirSync(join(RUN, "logs"), { recursive: true });
if (EXTERNAL) appendFileSync(join(RUN, "logs/control.log"), initialControlLog);
// Only a RUN that the run made itself gets 0700 (a RUN from the environment, for example ., keeps its mode).
if (OWN_RUN || (first !== undefined && first !== join(RUN, "logs"))) chmodSync(RUN, 0o700);
makePart(join(RUN, "home"), true);
const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
// The endpoint: the client URL of scope s1 (the concurrency script's first scope). Every client URL of the run differs
// from it in its scope only; in the external mode it names the real path that the guard checked (external.ts).
const env = EXTERNAL ? { run: RUN, endpoint: url("s1"), external: { socket: EXTERNAL, control: CONTROL, status: externalStatus }, agentBrowser: git(ROOT, "rev-parse", "HEAD") }
  : { run: RUN, endpoint: url("s1"), extension: { dir: EXT, commit: git(EXT, "rev-parse", "HEAD") }, agentBrowser: git(ROOT, "rev-parse", "HEAD"),
    chromium: execFileSync(CHROMIUM, ["--version"], { encoding: "utf8" }).trim() };
console.log(`run ${RUN}\n${JSON.stringify(env)}`);

const INSTALL = join(RUN, "install"), PACK = join(RUN, "pack");
/** The group stage's other two Playwright versions (1.64.1 is the install's): the newest release and the service MCP's playwright-core. */
const STAGE_PLAYWRIGHT = ["1.65.0", "1.66.0-alpha-2026-11-09"];
const RELAY_BIN = join(INSTALL, "node_modules/agent-browser/bin/agent-browser.js");
let daemon: StandInDaemon | undefined, chromium: ChildProcess | undefined, aborted: string | undefined, cleaning: Promise<void> | undefined;
/** The relay's log lines with the time that the run read them (the group pointer reads its step lines), and this run's X auth file. */
const relayLines: { t: number; line: string }[] = [];
let XAUTH = "";

/** A child of this run: SIGTERM, then SIGKILL when it is still there after 3 s. */
async function stopChild(c: ChildProcess): Promise<void> {
  if (c.exitCode !== null || c.signalCode !== null) return;
  const gone = new Promise<boolean>((r) => c.once("exit", () => r(true)));
  c.kill("SIGTERM");
  if (await Promise.race([gone, sleep(3000).then(() => false)])) return;
  c.kill("SIGKILL");
  await Promise.race([gone, sleep(2000)]);
}

/** Stop everything that this run started, once (also at a signal), and write the results. */
function cleanup(): Promise<void> {
  return cleaning ??= (async () => {
    const relayExit = daemon ? await daemon.stop() : null;
    if (daemon) record({ group: "relay", case: "the relay ends with its standard input and removes its socket", status: relayExit === 0 && !existsSync(RELAY_SOCK) ? "pass" : "fail", ms: 0, detail: { exit: relayExit } });
    if (EXTERNAL) {
      skip("relay", "the relay ends with its standard input and removes its socket", "external endpoint: the run does not own the relay, and it stops nothing of that browser");
      // A run that stopped before its first client used no scope, so it ends none.
      if (clientsStarted) await endRunScopes("at the end");
    }
    for (const c of [...children].reverse()) await stopChild(c);
    if (daemon) writeFileSync(join(RUN, "logs/daemon.log"), [...daemon.log, ...daemon.waiting().map((w) => `still waiting: ${w}`)].join("\n") + "\n");
    const count = (st: Result["status"]) => results.filter((r) => r.status === st).length;
    writeFileSync(join(RUN, "results.json"), JSON.stringify({ env, ...(aborted !== undefined ? { aborted } : {}), results }, null, 2) + "\n");
    console.log(`\n${aborted !== undefined ? `ABORTED (${aborted}): ` : ""}${results.length} cases: ${count("pass")} pass, ${count("fail")} fail, ${count("skip")} skipped, ${results.filter((r) => r.adapted).length} adapted; ${join(RUN, "results.json")}`);
    process.exitCode = aborted !== undefined || count("fail") ? 1 : 0;
    // The large parts that this run made (run-folder.ts), now that its children stopped and results.json is written.
    const alive = (c: ChildProcess) => c.pid !== undefined && c.exitCode === null && c.signalCode === null;
    const end = runFolderEnd({ run: RUN, ownRun: OWN_RUN, made, keep: process.env.KEEP_RUN, failed: count("fail"), aborted,
      running: [...children, ...(daemon ? [daemon.relay] : [])].filter(alive).length + calls.size + (peerUp ? 1 : 0) });
    // force: a part whose make failed (an abort) may not be there.
    const notRemoved = end.remove.flatMap((p) => { try { rmSync(p, { recursive: true, force: true, maxRetries: 5 }); return []; } catch (e) { return [`could not remove ${p}: ${(e as Error).message}`]; } });
    console.log([end.line, ...notRemoved].join("\n"));
  })();
}
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(sig, () => { aborted ??= `signal ${sig}`; void cleanup().then(() => process.exit(1)); });

try {
  // The own mode waits for the harness lock before it makes or starts anything more (one harness at a time).
  if (!EXTERNAL) harness = await harnessGuard("agent-mode");
  // The scratch install: this checkout as a package (its tarball in pack/), and the clients that the probe used.
  makePart(INSTALL);
  makePart(PACK);
  const npm = (args: string[], cwd: string) => execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  const tarball = join(PACK, npm(["pack", "--silent", "--pack-destination", PACK], ROOT).split("\n").pop()!);
  npm(["init", "-y"], INSTALL);
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball, "playwright-core@1.64.1", "@playwright/mcp@0.0.84"], INSTALL);
  // The group stage: the other two pinned Playwright versions of the input design's section 13.2, each in a folder of the run.
  if (STAGE) for (const v of STAGE_PLAYWRIGHT) { const dir = makePart(join(RUN, `pw-${v}`)); npm(["init", "-y"], dir); npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", `playwright-core@${v}`], dir); }

  writeFileSync(join(RUN, "upload.txt"), "probe upload body\n");
  start(process.execPath, [join(PROBE, "site.mjs")], { env: { ...process.env, SITE_LOG: join(RUN, "site-log.jsonl") }, log: "site.log" });
  if (!EXTERNAL) await startOwnBrowser();
  // Ready: a plain request gets 404 once the endpoint takes connections (503 before). With the peer check the scope
  // `probe` is in no line, so the ready relay answers it with the no-list 503 (step 5) in place of the "not ready" ones.
  let ready = 0;
  if (PEER) {
    let a: [number, string] = [0, ""];
    for (let i = 0; i < 120 && (a = await answerOf("/devtools/browser/probe"))[1] !== NO_LIST; i++) await sleep(500);
    if (a[1] !== NO_LIST) throw new Error(`the endpoint did not get ready (HTTP ${a[0]} ${a[1]}); see ${RUN}/logs`);
  } else {
    for (let i = 0; i < 120 && (ready = await status("/devtools/browser/probe")) !== 404; i++) await sleep(500);
    if (ready !== 404) throw new Error(`the endpoint did not get ready (HTTP ${ready}); see ${RUN}/logs`);
  }

  // From here the run's clients connect to scopes; the external mode ends them at the run's end.
  clientsStarted = true;
  const pw = createRequire(join(INSTALL, "package.json"))("playwright-core");
  const WS = createRequire(join(INSTALL, "package.json"))("ws");
  if (CASES.includes("playwright")) await playwrightCases(pw);
  if (CASES.includes("marks")) await refusedFeatureCases(pw);
  if (CASES.includes("switch")) await tabSwitchCase(WS);
  if (CASES.includes("create")) await createWithUrlCases(WS);
  if (CASES.includes("concurrency")) await probeScript("concurrency", "concurrency.mjs", { RELAY_SOCK, OUT: join(RUN, "concurrency.json") }, (r) =>
    /storageState/.test(r.case) ? { refused: COOKIES } : {});
  mkdirSync(join(RUN, "mcp-out"));
  // The probe's MCP script expects Chrome's block of an off-list browser_navigate; the relay refuses it now (layer 1).
  if (CASES.includes("mcp")) await probeScript("mcp", "mcp-probe.mjs", { ENDPOINT: url("mcp"), OUT: join(RUN, "mcp.json"), MCP_OUT_DIR: join(RUN, "mcp-out"), SITE_LOG: join(RUN, "site-log.jsonl") },
    (r) => (r.expect === "refused" && r.tool === "browser_navigate" ? { refusedSaw: OFF_LIST("b.localhost") } : {}));
  if (CASES.includes("agent-browser")) await agentBrowserCases();
  if (CASES.includes("downloads")) await downloadCases();
  if (CASES.includes("shot-full-size")) await shotFullSizeCases();
  if (CASES.includes("popup-url")) await popupUrlCases({ url, run: RUN, relayBin: RELAY_BIN, chromium: CHROMIUM, WebSocket: WS, step, makePart, tracked });
  if (CASES.includes("hop-check")) await hopCheckCases({ url, run: RUN, relayBin: RELAY_BIN, WebSocket: WS, step, tracked, ask: (op, args) => daemon!.ask(op, args), ops: () => daemon!.log });
  if (CASES.includes("windows")) await windowCases(pw, WS);
  // The agent pointer design's live check (ab-v16.71): the stand-in daemon's pointer ops on this run's own Xvfb.
  if (CASES.includes("pointer") && (EXTERNAL || process.env.POINTER_DAEMON === "old")) skip("pointer", "the group pointer (the pointer design's live check)",
    EXTERNAL ? "external endpoint: the run needs the stand-in daemon's played paths and its own Xvfb" : "POINTER_DAEMON=old: a daemon with no pointer ops");
  else if (CASES.includes("pointer")) await pointerCases({ daemon: daemon!, url, run: RUN, relayBin: RELAY_BIN, pw, WebSocket: WS, record, relayLines, display: `:${DISPLAY_N}`, xauth: XAUTH, tracked });
  // STAGE_PARTS (default pointer,keys,scroll): the stage's parts whose live rows run (board ab-t30.10 adds the keys and the
  // text, board ab-t30.11 the scroll and the wheel).
  if (STAGE) {
    const stageParts = (process.env.STAGE_PARTS ?? "pointer,keys,scroll").split(",");
    const stageContext = { url, run: RUN, chromium: CHROMIUM, display: `:${DISPLAY_N}`, xauth: XAUTH, record, relayLines, profileDir: (name: string) => makePart(join(RUN, name)),
      pws: [{ version: "1.64.1", pw }, ...STAGE_PLAYWRIGHT.map((v) => ({ version: v, pw: createRequire(join(RUN, `pw-${v}`, "package.json"))("playwright-core") }))] };
    if (stageParts.includes("pointer")) await stageCases(stageContext);
    if (stageParts.includes("keys")) await stageKeyCases(stageContext);
    if (stageParts.includes("scroll")) await stageScrollCases(stageContext);
    // Board ab-t30.12.1: the script calls (a select, picker inputs, a range, selectText, blur), with STAGE_PARTS=script.
    if (stageParts.includes("script")) await stageScriptCases(stageContext);
    // Board ab-t30.12.2: the file chooser (setInputFiles with paths and buffers, a label, fileChooser.setFiles), with STAGE_PARTS=files.
    if (stageParts.includes("files")) await stageFileCases(stageContext);
    // Board ab-t30.12.3: the drag (dragTo onto a drop zone) and the other script calls (locator.drop, dispatchEvent, blur), with STAGE_PARTS=drag.
    if (stageParts.includes("drag")) await stageDragCases(stageContext);
    // Board ab-t30.24: the essential rows with the build switch on and no variable of the stage's tests, with STAGE_PARTS=switch.
    if (stageParts.includes("switch")) await stageSwitchCases({ ...stageContext, relayBin: RELAY_BIN, tracked });
    // Board ab-t30.18: over the whole run, the stage's focus clicks, the fields with a widget sign (no click), and the new
    // elements that covered the area near a field after a focus click (what the signs miss), from the stage's trace lines.
    const lines = relayLines.map((l) => l.line.replace(/^relay: the input stage: tab \d+: /, ""));
    const covers = lines.map((l) => /^a focus click: (\d+) new covering elements?$/.exec(l)).filter((m) => m).map((m) => Number(m![1]));
    const widgets: Record<string, number> = {};
    for (const l of lines) { const m = /^no focus click \(focusWidget: (\w+)\)$/.exec(l); if (m) widgets[m[1]] = (widgets[m[1]] ?? 0) + 1; }
    record({ group: "stage", case: "the new covering elements after the focus clicks of the run (a count)", status: "pass", ms: 0,
      detail: { parts: stageParts, focusClicks: lines.filter((l) => /^a focus click \((input|textarea|editable)\)$/.test(l)).length, focusWidget: widgets, clicksCovering: covers.length, newCovers: covers.reduce((a, b) => a + b, 0) } });
  }
  if (CASES.includes("scopes") && EXTERNAL) skip("scopes", "the group scopes (two scopes with two lists, the end of a scope, the sweep)",
    "external endpoint: the real daemon makes the lists (agentwatch's test browser has one: a.localhost), and the run can send no set_scopes or allowlist line");
  else if (CASES.includes("scopes")) await scopeCases(pw, WS);
  // Last: it closes every other tab of the browser (the external mode: it restarts the relay).
  if (CASES.includes("link-up") && EXTERNAL) { await endRunScopes("before the relay restarts"); await externalLinkUpCases(WS); }
  else if (CASES.includes("link-up")) await linkUpCases(pw, WS);
  if (PEER) await peerCases();
  if (EXTERNAL) await step("browser", "the agent Chromium still runs after every client left", async () => browserUp(),
    { want: up, adapted: "the control's status (running, receiver, endpoint) and a plain request (404)" });
  else record({ group: "browser", case: "the agent Chromium still runs after every client left", status: chromium!.exitCode === null ? "pass" : "fail", ms: 0 });
} catch (err) {
  // A signal's reason stays (??=), and an error with no message is an abort too.
  aborted ??= String((err as Error)?.message ?? err).split("\n")[0] || "an error with no message";
} finally {
  await cleanup();
}
await sleep(500);
process.exit(process.exitCode);

/** The own mode: the agent package, its native host, the profile, the stand-in daemon with its relay, Xvfb and Chromium. */
async function startOwnBrowser() {
  cpSync(join(EXT, "agent"), makePart(join(RUN, "agent")), { recursive: true });
  const id = extensionId(JSON.parse(readFileSync(join(RUN, "agent/manifest.json"), "utf8")));
  const PROFILE = join(RUN, "profile");
  mkdirSync(join(makePart(PROFILE), "NativeMessagingHosts"));
  const hostSh = join(RUN, "host.sh");
  writeFileSync(hostSh, `#!/bin/sh\nexec /usr/bin/python3 ${join(EXT, "test/live/host.py")} --socket ${DAEMON_SOCK} --log ${join(RUN, "logs/host.log")} "$@"\n`, { mode: 0o700 });
  writeFileSync(join(PROFILE, "NativeMessagingHosts/sh.agentwatch.browser.json"),
    JSON.stringify({ name: "sh.agentwatch.browser", description: "live test", path: hostSh, type: "stdio", allowed_origins: [`chrome-extension://${id}/`] }));
  // A private display: one MIT-MAGIC-COOKIE-1 entry from randomBytes in a 0600 file; the cookie never enters an argv.
  const field = (b: Buffer) => Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
  const xauth = XAUTH = join(RUN, "xauth");
  writeFileSync(xauth, Buffer.concat([Buffer.from([0xff, 0xff]), field(Buffer.alloc(0)), field(Buffer.from(String(DISPLAY_N))), field(Buffer.from("MIT-MAGIC-COOKIE-1")), field(randomBytes(16))]), { mode: 0o600 });
  // The daemon's pointer ops (ab-v16.71) on this run's own Xvfb only; POINTER_DAEMON=old: a daemon from before them.
  // The relay logs each activation step and catch-up (times and counts, never a point) for the group pointer.
  process.env.AGENT_BROWSER_POINTER_LOG = "1";
  // The group stage: the relay's paste has the X selection owner of this run's own Xvfb (board ab-t30.19: the live rows'
  // door of the relay, with the stage's test value); the build switch turns the stage on (board ab-t30.24).
  // The part switch (board ab-t30.24): no variable of the stage's tests reaches the relay.
  if (STAGE_SWITCH) { delete process.env[STAGE_TEST_ENV]; delete process.env[STAGE_CLIPBOARD_ENV]; delete process.env[STAGE_FILES_ENV]; }
  if (STAGE && !STAGE_SWITCH) { process.env[STAGE_TEST_ENV] = "test"; process.env[STAGE_CLIPBOARD_ENV] = `${DISPLAY_N}:${xauth}`; }
  // Board ab-t30.12.2: the stage's files in this run's own folder (RUN/scope-files, a recorded part that the run removes).
  if (STAGE && !STAGE_SWITCH) { makePart(join(RUN, SCOPE_FILES)); process.env[STAGE_FILES_ENV] = RUN; }
  daemon = new StandInDaemon({ daemonSocket: DAEMON_SOCK, relaySocket: RELAY_SOCK, relayBin: RELAY_BIN, scopes: SCOPES, peerCheck: PEER,
    pointer: process.env.POINTER_DAEMON === "old" ? "old" : { display: `:${DISPLAY_N}`, xauth, size: { width: 1280, height: 900 } },
    relayLog: (l) => { appendFileSync(join(RUN, "logs/relay.log"), `${l}\n`); if (l.startsWith("relay: step ") || / catch-up /.test(l) || l.startsWith("relay: the input stage")) relayLines.push({ t: Date.now(), line: l }); } });
  start("Xvfb", [`:${DISPLAY_N}`, "-nolisten", "tcp", "-auth", xauth, "-screen", "0", "1280x900x24"], { log: "xvfb.log" });
  for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${DISPLAY_N}`); i++) await sleep(200);
  chromium = start(CHROMIUM, [`--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", "--password-store=basic",
    `--load-extension=${join(RUN, "agent")}`, "--silent-debugger-extension-api", "--enable-unsafe-swiftshader", "--lang=en-US",
    "--disable-backgrounding-occluded-windows", "--window-position=0,0", "--window-size=1280,900", "about:blank"],
  { env: { PATH: "/usr/bin:/bin", HOME: join(RUN, "home"), LANG: "en_US.UTF-8", DISPLAY: `:${DISPLAY_N}`, XAUTHORITY: xauth }, log: "chromium.log" });
}

/** The external mode: the test browser runs, its endpoint is ready, and a plain request answers 404. */
async function browserUp() {
  const st = await control("status");
  return { running: st.running, receiver: st.receiver, endpoint: st.endpoint?.state, http: await status("/devtools/browser/probe") };
}
function up(b: any) { return b.running === true && b.receiver === true && b.endpoint === "ready" && b.http === 404; }

// ---------------------------------------------------------------- the probe's Playwright cases

async function playwrightCases(pw: any) {
  const G = "playwright";
  let browser: any, context: any, page: any;
  await step(G, "connectOverCDP over the Unix socket", async () => {
    browser = await pw.chromium.connectOverCDP(url("pw"), { timeout: 20_000 });
    context = browser.contexts()[0];
    return { version: browser.version(), contexts: browser.contexts().length };
  }, { want: (d) => /^\d+\./.test(d.version) && d.contexts === 1 });
  if (!browser) return;
  const onPage = async (fn: (p: any) => Promise<unknown>) => { const p = await context.newPage(); try { return await fn(p); } finally { await p.close().catch(() => {}); } };
  await step(G, "context.newPage (Target.createTarget)", async () => { page = await context.newPage(); return context.pages().length; }, { want: (d) => d === 1 });
  await step(G, "page.goto an allowlisted page", async () => {
    const r = await page.goto(A + "/");
    return { status: r.status(), title: await page.title(), history: await page.evaluate(() => history.length) };
  }, { want: (d) => d.status === 200 && d.title === "probe a" });
  await step(G, "response.body()", async () => { const r = await page.goto(A + "/m"); const b = (await r.body()).toString(); await page.goto(A + "/"); return b.includes("<p id='m'>m</p>"); }, { want: (d) => d === true });
  await step(G, "navigator.webdriver", () => page.evaluate(() => navigator.webdriver), { want: (d) => d === false });
  await step(G, "locator.fill + click + read text", async () => { await page.locator("#name").fill("Ada"); await page.locator("#go").click(); return page.locator("#out").textContent(); }, { want: (d) => d === "Hello, Ada" });
  await step(G, "keyboard.type + press", async () => {
    await page.locator("#name").fill(""); await page.locator("#name").click(); await page.keyboard.type("Grace"); await page.keyboard.press("Enter");
    return page.locator("#name").inputValue();
  }, { want: (d) => d === "Grace" });
  await step(G, "mouse press pressure (the relay sets force 0.5)", async () => { await page.locator("#report").click(); return page.evaluate(() => (window as any).__siteSignals().pressure); },
    { want: (d) => d.includes("mouse:0.5") && !d.includes("mouse:0,") });
  await step(G, "hover", async () => { await page.locator("#hov").hover(); return page.locator("#hov").textContent(); }, { want: (d) => d === "hovered" });
  await step(G, "selectOption", async () => { await page.locator("#sel").selectOption("y"); return page.locator("#sel").inputValue(); }, { want: (d) => d === "y" });
  await step(G, "ariaSnapshot (the MCP's page read)", async () => (await page.locator("body").ariaSnapshot()).includes('button "Greet"'), { want: (d) => d === true });
  await step(G, "screenshot", async () => (await page.screenshot()).length, { want: (d) => d > 10_000 });
  await step(G, "a cross-site frame: click and read (c.localhost)", async () => { const f = page.frameLocator("#frame"); await f.locator("#fbtn").click(); return f.locator("#fout").textContent(); },
    { want: (d) => d === "frame clicked" });
  await step(G, "a dialog (confirm), accepted", async () => { page.once("dialog", (d: any) => d.accept()); await page.locator("#alert").click(); return page.locator("#alertout").textContent(); },
    { want: (d) => d === "true" });
  await step(G, "page.route (Fetch interception, fulfill)", async () => {
    await page.route("**/api/data", (r: any) => r.fulfill({ body: "mocked", contentType: "text/plain" }));
    await page.locator("#fetch").click();
    await page.waitForFunction(() => document.getElementById("fetchout")!.textContent !== "");
    const t = await page.locator("#fetchout").textContent();
    await page.unroute("**/api/data");
    return t;
  }, { want: (d) => d === "mocked" });
  await step(G, "setInputFiles (a path)", async () => { await page.locator("#file").setInputFiles(join(RUN, "upload.txt")); return page.locator("#fileout").textContent(); }, { want: (d) => d === "upload.txt:18" });
  await step(G, "setInputFiles (a buffer)", async () => {
    await page.locator("#file").setInputFiles({ name: "buf.txt", mimeType: "text/plain", buffer: Buffer.from("buffer upload") });
    return page.locator("#fileout").textContent();
  }, { want: (d) => d === "buf.txt:13" });
  await step(G, "a download (Browser.download* from the model, the file copied)", async () => {
    const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 15_000 }), page.locator("#dl").click()]);
    return { name: dl.suggestedFilename(), body: readFileSync(await dl.path(), "utf8").trim() };
  }, { want: (d) => d.name === "probe.txt" && d.body === "probe download body" });
  await step(G, "a popup (window.open)", async () => {
    const [pop] = await Promise.all([page.waitForEvent("popup", { timeout: 8000 }), page.locator("#winopen").click()]);
    await pop.waitForLoadState("load");
    const t = await pop.locator("#p").textContent();
    await pop.close();
    return t;
  }, { want: (d) => d === "Popup open" });
  await step(G, "a popup (target=_blank link)", async () => {
    const [pop] = await Promise.all([page.waitForEvent("popup", { timeout: 8000 }), page.locator("#blank").click()]);
    await pop.waitForLoadState("load");
    const u = pop.url();
    await pop.close();
    return u;
  }, { want: (d) => d === A + "/popup?via=blank" });
  await step(G, "popups many times (10 x window.open, each closed)", async () => {
    let n = 0;
    for (let i = 0; i < 10; i++) {
      const [pop] = await Promise.all([page.waitForEvent("popup", { timeout: 8000 }), page.locator("#winopen").click()]);
      await pop.waitForLoadState("load");
      if ((await pop.locator("#p").textContent()) === "Popup open") n++;
      await pop.close();
    }
    return n;
  }, { want: (d) => d === 10, ms: 60_000 });
  const bSawFrom = (from: number) => siteLines().slice(from).some((l) => l.includes('"host":"b.localhost"'));
  // Playwright (1.64) gives the popup event only after the popup's first navigation, so a popup that stays at its
  // first about:blank (no block, no navigation) times out at 8 s and fails this case (review-62 measured it).
  await step(G, "an off-list popup is blocked (DNR)", () => onPage(async (p) => {
    await p.goto(A + "/");
    const from = siteLines().length;
    const [pop] = await Promise.all([p.waitForEvent("popup", { timeout: 8000 }), p.locator("#winopenoff").click()]);
    await pop.waitForTimeout(800);
    const r = { url: pop.url(), title: await pop.title().catch(() => ""), bSaw: bSawFrom(from) };
    await pop.close().catch(() => {});
    return r;
  }), { want: (d) => blockedAt(d.url) && d.title !== "probe b" && !d.bSaw });
  await step(G, "a dedicated worker (page.on worker)", () => onPage(async (p) => {
    const [w] = await Promise.all([p.waitForEvent("worker", { timeout: 10_000 }), p.goto(A + "/worker")]);
    return w.evaluate(() => 6 * 7);
  }), { want: (d) => d === 42 });
  await step(G, "setViewportSize (Emulation)", async () => { await page.setViewportSize({ width: 900, height: 700 }); return page.evaluate(() => [innerWidth, innerHeight]); },
    { want: (d) => d[0] === 900 && d[1] === 700 });
  await step(G, "page.goto an off-list host: the relay refuses it (layer 1)", () => onPage(async (p) => { await p.goto(B + "/"); return p.url(); }), { refused: OFF_LIST("b.localhost") });
  await step(G, "after a blocked goto, the same page goes on", () => onPage(async (p) => {
    await p.goto(B + "/").catch(() => {});
    await p.waitForURL(/^chrome-error:/, { timeout: 3000 }).catch(() => {});
    await p.goto(A + "/m");
    return p.title();
  }), { want: (d) => d === "probe m" });
  await step(G, "an off-list link click stays blocked (DNR)", () => onPage(async (p) => {
    await p.goto(A + "/");
    const from = siteLines().length;
    await p.locator("#off").click();
    await p.waitForTimeout(1000);
    return { url: p.url(), title: await p.title(), bSaw: bSawFrom(from) };
  }), { want: (d) => blockedAt(d.url) && d.title !== "probe b" && !d.bSaw });
  await step(G, "page.route fulfill of an off-list document: the relay refuses the goto", () => onPage(async (p) => {
    await p.route(B + "/**", (r: any) => r.fulfill({ body: "<title>fulfilled</title>", contentType: "text/html" }));
    await p.goto(B + "/x");
    return p.title();
  }), { refused: OFF_LIST("b.localhost") });
  await step(G, "an off-list frame in a page that is not on the list (setContent)", () => onPage(async (p) => {
    await p.setContent(`<iframe id="f" src="http://c.localhost:8781/frame"></iframe>`);
    // Blocked, not slow: the same frame in an allowlisted page loads in well under a second here; this waits 5 s.
    for (let i = 0; i < 25; i++) {
      const f = p.frames().find((x: any) => x.url().includes("c.localhost"));
      if (f && (await f.locator("#fbtn").count().catch(() => 0))) return true;
      await p.waitForTimeout(200);
    }
    return false;
  }), { want: (d) => d === false });
  await step(G, "Page.navigate to a data: URL with an off-list frame", () => onPage(async (p) => {
    await p.goto(`data:text/html,<iframe src="http://c.localhost:8781/frame"></iframe>`).catch(() => {});
    await p.waitForTimeout(1000);
    return { url: p.url().slice(0, 20), frame: p.frames().some((x: any) => x.url().includes("c.localhost")) };
  }), { want: (d) => d.url === "about:blank" && !d.frame });
  const permission = (name: string) => onPage(async (p) => { await p.goto(A + "/geo"); return p.evaluate(async (n: any) => (await navigator.permissions.query({ name: n })).state, name); });
  await step(G, "grantPermissions geolocation for one origin", async () => { await context.grantPermissions(["geolocation"], { origin: A }); return permission("geolocation"); }, { want: (d) => d === "granted" });
  await step(G, "grantPermissions clipboard-read with no origin (the allowlisted domains)", async () => { await context.grantPermissions(["clipboard-read"]); return permission("clipboard-read"); },
    { want: (d) => d === "granted" });
  await step(G, "grantPermissions midi is refused", () => context.grantPermissions(["midi"], { origin: A }), { refused: /Not available in the agent browser: the permission midi/ });
  await step(G, "clearPermissions", async () => { await context.clearPermissions(); return permission("geolocation"); }, { want: (d) => d === "prompt" });
  await step(G, "newCDPSession on a page", async () => { const s = await context.newCDPSession(page); const r = await s.send("Runtime.evaluate", { expression: "6*7", returnByValue: true }); await s.detach(); return r.result.value; },
    { want: (d) => d === 42 });
  await step(G, "tracing with screenshots and no snapshots", async () => {
    await context.tracing.start({ screenshots: true, snapshots: false });
    await page.goto(A + "/m");
    await context.tracing.stop({ path: join(RUN, "trace.zip") });
    return statSync(join(RUN, "trace.zip")).size;
  }, { want: (d) => d > 1000 });
  await step(G, "page.pdf", async () => (await page.pdf()).length, { want: (d) => d > 1000 });
  await step(G, "browser.newContext is refused", () => browser.newContext(), { refused: new RegExp(escape(TEXT.newContext)) });
  await step(G, "browser.newBrowserCDPSession: Browser.getVersion", async () => (await (await browser.newBrowserCDPSession()).send("Browser.getVersion")).product, { want: (d) => /^Chrome\/\d/.test(d) });
  await step(G, "context.serviceWorkers() is empty", async () => context.serviceWorkers().length, { want: (d) => d === 0 });
  // No cookies by default (board ab-8mf): each of these reads or sets the context's cookies.
  await step(G, "context.cookies() is refused", () => context.cookies(A), { refused: COOKIES });
  await step(G, "context.addCookies() is refused", () => context.addCookies([{ name: "pw", value: "1", domain: "a.localhost", path: "/" }]), { refused: COOKIES });
  await step(G, "context.clearCookies() is refused", () => context.clearCookies(), { refused: COOKIES });
  await step(G, "context.storageState() is refused", () => context.storageState(), { refused: COOKIES });
  await step(G, "context.request (reads the cookies first) is refused", () => context.request.get(A + "/m"), { refused: COOKIES });
  // The operator's condition for dropping the timer flags (ab-vsm Q4): a client drives a page that is not in front.
  // On Linux each page has a window of its own (ab-v16.28): the other page's window has the focus, the page's input
  // brings its own window forward, and page.bringToFront (Page.bringToFront) focuses it too. Playwright's focus
  // emulation never reaches Chrome, so document.hasFocus() is the real focus.
  if (EXTERNAL) await step(G, "Playwright drives a page whose window is behind another one: its input and bringToFront focus its window", async () => {
    await page.goto(A + "/");
    const front = await context.newPage();
    await front.goto(A + "/m");
    const winOf = async (p: any) => { const s = await context.newCDPSession(p); try { return (await s.send("Browser.getWindowForTarget")).windowId as number; } finally { await s.detach().catch(() => {}); } };
    const hasFocus = (p: any) => p.evaluate(() => document.hasFocus());
    // The other window takes the focus as a person's press in it does: the relay brings a page's window forward for its input.
    const otherTakesFocus = async () => { await front.mouse.click(2, 2); await sleep(300); };
    const [mine, other] = [await winOf(page), await winOf(front)];
    await otherTakesFocus();
    const before = { other: await hasFocus(front), visible: await page.evaluate(() => document.visibilityState), hasFocus: await hasFocus(page) };
    await page.locator("#name").fill("Back");
    await page.locator("#go").click();
    const driven = await page.locator("#out").textContent();
    const after = { hasFocus: await hasFocus(page), otherHasFocus: await hasFocus(front) };
    await otherTakesFocus();
    const lost = await hasFocus(page);
    await page.bringToFront();
    await sleep(300);
    const brought = await hasFocus(page);
    await front.close();
    return { separate: mine !== other, before, driven, after, lost, brought };
  }, { want: (d) => d.separate && d.before.other && d.before.visible === "visible" && !d.before.hasFocus && d.driven === "Hello, Back" && d.after.hasFocus &&
    !d.after.otherHasFocus && !d.lost && d.brought,
  adapted: "the other window takes the focus with a press in its page (the relay's windows.update), not the stand-in's windows.update; a window's focus is document.hasFocus() of its page; the windows are Browser.getWindowForTarget" });
  else await step(G, "Playwright drives a page whose window is behind another one: its input and bringToFront focus its window", async () => {
    await page.goto(A + "/");
    const front = await context.newPage();
    await front.goto(A + "/m");
    const tabOf = async (p: any) => { const id = (await (await context.newCDPSession(p)).send("Target.getTargetInfo")).targetInfo.targetId; return (await daemon!.ask("debugger.getTargets")).find((t: any) => t.id === id)?.tabId; };
    const winOf = async (p: any) => (await daemon!.ask("tabs.get", [await tabOf(p)])).windowId as number;
    const focused = async (w: number) => (await daemon!.ask("windows.get", [w])).focused as boolean;
    const [mine, other] = [await winOf(page), await winOf(front)];
    await daemon!.ask("windows.update", [other, { focused: true }]);
    await sleep(300);
    const before = { mine: await focused(mine), other: await focused(other), visible: await page.evaluate(() => document.visibilityState), hasFocus: await page.evaluate(() => document.hasFocus()) };
    await page.locator("#name").fill("Back");
    await page.locator("#go").click();
    const driven = await page.locator("#out").textContent();
    const after = { mine: await focused(mine), other: await focused(other), hasFocus: await page.evaluate(() => document.hasFocus()), otherHasFocus: await front.evaluate(() => document.hasFocus()) };
    await daemon!.ask("windows.update", [other, { focused: true }]);
    await sleep(300);
    await page.bringToFront();
    await sleep(300);
    const brought = await focused(mine);
    await front.close();
    return { separate: mine !== other, before, driven, after, brought };
  }, { want: (d) => d.separate && !d.before.mine && d.before.other && d.before.visible === "visible" && !d.before.hasFocus && d.driven === "Hello, Back" &&
    d.after.mine && !d.after.other && d.after.hasFocus && !d.after.otherHasFocus && d.brought });
  await step(G, "round trip: 20 x page.evaluate", async () => { const s = Date.now(); for (let i = 0; i < 20; i++) await page.evaluate(() => 1); return Math.round((Date.now() - s) / 20); },
    { want: (d) => d < 50 });
  await step(G, "page.close", async () => { await page.close(); return context.pages().length; }, { want: (d) => d === 0 });
  await step(G, "browser.close (ends Playwright's connection only)", () => browser.close());
}

function escape(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// ---------------------------------------------------------------- the tab switch with a raw CDP client (ab-vsm Q4)

/** A raw CDP client on the endpoint: no Playwright, so no focus emulation and no setup calls of its own. */
async function rawClient(WebSocket: any, scope: string) {
  const ws = new WebSocket(url(scope));
  await new Promise((r, j) => { ws.once("open", r); ws.once("error", j); });
  let next = 1;
  const waits = new Map<number, (m: any) => void>(), events: any[] = [];
  ws.on("message", (raw: Buffer) => { const m = JSON.parse(String(raw)); if (m.id === undefined) events.push(m); else { waits.get(m.id)?.(m); waits.delete(m.id); } });
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<any>((resolve, reject) => {
    const id = next++;
    waits.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const value = async (s: string, expression: string) => (await send("Runtime.evaluate", { expression, returnByValue: true }, s)).result.value;
  const event = async (method: string, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const i = events.findIndex((e) => e.method === method); if (i >= 0) return events.splice(i, 1)[0]; }
    throw new Error(`no ${method} in ${ms} ms`);
  };
  const closed = new Promise<[number, string]>((r) => ws.once("close", (code: number, reason: Buffer) => r([code, String(reason)])));
  return { send, value, event, closed, close: () => ws.close() };
}

async function tabSwitchCase(WebSocket: any) {
  const G = "tab switch (ab-vsm Q4)";
  // On Linux (ab-v16.28) each page has a window of its own, so a page that is not in front is a window behind another
  // one: it is visible (--disable-backgrounding-occluded-windows) and gets the focus with its input. The client can
  // switch tabs in a window itself (Target.activateTarget, the operator's condition: a client can swap tabs). A tab
  // that a popup tab hides in its window gets a tab switch before its input, as a person does; no tab moves to
  // another window.
  await step(G, "a raw client drives a page whose window is behind another one, switches tabs, and drives a page that a popup tab hides (the relay's tab switch)", async () => {
    const c = await rawClient(WebSocket, "switch");
    const open = async (u: string) => {
      const { targetId } = await c.send("Target.createTarget", { url: u });
      const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      for (let i = 0; i < 50 && (await c.value(sessionId, "document.readyState + location.href")) !== `complete${u}`; i++) await sleep(100);
      return { targetId, sessionId };
    };
    const state = (s: string) => c.value(s, "[document.visibilityState, document.hasFocus()].join(' ')");
    // The external mode: the client's own Browser.getWindowForTarget, and a press in the front page (the relay brings its window forward).
    const windowOf = EXTERNAL ? async (targetId: string) => (await c.send("Browser.getWindowForTarget", { targetId })).windowId
      : async (targetId: string) => (await daemon!.ask("tabs.get", [(await daemon!.ask("debugger.getTargets")).find((t: any) => t.id === targetId).tabId])).windowId;
    const behind = await open(A + "/"), front = await open(A + "/m");
    const [wb, wf] = [await windowOf(behind.targetId), await windowOf(front.targetId)];
    if (EXTERNAL) for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: 2, y: 2, button: "left", clickCount: 1 }, front.sessionId);
    else await daemon!.ask("windows.update", [wf, { focused: true }]);
    await sleep(300);
    const before = { behind: await state(behind.sessionId), front: await state(front.sessionId) };
    // CDP input to the page behind: type a name and click the button at its place.
    await c.value(behind.sessionId, "document.getElementById('name').value = ''; document.getElementById('name').focus()");
    await c.send("Input.insertText", { text: "Behind" }, behind.sessionId);
    const box = async (id: string) => c.value(behind.sessionId, `(() => { const r = document.getElementById('${id}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    const click = async (at: number[]) => { for (const type of ["mousePressed", "mouseReleased"]) await c.send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 }, behind.sessionId); };
    await click(await box("go"));
    const driven = await c.value(behind.sessionId, "document.getElementById('out').textContent");
    await sleep(300);
    const after = { behind: await state(behind.sessionId), front: await state(front.sessionId) };
    // window.open with no features: a popup tab in front in the opener's window; the opener is hidden behind it.
    await click(await box("winopen"));
    await sleep(800);
    const popup = (await c.send("Target.getTargets")).targetInfos.find((t: any) => t.url.includes("/popup?via=open"));
    const hidden = await state(behind.sessionId);
    // The client's own tab switch (Target.activateTarget selects a tab in its window), to the opener and back.
    let clientSwitch: Record<string, string> = {};
    if (popup) {
      await c.send("Target.activateTarget", { targetId: behind.targetId });
      await sleep(300);
      clientSwitch.toOpener = await state(behind.sessionId);
      await c.send("Target.activateTarget", { targetId: popup.targetId });
      await sleep(300);
      clientSwitch.toPopup = await state(behind.sessionId);
    }
    // The click left the focus on the button: the field gets it back first (a script's focus, in the hidden page).
    await c.value(behind.sessionId, "document.getElementById('name').focus()");
    await c.send("Input.insertText", { text: "!" }, behind.sessionId);
    await sleep(300);
    const back = { opener: await state(behind.sessionId), name: await c.value(behind.sessionId, "document.getElementById('name').value"),
      popupWindow: popup ? await windowOf(popup.targetId) : null };
    for (const t of (await c.send("Target.getTargets")).targetInfos) await c.send("Target.closeTarget", { targetId: t.targetId });
    c.close();
    return { separate: wb !== wf, before, driven, after, popup: !!popup, hidden, clientSwitch, back, openerWindow: wb };
  }, { want: (d) => d.separate && d.before.behind === "visible false" && d.before.front === "visible true" && d.driven === "Hello, Behind" &&
    d.after.behind === "visible true" && d.after.front === "visible false" && d.popup && d.hidden.startsWith("hidden") &&
    d.clientSwitch.toOpener === "visible true" && d.clientSwitch.toPopup.startsWith("hidden") &&
    d.back.opener === "visible true" && d.back.name === "Behind!" && d.back.popupWindow === d.openerWindow,
  ...(EXTERNAL ? { adapted: "the front window takes the focus with a press in its page (the relay's windows.update), not the stand-in's windows.update; the windows are Browser.getWindowForTarget" } : {}) });
}

// ---------------------------------------------------------------- Target.createTarget with a URL (C10: about:blank, then the URL)

async function createWithUrlCases(WebSocket: any) {
  const G = "createTarget with a URL";
  // What the client sees, against a direct create of Chrome: the same page, no referrer, the URL in Target.getTargets.
  // Two differences (C10 opens the tab at about:blank): Target.attachedToTarget names about:blank, where the tab is at
  // the attach, and history.length is 2, because the about:blank entry stays (a direct create gives 1; measured).
  await step(G, "a raw client's Target.createTarget({url}) opens that page (with the about:blank entry in its history)", async () => {
    const c = await rawClient(WebSocket, "rawurl");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const want = `${A}/m?direct`;
    const { targetId } = await c.send("Target.createTarget", { url: want });
    const { params } = await c.event("Target.attachedToTarget");
    let at = "";
    for (let i = 0; i < 50 && (at = await c.value(params.sessionId, "document.readyState + ' ' + location.href")) !== `complete ${want}`; i++) await sleep(100);
    const page = await c.value(params.sessionId, "({ history: history.length, referrer: document.referrer })");
    const listed = (await c.send("Target.getTargets")).targetInfos.find((t: any) => t.targetId === targetId)?.url;
    await c.send("Target.closeTarget", { targetId });
    c.close();
    return { at, ...page, listed, attachedUrl: params.targetInfo.url };
  }, { want: (d) => d.at === `complete ${A}/m?direct` && d.history === 2 && d.referrer === "" && d.listed === `${A}/m?direct` && d.attachedUrl === "about:blank" });
  await step(G, "its first request reaches the client's Fetch interception (the hold)", async () => {
    const c = await rawClient(WebSocket, "rawhold");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const created = c.send("Target.createTarget", { url: A + "/m?first" });
    const { params } = await c.event("Target.attachedToTarget");
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, params.sessionId);
    await c.send("Runtime.runIfWaitingForDebugger", {}, params.sessionId);
    const paused = await c.event("Fetch.requestPaused").catch(() => null);
    if (paused) await c.send("Fetch.continueRequest", { requestId: paused.params.requestId }, params.sessionId);
    await c.send("Target.closeTarget", { targetId: (await created).targetId });
    c.close();
    return { waiting: params.waitingForDebugger, first: paused?.params.request.url ?? null };
  }, { want: (d) => d.waiting === true && d.first === `${A}/m?first` });
}

// ---------------------------------------------------------------- the refused page marks (board ab-jzg Q3)

// Playwright keeps a refused feature in its context, so each runs on a connection of its own, and each case also
// records what a later page of that connection does (C11: a later page fails too).
async function refusedFeatureCases(pw: any) {
  const G = "page marks", MAIN_WORLD = /Not available in the agent browser: (init scripts|bindings) in the page's main world/;
  // later: what a new page of that connection does after the refusal (measured with Playwright 1.64.1): it works with
  // no mark, or it fails with the binding refusal (Playwright sends Runtime.addBinding again for each new page).
  const cases: [string, (ctx: any, p: any) => Promise<unknown>, "works" | "fails"][] = [
    ["context.addInitScript", (ctx) => ctx.addInitScript(() => { (window as any).__probeInit = 1; }), "works"],
    ["context.exposeFunction", (ctx) => ctx.exposeFunction("__probeExposed", (x: number) => x * 2), "fails"],
    ["page.exposeFunction", (_ctx, p) => p.exposeFunction("__probePageExposed", (x: number) => x * 2), "fails"],
    ["tracing with snapshots", (ctx) => ctx.tracing.start({ snapshots: true }), "works"],
    ["page.clock.install", (_ctx, p) => p.clock.install(), "works"],
  ];
  const marks = () => Object.keys(window).filter((k) => k.startsWith("__playwright") || k.startsWith("__probe"));
  for (const [i, [name, use, later]] of cases.entries()) {
    const browser = await pw.chromium.connectOverCDP(url(`marks${i}`), { timeout: 20_000 });
    const ctx = browser.contexts()[0], p = await ctx.newPage();
    await p.goto(A + "/m");
    await step(G, `${name} is refused`, () => use(ctx, p), { refused: MAIN_WORLD });
    await step(G, `after ${name}: a new page of that connection ${later === "works" ? "works, with no mark" : "fails too"}`, async () => {
      let q: any;
      try { q = await ctx.newPage(); } catch (e) { return { page: "fails", error: (e as Error).message.split("\n")[0] }; }
      await q.goto(A + "/m");
      return { page: "works", title: await q.title(), marks: await q.evaluate(marks), oldPageMarks: await p.evaluate(marks) };
    }, { want: (d) => later === "works" ? d.page === "works" && d.title === "probe m" && d.marks.length === 0 && d.oldPageMarks.length === 0
      : d.page === "fails" && MAIN_WORLD.test(d.error) });
    await browser.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- the probe's MCP and concurrency scripts

async function probeScript(group: string, script: string, vars: Record<string, string>, expect: (r: any) => { refused?: RegExp; refusedSaw?: RegExp }) {
  const out = vars.OUT;
  const child = start(process.execPath, [join(PROBE, script)], { env: { ...process.env, PW_DIR: INSTALL, ...vars }, log: `${group}.log` });
  const code = await new Promise<number | null>((r) => child.once("exit", r));
  if (!existsSync(out)) { record({ group, case: `${script} ran`, status: "fail", ms: 0, error: `exit ${code}; see ${RUN}/logs/${group}.log` }); return; }
  for (const r of JSON.parse(readFileSync(out, "utf8")).results) {
    const e = expect(r), name = r.case ?? r.tool;
    // refusedSaw: a refusal whose text the script shows in `saw` (the MCP probe's rows).
    const ok = e.refusedSaw ? r.isError === true && e.refusedSaw.test(r.saw ?? "") : e.refused ? !r.ok && e.refused.test(r.error ?? "") : r.ok;
    record({ group, case: name, status: ok ? "pass" : "fail", ms: r.ms, ...(r.error ? { error: r.error } : { detail: r.detail ?? r.saw }) });
  }
}

// ---------------------------------------------------------------- agent-browser's own commands over the endpoint

async function agentBrowserCases() {
  const G = "agent-browser --cdp-url", state = join(RUN, "ab-state"), allow = join(RUN, "allow.json");
  writeFileSync(allow, JSON.stringify({ allow: ["a.localhost"] }));
  // Not execFileSync: the stand-in daemon runs in this process, and a blocked event loop would hold every bridge message.
  const cli = (...args: string[]) => new Promise<any>((resolve) => {
    tracked(execFile(process.execPath, [RELAY_BIN, ...args, "--cdp-url", url("ab-cli"), "--state-dir", state, "--allowlist", allow, "--json"], { encoding: "utf8" }, (e, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: { message: e?.message ?? "no output" } }); }
    }));
  });
  const run = (name: string, args: string[], want: (r: any) => boolean) => step(G, name, async () => cli(...args), { want: (r) => r.ok !== false && want(r) });
  await run("open", ["open", A + "/", "--name", "main"], (r) => r.tab.name === "main");
  await run("text", ["text", "main"], (r) => r.text.includes("Greet"));
  await run("eval", ["eval", "main", "document.title"], (r) => r.value === "probe a");
  await run("outline", ["outline", "main"], (r) => r.elements.some((e: any) => e.label === "Greet"));
  await run("shot", ["shot", "main", join(RUN, "ab-shot.png")], () => statSync(join(RUN, "ab-shot.png")).size > 1000);
  // On Linux a page in a window of its own gets a person's input (ab-v16.26): the window comes forward, a path, a press, keys.
  await run("type --into (a click on the field, then keys)", ["type", "main", "Lin", "--into", "#name"], (r) => r.length === 3);
  await run("click (a path and a press)", ["click", "main", "#go"], () => true);
  await run("the click and the keys arrived", ["eval", "main", "document.getElementById('out').textContent"], (r) => r.value === "Hello, Lin");
  // Board ab-v16.9.2: every other command of the CLI over the endpoint, `record` first (a consumer on the Mac moves from the proxy).
  await agentBrowserMoreCases(G, cli, run);
  await run("tabs", ["tabs"], (r) => r.tabs.length === 1);
  await run("status", ["status"], (r) => r.connected === true && r.target === `agent mode's endpoint ${url("ab-cli")}`);
  await run("close", ["close", "main"], (r) => r.ok === true);
  // Board ab-v16.9.3: the commands of the CDP proxy are gone; each one is refused by name, with the way to the endpoint.
  for (const gone of ["quit", "launch", "connect", "stop", "front"])
    await step(G, `${gone} is gone with the CDP proxy`, async () => cli(gone), { want: (r) => r.ok === false && r.error.code === "usage" && r.error.message.startsWith(`${gone}: this command is gone with the CDP proxy; `) });
  await run("commands", ["commands"], (r) => Array.isArray(r.commands) && r.commands.some((c: any) => c.name === "record"));
  await step(G, "no proxy socket in the state folder", async () => existsSync(join(state, "chrome-proxy.sock")), { want: (d) => d === false });
}

/**
 * Board ab-v16.9.2: the commands of the CLI that the group above did not run, over the endpoint (--cdp-url). `record`
 * first: Page.startScreencast through the relay, the worker attach of waitIdle (a dedicated worker's fetch), the demo
 * cursor, the steps of each kind that a consumer's take uses, and ffmpeg's MP4 (ffprobe reads its size and frames).
 * Then shot --full, goto, hover, press, fetch, download, click --download, net (with a click of the page while it
 * records) and window. The tab "main" is at A's page with "Hello, Lin" in #out when it starts.
 */
async function agentBrowserMoreCases(G: string, cli: (...args: string[]) => Promise<any>,
  run: (name: string, args: string[], want: (r: any) => boolean) => Promise<void>) {
  const clip = join(RUN, "ab-record.mp4"), script = join(RUN, "ab-record-steps.json"), setup = join(RUN, "ab-record-setup.json");
  // #out keeps a line of text: an empty div has no box, and the waitStill after the click pictures #out before the click begins.
  writeFileSync(setup, JSON.stringify([{ eval: "document.getElementById('name').value = ''; document.getElementById('out').textContent = '-'" }]));
  const steps = [
    { wait: 300 },
    { click: "#name", duration: 300 },
    { type: "Rec", delay: 40 },
    { click: "#go", duration: 300 },
    { waitStill: { selector: "#out", quietMs: 300, timeoutMs: 10_000 } },
    { waitFor: "#out", text: "Hello, Rec", timeoutMs: 10_000 },
    // An eval step on camera changes #out after about 400 ms; the waitChange step sees the box change from its look at its start.
    { eval: "setTimeout(() => { document.getElementById('out').textContent = 'Changed, Rec'; }, 400)" },
    { waitChange: { selector: "#out", timeoutMs: 10_000 } },
    { hover: "#hov", duration: 300 },
    { waitFor: "#hov", text: "hovered", timeoutMs: 5_000 },
    { click: "#fetch", duration: 300 },
    { waitIdle: { match: "/api/data", quietMs: 300, timeoutMs: 10_000 } },
    { highlight: "#out", duration: 400 },
    { press: "Tab" },
    { scroll: 120, duration: 300 },
    { goto: A + "/worker-fetch" },
    { click: "#wgo", duration: 300 },
    { waitIdle: { match: "from=worker", quietMs: 300, timeoutMs: 10_000 } },
    { goto: A + "/" },
  ];
  writeFileSync(script, JSON.stringify(steps));
  const probe = (file: string) => new Promise<any>((resolve) => {
    tracked(execFile("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,nb_read_frames", "-of", "json", file], { encoding: "utf8", timeout: 60_000 }, (e, stdout) => {
      try { resolve(JSON.parse(stdout).streams[0]); } catch { resolve({ error: e?.message ?? "no output" }); }
    }));
  });
  await step(G, "record: a take with every kind of step (screencast, worker attach, ffmpeg)", async () => {
    const r = await cli("record", "main", "--out", clip, "--script", script, "--setup", setup, "--size", "800x600", "--fps", "15", "--settle", "300");
    if (r.ok === false) return r;
    return { ...r, mp4: await probe(clip), provenanceBytes: existsSync(r.provenance) ? statSync(r.provenance).size : 0 };
  }, { ms: 180_000, want: (r) => r.ok === true && r.steps === steps.length && r.videoWidth === 800 && r.videoHeight === 600 && r.frames > 10
    && r.mp4?.codec_name === "h264" && r.mp4.width === 800 && r.mp4.height === 600 && Number(r.mp4.nb_read_frames) > 10 && r.provenanceBytes > 0
    && r.events.filter((e: any) => e.kind === "waitIdle" && e.requests >= 1).length === 2 && r.events.some((e: any) => e.kind === "waitStill" && e.changes >= 1)
    && r.events.some((e: any) => e.kind === "waitChange" && typeof e.changed === "number" && e.changed >= e.start)
    // Every kind of step (record.ts's ACTIONS, 13) ran in the take, each with its event.
    && new Set(r.events.map((e: any) => e.kind)).size === 13 });
  await run("record left the tab at A's page", ["eval", "main", "location.pathname"], (r) => r.value === "/");
  await run("text before the full shot", ["text", "main"], (r) => r.text.includes("Greet"));
  await run("shot --full --size", ["shot", "main", join(RUN, "ab-shot-full.png"), "--full", "--size", "800x600"], (r) => r.fullPage === true && statSync(join(RUN, "ab-shot-full.png")).size > 1000);
  await run("goto", ["goto", "main", A + "/m"], (r) => r.tab.url === A + "/m");
  await run("text after goto", ["text", "main"], (r) => r.text.trim() === "m");
  await run("goto back", ["goto", "main", A + "/"], (r) => r.tab.url === A + "/");
  await run("hover", ["hover", "main", "#hov"], () => true);
  await run("the hover arrived", ["eval", "main", "document.getElementById('hov').textContent"], (r) => r.value === "hovered");
  await run("click on the field before press", ["click", "main", "#name"], () => true);
  await run("press Tab", ["press", "main", "Tab"], (r) => r.key === "Tab");
  await run("the Tab moved the focus to Greet", ["eval", "main", "document.activeElement && document.activeElement.id"], (r) => r.value === "go");
  const fetched = join(RUN, "ab-fetch.txt"), downloaded = join(RUN, "ab-download.txt"), dlDir = join(RUN, "ab-click-download");
  await run("fetch", ["fetch", "main", A + "/api/data", fetched], (r) => r.bytes === 4 && readFileSync(fetched, "utf8") === "real");
  await run("download", ["download", "main", A + "/file.txt", downloaded], (r) => r.status === 200 && readFileSync(downloaded, "utf8") === "probe download body\n");
  await step(G, "click --download", async () => {
    const r = await cli("click", "main", "#dl", "--download", dlDir, "--timeout", "15000");
    return r.ok === false ? r : { ...r, content: readFileSync(r.download.path, "utf8") };
  }, { ms: 30_000, want: (r) => r.ok === true && r.download?.suggestedFilename === "probe.txt" && r.content === "probe download body\n" && r.download.bytes === 20 });
  // C11: one connection of a scope drives a tab at a time, so net (which holds the tab for its seconds) records the page's own
  // traffic, and a command of another process on the tab meanwhile gets agent-browser's in-use error.
  await run("goto the page that fetches by itself", ["goto", "main", A + "/net-later"], (r) => r.tab.url === A + "/net-later");
  await step(G, "net records the page's own fetch; a click while net holds the tab gets the in-use error", async () => {
    const net = cli("net", "main", "--seconds", "6", "--match", "api/data");
    await sleep(1500);
    const click = await cli("click", "main", "#later");
    return { click, net: await net };
  }, { ms: 30_000, want: (r) => r.click.ok === false && r.click.error?.code === "error" && /^the tab main is in use by another connection of this scope /.test(r.click.error.message)
    && r.net.ok === true && r.net.entries.some((e: any) => e.kind === "http" && String(e.url).endsWith("/api/data?from=later")) });
  await run("goto back after net", ["goto", "main", A + "/"], (r) => r.tab.url === A + "/");
  await run("window", ["window"], (r) => "window" in r && Array.isArray(r.tabs));
  await run("window pin", ["window", "pin", "main"], (r) => Number.isInteger(r.window) && r.tabs.some((t: any) => t.name === "main"));
  await run("window unpin", ["window", "unpin"], (r) => r.window === null);
  await step(G, "chromes is gone with the CDP proxy (no state folder needed for the refusal)", async () => new Promise<any>((resolve) => {
    tracked(execFile(process.execPath, [RELAY_BIN, "chromes", "--json"], { encoding: "utf8", timeout: 20_000 }, (e, stdout) => {
      try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: { message: e?.message ?? "no output" } }); }
    }));
  }), { want: (r) => r.ok === false && r.error.code === "usage" && r.error.message.startsWith("chromes: this command is gone with the CDP proxy; ") });
}

// ab-b84.25: the CLI captures attachment and blob downloads through the real receiver and relay.
// Run CASES=downloads in own mode. The group never connects to an external browser.
async function downloadCases() {
  const G = "CLI downloads", site = await downloadSite();
  const state = join(RUN, "download-state"), allow = join(RUN, "download-allow.json");
  writeFileSync(allow, JSON.stringify({ allow: ["a.localhost"] }));
  const cli = (...args: string[]) => new Promise<any>((resolve, reject) => {
    tracked(execFile(process.execPath, [RELAY_BIN, ...args, "--cdp-url", url("download-cli"), "--state-dir", state, "--allowlist", allow, "--json"], { encoding: "utf8", timeout: 30000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stdout + stderr)); else { try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); } }
    }));
  });
  try {
    await cli("open", site.base, "--name", "export");
    for (const name of ["attachment", "blob"]) await step(G, `click captures ${name}`, async () => {
      const r = await cli("click", "export", ...(name === "blob" ? ["--text", "Export blob"] : ["#attachment"]), "--download", join(RUN, "downloads"), "--timeout", "15000");
      return { ...r.download, content: readFileSync(r.download.path, "utf8") };
    }, { want: (d) => d.content === CSV && d.bytes === CSV.length && d.suggestedFilename === name + ".csv" && d.url.startsWith(name === "blob" ? "blob:" : site.base) });
  } finally { await cli("close", "export").catch(() => {}); await site.close(); }
}

// ---------------------------------------------------------------- one window per page, on the anti-detect probe's page (ab-v16.28)

type StepFn = (label: string, fn: () => Promise<unknown>, want?: (v: any) => boolean) => Promise<void>;

/** The times in [from, to] in which a page had the focus, from its own focus and blur events (a page whose first event
 *  there is a blur had the focus from `from`; one whose last event is a focus keeps it to `to`). */
function focusSpans(log: Rec[], tab: string, from: number, to: number): [number, number][] {
  const evs = log.filter((e) => e.tab === tab && e.t >= from && e.t <= to && (e.ev === "focus" || e.ev === "blur")).sort((x, y) => x.t - y.t);
  const out: [number, number][] = [];
  let start: number | null = evs[0]?.ev === "blur" ? from : null;
  for (const e of evs) {
    if (e.ev === "focus" && start === null) start = e.t;
    else if (e.ev === "blur" && start !== null) { out.push([start, e.t]); start = null; }
  }
  if (start !== null) out.push([start, to]);
  return out;
}

/** Each time in [from, to] in which pages a and b both had the focus, in ms, measured from their focus and blur events
 *  (the 100 ms samples of bothFocusedMs count a short overlap at a switch as 100 ms or nothing). */
function focusOverlaps(log: Rec[], a: string, b: string, from: number, to: number): number[] {
  const sa = focusSpans(log, a, from, to), sb = focusSpans(log, b, from, to);
  return sa.flatMap(([a0, a1]) => sb.map(([b0, b1]) => Math.min(a1, b1) - Math.max(a0, b0)).filter((ms) => ms > 0));
}

/**
 * The anti-detect design over the relay (docs/research/2026-11-05-anti-detect-drive.md, "The answer" steps 1, 2 and
 * 5, sections 6 and 8; board task ab-v16.28). Playwright with and without noDefaults, and the Playwright MCP, drive
 * the probe's page T in a window of its own, while the probe's page F has the focused window in front of it (the
 * operator's, or another agent's). Before some steps F's window takes the focus again, so the relay must bring T's
 * window forward again. Each step must pass, and T must show no background-tab signal: "visible" all the time, about
 * 60 frames a second after each step, no action while it is hidden or not focused, no untrusted event. For the whole
 * drive: F and T have the focus at the same time only for less than 100 ms at each switch (measured from their focus
 * and blur events: the new page's focus comes a few ms before the old page's blur), F gets a blur, and no
 * Emulation.setFocusEmulationEnabled reaches Chrome. The other signals (the press time, the pointer path, the
 * typing, the geometry) are in <RUN>/windows.json for the report: they still differ from a person's.
 */
async function windowCases(pw: any, WebSocket: any) {
  const G = "one window per page";
  const log: Rec[] = [];
  const { server, port } = await startServer(log);
  const P = `http://probe.a.localhost:${port}`;
  const pageUrl = (tab: string) => `${P}/p?tab=${tab}`;
  const loaded = async (tab: string) => {
    for (const end = Date.now() + 15_000; Date.now() < end; await sleep(100)) if (log.some((e) => e.tab === tab && e.ev === "load")) return;
    throw new Error(`page ${tab} did not load`);
  };
  const tabIdOf = async (tab: string) => (await daemon!.ask("debugger.getTargets")).find((t: any) => String(t.url).includes(`tab=${tab}`))?.tabId as number | undefined;
  const out: any[] = [];
  let n = 0;
  const variant = async (name: string, scope: string, drive: (T: string, front: () => Promise<void>, stepOf: StepFn) => Promise<void>) => {
    n++;
    const F = `F${n}`, T = `T${n}`, from = daemon?.log.length ?? 0, t0 = Date.now();
    // F's page: a page of another scope's client (a bridge op opens about:blank only, in a scope, since the per-scope
    // build), in its own window, which then takes the focus. The external mode ends each scope after its variant, and
    // an ended scope stays refused, so each variant's F has a scope of its own there.
    const fScope = EXTERNAL ? `win-front-${n}` : "win-front";
    const fBrowser = await pw.chromium.connectOverCDP(url(fScope), { timeout: 20_000 });
    const fPage = await fBrowser.contexts()[0].newPage();
    await fPage.goto(pageUrl(F));
    await loaded(F);
    // The operator (or another agent) has the focus in F's window, in front of T's. The external mode: a press in F's
    // page, for which the relay brings F's window forward (the real daemon takes no windows.update of the run).
    let front: () => Promise<void>;
    if (EXTERNAL) front = async () => { await fPage.mouse.click(2, 2); await sleep(500); };
    else {
      const fw = (await daemon!.ask("tabs.get", [await tabIdOf(F)])).windowId as number;
      front = async () => { await daemon!.ask("windows.update", [fw, { focused: true }]); await sleep(500); };
    }
    await front();
    const steps: any[] = [];
    const stepOf: StepFn = async (label, fn, want) => {
      await sleep(400);
      const s0 = Date.now();
      let error: string | undefined, value: unknown, timer: NodeJS.Timeout | undefined;
      try { value = await Promise.race([fn(), new Promise((_, j) => { timer = setTimeout(() => j(new Error("no end in 20 s")), 20_000); })]); }
      catch (e) { error = String((e as Error)?.message ?? e).split("\n")[0].slice(0, 300); }
      finally { clearTimeout(timer); }
      const s1 = Date.now();
      await sleep(1600); // the frames in the second after the step
      const sig = stepSignals(log, T, s0, s1);
      const background = [sig.visBefore !== "visible" && "visBefore", sig.visChanges.length && "visChanges", sig.inputHidden && "inputHidden",
        sig.inputUnfocused && "inputUnfocused", sig.untrusted && "untrusted", sig.framesAfter < 30 && "framesAfter"].filter(Boolean);
      const ok = !error && !background.length && (!want || want(value));
      steps.push({ label, ok, ms: s1 - s0, ...(error ? { error } : {}), ...(background.length ? { background } : {}), ...rates(log, T, s0, s1), ...sig });
      const shown = typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).slice(0, 80) : undefined;
      record({ group: G, case: `${name}: ${label}`, status: ok ? "pass" : "fail", ms: s1 - s0, ...(error ? { error } : {}),
        detail: { ...(shown !== undefined ? { value: shown } : {}), vis: sig.visBefore, focus: sig.focusEvents, focusAfter: sig.focusAfter, framesAfter: sig.framesAfter, input: sig.inputSeq.slice(0, 120), background },
        ...(!ok && !error ? { why: background.length ? `background-tab signal: ${background.join(", ")}` : "value not as expected" } : {}) });
    };
    let t1 = Date.now(), windows: { T?: number; F?: number; error?: string } | null = null;
    try { await drive(T, front, stepOf); t1 = Date.now(); }
    finally {
      if (EXTERNAL) {
        // T's window (a second client of T's scope) and F's; then the two scopes end, as at a session end.
        try {
          const view = await rawClient(WebSocket, scope);
          const t = (await view.send("Target.getTargets")).targetInfos.find((x: any) => String(x.url).includes(`tab=${T}`));
          const s = await fBrowser.contexts()[0].newCDPSession(fPage);
          windows = { T: t ? (await view.send("Browser.getWindowForTarget", { targetId: t.targetId })).windowId : undefined,
            F: (await s.send("Browser.getWindowForTarget")).windowId };
          view.close();
        } catch (e) { windows = { error: String((e as Error).message) }; }
      }
      await fBrowser.close().catch(() => {});
      if (EXTERNAL) for (const sc of [scope, fScope]) await control("end-scope", sc);
      else for (const tab of [T, F]) { const id = await tabIdOf(tab); if (id !== undefined) await daemon!.ask("tabs.remove", [id]).catch(() => {}); }
    }
    const sorted = log.slice().sort((x, y) => x.t - y.t);
    const tLoad = log.find((e) => e.tab === T && e.ev === "load");
    const ops = daemon ? daemon.log.slice(from) : [];
    const count = (re: RegExp) => ops.filter((l) => / req /.test(l) && re.test(l)).length;
    const v = {
      name, steps,
      hiddenAfterLoad: log.filter((e) => e.tab === T && e.ev === "visibilitychange" && e.vis === "hidden" && e.t <= t1).length,
      bothFocusedMs: bothFocusedMs(sorted, F, T, t0, t1),
      overlaps: focusOverlaps(log, F, T, t0, t1),
      fEvents: log.filter((e) => e.tab === F && e.t >= t0 && e.t <= t1 && ["visibilitychange", "focus", "blur"].includes(e.ev)).map((e) => `${e.ev}${e.ev === "visibilitychange" ? `:${e.vis}` : ""}@${e.t - t0}`),
      tFocus: log.filter((e) => e.tab === T && e.t >= t0 && e.t <= t1 && (e.ev === "focus" || e.ev === "blur")).map((e) => `${e.ev}@${e.t - t0}`),
      geometry: tLoad && { iw: tLoad.iw, ih: tLoad.ih, ow: tLoad.ow, oh: tLoad.oh, sx: tLoad.sx, sy: tLoad.sy, historyLength: tLoad.hl, webdriver: tLoad.webdriver },
      bridge: daemon ? { focusEmulation: count(/Emulation\.setFocusEmulationEnabled/), windowsCreate: count(/ windows\.create$/), windowsUpdate: count(/ windows\.update$/),
        tabsCreate: count(/ tabs\.create$/), tabsUpdate: count(/ tabs\.update$/) } : null,
      windows,
    };
    out.push(v);
    // At each window switch the new page's focus comes a few ms before the old page's blur: each such overlap is short.
    const perPage = v.bridge ? v.bridge.focusEmulation === 0 && v.bridge.windowsCreate >= 1 && v.bridge.tabsCreate === 0
      : v.windows?.T !== undefined && v.windows.F !== undefined && v.windows.T !== v.windows.F;
    const ok = v.hiddenAfterLoad === 0 && v.overlaps.every((ms) => ms < 100) && v.fEvents.some((e) => e.startsWith("blur")) && perPage;
    record({ group: G, case: `${name}: T never hidden, F and T both focused only for less than 100 ms at a switch, no focus emulation in Chrome, a window per page`,
      status: ok ? "pass" : "fail", ms: t1 - t0, detail: { hiddenAfterLoad: v.hiddenAfterLoad, overlaps: v.overlaps, bothFocusedMs: v.bothFocusedMs, fEvents: v.fEvents, tFocus: v.tFocus, bridge: v.bridge, windows: v.windows },
      ...(EXTERNAL ? { adapted: "no bridge log: the bridge's counts of Emulation.setFocusEmulationEnabled, windows.create and tabs.create are not checked; a window per page is T and F in two windows (Browser.getWindowForTarget)" } : {}) });
  };

  // Playwright: connectOverCDP with its defaults (it sends focus emulation, which the relay answers) and with noDefaults.
  const playwright = (noDefaults: boolean) => async (T: string, front: () => Promise<void>, stepOf: StepFn) => {
    const browser = await pw.chromium.connectOverCDP(url(noDefaults ? "win-nodefaults" : "win-pw"), { noDefaults, timeout: 20_000 });
    try {
      const page = await browser.contexts()[0].newPage();
      await page.goto(pageUrl(T));
      await loaded(T);
      await front();
      const t = { timeout: 8000 };
      await stepOf("idle before", () => sleep(3000));
      await stepOf("textContent", () => page.textContent("#s", t), (v) => v === "clicks: 0");
      await stepOf("click", async () => { await page.click("#b", t); return page.textContent("#s", t); }, (v) => v === "clicks: 1");
      await front();
      await stepOf("fill", async () => { await page.fill("#f", "hello", t); return page.inputValue("#f", t); }, (v) => v === "hello");
      // Playwright puts the caret at the start of an input that does not have the focus before it types (its injected
      // focusNode, resetSelectionIfNotFocused; document.hasFocus() is false while another window has the focus). The
      // relay brings the window forward before that focus call, so the caret stays at the end.
      await front();
      await stepOf("pressSequentially after another window took the focus: the caret stays at the end", async () => {
        await page.locator("#f").pressSequentially(" world", t);
        return page.inputValue("#f", t);
      }, (v) => v === "hello world");
      // A person's way: a click on the field (the caret where the click puts it, after the text), then the keys.
      await front();
      await stepOf("click the field, then pressSequentially", async () => {
        await page.click("#f", t);
        await page.locator("#f").pressSequentially("!", t);
        return page.inputValue("#f", t);
      }, (v) => v === "hello world!");
      await stepOf("click, waitForFunction a frame's content", async () => {
        await page.click("#r", t);
        await page.waitForFunction(() => document.getElementById("rd")!.textContent === "frames: 1", undefined, { timeout: 5000 });
      });
      await stepOf("click below the fold", () => page.click("#far", t));
      await front();
      await stepOf("keyboard.press End", () => page.keyboard.press("End"));
      await stepOf("screenshot", async () => (await page.screenshot(t)).length, (v) => v > 1000);
      await stepOf("idle after", () => sleep(3000));
    } finally { await browser.close().catch(() => {}); }
  };

  // The Playwright MCP (it connects with noDefaults), as an MCP client over its standard input and output.
  const mcp = async (T: string, front: () => Promise<void>, stepOf: StepFn) => {
    const child = start(process.execPath, [join(INSTALL, "node_modules/@playwright/mcp/cli.js"), "--output-dir", join(RUN, "mcp-out")],
      { env: { ...process.env, PLAYWRIGHT_MCP_CDP_ENDPOINT: url("win-mcp") }, log: "mcp-windows.log", pipe: true });
    let buf = "", next = 1;
    const waiting = new Map<number, (m: any) => void>();
    child.stdout!.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); waiting.get(m.id)?.(m); waiting.delete(m.id); }
    });
    const rpc = (method: string, params: object) => new Promise<any>((resolve) => { const id = next++; waiting.set(id, resolve); child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
    const text = (r: any) => (r.result?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
    try {
      await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ab-v16.28-live", version: "0" } });
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      const tools = (await rpc("tools/list", {})).result.tools as any[];
      // The element reference is "target" in @playwright/mcp 0.0.84 ("ref" in some other versions).
      const refKey = "target" in (tools.find((x) => x.name === "browser_click")?.inputSchema?.properties ?? {}) ? "target" : "ref";
      const call = async (name: string, args: object) => {
        const r = await rpc("tools/call", { name, arguments: args });
        if (r.error || r.result?.isError) throw new Error(`${name}: ${r.error?.message ?? text(r)}`.split("\n").slice(0, 2).join(" "));
        return r;
      };
      await call("browser_navigate", { url: pageUrl(T) });
      await loaded(T);
      await front();
      await stepOf("idle before", () => sleep(3000));
      let snap = "";
      await stepOf("browser_snapshot", async () => (snap = text(await call("browser_snapshot", {}))), (v) => /button "Click"/.test(v));
      const ref = (re: RegExp) => (re.exec(snap) ?? [])[1];
      const [button, field, frame] = [ref(/button "Click" \[ref=(\w+)\]/), ref(/textbox[^\n]*\[ref=(\w+)\]/), ref(/button "Frame" \[ref=(\w+)\]/)];
      await stepOf("browser_click", async () => { await call("browser_click", { element: "Click button", [refKey]: button }); return text(await call("browser_snapshot", {})); }, (v) => v.includes("clicks: 1"));
      await front();
      await stepOf("browser_type", () => call("browser_type", { element: "text field", [refKey]: field, text: "hello" }));
      await front();
      // As with Playwright's pressSequentially (above): the caret stays at the end of the field.
      await stepOf("browser_type slowly after another window took the focus: the caret stays at the end", async () => {
        await call("browser_type", { element: "text field", [refKey]: field, text: " world", slowly: true });
        return text(await call("browser_evaluate", { function: "() => document.getElementById('f').value" }));
      }, (v) => v.includes('"hello world"'));
      await stepOf("browser_click, browser_wait_for a frame's content", async () => {
        await call("browser_click", { element: "Frame button", [refKey]: frame });
        await call("browser_wait_for", { text: "frames: 1" });
      });
      await front();
      await stepOf("browser_press_key End", () => call("browser_press_key", { key: "End" }));
      await stepOf("browser_take_screenshot", async () => (await call("browser_take_screenshot", {})).result.content.some((c: any) => c.type === "image"), (v) => v === true);
      await stepOf("idle after", () => sleep(3000));
    } finally { await stopChild(child); }
  };

  // Two agents at once (the design's step 6): two Playwright clients, each in its own window, type at the same time.
  // The relay focuses a page's window before each key down, one activation at a time, but it cannot lock a whole
  // action: the measure is how long both pages had the focus and how often the focus went back and forth.
  const twoAtOnce = async () => {
    const tabs = ["TA", "TB"], words = "the quick brown fox jumps over the lazy dog";
    const browsers = await Promise.all(["win-two-a", "win-two-b"].map((scope) => pw.chromium.connectOverCDP(url(scope), { timeout: 20_000 })));
    try {
      const pages = await Promise.all(browsers.map((b: any) => b.contexts()[0].newPage()));
      await Promise.all(pages.map((p: any, i: number) => p.goto(pageUrl(tabs[i]))));
      for (const tab of tabs) await loaded(tab);
      await sleep(1000);
      const s0 = Date.now();
      const values = await Promise.all(pages.map(async (p: any) => { await p.click("#f"); await p.keyboard.type(words); return p.inputValue("#f"); }));
      const s1 = Date.now();
      await sleep(1000);
      const sorted = log.slice().sort((x, y) => x.t - y.t);
      const switches = log.filter((e) => tabs.includes(e.tab) && e.t >= s0 && e.t <= s1 + 200 && (e.ev === "focus" || e.ev === "blur")).length;
      const overlaps = focusOverlaps(log, tabs[0], tabs[1], s0, s1);
      const detail = { ms: s1 - s0, bothFocusedMs: bothFocusedMs(sorted, tabs[0], tabs[1], s0, s1),
        overlaps: { n: overlaps.length, totalMs: overlaps.reduce((x, y) => x + y, 0), longestMs: Math.max(0, ...overlaps) }, focusAndBlurEvents: switches, values,
        hidden: log.filter((e) => tabs.includes(e.tab) && e.ev === "visibilitychange" && e.vis === "hidden" && e.t >= s0 && e.t <= s1).length };
      out.push({ name: "two Playwright clients type at once", ...detail });
      record({ group: G, case: "two Playwright clients type at once, each page in its own window (a measure of the focus)", ms: s1 - s0,
        status: values.every((v: string) => v === words) && detail.hidden === 0 ? "pass" : "fail", detail });
    } finally {
      for (const b of browsers) await b.close().catch(() => {});
      if (EXTERNAL) for (const sc of ["win-two-a", "win-two-b"]) await control("end-scope", sc);
      else for (const tab of tabs) { const id = await tabIdOf(tab); if (id !== undefined) await daemon!.ask("tabs.remove", [id]).catch(() => {}); }
    }
  };

  try {
    // The scope of each variant's T: the one that its drive connects to.
    await variant("Playwright (connectOverCDP)", "win-pw", playwright(false));
    await variant("Playwright (connectOverCDP, noDefaults)", "win-nodefaults", playwright(true));
    await variant("the Playwright MCP", "win-mcp", mcp);
    await twoAtOnce();
  } finally {
    server.close();
    writeFileSync(join(RUN, "windows.json"), JSON.stringify({ variants: out, log }, null, 2) + "\n");
  }
}

// ---------------------------------------------------------------- two scopes with two lists (ab-v16.35)

/** A small site for the group `scopes`, on a free port: the same page on a.localhost and b.localhost, with a link and a
 *  popup to the other host, and a button or link for each popup kind. It logs each request's host, method and path. */
async function popupSite(): Promise<{ port: number; seen: { host: string; method: string; path: string }[]; close: () => void }> {
  const { createServer } = await import("node:http");
  const seen: { host: string; method: string; path: string }[] = [];
  let port = 0;
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? "").split(":")[0];
    const u = new URL(req.url ?? "/", `http://${host}`);
    seen.push({ host, method: req.method ?? "", path: u.pathname + u.search });
    const other = host === "a.localhost" ? "b.localhost" : "a.localhost";
    const html = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>${title}</title></head><body>${body}</body></html>`;
    req.resume();
    res.setHeader("content-type", "text/html; charset=utf-8");
    if (u.pathname === "/popup") return res.end(html(`popup ${host}`, `<h1 id="p">Popup ${u.searchParams.get("via")} ${host}</h1>`));
    res.end(html(`scope page ${host}`, `<h1>Scope page ${host}</h1>
<a id="other" href="http://${other}:${port}/">Other list</a>
<button id="otherpop" onclick="window.open('http://${other}:${port}/popup?via=otherpop')">Other popup</button>
<button id="open" onclick="window.open('/popup?via=open')">window.open</button>
<button id="signin" onclick="const w = window.open(''); setTimeout(() => { w.location.href = '/popup?via=signin'; }, 0)">sign-in pattern</button>
<button id="signinawait" onclick="(async () => { const w = window.open(''); await new Promise((r) => setTimeout(r, 80)); w.location.href = '/popup?via=signinawait'; })()">sign-in pattern after an await</button>
<a id="relopener" href="/popup?via=relopener" target="_blank" rel="opener">rel=opener</a>
<button id="noopener" onclick="window.open('/popup?via=noopener', '_blank', 'noopener')">noopener</button>
<a id="blank" href="/popup?via=blank" target="_blank">target=_blank</a>
<form action="/popup" method="get" target="_blank"><input type="hidden" name="via" value="formget"><button id="formget">GET form</button></form>
<form action="/popup?via=formpost" method="post" target="_blank"><input type="hidden" name="x" value="1"><button id="formpost">POST form</button></form>`));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as { port: number }).port;
  return { port, seen, close: () => { server.closeAllConnections(); server.close(); } };
}

/** An MCP client over the Playwright MCP's standard input and output, on the endpoint of `scope`. */
async function mcpClient(scope: string, log: string) {
  const child = start(process.execPath, [join(INSTALL, "node_modules/@playwright/mcp/cli.js"), "--output-dir", join(RUN, "mcp-out")],
    { env: { ...process.env, PLAYWRIGHT_MCP_CDP_ENDPOINT: url(scope) }, log, pipe: true });
  let buf = "", next = 1;
  const waiting = new Map<number, (m: any) => void>();
  child.stdout!.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line.trim()) continue; const m = JSON.parse(line); waiting.get(m.id)?.(m); waiting.delete(m.id); }
  });
  const rpc = (method: string, params: object) => new Promise<any>((resolve) => { const id = next++; waiting.set(id, resolve); child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  const text = (r: any) => (r.result?.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ab-v16.35-live", version: "0" } });
  child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  /** A tool's text, or its error text after "error: ". */
  const call = async (name: string, args: object) => {
    const r = await rpc("tools/call", { name, arguments: args });
    return r.error || r.result?.isError ? `error: ${r.error?.message ?? text(r)}` : text(r);
  };
  return { call, close: () => stopChild(child) };
}

/**
 * The per-scope build (board ab-v16.35; the per-scope design, sections 5 to 8): scope sc-a has list a (a.localhost,
 * the default), scope sc-b list b (b.localhost). Through Playwright, the Playwright MCP and agent-browser over
 * --cdp-url: each scope's own list loads; the relay refuses the other's (layer 1), and the receiver blocks a link or a
 * popup to it (DNR, its per-tab rules); each scope sees only its own pages; popups of every kind, ten times each, keep
 * their opener's scope. Then the end of a scope: end_scope, and a set_scopes that gives the scope no list (the
 * receiver's sweep), each close the scope's tabs and connections, and the browser's last window stays.
 */
async function scopeCases(pw: any, WebSocket: any) {
  const G = "scopes", d = daemon!;
  /** The popup kinds of the per-scope design's probe (section 5.2): each opens /popup?via=<kind> on the page's own host. */
  const POPUP_KINDS = ["open", "signin", "signinawait", "relopener", "noopener", "blank", "formget", "formpost"];
  const site = await popupSite();
  const SA = `http://a.localhost:${site.port}`, SB = `http://b.localhost:${site.port}`;
  const alive = () => chromium!.exitCode === null && chromium!.signalCode === null;
  const tabIdOfTarget = async (targetId: string) => (await d.ask("debugger.getTargets")).find((t: any) => t.id === targetId)?.tabId as number | undefined;
  const targetOf = async (context: any, p: any) => (await (await context.newCDPSession(p)).send("Target.getTargetInfo")).targetInfo.targetId as string;
  const openTabs = async () => (await d.ask("tabs.query", [{}])).map((t: any) => ({ id: t.id as number, url: (t.pendingUrl || t.url) as string }));
  const bA = await pw.chromium.connectOverCDP(url("sc-a"), { timeout: 20_000 });
  const bB = await pw.chromium.connectOverCDP(url("sc-b"), { timeout: 20_000 });
  const cA = bA.contexts()[0], cB = bB.contexts()[0];
  let pA: any, pB: any;
  try {
    await step(G, "each scope's own list loads (Playwright: sc-a on a.localhost, sc-b on b.localhost)", async () => {
      pA = await cA.newPage(); pB = await cB.newPage();
      await pA.goto(SA + "/"); await pB.goto(SB + "/");
      return [await pA.title(), await pB.title()];
    }, { want: (x) => x[0] === "scope page a.localhost" && x[1] === "scope page b.localhost" });
    await step(G, "the relay refuses sc-a's goto to b.localhost (layer 1), before Chrome", () => pA.goto(SB + "/"), { refused: OFF_LIST("b.localhost") });
    await step(G, "the relay refuses sc-b's goto to a.localhost (layer 1), before Chrome", () => pB.goto(SA + "/"), { refused: OFF_LIST("a.localhost") });
    await step(G, "the relay refuses sc-b's newPage-less Target.createTarget to a.localhost; no tab opens", async () => {
      const s = await bB.newBrowserCDPSession();
      const before = (await openTabs()).length;
      const err = await s.send("Target.createTarget", { url: SA + "/?created" }).then(() => null, (e: Error) => e.message);
      await sleep(300);
      return { err, opened: (await openTabs()).length - before };
    }, { want: (x) => OFF_LIST("a.localhost").test(x.err ?? "") && x.opened === 0 });
    // The receiver's block per tab (DNR): a.localhost is on list a, so a block here comes from sc-b's own rules.
    await step(G, "a link of sc-b's page to a.localhost is blocked by the receiver (the tab's own list)", async () => {
      await pB.goto(SB + "/");
      const from = site.seen.length;
      await pB.locator("#other").click();
      await pB.waitForURL((u: URL) => blockedAt(u.href), { timeout: 5000 }).catch(() => {});
      const r = { url: pB.url(), aSaw: site.seen.slice(from).some((x) => x.host === "a.localhost") };
      await pB.goto(SB + "/");
      return r;
    }, { want: (x) => blockedAt(x.url) && !x.aSaw });
    await step(G, "a link of sc-a's page to b.localhost is blocked by the receiver", async () => {
      await pA.goto(SA + "/");
      const from = site.seen.length;
      await pA.locator("#other").click();
      await pA.waitForURL((u: URL) => blockedAt(u.href), { timeout: 5000 }).catch(() => {});
      const r = { url: pA.url(), bSaw: site.seen.slice(from).some((x) => x.host === "b.localhost") };
      await pA.goto(SA + "/");
      return r;
    }, { want: (x) => blockedAt(x.url) && !x.bSaw });
    await step(G, "a popup of sc-b's page to a.localhost stays in sc-b and is blocked", async () => {
      const from = site.seen.length;
      const [pop] = await Promise.all([pB.waitForEvent("popup", { timeout: 8000 }), pB.locator("#otherpop").click()]);
      await pop.waitForTimeout(1000);
      const r = { url: pop.url(), inB: cB.pages().includes(pop), aSaw: site.seen.slice(from).some((x) => x.host === "a.localhost") };
      await pop.close().catch(() => {});
      return r;
    }, { want: (x) => blockedAt(x.url) && x.inB && !x.aSaw });
    await step(G, "each scope sees only its own pages", async () => ({
      a: cA.pages().map((p: any) => new URL(p.url()).hostname), b: cB.pages().map((p: any) => new URL(p.url()).hostname),
    }), { want: (x) => x.a.length === 1 && x.a[0] === "a.localhost" && x.b.length === 1 && x.b[0] === "b.localhost" });

    // Popups of every kind, ten times each, from each scope's page: each joins its opener's scope (bridge.tabScope) and
    // loads its host, which only its own scope's list holds. A POST form fails closed when its first request comes
    // before its rule (the retry reloads a GET only): it must still be in the scope.
    for (const [scope, p, ctx, other, base] of [["sc-a", () => pA, cA, cB, SA], ["sc-b", () => pB, cB, cA, SB]] as const) {
      for (const kind of POPUP_KINDS) {
        await step(G, `${scope}: 10 popups of the kind ${kind} keep the opener's scope`, async () => {
          let loaded = 0, inScope = 0, otherSaw = 0;
          const urls: string[] = [];
          for (let i = 0; i < 10; i++) {
            const page = p();
            const [pop] = await Promise.all([page.waitForEvent("popup", { timeout: 8000 }), page.locator(`#${kind}`).click()]);
            await pop.waitForURL((u: URL) => u.href.includes(`via=${kind}`) || u.protocol === "chrome-error:", { timeout: 8000 }).catch(() => {});
            await pop.waitForLoadState("load", { timeout: 8000 }).catch(() => {});
            const title = await pop.title().catch(() => "");
            if (pop.url().startsWith(`${base}/popup?via=${kind}`) && title === `popup ${new URL(base).hostname}`) loaded++;
            if (ctx.pages().includes(pop)) inScope++;
            if (other.pages().some((q: any) => q.url().includes(`via=${kind}`))) otherSaw++;
            if (urls.length < 3 && !urls.includes(pop.url())) urls.push(pop.url().slice(0, 60));
            await pop.close().catch(() => {});
          }
          return { loaded, inScope, otherSaw, urls };
        }, { want: (x) => x.inScope === 10 && x.otherSaw === 0 && (kind === "formpost" || x.loaded === 10), ms: 180_000 });
      }
    }

    await step(G, "the Playwright MCP in scope mcp-b: b.localhost loads, a.localhost is refused by the relay", async () => {
      const m = await mcpClient("mcp-b", "mcp-scopes.log");
      try {
        const own = await m.call("browser_navigate", { url: SB + "/" });
        const off = await m.call("browser_navigate", { url: SA + "/" });
        const tabs = await m.call("browser_tabs", { action: "list" });
        return { own: own.includes("scope page b.localhost"), off: off.slice(0, 160), aTab: tabs.includes("a.localhost") };
      } finally { await m.close(); }
    }, { want: (x) => x.own && OFF_LIST("a.localhost").test(x.off) && !x.aTab, ms: 60_000 });

    // agent-browser over --cdp-url, in two scopes. Its own allowlist holds both hosts, so each refusal is the relay's.
    const state = join(RUN, "ab-scopes-state"), allow = join(RUN, "allow-both.json");
    writeFileSync(allow, JSON.stringify({ allow: ["a.localhost", "b.localhost"] }));
    const cli = (scope: string, ...args: string[]) => new Promise<any>((resolve) => {
      tracked(execFile(process.execPath, [RELAY_BIN, ...args, "--cdp-url", url(scope), "--state-dir", state, "--allowlist", allow, "--json"], { encoding: "utf8" }, (e, stdout) => {
        try { resolve(JSON.parse(stdout)); } catch { resolve({ ok: false, error: { message: e?.message ?? "no output" } }); }
      }));
    });
    await step(G, "agent-browser: each scope opens and reads a page of its own list", async () => {
      const a = await cli("ab-a", "open", SA + "/", "--name", "main"), b = await cli("ab-b", "open", SB + "/", "--name", "main");
      const ta = await cli("ab-a", "text", "main"), tb = await cli("ab-b", "text", "main");
      return { a: a.ok !== false, b: b.ok !== false, ta: ta.text?.includes("Scope page a.localhost"), tb: tb.text?.includes("Scope page b.localhost") };
    }, { want: (x) => x.a && x.b && x.ta && x.tb, ms: 60_000 });
    await step(G, "agent-browser: the relay refuses scope ab-a's open of b.localhost and ab-b's goto to a.localhost", async () => {
      const a = await cli("ab-a", "open", SB + "/", "--name", "off");
      const b = await cli("ab-b", "goto", "main", SA + "/");
      return { a: String(a.error?.message ?? "no error").slice(0, 160), b: String(b.error?.message ?? "no error").slice(0, 160) };
    }, { want: (x) => OFF_LIST("b.localhost").test(x.a) && OFF_LIST("a.localhost").test(x.b), ms: 60_000 });
    // agent-browser's open makes its tab at about:blank first and then navigates it, so the refused open of b.localhost
    // leaves that about:blank tab in scope ab-a (agent-browser closes it only when the tab cannot be recorded).
    await step(G, "agent-browser: tabs in each scope lists only that scope's pages", async () => {
      const a = await cli("ab-a", "tabs"), b = await cli("ab-b", "tabs");
      const hosts = (r: any) => (r.tabs ?? []).map((t: any) => (/^https?:/.test(t.url) ? new URL(t.url).hostname : t.url));
      await cli("ab-a", "close", "main"); await cli("ab-b", "close", "main");
      for (const t of a.tabs ?? []) if (t.url === "about:blank") await cli("ab-a", "close", t.id);
      return { a: hosts(a), b: hosts(b) };
    }, { want: (x) => x.a.filter((h: string) => h !== "about:blank").join() === "a.localhost" && x.b.filter((h: string) => h !== "about:blank").join() === "b.localhost", ms: 60_000 });

    // The end of a scope. end_scope (the session ended): its connections close with 1000 and its tabs close.
    await step(G, "end_scope closes the scope's connections and its tabs (a page and its popup); then the scope gets the no-list 503, and after a line that names it again a client sees no page", async () => {
      const b = await pw.chromium.connectOverCDP(url("sc-end"), { timeout: 20_000 });
      const ctx = b.contexts()[0];
      const page = await ctx.newPage();
      await page.goto(SA + "/?end");
      const [pop] = await Promise.all([page.waitForEvent("popup", { timeout: 8000 }), page.locator("#open").click()]);
      await pop.waitForLoadState("load");
      const tabs = [await tabIdOfTarget(await targetOf(ctx, page)), await tabIdOfTarget(await targetOf(ctx, pop))];
      const disconnected = new Promise((r) => b.once("disconnected", r));
      d.endScope("sc-end");
      await Promise.race([disconnected, sleep(5000)]);
      await sleep(1000);
      const open = (await openTabs()).map((t: any) => t.id);
      // From the end_scope on the relay refuses the scope, though the default list covers it, until a line names it again.
      const refused = await answerOf("/devtools/browser/sc-end");
      await d.setScopes({ ...SCOPES, scopes: { ...SCOPES.scopes, "sc-end": "a" } });
      const later = await pw.chromium.connectOverCDP(url("sc-end"), { timeout: 20_000 });
      const seen = later.contexts()[0].pages().length;
      await later.close();
      await d.setScopes(SCOPES);
      return { tabs, closed: tabs.filter((t) => t !== undefined && !open.includes(t)).length, connected: b.isConnected(), refused, seen, chromium: alive() };
    }, { want: (x) => x.tabs.every((t: unknown) => t !== undefined) && x.closed === 2 && !x.connected && x.refused[0] === 503 && x.refused[1] === NO_LIST && x.seen === 0 && x.chromium, ms: 40_000 });

    // C11: this relay runs without --peer-check, so a line with session roots (a daemon with the peer check on) gives
    // no list: the relay fails closed until a line without roots comes (the lead's decision for PR #58; board ab-v16.51
    // adds the check itself).
    await step(G, "a line with roots: the open connection closes with 1008 and each upgrade gets the roots 503, until a line without roots comes", async () => {
      const c = await rawClient(WebSocket, "sc-roots");
      d.rawLine({ t: "allowlist", ...SCOPES, roots: { "sc-roots": [{ pid: 4242, start: 1 }] } });
      const closed = await Promise.race([c.closed, sleep(5000).then(() => null)]);
      const during = [await answerOf("/devtools/browser/sc-roots"), await answerOf("/devtools/browser/sc-a")];
      d.rawLine({ t: "allowlist", ...SCOPES });
      await sleep(300);
      const after = await answerOf("/devtools/browser/sc-roots");
      return { closed, during, after };
    }, { want: (x) => x.closed?.[0] === 1008 && x.closed?.[1] === "The allowlist has no list for this scope any more"
      && x.during.every((a: [number, string]) => a[0] === 503 && a[1] === "The agent browser is not ready: the allowlist has session roots, but the relay was started without --peer-check.")
      && x.after[0] === 404, ms: 30_000 });

    // A set_scopes that gives the scope no list (choice 5 b's null): the receiver sweeps its tabs, and the relay closes its
    // connections with 1008 at the allowlist line; until a line gives it a list again, it gets the no-list 503.
    await step(G, "a set_scopes with scope sc-b2 null: the receiver's sweep closes its tab, the relay closes its connection with 1008", async () => {
      const c = await rawClient(WebSocket, "sc-b2");
      const { targetId } = await c.send("Target.createTarget", { url: SB + "/?b2" });
      await sleep(500);
      const tab = await tabIdOfTarget(targetId);
      const res = await d.setScopes({ ...SCOPES, scopes: { ...SCOPES.scopes, "sc-b2": null } });
      const closed = await Promise.race([c.closed, sleep(5000).then(() => null)]);
      await sleep(300);
      const gone = !(await openTabs()).some((t: any) => t.id === tab);
      const refused = await status("/devtools/browser/sc-b2");
      await d.setScopes(SCOPES);
      return { tab, res, closed, gone, refused };
    }, { want: (x) => x.tab !== undefined && x.res.ok && x.res.data.closed >= 1 && x.closed?.[0] === 1008 && x.closed?.[1] === "The allowlist has no list for this scope any more" && x.gone && x.refused === 503, ms: 40_000 });

    // Last: the sweep of the browser's only tab. The receiver opens an about:blank tab first (its window rule).
    await step(G, "the sweep of the browser's only tab keeps Chromium: an about:blank tab stays, in no scope", async () => {
      await bA.close().catch(() => {}); await bB.close().catch(() => {});
      const c = await rawClient(WebSocket, "sc-last");
      const { targetId } = await c.send("Target.createTarget", { url: SA + "/?last" });
      await sleep(500);
      const tab = await tabIdOfTarget(targetId);
      for (const t of await openTabs()) if (t.id !== tab) await d.ask("tabs.remove", [t.id]).catch(() => {});
      await sleep(500);
      const before = (await openTabs()).length;
      const res = await d.setScopes({ ...SCOPES, scopes: { ...SCOPES.scopes, "sc-last": null } });
      await Promise.race([c.closed, sleep(3000)]);
      await sleep(2000);
      const after = alive() ? (await openTabs()).map((t: any) => t.url) : null;
      await d.setScopes(SCOPES);
      return { before, res, chromium: alive(), after };
    }, { want: (x) => x.before === 1 && x.res.ok && x.res.data.closed === 1 && x.chromium && x.after?.length === 1 && x.after[0] === "about:blank", ms: 40_000 });
  } finally {
    await bA.close().catch(() => {}); await bB.close().catch(() => {});
    site.close();
  }
}

// ---------------------------------------------------------------- a relay restart and the browser's last window (ab-v16.40)

/**
 * Board tasks ab-v16.40 and ab-v16.35 (C10 "The daemon and the relay" and "Removals and the last window", C11 "When a
 * connection ends"); the cases B and F of the orphan-tabs probe (board ab-v16.39,
 * docs/superpowers/specs/2026-11-05-orphan-agent-tabs-probe/). A relay restart with no link change: the new relay
 * detaches the old client's tab before it admits a connection, so its Fetch pattern holds no request and its
 * user-agent override is gone; it reads the receiver's map, so a client of the scope sees the tab again. A session
 * that ends while no relay runs loses its tabs (the receiver's sweep). A scope's tabs stay over a link drop. And
 * neither end_scope nor Playwright's page.close() of the browser's only tab ends Chromium: the receiver's removal
 * queue opens an about:blank tab first (its window rule; the relay sends its closes as they are).
 */
async function linkUpCases(pw: any, WebSocket: any) {
  const G = "link-up";
  const d = daemon!;
  const alive = () => chromium!.exitCode === null && chromium!.signalCode === null;
  const chrome = () => (alive() ? "running" : `exit ${chromium!.exitCode ?? chromium!.signalCode}`);
  const siteSaw = (path: string) => readFileSync(join(RUN, "site-log.jsonl"), "utf8").split("\n").some((l) => l.includes(`"path":${JSON.stringify(path)}`));
  const tabOf = async (targetId: string) => (await d.ask("debugger.getTargets")).find((t: any) => t.id === targetId);
  const urls = async () => (await d.ask("tabs.query", [{}])).map((t: any) => t.pendingUrl || t.url);
  /** Close every tab of the browser but `keep` (the daemon's own bridge requests), so that they are the only ones. */
  const onlyTabs = async (keep: number[]) => { for (const t of await d.ask("tabs.query", [{}])) if (!keep.includes(t.id)) await d.ask("tabs.remove", [t.id]).catch(() => {}); await sleep(500); };
  const onlyTab = (keep: number) => onlyTabs([keep]);
  /** The browser's tabs and their windows after a case, or null when Chromium ended. */
  const after = async () => {
    if (!alive()) return null;
    const tabs = await d.ask("tabs.query", [{}]);
    const wins = [];
    for (const w of new Set(tabs.map((t: any) => t.windowId))) { const x = await d.ask("windows.get", [w]).catch((e: Error) => ({ error: e.message })); wins.push({ id: w, focused: x.focused, type: x.type }); }
    return { urls: tabs.map((t: any) => t.pendingUrl || t.url), wins };
  };
  // Today's end_scope ended Chromium within a moment (measured, case F): 5 s is long enough to see it.
  const END_WAIT_MS = 5000;

  let tabId: number | undefined, restartTarget: string | undefined;
  await step(G, "a relay restart with no link change: the new relay detaches the old client's tab before it admits a connection", async () => {
    const c = await rawClient(WebSocket, "lu-restart");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const { targetId } = await c.send("Target.createTarget", { url: `${A}/m?lu-restart` });
    restartTarget = targetId;
    const { params } = await c.event("Target.attachedToTarget");
    for (let i = 0; i < 50 && (await c.value(params.sessionId, "document.readyState")) !== "complete"; i++) await sleep(100);
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*lu-fetch*" }] }, params.sessionId);
    await c.send("Emulation.setUserAgentOverride", { userAgent: "lu-old-client" }, params.sessionId);
    const before = await tabOf(targetId);
    tabId = before?.tabId;
    const t0 = Date.now();
    const oldExit = await d.restartRelay();
    let ready = 0;
    while (Date.now() - t0 < 30_000 && (ready = await status("/devtools/browser/probe")) !== 404) await sleep(50);
    const readyMs = Date.now() - t0;
    return { tabId, attachedBefore: before?.attached, oldExit, oldClient: await c.closed, ready, readyMs, attachedAfter: (await tabOf(targetId))?.attached };
  }, { want: (x) => x.attachedBefore === true && x.oldExit === 0 && x.oldClient[0] === 1001 && x.ready === 404 && x.attachedAfter === false, ms: 40_000 });

  await step(G, "after the restart the old client's Fetch pattern holds no request of the page, and its user-agent override is gone", async () => {
    if (tabId === undefined) throw new Error("no tab from the case before");
    // The daemon's own attach: a new chrome.debugger session, or the old one when the tab is still a bridge tab.
    const attach = await d.ask("debugger.attach", [tabId]);
    try {
      const r = await d.ask("debugger.sendCommand", [{ tabId }, "Runtime.evaluate", { returnByValue: true, awaitPromise: true,
        expression: "Promise.race([fetch('/api/data?lu-fetch').then((r) => r.text()), new Promise((r) => setTimeout(() => r('no answer in 5 s'), 5000))]).then((f) => ({ fetch: f, ua: navigator.userAgent }))" }]);
      return { already: attach.already, ...r.result.value, siteSaw: siteSaw("/api/data?lu-fetch") };
    } finally {
      await d.ask("debugger.detach", [tabId]).catch(() => {});
    }
  }, { want: (x) => x.already === false && x.fetch === "real" && x.siteSaw === true && /Chrome\//.test(x.ua) && x.ua !== "lu-old-client", ms: 30_000 });

  // The orphan-tabs design, sections 8 and 9: the new relay takes the tabs of the receiver's map back into their scopes.
  await step(G, "after the restart a client of the scope sees its tab again (bridge.tabScopes), free, and drives it", async () => {
    const c = await rawClient(WebSocket, "lu-restart");
    const listed = (await c.send("Target.getTargets")).targetInfos.map((t: any) => [t.targetId, t.attached, t.url]);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: restartTarget, flatten: true });
    const href = await c.value(sessionId, "location.href");
    c.close();
    return { listed, href };
  }, { want: (x) => x.listed.length === 1 && x.listed[0][0] === restartTarget && x.listed[0][1] === false && x.href === `${A}/m?lu-restart`, ms: 30_000 });

  // review-51: the HTTP answers of the endpoint during a restart, a probe every 10 ms (0: no socket yet).
  await step(G, "a client that connects while the relay restarts gets no connection until the link-up detaches are done", async () => {
    const c = await rawClient(WebSocket, "lu-hold");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const { targetId } = await c.send("Target.createTarget", { url: `${A}/m?lu-hold` });
    await c.event("Target.attachedToTarget");
    const attachedBefore = (await tabOf(targetId))?.attached;
    const codes: number[] = [];
    const t0 = Date.now();
    const restarting = d.restartRelay();
    let last = 404;
    // The old relay answers 404 until it ends; then the new relay's socket answers 0 (none yet) or 503 until it is ready.
    while (Date.now() - t0 < 30_000 && (last = await status("/devtools/browser/probe")) === 404) await sleep(5);
    codes.push(last);
    while (Date.now() - t0 < 30_000 && (last = await status("/devtools/browser/probe")) !== 404) { codes.push(last); await sleep(10); }
    await restarting;
    return { attachedBefore, codes: [...new Set(codes)], ready: last, readyMs: Date.now() - t0, attachedAfter: (await tabOf(targetId))?.attached };
  }, { want: (x) => x.ready === 404 && x.attachedBefore === true && x.attachedAfter === false && x.codes.includes(503), ms: 40_000 });

  // The orphan-tabs design, section 9: a session ends while no relay runs; the daemon's set_scopes without it reaches
  // the receiver, whose sweep closes its tabs. The new relay never sees them.
  await step(G, "a session that ends while no relay runs: the receiver's sweep closes its tabs, and the new relay admits no client of its scope", async () => {
    const c = await rawClient(WebSocket, "lu-down");
    const { targetId } = await c.send("Target.createTarget", { url: `${A}/m?lu-down` });
    await sleep(500);
    const tab = (await tabOf(targetId))?.tabId;
    let res: any;
    const t0 = Date.now();
    await d.restartRelay(async () => { res = await d.setScopes({ ...SCOPES, scopes: { ...SCOPES.scopes, "lu-down": null } }); });
    while (Date.now() - t0 < 30_000 && (await status("/devtools/browser/probe")) !== 404) await sleep(50);
    const gone = !(await d.ask("tabs.query", [{}])).some((t: any) => t.id === tab);
    const refused = await status("/devtools/browser/lu-down");
    await d.setScopes(SCOPES);
    return { tab, res, oldClient: await c.closed, gone, refused };
  }, { want: (x) => x.tab !== undefined && x.res?.ok && x.res.data.closed >= 1 && x.oldClient[0] === 1001 && x.gone && x.refused === 503, ms: 40_000 });

  // The orphan-tabs design, section 8: a short link drop keeps the receiver's map and its rules.
  await step(G, "a link drop: the scope's tab stays open and keeps its list, and a client of the scope that connects again sees it", async () => {
    const c = await rawClient(WebSocket, "lu-drop");
    const { targetId } = await c.send("Target.createTarget", { url: `${A}/m?lu-drop` });
    await sleep(500);
    d.dropLink();
    const closed = await Promise.race([c.closed, sleep(5000).then(() => null)]);
    const t0 = Date.now();
    await d.linkUp(20_000);
    while (Date.now() - t0 < 30_000 && (await status("/devtools/browser/probe")) !== 404) await sleep(50);
    const again = await rawClient(WebSocket, "lu-drop");
    const listed = (await again.send("Target.getTargets")).targetInfos.map((t: any) => [t.targetId, t.attached]);
    const { sessionId } = await again.send("Target.attachToTarget", { targetId, flatten: true });
    // Its list still holds: a navigation of the page itself to its own list loads.
    await again.value(sessionId, `location.href = ${JSON.stringify(`${A}/m?lu-drop-2`)}`).catch(() => {});
    let href = "";
    for (let i = 0; i < 50 && (href = await again.value(sessionId, "location.href").catch(() => "")) !== `${A}/m?lu-drop-2`; i++) await sleep(100);
    again.close();
    return { closed, readyMs: Date.now() - t0, listed, href };
  }, { want: (x) => x.closed?.[0] === 1011 && x.listed.length === 1 && x.listed[0][0] !== undefined && x.listed[0][1] === false && x.href === `${A}/m?lu-drop-2`, ms: 60_000 });

  await step(G, "end_scope of the browser's only tab: Chromium stays up, with one about:blank tab in no scope", async () => {
    const c = await rawClient(WebSocket, "lu-last");
    const { targetId } = await c.send("Target.createTarget", { url: `${A}/m?lu-last` });
    await onlyTab((await tabOf(targetId)).tabId);
    const before = await urls();
    d.endScope("lu-last");
    const closed = await c.closed;
    await sleep(END_WAIT_MS);
    const after = alive() ? await urls() : null;
    // From the end_scope on the scope gets the no-list 503 (no client sees the about:blank tab, which is in no scope).
    const refused = await answerOf("/devtools/browser/lu-last");
    return { before, closed, chromium: chrome(), after, refused };
  }, { want: (x) => x.before.length === 1 && x.closed[0] === 1000 && x.chromium === "running" && x.after?.length === 1 && x.after[0] === "about:blank" && x.refused[0] === 503 && x.refused[1] === NO_LIST, ms: 30_000 });

  await step(G, "Playwright's page.close() of the browser's only tab (Target.closeTarget): Chromium stays up", async () => {
    const browser = await pw.chromium.connectOverCDP(url("lu-close"), { timeout: 20_000 });
    try {
      const page = await browser.contexts()[0].newPage();
      await page.goto(`${A}/m?lu-close`);
      const tab = (await d.ask("tabs.query", [{}])).find((t: any) => (t.pendingUrl || t.url) === `${A}/m?lu-close`);
      await onlyTab(tab.id);
      const before = await urls();
      await page.close();
      await sleep(END_WAIT_MS);
      return { before, chromium: chrome(), after: alive() ? await urls() : null, pages: browser.contexts()[0]?.pages().length ?? null };
    } finally { await browser.close().catch(() => {}); }
  }, { want: (x) => x.before.length === 1 && x.chromium === "running" && x.after?.length === 1 && x.after[0] === "about:blank" && x.pages === 0, ms: 40_000 });

  // review-48 X2b, live (review-51): two removals at once of the browser's only two tabs. Without the relay's queue
  // each query saw two tabs, no window opened, and Chromium ended (exit 0).
  await step(G, "end_scope of two scopes at once, whose tabs are the browser's only two tabs: Chromium stays up", async () => {
    const a = await rawClient(WebSocket, "lu-x2a"), b = await rawClient(WebSocket, "lu-x2b");
    const ta = (await a.send("Target.createTarget", { url: `${A}/m?lu-x2a` })).targetId;
    const tb = (await b.send("Target.createTarget", { url: `${A}/m?lu-x2b` })).targetId;
    await onlyTabs([(await tabOf(ta)).tabId, (await tabOf(tb)).tabId]);
    const before = await urls();
    d.endScope("lu-x2a"); d.endScope("lu-x2b");
    const closed = (await Promise.all([a.closed, b.closed])).map((c) => c[0]);
    await sleep(END_WAIT_MS);
    return { before, closed, chromium: chrome(), after: await after() };
  }, { want: (x) => x.before.length === 2 && x.chromium === "running" && x.after?.urls.length === 1 && x.after.urls[0] === "about:blank" && x.after.wins.length === 1 && x.after.wins[0].focused === false, ms: 40_000 });

  await step(G, "two Target.closeTarget at once (two scopes), of the browser's only two tabs: Chromium stays up", async () => {
    const a = await rawClient(WebSocket, "lu-x2c"), b = await rawClient(WebSocket, "lu-x2d");
    const ta = (await a.send("Target.createTarget", { url: `${A}/m?lu-x2c` })).targetId;
    const tb = (await b.send("Target.createTarget", { url: `${A}/m?lu-x2d` })).targetId;
    await onlyTabs([(await tabOf(ta)).tabId, (await tabOf(tb)).tabId]);
    const before = await urls();
    const res = await Promise.all([a.send("Target.closeTarget", { targetId: ta }), b.send("Target.closeTarget", { targetId: tb })].map((p) => p.then((r: any) => r, (e: Error) => String(e.message))));
    await sleep(END_WAIT_MS);
    a.close(); b.close();
    return { before, res, chromium: chrome(), after: await after() };
  }, { want: (x) => x.before.length === 2 && x.res.every((r: any) => r?.success === true) && x.chromium === "running" && x.after?.urls.length === 1 && x.after.urls[0] === "about:blank" && x.after.wins.length === 1 && x.after.wins[0].focused === false, ms: 40_000 });

  // review-51: Playwright's page.close({ runBeforeUnload: true }) sends Page.close on the page session. Last: before
  // the relay's guard for Page.close (board ab-v16.40, fix A) it ended Chromium (exit 0).
  await step(G, "Playwright's page.close({ runBeforeUnload: true }) of the browser's only tab (Page.close): Chromium stays up", async () => {
    const browser = await pw.chromium.connectOverCDP(url("lu-pclose"), { timeout: 20_000 });
    try {
      const page = await browser.contexts()[0].newPage();
      await page.goto(`${A}/m?lu-pclose`);
      const tab = (await d.ask("tabs.query", [{}])).find((t: any) => (t.pendingUrl || t.url) === `${A}/m?lu-pclose`);
      await onlyTab(tab.id);
      const before = await urls();
      const err = await page.close({ runBeforeUnload: true }).then(() => null, (e: Error) => String(e.message).split("\n")[0]);
      await sleep(END_WAIT_MS);
      return { before, err, chromium: chrome(), after: await after(), pages: browser.contexts()[0]?.pages().length ?? null };
    } finally { await browser.close().catch(() => {}); }
  }, { want: (x) => x.before.length === 1 && x.err === null && x.chromium === "running" && x.after?.urls.length === 1 && x.after.urls[0] === "about:blank" && x.after.wins.length === 1 && x.after.wins[0].focused === false && x.pages === 0, ms: 40_000 });
}

/**
 * The group link-up in the external mode (boards ab-v16.57 and ab-v16.60). A relay restart is the control's
 * restart-relay, and the end of a scope its end-scope: the real daemon's own. With no bridge of its own, the run sees
 * a page's state in the probe site's log: the page fetches on a timer, with the time in each URL. After a restart the
 * old client's Fetch pattern must hold none of those requests, and its user-agent override must be gone; after an
 * end-scope the page must fetch no more (its tab closed). The cases that need the browser's only tab (the stand-in
 * closed every other tab with tabs.query and tabs.remove), a set_scopes while no relay runs, or a link drop are
 * skipped: a client sees its own scope only, the test browser keeps tabs of its own, and the control has no such
 * command. Each timer page goes to about:blank by itself after 60 s, in case its tab outlives the run's scopes.
 */
async function externalLinkUpCases(WebSocket: any) {
  const G = "link-up";
  const siteReqs = (marker: string) => readFileSync(join(RUN, "site-log.jsonl"), "utf8").split("\n").filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((r) => r?.t === "req" && String(r.path).includes(`${marker}&`));
  const timeOf = (r: any) => Number(new URL(r.path, A).searchParams.get("t"));
  const loadedAt = async (c: Awaited<ReturnType<typeof rawClient>>, sessionId: string, want: string) => {
    for (let i = 0; i < 50 && (await c.value(sessionId, "document.readyState + ' ' + location.href")) !== `complete ${want}`; i++) await sleep(100);
  };
  const attachedOf = async (c: Awaited<ReturnType<typeof rawClient>>, targetId: string) => (await c.send("Target.getTargets")).targetInfos.find((t: any) => t.targetId === targetId)?.attached;
  const ctlOf = (a: any) => ({ ok: a.ok, old: a.old_pid, new: a.new_pid, readyS: a.ready_s, ...(a.error ? { error: a.error } : {}) });
  /** The page's own requests, `marker` and the time in each URL, each 300 ms for 60 s; then the page goes to about:blank. */
  const timer = (marker: string) => `(() => { const end = Date.now() + 60000; const t = setInterval(() => { if (Date.now() > end) { clearInterval(t); location.href = "about:blank"; return; }
    fetch("/api/data?${marker}&t=" + Date.now()).catch(() => {}); }, 300); return true; })()`;
  /** A client of `scope` with one tab whose page fetches on a timer (marker `<scope>-fetch`), once the site saw its first request. */
  const fetching = async (scope: string) => {
    const c = await rawClient(WebSocket, scope);
    const want = `${A}/m?${scope}`;
    const { targetId } = await c.send("Target.createTarget", { url: want });
    const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
    await loadedAt(c, sessionId, want);
    await c.value(sessionId, timer(`${scope}-fetch`));
    for (const end = Date.now() + 5000; Date.now() < end && !siteReqs(`${scope}-fetch`).length;) await sleep(100);
    return { c, targetId, first: siteReqs(`${scope}-fetch`).length };
  };
  /** The requests of `scope`'s page that it sent 1 s or more after `t`, read 3 s after `t`. */
  const fetchesAfter = async (scope: string, t: number) => { await sleep(Math.max(0, t + 3000 - Date.now())); return siteReqs(`${scope}-fetch`).filter((r) => timeOf(r) >= t + 1000).length; };

  let tStart = 0, tReady = 0, restartTarget: string | undefined;
  await step(G, "a relay restart with no link change: the new relay detaches the old client's tab before it admits a connection", async () => {
    const c = await rawClient(WebSocket, "lu-restart");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const want = `${A}/m?lu-restart`;
    const { targetId } = await c.send("Target.createTarget", { url: want });
    restartTarget = targetId;
    const { params } = await c.event("Target.attachedToTarget");
    await loadedAt(c, params.sessionId, want);
    await c.send("Fetch.enable", { patterns: [{ urlPattern: "*lu-fetch*" }] }, params.sessionId);
    await c.send("Emulation.setUserAgentOverride", { userAgent: "lu-old-client" }, params.sessionId);
    await c.value(params.sessionId, timer("lu-fetch"));
    await sleep(1500);
    const attachedBefore = await attachedOf(c, targetId);
    const reachedBefore = siteReqs("lu-fetch").length;
    tStart = Date.now();
    const ctl = await control("restart-relay");
    let ready = 0;
    while (Date.now() - tStart < 30_000 && (ready = await status("/devtools/browser/probe")) !== 404) await sleep(50);
    tReady = Date.now();
    return { attachedBefore, reachedBefore, ctl: ctlOf(ctl), oldClient: await within(c.closed, 5000), ready, readyMs: tReady - tStart };
  }, { want: (x) => x.attachedBefore === true && x.reachedBefore === 0 && x.ctl.ok === true && x.ctl.new !== x.ctl.old && x.oldClient?.[0] === 1001 && x.ready === 404, ms: 60_000,
    adapted: "the restart is the control's restart-relay (its answer, not the old relay's exit code); attached is the relay's view (Target.getTargets) before the restart; the detach shows in the next two cases" });

  await step(G, "after the restart the old client's Fetch pattern holds no request of the page, and its user-agent override is gone", async () => {
    if (!tReady) throw new Error("no restart in the case before");
    let late: any[] = [];
    for (const end = Date.now() + 10_000; Date.now() < end && !late.length; await sleep(200)) late = siteReqs("lu-fetch").filter((r) => timeOf(r) >= tReady);
    await sleep(1000);
    late = siteReqs("lu-fetch").filter((r) => timeOf(r) >= tReady);
    const early = siteReqs("lu-fetch").filter((r) => timeOf(r) < tStart);
    return { late: late.length, uas: [...new Set(late.map((r) => r.ua))], released: { n: early.length, uas: [...new Set(early.map((r) => r.ua))] } };
  }, { want: (x) => x.late >= 1 && x.uas.every((ua: string) => /Chrome\//.test(ua) && ua !== "lu-old-client"), ms: 30_000,
    adapted: "the site's log of the page's own fetches (each URL holds its time; the late ones come after the endpoint was ready again), not the stand-in's own debugger.attach and Runtime.evaluate" });

  // The orphan-tabs design, sections 8 and 9: the new relay takes the tabs of the receiver's map back into their scopes.
  await step(G, "after the restart a client of the scope sees its tab again (bridge.tabScopes), free, and drives it", async () => {
    const c = await rawClient(WebSocket, "lu-restart");
    const listed = (await c.send("Target.getTargets")).targetInfos.map((t: any) => [t.targetId, t.attached, t.url]);
    const { sessionId } = await c.send("Target.attachToTarget", { targetId: restartTarget, flatten: true });
    const href = await c.value(sessionId, "location.href");
    c.close();
    return { listed, href };
  }, { want: (x) => x.listed.length === 1 && x.listed[0][0] === restartTarget && x.listed[0][1] === false && x.href === `${A}/m?lu-restart`, ms: 30_000 });

  // review-62: the real daemon shows a client nothing of the link-up detaches, so this case checks the endpoint's
  // answers only (the own mode's case of the same place checks the hold until the detaches are done).
  await step(G, "a client that connects while the relay restarts gets 503, and the endpoint answers 404 when the new relay is ready", async () => {
    const c = await rawClient(WebSocket, "lu-hold");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const want = `${A}/m?lu-hold`;
    const { targetId } = await c.send("Target.createTarget", { url: want });
    const { params } = await c.event("Target.attachedToTarget");
    await loadedAt(c, params.sessionId, want);
    await c.value(params.sessionId, `setTimeout(() => { location.href = "about:blank"; }, 60000), true`);
    const attachedBefore = await attachedOf(c, targetId);
    const codes: number[] = [];
    const t0 = Date.now();
    const restarting = control("restart-relay");
    let last = 404;
    // The old relay answers 404 until it ends; then the new relay's socket answers 0 (none yet) or 503 until it is ready.
    while (Date.now() - t0 < 30_000 && (last = await status("/devtools/browser/probe")) === 404) await sleep(5);
    codes.push(last);
    while (Date.now() - t0 < 30_000 && (last = await status("/devtools/browser/probe")) !== 404) { codes.push(last); await sleep(10); }
    const ctl = await restarting;
    return { attachedBefore, codes: [...new Set(codes)], ready: last, readyMs: Date.now() - t0, ctl: ctlOf(ctl), oldClient: await within(c.closed, 5000) };
  }, { want: (x) => x.ready === 404 && x.attachedBefore === true && x.codes.includes(503) && x.ctl.ok === true, ms: 60_000,
    adapted: "the restart is the control's restart-relay; attached is the relay's view (Target.getTargets) before the restart; the tab's attach after the restart is not visible to a client" });

  skip(G, "a session that ends while no relay runs: the receiver's sweep closes its tabs, and the new relay admits no client of its scope",
    "external endpoint: the case needs a set_scopes while no relay runs (the stand-in's stop of its relay), and the control has neither");
  skip(G, "a link drop: the scope's tab stays open and keeps its list, and a client of the scope that connects again sees it",
    "external endpoint: the case needs a drop of the receiver's link, and the control has no such command");
  const ONLY = "external endpoint: the case needs the browser's only tab(s): the stand-in closed every other tab with tabs.query and tabs.remove, which no client of the real daemon can send (a client sees its own scope only), and the test browser keeps tabs of its own";
  skip(G, "end_scope of the browser's only tab: Chromium stays up, with one about:blank tab in no scope", ONLY);
  skip(G, "Playwright's page.close() of the browser's only tab (Target.closeTarget): Chromium stays up", ONLY);
  skip(G, "end_scope of two scopes at once, whose tabs are the browser's only two tabs: Chromium stays up", ONLY);
  skip(G, "two Target.closeTarget at once (two scopes), of the browser's only two tabs: Chromium stays up", ONLY);
  skip(G, "Playwright's page.close({ runBeforeUnload: true }) of the browser's only tab (Page.close): Chromium stays up", ONLY);

  // The end of a scope through the real daemon, with the condition of the browser's only tab left out (see above).
  await step(G, "end_scope (the control's end-scope) of a scope with one tab: its client closes with 1000, its page fetches no more, the scope gets the no-list 503, the test browser runs", async () => {
    const { c, first } = await fetching("lu-end");
    const ctl = await control("end-scope", "lu-end");
    const t = Date.now();
    const closed = await within(c.closed, 5000);
    const late = await fetchesAfter("lu-end", t);
    return { first, ctl: ctl.ok, closed, late, refused: await answerOf("/devtools/browser/lu-end"), browser: await browserUp() };
  }, { want: (x) => x.first >= 1 && x.ctl === true && x.closed?.[0] === 1000 && x.late === 0 && x.refused[0] === 503 && x.refused[1] === NO_LIST && up(x.browser), ms: 30_000,
    adapted: "new in the external mode, for the skipped end_scope cases: the control's end-scope, not the browser's only tab; the tab's close is its page's end of fetches in the site's log" });

  await step(G, "end_scope of two scopes at once (two end-scope commands at once): both clients close with 1000, neither page fetches more, both scopes get the no-list 503, the test browser runs", async () => {
    const scopes = ["lu-x2a", "lu-x2b"];
    const pages = [await fetching(scopes[0]), await fetching(scopes[1])];
    const ctl = (await Promise.all(scopes.map((s) => control("end-scope", s)))).map((r) => r.ok);
    const t = Date.now();
    const closed = (await Promise.all(pages.map((p) => within(p.c.closed, 5000)))).map((x) => x?.[0] ?? null);
    const late = [];
    for (const s of scopes) late.push(await fetchesAfter(s, t));
    const refused = [];
    for (const s of scopes) refused.push(await answerOf(`/devtools/browser/${s}`));
    return { first: pages.map((p) => p.first), ctl, closed, late, refused, browser: await browserUp() };
  }, { want: (x) => x.first.every((n: number) => n >= 1) && x.ctl.every((ok: boolean) => ok === true) && x.closed.every((c: number) => c === 1000) && x.late.every((n: number) => n === 0)
    && x.refused.every((a: [number, string]) => a[0] === 503 && a[1] === NO_LIST) && up(x.browser), ms: 30_000,
    adapted: "new in the external mode, for the skipped end_scope cases: two control end-scope commands at once, not the browser's only two tabs; each tab's close is its page's end of fetches in the site's log" });
}

// ---------------------------------------------------------------- the peer check (ab-v16.51)

/**
 * The group `peer`: the relay runs with --peer-check, and the stand-in daemon sends the roots of two panes (pa, pb)
 * of this run's own tmux server. Every process of this group is the run's own: its tmux servers, its panes and their
 * jobs. It reads /proc of those processes only, and it stops each by the pid that it recorded.
 */
async function peerCases() {
  const G = "peer", d = daemon!;
  const H = join(RUN, "peer"), HERE = join(ROOT, "test/live/agent-mode/peer");
  mkdirSync(H);
  const NODE = process.execPath, WS_MODULE = join(INSTALL, "node_modules/ws"), PW_MODULE = join(INSTALL, "node_modules/playwright-core");
  const MCP_CLI = join(INSTALL, "node_modules/@playwright/mcp/cli.js");
  const TMUX = `ab-peer-${randomBytes(4).toString("hex")}`, NESTED = `${TMUX}-nested`;
  const uid = process.getuid!();
  // The tmux server gets the user's D-Bus, so that tmux puts each new pane into its own systemd scope (the design, section 5).
  const tmuxEnv = { HOME: process.env.HOME!, PATH: process.env.PATH!, TERM: "xterm-256color", LANG: "C.UTF-8", SHELL: "/bin/bash",
    XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` };
  const tmux = (...args: string[]) => new Promise<string>((resolve, reject) => {
    tracked(execFile("tmux", ["-L", TMUX, "-f", "/dev/null", ...args], { env: tmuxEnv, encoding: "utf8" }, (e, out, err) => (e ? reject(new Error(`tmux ${args[0]}: ${err || e.message}`)) : resolve(out.trim()))));
  });
  const read = (path: string) => { try { return readFileSync(path, "latin1"); } catch { return null; } };
  const stat = (pid: number) => { const raw = read(`/proc/${pid}/stat`); if (!raw) return null; const f = raw.slice(raw.lastIndexOf(")") + 2).split(" "); return { state: f[0], ppid: Number(f[1]), start: Number(f[19]) }; };
  const cgroupOf = (pid: number) => read(`/proc/${pid}/cgroup`)?.split("\n").find((l) => l.startsWith("0::"))?.slice(3) ?? null;
  const rootOf = (pid: number) => ({ pid, start: stat(pid)!.start });
  const panePid = async (s: string) => Number(await tmux("list-panes", "-t", s, "-F", "#{pane_pid}"));
  const keys = (s: string, line: string) => tmux("send-keys", "-t", s, line, "Enter");
  const until = async <T>(fn: () => T | null | undefined | false, what: string, ms = 30_000): Promise<T> => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = fn(); if (v) return v; }
    throw new Error(`no ${what} in ${ms / 1000} s`);
  };
  const json = (path: string) => until(() => { const t = read(path); if (!t) return null; try { return JSON.parse(t); } catch { return null; } }, path);
  let n = 0;
  const out = (name: string) => join(H, `${name}-${++n}.json`);
  /** The pane's scope wait of C11: the pane's process is in a tmux-spawn scope that is not the server's cgroup. */
  const scopeWait = async (pid: number, server: number) => {
    try { return await until(() => { const cg = cgroupOf(pid); return cg && /\/tmux-spawn-[^/]+\.scope$/.test(cg) && cg !== cgroupOf(server) ? cg : null; }, "pane scope", 5000); }
    catch { return null; }
  };
  const pw = (s: string, scope: string, page: string) => { const o = out(`pw-${s}-${scope}`); return keys(s, `${NODE} ${HERE}/pw.mjs ${PW_MODULE} '${url(scope)}' ${page}/ ${o}`).then(() => json(o)); };
  const ab = (s: string, scope: string) => {
    const o = out(`ab-${s}-${scope}`);
    writeFileSync(join(H, "allow.json"), JSON.stringify({ allow: ["a.localhost"] }));
    return keys(s, `${NODE} ${RELAY_BIN} tabs --cdp-url '${url(scope)}' --state-dir ${H}/ab-${s} --allowlist ${H}/allow.json --json > ${o}`).then(() => json(o));
  };
  const SESSION = /The agent browser admits a connection only from a program of the agentwatch session of its scope\. This program \(pid \d+\) is not in it/;
  /** A connector's control socket: one command, one answer. */
  const ask = (ctl: string, msg: object) => new Promise<any>((resolve, reject) => {
    const s = connect(ctl);
    let buf = "";
    s.setEncoding("utf8");
    s.on("data", (x) => { buf += x; const i = buf.indexOf("\n"); if (i >= 0) { s.destroy(); resolve(JSON.parse(buf.slice(0, i))); } });
    s.on("error", reject);
    s.write(`${JSON.stringify(msg)}\n`);
  });
  const connectors: { name: string; ctl: string; pid: number }[] = [];
  const connector = async (s: string, name: string, shape: (cmd: string) => string) => {
    const ctl = join(H, `${name}.sock`);
    await keys(s, shape(`${NODE} ${HERE}/connector.mjs ${ctl} ${WS_MODULE} ${RELAY_SOCK}`));
    const pid = Number(await until(() => read(`${ctl}.pid`), `${name}'s pid`, 15_000));
    connectors.push({ name, ctl, pid });
    return { ctl, pid };
  };
  const refused = (r: any, re: RegExp, status: number) => r.status === status && re.test(r.body);
  const relayLog = () => read(join(RUN, "logs/relay.log")) ?? "";

  let paPid = 0, pbPid = 0, server = 0;
  try {
    await step(G, "the relay's self-test passed: the peer check runs (pidfd)", async () => relayLog().split("\n").filter((l) => /peer check/.test(l)), { want: (x) => x.includes("relay: the peer check runs (pidfd)") });
    peerUp = true;
    await tmux("new-session", "-d", "-s", "pa", "-x", "200", "-y", "50", "/bin/bash --noprofile --norc");
    await tmux("new-session", "-d", "-s", "pb", "-x", "200", "-y", "50", "/bin/bash --noprofile --norc");
    server = Number(await tmux("display-message", "-p", "#{pid}"));
    harness?.track(server, "tmux");
    paPid = await panePid("pa"); pbPid = await panePid("pb");
    let cgA: string | null = null, cgB: string | null = null;
    await step(G, "each pane of the run's tmux server is in a systemd scope of its own (the scope wait)", async () => {
      cgA = await scopeWait(paPid, server); cgB = await scopeWait(pbPid, server);
      return { server: cgroupOf(server), a: cgA, b: cgB };
    }, { want: (x) => !!x.a && !!x.b && x.a !== x.b });
    // The daemon reads each pane's pid and start after the scope wait, and its line carries the roots at once.
    d.setRoots({ pa: [rootOf(paPid)], pb: [rootOf(pbPid)] });
    await sleep(300);
    const A_ = A, B_ = B;

    // Pane A's own tools, for its own scope.
    await step(G, "a Playwright script in pane A connects to scope pa and loads a page of its list", () => pw("pa", "pa", A_), { want: (r) => r.ok && r.title === "probe a" });
    await step(G, "agent-browser in pane A (tabs --cdp-url) is admitted to scope pa", () => ab("pa", "pa"), { want: (r) => r.ok !== false && Array.isArray(r.tabs) });
    await step(G, "the Playwright MCP, a stdio child of an agent in pane A, is admitted to scope pa (browser_navigate)", async () => {
      const o = out("mcp-pa");
      await keys("pa", `${NODE} ${HERE}/mcp-agent.mjs ${MCP_CLI} '${url("pa")}' ${A_}/ ${o} ${H}/mcp-out`);
      return json(o);
    }, { want: (r) => r.ok && /probe a/.test(r.text), ms: 45_000 });
    // Another pane's processes, for scope pa.
    await step(G, "a Playwright script in pane B that names scope pa gets the session's 403", () => pw("pb", "pa", A_), { want: (r) => !r.ok && SESSION.test(r.error) });
    await step(G, "agent-browser in pane B that names scope pa gets the session's 403", () => ab("pb", "pa"), { want: (r) => r.ok === false && SESSION.test(r.error?.message ?? "") });
    await step(G, "pane B's own Playwright script is admitted to its own scope pb", () => pw("pb", "pb", B_), { want: (r) => r.ok && r.title === "probe b" });
    // The test process itself is in no session.
    await step(G, "the live test's own process (no agentwatch pane) gets the session's 403", async () => {
      const r = await new Promise<any>((resolve) => { pwClient(resolve); });
      return r;
    }, { want: (r) => r.status === 403 && SESSION.test(r.body) });

    // Jobs of pane A in several shapes, and a run-shell through a tmux server that pane A started.
    const tool = await connector("pa", "a-tool", (c) => `${c} > /dev/null 2>&1 &`);
    const nohup = await connector("pa", "a-nohup", (c) => `bash -c 'nohup ${c} > /dev/null 2>&1 < /dev/null &'`);
    const dfork = await connector("pa", "a-dfork", (c) => `( setsid ${c} > /dev/null 2>&1 < /dev/null & )`);
    await keys("pa", `env -u TMUX tmux -L ${NESTED} -f /dev/null new-session -d -s n`);
    const nestedPid = Number(await until(() => { try { return execFileSync("tmux", ["-L", NESTED, "display-message", "-p", "#{pid}"], { env: tmuxEnv, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } }, "the nested tmux server", 15_000));
    harness?.track(nestedPid, "tmux");
    const rshell = await connector("pb", "b-runshell", (c) => `env -u TMUX tmux -L ${NESTED} run-shell -b '${c} > /dev/null 2>&1 < /dev/null'`);
    const shapes = { tool, nohup, dfork, rshell };
    await step(G, "the jobs' shapes: the tool command's parent is pane A; the nohup job, the double fork and the nested server left the tree and kept pane A's cgroup", async () => {
      const st: any = {};
      for (const [k, v] of Object.entries(shapes)) { const s = await ask(v.ctl, { state: true }); st[k] = { pid: s.pid, ppid: s.ppid, inPaneA: s.cgroup === cgA }; }
      st.nested = { pid: nestedPid, ppid: stat(nestedPid)?.ppid, inPaneA: cgroupOf(nestedPid) === cgA };
      return st;
    }, { want: (x) => x.tool.ppid === paPid && x.tool.inPaneA && [x.nohup, x.dfork, x.nested].every((j: any) => j.ppid !== paPid && j.inPaneA) && x.rshell.inPaneA && x.nested.ppid !== paPid });
    await step(G, "pane A's tool command (a background job of its shell) is admitted to pa: the walk", () => ask(tool.ctl, { connect: "pa" }), { want: (r) => r.open });
    await step(G, "pane A's nohup job whose shell exited is admitted to pa: the pane's cgroup (P2)", () => ask(nohup.ctl, { connect: "pa" }), { want: (r) => r.open });
    await step(G, "pane A's double-forked job is admitted to pa: the pane's cgroup (P2)", () => ask(dfork.ctl, { connect: "pa" }), { want: (r) => r.open });
    await step(G, "the stated limit of P2: a run-shell from pane B through the tmux server that pane A started is admitted to pa", () => ask(rshell.ctl, { connect: "pa" }), { want: (r) => r.open });
    await step(G, "the same run-shell job is refused for pane B's own scope pb (its cgroup is pane A's)", () => ask(rshell.ctl, { connect: "pb" }), { want: (r) => refused(r, SESSION, 403) });
    await step(G, "pane A's jobs that name scope pb get the session's 403", async () => Promise.all([tool, nohup, dfork].map((j) => ask(j.ctl, { connect: "pb" }))), { want: (rs) => rs.every((r: any) => refused(r, SESSION, 403)) });

    // The end of session A: its pane ends; its nohup job, its double fork and the run-shell job still run.
    await tmux("kill-session", "-t", "pa");
    await until(() => !stat(paPid), "the end of pane A", 10_000);
    await sleep(300);
    const survivors = [nohup, dfork, rshell];
    await step(G, "after the session's end, before the line that drops pa: its jobs get the session's 403 for pa", async () =>
      Promise.all(survivors.map((j) => ask(j.ctl, { connect: "pa" }))), { want: (rs) => rs.every((r: any) => refused(r, SESSION, 403)) });
    await step(G, "after the session's end: its jobs get the session's 403 for pb", async () =>
      Promise.all(survivors.map((j) => ask(j.ctl, { connect: "pb" }))), { want: (rs) => rs.every((r: any) => refused(r, SESSION, 403)) });
    await step(G, "before that line, the jobs' open connections to pa are still open (the check runs once, at the upgrade)", async () =>
      Promise.all(survivors.map(async (j) => (await ask(j.ctl, { state: true })).conns.filter((c: any) => c.scope === "pa" && c.close === null).length)), { want: (ns) => ns.every((x: number) => x === 1) });
    // The daemon's line that drops the scope (choice 5 a: pa leaves scopes) drops its roots too.
    d.setRoots({ pb: [rootOf(pbPid)] }, { send: false });
    await step(G, "the daemon drops scope pa with its roots (set_scopes without pa, 5 a)", () => d.setScopes({ ...SCOPES, scopes: { pb: "b" } }), { want: (a) => a.ok });
    await sleep(300);
    await step(G, "at that line the jobs' open connections to pa close with 1008 (no list any more)", async () =>
      Promise.all(survivors.map(async (j) => (await ask(j.ctl, { state: true })).conns.find((c: any) => c.scope === "pa")?.close)), { want: (cs) => cs.every((c: any) => c?.[0] === 1008 && c[1] === "The allowlist has no list for this scope any more") });
    await step(G, "after that line the jobs get the no-list 503 for pa (step 5)", async () =>
      Promise.all(survivors.map((j) => ask(j.ctl, { connect: "pa" }))), { want: (rs) => rs.every((r: any) => r.status === 503 && r.body === NO_LIST) });
    await step(G, "after that line the jobs still get the session's 403 for pb", async () =>
      Promise.all(survivors.map((j) => ask(j.ctl, { connect: "pb" }))), { want: (rs) => rs.every((r: any) => refused(r, SESSION, 403)) });

    // A respawn of pane B: its old job is refused, its open connection closes with the root's 1008, the new pane works.
    const bNohup = await connector("pb", "b-nohup", (c) => `bash -c 'nohup ${c} > /dev/null 2>&1 < /dev/null &'`);
    await step(G, "pane B's nohup job is admitted to pb (its cgroup)", () => ask(bNohup.ctl, { connect: "pb" }), { want: (r) => r.open });
    await tmux("respawn-pane", "-k", "-t", "pb", "/bin/bash --noprofile --norc");
    let newPb = 0;
    await step(G, "the respawned pane B has a new process and a new scope", async () => {
      newPb = await panePid("pb");
      const cg = await scopeWait(newPb, server);
      return { old: pbPid, new: newPb, oldScope: cgB, newScope: cg };
    }, { want: (x) => x.new !== x.old && !!x.newScope && x.newScope !== x.oldScope });
    d.setRoots({ pb: [rootOf(newPb)] });
    await sleep(300);
    await step(G, "after the respawn, the old pane's job's open connection closes with 1008 (a new process)", async () => (await ask(bNohup.ctl, { state: true })).conns.find((c: any) => c.scope === "pb")?.close,
      { want: (c) => c?.[0] === 1008 && c[1] === "The session of this scope has a new process: connect again." });
    await step(G, "after the respawn, the old pane's job gets the session's 403", () => ask(bNohup.ctl, { connect: "pb" }), { want: (r) => refused(r, SESSION, 403) });
    await step(G, "after the respawn, the new pane's Playwright script is admitted to pb", () => pw("pb", "pb", B_), { want: (r) => r.ok && r.title === "probe b" });
  } catch (e) {
    record({ group: G, case: "the group ran to its end", status: "fail", ms: 0, error: String((e as Error)?.message ?? e).slice(0, 300) });
  } finally {
    for (const c of connectors) { await ask(c.ctl, { exit: true }).catch(() => {}); }
    await sleep(200);
    for (const c of connectors) if (stat(c.pid)) { try { process.kill(c.pid, "SIGKILL"); } catch {} }
    try { execFileSync("tmux", ["-L", NESTED, "kill-server"], { env: tmuxEnv, stdio: "ignore" }); } catch {}
    try { execFileSync("tmux", ["-L", TMUX, "kill-server"], { env: tmuxEnv, stdio: "ignore" }); } catch {}
    peerUp = false;
  }

  /** A raw upgrade from this process, for scope pa: its HTTP answer. */
  function pwClient(done: (r: any) => void) {
    const WebSocket = createRequire(join(INSTALL, "package.json"))("ws");
    const ws = new WebSocket(url("pa"));
    ws.once("open", () => { ws.close(); done({ open: true }); });
    ws.once("unexpected-response", (_q: any, res: any) => { let b = ""; res.setEncoding("utf8"); res.on("data", (x: string) => (b += x)).on("end", () => done({ status: res.statusCode, body: b })); });
    ws.on("error", () => {});
  }
}

// Full-page screenshots under an explicit viewport, through this harness's own relay only.
async function shotFullSizeCases() {
  const site = await shotSite(), state = join(RUN, "shot-state"), allow = join(RUN, "shot-allow.json");
  writeFileSync(allow, JSON.stringify({ allow: ["a.localhost"] }));
  const cli = (...args: string[]) => new Promise<any>((resolve, reject) => {
    tracked(execFile(process.execPath, [RELAY_BIN, ...args, "--cdp-url", url("shot-full-size"), "--state-dir", state, "--allowlist", allow, "--json"],
      { encoding: "utf8", timeout: 60000 }, (e, stdout, stderr) => {
        if (e) reject(new Error(stdout + stderr)); else { try { resolve(JSON.parse(stdout)); } catch (e) { reject(e); } }
      }));
  });
  try {
    await step("shot-full-size", process.env.SHOT_BASELINE === "1" ? "baseline repeated bands" : "all sizes have no repeated first screen",
      () => shotFullSizeChecks(cli, RUN, site.base), { ms: 180_000 });
  } finally { await site.close(); }
}
