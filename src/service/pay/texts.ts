// The card payment's texts (contract C11, the card payment, the table of what the agent sees; board ab-sta.5). Each
// text is C11's, word for word: `<x>` is a value that the service fills in. A text of the state `stopped` comes to the
// agent as `Not paid: <text>`; `pay_result` (C12) and the keep hold the text alone.

export type PayState = "paid" | "declined" | "unknown" | "stopped";

export const PAY_TEXT = {
  paid: (amount: string, currency: string, origin: string, number: string) => `Paid: ${amount} ${currency} to ${origin}, order ${number}`,
  paidNoNumber: (amount: string, currency: string, origin: string) => `Paid: ${amount} ${currency} to ${origin}, order number not found`,
  paidOther: (amount: string) => `Paid, but the merchant's confirmation shows ${amount}`,
  declined: "Declined by the card's bank or the merchant",
  bankStep: "The card's bank asked for a second step. The payment's result is unknown: check the merchant's account before you buy by hand.",
  unknown: "The payment's result is unknown. Do not pay again: check the merchant's mail or account.",
  remote: "Payments work only for sessions of this box.",
  amount: "The amount must be a decimal number above 0 with at most nine digits before the point and at most two after it.",
  currency: "The currency must be a code of three capital letters.",
  description: "The description must be a text of at most 500 characters.",
  key: (key: "card" | "origin" | "button") => `The ${key} of the payment request is not valid.`,
  locked: "The stored sign-ins and cards are locked. The operator unlocks them in the Browser pane of the repo's own box.",
  noCard: (name: string) => `There is no stored card named ${name}. The operator adds it in the Browser pane of the repo's own box.`,
  cardCannotOpen: "The stored card cannot be opened. The operator adds it again in the Browser pane of the repo's own box.",
  notAllowed: (host: string) => `Not allowed: ${host} is not on the allowlist`,
  oneTab: (origin: string) => `Exactly one tab of this session must show the checkout of ${origin}.`,
  hostedPage: (origin: string) => `This checkout's payment page is on a payment provider's own site, and the agent browser cannot tie it to ${origin}. The operator buys it by hand.`,
  scopeWaits: "A payment request of this scope waits.",
  busy: "Another payment or sign-in runs now. Try again in a minute.",
  privateWindow: "Another private window is open in the agent browser.",
  noWindow: "The agent browser could not open the payment window.",
  copy: "The agent browser could not copy the checkout's session.",
  rules: "The agent browser could not hold the payment's rules.",
  noPaymentStep: "This checkout cannot move to the payment act",
  check: "The checkout asks for a check that the agent browser cannot pass.",
  noTotal: "The agent browser cannot read the total of this checkout.",
  otherTotal: (amount: string, currency: string) => `The checkout's total is not ${amount} ${currency}.`,
  fields: "This checkout's card fields are not in a known payment provider's frame",
  expired: "The operator did not answer the payment request within 10 minutes.",
  refused: "The operator refused this payment.",
  cancelled: "The agent cancelled the payment request.",
  mismatch: "This approval does not match the payment request",
  orderChanged: "The checkout's order changed after the approval: a new request asks the operator again.",
  keepsCard: "The checkout keeps the card, and the agent browser cannot turn that off.",
  frameLoaded: "The payment provider's frame loaded again during the fill.",
  totalChanged: "The checkout's total changed before the payment.",
  noButton: "The agent browser found no pay button on the checkout.",
  guard: "The checkout tried to send the card's number to a place where it does not belong.",
  lockedBefore: "The stored sign-ins and cards were locked before the payment.",
  keepFailed: "The agent browser could not keep a record of the payment, so it did not pay.",
  lostBefore: "The agent browser lost the payment window before the payment.",
  timeBefore: "The checkout did not reach the payment within 5 minutes.",
  travelLeft: "The repo's browser left this box before the payment.",
  travelRestarted: "The payments of this repo are not on this box: its agent browser restarted, or the repo's own box holds no payment key for this travel. They come with the repo's next travel.",
  protections: "This box's protections for card values do not hold now.",
  travelSoon: "The repo's browser leaves this box too soon for a payment.",
  originSilent: "The repo's own box did not answer the payment request.",
  noTravelYet: "This repo's browser is not on this box yet. Open a page on this server first (its first browser call brings the repo's browser here), then call again.",
  macLocal: "Payments on a Mac run only for a repo whose browser travelled here from its own box.",
  lateStart: "The payment request did not start within 90 s. Nothing was paid.",
  noTravelPay: "The repo's own box has no card payments through the travel. The operator turns them on there.",
  originTooOld: "The agent browser of the repo's own box is too old for payments through the travel.",
  originRefused: "The repo's own box refused the payment request.",
  sessionGone: "The repo's own box has no live session of this repo with this name now, so no payment began.",
  travelBusy: "Another payment request of this repo's browser waits. Try again after it ends.",
  waitingAnswer: "The payment waits for the operator's approval in the Browser pane of the repo's own box. It is not paid yet. Call browser_pay_status until it gives the result of this payment. If this server says that the repo's browser is not on this box, call browser_pay_status on your session's own server agent-browser: it reads the result at the repo's own box.",
  waitingStatus: "The payment waits for the operator's approval in the Browser pane of the repo's own box.",
  statusNoTravel: "The results of this scope's payments are not on this box now. Call browser_pay_status on your session's own server agent-browser: it reads them at the repo's own box.",
} as const;

/** The line after the text when the session copy ran (C11, what the agent sees). */
export const blockedLine = (domain: string) => `Your tabs could not reach ${domain} from the copy of the checkout to the end of the payment.`;

/** C12's `alert` of a `pay_result`: true for each `unknown` and for `Paid, but the merchant's confirmation shows <amount>`. */
export const alertOf = (state: PayState, text: string): boolean => state === "unknown" || (state === "paid" && text.startsWith("Paid, but the merchant's confirmation shows "));

/** The tool's answer for the agent (C11): `paid` is a tool result, each other state a tool error; `stopped` comes as `Not paid: <text>`. */
export function agentAnswer(state: PayState, text: string, domain: string | null): { text: string; isError: boolean } {
  const head = state === "stopped" ? `Not paid: ${text}` : text;
  return { text: domain ? `${head}\n${blockedLine(domain)}` : head, isError: state !== "paid" };
}

/** C12's `pay_done` codes (the vectors' `cardPay.payDoneCodes`): each names one row of C11's table; `value` is the one value that the row's text holds. */
export type PayDone = { code: string; value: string | null };
const VALUE_MAX = 64;
const cut = (v: string) => (v.length > VALUE_MAX ? v.slice(0, VALUE_MAX) : v);
const FIXED: readonly (readonly [string, PayState, string])[] = [
  ["declined", "declined", PAY_TEXT.declined],
  ["second_step", "unknown", PAY_TEXT.bankStep],
  ["unknown", "unknown", PAY_TEXT.unknown],
  ["travel_ended", "stopped", PAY_TEXT.travelLeft],
  ["too_soon", "stopped", PAY_TEXT.travelSoon],
  ["no_answer", "stopped", PAY_TEXT.originSilent],
  ["late_start", "stopped", PAY_TEXT.lateStart],
  ["expired", "stopped", PAY_TEXT.expired],
  ["refused", "stopped", PAY_TEXT.refused],
  ["cancelled", "stopped", PAY_TEXT.cancelled],
  ["mismatch", "stopped", PAY_TEXT.mismatch],
  ["order_changed", "stopped", PAY_TEXT.orderChanged],
  ["saves_card", "stopped", PAY_TEXT.keepsCard],
  ["frame_reloaded", "stopped", PAY_TEXT.frameLoaded],
  ["total_changed", "stopped", PAY_TEXT.totalChanged],
  ["no_pay_button", "stopped", PAY_TEXT.noButton],
  ["guard", "stopped", PAY_TEXT.guard],
  ["locked", "stopped", PAY_TEXT.lockedBefore],
  ["window_lost", "stopped", PAY_TEXT.lostBefore],
  ["five_minutes", "stopped", PAY_TEXT.timeBefore],
  ["rules_not_held", "stopped", PAY_TEXT.rules],
  ["no_payment_step", "stopped", PAY_TEXT.noPaymentStep],
  ["check_step", "stopped", PAY_TEXT.check],
  ["card_fields_outside", "stopped", PAY_TEXT.fields],
  ["protections", "stopped", PAY_TEXT.protections],
  ["keep_failed", "stopped", PAY_TEXT.keepFailed],
];
const PAID_HEAD = /^Paid: \S+ \S+ to \S+, order (.+)$/s;
const HOSTED = /^This checkout's payment page is on a payment provider's own site, and the agent browser cannot tie it to \S+\. The operator buys it by hand\.$/;

/** The code and value of a result's end for `pay_done`. A text with no row (an end that C11's list of codes does not name) gets the code of its state: `unknown`, `declined`, or the lost window's code for `stopped`. */
export function payDoneOf(state: PayState, text: string): PayDone {
  if (state === "paid") {
    if (text.startsWith("Paid, but the merchant's confirmation shows ")) return { code: "paid_other_amount", value: cut(text.slice("Paid, but the merchant's confirmation shows ".length)) };
    if (/^Paid: \S+ \S+ to \S+, order number not found$/.test(text)) return { code: "paid_no_number", value: null };
    const m = PAID_HEAD.exec(text);
    return m ? { code: "paid", value: cut(m[1]) } : { code: "paid_no_number", value: null };
  }
  if (state === "stopped" && HOSTED.test(text)) return { code: "hosted_page", value: null };
  const hit = FIXED.find(([, s, t]) => s === state && t === text);
  if (hit) return { code: hit[0], value: null };
  return { code: state === "unknown" || state === "declined" ? state : "window_lost", value: null };
}

/** The state and the text of a `pay_done` code (C11's row), or null for a code that this side does not know. `req` fills `<amount>`, `<currency>` and `<origin>`. */
export function payDoneText(code: string, value: string | null, req: { amount: string; currency: string; origin: string }): { state: PayState; text: string } | null {
  switch (code) {
    case "paid": return { state: "paid", text: PAY_TEXT.paid(req.amount, req.currency, req.origin, value ?? "") };
    case "paid_no_number": return { state: "paid", text: PAY_TEXT.paidNoNumber(req.amount, req.currency, req.origin) };
    case "paid_other_amount": return { state: "paid", text: PAY_TEXT.paidOther(value ?? "") };
    case "hosted_page": return { state: "stopped", text: PAY_TEXT.hostedPage(req.origin) };
  }
  const hit = FIXED.find(([c]) => c === code);
  return hit ? { state: hit[1], text: hit[2] } : null;
}

/**
 * The text of C11's row for the origin's answer to `pay_ask` (C11, the origin's refusals): a reason of C12's `pay_refused`,
 * or the carrier's `too_old` or `refused`. A reason that this side does not know (a newer origin's) is a refusal of the origin.
 */
export function askRefusalText(reason: string, card: string): string {
  switch (reason) {
    case "unsupported": return PAY_TEXT.noTravelPay;
    case "too_old": return PAY_TEXT.originTooOld;
    case "travel_unknown": case "travel_ended": case "lease": return PAY_TEXT.travelLeft;
    case "no_pay_key": return PAY_TEXT.travelRestarted;
    case "session_gone": return PAY_TEXT.sessionGone;
    case "locked": return PAY_TEXT.locked;
    case "no_card": return PAY_TEXT.noCard(card);
    case "card_unopened": return PAY_TEXT.cardCannotOpen;
    case "busy": return PAY_TEXT.travelBusy;
    default: return PAY_TEXT.originRefused;
  }
}
