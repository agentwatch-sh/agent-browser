# Triggered jobs in a private window: no trace of the job's pages

Status: a draft for review by this repository's lead, then by the daemon lead and the manager (2026-12-08). No code.
The facts come from agent-browser main `68c000ea` (C11, C12, C13, `src/service/jobs/`), chrome-extension main
`cc3705c` (`docs/protocol.md` C4, C5, C10; `agent/act.js`, `agent/fetch-window.js`, `agent/manifest.json`; read only),
and the manager's read-only check of the LinkedIn retry on the Mac Studio (2026-12-08). A mark (A) names a fact of
Chrome that no text of the two repositories measured: the build's Linux test or the re-check run (section 8) confirms
it.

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
5. The copies that the two LinkedIn jobs left on the Mac Studio go once, by a removal while the agent Chrome is stopped
   (section 6, option C), if the operator agrees.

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
  `incognito` `true` and `focused` `false`. The receiver checks the scope's list, checks
  `chrome.extension.isAllowedIncognitoAccess`, ends a left job window, refuses while any incognito tab is open or
  Chrome still holds the private context (the probe of store `"1"`), and keeps the keys `job:<windowId>` and
  `jobtab:<id>` in the copy, as for the act window. The act's work, the fetch's work and the job's work run in one
  chain of the receiver, so only one private window is open at a time.
- **The job tab is an agent tab of the job's scope in a private window.** It gets its scope rule (the kind's sites; no
  rule 78), its `bridge.tabScope`, the eager attach and the hold, as an agent tab of the default context. A popup of a
  job tab is a job tab and takes its scope (C10's popup rule). Only the job's connection is in the scope
  `jobs/<kind>`, so no other client sees the tab. The model shows the tab to the job's connection in its one browser
  context (C11), as today. So C13's capture rules (the hold of a popup's first request, the frames' auto-attach) stay
  as they are.
- **The cookies in: `job_cookies`** (C4, a new request of channel `main`): `{"op":"job_cookies","tab":<job
  tab>,"domain":"<site>"}` -> `{"count":<n>}`. It has `pay_cookies_copy`'s rules: a domain with a dot and no IP
  literal; the default store `"0"` read for the domain and its subdomains, partitioned or not, httpOnly included; each
  cookie written into the job tab's store, a host-only cookie still host-only; the answer holds a count only, never a
  name or a value. The model sends it for each of the kind's sites (`linkedin.com` for `linkedin.profile-pdf`) after
  the window opens and before it answers the job's `Target.createTarget`, so before the job's navigation. A copy that
  fails ends the job `browser_error`.
- **The downloads.** While a job tab is open and no act tab and no fetch tab is, `downloads.search` gives the
  incognito items and `downloads.cancel` takes them, so C11's rule removes Chrome's copy of the job's file as today.
  The fetch window's download cancel gets a second exception: while a job tab is open and no fetch tab is, it cancels
  none.
- **The end: `job_end`** (C4), with `fetch_end`'s rules: it closes each job tab (each tab of a job window, each job
  popup, each tab of a key `jobtab:<id>`) in one item of the removal queue, then the keys leave the copy. While a job
  tab stays open, the answer is `job not closed`; else `{"closed":<n>}`. The service sends it at the end of each job
  that opened a window, also after an error, once more after 500 ms when it fails, at most 20 s in all. The job's scope
  then ends as today (C13, `end_scope`). A link change and the worker's start end a job window too (the start's sweep,
  as for the act and the fetch).

**What the job's tab may do there.** C13's rules for the job's tab stay: the same script, the same clicks, the same
download capture, one download per job, the same failure codes. The tab's `Page.resetNavigationHistory` before its
close can stay; it does no harm.

**The download capture in a private window.** Known from the texts: the private context shares no cookie, storage,
cache or history with the agent's tabs, and Chrome drops it when its last private window closes (C10). Not measured in
either repository (A): Chrome's download history writes History's `downloads` and `downloads_url_chains` rows only for
the default context. A private context's download items stay in memory, and they go with the context. Chrome saves
the file itself into the profile's downloads folder as for any download (A), so C11's rule for Chrome's copy stays.
The Linux test and the re-check run must confirm 0 rows. A consequence: C13's limit "The job's item in Chrome's
download list stays" goes, because the item lives only in the private context's list.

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
point 4).

**No fallback.** When the job window cannot open (no incognito access, a failed copy), the job ends `failed` with
`browser_error`, and the kind does not pause. The job never runs in a window of the default context: that would leave
the traces again.

## 4. The one private window, the screen and the old cleanup

- **The lock.** All private windows of one Chrome share one context, so the service's one lock of the sign-in act,
  PageFetch and the card payment (C11, "The one private window") holds the job too. A queued job whose turn has come
  waits `private_window` (a new last reason of C13's wait reasons, end unknown) while another private window is open,
  also a private window of the operator. From its start the job holds the lock until `job_end` answers. With C12's
  repo profiles the job runs in the profile `jobs`, whose Chrome has its own private window, so no agent's act or
  fetch waits for it.
  The order and the act's wait: open point 3.
- **The screen.** On the Linux server the job window takes the place of today's job window (one window per page, C11),
  with `focused` `false`, on the Chrome unit's own display. On a Mac today's job tab is a background tab of an existing
  window, so nothing comes in front (C13's O30). A new window can come in front there: open point 1.
- **The old cleanup.** The service writes no new session mark (`sessions-mark.json`, `sessions-mark-jobs.json`) before
  a job's tab. The removal stays for a mark that is left, so the Mac Studio's left mark still removes its `Sessions`
  files and HTTP cache at the agent Chrome's next end. O25's write of `history.saving_disabled` and the wait
  `browser_restart` go with this change (open point 2).

## 5. The manager's two points, per box

| Box | (a) How the receiver is installed, and a new warned permission | (b) Incognito access |
| --- | --- | --- |
| The Linux server | Google Chrome from the tools folder installs the pinned packed CRX through Chrome's external extensions file (C12, the agent package); the entry is in `Default/Preferences`. A new warned permission arrives with a new CRX at a Chrome start. For an extension from the Chrome Web Store, Chrome disables it at an update that raises its warnings until a person approves (a permissions increase); whether Chrome does the same for an external-file install is not measured (A). chrome-extension's rule since `storage` and `webRequest` is to add only permissions that raise no warning, so that no CRX update is a privilege increase. No person sees chrome://extensions on this box, so a disabled receiver stops every agent's browser until the operator acts | The service writes `extensions.settings.<receiver ID>.incognito` `true` into `Default/Preferences` before each Chrome start. The access check reads it at each adoption and link-up and names a missing access in `operator_text`. PageFetch and the sign-in act use it today |
| The Mac Studio | Google Chrome loads the receiver only by the operator's Load unpacked (`location` 4) of `<state>/agent-package/`, or of `agent-package-blanket/` for the agent template, which the repo profiles and the profile `jobs` copy (C12). The service writes those folders with the same files and bytes as the pinned CRX, so a Mac cannot have another permission set without a second package and pin. Chrome grants an unpacked extension's permissions at each load with no prompt (A) | The entry is in `Default/Secure Preferences`, which the service cannot write: only the operator's switch 'Allow in Incognito' gives it. The Load unpacked sentence includes that step, and the template's set-up waits for `incognito` `true`. The access check logs the result; the re-check reads that line first |
| The MacBook | As the Mac Studio | As the Mac Studio |

So a `history` permission adds the warning "Read and change your browsing history" in place of the `tabs` warning (A).
That can disable the receiver on the Linux server, and the package cannot differ per box. The job window needs no new
permission: its new ops use `cookies`, `downloads` and `tabs`, which the manifest has.

## 6. The one-time removal on the Mac Studio

What stays from the two LinkedIn jobs: History's `downloads` rows (with their `downloads_url_chains` rows), 2 rows of
`Favicons`, and 4 hits in `Sessions`. The left session mark removes the `Sessions` files and the HTTP cache at the agent
Chrome's next end, with no new act (section 4). The options for the downloads rows and the favicons:

| Option | What it removes | Cost and limits | Who decides |
| --- | --- | --- | --- |
| A. `chrome.downloads.erase` of the two items while Chrome runs (permitted today; a narrow new C10 op of one item by id, or the operator's "Remove from list" in the agent Chrome's chrome://downloads), and the favicons stay | The two items with their History rows (A) | No stop. The 2 favicon rows stay: Chrome removes a favicon mapping when it expires the page's history, and these pages have no history row, so they can stay for a long time (A) | The manager for the erase (only the jobs' items); the operator for the favicons' limit |
| B. `chrome.browsingData.remove` (permitted today) with `since` the first job's start, `downloads` and `history` | Every download item since then, of every session; the history since then (none: history saving is off); the last session's restore data and the closed-tab list of all sessions | The favicons likely stay: the removal finds pages by their visits, and these pages have none (A). With no `since` it removes the profile's whole history and its favicons, of every session | The operator (other sessions' data) |
| C. A removal while the agent Chrome is stopped and nobody uses it (recommended) | With `sqlite3`: the `downloads` rows whose `referrer` or `tab_referrer_url` is a job's profile page, their `downloads_url_chains` and `downloads_slices` rows, and the `Favicons` `icon_mapping` rows of those pages (the site's icon itself has no page URL and stays). The left mark removes `Sessions` and the cache at the same stop | One stop of the agent Chrome at a moment with no session, and a hand edit of two Chrome files. Each file is copied first (mode 0600, outside the profile); the copy holds the same traces, so it goes as soon as the next start works. No new permission, no code, no other session's data | The operator (a stop and an edit of the agent profile); the manager picks the moment and runs it |
| D. The `history` permission and `history.deleteUrl` | The favicons and history of the two pages (A) | Ruled out by section 5 | — |

Recommendation: C. It is the only option that removes all three stores exactly, with no other session's data, no new
permission and no file edit while Chrome runs. If the operator does not want a stop or a hand edit, A, with the two
favicon rows as a stated limit.

## 7. Contract changes, split of work and build steps

**chrome-extension (receiver; this repository's lead).** C4: `job_cookies`, `job_end`, the hello's feature `job`. C5:
the job tab's rules (its scope rule; its popups join; the guard as for an agent tab). C10: the job window, the job tab
as an agent tab in a private window (the eager attach, the hold, `bridge.tabScope`), the downloads ops of a job's
items, the fetch cancel's second exception, the one chain of private windows, the copy's keys, the start's sweep. The
vector `test/vectors/job.json`. A new receiver version and its packed CRX. No manifest permission change.

**agent-browser (this repository).** The pin of that receiver. The model: a job connection's `Target.createTarget`
sends `windows.create` with the mark `job`, then `job_cookies` for each of the kind's sites. The jobs engine: `job_end`
at each end, the lock, the wait `private_window`, no new mark. Texts: C13 (the kinds of v1: the job window, the copies
at the job's end, the wait reasons, the jobs profile's mark, O25 and O30; the one-at-a-time rule waits for `job_end`),
C12 (the session files' item: a left mark only; the history item per open point 2; the access check's `<needs>` adds
"triggered jobs need incognito access"), C11 (the one private window holds the job; the model's job window; the job
tab's downloads).

**agentwatch (the daemon lead).** The review and the OK of the C4, C5 and C10 changes and of C11, C12 and C13. The
"Triggered jobs" page and the CLI show the wait reason `private_window`. The decision of open point 3.

**Build steps.**

1. The contract texts in both repositories, one change each, and the daemon lead's OK before a merge.
2. The receiver, with its vector tests and a Linux test on a harness Chromium (never the operator's agent browser).
3. agent-browser: the model, the engine and the pin, with the fake receiver. A Linux harness test: a local site serves
   a page and a file; a job in the job window, with no write of `history.saving_disabled`. After the job, and again
   after the harness Chrome's end, a fixed-string search of `History` (`urls`, `downloads`, `downloads_url_chains`),
   `Favicons`, `Sessions/` and `Cache/Cache_Data/` finds no URL of the site; the site's cookies were in the job's
   context; a cookie that the site set during the job is not in the default store.
4. The release and the deploy to the boxes, by the merge rule.
5. The re-check run (section 8).
6. The one-time removal (section 6), after the operator's choice.

## 8. The re-check run (one, on the Mac Studio; the manager, read only)

1. The service's log line says that the receiver has incognito access in the agent profile; else the operator's switch
   comes first.
2. While another agent session's MCP connection is open (Gap 1's case), an approved caller sends one
   `linkedin.profile-pdf` job, and a second one 2 minutes later.
3. Both PDFs arrive. No window comes in front and no focus changes (or the result of open point 1). No incognito tab
   stays after each job. An agent's LinkedIn page in the default context still shows the signed-in view after them.
4. At least 60 s after the second job's end, and again after the agent Chrome's next end: read-only copies of
   `Default/History` (`downloads`, `downloads_url_chains`, `urls`), `Default/Favicons`, `Default/Sessions/`,
   `Default/Cache/Cache_Data/` and the downloads folder hold 0 hits of the two jobs' profile pages (a fixed-string
   search). Chrome's copy of each PDF is gone from the downloads folder.

## 9. Open points

| # | Point | Recommendation | Who decides |
| --- | --- | --- | --- |
| 1 | A new window on a Mac can come in front (C13's O30: no window in front on the box with the operator's screen). The Mac's act window is on the screen for its seconds | On a Mac, `windows.create` with `state` `minimized` and `focused` `false` (A: no front, no focus change; the page is hidden as today's background tab). A short unattended Mac measurement with a throwaway Chrome profile comes before the build; it also records what the Dock shows. If a minimized window still comes in front, the operator chooses: on the screen for the job's seconds, as the act, or jobs only on a box with no operator screen | The operator; the manager arranges the measurement |
| 2 | O25's write of `history.saving_disabled` and the wait `browser_restart` protect nothing with the job window. They stop every agent tab's history in the shared profile, and `browser_restart` waits for a moment with no client, as Gap 1 did | Remove both in this change. The Linux harness test runs with that write off and must find 0 `urls` rows. The give-back of the kept value (`history-pref.json`) stays | This repository's lead, with the daemon lead's OK |
| 3 | The order of the one private window, and the act's wait: an act waits at most 60 s, a card payment 60 s, and a job holds the window up to 120 s and its end's 20 s | An act and a card payment come first and wait for a running job's longest hold (140 s), as an act waits for a running fetch; fetches and jobs then go in the order they asked | The daemon lead |
| 4 | The cookies that the site sets during a job are dropped. A site that renews its sign-in cookie at a page load and ends the old one would sign the agent profile out | Accept for `linkedin.profile-pdf`; the re-check's two jobs and the agent's page after them answer it. Each new kind's review (A1) states whether its site's sign-in survives the drop | This repository's lead |
| 5 | The one-time removal on the Mac Studio | Option C; else A, with the two favicon rows as a stated limit | The operator |
