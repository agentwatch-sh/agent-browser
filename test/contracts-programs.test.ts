// The programs' vectors (C12, the programs; who connects to a program's scope): test/vectors/programs.json. The fake's
// run of the same lines is in test/service-control.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { checkRequest, OPS, PROFILE_OPS, PROGRAM_OPS } from "../src/service/control.ts";
import { isProfileKey, isProgramKey } from "../src/service/profiles/key.ts";
import { programKey, programsBreak, programsFit, reservedName, type ProgramKind } from "../src/service/programs/item.ts";

const read = (p: string) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const RAW = read("test/vectors/programs.json");
const V = JSON.parse(RAW);
const C12 = read("docs/contracts/C12.md");
const flat = (t: string) => t.replace(/\s+/g, " ");
const says = (text: string, s: string) => flat(text).includes(flat(s));
const BOARD_ID = /\b(ab|age|vedlo)-[a-z0-9]{2,}(\.[0-9]+)*\b/;
const SYSTEMS: [string, ProgramKind][] = [["linux", "unit"], ["darwin", "label"]];
/** The door's answer of a line that needs no state: its check (C12's order), then the field rule of the programs. */
const has = (op: string) => Object.hasOwn(OPS, op) || Object.hasOwn(PROFILE_OPS, op) || Object.hasOwn(PROGRAM_OPS, op);
const answerOf = (req: Record<string, unknown>, kind: ProgramKind) => checkRequest(req, has) ?? (programsBreak(req, kind) ? "bad request" : null);

test("the programs' vectors: the keys of three names are prog- and the first 16 lowercase hex digits of the SHA-256 of the name's UTF-8 bytes, and no other key class takes one", () => {
  assert.equal(V.keys.length, 3);
  for (const { name, key } of V.keys) {
    assert.equal(key, `prog-${createHash("sha256").update(Buffer.from(name, "utf8")).digest("hex").slice(0, 16)}`, name);
    assert.equal(programKey(name), key, `the code's key of ${name}`);
    assert.ok(!key.includes(".") && !/^r-[0-9a-f]{16}$/.test(key) && key !== "no-repo" && key !== "jobs", `no other class: ${name}`);
    // The profile's key class takes it only as a program's key (C12, the scope and the key).
    assert.ok(isProfileKey(key) && isProgramKey(key) && !isProgramKey(key.replace("prog-", "r-")), `a program's key is a profile key: ${name}`);
  }
  assert.ok(V.keys.some((k: any) => k.name.length === 59), "a name of 59 characters");
});

test("the programs' vectors: each line that needs no state gets its answer from the door's check and the programs' field rule, on each system", () => {
  for (const [system, kind] of SYSTEMS) {
    const lines = V[system];
    assert.ok(lines.length > 40, system);
    let bad = 0;
    for (const { note, req, res } of lines) {
      if (!["set_sessions", "session_ended", "launch_check", "program_remove"].includes(req.op)) continue;
      const got = answerOf(req, kind);
      if (res.ok) assert.equal(got, null, `${system}: ${note}`);
      else if (res.error !== "this program is still in set_sessions") { assert.equal(got, res.error, `${system}: ${note}`); bad++; }
    }
    assert.ok(bad > 30, `${system}: the bad lines`);
  }
});

test("the programs' vectors: each bound of the item holds at the bound and refuses one past it", () => {
  const L = V.limits;
  assert.deepEqual([L.items, L.hosts, L.argv, L.argv_bytes, L.exe_bytes], [64, 64, 256, 32768, 4096]);
  for (const [system, kind] of SYSTEMS) {
    const base = V[system].find((l: any) => l.req.op === "set_sessions" && l.res.ok && l.req.programs?.length === 1).req.programs[0];
    const fits = (programs: unknown) => programsFit(programs, kind, V.box.hosts);
    const named = (i: number) => ({ ...base, name: `p${i}`, scope: `prog.p${i}`, key: programKey(`p${i}`), [kind]: kind === "unit" ? `p${i}.service` : `com.example.p${i}` });
    const items = (n: number) => Array.from({ length: n }, (_, i) => named(i));
    const hosts = (n: number) => [{ ...base, hosts: Array.from({ length: n }, (_, i) => `h${i}.example.com`) }];
    const argv = (n: number) => [{ ...base, argv: ["/a", ...Array.from({ length: n - 1 }, () => "b")] }];
    const argvBytes = (n: number) => [{ ...base, argv: [`/${"a".repeat(n - 1 - 255)}`, ...Array.from({ length: 255 }, () => "b")] }];
    const exe = (n: number) => [{ ...base, exe: `/${"e".repeat(n - 1)}` }];
    for (const [what, make, bound] of [["items", items, L.items], ["hosts", hosts, L.hosts], ["argv", argv, L.argv], ["argv_bytes", argvBytes, L.argv_bytes], ["exe_bytes", exe, L.exe_bytes]] as const) {
      assert.ok(fits(make(bound)), `${system}: ${what} at ${bound}`);
      assert.ok(!fits(make(bound + 1)), `${system}: ${what} past ${bound}`);
    }
    // A multi-byte character counts its UTF-8 bytes.
    assert.ok(!fits([{ ...base, exe: `/${"é".repeat(2048)}` }]), `${system}: an exe of 4097 UTF-8 bytes in 2049 characters`);
  }
});

test("the programs' vectors: the reserved rule by name refuses agentwatch's and the agent browser's units (as written) and labels (in lowercase), and the flags' names", () => {
  for (const [system, kind] of SYSTEMS) {
    const R = V.reserved[system];
    for (const id of R.refused) assert.ok(reservedName(kind, id, R.own), `${system} refuses ${id}`);
    for (const id of R.passed) assert.ok(!reservedName(kind, id, R.own), `${system} passes ${id}`);
    for (const id of R.refused.filter((x: string) => !R.own.some((o: string) => o.toLowerCase() === x.toLowerCase()))) assert.ok(reservedName(kind, id), `${system} refuses ${id} with no flag`);
  }
  const who = flat(C12.slice(C12.indexOf("**Who connects to a program's scope"), C12.indexOf("**The hello (the daemon lead's C7).**")));
  for (const s of ["starts with `agentwatch` or `agent-browser`", "`com.agentwatch` or `sh.agentwatch`, or starts with `com.agentwatch.` or `sh.agentwatch.`",
    "`--daemon-unit`, `--service-unit` or `--gateway-label`", "the same rule for the `Id` of rule 1's query"]) assert.ok(says(who, s), `C12: ${s}`);
});

test("the programs' vectors: C12 names the file and its reader, the file and this test hold no board ID, and every value is made up", () => {
  assert.ok(says(C12, "`test/vectors/programs.json` holds good and bad items with their answers on each system"), "C12 names the vectors");
  assert.ok(says(C12, "`test/contracts-programs.test.ts` reads it"), "C12 names this test");
  assert.doesNotMatch(RAW, BOARD_ID);
  assert.doesNotMatch(readFileSync(new URL(import.meta.url), "utf8"), BOARD_ID);
  assert.ok(!/(?<![\w>])\/home\/|\/Users\//.test(RAW), "no box path");
  for (const [system] of SYSTEMS) for (const l of V[system]) assert.equal(l.req.t, "req", `${system}: ${l.note}`);
});
