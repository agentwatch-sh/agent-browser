// `agent-browser service stop --all` (the self-contained design, sections 5.1 and 17, open point 3; board ab-v16.94.3):
// with no service running it stops this user's Chrome on the unit's profile and the unit's Xvfb, and nothing else. It
// runs on the fake world of test/fake-unit-world.ts (a fake /proc and fake signals).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unitPaths } from "../src/service/unit/paths.ts";
import { Procs } from "../src/service/unit/procs.ts";
import { writeJsonDurable } from "../src/service/unit/record.ts";
import { markSessions, marked, sessionsMark } from "../src/service/unit/sessions.ts";
import { stopAll } from "../src/service/unit/stop-all.ts";
import { World } from "./fake-unit-world.ts";

const deps = (w: World) => ({ paths: w.paths, procs: w.procs, kill: (p: number, s: NodeJS.Signals) => w.kill(p, s), clock: () => w.now, sleep: (ms: number) => w.sleep(ms) });

// C13's O25 at stop --all: what Chrome keeps of a job's tab (sessions.ts), and files outside the three folders.
const LINK = "https://www.linkedin.com/in/example-person";
const O25_FILES = ["Default/Sessions/Session_13441144276010260", "Default/Sessions/Tabs_13441144276775671", "Default/Cache/Cache_Data/4fd3c4bbdd2ea2b6_0", "Default/Cache/Cache_Data/index", "Default/Cache/Cache_Data/index-dir/the-real-index"];
const KEPT_FILES = ["Default/History", "Local State", "Default/Cache/Cache_Data/index-dir"];
function chromeWrote(profile: string): void {
  for (const f of O25_FILES) { mkdirSync(join(profile, f, ".."), { recursive: true }); writeFileSync(join(profile, f), LINK); }
  writeFileSync(join(profile, "Default", "History"), "kept");
  writeFileSync(join(profile, "Local State"), "{}");
}
const o25Left = (profile: string) => O25_FILES.filter((f) => existsSync(join(profile, f)));
const keptLeft = (profile: string) => KEPT_FILES.filter((f) => existsSync(join(profile, f)));
const jobsProfile = (state: string) => join(state, "profiles", "jobs", "profile");
const o25Lines = (logs: string[]) => logs.filter((l) => l.includes("session file"));
const REMOVED = (who: string, n: number) => `service stop --all: the session files and the HTTP cache of ${who} are removed after a triggered job's tab (${n} files)`;
const FAILED = (who: string, code: string) => `service stop --all: the session files and the HTTP cache of ${who} could not be removed (${code}); the mark stays, and the service's next start tries again`;
const BUSY = (who: string) => `service stop --all: a process still runs on ${who} after the stop, so its session files and HTTP cache stay, and the mark too; the service's next start tries again`;
const REFUSED = (why: string) => `service stop --all: the state folder is no real folder of this user (${why}), so no session file or HTTP cache is removed, and the marks stay`;

test("stop --all: SIGTERM to each Chrome root on the profile, then the record's Xvfb (its display and the X auth file) and any other Xvfb with the X auth file; a child left after the grace gets its own SIGKILL", async () => {
  const w = new World();
  try {
    const profile = `--user-data-dir=${w.paths.profile}`;
    const chrome = w.add({ argv: ["/opt/google/chrome/chrome", profile] });
    const renderer = w.add({ argv: ["/opt/google/chrome/chrome", "--type=renderer", profile], ppid: chrome.pid, pgrp: 1, stubborn: true });
    const x1 = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-auth", w.paths.xauth] });
    const x2 = w.add({ argv: ["/usr/bin/Xvfb", ":174", "-auth", w.paths.xauth] });
    writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: x1.pid, chrome_pid: chrome.pid });
    const stopped = await stopAll(deps(w));
    assert.deepEqual(stopped, [["Chrome", chrome.pid], ["Xvfb", x1.pid], ["Xvfb", x2.pid]]);
    assert.deepEqual(w.signals, [[chrome.pid, "SIGTERM"], [renderer.pid, "SIGKILL"], [x1.pid, "SIGTERM"], [x2.pid, "SIGTERM"]]);
    assert.equal(w.live.size, 0);
    assert.deepEqual(JSON.parse(JSON.stringify(await stopAll(deps(w)))), [], "nothing left: nothing to stop");
  } finally { w.close(); }
});

// Board ab-4wh.21 (point 7): the stdout line names each Xvfb that got a signal, as each Chrome root, not one that ended
// between the scan and its signal.
test("stop --all names only an Xvfb that got a signal: one that ends between the scan and its SIGTERM is not named and gets no signal", async () => {
  const w = new World();
  try {
    const x1 = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-auth", w.paths.xauth] });
    const x2 = w.add({ argv: ["/usr/bin/Xvfb", ":174", "-auth", w.paths.xauth] });
    writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: x1.pid });
    // The reads of the fake /proc; x2 ends right before the read of its arguments that comes before its signal.
    const procs = new (class extends Procs {
      override holds(pid: number, markers: readonly string[]) { if (pid === x2.pid) w.end(pid); return super.holds(pid, markers); }
    })({ root: w.proc, uid: w.uid, self: w.self });
    const stopped = await stopAll({ ...deps(w), procs });
    assert.deepEqual(stopped, [["Xvfb", x1.pid]]);
    assert.deepEqual(w.signals, [[x1.pid, "SIGTERM"]]);
  } finally { w.close(); }
});

test("stop --all through a link (review-106 note 9): a state folder given through a link finds the unit's Chrome and Xvfb, and so does the real folder when they run on the link's path", async () => {
  for (const runOn of ["real", "link"] as const) {
    const w = new World();
    try {
      const link = join(w.dir, "state-link");
      symlinkSync(w.paths.state, link);
      const viaLink = unitPaths(link, w.paths.tools);
      const on = runOn === "real" ? w.paths : viaLink;
      const chrome = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${on.profile}`] });
      const x = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-auth", on.xauth] });
      writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: x.pid, chrome_pid: chrome.pid });
      const given = runOn === "real" ? viaLink : w.paths;
      const stopped = await stopAll({ ...deps(w), paths: given });
      assert.deepEqual(stopped, [["Chrome", chrome.pid], ["Xvfb", x.pid]], `they run on the ${runOn} path`);
      assert.equal(w.live.size, 0);
    } finally { w.close(); }
  }
});

test("stop --all never signals another user's process, another profile, a similar profile path, an xauth that names the file, or a record pid that runs another program; it writes no file", async () => {
  const w = new World();
  try {
    const profile = `--user-data-dir=${w.paths.profile}`;
    const keep = [
      w.add({ argv: ["/usr/bin/chromium", profile], uid: w.uid + 1 }),
      w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=/home/user/.config/chromium"] }),
      w.add({ argv: ["/usr/bin/chromium", `${profile}-old`] }),
      w.add({ argv: ["/usr/bin/xauth", "-f", w.paths.xauth, "add", ":173"], exe: "/usr/bin/xauth" }),
      w.add({ argv: ["/usr/bin/vim", ":173", w.paths.xauth], exe: "/usr/bin/vim" }),
    ];
    writeJsonDurable(w.paths.unitFile, { wanted: true, display: 173, xvfb_pid: keep[4].pid });
    const before = JSON.stringify(JSON.parse(readFileSync(w.paths.unitFile, "utf8")));
    assert.deepEqual(await stopAll(deps(w)), []);
    assert.deepEqual(w.signals, []);
    for (const p of keep) assert.ok(w.alive(p.pid));
    assert.equal(JSON.stringify(JSON.parse(readFileSync(w.paths.unitFile, "utf8"))), before, "the record stays: only the owner writes it");
  } finally { w.close(); }
});

// C12, the repo profiles (the stops): `service stop --all` also stops each Chrome on a profile folder,
// `<state>/profiles/<key>/profile`, and each Xvfb with `-auth <state>/profiles/<key>/xauth`, of this user only, by real
// paths, and writes no file.
test("stop --all and the repo profiles: each Chrome on <state>/profiles/<key>/profile (its root SIGTERM, a child left SIGKILL) and each Xvfb with -auth <state>/profiles/<key>/xauth, by each such argument (also a later one), also through a link to the state folder; never another user's, a name that is no profile key, a path beside the profile, an xauth that is no Xvfb's, or an Xvfb with the file in another place of its arguments; no file is written", async () => {
  for (const via of ["given", "link"] as const) {
    const w = new World();
    try {
      const link = join(w.dir, "state-link");
      symlinkSync(w.paths.state, link);
      const on = via === "given" ? w.paths.state : link;
      const prof = (key: string, leaf = "profile") => join(on, "profiles", key, leaf);
      const a = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${prof("acme.web")}`] });
      const aChild = w.add({ argv: ["/opt/google/chrome/chrome", "--type=renderer", `--user-data-dir=${prof("acme.web")}`], ppid: a.pid, pgrp: 1, stubborn: true });
      const jobs = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${prof("jobs")}`] });
      const ax = w.add({ argv: ["/usr/bin/Xvfb", ":175", "-auth", prof("acme.web", "xauth")] });
      const nx = w.add({ argv: ["/usr/bin/Xvfb", ":176", "-auth", prof("no-repo", "xauth")] });
      // Each value counts: a later --user-data-dir or -auth of a profile behind an earlier one that names no profile.
      const late = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${join(on, "elsewhere")}`, `--user-data-dir=${prof("other.tool")}`] });
      const lx = w.add({ argv: ["/usr/bin/Xvfb", ":177", prof("acme.web", "xauth"), "-auth", join(on, "elsewhere", "xauth"), "-auth", prof("other.tool", "xauth")] });
      const keep = [
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${prof("acme.web")}`], uid: w.uid + 1 }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${prof("blanket")}`] }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${prof("acme.web")}-old`] }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${join(on, "profiles", "acme.web", "profile", "Default")}`] }),
        w.add({ argv: ["/usr/bin/xauth", "-f", prof("acme.web", "xauth"), "add", ":175"], exe: "/usr/bin/xauth" }),
        w.add({ argv: ["/usr/bin/Xvfb", ":177", prof("acme.web", "xauth")] }),
        w.add({ argv: ["/usr/bin/Xvfb", ":178", "-auth", prof("acme.web", "xauth")], uid: w.uid + 1 }),
      ];
      const before = readdirSync(w.paths.state, { recursive: true }).sort();
      const stopped = await stopAll(deps(w));
      assert.deepEqual(stopped, [["Chrome", a.pid], ["Chrome", jobs.pid], ["Chrome", late.pid], ["Xvfb", ax.pid], ["Xvfb", nx.pid], ["Xvfb", lx.pid]], via);
      assert.deepEqual(w.signals, [[a.pid, "SIGTERM"], [jobs.pid, "SIGTERM"], [late.pid, "SIGTERM"], [aChild.pid, "SIGKILL"], [ax.pid, "SIGTERM"], [nx.pid, "SIGTERM"], [lx.pid, "SIGTERM"]], via);
      for (const p of keep) assert.ok(w.alive(p.pid), `${via}: ${p.argv.join(" ")}`);
      assert.deepEqual(readdirSync(w.paths.state, { recursive: true }).sort(), before, `${via}: no file is written`);
    } finally { w.close(); }
  }
});

// C13's O25 at the switch-off: the Mac's switch-off runs stop --all after the service's own stop, which leaves the agent
// Chrome to the next owner; stop --all removes the session files and the HTTP cache by the marks, after its stops.
test("stop --all and O25: with the unit's mark and the profile jobs' mark, after all the stops (the Xvfb's too) each regular file of Default/Sessions, Cache_Data and its index-dir goes on both profiles, then both marks, with one line each; the files were all there at each signal; files outside those folders and a mark of a name that is no profile key stay", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state), other = join(w.paths.state, "profiles", "blanket", "profile");
    for (const p of [unitProfile, jobs, other]) chromeWrote(p);
    const marks = [sessionsMark(w.paths.state), sessionsMark(w.paths.state, "jobs"), sessionsMark(w.paths.state, "blanket")];
    for (const m of marks) markSessions(m);
    const chrome = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${unitProfile}`] });
    w.add({ argv: ["/usr/bin/chromium", "--type=renderer", `--user-data-dir=${unitProfile}`], ppid: chrome.pid, pgrp: 1, stubborn: true });
    const jobsChrome = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${jobs}`] });
    const x = w.add({ argv: ["/usr/bin/Xvfb", ":173", "-auth", w.paths.xauth] });
    const atSignal: number[] = [];
    const logs: string[] = [];
    const stopped = await stopAll({ ...deps(w), log: (l: string) => logs.push(l), kill: (p: number, s: NodeJS.Signals) => { atSignal.push(o25Left(unitProfile).length + o25Left(jobs).length); w.kill(p, s); } });
    assert.deepEqual(stopped, [["Chrome", chrome.pid], ["Chrome", jobsChrome.pid], ["Xvfb", x.pid]]);
    assert.deepEqual(atSignal, [10, 10, 10, 10], "the removal comes after the stops, the Xvfb's too");
    assert.equal(w.live.size, 0);
    assert.deepEqual([o25Left(unitProfile), o25Left(jobs)], [[], []]);
    assert.deepEqual([keptLeft(unitProfile), keptLeft(jobs)], [KEPT_FILES, KEPT_FILES], "the files outside the folders stay, and the folders too");
    assert.deepEqual(marks.map((m) => marked(m)), [false, false, true], "both marks went; blanket is no profile key");
    assert.deepEqual(o25Left(other), O25_FILES, "no profile key, nothing goes");
    assert.deepEqual(o25Lines(logs), [REMOVED("the unit's profile", 5), REMOVED("the profile jobs", 5)]);
    assert.ok(o25Lines(logs).every((l) => !l.includes(w.dir) && !l.includes("Session_") && !l.includes("Cache_Data")), "no path and no file name");
    logs.length = 0;
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
    assert.deepEqual(o25Lines(logs), [], "no mark, no line");
  } finally { w.close(); }
});

test("stop --all and O25 after a crash: the marks are there and no process runs at all: each profile's files and its mark go, with one line each", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
    chromeWrote(unitProfile);
    chromeWrote(jobs);
    markSessions(sessionsMark(w.paths.state));
    markSessions(sessionsMark(w.paths.state, "jobs"));
    const logs: string[] = [];
    assert.deepEqual(await stopAll({ ...deps(w), log: (l: string) => logs.push(l) }), []);
    assert.deepEqual(w.signals, []);
    assert.deepEqual([o25Left(unitProfile), o25Left(jobs)], [[], []]);
    assert.deepEqual([marked(sessionsMark(w.paths.state)), marked(sessionsMark(w.paths.state, "jobs"))], [false, false]);
    assert.deepEqual(o25Lines(logs), [REMOVED("the unit's profile", 5), REMOVED("the profile jobs", 5)]);
  } finally { w.close(); }
});

test("stop --all and O25 with no mark: the session files and the HTTP cache of the unit's profile and of the profile jobs stay, no line, and the state folder keeps its files", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
    chromeWrote(unitProfile);
    chromeWrote(jobs);
    w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${unitProfile}`] });
    w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${jobs}`] });
    const before = readdirSync(w.paths.state, { recursive: true }).sort();
    const logs: string[] = [];
    assert.equal((await stopAll({ ...deps(w), log: (l: string) => logs.push(l) })).length, 2);
    assert.deepEqual([o25Left(unitProfile), o25Left(jobs)], [O25_FILES, O25_FILES]);
    assert.deepEqual(o25Lines(logs), []);
    assert.deepEqual(readdirSync(w.paths.state, { recursive: true }).sort(), before);
  } finally { w.close(); }
});

test("stop --all and O25 with a process still on the unit's profile after the stop (it ignores both signals): nothing of that profile goes, its mark stays and one line says so, while the profile jobs is cleaned; the process counts also when it names the profile through a link to the state folder and the command gets the real folder", async () => {
  for (const via of ["given", "link"] as const) {
    const w = new World();
    try {
      const link = join(w.dir, "state-link");
      symlinkSync(w.paths.state, link);
      const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
      chromeWrote(unitProfile);
      chromeWrote(jobs);
      markSessions(sessionsMark(w.paths.state));
      markSessions(sessionsMark(w.paths.state, "jobs"));
      const stuck = w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${via === "given" ? unitProfile : join(link, "profile")}`] });
      w.add({ argv: ["/usr/bin/chromium", `--user-data-dir=${jobs}`] });
      const logs: string[] = [];
      await stopAll({ ...deps(w), log: (l: string) => logs.push(l), kill: (p: number, s: NodeJS.Signals) => { if (p === stuck.pid) w.signals.push([p, s]); else w.kill(p, s); } });
      assert.deepEqual(w.signals.filter(([p]) => p === stuck.pid), [[stuck.pid, "SIGTERM"], [stuck.pid, "SIGKILL"]], via);
      assert.ok(w.alive(stuck.pid));
      assert.deepEqual(o25Left(unitProfile), O25_FILES, `${via}: nothing goes while the process runs`);
      assert.equal(marked(sessionsMark(w.paths.state)), true, via);
      assert.deepEqual(o25Left(jobs), [], via);
      assert.equal(marked(sessionsMark(w.paths.state, "jobs")), false, via);
      assert.deepEqual(o25Lines(logs), [BUSY("the unit's profile"), REMOVED("the profile jobs", 5)], via);
    } finally { w.close(); }
  }
});

test("stop --all and O25 with a Chrome that names the unit's profile in a form that onProfile cannot see (a relative --user-data-dir) but whose pid is in the profile's SingletonLock: it gets no signal, nothing of that profile goes, its mark stays, the busy line comes, the command ends with exit 0 (stopAll resolves), and the profile jobs is cleaned", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
    chromeWrote(unitProfile);
    chromeWrote(jobs);
    markSessions(sessionsMark(w.paths.state));
    markSessions(sessionsMark(w.paths.state, "jobs"));
    const hidden = w.add({ argv: ["/usr/bin/chromium", "--user-data-dir=profile"] });
    symlinkSync(`studio.local-${hidden.pid}`, join(unitProfile, "SingletonLock"));
    const logs: string[] = [];
    assert.deepEqual(await stopAll({ ...deps(w), log: (l: string) => logs.push(l) }), []);
    assert.deepEqual(w.signals, [], "onProfile does not see it");
    assert.ok(w.alive(hidden.pid));
    assert.deepEqual(o25Left(unitProfile), O25_FILES, "nothing goes while its pid is in the lock");
    assert.equal(marked(sessionsMark(w.paths.state)), true);
    assert.deepEqual([o25Left(jobs), marked(sessionsMark(w.paths.state, "jobs"))], [[], false]);
    assert.deepEqual(o25Lines(logs), [BUSY("the unit's profile"), REMOVED("the profile jobs", 5)]);
    w.end(hidden.pid);
    logs.length = 0;
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
    assert.deepEqual(o25Lines(logs), [REMOVED("the unit's profile", 5)], "the lock names a pid that ended");
  } finally { w.close(); }
});

test("stop --all and O25 with a link in place of a folder: a link at the unit's Default/Sessions and at the profile jobs' Cache_Data is never followed and stays, the other folders' files go, and both marks stay, with one line each", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
    chromeWrote(unitProfile);
    chromeWrote(jobs);
    const elsewhere = join(w.dir, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "Session_1"), LINK);
    const links = [join(unitProfile, "Default", "Sessions"), join(jobs, "Default", "Cache", "Cache_Data")];
    for (const at of links) {
      rmSync(at, { recursive: true });
      symlinkSync(elsewhere, at);
    }
    markSessions(sessionsMark(w.paths.state));
    markSessions(sessionsMark(w.paths.state, "jobs"));
    const logs: string[] = [];
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
    assert.deepEqual(readdirSync(elsewhere), ["Session_1"], "no link is followed");
    assert.deepEqual(links.map((at) => lstatSync(at).isSymbolicLink()), [true, true], "the links stay");
    assert.deepEqual(o25Left(unitProfile).filter((f) => f.startsWith("Default/Cache/")), [], "the unit's cache files went");
    assert.deepEqual(o25Left(jobs).filter((f) => f.startsWith("Default/Sessions/")), [], "the profile jobs' session files went");
    assert.equal(marked(sessionsMark(w.paths.state)), true);
    assert.equal(marked(sessionsMark(w.paths.state, "jobs")), true);
    assert.deepEqual(o25Lines(logs), [FAILED("the unit's profile", "ENOTDIR"), FAILED("the profile jobs", "ENOTDIR")]);
  } finally { w.close(); }
});

test("stop --all and O25 with a link above the profile: a link at <state>/profiles/jobs or at <state>/profiles is never followed: nothing goes at its target, the link and the mark stay, one line; the unit's profile is cleaned", async () => {
  for (const at of ["profiles/jobs", "profiles"] as const) {
    const w = new World();
    try {
      const target = join(w.dir, "elsewhere");
      const targetProfile = at === "profiles" ? join(target, "jobs", "profile") : join(target, "profile");
      chromeWrote(targetProfile);
      chromeWrote(w.paths.profile);
      mkdirSync(join(w.paths.state, "profiles"), { recursive: true });
      const linkAt = join(w.paths.state, ...at.split("/"));
      if (at === "profiles") rmSync(linkAt, { recursive: true });
      symlinkSync(target, linkAt);
      markSessions(sessionsMark(w.paths.state));
      markSessions(sessionsMark(w.paths.state, "jobs"));
      const logs: string[] = [];
      await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
      assert.deepEqual(o25Left(targetProfile), O25_FILES, `${at}: nothing goes at the link's target`);
      assert.ok(lstatSync(linkAt).isSymbolicLink(), `${at}: the link stays`);
      assert.equal(marked(sessionsMark(w.paths.state, "jobs")), true, at);
      assert.deepEqual(o25Left(w.paths.profile), [], at);
      assert.deepEqual(o25Lines(logs), [REMOVED("the unit's profile", 5), FAILED("the profile jobs", "ENOTDIR")], at);
    } finally { w.close(); }
  }
});

test("stop --all and O25 in a refused state folder: a state folder given as a link, or one whose owner is not the user of the process reads (a run as another user), removes nothing and keeps the marks, with one line", async () => {
  for (const why of ["link", "owner"] as const) {
    const w = new World();
    try {
      const link = join(w.dir, "state-link");
      symlinkSync(w.paths.state, link);
      const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
      chromeWrote(unitProfile);
      chromeWrote(jobs);
      markSessions(sessionsMark(w.paths.state));
      markSessions(sessionsMark(w.paths.state, "jobs"));
      const logs: string[] = [];
      const procs = why === "owner" ? new Procs({ root: w.proc, uid: w.uid + 1, self: w.self }) : w.procs;
      await stopAll({ ...deps(w), procs, paths: why === "link" ? unitPaths(link, w.paths.tools) : w.paths, log: (l: string) => logs.push(l) });
      assert.deepEqual([o25Left(unitProfile), o25Left(jobs)], [O25_FILES, O25_FILES], why);
      assert.deepEqual([marked(sessionsMark(w.paths.state)), marked(sessionsMark(w.paths.state, "jobs"))], [true, true], why);
      assert.deepEqual(o25Lines(logs), [REFUSED(why === "link" ? "it is a link" : "it is not a folder of this user")], why);
    } finally { w.close(); }
  }
});

test("stop --all and O25 with a mark path that is no regular file (a folder, a link to a file): it is no mark, so nothing goes and no line comes", async () => {
  const w = new World();
  try {
    const unitProfile = w.paths.profile, jobs = jobsProfile(w.paths.state);
    chromeWrote(unitProfile);
    chromeWrote(jobs);
    mkdirSync(sessionsMark(w.paths.state));
    const file = join(w.dir, "a-file");
    writeFileSync(file, "{}");
    symlinkSync(file, sessionsMark(w.paths.state, "jobs"));
    const logs: string[] = [];
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
    assert.deepEqual([o25Left(unitProfile), o25Left(jobs)], [O25_FILES, O25_FILES]);
    assert.ok(lstatSync(sessionsMark(w.paths.state)).isDirectory() && lstatSync(sessionsMark(w.paths.state, "jobs")).isSymbolicLink());
    assert.deepEqual(o25Lines(logs), []);
  } finally { w.close(); }
});

// C12, the travel (the serving box): `service stop --all` also stops each Chrome on `<state>/travel.noindex/t-<16 hex>/profile`,
// then deletes `<state>/travel.noindex` with no link followed.
const TRAVEL_A = "t-0123456789abcdef", TRAVEL_B = "t-fedcba9876543210";
const travelProfile = (on: string, travel: string) => join(on, "travel.noindex", travel, "profile");
function travelFolder(state: string, travel: string): void {
  mkdirSync(join(state, "travel.noindex", travel, "profile", "Default"), { recursive: true });
  writeFileSync(join(state, "travel.noindex", ".metadata_never_index"), "");
  writeFileSync(join(state, "travel.noindex", travel, "lease.json"), "{}");
  writeFileSync(join(state, "travel.noindex", travel, "profile", "Default", "Cookies"), "COOKIE-DATA");
}

test("stop --all and the travel: each Chrome on <state>/travel.noindex/t-<16 hex>/profile (its root SIGTERM, a child left SIGKILL), also through a link to the state folder; never another user's, a name that is no travel key, or a path beside the profile; then travel.noindex goes", async () => {
  for (const via of ["given", "link"] as const) {
    const w = new World();
    try {
      const link = join(w.dir, "state-link");
      symlinkSync(w.paths.state, link);
      const on = via === "given" ? w.paths.state : link;
      travelFolder(w.paths.state, TRAVEL_A);
      travelFolder(w.paths.state, TRAVEL_B);
      const a = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(on, TRAVEL_A)}`] });
      const aChild = w.add({ argv: ["/opt/google/chrome/chrome", "--type=renderer", `--user-data-dir=${travelProfile(on, TRAVEL_A)}`], ppid: a.pid, pgrp: 1, stubborn: true });
      const b = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(on, TRAVEL_B)}`] });
      const keep = [
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(on, TRAVEL_A)}`], uid: w.uid + 1 }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(on, "t-short")}`] }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(on, TRAVEL_A)}-old`] }),
        w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${join(on, "travel.noindex", TRAVEL_A, "home")}`] }),
      ];
      const stopped = await stopAll(deps(w));
      assert.deepEqual(stopped, [["Chrome", a.pid], ["Chrome", b.pid]], via);
      assert.deepEqual(w.signals, [[a.pid, "SIGTERM"], [b.pid, "SIGTERM"], [aChild.pid, "SIGKILL"]], via);
      for (const p of keep) assert.ok(w.alive(p.pid), `${via}: ${p.argv.join(" ")}`);
      assert.equal(existsSync(join(w.paths.state, "travel.noindex")), false, `${via}: the folder goes`);
    } finally { w.close(); }
  }
});

test("stop --all deletes travel.noindex after the Chromes stopped, and says nothing when there is none", async () => {
  const w = new World();
  try {
    travelFolder(w.paths.state, TRAVEL_A);
    const chrome = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(w.paths.state, TRAVEL_A)}`] });
    let there: boolean | null = null;
    const logs: string[] = [];
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l), kill: (p: number, s: NodeJS.Signals) => { there = existsSync(join(w.paths.state, "travel.noindex", TRAVEL_A)); w.kill(p, s); } });
    assert.equal(there, true, "the folder is still there at the signal");
    assert.equal(w.alive(chrome.pid), false);
    assert.equal(existsSync(join(w.paths.state, "travel.noindex")), false);
    assert.deepEqual(logs.filter((l) => l.includes("travel")), []);
    await stopAll({ ...deps(w), log: (l: string) => logs.push(l) });
    assert.deepEqual(logs.filter((l) => l.includes("travel")), []);
  } finally { w.close(); }
});

test("stop --all and a link in the travel folder: a link at travel.noindex goes as a link and its target stays, with no Chrome signalled for the target; a link inside a travel's folder goes as a link too", async () => {
  const w = new World();
  try {
    const target = join(w.dir, "elsewhere");
    travelFolder(target, TRAVEL_A);
    const targetCookies = join(target, "travel.noindex", TRAVEL_A, "profile", "Default", "Cookies");
    symlinkSync(join(target, "travel.noindex"), join(w.paths.state, "travel.noindex"));
    const onTarget = w.add({ argv: ["/opt/google/chrome/chrome", `--user-data-dir=${travelProfile(w.paths.state, TRAVEL_A)}`] });
    const stopped = await stopAll(deps(w));
    assert.deepEqual(stopped, [], "no Chrome is signalled on a profile behind a link");
    assert.ok(w.alive(onTarget.pid));
    assert.equal(lstatSync(join(w.paths.state, "travel.noindex"), { throwIfNoEntry: false }), undefined, "the link is gone");
    assert.equal(readFileSync(targetCookies, "utf8"), "COOKIE-DATA", "its target stays");

    travelFolder(w.paths.state, TRAVEL_B);
    const outside = join(w.dir, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "KEPT");
    symlinkSync(outside, join(w.paths.state, "travel.noindex", TRAVEL_B, "home"));
    await stopAll(deps(w));
    assert.equal(existsSync(join(w.paths.state, "travel.noindex")), false);
    assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "KEPT", "a link inside goes as a link");
  } finally { w.close(); }
});

test("stop --all with travel.noindex as a file goes; in a state folder of another user nothing goes, with one line", async () => {
  const w = new World();
  try {
    writeFileSync(join(w.paths.state, "travel.noindex"), "a file");
    await stopAll(deps(w));
    assert.equal(existsSync(join(w.paths.state, "travel.noindex")), false);

    travelFolder(w.paths.state, TRAVEL_A);
    const logs: string[] = [];
    const procs = new Procs({ root: w.proc, uid: w.uid + 1, self: w.self });
    await stopAll({ ...deps(w), procs, log: (l: string) => logs.push(l) });
    assert.equal(existsSync(join(w.paths.state, "travel.noindex", TRAVEL_A)), true, "another user's folder stays");
    assert.deepEqual(logs.filter((l) => l.includes("travel.noindex")), ["service stop --all: the state folder is no real folder of this user (it is not a folder of this user), so travel.noindex is not deleted"]);
  } finally { w.close(); }
});
