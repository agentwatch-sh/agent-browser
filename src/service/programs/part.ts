// The programs that the operator approves, in the service (C12, "The programs" and "Who connects to a program's scope";
// C11, "A program's scope"): the hello's feature `programs` (only beside `repo_profiles`), the items of the last
// set_sessions, the field rule of `programs` and of the prefix `prog.`, `endpoint` of an item's scope, the op
// `program_remove` and the status's key `programs`. A service whose hello has no such feature has no such part: it reads
// no `programs`, and a scope `prog.<name>` is a scope as any other.

import type { Answer, Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import { programKind, programsBreak, PROGRAMS_FEATURE, REMOVE_STILL_LISTED, type ProgramItem, type ProgramKind, type ProgramRow } from "./item.ts";
import type { ProgramWord } from "./texts.ts";

export type ProgramsPartOptions = {
  /** The hello lists `repo_profiles` (C12, the feature: `programs` comes only beside it). */
  feature: boolean;
  log: (line: string) => void;
  /** The box's own kind of an item (`unit` on Linux, `label` on the Mac). */
  kind?: ProgramKind;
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

  constructor(o: ProgramsPartOptions) {
    this.o = o;
    this.kind = o.kind ?? programKind();
    this.ops = o.feature ? { program_remove: (req) => this.remove(req.program as string) } : {};
  }

  features(): readonly string[] { return this.o.feature ? [PROGRAMS_FEATURE] : []; }

  badRequest(req: Req): boolean { return this.o.feature && programsBreak(req, this.kind); }

  setSessions(req: Req): void {
    if (!this.o.feature) return;
    this.items = Array.isArray(req.programs) ? (req.programs as ProgramItem[]).map((x) => own(x, this.kind)) : [];
  }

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
}
