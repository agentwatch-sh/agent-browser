// The moves that wait for a moment with no client connection (C12, `uses`, its item `cdp`): `update`'s move after the
// idle hour, and on the Mac the start of the agent Chrome at a newer version. The service gives both the agent door's
// `clients()` (service.ts: the unit part's activity); the MCP's own ticket connection is no client there, so an idle MCP
// session never holds them back, and an agent's connection of the agent door still does. The agent door here is the
// service's own (openAgentDoor) with the fake receiver of test/fake-bridge.ts behind it; the MCP session runs in the
// scope's real worker thread; the units run on the fake world of test/fake-unit-world.ts. No Chrome, Xvfb or display.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { rmSync } from "node:fs";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import { PeerGate, type PeerReader } from "../src/relay/peer.ts";
import { openAgentDoor } from "../src/service/agent-door.ts";
import { readAllowList } from "../src/service/mcp/allow-list.ts";
import { Tickets } from "../src/service/mcp/ticket.ts";
import { McpTransport } from "../src/service/mcp/transport.ts";
import type { MacStart } from "../src/service/unit/mac-chrome.ts";
import { Owner } from "../src/service/unit/owner.ts";
import { UnitPart } from "../src/service/unit/part.ts";
import { ChromeUnit, DEFAULT_CONFIG } from "../src/service/unit/unit.ts";
import { ChromeMover, ChromeUpdater, MOVE_QUIET_MS, moveActivity, type Activity } from "../src/service/unit/updates.ts";
import { FakeReceiver, raw, transportOf, until } from "./fake-bridge.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const H = 3_600_000;
const APP = "/Applications/Google Chrome.app";
/** An agent's process, a root of the scope web-1: the walk admits its connection. */
const AGENT_PID = process.pid + 100_000;
const LINE = { t: "allowlist", lists: { a: ["a.example"] }, scopes: { "web-1": "a" }, default: null, roots: { "web-1": [{ pid: AGENT_PID, start: 77 }] } };
const INIT = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "0" } } };

/** A peer reader whose peer is `who.pid` when a connection comes: this process (the service's own) or the agent's. */
function readerOf(who: { pid: number }): PeerReader {
  return {
    form: "stat", peer: () => ({ pid: who.pid, uid: 1001, pidfd: null, start: 77 }),
    proc: (p) => (p === process.pid || p === AGENT_PID ? { ppid: 1, start: 77, state: "S" } : null),
    cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
  };
}

async function post(url: string, body: unknown, sid?: string): Promise<{ sid: string | null; body: any; text: string }> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { sid: r.headers.get("mcp-session-id"), body: parsed, text };
}

type Door = Awaited<ReturnType<typeof openAgentDoor>>;
/**
 * The service's agent door with an MCP session of web-1 that used the browser once and is idle now (its ticket
 * connection stays open), and `agent()`, which opens an agent's connection of the agent door (the walk admits it).
 */
async function withIdleMcp(f: (x: { door: Door; agent: () => Promise<{ close(): Promise<void> }> }) => Promise<void>): Promise<void> {
  const dir = tempDir("ab-move-clients-");
  const who = { pid: process.pid };
  const tickets = new Tickets();
  const fake = new FakeReceiver();
  const door = await openAgentDoor({ address: join(dir, "agent.sock"), gate: new PeerGate({ reader: readerOf(who), uid: 1001 }), log: () => {}, tickets, bridge: transportOf(fake) });
  const t = new McpTransport({ list: readAllowList(), stateFolder: join(dir, "state"), ticketUrl: (scope) => `${door.url(scope)}?ticket=${tickets.mint(scope)}`, log: () => {} });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => { void t.request(req, res, "web-1", undefined, "local"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp/web-1`;
  try {
    fake.line({ t: "link", up: true, version: "0.3.1" });
    fake.line(LINE);
    await until(() => door.relay.model.notReady() === null && door.relay.model.named("web-1"), "the agent door to be ready", 10_000);
    const sid = (await post(url, INIT)).sid!;
    await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, sid);
    const tabs = await post(url, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "browser_tabs", arguments: { action: "list" } } }, sid);
    assert.ok(tabs.body?.result, tabs.text.slice(0, 300));
    await until(() => door.relay.model.connectionCount === 1, "the MCP's ticket connection at the agent door", 20_000);
    const agent = async () => {
      who.pid = AGENT_PID;
      try {
        const c = await raw(door.url("web-1"));
        assert.ok(c.ws, `the walk admits the agent's connection: ${c.status} ${c.body}`);
        await until(() => door.relay.model.connectionCount === 2, "the agent's connection in the model", 10_000);
        return { close: async () => { c.ws!.close(); await c.closed; await until(() => door.relay.model.connectionCount === 1, "the agent's connection gone", 10_000); } };
      } finally { who.pid = process.pid; }
    };
    await f({ door, agent });
    assert.equal(door.relay.model.connectionCount, 1, "the idle MCP session's connection stayed open");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await t.stop();
    await door.stop();
    fake.input.end();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the agent door's clients: an idle MCP session's own ticket connection is no client; an agent's connection is one", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door, agent }) => {
    assert.equal(door.clients(), 0, "the MCP's own connection, open and idle, is no client");
    const a = await agent();
    assert.equal(door.clients(), 1, "an agent's connection of the agent door is a client");
    await a.close();
    assert.equal(door.clients(), 0);
  });
});

test("update's move after the idle hour runs while an idle MCP session's connection is open and no other client is; an agent's connection still holds it back", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door, agent }) => {
    const w = new World();
    try {
      const tools = new FakeTools();
      tools.versions = ["157.0.7000.1-1"];
      for (const v of ["157.0.7000.1-1", "158.0.7100.1-1"]) w.programs[tools.copy(v).binary] = tools.copy(v).binary;
      const updater = new ChromeUpdater({ tools, file: w.paths.updateFile, wanted: () => true, log: (l) => w.logs.push(l) });
      const unit = new ChromeUnit(w.deps(tools, { displays: { first: 173, last: 175 }, refused: () => updater.refused() }));
      unit.config = DEFAULT_CONFIG;
      await unit.start();
      updater.noteGood("157.0.7000.1-1");
      // The clients as service.ts gives them to the unit part's activity.
      const act: Activity = { inFlight: () => 0, idleFor: () => Infinity, importing: () => false, clients: () => door.clients() > 0, sinceSend: () => Infinity };
      const mover = new ChromeMover({ unit, updater, activity: act, clock: () => w.now, wall: () => 1_762_750_000_000 + w.now, mayAct: async () => true, log: (l) => w.logs.push(l) });
      tools.versions.push("158.0.7100.1-1");
      (updater as any).ready = "158.0.7100.1-1";
      w.now += H;
      const a = await agent();
      mover.tick(true);
      assert.equal(mover.moving, false, "an agent's connection holds the move back");
      assert.equal(mover.updateState(), "pending");
      await a.close();
      mover.tick(true);
      assert.equal(mover.moving, true, "the idle MCP session's connection does not hold the move back");
      while (mover.moving) await new Promise((r) => setImmediate(r));
      assert.equal(unit.chromeFacts()!.version, "158.0.7100.1-1", "the move ran");
    } finally { w.close(); }
  });
});

test("the Mac's start of the agent Chrome at a newer version runs while an idle MCP session's connection is open and no other client is; an agent's connection still holds it back", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door, agent }) => {
    const w = new World();
    try {
      const mac: MacStart = {
        app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: "156.0.8078.80", google: !bin }),
        open: async (_bundle, args) => { w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 }); return 0; },
        guard: async () => ({ finish: async () => {} }),
      };
      const part = new UnitPart({
        paths: w.paths, procs: w.procs, tools: new FakeTools(), owner: new Owner(async () => ({ active: "active", sub: "running", mainPid: process.pid }), () => {}), log: (l) => w.logs.push(l),
        endpoint: () => ({ form: "mac" }), sessionsComplete: () => true,
        // The clients as service.ts gives them to the unit part's activity.
        activity: { clients: () => door.clients() > 0 },
        unit: w.deps(new FakeTools(), { mac }),
        mac: { watcher: { tick: () => {}, stop: () => {} }, versions: () => ({ agent: "156.0.8078.74", operator: "156.0.8078.80" }), disk: () => "156.0.8078.80", everyMs: 0 },
      });
      part.attach(() => {});
      part.onConfig({ enabled: true, chrome_bin: "", chrome_args: [] });
      await part.unit.start();
      const first = part.unit.chromePid();
      const check = () => (part as any).macVersionCheck() as Promise<void>;
      const a = await agent();
      await check();
      assert.equal(part.unit.chromePid(), first, "an agent's connection holds the start back");
      await a.close();
      await check();
      assert.notEqual(part.unit.chromePid(), first, "the idle MCP session's connection does not hold the start back");
      await part.stop();
    } finally { w.close(); }
  });
});

/** The MCP's and the jobs' use as service.ts gives it to both moves: a tool call or a job runs, and the time since the last traffic. */
function toolsOf() {
  const t = { running: false, quietFor: Infinity };
  return { t, tools: { running: () => t.running, quietFor: () => t.quietFor } };
}

test("update's move after the idle hour also waits while a tool call or a job runs, and for the quiet time after it", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door }) => {
    const w = new World();
    try {
      const tools = new FakeTools();
      tools.versions = ["157.0.7000.1-1"];
      for (const v of ["157.0.7000.1-1", "158.0.7100.1-1"]) w.programs[tools.copy(v).binary] = tools.copy(v).binary;
      const updater = new ChromeUpdater({ tools, file: w.paths.updateFile, wanted: () => true, log: (l) => w.logs.push(l) });
      const unit = new ChromeUnit(w.deps(tools, { displays: { first: 173, last: 175 }, refused: () => updater.refused() }));
      unit.config = DEFAULT_CONFIG;
      await unit.start();
      updater.noteGood("157.0.7000.1-1");
      const u = toolsOf();
      const act: Activity = { inFlight: () => 0, idleFor: () => Infinity, importing: () => false, sinceSend: () => Infinity, ...moveActivity({ agentClients: () => door.clients(), tools: u.tools }) };
      const mover = new ChromeMover({ unit, updater, activity: act, clock: () => w.now, wall: () => 1_762_750_000_000 + w.now, mayAct: async () => true, log: (l) => w.logs.push(l) });
      tools.versions.push("158.0.7100.1-1");
      (updater as any).ready = "158.0.7100.1-1";
      w.now += H;
      u.t.running = true; u.t.quietFor = 0;
      mover.tick(true);
      assert.equal(mover.moving, false, "a tool call of the MCP's own connection runs: the move waits");
      u.t.running = false; u.t.quietFor = MOVE_QUIET_MS - 1;
      mover.tick(true);
      assert.equal(mover.moving, false, "the call ended less than the quiet time ago: the move waits");
      u.t.quietFor = MOVE_QUIET_MS;
      mover.tick(true);
      assert.equal(mover.moving, true, "the quiet time passed: the move runs");
      while (mover.moving) await new Promise((r) => setImmediate(r));
      assert.equal(unit.chromeFacts()!.version, "158.0.7100.1-1");
    } finally { w.close(); }
  });
});

test("the Mac's start at a newer version also waits while a tool call or a job runs, and for the quiet time after it", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door }) => {
    const w = new World();
    try {
      const mac: MacStart = {
        app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: "156.0.8078.80", google: !bin }),
        open: async (_bundle, args) => { w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 }); return 0; },
        guard: async () => ({ finish: async () => {} }),
      };
      const u = toolsOf();
      const part = new UnitPart({
        paths: w.paths, procs: w.procs, tools: new FakeTools(), owner: new Owner(async () => ({ active: "active", sub: "running", mainPid: process.pid }), () => {}), log: (l) => w.logs.push(l),
        endpoint: () => ({ form: "mac" }), sessionsComplete: () => true,
        activity: moveActivity({ agentClients: () => door.clients(), tools: u.tools }),
        unit: w.deps(new FakeTools(), { mac }),
        mac: { watcher: { tick: () => {}, stop: () => {} }, versions: () => ({ agent: "156.0.8078.74", operator: "156.0.8078.80" }), disk: () => "156.0.8078.80", everyMs: 0 },
      });
      part.attach(() => {});
      part.onConfig({ enabled: true, chrome_bin: "", chrome_args: [] });
      await part.unit.start();
      const first = part.unit.chromePid();
      const check = () => (part as any).macVersionCheck() as Promise<void>;
      u.t.running = true; u.t.quietFor = 0;
      await check();
      assert.equal(part.unit.chromePid(), first, "a tool call of the MCP's own connection runs: the start waits");
      u.t.running = false; u.t.quietFor = MOVE_QUIET_MS - 1;
      await check();
      assert.equal(part.unit.chromePid(), first, "the call ended less than the quiet time ago: the start waits");
      u.t.quietFor = MOVE_QUIET_MS;
      await check();
      assert.notEqual(part.unit.chromePid(), first, "the quiet time passed: the start runs");
      await part.stop();
    } finally { w.close(); }
  });
});

test("the link's own flag of a client connection is no client for the moves: only an agent's connection is", { timeout: 90_000 }, async () => {
  await withIdleMcp(async ({ door, agent }) => {
    // The link's flag (the model's bridge.attachNew) is on while the MCP's own connection is open: the activity ignores it.
    const link = { inFlight: () => 0, idleFor: () => 5, importing: () => false, sinceSend: () => 7, clients: () => true };
    const a = moveActivity({ agentClients: () => door.clients(), tools: toolsOf().tools, link });
    assert.equal(a.clients!(), false, "the MCP's own connection is open and the link's flag is on: no client");
    assert.equal(a.idleFor!(), 5);
    const c = await agent();
    assert.equal(a.clients!(), true, "an agent's connection is a client");
    await c.close();
  });
});
