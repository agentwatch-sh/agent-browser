// C12, "The programs" and "Who connects to a program's scope"; C11, "A program's scope".

import { createHash } from "node:crypto";
import { covers, hostOrNull } from "../lists/hosts.ts";
import { checkBoxHosts } from "../signin/payload.ts";

export const PROGRAMS_FEATURE = "programs";
export const PROGRAM_PREFIX = "prog.";
export const PROGRAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,58}$/;
export const PROGRAM_KEY = /^prog-[0-9a-f]{16}$/;
export const PROGRAMS_MAX = 64;
export const PROGRAM_HOSTS_MAX = 64;
export const PROGRAM_ARGV_MAX = 256;
export const PROGRAM_ARGV_BYTES_MAX = 32768;
export const PROGRAM_EXE_BYTES_MAX = 4096;
export const SIGN_IN_CHOICES = ["seed", "send", "none"] as const;
const UNIT = /^[A-Za-z0-9][A-Za-z0-9:_.@-]{0,254}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const DELETED = " (deleted)";
const MAC_RESERVED = ["com.agentwatch", "sh.agentwatch"];
const LINUX_RESERVED = ["agentwatch", "agent-browser"];
export const REMOVE_STILL_LISTED = "this program is still in set_sessions";

/** The box's own kind of an item: `unit` on Linux, `label` on the Mac. */
export type ProgramKind = "unit" | "label";
export const programKind = (platform: NodeJS.Platform = process.platform): ProgramKind => (platform === "darwin" ? "label" : "unit");

export type ProgramItem = {
  name: string; scope: string; key: string; unit?: string; label?: string; exe: string; argv: string[]; hosts: string[];
  sign_in: (typeof SIGN_IN_CHOICES)[number];
};
export type ProgramRow = {
  name: string; scope: string; key: string; runs: boolean | null; connections: number; last_admit: string | null;
  last_refusal: { reason: string; at: string } | null; removing: boolean;
};

export const programKey = (name: string) => `prog-${createHash("sha256").update(name, "utf8").digest("hex").slice(0, 16)}`;
/** The programs' prefix in any letter case. */
export const progScope = (scope: unknown): boolean => typeof scope === "string" && scope.toLowerCase().startsWith(PROGRAM_PREFIX);

const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
// A JSON string can hold a lone surrogate, which has no UTF-8 form.
const utf8 = (s: unknown): s is string => typeof s === "string" && !s.includes("\0") && Buffer.from(s, "utf8").toString("utf8") === s;
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

function hostsFit(v: unknown, box: readonly string[]): boolean {
  if (!Array.isArray(v) || v.length < 1 || v.length > PROGRAM_HOSTS_MAX || new Set(v).size !== v.length) return false;
  return v.every((h) => typeof h === "string" && hostOrNull(h) === h && !box.some((b) => covers(h, b) || covers(b, h)));
}

/** One item by the rules of C12's item, on a box of `kind`, against the box hosts as `import` reads them. */
export function programItemFits(x: unknown, kind: ProgramKind, box: readonly string[]): x is ProgramItem {
  if (!isObj(x) || typeof x.name !== "string" || !PROGRAM_NAME.test(x.name)) return false;
  if (x.scope !== `${PROGRAM_PREFIX}${x.name}` || x.key !== programKey(x.name)) return false;
  if (Object.hasOwn(x, kind === "unit" ? "label" : "unit") || typeof x[kind] !== "string") return false;
  if (kind === "unit" ? !(UNIT.test(x.unit) && x.unit.endsWith(".service")) : !LABEL.test(x.label)) return false;
  if (!utf8(x.exe) || !x.exe.startsWith("/") || bytes(x.exe) > PROGRAM_EXE_BYTES_MAX || x.exe.endsWith(DELETED)) return false;
  if (!Array.isArray(x.argv) || x.argv.length < 1 || x.argv.length > PROGRAM_ARGV_MAX || !x.argv.every(utf8)) return false;
  if (x.argv.reduce((n: number, a: string) => n + bytes(a), 0) > PROGRAM_ARGV_BYTES_MAX) return false;
  return hostsFit(x.hosts, box) && (SIGN_IN_CHOICES as readonly unknown[]).includes(x.sign_in);
}

/** `programs` of set_sessions with the request's `box.hosts`: false makes the whole request a bad request. */
export function programsFit(v: unknown, kind: ProgramKind, boxHosts: unknown): v is ProgramItem[] {
  if (!Array.isArray(v) || v.length > PROGRAMS_MAX) return false;
  if (v.length === 0) return true;
  let box: string[];
  try { box = checkBoxHosts(boxHosts); } catch { return false; }
  if (!v.every((x) => programItemFits(x, kind, box))) return false;
  const once = (xs: unknown[]) => new Set(xs).size === xs.length;
  return once(v.map((x) => x.name.toLowerCase())) && once(v.map((x) => x[kind]));
}

/**
 * The reserved rule by name (C12, who connects to a program's scope): `own` holds the units or labels of
 * --daemon-unit, --service-unit and --gateway-label. A label compares in lowercase; a unit (or its Id) as written.
 */
export function reservedName(kind: ProgramKind, id: string, own: readonly string[] = []): boolean {
  if (kind === "unit") return own.includes(id) || LINUX_RESERVED.some((p) => id.startsWith(p));
  const l = id.toLowerCase();
  return own.some((o) => o.toLowerCase() === l) || MAC_RESERVED.some((p) => l === p || l.startsWith(`${p}.`));
}

/**
 * C12's field rule of `programs` for a service whose hello lists the feature, after the shape step: the items, and the
 * prefix in a scope of `sessions`, of `remote`, of `session_ended` and of `launch_check`. True: a bad request.
 */
export function programsBreak(req: Record<string, unknown>, kind: ProgramKind): boolean {
  if (req.op === "session_ended" || req.op === "launch_check") return progScope(req.scope);
  if (req.op !== "set_sessions") return false;
  const scoped = (v: unknown) => Array.isArray(v) && v.some((x) => isObj(x) && progScope(x.scope));
  if (scoped(req.sessions) || scoped(req.remote)) return true;
  return Object.hasOwn(req, "programs") && !programsFit(req.programs, kind, isObj(req.box) ? req.box.hosts : undefined);
}
