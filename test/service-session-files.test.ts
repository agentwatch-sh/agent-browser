// C13's O25, Chrome's session files and HTTP cache (src/service/unit/sessions.ts): the mark before a job's tab
// navigates, the cleanup of `Default/Sessions/` and `Default/Cache/Cache_Data/` at each end of the profile's Chrome,
// before each start and at the service's start, and never while a Chrome runs on the profile. The unit runs on the
// fake world of test/fake-unit-world.ts; the last test runs a real Chromium (/usr/bin/chromium, headless, a temp
// profile) with a local fixture link.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, sep } from "node:path";
import type { Readable, Writable } from "node:stream";
import { CHROME_STABLE_BIN } from "../src/agent.ts";
import { chromeArgs, chromeEnv, launchChrome, PipeCdp } from "../src/page-fetch-cli.ts";
import { cdpPages, PageError } from "../src/service/jobs/page.ts";
import { serviceJobPages } from "../src/service/jobs/tabs.ts";
import type { MacStart } from "../src/service/unit/mac-chrome.ts";
import { Procs } from "../src/service/unit/procs.ts";
import { chromeOnProfile, cleanSessions, markSessions, marked, SESSIONS_MARK, SESSIONS_RETRY_MS, SessionFiles, sessionsBusyLine, sessionsLine, sessionsMark } from "../src/service/unit/sessions.ts";
import { ChromeUnit, DEFAULT_CONFIG, type Spawn, type UnitDeps } from "../src/service/unit/unit.ts";
import { realDisplayFs } from "../src/service/unit/display.ts";
import { unitPaths } from "../src/service/unit/paths.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { tempDir } from "./temp-dirs.ts";

const LINK = "https://www.linkedin.com/in/example-person";
const NAMES = ["Session_13441144276010260", "Tabs_13441144276775671"];
const CACHE_NAMES = ["4fd3c4bbdd2ea2b6_0", "index"];
const CACHE_FILES = [...CACHE_NAMES.map((n) => `Cache_Data/${n}`), "Cache_Data/index-dir/the-real-index"];
const WROTE = [...NAMES, ...CACHE_FILES];
const CHROMIUM = { ...DEFAULT_CONFIG, chromeBin: "/usr/bin/chromium" };
const REMOVED = (n: number) => `unit: the session files and the HTTP cache of the profile are removed after a triggered job's tab (${n} files)`;
const FAILED_AS = (code: string) => `unit: the session files and the HTTP cache of the profile could not be removed (${code}); the mark stays, and the service tries again`;
const FAILED = FAILED_AS("EACCES");
const asRoot = process.getuid?.() === 0;

const sessionsOf = (profile: string) => join(profile, "Default", "Sessions");
const cacheOf = (profile: string) => join(profile, "Default", "Cache", "Cache_Data");
/**
 * What Chrome keeps of a job's tab: two files in Default/Sessions, an entry, the index and the real index of its HTTP
 * cache (the simple backend's form), and files outside those folders, which stay.
 */
function chromeWrote(profile: string): void {
  mkdirSync(sessionsOf(profile), { recursive: true });
  for (const n of NAMES) writeFileSync(join(sessionsOf(profile), n), `\u0001${LINK}\u0000`);
  mkdirSync(join(cacheOf(profile), "index-dir"), { recursive: true });
  writeFileSync(join(cacheOf(profile), CACHE_NAMES[0]), `1/0/_dk_http://linkedin.com http://linkedin.com ${LINK}`);
  writeFileSync(join(cacheOf(profile), CACHE_NAMES[1]), "index");
  writeFileSync(join(cacheOf(profile), "index-dir", "the-real-index"), "hashes");
  writeFileSync(join(profile, "Default", "History"), "kept");
  writeFileSync(join(profile, "Local State"), "{}");
}
const filesOf = (dir: string, shown: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile()).map((d) => `${shown}/${d.name}`).sort() : []);
const left = (profile: string) => [
  ...(existsSync(sessionsOf(profile)) ? readdirSync(sessionsOf(profile)).sort() : []),
  ...filesOf(cacheOf(profile), "Cache_Data"), ...filesOf(join(cacheOf(profile), "index-dir"), "Cache_Data/index-dir"),
];
const outside = (profile: string) => [existsSync(join(profile, "Default", "History")), existsSync(join(profile, "Local State")), existsSync(join(cacheOf(profile), "index-dir"))];

function unitIn(w: World, extra: Partial<UnitDeps> = {}) {
  const u = new ChromeUnit(w.deps(new FakeTools(), { displays: { first: 173, last: 175 }, ...extra }));
  u.config = CHROMIUM;
  return u;
}
/** The spawn of the world, which records the files of Default/Sessions at each spawn of Chrome. */
function seeing(w: World, at: string[][]): Spawn {
  return (argv, env) => { if (!argv[0].endsWith("Xvfb")) at.push(left(w.paths.profile)); return w.spawn(argv, env); };
}
const lines = (w: World) => w.logs.filter((l) => l.includes("session files"));
const chromes = (w: World) => w.named("chromium");

// ------------------------------------------------------------------ the mark and the cleanup (sessions.ts)

test("O25's mark: mode 0600 in the state folder, written once (a second write keeps the first); a repo profile's mark has its key", () => {
  const dir = tempDir("ab-sess-");
  try {
    const m = sessionsMark(dir);
    assert.equal(m, join(dir, SESSIONS_MARK));
    assert.equal(sessionsMark(dir, "jobs"), join(dir, "sessions-mark-jobs.json"));
    assert.equal(marked(m), false);
    markSessions(m);
    assert.equal(marked(m), true);
    assert.equal(statSync(m).mode & 0o777, 0o600);
    const first = statSync(m).mtimeMs;
    markSessions(m);
    assert.equal(statSync(m).mtimeMs, first, "no second write");
    assert.doesNotMatch(readFileSync(m, "utf8"), /linkedin|https?:/, "the mark names no link");
    assert.throws(() => markSessions(join(dir, "no-such-folder", SESSIONS_MARK)), "a mark that cannot be written throws");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("O25's cleanup: with no mark nothing goes; with it each regular file of Default/Sessions and of the HTTP cache folder goes, then the mark; a folder and a link in it, a link's target, and each file outside the folders stay; a link in place of Sessions or Default is never followed", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    assert.deepEqual(clean(), { kind: "none" }, "no mark, no profile");
    chromeWrote(profile);
    assert.deepEqual(clean(), { kind: "none" });
    assert.deepEqual(left(profile), WROTE, "no mark: the files stay");
    // A folder, a link to a file outside the folder, and a third file of Chrome's.
    const target = join(w.dir, "outside-target");
    writeFileSync(target, LINK);
    mkdirSync(join(sessionsOf(profile), "sub"));
    writeFileSync(join(sessionsOf(profile), "sub", "inner"), LINK);
    symlinkSync(target, join(sessionsOf(profile), "Session_link"));
    writeFileSync(join(sessionsOf(profile), "Apps_1"), LINK);
    markSessions(mark);
    assert.deepEqual(clean(), { kind: "removed", files: 6 });
    assert.deepEqual(left(profile), ["Session_link", "sub"], "only the regular files went");
    assert.ok(existsSync(join(sessionsOf(profile), "sub", "inner")) && readFileSync(target, "utf8") === LINK, "no folder is entered and no link is followed");
    assert.deepEqual(outside(profile), [true, true, true], "the files outside the folders stay, and the folders too");
    assert.equal(marked(mark), false, "the mark went");
    // A profile with no Sessions folder: nothing to remove, and the mark goes.
    rmSync(sessionsOf(profile), { recursive: true });
    markSessions(mark);
    assert.deepEqual(clean(), { kind: "removed", files: 0 });
    assert.equal(marked(mark), false);
    // A link in place of Sessions, then of Default: never followed, nothing goes, the mark stays.
    const elsewhere = join(w.dir, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, NAMES[0]), LINK);
    symlinkSync(elsewhere, sessionsOf(profile));
    markSessions(mark);
    assert.deepEqual(clean(), { kind: "failed", code: "ENOTDIR" });
    assert.deepEqual(readdirSync(elsewhere), [NAMES[0]]);
    assert.equal(marked(mark), true);
    rmSync(sessionsOf(profile));
    rmSync(join(profile, "Default"), { recursive: true });
    symlinkSync(join(w.dir), join(profile, "Default"));
    assert.deepEqual(clean(), { kind: "failed", code: "ENOTDIR" });
    assert.equal(marked(mark), true);
  } finally { w.close(); }
});

test("O25's cleanup walks from the state folder, where the mark is: a link at <state>/profiles or at <state>/profiles/jobs (above the profile jobs) is never followed: nothing goes at its target, the link and the mark stay; with real folders the files go", () => {
  for (const at of ["profiles/jobs", "profiles"] as const) {
    const w = new World();
    try {
      const mark = sessionsMark(w.paths.state, "jobs"), profile = join(w.paths.state, "profiles", "jobs", "profile");
      const target = join(w.dir, "elsewhere");
      const targetProfile = at === "profiles" ? join(target, "jobs", "profile") : join(target, "profile");
      chromeWrote(targetProfile);
      mkdirSync(join(w.paths.state, "profiles"));
      const linkAt = join(w.paths.state, ...at.split("/"));
      if (at === "profiles") rmSync(linkAt, { recursive: true });
      symlinkSync(target, linkAt);
      markSessions(mark);
      assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "failed", code: "ENOTDIR" }, at);
      assert.deepEqual(left(targetProfile), WROTE, `${at}: nothing goes at the link's target`);
      assert.ok(lstatSync(linkAt).isSymbolicLink(), at);
      assert.equal(marked(mark), true, at);
      rmSync(linkAt);
      chromeWrote(profile);
      assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "removed", files: 5 }, at);
      assert.equal(marked(mark), false, at);
    } finally { w.close(); }
  }
});

test("O25's cleanup of the HTTP cache folder and its index-dir: a profile with no cache loses its session files only; a link in place of Cache or Cache_Data is never followed and keeps the mark; a cache folder whose files cannot go keeps the mark, the other folders' files go, and the next try removes them", { skip: asRoot ? "root ignores the folder's mode" : false }, () => {
  const w = new World();
  const cache = cacheOf(w.paths.profile);
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    chromeWrote(profile);
    rmSync(join(profile, "Default", "Cache"), { recursive: true });
    markSessions(mark);
    assert.deepEqual(clean(), { kind: "removed", files: 2 });
    assert.equal(marked(mark), false);
    const elsewhere = join(w.dir, "elsewhere-cache");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, CACHE_NAMES[0]), LINK);
    for (const at of [cache, join(profile, "Default", "Cache")]) {
      chromeWrote(profile);
      rmSync(at, { recursive: true });
      symlinkSync(elsewhere, at);
      markSessions(mark);
      assert.deepEqual(clean(), { kind: "failed", code: "ENOTDIR" }, at);
      assert.deepEqual(readdirSync(elsewhere), [CACHE_NAMES[0]], "no link is followed");
      assert.equal(marked(mark), true);
      rmSync(at);
    }
    rmSync(join(profile, "Default", "Cache"), { recursive: true, force: true });
    chromeWrote(profile);
    chmodSync(cache, 0o500);
    assert.deepEqual(clean(), { kind: "failed", code: "EACCES" });
    assert.deepEqual(left(profile), CACHE_NAMES.map((n) => `Cache_Data/${n}`), "the session files and the real index went");
    assert.equal(marked(mark), true);
    chmodSync(cache, 0o700);
    assert.deepEqual(clean(), { kind: "removed", files: 2 });
    assert.deepEqual(left(profile), []);
    assert.equal(marked(mark), false);
  } finally {
    if (existsSync(cache)) chmodSync(cache, 0o700);
    w.close();
  }
});

test("O25's cleanup of the cache's index-dir: a link in place of index-dir is never followed: nothing goes at its target, the link stays, the removal fails with ENOTDIR and keeps the mark, and the other folders' files go; a link in a real index-dir, to a file or to a folder, is never followed: the link and its target stay, and the mark goes", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state), index = join(cacheOf(profile), "index-dir");
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    const elsewhere = join(w.dir, "elsewhere-index");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "the-real-index"), LINK);
    chromeWrote(profile);
    rmSync(index, { recursive: true });
    symlinkSync(elsewhere, index);
    markSessions(mark);
    assert.deepEqual(clean(), { kind: "failed", code: "ENOTDIR" });
    assert.deepEqual(readdirSync(elsewhere), ["the-real-index"], "nothing goes through the link");
    assert.ok(lstatSync(index).isSymbolicLink(), "the link stays");
    assert.deepEqual([...readdirSync(sessionsOf(profile)), ...filesOf(cacheOf(profile), "Cache_Data")], [], "the other folders' files went");
    assert.equal(marked(mark), true);
    rmSync(index);
    mkdirSync(index);
    const target = join(w.dir, "outside-index");
    writeFileSync(target, LINK);
    symlinkSync(target, join(index, "the-real-index"));
    symlinkSync(elsewhere, join(index, "a-folder"));
    writeFileSync(join(index, "index"), "hashes");
    assert.deepEqual(clean(), { kind: "removed", files: 1 });
    assert.deepEqual(readdirSync(index).sort(), ["a-folder", "the-real-index"], "both links stay");
    assert.equal(readFileSync(target, "utf8"), LINK);
    assert.deepEqual(readdirSync(elsewhere), ["the-real-index"], "nothing goes through either link");
    assert.equal(marked(mark), false);
  } finally { w.close(); }
});

test("O25: files that cannot go keep the mark with the code of the first of them that the removal tried, and every other file of their folder and of the other folders goes in that removal; the next removal takes them, then the mark", () => {
  const w = new World();
  const real = fs.unlinkSync;
  const restore = () => { fs.unlinkSync = real; syncBuiltinESMExports(); };
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    chromeWrote(profile);
    for (const n of ["Session_2", "Tabs_2", "Apps_1"]) writeFileSync(join(sessionsOf(profile), n), LINK);
    markSessions(mark);
    // The removal takes readdir's order, the file system's and not the names' order: the order of the calls gives it.
    const fails: Record<string, string> = { Session_2: "EPERM", Tabs_2: "EBUSY" };
    const tried: string[] = [];
    fs.unlinkSync = ((p: fs.PathLike) => {
      const inSessions = dirname(String(p)) === sessionsOf(profile), code = inSessions ? fails[basename(String(p))] : undefined;
      if (inSessions) tried.push(basename(String(p)));
      if (code) throw Object.assign(new Error(`${code}: a test's failure`), { code });
      return real(p);
    }) as typeof fs.unlinkSync;
    syncBuiltinESMExports();
    let r: ReturnType<typeof clean>;
    try { r = clean(); } finally { restore(); }
    const failed = tried.filter((n) => n in fails);
    assert.deepEqual(failed.slice().sort(), ["Session_2", "Tabs_2"], "both files were tried");
    assert.deepEqual(r, { kind: "failed", code: fails[failed[0]] });
    assert.deepEqual(readdirSync(sessionsOf(profile)).sort(), ["Session_2", "Tabs_2"], "every other file of the folder went");
    assert.deepEqual(left(profile).filter((f) => f.startsWith("Cache_Data/")), [], "the other folders' files went");
    assert.equal(marked(mark), true);
    assert.deepEqual(clean(), { kind: "removed", files: 2 });
    assert.deepEqual(left(profile), []);
    assert.equal(marked(mark), false);
  } finally { restore(); w.close(); }
});

test("O25: after SessionFiles' close no call removes a file, writes a line or arms the retry: the mark and the files stay for the next start's sweep", async () => {
  const w = new World();
  const logs: string[] = [];
  const files = new SessionFiles({ mark: sessionsMark(w.paths.state, "jobs"), profile: w.paths.profile, procs: w.procs, log: (l) => logs.push(l), who: "profile jobs", everyMs: 5 });
  try {
    const profile = w.paths.profile;
    chromeWrote(profile);
    files.write();
    const p = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${profile}`] });
    files.afterEnd();
    assert.deepEqual(logs, [sessionsBusyLine("profile jobs", 5)]);
    files.close();
    files.afterEnd();
    files.beforeStart(false);
    w.end(p.pid);
    await new Promise((r) => setTimeout(r, 40));
    files.afterEnd();
    files.beforeStart(false);
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(left(profile), WROTE);
    assert.equal(marked(files.mark), true);
    assert.deepEqual(logs, [sessionsBusyLine("profile jobs", 5)]);
  } finally { files.close(); w.close(); }
});

test("O25: a link in place of Default/Sessions (ENOTDIR) keeps no HTTP cache: the end removes the cache's files, never follows the link, keeps the mark and writes one failure line", async () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const u = unitIn(w);
    await u.start();
    chromeWrote(profile);
    const elsewhere = join(w.dir, "elsewhere-sessions");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, NAMES[0]), LINK);
    rmSync(sessionsOf(profile), { recursive: true });
    symlinkSync(elsewhere, sessionsOf(profile));
    u.markSessions();
    await u.stop();
    assert.deepEqual(left(profile).filter((f) => f.startsWith("Cache_Data/")), [], "the cache's files went");
    assert.deepEqual(readdirSync(elsewhere), [NAMES[0]], "no link is followed");
    assert.equal(marked(mark), true);
    for (let i = 0; i < 3; i++) await u.superviseOnce(() => {});
    assert.deepEqual(lines(w), [FAILED_AS("ENOTDIR")], "one line for the end");
  } finally { w.close(); }
});

test("O25's cleanup never runs while a Chrome runs on the profile: busy while the caller's record says it runs, or while a process of this user holds the profile's argument (a helper too); another profile's process, a longer path, or another user's process does not count", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = (running = false) => cleanSessions({ mark, profile, procs: w.procs, running });
    chromeWrote(profile);
    markSessions(mark);
    assert.deepEqual(clean(true), { kind: "busy" }, "the caller's own Chrome runs");
    const helper = w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${profile}`] });
    assert.equal(chromeOnProfile(w.procs, profile), true);
    assert.deepEqual(clean(), { kind: "busy" }, "a helper of an ended Chrome");
    w.end(helper.pid);
    w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${profile}-2`] });
    w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${join(w.dir, "other")}`] });
    w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${profile}`], uid: w.uid + 1 });
    assert.equal(chromeOnProfile(w.procs, profile), false);
    assert.deepEqual(left(profile), WROTE, "nothing went while busy");
    assert.equal(marked(mark), true);
    assert.deepEqual(clean(), { kind: "removed", files: 5 });
  } finally { w.close(); }
});

// Chrome's lock: a link in the profile folder whose target is `<host>-<pid>` (sessions.ts). The host names are made up.
const lockOf = (profile: string) => join(profile, "SingletonLock");

test("O25's cleanup is busy while the profile's SingletonLock names a pid of the process list, also when no process holds the profile's argument (a relative --user-data-dir, a path through a link removed since): nothing goes, the mark stays, and SessionFiles writes the same busy line as for a process on the profile; after that pid's end the removal runs and the lock stays", () => {
  const w = new World();
  let files: SessionFiles | null = null;
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    chromeWrote(profile);
    markSessions(mark);
    for (const arg of ["--user-data-dir=profile", `--user-data-dir=${join(w.dir, "removed-link", "profile")}`]) {
      const chrome = w.add({ argv: ["/usr/bin/chromium", arg] });
      symlinkSync(`studio.local-${chrome.pid}`, lockOf(profile));
      assert.equal(chromeOnProfile(w.procs, profile), false, `${arg}: no process holds the profile's argument`);
      assert.deepEqual(clean(), { kind: "busy" }, arg);
      assert.deepEqual(left(profile), WROTE, `${arg}: nothing went`);
      assert.equal(marked(mark), true, arg);
      w.end(chrome.pid);
      rmSync(lockOf(profile));
    }
    const chrome = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    symlinkSync(`studio.local-${chrome.pid}`, lockOf(profile));
    const logs: string[] = [];
    files = new SessionFiles({ mark, profile, procs: w.procs, log: (l) => logs.push(l), who: "unit" });
    files.afterEnd();
    assert.deepEqual(logs, [sessionsBusyLine("unit", SESSIONS_RETRY_MS)]);
    assert.doesNotMatch(logs[0], /\/|SingletonLock/, "no path and no file name");
    w.end(chrome.pid);
    assert.deepEqual(clean(), { kind: "removed", files: 5 }, "the lock names a pid that ended");
    assert.equal(marked(mark), false);
    assert.ok(lstatSync(lockOf(profile)).isSymbolicLink(), "the removal leaves Chrome's lock");
  } finally { files?.close(); w.close(); }
});

test("O25: a lock's host name can hold `-`: the pid after the last `-` counts, and a number before it does not", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    const live = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    const dead = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    w.end(dead.pid);
    chromeWrote(profile);
    markSessions(mark);
    symlinkSync(`mac-mini-${dead.pid}.local-${live.pid}`, lockOf(profile));
    assert.deepEqual(clean(), { kind: "busy" });
    assert.deepEqual(left(profile), WROTE);
    rmSync(lockOf(profile));
    symlinkSync(`mac-mini-${live.pid}-${dead.pid}`, lockOf(profile));
    assert.deepEqual(clean(), { kind: "removed", files: 5 }, "the live pid is part of the host name");
  } finally { w.close(); }
});

test("O25: the removal runs as before when the lock names no pid of the process list: a pid that ended, no lock, a lock that is a regular file (with a live pid in it), a target with no pid after the last `-`, and one with no `-`; the same live pid in a lock link keeps the files", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state), lock = lockOf(profile);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    const live = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    const dead = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    w.end(dead.pid);
    chromeWrote(profile);
    markSessions(mark);
    symlinkSync(`studio.local-${live.pid}`, lock);
    assert.deepEqual(clean(), { kind: "busy" }, "the live pid in a lock link");
    rmSync(lock);
    const cases: [string, () => void][] = [
      ["a pid that ended", () => symlinkSync(`studio.local-${dead.pid}`, lock)],
      ["no lock", () => {}],
      ["a regular file", () => writeFileSync(lock, `studio.local-${live.pid}`)],
      ["no pid after the last -", () => symlinkSync(`studio-${live.pid}-`, lock)],
      ["a pid with a letter", () => symlinkSync(`studio.local-${live.pid}x`, lock)],
      ["no -", () => symlinkSync(String(live.pid), lock)],
    ];
    for (const [what, make] of cases) {
      chromeWrote(profile);
      markSessions(mark);
      make();
      assert.deepEqual(clean(), { kind: "removed", files: 5 }, what);
      assert.equal(marked(mark), false, what);
      rmSync(lock, { force: true });
    }
  } finally { w.close(); }
});

test("O25: the lock's pid counts only as a live process of this user: a zombie (Chrome's end before Node reaps it) and another user's process let the removal run; a live process of this user keeps the files", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state), lock = lockOf(profile);
    const clean = () => cleanSessions({ mark, profile, procs: w.procs, running: false });
    const cases: [string, () => number, "busy" | "removed"][] = [
      ["a live process of this user", () => w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] }).pid, "busy"],
      ["a zombie", () => { const p = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] }); w.exiting(p.pid, "zombie"); return p.pid; }, "removed"],
      ["another user's process", () => w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"], uid: w.uid + 1 }).pid, "removed"],
    ];
    for (const [what, make, kind] of cases) {
      chromeWrote(profile);
      markSessions(mark);
      const pid = make();
      assert.ok(w.procs.allPids()!.includes(pid), `${what}: the process list holds its pid`);
      symlinkSync(`studio.local-${pid}`, lock);
      assert.deepEqual(clean(), kind === "busy" ? { kind } : { kind, files: 5 }, what);
      assert.equal(marked(mark), kind === "busy", what);
      rmSync(lock);
      w.end(pid);
    }
  } finally { w.close(); }
});

test("O25: a lock that cannot be read for another reason than ENOENT or EINVAL gives the failure with its code: EACCES (the profile folder has no search right) removes nothing and keeps the mark, with the failure line", { skip: asRoot ? "root ignores the folder's mode" : false }, () => {
  const w = new World();
  const profile = w.paths.profile;
  try {
    const mark = sessionsMark(w.paths.state);
    chromeWrote(profile);
    markSessions(mark);
    chmodSync(profile, 0o600);
    assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "failed", code: "EACCES" });
    chmodSync(profile, 0o700);
    assert.deepEqual(left(profile), WROTE);
    assert.equal(marked(mark), true);
    assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "removed", files: 5 });
  } finally {
    if (existsSync(w.paths.state)) chmodSync(profile, 0o700);
    w.close();
  }
});

test("O25: a profile path that is a regular file gives the failure ENOTDIR (no busy), keeps the file and the mark, and SessionFiles writes the failure line", () => {
  const w = new World();
  let files: SessionFiles | null = null;
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    writeFileSync(profile, "a file");
    markSessions(mark);
    assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "failed", code: "ENOTDIR" });
    assert.equal(readFileSync(profile, "utf8"), "a file");
    assert.equal(marked(mark), true);
    const logs: string[] = [];
    files = new SessionFiles({ mark, profile, procs: w.procs, log: (l) => logs.push(l), who: "unit" });
    files.afterEnd();
    assert.deepEqual(logs, [FAILED_AS("ENOTDIR")]);
  } finally { files?.close(); w.close(); }
});

test("O25's lines name the profile's role only: no path and no file name", () => {
  const removed = sessionsLine({ kind: "removed", files: 1 }, "profile jobs")!;
  const failed = sessionsLine({ kind: "failed", code: "EACCES" }, "unit")!;
  assert.equal(removed, "profile jobs: the session files and the HTTP cache of the profile are removed after a triggered job's tab (1 file)");
  assert.equal(failed, FAILED);
  for (const l of [removed, failed]) assert.doesNotMatch(l, /\/|Session_|Tabs_|Cache_Data/);
  assert.equal(sessionsLine({ kind: "busy" }, "unit"), null);
  assert.equal(sessionsLine({ kind: "none" }, "unit"), null);
});

// ------------------------------------------------------------------ the unit's Chrome

test("O25: each end of the unit's Chrome (its stop, also one that keeps Xvfb for the blanket Chrome) removes the session files with a mark, then the mark; with no mark nothing goes; while Chrome runs neither the supervisor's check nor the service's start removes anything", async () => {
  const w = new World();
  try {
    const mark = sessionsMark(w.paths.state);
    let blanket = false;
    const u = unitIn(w, { xvfbUser: () => blanket });
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    assert.equal(statSync(mark).mode & 0o777, 0o600);
    await u.superviseOnce(() => {});
    await u.sessionsAtStart();
    assert.deepEqual(left(w.paths.profile), WROTE, "Chrome runs: nothing goes");
    await u.stop();
    assert.equal(chromes(w).length, 0);
    assert.deepEqual(left(w.paths.profile), [], "the stop removed them");
    assert.equal(marked(mark), false);
    assert.deepEqual(outside(w.paths.profile), [true, true, true]);
    assert.deepEqual(lines(w), [REMOVED(5)]);
    // The stop by use that keeps Xvfb for the blanket Chrome.
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    blanket = true;
    await u.stop({ keepXvfb: true });
    assert.equal(w.named("Xvfb").length, 1, "Xvfb stays");
    assert.deepEqual(left(w.paths.profile), []);
    assert.equal(marked(mark), false);
    blanket = false;
    // No mark: the files stay, and no line.
    await u.start();
    chromeWrote(w.paths.profile);
    await u.stop();
    assert.deepEqual(left(w.paths.profile), WROTE, "no mark: nothing goes");
    assert.equal(lines(w).length, 2);
  } finally { w.close(); }
});

test("O25: a start with a stale mark (a crash, a kill or a reboot during a job) removes the files after its sweep of a Chrome on the profile that no unit holds and before its spawn; the service's start removes them with no start; an adopted Chrome keeps them until its stop", async () => {
  const w = new World();
  try {
    const at: string[][] = [];
    const orphan = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${w.paths.profile}`] });
    chromeWrote(w.paths.profile);
    markSessions(sessionsMark(w.paths.state));
    const u = unitIn(w, { spawn: seeing(w, at) });
    await u.start();
    assert.equal(w.alive(orphan.pid), false, "the sweep stopped it");
    assert.deepEqual(at, [[]], "no session file at the spawn");
    assert.equal(marked(sessionsMark(w.paths.state)), false);
    // The service's start with no Chrome.
    await u.stop();
    chromeWrote(w.paths.profile);
    u.markSessions();
    await unitIn(w).sessionsAtStart();
    assert.deepEqual(left(w.paths.profile), []);
    // An adopted Chrome: the files stay while it runs.
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    const next = unitIn(w);
    assert.equal(next.adopt().adopted, true);
    await next.sessionsAtStart();
    assert.deepEqual(left(w.paths.profile), WROTE, "the adopted Chrome runs");
    await next.stop();
    assert.deepEqual(left(w.paths.profile), []);
  } finally { w.close(); }
});

test("O25: a crash that the supervisor sees: its check removes the files; a helper that outlives the crashed Chrome holds them until it ends; the start again stops such a helper first, then removes them, then spawns", async () => {
  const w = new World();
  try {
    let held = true;
    const at: string[][] = [];
    const u = unitIn(w, { held: () => held, nap: async () => {}, spawn: seeing(w, at) });
    await u.start();
    const helperOf = (c: { pid: number }) => w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${w.paths.profile}`], ppid: 1, pgrp: c.pid });
    // The check that finds the crash.
    chromeWrote(w.paths.profile);
    u.markSessions();
    w.end(chromes(w)[0].pid);
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), []);
    // A helper outlives the crashed Chrome.
    held = false;
    await u.superviseOnce(() => {});
    assert.equal(chromes(w).length, 1, "started again");
    chromeWrote(w.paths.profile);
    u.markSessions();
    held = true;
    const c = chromes(w)[0];
    const helper = helperOf(c);
    w.end(c.pid);
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), WROTE, "the helper runs on the profile");
    w.end(helper.pid);
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), [], "the next check after the helper's end");
    // The start again: its sweep stops the helper, then the files go, then Chrome spawns.
    held = false;
    await u.superviseOnce(() => {});
    chromeWrote(w.paths.profile);
    u.markSessions();
    const d = chromes(w)[0];
    const h2 = helperOf(d);
    w.end(d.pid);
    at.length = 0;
    await u.superviseOnce(() => {});
    assert.equal(w.alive(h2.pid), false, "the sweep stopped the helper");
    assert.deepEqual(at, [[]], "no session file at the spawn");
    assert.equal(chromes(w).length, 1);
  } finally { w.close(); }
});

test("O25: a removal that fails keeps the mark and writes one line for each end of Chrome: the supervisor's retries and the next start's try add none; a start goes on; the next end or check removes the files", { skip: asRoot ? "root ignores the folder's mode" : false }, async () => {
  const w = new World();
  try {
    const mark = sessionsMark(w.paths.state);
    const u = unitIn(w);
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    chmodSync(sessionsOf(w.paths.profile), 0o500);
    await u.stop();
    assert.deepEqual(lines(w), [FAILED]);
    assert.deepEqual(left(w.paths.profile), NAMES, "the cache's files went");
    assert.equal(marked(mark), true);
    for (let i = 0; i < 3; i++) await u.superviseOnce(() => {});
    assert.deepEqual(lines(w), [FAILED], "no line from the retries");
    await u.start();
    assert.equal(chromes(w).length, 1, "the start goes on");
    assert.deepEqual(lines(w), [FAILED], "the start's try adds no line");
    chmodSync(sessionsOf(w.paths.profile), 0o700);
    await u.stop();
    assert.deepEqual(lines(w), [FAILED, REMOVED(2)]);
    assert.deepEqual(left(w.paths.profile), []);
    assert.equal(marked(mark), false);
    // The next end has a line of its own, and the supervisor's check removes the files once the folder lets it.
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    chmodSync(sessionsOf(w.paths.profile), 0o500);
    await u.stop();
    await u.superviseOnce(() => {});
    chmodSync(sessionsOf(w.paths.profile), 0o700);
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), []);
    assert.deepEqual(lines(w), [FAILED, REMOVED(2), FAILED, REMOVED(2)]);
  } finally {
    if (existsSync(sessionsOf(w.paths.profile))) chmodSync(sessionsOf(w.paths.profile), 0o700);
    w.close();
  }
});

test("O25: a list of processes that fails or is empty counts as a Chrome on the profile, never as none: a /proc that cannot be read, one with no pid at all (not even the service's own), and the Mac's failed or empty list", () => {
  const w = new World();
  try {
    const profile = w.paths.profile, mark = sessionsMark(w.paths.state);
    chromeWrote(profile);
    markSessions(mark);
    const unread = new Procs({ root: join(w.dir, "no-proc"), uid: w.uid, self: w.self });
    assert.deepEqual([unread.pids(), unread.allPids()], [[], null], "pids() gives [] for a failed read; allPids() tells it");
    mkdirSync(join(w.dir, "empty-proc"));
    const empty = new Procs({ root: join(w.dir, "empty-proc"), uid: w.uid, self: w.self });
    assert.equal(empty.allPids(), null);
    for (const procs of [unread, empty, { allPids: () => null, holds: () => false, stat: () => null, mine: () => false }, { allPids: () => [], holds: () => false, stat: () => null, mine: () => false }]) {
      assert.equal(chromeOnProfile(procs, profile), true);
      assert.deepEqual(cleanSessions({ mark, profile, procs, running: false }), { kind: "busy" });
    }
    assert.deepEqual(left(profile), WROTE);
    assert.equal(marked(mark), true);
    assert.ok(w.procs.allPids()!.includes(w.self), "the world's /proc lists the service's own pid");
    assert.deepEqual(cleanSessions({ mark, profile, procs: w.procs, running: false }), { kind: "removed", files: 5 });
  } finally { w.close(); }
});

// ------------------------------------------------------------------ the Mac's end

const APP = "/Applications/Google Chrome.app";
function fakeMac(w: World): MacStart {
  return {
    app: (bin) => ({ binary: bin || CHROME_STABLE_BIN, bundle: APP, version: "156.0.8078.80", google: !bin }),
    open: async (_bundle, args) => { w.add({ argv: [CHROME_STABLE_BIN, ...args], ppid: 1 }); return 0; },
    guard: async () => ({ finish: async () => {} }),
  };
}

test("O25 on the Mac: the take of an end that no stop of the service caused removes the files; a helper that outlives the Chrome holds them, and the supervisor's next check after its end removes them; the start's take does it before its open", async () => {
  const w = new World();
  try {
    const u = new ChromeUnit(w.deps(new FakeTools(), { mac: fakeMac(w) }));
    u.config = { ...DEFAULT_CONFIG };
    const main = () => w.named("Google Chrome")[0];
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    w.end(main().pid);
    assert.equal(u.takeEnd(() => {}), true);
    assert.deepEqual(left(w.paths.profile), []);
    assert.equal(marked(sessionsMark(w.paths.state)), false);
    // A helper of the ended Chrome.
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    const helper = w.add({ argv: [CHROME_STABLE_BIN, "--type=renderer", `--user-data-dir=${w.paths.profile}`], ppid: 1 });
    w.end(main().pid);
    assert.equal(u.takeEnd(() => {}), true);
    assert.deepEqual(left(w.paths.profile), WROTE, "the helper runs");
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), WROTE);
    w.end(helper.pid);
    await u.superviseOnce(() => {});
    assert.deepEqual(left(w.paths.profile), []);
    // An end that the start takes.
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    w.end(main().pid);
    const opened: string[][] = [];
    (u as any).d.mac = { ...fakeMac(w), open: async (b: string, a: string[]) => { opened.push(left(w.paths.profile)); return fakeMac(w).open(b, a); } };
    await u.start();
    assert.deepEqual(opened, [[]], "no session file at the open");
  } finally { w.close(); }
});

test("O25 on the Mac: an end where the removal fails writes one line, also when the supervisor's own try comes before its take of that end", { skip: asRoot ? "root ignores the folder's mode" : false }, async () => {
  const w = new World();
  try {
    const u = new ChromeUnit(w.deps(new FakeTools(), { mac: fakeMac(w) }));
    u.config = { ...DEFAULT_CONFIG };
    await u.start();
    chromeWrote(w.paths.profile);
    u.markSessions();
    chmodSync(sessionsOf(w.paths.profile), 0o500);
    w.end(w.named("Google Chrome")[0].pid);
    await u.superviseOnce(() => {});
    assert.ok(w.logs.some((l) => l.includes("ended with no stop of the service")), "the check took the end");
    assert.deepEqual(lines(w), [FAILED], "one line for the end");
    await u.superviseOnce(() => {});
    assert.deepEqual(lines(w), [FAILED]);
    chmodSync(sessionsOf(w.paths.profile), 0o700);
    await u.superviseOnce(() => {});
    assert.deepEqual(lines(w), [FAILED, REMOVED(2)]);
    assert.deepEqual(left(w.paths.profile), []);
  } finally {
    if (existsSync(sessionsOf(w.paths.profile))) chmodSync(sessionsOf(w.paths.profile), 0o700);
    w.close();
  }
});

// ------------------------------------------------------------------ the job's tab writes the mark

test("O25: a job's tab (serviceJobPages) has the mark on disk before its first CDP call; a mark that cannot be written ends the open with no CDP call", async () => {
  const w = new World();
  try {
    const mark = sessionsMark(w.paths.state);
    const calls: { method: string; marked: boolean }[] = [];
    const model = {
      notReady: () => null, noList: () => false,
      open: (_scope: string, conn: { send: (t: string) => void }) => conn,
      onMessage: async (conn: { send: (t: string) => void }, m: { id: number; method: string }) => {
        calls.push({ method: m.method, marked: marked(mark) });
        conn.send(JSON.stringify({ id: m.id, error: { message: "the test ends the open here" } }));
      },
      close: async () => {},
    };
    const scopes = { jobStarts: async () => {}, jobEnds: () => {} };
    const pages = (mk: () => void) => serviceJobPages({ scopes, model: () => model as never, mark: mk })("jobs/linkedin.profile-pdf", ["linkedin.com"], "job-1");
    await assert.rejects(pages(() => markSessions(mark)).open(LINK, { signal: new AbortController().signal }), /the test ends the open here/);
    assert.deepEqual(calls[0], { method: "Target.createTarget", marked: true });
    calls.length = 0;
    rmSync(mark);
    await assert.rejects(pages(() => markSessions(join(w.dir, "none", SESSIONS_MARK))).open(LINK, { signal: new AbortController().signal }),
      (e: Error) => e instanceof PageError && /the mark of the agent browser's session files cannot be written \(ENOENT\)/.test(e.message));
    assert.deepEqual(calls, [], "no CDP call");
  } finally { w.close(); }
});

// ------------------------------------------------------------------ a real Chromium

const CHROMIUM_BIN = "/usr/bin/chromium";
const needsChromium = { skip: existsSync(CHROMIUM_BIN) ? false : `no ${CHROMIUM_BIN}` };

/** The copies of `needle` in one file, as UTF-8 and as UTF-16LE (a binary file: Buffer.indexOf, no regex). */
function copiesIn(file: string, needle: string): number {
  const b = readFileSync(file);
  let n = 0;
  for (const k of [Buffer.from(needle, "utf8"), Buffer.from(needle, "utf16le")]) for (let at = b.indexOf(k); at >= 0; at = b.indexOf(k, at + 1)) n++;
  return n;
}
const copies = (dir: string, needle: string) => (existsSync(dir) ? readdirSync(dir).reduce((n, f) => n + copiesIn(join(dir, f), needle), 0) : 0);
/** Each regular file under `dir` (no link followed) that holds `needle`, with its count. */
function copiesUnder(dir: string, needle: string, at = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = join(at, d.name);
    if (d.isDirectory()) out.push(...copiesUnder(dir, needle, rel));
    else if (d.isFile()) { const n = copiesIn(join(dir, rel), needle); if (n) out.push(`${rel}: ${n}`); }
  }
  return out;
}

test("O25 on a real Chromium, through the unit's own start and stop: a job's tab (cdpPages) opens a local fixture link with cacheable responses and closes; with no mark the stop leaves the link in the session files and the HTTP cache (the control); with the mark nothing goes while Chrome runs (the real /proc), and after the unit's stop a scan of every file of the profile finds no copy in Default/Sessions or Default/Cache, and the cache folder and its index-dir hold no file; the next start builds a new cache with an entry", { ...needsChromium, timeout: 120_000 }, async (t) => {
  const SITE = "profiles.localhost", HANDLE = "example-o25-person";
  const cacheable = { "cache-control": "max-age=3600" };
  const server = createServer((req, res) => {
    if (req.url?.startsWith(`/media/${HANDLE}/`)) { res.writeHead(200, { "content-type": "image/svg+xml", ...cacheable }); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...cacheable });
    res.end(`<!doctype html><title>A made-up page</title><main><h1>Example</h1>${req.url?.startsWith("/in/") ? `<img src="/media/${HANDLE}/photo.svg" width="8" height="8">` : ""}</main>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  const dir = tempDir("ab-sess-real-");
  const paths = unitPaths(join(dir, "state"), join(dir, "tools"));
  mkdirSync(paths.state, { mode: 0o700 });
  const link = `http://${SITE}:${port}/in/${HANDLE}`, sessions = sessionsOf(paths.profile), mark = sessionsMark(paths.state);
  let launched: Awaited<ReturnType<typeof launchChrome>> | null = null;
  // The unit's Mac form starts Chrome through `open`, with no Xvfb, and finds, records and stops it by /proc: here `open`
  // starts the box's Chromium headless on the unit's profile, with a pipe for the job's tab.
  const mac: MacStart = {
    app: () => ({ binary: CHROMIUM_BIN, bundle: "/usr/lib/chromium", version: "", google: false }),
    open: async () => { launched = await launchChrome({ chrome: CHROMIUM_BIN, args: chromeArgs({ profile: paths.profile, hosts: [SITE] }), home: dir, log: () => {} }); return 0; },
    guard: async () => ({ finish: async () => {} }),
  };
  const logs: string[] = [];
  const u = new ChromeUnit({ paths, procs: new Procs(), tools: new FakeTools(), displayFs: realDisplayFs(() => ""), which: () => null, log: (l) => logs.push(l), mac, noHistory: true });
  u.config = { ...DEFAULT_CONFIG };
  const job = async (withMark: boolean, url = link) => {
    await u.start();
    const c = launched!;
    const cdp = { send: (method: string, params: Record<string, unknown> = {}, sessionId?: string) => c.cdp.send(method, params, sessionId), listen: (f: (m: any) => void) => { const fns = new Set([f]); c.cdp.listen((m) => { for (const g of fns) g(m); }); return () => { fns.clear(); }; } };
    if (withMark) u.markSessions();
    const tab = await cdpPages(cdp, { sites: [SITE] }).open(url, { signal: new AbortController().signal });
    for (const end = Date.now() + 10_000; !(await tab.read([])).loaded && Date.now() < end;) await new Promise((r) => setTimeout(r, 100));
    assert.equal((await tab.read([])).loaded, true);
    // Chrome writes its session file some seconds after a navigation.
    for (const end = Date.now() + 15_000; url === link && copies(sessions, HANDLE) === 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 200));
    await tab.close();
  };
  const inFolders = (found: string[]) => found.filter((f) => f.startsWith(`Default${sep}Sessions${sep}`) || f.startsWith(`Default${sep}Cache${sep}`));
  try {
    await job(false);
    await u.stop();
    assert.ok(copies(sessions, HANDLE) > 0, `the control: with no mark Chrome's session files keep the job's link after the tab's close and the unit's stop (${readdirSync(sessions).join(" ")})`);
    const control = copiesUnder(paths.profile, HANDLE);
    assert.ok(control.some((f) => f.startsWith(join("Default", "Cache", "Cache_Data") + sep)), `the control: with no mark Chrome's HTTP cache keeps the job's link (${control.join("; ")})`);
    t.diagnostic(`the control's copies of the job's link: ${control.join("; ")}`);
    assert.ok(filesOf(join(paths.profile, "Default", "Cache", "Cache_Data", "index-dir"), ".").includes("./the-real-index"), "the control: Chrome's stop writes the cache's index");
    await job(true);
    await u.sessionsAtStart();
    assert.ok(copies(sessions, HANDLE) > 0, "nothing goes while Chrome runs");
    assert.ok(copiesUnder(join(paths.profile, "Default", "Cache"), HANDLE).length > 0, "the cache's files stay while Chrome runs");
    assert.equal(marked(mark), true);
    await u.stop();
    // A helper that outlives the stop holds the files until the supervisor's next check.
    for (const end = Date.now() + 10_000; marked(mark) && Date.now() < end; await new Promise((r) => setTimeout(r, 200))) await u.superviseOnce(() => {});
    assert.equal(marked(mark), false, logs.join("\n"));
    const after = copiesUnder(paths.profile, HANDLE);
    assert.deepEqual(inFolders(after), [], "no copy of the link in Default/Sessions or Default/Cache");
    assert.deepEqual(readdirSync(sessions), [], "the folder has no file");
    const cache = join(paths.profile, "Default", "Cache", "Cache_Data");
    assert.deepEqual(filesOf(cache, "."), [], "the cache folder has no file");
    assert.deepEqual(filesOf(join(cache, "index-dir"), "."), [], "index-dir has no file");
    assert.ok(logs.some((l) => /^unit: the session files and the HTTP cache of the profile are removed after a triggered job's tab \(\d+ files?\)$/.test(l)), logs.join("\n"));
    // Outside those folders (other stores, outside O25's cleanup): a fact for the report, not a check.
    t.diagnostic(`copies of the job's link in the profile after the cleanup: ${after.join("; ") || "none"}`);
    await job(false, `http://${SITE}:${port}/plain`);
    await u.stop();
    const rebuilt = [...filesOf(cache, "."), ...filesOf(join(cache, "index-dir"), "./index-dir")];
    assert.ok(rebuilt.includes("./index") && rebuilt.includes("./index-dir/the-real-index") && rebuilt.some((f) => /^\.\/[0-9a-f]{16}_0$/.test(f)), `a new cache with an entry: ${rebuilt.join(" ")}`);
    assert.deepEqual(inFolders(copiesUnder(paths.profile, HANDLE)), []);
  } finally {
    await u.stop().catch(() => {});
    await (launched as Awaited<ReturnType<typeof launchChrome>> | null)?.close();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("O25 on a real Chromium started with a relative --user-data-dir (its working folder the profile's parent): no process holds the absolute profile's argument, and the lock keeps the session files: cleanSessions with the absolute profile path is busy while it runs, and after its stop the removal runs", { ...needsChromium, timeout: 60_000 }, async (t) => {
  const dir = tempDir("ab-sess-rel-");
  try {
    const state = join(dir, "state"), profile = join(state, "profile"), home = join(dir, "home"), mark = sessionsMark(state);
    mkdirSync(state, { mode: 0o700 });
    mkdirSync(home);
    mkdirSync(sessionsOf(profile), { recursive: true });
    writeFileSync(join(sessionsOf(profile), NAMES[0]), LINK);
    markSessions(mark);
    const procs = new Procs();
    const args = chromeArgs({ profile: basename(profile), hosts: ["localhost"] });
    assert.ok(args.includes("--user-data-dir=profile"));
    const child = spawn(CHROMIUM_BIN, args, { cwd: dirname(profile), detached: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: chromeEnv(home) });
    const exited = new Promise<void>((r) => { child.once("exit", () => r()); child.once("error", () => r()); });
    try {
      const cdp = new PipeCdp(child.stdio[3] as Writable, child.stdio[4] as Readable);
      await cdp.send("Browser.getVersion", {}, undefined, 20_000);
      const target = readlinkSync(lockOf(profile)), pid = Number(target.slice(target.lastIndexOf("-") + 1));
      assert.ok(procs.holds(pid, ["--user-data-dir=profile"]), `the lock names Chrome's pid: ${pid}`);
      assert.equal(chromeOnProfile(procs, profile), false, "no process holds the absolute profile's argument");
      assert.deepEqual(cleanSessions({ mark, profile, procs, running: false }), { kind: "busy" });
      assert.ok(existsSync(join(sessionsOf(profile), NAMES[0])), "the file stays while Chrome runs");
      assert.equal(marked(mark), true);
    } finally {
      try { process.kill(-child.pid!, "SIGTERM"); } catch {}
      const ended = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 10_000))]);
      if (!ended) { try { process.kill(-child.pid!, "SIGKILL"); } catch {} await exited; }
    }
    t.diagnostic(`the lock after the SIGTERM: ${(() => { try { return readlinkSync(lockOf(profile)).replace(/^.*-/, "<host>-"); } catch (e) { return (e as NodeJS.ErrnoException).code; } })()}`);
    const r = cleanSessions({ mark, profile, procs, running: false });
    assert.equal(r.kind, "removed", JSON.stringify(r));
    assert.deepEqual(readdirSync(sessionsOf(profile)), [], "the folder has no file");
    assert.equal(marked(mark), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
