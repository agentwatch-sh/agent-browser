// A stop keeps what was written just before it (C12, the stops; C4's close_all), through the real service and the real
// receiver: (1) a page of a repo profile sets a persistent cookie and a localStorage value, the daemon's `stop` comes
// 0.3 s later, and the next start reads both back; (2) a quiet Chrome (started with --no-startup-window, as a Mac's
// quiet start of the service is) gets a persistent cookie and a localStorage value through the receiver's import (the
// operator's send, the path of a travel's import back), its release stops it at once, and the next start reads both
// back. Chrome writes such changes in batches, and a SIGTERM drops the batch that it has not written yet; the stop
// first closes every window through the receiver. The service is test/live/service-addresses/address-service.ts
// (`service --test` with the profiles' test resolver), with the pinned receiver from the external extensions file of a
// copy of the box's Chromium in the temp tools folder (the local stand-in of Google's index, test/chrome-fixture.ts:
// nothing is downloaded), under the harness guard (test/live/README.md): a local server only, no public site, made-up
// values only. It needs a pinned receiver with the hello's feature `close_all` (the receiver 0.3.33). Each process of
// the run stops in the test's finally.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CDPConnection } from "../src/cdp.ts";
import { AGENT_CLOSE_ALL } from "../src/service/package/pins.ts";
import { GOOGLE_SOURCE, GoogleChromeTools } from "../src/service/unit/google-chrome.ts";
import { makeChromeRepo } from "./chrome-fixture.ts";
import { harnessGuard, RESERVED_DISPLAYS } from "./live/guard.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SERVICE = join(ROOT, "test", "live", "service-addresses", "address-service.ts");
const CHROMIUM_TREE = "/usr/lib/chromium";
const VALUE = "made-up-close-value";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, f: () => boolean | Promise<boolean>, ms: number, last: () => string = () => "") => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error(`${what}: not in ${ms / 1000} s ${last()}`); await sleep(200); } };

/** Three free displays in a row, outside the reserved ones and the other harnesses' (169, 172 to 175). */
function freeDisplays(): [number, number] | null {
  const taken = (n: number) => RESERVED_DISPLAYS.includes(n) || [169, 172, 173, 174, 175].includes(n) || existsSync(`/tmp/.X11-unix/X${n}`) || existsSync(`/tmp/.X${n}-lock`);
  for (let n = 176; n + 2 <= 189; n++) if (![n, n + 1, n + 2].some(taken)) return [n, n + 2];
  return null;
}

const why = !AGENT_CLOSE_ALL ? "the pinned receiver has no hello feature close_all"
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

// The guard holds the harness lock until this process ends: both tests of the file share it.
let guarded: ReturnType<typeof harnessGuard> | null = null;

const DAEMON = { kind: "daemon", user: "test", via: "daemon" }, CONFIG = { kind: "daemon", user: "test", via: "config" }, TOKEN = { kind: "token", user: "test", via: "cli" };
const OPERATOR = { kind: "operator", user: "test", via: "send" };

type Run = {
  port: number;
  log: () => string;
  req: (op: string, by: object, fields?: object, ms?: number) => Promise<any>;
  cdpOf: () => Promise<CDPConnection>;
  /** The Chromes of the profile local.test, by their events, in order. */
  pids: number[];
};

/**
 * The service of the run with repo profiles (max_profiles 2), the list local.test (`allow`, and 127.0.0.1 in its
 * addresses) and one session of its repo; `chromeArgs` go into the config. `body` runs the test's steps; the finally
 * stops each process of the run.
 */
async function withService(o: { allow: string[]; chromeArgs: string[] }, body: (r: Run) => Promise<void>): Promise<void> {
  const [first, last] = freeDisplays() ?? assert.fail("no three free displays in :176 to :189");
  const guard = await (guarded ??= harnessGuard("service-close-all"));
  const dir = mkdtempSync(join(tmpdir(), "ab-cls-"));
  const run = join(dir, "run"), state = join(dir, "state"), tools = join(dir, "tools"), lists = join(dir, "lists");
  mkdirSync(run, { mode: 0o700 });
  mkdirSync(lists, { mode: 0o700 });
  chmodSync(dir, 0o700);
  const started = new Map<number, number>();
  const track = (pid: unknown, what: string) => { if (typeof pid !== "number") return; const s = startOf(pid); if (s !== null && !started.has(pid)) { started.set(pid, s); guard.track(pid, what); } };
  // /set writes both values from the page's own script; /read shows them in its title.
  const http: Server = createServer((q, res) => {
    const body = q.url === "/set"
      ? `document.cookie = "aw_close=${VALUE}; Max-Age=7200; Path=/; SameSite=Lax"; localStorage.setItem("aw_close", "${VALUE}"); document.title = "set";`
      : `document.title = "read " + document.cookie.includes("aw_close=${VALUE}") + " " + localStorage.getItem("aw_close");`;
    res.writeHead(200, { "Content-Type": "text/html" }).end(`<!doctype html><title>loading</title><script>${body}</script>`);
  });
  let service: ChildProcess | null = null;
  let serviceErr = "";
  let repo: ReturnType<typeof makeChromeRepo> | null = null;
  const conns: CDPConnection[] = [];
  let d: Door | null = null;
  let events: ReturnType<typeof setInterval> | undefined;
  try {
    const argv = readFileSync("/proc/self/cmdline", "utf8").split("\0").filter((x, i, a) => i < a.length - 1 || x !== "");
    writeFileSync(join(dir, "daemon-command.json"), JSON.stringify({ v: 1, interpreter: realpathSync(process.execPath), args: argv.slice(1) }), { mode: 0o600 });
    repo = makeChromeRepo({ version: "158.0.7100.1-1", chrome: `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Google Chrome 158.0.7100.1 "; exit 0; fi\nexec "$(dirname "$0")/chromium" "$@"\n` });
    writeFileSync(join(dir, "source.json"), JSON.stringify({ repo: repo.repo, key: repo.keyFile, fingerprints: [repo.fingerprint] }));
    const copy = await new GoogleChromeTools({ tools, source: { ...GOOGLE_SOURCE, repo: repo.repo, keyFile: repo.keyFile, fingerprints: [repo.fingerprint] }, log: () => {} }).ensure();
    for (const e of readdirSync(CHROMIUM_TREE)) cpSync(join(CHROMIUM_TREE, e), join(copy.binary, "..", e), { recursive: true, force: true });
    writeFileSync(join(lists, "local.test.json"), JSON.stringify({ allow: o.allow, addresses: ["127.0.0.1"], repo: "local/test" }), { mode: 0o600 });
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
    assert.equal((await req("config", CONFIG, { enabled: true, control: true, chrome_bin: null, chrome_args: o.chromeArgs, display_size: "1280x900", max_profiles: 2 })).ok, true);
    const session = { scope: "close-1", repo: "local/test", roots: [{ pid: process.pid, start: startOf(process.pid) }], cgroup: null, lifetime_id: "lt-close", mcp_token: null };
    assert.equal((await req("set_sessions", DAEMON, { sessions: [session], remote: [], box: { hosts: ["box.localhost"], cookie_names: [] } })).ok, true);
    const pids: number[] = [];
    events = setInterval(() => {
      for (const l of d!.lines) if (l.t === "ev" && (l.ev === "ready" || l.ev === "chrome") && typeof l.chrome_pid === "number") { track(l.chrome_pid, `chrome ${l.profile ?? "shared"}`); if (l.profile === "local.test" && !pids.includes(l.chrome_pid)) pids.push(l.chrome_pid); }
      // A start with no use (the send) sends no event: its pid comes from the log.
      for (const m of serviceErr.matchAll(/profile local\.test: (?:Google Chrome [0-9.]+|Chromium) started on :\d+ \(pid (\d+)\)/g)) { const pid = Number(m[1]); track(pid, "chrome local.test"); if (!pids.includes(pid)) pids.push(pid); }
    }, 100);
    const cdpOf = async () => {
      const url = (await req("endpoint", DAEMON, { scope: "close-1" })).data.url as string;
      let c: CDPConnection | null = null;
      for (let i = 0; i < 60 && !c; i++) { try { c = await CDPConnection.connect(url, 90_000); } catch (e) { if (i === 59) throw e; await sleep(500); } }
      conns.push(c!);
      return c!;
    };
    await body({ port, log: () => serviceErr, req, cdpOf, pids });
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
}

/** A new tab of `url` that stays open, and its title once it is `want` (or the last title). */
async function open(cdp: CDPConnection, url: string, want: (t: string) => boolean, ms = 60_000): Promise<string> {
  const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", { url });
  const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
  let title = "";
  for (const end = Date.now() + ms; !want(title) && Date.now() < end;) {
    title = await cdp.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.title", returnByValue: true }, sessionId).then((r) => r.result.value, () => "");
    if (!want(title)) await sleep(100);
  }
  return title;
}

test("a cookie and a localStorage value that a page of a repo profile set 0.3 s before the daemon's stop are there at the next start: the stop closes every window through the real receiver first", { skip: why, timeout: 600_000 }, async () => {
  await withService({ allow: ["app.localhost"], chromeArgs: [] }, async (r) => {
    const prof = await r.cdpOf();
    await until("the profile's receiver with the feature close_all", () => /link: the receiver's features: .*\bclose_all\b/.test(r.log()) || /profile local\.test: .*close_all/.test(r.log()), 60_000);
    assert.equal(await open(prof, `http://127.0.0.1:${r.port}/set`, (t) => t === "set"), "set", "the page's script ran");
    await sleep(300);
    assert.equal((await r.req("stop", TOKEN, {}, 60_000)).ok, true);
    await until("the stop of the profile's Chrome", () => r.log().includes("profile local.test: the Chrome stopped (stop)"), 60_000);
    assert.ok(!r.log().includes("profile local.test: its windows did not close before the stop"), "the close ran");
    assert.ok(r.log().includes("profile local.test: its windows closed, and its Chrome exited by itself"), "a headed Chrome on Linux exits with its last window: no signal");
    await prof.close().catch(() => {});

    const again = await r.cdpOf();
    const read = await open(again, `http://127.0.0.1:${r.port}/read`, (t) => t.startsWith("read "));
    assert.equal(read, `read true ${VALUE}`, "the cookie and the localStorage value are there after the stop");
    await until("a second Chrome of the profile", () => r.pids.length >= 2, 30_000, () => JSON.stringify(r.pids));
    assert.notEqual(r.pids[0], r.pids[1], "a new Chrome read them");
  });
});

test("a quiet Chrome (--no-startup-window) that the receiver's import writes into and whose release stops it at once keeps the cookie and the localStorage value: the next start reads both back", { skip: why, timeout: 600_000 }, async () => {
  const SITE = "loop.test", ORIGIN = `http://${SITE}`;
  await withService({ allow: ["app.localhost", SITE], chromeArgs: ["--no-startup-window", "--keep-alive-for-test"] }, async (r) => {
    // The operator's send: the profile's Chrome starts with no use and no window, the receiver imports, and the release stops it.
    const payload = {
      v: 1, domain: SITE, url: `${ORIGIN}/`, origin: ORIGIN,
      cookies: [{ name: "aw_close", value: VALUE, domain: SITE, path: "/", hostOnly: true, secure: false, httpOnly: false, session: false, expirationDate: Math.floor(Date.now() / 1000) + 7200, sameSite: "lax" }],
      storage: { local: { aw_close: VALUE }, session: {}, idb: [], caches: [] },
    };
    const sent = await r.req("import", OPERATOR, { profiles: ["local.test"], payload }, 180_000);
    assert.equal(sent.ok, true, JSON.stringify(sent));
    const item = (sent.data?.profiles ?? []).find((x: any) => x.key === "local.test");
    assert.equal(item?.ok, true, `the import into the quiet Chrome: ${JSON.stringify(sent.data)}`);
    await until("the release's stop of the quiet Chrome", () => /profile local\.test: the Chrome stopped \((idle|travel)\)/.test(r.log()), 60_000);
    assert.ok(/profile local\.test: the Chrome started with no use, and no agent used it since; stopping it/.test(r.log()), "the release stops it");
    assert.ok(!r.log().includes("profile local.test: its windows did not close before the stop"), "the close ran");
    assert.match(r.log(), /profile local\.test: its windows closed( \(it had none, so its extension opened one first\))?(, and its Chrome exited by itself|; its Chrome still runs after the settle time, so the stop signals it)/);
    process.stderr.write(`close-all-chromium: the quiet Chrome's close: ${(/profile local\.test: its windows closed[^\n]*/.exec(r.log()) ?? [""])[0]}\n`);
    const quiet = r.pids[0];
    assert.ok(typeof quiet === "number", "the quiet Chrome's pid");

    // The next start (an agent's use) reads both on a page of the site that this client answers itself (no network).
    const c = await r.cdpOf();
    const { targetId } = await c.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await c.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    await c.send("Fetch.enable", { patterns: [{ urlPattern: `${ORIGIN}/*` }] }, sessionId);
    const paused = c.waitForEvent<{ requestId: string }>("Fetch.requestPaused", { sessionId, timeoutMs: 30_000 });
    // Page.navigate answers only once the paused request has its answer.
    const navigated = c.send("Page.navigate", { url: `${ORIGIN}/read` }, sessionId);
    navigated.catch(() => {});
    const page = `<!doctype html><title>loading</title><script>document.title = "read " + document.cookie.includes("aw_close=${VALUE}") + " " + localStorage.getItem("aw_close");</script>`;
    await c.send("Fetch.fulfillRequest", { requestId: (await paused).requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "text/html" }], body: Buffer.from(page).toString("base64") }, sessionId);
    await navigated;
    let title = "";
    await until("the read page's title", async () => { title = await c.send<{ result: { value: string } }>("Runtime.evaluate", { expression: "document.title", returnByValue: true }, sessionId).then((x) => x.result.value, () => ""); return title.startsWith("read "); }, 30_000, () => title);
    assert.equal(title, `read true ${VALUE}`, "the imported cookie and localStorage value are there after the quiet Chrome's stop");
    await until("a second Chrome of the profile", () => r.pids.length >= 2, 30_000, () => JSON.stringify(r.pids));
    assert.notEqual(r.pids.at(-1), quiet, "a new Chrome read them");
  });
});
