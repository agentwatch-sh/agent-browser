// The payment kinds on the travel's carrier (C12, the travel: "The payment kinds"): their names, bodies and the shape of
// each field. No import of control.ts or of the store, which import this file's users.

import { SCOPE } from "../../relay/scopes.ts";

/** The feature name of the card payment through the travel (C12, the hello). */
export const TRAVEL_PAY_FEATURE = "travel_pay";
export const PAY_KINDS = ["pay_ask", "pay_card", "pay_done"] as const;
export type PayKind = (typeof PAY_KINDS)[number];
export const isPayKind = (k: unknown): k is PayKind => (PAY_KINDS as readonly unknown[]).includes(k);

/** C12's body of each payment kind (the fields of the line beside `box` and `kind`). */
export const PAY_BODY: Readonly<Record<PayKind, readonly string[]>> = {
  pay_ask: ["travel", "request", "scope", "origin", "card", "amount", "currency", "description", "order"],
  pay_card: ["travel", "request", "sealed"],
  pay_done: ["travel", "request", "state", "code", "value", "at", "alert"],
};
/** C12: a `pay_refused`'s `reason`, as the origin gives it (a newer origin's other reason is a refusal of the origin). */
export const PAY_REFUSED = "pay_refused";
export const PAY_REASONS = ["lease", "no_pay_key", "session_gone", "locked", "no_card", "card_unopened", "busy"] as const;

/** The key `amount` (C11): a decimal string above 0 with at most nine digits before the point and two decimals (the allow list's pattern). */
export const AMOUNT = /^(?!0+(?:\.0{1,2})?$)(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})?$/;
export const CURRENCY = /^[A-Z]{3}$/;
export const SEALED_CHARS = 4096;
const STATES: readonly string[] = ["paid", "declined", "unknown", "stopped"];
const DESCRIPTION_CHARS = 500, VALUE_CHARS = 64, LINES = 50, LINE_CHARS = 200, NAME_CHARS = 100, EMAIL_CHARS = 200;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const loopback = (h: string) => h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1";
const str = (v: unknown, max: number): v is string => typeof v === "string" && [...v].length <= max;

/** `origin` (C12, the rules of record): a URL origin as the WHATWG URL parser gives it, https:, or http: with a loopback host. */
export function payOriginFits(o: unknown): boolean {
  if (typeof o !== "string" || !URL.canParse(o)) return false;
  const u = new URL(o);
  return u.origin === o && (u.protocol === "https:" || (u.protocol === "http:" && loopback(u.hostname)));
}

/** The order of `pay_ask` and of `pay_request` (C12): `lines`, `total`, `currency` and, when the page shows one, `delivery`. */
export function orderShapeFits(v: unknown): boolean {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (!keys.every((k) => ["lines", "total", "currency", "delivery"].includes(k)) || !["lines", "total", "currency"].every((k) => keys.includes(k))) return false;
  if (!Array.isArray(o.lines) || o.lines.length > LINES || !o.lines.every((l) => str(l, LINE_CHARS))) return false;
  if (typeof o.total !== "string" || !AMOUNT.test(o.total) || typeof o.currency !== "string" || !CURRENCY.test(o.currency)) return false;
  if (keys.includes("delivery")) {
    const d = o.delivery;
    if (d === null || typeof d !== "object" || Array.isArray(d)) return false;
    const dk = Object.keys(d);
    if (dk.length === 0 || !dk.every((k) => k === "name" || k === "email")) return false;
    const x = d as Record<string, unknown>;
    if ((dk.includes("name") && !str(x.name, NAME_CHARS)) || (dk.includes("email") && !str(x.email, EMAIL_CHARS))) return false;
  }
  return true;
}

/** `sealed`: canonical base64 of a sealed card, at most 4096 characters. */
export function sealedFits(v: unknown): boolean {
  if (typeof v !== "string" || v.length === 0 || v.length > SEALED_CHARS || v.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return false;
  return Buffer.from(v, "base64").toString("base64") === v;
}

/** The fields of the payment kinds besides `travel` (travelFieldFits): false when the field breaks its rule. */
export function payFieldFits(f: string, v: unknown): boolean {
  switch (f) {
    case "request": return typeof v === "string" && /^[0-9a-f]{16}$/.test(v);
    case "scope": case "card": return typeof v === "string" && SCOPE.test(v);
    case "origin": return payOriginFits(v);
    case "amount": return typeof v === "string" && AMOUNT.test(v);
    case "currency": return typeof v === "string" && CURRENCY.test(v);
    case "description": return str(v, DESCRIPTION_CHARS);
    case "order": return orderShapeFits(v);
    case "sealed": return sealedFits(v);
    case "state": return typeof v === "string" && STATES.includes(v);
    case "code": return typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v);
    case "value": return v === null || str(v, VALUE_CHARS);
    case "at": return typeof v === "string" && ISO_UTC.test(v) && Number.isFinite(Date.parse(v));
    case "alert": return typeof v === "boolean";
    default: return false;
  }
}
