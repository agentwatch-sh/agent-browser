// Allowlist entry rules (contract C5). ES module; never injected into a page.

const REFUSED = [
  ["://", "paste the host only"],
  ["/", "paste the host only"],
  ["[", "an IP address is not allowed"],
  ["]", "an IP address is not allowed"],
  [":", "a port is not allowed"],
  ["*", "a wildcard is not allowed"],
  ["@", "a user name is not allowed"],
];

function fail(reason) {
  return { ok: false, reason };
}

export function normalizeEntry(input) {
  if (typeof input !== "string") return fail("the entry must be text");
  let s = input.trim();
  if (s === "") return fail("the entry is empty");
  for (const [needle, reason] of REFUSED) {
    if (s.includes(needle)) return fail(reason);
  }
  if (/\s/.test(s)) return fail("whitespace is not allowed");
  if (s.endsWith(".")) s = s.slice(0, -1);
  if (s === "" || s.endsWith(".")) return fail("the host ends with extra dots");
  if (/[\u0000-\u007f]/.test(s.replace(/[A-Za-z0-9.-]/g, ""))) return fail("a character is not allowed");
  if (/\p{C}/u.test(s)) return fail("a control or invisible character is not allowed");
  if (/[\u3002\uff0e\uff61]/.test(s)) return fail("use a plain dot between labels");
  if (/[\u00df\u03c2]/.test(s)) return fail("use the punycode form");
  let host;
  try {
    host = new URL("http://" + s).hostname;
  } catch {
    return fail("the host is not valid");
  }
  host = host.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return fail("an IP address is not allowed");
  if (host.length === 0 || host.length > 253) return fail("the host is too long");
  if (!/^[a-z0-9.-]+$/.test(host)) return fail("the host is not valid");
  const labels = host.split(".");
  if (labels.some((l) => l === "")) return fail("a label is empty");
  if (labels.length < 2) return fail("the host needs at least two labels");
  for (const label of labels) {
    if (label.length < 1 || label.length > 63) return fail("a label must be 1 to 63 characters");
    if (!/^[a-z0-9-]+$/.test(label)) return fail("a label has a character that is not allowed");
    if (label.startsWith("-") || label.endsWith("-")) return fail("a label must not start or end with a hyphen");
  }
  return { ok: true, entry: host };
}

// An address entry of a list (C5): test/vectors/addresses.json holds the
// order of the checks and their texts.
const IPV4 = /^(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}$/;

function ipv6(inner) {
  if (!inner.includes(":") || !/^[0-9A-Fa-f:.]+$/.test(inner)) return fail("the address is not valid");
  try {
    return { ok: true, entry: new URL(`http://[${inner}]/`).hostname.slice(1, -1) };
  } catch {
    return fail("the address is not valid");
  }
}

function parsesAsIpv4(s) {
  try {
    return IPV4.test(new URL(`http://${s}/`).hostname);
  } catch {
    return false;
  }
}

export function normalizeAddress(input) {
  if (typeof input !== "string") return fail("the entry must be text");
  const s = input.trim();
  if (s === "") return fail("the entry is empty");
  if (/\s/.test(s)) return fail("whitespace is not allowed");
  if (s.includes("://")) return fail("paste the host only");
  if (s.includes("/")) return fail(/^[0-9]{1,3}$/.test(s.slice(s.lastIndexOf("/") + 1)) ? "a range is not allowed" : "paste the host only");
  // These gates keep a user part, a backslash or a zone from the URL parser,
  // which would read another host out of them.
  if (s.includes("@")) return fail("a user name is not allowed");
  if (s.includes("*")) return fail("a wildcard is not allowed");
  if (s.includes("%")) return fail("a zone is not allowed");
  if (s.startsWith("[")) {
    const m = /^\[([^[\]]*)\]([^[\]]*)$/.exec(s);
    if (!m) return fail("the address is not valid");
    if (m[2] !== "") return fail(m[2].startsWith(":") ? "a port is not allowed" : "the address is not valid");
    return ipv6(m[1]);
  }
  const colons = s.split(":").length - 1;
  if (colons === 1) return fail("a port is not allowed");
  if (colons >= 2) return ipv6(s);
  if (IPV4.test(s)) return { ok: true, entry: s };
  if (/^[0-9A-Fa-fXx.]+$/.test(s) && parsesAsIpv4(s)) return fail("write the address as four decimal numbers with no leading zero");
  return fail("the address is not valid");
}

// The rule of an operator's list change. Every name-only path keeps
// normalizeEntry alone.
export function normalizeListEntry(input) {
  if (typeof input !== "string") return fail("the entry must be text");
  const s = input.trim();
  if (s === "") return fail("the entry is empty");
  let t = s.split("/")[0];
  if (t.endsWith(".")) t = t.slice(0, -1);
  const last = t.slice(t.lastIndexOf(".") + 1);
  const r = s.startsWith("[") || (s.includes(":") && !s.includes("://")) || /^(?:[0-9]+|0x[0-9a-f]*)$/i.test(last) ? normalizeAddress(input) : null;
  if (r !== null) return r.ok ? { ok: true, kind: "address", entry: r.entry } : r;
  const h = normalizeEntry(input);
  return h.ok ? { ok: true, kind: "host", entry: h.entry } : h;
}

// host as the URL parser gives it (an IPv6 host in brackets).
export function addressHostCovers(addresses, host) {
  if (!Array.isArray(addresses) || typeof host !== "string") return false;
  return addresses.includes(host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host);
}

export function addressCovers(addresses, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  return addressHostCovers(addresses, u.hostname);
}

export function covers(entry, host) {
  return host === entry || host.endsWith("." + entry);
}

export function domainCandidates(host) {
  const labels = host.split(".");
  if (labels.length < 2) return [host];
  const out = [];
  for (let i = 0; i <= labels.length - 2; i++) out.push(labels.slice(i).join("."));
  return out;
}

export function fallbackDomain(host) {
  const labels = host.split(".");
  return labels.length <= 2 ? host : labels.slice(-2).join(".");
}
