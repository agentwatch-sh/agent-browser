// C12, the starts that a gate holds (the Mac profiles design, 5.6): `config`'s key `starts_held` as data, and C11's 503
// of `starts_held`.

export const STARTS_HELD_FEATURE = "starts_held";

export type StartsHeld = { gate: "quiet" | "battery"; until_ms: number | null };

export type HeldAnswer = { text: string; retryAfter: number };

/** C11: the Retry-After of a quiet window with no end and of the battery gate. */
export const STARTS_HELD_RETRY_S = 60;

export const STARTS_HELD_TEXT = {
  quietUntil: (hhmm: string) => `The agent browser starts no browser in a quiet window; try again after ${hhmm} UTC.`,
  quiet: "The agent browser starts no browser in a quiet window; try again later.",
  battery: "The agent browser starts no browser while this box runs on its battery at 25% or less; try again when it runs on power.",
} as const;

function formOf(v: unknown): StartsHeld | null | undefined {
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if ((o.gate !== "quiet" && o.gate !== "battery") || !Object.hasOwn(o, "until_ms")) return undefined;
  const u = o.until_ms;
  if (u !== null && !(typeof u === "number" && Number.isSafeInteger(u) && u >= 0)) return undefined;
  return { gate: o.gate, until_ms: u as number | null };
}

/** C12, the log: the line of a value of another form holds no value. */
export function startsHeldAfter(held: StartsHeld | null, cfg: Record<string, unknown>, log: (line: string) => void): StartsHeld | null {
  if (!Object.hasOwn(cfg, "starts_held")) return null;
  const next = formOf(cfg.starts_held);
  if (next !== undefined) return next;
  log(`config's starts_held is neither null nor {"gate","until_ms"} of C12; ${held === null ? "no gate holds the starts" : "the last hold stays"}`);
  return held === null ? null : { ...held };
}

/** At the next whole minute: the text never names a time before the end. */
function hhmm(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minutes / 60) % 24)}:${two(minutes % 60)}`;
}

export function heldAnswer(h: StartsHeld, now: number): HeldAnswer {
  if (h.gate === "battery") return { text: STARTS_HELD_TEXT.battery, retryAfter: STARTS_HELD_RETRY_S };
  if (h.until_ms === null) return { text: STARTS_HELD_TEXT.quiet, retryAfter: STARTS_HELD_RETRY_S };
  return { text: STARTS_HELD_TEXT.quietUntil(hhmm(h.until_ms)), retryAfter: Math.max(1, Math.ceil((h.until_ms - now) / 1000)) };
}
