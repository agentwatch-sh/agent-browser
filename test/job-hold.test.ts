// C13, "The job's download from the network": the pure rules of the job's hold (src/service/jobs/hold.ts), with no browser.

import { test } from "node:test";
import assert from "node:assert/strict";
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

test("Chrome's shown types follow Blink's tables at the tag: the unsupported text types (a bill's CSV among them) are saved, the JSON and feed types are shown", () => {
  for (const t of ["text/csv", "text/x-csv", "text/comma-separated-values", "text/tab-separated-values", "text/tsv", "text/calendar", "text/vcard", "text/rtf", "text/ofx", "text/x-ms-iqy"]) assert.equal(shownType(t), false, t);
  for (const t of ["text/html", "text/css", "text/javascript", "application/javascript", "application/json", "application/vnd.api+json", "application/rss+xml", "application/atom+xml",
    "application/xhtml+xml", "image/avif", "image/x-icon", "message/rfc822", "multipart/x-mixed-replace", "application/pdf", "audio/flac", "video/webm"]) assert.equal(shownType(t), true, t);
  for (const t of ["application/octet-stream", "application/vnd.ms-excel", "image/heic", "application/x-json"]) assert.equal(shownType(t), false, t);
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
