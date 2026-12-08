// C12, the starts that a gate holds (the Mac profiles design, 5.6): the key starts_held of config as data, and C11's 503
// of starts_held, by src/service/starts-held.ts alone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { heldAnswer, STARTS_HELD_FEATURE, startsHeldAfter, type StartsHeld } from "../src/service/starts-held.ts";

const UNTIL = Date.UTC(2026, 11, 8, 11, 0, 0);
const QUIET: StartsHeld = { gate: "quiet", until_ms: UNTIL };
const BATTERY: StartsHeld = { gate: "battery", until_ms: null };
const after = (held: StartsHeld | null, cfg: Record<string, unknown>) => {
  const logs: string[] = [];
  return { held: startsHeldAfter(held, cfg, (l) => logs.push(l)), logs };
};

test("the feature's name is starts_held", () => {
  assert.equal(STARTS_HELD_FEATURE, "starts_held");
});

test("each form: null and no key hold nothing; quiet with until_ms and battery with null hold, each as a copy; no form logs", () => {
  assert.deepEqual(after(QUIET, { starts_held: null }), { held: null, logs: [] }, "null");
  assert.deepEqual(after(QUIET, { enabled: true }), { held: null, logs: [] }, "no key");
  assert.deepEqual(after(null, { starts_held: { ...QUIET } }), { held: QUIET, logs: [] }, "quiet with until_ms");
  assert.deepEqual(after(QUIET, { starts_held: { gate: "battery", until_ms: null } }), { held: BATTERY, logs: [] }, "battery with null");
  assert.deepEqual(after(null, { starts_held: { gate: "quiet", until_ms: null } }), { held: { gate: "quiet", until_ms: null }, logs: [] }, "quiet with null");
  assert.deepEqual(after(null, { starts_held: { gate: "battery", until_ms: UNTIL } }), { held: { gate: "battery", until_ms: UNTIL }, logs: [] }, "battery with an end");
  assert.deepEqual(after(null, { starts_held: { gate: "quiet", until_ms: 0 } }).held, { gate: "quiet", until_ms: 0 }, "0 is a whole number");
  const value = { gate: "quiet", until_ms: UNTIL, more: 1 };
  const kept = after(null, { starts_held: value }).held;
  assert.deepEqual(kept, QUIET, "a field that it does not know is left out (C12: fields are only added)");
  value.until_ms = 1;
  assert.equal(kept!.until_ms, UNTIL, "a copy of the config's value");
});

test("a bad value (another gate, a fraction, a string, a negative until_ms, a missing until_ms, an array, a number, a string until_ms) keeps the last hold and logs one line with no value", () => {
  const bad: unknown[] = [
    { gate: "sleep", until_ms: UNTIL }, { gate: "quiet", until_ms: 1.5 }, "quiet", { gate: "battery", until_ms: -1 },
    { gate: "quiet" }, [], 7, { gate: "quiet", until_ms: String(UNTIL) }, { gate: "Quiet", until_ms: null },
    { gate: "quiet", until_ms: Number.MAX_SAFE_INTEGER + 2 }, { gate: "quiet", until_ms: Infinity }, true,
  ];
  for (const v of bad) {
    for (const before of [QUIET, BATTERY, null]) {
      const r = after(before, { starts_held: v });
      assert.deepEqual(r.held, before, `kept: ${JSON.stringify(v)}`);
      assert.equal(r.logs.length, 1, JSON.stringify(v));
      for (const part of ["sleep", "1.5", "-1", "Quiet", String(UNTIL), "Infinity", "true", "\"quiet\"", " 7"]) assert.ok(!r.logs[0].includes(part), `no value in the line: ${r.logs[0]}`);
    }
  }
  assert.notEqual(after(QUIET, { starts_held: 7 }).held, QUIET, "the kept hold is a copy");
});

test("each gate's text and Retry-After: the quiet window's end as HH:MM UTC and the whole seconds to it (at least 1), the quiet window with no end and the battery with 60", () => {
  assert.deepEqual(heldAnswer(QUIET, UNTIL - 30 * 60_000), { text: "The agent browser starts no browser in a quiet window; try again after 11:00 UTC.", retryAfter: 1800 });
  assert.equal(heldAnswer(QUIET, UNTIL - 1500).retryAfter, 2, "whole seconds, rounded up");
  assert.equal(heldAnswer(QUIET, UNTIL - 1).retryAfter, 1);
  assert.equal(heldAnswer(QUIET, UNTIL).retryAfter, 1, "at least 1");
  assert.equal(heldAnswer(QUIET, UNTIL + 3_600_000).retryAfter, 1, "at least 1 after the end");
  assert.equal(heldAnswer({ gate: "quiet", until_ms: Date.UTC(2026, 11, 8, 21, 30, 0) }, UNTIL).text, "The agent browser starts no browser in a quiet window; try again after 21:30 UTC.");
  assert.equal(heldAnswer({ gate: "quiet", until_ms: Date.UTC(2026, 11, 8, 10, 59, 30) }, UNTIL - 3_600_000).text, "The agent browser starts no browser in a quiet window; try again after 11:00 UTC.", "an end inside a minute: the next whole minute, never early");
  assert.equal(heldAnswer({ gate: "quiet", until_ms: Date.UTC(2026, 11, 8, 23, 59, 30) }, UNTIL).text, "The agent browser starts no browser in a quiet window; try again after 00:00 UTC.");
  assert.equal(heldAnswer({ gate: "quiet", until_ms: Date.UTC(2026, 11, 9, 9, 5, 0) }, UNTIL).text, "The agent browser starts no browser in a quiet window; try again after 09:05 UTC.");
  assert.equal(heldAnswer({ gate: "quiet", until_ms: Number.MAX_SAFE_INTEGER }, UNTIL).text.endsWith(" UTC."), true, "no throw at the largest end");
  assert.deepEqual(heldAnswer({ gate: "quiet", until_ms: null }, UNTIL), { text: "The agent browser starts no browser in a quiet window; try again later.", retryAfter: 60 });
  const battery = { text: "The agent browser starts no browser while this box runs on its battery at 25% or less; try again when it runs on power.", retryAfter: 60 };
  assert.deepEqual(heldAnswer(BATTERY, UNTIL), battery);
  assert.deepEqual(heldAnswer({ gate: "battery", until_ms: UNTIL }, UNTIL - 30 * 60_000), battery, "the battery's end changes nothing");
});
