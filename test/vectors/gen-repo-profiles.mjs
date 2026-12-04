// The repo profiles' lines of test/vectors/control.json (C12, the repo profiles): its key `repoProfiles`.
//
//   node test/vectors/gen-repo-profiles.mjs           writes the key into control.json, and keeps each other key as it is
//   node test/vectors/gen-repo-profiles.mjs --print   prints the file that it would write, and writes nothing
//
// test/contracts-c12.test.ts checks that control.json is this script's output. Every value here is a made-up test value.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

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
};

const BY_CONFIG = { kind: "daemon", user: "ann", via: "config" };
const BY_DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const BY_SEND = { kind: "operator", user: "ann", via: "send" };
const ok = (id, data = {}) => ({ t: "res", id, ok: true, data });
const fail = (id, error) => ({ t: "res", id, ok: false, error });
const config = (id, extra) => ({ t: "req", id, op: "config", by: BY_CONFIG, enabled: true, control: true, chrome_bin: null, chrome_args: [], idle_stop_minutes: 10, ...extra });
const session = (scope, repo, pid, start, lifetime) => ({ scope, repo, roots: [{ pid, start }], cgroup: null, lifetime_id: lifetime, mcp_token: null });
const BOX = { hosts: ["box.example"], cookie_names: ["box_login"] };
const setSessions = (id, sessions, remote = []) => ({ t: "req", id, op: "set_sessions", by: BY_DAEMON, sessions, remote, box: BOX });

const LONG = "long-owner/a-repo-whose-dotted-list-name-is-longer-than-the-scope-pattern-takes";
const LONG_KEY = listName(LONG);
if (!LONG_KEY.startsWith("r-")) throw new Error("the long repo needs the r- key");
/** The status's keys of this part, while repo profiles run and no Chrome has started. */
const repoStatus = (profiles) => ({ state: "ready", chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: null, profiles });
const row = (key, repo, scopes) => ({ key, repo, state: "stopped", pid: null, display: null, scopes, last_use: null, last_stop: null, seed: { state: "none", hosts: [] } });

const S = {
  web1: session("web-1", "Owner/Repo", 3100, 6000, "lt-1a2b"),
  web2: session("web-2", "owner/repo", 3300, 6200, null),
  tool4: session("tool-4", null, 3400, 6300, "lt-4d5e"),
  shell5: session("shell-5", "", 3500, 6400, null),
  api6: session("api-6", "other/tool", 3600, 6500, null),
  long7: session("long-7", LONG, 3700, 6600, null),
};
const FP = "968179021a6f015f708950593f1acc8b50b999b156128944dc19da9f4219b073";

const requests = [
  {
    note: "config with max_profiles 6: the service runs repo profiles with the cap 6; no session yet, so no row",
    req: config("rp1", { max_profiles: 6 }), res: ok("rp1"), status: repoStatus([]), operator: [],
  },
  {
    note: "set_sessions: two sessions of owner/repo (web-1's repo in capitals: the service lowercases it) share the profile owner.repo; tool-4 (no repo) has no-repo; shell-5 (a repo that cannot be read yet: unread-repo) has no profile and no row; a repo whose dotted name is too long for a scope has the r- key; the remote item gets no browser while repo profiles run, with the operator's sentence",
    req: setSessions("rp2", [S.web1, S.web2, S.tool4, S.shell5, S.api6, S.long7], [{ scope: "box2/web-9", box: "box2", list: "owner.repo", mcp_token: FP }]),
    res: ok("rp2"),
    status: repoStatus([row("no-repo", null, ["tool-4"]), row("other.tool", "other/tool", ["api-6"]), row("owner.repo", "owner/repo", ["web-1", "web-2"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [texts.operatorRemote.replace("<scope>", "box2/web-9")],
  },
  {
    note: "set_sessions: tool-4's launch folder became a repo (other/tool), so tool-4 moves from no-repo to other.tool (the old profile's set_scopes leaves it out); shell-5's repo can be read now (owner/repo), and it gets that profile; no-repo has no live scope and no folder, so no row",
    req: setSessions("rp3", [S.web1, S.web2, { ...S.tool4, repo: "other/tool" }, { ...S.shell5, repo: "owner/repo" }, S.api6, S.long7]),
    res: ok("rp3"),
    status: repoStatus([row("other.tool", "other/tool", ["tool-4", "api-6"]), row("owner.repo", "owner/repo", ["web-1", "web-2", "shell-5"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [],
    moved: [{ scope: "tool-4", from: "no-repo", to: "other.tool" }],
  },
  {
    note: "session_ended of web-2: its profile keeps web-1 and shell-5",
    req: { t: "req", id: "rp4", op: "session_ended", by: BY_DAEMON, scope: "web-2" }, res: ok("rp4"),
    status: repoStatus([row("other.tool", "other/tool", ["tool-4", "api-6"]), row("owner.repo", "owner/repo", ["web-1", "shell-5"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [],
  },
  {
    note: "config with no max_profiles (a rollback of agentwatch): the switch back to the shared profile; profiles is null, the top-level keys are the shared profile's (no Chrome runs: state off, cookie_loss [])",
    req: config("rp5", {}), res: ok("rp5"),
    status: { state: "off", chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: [], profiles: null },
    operator: [],
  },
  {
    note: "config with max_profiles \"6\" (a string, another value): repo profiles again, with the cap 6",
    req: config("rp6", { max_profiles: "6" }), res: ok("rp6"),
    status: repoStatus([row("other.tool", "other/tool", ["tool-4", "api-6"]), row("owner.repo", "owner/repo", ["web-1", "shell-5"]), row(LONG_KEY, LONG, ["long-7"])]),
    operator: [],
  },
];

const configValues = [
  { note: "the least cap", value: 1, cap: 1 },
  { note: "agentwatch's default on Linux", value: 6, cap: 6 },
  { note: "the most cap", value: 64, cap: 64 },
  { note: "no key: the shared profile", absent: true, cap: null },
  { note: "null: the shared profile", value: null, cap: null },
  { note: "0: another value, the cap 6", value: 0, cap: 6 },
  { note: "65: another value, the cap 6", value: 65, cap: 6 },
  { note: "-1: another value, the cap 6", value: -1, cap: 6 },
  { note: "2.5: another value, the cap 6", value: 2.5, cap: 6 },
  { note: "a string: another value, the cap 6", value: "6", cap: 6 },
  { note: "a boolean: another value, the cap 6", value: true, cap: 6 },
];

const at = (hm) => `2026-12-04T${hm}:00Z`;
const rows = [
  { key: "owner.repo", repo: "owner/repo", state: "ready", pid: 5101, display: 101, scopes: ["web-1", "shell-5"], last_use: at("10:15"), last_stop: { reason: "idle", at: at("09:40"), by: null }, seed: { state: "done", hosts: ["example.com", "login.example"] } },
  { key: "other.tool", repo: "other/tool", state: "starting", pid: null, display: 102, scopes: ["api-6"], last_use: at("10:16"), last_stop: { reason: "exit", at: at("10:01"), by: null }, seed: { state: "failed", hosts: ["tool.example"] } },
  { key: "no-repo", repo: null, state: "stopped", pid: null, display: null, scopes: [], last_use: at("09:05"), last_stop: { reason: "cap", at: at("10:16"), by: null }, seed: { state: "none", hosts: [] } },
  { key: "jobs", repo: null, state: "ready", pid: 5103, display: 103, scopes: ["jobs/linkedin.profile-pdf"], last_use: at("10:17"), last_stop: null, seed: { state: "done", hosts: ["linkedin.com"] } },
  { key: LONG_KEY, repo: LONG, state: "failed", pid: null, display: null, scopes: ["long-7"], last_use: null, last_stop: { reason: "start_failed", at: at("10:10"), by: null }, seed: { state: "none", hosts: [] } },
  { key: "team.site", repo: null, state: "stopped", pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "stop", at: at("08:30"), by: { kind: "token", user: "ann", via: "cli" } }, seed: { state: "done", hosts: ["example.org"] } },
];

const counts = (set, errors = []) => ({ cookies_removed: 0, cookies_set: set, tabs_closed: 1, local: 0, session: 0, idb_databases: 0, idb_records: 0, cache_entries: 0, errors });
const payload = (domain) => ({ v: 1, domain, url: `https://www.${domain}/`, origin: `https://www.${domain}`, cookies: [], storage: { local: {}, session: {}, idb: [], caches: [] } });
const send = (id, domain, profiles) => ({ t: "req", id, op: "import", by: BY_SEND, ...(profiles ? { profiles } : {}), payload: payload(domain) });
const LISTS = [
  { name: "owner.repo", repo: "owner/repo", allow: ["app.example.com"] },
  { name: "other.tool", repo: "other/tool", allow: ["tool.example"] },
  { name: "no-repo", repo: null, allow: ["example.com"] },
  { name: "team.site", repo: null, allow: ["example.org"] },
];
const with_ = (t, d) => t.replace("<domain>", d);
const imports = [
  {
    note: "a send to the profiles that the operator kept ticked: owner.repo and no-repo take it; other.tool's start would pass the cap while each running profile has a use; gone.repo is no profile of the service",
    lists: LISTS, jobsSites: null, capRefuses: ["other.tool"],
    req: send("rpi1", "example.com", ["owner.repo", "other.tool", "no-repo", "gone.repo"]),
    receivers: ["owner.repo", "other.tool", "no-repo", "gone.repo"],
    res: ok("rpi1", { profiles: [
      { key: "owner.repo", ok: true, data: counts(3) },
      { key: "other.tool", ok: false, error: with_(texts.sendCap, "example.com") },
      { key: "no-repo", ok: true, data: counts(3) },
      { key: "gone.repo", ok: false, error: with_(texts.sendNoProfile, "example.com") },
    ] }),
  },
  {
    note: "a send with no profiles: each profile whose list covers the domain (no-repo) or holds an entry under it (owner.repo), in the order of the keys; each answer holds an error, so one error event sums them",
    lists: LISTS, jobsSites: null, capRefuses: [],
    req: send("rpi2", "example.com"),
    receivers: ["no-repo", "owner.repo"],
    res: ok("rpi2", { profiles: [
      { key: "no-repo", ok: true, data: counts(2, ["a cookie that Chrome did not take"]) },
      { key: "owner.repo", ok: true, data: counts(2, ["a cookie that Chrome did not take"]) },
    ] }),
    errorEvent: { t: "ev", ev: "error", op: "import", user: "ann", domain: "example.com", counts: { errors: 2 } },
  },
  {
    note: "a send with no profiles of a site of a kind (triggered jobs on): the profile jobs takes it",
    lists: LISTS, jobsSites: ["linkedin.com"], capRefuses: [],
    req: send("rpi3", "linkedin.com"),
    receivers: ["jobs"],
    res: ok("rpi3", { profiles: [{ key: "jobs", ok: true, data: counts(4) }] }),
  },
  {
    note: "a send with no profiles of a site that no list holds: the error, and no import",
    lists: LISTS, jobsSites: null, capRefuses: [],
    req: send("rpi4", "nowhere.example"),
    receivers: [],
    res: fail("rpi4", with_(texts.sendNoReceiver, "nowhere.example")),
  },
];

const bad = (id, profiles, note) => ({ note, req: send(id, "example.com", profiles), res: fail(id, "bad request") });
const badRequests = [
  bad("rpb1", "owner.repo", "profiles that is not a list"),
  bad("rpb2", [], "an empty profiles"),
  bad("rpb3", Array.from({ length: 65 }, (_, i) => `repo-${i}.example`), "65 keys: more than 64"),
  bad("rpb4", ["owner.repo", "owner.repo"], "a key twice"),
  bad("rpb5", ["owner.repo", "not a key"], "a key off the scope pattern"),
  bad("rpb6", ["owner.repo", 7], "a key that is no string"),
  bad("rpb7", [null], "a null key"),
];

const events = [
  { note: "ready of the profile owner.repo's Chrome, with its pid", ev: { t: "ev", ev: "ready", chrome_pid: 5101, chrome_version: "157.0.7000.1-1", extension_version: "0.3.18", endpoint: { form: "pidfd" }, profile: "owner.repo" } },
  { note: "a stop by use of one profile", ev: { t: "ev", ev: "stopped", reason: "idle", profile: "owner.repo" } },
  { note: "a stop for the cap: the profile idle the longest, for another profile's start", ev: { t: "ev", ev: "stopped", reason: "cap", profile: "no-repo" } },
  { note: "a profile's Chrome ended with no stop of the service (a crash, or the memory guard): the next use starts it", ev: { t: "ev", ev: "stopped", reason: "exit", profile: "other.tool" } },
  { note: "the daemon's stop: one stopped for each profile whose Chrome it stopped, with its by", ev: { t: "ev", ev: "stopped", reason: "stop", by: { kind: "token", user: "ann", via: "cli" }, profile: "owner.repo" } },
  { note: "a failed start of one profile", ev: { t: "ev", ev: "stopped", reason: "start_failed", profile: LONG_KEY } },
  { note: "chrome: a newer copy waits, for a running profile's Chrome", ev: { t: "ev", ev: "chrome", version: "157.0.7000.1-1", update: "pending", profile: "owner.repo" } },
  { note: "receiver_off of one profile's Chrome", ev: { t: "ev", ev: "receiver_off", reason: "developer_mode", reasons: [16777216], chrome_pid: 5101, profile: "owner.repo" } },
];

v.repoProfiles = {
  note: "The repo profiles (C12, the repo profiles). feature: the hello's feature of a service with this part (Linux), and hello such a hello. configValues: the cap of each value of config's max_profiles (null: the shared profile). requests: in their order on one connection of a service whose hello lists the feature, with no Chrome start (no use comes); status: the status's keys of this part after the line; operator: the sentences of operator_text that this part adds; moved: each scope's move between profiles. rows: the rows of status's profiles in each form. imports: sends with the lists in force (lists), the sites of the kinds (jobsSites, null with triggered jobs off), the profiles whose start the cap refuses (capRefuses), the receivers in their order, the answer and the error event. badRequests: a profiles that breaks the field rule. events: the events with the field profile. withoutFeature: a service whose hello has no repo_profiles takes max_profiles as data that it does not know. The fake has no repo profiles.",
  feature: "repo_profiles",
  hello: { t: "hello", v: 1, side: "service", version: "0.3.0", commit: null, features: ["repo_profiles"] },
  texts,
  configValues,
  requests,
  rows,
  imports,
  badRequests,
  events,
  withoutFeature: [{ note: "config with max_profiles to a service whose hello has no repo_profiles (the fake): data that it does not know", req: config("rpw1", { max_profiles: 6 }), res: ok("rpw1") }],
};

const out = JSON.stringify(v, null, 1) + "\n";
if (process.argv.includes("--print")) process.stdout.write(out);
else writeFileSync(FILE, out);
