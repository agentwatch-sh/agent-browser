# Per-repo browser profiles, then their travel to another box

Status: approved by the operator (2026-12-04) after the daemon lead's review. Part 1 is planned and built first.

## 1. The answer in short

Each repo gets its own agent browser: a separate instance of the same Chrome binary, with a profile folder of its own,
started at the first use of a session of that repo and closed when it is idle. No cookie, site storage, history or
download of one repo reaches another repo's sessions. Later, for remote use, a repo's browser state travels to another
box (a Mac), runs there in that box's own Chrome, and travels back at the session's end; that box then gives only its
device and its address.

The build reuses the pattern of the blanket profile (`2026-11-25-blanket-profile-design.md`): a second Chrome with its
own folder, native link, receiver and relay model. This design makes that pattern general: one such Chrome per repo.

## 2. The ask, the choices, and why

The operator's words (2026-12-04, on the project board, confirmed):

- "the browser sitelist applies to the repo where i did the configuration. so if i configure a repo ... with
  agentbrowser settings, those settings carry over to agentbrowser use on another machine. same thing with stored
  passwords, etc. it all gets carried over."
- "remote agentbrowser use gets its own profile. it uses the profile from the originating repo, not the profile on the
  local machine. so granting agentbrowser use on a remote machine does NOT give the agent access to different
  cookies/auth on that machine. the only thing that changes is that it uses the other device/ip to browse the web."
- "the actual chrome binary on the studio is used. so sites see a mac browser, not a linux machine. we need to make the
  chrome profile of the repo 'travel' to the mac so it can be used there then 'travel back' after the session ends."
- "i think potentially each repo should get its own independent chrome profile if such a thing is possible, so there is
  no shared state between agentbrowser sessions. if we give each repo an independent profile we could eliminate a lot
  of the permissions issues that are built to ensure agents don't conflict with one another."
- On the order: per-repo profiles on every box first, then the travel (the operator's choice).
- On the build: "we can do one chrome per repo, but we need to have the browser close on inactivity. we can't leave
  millions of copies of chrome open all the time."

Why: an agent on the Linux server got a reCAPTCHA wall on a shopping site from the server's data-center address; the
Macs' home addresses pass. The deeper aim: no shared browser state between repos.

### Approaches considered

| Approach | What it is | Trade-off | Chosen |
| --- | --- | --- | --- |
| One Chrome per repo | A separate Chrome instance per repo, each with its own profile folder, receiver, native link and relay model (the blanket pattern, generalized) | Proven code; full isolation (one debugger link sees one repo); about 0.5 GB of memory per running repo; a Chrome start (a few seconds) at a repo's first use after an idle stop | Yes (operator, 2026-12-04) |
| One Chrome with a Chrome profile per repo | One Chrome process with one profile per repo inside it | Less memory; but one debugger link sees every repo's tabs (weaker isolation, the daemon lead's point), the routing between profiles inside one Chrome is new, and one crash stops every repo | No |
| A browser context per repo in one Chrome | `Target.createBrowserContext` per repo, its state saved as files | The receiver does not run in such contexts, and site storage does not persist | Dropped |

For remote use, a network exit through the Mac (the Linux Chrome's traffic leaving through the Mac's connection) was
also weighed and not chosen: the operator wants the Mac's own Chrome, so sites see a Mac browser.

## 3. Words

- **Repo profile.** The profile folder and the Chrome instance of one repo on one box.
- **Repo key.** The repo's name as the service lowercases it (`owner/repo`), as the lists already use it. A session's
  repo comes from agentwatch: the session's credential maps to its checkout and the checkout to its repo; a worktree
  maps to its main repo. An agent never names its repo in a request.
- **No-repo profile.** The profile of the sessions with no repo (the list `no-repo` today).
- **Jobs profile.** The profile of the triggered jobs (C13): one per box, for all kinds.
- **The shared profile.** Today's one agent profile (`<state>/profile`), used by every local scope.

## 4. Part 1: per-repo profiles on the Linux server

### 4.1 Goals, non-goals, anti-goals

- Goals: each repo's sessions use only their repo's profile; no repo sees another repo's cookies, storage, tabs,
  downloads or history; a profile's Chrome starts on demand and stops when idle; the box never runs more than a cap of
  Chromes; today's sign-ins (the operator's sends) keep working after the switch.
- Non-goals: the travel (part 3); the Mac (part 2); a change of the stored sign-ins' store (it stays one per box); a
  change of the receiver or of C4 beyond what the blanket pattern already has.
- Anti-goals: a profile that a session of another repo can reach by any path (a scope name, a ticket, an MCP path, a
  remote item); a Chrome that stays up with no use; a lost sign-in at the switch with no word to the operator.

### 4.2 The profile and its Chrome

- **The folder.** `<state>/profiles/<key>/` (mode 0700), where `<key>` is the repo's list name (agentwatch's list
  name rule, one encoding for lists and profiles), `no-repo` or `jobs`. Unlike the blanket folder, a repo profile
  persists across stops and service starts: it holds the repo's sign-ins.
- **The display (this repository's lead's call).** On Linux each running profile gets an Xvfb display of its own,
  started with its Chrome and stopped after it. So each profile has its own X pointer and clipboard: the input stage
  keeps its person-shaped pointer moves in every profile (the blanket pattern turned pointer paths off for its second
  Chrome on the one display; that limit goes), and one repo's input never lands in another repo's window. agentwatch's
  live view and recording name the profile's display.
- **The Chrome.** The same Google Chrome binary as today, on its profile's display, with the main
  Chrome's arguments and refused switches, its own `--user-data-dir`, and the Preferences that the service writes
  today before each start (the downloads folder, no password saving, no leak check, no autofill, the receiver's access
  to local files; for the jobs profile also history saving off, C13's O25).
- **The receiver.** The external extensions file installs the receiver in every profile of the binary, as for the
  blanket profile. No receiver change.
- **The link.** Per profile, as the blanket's second link: a native host manifest with the same host name in the
  profile's `NativeMessagingHosts/`, a wrapper `<state>/agent-browser-host-<key>`, and a socket `link-<key>.sock`
  (mode 0600). The link admits only a shim whose parent is that profile's Chrome by pid, start time and
  `--user-data-dir`: the service learns a link's profile from kernel facts, never from the receiver.
- **The model.** Per profile, one relay model with its own bridge, carrier, tab map and readiness, as the blanket model.
  The input stage's lock is per profile (one display each).
- **The process.** The service holds each profile's Chrome by pid and start time, adopts none at its start (it stops
  each Chrome on a profile folder, by `--user-data-dir`), and no supervisor restarts one after a crash: the next use
  starts it.

### 4.3 Routing

- The door routes each local scope's upgrade (`/devtools/browser/<scope>`) and its MCP ticket connection to the model
  of the scope's repo profile. The scope's `set_scopes` goes only on that profile's link and names only that profile's
  scopes, with the repo's list. A scope never reaches another profile's model.
- Two sessions of one repo share that repo's profile; within it, today's per-scope rules stay (tab ownership, the
  sweep, the lists, the prompts, the recording lease).
- The blanket scope keeps its own cookie-free Chrome (unchanged).
- A scope whose repo cannot be read yet (the list `unread-repo`) uses no profile and starts no Chrome: it fails closed
  as it does today with its empty list, and it never falls into the no-repo profile meanwhile.
- A scope that changes profile: when agentwatch moves a scope from `no-repo` to its repo (a folder that becomes a repo
  after the session's start), the scope's tabs in the old profile close, and its next use starts in the new one.
- A remote item of stage 5 is out of this part; until part 3 it is refused (O3, agreed).

### 4.4 Start on demand, idle stop, the cap

- **Start.** A use of a scope (C12's start at a use) starts its repo profile's Chrome when it does not run: Xvfb when it
  is down; the manifest, the wrapper and the Preferences; the Chrome; the receiver's hello on the profile's link (at
  most 30 s); the `set_scopes`; then the scope is ready. Other profiles are not touched.
- **Idle stop.** Each profile's Chrome stops by use on its own, after `idle_stop_minutes` with no use of its scopes (the
  operator's rule: close on inactivity). The folder stays.
- **The cap.** At most `max_profiles` Chromes run at once on a box (a new `browser.*` key of agentwatch's config; the
  default 6 on Linux). A start at the cap first stops the profile that has been idle the longest; when every running
  profile has a use, the start is refused with a plain text (`The agent browser runs the most repos that it may now;
  try again when another repo's browser is idle.`) and a 503 with `Retry-After`.
- **The daemon's stop, `enabled: false`, the switch off, the uninstall:** stop every profile's Chrome; the folders stay
  (the uninstall's own rules decide the folders).

### 4.5 The switch from the shared profile (the seed)

- At a repo profile's first start (its folder is new), the service seeds it from the shared profile: the cookies of the
  hosts on that repo's list (each entry with its subdomains). this repository's lead's call on the means: the service
  reads them over its own CDP connection to the shared profile's Chrome (`Storage.getCookies`; the receiver has no
  export op and keeps none, C4) and writes them into the new profile through that profile's receiver `import` (C4), so
  no receiver change. Site storage (`localStorage`, IndexedDB) is not seeded: a site that keeps its sign-in there needs
  the operator's send again, and `status` names the seeded hosts. The service makes the copy itself, as the box's user;
  the daemon and the root gateway never read a profile. The shared profile's Chrome runs for the copy only.
- The no-repo profile gets the hosts of the `no-repo` list; the jobs profile the hosts of the kinds' sites
  (`linkedin.com`).
- After the switch the shared profile stays on disk, unused, as a backup; the operator removes it in the Browser pane
  (agentwatch's part). A copy that fails leaves the new profile empty and says so in `status`, with the hosts.

### 4.6 The operator's send of a site's sign-in

- The send (C2 to `import`) goes to each repo profile whose list holds the site, and to the jobs profile when a kind's
  sites hold it. The Browser pane shows those receiving profiles before the send, and the operator can untick one
  (agentwatch's part). The service imports into each named profile; a profile whose Chrome does not run starts for
  the import and stops again after it. When that start would pass the cap and every running profile has a use, that
  profile's import fails with a plain line (the send does not wait), and the pane shows a result per profile.

### 4.7 What else changes

- **Stored sign-ins** (C12, the store) stay one per box; a record's use stays decided by the scope's list. type_secret
  types into the scope's tab, which is in its repo's profile. The sign-in act types in an incognito window of its own
  and then moves the cookies into the profile (C11, the act's move: `act_cookies`, then a C12 `import`); that move now
  goes to the profile of the caller's repo (today: the shared profile).
- **Triggered jobs** (C13) run in the jobs profile. The history pref applies to the jobs profile only, and the
  history restart (`browser_restart`) concerns only the jobs Chrome, which no agent uses.
- **Status and events (this repository's lead's call; the daemon lead decides the agentwatch side, O2).** The box-level
  `state` stays the service's (`ready` while the service serves; `failed closed` only for a box-level cause). The
  per-Chrome keys (`chrome_pid`, `last_stop`, `receiver_off`, `cookie_loss`) move into a `profiles` list: each profile's
  key, state (`stopped`, `starting`, `ready`, `failed`), Chrome pid, its scopes, its last use, its last stop and the
  seed's result. The events `ready`, `stopped`, `chrome` and `receiver_off` carry the profile's key, and the daemon's
  memory guard follows each profile's pid. A fail-closed stop of one profile stops only that profile. `operator_text`
  names a refusal at the cap. An agent's `status` stays narrowed to its own scope (C12's scope view): it shows only its
  own repo's profile row, never another repo's key, scopes or last use; only the operator's view gets the whole list.
- **The switch (this repository's lead's call).** The service switches to repo profiles at the release that brings them,
  for a daemon whose requests carry the new feature (`repo_profiles`); an older daemon keeps the shared profile. No way
  back: after the switch the shared profile stays on disk as a backup that the operator can restore by hand, and
  sign-ins made in repo profiles do not go back to it. A rollback to an older agentwatch (no `repo_profiles`) with
  this service goes back to the shared profile, without the sign-ins made in repo profiles.
- **PageFetch, the card payment, downloads, the MCP output folders**: per scope as today, in the scope's profile.

### 4.8 Contracts

- C11: the routing by repo profile, the cap's refusal, the scopes of one repo sharing a profile.
- C12: a feature name `repo_profiles` in the service's hello (agentwatch sends the new key and shows the new status
  only to a service that has it); `max_profiles`; the `profiles` status; the seed; the send's receiving profiles; the
  jobs profile.
- C13: the jobs profile; O25's history pref applies there only.
- C4 and C10: no change (the blanket pattern's per-link `set_scopes` already exists).
- The daemon lead's OK on each text before its merge.

### 4.9 Tests

- An agent's status shows only its own repo's profile row; the operator's view shows every profile.
- An `unread-repo` scope starts no Chrome; a scope moved from `no-repo` to its repo loses its old tabs.
- Two repos' scopes in two profiles: a cookie set in one is not readable in the other (a real Chromium, local fixture
  hosts); a scope of repo A never reaches repo B's model by its upgrade, its MCP ticket or a forged scope name.
- Start on demand, idle stop per profile, the cap (the longest-idle profile stops; all busy: the refusal).
- The seed: only the list's hosts move; a failed copy shows in `status`.
- The send to several profiles; an untick.
- The jobs profile with history off; the agent profiles with the operator's history setting.

## 5. Part 2: the Mac

The Mac runs the agent browser on the operator's screen, not on Xvfb. Each repo's Chrome is one more instance of the
same app on that screen. To settle in part 2's own design: the give-back watcher (`src/watchback.ts`) watches one agent
pid today and must watch every profile's Chrome; the one-window rule (one window per page, never the operator's
focus) per instance; the Dock shows one icon per running instance; the cap's default on a Mac (lower than Linux).

## 6. Part 3: the travel (remote use from another box)

The operator's choice: the other box's own Chrome runs the session, with the originating repo's state, so sites see
that box's device and address and nothing of that box's own state.

- **What travels:** the repo profile's cookies and site storage (an export through CDP and the receiver, the C2 form,
  not a folder copy: Chrome encrypts cookies with a key of each OS), the repo's list (as the remote item already
  carries a list), and, per session, the stored sign-ins that the session may use, sealed for the other box's service.
- **The daemon lead's needs** (agreed, to design in detail then): (1) size: a chunked, resumable transfer over the link,
  or a hard cap with a plain refusal, with the expected size named; (2) secrets: sealed end to end for the receiving
  user, never in a log, a board item or an argument; the other box deletes its copy and its profile folder at the
  session's end; (3) one place at a time with a lease and a deadline: while a profile is away, that repo's local
  sessions wait; at the deadline the origin takes the profile back as it left (the other box's changes are lost) only
  by the operator's act or after the deadline, never silently twice; (4) the grant per repo: the travel goes only to a
  box with the operator's grant for that repo, and the other box's Chrome for a travelled profile is a fresh folder per
  session that never sees another repo's data.
- **Back:** at the session's end the other box exports the profile's state, sends it back sealed, and deletes its
  folder; the origin imports it into the repo profile.
- Stage 5 (live today: a remote session in the serving box's own profile) does not match this; it stays unused (no
  grant) until part 3 replaces its profile and list with the travelled ones.

## 7. Part 4: fewer rules

With one profile per repo, rules that keep repos apart inside one Chrome may go: candidates are the cross-repo parts
of the tab ownership, the list copies per scope, and some of the sweep. Rules between two sessions of one repo stay.
Each removal is its own change, with its own review, after part 1 runs.

## 8. Threats

- A session that reaches another repo's profile: the routing decides by the repo that agentwatch maps from the
  session's credential, and each link admits only its own Chrome by kernel facts.
- A seed that copies too much: only the hosts of the repo's list.
- Memory and CPU from many Chromes: the idle stop and the cap.
- A crash of one profile's Chrome: only that repo's sessions see it; the next use starts it again.
- A residual: the no-repo profile is shared by every session with no repo (managers, cron jobs, shells in the home
  folder, repos with no GitHub remote), as the `no-repo` list is shared today.

## 9. Open points

- O1 (this repository's lead's call, the operator may change it): the cap's default is 6 on Linux; the Mac's in part 2.
- O2 (the daemon lead, answered): the config key `browser.max_profiles` (an int; default 6 on Linux); the Browser pane
  gets a Profiles table (repo label, state, scopes, last use, the seed's result and hosts), the send's receiving
  profiles with an untick, and "Remove the old shared profile" behind the password login and a confirm; the daemon's
  memory guard follows each profile's pid; the live view and the recording take the profile's display; the CLI shows
  the cap's refusal text as it comes, with no retry loop.
- O3 (decided with the daemon lead): until part 3 a remote item of another box is refused (no grant exists today,
  and the operator's rule says a remote session never uses the serving box's own state).
- O4 (the daemon lead, answered): a session's repo is the first GitHub remote of its launch folder, read once and kept
  for the session's life (it never follows a `cd`); a worktree shares its main checkout's remotes, so it gets the same
  repo; a moved checkout keeps its remote; a fork's checkout gets the fork's repo (its own profile).
- O5 (the operator, answered): "its a 'light' isolation done by our tooling. our tooling can see the tmux session /
  env variables so it knows where to route all the commands." So the design isolates the browser path: each command of
  a session goes to its repo's profile by the session that agentwatch knows. Isolation against an agent's own shell
  (an OS user or a sandbox per repo) is not a goal; an agent's shell can still read another repo's profile files.

## 10. The build split (proposal)

1. The service: repo profiles, the links and models, the routing, start on demand, idle stop, the cap, status (Linux).
2. The seed and the send to several profiles; the jobs profile.
3. The contract texts (C11, C12, C13) with the daemon lead's OK; agentwatch's pane and config key (the daemon lead).
4. Part 2 (the Mac), part 3 (the travel) and part 4 (fewer rules), each with its own design pass.
