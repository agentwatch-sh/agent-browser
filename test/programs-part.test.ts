// The programs in the service's handler (C12, "The programs"; the field rules of `programs` and of the prefix `prog.`):
// the lines of test/vectors/programs.json on the real Stage1a with the programs' part, on each system's kind, over the
// control door; and a service whose hello has no feature `programs`, which keeps today's answers.

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ControlDoor, type Admit, type Handler } from "../src/service/control.ts";
import { Stage1a } from "../src/service/service.ts";
import { Stage1c } from "../src/service/stage1c.ts";
import { ProgramsPart } from "../src/service/programs/part.ts";
import type { ProgramKind } from "../src/service/programs/item.ts";
import { PROGRAM_TEXT, PROGRAM_WHY } from "../src/service/programs/texts.ts";
import { DAEMON_HELLO, daemonClient } from "./fake-daemon.ts";
import { tempDir } from "./temp-dirs.ts";

const V = JSON.parse(readFileSync(new URL("./vectors/programs.json", import.meta.url), "utf8"));
const AGENT_DOOR = "/run/user/1000/agent-browser/cdp.sock";
const admitAll: Admit = async () => ({ ok: true });
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const OPERATOR = { kind: "operator", user: "ann", via: "web" };
const agentDoor = { url: (scope: string) => `ws+unix://${AGENT_DOOR}:/devtools/browser/${scope}`, state: () => ({ form: "pidfd" }) };

async function onDoor<T>(handler: Handler, f: (c: Awaited<ReturnType<typeof daemonClient>>, hello: any) => Promise<T>): Promise<T> {
  const dir = tempDir("ab-prog-");
  const path = join(dir, "control.sock");
  const door = await ControlDoor.open({ path, admit: admitAll, handler, log: () => {} });
  try {
    const c = await daemonClient(path);
    const hello = await c.next();
    c.send(DAEMON_HELLO);
    try { return await f(c, hello); } finally { c.end(); }
  } finally { await door.stop(); rmSync(dir, { recursive: true, force: true }); }
}

/** Stage 1a with stage 1c (launch_check and the lists, in temp folders) and, with `part`, the programs' part. */
function stage(kind: ProgramKind, part: ProgramsPart | boolean = true): Stage1a {
  const dir = tempDir("ab-prog-lists-");
  mkdirSync(join(dir, "lists"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const lists = new Stage1c({ listsFolder: join(dir, "lists"), stateFolder: join(dir, "state"), log: () => {} });
  const programs = part === true ? new ProgramsPart({ feature: true, log: () => {}, kind }) : part === false ? null : part;
  return new Stage1a({ agentDoor, parts: [lists, ...(programs ? [programs] : [])] });
}

test("the service's handler with the programs' part answers each line of the vectors on each system's kind: the items' rules, the prefix, endpoint, program_remove and the rows of status", async () => {
  for (const [system, kind] of [["linux", "unit"], ["darwin", "label"]] as const) {
    await onDoor(stage(kind), async (c, hello) => {
      assert.ok(hello.features.includes(V.feature), `${system}: the hello lists programs`);
      for (const line of V[system]) {
        c.send(line.req);
        const want = JSON.parse(JSON.stringify(line.res).replaceAll("<agent door>", AGENT_DOOR));
        assert.deepEqual(await c.answer(line.req.id), want, `${system}: ${line.note}`);
        if (line.status === undefined) continue;
        c.send({ t: "req", id: `${line.req.id}-status`, op: "status", by: DAEMON });
        assert.deepEqual((await c.answer(`${line.req.id}-status`)).data.programs, line.status.programs, `${system}: ${line.note}: the rows`);
      }
    });
  }
});

test("a part with no feature (a hello with no repo_profiles) and a service with no such part keep today's answers: no feature, no check of programs, a prog. session is a session, no program_remove, no key programs", async () => {
  const good = V.linux.find((l: any) => l.req.op === "set_sessions" && l.res.ok && l.req.programs?.length === 1).req;
  const bad = V.linux.find((l: any) => l.note === "a name of 60 characters").req;
  const prefixed = V.linux.find((l: any) => l.note === "a session whose scope is prog.x").req;
  const ended = V.linux.find((l: any) => l.note === "session_ended with a program's scope").req;
  for (const handler of [stage("unit", false), stage("unit", new ProgramsPart({ feature: false, log: () => {}, kind: "unit" }))]) {
    await onDoor(handler, async (c, hello) => {
      assert.ok(!hello.features.includes("programs"), "no feature programs");
      for (const req of [good, bad, prefixed, ended]) {
        c.send(req);
        assert.equal((await c.answer(req.id)).ok, true, `taken as today: ${req.id}`);
      }
      c.send(good);
      assert.equal((await c.answer(good.id)).ok, true);
      c.send({ t: "req", id: "rm", op: "program_remove", by: OPERATOR, program: good.programs[0].key });
      assert.deepEqual(await c.answer("rm"), { t: "res", id: "rm", ok: false, error: "unsupported" });
      c.send({ t: "req", id: "ep", op: "endpoint", by: DAEMON, scope: good.programs[0].scope });
      assert.deepEqual(await c.answer("ep"), { t: "res", id: "ep", ok: false, error: "no such session" });
      c.send({ t: "req", id: "st", op: "status", by: DAEMON });
      assert.ok(!Object.hasOwn((await c.answer("st")).data, "programs"), "no key programs");
    });
  }
});

test("a bad programs keeps the old snapshot: the items, the sessions and the endpoint of the last good set_sessions stay", async () => {
  const good = V.linux.find((l: any) => l.req.op === "set_sessions" && l.res.ok && l.req.programs?.length === 1).req;
  const bad = V.linux.find((l: any) => l.note === "a host that is a box host").req;
  const s = stage("unit");
  const session = { scope: "a1", repo: null, roots: [], cgroup: null, lifetime_id: null, mcp_token: null };
  assert.deepEqual(await s.handle({ ...good, sessions: [session] }), { data: {} });
  assert.deepEqual(await s.handle({ ...bad, sessions: [] }), { error: "bad request" });
  const st = (await s.handle({ t: "req", id: "st", op: "status", by: DAEMON } as any)) as any;
  assert.deepEqual(st.data.programs.map((r: any) => r.scope), [good.programs[0].scope]);
  assert.deepEqual(st.data.sessions.map((r: any) => r.scope), ["a1"], "the old sessions stay");
  assert.equal(((await s.handle({ t: "req", id: "ep", op: "endpoint", by: DAEMON, scope: good.programs[0].scope } as any)) as any).data.url, `ws+unix://${AGENT_DOOR}:/devtools/browser/${good.programs[0].scope}`);
});

// ------------------------------------------------------------------ the item at the check's end; the removal's record

const ITEM = V.linux.find((l: any) => l.req.op === "set_sessions" && l.res.ok && l.req.programs?.length === 1).req;
const snapshot = (programs: unknown[]) => ({ ...ITEM, id: "s", programs }) as any;
const fakePeer = () => ({ pid: 4321 }) as any;

test("rule 4's item: an item that a set_sessions changes during the check's queries refuses the peer (changed), with no admit; at the upgrade, recheck refuses a peer whose item changed since its check and passes the same item", async () => {
  const p = ITEM.programs[0];
  let release!: () => void;
  const part = new ProgramsPart({ feature: true, log: () => {}, kind: "unit", repoOn: () => true,
    check: () => new Promise((r) => { release = () => r({ ok: true, runs: true }); }) });
  part.setSessions(snapshot([p]));
  const peer = fakePeer();
  const pending = part.admit(p.scope, peer);
  part.setSessions(snapshot([{ ...p, argv: [...p.argv, "--other"] }]));
  release();
  assert.deepEqual(await pending, [403, PROGRAM_TEXT.rule(p.name, 4, PROGRAM_WHY.item)]);
  const row = () => part.rows()[0];
  assert.deepEqual([row().last_refusal?.reason, row().last_admit], ["changed", null]);
  // The same item: the peer passes, and recheck at its upgrade passes; a change after the check refuses it there.
  const again = part.admit(p.scope, peer);
  release();
  assert.equal(await again, null);
  assert.equal(part.recheck(p.scope, peer), null);
  const later = fakePeer();
  const third = part.admit(p.scope, later);
  release();
  assert.equal(await third, null);
  part.setSessions(snapshot([{ ...p, unit: "other.service" }]));
  assert.deepEqual(part.recheck(p.scope, later), [403, PROGRAM_TEXT.rule(p.name, 4, PROGRAM_WHY.item)]);
  assert.equal(row().last_refusal?.reason, "changed");
  assert.deepEqual(part.recheck(p.scope, fakePeer()), [403, PROGRAM_TEXT.rule(p.name, 4, PROGRAM_WHY.item)], "a peer with no check");
});

test("the removal's record: a record that cannot be written after the folder went answers \"not all removed\" and keeps the key; a record of another form counts as empty, with a log line", async () => {
  const dir = tempDir("ab-prog-rm-");
  mkdirSync(join(dir, "profiles", "x"), { recursive: true });
  const key = ITEM.programs[0].key;
  const record = join(dir, "programs-removing.json");
  const logs: string[] = [];
  const part = new ProgramsPart({ feature: true, log: (l) => logs.push(l), kind: "unit", state: dir,
    // The folder goes, and a folder takes the record's place, so the next write of the record fails.
    removeFolder: async () => { rmSync(record, { force: true }); mkdirSync(join(record, "in-the-way"), { recursive: true }); return null; } });
  const a = await part.ops.program_remove({ t: "req", id: "r", op: "program_remove", by: OPERATOR, program: key } as any) as any;
  assert.match(a.error, new RegExp(`^The profile ${key} of the program was not all removed: the record of the removals cannot be written \\(E[A-Z]+\\); its key stays reserved`));
  part.setSessions(snapshot([ITEM.programs[0]]));
  assert.equal(part.rows()[0].removing, true, "the key stays reserved");
  assert.equal(part.byKey(key), null, "no profile, so a send gets no profile of that name");
  // A record of another form at the start: empty, and a log line.
  const other = tempDir("ab-prog-rec-");
  writeFileSync(join(other, "programs-removing.json"), JSON.stringify({ keys: [key, "not a key"] }));
  const logs2: string[] = [];
  const second = new ProgramsPart({ feature: true, log: (l) => logs2.push(l), kind: "unit", state: other, removeFolder: async () => { throw new Error("no delete at all"); } });
  await second.start();
  second.setSessions(snapshot([ITEM.programs[0]]));
  assert.equal(second.rows()[0].removing, false, "no key from a record of another form");
  assert.ok(logs2.some((l) => l.includes("it counts as empty")), logs2.join("\n"));
});
