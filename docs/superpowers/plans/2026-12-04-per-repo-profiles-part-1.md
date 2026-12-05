# Per-repo browser profiles, part 1 (Linux) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** on the Linux server each repo's sessions use their repo's own agent browser: one Chrome instance per repo
with its own profile folder, Xvfb display, native link, receiver and relay model, started on demand, stopped when idle,
at most `max_profiles` at once.

**Architecture:** generalize the blanket profile's trio (its Chrome, its link and port, its part;
`src/service/blanket/`) and the relay's second model (`src/relay/endpoint.ts`, `RelayOptions.blanket`, `modelOf`) to N
profiles keyed by the repo's list name, held in one registry. The door, the MCP path, `set_scopes`, the import and the
sign-in act's move route by the scope's profile. The switch is the daemon's `config` key `max_profiles`: with it the
service runs repo profiles; without it (an older daemon) it runs today's shared profile, unchanged.

**Tech Stack:** TypeScript on Node (the repo's `npm test`, `node --test`), Google Chrome / Chromium, Xvfb, the receiver
(chrome-extension: the hello feature `repo_scopes`, C4's change for repo profiles, the design's 11.9, O6; C11, the
receiver's part, states it, and the receiver's lead builds it).

**Spec:** `docs/superpowers/specs/2026-12-04-per-repo-profiles-design.md`, part 1 (sections 3, 4, 8, 9) and section 11
(the change of 2026-12-04: the site lists go). Read it whole. Where section 11 and an older sentence differ, section 11
holds; the contract texts of task 1 (C11, C12 and C13, the repo profiles) hold over both.

## Global Constraints

- One Chrome instance per profile; the same binary as the main Chrome (the tools folder's Google Chrome copy, or
  `chrome_bin`), its own `--user-data-dir`.
- Profile folder: `<state>/profiles/<key>/` (mode 0700), persistent across stops and service starts; `<key>` is the
  repo's list name (`listNameFor` in `src/service/lists/hosts.ts`), `no-repo`, or `jobs`.
- One Xvfb display per running profile (from the unit's display range, `DISPLAY_FIRST`..`DISPLAY_LAST`), its own xauth
  file; started with the profile's Chrome, stopped after it.
- Cap: `max_profiles` (an integer, from the daemon's `config`; agentwatch's default 6 on Linux). At the cap a start
  stops the profile idle the longest; when every running profile has a use, the start is refused with exactly:
  `The agent browser runs the most repos that it may now; try again when another repo's browser is idle.` and a 503
  with `Retry-After`.
- Idle stop per profile after `idle_stop_minutes` with no use of its scopes; the folder stays.
- A scope of the list `unread-repo` uses no profile and starts no Chrome: its upgrade and its browser tools get 503
  `The agent browser is not ready for a session whose repo cannot be read yet; try again in a minute.`
- The access (section 11.1): with repo profiles a local scope has no list. Its list is `"*"`, the blanket class (the
  public host class minus `exclude`, the box's own names), each profile's Chrome runs behind an address proxy of its
  own, and there is no allow prompt, no blocked report, no dismissal and no start that needs a site. The list files and
  the prompts serve the shared profile only. No session has a blanket scope in this mode.
- A remote item of `set_sessions` is refused while repo profiles run (until part 3).
- The seed copies only cookies, and only of the hosts that the daemon names for the profile in `config`'s `seed_hosts`
  (each with its subdomains); a profile with no entry gets no copy (`seed.json` `none`); no site storage.
- The grant (section 11.2): a stored sign-in's sealed `repos` names the profile keys that may use it. With repo
  profiles each use (the sign-in act, type_secret, `AgentBrowser.signIns`, the field fix) also needs the scope's key in
  `repos`; the shared profile keeps today's rules of a use.
- C4 changes for repo profiles (C11, the receiver's part): a receiver whose hello has `repo_scopes` takes a
  `set_scopes` with `lists` `{}`, `default` `null`, `operator` `"*"` and each local scope `"*"`. That is the receiver's
  lead's work, with the daemon lead's OK, and its pin bump here; until then the service's hello lists no
  `repo_profiles`, so the daemon does not switch, and a profile's Chrome that still runs an older receiver answers the
  503 of a too-old extension. No C10 change.
- Contract texts (C11, C12, C13) merge only with the daemon lead's OK; task 1 lands them first.
- Repo text: no board IDs, no box names, no login or home path; code comments only for context the code cannot show.
- Builders are native subagents, one at a time; each task gets one review, one fix round and one narrow re-check, then
  the full suite once, under both test locks (the shared outer lock first), with `timeout -k 60 3000 npm test`.

## Review Focus

- A forged scope, ticket or MCP session of repo A that names repo B's scope: it must reach no model but A's (task 4).
- A send (the operator's import) while every running profile has a use: that profile's import fails with a plain line,
  the others go (task 5).
- One profile's Chrome crashes while others serve: only its scopes see it; the next use starts it again (task 3).
- A scope in `unread-repo` during agentwatch's 60 s recheck, then moved to its repo: no Chrome before, old tabs closed
  after (task 4).
- An older daemon (no `max_profiles` in `config`) with this service: the shared profile exactly as today (task 4).
- A scope of a repo profile that opens `localhost`, an IP literal, a name of the box, or a public name that resolves to
  a private address: refused at layer 1 or at the profile's proxy (tasks 2-4).
- A stored sign-in that is not granted to the scope's repo, or a record file whose `repos` a program changed: no use
  (task 5).

---

### Task 1: The contract texts (C11, C12, C13) and their tests

**Files:**
- Modify: `docs/contracts/C11.md` (the blanket profile section about :3770; a new section "The repo profiles"),
  `docs/contracts/C12.md` (the hello features, the `config` keys, the status keys about :325-420 and the status row
  :329, the `import` row, the native link :611, the history pref :603, the blanket profile :1389-1491, the events
  :1584), `docs/contracts/C13.md` (O25 :487-502, `browser_restart` :243, the O25 row :778)
- Modify: `test/contracts-c11.test.ts`, `test/contracts-c12.test.ts`, `test/contracts-c13.test.ts`; the vectors that
  hold `status` or `config` lines (`test/vectors/control.json` and its generator) where the new keys appear

**Interfaces (the exact interface that tasks 2-6 and the daemon lead build to):**
- Hello: the feature name `repo_profiles` (Linux), only while the pinned receiver has `repo_scopes`, and with
  `context_roots`.
- `config`: the key `max_profiles`. A whole number 1-64 runs repo profiles with that cap; `null` is the documented way
  back to the shared profile, and so is no key (an older daemon); another value keeps the way and the cap that the
  service has, and the service logs it.
  The key `seed_hosts`, `{"<key>":["<host>",...]}`: the hosts of each profile's copy (1 to 64 hosts of a list entry's
  form, each once; a bad key or value names no host for that key).
- `status`: a `profiles` list, each
  `{"key","repo","state","agent_text","pid","display","scopes","last_use","last_stop","seed","receiver_off","cookie_loss"}`:
  `repo` the lowercased `owner/repo` or `null` (no-repo, jobs), `state` one of `stopped|starting|ready|failed`,
  `agent_text` the state's text for an agent, `seed` `{"state":"none|done|failed","hosts":[...]}`, `receiver_off` and
  `cookie_loss` the profile's own. With repo profiles the top-level `chrome_pid`, `last_stop`,
  `receiver_off` and `cookie_loss` describe no profile (`null`); the daemon narrows `profiles` for an agent's status
  to the caller's repo row (the daemon's part).
- Events `ready`, `stopped`, `chrome`, `receiver_off`: one more field `profile` (the key) with repo profiles.
- `import`: an optional `profiles` list of 1 to 256 keys (the send's receivers; the cap bounds the Chromes that run at
  once, not the keys); with repo profiles and no `profiles`, the receivers are `send_profiles`'s; each receiver takes
  all the payload's cookies (no filter); the answer gives one result per profile.
- `send_profiles {domain}`: the keys whose granted sign-ins (an approved record of the last `sign_ins` with the key in
  `repos`) have a host (origin or `send_to`) that domain-matches the domain, sorted; `[]` with none; `null` in the
  shared profile. Only records whose seal opened count: the service keeps their id, gen and plain fields while the
  store is open, and uses that kept set (or none) while it is locked. The daemon asks it only for the operator's pane.
- `shared_profile_remove` (an operator act, no field, only with `repo_profiles`): removes the shared profile's folder
  `<state>/profile`; refuses with a plain text while a seed's copy runs or while the shared profile's Chrome runs for
  another reason; answers `{}`. Later seeds copy nothing (`seed.json` `none`), and `max_profiles` `null` then runs a
  fresh, empty shared profile.
- The access: a turn-off leaves the repo's sessions out of `set_sessions` (never `session_ended`), and a turn-on gives
  the same live session its scope again (the daemon's part).
- The grant: `repos` of a `record` (a list of at most 256 keys of a repo or `no-repo`, sealed sorted, `[]` as `null`).
  A service with `repo_profiles` seals it in both ways (repo profiles and the shared profile; only repo profiles read
  it): the operator's `sign_in_seal` and `sign_in_reseal` seal it (a reseal of a `record` with no field `repos` keeps
  the record's own), an offer seals `null`, a field fix keeps the record's own, and an agent's seal seals `[<its key>]`.
- C11: the routing by the scope's profile; the cap's refusal text; `unread-repo`; a scope's move between profiles
  closes its tabs in the old one; a remote item refused; the sign-in act's move goes to the caller's repo profile; the
  access (the list `"*"`, the layer-1 text of a host outside the class, the address proxy per profile); the receiver's
  part (`repo_scopes`, the too-old 503); the grant check of the act's check 2.
- C13: triggered jobs run in the `jobs` profile; O25's history pref applies there only.

- [ ] **Step 1: Write the contract tests** that pin each sentence above (the repo's `says(part, sentence)` style) and
  the vectors' new keys; run them and see them fail.
- [ ] **Step 2: Write the texts** in each file's style (short sentences, no board IDs).
- [ ] **Step 3: Run** `node --test test/contracts-*.test.ts`; expected: all pass.
- [ ] **Step 4: Commit** (`docs/contracts`, the tests, the vectors); the lead sends the C11/C12/C13 diff to the daemon
  lead and merges this task alone, after the OK.

### Task 2: The profile key, its paths, and the profile Chrome

**Files:**
- Create: `src/service/profiles/key.ts`, `src/service/profiles/chrome.ts`
- Modify: `src/service/unit/unit.ts` (export a display start that a profile can own: from `startXvfb` :609 and
  `chromeLaunch` :855, with the display and xauth as parameters), `src/service/unit/paths.ts` (no change to
  `unitPaths`)
- Test: `test/profiles-key.test.ts`, `test/profiles-chrome.test.ts` (with `test/fake-unit-world.ts`)

**Interfaces (as built):**
- Produces, in `src/service/profiles/key.ts`: `profileKey(row: { repo: string | null; list: string; remote: boolean
  }): string | null` (`list` is the list that the scope book gives the row; the list name for a repo whose list it is,
  `no-repo`, `jobs` for a local job scope (a `jobs_` list with no repo); `null` for `unread-repo`, for every remote item
  of `set_sessions` (also one that names `no-repo` or a `jobs_` list), and for a list of no profile);
  `isProfileKey(key): boolean`; `JOBS`; `profilePaths(state: string, key: string, linkSocket: string): { dir; profile;
  home; wrapper; socket; xauth }` (`<state>/profiles/<key>/` with `profile`, `home` and `xauth`; the wrapper
  `<state>/agent-browser-host-<key>`; the socket `link-<key>.sock` in the folder of `linkSocket`, and past 103 bytes
  `link-<the first 16 hex digits of the key's SHA-256>.sock`; it throws for a name that is no profile key). In
  `src/service/unit/paths.ts`: `profilesDir(state)`.
- Produces, in `src/service/profiles/chrome.ts`: `class ProfileChrome { start(): Promise<void>; stop(why: string):
  Promise<boolean>; running(): boolean; chromeId(): { pid: number; start: number } | null; display(): number | null }`
  with `ProfileChromeDeps = { key; paths: ProfilePaths; procs; plan: () => Promise<ProfilePlan>; display: (xauth) =>
  Promise<OwnedXvfb>; launch: ProfileLaunch; proxy: BlanketProxy; hostFiles: () => void; log; spawn?; kill?; clock?;
  sleep?; watchMs? }` (`plan`, `display` and `launch` are the unit's `profilePlan`, `startOwnedXvfb` and
  `profileLaunch`; `hostFiles` writes the profile's manifest and wrapper with `writeHostFiles`). Each start writes the
  Preferences of `agentPrefs`, and `historyPrefs` only for the key `jobs`; it runs behind an address proxy of its own
  (the blanket Chrome's proxy, `src/service/blanket/`, one per profile), with the blanket Chrome's refused switches of
  `chrome_args` and the reason `the config's chrome_args hold --<switch>, which would take the repo's Chrome past its
  address proxy`; its Xvfb and its proxy stop with its Chrome. `sweepProfiles({ state, procs, log, kill?, clock?,
  sleep? }): Promise<number>` stops each Chrome on a profile folder (by `--user-data-dir`) and each Xvfb of a
  profile's X auth file, and adopts none: task 4 calls it at the service's start.
- Produces, in `src/service/unit/unit.ts`: `ChromeUnit.profilePlan(): Promise<ProfilePlan>` (the binary, with the
  install wait and the agent package staged, and no change to the main Chrome's state),
  `ChromeUnit.startOwnedXvfb(xauth): Promise<OwnedXvfb>` (a display of the unit's range that its owner stops; the
  displays are chosen one start at a time) and `ChromeUnit.profileLaunch(plan, o)` (the argv and the environment);
  `proxySwitchRefusal(args, who)` names the Chrome.

- [ ] **Step 1: Failing tests:** `profileKey` gives the list name for a repo, `no-repo` for no repo, `null` for
  `unread-repo`, `jobs` for a job scope; two profiles get two folders, two displays and two sockets; the folder stays
  after `stop`; a service start stops a leftover Chrome on a profile folder (the sweep by `--user-data-dir`) and adopts
  none; `historyPrefs` is written only for `jobs`; each profile's Chrome gets its own proxy's flags, the proxy stops
  with it, and a refused proxy switch fails the start with its reason.
- [ ] **Step 2: Implement** `key.ts` and `chrome.ts` from `BlanketChrome` (`src/service/blanket/chrome.ts`), with a
  persistent folder (no delete at the end) and an own display.
- [ ] **Step 3: Run** `node --test test/profiles-key.test.ts test/profiles-chrome.test.ts`; expected: pass.
- [ ] **Step 4: Commit.**

### Task 3: The profile's link, model and part, and the registry (start, idle stop, cap)

**Files:**
- Create: `src/service/profiles/part.ts`, `src/service/profiles/registry.ts`
- Modify: `src/relay/endpoint.ts` (`RelayOptions`: from the one `blanket` model to a `profiles` map; `modelOf(scope)`
  :263; the gate roots :239-256; the traffic count :296-365), `src/service/mcp/transport.ts` (`activity` per profile)
- Test: `test/profiles-registry.test.ts`, `test/endpoint-profiles.test.ts`

**Interfaces (as built):**
- Consumes: task 2's `ProfileChrome`, `profilePaths`.
- Produces, in `src/service/profiles/part.ts`: `profileLink({ key, paths, chrome, reader, cmdline, log, uid?, platform?
  }): { link: NativeLink; carrier: Carrier; port: LinkReceiverPort; transport: RelayTransport; peer: LinkPeerCheck }`
  (the profile's socket; its peer check admits only a shim of that profile's Chrome by pid, start time and
  `--user-data-dir`; the link does not listen until the first start). `type ProfileKit = { chrome; port; model: () =>
  ProfileModelView | null; link?: { start; stop; dropConnection }; exclude?: () => readonly string[]; beforeScopes?: ()
  => Promise<void> }`: what the service makes for a key (task 4). `beforeScopes` is the seed's place (task 5): it runs
  at each start that starts the Chrome, after the receiver's hello and before any `set_scopes`; a throw is logged and
  the start goes on. `class ProfilePart` (per key; from `BlanketPart`): `wake(o?: { use?: boolean }): Promise<string |
  null>`, `release(): Promise<void>`, `held(): string | null`, `push(scopes: ProfileScope[])` (`{ scope, roots, list?
  }`: a local scope gets `"*"`; in the profile `jobs` each job's scope its kind's list), `stopFor(why: ProfileStop, by?:
  By | null): Promise<void>`, `status(): ProfileRow`, `note(): string | null`, `idleCheck()`, `shutdown()`.
  `type ProfileStop = "idle" | "cap" | "stop" | "off" | "switch" | "shutdown" | "receiver_missing"`: `idle`, `cap`,
  `stop` (with its `by`) and `receiver_missing` send `stopped` when a Chrome ran; `off`, `switch` and `shutdown` send
  none; `switch` also ends the failed start's sentence and its holds. `stopped` `start_failed` goes once for a run of
  failed starts, until a start works.
- Produces, in `src/service/profiles/registry.ts`: `class Profiles { constructor({ make: (key) => ProfileKit, max?, log,
  use?: (key) => { inUse; quietFor }, idle?: { ms, everyMs? }, repo?: (key) => string | null, ... }); of(key):
  ProfilePart; wake(key, o?: { use?: boolean }): Promise<string | null>; release(key): Promise<void>; used(key): void;
  rows(): ProfileRow[]; notes(): string[]; onEvent(fn: (ev: ProfileEvent) => void): void; setMax(n: unknown): void;
  idleCheck(): Promise<void>; stopAll(why: ProfileStop, by?: By | null): Promise<void>; shutdown(): Promise<void> }`,
  `CAP_TEXT`, `CAP_RETRY_AFTER_S`. `wake`'s `null`: the start is ready, or a stop ended it, or the service stops (the
  caller's checks run again); else the 503's text: `CAP_TEXT`, C11's too-old text, a failed start's text (the same one
  for 10 s), or the hold's text after the watch's stop. `use: false` is the start with no use (C12: the send is no use):
  no last use, and `release(key)` after the send stops that Chrome (`idle`) unless a scope took a use since that start.
  `setMax` takes only a whole number from 1 to 64; another value changes nothing and is logged. `type ProfileEvent = {
  kind; profile; reason?; by?; chrome_pid? }`: the registry produces `ready` and `stopped`. `type ProfileRow` as task
  1's `profiles` item; the rows are the profiles that the service made, and `seed`, `receiver_off` and `cookie_loss`
  are `none`, `null` and `[]`.
- Produces, in `src/relay/endpoint.ts`: `RelayOptions.profiles: { of(scope): string | null; transport(key):
  RelayTransport; made?(key, model); addressCheck? }`, `Relay.profileModel(key): Model | null`,
  `Relay.profileTraffic(key)`, `PROFILE_NOT_READY.old`. A throw of `of`, `transport` or `made` gives the no-list 503;
  the blanket scope keeps its own model for the shared profile. In `src/service/mcp/transport.ts`: the option `profile`
  and `activity({ profile })`.

- [ ] **Step 1: Failing tests:** a wake starts only that profile; the idle stop stops one profile and keeps the others;
  at the cap a wake stops the profile idle the longest; with every profile in use a wake answers task 1's refusal text;
  a profile's crash ends only its own model's sessions and the next wake starts it again; the link of profile A admits
  only A's Chrome (by pid, start time and `--user-data-dir`); the endpoint's `modelOf` gives each scope its profile's
  model and no other; a scope of a profile opens a public host and gets the repo text of layer 1 for `localhost`, an
  IP literal and a name of the box.
- [ ] **Step 2: Implement** `part.ts` and `registry.ts`; generalize `endpoint.ts`'s blanket model to the map (the
  blanket scope keeps its own entry for the shared profile only). Each profile's model takes its own input lock (its own
  display, pointer and clipboard), not the main model's `stageLock`. Each profile model's allowlist line gives each of
  its local scopes `"*"` (C4's rule, layer 1 with the class and the repo text of C11, the access; no allow prompt), and
  the profile `jobs` its kinds' lists.
- [ ] **Step 3: Run** the two test files and `node --test test/service-blanket*.test.ts test/endpoint-scope.test.ts`;
  expected: pass.
- [ ] **Step 4: Commit.**

### Task 4: The wiring in the service: the switch, the routing, status and events

**Files:**
- Modify: `src/service/service.ts` (the door's routing :779-799, :1036-1040; `mcpWake` :811 and `mcp.open` :964-977;
  the start and stop :1018, :1148, :1160; the use signal :696-708; `Stage1a.status` :339), `src/service/stage1c.ts`
  (`pushOnce` :299 per profile, in the shape of C4's change for repo profiles: `lists` `{}`, `default` `null`,
  `operator` `"*"`, each scope `"*"`, `exclude`; `setSessions` :186: the profile of each row; a remote item refused; a
  scope's move between profiles; the list guard off in repo mode: no prompt, no dismissal, no blocked report, the
  list copy `{"allow":["*"]}`, no start that needs a site; an item's `"blanket": true` read as no field),
  `src/service/control.ts` (`config`'s `max_profiles` and `seed_hosts`; the hello feature)
- Test: `test/service-profiles.test.ts` (with the `svc` and `shimOn` helpers of `test/service-blanket-door.test.ts`)

**Interfaces:**
- Consumes: task 3's `Profiles`, `ProfilePart`; task 1's texts.
- Adds to task 3's parts: the setters of a row's `seed`, `receiver_off` and `cookie_loss`, the rows of the profiles
  that have a folder but no part yet, and the events `chrome`, `receiver_off` and `blocked` of a profile.
- Produces: `profileOfScope(scope: string): string | null` in `stage1c.ts` (the key, `null` for `unread-repo` or an
  unknown scope); `seedHostsOf(key: string): string[]` (the entry of the last `config`'s `seed_hosts`, `[]` with none).

- [ ] **Step 1: Failing tests:** with `max_profiles` in `config`, two repos' scopes reach two fake Chromes and never
  each other (an upgrade, an MCP ticket, a forged scope name); without it the shared profile works as today (the
  existing service tests stay green); an `unread-repo` scope starts no Chrome; a scope moved from `no-repo` to its repo
  has its old tabs closed; a remote item is refused while repo profiles run; `status` has `profiles` and the top-level
  per-Chrome keys are `null`; each event carries `profile`; the hello lists `repo_profiles`; a PageFetch of a scope
  starts and uses only its scope's profile; the daemon's `stop`, `enabled: false` and the switch off stop every
  profile's Chrome and keep the folders; a scope of a profile with an empty list file starts and opens a public host
  with no prompt; `status`'s `prompts` is `[]`; a profile whose receiver's hello has no `repo_scopes` answers the
  too-old 503; an item with `"blanket": true` uses its repo's profile and starts no blanket Chrome; `seed_hosts` by
  C12's rule (the vectors' `repoProfiles.seedHosts`).
- [ ] **Step 2: Implement** the wiring.
- [ ] **Step 3: Run** `test/service-profiles.test.ts`, the contract tests and `test/service-*.test.ts`; expected: pass.
- [ ] **Step 4: Commit.**

### Task 5: The seed, the send to several profiles, the grant, and the sign-in act's move

**Files:**
- Create: `src/service/profiles/seed.ts`
- Modify: `src/service/stage1c.ts` (`importSignIn` :539, `moveSignIn` :601), `src/service/signin*/act.ts` (the move's
  target, :606; check 2 with the grant), `src/service/signins/store.ts` (the seal of `repos` by the grant; the field
  fix's grant check; the agent's seal with the list `"*"`), the type_secret and `AgentBrowser.signIns` checks,
  `src/service/control.ts` (`import`'s `profiles` and its per-profile answer; `send_profiles` by the grants;
  `shared_profile_remove`)
- Test: `test/profiles-seed.test.ts`, `test/service-profiles-import.test.ts`, one real-Chromium test (local fixture
  hosts): a cookie set in profile A is not readable in profile B

**Interfaces:**
- Consumes: task 3's `Profiles`, task 4's `profileOfScope`.
- Consumes: task 4's `seedHostsOf`.
- Produces: `seedProfile(key: string, hosts: string[]): Promise<{ state: "none" | "done" | "failed"; hosts: string[] }>`
  (at a profile's first start, with `seedHostsOf(key)`: `none` with no host; else the shared profile's Chrome runs for
  the copy only; the cookies that Chrome would send to the named hosts or a host under one, read through a tab session
  of the shared profile's model, written through the new profile's receiver `import`); `sendReceivers(domain: string):
  string[]` (the grant's receivers of `send_profiles`); `granted(record, key: string): boolean` (the key in the
  record's sealed `repos`).

- [ ] **Step 1: Failing tests:** the seed moves only the cookies of the `seed_hosts` entry's hosts and records them in
  `seed`; a profile with no entry gets `none`; a failed copy leaves the profile empty with `seed.state` `failed`; an
  `import` with `profiles` reaches only those profiles; with no `profiles` it reaches `send_profiles`'s profiles (the
  vectors' `repoProfiles.imports` and `sendProfiles`); each receiver takes all the payload's cookies; at the cap with
  every profile in use a stopped profile's import fails with a plain line and the others go; the grant: the seals of
  each op in each mode, a use with and without the key, a record file with a changed `repos` that does not open, an
  agent's seal of a public host with no list; the sign-in act's cookies go to the caller's repo profile;
  `shared_profile_remove` (its two refusals, `{}`, a later seed's `none`, and the way back to a fresh shared profile);
  the real-Chromium isolation test.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** the new tests and `test/service-signin.test.ts test/service-cookie-guard.test.ts`; expected: pass.
- [ ] **Step 4: Commit.**

### Task 6: The jobs profile

**Files:**
- Modify: `src/service/service.ts` (`JobsPart.browser` :934, `stopForHistory` :921, `historyHeld` :917,
  `UnitDeps.noHistory` :737), `src/service/jobs/tabs.ts` (`serviceJobPages` :68: the jobs profile's model),
  `src/service/jobs/engine.ts` (O25 :308-345)
- Test: `test/service-jobs.test.ts` (new cases), `test/job-profile-pdf.test.ts` (the end-to-end through the jobs
  profile's model)

**Interfaces:**
- Consumes: task 3's `Profiles.of("jobs")`.

- [ ] **Step 1: Failing tests:** with repo profiles, a job's tab opens in the `jobs` profile and never in an agent's
  profile; the history pref is written only in the jobs profile; `browser_restart` concerns only the jobs Chrome (no
  agent tab can hold it); the jobs profile's `set_scopes` keeps each job's scope with its kind's list; its copy takes
  the hosts of `seed_hosts`'s entry `jobs`; without repo profiles the jobs run as today.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run** the jobs tests and the contract tests; expected: pass.
- [ ] **Step 4: Commit.**

### After task 6

The full suite once with both locks; a whole-branch review; the PR, the merge, and a mail to the daemon lead with the
merge commit (its pane, config key and memory guard ship with the pin that brings it). Parts 2 (the Mac), 3 (the
travel) and 4 (fewer rules) get their own design passes.
