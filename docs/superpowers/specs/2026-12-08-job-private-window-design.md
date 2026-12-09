# Triggered jobs in a private window: no trace of the job's pages

Status: reviewed once by the daemon lead (2026-12-08). This revision applies that review and the manager's decisions in
the operator's name (2026-12-08); section 11 lists each change for the re-check. No code. The facts come from
agent-browser main `68c000ea` (C11, C12, C13, `src/service/jobs/`, `src/service/uses.ts`, `src/relay/endpoint.ts`),
chrome-extension main `cc3705c` (`docs/protocol.md` C4, C5, C6, C10; `agent/act.js`, `agent/fetch-window.js`,
`agent/manifest.json`; read only), and the manager's read-only check of the LinkedIn retry on the Mac Studio
(2026-12-08). A mark (A) names a fact of Chrome that no text of the two repositories measured: the build's Linux test,
the Mac measurement or the re-check run (section 8) confirms it.

## 1. The answer in short

1. Each job of a kind with sites runs in a **job window**: a private (incognito) window of the agent Chrome that the
   receiver opens for the job, as it opens the sign-in act's window and PageFetch's fetch window. It is a third mark of
   C10's `windows.create`, `job`.
2. At the job's start the receiver copies the cookies of the kind's sites (each site and its subdomains) from the
   default context into the job window's store. Nothing goes back. At the job's end `job_end` closes the window, and
   Chrome drops the private context with its cookies, storage and cache.
3. Chrome keeps no history row, no downloads row, no favicon, no session entry and no disk cache for a private window
   (A). So no removal waits for the Chrome's end, and other sessions' use of the browser has no effect on it.
4. The receiver needs no new permission. Its incognito access is the one that the sign-in act and PageFetch already
   need: the service writes it on the Linux server, and the operator's switch gives it on the Macs.
5. The two download items that the LinkedIn jobs left on the Mac Studio go once by `chrome.downloads.erase` through the
   receiver. The two favicon rows stay as a stated limit (section 6). No profile file is edited.

## 2. The problem

- **Gap 1: the cleanup did not run.** The job `linkedin.profile-pdf` worked on the Mac Studio (4 s, the PDF arrived,
  no front or focus change). But another agent session's open MCP connection held the agent Chrome in use (C12's use
  rule), so the Chrome did not end. Today's removal of the job's session files and HTTP cache (C12, "The agent
  profile's session files and HTTP cache after a triggered job"; C13's O25) runs only after the Chrome's end, so it
  still waits.
- **Gap 2: the cleanup's scope misses two stores.** History's `downloads` rows of the jobs keep the job's profile page
  in `referrer` and `tab_referrer_url` (the job's pages left 0 `urls` rows). `Favicons` had 2 hits. The `Sessions`
  files had 4 hits, which the waiting removal covers.
- **The manager's rule.** No profile file is edited while Chrome runs. The job's traces go regardless of other users
  of the browser.

**Goal.** A triggered job leaves no trace of its pages in the agent profile at its end, with no wait for the Chrome's
end and no file edit while Chrome runs.

**Non-goals.** C12's use rule stays: an agent's open client connection holds the agent Chrome in use. No profile file is
edited while Chrome runs. No new receiver permission. No change for the agents' own tabs. No copy of cookies back to
the default context.

## 3. Which window fits

| Window | What fits | What does not fit |
| --- | --- | --- |
| The act window (`act`) | A private context; the tab is in its caller's scope for the list rules (C5) | No connection sees the tab (no `bridge.tabScope`), the eager attach skips it, and rules A to E are for a password |
| The fetch window (`fetch`) | A private context; `fetch_end` closes it, also after an error | The tab has no scope: rule 78 lets it load any host. The receiver cancels each incognito download while a fetch window is there |
| A new mark `job` (chosen) | The act window's checks and the fetch window's end, with a tab that is an agent tab of the job's scope | It needs new receiver work (section 7) |

The job's script runs on the model connection of its scope `jobs/<kind>` with the remote admission (C13, O10), and it
needs its tab's downloads (C11's rule for Chrome's copy uses `downloads.search` and `downloads.cancel`). Neither
existing window gives that. So the job window is a third kind of private window with these rules:

- **The window.** C10's `windows.create` with `[createData, scope, "job"]`, `createData` with `url` `about:blank`,
  `incognito` `true` and `focused` `false`, and on a Mac `state` `minimized` (section 4). The receiver checks the
  scope's list, checks `chrome.extension.isAllowedIncognitoAccess`, ends a left job window, refuses while any incognito
  tab is open or Chrome still holds the private context (the probe of store `"1"`), and keeps the keys
  `job:<windowId>` and `jobtab:<id>` in the copy, as for the act window. The act's work, the fetch's work and the job's
  work run in one chain of the receiver, so only one private window is open at a time. The act window and the fetch
  window also end a left job window before they open (a job window holds no secret of an act).
- **The job tab is an agent tab of the job's scope in a private window.** It gets its scope rule (the kind's sites; no
  rule 78), its `bridge.tabScope`, the eager attach and the hold, as an agent tab of the default context. A popup of a
  job tab is a job tab and takes its scope (C10's popup rule). Only the job's connection is in the scope
  `jobs/<kind>`, so no other client sees the tab. The model shows the tab to the job's connection in its one browser
  context (C11), as today. So C13's capture rules (the hold of a popup's first request, the frames' auto-attach) stay
  as they are. Only `job_end` closes a job tab (as only `fetch_end` closes a fetch tab).
- **The cookies in: `job_cookies`** (C4, a new request of channel `main`): `{"op":"job_cookies","tab":<job
  tab>,"domain":"<site>"}` -> `{"count":<n>}`. It has `pay_cookies_copy`'s rules: a domain with a dot and no IP
  literal; the default store `"0"` read for the domain and its subdomains, partitioned or not, httpOnly included; each
  cookie written into the job tab's store, a host-only cookie still host-only; the answer holds a count only, never a
  name or a value. The model sends it for each of the kind's sites (`linkedin.com` for `linkedin.profile-pdf`) after
  the window opens and before it answers the job's `Target.createTarget`, so before the job's navigation. A private
  window blocks third-party cookies by default (A); the kind's pages and its file are on the kind's sites, so the
  capture needs none, and the re-check confirms it.
- **The downloads.** While a job tab is open and no act tab and no fetch tab is, `downloads.search` gives the
  incognito items and `downloads.cancel` takes them, so C11's rule removes Chrome's copy of the job's file as today.
  The fetch window's download cancel gets a second exception: while a job tab is open and no fetch tab is, it cancels
  none.
- **The order at the job's end** (the review's M1). C11's rule finds Chrome's copy through its Chrome item, and a
  private context's items go when its last window closes. So: (1) the capture ends; (2) the job cancels each download
  of its tabs that is not finished (`downloads.cancel`, as today's close does, at most `CANCEL_WAIT_MS`), and the
  model's handling of each download of the job's tabs ends, with C11's removal of Chrome's copy or its log line; (3)
  only then the service sends `job_end`. A `job_end` that comes first would leave the PDF in the downloads folder.
- **The end: `job_end`** (C4), with `fetch_end`'s rules: it first cancels each incognito download that is still in
  progress (a guard of step 2), then closes each job tab (each tab of a job window, each job popup, each tab of a key
  `jobtab:<id>`) in one item of the removal queue, then the keys leave the copy. While a job tab stays open, the answer
  is `job not closed`; else `{"closed":<n>}`. The service sends it at the end of each job that opened a window, also
  after an error, once more after 500 ms when it fails, at most 20 s in all (its failure: section 4). The job's scope
  then ends as today (C13, `end_scope`). A link change and the worker's start end a job window too (the start's sweep,
  as for the act and the fetch). Chrome can ask whether to cancel a download when the last private window closes during
  a download (A); on a Mac that dialog comes on the operator's screen, and the window stays. Step 2 and the guard leave
  no download in progress at the close, and the Mac measurement checks it.

**What the job's tab may do there.** C13's rules for the job's tab stay: the same script, the same clicks, the same
download capture, one download per job, the same failure codes. The tab's `Page.resetNavigationHistory` before its
close can stay; it does no harm.

**The download capture in a private window.** Known from the texts: the private context shares no cookie, storage,
cache or history with the agent's tabs, and Chrome drops it when its last private window closes (C10). Not measured in
either repository (A): Chrome's download history writes History's `downloads` and `downloads_url_chains` rows only for
the default context. A private context's download items stay in memory, and they go with the context. Chrome saves
the file itself into the profile's downloads folder as for any download (A), so C11's rule for Chrome's copy stays.
The Linux test and the re-check run must confirm 0 rows. A consequence: C13's limit "The job's item in Chrome's
download list stays" goes, because the item lives only in the private context's list. C13's crash limit stays: after a
crash (of Chrome or of the service) or a stop of the service during a job, a `.crdownload` or a finished copy can stay
in the downloads folder with no item that ties it to the job.

**The other stores.** A private context keeps its HTTP cache, site storage (Local Storage, IndexedDB, service workers,
Cache Storage, Code Cache) and recently closed tabs in memory (A). Chrome saves no session entry for a private window
(A). Chrome saves a favicon of a private page only when the page is bookmarked (A); no agent bookmarks a job's page.
So O25's "Not measured" stores (a real site's own stores, the list of recently closed tabs) are covered too.

**What stays outside the private context.** Chrome's copy of the file in the downloads folder (C11's rule removes it,
as today), the service's job store (C13), and the URL in the receiver's events to the model, in memory only (no log
line holds a URL). While the window is open, its title (the profile's name) is visible in the agent Chrome's window
list.

**The cookies after the job.** The cookies that the site sets during the job are dropped with the context. For
`linkedin.profile-pdf` this matters only if the site renews its sign-in cookie at a page load and ends the old one.
Nothing measured shows that. The re-check runs two jobs in a row and an agent's own LinkedIn page after them (open
point 1).

**The window's refusals: a wait or an end** (the review's M2 and S2). The job stays `queued` until its window opens:
the job becomes `running` (its `started_at`) at the window's open, after the agent browser's start for it. No job runs
in a window of the default context: that would leave the traces again.

| Refusal or state at the open | The job |
| --- | --- |
| The service holds the one private window for an act, a fetch or a card payment | Waits `private_window` |
| `another private window is open` (an incognito tab is open, also the operator's own, or the probe of store `"1"` finds a private context that Chrome still holds) | Waits `private_window`; the service tries again at most every 5 s |
| The service's access check (C12) says that the receiver lacks incognito access in the profile that runs the job, or the receiver answers `not allowed in incognito` | Waits `incognito_access` (a new reason), with a sentence of `operator_text` |
| The receiver's hello has no feature `job` (the running Chrome holds an older receiver after a new pin) | Waits `extension_update` (a new reason), with a sentence of `operator_text` |
| `no list for this scope`, `rules not removed`, a result that is no incognito window with a tab, a failed write of the copy's key, a link change during the op, a failed `job_cookies` | Ends `failed` with `browser_error`, as a failure of the agent browser today |

`incognito_access` is a gate of the box, not a failure of each job: it holds the whole queue with plain words, and the
kind does not pause. Its sentence: "Triggered jobs wait: the agent extension lacks incognito access in the agent
Chrome." with the access check's step (on a Mac: the operator's switch 'Allow in Incognito'; on Linux: the service's
next start of the agent Chrome gives it). `extension_update`'s sentence: "Triggered jobs wait: the running agent Chrome
has an older agent extension with no job window; the agent Chrome's next start loads the new one (a stop and a start of
the agent browser give it now)." No job ends because of these two waits: the queue goes on when their cause goes. In
C13's order of the wait reasons, `extension_update` and `incognito_access` come right before `one_at_a_time`, so they
hold each queued job; `private_window` comes last, for the job whose turn has come.

## 4. The one private window, the screen and the old cleanup

- **The lock.** All private windows of one Chrome share one context, so the service's one lock of the sign-in act,
  PageFetch and the card payment (C11, "The one private window") holds the job too. A queued job whose turn has come
  waits `private_window` (a new last reason of C13's wait reasons, end unknown). Its words: "Another private window is
  open in the agent browser: a sign-in act, a PageFetch, a card payment (it holds the window until the operator answers
  it), or the operator's own private window." From its start the job holds the lock until `job_end` answers. With
  C12's repo profiles the job runs in the profile `jobs`, whose Chrome has its own private window, so no agent's act or
  fetch waits for it.
- **The order** (decided: section 9, D3). A sign-in act and a card payment come first; fetches and jobs then go in the
  order they asked. A job never starts while an act or a payment waits. An act or a payment never waits behind a
  running job: it answers at once (the review's S1, below). The sign-in act's `start` event goes only after the act
  holds the window: C12 sends no `start` for a request that checks 1 to 7 refuse, and check 7 is the window; this
  change keeps that. The operator's sign-in send (`import`) takes no part in this lock: it writes the default context,
  and its step 1 leaves every incognito tab open (C6), so a job tab stays.
- **S1: the answer at once.** A Codex session's agent-browser MCP entry has a 120 s tool timeout. A sign-in act or a
  card payment that finds a triggered job holding the window answers at once, with no wait: the act with `busy` and
  "A triggered job uses the agent browser's private window now. Try again in a minute.", the payment with its refusal
  "Another private window is open in the agent browser." Why this choice and not a total limit of the act: C11 gives
  the act's own steps no single cap, so a total limit would be a new rule; a higher tool timeout holds for every
  agent-browser tool of a Codex session, so each stuck call would take longer to fail; and a job is short (4 s on the
  Mac Studio) and rare, and its caller retries anyway. So no act runs after its caller gave up, and no timed-out payment
  invites a second request.
- **A `job_end` that fails** (the review's M2). After 20 s of failures the service logs it, keeps the window as a left
  job window, releases the lock, and sends `job_end` again every 30 s until an answer says closed. The next act window,
  fetch window or job window ends a left job window before it opens. While the left window stays, `operator_text` gets
  "A triggered job's private window did not close in the agent Chrome (<why>). The service tries again every 30 s; a
  stop and a start of the agent browser end it.", and later jobs wait `private_window` under that sentence. The wait
  ends at the first `job_end` that closes the window, at the receiver's start (its sweep), or at the Chrome's end. The
  job's own end state does not change: its script decided it.
- **The screen** (decided: section 9, D1). On the Linux server the job window takes the place of today's job window
  (one window per page, C11), with `focused` `false`, on the Chrome unit's own display. On a Mac, today's job tab is a
  background tab of an existing window, or, when the job started a Chrome with no window (the Mac's quiet start, in main
  since `60799fc0`), a tab of a window from `windows.create` with `focused` `false` (C11). The job window on a Mac opens
  with `state` `minimized` and `focused` `false`: a minimized window shows its page as hidden, as today's background
  tab. One unattended measurement on the Mac Studio, through the manager and with no operator step, comes before any job
  uses it (build step 3).
- **The old cleanup.** The service writes no new session mark (`sessions-mark.json`, `sessions-mark-jobs.json`) before
  a job's tab. The removal stays for a mark that is left, so the Mac Studio's left mark still removes its `Sessions`
  files and HTTP cache at the agent Chrome's next end, while no Chrome runs (C12's rule). O25's write of
  `history.saving_disabled` and the wait `browser_restart` go with this change (section 9, D2). The give-back of the
  kept value (`<state>/history-pref.json`) then runs at the first Chrome start of the service with this change, also
  with `--triggered-jobs`.

## 5. The manager's two points, per box

| Box | (a) How the receiver is installed, and a new warned permission | (b) Incognito access, and the profile that a job needs it in |
| --- | --- | --- |
| The Linux server | Google Chrome from the tools folder installs the pinned packed CRX through Chrome's external extensions file (C12, the agent package); the entry is in `Default/Preferences`. A new warned permission arrives with a new CRX at a Chrome start. Chrome disables each extension that no policy installed when its permissions increase, also one from the external extensions file (the daemon lead). chrome-extension's rule since `storage` and `webRequest` is to add only permissions that raise no warning, so that no CRX update is a privilege increase. No person sees chrome://extensions on this box, so a disabled receiver stops every agent's browser until the operator acts | The service writes `extensions.settings.<receiver ID>.incognito` `true` into `Default/Preferences` before each Chrome start (agentwatch's older path writes it too). The access check reads it at each adoption and link-up. PageFetch and the sign-in act use it today. A job needs it in the shared agent profile, or with repo profiles in the profile `jobs`, which gets the same write before each start |
| The Mac Studio | Google Chrome loads the receiver only by the operator's Load unpacked (`location` 4) of `<state>/agent-package/`, or of `agent-package-blanket/` for the agent template, which the repo profiles and the profile `jobs` copy (C12). The service writes those folders with the same files and bytes as the pinned CRX, so a Mac cannot have another permission set without a second package and pin. Chrome grants an unpacked extension's permissions at each load with no prompt (A) | The entry is in `Default/Secure Preferences`, which the service cannot write: only the operator's switch 'Allow in Incognito' gives it. A job needs it in the Mac's shared profile today (the operator's Load unpacked), and in the profile `jobs` from the agent template with part 2 (the Mac profiles design), whose set-up waits for `incognito` `true`. The operator's switch is a step of part 2's template set-up question, not a new question (decided: section 9, D4). Until then a Mac whose shared profile lacks it holds its jobs at `incognito_access` |
| The MacBook | As the Mac Studio | As the Mac Studio |

So a `history` permission adds the warning "Read and change your browsing history" in place of the `tabs` warning (A).
That disables the receiver on the Linux server at the update, and the package cannot differ per box. The job window
needs no new permission: its new ops use `cookies`, `downloads` and `tabs`, which the manifest has.

## 6. The one-time removal on the Mac Studio (decided: section 9, D5)

What stays from the two LinkedIn jobs: History's `downloads` rows (with their `downloads_url_chains` and
`downloads_slices` rows), 2 rows of `Favicons`, and 4 hits in `Sessions`. The left session mark removes the `Sessions`
files and the HTTP cache at the agent Chrome's next end, while no Chrome runs, with no new act (section 4).

**The download items: `chrome.downloads.erase` through the receiver** (permitted today by `downloads`). A narrow new C10
op `downloads.erase` takes one item id of the default context that is not in progress, and answers the erased ids.
At its first `ready` of a Chrome whose receiver has the feature `job`, the service erases each download item of the
default context whose start falls in the time of a job of its store (from `started_at` to `ended_at`) and whose
`referrer` host is on that job's kind's sites. It logs the count only. When it is done, it writes the profile's name
into `<state>/jobs-items-erased` (mode 0600), so it runs once for each profile that ran jobs. Chrome removes the
item's History rows with it (A). No person acts, and no profile file is edited. A job whose store record the purge
removed (30 days after its end) gets no erase: its item stays.

**The two favicon rows stay** (a stated limit). They map the job's profile page, which is the operator's own profile
page and not a member's, to the site's icon, and the page has no `urls` row. What is known of Chrome's favicon expiry
(A for each): Chrome removes a page's favicon mapping when it removes the page from history (the expiry of old visits,
or a removal of history); a page with no `urls` row is outside that path, so its mapping can stay until a removal of
the profile's whole history. Chrome's own clean-up of old favicons covers only the icons that it fetched on demand,
not the icon of a loaded page. No Chrome view (the history page, the address bar, the new tab page) lists a page with
no history row.

Rejected, one line each:

- B. `chrome.browsingData.remove` with `since`: it removes other sessions' downloads and closed-tab lists, and likely
  misses the favicons (it finds pages by their visits).
- C. A removal with `sqlite3` while the agent Chrome is stopped: the decision is no profile file edit at all. No Stop
  is needed either; a Stop of the agent browser while triggered jobs are on sets `jobs_hold`, which only the
  operator's release ends (C13, `operator_hold`).
- D. The `history` permission and `history.deleteUrl`: a warned permission (section 5).

## 7. Contract changes, split of work and build steps

**chrome-extension (receiver; this repository's lead).** C4: `job_cookies`, `job_end` (with its download guard), the
hello's feature `job`. C5: the job tab's rules (its scope rule; its popups join; the guard as for an agent tab). C10:
the job window (`state` `minimized` on a Mac), the job tab as an agent tab in a private window (the eager attach, the
hold, `bridge.tabScope`; only `job_end` closes it), the downloads ops of a job's items, the op `downloads.erase`, the
fetch cancel's second exception, the one chain of private windows, the end of a left job window by each private
window's open, the copy's keys, the start's sweep. The vector `test/vectors/job.json`. A new receiver version and its
packed CRX. No manifest permission change.

**agent-browser (this repository).** The pin of that receiver. The model: a job connection's `Target.createTarget`
sends `windows.create` with the mark `job`, then `job_cookies` for each of the kind's sites. The jobs engine: the
order at the end (section 3), `job_end` and its retry, the lock and the answer at once to an act or a payment, the
waits `private_window`, `incognito_access` and `extension_update` with their sentences, `running` from the window's
open, no new mark, the one-time erase. Texts: C13 (the kinds of v1: the job window, the order at the end, the copies at
the job's end with the crash limit, the wait reasons, the jobs profile's mark, O25 and O30; the one-at-a-time rule
waits for `job_end`), C12 (the session files' item: a left mark only; the history item: no write, and the give-back at
the first start with this change; the access check's `<needs>` adds "triggered jobs need incognito access"), C11 (the
one private window holds the job, its order and the answer at once; the model's job window; the job tab's downloads).

**agentwatch (the daemon lead; at the pin that carries this).** The review and the OK of the C4, C5 and C10 changes
and of C11, C12 and C13. The daemon itself needs no change: it passes `jobs_get` through and maps no wait reason or
failure code. The build items:

- the words of `private_window`, `incognito_access` and `extension_update`, and the removal of `browser_restart`'s
  words: `jobs-page.js`, `commands/jobs.py` and their tests; the test that reads the pinned `vocab.ts` and C13 fails at
  the pin until then;
- triggered jobs in the incognito texts: `switch.py` (`INCOGNITO_TEXT` and its docstrings), `file_access.py`,
  `unit.py`, and the copies of the access sentence in `browser-pane.test.js`;
- no change of `TOOL_TIMEOUT_S`: the S1 choice answers at once;
- the docs: `triggered-jobs.md` (the downloads, the hold, the screen), `agent-browser.md` (incognito, and its drift on
  "an MCP session is open");
- the pin's sets by their claims.

**Build steps.**

1. The contract texts in both repositories, one change each, and the daemon lead's OK before a merge.
2. The receiver, with its vector tests and a Linux test on a harness Chromium (never the operator's agent browser).
3. The one Mac measurement (decided: D1), unattended on the Mac Studio through the manager, with no operator step,
   before any job uses the job window. A throwaway Chrome profile and a build that loads the new receiver with no
   person (Google Chrome ignores `--load-extension`, so Chrome for Testing of the same major version (A)). It opens
   the job window minimized and records: no window in front, no focus change and what the Dock shows, for each of
   these: the window's open; a navigation to the LinkedIn profile path in it (signed out, so the site shows its own
   path up to its sign-in wall); a `window.open` popup from its tab; a download from the minimized window; and a
   close of the window during a download (the "cancel the download?" dialog). The signed-in "More" and "Save to PDF"
   path is the re-check's first job, with the same records.
4. agent-browser: the model, the engine and the pin, with the fake receiver. A Linux harness test with history saving
   on (no write of `history.saving_disabled`): a local site serves a page and a file; a job in the job window. After
   the job, and again after the harness Chrome's end, a fixed-string search finds no URL of the site in `History`
   (0 rows in `urls` and 0 rows in `downloads` and `downloads_url_chains`), `Favicons`, `Sessions/` and
   `Cache/Cache_Data/`; the site's cookies were in the job's context; a cookie that the site set during the job is not
   in the default store; the PDF left no copy in the downloads folder (the order at the end).
5. The release and the deploy to the boxes, by the merge rule.
6. The re-check run (section 8).

## 8. The re-check run (one, on the Mac Studio; the manager, read only)

1. First, after the agent Chrome's first start with this change: `history.saving_disabled` is no longer `true` in the
   agent profile's `Preferences` (the give-back ran; while saving is off, a count of 0 `urls` rows proves nothing about
   the private window); the receiver's hello has the feature `job`; the log has the one-time erase's line with its
   count (2 expected); and the access check's line says that the receiver has incognito access in the profile that runs
   the jobs.
2. While another agent session's MCP connection is open (Gap 1's case), an approved caller sends one
   `linkedin.profile-pdf` job, and a second one 2 minutes later.
3. Both PDFs arrive. No window comes in front and no focus changes. No incognito tab stays after each job. An agent's
   LinkedIn page in the default context still shows the signed-in view after them.
4. At least 60 s after the second job's end, and again after the agent Chrome's next end: read-only copies of
   `Default/History` (`downloads`, `downloads_url_chains`, `urls`), `Default/Favicons`, `Default/Sessions/`,
   `Default/Cache/Cache_Data/` and the downloads folder hold no hit of the jobs' profile page beyond those of before the
   run: 0 in each store but `Favicons`, whose 2 rows stay (section 6) and get no new one. Chrome's copy of each PDF is
   gone from the downloads folder.

## 9. Open points and decided points

| # | Open point | Recommendation | Who decides |
| --- | --- | --- | --- |
| 1 | The cookies that the site sets during a job are dropped. A site that renews its sign-in cookie at a page load and ends the old one would sign the agent profile out | Accept for `linkedin.profile-pdf`; the re-check's two jobs and the agent's page after them answer it. Each new kind's code review (C13's approval A1: the kind exists only after a code review and a merge) states whether its site's sign-in survives the drop | This repository's lead |
| 2 | Outside this change: today's act also waits behind a running fetch (its 60 s, and the fetch's longest hold of 80 s), which can pass the same 120 s tool timeout | The same answer at once as for a job, or a total limit of the act; this note does not change it | The daemon lead |

| # | Decided point | The decision | Who decided |
| --- | --- | --- | --- |
| D1 | The job window on a Mac's screen (C13's O30) | `state` `minimized` and `focused` `false`; one unattended Mac Studio measurement through the manager before any job uses it, with no operator step (build step 3) | The manager, in the operator's name (2026-12-08) |
| D2 | O25's write of `history.saving_disabled` and the wait `browser_restart` | Both go with this change; the Linux harness test runs with history saving on; the give-back stays | This repository's lead, with the daemon lead's OK (the review) |
| D3 | The order of the one private window | Sign-in acts and card payments first, then fetches and jobs in the order they asked; an act or a payment answers at once while a job holds the window (S1) | The daemon lead (the review); the S1 choice is this note's, for the daemon lead's re-check |
| D4 | The Macs' 'Allow in Incognito' | An operator step inside part 2's template set-up question, not a new question | The manager, in the operator's name (2026-12-08) |
| D5 | The one-time removal on the Mac Studio | `chrome.downloads.erase` of the two items through the receiver; the two favicon rows stay as a stated limit; no profile file edit | The manager, in the operator's name (2026-12-08) |

## 10. The use question (C12's use rule)

1. After this change no job wait and no removal of a job's traces depends on "no client": `browser_restart` goes, no
   new session mark is written, and the private context goes at `job_end`. Three things still wait for the agent
   Chrome's next start or end, which on a box with a connected client comes at the stop by use or at the operator's stop
   and start: `extension_update` once after each new pin; `incognito_access` on Linux for a Chrome that the service
   adopted without the access; and, once, the left mark's removal of the Mac Studio's `Sessions` files.
2. A use only delays the stop by use: "No stop comes while an agent's client connection is open" (C12, the start and
   the stop by use). The quiet gates never stop a running Chrome: `starts_held` holds starts only, and "Running Chromes
   and their connections stay, and their requests pass" (C12). A quiet window of the triggered jobs holds a job's start
   only (C13, `quiet_window`). So on the MacBook an idle open connection keeps the agent Chrome up through a quiet
   window, as today.
3. `last_ms` for an open connection with no traffic (`src/relay/endpoint.ts`): the relay sets the scope's time at the
   connection's open, at each client message's arrival, and at the end of the model's handling of that message. It
   does not move while the connection stays open with no message, and its close does not move it. So `last_ms` is the
   time of the connection's open or of its last client message, while `cdp` (above 0) says that the scope is in use.
   The stop by use does not count from `last_ms`: the unit's clock (`unusedFor` in `src/service/unit/part.ts`) sets
   its last use to the time of each check that finds a use, so its grace time counts from about the connection's close.

## 11. Changes after the review

1. Section 3, "The order at the job's end" (new, M1) and "The end" (the download guard, the dialog (A)).
2. Section 3, "The window's refusals" (new, M2 and S2) in place of "No fallback": the waits `private_window`,
   `incognito_access` and `extension_update`, the `browser_error` cases, `running` from the window's open.
3. Section 4, "The lock" (the `private_window` words with the card payment), "The order", "S1: the answer at once" and
   "A `job_end` that fails" (new, S1 and M2). The act window and the fetch window end a left job window (section 3,
   "The window").
4. Section 4, "The screen" (S4 and D1) and "The old cleanup" (the give-back at the first start with this change).
5. Section 3, the third-party cookies note and C13's crash limit.
6. Section 5: the permission increase without (A) (the daemon lead's statement); the profile that a job needs the
   access in, on each box; D4.
7. Section 6: rewritten for D5 (the erase, the favicon limit and expiry, B to D rejected, the Stop's `jobs_hold`; M3).
8. Section 7: the agentwatch build items (S5), the op `downloads.erase`, the Mac measurement (S3, D1) as build step 3,
   the harness test with history saving on (M4).
9. Section 8, step 1 (M4) and step 4 (the 2 favicon rows that stay).
10. Section 9: open points 1 (A1 defined) and 2 (new); the decided points D1 to D5.
11. Section 10 (new): the three confirmations of the use question.

## 12. The Mac measurement and its fix

The run: one unattended measurement on the Mac Studio (2026-12-09, 02:26Z to 02:27Z) with Google Chrome
158.0.8127.108 on macOS 27.2.1 (arm64). A separate instance ran on a throwaway profile with the service's Mac flags
(`macChromeArgs`: `--window-position=0,0` and `--window-size=<w>,<h>`) and `--no-startup-window`. CDP's
`Extensions.loadUnpacked` loaded the receiver 0.3.24 with incognito access. The harness was `test/live/job-window-mac/`
at main `46771321`. The receiver opened the job window with `windows.create` and the model's `createData`: `url`
`about:blank`, `incognito` `true`, `focused` `false`, `state` `minimized`.

The Chromium facts below come from the tag `158.0.8127.108` of the mirror chromium/chromium, the same build. Each fact
names its file and function. Chrome 158 has no `BrowserWindowCocoa`: a Mac browser window is the views `BrowserView` on
`BrowserNativeWidgetMac`. A mark (A) names a fact of AppKit or Chrome that the code does not show; the next Mac run
(12.8) measures it.

### 12.1 The result

- **The window was normal.** `windows.get` said `normal` in each step with a job window, and the Dock counted the window
  on the screen. A window of the test Chrome was the first window on the screen from the open on. The test Chrome was
  not the active app: no activation, no focus.
- **A popup took the front.** A `window.open` from the job tab that Chrome put as a tab into the job window (step
  `popupTab`) made the test Chrome the active app and focused the job window until the stop. A `window.open` with popup
  features (step `popupWindow`) opened a focused popup window.
- **The dialog flag misread.** At each `job_end` the harness saw a window of the test Chrome on the screen and set
  `dialogSeen`. The flag assumed a minimized job window, so the window that it saw was most likely the job window.
- **The download.** It began, but Chrome did not report it complete within the 15 s wait, and the search by URL found
  no item (`itemSeen` `false`). In that step a second window of the test Chrome was on the screen.
- `ok` `false` came from the sampler only: 5 of the 14 steps had no front sample.

### 12.2 Cause 1: Chrome shows the job window normal

1. **The state reaches Chrome.** `WindowsCreateFunction::Run` (`chrome/browser/extensions/api/tabs/windows_api.cc`)
   sets `create_params.initial_show_state` from `state`: `kMinimized`. `IsValidStateForWindowsCreateFunction` accepts
   `minimized` with `focused` `false` or absent and with no bounds. No rule drops the state for a private window:
   `windows_util::ShouldOpenIncognitoWindow` only picks the profile.
2. **The service's two switches drop it (cause 1a; it decided the measured run).**
   `chrome::GetSavedWindowBoundsAndShowState` (`chrome/browser/ui/browser_window_state.cc`) ends with
   `internal::UpdateWindowBoundsAndShowStateFromCommandLine`. That function sets the show state to `kNormal` when
   `--window-size` or `--window-position` parses, for each new window, not only the first.
   `BrowserWidget::InitBrowserWidget` (`chrome/browser/ui/views/frame/browser_widget.cc`) takes that state for a normal
   window, because `BrowserNativeWidgetMac::ShouldRestorePreviousBrowserWidgetState` is `true`.
   `BrowserView::GetSavedWindowPlacement` (`browser_view.cc`) gives the same state to `Widget::SetInitialBounds`
   (`ui/views/widget/widget.cc`) as `saved_show_state_`. So the window starts `kNormal`, and `Widget::Init` does not
   minimize it. The service starts the Mac agent Chrome with both switches (`macChromeArgs` in
   `src/service/unit/unit.ts`), and the harness used the same flags.
3. **`focused` `false` drops it at the show (cause 1b).** `WindowsCreateFunction::OnBrowserWindowCreated` calls the
   window's `Show()` when `focused` is `true` or absent, and `ShowInactive()` when it is `false`.
   `BrowserView::ShowInactive` calls `Widget::ShowInactive`, which always passes `kInactive` to the native widget and
   ignores `saved_show_state_`; only `Widget::Show` uses the saved state, at the first show. `NativeWidgetMac::Show`
   (`ui/views/widget/native_widget_mac.mm`) maps `kInactive` to `kShowInactive`.
   `NativeWidgetNSWindowBridge::SetVisibilityState`
   (`components/remote_cocoa/app_shim/native_widget_ns_window_bridge.mm`) then orders the window onto the screen with
   `orderWindow:NSWindowBelow relativeTo:NSApp.mainWindow.windowNumber` (or `orderFrontKeepWindowKeyState` for another
   screen), with no activation. That is the measured result. Where AppKit puts the window among other apps' windows
   when Chrome has no main window (number 0) is AppKit's (A); the run saw it first. On a Chrome with neither switch,
   the only minimize left on this path is `Widget::Init`'s `Minimize()` (`NativeWidgetNSWindowBridge::SetMiniaturized`,
   `performMiniaturize:`), on a window that is not on the screen yet; `SetVisibilityState` skips the order-in for a
   minimized window. Whether AppKit keeps that early minimize is (A).
   Only Linux X11 has a repair: `OnBrowserWindowCreated` calls `Minimize()` after the show for an initial `kMinimized`
   (crbug.com/40254339). The Mac has none.
4. **A trap.** A `createData` with no `focused` does not help on today's flags. `Show()` then runs `Widget::Show` with
   the switch's `kNormal`, which `NativeWidgetMac::Show` maps to `kShowAndActivateWindow`, and `SetVisibilityState`
   calls `[NSApp activateIgnoringOtherApps:YES]` and `makeKeyAndOrderFront:`. That shape takes the front.

### 12.3 The shape that gives a minimized window with no activation

| Shape | Chrome's path | Result on a Mac |
| --- | --- | --- |
| A. `state` `minimized` with no `focused` key, on a Chrome with neither switch | `Widget::Init` minimizes the window before its show; `Show()` runs `Widget::Show` with the saved `kMinimized`; `NativeWidgetMac::Show` maps it to `kMiniaturizeWindow`; `SetVisibilityState` calls `miniaturize:` and returns before any activate or order-front call | Minimized, no activation (in the code). The same path as a minimized window of session restore (`chrome/browser/sessions/session_restore.cc`: the window's `initial_show_state`, then `ShowBrowser`'s `Show()`). No frame on the screen is expected (A) |
| A2. Today's `createData` (`focused` `false`) on a Chrome with neither switch | `Widget::Init`'s minimize, then `ShowInactive()`, which skips the order-in for a minimized window | Minimized only if AppKit keeps the early minimize (A); else as C |
| B. Today's `createData`, then `windows.update` `{"state":"minimized"}` | `ShowInactive()` as in 12.2; then `WindowsUpdateFunction::UpdateWindowState` calls `Minimize()`: `NativeWidgetMac::Minimize`, `SetMiniaturized`, `performMiniaturize:` | Minimized and no activation, but the window is on the screen from its order-in to the end of AppKit's minimize animation (A: how long), and the operator sees it go into the Dock |
| C. Today's `createData` with a switch (the measured run) | The switch's `kNormal`, then `ShowInactive()` | Normal, on the screen (measured). The key order changes nothing |
| D. No `focused` key, with a switch | `Show()` with the switch's `kNormal`: `kShowAndActivateWindow` | Normal, and Chrome takes the front. Never |
| Bounds with `minimized` | `IsValidStateForWindowsCreateFunction` refuses them | An error |

With shape A the operator sees a new tile on the right side of the Dock: the Dock's setting to minimize into the app's
icon is off on the Mac Studio (measured). Whether AppKit plays a minimize animation for a window that was never on the
screen is AppKit's (A). One side effect of A: `BrowserView::Show` calls `BrowserActiveStateManager::DidBecomeActive`,
so the job window becomes Chrome's own last active window (Chrome's list, not the system's). A `tabs.create` with no
`windowId` could then aim at it. The receiver already sends such a call to a window of the default context while an
incognito tab is open (C10, `newTab`).

### 12.4 Cause 2: a page's new tab or window activates Chrome

1. **The page's request.** A `window.open` makes a new `WebContents` (`WebContentsImpl::CreateNewWindow`,
   `content/browser/web_contents/web_contents_impl.cc`). The opener's renderer then asks to show it
   (`WebContentsImpl::ShowCreatedWindow`), which calls the delegate's `AddNewContents`. A link or form with target
   `_blank` and no opener takes `CreateNewWindow`'s branch for a suppressed opener, which calls `AddNewContents` at
   once. A navigation that the renderer gives to the browser for another tab or window (a click with a modifier key)
   takes `BrowserWebContentsDelegate::OpenURLFromTab`, which sets the window action `kShowWindow` when the request has
   a user gesture.
2. **Chrome always shows it.** `BrowserWebContentsDelegate::AddNewContents`
   (`chrome/browser/ui/browser_web_contents_delegate/browser_web_contents_delegate.cc`) sets the window action
   `kShowWindow` for each disposition. Its two exceptions (a popup of a tab in content fullscreen, and a popup or a
   foreground tab of Chrome's own background actor task) are out of reach of an extension and of CDP.
   `chrome::AddWebContents` (`chrome/browser/ui/browser_tabstrip.cc`) then sets `params.user_gesture` to `true` for each
   popup that passed the popup blocker. So `NavigateImpl`'s rule "a popup with no user gesture shows inactive"
   (`chrome/browser/ui/navigator/browser_navigator.cc`) never applies to a page's popup.
3. **The show activates.** `internal::ScopedBrowserShower::~ScopedBrowserShower` (`browser_navigator.cc`) calls the
   target window's `Show()` for `kShowWindow`. For a popup window with a gesture it also calls the contents' `Focus()`
   and the window's `Activate()`. `BrowserView::Show` activates a visible window (`browser_widget_->Activate()`), and it
   shows a hidden window with `Widget::Show`, whose saved state after the first show is `kNormal`. Both branches end in
   `SetVisibilityState(kShowAndActivateWindow)`: `[NSApp activateIgnoringOtherApps:YES]`, then `makeKeyAndOrderFront:`.
   So a new tab in the job window activates Chrome and makes the job window key (the measured `popupTab`). A popup
   window is a new window that Chrome shows the same way (`popupWindow`).
4. **No state of the opener changes it.** An unfocused, inactive job window takes the first branch, and a minimized job
   window takes the second (`makeKeyAndOrderFront:` takes a minimized window out of the Dock, A). So shape A of 12.3
   does not stop a popup.
5. **The agent's own click.** The service's input stage sends `Input.dispatchMouseEvent`: a trusted event with user
   activation. `blocked_content::ShouldBlockPopup` (`components/blocked_content/popup_blocker.cc`) blocks a popup only
   with no gesture, from an untrusted event or on a site of the abusive list, unless the site's setting allows popups.
   So the agent's click passes the blocker, and the show follows. The same holds for a link with target `_blank` and for
   a click that starts a navigation into a new window.
6. **Two more calls of a page activate Chrome.** `window.focus()` with transient user activation (`DOMWindow::focus` in
   `third_party/blink/renderer/core/frame/dom_window.cc`, then `WebViewImpl::Focus`, `RenderFrameHostImpl::FocusPage`,
   `RenderViewHostImpl::OnFocus`, `WebContentsImpl::Activate` and `BrowserWebContentsDelegate::ActivateContents`, which
   calls the window's `Activate()`). An element's `requestFullscreen()` (`WebContentsImpl::EnterFullscreenMode` calls
   `Activate()`).

### 12.5 What the receiver or the service can do, and when it acts

| Means | When it acts | Why |
| --- | --- | --- |
| CDP `Target.setAutoAttach` with `waitForDebuggerOnStart` | Never | The pause is a navigation throttle (`TargetHandler::RequestThrottle::WillStartRequest` and `ResponseThrottle::WillProcessResponse` in `content/browser/devtools/protocol/target_handler.cc`). `AddNewContents` made and showed the tab or window before its first request. C13's hold of a popup's first request is the same: it holds the request, not the window |
| A CDP control like a window-open handler | Does not exist | `Page.windowOpen` (`third_party/blink/public/devtools_protocol/domains/Page.pdl`) is an event only |
| `chrome.tabs.onCreated`, then `windows.update` `minimized` | After | The event reaches the extension after `Navigate()` returned and `ScopedBrowserShower` showed the window. `NativeWidgetMac::Deactivate` is `NOTIMPLEMENTED()`, so `windows.update` `{"focused":false}` gives nothing back: Chrome stays the active app, and the operator's keys go to Chrome until the operator clicks another app (A) |
| `contentSettings` popups `block` for the private context | Never for the agent's click | `ShouldBlockPopup` passes a popup with a gesture |
| A Chrome switch | None found | `chrome/common/chrome_switches.h` has none; `--open-in-background` is only for URLs on the command line |
| A click with no user activation (`Runtime.evaluate`) | Before, by the blocker | The site sees an untrusted click; not for the job's clicks |
| An init script in each job page that keeps the page's new-window and focus calls from Chrome (the pick, 12.6) | Before | The page's call never reaches `CreateNewWindow`, `OpenURLFromTab` or `Activate`, so `AddNewContents` and `ScopedBrowserShower` never run |
| The same script with a same-tab navigation in place of a new tab | Before | It replaces the job's page; rejected (12.6) |

### 12.6 The fix at each cause, and the pick

The contract texts are C10's job window (chrome-extension, receiver 0.3.25) and C11's three items after its job window
item: the job window on the Mac, the switches on the Mac and the job page's new windows on the Mac; C13 follows them.
This section gives the picks and their reasons. Points 1 to 5 are those of the daemon lead's early view of this section
(2026-12-09).

**The window (cause 1).**

1. Each Mac Chrome that can run a job (the agent Chrome; with part 2, the profile `jobs`) starts with neither
   `--window-position` nor `--window-size`. The service reads from the running Chrome's process (also of a Chrome
   that it adopted) whether its arguments, the config's `chrome_args` among them, hold one of the three switches that
   drop the minimized state (`--window-position`, `--window-size`, `--start-maximized`: `WindowSizer`'s default state
   takes `--start-maximized` first). Each other `windows.create` of the relay on such a Chrome carries the bounds that
   the switches gave (`left` 0, `top` 0, and the config's `display_size`), with `focused` `false` as before; an act's
   window (the sign-in act's and the card payment's) gets them too, and PageFetch's window keeps its own size (the
   lead's decision, 2026-12-09). Each other Chrome, and each Chrome on Linux, keeps both switches.
2. The job window on a Mac is shape A (`state` `minimized` and no `focused`) only on a Chrome with no switch. Any other
   Chrome (its arguments hold a switch, or they cannot be read) gets `focused` `false` with `state`
   `minimized`, and the receiver's step 7 minimizes the window, with the flash of shape B. Shape D never goes out. A
   receiver before 0.3.25 gets no job window on a Mac: the job waits `extension_update`.
3. The receiver's step 7 checks each job window on a Mac after its create, minimizes it when it is not minimized, and
   answers `job window not minimized` when that fails. The job then ends `failed` with the new code
   `window_not_minimized` (C13), not `browser_error`: the operator and the caller see the cause, and agentwatch shows
   it.

Trade-offs: in the code, shape A puts no frame on the screen and activates nothing. The job window's restored size comes
from Chrome's window sizer (`WindowsCreateFunction::Run` calls `WindowSizer::GetBrowserWindowBoundsAndShowState`: the
last normal window's bounds with an offset, or a default of the screen), so the job's page lays out at that size. The
job's page is hidden while the window is minimized, as the background tab of the first live run was.

**What the operator sees (point 4 of the daemon lead's early view).** Without the two switches, the window of the
operator's Start and of Show window (a `start` of `kind: operator`) opens where Chrome puts a new window itself: at the
bounds of the last active normal window moved by a few pixels while one is open, else at the profile's saved place and
size of its last window, else at Chrome's default for the screen. So it no longer always opens at the top left corner
with the configured size; often it opens at the place of an agent's window. It comes to the front as before: the
operator asked for it. The earlier rule stays for every agent window: an agent's window keeps the old place and size
by its bounds, takes no focus (`focused` `false`) and does not come to the front, and the job window is minimized. So
no agent window covers more of the operator's work than before.

**The popups (cause 2).** The pick: a page script in each job page, whose queue the relay reads, on the Mac only.

1. **Mac only (point 1).** On Linux the relay sends none of these calls: a popup there shows on the Chrome unit's own
   display, where it takes no operator's front, and Linux's measured path (C13's capture of a tab that the job's tab
   opened through Chrome) stays as it is.
2. **Where and when.** The relay sends `Page.addScriptToEvaluateOnNewDocument` (main world, `runImmediately` `true`)
   on the job tab's own session before the job page's first `Page.navigate`, after the job's own `Page.enable`, and on
   each tab and frame session that the job's auto-attach holds, before its run (the lead's decision, 2026-12-09).
3. **What the script does.** It replaces `window.open`, `window.focus` and `requestFullscreen`, and it takes a click on
   a link and a GET form's submission whose target is a new window, when the page did not cancel the event. Each one
   goes into the script's queue in place of Chrome's new window. `window.focus()` does nothing, and
   `requestFullscreen()` rejects.
4. **The queue and its read, with no `Runtime.enable` (the lead's decision, 2026-12-09).** The first build used a
   binding (`Runtime.addBinding`); measured, Chrome sends its `Runtime.bindingCalled` only after `Runtime.enable`, and
   C11 keeps its rule that the relay sends no `Runtime.enable` of its own, a well-known detection signal, with LinkedIn
   the main Mac job kind. So the script keeps its requests in one queue: one non-enumerable property of the window,
   with a name of 16 random letters that the relay picks for each job and puts in the script's source; its value is a
   function that gives and empties the queue. Each entry carries the document's token (8 random letters), so the ids
   of two documents never meet; a same-origin frame puts its entries into the top page's queue. The relay reads each
   Mac job page's queue with `Runtime.evaluate` in the main world (`returnByValue`, no context id) every 100 ms (first
   value) while the page lives, and once right after each `mouseReleased` of the page's input; one read in flight for
   each page. Measured in `test/jobs-page-script.test.ts` with one headless Chromium on Linux: with no
   `Runtime.enable` the read gets the queue (14 reads, the longest 2 ms), Chrome sends no context event, and a frame's
   request reaches the top page's queue.
5. **The blank window and its later address (point 2): the placeholder.** A site's download often calls
   `window.open("")` (or `about:blank`) in the click, then sets the new window's `location` after a fetch. With `null`
   from `window.open` that throws, and the job would wait for `download_timeout`. The pick: `window.open` returns a
   placeholder, never `null` (but with `noopener`, as Chrome does). Its `location` (set, `href`, `assign`, `replace`)
   queues the URL, and the relay opens the background tab at the first URL (or at once, for a `window.open` with a
   URL) and navigates it at each later one. `close()`, `closed`, `focus()`, `blur()` and `opener` behave as plain
   values. Each other use (`document`, `postMessage`, any other property) queues `unsupported` and throws, and the job
   ends at once with the new code `popup_not_supported`. Why this pick and not an end of each such job: the LinkedIn
   Save to PDF opens the PDF through `window.open` (agentwatch's note of the pin of 60799fc), so an end at each such
   call would end the one kind of v1 each time; the placeholder lets the common pattern through, and the code keeps
   each use that the script cannot follow from a 60 s wait. The tests of the pattern: the Mac harness's step
   `popupBlank` (a click whose handler calls `window.open("")`, fetches, and sets the `location` to the harness's
   file), and the script's own test on Linux on a harness Chromium (`test/jobs-page-script.test.ts`). The LinkedIn
   Save to PDF is not in the harness (no sign-in, no profile page): it runs with the script in place in the re-check
   with the real service after the Mac run (section 8), and must end `done` (the lead's decision, 2026-12-09).
6. **The relay's answer.** For a URL, the relay opens a background tab in the job window (C10's `tabs.create` with
   `active` `false` and `openerTabId`, from receiver 0.3.25), shows it to the job's connection as a tab that the
   call's tab opened (its `openerId`), holds it as C13 holds such a tab, and navigates it with `Page.navigate`.
   `chrome.tabs.create` with `active` `false` takes `OpenTabHelper::OpenTab`: `kNewBackgroundTab`, no user gesture and
   no window action, so `ScopedBrowserShower` shows nothing. C13's capture then holds the tab and takes its download
   by its rules as they are.
7. **Detection (point 3), a stated limit.** The page can see the script. It is as plain as the means allow: the
   replaced functions keep their names and lengths, and `Function.prototype.toString` gives their native text, through
   one wrapper of `Function.prototype.toString` for the script's own functions only. A page can still tell, for
   example by the queue's property (no enumeration lists it, `Object.getOwnPropertyNames(window)` does), by that
   wrapper itself, by a placeholder that is no `Window`, by a stack trace or by the time of the calls or of the relay's
   reads.
   C11 and this note make no claim that the script is hidden. The re-check's LinkedIn jobs show whether the site
   marks the session.
8. **The second line (an undo only).** A page's new window that reaches Chrome anyway (a frame that the script did not
   reach, a click whose propagation a page's handler stopped, a service worker's `clients.openWindow`) takes the
   front. The receiver minimizes its window and each job window, the relay logs it, and the job goes on with that tab.
   Chrome stays the front app (12.5).

Trade-offs of the pick:

- The page can see the change (item 7).
- No opener: the new page has no `window.opener`, so a flow that writes into or talks to its popup (an OAuth popup)
  ends `popup_not_supported`. The kinds of v1 use none; each new kind's code review (C13's A1) states its popups.
- Gaps: a service worker's `clients.openWindow`, and a native `open` that a page takes from a frame that the script did
  not reach (A), still take the front. The second line logs them.
- The capture's tie: C13 takes the relay's tab as a tab that the job's tab opened, by the `openerId` that the relay
  gives it.

Rejected, one line each:

- `window.open` returns `null`: the blank window pattern throws, and the job waits 60 s for `download_timeout`.
- An end of the job at each `window.open` (`popup_not_supported` at once): the LinkedIn Save to PDF would never pass.
- The same-tab navigation: it replaces the job's page, so the capture's rule for a tab that the job's tab opened never
  holds.
- A helper that gives the front back to the operator's app: an undo with a flash, and the keys typed in between go to
  the job's page.
- A separate headless Chrome for the jobs: not measured, and a larger change.

### 12.7 What changes in the contracts, and agentwatch's side

- **C10 (receiver 0.3.25).** The job window's `createData` on each box; its step 7 on a Mac (the check, the minimize
  inside the op, the error `job window not minimized`, the answer from the last read); the job's background tab
  (`tabs.create` in a job window only with `active` `false`, `url` `about:blank` and an `openerTabId` that is a job tab
  of that window, for the job's scope; `newTab` gets `openerTabId`); the minimize of a page's new window that reaches
  Chrome on a Mac. The vector `test/vectors/job.json` gets the error and the background tab with the receiver's build.
- **C4.** No change: `job_end` already closes each tab of a job window, and the hello's `version` names 0.3.25.
- **C11.** The job window item points to the Mac's first object; three new items: the job window on the Mac (the two
  first objects, the receiver's check, the receiver before 0.3.25), the switches on the Mac (no window switches for a
  Chrome that can run a job, the bounds of each other window, what the operator sees, the earlier rule), and the job
  page's new windows on the Mac (the script's install, its queue, the placeholder, the relay's read and answer with no
  `Runtime.enable`, the tests, the stated limit, the second line, Linux unchanged).
- **C13.** The job window's create as C11 gives it; on a Mac the receiver 0.3.25, the two new failure codes
  `window_not_minimized` and `popup_not_supported` (no pause; "Retry later with a new `client_ref`; tell the agentwatch
  team"), the relay's tab as a tab that the job's tab opened in the capture, and the page script's limit; O30 with the
  first run and the next one.
- **agentwatch's side, at the pin that carries receiver 0.3.25 (point 5).** (1) The Mac's recorded copies of the agent
  Chrome's arguments (the pin notes in `tools/pins.py`, `docs/internals/agent-browser.md`, and each test that records
  the Mac's `open` arguments) lose `--window-position` and `--window-size` for a Mac Chrome that can run a job; Linux's
  `unit.py` and its tests keep them. (2) The "Triggered jobs" page and `agentwatch jobs` show the two new codes,
  `window_not_minimized` and `popup_not_supported`, with C13's meaning, and the test that reads the pinned
  `vocab.ts` and C13 holds them. (3) The pin's claim set for the Mac job window: what changed (receiver 0.3.25's step
  7, the background tab and the second line; the service's switches, the window's shape, the page script on the Mac
  only) and what is not measured until the next Mac run passes. (4) The daemon lead's OK of the C10, C11 and C13
  changes before a merge, as for the rest of this note.

### 12.8 What the next Mac run checks

1. The test Chrome's arguments hold none of the three switches (the harness takes the service's new `macChromeArgs`),
   and a guard reads them from the running process.
2. Each step has front samples (`stepsUnsampled` 0), so no `took` is `null`.
3. The open (shape A): `windows.get` says `minimized` at the answer and at each read of each step with a job window, and
   the receiver's log says whether its step 7 minimized. No window of the test Chrome is on the screen at any sample
   from the create on. A flash shorter than the sampler's 100 ms can pass unseen: a stated limit. The Dock shows no
   window of the test Chrome on the screen and one more off it. The test Chrome is never the front app. The run records
   the job window's restored bounds, and the page's `innerWidth`, `innerHeight` and `visibilityState` (`hidden`
   expected).
4. A second job window with shape A2 (`focused` `false` on the same Chrome) records whether `Widget::Init`'s early
   minimize holds (A). It runs after step 3 and is not a pass condition.
5. An agent window from the relay's `windows.create` with bounds has those bounds, and the window of an operator's
   start opens at Chrome's own bounds (recorded, not a pass condition: no operator step).
6. The navigations as now, with the page hidden: loaded, the cookie seen, the site's home page.
7. The popups, each started by a real CDP click, with the service's script and handler (not a copy): `window.open` with
   a URL as a tab, `window.open` with popup features, the step `popupBlank` (`window.open("")`, a fetch, then the
   placeholder's `location`), a link with target `_blank`, a GET form with target `_blank`, and `window.focus()` in a
   click handler. For each: no new window of Chrome, no front change, no focus change, and the job window still
   `minimized`. For each case but the focus case: a background tab in the job window with the URL, which the relay
   opened. A link whose own handler cancels the click opens nothing. A use of `document` on a placeholder ends the job
   `popup_not_supported` at once.
8. The download: the capture takes the item by its tie (C11: the item that `downloads.onCreated` gave, with `incognito`
   `true`, its `finalUrl` the download's URL and a start at most 10 s before `Page.downloadWillBegin`), never by a
   search by URL. At the end of the wait the run records that item's `state`, `danger`, `paused`, `error` and bytes,
   so a download that does not complete gets its reason. No window of the test Chrome comes on the screen during the
   download. `popupBlank`'s file arrives this way.
9. The ends: `dialogSeen` is `true` only when, before the `job_end`, `windows.get` said `minimized` and the last sample
   had no window of the test Chrome on the screen, and after the send a window of the test Chrome came on the screen.
   It is `null` when that check before the `job_end` failed, and `false` in all other cases. So a job window that is
   not minimized (this run) gives `null`, never `true`.
10. The front app at the stop is the front app of the start.
11. Not in this run: the LinkedIn Save to PDF (`linkedin.profile-pdf`) runs with the script in place in the re-check
    with the real service after it (section 8), signed in: it must end `done`, with no front change and the window
    minimized throughout.

### 12.9 Not settled by the code

- AppKit (A): whether `miniaturize:` of a window that was never on the screen minimizes it, and with a frame or an
  animation; that `makeKeyAndOrderFront:` takes a minimized window out of the Dock; where an inactive app's
  `orderWindow:NSWindowBelow relativeTo:0` puts a window; that Chrome stays the active app after its key window is
  minimized. If AppKit does not minimize a window that was never on the screen, shape A leaves the job window off the
  screen with the state `normal`, and step 3 of 12.6 then ends each job on a Mac: the next run tells.
- Why the download did not complete in 15 s, and what the second window of the test Chrome in that step was: settled
  in 12.10 (Chrome's Save panel; Chrome asks where to save each download of a private window).
- Whether the script reaches each frame that a page makes (a new `about:blank` frame, A), and whether LinkedIn marks a
  session for the changed functions.
- What a click on Chrome's Dock icon does while a job window is minimized and no other window is open (Chrome's reopen
  handling; not read). The next run has no operator step.
- Section 2 reports no front or focus change at the first live run of the LinkedIn job on the Mac Studio, while the code
  says that a page's new window activates Chrome, and agentwatch's pin note says that the LinkedIn Save to PDF opens the
  PDF through `window.open`. Whether it opens a URL at once or a blank window first is not read here. The next run's
  LinkedIn job settles both.

### 12.10 The second Mac measurement: the download, and decision A

The run (2026-12-09, 14:34Z): Google Chrome 158.0.8127.108 on macOS 27.2.1, receiver 0.3.25, the harness's version 2
(main `e483c8b7`). The open and the popups passed (12.8, points 1 to 7). The download failed:

- `download`: the job window went from `minimized` to `normal`, with 2 windows of the test Chrome at layer 0 on the
  screen and no focus taken, and the item stayed `in_progress` at 0 bytes (danger `safe`) for 33 s.
- `popupBlank` (a download in the placeholder's background tab): a window of the test Chrome at another layer came on
  the screen and stayed until the stop, while the job window stayed minimized; that item also stayed at 0 bytes. The next
  job window's create (`open3`) failed, so `endDownload` did not run.

The cause (tag `158.0.8127.108`, each fact with its file and function):

1. `chrome/browser/download/download_ui_controller.cc`, `DownloadBubbleUIControllerDelegate`: for an off-the-record
   profile it sets `download.prompt_for_download` to `true`. Each desktop platform but ChromeOS makes this delegate for
   each profile's download manager (`DownloadUIController::DownloadUIController`, `download_core_service_impl.cc`).
2. The pref is not in the incognito allowlist (`pref_service_incognito_allowlist.cc`), so `OverlayUserPrefStore::SetValue`
   writes it into the private profile's in-memory layer, and `OverlayUserPrefStore::GetValue` reads that layer before
   the profile's `Preferences`. The `prompt_for_download` `false` that the service and the harness write has no effect
   in a private window.
3. `DownloadTargetDeterminer::NeedsConfirmation` then gives `PREFERENCE`, the path takes the last prompt folder, and
   `ChromeDownloadManagerDelegate::RequestConfirmation` opens a `DownloadFilePicker`.
4. `SelectFileDialogBridge::Show` (`components/remote_cocoa`) shows the Save panel as a sheet
   (`beginSheetModalForWindow:`) of a titled window at the normal level, with no check for a minimized window: the
   step `download`. A tab with no view in a window (a background tab) gives no owning window (`DownloadFilePicker`,
   `platform_util::GetTopLevel`), and the panel then opens on its own at `NSModalPanelWindowLevel`: the window of
   another layer in `popupBlank`.
5. Not the download bubble: the download UI waits for a target (`DownloadUIController::OnDownloadUpdated`), the bubble's
   partial view shows only for a done download (`DownloadDisplayController::OnUpdatedItem`), and a views child window
   waits for a visible parent (`NativeWidgetNSWindowBridge::SetVisibilityState`).
6. A cancel of the item does not close the panel: `DownloadFilePicker` watches only the end of the item
   (`OnDownloadDestroyed`).

Measured on Linux (Chromium 156, headless, 2026-12-09), the same code: with the harness's `Preferences`, a download of
the default context saved its file; each download of a private window (a `windows.create` with `incognito` `true`,
normal or minimized, with each set of the download keys and with none) ended `USER_CANCELED` with no file name and 0
bytes, as headless cancels the file dialog. Chrome's histograms gave `Download.PathGenerationEvent.UserDownload` 2 (the
last prompt folder) and `Download.CancelReason` 1 (the confirmation's result) for the private window, and 3 (the default
folder) with `Download.PathValidationResult.UserDownload` 0 for the default context. So a job window on Linux has the
same wait: the dialog opens on the Chrome unit's display (not measured with the agent Chrome there).

No setting fixes it: no key of `Preferences` and no switch reaches the private profile's in-memory layer (the
command-line pref store has no download switch); the receiver cannot change it (`downloads.onDeterminingFilename` comes
after the reason is set); and a chrome.debugger client gets "Not allowed" for `setDownloadBehavior`
(`BrowserHandler::DoSetDownloadBehavior`).

Decision A (the manager, 2026-12-09): the job takes its file from the network at its existing `Fetch` hold, at the
response stage, and fails the request, so Chrome starts no download and asks no path. Measured on Linux (Chromium 156, a
private context, 2026-12-09): `Fetch.takeResponseBodyAsStream`, `IO.read` and `Fetch.failRequest` with `Aborted` at the
response stage of a navigation to a file with `Content-Disposition: attachment` gave the whole body, no
`Page.downloadWillBegin` and no file. A link with `download` pauses at the same Document hold; Chrome then reports a
download that ends `canceled` at once, and asks no path (`DownloadTargetDeterminer::DoRequestConfirmation` asks only for
a download in progress).

What changes in the contracts (texts first, for the daemon lead's OK; the code after it):

- **C11.** The job window item: the rule of Chrome's copy takes only a download that Chrome started. The new item "A
  job's download": the cause, the read at the hold, the model's pass of these calls, `download_not_held`, and the limit
  that a cancel does not close a Save panel.
- **C13.** The capture takes the first download that comes to its hold, and each other one is failed at the hold or
  cancelled; the new paragraph "The job's download from the network" (the hold of the job's own tabs only, which
  responses are downloads, the read into the job's folder, the name, the limit with `file_too_large`,
  `download_not_held`, the 2 s of a taken URL, the limits, both boxes); the order and the copies at the job's end;
  `linkedin.profile-pdf`'s capture also takes `application/pdf`; the new failure code `download_not_held` (no pause)
  right after `download_timeout`.
- **agentwatch's side, at the pin that carries the code.** The "Triggered jobs" page and `agentwatch jobs` show
  `download_not_held` with C13's meaning, and the test that reads the pinned `vocab.ts` and C13 holds it.

What the next Mac run checks (the harness's version 3): in each download step, which download UI came (a Save panel as a
sheet, a panel of its own, the bubble, or none, from the window list's layers and owner), the Chrome item's state (no
item, or `canceled` at once for a link with `download`), and that the file landed in the job's folder with its size; no
window of the test Chrome comes on the screen; `endDownload` runs. Not settled: why `open3`'s create failed (perhaps
the private context that the waiting item held); with A no item waits.
