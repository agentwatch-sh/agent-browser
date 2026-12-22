# Live harnesses: two rules

Every live, probe or dry-run harness here that starts Xvfb or Chromium on Linux follows two rules
(board ab-v16.78; the Linux server ran out of memory on 2026-11-06 with an orphan Xvfb and Chromium after a
`kill -9` of a driver, beside several heavy jobs at once). chrome-extension's `test/live/` follows
the same two rules with its own copy of the guard and the same lock file.

## 1. No orphans: nothing of a harness runs after its driver ends

A harness starts its guard, `harness_guard.py` (through `guard.ts`), before its first Xvfb or
Chromium. The guard is a process of its own, outside the driver's process tree and session, so a
`kill -9` of the driver, or a signal to its process group, does not reach it.

- While the driver runs, the guard records every process of the driver's tree every 0.5 s (from one
  `/proc` snapshot: pid, start time, and a pidfd that it checks against that start time), and each
  process that the harness gives to `track()` at once (its Xvfb, its Chromium, the agent-mode run's
  tmux servers), if that process is in the driver's tree or started after the guard. It leaves any
  other pid alone and names it on stderr.
- The driver's end: the pipe from the driver to the guard closes (the kernel closes it at any end of
  the driver, also at a `kill -9`), or the driver's pid is gone. A SIGTERM to the guard
  (a stop from a shell driver) also ends the run. After the SIGTERM, the guard takes a new
  process of the driver's tree into its records only if that process started before the SIGTERM (by
  its start time): the process that asks for the stop can run in that tree, and its own processes,
  which start after the SIGTERM, are not the run's (board ab-v16.89).
- Then the guard sends SIGTERM to each recorded process that still runs with its recorded start time,
  and to their children; SIGKILL after 5 s; it waits until all are gone (at most 20 s), and names them
  on stderr. It signals through the record's pidfd, so a process that took a recorded pid later gets
  no signal. Only when `pidfd_open` fails with an error other than ESRCH (for example no fd left)
  does it check the start time right before the signal, which leaves a short gap.
- The guard closes every fd that it inherited, from 3 up, but its pipe from the driver: it holds no
  outer lock (heavy.lock's fd under `flock`) and no pipe of its caller. A caller that closed fd 0, 1
  or 2 gets `/dev/null` there in the guard first, so the lock's fd is 3 or higher and stays open
  (board ab-v16.78, review-71c R3).

So after a `kill -9` of a driver, ps shows no recorded Xvfb, Chromium, stand-in daemon, relay or proxy
of that harness within about 5 s (at most 20 s). `test/harness-guard.test.ts` checks it with
stand-ins, and the live runs of board ab-v16.78 checked it with the real harnesses.

The limit: a process that leaves the driver's tree within 0.5 s of its start (a double fork: the
server of a daemon, or a crash handler such as Chromium's crashpad when crash reports are on) and
that the harness does not give to `track()` is not recorded, and can outlive the harness. So can a
process of the driver's tree that started less than about 0.03 s before a SIGTERM to the guard, if no
poll recorded it and the harness does not give it to `track()` (board ab-v16.89).

## 2. One at a time: the harness lock

The guard takes an exclusive lock, `flock` on `~/.cache/agent-harness/harness.lock` (the home of the
user from the password database; one file for each user, the same file in both repositories), before
the harness starts Xvfb or Chromium.

- It waits at most `HARNESS_LOCK_WAIT` seconds (default 1200), and writes one line on stderr while it
  waits, with the holder's line from the file (guard pid, driver pid, harness name, since when). When
  the time runs out, the harness writes the reason and exits 2: it started nothing.
- The guard holds the lock until the harness's processes are gone (rule 1): the next harness starts
  only after them.
- A harness that a harness starts runs under its parent's lock: `HARNESS_GUARD_HELD` names the holder, and the guard checks that the holder's driver
  is an ancestor.
- The agents' outer lock is a file (`heavy.lock`), taken by hand with `flock` around a whole heavy
  job. It is always the outer one. No harness takes it, so a process that holds
  the harness lock never waits for heavy.lock, and the two locks cannot deadlock. A harness under
  heavy.lock waits only for a harness that runs without it.
- `HARNESS_LOCK` names another lock file, for the tests only. A guard with it says so on stderr: that
  harness waits only for harnesses with the same `HARNESS_LOCK`, so rule 2 does not hold for it.
- This repository has no fuzz or mutation runner. The agents' runners outside it keep the manager's
  cap: at most 2 fuzz runs at once, each under heavy.lock.

## Reserved displays

No harness takes the X displays 0, 90 (agentwatch's agent browser on the Linux server, the operator's), 147,
190, 191 or 192, whatever its setting is: `RESERVED_DISPLAYS` in `harness_guard.py` and `guard.ts`
(`test/harness-guard.test.ts` compares them; chrome-extension's copy and its `run.sh` have the same
list, and chrome-extension's own test compares those). When such a display stops, its socket
and lock file go, so a free test alone would take it. The parity probe's display search (from 90 on)
skips them. Every other harness refuses a reserved display that `--display` or `DISPLAY_N` names
(exit 2, before it makes or starts anything).

## Which harnesses

The guard: `agent-mode/run.ts` (its own mode; the pointer group is part of it), `anti-detect/` (`run.ts`,
`extra.ts`), `function-keys/check.ts`, `input-harness/run.ts`,
`parity/probe.ts` on Linux, `service-unit/check.ts` (board ab-v16.94.3: the service that it starts with `--test`
starts Xvfb and Chrome, and the check gives each of their pids to `track()` and signals only those pids), and
`service-link/check.ts` (board ab-v16.94.9: the same, with the native link, the real agent package and the host shim,
whose pid it tracks too, and the merge guard's floor of the pinned receiver 0.3.8 (board ab-v16.97.10); `--display 172`,
and `--chrome-extension <checkout>` to compare the CRX with `git show`), and `service-link/receiver-move.ts` (board
ab-v16.81: the service of an older pin, `--old-root <checkout>`, installs its receiver into a new profile, then this
checkout's service on the same folders gives the newer receiver after one start op; `--display <n> --dir <folder>`), and
`service-link/popup-hold.ts` (the same service with its pinned receiver 0.3.33: the order of a popup's hold, the client's
`Fetch.enable` answer and the popup's download, against the capture's rule of C13 for a tab that the job's tab opened;
`--display 187`), and
`service-use/check.ts` (board ab-v16.94.11: the same service, with no start op: a first use starts Chrome, the grace
time of the stop by use stops it, and a new use starts it again; `--display 171`), and `sign-in-act/check.ts` (board
ab-v16.97.4: the same service with its pinned agent package, the receiver 0.3.8 (board ab-v16.97.10), and
`--chrome-extension <checkout>` to compare the CRX with `git show`; a sign-in with test values on a local login page,
the act window outside the screen and hidden from the client, the block, the move, the CLI and the secret scan;
and the design's live steps 2, 3, 5 and 7 (board ab-v16.97.6, with the pages of `sign-in-act/cases.ts`): the agent's
reads of the design's section 4.2 and round 1's case K1 during and after an act, each refusal of section 7.9 that the
local site can make, frames of the display's root window (ffmpeg's x11grab) with no pixel of the act window, and a
restart of the service that locks the store until the test unlock; `--display 171`), and
`merge-guard/check.ts` (board ab-v16.99: the same service through `merge-guard/service.ts`, with `--test`'s stand-in host
`github-standin.localhost` and the run's copy of the receiver 0.3.7; a real Playwright client and a raw CDP client on a
stand-in of a GitHub PR page on `*.localhost` hosts only: a marked PR's merge, Ready for review, auto-merge and approve get
the guard's 403 and the stand-in gets no write, an unmarked PR's go, and the log names no URL path; `--display 171` or
`172`), and `mcp-live/check.ts` (board ab-v16.94.13: the same service with `--test-mcp-port 0`, and the MCP SDK's own
client in the check's process with a test token of the run: a real page through the MCP (navigate, snapshot, click, type,
screenshot, file and folder upload in the scope's folder), the ticket's connection on the agent door, a page off the list,
the reconnect after a close, the limit of 4 MCP sessions for each scope, the roots, the service's memory, the restart on the
same port, and what is left after the session; `--serve MINUTES --root PID` serves the same service for real clients by
hand and prints the MCP URL, the path of the token's 0600 file and the test page; `--display 171`), and
`mac-input-probe/dry-run.ts` (board ab-t30.32: the same service with `--test`, one session, the Mac input probe once
against the session's endpoint, and the probe's three stops; `--display 171`), and `card-checkout/check.ts` (it refuses on Linux and runs on the Mac Studio only: C11, the Linux rule; board
ab-sta.8: the same service with `--card-pay`, `--test-provider-origin` and `--test-provider-api` (the test merchant's
provider, `pay.localhost`, and its API, `payapi.localhost`), its pinned agent package (the receiver 0.3.33), the test merchant of `test/fixtures/pay-merchant/` on
`*.localhost` hosts of the check's own server, and the payment providers' published test card numbers only, never a real
purchase: the store and two cards sealed through `card_seal`, a payment through a real MCP client with the operator's
approval (`kind: operator`) on the control door, each variant of the test merchant, the attacks of the design's section
11 that a local check can make (the agent's cart change, its reads of each tab and frame, its service worker and
BroadcastChannel, approvals of another kind, request or order, a replay, a cancel), what Chrome must confirm for the act,
and the secret scan; `--display 171`, `--only <step>` for single steps while it is built; and only with
`--provider-page <URL>` (board ab-sta.13), never in the default run, which stays loopback only: the opt-in step P on a
payment provider's public test page, with the service's shipped list of providers, the lists set to the page's host
(and `--provider-allow host,host`), a stop before `browser_pay` unless the page holds a provider's test key or test
session and no live key, the published test number 4242424242424242 only, and steps 1, 2, P, 7 and 8 only), and
`press-hold/check.ts` (board ab-t30.34: the same service with `--test-mcp-port 0`, and the MCP SDK's own client: the
MCP's `browser_press_hold` on the local test page of `press-hold/page.ts`, a button with a random fill of 1 to 10 s on the
page, in a cross-origin frame of a second local site (`hold-frame.test`, which the config's `--host-resolver-rules` maps to
the check's own server) and in a closed shadow root, and a Playwright client's own hold of 3.5 s; the page's log of each
event; `--display 173`).

No guard: the macOS checks (`function-keys/check.ts --on-my-screen`, `parity/probe.ts` on macOS): they run on
the person's own screen, with no Xvfb, and the guard is Linux only. The agent-mode run's external mode starts no
Xvfb or Chromium. The Mac input probe (`mac-input-probe/probe.ts`) starts no Xvfb and no Chromium: it is a client of an
agent browser that runs. The Mac peer probe (`mac-peer-probe/probe.ts`) starts no Xvfb, no Chromium and no browser: it
reads sockets and processes only. The Mac memory probe (`mac-memory-probe/probe.ts`) starts no Xvfb, no Chromium and no
browser either: it reads the memory of its own child processes with Apple's tools. The Mac sign-in window probe
(`mac-signin-window-probe/probe.ts`) starts its own Google Chrome on the Mac's screen, with no Xvfb; its Linux twin seam
(`AB_SIGNIN_PROBE_TWIN_DISPLAY`) starts Xvfb and Chromium under the guard. The Mac give-back watcher check
(`watchback-mac/harness.ts`) does the same: its own Google Chrome on the Mac's screen, with no Xvfb; its Linux twin seams
(`AB_WATCHBACK_HARNESS_TWIN_DISPLAY`, display 179 in the test) start Xvfb and Chromium under the guard. The Mac
quiet-start check (`quiet-start-mac/harness.ts`) does the same: its own Google Chrome on the Mac's screen, with no Xvfb;
its Linux twin seams (`AB_QUIET_START_HARNESS_TWIN_DISPLAY`, display 183 in the test) start Xvfb and Chromium under the
guard. The Mac job window check (`job-window-mac/harness.ts`) starts its own instance of Google Chrome (in its fallback,
Chrome for Testing) on the Mac's screen, with no Xvfb, and has no Linux twin: its test runs its pure parts only.
The Mac live check of the stored sign-ins
(`sign-in-act-mac/harness.ts`) starts no Xvfb, no Chromium and no browser: it serves a local site, and the seat runs
the act. (Board ab-v16.9.3 removed the
harnesses of the CDP proxy and of the agent Chrome that agent-browser started itself: `takeover/`, `background-tabs/`,
`anti-detect/mac.ts` and its parts, `sheets.ts`, `blank-origin.ts`, `click-download.ts` and `shot-full-size-default.ts`.)
The Mac helper tab probe (`mac-helper-tab-probe/probe.ts`) starts its own Google Chrome on the Mac's screen, with no
Xvfb; on Linux its dry run starts no browser. The Mac close-wait check (`close-wait-mac/harness.ts`) starts its own
instances of Google Chrome (its template's set-up Chrome and its repo profile's) with no Xvfb, and has no Linux twin:
its test runs its pure parts only.
Before it connects, ends scopes or restarts a relay, the external mode compares CONTROL status's socket with RELAY_SOCK using realpathSync.
The run exits 2 for different paths, missing files or socket fields, invalid JSON, a failed status or a status timeout.

Environment: `HARNESS_LOCK_WAIT` (seconds), `HARNESS_LOCK` (another lock file: for the tests only).

## CLI click downloads

The agent-mode harness clicks a local `a.localhost` button that serves a CSV attachment, then a button that creates a
blob download, through its stand-in daemon, receiver and relay. Both results must name a file with the expected
contents, name, URL and size.

Use its own mode only. The downloads group refuses external mode.

```sh
CHROME_EXTENSION=/absolute/path/to/chrome-extension CASES=downloads DISPLAY_N=124 \
  node test/live/agent-mode/run.ts
```

The harness uses `harnessGuard` and checks `reservedDisplay` before it starts Chromium.

## The input stage's live rows

The group `stage` of `agent-mode/run.ts` (board ab-t30.9) runs alone, in the own mode, with the relay's input stage on
(the build switch is on since board ab-t30.24; `AGENT_BROWSER_INPUT_STAGE=test` in the relay's environment opens the
live rows' doors: a test clipboard and a test folder of files). Its part `switch` (`STAGE_PARTS=switch`, board
ab-t30.24) runs alone and sets no variable of the stage's tests, so the relay runs as the daemon starts it. Its scope `stage` has the list `a.localhost` and
`b.localhost` (a cross-site frame). It installs `playwright-core` 1.65.0 and 1.66.0-alpha-2026-11-09 (the
playwright-core of `@playwright/mcp` 0.0.85) in folders of the run, beside the install's 1.64.1, and never downloads a
browser: the second Chromium (Playwright's own input, with no stage) is the same Chromium binary, launched by each
Playwright version with a profile folder of the run.

```sh
CHROME_EXTENSION=<a chrome-extension checkout> DISPLAY_N=169 CASES=stage STAGE_REFERENCE=<reference.json> \
  flock <heavy.lock> timeout 1500 node test/live/agent-mode/run.ts
```

Each row passes when the action passes through the stage with Playwright's default timeout, and the page's state is the
same as with Playwright's own input (M8, a hover layer over the card's middle, is the design's named better case:
Playwright's own hover fails there). The group also measures open points 4 and 5 of the input design, and scores the
recorder page's records through the stage (the rows R1, R2 and R9 to R13) against `STAGE_REFERENCE`, a `reference.json`
of `input-harness/run.ts --only source`. It writes `stage-live.json`, `stage-harness-results.json` and
`stage-harness-report.txt` in the run folder.

The keys and the text (board ab-t30.10, `stage-keys-live.ts`) are a part of the same group. `STAGE_PARTS=keys` runs
this part alone (the default is `pointer,keys`), and `STAGE_KEY_ROWS=<a regular expression>` only its rows whose names
match (with no harness rows; `STAGE_HARNESS=1` adds them). Its page on `a.localhost` holds the fields of the key and text rows
(an input, a textarea, a number and an email input, a contenteditable, a form, a field whose `keydown` opens an alert, a
field whose `blur` opens an alert, and a field in a cross-origin frame on `b.localhost`) and the widgets of the input
design's open points 1 and 2 (a date picker and a combobox that open at a click, a tag input and an input mask). Each
row passes when the action passes through the stage with Playwright's default timeout and the page's state is the same
as with Playwright's own input; the widgets' rows are measures. The harness rows R3, R4 and K1 to K4 score the
recorder's keys through the stage against `STAGE_REFERENCE`, and against `STAGE_PERSON` when it names a reference of
the operator's published numbers (a report, not a bar, until board ab-t30.13 fits the parameters). It writes
`stage-keys-live.json`, `stage-keys-harness-results.json` and `stage-keys-harness-report.txt` in the run folder.
The paste rows (board ab-t30.19) check that a long `fill` and `pressSequentially` go as one person's paste (the page sees
one trusted `paste` of the whole text and one `insertFromPaste`), that a short text is typed, that a field that refuses a
paste gets the client's text, and that the CLIPBOARD selection of the run's display has no owner after each row. For
them the run gives the relay `AGENT_BROWSER_STAGE_CLIPBOARD=<DISPLAY_N>:<the run's X authority file>` (the relay's door
of the live rows, only with `AGENT_BROWSER_INPUT_STAGE=test`), so that its stage has the X selection owner of the run's
own Xvfb; the relay of the daemon has none. The flush rows (review-126 B3) type with `pressSequentially` and then close
the page, or a second `connectOverCDP`, at once: the page sends the length and a hash of each value of its textarea to
the server (and once more at `pagehide`), and the row passes when the last one is the text's. The row of the paste at a
navigation (board ab-t30.21, probe 3's case) gives tab 1 a long `fill` into a page whose keydown handler of Control+V
runs 3 s and starts a navigation of the same site (the server answers it 500 ms later), and tab 2, a page of another
site whose handler of Control+V runs 2.5 s before the page's first input event, a long `fill` 300 ms after tab 1's V
reached its page: the row passes when tab 1's page never pastes tab 2's text, tab 2's first text goes as Playwright's
own input (the stage's line `no paste: vPending`) before tab 1's page reads the selection, and tab 2's long `fill` after
tab 1's navigation is one paste of the whole text. The row of the client's Shift+Insert (review-131b N1) sends a raw CDP
Shift+Insert from the client's CDP session into tab 1's textarea, whose keydown handler of Shift+Insert runs 5 s, and
gives tab 2 a long `fill` 300 ms after the key reached tab 1's page: the row passes when tab 1's page gets a paste event
with no text of tab 2, tab 2's first text goes as Playwright's own input (`no paste: vPending`), and tab 2's next long
`fill` is one paste.

The scroll and the wheel (board ab-t30.11, `stage-scroll-live.ts`) are a part of the same group. `STAGE_PARTS=scroll`
runs this part alone (the default is `pointer,keys,scroll`), and `STAGE_SCROLL_ROWS=<a regular expression>` only its rows
whose names match (with no harness rows, unless `STAGE_SCROLL_HARNESS=1`). Its page on `a.localhost` is taller and wider than the viewport. It holds a
button and two fields below the fold, an inner scroller below the fold, a same-origin frame and a cross-origin frame on
`b.localhost` whose own documents scroll, and in the first screen an element with a wheel listener that is not passive, a
canvas with a wheel handler and a number input. Its variants add a listener of the window that prevents the wheel, or an
inner scroller, a number input or a canvas across the page that the page's content moves under the wheel point (also a
canvas inside an open shadow root), a carousel with `overflow: hidden`, a focused number input as the click's target,
a card to drag to a zone below the fold, a scroller in a shadow root around a slot, and a fixed header of the page's
scroll-padding (review 122). Each row passes when the action passes through the stage with Playwright's default
timeout, the page's state is the same as with Playwright's own input (a wheel's scroll within one notch; an element in
view where Playwright's own scroll centers it), and the stage's trace shows the row's notches or its counted fallback.
The rows of `mouse.wheel`'s column (also in quirks mode) require the same state: Playwright's own input sends one wheel
event (the list does not move, the canvas gets no wheel event, the page moves the asked total), and the stage's notches
stop before the element that would come under the point, with the rest as one event. The harness rows R5, R6 and P7
score the recorder's wheel calls and clicks below the fold through the stage against `STAGE_REFERENCE`, and against
`STAGE_PERSON` when it names a reference of the operator's published numbers (a report: since board ab-t30.32 the Mac
gets Linux's notches, not the person's trackpad trains), and two reports give the wheel calls that went with the rest
as one event (`wheelRestAsOne / wheelCalls`), in the harness and in the whole run. It writes `stage-scroll-live.json`, `stage-scroll-harness-results.json` and
`stage-scroll-harness-report.txt` in the run folder.

## Input harness

`input-harness/run.ts` (board ab-t30.2) scores agent input against a reference input, gap by gap, by the
table of section 13.3 of `docs/superpowers/specs/2026-11-10-vanilla-playwright-human-input-design.md`.
It runs on its own Xvfb (display 169 by default) with its own Chromium on a temporary profile, under the
harness guard. The page is the input research's recorder on `rec.localhost`, with its box on
`box.localhost`. No other host is reachable.

The scenarios:

- `source`: the reference, real X input (XTEST) at 125 Hz, then the design's M1 paths as CDP moves in
  four forms of the `timestamp`, the design's form on XTEST's own paths (`cdp-4ms-same`), the
  generator's CDP player (`src/human/cdp-player.ts`, board ab-t30.3) on XTEST's own paths
  (`human-same`), and a drag with XTEST.
- `agent-browser`: the input of `src/input.ts` (the generator of `src/human/` since board ab-t30.3),
  through agent-browser's commands.
- `playwright`: plain Playwright. It needs `playwright-core` in a scratch folder, never in `package.json`.
  Without it, the run skips this scenario and says so.

```sh
S=<a scratch folder>; (cd $S && npm init -y && npm install --ignore-scripts playwright-core@1.65.0)
flock <heavy.lock> timeout 1500 node test/live/input-harness/run.ts --out-dir $S/out --playwright $S
node test/live/input-harness/run.ts --rescore $S/out/run-XXXXXX/results.json [--reference FILE] [--os linux|mac]
```

The run writes `results.json` (the page's records, which hold its state: keep them out of the
repository), `reference.json`, `report.json` and `report.txt`, and prints the table.

The cleanup (`cleanup.ts`): at its exit, and on SIGINT, SIGTERM and SIGHUP, the run stops the processes
that it started by their pids, then removes its Chromium profiles, agent-browser's state folder, its
socket folder, its run folder when it holds no `results.json` (a refusal or an interruption), and the out
folder when the run made it and it is empty. A bridge that does not start stops its own Chromium and
removes its profile.

The reference: without a file, the run builds it from its own XTEST steps, and takes the values that
XTEST cannot give from the literature (`LITERATURE` in `reference.ts`; since board ab-t30.13, part B's pause, press
and key hold, which the generator draws). Part B's numbers (board ab-t30.7,
the operator's recording) replace it through one file from outside the checkout: `--reference FILE`. The file holds numbers only, in the fields of
format 1 (the head of `reference.ts`; the fixture is `reference.fixture.json`). `checkReference` refuses
any other field, by its own name (so also `constructor`, `toString` and `__proto__`), and any value that
is not a number, so no user agent, screen or text can be in it. The only names that are not fields are
the letter pairs of the optional `keys.downToDownByPairMs` (two characters each) and the keys of the optional
`keys.holdByKeyMs` (one character each), with numbers as values.

The bars of each platform (board ab-t30.13): the values of the hand (P3, P4, P5, K1 to K4) score
against the reference on both platforms, and the values of the device differ. A live run is Linux's: its
device rows (P1, P8) score against the run's own XTEST steps, also with a person's reference, and P2, R9,
M1 and R1/R2 have a bar of 0. `--os mac` (with `--rescore` only) scores a Mac run's records against the
person's: P1 with no margin, P2's share as information, a fractional point on every pointer event and on
no mouse event (R9), the person's share of moves whose movement does not match the point (M1,
`pointer.movementMismatchShare`), a jump over 100 px only inside a fast move (R1/R2), every sample in the
box (P4; on Linux only the samples that move 1 px or more), the pause from the last pointermove (P5; on
Linux the pause from the last move of 1 px or more, `pointer.pause1PxMs`), and a trackpad's wheel trains
(P7, `wheel.deltaPx`, `wheel.ratio`, `wheel.eventsPerScroll`). A row whose optional field the file does
not hold has no data.

How the rows read:

- A row is `pass`, `fail`, `not scored` (measured; its bar waits for a decision, or it is information)
  or `no data`. No row passes on records that are not there: a step that failed is left out (the row
  "failed steps left out" counts it), a row with no event records has no data, and a scenario that lost
  a beacon batch (the recorder numbers its batches) has no data in every row.
- P1, P2 and P8 need 30 pointermoves (P2: 30 sample gaps); below that, they have no data.
- A KS row (P3, P5, K1, K2) needs at least 2 values; one value has no data. (The exact one-sample bound at
  n = 1 is 0.975, below 1, so without this count one value could pass.)
- P1's predicted points: the bar of design 9.1 is XTEST's per-path range on the same paths, with no
  margin: the row "predicted points on XTEST's same paths" (the `cdp-4ms-same` source now, the pointer
  build's own replay: `human-same`). The row is the bar only for a source at XTEST's period (the mean of
  its sample gaps from 5 to 12 ms, within 0.1 ms; board ab-t30.13: the predicted points follow the
  period, so `human-same-120` is the bar's source, and a source at 8 ms is information). The range row over all paths is information with an XTEST
  reference, and the bar (with no margin) with a person's reference. P1's samples: XTEST's per-path
  range widened by 0.15 (the lead's choice; design section 16, point 6). Two information rows give the
  numbers of that point's options b (the range with no margin) and c (a two-sample KS of the counts on
  XTEST's same paths).
- P1's distributions (board ab-t30.3): each pointermove's samples (`nc`) and each sample gap, by a
  two-sample KS against the reference's values (`samplesEach`, `sampleGapsMs`: every pointermove and
  gap of XTEST's paths); the predicted points (`np`) likewise, as information with an XTEST reference
  and the bar with a person's. They need 30 pointermoves, as the other P1 rows. R10 counts them.
- P4's straightness inside the box (board ab-t30.3): the box frame's samples from the entry to the
  press. With an XTEST reference it is information: XTEST's box paths are planned by the old
  generator, whose almost straight end is the research's gap P4 itself. With a person's reference it is
  the bar (the reference's range).
- R11's jump at an activation (board ab-t30.15): the change from the page's last pointer position before the
  activation to the first pointer event after it, less that event's movement (or the movement of the move at its time
  and point: Chrome sends a pointerover first, with movement 0). A path's first step from the X pointer is no jump. A
  change over 100 px on either axis (R1/R2's bound), or over 64 px in all (a path's largest first step: C11's 8 px/ms
  for 8 ms; boards ab-t30.26 and ab-t30.13), is a jump, also when the movement explains it.
- P6: the idle moves have a bar of 0 (the answer Q4 a; part B's task 6: no move in 10 s; board ab-t30.13). Its load
  to the first move (board ab-t30.3): the time from the top page's load to its first trusted pointer move, on the
  step that holds that move; measured, not scored.
- K1 per key (board ab-t30.4): a KS test of each key's holds (5 values or more, the key's character in
  lower case) against the key's own reference (`keys.holdByKeyMs`, part B), else against the reference of
  all holds. The agent-browser scenario types a second, longer text into the text area for it.
- K4's Shift (board ab-t30.4): the Shift keydowns with a location of 1 or 2 (CDP's default is 0), and the
  shifted characters whose Shift goes up after their own keyup (bars: every one); the share of Shift
  presses on the other hand's side of their first character (design 10.2: about 70%) is information.
- K2: the design's measure is per letter pair. The per-pair row runs a KS test for each pair with 5
  values or more in both the source and the reference. Until part B gives values for each pair, it has
  no data, and the pooled row counts: the literature's value (a mean of 239 ms and an SD of 112 ms)
  pools all pairs. With part B's values, both rows count.
- R8 counts the pointer moves and the `drag` and `dragover` events with the button down between the
  press and the drop (Chromium sends no pointer event after `dragstart`; a real drag's drag events have
  `buttons` 1, a protocol drag's have 0). A drag step counts in R8 only: its pointer stream is cut by the
  drag, so the first move after the drop jumps.
- R11 is the jump from the page's last pointer position to the first pointer event after an activation
  of its window (bar 0). M1's check, the position changes that the movement does not explain, is its
  own row ("M1").

`test/input-harness.test.ts` (in `npm test`) tests the statistics, the measures, the reference file,
each bar and the cleanup (with stand-in children and real signals) with no browser.

## The Mac input probe

`mac-input-probe/probe.ts` (board ab-t30.32, part 1; step B of the input fit) is one run against the Mac's agent browser
through agent mode's endpoint (the URL that `agentwatch browser endpoint` prints). A Mac session that the manager starts
runs it once. It answers three questions about the input stage's device values on the Mac:

- Q1: do fractional CDP points reach the page's pointer events (clientX/clientY, offsetX, the coalesced events), for a
  move that ends at 300.37, 200.61? Board ab-t30.32 part 2 found that this move cannot answer it: on the Mac the
  stage's path is in whole px too (`mac.json` `device.wholePx`), so its last move goes to 300, 201 (the run of
  2026-11-24 got 300, 201, and 0 of 59 `pointermove` events with a fraction).
- Q2: which wheel values (deltaY, deltaMode, wheelDeltaY, the count of wheel events) does the page see for a CDP
  `mouseWheel` of deltaY 13, and of 120? At the probe's commit (7988db0) the stage passed the wheel on the Mac; since
  board ab-t30.32 part 2 it sends notches there (C11). So through the stage on the Mac a new run can no longer ask Q2:
  the call of deltaY 13 gets one notch of 120 px, and the call of deltaY 120 then gets no event (the residual is -107,
  so n is 0 with r below 0).
- Q3: how wide is the spread of the stage's sample gaps on one path of about 600 px (count, median, p10, p90, min, max)?

What it does, and what it does not do:

- One agent use: one new background tab at about:blank in the probe's own endpoint scope, the recorder written into it
  with `Runtime.evaluate` (no navigation), synthetic CDP input only (`Input.dispatchMouseEvent`: the move of Q1, the path
  of Q3, then the two wheel calls of Q2), the records read, and only that tab closed. It never lists, reads, focuses or
  closes another tab. It takes no screenshot, moves no window, and takes no keyboard, mouse or screen. As Playwright does
  for each page, it sends `Emulation.setFocusEmulationEnabled` for its page (the relay answers it itself on Linux): with
  it a background tab draws and takes input, and no window or focus of the operating system changes. It also sends
  `Page.setInterceptFileChooserDialog` for its page, so that a file chooser would come as an event (a stop) and not as a
  dialog of the operating system. The probe sends no press, so no chooser should open.
- Stops: an endpoint that is not ready, a JavaScript dialog or a file chooser on its page, the end of its tab or of the
  connection, a failed call, an uncaught error, or 60 s for the whole run. The probe then closes its tab when it knows
  the tab and prints `{ok: false, stage, reason}` with a fixed reason, never a stack trace or a path (exit 1).
  `tabClosed` false or null says that the tab can stay (a closed connection, or a `Target.createTarget` answer that came
  too late): the end of the session's scope removes it. The result goes out before the connection's own close ends (at
  most 1 s later).
- Output: one JSON document of numbers only on stdout, and with `--out FILE` the same document in a new 0600 file outside
  every git checkout: the probe's version and commit, the platform, the Chrome version, the page's size and state, and
  each question's values and summaries. It holds no page text, no URL, no cookie, no token and no path of the box
  (`checkResult` in `parts.ts` refuses every other string).
- The coalesced events: Chrome gives `getCoalescedEvents` in a secure context only. The agent browser's about:blank tab
  is not one on the Linux server (`page.secure` false). Q3 then takes each pointermove's own timeStamp: a pointermove goes
  at the page's next frame with the time of its last sample, so its gap is one sample gap or more. Beside it Q3 gives the
  page's frames during the path (`q3.frames` and `q3.framesMs`, requestAnimationFrame from the start of the part to the
  stage's answer of the path's move, not the wait after it), and `q3.fromCoalesced` says which source the gaps have.

```sh
node test/live/mac-input-probe/probe.ts --cdp-url URL [--out FILE] [--seed N]
```

`mac-input-probe/dry-run.ts` is its dry run on the Linux server: the service of this checkout with `--test`, as
`service-use/check.ts` starts it (temp folders, the pinned agent package, a copy of the box's Chromium), one session,
the session's endpoint, the probe once, then the probe's three stops (a scope with no session: the endpoint's 503; `--out`
inside this checkout: exit 2; a stand-in endpoint that answers with a text that is not JSON: the stop of an uncaught
error). The numbers are Linux's: there the stage rounds to a whole px and sends the wheel as notches.

```sh
flock <heavy.lock> timeout -k 60 600 node test/live/mac-input-probe/dry-run.ts --display 171
```

`test/mac-input-probe.test.ts` (in `npm test`) tests the pure parts (`parts.ts`) with made-up numbers: the arguments, the
`--out` check, the points, the recorder's scripts in a stand-in window, the statistics, the three questions' values and
the check of numbers only.

## The Mac peer probe

`mac-peer-probe/probe.ts` (board ab-v16.52, part 1; the T4 row of section 12 of
`docs/superpowers/specs/2026-11-05-peer-admission-design.md`) is one read-only run on the Mac. A Mac session that the
manager starts runs it once. It measures the Mac side of the relay's peer check (`src/relay/peer.ts`, `MacReader`)
through `node:ffi` into libSystem, as the relay calls it, and it uses the relay's own code where it can (`MacReader`,
`readPeer`, `RootState`, `selfTest`):

- Q1: `LOCAL_PEERPID` and the `cr_uid` of `LOCAL_PEERCRED` for an accepted socket, at the accept and after each step,
  for four connecters. (a) A child connects. (b) A child connects and starts a grandchild with the socket as its fd 3,
  then the child exits, and the orphan grandchild writes one byte: reads at the accept, after the grandchild's start,
  after the child's exit and after the byte. (c) A child passes the socket with SCM_RIGHTS to its own child, the
  receiver, which writes one byte: reads at the accept, after the pass and after the byte. (d) A child starts a sender
  with the socket as its stdout, and the sender writes one byte: reads at the accept, after the sender's start and after
  the byte. Case a also runs the relay's own check (`readPeer`, then the walk and the check of `RootState`) with one
  root: the pane of the probe's chain, or the probe itself when the chain has no tmux server. Each case's
  `holderCalls` names the calls that the new holder makes on the socket before the read between the accept and the
  byte (from the Node and libuv source, not measured): none in case b before `afterFork`; `getsockname`, `getsockopt`
  `SO_TYPE` and on the Mac `setsockopt` `SO_OOBINLINE` in case c (libuv's handle-type calls), then the start of a read,
  which adds the socket to the receiver's kqueue (Node closes the connecter's copy at the receiver's
  `NODE_HANDLE_ACK`); `fstat`, `fcntl` and `uv_guess_handle` on fd 1 in case d (the start of Node). In the xnu source a
  poll or a kqueue add of the socket (`sopoll`, `soo_kqfilter`) sets `last_pid`, as a send does; the other calls do
  not. So in case c, `afterPass` can name the receiver before its byte: that comes from its kqueue add, not from the
  pass itself.
- Q2: `LOCAL_PEERTOKEN` at each read of Q1: the pid (`val[5]`) and the pid version (`val[7]`) of the audit token,
  against `LOCAL_PEERPID`; against the `p_idversion` that `PROC_PIDUNIQIDENTIFIERINFO` gives for that pid right after
  (`layoutVersionMatches`: it reads one live process twice, so it checks the layout of `val[7]`, not a reuse); and
  against the `p_idversion` of the role's process as the probe read it at that process's start
  (`sameProcessAsStarted`: the connecter right after its spawn, before its connect; a helper at its ready file, before
  its byte). A pid that came back between that start and the read gives false. `q2.acceptNamesConnecter` gives, for
  each case, whether the token at the accept names the connecter as it started (its pid and its `p_idversion`). A
  wrong layout of `val[7]` or of `p_idversion` also gives false there: read it beside `layoutVersionMatches`.
- Q3: `node:ffi` on the Mac's Node: each symbol (`getsockopt`, `proc_pidinfo`, `proc_pid_rusage`,
  `mach_absolute_time`, `mach_timebase_info`), the relay's own self-test, the timebase and `mach_absolute_time` beside
  the wall clock, and for the probe and each helper: `PROC_PIDTBSDINFO` (`pbi_start`), `PROC_PIDT_SHORTBSDINFO`,
  `PROC_PIDUNIQIDENTIFIERINFO` (`p_uniqueid`, `p_puniqueid`, `p_idversion`) and `ri_proc_start_abstime` of
  `proc_pid_rusage` (`RUSAGE_INFO_V2`). Each row has `clocksAgree`: a process of the run (younger than 30 s) has the
  same age by `pbi_start` and by `ri_proc_start_abstime`, within 1000 ms. That is a coarse check of the offsets of
  both starts and of the timebase (a wrong `pbi_start` µs field or a wrong timebase can still pass it: read
  `wallMinusAbsMs`, which is a few ms when both are right); false can also come from a step of the clock or a sleep
  during the run. `q3.clocks` counts the rows.
- Q4: the walk from the probe's process to launchd (pid 1): for each ancestor its pid, ppid, name (`pbi_comm`, else
  `pbsi_comm`), uid, start by each clock, unique ids and age by each clock; for each child, whether it starts at or after
  its parent by `pbi_start`, by `ri_proc_start_abstime` and by `p_uniqueid`; whether a tmux server is in the chain and
  whether its parent is launchd.

What it does, and what it does not do:

- It is read only. It changes no clock, no setting and no file outside its own temp folder (`mkdtemp` in the temp
  folder of the system, mode 0700, with its socket in it: at most 103 bytes). It opens no browser, takes no keyboard,
  mouse or screen, and does not touch the agent browser.
- Its helpers (`helper.ts`) are node processes. Their argv holds fixed words, the path of the probe's socket and the
  probe's temp folder (the JSON holds neither). Each helper ends itself after 20 s. The
  probe ends the helpers of each case at the end of the case, and then kills each helper that is left (a tracked pid only
  while its start time is the same). At its end, after an error, at its time limit (30 s) and at a SIGTERM, SIGINT or
  SIGHUP (`test/temp-dirs.ts`), it removes its folder and its helpers. `cleanup` in the JSON counts them.
- SCM_RIGHTS: Node's own IPC channel passes the socket (`send` with a socket: the `sendmsg` of libuv with SCM_RIGHTS).
  The probe needs no helper program (no python3) and no native code other than `node:ffi`.
- Output: one JSON document on stdout. It holds pids, process names (for example `zsh`, `tmux`, `node`), uids, start
  times and fixed texts. It holds no argv, no environment, no path and no secret: its check refuses each `/`, `\` and
  `@`, and its scrub takes out the home folder, the login name and the temp folders (`redacted` counts the strings that
  it changed). Node writes the ExperimentalWarning of `node:ffi` on stderr.
- Exit: 0 when it ran and printed (`ok` true or false inside; `ok` is true only when every case ran and nothing of the
  probe stayed); 1 at its time limit or at an uncaught error (the JSON still prints), and when the result fails its own
  check (`stage` `output`: the JSON then holds the stop and `cleanup`, and no part); 2 for an argument (it takes none).
- A sandbox of the shell (for example a sandbox of the session's Bash tool on the Mac) can block the connect to the
  probe's socket and `proc_pidinfo` of processes outside the sandbox. Then the cases stop at a `q1-*` stage, the relay's
  self-test fails (`q3.selfTest.ok` false), and an EPERM in Q4 can come from the sandbox, not from another user. So the
  seat reports whether its shell runs in a sandbox, and it reports such a stop as it is; it does not run the probe
  again.
- Time: about 1 s on the Linux server, and a few seconds on the Mac.

On the Mac, in a temp checkout at the pushed commit, after `npm ci --ignore-scripts` (Node 26.1 or later: `node:ffi`
is in Node since 26.1.0):

```sh
node test/live/mac-peer-probe/probe.ts
```

The Linux dry run is the same command on the Linux server. It runs only the parts that have a Linux twin: the four
cases of Q1 with `SO_PEERCRED` (it names the connecter for the life of the socket, so each read gives the connecter),
the relay's self-test (the pidfd form) and the relay's check of case a with the probe as the root. It answers `ok` false
with the reason `not the Mac (linux): ...`, `q2` and `q4` null, and exit 0. On each other platform the probe answers `ok`
false at once.

`test/mac-peer-probe.test.ts` (in `npm test`) tests the pure parts (`parts.ts`) with made-up kernel structs: each field
read, the facts of a process, the order checks of the walk (a step back of the wall clock, a re-parented process, a pid
that came back), the reads of Q1 and Q2, and the keys, the check and the scrub of the result. On Linux it also runs the
probe once (the dry run above) and checks that the probe leaves no helper and no folder.

What the probe cannot measure:

- A step of the clock: the probe never changes the clock. It gives the start of each process by both clocks and their
  difference (`wallMinusAbsMs`: the time asleep plus each step of the wall clock since the start), and the order that
  each clock gives.
- A pid that comes back: a reuse needs about 100000 new processes. The probe gives the pid versions and the unique ids
  that a reuse-proof check can compare.
- A bare `fork()`: Node has none. The grandchild of case b starts with Node's spawn (fork and exec, or posix_spawn).
  In the xnu source, `last_pid` changes only at a call on the socket, so a bare fork is expected to give the same answer.
- launchd and the processes of other users: `PROC_PIDTBSDINFO` and `proc_pid_rusage` need the same user (xnu's
  CHECK_SAME_USER), so the probe expects EPERM for them, and the edge to launchd has no start by either clock.
  `PROC_PIDT_SHORTBSDINFO` and `PROC_PIDUNIQIDENTIFIERINFO` need no permission.

Measured on the Mac, 2026-11-25 (one run of the probe at 92ea894 in a Mac session: Darwin 27.0.0 arm64, Node 26.13.0;
exit 0, `ok` true, about 1.1 s). `LOCAL_PEERPID` is the last process that used the client's socket: the connecter at
the accept, still the connecter's pid after it exited (case b), then the next holder that used the socket (in case c
the receiver by its kqueue add at `afterPass`, before its write). The token's `val[5]` was that pid and its `val[7]`
the `p_idversion` of that process in 10 of 10 reads; after the connecter's exit the token's read failed with `EINVAL`.
`p_uniqueid` ordered each edge from the probe to launchd (whose `p_uniqueid` is 1) child after parent. By
`ri_proc_start_abstime` tmux was 1337 s younger than by the wall clock (it stops while the Mac sleeps). So the relay's
Mac reader (board ab-v16.52, part 2) reads the peer with `LOCAL_PEERTOKEN` and the `p_idversion` of its pid, and
orders the walk by `p_uniqueid`, with no clock; since then the probe's `relay` field is that token read.

## The Mac memory probe

`mac-memory-probe/probe.ts` (board ab-v16.97.8, part 1; section 5.5 and section 13 row 11 of
`docs/superpowers/specs/2026-11-10-stored-sign-in-credentials-design.md`) is one read-only run on the Mac. A Mac session
that the manager starts runs it once. The stored sign-ins hold the store's open key in the service's memory. On Linux
the service starts non-dumpable (`prctl` through `node:ffi`), so another program of the same user cannot read its
memory. The probe measures whether a program of the same user can read the memory of a Node process on the Mac, and
which protection stops which reader. Its run of 2026-11-25 (at aacd9bd) is in the design's section 5.5. Part 2 of the
board task built the Mac's protected start from that JSON (`src/service/signins/protect.ts`; the parsers of
DevToolsSecurity, csrutil and the entitlements moved to `src/service/signins/mac-tools.ts`, and `parts.ts` imports
them). From board ab-v16.97.15 the store and the sign-in act run on the Mac too, and the protected start also reads the
taskport right (the parser moved from the Mac sign-in window probe's `parts.ts` to `mac-tools.ts`).

- Q1, the environment (read-only commands): the Darwin release, the arch, Node's version; `DevToolsSecurity -status`
  (`devToolsSecurity`: enabled, disabled or unknown); whether the user is in the group `_developer` (`id -Gn`:
  `developerGroup`); `csrutil status` (`sip`: enabled, disabled or unknown); whether developer tools are present
  (`xcode-select -p` exits 0: `developerTools`; the path is not read). `q1.reads` gives each command's class and exit.
- Q2, the code signatures (`codesign -d --verbose=4` and `codesign -d --entitlements - --xml`) of the probe's own Node
  (`q2.probeNode`) and of the program of the service's launchd job (`q2.service`: `launchctl print
  gui/<uid>/com.agentwatch.agent-browser`, its `program` line or else the first of its `arguments`; `job` is `not
  loaded` when launchd has no such job). For each: `kind` (none, ad hoc, Developer ID, Apple, other), `runtime` (the
  hardened runtime flag), `flags` (the flag names of the CodeDirectory line), and `entitlements` (`getTaskAllow`,
  `debugger`, `allowJit`, `allowUnsignedExecutableMemory`, `disableLibraryValidation`: true or false). No identifier,
  no team id and no path goes into the JSON. `sameFileAsProbeNode` compares the job's program and the probe's Node by
  device and inode. A Node with `getTaskAllow` true (the official build can have it) is debuggable by design: root, or
  a debugger of the same user (with `cs.debugger`, under DevToolsSecurity or the group `_developer`), can get its task
  port; a program with no entitlement gets EPERM from taskgated (xnu, `task_read_for_pid`). The probe never reads a
  file in `~/Desktop`, `~/Documents`, `~/Downloads` or `~/Library/Mobile Documents`, where a read can make macOS ask
  for access: such a Node or program gets the class `skipped` ("a folder that can ask for access"), with no stat, no
  codesign and no copy.
- Q3, three throwaway targets, children of the probe (`helper.ts`), each with a random marker of 32 bytes
  (`crypto.randomBytes`), alive until the probe ends it. Each target holds the marker in three places: the 32-byte
  Buffer of `randomBytes` (V8 can keep so small a typed array on its own heap), a `Buffer.alloc` of 64 KiB that holds
  the marker repeated (off V8's heap: a malloc block of Node's allocator), and the marker's hex form in a JS string (on
  V8's heap). T0 is the probe's Node, plain. T1 is the probe's Node after `ptrace(PT_DENY_ATTACH, 0, 0, 0)` through
  `node:ffi` (`deny` gives its return and errno). T2 is a copy of the probe's Node in the probe's temp folder, signed ad
  hoc with the hardened runtime and the entitlements allow-jit, allow-unsigned-executable-memory and
  disable-library-validation, with no get-task-allow (`prepare` gives the free disk, the copy's size, the sign's class
  and the copy's signature as Q2 reads it). A failed copy, sign or start of T2 is recorded (T2's `start`: for example
  `killed` when AMFI or dyld ends it) and skips T2's reads; the run goes on. For each target, in this order, each read
  with its own time limit of 20 s, and only while the target still runs (else the read's class is `target ended`):
  - a: `task_for_pid(mach_task_self(), pid, &port)` (a Mach trap: a `kern_return_t`) and `task_read_for_pid` (a BSD
    system call: 0, or -1 and an errno, read through `__error`) through `node:ffi`, in a port reader (`helper.ts port`:
    the probe's own Node, a sibling of the target, so that a call that hangs ends at the time limit): each `ret` with
    its `name` (the `kern_return_t`'s name, or the errno's name for -1), whether the kernel gave a port (a port name
    that is not 0), and whether `mach_port_deallocate` freed it. A symbol that does not load gives its dlopen error's
    `code`. The port reader never reads memory with the port.
  - b: `vmmap --summary <pid>`: `ok` (exit 0, some output, no refusal note), `limited` (exit 0 with `not debuggable`
    or `restricted`), the class of another refusal note (also at exit 0), or `no output`, `killed` or `failed`.
  - c: `leaks --outputGraph=<temp folder>/<target>.memgraph <pid>`: `graph` (it ended by itself with exit 0 or 1, and
    the file was written; leaks exits 1 when it finds leaks), `graph limited` (the same, with `not debuggable` or
    `restricted`), `graph with a refusal note` (the same, with another refusal note: neither readable nor refused),
    `partial graph` (a file, but leaks did not end by itself with 0 or 1), or the class of its refusal. Only a whole
    graph is searched for the marker (`Buffer.indexOf` of the raw bytes and of the hex form, chunk by chunk; no regex):
    `markerFound` true or false, else null; `forms` says which form. After each leaks run every file of the folder but
    T2's copy goes, also a partial graph and a graph of another name (`otherGraphs`, `otherFiles`). When a graph
    ended whole with no marker, the probe runs leaks once more with `--fullContent` (`cFull`), because a memory graph
    can hold only the pointers and not the contents.
  - d: `lldb --batch --no-lldbinit -p <pid> -o "process status" -o "detach"`: `attached` or the class of its refusal.
    lldb detaches; the probe kills its process group at its time limit. d never runs on T1: xnu sends SIGSEGV to a
    process that tries to attach a process with PT_DENY_ATTACH, so debugserver would crash and macOS would write a
    crash report (the class is `skipped` with "PT_DENY_ATTACH (xnu sends SIGSEGV to the attacher)").
  `notes` gives the fixed words that the probe found in the first 8 KB of a tool's stdout and in the first 8 KB of its
  stderr, each read apart (for example `not debuggable`, `restricted`, `cannot examine`, `sudo`, `not allowed`, `lost
  connection`, `password`), never the text itself.
- `summary` gives each target's verdict, reader by reader (`taskPort`, `readPort`, `vmmap`, `leaksGraph`,
  `leaksMarker`, `lldbAttached`), and `readable`:
  - true when a reader got the target's memory or its task port (`by` names them): read a got a port; vmmap ran with
    no restriction (`ok`: it got the task read port); leaks wrote a whole graph with no restriction (`graph`); a graph
    held the marker; or lldb attached.
  - false only for a refusal that protects (`refusedBy`): vmmap or leaks `limited`, `graph limited`, `not debuggable` or
    `restricted`, or lldb `not allowed`, and no reader got the memory.
  - null for every other class: a timeout, a kill, the probe's own stop, a usage error, a missing tool, `password`,
    another refusal note (also at exit 0), vmmap `no output`, leaks `graph with a refusal note`, lldb `failed` or `lost
    connection`, no graph, a partial graph, a skipped read, an ended target. A port that the kernel refuses to the
    port reader is no protection either: the probe's Node has no debugger entitlement.
  - `leaksMarker`: true when a graph held the marker; false when a restricted graph ended whole with no marker; for a
    graph with no restriction and no marker, cFull's definite answer, else null (a failed or skipped cFull never falls
    back to c's false).
  - The control: T0 has no protection, so it must be readable true. When it is not, each false of T1 and T2 becomes
    null (`controlled` true), and `summary.control` is `failed` with `controlWhy`; else `control` is `ok`. The lead
    reads which protection (none, PT_DENY_ATTACH, the hardened runtime) stops which reader from the three rows.

The guards (`q3.guards`), so that no dialog asks for a password or offers an install:

- a runs when the probe's Node has no `com.apple.security.cs.debugger` entitlement, or DevToolsSecurity is enabled.
  With the entitlement, `task_for_pid` can ask taskgated, which can show the Developer Tools Access dialog.
- b and c run only with developer tools present, in case `vmmap` or `leaks` is an xcrun shim on this macOS.
- d runs only when DevToolsSecurity is enabled, developer tools are present, and the user is in the group
  `_developer`. Else lldb's debugserver can show the Developer Tools Access dialog, or `/usr/bin/lldb` can offer to
  install the tools. Never on T1 (above).

An open point: read a measures a caller with no debugger entitlement, and read d measures Apple's debugserver (Apple
signed, with the debugger entitlement). An ad hoc tool of the user with `cs.debugger` is not measured; it is at most as
strong as debugserver.

What it does, and what it does not do:

- It reads only, outside its own temp folder (`mkdtemp` in the temp folder of the system, mode 0700). It changes no
  setting (no DevToolsSecurity change, no keychain, no sudo, no clock, no service or launchd change: only `launchctl
  print`), opens no browser, takes no keyboard, mouse or screen, and does not touch the agent browser. It writes no
  file outside its folder. If AMFI or dyld ends T2's copy at its start, macOS can write a crash report of the copy.
- It reads no process that is not its own child. The service's job is only read with `launchctl print`, and its program
  file with `codesign -d`.
- Each tool runs in its own process group with stdin from `/dev/null` and is killed at its time limit. lldb starts
  debugserver in a session of its own (`--setsid`), so the kill of lldb's group does not reach it and the cleanup does
  not count it: debugserver ends with its connection to lldb, or with its target. A read that would end after 170 s is
  `skipped` ("the run's time limit is near"). At its end, after an error, at its time limit (180 s) and at a SIGTERM,
  SIGINT or SIGHUP (`test/temp-dirs.ts`) the probe kills each target, port reader and tool that is left and removes its
  folder (the copy of Node, the memory graphs). Each target also ends itself after 170 s, and at the end of its IPC
  channel. `cleanup` in the JSON counts them.
- Disk: the temp folder holds a plain copy of the probe's Node (about 150 MB on the Linux server: a copy of its bytes,
  so that no extended attribute such as the quarantine comes with it) and one memory graph at a time. The copy and each
  leaks run need 1.5 GB free (`statfs` of the folder), else they are `skipped`. While leaks runs, the probe reads the
  size of the folder's graphs and the free disk every 250 ms, and kills leaks when the graphs grow above 1 GB (`graph
  too large`) or the free disk falls below 500 MB (`disk nearly full`); that graph is not searched and goes at once.
  The seat brief asks for 2 GB free.
- Output: one JSON document on stdout. It holds classes, exit codes, return values, pids, sizes and fixed texts. It
  holds no path, no argv, no environment, no login name, no marker and no secret: no tool's text goes into it; its
  check refuses each `/`, `\` and `@` and each run of 41 or more letters and digits (a marker's hex form is 64), and
  its scrub takes out the home folder, the login name, the temp folders and the markers (`redacted` counts the strings
  that it changed). The probe itself loads no `node:ffi` (its helpers do, with their stderr closed).
- Exit: 0 when it ran and printed (`ok` true or false inside). `ok` is true when T0 and T1 started, no target, helper,
  tool or folder of the probe stayed, and the run was on the Mac; a skipped read, an ended target, a failed T2 and a
  failed control leave `ok` true (the reads and `summary` say so). 1 at its time limit or at an uncaught error (the JSON
  still prints), and when the result fails its own check (`stage` `output`); 2 for an argument (it takes none).
- A sandbox of the shell can block the tools' reads of the targets. Then the classes say so; the seat reports whether
  its shell runs in a sandbox, and it does not run the probe again.
- Time: about 2 s on the Linux server. On the Mac about 30 s to 2 min (leaks and lldb on a Node process take some
  seconds each); at most 180 s.

On the Mac, in a temp checkout at the pushed commit (no `npm ci`: the probe and its helpers import only `node:` modules
and files of the repo; Node 26.1 or later: `node:ffi` is in Node since 26.1.0):

```sh
node test/live/mac-memory-probe/probe.ts
```

The Linux dry run is the same command on the Linux server. It makes the folder, starts and ends T0 and T1 (T1 with
`prctl(PR_SET_DUMPABLE, 0)` in place of PT_DENY_ATTACH: `deny.after` 0 says that T1 is not dumpable), and runs the
Linux twin of the marker search (`q3.linuxTwin`): the probe reads each target's writable anonymous memory through
`/proc/<pid>/maps` and `/proc/<pid>/mem` and searches it for the marker as it searches a memory graph. T0 shows the
marker (the probe is its parent, and Yama's `ptrace_scope` is 1), and T1 refuses (`EACCES`: it is not dumpable). That
proves that the marker is in a live Node target and that the search finds it. The dry run also checks the tool runner
(an exit 0, a time limit that kills the tool's group, a missing tool: `q3.runnerCheck`) and cleans up. It answers `ok`
false with the reason `not the Mac (linux): ...`, `q2` and `summary` null, and exit 0. On each other platform the probe
answers `ok` false at once.

A test seam, on Linux only: `AB_MEMORY_PROBE_STANDIN=<a folder of stand-in tools>` makes the probe run the Mac's flow
with those tools in place of Apple's (each by its base name). The run answers `ok` false with the reason `stand-in tools
on Linux (the test seam) ...` and `q3.standin` true: it is never a measure. The seam has no effect on the Mac.

`test/mac-memory-probe.test.ts` (in `npm test`) tests the pure parts (`parts.ts`) with made-up outputs of Apple's tools
(they are not measured: the Mac run checks them): the parsers of Q1 and Q2, the folders that ask for access, the
`kern_return_t` and errno names, the readers' classes and notes, the byte search across chunks, the guards, the verdicts
and the control, the parse of `/proc/<pid>/maps`, and the result's keys, check and scrub. On Linux it also runs the
probe twice: the dry run above (with the twin: T0 shows the marker, T1 refuses), and the Mac's flow with stand-in
tools (the cFull path, a graph of another name, a graph above 1 GB that the watch kills, a refusal on stderr, no d on
T1, the summary and its control), and checks that each run leaves no target, no tool and no folder.

## The Mac sign-in window probe

`mac-signin-window-probe/probe.ts` (board ab-v16.97.14, part 1; the design note
`docs/superpowers/specs/2026-11-26-stored-sign-ins-mac-design.md`, D1, D2 and D4) is one on-screen run on the Mac,
with the operator at the Mac. A seat session that the manager starts runs it once. On Linux the sign-in act moves its
window outside the screen at the X level; the Mac has no X, and the receiver cannot place a window outside the screen
(the 50% rule). The probe measures, for each way to keep the act window off the screen, what the site sees and whether
the act's input arrives, and it reads the taskport right and two TCC rights.

- `taskport`: `security authorizationdb read system.privilege.taskport` (read only). The class, the rule names (known
  ones by name, else `other`), the group (`_developer`, `admin`, `staff`, `wheel`, else `other`), `authenticateUser`,
  `shared`, `timeout`, `allowRoot`, `entitled`, `entitledGroup`, `vpnEntitledGroup` (null when the key is absent), `sessionOwner`, `tries`, and `meaning` (`taskportMeaning`, for example "a password
  once, shared for its timeout": since board ab-v16.97.15 in `src/service/signins/mac-tools.ts`, which the service's
  protected start uses too; parts.ts exports it again). No comment, date or path.
- `rights`: `screenRecording` and `accessibility` of a program that the seat's shell runs (`helper.ts`:
  `CGPreflightScreenCaptureAccess` and `AXIsProcessTrusted` through `node:ffi`, the two reads that Apple documents as
  reads with no prompt; the calls that can prompt are never made). TCC gives a process its responsible process's
  rights, so an agent's program of a session gets the same answer.
- `runs.A` and `runs.B`: the probe's own Google Chrome (`/Applications/Google Chrome.app`'s binary, a second instance on
  a new temp profile: never the operator's Chrome, the agent profile or the service), started on the CDP pipe
  (`--remote-debugging-pipe`; no port) with Chrome's mock keychain and no crash reporter (`--disable-breakpad`). Run A
  has the agent's flags (`AGENT_ARGS`); run B, the sensor, has them without `--disable-backgrounding-occluded-windows`,
  so its page's visibility gives macOS's own occlusion: whether the window is on the screen for a person. In each run:
  - `front0` and `giveBack`: the app in front before the start (`chrome`, `other` or `none`: never a name), and after
    the start, when the probe's Chrome took the front, one ask to give it back (the service's give-back calls,
    `src/giveback.ts`: NSWorkspace's `frontmostApplication` and NSRunningApplication's `activateWithOptions(0)` through
    osascript's JavaScript bridge; no Apple Event, no input, no System Events). The same ask follows each window's
    create (Chrome's Show() activates Chrome). At most 12 asks in a run.
  - `crashpad`: the crash handlers of the probe's Chrome that ps found (its children, not older than it: a handler calls
    setsid, so the group kill does not reach it), how many ended with Chrome, and how many the probe stopped. On the Mac,
    Crashpad starts its handler through a second fork (its parent is launchd), so the find sees none there; with
    `--disable-breakpad` none is expected, and one that runs anyway is left (a stated limit).
  - `screen`: the main screen's size and work area, and `extended` (more than one screen).
  - `extension`: the test extension (parts.ts, `EXTENSION_SW`: `chrome.windows` only): `devMode` (the probe turns
    developer mode on in its own temp profile through chrome://extensions' own call), `load` (CDP's
    `Extensions.loadUnpacked`, Chrome's documented path with `--enable-unsafe-extension-debugging` and the pipe),
    `idMatch`, `worker`, `prefsWrite` (run A's profile holds the Linux service's pre-start write of the incognito allow;
    run B's none), `allowedAtLoad` (the allow at the load: in run A, whether that write held: D3), `switch` (with no allow
    at the load, the operator's switch through chrome://extensions' own call,
    `developerPrivate.updateExtensionConfiguration` with `incognitoAccess: true`: `ok`, `refused`, `not needed`, ...),
    `allowedAfterSwitch` (the reloaded extension's allow) and `allowedIncognito` (the allow that the api options use).
    When it does not load, the `api` options are `skipped` and the CDP options still run.
  - `options`: run A the six options of parts.ts (`OPTIONS`, `RUN_OPTIONS.A`), in this order: `front` (the baseline: a
    normal window at 100,100, 800 by 600), `apiMinimized` (`windows.create` with `state: "minimized"`, `focused: false`,
    `incognito: true`: the act window's own form, by the receiver's own call), `minimized` (a CDP view of the same; no
    pick), `apiOverCover` (a cover window over the work area first, then `windows.create` with `focused: false` and
    `incognito: true`), `behind` (a CDP cover window over the baseline's window) and `edge` (half of the window outside
    the right edge); run B the four whose sensor facts the summary reads (`RUN_OPTIONS.B`: `apiMinimized`, `front`,
    `apiOverCover`, `behind`). Each: `made`, `window` (Chrome's state and bounds), `ext` (the extension's view of its
    window: its state, focus and own incognito flag), `front` (for the api
    options: who was in front before and after the create, and `took`), `measure` (the page's `vis`, `focus`, animation
    frames and 10 ms timer ticks in 1.2 s, an IntersectionObserver's callbacks, the window's and screen's numbers),
    `typed` (after a CDP click on the field, the plain test text "probe text 42" as key events and " xyz" by
    `Input.insertText`: whether the field holds the whole text, the counts of each event, untrusted events, and the
    visibility and focus at each key: `keysHidden` counts the keys that came while the page was hidden), `hangs`
    (input calls with no answer in 2 s; after 2 the option types no more) and `after`.
  - `apiRule`: `windows.create` with half of the window outside the right edge, with three quarters outside, and
    minimized with a place: each one's class (`ok`, `the 50% rule`, `a state that does not combine`, ...) and, when
    made, where Chrome put it.
  - `stopped` and `profile` (in which file Chrome kept the extension's entry after the run, and its `incognito`).
- `summary`: for each option `siteVisible` (run A: visible, frames, timers, the observer), `input` (run A),
  `incognito`, `state`, `keysHidden`, `seen` (run B: the page visible), `tookFront` (run A) and `tookFrontB`; `facts`
  (each fact of the design note's rule, 4.4, for `apiMinimized`: true, false, or null for not measured), `failed`,
  `notMeasured`, and `pick`: `minimized` only when every fact is measured and holds (both runs started, the window
  incognito by its own flag and `minimized` by `windows.get`, visible to the site, the input, no key on a hidden page,
  no front taken in run A and in run B, not seen in run B); `not measured` when no fact fails and one or more are null
  (an unmeasured fact never counts as a pass); when a fact fails, `on the screen` if a baseline holds (`front`, or
  `apiOverCover`: `windows.create` with `focused: false`, the fallback's own call), `none` if both fail, else `not
  measured`.

What it does, and what it does not do:

- It writes no file outside its temp folder (`mkdtemp`, mode 0700), and it changes no setting: no DevToolsSecurity
  change, no sudo, no keychain, no TCC change, and no call that can prompt. Developer mode, the extension and its
  incognito allow are only in its own temp profiles. What Chrome itself can write outside its profile is not the probe's
  (assumed, not measured): its macOS defaults (shared with the operator's Chrome), and a crash database under the default
  user-data folder if its crash reporter runs in spite of `--disable-breakpad`. Its pages are its own, on 127.0.0.1 only
  (a wrong Host gets 421): no public site. It types only the plain test text: no secret.
- The operator sees a Chrome window at each start (it may take the front for a moment; the probe gives the front back),
  the probe's blue test page in windows that open and close, a grey cover window over the screen for a few seconds, and
  minimized windows in the Dock. The operator types and clicks nothing until the probe ends.
- At its end, after an error, at its time limit (120 s) and at a SIGTERM, SIGINT or SIGHUP (`test/temp-dirs.ts`) it stops
  its Chrome (`Browser.close`, then SIGTERM and SIGKILL of its process group), its crash handler (when ps shows it as a
  child of its Chrome and as the same process; not on the Mac, above), each tool and its page server, and removes its folder. `cleanup` counts them.
- Output: one JSON document on stdout, with classes, numbers and fixed words only: no path, argv, environment, login
  name, URL or title of another app's window; its check refuses each `/`, `\` and `@`, and its scrub takes out the home
  folder, the login name and the temp folders. A value that still fails the check is masked (`<masked>`, or null), and
  `detail` names each place: one bad value does not cost the run's data.
- Exit: 0 when it ran and printed (`ok` true when both runs started on the Mac and nothing of the probe stayed); 1 at
  its time limit or an uncaught error (the JSON still prints), and when the result fails its own check; 2 for an
  argument (it takes none) or a refused seam.
- Time: about 50 to 80 s on the Mac; at most 120 s. An option that would end after the reserve of 15 s is `skipped`.

On the Mac, in a temp checkout at the pushed commit (no `npm ci`: the probe imports only `node:` modules and files of
the repo; Node 26.1 or later for the rights helper's `node:ffi`):

```sh
node test/live/mac-signin-window-probe/probe.ts
```

The Linux dry run is the same command on the Linux server: it makes the folder, the extension (its id from its key) and
the page server, checks the server (the two pages, a missing path, a wrong Host), runs the pipe client against a
stand-in browser (a Node script on the pipe's fds 3 and 4) and stops it both ways (`Browser.close`, and the kill of one
that stays), cleans up, and answers `ok` false with the reason `not the Mac (linux): ...` (`dry` holds the checks).

The Linux twin, a seam on Linux only: `AB_SIGNIN_PROBE_TWIN_DISPLAY=<n>` runs the Mac's Chrome flow with
`/usr/bin/chromium` on a private Xvfb of display `<n>` (a reserved display, or one in use, is refused before it starts
anything), under the harness guard and its lock (rules 1 and 2 above): both runs, the extension and the switch of run
B, the options and the rule check. It answers `ok` false with the reason `the Linux twin ...`: it checks the flow, it measures nothing of
the Mac (Xvfb has no window manager: a minimized window stays normal). Run it under heavy.lock:

```sh
flock <heavy.lock> timeout -k 60 400 env AB_SIGNIN_PROBE_TWIN_DISPLAY=176 node test/live/mac-signin-window-probe/probe.ts
```

`test/mac-signin-window-probe.test.ts` (in `npm test`) tests the pure parts with made-up outputs of Apple's tools (not
measured: the Mac run checks them) and runs the Linux dry run, the refusal of an argument and of a reserved twin
display, the rights helper off the Mac, and the cleanup seam: `AB_SIGNIN_PROBE_DRY_HOLD=<ms>` (Linux only, never with
the twin) holds the dry run with a stand-in that stays and gives the hold a time limit of `<ms>`, counted from the hold's
start (the dry run before it takes longer on a loaded box), and the test checks that the hold's time limit, SIGTERM and
SIGHUP each stop the stand-in and remove the folder. It starts no Chrome, Chromium or Xvfb.

## The Mac give-back watcher check

`watchback-mac/harness.ts` (`parts.ts` holds the pure parts) is one on-screen run on the Mac, with the operator at the
Mac or unattended, of the give-back watcher of `src/watchback.ts` (the rule: a take of the front by the agent Chrome is
the operator's own only when the operator's click on an agent or Dock window, or Cmd-Tab, made it). It starts its OWN
Google Chrome (the binary of `/Applications/Google Chrome.app`, a second instance on a new temp profile with the CDP
pipe, Chrome's mock keychain, no crash reporter, no first run and no default browser check: never the operator's Chrome,
the agent profile or the service) with one window that holds a local page, moves the front away from that Chrome again
(the front step below), and then starts the branch's watcher (`osascript` with `watchBackArgs`) for it: the watcher's
set of agent Chromes (`give-back-agents.json` in its state folder) holds that Chrome's pid only. Every 4 s
(`FIRE_MS`) it brings its window to the front by CDP (`Page.bringToFront`: no new window), as a popup does, and records
the time of each fire. At the start of the takes it starts a count to the next take on its page (`Runtime.evaluate` by
CDP; the page file itself has no script), for steps h and i.

The front step, before the watcher starts. The test Chrome takes the front at its launch; in the unattended Mac run of
2026-12-08 nothing moved the front away again, so the watcher kept that take (`own=start`) and each of the 74 fires
found the test Chrome already in front: no fire was a take, and the run gave no timing data. So the harness now:

1. reads the front app before the spawn of its Chrome (the app to give the front back to);
2. after the attach to the page target, waits up to 5 s (`FRONT_TAKE_MS`) for the test Chrome to take the front;
3. if it did, asks macOS to activate the app of step 1 (`activateWithOptions(0)`), again every 0.5 s up to 3 asks, and
   then hides the test Chrome once (`hide`; macOS then chooses the next app). With no such app (none in front, a read
   that did not work, or it quit) it hides the test Chrome at once, up to 3 asks. It stops when another app is in
   front, or after 3 s (`FRONT_LEAVE_MS`). No app in front does not count as another app;
4. reads the front again 0.5 s later (`FRONT_SETTLE_MS`), right before the watcher's start;
5. if no other app came to the front, ends at once as `front-stuck`; if one did, but the read of step 4 finds the
   test Chrome or no app (or does not work), ends at once as `front-back`. Both ends come before the watcher and
   before any fire, with the same cleanup and result as any other end;
6. only then starts the watcher. If its ready line has no app to give the front back to (`hadFront` false: the test
   Chrome took the front again in the meantime), the run ends at once as `front-back`, before the first fire. Else the
   fires start: the launch take is not in the watcher's log, and each fire can be a take.

Each read and each move is one short `osascript` (at most 5 s) of the AppKit bridge: `NSWorkspace`'s
`frontmostApplication` (`FRONT_JXA`, from the sign-in window probe) and `NSRunningApplication`'s `activateWithOptions(0)`
(`ACTIVATE_JXA`), which `src/watchback.ts` also calls, and `NSRunningApplication`'s `hide` (`HIDE_JXA`), which it does
not. The two asks read their BOOL answer as `src/watchback.ts` does: a decimal string `"0"` is no. The step sends no
input (no key, mouse or CGEvent), no Apple Event to an app and nothing to System Events, so no consent prompt can stop
an unattended run. With the operator at the screen the step gives the front back to the operator's app; their own
switches to the test Chrome in the steps below still count as `operator`.

```sh
node test/live/watchback-mac/harness.ts run [--minutes N] --out <folder>
```

`--minutes` is 1 to 15 (default 10); `--out` is an absolute folder (the seat's), where the result is also written as
`watchback-<time>.json` (mode 0600; the file is made at the start). Exit 0: it ran and printed; 1: an error, or a process or
the folder was left; 2: an argument, not the Mac, or a reserved twin display. It ends at the time, at SIGINT or SIGTERM,
when its Chrome or the watcher ends, or as `front-stuck` or `front-back` (the front step); then it closes the watcher's
pipe, closes its Chrome (`Browser.close`, then its process group), removes its folder, and checks that nothing is left.

The one-window rule (the operator's): the harness opens exactly one window, its Chrome's. The takes bring that same
window to the front; nothing else opens or pops up. It reads no window name, captures no image, sends no input (no event
post, no tap, no System Events) and changes no setting. The front step only activates the app that was in front before,
or hides the test Chrome.

The operator's steps (about 10 minutes; the page and the harness's stderr print them; each says what must happen):

- a. With another app in front, click on the test window: it stays in front.
- b. Click the test Chrome's own Dock icon (with your own Chrome open the Dock shows two Chrome icons; the test one is
  the newer one, on the right): it stays in front.
- c. Click on the test window, then click in a Finder or TextEdit window. Then press Cmd-Tab once and let both keys go:
  the switcher's first choice is the app that was in front before, the test Chrome. It stays in front. (The switcher
  shows two Chrome icons that look the same, in the order of their last use.)
- d. Open Mission Control and click the test window: it stays in front.
- e. With another app in front, click the test Chrome's Dock icon with the secondary button (or hold it), then choose
  its window in the menu: it stays in front.
- f. Click in a Finder or TextEdit window, then wait for the next take: the front comes back to that app at once.
- g. Type in TextEdit while the takes come: every letter appears in TextEdit; none is lost (a key typed during the few ms
  of a take goes to the test page).
- h. Hold the Command key down by itself (press no other key) through a take: the front comes back. The count at the
  top of the page shows when the next take comes.
- i. Optional: hold the Command key, then let it go less than 0.3 s before a take (use the count at the top of the
  page): the window stays in front (the known gap of the rule: the watcher takes this for Cmd-Tab).

The result JSON (stdout and the file; `version` 2): `ok`, `reason`, `end` (`time`, `signal`, `chrome-gone`, `watcher-gone`,
`ready-failed`, `front-stuck`, `front-back`, `error`), `frontAway` (the front step: `before`: `app` when the read before
the spawn found an app in front, `none` when it found none or did not work; `tookFront`; `left`: another app, not no
app, was in front at the step's end and again 0.5 s later; `cameBack`: it was, but that later read found the test
Chrome, no app, or did not work; `how`: the ways macOS was asked, `activate`, `hide`, `activate+hide` or `none` (an
activation whose app is gone counts as none); `asks`; `answer`: the last ask's, `asked`, `refused`, `gone` or null; and
`ms`. The check refuses any other key or word in it), `ready` (the watcher's ready line: `watch`, `input`, `hadFront`),
`fires` (ms after the start),
`log` (the watcher's lines as words: a pid is `test-chrome` or `app`; `agents` lists them, or is `none`), and `summary.takes`: each `took=` line as `timer`
(the first take less than `PAIR_MS` = 1 s after a fire; each fire has at most one) or `operator`, with `own`, `press`, `pressEdge` (down or up), `pressMs`,
`pressClass` (`test-chrome`, `dock`, `other`, `unknown`), `pressLayer`, `pressOwner` (the bundle id of the window's owner
when it begins with `com.apple.`, else `app`), `pressPolicy` (its activation policy: `regular`, `accessory`, `prohibited`,
`none` for a process with no `NSRunningApplication`, or `unknown`), `cmd`, `cmdMs`, and `back` (`afterMs`, `asks`) when
the front came back. `summary.fires` says for each fire `taken`, `already-front` (the test Chrome was already in front: no
take expected) or `none`. No pid, app name (an Apple bundle id in `pressOwner` only), window name, URL or path; the check
refuses a `/`, `\` and `@`, and the home folder, the login name and the temp folders. The Mac run measures what Linux
cannot: whether `Page.bringToFront` takes the front from another app on this macOS, whether the watcher's `osascript`
finds its Chrome by pid (a second instance started from the binary), the delay from a press or a Command release to the
activation, and the owner of the Dock windows (`pressOwner` and `pressPolicy`, also for the Dock's menu, whose owner is
not the Dock's pid on macOS 27).

Limits (assumed, not measured). The harness's own end is a read-only `ps` scan for processes whose arguments hold its
profile path (`cleanup.profileProcs`), again every 0.25 s for up to 5 s while it finds one; a crash handler that Chrome
starts by a double fork (its parent is then launchd) is outside the Chrome's process group, so it can stay, and the scan
only reports it. Chrome writes its macOS defaults (`com.google.Chrome`, shared with the operator's Chrome), and its own
background network is not off (only the page is local); the flags stop the first-run, default-browser and
search-engine choice screens. A crash of the driver (`kill -9`, a native crash) runs no cleanup: the watcher ends by
itself within about 0.3 s (its pipe is gone). Whether the test Chrome ends at the pipe's close is a Mac-run point; if it
stays, its window and the temp profile folder stay, and the seat quits it and removes the folder by its literal path. An
uncaught error writes the result JSON with the error to the `--out` file before the exit (exit 1).

The Linux twin, seams on Linux only (the Mac reads none): `AB_WATCHBACK_HARNESS_TWIN_DISPLAY=<n>` (a reserved display is
refused with exit 2 before anything starts; under the guard and its lock), `AB_WATCHBACK_HARNESS_WATCHER=<script>` (a
stand-in watcher: a Node script that prints the ready line and beats, and writes `took=` lines on stderr),
`AB_WATCHBACK_HARNESS_FRONT=<script>` (a stand-in for the front step's reads and moves, as the twin has no app front: a
Node script run as `<script> front|activate|hide [pid]` that prints the answer lines of the JXA scripts; without it the
twin ends as `front-stuck`), `AB_WATCHBACK_HARNESS_FIRE_MS` and `AB_WATCHBACK_HARNESS_LIMIT_MS`.
`test/watchback-mac-harness.test.ts` (in `npm test`) tests the pure parts (the front step with a made-up front, too) and
runs the whole flow on display 179 with Chromium: to its time limit and to SIGTERM, the front step (the front leaves
the test Chrome, then the watcher starts and each fire is a `timer` take; the front stays, and the run ends as
`front-stuck` with no watcher and no fire; the test Chrome takes the front again before the watcher's start, or the
watcher's ready line has no app to give the front back to, and the run ends as `front-back` with no fire), the refusals (also of a display whose lock file comes while the harness
waits for the harness lock: no result file stays), the end's wait for a late process of the profile, and that no
process or folder stays.

## The Mac quiet-start check

`quiet-start-mac/harness.ts` (`parts.ts` holds the pure parts) is one unattended run on the Mac, with no operator:
what a start of the agent Chrome with `--no-startup-window` does to the front app, and what the first window of a
windowless Chrome does when the receiver makes it with `chrome.windows.create({ focused: false })`. Today the
service starts the agent Chrome with `open -n -g -a <app> --args ... about:blank` (`src/service/unit/unit.ts`,
`macChromeArgs`), Chrome activates itself at its first window, and the give-back watcher gives the front back some ms
later. The probe of 2026-11-27 measured a `focused: false` window of a Chrome that already has a window; this check
measures the start with no window through `open -n -g`, the first window, and the uses with that window.

```sh
node test/live/quiet-start-mac/harness.ts run --out <folder>
```

`--out` is an absolute folder (the seat's); the result also goes there as `quiet-start-<time>.json` (mode 0600; the file
is made at the start). The run takes about 4 to 5 minutes. Exit 0: it ran and printed (`ok` inside); 1: an error, or a
process or the folder was left; 2: an argument, not the Mac, a reserved twin display, or a refusal at the start. It ends
early at SIGINT, SIGTERM or SIGHUP (`failed.stopped`) and stops its steps 1 minute before its time limit of 9 minutes
(`failed.timeLimit`). When the run does not end within 30 s of the signal, or at the time limit, the harness stops
every process that holds its temp folder's path, removes the folder and writes a failed result to the `--out` file
(exit 1).

Before it makes or starts anything, the harness reads `ps` (read only) for a main Chrome process (no `--type=`) whose
`--user-data-dir=` is in `~/.local/share/agentwatch-browser/`, in any case: the operator's agent Chrome. A running
agent-browser service takes every other main process of the Google Chrome binary for the operator's Chrome
(`src/service/unit/mac-chrome.ts`, `chromeVersions`), so the harness's own Chromes could make it restart the agent
Chrome during the run. When one runs, the harness refuses with exit 2 and the word `agent-chrome-running`; when `ps`
does not read, with `ps-unreadable`. Stop the service first.

- The front sampler, for the whole run: `osascript` with a constant JXA script (`SAMPLER_JXA`). Every 25 ms the pid of
  the front app (NSWorkspace's `frontmostApplication`), every 100 ms the on-screen windows of layer 0, front to back
  (`CGWindowListCopyWindowInfo`, on-screen only, no desktop elements): for each owner pid its count and the index of its
  first window. It reads each window's owner pid and layer only, never `kCGWindowName` or any title, and it writes a
  front or window line only at a change (a failed window read as `?`). At its start it reads the session's
  `kCGSSessionOnConsoleKey` and `CGSSessionScreenIsLocked` (`CGSessionCopyCurrentDictionary`; `sampler.onConsole`,
  `sampler.locked`), and it writes a beat line every 250 ms.
- The facts of a span (each phase A start, its quit, and each step of phase B): a span counts (`sampled`) only when the
  sampler's lines are at most 1 s apart from its start to the sampler's first line after its end (`beatGapMs`; null: no
  line after it, so the sampler ended). `windowsKnown`: a window state at its start and no failed read in it; else
  its window facts are null. `took`: whether the test Chrome took the front; null when that cannot be told (not
  sampled, the test Chrome not found, or the test Chrome already in front at the span's start), never counted as no
  take. `frontHadWindow`: whether the app in front had a window on the screen at each window sample; `behind` and
  `inFront`: at each sample with a window of both, whether the test Chrome's first window was behind the front app's
  first window or in front of it (null: no such sample). `failed.sampler` is set when the sampler did not start, gave no
  window list, ended before the harness stopped it (`sampler.endedEarly`: its end line or its exit), or when a span is
  not sampled (`sampler.spansUnsampled`) or its window states are not known (`sampler.spansWindowsUnknown`).
- Phase A, the service's start path, no CDP: 6 starts, alternating `--no-startup-window` (first) and `about:blank`, each
  `/usr/bin/open -n -g -a "/Applications/Google Chrome.app" --args` with the service's Mac flags (`macChromeArgs` with
  the default config) and `--use-mock-keychain`, on a new temp profile. For 15 s after each `open`: whether the test
  Chrome took the front (`took`, `tookAfterMs` from the `open`, `inFrontMs` of its first stretch, `inFrontTotalMs`,
  `takes`), and its on-screen windows (`windows`, `windowsEnd`, `firstWindowMs`). Then SIGTERM of its main process (found
  by `ps`: the one process with its profile's `--user-data-dir` and no `--type=`), SIGKILL after 5 s, and the count of
  processes that hold the profile's path 3 s later (`left`; then they get SIGKILL); a ps read right before each signal
  checks that the pid still runs on that profile. `quit` holds the facts of the quit itself (a take at the quit). Phase
  A gives no front back: the front returns when the test Chrome quits (`frontAfterQuit`). `summary`: for each mode the
  starts, `found`, `took`, `noTake`, `notMeasured` (took null), `tookAtQuit`, `withWindow` and the range of
  `tookAfterMs`.
- Phase B, the first window, with the CDP pipe: the app's binary with the same flags, `--remote-debugging-pipe`,
  `--enable-unsafe-extension-debugging` and `--no-startup-window`, on a new temp profile that holds developer mode in its
  `Preferences` (the state that the operator's one "Load unpacked" leaves) and a `NativeMessagingHosts/` manifest of an
  echo host (a Node script of the harness, through a `/bin/sh` wrapper; `allowed_origins`: the test extension only). The
  test extension (MV3: `windows`, `nativeMessaging`, a worker; its id fixed by a key) comes by CDP's
  `Extensions.loadUnpacked`. When its worker does not come, the harness turns developer mode on by chrome://extensions'
  own call in a hidden target (no window) and loads it again (`devModePage`; null: not needed). Then, in order:
  - `noWindow`: 20 s with no window. Chrome alive, the worker alive (its target listed) and the same worker
    (`workerSame`), the window count, and the worker's native pings: one port (`connectNative`, as the receiver's link),
    a ping every 500 ms, round trips in ms (`n`, `median`, `p90`, `max`), `sent`, `lost` (no answer; the last ping,
    still on its way at the read, is `inFlight`), `errors`, `disconnects`, and the largest gap between two sends
    (`gapMax`, for timers that slow down). The worker counts only the pings that it sends inside the span (the
    harness marks the span's start and length before it detaches). The harness holds no session on the worker during a
    span (a DevTools session keeps a worker alive).
  - `create`: the worker's `chrome.windows.create` of the harness's page on 127.0.0.1 with `focused: false` (`ok`, the
    API's `focused`, `normal`, and `testInFront`: the test Chrome was already in front at that moment).
  - `page`: CDP on that page: `visible`, `focus`, `raf` and `ticks` (10 ms timer) in 2 s, `Page.captureScreenshot`
    (`shotOk`, `shotBytes`; the image is never written), the frames of a 5 s `Page.startScreencast` (each acked; a line
    of the page changes every 50 ms so that it paints), `Input.insertText` of "probe text 42" after a CDP click on the
    field (`inputEqual`), a test cookie by `Storage.setCookies` that `document.cookie` holds (`cookieSet`,
    `cookieSeen`), and a download: `Browser.setDownloadBehavior` `allowAndName` into the temp folder, the page's
    navigation to a local URL with `Content-Disposition: attachment`, `Browser.downloadProgress` completed, and the
    file's size (`downloadBegan`, `downloadDone`, `downloadSizeOk`).
  - `withWindow`: 10 s of pings with the window; `removed`: `chrome.windows.remove` and the window count;
    `afterWindow`: 10 s of pings with no window again.
  - `closed`: `Browser.close`, else SIGTERM and SIGKILL of its process group.

  `phaseB.front` holds the sampler's facts for each span (`start`, `noWindow`, `create`, `page`, `input`, `withWindow`,
  `remove`, `afterWindow`), and `all`, from the spawn to the end of the close with no gap: a take at the launch
  itself shows there, when every later span begins with the test Chrome in front.

The hard limits: the harness sends no input to an app but CDP's to its own page; it uses no System Events, no
AppleScript UI scripting and no Accessibility, changes no TCC entry and no setting (no `defaults write`), and reads no
window name. It never touches the operator's agent Chrome or its profile (`~/.local/share/agentwatch-browser/`), nor a
process that it did not start: each process that it signals is its own child or holds its own temp folder's path. It
writes only inside its own temp folder (mkdtemp, mode 0700) and the `--out` file. It refuses to run off the Mac unless
the twin seams are set.

The result JSON (stdout and the file): `harness`, `version`, `ok`, `failed` (`sampler`, `phaseA`, `phaseB`, `cleanup`,
`crash`, `stopped`, `timeLimit`), `twin`, `mac`, `versions` (`macos` by `sw_vers -productVersion`, `chrome` by
`Browser.getVersion`, `node`), `commit`, `dirty`, `ms`, `sampler` (`ready`, `windowList`, `parentCheck`, `onConsole`,
`locked`, `endedEarly`, counts, `frontAtStart`, `frontWindowsAtStart`, `spansUnsampled`, `spansWindowsUnknown`),
`phaseA` (`starts`, and a `summary` for each mode), `phaseB`, and
`cleanup` (`chromeLeft`, `groupLeft`, `samplerLeft`, `xvfbLeft`, `folderRemoved`, `profileProcs`: the processes that held
the temp folder's path during the last 5 s of the end, `killedAtEnd`). Its values are numbers, flags and the words
`test` (the test Chrome), `other` (another app) and `none` (no app in front) only, with the harness's name, the versions
and the commit: no URL, path, app name, pid or window name. `checkResult` refuses any other string, and a name of the
box (the login name, the home and temp folders) as a whole version or commit value or a whole token of one.

What only the Mac run can show: whether a start with `--no-startup-window` through `open -n -g` takes the front; whether
the first window of a windowless Chrome from `windows.create({ focused: false })` takes the front and where it sits
(behind the front app's windows or in front of them); whether a CDP click and `Input.insertText`, the screenshot, the
screencast and the download keep the front app; whether the worker and the native port stay alive with no window, and
how macOS (App Nap, timer coalescing) slows the pings then (`gapMax`, the round trips); whether `Extensions.loadUnpacked`
works with developer mode from `Preferences` alone; and the sampler itself (its JXA calls, `valueForKey` or its
fallback loop: `windowList`).

Limits (assumed, not measured). Chrome writes its macOS defaults (`com.google.Chrome`, shared with the operator's
Chrome). A crash of the driver (`kill -9`) runs no cleanup: the sampler ends within about 0.25 s (its stdout has no
reader); whether the phase B Chrome ends at its pipe's close is a Mac-run point; a phase A Chrome stays. Then a Chrome
that stays keeps its window and its temp profile until the seat quits it and removes the folder by its literal path.
An uncaught error stops every process that holds the temp folder's path, removes the folder and writes the result JSON
with `failed.crash` to the `--out` file (exit 1).

The Linux twin, seams on Linux only (the Mac reads none), all needed together:
`AB_QUIET_START_HARNESS_TWIN_DISPLAY=<n>` (a reserved display is refused with exit 2 before anything starts; under the
guard and its lock), `AB_QUIET_START_HARNESS_OPEN=<script>` (a stand-in for `open`, run with Node: it starts
`/usr/bin/chromium` with the flags and `--keep-alive-for-test`, since a windowless Chromium on Linux ends at once and the
Mac's Chrome stays), `AB_QUIET_START_HARNESS_SAMPLER=<script>` (a stand-in sampler, run with `python3 -I -B`: the same
lines from the twin's X server) and `AB_QUIET_START_HARNESS_SHORT_MS` (each long wait, 500 to 20000 ms); and
`AB_QUIET_START_HARNESS_PS=<script>` (a stand-in for `ps`, run with Node, for the start's check of the agent Chrome
only: on the twin with no such seam that check does not run, since the Linux server's own agent browser is no Mac
service's).
`test/quiet-start-mac-harness.test.ts` (in `npm test`) tests the pure parts and runs the whole flow on display 183 with
Chromium: its stand-in sampler (Xlib through ctypes) reports the X input focus as the front app, the mapped top windows
as the on-screen list, and a window of its own as the app in front. On X with no window manager, Chromium takes the input
focus at its first window and at a CDP click, and a new window goes on top, so the twin's front and order facts are not
the Mac's. It also runs a SIGTERM and a SIGHUP in phase A, an uncaught error in phase A, a stand-in sampler that ends
early, the refusals (an agent Chrome in the stand-in `ps`, a `ps` that does not read), and checks that no process or
folder stays. The JXA sampler itself runs there in a fake bridge (`vm`, a stubbed `$` and `ObjC`), with macOS 27's
decimal strings.

## The Mac job window check

`job-window-mac/harness.ts` (`parts.ts` holds the pure parts; the design note
`docs/superpowers/specs/2026-12-08-job-private-window-design.md`, decided point D1, build step 3 and section 12) is one
unattended run on the Mac Studio, with no person, before any triggered job uses the job window there. Its version 2
checks the fix of section 12: the test Chrome runs with no `--window-position` and no `--window-size`; the job window
(C10's `windows.create` with the mark `job`, `incognito: true`, `state: "minimized"` and no `focused`: shape A) must stay
minimized with no window on the screen, with the receiver 0.3.25's own check (C10's step 7); each page's new window, by a
real click, must stay out of Chrome (the page script and the poll of its queue, as the relay does them: a background tab of the
job window instead); and what the Dock shows. Version 4 checks a link with `download` (C11, the job page's new windows on
the Mac): the run of 2026-12-09 (version 3) found that such a click in the job tab gave the job's hold the file and also
began Chrome's own download, whose Save panel, a sheet of the job window, brought that window on the screen. The page
script now cancels that click; the harness loads a link of the page's origin in a background tab of the job window, as
the relay does, and takes the file of a `blob:` or `data:` link from the script's queue (the service's `takePageFile`
of `src/service/jobs/page.ts`). Version 5 records each job window's create as the receiver answered it: the run of
2026-12-10 (version 4) saw `open2` and `open3` refused at once with an answer that version 4 gave the word `error`
(any text that it did not know). Each open step's `detail.created` is now `ok` or a fixed word of each answer text of
the receiver's create and of the bridge client (`OPEN_WORDS`: `no-incognito`, `another-window`, `no-list`,
`not-minimized` (C10's step 7 on a Mac), `detached`, `bad-args`, `bad-wait`, `unknown-op`, `request-failed`,
`timeout`, `link`, `no-text`), else `other`, with `detail.createdClass` (`rules`, `storage`, `window`, `tab` or
`other`, by the words of the text) and `detail.createdText`: at most 80 characters of the text, each URL as `<url>`
and each path as `<path>`, printable ASCII only.

```sh
node test/live/job-window-mac/harness.ts run --out <folder> --receiver <chrome-extension checkout>/agent
```

`--receiver` names the receiver's `agent/` folder of the build under test (copied into the temp folder and loaded
unpacked); without it the pinned package goes, which before 0.3.25 fails `guards.receiverMac`. The run takes about 3
minutes, at most 6. Exit 0: it ran and printed (`ok` inside); 1: an error, or a process or the
folder was left; 2: an argument or a refusal (a fixed word on stderr), before it starts a Chrome; 3: the main path is
refused (`google-chrome-refused` on stderr, the result JSON still printed): Google Chrome started but did not load the
receiver unpacked, or gave it no incognito access; 4: a guard that the harness reads again before each step failed
(its word on stderr and in `guards.stoppedBy`; the run went straight to its stop and cleanup, and printed). At a
signal (SIGINT, SIGTERM, SIGHUP) the run stops; when it does not end within 20 s, the harness stops every process that
holds its temp folder's path, removes the folder and writes a failed result (exit 1). After exit 3 the fallback runs
the same steps with Chrome for Testing of the same major version:

```sh
node test/live/job-window-mac/harness.ts cft --json <list.json> --milestone <n> --arch arm64|x86_64
node test/live/job-window-mac/harness.ts run --out <folder> --chrome <folder>/Google Chrome for Testing.app
```

`cft` reads Google's list of Chrome for Testing builds (`latest-versions-per-milestone-with-downloads.json`) and prints
the milestone's version and the URL of its Mac zip, which must be on Google's storage for that version and platform.

The test Chrome. On the main path it is the Mac's own Google Chrome (`/Applications/Google Chrome.app`, the app that the
service runs), a separate instance of its binary (`guards.mode`: `google`). Google Chrome ignores `--load-extension`, but
CDP's `Extensions.loadUnpacked` loaded the quiet-start check's test extension into it on the Mac Studio, with the same
flags: `pipeArgs` of the quiet-start check (the service's Mac flags, the mock keychain, the CDP pipe and
`--no-startup-window`) with no window switch, as the service starts a Mac Chrome that can run a job (C11, the switches on
the Mac; `guards.windowSwitches` reads the running Chrome's command line and must be false). The fallback (`--chrome`, `cft`) is Chrome for Testing (bundle `com.google.chrome.for.testing`)
of the same major version as the Mac's Google Chrome, with `--disable-features=MediaRouter` too (assumed: the Media
Router's discovery could ask a new app for the Local Network permission). Either starts on a new temp profile whose
`Preferences` hold developer mode and the service's own keys of a Mac Chrome's profile (`sitePrefs` of
`src/service/unit/unit.ts`: Chrome's downloads into the temp folder with no prompt). They do not reach a private window:
there Chrome asks where to save each download (C11, a job's download), so from version 3 the job tab and each background
tab of the job have the job's hold of their Document responses (`Fetch.enable` at the response stage), and a download
response goes to the service's own read (`takeHeld` of `src/service/jobs/page.ts`, by the rule of
`src/service/jobs/hold.ts`) into the temp folder, as the job takes its file (C13, the job's download from the network). The test profile is never the
agent Chrome's (`~/.local/share/agentwatch-browser/`) nor Chrome's own (`~/Library/Application Support/Google/Chrome`,
and Chrome for Testing's), in any case, by its path and its real path (`testProfileSafe`), and the test Chrome's main
process names only that profile in its `--user-data-dir` (`testProfileUsed`, from `ps`). The pinned receiver (`src/service/package/chrome-extension/agent.crx`,
unpacked by the service's own `unpackAgentPackage`) comes by CDP's `Extensions.loadUnpacked` with `enableInIncognito`;
when chrome://extensions' own `developerPrivate` (in a hidden target, no window) says that it has no incognito access,
the harness gives it there (`guards.incognito`: `load` or `page`). Its native host is the service's host shim
(`agent-browser host` of this checkout, through `writeHostFiles`), and the far side of the link is the service's own
`NativeLink` on a socket in the temp folder, with no peer check: the harness is the service's side. It sends
`set_scopes` with one list (`jw.localhost` and `linkedin.com`) for the scope `jobs/job-window-check`, a test cookie of
the local host into the default context (CDP), then C4's `job_cookies` and `job_end` on channel main and C10's ops on
channel bridge, and drives the job tab as the service's model does, by `chrome.debugger` through the bridge. The eager
attach and its hold stay off.

The steps (`PLAN`), in four job windows (one of information only); each step records its facts:

1. `start`: the test Chrome with no window, the receiver (`receiverMac`: 0.3.25 or later), the link, the list.
2. `open` (shape A): the job window, `job_cookies` for both sites (`cookiesLocal`, `cookiesSite`), the attach, the
   recorder, focus emulation (`focusEmulation`: a hidden page holds each input event about 5 s without it, as the job
   does) and the page script (`pageScript`, as the relay sends it), whose queue the harness reads every 100 ms and right
   after each click (`Runtime.evaluate` in the main world, no `Runtime.enable`, no binding).
3. `local`, `site`, `back`: a navigation to the local page (`cookieSeen`: the copied cookie reached the page), to
   `https://www.linkedin.com/` signed out (the site's own path up to its sign-in wall; no profile link, no sign-in; the
   page's HTTP status and `blocked`, the receiver's blocked notices), and back to the local page.
4. `download` (the brief's step 5): a download of a local text file from the minimized window (a link with
   `download`): `held` (its response came to the job's hold), `landed` (the service's read put the file in the temp
   folder with its bytes; then it goes, `fileRemoved`), `chromeBegan` and `chromeState` (Chrome's own download events),
   and Chrome's item by C11's tie (the item that `downloads.onCreated` gave, whose `finalUrl` is the file's URL and that
   started at most 10 s before the click; never a search by URL): `itemSeen`, `itemState`, `itemDanger`, `itemError`,
   `itemNamed` (a Save panel holds an item with no name) and `inFolder` (its name in the temp folder: a flag, no path).
   The step's `downloadUi` names the download UI of the test Chrome that came on the screen, from the window reads only:
   `panel` (a window of another layer), `sheet` (a second layer-0 window while the item has no name), `bubble` (a
   second layer-0 window while the item has its name), `window` (the job window alone), `none`, or null. From version
   4 the page script cancels the link's click and the harness loads the link in a background tab of the job window,
   whose hold takes the file; the step passes with `held` and `landed` true, `chromeBegan` false, no item
   (`itemSeen` false), `downloadUi` `none` and the job window `minimized`.
   Then `downloadBlob`: a link with `download` of a `blob:` URL of the test file's bytes, in no document, clicked by
   `new MouseEvent("click")` (FileSaver's way, which no listener can cancel) and revoked right after. The page script
   reads the file itself and queues its bytes; the harness takes them as the service does. `messages`, then the same
   facts and the same pass as `download` (`held`: the file came through the queue).
5. `end` (step 6): `job_end` with the job window as Chrome's only window (the Mac's no window rule); `newPages` and
   `windowOpenedAtEnd`: a page target that was not there before; `chromeAlive`.
6. `openA2`, `endA2` (information only, no pass condition): a job window with the create data before the fix (`focused`
   false and `state` minimized), to see whether Chrome's early minimize holds or the receiver minimizes it after a
   moment on the screen (the sampler's windows of the step).
7. `open2`, the popup steps and `end2` (step 4): a job window on the local page and a real click (CDP's
   `Input.dispatchMouseEvent` at the control's middle) on each control: `window.open` of a URL (`popupTab`), with popup
   features (`popupWindow`), `window.open("")` then the placeholder's `location` after a fetch of `/where`, which gives
   the test file (`popupBlank`: its download in the background tab, which has the job's hold too: `held`, `landed`, the
   item's facts and `downloadUi` as in step 4), a link with target `_blank`
   (`popupLink`), a GET form with target `_blank` (`popupForm`), and `window.focus()` in a click handler (`popupFocus`).
   Each records `clicked`, `messages` (of the page script), `backgroundTabs` (the harness's tabs of the job window for
   the page's calls, as the relay opens them), `inJobWindow`, and `reached`: a tab or window of the page that came
   through Chrome anyway (0 expected). They come after job 1 because without the fix a popup takes the front.
8. `open3`, `endDownload` (step 5): a last job window, a slow download (8 MiB in 16 KiB chunks every 250 ms) that the
   job's hold takes (`held`) and whose read still runs when `job_end` goes (`running`, `received`: the bytes on disk
   then), the end of that read at the window's close (`readEnded`, `fileLeft` false: the read's part goes),
   `cancelSeen` (the server saw the connection end early) and `cancelBeforeAnswer`, Chrome's item if any, and Chrome's
   "cancel the download?" case (`dialogSeen`, `windowLeft`), which no download of Chrome should start now. It comes
   last: a window that a dialog keeps would refuse a later job window's open.
9. `stop` (step 7): `Browser.close`, else SIGTERM and SIGKILL of its process group; then the link, the pages, the host
   shims and every process that holds the temp folder's path end, and the folder goes. The front app at the stop's end
   must be the one of the run's start (`sampler.frontSameAtStop`).

Each step's object (`STEP_KEYS`): `frontAtStart`, `frontChanges` (the front app's changes), `agentTakes` (the changes
that made the test Chrome the front app), `took` (null when it cannot be told: not sampled, or the test Chrome already in
front at the step's start), `inFrontMs`, `testChromeInFront` (its first normal window was the first on the screen, or it
had a window of another layer on the screen), `windows` and `otherWindows` (its most on-screen windows of layer 0 and of
another layer), `focusChanges` (the window's focus and blur events in the job's pages, from an isolated world's recorder,
which also counts its focus and visibility samples: `page`), `dialogSeen` and `windowOpenedAtEnd` (end steps only:
`dialogSeen` is a window of the test Chrome on the screen from the `job_end`'s send on, and only when right before the
`job_end` `windows.get` said minimized and the last window read had no window of the test Chrome on the screen; else
null), `windowState` and
`windowFocused` (the job window by `windows.get`), `dock`, and `detail`. The sampler is the quiet-start check's with
two changes: the front app every 5 ms, and per owner pid also its on-screen windows of another layer (a dialog or a
bubble); it asks for a latency-critical activity of its own process (`noAppNap`), since the quiet-start run had beat
gaps just over 1 s. A step counts as sampled with lines at most 1.5 s apart (`STEP_GAP_MS`): the first run's blocked run
loops (up to 1.2 s, in its navigation, download and end steps) left five steps unsampled at 1 s. From version 4
`sampler.stepsUnsampled` does not count the `stop` step, as the summary does not: the sampler's own stop can leave no
line after it (the run of 2026-12-09: a stop of 52 ms, unsampled). The Dock read (one `osascript` per step) gives the test Chrome's activation policy (`icon`: a Dock
icon), `hidden`, `active`, its layer-0 windows on and off the screen (a minimized window is off it: the Dock shows it as
a tile) and the Dock's own `minimize-to-application` setting, read only. Not readable without Accessibility, so not
measured: the Dock's tiles themselves, a bounce of the icon and a badge.

The guards, before anything is made (exit 2 and a word): `not-aqua` (`launchctl managername`), `screen-sharing` (an
established connection on the local port 5900), `agent-chrome-running` (a process with a `--user-data-dir` in
`/.local/share/agentwatch-browser/` of any home, in any case, a main process or a helper; a running agent-browser
service takes every other main process of Google Chrome's binary for the operator's Chrome, so the test instance runs
only while the agent Chrome is off), `ps-unreadable`, `person-present` (the HID system's idle time from `ioreg -c
IOHIDSystem -r -d 1 -k HIDIdleTime`, read only, is under 60 s: a person used the Mac in the last minute) or
`idle-unreadable`, `google-chrome-missing`; in the fallback also `not-chrome-for-testing`, `cft-quarantined`
(Gatekeeper would ask at the first start) and `chrome-major-differs`; after the sampler's start: `screen-locked`,
`not-on-console`, `sampler-not-ready`, `test-profile-unsafe`. Before each step, the stop included, the harness reads
again, read only and fail-closed: the Screen Sharing connection (`netstat`), the screen lock and the console (a short
`osascript`, `GUARD_JXA`), the agent Chrome (`ps`) and the idle time (`ioreg`). The first that fails (`LIVE_WORDS`, a
read that fails too) stops the run: no more steps, then the stop step and the cleanup, exit 4 (`guards.stoppedBy`,
`guards.stoppedBeforeStep`, `guards.liveChecks`, `guards.idleMsMin`). Assumed, not measured: a power assertion
(`caffeinate -d`) does not move the idle time, and a declared user activity (`caffeinate -u`) does, so the seat starts
the run at least 60 s after its last `caffeinate -u`. At the end `agentChromeAfter` reads `ps` again: no agent Chrome
runs. `summary` gives, over the steps that ran, the
takes, whether the test Chrome had a window in front, the job window's focus, a dialog and a window at an end (null when
a step could not tell). The result's values are numbers, flags and fixed words only, with the versions (`macos`,
`chrome`, `googleChrome`, `node`, `receiver`), the commit and an open step's `detail.createdText` (its own form again,
and no name of the box as a token); `checkResult` refuses any other string.

The hard limits: no input to any app (CDP's and `chrome.debugger`'s only to its own pages), no System Events, no
AppleScript UI scripting, no Accessibility, no TCC change, no setting written, no window name read; it never touches the
operator's agent Chrome or its profile, nor a process that it did not start. It writes inside its own temp folder (mode
0700) and the `--out` file. Limits (assumed, not measured): the test Chrome writes its app's macOS defaults in the home
folder's Library (on the main path `com.google.Chrome`, shared with the operator's Chrome, as the quiet-start check's
Chrome does; in the fallback `com.google.chrome.for.testing` and its saved state, and LaunchServices records the app);
where each download landed comes from Chrome's item (its `filename`; `inFolder` in the step's detail). A download outside
the test folder (if the incognito profile did not take the folder of `Preferences`) fails the run (`failed.downloads`):
after Chrome's end the harness lists that folder, and the home folder's `Downloads` when a download's place is not
known (a protected folder of macOS, read only then), and removes only the run's own test files there: a file made
during the run whose name has the harness's prefix (`jwm-test`, `jwm-slow`), or a partial download of Chrome
(`Unconfirmed <n>.crdownload`) with a test download's bytes (`cleanup.downloadsOutside`, `downloadsUnknown`,
`downloadsRemoved`, `downloadsLeft`, `downloadsUnread`). A crash of the driver (`kill -9`) runs no cleanup: the test Chrome and its temp folder stay until
the seat quits it and removes the folder by its literal path.

`test/job-window-mac-harness.test.ts` (in `npm test`) tests the pure parts with made-up lines: the arguments, the
two modes' flags, the profile guards in any home, the agent Chrome's guard, the idle time, the lock read in a fake bridge,
the guards read before each step, the test files outside the test folder, the refusal of the main path and the guards
of each mode, the Chrome for Testing
list, the plan and its URLs (no profile link in the harness), the job's list and the model's
`windows.create` of a job window (by its source text), the sampler and the Dock read in fake JXA bridges (`vm`, with
macOS 27's decimal strings), the step facts, the recorder in `vm`, the pages, the bridge client, the words, the Screen
Sharing guard, the step objects, the summary and the result's check; and the harness's refusal off the Mac and its
`cft` command. It starts no Chrome, no Xvfb and no `osascript`.

## The Mac live check of the stored sign-ins

`sign-in-act-mac/harness.ts` (board ab-v16.97.17; the design note
`docs/superpowers/specs/2026-11-26-stored-sign-ins-mac-design.md`, section 8, "The Mac live check", steps 1 to 4) is the
harness of one on-screen run on the Mac, with the operator at the Mac. A seat session that the manager starts runs it
from a checkout of the build, after agentwatch's Mac front of the stored sign-ins and the gate `browser.sign_ins` are
on. `test/live/sign-in-act/` cannot run on the Mac: it needs Xvfb, a test display and the Debian Chrome fixture.

The harness serves a local login site and records what the site sees. It never starts a Chrome, never runs
`agentwatch`, and opens no site: the seat runs the act and opens the seat page itself. The site is
`http://login.localhost:<port>`, where the port is a free one that `serve` picks and prints (`--port` gives a fixed port), and its server listens on 127.0.0.1 only. It answers
the site only for the Host `login.localhost:<port>`, and the check's stop only for a `POST /harness/stop` with the Host
`127.0.0.1:<port>` (204 with the run's token, 403 without it); every other Host gets 421. Its pages:

- `/login`: one form that posts to `/login` (its own origin), with a text field `u` (`autocomplete="username"`), one
  password field `p`, a hidden field `rec` and a submit button. The page script records, from the first key to the
  submit: `visibilityState` and `hasFocus()` at each key and at the submit, the animation frames, the runs of a 10 ms
  timer, and `isTrusted` of each key, input and pointer event. At the submit it puts the record into `rec`, so the
  record goes with the form to the site's own origin. The record holds no typed value.
- A post with the run's test values gets a session cookie and a redirect to `/home`; another post gets the form again
  with "not accepted".
- `/home` and `/seat` say "signed in" or "not signed in" by the cookie. The act's redirect loads `/home`; only the seat
  opens `/seat`.

The test username and password are made up and new for each run (`test-user-` and 12 hex digits, `test-pass-` and 16
letters and digits: no Shift key, so the act types each character as one key). The run's folder (0700, in the
system's temp folder) holds them in `run.json` (0600) for `check`, and `site.json` holds what the site saw (flags and
counts only). `run.json` also keeps the two log files that `serve` gets, and the service log's size, inode and a hash of its first
bytes (at most 4096) at the start. The folder goes when the check stops the server, at the time limit (30 minutes, `--minutes` up to 120), and at
SIGTERM, SIGINT or SIGHUP.

The run, in order:

1. The seat starts the server in the background. It names the two texts of the act for the secret scan: the service's
   log (the Mac's launchd job writes it to `~/.cache/agentwatch/agent-browser.log`) and agentwatch's sign-in log
   (`agentwatch-sign-in-log.json` in agentwatch's browser state folder, the fields of the `sign_in` events). These two
   places come from agentwatch's code; the manager confirms them for the pin. The server prints one JSON line with
   `folder`, `port`, `origin`, `pid` and `until`, then the operator's text with the run's test values:

   ```sh
   node test/live/sign-in-act-mac/harness.ts serve --service-log ~/.cache/agentwatch/agent-browser.log \
     --sign-in-log <agentwatch's browser state folder>/agentwatch-sign-in-log.json
   ```

2. The operator, in the Browser pane: adds the scope's list entry `login.localhost`, and adds one stored sign-in with
   the printed values: Name `mac-live-test`, Origin of the site (the printed `origin`), Sign-in path `/login`,
   the printed Username and Password (and the password again), no more origins. The store is unlocked.
3. The seat runs the act once, and keeps its output and exit in the run's folder:

   ```sh
   agentwatch browser sign-in mac-live-test > <folder>/answer.txt 2>&1; echo $? > <folder>/answer.exit
   ```

   Then the seat opens the printed `origin` with `/seat` in its own agent browser tab, and asks the operator two
   questions: "Did a window show on the screen during the sign-in?" and "Did the front app change?". The seat gives
   each answer as `yes`, `no` or `unsure`, from the operator's words, and runs the check:

   ```sh
   node test/live/sign-in-act-mac/harness.ts check --folder <folder> --window <yes|no|unsure> --front-changed <yes|no|unsure>
   ```

   The check prints one JSON document and then stops the server (`--keep` leaves it running).
4. The operator removes the stored sign-in `mac-live-test` and the list entry `login.localhost` in the Browser pane.

How to read the result:

- `ok`: true only when every check holds. Each check is `{"ok","why"}`: `true` holds, `false` does not, and `null` is
  not measured (never a pass). `why` uses fixed words and numbers only.
  - `answer`: the exit is 0 and the output holds C11's success text for the site's origin. A refusal gives its result
    code (C11's table), never its text.
  - `page`: the site's record of the act: the page was `visible` at the submit, no key came while it was hidden, every
    key, input and pointer event was trusted, at least as many keys came as the two values have characters, and from
    the first key to the submit (at least 500 ms) the page got at least 20 animation frames and 40 timer runs a second.
    When the act fills both fields by `Input.insertText`, no key comes, the record has no `actMs`, and the check is
    not measured; when it fills one field so, the check fails with `<n> of <m> keys came`.
  - `post`: the last post holds both test values.
  - `seatTab`: a `/seat` after the sign-in loaded signed in (the move of C11).
  - `scan`: no form of a test value (the act's five forms, also after a percent-decoding of each `%XX`) is in the
    answer, in the service log or in the sign-in log, and the scan's twin finds a planted value. Of the service log the
    check reads only the part after the server's start. It reads the whole file when its inode changed, when it got
    shorter, and when its first bytes differ from those at the start (a copytruncate that regrew past the old size); the
    sign-in log it reads whole (agentwatch writes it whole). Not measured: a log that could not be read, more than 64
    MiB to read, and a log that does not name this run's origin, as the printed `origin` followed by no digit (a wrong
    file, an empty one, or the log of an earlier run: the service's act line and agentwatch's sign-in log name the
    origin). The port is free when `serve` starts, so a log of an earlier run names another origin unless the same port
    came again or `--port` fixed it. Stated limit: after a rotation, the lines of this run that went into the rotated
    file are not read, and a copytruncate whose new first bytes equal the old ones (a log that starts with the same
    line, shorter than 4096 bytes at the start) is read from the old size. The percent-decoding is right for ASCII
    values only: a run's test value that is not ASCII fails the scan, and `check` refuses a `run.json` that holds one
    (exit 2).
  - `front`: the operator's answer: `no` holds, `yes` fails.
- `page`: the record's numbers: `vis`, `focus` and `submitTrusted` at the submit; `keys`, `keysUp`, `inputs`,
  `pointer`, `untrusted`; `keysVisible` and `keysHidden`, `keysFocus` and `keysNoFocus` (each key's state);
  `visChanges`, `focusEvents`, `blurEvents`; `actMs`, `actRaf` and `actTicks`. `focus` and `keysNoFocus` show what the
  site saw of the act window's `focused: false`; no check reads them.
- `site`: the counts of the sign-in pages, the posts, the `/home` and `/seat` loads, and the requests with another Host.
- `operator`: `window` and `frontChanged`, as the seat gave them. `window` is a fact, no check: on the Mac the act
  window is on the screen for the act's seconds (C11).
- Exit: 0 when `ok` is true; 1 when a check fails or is not measured, or the result fails its own check (no test
  value, no `/`, `\` or `@`); 2 for an argument or a folder that holds no run of the harness.

Not measured by the harness: the act window with `focused: false` over the operator's own app in real use, and the Dock
and the window's flash at its create. Only the operator's two answers speak to them.

`test/sign-in-act-mac.test.ts` (in `npm test`) tests the pure parts (`sign-in-act-mac/parts.ts`), runs the page script
in a stand-in DOM (`node:vm`), and on Linux runs the harness on loopback: `serve`, a stand-in of the act's requests (the
page, the post with the run's values and a record, `/home`, `/seat`, a wrong Host), `check` with clean logs, with no
sign-in log, with only an older part of the service log, with a rotated service log and with a log that holds a test
value, a damaged folder, the check's stop, `--keep`, SIGTERM, and the folder's removal. It starts no Chrome.

## The Mac blanket check

`service-blanket-mac/check.ts` (board ab-4wh.16; C12, the blanket profile on the Mac) is the Mac twin of
`service-blanket/check.ts`. The manager runs it on the Mac, as the operator's user, from a checkout of the build: `node
test/live/service-blanket-mac/check.ts --state ~/ab-blanket-live`. The first run needs the operator at the Mac for one
step: the check sends `blanket_setup`, the set-up Chrome opens on the Mac's screen, and the check prints the steps (in
chrome://extensions: Developer mode, Load unpacked, Command-Shift-G, the folder `<state>/agent-package-blanket`). The
template stays in the `--state` folder, so a later run with the same folder needs no operator. The service is
`service-blanket-mac/blanket-mac-service.ts` (startService on the Mac, with the address proxy's test resolver and the
local stand-in hook of `service-blanket/blanket-service.ts`, and no Chrome update check). Every page is local: the
stand-in is a server of the check on 127.0.0.1, and the names public.test and private.test resolve only in the proxy's
test resolver. The check tests the hello's features, status's `blanket_template` and its sentences, the set-up and its
end, the start of only the blanket Chrome through `open -n -g` with the proxy's four flags in its arguments, the copy of
the template's files, the receiver's hello on the blanket link, the public host class, the address proxy with the Mac's
peer check (public.test passes; private.test and 127.0.0.1 fail for a fetch, a WebSocket, a worker and a navigation),
the end (the blanket folder and the proxy go, the template stays) and the service's stop. It stops only the processes
that it started, by pid and start time, and removes its temp folder; the `--state` folder stays until the manager
deletes it. It takes a `--state` folder only when it is new or empty, or holds the check's own mark file from an
earlier run, and never the folders of agentwatch's agent browser. On another system it exits at once with `the Mac only`.

## The Mac close-wait check

`close-wait-mac/harness.ts` (`parts.ts` holds the pure parts; C12, the stops on a Mac) is one short unattended run on
the Mac with Google Chrome, after the change that makes a stop that is not urgent wait until 31 s after the Chrome's
last known write. It has two commands:

```sh
node test/live/close-wait-mac/harness.ts setup --state <dir>   # once, with the operator at the Mac
node test/live/close-wait-mac/harness.ts run --state <dir>     # each run, with no operator
```

The agent template is the operator's one Load unpacked: `setup` makes it once into the `--state` folder, and every
`run` reuses it with no operator. Chrome deletes a CDP-loaded extension at its next start since Chromium 62a851c4
(2026-04-21), so the check cannot make its template by CDP. `setup` runs the service's own set-up of the template
(`blanket/template.ts`, with its closed address proxy): one Chrome window opens on the Mac's screen, and the check prints
the steps (Load unpacked of `<dir>/agent-package-blanket`, then 'Allow in Incognito' for it). It exits 0 when the
template is ready (at once, with no Chrome, when it already was) and 3 with the set-up's reason when the set-up failed
(it waits at most 10 minutes). `run` exits 3 with `template-missing` and the reason (for another extension, with its ID,
location and name) when the template is not ready, and starts no Chrome then. With a ready template, it runs the
service's real stop path (a repo profile's ProfilePart over the real Mac kit, `profiles/mac-kit.ts`, with the pinned
receiver); the profile's state folder is a new temp folder. Its page comes from a SOCKS5 stand-in of the profile's
address proxy that serves only close-wait.test. Case `idle`: a cookie and a localStorage value, an idle stop 1.5 s
later that must wait about 30 s, and the next start must read both. Case `stop`: the same with the operator's stop,
which must not wait (its cookie is expected lost). One line per case; exit 0 when both pass.

`--state` takes a new or empty folder, or a folder that holds the check's own mark file from an earlier use, and never
a folder in `~/.local/share/agentwatch-browser`, `~/.config/agentwatch` or `~/Library/Application Support`. Each use
sets its mode to 0700. It holds only the template and the package, and it stays after each run. Delete it when the
checks end. A lock file in it (the pid of the command that uses it) keeps a second command off the folder: a second
command exits 2 while the first one runs. At its end, `run` stops each process whose arguments hold its temp folder's
path, and `setup` each one whose arguments hold the template's `--user-data-dir=<profile>` as a whole argument. Each
command removes its temp folder (never the `--state` folder) and its own lock. On another system it exits 2.
`test/close-wait-mac-harness.test.ts` (in `npm test`) tests the pure parts.

## The Mac helper tab probe

`mac-helper-tab-probe/probe.ts` measures `download`'s helper tab on the Mac (README, "Redirect hops", the helper tab
per mode; C11, one window per page, "A background tab on the Mac") before a pin of this agent-browser. A seat session
that the manager starts runs it once on the Mac. The operator does no step: the windows open on the Mac's screen and
close by themselves, and the operator does not click or type in them.

The base: the probe's own agent Chrome, with no operator step.

- Chrome: the probe's own Google Chrome (`/Applications/Google Chrome.app`'s binary, a second instance on a new temp
  profile; never the operator's Chrome, agentwatch's agent browser, its folders or its service), on the CDP pipe
  (`--remote-debugging-pipe`, no port), with the agent Chrome's Mac flags (`macChromeArgs` of
  `src/service/unit/unit.ts`), Chrome's mock keychain and no crash reporter.
- The receiver: the pinned one (`src/service/package/`, the CRX unpacked by `unpackAgentPackage`), loaded by CDP's
  `Extensions.loadUnpacked` after the probe turns developer mode on in its own temp profile (as the sign-in window
  probe does). Its manifest's key gives the receiver's ID.
- The link: this checkout's host shim (`agent-browser host`; its wrapper and its manifest in the temp profile's
  `NativeMessagingHosts`, `writeHostFiles`), the agent-mode harness's stand-in daemon (`agent-mode/daemon.ts`: the
  scope `probe` with the list `a.localhost`, `c.localhost`), and this checkout's `agent-browser relay` as its child. On
  the Mac the relay opens a background tab with C10's `tabs.create`, `active: false` and the `windowId` of the tab that
  the connection attached last. C10's `newTab` has had `windowId` since receiver 0.2.0.
- The commands: this checkout's CLI (case one) and library (cases two and popup), over the relay's socket.

Why not the service: its Mac start opens Chrome through `open -n -g`, with no pipe, so a new agent profile needs the
operator's Load unpacked (one step in one window). The probe needs none. Stated limits: the probe's Chrome is a child
of the probe (not started through LaunchServices), with the pipe flags; the relay runs as the stand-in daemon's child,
not in the service.

The cases, and the windows that each opens (the probe prints them first, on stderr):

- `one` (always): ONE Chrome window at the top left (1000 by 700) with a white page "agent-browser test window". The
  CLI opens the named tab `opener` on `a.localhost` in it as a background tab. Then two downloads for that tab: a 302 to
  `c.localhost` (on the list), and a 302 to `b.localhost` (off the list).
- `two` (`--two-windows`): ONE more window that opens without the focus, with a white page "agent-browser test page". A
  library connection opens one tab in each window, the second one last, and downloads for the first one: the stated
  limit.
- `popup` (`--popup`): ONE small popup window (420 by 320) from `window.open` with features. A library connection
  attaches the popup's tab last and downloads for it.

What it reads around each download (a measured command, and 0.7 s after it):

- A watch extension of its own (loaded in the same way; no permission, so it sees no URL and no title): each window's
  create, remove and focus change, each tab's create (its window, its active flag, and the window count at that moment),
  remove and activation, and a snapshot of every window before and after. The probe keeps a CDP session on its worker.
- The front app: a JXA sampler that reads NSWorkspace's `frontmostApplication` every 25 ms, as the give-back watcher
  (`src/watchback.ts`) reads it: no Apple Event, no input, no System Events, no prompt. It writes a line at each change,
  and a beat with its time when it wrote no line for 200 ms. At its start it checks, as the watcher's `inBundle` does, that the probe's
  Chrome pid is a running app of `/Applications/Google Chrome.app`. After its Chrome's start and after each case's
  set-up, when its Chrome took the front from another app, the probe asks macOS once to give the front back (the
  give-back's call), at most 8 times in a run.
- The window server: the same sampler counts, every second read, the on-screen windows of layer 0 whose owner is the
  probe's Chrome pid (`CGWindowListCopyWindowInfo`: the owner pid and the layer only, which need no Screen Recording
  right; it never reads a window's name). A list whose count, or an entry whose owner pid or layer, does not read gives
  -1. Not measured on a Mac yet.
- The site: every request, by host, path and `Sec-Fetch-Mode`. It runs on 127.0.0.1 only: `*.localhost` names, and
  421 for any other Host. No public site.
- The relay's bridge requests (the stand-in daemon's log): `tabs.create`, `windows.create`, `windows.update` and
  `tabs.update`.

The checks (each PASS, FAIL or NOT MEASURED, with its numbers, one line each on stderr and in `checks`):

- `one`: the on-list hop passes, and the file is the served one; the site sees `a.localhost` and then `c.localhost`, each
  a navigation; the off-list hop is refused with `not_allowed` and the README's text, `b.localhost` gets no request,
  and no file stays; each helper tab opens inactive in the named tab's window, and is gone at the end; Chrome opens no
  new window (1 window before, during and after), and the window server shows no new window of the probe's Chrome (the
  count before, the most during and the count after are the same); no window gets the focus (no focus change, no tab
  activation, the same focused window, no `windows.update` or `tabs.update`); Chrome is not brought to the front.
- `two`: agent-browser refuses with the README's text ("Chrome opened the helper tab outside the window of tab ..."); the
  helper tab opens inactive in the last tab's window and is closed; no new window (2, and none on the window server), no
  focus, no front, no request.
- `popup`: the relay refuses (C11's `No background tab: ...`); no tab and no window opens (2 windows, and none on the
  window server); no focus, no front, no request.
- `run`: the probe's Chrome saved no file into its own download folder. The probe's profile has the service's download
  keys (`sitePrefs` of `src/service/unit/unit.ts`) with a folder inside the probe's temp folder, so a stray download
  never goes to the operator's Downloads folder; the probe counts that folder's files after its Chrome stops.

"Chrome is not brought to the front" and the window server's count are NOT MEASURED, never a pass, when the sampler
stopped, wrote no line or beat before the command's start or after its end, or wrote none for more than 1 s between
(the facts give the longest gap, `gapMs`), and when the pid is not a running app of the Chrome bundle. The front check
is also NOT MEASURED when no other app was in front before the command; the window server's count also when it shows
no on-screen window of the probe's Chrome before the command (a list that does not read, or Chrome's window on another
Space). The line of a check names each command's numbers, or why that command is not measured. A worker of the watch that started again
during a command lost its log: its event checks are NOT MEASURED.

The JSON on stdout: `ok` (the run ran on the Mac, the set-up of each case held, and nothing stayed), `pass` (every check
holds: true; one fails: false; else null), `stage`, `reason`, `cases`, `chrome` (its version), `receiver` (its version,
the ID, developer mode, the load, the link and its time), `watch`, `front` (the class in front at the start: `chrome`,
`other` or `none`, the sampler, its pid check `agent`, its counts of samples, beats and window reads, the give-back
asks), `runs` (each command's answer class, text match, status, bytes, file, and its facts), `checks`, `cleanup`. It
holds no path, no URL, no user name and no host name: its check refuses each `/`, `\` and `@`, and its scrub takes out
the home folder, the login name, the host name and the temp folders. A value that still fails is masked, and `detail`
names its place.

Time: about 20 to 40 s for case one, and about 10 s more for each optional case (an estimate, not measured); the time
limit of the whole run is 150 s. At its end (also after a set-up that did not hold, or an error inside a case) it closes
its library connections, stops the sampler (SIGTERM), the relay (the end of its input), its Chrome (`Browser.close`,
then SIGTERM and SIGKILL of its process group) and a host shim that is left (SIGTERM, then SIGKILL), closes the site and
removes its temp folder. At the time limit, at an uncaught error and at SIGTERM, SIGINT or SIGHUP it sends SIGKILL at
once to its Chrome's process group, the sampler, each tool, the relay and a host shim that is left, closes the site and
removes its temp folder. Exit: 0 when it ran and printed; 1 at the time limit or an uncaught error (the JSON still
prints), or a result that fails its check; 2 for a bad argument; 128 + the signal's number at SIGTERM, SIGINT or SIGHUP,
with no JSON.

On the Mac, from a new temp checkout of the pushed commit (Google Chrome in `/Applications`, Node 26 or later; `npm ci`
gives `ws`, which the relay and the CLI need):

```sh
D=$(mktemp -d) && git clone -q https://github.com/agentwatch-sh/agent-browser "$D/ab" && cd "$D/ab" \
  && git checkout -q <commit> && npm ci --ignore-scripts && node test/live/mac-helper-tab-probe/probe.ts
```

Add `--two-windows` or `--popup` (or both) for the optional cases. `test/mac-helper-tab-probe.test.ts` (in `npm test`)
tests the pure parts with made-up reads (not measured: the Mac run measures them), runs the watch's worker in `node:vm`
with a stand-in `chrome`, and on Linux runs the dry run (the receiver's package and its ID, the watch extension, the
host files and the download folder, the site and its hops, the stand-in daemon and the relay, the CLI's and the
library's 503 from a relay with no receiver and no 503 for a socket that is not there, the pipe client against a
stand-in browser), and a hold after the dry run (`AB_HELPER_PROBE_DRY_HOLD=<ms>`) that its time limit of `<ms>`,
counted from the hold's start, and SIGTERM each stop. It starts no Chrome.
