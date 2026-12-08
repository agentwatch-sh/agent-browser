// Board ab-v16.94.7.8 (stage 5: the service removes Chrome's own copy of a remote download; C11, the remote scope's
// folder). Chrome saves each download in the agent profile's downloads folder, also a download of a remote scope's page.
// For a connection of a remote admission the model reads Chrome's path of each completed download (downloads.search)
// and, at the end of its handling of that download, removes that file through the guard of chrome-downloads.ts. A local
// scope's download is untouched. Each refusal and each failed removal gets a log line with the scope and a reason or
// the error's code, never a path; a failed removal does not change what the client hears.
//
// The relay here is the service's: the MCP's tickets and a peer gate whose fake reader gives the service's own pid, so a
// ticket connection of a remote scope has the remote admission and one of a local scope the local admission (stage 5
// T2). No browser starts: the fake receiver answers downloads.search from its list.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CDPConnection } from "../src/cdp.ts";
import { ChromeDownloads, CHROME_COPY } from "../src/relay/chrome-downloads.ts";
import { PeerGate, type PeerReader } from "../src/relay/peer.ts";
import { DOWNLOAD_ITEM_LATE_MS, DOWNLOAD_ITEM_SLACK_MS } from "../src/relay/model.ts";
import { Tickets } from "../src/service/mcp/ticket.ts";
import { startService } from "../src/service/service.ts";
import type { UnitState } from "../src/service/unit/owner.ts";
import { FakeTools, World } from "./fake-unit-world.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";
import { tempDir } from "./temp-dirs.ts";

const UID = process.getuid!();
const SERVICE_PID = 2900;
const REMOTE = "box1/web-9", OTHER_REMOTE = "box2/web-1", LOCAL = "s1";
const LINE = { t: "allowlist", lists: { a: ["a.example"] }, scopes: { [LOCAL]: "a", [REMOTE]: "a", [OTHER_REMOTE]: "a" }, default: "a" };

/** A peer reader that gives the service's own pid for each accept (the stat form: no pidfd). */
const reader: PeerReader = {
  form: "stat",
  peer: () => ({ pid: SERVICE_PID, uid: UID, pidfd: null, start: 5 }),
  proc: () => null, cgroup: () => null, poll: () => 0, fdinfoPid: () => null, close: () => {},
};

type Rig = { h: Harness; dir: string; downloads: string; tickets: Tickets; conns: CDPConnection[]; connect(scope: string): Promise<CDPConnection> };

async function withRig(f: (r: Rig) => Promise<void>, o: { folder?: boolean } = {}): Promise<void> {
  const tickets = new Tickets({ pid: SERVICE_PID });
  const h = await harness({ peerCheck: new PeerGate({ reader, uid: UID }), tickets } as any);
  const dir = tempDir("ab-rdl-");
  const downloads = join(dir, "home", "Downloads");
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  const conns: CDPConnection[] = [];
  try {
    await h.ready(LINE);
    // The service sets the folder (service.ts); a model with no setter (before this task) runs on, so each test fails on its own assertions.
    const model = h.relay.model as unknown as { setChromeDownloads?: (d: ChromeDownloads | null) => void };
    if (o.folder !== false) model.setChromeDownloads?.(new ChromeDownloads(downloads));
    await f({ h, dir, downloads, tickets, conns, connect: async (scope) => { const c = await CDPConnection.connect(`${h.url(scope)}?ticket=${tickets.mint(scope)}`); conns.push(c); return c; } });
  } finally {
    for (const c of conns) await c.close().catch(() => {});
    await h.close();
    try { chmodSync(downloads, 0o700); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A tab of the connection (its owner): Target.createTarget, as Playwright makes one. */
async function tabOf(h: Harness, c: CDPConnection): Promise<number> {
  await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const attached = c.waitForEvent("Target.attachedToTarget");
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  await attached;
  return [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!.id;
}

/**
 * Chrome's events of one download in a tab, and its item in chrome.downloads (complete, at `filename`, started now).
 * `url`: CDP's URL (after every redirect, Chrome's `finalUrl`); `original`: chrome.downloads' `url` (before the redirects;
 * by default `url`). `item`: more fields of the item in the search (for example an old `startTime`).
 */
function download(h: Harness, tab: number, o: { guid: string; id: number; url: string; filename: string; original?: string; item?: Record<string, unknown> }): { begin(): void; created(): void; done(): void } {
  const ev = (method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method, params });
  const original = o.original ?? o.url;
  return {
    begin: () => {
      h.fake.downloads.push({ id: o.id, url: original, finalUrl: o.url, filename: o.filename, state: "complete", startTime: new Date().toISOString(), ...o.item });
      ev("Page.downloadWillBegin", { frameId: "F1", guid: o.guid, url: o.url, suggestedFilename: "f.txt" });
    },
    created: () => h.fake.emit("downloads.onCreated", { item: { id: o.id, url: original, finalUrl: o.url, state: "in_progress", danger: "safe" } }),
    done: () => ev("Page.downloadProgress", { guid: o.guid, totalBytes: 12, receivedBytes: 12, state: "completed" }),
  };
}

const removedLine = (scope: string) => `relay: Chrome's copy of a download of scope ${scope} is removed`;
const keptLine = (scope: string, why: string) => `relay: Chrome's copy of a download of scope ${scope} is not removed (${why})`;
/** No line of a download (the removal's lines, and the model's other download lines) holds a path. */
const noPath = (logs: string[], dir: string) => {
  const lines = logs.filter((l) => /download/i.test(l));
  assert.ok(!lines.some((l) => l.includes(dir) || /\/(home|tmp|Downloads)\b/.test(l)), `no download line holds a path:\n${lines.join("\n")}`);
};

// ------------------------------------------------------------------ the guard (chrome-downloads.ts)

test("ab-v16.94.7.8: the guard removes a regular file of the downloads folder (also in a folder of it) and nothing else", () => {
  const dir = tempDir("ab-rdg-");
  try {
    const folder = join(dir, "home", "Downloads");
    mkdirSync(join(folder, "sub"), { recursive: true, mode: 0o700 });
    const g = new ChromeDownloads(folder);
    writeFileSync(join(folder, "a.txt"), "a");
    writeFileSync(join(folder, "sub", "b.txt"), "b");
    assert.deepEqual(g.remove(join(folder, "a.txt")), { removed: true });
    assert.deepEqual(g.remove(join(folder, "sub", "b.txt")), { removed: true });
    assert.equal(existsSync(join(folder, "a.txt")), false);
    assert.equal(existsSync(join(folder, "sub", "b.txt")), false);
    assert.ok(existsSync(join(folder, "sub")), "the guard removes a file only, never a folder");
    // A file that is gone: the error's code.
    assert.deepEqual(g.remove(join(folder, "a.txt")), { removed: false, why: "ENOENT" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ab-v16.94.7.8: the guard refuses a path outside the downloads folder after realpath, a link, no regular file, a relative path and no string; a refused file stays", () => {
  const dir = tempDir("ab-rdg-");
  try {
    const folder = join(dir, "home", "Downloads"), outside = join(dir, "outside");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    mkdirSync(outside, { mode: 0o700 });
    const g = new ChromeDownloads(folder);
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "not Chrome's");
    // Outside: a file of another folder, a path with .. out of the folder, the folder itself, and a folder of the downloads folder that is a link to outside.
    symlinkSync(outside, join(folder, "out"));
    // The path with `..` parts is a string (path.join would take them out): the guard reads its folder with realpath.
    for (const p of [secret, `${folder}/../../outside/secret.txt`, folder, join(folder, "out", "secret.txt")]) {
      assert.deepEqual(g.remove(p), { removed: false, why: CHROME_COPY.outside }, p);
    }
    // A link in the folder (to a file outside): the link and its target stay.
    symlinkSync(secret, join(folder, "link.txt"));
    assert.deepEqual(g.remove(join(folder, "link.txt")), { removed: false, why: CHROME_COPY.link });
    assert.ok(lstatSync(join(folder, "link.txt")).isSymbolicLink());
    // No regular file: a folder in the folder.
    mkdirSync(join(folder, "d.txt"));
    assert.deepEqual(g.remove(join(folder, "d.txt")), { removed: false, why: CHROME_COPY.notAFile });
    assert.ok(existsSync(join(folder, "d.txt")));
    // A relative path and a value that is no string.
    writeFileSync(join(folder, "c.txt"), "c");
    for (const p of ["c.txt", "home/Downloads/c.txt", 7, null, undefined]) assert.deepEqual(g.remove(p), { removed: false, why: CHROME_COPY.outside }, String(p));
    assert.equal(readFileSync(secret, "utf8"), "not Chrome's");
    assert.ok(existsSync(join(folder, "c.txt")));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("ab-v16.94.7.8: the guard removes nothing while the downloads folder is a link or no folder of the service's user", () => {
  const dir = tempDir("ab-rdg-");
  try {
    const real = join(dir, "real");
    mkdirSync(real, { mode: 0o700 });
    mkdirSync(join(dir, "home"), { mode: 0o700 });
    symlinkSync(real, join(dir, "home", "Downloads"));
    writeFileSync(join(real, "a.txt"), "a");
    const g = new ChromeDownloads(join(dir, "home", "Downloads"));
    assert.deepEqual(g.remove(join(dir, "home", "Downloads", "a.txt")), { removed: false, why: CHROME_COPY.folderNotOurs });
    assert.deepEqual(g.remove(join(real, "a.txt")), { removed: false, why: CHROME_COPY.folderNotOurs });
    assert.ok(existsSync(join(real, "a.txt")));
    // Another user's folder (the uid seam): nothing goes.
    const own = join(dir, "own");
    mkdirSync(own, { mode: 0o700 });
    writeFileSync(join(own, "b.txt"), "b");
    assert.deepEqual(new ChromeDownloads(own, UID + 1).remove(join(own, "b.txt")), { removed: false, why: CHROME_COPY.folderNotOurs });
    assert.ok(existsSync(join(own, "b.txt")));
    // No folder at all: the error's code.
    assert.deepEqual(new ChromeDownloads(join(dir, "none")).remove(join(dir, "none", "c.txt")), { removed: false, why: "ENOENT" });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ------------------------------------------------------------------ the model (model.ts, finish)

test("ab-v16.94.7.8: a remote scope's completed download leaves no Chrome copy in the downloads folder at the end of the model's handling; the client's copy in its folder stays", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const folder = join(dir, "mcp-remote", "box1", "web-9");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    const chrome = join(downloads, "f.txt");
    writeFileSync(chrome, "file content");
    const d = download(h, tab, { guid: "g1", id: 3, url: "https://a.example/f.txt", filename: chrome });
    const done = c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "g1" && p.state !== "inProgress" });
    d.begin(); d.created(); d.done();
    assert.equal((await done).state, "completed", "the client hears completed");
    assert.equal(existsSync(chrome), false, "Chrome's copy is gone when the client hears the end");
    assert.equal(readFileSync(join(folder, "g1"), "utf8"), "file content", "the client's copy in its folder stays");
    assert.ok(h.logs.includes(removedLine(REMOTE)), h.logs.join("\n"));
    await c.close();
    await until(() => (h.relay.model as any).connectionCount === 0, "the close");
    assert.equal(readFileSync(join(folder, "g1"), "utf8"), "file content", "the model never removes the client's copy: it goes at the scope's end, with the scope's folder");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8: the MCP's own connection (Playwright with noDefaults sets no download behavior): the model still reads Chrome's path and removes Chrome's copy; the client hears no download event", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const events: string[] = [];
    c.on("Browser.downloadWillBegin", () => events.push("begin"));
    c.on("Browser.downloadProgress", () => events.push("progress"));
    const chrome = join(downloads, "report.csv");
    writeFileSync(chrome, "a,b\n");
    const d = download(h, tab, { guid: "g2", id: 4, url: "https://a.example/report.csv", filename: chrome });
    d.begin(); d.created(); d.done();
    await until(() => h.logs.includes(removedLine(REMOTE)), "the removal's line");
    assert.equal(existsSync(chrome), false);
    assert.ok(h.fake.sent("downloads.search").some((r) => r.args[0].id === 4), "the search by the item's id");
    assert.deepEqual(events, [], "no Browser.download* event for a client that asked for none");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8: a local scope's download is untouched (with or without a client folder) while a remote scope's download in the same relay loses Chrome's copy", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const local = await connect(LOCAL), remote = await connect(REMOTE);
    assert.deepEqual([...(h.relay.model as any).conns].map((x: any) => [x.scope, x.admission]).sort(), [[REMOTE, "remote"], [LOCAL, "local"]]);
    const lt = await tabOf(h, local), rt = await tabOf(h, remote);
    const folder = join(dir, "client");
    mkdirSync(folder, { mode: 0o700 });
    await local.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    const kept = join(downloads, "local.txt"), plainKept = join(downloads, "local-plain.txt"), gone = join(downloads, "remote.txt");
    for (const p of [kept, plainKept, gone]) writeFileSync(p, "x");
    const l1 = download(h, lt, { guid: "l1", id: 10, url: "https://a.example/local.txt", filename: kept });
    const done = local.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "l1" && p.state !== "inProgress" });
    l1.begin(); l1.created(); l1.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "l1"), "utf8"), "x", "the local client's copy");
    // A local client with no download behavior: no search, as before.
    await local.send("Browser.setDownloadBehavior", { behavior: "default" });
    const searches = h.fake.sent("downloads.search").length;
    const l2 = download(h, lt, { guid: "l2", id: 11, url: "https://a.example/local-plain.txt", filename: plainKept });
    l2.begin(); l2.created(); l2.done();
    const r1 = download(h, rt, { guid: "r1", id: 12, url: "https://a.example/remote.txt", filename: gone });
    r1.begin(); r1.created(); r1.done();
    await until(() => h.logs.includes(removedLine(REMOTE)), "the remote removal");
    assert.equal(existsSync(gone), false, "the remote scope's Chrome copy is gone");
    assert.ok(existsSync(kept) && existsSync(plainKept), "each Chrome copy of the local scope stays");
    assert.ok(!h.fake.sent("downloads.search").slice(searches).some((r) => r.args[0].id === 11 || r.args[0].url === "https://a.example/local-plain.txt"), "no search for a local client with no folder");
    assert.ok(!h.logs.some((l) => l.includes(`scope ${LOCAL}`) && l.includes("Chrome's copy")), "no line of a removal for the local scope");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8: the guard in the model refuses and logs (the scope and the reason, no path) a path outside the downloads folder, a link, no regular file and another scope's download; each such file stays", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const remote = await connect(REMOTE), local = await connect(LOCAL);
    const rt = await tabOf(h, remote), lt = await tabOf(h, local);
    const outside = join(dir, "outside");
    mkdirSync(outside, { mode: 0o700 });
    const secret = join(outside, "secret.txt");
    writeFileSync(secret, "not Chrome's");
    symlinkSync(secret, join(downloads, "link.txt"));
    mkdirSync(join(downloads, "dir.txt"));
    const cases = [
      { guid: "o1", id: 20, url: "https://a.example/o1", filename: secret, why: CHROME_COPY.outside },
      { guid: "o2", id: 21, url: "https://a.example/o2", filename: join(downloads, "link.txt"), why: CHROME_COPY.link },
      { guid: "o3", id: 22, url: "https://a.example/o3", filename: join(downloads, "dir.txt"), why: CHROME_COPY.notAFile },
    ];
    for (const k of cases) {
      const d = download(h, rt, k);
      d.begin(); d.created(); d.done();
      await until(() => h.logs.filter((l) => l === keptLine(REMOTE, k.why)).length >= 1, k.why);
    }
    assert.equal(readFileSync(secret, "utf8"), "not Chrome's");
    assert.ok(lstatSync(join(downloads, "link.txt")).isSymbolicLink());
    assert.ok(lstatSync(join(downloads, "dir.txt")).isDirectory());
    // Another scope's download of the same URL while the remote one runs: Chrome's item of each is tied by its URL, so the
    // two can swap (here they do: the local item comes first). Neither copy goes.
    const url = "https://a.example/shared.bin";
    const localCopy = join(downloads, "shared.bin"), remoteCopy = join(downloads, "shared (1).bin");
    writeFileSync(localCopy, "local"); writeFileSync(remoteCopy, "remote");
    const r = download(h, rt, { guid: "s-r", id: 31, url, filename: remoteCopy });
    const l = download(h, lt, { guid: "s-l", id: 30, url, filename: localCopy });
    r.begin(); l.begin();
    l.created(); r.created(); // the remote download takes the local item (30), the local one the remote item (31)
    r.done();
    await until(() => h.logs.includes(keptLine(REMOTE, CHROME_COPY.otherScope)), "the refusal of another scope's download");
    l.done();
    await sleep(150);
    assert.equal(readFileSync(localCopy, "utf8"), "local", "the local scope's Chrome copy stays");
    assert.equal(readFileSync(remoteCopy, "utf8"), "remote");
    assert.ok(!h.logs.includes(removedLine(REMOTE)), "no removal at all");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8: a failed removal does not fail the call: the client hears completed and has its copy, and the line has the scope and the error's code", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const folder = join(dir, "client");
    mkdirSync(folder, { mode: 0o700 });
    await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    const chrome = join(downloads, "locked.txt");
    writeFileSync(chrome, "file content");
    if (UID !== 0) {
      chmodSync(downloads, 0o500); // no write in the folder: the unlink fails with EACCES
      const d = download(h, tab, { guid: "f1", id: 40, url: "https://a.example/locked.txt", filename: chrome });
      const done = c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "f1" && p.state !== "inProgress" });
      d.begin(); d.created(); d.done();
      assert.equal((await done).state, "completed", "a failed removal does not fail the call");
      chmodSync(downloads, 0o700);
      assert.equal(readFileSync(join(folder, "f1"), "utf8"), "file content");
      assert.ok(existsSync(chrome));
      assert.ok(h.logs.includes(keptLine(REMOTE, "EACCES")), h.logs.join("\n"));
    }
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8: with no item in chrome.downloads within the wait, the model removes nothing and says so; the relay with no downloads folder (the old path) searches nothing for a remote client with no folder", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, connect }) => {
    (h.relay.model as any).downloadWaitMs = 300;
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const ev = (method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method, params });
    ev("Page.downloadWillBegin", { frameId: "F1", guid: "n1", url: "https://a.example/none", suggestedFilename: "none" });
    ev("Page.downloadProgress", { guid: "n1", totalBytes: 1, receivedBytes: 1, state: "completed" });
    await until(() => h.logs.includes(keptLine(REMOTE, CHROME_COPY.noItem)), "the line of no complete item");
    noPath(h.logs, dir);
  });
  await withRig(async ({ h, downloads, connect }) => {
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const chrome = join(downloads, "kept.txt");
    writeFileSync(chrome, "x");
    const d = download(h, tab, { guid: "k1", id: 50, url: "https://a.example/kept.txt", filename: chrome });
    d.begin(); d.created(); d.done();
    await sleep(200);
    assert.ok(existsSync(chrome));
    assert.equal(h.fake.sent("downloads.search").length, 0, "no search");
    assert.ok(!h.logs.some((l) => l.includes("Chrome's copy")));
  }, { folder: false });
});

// ------------------------------------------------------------------ the fix round of review-204 (B1: only the download's own item)

test("ab-v16.94.7.8 fix round, B1: a redirected remote download takes only its own item (tied by its finalUrl): an older complete item of another scope whose url is the final URL keeps its file; with no tied item nothing goes", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const remote = await connect(REMOTE);
    const rt = await tabOf(h, remote);
    const final = "https://a.example/files/r.pdf";
    // A local scope's earlier download of the final URL, ended: its item is complete, and Chrome keeps its copy.
    const localCopy = join(downloads, "r.pdf");
    writeFileSync(localCopy, "local");
    h.fake.downloads.push({ id: 60, url: final, finalUrl: final, filename: localCopy, state: "complete", startTime: new Date(Date.now() - 60_000).toISOString() });
    // The remote download: a click on another URL that the server redirects to the final URL (CDP gives the final URL,
    // chrome.downloads' url is the URL before the redirect).
    const remoteCopy = join(downloads, "r (1).pdf");
    writeFileSync(remoteCopy, "remote");
    const r = download(h, rt, { guid: "rd1", id: 61, url: final, original: "https://a.example/get?id=r", filename: remoteCopy });
    r.begin(); r.created(); r.done();
    await until(() => h.logs.some((l) => l.startsWith(`relay: Chrome's copy of a download of scope ${REMOTE}`)), "the removal's line");
    assert.equal(readFileSync(localCopy, "utf8"), "local", "the other scope's file stays");
    assert.equal(existsSync(remoteCopy), false, "the remote download's own copy goes: its item is tied by its finalUrl");
    assert.ok(h.logs.includes(removedLine(REMOTE)), h.logs.join("\n"));
    assert.ok(!h.fake.sent("downloads.search").some((q) => q.args[0].url !== undefined), "no search by URL for a removal");
    // The same redirect with no downloads.onCreated (no tied item): nothing goes, and the line says why.
    (h.relay.model as any).downloadWaitMs = 300;
    const remoteCopy2 = join(downloads, "r (2).pdf");
    writeFileSync(remoteCopy2, "remote 2");
    const r2 = download(h, rt, { guid: "rd2", id: 62, url: final, original: "https://a.example/get?id=r2", filename: remoteCopy2 });
    r2.begin(); r2.done();
    await until(() => h.logs.includes(keptLine(REMOTE, CHROME_COPY.noItem)), "the line of no item of its own");
    assert.equal(readFileSync(localCopy, "utf8"), "local");
    assert.ok(existsSync(remoteCopy2));
    assert.ok(!h.fake.sent("downloads.search").some((q) => q.args[0].url !== undefined), "still no search by URL");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.8 fix round: an item that is not the download's own gets no removal: another URL, a start before the download (or none), an incognito item, an item of the act, an item that another download holds; each file stays and the line gives the reason", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    (h.relay.model as any).downloadWaitMs = 500;
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const notOwn = () => h.logs.filter((l) => l === keptLine(REMOTE, CHROME_COPY.notOwn)).length;
    const cases: { name: string; item?: Record<string, unknown>; act?: boolean }[] = [
      { name: "another URL", item: { url: "https://a.example/elsewhere", finalUrl: "https://a.example/elsewhere" } },
      { name: "a start an hour before the download", item: { startTime: new Date(Date.now() - 3_600_000).toISOString() } },
      { name: "no start", item: { startTime: undefined } },
      { name: "an incognito item", item: { incognito: true } },
      { name: "an item of the act", act: true },
    ];
    let id = 80;
    for (const k of cases) {
      const p = join(downloads, `not-own-${id}.bin`);
      writeFileSync(p, k.name);
      const d = download(h, tab, { guid: `n-${id}`, id, url: `https://a.example/n-${id}`, filename: p, item: k.item });
      // The act's incognito download of the same item id came first: the model keeps it hidden (hiddenDownloads).
      if (k.act) h.fake.emit("downloads.onCreated", { item: { id, url: "https://a.example/act", incognito: true, state: "in_progress" } });
      const before = notOwn();
      d.begin(); d.created(); d.done();
      await until(() => notOwn() > before, k.name);
      assert.equal(readFileSync(p, "utf8"), k.name, `${k.name}: the file stays`);
      id++;
    }
    // Two downloads that hold the same item (a second downloads.onCreated of item 90): the later one's end removes nothing.
    const url = "https://a.example/held.bin";
    const held = join(downloads, "held.bin");
    writeFileSync(held, "held");
    const a = download(h, tab, { guid: "h-a", id: 90, url, filename: held });
    const b = download(h, tab, { guid: "h-b", id: 91, url, filename: join(downloads, "held (1).bin") });
    a.begin(); b.begin();
    a.created(); a.created(); // item 90 twice: the first ties h-a, the second h-b
    const before = notOwn();
    b.done();
    await until(() => notOwn() > before, "an item that another download holds");
    assert.equal(readFileSync(held, "utf8"), "held");
    assert.ok(!h.logs.includes(removedLine(REMOTE)), "no removal in this test");
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ board ab-v16.94.7.10 (recheck-204 N1: no other download's item, also in a race)

/** The searches other than by the start only (ab-v16.94.37: the copy by the tied item's id also reads Chrome's items of the download's time). */
const notByStart = (h: Harness) => h.fake.sent("downloads.search").map((q) => q.args[0]).filter((q) => Object.keys(q).join() !== "startedAfter");

/** The removal's line of the scope (removed or not). */
const copyLine = (h: Harness, scope: string) => h.logs.find((l) => l.startsWith(`relay: Chrome's copy of a download of scope ${scope}`));

test("ab-v16.94.7.10, case b: a local download that the server redirected (url X, finalUrl Y) and a remote download of X at the same moment, the local item first: the remote download does not take the local item (only an item whose finalUrl is its URL), and the local scope's Chrome copy stays", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const local = await connect(LOCAL), remote = await connect(REMOTE);
    const lt = await tabOf(h, local), rt = await tabOf(h, remote);
    const x = "https://a.example/get?id=x", y = "https://a.example/files/y.pdf";
    const localCopy = join(downloads, "y.pdf"), remoteCopy = join(downloads, "x.bin");
    writeFileSync(localCopy, "local"); writeFileSync(remoteCopy, "remote");
    // The local scope asks for X and the server redirects it to Y: CDP gives Y, chrome.downloads url X and finalUrl Y.
    const l = download(h, lt, { guid: "b-l", id: 70, url: y, original: x, filename: localCopy });
    // The remote scope gets X directly.
    const r = download(h, rt, { guid: "b-r", id: 71, url: x, filename: remoteCopy });
    l.begin(); r.begin();
    l.created(); r.created(); // the local item first
    const tied = await until(() => (h.relay.model as any).downloads.get("b-r")?.item, "the remote download's tie");
    r.done();
    await until(() => copyLine(h, REMOTE), "the removal's line");
    assert.equal(readFileSync(localCopy, "utf8"), "local", "the local scope's Chrome copy stays");
    assert.equal(tied, 71, "the remote download took its own item (its finalUrl), not the local one (its url only)");
    // The local item's url is X and it started in the remote download's time: Chrome's other item of the URL, so nothing goes.
    assert.equal(copyLine(h, REMOTE), keptLine(REMOTE, CHROME_COPY.sameUrl));
    assert.equal(readFileSync(remoteCopy, "utf8"), "remote");
    l.done();
    await sleep(150);
    assert.equal(readFileSync(localCopy, "utf8"), "local");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.10, case a: the item of a download that the model does not follow (a tab with no client) has the remote download's final URL and comes first, so the remote download takes it; Chrome's other item of the URL in the download's time stops the removal, and that tab's copy stays", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const remote = await connect(REMOTE);
    const rt = await tabOf(h, remote);
    const url = "https://a.example/a.zip";
    const otherCopy = join(downloads, "a.zip"), remoteCopy = join(downloads, "a (1).zip");
    writeFileSync(otherCopy, "other"); writeFileSync(remoteCopy, "remote");
    const r = download(h, rt, { guid: "a-r", id: 73, url, filename: remoteCopy });
    r.begin();
    // The other download: only its item reaches the model (no Page.downloadWillBegin of a tab with a client).
    h.fake.downloads.push({ id: 72, url, finalUrl: url, filename: otherCopy, state: "complete", startTime: new Date().toISOString() });
    h.fake.emit("downloads.onCreated", { item: { id: 72, url, finalUrl: url, state: "in_progress", danger: "safe" } });
    r.created();
    assert.equal(await until(() => (h.relay.model as any).downloads.get("a-r")?.item, "the tie"), 72, "the race: the remote download took the other item");
    r.done();
    await until(() => copyLine(h, REMOTE), "the removal's line");
    assert.equal(readFileSync(otherCopy, "utf8"), "other", "the other download's Chrome copy stays");
    assert.equal(copyLine(h, REMOTE), keptLine(REMOTE, CHROME_COPY.sameUrl));
    assert.ok(existsSync(remoteCopy));
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.10: a plain remote download still removes its own copy: Chrome's item of the same URL that started more than 10 s before the download, and an item of another URL in its time, do not stop it; the search is one search by the start, never by the URL", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const remote = await connect(REMOTE);
    const rt = await tabOf(h, remote);
    const url = "https://a.example/p.txt";
    const old = join(downloads, "p.txt"), elsewhere = join(downloads, "q.txt"), chrome = join(downloads, "p (1).txt");
    for (const f of [old, elsewhere, chrome]) writeFileSync(f, f);
    h.fake.downloads.push({ id: 74, url, finalUrl: url, filename: old, state: "complete", startTime: new Date(Date.now() - DOWNLOAD_ITEM_SLACK_MS - 5_000).toISOString() });
    h.fake.downloads.push({ id: 75, url: "https://a.example/q.txt", finalUrl: "https://a.example/q.txt", filename: elsewhere, state: "complete", startTime: new Date().toISOString() });
    const before = Date.now();
    const r = download(h, rt, { guid: "p-r", id: 76, url, filename: chrome });
    r.begin(); r.created(); r.done();
    await until(() => copyLine(h, REMOTE), "the removal's line");
    assert.equal(copyLine(h, REMOTE), removedLine(REMOTE), h.logs.join("\n"));
    assert.equal(existsSync(chrome), false, "its own copy goes");
    assert.ok(existsSync(old) && existsSync(elsewhere), "the other items' files stay");
    const byStart = h.fake.sent("downloads.search").filter((q) => q.args[0].startedAfter !== undefined);
    assert.equal(byStart.length, 1, "one search by the start");
    assert.deepEqual(Object.keys(byStart[0].args[0]), ["startedAfter"], "by the start only, never by the URL");
    const after = Date.parse(byStart[0].args[0].startedAfter);
    assert.ok(after >= before - DOWNLOAD_ITEM_SLACK_MS - 1 && after <= Date.now() - DOWNLOAD_ITEM_SLACK_MS, `the start: 10 s before Page.downloadWillBegin (${byStart[0].args[0].startedAfter})`);
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.10: a failed search for Chrome's other items of the URL removes nothing; the client still hears completed and has its copy", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const folder = join(dir, "client");
    mkdirSync(folder, { mode: 0o700 });
    await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    // The removal's search fails (it comes after the client's copy; ab-v16.94.37: the copy's own search by the start comes before it).
    h.fake.op = ({ op, args }) => (op === "downloads.search" && args[0]?.startedAfter !== undefined && existsSync(join(folder, "sf")) ? { error: "Invalid query." } : undefined);
    const chrome = join(downloads, "s.txt");
    writeFileSync(chrome, "file content");
    const d = download(h, tab, { guid: "sf", id: 77, url: "https://a.example/s.txt", filename: chrome });
    const done = c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "sf" && p.state !== "inProgress" });
    d.begin(); d.created(); d.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "sf"), "utf8"), "file content");
    assert.equal(readFileSync(chrome, "utf8"), "file content", "Chrome's copy stays");
    assert.equal(copyLine(h, REMOTE), keptLine(REMOTE, CHROME_COPY.searchFailed));
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.7.10, ab-v16.94.36: a plain local download is unchanged: its item ties (its url and its finalUrl are its URL), the copy searches by the item's id only, and Chrome's copy stays", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    const local = await connect(LOCAL);
    const lt = await tabOf(h, local);
    const folder = join(dir, "client");
    mkdirSync(folder, { mode: 0o700 });
    await local.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    const model = h.relay.model as any;
    // A plain download: tied, the copy by the item's id.
    const plain = join(downloads, "u.txt");
    writeFileSync(plain, "plain");
    const u = download(h, lt, { guid: "u1", id: 78, url: "https://a.example/u.txt", filename: plain });
    const done = local.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "u1" && p.state !== "inProgress" });
    u.begin(); u.created();
    assert.equal(await until(() => model.downloads.get("u1")?.item, "the tie"), 78);
    u.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "u1"), "utf8"), "plain");
    assert.deepEqual(notByStart(h), [{ id: 78 }], "the copy reads its item by the item's id only (ab-v16.94.37: also one search by the start), never by the URL");
    assert.ok(existsSync(plain), "the local scope's Chrome copy stays");
    assert.ok(!h.logs.some((l) => l.includes("Chrome's copy")), "no line of a removal");
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ board ab-v16.94.36 (a redirected download of a local scope)

// Measured (one run, /usr/bin/chromium 156 on the Linux server, 2026-11-17): for a download that the server redirected
// from X to Y, chrome.downloads.search({ url: Y }) gives no item, search({ url: X }) and search({ finalUrl: Y }) give it.
// The fake's search by `url` is the same: it matches the item's url, the URL before the redirects.

/** A local client with a folder (allowAndName), as agent-browser's download command and Playwright with a downloadPath. */
async function localClient(r: Rig): Promise<{ c: CDPConnection; tab: number; folder: string }> {
  const c = await r.connect(LOCAL);
  const tab = await tabOf(r.h, c);
  const folder = join(r.dir, "client");
  mkdirSync(folder, { mode: 0o700 });
  await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
  return { c, tab, folder };
}

const ended = (c: CDPConnection, guid: string) => c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === guid && p.state !== "inProgress" });

test("ab-v16.94.36: a redirected local download reaches the client's folder: its item ties by its finalUrl (its url is the URL before the redirect), the copy searches by the item's id only, and Chrome's copy stays", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 1000;
    const chrome = join(downloads, "v.txt");
    writeFileSync(chrome, "redirected");
    const v = download(h, tab, { guid: "v1", id: 100, url: "https://a.example/files/v.txt", original: "https://a.example/get?id=v", filename: chrome });
    const done = ended(c, "v1");
    v.begin(); v.created(); v.done();
    assert.equal((await done).state, "completed", "the client hears completed");
    assert.equal(readFileSync(join(folder, "v1"), "utf8"), "redirected", "the file is in the client's folder");
    assert.deepEqual(notByStart(h), [{ id: 100 }], "the copy reads its item by the tied item's id only (ab-v16.94.37: also one search by the start), never by the URL");
    assert.equal(readFileSync(chrome, "utf8"), "redirected", "the local scope's Chrome copy stays");
    assert.ok(!h.logs.some((l) => l.includes("Chrome's copy")), "no line of a removal");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.36: with no tied item (no downloads.onCreated), the copy takes the local download's own item by its finalUrl among Chrome's items of the download's time (one search by the start, never by the URL); a redirected and a plain download reach the client's folder", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 1000;
    // Another URL's item of the same time, and an item of the URL that started more than 10 s before the download: neither is taken, neither stops the copy.
    const elsewhere = join(downloads, "q.txt"), old = join(downloads, "w-old.txt");
    writeFileSync(elsewhere, "elsewhere"); writeFileSync(old, "old");
    h.fake.downloads.push({ id: 101, url: "https://a.example/q.txt", finalUrl: "https://a.example/q.txt", filename: elsewhere, state: "complete", startTime: new Date().toISOString() });
    h.fake.downloads.push({ id: 102, url: "https://a.example/w.txt", finalUrl: "https://a.example/w.txt", filename: old, state: "complete", startTime: new Date(Date.now() - DOWNLOAD_ITEM_SLACK_MS - 5_000).toISOString() });
    const cases = [
      { guid: "w1", id: 103, url: "https://a.example/files/w.txt", original: "https://a.example/get?id=w", content: "redirected" },
      { guid: "w2", id: 104, url: "https://a.example/w.txt", content: "plain" },
    ];
    for (const k of cases) {
      const chrome = join(downloads, `${k.guid}.chrome`);
      writeFileSync(chrome, k.content);
      const d = download(h, tab, { ...k, filename: chrome });
      const done = ended(c, k.guid);
      const before = h.fake.sent("downloads.search").length;
      d.begin(); d.done();
      assert.equal((await done).state, "completed", `${k.content}: the client hears completed`);
      assert.equal(readFileSync(join(folder, k.guid), "utf8"), k.content, `${k.content}: its own file is in the client's folder`);
      const searches = h.fake.sent("downloads.search").slice(before).map((q) => q.args[0]);
      assert.ok(searches.length >= 1 && searches.every((q) => Object.keys(q).join() === "startedAfter"), `${k.content}: by the start only, never by the URL: ${JSON.stringify(searches)}`);
      assert.equal(readFileSync(chrome, "utf8"), k.content, `${k.content}: the local scope's Chrome copy stays`);
    }
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.36: two downloads of the same final URL in the download's time give the local client no wrong file: with no tied item it takes nothing and hears canceled; an item whose url only is the download's URL never ties", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    const y = "https://a.example/files/y.pdf";
    // 1. The local download asks for X and the server redirects it to Y; a download of Y of a tab with no client (its url
    // is Y) is in the same time, and the local download has no tied item. The other download's file never reaches the client.
    const own1 = join(downloads, "y.pdf"), other1 = join(downloads, "y (1).pdf");
    writeFileSync(own1, "own 1"); writeFileSync(other1, "other 1");
    const l1 = download(h, tab, { guid: "t1", id: 110, url: y, original: "https://a.example/get?id=y", filename: own1 });
    l1.begin();
    h.fake.downloads.push({ id: 111, url: y, finalUrl: y, filename: other1, state: "complete", startTime: new Date().toISOString() });
    let done = ended(c, "t1");
    l1.done();
    assert.equal((await done).state, "canceled", "1: the client hears canceled");
    assert.equal(existsSync(join(folder, "t1")), false, "1: no file in the client's folder, never the other download's");
    // 2. A plain local download of Y2 with no tied item, and another download that the server redirected to Y2 (its url
    // is Z) in the same time: two items whose finalUrl is Y2, so the copy takes neither.
    const y2 = "https://a.example/files/y2.pdf";
    const own2 = join(downloads, "y2.pdf"), other2 = join(downloads, "y2 (1).pdf");
    writeFileSync(own2, "own 2"); writeFileSync(other2, "other 2");
    const l2 = download(h, tab, { guid: "t2", id: 112, url: y2, filename: own2 });
    l2.begin();
    h.fake.downloads.push({ id: 113, url: "https://a.example/get?id=z", finalUrl: y2, filename: other2, state: "complete", startTime: new Date().toISOString() });
    done = ended(c, "t2");
    l2.done();
    assert.equal((await done).state, "canceled", "2: the client hears canceled");
    assert.equal(existsSync(join(folder, "t2")), false, "2: no file in the client's folder");
    // 3. The tie: a local download of P, and Chrome's item of another download that asked for P and that the server
    // redirected elsewhere (url P, finalUrl Q) comes first. The local download takes only its own item (finalUrl P).
    const p = "https://a.example/p.bin";
    const other3 = join(downloads, "q.bin"), own3 = join(downloads, "p.bin");
    writeFileSync(other3, "other 3"); writeFileSync(own3, "own 3");
    const l3 = download(h, tab, { guid: "t3", id: 115, url: p, filename: own3 });
    l3.begin();
    h.fake.downloads.push({ id: 114, url: p, finalUrl: "https://a.example/q.bin", filename: other3, state: "complete", startTime: new Date().toISOString() });
    h.fake.emit("downloads.onCreated", { item: { id: 114, url: p, finalUrl: "https://a.example/q.bin", state: "in_progress", danger: "safe" } });
    l3.created();
    assert.equal(await until(() => (h.relay.model as any).downloads.get("t3")?.item, "the tie"), 115, "3: the local download took its own item, not the one whose url only is its URL");
    done = ended(c, "t3");
    l3.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "t3"), "utf8"), "own 3", "3: its own file, not the other download's");
    for (const [f, s] of [[own1, "own 1"], [other1, "other 1"], [own2, "own 2"], [other2, "other 2"], [own3, "own 3"], [other3, "other 3"]]) assert.equal(readFileSync(f, "utf8"), s, "each Chrome copy stays");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.36: a redirected remote download with a client folder and no tied item reaches the client's folder by the copy's search, but the removal never takes that item: Chrome's copy stays (no item of its own)", { timeout: 30_000 }, async () => {
  await withRig(async ({ h, dir, downloads, connect }) => {
    (h.relay.model as any).downloadWaitMs = 500;
    const c = await connect(REMOTE);
    const tab = await tabOf(h, c);
    const folder = join(dir, "mcp-remote", "box1", "web-9");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
    const chrome = join(downloads, "r.pdf");
    writeFileSync(chrome, "remote");
    const d = download(h, tab, { guid: "rr1", id: 120, url: "https://a.example/files/r.pdf", original: "https://a.example/get?id=r", filename: chrome });
    const done = ended(c, "rr1");
    d.begin(); d.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "rr1"), "utf8"), "remote", "the client's copy");
    assert.equal(readFileSync(chrome, "utf8"), "remote", "Chrome's copy stays");
    assert.equal(copyLine(h, REMOTE), keptLine(REMOTE, CHROME_COPY.noItem));
    assert.ok(!h.fake.sent("downloads.search").some((q) => q.args[0].url !== undefined), "no search by URL");
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ board ab-v16.94.37 (review-207 N1-N4: the tie and the cancel never take another download's item)

/** Later than the download's begin by more than DOWNLOAD_ITEM_LATE_MS: an item that started then is a later download's. */
const LATER_MS = DOWNLOAD_ITEM_LATE_MS + 3_000;
/** A time (ISO 8601) `ms` from now, for an item's startTime or endTime. */
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const cancels = (h: Harness) => h.fake.sent("downloads.cancel").map((q) => q.args[0]);

test("ab-v16.94.37, N1: Browser.cancelDownload cancels only the download's own item: a redirected download with no tied item, the one item of its time; never another download's item of its final URL, also when the tie took that item; the answer is CDP's {}", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab } = await localClient(r);
    const running = { state: "in_progress" };
    // 1. No tied item, redirected (url X, finalUrl Y; CDP gives Y): its own item is the one item of Y in its time.
    const c1 = download(h, tab, { guid: "c1", id: 130, url: "https://a.example/files/c1.bin", original: "https://a.example/get?id=c1", filename: join(downloads, "c1.bin"), item: running });
    c1.begin();
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "c1" }), {}, "1: CDP's answer");
    assert.deepEqual(cancels(h), [130], "1: the download's own item, by its finalUrl");
    // 2. No tied item, redirected to Y2, and another download's item whose url is Y2 (a tab with no client) in the same
    // time: two items of Y2, so the model cancels no item; the answer is still {}.
    const y2 = "https://a.example/files/c2.bin";
    const c2 = download(h, tab, { guid: "c2", id: 131, url: y2, original: "https://a.example/get?id=c2", filename: join(downloads, "c2.bin"), item: running });
    c2.begin();
    h.fake.downloads.push({ id: 132, url: y2, finalUrl: y2, filename: join(downloads, "c2 (1).bin"), state: "in_progress", startTime: at(0) });
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "c2" }), {}, "2: CDP's answer");
    assert.deepEqual(cancels(h), [130], "2: no item at all, never the other download's item 132");
    // 3. The tie took the item of a tab with no client (same final URL, its downloads.onCreated first): the download's
    // own item is in its time and no download holds it, so the tied item may be the other one's, and no item is canceled.
    const y3 = "https://a.example/c3.bin";
    const c3 = download(h, tab, { guid: "c3", id: 134, url: y3, filename: join(downloads, "c3.bin"), item: running });
    c3.begin();
    h.fake.downloads.push({ id: 133, url: y3, finalUrl: y3, filename: join(downloads, "c3 (1).bin"), state: "in_progress", startTime: at(0) });
    h.fake.emit("downloads.onCreated", { item: { id: 133, url: y3, finalUrl: y3, state: "in_progress", danger: "safe" } });
    c3.created();
    assert.equal(await until(() => (h.relay.model as any).downloads.get("c3")?.item, "the tie"), 133, "3: the race: the tie took the other item");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "c3" }), {});
    assert.deepEqual(cancels(h), [130], "3: never the other download's item 133");
    // 4. A plain tied download: its tied item, as before.
    const c4 = download(h, tab, { guid: "c4", id: 135, url: "https://a.example/c4.bin", filename: join(downloads, "c4.bin"), item: running });
    c4.begin(); c4.created();
    await until(() => (h.relay.model as any).downloads.get("c4")?.item, "the tie");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "c4" }), {});
    assert.deepEqual(cancels(h), [130, 135], "4: the tied item");
    assert.ok(!h.fake.sent("downloads.search").some((q) => q.args[0].url !== undefined), "no search by URL");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37, N2: the copy by the tied item's id gives no file while Chrome has another item of its final URL in its time that no download of its scope holds (a tab with no client, another scope's download, a failed search): the client hears canceled", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    // a. #206 case a for the copy: the item of a tab with no client (same final URL) comes first and ties the download.
    const ua = "https://a.example/n1.bin";
    const own1 = join(downloads, "n1.bin"), other1 = join(downloads, "n1 (1).bin");
    writeFileSync(own1, "own 1"); writeFileSync(other1, "other 1");
    const n1 = download(h, tab, { guid: "n1", id: 140, url: ua, filename: own1 });
    n1.begin();
    h.fake.downloads.push({ id: 141, url: ua, finalUrl: ua, filename: other1, state: "complete", startTime: at(0) });
    h.fake.emit("downloads.onCreated", { item: { id: 141, url: ua, finalUrl: ua, state: "in_progress", danger: "safe" } });
    n1.created();
    assert.equal(await until(() => (h.relay.model as any).downloads.get("n1")?.item, "the tie"), 141, "a: the race: the tie took the other item");
    let done = ended(c, "n1");
    n1.done();
    assert.equal((await done).state, "canceled", "a: the client hears canceled");
    assert.equal(existsSync(join(folder, "n1")), false, "a: never the other download's file");
    // b. A swap with another scope's download of the same URL: each tie takes the other's item.
    const remote = await r.connect(REMOTE);
    const rt = await tabOf(h, remote);
    const ub = "https://a.example/n2.bin";
    const own2 = join(downloads, "n2.bin"), other2 = join(downloads, "n2 (1).bin");
    writeFileSync(own2, "own 2"); writeFileSync(other2, "remote 2");
    const n2 = download(h, tab, { guid: "n2", id: 142, url: ub, filename: own2 });
    const r2 = download(h, rt, { guid: "r2", id: 143, url: ub, filename: other2 });
    n2.begin(); r2.begin();
    r2.created(); n2.created(); // the remote item first: it ties the local download (the first one), the local item the remote one
    assert.equal(await until(() => (h.relay.model as any).downloads.get("n2")?.item, "the tie"), 143, "b: the swap");
    done = ended(c, "n2");
    n2.done();
    assert.equal((await done).state, "canceled", "b: the client hears canceled");
    assert.equal(existsSync(join(folder, "n2")), false, "b: never the other scope's file");
    r2.done();
    await until(() => copyLine(h, REMOTE), "the remote download's end");
    // c. A failed search for Chrome's items of the download's time: no file (the copy fails closed).
    const own3 = join(downloads, "n3.bin");
    writeFileSync(own3, "own 3");
    h.fake.op = ({ op, args }) => (op === "downloads.search" && args[0]?.startedAfter !== undefined ? { error: "Invalid query." } : undefined);
    const n3 = download(h, tab, { guid: "n3", id: 144, url: "https://a.example/n3.bin", filename: own3 });
    done = ended(c, "n3");
    n3.begin(); n3.created(); n3.done();
    assert.equal((await done).state, "canceled", "c: the client hears canceled");
    assert.equal(existsSync(join(folder, "n3")), false, "c: no file");
    h.fake.op = () => undefined;
    for (const [f, s] of [[own1, "own 1"], [other1, "other 1"], [own2, "own 2"], [other2, "remote 2"], [own3, "own 3"]]) assert.equal(readFileSync(f, "utf8"), s, "each Chrome copy stays");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37, N2: the copy by the tied item's id is unchanged for the items of its own scope and for items of other times: two downloads of one scope and one URL (also after one ended, also swapped), an earlier item of the URL that ended before the download began, and a later one", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 1000;
    const file = (name: string, s: string) => { const p = join(downloads, name); writeFileSync(p, s); return p; };
    // Two downloads of one scope and one URL, each tied to its own item; the first ends before the second.
    const u6 = "https://a.example/g.bin";
    const g1 = download(h, tab, { guid: "g1", id: 170, url: u6, filename: file("g1.bin", "g 1") });
    const g2 = download(h, tab, { guid: "g2", id: 171, url: u6, filename: file("g2.bin", "g 2") });
    g1.begin(); g2.begin(); g1.created(); g2.created();
    let done = ended(c, "g1");
    g1.done();
    assert.equal((await done).state, "completed");
    done = ended(c, "g2");
    g2.done();
    assert.equal((await done).state, "completed", "the item of the scope's own download that ended stops nothing");
    assert.deepEqual([readFileSync(join(folder, "g1"), "utf8"), readFileSync(join(folder, "g2"), "utf8")], ["g 1", "g 2"]);
    // Two downloads of one scope and one URL that swap their items: same scope, same URL, so each copy comes.
    const u7 = "https://a.example/s.bin";
    const g3 = download(h, tab, { guid: "g3", id: 172, url: u7, filename: file("g3.bin", "s") });
    const g4 = download(h, tab, { guid: "g4", id: 173, url: u7, filename: file("g4.bin", "s") });
    g3.begin(); g4.begin(); g4.created(); g3.created();
    done = ended(c, "g3");
    g3.done();
    assert.equal((await done).state, "completed");
    done = ended(c, "g4");
    g4.done();
    assert.equal((await done).state, "completed");
    // A plain download whose URL has an earlier item that ended before it began (a repeat), and a later item of the URL
    // (a download that began more than 2 s after it, of a tab with no client): neither stops the copy.
    const u8 = "https://a.example/p.bin";
    h.fake.downloads.push({ id: 176, url: u8, finalUrl: u8, filename: file("p-old.bin", "old"), state: "complete", startTime: at(-3_000), endTime: at(-2_000) });
    const g5 = download(h, tab, { guid: "g5", id: 174, url: u8, filename: file("p.bin", "p") });
    g5.begin(); g5.created();
    h.fake.downloads.push({ id: 175, url: u8, finalUrl: u8, filename: file("p-later.bin", "later"), state: "in_progress", startTime: at(LATER_MS) });
    done = ended(c, "g5");
    g5.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "g5"), "utf8"), "p", "its own file");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37 fix round, review-210 B1: a repeat of a URL within 10 s after a canceled download of that URL in the same scope (no other download runs) hears completed and gets its file; also while Chrome still shows the canceled item in progress", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    const ev = (method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method, params });
    // `state`: Chrome's state of the canceled item at the repeat. Chromium sets no endTime on a canceled or interrupted
    // item (only a complete item has one), so the item stays in the download's time.
    for (const [k, state] of [["a", "interrupted"], ["b", "in_progress"]] as const) {
      const u = `https://a.example/again-${k}.csv`;
      const first = download(h, tab, { guid: `x1${k}`, id: k === "a" ? 190 : 192, url: u, filename: join(downloads, `again-${k}.csv`), item: { state } });
      let done = ended(c, `x1${k}`);
      first.begin(); first.created();
      await until(() => (h.relay.model as any).downloads.get(`x1${k}`)?.item, "the first tie");
      ev("Page.downloadProgress", { guid: `x1${k}`, totalBytes: 12, receivedBytes: 3, state: "canceled" });
      assert.equal((await done).state, "canceled", `${k}: the first download is canceled`);
      await until(() => (h.relay.model as any).downloads.size === 0, "no download runs");
      const own = join(downloads, `again-${k} (1).csv`);
      writeFileSync(own, `own ${k}`);
      const again = download(h, tab, { guid: `x2${k}`, id: k === "a" ? 191 : 193, url: u, filename: own });
      done = ended(c, `x2${k}`);
      again.begin(); again.created(); again.done();
      assert.equal((await done).state, "completed", `${k}: the repeat hears completed`);
      assert.equal(readFileSync(join(folder, `x2${k}`), "utf8"), `own ${k}`, `${k}: its own file`);
    }
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37 fix round, review-210 B1: an interrupted item of another download of the same final URL in the download's time (no endTime) does not stop the copy by the tied item's id", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    const u = "https://a.example/broken.bin";
    const own = join(downloads, "broken (1).bin");
    writeFileSync(own, "own");
    // A tab with no client downloaded the URL in the same time, and that download was interrupted (a network error).
    h.fake.downloads.push({ id: 194, url: u, finalUrl: u, filename: join(downloads, "broken.bin"), state: "interrupted", error: "NETWORK_FAILED", startTime: at(0) });
    const d = download(h, tab, { guid: "ib", id: 195, url: u, filename: own });
    const done = ended(c, "ib");
    d.begin(); d.created(); d.done();
    assert.equal((await done).state, "completed");
    assert.equal(readFileSync(join(folder, "ib"), "utf8"), "own");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37, N3: a repeat download of the same URL with no tied item takes its own item: an earlier item of the URL that ended before the download began is not counted; one that ended after it began still is", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    const u = "https://a.example/repeat.csv";
    const earlier = join(downloads, "repeat.csv"), own = join(downloads, "repeat (1).csv");
    writeFileSync(earlier, "earlier"); writeFileSync(own, "own");
    // The first download of the URL started 3 s ago and ended 2 s ago (its download is no longer the model's).
    h.fake.downloads.push({ id: 150, url: u, finalUrl: u, filename: earlier, state: "complete", startTime: at(-3_000), endTime: at(-2_000) });
    const d = download(h, tab, { guid: "rp1", id: 151, url: u, filename: own });
    let done = ended(c, "rp1");
    d.begin(); d.done();
    assert.equal((await done).state, "completed", "the client hears completed");
    assert.equal(readFileSync(join(folder, "rp1"), "utf8"), "own", "its own file, not the earlier one");
    // An item of the URL that ended after the download began may be its own: two items, so none is taken.
    const u2 = "https://a.example/repeat2.csv";
    const other2 = join(downloads, "repeat2.csv"), own2 = join(downloads, "repeat2 (1).csv");
    writeFileSync(other2, "other"); writeFileSync(own2, "own 2");
    h.fake.downloads.push({ id: 152, url: u2, finalUrl: u2, filename: other2, state: "complete", startTime: at(-3_000), endTime: at(LATER_MS) });
    const d2 = download(h, tab, { guid: "rp2", id: 153, url: u2, filename: own2 });
    done = ended(c, "rp2");
    d2.begin(); d2.done();
    assert.equal((await done).state, "canceled");
    assert.equal(existsSync(join(folder, "rp2")), false);
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.37, N4: with no tied item the copy takes no item that started more than 2 s after the download began: not when its own item is older than its time, and such an item does not stop its own", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    (h.relay.model as any).downloadWaitMs = 400;
    // 1. Its own item started 15 s before the model got Page.downloadWillBegin (outside its time), and a later download
    // of the same final URL (a tab with no client) started after it began: the later item is never taken.
    const u = "https://a.example/late.zip";
    const own = join(downloads, "late.zip"), later = join(downloads, "late (1).zip");
    writeFileSync(own, "own"); writeFileSync(later, "later");
    const d = download(h, tab, { guid: "l4", id: 160, url: u, filename: own, item: { startTime: at(-DOWNLOAD_ITEM_SLACK_MS - 5_000) } });
    let done = ended(c, "l4");
    d.begin();
    h.fake.downloads.push({ id: 161, url: u, finalUrl: u, filename: later, state: "complete", startTime: at(LATER_MS) });
    d.done();
    assert.equal((await done).state, "canceled", "1: the client hears canceled");
    assert.equal(existsSync(join(folder, "l4")), false, "1: never the later download's file");
    // 2. Its own item in its time and a later item of the same final URL: its own file.
    const u2 = "https://a.example/late2.zip";
    const own2 = join(downloads, "late2.zip"), later2 = join(downloads, "late2 (1).zip");
    writeFileSync(own2, "own 2"); writeFileSync(later2, "later 2");
    const d2 = download(h, tab, { guid: "l5", id: 162, url: u2, filename: own2 });
    done = ended(c, "l5");
    d2.begin();
    h.fake.downloads.push({ id: 163, url: u2, finalUrl: u2, filename: later2, state: "complete", startTime: at(LATER_MS) });
    d2.done();
    assert.equal((await done).state, "completed", "2: the client hears completed");
    assert.equal(readFileSync(join(folder, "l5"), "utf8"), "own 2", "2: its own file");
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ board ab-v16.94.38 (review-210: the immediate cancels never take another download's item; N2, N5, N6)

/** The client hears the end of the download within a bounded time (the model's own end: no Chrome event in these tests). */
const endedSoon = (c: CDPConnection, guid: string) => c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === guid && p.state !== "inProgress", timeoutMs: 5_000 });
/** The model's own end of a download (ownEnd): its log line, with the scope and the step, never a path. */
const ownEndLine = (h: Harness, what: string) => h.logs.find((l) => l.startsWith(`relay: a download of scope ${LOCAL} is reported as canceled: ${what}`));
const failSearch = (h: Harness) => { h.fake.op = ({ op, args }) => (op === "downloads.search" && args[0]?.startedAfter !== undefined ? { error: "Invalid query." } : undefined); };
const noListSearch = (h: Harness) => { h.fake.op = ({ op, args }) => (op === "downloads.search" && args[0]?.startedAfter !== undefined ? { items: [] } : undefined); };
/** The item of a download of a tab with no client (only its item reaches the model): Chrome's item and its downloads.onCreated. */
const untracked = (h: Harness, o: { id: number; url: string; filename: string }) => {
  h.fake.downloads.push({ id: o.id, url: o.url, finalUrl: o.url, filename: o.filename, state: "in_progress", startTime: at(0) });
  h.fake.emit("downloads.onCreated", { item: { id: o.id, url: o.url, finalUrl: o.url, state: "in_progress", danger: "safe" } });
};

test("ab-v16.94.38: the deny behavior cancels the tied item only when it is the download's own: in a tie race (a tab with no client, another scope's download) and when the search fails the model cancels no item, and the client hears canceled at once", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const c = await r.connect(LOCAL);
    const tab = await tabOf(h, c);
    await c.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
    const model = h.relay.model as any;
    const running = { state: "in_progress" };
    const ev = (guid: string) => h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method: "Page.downloadProgress", params: { guid, totalBytes: 12, receivedBytes: 0, state: "canceled" } });
    // 1. A plain download: its tied item (its own) is canceled, as before, and the client hears the end at Chrome's event.
    const d1 = download(h, tab, { guid: "dn1", id: 200, url: "https://a.example/dn1.bin", filename: join(downloads, "dn1.bin"), item: running });
    d1.begin(); d1.created();
    await until(() => cancels(h).includes(200), "the cancel of the download's own item");
    assert.ok(model.downloads.has("dn1"), "1: no own end: Chrome's canceled event ends it");
    let done = ended(c, "dn1");
    ev("dn1");
    assert.equal((await done).state, "canceled");
    // 2. The tie race: the item of a tab with no client (same final URL) comes first and ties the download; its own item
    // is in its time and no download holds it, so the tied item may be the other one's: no item is canceled.
    const u2 = "https://a.example/dn2.bin";
    const d2 = download(h, tab, { guid: "dn2", id: 202, url: u2, filename: join(downloads, "dn2.bin"), item: running });
    d2.begin();
    done = endedSoon(c, "dn2");
    untracked(h, { id: 201, url: u2, filename: join(downloads, "dn2 (1).bin") });
    d2.created();
    await until(() => cancels(h).length > 1 || !model.downloads.has("dn2"), "2: the deny's cancel or its refusal");
    assert.deepEqual(cancels(h), [200], "2: never the other download's item 201, and not the item 202 either");
    assert.equal((await done).state, "canceled", "2: the client hears canceled at once");
    assert.equal(model.downloads.has("dn2"), false, "2: the download left the model");
    assert.ok(ownEndLine(h, "the deny behavior cancels no item (another item of its URL)"), h.logs.join("\n"));
    // 3. Another scope's download of the same URL, whose item comes first: the swap. The deny download holds the remote
    // download's item, and its own item is the remote download's: no item is canceled.
    const remote = await r.connect(REMOTE);
    const rt = await tabOf(h, remote);
    const u3 = "https://a.example/dn3.bin";
    const d3 = download(h, tab, { guid: "dn3", id: 203, url: u3, filename: join(downloads, "dn3.bin"), item: running });
    const r3 = download(h, rt, { guid: "rn3", id: 204, url: u3, filename: join(downloads, "dn3 (1).bin"), item: running });
    d3.begin(); r3.begin();
    done = endedSoon(c, "dn3");
    r3.created(); d3.created();
    assert.equal((await done).state, "canceled", "3: the client hears canceled at once");
    assert.deepEqual(cancels(h), [200], "3: never the remote download's item 204");
    // 4. A failed search: no item, and the client hears canceled.
    failSearch(h);
    const d4 = download(h, tab, { guid: "dn4", id: 205, url: "https://a.example/dn4.bin", filename: join(downloads, "dn4.bin"), item: running });
    done = endedSoon(c, "dn4");
    d4.begin(); d4.created();
    assert.equal((await done).state, "canceled", "4: the client hears canceled at once");
    assert.deepEqual(cancels(h), [200], "4: no item");
    assert.ok(ownEndLine(h, "the deny behavior cancels no item (a search failed)"), h.logs.join("\n"));
    h.fake.op = () => undefined;
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.38: a dangerous item is canceled only when it is the download's own: in a tie race (a tab with no client) and when the search fails the model cancels no item; the client hears canceled in each case", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    const model = h.relay.model as any;
    const running = { state: "in_progress" };
    const dangerous = (id: number) => h.fake.emit("downloads.onChanged", { delta: { id, danger: { previous: "safe", current: "file" } } });
    // 1. Its own item is dangerous: it is canceled, and the client hears canceled, as before.
    const d1 = download(h, tab, { guid: "dg1", id: 210, url: "https://a.example/dg1.exe", filename: join(downloads, "dg1.exe"), item: running });
    d1.begin(); d1.created();
    await until(() => model.downloads.get("dg1")?.item, "the tie");
    let done = endedSoon(c, "dg1");
    dangerous(210);
    assert.equal((await done).state, "canceled");
    assert.deepEqual(cancels(h), [210], "1: the download's own item");
    // 2. The tie race: the item of a tab with no client comes first and ties the download, and Chrome marks it dangerous.
    // That download waits for its person: the model cancels no item.
    const u2 = "https://a.example/dg2.exe";
    const d2 = download(h, tab, { guid: "dg2", id: 212, url: u2, filename: join(downloads, "dg2.exe"), item: running });
    d2.begin();
    untracked(h, { id: 211, url: u2, filename: join(downloads, "dg2 (1).exe") });
    d2.created();
    assert.equal(await until(() => model.downloads.get("dg2")?.item, "the tie"), 211, "2: the race: the tie took the other item");
    done = endedSoon(c, "dg2");
    dangerous(211);
    assert.equal((await done).state, "canceled", "2: the client hears canceled");
    assert.deepEqual(cancels(h), [210], "2: never the other download's item 211");
    assert.equal(model.downloads.has("dg2"), false);
    assert.ok(ownEndLine(h, "the cancel of a dangerous file cancels no item (another item of its URL)"), h.logs.join("\n"));
    // 3. A failed search: no item, and the client hears canceled.
    const d3 = download(h, tab, { guid: "dg3", id: 213, url: "https://a.example/dg3.exe", filename: join(downloads, "dg3.exe"), item: running });
    d3.begin(); d3.created();
    await until(() => model.downloads.get("dg3")?.item, "the tie");
    failSearch(h);
    done = endedSoon(c, "dg3");
    dangerous(213);
    assert.equal((await done).state, "canceled", "3: the client hears canceled");
    assert.deepEqual(cancels(h), [210], "3: no item");
    h.fake.op = () => undefined;
    assert.equal(existsSync(join(folder, "dg2")), false);
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.38, N5 and N6: when Browser.cancelDownload cancels no item (a tie race, no single item of its own, a search that gives no list, a failed search) the client hears canceled at once; with a cancel it hears Chrome's end, as before", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab } = await localClient(r);
    const model = h.relay.model as any;
    const running = { state: "in_progress" };
    // 1. The tie race (a tab with no client): the tied item may be the other one's, so no item; a stream that never ends
    // does not leave the client waiting.
    const u1 = "https://a.example/k1.bin";
    const k1 = download(h, tab, { guid: "k1", id: 221, url: u1, filename: join(downloads, "k1.bin"), item: running });
    k1.begin();
    untracked(h, { id: 220, url: u1, filename: join(downloads, "k1 (1).bin") });
    k1.created();
    assert.equal(await until(() => model.downloads.get("k1")?.item, "the tie"), 220);
    let done = endedSoon(c, "k1");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "k1" }), {}, "1: CDP's answer");
    assert.equal((await done).state, "canceled", "1: the client hears canceled at once");
    assert.equal(model.downloads.has("k1"), false, "1: the download left the model");
    assert.ok(ownEndLine(h, "Browser.cancelDownload cancels no item (another item of its URL)"), h.logs.join("\n"));
    // 2. No tied item, and two items of its final URL in its time: no item of its own.
    const u2 = "https://a.example/k2.bin";
    const k2 = download(h, tab, { guid: "k2", id: 222, url: u2, filename: join(downloads, "k2.bin"), item: running });
    k2.begin();
    h.fake.downloads.push({ id: 223, url: u2, finalUrl: u2, filename: join(downloads, "k2 (1).bin"), state: "in_progress", startTime: at(0) });
    done = endedSoon(c, "k2");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "k2" }), {});
    assert.equal((await done).state, "canceled", "2: the client hears canceled at once");
    assert.ok(ownEndLine(h, "Browser.cancelDownload cancels no item (no item of its own)"), h.logs.join("\n"));
    // 3. N6: the search by the start gives no list: the tied item is not canceled.
    const k3 = download(h, tab, { guid: "k3", id: 224, url: "https://a.example/k3.bin", filename: join(downloads, "k3.bin"), item: running });
    k3.begin(); k3.created();
    await until(() => model.downloads.get("k3")?.item, "the tie");
    noListSearch(h);
    done = endedSoon(c, "k3");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "k3" }), {});
    assert.equal((await done).state, "canceled", "3: the client hears canceled at once");
    assert.ok(ownEndLine(h, "Browser.cancelDownload cancels no item (the search gave no list)"), h.logs.join("\n"));
    // 4. N6: the search fails: the tied item is not canceled.
    h.fake.op = () => undefined;
    const k4 = download(h, tab, { guid: "k4", id: 225, url: "https://a.example/k4.bin", filename: join(downloads, "k4.bin"), item: running });
    k4.begin(); k4.created();
    await until(() => model.downloads.get("k4")?.item, "the tie");
    failSearch(h);
    done = endedSoon(c, "k4");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "k4" }), {});
    assert.equal((await done).state, "canceled", "4: the client hears canceled at once");
    assert.ok(ownEndLine(h, "Browser.cancelDownload cancels no item (a search failed)"), h.logs.join("\n"));
    h.fake.op = () => undefined;
    assert.deepEqual(cancels(h), [], "1-4: no item at all");
    // 5. A plain tied download: its item is canceled, and the client hears Chrome's end (no own end of the model).
    const k5 = download(h, tab, { guid: "k5", id: 226, url: "https://a.example/k5.bin", filename: join(downloads, "k5.bin"), item: running });
    k5.begin(); k5.created();
    await until(() => model.downloads.get("k5")?.item, "the tie");
    assert.deepEqual(await c.send("Browser.cancelDownload", { guid: "k5" }), {});
    assert.deepEqual(cancels(h), [226], "5: the tied item");
    assert.ok(model.downloads.has("k5"), "5: Chrome's canceled event ends it");
    done = ended(c, "k5");
    h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method: "Page.downloadProgress", params: { guid: "k5", totalBytes: 12, receivedBytes: 3, state: "canceled" } });
    assert.equal((await done).state, "canceled");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.38, N2: a download whose tab closes, whose tab Chrome detaches or whose connection ends while it runs leaves the model (its item's record stays 10 s, and endedItems stays bounded), and its client hears canceled; a download that Chrome reported complete ends as before", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, tab, folder } = await localClient(r);
    const model = h.relay.model as any;
    (h.relay.model as any).downloadWaitMs = 400;
    const running = { state: "in_progress" };
    // 1. The tab closes (tabs.onRemoved): Chrome sends no later event of the download to the model.
    const t1 = download(h, tab, { guid: "t1", id: 230, url: "https://a.example/t1.bin", filename: join(downloads, "t1.bin"), item: running });
    t1.begin(); t1.created();
    await until(() => model.downloads.get("t1")?.item, "the tie");
    let done = endedSoon(c, "t1");
    h.fake.tabs.delete(tab); h.fake.attached.delete(tab);
    h.fake.emit("tabs.onRemoved", { tabId: tab, removeInfo: { windowId: 1, isWindowClosing: false } });
    assert.equal((await done).state, "canceled", "1: the client hears canceled");
    assert.equal(model.downloads.has("t1"), false, "1: the download left the model");
    assert.equal(model.endedItems.get(230)?.scope, LOCAL, "1: its item's record stays (10 s after the end)");
    assert.ok(ownEndLine(h, "its tab closed or carries no debugger"), h.logs.join("\n"));
    // 2. Chrome detaches the tab (debugger.onDetach).
    const tab2 = await tabOf(h, c);
    const t2 = download(h, tab2, { guid: "t2", id: 231, url: "https://a.example/t2.bin", filename: join(downloads, "t2.bin"), item: running });
    t2.begin(); t2.created();
    await until(() => model.downloads.get("t2")?.item, "the tie");
    done = endedSoon(c, "t2");
    h.fake.attached.delete(tab2);
    h.fake.emit("debugger.onDetach", { source: { tabId: tab2 }, reason: "canceled_by_user" });
    assert.equal((await done).state, "canceled", "2: the client hears canceled");
    assert.equal(model.downloads.has("t2"), false, "2: the download left the model");
    // 3. The connection ends.
    const c3 = await r.connect(LOCAL);
    const tab3 = await tabOf(h, c3);
    const t3 = download(h, tab3, { guid: "t3", id: 232, url: "https://a.example/t3.bin", filename: join(downloads, "t3.bin"), item: running });
    t3.begin(); t3.created();
    await until(() => model.downloads.get("t3")?.item, "the tie");
    await c3.close();
    await until(() => !model.downloads.has("t3"), "3: the download leaves the model at its connection's end");
    // 4. Chrome reported the download complete before its tab closed: the model's handling ends it, as before.
    const tab4 = await tabOf(h, c);
    const own4 = join(downloads, "t4.bin");
    writeFileSync(own4, "t 4");
    const t4 = download(h, tab4, { guid: "t4", id: 233, url: "https://a.example/t4.bin", filename: own4 });
    t4.begin(); t4.created();
    await until(() => model.downloads.get("t4")?.item, "the tie");
    done = ended(c, "t4");
    t4.done();
    h.fake.tabs.delete(tab4); h.fake.attached.delete(tab4);
    h.fake.emit("tabs.onRemoved", { tabId: tab4, removeInfo: { windowId: 1, isWindowClosing: false } });
    assert.equal((await done).state, "completed", "4: the client hears completed");
    assert.equal(readFileSync(join(folder, "t4"), "utf8"), "t 4", "4: its file");
    // 5. No download of an earlier time stays in the model, so a record older than 10 s goes at the next end; the
    // recent records stay.
    assert.equal(model.downloads.size, 0, "5: no download stays in the model");
    model.endedItems.set(299, { scope: LOCAL, at: Date.now() - DOWNLOAD_ITEM_SLACK_MS - 1_000 });
    const tab5 = await tabOf(h, c);
    const own5 = join(downloads, "t5.bin");
    writeFileSync(own5, "t 5");
    const t5 = download(h, tab5, { guid: "t5", id: 234, url: "https://a.example/t5.bin", filename: own5 });
    done = ended(c, "t5");
    t5.begin(); t5.created(); t5.done();
    assert.equal((await done).state, "completed");
    assert.equal(model.endedItems.has(299), false, "5: the old record goes");
    for (const id of [230, 231, 232, 233, 234]) assert.ok(model.endedItems.has(id), `5: the record of item ${id} stays`);
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ board ab-v16.94.38 fix round (review-211 B1: the model's own end keeps the cancel of the download's own item)

/** Hold each answer of downloads.search by the start until `open()`: a check (foreignItem) in flight. */
function holdSearch(h: Harness): { open(): void; asked(): number } {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  let n = 0;
  h.fake.op = async ({ op, args }) => { if (op === "downloads.search" && args[0]?.startedAfter !== undefined) { n++; await gate; } return undefined; };
  return { open, asked: () => n };
}
/** The tab closes (tabs.onRemoved, as the receiver sends it): the model's own end of its running downloads. */
const closeTab = (h: Harness, tab: number) => {
  h.fake.tabs.delete(tab); h.fake.attached.delete(tab);
  h.fake.emit("tabs.onRemoved", { tabId: tab, removeInfo: { windowId: 1, isWindowClosing: false } });
};
const markDangerous = (h: Harness, id: number) => h.fake.emit("downloads.onChanged", { delta: { id, danger: { previous: "safe", current: "file" } } });

test("ab-v16.94.38 fix round, review-211 B1: after the model's own end (its tab closed) Chrome's danger mark of the download's own item still cancels that item, also when the tab closes during the check; an item with a witness stays, an item that Chrome ended leaves the list, and the client hears nothing more", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c } = await localClient(r);
    const model = h.relay.model as any;
    const running = { state: "in_progress" };
    const heard = new Map<string, number>();
    c.on("Browser.downloadProgress", (p: any) => { if (p.state === "canceled") heard.set(p.guid, (heard.get(p.guid) ?? 0) + 1); });
    /** A download in a tab of its own, tied to its own item, whose tab then closes: the client hears canceled. */
    const endedOwn = async (guid: string, id: number, url: string, before?: () => void) => {
      const tab = await tabOf(h, c);
      const d = download(h, tab, { guid, id, url, filename: join(downloads, `${guid}.exe`), item: running });
      d.begin(); d.created();
      await until(() => model.downloads.get(guid)?.item, "the tie");
      before?.();
      const done = endedSoon(c, guid);
      closeTab(h, tab);
      assert.equal((await done).state, "canceled", `${guid}: the client hears canceled at its tab's close`);
      return tab;
    };
    // 1. A witness: the item of a tab with no client of the same final URL is in the download's time, so its own item may
    // be that one's: Chrome's danger mark cancels nothing.
    const u1 = "https://a.example/b1.exe";
    await endedOwn("b1", 251, u1, () => untracked(h, { id: 250, url: u1, filename: join(downloads, "b1 (1).exe") }));
    // 2. No witness: its own item, marked dangerous after the tab closed, is canceled (case 1 of the review).
    await endedOwn("b2", 252, "https://a.example/b2.exe");
    markDangerous(h, 251);
    markDangerous(h, 252);
    await until(() => cancels(h).includes(252), "2: the cancel of the download's own dangerous item");
    assert.deepEqual(cancels(h), [252], "1: never the item 251 (a witness), nor the other tab's item 250");
    // 3. The race (case 2 of the review): the danger mark comes, and the tab closes while its check runs. With no witness,
    // the cancel still goes.
    const tab3 = await tabOf(h, c);
    const b3 = download(h, tab3, { guid: "b3", id: 253, url: "https://a.example/b3.exe", filename: join(downloads, "b3.exe"), item: running });
    b3.begin(); b3.created();
    await until(() => model.downloads.get("b3")?.item, "the tie");
    const hold = holdSearch(h);
    markDangerous(h, 253);
    await until(() => hold.asked() >= 1, "3: the check runs");
    const done = endedSoon(c, "b3");
    closeTab(h, tab3);
    assert.equal((await done).state, "canceled", "3: the client hears canceled at its tab's close");
    hold.open();
    await until(() => cancels(h).includes(253), "3: the cancel goes after the check");
    h.fake.op = () => undefined;
    // 4. Chrome ends the item (complete, or interrupted: also a canceled item): it leaves the list.
    await endedOwn("b4", 254, "https://a.example/b4.exe");
    assert.ok(model.endedTies.has(254), "4: the list keeps the item");
    h.fake.emit("downloads.onChanged", { delta: { id: 254, state: { previous: "in_progress", current: "complete" } } });
    await until(() => !model.endedTies.has(254), "4: the item leaves the list");
    // The client heard one end of each download, and nothing more at the cancels.
    await c.send("Browser.getVersion");
    assert.deepEqual([...heard], [["b1", 1], ["b2", 1], ["b3", 1], ["b4", 1]]);
    assert.ok(!model.endedTies.has(252) && !model.endedTies.has(253), "a canceled item leaves the list");
    noPath(h.logs, dir);
  });
});

test("ab-v16.94.38 fix round, review-211 B1 and N3: the deny behavior's cancel still goes when the tab closes during its check; a download that only the connection's end takes out of the model (close) keeps its cancel; the list is bounded in size and age", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const model = h.relay.model as any;
    const running = { state: "in_progress" };
    // 1. Deny: the tab closes while the deny behavior's check runs; with no witness its own item is canceled.
    const cd = await r.connect(LOCAL);
    const tab1 = await tabOf(h, cd);
    await cd.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
    const hold = holdSearch(h);
    const d1 = download(h, tab1, { guid: "e1", id: 260, url: "https://a.example/e1.bin", filename: join(downloads, "e1.bin"), item: running });
    d1.begin(); d1.created();
    await until(() => hold.asked() >= 1, "1: the deny behavior's check runs");
    let done = endedSoon(cd, "e1");
    closeTab(h, tab1);
    assert.equal((await done).state, "canceled", "1: the client hears canceled at its tab's close");
    hold.open();
    await until(() => cancels(h).includes(260), "1: the deny behavior's cancel goes after the check");
    h.fake.op = () => undefined;
    // 2. N3 (review-211): the connection's end (close) is the only step that takes the download out of the model. The
    // model holds its tab as not attached, so the detach of its last session ends nothing (in the normal flow detached()
    // ends it first). Its item stays in the list, and Chrome's danger mark still cancels it.
    const c2 = await r.connect(LOCAL);
    const tab2 = await tabOf(h, c2);
    const d2 = download(h, tab2, { guid: "e2", id: 261, url: "https://a.example/e2.exe", filename: join(downloads, "e2.exe"), item: running });
    d2.begin(); d2.created();
    await until(() => model.downloads.get("e2")?.item, "the tie");
    model.tabs.get(tab2).attached = false;
    await c2.close();
    await until(() => !model.downloads.has("e2"), "2: the download leaves the model at its connection's end");
    assert.ok(model.endedTies.has(261), "2: the list keeps its item");
    markDangerous(h, 261);
    await until(() => cancels(h).includes(261), "2: the cancel of its own dangerous item");
    // 3. The bound: an entry older than the age goes, and the oldest entries go above the size.
    const { c } = await localClient(r);
    model.endedTiesMax = 3;
    model.endedTies.set(9001, { guid: "old", d: { item: 9001 }, at: Date.now() - model.endedTiesMs - 1_000 });
    for (const [i, id] of [270, 271, 272, 273].entries()) {
      const tab = await tabOf(h, c);
      const d = download(h, tab, { guid: `e3${i}`, id, url: `https://a.example/e3${i}.bin`, filename: join(downloads, `e3${i}.bin`), item: running });
      d.begin(); d.created();
      await until(() => model.downloads.get(`e3${i}`)?.item, "the tie");
      done = endedSoon(c, `e3${i}`);
      closeTab(h, tab);
      await done;
    }
    assert.deepEqual([...model.endedTies.keys()], [271, 272, 273], "3: the old entry and the oldest entry above the size went");
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ a remote connection's download after its tab's events stop, and after the model's own end

/** A remote client with a folder (the job's connection: tabs.ts), and Chrome's item of a download as the fake receiver changes it. */
async function remoteClient(r: Rig): Promise<{ c: CDPConnection; folder: string }> {
  const c = await r.connect(REMOTE);
  const folder = join(r.dir, "mcp-remote", "box1", "web-9");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  await c.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true });
  return { c, folder };
}
/** Chrome ends its item: the state in the search, and downloads.onChanged. */
const itemEnds = (h: Harness, id: number, state: "complete" | "interrupted") => {
  h.fake.downloads.find((x) => x.id === id).state = state;
  h.fake.emit("downloads.onChanged", { delta: { id, state: { previous: "in_progress", current: state } } });
};
const remoteOwnEnd = (h: Harness, what: string) => h.logs.find((l) => l.startsWith(`relay: a download of scope ${REMOTE} is reported as canceled: ${what}`));

test("a remote connection's download whose tab closes or carries no debugger stays in the model while the connection stays (Chrome ends a new tab whose first navigation is a download): its tied item's complete state gives the client completed, its file and no Chrome copy; its interrupted state canceled; with no tied item the copy's search takes the complete item within the wait (the removal never does), else the model's own end, which cancels no item: the item that the copy's search finds can be the operator's download of the URL", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c, folder } = await remoteClient(r);
    const model = h.relay.model as any;
    model.downloadWaitMs = 600;
    model.keptDownloadMs = 600;
    const running = () => ({ state: "in_progress" });
    // 1. The tab closes, then Chrome completes the tied item.
    const tab1 = await tabOf(h, c), own1 = join(downloads, "p1.pdf");
    writeFileSync(own1, "p 1");
    const p1 = download(h, tab1, { guid: "p1", id: 300, url: "https://a.example/p1.pdf", filename: own1, item: running() });
    p1.begin(); p1.created();
    await until(() => model.downloads.get("p1")?.item, "the tie");
    let done = endedSoon(c, "p1");
    closeTab(h, tab1);
    await until(() => model.downloads.get("p1")?.byItem, "1: the download stays after its tab's close");
    itemEnds(h, 300, "complete");
    assert.equal((await done).state, "completed", "1: the client hears completed");
    assert.equal(readFileSync(join(folder, "p1"), "utf8"), "p 1", "1: its file");
    assert.equal(existsSync(own1), false, "1: Chrome's copy is gone");
    assert.ok(h.logs.includes(removedLine(REMOTE)), h.logs.join("\n"));
    // 2. Chrome detaches the tab, then the tied item is interrupted.
    const tab2 = await tabOf(h, c), own2 = join(downloads, "p2.pdf");
    const p2 = download(h, tab2, { guid: "p2", id: 301, url: "https://a.example/p2.pdf", filename: own2, item: running() });
    p2.begin(); p2.created();
    await until(() => model.downloads.get("p2")?.item, "the tie");
    done = endedSoon(c, "p2");
    h.fake.attached.delete(tab2);
    h.fake.emit("debugger.onDetach", { source: { tabId: tab2 }, reason: "target_closed" });
    await until(() => model.downloads.get("p2")?.byItem, "2: the download stays after the detach");
    itemEnds(h, 301, "interrupted");
    assert.equal((await done).state, "canceled", "2: the client hears canceled");
    assert.equal(model.downloads.has("p2"), false);
    // 3. No tied item (no downloads.onCreated): the copy's search takes the item once Chrome completes it; Chrome's copy stays.
    const tab3 = await tabOf(h, c), own3 = join(downloads, "p3.pdf");
    writeFileSync(own3, "p 3");
    const p3 = download(h, tab3, { guid: "p3", id: 302, url: "https://a.example/p3.pdf", filename: own3, item: running() });
    p3.begin();
    done = endedSoon(c, "p3");
    closeTab(h, tab3);
    await new Promise((res) => setTimeout(res, 200));
    h.fake.downloads.find((x) => x.id === 302).state = "complete";
    assert.equal((await done).state, "completed", "3: the client hears completed");
    assert.equal(readFileSync(join(folder, "p3"), "utf8"), "p 3", "3: its file");
    assert.ok(existsSync(own3), "3: the removal never takes an item that the search found");
    assert.ok(h.logs.includes(keptLine(REMOTE, CHROME_COPY.noItem)), h.logs.join("\n"));
    // 4. No tied item, and no complete item within the wait.
    const tab4 = await tabOf(h, c);
    const p4 = download(h, tab4, { guid: "p4", id: 303, url: "https://a.example/p4.pdf", filename: join(downloads, "p4.pdf"), item: running() });
    p4.begin();
    done = endedSoon(c, "p4");
    const t4 = Date.now();
    closeTab(h, tab4);
    assert.equal((await done).state, "canceled", "4: the client hears canceled");
    assert.ok(Date.now() - t4 >= 500, "4: after the wait");
    assert.ok(h.logs.includes(`relay: a download of scope ${REMOTE} is reported as canceled: its tab closed, and it did not end within the download wait; the model cancels no item (no tied item), and Chrome's download runs on`), h.logs.join("\n"));
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(!cancels(h).includes(303), "4: no cancel of the item that the copy's search finds");
    assert.equal(model.downloads.size, 0);
    noPath(h.logs, dir);
  });
});

test("the bounds of a remote connection's download whose tab closed: Chrome's bytesReceived reaches the client as progress (the client's own limit cuts it below the model's size bound); at the download wait a stream ends with no cancel of the client, the model cancels its tied item, no copy stays, and endedItems prunes; the connection's end takes such a download out of the model, and Chrome's copy still goes at its item's complete state", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const { c } = await remoteClient(r);
    const model = h.relay.model as any;
    model.keptDownloadMs = 800;
    const running = () => ({ state: "in_progress", bytesReceived: 0, totalBytes: 0 });
    const tab1 = await tabOf(h, c);
    const s1 = download(h, tab1, { guid: "s1", id: 320, url: "https://a.example/s1.bin", filename: "", item: running() });
    s1.begin(); s1.created();
    await until(() => model.downloads.get("s1")?.item, "the tie");
    const progress = c.waitForEvent("Browser.downloadProgress", { predicate: (p: any) => p.guid === "s1" && p.receivedBytes === 7_000_000, timeoutMs: 5_000 });
    const done = endedSoon(c, "s1");
    model.endedItems.set(399, { scope: REMOTE, at: Date.now() - DOWNLOAD_ITEM_SLACK_MS - 1_000 });
    closeTab(h, tab1);
    h.fake.downloads.find((x) => x.id === 320).bytesReceived = 7_000_000;
    assert.deepEqual(await progress, { guid: "s1", totalBytes: 0, receivedBytes: 7_000_000, state: "inProgress" }, "1: the client hears the bytes of Chrome's item");
    assert.ok(model.endedItems.has(399), "1: while the download runs, an old record stays");
    const t1 = Date.now();
    assert.equal((await done).state, "canceled", "1: the client hears canceled at the download wait");
    assert.ok(Date.now() - t1 < 1_500);
    assert.ok(remoteOwnEnd(h, "its tab closed, and it did not end within the download wait"), h.logs.join("\n"));
    await until(() => cancels(h).includes(320), "1: the model cancels the tied item");
    assert.equal(model.downloads.has("s1"), false);
    assert.equal(model.endedItems.has(399), false, "1: endedItems prunes at the download's end");
    itemEnds(h, 320, "interrupted");
    await until(() => !model.endedTies.has(320), "1: Chrome's end of the item takes it out of the list");
    assert.equal(readdirSync(downloads).length, 0, "1: no copy of Chrome's");
    const c2 = await r.connect(REMOTE);
    const tab2 = await tabOf(h, c2), own2 = join(downloads, "s2.bin");
    writeFileSync(own2, "s 2");
    const s2 = download(h, tab2, { guid: "s2", id: 321, url: "https://a.example/s2.bin", filename: own2, item: running() });
    s2.begin(); s2.created();
    await until(() => model.downloads.get("s2")?.item, "the tie");
    closeTab(h, tab2);
    await until(() => model.downloads.get("s2")?.byItem, "2: the download stays after its tab's close");
    await c2.close();
    await until(() => !model.downloads.has("s2"), "2: the connection's end takes it out of the model");
    assert.ok(model.endedTies.has(321), "2: its item stays in the list");
    itemEnds(h, 321, "complete");
    await until(() => !existsSync(own2), "2: Chrome's copy goes at the item's complete state");
    noPath(h.logs, dir);
  });
});

test("a remote connection's download that left the model before Chrome completed its tied item loses Chrome's copy at the item's complete state: after a cancel that cancels no item, after the connection's end, and at that end when Chrome completed the item before it; a local connection's copy stays, as before", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const model = h.relay.model as any;
    const running = () => ({ state: "in_progress" });
    // 1. Browser.cancelDownload cancels no item (a failed search): the client hears canceled; Chrome then completes the item.
    const { c } = await remoteClient(r);
    const tab1 = await tabOf(h, c), own1 = join(downloads, "q1.bin");
    writeFileSync(own1, "q 1");
    const q1 = download(h, tab1, { guid: "q1", id: 310, url: "https://a.example/q1.bin", filename: own1, item: running() });
    q1.begin(); q1.created();
    await until(() => model.downloads.get("q1")?.item, "the tie");
    const done = endedSoon(c, "q1");
    failSearch(h);
    await c.send("Browser.cancelDownload", { guid: "q1" });
    assert.equal((await done).state, "canceled", "1: the client hears canceled");
    assert.ok(remoteOwnEnd(h, "Browser.cancelDownload cancels no item"), h.logs.join("\n"));
    h.fake.op = () => undefined;
    assert.ok(existsSync(own1), "1: no removal before Chrome completes the item");
    itemEnds(h, 310, "complete");
    await until(() => !existsSync(own1), "1: Chrome's copy goes at the item's complete state");
    // 2. The connection ends while the download runs; Chrome then completes the item.
    const c2 = await r.connect(REMOTE);
    const tab2 = await tabOf(h, c2), own2 = join(downloads, "q2.bin");
    writeFileSync(own2, "q 2");
    const q2 = download(h, tab2, { guid: "q2", id: 311, url: "https://a.example/q2.bin", filename: own2, item: running() });
    q2.begin(); q2.created();
    await until(() => model.downloads.get("q2")?.item, "the tie");
    await c2.close();
    await until(() => !model.downloads.has("q2"), "2: the download leaves the model at its connection's end");
    itemEnds(h, 311, "complete");
    await until(() => !existsSync(own2), "2: Chrome's copy goes at the item's complete state");
    // 3. Chrome completed the item (downloads.onChanged) before the connection's end, and no Page.downloadProgress came.
    const c3 = await r.connect(REMOTE);
    const tab3 = await tabOf(h, c3), own3 = join(downloads, "q3.bin");
    writeFileSync(own3, "q 3");
    const q3 = download(h, tab3, { guid: "q3", id: 312, url: "https://a.example/q3.bin", filename: own3, item: running() });
    q3.begin(); q3.created();
    await until(() => model.downloads.get("q3")?.item, "the tie");
    itemEnds(h, 312, "complete");
    await until(() => model.downloads.get("q3")?.itemEnd === "complete", "3: the download notes its item's end");
    assert.ok(existsSync(own3));
    await c3.close();
    await until(() => !existsSync(own3), "3: Chrome's copy goes at the connection's end");
    assert.equal(model.endedTies.has(312), false, "3: an ended item does not enter the list");
    assert.equal(h.logs.filter((l) => l === removedLine(REMOTE)).length, 3, h.logs.join("\n"));
    // 4. A local connection: its tab closes (the model's own end at once), and Chrome then completes the item: the copy stays.
    const { c: cl, tab: tab4 } = await localClient(r);
    const own4 = join(downloads, "q4.bin");
    writeFileSync(own4, "q 4");
    const q4 = download(h, tab4, { guid: "q4", id: 313, url: "https://a.example/q4.bin", filename: own4, item: running() });
    q4.begin(); q4.created();
    await until(() => model.downloads.get("q4")?.item, "the tie");
    const done4 = endedSoon(cl, "q4");
    closeTab(h, tab4);
    assert.equal((await done4).state, "canceled", "4: the local client hears canceled at once, as before");
    itemEnds(h, 313, "complete");
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(existsSync(own4), "4: a local download's copy stays");
    assert.ok(!h.logs.some((l) => l.includes(`of scope ${LOCAL} is`) && l.includes("Chrome's copy")), h.logs.join("\n"));
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ a remote connection's end, and the bounds of a remote admission's download

const runsOnLine = (scope: string, why: string) => `relay: Chrome's download of scope ${scope} runs on: its connection ended, and the model cancels no item (${why})`;

test("a remote connection's end cancels the tied item of each of its running downloads (in its tab, and kept after its tab's close) and no other item: with no tied item, or with another item of its final URL in its time (the operator's download), Chrome's download runs on with one line; an item that Chrome completed is not cancelled; a local connection's end cancels nothing", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const model = h.relay.model as any;
    const running = () => ({ state: "in_progress" });
    const c1 = (await remoteClient(r)).c;
    const tab1 = await tabOf(h, c1), tab2 = await tabOf(h, c1);
    const inTab = download(h, tab1, { guid: "x1", id: 400, url: "https://a.example/x1.bin", filename: "", item: running() });
    inTab.begin(); inTab.created();
    const kept = download(h, tab2, { guid: "x2", id: 401, url: "https://a.example/x2.bin", filename: "", item: running() });
    kept.begin(); kept.created();
    await until(() => model.downloads.get("x1")?.item && model.downloads.get("x2")?.item, "the ties");
    closeTab(h, tab2);
    await until(() => model.downloads.get("x2")?.byItem, "the download stays after its tab's close");
    await c1.close();
    await until(() => cancels(h).includes(400) && cancels(h).includes(401), "the connection's end cancels both tied items");
    assert.equal(model.downloads.size, 0);
    const c2 = (await remoteClient(r)).c;
    const tab3 = await tabOf(h, c2);
    const untied = download(h, tab3, { guid: "x3", id: 402, url: "https://a.example/x3.bin", filename: "", item: running() });
    untied.begin();
    const witnessed = download(h, tab3, { guid: "x4", id: 403, url: "https://a.example/x4.bin", filename: "", item: running() });
    witnessed.begin(); witnessed.created();
    h.fake.downloads.push({ id: 499, url: "https://a.example/x4.bin", finalUrl: "https://a.example/x4.bin", filename: "", state: "in_progress", startTime: new Date().toISOString() });
    const complete = download(h, tab3, { guid: "x5", id: 404, url: "https://a.example/x5.bin", filename: "", item: running() });
    complete.begin(); complete.created();
    await until(() => model.downloads.get("x4")?.item && model.downloads.get("x5")?.item, "the ties");
    itemEnds(h, 404, "complete");
    await until(() => model.downloads.get("x5")?.itemEnd === "complete", "Chrome reported the item complete");
    await c2.close();
    await until(() => h.logs.includes(runsOnLine(REMOTE, "no tied item")) && h.logs.includes(runsOnLine(REMOTE, "another item of its URL")), h.logs.join("\n"));
    await new Promise((res) => setTimeout(res, 200));
    assert.deepEqual(h.logs.filter((l) => l.includes("runs on")).sort(), [runsOnLine(REMOTE, "another item of its URL"), runsOnLine(REMOTE, "no tied item")], "one line for each download that keeps running");
    assert.ok(!h.logs.some((l) => l.startsWith(`relay: a download of scope ${REMOTE} is reported as canceled`)), `the connection's end writes no other line:\n${h.logs.join("\n")}`);
    for (const id of [402, 403, 404, 499]) assert.ok(!cancels(h).includes(id), `item ${id} is not cancelled: ${cancels(h).join(" ")}`);
    const { c: c3, tab: tab4 } = await localClient(r);
    const local = download(h, tab4, { guid: "x6", id: 405, url: "https://a.example/x6.bin", filename: "", item: running() });
    local.begin(); local.created();
    await until(() => model.downloads.get("x6")?.item, "the tie");
    await c3.close();
    await until(() => !model.downloads.has("x6"), "the local download leaves the model");
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(!cancels(h).includes(405), "a local connection's end cancels nothing");
    assert.ok(!h.logs.some((l) => l.includes(`scope ${LOCAL} runs on`)), h.logs.join("\n"));
    assert.equal(readdirSync(downloads).length, 0);
    noPath(h.logs, dir);
  });
});

test("a remote admission's download that runs past the time bound or the size bound ends while its connection lives: the client hears canceled and the model cancels its tied item, with one line (the scope and the bound); the size from its tab's progress and from Chrome's item after its tab's close; with no tied item no item is cancelled and the line says that Chrome's download runs on; a local download has no bound", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const model = h.relay.model as any;
    const running = () => ({ state: "in_progress", bytesReceived: 0, totalBytes: 0 });
    const progress = (tab: number, guid: string, receivedBytes: number) =>
      h.fake.emit("debugger.onEvent", { source: { tabId: tab }, method: "Page.downloadProgress", params: { guid, totalBytes: 0, receivedBytes, state: "inProgress" } });
    const boundLine = (bound: string) => `relay: a download of scope ${REMOTE} is reported as canceled: it ran past the ${bound} bound`;
    const { c } = await remoteClient(r);
    model.remoteDownloadMaxMs = 300;
    const tab1 = await tabOf(h, c);
    const slow = download(h, tab1, { guid: "b1", id: 500, url: "https://a.example/b1.bin", filename: "", item: running() });
    let done = endedSoon(c, "b1");
    const t1 = Date.now();
    slow.begin(); slow.created();
    assert.equal((await done).state, "canceled", "the time bound");
    assert.ok(Date.now() - t1 >= 250, `after the time bound: ${Date.now() - t1} ms`);
    await until(() => cancels(h).includes(500), "the cancel of its tied item");
    assert.ok(h.logs.includes(boundLine("time")), h.logs.join("\n"));
    model.remoteDownloadMaxMs = 60_000;
    model.remoteDownloadMaxBytes = 1_000;
    const tab2 = await tabOf(h, c);
    const big = download(h, tab2, { guid: "b2", id: 501, url: "https://a.example/b2.bin", filename: "", item: running() });
    big.begin(); big.created();
    await until(() => model.downloads.get("b2")?.item, "the tie");
    done = endedSoon(c, "b2");
    progress(tab2, "b2", 1_000);
    await new Promise((res) => setTimeout(res, 100));
    assert.ok(model.downloads.has("b2"), "at the size bound it runs on");
    progress(tab2, "b2", 1_001);
    assert.equal((await done).state, "canceled", "past the size bound in its tab");
    await until(() => cancels(h).includes(501), "the cancel of its tied item");
    assert.ok(h.logs.includes(boundLine("size")), h.logs.join("\n"));
    const tab3 = await tabOf(h, c);
    const kept = download(h, tab3, { guid: "b3", id: 502, url: "https://a.example/b3.bin", filename: "", item: running() });
    kept.begin(); kept.created();
    await until(() => model.downloads.get("b3")?.item, "the tie");
    done = endedSoon(c, "b3");
    closeTab(h, tab3);
    await until(() => model.downloads.get("b3")?.byItem, "the download stays after its tab's close");
    h.fake.downloads.find((x) => x.id === 502).bytesReceived = 2_000;
    assert.equal((await done).state, "canceled", "past the size bound in Chrome's item");
    await until(() => cancels(h).includes(502), "the cancel of its tied item");
    const tab4 = await tabOf(h, c);
    const untied = download(h, tab4, { guid: "b4", id: 503, url: "https://a.example/b4.bin", filename: "", item: running() });
    untied.begin();
    done = endedSoon(c, "b4");
    progress(tab4, "b4", 2_000);
    assert.equal((await done).state, "canceled", "past the size bound with no tied item");
    assert.ok(h.logs.includes(`${boundLine("size")}; the model cancels no item (no tied item), and Chrome's download runs on`), h.logs.join("\n"));
    await new Promise((res) => setTimeout(res, 100));
    assert.ok(!cancels(h).includes(503), "the item that the copy's search would find is not cancelled");
    model.remoteDownloadMaxMs = 200;
    const { tab: tab5 } = await localClient(r);
    const local = download(h, tab5, { guid: "b5", id: 504, url: "https://a.example/b5.bin", filename: "", item: running() });
    local.begin(); local.created();
    progress(tab5, "b5", 5_000);
    await new Promise((res) => setTimeout(res, 400));
    assert.ok(model.downloads.has("b5") && !cancels(h).includes(504), "a local download has no bound");
    assert.equal(h.logs.filter((l) => l.includes("bound")).length, 4, h.logs.join("\n"));
    assert.equal(readdirSync(downloads).length, 0);
    noPath(h.logs, dir);
  });
});

test("the connection's end owns a remote connection's running downloads from its first step: a size bound, a time bound and the end of the kept download's wait that come while its close detaches its tabs do nothing, so each tied item gets one cancel and no other line", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir } = r;
    const model = h.relay.model as any;
    const running = () => ({ state: "in_progress", bytesReceived: 0, totalBytes: 0 });
    const { c } = await remoteClient(r);
    model.remoteDownloadMaxBytes = 1_000;
    // Margins for a loaded box: the close starts well before the bound and the kept wait end, and the gate outlasts both.
    model.keptDownloadMs = 1_600;
    await tabOf(h, c);
    const tab1 = await tabOf(h, c), tab2 = await tabOf(h, c), tab3 = await tabOf(h, c);
    const sized = download(h, tab1, { guid: "w1", id: 600, url: "https://a.example/w1.bin", filename: "", item: running() });
    sized.begin(); sized.created();
    model.remoteDownloadMaxMs = 1_500;
    const timed = download(h, tab2, { guid: "w2", id: 601, url: "https://a.example/w2.bin", filename: "", item: running() });
    timed.begin(); timed.created();
    model.remoteDownloadMaxMs = 60_000;
    const kept = download(h, tab3, { guid: "w3", id: 602, url: "https://a.example/w3.bin", filename: "", item: running() });
    kept.begin(); kept.created();
    await until(() => [600, 601, 602].every((id) => [...model.downloads.values()].some((d: any) => d.item === id)), "the ties");
    closeTab(h, tab3);
    await until(() => model.downloads.get("w3")?.byItem, "the kept download");
    let open!: () => void, asked = false;
    const gate = new Promise<void>((res) => (open = res));
    h.fake.op = async ({ op }) => { if (op === "debugger.detach" && !asked) { asked = true; await gate; } return undefined; };
    await c.close();
    await until(() => asked, "the close detaches its first tab");
    h.fake.emit("debugger.onEvent", { source: { tabId: tab1 }, method: "Page.downloadProgress", params: { guid: "w1", totalBytes: 0, receivedBytes: 2_000, state: "inProgress" } });
    await new Promise((res) => setTimeout(res, 2_500));
    open();
    await until(() => model.downloads.size === 0, "the downloads leave at the connection's end");
    await until(() => [600, 601, 602].every((id) => cancels(h).includes(id)), "the cancel of each tied item");
    await new Promise((res) => setTimeout(res, 300));
    assert.deepEqual(cancels(h).filter((id) => id >= 600 && id <= 602).sort(), [600, 601, 602], "one cancel each");
    assert.deepEqual(h.logs.filter((l) => l.includes(`scope ${REMOTE}`) && /bound|download wait|reported as canceled|runs on/.test(l)), [], h.logs.join("\n"));
    noPath(h.logs, dir);
  });
});

test("an item that Chrome ends during the connection's end's search gets no cancel; at a bound, an item that Chrome completes during the search gets no cancel, and Chrome's copy still goes", { timeout: 30_000 }, async () => {
  await withRig(async (r) => {
    const { h, dir, downloads } = r;
    const model = h.relay.model as any;
    const running = () => ({ state: "in_progress", bytesReceived: 0, totalBytes: 0 });
    const c1 = (await remoteClient(r)).c;
    const tab1 = await tabOf(h, c1);
    const ends = download(h, tab1, { guid: "z1", id: 700, url: "https://a.example/z1.bin", filename: "", item: running() });
    ends.begin(); ends.created();
    await until(() => model.downloads.get("z1")?.item, "the tie");
    let hold = holdSearch(h);
    await c1.close();
    await until(() => hold.asked() >= 1, "the connection's end searches");
    itemEnds(h, 700, "interrupted");
    hold.open();
    await new Promise((res) => setTimeout(res, 300));
    assert.ok(!cancels(h).includes(700), "Chrome ended the item during the search: no cancel");
    h.fake.op = () => undefined;
    const { c } = await remoteClient(r);
    model.remoteDownloadMaxBytes = 1_000;
    const tab2 = await tabOf(h, c), own = join(downloads, "z2.bin");
    writeFileSync(own, "z 2");
    const done = download(h, tab2, { guid: "z2", id: 701, url: "https://a.example/z2.bin", filename: own, item: running() });
    done.begin(); done.created();
    await until(() => model.downloads.get("z2")?.item, "the tie");
    const heard = endedSoon(c, "z2");
    hold = holdSearch(h);
    h.fake.emit("debugger.onEvent", { source: { tabId: tab2 }, method: "Page.downloadProgress", params: { guid: "z2", totalBytes: 0, receivedBytes: 2_000, state: "inProgress" } });
    await until(() => hold.asked() >= 1, "the bound searches");
    itemEnds(h, 701, "complete");
    await until(() => model.downloads.get("z2")?.itemEnd === "complete", "the download notes its item's end");
    hold.open();
    assert.equal((await heard).state, "canceled", "the bound");
    await until(() => !existsSync(own), "Chrome's copy goes");
    await new Promise((res) => setTimeout(res, 200));
    assert.ok(!cancels(h).includes(701), "Chrome completed the item during the search: no cancel");
    assert.ok(h.logs.includes(removedLine(REMOTE)), h.logs.join("\n"));
    noPath(h.logs, dir);
  });
});

// ------------------------------------------------------------------ the service (service.ts)

test("ab-v16.94.7.8: the service gives the model the Chrome unit's downloads folder (UnitPaths.downloads: Downloads in Chrome's HOME in the state folder); with no unit the model has none", { timeout: 30_000 }, async (t) => {
  const w = new World();
  const dir = tempDir("ab-rdl-svc-");
  t.after(() => { rmSync(dir, { recursive: true, force: true }); w.close(); });
  const tools = new FakeTools();
  const active: UnitState = { active: "active", sub: "running", mainPid: process.pid };
  const s = await startService({
    agentDoor: join(dir, "cdp.sock"), controlDoor: join(dir, "control.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null,
    lists: { listsFolder: join(dir, "lists"), stateFolder: w.paths.state },
    unit: { paths: w.paths, owner: async () => active, tools, procs: w.procs, part: { unit: w.deps(tools), firstCheckMs: 3_600_000 } },
  });
  try {
    const d = (s.agent as any).relay.model.chromeDownloads;
    assert.ok(d instanceof ChromeDownloads, "the model has the guard");
    assert.equal(d.folder, w.paths.downloads);
    assert.equal(w.paths.downloads, join(w.paths.state, "home", "Downloads"));
  } finally { await s.stop(); }
  const s2 = await startService({ agentDoor: join(dir, "cdp2.sock"), controlDoor: join(dir, "control2.sock"), daemonCommand: join(dir, "daemon-command.json"), log: () => {}, mainPid: async () => null });
  try { assert.equal((s2.agent as any)?.relay.model.chromeDownloads ?? null, null, "no unit: no folder, no removal"); } finally { await s2.stop(); }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
