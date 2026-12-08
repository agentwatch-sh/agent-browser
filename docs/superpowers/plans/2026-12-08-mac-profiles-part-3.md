# Per-repo profiles, part 3 (the travel) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a session of one box browses in a Mac's agent Chrome with its own repo profile's state: the origin exports,
seals and sends that state in parts, the Mac imports it into a fresh folder and runs a travel's Chrome on it, and the
state comes back the same way, with a lease that keeps it in one place at a time.

**Architecture:** a new folder `src/service/travel/`: the seal (HPKE auth mode on the labeled forms of
`signins/seal.ts`), the travel key, the carrier pair, the bundle (export, import), the flow of one direction (`Sender`,
`Receiver`), the origin's lease (`OriginTravels`) and the serving side (`ServingTravels`), joined by one `TravelPart`
on the control door. A travel's Chrome is part 2's `MacProfileChrome` on the travel folder, a part of part 1's
registry under the travel's key, so the cap counts it. The daemons and the gateways only carry.

**Tech Stack:** TypeScript on Node (`node --test`, `tsc --noEmit`); `node:crypto` (X25519 by `diffieHellman`, HKDF
and HPKE's labeled forms by HMAC-SHA256, AES-GCM); `node:sqlite` (read only); libSystem through `node:ffi`;
`caffeinate` and `pmset` on the Mac. Every test runs on the Linux server with fakes and a fake clock.

**Spec:** `docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md` ("the design"), sections 1 to 3, 6,
7 to 10, 11 (steps 3, 7 to 10) and 12 part B. Also the daemon lead's shapes for part 3, version 1 (2026-12-08), with
this repository's lead's five review points ("the shapes"); part 2's plan `2026-12-08-mac-profiles-part-2.md` (its
interfaces); the receiver's `export_storage` (chrome-extension, branch `receiver-export-storage`, C4 and C6). Task 1's
texts hold over the design and the shapes where they differ.

## Global Constraints

- The shapes are the wire: the ops `travel_key_new`, `travel_key`, `travel_take`, `travel_sent`, `travel_end`; the
  events `travel_send`, `travel`; the status keys `travel_key`, `travels`; `remote[].travel`; the kinds and codes of
  their sections 3 and 4. Their eight open points are answered as they recommend (the travel key's public half in
  `travel_key`'s answer and in `status`, never in the hello).
- The five review points: the service alone gives a travelled scope its sign-in tools; the origin's
  `idle_stop_minutes` rides in the sealed bundle; a `start` refused with `in_use` or `away` (also in `returning`) goes
  again by the backoff within the call's 60 s, then the service's own 503 with `Retry-After: 60`; the early discard's
  confirm is the daemon's; the serving box renews in `receiving` and `live`.
- Values: a part of at most 524288 sealed bytes (524240 plain); `count` 1 to 256; a plain bundle of at most 67108864
  bytes; at most 8388608 bytes of storage for each origin; `origins.json` keeps 512 origins, a travel reads 64;
  `export_storage` waits 120 s; the lease is 30 min, renewed every 5 min, on each box's own clock; the way back at the
  serving box's end less 5 min; `returning` at most 10 min; the serving box deletes 10 min after `ready` back with no
  confirm; the first call waits at most 60 s, then 503 with `Retry-After: 60`; a resend waits 5 s, doubled to at most
  60 s, until the sender's deadline; a `note` of at most 4096 base64 characters; `seal` 1 to 2^31 - 1; a travel's key
  `t-[0-9a-f]{16}`, made by the origin.
- Secrets: no log line, argument, event, status or board item holds a part, a key note, a travel key, a cookie, a
  storage value or a sign-in value. The serving box keeps incoming parts and sign-ins in memory only and zeroes their
  buffers at their end; the origin keeps its outgoing parts sealed (0600 in 0700) only until `imported`.
- `starts_held` (part 2, Task 6) never holds a travel's export at the origin or the way back's import (they call the
  registry, not the door's wake); it holds a new travel's start on the serving box.
- The hello lists `travel` only from Task 12 (`TRAVEL_ON`, `false` until then); earlier tests use `feature: true`.
- Under `node --test` nothing runs `caffeinate`, `pmset`, `open`, osascript, tmutil, a real Chrome or a network call
  (`underNodeTest()` guards, injected seams). No new dependency; no task makes a licence judgement.
- Contract texts merge only after the daemon lead's explicit OK: this repository's lead sends all of Task 1's pairs (C4
  too); the daemon lead's part 3 build waits for them. Task 1 merges first, each later task after it.
- Repo text: no board IDs, no box names, no login name, no home path. A code comment only for what the code cannot show
  (a limit, an invariant, a trap, a link to a design section); never what the code does or why.
- Builders: native subagents, at most two at once. Each task: one review, one fix round, one narrow re-check, then the
  full suite once under both test locks (the shared outer lock first) with `timeout -k 60 3000 npm test`. No tool
  credit in a commit message; no commit skips its hooks.

## Review Focus

- A host-only cookie, a partitioned cookie and a session cookie come back as they left: `Storage.setCookies` with
  `domain` makes a domain cookie, so a host-only cookie goes by `url` (Task 7).
- A MacBook sleeps past a travel's end while its Chrome runs: at the wake, before any use, the Chrome stops, the folder
  goes and `gone` is sent (Task 10).
- The link drops at part 37 of 80, and the serving service restarts before it comes back: the new seal replaces the 37
  parts, the pull starts at 0, and no part of seal 1 opens in seal 2 (Tasks 8, 10).
- An agent's local call at the origin comes while `start` checks the profile: the start gets `in_use`, or the call
  gets the away 503; the state never runs on two boxes (Task 9).
- The origin's service restarts in `returning`: a new back note, a new seal, one import, and a late `part` of the old
  seal gets `travel_seal_stale` (Tasks 9, 10).

## Order and parallel work

| Task | Design step | Needs merged first | Can run beside |
| --- | --- | --- | --- |
| 1. The contract texts | 1 (part 3) | part 2's Task 1 | 2, 3 or 5 |
| 2. The size count | 3 | Task 1 (for the merge only) | 1, 3 or 5 |
| 3. The travel's origins | 7 (this repository's half) | Task 1 | 2 or 5 |
| 4. The receiver pin (0.3.23) | 7 | Task 1; the receiver's release | any |
| 5. The seal | 8a | Task 1 (for the merge only) | 1 to 4 |
| 6. The travel key and the carrier | 8b | Task 1 | 7 |
| 7. The bundle | 8c | Tasks 3, 4 | 6 |
| 8. The flow and one box's round trip | 8d | Tasks 5, 6, 7 | none |
| 9. The lease at the origin | 9 | Task 8; part 2's Task 6 | 10 |
| 10. The serving side: folder, lease, clock, ends | 10a | Task 8; part 2's Task 5 | 9 |
| 11. The serving side: Chrome, model, routing | 10b | Tasks 9, 10; part 2's Tasks 2, 4, 5, 6 | none |
| 12. The travelled sign-ins; the feature on | 10c | Task 11 | none |

Each task is one branch from `main`, mergeable on its own. The live check (the design's 12, part B) comes after Task 12
and agentwatch's N1 to N7.

## Open points for this repository's lead (each with a recommendation)

1. **The receiver refuses a remote scope's `"*"`.** C4's repo shape takes local scopes only, and so does this
   repository's `parseScopes`: a travel's link would fail closed. Recommended: the receiver's lead adds the feature
   `travel_scopes` (a remote scope with `"*"` in the repo shape) to 0.3.23 beside `export_storage`, with Task 1's C4
   pair, so the daemon lead gives one OK on C4; Task 4 pins it; Task 11 changes `parseScopes`.
2. **type_secret on a serving Mac.** C11's rule 8 keeps type_secret on Linux only until a Mac check, so review point
   1's three tools are two on a Mac. Recommended: a travelled scope gets type_secret wherever the service has it (Task
   12 wires it), with no exception for a travel.
3. **A refusal's form on C12.** The shapes give a refusal fields (`reason`; `box` and `back_by_ms`; `seal`), but C12's
   error line holds only `error`. Recommended: `{"ok":false,"error":"<code>","refusal":{...}}` for `travel_take`, and
   the refusal's fields in `travel_sent`'s `data`.
4. **The way back before the quiet windows** (6.8: 09:55Z and 20:25Z on NYSE days). The service has no NYSE calendar.
   Recommended: the daemon sends `travel_end` with `mode` `back` and a new `why`, `quiet`, at those times.
5. **"Both boxes" in the seal's info.** The service does not know its own box name. Recommended: the info binds both
   travel keys' public halves (the auth mode binds them too), the travel, `dir`, the repo key, and a bundle's `seal`.
6. **The size count's run.** The Linux server's repo profiles are in the operator service's state folder. Recommended:
   after Task 2 the lead asks the manager for one run of `agent-browser service travel-size` as the service's user; no
   builder runs it there; its counts go to the daemon lead.
7. **The fake for agentwatch's hermetic tests.** C12's fake has no travel. Recommended: after Task 12, if the daemon
   lead asks, a small task gives the fake the feature `travel` on Task 8's fakes.
8. **RFC 9180's vectors.** The RFC has no vector of DHKEM(X25519) with AES-256-GCM. Recommended: one code path for the
   AEAD ids 1 and 2; Task 5 runs Appendix A.1.3 (auth mode, AES-128-GCM); the travel uses AES-256-GCM.


### The lead's answers (2026-12-08)

1. As recommended: the receiver gets the feature `travel_scopes` in 0.3.23 beside `export_storage`, on its branch of
   the storage export, with Task 1's C4 pair; the daemon lead's OK on that pair comes before the receiver's release.
2. As recommended: no exception for a travel. A travelled scope gets `type_secret` only where the service has it
   (C11's rule 8), so on a Mac it gets `browser_sign_in` and `browser_sign_ins`.
3. As recommended.
4. As recommended: a new `why`, `quiet`, from the daemon. It changes the daemon lead's shapes, so Task 1's texts carry
   it for the daemon lead's OK.
5. As recommended.
6. As recommended: the lead asks the manager for that one run, as the operator service's user; no builder and no lead
   reads the operator service's state folder.
7. As recommended.
8. As recommended: one code path for the AEAD ids 1 and 2, tested with Appendix A.1.3; a part is AES-256-GCM under the
   context's exported key (the design, 6.5).

---

### Task 1: The contract texts of part 3 and their tests

**Files:**
- Modify: `docs/contracts/C11.md`, `C12.md`, `C13.md`; `test/contracts-c11.test.ts`, `-c12.test.ts`, `-c13.test.ts`

**Interfaces:** these sentences are what Tasks 2 to 12 and the daemon lead build to. Each Old is a unique fragment of
its file (line breaks not shown); its New replaces it. "(part 2)" marks an Old or a place that part 2's Task 1 makes
(branch `mac-profiles-contracts`, 856b36db, not merged): the builder takes that text as it merged, and the lead reads
the pair again if it changed. Each `<open point N>` gets the lead's answer before this task starts.

**C12** (15 pairs):

1. (part 2) A new item after the feature item of `starts_held`: "- The feature name `travel` (the Mac profiles design,
   part 3) joins that list too: the ops `travel_key_new`, `travel_key`, `travel_take`, `travel_sent` and `travel_end`,
   the events `travel_send` and `travel`, the keys `travel_key` and `travels` of `status`, and the field `travel` of a
   `remote` item and of a row of `profiles` (the travel, below). The service's hello has it on Linux and on the Mac.
   The daemon's hello lists `travel` too: the service sends the two events only to a daemon whose hello lists it."
2. (part 2) Old: "`pagefetch_starts`, `mac_quiet_start` and `starts_held` also come" New: "`pagefetch_starts`,
   `mac_quiet_start`, `starts_held` and `travel` also come".
3. Old: "`remote[].list` matches the scope pattern." New: "`remote[].list` matches the scope pattern. To a service whose
   hello lists `travel`, a `remote` item can have `travel`, a travel's key: `t-` and 16 lowercase hex digits."
4. Old: "as `{"scope","box","list","mcp_token":true}`. A service" New: "as `{"scope","box","list","mcp_token":true}`,
   with `travel` when the item has one. A service".
5. (part 2) A new item after the status item of `starts_held`: "- `status` gets the keys `travel_key` and `travels`
   (with the feature `travel` only): the travel key's state, and a row for each travel that the service holds (the
   travel, below)."
6. Old: "`"seed","receiver_off","cookie_loss"}`." New: "`"seed","receiver_off","cookie_loss"}`, with the feature `travel`
   also `travel`: `null`, or the key of the travel that holds the profile away (the travel, below); while it is not
   `null`, the row's `state` is `stopped` and its `agent_text` is C11's away text."
7. Old: "and `stopped` has the reasons `cap`, `exit` and `failed_closed` too (the repo profiles, above)." New: the same,
   then "With the feature `travel` the service also sends `travel_send` and `travel` (the travel, above)."
8. Old: "a cookie, a storage value or a payload." New: "a cookie, a storage value, a payload, a travel part, a key note,
   a travel key or a field of a travel route's body."
9. Old: "A call that a remote token admitted never gets past the method's check 1 (C11): it sends" New: "A call that a
   remote token admitted never gets past the method's check 1 (C11), unless its scope's travel holds stored sign-ins
   (C11, the travel): it sends".
10. (part 2) Old: "except the operator's `start` and send (`import`): of a profile's Chrome, the shared profile's Chrome
    and the blanket Chrome." New: "except the operator's `start` and send (`import`), a travel's export at the origin
    and the way back's import (the travel, below): of a profile's Chrome, a travel's Chrome, the shared profile's
    Chrome and the blanket Chrome."
11. (part 2) Old: "each repo profile's Chrome and the copy's Chrome of a seed." New: "each repo profile's Chrome, each
    travel's Chrome and the copy's Chrome of a seed."
12. Old: "`agent-browser service stop --all` stops them too. A limit:" New: "`agent-browser service stop --all` stops
    them too, and each Chrome on `<state>/travel.noindex/t-<16 hex>/profile`; then it deletes `<state>/travel.noindex`
    with no link followed (the travel, above). A limit:"
13. Old: "with `null` as the way back, and `"remote":[]` while it sends a cap;" New: "with `null` as the way back, and,
    while it sends a cap, `"remote":[]` to a service whose hello lacks `travel` (to one whose hello lists it, the
    `remote` items, with `travel` once a travel holds them: the travel, above);"
14. Old: "- The remote items. Until part 3 of the design (a repo's profile that travels to another box), a `remote` item
    of `set_sessions` gets no browser while repo profiles run." New: "- The remote items. With the feature `travel` a
    `remote` item gets a browser only through a travel, in both ways, never in a Chrome of this box's own profiles (the
    travel, below); the rest of this item holds for a service whose hello lacks `travel`. Without it, a `remote` item of
    `set_sessions` gets no browser while repo profiles run."
15. A new item after the item of pair 14:
    "- The travel (the Mac profiles design, part 3). A travel moves one repo profile's state (its cookies, the
    `localStorage` and IndexedDB of its origins, and the stored sign-ins whose `repos` hold its key) from its box (the
    origin) to a fresh folder on a Mac whose `browser.remote_serve` is on (the serving box), and back. Its key is `t-`
    and 16 lowercase hex digits, made by the origin. The daemons and the gateways carry its messages and keep none of
    its state: each clock, wait and resend is the service's.
    - The travel key. `travel_key_new` (`kind: daemon`, no field) answers
      `{"key":{"v":1,"secret":"<base64>","public":"<base64>"}}` (a new X25519 pair, 32 bytes each) for agentwatch's
      `tokens/agent-browser/travel-key.json`, in force only after a `travel_key` gives it back; while a key is in force
      it errors with `travel key exists`. `travel_key` (`kind: daemon`, field `key`) comes at each connect after
      `config` and `set_sessions`, before any other travel op, and answers `{"public":"<base64>"}`, or
      `{"public":null}` for `{"v":0}` or a `public` that is not its `secret`'s: then each travel gets `key_damaged`.
    - The carrier. The event `travel_send` (`send`, unique on its connection; `box`, the peer's; `kind`; the kind's
      body fields) goes only to a daemon whose hello lists `travel`, and again on the next connection while it has no
      outcome. The op `travel_sent` (`kind: daemon`: `send`; `outcome` `ok`, `refused`, `unreachable`, `too_old` or
      `busy`; `code` or `null`; `data`, the answer's or the refusal's fields (<open point 3>); for `start` `peer_key`,
      this box's pin of the peer's travel key) answers `{}`. The op `travel_take` (`kind: daemon`: `box`, `kind`, the
      kind's body fields, for `start` also `scope` and `peer_key`) gets the kind's answer fields at once, or the error
      of a code with its fields in `refusal` beside `error` (<open point 3>); the long work runs after the answer. After
      `unreachable`, `too_old` or `busy` a sender waits 5 s, doubled to at most 60 s, until its own deadline.
    - The kinds (body; answer; where it arrives): `start` (`session`; `travel`, `repo`, `joined`; the origin), `key`
      (`travel`, `dir`, `note`; none; the sender of `dir`), `ready` (`travel`, `dir`, `seal`, `count`; none; the
      receiver of `dir`), `part` (`travel`, `dir`, `seal`, `index`; these, `count` and `part`; the sender), `imported`
      (`travel`, `dir`, `seal`; none; the sender), `renew` (`travel`, `renewal`; `renewal`, `end`; the origin), `end`
      (`travel`; `mode` `back` or `drop`; `reason` `take_back`, `revoke`, `discard`, `too_large` with `mib`, or
      `failed`; none; the serving box), `gone` (`travel`; `reason` `end_passed`, `reboot`, `renewal_refused` or
      `switch_off`; none; the origin). `dir` is `out` (the origin seals) or `back`; `seal` is 1 to 2^31 - 1, one more
      at each new seal; `count` is 1 to 256; `index` is below `count`; `note` is base64 of at most 4096 characters, and
      `part` base64 of at most 524288 bytes. The codes: `travel_refused` with `reason` (`no_session`, `access_off`,
      `no_grant`, `no_pin`, `key_changed`, `key_damaged`, `in_use`, `away` with `box` and `back_by_ms`, `stopped`,
      `shared_mode`), `travel_unknown`, `travel_ended`, `travel_seal_stale` with `seal`, and `travel_part_missing`. A
      repeat does no harm: one repo's `start` from one box gives the same travel (`joined` `true`), a new note makes a
      new seal, a higher `seal` replaces the parts received, and `part` is a read.
    - `travel_end` (`travel`; `mode` `back` or `drop`; `why` `take_back`, `revoke`, `discard`, `switch_off` or
      `serve_off`, <open point 4>; `kind: operator`, `token` or `daemon`) ends a travel by the way back or with none. A
      `drop` takes only `kind: operator` with `via: web`, else `not the operator`; a travel that the service does not
      hold gets `no such travel`. `data`: `{}`.
    - The seal and the bundle (the design, 6.5). HPKE (RFC 9180) auth mode, DHKEM(X25519, HKDF-SHA256), HKDF-SHA256,
      AES-256-GCM: the receiver of a `dir` sends the public half of an own key (in memory only) in `key`'s note, sealed
      from its travel key to the sender's pinned one; the sender seals the bundle from its travel key to that own key,
      in parts of at most 524240 plain bytes, each bound to the travel, `dir`, `seal`, its index and the count
      (<open point 5>). The bundle is JSON of at most 64 MiB: `v`, `repo`, `cookies`, `storage`, `too_large` and, on
      the way out only, `sign_ins` and `idle_stop_minutes`.
    - The export and the import (the design, 6.2 and 6.3): the cookies by `Storage.getCookies`; the storage by C4's
      `export_storage` (`max_bytes` 8388608) of the 64 newest origins of `<state>/profiles/<key>/origins.json` (0600:
      the origins of the main frames that the profile's tabs committed, newest first, at most 512), else of the `https`
      origins of its cookies' hosts; at most 8 MiB for each origin and 64 MiB in all (cookies alone over it end the
      travel with `too_large`); the granted stored sign-ins only while the store is open. The Chrome of an export or an
      import starts for that work alone (no use, no event, no share of the cap), and `starts_held` holds neither.
    - The lease at the origin. `<state>/profiles/<key>/travel.json` (0600) is the truth; the outgoing parts wait in
      `travel-out/` beside it until `imported`. `start` gets `no_session` (no profile), `stopped` (`control` `false`),
      `key_damaged`, `in_use` (a use) or `away` (away to another box, or `returning`); else the service writes
      `travel.json`, answers, and stops the profile's Chrome (`stopped` with `idle`). The lease ends 30 minutes after
      `start`'s receipt on the origin's clock; a `renew` received at `r` moves it to `r` plus 30 minutes when later.
      While it holds, the profile starts no Chrome for a use or a seed, a local use gets C11's away 503, and a send gets
      `The sign-in for <domain> was not sent: this repo's browser is on another box now (<box>).` At `ready` back the
      lease is `returning` for at most 10 minutes, also past its end; then the import, `imported` back and `ended`; no
      bundle is imported twice. A loss (no `ready` back by the end, no import in `returning`, or a `gone`): the profile
      is used as it left, `travel` goes with `lost`, each later message of that travel gets `travel_ended`, and
      `operator_text` gets
      `The browser state of the repo <repo> did not come back from <box>: its changes there since <HH:MM> UTC are lost, and the repo uses its state from before the trip.`
      until the repo's next travel. `travel_end` `back` sends `end` back, and each `renew` answers `end` `true` until
      `ready` back; `drop` ends the lease at once and sends `end` drop. A start of the service keeps `travel.json` and
      counts a whole lease from that start.
    - The serving box. In the shared way it refuses each travel (`shared_mode`). The folder
      `<state>/travel.noindex/t-<16 hex>/` (0700) holds `profile`, `home`, `parts` and `lease.json` (0600, with its end
      on the Mac's CLOCK_MONOTONIC and `kern.bootsessionuuid`); `travel.noindex` has `.metadata_never_index` and a
      sticky Time Machine exclusion, as C13's job store. The travel's Chrome is a repo profile's Chrome on the Mac
      (above) on that folder, under the travel's key, with `"*"` for each scope and the box's names in `exclude` (the
      receiver's feature `travel_scopes`), a share of the cap, and `caffeinate -i -w <pid>` while `pmset -g ps` reads
      AC power. Its scopes are the `remote` items that name it, or whose first call started or joined it; its sign-ins
      stay in memory only. Its end is the send time of `start`, then of each confirmed `renew`, plus 30 minutes; it
      sends `renew` every 5 minutes in `receiving` and `live`. The way back starts at its end less 5 minutes at the
      latest, at an `end`, `travel_end` or `renew` answer that asks it, and when no `remote` item names it and its
      Chrome had no use for the smaller `idle_stop_minutes` of the two boxes. The folder goes at `imported` back, 10
      minutes after `ready` back, or at once: at `end` drop (after `too_large` or `failed` the scope's next call gets
      that code's text), at `travel_end` drop (`gone` with `switch_off`), at a `renew` refused with `travel_ended`, and
      at an end passed (`gone` with `end_passed`). At its start the service stops each Chrome on a travel folder, keeps
      each folder whose end is ahead on the same boot (with no sign-ins), and deletes each other one (`gone` with
      `end_passed` or `reboot`).
    - The status and the event. `travel_key` is `{"state":"none"|"ok"|"damaged","public":<base64 or null>}`.
      `travels` holds a row for each travel that the service holds, as the event `travel` at each change:
      `{"travel","role","box","repo","state","parts":{"done","all"},"back_by_ms","at"}`, with `scopes` at the serving
      box. `role` is `origin` or `serving`; `state` is `away`, `returning`, `ended` or `lost` at the origin, and
      `asking`, `receiving`, `live`, `returning`, `ended` or `lost` at the serving box; `back_by_ms` is the origin's end
      in ms since 1970, for display (`null` at the serving box); `at` is ISO 8601 in UTC. At the origin `operator_text`
      also names a travel whose store was locked and each origin over 8 MiB. `test/vectors/control.json` has `travel`:
      a line of each op, event and refusal, and the status keys."

**C11** (5 pairs):

1. Old: the whole item that starts "- A remote item. At the switch to repo profiles each live remote scope ends (C12,
   the repo profiles)." New: "- A remote item. With C12's feature `travel` a remote scope runs only in its travel's
   Chrome (the travel, below). Without it, at the switch to repo profiles each live remote scope ends (C12, the repo
   profiles), and from then on the service keeps no remote item: a request of a remote scope on the remote MCP path
   gets the answers of a remote scope that the last `set_sessions` does not list (the remote MCP path, above). The
   scope of a triggered job keeps its own remote admission (C12, the jobs profile)."
2. (part 2) A new item after the item "- The Mac (the Mac profiles design, part 2).":
   "- The travel (the Mac profiles design, part 3; C12, the travel). With C12's feature `travel` a remote scope runs
   only in a travel's Chrome, on a fresh folder with the state of its repo profile on the session's own box (the
   origin), never in this box's own profiles.
   - The routing. A remote scope whose `remote` item has `travel`, or whose first call started or joined a travel, goes
     to that travel's model, link and Chrome, and to no other. Its list is `"*"` with this box's names in `exclude`;
     the travel's Chrome reaches the network only through its own address proxy. Open tabs do not travel.
   - The first call. A tool call of a remote scope with no travel starts one (C12's `start`) and waits for it at most
     60 s; then it, and each later call while the travel comes, gets 503 with `Retry-After: 60`:
     `The agent browser is getting ready: this repo's browser state travels to this box now; try again in a minute.`
     `starts_held` and the cap refuse before the start with their own 503s; the shared way gives 503
     `The agent browser of this box takes no travel: its repos have no own browsers.` with `Retry-After: 60`.
   - A refused travel gets 503 with `Retry-After: 60` and the text of its code (after `in_use` and `away` the service
     asks again within the 60 s). `in_use`:
     `The agent browser of this repo is in use on its own box now; try again when that use ends.`; `away`:
     `The agent browser of this repo is on another box now (<box>); it comes back by <HH:MM> UTC.`; `stopped`:
     `The agent browser of this repo is stopped on its own box now; try again when it runs there.`; `unreachable` and
     `busy`: `The agent browser cannot reach this repo's own box now; try again in a minute.`; `too_old`:
     `The agent browser of this repo's own box is too old to move its browser here.` Each other code gets
     `The agent browser did not move this repo's browser to this box: <why>.`, where `<why>` is, for `no_session`,
     `its own box does not know this session`; `access_off`, `the repo's browser access is off on its own box`;
     `no_grant`, `the repo has no grant to move here`; `no_pin` and `key_changed`,
     `a travel key is new or not pinned; give the grant again`; `key_damaged`, `a travel key file is damaged`;
     `too_large`, `its state is <n> MiB, more than the 64 MiB that a move takes`; `failed`,
     `its export failed on its own box; try again in a minute`.
   - The away 503 at the origin. While a repo profile is away (C12, the travel), an upgrade of its scopes, a tool call
     at step 8 and a call of `PageFetch` get 503
     `The agent browser of this repo is on another box now (<box>); it comes back by <HH:MM> UTC.` with
     `Retry-After: 60` at once, with no start. It is no use.
   - The tools. A travelled scope keeps a remote admission's limits: no path argument, the 16 MiB answer, no
     `PageFetch`, no card payment. With its travel's sign-ins it gets `browser_sign_in` and `browser_sign_ins` as a
     local admission does (the sign-in act, below), in the travel's Chrome, while this box's protections hold, and
     `type_secret` only on a service that has it (<open point 2>). After a restart of this box's service such a call
     gets the result `locked` with
     `The stored sign-ins of this repo are not on this box since its agent browser restarted; they come with the repo's next travel.`"
3. Old: "4. The readiness: the 503s of step 8, with the service's start at a use, as for a local request." New: the same,
   then "With C12's `travel` a remote scope's start at a use is its travel's, with its 503s and their `Retry-After`
   (the repo profiles, the travel, below)."
4. Old: "- A remote admission on the MCP path. The transport gives a call of either tool at once" New: "- A remote
   admission on the MCP path. A remote scope whose travel holds stored sign-ins is a local admission here (the repo
   profiles, the travel, above). For each other remote scope the transport gives a call of either tool at once".
5. Old: "`operator` `"*"`, one local scope or more, each with `"*"`, and a good `exclude`." New: the same, then "With the
   receiver's feature `travel_scopes` a travel's link sends that shape with its remote scopes (the travel, below)."

**C13** (1 pair). (part 2) Old: "It never travels to another box, and no grant names it." New: "It never travels to
another box (C12, the travel: a travel carries a repo profile, never `jobs`), and no grant names it. On a serving Mac
its Chrome and each travel's Chrome share the cap."

**C4** (chrome-extension `docs/protocol.md`, the repo shape; the receiver's lead commits it beside `export_storage`,
<open point 1>). Old: "Each scope of the object is a local scope with `"*"` (the receiver's call, the smallest rule
that C11 allows): an object that also holds a remote scope, a scope with `null` or a list name, or a name that matches
neither of C11's patterns has no repo shape." New: "Each scope of the object is a local scope with `"*"` (the
receiver's call, the smallest rule that C11 allows) or, with the feature `travel_scopes`, a remote scope with `"*"` (a
travel's link: agent-browser `docs/contracts/C12.md`, the travel). An object that holds a scope with `null` or a list
name, or a name that matches neither of C11's patterns, has no repo shape; without the feature, neither has an object
that also holds a remote scope." The receiver's lead adds the feature to the hello's list and the vectors.

- [ ] **Step 1: Write the failing tests.** In each test file one table in the form of part 2's `MAC_PROFILES`:
  `TRAVEL: { file; why; old; text }[]`, a row for each pair but C4; each `text` is in its file (`says`), and each `old`
  that its `text` does not hold is gone. Each earlier test that pins a replaced sentence reads it as it is now (find
  them with `grep -nF '<old fragment>' test/contracts-*.test.ts`). A row's `why` names the design's section.
- [ ] **Step 2: Run** `node --test test/contracts-c11.test.ts test/contracts-c12.test.ts test/contracts-c13.test.ts`.
  Expected: the new rows FAIL.
- [ ] **Step 3: Apply the pairs**, then run the three files again. Expected: PASS.
- [ ] **Step 4: Commit** `git commit -m "Contracts: the travel of a repo profile to a Mac and back"`. The lead sends
  every pair (C4 too) to the daemon lead and merges only after the explicit OK.

### Task 2: The size count

**Files:** Create `src/service/travel/size.ts`, `test/travel-size.test.ts`. Modify `src/service/main.ts`
(`agent-browser service travel-size --state-folder FOLDER`, in `SERVICE_USAGE`), `src/service/unit/sessions.ts`
(export `lockPid`).

**Interfaces:** Produces `type ProfileSize = { key: string; running: boolean; cookies: number | null; cookie_sites:
number | null; cookie_bytes: number | null; local_storage_bytes: number; idb_origins: number; idb_bytes: number;
idb_over_8mib: number; idb_largest: number }`; `profileSize(state: string, key: string, o?: { live?: (pid: number) =>
boolean }): ProfileSize`; `sizeLines(state: string): string[]` (a JSON line for each profile key in key order, then
`{"profiles","cookies","bytes","over_64mib"}`).

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-size.test.ts` (FAIL): "a Cookies file of
  node:sqlite with 3 rows of 2 hosts: cookies 3, cookie_sites 2, cookie_bytes the sum of the lengths of host_key, name,
  value, encrypted_value and path"; "IndexedDB folders of 1 KiB and 9 MiB: idb_origins 2, idb_over_8mib 1, idb_largest
  9437184; `Local Storage/leveldb` gives its bytes"; "a SingletonLock of a live pid: running true, cookies null"; "no
  line holds a fixture's host, origin, cookie name or path"; "a link at `profiles/<key>` or `Default` is not followed".
- [ ] **Step 2: Implement** with `countCookies`'s read (cookie-guard.ts: read only, `immutable=1`, a skip while a
  journal or a write-ahead log is not empty), one `SELECT COUNT(*), COUNT(DISTINCT host_key), SUM(...)`, and sizes by
  `lstat`. Run the file, `test/cli.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the size count of each repo profile (counts only)"`.

### Task 3: The travel's origins (`origins.json`)

**Files:** Create `src/service/travel/origins.ts`, `test/travel-origins.test.ts` (with `test/fake-bridge.ts`). Modify
`src/relay/model.ts` (`onCommitted(fn: (url: string) => void): void`, called at `tabs.onUpdated` with a URL, for a tab
that has a scope and is not hidden, beside `this.guard.committed`), `src/service/service.ts` (`madeProfile` binds a
`ProfileOrigins` to each repo profile's model, never `jobs`; the profile's stop flushes it).

**Interfaces:** Produces `ORIGINS_FILE = "origins.json"`, `ORIGINS_MAX = 512`, `ORIGINS_READ = 64`; `originOf(url:
string): string | null` (`http:` or `https:`, the URL parser's `origin`, a host that `normalizeEntry` keeps);
`class ProfileOrigins { constructor(o: { dir: string; log; clock?: () => number; writeMs?: number }); committed(url:
string): void; newest(n?: number): string[]; flush(): void }` (`{"v":1,"origins":[...]}`, newest first, each once, by
`writeJsonDurable`, 0600, at most once in `writeMs` (1000); a damaged file reads as empty); `cookieOrigins(cookies:
readonly { domain: string }[], n?: number): string[]`.

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-origins.test.ts` (FAIL): "a committed URL
  goes first, a repeat moves to the front, the 513th drops the oldest"; "`https://a.example/x?q=1#f` gives
  `https://a.example`"; "`file:`, `chrome:`, `about:blank`, `http://127.0.0.1/`, `http://localhost/` and a trailing
  dot give null"; "0600, at most one write a second, at once by `flush()`"; "cookieOrigins: `.a.example` and
  `a.example` give one `https://a.example`"; "the model calls `onCommitted` for a scope's tab, not for a hidden tab or
  a tab with no scope".
- [ ] **Step 2: Implement.** Run the file, `test/relay-stage-model.test.ts`, `test/service-profiles.test.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: each repo profile records its tabs' origins"`.

### Task 4: The receiver pin (0.3.23)

**Files:** Modify `src/service/package/pins.ts` (`CHROME_EXTENSION_COMMIT`, `AGENT_CRX_SHA256`, `AGENT_VERSION =
"0.3.23"`, `OPERATOR_BLOBS` by `git ls-tree -r <commit> -- operator`: the sender's `read-page.js` moves to
`lib/read-page.js`, and `send.js` changes), `src/service/package/chrome-extension/` (the commit's `agent.crx` and
`operator/`), `src/service/fake.ts`, `test/service-package.test.ts`, `test/vectors/control.json`,
`test/contracts-c11.test.ts`, and the version names in `test/live/` that the last pin (d86ff4d9) changed.

**Interfaces:** Produces `AGENT_EXPORT_STORAGE = true`, `AGENT_TRAVEL_SCOPES = true` (the pinned receiver's hello has
`export_storage` and `travel_scopes`), for Tasks 7 and 11. Waits for receiver 0.3.23 (branch `receiver-export-storage`,
merged after the daemon lead's OK of C4; <open point 1>).

- [ ] **Step 1: Write the failing test** (the package test with the commit's CRX SHA-256, version and sender blobs);
  run `node --test test/service-package.test.ts` (FAIL).
- [ ] **Step 2: Copy** the commit's files and set the pins. Run `node --test test/service-package.test.ts
  test/contracts-c11.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "The service pins receiver 0.3.23: export_storage and travel_scopes"`.

### Task 5: The seal (HPKE auth mode, the key note, the parts)

**Files:** Create `src/service/travel/hpke.ts`, `src/service/travel/seal.ts`, `test/vectors/hpke-auth.json`,
`test/travel-hpke.test.ts`, `test/travel-seal.test.ts`. Modify `src/service/signins/seal.ts` (export `labeledExtract`,
`labeledExpand` and `KEM_SUITE`; no other change).

**Interfaces:**
- `hpke.ts` (RFC 9180, mode 0x02): `type Aead = 0x0001 | 0x0002`; `type Pair = { key: KeyObject; pub: Buffer }`;
  `authEncap(pkR: Buffer, skS: Pair, eph?: Pair): { shared: Buffer; enc: Buffer }`; `authDecap(enc: Buffer, skR: Pair,
  pkS: Buffer): Buffer`; `keySchedule(shared: Buffer, info: Buffer, aead: Aead): { key: Buffer; baseNonce: Buffer;
  exporter: Buffer }`; `type Context = { enc: Buffer; seal(aad: Buffer, pt: Buffer): Buffer; open(aad: Buffer, ct:
  Buffer): Buffer; export(ctx: Buffer, length: number): Buffer }`; `setupAuthS(o: { pkR: Buffer; info: Buffer; skS:
  Pair; aead: Aead; eph?: Pair }): Context`; `setupAuthR(o: { enc: Buffer; skR: Pair; pkS: Buffer; info: Buffer; aead:
  Aead }): Context`.
- `seal.ts`: `PART_MAX = 524_288`, `PART_PLAIN = 524_240`, `BUNDLE_MAX = 67_108_864`, `COUNT_MAX = 256`, `NOTE_MAX =
  4096`; `type Binding = { travel: string; dir: "out" | "back"; repo: string; origin: Buffer; serving: Buffer }`;
  `sealNote(b: Binding, own: Buffer, from: Pair, to: Buffer): string`; `openNote(b: Binding, note: string, me: Pair,
  from: Buffer): Buffer`; `sealParts(b: Binding, seal: number, plain: Buffer, from: Pair, to: Buffer, eph?: Pair):
  Buffer[]`; `openParts(b: Binding, seal: number, parts: readonly Buffer[], me: Pair, from: Buffer): Buffer`. The infos
  are `bindingInfo("browser-travel-note", { travel, dir, repo, origin, serving })` and `bindingInfo("browser-travel",
  { ..., seal })` (keys in base64, `seal` in decimal). A part is `enc` || AES-256-GCM under
  `export("agentwatch-browser-travel-parts-v1", 32)`, its nonce 8 zero bytes || the index (uint32 BE), its AD
  `JSON.stringify(["agentwatch-browser-travel-part-v1", travel, dir, seal, index, count])`. A failure throws with no
  value in its message.

- [ ] **Step 1: Copy** RFC 9180's Appendix A.1.3 (its setup values, A.1.3.1's sequences 0 and 1, A.1.3.2's exported
  values) into `test/vectors/hpke-auth.json` from the RFC's own text; the tests read only the file.
- [ ] **Step 2: Write the failing tests** and run `node --test test/travel-hpke.test.ts test/travel-seal.test.ts`
  (FAIL): "A.1.3 with skEm, skSm and skRm: authEncap gives enc and shared_secret, authDecap the same, keySchedule key,
  base_nonce and exporter_secret"; "A.1.3.1: each ct, and open gives each pt"; "A.1.3.2: each exported value";
  "another pkS, another info or a changed byte does not open"; "3 MiB: 7 parts of at most 524288 bytes that open to the
  same bytes"; "an empty bundle is one part; over 67108864 bytes throws"; "none of these opens: two parts swapped, a
  changed byte, a missing or an extra part, a part of seal 1 among seal 2's, another travel, dir, repo or key, another
  sender"; "the note: at most 4096 characters; it opens only with the pinned sender key and the same binding".
- [ ] **Step 3: Implement** (AuthEncap's DH is DH(skE, pkR) || DH(skS, pkR), its KEM context enc || pkR || pkS; the
  suite id takes the AEAD id). Run the two files, `test/sign-in-act.test.ts`, `test/service-signins.test.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit** `git commit -m "Travel: HPKE auth mode, the key note and the sealed parts"`.

### Task 6: The travel key, the carrier and the control door's travel lines

**Files:** Create `src/service/travel/key.ts`, `carrier.ts`, `part.ts`, `texts.ts`, `test/travel-key.test.ts`,
`test/travel-carrier.test.ts`, `test/service-travel-door.test.ts`. Modify `src/service/control.ts` (`TRAVEL_OPS`,
`travelFieldFits`, `TRAVEL_BODY`, `travelEventFits`; an `Answer` error with `refusal`; `Handler.onHello(send,
daemon)`), `src/service/part.ts` (`onHello(send, daemon)`), `src/service/service.ts` (the part with `feature:
TRAVEL_ON`), `test/vectors/control.json` (`travel`), `test/contracts-c12.test.ts`.

**Interfaces:**
- `key.ts`: `type TravelKeyFile = { v: 1; secret: string; public: string }`; `class TravelKey { make(): TravelKeyFile
  | { error: "travel key exists" }; take(file: unknown): { public: string | null }; state(): "none" | "ok" | "damaged";
  me(): Pair | null; status(): { state: "none" | "ok" | "damaged"; public: string | null } }`.
- `carrier.ts`: `type TravelKind = "start" | "key" | "ready" | "part" | "imported" | "renew" | "end" | "gone"`; `type
  Outcome = { outcome: "ok"; data: Record<string, unknown>; peer_key: string | null } | { outcome: "refused"; code:
  string; data: Record<string, unknown> } | { outcome: "unreachable" | "too_old" | "busy" }`; `RESEND_FIRST_MS =
  5_000`, `RESEND_MAX_MS = 60_000`; `class TravelCarrier { constructor(o: { log; clock?; sleep? }); connected(send: (ev:
  Record<string, unknown>) => void, daemon: { features: readonly string[]; closed: Promise<void> }): void; keyGiven():
  void; send(box: string, kind: TravelKind, body: Record<string, unknown>): Promise<Outcome>; sent(req: Req): Answer;
  until(f: () => Promise<Outcome>, alive: () => boolean): Promise<Outcome> }`.
- `part.ts`: `TRAVEL_FEATURE = "travel"`, `TRAVEL_ON = false`; `isTravelKey(k: unknown): k is string`
  (`/^t-[0-9a-f]{16}$/`, also the field rule's); `type TravelRow = { travel: string; role: "origin" |
  "serving"; box: string; repo: string; scopes?: string[]; state: string; parts: { done: number; all: number };
  back_by_ms: number | null; at: string }`; `interface TravelRole { take(req: Req): Answer | Promise<Answer>; end(req:
  Req): Answer | Promise<Answer>; holds(travel: string): boolean; rows(): TravelRow[]; notes?(): string[];
  connected(): void }`; `class TravelPart implements ServicePart { constructor(o: { key: TravelKey; carrier:
  TravelCarrier; origin: TravelRole | null; serving: TravelRole | null; feature: boolean; log }) }` (`travel_take` goes
  to the role of its kind and `dir`, else `travel_unknown`; `travel_end` to the role that holds the travel; each role's
  `connected()` runs after `travel_key`). `texts.ts`: `ORIGIN_TEXT` and `SERVING_TEXT`, each text of Task 1.

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-key.test.ts test/travel-carrier.test.ts
  test/service-travel-door.test.ts` (FAIL): "make gives a 32-byte secret and its public half, in force only after
  take; a second make then gives `travel key exists`"; "take of `{"v":0}`, no object, another secret's public half or
  31 bytes: public null, damaged; status never holds the secret"; "a send emits `travel_send` with `send`, `box`,
  `kind` and the body only on a connection whose daemon lists `travel`, after keyGiven"; "`travel_sent` resolves ok
  with data and peer_key, refused with code and data; a closed connection gives each pending send unreachable";
  "until(): the waits 5, 10, 20, 40, 60, 60 s; it ends at ok, at refused, or when alive() is false"; "each op's fields
  by `travelFieldFits` (the box pattern, `t-` and 16 hex, `dir`, `seal`, `count`, `index` below `count`, a note of 4096
  characters, a 32-byte `peer_key`, each kind with exactly its body fields)"; "`kind: daemon` only, `travel_end` also
  operator and token; a `drop` not by the operator via web gets `not the operator`"; "a refusal's res line has `error`
  and `refusal`"; "`travel_key`, `travels` and the hello's `travel` only with the feature"; "the `travel` vectors pass".
- [ ] **Step 2: Implement** (the control door gives `onHello` the daemon hello's string features and a promise of that
  connection's close). Run the three files, `test/service-control.test.ts`, `test/contracts-c12.test.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the travel key, the carrier and the control door's travel lines"`.

### Task 7: The bundle (the export and the import)

**Files:** Create `src/service/travel/bundle.ts`, `test/travel-bundle.test.ts`, `test/travel-fakes.ts` (`FakeJar`:
`Storage.getCookies`, `setCookies`, `clearCookies` on the own tab; `FakeReceiver`: `export_storage` and C6's
`import`).

**Interfaces:** Consumes Task 3's `newest` and `cookieOrigins`, Task 4's `AGENT_EXPORT_STORAGE`, seed.ts's
`ownTabCommand`, `OwnTabChrome`, `CdpCookie`, `c2Cookie` and `cookieFor`, stage 1c's `checkSend` and `importTo`, and
the store's `usable`, `granted`, `openForUse` and `limit`. Produces `STORAGE_MAX = 8_388_608`, `EXPORT_WAIT_MS =
120_000`; `type TravelledSignIn = { fields: RecordFields; username: string; password: string }`; `type Bundle = { v:
1; repo: string; cookies: CdpCookie[]; storage: { origin: string; storage: Record<string, unknown> }[]; too_large:
string[]; sign_ins?: TravelledSignIn[]; idle_stop_minutes?: number }`; `type TravelChrome = OwnTabChrome & { port: {
features(): ReadonlySet<string>; request(op: string, body: Record<string, unknown>, ms: number): Promise<any> } }`;
`exportBundle(o: { chrome: TravelChrome; repo: string; origins: () => string[]; signIns?: () => TravelledSignIn[] |
"locked"; idleMinutes?: number; log }): Promise<{ plain: Buffer; tooLarge: string[]; signIns: "none" | "sent" |
"locked" } | { mib: number }>`; `importBundle(o: { plain: Buffer; chrome: TravelChrome; back: boolean; send: { check;
importTo }; log }): Promise<TravelledSignIn[]>`; `cookieParams(cookies: readonly CdpCookie[]): Record<string,
unknown>[]`; `travelledSignIns(store: SignInStore, repo: string): TravelledSignIn[] | "locked"`.

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-bundle.test.ts` (FAIL): "the export: every
  cookie (httpOnly, partitioned, host-only, session) and the storage of the 64 newest origins by `export_storage` with
  `max_bytes` 8388608 and a 120 s wait; `skipped` goes to the log as a count"; "`tooLarge`: cookies only, the origin
  in `too_large`"; "no origins.json: the `https` origins of the cookies' hosts"; "over 67108864 bytes the largest
  storage goes first; cookies alone over it give `{ mib }`"; "the sign-ins: records whose `repos` hold the repo key
  and that the store does not hold stopped; a locked store gives `locked`; the way back holds no sign-in and no
  `idle_stop_minutes`"; "no `export_storage`: the export fails"; "the import into an empty jar: one C4 `import` for
  each origin with storage, with its domain's cookies, then `setCookies` of all, and each cookie ends as it left
  (host-only by `url`, a domain cookie by `.domain`, `partitionKey`, `httpOnly`, `sameSite`, `expires`, a session
  cookie with no `expires`)"; "back: `clearCookies` first; a cookie that the bundle lacks is gone"; "no log line holds
  a cookie, a storage value or a sign-in value".
- [ ] **Step 2: Implement.** A host-only cookie's param is `url` (`https:` when `secure`, else `http:`; its host and
  path) and no `domain`; an import's payload as `seedImports` builds one; the value buffers of `openForUse` are zeroed
  once the plain JSON is made. Run the file, `test/profiles-seed.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the export and the import of a repo profile's state"`.

### Task 8: The flow of one direction, and one box's round trip

**Files:** Create `src/service/travel/flow.ts`, `test/travel-flow.test.ts`, `test/travel-round-trip.test.ts`
(`test/travel-fakes.ts` gains a carrier that gives one side's `travel_send` to the other side).

**Interfaces:** Consumes Tasks 5 to 7. Produces `type Dir = "out" | "back"`; `class Sender { constructor(o: { dir:
Dir; binding: () => Binding; me: () => Pair | null; peer: Buffer; folder: string | null; plain: () => Promise<Buffer>;
send: (kind: TravelKind, body: Record<string, unknown>) => Promise<Outcome>; alive: () => boolean; log }); note(note:
string): Promise<"sealed" | "same" | "bad">; part(seal: number, index: number): { part: string; count: number } | {
code: "travel_seal_stale"; seal: number } | { code: "travel_part_missing" }; imported(seal: number): boolean;
restore(): boolean; seal(): number }` (a new note: the old parts go, `seal` + 1, the parts in `folder` as
`<seal>-<index>.part` (0600 in 0700) with `seal.json`, or in memory, then `ready` by `until`); `class Receiver {
constructor(o: { dir: Dir; binding; me; peer: Buffer; send; take: (plain: Buffer) => Promise<void>; alive; log });
ask(): Promise<void>; ready(seal: number, count: number): void; progress(): { done: number; all: number }; close():
void }` (`ask`: a new own key and `key` with its note; one pull at a time, of the first index that it lacks; after the
last part `openParts`, `take`, then `imported`; a `take` that throws sends no `imported`).

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-flow.test.ts test/travel-round-trip.test.ts`
  (FAIL): "the pull asks 0 to n - 1 in order, one at a time"; "unreachable at part 37: the next ask is 37"; "a higher
  seal at part 37: the parts go, the pull starts at 0; a lower or the same seal changes nothing"; "`part` of an old
  seal: `travel_seal_stale` with the current seal; past `count`: `travel_part_missing`"; "the same note: no new seal; a
  new note: seal + 1, the old files gone"; "`imported` of an old seal changes nothing, of the current one the folder
  goes"; "`restore()`: parts on disk answer pulls after a start"; "after `take` the own key and the opened bytes are
  zero". The round trip: "two state folders on one box: A's profile a.b (cookies of `a.example` and `b.example`, both
  storages, a granted sign-in) goes out to a fresh folder of B, whose jar and receiver then hold all of it, and B's
  `take` gets the sign-in; B changes a cookie and a storage value and drops a cookie; the way back puts the changes
  into A, and the dropped cookie is gone; no file of B holds a part; A's `travel-out/` goes at `imported`".
- [ ] **Step 2: Implement.** Run the two files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the flow of one direction and one box's round trip"`.

### Task 9: The lease at the origin

**Files:** Create `src/service/travel/origin.ts`, `test/travel-origin.test.ts`, `test/service-travel-origin.test.ts`.
Modify `src/service/profiles/part.ts` (`ProfileKit.away?: () => string | null`, read first in `held()`; `wake(o: {
use?: boolean; quiet?: boolean })`, where `quiet` sends no `ready`, `chrome` or `stopped` event and skips `held()`;
`ProfileStop` gains `travel`, with no event; the row's `travel`), `src/service/profiles/registry.ts` (a `quiet` wake
skips `held()` and the cap), `src/service/profiles/wiring.ts` (`sendOne`: an away profile gets `sendText(domain,
ORIGIN_TEXT.sendAway(box))` before its wake), `src/service/service.ts` (`profileDoorWake`, `mcpWake` and PageFetch's
start give the away 503 with `Retry-After: 60`; the origin role; `restore()` at the start).

**Interfaces:** Consumes Tasks 6 to 8 and part 1's `Profiles`, `ProfilePart`, `RepoProfilesPart`. Produces `LEASE_MS =
1_800_000`, `RENEW_MS = 300_000`, `RETURNING_MS = 600_000`, `TRAVEL_FILE = "travel.json"`, `OUT_FOLDER =
"travel-out"`; `type OriginLease = { v: 1; travel: string; box: string; peer_key: string; state: "away" |
"returning"; out_seal: number; started_at: string }`; `class OriginTravels implements TravelRole { constructor(o: {
profiles: Profiles; profileOf: (scope: string) => string | null; dir: (key: string) => string; key: TravelKey;
carrier: TravelCarrier; chrome: (key: string) => TravelChrome | null; origins: (key: string) => string[]; signIns:
(key: string) => TravelledSignIn[] | "locked"; send: { check; importTo }; control: () => boolean; idleMinutes: () =>
number; emit; log; clock?; wall? }); away(key: string): { box: string; backByMs: number } | null; awayText(key:
string): string | null; restore(): void; tick(): void }`.

- [ ] **Step 1: Write the failing tests** in `travel-origin.test.ts` (fake clock and carrier, part 1's registry with
  fakes): "start with no use: `travel.json` (0600, `away`) is on disk before the answer `{travel, repo, joined:
  false}`, then the Chrome stops with `stopped` `idle`"; "a use: `in_use`; `control` false: `stopped`; a damaged key:
  `key_damaged`; no profile: `no_session`; the same box: the same travel, `joined` true; another box or `returning`:
  `away` with `box` and `back_by_ms`"; "a local wake and a `start` at the same moment: the start gets `in_use`, or the
  wake gets the away 503; never a Chrome while `travel.json` holds"; "key out: `{}` at once, a quiet export (no event, no cap, no `starts_held`),
  `ready` out by `until`; `imported` out removes `travel-out/` and sends `key` back"; "the end is the receipt + 30 min;
  a `renew` at r gives max(end, r + 30 min) and `end: false`; the wall clock does not count"; "`ready` back:
  `returning` for 10 min, also past the end; a quiet import; then `travel.json` goes, `imported` back, `ended`"; "each
  loss (no `ready` back by the end, no import in 10 min, a `gone`): the profile as it left, `lost`, the operator's
  sentence with the repo, the box and HH:MM; a later `ready`, `part` or `renew` gets `travel_ended`"; "a failed import
  sends a new back note; no seal is imported twice"; "`travel_end` back: `end` back with `take_back`, and `renew`
  answers `end: true` until `ready` back; `drop` by the operator via web ends the lease at once with `end` drop and
  `discard`"; "over 64 MiB: `end` drop with `too_large` and `mib`; a failed export: `failed`"; "a restart: `travel.json`
  holds the profile away for a whole lease from the start, `travel-out/` answers pulls, a new back note goes after
  `travel_key`".
- [ ] **Step 2: Write the failing tests** in `service-travel-origin.test.ts` (the `svc` helpers of
  `test/service-profiles.test.ts`) and run both files (FAIL): "while away an upgrade, an MCP tool call and PageFetch get
  503 `The agent browser of this repo is on another box now (mac1); it comes back by 10:30 UTC.` with Retry-After 60,
  and no Chrome starts"; "a send gets `The sign-in for a.example was not sent: this repo's browser is on another box now
  (mac1).`"; "no seed runs"; "the row has `travel` and the away `agent_text`; `travels` has the row"; "`operator_text`
  names a locked store and each origin over 8 MiB".
- [ ] **Step 3: Implement.** `start`'s check of the use and its write of `travel.json` have no await between them. Run
  the two files, `test/profiles-registry.test.ts`, `test/service-profiles.test.ts`, `test/service-starts-held.test.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit** `git commit -m "Travel: the lease at the origin"`.

### Task 10: The serving side, part a: the folder, the lease, the Mac's clock and the ends

**Files:** Create `src/service/travel/serving.ts`, `src/service/travel/mac-clock.ts`, `test/travel-serving.test.ts`,
`test/travel-mac-clock.test.ts`. Modify `src/service/mac.ts` (`MacLib.clock_gettime_nsec_np(id: number): bigint`),
`src/service/profiles/mac-kit.ts` (part 2's `MacProfilesFolder` takes `folder?: string`), `src/service/unit/stop-all.ts`
(the Chromes on each `<state>/travel.noindex/t-*/profile`, then the delete of `travel.noindex` with no link followed,
as `deleteBlanket`), `test/service-unit-stop-all.test.ts`.

**Interfaces:** Consumes Tasks 6 to 8, part 2's `MacProfilesFolder` (Task 5) and its `starts_held` answer (Task 6).
- `mac-clock.ts`: `CLOCK_MONOTONIC = 6`, `CLOCK_UPTIME_RAW = 8`, `SLEEP_JUMP_MS = 30_000`; `type TravelClock = { now():
  number; uptime(): number; boot(): string | null }`; `macTravelClock(lib: MacLib, procs: MacProcs): TravelClock`;
  `class KeepAwake { hold(pid: number): void; release(pid: number): void; close(): void }` (`/usr/bin/caffeinate -i -w
  <pid>` only while `/usr/bin/pmset -g ps` says `Now drawing from 'AC Power'`, read every 60 s; `spawn` is a seam).
- `serving.ts`: `TRAVEL_DIR = "travel.noindex"`, `LEASE_FILE = "lease.json"`, `BACK_EARLY_MS = 300_000`,
  `DELETE_AFTER_MS = 600_000`, `FIRST_CALL_MS = 60_000`; `travelPaths(state, travel, linkSocket): ProfilePaths & {
  parts: string; lease: string }`; `type ServingLease = { v: 1; travel; origin; repo; peer_key; scopes: string[];
  state: "asking" | "receiving" | "live" | "returning"; end_ms: number; boot: string | null; origin_idle_minutes:
  number | null; back_at_ms: number | null }`; `interface TravelChromes { wake(travel, o: { quiet: boolean }):
  Promise<string | null>; stop(travel): Promise<void>; running(travel): boolean; pid(travel): number | null;
  quietFor(travel): number; chrome(travel): TravelChrome | null; capFull(): boolean }`; `class ServingTravels implements
  TravelRole` with the options `state`, `linkSocket`, `clock`, `key`, `carrier`, `chromes`, `folder` (`ensure()`),
  `keepAwake`, `repoMode()`, `held()` (part 2's `heldAnswer` of the hold in force, or null), `idleMinutes()`,
  `named(travel)` (a remote item names it), `send` (`check`, `importTo`), `signIns(travel, list | null)`, `emit`,
  `log`; and `ask(scope: string, box: string): Promise<null | { text: string; retryAfter: number }>`,
  `travelOf(scope: string): string | null`, `restore(): Promise<void>`, `tick(): Promise<void>`.

- [ ] **Step 1: Write the failing tests** in `travel-serving.test.ts` (a fake clock with `now`, `uptime`, `boot`; fake
  chromes, carrier and folder): "ask in the shared way: the `shared_mode` text; with `held()`: its 503; at a full cap:
  `CAP_TEXT` with Retry-After 60; each sends nothing"; "`start` ok gives the travel; its folder is 0700 with
  `lease.json` 0600 (end s0 + 30 min, the boot id), after `ensure()`"; "the call waits within 60 s, then the
  getting-ready 503 with Retry-After 60, and a call meanwhile gets it at once; a second scope of the repo joins";
  "`start` refused `in_use` or `away`: again after 5, 10 and 20 s, then the code's text (`away` with box and HH:MM)";
  "`renew` every 5 min in `receiving` and `live`: ok gives s + 30 min; `end: true` starts the way back;
  `travel_ended` deletes at once; unreachable keeps the end"; "the way back at end − 5 min, at `end` back, at
  `travel_end` back and at the idle end (no remote item, no use for the smaller idle time): the Chrome stops, a quiet
  export, `parts/`, `ready` back; `imported` back deletes the folder, else 10 min after `ready` back"; "`end` drop:
  the folder goes with no `gone`, and after `too_large` the next call gets its text with the MiB; `travel_end` drop:
  `gone` `switch_off`; an end passed: `gone` `end_passed`"; "a sleep (`now` + 40 min, `uptime` + 0):
  the next tick or use stops the Chrome before any use and deletes the folder, `gone` `end_passed`"; "`restore()`: a
  Chrome on a travel folder stops; a folder whose end is ahead on the same boot stays; another boot or an end passed
  goes, with `gone` `reboot` or `end_passed` after `travel_key`; a kept `receiving` travel asks with a new key; a kept
  `returning` travel answers pulls from `parts/`".
- [ ] **Step 2: Write the failing tests** in `travel-mac-clock.test.ts` (a fake lib and spawn) and
  `service-unit-stop-all.test.ts`, and run the three files (FAIL): "now is `clock_gettime_nsec_np(6)` in ms; boot is
  `kern.bootsessionuuid`"; "KeepAwake runs caffeinate only while pmset says AC Power, ends it at Battery Power and at
  `release`, and runs none after a failed read"; "stop --all stops each Chrome on a travel folder and deletes
  `travel.noindex`; a link there goes as a link, and its target stays".
- [ ] **Step 3: Implement.** A use and a tick read the end before any other step; `lease.json` is written at each
  change of the state or the end. Run the three files, `test/profiles-mac.test.ts` and `npm run typecheck`. Expected:
  PASS.
- [ ] **Step 4: Commit** `git commit -m "Travel: the serving box's folder, lease, clock and ends"`.

### Task 11: The serving side, part b: the travel's Chrome, its model and the routing

**Files:** Create `test/service-travel-serving.test.ts`. Modify `src/service/profiles/registry.ts` (`of` takes a
travel key (Task 6's `isTravelKey`); `rows()` and `folders` leave travel keys out), `part.ts`
(`ProfileKit.scopesFeature?: string`, `repo_scopes` by default), `wiring.ts` (`RepoProfilesOptions.travelScopes?: () =>
readonly { key: string; scopes: ProfileScope[] }[]`, read in `push`), `mac-kit.ts` (a travel's kit on `travelPaths`,
`scopesFeature: "travel_scopes"`, the box's names in `exclude`, a `GiveBackSet` member); `src/relay/scopes.ts`
(`parseScopes` with `travel: true` takes a remote scope's `"*"` in the repo shape); `src/relay/endpoint.ts` (a travel's
model parses with `travel: true`); `src/service/mcp/remote.ts` (a wake's 503 carries `Retry-After`);
`src/service/control.ts` (`remote[].travel`); `src/service/service.ts` (the `remote` items kept in both ways with the
feature; `profileOf` of a remote scope gives its travel's key; `mcpRefusal` and `mcpWake` of a remote scope go to
`ServingTravels.ask`; on the Mac `ServingTravels` with `macTravelClock`, `KeepAwake` and the registry as its
`TravelChromes`); `test/relay-scopes.test.ts`, `test/service-mcp-remote.test.ts`.

**Interfaces:** Consumes Task 10's `ServingTravels` and `travelPaths`, Task 4's `AGENT_TRAVEL_SCOPES`, part 2's
`GiveBackSet` (Task 2), `MacProfileChrome` (Task 4), `macProfileKit` and `MacProfilesFolder` (Task 5) and its
`starts_held` check (Task 6). Produces `RECEIVER_TRAVEL_SCOPES = "travel_scopes"` and the registry's `TravelChromes`.

- [ ] **Step 1: Write the failing tests** and run `node --test test/service-travel-serving.test.ts
  test/relay-scopes.test.ts` (FAIL), with part 2's `test/profiles-mac.test.ts` helpers: "a remote item with no
  `travel` in repo mode: its first tool call asks; once live, its calls run in the travel's model, on a Chrome of
  `open -n -g` with `--user-data-dir=<state>/travel.noindex/t-…/profile`, its own proxy, its pid in the watcher's set";
  "its `set_scopes` names its remote scopes with `"*"` and the box's names in `exclude`; a receiver with no
  `travel_scopes` is not ready, with the too-old text"; "a remote scope reaches no main, repo profile or blanket model,
  in either way; the shared way gives the `shared_mode` 503"; "the cap of 3 counts the travel Chromes with the repo
  profiles and `jobs`"; "a dropped remote item ends its scope in the travel (`end_scope`)"; "`remote[].travel` of
  another form is a bad request; an unknown key reads as no travel"; "each 503 of the remote path carries
  `Retry-After: 60`"; "`profiles` leaves the travel's key out, and `travels` has its row"; "`parseScopes`: a remote
  scope's `"*"` applies in the repo shape only with `travel: true`, else it counts 1 and applies as `null`".
- [ ] **Step 2: Implement.** The darwin branch of `service.ts` stays wiring only (part 2's Task 5); `modelOf` gives no
  model to a remote scope with no travel. Run the two files, `test/service-mcp-remote.test.ts`,
  `test/profiles-mac.test.ts`, `test/service-profiles.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the travel's Chrome, its model and its routing on the serving box"`.

### Task 12: The travelled sign-ins, the sign-in tools on the remote path, and the feature

**Files:** Create `src/service/travel/signins.ts`, `test/travel-signins.test.ts`. Modify `src/service/signins/act.ts`
(`SignInActOptions.remote?: true`: check 1 takes a remote admission), `src/service/mcp/transport.ts` (`travelled?:
(scope: string) => boolean`: such a remote admission lists and runs `browser_sign_in`, `browser_sign_ins` and, where
the service has it, `type_secret`, as a local admission's, with the gate and the use), `src/service/service.ts` (an act
for each travel with its `TravelSignIns`; the act host and the type host of a remote scope), `src/service/travel/
part.ts` (`TRAVEL_ON = true`), `test/service-mcp-sign-in.test.ts`.

**Interfaces:** Consumes Task 7's `TravelledSignIn` and Task 10's `signIns` hook. Produces `class TravelSignIns
implements ActStore, TypeStore { constructor(o: { repo: string; records: TravelledSignIn[] | null; protects: () =>
boolean; now?: () => Date }); clear(): void }` (`state()` is `open` while it holds records and the protections hold,
else `locked`; `usable()` gives the records whose `repos` hold `repo`; `openForUse` gives new buffers; the hour's counts
stay in memory; `records: null` is a restart's loss; `clear()` zeroes each value's buffer).

- [ ] **Step 1: Write the failing tests** and run `node --test test/travel-signins.test.ts
  test/service-mcp-sign-in.test.ts` (FAIL): "a travelled scope's `tools/list` has `browser_sign_in` and
  `browser_sign_ins`; a remote scope with no travel has neither, and its call gets check 1's `remote` refusal";
  "`browser_sign_in` of a travelled scope runs the act in the travel's Chrome with the travelled record, its move goes
  into the travel's profile, and the hour's limit counts in memory"; "while a Mac protection does not hold, the store
  reads `locked`; after a restart a call gets `The stored sign-ins of this repo are not on this box since its agent
  browser restarted; they come with the repo's next travel.`"; "the travel's end zeroes each value's buffer";
  "`type_secret` on a service with no type_secret (the Mac) gets the allow list's -32601 (<open point 2>); PageFetch,
  the pay tools and a path argument keep their remote refusals"; "the hello lists `travel` on Linux and on the Mac,
  and `--hello` without `--fake` does not"; "no log line, event or status holds a sign-in value".
- [ ] **Step 2: Implement** (the travel's act takes the grant of the travel's repo key, and its move goes through the
  travel's receiver). Run the two files, `test/service-travel-serving.test.ts`, `test/sign-in-act.test.ts`,
  `test/contracts-c12.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** `git commit -m "Travel: the travelled sign-ins on the serving box; the hello lists travel"`.

### After Task 12

The full suite once with both locks; a whole-branch review of the merged tasks; agentwatch's N1 to N7 (the daemon
lead); then the live check of the design's 12, part B, through the manager: M11, M12, the round trip on the test page,
the address echo, the away 503 and the refused send, "Take the browser back", the drill of a lost link, a restart of the
Mac Studio's service, the switch-off's delete, and no value in a log line of either box.
