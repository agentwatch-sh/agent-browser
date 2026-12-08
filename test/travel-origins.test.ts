// The travel's origins (the Mac profiles design, 6.2; C12, the travel: the export and the import): each repo profile's
// <state>/profiles/<key>/origins.json, originOf, cookieOrigins, and the model's onCommitted hook. The fake receiver of
// fake-bridge.ts stands in for Chrome; no browser runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cookieOrigins, originOf, ORIGINS_FILE, ORIGINS_MAX, ORIGINS_READ, ProfileOrigins } from "../src/service/travel/origins.ts";
import { harness, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const read = (dir: string) => JSON.parse(readFileSync(join(dir, ORIGINS_FILE), "utf8"));

test("the values: origins.json keeps 512 origins, a travel reads the 64 newest", () => {
  assert.deepEqual([ORIGINS_FILE, ORIGINS_MAX, ORIGINS_READ], ["origins.json", 512, 64]);
});

test("`https://a.example/x?q=1#f` gives `https://a.example`: the URL parser's origin, with no path, query or fragment, and a port only when it is not the default", () => {
  assert.equal(originOf("https://a.example/x?q=1#f"), "https://a.example");
  assert.equal(originOf("http://a.example/"), "http://a.example");
  assert.equal(originOf("HTTPS://WWW.A.Example:443/p"), "https://www.a.example");
  assert.equal(originOf("https://a.example:8443/p?q"), "https://a.example:8443");
  assert.equal(originOf("https://bücher.example/"), "https://xn--bcher-kva.example");
});

test("`file:`, `chrome:`, `about:blank`, `http://127.0.0.1/`, `http://localhost/` and a trailing dot give null: only a host that normalizeEntry keeps, as the receiver's export_storage takes", () => {
  for (const url of ["file:///etc/hosts", "chrome://settings/", "about:blank", "http://127.0.0.1/", "http://localhost/", "https://a.example./x",
    "http://[::1]/", "https://10.0.0.1:8443/", "data:text/html,x", "javascript:void(0)", "blob:https://a.example/1-2", "ws://a.example/", "chrome-error://chromewebdata/", "not a url", ""]) {
    assert.equal(originOf(url), null, url);
  }
});

test("a committed URL goes first, a repeat moves to the front, the 513th drops the oldest; newest() gives the 64 newest by default; no URL that originOf refuses counts", () => {
  const dir = tempDir("travel-origins-");
  const p = new ProfileOrigins({ dir, log: () => {}, clock: () => 0 });
  assert.deepEqual(p.newest(), []);
  p.committed("https://a.example/x?q=1");
  p.committed("https://b.example/y");
  p.committed("about:blank");
  p.committed("http://localhost:3000/");
  assert.deepEqual(p.newest(), ["https://b.example", "https://a.example"]);
  p.committed("https://a.example/z#f");
  assert.deepEqual(p.newest(), ["https://a.example", "https://b.example"], "a repeat moves to the front, once");
  const q = new ProfileOrigins({ dir: tempDir("travel-origins-"), log: () => {}, clock: () => 0 });
  for (let i = 0; i < ORIGINS_MAX; i++) q.committed(`https://h${i}.example/`);
  assert.equal(q.newest(ORIGINS_MAX + 1).length, ORIGINS_MAX);
  assert.equal(q.newest(ORIGINS_MAX).at(-1), "https://h0.example");
  q.committed(`https://h${ORIGINS_MAX}.example/`);
  const all = q.newest(ORIGINS_MAX + 1);
  assert.equal(all.length, ORIGINS_MAX);
  assert.deepEqual([all[0], all.at(-1)], [`https://h${ORIGINS_MAX}.example`, "https://h1.example"], "the 513th drops the oldest");
  assert.equal(q.newest().length, ORIGINS_READ);
  assert.deepEqual(q.newest(2), [`https://h${ORIGINS_MAX}.example`, `https://h${ORIGINS_MAX - 1}.example`]);
});

test("0600, at most one write a second, at once by flush(); {\"v\":1,\"origins\":[...]} newest first with no path and no query; a later ProfileOrigins reads it back", () => {
  const dir = tempDir("travel-origins-");
  let now = 10_000;
  const p = new ProfileOrigins({ dir, log: () => {}, clock: () => now });
  p.committed("https://a.example/secret/path?token=1");
  assert.deepEqual(read(dir), { v: 1, origins: ["https://a.example"] }, "the first write goes at once");
  assert.equal(statSync(join(dir, ORIGINS_FILE)).mode & 0o777, 0o600);
  now += 500;
  p.committed("https://b.example/");
  now += 499;
  p.committed("https://c.example/");
  assert.deepEqual(read(dir).origins, ["https://a.example"], "no second write in the same second");
  now += 1;
  p.committed("https://d.example/");
  assert.deepEqual(read(dir).origins, ["https://d.example", "https://c.example", "https://b.example", "https://a.example"], "a second later the next commit writes");
  now += 200;
  p.committed("https://e.example/");
  assert.equal(read(dir).origins.length, 4);
  p.flush();
  assert.deepEqual(read(dir), { v: 1, origins: ["https://e.example", "https://d.example", "https://c.example", "https://b.example", "https://a.example"] }, "flush() writes at once");
  assert.equal(statSync(join(dir, ORIGINS_FILE)).mode & 0o777, 0o600);
  const text = readFileSync(join(dir, ORIGINS_FILE), "utf8");
  assert.ok(!text.includes("secret") && !text.includes("token"), "no path and no query");
  const again = new ProfileOrigins({ dir, log: () => {}, clock: () => now });
  assert.deepEqual(again.newest(), ["https://e.example", "https://d.example", "https://c.example", "https://b.example", "https://a.example"]);
  again.committed("https://c.example/");
  assert.deepEqual(read(dir).origins, ["https://c.example", "https://e.example", "https://d.example", "https://b.example", "https://a.example"]);
});

test("a commit inside the second is written by itself once the second is over, with no later commit and no flush()", async () => {
  const dir = tempDir("travel-origins-");
  const p = new ProfileOrigins({ dir, log: () => {}, writeMs: 30 });
  p.committed("https://a.example/");
  p.committed("https://b.example/");
  assert.deepEqual(read(dir).origins, ["https://a.example"]);
  await until(() => read(dir).origins.length === 2, "the deferred write", 2000);
  assert.deepEqual(read(dir).origins, ["https://b.example", "https://a.example"]);
});

test("a damaged file reads as empty, and the next commit replaces it; a failed write is logged with no origin and throws nothing", () => {
  const damaged = ["not json", "[]", JSON.stringify({ v: 2, origins: ["https://a.example"] }), JSON.stringify({ v: 1, origins: "https://a.example" }),
    JSON.stringify({ v: 1, origins: ["https://a.example/path"] }), JSON.stringify({ v: 1, origins: ["http://localhost"] }), JSON.stringify({ v: 1, origins: [1] }),
    JSON.stringify({ v: 1, origins: ["https://a.example", "https://a.example"] }), JSON.stringify({ v: 1, origins: Array.from({ length: ORIGINS_MAX + 1 }, (_, i) => `https://h${i}.example`) })];
  for (const text of damaged) {
    const dir = tempDir("travel-origins-");
    writeFileSync(join(dir, ORIGINS_FILE), text);
    const logs: string[] = [];
    const p = new ProfileOrigins({ dir, log: (l) => logs.push(l), clock: () => 0 });
    assert.deepEqual(p.newest(), [], text.slice(0, 80));
    assert.equal(logs.length, 1, text.slice(0, 80));
    assert.ok(!logs[0]!.includes("a.example"), logs[0]);
    p.committed("https://z.example/");
    assert.deepEqual(read(dir), { v: 1, origins: ["https://z.example"] });
  }
  const logs: string[] = [];
  const gone = new ProfileOrigins({ dir: join(tempDir("travel-origins-"), "no-such-folder"), log: (l) => logs.push(l), clock: () => 0 });
  assert.equal(logs.length, 0, "no file is no damage");
  gone.committed("https://private.example/");
  assert.equal(logs.length, 1);
  gone.flush();
  assert.equal(logs.length, 2, "the stop's flush tries the failed write again");
  for (const l of logs) assert.ok(l.includes(ORIGINS_FILE) && !l.includes("private.example"), l);
  assert.deepEqual(gone.newest(), ["https://private.example"]);
});

test("cookieOrigins: `.a.example` and `a.example` give one `https://a.example`; no IP, no one-label host; at most n, 64 by default", () => {
  assert.deepEqual(cookieOrigins([{ domain: ".b.example" }, { domain: "a.example" }, { domain: ".a.example" }, { domain: "localhost" }, { domain: "127.0.0.1" },
    { domain: ".10.0.0.1" }, { domain: "" }, { domain: "." }, { domain: "B.Example" }, { domain: "c.example/x" }]), ["https://b.example", "https://a.example"]);
  const many = Array.from({ length: 100 }, (_, i) => ({ domain: `.h${i}.example` }));
  assert.equal(cookieOrigins(many).length, ORIGINS_READ);
  assert.deepEqual(cookieOrigins(many, 2), ["https://h0.example", "https://h1.example"]);
});

test("the model calls onCommitted for a scope's tab, not for a hidden tab or a tab with no scope", async () => {
  const h = await harness();
  try {
    const got: string[] = [];
    h.relay.model.onCommitted((url) => got.push(url));
    await h.ready();
    // A tab of the scope that the act hides after the model took it (the act's own tab, or the seed's).
    const hidden = h.fake.newTab("about:blank", undefined, 1, 0, "s1");
    await until(() => h.relay.model.tabScopes().has("s1"), "the tab's scope");
    h.relay.model.actPort().hide(hidden.id);
    const scoped = h.fake.newTab("about:blank", undefined, 1, 0, "s1");
    const none = h.fake.newTab("about:blank", undefined, 1, 0, null);
    const update = (tab: typeof scoped, url: string, extra: object = {}) => h.fake.emit("tabs.onUpdated", { tabId: tab.id, changeInfo: { url }, tab: { ...h.fake.chromeTab(tab), url, ...extra } });
    update(hidden, "https://hidden.example/");
    update(none, "https://none.example/");
    update({ ...scoped, id: 99 }, "https://private.example/", { incognito: true });
    update(scoped, "https://a.example/x?q=1");
    await until(() => got.length >= 1, "the scope's commit");
    // A status change of the same tab carries its URL in `tab` only.
    h.fake.emit("tabs.onUpdated", { tabId: scoped.id, changeInfo: { status: "complete" }, tab: { ...h.fake.chromeTab(scoped), url: "https://b.example/" } });
    await until(() => got.length >= 2, "the second commit");
    assert.deepEqual(got, ["https://a.example/x?q=1", "https://b.example/"]);
  } finally { await h.close(); }
});
