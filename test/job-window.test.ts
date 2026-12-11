// C11 and C13, the job window (the job window design, docs/superpowers/specs/2026-12-08-job-private-window-design.md, section 3;
// chrome-extension's C4 and C10 on its branch receiver-job-window): a triggered job's Target.createTarget on the model
// opens C10's windows.create with the mark job, copies the kind's cookies (C4's job_cookies) before its answer, and the
// job tab is an agent tab of the job's scope in a private window. The job's incognito download items are the job's
// connection's only. The fake receiver answers as the receiver's vector test/vectors/job.json says; no browser starts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ChromeDownloads } from "../src/relay/chrome-downloads.ts";
import { JOB_POPUP_EVENT, JOB_POPUP_TABS, JOB_WINDOW_TEXT, type JobWindowPort } from "../src/relay/model.ts";
import { JOB_DOWNLOAD_TAB_EVENT, JOB_FILE_EVENT, JOB_PAGE_TEXT, jobPagePoll, jobPageScript } from "../src/relay/job-page-script.ts";
import type { CdpEvent, JobCdp } from "../src/service/jobs/page.ts";
import { JOB_MAC_RECEIVER, JOB_NOT_MINIMIZED, ServiceJobWindows, versionAtLeast } from "../src/service/jobs/tabs.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { eraseLeftItems, ERASED_FILE, OneTimeErase, SHARED_PROFILE } from "../src/service/jobs/erase.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const JOB = "jobs/linkedin.profile-pdf";
const LINE = { t: "allowlist", lists: { li: ["linkedin.com"], a: ["a.example"] }, scopes: { [JOB]: "li", s1: "a" }, default: null };
const JOB_WINDOW_ARGS = [{ url: "about:blank", incognito: true, focused: false }, JOB, "job"];

/** A connection of the model with no socket (the service's own, as the job's: src/service/jobs/tabs.ts). */
function modelConn(h: Harness, scope: string, admission: "local" | "remote"): { cdp: JobCdp; events: CdpEvent[]; close(): Promise<void> } {
  const model = h.relay.model;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  const events: CdpEvent[] = [];
  let next = 1;
  const conn = model.open(scope, {
    send: (text: string) => {
      const m = JSON.parse(text);
      if (typeof m.id !== "number") { events.push(m); return; }
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) p?.reject(new Error(String(m.error.message))); else p?.resolve(m.result ?? {});
    },
    close: () => {},
  } as never, null, admission);
  return {
    events,
    cdp: {
      send: (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        const id = next++;
        pending.set(id, { resolve, reject });
        void model.onMessage(conn, { id, method, params, ...(sessionId ? { sessionId } : {}) });
      }),
      listen: () => () => {},
    },
    close: () => model.close(conn),
  };
}

async function rig(f: (x: { h: Harness; cookies: string[]; port: JobWindowPort }) => Promise<void>, o: { minimized?: boolean; port?: boolean; downloadWaitMs?: number } = {}): Promise<void> {
  const h = await harness({ windowPerPage: false, remoteScopes: true, ...(o.downloadWaitMs ? { downloadWaitMs: o.downloadWaitMs } : {}) } as never);
  try {
    await h.ready(LINE);
    const cookies: string[] = [];
    const port: JobWindowPort = {
      sites: (scope) => (scope === JOB ? ["linkedin.com"] : null),
      // The order: each copy after the window's windows.create (its count then) and before the job's answer.
      cookies: async (tab, domain) => { cookies.push(`${tab} ${domain} after ${h.fake.sent("windows.create").length} windows.create`); return 4; },
      minimized: o.minimized === true,
    };
    if (o.port !== false) h.relay.model.setJobWindow(port);
    await f({ h, cookies, port });
  } finally { await h.close(); }
}

test("C11, the job window: a job's Target.createTarget sends windows.create with the mark job (incognito, not focused; on the Mac minimized), never tabs.create, then job_cookies for each of the kind's sites before its answer; the job tab is the window's first tab, an agent tab of the job's scope that no other connection sees", async () => {
  for (const minimized of [false, true]) {
    await rig(async ({ h, cookies }) => {
      const c = modelConn(h, JOB, "remote");
      const { targetId } = await c.cdp.send("Target.createTarget", { url: "about:blank", background: true });
      const [args] = h.fake.sent("windows.create").map((q) => q.args);
      assert.deepEqual(args, minimized ? [{ ...JOB_WINDOW_ARGS[0] as object, state: "minimized" }, JOB, "job"] : JOB_WINDOW_ARGS);
      assert.equal(h.fake.sent("tabs.create").length, 0);
      const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
      assert.equal(tab.incognito, true, "the window's first tab");
      assert.deepEqual(cookies, [`${tab.id} linkedin.com after 1 windows.create`], "the cookies before the answer, into the job tab");
      assert.equal(h.relay.model.isJobTab(tab.id), true);
      assert.equal(h.relay.model.isHidden(tab.id), false, "a job tab is no hidden tab");
      const s = await c.cdp.send("Target.attachToTarget", { targetId, flatten: true });
      assert.equal(typeof s.sessionId, "string", "the job's connection attaches its tab");
      const other = modelConn(h, "s1", "local");
      assert.deepEqual((await other.cdp.send("Target.getTargets")).targetInfos, [], "another scope's connection sees no job tab");
      await other.close();
      await c.close();
    }, { minimized });
  }
});

test("C11, the job window: the receiver's refusals reach the job as they are (another private window is open, not allowed in incognito, no list for this scope); an answer that is no incognito window with a tab, a failed job_cookies and a model with no job window fail the call; a connection of another scope opens its tab as before", async () => {
  for (const refusal of ["another private window is open", "not allowed in incognito"]) {
    await rig(async ({ h, cookies }) => {
      h.fake.jobRefusal = refusal;
      await assert.rejects(modelConn(h, JOB, "remote").cdp.send("Target.createTarget", { url: "about:blank" }), (e: Error) => e.message === refusal);
      assert.deepEqual(cookies, [], `${refusal}: no copy`);
    });
  }
  await rig(async ({ h }) => {
    h.fake.op = ({ op, args }) => (op === "windows.create" && args[2] === "job" ? { id: 3, state: "normal", focused: false, tabs: [{ id: 30, windowId: 3, url: "", incognito: false }] } : undefined);
    await assert.rejects(modelConn(h, JOB, "remote").cdp.send("Target.createTarget", { url: "about:blank" }), (e: Error) => e.message === JOB_WINDOW_TEXT.notIncognito);
  });
  await rig(async ({ h, port }) => {
    port.cookies = async () => { throw new Error("cookies failed"); };
    await assert.rejects(modelConn(h, JOB, "remote").cdp.send("Target.createTarget", { url: "about:blank" }), (e: Error) => e.message === `${JOB_WINDOW_TEXT.cookies} (cookies failed)`);
    assert.equal(h.fake.sent("windows.create").length, 1, "the window opened: the job's end sends job_end");
  });
  await rig(async ({ h }) => {
    await assert.rejects(modelConn(h, JOB, "remote").cdp.send("Target.createTarget", { url: "about:blank" }), (e: Error) => e.message === JOB_WINDOW_TEXT.noPort);
    assert.equal(h.fake.requests.filter((q) => q.op === "windows.create" || q.op === "tabs.create").length, 0, "no window and no tab");
  }, { port: false });
  await rig(async ({ h, cookies }) => {
    const local = modelConn(h, "s1", "local");
    await local.cdp.send("Target.createTarget", { url: "about:blank", background: true });
    assert.deepEqual([h.fake.sent("tabs.create").length, h.fake.sent("windows.create").length, cookies.length], [1, 0, 0], "an agent's tab, with no window and no copy");
    await local.close();
  });
});

test("C11, the job window: a popup of a job tab is a job tab of the job's scope (not hidden), and an incognito tab of no job (the operator's own) stays hidden", async () => {
  await rig(async ({ h }) => {
    const c = modelConn(h, JOB, "remote");
    const { targetId } = await c.cdp.send("Target.createTarget", { url: "about:blank" });
    const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
    const popup = h.fake.newTab("about:blank", tab);
    await until(() => h.relay.model.isJobTab(popup.id), "the popup as a job tab");
    assert.equal(h.relay.model.isHidden(popup.id), false);
    h.fake.emit("tabs.onCreated", { tab: { id: 99, windowId: 9, index: 0, active: true, url: "", title: "", status: "complete", incognito: true }, attached: false, held: false });
    await until(() => h.relay.model.isHidden(99), "the operator's private tab is hidden");
    assert.equal(h.relay.model.isJobTab(99), false);
    await c.close();
  });
});

test("C11, the job window: the job's download has an incognito item, which ties to it alone, and C11's rule removes Chrome's copy of the job's file; a download of another connection never takes an incognito item", async () => {
  await rig(async ({ h }) => {
    const dir = tempDir("tjobs-window-");
    const folder = join(dir, "Downloads");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      h.relay.model.setChromeDownloads(new ChromeDownloads(folder));
      const c = modelConn(h, JOB, "remote");
      const { targetId } = await c.cdp.send("Target.createTarget", { url: "about:blank" });
      const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
      const file = join(folder, "Profile.pdf"), url = "https://www.linkedin.com/ambry/?x=made-up";
      writeFileSync(file, "%PDF-1.4 made up");
      const ev = (method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId: tab.id }, method, params });
      h.fake.downloads.push({ id: 9, url, finalUrl: url, filename: file, state: "complete", startTime: new Date().toISOString(), incognito: true, exists: true });
      ev("Page.downloadWillBegin", { frameId: "F1", guid: "g-job", url, suggestedFilename: "Profile.pdf" });
      h.fake.emit("downloads.onCreated", { item: { id: 9, url, finalUrl: url, state: "in_progress", danger: "safe", incognito: true } });
      ev("Page.downloadProgress", { guid: "g-job", totalBytes: 16, receivedBytes: 16, state: "completed" });
      await until(() => h.logs.includes(`relay: Chrome's copy of a download of scope ${JOB} is removed`), "the removal of Chrome's copy", 5000);
      assert.equal(existsSync(file), false);
      // Another scope's connection: a download of the same URL never takes the job's incognito item, so no file is its.
      const local = modelConn(h, "s1", "local");
      await local.cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: join(dir, "client"), eventsEnabled: true });
      const t2 = await local.cdp.send("Target.createTarget", { url: "about:blank" });
      const other = [...h.fake.tabs.values()].find((t) => t.targetId === t2.targetId)!;
      h.fake.downloads.push({ id: 10, url, finalUrl: url, filename: join(folder, "Other.pdf"), state: "complete", startTime: new Date().toISOString(), incognito: true, exists: true });
      h.fake.emit("debugger.onEvent", { source: { tabId: other.id }, method: "Page.downloadWillBegin", params: { frameId: "F2", guid: "g-local", url, suggestedFilename: "Other.pdf" } });
      h.fake.emit("downloads.onCreated", { item: { id: 10, url, finalUrl: url, state: "in_progress", danger: "safe", incognito: true } });
      h.fake.emit("debugger.onEvent", { source: { tabId: other.id }, method: "Page.downloadProgress", params: { guid: "g-local", totalBytes: 16, receivedBytes: 16, state: "completed" } });
      await until(() => local.events.some((e) => e.method === "Browser.downloadProgress" && e.params?.guid === "g-local"), "the local download's end", 5000);
      assert.equal(local.events.find((e) => e.method === "Browser.downloadProgress" && e.params?.guid === "g-local")!.params.state, "canceled", "no incognito item is the local download's");
      await local.close();
      await c.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, { downloadWaitMs: 300 });
});

// ------------------------------------------------------------------ the service's side (src/service/jobs/tabs.ts)

/** A link of the jobs Chrome: job_end's answers in order (an Error fails it), and an import that the test ends. */
function fakeLink(answers: (object | Error)[]) {
  const sent: string[] = [];
  let importing: Promise<void> | null = null;
  return {
    sent,
    importRuns: (p: Promise<void>) => { importing = p.then(() => { importing = null; }); },
    link: {
      job: async (op: "job_end") => { sent.push(op); const a = answers.length > 1 ? answers.shift()! : answers[0]; if (a instanceof Error) throw a; return a as Record<string, unknown>; },
      afterImport: () => importing ?? Promise.resolve(),
    },
  };
}
const LIMITS = { waitMs: 100, retryMs: 20, totalMs: 200, leftEveryMs: 100, downloadsMs: 5000 };
const SITES = ["linkedin.com"];

async function windowsRig(f: (x: { h: Harness; w: ServiceJobWindows; lock: WindowLock; link: ReturnType<typeof fakeLink>; scopes: string[]; logs: string[] }) => Promise<void>, answers: (object | Error)[] = [{ closed: 1 }]): Promise<void> {
  await rig(async ({ h }) => {
    const lock = new WindowLock(), link = fakeLink(answers), scopes: string[] = [], logs: string[] = [];
    const w = new ServiceJobWindows({
      scopes: { jobStarts: async (job) => { scopes.push(`start ${job}`); }, jobEnds: (job) => { scopes.push(`end ${job}`); } },
      model: () => h.relay.model, lock: () => lock, link: () => link.link, log: (l) => logs.push(l), limits: LIMITS,
    });
    try { await f({ h, w, lock, link, scopes, logs }); } finally { w.stop(); }
  });
}
const signal = () => new AbortController().signal;

test("the service's job window: the job waits for the one private window (waiting), opens its window when granted, and at its end sends job_end only after the tab's end, then frees the lock and ends the scope", async () => {
  await windowsRig(async ({ h, w, lock, link, scopes }) => {
    const fetch = (await lock.fetch(10)) as () => void;
    const steps: string[] = [];
    const p = w.pages(JOB, SITES, "job-1");
    const opening = p.window!({ signal: signal(), waiting: () => steps.push("waiting"), granted: () => steps.push("granted") });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([steps, h.fake.sent("windows.create").length], [["waiting"], 0], "no window while another holder has the private window");
    fetch();
    assert.deepEqual(await opening, { t: "open" });
    assert.deepEqual([steps, h.fake.sent("windows.create").length, lock.held()], [["waiting", "granted"], 1, "job"]);
    assert.equal(lock.jobHolds(), true);
    await p.end!();
    assert.deepEqual([link.sent, scopes], [[], ["start job-1"]], "the tab's end sends no job_end and ends no scope");
    await p.endWindow!();
    assert.deepEqual([link.sent, scopes, lock.held()], [["job_end"], ["start job-1", "end job-1"], null]);
    assert.equal(w.left(), null);
  });
});

test("the service's job window: the receiver's 'another private window is open' and 'not allowed in incognito' give a wait, and nothing of the attempt stays (the lock, the scope; no job_end)", async () => {
  for (const [refusal, reason] of [["another private window is open", "private_window"], ["not allowed in incognito", "incognito_access"]]) {
    await windowsRig(async ({ h, w, lock, link, scopes }) => {
      h.fake.jobRefusal = refusal;
      const p = w.pages(JOB, SITES, "job-2");
      assert.deepEqual(await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} }), { t: "wait", reason });
      await p.end!(); await p.endWindow!();
      assert.deepEqual([lock.held(), scopes, link.sent], [null, ["start job-2", "end job-2"], []], refusal);
    });
  }
});

test("the service's job window: a job_end that fails goes once more after retryMs, at most totalMs; then the window is left: a log line, its sentence's why, the lock freed with its end for the next holder, a try every leftEveryMs; an answer closed ends it, and so does a link change", async () => {
  await windowsRig(async ({ w, lock, link, logs }) => {
    const p = w.pages(JOB, SITES, "job-3");
    assert.deepEqual(await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} }), { t: "open" });
    await p.end!();
    const t0 = Date.now();
    await p.endWindow!();
    assert.ok(Date.now() - t0 >= LIMITS.totalMs - 30, "the tries take the whole time");
    assert.ok(link.sent.length >= 3, "once more after each failure");
    assert.equal(lock.held(), null, "the lock is free");
    assert.equal(w.left(), "job not closed");
    assert.ok(logs.some((l) => l === `jobs: job job-3: job_end failed for ${LIMITS.totalMs / 1000} s (job not closed); the job window stays, and the service tries again every ${LIMITS.leftEveryMs / 1000} s`), logs.join("\n"));
    // The next holder of the private window runs one job_end first (the receiver ends a left window at each open too).
    const before = link.sent.length;
    const next = (await lock.act(1000))!;
    assert.equal(link.sent.length, before + 1, "the next holder's take sent job_end");
    next();
    await until(() => link.sent.length >= before + 2, "a try every leftEveryMs", 2000);
    assert.equal(w.left(), "job not closed");
  }, [new Error("job not closed")]);
  await windowsRig(async ({ w, link, logs }) => {
    const p = w.pages(JOB, SITES, "job-4");
    await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} });
    await p.endWindow!();
    assert.equal(w.left(), "timeout");
    link.sent.length = 0;
    await until(() => w.left() === null, "an answer closed ends the left window", 2000);
    assert.ok(logs.includes("jobs: the job window that a job_end left is closed"));
  }, [new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), new Error("timeout"), { closed: 0 }]);
  await windowsRig(async ({ h, w }) => {
    const p = w.pages(JOB, SITES, "job-5");
    await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} });
    await p.endWindow!();
    assert.equal(w.left(), "job not closed");
    h.fake.line({ t: "link", up: false });
    await until(() => w.left() === null, "a link change ends the left window", 2000);
  }, [new Error("job not closed")]);
});

test("the service's job window and the service's import (the receiver's channel main runs one request at a time): job_end goes only after the import's end, and its whole time counts from there, so a long import gives no failure and no left window", async () => {
  await windowsRig(async ({ w, link, logs }) => {
    const p = w.pages(JOB, SITES, "job-6");
    await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} });
    await p.end!();
    let endImport!: () => void;
    link.importRuns(new Promise<void>((r) => { endImport = r; }));
    const ended = p.endWindow!();
    await new Promise((r) => setTimeout(r, LIMITS.totalMs * 2));
    assert.deepEqual(link.sent, [], "no job_end while the import runs");
    endImport();
    await ended;
    assert.deepEqual([link.sent, w.left()], [["job_end"], null]);
    assert.ok(!logs.some((l) => l.includes("job_end failed")));
  });
});

// ------------------------------------------------------------------ C13's O25: the one-time erase (src/service/jobs/erase.ts)

test("the one-time erase: only a default-context item that started in a job's time, whose referrer host is on the job's kind's sites and whose file is gone (exists false), by downloads.erase; the search is by the job's time; the count only", async () => {
  const at = (s: number) => new Date(Date.parse("2026-12-05T10:00:00Z") + s * 1000).toISOString();
  const job = { started_at: "2026-12-05T10:00:00Z", ended_at: "2026-12-05T10:00:04Z", sites: ["linkedin.com"] };
  const base = { referrer: "https://www.linkedin.com/in/example-person-1a2b3c", state: "complete", incognito: false, exists: false, startTime: at(2) };
  const items = [
    { id: 1, ...base },
    { id: 2, ...base, exists: true },
    { id: 3, ...base, incognito: true },
    { id: 4, ...base, referrer: "https://other.example/" },
    { id: 5, ...base, startTime: at(-5) },
    { id: 6, ...base, state: "in_progress" },
    { id: 7, ...base, startTime: at(4.5), referrer: "https://linkedin.com/" },
  ];
  const calls: [string, unknown[]][] = [];
  const call = async (op: string, args: unknown[] = []): Promise<any> => {
    calls.push([op, args]);
    return op === "downloads.search" ? items : [args[0]];
  };
  const now = { sleep: async () => {} };
  assert.deepEqual(await eraseLeftItems(call as never, [job], now), { erased: 2, kept: 1 });
  const query = ["downloads.search", [{ startedAfter: "2026-12-05T09:59:59.999Z", startedBefore: "2026-12-05T10:00:05.000Z" }]];
  assert.deepEqual(calls, [query, query, ["downloads.erase", [1]], ["downloads.erase", [7]]]);
  await assert.rejects(eraseLeftItems((async () => null) as never, [job], now), /no list/);
  // A refusal of one item (the receiver's 'download in progress') skips it.
  assert.deepEqual(await eraseLeftItems((async (op: string) => (op === "downloads.search" ? items : Promise.reject(new Error("download in progress")))) as never, [job], now), { erased: 0, kept: 1 });
});

test("the one-time erase runs once for each profile: the profile's name goes into <state>/jobs-items-erased (mode 0600) after it ran; a failed search logs no URL and runs again at the next link, never twice on one link", async () => {
  const dir = tempDir("tjobs-erase-");
  try {
    const logs: string[] = [];
    let searches = 0, fail = true;
    const call = async (op: string): Promise<any> => { if (op === "downloads.search") { searches++; if (fail) throw new Error("timeout"); return [{ id: 1, referrer: "https://www.linkedin.com/in/x", state: "complete", exists: false, startTime: "2026-12-05T10:00:01Z" }]; } return [1]; };
    const jobs = [{ started_at: "2026-12-05T10:00:00Z", ended_at: "2026-12-05T10:00:04Z", sites: ["linkedin.com"] }];
    const e = new OneTimeErase({ state: dir, profile: SHARED_PROFILE, log: (l) => logs.push(l), sleep: async () => {} });
    e.run({ link: 1, call: call as never, jobs });
    await until(() => logs.length === 1, "the failed run");
    assert.deepEqual(logs, [`jobs: the one-time erase of the profile ${SHARED_PROFILE} did not run (a search failed); it runs again at the next link`]);
    e.run({ link: 1, call: call as never, jobs });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(searches, 1, "not again on the same link");
    fail = false;
    e.run({ link: 2, call: call as never, jobs });
    await until(() => logs.length === 2, "the run");
    assert.equal(logs[1], `jobs: the one-time erase of the profile ${SHARED_PROFILE} erased 1 download item(s) of earlier triggered jobs`);
    const file = join(dir, ERASED_FILE);
    assert.equal(readFileSync(file, "utf8"), `${SHARED_PROFILE}\n`);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    e.run({ link: 3, call: call as never, jobs });
    const again = new OneTimeErase({ state: dir, profile: SHARED_PROFILE, log: (l) => logs.push(l), sleep: async () => {} });
    again.run({ link: 9, call: call as never, jobs });
    const other = new OneTimeErase({ state: dir, profile: "jobs", log: (l) => logs.push(l), sleep: async () => {} });
    other.run({ link: 9, call: call as never, jobs });
    await until(() => logs.length === 3, "the other profile's run");
    assert.equal(searches, 5, "once for each profile: the failed search, then two searches of each run");
    assert.equal(readFileSync(file, "utf8"), `${SHARED_PROFILE}\njobs\n`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the fix round: the open's time, an error after the open, the waits' tries, the open's time

test("the service's job window has the job's time: an open whose jobStarts never resolves (a scope that the receiver never confirms) ends at the signal's abort with no window, and one whose windows.create never answers ends with job_end; the lock is free and the job's row goes", async () => {
  for (const stuck of ["scope", "window"] as const) {
    await rig(async ({ h }) => {
      const lock = new WindowLock(), link = fakeLink([{ closed: 1 }]), ends: string[] = [];
      const w = new ServiceJobWindows({ scopes: { jobStarts: stuck === "scope" ? () => new Promise(() => {}) : async () => {}, jobEnds: (job) => { ends.push(job); } },
        model: () => h.relay.model, lock: () => lock, link: () => link.link, log: () => {}, limits: LIMITS });
      if (stuck === "window") h.fake.op = ({ op, args }) => (op === "windows.create" && args[2] === "job" ? new Promise(() => {}) : undefined);
      try {
        const ac = new AbortController();
        const p = w.pages(JOB, SITES, `job-${stuck}`);
        const opening = p.window!({ signal: ac.signal, waiting: () => {}, granted: () => {} });
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(lock.held(), "job", stuck);
        ac.abort();
        assert.deepEqual(await opening, { t: "failed", opened: stuck === "window", why: "the job's time is over" }, stuck);
        await p.end!();
        await p.endWindow!();
        assert.deepEqual([lock.held(), ends, link.sent], [null, [`job-${stuck}`], stuck === "window" ? ["job_end"] : []], stuck);
      } finally { w.stop(); }
    });
  }
});

test("the service's job window: a refusal or an error after windows.create went (the receiver's 'no list for this scope', a failed job_cookies) still ends the window with job_end", async () => {
  await windowsRig(async ({ h, w, link }) => {
    h.fake.jobRefusal = "no list for this scope";
    const p = w.pages(JOB, SITES, "job-m2");
    const o = await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} });
    assert.deepEqual(o, { t: "failed", opened: true, why: "no list for this scope" });
    await p.end!(); await p.endWindow!();
    assert.deepEqual(link.sent, ["job_end"]);
  });
});

test("the service's job window after 'another private window is open': the job keeps its scope's row for its next try (no end_scope and no new push between tries), and the next window call of the same job opens it", async () => {
  await windowsRig(async ({ h, w, lock, scopes }) => {
    h.fake.jobRefusal = "another private window is open";
    const p = w.pages(JOB, SITES, "job-m3");
    const ws = { signal: signal(), waiting: () => {}, granted: () => {} };
    assert.deepEqual(await p.window!(ws), { t: "wait", reason: "private_window" });
    assert.deepEqual([scopes, lock.held()], [["start job-m3"], null], "the row stays; the lock is free between tries");
    h.fake.jobRefusal = null;
    assert.deepEqual(await p.window!(ws), { t: "open" });
    assert.deepEqual(scopes, ["start job-m3"], "one start for both tries");
    await p.end!(); await p.endWindow!();
    assert.deepEqual(scopes, ["start job-m3", "end job-m3"]);
  });
});

test("the service's job window says when its window opened (the model's open, before the kind's cookies), so the job's started_at is the window's open", async () => {
  await windowsRig(async ({ h, w }) => {
    const order: string[] = [];
    h.relay.model.setJobWindow({ sites: (s) => (s === JOB ? SITES : null), cookies: async () => { order.push("cookies"); return 1; }, minimized: false, opened: (s) => { order.push(`model ${s}`); w.windowOpened(s); } });
    const p = w.pages(JOB, SITES, "job-m4");
    assert.deepEqual(await p.window!({ signal: signal(), waiting: () => {}, granted: () => {}, opened: () => order.push("opened") }), { t: "open" });
    assert.deepEqual(order, [`model ${JOB}`, "opened", "cookies"]);
    await p.end!(); await p.endWindow!();
  });
});

test("C13, the order at the job's end: a download of the job that completes at the job's end gets C11's removal of Chrome's copy before job_end (the service waits for the model's download work of the job's connection)", async () => {
  await rig(async ({ h }) => {
    const dir = tempDir("tjobs-window-dl-");
    const folder = join(dir, "Downloads");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const lock = new WindowLock(), sent: string[] = [];
    const file = join(folder, "Profile.pdf"), url = "https://www.linkedin.com/ambry/?x=made-up-2";
    const link = { job: async () => { sent.push(existsSync(file) ? "job_end with the copy" : "job_end"); return { closed: 1 }; }, afterImport: async () => {} };
    const w = new ServiceJobWindows({ scopes: { jobStarts: async () => {}, jobEnds: () => {} }, model: () => h.relay.model, lock: () => lock, link: () => link, log: () => {}, limits: LIMITS });
    try {
      h.relay.model.setChromeDownloads(new ChromeDownloads(folder));
      writeFileSync(file, "%PDF-1.4 made up");
      const p = w.pages(JOB, SITES, "job-i3");
      assert.deepEqual(await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} }), { t: "open" });
      const tab = [...h.fake.jobTabs][0];
      const item = { id: 21, url, finalUrl: url, filename: file, state: "in_progress", startTime: new Date().toISOString(), incognito: true, exists: true };
      h.fake.downloads.push(item);
      const ev = (method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method, params });
      ev("Page.downloadWillBegin", { frameId: "F1", guid: "g-i3", url, suggestedFilename: "Profile.pdf" });
      h.fake.emit("downloads.onCreated", { item: { id: 21, url, finalUrl: url, state: "in_progress", danger: "safe", incognito: true } });
      ev("Page.downloadProgress", { guid: "g-i3", totalBytes: 16, receivedBytes: 16, state: "completed" });
      // Chrome lists the item complete a moment after the job's end began.
      setTimeout(() => { item.state = "complete"; }, 300);
      await p.end!();
      await p.endWindow!();
      assert.deepEqual(sent, ["job_end"], "no copy of Chrome's is left when job_end goes");
      assert.ok(h.logs.includes(`relay: Chrome's copy of a download of scope ${JOB} is removed`), h.logs.join("\n"));
    } finally { w.stop(); rmSync(dir, { recursive: true, force: true }); }
  }, { downloadWaitMs: 3000 });
});

test("the one-time erase after Chrome's file check: a first search can still say exists true, so a second search after recheckMs decides; an item that still has its file keeps the run open (no record) for the next link, a few times at most, then the run records itself with a log line", async () => {
  const jobs = [{ started_at: "2026-12-05T10:00:00Z", ended_at: "2026-12-05T10:00:04Z", sites: ["linkedin.com"] }];
  const item = (id: number, exists: boolean) => ({ id, referrer: "https://www.linkedin.com/in/example-person-1a2b3c", state: "complete", incognito: false, exists, startTime: "2026-12-05T10:00:01Z" });
  // Chrome's check turns item 1 to exists false only by the second search; item 2 keeps its file.
  let searches = 0;
  const erased: unknown[] = [];
  const call = async (op: string, args: unknown[] = []): Promise<any> => {
    if (op === "downloads.search") return ++searches === 1 ? [item(1, true), item(2, true)] : [item(1, false), item(2, true)];
    erased.push(args[0]);
    return [args[0]];
  };
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); };
  assert.deepEqual(await eraseLeftItems(call as never, jobs, { sleep, recheckMs: 11_000 }), { erased: 1, kept: 1 });
  assert.deepEqual([erased, slept, searches], [[1], [11_000], 2], "one erase, after the second search");
  const dir = tempDir("tjobs-erase-check-");
  try {
    const logs: string[] = [];
    const e = new OneTimeErase({ state: dir, profile: SHARED_PROFILE, log: (l) => logs.push(l), sleep, tries: 3 });
    const keeps = async (op: string, args: unknown[] = []): Promise<any> => (op === "downloads.search" ? [item(2, true)] : [args[0]]);
    for (let link = 1; link <= 3; link++) {
      e.run({ link, call: keeps as never, jobs });
      await until(() => logs.length === link, `the run on link ${link}`);
      assert.equal(existsSync(join(dir, ERASED_FILE)), link === 3, `the record only after the last try (link ${link})`);
    }
    assert.deepEqual(logs, [
      `jobs: the one-time erase of the profile ${SHARED_PROFILE} erased 0 download item(s) of earlier triggered jobs; 1 item(s) still have their file, so it runs again at the next link`,
      `jobs: the one-time erase of the profile ${SHARED_PROFILE} erased 0 download item(s) of earlier triggered jobs; 1 item(s) still have their file, so it runs again at the next link`,
      `jobs: the one-time erase of the profile ${SHARED_PROFILE} erased 0 download item(s) of earlier triggered jobs; 1 item(s) still have their file after 3 runs, and they stay`,
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a left job window's sentence ends when an act's or a fetch's private window opened (the receiver ended the left window first)", async () => {
  for (const mark of ["act", "fetch"]) {
    await windowsRig(async ({ h, w }) => {
      const p = w.pages(JOB, SITES, `job-m8-${mark}`);
      await p.window!({ signal: signal(), waiting: () => {}, granted: () => {} });
      await p.endWindow!();
      assert.equal(w.left(), "job not closed");
      if (mark === "fetch") h.fake.op = ({ op, args }) => (op === "windows.create" && args[2] === "fetch" ? { id: 40, state: "normal", focused: false, incognito: true, tabs: [{ id: 41, windowId: 40, incognito: true }] } : undefined);
      await h.relay.model.actPort().call("windows.create", [{ url: "about:blank", focused: false, incognito: true }, "s1", mark]);
      assert.equal(w.left(), null, mark);
    }, [new Error("job not closed")]);
  }
});

// ------------------------------------------------------------------ the job window on the Mac (C11; the job window design, section 12)

const PAGE_CALLS = ["Page.addScriptToEvaluateOnNewDocument"];
const pageCalls = (h: Harness, tabId?: number) => h.fake.sent("debugger.sendCommand").filter((q) => PAGE_CALLS.includes(q.args[1]) && (tabId === undefined || q.args[0].tabId === tabId));
/** The queue's name: from the script's source, as the relay gave it. */
const keyOf = (h: Harness): string => /const KEY = "([a-z]{16})"/.exec(h.fake.sent("debugger.sendCommand", "Page.addScriptToEvaluateOnNewDocument")[0].args[2].source)![1];
/** Each read of the tab's queue, with the last entry that it named (`[token, number]`, or null). */
const polls = (h: Harness, tabId: number) => h.fake.sent("debugger.sendCommand", "Runtime.evaluate").filter((q) => q.args[0].tabId === tabId && q.args[2].expression.startsWith(jobPagePoll(keyOf(h)).split("f()")[0]));
const ackOf = (expression: string): [string, number] | null => { const m = /\? f\((\[.*\])\) :/.exec(expression); return m ? JSON.parse(m[1]) : null; };
/**
 * The fake page queues, as the script keeps them: each tab's entries (the queue's token `abcdefgh`, numbered from 1),
 * which a read takes out only when it names them. `lose`: the answer of that many reads with entries fails (the bridge's
 * error), after the page gave them; `again`: that many reads with entries ignore the entry that they name.
 */
function fakeQueues(h: Harness, o: { lose?: number; again?: number } = {}) {
  const queues = new Map<number, { first: number; e: string[] }>();
  let lose = o.lose ?? 0, again = o.again ?? 0;
  h.fake.command = (target, method, params) => {
    if (method !== "Runtime.evaluate" || target.sessionId || typeof params?.expression !== "string" || !params.expression.startsWith("(() => { const f = globalThis[")) return undefined;
    const q = queues.get(target.tabId) ?? { first: 1, e: [] };
    queues.set(target.tabId, q);
    const ack = ackOf(params.expression);
    if (ack !== null && ack[0] === "abcdefgh" && !(again > 0 && q.e.length > 0 && again--)) {
      const k = Math.min(q.e.length, Math.max(0, ack[1] - q.first + 1));
      q.e.splice(0, k);
      q.first += k;
    }
    if (lose > 0 && q.e.length > 0) { lose--; return { error: "timeout" }; }
    return { result: { type: "object", value: { q: "abcdefgh", n: q.first, e: [...q.e] } } };
  };
  return (tabId: number, msg: object) => { const q = queues.get(tabId) ?? { first: 1, e: [] }; q.e.push(JSON.stringify({ doc: "abcdefgh", ...msg })); queues.set(tabId, q); };
}
const PDF = "https://www.linkedin.com/ambry/?x=made-up";
const PROFILE = "https://www.linkedin.com/in/example-person-1a2b3c";

/** A job's tab as the job (src/service/jobs/page.ts) opens it: its window, its session, Page.enable, the browser-level auto-attach of pages, then its navigation. */
async function jobTab(h: Harness, o: { lose?: number; again?: number } = {}) {
  const c = modelConn(h, JOB, "remote");
  const { targetId } = await c.cdp.send("Target.createTarget", { url: "about:blank", background: true });
  const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
  const { sessionId } = await c.cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await c.cdp.send("Page.enable", {}, sessionId);
  await c.cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: "page" }] });
  await c.cdp.send("Page.navigate", { url: PROFILE }, sessionId);
  tab.url = PROFILE;
  const queue = fakeQueues(h, o);
  const call = (msg: object) => queue(tab.id, msg);
  return { c, targetId, tab, sessionId, call, queue };
}
const creates = (h: Harness) => h.fake.sent("tabs.create").length;
const navigations = (h: Harness, url: string) => h.fake.sent("debugger.sendCommand", "Page.navigate").filter((q) => q.args[2]?.url === url);
const popupEvents = (c: { events: CdpEvent[] }) => c.events.filter((e) => e.method === JOB_POPUP_EVENT);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The background tab of the queue's nth attach event (0: the first) to the job's connection, with that event. */
async function popupOf(h: Harness, c: { events: CdpEvent[] }, nth = 0) {
  const att = await until(() => c.events.filter((e) => e.method === "Target.attachedToTarget" && e.params?.targetInfo?.openerId)[nth], `popup attach ${nth}`);
  return { att, bg: [...h.fake.tabs.values()].find((t) => t.targetId === att.params.targetInfo.targetId)! };
}

test("C11, the job window on the Mac: a Chrome with no window switch gets state minimized with no focused; any other Chrome gets focused false with state minimized; Linux as before", async () => {
  for (const [focusFree, first] of [[true, { url: "about:blank", incognito: true, state: "minimized" }], [false, { url: "about:blank", incognito: true, focused: false, state: "minimized" }]] as const) {
    await rig(async ({ h, port }) => {
      port.focusFree = () => focusFree;
      const c = modelConn(h, JOB, "remote");
      await c.cdp.send("Target.createTarget", { url: "about:blank", background: true });
      assert.deepEqual(h.fake.sent("windows.create").map((q) => q.args), [[first, JOB, "job"]]);
      await c.close();
    }, { minimized: true });
  }
});

test("C11, the job page's new windows on the Mac: the page script goes to the job tab before its navigation, once; its queue is read every 100 ms and right after an input click by Runtime.evaluate (returnByValue, no context id); no Runtime.enable and no binding; on Linux none", async () => {
  await rig(async ({ h }) => {
    const { c, tab, sessionId } = await jobTab(h);
    const sent = h.fake.sent("debugger.sendCommand").filter((q) => q.args[0].tabId === tab.id).map((q) => q.args[1]);
    assert.ok(sent.indexOf("Page.addScriptToEvaluateOnNewDocument") >= 0 && sent.indexOf("Page.addScriptToEvaluateOnNewDocument") < sent.indexOf("Page.navigate"), `the order: ${sent.join(", ")}`);
    const key = keyOf(h);
    assert.match(key, /^[a-z]{16}$/);
    assert.deepEqual(h.fake.sent("debugger.sendCommand", "Page.addScriptToEvaluateOnNewDocument")[0].args, [{ tabId: tab.id }, "Page.addScriptToEvaluateOnNewDocument", { source: jobPageScript(key), runImmediately: true }]);
    await c.cdp.send("Page.navigate", { url: PROFILE }, sessionId);
    assert.equal(pageCalls(h, tab.id).length, 1, "installed once for the tab");
    for (const m of ["Runtime.enable", "Runtime.addBinding"]) assert.equal(h.fake.sent("debugger.sendCommand", m).length, 0, `no ${m}`);
    const n0 = polls(h, tab.id).length;
    await new Promise((r) => setTimeout(r, 450));
    const n1 = polls(h, tab.id).length;
    assert.ok(n1 - n0 >= 3 && n1 - n0 <= 6, `about one read in 100 ms (${n1 - n0} in 450 ms)`);
    assert.deepEqual(polls(h, tab.id)[0].args[2], { expression: jobPagePoll(key), returnByValue: true }, "the main world, by value, no context id");
    await c.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 }, sessionId);
    const before = polls(h, tab.id).length;
    await c.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 5, y: 5, button: "left", clickCount: 1 }, sessionId);
    await until(() => polls(h, tab.id).length > before, "a read right after the click", 60);
    await c.close();
  }, { minimized: true });
  await rig(async ({ h }) => {
    const { c } = await jobTab(h).catch(() => ({ c: null }));
    assert.equal(pageCalls(h).length, 0, "Linux: no page script");
    await c?.close();
  });
});

test("C11, the job page's new windows on the Mac: an open with a URL gets a background tab of the job window (tabs.create with openerTabId), shown to the job as a tab that its tab opened, with the script before its navigation", async () => {
  await rig(async ({ h }) => {
    const { c, targetId, tab, call } = await jobTab(h);
    call({ t: "open", id: 1, url: PDF });
    await until(() => h.fake.sent("tabs.create").length === 1, "the background tab");
    assert.deepEqual(h.fake.sent("tabs.create")[0].args, [{ url: "about:blank", active: false, windowId: tab.windowId, openerTabId: tab.id }, JOB]);
    const att = await until(() => c.events.find((e) => e.method === "Target.attachedToTarget" && e.params?.targetInfo?.openerId === targetId), "the attach with its opener");
    assert.equal(att.params.waitingForDebugger, true, "held until the job lets it run");
    const bg = [...h.fake.tabs.values()].find((t) => t.targetId === att.params.targetInfo.targetId)!;
    assert.equal(h.relay.model.isJobTab(bg.id), true);
    await c.cdp.send("Runtime.runIfWaitingForDebugger", {}, att.params.sessionId);
    await until(() => h.fake.sent("debugger.sendCommand", "Page.navigate").some((q) => q.args[0].tabId === bg.id), "its navigation");
    const sent = h.fake.sent("debugger.sendCommand").filter((q) => q.args[0].tabId === bg.id).map((q) => q.args[1]);
    assert.ok(sent.indexOf("Page.addScriptToEvaluateOnNewDocument") >= 0 && sent.indexOf("Page.addScriptToEvaluateOnNewDocument") < sent.indexOf("Page.navigate"), "the script first");
    assert.deepEqual(h.fake.sent("debugger.sendCommand", "Page.navigate").find((q) => q.args[0].tabId === bg.id)!.args[2], { url: PDF, referrer: PROFILE });
    assert.ok(!c.events.some((e) => e.method === "Runtime.bindingCalled"), "no binding");
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: a placeholder opens its tab at its first nav, navigates it at the next, closes it at close; unsupported tells the job's connection", async () => {
  await rig(async ({ h }) => {
    const { c, call } = await jobTab(h);
    call({ t: "open", id: 2 });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(h.fake.sent("tabs.create").length, 0, "no tab before the first address");
    call({ t: "nav", id: 2, url: PDF });
    const att = await until(() => c.events.find((e) => e.method === "Target.attachedToTarget" && e.params?.targetInfo?.openerId), "the placeholder's tab");
    const bg = [...h.fake.tabs.values()].find((t) => t.targetId === att.params.targetInfo.targetId)!;
    await c.cdp.send("Runtime.runIfWaitingForDebugger", {}, att.params.sessionId);
    await until(() => h.fake.sent("debugger.sendCommand", "Page.navigate").some((q) => q.args[0].tabId === bg.id), "its first navigation");
    call({ t: "nav", id: 2, url: PDF + "&2" });
    await until(() => h.fake.sent("debugger.sendCommand", "Page.navigate").some((q) => q.args[0].tabId === bg.id && q.args[2].url === PDF + "&2"), "the next navigation of the same tab");
    assert.equal(h.fake.sent("tabs.create").length, 1, "one tab for one placeholder");
    call({ t: "close", id: 2 });
    await until(() => h.fake.sent("tabs.remove").some((q) => q.args[0] === bg.id), "its close");
    call({ t: "unsupported", id: 3, what: "document" });
    const ev = await until(() => c.events.find((e) => e.method === JOB_POPUP_EVENT), "the job's event");
    assert.deepEqual(ev.params, { what: "document" });
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: the relay judges each URL of the queue as a client's Page.navigate, and a data: URL as Chrome judges a page's own, before any tab opens: a refused scheme opens no tab, navigates no tab and ends the job (popup_not_supported); the log has no URL", async () => {
  const refused = ["file:///etc/passwd", "chrome://settings/", "javascript:alert(1)", "data:text/html,<p>made-up</p>", "about:version", "blob:null/0c0d0e0f-made-up", "blob:file:///made-up", "made-up/relative"];
  for (const url of refused) {
    for (const how of ["open", "first nav"] as const) {
      await rig(async ({ h }) => {
        const { c, call } = await jobTab(h);
        if (how === "open") call({ t: "open", id: 1, url });
        else { call({ t: "open", id: 1 }); call({ t: "nav", id: 1, url }); }
        const ev = await until(() => popupEvents(c)[0], `the job's end: ${how} ${url}`);
        assert.deepEqual(ev.params, { what: JOB_PAGE_TEXT.refusedWhat }, url);
        assert.equal(creates(h), 0, `no tab: ${how} ${url}`);
        assert.ok(h.logs.includes(JOB_PAGE_TEXT.refused(JOB, "its scheme")), h.logs.join("\n"));
        assert.ok(!h.logs.some((l) => l.includes(url)), "no URL in the log");
        await c.close();
      }, { minimized: true });
    }
  }
  // A later nav of a placeholder whose tab is open: that tab is not navigated.
  await rig(async ({ h }) => {
    const { c, call } = await jobTab(h);
    call({ t: "open", id: 1 });
    call({ t: "nav", id: 1, url: PDF });
    await until(() => creates(h) === 1, "the placeholder's tab");
    call({ t: "nav", id: 1, url: "file:///etc/passwd" });
    await until(() => popupEvents(c)[0], "the job's end");
    await sleep(150);
    assert.equal(navigations(h, "file:///etc/passwd").length, 0);
    assert.equal(creates(h), 1);
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: an http(s) URL off the job's list opens no tab and navigates no tab, and the job goes on (C13: a navigation that the scope's list blocks); a blob: URL of a site on the list opens its tab; no URL in the log", async () => {
  const ON_LIST_BLOB = "blob:https://www.linkedin.com/0c0d0e0f-0000-4000-8000-000000000001";
  await rig(async ({ h }) => {
    const { c, call } = await jobTab(h);
    call({ t: "open", id: 1, url: "https://off.example/a.pdf" });
    call({ t: "open", id: 2 });
    call({ t: "nav", id: 2, url: "http://off.example/b.pdf" });
    await until(() => h.logs.filter((l) => l === JOB_PAGE_TEXT.refused(JOB, "off the list")).length === 2, "a line for each");
    assert.equal(creates(h), 0);
    call({ t: "open", id: 3, url: ON_LIST_BLOB });
    const { att, bg } = await popupOf(h, c);
    await c.cdp.send("Runtime.runIfWaitingForDebugger", {}, att.params.sessionId);
    await until(() => navigations(h, ON_LIST_BLOB).some((q) => q.args[0].tabId === bg.id), "the blob's tab, navigated");
    call({ t: "nav", id: 3, url: "https://off.example/c.pdf" });
    await until(() => h.logs.filter((l) => l === JOB_PAGE_TEXT.refused(JOB, "off the list")).length === 3, "the later nav's line");
    await sleep(150);
    assert.equal(navigations(h, "https://off.example/c.pdf").length, 0, "no navigation off the list");
    assert.equal(creates(h), 1);
    assert.equal(popupEvents(c).length, 0, "the job goes on");
    assert.equal(h.fake.daemonRequests.filter((r) => r.op === "daemon.blocked").length, 0, "no operator's prompt for a page's new window");
    assert.ok(!h.logs.some((l) => l.includes("off.example")), "no URL or host in the log");
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: at most 8 live tabs that the queue opened for one job (a popup's own queue counts; a closed tab frees its place); one more ends the job (popup_not_supported) and nothing more opens", async () => {
  assert.equal(JOB_POPUP_TABS, 8);
  await rig(async ({ h }) => {
    const { c, call, queue } = await jobTab(h);
    call({ t: "open", id: 1 });
    call({ t: "nav", id: 1, url: PDF });
    await until(() => creates(h) === 1, "a placeholder's tab");
    call({ t: "close", id: 1 });
    await until(() => h.fake.sent("tabs.remove").length === 1, "its close");
    // A page that loops window.open.
    for (let i = 2; i <= 7; i++) call({ t: "open", id: i, url: `${PDF}&n=${i}` });
    await until(() => creates(h) === 7, "six more tabs");
    const { att, bg } = await popupOf(h, c, 1);
    await c.cdp.send("Runtime.runIfWaitingForDebugger", {}, att.params.sessionId);
    for (let i = 1; i <= 4; i++) queue(bg.id, { t: "open", id: i, url: `${PDF}&m=${i}` });
    const ev = await until(() => popupEvents(c)[0], "the job's end at the ninth live tab");
    assert.deepEqual(ev.params, { what: JOB_PAGE_TEXT.capWhat(JOB_POPUP_TABS) });
    assert.ok(h.logs.includes(JOB_PAGE_TEXT.cap(JOB, JOB_POPUP_TABS)), h.logs.join("\n"));
    await sleep(150);
    assert.equal(creates(h), 9, "eight live tabs: one opened and closed, six of the job's tab, two of the popup's");
    call({ t: "open", id: 8, url: `${PDF}&n=8` });
    call({ t: "open", id: 9 });
    call({ t: "nav", id: 9, url: `${PDF}&n=9` });
    await sleep(250);
    assert.equal(creates(h), 9, "nothing more opens");
    assert.equal(popupEvents(c).length, 1);
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: a transient detach of the job tab pauses its poll; the re-attach resumes it, with the script again before the job's next navigation; the poll ends with the tab", async () => {
  await rig(async ({ h }) => {
    const { c, targetId, tab, call } = await jobTab(h);
    await until(() => polls(h, tab.id).length > 0, "the first read");
    // Chrome detaches the tab (debugger.onDetach), and the job attaches it again.
    h.fake.attached.delete(tab.id);
    h.fake.emit("debugger.onDetach", { source: { tabId: tab.id }, reason: "target_closed" });
    await until(() => h.logs.includes(`relay: Chrome detached tab ${tab.id}`), "the detach");
    await sleep(50);
    const n0 = polls(h, tab.id).length;
    await sleep(300);
    assert.equal(polls(h, tab.id).length, n0, "no read while the tab is detached");
    const { sessionId: s2 } = await c.cdp.send("Target.attachToTarget", { targetId, flatten: true });
    await until(() => pageCalls(h, tab.id).length === 2, "the script again after the re-attach");
    call({ t: "open", id: 1, url: PDF });
    await until(() => creates(h) === 1, "the poll goes on");
    await c.cdp.send("Page.navigate", { url: PROFILE }, s2);
    const sent = h.fake.sent("debugger.sendCommand").filter((q) => q.args[0].tabId === tab.id).map((q) => q.args[1]);
    assert.ok(sent.lastIndexOf("Page.addScriptToEvaluateOnNewDocument") < sent.lastIndexOf("Page.navigate"), sent.join(", "));
    await h.relay.model.actPort().call("tabs.remove", [tab.id]).catch(() => {});
    await until(() => !(h.relay.model as any).jobPolls.has(`${tab.id}:`), "the poll's end with the tab");
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: the job's end (its connection's close) clears the job's window, its scripts, its placeholders and its polls; a queued entry after it opens nothing", async () => {
  await rig(async ({ h }) => {
    const { c, tab, call } = await jobTab(h);
    const m = h.relay.model as any;
    call({ t: "open", id: 1 });
    call({ t: "open", id: 2, url: PDF });
    await until(() => creates(h) === 1, "the background tab");
    await until(() => m.jobPlaceholders.size === 2, "two placeholders");
    assert.ok(m.jobWindows.size === 1 && m.jobPageInstalls.size >= 1 && m.jobPolls.size >= 1);
    await c.close();
    assert.deepEqual([m.jobWindows.size, m.jobPageInstalls.size, m.jobPlaceholders.size, m.jobPolls.size], [0, 0, 0, 0]);
    const n = polls(h, tab.id).length;
    call({ t: "nav", id: 1, url: PDF });
    await sleep(250);
    assert.equal(polls(h, tab.id).length, n, "no read after the job's end");
    assert.equal(creates(h), 1);
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: a file that the script read (a link with download of a blob: or data: URL) goes to the job's connection with the target id of the queue's tab, as the entry gives it; an error too; no tab opens, the job goes on; after the job's end nothing goes", async () => {
  await rig(async ({ h }) => {
    const { c, targetId, call } = await jobTab(h);
    call({ t: "file", id: 1, data: "JVBERi0=" });
    call({ t: "file", id: 2, error: "too large" });
    call({ t: "file", id: 3, error: "unread" });
    call({ t: "file", id: 4, data: "not base64!" });
    await until(() => c.events.filter((e) => e.method === JOB_FILE_EVENT).length === 3, "the three files");
    await sleep(150);
    assert.deepEqual(c.events.filter((e) => e.method === JOB_FILE_EVENT).map((e) => [e.sessionId, e.params]),
      [[undefined, { targetId, data: "JVBERi0=" }], [undefined, { targetId, error: "too large" }], [undefined, { targetId, error: "unread" }]], "an entry that is no file message gives nothing");
    assert.equal(creates(h), 0, "no tab");
    assert.equal(popupEvents(c).length, 0, "the job goes on");
    await c.close();
    const n = c.events.length;
    call({ t: "file", id: 5, data: "JVBERi0=" });
    await sleep(250);
    assert.equal(c.events.length, n, "nothing after the job's end");
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: an entry leaves the page's queue only when a later read names it, so an answer that did not reach the relay loses no file; an entry that comes again goes once; a read that fails logs one line until a read succeeds again, with no URL and no bytes", async () => {
  await rig(async ({ h }) => {
    const { c, targetId, tab, call } = await jobTab(h, { lose: 1 });
    call({ t: "file", id: 1, data: "JVBERi0=" });
    await until(() => c.events.filter((e) => e.method === JOB_FILE_EVENT).length === 1, "the file after the lost answer");
    assert.deepEqual(c.events.filter((e) => e.method === JOB_FILE_EVENT).map((e) => e.params), [{ targetId, data: "JVBERi0=" }]);
    const line = JOB_PAGE_TEXT.readFailed(tab.id);
    assert.match(line, /^relay: a read of the queue of a job page in tab \d+ failed; the next read tries again$/);
    assert.deepEqual(h.logs.filter((l) => l.startsWith("relay: a read of the queue")), [line], "one line");
    await until(() => polls(h, tab.id).some((q) => JSON.stringify(ackOf(q.args[2].expression)) === '["abcdefgh",1]'), "a later read names the file's entry");
    await sleep(150);
    assert.equal(c.events.filter((e) => e.method === JOB_FILE_EVENT).length, 1, "once");
    await c.close();
  }, { minimized: true });
  await rig(async ({ h }) => {
    const { c, tab, call } = await jobTab(h, { again: 2 });
    call({ t: "file", id: 1, data: "JVBERi0=" });
    await until(() => c.events.filter((e) => e.method === JOB_FILE_EVENT).length === 1, "the file");
    call({ t: "file", id: 2, error: "unread" });
    await until(() => c.events.filter((e) => e.method === JOB_FILE_EVENT).length === 2, "the second file");
    await sleep(250);
    assert.deepEqual(c.events.filter((e) => e.method === JOB_FILE_EVENT).map((e) => "data" in e.params ? "data" : e.params.error), ["data", "unread"], "an entry that came again went once");
    assert.ok(polls(h, tab.id).length >= 4);
    assert.ok(!h.logs.some((l) => l.startsWith("relay: a read of the queue")), "no failed read");
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: a download (a link with download of the page's origin) gets a background tab as an open does, and the relay names that tab to the job's connection before its attach", async () => {
  await rig(async ({ h }) => {
    const { c, tab, call } = await jobTab(h);
    call({ t: "download", id: 1, url: PDF });
    const att = await until(() => c.events.find((e) => e.method === "Target.attachedToTarget" && e.params?.targetInfo?.openerId), "the background tab");
    assert.deepEqual(h.fake.sent("tabs.create")[0].args, [{ url: "about:blank", active: false, windowId: tab.windowId, openerTabId: tab.id }, JOB]);
    const named = c.events.findIndex((e) => e.method === JOB_DOWNLOAD_TAB_EVENT);
    assert.ok(named >= 0 && named < c.events.indexOf(att), "named before its attach");
    assert.deepEqual([c.events[named].sessionId, c.events[named].params], [undefined, { targetId: att.params.targetInfo.targetId }]);
    const bg = [...h.fake.tabs.values()].find((t) => t.targetId === att.params.targetInfo.targetId)!;
    await c.cdp.send("Runtime.runIfWaitingForDebugger", {}, att.params.sessionId);
    await until(() => navigations(h, PDF).some((q) => q.args[0].tabId === bg.id), "its navigation");
    call({ t: "open", id: 2, url: PDF + "&2" });
    await until(() => creates(h) === 2, "an open's tab");
    await sleep(100);
    assert.equal(c.events.filter((e) => e.method === JOB_DOWNLOAD_TAB_EVENT).length, 1, "an open's tab is not named");
    await c.close();
  }, { minimized: true });
});

test("C11, the job page's new windows on the Mac: a URL of more than 8192 characters in an open, a nav or a download opens no tab and ends the job (popup_not_supported), as a refused scheme does; the log has no URL", async () => {
  const long = `${PDF}&${"x".repeat(8192)}`;
  for (const t of ["open", "nav", "download"]) {
    await rig(async ({ h }) => {
      const { c, call } = await jobTab(h);
      if (t === "nav") call({ t: "open", id: 1 });
      call({ t, id: 1, url: long });
      const ev = await until(() => popupEvents(c)[0], `the job's end: ${t}`);
      assert.deepEqual(ev.params, { what: JOB_PAGE_TEXT.longWhat }, t);
      assert.equal(creates(h), 0, `no tab: ${t}`);
      assert.ok(h.logs.includes(JOB_PAGE_TEXT.refused(JOB, "its length")), h.logs.join("\n"));
      assert.ok(!h.logs.some((l) => l.includes("x".repeat(20))), "no URL in the log");
      await c.close();
    }, { minimized: true });
  }
});

test("C11, the job page's new windows on the Mac: a page's popup that reaches Chrome is logged (the second line); not on Linux", async () => {
  for (const minimized of [true, false]) {
    await rig(async ({ h }) => {
      h.fake.attachNew = true;
      const c = modelConn(h, JOB, "remote");
      const { targetId } = await c.cdp.send("Target.createTarget", { url: "about:blank" });
      const tab = [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!;
      const popup = h.fake.newTab("about:blank", tab);
      await until(() => h.relay.model.isJobTab(popup.id), "the popup as a job tab");
      const line = JOB_PAGE_TEXT.reached(JOB);
      if (minimized) await until(() => h.logs.includes(line), "the second line's log");
      else { await new Promise((r) => setTimeout(r, 50)); assert.ok(!h.logs.includes(line), "Linux: no line"); }
      await c.close();
    }, { minimized });
  }
});

test("C11, the switches on the Mac: an agent's window of the relay carries the bounds that the switches gave, with focused false; the act's window too when it names none; with no bounds as before", async () => {
  await rig(async ({ h }) => {
    h.relay.model.setWindowBounds(() => ({ width: 1280, height: 900 }));
    const local = modelConn(h, "s1", "local");
    await local.cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    assert.deepEqual(h.fake.sent("windows.create").map((q) => q.args), [[{ url: "about:blank", focused: false, left: 0, top: 0, width: 1280, height: 900 }, "s1"]]);
    await h.relay.model.actPort().call("windows.create", [{ url: "about:blank", focused: false, incognito: true }, "s1", "act"]).catch(() => {});
    assert.deepEqual(h.fake.sent("windows.create")[1].args[0], { url: "about:blank", focused: false, incognito: true, left: 0, top: 0, width: 1280, height: 900 });
    await h.relay.model.actPort().call("windows.create", [{ url: "about:blank", focused: false, incognito: true, width: 1280, height: 900 }, "s1", "fetch"]).catch(() => {});
    assert.deepEqual(h.fake.sent("windows.create")[2].args[0], { url: "about:blank", focused: false, incognito: true, width: 1280, height: 900 }, "a create that names a bound keeps its own");
    h.relay.model.setWindowBounds(() => null);
    await local.cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
    assert.deepEqual(h.fake.sent("windows.create")[3].args, [{ url: "about:blank", focused: false }, "s1"]);
    await local.close();
  });
});

/** The receiver's vector of the job window at receiver 0.3.27 (chrome-extension's test/vectors/job.json, copied at c213fdb). */
const RECEIVER_JOB = JSON.parse(readFileSync(new URL("./vectors/chrome-extension-c213fdb/job.json", import.meta.url), "utf8"));

test("C10's answer of a job window on a Mac that did not end minimized: one constant, the receiver's exact text in its vector", () => {
  assert.equal(RECEIVER_JOB.macNotMinimized.res.error, JOB_NOT_MINIMIZED);
  assert.ok(RECEIVER_JOB.errors.bridge.includes(JOB_NOT_MINIMIZED));
});

test("the service's side on the Mac: the receiver's job window not minimized (its exact text) fails the window with the code window_not_minimized; the page's unsupported use gives popup_not_supported", async () => {
  await windowsRig(async ({ h, w }) => {
    h.fake.jobRefusal = RECEIVER_JOB.macNotMinimized.res.error;
    const p = w.pages(JOB, SITES, "j1");
    const out = await p.window!({ signal: new AbortController().signal, waiting: () => {}, granted: () => {} });
    assert.equal(out.t, "failed");
    assert.equal((out as any).code, "window_not_minimized");
    await p.endWindow?.();
  });
  await windowsRig(async ({ h, w }) => {
    h.fake.jobRefusal = `a ${JOB_NOT_MINIMIZED} of another text`;
    const p = w.pages(JOB, SITES, "j0");
    const out = await p.window!({ signal: new AbortController().signal, waiting: () => {}, granted: () => {} });
    assert.equal(out.t, "failed");
    assert.equal((out as any).code, undefined, "only the exact text");
    await p.endWindow?.();
  });
  await windowsRig(async ({ h, w, logs }) => {
    h.relay.model.setJobWindow({ sites: () => SITES, cookies: async () => 1, minimized: true });
    const p = w.pages(JOB, SITES, "j2");
    assert.deepEqual(await p.window!({ signal: new AbortController().signal, waiting: () => {}, granted: () => {} }), { t: "open" });
    const failure = p.failure!();
    const tab = [...h.fake.tabs.values()].find((t) => t.incognito)!;
    const queue = fakeQueues(h);
    await p.open(PROFILE, { signal: new AbortController().signal });
    queue(tab.id, { t: "unsupported", id: 1, what: "postMessage" });
    assert.equal(await failure, "popup_not_supported");
    assert.ok(logs.some((l) => l === "jobs: job j2: a page used a new window in a way that the job cannot follow (postMessage)"), logs.join("\n"));
    await p.end?.();
    await p.endWindow?.();
  });
});

test("C13 on a Mac: the job window needs receiver 0.3.25 or later (versionAtLeast compares dotted numbers; a missing or odd version is older)", () => {
  assert.equal(JOB_MAC_RECEIVER, "0.3.25");
  for (const [v, ok] of [["0.3.25", true], ["0.3.26", true], ["0.4.0", true], ["1.0", true], ["0.3.24", false], ["0.3.9", false], ["0.3", false], [null, false], ["x", false], ["0.3.25-beta", false]] as const) {
    assert.equal(versionAtLeast(v, JOB_MAC_RECEIVER), ok, String(v));
  }
});
