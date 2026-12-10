// The operator's view and input in an agent's tab (the captcha click): C12, "The operator's view of an agent's tab" (the
// feature `tab_view`, the ops `tab_view` and `tab_input`, the events `tab_frame` and `tab_view_end`) and C11, "The
// operator's view and input in an agent's tab". Each pin is one sentence of the masters; test/service-tab-view.test.ts
// and test/relay-tab-view.test.ts run the code against them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flat = (t: string) => t.replace(/\s+/g, " ");
const C11 = flat(read("docs/contracts/C11.md")), C12 = flat(read("docs/contracts/C12.md"));
const says = (text: string, s: string) => text.includes(flat(s));

const C12_PINS: string[] = [
  "The service has the two operator ops `tab_view` and `tab_input`, the two events `tab_frame` and `tab_view_end`, and the rules below.",
  "The service has the ops and sends the events only when its hello lists `tab_view`. The hello on the control door lists it, on Linux and on the Mac, and `agent-browser service --hello` does not.",
  "the service sends `tab_frame` and `tab_view_end` only to a daemon whose hello lists it. The fake has none of them.",
  "Both ops are operator acts: the service applies them only with `kind: operator`, and another kind gets `not the operator`.",
  "`tab_view` has `scope`, `tab` and `mode`, and with `\"start\"` also `limit_ms`; with `\"stop\"` it has no `limit_ms` (a request with `limit_ms` and `\"stop\"`, or with `\"start\"` and no `limit_ms`, is a `bad request`).",
  "`scope` is a local scope by C11's scope pattern (a remote scope is a `bad request`).",
  "the scope is not in the last `set_sessions` (`no such session`); with `start`, `limit_ms` over 600000, 10 minutes (`view longer than 10 minutes`); with `start`, the agent browser has no Chrome link that works (`the agent browser is not ready`); with `start`, `tab` is not a tab of the scope that a client of the scope sees (`not a tab of this scope`: also an operator's private tab, a job tab, an act tab, and a tab that closed); with `start`, a view of that tab runs (`a view of this tab runs`) or two views run already (`too many views`); with `stop`, no view of that tab runs (`no view runs`).",
  "`start` answers at once, with `data` `{\"view\":\"<view>\",\"until_ms\":<integer>}`: `<view>` is `v-` and 8 lowercase hex digits, new for each view; `until_ms` is the end of the time limit on the box's wall clock, as `set_lease`'s.",
  "When it cannot start (Chrome refuses it, or the tab detaches first), the service sends `tab_view_end` with the reason `error`. `stop` ends the view and answers `data` `{}`; its `tab_view_end` with the reason `stop` follows the answer.",
  "At most 2 views run at a time and at most one for a tab. The service keeps the views in memory only.",
  "`stop` (the op), `time` (the time limit), `tab_gone` (the tab closed, left the scope's model, or Chrome detached it), `session_ended` (the scope's `session_ended`, or a `set_sessions` that no longer names the scope), `link` (the Chrome link changed or the service stopped Chrome), `daemon` (the last control connection whose hello lists `tab_view` closed), `service_stop` (the service stops) and `error`.",
  "each coordinate is a finite number, and the service rounds it and clamps it to the frame's size (`w` and `h` of the last frame that the service sent, from 0 to `w` - 1 and from 0 to `h` - 1)",
  "`{\"kind\":\"mouse\",\"type\":\"move\",\"x\":<n>,\"y\":<n>}`, `{\"kind\":\"mouse\",\"type\":\"down\",\"x\":<n>,\"y\":<n>,\"button\":\"left\"}` and the same with `\"type\":\"up\"`, with `button` `left`, `middle` or `right`; `{\"kind\":\"mouse\",\"type\":\"wheel\",\"x\":<n>,\"y\":<n>,\"dx\":<n>,\"dy\":<n>}` with `dx` and `dy` each from -2000 to 2000;",
  "`{\"kind\":\"key\",\"type\":\"down\",\"key\":\"<key>\"}` and the same with `\"type\":\"up\"`, with `<key>` one character, or one of `Enter`, `Tab`, `Backspace`, `Delete`, `Escape`, `ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`, `Home`, `End`, `PageUp` and `PageDown`; `{\"kind\":\"key\",\"type\":\"text\",\"text\":\"<text>\"}` with 1 to 64 characters.",
  "There is no field for a modifier, an address, a script or a tab.",
  "the view is not a running view (`no view runs`); no frame went yet, so the frame's size is not known (`no frame yet`).",
  "A call that Chrome refuses, or that has no answer in 5 s, gets `the input did not go`. The service sends nothing to another tab, and opens no tab and no navigation. Nothing runs a script.",
  "`tab_frame` has `view`, `seq`, `w`, `h`, `bytes` and `jpeg`: `seq` is 1 for the view's first frame and rises by 1 for each frame that the service sends;",
  "It sends a frame at most every 250 ms (4 a second): a frame that comes sooner is dropped, not queued. A frame of more than 1 MiB is dropped. The service keeps no frame: it holds only the frame in hand, writes it to no file and no log, and sends it to no connection but the control door's.",
  "`tab_view_end` has `view`, `scope`, `tab` and `reason`.",
  "No log line holds a frame, a key, a text, a coordinate, a tab's target id or a page's URL.",
  "A site can detect automation in input that comes through the debugger (CDP's input), so a captcha can still refuse the operator's click."
];
const C11_PINS: string[] = [
  "The operator's events go to the tab as the calls `Input.dispatchMouseEvent`",
  "So the input is the stage's real input, with its trusted events, and the stage's state of the tab (its last point, its held buttons and keys) stays true.",
  "The model sends nothing else for the operator: no navigation (no `Page.navigate`, no `Target` call, no address), no new tab, no other tab, no script, and no call on another tab.",
  "The model refuses a client's `Page.startScreencast`, `Page.stopScreencast` and `Page.screencastFrameAck` on a tab that has a view, with `Not available in the agent browser: the operator's view of this tab runs (the captcha click).`",
  "The agent's calls on that tab go on: they take their turn in the tab's gate with the operator's input, in the order that they come, and nothing holds them.",
  "A view and its input are for a tab of the one scope of the view's start, a tab that a client of the scope sees; never an operator's private tab, a job tab, an act tab or a tab of another scope.",
  "A site can detect automation in input that comes through the debugger (CDP's input): its script can read marks of it, and a captcha can refuse the click or ask for a harder challenge.",
  "The view ends at once when the tab leaves the model (its close, its removal from the scope, Chrome's detach) and when the link changes."
];
const TABLE_PINS: string[] = [
  "| `tab_view` (operator; the feature `tab_view`) | `scope`, `tab`, `mode`, and `limit_ms` with `\"start\"` |",
  "| `tab_input` (operator; the feature `tab_view`) | `view`, `event` |",
  "| `tab_frame` | `view`, `seq`, `w`, `h`, `bytes`, `jpeg`; with the feature `tab_view` only, and only to a daemon whose hello lists `tab_view`",
  "| `tab_view_end` | `view`, `scope`, `tab`, `reason`; with the feature `tab_view` only,",
  "- The feature name `tab_view` (the operator's captcha click; the daemon lead's shape) joins that list too: the ops `tab_view` and `tab_input` and the events `tab_frame` and `tab_view_end`"
];

test("C12 states the operator's view of an agent's tab: the feature, the kind, the shapes, the checks in order, the ends, the input forms, the frame, the log and the limit", () => {
  for (const s of C12_PINS) assert.ok(says(C12, s), `C12 says: ${s.slice(0, 120)}`);
});

test("C12's tables and its list of feature names carry the two ops, the two events and the feature", () => {
  for (const s of TABLE_PINS) assert.ok(says(C12, s), `C12 says: ${s.slice(0, 120)}`);
});

test("C11 states the operator's view and input in an agent's tab: the view's own session, the input stage's path, the agent's calls that go on, the scope and the stated limit", () => {
  for (const s of C11_PINS) assert.ok(says(C11, s), `C11 says: ${s.slice(0, 120)}`);
  assert.ok(says(C11, "**The operator's view and input in an agent's tab (the captcha click; C12, \"The operator's view of an agent's tab\").**"), "the heading");
  assert.ok(says(C12, "**The operator's view of an agent's tab (the feature `tab_view`; the captcha click).**"), "C12's heading");
});

test("the new sentences hold no board ID and no home path", () => {
  const mine = [...C12_PINS, ...C11_PINS, ...TABLE_PINS].join("\n");
  assert.doesNotMatch(mine, /\bab-[a-z0-9.]+\b|\bage-[a-z0-9]+\b/);
  assert.doesNotMatch(mine, /\/home\//);
});
