// The agent package of `agent-browser service` (stage 1b part 2 of the self-contained agent browser, board ab-v16.94.9;
// the design, sections 5.1 "The agent package" and 6; chrome-extension docs/protocol.md, C1): agent-browser, not
// agentwatch, pins the chrome-extension commit, the receiver ID and the CRX's SHA-256. The pinned commit's files ship
// in this folder, so the service needs no checkout of chrome-extension and no download:
//
// - chrome-extension/agent.crx: the commit's release/agent.crx, the packed agent/ folder (the receiver), signed with
//   the receiver's key. The service never holds that key: it checks the CRX against AGENT_CRX_SHA256 and the ID.
// - chrome-extension/operator/: the commit's operator/ folder (the sender); the service zips it for C12's `sender`.
//
// A test ties each file to the pinned commit: the CRX by its SHA-256, each file of operator/ by its git blob id.

import { fileURLToPath } from "node:url";

/**
 * The head of chrome-extension's branch receiver-close-every-window-before-a-stop: receiver 0.3.33 (the sender stays
 * 0.2.5: operator/ and shared/ are the same as at e47dc5e). Its hello has the feature `close_all` (C4, the close before a
 * stop): the request `close_all` of channel main closes every window of the Chrome, normal and incognito, with no window
 * rule, and answers within 2 s; a Chrome with no window of the default context (a start with `--no-startup-window`) gets
 * one first (minimized on a Mac, best effort). Once the last window closes, Chrome writes its last batch of cookie and site-data changes,
 * which a SIGTERM drops (C12, the stops). Only agent-browser's service sends it, and only to a receiver with the
 * feature. It also holds the merge commit of chrome-extension PR #77: receiver 0.3.32 and the sender 0.2.5. Its hello has the feature
 * `addresses` (C4, the IP addresses of a list): set_scopes takes an optional top-level `addresses`, scope -> the canonical
 * IP addresses of its list (C5, an address entry), and a tab of that scope may open each of them (an exact match, every
 * port, http and https): the address rules of DNR, the closing rule, the guard and the retry of a popup take them, and a
 * page of a listed address frames only a listed address. A receiver without the feature ignores the key, so an address
 * stays blocked there. Only agent-browser's service sends the key (C12, the scopes that get addresses). The sender 0.2.5
 * has no change of behaviour: only the sync of shared/domains.js changed operator/lib/domains.js (the address rule, which
 * the sender does not call), and its manifest names the version, so the operator's Chrome may keep the sender 0.2.4. It
 * also holds the sender 0.2.4 of PR #76 (the receiver stayed 0.3.31: agent/, release/agent.crx, shared/ and test/vectors/
 * were the same as at 93f386f). Its popup picks the repo or the program of a send from one
 * dropdown list "Repo or program" in place of the tick boxes of 0.2.3 (chrome-extension's C9): one option for each row
 * of send-repos, a first option "All N" for 2 or more ticked rows, and a first "Pick a repo or program" (no choice, Send
 * off) for none; the send's `&profiles=` carries the keys of the choice. It also holds 0.3.31 of PR #75. Its import (C6
 * step 1) sets back each cookie of the default context's store that Chrome's
 * removal by URL and name took outside the removal set (a cookie of the same name of a parent domain or of a shorter
 * path, or the host-only or domain twin), as `cookies_remove` does: it reads the store before and after the removals
 * and sets back each such cookie that the second read misses; after a failed second read it sets back none. No new op
 * and no new hello feature. It also holds 0.3.30 of PR #74. Its hello has the feature `cookies_keep` (C4, the session
 * cookies): `session_cookies_set` takes
 * `expires` (one end for the whole request, so each cookie of it is a persistent cookie), `session_cookies_read` takes
 * `ends` (the answer then also holds each persistent cookie whose end is within 0.001 s of an item), and the new request
 * `cookies_remove` of channel main (`hosts`, an optional `keep`) removes each cookie of the default context's store that
 * a host of `hosts` gets by the seed's cookie rule and no host of `keep` gets, then sets back each other cookie that
 * Chrome's removal by URL and name took too. A receiver without the feature answers `cookies_remove` `unknown op` and
 * ignores `expires` and `ends`. Only agent-browser's service sends them (C12, the session cookies across a stop: the
 * disk keep of repo profiles and programs, and the hosts that leave a program). It also holds the sender 0.2.3 of PR #73,
 * whose popup lets the operator pick the repos that get a send: it
 * reads the repos of the chosen box, user and site from the gateway's `POST /api/browser/send-repos` (chrome-extension's
 * C9) and, after a shown list, the send's URL carries `&profiles=` with the ticked keys; with no list the send goes as
 * before. It also holds 0.3.29 of PR #72. Its hello has the feature
 * `session_cookies` (C4, the session cookies): the requests `session_cookies_read` and `session_cookies_set` of channel
 * main read and set the session cookies of the default context's store with `chrome.cookies` only, with no window, no
 * tab and no debugger. Only agent-browser's service sends them (C12, the session cookies across a stop). It also holds
 * 0.3.28 of PR #71: on a Mac the ends of the fetch window and of the act window open no window: their closes have no
 * window rule, as a job's closes (C10; Chrome keeps running with no window there). On a Mac a fetch window whose createData asks `state:
 * "minimized"` opens minimized: the receiver minimizes it right after its create, with the reads of the job window's
 * step 7, best effort (a window that stays open logs one warning, and the op goes on; C10, the fetch window's step 4).
 * The service's first cookie copy asks for it. It also holds 0.3.27 of PR #70: the receiver reloads itself once
 * per manifest version when its program (sw.js) is older than its manifest, which a Chrome that kept a cached
 * service-worker program of an older version leaves. Its hello has the feature `self_reload` (C4, the self-reload). It also
 * holds 0.3.26 of PR #69: on a Mac, step 7 of the job window (C10) reads the window again until it is minimized, and only then answers `job window
 * not minimized`. It also holds 0.3.25 of PR #68: on a Mac it checks each job window after its create and minimizes it,
 * else it ends the window and answers `job window not minimized`. Its `tabs.create` takes the job's background tab: active false, the job
 * window's id and a job tab of that window as `openerTabId` (C10, the job's background tab; only the relay on a Mac sends
 * it), and a replaced job tab stays its opener. On a Mac a page's new window that reaches Chrome anyway gets its window
 * and each job window minimized. It also holds 0.3.24 of PR #67. Its hello has the feature
 * `job` (C4, the triggered jobs' job window): C10's windows.create with the mark `job` (an incognito window whose first
 * tab is an agent tab of the job's scope), C4's `job_cookies` and `job_end` on channel main, the downloads ops on a
 * job's incognito items while a job tab is open, and the op `downloads.erase` of one item of the default context. Only
 * agent-browser's service sends them. It also holds 0.3.23 of PR #66, with the sender 0.2.2. Its hello has the feature
 * `export_storage` (C4, the storage export; C6, the export): the request {origin, max_bytes} (max_bytes at most
 * 8388608) answers one origin's localStorage and IndexedDB in C2's shape, or `tooLarge`, read in a restore tab of a
 * window that is not focused; the service waits 120 s for it. It also has the feature `travel_scopes` (C4, the repo
 * profiles): the repo shape also takes a remote scope with "*" (a travel's link); without the feature such an object
 * has no repo shape and fails closed. Only agent-browser's service sends either. The sender's page reader moved to
 * operator/lib/read-page.js (send.js imports it there). It also holds 0.3.22 of PR #65: its worker listens to
 * runtime.onStartup (a listener that does nothing), so Chrome starts it, and its native port, at a profile's start
 * also when Chrome opens no window (`--no-startup-window`; C10). The import's restore tab (C6 step 2) is the first tab
 * of windows.create({url: "about:blank", focused: false}) when no normal window of the default context has a tab
 * (windows.getAll with windowTypes ["normal"]): no tab, or only incognito tabs. The native port's reconnect delay
 * doubles up to 20 s, not 30 s (C4): below Chrome's 30 s idle limit of a worker. It also holds 0.3.21 of PR #63: C5's
 * block rule 91 also takes a popup or a replaced tab that joins the orphan set (a swept scope's tabs) while the rule is
 * in force, until it closes, also during the update that removes rule 91 (the tab's own update brings the rule back, with the last rule's
 * `exclude`); the close of a tab with no scope starts a rule update, so rule 91 goes at the first update that
 * leaves it no tab. 0.3.21's C10 adds the bound HOLD_FORCE_MS to a hold's release that waits for a client's
 * Fetch command, and what a late client Fetch.enable gets: it can lose its paused requests, and the release's
 * Fetch.disable can end the client's Fetch; the client sends Fetch.enable again. The relay and the service
 * needed no change for 0.3.21. It also holds 0.3.20 of PR #62: its hello has the feature `repo_scopes` (C4, the repo
 * profiles): it takes a repo-shaped set_scopes (lists {}, default null, operator "*", one local scope or more, each
 * "*", and a good `exclude`, which the repo shape needs; the blanket shape keeps "or none") and gives each such scope
 * C4's rule of "*" with no count in `refused`; any other "*" fails closed as before. C5's block rule 91 is one rule
 * over the tabs of every "*" scope, from the object's `exclude`; a failed update keeps it for each tab that had it, and
 * a swept "*" scope's tabs stay in it until they close. 0.3.19's wide hold of a popup is gone again: 0.3.20's hold is
 * 0.3.18's. Only a repo profile's link sends the repo shape (C11 and C12, the repo profiles). It also holds 0.3.18 of
 * PR #60: while the eager attach is on, a popup that gets no webNavigation.onCreatedNavigationTarget (Chrome sends none
 * when the opening document's load failed or was stopped, or for a blob: document: FrameNavigationState::CanSendEvents)
 * takes its opener's scope or mark from Chrome's target info (Target.getTargetInfo's openerId, mapped to a tab by
 * chrome.debugger.getTargets) before its tabs.onCreated (C10, each tab's scope); a clone of a tab (Duplicate, or Back,
 * Forward or Reload into a new tab) is skipped, OPENER_WAIT_MS = 200 bounds the look-up, and with the eager attach off
 * nothing changes. The relay and the service need no change: the relay takes a tab's scope from bridge.tabScope and its
 * owner from Target.getTargetInfo. It also holds 0.3.17 of PR #57: the import's removal (C6 step 1) takes only a cookie
 * whose domain without a leading dot is covered by the import's `domain`: a cookie of another site that a read of
 * Chrome gives stays, and the import's answer has the new count `cookies_out_of_scope` (no name; 0 while Chrome's reads
 * filter by domain, measured on Chromium 156). act_cookies answers and pay_cookies_copy writes only the cookies of the
 * domain and its subdomains (C4); one leading dot of the domain counts as none, and the pay domain's rule holds for the
 * domain without one leading dot (".com" and a second leading dot are `bad request`). The service's
 * import line names the count when it is above 0 (stage1c.ts). It also holds 0.3.16 of PR #55 (board ab-4wh.2, the
 * blanket profile: the hello's feature `blanket` and a local scope's value "*" (C4), only in a blanket-shaped
 * set_scopes (no list, default null, operator null or absent, one scope, a good `exclude` or none), whose scope may
 * open any host of the public host class (a name of two labels or more whose last label holds a letter or "_"; no IP
 * literal; not localhost, local, internal, home.arpa or localdomain, nor a name of `exclude`, nor a name under one of
 * them); any other "*" counts 1 in `refused` and applies as null (fail closed); C5's public rules give such a scope two
 * allow rules and the block rule 91; the service sends "*" on the links of the blanket and repo profiles), 0.3.15
 * of PR #54 (board ab-sta.4, the secure card checkout: the C4 requests pay_cookies_copy {tab, domain} -> {count} and
 * pay_merchant_block {tab, domain, on} -> {rules}, C5's rule 90 and the hello's feature `pay`; only a service with the
 * payment act, `--card-pay`, uses them; C11, the card payment), 0.3.14 of PR #53 (board ab-v16.83: the worker removal's
 * notes of review-30h, C5; the fetch window's download cancel that spares an act's downloads, C10), 0.3.13 of PR #51
 * (board ab-v16.67: a second Target.closeTarget for a dropped close; an item's bound is 5 x REMOVAL_WAIT_MS, 10 s),
 * 0.3.12 of PR #50 (board ab-v16.88: at a link change the reset ends no attachment while a close's Target.closeTarget
 * runs on it), the floor's initiator rule of 0.3.11 (C5 rule 89, board ab-v16.100), the remote scope `<box>/<session>`
 * of 0.3.10, PageFetch's fetch window of 0.3.9, the sign-in act of 0.3.7 and the merge guard's floor of 0.3.8 (C5 rule
 * 9, C10's bridge.mergeGuard), and the sender 0.2.1 of PR #52 (board ab-b84.43). agentwatch's own pin of the old path
 * is the daemon lead's.
 */
export const CHROME_EXTENSION_COMMIT = "4736e727443b72254583c0492c797938193143b4";
/** The receiver's extension ID (C1): the key that signs agent.crx fixes it. */
export const RECEIVER_ID = "ifhfjdmdbgbnmllffiadajepajbcdnai";
/** The sender's extension ID (C1): the `key` of operator/manifest.json fixes it. */
export const SENDER_ID = "bpfkgknpndlpkcffmaaelkfcbpackiip";
/** The native messaging host name (C1): the receiver connects to it, so it stays. */
export const NATIVE_HOST_NAME = "sh.agentwatch.browser";
/** The SHA-256 of the commit's release/agent.crx (`git show <commit>:release/agent.crx | sha256sum`). */
export const AGENT_CRX_SHA256 = "48f0e89e04b4ce644791591413f9f5d0a0bb3aa93d6d0d5d25dba19dd94a20f8";
/** The receiver's version in the pinned CRX (its manifest's `version`). */
export const AGENT_VERSION = "0.3.33";
/**
 * The pinned receiver has the hello's feature `repo_scopes` (C11, the receiver's part of the repo profiles). The service's
 * hello lists `repo_profiles` only while it is true (C12, the repo profiles: the feature).
 */
export const AGENT_REPO_SCOPES = true;
/** The pinned receiver's hello has `export_storage` (C4, the storage export): a travel's export needs it. */
export const AGENT_EXPORT_STORAGE = true;
/** The pinned receiver's hello has `travel_scopes` (C4, the repo profiles): a travel's link needs it. */
export const AGENT_TRAVEL_SCOPES = true;
/** The pinned receiver's hello has `job` (C4, the job window): with no `job` a triggered job waits `extension_update`. */
export const AGENT_JOB = true;
/**
 * The pinned receiver's hello has `session_cookies` (C4): the session cookies across a stop (C12) use its ops, with no
 * window, while the current hello lists it; a receiver that runs an older program keeps the tab session of the service's
 * own. `cookies_keep` (C4, the receiver 0.3.30) has no flag of its own: under this one, the disk keep (C12) reads it
 * from the current hello only.
 */
export const AGENT_SESSION_COOKIES = true;
/**
 * The pinned receiver's hello has `addresses` (C4, the IP addresses of a list; the receiver 0.3.32): the service sends a
 * scope's addresses to any receiver whose current hello lists it, whatever this says; only the real-Chromium test of the
 * addresses reads it.
 */
export const AGENT_ADDRESSES = true;
/**
 * The pinned receiver's hello has `close_all` (C4, the close before a stop; the receiver 0.3.33): a stop sends it to any
 * receiver whose current hello lists it, whatever this says; only the real-Chromium test of the stop reads it.
 */
export const AGENT_CLOSE_ALL = true;

/** The pinned CRX, as it ships with agent-browser. */
export const AGENT_CRX = fileURLToPath(new URL("./chrome-extension/agent.crx", import.meta.url));
/** The pinned operator/ folder (the sender), as it ships with agent-browser. */
export const OPERATOR_DIR = fileURLToPath(new URL("./chrome-extension/operator/", import.meta.url));

/**
 * The git blob id of each file of operator/ at the pinned commit (`git ls-tree -r <commit> -- operator`). The sender
 * 0.2.5 changes two files of the sender 0.2.4: lib/domains.js (the sync of shared/domains.js: the address rule, which no
 * file of the sender calls) and manifest.json (the version); it adds and removes no file. The sender 0.2.4 changed four
 * files of the sender 0.2.3: popup.html (the dropdown list in place of the Repos group), popup.css (the Repos group's
 * styles go: it has the bytes of the sender 0.2.2's again), popup.js (the options and the choice in place of the ticks)
 * and manifest.json (the version); it adds and removes no file. The sender 0.2.3 was the same at the
 * old pins 93f386f, 7972654 and cf1e588: no file of operator/ changed between them. It changed five files of the sender
 * 0.2.2: popup.html (the Repos group and its note), popup.css (their styles),
 * popup.js (the read of the repos and the ticks), send.js (the read of send-repos and the send's `profiles`) and
 * manifest.json (the version); it adds and removes no file. The sender 0.2.2 was the same at the old pins b31ed4b,
 * bc8e664, c213fdb, 503511c, 7b631dd, b225fcd and cc3705c: no file of operator/ changed between them. It changed three
 * files of the sender 0.2.1: read-page.js moved to lib/read-page.js (it takes the storage export's options; with none,
 * as send.js calls it, it reads as before), send.js imports it there, and manifest.json has the version. The sender
 * 0.2.1 was the same at the old pins c2eb13b, a8b9533, 9d74b4b, a9b1fda, 83fd4c3, 4a4eb50, 9962e11, a25bfa8 and
 * d0a3d49: no file of operator/ changed between them. It changed two files of the sender 0.2.0: manifest.json (its
 * version) and send.js (STALE_MS). The sender 0.2.0 was the same at the old pins 8819e7e, 9fd239f, 3d0a54a, 8ef807a,
 * 443f968 and 7e2d9a4: no file of operator/ changed between them.
 */
export const OPERATOR_BLOBS: Readonly<Record<string, string>> = Object.freeze({
  "icons/icon-128.png": "35a8fbde4c35431f1ffe9e0519d740bd0fed302d",
  "icons/icon-16.png": "41044c0b8a102a28827fe60bf53fbe40d0349d36",
  "icons/icon-32.png": "af481ebefdd6b9a5fad4f27aac9be1966addb858",
  "icons/icon-48.png": "25b3601e3706bdd57f6566c192d87efa3bab43c7",
  "lib/.keep": "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
  "lib/codec.js": "e4d153a8adbdac5475dff267cc0d2048ad1d5066",
  "lib/cookies.js": "4de72e74a4f18c461a6de45323cfe89d8e7aea04",
  "lib/domains.js": "409d698e38fecdf9e1ffeb820b67d9699d544d47",
  "lib/read-page.js": "956d612454b65ccda2c25d0b10048ee716fed8c9",
  "manifest.json": "97f75d9836ab95cae33c2b5ef561613e13f5c5c9",
  "options.html": "c80acb0a9bf4be9f92e60bc67ee4ad5fd6092d91",
  "options.js": "2f79ac282710bcbae43d95db36c98201ff0e6b2d",
  "popup.css": "3e00112d9b314c1650d4fe97e0263c44f37b2d75",
  "popup.html": "896a0160153951997a6d5dede6d9b9b2c9e9bfdc",
  "popup.js": "de401370fb93193b618546ea4794a70d58950298",
  "send.js": "b0794d093e0e11a4f3f939d1f088d7c003b8cae1",
  "sw.js": "b5c72bb6cbe2d684b22efc5bc78f74136a7659fe",
});
