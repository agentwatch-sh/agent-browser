// The pure parts of the Mac close-wait check (test/live/close-wait-mac/parts.ts) on Linux: the CLI and the --state
// folder's rule, the SOCKS5 stand-in and its page server, the parse of the service's wait line (from closeFirst itself),
// each case's verdict and the line of a missing template.

import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, type Socket } from "node:net";
import { closeFirst } from "../src/service/unit/close-all.ts";
import { CASES, HOST, KEY, MARK, URGENT_MAX_MS, USAGE, WAIT_MIN_MS, holdsArg, otherExtensions, pageServer, parseCli, stateRefusal, templateMissing, verdict, waitedOf } from "./live/close-wait-mac/parts.ts";

/** One request through the stand-in, as Chrome sends it with --proxy-server=socks5://: the reply code and the answer. */
async function viaSocks(port: number, host: string, request: string): Promise<{ code: number; answer: string }> {
  const s: Socket = connect(port, "127.0.0.1");
  let got = Buffer.alloc(0);
  const wait = (n: number) => new Promise<void>((resolve, reject) => {
    const check = () => { if (got.length >= n) { s.off("data", on); resolve(); } };
    const on = (d: Buffer) => { got = Buffer.concat([got, d]); check(); };
    s.on("data", on);
    s.once("close", () => (got.length >= n ? resolve() : reject(new Error("closed"))));
    check();
  });
  await new Promise<void>((r) => s.once("connect", () => r()));
  s.write(Buffer.from([5, 1, 0]));
  await wait(2);
  assert.deepEqual([...got.subarray(0, 2)], [5, 0], "no auth");
  got = got.subarray(2);
  const name = Buffer.from(host, "latin1");
  s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([0, 80])]));
  await wait(10);
  const code = got[1];
  got = got.subarray(10);
  if (code !== 0) { s.destroy(); return { code, answer: "" }; }
  s.write(request);
  await new Promise<void>((r) => { s.on("data", (d: Buffer) => { got = Buffer.concat([got, d]); }); s.once("close", () => r()); });
  return { code, answer: got.toString("utf8") };
}

const get = (path: string, cookie?: string) => `GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}Connection: close\r\n\r\n`;

test("the check's SOCKS5 stand-in serves only close-wait.test: the set page's cookie and script, the mark, the read and its report", async () => {
  const srv = pageServer();
  try {
    const port = await srv.proxy.start();
    assert.equal(srv.proxy.listening(), true);
    const set = await viaSocks(port, HOST, get("/set?c=idle&v=0123456789ab"));
    assert.match(set.answer, /^HTTP\/1\.1 200 /);
    assert.match(set.answer, /\r\nset-cookie: cw_idle=0123456789ab; Max-Age=86400; Path=\/\r\n/i);
    assert.ok(set.answer.includes(`localStorage.setItem("cw_idle", "0123456789ab")`) && set.answer.includes(`fetch("/done?c=idle")`));
    assert.match((await viaSocks(port, HOST, get("/set?c=idle&v=x"))).answer, /^HTTP\/1\.1 400 /, "a value of another form");
    const marked = srv.done("idle", 2_000);
    assert.match((await viaSocks(port, HOST, get("/done?c=idle"))).answer, /^HTTP\/1\.1 204 /);
    assert.equal(await marked, true);
    assert.match((await viaSocks(port, HOST, get("/read?c=idle", "a=1; cw_idle=0123456789ab"))).answer, /fetch\("\/report\?c=idle"/);
    const body = JSON.stringify({ storage: "0123456789ab" });
    await viaSocks(port, HOST, `POST /report?c=idle HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
    assert.deepEqual(await srv.report("idle", 2_000), { cookie: "0123456789ab", storage: "0123456789ab" });
    // A read with no cookie and a page with no value.
    await viaSocks(port, HOST, get("/read?c=stop"));
    const none = JSON.stringify({ storage: null });
    await viaSocks(port, HOST, `POST /report?c=stop HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: ${none.length}\r\nConnection: close\r\n\r\n${none}`);
    assert.deepEqual(await srv.report("stop", 2_000), { cookie: null, storage: null });
    assert.equal(await srv.report("other", 50), null, "no report in time");
    // Every other name gets the SOCKS5 refusal, and the stand-in passes nothing on.
    assert.equal((await viaSocks(port, "example.com", get("/"))).code, 2);
    await srv.proxy.stop();
    assert.equal(srv.proxy.listening(), false);
  } finally { await srv.proxy.stop(); srv.close(); }
});

test("the CLI: setup or run, then --state <dir> with ~ expanded and the path resolved; any other form is the usage", () => {
  const home = "/example/u", cwd = "/example/u/src";
  assert.deepEqual(parseCli(["setup", "--state", "~/cw"], home, cwd), { mode: "setup", state: "/example/u/cw" });
  assert.deepEqual(parseCli(["run", "--state", "~"], home, cwd), { mode: "run", state: "/example/u" });
  assert.deepEqual(parseCli(["run", "--state", "a/../cw/"], home, cwd), { mode: "run", state: "/example/u/src/cw" });
  assert.deepEqual(parseCli(["run", "--state", "~x/cw"], home, cwd), { mode: "run", state: "/example/u/src/~x/cw" }, "only ~ and ~/ expand");
  assert.deepEqual(parseCli(["run", "--state", "/tmp/s"], home, cwd), { mode: "run", state: "/tmp/s" });
  for (const argv of [[], ["run"], ["setup", "--state"], ["run", "--state", ""], ["check", "--state", "/s"], ["run", "--state", "/s", "x"], ["--state", "/s", "run"], ["run", "--state=/s"], ["run", "-s", "/s"]]) {
    assert.deepEqual(parseCli(argv, home, cwd), { refusal: USAGE }, JSON.stringify(argv));
  }
});

test("the --state folder's rule: never in agentwatch's folders or Application Support (any case); new, empty or the check's own", () => {
  const home = "/example/u", used = "--state must be a new or empty folder, or a folder that this check used before (its mark file)";
  assert.equal(stateRefusal("/example/u/cw", home, null), null, "a new folder");
  assert.equal(stateRefusal("/example/u/cw", home, { dir: true, entries: [], mark: false }), null, "an empty folder");
  assert.equal(stateRefusal("/example/u/cw", home, { dir: true, entries: [MARK, "blanket-template", "agent-package-blanket"], mark: true }), null, "the check's own");
  assert.equal(stateRefusal("/example/u/cw", home, { dir: true, entries: ["notes.txt"], mark: false }), used);
  assert.equal(stateRefusal("/example/u/cw", home, { dir: false, entries: [], mark: false }), used, "a file or a link");
  assert.equal(stateRefusal("/example/u/cw", home, { dir: false, entries: [], mark: true }), used, "a link to the check's own folder");
  for (const [state, forbidden] of [
    ["/example/u/.local/share/agentwatch-browser", "/example/u/.local/share/agentwatch-browser"],
    ["/example/u/.config/agentwatch/cw", "/example/u/.config/agentwatch"],
    ["/example/u/Library/Application Support/Google/Chrome", "/example/u/Library/Application Support"],
    ["/example/u/library/application support/cw", "/example/u/Library/Application Support"],
  ]) assert.equal(stateRefusal(state, home, null), `--state may not be in ${forbidden}`, state);
  assert.equal(stateRefusal("/example/u/.config/agentwatch-cw", home, null), null, "a neighbour of a forbidden folder");
  assert.equal(stateRefusal("/example/u/.config/agentwatch", home, { dir: true, entries: [MARK], mark: true }), "--state may not be in /example/u/.config/agentwatch", "a mark does not open a forbidden folder");
});

test("run's line with no template: checkLoad's why, the disable reasons, and for another extension each one", () => {
  const tail = "; run 'setup --state /example/u/cw' with the operator at the Mac once";
  assert.equal(templateMissing({ ok: false, why: "none" }, [], "/example/u/cw"), `template-missing: none${tail}`);
  assert.equal(templateMissing({ ok: false, why: "off", reasons: [1, 8] }, [], "/example/u/cw"), `template-missing: off (disable reasons 1, 8)${tail}`);
  assert.equal(templateMissing({ ok: false, why: "other" }, ["x (location 6, Docs)", "y (location none)"], "/example/u/cw"), `template-missing: other: other extensions x (location 6, Docs); y (location none)${tail}`);
  assert.equal(templateMissing({ ok: false, why: "other" }, [], "/example/u/cw"), `template-missing: other: other extensions none listed${tail}`);
  assert.equal(templateMissing({ ok: false, why: "other" }, null, "/example/u/cw"), `template-missing: other: a preference file is unreadable${tail}`);
  assert.equal(templateMissing({ ok: false, why: "none" }, null, "/example/u/cw"), `template-missing: none${tail}`, "the hint only for other");
  assert.equal(templateMissing({ ok: false, why: "dev" }, ["x (location 6)"], "/example/u/cw"), `template-missing: dev${tail}`, "the list only for other");
});

test("waitedOf reads the service's own wait line of closeFirst, for the check's key only", async () => {
  const lines: string[] = [];
  let now = 0;
  const run = (who: string) => closeFirst({ link: null, alive: () => true, who, log: (l) => lines.push(l), clock: () => now, sleep: async (ms) => { now += ms; },
    mac: { why: "idle", last: () => ({ ago: 1_500, what: "its last use" }), cut: () => false } });
  await run(`profile ${KEY}`);
  assert.equal(waitedOf(lines), 30);
  assert.equal(waitedOf(lines, "other.key"), null);
  lines.length = 0;
  await run("profile other.key");
  assert.equal(waitedOf(lines), null);
});

test("each case's verdict: the idle stop must wait and keep both; the urgent stop must not wait, and its line says whether the cookie was lost", () => {
  const [idle, stop] = CASES;
  const v = "0123456789ab";
  assert.deepEqual(verdict({ c: idle, value: v, stopMs: 29_600, waitedS: 28, report: { cookie: v, storage: v } }), { pass: true, line: "case idle: the stop took 29.6 s (the service waited 28 s); cookie kept; localStorage kept: PASS" });
  assert.equal(verdict({ c: idle, value: v, stopMs: 29_600, waitedS: 28, report: { cookie: null, storage: v } }).pass, false, "a lost cookie");
  assert.equal(verdict({ c: idle, value: v, stopMs: WAIT_MIN_MS - 1, waitedS: 28, report: { cookie: v, storage: v } }).pass, false, "too short a stop");
  assert.equal(verdict({ c: idle, value: v, stopMs: 29_600, waitedS: null, report: { cookie: v, storage: v } }).pass, false, "no line of the wait");
  assert.equal(verdict({ c: idle, value: v, stopMs: 29_600, waitedS: 28, report: null }).line, "case idle: the stop took 29.6 s (the service waited 28 s); cookie not read; localStorage not read: FAIL");
  assert.deepEqual(verdict({ c: stop, value: v, stopMs: 1_200, waitedS: null, report: { cookie: null, storage: v } }), { pass: true, line: "case stop (urgent): the stop took 1.2 s (no wait); cookie lost, as expected with no wait; localStorage kept: PASS" });
  assert.match(verdict({ c: stop, value: v, stopMs: 1_200, waitedS: null, report: { cookie: v, storage: v } }).line, /cookie kept \(Chrome wrote it within the stop; the control shows no loss this time\); localStorage kept: PASS$/);
  assert.equal(verdict({ c: stop, value: v, stopMs: URGENT_MAX_MS, waitedS: null, report: { cookie: null, storage: v } }).pass, false, "an urgent stop that took too long");
  assert.equal(verdict({ c: stop, value: v, stopMs: 1_200, waitedS: 29, report: { cookie: null, storage: v } }).pass, false, "an urgent stop that waited");
});

test("a template refused for another extension names each one: not the receiver, not Chrome's own, each once", () => {
  const receiver = "a".repeat(32), docs = "b".repeat(32), own = "c".repeat(32), bare = "d".repeat(32);
  const secure = { extensions: { settings: { [receiver]: { location: 4 }, [docs]: { location: 6, manifest: { name: "Docs Offline" } }, [own]: { location: 5 } } } };
  const prefs = { extensions: { settings: { [docs]: { location: 6 }, [bare]: { ack_external: true } } } };
  assert.deepEqual(otherExtensions([secure, prefs, null, { extensions: {} }], receiver, [5, 10]), [`${docs} (location 6, Docs Offline)`, `${bare} (location none)`]);
  assert.deepEqual(otherExtensions([prefs, secure], receiver, [5, 10]), [`${docs} (location 6, Docs Offline)`, `${bare} (location none)`], "the named entry wins in either order");
  assert.deepEqual(otherExtensions([{ extensions: { settings: { [receiver]: { location: 4 }, [own]: { location: 10 } } } }], receiver, [5, 10]), []);
  assert.deepEqual(otherExtensions([{ extensions: { settings: [{ location: 6 }] } }], receiver, [5, 10]), [], "an array is no settings object");
});

test("setup's sweep: the template's --user-data-dir=<profile> only as a whole argument of ps's line", () => {
  const arg = "--user-data-dir=/example/u/cw/blanket-template/profile";
  const app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  assert.equal(holdsArg(`${app} ${arg} --no-first-run`, arg), true);
  assert.equal(holdsArg(`${app} --no-first-run ${arg}`, arg), true, "at the end");
  assert.equal(holdsArg(`${app} ${arg}-x --no-first-run`, arg), false, "a sibling folder");
  assert.equal(holdsArg(`${app} ${arg}/Default`, arg), false, "a folder in it");
  assert.equal(holdsArg(`${app} x${arg}`, arg), false, "inside another argument");
  assert.equal(holdsArg(`${app} ${arg}-x ${arg}`, arg), true, "a later whole one");
  assert.equal(holdsArg(`${app} --database=/example/u/cw/blanket-template/profile/Crashpad`, arg), false);
  const spaced = "--user-data-dir=/example/u/my cw/blanket-template/profile";
  assert.equal(holdsArg(`${app} ${spaced} --type=renderer`, spaced), true, "a path with a space");
});
