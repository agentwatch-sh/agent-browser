// type_secret's `tab` argument: C11, type_secret, "The tab argument", rule 9, the table of refusals, and the allow
// list's entry of the tool (docs/contracts/mcp-allow-list.md). Each pin is a sentence of the masters; the code's tests
// are in test/type-secret.test.ts and test/service-mcp-type-secret.test.ts.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flat = (t: string) => t.replace(/\s+/g, " ");
const C11 = flat(read("docs/contracts/C11.md")), ALLOW = flat(read("docs/contracts/mcp-allow-list.md"));
const says = (text: string, s: string) => text.includes(flat(s));

const C11_PINS: string[] = [
  "- The tab argument (the operator's request of 2026-12-08). `type_secret` also takes the optional `tab`, a string: the target id of a tab of the calling MCP session's own scope, also a tab that no tool of the MCP session opened",
  "The service takes the whole target id and no name: a name that the CLI gave a tab (`open --name`) is in the CLI's own record, which the service does not read, so the CLI gives the target id of the tab that it names.",
  "Without `tab` nothing changes: the tab is the MCP session's current tab, and the MCP's own `browser_click` of `element` and `target` runs first.",
  "With `tab` the service sends no `browser_click`, because the MCP's refs and selectors belong to its own session's page: the call takes no `target` and no `element` (a call with either gets the text `tab_args` of the table), and the field is the one that already has the focus in that tab",
  "and it is neither a hidden tab, a job tab, an act tab, a tab that has no guard, nor a tab of another scope; else the call gets the text `no_tab`, which holds no URL, no title and no other tab's id, and the same text for each such cause.",
  "Rules 1 to 8 and 10 hold for that tab as they hold for the current tab: the same walk of the focus down to the field, the same origin rule of each frame, the same field kind and state, the same watch, the same input lock, the same single `Input.insertText` and the same audit line.",
  "When the walk finds no input field, the call gets the text `tab_no_field`.",
  "A travelled scope and a remote scope take `tab` under the rules of their `type_secret` as they stand (the admission, above).",
  "and `target` is no longer a required key of its schema, because a call with `tab` gives none; a call with neither `tab` nor `target` gets the text of the arguments.",
  "With `tab` the tab is one of the scope's tabs by its target id, as above, and each tab that rule 9 refuses gets the text `no_tab` in place of the text of the tab, which no click reached.",
];
const TABLE_PINS: string[] = [
  "| `tab` with `target` or `element` (check 1) | `tab_args` | `With tab, give no target and no element: put the focus in the field in that tab first, then call with name, field and tab.` |",
  "| No such tab (check 1, the tab argument) | `no_tab` | `There is no such tab in this session: give the target id of a tab of this session's own scope.` |",
  "| No input field in the tab of `tab` (rule 3, the tab argument) | `tab_no_field` | `The focus of that tab is in no input field: put the focus in the input field in that tab first, then call again.` |",
];
const ALLOW_PINS: string[] = [
  "\"type_secret\":{\"keys\":[\"name\",\"field\",\"element\",\"target\",\"tab\"]",
  "With tab (the target id of a tab of this session's scope, also one that another client opened), give no target: put the focus in the field in that tab first.",
  "\"tab\":{\"type\":\"string\",\"description\":\"The target id of a tab of this session's scope that has the focus in the field; give no target and no element with it\"}},\"required\":[\"name\",\"field\"]",
  "With the optional `tab` it takes no `target` and no `element` and sends no `browser_click`: it types into the field that has the focus in that tab of the scope (C11, type_secret, the tab argument)",
];

test("C11 states type_secret's tab argument: the target id, no name, no click, the focus already in the field, the tabs that it refuses, the rules that hold and the scopes", () => {
  for (const s of C11_PINS) assert.ok(says(C11, s), `C11 says: ${s.slice(0, 120)}`);
});

test("C11's table of type_secret's refusals has the three texts of the tab argument", () => {
  for (const s of TABLE_PINS) assert.ok(says(C11, s), `C11 says: ${s.slice(0, 120)}`);
});

test("the allow list's entry of type_secret has the key tab, the description and the schema without the required target", () => {
  for (const s of ALLOW_PINS) assert.ok(says(ALLOW, s), `the allow list says: ${s.slice(0, 120)}`);
});

test("the new sentences hold no board ID and no home path", () => {
  const mine = [...C11_PINS, ...TABLE_PINS, ...ALLOW_PINS].join("\n");
  assert.doesNotMatch(mine, /\bab-[a-z0-9.]+\b|\bage-[a-z0-9]+\b/);
  assert.doesNotMatch(mine, /\/home\//);
});
