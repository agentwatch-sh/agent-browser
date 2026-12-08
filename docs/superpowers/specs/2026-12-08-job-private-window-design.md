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
