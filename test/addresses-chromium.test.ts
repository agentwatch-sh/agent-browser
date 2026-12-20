// A listed IP address opens through the real service and the real receiver (C12, the scopes that get addresses; C11, the
// refusals and the repo profiles' address proxy): a scope whose list holds 127.0.0.1 opens a page of a local server on
// 127.0.0.1 in the shared profile and in a repo profile; in the repo profile a name that the test resolver maps to
// 127.0.0.1 is refused by the address proxy; the scope with the address taken off its list is refused. The service is
// test/live/service-addresses/address-service.ts (`service --test` with the profiles' test resolver), with the pinned
// receiver from the external extensions file of a copy of the box's Chromium in the temp tools folder (the local
// stand-in of Google's index, test/chrome-fixture.ts: nothing is downloaded), under the harness guard
// (test/live/README.md): local servers only, no public site. It needs a pinned receiver with the hello's feature
// `addresses` (the receiver 0.3.32): until then it skips. Each process of the run stops in the test's finally.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CDPConnection } from "../src/cdp.ts";
import { AGENT_ADDRESSES } from "../src/service/package/pins.ts";
import { REPO_TEXT } from "../src/relay/policy.ts";
import { GOOGLE_SOURCE, GoogleChromeTools } from "../src/service/unit/google-chrome.ts";
import { makeChromeRepo } from "./chrome-fixture.ts";
import { harnessGuard, RESERVED_DISPLAYS } from "./live/guard.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SERVICE = join(ROOT, "test", "live", "service-addresses", "address-service.ts");
const CHROMIUM_TREE = "/usr/lib/chromium";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const passed = (check: string) => process.stderr.write(`addresses-chromium: PASS ${check}\n`);
const until = async (what: string, f: () => boolean | Promise<boolean>, ms: number, last: () => string = () => "") => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error(`${what}: not in ${ms / 1000} s ${last()}`); await sleep(200); } };

/** Three free displays in a row, outside the reserved ones and the other harnesses' (169, 172 to 175). */
function freeDisplays(): [number, number] | null {
  const taken = (n: number) => RESERVED_DISPLAYS.includes(n) || [169, 172, 173, 174, 175].includes(n) || existsSync(`/tmp/.X11-unix/X${n}`) || existsSync(`/tmp/.X${n}-lock`);
  for (let n = 176; n + 2 <= 189; n++) if (![n, n + 1, n + 2].some(taken)) return [n, n + 2];
  return null;
}

const why = !AGENT_ADDRESSES ? "the pinned receiver has no hello feature addresses yet (the pin of the receiver 0.3.32 turns this test on)"
  : process.platform !== "linux" ? "Linux only (the service's Xvfb and the copy of the box's Chromium)"
  : !existsSync(join(CHROMIUM_TREE, "chromium")) ? `no Chromium in ${CHROMIUM_TREE}`
  : !existsSync("/usr/bin/Xvfb") ? "no /usr/bin/Xvfb" : false;

/** The start time (field 22) of a pid, or null. */
function startOf(pid: number): number | null {
  try {
    const st = readFileSync(`/proc/${pid}/stat`, "latin1");
    const f = st.slice(st.lastIndexOf(")") + 2).split(" ");
    return ["Z", "X"].includes(f[0]) ? null : Number(f[19]);
  } catch { return null; }
}

type Door = { s: Socket; lines: any[]; next: (want: (l: any) => boolean, ms?: number) => Promise<any>; send: (o: object) => void };
function door(path: string): Promise<Door> {
  return new Promise((resolve, reject) => {
    const s = connect(path);
    const lines: any[] = [];
    let buf = "";
    const waiters: { want: (l: any) => boolean; done: (l: any) => void }[] = [];
    s.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); lines.push(l); for (const w of [...waiters]) if (w.want(l)) { waiters.splice(waiters.indexOf(w), 1); w.done(l); } } });
    s.on("error", reject);
    s.once("connect", () => resolve({
      s, lines, send: (o) => s.write(JSON.stringify(o) + "\n"),
      next: (want, ms = 30_000) => { const hit = lines.find(want); if (hit) return Promise.resolve(hit); return new Promise((done, fail) => { const w = { want, done: (l: any) => { clearTimeout(t); done(l); } }; waiters.push(w); const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); fail(new Error(`no such line in ${ms} ms: ${JSON.stringify(lines.slice(-5))}`)); }, ms); }); },
    }));
  });
}

test("a scope whose list holds 127.0.0.1 opens a local page on 127.0.0.1 in the shared profile and in a repo profile; a name that maps to 127.0.0.1 and a scope without the address are refused (the real service and receiver)", { skip: why, timeout: 600_000 }, async () => {
  const [first, last] = freeDisplays() ?? assert.fail("no three free displays in :176 to :189");
  const guard = await harnessGuard("service-addresses");
  const dir = mkdtempSync(join(tmpdir(), "ab-addr-"));
  const run = join(dir, "run"), state = join(dir, "state"), tools = join(dir, "tools"), lists = join(dir, "lists");
  mkdirSync(run, { mode: 0o700 });
  mkdirSync(lists, { mode: 0o700 });
  chmodSync(dir, 0o700);
  const started = new Map<number, number>();
  const track = (pid: unknown, name: string) => { if (typeof pid !== "number") return; const s = startOf(pid); if (s !== null && !started.has(pid)) { started.set(pid, s); guard.track(pid, name); } };
  const hosts: string[] = [];
  const http = createServer((req, res) => {
    const host = String(req.headers.host ?? "").replace(/:\d+$/, "");
    hosts.push(host);
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><title>page of ${host}</title><p>${host}</p>`);
  });
  let service: ChildProcess | null = null;
  let serviceErr = "";
  let repo: ReturnType<typeof makeChromeRepo> | null = null;
  const conns: CDPConnection[] = [];
  let d: Door | null = null;
  let events: ReturnType<typeof setInterval> | undefined;
  try {
    // The expected command of this "daemon", and the stand-in of Google's index whose chrome runs the Chromium beside it.
    const argv = readFileSync("/proc/self/cmdline", "utf8").split("\0").filter((x, i, a) => i < a.length - 1 || x !== "");
    writeFileSync(join(dir, "daemon-command.json"), JSON.stringify({ v: 1, interpreter: realpathSync(process.execPath), args: argv.slice(1) }), { mode: 0o600 });
    repo = makeChromeRepo({ version: "158.0.7100.1-1", chrome: `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Google Chrome 158.0.7100.1 "; exit 0; fi\nexec "$(dirname "$0")/chromium" "$@"\n` });
    writeFileSync(join(dir, "source.json"), JSON.stringify({ repo: repo.repo, key: repo.keyFile, fingerprints: [repo.fingerprint] }));
    const copy = await new GoogleChromeTools({ tools, source: { ...GOOGLE_SOURCE, repo: repo.repo, keyFile: repo.keyFile, fingerprints: [repo.fingerprint] }, log: () => {} }).ensure();
    for (const e of readdirSync(CHROMIUM_TREE)) cpSync(join(CHROMIUM_TREE, e), join(copy.binary, "..", e), { recursive: true, force: true });
    writeFileSync(join(lists, "local.test.json"), JSON.stringify({ allow: ["app.localhost"], addresses: ["127.0.0.1"], repo: "local/test" }), { mode: 0o600 });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
    const port = (http.address() as { port: number }).port;

    service = spawn(process.execPath, ["--disable-sigusr1", SERVICE, run, state, tools, lists, String(first), String(last), join(dir, "source.json")], { stdio: ["ignore", "ignore", "pipe"] });
    track(service.pid, "service");
    service.stderr!.on("data", (b) => { serviceErr += b; });
    await until("the service's control door", () => existsSync(join(run, "control.sock")), 60_000);
    d = await door(join(run, "control.sock"));
    await d.next((l) => l.t === "hello");
    d.send({ t: "hello", v: 1, side: "daemon", version: "test", features: [] });
    let n = 0;
    const req = async (op: string, by: object, fields: object = {}, ms = 30_000) => { const id = `q${++n}`; d!.send({ t: "req", id, op, by, ...fields }); return d!.next((l) => l.t === "res" && l.id === id, ms); };
    const DAEMON = { kind: "daemon", user: "test", via: "daemon" }, CONFIG = { kind: "daemon", user: "test", via: "config" }, TOKEN = { kind: "token", user: "test", via: "cli" }, OP = { kind: "operator", user: "test", via: "web" };
    const base = { enabled: true, control: true, chrome_bin: null, chrome_args: [], display_size: "1280x900" };
    assert.equal((await req("config", CONFIG, base)).ok, true);
    const session = { scope: "addr-1", repo: "local/test", roots: [{ pid: process.pid, start: startOf(process.pid) }], cgroup: null, lifetime_id: "lt-addr", mcp_token: null };
    assert.equal((await req("set_sessions", DAEMON, { sessions: [session], remote: [], box: { hosts: ["box.localhost"], cookie_names: [] } })).ok, true);
    events = setInterval(() => { for (const l of d!.lines) if (l.t === "ev" && (l.ev === "ready" || l.ev === "chrome")) track(l.chrome_pid, `chrome ${l.profile ?? "shared"}`); }, 200);

    /** A new tab of `url` through the agent door: its title once it loads, or the refusal's text. */
    const open = async (cdp: CDPConnection, url: string, want: string, ms = 20_000): Promise<string> => {
      let targetId: string, sessionId: string;
      try {
        ({ targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url }));
        // A list change's sweep (C5) can close a tab that its last object still allowed.
        ({ sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true }));
      } catch (e) { return (e as Error).message; }
      let title = "";
      for (const end = Date.now() + ms; title !== want && Date.now() < end;) {
        title = await cdp.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.title", returnByValue: true }, sessionId).then((r) => r.result.value, () => "");
        if (title !== want) await sleep(250);
      }
      await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
      return title;
    };
    const page = `page of 127.0.0.1`;
    const cdpOf = async () => {
      const url = (await req("endpoint", DAEMON, { scope: "addr-1" })).data.url as string;
      let c: CDPConnection | null = null;
      for (let i = 0; i < 60 && !c; i++) { try { c = await CDPConnection.connect(url, 90_000); } catch (e) { if (i === 59) throw e; await sleep(500); } }
      conns.push(c!);
      return c!;
    };

    // 1. The shared profile: the scope's list holds 127.0.0.1.
    assert.equal((await req("start", TOKEN, {}, 120_000)).ok, true);
    track(JSON.parse(readFileSync(join(state, "unit.json"), "utf8")).xvfb_pid, "xvfb");
    await until("the receiver's hello with the feature addresses", () => /link: the receiver's features: .*\baddresses\b/.test(serviceErr), 60_000);
    await until("the receiver confirms the lists", () => /lists: the receiver took the lists of 1 scopes/.test(serviceErr), 60_000);
    const shared = await cdpOf();
    assert.equal(await open(shared, `http://127.0.0.1:${port}/`, page), page, "the listed address opens in the shared profile");
    passed("1. the listed address opens in the shared profile");
    // The address off the list: the next object goes, and the same scope is refused.
    assert.equal((await req("list_set", OP, { list: "local.test", add: [], remove: ["127.0.0.1"] })).ok, true);
    let off = "";
    await until("the refusal of the address off the list", async () => { off = await open(shared, `http://127.0.0.1:${port}/x`, "never", 1_000); return off.includes("Not allowed: 127.0.0.1 is not on the allowlist"); }, 30_000, () => off);
    passed("2. with the address off the list the scope is refused in the shared profile");
    assert.equal((await req("list_set", OP, { list: "local.test", add: ["127.0.0.1"], remove: [] })).ok, true);
    await shared.close();

    // 2. A repo profile (max_profiles): the profile local.test's Chrome reaches the network only through its address proxy.
    assert.equal((await req("config", CONFIG, { ...base, max_profiles: 2 })).ok, true);
    await until("the switch to the repo profiles", () => /profiles: the service runs a profile for each repo now/.test(serviceErr), 30_000);
    const prof = await cdpOf();
    assert.equal(await open(prof, `http://127.0.0.1:${port}/`, page, 60_000), page, "the listed address opens in the repo profile, through its address proxy");
    passed("3. the listed address opens in the repo profile, through its address proxy");
    const before = hosts.length;
    const name = await open(prof, `http://loop.test:${port}/`, "page of loop.test", 8_000);
    assert.notEqual(name, "page of loop.test", "a name that resolves to the listed address is refused");
    assert.ok(!hosts.slice(before).includes("loop.test"), "no request of loop.test reached the server");
    assert.ok(/profile local\.test: the address proxy refused a connection to a name: it has a loopback address/.test(serviceErr), "the address proxy's refusal");
    passed("4. a name that the test resolver maps to 127.0.0.1 is refused by the repo profile's address proxy");
    assert.equal((await req("list_set", OP, { list: "local.test", add: [], remove: ["127.0.0.1"] })).ok, true);
    await until("the repo profile's refusal of the address off the list", async () => { off = await open(prof, `http://127.0.0.1:${port}/y`, "never", 1_000); return off.endsWith(REPO_TEXT.notPublic("127.0.0.1")); }, 30_000, () => off);
    passed("5. with the address off the list the scope is refused in the repo profile");
    await req("stop", TOKEN, {}, 60_000).catch(() => null);
  } catch (e) {
    throw new Error(`${(e as Error).message}\nthe service's log (end):\n${serviceErr.slice(-3000)}`);
  } finally {
    clearInterval(events);
    for (const c of conns) await c.close().catch(() => {});
    d?.s.end();
    if (service && service.exitCode === null) {
      const exited = new Promise((r) => service!.once("exit", r));
      service.kill("SIGTERM");
      await Promise.race([exited, sleep(15_000)]);
    }
    http.close();
    // Only the processes of this run, by their recorded start times: SIGTERM, then SIGKILL.
    for (const sig of ["SIGTERM", "SIGKILL"] as const) {
      for (const [pid, start] of started) if (startOf(pid) === start) { try { process.kill(pid, sig); } catch {} }
      await sleep(2_000);
    }
    repo?.close();
    rmSync(dir, { recursive: true, force: true });
    const left = [...started].filter(([pid, start]) => startOf(pid) === start).map(([pid]) => pid);
    assert.deepEqual(left, [], "no process of this run runs");
  }
});
