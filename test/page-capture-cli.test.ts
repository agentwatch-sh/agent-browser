// `agent-browser page-capture` (src/page-capture-cli.ts; the README, "PageCapture without agentwatch"): page-fetch's run
// with the core's step that captures the page, on the fake browser of test/page-fetch-fake-browser.ts. The usage errors
// before Chrome starts, the rules of the new file, the PNG's size from its own header, the cut, the PDF's refusal, the
// exit codes and both output forms. No real Chrome, no network: every host here is a test value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, relative } from "node:path";
import { PassThrough } from "node:stream";
import { crc32 } from "node:zlib";
import { main } from "../src/cli.ts";
import { CAPTURE_MS, capture, MAX_HEIGHT_DEFAULT, pngSize, runPageCaptureCommand, SHOT_MAX_BYTES, writeShot, type PageCaptureDeps } from "../src/page-capture-cli.ts";
import type { Launched } from "../src/page-fetch-cli.ts";
import type { FetchStepPage } from "../src/service/fetch/page-fetch.ts";
import { FakeBrowser } from "./page-fetch-fake-browser.ts";
import { makePdf } from "./pdf-fixture.ts";
import { tempDir } from "./temp-dirs.ts";

const URL1 = "https://pages.example.test/docs/a-secret-path?token=test-query-value#test-fragment";
const RESOLVE = async (h: string) => (h.endsWith(".example.test") ? ["203.0.113.10"] : Promise.reject(new Error("ENOTFOUND")));
const LIST = '{"allow":["pages.example.test/docs","cdn.example.test"]}';
const FETCH_KEYS = ["ok", "url", "title", "status", "kind", "mode", "fallback", "length", "cut", "part", "notes", "blocked", "markdown"];

function io() {
  const out: string[] = [], err: string[] = [];
  const stdout = new PassThrough(), stderr = new PassThrough();
  stdout.on("data", (d) => out.push(String(d)));
  stderr.on("data", (d) => err.push(String(d)));
  return { io: { stdout, stderr, stdin: new PassThrough() }, out: () => out.join(""), err: () => err.join("") };
}
function allowFile(body = LIST): string {
  const file = join(tempDir("ab-page-capture-allow-"), "support-fetch.json");
  writeFileSync(file, body);
  chmodSync(file, 0o600);
  return file;
}
const chunk = (type: string, body: Buffer) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), body])));
  return Buffer.concat([head, body, crc]);
};
/** The signature, an IHDR of `width` by `height` (8-bit RGB) and IEND: a PNG header with no pixels, which is all the size read needs. */
function fakePng(width: number, height: number, pad = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), ...(pad ? [chunk("tEXt", Buffer.alloc(pad, 0x61))] : []), chunk("IEND", Buffer.alloc(0))]);
}

/** The fake browser with the page's layout and Chrome's screenshot; with `pdf`, the main document is that PDF. */
class CaptureBrowser extends FakeBrowser {
  height = 4000;
  png: (clip: { width: number; height: number }) => Buffer = (clip) => fakePng(clip.width, clip.height);
  pdf: Buffer | null = null;
  onCapture: () => void = () => {};
  async send(method: string, params: any = {}, sessionId?: string): Promise<any> {
    if (method === "Page.navigate" && this.pdf) {
      this.sent.push({ method, params, sessionId });
      const url = String(params.url).replace(/#.*$/, "");
      const self = this as any;
      if ((await self.pause(url, "S1", "Document")) === "fail") return { frameId: "F1", errorText: "net::ERR_BLOCKED_BY_CLIENT" };
      self.emit("Fetch.requestPaused", { requestId: "pdf-1", request: { url, method: "GET" }, resourceType: "Document", frameId: "F1", networkId: "pdf-1", responseStatusCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/pdf" }] }, "S1");
      return { frameId: "F1", errorText: "net::ERR_ABORTED" };
    }
    const base = await super.send(method, params, sessionId);
    switch (method) {
      case "Page.getLayoutMetrics": return { cssContentSize: { x: 0, y: 0, width: 1265, height: this.height }, cssLayoutViewport: { clientWidth: 1265, clientHeight: 813 } };
      case "Page.captureScreenshot": this.onCapture(); return { data: this.png(params.clip).toString("base64") };
      case "Fetch.takeResponseBodyAsStream": return { stream: "pdf-stream" };
      case "IO.read": return { base64Encoded: true, data: this.pdf!.toString("base64"), eof: true };
      default: return base;
    }
  }
}

function rig(browser = new CaptureBrowser()) {
  const tmp = tempDir("ab-page-capture-tmp-");
  const out = tempDir("ab-page-capture-out-");
  const launches: { chrome: string; args: string[] }[] = [];
  let closes = 0;
  const signals = new EventEmitter();
  const deps: PageCaptureDeps = {
    tmp, resolve: RESOLVE, signals, exit: () => {},
    limits: { readyMs: 1_500, wholeMs: 4_000, settleMs: 40, quietMs: 10, endMs: 600, receiverMs: 200, goneMs: 150 },
    launch: async (o): Promise<Launched> => { launches.push({ chrome: o.chrome, args: o.args }); return { cdp: browser, close: async () => { closes++; } }; },
  };
  return { browser, deps, tmp, out, shot: join(out, "page.png"), launches, closes: () => closes, signals, profiles: () => readdirSync(tmp) };
}
type Rig = ReturnType<typeof rig>;
const run = (r: Rig, args: string[], json = false) => {
  const o = io();
  const values: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) { const k = args[i].slice(2); if (["json", "help"].includes(k)) values[k] = true; else values[k] = args[++i]; }
    else rest.push(args[i]);
  }
  if (json) values.json = true;
  return runPageCaptureCommand(values, rest, o.io, r.deps).then((code) => ({ code, out: o.out(), err: o.err() }));
};
const sentOf = (r: Rig, method: string) => r.browser.sent.filter((s) => s.method === method);
const methods = (r: Rig) => r.browser.sent.map((s) => s.method);

test("page-capture: a page on the list: exit 0, page-fetch's text and one line with the shot; the PNG is a new file (0600) of Chrome's bytes, taken after the conversion and before the window ends, at 1280 px and the page's height", async () => {
  const r = rig();
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot]);
  assert.equal(a.code, 0, a.out + a.err);
  const png = fakePng(1280, 4000);
  const lines = a.out.split("\n");
  assert.equal(lines.at(-1), "");
  assert.equal(lines.at(-2), `Shot: ${r.shot} (1280x4000 pixels, ${png.length} bytes)`);
  assert.match(a.out, /^URL: https:\/\/pages\.example\.test\/docs\/a-secret-path\?token=test-query-value\nTitle: A test page\nStatus: 200\nKind: html\nMode: main\nLength: \d+ characters\nFetch list: strict \(0 requests blocked\)\n\n# A test page\n/);
  assert.deepEqual(readFileSync(r.shot), png);
  assert.equal(statSync(r.shot).mode & 0o777, 0o600);
  assert.deepEqual(sentOf(r, "Page.captureScreenshot").map((s) => [s.params, s.sessionId]), [[{ format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: 4000, scale: 1 } }, "S1"]]);
  const m = methods(r);
  const convert = r.browser.sent.findIndex((s) => s.method === "Runtime.evaluate" && String(s.params.expression).includes("/*aw-fetch:convert*/"));
  assert.ok(convert >= 0 && convert < m.indexOf("Page.getLayoutMetrics") && m.indexOf("Page.captureScreenshot") < m.indexOf("Target.disposeBrowserContext"), m.join(", "));
  assert.ok(!m.some((x) => x.startsWith("Input.") || x.startsWith("Emulation.")), "no input, no emulation");
  assert.deepEqual(r.browser.disposed, ["CTX"]);
  assert.equal(r.closes(), 1);
  assert.deepEqual(r.profiles(), [], "the profile folder is gone");
  assert.ok(a.err.startsWith("page-fetch: profile "), "the profile line of page-fetch");
  assert.match(a.err, /\npage-fetch: scope page-capture, host pages\.example\.test, result ok, /);
  assert.equal(r.launches[0].chrome, "/usr/bin/chromium");
  assert.ok(r.launches[0].args.includes("--window-size=1280,900"));
});

test("page-capture --json: page-fetch's keys, then checkPage and shot {path, bytes, width, height, cut}; a relative --shot gives the absolute path; a check page gets its PNG too, with checkPage true", async () => {
  const r = rig();
  r.browser.status = 403;
  r.browser.title = "Security Verification";
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", relative(process.cwd(), r.shot)], true);
  assert.equal(a.code, 0, a.out + a.err);
  assert.equal(a.out.split("\n").length, 2, "one line");
  const d = JSON.parse(a.out);
  assert.deepEqual(Object.keys(d), [...FETCH_KEYS, "checkPage", "shot", "assets"]);
  assert.equal(d.checkPage, true);
  assert.deepEqual(d.notes, ["Note: the page looks like a bot check page; its content is the check, not the page."]);
  assert.deepEqual(d.shot, { path: r.shot, bytes: fakePng(1280, 4000).length, width: 1280, height: 4000, cut: false });
  assert.ok(existsSync(r.shot));
  const b = rig();
  const c = await run(b, [URL1, "--allow-file", allowFile(), "--shot", b.shot], true);
  assert.equal(JSON.parse(c.out).checkPage, false);
});

test("page-capture: a page taller than --max-height is cut at it (the default 10000), and the answer says so; the PNG's size comes from its own IHDR, not from the page's metrics", async () => {
  const r = rig();
  r.browser.height = 20_000.4;
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot, "--max-height", "5000"], true);
  assert.equal(a.code, 0, a.out + a.err);
  assert.equal(sentOf(r, "Page.captureScreenshot")[0].params.clip.height, 5000);
  assert.deepEqual([JSON.parse(a.out).shot.height, JSON.parse(a.out).shot.cut], [5000, true]);
  const t = rig();
  t.browser.height = 12_000;
  const b = await run(t, [URL1, "--allow-file", allowFile(), "--shot", t.shot]);
  assert.equal(sentOf(t, "Page.captureScreenshot")[0].params.clip.height, MAX_HEIGHT_DEFAULT);
  assert.match(b.out, new RegExp(`\\nShot: ${t.shot.replace(/[.]/g, "\\.")} \\(1280x10000 pixels, \\d+ bytes; the page is taller: cut at --max-height 10000\\)\\n$`));
  // A page of exactly the limit is not cut; a part of a pixel counts as one.
  const u = rig();
  u.browser.height = 16_383.2;
  const c = JSON.parse((await run(u, [URL1, "--allow-file", allowFile(), "--shot", u.shot, "--max-height", "16384"], true)).out);
  assert.deepEqual([sentOf(u, "Page.captureScreenshot")[0].params.clip.height, c.shot.cut], [16_384, false]);
  // Chrome's PNG says 1280 by 777: the answer has that size.
  const v = rig();
  v.browser.png = () => fakePng(1280, 777);
  const e = JSON.parse((await run(v, [URL1, "--allow-file", allowFile(), "--shot", v.shot], true)).out);
  assert.deepEqual([e.shot.width, e.shot.height], [1280, 777]);
});

test("page-capture: a capture that fails exits 3 (capture_failed) with no file: no PNG, too large, slow, Chrome's error, no height; the window and Chrome end, and the profile goes", async () => {
  const cases: [string, (r: Rig) => void, RegExp][] = [
    ["no PNG", (r) => { r.browser.png = () => Buffer.from("GIF89a and more bytes of a test image that is no PNG at all"); }, /^Not captured \(capture_failed\): Chrome's image is no PNG\.$/],
    ["too large", (r) => { r.deps.maxBytes = 1024 * 1024; r.browser.png = (c) => fakePng(c.width, c.height, 1024 * 1024); }, /^Not captured \(capture_failed\): The image is larger than 1 MiB; a smaller --max-height gives a smaller one\.$/],
    ["slow", (r) => { r.deps.captureMs = 200; r.browser.hang.add("Page.captureScreenshot"); }, /^Not captured \(capture_failed\): The capture did not finish within 0\.2 s\.$/],
    ["error", (r) => { r.browser.failing.add("Page.captureScreenshot"); }, /^Not captured \(capture_failed\): Chrome could not capture the page\.$/],
    ["no height", (r) => { r.browser.height = 0; }, /^Not captured \(capture_failed\): The page gave no height\.$/],
  ];
  for (const [name, set, re] of cases) {
    const r = rig();
    set(r);
    const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot], true);
    assert.equal(a.code, 3, `${name}: ${a.out}${a.err}`);
    const d = JSON.parse(a.out);
    assert.deepEqual(Object.keys(d), ["ok", "code", "message"], name);
    assert.deepEqual([d.ok, d.code], [false, "capture_failed"], name);
    assert.match(d.message, re, name);
    assert.equal(existsSync(r.shot), false, `${name}: no file`);
    assert.deepEqual(r.browser.disposed, ["CTX"], `${name}: the window ends`);
    assert.equal(r.closes(), 1, name);
    assert.deepEqual(r.profiles(), [], name);
  }
  // The text form: the sentence on standard output.
  const r = rig();
  r.browser.failing.add("Page.captureScreenshot");
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot]);
  assert.deepEqual([a.code, a.out], [3, "Not captured (capture_failed): Chrome could not capture the page.\n"]);
});

test("page-capture: a write that fails exits 3 (write_failed): a failure after the open leaves no file; a file that came to the path during the fetch stays as it is", async () => {
  const r = rig();
  r.deps.put = (fd, buf, at) => { if (at > 0) throw Object.assign(new Error("a test write error"), { code: "EIO" }); return writeSync(fd, buf, 0, 10); };
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot], true);
  assert.equal(a.code, 3, a.out + a.err);
  assert.deepEqual(JSON.parse(a.out), { ok: false, code: "write_failed", message: "Not captured (write_failed): The PNG could not be written (EIO)." });
  assert.equal(existsSync(r.shot), false, "the file of the failed write goes");
  const s = rig();
  s.browser.onCapture = () => writeFileSync(s.shot, "another program's file");
  const b = await run(s, [URL1, "--allow-file", allowFile(), "--shot", s.shot]);
  assert.deepEqual([b.code, b.out], [3, "Not captured (write_failed): The PNG could not be written (EEXIST).\n"]);
  assert.equal(readFileSync(s.shot, "utf8"), "another program's file");
});

test("page-capture: a PDF is refused (exit 1, code pdf) with no capture and no file; a URL off the list is page-fetch's refusal (exit 1) with no Chrome", async () => {
  const r = rig();
  r.browser.pdf = makePdf([["PDF-TEXT: a line of the capture test."]]);
  const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot], true);
  assert.equal(a.code, 1, a.out + a.err);
  assert.deepEqual(JSON.parse(a.out), { ok: false, code: "pdf", message: "Not captured (pdf): The URL gives a PDF; page-capture captures only an HTML page (page-fetch reads a PDF's text)." });
  assert.ok(methods(r).includes("IO.read"), "the core read the PDF");
  assert.ok(!methods(r).includes("Page.captureScreenshot") && !methods(r).includes("Page.getLayoutMetrics"), "no capture");
  assert.equal(existsSync(r.shot), false);
  assert.deepEqual(r.profiles(), []);
  const o = rig();
  const b = await run(o, ["https://other.example.test/x?token=test-query-value", "--allow-file", allowFile(), "--shot", o.shot]);
  assert.deepEqual([b.code, b.out], [1, "Not fetched (refused): The URL is not on the fetch list in support-fetch.json.\n"]);
  assert.equal(o.launches.length, 0);
  assert.equal(existsSync(o.shot), false);
});

test("page-capture: a signal while it captures ends Chrome and the window; exit 1 (unavailable), no file, no profile folder", async () => {
  const r = rig();
  r.browser.hang.add("Page.captureScreenshot");
  const p = run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot], true);
  for (let i = 0; i < 200 && !methods(r).includes("Page.captureScreenshot"); i++) await new Promise((x) => setTimeout(x, 20));
  r.signals.emit("SIGTERM");
  r.browser.crash();
  const a = await p;
  assert.equal(a.code, 1, a.out + a.err);
  assert.deepEqual(JSON.parse(a.out), { ok: false, code: "unavailable", message: "Not fetched (unavailable): The fetch ended: page-capture stopped at SIGTERM." });
  assert.equal(existsSync(r.shot), false);
  assert.deepEqual(r.profiles(), []);
  assert.equal(r.signals.listenerCount("SIGTERM"), 0);
});

test("page-capture's usage errors (exit 2, before Chrome starts): --shot missing or empty, a path that exists (a file, a folder, a symbolic link, a dangling one), a missing folder, a folder that is a file, a control character, a bad --max-height, page-fetch's own errors, a flag of another command", async () => {
  const d = tempDir("ab-page-capture-usage-");
  const file = join(d, "there.png"); writeFileSync(file, "x");
  const folder = join(d, "folder"); mkdirSync(folder);
  const link = join(d, "link.png"); symlinkSync(file, link);
  const dangling = join(d, "dangling.png"); symlinkSync(join(d, "none-yet.png"), dangling);
  const list = allowFile();
  const ok = join(d, "new.png");
  const cases: [string[], RegExp][] = [
    [[URL1, "--allow-file", list], /^--shot is required: the new file of the PNG; usage: agent-browser page-capture <url> --allow-file FILE --shot FILE/],
    [[URL1, "--allow-file", list, "--shot", ""], /^--shot is required/],
    [[URL1, "--allow-file", list, "--shot", file], /^--shot: something is at that path already \(a file, a folder or a symbolic link\); page-capture never overwrites$/],
    [[URL1, "--allow-file", list, "--shot", folder], /something is at that path already/], [[URL1, "--allow-file", list, "--shot", link], /something is at that path already/],
    [[URL1, "--allow-file", list, "--shot", dangling], /something is at that path already/],
    [[URL1, "--allow-file", list, "--shot", join(d, "no-folder", "a.png")], /^--shot: its folder does not exist or is not a folder$/],
    [[URL1, "--allow-file", list, "--shot", join(file, "a.png")], /^--shot: its folder does not exist or is not a folder$/],
    [[URL1, "--allow-file", list, "--shot", join(d, "two\nlines.png")], /^--shot: the path holds a control character$/],
    [[URL1, "--allow-file", list, "--shot", ok, "--max-height", "0"], /^--max-height must be a whole number from 1 to 16384$/],
    [[URL1, "--allow-file", list, "--shot", ok, "--max-height", "16385"], /--max-height must be/], [[URL1, "--allow-file", list, "--shot", ok, "--max-height", "1.5"], /--max-height must be/],
    [[URL1, "--allow-file", list, "--shot", ok, "--max-height", "-3"], /--max-height must be/],
    [[URL1, "--shot", ok], /^--allow-file is required: page-capture fetches only what its allow file lists; usage: agent-browser page-capture/],
    [[URL1, URL1, "--allow-file", list, "--shot", ok], /^usage: agent-browser page-capture/],
    [[URL1, "--allow-file", list, "--shot", ok, "--mode", "all"], /--mode must be main or whole/],
    [[URL1, "--allow-file", list, "--shot", ok, "--cdp-url", "x"], /^--cdp-url is not an option of page-capture; usage: agent-browser page-capture/],
    [[URL1, "--allow-file", join(d, "none.json"), "--shot", ok], /the allow file does not exist/],
  ];
  for (const [args, re] of cases) {
    const r = rig();
    const a = await run(r, args);
    assert.equal(a.code, 2, args.join(" "));
    assert.match(a.err.replace(/^agent-browser: /, "").replace(/\n$/, ""), re, args.join(" "));
    assert.equal(a.out, "");
    assert.equal(r.launches.length, 0, `${args.join(" ")}: no Chrome`);
    assert.deepEqual(r.profiles(), []);
    const j = await run(rig(), args, true);
    assert.equal(j.code, 2);
    const doc = JSON.parse(j.out);
    assert.deepEqual([doc.ok, doc.code, Object.keys(doc)], [false, "usage", ["ok", "code", "message"]]);
  }
  assert.equal(existsSync(join(d, "none-yet.png")), false, "the dangling link's target was not made");
  assert.equal(existsSync(ok), false);
});

test("the new file: mode 0600 under umask 0 and under umask 0277; never a file, a symbolic link or a dangling one that is there; after a failure past the open only the file that the open made goes", () => {
  const d = tempDir("ab-page-capture-write-");
  const png = fakePng(1280, 10);
  for (const mask of [0, 0o277]) {
    const old = process.umask(mask);
    try {
      const p = join(d, `umask-${mask.toString(8)}.png`);
      writeShot(p, png);
      assert.equal(statSync(p).mode & 0o777, 0o600, mask.toString(8));
      assert.deepEqual(readFileSync(p), png);
    } finally { process.umask(old); }
  }
  // Through the command under umask 0 too.
  const r = rig();
  const old = process.umask(0);
  const done = run(r, [URL1, "--allow-file", allowFile(), "--shot", r.shot]).finally(() => process.umask(old));
  const there = join(d, "there.png"); writeFileSync(there, "old");
  const link = join(d, "link.png"); symlinkSync(there, link);
  const dangling = join(d, "dangling.png"); symlinkSync(join(d, "target.png"), dangling);
  for (const p of [there, link, dangling]) assert.throws(() => writeShot(p, png), (e: NodeJS.ErrnoException) => e.code === "EEXIST", p);
  assert.equal(readFileSync(there, "utf8"), "old");
  assert.equal(existsSync(join(d, "target.png")), false);
  // A failure after a part of the write: the file goes, and the error comes back.
  const failed = join(d, "failed.png");
  assert.throws(() => writeShot(failed, png, (fd, b, at) => { if (at) throw new Error("a test write error"); return writeSync(fd, b, 0, 8); }), /a test write error/);
  assert.equal(existsSync(failed), false);
  assert.throws(() => writeShot(failed, png, () => 0), /the write wrote nothing/);
  assert.equal(existsSync(failed), false);
  // Another program's file that replaced ours during the write stays.
  const swapped = join(d, "swapped.png"), other = join(d, "other.png");
  writeFileSync(other, "another program's file");
  assert.throws(() => writeShot(swapped, png, () => { renameSync(other, swapped); throw new Error("a test write error"); }));
  assert.equal(readFileSync(swapped, "utf8"), "another program's file");
  assert.ok(lstatSync(swapped).isFile());
  return done.then((a) => {
    assert.equal(a.code, 0, a.out + a.err);
    assert.equal(statSync(r.shot).mode & 0o777, 0o600);
  });
});

test("--shot in a folder that this user cannot write (0500): a usage error (exit 2) before Chrome starts", { skip: process.getuid?.() === 0 ? "root passes the access check" : false }, async () => {
  const d = tempDir("ab-page-capture-ro-");
  const folder = join(d, "read-only");
  mkdirSync(folder);
  chmodSync(folder, 0o500);
  try {
    for (const json of [false, true]) {
      const r = rig();
      const a = await run(r, [URL1, "--allow-file", allowFile(), "--shot", join(folder, "page.png")], json);
      assert.equal(a.code, 2, a.out + a.err);
      const message = json ? JSON.parse(a.out).message : a.err.replace(/^agent-browser: /, "").replace(/\n$/, "");
      assert.equal(message, "--shot: this user cannot write a file in its folder");
      assert.equal(r.launches.length, 0, "no Chrome");
      assert.deepEqual(r.profiles(), []);
    }
    assert.deepEqual(readdirSync(folder), []);
  } finally { chmodSync(folder, 0o700); }
});

test("the new file after a failed fstat: no device and inode to compare, so nothing goes (a file at the path may not be ours), and the error comes back", () => {
  const p = join(tempDir("ab-page-capture-fstat-"), "page.png");
  const original = fs.fstatSync;
  fs.fstatSync = (() => { throw Object.assign(new Error("a test fstat error"), { code: "EIO" }); }) as typeof fs.fstatSync;
  syncBuiltinESMExports();
  try { assert.throws(() => writeShot(p, fakePng(1280, 10)), (e: NodeJS.ErrnoException) => e.code === "EIO"); }
  finally { fs.fstatSync = original; syncBuiltinESMExports(); }
  assert.ok(lstatSync(p).isFile(), "the file at the path stays");
  assert.equal(statSync(p).size, 0, "nothing was written");
});

test("the PNG's size: from its IHDR, after the signature; bytes that are no PNG fail", () => {
  assert.deepEqual(pngSize(fakePng(1280, 16384)), { width: 1280, height: 16384 });
  const bad = fakePng(1280, 10);
  bad[1] = 0x51;
  assert.throws(() => pngSize(bad), /Chrome's image is no PNG/);
  assert.throws(() => pngSize(fakePng(1280, 10).subarray(0, 30)), /no PNG/);
  const noIhdr = fakePng(1280, 10);
  noIhdr.write("IHDX", 12, "latin1");
  assert.throws(() => pngSize(noIhdr), /no PNG/);
  assert.throws(() => pngSize(fakePng(0, 10)), /no PNG/);
});

test("the step itself: no command for a PDF; the clip at 1280 px; a base64 text past the cap is refused before its decode", async () => {
  const sent: string[] = [];
  const page = (kind: "html" | "pdf", data: string, height = 300): FetchStepPage => ({ kind, send: async (m: string) => { sent.push(m); return m === "Page.getLayoutMetrics" ? { cssContentSize: { height } } : { data }; } });
  assert.equal(await capture(page("pdf", ""), 100), null);
  assert.deepEqual(sent, []);
  const s = await capture(page("html", fakePng(1280, 100).toString("base64"), 250.5), 100);
  assert.deepEqual([s!.width, s!.height, s!.cut], [1280, 100, true]);
  await assert.rejects(capture(page("html", "A".repeat(4000)), 100, 1000), /The image is larger than/);
  await assert.rejects(capture(page("html", ""), 100), /Chrome gave no image/);
  assert.equal(CAPTURE_MS, 30_000);
  assert.equal(SHOT_MAX_BYTES, 32 * 1024 * 1024);
});

test("page-capture through the CLI: its flags only for it, page-fetch's for both; a parser error in its JSON form; the help names it", async () => {
  const list = allowFile();
  const out = tempDir("ab-page-capture-cli-");
  const a = io();
  assert.equal(await main(["page-capture", "https://other.example.test/", "--allow-file", list, "--shot", join(out, "a.png")], a.io), 1);
  assert.equal(a.out(), "Not fetched (refused): The URL is not on the fetch list in support-fetch.json.\n");
  for (const args of [["tabs", "--shot", "x.png"], ["status", "--max-height", "5"]]) {
    const d = io();
    assert.equal(await main([...args, "--json"], d.io), 2, args.join(" "));
    assert.match(JSON.parse(d.out()).error.message, /is only for page-capture, not (tabs|status)/);
  }
  const f = io();
  assert.equal(await main(["page-fetch", "https://pages.example.test/docs/", "--allow-file", list, "--shot", join(out, "b.png"), "--json"], f.io), 2);
  assert.match(JSON.parse(f.out()).message, /^--shot is not an option of page-fetch/);
  const g = io();
  assert.equal(await main(["tabs", "--allow-file", list, "--json"], g.io), 2);
  assert.match(JSON.parse(g.out()).error.message, /^--allow-file is only for page-fetch and page-capture, not tabs/);
  const p = io();
  assert.equal(await main(["page-capture", URL1, "--shot"], p.io), 2);
  const q = io();
  assert.equal(await main(["page-capture", URL1, "--shot", "--json"], q.io), 2);
  assert.deepEqual(Object.keys(JSON.parse(q.out())), ["ok", "code", "message"], "page-capture's own JSON form for a parser error");
  const h = io();
  assert.equal(await main(["--help"], h.io), 0);
  assert.match(h.out(), /\npage-capture <url> --allow-file FILE --shot FILE \[--max-height N\]/);
  assert.equal(readdirSync(out).length, 0);
});
