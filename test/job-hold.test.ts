// C13, "The job's download from the network": the pure rules of the job's hold (src/service/jobs/hold.ts), with no browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { takeHeld } from "../src/service/jobs/page.ts";
import { tempDir } from "./temp-dirs.ts";
import { cleanName, ECHO_CANCEL_MS, ECHO_MS, EchoBook, fileName, isAttachment, isDownloadResponse, mediaType, plainLength, SAVED_STATUS, shownType } from "../src/service/jobs/hold.ts";

const h = (pairs: Record<string, string>) => Object.entries(pairs).map(([name, value]) => ({ name, value }));

test("a download response: a status that Chrome saves, with an attachment, a type that Chrome does not show, or a type of the kind's capture", () => {
  assert.deepEqual([...SAVED_STATUS], [200, 201, 202, 203, 206]);
  for (const status of [200, 201, 202, 203, 206]) assert.equal(isDownloadResponse({ responseStatusCode: status, responseHeaders: h({ "Content-Disposition": "attachment" }) }), true, String(status));
  for (const status of [204, 205, 301, 404, 500]) assert.equal(isDownloadResponse({ responseStatusCode: status, responseHeaders: h({ "Content-Disposition": "attachment" }) }), false, String(status));
  assert.equal(isDownloadResponse({ responseHeaders: h({ "Content-Disposition": "attachment" }) }), false, "no status: a request or a failed response");
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "content-disposition": 'ATTACHMENT; filename="a.pdf"' }) }), true, "any case");
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Disposition": 'inline; filename="a.pdf"', "Content-Type": "application/pdf" }) }), false);
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": "application/pdf" }) }, ["application/pdf"]), true, "the kind's capture names it");
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: [] }), false, "no Content-Type counts as shown");
  for (const t of ["text/csv", "text/CSV; charset=utf-8", "application/octet-stream", "application/zip", "text/calendar", "image/tiff", "image/jxl"])
    assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": t }) }), true, t);
  for (const t of ["text/html; charset=utf-8", "text/plain", "application/json", "application/ld+json", "application/xml", "image/png", "image/svg+xml", "video/mp4", "application/pdf"])
    assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": t }) }), false, t);
});

test("the main response of a tab that the relay opened for a link with download (C11): any type at a status that Chrome saves, as Chrome's attribute saves it; no other status", () => {
  for (const t of ["text/html; charset=utf-8", "text/plain", "application/pdf", "image/png"]) {
    assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": t }) }, [], true), true, t);
    assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": t }) }, [], false), t.startsWith("application/pdf") ? false : !shownType(mediaType(t)!), `${t}: the plain rule`);
  }
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: [] }, [], true), true, "no Content-Type");
  for (const status of [204, 302, 404, 500]) assert.equal(isDownloadResponse({ responseStatusCode: status, responseHeaders: h({ "Content-Type": "text/html" }) }, [], true), false, String(status));
  assert.equal(isDownloadResponse({ responseHeaders: h({ "Content-Type": "text/html" }) }, [], true), false, "no status: a request");
});

test("Chrome's shown types follow Blink's tables at the tag: the unsupported text types (a bill's CSV among them) are saved, the JSON and feed types are shown", () => {
  for (const t of ["text/csv", "text/x-csv", "text/comma-separated-values", "text/tab-separated-values", "text/tsv", "text/calendar", "text/vcard", "text/rtf", "text/ofx", "text/x-ms-iqy"]) assert.equal(shownType(t), false, t);
  for (const t of ["text/html", "text/css", "text/javascript", "application/javascript", "application/json", "application/vnd.api+json", "application/rss+xml", "application/atom+xml",
    "application/xhtml+xml", "image/avif", "image/x-icon", "multipart/x-mixed-replace", "application/pdf", "audio/flac", "video/webm"]) assert.equal(shownType(t), true, t);
  for (const t of ["application/octet-stream", "application/vnd.ms-excel", "image/heic", "application/x-json", "application/vnd.foo+xml", "application/atom+xmlx", "foo/bar+json", "message/rfc822", "multipart/related", "MULTIPART/Related", "image/jxl"]) assert.equal(shownType(t), false, t);
  assert.deepEqual([mediaType("Text/CSV ; charset=utf-8"), mediaType(""), mediaType("nonsense"), mediaType(null)], ["text/csv", null, null, null]);
  assert.deepEqual([isAttachment("attachment"), isAttachment(" Attachment ; filename=x"), isAttachment("inline"), isAttachment(null)], [true, true, false, false]);
});

test("the file's name: filename* (UTF-8), else filename, else the URL's last segment, else download; cleaned and cut to 200 bytes", () => {
  assert.equal(fileName(h({ "Content-Disposition": "attachment; filename=\"plain.pdf\"; filename*=UTF-8''%C3%A9t%C3%A9.pdf" }), "http://x/y"), "été.pdf");
  assert.equal(fileName(h({ "Content-Disposition": 'attachment; filename="a \\"b\\".pdf"' }), "http://x/y"), "a b.pdf");
  assert.equal(fileName(h({ "Content-Disposition": "attachment; filename=Made-up.pdf" }), "http://x/y"), "Made-up.pdf");
  assert.equal(fileName(h({ "Content-Disposition": "attachment" }), "http://x/a/bill%20march.csv?k=1"), "bill march.csv");
  assert.equal(fileName([], "http://x/"), "download");
  assert.equal(fileName(h({ "Content-Disposition": 'attachment; filename="../../etc/passwd"' }), "http://x/y"), "passwd");
  assert.equal(cleanName("..\\..\\x:*?\"<>|\u0001y.pdf"), "xy.pdf");
  assert.equal(cleanName(" . .hidden"), "hidden");
  assert.equal(cleanName("..."), "download");
  const long = cleanName("é".repeat(150));
  assert.ok(Buffer.byteLength(long) <= 200 && long === "é".repeat(100), "cut at the end of a character");
});

test("a body's plain length: a Content-Length with no content encoding (identity counts as none), else none", () => {
  assert.equal(plainLength(h({ "Content-Length": "5242881" })), 5242881);
  assert.equal(plainLength(h({ "Content-Length": "10", "Content-Encoding": "identity" })), 10);
  assert.equal(plainLength(h({ "Content-Length": "10", "Content-Encoding": "gzip" })), null);
  assert.equal(plainLength(h({ "Content-Length": "ten" })), null);
  assert.equal(plainLength([]), null);
});

test("the echo of a taken or failed response: a download of its URL within 2 s", () => {
  let now = 1_000;
  const book = new EchoBook(() => now);
  assert.deepEqual([ECHO_MS, ECHO_CANCEL_MS], [2_000, 1_000]);
  book.note("http://x/a");
  now += 1_500;
  assert.equal(book.may("http://x/a"), true);
  assert.equal(book.may("http://x/b"), false);
  now += 600;
  assert.equal(book.may("http://x/a"), false, "past 2 s");
});

test("a type that Blink shows is not a download, by the tag's tables and rules: application/*+json is shown, no other generic +json or +xml; MHTML types always download over HTTP", () => {
  for (const t of ["application/vnd.api+json", "application/+json", "application/ld+json", "application/rss+xml", "image/svg+xml"]) assert.equal(shownType(t), true, t);
  for (const t of ["application/vnd.foo+xml", "text/vnd.foo+xml-x", "foo/bar+json", "image/foo+json", "message/rfc822", "multipart/related"]) assert.equal(shownType(t), t.startsWith("text/"), t);
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": "message/rfc822" }) }), true, "MHTML over HTTP");
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": "Multipart/Related; boundary=x" }) }), true, "any case");
  assert.equal(isDownloadResponse({ responseStatusCode: 200, responseHeaders: h({ "Content-Type": "multipart/x-mixed-replace" }) }), false);
});

/** A scripted CDP answer for takeHeld: `reads` are the answers of IO.read in order (an Error rejects). */
function scripted(reads: (Error | { data: string; base64Encoded?: boolean; eof?: boolean } | (() => Promise<unknown>))[], o: { stream?: Error } = {}) {
  const sent: { method: string; params: any }[] = [];
  let i = 0;
  const send = async (method: string, params: any) => {
    sent.push({ method, params });
    if (method === "Fetch.takeResponseBodyAsStream") { if (o.stream) throw o.stream; return { stream: "st" }; }
    if (method === "IO.read") {
      const r = reads[i++];
      if (r instanceof Error) throw r;
      if (typeof r === "function") return r();
      return r;
    }
    return {};
  };
  return { send, sent };
}
const take = (send: Parameters<typeof takeHeld>[0], dir: string, o: Partial<Parameters<typeof takeHeld>[1]> = {}) =>
  takeHeld(send, { requestId: "r1", headers: h({ "Content-Disposition": 'attachment; filename="a.pdf"' }), url: "http://x/a", dir, max: 100, ...o });

test("a failed read gives failed and leaves no file: a stream that errors in the middle, IO.read that rejects at once, a request with no stream, and a write that fails", async () => {
  const dir = tempDir("tjobs-take-failed-");
  const part = { data: Buffer.from("abcd").toString("base64"), base64Encoded: true };
  for (const [why, s] of [["middle", scripted([part, new Error("stream error")])], ["first", scripted([new Error("gone")])], ["no stream", scripted([], { stream: new Error("no body") })],
    ["not data", scripted([{ data: "x", base64Encoded: true, eof: false }, new Error("late")])]] as const) {
    assert.deepEqual(await take(s.send, dir), { failed: true }, why);
    assert.deepEqual(readdirSync(dir), [], `${why}: no partial file`);
    assert.ok(s.sent.some((x) => x.method === "Fetch.failRequest" && x.params.errorReason === "Aborted"), `${why}: the request fails`);
  }
  const missing = join(dir, "no-such-folder");
  assert.deepEqual(await take(scripted([part]).send, missing), { failed: true }, "a file that cannot be made");
});

test("a read that a stop or the capture's end cuts gives stopped, not failed, and leaves no file; also when the cut comes with the last part", async () => {
  const dir = tempDir("tjobs-take-stopped-");
  const part = { data: Buffer.from("abcd").toString("base64"), base64Encoded: true };
  let stop: () => void = () => {};
  const a = scripted([part, () => new Promise((_, rej) => setTimeout(() => rej(new Error("stream closed by the failed request")), 20))]);
  const run = take(a.send, dir, { onStop: (f) => { stop = f; } });
  await new Promise((r) => setTimeout(r, 5));
  stop();
  assert.deepEqual(await run, { stopped: true });
  assert.deepEqual(readdirSync(dir), []);
  let alive = true;
  const b = scripted([() => { alive = false; return Promise.resolve({ ...part, eof: true }); }]);
  assert.deepEqual(await take(b.send, dir, { alive: () => alive }), { stopped: true }, "a take that ends after the capture's end");
  assert.deepEqual(readdirSync(dir), [], "the complete file goes");
  let stop2: () => void = () => {};
  const c = scripted([() => { stop2(); return Promise.resolve({ ...part, eof: true }); }]);
  assert.deepEqual(await take(c.send, dir, { onStop: (f) => { stop2 = f; } }), { stopped: true }, "a stop with the last part");
  assert.deepEqual(readdirSync(dir), []);
});

test("a taken file is new, mode 0600, never over a file: `name (n)` for a name that exists; a body over the limit leaves no file, with a Content-Length or not", async () => {
  const dir = tempDir("tjobs-take-files-");
  const body = (text: string) => ({ data: Buffer.from(text).toString("base64"), base64Encoded: true, eof: true });
  const first = await take(scripted([body("one")]).send, dir);
  const second = await take(scripted([body("two")]).send, dir);
  const third = await take(scripted([body("three")]).send, dir);
  assert.ok("path" in first && "path" in second && "path" in third);
  assert.deepEqual([first, second, third].map((r) => ("path" in r ? r.path.slice(dir.length + 1) : "")), ["a.pdf", "a (1).pdf", "a (2).pdf"]);
  assert.deepEqual([first, second, third].map((r) => ("path" in r ? readFileSync(r.path, "utf8") : "")), ["one", "two", "three"]);
  for (const r of [first, second, third]) assert.equal("path" in r && (statSync(r.path).mode & 0o777), 0o600);
  const before = readdirSync(dir).sort();
  const big = scripted([{ data: Buffer.alloc(60).toString("base64"), base64Encoded: true }, body("x".repeat(60))]);
  assert.deepEqual(await take(big.send, dir), { over: true }, "no Content-Length: the read passes the limit");
  assert.ok(big.sent.some((x) => x.method === "IO.read"));
  const withLength = scripted([body("never read")]);
  assert.deepEqual(await take(withLength.send, dir, { headers: h({ "Content-Length": "101", "Content-Disposition": 'attachment; filename="a.pdf"' }) }), { over: true });
  assert.ok(!withLength.sent.some((x) => x.method === "IO.read" || x.method === "Fetch.takeResponseBodyAsStream"), "no read of a body over the limit by its length");
  assert.deepEqual(readdirSync(dir).sort(), before, "no partial file after file_too_large");
  assert.equal(existsSync(join(dir, "a (3).pdf")), false);
});
