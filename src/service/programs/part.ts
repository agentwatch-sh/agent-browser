// The programs that the operator approves, in the service (C12, "The programs" and "Who connects to a program's scope";
// C11, "A program's scope"): the hello's feature `programs` (only beside `repo_profiles`), the items of the last
// set_sessions, the field rule of `programs` and of the prefix `prog.`, `endpoint` of an item's scope, the op
// `program_remove` and the status's key `programs`. A service whose hello has no such feature has no such part: it reads
// no `programs`, and a scope `prog.<name>` is a scope as any other.

import type { Answer, Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import type { ProfileScope } from "../profiles/part.ts";
import { listNameFor, normalizeRepo, UNREAD_LIST } from "../lists/hosts.ts";
import { programKind, programsBreak, PROGRAMS_FEATURE, REMOVE_STILL_LISTED, type ProgramItem, type ProgramKind, type ProgramRow } from "./item.ts";
import { PROGRAM_SENTENCE, type ProgramWord } from "./texts.ts";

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
};

/** What the service keeps of a program's scope for its row (C12, the status), from its start on. */
type Seen = { runs: boolean | null; last_admit: string | null; last_refusal: { reason: ProgramWord; at: string } | null };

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

  /** The item has a profile now: its list is its own. */
  private served(x: ProgramItem): boolean { return this.taken(x) === null; }

  /** The item of the last set_sessions whose scope is `scope`, as written, or null. */
  item(scope: string): ProgramItem | null {
    const x = this.items.find((i) => i.scope === scope);
    return x ? own(x, this.kind) : null;
  }

  /** The items of the last set_sessions, in their order. */
  list(): ProgramItem[] { return this.items.map((x) => own(x, this.kind)); }

  endpointScope(scope: string): boolean { return this.o.feature && this.items.some((x) => x.scope === scope); }

  private remove(key: string): Answer {
    if (this.items.some((x) => x.key === key)) return { error: REMOVE_STILL_LISTED };
    return { data: {} };
  }

  private seenOf(scope: string): Seen { return this.seen.get(scope) ?? { runs: null, last_admit: null, last_refusal: null }; }

  rows(): ProgramRow[] {
    return this.items.map((x) => {
      const s = this.seenOf(x.scope);
      return { name: x.name, scope: x.scope, key: x.key, runs: s.runs, connections: 0, last_admit: s.last_admit, last_refusal: s.last_refusal ? { ...s.last_refusal } : null, removing: false };
    });
  }

  status(): Record<string, unknown> { return this.o.feature ? { programs: this.rows() } : {}; }

  notes(): { agent: string[]; operator: string[] } {
    const operator: string[] = [];
    for (const x of this.items) {
      const taken = this.taken(x);
      if (taken !== null) operator.push(taken === "file" ? PROGRAM_SENTENCE.listFile(x.name, x.key) : PROGRAM_SENTENCE.listUsed(x.name, x.key));
    }
    return { agent: [], operator };
  }
}
