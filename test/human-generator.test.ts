// The generator of a person's pointer input (board ab-t30.3; the input design,
// docs/superpowers/specs/2026-11-10-vanilla-playwright-human-input-design.md, sections 10.1, 10.4, 11.1 and 13.1): the
// random source, the person, the path, the press, the wheel, the CDP player and the X player, each with a seed and a
// fake clock. Each rule of section 10.1 has a test here; the pull request's mutation table names them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CdpPlayer, clockOffsetMs, xGridMs, type Clock } from "../src/human/cdp-player.ts";
import { buildTrajectory, drawShape, fittsMs, peakSpeed, planPath, shortFirstStep, startPoint, type Pt, type Sample } from "../src/human/path.ts";
import { drawPerson, middlePerson, paramsFor, personFor, type Person } from "../src/human/person.ts";
import { atMiddle, doubleClickGapMs, force, holdMs, movesPointer, PAUSE_MOVE_PX, pauseMs, pointFree, pressPoint, spreadPoint, type PressCase } from "../src/human/press.ts";
import { draw, normalQuantile, seededRandom, seedOf } from "../src/human/random.ts";
import { notches, notchGapMs, Wheel, wheelPlan } from "../src/human/wheel.ts";
import { playX, xScript } from "../src/human/x-player.ts";
import { STAGE_ACTION_MAX_MS } from "../src/relay/stage.ts";

const LINUX = paramsFor("linux"), MAC = paramsFor("darwin");
const MID = middlePerson(LINUX);
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quantile = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
/** A path's plan with the middle person (or `person`), from a seed. */
const plan = (from: Pt, to: Pt, width = 24, seed = 1, person: Person = MID) => planPath(from, to, width, person, seededRandom(seed));
/** Random pairs of points in a 1280 x 900 viewport at least `min` px (and at most `max` px) apart. */
function pairs(n: number, seed: number, min = 40, max = 1500): [Pt, Pt][] {
  const r = seededRandom(seed), out: [Pt, Pt][] = [];
  while (out.length < n) {
    const a = { x: 2 + Math.floor(r() * 1276), y: 2 + Math.floor(r() * 896) }, b = { x: 2 + Math.floor(r() * 1276), y: 2 + Math.floor(r() * 896) };
    if (dist(a, b) >= min && dist(a, b) <= max) out.push([a, b]);
  }
  return out;
}

/**
 * Moves of the kind of part B's task 2 (the recorder's 900 x 400 stage, targets of 16 to 64 px; the research's section
 * 8.3, point 4), each with its own person: the harness's straightness (chord / length) and peak speed (px/ms) of the
 * start and the samples.
 */
function task2Moves(n: number, seed: number): { straightness: number[]; peak: number[] } {
  const r = seededRandom(seed), straightness: number[] = [], peak: number[] = [];
  while (straightness.length < n) {
    const w = [16, 24, 32, 48, 64][straightness.length % 5];
    const a = { x: 10 + r() * 870, y: 50 + r() * 340 }, b = { x: 10 + w / 2 + r() * (870 - w), y: 50 + w / 2 + r() * (340 - w) };
    if (dist(a, b) < 40) continue;
    const start = { x: Math.round(a.x), y: Math.round(a.y) }, p = planPath(a, b, w, drawPerson(LINUX, seededRandom(seed + straightness.length)), r);
    const pts = [start, ...p.samples];
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += dist(pts[i], pts[i - 1]);
    straightness.push(dist(pts[0], pts[pts.length - 1]) / len);
    peak.push(peakSpeed(start, p.samples));
  }
  return { straightness, peak };
}

// ================================================================ the random source and the person

test("random: a seeded source repeats its numbers; seedOf gives one seed for one scope's name and seed", () => {
  const a = seededRandom(7), b = seededRandom(7), c = seededRandom(8);
  const xs = Array.from({ length: 5 }, a), ys = Array.from({ length: 5 }, b);
  assert.deepEqual(xs, ys);
  assert.notDeepEqual(xs, Array.from({ length: 5 }, c));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.equal(seedOf("person", "s-a", 1), seedOf("person", "s-a", 1));
  assert.notEqual(seedOf("person", "s-a", 1), seedOf("person", "s-b", 1));
  assert.notEqual(seedOf("person", "s-a", 1), seedOf("person", "s-a", 2));
  assert.notEqual(seedOf("ab", "c"), seedOf("a", "bc"), "the parts are apart");
});

test("random: each draw stays inside its bounds; a lognormal's median and sigma; a caller's range far from the median", () => {
  const r = seededRandom(3), d = { lognormal: [140, 0.402] as [number, number], min: 80, max: 400 };
  const v = Array.from({ length: 4000 }, () => draw(r, d));
  assert.ok(v.every((x) => x >= 80 && x <= 400));
  assert.ok(Math.abs(median(v) - 140) < 6, `median ${median(v)}`);
  const logs = v.filter((x) => x > 100 && x < 200).map((x) => Math.log(x / 140));
  assert.ok(logs.length > 2000);
  const n = Array.from({ length: 4000 }, () => draw(r, { normal: [10, 2] }));
  assert.ok(Math.abs(median(n) - 10) < 0.15 && Math.abs(quantile(n, 0.8413) - 12) < 0.25, `normal: ${median(n)}, ${quantile(n, 0.8413)}`);
  const short = Array.from({ length: 200 }, () => draw(r, d, [6, 9]));
  assert.ok(short.every((x) => x >= 6 && x <= 9) && Math.max(...short) - Math.min(...short) > 1, "a test's short range: inside it, and spread over it");
  assert.equal(draw(r, d, [150, 150]), 150);
  const u = Array.from({ length: 500 }, () => draw(r, { uniform: [35, 90] }));
  assert.ok(u.every((x) => x >= 35 && x <= 90) && Math.min(...u) < 40 && Math.max(...u) > 85);
  assert.ok(Math.abs(normalQuantile(0.975) - 1.95996) < 1e-4 && Math.abs(normalQuantile(0.001) + 3.0902) < 1e-3);
});

test("person: one person for each scope: the same scope and seed give the same person, another scope or seed another; each value inside the population's bounds", () => {
  const a = personFor("s-a", 41, LINUX);
  assert.deepEqual(personFor("s-a", 41, LINUX), a);
  assert.notDeepEqual(personFor("s-b", 41, LINUX), a);
  assert.notDeepEqual(personFor("s-a", 42, LINUX), a);
  const people = Array.from({ length: 300 }, (_, i) => personFor(`scope-${i}`, 1, LINUX));
  const pop = LINUX.population;
  for (const p of people) {
    assert.ok(p.speed >= (pop.speed as any).min && p.speed <= (pop.speed as any).max);
    assert.ok(p.pause >= (pop.pause as any).min && p.pause <= (pop.pause as any).max);
    assert.ok(p.tremorPx >= 0.3 && p.tremorPx <= 1.2 && p.tremorHz >= 8 && p.tremorHz <= 12);
    assert.ok(p.overshootShare >= 0.2 && p.overshootShare <= 0.4);
  }
  assert.ok(new Set(people.map((p) => p.speed.toFixed(6))).size > 290, "the people differ");
  assert.ok(Math.abs(median(people.map((p) => p.speed)) - 1) < 0.03, "the population's centre");
});

test("person: the parameter files hold the values of design 10.1 as part B fitted them (board ab-t30.13; Linux; the Mac the same values of the hand, with fractional timestamps)", () => {
  assert.deepEqual([LINUX.device.rateMs, LINUX.device.latencyMs, LINUX.device.wholePx, LINUX.device.wholeMsTimestamps, LINUX.device.maxPxPerMs, LINUX.device.movesInFlight],
    [8, [3, 5], true, true, 8, 8]);
  assert.deepEqual([LINUX.path.fitts.aMs, LINUX.path.fitts.bMs, LINUX.path.fitts.minMs, LINUX.path.fitts.maxMs], [250, 110, 300, 1000]);
  assert.deepEqual(LINUX.path.fitts.spread, { lognormal: [1, 0.2], min: 0.6, max: 1.6 });
  assert.deepEqual([LINUX.path.arc.deviation, LINUX.path.overshoot.minPx, LINUX.path.overshoot.share, LINUX.path.overshoot.past, LINUX.path.overshoot.maxMs],
    [{ uniform: [0.02, 0.16] }, 500, 0.3, { uniform: [0.02, 0.08] }, 1500]);
  assert.deepEqual([LINUX.path.corrections.counts, LINUX.path.corrections.lastShare, LINUX.path.corrections.errorShare, LINUX.path.jitter.px, LINUX.path.jitter.hz, LINUX.path.start.middle],
    [[0.05, 0.45, 0.5], 0.82, { uniform: [0.07, 0.15] }, { uniform: [0.3, 1.2] }, { uniform: [8, 12] }, [0.3, 0.7]]);
  // Part B (the research's section 8.3, point 6): the pause from the last 1 px move, a lognormal of median 49.5 ms and
  // sigma 0.31 (p10 35.3, p90 78.2), from 25 to 190 ms; the press, a lognormal of median 87.6 ms and sigma 0.20.
  assert.deepEqual([LINUX.press.pauseMs, LINUX.press.holdMs, LINUX.press.force, LINUX.press.doubleGapMs, LINUX.press.spread],
    [{ lognormal: [49.5, 0.31], min: 25, max: 190 }, { lognormal: [87.6, 0.2], min: 60, max: 180 }, 0.5, { uniform: [90, 150] }, { sdShare: 0.125, maxShare: 0.25 }]);
  assert.ok(Math.abs(Math.log(78.2 / 35.3) / (2 * normalQuantile(0.9)) - 0.31) < 0.005, "the pause's sigma from part B's p10 and p90");
  assert.deepEqual([LINUX.wheel.notchPx, LINUX.wheel.gapMs], [120, { uniform: [35, 90] }]);
  assert.equal(MAC.device.wholeMsTimestamps, false);
  // Board ab-t30.32 (step B; the Mac probe): the Mac keeps whole px (B1 does not pass) and Linux's notches (B3); only the
  // Mac's sources of those two values name the probe.
  const { "device.wholePx": macWholePx, wheel: macWheel, ...macSources } = MAC.sources as Record<string, string>;
  assert.deepEqual({ ...MAC, platform: "linux", device: { ...MAC.device, wholeMsTimestamps: true }, note: LINUX.note, sources: { ...macSources, wheel: LINUX.sources.wheel } }, LINUX,
    "the Mac's file is Linux's, but for its timestamps and the sources of step B (board ab-t30.32)");
  assert.equal(MAC.device.wholePx, true, "the Mac keeps whole px (board ab-t30.32, step B1)");
  assert.ok(macWholePx.includes("ab-t30.32") && macWholePx.includes("0 of 59 pointermove") && macWholePx.includes("whole-px path"), "the Mac's whole px names the probe");
  assert.ok(macWheel.startsWith(LINUX.sources.wheel) && macWheel.includes("ab-t30.32") && macWheel.includes("wheelDeltaY -120"), "the Mac's wheel names the probe");
  for (const k of ["path", "press", "keys", "population"] as const) assert.deepEqual(MAC[k], LINUX[k], `the values of the hand are the same on both platforms (C11): ${k}`);
  for (const p of [LINUX, MAC]) for (const k of ["device.rateMs", "path.fitts", "path.arc", "path.corrections", "path.overshoot", "path.jitter", "press.pauseMs", "press.holdMs", "press.spread", "wheel"])
    assert.ok(typeof (p as any).sources[k] === "string" && (p as any).sources[k].length > 10, `${p.platform}: the source of ${k}`);
  // The fitted values name part B as their source (the research's section 8.3).
  for (const p of [LINUX, MAC]) for (const k of ["device.maxPxPerMs", "path.arc", "path.corrections", "press.pauseMs", "press.holdMs"])
    assert.match((p as any).sources[k], /section 8\.3/, `${p.platform}: ${k} names part B`);
});

test("person: the parameter files agree with C11's input stage (test/vectors/stage.json): its constants and its pointer's first values; each plan's time is in its ranges", () => {
  const V = JSON.parse(readFileSync(new URL("./vectors/stage.json", import.meta.url), "utf8")), c = V.constants, f = V.firstValues;
  for (const p of [LINUX, MAC]) {
    assert.deepEqual([p.device.rateMs, p.device.latencyMs, p.device.movesInFlight, p.wheel.notchPx], [c.STAGE_MOVE_MS, c.STAGE_LATENCY_MS, c.STAGE_MOVES_IN_FLIGHT, c.STAGE_NOTCH_PX]);
    assert.deepEqual([[p.path.fitts.minMs, p.path.fitts.maxMs], p.path.overshoot.maxMs, p.path.overshoot.minPx, p.device.maxPxPerMs], [f.pathMs, f.longPathMs[1], f.longPathPx, f.maxSpeedPxPerMs]);
    const pause = p.press.pauseMs as { min: number; max: number }, hold = p.press.holdMs as { min: number; max: number };
    assert.deepEqual([[pause.min, pause.max], [hold.min, hold.max], (p.press.doubleGapMs as { uniform: number[] }).uniform, (p.wheel.gapMs as { uniform: number[] }).uniform, p.press.spread.sdShare, p.press.spread.maxShare],
      [f.pauseMs, f.holdMs, f.dblGapMs, f.notchGapMs, f.spreadSd, f.spreadMax]);
  }
  // Only an overshoot gets up to 1500 ms (C11): every other path of a viewport keeps 300 to 1000 ms, as each move of up to
  // 1500 px can keep both rules at 8 px/ms (review-217 B1: the stretch takes its time from the approach).
  for (const [i, [a, b]] of pairs(300, 15, 3, 1500).entries()) {
    const p = plan(a, b, i % 3 ? 24 : 80, i);
    const [lo, hi] = p.trajectory.shape.overshoot ? f.longPathMs : f.pathMs;
    assert.ok(p.ms >= lo && p.ms <= hi + 1e-9, `${p.ms} ms for ${dist(a, b).toFixed(0)} px`);
  }
});

test("path rule the time (review-217 B1): a move of 1000 px whose Fitts's time is 1000 ms keeps 1000 ms: the stretch of its fast main sub-movement takes its time from the approach", () => {
  // The reviewer's case: 100,300 to 1100,300, a width of 24 px, the middle person; each seed whose shape has Fitts's time of
  // 1000 ms, no overshoot and a correction. On 4ae0651 the main sub-movement (180 ms for about 960 px) was stretched on
  // top of the approach's 820 ms, so such a path took about 1050 ms.
  const a = { x: 100, y: 300 }, b = { x: 1100, y: 300 };
  let cases = 0;
  for (let s = 0; s < 600; s++) {
    const shape = drawShape(a, b, 24, MID, seededRandom(s));
    if (shape.fittsMs !== 1000 || shape.overshoot || !shape.ends.length) continue;
    cases++;
    const p = planPath(a, b, 24, MID, seededRandom(s));
    assert.ok(p.ms <= 1000 + 1e-9, `seed ${s}: ${p.ms.toFixed(1)} ms`);
    assert.ok(peakSpeed(a, p.samples) <= LINUX.device.maxPxPerMs + 1e-9, `seed ${s}: ${peakSpeed(a, p.samples)} px/ms`);
    assert.ok(p.trajectory.subs[0].ms > (1 - LINUX.path.corrections.lastShare) * 1000 + 1, `seed ${s}: the main sub-movement was stretched`);
  }
  assert.ok(cases > 30, `${cases} cases`);
});

// ================================================================ the path (design 10.1)

test("path rule the start: a path starts at its start point, never at a fixed point; a page with no last point starts in the viewport's middle 30% to 70%", () => {
  const firsts = new Set<string>();
  for (const [a, b] of pairs(50, 4)) {
    const p = plan(a, b, 24, a.x);
    assert.ok(dist(p.samples[0], a) <= LINUX.device.maxPxPerMs * 8 + 2, `the first sample is one step from the start: ${JSON.stringify([a, p.samples[0]])}`);
    firsts.add(`${p.samples[0].x},${p.samples[0].y}`);
  }
  assert.ok(firsts.size >= 45, "no fixed start");
  const r = seededRandom(5), starts = Array.from({ length: 400 }, () => startPoint(1280, 900, r));
  assert.ok(starts.every((s) => s.x >= 0.3 * 1280 && s.x <= 0.7 * 1280 && s.y >= 0.3 * 900 && s.y <= 0.7 * 900));
  assert.ok(Math.min(...starts.map((s) => s.x)) < 0.32 * 1280 && Math.max(...starts.map((s) => s.x)) > 0.68 * 1280, "over the whole middle part");
  assert.ok(new Set(starts.map((s) => `${Math.round(s.x)},${Math.round(s.y)}`)).size > 390);
});

test("path rule the time: Fitts's law a + b log2(1 + D / W) times a lognormal spread (sigma 0.2), from 300 to 1000 ms", () => {
  const ratios: number[] = [];
  for (const [a, b] of pairs(600, 6, 95, 228)) {
    const w = 24, s = drawShape(a, b, w, MID, seededRandom(a.x * 7 + b.y));
    assert.ok(s.fittsMs >= 300 && s.fittsMs <= 1000, `${s.fittsMs} ms`);
    const f = fittsMs(dist(a, b), w, 250, 110);
    if (f > 300 / 0.6 && f < 1000 / 1.6) ratios.push(s.fittsMs / f); // not clamped
  }
  assert.ok(ratios.length > 500, `${ratios.length} unclamped`);
  const logs = ratios.map(Math.log), m = logs.reduce((x, y) => x + y, 0) / logs.length, sd = Math.sqrt(logs.reduce((x, y) => x + (y - m) ** 2, 0) / logs.length);
  assert.ok(Math.abs(m) < 0.04, `the log's mean ${m}`);
  assert.ok(sd > 0.15 && sd < 0.22, `the log's sd ${sd} (sigma 0.2, bounded at 0.6 and 1.6)`);
  // The bounds: a short move takes 300 ms or more, a long one to a small target 1000 ms or less (before the speed rule's stretch).
  for (let i = 0; i < 100; i++) {
    assert.ok(drawShape({ x: 0, y: 0 }, { x: 3, y: 0 }, 24, MID, seededRandom(i)).fittsMs >= 300);
    assert.ok(drawShape({ x: 0, y: 0 }, { x: 2000, y: 0 }, 4, MID, seededRandom(i)).fittsMs <= 1000);
  }
  // The person's speed scales the time.
  const slow = { ...MID, speed: 1.2 };
  assert.ok(Math.abs(drawShape({ x: 0, y: 0 }, { x: 300, y: 0 }, 24, slow, seededRandom(1)).fittsMs / drawShape({ x: 0, y: 0 }, { x: 300, y: 0 }, 24, MID, seededRandom(1)).fittsMs - 1.2) < 1e-9);
  // A plan's time: Fitts's time (no overshoot: the last sample is within one rate step of it).
  const p = plan({ x: 100, y: 100 }, { x: 400, y: 200 }, 24, 3);
  assert.ok(p.samples.at(-1)!.t <= p.ms + 8 && p.samples.at(-1)!.t > 0.5 * p.ms && p.ms >= 300 && p.ms <= 1000, `${p.ms}`);
});

test("path rule the shape: one main sub-movement with a bell speed along an arc to one side, with a deviation of 2% to 16% of the distance; about half of the moves of part B's task 2 above a straightness of 0.94", () => {
  const sides = new Set<number>();
  for (const [a, b] of pairs(200, 7, 150, 480)) {
    const t = buildTrajectory(a, b, drawShape(a, b, 200, MID, seededRandom(a.y * 13 + b.x)), MID);
    const D = dist(a, b), main = t.subs[0];
    assert.equal(main.kind, "main");
    sides.add(t.shape.side);
    // The deviation of the smooth path from the chord.
    let dev = 0;
    for (let k = 0; k <= 200; k++) {
      const p = t.smooth((main.ms * k) / 200);
      dev = Math.max(dev, Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / D);
    }
    const ends = t.shape.ends.reduce((m, e) => Math.max(m, dist(e, { x: 0, y: 0 })), 0);
    assert.ok(dev >= 0.02 * D - 1 - ends && dev <= 0.16 * D + 1 + ends, `deviation ${dev} of ${D}`);
    // A bell: the main's speed rises to one peak and falls (sampled each 4 ms, no tremor).
    const v: number[] = [];
    for (let s = 4; s <= main.ms; s += 4) v.push(dist(t.smooth(s), t.smooth(s - 4)) / 4);
    const top = v.indexOf(Math.max(...v));
    assert.ok(top > 0 && top < v.length - 1, "the peak is inside the move");
    for (let i = 1; i <= top; i++) assert.ok(v[i] >= v[i - 1] - 1e-6, `rises to the peak (${i})`);
    for (let i = top + 1; i < v.length; i++) assert.ok(v[i] <= v[i - 1] + 1e-6, `falls after it (${i})`);
  }
  assert.deepEqual([...sides].sort(), [-1, 1], "both sides");
  // Part B's task 2 (the research's section 8.3, point 4): a straightness median of 0.95, and 10 of 20 moves above 0.94;
  // the first values (2% to 10%) put 85% above it (PR #109). The generator's moves of that kind: about half.
  const { straightness } = task2Moves(1000, 70), above = straightness.filter((x) => x > 0.94).length / straightness.length;
  assert.ok(above >= 0.4 && above <= 0.62 && median(straightness) >= 0.92 && median(straightness) <= 0.96,
    `straightness: ${(above * 100).toFixed(0)}% above 0.94, median ${median(straightness).toFixed(3)}`);
});

test("path rule the approach (end corrections): the main sub-movement ends 7% to 15% of the distance short of the target (at most 1.5 widths plus 4 px), and 0 to 2 corrective sub-movements in the last 82% of the time bring it there; past 1000 ms the stretch's time comes out of the approach, down to its floor", () => {
  const counts = [0, 0, 0], C = LINUX.path.corrections;
  for (const [a, b] of pairs(500, 8, 60, 480)) {
    const t = buildTrajectory(a, b, drawShape(a, b, 24, MID, seededRandom(a.x * 31 + b.y)), MID), D = dist(a, b);
    const corr = t.subs.filter((s) => s.kind === "correction");
    assert.ok(corr.length <= 2);
    counts[corr.length]++;
    for (const c of corr) {
      assert.ok(c.start >= (1 - C.lastShare) * t.ms - 1e-6 && c.start + c.ms <= t.ms + 1e-6, `in the last 82%: ${c.start}..${c.start + c.ms} of ${t.ms}`);
    }
    if (corr.length) {
      // The main's end: short of the target along the move by 7% to 15% of the distance, capped at 1.5 widths plus 4 px,
      // and to one side by at most that much.
      const e0 = t.shape.ends[0], ux = (b.x - a.x) / D, uy = (b.y - a.y) / D, short = -(e0.x * ux + e0.y * uy), cap = 1.5 * 24 + 4;
      assert.ok(short >= Math.min(0.07 * D, cap) - 1e-6 && short <= Math.min(0.15 * D, cap) + 1e-6, `short by ${short.toFixed(1)} of ${D.toFixed(0)} px`);
      assert.ok(Math.hypot(e0.x, e0.y) <= Math.min(0.15 * D, cap) * Math.SQRT2 + 1e-6, "a small correction");
      assert.ok(Math.abs(t.subs[0].ms - (1 - C.lastShare) * t.shape.fittsMs) < 1e-6, "the main sub-movement: the first 18% of Fitts's time");
      // The speed rule's stretch lengthens the main sub-movement; past 1000 ms the approach gives that time back, down to its
      // floor (review-217 B1): 40% of its own time, and at least 0.5 ms for each px of the main's end error.
      const approach = (x: typeof t) => { const c = x.subs.filter((y) => y.kind === "correction"); return c.at(-1)!.start + c.at(-1)!.ms - c[0].start; };
      const floor = Math.min(approach(t), Math.max(C.approachMinShare * approach(t), C.approachMsPerPx * Math.hypot(e0.x, e0.y)));
      for (const k of [1.5, 2, 4, 8]) {
        const s2 = buildTrajectory(a, b, t.shape, MID, k);
        assert.ok(Math.abs(s2.subs[0].ms - k * t.subs[0].ms) < 1e-6);
        const want = Math.max(floor, Math.min(approach(t), LINUX.path.fitts.maxMs - k * t.subs[0].ms));
        assert.ok(Math.abs(approach(s2) - want) < 1e-6 && Math.abs(s2.ms - (s2.subs[0].ms + want)) < 1e-6, `stretch ${k}: the approach ${approach(s2)} ms, not ${want}`);
      }
    }
    assert.deepEqual(t.at(t.ms + 1), b, "the path ends on the target");
  }
  // The shares of the parameter file: 5%, 45%, 50%.
  assert.ok(counts.every((c, i) => Math.abs(c / 500 - C.counts[i]) < 0.07), `counts ${counts}`);
});

test("path rule the overshoot: only past 500 px, in about 30% of moves, 2% to 8% past the target, then the way back; a path of at most 1500 ms", () => {
  let over = 0, n = 0;
  for (const [a, b] of pairs(600, 9, 40, 1500)) {
    const D = dist(a, b), t = buildTrajectory(a, b, drawShape(a, b, 24, MID, seededRandom(a.x * 17 + b.x)), MID);
    if (D <= 500) { assert.equal(t.shape.overshoot, false, `${D} px: no overshoot`); continue; }
    n++;
    if (!t.shape.overshoot) continue;
    over++;
    // How far past the target along the move's direction the smooth path goes.
    let past = 0;
    for (let k = 0; k <= 400; k++) {
      const p = t.smooth((t.ms * k) / 400);
      past = Math.max(past, ((p.x - b.x) * (b.x - a.x) + (p.y - b.y) * (b.y - a.y)) / D);
    }
    assert.ok(past >= 0.02 * D - 1 && past <= 0.08 * D + 1, `past ${past} of ${D}`);
    assert.deepEqual(t.subs.map((s) => s.kind), ["main", "back"]);
    assert.ok(t.ms <= 1500 + 1e-6, `${t.ms} ms`);
    assert.deepEqual(t.at(t.ms), b);
  }
  assert.ok(n > 150 && Math.abs(over / n - 0.3) < 0.07, `${over} of ${n} moves over 500 px`);
});

test("path rule the jitter: a tremor of 0.3 to 1.2 px across the path at 8 to 12 Hz, faded out at both ends", () => {
  for (const [i, [a, b]] of pairs(40, 10, 300, 700).entries()) {
    const person = personFor(`j${i}`, 3, LINUX), shape = drawShape(a, b, 24, person, seededRandom(i)), t = buildTrajectory(a, b, shape, person);
    // The shape's own values (review-109 B1): the two waves together 0.3 to 1.2 px, each wave at 8 to 12 Hz.
    const total = shape.waves.reduce((s, w) => s + w.px, 0);
    assert.ok(total >= 0.3 - 1e-9 && total <= 1.2 + 1e-9, `the tremor's size ${total}`);
    for (const w of shape.waves) assert.ok(w.hz >= 8 && w.hz <= 12, `a wave at ${w.hz} Hz`);
    const D = dist(a, b), ux = (b.x - a.x) / D, uy = (b.y - a.y) / D;
    const off: number[] = [];
    for (const s of [...Array.from({ length: Math.floor(t.ms) + 1 }, (_, k) => k), t.ms]) {
      const p = t.at(s), q = t.smooth(s), dx = p.x - q.x, dy = p.y - q.y;
      assert.ok(Math.abs(dx * ux + dy * uy) < 1e-9, "across the chord only");
      off.push(-dx * uy + dy * ux);
    }
    const amp = Math.max(...off.map(Math.abs));
    assert.ok(amp > 0 && amp <= 1.2 + 1e-9, `amplitude ${amp}`);
    assert.ok(Math.abs(off[0]) < 1e-9 && Math.abs(off.at(-1)!) < 1e-9, "none at the ends");
    // Its frequency: the zero crossings of the middle part (the main wave, with a smaller one on it).
    const mid = off.slice(Math.round(t.ms * 0.2), Math.round(t.ms * 0.8));
    let cross = 0;
    for (let k = 1; k < mid.length; k++) if (Math.sign(mid[k]) !== Math.sign(mid[k - 1]) && mid[k] !== 0) cross++;
    const hz = cross / 2 / (mid.length / 1000);
    assert.ok(hz >= 6 && hz <= 14, `about ${hz.toFixed(1)} Hz (the person's ${person.tremorHz.toFixed(1)} Hz and another of the band)`);
  }
});

test("path rule the speed: at most 8 px/ms between two samples, also on a long move (the plan is stretched in time); part B's peak speed", () => {
  const max = LINUX.device.maxPxPerMs;
  for (const [i, [a, b]] of [...pairs(300, 11, 40, 1500), [{ x: 2, y: 2 }, { x: 1918, y: 1078 }] as [Pt, Pt]].entries()) {
    const p = plan(a, b, i % 2 ? 24 : 120, i);
    assert.ok(peakSpeed(a, p.samples) <= max + 1e-9, `${peakSpeed(a, p.samples)} px/ms`);
  }
  const far = plan({ x: 2, y: 2 }, { x: 1918, y: 1078 }, 24, 2);
  assert.ok(far.ms <= 1000 + 1e-9 && peakSpeed({ x: 2, y: 2 }, far.samples) > 0.9 * max, `a 2200 px move keeps 1000 ms at the speed limit: ${far.ms} ms`);
  // Part B's task 2 (the research's section 8.3, point 4): a peak speed median of 3.56 px/ms, a p90 of 7.73, 11 of 20 moves
  // above the first value of 3.5 px/ms. The generator's moves of that kind (the fast main sub-movement of the approach).
  const { peak } = task2Moves(1000, 71), above = peak.filter((v) => v > 3.5).length / peak.length;
  assert.ok(median(peak) >= 3 && median(peak) <= 4.5 && above >= 0.4 && above <= 0.7 && quantile(peak, 0.9) >= 6,
    `peak speed: median ${median(peak).toFixed(2)}, p90 ${quantile(peak, 0.9).toFixed(2)}, ${(above * 100).toFixed(0)}% above 3.5 px/ms`);
});

test("path rule the long move: the speed rule wins and the time has no upper bound; an overshoot leg only while the path stays at most 1500 ms", () => {
  let long = 0, longer = 0, back = 0;
  for (let s = 1; s <= 120; s++) {
    // Moves of 2000 to 4400 px (up to a 3840 x 2160 viewport's diagonal), each with its own person.
    const r = seededRandom(9000 + s), person = drawPerson(LINUX, r), D = 2000 + 20 * s, a = { x: 2, y: 2 }, b = { x: 2 + Math.round(D * 0.87), y: 2 + Math.round(D * 0.49) };
    const p = planPath(a, b, 24, person, r);
    assert.ok(peakSpeed(a, p.samples) <= LINUX.device.maxPxPerMs + 1e-9, `${D} px: ${peakSpeed(a, p.samples)} px/ms`);
    const over = p.trajectory.subs.some((x) => x.kind === "back");
    // Up to 2800 px (more than a 1920 x 1080 viewport's diagonal of 2203 px) a path with no overshoot keeps 1000 ms; a longer
    // one keeps it while the speed limit and the approach's floor allow it (review-217 B1).
    if (!over && D <= 2800) assert.ok(p.ms <= 1000 + 1e-9, `${D} px: ${p.ms} ms`);
    if (p.ms > 1000) long++;
    if (p.ms > 1500) longer++;
    if (over) { back++; assert.ok(p.ms <= 1500 + 1e-6, `${D} px: an overshoot path of ${p.ms} ms`); }
  }
  // At 8 px/ms the speed rule wins for the longest moves: past 1000 ms (the time has no upper bound).
  assert.ok(long > 15, `${long} of 120 long moves take more than 1000 ms, ${longer} more than 1500 ms`);
  assert.ok(back > 0, "some long moves keep their overshoot");
});

test("path rule the rate: one sample each 8 ms, in whole px, no sample that does not move, the target last", () => {
  for (const [i, [a, b]] of pairs(300, 12, 3, 1500).entries()) {
    const p = plan(a, b, 24, i);
    let prev: Pt = a;
    for (const s of p.samples) {
      assert.ok(Number.isInteger(s.x) && Number.isInteger(s.y), "whole px");
      assert.ok(s.t > 0 && s.t % 8 === 0, `on the 8 ms grid: ${s.t}`);
      assert.ok(s.x !== prev.x || s.y !== prev.y, "a sample that does not move");
      prev = s;
    }
    assert.deepEqual({ x: prev.x, y: prev.y }, b, "the target last");
    for (let k = 1; k < p.samples.length; k++) assert.ok(p.samples[k].t > p.samples[k - 1].t);
    // The slow approach moves less than 1 px in some sample times, so that sample does not go: its gap is 16 ms or more.
    if (dist(a, b) > 200) assert.ok(p.samples.filter((x, k) => k > 0 && x.t - p.samples[k - 1].t === 8).length > 0.4 * p.samples.length, "many samples 8 ms apart");
  }
  assert.deepEqual(plan({ x: 5, y: 5 }, { x: 5.3, y: 4.8 }).samples, [], "a move of less than 1 px: nothing");
  const half = planPath({ x: 10.4, y: 10.6 }, { x: 300.5, y: 200.5 }, 24, MID, seededRandom(1));
  assert.deepEqual([half.samples.at(-1)!.x, half.samples.at(-1)!.y], [301, 201], "Playwright's fractional point, rounded");
});

/** The click box's frame (the recorder's #box: 300 x 65 at 480, 96) and its 24 px square at 16, 20 inside it. */
const FRAME = { x: 480, y: 96, w: 300, h: 65 }, SQUARE = { x: FRAME.x + 28, y: FRAME.y + 32 };
const inFrame = (p: Pt) => p.x >= FRAME.x && p.x < FRAME.x + FRAME.w && p.y >= FRAME.y && p.y < FRAME.y + FRAME.h;

test("path rule the approach to a small target: the speed falls in the last part; a 24 px square in a 300 x 65 frame gets an entry at its edge and part B's count of samples inside (25 to 65, a median of 41)", () => {
  // The last 10% of the way takes most of the time (the approach of path.corrections, board ab-t30.13), and with no
  // corrections the main sub-movement's own end is slower for a small target than for a large one (its time warp).
  const tail = (w: number, main: boolean) => {
    const shares: number[] = [];
    for (const [a, b] of pairs(150, 13, 200, 480)) {
      const s = drawShape(a, b, w, { ...MID, overshootShare: 0 }, seededRandom(a.x + b.y));
      const t = buildTrajectory(a, b, main ? { ...s, ends: [] } : s, MID), D = dist(a, b);
      let k = 0;
      while (k < t.ms && dist(t.smooth(k), b) > 0.1 * D) k++;
      shares.push(1 - k / t.ms);
    }
    return median(shares);
  };
  const small = tail(24, false), mainSmall = tail(24, true), mainLarge = tail(200, true);
  assert.ok(small > 0.5, `the last 10% of the way: ${small.toFixed(3)} of the time`);
  assert.ok(mainSmall > 0.3 && mainSmall > mainLarge + 0.04, `the main's last 10%: ${mainSmall.toFixed(3)} of its time (small), ${mainLarge.toFixed(3)} (large)`);
  // A drag starts at a later move (C11, the drag: a person's path starts with short moves): the first step of a path of
  // 100 px or more is at most 4 px on each axis in almost every move (board ab-t30.13: the approach's main sub-movement
  // keeps 0.3 of the warp's distance from 1).
  let long = 0, n = 0;
  for (const [i, [a, b]] of pairs(600, 16, 100, 1200).entries()) {
    const p = planPath(a, b, 24, drawPerson(LINUX, seededRandom(i)), seededRandom(5000 + i));
    n++;
    if (Math.max(Math.abs(p.samples[0].x - a.x), Math.abs(p.samples[0].y - a.y)) > 4) long++;
  }
  assert.ok(long / n < 0.02, `${long} of ${n} paths with a first step over 4 px on an axis`);
  // The box: from points of the page outside the frame, 150 to 700 px away.
  const r = seededRandom(14), inside: number[] = [], edges: number[] = [];
  while (inside.length < 200) {
    const a = { x: 40 + Math.floor(r() * 1200), y: 200 + Math.floor(r() * 650) };
    if (dist(a, SQUARE) < 150 || dist(a, SQUARE) > 700) continue;
    const s = plan(a, SQUARE, 24, inside.length + 100).samples, first = s.findIndex(inFrame);
    assert.ok(first > 0, "the path enters the frame");
    const e = s[first];
    edges.push(Math.min(e.x - FRAME.x, e.y - FRAME.y, FRAME.x + FRAME.w - 1 - e.x, FRAME.y + FRAME.h - 1 - e.y));
    inside.push(s.slice(first).filter(inFrame).length);
  }
  assert.ok(quantile(edges, 0.9) <= 10, `the entry at the frame's edge: 90% within ${quantile(edges, 0.9)} px`);
  // Part B (the research's section 8.3, point 5): 25 to 65 samples inside the frame before the press, a median of 41 and
  // a p90 of 47 (board ab-t30.13; review-109 B2: the first values gave a median of about 24). The approach of
  // path.corrections gives them: a fast main sub-movement to near the frame's edge, then a slow approach inside it.
  assert.ok(quantile(inside, 0.1) >= 20 && Math.abs(median(inside) - 41) <= 6 && quantile(inside, 0.9) <= 65,
    `samples inside: p10 ${quantile(inside, 0.1)}, median ${median(inside)}, p90 ${quantile(inside, 0.9)}`);
});

test("path rule a drag's short first step (C11, the drag; review-217 N1): a first sample more than 4 px from the start on an axis gets a sample on the way, at most 4 px on each axis, and the rest goes one sample time later", () => {
  const a = { x: 100, y: 100 };
  const s = [{ x: 110, y: 104, t: 8 }, { x: 130, y: 112, t: 16 }];
  assert.deepEqual(shortFirstStep(a, s, 4, 8), [{ x: 104, y: 101, t: 8 }, { x: 110, y: 104, t: 16 }, { x: 130, y: 112, t: 24 }]);
  assert.deepEqual(shortFirstStep(a, [{ x: 96, y: 104, t: 8 }], 4, 8), [{ x: 96, y: 104, t: 8 }], "4 px on each axis: as it is");
  assert.deepEqual(shortFirstStep(a, [{ x: 90, y: 79, t: 8 }], 4, 8)[0], { x: 99, y: 96, t: 8 }, "toward the first sample, whole px");
  assert.deepEqual(shortFirstStep(a, [], 4, 8), []);
  // Fast people's drags of 200 to 500 px: every first step at most 4 px, and the next step no longer than the old first one.
  for (let i = 0; i < 400; i++) {
    const r = seededRandom(i), D = 200 + 300 * r(), ang = 2 * Math.PI * r(), b = { x: Math.round(640 + D * Math.cos(ang)), y: Math.round(400 + D * Math.sin(ang)) };
    const from = { x: 640, y: 400 }, p = planPath(from, b, 24, { ...drawPerson(LINUX, seededRandom(5000 + i)), speed: 0.8 }, r).samples, c = shortFirstStep(from, p, 4, 8);
    assert.ok(Math.max(Math.abs(c[0].x - from.x), Math.abs(c[0].y - from.y)) <= 4, `drag ${i}: ${c[0].x},${c[0].y}`);
    if (c.length > p.length) assert.ok(dist(c[1], c[0]) <= dist(p[0], from) + 1e-9 && peakSpeed(from, c) <= LINUX.device.maxPxPerMs + 1e-9, `drag ${i}: the next step`);
  }
});

test("path: the same seed gives the same plan, another seed another; a plan never depends on a clock", () => {
  const a = { x: 100, y: 700 }, b = { x: 900, y: 300 };
  assert.deepEqual(plan(a, b, 24, 5).samples, plan(a, b, 24, 5).samples);
  assert.notDeepEqual(plan(a, b, 24, 5).samples, plan(a, b, 24, 6).samples);
  assert.notDeepEqual(plan(a, b, 24, 5, personFor("s-a", 1, LINUX)).samples, plan(a, b, 24, 5, personFor("s-b", 1, LINUX)).samples, "two people, two paths");
});

// ================================================================ the press (design 6.2 and 10.1)

test("press rule the pause before a press: a lognormal, median 49.5 ms, sigma 0.31, from 25 to 190 ms (part B); a caller's range takes the place of the bounds", () => {
  const r = seededRandom(20), v = Array.from({ length: 3000 }, () => pauseMs(MID, r));
  assert.ok(v.every((x) => x >= 25 && x <= 190));
  assert.ok(Math.abs(median(v) - 49.5) < 2.5, `median ${median(v)}`);
  // Part B's p10 35.3 and p90 78.2 (the research's section 8.3, point 6).
  assert.ok(Math.abs(quantile(v, 0.1) - 35.3) < 3 && Math.abs(quantile(v, 0.9) - 78.2) < 5, `a lognormal's spread: p10 ${quantile(v, 0.1)}, p90 ${quantile(v, 0.9)}`);
  const slow = Array.from({ length: 2000 }, () => pauseMs({ ...MID, pause: 1.3 }, r));
  assert.ok(Math.abs(median(slow) - 64.4) < 4, `the person's factor: ${median(slow)}`);
  assert.ok(Array.from({ length: 50 }, () => pauseMs(MID, r, [1, 3])).every((x) => x >= 1 && x <= 3));
});

test("press rule the pause counts from the last sample that moves the pointer 1 px or more (C11; board ab-t30.13): a move of less than 1 px does not end it", () => {
  assert.equal(PAUSE_MOVE_PX, 1);
  assert.equal(movesPointer(null, { x: 5, y: 5 }), true, "the page's first point");
  assert.equal(movesPointer({ x: 5, y: 5 }, { x: 6, y: 5 }), true, "a whole px");
  assert.equal(movesPointer({ x: 5, y: 5 }, { x: 5.8, y: 5.8 }), true, "1 px or more in all");
  assert.equal(movesPointer({ x: 5, y: 5 }, { x: 5.4, y: 5.3 }), false, "a drift of less than 1 px");
  assert.equal(movesPointer({ x: 5, y: 5 }, { x: 5, y: 5 }), false, "no move");
});

test("press rule the hold: a lognormal, median 87.6 ms, sigma 0.20, from 60 to 180 ms (part B); force 0.5", () => {
  const r = seededRandom(21), v = Array.from({ length: 3000 }, () => holdMs(MID, r));
  assert.ok(v.every((x) => x >= 60 && x <= 180));
  assert.ok(Math.abs(median(v) - 87.6) < 3, `median ${median(v)}`);
  assert.ok(quantile(v, 0.1) < 72 && quantile(v, 0.9) > 105, `p10 ${quantile(v, 0.1)}, p90 ${quantile(v, 0.9)}`);
  assert.equal(force(MID), 0.5);
  assert.ok(Array.from({ length: 50 }, () => holdMs(MID, r, [150, 160])).every((x) => x >= 150 && x <= 160));
});

test("press rule the double click's gap: 90 to 150 ms from the first release to the second press", () => {
  const r = seededRandom(22), v = Array.from({ length: 1000 }, () => doubleClickGapMs(MID, r));
  assert.ok(v.every((x) => x >= 90 && x <= 150) && Math.min(...v) < 95 && Math.max(...v) > 145);
});

test("press rule the spread point: an offset from the middle with a standard deviation of 1/8 of the smaller side, at most 1/4 of it, in whole px", () => {
  const r = seededRandom(23), box = { x: 40, y: 220, w: 120, h: 40 }, cx = 100, cy = 240;
  const pts = Array.from({ length: 3000 }, () => spreadPoint(box, MID, r));
  const dx = pts.map((p) => p.x - cx), dy = pts.map((p) => p.y - cy);
  assert.ok(pts.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y) && Math.hypot(p.x - cx, p.y - cy) <= 10 + 1e-9), "at most 40 / 4 px from the middle");
  const sd = (a: number[]) => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length);
  assert.ok(Math.abs(sd(dx) - 5) < 0.6 && Math.abs(sd(dy) - 5) < 0.6, `sd ${sd(dx)}, ${sd(dy)} (40 / 8 = 5)`);
  assert.ok(new Set(pts.map((p) => `${p.x},${p.y}`)).size > 100, "spread");
});

/** A locator click on a button, at the middle of its quad, whose hit test agrees: every condition holds. */
const CASE: PressCase = { point: { x: 100, y: 240 }, locatorClick: true, clickCount: 1, quad: { x: 40, y: 220, w: 120, h: 40 }, element: { tag: "button" }, sameElementAt: () => true };
async function spreadShare(c: PressCase): Promise<number> {
  const r = seededRandom(24);
  let n = 0;
  for (let i = 0; i < 100; i++) { const p = await pressPoint(c, MID, r); if (p.spread) n++; else assert.deepEqual(p.point, { x: Math.round(c.point.x), y: Math.round(c.point.y) }); }
  return n / 100;
}

test("press rule the press point's condition 1: only a locator click with clickCount 1, never a dblclick's or a triple click's press, nor mouse.click", async () => {
  assert.equal(await spreadShare(CASE), 1, "every condition holds: the spread point");
  assert.equal(await spreadShare({ ...CASE, locatorClick: false }), 0, "mouse.click: no hit-target setup");
  assert.equal(await spreadShare({ ...CASE, clickCount: 2 }), 0);
  assert.equal(await spreadShare({ ...CASE, multiClick: true }), 0, "the first press of a dblclick");
});

test("press rule the press point's condition 2: no position: the client's point within 1 px of the quad's middle", async () => {
  assert.equal(atMiddle({ x: 100.9, y: 239.1 }, CASE.quad!), true);
  assert.equal(await spreadShare({ ...CASE, point: { x: 101, y: 241 } }), 1);
  assert.equal(await spreadShare({ ...CASE, point: { x: 60.5, y: 240 } }), 0, "click({ position }): the client's point, rounded");
  assert.equal(await spreadShare({ ...CASE, quad: null }), 0, "no quad seen");
});

test("press rule the press point's condition 3: only an element whose effect does not depend on the point", async () => {
  for (const el of [{ tag: "button" }, { tag: "A", href: true }, { tag: "input", type: "checkbox" }, { tag: "input", type: "SUBMIT" }, { tag: "label" }, { tag: "summary" },
    { tag: "div", role: "button" }, { tag: "span", role: "menuitem" }, { tag: "div", role: "switch" }]) assert.equal(pointFree(el), true, JSON.stringify(el));
  for (const el of [{ tag: "canvas" }, { tag: "img", usemap: true }, { tag: "svg" }, { tag: "video" }, { tag: "input" }, { tag: "input", type: "range" }, { tag: "textarea" },
    { tag: "div", editable: true }, { tag: "div", role: "button", editable: true }, { tag: "a" }, { tag: "div" }, { tag: "canvas", role: "button" }]) assert.equal(pointFree(el), false, JSON.stringify(el));
  assert.equal(await spreadShare({ ...CASE, element: { tag: "input", type: "range" } }), 0, "a range input");
  assert.equal(await spreadShare({ ...CASE, element: { tag: "canvas" } }), 0);
  assert.equal(await spreadShare({ ...CASE, element: null }), 0);
});

test("press rule the press point's condition 4: the hit test at the spread point gives the same element, else the client's point", async () => {
  const seen: Pt[] = [];
  const edge = { ...CASE, sameElementAt: (p: Pt) => { seen.push(p); return p.x <= 100; } };
  const share = await spreadShare(edge);
  assert.ok(share > 0.2 && share < 0.8, `only the spread points that the hit test passes: ${share}`);
  assert.equal(seen.length, 100, "one hit test for each spread point");
  assert.equal(await spreadShare({ ...CASE, sameElementAt: async () => false }), 0);
});

// ================================================================ the wheel (design 8.2, C11)

test("wheel rule the notch: 120 px; the count rounds half up; a small call gets one notch; a call of 0 none", () => {
  assert.deepEqual(notches(600, 0, 120), { count: 5, residual: 0 });
  assert.deepEqual(notches(-600, 0, 120), { count: -5, residual: 0 });
  assert.deepEqual(notches(180, 0, 120), { count: 2, residual: -60 }, "1.5 rounds up");
  assert.deepEqual(notches(10, 0, 120), { count: 1, residual: -110 }, "a call whose delta is not 0 gets a wheel event");
  assert.deepEqual(notches(0, 30, 120), { count: 0, residual: 30 });
  assert.deepEqual(notches(10, -110, 120), { count: 0, residual: -100 }, "earlier notches already gave it");
  const w = new Wheel(LINUX.wheel.notchPx);
  assert.deepEqual(w.take(0, 300), { x: 0, y: 3 });
  assert.deepEqual([w.x, w.y], [0, -60]);
});

test("wheel rule the residual: ten calls of 100 px scroll the total within one notch; a series in both directions too", () => {
  const w = new Wheel(120);
  let total = 0;
  for (let i = 0; i < 10; i++) total += w.take(0, 100).y * 120;
  assert.ok(Math.abs(total - 1000) <= 120, `${total} px for 1000`);
  const r = seededRandom(25), v = new Wheel(120);
  let asked = 0, given = 0;
  for (let i = 0; i < 300; i++) {
    const d = Math.round((r() - 0.4) * 400);
    asked += d;
    given += v.take(d, 0).x * 120;
    assert.ok(Math.abs(asked - given) <= 120, `after ${i + 1} calls: ${given} for ${asked}`);
  }
});

test("wheel rule the gaps: 35 to 90 ms between notches; the vertical axis first", () => {
  const r = seededRandom(26), gaps = Array.from({ length: 500 }, () => notchGapMs(MID, r));
  assert.ok(gaps.every((g) => g >= 35 && g <= 90) && Math.min(...gaps) < 40 && Math.max(...gaps) > 85);
  const p = wheelPlan({ x: -1, y: 3 }, MID, r);
  assert.deepEqual(p.map((e) => [e.dx, e.dy]), [[0, 120], [0, 120], [0, 120], [-120, 0]]);
  assert.equal(p[0].t, 0);
  for (let i = 1; i < p.length; i++) assert.ok(p[i].t - p[i - 1].t >= 35 && p[i].t - p[i - 1].t <= 90);
});

// ================================================================ the players (design 4.6, 11.1)

/** A fake clock: sleep(ms) moves the time on, timer by timer, after the promises of the moment settle. */
class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; seq: number; r: () => void }[] = [];
  private seq = 0;
  private running = false;
  now = () => this.t;
  sleep = (ms: number) => new Promise<void>((r) => { this.timers.push({ at: this.t + Math.max(0, ms), seq: this.seq++, r }); this.kick(); });
  private kick() { if (!this.running) { this.running = true; setImmediate(() => this.run()); } }
  private run() {
    if (!this.timers.length) { this.running = false; return; }
    this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
    const x = this.timers.shift()!;
    this.t = Math.max(this.t, x.at);
    x.r();
    setImmediate(() => this.run());
  }
}
/** A fake send whose answers come `answerMs` later (a refusal for the `fail`th call), with the time of each send. */
function fakeSend(clock: FakeClock, answerMs: number, fail?: number) {
  const calls: { t: number; method: string; params: Record<string, any> }[] = [];
  let inFlight = 0, most = 0;
  const send = async (method: string, params: Record<string, unknown>) => {
    calls.push({ t: clock.now(), method, params: params as Record<string, any> });
    const n = calls.length;
    most = Math.max(most, ++inFlight);
    await clock.sleep(answerMs);
    inFlight--;
    if (n === fail) throw new Error("refused");
    return {};
  };
  return { send, calls, most: () => most };
}
const grid = (n: number, step = 8): Sample[] => Array.from({ length: n }, (_, i) => ({ x: 10 + i, y: 20, t: (i + 1) * step }));
const player = (send: (m: string, p: Record<string, unknown>) => Promise<unknown>, clock: Clock, extra: Partial<ConstructorParameters<typeof CdpPlayer>[1]> = {}) =>
  new CdpPlayer(send, { clock, stamp: () => 1_000_000 + clock.now(), latencyMs: [3, 5], wholeMs: true, random: seededRandom(30), maxInFlight: 8, ...extra });

test("cdp player rule the rate: each move goes at its time, none awaited before the next, so moves wait for their answers together", async () => {
  const clock = new FakeClock(), f = fakeSend(clock, 20);
  const r = await player(f.send, clock).moves(grid(10));
  assert.deepEqual(r, { sent: 10, stopped: false });
  assert.deepEqual(f.calls.map((c) => c.t), [8, 16, 24, 32, 40, 48, 56, 64, 72, 80], "each at its planned time, not after the answer before it");
  assert.ok(f.most() >= 3, `${f.most()} moves waited for their answers at once`);
  assert.ok(f.calls.every((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mouseMoved" && c.params.button === "none" && c.params.buttons === 0));
  assert.ok(clock.now() >= 100, "it returns after the last answer");
});

test("cdp player rule the timestamps: a latency of 3 to 5 ms before the send, in whole ms on Linux, with its fraction on the Mac; from the send, never from the plan", async () => {
  const clock = new FakeClock(), f = fakeSend(clock, 1);
  await player(f.send, clock).moves([{ x: 1, y: 1, t: 8 }, { x: 2, y: 1, t: 400 }, { x: 3, y: 1, t: 408 }]);
  for (const c of f.calls) {
    const ms = c.params.timestamp * 1000, sentAt = 1_000_000 + c.t;
    assert.ok(Number.isInteger(Math.round(ms * 1000) / 1000) && Math.abs(ms - Math.round(ms)) < 1e-6, `whole ms: ${ms}`);
    assert.ok(sentAt - ms >= 2.5 && sentAt - ms <= 5.5, `the latency: ${sentAt - ms} ms`);
  }
  // One latency for the moves of one plan (a device's latency over one path); a measurement can ask for one for each move.
  const lags = (calls: { t: number; params: Record<string, any> }[]) => new Set(calls.map((c) => Math.round(1_000_000 + c.t - c.params.timestamp * 1000)));
  assert.equal(lags(f.calls).size, 1, "one latency for the plan");
  const per = new FakeClock(), q = fakeSend(per, 1);
  await player(q.send, per, { latencyPerEvent: true, random: seededRandom(9) }).moves(grid(20));
  assert.ok(lags(q.calls).size >= 2, "one latency for each move");
  // A send that comes late (a busy event loop) gets the time of its send.
  const late = new FakeClock(), g = fakeSend(late, 1);
  const p = new CdpPlayer(g.send, { clock: late, stamp: () => 1_000_000 + late.now() + 50, latencyMs: [3, 5], wholeMs: true, random: seededRandom(1), maxInFlight: 8 });
  await p.moves([{ x: 1, y: 1, t: 8 }]);
  assert.ok(g.calls[0].params.timestamp * 1000 > 1_000_000 + 8 + 40, "the time of the send, not of the plan");
  const mac = new FakeClock(), h = fakeSend(mac, 1);
  await new CdpPlayer(h.send, { clock: mac, stamp: () => 1_000_000.37 + mac.now(), latencyMs: [3, 5], wholeMs: false, random: seededRandom(2), maxInFlight: 8 }).moves(grid(5));
  assert.ok(h.calls.some((c) => Math.abs(c.params.timestamp * 1000 - Math.round(c.params.timestamp * 1000)) > 0.01), "the Mac keeps the fraction");
  const one = new FakeClock(), k = fakeSend(one, 1);
  await player(k.send, one).event("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 });
  assert.ok(typeof k.calls[0].params.timestamp === "number", "a single event gets its timestamp too");
});

test("cdp player rule the timestamps (board ab-t30.15): on Linux, whole ms of the X server's clock (the monotonic clock), so a page's gaps to the X server's own events are whole ms", async () => {
  // The offset of the monotonic clock to the wall clock: the monotonic time at an edge of Date.now(), less its ms.
  const offset = -1_000_000.287;
  let m = 5000.0004;
  const mono = () => (m += 0.0003), now = () => Math.floor(m + 0.0001 - offset);
  assert.ok(Math.abs(clockOffsetMs(now, mono) - offset) < 0.001, `the offset at an edge: ${clockOffsetMs(now, mono)}`);
  // A read that a delay cuts (a wide bracket around the edge) is left out: the median of the narrow ones.
  let k = 0, m2 = 7000.0004;
  const mono2 = () => (m2 += ++k % 700 === 0 ? 0.3 : 0.0003), now2 = () => Math.floor(m2 + 0.0001 - offset);
  assert.ok(Math.abs(clockOffsetMs(now2, mono2) - offset) < 0.001, "a cut read changes nothing");
  // The box's own offset: the monotonic clock less the wall clock, within a ms (Date.now() has whole ms).
  const own = xGridMs(), mono3 = Number(process.hrtime.bigint()) / 1e6;
  assert.ok(Math.abs(mono3 - own - Date.now()) <= 2, "the box's offset");
  assert.equal(xGridMs(), own, "read once");
  // The system's stamp on Linux: each timestamp is a whole ms of the monotonic clock, a latency of 3 to 5 ms before the send.
  const clock = new FakeClock(), f = fakeSend(clock, 1);
  const sys = new CdpPlayer(f.send, { clock, latencyMs: [3, 5], wholeMs: true, random: seededRandom(30), maxInFlight: 8 });
  const before = Date.now();
  await sys.moves([{ x: 1, y: 1, t: 8 }, { x: 2, y: 1, t: 16 }]);
  for (const c of f.calls) {
    const ms = c.params.timestamp * 1000, onX = ms + own;
    assert.ok(Math.abs(onX - Math.round(onX)) < 0.001, `a whole ms of the X server's clock: ${onX}`);
    assert.ok(ms >= before - 6 && ms <= Date.now() - 2.5, `a latency before the send: ${Date.now() - ms} ms`);
  }
  // A test's stamp keeps the epoch's whole ms; a grid of its own moves them.
  const g = new FakeClock(), h = fakeSend(g, 1);
  await player(h.send, g, { gridMs: 0.3 }).moves(grid(3));
  for (const c of h.calls) assert.ok(Math.abs(c.params.timestamp * 1000 + 0.3 - Math.round(c.params.timestamp * 1000 + 0.3)) < 1e-6, "whole ms of the grid");
});

/**
 * Fake clocks of the system's stamp on a FakeClock: the monotonic clock is the schedule's time plus 0.0003 ms for each
 * read of either clock (so that an offset read sees edges of the wall clock); the wall clock is the monotonic one less
 * `offset`, floored to a whole ms as Date.now() is, read `delay` ms after the read before it. A test moves `offset` (a
 * step, a drift); `walls` counts the reads of the wall clock. `readMs`: the 20th read of the wall clock after a send is
 * inside an offset read, and it moves the schedule's clock that far (a slow read).
 */
function stampClocks(clock: FakeClock, offset: number, o: { maxAgeMs?: number; readMs?: number; drift?: number } = {}) {
  let ticks = 0;
  const monoNow = () => 5_000.25 + clock.now() + ticks * 0.0003;
  const c = {
    offset, delay: 0, walls: 0, sendWalls: 0, monoNow, maxAgeMs: o.maxAgeMs, drift: o.drift,
    mono: () => { ticks++; return monoNow(); },
    wall: () => {
      ticks += 1 + c.delay / 0.0003;
      if (++c.walls - c.sendWalls === 20 && o.readMs) clock.t += o.readMs;
      return Math.floor(monoNow() - c.offset);
    },
  };
  return c;
}
/**
 * A send that records each event as Chromium 151.0.7908 and later give it to the page, with the clocks at its arrival:
 * `page`, the monotonic time (ms) of its timestamp; `lag`, the send's monotonic time `mono` less `page`; `wall`, the fine
 * wall time of the send; `t`, the schedule's time. `after` runs after each send.
 */
function pageSend(clock: FakeClock, c: ReturnType<typeof stampClocks>, after = () => {}) {
  const f = fakeSend(clock, 1), sent: { ts: number; page: number; lag: number; wall: number; mono: number; t: number }[] = [];
  const send = (method: string, params: Record<string, unknown>) => {
    const ts = (params.timestamp as number) * 1000, page = ts + c.offset, mono = c.monoNow();
    sent.push({ ts, page, lag: mono - page, wall: mono - c.offset, mono, t: clock.now() });
    c.sendWalls = c.walls;
    after();
    return f.send(method, params);
  };
  return { send, sent };
}
const onWholeMs = (ms: number) => Math.abs(ms - Math.round(ms)) < 0.001;
const fakeOffset = -1_000_000.287;
/** A player on fake clocks of the system's stamp. */
const stampPlayer = (send: (m: string, p: Record<string, unknown>) => Promise<unknown>, clock: FakeClock, c: ReturnType<typeof stampClocks>, wholeMs: boolean) =>
  new CdpPlayer(send, { clock, stampClocks: c, latencyMs: [3, 5], wholeMs, random: seededRandom(30), maxInFlight: 8 });

test("cdp player rule the timestamps: after a step of the wall clock between two plans, the next plan reads the offset again, and its timestamps follow the new wall clock on whole ms of the monotonic clock", async () => {
  const clock = new FakeClock(), c = stampClocks(clock, fakeOffset), s = pageSend(clock, c), p = stampPlayer(s.send, clock, c, true);
  for (const [step, latency] of [[0, 4], [3_600_000, 4.25], [-86_400_000, 3.75]]) {
    c.offset -= step;
    const from = s.sent.length, walls = c.walls;
    await p.moves(grid(12, 8.37), {}, { latency });
    assert.ok(c.walls - walls > 1000, `an offset read before the plan after the step ${step}`);
    assert.equal(s.sent.length - from, 12);
    for (const x of s.sent.slice(from)) {
      assert.ok(onWholeMs(x.page), `a whole ms of the monotonic clock: ${x.page}`);
      assert.ok(Math.abs(x.lag - latency) < 0.501, `the page's time is the latency (0.5 ms of rounding) before the send: ${x.lag}`);
      assert.ok(Math.abs(x.wall - latency - x.ts) < 0.501, `on the wall clock after the step ${step}: ${x.wall - x.ts}`);
    }
  }
});

test("cdp player rule the timestamps: the offset read before a plan comes before the plan's schedule, so a slow read (10 ms) delays no move against the one before it", async () => {
  const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { readMs: 10 }), s = pageSend(clock, c), p = stampPlayer(s.send, clock, c, true);
  await p.moves(grid(6), {}, { latency: 4 });
  const gaps = s.sent.slice(1).map((x, i) => [x.t - s.sent[i].t, x.ts - s.sent[i].ts]);
  for (const [t, ts] of gaps) {
    assert.ok(Math.abs(t - 8) < 1e-6, `each move 8 ms after the one before it: ${t}`);
    assert.ok(ts >= 7 && ts <= 9, `no two moves on one whole ms: ${ts}`);
  }
  assert.ok(s.sent[0].t >= 10 + 8, `the read moved the schedule's clock before the plan: ${s.sent[0].t}`);
});

test("cdp player rule the timestamps: a step of the wall clock inside a plan; the player reads no offset there, the rest of the plan has Date.now() less the latency in send order near the new wall clock, and the next plan reads again", async () => {
  for (const step of [-5_000, 3_600_000]) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset);
    let n = 0;
    const s = pageSend(clock, c, () => { if (++n === 8) c.offset -= step; }), p = stampPlayer(s.send, clock, c, true), plan = {};
    await p.moves(grid(2, 8.37), {}, { latency: 3.2 });
    const walls = c.walls;
    await p.moves(grid(14, 8.37), {}, { latency: 4, plan });
    await p.event("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, 4, plan);
    await p.event("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1, y: 1 }, 4, plan);
    assert.ok(c.walls - walls < 100, `no offset read inside the plan: ${c.walls - walls} reads of the wall clock`);
    const inPlan = s.sent.slice(2, 18), rest = s.sent.slice(8, 18);
    assert.equal(inPlan.length, 16);
    for (let i = 1; i < inPlan.length; i++) assert.ok(inPlan[i].page > inPlan[i - 1].page, `the page's times in send order: ${inPlan[i - 1].page} then ${inPlan[i].page}`);
    for (let i = 1; i < rest.length; i++) assert.ok(rest[i].ts >= rest[i - 1].ts, "the rest of the plan in send order");
    for (const x of inPlan) assert.ok(x.lag > 3.499 && x.lag < 5.5, `a latency of 4 ms before the send on the page (Date.now() adds up to 1 ms): ${x.lag}`);
    for (const x of rest) assert.ok(Number.isInteger(x.ts) && x.wall - 4 - x.ts > -0.501 && x.wall - 4 - x.ts < 1.5, `Date.now() less the latency after the step ${step}: ${x.wall - x.ts}`);
    const w2 = c.walls;
    await p.moves(grid(6, 8.37), {}, { latency: 3.5 });
    assert.ok(c.walls - w2 > 1000, "an offset read before the next plan");
    for (const x of s.sent.slice(18)) assert.ok(onWholeMs(x.page) && x.lag > 2.999 && x.lag < 4.001, `the next plan on whole ms of the monotonic clock: ${x.page}, ${x.lag}`);
  }
});

test("cdp player rule the timestamps: on the Mac a drift of 0.2 ms inside a plan keeps the plan's offset and fraction to its end, a step of 2 ms gives the rest of the plan Date.now(), and the next plan reads again", async () => {
  for (const [kind, size] of [["drift", 0.2], ["drift", -0.2], ["step", 2], ["step", -2]] as const) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity });
    let n = 0;
    const s = pageSend(clock, c, () => {
      n++;
      if (kind === "drift" && n >= 5 && n < 25) c.offset += size / 20;
      if (kind === "step" && n === 5) c.offset -= size;
    });
    const p = stampPlayer(s.send, clock, c, false), plan = {};
    await p.moves(grid(30, 8.37), {}, { latency: 4, plan });
    await p.event("Input.dispatchMouseEvent", { type: "mousePressed", x: 1, y: 1 }, 4, plan);
    const walls = c.walls;
    assert.equal(s.sent.length, 31);
    if (kind === "drift") {
      for (const x of s.sent) assert.ok(Math.abs(x.mono - 4 - x.ts - fakeOffset) < 0.002, `the plan's offset to its end, with its fraction (a drift of ${size}): ${x.mono - 4 - x.ts - fakeOffset}`);
    } else {
      for (const x of s.sent.slice(0, 5)) assert.ok(Math.abs(x.mono - 4 - x.ts - fakeOffset) < 0.002, "the plan's offset before the step");
      for (const x of s.sent.slice(5)) assert.ok(Number.isInteger(x.ts + 4) && x.wall - 4 - x.ts >= 0 && x.wall - 4 - x.ts < 1.001, `Date.now() less the latency after a step of ${size}: ${x.wall - 4 - x.ts}`);
    }
    const from = s.sent.length;
    await p.moves(grid(6, 8.37), {}, { latency: 3.7 });
    assert.ok(c.walls - walls > 1000, `an offset read before the next plan (${kind} ${size})`);
    for (const x of s.sent.slice(from)) assert.ok(Math.abs(x.lag - 3.7) < 0.002 && !onWholeMs(x.ts), `on the wall clock again, with its fraction: ${x.lag}`);
  }
});

function stampsAt(p: CdpPlayer, clock: FakeClock, c: ReturnType<typeof stampClocks>, at: Iterable<number>, offsetAt: (t: number) => number, plan: object) {
  const out: { t: number; ts: number; mono: number; wall: number; lag: number; page: number }[] = [];
  for (const t of at) {
    clock.t = t;
    c.offset = offsetAt(t);
    const ts = p.timestamp(4, plan) * 1000, mono = c.monoNow();
    out.push({ t, ts, mono, wall: mono - c.offset, lag: mono - ts - c.offset, page: ts + c.offset });
  }
  return out;
}
const every8 = function* (from: number, to: number) { for (let t = from; t <= to; t += 8) yield t; };

test("cdp player rule the timestamps: on the Mac a plan of STAGE_ACTION_MAX_MS with a drift of 50 ppm, either way, keeps its offset and fraction to its end, reads no offset inside it, and has no event in the page's future", () => {
  for (const rate of [50e-6, -50e-6]) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: 50e-6 }), p = stampPlayer(async () => ({}), clock, c, false), plan = {};
    p.timestamp(4, plan);
    const walls = c.walls, xs = stampsAt(p, clock, c, every8(8, STAGE_ACTION_MAX_MS), (t) => fakeOffset + rate * t, plan);
    assert.equal(c.walls - walls, xs.length, "no offset read inside the plan");
    for (const x of xs) {
      assert.ok(Math.abs(x.mono - 4 - x.ts - fakeOffset) < 0.002, `the plan's offset with its fraction at ${x.t} ms (${rate}): ${x.mono - 4 - x.ts - fakeOffset}`);
      assert.ok(Math.abs(x.lag - 4) < 1.252, `the latency, off by the drift, on the page at ${x.t} ms: ${x.lag}`);
    }
  }
});

test("cdp player rule the timestamps: a step inside a plan still gives the rest of it Date.now() less the latency, in send order: on the Mac after 20 s of a 50 ppm drift (a step of 4 ms) and after 40 s with no drift (a step back of 2.8 ms: the range widens by at most 1.25 ms); on Linux a step of 2 ms after 20 s (no widening)", () => {
  const cases = [
    { mac: true, rate: 50e-6, at: 20_000, step: 4 }, { mac: true, rate: 50e-6, at: 20_000, step: -4 }, { mac: true, rate: 0, at: 40_000, step: 2.8 },
    { mac: false, rate: 0, at: 20_000, step: 2 }, { mac: false, rate: 0, at: 20_000, step: -2 },
  ];
  for (const k of cases) for (let i = 0; i < 20; i++) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: k.mac ? 50e-6 : 0 }), p = stampPlayer(async () => ({}), clock, c, !k.mac), plan = {};
    p.timestamp(4, plan);
    const offsetAt = (t: number) => fakeOffset + k.rate * t + (t >= k.at ? k.step : 0);
    const walls = c.walls, xs = stampsAt(p, clock, c, every8(8 + i * 0.05, k.at + 80), offsetAt, plan), what = `${JSON.stringify(k)}, ${i}`;
    assert.equal(c.walls - walls, xs.length, `no offset read inside the plan (${what})`);
    const before = xs.filter((x) => x.t < k.at), after = xs.filter((x) => x.t >= k.at);
    for (const x of before) {
      const off = (k.mac ? x.mono - 4 : Math.round(x.mono - 4)) - x.ts - fakeOffset;
      assert.ok(Math.abs(off) < 0.002, `the plan's offset before the step (${what}): ${off}`);
    }
    for (const x of after) assert.ok(onWholeMs(x.ts) && x.wall - 4 - x.ts >= (k.mac ? 0 : -0.501) && x.wall - 4 - x.ts < 1.001, `Date.now() less the latency after the step (${what}): ${x.wall - 4 - x.ts}`);
    for (let j = 1; j < xs.length; j++) assert.ok(xs[j].ts >= xs[j - 1].ts, `in send order (${what})`);
    for (const x of xs) assert.ok(x.lag > 0, `not in the page's future (${what}): ${x.lag}`);
  }
});

test("cdp player rule the timestamps: out of the range no send is earlier on the page than the event before it, and none has a timestamp after Date.now(): at a step back of the wall clock (Mac and Linux, at each fraction of the ms, sends 0.3 ms apart) and on the Mac at a drift above 50 ppm (100 and 150 ppm, two sends 0.3 ms apart, also after 10 s); on Linux each is a whole ms", () => {
  for (const mac of [true, false]) for (let i = 0; i < 100; i++) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: mac ? 50e-6 : 0 }), p = stampPlayer(async () => ({}), clock, c, !mac), plan = {};
    const b = 8 + i / 100;
    p.timestamp(4, plan);
    const xs = stampsAt(p, clock, c, [b, b + 8, b + 8.3, b + 8.6, b + 16.3, b + 24.3], (t) => fakeOffset + (t > b + 8 ? 1.6 : 0), plan);
    const what = `${mac ? "the Mac" : "Linux"}, ${i / 100}`;
    for (let j = 1; j < xs.length; j++) assert.ok(xs[j].page > xs[j - 1].page, `the event ${j} not earlier on the page than the one before it (${what}): ${xs[j].page - xs[j - 1].page}`);
    for (const x of xs) assert.ok(x.lag >= 0 && x.ts <= Math.floor(x.wall) + 1e-6, `not after Date.now() (${what}): ${x.ts - Math.floor(x.wall)}`);
    if (!mac) for (const x of xs.slice(2)) assert.ok(onWholeMs(x.ts), `a whole ms (${what}): ${x.ts}`);
    for (const x of xs.slice(4)) assert.ok(onWholeMs(x.ts) && x.wall - 4 - x.ts >= -0.501 && x.wall - 4 - x.ts < 1.001, `Date.now() less the latency 8 ms after (${what}): ${x.wall - 4 - x.ts}`);
  }
  for (const rate of [150e-6, 100e-6]) {
    let second = 0;
    for (let i = 0; i < 10; i++) {
      const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: 50e-6 }), p = stampPlayer(async () => ({}), clock, c, false), plan = {};
      p.timestamp(4, plan);
      const at = function* () { for (const t of every8(8 + i / 10, STAGE_ACTION_MAX_MS)) { yield t; yield t + 0.3; } };
      const xs = stampsAt(p, clock, c, at(), (t) => fakeOffset + rate * t, plan), what = `a drift of ${rate * 1e6} ppm (${i / 10})`;
      for (let j = 1; j < xs.length; j++) assert.ok(xs[j].page > xs[j - 1].page, `${what}: the event at ${xs[j].t} not earlier on the page than the one before it: ${xs[j].page - xs[j - 1].page}`);
      for (const x of xs) assert.ok(x.lag >= 0 && x.ts <= Math.floor(x.wall) + 1e-6, `${what}: not after Date.now() at ${x.t}: ${x.ts - Math.floor(x.wall)}`);
      const last = xs[xs.length - 2], out = xs.findIndex((x) => Math.abs(x.mono - 4 - x.ts - fakeOffset) > 0.01);
      assert.ok(onWholeMs(last.ts) && last.wall - 4 - last.ts >= 0 && last.wall - 4 - last.ts < 1.001, `${what} leaves the range: the rest of the plan has Date.now() less the latency 7.7 ms after a send`);
      if (out % 2 === 1) second++;
      if (rate === 100e-6) assert.ok(xs[out].t > 10_000, `${what}: out of the range after 10 s (${xs[out].t})`);
    }
    assert.ok(second > 0, `${rate * 1e6} ppm: in some runs the plan leaves the range at the send 0.3 ms after the one before it`);
  }
});

test("cdp player rule the timestamps: out of the range a send compares its page time with the event before it, also a raised one, with no step in it: sends at 0, 3.7 and 3.8 ms with a step back of 5000 ms, at 0, 3.0 and 3.8 ms with a step of 3.6 ms either way, and a burst 0.2 ms apart after a step back of 2 ms keep the page's order (Mac and Linux, at each fraction of the ms); no timestamp is after Date.now(), and on Linux each is a whole ms", () => {
  const cases = [
    { at: [0, 3.7, 3.8, 11.8], step: 5_000 }, { at: [0, 3, 3.8, 11.8], step: 3.6 }, { at: [0, 3, 3.8, 11.8], step: -3.6 },
    { at: [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2, 9.2], step: 2 },
  ];
  for (const mac of [true, false]) for (const k of cases) for (let i = 0; i < 50; i++) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: mac ? 50e-6 : 0 }), p = stampPlayer(async () => ({}), clock, c, !mac), plan = {};
    const b = 8 + i / 50, what = `${mac ? "the Mac" : "Linux"}, ${JSON.stringify(k)}, ${i / 50}`;
    p.timestamp(4, plan);
    const xs = stampsAt(p, clock, c, k.at.map((t) => b + t), (t) => fakeOffset + (t > b ? k.step : 0), plan);
    for (let j = 1; j < xs.length; j++) assert.ok(xs[j].page >= xs[j - 1].page, `the send at ${k.at[j]} ms not earlier on the page than the one before it (${what}): ${xs[j].page - xs[j - 1].page}`);
    for (const x of xs) assert.ok(x.lag >= 0 && x.ts <= Math.floor(x.wall) + 1e-6, `not after Date.now() (${what}): ${x.ts - Math.floor(x.wall)}`);
    if (!mac) for (const x of xs.slice(1)) assert.ok(onWholeMs(x.ts), `a whole ms (${what}): ${x.ts}`);
    const x = xs[xs.length - 1];
    assert.ok(onWholeMs(x.ts) && x.wall - 4 - x.ts > -0.501 && x.wall - 4 - x.ts < 1.001, `Date.now() less the latency 8 ms after the last raise (${what}): ${x.wall - 4 - x.ts}`);
  }
});

test("cdp player rule the timestamps: a step back of the wall clock of 7 ms or more between two moves 8 ms apart keeps the page's latency: the move after it has Date.now() less the latency (Mac and Linux, at each fraction of the ms)", () => {
  for (const mac of [true, false]) for (const step of [7, 10, 20, 5_000]) for (let i = 0; i < 20; i++) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: mac ? 50e-6 : 0 }), p = stampPlayer(async () => ({}), clock, c, !mac), plan = {};
    const b = 8 + i / 20;
    p.timestamp(4, plan);
    const xs = stampsAt(p, clock, c, [b, b + 8, b + 16, b + 24], (t) => fakeOffset + (t > b + 12 ? step : 0), plan), what = `${mac ? "the Mac" : "Linux"}, ${step}, ${i / 20}`;
    for (const x of xs.slice(2)) assert.ok(onWholeMs(x.ts) && x.lag > 3.999 && x.lag < 5.001, `a latency of 4 ms before the send on the page (Date.now() adds up to 1 ms) (${what}): ${x.lag}`);
  }
});

test("cdp player rule the timestamps: the drift that widens a plan's range is 50 ppm on the Mac and 0 on Linux by default: a plan of 20 s with a drift of 50 ppm keeps its offset on the Mac only", () => {
  const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity }), p = stampPlayer(async () => ({}), clock, c, process.platform !== "darwin"), plan = {};
  p.timestamp(4, plan);
  const xs = stampsAt(p, clock, c, every8(8, 20_000), (t) => fakeOffset + 50e-6 * t, plan), last = xs[xs.length - 1];
  assert.equal(onWholeMs(last.ts) && last.wall - 4 - last.ts > -0.501 && last.wall - 4 - last.ts < 1.001, process.platform !== "darwin", `out of the range at the end on Linux only: ${last.wall - 4 - last.ts}`);
});

test("cdp player rule the timestamps: on the Mac the range widens to 50 ppm of STAGE_ACTION_MAX_MS at that time and no more after it", () => {
  const widest = 50e-6 * STAGE_ACTION_MAX_MS;
  for (const [at, step, kept] of [[STAGE_ACTION_MAX_MS, 0.5 + widest - 0.01, true], [2 * STAGE_ACTION_MAX_MS, 1.5 + widest + 0.01, false]] as const) for (let i = 0; i < 20; i++) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity, drift: 50e-6 }), p = stampPlayer(async () => ({}), clock, c, false), plan = {};
    p.timestamp(4, plan);
    const t = at + i / 20, [x] = stampsAt(p, clock, c, [t], () => fakeOffset + step, plan);
    assert.equal(Math.abs(x.mono - 4 - x.ts - fakeOffset) < 0.002, kept, `a step back of ${step} ms after ${t} ms: ${kept ? "kept" : "out of the range"} (${x.mono - 4 - x.ts - fakeOffset})`);
  }
});

test("cdp player rule the timestamps: on the Mac a plan reads the offset again when its last read is more than 5000 ms old; with a younger read and a passing check it does not, nor on Linux (no age)", () => {
  const reads = (wholeMs: boolean, maxAgeMs: number | undefined, after: number[]) => {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs }), p = stampPlayer(async () => ({}), clock, c, wholeMs);
    p.timestamp(4);
    return after.map((ms) => { clock.t += ms; const walls = c.walls; p.timestamp(4); return c.walls - walls > 1000; });
  };
  assert.deepEqual(reads(false, 5000, [5001, 4999, 2]), [true, false, true], "the Mac: a read after 5001 ms, none after 4999 ms");
  assert.deepEqual(reads(true, Infinity, [5001, 100_000]), [false, false], "Linux: no age");
  assert.deepEqual(reads(true, undefined, [5001]), [process.platform === "darwin"], "the age by default: 5000 ms on the Mac only");
});

test("cdp player rule the timestamps: each send outside an action is a plan of its own, so after a failed check the next one reads the offset again", () => {
  const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity }), p = stampPlayer(async () => ({}), clock, c, true);
  p.timestamp(3);
  for (const step of [3_600_000, -2]) {
    clock.t += 50;
    c.offset -= step;
    const walls = c.walls, ts = p.timestamp(3) * 1000, mono = c.monoNow();
    assert.ok(c.walls - walls > 1000, `an offset read after the step ${step}`);
    assert.ok(onWholeMs(ts + c.offset) && Math.abs(mono - 3 - ts - c.offset) < 0.501, `on the new wall clock, a whole ms of the monotonic clock: ${mono - 3 - ts - c.offset}`);
  }
});

test("cdp player rule the timestamps: an offset off by a read's own error (half the bracket, 0.0025 ms) or by less than the tolerance, or a delay between the check's reads, never makes a plan read again, at any fraction of the ms", () => {
  const cases = [[0.0025, 0], [-0.0025, 0], [0.045, 0], [-0.045, 0], [0, 0.3]];
  for (const wholeMs of [true, false]) for (const [off, delay] of cases) {
    const clock = new FakeClock(), c = stampClocks(clock, fakeOffset, { maxAgeMs: Infinity }), p = stampPlayer(async () => ({}), clock, c, wholeMs);
    p.timestamp(4);
    c.offset += off;
    c.delay = delay;
    const walls = c.walls, fractions: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const w = c.monoNow() - c.offset;
      clock.t += 8 + ((i / 1000 - (w - Math.floor(w)) + 1) % 1);
      const ts = p.timestamp(4) * 1000, wall = c.monoNow() - c.offset;
      fractions.push(wall - Math.floor(wall));
      assert.ok(Math.abs(wall - 4 - ts) < (wholeMs ? 0.5 : 0) + Math.abs(off) + 0.001, `the offset read (${off}, ${delay}): ${wall - 4 - ts}`);
    }
    assert.ok(c.walls - walls <= 2000, `no new read (${off}, ${delay}, wholeMs ${wholeMs}): ${c.walls - walls} reads of the wall clock, 2 for each plan`);
    const sorted = fractions.sort((a, b) => a - b), gaps = sorted.slice(1).map((f, i) => f - sorted[i]);
    assert.ok(Math.max(sorted[0], 1 - sorted[sorted.length - 1], ...gaps) < 0.002, `the sends cover the whole ms: ${Math.max(sorted[0], 1 - sorted[sorted.length - 1], ...gaps)} (${off}, ${delay})`);
  }
});

/**
 * Fake clocks for clockOffsetMs with one edge of `now()` for each read: read i's two monotonic reads around its edge are
 * `w` ms apart, their middle `e` ms off the offset. A read calls mono, now, mono, now (the next ms), mono.
 */
function edgeReads(offset: number, reads: readonly { w: number; e: number }[]) {
  let n = 0, k = 0;
  const now = () => 10_000 * (n >> 1) + (n++ & 1);
  const mono = () => { const i = Math.floor(k / 3), j = k++ % 3, r = reads[i]; return 10_000 * i + 1 + offset + r.e + (j - 1) * r.w / 2; };
  return { now, mono };
}

test("cdp player rule the timestamps: with fewer than 5 narrow reads (0.005 ms) in 20, the offset is the median of the 5 reads with the narrowest bracket", () => {
  const offset = -1_000_000.287;
  // The 5 narrowest, 3 of them narrow: their median is the offset, while their mean (+0.00054), the median of the 3
  // narrow ones (+0.001), the narrowest one (+0.001) and the median of all 20 (15 reads late after a delay) are not.
  const best = new Map([[4, { w: 0.002, e: 0.001 }], [11, { w: 0.003, e: 0 }], [17, { w: 0.0045, e: 0.002 }], [7, { w: 0.006, e: -0.0002 }], [14, { w: 0.009, e: -0.0001 }]]);
  const reads = Array.from({ length: 20 }, (_, i) => best.get(i) ?? { w: 0.05 + 0.01 * i, e: 0.45 * (0.05 + 0.01 * i) });
  const { now, mono } = edgeReads(offset, reads);
  const got = clockOffsetMs(now, mono);
  assert.ok(Math.abs(got - offset) < 0.0003, `the median of the 5 narrowest: ${got - offset} ms off the offset`);
});

test("cdp player rule the in-flight bound: at most 8 moves without an answer; a move due while 8 wait stops the path", async () => {
  const clock = new FakeClock(), f = fakeSend(clock, 10_000);
  const r = await player(f.send, clock).moves(grid(20));
  assert.deepEqual(r, { sent: 8, stopped: true });
  assert.equal(f.calls.length, 8);
  assert.ok(clock.now() < 1000, "it does not wait for the answers of a page that answers none");
});

test("cdp player: an error of a move stops the plan; a throw of the check before a send stops it after the moves in flight answered", async () => {
  const clock = new FakeClock(), f = fakeSend(clock, 20, 2);
  await assert.rejects(player(f.send, clock).moves(grid(10)), /refused/);
  assert.ok(f.calls.length <= 4, `${f.calls.length} moves: none after the refusal's answer`);
  const c2 = new FakeClock(), g = fakeSend(c2, 20);
  let n = 0;
  await assert.rejects(player(g.send, c2, { before: () => { if (++n === 4) throw new Error("off the list"); } }).moves(grid(10)), /off the list/);
  assert.equal(g.calls.length, 3);
  assert.ok(c2.now() >= 24 + 20, "the moves in flight answered first");
});

test("cdp player: the scale of the plan's times, and the least gap between two sends", async () => {
  const clock = new FakeClock(), f = fakeSend(clock, 1);
  await player(f.send, clock, { scale: 0.05, minGapMs: 2 }).moves(grid(5));
  assert.deepEqual(f.calls.map((c) => c.t), [0.4, 2.4, 4.4, 6.4, 8.4]);
  const c2 = new FakeClock(), g = fakeSend(c2, 1);
  await player(g.send, c2, { scale: 0.5 }).moves(grid(3));
  assert.deepEqual(g.calls.map((c) => c.t), [4, 8, 12]);
});

test("x player: one point is one xdotool move; a path is one xdotool script with a sleep to each sample's time", async () => {
  const runs: [string[], string | undefined][] = [];
  const run = async (args: string[], input?: string) => { runs.push([args, input]); return ""; };
  const screen = (p: Pt) => ({ x: p.x + 100, y: p.y + 87 });
  await playX(run, [{ x: 5, y: 6, t: 8 }], screen);
  await playX(run, [{ x: 5, y: 6, t: 16 }, { x: 7, y: 6, t: 32 }, { x: 8, y: 7, t: 40 }], screen);
  await playX(run, [], screen);
  assert.deepEqual(runs[0], [["mousemove", "105", "93"], undefined]);
  assert.deepEqual(runs[1], [["-"], "sleep 0.016\nmousemove 105 93\nsleep 0.016\nmousemove 107 93\nsleep 0.008\nmousemove 108 94\n"]);
  assert.equal(runs.length, 2);
  assert.equal(xScript([{ x: 1, y: 1, t: 8 }], (p) => p, 2), "sleep 0.016\nmousemove 1 1\n");
});
