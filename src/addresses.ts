// The address rule of a list entry (C5, an address entry; C4, the IP addresses of a list): chrome-extension's
// test/vectors/addresses.json (copied in test/vectors/chrome-extension-e47dc5e/) is the rule (addressOrder,
// canonicalNote, cap, matchNote), shared with chrome-extension's receiver and agentwatch. The one implementation for
// the service (lists/hosts.ts re-exports it), the relay (relay/scopes.ts) and the client (allowlist.ts). Every name-only
// path keeps the host rules, which refuse each IP address.

/** An entry that the host rules or the address rule refuse; `reason` is the text for the operator (it never holds the entry). */
export class EntryError extends Error {
  readonly reason: string;
  constructor(reason: string) { super(reason); this.name = "EntryError"; this.reason = reason; }
}

/** A list holds at most this many addresses, and a scope's value of set_scopes too (the vectors' `cap`). */
export const MAX_ADDRESSES = 32;

const DOTTED_QUAD = /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$/;
const NOT_AN_ADDRESS = "the address is not valid";

function ipv6Address(inner: string): string {
  if (!inner.includes(":") || !/^[0-9A-Fa-f:.]+$/.test(inner)) throw new EntryError(NOT_AN_ADDRESS);
  let host: string;
  try { host = new URL(`http://[${inner}]/`).hostname; } catch { throw new EntryError(NOT_AN_ADDRESS); }
  return host.slice(1, -1);
}

function readsAsIpv4(s: string): boolean {
  try { return DOTTED_QUAD.test(new URL(`http://${s}/`).hostname); } catch { return false; }
}

/** The canonical form of an address entry of a list, or an EntryError with the reason (never the entry). */
export function normalizeAddress(input: unknown): string {
  if (typeof input !== "string") throw new EntryError("the entry must be text");
  const s = input.trim();
  if (s === "") throw new EntryError("the entry is empty");
  if (/\s/.test(s)) throw new EntryError("whitespace is not allowed");
  if (s.includes("://")) throw new EntryError("paste the host only");
  if (s.includes("/")) throw new EntryError(/^[0-9]{1,3}$/.test(s.slice(s.lastIndexOf("/") + 1)) ? "a range is not allowed" : "paste the host only");
  if (s.includes("@")) throw new EntryError("a user name is not allowed");
  if (s.includes("*")) throw new EntryError("a wildcard is not allowed");
  if (s.includes("%")) throw new EntryError("a zone is not allowed");
  if (s.startsWith("[")) {
    const m = /^\[([^[\]]*)\]([^[\]]*)$/.exec(s);
    if (m === null) throw new EntryError(NOT_AN_ADDRESS);
    if (m[2] !== "") throw new EntryError(m[2].startsWith(":") ? "a port is not allowed" : NOT_AN_ADDRESS);
    return ipv6Address(m[1]);
  }
  const colons = s.split(":").length - 1;
  if (colons === 1) throw new EntryError("a port is not allowed");
  if (colons >= 2) return ipv6Address(s);
  if (DOTTED_QUAD.test(s)) return s;
  if (/^[0-9A-Fa-fXx.]+$/.test(s) && readsAsIpv4(s)) throw new EntryError("write the address as four decimal numbers with no leading zero");
  throw new EntryError(NOT_AN_ADDRESS);
}

/** The canonical address, or null when the address rule refuses it. */
export function addressOrNull(input: unknown): string | null {
  try { return normalizeAddress(input); } catch { return null; }
}

/** `e` is an address in its canonical form (the rule gives it back unchanged). */
export const canonicalAddress = (e: unknown): e is string => typeof e === "string" && addressOrNull(e) === e;

/**
 * One of `addresses` (canonical) is `host`, a host as the URL parser gives it (an IPv6 host in brackets): exact match,
 * so an IPv4-mapped IPv6 host never matches an IPv4 entry (the vectors' `matchNote`).
 */
export function addressHostCovers(addresses: readonly string[], host: string): boolean {
  if (typeof host !== "string" || addresses.length === 0) return false;
  return addresses.includes(host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host);
}

/** One of `addresses` covers the http or https URL `url`, on every port and with any user name (the vectors' `match`). */
export function addressCovers(addresses: readonly string[], url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return (u.protocol === "http:" || u.protocol === "https:") && addressHostCovers(addresses, u.hostname);
}
