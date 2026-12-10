# Card payments through the travel: the payment runs on the Mac Studio

Status: approved by the operator on 2026-12-09, with approach B, the payment window on the Mac Studio's screen
accepted, and every repo with the travel grant (section 7). No code and no contract text change with it. It amends two
approved designs: the travel design (`2026-12-08-mac-profiles-and-travel-design.md`) and the card checkout design
(`2026-11-21-secure-card-checkout-design.md`). The facts come from agent-browser main `eb625c26` (read only), the part 3
plan (`docs/superpowers/plans/2026-12-08-mac-profiles-part-3.md`) and its contract texts in review. A mark (A) names an
assumed fact, which the live check of section 6 measures.

## 1. Intent and the operator's words

The operator's words (2026-12-08, 23:52Z, checked; the Linux server's name is replaced):

- "DO NOT make payments from '[the Linux server]'"
- "we use the 'travel' feature on the agentbrowser and make payments on the mac studio"

The reason given with them: Stripe refuses payments from a Linux Chrome.

The conflict. The travel design keeps the card payment refused for a travelled session (its section 3, Non-goals). The
card checkout design runs the payment on the box's own service, with the card in that box's store, and its first build
is for the Linux server (its section 9). Part 3 of the travel (in build) moves stored sign-ins to the Mac sealed, in
memory only. This amendment lets a session on the Linux server pay through its repo's travel to the Mac Studio. The
Linux server keeps the card and the operator's approval. The Mac Studio runs the payment act.

## 2. Goals, non-goals, anti-goals

- **Goals.** G1: an agent of a session on the Linux server pays a merchant from the Mac Studio's Chrome, in its repo's
  travelled browser state. G2: every rule of the card checkout design stays: R1 (no card value in an agent's context,
  an argument, a log, a snapshot or a screenshot), R2 (the operator's own approval of each payment, `kind: operator`
  only), R3 (the agent gets only the result) and R4 (no real card number in code or tests). G3: the card is on the Mac
  only for the payment that the operator approved.
- **Non-goals.** A payment of a Mac's own session (not a travel). A payment on the MacBook (the operator named the Mac
  Studio). A card store on the Mac. A standing approval or a budget. Wallet buttons and one-time virtual cards (the card
  checkout design's approach C). Any judgement of a payment provider's or a card network's rules (out of scope: legal).
- **Anti-goals (a failure even when it works).** A payment from the Linux server's Chrome. A payment with no operator
  approval. A card value on the Mac's disk, in a log, an event, a status or a travel bundle. A card value in the Mac's
  memory after the payment's act or after the travel's end. A card that leaves the Linux server for a key that the Linux
  server did not pin at the travel's start. An agent that sees a digit of the card.

## 3. Approaches

| | A. The card travels with the bundle | B. The card travels for one payment (the pick) | C. The card lives on the Mac Studio |
| --- | --- | --- | --- |
| What it is | The origin puts the card into the travel's sealed bundle, as part 3 does with sign-ins. The Mac keeps it in memory until the travel's end | At the operator's approval of one payment, the origin seals the card to a key of the Mac's service. The Mac pays and drops the card | The operator enters the card in the Mac Studio's Browser pane. The Mac's own store holds it. A travelled session pays with it |
| The card on the Mac | In memory for each whole travel of the repo (often hours), also with no payment | In memory for one act only (minutes) | At rest in the Mac's store (sealed), in memory while the store is open |
| Where the operator approves | The Mac's pane, or the origin's pane with an approval that a daemon carries across the link (a weaker R2) | The origin's pane, as today: the box that holds the card releases it only after its own `kind: operator` check | The Mac's pane |
| A forger in the path at the travel's start (the travel design's stated bound) | Gets the card with the bundle, with no approval | Gets the card only if the operator also approves the forger's request | Not affected by the travel |
| Other costs | The store must be open at each travel's start. A card change at the origin does not reach a live travel | Three new travel kinds. The link must be up at the approval and for the result | The unattended Mac's store locks at each service restart and at a weak memory reading, and only the operator's passphrase opens it again. It breaks the travel's rule that the serving box's own state never reaches a travelled session. Two stores hold cards |
| C11 | `browser_pay` for a travelled scope; the act on the Mac | As A, and the new texts of 4.4 (4.7) | As A, and the travel's exception |
| C12 | The bundle's `cards`; `pay_approve` on the Mac or a relayed form | The pay key; three travel kinds; `box` and `travel` in the payment's events; the feature split (4.7) | `card_seal` and `pay_approve` on the Mac; the exception in the travel item |
| C13 | None | None | None |
| The daemon and the pane | The Mac's pane approves, or a new relayed approval; a grant "the card may travel" | Carry the three kinds; one line more on today's approval screen; a line in the Mac's pane during the act (4.7) | The card form and the approval screen on the Mac's pane; the passphrase entry there after each restart |

**The pick: B.** It keeps the card's box and the approval together, as the card checkout design has them. It holds the
card on the Mac for the shortest time. It adds no new bound to the travel's threats. Its cost, three small messages
across the link, uses the travel's carrier, which is open while a travel is out.

## 4. The recommended approach (B)

### 4.1 Words

- **The origin**: the Linux server's service, which holds the repo profile, the store with the card and the lease.
- **The serving Mac**: the Mac Studio's service, which runs the travel's Chrome and the payment act.
- **The pay key**: an X25519 key pair that the serving Mac makes for one travel and keeps only in its memory.
- **A sealed card**: the card's values sealed by the origin to the pay key for one payment request.

### 4.2 The pay key, at the travel's start

- A serving Mac with the payment act makes the pay key at each travel's start. Its public half goes in the travel's
  key note of the way out (`dir` `out`), next to the bundle's own key. So part 3's seal (HPKE auth mode, from the Mac's
  travel key to the origin's pinned travel key) proves both.
- The origin pins the pay key's public half in `travel.json` (it is public). After a new seal of the way out (a Mac
  restart during the way out), the origin pins the newest note's key. After `imported` (the travel is live), the origin
  takes no new pay key for that travel.
- The pay key's private half stays only in the serving Mac's memory. It goes at the travel's end and with a restart of
  the serving service. After such a restart, the travelled scope's payments refuse until the repo's next travel.

### 4.3 The flow of one payment

1. The agent of a session on the Linux server drives the checkout to its payment step in its travelled tab, on its Mac
   server (`agent-browser-<box>`). It calls `browser_pay` there with today's keys (`card`, `origin`, `amount`,
   `currency`, `description`, `button`).
2. The serving Mac checks, in this order: the caller is a travelled scope of a live travel; the travel has a pay key;
   each key has its form; the Mac's memory protections hold (the stored sign-ins on the Mac: the taskport right and its
   latch); the travel's end on the Mac's clock is at least 10 minutes ahead; exactly one tab of the scope shows the
   origin; no other payment request of the scope waits. A travelled scope counts as a local admission for the payment,
   as it does for the sign-in act.
3. The serving Mac runs today's preparation in the travel's Chrome (the card checkout design, 8.1 to 8.3): the session
   copy into the act window, the block of the agent's merchant requests, the act page, the page's order and its total.
   The act window is the sign-in act's Mac window: on the screen, `focused: false`, incognito, with no X move. The Mac
   makes the request id (16 hex digits, at random).
4. The serving Mac sends `pay_ask` to the origin over the travel's carrier: `travel`, `request`, `scope` (the session's
   own name on the origin, not the Mac's `<box>/<session>`), `origin`, `card`, `amount`, `currency`, `description` and
   `order` (as the Mac read it, with no digit filter: it holds no card yet). It holds no card value and no URL path or
   query.
5. The origin checks: the lease is away to that box with that travel, and is not `returning`; the session of `scope` is
   live in the travel's repo (else `session_gone`); a pay key is pinned; the store is open; the card exists and opens;
   no other request of the travel waits, whichever scope asked (else `busy`). A failed check answers with a
   refusal code, and the Mac ends the request with C11's text of that check. Else the origin answers `{}`, and the call
   of `browser_pay` answers at once (step 11): the request is on its way. The origin keeps the request in its memory and
   sends today's `pay_request` with two more fields: `box` (the serving Mac) and `travel`. It applies the digit filter
   to the lines of its `pay_request` and to its log lines; the operator's approval binds that filtered order.
6. The daemon of the origin shows the approval screen in the origin's Browser pane and sends the Web Push, as today.
   The screen has one line more: "Pays on <box>: this repo's browser is there now."
7. The operator approves in that pane (behind the password login, the pane's seal with the purpose `browser-pay`). The
   origin's `pay_approve` takes only `kind: operator` and checks the seal against its request, as today. Then it checks
   the lease again.
8. The origin opens the card in its memory and seals it once, by HPKE auth mode from its travel key to the pinned pay
   key. The info binds a fixed label (`agentwatch-browser-travel-card-v1`), both travel keys' public halves, the travel,
   the repo key, the request, the origin, the amount, the currency, the card's name and the hash of `pay_ask`'s order,
   with no filter. The origin fills its own buffers of the card with zeros at once, and sends `pay_card` (`travel`, `request`, `sealed`). The
   carrier can send the same sealed bytes again; the origin never seals one request's card twice.
9. The serving Mac opens `pay_card` only for a request that waits, with the info that it builds from its own request,
   and only while its end is at least 10 minutes ahead. A card that does not open ends the request with "This approval
   does not match the payment request". Each of these refusals sends `pay_done` with `stopped`. The values stay in
   buffers in the service's memory only.
10. The serving Mac runs today's act (8.5 to 8.8): the order read again, the save boxes, the fill in a provider frame,
    the total, the press, the result. At the act's end it empties the fields, closes the act window and fills the
    card's buffers with zeros. The pay key stays for the next payment of the travel.
11. The serving Mac sends exactly one `pay_done` (`travel`, `request`, `state`, `code`, `value`, `at`, `alert`: codes,
    no free text) when its request ends: at the act's end, and with `stopped` for each other end after `pay_ask` went:
    before the origin's `{}` (the 90 s bound, a cancel), after `{}` and before `pay_card`, and after `pay_card` with no
    press (the refusals of step 9, a card that does not open, the end of its wait, the travel's end). The origin ends
    its `pay_request` on it. The agent has had
    its answer since step 5: `browser_pay` answers at once that the payment waits for the operator's approval in the
    Browser pane of the repo's own box, and the agent reads `browser_pay_status` until the request ends. The origin
    sends today's `pay_result` (with `box`) and keeps the result for 24 hours; its `browser_pay_status` works while the
    repo is away. The origin also sends `pay_done` to the Mac for an end with no card: the operator's refusal, the
    expiry, a seal that does not match, or a locked store. The Mac maps each code to C11's text.

Where things are kept, and for how long:

| What | Where | How long |
| --- | --- | --- |
| The card's record | The origin's store, sealed under the store key | Until the operator removes it |
| The card's values, open | The origin's memory, then the serving Mac's memory | The origin: from the open to the seal. The Mac: from the open of `pay_card` to the act's end, within the act's longest time (C11) |
| The sealed card | The carrier's lines only, never a file or a log | Until the Mac's open or the request's end |
| The pay key | The serving Mac's memory (private half); `travel.json` at the origin (public half) | The travel's life |
| The request and its result | Both services' memory; the origin's keep for the result | The request's life; the result 24 hours at the origin |

### 4.4 What the agent sees

The agent sees only the texts of C11's table, the block's line and the result's text. It never sees a card value, the
card's last four digits, the pay key or a sealed card. The new texts:

| Case | The agent's text |
| --- | --- |
| `browser_pay` on a Linux service | `Not paid: Payments do not run on this box (a Linux server). If your session has the repo's Mac server (agent-browser-<box>), do the whole checkout there and pay there. Else tell the operator that this payment needs a Mac.` |
| The travel ended or went back before the payment | `Not paid: The repo's browser left this box before the payment.` |
| The travel's end is less than 10 minutes ahead | `Not paid: The repo's browser leaves this box too soon for a payment.` |
| The serving service restarted during the travel, or the origin pinned no pay key | `Not paid: The payments of this repo are not on this box: its agent browser restarted, or the repo's own box holds no payment key for this travel. They come with the repo's next travel.` |
| The Mac's memory protections do not hold | `Not paid: This box's protections for card values do not hold now.` |
| The origin does not answer `pay_ask` | `Not paid: The repo's own box did not answer the payment request.` |

`browser_pay_status` reads the travel's requests on the serving Mac (a request that waits shows the state `waiting`, and
an ended one its result), and the keep's results on the origin. The texts of the origin's refusals and of the other new
rows are in C11's table (section 8).

### 4.5 The failure cases

| Case | What happens |
| --- | --- |
| The travel ends during a payment (take back, revoke, the quiet window, the Mac's end) | Before the card reaches the Mac: the Mac ends the request with the text of 4.4, and the origin ends its request; a later approval gets "this payment request is gone". After the open, before the press: the act stops, empties the fields and zeroes the card. After the press: the act ends by its own rules (Paid, Declined, Unknown), and then the way back starts. The 10-minute rule of steps 2 and 9 lets the act end before the way back's latest start. A request is a use, so no idle end comes during it |
| The link goes down | Before the approval: the request expires on both clocks. After the approval: the origin sends `pay_card` again within the approval's 10 minutes; the Mac opens no card after its wait ends. A card that may have reached the Mac and no `pay_done` within 10 minutes: the origin records "Unknown" and alerts the operator: "The payment's result is unknown. Do not pay again: check the merchant's mail or account." |
| The Mac sleeps | `caffeinate -i -w` holds idle sleep off while the travel's Chrome runs (part 3). A forced sleep: the Mac's clock counts it. At the wake, an act before the press stops and zeroes the card; after the press the result is Unknown. The Mac Studio has no battery, so it writes no sleep image of its memory (A: `hibernatemode` 0, read in the live check). The serving service reads the power at its start: with `--card-pay` on a Mac whose reading shows a battery, fails or shows no AC power, it starts with the act off and one log line (a UPS can read as a battery), and only the start's reading counts |
| The approval times out | 10 minutes, as today: "The operator did not answer the payment request within 10 minutes." No card left the origin. The Mac's own wait ends one minute later at the latest |
| The serving service restarts | The pay key and each open card go with its memory, and the act window closes with the Chrome. Before the press nothing is paid; after the press the origin's rule above gives Unknown. Later requests get the restart text until the next travel |
| The origin's service restarts | The store locks, and the origin's requests go. No card leaves. The Mac's wait ends with the text "The repo's own box did not answer the payment request." |
| The receipt | The Mac's result reader keeps today's digit filter. The origin keeps the result and the pane shows it, with each earlier result of the same merchant. The agent's travelled tabs keep the merchant's session cookie, so the agent can read the order page, and the cookie comes home with the way back. The merchant's mail goes to the operator as today |

### 4.6 The Linux rule

- A Linux service never runs the payment act. With `--card-pay` it has the card side only: the store's card,
  `card_seal`, `pay_approve`, `pay_request`, `pay_result`, and the seal of a card to a travel's pay key.
- Its `tools/list` holds `browser_pay` and `browser_pay_status` while it has the card side. Each `browser_pay` call
  gets the Linux text of 4.4 at once, whatever its arguments: no window, no card read, no event and no use.
- The payment act's live checks run on the Mac Studio only. The card checkout's live check on the Linux server
  (`test/live/card-checkout/`, also its opt-in step with a provider's page) runs there no more. The unit tests with
  fakes stay on the Linux server: they start no Chrome and make no payment.

### 4.7 The contract changes and agentwatch's part

- **C11.** The card payment's opening sentence: the act runs only on a serving Mac, for a travelled scope. Check 1: a
  travelled scope counts as a local admission for the payment; a Linux service gives the Linux text; a remote scope
  with no travel keeps its refusal. Checks 3 and 4 (the store and the card) move to the origin's answer to `pay_ask`.
  The act window on the Mac. The texts of 4.4. Part 3's "The tools" sentence of a travelled scope ("no card payment")
  changes. The allow list (`mcp-allow-list.md`) admits both tools on the remote path for a travelled scope.
- **C12.** The card payments: `card_pay` on the origin keeps its ops and the events `pay_request` and `pay_result`;
  the act and the event `pay` come only from a serving Mac, with a new feature, `travel_pay`: a Mac with `--card-pay`
  lists it and not `card_pay`, and answers `card_seal` and `pay_approve` `unsupported`.
  `pay_request` and `pay_result` gain `box` and `travel`. The travel item: the pay key in the key note of the way out
  and in `travel.json`; the kinds `pay_ask`, `pay_card` and `pay_done` on the carrier; the card's seal and its info;
  the log rule gains "a sealed card".
- **C13.** No change: a job never travels, so it never pays, and the one private window's rule already names the card
  payment.
- **The receiver (C4, C10).** No change expected: the `pay` act kind exists, and the Mac's act window uses the sign-in
  act's create data (A: the live check confirms it for `pay`).
- **agentwatch (the daemon lead).** Carry the three kinds as the other travel kinds. On the origin's pane: the approval
  screen as today, with the line of step 6; the Web Push names the box; each `pay_result` ends the screen, and an alert
  comes at once for each `alert`. On the Mac's pane: a line while the Mac's `pay` event says `start` ("A payment window
  is on this Mac's screen now"). A setting for each box, off by default, that passes `--card-pay`: the card side on the
  Linux server, the act on the Mac Studio. The skill text: pay only on the Mac server, never pay again after Unknown.
  The fix of the pane's card form (Chrome on the desktop offered to save the test card) before any real card entry.

### 4.8 Threats and limits

- **A forged request.** A daemon, or a reader of the origin's travel key file, can pose as the Mac to the origin
  (key-compromise impersonation, RFC 9180 9.1.1). It can put a request on the operator's approval screen. But the
  origin seals a card only to the pay key that it pinned at the travel's start. So a forger gets a card only if it was
  in the path at the travel's start (the travel design's stated bound, which already gives it the sign-ins) and the
  operator approves its request.
- **A changed request.** A daemon that changes the request on its way to the pane gets an approval for other values.
  The Mac builds the card's info from its own request, so the card does not open, and no payment happens.
- **A replay.** The Mac opens one card for each request id and refuses an id that ended.
- **The act window on the Mac's screen.** While the act types, the card's fields are on the Mac Studio's screen. A
  person at the screen, a screen share or a program with the Screen Recording right can see them (open question 2).
- **The stated limits that stay.** The same-uid limit, the merchant token limit and the last-four-digits limit of the
  card checkout design; Chrome's own copies of the typed values until it frees them; the Mac's memory protections as
  the stored sign-ins on the Mac have them.

## 5. The changes of the two approved designs

The travel design (`2026-12-08-mac-profiles-and-travel-design.md`):

- Section 3, Non-goals. Old: "PageFetch, the card payment and file arguments for a travelled session (they stay
  refused, as in stage 5)." New: "PageFetch and file arguments for a travelled session (they stay refused, as in stage
  5). A travelled session pays by the card-through-travel design (`2026-12-09-card-pay-through-travel-design.md`): the
  card goes to the serving box for one approved payment only, never in a bundle."
- Section 6.5, after "The seal of one bundle": a new sentence: "On a serving box with the payment act, the key note of
  the way out also holds the public half of a pay key (the card-through-travel design, 4.2)."
- Section 6.12, "What stays", after its last sentence: a new sentence: "On a serving box with the payment act, a
  travelled scope also gets `browser_pay` and `browser_pay_status` (the card-through-travel design)."

The card checkout design (`2026-11-21-secure-card-checkout-design.md`):

- Section 8.1, after its first sentence: a new sentence: "On the Mac Studio the act window is the sign-in act's Mac
  window: on the screen, with `focused: false` and no X move (the card-through-travel design)."
- Section 9. Old: "Only a local session uses `browser_pay`; a remote admission gets the refusal." New: "Only a travelled
  session on the Mac Studio uses `browser_pay` (the card-through-travel design). A Linux service refuses it with a text
  that names the Mac route, and a remote admission with no travel gets the refusal."
- Section 9. Old: "The store and the act stay off on the Mac until the Mac's memory check (the sign-in design's section
  5.5), so the first build is for the Linux server (the lead's call)." New: "The card stays in the store of the repo's
  own box. The act runs only on the Mac Studio, for a travelled session, with the card in its memory for that one
  payment (the card-through-travel design). The Linux server runs no payment act (the operator's words of 2026-12-08)."
- Section 11. Old: "A live check on the Linux server with the test merchant, in a free display." New: "A live check on
  the Mac Studio with the test merchant, from a session on the Linux server through the travel."
- Section 13, the lead's calls. Old: "the Linux server first;" New: "the Mac Studio, through the travel (the operator's
  words of 2026-12-08);".

## 6. The order of work

| Step | What | Needs first | Who |
| --- | --- | --- | --- |
| 1 | The fix of the pane's card form (a P1 bug) | Nothing: it can start now. It must land before any real card entry | The daemon lead |
| 2 | The Linux rule (4.6): the card side only, the Linux text | This design's approval; its C11 and C12 sentences with the daemon lead's OK | This repository |
| 3 | The act on the Mac: the Mac act window for `pay`, `--card-pay` on the Mac, the checks of step 2; tests with fakes | This design's approval. It can run beside part 3 | This repository |
| 4 | The pay key in the key note, the card's seal and its open; tests on RFC 9180's vectors | Part 3's seal and flow (its Tasks 5 and 8) | This repository |
| 5 | The three kinds at both ends, the request at the origin, the failure rules of 4.5; tests with a fake carrier and a fake clock | Part 3's lease, serving side and travelled sign-ins (its Tasks 9 to 12) | This repository |
| 6 | The contract texts of 4.7 | Part 3's texts merged; the daemon lead's explicit OK | This repository, then the daemon lead |
| 7 | agentwatch's part of 4.7 | Step 6 | The daemon lead |
| 8 | The live check on the Mac Studio: the local test merchant and the test card 4242424242424242, from a session on the Linux server; the drills of 4.5 (take back during the wait, the time-out, a refusal, a restart of the serving service before the press); `pmset -g` for the sleep image | Travel part 2 live on the Mac Studio; part 3 live, with the sign-in travel; steps 2 to 7 | Through the manager |
| 9 | The first real purchase | The operator's own yes on a board item that names the merchant and the amount; a small first purchase | The operator |

Steps 1, 2 and 3 can be built first. Step 1 has no dependency. Step 2 is small and closes the Linux path in code.
Step 3 needs no travel code.

## 7. The operator's answers (2026-12-09)

The operator chose B, accepted the payment window on the Mac Studio's screen, and chose every repo with the
travel grant. The questions as asked:

1. **Which approach?** (A) The card travels with the repo's browser state. (B) The card goes to the Mac Studio only
   for one payment that the operator approved, and the Linux server keeps it. (C) The card lives on the Mac Studio.
   **Recommended: B.** The card stays on the Mac for minutes, not hours, and the approval stays with the card's box.
2. **The payment window on the Mac Studio's screen.** While the act types, the card's fields are on the Mac Studio's
   screen for some seconds, as the sign-in window there (the operator's answer "Show the sign-in window on the Mac").
   No measured way hides an act window on the Mac today. **Recommended: accept it for the Mac Studio**, with the Mac
   pane's line during the act. The other choice: no payment until a hidden window on the Mac is measured.
3. **Which repos may pay?** (a) Every repo with the travel grant to the Mac Studio; each payment needs the operator's
   approval. (b) Only a repo with a separate switch "may pay", off by default. **Recommended: (a)**, as the card
   checkout design lets every scope ask: the approval of each payment is the gate.

## 8. Changes after the reviews (2026-12-09)

The daemon lead's review and the build lead's own review of the contract texts (agent-browser `d0b95fcf`) gave these
decisions. Each is one line here; C11, C12 and the allow list say it in full, and the contract tests pin it.

- M1. A travelled `browser_pay` answers at once, when the origin has answered `pay_ask` with `{}`: the payment waits for
  the operator's approval in the Browser pane of the repo's own box, and `browser_pay_status` gives the result. No call
  waits for the approval or the act on the remote path. While a request waits, the Mac's `browser_pay_status` shows
  the state `waiting`; after it ends, the result. The origin's `browser_pay_status` reads its keep and works while the repo
  is away.
- M2. A Mac with `--card-pay` lists `travel_pay` and not `card_pay`, answers `card_seal` and `pay_approve` `unsupported`,
  and sends `pay` only to a daemon whose hello lists `travel_pay`. A local session on a Mac gets its own refusal: "Payments
  on a Mac run only for a repo whose browser travelled here from its own box."
- M3. `pay_ask` carries the origin's own session name as `scope`, not the Mac's `<box>/<session>`. The origin checks
  that the session is live in the travel's repo, else it refuses with `session_gone`.
- M4. On a serving Mac, `tools/list` holds the pay tools and part 3's travelled sign-in tools (`browser_sign_in`,
  `browser_sign_ins`, `type_secret` where the service has it) for every remote scope, at connect, because no
  `list_changed` reaches a client on the remote path. A call with no live travel gets a plain text: open a page on this
  server first, then call again.
- S1. The Linux text names the repo's Mac server `agent-browser-<box>`, the whole checkout there, and the fallback to
  the operator (4.4).
- S2. Each answer of the origin to `pay_ask` has a C11 text: `unsupported`, the carrier's `too_old` and `refused`,
  `travel_unknown`, `travel_ended`, `lease`, `session_gone`, `no_pay_key` (also an origin with no pinned pay key) and
  `busy` (the whole travel's hold, not the scope's).
- S3. The serving box sends exactly one `pay_done` for each `pay_card`: at the act's end, or `stopped` for each end with no
  press. The Unknown rule applies only when no `pay_done` came at all.
- S4. The pay kinds, `box` and `travel` go only to a daemon whose hello lists `travel_pay`, and the daemon's hello lists it.
- S5. `--card-pay` on a Mac whose power reading shows a battery, fails or shows no AC power starts the service with the
  act off and one log line; only the start's reading counts.
- S6. The texts of `locked`, `no_card` and `card_unopened` name the Browser pane of the repo's own box.
- Minor. `pay_done` carries codes (`code`, `value`), not free text; the Mac or the origin maps them to C11's texts. `<box>`
  is the placeholder everywhere, with no `<mac>`.
- I1. The Mac's wait for `pay_card` ends with the text of an origin that does not answer when the link or the origin is
  gone, and with the text of the approval's expiry when it runs out (11 minutes at most).
- I3. No "on Linux" scope stays on the payment act (C11's stage table row, C12's `card_pay` item).
- I4. The pay key (both halves) and a sealed card join the secrets rules of C12's log list, the travel item's rule of
  the lines, and C11's `browser_pay` log sentence.
- The digit filter. The order that `pay_ask` carries, and that the seal's info binds, is the order as the Mac read it,
  with no filter (the Mac holds no card yet). The origin filters the lines of its `pay_request` and its log lines, and
  the operator's approval binds that filtered order, as for any payment. The act's second read compares with the same
  unfiltered order.
- The way back during an act. The serving box does not stop the travel's Chrome while a payment request runs, and a
  request counts as a use. The act ends by its own rules first, and then the way back starts. A forced sleep follows the
  act's rules: before the press the act stops and zeroes the card, after the press the result is Unknown.
- The daemon's part. A per-box setting `browser.card_pay` passes `--card-pay`; the skill text says to pay only on the
  repo's Mac server and never to pay again after Unknown; the pane's card form is fixed before any real card entry.

The daemon lead's re-check of the texts (`f259fd20`) gave these follow-ups:

- N-M1. A travelled `browser_pay` gets its first answer at most 90 s after the call reaches the serving Mac. Each wait
  takes only the time that is left: the browser gate's wait, check 8 (at most 15 s), the preparation and the `pay_ask`
  wait (the shorter of 60 s and the time that is left). At the bound the call gets "Not paid: The payment request did not
  start within 90 s. Nothing was paid."; when `pay_ask` went, the Mac sends `pay_done` `stopped` and the origin ends its
  `pay_request` (the screen goes, no card is sealed, the keep records the end with no alert).
- N-S1. The serving box sends `pay_done` `stopped` for any end after `pay_ask` went, exactly one for each request, and
  the origin ends its `pay_request` on it. The Unknown rule applies only when no `pay_done` came at all.
- N-S2. On a serving Mac with no live travel for the scope, `browser_pay_status` (and the waiting text of the call's
  answer) names the session's own server `agent-browser` on the repo's own box, whose status reads the origin's keep.
  The origin's `browser_pay_status` passes the away 503, as it reads only the keep and no browser.
- Minor. The card's seal and the act's second read use the hash of `pay_ask`'s order, with no filter; the Mac's status
  gives the requests of the calling scope only; the vectors' `cardPay.payDoneCodes` list each `pay_done` code with its
  row of C11's table, and an unknown code is an unknown result for the agent and `unknown` with an alert at the origin;
  no log line holds the `order` of a `pay_ask`.
- Later idea. A count of the order lines that the digit filter dropped, in `pay_request`, so the pane can show it.
