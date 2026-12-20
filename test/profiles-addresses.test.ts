// A scope's addresses on the repo profiles' links (C12, the scopes that get addresses; C4, the IP addresses of a list):
// a repo profile's set_scopes and the model's line give each local session's scope its list's addresses, only while the
// profile's receiver lists the feature `addresses`; the jobs profile, a program's and a travel's never get any; the
// push reads the addresses at each call, so a list change goes at once. Fakes of the profile's port and of the registry.

import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { ProfilePart, RECEIVER_REPO_SCOPES, type ProfilePort, type ProfileScope } from "../src/service/profiles/part.ts";
import { RepoProfilesPart } from "../src/service/profiles/wiring.ts";
import type { Profiles } from "../src/service/profiles/registry.ts";
import type { ReceiverEvents } from "../src/service/receiver.ts";
import { listKey } from "../src/service/profiles/key.ts";

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

/** A profile's port that answers each set_scopes ok and keeps the bodies and the lines. */
function fakePort(features: string[]) {
  const bodies: any[] = [], lines: any[] = [];
  let events!: ReceiverEvents;
  const feats = new Set(features);
  const port = {
    attach: (e: ReceiverEvents) => { events = e; }, isUp: () => true, features: () => feats,
    request: async (_op: string, body: Record<string, unknown>) => { bodies.push(JSON.parse(JSON.stringify(body))); return { rules: 1, closed: 0, refused: 0 }; },
    allowlist: (line: object) => { lines.push(JSON.parse(JSON.stringify(line))); }, endScope: () => {},
  } as unknown as ProfilePort;
  return { port, bodies, lines, feats, up: () => events.up() };
}

function part(key: string, features: string[], o: { scopesFeature?: string } = {}) {
  const p = fakePort(features);
  const pp = new ProfilePart({ key, chrome: { running: () => true, chromeId: () => null, display: () => null, start: async () => {}, stop: async () => false }, port: p.port,
    model: () => null, log: () => {}, event: () => {}, use: () => ({ inUse: false, quietFor: Infinity }), idleMs: () => Infinity, exclude: () => ["mybox"], ...o });
  p.up();
  return { ...p, part: pp };
}

const A1: ProfileScope = { scope: "a1", roots: [{ pid: 101, start: 5 }], addresses: ["127.0.0.1", "::1"] };
const A2: ProfileScope = { scope: "a2", roots: [] };

test("a repo profile's set_scopes and line: the addresses of each scope that has some, only while the receiver lists the feature addresses; no key without it or with no address", async () => {
  const on = part("acme.web", [RECEIVER_REPO_SCOPES, "addresses"]);
  on.part.push([A1, A2]);
  await settle();
  const body = on.bodies.at(-1);
  assert.deepEqual(body, { lists: {}, scopes: { a1: "*", a2: "*" }, default: null, operator: "*", exclude: ["mybox"], addresses: { a1: ["127.0.0.1", "::1"] } });
  assert.deepEqual(on.lines.at(-1), { t: "allowlist", ...body, roots: { a1: [{ pid: 101, start: 5 }] } }, "the model's line holds the same addresses");
  on.part.push([{ ...A1, addresses: [] }, A2]);
  await settle();
  assert.equal(Object.hasOwn(on.bodies.at(-1), "addresses"), false, "no key with no address");
  assert.equal(Object.hasOwn(on.lines.at(-1), "addresses"), false);
  const off = part("acme.web", [RECEIVER_REPO_SCOPES]);
  off.part.push([A1, A2]);
  await settle();
  assert.deepEqual(off.bodies.at(-1), { lists: {}, scopes: { a1: "*", a2: "*" }, default: null, operator: "*", exclude: ["mybox"] }, "a receiver without the feature gets no key");
  assert.equal(Object.hasOwn(off.lines.at(-1), "addresses"), false, "and the model's line none: the address stays blocked");
  await Promise.all([on.part.shutdown(), off.part.shutdown()]);
});

test("the jobs profile and a program's profile (list-shaped) never get addresses, also when a scope carries some; a travel's link only with its own scopes, which carry none", async () => {
  for (const key of ["jobs", "prog-0123456789abcdef"]) {
    const p = part(key, [RECEIVER_REPO_SCOPES, "addresses"]);
    p.part.push([{ scope: "jobs/linkedin", roots: [], list: { name: "jobs_linkedin", hosts: ["linkedin.com"] }, addresses: ["10.0.1.1"] }]);
    await settle();
    assert.deepEqual(p.bodies.at(-1), { lists: { jobs_linkedin: ["linkedin.com"] }, scopes: { "jobs/linkedin": "jobs_linkedin" }, default: null, operator: "*" }, key);
    assert.equal(listKey(key), false, `${key}: no list's addresses`);
    await p.part.shutdown();
  }
  assert.deepEqual([listKey("no-repo"), listKey("acme.web"), listKey("r-0123456789abcdef"), listKey("t-0123456789abcdef")], [true, true, true, false]);
});

test("the repo profiles' push: each local scope with a profile gets the addresses of its list, read at each push; travels', programs' and jobs' scopes get none; a list change pushes again", async () => {
  const pushed = new Map<string, ProfileScope[]>();
  const of = (key: string) => ({ push: (s: readonly ProfileScope[]) => { pushed.set(key, JSON.parse(JSON.stringify(s))); } });
  const profiles = { onEvent: () => {}, onFailedClosed: () => {}, boxCause: () => null, checkBox: () => {}, setMax: () => {}, stopAll: async () => {}, has: () => null, of } as unknown as Profiles;
  const lists: Record<string, string[]> = { a1: ["10.0.1.1"], a2: [], n1: ["127.0.0.1"] };
  const asked: string[] = [];
  const repo = new RepoProfilesPart({
    profiles, feature: true, log: () => {}, modeChanged: () => {}, stopShared: async () => {}, shared: null, port: () => null,
    readyFacts: () => ({ chrome_version: null, extension_version: null, endpoint: null }),
    scopes: () => [{ scope: "a1", roots: [], key: "acme.web" }, { scope: "a2", roots: [], key: "acme.web" }, { scope: "n1", roots: [], key: "no-repo" }, { scope: "u1", roots: [], key: null }],
    addresses: (scope) => { asked.push(scope); return lists[scope] ?? []; },
    travelScopes: () => [{ key: "t-0123456789abcdef", scopes: [{ scope: "box/s1", roots: [] }] }],
    programScopes: () => [{ key: "prog-0123456789abcdef", scope: { scope: "prog-x", roots: [], list: { name: "prog-x", hosts: ["x.example"] } } }],
  });
  repo.onConfig({ max_profiles: 4, enabled: true });
  assert.deepEqual(pushed.get("acme.web"), [{ scope: "a1", roots: [], addresses: ["10.0.1.1"] }, { scope: "a2", roots: [] }]);
  assert.deepEqual(pushed.get("no-repo"), [{ scope: "n1", roots: [], addresses: ["127.0.0.1"] }]);
  assert.deepEqual(pushed.get("t-0123456789abcdef"), [{ scope: "box/s1", roots: [] }]);
  assert.deepEqual(pushed.get("prog-0123456789abcdef"), [{ scope: "prog-x", roots: [], list: { name: "prog-x", hosts: ["x.example"] } }]);
  assert.ok(asked.every((s) => ["a1", "a2", "n1"].includes(s)), `only local scopes with a profile: ${asked.join(" ")}`);
  lists.a2 = ["192.168.1.254"];
  repo.listsChanged();
  assert.ok(isDeepStrictEqual(pushed.get("acme.web"), [{ scope: "a1", roots: [], addresses: ["10.0.1.1"] }, { scope: "a2", roots: [], addresses: ["192.168.1.254"] }]), JSON.stringify(pushed.get("acme.web")));
});

test("the Mac kit: a repo profile's address proxy (no-repo or a repo's list) gets `listed` from its list's addresses, read at each check; the jobs profile, a program's and a travel's get none", async () => {
  const { macProfileKit } = await import("../src/service/profiles/mac-kit.ts");
  const { tempDir } = await import("./temp-dirs.ts");
  const state = tempDir("ab-addr-mac-");
  const lists: Record<string, string[]> = { "acme.web": ["10.0.1.1"], "no-repo": ["127.0.0.1"], jobs: ["10.0.1.1"], "prog-0123456789abcdef": ["10.0.1.1"], "t-0123456789abcdef": ["10.0.1.1"] };
  const make = macProfileKit({
    state, linkSocket: `${state}/run/link.sock`, procs: { uid: process.getuid?.() ?? 0, cmdline: () => [] } as never, reader: { failed: "test" }, shim: {},
    launch: (() => null) as never, open: (async () => {}) as never, template: {} as never, pkg: { beforeStart: async () => {}, ended: () => {} } as never,
    giveBack: { member: () => ({}) } as never, folder: { ensure: () => null } as never, held: () => null, names: () => [],
    seeds: { first: () => false, read: async () => {}, write: async () => {} }, seedHostsOf: () => [], seedTarget: () => ({}) as never, model: () => null,
    jobsSessions: { hold: () => {} } as never, update: () => null, tcp: () => () => [], log: () => {},
    addresses: (key) => lists[key] ?? [], proxy: { ownAddresses: () => ["127.0.0.1", "::1"], resolve: async () => ["10.0.1.1"] },
  });
  const check = (key: string, host: string) => ((make(key).chrome as any).d.proxy as { check(h: string, p: number): Promise<{ ok: boolean }> }).check(host, 80).then((c) => c.ok);
  assert.equal(await check("acme.web", "10.0.1.1"), true);
  assert.equal(await check("no-repo", "127.0.0.1"), true, "loopback too: no floor");
  assert.equal(await check("no-repo", "10.0.1.1"), false, "another list's address");
  assert.equal(await check("acme.web", "app.example"), false, "a name that resolves to a listed address");
  for (const key of ["jobs", "prog-0123456789abcdef", "t-0123456789abcdef"]) assert.equal(await check(key, "10.0.1.1"), false, key);
  lists["no-repo"] = [];
  assert.equal(await check("no-repo", "127.0.0.1"), false, "a list change applies at the next check");
});
