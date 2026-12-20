// The allowlist per scope (contract C4's set_scopes rules, C5's entries, applied to C10's allowlist line; C11, the
// scope's list; chrome-extension docs/protocol.md is the master). The daemon writes the object of each set_scopes that
// the receiver confirmed as one line: {"t":"allowlist","lists":{...},"scopes":{...},"default":...}. The relay applies
// the same rules to it as the receiver applies to set_scopes, so both sides have the same lists: the shared vector
// test/vectors/chrome-extension-<commit>/scopes.json checks both. The port follows chrome-extension's
// agent/scopes.js and shared/domains.js. With the peer check (board ab-v16.51) the line also carries each session's
// roots: parseRoots applies C11's rules for them (the scope's session, the roots in the line).
//
// The blanket scope (board ab-4wh.3): this parse gives a local scope "*" only in a blanket-shaped object (PUBLIC, below,
// the receiver 0.3.16's rule), with no entries. Only the model of the service's blanket Chrome gives such a scope its
// hosts (src/relay/model.ts, entriesOf): "*" with each name of the line's `exclude` as "!<name>", which covers() reads as
// every host of the public host class (../host-class.ts) minus those names. normalizeEntry refuses "*" and "!", so no
// list of a line can hold them.

import { canonicalAddress, MAX_ADDRESSES } from "../addresses.ts";
import { ANY_HOST, EXCLUDE, publicHost } from "../host-class.ts";

export { addressHostCovers } from "../addresses.ts";

/** A scope and a list name: C11's scope pattern. Every agentwatch session name matches it. */
export const SCOPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * C11's remote scope (stage 5; board ab-v16.94.7.1): `<box>/<session>`, two names of the scope pattern with one `/`. A
 * local scope has no `/`, so the two never meet. SCOPE stays local: each list, sign-in or file name keeps it. Only the
 * scope and control code take this pattern (C12's shape step of set_sessions' `remote` items).
 */
export const REMOTE_SCOPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** A local scope or a remote scope (C11). */
export const isAnyScope = (v: unknown): v is string => typeof v === "string" && (SCOPE.test(v) || REMOTE_SCOPE.test(v));
const isName = (v: unknown): v is string => typeof v === "string" && SCOPE.test(v);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const REFUSED = ["://", "/", "[", "]", ":", "*", "@"];

/**
 * A local scope's value "*" (C4, the blanket profile; the receiver 0.3.16, chrome-extension agent/scopes.js at 4a4eb50):
 * it applies only in a blanket-shaped object (`lists` an empty object, `default` null, `operator` null or absent, one
 * scope, and a good `exclude` or none); any other "*" counts 1 and applies as null, as before. listOf gives "*", so the
 * relay admits a connection of such a scope (model.ts noList). entriesOf gives null, so layer 1 refuses each URL of its
 * Page.navigate (main frame) and Target.createTarget. Other ways to move a tab (for example Runtime.evaluate of
 * `location`) reach the receiver, whose public rules (C5) judge the host. The blanket routing (board ab-4wh.3) gives
 * "*" its hosts; until that build no service sends "*".
 */
export const PUBLIC = "*";
const EXCLUDE_LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;
const excludeName = (e: unknown) => typeof e === "string" && e.length <= 253 && e.split(".").every((l) => EXCLUDE_LABEL.test(l)) && !/^[0-9.]+$/.test(e);
/** C4's `exclude`: at most 8 names of at most 512 characters in all, each as C5 writes an entry (one label allowed). */
const goodExclude = (x: unknown) => Array.isArray(x) && x.length <= 8 && x.join("").length <= 512 && x.every(excludeName);
/** The blanket shape (C4). parseScopes calls it only when `scopes` is an object. */
const blanketShaped = (m: Record<string, unknown>) => isObject(m.lists) && Object.keys(m.lists).length === 0 && m.default === null
  && (!Object.hasOwn(m, "operator") || m.operator === null) && Object.keys(m.scopes as object).length === 1
  && (!Object.hasOwn(m, "exclude") || goodExclude(m.exclude));
/**
 * The repo shape (C11, the repo profiles: C4's change for a receiver with `repo_scopes`): `lists` empty, `default` null,
 * `operator` "*", one local scope or more, each "*", and a good `exclude`; unlike the blanket shape, none is no repo shape.
 * With the receiver's feature `travel_scopes` the shape takes a remote scope with "*" too (C4's vectors; only a travel's link
 * has one: the service's rule, never the receiver's).
 */
const repoShaped = (m: Record<string, unknown>, travel: boolean) => isObject(m.lists) && Object.keys(m.lists).length === 0 && m.default === null && m.operator === PUBLIC
  && Object.keys(m.scopes as object).length >= 1 && Object.entries(m.scopes as object).every(([s, v]) => v === PUBLIC && (travel ? isAnyScope(s) : isName(s)))
  && goodExclude(m.exclude);

/** C5: the normalized form of an allowlist entry, or null when the entry is refused. */
export function normalizeEntry(input: unknown): string | null {
  if (typeof input !== "string") return null;
  let s = input.trim();
  if (s === "" || REFUSED.some((n) => s.includes(n)) || /\s/.test(s)) return null;
  if (s.endsWith(".")) s = s.slice(0, -1);
  if (s === "" || s.endsWith(".")) return null;
  if (/[\u0000-\u007f]/.test(s.replace(/[A-Za-z0-9.-]/g, ""))) return null;
  if (/\p{C}/u.test(s) || /[。．｡]/.test(s) || /[ßς]/.test(s)) return null;
  let host: string;
  try { host = new URL(`http://${s}`).hostname.toLowerCase(); } catch { return null; }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.length === 0 || host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  for (const l of labels) if (l.length < 1 || l.length > 63 || l.startsWith("-") || l.endsWith("-")) return null;
  return host;
}

/**
 * An entry covers itself and every subdomain (C5, O10). A blanket scope's "*" (only the blanket model gives it: model.ts)
 * covers each host of the public host class, and nothing else; an entry "!<name>" (the line's `exclude`: the box's own
 * names) takes that name and each name under it out.
 */
export const covers = (entries: readonly string[], host: string) => {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (entries.some((d) => d.startsWith(EXCLUDE) && (h === d.slice(1) || h.endsWith(`.${d.slice(1)}`)))) return false;
  return entries.some((d) => (d === ANY_HOST ? publicHost(host) : host === d || host.endsWith(`.${d}`)));
};

/** What applies of one allowlist line. A scope or list that applies as absent is not there. */
export class ScopeSet {
  readonly lists: ReadonlyMap<string, readonly string[]>;
  readonly scopes: ReadonlyMap<string, string | null>;
  /** C4's `addresses` that apply: a local scope that has a list in the line -> its canonical addresses. */
  readonly addresses: ReadonlyMap<string, readonly string[]>;
  readonly default: string | null;
  /** C4's count of what the rules refused (the receiver's answer carries it; the relay only logs it). */
  readonly refused: number;
  /** The line's `scopes` and `lists` are objects: only then does the relay drop the tabs of a scope with no list (C11). */
  readonly applied: boolean;
  /** With the peer check, a scope that `scopes` does not name has no list, whatever `default` says (C11, the scope's list). */
  readonly namedOnly: boolean;

  constructor(o: { lists: Map<string, string[]>; scopes: Map<string, string | null>; default: string | null; refused: number; applied: boolean; namedOnly?: boolean; addresses?: Map<string, string[]> }) {
    this.lists = o.lists; this.scopes = o.scopes; this.default = o.default; this.refused = o.refused; this.applied = o.applied; this.namedOnly = o.namedOnly ?? false;
    this.addresses = o.addresses ?? new Map();
  }

  addressesOf(scope: string): readonly string[] {
    return this.addresses.get(scope) ?? [];
  }

  /**
   * A scope's list: its `scopes` entry when it has one (no fall-back to `default`), else `default` (with the peer check:
   * none); null when that list is not in `lists`. A remote scope that `scopes` does not name has no list: `default`
   * applies only to a local scope (C4, chrome-extension's C1; stage 5 T2, board ab-v16.94.7.3).
   */
  listOf(scope: string): string | null {
    const name = this.scopes.has(scope) ? this.scopes.get(scope)! : this.namedOnly || REMOTE_SCOPE.test(scope) ? null : this.default;
    if (name === PUBLIC) return PUBLIC; // a local scope's "*" (C4, the blanket profile): only parseScopes gives it
    return name !== null && this.lists.has(name) ? name : null;
  }

  /** The entries of a scope's list, or null for a scope with no list (and for a scope with "*": see PUBLIC). */
  entriesOf(scope: string): readonly string[] | null {
    const name = this.listOf(scope);
    return name === null || name === PUBLIC ? null : this.lists.get(name)!;
  }

  /** Every entry of every list: automatic downloads are allowed for each (C11). */
  union(): string[] {
    return [...new Set([...this.lists.values()].flat())];
  }
}

/**
 * C4's rules, applied to one allowlist line (or one set_scopes object). The relay ignores the line's `operator` field
 * (no connection sees a marked tab); `roots` is parseRoots's. `namedOnly`: the relay runs with the peer check, so a
 * scope that the line does not name gets no list (C11, the scope's list). `remote`: the model inside the service (stage 5
 * T2, board ab-v16.94.7.3) also applies the entry of a remote scope, `<box>/<session>`, whose list is the one that its
 * item names (C11); a list name keeps the local pattern, as C4's shared vector says since the receiver 0.3.10 (board
 * ab-v16.94.7.7). Without it (agentwatch's relay, which serves no remote scope: C11's 403) a remote scope applies as
 * absent and counts 1 (fail closed). `repo`: the line of a repo profile's link, whose receiver has `repo_scopes`. `travel`
 * (with `repo` and `remote`): the line of a travel's link, whose receiver has `travel_scopes`: the only line that gives a
 * remote scope "*". `addresses`: the line may carry C4's `addresses` (the service's models: the service puts the key in
 * a link's line only while that link's receiver lists the feature `addresses`, as in its set_scopes); without it the key
 * is ignored, with no count, as a receiver without the feature ignores it.
 */
export function parseScopes(msg: unknown, opts: { namedOnly?: boolean; remote?: boolean; repo?: boolean; travel?: boolean; addresses?: boolean } = {}): ScopeSet {
  const isScopeName = opts.remote ? isAnyScope : isName;
  const m = isObject(msg) ? msg : {};
  let refused = 0;
  const lists = new Map<string, string[]>();
  if (isObject(m.lists)) {
    for (const [name, v] of Object.entries(m.lists)) {
      // A list whose name does not match, or whose value is not an array, applies as absent: 1, and 1 more per entry.
      if (!isName(name) || !Array.isArray(v)) { refused += 1 + (Array.isArray(v) ? v.length : 0); continue; }
      // An entry that is not normalized is refused, and the other entries apply: so a bad entry never keeps a wider rule.
      const ok = v.filter((e): e is string => typeof e === "string" && normalizeEntry(e) === e);
      refused += v.length - ok.length;
      lists.set(name, ok);
    }
  } else refused += 1;
  const scopes = new Map<string, string | null>();
  if (isObject(m.scopes)) {
    const travel = opts.travel === true && opts.repo === true && opts.remote === true;
    const blanket = travel ? repoShaped(m, true) : blanketShaped(m) || (opts.repo === true && repoShaped(m, false));
    for (const [scope, v] of Object.entries(m.scopes)) {
      if (!isScopeName(scope)) refused += 1; // applies as absent: no connection can name it (C11's 404)
      else if (v === PUBLIC && blanket && (travel ? isAnyScope(scope) : isName(scope))) scopes.set(scope, PUBLIC); // "*" (C4, 0.3.16; a travel's remote scope: 0.3.23)
      else if (v === null || isName(v)) scopes.set(scope, v);
      else { refused += 1; scopes.set(scope, null); } // no list, and no fall-back to default
    }
  } else refused += 1;
  let def: string | null = null;
  if (isName(m.default)) def = m.default;
  else if (m.default !== null) refused += 1; // also a missing default
  // No scope gets the default list while the daemon's scopes are not known.
  if (!isObject(m.scopes)) def = null;
  if (Object.hasOwn(m, "operator") && m.operator !== null && m.operator !== "*" && !isName(m.operator)) refused += 1;
  const addresses = new Map<string, string[]>();
  if (opts.addresses === true && Object.hasOwn(m, "addresses")) {
    if (!isObject(m.addresses)) refused += 1;
    else {
      // A remote scope never gets addresses, and the blanket stays public-only (C4; the receiver's twin rule).
      const blanket = isObject(m.scopes) && blanketShaped(m);
      const hasList = (scope: string) => {
        if (!isName(scope) || blanket || !scopes.has(scope)) return false;
        const v = scopes.get(scope)!;
        return v === PUBLIC || (v !== null && lists.has(v));
      };
      for (const [scope, v] of Object.entries(m.addresses)) {
        if (!hasList(scope) || !Array.isArray(v) || v.length > MAX_ADDRESSES || new Set(v).size !== v.length) {
          refused += 1 + (Array.isArray(v) ? v.length : 0);
          continue;
        }
        const ok = v.filter(canonicalAddress);
        refused += v.length - ok.length;
        addresses.set(scope, ok);
      }
    }
  }
  return new ScopeSet({ lists, scopes, default: def, refused, applied: isObject(m.lists) && isObject(m.scopes), namedOnly: opts.namedOnly, addresses });
}

/** A session's root (C11, the scope's session): the pid of its tmux pane's process and that process's start time. */
export type Root = { readonly pid: number; readonly start: number };
/** The roots of one allowlist line that apply, by scope (also of a scope that `scopes` does not name). */
export type Roots = ReadonlyMap<string, readonly Root[]>;

/**
 * C11's rules for the line's `roots` (the scope's session, the roots in the line): a `roots` that is not an object
 * applies as an empty object; an entry whose scope does not match the scope pattern, or whose value is not a list,
 * applies as absent; an item that is not an object with an integer `pid` from 2 to 2^53 - 1 and an integer `start`
 * from 0 to 2^53 - 1 is dropped, and the other items of its list apply; the other fields of an item are ignored. A
 * root that one scope names twice is one root. A line with no `roots` field gives every scope no root.
 */
export function parseRoots(msg: unknown): Map<string, Root[]> {
  const out = new Map<string, Root[]>();
  const roots = isObject(msg) ? msg.roots : undefined;
  if (!isObject(roots)) return out;
  for (const [scope, v] of Object.entries(roots)) {
    if (!isName(scope) || !Array.isArray(v)) continue;
    const list: Root[] = [];
    for (const item of v) {
      if (!isObject(item)) continue;
      const { pid, start } = item;
      if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 2) continue;
      if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 0) continue;
      if (!list.some((r) => r.pid === pid && r.start === start)) list.push({ pid, start });
    }
    out.set(scope, list);
  }
  return out;
}
