// The travel's origins (the Mac profiles design, 6.2; C12, the travel: the export and the import): each repo profile's
// <state>/profiles/<key>/origins.json, originOf, cookieOrigins, and the model's onCommitted hook. The fake receiver of
// fake-bridge.ts stands in for Chrome; no browser runs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cookieOrigins, originOf, ORIGINS_FILE, ORIGINS_FILE_MAX, ORIGINS_MAX, ORIGINS_READ, ProfileOrigins } from "../src/service/travel/origins.ts";
import { harness, until } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const read = (dir: string) => JSON.parse(readFileSync(join(dir, ORIGINS_FILE), "utf8"));
/** A URL with user info, made at run time: the source holds no address shape. */
const withUser = (host: string) => `https://u:p${String.fromCharCode(64)}${host}/p`;

test("the values: origins.json keeps 512 origins, a travel reads the 64 newest", () => {
  assert.deepEqual([ORIGINS_FILE, ORIGINS_MAX, ORIGINS_READ], ["origins.json", 512, 64]);
});

test("`https://a.example/x?q=1#f` gives `https://a.example`: the URL parser's origin, with no path, query or fragment, and a port only when it is not the default", () => {
  assert.equal(originOf("https://a.example/x?q=1#f"), "https://a.example");
  assert.equal(originOf("http://a.example/"), "http://a.example");
  assert.equal(originOf("HTTPS://WWW.A.Example:443/p"), "https://www.a.example");
  assert.equal(originOf("https://a.example:8443/p?q"), "https://a.example:8443");
  assert.equal(originOf("https://bücher.example/"), "https://xn--bcher-kva.example");
  assert.equal(originOf(withUser("a.example")), "https://a.example", "no user info");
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
  p.committed(withUser("f.example"));
  p.flush();
  const text = readFileSync(join(dir, ORIGINS_FILE), "utf8");
  assert.ok(!text.includes("secret") && !text.includes("token"), "no path and no query");
  assert.ok(!text.includes("u:p") && text.includes("\"https://f.example\""), "no user info");
  const again = new ProfileOrigins({ dir, log: () => {}, clock: () => now });
  assert.deepEqual(again.newest(), ["https://f.example", "https://e.example", "https://d.example", "https://c.example", "https://b.example", "https://a.example"]);
  again.committed("https://c.example/");
  assert.deepEqual(read(dir).origins, ["https://c.example", "https://f.example", "https://e.example", "https://d.example", "https://b.example", "https://a.example"]);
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

test("the read follows no link and takes only a regular file of at most ORIGINS_FILE_MAX bytes: a link, a FIFO, a folder or a bigger file reads as damaged, that is empty, at once; a write replaces a link and never writes through it; the writer's largest file reads back", () => {
  const good = JSON.stringify({ v: 1, origins: ["https://a.example"] });
  const cases: [string, (path: string, dir: string) => void][] = [
    ["a link to a good file", (path, dir) => { writeFileSync(join(dir, "target.json"), good); symlinkSync(join(dir, "target.json"), path); }],
    ["a link to /dev/zero", (path) => { symlinkSync("/dev/zero", path); }],
    ["a FIFO", (path) => { execFileSync("mkfifo", [path]); }],
    ["a folder", (path) => { mkdirSync(path); }],
    ["a file over the limit", (path) => { writeFileSync(path, good + " ".repeat(ORIGINS_FILE_MAX + 1 - good.length)); }],
  ];
  for (const [what, make] of cases) {
    const dir = tempDir("travel-origins-"), path = join(dir, ORIGINS_FILE);
    make(path, dir);
    const logs: string[] = [];
    const p = new ProfileOrigins({ dir, log: (l) => logs.push(l), clock: () => 0 });
    assert.deepEqual(p.newest(), [], what);
    assert.equal(logs.length, 1, what);
    if (what === "a folder") continue;
    p.committed("https://z.example/");
    assert.ok(lstatSync(path).isFile(), `${what}: the write replaces it with a file`);
    assert.deepEqual(read(dir), { v: 1, origins: ["https://z.example"] }, what);
    if (what === "a link to a good file") assert.equal(readFileSync(join(dir, "target.json"), "utf8"), good, "never through the link");
  }
  const dir = tempDir("travel-origins-");
  writeFileSync(join(dir, ORIGINS_FILE), good + " ".repeat(ORIGINS_FILE_MAX - good.length));
  assert.deepEqual(new ProfileOrigins({ dir, log: () => {}, clock: () => 0 }).newest(), ["https://a.example"], "a file of the limit reads");
  // The longest origin: a host of 253 characters and a port of 5 digits.
  const longest = (i: number) => `https://${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.h${String(i).padStart(3, "0")}${"z".repeat(57)}:65535`;
  const full = tempDir("travel-origins-");
  const w = new ProfileOrigins({ dir: full, log: () => {}, clock: () => 0 });
  for (let i = 0; i < ORIGINS_MAX; i++) w.committed(`${longest(i)}/p`);
  w.flush();
  assert.equal(originOf(`${longest(0)}/p`), longest(0));
  assert.ok(statSync(join(full, ORIGINS_FILE)).size <= ORIGINS_FILE_MAX, `${statSync(join(full, ORIGINS_FILE)).size} bytes`);
  assert.equal(new ProfileOrigins({ dir: full, log: () => {}, clock: () => 0 }).newest(ORIGINS_MAX).length, ORIGINS_MAX);
});

test("cookieOrigins: `.a.example` and `a.example` give one `https://a.example`; no IP, no one-label host; at most n, 64 by default", () => {
  assert.deepEqual(cookieOrigins([{ domain: ".b.example" }, { domain: "a.example" }, { domain: ".a.example" }, { domain: "localhost" }, { domain: "127.0.0.1" },
    { domain: ".10.0.0.1" }, { domain: "" }, { domain: "." }, { domain: "B.Example" }, { domain: "c.example/x" }]), ["https://b.example", "https://a.example"]);
  const many = Array.from({ length: 100 }, (_, i) => ({ domain: `.h${i}.example` }));
  assert.equal(cookieOrigins(many).length, ORIGINS_READ);
  assert.deepEqual(cookieOrigins(many, 2), ["https://h0.example", "https://h1.example"]);
});

test("the model calls onCommitted for a scope's tab at a commit (changeInfo.url) only, not at a title or status change, not for a hidden tab or a tab with no scope; a scope that bridge.tabScope gave before the tab's tabs.onCreated counts", async () => {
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
    // A title or a status change carries the tab's URL in `tab` only: no commit.
    h.fake.emit("tabs.onUpdated", { tabId: scoped.id, changeInfo: { title: "A title" }, tab: { ...h.fake.chromeTab(scoped), url: "https://title.example/" } });
    h.fake.emit("tabs.onUpdated", { tabId: scoped.id, changeInfo: { status: "complete" }, tab: { ...h.fake.chromeTab(scoped), url: "https://status.example/" } });
    // The receiver's bridge.tabScope of a tab whose tabs.onCreated has not come yet (the model keeps it for the tab).
    h.fake.emit("bridge.tabScope", { tabId: 77, scope: "s1" });
    h.fake.emit("tabs.onUpdated", { tabId: 77, changeInfo: { url: "https://kept.example/" }, tab: { id: 77, windowId: 1, index: 0, active: false, url: "https://kept.example/", title: "", status: "loading" } });
    update(scoped, "https://b.example/y");
    await until(() => got.length >= 3, "the later commits");
    assert.deepEqual(got, ["https://a.example/x?q=1", "https://kept.example/", "https://b.example/y"]);
  } finally { await h.close(); }
});

test("seed: the import's origins come behind those that the tabs committed, once each, only the ones originOf keeps, written at once (0600); discard stops a write that waits", () => {
  const dir = tempDir("travel-origins-");
  let now = 0;
  const p = new ProfileOrigins({ dir, log: () => {}, clock: () => now });
  p.committed("https://c.example/x");
  p.seed(["https://a.example", "https://c.example", "about:blank", "https://b.example"]);
  assert.deepEqual(p.newest(), ["https://c.example", "https://a.example", "https://b.example"]);
  assert.deepEqual(read(dir), { v: 1, origins: ["https://c.example", "https://a.example", "https://b.example"] });
  assert.equal(statSync(join(dir, ORIGINS_FILE)).mode & 0o777, 0o600);
  p.committed("https://d.example/");
  assert.deepEqual(read(dir).origins[0], "https://c.example", "a write within a second waits");
  p.discard();
  assert.deepEqual(p.newest()[0], "https://d.example");
  now += 5000;
  p.flush();
  assert.deepEqual(read(dir).origins[0], "https://c.example", "a discarded change is never written");
});
