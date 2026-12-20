// The allowlist: matching (ported from vedlo's chrome.test.ts) and the consumer's file. There is no
// built-in denylist: the operator's list alone decides which hosts pass (O12).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addressCovers, addressHostCovers } from "../src/addresses.ts";
import { ADDRESS_MARK, assertNavigationUrl, guardMatcher, isAllowedUrl, loadAllowlist, validateAllowlist } from "../src/allowlist.ts";
import { NotAllowedError } from "../src/errors.ts";
import { tempDir } from "./temp-dirs.ts";

test("allowlist matching: a host matches itself and its subdomains; only http(s) and about:blank", () => {
  const allow = ["suno.com"];
  assert.ok(isAllowedUrl("https://suno.com/create", allow));
  assert.ok(isAllowedUrl("https://studio-api.suno.com/x", allow));
  assert.ok(isAllowedUrl("http://suno.com/", allow));
  assert.ok(!isAllowedUrl("https://notsuno.com/", allow));
  assert.ok(!isAllowedUrl("https://suno.com.evil.io/", allow));
  assert.ok(!isAllowedUrl("file:///etc/passwd", allow));
  assert.ok(!isAllowedUrl("javascript:alert(1)", allow));
  assert.ok(!isAllowedUrl("chrome://settings", allow));
  assert.ok(!isAllowedUrl("not a url", allow));
  assert.ok(isAllowedUrl("about:blank", allow));
  assert.ok(isAllowedUrl("HTTPS://SUNO.COM/", allow), "hosts compare in lowercase");
});

test("no built-in denylist: a mail, account or admin host validates and matches when the operator lists it", () => {
  const entries = ["gmail.com", "accounts.google.com", "mail.example.com", "admin.example.com", "bank.example.com", "dash.cloudflare.com"];
  assert.deepEqual(validateAllowlist(entries), entries);
  for (const url of ["https://gmail.com/", "https://accounts.google.com/signin", "https://mail.example.com/inbox", "https://eu.mail.example.com/",
    "https://admin.example.com/", "https://bank.example.com/accounts/1", "https://dash.cloudflare.com/"])
    assert.ok(isAllowedUrl(url, entries), url);
  for (const url of ["https://mail.google.com/", "https://myaccount.google.com/", "https://example.com/", "https://webmail.example.com/",
    "https://gmail.com.evil.io/", "https://notgmail.com/", "file:///example/x/mail", "javascript:alert(1)"])
    assert.ok(!isAllowedUrl(url, entries), `still only what the list names: ${url}`);
});

test("a broad entry covers every subdomain, mail, account and admin hosts included", () => {
  const allow = ["google.com", "example.com", "yahoo.com"];
  for (const url of ["https://mail.google.com/mail/u/0", "https://accounts.google.com/", "https://admin.google.com/", "https://docs.google.com/",
    "https://mail.example.com/", "https://webmail.example.com/", "https://admin.example.com/", "https://bank.example.com/", "https://mail.yahoo.com/"])
    assert.ok(isAllowedUrl(url, allow), url);
  assert.ok(!isAllowedUrl("https://gmail.com/", allow), "gmail.com is not a subdomain of google.com");
});

test("the library exports no denylist", async () => {
  const lib: Record<string, unknown> = await import("../src/index.ts");
  for (const name of ["isDeniedHost", "DENIED_HOSTS", "DENIED_FIRST_LABELS"]) assert.ok(!(name in lib), name);
});

test("an allowlist file is validated: host names only, never a top-level domain, a scheme, a port, a path or a wildcard", () => {
  const dir = tempDir("ab-allow-");
  try {
    const file = join(dir, "sites.json");
    writeFileSync(file, JSON.stringify({ _comment: "hosts", allow: ["suno.com", "midjourney.com", "localhost", "127.0.0.1", "gmail.com", "mail.suno.com"] }));
    assert.deepEqual(loadAllowlist(file), ["suno.com", "midjourney.com", "localhost", "127.0.0.1", "gmail.com", "mail.suno.com"]);
    for (const bad of [["com"], ["*.suno.com"], ["https://suno.com"], ["suno.com/x"], ["suno.com:443"], ["Suno.com"], [""], [1],
      ["gmail"], ["*.gmail.com"], ["https://accounts.google.com"], ["mail.example.com:443"], ["mail.example.com/inbox"], ["GMAIL.COM"], ["suno.com", "*"]])
      assert.throws(() => validateAllowlist(bad), /allowlist/, JSON.stringify(bad));
    assert.throws(() => validateAllowlist("suno.com"), /must be an array/);
    writeFileSync(file, "{ not json");
    assert.throws(() => loadAllowlist(file), /cannot read the allowlist/);
    assert.throws(() => loadAllowlist(join(dir, "missing.json")), /cannot read the allowlist/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a refusal names only the host, never the full URL", () => {
  const e = new NotAllowedError("https://bank.example.com/accounts/123?session=secret");
  assert.equal(e.message, "refusing: bank.example.com is not on the allowlist");
  assert.equal(e.code, "not_allowed");
});

const addressesV = JSON.parse(readFileSync(new URL("./vectors/chrome-extension-e47dc5e/addresses.json", import.meta.url), "utf8"));

test("the address rule's match (the shared vectors' addresses.json, match): an address covers exactly its own http(s) host, every port, any user name", () => {
  assert.ok(addressesV.match.length >= 12);
  for (const v of addressesV.match) {
    assert.equal(addressCovers(v.addresses, v.url), v.covers, `${v.url} ${JSON.stringify(v.addresses)}`);
    let host = "";
    try { host = new URL(v.url).hostname; } catch {}
    if (/^https?:/.test(v.url)) assert.equal(addressHostCovers(v.addresses, host), v.covers, `the host of ${v.url}`);
  }
});

test("the allowlist file's addresses: an optional array of canonical addresses, each covering exactly that address (the vectors' match) in isAllowedUrl, guardMatcher and assertNavigationUrl; anything else refuses the whole file", () => {
  const dir = tempDir("ab-allow-addr-");
  try {
    const file = join(dir, "sites.json");
    writeFileSync(file, JSON.stringify({ allow: ["suno.com"], addresses: ["10.0.1.1", "::1"] }));
    const allow = loadAllowlist(file);
    assert.deepEqual(allow, ["suno.com", `${ADDRESS_MARK}10.0.1.1`, `${ADDRESS_MARK}::1`]);
    for (const v of addressesV.match) {
      const list = loadOne(dir, { allow: ["suno.com"], addresses: v.addresses });
      assert.equal(isAllowedUrl(v.url, list), v.covers, `isAllowedUrl ${v.url}`);
      let host = "";
      try { host = new URL(v.url).hostname; } catch {}
      if (/^https?:/.test(v.url) && !v.url.includes("example.com")) assert.equal(guardMatcher(list)(host), v.covers, `guardMatcher ${v.url}`);
    }
    assert.ok(isAllowedUrl("https://suno.com/", allow) && isAllowedUrl("http://[::1]:8080/x", allow) && isAllowedUrl("https://10.0.1.1:8443/", allow));
    assert.ok(!isAllowedUrl("http://10.0.1.2/", allow) && !isAllowedUrl("http://127.0.0.1/", allow) && !isAllowedUrl("http://x.10.0.1.1/", allow));
    assert.doesNotThrow(() => assertNavigationUrl("http://10.0.1.1/", allow));
    assert.throws(() => assertNavigationUrl("http://10.0.1.2/", allow), NotAllowedError);
    const guard = guardMatcher(allow);
    assert.deepEqual([guard("suno.com"), guard("10.0.1.1"), guard("[::1]"), guard("10.0.1.2"), guard("1.1")], [true, true, true, false, false]);
    // A repo profile's copy: "*" and its addresses; the class still refuses every other IP host.
    const star = loadOne(dir, { allow: ["*"], addresses: ["127.0.0.1"] });
    assert.deepEqual(star, ["*", `${ADDRESS_MARK}127.0.0.1`]);
    assert.ok(isAllowedUrl("http://127.0.0.1:3000/", star) && isAllowedUrl("https://example.org/", star) && !isAllowedUrl("http://127.0.0.2/", star) && !isAllowedUrl("http://localhost/", star));
    assert.deepEqual([guardMatcher(star)("127.0.0.1"), guardMatcher(star)("example.org"), guardMatcher(star)("10.0.0.1")], [true, true, false]);
    // No key, and an empty array: no address.
    assert.deepEqual(loadOne(dir, { allow: ["suno.com"] }), ["suno.com"]);
    assert.deepEqual(loadOne(dir, { allow: ["suno.com"], addresses: [] }), ["suno.com"]);
    for (const bad of ["10.0.1.1", null, {}, [5], ["010.0.1.1"], ["[::1]"], ["FE80::1"], ["10.0.1.1:80"], ["10.0.0.0/8"], ["fe80::1%eth0"], ["example.com"], ["10.0.1.1", "x"]]) {
      writeFileSync(file, JSON.stringify({ allow: ["suno.com"], addresses: bad }));
      assert.throws(() => loadAllowlist(file), /"addresses" must be an array of IP addresses/, JSON.stringify(bad));
    }
    // The library's own array takes no mark: only the file's addresses make an address entry.
    assert.throws(() => validateAllowlist([`${ADDRESS_MARK}10.0.1.1`]), /allowlist/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function loadOne(dir: string, body: unknown): string[] {
  const file = join(dir, "one.json");
  writeFileSync(file, JSON.stringify(body));
  return loadAllowlist(file);
}
