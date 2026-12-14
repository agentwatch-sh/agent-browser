// The programs that the operator approves, in the service (C12, "The programs" and "Who connects to a program's scope";
// C11, "A program's scope"): the hello's feature `programs` (only beside `repo_profiles`), the items of the last
// set_sessions, the field rule of `programs` and of the prefix `prog.`, `endpoint` of an item's scope, the op
// `program_remove` and the status's key `programs`. A service whose hello has no such feature has no such part: it reads
// no `programs`, and a scope `prog.<name>` is a scope as any other.

import { lstatSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Answer, Req } from "../control.ts";
import { errorKind, writeJson } from "../lists/files.ts";
import { profilesDir } from "../unit/paths.ts";
import type { ServicePart } from "../part.ts";
import type { ProfileScope } from "../profiles/part.ts";
import { CAP_TEXT } from "../profiles/registry.ts";
import { listNameFor, normalizeRepo, UNREAD_LIST } from "../lists/hosts.ts";
import { STARTS_HELD_TEXT, type HeldAnswer } from "../starts-held.ts";
import { isoOf } from "../unit/part.ts";
import { NOT_READY } from "../../relay/model.ts";
import type { Peer } from "../../relay/peer.ts";
import type { ProgramVerdict } from "./check.ts";
import { PROGRAM_KEY, PROGRAM_PREFIX, programKind, programsBreak, PROGRAMS_FEATURE, REMOVE_STILL_LISTED, type ProgramItem, type ProgramKind, type ProgramRow } from "./item.ts";
import { PROGRAM_SENTENCE, PROGRAM_TEXT, PROGRAM_WHY, REMOVE_TEXT, type ProgramWord } from "./texts.ts";

/** C12, the removal: the record of the keys whose removal runs or failed, in the state folder (mode 0600). */
export const REMOVING_FILE = "programs-removing.json";

/** C12, the bound of the checks: the checks of one program's scope that run at a time. */
export const PROGRAM_CHECKS_RUNNING = 1;
/** C12, the bound of the checks: the connections of one program's scope that wait for the turn of their check. */
export const PROGRAM_CHECKS_WAITING = 8;

/** The checks of one program's scope: how many run, and the turns of the connections that wait, in the order of arrival. */
type Queue = { running: number; waiting: (() => void)[] };

/** A relay's answer: a status and its text, with a Retry-After in seconds for some 503s. */
export type DoorAnswer = [number, string] | [503, string, number];

export type ProgramsPartOptions = {
  /** The hello lists `repo_profiles` (C12, the feature: `programs` comes only beside it). */
  feature: boolean;
  log: (line: string) => void;
  /** The box's own kind of an item (`unit` on Linux, `label` on the Mac). */
  kind?: ProgramKind;
  /** The repo profiles run (the last config has a cap): only then a program has a profile. */
  repoOn?: () => boolean;
  /** A list file of that name exists (C12, the list: it takes the program's list name). */
  listFile?: (name: string) => boolean;
  /**
   * The end of a program (C12, the end of a program): a set_sessions left its item out. Its tabs close (end_scope) with
   * its connections, and its Chrome stops with the reason `program`; no folder goes and no ended scope is written.
   */
  ended?: (item: ProgramItem) => void;
  /** C12's check of a connection (check.ts); with none, no connection passes. */
  check?: (item: ProgramItem, peer: Peer) => Promise<ProgramVerdict>;
  /** The recording lease's 503 for a scope that does not hold it, or null (C12, the recording lease). */
  lease?: (scope: string) => { body: string; retryAfter: number } | null;
  /** C12's starts_held: its 503 while a gate holds the start of the profile `key`'s Chrome, else null. */
  held?: (key: string) => HeldAnswer | null;
  /** The wall clock in ms (the rows' times). */
  wall?: () => number;
  /** The state folder: the removal's record and the profiles' folders. With none, program_remove removes nothing. */
  state?: string;
  /** The removal's first acts (C12, the removal): the scope's tabs close and the profile's Chrome stops when they are there. */
  stop?: (key: string, scope: string | null) => Promise<void>;
  /** The keys with a profile changed (a key entered or left the record): the profiles' push. */
  changed?: () => void;
  /** Tests only: the delete of a profile's folder, in place of removeFolder. */
  removeFolder?: (dir: string, profiles: string) => Promise<string | null>;
};

/**
 * The delete of a program's folder `<state>/profiles/<key>/` with no link followed: the folder of the profiles must be a
 * real folder, and a link in the key's place goes as a link. Null when the folder is gone (also when it was not there),
 * else the reason.
 */
export async function removeFolder(dir: string, profiles: string): Promise<string | null> {
  try { if (!lstatSync(profiles).isDirectory()) return "the folder of the profiles is no folder"; }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : errorKind(e); }
  try { await rm(dir, { recursive: true, force: true }); } catch (e) { return errorKind(e); }
  try { lstatSync(dir); return "the folder is still there"; } catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : errorKind(e); }
}

/** The start of starts_held's text of a quiet window with an end (its time follows). */
const HELD_UNTIL = STARTS_HELD_TEXT.quietUntil("").slice(0, STARTS_HELD_TEXT.quietUntil("").indexOf("try again"));

/** The words of the answers that the relay gives after the program's own 503s (C11's steps 4 to 8, the start at a use). */
function wordOf(status: number, text: string): ProgramWord | null {
  if (status !== 503) return null;
  if (text === NOT_READY.noList) return "no_list";
  if (text.startsWith("The agent browser is held by another session's recording")) return "lease";
  if (text === STARTS_HELD_TEXT.quiet || text === STARTS_HELD_TEXT.battery || text.startsWith(HELD_UNTIL)) return "held";
  if (text === CAP_TEXT) return "cap";
  if (text === PROGRAM_TEXT.noProfiles) return "no_profiles";
  return "not_ready";
}

/** What the service keeps of a program's scope for its row (C12, the status), from its start on. */
type Seen = { runs: boolean | null; connections: number; last_admit: string | null; last_refusal: { reason: ProgramWord; at: string } | null };

/** What the check binds of an item (C12, rule 4: the scope's item is the same at the check's end): its key, unit or label, exe and argv. */
const bindingOf = (x: ProgramItem) => JSON.stringify([x.key, x.unit ?? null, x.label ?? null, x.exe, x.argv]);

/** An item with only the fields that C12 names: the service ignores a field of an item that it does not know. */
function own(x: ProgramItem, kind: ProgramKind): ProgramItem {
  return { name: x.name, scope: x.scope, key: x.key, ...(kind === "unit" ? { unit: x.unit! } : { label: x.label! }), exe: x.exe, argv: [...x.argv], hosts: [...x.hosts], sign_in: x.sign_in };
}

export class ProgramsPart implements ServicePart {
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>>;
  readonly kind: ProgramKind;
  private readonly o: ProgramsPartOptions;
  private items: ProgramItem[] = [];
  private readonly seen = new Map<string, Seen>();
  /** The list names of the sessions and the remote items of the last set_sessions (C12, the list: a name that they use). */
  private used = new Set<string>();
  /** The keys of the removal's record, each with the reason of its last failed delete (null: none yet). */
  private readonly removing = new Map<string, string | null>();
  /** The scope of the last item of each key (the removal closes its tabs). */
  private readonly scopes = new Map<string, string>();
  private chain: Promise<unknown> = Promise.resolve();
  /** The binding of the item that each peer passed the check with, until its upgrade (recheck). */
  private readonly passed = new WeakMap<Peer, string>();
  /** The queue of the checks of each program's scope while a check of it runs (C12, the bound of the checks). */
  private readonly queues = new Map<string, Queue>();

  constructor(o: ProgramsPartOptions) {
    this.o = o;
    this.kind = o.kind ?? programKind();
    this.ops = o.feature ? { program_remove: (req) => this.remove(req.program as string) } : {};
  }

  features(): readonly string[] { return this.o.feature ? [PROGRAMS_FEATURE] : []; }

  badRequest(req: Req): boolean { return this.o.feature && programsBreak(req, this.kind); }

  setSessions(req: Req): void {
    if (!this.o.feature) return;
    const before = this.items;
    this.items = Array.isArray(req.programs) ? (req.programs as ProgramItem[]).map((x) => own(x, this.kind)) : [];
    for (const x of this.items) this.scopes.set(x.key, x.scope);
    const lists = (req.sessions as { repo: string | null }[]).map((s) => (s.repo === null ? listNameFor(null) : normalizeRepo(s.repo) === null ? UNREAD_LIST : listNameFor(normalizeRepo(s.repo))));
    this.used = new Set([...lists, ...((req.remote ?? []) as { list: string }[]).map((x) => x.list)]);
    for (const x of this.items) {
      const taken = this.taken(x);
      if (taken !== null) this.o.log(`programs: the program ${x.name} has no list: ${taken === "file" ? "a list file has its list name" : "a session or a remote item uses its list name"}`);
    }
    for (const x of before) {
      if (this.items.some((i) => i.key === x.key)) continue;
      this.o.log(`programs: the program ${x.name} left set_sessions: its tabs close and its Chrome stops; its folder stays`);
      try { this.o.ended?.(own(x, this.kind)); } catch (e) { this.o.log(`programs: the end of the program ${x.name} failed (${(e as Error).name})`); }
    }
    // C12, the removal: after the answer, the delete of each key of the record that an item of this snapshot has.
    const again = this.items.filter((x) => this.removing.has(x.key)).map((x) => x.key);
    if (again.length > 0) setImmediate(() => { void this.serial(() => this.deleteEach(again)); });
  }

  /** One removal or retry at a time. */
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }

  private recordPath(): string { return join(this.o.state!, REMOVING_FILE); }

  private writeRecord(keys: Iterable<string>): void { writeJson(this.recordPath(), { keys: [...new Set(keys)].sort() }); }

  /** The service's start: the keys of the record, and the delete of each again (C12, the removal). */
  async start(): Promise<void> {
    if (!this.o.feature || !this.o.state) return;
    let keys: string[] = [];
    try {
      const v = JSON.parse(readFileSync(this.recordPath(), "utf8"));
      const form = v !== null && typeof v === "object" && Array.isArray(v.keys) && v.keys.every((k: unknown) => typeof k === "string" && PROGRAM_KEY.test(k));
      if (form) keys = [...new Set<string>(v.keys)];
      else this.o.log("programs: the record of the removals is not {\"keys\":[...]} of programs' keys; it counts as empty");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.o.log(`programs: the record of the removals cannot be read (${errorKind(e)}); it counts as empty`);
    }
    for (const k of keys) this.removing.set(k, null);
    if (keys.length > 0) { this.o.changed?.(); await this.serial(() => this.deleteEach(keys)); }
  }

  /** The delete of each key again, in turn: the reason of each that failed. */
  private async deleteEach(keys: readonly string[]): Promise<Map<string, string>> {
    const failed = new Map<string, string>();
    for (const k of keys) {
      if (!this.removing.has(k)) continue;
      const why = await this.deleteOne(k);
      if (why !== null) failed.set(k, why);
    }
    return failed;
  }

  /** The tabs close and the Chrome stops, the folder goes with no link followed, then the key leaves the record. */
  private async deleteOne(key: string): Promise<string | null> {
    try { await this.o.stop?.(key, this.scopes.get(key) ?? null); } catch (e) { this.o.log(`programs: the stop of the profile ${key} before its removal failed (${errorKind(e)})`); }
    const profiles = profilesDir(this.o.state!);
    const why = await (this.o.removeFolder ?? removeFolder)(join(profiles, key), profiles);
    if (why !== null) {
      this.removing.set(key, why);
      this.o.log(`programs: the profile ${key} of a removed program is not all deleted (${why}); its key stays reserved`);
      return why;
    }
    try { this.writeRecord([...this.removing.keys()].filter((k) => k !== key)); }
    catch (e) {
      const w = `the record of the removals cannot be written (${errorKind(e)})`;
      this.removing.set(key, w);
      this.o.log(`programs: the profile ${key} is deleted, but ${w}; its key stays reserved`);
      return w;
    }
    this.removing.delete(key);
    this.o.log(`programs: the profile ${key} of a removed program is deleted`);
    this.o.changed?.();
    return null;
  }

  /** Why the item's scope has no list (C12, the list: fail closed): a list file has its list name, or a session or a remote item uses it. */
  taken(x: ProgramItem): "file" | "session" | null {
    let file = false;
    try { file = this.o.listFile?.(x.key) === true; } catch { file = true; }
    return file ? "file" : this.used.has(x.key) ? "session" : null;
  }

  /** The profile's scope of each item that has a profile now (C12, the profile and the routing), for the profiles' push. */
  profileScopes(): { key: string; scope: ProfileScope }[] {
    if (!this.o.feature || this.o.repoOn?.() !== true) return [];
    return this.items.filter((x) => this.served(x)).map((x) => ({ key: x.key, scope: { scope: x.scope, roots: [], list: { name: x.key, hosts: [...x.hosts] } } }));
  }

  /** The profile key of a program's scope now, or null: its connections reach only that profile's model (C12, the routing). */
  keyOf(scope: string): string | null {
    if (!this.o.feature || this.o.repoOn?.() !== true) return null;
    const x = this.items.find((i) => i.scope === scope);
    return x && this.served(x) ? x.key : null;
  }

  /** The item with the key `key` while it has a profile now (C12, the send to a program's profile), else null. */
  byKey(key: string): ProgramItem | null {
    const x = this.items.find((i) => i.key === key);
    return x && this.served(x) ? own(x, this.kind) : null;
  }

  /**
   * C12, the seed: the hosts of the copy at the first start of the program's profile, the hosts of the key's entry in
   * seed_hosts that are hosts of the item, and only with `sign_in` `seed`; none for each other item or key.
   */
  seedHosts(key: string, entry: readonly string[]): string[] {
    const x = this.items.find((i) => i.key === key);
    if (!x || x.sign_in !== "seed") return [];
    return entry.filter((h) => x.hosts.includes(h));
  }

  /** The item has a profile now: its list is its own, and no removal of its key runs or failed. */
  private served(x: ProgramItem): boolean { return this.taken(x) === null && !this.removing.has(x.key); }

  /** The item of the last set_sessions whose scope is `scope`, as written, or null. */
  item(scope: string): ProgramItem | null {
    const x = this.items.find((i) => i.scope === scope);
    return x ? own(x, this.kind) : null;
  }

  /** The items of the last set_sessions, in their order. */
  list(): ProgramItem[] { return this.items.map((x) => own(x, this.kind)); }

  endpointScope(scope: string): boolean { return this.o.feature && this.items.some((x) => x.scope === scope); }

  /**
   * C12, the removal (an operator act; the door checks the kind): refused while an item has the key; else the key goes
   * into the record first, then the tabs close, the Chrome stops and the folder goes, and the key leaves the record; the
   * answer comes after that. Each key of the record is tried again, also the others.
   */
  private remove(key: string): Answer | Promise<Answer> {
    if (this.items.some((x) => x.key === key)) return { error: REMOVE_STILL_LISTED };
    if (!this.o.state) return { data: {} };
    return this.serial(async (): Promise<Answer> => {
      if (this.items.some((x) => x.key === key)) return { error: REMOVE_STILL_LISTED };
      try { this.writeRecord([...this.removing.keys(), key]); }
      catch (e) { return { error: REMOVE_TEXT.notWritten(key, errorKind(e)) }; }
      if (!this.removing.has(key)) { this.removing.set(key, null); this.o.changed?.(); }
      const failed = await this.deleteEach([key, ...[...this.removing.keys()].filter((k) => k !== key)]);
      const why = failed.get(key);
      return why === undefined ? { data: {} } : { error: REMOVE_TEXT.left(key, why) };
    });
  }

  private seenOf(scope: string): Seen {
    let s = this.seen.get(scope);
    if (!s) this.seen.set(scope, s = { runs: null, connections: 0, last_admit: null, last_refusal: null });
    return s;
  }

  private now(): string { return isoOf((this.o.wall ?? Date.now)()); }

  /** A refused connection of the item's scope: its row's word and the log line (never the item's exe or argv, never a URL). */
  private refused(x: ProgramItem, word: ProgramWord, why: string): void {
    this.seenOf(x.scope).last_refusal = { reason: word, at: this.now() };
    this.o.log(`programs: a connection to the scope of the program ${x.name} is refused: ${word} (${why})`);
  }

  /**
   * The turn of a check of `scope` (C12, the bound of the checks): its release at once while fewer than
   * PROGRAM_CHECKS_RUNNING checks of the scope run; else a place in the queue while fewer than PROGRAM_CHECKS_WAITING
   * wait, which gives the release at its turn, or "gone" when `gone` aborts first; else "busy".
   */
  private turn(scope: string, gone?: AbortSignal): (() => void) | "busy" | Promise<(() => void) | "gone"> {
    let q = this.queues.get(scope);
    if (!q) this.queues.set(scope, q = { running: 0, waiting: [] });
    const queue = q;
    const take = () => {
      queue.running++;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        queue.running--;
        const next = queue.waiting.shift();
        if (next) next();
        else if (queue.running === 0 && this.queues.get(scope) === queue) this.queues.delete(scope);
      };
    };
    if (queue.running < PROGRAM_CHECKS_RUNNING) return take();
    if (queue.waiting.length >= PROGRAM_CHECKS_WAITING) return "busy";
    if (gone?.aborted) return Promise.resolve("gone");
    return new Promise((resolve) => {
      const go = () => { gone?.removeEventListener("abort", left); resolve(take()); };
      const left = () => { const i = queue.waiting.indexOf(go); if (i >= 0) queue.waiting.splice(i, 1); resolve("gone"); };
      queue.waiting.push(go);
      gone?.addEventListener("abort", left, { once: true });
    });
  }

  /**
   * C12, the order, from C11's step 3 on, of a connection whose scope has the prefix `prog.`: a scope that no item has gets
   * the no-list 503 at once, with no check and no row; then the bound of the checks (its busy 503); then the check's
   * 403s; then, only for a peer that passed it, the program's 503s of no repo profiles, a removal that is not complete, no
   * list, the recording lease and starts_held. Null: the peer passed, and the relay goes on with its model's steps (a
   * relay or a profile that is not ready, the cap and the start at a use). `gone` aborts when the connection leaves: a
   * connection that waits for its turn then leaves the queue, and its answer goes nowhere.
   */
  async admit(scope: string, peer: Peer, gone?: AbortSignal): Promise<DoorAnswer | null> {
    const first = this.items.find((i) => i.scope === scope);
    if (!first || !this.o.feature) return [503, NOT_READY.noList];
    const turn = this.turn(scope, gone);
    if (turn === "busy") {
      this.refused(first, "busy", `the bound of the checks: ${PROGRAM_CHECKS_RUNNING} runs and ${PROGRAM_CHECKS_WAITING} wait`);
      return [503, PROGRAM_TEXT.busy(first.name)];
    }
    // A free turn calls the check in this same tick, so the item that it binds is the one of the connection's arrival.
    const release = typeof turn === "function" ? turn : await turn;
    if (release === "gone") return [503, PROGRAM_TEXT.busy(first.name)];
    const x = this.items.find((i) => i.scope === scope);
    if (!x) { release(); return [503, NOT_READY.noList]; }
    let v: ProgramVerdict;
    try { v = this.o.check ? await this.o.check(own(x, this.kind), peer) : { ok: false, word: "cannot_read", text: PROGRAM_TEXT.cannotRead(x.name, "the service has no check of a program"), reason: "no check" }; }
    catch (e) { v = { ok: false, word: "cannot_read", text: PROGRAM_TEXT.cannotRead(x.name, "the check failed"), reason: `the check failed (${(e as Error).name})` }; }
    finally { release(); }
    const s = this.seenOf(x.scope);
    if (v.runs !== undefined) s.runs = v.runs;
    if (!v.ok) { this.refused(x, v.word, v.reason); return [403, v.text]; }
    // A set_sessions during the check's queries can have changed the item: the peer passed the old one's check only.
    const changed = this.changedSince(x);
    if (changed) return changed;
    s.last_admit = this.now();
    this.passed.set(peer, bindingOf(x));
    const stop = (word: ProgramWord, a: DoorAnswer): DoorAnswer => { this.refused(x, word, a[1]); return a; };
    if (this.o.repoOn?.() !== true) return stop("no_profiles", [503, PROGRAM_TEXT.noProfiles]);
    if (this.removing.has(x.key)) return stop("removing", [503, PROGRAM_TEXT.removing(x.name)]);
    if (this.taken(x) !== null) return stop("no_list", [503, NOT_READY.noList]);
    const lease = this.o.lease?.(x.scope) ?? null;
    if (lease) return stop("lease", [503, lease.body, lease.retryAfter]);
    const held = this.o.held?.(x.key) ?? null;
    if (held) return stop("held", [503, held.text, held.retryAfter]);
    return null;
  }

  /** The refusal (rule 4) when the scope's item now is not `x` as the check bound it, else null. */
  private changedSince(x: ProgramItem): DoorAnswer | null {
    const now = this.items.find((i) => i.scope === x.scope);
    if (now && bindingOf(now) === bindingOf(x)) return null;
    this.refused(x, "changed", `rule 4: ${PROGRAM_WHY.item}`);
    return [403, PROGRAM_TEXT.rule(x.name, 4, PROGRAM_WHY.item)];
  }

  /**
   * Right before the upgrade of a peer that passed the check (after the start at a use, which can wait): the refusal when
   * the scope's item is no longer the one that the peer passed with, else null.
   */
  recheck(scope: string, peer: Peer): [number, string] | null {
    const bound = this.passed.get(peer);
    this.passed.delete(peer);
    const now = this.items.find((i) => i.scope === scope);
    if (now && bound !== undefined && bindingOf(now) === bound) return null;
    const name = now?.name ?? scope.slice(PROGRAM_PREFIX.length);
    this.seenOf(scope).last_refusal = { reason: "changed", at: this.now() };
    this.o.log(`programs: a connection to the scope of the program ${name} is refused: changed (rule 4: ${PROGRAM_WHY.item})`);
    return [403, PROGRAM_TEXT.rule(name, 4, PROGRAM_WHY.item)];
  }

  /**
   * The relay's answer of a connection of a program's scope that passed the check (null: its upgrade). An upgrade ends the
   * row's last refusal and counts as an open connection until the returned hook runs at its close.
   */
  done(scope: string, answer: [number, string] | null): (() => void) | undefined {
    const x = this.items.find((i) => i.scope === scope);
    const s = this.seenOf(scope);
    if (answer === null) {
      s.last_refusal = null;
      s.connections++;
      let open = true;
      return () => { if (open) { open = false; s.connections--; } };
    }
    const word = wordOf(answer[0], answer[1]);
    if (word !== null) {
      s.last_refusal = { reason: word, at: this.now() };
      this.o.log(`programs: a connection to the scope of the program ${x?.name ?? scope.slice(5)} is refused: ${word}`);
    }
    return undefined;
  }

  rows(): ProgramRow[] {
    return this.items.map((x) => {
      const s = this.seenOf(x.scope);
      return { name: x.name, scope: x.scope, key: x.key, runs: s.runs, connections: s.connections, last_admit: s.last_admit, last_refusal: s.last_refusal ? { ...s.last_refusal } : null, removing: this.removing.has(x.key) };
    });
  }

  status(): Record<string, unknown> { return this.o.feature ? { programs: this.rows() } : {}; }

  notes(): { agent: string[]; operator: string[] } {
    const operator: string[] = [];
    for (const x of this.items) {
      const taken = this.taken(x);
      if (taken !== null) operator.push(taken === "file" ? PROGRAM_SENTENCE.listFile(x.name, x.key) : PROGRAM_SENTENCE.listUsed(x.name, x.key));
    }
    for (const [key, why] of [...this.removing].sort(([a], [b]) => (a < b ? -1 : 1))) if (why !== null) operator.push(PROGRAM_SENTENCE.removing(key, why));
    return { agent: [], operator };
  }
}
