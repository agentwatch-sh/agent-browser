// The texts of the card payment through the travel (contract C11, the card payment: the table of what the agent sees, the
// Mac rule, the origin's refusals, the status; the allow list) and C12's `pay_done` codes (the vectors' cardPay.payDoneCodes):
// each text in the code equals C11's text word for word, and each code maps to its row and back.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PAY_LINUX_TEXT, PAY_MAC_TEXT, PAY_REMOTE_TEXT, PAY_STATUS_NO_TRAVEL_TEXT } from "../src/service/mcp/allow-list.ts";
import { askRefusalText, payDoneOf, payDoneText, PAY_TEXT } from "../src/service/pay/texts.ts";

const C11 = readFileSync(new URL("../docs/contracts/C11.md", import.meta.url), "utf8");
const ALLOW = readFileSync(new URL("../docs/contracts/mcp-allow-list.md", import.meta.url), "utf8");
const VECTORS = JSON.parse(readFileSync(new URL("./vectors/control.json", import.meta.url), "utf8")).cardPay;
const says = (doc: string, text: string) => doc.includes(text);
const row = (state: string, text: string) => `| \`${state}\` | \`${text}\` |`;

test("each new text of the card payment through the travel is C11's text word for word (the table's rows, the Mac rule, the origin's refusals, the status, the answer at once)", () => {
  const rows: [string, string][] = [
    ["stopped", PAY_TEXT.noTravelYet],
    ["stopped", PAY_TEXT.travelRestarted],
    ["stopped", PAY_TEXT.locked],
    ["stopped", PAY_TEXT.noCard("<name>")],
    ["stopped", PAY_TEXT.cardCannotOpen],
    ["stopped", PAY_TEXT.originSilent],
    ["stopped", PAY_TEXT.lateStart],
    ["stopped", PAY_TEXT.noTravelPay],
    ["stopped", PAY_TEXT.originTooOld],
    ["stopped", PAY_TEXT.originRefused],
    ["stopped", PAY_TEXT.sessionGone],
    ["stopped", PAY_TEXT.travelBusy],
    ["stopped", PAY_TEXT.travelLeft],
    ["stopped", PAY_TEXT.expired],
    ["stopped", PAY_TEXT.remote],
    ["stopped", PAY_TEXT.macLocal],
  ];
  for (const [state, text] of rows) assert.ok(says(C11, row(state, text)) || (text === PAY_TEXT.macLocal && says(C11, `\`Not paid: ${text}\``)), `C11's table: ${text}`);
  assert.ok(says(C11, row("stopped", PAY_LINUX_TEXT.replace(/^Not paid: /, ""))), "the Linux row");
  for (const text of [PAY_LINUX_TEXT, PAY_MAC_TEXT, PAY_STATUS_NO_TRAVEL_TEXT]) assert.ok(says(C11, `\`${text}\``), `C11 says: ${text}`);
  assert.ok(says(ALLOW, `\`${PAY_LINUX_TEXT}\``) && says(ALLOW, `\`${PAY_MAC_TEXT}\``) && says(ALLOW, `\`${PAY_STATUS_NO_TRAVEL_TEXT}\``), "the allow list says them too");
  assert.equal(PAY_REMOTE_TEXT, `Not paid: ${PAY_TEXT.remote}`);
  for (const text of [PAY_TEXT.waitingAnswer, PAY_TEXT.waitingStatus, PAY_TEXT.noTravelYet]) assert.ok(says(C11, `\`${text}\``), `C11 says: ${text}`);
  for (const prefix of ["Not signed in: ", "Not typed: ", "Not paid: "]) assert.ok(says(C11, `\`${prefix}\``) || says(C11, prefix), prefix);
  assert.ok(says(ALLOW, `\`${PAY_TEXT.noTravelYet}\``), "the allow list's text of a scope with no live travel");
});

test("the table's texts of C11 that no longer match the old wording: no <mac> placeholder, and the three origin texts name the Browser pane of the repo's own box", () => {
  for (const text of [PAY_LINUX_TEXT, PAY_TEXT.locked, PAY_TEXT.noCard("x"), PAY_TEXT.cardCannotOpen, PAY_TEXT.noTravelYet]) assert.ok(!text.includes("<mac>"), text);
  for (const text of [PAY_TEXT.locked, PAY_TEXT.noCard("x"), PAY_TEXT.cardCannotOpen]) assert.ok(text.includes("Browser pane of the repo's own box"), text);
});

test("each code of the vectors' payDoneCodes maps to the text of its row of C11's table and back to the code and its value; an unknown code is no row", () => {
  const req = { amount: "51.00", currency: "USD", origin: "https://shop.example.com" };
  const value = (code: string, v: unknown) => (v === null ? null : code === "paid_other_amount" ? "52.00 USD" : "SHOP-1001");
  assert.ok(VECTORS.payDoneCodes.length >= 20);
  for (const c of VECTORS.payDoneCodes as { code: string; state: string; row: string; value: unknown }[]) {
    const line = C11.split("\n").find((l) => l.startsWith(`| ${c.row} | \`${c.state}\` | \``));
    assert.ok(line, `${c.code}: C11 has the row`);
    const template = line!.slice(`| ${c.row} | \`${c.state}\` | \``.length, line!.lastIndexOf("` |"));
    const v = value(c.code, c.value);
    const got = payDoneText(c.code, v, req);
    assert.ok(got !== null, `${c.code}: a text`);
    assert.equal(got!.state, c.state, `${c.code}: the state`);
    const expected = template.replace("<amount> <currency>", `${req.amount} ${req.currency}`).replace("<origin>", req.origin).replace("<number>", v ?? "").replace("<amount>", v ?? "");
    assert.equal(got!.text, expected, `${c.code}: the row's text`);
    assert.deepEqual(payDoneOf(got!.state, got!.text), { code: c.code, value: v }, `${c.code}: back to the code`);
  }
  assert.equal(payDoneText("a_code_from_the_future", null, req), null);
});

test("an end whose text has no row after pay_ask went gets the code of a lost window with the state stopped; a value is at most 64 characters; no code holds free text", () => {
  assert.deepEqual(payDoneOf("stopped", PAY_TEXT.protections), { code: "protections", value: null });
  assert.deepEqual(payDoneOf("stopped", PAY_TEXT.keepFailed), { code: "keep_failed", value: null });
  assert.deepEqual(payDoneOf("stopped", "some other text that C11 does not name"), { code: "window_lost", value: null });
  assert.deepEqual(payDoneOf("unknown", "some other text that C11 does not name"), { code: "unknown", value: null });
  assert.deepEqual(payDoneOf("declined", "some other text that C11 does not name"), { code: "declined", value: null });
  const long = payDoneOf("paid", `Paid: 1.00 USD to https://shop.example.com, order ${"X".repeat(200)}`);
  assert.equal(long.code, "paid");
  assert.ok(long.value !== null && long.value.length === 64);
  for (const c of VECTORS.payDoneCodes) assert.match(c.code, /^[a-z0-9_]{1,40}$/);
});

test("the origin's answer to pay_ask maps to C11's text of its row: each reason of C12 (and the carrier's too_old and refused, and an origin with no payments through the travel) has its own text; a reason that this side does not know is a refusal of the origin", () => {
  const rows: [string, string][] = [
    ["unsupported", PAY_TEXT.noTravelPay], ["too_old", PAY_TEXT.originTooOld], ["refused", PAY_TEXT.originRefused],
    ["travel_unknown", PAY_TEXT.travelLeft], ["travel_ended", PAY_TEXT.travelLeft], ["lease", PAY_TEXT.travelLeft],
    ["no_pay_key", PAY_TEXT.travelRestarted], ["session_gone", PAY_TEXT.sessionGone], ["locked", PAY_TEXT.locked],
    ["card_unopened", PAY_TEXT.cardCannotOpen], ["busy", PAY_TEXT.travelBusy],
  ];
  for (const [reason, text] of rows) assert.equal(askRefusalText(reason, "visa-1"), text, reason);
  assert.equal(askRefusalText("no_card", "visa-1"), PAY_TEXT.noCard("visa-1"));
  assert.equal(askRefusalText("a_reason_of_a_newer_origin", "visa-1"), PAY_TEXT.originRefused);
  assert.notEqual(PAY_TEXT.scopeWaits as string, PAY_TEXT.travelBusy as string, "the travel busy text is not check 7 text (C11)");
  for (const [state, text] of [["stopped", PAY_TEXT.noTravelPay], ["stopped", PAY_TEXT.originTooOld], ["stopped", PAY_TEXT.originRefused], ["stopped", PAY_TEXT.sessionGone], ["stopped", PAY_TEXT.travelBusy]]) assert.ok(says(C11, row(state, text)), text);
});
