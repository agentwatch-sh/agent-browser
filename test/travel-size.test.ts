// The size count of each repo profile (the travel's Task 2): counts and byte sizes only, in place, by lstat.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { profileSize, sizeLines } from "../src/service/travel/size.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BIN = join(ROOT, "bin/agent-browser.js");
const KEY = "r-0123456789abcdef";
const KEY2 = "r-fedcba9876543210";
const runNode = (args: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
  execFile(process.execPath, args, { cwd: ROOT, timeout: 30_000 }, (e, stdout, stderr) => resolve({ code: e ? (e as any).code ?? 1 : 0, stdout, stderr }));
});

function withState(f: (state: string) => void | Promise<void>): Promise<void> | void {
  const state = mkdtempSync(join(tmpdir(), "travel-size-"));
  const done = () => rmSync(state, { recursive: true, force: true });
  try {
    const r = f(state);
    if (r instanceof Promise) return r.finally(done);
    done();
  } catch (e) { done(); throw e; }
}

const def = (state: string, key: string) => {
  const d = join(state, "profiles", key, "profile", "Default");
  mkdirSync(d, { recursive: true });
  return d;
};

function cookies(file: string, rows: [string, string, string, Buffer, string][]) {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite")!;
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT)");
  const ins = db.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?, ?)");
  for (const r of rows) ins.run(...r);
  db.close();
}

const ROWS: [string, string, string, Buffer, string][] = [
  ["secret-host-one.example", "sessname", "sessvalue", Buffer.alloc(10), "/secretpath"],
  ["secret-host-one.example", "n2", "", Buffer.alloc(5), "/"],
  [".secret-host-two.example", "n3", "v3", Buffer.alloc(0), "/a"],
];

test("a Cookies file of node:sqlite with 3 rows of 2 hosts: cookies 3, cookie_sites 2, cookie_bytes the sum of the lengths", () => withState((state) => {
  cookies(join(def(state, KEY), "Cookies"), ROWS);
  const s = profileSize(state, KEY, { live: () => false });
  const want = ROWS.reduce((n, r) => n + r[0].length + r[1].length + r[2].length + r[3].length + r[4].length, 0);
  assert.equal(s.cookies, 3);
  assert.equal(s.cookie_sites, 2);
  assert.equal(s.cookie_bytes, want);
  assert.equal(s.running, false);
}));

test("IndexedDB folders of 1 KiB and 9 MiB: idb_origins 2, idb_over_8mib 1, idb_largest 9437184; Local Storage/leveldb gives its bytes", () => withState((state) => {
  const d = def(state, KEY);
  mkdirSync(join(d, "IndexedDB", "o1", "sub"), { recursive: true });
  mkdirSync(join(d, "IndexedDB", "o2"), { recursive: true });
  writeFileSync(join(d, "IndexedDB", "o1", "sub", "f"), Buffer.alloc(1024));
  writeFileSync(join(d, "IndexedDB", "o2", "a"), Buffer.alloc(9 * 1024 * 1024 - 100));
  writeFileSync(join(d, "IndexedDB", "o2", "b"), Buffer.alloc(100));
  mkdirSync(join(d, "Local Storage", "leveldb"), { recursive: true });
  writeFileSync(join(d, "Local Storage", "leveldb", "000003.log"), Buffer.alloc(300));
  writeFileSync(join(d, "Local Storage", "leveldb", "CURRENT"), Buffer.alloc(20));
  const s = profileSize(state, KEY, { live: () => false });
  assert.equal(s.idb_origins, 2);
  assert.equal(s.idb_over_8mib, 1);
  assert.equal(s.idb_largest, 9437184);
  assert.equal(s.idb_bytes, 9437184 + 1024);
  assert.equal(s.local_storage_bytes, 320);
  assert.equal(s.cookies, null, "no cookie file");
}));

test("a SingletonLock of a live pid: running true, cookies null", () => withState((state) => {
  cookies(join(def(state, KEY), "Cookies"), ROWS);
  symlinkSync(`box-${process.pid}`, join(state, "profiles", KEY, "profile", "SingletonLock"));
  const s = profileSize(state, KEY);
  assert.equal(s.running, true);
  assert.deepEqual([s.cookies, s.cookie_sites, s.cookie_bytes], [null, null, null]);
  assert.equal(profileSize(state, KEY, { live: () => false }).cookies, 3, "a dead pid reads the file");
}));

test("a non-empty Cookies-wal gives null cookies", () => withState((state) => {
  const d = def(state, KEY);
  cookies(join(d, "Cookies"), ROWS);
  writeFileSync(join(d, "Cookies-wal"), "x");
  const s = profileSize(state, KEY, { live: () => false });
  assert.deepEqual([s.cookies, s.cookie_sites, s.cookie_bytes], [null, null, null]);
}));

test("no line holds a fixture's host, origin, cookie name or path", () => withState((state) => {
  const d = def(state, KEY);
  cookies(join(d, "Cookies"), ROWS);
  mkdirSync(join(d, "IndexedDB", "https_secret-origin.example_0.indexeddb.leveldb"), { recursive: true });
  writeFileSync(join(d, "IndexedDB", "https_secret-origin.example_0.indexeddb.leveldb", "f"), "abc");
  const lines = sizeLines(state);
  assert.equal(lines.length, 2);
  const text = lines.join("\n");
  for (const bad of ["secret", "sessname", "sessvalue", "n2", "/a", state, "indexeddb", "Cookies"]) assert.equal(text.includes(bad), false, bad);
  assert.deepEqual(Object.keys(JSON.parse(lines[0]!)), ["key", "running", "cookies", "cookie_sites", "cookie_bytes", "local_storage_bytes", "idb_origins", "idb_bytes", "idb_over_8mib", "idb_largest"]);
  assert.deepEqual(Object.keys(JSON.parse(lines[1]!)), ["profiles", "cookies", "bytes", "over_64mib"]);
}));

test("a link at profiles/<key>, at profile or at Default is not followed", () => withState((state) => {
  const outside = join(state, "outside");
  mkdirSync(join(outside, "Default", "Local Storage", "leveldb"), { recursive: true });
  writeFileSync(join(outside, "Default", "Local Storage", "leveldb", "f"), Buffer.alloc(500));
  cookies(join(outside, "Default", "Cookies"), ROWS);
  mkdirSync(join(state, "profiles", KEY), { recursive: true });
  symlinkSync(outside, join(state, "profiles", KEY, "profile"));
  const a = profileSize(state, KEY, { live: () => false });
  assert.equal(a.local_storage_bytes, 0);
  assert.equal(a.cookies, null);
  mkdirSync(join(state, "profiles", KEY2, "profile"), { recursive: true });
  symlinkSync(join(outside, "Default"), join(state, "profiles", KEY2, "profile", "Default"));
  const b = profileSize(state, KEY2, { live: () => false });
  assert.equal(b.local_storage_bytes, 0);
  assert.equal(b.cookies, null);
  // a link inside a folder counts 0 bytes
  const d = def(state, "no-repo");
  mkdirSync(join(d, "IndexedDB", "o"), { recursive: true });
  symlinkSync(join(outside, "Default", "Local Storage", "leveldb", "f"), join(d, "IndexedDB", "o", "l"));
  assert.equal(profileSize(state, "no-repo", { live: () => false }).idb_bytes, 0);
}));

test("the old layout (Default directly under the key) counts 0 and null", () => withState((state) => {
  const old = join(state, "profiles", KEY, "Default");
  mkdirSync(join(old, "Local Storage", "leveldb"), { recursive: true });
  writeFileSync(join(old, "Local Storage", "leveldb", "f"), Buffer.alloc(500));
  cookies(join(old, "Cookies"), ROWS);
  const s = profileSize(state, KEY, { live: () => false });
  assert.equal(s.local_storage_bytes, 0);
  assert.equal(s.cookies, null);
}));

test("a lock that cannot be read counts as running", { skip: process.getuid?.() === 0 }, () => withState((state) => {
  const dir = join(state, "profiles", KEY, "profile");
  mkdirSync(join(dir, "Default"), { recursive: true });
  cookies(join(dir, "Default", "Cookies"), ROWS);
  chmodSync(dir, 0o600);
  try {
    const s = profileSize(state, KEY, { live: () => false });
    assert.equal(s.running, true);
    assert.equal(s.cookies, null);
  } finally { chmodSync(dir, 0o700); }
}));

test("cookie_bytes counts bytes, not characters", () => withState((state) => {
  cookies(join(def(state, KEY), "Cookies"), [["h.test", "\u00e9\u00e9", "v", Buffer.alloc(0), "/"]]);
  assert.equal(profileSize(state, KEY, { live: () => false }).cookie_bytes, 6 + 4 + 1 + 0 + 1);
}));

test("the last line totals: profiles, the non-null cookies, every profile's bytes, the profiles over 64 MiB; keys in order", () => withState((state) => {
  const a = def(state, KEY2), b = def(state, KEY);
  mkdirSync(join(state, "profiles", "not-a-key", "profile"), { recursive: true });
  cookies(join(b, "Cookies"), ROWS);
  mkdirSync(join(a, "Local Storage", "leveldb"), { recursive: true });
  writeFileSync(join(a, "Local Storage", "leveldb", "big"), Buffer.alloc(64 * 1024 * 1024 + 1));
  const lines = sizeLines(state).map((l) => JSON.parse(l));
  assert.deepEqual(lines.slice(0, 2).map((l) => l.key), [KEY, KEY2]);
  const cb = ROWS.reduce((n, r) => n + r[0].length + r[1].length + r[2].length + r[3].length + r[4].length, 0);
  assert.deepEqual(lines[2], { profiles: 2, cookies: 3, bytes: cb + 64 * 1024 * 1024 + 1, over_64mib: 1 });
}));

test("service travel-size: usage errors, and exit 0 on an empty state folder", () => withState(async (state) => {
  for (const args of [["service", "travel-size"], ["service", "travel-size", "--state-folder", state, "--all"], ["service", "travel-size", "--state-folder", state, "--agent-door", "/x"], ["service", "travel-size", "extra", "--state-folder", state]]) {
    const r = await runNode([BIN, ...args]);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, "");
  }
  mkdirSync(join(state, "profiles"));
  const ok = await runNode([BIN, "service", "travel-size", "--state-folder", state]);
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.stdout, '{"profiles":0,"cookies":0,"bytes":0,"over_64mib":0}\n');
}));


test("service travel-size: a wrong state folder is an error on standard error, with an empty standard output", () => withState(async (state) => {
  const file = join(state, "afile");
  writeFileSync(file, "x");
  const bare = join(state, "bare");
  mkdirSync(bare);
  const linked = join(state, "linked");
  mkdirSync(join(state, "real"));
  mkdirSync(linked);
  symlinkSync(join(state, "real"), join(linked, "profiles"));
  const empty = join(state, "emptyprofiles");
  mkdirSync(join(empty, "profiles"), { recursive: true });
  for (const folder of [join(state, "missing"), file, bare, linked]) {
    const r = await runNode([BIN, "service", "travel-size", "--state-folder", folder]);
    assert.equal(r.code, 1, r.stderr);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /^service travel-size: the state folder has no profiles folder\n$/);
  }
  const ok = await runNode([BIN, "service", "travel-size", "--state-folder", empty]);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout, '{"profiles":0,"cookies":0,"bytes":0,"over_64mib":0}\n');
}));
