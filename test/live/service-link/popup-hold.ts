// The live probe of a popup's hold with the real receiver (C10, the hold of a new tab: chrome-extension agent/hold.js)
// against C13's rule for a tab that a job's tab opens after the press (src/service/jobs/page.ts): such a tab counts its
// downloads only once the job's own Fetch.enable on it answered and a request of its main frame reached that Fetch, as no
// redirect hop of a request that the job did not see there (the second half since 2026-12-08). The setup is
// service-link/check.ts's: the real service
// with `--test`, its pinned agent package (the receiver 0.3.29 of chrome-extension cf1e588, the same CRX as at b31ed4b; its hold.js is the same bytes
// as at c2eb13b and at a8b9533, the receiver 0.3.21 of the runs below, and as chrome-extension main 78658b7's), a copy of the box's Chromium from the service's installer, one display, the
// harness guard (test/live/README.md). One client on the agent door, scope live-1, list app.localhost; a local
// *.localhost page opens a popup whose first navigation is a page, a download, or a download that the site answers late.
// Each case runs `--runs` times (default 3); each line gives, in ms after the click, the client's sends and answers on
// the popup's session, each Fetch.requestPaused that reaches the client, Page.downloadWillBegin and the model's
// Browser.downloadWillBegin, and the site's requests; and what page.ts's rule makes of them.
//
//   job       the job's order at the popup's attach: Fetch.enable, Target.setAutoAttach, Page.enable,
//             Runtime.runIfWaitingForDebugger, with no wait (page.ts); first navigation a page (job-page) or a download
//             (job-dl).
//   hold      the job's three setup calls and five more, Runtime.runIfWaitingForDebugger 1500 ms later: what answers
//             while the hold keeps the popup's first request.
//   late      Runtime.runIfWaitingForDebugger at once, the client's Fetch.enable 2500 ms later (past HOLD_FORCE_MS); a
//             late download (late-dl), or a page and then a second navigation of the popup (late-page).
//   max       nothing for 6000 ms (past the hold's own end, HOLD_MAX_MS), then the job's order; a late download.
//   real      page.ts itself (cdpPages, clickForFile) on a popup whose first navigation is a download; real-slow: its
//             calls of the popup's attach PAST_MAX_MS late, and a late download; real-slow-302: the same, and the first
//             request's late answer is a 302 to the download, a URL on the list.
// The end gives a PASS or FAIL line for each run of a case (exit 1 on a FAIL).
//
// Measured (Chromium 156.0.8078.129, receiver 0.3.21, 2026-12-08, four runs of 3 runs of each case; real-slow-302 in
// the last one only):
// - job, real: the job's Fetch.enable and Target.setAutoAttach on the popup answer 3 to 12 ms after their send, while the
//   hold still keeps the popup's first request. At the run the hold gives that request to the job's Fetch (the popup's
//   main frame, request stage) within 2 ms of the Fetch's answer: before it in 29 of 36 runs, after it in 7. The site
//   gets the request 2 to 5 ms later; Page.downloadWillBegin and the model's Browser.downloadWillBegin come 11 to 19 ms
//   after the Fetch's answer. Page.enable and the run's own answer come only when the navigation ends.
// - hold: Fetch.enable and Target.setAutoAttach (2 to 5 ms) and Emulation.setFocusEmulationEnabled (0 to 2 ms) answer
//   during the hold; Page.enable, Runtime.evaluate, Page.getFrameTree, Network.enable and DOM.getDocument answer only 16
//   to 35 ms after the run, when the held navigation commits or turns into a download.
// - late, max, real-slow: the first request goes to the site with no pause at the client, 4 to 10 ms after the attach
//   (late), or about 5.0 s after the click at the hold's own end (max). The model's merge guard turns its own Fetch on
//   in the tab before the client gets its session (model.ts newSession; the service logged no failed one), and hold.js
//   counts it as a client's Fetch: so the release gives the held request to the model, not a Fetch.disable of its own,
//   and the guard lets the request go while no client pattern asks for it. The client's late Fetch.enable answers ok in
//   3 to 12 ms and stays on (late-page: the second navigation pauses at the client at both stages); the late download
//   begins after that answer. page.ts of main dcf42f16 took that download (real-slow, 3 runs: no log line); since
//   2026-12-08 it is `unchecked`.
// - real-slow-302: the guard's Fetch keeps the tab's interception on, so the redirect's next hop pauses at the job's
//   Fetch at the request stage, main frame, with redirectedRequestId (interception-job-N.1 after interception-job-N.0).
//   page.ts of 7bd29243, which counted any such pause, took that download (1 run: no log line); page.ts now refuses it
//   (`unchecked`).
// - HOLD_FORCE_MS's forced finish never ran: no client Fetch.enable on a held popup took more than 12 ms.
//
// It signals only the pids that its run started, and its own code removes its temp folders at its end:
//   timeout -k 60 900 node test/live/service-link/popup-hold.ts --display 187 [--runs 3] [--only job-dl,late-dl]

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { cdpPages, type CdpEvent, type JobCdp } from "../../../src/service/jobs/page.ts";
import { AGENT_CRX, AGENT_CRX_SHA256, AGENT_VERSION, CHROME_EXTENSION_COMMIT } from "../../../src/service/package/pins.ts";
import { GOOGLE_SOURCE, GoogleChromeTools } from "../../../src/service/unit/google-chrome.ts";
import { makeChromeRepo } from "../../chrome-fixture.ts";
import { harnessGuard, reservedDisplay } from "../guard.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BIN = join(ROOT, "bin", "agent-browser.js");
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
// 169 and 171 to 175 are other harnesses' displays on the Linux server; 186 is a test's.
const display = Number(arg("--display") ?? "187");
const refused = reservedDisplay(display, "--display") ?? ([169, 171, 172, 173, 174, 175, 186].includes(display) ? `--display names :${display}, another harness's display` : null);
if (!Number.isSafeInteger(display) || refused) { process.stderr.write(`popup-hold: ${refused ?? "--display must be a number"}\n`); process.exit(2); }
if (existsSync(`/tmp/.X11-unix/X${display}`) || existsSync(`/tmp/.X${display}-lock`)) { process.stderr.write(`popup-hold: :${display} is in use; this probe runs on a free display only\n`); process.exit(2); }
const RUNS = Number(arg("--runs") ?? "3");
const ONLY = arg("--only")?.split(",");
const CE_CHECKOUT = arg("--chrome-extension");
const CHROMIUM_TREE = "/usr/lib/chromium";
/** The site's delay of a late download: its download begins after a late Fetch.enable answered. */
const SLOW_MS = 4000;
const LATE_MS = 2500;
const PAST_MAX_MS = 6000;

const t0 = Date.now();
const log = (s: string) => process.stdout.write(`[${((Date.now() - t0) / 1000).toFixed(1)} s] ${s}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean, ms: number) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error(`${what}: not in ${ms / 1000} s`); await sleep(50); } };

function proc(pid: number): { start: number; ppid: number; argv: string[] } | null {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, "latin1");
    const f = st.slice(st.lastIndexOf(")") + 2).split(" ");
    if (["Z", "X"].includes(f[0])) return null;
    return { start: Number(f[19]), ppid: Number(f[1]), argv: readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean) };
  } catch { return null; }
}

const guard = await harnessGuard("popup-hold");
const dir = mkdtempSync(join(tmpdir(), "ab-popup-hold-"));
const run = join(dir, "run"), state = join(dir, "state"), tools = join(dir, "tools"), lists = join(dir, "lists");
mkdirSync(run, { mode: 0o700 });
mkdirSync(lists, { mode: 0o700 });
const started = new Map<number, number>();
let service: ChildProcess | null = null;
let serviceErr = "";
let repo: ReturnType<typeof makeChromeRepo> | null = null;

// ------------------------------------------------------------------ the site

const PDF = Buffer.from("%PDF-1.4\n% a made-up statement\n%%EOF\n");
const seen: { at: number; path: string }[] = [];
const http = createServer((req, res) => {
  const u = new URL(req.url ?? "/", "http://x");
  seen.push({ at: Date.now(), path: u.pathname });
  req.resume();
  const attach = () => res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'attachment; filename="statement.pdf"' }).end(PDF);
  if (u.pathname === "/p/dl") return attach();
  if (u.pathname === "/p/slow-dl") { setTimeout(attach, SLOW_MS); return; }
  if (u.pathname === "/p/slow-302") { setTimeout(() => res.writeHead(302, { location: `/p/dl${u.search}` }).end(), SLOW_MS); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  if (u.pathname === "/opener") {
    const to = JSON.stringify(u.searchParams.get("to") ?? "/p/page");
    return res.end(`<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><title>opener</title><main><section><button id=go onclick='window.open(${to})'>Save to PDF</button></section></main>`);
  }
  res.end(`<!doctype html><meta charset=utf-8><link rel=icon href="data:,"><title>${u.pathname}</title><p>${u.pathname}`);
});

// ------------------------------------------------------------------ the service (service-link/check.ts)

type Door = { s: Socket; lines: any[]; next: (want: (l: any) => boolean, ms?: number) => Promise<any>; send: (o: object) => void };
function door(): Promise<Door> {
  return new Promise((resolve, reject) => {
    const s = connect(join(run, "control.sock"));
    const lines: any[] = [];
    let buf = "";
    const waiters: { want: (l: any) => boolean; done: (l: any) => void }[] = [];
    s.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); lines.push(l); for (const w of [...waiters]) if (w.want(l)) { waiters.splice(waiters.indexOf(w), 1); w.done(l); } } });
    s.on("error", reject);
    s.once("connect", () => resolve({
      s, lines, send: (o) => s.write(JSON.stringify(o) + "\n"),
      next: (want, ms = 30_000) => { const hit = lines.find(want); if (hit) return Promise.resolve(hit); return new Promise((done, fail) => { const w = { want, done: (l: any) => { clearTimeout(t); done(l); } }; waiters.push(w); const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); fail(new Error(`no such line in ${ms} ms`)); }, ms); }); },
    }));
  });
}
let nReq = 0;
const req = async (d: Door, op: string, by: object, fields: object = {}, ms = 30_000) => { const id = `q${++nReq}`; d.send({ t: "req", id, op, by, ...fields }); return d.next((l) => l.t === "res" && l.id === id, ms); };
const TOKEN = { kind: "token", user: "live", via: "cli" }, DAEMON = { kind: "daemon", user: "live", via: "daemon" };
const me = proc(process.pid)!;
const SESSION = { scope: "live-1", repo: "local/test", roots: [{ pid: process.pid, start: me.start }], cgroup: null, lifetime_id: "lt-live", mcp_token: null };

async function startService(): Promise<Door> {
  service = spawn(process.execPath, [BIN, "service", "--test", "--test-display", String(display), "--agent-door", join(run, "cdp.sock"), "--control-door", join(run, "control.sock"),
    "--daemon-command", join(dir, "daemon-command.json"), "--lists-folder", lists, "--state-folder", state, "--tools-dir", tools, "--test-chrome-source", join(dir, "source.json")], { stdio: ["ignore", "ignore", "pipe"] });
  guard.track(service.pid, "service");
  started.set(service.pid!, proc(service.pid!)?.start ?? -1);
  service.stderr!.on("data", (d) => { serviceErr += d; });
  for (let i = 0; i < 300 && !serviceErr.includes("service: ready"); i++) { if (service.exitCode !== null) break; await sleep(50); }
  if (!serviceErr.includes("service: ready")) throw new Error(`the service did not start: ${serviceErr.slice(-800)}`);
  const d = await door();
  await d.next((l) => l.t === "hello");
  d.send({ t: "hello", v: 1, side: "daemon", version: "live", features: [] });
  const cfg = await req(d, "config", { kind: "daemon", user: "live", via: "config" }, { enabled: true, control: true, chrome_bin: null, chrome_args: [], display_size: "1280x900" });
  if (!cfg.ok) throw new Error(`config: ${JSON.stringify(cfg)}`);
  const ss = await req(d, "set_sessions", DAEMON, { sessions: [SESSION], remote: [], box: { hosts: ["box.localhost"], cookie_names: [] } });
  if (!ss.ok) throw new Error(`set_sessions: ${JSON.stringify(ss)}`);
  return d;
}
async function stopService(): Promise<void> {
  const s = service;
  if (!s || s.exitCode !== null) return;
  const exited = new Promise<void>((r) => s.once("exit", () => r()));
  s.kill("SIGTERM");
  await Promise.race([exited, sleep(15_000).then(() => { s.kill("SIGKILL"); })]);
}
function track(pid: number | null | undefined, name: string): void {
  if (!pid) return;
  const p = proc(pid);
  if (p) { started.set(pid, p.start); guard.track(pid, name); }
}

// ------------------------------------------------------------------ the client and its record

type Rec = { at: number; what: "send" | "ok" | "err" | "ev"; method: string; sid?: string; p?: any };
type Client = JobCdp & { close(): void };
const keep = (method: string, p: any) => {
  if (!p || typeof p !== "object") return undefined;
  if (method === "Fetch.requestPaused") return { url: p.request?.url, stage: p.responseStatusCode !== undefined || p.responseErrorReason !== undefined ? "response" : "request", frameId: p.frameId, id: p.requestId, after: p.redirectedRequestId, networkId: p.networkId };
  if (method === "Target.attachedToTarget") return { sessionId: p.sessionId, targetId: p.targetInfo?.targetId, openerId: p.targetInfo?.openerId, type: p.targetInfo?.type, waiting: p.waitingForDebugger };
  if (/download/.test(method)) return { guid: p.guid, url: p.url, frameId: p.frameId, state: p.state };
  if (method === "Page.frameNavigated") return { url: p.frame?.url, parent: p.frame?.parentId };
  return undefined;
};
function client(url: string, recs: Rec[]): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 1 << 26 });
    let next = 1;
    const waits = new Map<number, { method: string; sid?: string; ok: (v: any) => void; no: (e: Error) => void }>();
    const hooks = new Set<(m: CdpEvent) => void>();
    const closed = new Promise<void>((r) => ws.once("close", () => { for (const w of waits.values()) w.no(new Error(`${w.method}: connection closed`)); waits.clear(); r(); }));
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      const at = Date.now();
      if (m.id === undefined) { recs.push({ at, what: "ev", method: m.method, sid: m.sessionId, p: keep(m.method, m.params) }); for (const h of [...hooks]) h(m); return; }
      const w = waits.get(m.id);
      if (!w) return;
      waits.delete(m.id);
      recs.push({ at, what: m.error ? "err" : "ok", method: w.method, sid: w.sid, p: m.error ? m.error.message : (m.result?.targetId || m.result?.sessionId ? { targetId: m.result.targetId, sessionId: m.result.sessionId } : undefined) });
      if (m.error) w.no(new Error(`${w.method}: ${m.error.message}`)); else w.ok(m.result ?? {});
    });
    ws.once("error", reject);
    ws.once("open", () => resolve({
      send: (method, params = {}, sid) => new Promise((ok, no) => {
        const id = next++;
        waits.set(id, { method, sid, ok, no });
        recs.push({ at: Date.now(), what: "send", method, sid, p: method === "Input.dispatchMouseEvent" ? (params as { type?: string }).type : undefined });
        ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
      }),
      listen: (fn) => { hooks.add(fn); return () => { hooks.delete(fn); }; },
      closed,
      close: () => ws.close(),
    }));
  });
}

const DOCUMENTS = [{ urlPattern: "*", resourceType: "Document", requestStage: "Request" }, { urlPattern: "*", resourceType: "Document", requestStage: "Response" }];
const FRAMES = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "iframe" }] };

type Plan = (c: Client, sid: string) => void;
const quiet = (p: Promise<unknown>) => void p.catch(() => {});
/** page.ts's calls at a popup's attach, in its order, with no wait. */
const jobCalls = (c: Client, sid: string) => {
  quiet(c.send("Fetch.enable", { patterns: DOCUMENTS }, sid));
  quiet(c.send("Target.setAutoAttach", FRAMES, sid));
  quiet(c.send("Page.enable", {}, sid));
  quiet(c.send("Runtime.runIfWaitingForDebugger", {}, sid));
};
const HOLD_CALLS: [string, Record<string, unknown>][] = [["Runtime.evaluate", { expression: "1 + 1", returnByValue: true }], ["Page.getFrameTree", {}], ["Network.enable", {}], ["DOM.getDocument", {}], ["Emulation.setFocusEmulationEnabled", { enabled: true }]];
const holdCalls: Plan = (c, sid) => {
  quiet(c.send("Fetch.enable", { patterns: DOCUMENTS }, sid));
  quiet(c.send("Target.setAutoAttach", FRAMES, sid));
  quiet(c.send("Page.enable", {}, sid));
  for (const [m, p] of HOLD_CALLS) quiet(c.send(m, p, sid));
  setTimeout(() => quiet(c.send("Runtime.runIfWaitingForDebugger", {}, sid)), 1500);
};

type Case = { name: string; first: string; plan: Plan; waitMs: number };
const CASES: Case[] = [
  { name: "job-page", first: "/p/page", waitMs: 3000, plan: (c, sid) => jobCalls(c, sid) },
  { name: "job-dl", first: "/p/dl", waitMs: 4000, plan: (c, sid) => jobCalls(c, sid) },
  { name: "hold-page", first: "/p/page", waitMs: 4500, plan: holdCalls },
  { name: "hold-dl", first: "/p/dl", waitMs: 4500, plan: holdCalls },
  { name: "late-dl", first: "/p/slow-dl", waitMs: SLOW_MS + 3000, plan: (c, sid) => {
    quiet(c.send("Target.setAutoAttach", FRAMES, sid));
    quiet(c.send("Page.enable", {}, sid));
    quiet(c.send("Runtime.runIfWaitingForDebugger", {}, sid));
    setTimeout(() => quiet(c.send("Fetch.enable", { patterns: DOCUMENTS }, sid)), LATE_MS);
  } },
  { name: "late-page", first: "/p/page", waitMs: LATE_MS + 3500, plan: (c, sid) => {
    quiet(c.send("Target.setAutoAttach", FRAMES, sid));
    quiet(c.send("Page.enable", {}, sid));
    quiet(c.send("Runtime.runIfWaitingForDebugger", {}, sid));
    setTimeout(() => c.send("Fetch.enable", { patterns: DOCUMENTS }, sid).then(() => sleep(300)).then(() => c.send("Page.navigate", { url: `${SITE}/p/second` }, sid)).catch(() => {}), LATE_MS);
  } },
  { name: "max-dl", first: "/p/slow-dl", waitMs: PAST_MAX_MS + SLOW_MS + 2500, plan: (c, sid) => { setTimeout(() => jobCalls(c, sid), PAST_MAX_MS); } },
];
let SITE = "";

type Summary = Record<string, unknown>;
/** The popup's timeline in ms after `at0`, and what page.ts's rule makes of it. */
function summary(recs: Rec[], opener: string, at0: number, from: number): Summary {
  const ms = (r: Rec | undefined) => (r ? r.at - at0 : null);
  const attach = recs.find((r) => r.what === "ev" && r.method === "Target.attachedToTarget" && r.sid === undefined && r.p?.openerId === opener);
  if (!attach) return { popup: "none" };
  const sid = attach.p.sessionId as string, target = attach.p.targetId as string;
  const idx = (r: Rec | undefined) => (r ? recs.indexOf(r) : -1);
  const answer = (method: string) => {
    const s = recs.find((r) => r.what === "send" && r.method === method && r.sid === sid);
    const a = recs.find((r) => (r.what === "ok" || r.what === "err") && r.method === method && r.sid === sid);
    return { send: s, answer: a };
  };
  const calls: Record<string, string> = {};
  for (const m of ["Fetch.enable", "Target.setAutoAttach", "Page.enable", ...HOLD_CALLS.map(([x]) => x), "Runtime.runIfWaitingForDebugger", "Page.navigate"]) {
    const { send, answer: a } = answer(m);
    if (send) calls[m] = `${ms(send)} -> ${a ? `${a.what === "ok" ? "ok" : `error (${a.p})`} ${ms(a)}` : "no answer"}`;
  }
  const paused = recs.filter((r) => r.what === "ev" && r.method === "Fetch.requestPaused" && r.sid === sid);
  const pageDl = recs.find((r) => r.what === "ev" && r.method === "Page.downloadWillBegin" && r.sid === sid);
  const browserDl = recs.find((r) => r.what === "ev" && r.method === "Browser.downloadWillBegin" && r.sid === undefined);
  const ends = recs.filter((r) => r.what === "ev" && r.method === "Browser.downloadProgress" && r.p?.state !== "inProgress");
  const fetchOk = recs.find((r) => r.what === "ok" && r.method === "Fetch.enable" && r.sid === sid);
  const autoOk = recs.find((r) => r.what === "ok" && r.method === "Target.setAutoAttach" && r.sid === sid);
  // Three rules of page.ts, each read at the download's Browser.downloadWillBegin: main dcf42f16's (both answered, its
  // Promise.all); 7bd29243's (also a request-stage pause of the tab's main frame); the rule now (such a pause that is no
  // redirect hop of a request that did not count).
  const checked = fetchOk && autoOk ? Math.max(idx(fetchOk), idx(autoOk)) : -1;
  const mainPause = paused.find((r) => r.p?.stage === "request" && r.p?.frameId === target);
  const counted = new Set<string>();
  const chainPause = paused.find((r) => {
    if (r.p?.stage !== "request" || r.p?.frameId !== target || (r.p.after !== undefined && !counted.has(r.p.after))) return false;
    counted.add(r.p.id);
    return true;
  });
  const place = (at: number) => (!browserDl ? "no download" : at >= 0 && idx(browserDl) > at ? "opened (taken when on the list)" : "unchecked (cancelled)");
  const order = [["fetch answer", fetchOk], ["first paused", paused[0]], ["Page.downloadWillBegin", pageDl], ["Browser.downloadWillBegin", browserDl]]
    .filter(([, r]) => r).sort((a, b) => idx(a[1] as Rec) - idx(b[1] as Rec)).map(([n, r]) => `${n} ${ms(r as Rec)}`).join(" < ");
  return {
    attach: ms(attach), target: target.slice(0, 8), calls,
    paused: paused.map((r) => `${ms(r)} ${r.p.stage} ${new URL(r.p.url).pathname} ${r.p.frameId === target ? "main frame" : "other frame"}`),
    pausedIds: paused.map((r) => `${r.p.id}${r.p.after !== undefined ? ` after ${r.p.after}` : ""} network ${r.p.networkId}`),
    pageDl: ms(pageDl), browserDl: browserDl ? `${ms(browserDl)} frame ${browserDl.p?.frameId === target ? "popup" : String(browserDl.p?.frameId).slice(0, 8)}` : null,
    end: ends.map((r) => `${ms(r)} ${r.p.state}`),
    site: seen.slice(from).filter((s) => s.path.startsWith("/p/")).map((s) => `${s.at - at0} ${s.path}`),
    order, rule: { fetchAnswered: place(checked), alsoMainFramePaused: place(mainPause ? Math.max(checked, idx(mainPause)) : -1),
      noUnseenRedirect: place(chainPause ? Math.max(checked, idx(chainPause)) : -1) },
  };
}

async function rawCase(url: string, k: Case, n: number): Promise<Summary> {
  const recs: Rec[] = [];
  const c = await client(url, recs);
  const dl = mkdtempSync(join(dir, "dl-"));
  let opener = "", popup: { sid: string; target: string } | null = null, at0 = 0;
  const from = seen.length;
  try {
    await c.send("Target.setDiscoverTargets", { discover: true });
    await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: dl, eventsEnabled: true });
    opener = (await c.send("Target.createTarget", { url: "about:blank", background: true })).targetId;
    const sessionId = (await c.send("Target.attachToTarget", { targetId: opener, flatten: true })).sessionId as string;
    await c.send("Page.enable", {}, sessionId);
    let auto = false;
    c.listen((m) => {
      if (m.method === "Target.attachedToTarget" && m.sessionId === undefined && auto) {
        const s = m.params.sessionId as string, info = m.params.targetInfo;
        if (s === sessionId) return;
        if (info?.openerId === opener && !popup) { popup = { sid: s, target: info.targetId }; k.plan(c, s); return; }
        if (m.params.waitingForDebugger) quiet(c.send("Runtime.runIfWaitingForDebugger", {}, s));
        quiet(c.send("Target.detachFromTarget", { sessionId: s }));
      }
      if (m.method === "Fetch.requestPaused" && popup && m.sessionId === popup.sid) quiet(c.send("Fetch.continueRequest", { requestId: m.params.requestId }, m.sessionId));
    });
    auto = true;
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
    await c.send("Page.navigate", { url: `${SITE}/opener?to=${encodeURIComponent(`${k.first}?run=${k.name}-${n}`)}` }, sessionId);
    for (let i = 0; i < 50; i++) {
      const r = await c.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }, sessionId);
      if (r.result?.value === "complete") break;
      await sleep(100);
    }
    at0 = Date.now();
    await c.send("Runtime.evaluate", { expression: "document.getElementById('go').click()", userGesture: true }, sessionId);
    await sleep(k.waitMs);
  } finally {
    if (popup) await c.send("Target.closeTarget", { targetId: (popup as { target: string }).target }).catch(() => {});
    if (opener) await c.send("Target.closeTarget", { targetId: opener }).catch(() => {});
    c.close();
  }
  return summary(recs, opener, at0, from);
}

/**
 * page.ts itself: a job's open and clickForFile on a popup whose first navigation is `first`. `slow`: this connection
 * sends page.ts's calls of the popup's attach PAST_MAX_MS late (a job past the hold's own end). A local admission's
 * download ends when Chrome closes the popup at its start (C11), so the file seldom comes here; the job's log line, or
 * none, gives its class.
 */
async function realCase(url: string, first: string, slow: boolean): Promise<Summary> {
  const recs: Rec[] = [];
  const c = await client(url, recs);
  const lines: string[] = [];
  const from = seen.length;
  let opener = "";
  const popups = new Map<string, number>();
  c.listen((m) => { if (slow && opener && m.method === "Target.attachedToTarget" && m.sessionId === undefined && m.params?.targetInfo?.openerId === opener) popups.set(m.params.sessionId, Date.now()); });
  const cdp: JobCdp = {
    send: async (method, params, sid) => {
      const attached = sid === undefined ? undefined : popups.get(sid);
      if (attached !== undefined && Date.now() - attached < 1000) await sleep(PAST_MAX_MS);
      const r = await c.send(method, params, sid);
      if (method === "Target.createTarget" && !opener) opener = r.targetId;
      return r;
    },
    listen: c.listen,
    closed: c.closed,
  };
  try {
    const pages = cdpPages(cdp, { sites: ["app.localhost"], folder: () => mkdtempSync(join(dir, "job-")) });
    const tab = await pages.open(`${SITE}/opener?to=${encodeURIComponent(`${first}?run=real`)}`, { signal: new AbortController().signal, log: (l) => lines.push(l) });
    try {
      for (let i = 0; i < 50 && !(await tab.read([])).loaded; i++) await sleep(100);
      const out = await tab.clickForFile({ names: ["Save to PDF"], where: "top" }, { waitMs: slow ? PAST_MAX_MS + SLOW_MS + 2000 : 10_000, maxBytes: 1 << 20 });
      const pressed = recs.find((r) => r.what === "send" && r.method === "Input.dispatchMouseEvent" && r.p === "mousePressed") ?? recs[0];
      return { outcome: "file" in out ? (out.file.equals(PDF) ? "the file" : "another file") : out, jobLog: lines, ...summary(recs, opener, pressed.at, from) };
    } finally { await tab.close(); }
  } finally { c.close(); }
}

// ------------------------------------------------------------------ the run

let code = 0;
const results: { name: string; run: number; s: Summary }[] = [];
try {
  const crx = readFileSync(AGENT_CRX);
  if (createHash("sha256").update(crx).digest("hex") !== AGENT_CRX_SHA256) throw new Error("the service's agent package is not its pinned CRX");
  log(`the receiver: ${AGENT_VERSION} of chrome-extension ${CHROME_EXTENSION_COMMIT.slice(0, 7)} (the service's pinned CRX, SHA-256 ${AGENT_CRX_SHA256.slice(0, 12)})`);
  if (CE_CHECKOUT) {
    const fromGit = execFileSync("git", ["-C", CE_CHECKOUT, "show", `${CHROME_EXTENSION_COMMIT.slice(0, 7)}:release/agent.crx`], { maxBuffer: 1 << 24 });
    log(`git show ${CHROME_EXTENSION_COMMIT.slice(0, 7)}:release/agent.crx gives ${fromGit.equals(crx) ? "the same bytes" : "OTHER bytes"}`);
  }
  const argv = readFileSync("/proc/self/cmdline", "utf8").split("\0").filter((x, i, a) => i < a.length - 1 || x !== "");
  writeFileSync(join(dir, "daemon-command.json"), JSON.stringify({ v: 1, interpreter: realpathSync(process.execPath), args: argv.slice(1) }), { mode: 0o600 });
  repo = makeChromeRepo({ version: "158.0.7100.1-1", chrome: `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Google Chrome 158.0.7100.1 "; exit 0; fi\nexec "$(dirname "$0")/chromium" "$@"\n` });
  writeFileSync(join(dir, "source.json"), JSON.stringify({ repo: repo.repo, key: repo.keyFile, fingerprints: [repo.fingerprint] }));
  chmodSync(dir, 0o700);
  const installer = new GoogleChromeTools({ tools, source: { ...GOOGLE_SOURCE, repo: repo.repo, keyFile: repo.keyFile, fingerprints: [repo.fingerprint] }, log: () => {} });
  const copy = await installer.ensure();
  for (const e of readdirSync(CHROMIUM_TREE)) cpSync(join(CHROMIUM_TREE, e), join(copy.binary, "..", e), { recursive: true, force: true });
  writeFileSync(join(lists, "local.test.json"), JSON.stringify({ allow: ["app.localhost"], repo: "local/test" }), { mode: 0o600 });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
  SITE = `http://app.localhost:${(http.address() as { port: number }).port}`;

  const d = await startService();
  const a1 = await req(d, "start", TOKEN, {}, 120_000);
  if (a1.ok !== true) throw new Error(`start: ${JSON.stringify(a1)}`);
  const ready = await d.next((l) => l.t === "ev" && l.ev === "ready");
  track(ready.chrome_pid, "chrome");
  track(JSON.parse(readFileSync(join(state, "unit.json"), "utf8")).xvfb_pid, "xvfb");
  await until("the host shim connects", () => /link: the host shim connected \(pid \d+\)/.test(serviceErr), 60_000);
  track(Number([...serviceErr.matchAll(/link: the host shim connected \(pid (\d+)\)/g)].at(-1)![1]), "shim");
  await until("the receiver confirms the lists", () => /lists: the receiver took the lists of 1 scopes/.test(serviceErr), 30_000);
  log(`Chromium: ${execFileSync(join(copy.binary, "..", "chromium"), ["--version"], { encoding: "utf8" }).trim()}`);
  const url = (await req(d, "endpoint", DAEMON, { scope: "live-1" })).data.url as string;

  for (let n = 1; n <= RUNS; n++) {
    for (const k of CASES) {
      if (ONLY && !ONLY.includes(k.name)) continue;
      const s = await rawCase(url, k, n);
      results.push({ name: k.name, run: n, s });
      log(`${k.name} #${n}: ${JSON.stringify(s)}`);
    }
    for (const [name, first] of [["real", "/p/dl"], ["real-slow", "/p/slow-dl"], ["real-slow-302", "/p/slow-302"]]) {
      if (ONLY && !ONLY.includes(name)) continue;
      const s = await realCase(url, first, name !== "real");
      results.push({ name, run: n, s });
      log(`${name} #${n}: ${JSON.stringify(s)}`);
    }
  }
  const guardLines = serviceErr.split("\n").filter((l) => /merge guard|guard's Fetch|hold|popup/i.test(l)).slice(-20);
  log(`the service's lines of the guard, the hold and popups (last 20):\n${guardLines.join("\n") || "(none)"}`);
  // What page.ts's rule needs from the receiver, and what it makes of a first request that its Fetch never got.
  for (const { name, run: n, s } of results) {
    const rule = (s.rule as { noUnseenRedirect: string } | undefined)?.noUnseenRedirect;
    const logged = ((s.jobLog as string[] | undefined) ?? []).some((l) => l.includes("(unchecked)"));
    const p0 = String((s.paused as string[] | undefined)?.[0] ?? ""), firstMain = p0.includes(" request /p/") && p0.endsWith(" main frame");
    const fetchMs = /^(\d+) -> ok (\d+)$/.exec(String((s.calls as Record<string, string> | undefined)?.["Fetch.enable"] ?? ""));
    const fast = !!fetchMs && Number(fetchMs[2]) - Number(fetchMs[1]) < 2000;
    const ok = /^(job|hold)-/.test(name) || name === "real" ? fast && firstMain && rule !== "unchecked (cancelled)" && !logged
      : /^(late|max)-dl$/.test(name) ? fast && (s.paused as string[]).length === 0 && rule === "unchecked (cancelled)"
        : name === "real-slow" || name === "real-slow-302" ? logged : name === "late-page" ? fast : false;
    if (!ok) code = 1;
    log(`${ok ? "PASS" : "FAIL"} ${name} #${n}`);
  }
  const s6 = await req(d, "stop", TOKEN, {}, 30_000);
  if (!s6.ok) log(`stop: ${JSON.stringify(s6)}`);
  d.s.end();
} catch (e) {
  code = 1;
  log(`FAIL: ${(e as Error).stack ?? (e as Error).message}`);
  if (serviceErr) log(`the service's log (end):\n${serviceErr.slice(-3000)}`);
} finally {
  await stopService();
  http.closeAllConnections();
  http.close();
  for (const sig of ["SIGTERM", "SIGKILL"] as const) {
    for (const [pid, start] of started) if (proc(pid)?.start === start) { try { process.kill(pid, sig); } catch {} }
    await sleep(2000);
  }
  const left = [...started].filter(([pid, start]) => proc(pid)?.start === start).map(([pid]) => pid);
  repo?.close();
  rmSync(dir, { recursive: true, force: true });
  log(`cleanup: ${left.length ? `still running: ${left.join(", ")}` : "no process of this run runs"}; the temp folder is ${existsSync(dir) ? "still there" : "removed"}`);
  if (left.length) code = 1;
  process.stdout.write(`${JSON.stringify({ runs: results.length, seconds: Math.round((Date.now() - t0) / 1000) })}\n`);
  process.exit(code);
}
