# Per-repo profiles, parts 2 and 3: more agent Chromes on a Mac, and the travel to another box

Status: a draft for review (2026-12-08). No code yet. This repository's lead reviews it first, then the daemon lead,
then the operator approves it. It continues `2026-12-04-per-repo-profiles-design.md` ("the approved design"): its
sections 5 and 6 are sketches, and this document replaces them. The operator chose one design for both parts
(2026-12-07), so that remote agent browsers come soonest. The facts come from agent-browser main `60799fc0` and
chrome-extension main `c2eb13b` (read only), and from agentwatch's internals text of stage 5 (read only). A mark (A)
names an assumed fact; the Mac measurements of section 12 check each one. Nothing here was measured live.

## 1. The answer in short

1. **Part 2, the Mac.** Each repo's sessions on a Mac get an agent Chrome of their own, as on the Linux server: one more
   `open -n -g` instance of the operator's Google Chrome app on `<state>/profiles/<key>/profile`, with its own link,
   model and address proxy, started at a use and stopped when idle. Each new profile gets the receiver from a copy of
   two preference files of one **agent template**, which holds the operator's one Load unpacked (the blanket pattern on
   the Mac). One give-back watcher watches every agent Chrome of the service. The cap's default on a Mac is 3.
2. **Part 3, the travel.** A session on one box (the origin) uses a Mac's agent browser through stage 5's remote MCP
   path. At its first call there, the origin exports the repo profile's state (cookies, site storage, the granted stored
   sign-ins), seals it for the Mac's service and sends it in parts over the daemons' link. The Mac imports it into a
   fresh folder and runs its own Chrome on it. At the end the state goes back the same way, the Mac deletes the folder,
   and the origin imports the state. A lease with a deadline keeps the state in one place at a time.
3. **Stage 5's own-profile path goes.** A remote session never runs in the serving box's own profile.

## 2. The ask and why

The operator's words (2026-12-04, on the project board, confirmed; the approved design, section 2):

- "remote agentbrowser use gets its own profile. it uses the profile from the originating repo, not the profile on the
  local machine. so granting agentbrowser use on a remote machine does NOT give the agent access to different
  cookies/auth on that machine. the only thing that changes is that it uses the other device/ip to browse the web."
- "the actual chrome binary on the studio is used. so sites see a mac browser, not a linux machine. we need to make the
  chrome profile of the repo 'travel' to the mac so it can be used there then 'travel back' after the session ends."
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
  user). PageFetch, the card payment and file arguments for a travelled session (they stay refused, as in stage 5). The
  travel of history, downloads, site settings, Cache Storage, sessionStorage and partitioned third-party storage.
- **Anti-goals (a failure even when it works).** An agent Chrome that takes the operator's focus or keys on a Mac. A
  repo's cookies, storage or sign-ins left on the serving box after the travel's end or its deadline, or in that box's
  Time Machine backup or Spotlight index. The serving box's own state (its profiles, the operator's Chrome, its stored
  sign-ins, its home LAN) reaching a travelled session. The state live in two places at once, or a bundle imported
  twice. A loss of state with no word to the operator. A secret in a log, an argument, an event, a status, a board item
  or a plain file outside the travel folder.

## 4. Words

The approved design's words stay. New words:

- **The origin**: the box of the session's checkout, whose repo profile holds the repo's state. **The serving box**: a
  Mac whose `browser.remote_serve` is on (the Mac Studio now, the MacBook later).
- **A travel**: one trip of a repo profile's state from its origin to a serving box and back. Its key is `t-` and 16
  hex digits, never a repo's list name (that holds a `.` or is `r-` and 16 hex digits).
- **The lease**: the origin's record that a repo profile is **away** (the travel's key, the serving box, the start,
  the deadline). **The bundle**: the sealed export of one direction of a travel. **The travel folder**: the serving
  box's fresh folder of one travel. **The travel key**: each service's long-term X25519 key for bundles.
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
  another folder, the service stops that Chrome, replaces the profile's two preference files with a new copy of the
  template's, writes its keys again, and starts once more. The cookies, the site storage, the history and the
  receiver's storage are other files, so they stay; the profile's site settings, zoom and site engagement go (stated
  in C12). When the new copy is off too, `blanket_template` becomes `none`, and the operator sets the template up
  again.
- **One unpacked folder for every copy.** The receiver's entry names its folder inside the MAC, so each copy loads the
  same folder. Chrome writes into a loaded folder (`_metadata/generated_indexed_rulesets`). So the service writes a new
  pin into it only while no Chrome that loads it runs; until then the new pin waits, and `status` names it. M8 checks
  three Chromes that start at once on the folder (A: each indexes the same rules, and a reader that meets a partial
  file indexes again).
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
  the template's folder), the version rule (5.1), and the watch's 15 s note: a profile's Chrome that started with no
  window and had no receiver link in 15 s starts again with its window, and that profile's later starts open one until
  a receiver links there. Today the part keeps this state once for the agent Chrome (`unit/part.ts`, `quietNoLink`);
  each profile part gets its own.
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

- The default of `browser.max_profiles` on a Mac is 3 (this repository's lead's call; the operator may change it: the
  approved design's O1). One instance with one page takes about 0.4 to 0.8 GB on a Mac (A). On a serving box each
  travel's Chrome counts to the cap. The idle stop (`idle_stop_minutes`) and the daemon's memory guard of each
  profile's pid are as on Linux.
- The Mac's `<state>/profiles/` gets the travel folder's Time Machine exclusion and `.metadata_never_index` (O12).

### 5.6 The operator's screen and the quiet times

- The MacBook has quiet windows (agentwatch's D9: on NYSE days from 10:00Z and 20:30Z, until AC power after 11:00Z or
  21:30Z); the Mac Studio has none. In a window `control: false` holds each start at a use, and a running Chrome runs
  on (C12's start hold). On the MacBook each instance's windows are behind the front app (`-g`, `focused: false`).

### 5.7 The jobs profile on the Mac

- `jobs` is a profile as the others, from the template, with C13's rules: the history write into its `Preferences`
  (an untracked key, A: M10), the session files' rule, a share of the cap. It never travels; no grant names it.

### 5.8 The switch on the Mac (the seed) and what stays of the blanket Chrome

- The Mac's hello lists `repo_profiles` by the Linux rule (the pinned receiver has `repo_scopes`). The daemon sends
  `max_profiles` to a Mac only while its template is `ready` (the daemon's part).
- The seed is as on Linux, through the shared profile's Chrome, started for the copy only with the Mac's start and
  stopped after it; its incognito fetch window has the operator's allow of the shared profile. The shared profile stays
  as the backup, and "Remove the old shared profile" works as on Linux.
- In repo mode no session has a blanket scope (the approved design's O8), so the blanket Chrome does not run there. In
  shared mode it stays as built, with its copy from the agent template.

### 5.9 The op, the status and the texts

- The op `blanket_setup` and the status key `blanket_template` keep their names (agentwatch's pane uses them); they set
  up and report the agent template now. The button's label is the daemon lead's.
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

- A travel starts at the first call of a session's server `agent-browser-<mac>` (stage 5's second server), when the
  session's repo has the travel grant to that Mac (6.7). The call waits for the travel at most 60 s, then gets 503
  `The agent browser is getting ready: this repo's browser state travels to this box now; try again in a minute.`, and
  the travel goes on.
- **A travel needs the repo's own Chrome free.** A travel starts only when the repo profile's Chrome on the origin has
  no use (C12's use: an agent's open client connection, a client message or a tool call that runs, a send). With a use,
  the call waits within its 60 s, then gets 503 `The agent browser of this repo is in use on its own box now; try again
  when that use ends.` With no use, the origin stops that Chrome as a stop by use, then the export runs. Open tabs do
  not travel: on the serving box the session opens its pages again.
- Two sessions of one repo that use one serving box share one travel and its folder, as two local sessions share one
  profile. A folder for each session would need two leases of one profile at once, which the one-place rule forbids.
  This changes the approved sketch's "a fresh folder per session" (its section 6): the operator decides it (O16).
- A repo's state is on one serving box at a time: a session that calls another Mac meanwhile gets the away 503 (6.6).

### 6.2 What travels

- **Cookies:** every cookie of the profile's default context, httpOnly and partitioned ones too.
- **Site storage:** `localStorage` and IndexedDB of the travel's origins, at most 8 MiB for each origin (an origin over
  it travels its cookies only, and the status names it). Not Cache Storage (a site fills it again), not
  sessionStorage (it ends with its tab), not partitioned third-party storage.
- **The travel's origins:** a new record of each profile, `<state>/profiles/<key>/origins.json` (0600): the `http(s)`
  origins of the main frames that its tabs committed, newest first, at most 512, with no path and no query; a travel
  reads the 64 newest (first value: one tab each). An older profile gives the `https` origin of its cookies' hosts.
- **The stored sign-ins** whose grant (`repos`) holds the repo key, opened at the origin, only while the origin's store
  is open at the travel's start; with the store locked the travel goes with none, and the status says so.
- **No list, and no setting.** The travelled scope's list is `"*"`, the blanket class with the serving box's own names
  in `exclude` (the approved design's 11.6 left this to part 3). The access is the origin's (a travel needs it on);
  each other setting is the serving box's own (`chrome_args`, the cap, the idle time).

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
| Stored sign-ins | under 1 KB each | always travel |
| A sign-in-heavy repo, in all | 1 to 10 MiB | within the cap |

- **The decision (the daemon lead's need: both).** A chunked, resumable transfer and a hard cap. The bundle goes in
  parts of 1 MiB, each sealed on its own (6.5). The receiving daemon pulls each part by its index from the sending
  service and puts it to the receiving service, both over C12; after a lost link it resumes at the first missing part.
  The cap is 64 MiB of plain export (first value; build step 3 counts the real sizes first). Cookies alone over the
  cap (not expected) refuse the travel: `The agent browser did not move this repo's browser to <box>: its state is <n>
  MiB, more than the 64 MiB that a move takes.`

### 6.5 The seal

- **The travel key.** Each service makes an X25519 key at its first start: the private half in `<state>/travel-key.json`
  (0600), the public half in its hello. The daemon pins the peer service's public half at the grant (6.7), and the
  Browser pane shows its fingerprint.
- **The bundle's seal.** HPKE (RFC 9180) in auth mode with DHKEM(X25519) and HKDF-SHA256: the sender is the sending
  service's travel key, the recipient the receiving service's. The info binds the travel's key, the direction, both
  boxes and the repo key. Each part is AES-256-GCM under the context's exported key, with the part's index and the
  count in its additional data, so a part cannot move to another place or another travel. `signins/seal.ts` already
  builds HPKE's base mode by hand; the auth mode adds the sender's key.
- **Where it goes.** Only in C12 lines and on the daemons' link, never in an argument, a log, an event, a status or a
  board item. C12's rule of logs gains "a travel part". The parts at rest are sealed (the origin's spool in its profile
  folder, the serving box's `parts/`).
- **The limit:** no forward secrecy. A stolen travel key opens a bundle that someone recorded; the same user can also
  read the profiles' files (O5).

### 6.6 One place at a time: the lease

- **The record.** The origin's service holds the lease in `<state>/profiles/<key>/travel.json` (0600). It is the truth;
  the daemon reads it from `status` at each connect.
- **Away.** While the lease holds, the profile's Chrome is stopped and starts for no use, and no seed runs. A local
  upgrade and a browser tool of that repo get 503
  `The agent browser of this repo is on another box now (<box>); it comes back when that box's use of it ends.` An
  operator's send to it gets `The sign-in for <domain> was not sent: this repo's browser is on another box now (<box>).`
- **The deadline.** 30 minutes after the start; the serving daemon renews it every 5 minutes over the link while the
  travel lives (first values; the daemon lead decides them).
- **At the deadline with no bundle back** the origin ends the lease and uses the profile as it left: the serving box's
  changes are lost. An event and `operator_text` name the repo, the box and the time. The serving box ends its copy at
  the deadline less 2 minutes, so in the time between neither box runs the state. The operator's act "Take the browser
  back" on the Browser pane ends a lease early by the same rules.
- **Never twice.** The origin imports one bundle, only for its live lease; then the lease ends. A bundle of a lease
  that ended is refused and never imported, and the serving box deletes it.

### 6.7 The grant per repo

- The serving box keeps stage 5's consent: `browser.remote_serve` on, and the grant `browser.use` to the calling box.
- The origin gets a new grant for each repo, "may move to <box>": only the operator sets it, behind the password login,
  off by default, and only for a repo with access on. A travel goes only with both. The pinned travel key of the
  serving service is part of the grant. A revoke ends a live travel at once (the way back runs).

### 6.8 The serving box: the folder, the Chrome, the sign-ins, the end

- **The folder** `<state>/travel.noindex/t-<16 hex>/` (mode 0700): `profile`, `home`, `parts`. The folder
  `travel.noindex` holds `.metadata_never_index` (Spotlight) and a sticky Time Machine exclusion, as C13's job store.
- **Its Chrome** is a profile's Chrome of 5.2 on a template copy: never the Mac's own profiles, so no state of the Mac
  reaches it. A remote item of `set_sessions` gets the field `travel` (the travel's key); its scope routes only to that
  travel's model.
- **The sign-ins** stay in the service's memory only, never on disk, and are filled with zeros at the travel's end. The
  sign-in act and type_secret of a travelled scope use them, with the site rules (the record's origin and `send_to`),
  only while the Mac's protections hold (C12, the stored sign-ins on the Mac). An agent's seal of a travelled scope is
  refused: `Store new sign-ins from this repo's own box.`
- **The end** comes when no remote item names the travel and its Chrome had no use for `idle_stop_minutes`; at the
  deadline less the margin; at a revoke; or in a quiet window of a MacBook. Then the service exports (6.3), seals the
  bundle for the origin, gives its parts, stops the Chrome and deletes the folder. The event `travel` says `back_ready`,
  then `deleted`.

### 6.9 The way back and the conflicts

- The origin imports the bundle (6.3) and ends the lease. No conflict comes from the origin: the profile was frozen
  (no Chrome, no send, no seed), so the import needs no merge. A limit: an origin whose storage stayed home (over its
  8 MiB) keeps its old storage beside its new cookies.
- An import that fails keeps the sealed bundle in the profile folder and the lease `returning`; the next start of the
  service tries once more; `operator_text` names it. Neither try imports twice.

### 6.10 A crash or a lost link

- **The origin's service ends:** the lease file keeps the profile away; its next start reads it.
- **The serving service ends, or restarts for a deploy:** at its start it stops each Chrome on a travel folder (it
  adopts none), keeps each folder whose lease (its `lease.json`) lives, and deletes each folder whose lease ended or
  cannot be read. A kept travel's next use starts its Chrome again; its sign-ins were in memory only, so its sign-in
  tools refuse until the next travel. `agent-browser service stop --all` stops travel Chromes too; agentwatch's
  uninstall deletes `travel.noindex`. The limit: while the serving service does not run, a folder can outlive its
  deadline.
- **The link goes down:** the travel goes on to the deadline less the margin. A link that comes back before it lets the
  way back run; else the serving box deletes the folder, and the origin takes the profile back at the deadline.

### 6.11 The serving box's quiet start, focus and quiet times

- A travel's Chrome starts with no window when the template's `Last Version` matches (5.1); the one watcher (5.3)
  covers it. A quiet window of a MacBook ends each travel there at its start (the way back runs); the Mac Studio has
  no quiet window.

### 6.12 What it replaces of stage 5

- Stage 5's remote scope runs in the serving box's own profile, which the operator's words (section 2) forbid. So from
  part 3's switch a remote item gets a browser only with `travel`, in both modes. Until then it stays refused in repo
  mode (the approved design's O3) and unused in shared mode (no grant is given).
- What stays: the carrier, the remote MCP path and its checks, no CDP, no path argument, the 16 MiB answer limit, the
  16 remote MCP sessions, the gateway's checks. What changes: a travelled scope gets the sign-in tools
  (`browser_sign_in`, `browser_sign_ins`, `type_secret`) with its travelled sign-ins.

## 7. Approaches for the big choices

| Choice | Options | Trade-off | Pick, and why | Who decides |
| --- | --- | --- | --- | --- |
| How the receiver gets into each Mac profile | (a) a copy of one template's two files; (b) the operator's Load unpacked in each profile; (c) a packed CRX or a policy | (b) needs the operator at the Mac for each new repo and each travel: no unattended Mac Studio. (c) Chrome turns it off, or it needs a managed Mac | (a): measured on Chrome 158, one act for each Mac | this repository's lead |
| The template: one or two | (a) the blanket template, with the incognito allow added, for every agent Chrome; (b) a second template for repo profiles | (a) gives the blanket Chrome an incognito allow that it does not use; (b) means two set-ups for the operator | (a): one sitting, one state to watch, no new op | this repository's lead |
| How the state is exported | (a) cookies by CDP on the service's own tab, storage by a new receiver op on a restore page; (b) all by the receiver (`cookies.getAll` and the storage op); (c) the profile's files | (b) moves the cookie read into the receiver for no gain: (a)'s read exists. (c): see the next row | (a): the cookie read exists, and the storage read reuses the sender's reader and C6's page | this repository's lead; the receiver op with the daemon lead's OK of C4 |
| A whole profile or the state | (a) the state (cookies, storage, sign-ins) into a fresh folder; (b) the profile's folder | (b) breaks: Chrome encrypts cookies with a key of each OS (Linux `basic`, the Mac's Keychain), the Linux and Mac Chromes run other versions, Secure Preferences' MACs name the machine, and caches make it big | (a); the approved design's section 6 already says "not a folder copy" | the operator (decided 2026-12-04) |
| The transfer channel | (a) the daemons' signed link, parts pulled over C12; (b) a route of the serving gateway that the origin's service calls; (c) a store in the cloud | (b) puts a second network client and token into the service; (c) puts state at rest outside both boxes | (a): the link exists, and the services only seal and cut | the daemon lead |
| Which sessions use the Mac | (a) a second server per session (stage 5's form); the repo's local browser waits while away; (b) a setting per repo: all its sessions browse from the Mac | (a) lets an agent use the Mac only where a site needs it, and its local calls wait meanwhile; (b) has no wait, but all of the repo's browsing goes through the Mac | (a): stage 5 built it, and the approved sketch says the local sessions wait | **the operator** |
| The give-back watcher | (a) one watcher for a set of pids; (b) one watcher for each Chrome | (b) lets one watcher give the front to another agent Chrome (5.3) and runs N osascripts | (a) | this repository's lead |
| The lease's holder | (a) the origin's service (a file), the daemon drives it; (b) the daemon only | (b) loses the away state at a daemon restart, or needs a store of its own; the service must refuse local uses anyway | (a) | the daemon lead and this repository's lead |
| The seal | (a) HPKE auth mode with pinned service keys; (b) the daemons' mail keys; (c) the link's TLS only | (b) and (c) let a daemon or a log read the state; the link is signed, not sealed (agentwatch's D3) | (a) | this repository's lead; the pinning is the daemon lead's |

## 8. The split of work

- **agent-browser (this repository).** Part 2: sections 5.1 to 5.9. Part 3: `origins.json`, the travel key, the
  export and the import, the seal and the parts, the lease, the travel folder and its model, the remote item's
  `travel`, the travelled sign-ins, the deadlines and the crash rules, the status rows and the texts.
- **chrome-extension (the receiver).** One new C4 op, `export_storage`, with the feature `export_storage`;
  `readPageState` moved from `operator/` to `shared/`; a release. No new bridge call (C10) and no change of `import`.
- **agentwatch (the daemon lead's needs).** N1: `browser.max_profiles` default 3 on a Mac, sent only while
  `blanket_template` is `ready`; the set-up button's label and its new step on the pane. N2: the per-repo grant "may
  move to <box>" with the pinned travel key and its fingerprint on the pane, and its revoke. N3: the lease's driving
  (the start, the renewal over the link, the deadline, the operator's "Take the browser back") and the lease state over
  a daemon restart. N4: the transfer: link routes for sealed parts, pulled by index and resumable, the C12 ops, and the
  cap's text shown as it comes. N5: the remote item's `travel` field, and no remote item without it from part 3's
  switch. N6: a MacBook's quiet window ends its travels; the memory guard follows each travel's pid; the uninstall
  deletes `travel.noindex`. N7: the agents' skill text: the away 503 and the travel's wait.
- **Contract texts that change.** C4 (chrome-extension): `export_storage`; the blanket template serves each agent
  Chrome of a Mac. C10: no change. C11: the repo profiles on the Mac (the input, one window per page in each instance,
  the watcher); the away 503 and the travel's wait; the remote MCP path of a travelled scope (its profile, its sign-in
  tools); the end of the own-profile path. C12: the repo profiles on the Mac; the template's incognito step; the travel
  key in the hello; the travel ops and events; the lease in a profile's row; the remote item's `travel`; the log rule's
  "travel part". C13: the jobs profile on the Mac; a job never travels. Each text merges after the daemon lead's
  explicit OK.

## 9. Threats

| What | Can it happen? | Why not, or the limit |
| --- | --- | --- |
| The link, Cloudflare, a daemon or a log reads a bundle | No | Sealed for the receiving service's key (6.5); C12's log rule |
| A forged or replayed bundle is imported | No | HPKE auth mode with the pinned sender key; the info and each part's data bind the travel; one import for each live lease |
| The serving box's own cookies, sign-ins or LAN reach a travelled session | No (with limits) | A fresh folder from a template with no site data; the address proxy; the blanket Mac limits stay (Cast discovery, the router's public address) |
| A repo's state stays on the serving box | Bounded | Deleted at the end, at the deadline less 2 min and at a start after the lease ended; no Spotlight, no Time Machine; sign-ins only in memory. Limit: while the serving service does not run |
| The state runs in two places | No | The lease, the 2-minute margin, and the refusal of a late bundle |
| A silent loss | No | Each loss sends an event and an `operator_text` sentence |
| An agent on the serving box reads a travel folder | Yes (stated) | One user on the box (O5); the same holds for repo profiles today |
| An agent Chrome takes the operator's focus | No (with limits) | `-g`, `focused: false`, the quiet start, one watcher for every agent Chrome |
| A Chrome update turns the receiver off in a profile | Mended | The re-seat; a template that is off asks the operator for one set-up |

## 10. Open points

- O9 (**the operator**): which sessions use the Mac (section 7: a second server per session, recommended; or a
  setting per repo).
- O10 (**the operator**): what site storage travels: localStorage and IndexedDB within 8 MiB for each origin
  (recommended), localStorage only, or cookies only in the first build.
- O11 (**the operator**): when the state comes back: after `idle_stop_minutes` with no remote use (recommended), or
  only when the session that took it ends.
- O12 (this repository's lead; the operator may change it): the Mac's own `<state>/profiles/` gets the same Time
  Machine exclusion as the travel folder, so no repo's cookies reach a backup.
- O13 (the daemon lead): the lease's first values (30 minutes, renewed every 5), the margin (2 minutes), the parts' size
  (1 MiB) and the cap (64 MiB); the shapes of the travel ops on C12 and on the link.
- O14 (this repository's lead): the cap's default on a Mac (3; the approved design's O1).
- O15 (this repository's lead): PageFetch for a travelled scope stays refused in this build; a later step can open it.
- O16 (**the operator**): the serving box's folder: one for each travel, shared by the repo's sessions on that box
  (recommended: a second session of the repo uses the Mac at once), or one for each session as the approved sketch
  says (a second session of the repo on that Mac gets the away 503 until the first one's travel ends).

## 11. The build, in steps

Each step is one branch with its tests, mergeable on its own.

1. **The contract texts** of section 8, after the daemon lead's OK. Tests pin the new sentences.
2. **The one watcher** (5.3): the set file and the script's change. Tests with a stand-in osascript: a front change
   between two agent pids is never given back to an agent Chrome.
3. **The size count** (Linux, read only): the counts of cookies, origins and storage bytes of each repo profile, with no
   value. It fixes O13's first values.
4. **The agent template** (Mac): the set-up's incognito check, the template's `Last Version`, the blanket copy
   from it. Tests with fakes (no `open`, no osascript under `node --test`).
5. **Repo profiles on the Mac** (5.2): the profile's Chrome on the Mac, the copy and the re-seat, the quiet state for
   each profile, the pin's wait, the hello, `stop --all`. Tests with fakes; the Mac checks of section 12, part A.
6. **The jobs profile and the seed on the Mac** (5.7, 5.8). Tests with fakes.
7. **The receiver's `export_storage`** (chrome-extension) and `origins.json` (agent-browser). Tests: the restore URL
   reaches no network, the limit, `tooLarge`.
8. **One box's round trip** (Linux): the export, the bundle, the seal, the parts, and the import into a fresh folder of
   a second state folder on the same box. Tests: the cookies and storage of local fixture hosts arrive; a moved or
   changed part does not open.
9. **The lease** (the origin): `travel.json`, the away 503, the refused send, the deadline, the late bundle, a restart.
10. **The serving side**: the travel folder, its model and the remote item's `travel`, the travelled sign-ins, the end,
    the crash rules. Tests with a fake carrier, as stage 5's.
11. **agentwatch's side** (N1 to N7, the daemon lead), then the live check of section 12, part B.

## 12. The Mac measurements and the live check on the Mac Studio

The operator acts once: at the Mac Studio's screen (or by screen sharing), click the template's set-up button in its
Browser pane, then in the window that opens: chrome://extensions, Developer mode on, Load unpacked of the folder that
the pane names, Details, "Allow in Incognito" on. The service closes the window. Each later step runs unattended
through the manager. The checks use a public test page that sets and shows a cookie and a `localStorage` value (the
build names one; no sign-in site, no bot check), because each profile's address proxy refuses a local fixture.

**Part A (after step 5; the Mac Studio).** M8: three profiles start at once on the one unpacked folder after a new pin;
each receiver links, and each block of a refused host holds. M9: a new copy with the template's `Last Version` starts
with no window, and its receiver links within 15 s. M10: the history write holds in `jobs`. Two repos' sessions each
set their own cookie on the test page, and neither Chrome has the other's; `ps` shows one proxy's flags on each
instance; the cap of 3 stops the longest idle profile; the idle stop ends a Chrome and its Dock icon. The watcher: the
harness keeps a test app in front and opens a window in two profiles' Chromes; the test app stays in front, and the log
has no `asked=` for an agent Chrome's pid.

**Part B (after step 11; a session on the Linux server, the Mac Studio serves).** M11: `Storage.setCookies` on the
Mac's Chrome writes httpOnly and partitioned cookies. The session's local server sets the values on the test page; its
`agent-browser-<mac>` server then reads both on the Mac Studio, an address echo page shows the Mac's address, and a
marker cookie of the Mac Studio's own profile of the same repo is not there. The session changes the value on the Mac
and stops; after `idle_stop_minutes` the new value is at home and the travel folder is gone. During the travel the
local server gets the away 503, and an operator's send gets its refusal. A drill of a lost link: at the deadline the
origin uses the state from before the trip, the pane says so, and the late bundle is refused. A restart of the Mac
Studio's service during a travel keeps the folder, and the next remote call goes on. No log line of either box holds a
cookie value, a storage value or a part.
