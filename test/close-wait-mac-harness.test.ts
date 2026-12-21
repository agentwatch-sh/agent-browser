// The pure parts of the Mac close-wait check (test/live/close-wait-mac/parts.ts) on Linux: the SOCKS5 stand-in and its
// page server, the pipe's frames, the parse of the service's wait line (from closeFirst itself) and each case's verdict.

import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, type Socket } from "node:net";
import { closeFirst } from "../src/service/unit/close-all.ts";
import { CASES, HOST, KEY, URGENT_MAX_MS, WAIT_MIN_MS, otherExtensions, pageServer, splitFrames, verdict, waitedOf } from "./live/close-wait-mac/parts.ts";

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

test("the CDP pipe's frames: JSON and a NUL, a part with no NUL kept for the next read", () => {
  const a = splitFrames(Buffer.alloc(0), Buffer.from('{"id":1}\0{"id":2}\0{"id"'));
  assert.deepEqual(a.frames, ['{"id":1}', '{"id":2}']);
  const b = splitFrames(a.rest, Buffer.from(':3}\0'));
  assert.deepEqual([b.frames, b.rest.length], [['{"id":3}'], 0]);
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
