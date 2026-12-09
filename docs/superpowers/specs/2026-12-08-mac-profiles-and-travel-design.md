# Per-repo profiles, parts 2 and 3: more agent Chromes on a Mac, and the travel to another box

Status: reviewed by this repository's lead and by the daemon lead (one review, one fix round, one re-check;
2026-12-08). Approved by the operator on 2026-12-08, with the answers of 10.1. No code yet. It continues
`2026-12-04-per-repo-profiles-design.md` ("the approved design"), whose sketches of sections 5 and 6 it replaces. The
operator chose one design for both parts (2026-12-07), so that remote agent browsers come soonest. The facts come from
agent-browser main `60799fc0`, chrome-extension main `c2eb13b` and agentwatch's texts of stage 5 and of its start
gates (read only). A mark (A) names an assumed fact, which a Mac measurement of section 12 checks.

## 1. The answer in short

1. **Part 2, the Mac.** Each repo's sessions on a Mac get an agent Chrome of their own, as on the Linux server: one more
   `open -n -g` instance of the operator's Google Chrome app on `<state>/profiles/<key>/profile`, with its own link,
   model and address proxy, started at a use and stopped when idle. Each new profile gets the receiver from a copy of
   two preference files of one **agent template**, which holds the operator's one Load unpacked (the blanket pattern on
   the Mac). One give-back watcher watches every agent Chrome of the service. The operator turns repo mode on for both
   Macs, with a cap of 3 (Q2).
2. **Part 3, the travel.** A session on one box (the origin) uses a Mac's agent browser through stage 5's remote MCP
   path. At its first call there, the origin exports the repo profile's state (cookies, site storage and, with the
   operator's yes, the granted stored sign-ins), seals it for the Mac's service and sends it in parts over the
   daemons' link. The Mac imports it into a fresh folder and runs its own Chrome on it. At the end the state goes back
   the same way, the origin imports it, and the Mac deletes the folder. A lease, counted as a duration on each box's
   own clock, keeps the state in one place at a time.
3. **Stage 5's own-profile path goes.** A remote session never runs in the serving box's own profile.

## 2. The ask and why

The operator's words (2026-12-04, on the project board, confirmed; the approved design, section 2):

- "remote agentbrowser use gets its own profile. it uses the profile from the originating repo, not the profile on the
  local machine. so granting agentbrowser use on a remote machine does NOT give the agent access to different
  cookies/auth on that machine. the only thing that changes is that it uses the other device/ip to browse the web."
- "the actual chrome binary on the studio is used. so sites see a mac browser, not a linux machine. we need to make the
  chrome profile of the repo 'travel' to the mac so it can be used there then 'travel back' after the session ends."
- "... same thing with stored passwords, etc. it all gets carried over." (The approved design's 11.2 replaced its site
  rule with the grant for each repo; the operator's answer to Q1: the stored sign-ins travel.)
- "we can do one chrome per repo, but we need to have the browser close on inactivity. we can't leave millions of
  copies of chrome open all the time."
- The change of 2026-12-04 (the approved design, section 11): "On means any site; the site lists go. With access on,
  the agent opens any site in its repo's own Chrome profile. ... Stored passwords stay per repo, site by site."

Why: an agent on the Linux server got a reCAPTCHA wall on a shopping site from the server's data-center address; the
Macs' home addresses pass. The order is the operator's: per-repo profiles on every box first (part 2), then the travel.

## 3. Goals, non-goals, anti-goals

- **Goals.** G1: on a Mac each repo's sessions use only their repo's Chrome, with part 1's rules (the start at a use,
  the idle stop, the cap, the seed, the send, the grant). G2: a session of another box browses from a Mac's device and
  address with its repo's own state, and that state comes back. G3: the Mac Studio does this unattended; the operator
  acts once for each Mac (the template's set-up). G4: each loss of state reaches the operator.
- **Non-goals.** A merge of one repo's two profiles on two boxes (each box keeps its own profile of a repo; a travel
  carries the origin's). Linux as a serving box. Isolation against an agent's own shell (the approved design's O5: one
  user). PageFetch and file arguments for a travelled session (they stay refused, as in stage 5). A travelled session pays by the card-through-travel design (`2026-12-09-card-pay-through-travel-design.md`): the card goes to the serving box for one approved payment only, never in a bundle. The
  travel of history, downloads, site settings, Cache Storage, sessionStorage and partitioned third-party storage.
- **Anti-goals (a failure even when it works).** An agent Chrome that takes the operator's focus or keys on a Mac. A
  repo's cookies, storage or sign-ins left on the serving box after the travel's end or its deadline, or in that box's
  Time Machine backup or Spotlight index. The serving box's own state (its profiles, the operator's Chrome, its stored
  sign-ins, its home LAN) reaching a travelled session. The state live in two places at once past a stated bound, or a
  bundle imported twice. A loss of state with no word to the operator. A secret in a log, an argument, an event, a
  status, a board item or a plain file.

## 4. Words

The approved design's words stay. New words:

- **The origin**: the box of the session's checkout, whose repo profile holds the repo's state. **The serving box**: a
  Mac whose `browser.remote_serve` is on (the Mac Studio now, the MacBook later).
- **A travel**: one trip of a repo profile's state from its origin to a serving box and back. Its key is `t-` and 16
  hex digits, never a repo's list name (that holds a `.` or is `r-` and 16 hex digits).
- **The lease**: the origin's record that a repo profile is **away** (the travel's key, the serving box, its end).
  **Returning**: the lease's state from the serving box's `back_ready` until the import. **The bundle**: the sealed
  export of one direction of a travel. **The travel folder**: the serving box's fresh folder of one travel.
- **The travel key**: each service's long-term X25519 key, which only proves who sends (6.5). **A travel's own key**:
  an X25519 key that a receiving service makes for one bundle and keeps only in memory.
- **The agent template**: the blanket template, which now serves every agent Chrome of a Mac (5.1).

## 5. Part 2: the Mac

### 5.1 The receiver: the agent template

- **Facts.** Google Chrome on the Mac loads the receiver only through a person's Load unpacked (the blanket Mac design,
  13.3). A copy of a template's `Default/Preferences` and `Default/Secure Preferences` keeps the load on the same Mac
  (measured with Chrome 158, 13.11). The service's write of the incognito allow does not hold on the Mac (the stored
  sign-ins' Mac run, 2026-11-27).
- **One template for each Mac:** the blanket template, with its folders' names (`<state>/blanket-template/profile`,
  loaded from `<state>/agent-package-blanket/`). Its set-up (a set-up Chrome whose proxy passes no request, so the
  template holds no site data) gets one more switch: Details of the agent extension, then "Allow in Incognito". Repo
  profiles need it: the sign-in act and the service's own tab (the seed's clear, the export's cookie read) open
  incognito windows (seed.ts, `ownTabCommand`). The set-up check also reads the allow, so a template of today reads as
  not ready, and the operator sets it up once more.
- **The copy.** At a profile's first start (no folder yet), as the blanket copy: the two files, then the service's
  untracked keys (downloads, no password saving, no leak check, no autofill). After it Chrome rewrites the profile's
  own files, and the profile keeps them.
- **The re-seat.** When a start gets no hello in 30 s and the off read finds the receiver off, missing or loaded from
  another folder, the service stops that Chrome, copies the template's two files into the profile again, writes its
  keys and starts once more. The cookies, the site storage, the history and the receiver's storage are other files, so
  they stay; the site settings, zoom and site engagement go (stated in C12). When the new copy is off too,
  `blanket_template` becomes `none`, and the operator sets the template up again.
- **One unpacked folder for every copy.** The receiver's entry names its folder inside the MAC, so each copy loads the
  same folder, into which Chrome writes (`_metadata/generated_indexed_rulesets`). So a new pin waits until no Chrome
  that loads it runs, and `status` names it. M8 checks three Chromes that start at once on it (A).
- **The quiet start of a copy.** A new copy has no `Last Version`. The service takes the template's own `Last Version`
  (the set-up Chrome wrote it) in its place: a first start with the same version may go with no window (M9).

### 5.2 The start of each profile's Chrome

- **The start.** As the blanket Chrome on the Mac (C12; `mac-start.ts`): `open -n -g -a <app> --args
  --user-data-dir=<state>/profiles/<key>/profile`, the agent Chrome's flags, the proxy's four flags before the config's
  `chrome_args`, then `--no-startup-window` or `about:blank`; the find within 15 s, the check of the proxy flags, the
  hold by pid and start time, the stop. No Xvfb and no X pointer: each model keeps its own input lock, and every input
  goes to Chrome at once, as in the main model on the Mac.
- **The address proxy.** One for each profile's Chrome, with the Mac's peer check of that Chrome's own process tree
  (`macTreeTcpReader`). So no repo's Chrome reaches the Mac's home LAN or the box's own services (the approved design's
  O7 holds on the Mac; the blanket Mac design's limits stay: Cast discovery and the router's public address).
- **The quiet start in each instance.** C12's Mac rules hold for each profile on its own: the receiver's entry (with
  the template's folder), the version rule (5.1), and the watch's 15 s note (a Chrome that started with no window and
  had no receiver link in 15 s starts again with its window, and that profile's later starts open one until a receiver
  links there). Today `unit/part.ts` (`quietNoLink`) keeps this state once; each profile part gets its own.
- **The version restart.** A profile's Chrome stops for a newer version of the operator's Chrome by the blanket
  Chrome's rule, at a moment with no use, and its folder stays. `chromeVersions` already counts no Chrome on a profile
  inside the state folder as the operator's (`mac-chrome.ts`).

### 5.3 One give-back watcher for every agent Chrome

- **Today.** The service runs one osascript watcher for each agent Chrome: the unit's, and a second for the blanket
  Chrome (`blanket/chrome.ts`). Each watcher takes every front app that is not its own Chrome as the operator's app
  (`watchback.ts`, `step`). So with two agent Chromes, a watcher can give the front back to the other agent Chrome.
- **The decision (this repository's lead).** One watcher for the service. The script reads `give-back-agents.json` in
  the state folder each second, as it reads the hold files: the pid and start time of each agent Chrome that runs
  (repo profiles, `jobs`, the seed's copy Chrome, travel Chromes, the blanket Chrome, the shared profile's Chrome). A
  front app is an agent Chrome when its pid is in the set and it runs the app's bundle; such an app is never the app to
  give the front back to, and a click on any agent Chrome's window is the operator's (`own=click`). The service writes
  the file (atomic, mode 0600) at each start and stop of an agent Chrome, and it ends the watcher when the set is empty.

### 5.4 One window per page, the focus and the Dock

- C11's Mac rule holds in each instance: a page opens as a tab, and in a window with `focused: false` when the Chrome
  has no normal window (a quiet start). A window never takes the focus by a call; the watcher takes back a front that
  Chrome takes by itself.
- The Dock shows one Chrome icon for each running instance (A). No public call hides one instance's icon: the bundle's
  `LSUIElement` holds for every instance of the app. The cap bounds the icons, and the idle stop removes them.

### 5.5 The cap, the idle stop and memory

- The cap is the operator's. agentwatch keeps `browser.max_profiles` `null` by default (shared mode), and a whole
  number is the operator's switch into repo mode with that cap (Q2: the operator turns it on for both Macs, cap 3). One
  instance with one page takes about 0.4 to 0.8 GB on a Mac (A). On a serving box each travel's Chrome counts to the
  cap. The idle stop (`idle_stop_minutes`) is as on Linux.
- agentwatch's memory guard runs on Linux with systemd only, so on a Mac nothing follows a Chrome's pid: the cap and
  the idle stop are the bounds there.
- The Mac's `<state>/profiles/` gets the travel folder's Time Machine exclusion and `.metadata_never_index` (O12).

### 5.6 The operator's screen, the quiet times and the battery

- **The daemon's gates** (agentwatch's `start_gates.py`). The quiet gate reads only the clock: on NYSE days from 10:00Z
  to 11:00Z and from 20:30Z to 21:30Z, where `quiet_applies` says the windows apply: unless a power reading shows no
  battery (a failed reading, the time before the first one and a UPS keep them, so a Mac Studio on a UPS has them).
  The battery gate holds on battery at 25% or less. The gateway's rule for the remote path is apart: it opens again
  only at a change to AC power after 11:00Z or 21:30Z.
- **Today's means does not fit several Chromes.** The daemon sends `control: false` only while no Chrome runs, and it
  closes every agent connection; with several Chromes one running Chrome keeps the gate open for the others. So C12's
  `config` gets `starts_held` (the object of O18, 10.3): while it is not `null` the service starts no Chrome at a use
  (no profile's, no travel's), and running Chromes and their connections stay. The daemon sends it while either gate
  holds.
- On a MacBook each instance's windows are behind the front app (`-g`, `focused: false`).

### 5.7 The jobs profile on the Mac

- `jobs` is a profile as the others, from the template, with C13's rules: the history write into its `Preferences`
  (an untracked key, A: M10), the session files' rule, a share of the cap. It never travels; no grant names it.

### 5.8 The switch on the Mac (the seed) and what stays of the blanket Chrome

- The Mac's hello lists `repo_profiles` by the Linux rule (the pinned receiver has `repo_scopes`). The operator's
  whole number switches the Mac (Q2). While the template is not ready, the service holds only the starts: each
  profile's start fails with the template's sentence (5.9), and the mode never flips with the template's state.
- The seed is as on Linux, through the shared profile's Chrome, started for the copy only with the Mac's start and
  stopped after it; its incognito fetch window has the operator's allow of the shared profile. The shared profile stays
  as the backup, and "Remove the old shared profile" works as on Linux.
- In repo mode no session has a blanket scope (the approved design's O8), so the blanket Chrome does not run there. In
  shared mode it stays as built, with its copy from the agent template.

### 5.9 The op, the status and the texts

- The op `blanket_setup` and the status key `blanket_template` keep their names in this repository; they set up and
  report the agent template now. agentwatch sends neither today and reads neither: the set-up button, its status line
  and the operator's act at the Mac are new agentwatch work (N1), with the label that the daemon lead chooses.
- The set-up sentence of `operator_text` gains "then click Details of the agent extension and turn on 'Allow in
  Incognito'", and a set-up that ends without the allow fails with `the extension has no access in Incognito`. A start
  with no ready template fails with `this Mac's agent template is not set up; the Browser pane gives the steps`.

## 6. Part 3: the travel

### 6.1 Which box runs Chrome for which session

| The session runs on | Its MCP server | The Chrome that serves it | The state |
| --- | --- | --- | --- |
| the Linux server | `agent-browser` | the Linux server's Chrome of the repo | the repo profile there |
| the Linux server | `agent-browser-<mac>` | the Mac's Google Chrome app, one more instance | a travel folder with the Linux repo profile's state |
| the Mac Studio | `agent-browser` | the Mac Studio's Chrome of the repo (part 2) | the Mac Studio's own repo profile |
| a triggered job | the jobs path | the serving Mac's `jobs` Chrome | `jobs` (never travels) |

- **The server.** The calling box adds `agent-browser-<mac>` (stage 5's second server) only for a session whose repo
  has access on and the travel grant to that Mac (6.7). A launch by the triage guard and a read-only reviewer get none,
  as stage 5's D1 rules for its remote server. A second server for each session is this repository's lead's call (the
  operator may change it; section 7).
- **The first call.** A travel starts at the first call of that server, which waits for it at most 60 s. A full
  travel takes longer (64 MiB, and up to 64 origins' storage: some minutes, A). Then the call gets 503 with
  `Retry-After: 60`: `The agent browser is getting ready: this repo's browser state travels to this box now; try again
  in a minute.` The travel goes on, and each later call meanwhile gets the same 503 at once. The agent's `status` row
  says `travelling`, with the parts done and in all; a failed travel gives its own text at the next call. The skill
  text says: try again after a minute, never in a loop (N7).
- **A travel needs the repo's own Chrome free.** A travel starts only when the repo profile's Chrome on the origin has
  no use (C12's use: an agent's open client connection, a client message or a tool call that runs, a send). With a use,
  the call waits within its 60 s, then gets 503 `The agent browser of this repo is in use on its own box now; try again
  when that use ends.` With no use, the origin stops that Chrome as a stop by use, then the export runs. Open tabs do
  not travel: on the serving box the session opens its pages again.
- Two sessions of one repo that use one serving box share one travel and its folder, as two local sessions share one
  profile. A folder for each session would need two leases of one profile at once, which the one-place rule forbids.
  This changes the approved sketch's "a fresh folder per session" (its section 6): the operator chose it (Q3).
- A repo's state is on one serving box at a time: a session that calls another Mac meanwhile gets the away 503 (6.6).

### 6.2 What travels

- **Cookies:** every cookie of the profile's default context, httpOnly and partitioned ones too.
- **Site storage:** `localStorage` and IndexedDB of the travel's origins, at most 8 MiB for each origin (an origin over
  it travels its cookies only, and the status names it). Not Cache Storage (a site fills it again), not
  sessionStorage (it ends with its tab), not partitioned third-party storage. This repository's lead's call (the
  operator may change it).
- **The travel's origins:** a new record of each profile, `<state>/profiles/<key>/origins.json` (0600): the `http(s)`
  origins of the main frames that its tabs committed, newest first, at most 512, with no path and no query; a travel
  reads the 64 newest (first value: one tab each). An older profile gives the `https` origin of its cookies' hosts.
- **The stored sign-ins**, by the operator's yes (Q1): those whose grant (`repos`) holds the repo key, opened at
  the origin while its store is open at the travel's start; with the store locked the travel goes with none, and the
  status says so.
- **No list, and no setting.** The travelled scope's list is `"*"`, the blanket class with the serving box's own names
  in `exclude` (the approved design's 11.6 left this to part 3). The access is the origin's (a travel needs it on);
  each other setting is the serving box's own (`chrome_args`, the cap). The idle time is the smaller one (6.8).

### 6.3 The export and the import

- **Cookies out:** `Storage.getCookies` on a tab of the service's own, as the seed reads them today (`ownTabCommand`):
  every cookie, httpOnly included. No receiver change.
- **Storage out:** a new receiver op, `export_storage` (C4; the hello's feature `export_storage`). Today the receiver
  has no export op. For one origin it runs C6's restore page in reverse: a tab of the default context in a window with
  `focused: false`, `Fetch` fulfils the restore URL on the origin (no request reaches the site, and the service worker
  is bypassed), then `readPageState` (the sender's reader, `operator/read-page.js`, moved to `shared/`) with a byte
  limit, then the tab closes. It answers C2's `storage` of that origin, or `tooLarge`. The values go only in the
  answer, as an import's go only in its request.
- **In, on the serving box** (a fresh folder with no tab): first one C4 `import` for each origin with storage, with
  that origin's storage and the cookies of its domain (C6 removes the domain's cookies first); then
  `Storage.setCookies` of the whole cookie list on the service's own tab (A: CDP's twin of `getCookies`; M11), so every
  domain's cookies end as they left. No receiver change for the import.
- **Back, at the origin:** `Storage.clearCookies`, then the same two steps into the repo profile.
- **The Chrome of an export or an import** starts for it only when it does not run (no use, no event), as the seed's.

### 6.4 The size and the transfer

| Part | Expected size (A) | The rule |
| --- | --- | --- |
| Cookies | 0.1 to 2 MB; Chrome keeps at most 3,300 cookies of at most 4 KB each, so at most about 14 MB | always travels |
| localStorage | a few KB to a few MB for each origin; Chromium's quota is 10 MiB for each origin | within the origin's 8 MiB |
| IndexedDB | 0 for most sites; 10 MB to some GB for mail, chat and office apps | within the origin's 8 MiB |
| Stored sign-ins | under 1 KB each | travel with Q1's yes |
| A sign-in-heavy repo, in all | 1 to 10 MiB | within the cap |

- **The values (the daemon lead's).** Parts of 512 KiB, as agentwatch's mail parts, so one part in base64 JSON fits in
  1 MiB both ways. A cap of 64 MiB of plain export, under the link's 64 MiB frame. Build step 3 counts the real sizes
  first (counts only). Cookies alone over the cap (not expected) refuse the travel: `The agent browser did not move
  this repo's browser to <box>: its state is <n> MiB, more than the 64 MiB that a move takes.`
- **The carrier is new agentwatch work** (N4). Today's browser link routes take at most 64 KiB a body. agentwatch builds
  new signed routes, gateway to gateway through the tunnel (nothing rests in the cloud), that pull one part by its
  index, so a lost link resumes at the first missing part. Over C12 each daemon gets or puts the parts of its service.
- **The routes stay open while a travel is out**, also when the link no longer has `browser.use` (today's routes then
  answer `link_no_permission`), until the travel's way back or its end (6.7).
- **Additive** (the review's M1): new hello features on the daemon and the gateway, no bump of the link's
  `PROTO_VERSION`; a peer's 404 on a new route reads as `link_peer_too_old`, and the travel gets a plain refusal.

### 6.5 The seal and the keys

- **The travel key's place** is where agent-browser keeps its stored sign-ins' key today: agentwatch's token store,
  `tokens/agent-browser/` (0600 files in a 0700 folder), which only the daemon writes (C12, the stored sign-ins). The
  service makes the key pair at its first start and gives it to the daemon in an answer; the daemon writes
  `tokens/agent-browser/travel-key.json` and gives it back at each connect, as `sign_ins` gives `key.json`. A
  passphrase cannot wrap it (the Mac Studio runs unattended), so the daemon can read it (O17). So it only proves who
  sends: a reader of it cannot open a bundle (below). Its public half goes in the answer of the travel key's op and in
  `status` (the service's hello comes before the daemon gives the key back), and crosses the link in an
  additive field of the link's reports; each side pins the other's (6.7).
- **The seal of one bundle.** The receiving service makes a travel's own key for that bundle and keeps it only in its
  memory. Its public half goes to the sender in a key note: HPKE (RFC 9180) auth mode, DHKEM(X25519), HKDF-SHA256,
  from the receiver's travel key to the sender's pinned travel key. The sender then seals the bundle by HPKE auth mode
  from its travel key to that own key. The info binds the travel's key, the direction, both boxes and the repo key.
  Each part is AES-256-GCM under the context's exported key; its nonce comes from its index, and its index and the
  count are in its additional data. A part is sealed only once: a new seal makes a new context and so a new key.
  `signins/seal.ts` builds HPKE's base mode by hand today; the auth mode adds the sender's key, and its tests run
  against RFC 9180's test vectors. On a serving box with the payment act, the key note of the way out also holds the public half
  of a pay key (the card-through-travel design, 4.2).
- **So** a reader of a travel key file, or of a recording of the link, cannot open a bundle later. A reader of either
  box's travel key file who sits in the path at a travel's start can pose as the peer to that box (key-compromise
  impersonation, RFC 9180 9.1.1), and so can either box's daemon: the same bound as the pane's seal today.
- **The parts at rest.** On the serving box each incoming part stays in memory only and goes right after its import:
  nothing of the incoming bundle, so no sign-in, touches the Mac's disk. The origin keeps its outgoing parts (sealed,
  in the profile folder, 0600) only until the serving box confirms its import. The way back holds no sign-in: the Mac
  keeps its outgoing parts in the travel folder until the origin confirms (6.8), and the origin drops each incoming
  part after its import. Parts go only in C12 lines and on the link, never in an argument, a log, an event, a status or
  a board item; C12's rule of logs gains "a travel part".

### 6.6 One place at a time: the lease

- **The record.** The origin's service holds the lease in `<state>/profiles/<key>/travel.json` (0600). It is the truth;
  the daemon reads it from `status` at each connect.
- **Away.** While the lease holds, the profile's Chrome is stopped and starts for no use, and no seed runs. A local
  upgrade and a browser tool of that repo get 503
  `The agent browser of this repo is on another box now (<box>); it comes back by <HH:MM UTC>.` An operator's send to
  it gets `The sign-in for <domain> was not sent: this repo's browser is on another box now (<box>).`
- **Durations, not times** (the review's C2). Each box counts the lease on its own clock, so their offset (the link
  allows 300 s) does not count: 30 minutes, renewed every 5 (the daemon lead's values). The Mac renews only while a
  fresh status of its service lists the travel as live. It sends a renewal at its own time `s`; the origin gets it at
  its own time `r`, sets its end to `r + 30 min` and confirms; at the confirmation the Mac sets its end to `s + 30 min`.
  So the Mac's end always comes first.
- **The Mac's clock counts sleep.** The serving service reads macOS's `CLOCK_MONOTONIC` through libSystem (A: it counts
  sleep, and Node's own clock there does not). It checks its end at each use, at each tick and at wake (a jump against
  the uptime clock), not only by a timer. While a travel's Chrome runs, it holds `caffeinate -i -w <pid>` of that
  Chrome against idle sleep (A: M12). After a forced sleep (a MacBook's lid) past its end, it stops the Chrome before
  any use and deletes the folder.
- **The margins** (the review's I9). The Mac starts the way back at its end less 5 minutes at the latest. At
  `back_ready` (its Chrome stopped, its export done) the origin's lease goes to `returning` for up to 10 minutes on the
  origin's clock, also past the origin's end, while the parts come and the import runs; then the origin confirms.
- **A loss.** At the origin's end with no `back_ready`, or at the end of `returning` with no import, the origin ends the
  lease and uses the profile as it left: the Mac's changes are lost. An event, `operator_text`, the health line and a
  Web Push name the repo, the box and the time (M2). A later bundle of that lease is refused and never imported.
- **"Take the browser back"** (the review's C1; this repository's lead's call, the operator may change it): the origin
  sends `end`; the Mac stops its Chrome, runs the way back and confirms with `back_ready`; then the origin imports. With
  no answer, the origin waits until its own end (the Mac's last confirmed end, seen from the origin), and the pane says
  "comes back by HH:MM" in the operator's local time. The password web login or the API token may do it (no loss).
- **An early discard** ("Use the state from before the trip now") is a separate act. It loses the Mac's changes, and
  the Mac can run the old state until its end. So it needs a confirm that says both, only from the password web login,
  never from the API token.
- **The bound of two places.** Between the Mac's end and the origin's end neither box runs the state. Two places come
  only after an early discard (until the Mac's end), or while a forced-asleep Mac's Chrome runs in a dark wake past its
  end (until its next wake).

### 6.7 The grant per repo and its checks

- **Two consents, two pins.** The serving box keeps stage 5's consent: `browser.remote_serve` on, and `browser.use` to
  the calling box, which (the operator's act on the Mac's Links page) also pins the calling service's travel key. The
  origin gets a new grant for each repo, "may move to <box>": only the operator gives it, behind the password login,
  off by default, for a repo with access on; it pins the Mac service's key, and the pane shows its fingerprint.
- **The origin's checks before it exports** (the review's I2). The Mac's request names only the remote session
  `<box>/<session>`. The origin finds the repo in its own records: a live session of this box that holds a remote
  token for that Mac, the repo's access on, its grant to that Mac, and a match of the pinned key. Else it refuses with
  a plain text and exports nothing.
- **A changed key** (after a `--purge` or a reinstall) refuses each travel with `The agent browser of <box> has a new
  travel key; give the grant again.`, as the link's "key changed: create the link again". A new grant pins it.
- **A revoke** is a lowering act, so the API token may do it; it ends a live travel by the way back, and a revoke while
  the link is down keeps the lease until its end. A removal of the grant or the link, a key change and a switch-off of
  the serving box first run the way back of each travel out, or warn the operator of the loss.

### 6.8 The serving box: the folder, the Chrome, the sign-ins, the end

- **A serving box runs repo mode**, so its cap bounds the travel Chromes (in shared mode the cap is `null`). A Mac in
  shared mode refuses each travel: `The agent browser of <box> takes no travel: its repos have no own browsers.`
- **The folder** `<state>/travel.noindex/t-<16 hex>/` (0700): `profile`, `home`, `parts` (the way back only) and
  `lease.json` (the travel's key, the origin, the repo key, its own end); `travel.noindex` holds `.metadata_never_index`
  and a sticky Time Machine exclusion, as C13's job store.
- **Its Chrome** is a profile's Chrome of 5.2 on a template copy, never the Mac's own profiles. A remote item of
  `set_sessions` gets the field `travel` (the travel's key); its scope routes only to that travel's model.
- **The sign-ins** (with Q1's yes) stay in the service's memory only, never on disk, and are filled with zeros at the
  travel's end. The sign-in act and type_secret of a travelled scope use them, with the site rules (the record's origin
  and `send_to`), only while the Mac's protections hold (C12, the stored sign-ins on the Mac). An agent's seal of a
  travelled scope is refused: `Store new sign-ins from this repo's own box.`
- **The end** (O11) comes when no remote item names the travel and its Chrome had no use for the smaller
  `idle_stop_minutes` of the two boxes (the origin sends its own; the Mac's can be up to 1440); at the Mac's end less 5
  minutes; at `end` from the origin; at a revoke; and on a Mac where the quiet windows apply, at 09:55Z and 20:25Z on
  NYSE days at the latest, while the network is still there. Then the service stops the Chrome, exports (6.3), seals
  the bundle for the origin, sends `back_ready` and gives the parts. When the origin confirms the import, it deletes
  the folder; with no confirmation it deletes it 10 minutes after `back_ready` on its own clock.

### 6.9 The way back and the conflicts

- The origin imports the bundle (6.3) and ends the lease. No conflict comes from the origin: the profile was frozen
  (no Chrome, no send, no seed), so the import needs no merge. A limit: an origin whose storage stayed home (over its
  8 MiB) keeps its old storage beside its new cookies.
- An import that fails is tried again within the 10 minutes of `returning`, never twice for one bundle. A restart of a
  service loses its travel's own key (memory only). In `returning`, the restarted origin asks the Mac, which keeps the
  folder for those 10 minutes, for a new seal to its new own key. During the way out, the origin seals a new export of
  the frozen profile to the restarted Mac's new own key.

### 6.10 A crash, a lost link, a switch-off and the uninstall

- **The origin's service ends:** the lease file keeps the profile away; its next start counts a whole lease from that
  start, so the origin's end only moves later, never before the Mac's.
- **The serving service ends, or restarts for a deploy:** at its start it stops each Chrome on a travel folder (it
  adopts none), keeps each folder whose `lease.json` end is still ahead, and deletes each other one. A kept travel's
  next use starts its Chrome again; its sign-ins were in memory only, so its sign-in tools refuse until the next
  travel. The limit: while the serving service does not run, a folder can outlive its end, until the next start or
  the switch-off below.
- **A reboot of the serving Mac** (the daemon lead's re-check). `CLOCK_MONOTONIC` starts again at each boot, so an end
  stored before a reboot can look still ahead. So `lease.json` also stores the boot session id
  (`kern.bootsessionuuid`). After a reboot the end counts as passed: the service deletes the folder, and the loss is
  told (6.6, "A loss").
- **A refused renewal.** When the origin refuses a renewal because its lease ended, the Mac stops the travel's Chrome
  at once and deletes the folder, with no way back.
- **The link goes down:** the travel goes on to the Mac's end less 5 minutes. A link that comes back before it lets
  the way back run; else the serving box deletes the folder, and the origin takes the profile back at its own end.
- **The serving box's switch-off** (the review's I8). The operator's switch-off of a service that answers first runs
  the way back of each travel while the link is up, within a time limit (first value: 10 minutes, the daemon lead's).
  Then its `agent-browser service stop --all` stops the travel Chromes and deletes `travel.noindex` with no link
  followed, so no repo's cookies stay on the Mac through a long switch-off. A travel whose way back did not end in the
  limit is a told loss (6.6, "A loss").
- **The ends with no way back.** A crash loop, a hung service, a failed switch-on and an inert switch run the bootout
  and `stop --all` at once: each travel there is a told loss.
- **`browser.remote_serve: false`** reloads the job and runs no `stop --all`. It is its own end: the way back of each
  travel runs first, within the same time limit; else each travel is a told loss.
- **The uninstall** (M4) deletes `travel.noindex` at each uninstall, only after `stop --all` exits 0, never through a
  link.

### 6.11 The serving box's quiet start, focus and gates

- A travel's Chrome starts with no window when the template's `Last Version` matches (5.1); the one watcher (5.3)
  covers it. `starts_held` (5.6) holds a new travel's start, as each other start. The gateway's quiet rule closes the
  remote path in a window; the way back runs before it (6.8).

### 6.12 What changes of stage 5

- **The own-profile path goes.** Stage 5's remote scope runs in the serving box's own profile, which the operator's
  words (section 2) forbid. So from part 3's switch a remote item gets a browser only with `travel`, in both modes.
  Until then it stays refused in repo mode (the approved design's O3) and unused in shared mode (no grant is given).
- **The site lists of a grant go** (the review's question (d); this repository's lead's reading). The operator's
  answer of 2026-12-04 ("On means any site; the site lists go") covers them: in repo mode the per-box site list of the
  `browser.use` grant goes too, and a travelled scope has `"*"`.
- **Stage 5's rules that change** (the review's I7): D13 (a remote server only while the grant's list has a site)
  becomes "only for a repo with access on and the travel grant"; the "Other boxes" list editor goes in repo mode; the
  Links page's text and the remote server's skill lines (`references/mcp.md`: its list, "sign-ins only on this box")
  change; C12's `"remote":[]` while a cap is sent changes behind a pin gate on agentwatch's side.
- **What stays:** the carrier, the remote MCP path and its checks, no CDP, no path argument, the 16 MiB answer limit,
  the 16 remote MCP sessions, the gateway's checks. With Q1's yes, a travelled scope gets the sign-in tools
  (`browser_sign_in`, `browser_sign_ins`, `type_secret`) with its travelled sign-ins. On a serving box with the payment act, a travelled scope
  also gets `browser_pay` and `browser_pay_status` (the card-through-travel design).

## 7. Approaches for the big choices

| Choice | Options | Trade-off | Pick, and why | Who decides |
| --- | --- | --- | --- | --- |
| How the receiver gets into each Mac profile | (a) a copy of one template's two files; (b) the operator's Load unpacked in each profile; (c) a packed CRX or a policy | (b) needs the operator at the Mac for each new repo and each travel: no unattended Mac Studio. (c) Chrome turns it off, or it needs a managed Mac | (a): measured on Chrome 158, one act for each Mac | this repository's lead |
| The template: one or two | (a) the blanket template, with the incognito allow added, for every agent Chrome; (b) a second template for repo profiles | (a) gives the blanket Chrome an incognito allow that it does not use; (b) means two set-ups for the operator | (a): one sitting, one state to watch, no new op | this repository's lead |
| How the state is exported | (a) cookies by CDP on the service's own tab, storage by a new receiver op on a restore page; (b) all by the receiver (`cookies.getAll` and the storage op); (c) the profile's files | (b) moves the cookie read into the receiver for no gain: (a)'s read exists. (c): see the next row | (a): the cookie read exists, and the storage read reuses the sender's reader and C6's page | this repository's lead; the receiver op with the daemon lead's OK of C4 |
| A whole profile or the state | (a) the state (cookies, storage, sign-ins) into a fresh folder; (b) the profile's folder | (b) breaks: Chrome encrypts cookies with a key of each OS (Linux `basic`, the Mac's Keychain), the Linux and Mac Chromes run other versions, Secure Preferences' MACs name the machine, and caches make it big | (a); the approved design's section 6 already says "not a folder copy" | the operator (decided 2026-12-04) |
| The transfer channel | (a) new signed link routes that pull 512 KiB parts by index; (b) a route of the serving gateway that the origin's service calls; (c) a store in the cloud | (b) puts a second network client and token into the service; (c) puts state at rest outside both boxes | (a): gateway to gateway, resumable; the services only seal and cut | the daemon lead |
| Which sessions use the Mac | (a) a second server per session (stage 5's form); the repo's local browser waits while away; (b) a setting per repo: all its sessions browse from the Mac | (a) lets an agent use the Mac only where a site needs it, and its local calls wait meanwhile; (b) has no wait, but all of the repo's browsing goes through the Mac | (a): stage 5 built it, and the approved sketch says the local sessions wait | this repository's lead (the operator may change it) |
| The give-back watcher | (a) one watcher for a set of pids; (b) one watcher for each Chrome | (b) lets one watcher give the front to another agent Chrome (5.3) and runs N osascripts | (a) | this repository's lead |
| The lease's holder | (a) the origin's service (a file), the daemon drives it; (b) the daemon only | (b) loses the away state at a daemon restart, or needs a store of its own; the service must refuse local uses anyway | (a) | the daemon lead and this repository's lead |
| The seal | (a) HPKE auth mode: pinned travel keys prove the sender, each bundle goes to a key in memory only; (b) the daemons' mail keys; (c) the link's TLS only | (b) and (c) let a daemon or a log read the state; the link is signed, not sealed (agentwatch's D3); (a) without the own key would let a reader of the key file open a recording | (a) | this repository's lead; the pinning is the daemon lead's |
| The lease's clock | (a) a duration on each box's own clock, the Mac's counting sleep; (b) absolute times with a margin | (b) breaks on the link's allowed offset (300 s) and on sleep | (a) | the daemon lead (the review's C2) |

## 8. The split of work

- **agent-browser (this repository).** Part 2: sections 5.1 to 5.9. Part 3: `origins.json`, the travel key and the
  key notes, the export and the import, the seal and the parts, the lease and its clocks, the travel folder and its
  model, the remote item's `travel`, the travelled sign-ins, the ends and the crash rules, the status rows and texts.
- **chrome-extension (the receiver).** One new C4 op, `export_storage`, with the feature `export_storage`;
  `readPageState` moved from `operator/` to `shared/`; a release. No new bridge call (C10) and no change of `import`.
- **agentwatch (the daemon lead's needs).** N1: the template's set-up button, its status line and the operator's act at
  the Mac (new work; 5.9); `browser.max_profiles` stays `null` by default (Q2). N2: the per-repo grant with both pins
  and fingerprints, the key change and the revoke (6.7). N3: the lease's driving: the start, the renewal only while a
  fresh status lists the travel live, `end`, "Take the browser back", the early discard behind the password login and
  a confirm, the state over a daemon restart (6.6). N4: the new routes that pull 512 KiB parts by index, open while a
  travel is out, and the C12 ops (6.4). N5: the remote item's `travel`; the server only for a repo with access on and
  the travel grant, none for the triage guard and a read-only reviewer; stage 5's changes behind a pin gate (6.12). N6:
  `starts_held` from both gates (5.6); the switch-off's way back and delete, and the uninstall's delete (6.10); no
  memory guard on a Mac. N7: the operator's lines (M2): a health line for a loss, a changed key and a template that is
  not ready; an `agentwatch browser status` text that fails at once for an away repo (as `access_off`); "away on <box>
  until HH:MM" in the Repos table; a Web Push for each loss, in the gateway's own words; the skill text (the away 503,
  the travel's wait, the site lists, the sign-ins).
- **Contract texts that change.** C4 (chrome-extension): `export_storage`; the blanket template serves each agent
  Chrome of a Mac. C10: no change. C11: the repo profiles on the Mac (the input, one window per page in each instance,
  the watcher); the away 503 and the travel's wait; the remote MCP path of a travelled scope (its profile, its sign-in
  tools); the end of the own-profile path. C12: the repo profiles on the Mac; the template's incognito step;
  `starts_held`; the travel key's ops and its public half in their answer and in `status`; the travel ops and events;
  the lease in a profile's row; the remote item's `travel`; `stop --all`'s delete of `travel.noindex`; the log rule's
  "travel part". C13: the jobs profile on the Mac; a job never travels. Each text merges after the daemon lead's
  explicit OK.

## 9. Threats

| What | Can it happen? | Why not, or the bound |
| --- | --- | --- |
| The link, Cloudflare, a daemon or a log reads a bundle | Not by reading | Each bundle is sealed to a key in the receiving service's memory (6.5). Bound: a reader of either box's travel key file who sits in the path at a travel's start can pose as the peer to that box (key-compromise impersonation, RFC 9180 9.1.1), and so can either box's daemon; the same bound as the pane's seal today |
| A forged or replayed bundle is imported | No, while the travel key files stay with their user | HPKE auth mode with the pinned sender key; the info and each part's data bind the travel; one import for each live lease |
| The serving box's own cookies, sign-ins or LAN reach a travelled session | No (with limits) | A fresh folder from a template with no site data; the address proxy. Bound: the blanket Mac limits (Cast discovery, the router's public address) |
| A repo's state stays on the serving box | Bounded | Deleted at the end, at the Mac's end, at a start after it, and at a switch-off; no Spotlight, no Time Machine; sign-ins and incoming parts only in memory. Bound: while the serving service does not run, until its next start or the switch-off |
| The state runs in two places | Bounded | Each box counts its own duration, the Mac's end first, the Mac's clock counts sleep, and a late bundle is refused. Bound: after an early discard until the Mac's end; a forced-asleep Mac in a dark wake until its next wake |
| A silent loss | No | Each loss sends an event, `operator_text`, a health line and a Web Push. Bound: a loss that a service finds at its start is told then |
| An agent on the serving box reads a travel folder | Yes (stated) | One user on the box (O5); the same holds for repo profiles today |
| An agent Chrome takes the operator's focus | Bounded | `-g`, `focused: false`, the quiet start, one watcher. Bound: Chrome can take the front for the watcher's 25 ms poll |
| A Chrome update turns the receiver off in a profile | Mended | The re-seat; a template that is off asks the operator for one set-up |

## 10. The operator's questions, the decisions and the open points

### 10.1 The operator's answers (2026-12-08, on the project board, confirmed)

- **Q1. Do stored sign-ins travel?** Answer: "Yes, sealed and in memory only" (the recommendation). They travel as
  the operator's words of 2026-12-04 say ("same thing with stored passwords, etc. it all gets carried over"): sealed,
  in the serving service's memory only, with the sign-in tools on the remote path. Stage 5's texts "sign-ins only on
  this box" change (6.12).
- **Q2. On which Mac does repo mode go on, with which cap?** Answer: "Both Macs, limit 3" (the recommendation was the
  Mac Studio first). agentwatch keeps `max_profiles` `null` by default, and the operator sets 3 on the Mac Studio and
  on the MacBook. Each Mac needs its own template set-up (the one Load unpacked, 5.9) before its profiles start; until
  then the service holds only the starts and never flips the mode. The MacBook keeps the battery gate and the quiet
  windows (5.6), and it serves a travel only when its `remote_serve` is on and the operator grants it (6.7).
- **Q3. One folder for each travel, or one for each session?** Answer: "One shared per repo" (the recommendation): a
  second session of the repo uses the Mac at once, in the same browser state (6.1).

### 10.2 This repository's lead's calls (the operator may change each)

- O9: a second server for each session (6.1, section 7).
- O10: `localStorage` and IndexedDB within 8 MiB for each origin (6.2).
- O11: the state comes back after the smaller `idle_stop_minutes` of the two boxes with no remote use (6.8).
- O12: the Mac's own `<state>/profiles/` gets the same Time Machine exclusion as the travel folder, so no repo's
  cookies reach a backup.
- O15: PageFetch for a travelled scope stays refused in this build; a later step can open it.
- "Take the browser back" waits for the Mac's confirmation, or until the Mac's last confirmed end; the early discard
  is a separate act (6.6). The per-box site lists go in repo mode, by the operator's answer of 2026-12-04 (6.12).

### 10.3 Open points for the daemon lead

- O13: the review's values are taken: parts of 512 KiB, a cap of 64 MiB, a lease of 30 minutes renewed every 5, each
  a duration on each box's own clock; the way back from the Mac's end less 5 minutes; `returning` up to 10 minutes.
  Open: the shapes of the travel ops on C12 and of the routes on the link.
- O17: the travel key's file in the token store holds its private half plain (6.5). It fits the rule of the place
  (0600 in 0700, only the daemon writes), and the daemon can read it; the own key of each bundle keeps a reader from
  opening a bundle. The daemon lead confirms the file's name and the op that gives it back at each connect.
- O17, answered by the daemon lead: it fits (`tokens/agent-browser/travel-key.json`, the chain of the stored sign-ins'
  files), with three conditions. (1) The daemon keeps the file as opaque bytes; unlike today's `key.json` (a wrapped
  private half), it holds a plain one. (2) At each connect the order is `config`, `set_sessions`, then the travel key,
  before any travel op. The service makes a new key only when the daemon says it has none, never because the file is
  damaged: a damaged file reads as `{"v":0}` and refuses travels, because a key that changes silently breaks every pin.
  (3) C12's log rule gains "a travel key" next to "a travel part".
- O18, answered by the daemon lead: `starts_held: null | {"gate": "quiet"|"battery", "until_ms": <int>|null}`, sent
  only to a hello with the feature `starts_held` (a `config` with no key means no hold). The service builds a fixed 503
  text from `gate` and `until_ms`, so a start at a use on the MCP path names the gate and its end. With the feature,
  the daemon sends no `control: false` for the gates: `control: false` then means only the operator's Stop. It holds
  only the starts at an agent's use: never the operator's start or send, a travel's export at its end, or the way
  back's import.
- Carried into the build from the daemon lead's re-check: the travel's first end counts the same way (from the Mac's
  request time and the origin's receive time); 64 MiB is the frame between the daemon and its gateway, not a link
  limit, and the pull route needs the link's 64 KiB answer cap raised (agentwatch's N4 work); a `browser.use` grant
  given before part 3 pins no key, so a travel needs it given again; `caffeinate -i -w` only on AC power on a
  MacBook; each uninstall removes `tokens/agent-browser/`, so it makes a new key, and the grants are given again on
  both sides; 5.6 gains `battery_seen` (once a reading showed a battery, the windows apply for the rest of the
  process).

## 11. The build, in steps

Each step is one branch with its tests, mergeable on its own.

1. **The contract texts** of section 8, after the daemon lead's OK. Tests pin the new sentences.
2. **The one watcher** (5.3). Tests with a stand-in osascript: the front never goes back to an agent Chrome.
3. **The size count** (Linux, read only): cookies, origins and storage bytes of each repo profile, counts only.
4. **The agent template** (Mac): the incognito check, the template's `Last Version`, the blanket copy. Tests with fakes.
5. **Repo profiles on the Mac** (5.2): the Chrome, the copy and the re-seat, the quiet state of each profile, the
   pin's wait, the hello, `starts_held`, `stop --all`. Tests with fakes (no `open`, no osascript); section 12, part A.
6. **The jobs profile and the seed on the Mac** (5.7, 5.8). Tests with fakes.
7. **The receiver's `export_storage`** and `origins.json`. Tests: no network for the restore URL, the limit, `tooLarge`.
8. **One box's round trip** (Linux): the travel key, the key note, the export, the bundle, the seal, the parts, and the
   import into a fresh folder of a second state folder on the same box. Tests: RFC 9180's test vectors for the auth
   mode; the cookies and storage of local fixture hosts arrive; a moved, changed or twice-sealed part does not open.
9. **The lease** (the origin): `travel.json`, the durations, `returning`, the away 503, the refused send, `end`, the
   early discard, the late bundle, a restart. Tests with a fake clock that jumps (an offset, a sleep).
10. **The serving side**: repo mode only, the travel folder, its model and the remote item's `travel`, the travelled
    sign-ins in memory, the Mac's clock and `caffeinate`, the ends, the crash rules, the switch-off's delete. Tests
    with a fake carrier, as stage 5's.
11. **agentwatch's side** (N1 to N7, the daemon lead), then the live check of section 12, part B.

## 12. The Mac measurements and the live check on the Mac Studio

The operator acts once at the Mac Studio's screen (or by screen sharing): the template's set-up button in its Browser
pane, then in the window that opens chrome://extensions, Developer mode on, Load unpacked of the folder that the pane
names, Details, "Allow in Incognito" on; and repo mode on for the Mac Studio, cap 3 (Q2). The MacBook gets the same
set-up and switch when the operator is at it (Q2: both Macs); the live check runs on the Mac Studio only. Each later
step runs unattended through the manager, on a public test page that sets and shows a cookie and a `localStorage`
value (the build names one; no sign-in site, no bot check): each profile's address proxy refuses a local fixture.

**Part A (after step 5; the Mac Studio).** M8: three profiles start at once on the one unpacked folder after a new pin;
each receiver links, and each block of a refused host holds. M9: a new copy with the template's `Last Version` starts
with no window, and its receiver links within 15 s. M10: the history write holds in `jobs`. Two repos' sessions each
set their own cookie on the test page, and neither Chrome has the other's; `ps` shows one proxy's flags on each
instance; the cap of 3 stops the longest idle profile; the idle stop ends a Chrome and its Dock icon. The watcher: the
harness keeps a test app in front and opens a window in two profiles' Chromes; the test app stays in front, and the log
has no `asked=` for an agent Chrome's pid.

**Part B (after step 11; a session on the Linux server, the Mac Studio serves).** M11: `Storage.setCookies` on the
Mac's Chrome writes httpOnly and partitioned cookies. M12: `caffeinate -i -w` holds off idle sleep while a travel's
Chrome runs, and the service's clock counts a sleep. The session's local server sets the values on the test page; its
`agent-browser-<mac>` server then reads both on the Mac Studio, an address echo page shows the Mac's address, and a
marker cookie of the Mac Studio's own profile of the same repo is not there. The session changes the value on the Mac
and stops; after the smaller idle time the new value is at home and the travel folder is gone. During the travel the
local server gets the away 503, and an operator's send gets its refusal. "Take the browser back" brings the new value
home before the idle time. A drill of a lost link: at the origin's end the origin uses the state from before the trip,
the pane and the health line say so, and the late bundle is refused. A restart of the Mac Studio's service during a
travel keeps the folder, and the next remote call goes on. A switch-off deletes `travel.noindex`. No log line of
either box holds a cookie value, a storage value or a part.
