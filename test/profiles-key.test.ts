// The key of a repo profile and its paths (C12, the repo profiles: the profile of a scope, the folder, the link).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isProfileKey, JOBS, profileKey, profilePaths, SOCKET_MAX } from "../src/service/profiles/key.ts";
import { listNameFor, NO_REPO, UNREAD_LIST } from "../src/service/lists/hosts.ts";
import { jobListName } from "../src/service/stage1c.ts";
import { JOB_KIND_NAMES, jobScope } from "../src/service/jobs/kinds.ts";
import { wrapperPath } from "../src/service/link/manifest.ts";
import { profilesDir } from "../src/service/unit/paths.ts";

test("profileKey: the list name for a repo, no-repo for no repo, null for unread-repo, jobs for a job's scope", () => {
  const local = (repo: string | null, list: string) => profileKey({ repo, list, remote: false });
  assert.equal(local("acme/web", listNameFor("acme/web")), "acme.web");
  // A repo whose dotted name is no scope name gets the hash form of its list name, and that is its key.
  const long = `acme/${"x".repeat(80)}`;
  assert.match(listNameFor(long), /^r-[0-9a-f]{16}$/);
  assert.equal(local(long, listNameFor(long)), listNameFor(long));
  // The book's repo as set_sessions gave it: the list is of its normalized form.
  assert.equal(local(" Acme/Web ", listNameFor("acme/web")), "acme.web");
  assert.equal(local(null, NO_REPO), NO_REPO);
  // A repo of another shape counts as no repo (scopes.ts, listOfRow).
  assert.equal(local("not a repo", NO_REPO), NO_REPO);
  assert.equal(local(null, UNREAD_LIST), null);
  assert.equal(local("acme/web", UNREAD_LIST), null);
  for (const kind of JOB_KIND_NAMES) assert.equal(local(null, jobListName(jobScope(kind))), JOBS, kind);
  assert.equal(JOBS, "jobs");
});

test("profileKey fails closed: a remote item has no profile, also with the list no-repo or a job's list name; a repo's list with no repo or another repo, and a name of no profile, give no key", () => {
  // A remote item names its own list and has no repo (control.ts, the remote item; stage1c.ts, remoteRow).
  for (const list of [NO_REPO, jobListName(jobScope(JOB_KIND_NAMES[0])), "acme.web", UNREAD_LIST]) assert.equal(profileKey({ repo: null, list, remote: true }), null, `remote ${list}`);
  assert.equal(profileKey({ repo: "acme/web", list: "acme.web", remote: true }), null);
  const local = (repo: string | null, list: string) => profileKey({ repo, list, remote: false });
  assert.equal(local(null, "acme.web"), null);
  assert.equal(local("acme/other", "acme.web"), null);
  assert.equal(local("acme/web", "jobs_linkedin_profile-pdf"), null, "a job's row has no repo");
  for (const list of ["blanket", "", "jobs", "r-123", "some_list", "../x", "a/b"]) assert.equal(local(null, list), null, JSON.stringify(list));
});

test("isProfileKey: a repo's list name, no-repo and jobs; never unread-repo, blanket or a name that is no folder name", () => {
  for (const k of ["acme.web", "a.b", "r-0123456789abcdef", NO_REPO, JOBS]) assert.ok(isProfileKey(k), k);
  for (const k of [UNREAD_LIST, "blanket", "", "r-0123456789abcde", "r-0123456789ABCDEF", "jobs_x", "plain", "../a.b", "a.b/c", ".a.b", `a.${"b".repeat(70)}`, 7, null])
    assert.ok(!isProfileKey(k), JSON.stringify(k));
});

test("profilePaths: <state>/profiles/<key>/ with profile, home and xauth; the wrapper agent-browser-host-<key>; link-<key>.sock next to link.sock", () => {
  const a = profilePaths("/s", "acme.web", "/run/ab/link.sock"), b = profilePaths("/s", NO_REPO, "/run/ab/link.sock");
  assert.equal(profilesDir("/s"), "/s/profiles");
  assert.deepEqual(a, {
    dir: "/s/profiles/acme.web", profile: "/s/profiles/acme.web/profile", home: "/s/profiles/acme.web/home",
    wrapper: `${wrapperPath("/s")}-acme.web`, socket: "/run/ab/link-acme.web.sock", xauth: "/s/profiles/acme.web/xauth",
  });
  assert.equal(a.wrapper, "/s/agent-browser-host-acme.web");
  for (const k of Object.keys(a) as (keyof typeof a)[]) assert.notEqual(a[k], b[k], k);
  assert.equal(profilePaths("/s", JOBS, "/run/ab/link.sock").dir, "/s/profiles/jobs");
});

test("profilePaths: a socket path longer than 103 bytes takes link-, the first 16 hex digits of the key's SHA-256, and .sock", () => {
  assert.equal(SOCKET_MAX, 103);
  const key = "acme.web";
  const fill = (n: number) => `/${"r".repeat(n)}`;
  // `link-acme.web.sock` is 18 bytes, with its "/" 19: a folder of 84 bytes gives a path of exactly 103 bytes.
  const at = profilePaths("/s", key, join(fill(83), "link.sock")).socket;
  assert.equal(Buffer.byteLength(at), 103);
  assert.equal(at, join(fill(83), "link-acme.web.sock"));
  const hashOf = (k: string) => createHash("sha256").update(k).digest("hex").slice(0, 16);
  // The rule holds for each key, also where the hash form is no shorter (the bind of a path that is still too long fails).
  assert.equal(profilePaths("/s", key, join(fill(84), "link.sock")).socket, join(fill(84), `link-${hashOf(key)}.sock`));
  const longKey = `a.${"b".repeat(62)}`;
  const run = fill(39), over = profilePaths("/s", longKey, join(run, "link.sock")).socket;
  assert.ok(Buffer.byteLength(join(run, `link-${longKey}.sock`)) > 103);
  assert.equal(over, join(run, `link-${hashOf(longKey)}.sock`));
  assert.ok(Buffer.byteLength(over) <= 103);
});

test("profilePaths refuses a name that is no profile key", () => {
  for (const k of [UNREAD_LIST, "blanket", "../x", "a.b/../../c", ""]) assert.throws(() => profilePaths("/s", k, "/run/ab/link.sock"), /not a profile key/, k);
});
