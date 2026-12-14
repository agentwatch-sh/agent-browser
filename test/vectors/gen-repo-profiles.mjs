// The repo profiles' lines of test/vectors/control.json (C12, the repo profiles): its key `repoProfiles`, the feature in
// the fake's hello, and the keys `max_profiles` and `profiles` of the status read `q1` (the fake has the feature).
//
//   node test/vectors/gen-repo-profiles.mjs           writes them into control.json, and keeps each other key as it is
//   node test/vectors/gen-repo-profiles.mjs --print   prints the file that it would write, and writes nothing
//
// test/contracts-c12.test.ts checks that control.json is this script's output. Every value here is a made-up test value.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { AGENT_VERSION } = await import(new URL("../../src/service/package/pins.ts", import.meta.url).href);
const FILE = new URL("./control.json", import.meta.url);
const v = JSON.parse(readFileSync(FILE, "utf8"));

const SCOPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** C12, a session's repo: the list name of a lowercase owner/repo. */
function listName(repo) {
  const at = repo.indexOf("/");
  const dotted = `${repo.slice(0, at)}.${repo.slice(at + 1)}`;
  return SCOPE.test(dotted) ? dotted : `r-${createHash("sha256").update(repo).digest("hex").slice(0, 16)}`;
}

// C12, the programs: each service whose hello lists repo_profiles lists programs too, so the cap's texts name programs.
const CAP = "The agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.";
const texts = {
  cap: CAP,
  retryAfterSeconds: 60,
  unread: "The agent browser is not ready for a session whose repo cannot be read yet; try again in a minute.",
  sendCap: "The sign-in for <domain> was not sent: the agent browser runs the most repos and programs that it may now; try again when another repo's or program's browser is idle.",
  sendNoProfile: "The sign-in for <domain> was not sent: the agent browser has no profile of that name.",
  sendNoReceiver: "The sign-in for <domain> was not sent: no repo has a stored sign-in for this site; pick the repos that get it.",
  operatorCap: "The agent browser did not start the profile <key>: <count> profiles ran, each in use, and browser.max_profiles is <max>.",
  operatorStartFailed: "The last start of the profile <key> failed: <reason>.",
  operatorRemote: "The session <scope> of another box gets no agent browser on this box while each repo has a browser of its own.",
  operatorLoss: "The profile <key> has no cookie of the sign-in for <domain> any more (sent at <imported>, found at <at>): send that sign-in again.",
  startNone: "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.",
  firstUse: "The agent browser could not get ready: the first use of this repo's browser takes more than 60 s; connect again in a minute.",
  boxFailed: "The agent browser is not running: it cannot keep the repos' browsers apart now, so it closed for safety.",
  removeCopy: "The shared profile was not removed: a repo's browser copies its first cookies from it now; try again in a minute.",
  removeRuns: "The shared profile was not removed: its Chrome runs now; try again when it has stopped.",
  removeFailed: "The shared profile was not removed: <reason>.",
  removeLeft: "The shared profile's old data was not all deleted: <reason>; the service deletes it at its next start or the next removal.",
  rowAgent: {
    stopped: "The agent browser is not running; it gets ready when an agent uses it.",
    starting: "The agent browser is getting ready; try again in a few seconds.",
    ready: "The agent browser is ready.",
    failed: "The agent browser of this repo could not get ready; the next use tries again.",
  },
};
const agent = (state) => texts.rowAgent[state];

const BY_CONFIG = { kind: "daemon", user: "ann", via: "config" };
const BY_DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const BY_SEND = { kind: "operator", user: "ann", via: "send" };
const BY_WEB = { kind: "operator", user: "ann", via: "web" };
const BY_CLI = { kind: "token", user: "ann", via: "cli" };
const ok = (id, data = {}) => ({ t: "res", id, ok: true, data });
const fail = (id, error) => ({ t: "res", id, ok: false, error });
const config = (id, extra) => ({ t: "req", id, op: "config", by: BY_CONFIG, enabled: true, control: true, chrome_bin: null, chrome_args: [], idle_stop_minutes: 10, ...extra });
const session = (scope, repo, pid, start, lifetime) => ({ scope, repo, roots: [{ pid, start }], cgroup: null, lifetime_id: lifetime, mcp_token: null });
const BOX = { hosts: ["box.example"], cookie_names: ["box_login"] };
const setSessions = (id, sessions, remote = []) => ({ t: "req", id, op: "set_sessions", by: BY_DAEMON, sessions, remote, box: BOX });

const LONG = "long-owner/a-repo-whose-dotted-list-name-is-longer-than-the-scope-pattern-takes";
const LONG_KEY = listName(LONG);
if (!LONG_KEY.startsWith("r-")) throw new Error("the long repo needs the r- key");
/** A row of a profile with no folder and no Chrome (no Chrome starts in these lines). */
const row = (key, repo, scopes) => ({ key, repo, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes, last_use: null, last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] });
/** The status's keys of this part, while repo profiles run. */
const repoStatus = (max, profiles) => ({ state: "ready", chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: null, max_profiles: max, profiles });
/** The status's keys of this part in the shared way, with no Chrome: the shared profile's own top-level keys. */
const SHARED = { state: "off", chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: [], max_profiles: null, profiles: null };

const S = {
  web1: session("web-1", "Owner/Repo", 3100, 6000, "lt-1a2b"),
  web2: session("web-2", "owner/repo", 3300, 6200, null),
  tool4: session("tool-4", null, 3400, 6300, "lt-4d5e"),
  shell5: session("shell-5", "", 3500, 6400, null),
  api6: session("api-6", "other/tool", 3600, 6500, null),
  long7: session("long-7", LONG, 3700, 6600, null),
};
const FP = "968179021a6f015f708950593f1acc8b50b999b156128944dc19da9f4219b073";
const REMOTE = { scope: "box2/web-9", box: "box2", list: "owner.repo", mcp_token: FP };
const remoteText = texts.operatorRemote.replace("<scope>", REMOTE.scope);
const AFTER_MOVE = [row("other.tool", "other/tool", ["tool-4", "api-6"]), row("owner.repo", "owner/repo", ["web-1", "shell-5"]), row(LONG_KEY, LONG, ["long-7"])];
const LIVE = [S.web1, { ...S.tool4, repo: "other/tool" }, { ...S.shell5, repo: "owner/repo" }, S.api6, S.long7];

const requests = [
  { note: "config with max_profiles 6: the switch to repo profiles with the cap 6; no session yet, so no row", req: config("rp1", { max_profiles: 6 }), res: ok("rp1"), status: repoStatus(6, []), operator: [] },
  {
    note: "set_sessions: two sessions of owner/repo (web-1's repo in capitals: the service lowercases it) share the profile owner.repo; tool-4 (no repo) has no-repo; shell-5 (a repo that cannot be read yet: unread-repo) has no profile and no row; a repo whose dotted name is too long for a scope has the r- key; the remote item gets no browser while repo profiles run, with the operator's sentence",
    req: setSessions("rp2", [S.web1, S.web2, S.tool4, S.shell5, S.api6, S.long7], [REMOTE]), res: ok("rp2"),
    status: repoStatus(6, [row("no-repo", null, ["tool-4"]), row("other.tool", "other/tool", ["api-6"]), row("owner.repo", "owner/repo", ["web-1", "web-2"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [remoteText],
  },
  {
    note: "set_sessions: tool-4's launch folder became a repo (other/tool), so tool-4 moves from no-repo to other.tool (the old profile's set_scopes leaves it out); shell-5's repo can be read now (owner/repo), and it gets that profile; no-repo has no live scope and no folder, so no row",
    req: setSessions("rp3", [S.web1, S.web2, { ...S.tool4, repo: "other/tool" }, { ...S.shell5, repo: "owner/repo" }, S.api6, S.long7]), res: ok("rp3"),
    status: repoStatus(6, [row("other.tool", "other/tool", ["tool-4", "api-6"]), row("owner.repo", "owner/repo", ["web-1", "web-2", "shell-5"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [], moved: [{ scope: "tool-4", from: "no-repo", to: "other.tool" }],
  },
  { note: "session_ended of web-2: its profile keeps web-1 and shell-5", req: { t: "req", id: "rp4", op: "session_ended", by: BY_DAEMON, scope: "web-2" }, res: ok("rp4"), status: repoStatus(6, AFTER_MOVE), operator: [] },
  { note: "config with max_profiles null: the documented way back to the shared profile; max_profiles and profiles are null, the top-level keys are the shared profile's (no Chrome runs: state off, cookie_loss [])", req: config("rp5", { max_profiles: null }), res: ok("rp5"), status: SHARED, operator: [] },
  { note: "set_sessions in the shared way with a remote item: the shared profile serves it as before, with no sentence of this part", req: setSessions("rp6", LIVE, [REMOTE]), res: ok("rp6"), status: SHARED, operator: [] },
  { note: "config with max_profiles \"6\" (a string, another value): nothing changes, the shared profile stays", req: config("rp7", { max_profiles: "6" }), res: ok("rp7"), status: SHARED, operator: [] },
  {
    note: "config with max_profiles 2: the switch to repo profiles with the cap 2; the live remote scope ends (C4's rule 2), with the operator's sentence, which stays while the last set_sessions holds the item",
    req: config("rp8", { max_profiles: 2 }), res: ok("rp8"), status: repoStatus(2, AFTER_MOVE), operator: [remoteText], ended: [REMOTE.scope],
  },
  { note: "config with max_profiles 0 (another value): nothing changes, the cap stays 2", req: config("rp9", { max_profiles: 0 }), res: ok("rp9"), status: repoStatus(2, AFTER_MOVE), operator: [remoteText] },
  { note: "config with no max_profiles (an older daemon): the way back to the shared profile", req: config("rp10", {}), res: ok("rp10"), status: SHARED, operator: [] },
];

const configValues = [
  { note: "the shared profile, then the least cap", from: null, value: 1, cap: 1 },
  { note: "the shared profile, then agentwatch's default on Linux", from: null, value: 6, cap: 6 },
  { note: "the shared profile, then the most cap", from: null, value: 64, cap: 64 },
  { note: "a cap, then a new cap", from: 4, value: 6, cap: 6 },
  { note: "a cap, then null: the way back", from: 4, value: null, cap: null },
  { note: "a cap, then no key: the way back", from: 4, absent: true, cap: null },
  { note: "the shared profile, then 0: nothing changes", from: null, value: 0, cap: null },
  { note: "a cap, then 0: nothing changes", from: 4, value: 0, cap: 4 },
  { note: "a cap, then 65: nothing changes", from: 4, value: 65, cap: 4 },
  { note: "a cap, then -1: nothing changes", from: 4, value: -1, cap: 4 },
  { note: "a cap, then 2.5: nothing changes", from: 4, value: 2.5, cap: 4 },
  { note: "a cap, then a string: nothing changes", from: 4, value: "6", cap: 4 },
  { note: "the shared profile, then a boolean: nothing changes", from: null, value: true, cap: null },
];

const seedHosts = [
  { note: "two entries: a repo's key and no-repo", value: { "owner.repo": ["example.com", "login.example.org"], "no-repo": ["example.com"] }, entries: { "owner.repo": ["example.com", "login.example.org"], "no-repo": ["example.com"] } },
  { note: "the entry jobs, and an r- key", value: { jobs: ["linkedin.com"], [LONG_KEY]: ["tool.example"] }, entries: { jobs: ["linkedin.com"], [LONG_KEY]: ["tool.example"] } },
  { note: "no key: no entry", absent: true, entries: {} },
  { note: "not an object: no entry at all", value: ["example.com"], entries: {} },
  { note: "null: no entry at all", value: null, entries: {} },
  {
    note: "each bad entry names no host for its key, and the good one stays: a key that is no profile's key, an empty list, a host twice, a host in capitals, a host of one label, an IP address, a value that is no list",
    value: { "owner.repo": ["example.com"], "not a key": ["example.com"], blanket: ["example.com"], "other.tool": [], "team.site": ["a.example", "a.example"], "no-repo": ["Example.com"], "one.label": ["localhost"], "ip.repo": ["192.0.2.1"], "list.repo": "example.com" },
    entries: { "owner.repo": ["example.com"] },
  },
  { note: "65 hosts: more than 64", value: { "owner.repo": Array.from({ length: 65 }, (_, i) => `h${i}.example`) }, entries: {} },
];

const at = (hm) => `2026-12-04T${hm}:00Z`;
const rows = [
  { key: "owner.repo", repo: "owner/repo", state: "ready", agent_text: agent("ready"), pid: 5101, display: 101, scopes: ["web-1", "shell-5"], last_use: at("10:15"), last_stop: { reason: "idle", at: at("09:40"), by: null }, hold_off_until: null, seed: { state: "done", hosts: ["example.com", "login.example"] }, receiver_off: null, cookie_loss: [{ domain: "example.com", at: at("10:20"), imported: at("09:00") }] },
  { key: "other.tool", repo: "other/tool", state: "starting", agent_text: agent("starting"), pid: null, display: 102, scopes: ["api-6"], last_use: at("10:16"), last_stop: { reason: "exit", at: at("10:01"), by: null }, hold_off_until: null, seed: { state: "failed", hosts: ["tool.example"] }, receiver_off: { reason: "developer_mode", reasons: [16777216], chrome_pid: 5102, at: at("10:00") }, cookie_loss: [] },
  { key: "no-repo", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: at("09:05"), last_stop: { reason: "cap", at: at("10:16"), by: null }, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "jobs", repo: null, state: "ready", agent_text: agent("ready"), pid: 5103, display: 103, scopes: ["jobs/linkedin.profile-pdf"], last_use: at("10:17"), last_stop: null, hold_off_until: null, seed: { state: "done", hosts: ["linkedin.com"] }, receiver_off: null, cookie_loss: [] },
  { key: LONG_KEY, repo: LONG, state: "failed", agent_text: agent("failed"), pid: null, display: null, scopes: ["long-7"], last_use: null, last_stop: { reason: "start_failed", at: at("10:10"), by: null }, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "team.site", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "stop", at: at("08:30"), by: BY_CLI }, hold_off_until: null, seed: { state: "done", hosts: ["example.org"] }, receiver_off: { reason: "other", reasons: [1], chrome_pid: null, at: at("08:31") }, cookie_loss: [] },
  // The hold-off after the watch's stop: a stop at 10:19:00 and a part of a second ends at 10:20:01 (rounded up).
  { key: "held.repo", repo: "held/repo", state: "failed", agent_text: agent("failed"), pid: null, display: null, scopes: ["held-8"], last_use: at("10:18"), last_stop: { reason: "receiver_missing", at: at("10:19"), by: null }, hold_off_until: "2026-12-04T10:20:01Z", seed: { state: "done", hosts: ["held.example"] }, receiver_off: null, cookie_loss: [] },
];

const counts = (set, errors = []) => ({ cookies_removed: 0, cookies_set: set, tabs_closed: 0, local: 0, session: 0, idb_databases: 0, idb_records: 0, cache_entries: 0, errors });
const cookie = (name, domain, hostOnly) => ({ name, value: `made-up-${name}`, domain, path: "/", hostOnly, secure: true, httpOnly: true, session: true, sameSite: "lax" });
/** Four cookies of example.com: a host-only one of the domain, a domain cookie of the domain, and two host-only ones of subdomains. */
const COOKIES = [cookie("sid", "example.com", true), cookie("pref", ".example.com", false), cookie("app", "app.example.com", true), cookie("www", "www.example.com", true)];
const payload = (domain, cookies = []) => ({ v: 1, domain, url: `https://www.${domain}/`, origin: `https://www.${domain}`, cookies, storage: { local: {}, session: {}, idb: [], caches: [] } });
const send = (id, domain, profiles, cookies = []) => ({ t: "req", id, op: "import", by: BY_SEND, ...(profiles ? { profiles } : {}), payload: payload(domain, cookies) });
/** A record file of the last sign_ins (C12, the record) with its grant; its seal is a made-up value. */
const SEALED = { epk: "made-up-epk", iv: "made-up-iv", ct: "made-up-ct", tag: "made-up-tag" };
const record = (id, origin, sendTo, repos, extra = {}) => ({ v: 1, id, gen: 1, name: `site-${id.slice(-2)}`, origin, path: "/login", send_to: [origin, ...sendTo], repos, by: "operator", approved: true, state: "usable", added: { at: "2026-12-04T08:00:00Z", by: "ann", via: "web" }, changed: null, sealed: SEALED, ...extra });
/**
 * The grants of the sends (C12, the grant; the receivers of a send): owner.repo has app.example.com and www.example.net;
 * no-repo and other.tool have example.com, and login.example.org by its send_to; team.site's record is an offer that
 * waits; gone.repo's record breaks its shape (gen 0); the keys jobs and "not a key" are no repo's keys; a record with
 * repos null grants nothing.
 */
const GRANTS = [
  record("c-0000aa01", "https://app.example.com", [], ["owner.repo"]),
  record("c-0000aa02", "https://example.com", ["https://login.example.org"], ["no-repo", "other.tool"]),
  record("c-0000aa03", "https://example.com", [], ["team.site"], { by: "offer", approved: false }),
  record("c-0000aa04", "https://www.example.net", [], ["owner.repo"]),
  record("c-0000aa05", "https://shop.example.com", [], ["gone.repo"], { gen: 0 }),
  record("c-0000aa06", "https://example.com", [], ["jobs", "not a key"]),
  record("c-0000aa07", "https://example.com", [], null),
];
const withD = (t, d) => t.replace("<domain>", d);
const imports = [
  {
    note: "a send to the profiles that the operator kept ticked: owner.repo and no-repo take all four cookies (no filter); other.tool's start would pass the cap while each running profile has a use; gone-repo is no profile's key (no dot, not no-repo, not jobs); the two failed profiles make one error event",
    jobsOn: false, capRefuses: ["other.tool"],
    req: send("rpi1", "example.com", ["owner.repo", "other.tool", "no-repo", "gone-repo"], COOKIES),
    receivers: ["owner.repo", "other.tool", "no-repo", "gone-repo"],
    res: ok("rpi1", { profiles: [
      { key: "owner.repo", ok: true, data: counts(4) },
      { key: "other.tool", ok: false, error: withD(texts.sendCap, "example.com") },
      { key: "no-repo", ok: true, data: counts(4) },
      { key: "gone-repo", ok: false, error: withD(texts.sendNoProfile, "example.com") },
    ] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 2 } },
  },
  {
    note: "a send with no profiles: the profiles with a granted sign-in whose host domain-matches example.com (app.example.com for owner.repo, example.com for no-repo and other.tool), in the order of the keys, each with all the cookies; the offer, the record that breaks its shape, the keys of no repo and a record with repos null count for none; each answer holds an error, so one error event sums them",
    jobsOn: false, capRefuses: [],
    req: send("rpi2", "example.com", null, COOKIES),
    receivers: ["no-repo", "other.tool", "owner.repo"],
    res: ok("rpi2", { profiles: [
      { key: "no-repo", ok: true, data: counts(4, ["a cookie that Chrome did not take"]) },
      { key: "other.tool", ok: true, data: counts(4, ["a cookie that Chrome did not take"]) },
      { key: "owner.repo", ok: true, data: counts(4, ["a cookie that Chrome did not take"]) },
    ] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 3 } },
  },
  {
    note: "a send with no profiles of a parent domain of a send_to host: login.example.org domain-matches example.org",
    jobsOn: false, capRefuses: [],
    req: send("rpi3", "example.org", null, [cookie("eo", ".example.org", false)]),
    receivers: ["no-repo", "other.tool"],
    res: ok("rpi3", { profiles: [{ key: "no-repo", ok: true, data: counts(1) }, { key: "other.tool", ok: true, data: counts(1) }] }),
  },
  {
    note: "a send of a site of a kind that the operator names for the profile jobs (triggered jobs on): no grant names jobs",
    jobsOn: true, capRefuses: [],
    req: send("rpi4", "linkedin.com", ["jobs"], [cookie("li", ".linkedin.com", false)]),
    receivers: ["jobs"],
    res: ok("rpi4", { profiles: [{ key: "jobs", ok: true, data: counts(1) }] }),
  },
  {
    note: "a send to jobs while triggered jobs are off: no profile",
    jobsOn: false, capRefuses: [],
    req: send("rpi5", "linkedin.com", ["jobs"], [cookie("li", ".linkedin.com", false)]),
    receivers: ["jobs"],
    res: ok("rpi5", { profiles: [{ key: "jobs", ok: false, error: withD(texts.sendNoProfile, "linkedin.com") }] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "linkedin.com", counts: { errors: 1 } },
  },
  {
    note: "a send with no profiles of a site that no grant names (a host of a grant does not domain-match a subdomain of it): the error, and no import",
    jobsOn: false, capRefuses: [],
    req: send("rpi6", "x.app.example.com"),
    receivers: [],
    res: fail("rpi6", withD(texts.sendNoReceiver, "x.app.example.com")),
  },
];

const ask = (id, domain, by = BY_DAEMON) => ({ t: "req", id, op: "send_profiles", by, domain });
const sendProfiles = [
  { note: "the receivers of a send of example.com, in the order of the keys (as rpi2)", shared: false, req: ask("rps1", "example.com"), res: ok("rps1", { profiles: ["no-repo", "other.tool", "owner.repo"] }) },
  { note: "the receivers of app.example.com: only the grant whose host is that domain, with any kind", shared: false, req: ask("rps2", "app.example.com", BY_CLI), res: ok("rps2", { profiles: ["owner.repo"] }) },
  { note: "the receivers of example.net: the host www.example.net domain-matches it", shared: false, req: ask("rps3", "example.net"), res: ok("rps3", { profiles: ["owner.repo"] }) },
  { note: "no grant: an empty list (the pane makes the operator pick; a send with no profiles gets the error)", shared: false, req: ask("rps4", "nowhere.example"), res: ok("rps4", { profiles: [] }) },
  { note: "no record at all: an empty list", noGrants: true, shared: false, req: ask("rps5", "example.com"), res: ok("rps5", { profiles: [] }) },
  { note: "the shared way: null", shared: true, req: ask("rps6", "example.com"), res: ok("rps6", { profiles: null }) },
];
const badDomain = (id, domain, note) => ({ note, req: { t: "req", id, op: "send_profiles", by: BY_DAEMON, domain }, res: fail(id, "bad request") });

const bad = (id, profiles, note) => ({ note, req: send(id, "example.com", profiles), res: fail(id, "bad request") });
const badRequests = [
  bad("rpb1", "owner.repo", "profiles that is not a list"),
  bad("rpb2", [], "an empty profiles"),
  bad("rpb3", Array.from({ length: 257 }, (_, i) => `repo-${i}.example`), "257 keys: more than 256, as a grant's repos"),
  bad("rpb4", ["owner.repo", "owner.repo"], "a key twice"),
  bad("rpb5", ["owner.repo", "not a key"], "a key off the scope pattern"),
  bad("rpb6", ["owner.repo", 7], "a key that is no string"),
  bad("rpb7", [null], "a null key"),
  badDomain("rpb8", "Example.COM", "a domain that the host rules change (capitals)"),
  badDomain("rpb9", "example.com.", "a domain with a dot at its end"),
  badDomain("rpb10", "", "an empty domain"),
  badDomain("rpb11", 7, "a domain that is no string"),
];

/** The op shared_profile_remove (C12, the removal of the shared profile): no field, an operator act, only with the feature. */
const remove = (id, by, extra = {}) => ({ t: "req", id, op: "shared_profile_remove", by, ...extra });
const sharedProfileRemove = [
  { note: "the operator's removal (the Browser pane, behind the password login and a confirm): {}, also when the folder is not there", req: remove("rpr1", BY_WEB), res: ok("rpr1") },
  { note: "a field that the op does not have: the service ignores it", req: remove("rpr2", BY_WEB, { folder: "/elsewhere" }), res: ok("rpr2") },
  { note: "the API token's kind (an agent, or agentwatch browser in a terminal): not the operator", req: remove("rpr3", BY_CLI), res: fail("rpr3", "not the operator") },
  { note: "the daemon's own kind: not the operator", req: remove("rpr4", BY_DAEMON), res: fail("rpr4", "not the operator") },
  { note: "a service whose hello has no repo_profiles (the stage 1a service): unsupported", withoutFeature: true, req: remove("rpr5", BY_WEB), res: fail("rpr5", "unsupported") },
];

const events = [
  { note: "ready of the profile owner.repo's Chrome, with its pid", ev: { t: "ev", ev: "ready", chrome_pid: 5101, chrome_version: "157.0.7000.1-1", extension_version: AGENT_VERSION, endpoint: { form: "pidfd" }, profile: "owner.repo" } },
  { note: "a stop by use of one profile, also its stop after a send that started it", ev: { t: "ev", ev: "stopped", reason: "idle", profile: "owner.repo" } },
  { note: "a stop for the cap: the profile idle the longest, for another profile's start", ev: { t: "ev", ev: "stopped", reason: "cap", profile: "no-repo" } },
  { note: "a profile's Chrome ended with no stop of the service (a crash, or the memory guard): the next use starts it", ev: { t: "ev", ev: "stopped", reason: "exit", profile: "other.tool" } },
  { note: "the daemon's stop: one stopped for each profile whose Chrome it stopped, with its by", ev: { t: "ev", ev: "stopped", reason: "stop", by: BY_CLI, profile: "owner.repo" } },
  { note: "a failed start of one profile", ev: { t: "ev", ev: "stopped", reason: "start_failed", profile: LONG_KEY } },
  { note: "chrome: a newer copy waits, for a running profile's Chrome", ev: { t: "ev", ev: "chrome", version: "157.0.7000.1-1", update: "pending", profile: "owner.repo" } },
  { note: "receiver_off of one profile's Chrome", ev: { t: "ev", ev: "receiver_off", reason: "developer_mode", reasons: [16777216], chrome_pid: 5101, profile: "owner.repo" } },
  { note: "the start of the box's failed closed state (a cause of the whole box), also when no profile's Chrome ran: once, with no text and no cause", ev: { t: "ev", ev: "failed_closed", state: "on" } },
  { note: "the state stops a running profile's Chrome: the next use after the cause is gone starts it again", ev: { t: "ev", ev: "stopped", reason: "failed_closed", profile: "other.tool" } },
  { note: "a check finds the box's failed closed state ended: once", ev: { t: "ev", ev: "failed_closed", state: "off" } },
];

// ---- The fake's repo profiles (C12, the fake service) ----
const FAKE_AT = "2026-12-04T12:00:00Z";
const fakeProfiles = [
  { key: "no-repo", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "idle", at: at("09:40"), by: null }, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "owner.repo", repo: "owner/repo", state: "ready", agent_text: agent("ready"), pid: 5101, display: 101, scopes: [], last_use: at("10:15"), last_stop: null, hold_off_until: null, seed: { state: "done", hosts: ["a.example"] }, receiver_off: null, cookie_loss: [] },
];
const withScopes = (r, scopes) => ({ ...r, scopes });
const fakeStatus = (max, profiles) => ({ chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: null, max_profiles: max, profiles });
const F_STOPPED = { ...fakeProfiles[1], state: "stopped", agent_text: agent("stopped"), pid: null, display: null, last_stop: { reason: "stop", at: FAKE_AT, by: BY_CLI } };
const fakeRows = (owner) => [withScopes(fakeProfiles[0], ["tool-4"]), row("other.tool", "other/tool", ["api-6"]), withScopes(owner, ["web-1"])];
// The lines of the stored sign-ins that the fake's lines take again with their pane's seals (the binding of each seal
// stays: `repos` and `scope` are not in it), so the fake takes each seal as it takes any seal.
const agReq = (id) => structuredClone(v.signInsAgent.requests.find((x) => x.req.id === id).req);
const sReq = (id) => structuredClone(v.requests.find((x) => x.req.id === id).req);
const SI = v.state.sign_ins;
const SEALS = [agReq("ag5"), agReq("ag7"), agReq("ag8"), agReq("ag31"), agReq("ag33"), sReq("s29")];
if (new Set(SEALS.map((r) => r.sealed.rid)).size !== SEALS.length) throw new Error("each pane's seal of the fake's lines needs its own rid");
const withId = (req, id, extra = {}) => ({ ...req, id, ...extra });
const sealOk = (id, record) => ok(id, { record, sealed: SI.sealed });
const notValid = (id) => fail(id, "the stored sign-in is not valid (field repos)");
/** A record file as the daemon writes it from a seal's answer (C12, the record). */
const fileOf = (r) => ({ ...r, state: "usable", added: { at: "2026-12-04T08:00:00Z", by: "ann", via: "web" }, changed: null, sealed: SEALED });
const plain = (r) => ({ id: r.id, name: r.name, origin: r.origin, path: r.path, send_to: [...r.send_to] });
const G = Object.fromEntries(GRANTS.map((g) => [g.id.slice(-2), g]));
/** The fake's snapshot: the grants of the sends, and one more record that no send asks for (the keys' limit). */
const AA08 = record("c-0000aa08", "https://tool.example", [], null);
const FAKE_RECORDS = [...GRANTS, AA08];
const KEYS_256 = Array.from({ length: 256 }, (_, i) => `k${i}.repo`);
const sealed = (r, gen, repos, extra = {}) => ({ v: 1, ...plain(r), gen, repos, by: r.by, approved: true, ...extra });
const reseal = (id, r, extra) => ({ t: "req", id, op: "sign_in_reseal", by: BY_WEB, record: { ...plain(r), ...extra } });
const fix = (id, scope, r, extra) => ({ t: "req", id, op: "sign_in_fix", by: BY_CLI, record: { ...plain(r), ...extra }, scope });
const NO_RECORD = "there is no stored sign-in with this id";
// The seals of the repo profiles' lines, as the fake answers them.
const S_AA01 = sealed(G["01"], 2, ["owner.repo"], { path: "/auth" });
const S_AA07 = sealed(G["07"], 2, ["no-repo", "other.tool"]);
const S_AA04 = sealed(G["04"], 2, ["owner.repo"]);
const S_AA02 = sealed(G["02"], 2, null);
const S_AA06 = sealed(G["06"], 2, null);
const S_AA03 = sealed(G["03"], 2, ["team.site"]);
const S_AA08 = sealed(AA08, 2, [...KEYS_256].sort());
const ag7 = agReq("ag7"), ag31 = agReq("ag31"), ag33 = agReq("ag33"), ag8 = agReq("ag8");
const S_OP = { v: 1, ...plain(ag7.record), gen: 1, repos: ["no-repo", "owner.repo"], by: "operator", approved: true };
const S_AGENT = { v: 1, ...plain(ag31.record), gen: 1, repos: ["owner.repo"], by: "agent", approved: true, agent_typing: true, agent: { repo: "owner/repo", scope: "web-1" } };
const S_AGENT_SHARED = { v: 1, ...plain(ag8.record), send_to: [ag8.record.origin], gen: 1, repos: ["owner.repo"], by: "agent", approved: true, agent_typing: true, agent: { repo: "owner/repo", scope: "web-1" } };
const AFTER_SEALS = [fileOf(S_AA01), fileOf(S_AA02), fileOf(S_AA03), fileOf(S_AA04), G["05"], fileOf(S_AA06), fileOf(S_AA07), fileOf(S_AA08), fileOf(S_OP), fileOf(S_AGENT)];
/** A program changed aa07's repos with no new seal, and wrote aa09, which no opening saw (C12, the receivers of a send). */
const CHANGED = [...AFTER_SEALS.map((r) => (r.id === "c-0000aa07" ? { ...r, repos: ["changed.repo"] } : r)), record("c-0000aa09", "https://example.com", [], ["new.repo"])];
const signIns = (id, key, records) => ({ t: "req", id, op: "sign_ins", by: BY_DAEMON, key, records });
const told = (state) => ({ t: "ev", ev: "sign_ins", state, pane_key: SI.pane_key });
const fakeLines = [
  { note: "config with max_profiles 4: the fake's two made-up profiles, with no scope yet", req: config("rpf1", { max_profiles: 4 }), res: ok("rpf1"), status: fakeStatus(4, fakeProfiles), events: [] },
  { note: "config with another value: the cap stays 4", req: config("rpf2", { max_profiles: "x" }), res: ok("rpf2"), status: fakeStatus(4, fakeProfiles), events: [] },
  {
    note: "set_sessions: the made-up rows get their sessions' scopes, other.tool gets a stopped row, and shell-5 (unread-repo) has no profile",
    req: setSessions("rpf3", [S.web1, S.tool4, S.api6, S.shell5]), res: ok("rpf3"), status: fakeStatus(4, fakeRows(fakeProfiles[1])), events: [],
  },
  { note: "sign_ins: no key, no record", req: signIns("rpf4", null, []), res: ok("rpf4", { records: 0 }), events: [] },
  { note: "sign_ins_setup: the store is open (the pane's seal of the stored sign-ins' line ag5)", req: withId(agReq("ag5"), "rpf5"), res: ok("rpf5", { key: SI.key }), events: [told("open")] },
  { note: "sign_ins while the store is open: the grants of the sends and aa08; each record that opens goes into the kept set", req: signIns("rpf6", SI.key, FAKE_RECORDS), res: ok("rpf6", { records: FAKE_RECORDS.length }), events: [] },
  { note: "send_profiles: the receivers of example.com by the grants", req: ask("rpf7", "example.com"), res: ok("rpf7", { profiles: ["no-repo", "other.tool", "owner.repo"] }), events: [] },
  {
    note: "a send with no profiles: each receiver takes all four cookies",
    req: send("rpf8", "example.com", null, COOKIES), res: ok("rpf8", { profiles: [{ key: "no-repo", ok: true, data: counts(4) }, { key: "other.tool", ok: true, data: counts(4) }, { key: "owner.repo", ok: true, data: counts(4) }] }), events: [],
  },
  {
    note: "a send to owner.repo and to a key that is no profile's key: one error event, before the answer",
    req: send("rpf9", "example.com", ["owner.repo", "gone-repo"], COOKIES), res: ok("rpf9", { profiles: [{ key: "owner.repo", ok: true, data: counts(4) }, { key: "gone-repo", ok: false, error: withD(texts.sendNoProfile, "example.com") }] }),
    events: [{ t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 1 } }],
  },
  { note: "a send of a site that no grant names: the error", req: send("rpf10", "nowhere.example"), res: fail("rpf10", withD(texts.sendNoReceiver, "nowhere.example")), events: [] },
  { note: "the grant in repo profiles: web-1's field fix of aa02, which grants no-repo and other.tool, not owner.repo: the answer of an unknown id", req: fix("rpf11", "web-1", G["02"]), res: fail("rpf11", NO_RECORD), events: [] },
  { note: "web-1's field fix of aa01 (granted to owner.repo) that changes its repos: the operator's approval", req: fix("rpf12", "web-1", G["01"], { repos: ["owner.repo", "no-repo"] }), res: fail("rpf12", "this change needs the operator's approval"), events: [] },
  {
    note: "web-1's field fix of aa01, a new path: the grant takes the place of the list (web-1's list does not cover app.example.com), and the fix seals the record's own repos",
    req: fix("rpf13", "web-1", G["01"], { path: "/auth" }), res: sealOk("rpf13", S_AA01), events: [],
  },
  { note: "the field fix of shell-5 (unread-repo: no key): the answer of an unknown id", req: fix("rpf14", "shell-5", G["02"]), res: fail("rpf14", NO_RECORD), events: [] },
  { note: "the operator's reseal of aa07 with repos out of order: sealed sorted", req: reseal("rpf15", G["07"], { repos: ["other.tool", "no-repo"] }), res: sealOk("rpf15", S_AA07), events: [] },
  { note: "the operator's reseal of aa04 with a record with no field repos: the record's own repos", req: reseal("rpf16", G["04"]), res: sealOk("rpf16", S_AA04), events: [] },
  { note: "the operator's reseal of aa02 with repos []: read as null, a revoke to no repo", req: reseal("rpf17", G["02"], { repos: [] }), res: sealOk("rpf17", S_AA02), events: [] },
  { note: "the operator's reseal of aa06 with repos null: no repo", req: reseal("rpf18", G["06"], { repos: null }), res: sealOk("rpf18", S_AA06), events: [] },
  { note: "the operator's approval of the offer aa03 sets its grant: by offer, approved, repos team.site", req: reseal("rpf19", G["03"], { repos: ["team.site"] }), res: sealOk("rpf19", S_AA03), events: [] },
  { note: "a reseal with 257 keys: more than 256", req: reseal("rpf20", AA08, { repos: [...KEYS_256, "k256.repo"] }), res: notValid("rpf20"), events: [] },
  { note: "a reseal with 256 keys (the most), in reverse order: sealed sorted", req: reseal("rpf21", AA08, { repos: [...KEYS_256].reverse() }), res: sealOk("rpf21", S_AA08), events: [] },
  { note: "a reseal with a key twice", req: reseal("rpf22", AA08, { repos: ["owner.repo", "owner.repo"] }), res: notValid("rpf22"), events: [] },
  { note: "a reseal with the key jobs, which is no key of a grant", req: reseal("rpf23", AA08, { repos: ["jobs"] }), res: notValid("rpf23"), events: [] },
  { note: "a reseal with repos that is no list", req: reseal("rpf24", AA08, { repos: "owner.repo" }), res: notValid("rpf24"), events: [] },
  { note: "the operator's seal with repos (the pane's seal of ag7): sealed sorted", req: withId(ag7, "rpf25", { record: { ...ag7.record, repos: ["owner.repo", "no-repo"] } }), res: sealOk("rpf25", S_OP), events: [] },
  {
    note: "web-1's agent seal of b.example, a host off its list (the pane's seal of ag31): the list is \"*\" in repo profiles, and it seals [owner.repo] whatever the request holds",
    req: withId(ag31, "rpf26", { record: { ...ag31.record, repos: ["other.tool"] } }), res: sealOk("rpf26", S_AGENT), events: [],
  },
  { note: "the agent seal of shell-5 (unread-repo: no key; the pane's seal of ag33): the list's refusal", req: withId(ag33, "rpf27", { scope: "shell-5" }), res: fail("rpf27", "the session's list does not cover the stored sign-in's host"), events: [] },
  { note: "sign_ins while the store is open: the records as the daemon writes them after the seals", req: signIns("rpf28", SI.key, AFTER_SEALS), res: ok("rpf28", { records: AFTER_SEALS.length }), events: [] },
  { note: "send_profiles: the offer's approval and aa07's new grant count, the revoked aa02 does not", req: ask("rpf29", "example.com"), res: ok("rpf29", { profiles: ["no-repo", "other.tool", "owner.repo", "team.site"] }), events: [] },
  { note: "sign_ins_lock: the store is locked", req: { t: "req", id: "rpf30", op: "sign_ins_lock", by: BY_WEB }, res: ok("rpf30"), events: [told("locked")] },
  { note: "send_profiles while the store is locked: the kept set", req: ask("rpf31", "example.com"), res: ok("rpf31", { profiles: ["no-repo", "other.tool", "owner.repo", "team.site"] }), events: [] },
  { note: "sign_ins while the store is locked: a program changed aa07's repos, and wrote aa09 (never opened)", req: signIns("rpf32", SI.key, CHANGED), res: ok("rpf32", { records: CHANGED.length }), events: [] },
  { note: "send_profiles: the changed aa07 and the new aa09 count for no profile", req: ask("rpf33", "example.com"), res: ok("rpf33", { profiles: ["owner.repo", "team.site"] }), events: [] },
  { note: "start with repo profiles: the error", req: { t: "req", id: "rpf34", op: "start", by: BY_CLI }, res: fail("rpf34", texts.startNone), events: [] },
  {
    note: "stop: the made-up profile that is ready stops, with its stopped event and its last_stop on the fake's clock",
    req: { t: "req", id: "rpf35", op: "stop", by: BY_CLI }, res: ok("rpf35"), status: fakeStatus(4, fakeRows(F_STOPPED)),
    events: [{ t: "ev", ev: "stopped", reason: "stop", by: BY_CLI, profile: "owner.repo" }],
  },
  { note: "config with max_profiles null: the shared way, so no cap and no rows", req: config("rpf36", { max_profiles: null }), res: ok("rpf36"), status: { max_profiles: null, profiles: null }, events: [] },
  { note: "send_profiles in the shared way: null", req: ask("rpf37", "example.com"), res: ok("rpf37", { profiles: null }), events: [] },
  { note: "sign_ins_unlock (the pane's seal of s29): the store is open", req: withId(sReq("s29"), "rpf38"), res: ok("rpf38"), events: [told("open")] },
  {
    note: "the shared way with the key max_profiles: web-1's agent seal (the pane's seal of ag8) checks web-1's list, which covers login.a.example, and seals [owner.repo] whatever the request holds",
    req: withId(ag8, "rpf39", { record: { ...ag8.record, repos: ["no-repo"] } }), res: sealOk("rpf39", S_AGENT_SHARED), events: [],
  },
  { note: "shared_profile_remove in the shared way while the fake's state is ready (its shared profile's Chrome runs): the refusal", req: remove("rpf40", BY_WEB), res: fail("rpf40", texts.removeRuns), events: [] },
  { note: "shared_profile_remove with the API token's kind: not the operator", req: remove("rpf41", BY_CLI), res: fail("rpf41", "not the operator"), events: [] },
  { note: "config with max_profiles 4: repo profiles again", req: config("rpf42", { max_profiles: 4 }), res: ok("rpf42"), events: [] },
  { note: "shared_profile_remove with repo profiles: {} (the fake has no folder, so it removes nothing)", req: remove("rpf43", BY_WEB), res: ok("rpf43"), events: [] },
];
// A first start (C12, the fake): a ready of a profile with no row of its own, with its entry of seed_hosts.
const readyOf = (profile, pid) => ({ t: "ev", ev: "ready", chrome_pid: pid, chrome_version: "157.0.7000.1-1", extension_version: AGENT_VERSION, endpoint: { form: "pidfd" }, profile });
const FIRST_SEEDS = { "other.tool": ["tool.example"], "owner.repo": ["changed.example"] };
const firstRows = [
  fakeProfiles[0],
  { key: "other.tool", repo: "other/tool", state: "ready", agent_text: agent("ready"), pid: 5300, display: 102, scopes: ["api-6"], last_use: null, last_stop: null, hold_off_until: null, seed: { state: "done", hosts: ["tool.example"] }, receiver_off: null, cookie_loss: [] },
  withScopes(fakeProfiles[1], ["web-1"]),
  { key: "team.site", repo: null, state: "ready", agent_text: agent("ready"), pid: 5301, display: 103, scopes: [], last_use: null, last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
];
const firstStart = {
  note: "On a new fake: the lines, then the events on its standard input, then the status's keys; then the later lines change no row's seed. other.tool starts first with its entry of seed_hosts (done; the lowest free display), team.site with no entry (none); owner.repo has its row, so its entry changes nothing",
  lines: [
    { req: config("rpfs1", { max_profiles: 4, seed_hosts: FIRST_SEEDS }), res: ok("rpfs1") },
    { req: setSessions("rpfs2", [S.web1, S.api6]), res: ok("rpfs2") },
  ],
  stdin: [readyOf("other.tool", 5300), readyOf("team.site", 5301)],
  status: fakeStatus(4, firstRows),
  later: [{ req: config("rpfs3", { max_profiles: 4, seed_hosts: { "other.tool": ["other.example"], "team.site": ["team.example"] } }), res: ok("rpfs3") }],
  statusLater: fakeStatus(4, firstRows),
};

v.repoProfiles = {
  note: "The repo profiles (C12, the repo profiles). feature: the hello's feature of a service with this part (Linux), and hello such a hello. texts: C12's texts of this part. configValues: the cap after a config's max_profiles, from the cap before (from; null: the shared profile). requests: in their order on one connection of a service whose hello lists the feature and that has no profile folder, with no Chrome start (no use comes); status: the status's keys of this part after the line; operator: the sentences of operator_text that this part adds; moved: each scope's move between profiles; ended: the remote scopes that end at the switch. rows: the rows of status's profiles in each form. seedHosts: the entries of seed_hosts after a config with that value (absent: no key). grants: the record files of the last sign_ins of the sends and of send_profiles. imports: sends with those grants, whether triggered jobs are on (jobsOn), the profiles whose start the cap refuses (capRefuses), the receivers in their order, the answer and the error event. sendProfiles: send_profiles with the same grants (noGrants: with no record), also in the shared way (shared). badRequests: a profiles or a domain that breaks its field rule. sharedProfileRemove: the op shared_profile_remove with each kind, on a service whose hello lists the feature (withoutFeature: one whose hello does not). events: the events with the field profile. fake: the fake's two made-up profiles, and its lines on a new fake whose clock is at (each with its answer, the status's keys of this part after it, and its events). withoutFeature: a service whose hello has no repo_profiles takes max_profiles as data that it does not know.",
  feature: "repo_profiles",
  hello: { t: "hello", v: 1, side: "service", version: "0.3.0", commit: null, features: ["repo_profiles"] },
  texts,
  configValues,
  seedHosts,
  grants: GRANTS,
  requests,
  rows,
  imports,
  sendProfiles,
  badRequests,
  sharedProfileRemove,
  events,
  fake: {
    note: "The fake's repo profiles (C12, the fake service): its two made-up profiles (profiles), its lines on a new fake whose clock is at (each with its answer, its events up to the answer of the next request, and the status's keys of this part after it), and firstStart, a first start of two profiles with seed_hosts. Each pane's seal of the lines is the seal of the stored sign-ins' line whose binding it has (ag5, ag7, ag8, ag31, ag33 and s29).",
    at: FAKE_AT, profiles: fakeProfiles, lines: fakeLines, firstStart,
  },
  withoutFeature: [{ note: "config with max_profiles to a service whose hello has no repo_profiles (the stage 1a service): data that it does not know", req: config("rpw1", { max_profiles: 6 }), res: ok("rpw1") }],
};

// The fake has the feature: its hello lists it, and its status has the two keys of the feature in the shared way.
const fakeHello = v.hellos.find((h) => h.line.features.includes("fake"));
if (!fakeHello.line.features.includes("repo_profiles")) fakeHello.line.features.push("repo_profiles");
fakeHello.note = "the hello of agent-browser service --fake (agentwatch's hermetic tests): the features fake, mcp_token, remote_scopes, sign_ins, sign_ins_agent, repo_profiles, starts_held, sign_ins_username and programs";
const q1 = v.requests.find((x) => x.req.id === "q1");
Object.assign(q1.res.data, { max_profiles: null, profiles: null });

const out = JSON.stringify(v, null, 1) + "\n";
if (process.argv.includes("--print")) process.stdout.write(out);
else writeFileSync(FILE, out);
