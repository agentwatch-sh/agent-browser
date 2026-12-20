// The relay serves one allowlist per scope (part 2 of the per-scope build, board ab-v16.35): the allowlist line by C4's
// rules, readiness and the no-list 503 per scope, the 1008 close of a scope that lost its list and the drop of its
// tabs, the scope arg of tabs.create and windows.create, a tab's scope from bridge.tabScope only (with the 500 ms
// wait), the order of bridge.tabScope and tabs.onReplaced, the receiver's map at each link up (bridge.tabScopes), the
// refusal of off-list navigations (layer 1), and grants and content settings per scope. Contracts C4 and C10 of
// chrome-extension's docs/protocol.md (main 40c2d93), and C11, whose master is this repository's docs/contracts/C11.md
// with its vectors, test/vectors/endpoint.json (both here since stage 0, board ab-v16.94.1). C4 and C10 stay in
// chrome-extension: their vectors, scopes.json and bridge.json, are copies of its test/vectors/ at 7b631dd (main, the
// merge of PR #68: the receiver 0.3.25, where bridge.json got the job's background tab's openerTabId; at b225fcd, the
// merge of PR #67, the receiver 0.3.24, bridge.json got downloads.erase; scopes.json is the same as at cc3705c,
// the merge of PR #66, the receiver 0.3.23, where it got the cases of a remote scope's "*" and marks the ones of the
// feature travel_scopes; scopes.json got the repo shape's cases at 9d74b4b, PR #62, the receiver 0.3.20; bridge.json was
// the same at cc3705c as at a8b9533, PR #63, at 9d74b4b, at a9b1fda, PR #60, at 83fd4c3, PR #57, at 4a4eb50, PR #55, at
// 9962e11, the merge of PR #54, at a25bfa8, the merge of PR #53, at d0a3d49, the merge of PR #52, and at 8819e7e, the
// merge of PR #51; a remote scope since the receiver 0.3.10; a local scope's "*" in a blanket-shaped object since
// 0.3.16); the folder name names that commit. The fake receiver of fake-bridge.ts stands in for the receiver of
// chrome-extension 0.3.x.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CDPConnection } from "../src/cdp.ts";
import { CLOSE, NOT_READY, TAB_SCOPE_WAIT_MS } from "../src/relay/model.ts";
import { BLANKET_TEXT, offList } from "../src/relay/policy.ts";
import * as scopes from "../src/relay/scopes.ts";
import { covers, normalizeEntry, parseScopes, SCOPE } from "../src/relay/scopes.ts";
import WebSocket from "ws";
import { FakeReceiver, harness, leaseAnswer, leaseOption, LINE, plain, raw, transportOf, until, type Harness } from "./fake-bridge.ts";

const copy = (name: string) => JSON.parse(readFileSync(new URL(`./vectors/chrome-extension-7972654/${name}.json`, import.meta.url), "utf8"));
const scopesV = copy("scopes"), bridgeV = copy("bridge");
const endpointV = JSON.parse(readFileSync(new URL("./vectors/endpoint.json", import.meta.url), "utf8"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const failure = (p: Promise<unknown>) => p.then(() => "no error", (e: Error) => e.message.replace(/^[A-Za-z]+\.[A-Za-z]+: /, ""));
const answer = (id: string) => endpointV.upgradeAnswers.find((a: any) => a.id === id);
const closeOf = (id: string) => { const c = endpointV.closes.find((x: any) => x.id === id); return [c.code, c.reason]; };

/** Two scopes with two lists, as the per-scope design's example. */
const TWO = { t: "allowlist", lists: { a: ["a.example"], b: ["b.example"] }, scopes: { sa: "a", sb: "b" }, default: null };

/** A page of the connection's own, with auto-attach on: its target id, its session and the fake's tab. */
async function page(h: Harness, c: CDPConnection, params: object = { url: "about:blank" }) {
  await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const attached = c.waitForEvent("Target.attachedToTarget");
  const { targetId } = await c.send("Target.createTarget", params);
  const ev = await attached;
  return { targetId, sessionId: ev.sessionId as string, tab: [...h.fake.tabs.values()].find((t) => t.targetId === targetId)! };
}

// ------------------------------------------------------------------ the allowlist line (C4's rules; scopes.json)

// Since 3d0a54a (the receiver 0.3.10, stage 5 C1) C4's vectors hold remote scopes: the relay with the remote option (the
// service's model, which serves a remote scope) gives each vector's answer. agentwatch's relay (no option) serves no
// remote scope (C11's 403), so a remote scope of its line applies as absent (fail closed); each vector with no remote
// scope gives its answer there too. Since 9d74b4b (the receiver 0.3.20) they hold the repo shape's cases: a line with
// lists {}, default null and operator "*" models a repo profile's line, which the parse reads with the option repo (the
// model of a profile whose receiver has repo_scopes); without it each "*" of such a line counts 1 and applies as null.
const repoLine = (v: any) => v.in?.operator === "*" && v.in.default === null && v.in.lists !== null && typeof v.in.lists === "object" && Object.keys(v.in.lists).length === 0;
// A case marked "feature": "travel_scopes" (since cc3705c) needs the receiver's travel_scopes: a remote scope's "*" in
// the repo shape. The parse's option travel is that feature; without it such a case applies as C4 without the feature.
const needsTravel = (v: any) => v.feature === "travel_scopes";
test("each set_scopes vector applies to the allowlist line by C4's rules: what applies, the count in refused, each scope's list; a repo profile's line with the option repo; a case of travel_scopes fails closed", () => {
  const all = [...scopesV.cases, ...scopesV.raw.map((r: any) => ({ ...r, in: JSON.parse(r.json) }))];
  const hasRemote = (v: any) => Object.keys(v.in?.scopes ?? {}).some((k) => scopes.REMOTE_SCOPE.test(k));
  assert.ok(all.filter(hasRemote).length >= 6, "C4's remote cases (3d0a54a)");
  assert.equal(all.filter(repoLine).length, 7, "C4's repo cases (9d74b4b, cc3705c)");
  const travel = all.filter(needsTravel);
  assert.equal(travel.length, 2, "C4's cases of travel_scopes (cc3705c)");
  // Without the option travel (a relay whose receiver lacks travel_scopes) each such "*" counts 1 and applies as null.
  for (const v of travel) {
    const s = parseScopes(v.in, { remote: true, repo: repoLine(v) });
    const stars = Object.keys(v.in.scopes).filter((k) => v.in.scopes[k] === "*");
    assert.ok(stars.some((k) => scopes.REMOTE_SCOPE.test(k)) && v.refused === 0, `a remote scope's "*" that the feature takes: ${v.note}`);
    assert.deepEqual([stars.map((k) => s.scopes.get(k)), s.refused], [stars.map(() => null), stars.length], `fails closed: ${v.note}`);
    for (const scope of Object.keys(v.listOf)) assert.equal(s.listOf(scope), null, `fails closed: the list of ${scope}: ${v.note}`);
    assert.deepEqual([Object.fromEntries(s.lists), s.default], [v.applies.lists, v.applies.default], v.note);
  }
  for (const [remote, vs] of [[true, all.filter((v: any) => !needsTravel(v))], [false, all.filter((v: any) => !hasRemote(v) && !needsTravel(v))]] as const) {
    for (const v of vs) {
      const s = parseScopes(v.in, { remote, repo: repoLine(v) });
      const at = `remote ${remote}: ${v.note}`;
      assert.deepEqual(Object.fromEntries(s.lists), v.applies.lists, `${at}: lists`);
      assert.deepEqual(Object.fromEntries(s.scopes), v.applies.scopes, `${at}: scopes`);
      assert.equal(s.default, v.applies.default, `${at}: default`);
      assert.equal(s.refused, v.refused, `${at}: refused`);
      for (const [scope, list] of Object.entries(v.listOf ?? {})) assert.equal(s.listOf(scope), list, `${at}: the list of ${scope}`);
    }
  }
  // With the option travel (a travel's model, whose receiver has travel_scopes) each case applies by its vector, those of the
  // feature too; every other case applies as without it.
  for (const v of all) {
    if (!repoLine(v) && !hasRemote(v)) continue;
    const s = parseScopes(v.in, { remote: true, repo: repoLine(v), travel: true });
    const at = `travel: ${v.note}`;
    assert.deepEqual(Object.fromEntries(s.lists), v.applies.lists, `${at}: lists`);
    assert.deepEqual(Object.fromEntries(s.scopes), v.applies.scopes, `${at}: scopes`);
    assert.equal(s.default, v.applies.default, `${at}: default`);
    assert.equal(s.refused, v.refused, `${at}: refused`);
    for (const [scope, list] of Object.entries(v.listOf ?? {})) assert.equal(s.listOf(scope), list, `${at}: the list of ${scope}`);
  }
  // A repo profile's line in a model whose receiver has no repo_scopes: each "*" counts 1 and applies as null.
  for (const v of all.filter(repoLine)) {
    const s = parseScopes(v.in, { remote: true });
    const stars = Object.entries(v.in.scopes).filter(([, x]) => x === "*").map(([k]) => k);
    assert.deepEqual([stars.map((k) => s.scopes.get(k)), s.refused], [stars.map(() => null), stars.length], `no option repo: ${v.note}`);
  }
  // Only a line whose scopes and lists are objects drops the tabs of a scope with no list (C11; the sweep's vectors).
  for (const v of scopesV.sweep) for (const remote of [true, false]) assert.equal(parseScopes(v.in, { remote, repo: repoLine(v) }).applied, v.applied, v.note);
  assert.equal(parseScopes(null).refused, 3, "a line with none of the fields");
  assert.equal(parseScopes({ t: "allowlist", domains: ["a.example"] }).listOf("my-repo"), null, "an old daemon's line gives no scope a list");
  // The daemon's line of the bridge vectors (C10).
  const line = bridgeV.daemonLines.find((l: any) => l.t === "allowlist" && !("roots" in l));
  assert.deepEqual([parseScopes(line).listOf(bridgeV.scope), parseScopes(line).listOf("md-other"), parseScopes(line).refused], ["md", null, 0]);
});

// Board ab-4wh.2 (the pin of the receiver 0.3.16): the parse applies a local scope's "*" only in a blanket-shaped object,
// as the receiver does (the vectors above). It gives such a scope no entries: the relay's layer 1 covers no host for it
// until the blanket routing (board ab-4wh.3) comes.
test("board ab-4wh.2: a blanket-shaped object's \"*\" gives its scope the list \"*\" and no entries; no list holds \"*\"", () => {
  const s = parseScopes({ t: "allowlist", lists: {}, scopes: { "web-blanket": "*" }, default: null, exclude: ["box.example.net", "box"] });
  assert.deepEqual([s.listOf("web-blanket"), s.entriesOf("web-blanket"), s.union(), [...s.lists.keys()], s.refused], ["*", null, [], [], 0]);
  assert.equal(s.listOf("web-other"), null, "a scope that the object does not name");
});

// The review of board ab-4wh.2: each guard of the blanket shape and of exclude refuses a case of its own, as
// chrome-extension's test/blanket.test.mjs at 4a4eb50 does for the receiver. A refused "*" applies as null and counts 1
// (with the count of the object's other refused items), in both relay modes.
test("board ab-4wh.2: each guard of the blanket shape and of exclude refuses its \"*\" (listOf null, refused counted), in both modes", () => {
  const STAR = { lists: {}, scopes: { "web-blanket": "*" }, default: null, operator: null };
  const name = (n: number) => Array(4).fill("a".repeat(60)).join(".").slice(0, n); // labels of 60, a name of n characters
  const refusedStar: [string, Record<string, unknown>, number][] = [
    ["a list", { ...STAR, lists: { md: ["a.example"] } }, 1],
    ["lists an array", { ...STAR, lists: [] }, 2],
    ["two scopes", { ...STAR, scopes: { "web-blanket": "*", "md-lead": null } }, 1],
    ["the operator's *", { ...STAR, operator: "*" }, 1],
    ["a default", { ...STAR, default: "md" }, 1],
    ["no default", { lists: {}, scopes: { "web-blanket": "*" }, operator: null }, 2],
    ["a lone remote scope", { ...STAR, scopes: { "linux/web-1": "*" } }, 1],
    ["exclude a string", { ...STAR, exclude: "box" }, 1],
    ["exclude with 9 names", { ...STAR, exclude: Array.from({ length: 9 }, (_, i) => `b${i}.example`) }, 1],
    ["exclude over 512 characters", { ...STAR, exclude: [name(243), name(243), name(30)] }, 1],
    ["exclude: a name with a trailing dot", { ...STAR, exclude: ["box.example.net."] }, 1],
    ["exclude: a name in capitals", { ...STAR, exclude: ["Box.example.net"] }, 1],
    ["exclude: an IPv4 literal", { ...STAR, exclude: ["127.0.0.1"] }, 1],
    ["exclude: an empty name", { ...STAR, exclude: [""] }, 1],
    ["exclude: a label of 64", { ...STAR, exclude: ["x".repeat(64) + ".example"] }, 1],
    ["exclude: a name of 254", { ...STAR, exclude: [name(240) + ".abcdefghijklm"] }, 1],
    ["exclude: a name that is no string", { ...STAR, exclude: [["box"]] }, 1],
  ];
  for (const remote of [true, false]) {
    for (const [why, msg, refused] of refusedStar) {
      const s = parseScopes(msg, { remote });
      const scope = Object.keys(msg.scopes as object).find((k) => (msg.scopes as Record<string, unknown>)[k] === "*")!;
      assert.equal(s.listOf(scope), null, `remote ${remote}: ${why}: the * applies as null`);
      assert.equal(s.refused, refused, `remote ${remote}: ${why}: refused`);
    }
    // The limits themselves pass: no operator field, no exclude, 8 names, 512 characters, a name of 253.
    for (const [why, msg] of [["no operator", { lists: {}, scopes: { "web-blanket": "*" }, default: null }], ["no exclude", STAR],
      ["exclude with 8 names", { ...STAR, exclude: Array.from({ length: 8 }, (_, i) => `b${i}.example`) }],
      ["exclude of 512 characters", { ...STAR, exclude: [name(243), name(243), name(26)] }],
      ["exclude: a name of 253 and one label", { ...STAR, exclude: [name(239) + ".abcdefghijklm", "box"] }]] as [string, Record<string, unknown>][]) {
      const s = parseScopes(msg, { remote });
      assert.deepEqual([s.listOf("web-blanket"), s.refused], ["*", 0], `remote ${remote}: ${why}`);
    }
  }
});

// Stage 5 T2 (board ab-v16.94.7.3): the service's model applies a remote scope's entry (the list that its item names),
// as C4's shared vector says since 3d0a54a; agentwatch's relay (no option) serves no remote scope, so `a/b` applies as
// absent there (fail closed).
test("stage 5 T2: with the remote option (the service's model) a remote scope's entry applies with its list; a list name keeps the local pattern; with no option (a relay that serves no remote scope) a remote scope applies as absent", () => {
  const line = { t: "allowlist", lists: { grant: ["b.example"], "a/b": ["c.example"] }, scopes: { "box1/web-9": "grant", "box1/web-8": "a/b", box1: "grant", "a/b/c": "grant", "/b": "grant" }, default: null };
  const remote = parseScopes(line, { namedOnly: true, remote: true });
  assert.deepEqual(Object.fromEntries(remote.scopes), { "box1/web-9": "grant", "box1/web-8": null, box1: "grant" });
  assert.deepEqual([...remote.lists.keys()], ["grant"], "a list named a/b applies as absent");
  assert.equal(remote.listOf("box1/web-9"), "grant");
  assert.equal(remote.refused, 5, "the list a/b and its entry, the entry a/b of box1/web-8, a/b/c and /b");
  const local = parseScopes(line, { namedOnly: true });
  assert.deepEqual(Object.fromEntries(local.scopes), { box1: "grant" });
  assert.equal(local.listOf("box1/web-9"), null);
});

// C4 (chrome-extension C1's fail-closed rule): "A remote scope that `scopes` does not name has no list: `default` applies
// only to a local scope." The relay matches the receiver, with or without the remote option.
test("stage 5 T2 (C4): a remote scope that scopes does not name has no list; default applies only to a local scope", async () => {
  const line = { t: "allowlist", lists: { md: ["a.example"] }, scopes: { "md-lead": "md" }, default: "md" };
  for (const remote of [false, true]) {
    const s = parseScopes(line, { remote });
    assert.equal(s.listOf("md-new"), "md", `remote ${remote}: a local scope that scopes does not name gets default`);
    assert.equal(s.listOf("box1/web-9"), null, `remote ${remote}: a remote scope that scopes does not name gets no list`);
  }
  // The model of a relay without the peer check (where default applies): the same.
  const h = await harness();
  try {
    await h.ready(line);
    assert.equal(h.relay.model.noList("md-new"), false);
    assert.equal(h.relay.model.noList("box1/web-9"), true);
  } finally { await h.close(); }
});

test("stage 5 T2: a relay with no MCP tickets (agentwatch's relay) gives a remote scope of its line no list", async () => {
  const h = await harness();
  try {
    await h.ready({ t: "allowlist", lists: { md: ["a.example"] }, scopes: { "md-lead": "md", "box1/web-9": "md" }, default: null });
    assert.equal(h.relay.model.noList("box1/web-9"), true);
    assert.equal(h.relay.model.noList("md-lead"), false);
  } finally { await h.close(); }
});

test("the allowlist line vectors without the peer check: a line without roots applies as set_scopes does; one with roots applies no list (fail closed)", async () => {
  for (const v of scopesV.lines.filter((x: any) => !x.peerCheck)) {
    const h = await harness();
    try {
      await h.ready(v.line.roots === undefined ? v.line : LINE);
      if (v.line.roots !== undefined) h.fake.line(v.line);
      await until(() => h.relay.model.notReady() !== null || h.relay.model.refuse("md-lead") === null, "the line");
      if (v.failClosed) assert.equal(h.relay.model.refuse("md-lead"), NOT_READY.roots, v.note);
      else assert.equal(h.relay.model.refuse("md-lead"), null, v.note);
    } finally { await h.close(); }
  }
});

test("C5's entries: only a normalized entry applies; an entry covers itself and its subdomains, not a longer name", () => {
  for (const e of ["a.example", "sub.a.example", "xn--bcher-kva.example", "a.localhost"]) assert.equal(normalizeEntry(e), e, e);
  for (const e of ["A.example", "https://a.example/", "*.a.example", "localhost", "10.0.0.1", "a..example", "-a.example", "a.example:80", "[::1]", " a.example"])
    assert.notEqual(normalizeEntry(e), e, e);
  assert.ok(covers(["a.example"], "a.example") && covers(["a.example"], "www.a.example"));
  assert.ok(!covers(["a.example"], "xa.example") && !covers(["a.example"], "a.example.b") && !covers([], "a.example"));
});

// Board ab-v16.94.7.1 (stage 5 T1): C11's remote scope, `<box>/<session>`: two names of the scope pattern with one `/`.
// SCOPE stays local (each list, sign-in or file name keeps it), so a local scope and a remote scope never meet.
test("the remote scope pattern: <box>/<session>, two names of the local scope pattern with one /; SCOPE stays local, and isAnyScope takes both", () => {
  const { REMOTE_SCOPE, isAnyScope } = scopes as unknown as { REMOTE_SCOPE?: RegExp; isAnyScope?: (x: unknown) => boolean };
  assert.ok(REMOTE_SCOPE instanceof RegExp && typeof isAnyScope === "function", "scopes.ts has REMOTE_SCOPE and isAnyScope");
  assert.equal(REMOTE_SCOPE.source, "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", "the plan's pattern");
  const name64 = "a".repeat(64), name65 = "a".repeat(65);
  for (const s of ["linux/web-1", "linuxbox/web-9", "b.x_1/S-2", "0/0", `${name64}/${name64}`]) {
    assert.ok(REMOTE_SCOPE.test(s), `${s}: a remote scope`);
    assert.ok(!SCOPE.test(s), `${s}: not a local scope`);
    assert.ok(isAnyScope(s), `${s}: any scope`);
  }
  for (const s of ["web-1", "md-lead", name64]) {
    assert.ok(SCOPE.test(s) && !REMOTE_SCOPE.test(s) && isAnyScope(s), `${s}: a local scope only`);
  }
  for (const s of ["", "/", "a/b/c", "linux/web/1", "/web-1", "linux/", "linux//web-1", ".linux/web-1", "linux/-web", "linux/_web", "linux /web", "linux/web 1",
    `${name65}/web`, `linux/${name65}`, "linux\\web", "linux/web\n", "linux/w\u00e9b", "linux:web", "linux/web+x"]) {
    assert.ok(!REMOTE_SCOPE.test(s) && !SCOPE.test(s) && !isAnyScope(s), `${JSON.stringify(s)}: no scope`);
  }
  for (const x of [null, undefined, 1, ["linux/web-1"], { scope: "linux/web-1" }]) assert.equal(isAnyScope(x), false, `${JSON.stringify(x)}: not a string`);
});

// ------------------------------------------------------------------ readiness per scope (C11, the order of the checks)

/** A relay in the state of an upgradeChecks vector: the link, bridge.info, the last allowlist line and the scopes of an
 *  end_scope that no later line named (relay.ended). */
async function inState(h: Harness, relay: { link: boolean; bridge: number | null; line: string | null; ended?: string[] }): Promise<void> {
  if (relay.bridge === null) h.fake.op = ({ op }) => (op === "bridge.info" ? new Promise(() => {}) : undefined);
  if (relay.bridge === 0) h.fake.info = { ...(h.fake.info as object), bridge: 0 };
  if (relay.link) {
    h.fake.line({ t: "link", up: true, version: "0.3.1" });
    if (relay.line) h.fake.line(endpointV.lines[relay.line]);
  }
  // The relay keeps an end_scope over link changes, so the vector's ended scopes apply in every state, also with the
  // link down or bridge.info unanswered (review-161 N3): after the line, which would name them again.
  for (const scope of relay.ended ?? []) h.fake.line({ t: "end_scope", scope });
  if (relay.link) {
    if (relay.bridge === null) await until(() => h.fake.sent("bridge.info").length, "bridge.info");
    else if (relay.bridge === 0) await until(() => h.relay.model.notReady() === NOT_READY.old, "the too-old answer");
    else await until(() => h.fake.sent("debugger.getTargets").length && (relay.line ? h.relay.model.notReady() !== NOT_READY.link : true), "the steps of the link up");
  }
  for (const scope of relay.ended ?? []) await until(() => h.relay.model.noList(scope), "the end_scope");
  await sleep(10);
}

test("the order of the checks before the upgrade, without the peer check (upgradeChecks): the 503s, then the no-list 503 of the scope", async () => {
  for (const v of endpointV.upgradeChecks.filter((x: any) => !x.peerCheck)) {
    const h = await harness(leaseOption(v.relay.lease) as any);
    try {
      await inState(h, v.relay);
      // request.upgrade false: a plain HTTP request, which gets the same checks and, when all admit it, the 404.
      const got = v.request.upgrade === false ? await plain(h.socket, v.request.path, v.request.headers)
        : await raw(`ws+unix://${h.socket}:${v.request.path}`, v.request.headers);
      got.ws?.close();
      if (typeof v.answer === "object") assert.equal(got.ws ? 101 : got.status, v.answer.status, `${v.note}: ${got.body}`);
      else if (v.answer === "lease") {
        const a = leaseAnswer(answer("lease").body, v.relay.lease);
        assert.deepEqual([got.status, got.body, got.headers?.["retry-after"]], [503, a.body, a.retryAfter], v.note);
      } else assert.deepEqual([got.status, got.body, got.headers?.["retry-after"]], [answer(v.answer).status, answer(v.answer).body, undefined], v.note);
    } finally { await h.close(); }
  }
});

test("a scope with no list gets the no-list 503 at once, until a line gives it a list; a scope whose list is empty is admitted", async () => {
  const h = await harness();
  try {
    await h.ready({ ...TWO, lists: { ...TWO.lists, empty: [] }, scopes: { ...TWO.scopes, se: "empty" } });
    for (const scope of ["s-new", "sc"]) assert.deepEqual(await raw(h.url(scope)).then((r) => [r.status, r.body]), [503, NOT_READY.noList], scope);
    assert.equal(NOT_READY.noList, answer("noList").body);
    const e = await raw(h.url("se"));
    assert.ok(e.ws, "the empty list is a list");
    e.ws!.close();
    // A just-launched session connects again once the daemon's line names its scope.
    h.fake.line({ ...TWO, scopes: { ...TWO.scopes, "s-new": "a" } });
    await until(() => h.relay.model.refuse("s-new") === null, "the new scope's list");
    assert.ok(await h.connect("s-new"));
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ a scope that loses its list (C11, when a connection ends)

test("the 1008 close of each connection whose scope has no list any more (lineCloses, without the peer check)", async () => {
  for (const v of endpointV.lineCloses.filter((x: any) => !x.peerCheck)) {
    const h = await harness();
    try {
      await h.ready(endpointV.lines.plainDefault); // the default list admits every scope of the vectors
      const conn = await raw(h.url(v.connection.scope));
      assert.ok(conn.ws, v.note);
      h.fake.line(endpointV.lines[v.line]);
      const closed = await Promise.race([conn.closed, sleep(150).then(() => null)]);
      if (v.close === null) { assert.equal(closed, null, v.note); conn.ws!.close(); }
      else assert.deepEqual(closed, closeOf(v.close), v.note);
    } finally { await h.close(); }
  }
  assert.deepEqual(CLOSE.noList, closeOf("noList"));
});

test("a relay without --peer-check that gets a line with roots applies no list of it: the open connections close with 1008, each upgrade gets the roots 503, until a line without roots comes", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const a = await raw(h.url("sa"));
    const c = await h.connect("sb");
    const pb = await page(h, c);
    const from = h.fake.requests.length;
    h.fake.line({ ...TWO, roots: { sa: [{ pid: 3100, start: 6000 }] } });
    assert.deepEqual(await Promise.race([a.closed, sleep(2000).then(() => null)]), closeOf("noList"));
    assert.equal(await Promise.race([c.closedPromise.then(() => "closed"), sleep(2000).then(() => "open")]), "closed");
    for (const scope of ["sa", "sb", "s-other"]) assert.deepEqual(await raw(h.url(scope)).then((r) => [r.status, r.body]), [503, answer("rootsWithout").body], scope);
    assert.equal(NOT_READY.roots, answer("rootsWithout").body);
    // As if no line had come: no tab is dropped and no content setting changes.
    await sleep(30);
    assert.deepEqual(h.fake.requests.slice(from).filter((r) => r.op.startsWith("contentSettings.") || (r.op === "debugger.detach" && r.args[0] !== pb.tab.id)), []);
    // roots of any value: also null and an empty object.
    for (const roots of [null, {}]) {
      h.fake.line(TWO);
      await until(() => h.relay.model.refuse("sa") === null, "the line without roots");
      h.fake.line({ ...TWO, roots });
      await until(() => h.relay.model.refuse("sa") === NOT_READY.roots, `the roots ${JSON.stringify(roots)}`);
    }
    // A line without roots: the lists apply again, and the scope's tab of before is still in the model.
    h.fake.line(TWO);
    await until(() => h.relay.model.refuse("sb") === null, "the line without roots");
    const again = await h.connect("sb");
    assert.deepEqual((await again.send("Target.getTargets")).targetInfos.map((x: any) => x.targetId), [pb.targetId]);
  } finally { await h.close(); }
});

test("from an end_scope on, the relay refuses new connections of that scope (the no-list 503) until a later line names the scope again, also over a link change", async () => {
  const h = await harness();
  try {
    await h.ready(); // the default list gives every scope a list
    const c = await h.connect("s-end");
    await page(h, c);
    h.fake.line({ t: "end_scope", scope: "s-end" });
    assert.equal(await Promise.race([c.closedPromise.then(() => "closed"), sleep(2000).then(() => "open")]), "closed");
    assert.deepEqual(await raw(h.url("s-end")).then((r) => [r.status, r.body]), [503, NOT_READY.noList], "the last line still gives it the default list");
    assert.ok(await h.connect("s-other"), "another scope is admitted");
    // A line that does not name the scope (here it would get the default list): still refused.
    h.fake.line(LINE);
    await sleep(20);
    assert.equal(h.relay.model.refuse("s-end"), NOT_READY.noList);
    // A link change does not end the refusal.
    h.fake.line({ t: "link", up: false });
    await h.ready();
    assert.equal(h.relay.model.refuse("s-end"), NOT_READY.noList);
    // A later line names the scope again (a new session of that name, after C4's rule 2): admitted.
    h.fake.line({ ...LINE, scopes: { "s-end": "a" } });
    await until(() => h.relay.model.refuse("s-end") === null, "the line that names the scope");
    assert.ok(await h.connect("s-end"));
    // A line that names it with null gives it no list, as any such line does.
    h.fake.line({ t: "end_scope", scope: "s-end" });
    h.fake.line({ ...LINE, scopes: { "s-end": null } });
    await sleep(20);
    assert.equal(h.relay.model.refuse("s-end"), NOT_READY.noList);
    // An end_scope of a name that is no scope pattern changes nothing.
    h.fake.line({ t: "end_scope", scope: "a/b" });
    await sleep(20);
    assert.equal(h.relay.model.refuse("s-other"), null);
  } finally { await h.close(); }
});

test("at a line whose scopes and lists are objects, the model drops each tab of a scope with no list: a later session of the same name never sees one", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const a = await h.connect("sa"), b = await h.connect("sb");
    const pa = await page(h, a), pb = await page(h, b);
    const closed = await raw(h.url("sb"));
    // The session of scope sb ends: the daemon's next set_scopes leaves it out.
    const from = h.fake.requests.length;
    h.fake.line({ ...TWO, scopes: { sa: "a" } });
    assert.deepEqual(await closed.closed, closeOf("noList"));
    await b.closedPromise;
    await until(() => h.fake.requests.slice(from).some((r) => r.op === "debugger.detach" && r.args[0] === pb.tab.id), "the detach of the dropped tab");
    assert.ok(!h.fake.attached.has(pb.tab.id), "no domain state of the old client stays on the tab");
    // A later session of the same name (rule 2 of C4: after one answered set_scopes without it) sees no old tab.
    h.fake.line(TWO);
    const later = await h.connect("sb");
    assert.deepEqual((await later.send("Target.getTargets")).targetInfos, []);
    assert.deepEqual((await a.send("Target.getTargets")).targetInfos.map((x: any) => x.targetId), [pa.targetId], "the other scope keeps its tab");
  } finally { await h.close(); }
});

test("a line whose scopes is not an object drops no tab (every connection closes, its scope has no list), and a tab that waits for its bridge.tabScope stays", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const a = await raw(h.url("sa"));
    const c = await h.connect("sa");
    const pa = await page(h, c);
    h.fake.line({ ...TWO, scopes: ["sa"] });
    assert.deepEqual(await a.closed, closeOf("noList"));
    await c.closedPromise;
    h.fake.line(TWO);
    const again = await h.connect("sa");
    assert.deepEqual((await again.send("Target.getTargets")).targetInfos.map((x: any) => x.targetId), [pa.targetId], "the tab stayed in the model");
    // A new tab that still waits for its bridge.tabScope has no scope yet: a line without sb does not drop it.
    await again.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    const attached = again.waitForEvent("Target.attachedToTarget", { timeoutMs: 2000 });
    const popup = h.fake.newTab("https://a.example/late", pa.tab, 1, 0, null);
    await sleep(50);
    h.fake.line({ ...TWO, scopes: { sa: "a" } });
    h.fake.emit("bridge.tabScope", { tabId: popup.id, scope: "sa" });
    assert.equal((await attached).targetInfo.targetId, popup.targetId);
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ the tabs the relay opens (C10's scope arg)

test("Target.createTarget names the connection's scope as the second arg of windows.create (Linux) and tabs.create (the Mac)", async () => {
  for (const windowPerPage of [true, false]) {
    const h = await harness({ windowPerPage });
    try {
      await h.ready(TWO);
      for (const scope of ["sa", "sb"]) {
        const c = await h.connect(scope);
        await page(h, c);
        await c.send("Target.createTarget", { url: "about:blank", newWindow: true });
      }
      const creates = h.fake.requests.filter((r) => r.op.endsWith(".create")).map((r) => [r.op, r.args]);
      assert.deepEqual(creates, windowPerPage
        ? [["windows.create", [{ url: "about:blank", focused: false }, "sa"]], ["windows.create", [{ url: "about:blank", focused: false }, "sa"]],
          ["windows.create", [{ url: "about:blank", focused: false }, "sb"]], ["windows.create", [{ url: "about:blank", focused: false }, "sb"]]]
        : [["tabs.create", [{ url: "about:blank", active: true }, "sa"]], ["windows.create", [{ url: "about:blank", focused: false }, "sa"]],
          ["tabs.create", [{ url: "about:blank", active: true }, "sb"]], ["windows.create", [{ url: "about:blank", focused: false }, "sb"]]]);
      for (const [op, args] of creates) assert.ok(bridgeV.ops.find((o: any) => o.op === op).kinds[1] === "scope" && (args[1] === "sa" || args[1] === "sb"), `${op} ${JSON.stringify(args)}`);
    } finally { await h.close(); }
  }
});

test("the receiver's 'no list for this scope' reaches the client of Target.createTarget as -32000", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const vector = bridgeV.badRequests.find((v: any) => v.req.op === "windows.create" && v.error === "no list for this scope");
    h.fake.op = ({ op }) => (op === "windows.create" ? { error: vector.error } : undefined);
    const c = await raw(h.url("sa"));
    const got = new Promise<any>((r) => c.ws!.once("message", (d) => r(JSON.parse(String(d)))));
    c.ws!.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "https://a.example/" } }));
    assert.deepEqual((await got).error, { code: -32000, message: "no list for this scope" });
    c.ws!.close();
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ a tab's scope from bridge.tabScope only (C11)

test("a popup joins the scope that bridge.tabScope names, at once, never its opener's by the relay's own reckoning", async () => {
  const h = await harness();
  try {
    await h.ready({ ...TWO, scopes: { s1: "a", s2: "a" } });
    const a = await h.connect("s1"), b = await h.connect("s2");
    const opener = await page(h, a);
    await b.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    // The receiver's own scope of the popup (here not the opener's) decides: the relay never computes it.
    const toB = b.waitForEvent("Target.attachedToTarget", { timeoutMs: 2000 });
    let toA = 0;
    a.on("Target.attachedToTarget", () => toA++);
    const t0 = Date.now();
    const popup = h.fake.newTab("https://a.example/p", opener.tab, 1, 0, "s2");
    const ev = await toB;
    assert.equal(ev.targetInfo.targetId, popup.targetId);
    assert.equal(ev.targetInfo.openerId, undefined, "the opener is in another scope: no owner from it");
    assert.ok(Date.now() - t0 < TAB_SCOPE_WAIT_MS, "no wait: the event came before tabs.onCreated");
    await sleep(20);
    assert.equal(toA, 0);
    assert.deepEqual((await a.send("Target.getTargets")).targetInfos.map((x: any) => x.targetId), [opener.targetId]);
  } finally { await h.close(); }
});

test("a popup's URL is \"\" until chrome.tabs gives it a url and no pendingUrl; from then on its last committed URL, also while a later navigation is pending", async () => {
  const h = await harness();
  try {
    await h.ready(LINE);
    const c = await h.connect("s1");
    const opener = await page(h, c);
    const urls: string[] = [];
    const note = (e: any) => { if (e.targetInfo?.openerId === opener.targetId) urls.push(e.targetInfo.url); };
    c.on("Target.targetCreated", note);
    c.on("Target.targetInfoChanged", note);
    await c.send("Target.setDiscoverTargets", { discover: true });
    const popup = h.fake.newTab("", opener.tab);
    await until(() => urls.length === 1);
    const changed = async (tab: object) => {
      const n = urls.length;
      h.fake.emit("tabs.onUpdated", { tabId: popup.id, changeInfo: {}, tab: { ...h.fake.chromeTab(popup), ...tab } });
      await until(() => urls.length === n + 1);
    };
    await changed({ url: "", pendingUrl: "https://a.example/first" });
    await changed({ url: "https://a.example/first", pendingUrl: "https://a.example/first" });
    await changed({ url: "https://a.example/committed" });
    await changed({ url: "https://a.example/committed", pendingUrl: "https://a.example/next" });
    await changed({ url: "https://a.example/next" });
    assert.deepEqual(urls, ["", "", "", "https://a.example/committed", "https://a.example/committed", "https://a.example/next"]);
  } finally { await h.close(); }
});

test("a new tab with no bridge.tabScope waits 500 ms in no scope, then is released and detached; a later bridge.tabScope puts it in its scope as a free tab", async () => {
  const h = await harness();
  try {
    await h.ready();
    const c = await h.connect("s1"), watcher = await h.connect("s1");
    const opener = await page(h, c);
    const created: string[] = [];
    watcher.on("Target.targetCreated", (p: any) => created.push(p.targetInfo.targetId));
    await watcher.send("Target.setDiscoverTargets", { discover: true });
    created.length = 0;
    const t0 = Date.now();
    const popup = h.fake.newTab("https://a.example/p", opener.tab, 1, 0, null); // the receiver gave it no scope
    await until(() => h.fake.sent("debugger.detach").some((r) => r.args[0] === popup.id), "the detach at the end of the wait", 2000);
    const waited = Date.now() - t0;
    assert.ok(waited >= TAB_SCOPE_WAIT_MS - 20 && waited < TAB_SCOPE_WAIT_MS + 400, `waited ${waited} ms`);
    assert.ok(h.fake.sent("bridge.release").some((r) => r.args[0] === popup.id), "released as a tab of no scope");
    assert.deepEqual([created, (await c.send("Target.getTargets")).targetInfos.length], [[], 1], "no connection saw it");
    // The receiver's event comes late: the tab joins the scope, free (it carries no debugger).
    h.fake.emit("bridge.tabScope", { tabId: popup.id, scope: "s1" });
    await until(() => created.includes(popup.targetId), "the late popup's announcement");
    const info = (await watcher.send("Target.getTargets")).targetInfos.find((x: any) => x.targetId === popup.targetId);
    assert.ok(info, "the scope sees it now");
  } finally { await h.close(); }
});

test("the relay keeps a bridge.tabScope for a tab that it does not know yet, and drops it at the tab's tabs.onRemoved", async () => {
  const h = await harness();
  try {
    await h.ready();
    const c = await h.connect("s1");
    await page(h, c);
    // A popup that closes while the receiver holds its tabs.onCreated gets none; its tabs.onRemoved goes as usual.
    h.fake.emit("bridge.tabScope", { tabId: 99, scope: "s1" });
    h.fake.emit("tabs.onRemoved", { tabId: 99, removeInfo: { windowId: 1, isWindowClosing: false } });
    await sleep(20);
    // Chrome never repeats a tab id in a run; this only shows that no stale scope stays: a tab 99 now waits in no scope.
    h.fake.tabs.set(99, { id: 99, windowId: 1, url: "about:blank", title: "", targetId: "T99", active: false });
    h.fake.emit("tabs.onCreated", { tab: h.fake.chromeTab(h.fake.tabs.get(99)!), attached: false, held: false });
    await sleep(TAB_SCOPE_WAIT_MS + 100);
    assert.ok(!(await c.send("Target.getTargets")).targetInfos.some((x: any) => x.targetId === "T99"));
    // Other events of a tab that the relay does not know yet are dropped (tabs.onUpdated, a CDP event).
    h.fake.emit("tabs.onUpdated", { tabId: 98, changeInfo: { url: "https://a.example/" }, tab: { id: 98 } });
    h.fake.emit("debugger.onEvent", { source: { tabId: 98 }, method: "Page.loadEventFired", params: {} });
    await sleep(20);
  } finally { await h.close(); }
});

test("tabs.onReplaced: the added tab takes the scope of the bridge.tabScope that comes right before it; with none, it is in no scope", async () => {
  const h = await harness();
  try {
    await h.ready();
    const c = await h.connect("s1");
    const p = await page(h, c);
    const swapped = c.waitForEvent("Target.attachedToTarget");
    const fresh = h.fake.replace(p.tab); // bridge.tabScope(added), then tabs.onReplaced
    assert.equal((await swapped).targetInfo.targetId, fresh.targetId, "the owner keeps the tab");
    // The receiver gives the added tab no scope (its old scope had no list): it is in no scope, and the old one is gone.
    const detached = c.waitForEvent("Target.detachedFromTarget");
    const added = { ...fresh, id: 77, targetId: "T77" };
    h.fake.tabs.delete(fresh.id); h.fake.tabs.set(77, added);
    h.fake.emit("tabs.onReplaced", { addedTabId: 77, removedTabId: fresh.id });
    await detached;
    await sleep(50);
    assert.deepEqual((await c.send("Target.getTargets")).targetInfos, []);
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ the receiver's map at each link up (C10, step 2)

test("at the link up the relay reads the receiver's map at once: an event between steps 2 and 3 applies on top, step 3 drops only step 2's tabs that are gone", async () => {
  const h = await harness();
  try {
    // Before the link up: tab 7 (s1) and tab 8 (s2) of the map, tab 9 of no scope (the operator's), and tab 42 of the
    // map that closed in the moment before step 3.
    const t7 = h.fake.newTab("https://a.example/7", undefined, 1, 0, "s1", true);
    const t8 = h.fake.newTab("https://a.example/8", undefined, 1, 0, "s2", true);
    const t9 = h.fake.newTab("https://a.example/9");
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const targetsBefore = () => [...h.fake.tabs.values()].map((t) => ({ id: t.targetId, tabId: t.id, type: "page", title: "", url: t.url, attached: false }));
    let snapshot: any[] | null = null;
    h.fake.op = async ({ op }) => {
      if (op === "bridge.tabScopes") { snapshot = targetsBefore(); return [{ tabId: t7.id, scope: "s1" }, { tabId: t8.id, scope: "s2" }, { tabId: 42, scope: "s1" }]; }
      // Step 3's answer as it was right after step 2; a later debugger.getTargets (the popup's target id) is Chrome's own.
      if (op === "debugger.getTargets" && snapshot) { const s = snapshot; snapshot = null; await gate; return s; }
      return undefined;
    };
    h.fake.line({ t: "link", up: true, version: "0.3.1" });
    h.fake.line({ t: "allowlist", lists: { a: ["a.example"] }, scopes: {}, default: "a" });
    await until(() => h.fake.sent("debugger.getTargets").length, "step 3");
    assert.deepEqual(await raw(h.url("s1")).then((r) => [r.status, r.body]), [503, NOT_READY.link], "no connection before the steps end");
    // Between steps 2 and 3: a popup of tab 7 (bridge.tabScope, then tabs.onCreated), and tab 8 closes.
    const popup = h.fake.newTab("https://a.example/pop", t7);
    h.fake.tabs.delete(t8.id);
    h.fake.emit("tabs.onRemoved", { tabId: t8.id, removeInfo: { windowId: 1, isWindowClosing: false } });
    await sleep(30);
    open();
    await until(() => h.relay.model.notReady() === null, "ready after the steps");
    const s1 = await h.connect("s1"), s2 = await h.connect("s2");
    const listed = (await s1.send("Target.getTargets")).targetInfos.map((x: any) => [x.targetId, x.attached]).sort();
    assert.deepEqual(listed, [[popup.targetId, false], [t7.targetId, false]].sort(), "the map's tab, free, and the popup that step 3 did not list");
    assert.deepEqual((await s2.send("Target.getTargets")).targetInfos, [], "the tab that closed between the steps");
    assert.ok(h.logs.some((l) => /1 tab\(s\) of the receiver's map are gone/.test(l)), h.logs.join("\n"));
    assert.ok(!listed.some(([id]) => id === t9.targetId), "a tab of no scope stays out");
    // The client of the scope attaches the free tab of before and drives it.
    const { sessionId } = await s1.send("Target.attachToTarget", { targetId: t7.targetId, flatten: true });
    await s1.send("Runtime.evaluate", { expression: "1" }, sessionId);
    assert.deepEqual(h.fake.sent("debugger.sendCommand", "Runtime.evaluate").at(-1)!.args[0], { tabId: t7.id });
  } finally { await h.close(); }
});

test("a failed bridge.tabScopes is logged and the relay goes on with no tab of an earlier link; the order of the steps is C10's", async () => {
  const h = await harness();
  try {
    h.fake.newTab("https://a.example/7", undefined, 1, 0, "s1", true);
    h.fake.op = ({ op }) => (op === "bridge.tabScopes" ? { error: "unknown op" } : undefined);
    await h.ready();
    assert.deepEqual(h.fake.requests.map((r) => r.op).filter((op) => ["bridge.info", "bridge.tabScopes", "debugger.getTargets", "debugger.detach"].includes(op)),
      ["bridge.info", "bridge.tabScopes", "debugger.getTargets"]);
    assert.ok(h.logs.some((l) => /bridge\.tabScopes at the link up failed: unknown op/.test(l)), h.logs.join("\n"));
    const c = await h.connect("s1");
    assert.deepEqual((await c.send("Target.getTargets")).targetInfos, []);
    assert.deepEqual(bridgeV.requests.find((r: any) => r.req.op === "bridge.tabScopes").req.args, []);
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ layer 1: the refusal of off-list navigations

test("two scopes with two lists: each scope's own list loads, the other's is refused before any bridge request; a new line moves the refusals", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const a = await h.connect("sa"), b = await h.connect("sb");
    const pa = await page(h, a), pb = await page(h, b);
    const nav = (c: CDPConnection, sid: string, url: string) => failure(c.send("Page.navigate", { url }, sid));
    assert.equal(await nav(a, pa.sessionId, "https://a.example/x"), "no error");
    assert.equal(await nav(a, pa.sessionId, "https://www.a.example/x"), "no error");
    assert.equal(await nav(b, pb.sessionId, "https://b.example/x"), "no error");
    const before = h.fake.requests.length;
    assert.equal(await nav(a, pa.sessionId, "https://b.example/x"), "Not allowed: b.example is not on the allowlist");
    assert.equal(await nav(b, pb.sessionId, "https://a.example/x"), "Not allowed: a.example is not on the allowlist");
    assert.equal(await failure(a.send("Page.navigate", { url: "https://b.example/", frameId: pa.targetId }, pa.sessionId)), "Not allowed: b.example is not on the allowlist");
    assert.equal(await failure(a.send("Target.createTarget", { url: "https://b.example/" })), "Not allowed: b.example is not on the allowlist");
    assert.equal(await failure(b.send("Target.createTarget", { url: "http://a.example:8080/" })), "Not allowed: a.example is not on the allowlist");
    assert.deepEqual(h.fake.requests.slice(before), [], "no refused call reached the bridge");
    // A frame's navigation, data: and about:blank pass (O11).
    assert.equal(await failure(a.send("Page.navigate", { url: "https://b.example/", frameId: "F2" }, pa.sessionId)), "no error");
    assert.equal(await nav(a, pa.sessionId, "data:text/html,x"), "no error");
    // The daemon gives scope sa list b: the refusals follow the new line.
    h.fake.line({ ...TWO, scopes: { sa: "b", sb: "b" } });
    await until(() => h.relay.model.refuse("sa") === null, "the new line");
    assert.equal(await nav(a, pa.sessionId, "https://b.example/y"), "no error");
    assert.equal(await nav(a, pa.sessionId, "https://a.example/y"), "Not allowed: a.example is not on the allowlist");
  } finally { await h.close(); }
});

test("layer 1 in the policy: the main frame and a new tab's URL only, http(s) and blob: inner hosts, a scope with no list refuses every host", () => {
  const list = ["a.example"];
  assert.equal(offList("Page.navigate", { url: "https://b.example/" }, list, "T1"), "b.example");
  assert.equal(offList("Page.navigate", { url: "https://b.example/", frameId: "T1" }, list, "T1"), "b.example");
  assert.equal(offList("Page.navigate", { url: "https://b.example/", frameId: "F2" }, list, "T1"), null, "a frame");
  assert.equal(offList("Page.navigate", { url: "https://b.example/" }, list, undefined), null, "a child session, or no page session");
  assert.equal(offList("Page.navigate", { url: "https://b.example/", frameId: "F2" }, list, null), "b.example", "a tab whose target id is not known: every navigation is its main frame's");
  assert.equal(offList("Page.navigate", { url: "blob:https://b.example/1b2c" }, list, "T1"), "b.example");
  assert.equal(offList("Page.navigate", { url: "blob:https://a.example/1b2c" }, list, "T1"), null);
  assert.equal(offList("Page.navigate", { url: "HTTPS://WWW.A.EXAMPLE/" }, list, "T1"), null, "the URL's host, lowercased");
  assert.equal(offList("Page.navigate", { url: "data:text/html,x" }, list, "T1"), null);
  assert.equal(offList("Page.navigate", { url: "about:blank" }, list, "T1"), null);
  assert.equal(offList("Page.navigate", { url: "https://a.example/" }, null, "T1"), "a.example", "a scope with no list");
  assert.equal(offList("Page.navigate", { url: "https://a.example/" }, [], "T1"), "a.example", "an empty list: about:blank only");
  assert.equal(offList("Target.createTarget", { url: "https://b.example/" }, list, undefined), "b.example");
  assert.equal(offList("Target.createTarget", { url: "" }, list, undefined), null);
  assert.equal(offList("Target.createTarget", {}, list, undefined), null);
  assert.equal(offList("Page.reload", {}, list, "T1"), null, "other actions: DNR and the receiver's guard");
});

test("layer 1 in the policy: a client's own request and a paused request's new URL off the scope's list, on any session", () => {
  const list = ["a.example"];
  for (const main of ["T1", null, undefined]) {
    assert.equal(offList("Network.loadNetworkResource", { frameId: "F2", url: "https://b.example/v.mp4" }, list, main), "b.example");
    assert.equal(offList("Network.loadNetworkResource", { frameId: "F2", url: "https://sub.a.example/v.mp4" }, list, main), null);
    assert.equal(offList("Fetch.continueRequest", { requestId: "r1", url: "blob:https://b.example/1b2c" }, list, main), "b.example");
    assert.equal(offList("Fetch.continueRequest", { requestId: "r1", url: "https://a.example/x" }, list, main), null);
    assert.equal(offList("Fetch.continueRequest", { requestId: "r1" }, list, main), null, "the paused request's own URL");
    assert.equal(offList("Fetch.continueRequest", { requestId: "r1", url: "data:text/plain,x" }, list, main), null);
  }
  assert.equal(offList("Network.loadNetworkResource", { url: "https://a.example/" }, null, "T1"), "a.example", "a scope with no list");
});

// ------------------------------------------------------------------ grants and content settings per scope

test("grants per scope: no origin covers the scope's own list; an origin off it is refused; each line sets again the grants that their own scope's list still covers", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    await until(() => h.fake.sent("contentSettings.set").length === 2, "automatic downloads for every entry of every list");
    assert.deepEqual(h.fake.sent("contentSettings.set").map((r) => r.args[1].primaryPattern).sort(), ["*://*.a.example/*", "*://*.b.example/*"]);
    const a = await h.connect("sa"), b = await h.connect("sb");
    const mark = h.fake.requests.length;
    await a.send("Browser.grantPermissions", { permissions: ["geolocation"] });
    await b.send("Browser.grantPermissions", { permissions: ["notifications"], origin: "https://b.example" });
    assert.equal(await failure(a.send("Browser.grantPermissions", { permissions: ["geolocation"], origin: "https://b.example" })), "Not allowed: b.example is not on the allowlist");
    assert.deepEqual(h.fake.requests.slice(mark).filter((r) => r.op === "contentSettings.set").map((r) => r.args),
      [["location", { primaryPattern: "*://*.a.example/*", setting: "allow" }], ["notifications", { primaryPattern: "https://b.example/*", setting: "allow" }]]);
    // The line gives sa list b: sa's grant for a.example is not set again; sb's grant stays.
    const from = h.fake.requests.length;
    h.fake.line({ ...TWO, scopes: { sa: "b", sb: "b" } });
    await until(() => h.fake.requests.slice(from).filter((r) => r.op === "contentSettings.clear").length === 6, "the rebuild of the six types");
    await sleep(30);
    assert.deepEqual(h.fake.requests.slice(from).filter((r) => r.op === "contentSettings.set").map((r) => [r.args[0], r.args[1].primaryPattern]).sort(),
      [["automaticDownloads", "*://*.a.example/*"], ["automaticDownloads", "*://*.b.example/*"], ["notifications", "https://b.example/*"]]);
  } finally { await h.close(); }
});

// ------------------------------------------------------------------ review-58: answers and lines in one read, closed connections

/** A bridge request that the fake receiver holds (no answer) until the test writes its res. */
async function held(h: Harness, op: string) {
  return until(() => h.fake.requests.find((r) => r.op === op), op);
}
const res = (id: string, data: unknown) => JSON.stringify({ t: "res", ch: "bridge", id, ok: true, data });

test("step 2: when the bridge.tabScopes answer and a line that gives the scope no list come in one read, the tab never joins the scope", async () => {
  for (const ended of [false, true]) {
    const h = await harness();
    try {
      // Tab 7 of scope z: the receiver's sweep took it out of its scope (an orphan: still open, getTargets lists it).
      const t = h.fake.newTab("https://z.example/secret");
      h.fake.op = ({ op }) => (op === "bridge.tabScopes" ? new Promise(() => {}) : undefined);
      h.fake.line({ t: "link", up: true, version: "0.3.1" });
      const req = await held(h, "bridge.tabScopes");
      h.fake.op = () => undefined;
      if (ended) h.fake.line({ t: "end_scope", scope: "z" });
      const line = JSON.stringify({ t: "allowlist", lists: { a: ["a.example"] }, scopes: ended ? { z: "a" } : { s1: "a" }, default: null });
      // One read of the relay's standard input: the answer resolves step 2, and the line applies before step 2 goes on.
      h.fake.input.write(ended ? `${res(req.id, [{ tabId: t.id, scope: "z" }])}\n` : `${res(req.id, [{ tabId: t.id, scope: "z" }])}\n${line}\n`);
      if (ended) { await sleep(20); h.fake.input.write(`${line}\n`); }
      await until(() => h.relay.model.notReady() === null, "ready");
      // A later line names z again (a new session z, after C4's rule 2): it never sees the old session's tab.
      h.fake.line({ t: "allowlist", lists: { a: ["a.example"], zl: ["z.example"] }, scopes: { s1: "a", z: "zl" }, default: null });
      await until(() => h.relay.model.refuse("z") === null, "z admitted");
      const c = await h.connect("z");
      assert.deepEqual((await c.send("Target.getTargets")).targetInfos, [], `ended ${ended}: a new session z sees no tab of the old session z`);
    } finally { await h.close(); }
  }
});

test("Target.createTarget: when the windows.create answer and a line that drops the scope come in one read, the new tab never joins the scope", async () => {
  for (const ended of [false, true]) {
    const h = await harness();
    try {
      await h.ready(TWO);
      const c = await h.connect("sb");
      h.fake.op = ({ op }) => (op === "windows.create" ? new Promise(() => {}) : undefined);
      const answer = c.send("Target.createTarget", { url: "about:blank" }).then(() => "a target", (e: Error) => e.message);
      const req = await held(h, "windows.create");
      h.fake.op = () => undefined;
      // The receiver created tab 50 (the sweep's close of it is held, so it stays open, in its orphan set).
      h.fake.tabs.set(50, { id: 50, windowId: 20, url: "https://b.example/secret", title: "secret", targetId: "T50", active: true });
      const created = JSON.stringify({ t: "ev", ch: "bridge", ev: "tabs.onCreated", tab: { id: 50, windowId: 20, url: "about:blank" }, attached: false, held: false });
      const drop = ended ? JSON.stringify({ t: "end_scope", scope: "sb" }) : JSON.stringify({ ...TWO, scopes: { sa: "a" } });
      h.fake.input.write(`${res(req.id, { id: 20, state: "normal", focused: false, tabs: [{ id: 50, windowId: 20, url: "about:blank" }] })}\n${created}\n${drop}\n`);
      assert.notEqual(await Promise.race([answer, sleep(3000).then(() => "pending")]), "a target");
      await sleep(TAB_SCOPE_WAIT_MS + 100);
      h.fake.line(TWO); // a later session sb (after rule 2's line without it)
      await until(() => h.relay.model.refuse("sb") === null, "sb named again");
      const later = await h.connect("sb");
      assert.deepEqual((await later.send("Target.getTargets")).targetInfos, [], `ended ${ended}`);
    } finally { await h.close(); }
  }
});

test("a connection that the model closed (end_scope, or a line without its list) gets no answer and reaches no bridge, also while its close handshake runs", async () => {
  for (const how of ["end_scope", "line"]) {
    const h = await harness();
    try {
      await h.ready(TWO);
      const ws = new WebSocket(h.url("sb"));
      try {
        await new Promise((r) => ws.once("open", r));
        // The client does not read the close frame: its socket is paused, so it is still OPEN on its side.
        (ws as any)._socket.pause();
        h.fake.line(how === "end_scope" ? { t: "end_scope", scope: "sb" } : { ...TWO, scopes: { sa: "a" } });
        await sleep(100);
        const from = h.fake.requests.length;
        ws.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: "https://b.example/x" } }));
        ws.send(JSON.stringify({ id: 2, method: "Browser.grantPermissions", params: { permissions: ["geolocation"] } }));
        await sleep(300);
        assert.deepEqual(h.fake.requests.slice(from).map((r) => r.op), [], how);
      } finally { ws.terminate(); }
    } finally { await h.close(); }
  }
});

test("step 3 drops a gone entry of step 2: a later end_scope sends no tabs.remove for it", async () => {
  const h = await harness();
  try {
    const t7 = h.fake.newTab("https://a.example/7", undefined, 1, 0, "s1", true);
    // Tab 42 of the receiver's map closed before step 3: debugger.getTargets does not list it.
    h.fake.op = ({ op }) => (op === "bridge.tabScopes" ? [{ tabId: t7.id, scope: "s1" }, { tabId: 42, scope: "s1" }] : undefined);
    await h.ready();
    h.fake.op = () => undefined;
    const from = h.fake.requests.length;
    h.fake.line({ t: "end_scope", scope: "s1" });
    await until(() => h.fake.requests.slice(from).some((r) => r.op === "tabs.remove"), "the removal");
    await sleep(50);
    assert.deepEqual(h.fake.requests.slice(from).filter((r) => r.op === "tabs.remove").map((r) => r.args[0]), [t7.id]);
  } finally { await h.close(); }
});

test("a line drops the kept bridge.tabScope of a scope that it gives no list: the tab's later tabs.onCreated waits in no scope", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    // The receiver's bridge.tabScope of a popup comes before its tabs.onCreated; then a line drops sb.
    h.fake.emit("bridge.tabScope", { tabId: 60, scope: "sb" });
    h.fake.line({ ...TWO, scopes: { sa: "a" } });
    await sleep(20);
    h.fake.tabs.set(60, { id: 60, windowId: 1, url: "https://b.example/p", title: "", targetId: "T60", active: true });
    h.fake.emit("tabs.onCreated", { tab: h.fake.chromeTab(h.fake.tabs.get(60)!), attached: false, held: false });
    await sleep(TAB_SCOPE_WAIT_MS + 100);
    h.fake.line(TWO); // a later session sb
    await until(() => h.relay.model.refuse("sb") === null, "sb named again");
    const later = await h.connect("sb");
    assert.deepEqual((await later.send("Target.getTargets")).targetInfos, []);
  } finally { await h.close(); }
});

test("the URL of a new tab is checked again before its navigation: a line that moved the scope's list during the hold stops it", async () => {
  const h = await harness();
  try {
    await h.ready(TWO);
    const c = await h.connect("sa");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const attached = c.waitForEvent("Target.attachedToTarget");
    await c.send("Target.createTarget", { url: "https://a.example/x" });
    const ev = await attached;
    // During the hold the daemon gives scope sa list b.
    h.fake.line({ ...TWO, scopes: { sa: "b", sb: "b" } });
    await until(() => h.relay.model.refuse("sa") === null, "the new line");
    await c.send("Runtime.runIfWaitingForDebugger", {}, ev.sessionId);
    await sleep(100);
    assert.deepEqual(h.fake.sent("debugger.sendCommand", "Page.navigate"), [], "no navigation off the scope's new list");
    assert.ok(h.logs.some((l) => /a\.example is not on the allowlist/.test(l)), h.logs.join("\n"));
  } finally { await h.close(); }
});

test("at a link up, a bridge.info that fails (timeout) is tried again a few times; then the relay gets ready, or it stays not connected with a log line", async () => {
  for (const fails of [2, 9]) {
    const h = await harness();
    try {
      let n = 0;
      h.fake.op = ({ op }) => (op === "bridge.info" && n++ < fails ? { error: "timeout" } : undefined);
      h.fake.line({ t: "link", up: true, version: "0.3.1" });
      h.fake.line(LINE);
      if (fails === 2) await until(() => h.relay.model.notReady() === null, "ready after the retries", 8000);
      else {
        await until(() => h.logs.some((l) => /bridge\.info failed .*gives up/.test(l)), "the last try", 8000);
        assert.equal(h.relay.model.notReady(), NOT_READY.link);
      }
      assert.ok(h.fake.sent("bridge.info").length <= 4, `at most 4 tries, not ${h.fake.sent("bridge.info").length}`);
    } finally { await h.close(); }
  }
});

// ------------------------------------------------------------------ a scope's addresses (C4, the IP addresses of a list)

// The receiver 0.3.32's cases marked "feature": "addresses" of chrome-extension's test/vectors/scopes.json, as they read
// on its branch of that receiver (not merged yet). The pin of the merged commit copies its vectors, and this test then
// reads them there.
const RECEIVER_ADDRESS_CASES: any[] = [
  {"note":"A list-shaped object with addresses (C4, addresses; the operator's own case): a local scope that this object names with a list gets its addresses, IPv4 and IPv6 in the canonical form of C5; another scope of the same list gets none.","feature":"addresses","in":{"lists":{"home":["example.com"]},"scopes":{"md-lead":"home","md-two":"home"},"default":null,"operator":"*","addresses":{"md-lead":["10.0.1.1","127.0.0.1","::1","fd00::10:1"]}},"applies":{"lists":{"home":["example.com"]},"scopes":{"md-lead":"home","md-two":"home"},"default":null,"operator":"*","addresses":{"md-lead":["10.0.1.1","127.0.0.1","::1","fd00::10:1"]}},"refused":0,"listOf":{"md-lead":"home","md-two":"home"}},
  {"note":"A key applies only for a local scope that this object's scopes names and that has a list in it (a list name of lists, or \"*\" that applies). Each other key counts 1, and 1 more for each entry of its array: a scope with null, a scope whose list is not in lists, a scope that scopes does not name (also when default gives it a list), a remote scope, a scope whose \"*\" fails closed, the key operator (the marked tabs never get addresses), and a name of no scope. The scopes, lists and default apply as before.","feature":"addresses","in":{"lists":{"md":["a.example"]},"scopes":{"md-lead":"md","md-none":null,"md-gone":"nolist","linux/web-1":"md","md-star":"*"},"default":"md","addresses":{"md-lead":["10.0.1.1"],"md-none":["10.0.1.2"],"md-gone":["10.0.1.3","10.0.1.4"],"md-new":["10.0.1.5"],"linux/web-1":["10.0.1.6"],"md-star":["10.0.1.7"],"operator":["10.0.1.8"],"bad name":"10.0.1.9"}},"applies":{"lists":{"md":["a.example"]},"scopes":{"md-lead":"md","md-none":null,"md-gone":"nolist","linux/web-1":"md","md-star":null},"default":"md","operator":null,"addresses":{"md-lead":["10.0.1.1"]}},"refused":15,"listOf":{"md-lead":"md","md-new":"md","linux/web-1":"md","md-star":null}},
  {"note":"A value applies only when it is an array of at most 32 entries, each once; else it counts 1, and 1 more for each entry of its array, and none applies for that scope. An entry that is not a canonical address (C5: normalizeAddress gives it back unchanged) is left out and counts 1; the other entries apply. An empty array applies as none.","feature":"addresses","in":{"lists":{"md":["a.example"]},"scopes":{"s-text":"md","s-33":"md","s-32":"md","s-twice":"md","s-mixed":"md","s-empty":"md"},"default":null,"addresses":{"s-text":"10.0.1.1","s-33":["10.0.0.1","10.0.0.2","10.0.0.3","10.0.0.4","10.0.0.5","10.0.0.6","10.0.0.7","10.0.0.8","10.0.0.9","10.0.0.10","10.0.0.11","10.0.0.12","10.0.0.13","10.0.0.14","10.0.0.15","10.0.0.16","10.0.0.17","10.0.0.18","10.0.0.19","10.0.0.20","10.0.0.21","10.0.0.22","10.0.0.23","10.0.0.24","10.0.0.25","10.0.0.26","10.0.0.27","10.0.0.28","10.0.0.29","10.0.0.30","10.0.0.31","10.0.0.32","10.0.0.33"],"s-32":["10.0.0.1","10.0.0.2","10.0.0.3","10.0.0.4","10.0.0.5","10.0.0.6","10.0.0.7","10.0.0.8","10.0.0.9","10.0.0.10","10.0.0.11","10.0.0.12","10.0.0.13","10.0.0.14","10.0.0.15","10.0.0.16","10.0.0.17","10.0.0.18","10.0.0.19","10.0.0.20","10.0.0.21","10.0.0.22","10.0.0.23","10.0.0.24","10.0.0.25","10.0.0.26","10.0.0.27","10.0.0.28","10.0.0.29","10.0.0.30","10.0.0.31","10.0.0.32"],"s-twice":["10.0.1.1","10.0.1.1"],"s-mixed":["10.0.1.1","[::1]","FE80::1","010.0.1.1","10.0.1.1:80","10.0.0.0/8","example.com",5,null,"fe80::1","::ffff:a00:101"],"s-empty":[]}},"applies":{"lists":{"md":["a.example"]},"scopes":{"s-text":"md","s-33":"md","s-32":"md","s-twice":"md","s-mixed":"md","s-empty":"md"},"default":null,"operator":null,"addresses":{"s-32":["10.0.0.1","10.0.0.2","10.0.0.3","10.0.0.4","10.0.0.5","10.0.0.6","10.0.0.7","10.0.0.8","10.0.0.9","10.0.0.10","10.0.0.11","10.0.0.12","10.0.0.13","10.0.0.14","10.0.0.15","10.0.0.16","10.0.0.17","10.0.0.18","10.0.0.19","10.0.0.20","10.0.0.21","10.0.0.22","10.0.0.23","10.0.0.24","10.0.0.25","10.0.0.26","10.0.0.27","10.0.0.28","10.0.0.29","10.0.0.30","10.0.0.31","10.0.0.32"],"s-mixed":["10.0.1.1","fe80::1","::ffff:a00:101"],"s-empty":[]}},"refused":46,"listOf":{"s-32":"md","s-mixed":"md"}},
  {"note":"A repo-shaped object (C4, the repo profiles): a local scope with \"*\" takes addresses too; a value that is not an array counts 1.","feature":"addresses","in":{"lists":{},"scopes":{"web-1":"*","web-2":"*"},"default":null,"operator":"*","exclude":[],"addresses":{"web-1":["10.0.1.1","::1"],"web-2":"10.0.1.1"}},"applies":{"lists":{},"scopes":{"web-1":"*","web-2":"*"},"default":null,"operator":"*","addresses":{"web-1":["10.0.1.1","::1"]}},"refused":1,"listOf":{"web-1":"*","web-2":"*"}},
  {"note":"A blanket-shaped object (the blanket Chrome's link) never applies addresses: the blanket stays public-only. Its key counts 1 and 1 for its entry.","feature":"addresses","in":{"lists":{},"scopes":{"blanket-1":"*"},"default":null,"addresses":{"blanket-1":["10.0.1.1"]}},"applies":{"lists":{},"scopes":{"blanket-1":"*"},"default":null,"operator":null,"addresses":{}},"refused":2,"listOf":{"blanket-1":"*"}},
  {"note":"An addresses that is not an object counts 1, and none applies.","feature":"addresses","in":{"lists":{"md":["a.example"]},"scopes":{"md-lead":"md"},"default":null,"addresses":["10.0.1.1"]},"applies":{"lists":{"md":["a.example"]},"scopes":{"md-lead":"md"},"default":null,"operator":null,"addresses":{}},"refused":1,"listOf":{"md-lead":"md"}},
  {"note":"A scopes that is not an object names no scope, so each key of addresses counts (here 1 and 1 for its entry), beside the 1 of scopes.","feature":"addresses","in":{"lists":{"md":["a.example"]},"scopes":"md-lead","default":null,"addresses":{"md-lead":["10.0.1.1"]}},"applies":{"lists":{"md":["a.example"]},"scopes":{},"default":null,"operator":null,"addresses":{}},"refused":3,"listOf":{"md-lead":null}},
];

const omit = (o: Record<string, unknown>, k: string) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));

test("the relay's parse of a line's addresses is the receiver's twin (its scopes.json cases of the feature addresses): what applies and the count in refused; without the option the key is ignored with no count", () => {
  assert.equal(RECEIVER_ADDRESS_CASES.length, 7);
  for (const v of RECEIVER_ADDRESS_CASES) {
    assert.equal(v.feature, "addresses");
    const opts = { remote: true, repo: repoLine(v) };
    const s = parseScopes(v.in, { ...opts, addresses: true });
    assert.deepEqual(Object.fromEntries(s.addresses), v.applies.addresses ?? {}, `addresses: ${v.note}`);
    assert.deepEqual(Object.fromEntries(s.lists), v.applies.lists, `lists: ${v.note}`);
    assert.deepEqual(Object.fromEntries(s.scopes), v.applies.scopes, `scopes: ${v.note}`);
    assert.equal(s.refused, v.refused, `refused: ${v.note}`);
    for (const [scope, list] of Object.entries(v.listOf ?? {})) assert.equal(s.listOf(scope), list, `the list of ${scope}: ${v.note}`);
    for (const [scope, a] of Object.entries(v.applies.addresses ?? {})) assert.deepEqual(s.addressesOf(scope), a);
    // Without the feature: as the object with no key addresses.
    const plain = parseScopes(v.in, opts), bare = parseScopes(omit(v.in, "addresses"), opts);
    assert.deepEqual([plain.addresses.size, plain.refused, Object.fromEntries(plain.scopes), Object.fromEntries(plain.lists)], [0, bare.refused, Object.fromEntries(bare.scopes), Object.fromEntries(bare.lists)], `no option: ${v.note}`);
  }
  // A remote scope never gets addresses, also in the service's model with remote scopes; a scope that default gives a list gets none.
  const s = parseScopes({ lists: { md: ["a.example"] }, scopes: { "box/s": "md", lead: "md" }, default: "md", addresses: { "box/s": ["10.0.1.1"], lead: ["10.0.1.2"], other: ["10.0.1.3"] } }, { remote: true, namedOnly: true, addresses: true });
  assert.deepEqual([Object.fromEntries(s.addresses), s.refused], [{ lead: ["10.0.1.2"] }, 4]);
});

/** Two scopes of one list; sa holds two addresses. */
const ADDR = { t: "allowlist", lists: { a: ["a.example"] }, scopes: { sa: "a", sb: "a" }, default: null, addresses: { sa: ["10.0.1.1", "::1"] } };

test("layer 1 with a scope's addresses: a tab of the scope opens each of them (exact match, every port, http and https), and only them; another scope of the same list, a relay without the option and a line without the key refuse them; a grant stays names only", async () => {
  const h = await harness({ addresses: true });
  try {
    await h.ready(ADDR);
    const a = await h.connect("sa"), b = await h.connect("sb");
    const pa = await page(h, a), pb = await page(h, b);
    const nav = (c: CDPConnection, sid: string, url: string) => failure(c.send("Page.navigate", { url }, sid));
    for (const url of ["http://10.0.1.1/", "https://10.0.1.1:8443/admin?x=1", "http://user@10.0.1.1/", "http://0x0a000101/", "http://[::1]:8080/", "http://[0:0:0:0:0:0:0:1]/", "https://a.example/"])
      assert.equal(await nav(a, pa.sessionId, url), "no error", url);
    const before = h.fake.requests.length;
    for (const [url, host] of [["http://10.0.1.10/", "10.0.1.10"], ["http://[::ffff:10.0.1.1]/", "[::ffff:a00:101]"], ["http://127.0.0.1/", "127.0.0.1"]])
      assert.equal(await nav(a, pa.sessionId, url), `Not allowed: ${host} is not on the allowlist`, url);
    assert.equal(await nav(b, pb.sessionId, "http://10.0.1.1/"), "Not allowed: 10.0.1.1 is not on the allowlist", "another scope of the same list");
    assert.equal(await failure(b.send("Target.createTarget", { url: "http://10.0.1.1/" })), "Not allowed: 10.0.1.1 is not on the allowlist");
    assert.equal(await failure(b.send("Network.loadNetworkResource", { frameId: "F2", url: "http://10.0.1.1/x" }, pb.sessionId)), "Not allowed: 10.0.1.1 is not on the allowlist");
    assert.deepEqual(h.fake.requests.slice(before).filter((r: any) => r.op !== "daemon.blocked"), [], "no refused call reached Chrome");
    assert.equal(await failure(a.send("Network.loadNetworkResource", { frameId: "F2", url: "http://10.0.1.1/v.mp4" }, pa.sessionId)), "no error");
    const creates = h.fake.sent("windows.create").length;
    await a.send("Target.createTarget", { url: "http://10.0.1.1:3000/" });
    assert.equal(h.fake.sent("windows.create").length, creates + 1, "a new tab of the address");
    // A permission grant stays names only; type_secret's port takes the scope's addresses, the act's port names only.
    assert.equal(await failure(a.send("Browser.grantPermissions", { permissions: ["geolocation"], origin: "http://10.0.1.1" })), "Not allowed: 10.0.1.1 is not on the allowlist");
    assert.deepEqual([h.relay.model.typePort().addresses("sa"), h.relay.model.typePort().addresses("sb")], [["10.0.1.1", "::1"], []]);
    assert.deepEqual([Object.hasOwn(h.relay.model.actPort(), "addresses"), h.relay.model.actPort().entries("sa")], [false, ["a.example"]]);
    // A line without the key: no address.
    h.fake.line(omit(ADDR, "addresses"));
    let m = "no error";
    for (let i = 0; i < 200 && m === "no error"; i++) { m = await nav(a, pa.sessionId, "http://10.0.1.1/"); if (m === "no error") await sleep(5); }
    assert.equal(m, "Not allowed: 10.0.1.1 is not on the allowlist");
  } finally { await h.close(); }
  const old = await harness();
  try {
    await old.ready(ADDR);
    const a = await old.connect("sa");
    const pa = await page(old, a);
    assert.equal(await failure(a.send("Page.navigate", { url: "http://10.0.1.1/" }, pa.sessionId)), "Not allowed: 10.0.1.1 is not on the allowlist", "the relay of the old path ignores the key");
  } finally { await old.close(); }
});

test("the relay's navigation of a new tab after the hold goes to the scope's address; a line that drops the address during the hold stops it", async () => {
  const h = await harness({ addresses: true });
  try {
    await h.ready(ADDR);
    const c = await h.connect("sa");
    await c.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    let attached = c.waitForEvent("Target.attachedToTarget");
    await c.send("Target.createTarget", { url: "http://10.0.1.1/x" });
    let ev = await attached;
    await c.send("Runtime.runIfWaitingForDebugger", {}, ev.sessionId);
    await until(() => h.fake.sent("debugger.sendCommand", "Page.navigate").some((r) => r.args[2]?.url === "http://10.0.1.1/x"), "the new tab's navigation to the address");
    attached = c.waitForEvent("Target.attachedToTarget");
    await c.send("Target.createTarget", { url: "http://[::1]/y" });
    ev = await attached;
    h.fake.line(omit(ADDR, "addresses"));
    await until(() => h.relay.model.refuse("sa") === null, "the new line");
    await sleep(50);
    await c.send("Runtime.runIfWaitingForDebugger", {}, ev.sessionId);
    await sleep(100);
    assert.ok(!h.fake.sent("debugger.sendCommand", "Page.navigate").some((r) => r.args[2]?.url === "http://[::1]/y"), "no navigation to an address that the scope lost");
    assert.ok(h.logs.some((l) => /\[::1\] is not on the allowlist/.test(l)), h.logs.join("\n"));
  } finally { await h.close(); }
});

test("the blanket stays public-only: a blanket line's addresses apply to no scope, and the blanket scope's tab gets the blanket text for the address", { timeout: 30_000 }, async () => {
  const blanketFake = new FakeReceiver();
  const h = await harness({ addresses: true, blanket: { transport: transportOf(blanketFake), scope: () => "bl" } } as any);
  try {
    await h.ready({ t: "allowlist", lists: { a: ["a.example"] }, scopes: { s1: "a" }, default: null });
    blanketFake.line({ t: "link", up: true, version: "0.3.32" });
    blanketFake.line({ t: "allowlist", lists: {}, scopes: { bl: "*" }, default: null, operator: null, exclude: [], addresses: { bl: ["10.0.1.1"] } });
    await until(() => h.relay.blanketModel!.notReady() === null, "the blanket model to be ready");
    const bl = await CDPConnection.connect(h.url("bl"));
    try {
      const m = await failure(bl.send("Target.createTarget", { url: "http://10.0.1.1/" }));
      assert.equal(m, BLANKET_TEXT.notPublic("10.0.1.1"));
      assert.equal(blanketFake.sent("windows.create").length, 0);
      assert.ok(h.logs.some((l) => l.includes("blanket: relay: the allowlist line has 2 refused item(s)")), h.logs.join("\n"));
    } finally { await bl.close(); }
  } finally { blanketFake.input.end(); await h.close(); }
});
