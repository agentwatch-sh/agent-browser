// The Mac's one unpacked folder of the agent package, `<state>/agent-package-blanket/` (the Mac profiles design, 5.1;
// C12, the repo profiles on the Mac). Each copy of the agent template names that folder in its receiver's entry, and
// Chrome writes into it (`_metadata/generated_indexed_rulesets`), so a new pin is written only while no Chrome that loads
// it runs: the blanket Chrome, each repo profile's Chrome and the template's set-up Chrome.

import { PackageError } from "../package/crx.ts";

export type PackageWrite = { folder: string; version: string; written: boolean; left?: string[] };

/** C12, the blanket template: status's operator sentence while a new pin waits for the folder. */
export const PACKAGE_WAITS_TEXT = (version: string) => `The agent extension ${version} waits: this Mac's agent Chromes load it from one folder, and the service writes it when none of them runs.`;

export class SharedPackageFolder {
  private readonly o: { write: () => PackageWrite; differs: () => { version: string; differs: boolean }; log: (line: string) => void };
  private readonly loaders = new Set<string>();
  private waits: string | null = null;

  constructor(o: SharedPackageFolder["o"]) { this.o = o; }

  /**
   * Right before `who`'s Chrome starts on the folder: the write while no other Chrome loads it, else the check of the pin.
   * Throws the write's error; `who` then loads nothing.
   */
  beforeStart(who: string): void {
    const others = [...this.loaders].filter((w) => w !== who);
    if (others.length === 0) {
      const p = this.o.write();
      this.waits = null;
      if (p.written) this.o.log(`${who}: the agent package ${p.version} is now in ${p.folder}`);
      for (const l of p.left ?? []) this.o.log(`${who}: a folder of the agent package's swap could not be removed: ${l}; the next start tries again`);
    } else {
      let d: { version: string; differs: boolean } | null = null;
      try { d = this.o.differs(); }
      catch (e) { this.o.log(`${who}: the agent package cannot be compared with its folder (${e instanceof PackageError ? e.message : (e as NodeJS.ErrnoException).code ?? "an error"})`); }
      if (d?.differs && this.waits !== d.version) this.o.log(`${who}: the agent package ${d.version} waits: ${others.join(", ")} load${others.length === 1 ? "s" : ""} its folder now, and the service writes it when none of them runs`);
      if (d) this.waits = d.differs ? d.version : null;
    }
    this.loaders.add(who);
  }

  /** After `who`'s Chrome ended (or its start failed): it loads the folder no more. */
  ended(who: string): void {
    this.loaders.delete(who);
    if (this.loaders.size === 0) this.waits = null;
  }

  /** The pin's version that waits for the folder, or null. */
  waiting(): string | null { return this.waits; }
}
