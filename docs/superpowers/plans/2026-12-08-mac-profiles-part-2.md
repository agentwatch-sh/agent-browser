# Per-repo profiles, part 2 (the Mac) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** on a Mac each repo's sessions use an agent Chrome of their own: one more `open -n -g` instance of the
operator's Google Chrome app for each repo profile, with the receiver from one agent template, one give-back watcher for
every agent Chrome, and starts that the daemon's gates hold.

**Architecture:** part 1's registry, keys, paths, links, models, cap, idle stop and seed stay. A new `MacProfileChrome`
(from `BlanketChrome.startMac`) takes the place of `ProfileChrome` on the Mac, behind part 1's `ProfileChromeView`; its
folder starts with a copy of the blanket template's two preference files (`src/service/blanket/template.ts`), now the
Mac's agent template. One `GiveBackSet` feeds one osascript watcher (`src/watchback.ts`) through
`give-back-agents.json`. `starts_held` is a `config` key that the service reads before each start at a use.

**Tech Stack:** TypeScript on Node (`node --test`, `tsc --noEmit`), Google Chrome through `open -n -g`, JXA through
osascript, libSystem's process reads (`src/service/mac.ts`). Every test runs on the Linux server with fakes.

**Spec:** `docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md` ("the design", approved 2026-12-08),
sections 1 to 5, 8 to 10, 11 (steps 1, 2, 4, 5, 6) and 12 part A. Also, in the same folders: part 1's design
`2026-12-04-per-repo-profiles-design.md` (sections 4, 5, 11) and plan `2026-12-04-per-repo-profiles-part-1.md`, and
`2026-11-26-blanket-profile-mac-design.md` (13.2, 13.3, 13.5). Task 1's texts hold over the design where they differ.
Part 3 (the travel: steps 3 and 7 to 10) is a later plan.

## Global Constraints

- Part 1's rules stay: repo mode by `max_profiles` 1 to 64 (agentwatch's default `null`; the operator sets 3 on both
  Macs, Q2), `<state>/profiles/<key>/` (0700), the keys, the socket rule, the link's peer check, the cap's text with
  `Retry-After: 60`, `idle_stop_minutes`, `seed.json` and the grant.
- The Mac's start and receiver are C12's pair 11 of Task 1 (the design, 5.1 and 5.2). No Xvfb, no X pointer; on the
  Mac the service never writes an extension key and never `Secure Preferences`.
- Values: the hello wait 30 s, the 15 s note, one re-seat for each start, the pin's wait while a Chrome loads
  `agent-package-blanket`, `give-back-agents.json` (atomic, mode 0600, read each second), and
  `starts_held: null | {"gate":"quiet"|"battery","until_ms":<int>|null}` behind the hello feature `starts_held`.
- Under `node --test` nothing runs `open`, osascript, a real Chrome or tmutil (the `underNodeTest()` guards stay).
- Part 3's doors stay open: a `GiveBackSet` member can be a travel's Chrome; `starts_held` holds a travel's start too.
- Contract texts merge only after the daemon lead's explicit OK: this repository's lead sends all of Task 1's pairs
  (C4 too) before the merge. Task 1 merges first, each later task after it.
- Repo text: no board IDs, no box names, no login name, no home path. A code comment only for what the code cannot show
  (a limit, an invariant, a trap, a link to a design section); never what the code does or why.
- Builders: native subagents, at most two at once. Each task: one review, one fix round, one narrow re-check, then the
  full suite once under both test locks (the shared outer lock first) with `timeout -k 60 3000 npm test`. No tool
  credit in a commit message; no commit skips its hooks.

## Review Focus

- Two agent Chromes take the front in turn (profile A's popup, then B's) while the operator's app was in front: each
  give-back goes to the operator's app, and no `asked=` line names an agent Chrome's pid (Task 2).
- A Chrome update between two starts: a profile whose `Last Version` differs, or a new copy whose template has an older
  `Last Version`, opens its window and logs why; one profile's 15 s note leaves another's quiet start (Task 4).
- The operator quits one profile's Chrome (Command-Q) during its agent's request: only that profile's connections end,
  `stopped` has the reason `exit`, its pid leaves the watcher's set, and the next use starts it (Task 4).
- The template is set up again, or goes at an off read, while profile Chromes run: they run on with their own copies;
  only a later first start or re-seat reads the new template; the pin waits while one of them runs (Tasks 4, 5).
- `starts_held` comes while a start at a use waits for its hello, then ends: that start finishes, a new start meanwhile
  gets the 503, and after a `config` with `null` the next request starts at once, with no 10 s hold-off (Task 6).

## Order and parallel work

| Task | Design step | Needs merged first | Can run beside |
| --- | --- | --- | --- |
| 1. The contract texts | 1 (part 2 only) | none | Task 2 |
| 2. One give-back watcher | 2 | Task 1 (for the merge only) | Task 1 |
| 3. The agent template | 4 | Task 1 | Task 6 |
| 4. The Mac profile Chrome | 5, part a | Tasks 2, 3 | Task 6 |
| 5. Repo profiles in the Mac's service | 5, part b | Task 4 | none |
| 6. `starts_held` | 5, part c | Task 1 | Task 3 or 4 |
| 7. The jobs profile and the seed on the Mac | 6 | Task 5 | none |

Each task is one branch from `main`, mergeable on its own. The Mac live check (the design's 12, part A) comes after
Task 7, because its M10 needs the jobs profile.

## Open points for this repository's lead (each with a recommendation)

1. **`starts_held`'s 503 and its edges** (the design fixes the field and that the text names the gate and its end).
   Recommended: `The agent browser starts no browser in a quiet window; try again after <HH:MM> UTC.` with
   `Retry-After` the seconds to `until_ms` (at least 1), and `The agent browser starts no browser while this Mac runs
   on its battery at 25% or less; try again when it runs on power.` with `Retry-After: 60`. A bad value keeps the hold
   and is logged. A `start` of `kind: token` is held (as the start hold holds it); a triggered job is not (C13's gates).
2. **How `status` names a waiting pin** (5.1). Recommended: no new key; one `operator_text` sentence:
   `The agent extension <version> waits: this Mac's agent Chromes load it from one folder, and the service writes it
   when none of them runs.`
3. **The template's sentence and button in repo mode** (the label is the daemon lead's, N1). Recommended: today's
   `none` sentence with the incognito step, also in repo mode while the template is `none`; the label stays
   `Set up blanket profile` until the daemon lead names one; the blanket Chrome's own texts stay.
4. **`<state>/profiles/` on the Mac** (5.5, O12). Recommended: an exclusion that cannot be added or read is a cause of
   the whole box (fail closed, as C13's job store); Spotlight by `.metadata_never_index` only (part 1 fixes the name;
   the job store also has a `.noindex` name); part A's live check reads both.
5. **The event of a profile's version stop** (the design: "by the blanket Chrome's rule"). Recommended: `stopped`
   `idle` (no use then; the next use starts the new version).
6. **C4's pair.** Recommended: it goes with the others for the daemon lead's OK, and the receiver's lead commits it in
   chrome-extension (text only, no receiver change, no release). No task here edits that repository.

### The lead's answers (2026-12-08)

1. As recommended: the two texts, `Retry-After` the seconds to `until_ms` (at least 1) for the quiet window and 60 for
   the battery; a bad value keeps the last hold and logs no value; a `start` of `kind: token` is held; a triggered
   job is not (C13's gates hold it).
2. As recommended: no new key; the one `operator_text` sentence.
3. As recommended: today's `none` sentence with the incognito step, also in repo mode; the label stays until the
   daemon lead names one.
4. As recommended: fail closed (the box's cause); `.metadata_never_index` for Spotlight; part A reads both.
5. As recommended: `stopped` with the reason `idle`.
6. The lead commits the C4 pair in chrome-extension, in the same branch as the receiver's storage export (which
   changes C4 too), so the daemon lead gives one OK on C4.

---

### Task 1: The contract texts of part 2 and their tests

**Files:**
- Modify: `docs/contracts/C11.md`, `C12.md`, `C13.md`; `test/contracts-c11.test.ts`, `-c12.test.ts`, `-c13.test.ts`

**Interfaces:** these sentences are what Tasks 2 to 7 and the daemon lead build to. Each Old is a unique fragment of
its file (line breaks not shown); its New replaces it. Each `<open point N>` gets the lead's answer before this task
starts. C12's pair 16 changes a sentence that a test pins to the code: Task 3 applies it with its code.

**C12** (20 pairs):

1. Old: "The service's hello has it on Linux only, and only in the hello on the control door, as `blanket_scope`."
   New: "The service's hello has it on Linux and on the Mac, and only in the hello on the control door, as
   `blanket_scope`."
2. A new item after it: "- The feature name `starts_held` (the Mac profiles design, 5.6) joins that list too: the key
   `starts_held` of `config` (the starts that a gate holds, below). The service's hello has it on Linux and on the
   Mac."
3. Old: "`pagefetch_starts` and `mac_quiet_start` also come only in the hello on the control door." New:
   "`pagefetch_starts`, `mac_quiet_start` and `starts_held` also come only in the hello on the control door."
4. The row `config`, after "(the repo profiles, below)." of its `max_profiles` sentence: "With the feature
   `starts_held`, `starts_held` holds each start at an agent's use while a gate of the daemon holds (the starts that a
   gate holds, below)."
5. A new item after "The start hold.": "- The starts that a gate holds (the Mac profiles design, 5.6). With the feature
   `starts_held`, `config` takes `starts_held` as data: `null`, or `{"gate":"quiet"|"battery","until_ms":<int>|null}`.
   `gate` names the daemon's gate that holds (a quiet window, or the battery at 25% or less), and `until_ms` is its end
   in ms since 1970 (UTC), or `null` when its end is not known. A `config` with no such key holds nothing. While it is
   not `null` the service starts no Chrome at an agent's use: no profile's, no shared profile's and no blanket
   Chrome's. Running Chromes and their connections stay, and their requests pass. Such a request gets C11's 503 of
   `starts_held` at once. It never holds the operator's `start` or send (`import`). <open point 1: a `start` of
   `kind: token`, a triggered job, a bad value>. With the feature the daemon sends no `control: false` for its gates:
   `control: false` then means only the operator's Stop (the start hold, above). `test/vectors/control.json` has
   `startsHeld`: a `config` of each form and the 503 of each."
6. Old: "when it has this part, on Linux only, and only while the receiver" New: "when it has this part, on Linux and
   on the Mac, and only while the receiver".
7. Old: "The external extensions file installs the receiver in each profile, and each start waits up to 30 s for the
   receiver's hello on the profile's link (the agent package, above)." New: "On Linux the external extensions file
   installs the receiver in each profile, and on the Mac the copy of the agent template does (the repo profiles on the
   Mac, below). Each start waits up to 30 s for the receiver's hello on the profile's link (the agent package, above)."
8. Old: "on the copy's Chrome: the shared profile's Chrome on the unit's Xvfb, which the service starts for the copy
   only and stops after it." New: "on the copy's Chrome: the shared profile's Chrome (on Linux on the unit's Xvfb, on
   the Mac through `open -n -g` with its window behind the front app), which the service starts for the copy only and
   stops after it. On the Mac the copy's private window needs the shared profile's 'Allow in Incognito' (the Mac,
   below): without it the copy fails."
9. Old: "`ready` (its Chrome and its Xvfb run)" New: "`ready` (its Chrome runs, and on Linux its Xvfb)".
10. Old: "Each is `null` while that does not run." New: "Each is `null` while that does not run, and on the Mac
    `display` is always `null`."
11. A new item after "The stops.": "- The repo profiles on the Mac (the Mac profiles design, part 2). On the Mac each
    profile's Chrome is one more instance of the operator's Google Chrome app (or of the app of `chrome_bin`), started
    as the blanket Chrome on the Mac (above):
    `open -n -g -a <app> --args --user-data-dir=<state>/profiles/<key>/profile`, the agent Chrome's flags on the Mac,
    the four flags of the profile's own address proxy before the config's `chrome_args`, then `--no-startup-window` or
    `about:blank` (the Mac, below). The service finds its main process within 15 s, checks that its arguments hold each
    flag of this start's address proxy exactly (else it stops that process), and holds it by pid and start time; the
    proxy's peer check reads only that Chrome's own processes. It has no Xvfb and no X pointer. Its receiver comes from
    the agent template (the blanket template, above): at the profile's first start (no `Default/Secure Preferences` yet)
    the service copies the template's two files into it, as the blanket copy. Before each start it writes into
    `Default/Preferences` the downloads folder, no password saving, no leak check and no autofill, and for `jobs`
    `history.saving_disabled`; never an extension key, and never `Secure Preferences`. While the template is not
    `ready`, each start of a profile's Chrome fails with
    `this Mac's agent template is not set up; the Browser pane gives the steps`, and the service stays in repo mode.
    When a start gets no hello in 30 s and the profile's receiver entry is turned off, missing, or of another folder,
    the service stops that Chrome, copies the template's two files into the profile again, writes its keys and starts it
    once more: its cookies, site storage, history and the receiver's storage stay; its site settings, zoom and site
    engagement go. When that start gets no hello either and its entry is again turned off, missing or of another folder,
    the template goes (`blanket_template` `none`), and the start fails with that sentence. Each profile's Chrome loads
    `<state>/agent-package-blanket/`. The quiet start (the Mac, below) holds for each profile on its own, with that
    folder and, for a profile with no `Last Version`, the template's `Last Version` in its place; each profile has its
    own 15 s note. A profile's Chrome stops for a newer version of the operator's Chrome by the blanket Chrome's rule,
    at a moment with no use (<open point 5>); its folder stays. An end that no stop of the service caused (the
    operator's quit, a crash) sends `stopped` with the reason `exit`, as on Linux. The reasons of a failed start include
    `the repo's Chrome did not come up on its profile within 15 s after open` and
    `the repo's Chrome did not get its address proxy's flags`. On a Mac the cap and the idle stop bound the Chromes: no
    memory guard runs there. `<state>/profiles/` holds `.metadata_never_index` and has a sticky Time Machine exclusion,
    as the job store of the triggered jobs (<open point 4>)."
12. Old: "`browser.max_profiles` (an integer; the default 6 on Linux)" New: "`browser.max_profiles` (an integer; the
    default 6 on Linux; on a Mac `null` by default, so the operator's whole number turns repo mode on there: 3 on both
    Macs, the operator's answer of 2026-12-08)". Old: "the memory guard on each profile's pid; the live view and the
    recording on the profile's display;" New: "the memory guard on each profile's pid (Linux with systemd only); the
    live view and the recording on the profile's display (Linux); on a Mac the set-up button of the agent template and
    its status line (<open point 3>), and `starts_held` from the quiet gate and the battery gate, with no
    `control: false` for a gate (the starts that a gate holds, above);"
13. Old: "So the operator loads the receiver once into the blanket template, a profile at
    `<state>/blanket-template/profile`, and each blanket folder starts with a copy of two of its files." New: "So the
    operator loads the receiver once into the blanket template, a profile at `<state>/blanket-template/profile`, with
    'Allow in Incognito', and each blanket folder starts with a copy of two of its files. It is the Mac's agent
    template: each repo profile's folder there starts with the same copy (the repo profiles on the Mac, below)."
14. Old: "before each set-up and each blanket start, while no blanket Chrome and no set-up Chrome runs." New: "before
    each set-up, each blanket start and each start of a repo profile's Chrome, only while no Chrome that loads it runs
    (the blanket Chrome, the set-up Chrome, a repo profile's Chrome): a new pin waits until then, and <open point 2>."
15. Old: "`location` 4 and no disable reason, `extensions.ui.developer_mode` is `true`," New: "`location` 4, no
    disable reason and `incognito` `true` (the operator's 'Allow in Incognito'), `extensions.ui.developer_mode` is
    `true`,".
16. (Task 3) In the `none` and the `setting_up` sentence each. Old: "(Command-Shift-G in that dialog takes a path).
    Load no other extension there." New: "(Command-Shift-G in that dialog takes a path), then click Details of the
    agent extension and turn on 'Allow in Incognito'. Load no other extension there."
17. Old: "while `blanket_template` is `none` and a local item of `set_sessions` has `"blanket": true`:" New: "while
    `blanket_template` is `none` and a local item of `set_sessions` has `"blanket": true`, or while the service runs
    repo profiles (<open point 3>):".
18. Old: "`Developer mode is off`," New: "`Developer mode is off`, `the extension has no access in Incognito`,".
19. Old: "with the give-back guard of a start and a give-back watcher while it runs." New: "with the give-back guard of
    a start; while it runs, its pid is in the set of the service's one give-back watcher (the Mac, below)." Old: "as
    after a crash on Linux, and the give-back watcher ends." New: "as after a crash on Linux, and its pid leaves the set
    of the give-back watcher." Old: "The give-back watcher runs for as long as the agent Chrome runs." New: "One
    give-back watcher runs for the service while an agent Chrome runs on the Mac: the agent Chrome, the blanket Chrome,
    each repo profile's Chrome and the copy's Chrome of a seed. It reads `give-back-agents.json` in the state folder
    each second: the pid and start time of each agent Chrome that runs, which the service writes (atomic, mode 0600)
    at its own start and at each start and stop of an agent Chrome. A front app whose pid is in that set and that runs
    the app's bundle is an agent Chrome: the watcher never gives the front back to it, and a click on the window of any
    agent Chrome is the operator's. The service ends the watcher when the set is empty."
20. Old: "and its part has no 15 s note." New: "and its part has no 15 s note. Each repo profile's Chrome on the Mac
    has the rules of this item on its own (the repo profiles on the Mac, above)."

**C11** (3 pairs):

1. A new item after the item of `browser.control: false` (it ends "the self-contained design, section 14)."): "- With
   C12's `starts_held` (a quiet window or the battery gate of the daemon: C12, the starts that a gate holds), a request
   that would start a Chrome at a use gets 503 <open point 1: the text> at once, with no start: an upgrade of the agent
   door, a tool call of the MCP path at step 8, and a call of `PageFetch` with the feature `pagefetch_starts`. A
   request whose Chrome runs passes, and no connection closes. It is no use."
2. Old: "- The input stage. Each profile's model has its own input lock, X pointer, clipboard and display. So the
   pointer paths stay on in each profile, and the input of one repo never lands in a window of another repo." New:
   "- The input stage. Each profile's model has its own input lock, and on Linux its own X pointer, clipboard and
   display. So on Linux the pointer paths stay on in each profile, and the input of one repo never lands in a window of
   another repo. On the Mac there is no X pointer, no pointer path and no paste, as in the main model there: every
   input goes to that profile's Chrome at once."
3. A new last item of the repo profiles: "- The Mac (the Mac profiles design, part 2). Each profile's Chrome on the Mac
   is one more instance of the operator's Google Chrome app (C12, the repo profiles on the Mac). One window per page
   (above) holds in each instance as on the Mac: a page opens as a tab, and in a window with `focused: false` when that
   Chrome has no normal window. No call gives a window the focus; the service's one give-back watcher takes back a
   front that a Chrome takes by itself (C12, the Mac). The Dock shows one Chrome icon for each running instance: the
   cap bounds them, and the idle stop removes them. Each profile's address proxy admits only a socket of that Chrome's
   own processes, as the blanket Chrome's on the Mac. While the Mac's agent template is not set up, a use gets C12's
   503 of a failed start:
   `The agent browser could not get ready: this Mac's agent template is not set up; the Browser pane gives the steps.`"

**C13** (2 pairs):

1. A new item after "- The copies at the job's end (the kinds of v1, above) concern the downloads folder and History of
   the profile `jobs`.": "- On the Mac (the Mac profiles design, 5.7) the profile `jobs` starts from the agent
   template, as each repo profile there (C12, the repo profiles on the Mac), with the write of
   `history.saving_disabled` into its `Preferences` before each start, the rule of its session files and HTTP cache,
   and its share of the cap. It never travels to another box, and no grant names it."
2. Old: "(the operator's Stop; the daemon sends it also while a start gate holds and no Chrome runs, each quiet window
   and each battery gate)" New: "(the operator's Stop; to a service whose hello lacks C12's `starts_held` the daemon
   sends it also while a start gate holds and no Chrome runs, each quiet window and each battery gate)"; and at that
   item's end <open point 1; recommended: "C12's `starts_held` holds no job: the quiet window and the battery, above,
   hold it.">.

**C4** (chrome-extension `docs/protocol.md`, the blanket profile; the receiver's lead commits it). Old: "the blanket
Chrome's receiver is the same package, loaded unpacked from a folder of its own: the operator loads it once into the
blanket template, and each blanket folder starts with a copy of the template's preference files." New: "the blanket
Chrome's receiver is the same package, loaded unpacked from a folder of its own: the operator loads it once into the
blanket template, with 'Allow in Incognito', and each blanket folder starts with a copy of the template's preference
files. That template serves each agent Chrome of a Mac: in repo mode each repo profile's folder and the profile `jobs`
start with the same copy, so they load the same folder (agent-browser `docs/contracts/C12.md`, the repo profiles on the
Mac)."

- [ ] **Step 1: Write the failing tests.** In each test file one table in the form of `MAC_END`
  (`contracts-c12.test.ts`): `MAC_PROFILES: { file; why; old; text }[]`, a row for each pair but C12's 16 and C4; each
  `text` is in its file (`says`), and each `old` that its `text` does not hold is gone. Each earlier test or table that
  pins a replaced sentence reads it as it is now, by the file's own pattern (find them with
  `grep -nF '<old fragment>' test/contracts-*.test.ts`). A row's `why` names the design's section, never a board.
- [ ] **Step 2: Run** `node --test test/contracts-c11.test.ts test/contracts-c12.test.ts test/contracts-c13.test.ts`.
  Expected: the new rows FAIL.
- [ ] **Step 3: Apply the pairs** (not C12's 16 and C4), then run the three files again. Expected: PASS.
- [ ] **Step 4: Commit** `git commit -m "Contracts: repo profiles on the Mac, one give-back watcher, starts_held"`.
  The lead sends every pair (also C12's 16 and C4) to the daemon lead and merges only after the explicit OK.

### Task 2: One give-back watcher for every agent Chrome

**Files:**
- Modify: `src/watchback.ts`, `src/service/unit/mac-chrome.ts` (`GiveBackWatcher` goes), `src/service/service.ts` (one
  set for the unit part :784 and the blanket Chrome :719), `test/live/watchback-mac/harness.ts` (the new argv)
- Test: `test/watchback.test.ts`, `test/service-mac.test.ts`, `test/watchback-mac-harness.test.ts`

**Interfaces:**
- Produces, in `src/watchback.ts`: `AGENTS_FILE = "give-back-agents.json"` with
  `{"v":1,"agents":[{"pid":<int>,"start":<int|null>},...]}`; `watchBackArgs(bundle: string, parentPid: number,
  stateDir: string): string[]` (`["-l","JavaScript","-e",WATCH_BACK_SCRIPT,bundle,String(parentPid),stateDir]`);
  `parseWatchReady(line)` gives `{ watch; before; bundle; agents: number[]; input }`. Log lines: `watch agents=<pids>
  before=...` at the start, `agents=<pids>` at each change of the set; ends `parent-gone`, `no-input`, `usage`,
  `error` (`agent-gone` and `no-agent` go).
- Produces, in `src/service/unit/mac-chrome.ts`: `type GiveBackMember = { tick(chrome: { pid: number; start: number |
  null } | null): void; stop(): void }` (today's `watcher` shape, so `UnitPart` and `BlanketChrome` keep their calls);
  `class GiveBackSet { constructor(o: { state: string; log; bin?: string; pre?: string[]; clock?: () => number;
  retryMs?: number }); member(name: string, bundle: () => string | null): GiveBackMember; agents(): { pid: number;
  start: number | null }[]; get running(): boolean; close(): void }` (its constructor writes the empty set).

- [ ] **Step 1: Write the failing tests** in `test/watchback.test.ts` (`watchRun` gets `agents: { at: number; pids:
  number[] | "bad" | null }[]`, the file over time; `null`: no file):
  - "two agent Chromes: a take by either goes back to the operator's app, never to the other": app 500 in front, 701
    and 702 in the file; 701 takes, back to 500; 702 takes, back to 500; no `asked=701` and no `asked=702`.
  - "a click on the window of any agent Chrome of the set is the operator's": a press on 702, then 701 takes:
    `own=click`.
  - "the set comes from the file, read each second": a pid added at 3000 counts by 4000; a pid that left is an app as
    any other; no file is an empty set; a file that is no JSON object, or has `v` other than 1, keeps the last set.
  - "a pid of the set whose app is not the bundle is no agent Chrome"; "the app to give the front back to joins the
    set: it is dropped (before=0), and the next other app takes its place".
  - "an agent Chrome that quits ends nothing; the watcher ends when its node process is gone" (for `agent-gone`).
  - "the argv": the array above; a bad bundle, pid or folder throws. The other tests stay, with 701 in the file.
- [ ] **Step 2: Write the failing tests** in `test/service-mac.test.ts` (a stand-in `bin`): "one watcher for every agent
  Chrome": members `agent`, `blanket` and `profile a.b` tick three Chromes, one child runs, the file holds the three
  pids and start times with mode 0600 and is written again at each change, the last `stop()` writes
  `{"v":1,"agents":[]}` and ends the child; "a watcher that ended while the set is not empty starts again only after
  WATCH_RETRY_MS, or at once when a new Chrome joins"; "the service's start writes the empty set".
- [ ] **Step 3: Run** `node --test test/watchback.test.ts test/service-mac.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.** The script reads the file as it reads the hold files, at its start and every
  `LOOKUP_POLLS`. An app is an agent Chrome when its pid is in the set and its `bundleURL` is the bundle, also for the
  owner of the window under a press. `GiveBackSet` writes with `writeJsonDurable`; its watcher's bundle is the first
  member's that has a Chrome. `service.ts` makes one set, and its `close()` runs at the service's stop.
- [ ] **Step 5: Run** the two files, `test/watchback-mac-harness.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Mac: one give-back watcher for every agent Chrome"`.

### Task 3: The agent template

**Files:**
- Modify: `src/service/blanket/template.ts`, `docs/contracts/C12.md` (Task 1's C12 pair 16)
- Test: `test/service-blanket-mac.test.ts` (`writeLoad` gets `incognito?: boolean`, default `true`),
  `test/contracts-c12.test.ts` (the template's sentences)

**Interfaces:**
- Produces: `LoadCheck`'s `why` gains `"incognito"` (no `incognito: true` in the receiver's entry; checked after
  `dev`); `SETUP_REASON.incognito = "the extension has no access in Incognito"`; `TEMPLATE_TEXT.none` and
  `.settingUp` with pair 16's step; `TEMPLATE_START.profile = "this Mac's agent template is not set up; the Browser
  pane gives the steps"`; `profileRefusal(): string | null` (null when ready, else `TEMPLATE_START.profile`, also
  during a set-up); `lastVersion(): string | null` (the template profile's `Last Version` by `lastVersion` of
  `unit/access.ts`, only in the form `a.b.c.d`); `copyInto(profile, downloads, o?: { replace?: boolean })` (`replace`,
  for the re-seat: each file through a new temp file in `Default/`, mode 0600, and a rename; no link followed).

- [ ] **Step 1: Write the failing tests:** "the set-up waits for 'Allow in Incognito': a load with developer mode and
  no allow keeps the poll, and at 10 minutes fails with `the extension has no access in Incognito`; with the allow it
  is ready"; "a template of today (no allow) reads `none` at the service's start, and a blanket start fails with the
  template's text"; "the copy's Secure Preferences is the template's, byte for byte, with the allow";
  "profileRefusal() while not ready and during a set-up, null when ready"; "lastVersion(): `158.0.8127.37` as it is;
  no file, a longer text or another form: null"; "copyInto with replace: both files new with mode 0600; a link in
  place of `Default/Preferences` is replaced as a link, and its target keeps its bytes"; and the sentences' test: C12
  holds each `TEMPLATE_TEXT` sentence with the step, and its list holds the new reason.
- [ ] **Step 2: Run** `node --test test/service-blanket-mac.test.ts test/contracts-c12.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, apply pair 16 to C12, and run the same files. Expected: PASS.
- [ ] **Step 4: Commit** `git commit -m "Mac: the agent template needs 'Allow in Incognito'"`.

### Task 4: The Mac profile Chrome

**Files:**
- Create: `src/service/profiles/mac-chrome.ts`, `src/service/blanket/package-folder.ts`
- Modify: `src/service/profiles/chrome.ts` (its folder steps as an exported `makeProfileFolders(paths, uid, o: {
  xauth: boolean })`), `src/service/profiles/part.ts` (the hooks below), `src/service/unit/unit.ts`
  (`macBlanketLaunch` :1026 takes `o?: { quiet?: boolean }`), `src/service/unit/mac-chrome.ts`
  (`macVersionStop(procs, app, pid, profile, state, who, disk?)`, which `blanketVersionStop` calls),
  `src/service/blanket/mac-start.ts` (`findMacMain` names its Chrome), `src/service/package/crx.ts`
- Test: `test/profiles-mac-chrome.test.ts` (new; `test/fake-unit-world.ts` and the fake `open` of
  `test/service-blanket-mac.test.ts`), `test/profiles-registry.test.ts`

**Interfaces:**
- Consumes: Task 2's `GiveBackMember`; Task 3's `profileRefusal`, `copyInto`, `lastVersion`, `markOff`,
  `packageFolder`.
- Produces, in `src/service/profiles/mac-chrome.ts`: `MAC_PROFILE_FLAGS_TEXT = "the repo's Chrome did not get its
  address proxy's flags"`; `MacProfileChromeDeps = { key; paths: ProfilePaths; procs; launch(profile, extra, o: {
  quiet: boolean }); open(bundle, args); guard?(bundle); template: Pick<BlanketTemplate, "profileRefusal" | "copyInto"
  | "lastVersion" | "markOff" | "packageFolder">; pkg: SharedPackageFolder; watcher: GiveBackMember; proxy:
  BlanketProxy; hostFiles(); folderGuard?(): Promise<string | null>; log; kill?; clock?; sleep?; watchMs?; findMs?;
  sessions? }`; `class MacProfileChrome` with part 1's `start()`, `stop(why)`, `running()`, `chromeId()`,
  `display(): null`, `xDisplay(): null`, `version()`, `history()`, `markSessions()`, `close()`, and `macApp()`,
  `startedQuiet(): boolean`, `windowRestart(): Promise<void>`, `linked(): void`, `reseat(): Promise<boolean>`,
  `afterReseat(): string | null`.
- Produces, in `src/service/blanket/package-folder.ts`: `class SharedPackageFolder { constructor(o: { write: () => {
  folder; version; written; left? }; differs: () => { version: string; differs: boolean }; log }); beforeStart(who:
  string): void; ended(who: string): void; waiting(): string | null }`: it writes only while no `who` is between its
  `beforeStart` and its `ended`; else, with a folder that differs, `waiting()` gives the pin's version. In `crx.ts`:
  `agentPackageDiffers(folder: string, crx?: string): { version: string; differs: boolean }` (no write).
- Produces, in `src/service/profiles/part.ts`: `PROFILE_QUIET_NOTE_MS = 15_000`; `ProfileChromeView` gains the five
  Mac calls above as optional; `ProfileKit.newerVersion?: () => string | null`, read at the idle check, at most every
  `PROFILE_VERSION_EVERY_MS = 60_000` and only with no use.

- [ ] **Step 1: Write the failing tests** in `test/profiles-mac-chrome.test.ts`:
  - "the start: open -n -g with --user-data-dir=<state>/profiles/a.b/profile, the agent Chrome's flags, the proxy's
    four flags before chrome_args, then --no-startup-window or about:blank; the main process held by pid and start
    time; the guard; the member ticks the pid; display() and xDisplay() are null".
  - "the first start copies the template's two files; each start writes the downloads folder, no password saving, no
    leak check and no autofill into Default/Preferences, history only for jobs; Secure Preferences keeps its bytes, and
    Preferences holds no extension key".
  - "each refused start leaves no Chrome on the profile and the proxy stopped": the template not ready
    (`TEMPLATE_START.profile`, before any open), a `chrome_args` proxy switch, a lost flag (`MAC_PROFILE_FLAGS_TEXT`),
    no find (`the repo's Chrome did not come up on its profile within 15 s after open`).
  - "the quiet start: a receiver loaded from agent-package-blanket, developer mode on and the profile's Last Version
    give --no-startup-window; a new copy takes the template's Last Version; another version, folder or developer mode
    off opens a window and logs `profile a.b: the start opens a window: <why>`".
  - "the 15 s note: windowRestart() starts a.b again with about:blank, and its later starts open a window until
    linked(); c.d's quiet start does not change".
  - "the re-seat: with the entry turned off, missing or of another folder, reseat() stops the Chrome, copies the two
    files again (the Cookies file stays) and starts it once more; with developer mode off or unreadable files it
    returns false; afterReseat() of a copy that is off again calls markOff() and gives `TEMPLATE_START.profile`".
  - "the pin waits: while a.b runs, c.d's start writes no package folder and waiting() gives the new version; after
    a.b's stop the next start writes it; the blanket Chrome counts as a loader too".
  - "an end by itself (the operator's quit): the proxy stops, the member ticks null, running() is false"; "the version
    stop: a newer operator's Chrome and a newer app on disk give newerVersion() its reason".
- [ ] **Step 2: Write the failing tests** in `test/profiles-registry.test.ts`: "a quiet start with no hello at 15 s
  calls windowRestart() once, then waits 30 s more"; "no hello in 30 s calls reseat() once; a second no-hello gives
  afterReseat()'s text in the 503, else `this repo's extension did not connect in 30 s`"; "a hello calls linked()";
  "newerVersion() stops the profile only with no use, at most every 60 s (<open point 5>)". Linux's `ProfileChrome`
  has none of the five calls, and part 1's tests stay green.
- [ ] **Step 3: Run** `node --test test/profiles-mac-chrome.test.ts test/profiles-registry.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** from `BlanketChrome.startMac` and `ProfileChrome` (the folder stays; `stopHeld` and
  `mainsOn` of `mac-start.ts`); the quiet rule reads `receiverLoaded` of `unit/access.ts` with the template's folder.
- [ ] **Step 5: Run** the two files, `test/service-blanket-mac.test.ts`, `test/profiles-chrome.test.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Mac: the repo profile's Chrome, its template copy and its re-seat"`.

### Task 5: Repo profiles in the Mac's service

**Files:**
- Create: `src/service/profiles/mac-kit.ts`
- Modify: `src/service/service.ts` (the repo profiles' block :947 runs also on the Mac with its process reads and the
  template, with `macProfileKit` as its `make`; one `SharedPackageFolder` for the blanket Chrome, the set-up and the
  profiles; `boxCause` with the Mac folder's cause; `sweepProfiles` at the start), `src/service/blanket/part.ts` (the
  template's sentence in repo mode, <open point 3>)
- Test: `test/profiles-mac.test.ts` (new), `test/service-blanket-mac.test.ts`

**Interfaces:**
- Consumes: Task 4's `MacProfileChrome`, `SharedPackageFolder`; Task 2's `GiveBackSet`; part 1's `profileLink`,
  `Profiles`, `RepoProfilesPart`, `sweepProfiles`; `TimeMachine` and `macTimeMachine` (`src/service/jobs/store.ts`).
- Produces, in `src/service/profiles/mac-kit.ts`: `type MacKit = ProfileKit & { chrome: MacProfileChrome; link:
  ProfileLink; paths: ProfilePaths }`; `macProfileKit(o: { state; linkSocket; procs; reader; shim; launch; open; guard;
  template; pkg; giveBack; folder: MacProfilesFolder; names; seeds; seedHostsOf; seedTarget; model; jobsSessions; log;
  proxy?; chrome? }): (key: string) => MacKit` (a link with no X pointer; the proxy with `macTreeTcpReader` on that
  Chrome's id and `system: "mac"`; `offRead` as part 1's; `newerVersion` by `macVersionStop`);
  `class MacProfilesFolder { constructor(o: { state; uid; tm: TimeMachine; log }); ensure(): Promise<string | null>;
  cause(): string | null }`.

- [ ] **Step 1: Write the failing tests** in `test/profiles-mac.test.ts` (the kit with fakes, through part 1's
  `Profiles` and `RepoProfilesPart`):
  - "two repos' scopes start two Chromes through open -n -g, each on its own profile and proxy; their rows have
    `display` null and their own pid; the watcher's set holds both pids".
  - "the cap of 3: a fourth repo's use stops the profile idle the longest (`cap`); with three in use it gets the cap's
    text and Retry-After 60".
  - "with the template not ready each use gets `The agent browser could not get ready: this Mac's agent template is not
    set up; the Browser pane gives the steps.`; repo mode stays on and the operator's sentence shows; after the set-up
    the next use starts".
  - "the link of a.b admits only a shim of a.b's Chrome by pid, start time and --user-data-dir (the Mac's reader)".
  - "the first make of <state>/profiles writes .metadata_never_index (0600) and adds the Time Machine exclusion; an
    exclusion that cannot be added is the box's cause, and no profile starts (<open point 4>)".
  - "the daemon's `stop`, `enabled: false` and the switch stop each profile's Chrome and keep the folders; the
    service's start stops a Chrome left on a profile folder and adopts none"; "a remote item is still refused".
  - "a `blanket_setup`, or a template that goes at an off read, while a.b and c.d run stops neither; only the next
    first start or re-seat copies the new template".
  - "`service stop --all` on a Mac state folder with agent-package-blanket and no unit record stops each Chrome on
    <state>/profiles/<key>/profile and keeps the folders".
- [ ] **Step 2: Write the failing test** in `test/service-blanket-mac.test.ts`: "a blanket start and a set-up write the
  package folder only while no profile's Chrome loads it".
- [ ] **Step 3: Run** `node --test test/profiles-mac.test.ts test/service-blanket-mac.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.** The darwin branch of `service.ts` needs libSystem, so `node --test` reaches it only
  through `mac-kit.ts`: keep that branch to the wiring. The profile models keep the relay's Mac window rule
  (`modelOpts`). Part A's live check covers the branch.
- [ ] **Step 5: Run** the two files, `test/service-profiles.test.ts`, `test/contracts-c12.test.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit** `git commit -m "Mac: repo profiles in the service"`.

### Task 6: `starts_held`

**Files:**
- Create: `src/service/starts-held.ts`
- Modify: `src/service/service.ts` (the check where each start at a use begins: the door's wake :850,
  `profileDoorWake` :860, `mcpWake` :882, PageFetch's start; the hello feature; the key at each `config`),
  `src/service/fake.ts` (the feature; the key as data), `test/vectors/control.json` (`startsHeld`)
- Test: `test/starts-held.test.ts`, `test/service-starts-held.test.ts` (both new; the `svc` helpers of
  `test/service-profiles.test.ts`), `test/contracts-c12.test.ts`

**Interfaces:**
- Consumes: Task 1's texts and open point 1.
- Produces: `STARTS_HELD_FEATURE = "starts_held"`; `type StartsHeld = { gate: "quiet" | "battery"; until_ms: number |
  null }`; `startsHeldAfter(held: StartsHeld | null, cfg: Record<string, unknown>, log): StartsHeld | null` (no key or
  `null`: no hold); `heldAnswer(h: StartsHeld, now: number): { text: string; retryAfter: number | null }`.

- [ ] **Step 1: Write the failing tests:** in `test/starts-held.test.ts` "each form: null, no key, quiet with
  until_ms, battery with null"; "a bad value (another gate, a fraction, a string, a negative until_ms) by open point
  1, logged with no value"; "each gate's text and Retry-After, the time as HH:MM UTC". In
  `test/service-starts-held.test.ts` "a held start at a use gets the 503 at once and starts no Chrome (an upgrade, an
  MCP tool call, PageFetch), in shared mode and in repo mode"; "a request whose Chrome runs passes, and no connection
  closes"; "a hold that comes while a start at a use waits for its hello lets that start finish, and a new start
  meanwhile gets the 503"; "the operator's `start` and a send start Chrome while held"; "a `config` with null or no
  key ends the hold, and the next use starts at once"; "a held start is no use and no failed start: no `stopped`, no
  10 s hold-off"; "the hello lists `starts_held`, the fake's too". In `test/contracts-c12.test.ts` the `startsHeld`
  vectors, read by the two functions as C12 says.
- [ ] **Step 2: Run** `node --test test/starts-held.test.ts test/service-starts-held.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** One function in `service.ts` gives the 503 before any wake; the start hold of
  `control: false` stays as it is.
- [ ] **Step 4: Run** the new files, `test/contracts-c12.test.ts`, `test/service-*.test.ts` and `npm run typecheck`.
  Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Service: starts_held holds each start at an agent's use"`.

### Task 7: The jobs profile and the seed on the Mac

**Files:**
- Modify: `src/service/unit/unit.ts` (`startMacChrome` :1123: a start for a copy writes nothing into the shared
  profile's Preferences and makes no read before the start, as Linux's `startChrome`), `src/service/profiles/mac-kit.ts`
  (the profile `jobs`: its `sessions` and its history), `src/service/service.ts` (the seed's source on the Mac)
- Test: `test/profiles-mac.test.ts`, `test/service-mac.test.ts`

**Interfaces:**
- Consumes: Task 5's `macProfileKit`; part 1's `ProfileSeeds`, `readShared`, `UnitPart.startForCopy`, `stopAfterCopy`.

- [ ] **Step 1: Write the failing tests:**
  - "the profile jobs starts from the agent template; before each start its Preferences gets `history.saving_disabled`
    true and `history()` is `off`; each repo profile keeps the operator's history setting".
  - "its mark is sessions-mark-jobs.json, and the removal runs after its Chrome's end as on Linux"; "a job's tab opens
    in the jobs profile's model, never in a repo profile's; the jobs Chrome counts to the cap".
  - "the seed on the Mac: at a profile's first start the shared profile's Chrome starts for the copy only through
    open -n -g (about:blank, behind the front app), with no write into its Preferences; the cookies of the seed_hosts
    entry go through the new profile's receiver import; the copy's Chrome stops after it, is in the watcher's set only
    while it runs, and does not count to the cap".
  - "a shared profile with no incognito allow: the copy fails, the row's seed is `failed` with its hosts, and the
    profile starts empty"; "repo mode runs no blanket Chrome; shared mode's blanket start still copies the template".
- [ ] **Step 2: Run** `node --test test/profiles-mac.test.ts test/service-mac.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The copy's start keeps its window: C12's quiet rule names the starts at a use, and the
  copy is none of them.
- [ ] **Step 4: Run** the two files, `test/profiles-seed.test.ts`, `test/service-jobs.test.ts`,
  `test/contracts-c13.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Mac: the jobs profile and the seed"`.

### After Task 7

The full suite once with both locks; a whole-branch review of the merged tasks; then the Mac live check of the
design's section 12, part A, through the manager: the operator's one set-up of the agent template at the Mac Studio
(Load unpacked, Details, 'Allow in Incognito'), repo mode with the cap 3, then M8, M9, M10 and part A's other checks.
The MacBook gets its own set-up when the operator is at it. Part 3 (the travel) gets its own plan.
