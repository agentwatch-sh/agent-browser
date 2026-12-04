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

const CAP = "The agent browser runs the most repos that it may now; try again when another repo's browser is idle.";
const texts = {
  cap: CAP,
  retryAfterSeconds: 60,
  noSites: "The agent browser does not start for a session whose list has no sites. Add a site to the repo's list first.",
  sendCap: "The sign-in for <domain> was not sent: the agent browser runs the most repos that it may now; try again when another repo's browser is idle.",
  sendNoProfile: "The sign-in for <domain> was not sent: the agent browser has no profile of that name.",
  sendNoReceiver: "The sign-in for <domain> was not sent: no repo's list holds this site.",
  operatorCap: "The agent browser did not start the profile <key>: <count> profiles ran, each in use, and browser.max_profiles is <max>.",
  operatorStartFailed: "The last start of the profile <key> failed: <reason>.",
  operatorRemote: "The session <scope> of another box gets no agent browser on this box while each repo has a browser of its own.",
  operatorLoss: "The profile <key> has no cookie of the sign-in for <domain> any more (sent at <imported>, found at <at>): send that sign-in again.",
  startNone: "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.",
  firstUse: "The agent browser could not get ready: the first use of this repo's browser takes more than 60 s; connect again in a minute.",
  boxFailed: "The agent browser is not running: it cannot keep the repos' browsers apart now, so it closed for safety.",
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
const row = (key, repo, scopes) => ({ key, repo, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes, last_use: null, last_stop: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] });
/** The status's keys of this part, while repo profiles run. */
const repoStatus = (max, profiles) => ({ state: "ready", chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: null, max_profiles: max, profiles });
/** The status's keys of this part in the shared way, with no Chrome: the shared profile's own top-level keys. */
const SHARED = { state: "off", chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: [], max_profiles: null, profiles: null };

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

const at = (hm) => `2026-12-04T${hm}:00Z`;
const rows = [
  { key: "owner.repo", repo: "owner/repo", state: "ready", agent_text: agent("ready"), pid: 5101, display: 101, scopes: ["web-1", "shell-5"], last_use: at("10:15"), last_stop: { reason: "idle", at: at("09:40"), by: null }, seed: { state: "done", hosts: ["example.com", "login.example"] }, receiver_off: null, cookie_loss: [{ domain: "example.com", at: at("10:20"), imported: at("09:00") }] },
  { key: "other.tool", repo: "other/tool", state: "starting", agent_text: agent("starting"), pid: null, display: 102, scopes: ["api-6"], last_use: at("10:16"), last_stop: { reason: "exit", at: at("10:01"), by: null }, seed: { state: "failed", hosts: ["tool.example"] }, receiver_off: { reason: "developer_mode", reasons: [16777216], chrome_pid: 5102, at: at("10:00") }, cookie_loss: [] },
  { key: "no-repo", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: at("09:05"), last_stop: { reason: "cap", at: at("10:16"), by: null }, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "jobs", repo: null, state: "ready", agent_text: agent("ready"), pid: 5103, display: 103, scopes: ["jobs/linkedin.profile-pdf"], last_use: at("10:17"), last_stop: null, seed: { state: "done", hosts: ["linkedin.com"] }, receiver_off: null, cookie_loss: [] },
  { key: LONG_KEY, repo: LONG, state: "failed", agent_text: agent("failed"), pid: null, display: null, scopes: ["long-7"], last_use: null, last_stop: { reason: "start_failed", at: at("10:10"), by: null }, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "team.site", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "stop", at: at("08:30"), by: BY_CLI }, seed: { state: "done", hosts: ["example.org"] }, receiver_off: { reason: "other", reasons: [1], chrome_pid: null, at: at("08:31") }, cookie_loss: [] },
];

const counts = (set, errors = []) => ({ cookies_removed: 0, cookies_set: set, tabs_closed: 0, local: 0, session: 0, idb_databases: 0, idb_records: 0, cache_entries: 0, errors });
const cookie = (name, domain, hostOnly) => ({ name, value: `made-up-${name}`, domain, path: "/", hostOnly, secure: true, httpOnly: true, session: true, sameSite: "lax" });
/** Four cookies of example.com: a host-only one of the domain, a domain cookie of the domain, and two host-only ones of subdomains. */
const COOKIES = [cookie("sid", "example.com", true), cookie("pref", ".example.com", false), cookie("app", "app.example.com", true), cookie("www", "www.example.com", true)];
const payload = (domain, cookies = []) => ({ v: 1, domain, url: `https://www.${domain}/`, origin: `https://www.${domain}`, cookies, storage: { local: {}, session: {}, idb: [], caches: [] } });
const send = (id, domain, profiles, cookies = []) => ({ t: "req", id, op: "import", by: BY_SEND, ...(profiles ? { profiles } : {}), payload: payload(domain, cookies) });
const LISTS = [
  { name: "owner.repo", repo: "owner/repo", allow: ["app.example.com"] },
  { name: "other.tool", repo: "other/tool", allow: ["tool.example"] },
  { name: "no-repo", repo: null, allow: ["example.com"] },
  { name: "team.site", repo: null, allow: ["example.org"] },
];
const withD = (t, d) => t.replace("<domain>", d);
const imports = [
  {
    note: "a send to the profiles that the operator kept ticked: owner.repo takes the two cookies that Chrome would send to app.example.com (the domain cookie and the host-only one of that host), no-repo all four; other.tool's start would pass the cap while each running profile has a use; gone.repo is no profile; the two failed profiles make one error event",
    lists: LISTS, jobsSites: null, capRefuses: ["other.tool"],
    req: send("rpi1", "example.com", ["owner.repo", "other.tool", "no-repo", "gone.repo"], COOKIES),
    receivers: ["owner.repo", "other.tool", "no-repo", "gone.repo"],
    res: ok("rpi1", { profiles: [
      { key: "owner.repo", ok: true, data: counts(2) },
      { key: "other.tool", ok: false, error: withD(texts.sendCap, "example.com") },
      { key: "no-repo", ok: true, data: counts(4) },
      { key: "gone.repo", ok: false, error: withD(texts.sendNoProfile, "example.com") },
    ] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 2 } },
  },
  {
    note: "a send with no profiles: each profile whose list covers the domain (no-repo) or holds an entry under it (owner.repo), in the order of the keys, each with the cookies of the cookie rule; each answer holds an error, so one error event sums them",
    lists: LISTS, jobsSites: null, capRefuses: [],
    req: send("rpi2", "example.com", null, COOKIES),
    receivers: ["no-repo", "owner.repo"],
    res: ok("rpi2", { profiles: [
      { key: "no-repo", ok: true, data: counts(4, ["a cookie that Chrome did not take"]) },
      { key: "owner.repo", ok: true, data: counts(2, ["a cookie that Chrome did not take"]) },
    ] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 2 } },
  },
  {
    note: "a send with no profiles of a site of a kind (triggered jobs on): the profile jobs takes it",
    lists: LISTS, jobsSites: ["linkedin.com"], capRefuses: [],
    req: send("rpi3", "linkedin.com", null, [cookie("li", ".linkedin.com", false)]),
    receivers: ["jobs"],
    res: ok("rpi3", { profiles: [{ key: "jobs", ok: true, data: counts(1) }] }),
  },
  {
    note: "a send with no profiles of a site that no list holds: the error, and no import",
    lists: LISTS, jobsSites: null, capRefuses: [],
    req: send("rpi4", "nowhere.example"),
    receivers: [],
    res: fail("rpi4", withD(texts.sendNoReceiver, "nowhere.example")),
  },
];

const ask = (id, domain, by = BY_DAEMON) => ({ t: "req", id, op: "send_profiles", by, domain });
const sendProfiles = [
  { note: "the receivers of a send of example.com, in the import's order (as rpi2)", lists: LISTS, jobsSites: null, shared: false, req: ask("rps1", "example.com"), res: ok("rps1", { profiles: ["no-repo", "owner.repo"] }) },
  { note: "the receivers of a site of a kind (as rpi3), with any kind", lists: LISTS, jobsSites: ["linkedin.com"], shared: false, req: ask("rps2", "linkedin.com", BY_CLI), res: ok("rps2", { profiles: ["jobs"] }) },
  { note: "no receiver: an empty list (the send of it gets the error)", lists: LISTS, jobsSites: null, shared: false, req: ask("rps3", "nowhere.example"), res: ok("rps3", { profiles: [] }) },
  { note: "the shared way: null", lists: LISTS, jobsSites: null, shared: true, req: ask("rps4", "example.com"), res: ok("rps4", { profiles: null }) },
];
const badDomain = (id, domain, note) => ({ note, req: { t: "req", id, op: "send_profiles", by: BY_DAEMON, domain }, res: fail(id, "bad request") });

const bad = (id, profiles, note) => ({ note, req: send(id, "example.com", profiles), res: fail(id, "bad request") });
const badRequests = [
  bad("rpb1", "owner.repo", "profiles that is not a list"),
  bad("rpb2", [], "an empty profiles"),
  bad("rpb3", Array.from({ length: 65 }, (_, i) => `repo-${i}.example`), "65 keys: more than 64"),
  bad("rpb4", ["owner.repo", "owner.repo"], "a key twice"),
  bad("rpb5", ["owner.repo", "not a key"], "a key off the scope pattern"),
  bad("rpb6", ["owner.repo", 7], "a key that is no string"),
  bad("rpb7", [null], "a null key"),
  badDomain("rpb8", "Example.COM", "a domain that the host rules change (capitals)"),
  badDomain("rpb9", "example.com.", "a domain with a dot at its end"),
  badDomain("rpb10", "", "an empty domain"),
  badDomain("rpb11", 7, "a domain that is no string"),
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
];

// ---- The fake's repo profiles (C12, the fake service) ----
const FAKE_AT = "2026-12-04T12:00:00Z";
const fakeProfiles = [
  { key: "no-repo", repo: null, state: "stopped", agent_text: agent("stopped"), pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "idle", at: at("09:40"), by: null }, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "owner.repo", repo: "owner/repo", state: "ready", agent_text: agent("ready"), pid: 5101, display: 101, scopes: [], last_use: at("10:15"), last_stop: null, seed: { state: "done", hosts: ["a.example"] }, receiver_off: null, cookie_loss: [] },
];
const withScopes = (r, scopes) => ({ ...r, scopes });
const fakeStatus = (max, profiles) => ({ chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: null, max_profiles: max, profiles });
const F_STOPPED = { ...fakeProfiles[1], state: "stopped", agent_text: agent("stopped"), pid: null, display: null, last_stop: { reason: "stop", at: FAKE_AT, by: BY_CLI } };
const fakeRows = (owner) => [withScopes(fakeProfiles[0], ["tool-4"]), row("other.tool", "other/tool", ["api-6"]), withScopes(owner, ["web-1"])];
const fakeLines = [
  { note: "config with max_profiles 4: the fake's two made-up profiles, with no scope yet", req: config("rpf1", { max_profiles: 4 }), res: ok("rpf1"), status: fakeStatus(4, fakeProfiles), events: [] },
  { note: "config with another value: the cap stays 4", req: config("rpf2", { max_profiles: "x" }), res: ok("rpf2"), status: fakeStatus(4, fakeProfiles), events: [] },
  {
    note: "set_sessions: the made-up rows get their sessions' scopes, other.tool gets a stopped row, and shell-5 (unread-repo) has no profile",
    req: setSessions("rpf3", [S.web1, S.tool4, S.api6, S.shell5]), res: ok("rpf3"), status: fakeStatus(4, fakeRows(fakeProfiles[1])), events: [],
  },
  { note: "list_set: no-repo's list gets example.com", req: { t: "req", id: "rpf4", op: "list_set", by: BY_WEB, list: "no-repo", add: ["example.com"], remove: [] }, res: ok("rpf4", { allow: ["example.com"], refused: [] }), events: [] },
  { note: "list_set: the fake's list of owner/repo (owner-repo, the profile owner.repo) gets app.example.com", req: { t: "req", id: "rpf5", op: "list_set", by: BY_WEB, list: "owner-repo", add: ["app.example.com"], remove: [] }, res: ok("rpf5", { allow: ["a.example", "app.example.com", "old.example"], refused: [] }), events: [] },
  { note: "send_profiles: the receivers of example.com", req: ask("rpf6", "example.com"), res: ok("rpf6", { profiles: ["no-repo", "owner.repo"] }), events: [] },
  {
    note: "a send with no profiles: no-repo takes the four cookies, owner.repo the two of the cookie rule",
    req: send("rpf7", "example.com", null, COOKIES), res: ok("rpf7", { profiles: [{ key: "no-repo", ok: true, data: counts(4) }, { key: "owner.repo", ok: true, data: counts(2) }] }), events: [],
  },
  {
    note: "a send to owner.repo and to a key of no profile: one error event, before the answer",
    req: send("rpf8", "example.com", ["owner.repo", "gone.repo"], COOKIES), res: ok("rpf8", { profiles: [{ key: "owner.repo", ok: true, data: counts(2) }, { key: "gone.repo", ok: false, error: withD(texts.sendNoProfile, "example.com") }] }),
    events: [{ t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 1 } }],
  },
  { note: "a send of a site that no list holds: the error", req: send("rpf9", "nowhere.example"), res: fail("rpf9", withD(texts.sendNoReceiver, "nowhere.example")), events: [] },
  { note: "start with repo profiles: the error", req: { t: "req", id: "rpf10", op: "start", by: BY_CLI }, res: fail("rpf10", texts.startNone), events: [] },
  {
    note: "stop: the made-up profile that is ready stops, with its stopped event and its last_stop on the fake's clock",
    req: { t: "req", id: "rpf11", op: "stop", by: BY_CLI }, res: ok("rpf11"), status: fakeStatus(4, fakeRows(F_STOPPED)),
    events: [{ t: "ev", ev: "stopped", reason: "stop", by: BY_CLI, profile: "owner.repo" }],
  },
  { note: "config with max_profiles null: the shared way, so no cap and no rows", req: config("rpf12", { max_profiles: null }), res: ok("rpf12"), status: { max_profiles: null, profiles: null }, events: [] },
  { note: "send_profiles in the shared way: null", req: ask("rpf13", "example.com"), res: ok("rpf13", { profiles: null }), events: [] },
];

v.repoProfiles = {
  note: "The repo profiles (C12, the repo profiles). feature: the hello's feature of a service with this part (Linux), and hello such a hello. texts: C12's texts of this part. configValues: the cap after a config's max_profiles, from the cap before (from; null: the shared profile). requests: in their order on one connection of a service whose hello lists the feature and that has no profile folder, with no Chrome start (no use comes); status: the status's keys of this part after the line; operator: the sentences of operator_text that this part adds; moved: each scope's move between profiles; ended: the remote scopes that end at the switch. rows: the rows of status's profiles in each form. imports: sends with the lists in force (lists), the sites of the kinds (jobsSites, null with triggered jobs off), the profiles whose start the cap refuses (capRefuses), the receivers in their order, the answer and the error event. sendProfiles: send_profiles with the same lists, also in the shared way (shared). badRequests: a profiles or a domain that breaks its field rule. events: the events with the field profile. fake: the fake's two made-up profiles, and its lines on a new fake whose clock is at (each with its answer, the status's keys of this part after it, and its events). withoutFeature: a service whose hello has no repo_profiles takes max_profiles as data that it does not know.",
  feature: "repo_profiles",
  hello: { t: "hello", v: 1, side: "service", version: "0.3.0", commit: null, features: ["repo_profiles"] },
  texts,
  configValues,
  requests,
  rows,
  imports,
  sendProfiles,
  badRequests,
  events,
  fake: { note: "The fake's repo profiles (C12, the fake service): its two made-up profiles (profiles), and its lines on a new fake whose clock is at.", at: FAKE_AT, profiles: fakeProfiles, lines: fakeLines },
  withoutFeature: [{ note: "config with max_profiles to a service whose hello has no repo_profiles (the stage 1a service): data that it does not know", req: config("rpw1", { max_profiles: 6 }), res: ok("rpw1") }],
};

// The fake has the feature: its hello lists it, and its status has the two keys of the feature in the shared way.
const fakeHello = v.hellos.find((h) => h.line.features.includes("fake"));
if (!fakeHello.line.features.includes("repo_profiles")) fakeHello.line.features.push("repo_profiles");
fakeHello.note = "the hello of agent-browser service --fake (agentwatch's hermetic tests): the features fake, mcp_token, remote_scopes, sign_ins, sign_ins_agent and repo_profiles";
const q1 = v.requests.find((x) => x.req.id === "q1");
Object.assign(q1.res.data, { max_profiles: null, profiles: null });

const out = JSON.stringify(v, null, 1) + "\n";
if (process.argv.includes("--print")) process.stdout.write(out);
else writeFileSync(FILE, out);
