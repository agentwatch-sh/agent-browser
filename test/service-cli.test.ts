// `agent-browser service` on the command line (contract C12, "The command" and "The fake service"; board ab-v16.94.2):
// --hello with no service running, the usage errors, the service as a process (its control door fails closed when its
// peer check cannot run), and the fake as a process for agentwatch's hermetic tests. Nothing starts the service by
// default: no install step and no unit file of this repository names it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { raw } from "./fake-bridge.ts";
import { NOT_READY } from "../src/relay/model.ts";
import { closesWithin, DAEMON_HELLO, daemonClient } from "./fake-daemon.ts";
import { FAKE_FEATURES } from "../src/service/fake.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BIN = join(ROOT, "bin/agent-browser.js");
const control = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8"));
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
const runNode = (args: string[], cwd = ROOT) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
  execFile(process.execPath, args, { cwd, timeout: 30_000 }, (e, stdout, stderr) => resolve({ code: e ? (e as any).code ?? 1 : 0, stdout, stderr }));
});
async function until(f: () => boolean, what: string, ms = 15_000): Promise<void> {
  const t0 = Date.now();
  while (!f()) { if (Date.now() - t0 > ms) throw new Error(`no ${what} in ${ms} ms`); await new Promise((r) => setTimeout(r, 20)); }
}

test("service --hello prints the service's hello as one line and exits, with no service running and no node:ffi; --fake --hello prints the fake's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-hello-"));
  try {
    const r = await runNode([BIN, "service", "--hello"], dir);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split("\n").length, 2, "one line");
    const h = JSON.parse(r.stdout);
    assert.deepEqual(Object.keys(h), ["t", "v", "side", "version", "commit", "features"]);
    // Board ab-v16.97.2: the stored sign-ins' feature on Linux; board ab-v16.97.15: on the Mac too.
    // type_secret's mark goes with the stored sign-ins (C12).
    assert.deepEqual([h.t, h.v, h.side, h.version, h.features], ["hello", 1, "service", VERSION, process.platform === "linux" ? ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username", "type_secret"] : process.platform === "darwin" ? ["sign_ins", "sign_ins_paths", "sign_ins_agent", "sign_ins_username"] : []]);
    assert.ok(h.commit === null || /^[0-9a-f]{40}$/.test(h.commit));
    assert.doesNotMatch(r.stderr, /ExperimentalWarning|FFI/);
    assert.deepEqual(readdirSync(dir), [], "no socket, no file");
    const f = await runNode([BIN, "service", "--hello", "--fake"], dir);
    assert.equal(f.code, 0, f.stderr);
    assert.deepEqual(JSON.parse(f.stdout), { ...control.hellos.find((x: any) => x.line.features.includes("fake")).line, version: VERSION });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the usage of service: --agent-door, --lists-folder and --state-folder are required (no default folder of the lists or the state); its flags are its own and no other command takes them; --refuse and --unprotected go with --fake, and --fake with --control-door", async () => {
  for (const [args, what] of [
    [["service"], /--agent-door is required/],
    [["service", "--agent-door", "/x/cdp.sock"], /--lists-folder is required: the folder of the lists/],
    [["service", "--agent-door", "/x/cdp.sock", "--lists-folder", "/x/lists"], /--state-folder is required: the agent browser's state folder/],
    [["service", "--agent-door", "/x/cdp.sock", "--lists-folder", ""], /--lists-folder is empty/],
    [["commands", "--lists-folder", "/x/lists"], /--lists-folder is only for service/],
    [["service", "--agent-door", "/x/cdp.sock", "--bogus"], /Unknown option|bogus/],
    [["service", "--agent-door", "/x/cdp.sock", "--state-dir", "/x"], /--state-dir is not an option of service/],
    [["service", "extra", "--agent-door", "/x/cdp.sock"], /usage: agent-browser service/],
    [["service", "--fake"], /--fake needs --control-door/],
    [["service", "--refuse", "--agent-door", "/x/cdp.sock"], /--refuse goes with --fake/],
    [["service", "--unprotected", "dumpable", "--agent-door", "/x/cdp.sock"], /--unprotected goes with --fake/],
    [["service", "--fake", "--control-door", "/x/c.sock", "--unprotected", "other"], /--unprotected takes dumpable or signal/],
    [["commands", "--agent-door", "/x/cdp.sock"], /--agent-door is only for service/],
    [["relay", "--socket", "/x/cdp.sock", "--fake"], /--fake is only for service/],
  ] as const) {
    const r = await runNode([BIN, ...args]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, what, args.join(" "));
  }
});

test("service --travel goes with --fake only, and --hello --fake --travel lists the features in C12's order: the fake's, triggered_jobs, then travel", async () => {
  const bad = await runNode([BIN, "service", "--travel", "--agent-door", "/x/cdp.sock"]);
  assert.equal(bad.code, 2, bad.stderr);
  assert.match(bad.stderr, /--travel goes with --fake/);
  const hello = await runNode([BIN, "service", "--hello", "--travel"]);
  assert.equal(hello.code, 2, hello.stderr);
  assert.match(hello.stderr, /--travel goes with --fake/);
  const both = await runNode([BIN, "service", "--hello", "--fake", "--travel"]);
  assert.equal(both.code, 0, both.stderr);
  assert.deepEqual(JSON.parse(both.stdout).features, [...FAKE_FEATURES, "travel"]);
  const all = await runNode([BIN, "service", "--hello", "--fake", "--travel", "--triggered-jobs"]);
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(JSON.parse(all.stdout).features, [...FAKE_FEATURES, "triggered_jobs", "travel"]);
});

/** The start of a line of the running service's log: its UTC time on the Mac (board ab-dbm, main.ts stampedLog), none on Linux. */
const STAMP = process.platform === "darwin" ? "\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ " : "";

test("the service as a process with node:ffi off: its peer check cannot run, so the control door refuses each connection with the reason and the agent door answers the 503 of step 3; SIGTERM stops it and removes both sockets", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-svc-"));
  const sock = join(dir, "control.sock"), cdp = join(dir, "cdp.sock");
  // --test (board ab-v16.94.3): the service owns the Chrome unit with no systemd unit, in temp folders only; no Chrome starts.
  const child = spawn(process.execPath, ["--no-experimental-ffi", BIN, "service", "--test", "--test-display", "173", "--agent-door", cdp, "--control-door", sock,
    "--daemon-unit", "agent-browser-test-none.service", "--daemon-command", join(dir, "daemon-command.json"),
    "--lists-folder", join(dir, "config", "browser", "lists"), "--state-folder", join(dir, "state"), "--tools-dir", join(dir, "tools")], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => (err += d));
  try {
    await until(() => err.includes("service: ready"), "the ready line");
    // On the Mac each line of the running service starts with its UTC time (board ab-dbm, main.ts stampedLog); on Linux a
    // line starts with its text (the journal stamps it), so a stamp there fails here (the review of ab-dbm, I1).
    assert.match(err, new RegExp(`^${STAMP}service: the peer check cannot run: node:ffi does not load \\(ERR_UNKNOWN_BUILTIN_MODULE\\)$`, "m"));
    const c = await daemonClient(sock);
    assert.equal(await closesWithin(c), true);
    assert.deepEqual(c.lines, [{ t: "refused", reason: "The control door cannot read the program that connects (node:ffi does not load (ERR_UNKNOWN_BUILTIN_MODULE)), so it admits no connection." }]);
    const r = await raw(`ws+unix://${cdp}:/devtools/browser/web-1`);
    assert.deepEqual([r.status, r.body], [503, NOT_READY.cannotRead]);
    child.kill("SIGTERM");
    const code = await new Promise((r) => child.once("exit", (c) => r(c)));
    assert.equal(code, 0, err);
    assert.equal(existsSync(sock), false);
    assert.equal(existsSync(cdp), false);
    assert.match(err, new RegExp(`^${STAMP}service: stopped$`, "m"));
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

// Board ab-v16.94.35: node:ffi's ExperimentalWarning, which each start of the service printed (the Mac's journal; Linux too).
const FFI_LINE = /ExperimentalWarning: FFI is an experimental feature and might change at any time/;

test("board ab-v16.94.35: with the service's warning filter, node:ffi's ExperimentalWarning prints nothing, and every other warning prints as Node prints it (also the same text as another type)", async () => {
  const mod = JSON.stringify(pathToFileURL(join(ROOT, "src/service/ffi-warning.ts")).href);
  const script = (quiet: boolean) => [
    `const { quietFfiWarning } = await import(${mod});`,
    quiet ? "quietFfiWarning(); quietFfiWarning();" : "",
    `await import("node:ffi");`,
    `process.emitWarning("a test warning", "ExperimentalWarning");`,
    `process.emitWarning("FFI is an experimental feature and might change at any time");`,
  ].join("\n");
  const run = async (quiet: boolean) => {
    const r = await runNode(["--input-type=module", "-e", script(quiet)]);
    assert.equal(r.code, 0, r.stderr);
    return r.stderr.replace(/^\(node:\d+\)/gm, "(node:PID)");
  };
  // With no filter, Node prints node:ffi's warning: the check sees it.
  assert.match(await run(false), FFI_LINE);
  assert.equal(await run(true), [
    "(node:PID) ExperimentalWarning: a test warning",
    "(Use `node --trace-warnings ...` to show where the warning was created)",
    "(node:PID) Warning: FFI is an experimental feature and might change at any time",
    "",
  ].join("\n"));
});

test("board ab-v16.94.35: the service as a process with node:ffi on (it loads it at its start on Linux and on the Mac) prints no ExperimentalWarning of node:ffi", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-svc-"));
  const sock = join(dir, "control.sock"), cdp = join(dir, "cdp.sock");
  // --test: temp folders only; no Chrome starts.
  const child = spawn(process.execPath, [BIN, "service", "--test", "--test-display", "173", "--agent-door", cdp, "--control-door", sock,
    "--daemon-unit", "agent-browser-test-none.service", "--daemon-command", join(dir, "daemon-command.json"),
    "--lists-folder", join(dir, "config", "browser", "lists"), "--state-folder", join(dir, "state"), "--tools-dir", join(dir, "tools")], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => (err += d));
  try {
    await until(() => err.includes("service: ready"), "the ready line");
    assert.doesNotMatch(err, /node:ffi does not load/, "node:ffi loaded");
    child.kill("SIGTERM");
    assert.equal(await new Promise((r) => child.once("exit", (c) => r(c))), 0, err);
    assert.doesNotMatch(err, FFI_LINE);
    assert.doesNotMatch(err, /ExperimentalWarning/);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

test("the fake as a process (agentwatch's hermetic tests): {\"t\":\"listening\"} on its standard output, the hello, the vectors' answers, an event from its standard input; SIGTERM stops it and removes its socket", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-fake-"));
  const sock = join(dir, "control.sock");
  const child = spawn(process.execPath, [BIN, "service", "--fake", "--control-door", sock], { stdio: ["pipe", "pipe", "pipe"] });
  let err = "", out = "";
  child.stderr!.on("data", (d) => (err += d));
  child.stdout!.on("data", (d) => (out += d));
  try {
    // A2: one line on standard output after the socket listens, for a test to wait on.
    await until(() => out.includes("\n"), "the listening line");
    assert.equal(out, '{"t":"listening"}\n');
    assert.ok(existsSync(sock), "the socket listens before the line");
    const c = await daemonClient(sock);
    assert.deepEqual((await c.next()).features, ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", "starts_held", "sign_ins_username", "programs"]);
    c.send(DAEMON_HELLO);
    for (const v of control.requests.slice(0, 3)) { c.send(v.req); assert.deepEqual(await c.answer(v.req.id), v.res, v.note); }
    const ev = control.events.find((v: any) => v.ev.ev === "prompt").ev;
    child.stdin!.write(JSON.stringify(ev) + "\n");
    assert.deepEqual(await c.next((l) => l.t === "ev"), ev);
    c.end();
    child.kill("SIGTERM");
    assert.equal(await new Promise((r) => child.once("exit", (c) => r(c))), 0, err);
    assert.equal(existsSync(sock), false);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

// review-112 B5: the fake's command takes --unprotected, so agentwatch's hermetic tests get the error and the status key.
test("the fake as a process with --unprotected signal: the vectors' case of that reason", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-fake-"));
  const sock = join(dir, "control.sock");
  const child = spawn(process.execPath, [BIN, "service", "--fake", "--control-door", sock, "--unprotected", "signal"], { stdio: ["pipe", "pipe", "pipe"] });
  let err = "", out = "";
  child.stderr!.on("data", (d) => (err += d));
  child.stdout!.on("data", (d) => (out += d));
  try {
    await until(() => out.includes("\n"), "the listening line");
    const c = await daemonClient(sock);
    await c.next();
    c.send(DAEMON_HELLO);
    const k = control.unprotected.cases.find((x: any) => x.reason === "signal");
    for (const v of k.requests) { c.send(v.req); assert.deepEqual(await c.answer(v.req.id), v.res, v.note); }
    c.end();
    child.kill("SIGTERM");
    assert.equal(await new Promise((r) => child.once("exit", (c) => r(c))), 0, err);
  } finally { if (child.exitCode === null) child.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }
});

test("off by default: no install step, unit file or script of this repository starts the service", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(!JSON.stringify(pkg.scripts).includes("service"), "no npm script runs it");
  const files = (d: string): string[] => readdirSync(join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : [join(d, e.name)]));
  assert.deepEqual([...files("bin"), ...files("src"), ...files("python")].filter((f) => /\.(service|socket|plist)$/.test(f)), [], "no unit file");
  assert.ok(!readFileSync(join(ROOT, "index.js"), "utf8").includes("service"), "the library does not start it");
});

// ------------------------------------------------------------------ stage 1b part 1 (board ab-v16.94.3): --test and stop --all

test("--test (the live harness only) is refused when a folder is missing or is a default folder (the operator's state and tools folders, the service's and agentwatch's run folders), and needs --test-display; its test-only flags go with --test only", async () => {
  const { testRefusal } = await import("../src/service/main.ts");
  const { defaultStateDir, defaultToolsDir } = await import("../src/service/unit/paths.ts");
  const dir = mkdtempSync(join(tmpdir(), "ab-test-mode-"));
  try {
    const ok = { listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), toolsDir: join(dir, "tools"), controlDoor: join(dir, "run", "control.sock"), agentDoor: join(dir, "run", "cdp.sock"), daemonCommand: join(dir, "daemon-command.json"), display: "173" };
    const env = { XDG_RUNTIME_DIR: "/run/user/1000", XDG_CONFIG_HOME: "/srv/ann/.config" };
    assert.equal(testRefusal(ok, env, 1000), null);
    for (const k of Object.keys(ok) as (keyof typeof ok)[]) assert.match(testRefusal({ ...ok, [k]: undefined }, env, 1000)!, /--test needs --/, k);
    const cases: [Partial<typeof ok>, RegExp][] = [
      [{ stateFolder: defaultStateDir() }, /--state-folder in or around a default folder/],
      [{ stateFolder: join(defaultStateDir(), "profile") }, /--state-folder in or around a default folder/],
      [{ toolsDir: defaultToolsDir() }, /--tools-dir in or around a default folder/],
      [{ stateFolder: join(defaultStateDir(), "..") }, /--state-folder in or around a default folder/],
      [{ listsFolder: "/srv/ann/.config/agentwatch/browser/lists" }, /--lists-folder in or around a default folder/],
      [{ controlDoor: "/run/user/1000/agent-browser/control.sock" }, /--control-door in or around a default folder/],
      [{ agentDoor: "/run/user/1000/agentwatch/browser-cdp.sock" }, /--agent-door in or around a default folder/],
      [{ daemonCommand: "/srv/ann/.config/agent-browser/daemon-command.json" }, /--daemon-command in or around a default folder/],
      [{ display: "x" }, /--test-display must be a display number/],
    ];
    for (const [change, re] of cases) assert.match(testRefusal({ ...ok, ...change }, env, 1000) ?? "", re, JSON.stringify(change));
    // A reserved display (review-106 note 7): the harnesses' list (test/live/guard.ts), which the service keeps a copy of.
    const { RESERVED_DISPLAYS } = await import("./live/guard.ts");
    const { TEST_RESERVED_DISPLAYS } = await import("../src/service/main.ts");
    assert.deepEqual([...TEST_RESERVED_DISPLAYS], [...RESERVED_DISPLAYS], "the same list as the harnesses' guard");
    for (const d of RESERVED_DISPLAYS) assert.match(testRefusal({ ...ok, display: String(d) }, env, 1000) ?? "", new RegExp(`--test-display names :${d}, a reserved display`), String(d));
    assert.equal(testRefusal({ ...ok, display: "0173" }, env, 1000), null, "a number, not a string, is checked");
    assert.match(testRefusal({ ...ok, display: "090" }, env, 1000) ?? "", /a reserved display/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  for (const [args, what] of [
    [["service", "--test", "--agent-door", "/x/cdp.sock"], /--test needs --lists-folder/],
    [["service", "--agent-door", "/x/cdp.sock", "--lists-folder", "/x/l", "--state-folder", "/x/s"], /--tools-dir is required: the tools folder of Google Chrome/],
    [["service", "stop", "--all"], /service stop --all needs --state-folder/],
    [["service", "--agent-door", "/x/cdp.sock", "--test-display", "173"], /--test-display goes with --test/],
    [["service", "--agent-door", "/x/cdp.sock", "--test-chrome-source", "/x.json"], /--test-chrome-source goes with --test/],
    [["service", "--agent-door", "/x/cdp.sock", "--test-mcp-port", "0"], /--test-mcp-port goes with --test/],
    [["service", "--agent-door", "/x/cdp.sock", "--test-merge-guard-host", "github-standin.localhost"], /--test-merge-guard-host goes with --test/],
    [["service", "--agent-door", "/x/cdp.sock", "--test-mcp-remote-scope", "live-2"], /--test-mcp-remote-scope goes with --test$/m],
    [["service", "--agent-door", "/x/cdp.sock", "--test-mcp-port", "0", "--test-mcp-remote-scope", "live-2"], /--test-mcp-port goes with --test$/m],
    [["service", "--test", "--agent-door", "/x/cdp.sock", "--test-mcp-remote-scope", "live-2"], /--test-mcp-remote-scope goes with --test-mcp-port$/m],
    [["service", "--test", "--fake", "--control-door", "/x/c.sock"], /--test does not go with --fake/],
    [["service", "stop"], /usage: agent-browser service/],
    [["service", "--all", "--agent-door", "/x/cdp.sock"], /--all goes with service stop/],
    [["service", "stop", "--all", "--agent-door", "/x/cdp.sock"], /--agent-door does not go with service stop --all/],
  ] as const) {
    const r = await runNode([BIN, ...args]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, what, args.join(" "));
  }
});

// Board ab-4wh.7 (N2): main.ts gives `service stop --all` the command's log, so a blanket folder that is not deleted says
// so in one line on standard error.
test("service stop --all and the blanket folder: in a folder with no unit record nothing is deleted, and a delete that fails, each says so in one line on standard error; the exit stays 0", { skip: process.platform !== "linux" || process.getuid?.() === 0 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-stop-all-blanket-"));
  const locked = join(dir, "state", "blanket", "profile");
  try {
    mkdirSync(join(locked, "Default"), { recursive: true });
    writeFileSync(join(locked, "Default", "Cookies"), "test cookies");
    const wrong = await runNode([BIN, "service", "stop", "--all", "--state-folder", join(dir, "state")]);
    assert.deepEqual([wrong.code, wrong.stdout], [0, ""], wrong.stderr);
    const lines = wrong.stderr.split("\n").filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l));
    assert.deepEqual(lines, ["service stop --all: the state folder is no state folder of the agent browser (it holds no record of the Chrome unit, unit.json (ENOENT)), so its blanket folder is not deleted"]);
    assert.ok(existsSync(join(locked, "Default", "Cookies")), "nothing is deleted");
    // A state folder of the service whose blanket folder cannot be deleted (a folder in it with no write permission).
    writeFileSync(join(dir, "state", "unit.json"), "{}\n");
    chmodSync(locked, 0o500);
    const failed = await runNode([BIN, "service", "stop", "--all", "--state-folder", join(dir, "state")]);
    assert.deepEqual([failed.code, failed.stdout], [0, ""], failed.stderr);
    assert.deepEqual(failed.stderr.split("\n").filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l)), ["blanket: the blanket folder is not deleted (EACCES)"]);
    chmodSync(locked, 0o700);
    const done = await runNode([BIN, "service", "stop", "--all", "--state-folder", join(dir, "state")]);
    assert.deepEqual([done.code, done.stdout, done.stderr], [0, "", ""]);
    assert.ok(!existsSync(join(dir, "state", "blanket")), "the blanket folder goes");
  } finally { try { chmodSync(locked, 0o700); } catch {} rmSync(dir, { recursive: true, force: true }); }
});

// Board ab-4wh.17: `service stop --blanket --state-folder FOLDER`, the blanket Chrome's stop after a crash of the service
// (the fakes' cases are in test/service-stop-blanket.test.ts).
test("service stop --blanket: its argument checks, each a usage error (exit 2) with one line; --blanket goes with service stop only, and no other command takes it", async () => {
  for (const [args, what] of [
    [["service", "stop", "--blanket"], /^agent-browser: service stop --blanket needs --state-folder: the agent browser's state folder \(no default\)$/],
    [["service", "stop", "--blanket", "--state-folder", ""], /^agent-browser: --state-folder is empty$/],
    [["service", "--blanket", "--state-folder", "/x/state"], /^agent-browser: --blanket goes with service stop$/],
    [["service", "stop", "--all", "--blanket", "--state-folder", "/x/state"], /^agent-browser: --all and --blanket do not go together: service stop takes one of them$/],
    [["service", "stop", "--blanket", "--state-folder", "/x/state", "--agent-door", "/x/cdp.sock"], /^agent-browser: --agent-door does not go with service stop --blanket$/],
    [["service", "stop", "--blanket", "--state-folder", "/x/state", "--test"], /^agent-browser: --test does not go with service stop --blanket$/],
    [["service", "stop", "now", "--blanket", "--state-folder", "/x/state"], /^agent-browser: usage: agent-browser service .* \| agent-browser service stop --blanket --state-folder FOLDER /],
    [["tabs", "--blanket"], /^agent-browser: --blanket is only for service/],
  ] as const) {
    const r = await runNode([BIN, ...args]);
    assert.deepEqual([r.code, r.stdout], [2, ""], `${args.join(" ")}: ${r.stderr}`);
    const lines = r.stderr.split("\n").filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l));
    assert.equal(lines.length, 1, args.join(" "));
    assert.match(lines[0], what, args.join(" "));
  }
});

test("service stop --blanket on real processes (Linux): while a process runs as the service on the state folder it stops nothing (exit 4); after that process's SIGKILL the blanket Chrome's stand-in gets SIGTERM and the folder goes (exit 0), the main Chrome's stand-in stays; then nothing to do (exit 0); a refused state folder (exit 3)", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ab-stop-blanket-"));
  const state = join(dir, "state"), profile = join(state, "blanket", "profile");
  const kids: { c: ReturnType<typeof spawn>; exit: Promise<NodeJS.Signals | number | null> }[] = [];
  // A stand-in process: node with the given arguments after "--" (a real process of this user, in the real /proc).
  const stand = async (args: string[]) => {
    const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)", "--", ...args], { stdio: "ignore" });
    const exit = new Promise<NodeJS.Signals | number | null>((r) => c.once("exit", (code, signal) => r(signal ?? code)));
    kids.push({ c, exit });
    await until(() => { try { return readFileSync(`/proc/${c.pid}/cmdline`, "utf8").split("\0").includes(args[0]); } catch { return false; } }, "the stand-in's exec");
    return { c, exit };
  };
  const errLines = (t: string) => t.split("\n").filter((l) => l && !/ExperimentalWarning|--trace-warnings/.test(l));
  const alive = (pid: number) => { try { process.kill(pid, 0); return !readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").startsWith("Z"); } catch { return false; } };
  try {
    mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 });
    writeFileSync(join(profile, "Default", "Cookies"), "test cookies");
    writeFileSync(join(state, "unit.json"), "{}\n");
    const main = await stand([`--user-data-dir=${join(state, "profile")}`]);
    const blanket = await stand([`--user-data-dir=${profile}`]);
    const service = await stand(["service", "--agent-door", join(dir, "cdp.sock"), "--state-folder", state, "--tools-dir", join(dir, "tools")]);
    const live = await runNode([BIN, "service", "stop", "--blanket", "--state-folder", state]);
    assert.deepEqual([live.code, live.stdout, errLines(live.stderr)], [4, "", [`service stop --blanket: a service runs on the state folder (pid ${service.c.pid}): nothing is stopped or deleted`]]);
    assert.ok(alive(blanket.c.pid!) && alive(main.c.pid!) && existsSync(join(profile, "Default", "Cookies")), "nothing is stopped or deleted");
    service.c.kill("SIGKILL");
    assert.equal(await service.exit, "SIGKILL");
    const done = await runNode([BIN, "service", "stop", "--blanket", "--state-folder", state]);
    assert.deepEqual([done.code, done.stdout, errLines(done.stderr)], [0, `Stopped the blanket Chrome: Chrome pid ${blanket.c.pid}; deleted the blanket folder\n`, []]);
    assert.equal(await blanket.exit, "SIGTERM", "the blanket Chrome's stand-in got SIGTERM");
    assert.ok(alive(main.c.pid!), "the main Chrome's stand-in stays");
    assert.ok(!existsSync(join(state, "blanket")) && existsSync(join(state, "unit.json")), "the blanket folder goes, the record stays");
    const again = await runNode([BIN, "service", "stop", "--blanket", "--state-folder", state]);
    assert.deepEqual([again.code, again.stdout, errLines(again.stderr)], [0, "", []]);
    const wrong = await runNode([BIN, "service", "stop", "--blanket", "--state-folder", join(dir, "nothing")]);
    assert.deepEqual([wrong.code, wrong.stdout, errLines(wrong.stderr)], [3, "", ["service stop --blanket: the state folder is no state folder of the agent browser (it cannot be read (ENOENT)): nothing is stopped or deleted"]]);
    assert.ok(alive(main.c.pid!));
  } finally {
    for (const k of kids) k.c.kill("SIGKILL");
    await Promise.all(kids.map((k) => k.exit));
    rmSync(dir, { recursive: true, force: true });
  }
});

// C12, the repo profiles (the stops): with no service running, `service stop --all --state-folder` stops a repo profile's
// Chrome and its Xvfb (stand-ins: real processes of this test, on a temp state folder), and writes no file.
test("service stop --all on real processes (Linux): a stand-in Chrome on <state>/profiles/<key>/profile and a stand-in Xvfb with -auth <state>/profiles/<key>/xauth get SIGTERM and are named; a stand-in on another folder stays; the state folder gets no file", { skip: process.platform !== "linux" || process.getuid?.() === 0, timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "stop-all-profiles-"));
  const state = join(dir, "state");
  const kids: { c: ReturnType<typeof spawn>; exit: Promise<NodeJS.Signals | number | null> }[] = [];
  const stand = async (args: string[], argv0?: string) => {
    const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)", "--", ...args], { stdio: "ignore", ...(argv0 ? { argv0 } : {}) });
    const exit = new Promise<NodeJS.Signals | number | null>((r) => c.once("exit", (code, signal) => r(signal ?? code)));
    kids.push({ c, exit });
    await until(() => { try { return readFileSync(`/proc/${c.pid}/cmdline`, "utf8").split("\0").includes(args[0]); } catch { return false; } }, "the stand-in's exec");
    return { c, exit };
  };
  try {
    mkdirSync(join(state, "profiles", "acme.web", "profile"), { recursive: true, mode: 0o700 });
    const chrome = await stand([`--user-data-dir=${join(state, "profiles", "acme.web", "profile")}`]);
    const xvfb = await stand([":173", "-auth", join(state, "profiles", "acme.web", "xauth")], "Xvfb");
    const other = await stand([`--user-data-dir=${join(dir, "elsewhere", "profiles", "acme.web", "profile")}`]);
    const before = readdirSync(state, { recursive: true }).sort();
    const r = await runNode([BIN, "service", "stop", "--all", "--state-folder", state]);
    assert.deepEqual([r.code, r.stdout], [0, `Stopped the agent browser: Chrome pid ${chrome.c.pid}, Xvfb pid ${xvfb.c.pid}\n`], r.stderr);
    assert.equal(await chrome.exit, "SIGTERM");
    assert.equal(await xvfb.exit, "SIGTERM");
    assert.equal(other.c.exitCode, null, "the stand-in on another folder runs on");
    assert.equal(other.c.signalCode, null);
    assert.deepEqual(readdirSync(state, { recursive: true }).sort(), before, "no file is written");
  } finally {
    for (const k of kids) k.c.kill("SIGKILL");
    await Promise.all(kids.map((k) => k.exit));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("service stop --all with a temp state folder where nothing runs prints nothing and exits 0; the test-only Chrome source is a local folder, never a URL", async () => {
  const { testChromeSource } = await import("../src/service/main.ts");
  const dir = mkdtempSync(join(tmpdir(), "ab-stop-all-"));
  try {
    const r = await runNode([BIN, "service", "stop", "--all", "--state-folder", join(dir, "state")]);
    assert.deepEqual([r.code, r.stdout], [0, ""], r.stderr);
    const f = join(dir, "source.json");
    writeFileSync(f, JSON.stringify({ repo: "https://dl.google.com/linux/chrome/deb", key: "/k.asc", fingerprints: ["A".repeat(40)] }));
    assert.throws(() => testChromeSource(f), /a local folder, never a URL/);
    writeFileSync(f, JSON.stringify({ repo: join(dir, "repo") + "/", key: join(dir, "k.asc"), fingerprints: ["A".repeat(40)] }));
    const s = testChromeSource(f);
    assert.deepEqual([s.repo, s.keyFile, s.fingerprints, s.origin, s.suite, s.package], [join(dir, "repo"), join(dir, "k.asc"), ["A".repeat(40)], "Google LLC", "stable", "google-chrome-stable"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
