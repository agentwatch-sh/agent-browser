// type_secret over a restart (C11, type_secret, the limits): the service's file of the watched tabs, and the next
// model's first link up, which matches each entry of the file as a watch after a link loss. Two relays on the same
// state folder: the earlier one stops with no close of its tabs (its process ends), and the next one starts on the
// same receiver's tabs. The fake receiver behind each bridge. Every value here is a TEST value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPConnection } from "../src/cdp.ts";
import { MAP_TRIES, UNGUARDED_TEXT } from "../src/relay/model.ts";
import type { SecretWatch, WatchedTab, WatchFile } from "../src/relay/secret-hide.ts";
import { hideFormBytes, hideForms, typeGuardDecision } from "../src/service/signins/act-rules.ts";
import { TYPE_SECRET_TABS, TypeSecretTabs } from "../src/service/signins/watch-file.ts";
import { harness, until, type Harness } from "./fake-bridge.ts";
import { done, tempDir } from "./temp-dirs.ts";

const ORIGIN = "http://login.localhost:8080";
const VALUE = "Canary-Restart-Typed-7Kd";
const FORMS = [VALUE, encodeURIComponent(VALUE), JSON.stringify(VALUE).slice(1, -1), Buffer.from(VALUE).toString("base64").replace(/=+$/, ""), Buffer.from(VALUE).toString("base64url")];
const holds = (t: string) => FORMS.some((f) => t.includes(f));

const watchOf = (value = VALUE): SecretWatch => ({
  hide: (t) => hideForms(t, value),
  hideBytes: (b) => hideFormBytes(b, value),
  stops: (req) => typeGuardDecision({ ...(req as object), url: String(req?.url ?? "") } as never, [ORIGIN], value, "password") === "fail",
});

async function page(h: Harness, c: CDPConnection) {
  await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const attached = c.waitForEvent("Target.attachedToTarget");
  const { targetId } = await c.send("Target.createTarget", { url: "about:blank" });
  await attached;
  return { targetId: targetId as string, id: [...h.fake.tabs.values()].find((t) => t.targetId === targetId)!.id };
}

const cdp = (h: Harness, tabId: number, method: string, params: object) => h.fake.emit("debugger.onEvent", { source: { tabId }, method, params });
const answerOf = (h: Harness, requestId: string) => h.fake.requests.find((r) => r.op === "debugger.sendCommand" && r.args[2]?.requestId === requestId);
const failure = (p: Promise<unknown>) => p.then(() => "no error", (e: Error) => e.message.replace(/^[A-Za-z]+\.[A-Za-z]+: /, ""));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A state folder of the test's own, which outlives each relay. */
function stateFolder() {
  const dir = tempDir("type-secret-restart-");
  const path = join(dir, TYPE_SECRET_TABS);
  return { dir, path, entries: (): WatchedTab[] => JSON.parse(readFileSync(path, "utf8")).tabs, end: () => { rmSync(dir, { recursive: true, force: true }); done(dir); } };
}

/**
 * The earlier run ends (its relay stops: no connection's end reaches its model, so it closes no tab and keeps its file),
 * and the next relay starts on the same receiver's tabs, map and attachments, with a new file reader of the same folder.
 */
async function restart(a: Harness, dir: string): Promise<Harness> {
  const tabs = [...a.fake.tabs.values()].map((t) => ({ ...t })), scopes = [...a.fake.scopes], attached = [...a.fake.attached];
  await a.relay.stop();
  await a.close();
  const b = await harness({ watchFile: new TypeSecretTabs(dir) });
  for (const t of tabs) b.fake.tabs.set(t.id, t);
  for (const [id, scope] of scopes) b.fake.scopes.set(id, scope);
  for (const id of attached) b.fake.attached.add(id);
  return b;
}

/** An earlier run with one watched tab (and one other tab of the scope): the relay, the tabs and the watched tab's target id. */
async function earlier(dir: string) {
  const a = await harness({ watchFile: new TypeSecretTabs(dir) });
  await a.ready();
  const c = await a.connect("s1");
  const p = await page(a, c), q = await page(a, c);
  assert.equal(await a.relay.model.typePort().watchSecret(p.id, watchOf()), true);
  return { a, p, q };
}

/**
 * A client's call on a session of the tab: its error text, or "no error". With `join` the tab joins the client's view
 * first (the receiver's bridge.tabScope and tabs.onCreated of it).
 */
async function callOn(b: Harness, tabId: number, join: boolean, scope = "s1"): Promise<string> {
  const d = await b.connect(scope);
  if (join) {
    const created = d.waitForEvent("Target.targetCreated");
    await d.send("Target.setDiscoverTargets", { discover: true });
    b.fake.emit("bridge.tabScope", { tabId, scope });
    b.fake.emit("tabs.onCreated", { tab: b.fake.chromeTab(b.fake.tabs.get(tabId)!), attached: false, held: false });
    await created;
  }
  const targetId = b.fake.tabs.get(tabId)!.targetId;
  const { targetInfos } = await d.send("Target.getTargets");
  assert.ok(targetInfos.some((t: { targetId: string }) => t.targetId === targetId), "the tab");
  const { sessionId } = await d.send("Target.attachToTarget", { targetId, flatten: true });
  return failure(d.send("Runtime.evaluate", { expression: "1" }, sessionId));
}

test("the file: the watch writes each watched tab (its tab id, its target id, its scope and the time; mode 0600) before it answers, and never a value; it goes when the last watch ends", async () => {
  const s = stateFolder();
  const h = await harness({ watchFile: new TypeSecretTabs(s.dir) });
  try {
    await h.ready();
    const c = await h.connect("s1");
    const p = await page(h, c), q = await page(h, c);
    assert.equal(existsSync(s.path), false, "no watch, no file");
    const port = h.relay.model.typePort();
    assert.equal(await port.watchSecret(p.id, watchOf()), true);
    assert.equal(await port.watchSecret(q.id, watchOf("Canary-Second-Typed-3Hq")), true);
    assert.equal(await port.watchSecret(p.id, watchOf()), true, "a second watch of the same tab");
    const text = readFileSync(s.path, "utf8");
    assert.ok(!holds(text) && !text.includes("Canary-Second"), "no value in the file");
    assert.ok(!h.logs.some((l) => holds(l)), "no value in a log line");
    assert.equal(statSync(s.path).mode & 0o777, 0o600);
    const tabs = s.entries();
    assert.deepEqual(tabs.map((e) => Object.keys(e)), [["tab", "target", "scope", "at"], ["tab", "target", "scope", "at"]]);
    assert.deepEqual(tabs.map((e) => [e.tab, e.target, e.scope]), [[p.id, p.targetId, "s1"], [q.id, q.targetId, "s1"]]);
    assert.ok(tabs.every((e) => Math.abs(Date.parse(e.at) - Date.now()) < 60_000), "the time of the watch");
    // The first watched tab closes: the file keeps the other one; the last one closes: the file goes.
    h.fake.emit("tabs.onRemoved", { tabId: p.id, removeInfo: { windowId: 1, isWindowClosing: false } });
    await until(() => s.entries().length === 1, "the first tab's entry goes");
    assert.deepEqual(s.entries().map((e) => e.tab), [q.id]);
    h.fake.emit("tabs.onRemoved", { tabId: q.id, removeInfo: { windowId: 1, isWindowClosing: false } });
    await until(() => !existsSync(s.path), "the file goes with the last watch");
  } finally { await h.close(); s.end(); }
});

test("the file keeps the tab of a watch that waits for the guard's Fetch.enable, also when another watched tab's entry goes meanwhile", async () => {
  const s = stateFolder();
  const h = await harness({ watchFile: new TypeSecretTabs(s.dir) });
  try {
    await h.ready();
    const c = await h.connect("s1");
    const p = await page(h, c), q = await page(h, c);
    const port = h.relay.model.typePort();
    assert.equal(await port.watchSecret(q.id, watchOf("Canary-Second-Typed-3Hq")), true);
    let open!: () => void;
    const held = new Promise<void>((r) => { open = r; });
    h.fake.command = async (target, method) => (method === "Fetch.enable" && target.tabId === p.id ? (await held, {}) : undefined);
    const enables = () => h.fake.sent("debugger.sendCommand", "Fetch.enable").filter((r) => r.args[0].tabId === p.id).length;
    const before = enables();
    const watching = port.watchSecret(p.id, watchOf());
    await until(() => enables() > before, "the watch's Fetch.enable");
    assert.deepEqual(s.entries().map((e) => e.tab), [q.id, p.id], "the file holds the tab before a value goes");
    h.fake.emit("tabs.onRemoved", { tabId: q.id, removeInfo: { windowId: 1, isWindowClosing: false } });
    await until(() => !h.relay.model.guard.isWatched(q.id), "the other tab's end");
    assert.deepEqual(s.entries().map((e) => e.tab), [p.id], "the waiting watch's tab stays in the file");
    open();
    assert.equal(await watching, true);
    assert.deepEqual(s.entries().map((e) => [e.tab, e.target]), [[p.id, p.targetId]]);
  } finally { await h.close(); s.end(); }
});

test("the file cannot take the tab: the watch answers false (nothing is typed), the guard keeps no watch, and a log line says so at each write that fails", async () => {
  const failing: WatchFile = { take: () => null, save: () => { throw Object.assign(new Error("the test's failure"), { code: "ENOSPC" }); } };
  const h = await harness({ watchFile: failing });
  try {
    await h.ready();
    const c = await h.connect("s1");
    const p = await page(h, c);
    assert.equal(await h.relay.model.typePort().watchSecret(p.id, watchOf()), false);
    assert.equal(h.relay.model.guard.isWatched(p.id), false);
    assert.deepEqual(h.logs.filter((l) => l.includes("file of watched tabs")), Array(2).fill("relay: type_secret: the file of watched tabs cannot be written (ENOSPC)"), "the first write, and the write after the watch's end");
  } finally { await h.close(); }
});

test("a save that throws after its rename (the folder's fsync, say): the watch answers false, and the next save writes the list again, so the file does not name the tab", async () => {
  const s = stateFolder();
  const real = new TypeSecretTabs(s.dir);
  let fails = 1;
  const file: WatchFile = { take: () => real.take(), save: (tabs) => { real.save(tabs); if (fails-- > 0) throw Object.assign(new Error("the test's failure"), { code: "EIO" }); } };
  const h = await harness({ watchFile: file });
  try {
    await h.ready();
    const c = await h.connect("s1");
    const p = await page(h, c);
    assert.equal(await h.relay.model.typePort().watchSecret(p.id, watchOf()), false);
    assert.equal(existsSync(s.path), false, "the file names no tab");
    assert.deepEqual(h.logs.filter((l) => l.includes("file of watched tabs")), ["relay: type_secret: the file of watched tabs cannot be written (EIO)"]);
  } finally { await h.close(); s.end(); }
});

test("a restart with a watched tab open (the same Chrome): the next model's first link up reads the file, and the tab closes before step 4, which detaches only the earlier model's other tabs; the file goes at the tab's tabs.onRemoved", async () => {
  const s = stateFolder();
  const { a, p, q } = await earlier(s.dir);
  let b: Harness | null = null;
  try {
    assert.deepEqual(s.entries().map((e) => [e.tab, e.target, e.scope]), [[p.id, p.targetId, "s1"]]);
    b = await restart(a, s.dir);
    await b.ready();
    const h = b;
    await until(() => h.fake.sent("tabs.remove").some((r) => r.args[0] === p.id), "the close of the watched tab");
    assert.ok(h.logs.includes(`relay: type_secret: the file of watched tabs names tab(s) ${p.id} of an earlier run`), h.logs.join("\n"));
    assert.ok(h.logs.includes(`relay: type_secret: tab ${p.id} closes: a restart left it with no guard`), h.logs.join("\n"));
    await until(() => h.fake.sent("debugger.detach").some((r) => r.args[0] === q.id), "step 4's detach of the other tab");
    assert.ok(!h.fake.sent("debugger.detach").some((r) => r.args[0] === p.id), "the watched tab keeps the earlier attachment until it closes");
    await until(() => !existsSync(s.path), "the file goes");
    assert.ok(!h.fake.sent("tabs.remove").some((r) => r.args[0] === q.id), "the other tab stays open");
  } finally { await (b ?? a).close(); s.end(); }
});

test("a restart's entry has a judge that fails each request of its tab that the guard gets, with a log line of its own, while the tab closes and while the model refuses it (no target list, or no map: the tab is not in the model and keeps the earlier attachment); the model refuses each client call on a closing tab", async () => {
  for (const kind of ["closing", "refused", "no map"] as const) {
    const s = stateFolder();
    const { a, p } = await earlier(s.dir);
    let b: Harness | null = null, release = () => {};
    const hold = new Promise<void>((r) => { release = r; });
    try {
      b = await restart(a, s.dir);
      const h = b;
      h.fake.op = ({ op, args }) => (kind === "closing" ? (op === "tabs.remove" && args[0] === p.id ? hold.then(() => ({ error: "the test's end" })) : undefined)
        : (op === (kind === "refused" ? "debugger.getTargets" : "bridge.tabScopes") ? { error: "the test's failure" } : undefined));
      await h.ready();
      if (kind === "closing") await until(() => h.fake.sent("tabs.remove").some((r) => r.args[0] === p.id), "the close");
      else await until(() => h.logs.some((l) => l.startsWith(`relay: type_secret: no guard and no close for tab(s) ${p.id}`)), "the refusal's line");
      cdp(h, p.id, "Fetch.requestPaused", { requestId: `x-${kind}`, request: { url: "http://evil.localhost:8080/collect", method: "POST", headers: {}, postData: "no value that the model knows" }, resourceType: "XHR", frameId: "F" });
      await until(() => answerOf(h, `x-${kind}`), `${kind}: the guard's answer`);
      assert.deepEqual(answerOf(h, `x-${kind}`)!.args.slice(1), ["Fetch.failRequest", { requestId: `x-${kind}`, errorReason: "BlockedByClient" }], kind);
      assert.ok(h.logs.includes(`merge guard: type_secret's guard failed a request of tab ${p.id}, which has no guard after a restart`), `${kind}: ${h.logs.join("\n")}`);
      assert.ok(!h.logs.some((l) => l.includes("carried a typed value")), `${kind}: not the line of a value`);
      if (kind === "no map") assert.ok(!h.fake.sent("debugger.detach").some((r) => r.args[0] === p.id), "no map: the tab keeps the earlier attachment");
      if (kind === "closing") {
        assert.equal(await callOn(h, p.id, false), UNGUARDED_TEXT, "a call on the closing tab");
        assert.ok(!h.fake.sent("debugger.detach").some((r) => r.args[0] === p.id), "the closing tab keeps the earlier attachment");
      }
    } finally { release(); await (b ?? a).close(); s.end(); }
  }
});

test("a restart whose entry's tab the receiver's map still names but Chrome lists no more: the entry and its judge go with the file", async () => {
  const s = stateFolder();
  const { a, p } = await earlier(s.dir);
  let b: Harness | null = null;
  try {
    b = await restart(a, s.dir);
    const h = b;
    h.fake.tabs.delete(p.id); h.fake.attached.delete(p.id);
    h.fake.op = ({ op }) => (op === "bridge.tabScopes" ? [...h.fake.scopes].map(([tabId, scope]) => ({ tabId, scope })) : undefined);
    await h.ready();
    await until(() => !existsSync(s.path), "the entry goes");
    assert.ok(h.logs.includes("relay: 1 tab(s) of the receiver's map are gone"), h.logs.join("\n"));
    assert.equal(h.relay.model.guard.isWatched(p.id), false, "no judge for a later tab with the same id");
    assert.equal(h.fake.sent("tabs.remove").length, 0, "no close");
  } finally { await (b ?? a).close(); s.end(); }
});

test("a restart whose entry's tab is now in another scope: no close, the entry goes with the file, and a client of that scope uses the tab", async () => {
  const s = stateFolder();
  const { a, p } = await earlier(s.dir);
  let b: Harness | null = null;
  try {
    b = await restart(a, s.dir);
    b.fake.scopes.set(p.id, "s2");
    await b.ready();
    const h = b;
    await until(() => !existsSync(s.path), "the entry goes");
    await sleep(50);
    assert.equal(h.fake.sent("tabs.remove").length, 0, "no close");
    assert.equal(await callOn(h, p.id, false, "s2"), "no error");
  } finally { await (b ?? a).close(); s.end(); }
});

test("a restart onto a new Chrome (Chrome's target list names other targets for the tab ids): nothing closes, the entry goes with the file, and a client of the scope uses the tab", async () => {
  const s = stateFolder();
  const { a, p } = await earlier(s.dir);
  let b: Harness | null = null;
  try {
    b = await restart(a, s.dir);
    for (const t of b.fake.tabs.values()) t.targetId = `N${t.id}`;
    await b.ready();
    const h = b;
    await until(() => !existsSync(s.path), "the entry goes");
    await sleep(50);
    assert.equal(h.fake.sent("tabs.remove").length, 0, "no close");
    assert.ok(!h.logs.some((l) => l.startsWith("relay: type_secret: no guard and no close")), h.logs.join("\n"));
    const d = await h.connect("s1");
    const { targetInfos } = await d.send("Target.getTargets");
    const t = targetInfos.find((x: { targetId: string }) => x.targetId === `N${p.id}`);
    const { sessionId } = await d.send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
    assert.equal(await failure(d.send("Runtime.evaluate", { expression: "1" }, sessionId)), "no error");
  } finally { await (b ?? a).close(); s.end(); }
});

test("a restart whose first link up cannot read the receiver's map, or Chrome's target list: no close, one log line, the entry stays, each client call on the tab is refused, and the next link up decides (the same Chrome: the tab closes)", async () => {
  for (const unread of ["map", "targets"] as const) {
    const s = stateFolder();
    const { a, p } = await earlier(s.dir);
    let b: Harness | null = null;
    try {
      b = await restart(a, s.dir);
      const h = b;
      h.fake.op = ({ op }) => (op === (unread === "map" ? "bridge.tabScopes" : "debugger.getTargets") ? { error: "the test's failure" } : undefined);
      await h.ready();
      const line = `relay: type_secret: no guard and no close for tab(s) ${p.id}: ${unread === "map" ? "the link up could not read the receiver's map" : "the link up could not read Chrome's target list"}`;
      await until(() => h.logs.includes(line), `${unread}: the line`);
      if (unread === "map") assert.equal(h.fake.sent("bridge.tabScopes").length, MAP_TRIES, "the map's reads");
      assert.equal(h.fake.sent("tabs.remove").length, 0, `${unread}: no close`);
      assert.deepEqual(s.entries().map((e) => e.tab), [p.id], `${unread}: the entry stays`);
      h.fake.op = () => undefined;
      assert.equal(await callOn(h, p.id, true), UNGUARDED_TEXT, `${unread}: refused`);
      assert.equal(h.logs.filter((l) => l === line).length, 1, `${unread}: one line`);
      h.fake.line({ t: "link", up: false });
      await h.ready();
      await until(() => h.fake.sent("tabs.remove").some((r) => r.args[0] === p.id), `${unread}: the close at the next link up`);
      assert.ok(h.logs.includes(`relay: type_secret: tab ${p.id} closes: a restart left it with no guard`), h.logs.join("\n"));
      await until(() => !existsSync(s.path), `${unread}: the file goes`);
      assert.equal(h.logs.filter((l) => l === line).length, 1, `${unread}: still one line`);
    } finally { await (b ?? a).close(); s.end(); }
  }
});

test("a file that cannot be read or has a wrong shape: one log line, the file goes (or the line says why it stays), and nothing closes or is refused", async () => {
  const cases: [string, string][] = [
    ["not json", "it is not JSON"],
    [JSON.stringify([{ tab: 7 }]), "it is not a JSON object"],
    [JSON.stringify({ v: 2, tabs: [] }), "it has a wrong shape"],
    [JSON.stringify({ v: 1, tabs: [{ tab: 7, target: 5, scope: "s1", at: new Date().toISOString() }] }), "it has a wrong shape"],
    [JSON.stringify({ v: 1, tabs: [{ tab: 7, target: "T7", scope: "s1", at: new Date().toISOString(), value: "x" }] }), "it has a wrong shape"],
    [JSON.stringify({ v: 1, tabs: [{ tab: 7, target: "T7", scope: "s 1", at: new Date().toISOString() }] }), "it has a wrong shape"],
    [JSON.stringify({ v: 1, tabs: [{ tab: 7, target: "T7", scope: "s1", at: "yesterday" }] }), "it has a wrong shape"],
  ];
  {
    const s = stateFolder();
    mkdirSync(s.path);
    const h = await harness({ watchFile: new TypeSecretTabs(s.dir) });
    try {
      await h.ready();
      assert.deepEqual(h.logs.filter((l) => l.includes("file of watched tabs")), ["relay: type_secret: the file of watched tabs cannot be used (it cannot be read (EISDIR)); its removal failed (ERR_FS_EISDIR)"], "a folder in place of the file");
    } finally { await h.close(); s.end(); }
  }
  for (const [text, why] of cases) {
    const s = stateFolder();
    writeFileSync(s.path, text);
    chmodSync(s.path, 0o600);
    const h = await harness({ watchFile: new TypeSecretTabs(s.dir) });
    try {
      h.fake.tabs.set(7, { id: 7, windowId: 1, url: "http://a.example/", title: "", targetId: "T7", active: true });
      h.fake.scopes.set(7, "s1");
      await h.ready();
      assert.deepEqual(h.logs.filter((l) => l.includes("file of watched tabs")), [`relay: type_secret: the file of watched tabs cannot be used (${why}); it goes`], text);
      assert.equal(existsSync(s.path), false, `${text}: the file goes`);
      assert.equal(await callOn(h, 7, false), "no error", `${text}: not refused`);
      assert.equal(h.fake.sent("tabs.remove").length, 0, `${text}: no close`);
    } finally { await h.close(); s.end(); }
  }
});
