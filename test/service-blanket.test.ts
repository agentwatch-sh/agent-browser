// The blanket profile in the service (board ab-4wh.3; C12, the blanket profile): the control door's field, the hello's
// feature, one blanket scope per box, the remote item's blanket, the main object without the blanket scope and no list
// copy of the service's for it, the blanket link's object and line, the start at a use (the hello's feature `blanket`),
// the end, the stops, status; the blanket Chrome's folder (made new, reused after a stop by use, deleted at the end and at
// the service's start, no link followed) and its process on the unit's flags; the blanket link's peer check (a link is
// known by the Chrome that launched its shim, never by the receiver's claim); the host files of the blanket profile.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fieldFits } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { Stage1c, type Clock } from "../src/service/stage1c.ts";
import { ReceiverError, type ReceiverEvents, type ReceiverPort } from "../src/service/receiver.ts";
import type { AllowlistLine } from "../src/service/lists/scopes.ts";
import { BLANKET_FEATURE, BLANKET_TEXT, BlanketPart, SHARED_BLANKET_TEXT, type BlanketPort } from "../src/service/blanket/part.ts";
import { SHARED_ERROR } from "../src/service/lists/scopes.ts";
import { blanketPaths, BlanketChrome, type BlanketProxy } from "../src/service/blanket/chrome.ts";
import { proxyFlags } from "../src/service/blanket/proxy.ts";
import { boxNames } from "../src/service/blanket/box-names.ts";
import { stateFolderRefusal, stopAll } from "../src/service/unit/stop-all.ts";
import { writeJsonDurable } from "../src/service/unit/record.ts";
import { parseScopes, PUBLIC } from "../src/relay/scopes.ts";
import { BLANKET_NOT_READY } from "../src/relay/endpoint.ts";
import { useFailed } from "../src/service/unit/part.ts";
import { CHROME_INSTALLING, chromeFailed, ChromeUnit, DEFAULT_CONFIG } from "../src/service/unit/unit.ts";
import { AGENT_ARGS } from "../src/agent.ts";
import { manifestPath, wrapperPath, writeHostFiles } from "../src/service/link/manifest.ts";
import { ENV_PROFILE, ENV_SOCKET } from "../src/service/link/host.ts";
import { linkPeerCheck, WHY } from "../src/service/link/peer.ts";
import { RECEIVER_ID } from "../src/service/package/pins.ts";
import { World, FakeTools } from "./fake-unit-world.ts";
import { blanketOffset, mainOffset, xGridMs } from "../src/human/cdp-player.ts";
import { Bridge } from "../src/relay/bridge.ts";
import { Model } from "../src/relay/model.ts";
import { tempDir } from "./temp-dirs.ts";

const settle = () => new Promise((r) => setImmediate(r));
const NOW_CLOCK: Clock = { now: () => 0, setTimeout: () => 0, clearTimeout: () => {} };

/** The receiver port of a link: set_scopes answers ok (or a refusal), the lines and end_scopes are kept. */
class FakePort implements BlanketPort {
  events!: ReceiverEvents;
  up = false;
  feats = new Set(["scopes", "bridge"]);
  refuse = false;
  /** The `refused` count of each answer to set_scopes. */
  refusedCount = 0;
  readonly requests: { op: string; body: any }[] = [];
  readonly lines: AllowlistLine[] = [];
  readonly ends: string[] = [];
  attach(e: ReceiverEvents) { this.events = e; }
  isUp() { return this.up; }
  features() { return this.feats; }
  request(op: "set_scopes" | "import", body: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.up) return Promise.reject(new ReceiverError("down", "the agent extension is not connected"));
    this.requests.push({ op, body: JSON.parse(JSON.stringify(body)) });
    return this.refuse ? Promise.reject(new ReceiverError("refused", "no")) : Promise.resolve({ rules: 1, closed: 0, refused: this.refusedCount });
  }
  allowlist(line: AllowlistLine) { this.lines.push(JSON.parse(JSON.stringify(line))); }
  endScope(scope: string) { this.ends.push(scope); }
  hello(features: string[]) { this.feats = new Set(features); this.up = true; this.events.up(); }
  drop() { this.up = false; this.events.down(); }
  pushes() { return this.requests.filter((r) => r.op === "set_scopes").map((r) => r.body); }
}

/** The blanket Chrome as the part sees it: its starts, stops and ends; a start makes the receiver say hello. */
class FakeChrome {
  runs = false;
  readonly calls: string[] = [];
  hello: string[] | null = ["scopes", "bridge", "blanket"];
  fail: string | null = null;
  /** A start waits for this promise before its Chrome runs (a start that waits, as in its sweep of leftovers). */
  gate: Promise<void> | null = null;
  private readonly port: FakePort;
  constructor(port: FakePort) { this.port = port; }
  running() { return this.runs; }
  async start(scope: string) {
    this.calls.push(`start ${scope}`);
    if (this.fail) throw new Error(this.fail);
    if (this.gate) await this.gate;
    this.runs = true;
    if (this.hello) { const f = this.hello; setImmediate(() => this.port.hello(f)); }
  }
  async stop() { this.calls.push("stop"); this.runs = false; this.port.up = false; return true; }
  async end() { this.calls.push("end"); this.runs = false; this.port.up = false; }
}

/** The blanket model's readiness from the lines that the part gave it (the relay's model: test/blanket-scope.test.ts). */
const modelOf = (port: FakePort) => ({
  notReady: () => (port.up && port.lines.length ? null : "not ready"),
  named: (scope: string) => { const l = port.lines.at(-1) as any; return !!l && Object.hasOwn(l.scopes, scope) && l.scopes[scope] === "*"; },
});

const sess = (scope: string, blanket?: boolean, roots: [number, number][] = [[101, 5000]]) =>
  ({ scope, repo: "a/b", roots: roots.map(([pid, start]) => ({ pid, start })), cgroup: null, lifetime_id: `lt-${scope}`, mcp_token: null, ...(blanket === undefined ? {} : { blanket }) });
const BOX = { hosts: ["box.localhost"], cookie_names: ["__Host-session"] };

function rig() {
  const dir = tempDir("ab-blanket-");
  const lists = join(dir, "lists"), state = join(dir, "state");
  mkdirSync(lists, { recursive: true });
  writeFileSync(join(lists, "a.b.json"), JSON.stringify({ repo: "a/b", allow: ["example.com"] }));
  const main = new FakePort(), bport = new FakePort(), chrome = new FakeChrome(bport), logs: string[] = [];
  let unitCalls = 0;
  const stage1c = new Stage1c({ listsFolder: lists, stateFolder: state, receiver: main, log: (l) => logs.push(l), clock: NOW_CLOCK, blanketScope: () => part.holder() });
  const mcpEnds: string[] = [];
  const part: BlanketPart = new BlanketPart({ chrome: chrome as unknown as BlanketChrome, port: bport, model: () => modelOf(bport), removeCopy: (s) => stage1c.removeCopy(s), log: (l) => logs.push(l), helloWaitMs: 2000, readyWaitMs: 2000,
    exclude: () => ["mybox", "mybox.example.net"], endMcp: (s) => mcpEnds.push(s) });
  const svc = new Stage1a({ agentDoor: { url: (s) => `ws+unix:///x/cdp.sock:/devtools/browser/${s}`, state: () => ({ form: "pidfd" }) }, parts: [part, stage1c] });
  let n = 0;
  const req = (op: string, fields: Record<string, unknown> = {}) => svc.handle({ t: "req", id: `r${++n}`, op, by: { kind: "daemon", user: "ann", via: "daemon" }, ...fields } as any) as any;
  const setSessions = (sessions: unknown[], remote: unknown[] = []) => req("set_sessions", { sessions, remote, box: BOX });
  const copyOf = (scope: string) => { const p = join(state, "session-lists", scope, "allowlist.json"); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; };
  const unit = async () => { unitCalls++; return null; };
  return { dir, state, main, bport, chrome, logs, stage1c, part, svc, req, setSessions, copyOf, unit, unitCalls: () => unitCalls, mcpEnds, done: () => { part.stop(); stage1c.stop(); rmSync(dir, { recursive: true, force: true }); } };
}

test("the control door: a session's blanket is absent or a boolean; any other value is a bad request", () => {
  const item = sess("w");
  assert.ok(fieldFits("sessions", [item]));
  assert.ok(fieldFits("sessions", [{ ...item, blanket: true }]) && fieldFits("sessions", [{ ...item, blanket: false }]));
  for (const bad of ["true", 1, null, {}, []]) assert.ok(!fieldFits("sessions", [{ ...item, blanket: bad }]), JSON.stringify(bad));
});

test("the hello has blanket_scope; one blanket scope per box; the main object leaves it out; no list copy of the service's for it; a remote item's blanket is ignored", async () => {
  const r = rig();
  try {
    assert.ok((r.svc.hello.features as string[]).includes(BLANKET_FEATURE));
    r.main.hello(["scopes", "bridge"]);
    // Two blanket items: the first in the order of sessions gets it.
    await r.setSessions([sess("w"), sess("b1", true), sess("b2", true)], [{ scope: "box2/s9", box: "box2", list: "l", mcp_token: "0".repeat(64), blanket: true }]);
    await settle();
    assert.equal(r.part.holder(), "b1");
    const body = r.main.pushes().at(-1);
    assert.deepEqual(Object.keys(body.scopes).sort(), ["b2", "box2/s9", "w"], "the main object leaves the blanket scope out; b2 runs with its repo's list");
    // The list copies: w and b2 (their repo's list), none of the service's for b1 (agentwatch's CLI writes "*" there).
    assert.deepEqual(r.copyOf("w"), { allow: ["example.com"] });
    assert.deepEqual(r.copyOf("b2"), { allow: ["example.com"] });
    assert.equal(r.copyOf("b1"), null);
    // The CLI's copy stays while the scope has the blanket Chrome: no write of the service's replaces it.
    mkdirSync(join(r.state, "session-lists", "b1"), { recursive: true });
    writeFileSync(join(r.state, "session-lists", "b1", "allowlist.json"), JSON.stringify({ allow: ["*"] }));
    await r.req("list_set", { list: "a.b", add: ["example.org"], remove: [] });
    assert.deepEqual(r.copyOf("b1"), { allow: ["*"] });
    // The holder keeps it while its item has blanket, also when an earlier item gets it.
    await r.setSessions([sess("b0", true), sess("w"), sess("b1", true), sess("b2", true)]);
    assert.equal(r.part.holder(), "b1");
    // status: each item has blanket; the blanket scope's has blanket_state and list null; the operator's sentences.
    const st = (await r.req("status")).data;
    const byScope = Object.fromEntries(st.sessions.map((s: any) => [s.scope, s]));
    assert.deepEqual([byScope.b1.blanket, byScope.b1.blanket_state, byScope.b1.list], [true, "stopped", null]);
    for (const s of ["b0", "w", "b2"]) { assert.equal(byScope[s].blanket, false, s); assert.ok(!("blanket_state" in byScope[s]), s); }
    assert.ok(st.operator_text.includes(BLANKET_TEXT.second("b0", "b1")) && st.operator_text.includes(BLANKET_TEXT.second("b2", "b1")), st.operator_text);
    assert.equal(st.agent_text.includes("blanket"), false, "the agent's text gets no sentence");
    // The remote item's blanket: ignored, with its sentence (from the set_sessions before).
    await r.setSessions([sess("b1", true)], [{ scope: "box2/s9", box: "box2", list: "l", mcp_token: "0".repeat(64), blanket: true }]);
    assert.ok((await r.req("status")).data.operator_text.includes(BLANKET_TEXT.remote("box2/s9")));
  } finally { r.done(); }
});

test("the start at a use: the unit, the blanket Chrome, the hello with blanket, the set_scopes of \"*\" alone, then the line with the scope's roots; ready", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("w"), sess("bl", true, [[202, 7000]])]);
    assert.equal(r.part.wake("w", r.unit) instanceof Promise, true);
    assert.equal(await r.part.wake("w", r.unit), null, "another scope's use starts no blanket Chrome");
    assert.equal(r.unitCalls(), 0);
    const p = r.part.wake("bl", r.unit);
    assert.equal(r.part.state(), "starting");
    assert.equal(await p, null);
    assert.equal(r.unitCalls(), 1);
    assert.deepEqual(r.chrome.calls, ["start bl"]);
    // Exactly C4's shape: scopes with "*" alone, lists empty, default null, operator null, and the box's own names.
    assert.deepEqual(r.bport.pushes(), [{ lists: {}, scopes: { bl: "*" }, default: null, operator: null, exclude: ["mybox", "mybox.example.net"] }]);
    assert.deepEqual(r.bport.lines.at(-1), { t: "allowlist", lists: {}, scopes: { bl: "*" }, default: null, operator: null, exclude: ["mybox", "mybox.example.net"], roots: { bl: [{ pid: 202, start: 7000 }] } });
    // The line is the confirmed object itself, field for field (the relay judges the blanket shape on the line).
    const { t: _t, roots: _roots, ...lineBody } = r.bport.lines.at(-1) as any;
    assert.deepEqual(lineBody, r.bport.pushes().at(-1));
    assert.ok(r.part.ready("bl"));
    assert.equal(r.part.state(), "ready");
    // No import and no other request goes on the blanket link.
    assert.deepEqual(r.bport.requests.map((x) => x.op), ["set_scopes"]);
    // A root change: the line again, with the new roots.
    await r.setSessions([sess("w"), sess("bl", true, [[203, 7100]])]);
    assert.deepEqual((r.bport.lines.at(-1) as any).roots, { bl: [{ pid: 203, start: 7100 }] });
    // A second use while ready starts nothing.
    assert.equal(await r.part.wake("bl", r.unit), null);
    assert.deepEqual(r.chrome.calls, ["start bl"]);
  } finally { r.done(); }
});

test("a blanket receiver with no feature blanket fails the start with the too-old 503; a failed start gives the start at a use's 503 and its status sentence", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("bl", true)]);
    r.chrome.hello = ["scopes", "bridge"];
    assert.equal(await r.part.wake("bl", r.unit), BLANKET_NOT_READY.old);
    assert.deepEqual(r.bport.pushes(), [], "no \"*\" to an old receiver");
    assert.deepEqual(r.chrome.calls, ["start bl", "stop"]);
    let st = (await r.req("status")).data;
    assert.equal(st.sessions[0].blanket_state, "failed");
    assert.ok(st.operator_text.includes(BLANKET_TEXT.failed("bl", BLANKET_TEXT.tooOld)), st.operator_text);
    // A Chrome that cannot start.
    r.chrome.fail = "Chrome exited at start (exit 1)";
    assert.equal(await r.part.wake("bl", r.unit), useFailed("Chrome exited at start (exit 1)"));
    st = (await r.req("status")).data;
    assert.ok(st.operator_text.includes(BLANKET_TEXT.failed("bl", "Chrome exited at start (exit 1)")));
    // The unit's own failure goes to the use as it is.
    r.chrome.fail = null;
    assert.equal(await r.part.wake("bl", async () => "The agent browser could not get ready: Xvfb not found on PATH."), "The agent browser could not get ready: Xvfb not found on PATH.");
  } finally { r.done(); }
});

test("the end: session_ended, a set_sessions that leaves the scope out or drops its blanket: the line names it no more, the Chrome ends (its folder goes), and its list copy goes", async () => {
  for (const how of ["session_ended", "left out", "blanket false"] as const) {
    const r = rig();
    try {
      r.main.hello(["scopes", "bridge"]);
      await r.setSessions([sess("w"), sess("bl", true)]);
      assert.equal(await r.part.wake("bl", r.unit), null);
      mkdirSync(join(r.state, "session-lists", "bl"), { recursive: true });
      writeFileSync(join(r.state, "session-lists", "bl", "allowlist.json"), JSON.stringify({ allow: ["*"] }));
      if (how === "session_ended") await r.req("session_ended", { scope: "bl" });
      else if (how === "left out") await r.setSessions([sess("w")]);
      else await r.setSessions([sess("w"), sess("bl", false)]);
      await settle(); await settle();
      assert.equal(r.part.holder(), null, how);
      assert.deepEqual(r.bport.lines.at(-1), { t: "allowlist", lists: {}, scopes: {}, default: null, operator: null, exclude: ["mybox", "mybox.example.net"], roots: {} }, how);
      assert.deepEqual(r.bport.ends, ["bl"], how);
      assert.deepEqual(r.mcpEnds, ["bl"], `${how}: the scope's MCP sessions end`);
      assert.deepEqual(r.chrome.calls, ["start bl", "end"], how);
      if (how === "blanket false") {
        // The switch off: the scope runs with its repo's list in the shared profile, and its copy is the service's again.
        assert.deepEqual(r.copyOf("bl"), { allow: ["example.com"] }, how);
        await settle();
        assert.ok(Object.hasOwn(r.main.pushes().at(-1)?.scopes ?? {}, "bl"), `${how}: the main object names it again`);
      } else assert.equal(r.copyOf("bl"), null, `${how}: the CLI's "*" copy goes`);
    } finally { r.done(); }
  }
});

test("the stops of the unit: a stop by use keeps the blanket folder (the next use reuses it); the daemon's stop and enabled false delete it", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("bl", true)]);
    assert.equal(await r.part.wake("bl", r.unit), null);
    r.part.stopFor("idle");
    await settle(); await settle();
    assert.deepEqual(r.chrome.calls, ["start bl", "stop"]);
    assert.equal(r.part.state(), "stopped");
    assert.equal(r.part.holder(), "bl", "the session keeps its approval");
    assert.equal(await r.part.wake("bl", r.unit), null);
    r.part.stopFor("stop");
    await settle(); await settle();
    r.part.onConfig({ enabled: false });
    await settle(); await settle();
    assert.deepEqual(r.chrome.calls, ["start bl", "stop", "start bl", "end", "end"]);
  } finally { r.done(); }
});

// ------------------------------------------------------------------ the blanket Chrome: the folder and the process

/** The address proxy as the blanket Chrome sees it: its starts and stops, in the order of the world's events. */
class FakeProxy implements BlanketProxy {
  on = false;
  next = 41_000;
  fail = false;
  private readonly events: string[];
  constructor(events: string[]) { this.events = events; }
  async start() { if (this.fail) throw Object.assign(new Error("no"), { code: "EADDRINUSE" }); if (!this.on) { this.on = true; this.next++; this.events.push(`proxy start ${this.next}`); } return this.next; }
  async stop() { if (this.on) this.events.push("proxy stop"); this.on = false; }
  listening() { return this.on; }
}

/** A unit of the fake world that runs Chromium on :173, and the blanket Chrome on its launch. */
async function chromeIn(w: World, linkSocket = "/run/ab/link.sock", chromeArgs = ["--force-dark-mode"]) {
  const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 } }));
  u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium", chromeArgs };
  const paths = blanketPaths(w.paths.state, linkSocket);
  const hostFiles: string[] = [];
  const events: string[] = [];
  const proxy = new FakeProxy(events);
  const chrome = new BlanketChrome({
    paths, procs: w.procs, log: (l) => w.logs.push(l), launch: (extra) => u.blanketLaunch(paths.profile, paths.home, extra), proxy, watchMs: 5,
    hostFiles: () => { hostFiles.push("written"); }, spawn: (argv, env) => { events.push("spawn"); return w.spawn(argv, env); }, kill: (pid, sig) => w.kill(pid, sig),
    clock: () => w.now, sleep: (ms) => w.sleep(ms),
  });
  return { u, chrome, paths, hostFiles, proxy, events };
}

test("the blanket Chrome: the same binary, flags and display as the main Chrome, with the address proxy's flags before the chrome_args, its own user-data-dir and HOME in <state>/blanket, a new empty folder (0700) with the agent Preferences", async () => {
  const w = new World();
  try {
    const { u, chrome, paths, hostFiles, proxy, events } = await chromeIn(w);
    await assert.rejects(chrome.start("bl"), /Xvfb does not run/, "no unit, no blanket Chrome");
    assert.deepEqual(events, [], "no unit: no proxy listens");
    await u.start();
    const main = w.spawned.find((p) => p.argv[0] === "/usr/bin/chromium")!;
    await chrome.start("bl");
    const b = w.spawned.at(-1)!;
    assert.equal(b.argv[0], "/usr/bin/chromium");
    // The address proxy (board ab-4wh.6): its flags, with its port, right before the config's chrome_args.
    const flags = proxyFlags(proxy.next);
    assert.deepEqual(flags, [`--proxy-server=socks5://127.0.0.1:${proxy.next}`, "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic"]);
    const at = b.argv.indexOf(flags[0]);
    assert.deepEqual(b.argv.slice(at, at + flags.length + 1), [...flags, "--force-dark-mode"], "the flags, then the config's chrome_args");
    assert.deepEqual(b.argv.slice(2).filter((a) => !flags.includes(a)), main.argv.slice(2), "else the same flags (AGENT_ARGS and the checked chrome_args)");
    assert.deepEqual(main.argv.filter((a) => /proxy|webrtc|quic/i.test(a)), [], "the main Chrome has none of them");
    assert.deepEqual(main.argv, ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`, ...AGENT_ARGS, "--password-store=basic", "--silent-debugger-extension-api", "--enable-unsafe-swiftshader",
      "--lang=en-US", "--window-position=0,0", main.argv.find((a) => a.startsWith("--window-size="))!, "--force-dark-mode", "about:blank"], "the main Chrome's argv is today's");
    assert.deepEqual(events, [`proxy start ${proxy.next}`, "spawn"], "the proxy starts right before the Chrome");
    assert.equal(b.argv[1], `--user-data-dir=${paths.profile}`);
    assert.equal(main.argv[1], `--user-data-dir=${w.paths.profile}`);
    for (const a of AGENT_ARGS) assert.ok(b.argv.includes(a), a);
    assert.ok(b.argv.includes("--force-dark-mode"));
    assert.ok(!b.argv.some((a) => a.startsWith("--remote-debugging")));
    assert.deepEqual([b.env!.DISPLAY, b.env!.XAUTHORITY, b.env!.HOME], [main.env!.DISPLAY, main.env!.XAUTHORITY, paths.home]);
    assert.equal(b.env!.AGENTWATCH_TOKEN, undefined, "no token reaches it");
    assert.equal(paths.root, join(w.paths.state, "blanket"));
    assert.equal(paths.profile, join(w.paths.state, "blanket", "profile"));
    assert.equal(paths.wrapper, `${wrapperPath(w.paths.state)}-blanket`);
    assert.equal(paths.socket, "/run/ab/link-blanket.sock");
    for (const d of [paths.root, paths.profile, paths.home, paths.downloads]) assert.equal(statSync(d).mode & 0o777, 0o700, d);
    const prefs = JSON.parse(readFileSync(paths.preferences, "utf8"));
    assert.equal(prefs.download.default_directory, paths.downloads);
    assert.equal(prefs.credentials_enable_service, false);
    assert.deepEqual(prefs.extensions.settings[RECEIVER_ID], { incognito: true, newAllowFileAccess: true });
    assert.equal(statSync(paths.preferences).mode & 0o777, 0o600);
    assert.deepEqual(hostFiles, ["written"]);
    assert.deepEqual(chrome.chromeId(), { pid: b.pid, start: b.start });
    assert.ok(chrome.running());
  } finally { w.close(); }
});

test("the timestamps' offset (C11, the timestamps): a blanket Chrome that starts after a step of the wall clock gets its own new read, and its model's stage stamps by it; the main Chrome, alive across the step, keeps its offset", async () => {
  const w = new World(), now = Date.now, step = 3_600_000;
  try {
    const { u, chrome } = await chromeIn(w);
    await u.start();
    const main = xGridMs();
    assert.ok(Math.abs(blanketOffset.get() - main) < 0.1, "no step yet: the same offset");
    Date.now = () => now.call(Date) + step;
    await chrome.start("bl");
    assert.ok(Math.abs(blanketOffset.get() - (main - step)) < 0.1, `the blanket Chrome's offset: ${blanketOffset.get() - main} ms from the main one`);
    assert.equal(xGridMs(), main, "the main Chrome keeps its offset");
    const b = new Bridge(() => {});
    assert.equal((new Model(b, () => {}, { stage: true, blanket: true }) as any).stage.o.offset, blanketOffset);
    assert.equal((new Model(b, () => {}, { stage: true }) as any).stage.o.offset, mainOffset);
  } finally { Date.now = now; blanketOffset.reset(); w.close(); }
});

test("the blanket folder: reused after a stop of the same scope, new for another scope, deleted at the end and at the service's start (with the leftover Chrome stopped); a link is removed as a link", async () => {
  const w = new World();
  try {
    const { u, chrome, paths } = await chromeIn(w);
    await u.start();
    await chrome.start("bl");
    writeFileSync(join(paths.profile, "Default", "Cookies"), "session cookies");
    // A stop (by use) keeps the folder; the next start of the same scope reuses it.
    await chrome.stop();
    assert.equal(chrome.running(), false);
    assert.ok(existsSync(join(paths.profile, "Default", "Cookies")));
    await chrome.start("bl");
    assert.ok(existsSync(join(paths.profile, "Default", "Cookies")), "the same session keeps its cookies");
    // Another scope's first start: a new, empty folder.
    await chrome.stop();
    await chrome.start("other");
    assert.ok(!existsSync(join(paths.profile, "Default", "Cookies")), "a new folder for another scope");
    writeFileSync(join(paths.profile, "Default", "Cookies"), "x");
    // The end: the Chrome stops (SIGTERM to its group), and the folder goes.
    const pid = chrome.chromeId()!.pid;
    await chrome.end();
    assert.ok(w.signals.some(([p, s]) => Math.abs(p) === pid && s === "SIGTERM"));
    assert.ok(!existsSync(paths.root));
    // The service's start: a Chrome on the blanket profile that this service does not hold (a crash's leftover) stops,
    // and the folder goes.
    mkdirSync(join(paths.profile, "Default"), { recursive: true });
    writeFileSync(join(paths.profile, "Default", "Cookies"), "leftover");
    const left = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${paths.profile}`, "--no-first-run"] });
    const otherChrome = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`] });
    const fresh = new BlanketChrome({ paths, procs: w.procs, log: (l) => w.logs.push(l), launch: () => null, proxy: new FakeProxy([]), hostFiles: () => {}, kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms) });
    await fresh.sweep();
    assert.ok(!w.alive(left.pid), "the leftover blanket Chrome stopped");
    assert.ok(w.alive(otherChrome.pid), "a Chrome on another profile is never signalled");
    assert.ok(!existsSync(paths.root));
    // A symbolic link at <state>/blanket: removed as a link; its target and its files stay.
    const target = join(w.dir, "elsewhere");
    mkdirSync(target);
    writeFileSync(join(target, "keep"), "x");
    symlinkSync(target, paths.root);
    assert.ok(fresh.removeFolder());
    assert.ok(!existsSync(paths.root) && existsSync(join(target, "keep")));
    // A start never makes the folder through a link: the old link goes first, then new folders.
    symlinkSync(target, paths.root);
    await chrome.start("bl");
    assert.ok(lstatSync(paths.root).isDirectory() && !lstatSync(paths.root).isSymbolicLink());
    assert.ok(existsSync(join(target, "keep")));
  } finally { w.close(); }
});

test("the address proxy lives only while the blanket Chrome lives: it stops after the stop, the end, a failed start, and an exit of the Chrome by itself (the watch)", async () => {
  const w = new World();
  try {
    const { u, chrome, proxy, events } = await chromeIn(w);
    await u.start();
    await chrome.start("bl");
    assert.ok(proxy.listening());
    await chrome.stop();
    assert.ok(!proxy.listening(), "the stop by use stops the proxy");
    assert.deepEqual(events.slice(-1), ["proxy stop"]);
    await chrome.start("bl");
    await chrome.end();
    assert.ok(!proxy.listening(), "the end stops the proxy");
    // A Chrome that exits at its start: the proxy that started for it stops.
    w.behave.chromium = ["exit"];
    await assert.rejects(chrome.start("bl"), /Chrome exited at start/);
    assert.ok(!proxy.listening(), "a failed start stops the proxy");
    assert.deepEqual(events.slice(-3), [`proxy start ${proxy.next}`, "spawn", "proxy stop"]);
    // A proxy that cannot start: no Chrome.
    proxy.fail = true;
    const spawns = w.spawned.length;
    await assert.rejects(chrome.start("bl"), /the address proxy could not start \(EADDRINUSE\)/);
    assert.equal(w.spawned.length, spawns, "no Chrome without its proxy");
    proxy.fail = false;
    // An exit by itself: the watch stops the proxy (watchMs 5 in this rig).
    await chrome.start("bl");
    assert.ok(proxy.listening());
    w.end(chrome.chromeId()!.pid);
    const until = Date.now() + 2_000;
    while (proxy.listening() && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
    assert.ok(!proxy.listening(), "the watch stopped the proxy of a Chrome that exited by itself");
    assert.ok(w.logs.includes("blanket: the blanket Chrome exited by itself; its address proxy stops"));
    // The next start makes a new proxy (a new port) for the new Chrome.
    const before = proxy.next;
    await chrome.start("bl");
    assert.ok(proxy.listening() && proxy.next === before + 1);
    await chrome.end();
  } finally { w.close(); }
});

test("a config whose chrome_args hold a switch of the proxy, of WebRTC's UDP or of an unpacked extension, in each form that Chrome reads, fails the blanket start before its proxy and its Chrome; the main Chrome takes them as today", async () => {
  for (const bad of ["--no-proxy-server", "--proxy-server=socks5://10.0.0.1:1080", "--proxy-pac-url=http://10.0.0.1/p.pac", "--proxy-auto-detect", "--proxy-bypass-list=*", "--webrtc-ip-handling-policy=default",
    "-Proxy-Server=x", "/proxy-server", " --NO-PROXY-SERVER ", "--proxy-server",
    // An unpacked extension could carry the proxy permission (the review's M4); the receiver comes from the external extensions file.
    "--load-extension=/opt/ext", "-Load-Extension=/a,/b", "--disable-extensions-except=/opt/ext"]) {
    const w = new World();
    try {
      const { u, chrome, events } = await chromeIn(w, "/run/ab/link.sock", ["--force-dark-mode", bad]);
      await u.start();
      assert.ok(w.spawned.some((p) => p.argv[0] === "/usr/bin/chromium" && p.argv.includes(bad)), `the main Chrome starts with ${JSON.stringify(bad)}`);
      const name = bad.trim().replace(/^[-/]+/, "").split("=")[0].toLowerCase();
      await assert.rejects(chrome.start("bl"), (e: Error) => e.message === `the config's chrome_args hold --${name}, which would take the blanket Chrome past its address proxy`, JSON.stringify(bad));
      assert.deepEqual(events, [], `no proxy and no Chrome for ${JSON.stringify(bad)}`);
    } finally { w.close(); }
  }
});

// ------------------------------------------------------------------ the second link: known by its launch

test("the blanket host files: the manifest in the blanket profile names agent-browser-host-blanket, which gives the shim link-blanket.sock and the blanket profile", () => {
  const dir = tempDir("ab-blanket-host-");
  try {
    const state = join(dir, "state");
    mkdirSync(state, { mode: 0o700 });
    const p = blanketPaths(state, join(dir, "run", "link.sock"));
    mkdirSync(p.profile, { recursive: true });
    const main = writeHostFiles({ state, profile: join(state, "profile"), socket: join(dir, "run", "link.sock"), node: "/usr/bin/node", bin: "/opt/ab/bin/agent-browser.js" });
    const b = writeHostFiles({ state, profile: p.profile, socket: p.socket, wrapper: p.wrapper, node: "/usr/bin/node", bin: "/opt/ab/bin/agent-browser.js" });
    assert.equal(b.wrapper, join(state, "agent-browser-host-blanket"));
    assert.equal(b.manifest, manifestPath(p.profile));
    assert.notEqual(b.wrapper, main.wrapper);
    const manifest = JSON.parse(readFileSync(b.manifest, "utf8"));
    assert.equal(manifest.path, b.wrapper);
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${RECEIVER_ID}/`]);
    const text = readFileSync(b.wrapper, "utf8");
    assert.ok(text.includes(`${ENV_SOCKET}='${p.socket}'`) && text.includes(`${ENV_PROFILE}='${p.profile}'`), text);
    assert.ok(readFileSync(main.wrapper, "utf8").includes(`${ENV_SOCKET}='${join(dir, "run", "link.sock")}'`), "the main wrapper keeps the main socket");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the blanket link's peer check admits only a shim whose parent is the blanket Chrome on the blanket profile; the main Chrome's shim gets the parent refusal (no receiver claim takes part)", async () => {
  const procs: Record<number, { ppid: number; start: number; state: string; argv: string[] }> = {
    100: { ppid: 1, start: 10, state: "S", argv: ["/opt/chrome", "--user-data-dir=/s/profile"] },
    200: { ppid: 1, start: 20, state: "S", argv: ["/opt/chrome", "--user-data-dir=/s/blanket/profile"] },
    101: { ppid: 100, start: 11, state: "S", argv: ["/usr/bin/node", "bin", "host"] },
    201: { ppid: 200, start: 21, state: "S", argv: ["/usr/bin/node", "bin", "host"] },
  };
  let peerPid = 0;
  const reader = { form: "stat", peer: () => ({ pid: peerPid, uid: 1000, pidfd: null, start: procs[peerPid]?.start ?? null }), proc: (pid: number) => procs[pid] ? { ppid: procs[pid].ppid, start: procs[pid].start, state: procs[pid].state } : null,
    cgroup: () => null, poll: () => 0, fdinfoPid: () => 0, close: () => {} } as any;
  const socket = { _handle: { fd: 7 } } as any;
  const check = (chrome: { pid: number; start: number }, profile: string) => linkPeerCheck({ reader, chrome: () => chrome, profile, cmdline: (pid) => procs[pid]?.argv ?? [], uid: 1000, platform: "linux" });
  const blanketLink = check({ pid: 200, start: 20 }, "/s/blanket/profile"), mainLink = check({ pid: 100, start: 10 }, "/s/profile");
  peerPid = 201;
  assert.deepEqual(await blanketLink(socket), { ok: true, pid: 201 });
  assert.deepEqual(await mainLink(socket), { ok: false, reason: WHY.parent });
  peerPid = 101;
  assert.deepEqual(await mainLink(socket), { ok: true, pid: 101 });
  assert.deepEqual(await blanketLink(socket), { ok: false, reason: WHY.parent });
  // A blanket Chrome of another start time (a reused pid) is not the blanket Chrome.
  peerPid = 201;
  assert.deepEqual(await check({ pid: 200, start: 19 }, "/s/blanket/profile")(socket), { ok: false, reason: WHY.parentStart });
  // The blanket link's check with the main profile's name refuses a Chrome on the blanket profile.
  assert.deepEqual(await check({ pid: 200, start: 20 }, "/s/profile")(socket), { ok: false, reason: WHY.profile });
});

test("the blanket Chrome's stop by use: after the grace time with no open connection of its model it stops, and its folder stays; an open connection is a use", async () => {
  const port = new FakePort(), chrome = new FakeChrome(port), logs: string[] = [];
  let now = 0, conns = 0;
  const part = new BlanketPart({ chrome: chrome as unknown as BlanketChrome, port, model: () => modelOf(port), removeCopy: () => {}, log: (l) => logs.push(l), clock: () => now,
    sleep: async () => { now += 50; await settle(); }, idle: { ms: () => 600_000, use: () => ({ inUse: conns > 0, quietFor }), everyMs: 3_600_000 } });
  let quietFor = Infinity;
  try {
    part.setSessions({ sessions: [sess("bl", true)], remote: [] } as any);
    assert.equal(await part.wake("bl", async () => null), null);
    const start = now;
    conns = 1;
    now = start + 900_000; part.idleCheck();
    assert.ok(chrome.running(), "an open connection is a use");
    conns = 0;
    now += 599_000; part.idleCheck();
    assert.ok(chrome.running(), "not yet");
    now += 2_000; part.idleCheck();
    await settle(); await settle();
    assert.deepEqual(chrome.calls, ["start bl", "stop"], "a stop, not an end: the folder stays");
    assert.equal(part.state(), "stopped");
    assert.ok(logs.some((l) => l.includes("no agent used the blanket Chrome for 10 min")));
    assert.equal(await part.wake("bl", async () => null), null);
    now += 900_000; quietFor = 60_000; part.idleCheck();
    assert.ok(chrome.running(), "a message a minute ago is a use");
    quietFor = 700_000; part.idleCheck();
    await settle(); await settle();
    assert.equal(chrome.running(), false, "no use for the grace time");
  } finally { part.stop(); }
});

test("the box's own names: the host name, and each name of each /etc/hosts line that names it or its FQDN, lowercase, with no trailing dot", () => {
  const dir = tempDir("ab-blanket-hosts-");
  try {
    const hosts = join(dir, "hosts");
    writeFileSync(hosts, "127.0.0.1\tlocalhost\n127.0.1.1\tMyBox.Example.NET. mybox  # the box\n::1 localhost ip6-localhost\n10.0.0.9 other.example.net other\n# 127.0.1.1 old.example.net mybox\n1.2.3.4 bad_name! mybox-alias.example.net mybox\n");
    assert.deepEqual(boxNames({ host: "mybox", hostsFile: hosts }), ["mybox", "mybox-alias.example.net", "mybox.example.net"]);
    assert.deepEqual(boxNames({ host: "MyBox", hostsFile: join(dir, "missing") }), ["mybox"]);
    // A host name of another shape is no name; the lines then name nothing of the box.
    assert.deepEqual(boxNames({ host: "", hostsFile: hosts }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the blanket Chrome's watch: a blanket link that stays down 60 s while the Chrome runs stops it (fail closed), and its folder stays", async () => {
  const port = new FakePort(), chrome = new FakeChrome(port), logs: string[] = [];
  let now = 0;
  const part = new BlanketPart({ chrome: chrome as unknown as BlanketChrome, port, model: () => modelOf(port), removeCopy: () => {}, log: (l) => logs.push(l), clock: () => now,
    sleep: async () => { now += 50; await settle(); }, idle: { ms: () => 3_600_000, use: () => ({ inUse: true, quietFor: 0 }), everyMs: 3_600_000 } });
  try {
    part.setSessions({ sessions: [sess("bl", true)], remote: [] } as any);
    assert.equal(await part.wake("bl", async () => null), null);
    port.drop();
    now += 30_000; part.idleCheck();
    assert.ok(chrome.running());
    // The link comes back: the watch starts again from zero.
    port.hello(["scopes", "bridge", "blanket"]);
    now += 45_000; part.idleCheck();
    port.drop();
    now += 59_000; part.idleCheck();
    assert.ok(chrome.running(), "not yet: the link was up 59 s ago");
    now += 2_000; part.idleCheck();
    await settle(); await settle();
    assert.deepEqual(chrome.calls, ["start bl", "stop"]);
    assert.ok(logs.some((l) => l.includes("has not been linked for 60 s")));
  } finally { part.stop(); }
});

test("an answer to the blanket set_scopes with refused items: no confirm, the start fails with its cause, the Chrome stops; the log names the count, never a host", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("bl", true)]);
    r.bport.refusedCount = 1;
    const why = BLANKET_TEXT.refused(1);
    assert.equal(await r.part.wake("bl", r.unit), useFailed(why));
    assert.equal(r.part.ready("bl"), false);
    assert.deepEqual(r.bport.lines, [], "no line to the blanket model");
    assert.deepEqual(r.chrome.calls, ["start bl", "stop"]);
    const st = (await r.req("status")).data;
    assert.equal(st.sessions[0].blanket_state, "failed");
    assert.ok(st.operator_text.includes(BLANKET_TEXT.failed("bl", why)), st.operator_text);
    const line = r.logs.find((l) => l.includes("refused 1 item(s)"))!;
    assert.ok(line && !line.includes("mybox") && !line.includes("example"), line);
  } finally { r.done(); }
});

test("the box's names follow C4's limits of exclude: a name that breaks a rule is dropped, at most 8 names, at most 512 characters in all", () => {
  const dir = tempDir("ab-blanket-hosts-");
  try {
    const hosts = join(dir, "hosts");
    const many = Array.from({ length: 12 }, (_, i) => `a${i}.mybox.example.net`);
    writeFileSync(hosts, `127.0.1.1 mybox.example.net mybox ${many.join(" ")} -bad.example.net bad-.example.net ${"x".repeat(64)}.example.net 10.0.0.1\n`);
    const names = boxNames({ host: "mybox", hostsFile: hosts });
    assert.equal(names.length, 8);
    assert.ok(names.includes("mybox") && names.includes("mybox.example.net"), "the host name and its FQDN come first");
    for (const n of names) assert.ok(!/^-|-$|^[0-9.]+$/.test(n) && n.split(".").every((l) => l.length <= 63), n);
    const longs = Array.from({ length: 4 }, (_, i) => `mybox.${"a".repeat(60)}.${"b".repeat(60)}.c${i}`);
    writeFileSync(hosts, `127.0.1.1 mybox ${longs.join(" ")}\n`);
    const kept = boxNames({ host: "mybox", hostsFile: hosts });
    assert.ok(kept.join("").length <= 512 && kept.length < 5, `${kept.length} names, ${kept.join("").length} characters`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the main Chrome's link never gets a blanket-shaped object: its set_scopes keeps operator \"*\", so no scope of it applies \"*\" (the pin's review)", async () => {
  const r = rig();
  try {
    r.main.hello(["scopes", "bridge"]);
    // The blanket session alone, with another session, after that session's end, after the blanket's end, and a session
    // whose repo has no list file.
    await r.setSessions([sess("bl", true)]);
    await r.setSessions([sess("w"), sess("bl", true)]);
    await r.req("session_ended", { scope: "w" });
    await r.setSessions([sess("bl", true), { ...sess("nolist"), repo: "other/repo" }]);
    await settle();
    const whileBlanket = r.main.pushes().length;
    await r.req("session_ended", { scope: "bl" });
    await settle();
    const bodies = r.main.pushes();
    assert.ok(bodies.length >= 3, `${bodies.length} objects`);
    for (const b of bodies) {
      assert.equal(b.operator, "*", JSON.stringify(b));
      const set = parseScopes(b, { namedOnly: true });
      for (const s of Object.keys(b.scopes)) assert.notEqual(set.listOf(s), PUBLIC, `${s} in ${JSON.stringify(b)}`);
      assert.ok(!Object.values(b.scopes).includes("*"), JSON.stringify(b));
    }
    // The blanket scope is in no object of the main link while it has the blanket Chrome.
    assert.ok(bodies.slice(0, whileBlanket).every((b) => !Object.hasOwn(b.scopes, "bl")));
  } finally { r.done(); }
});

// ------------------------------------------------------------------ the review of 4c8439a (board ab-4wh.3, the fix round)

test("I1: two live sessions with one launch name, only the second with blanket: neither gets the blanket Chrome or \"*\"; status says why; the roots are the blanket item's own", async () => {
  const r = rig();
  try {
    r.main.hello(["scopes", "bridge"]);
    await r.setSessions([sess("x", undefined, [[301, 9000]]), sess("x", true, [[302, 9100]])]);
    assert.equal(r.part.holder(), null, "a shared launch name gets no blanket Chrome");
    assert.equal(await r.part.wake("x", r.unit), null);
    assert.deepEqual(r.chrome.calls, [], "no blanket Chrome starts");
    assert.deepEqual(r.bport.pushes(), [], "no \"*\" goes");
    const st = (await r.req("status")).data;
    assert.ok(st.operator_text.includes(SHARED_BLANKET_TEXT("x")), st.operator_text);
    assert.ok(st.operator_text.includes(SHARED_ERROR.replace("{scope}", "x").replace(/^t/, "T")), st.operator_text);
    // A launch name of one session: the holder's roots are the blanket item's own.
    await r.setSessions([sess("w", undefined, [[401, 1]]), sess("bl", true, [[402, 2]])]);
    assert.deepEqual(r.part.rootsOf("bl"), [{ pid: 402, start: 2 }]);
    assert.deepEqual(r.part.rootsOf("w"), []);
  } finally { r.done(); }
});

test("M1: a switch-on during the session keeps the list copy that agentwatch's CLI wrote ({\"allow\":[\"*\"]}); the folder goes only at the scope's end", async () => {
  const r = rig();
  try {
    r.main.hello(["scopes", "bridge"]);
    await r.setSessions([sess("w")]);
    await settle();
    assert.deepEqual(r.copyOf("w"), { allow: ["example.com"] }, "the service's copy while w is a normal scope");
    // agentwatch's CLI writes "*" before the set_sessions with the switch on.
    writeFileSync(join(r.state, "session-lists", "w", "allowlist.json"), JSON.stringify({ allow: ["*"] }));
    await r.setSessions([sess("w", true)]);
    await settle();
    assert.equal(r.part.holder(), "w");
    assert.deepEqual(r.copyOf("w"), { allow: ["*"] }, "the CLI's copy stays");
    await r.req("list_set", { list: "a.b", add: ["example.org"], remove: [] });
    assert.deepEqual(r.copyOf("w"), { allow: ["*"] }, "a list change does not touch it either");
    await r.req("session_ended", { scope: "w" });
    await settle();
    assert.equal(r.copyOf("w"), null, "its folder goes at the scope's end");
  } finally { r.done(); }
});

test("M4: an end during a start stops the Chrome that the start made, and a new holder's wake starts its own Chrome (no old start's promise)", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("a", true)]);
    let open!: () => void;
    r.chrome.gate = new Promise<void>((res) => { open = res; });
    const pa = r.part.wake("a", r.unit);
    await settle(); await settle();
    assert.deepEqual(r.chrome.calls, ["start a"], "the start waits (its sweep of leftovers)");
    // The scope ends while its start waits: the end runs after the start, so it stops what the start made.
    await r.req("session_ended", { scope: "a" });
    open();
    r.chrome.gate = null;
    assert.equal(await pa, null);
    await settle(); await settle();
    assert.deepEqual(r.chrome.calls, ["start a", "end"]);
    assert.equal(r.chrome.running(), false, "no Chrome of an ended scope runs");
    // A start of A that waits on the unit, then B gets the blanket approval: B's wake starts B's own Chrome.
    await r.setSessions([sess("a", true)]);
    let unitOpen!: () => void;
    const slowUnit = () => new Promise<string | null>((res) => { unitOpen = () => res(null); });
    const pa2 = r.part.wake("a", slowUnit);
    await settle();
    await r.setSessions([sess("b", true)]);
    const pb = r.part.wake("b", r.unit);
    unitOpen();
    assert.equal(await pa2, null);
    assert.equal(await pb, null, "B is ready");
    assert.ok(r.chrome.calls.includes("start b"), r.chrome.calls.join(" "));
    assert.ok(!r.chrome.calls.slice(2).includes("start a"), "A's start stopped at its check: A no longer holds it");
    assert.ok(r.part.ready("b"));
  } finally { r.done(); }
});

test("M6: the service's own stop ends the blanket Chrome and deletes its folder (the part's shutdown, after every act of its queue)", async () => {
  const r = rig();
  try {
    await r.setSessions([sess("bl", true)]);
    assert.equal(await r.part.wake("bl", r.unit), null);
    await r.part.shutdown();
    assert.deepEqual(r.chrome.calls, ["start bl", "end"]);
    assert.equal(await r.part.wake("bl", r.unit), null);
    assert.deepEqual(r.chrome.calls, ["start bl", "end"], "no start after the service's stop");
  } finally { r.done(); }
});

test("M6: `service stop --all` stops the blanket Chrome too and deletes <state>/blanket (C12: the folder goes at the daemon's stop)", async () => {
  const w = new World();
  try {
    // A state folder of the service: it holds the unit's record (N2, board ab-4wh.7).
    writeJsonDurable(w.paths.unitFile, { wanted: false });
    const paths = blanketPaths(w.paths.state, "/run/ab/link.sock");
    mkdirSync(join(paths.profile, "Default"), { recursive: true });
    writeFileSync(join(paths.profile, "Default", "Cookies"), "the session's cookies");
    const blanket = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${paths.profile}`] });
    const child = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${paths.profile}`], ppid: blanket.pid, pgrp: blanket.pid });
    const other = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${join(w.dir, "elsewhere")}`] });
    const stopped = await stopAll({ paths: w.paths, procs: w.procs, kill: (p, s) => w.kill(p, s), clock: () => w.now, sleep: (ms) => w.sleep(ms) });
    assert.deepEqual(stopped, [["Chrome", blanket.pid]]);
    assert.ok(!w.alive(blanket.pid) && !w.alive(child.pid));
    assert.ok(w.alive(other.pid), "a Chrome on another profile is never signalled");
    assert.ok(!existsSync(paths.root), "the blanket folder is deleted");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ board ab-4wh.7, N2: `service stop --all` and the blanket folder

const stopDeps = (w: World, logs: string[]) => ({ paths: w.paths, procs: w.procs, kill: (p: number, s: NodeJS.Signals) => w.kill(p, s), clock: () => w.now, sleep: (ms: number) => w.sleep(ms), log: (l: string) => logs.push(l) });

test("N2: `service stop --all` with a wrong --state-folder deletes nothing: a folder with no unit record, a file, a link to a folder with no record; the log says why", async () => {
  const w = new World();
  try {
    // A folder that is no state folder of the service (say, a home folder) with a folder named blanket of its own.
    const paths = blanketPaths(w.paths.state, "/run/ab/link.sock");
    mkdirSync(join(paths.profile, "Default"), { recursive: true });
    writeFileSync(join(paths.root, "notes.txt"), "the operator's own file");
    const logs: string[] = [];
    const blanketChrome = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${paths.profile}`] });
    assert.deepEqual(await stopAll(stopDeps(w, logs)), [["Chrome", blanketChrome.pid]], "the Chrome on the profile still stops");
    assert.ok(existsSync(join(paths.root, "notes.txt")), "nothing is deleted");
    assert.deepEqual(logs, ["service stop --all: the state folder is no state folder of the agent browser (it holds no record of the Chrome unit, unit.json (ENOENT)), so its blanket folder is not deleted"]);
    // A unit.json that is no file.
    mkdirSync(w.paths.unitFile);
    logs.length = 0;
    await stopAll(stopDeps(w, logs));
    assert.ok(existsSync(join(paths.root, "notes.txt")));
    assert.deepEqual(logs, ["service stop --all: the state folder is no state folder of the agent browser (its unit.json is not a file), so its blanket folder is not deleted"]);
    // Through a link: the real folder is checked, and it holds no record either.
    rmSync(w.paths.unitFile, { recursive: true });
    const link = join(w.dir, "state-link");
    symlinkSync(w.paths.state, link);
    logs.length = 0;
    await stopAll({ ...stopDeps(w, logs), paths: { ...w.paths, state: link } });
    assert.ok(existsSync(join(paths.root, "notes.txt")));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /no state folder of the agent browser/);
    // The check itself: a folder of another user, a file, a folder that is not there.
    writeJsonDurable(w.paths.unitFile, { wanted: false });
    assert.equal(stateFolderRefusal(w.paths.state, w.uid), null, "a state folder of this user with its record");
    assert.equal(stateFolderRefusal(w.paths.state, w.uid + 1), "it is not a folder of this user");
    assert.equal(stateFolderRefusal(w.paths.unitFile, w.uid), "it is not a folder");
    assert.equal(stateFolderRefusal(link, w.uid), "it is not a folder", "a link is no state folder (the caller gives the real path)");
    assert.equal(stateFolderRefusal(join(w.dir, "nothing"), w.uid), "it cannot be read (ENOENT)");
    // With the record, the same call deletes the folder.
    logs.length = 0;
    await stopAll(stopDeps(w, logs));
    assert.ok(!existsSync(paths.root), "a state folder of the service: the blanket folder goes");
    assert.deepEqual(logs, []);
  } finally { w.close(); }
});

test("N2: a link at <state>/blanket (or at its profile) is refused, not followed: no Chrome on the link's target or on the link's path gets a signal, and only the link itself goes", async () => {
  for (const at of ["blanket", "profile"] as const) {
    const w = new World();
    try {
      writeJsonDurable(w.paths.unitFile, { wanted: false });
      const paths = blanketPaths(w.paths.state, "/run/ab/link.sock");
      // The link's target: another folder with a profile of its own and a file.
      const target = join(w.dir, "elsewhere");
      mkdirSync(join(target, "profile", "Default"), { recursive: true });
      writeFileSync(join(target, "profile", "Default", "Cookies"), "another program's cookies");
      if (at === "blanket") symlinkSync(target, paths.root);
      else { mkdirSync(paths.root); symlinkSync(join(target, "profile"), paths.profile); }
      const onTarget = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${join(target, "profile")}`] });
      const onLinkPath = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${paths.profile}`] });
      const main = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`] });
      const logs: string[] = [];
      const stopped = await stopAll(stopDeps(w, logs));
      assert.deepEqual(stopped, [["Chrome", main.pid]], `${at}: only the main Chrome stops`);
      assert.ok(w.alive(onTarget.pid) && w.alive(onLinkPath.pid), `${at}: no signal for the link`);
      assert.deepEqual(w.signals.filter(([p]) => p !== main.pid), [], `${at}: no signal to another pid`);
      assert.ok(logs.includes("service stop --all: the blanket folder or its profile is a link or a file, not a folder: no Chrome on it is signalled"), logs.join("\n"));
      assert.ok(!existsSync(paths.root) && (() => { try { lstatSync(paths.root); return false; } catch { return true; } })(), `${at}: the link (or the folder that holds it) goes`);
      assert.ok(existsSync(join(target, "profile", "Default", "Cookies")), `${at}: the link's target stays with its files`);
    } finally { w.close(); }
  }
});

// ------------------------------------------------------------------ the unit's Xvfb alone (board ab-4wh.8)

test("ab-4wh.8: a blanket use that comes first (no main Chrome ever started, after an install or an update): the start of Xvfb alone installs Google Chrome, stages the agent package and writes the copy's external extensions file, skips a version whose move failed, writes a new X auth file at the config's size, and the blanket Chrome runs that copy; the main Chrome's later start reuses that Xvfb", async () => {
  const unitOn = (w: World, tools: FakeTools, refused: ReadonlySet<string> = new Set()) => {
    const prepared: string[] = [];
    let blanketOn = false;
    const u = new ChromeUnit(w.deps(tools, { displays: { first: 173, last: 175 }, xvfbUser: () => blanketOn, refused: () => refused,
      prepare: { run: (copy) => { prepared.push(copy.version); return "0.3.17"; }, lastFile: () => null } }));
    u.config = { ...DEFAULT_CONFIG, displaySize: "1024x768" };
    return { u, prepared, on: () => { blanketOn = true; } };
  };
  const paths = (w: World) => blanketPaths(w.paths.state, "/run/ab/link.sock");
  // After the service's install: no copy in the tools folder.
  let w = new World();
  try {
    const tools = new FakeTools();
    tools.autoInstall = true;
    const { u, prepared, on } = unitOn(w, tools);
    await u.startForBlanket();
    assert.deepEqual(tools.calls, ["ensure latest"], "the install of a start");
    assert.deepEqual(prepared, ["158.0.7100.1-1"], "the agent package: its CRX staged and the copy's external extensions file written");
    const xvfb = w.named("Xvfb");
    assert.equal(xvfb.length, 1);
    assert.deepEqual(xvfb[0].argv.slice(1), [":173", "-nolisten", "tcp", "-auth", w.paths.xauth, "-screen", "0", "1024x768x24"]);
    assert.equal(statSync(w.paths.xauth).mode & 0o777, 0o600, "a new X auth file");
    assert.deepEqual(w.named("chrome"), [], "no main Chrome");
    assert.deepEqual([u.running(), u.chromeFacts(), u.chromePid()], [false, null, null]);
    const rec = JSON.parse(readFileSync(w.paths.unitFile, "utf8"));
    assert.deepEqual([rec.wanted, rec.xvfb_pid, rec.chrome_pid, rec.display], [false, xvfb[0].pid, null, 173]);
    on();
    const p = paths(w), launch = u.blanketLaunch(p.profile, p.home, [])!;
    assert.ok(launch, "the blanket Chrome's start");
    assert.deepEqual([launch.argv[0], launch.google, launch.version], [tools.copy("158.0.7100.1-1").binary, true, "158.0.7100.1-1"]);
    assert.ok(launch.argv.includes("--window-size=1024,768") && launch.argv.includes(`--user-data-dir=${p.profile}`));
    assert.deepEqual([launch.env.DISPLAY, launch.env.XAUTHORITY, launch.env.CHROME_VERSION_EXTRA], [":173", w.paths.xauth, "stable"]);
    assert.ok(u.xDisplay(), "the display for the paste (one clipboard) while the blanket Chrome runs on it");
    // The main Chrome's later start: the same Xvfb, the same copy.
    await u.start();
    assert.deepEqual(w.named("Xvfb").map((x) => x.pid), [xvfb[0].pid], "the same Xvfb");
    assert.equal(w.named("chrome").at(-1)!.argv[0], tools.copy("158.0.7100.1-1").binary);
    assert.equal(w.named("chrome").at(-1)!.env!.DISPLAY, ":173");
  } finally { w.close(); }
  // After an update whose move failed: the newest copy that did not fail.
  w = new World();
  try {
    const tools = new FakeTools();
    tools.versions = ["157.0.7000.1-1", "158.0.7100.1-1"];
    const { u, prepared, on } = unitOn(w, tools, new Set(["158.0.7100.1-1"]));
    await u.startForBlanket();
    assert.deepEqual([tools.calls, prepared], [[], ["157.0.7000.1-1"]]);
    on();
    assert.equal(u.blanketLaunch(paths(w).profile, paths(w).home, [])!.argv[0], tools.copy("157.0.7000.1-1").binary);
  } finally { w.close(); }
  // Fail closed with a plain reason, and no Xvfb: a system with no Google Chrome, a package that cannot be written, an
  // install that runs longer than a start waits.
  const fails: [string, (tools: FakeTools) => void, (() => never) | null, string][] = [
    ["no Google Chrome for this system", (t) => { t.why = "Google Chrome has no build for this system"; }, null, chromeFailed("Google Chrome has no build for this system")],
    ["the agent package", (t) => { t.versions = ["158.0.7100.1-1"]; }, () => { throw Object.assign(new Error("no"), { code: "EACCES" }); }, chromeFailed("EACCES")],
    ["an install that runs on", () => {}, null, CHROME_INSTALLING],
  ];
  for (const [what, set, run, text] of fails) {
    w = new World();
    try {
      const tools = new FakeTools();
      set(tools);
      const u = new ChromeUnit(w.deps(tools, { displays: { first: 173, last: 175 }, xvfbUser: () => false, ...(run ? { prepare: { run, lastFile: () => null } } : {}) }));
      u.config = { ...DEFAULT_CONFIG };
      await assert.rejects(u.startForBlanket(), (e: Error) => e.message === text, what);
      assert.deepEqual([w.named("Xvfb"), w.named("chrome")], [[], []], `${what}: no Xvfb and no Chrome`);
      const p = paths(w);
      assert.equal(u.blanketLaunch(p.profile, p.home, []), null, `${what}: no blanket Chrome`);
    } finally { w.close(); }
  }
});

test("ab-4wh.8: a restart of the service while the unit's Xvfb runs alone for the blanket Chrome: the new service's sweep stops the blanket Chrome and its adopt() stops that Xvfb (its record wants no Chrome), as today", async () => {
  const w = new World();
  try {
    const paths = blanketPaths(w.paths.state, "/run/ab/link.sock");
    const mk = (u: ChromeUnit) => new BlanketChrome({
      paths, procs: w.procs, log: (l) => w.logs.push(l), launch: (extra) => u.blanketLaunch(paths.profile, paths.home, extra), proxy: new FakeProxy([]), watchMs: 5,
      hostFiles: () => {}, spawn: (a, e) => w.spawn(a, e), kill: (pid, sig) => w.kill(pid, sig), clock: () => w.now, sleep: (ms) => w.sleep(ms), release: () => u.releaseXvfb(),
    });
    let c1: BlanketChrome | null = null;
    const u1 = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, xvfbUser: () => c1?.running() ?? false }));
    u1.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    c1 = mk(u1);
    await u1.startForBlanket();
    await c1.start("bl");
    const xvfb = w.named("Xvfb"), blanket = w.named("chromium");
    assert.deepEqual([xvfb.length, blanket.length, u1.running()], [1, 1, false], "Xvfb and the blanket Chrome, no main Chrome");
    assert.ok(blanket[0].argv.includes(`--user-data-dir=${paths.profile}`));
    // The new service, in service.ts's order: the blanket sweep, then the unit part's begin with adopt().
    const u2 = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 } }));
    await mk(u2).sweep();
    assert.ok(!w.alive(blanket[0].pid), "the sweep stopped the blanket Chrome");
    assert.ok(w.alive(xvfb[0].pid));
    const a = u2.adopt();
    assert.deepEqual([a.adopted, a.wanted], [false, false], "nothing adopted");
    assert.ok(w.signals.some(([pid, sig]) => Math.abs(pid) === xvfb[0].pid && sig === "SIGTERM"), "SIGTERM to the Xvfb");
    assert.ok(!w.alive(xvfb[0].pid), "adopt() stopped the Xvfb");
    assert.deepEqual([u2.running(), w.named("Xvfb").length, w.named("chromium").length], [false, 0, 0]);
  } finally { w.close(); }
});

test("ab-4wh.8: the unit keeps Xvfb at a stop by use only while another Chrome uses it, and releaseXvfb stops it only when no Chrome runs on it and no start holds it", async () => {
  const w = new World();
  try {
    let used = false;
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, xvfbUser: () => used }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    await u.start();
    const xvfb = w.named("Xvfb")[0];
    // A stop by use with no other Chrome: Xvfb stops (today's stop).
    await u.stop({ keepXvfb: true });
    assert.ok(!w.alive(xvfb.pid));
    await u.start();
    const x2 = w.named("Xvfb")[0], main = w.named("chromium")[0];
    used = true;
    // The daemon's stop: Xvfb stops also while another Chrome uses it.
    await u.stop();
    assert.ok(!w.alive(x2.pid) && !w.alive(main.pid));
    await u.start();
    const x3 = w.named("Xvfb")[0], main3 = w.named("chromium")[0];
    await u.stop({ keepXvfb: true });
    assert.ok(!w.alive(main3.pid) && w.alive(x3.pid), "the stop by use keeps Xvfb for the other Chrome");
    assert.equal(await u.releaseXvfb(), false, "still used");
    assert.ok(u.xDisplay(), "its display while the other Chrome uses it");
    used = false;
    assert.equal(u.xDisplay(), null, "no display with no Chrome on it");
    assert.equal(await u.releaseXvfb(), true);
    assert.ok(!w.alive(x3.pid), "released");
    assert.equal(await u.releaseXvfb(), false, "nothing left");
    // A main Chrome that runs, or one that the unit wants, keeps its Xvfb.
    await u.start();
    const x4 = w.named("Xvfb")[0];
    assert.equal(await u.releaseXvfb(), false);
    assert.ok(w.alive(x4.pid));
  } finally { w.close(); }
});

test("ab-4wh.8 I1 and M3: no blanket launch from an old plan while a stop of the main Chrome runs (a main Chrome that ignores SIGTERM) or after a crash of the main Chrome, until the next start for the blanket Chrome; after that crash an Xvfb with no Chrome stops, and the supervisor's start starts a new one", async () => {
  const w = new World();
  try {
    let used = true;
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, xvfbUser: () => used }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    const p = blanketPaths(w.paths.state, "/run/ab/link.sock");
    const launch = () => u.blanketLaunch(p.profile, p.home, []);
    // A blanket use, then a main use (its Chrome ignores SIGTERM): the main Chrome's binary serves.
    await u.startForBlanket();
    assert.ok(launch(), "the plan of Xvfb alone");
    w.stubborn.add("chromium");
    await u.start();
    assert.ok(launch() && u.running());
    // The daemon's stop (the fail-closed watch's and a move's stop are the same unit stop): no launch while it runs.
    const stopping = u.stop();
    await new Promise((r) => setImmediate(r));
    assert.equal(u.running(), false);
    assert.ok(w.named("Xvfb").length === 1 && w.named("chromium").length === 1, "the stop still waits for the main Chrome");
    assert.equal(launch(), null, "no blanket launch on an Xvfb that the stop ends next");
    await stopping;
    assert.deepEqual([w.named("Xvfb").length, w.named("chromium").length, launch()], [0, 0, null]);
    w.stubborn.delete("chromium");
    // A blanket use, a main use, then a crash of the main Chrome (the unit still wants it; Xvfb runs on).
    await u.startForBlanket();
    await u.start();
    const main = w.named("chromium")[0], xvfb = w.named("Xvfb")[0];
    w.end(main.pid);
    assert.ok(u.wanted && !u.running() && w.alive(xvfb.pid));
    assert.equal(launch(), null, "the plan ended with the main Chrome's start");
    await u.startForBlanket();
    assert.ok(launch(), "a new plan of Xvfb alone");
    assert.deepEqual(w.named("Xvfb").map((x) => x.pid), [xvfb.pid], "the same Xvfb");
    // M3: the blanket Chrome ends: the Xvfb with no Chrome stops at once, also while the unit wants the crashed Chrome.
    used = false;
    assert.equal(await u.releaseXvfb(), true);
    assert.ok(!w.alive(xvfb.pid));
    // The supervisor's start starts the wanted Chrome again on a new Xvfb.
    const events: string[] = [];
    await u.superviseOnce((e) => events.push(e.kind));
    assert.ok(u.running(), "the supervisor's start");
    assert.deepEqual(events, ["gone", "ready"]);
    assert.equal(w.named("Xvfb").length, 1);
    assert.notEqual(w.named("Xvfb")[0].pid, xvfb.pid);
  } finally { w.close(); }
});

test("ab-4wh.8 (the re-check's M3(a)): on Linux a crash of the wanted main Chrome keeps its Xvfb when no blanket Chrome used that Xvfb alone (no blanket part, or a blanket part that never used it): the supervisor starts Chrome again on the same Xvfb, as before; a blanket Chrome that runs on after the crash and then ends lets it stop", async () => {
  for (const xvfbUser of [undefined, () => false]) {
    const w = new World();
    try {
      const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, ...(xvfbUser ? { xvfbUser } : {}) }));
      u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
      await u.start();
      const main = w.named("chromium")[0], xvfb = w.named("Xvfb")[0];
      w.end(main.pid);
      assert.ok(u.wanted && !u.running() && w.alive(xvfb.pid));
      assert.equal(u.idleXvfb(), false, "no idle Xvfb after a crash of a wanted Chrome");
      assert.equal(await u.releaseXvfb(), false);
      assert.ok(w.alive(xvfb.pid), "Xvfb stays for the supervisor's start");
      const events: string[] = [];
      await u.superviseOnce((e) => events.push(e.kind));
      assert.ok(u.running(), "the supervisor's start");
      assert.deepEqual(w.named("Xvfb").map((x) => x.pid), [xvfb.pid], "the same Xvfb, as before");
    } finally { w.close(); }
  }
  // A blanket Chrome that ran with the main Chrome and runs on after its crash: when it ends, the Xvfb with no Chrome
  // stops at the next check (C12, the blanket profile, item 10), and the supervisor's start starts a new one.
  const w = new World();
  try {
    let used = true;
    const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, xvfbUser: () => used }));
    u.config = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
    await u.start();
    const main = w.named("chromium")[0], xvfb = w.named("Xvfb")[0];
    w.end(main.pid);
    assert.equal(await u.releaseXvfb(), false, "the blanket Chrome still uses it");
    used = false;
    assert.equal(await u.releaseXvfb(), true);
    assert.ok(!w.alive(xvfb.pid));
  } finally { w.close(); }
});
