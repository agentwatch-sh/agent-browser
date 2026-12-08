// The pure parts of the Mac give-back watcher check (harness.ts): the arguments, the seams of the Linux twin, the test
// Chrome's flags and page, the step that moves the front away from the test Chrome before the watcher starts, the
// pairing of the watcher's took= lines with the harness's own fires, and the result (classes, numbers, fixed words and
// Apple's bundle ids only: no pid, other app name, window name, URL or path).

import { reservedDisplay } from "../guard.ts";
import type { WatchLine } from "../../../src/watchback.ts";
import { FRONT_JXA, OSASCRIPT, jxaArgs } from "../mac-signin-window-probe/parts.ts";
export { FRONT_JXA, LINUX_CHROMIUM, MAC_CHROME, OSASCRIPT, splitFrames } from "../mac-signin-window-probe/parts.ts";

export const HARNESS = "watchback-mac";
export const VERSION = 2;
/** The Mac Chrome's app bundle, which the watcher compares with the app of each pid of its set (src/watchback.ts). */
export const MAC_BUNDLE = "/Applications/Google Chrome.app";
export const DEFAULT_MINUTES = 10, MAX_MINUTES = 15;
export const FIRE_MS = 4000, PAIR_MS = 1000;
export const READY_MS = 15_000;

/** The Linux twin's seams (Linux only; on the Mac they are not read). */
export const TWIN_ENV = "AB_WATCHBACK_HARNESS_TWIN_DISPLAY", WATCHER_ENV = "AB_WATCHBACK_HARNESS_WATCHER";
export const FIRE_ENV = "AB_WATCHBACK_HARNESS_FIRE_MS", LIMIT_ENV = "AB_WATCHBACK_HARNESS_LIMIT_MS";
export const FRONT_ENV = "AB_WATCHBACK_HARNESS_FRONT";

export type Args = { minutes: number; out: string };
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  if (argv[0] !== "run") return { error: "usage: node test/live/watchback-mac/harness.ts run [--minutes N] --out <absolute folder>" };
  let minutes = DEFAULT_MINUTES, out: string | null = null;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === "--minutes" && /^[0-9]{1,2}$/.test(argv[i + 1] ?? "")) {
      minutes = Number(argv[++i]);
      if (minutes < 1 || minutes > MAX_MINUTES) return { error: `--minutes takes a whole number from 1 to ${MAX_MINUTES}` };
    } else if (argv[i] === "--out" && argv[i + 1] !== undefined) out = argv[++i];
    else return { error: `unknown argument ${JSON.stringify(argv[i]).slice(0, 40)}` };
  }
  if (out === null || !/^\/[^\0\n]+$/.test(out)) return { error: "--out takes an absolute folder" };
  return { minutes, out };
}

export type Seams = { twin: number | null; watcher: string | null; front: string | null; fireMs: number; limitMs: number | null };
export function seamsOf(platform: string, env: Readonly<Record<string, string | undefined>>): Seams | { error: string } {
  const none: Seams = { twin: null, watcher: null, front: null, fireMs: FIRE_MS, limitMs: null };
  if (platform !== "linux") return none;
  const names = [TWIN_ENV, WATCHER_ENV, FRONT_ENV, FIRE_ENV, LIMIT_ENV];
  if (names.every((n) => env[n] === undefined)) return none;
  const twin = env[TWIN_ENV];
  if (twin === undefined || !/^[0-9]{1,4}$/.test(twin)) return { error: `${TWIN_ENV} must name a display: the seams need the twin` };
  const reserved = reservedDisplay(Number(twin), TWIN_ENV);
  if (reserved !== null) return { error: reserved };
  const watcher = env[WATCHER_ENV] ?? null, front = env[FRONT_ENV] ?? null;
  if (watcher !== null && !/^\/[^\0\n]+$/.test(watcher)) return { error: `${WATCHER_ENV} must be an absolute path` };
  if (front !== null && !/^\/[^\0\n]+$/.test(front)) return { error: `${FRONT_ENV} must be an absolute path` };
  const num = (name: string, lo: number, hi: number): number | null | "bad" => {
    const v = env[name];
    if (v === undefined) return null;
    return /^[0-9]{3,5}$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : "bad";
  };
  const fire = num(FIRE_ENV, 500, 60_000), limit = num(LIMIT_ENV, 1000, 60_000);
  if (fire === "bad" || limit === "bad") return { error: `${FIRE_ENV} and ${LIMIT_ENV} take a whole number of ms` };
  return { twin: Number(twin), watcher, front, fireMs: fire ?? FIRE_MS, limitMs: limit };
}

export function chromeArgs(profile: string, pageUrl: string): string[] {
  return [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--use-mock-keychain", "--disable-breakpad", "--no-first-run", "--no-default-browser-check", "--disable-search-engine-choice-screen",
    "--window-position=120,120", "--window-size=900,640", pageUrl];
}

export const STEPS: readonly { id: string; do: string; result: string }[] = [
  { id: "a", do: "With another app in front, click on this test window.", result: "This window stays in front." },
  { id: "b", do: "Click the test Chrome's own Dock icon. With your own Chrome open, the Dock shows two Chrome icons: the test one is the newer one, on the right.", result: "This window stays in front." },
  { id: "c", do: "Click on this test window, then click in a Finder or TextEdit window. Then press Cmd-Tab once and let both keys go: the switcher's first choice is the app that was in front before, the test Chrome.", result: "This window stays in front." },
  { id: "d", do: "Open Mission Control and click this test window.", result: "This window stays in front." },
  { id: "e", do: "With another app in front, click the test Chrome's Dock icon with the secondary button (or hold it), then choose its window in the menu.", result: "This window stays in front." },
  { id: "f", do: "Click in a Finder or TextEdit window, then wait for the next take of the front.", result: "The front comes back to that app at once." },
  { id: "g", do: "Type in TextEdit while the takes come.", result: "Every letter appears in TextEdit; none is lost." },
  { id: "h", do: "Hold the Command key down by itself (press no other key) through a take of the front. The count at the top of this page shows when the next take comes.", result: "The front comes back." },
  { id: "i", do: "Optional: hold the Command key, then let it go less than 0.3 s before a take of the front (use the count at the top of this page).", result: "This window stays in front (the known gap of the rule: the watcher takes this for Cmd-Tab)." },
];

export const stepLines = (): string[] => STEPS.map((s) => `${s.id}. ${s.do} Result: ${s.result}`);

export const COUNT_WAIT = "The count to the next take starts when the watcher is ready.";

export function pageHtml(minutes: number): string {
  const items = STEPS.map((s) => `<li><b>${s.do}</b> Result: ${s.result}</li>`).join("\n");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Give-back watcher check</title>
<body style="font: 18px/1.5 sans-serif; margin: 2em; max-width: 46em">
<h1>Give-back watcher check</h1>
<p>This window comes to the front by itself every ${FIRE_MS / 1000} seconds. The watcher must give the front back to your app, unless you did the switch yourself. The run lasts about ${minutes} minutes. Do each step once.</p>
<p id="next" style="font-weight: bold">${COUNT_WAIT}</p>
<ol>
${items}
</ol></body></html>
`;
}

/** first, stop: ms since 1970. */
export function countdownScript(first: number, every: number, stop: number): string {
  for (const n of [first, every, stop]) if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`the count needs whole ms: ${n}`);
  return `(() => {
  const el = document.getElementById("next");
  if (!el) return false;
  const tick = () => {
    const now = Date.now(), next = ${first} + Math.max(0, Math.ceil((now - ${first}) / ${every})) * ${every};
    el.textContent = now >= ${stop} ? "The run is at its end." : next >= ${stop} ? "No more takes: the run ends soon." : "The next take of the front comes in " + ((next - now) / 1000).toFixed(1) + " s.";
  };
  tick();
  setInterval(tick, 100);
  return true;
})()`;
}

// ------------------------------------------------------------------ the front away from the test Chrome, before the watcher

/** One ask to NSRunningApplication for the app of pid argv[0]: "<word>=asked", "refused", "gone" or "usage". The AppKit bridge only: no Apple Event, no System Events, no input. */
const appAskJxa = (word: string, ask: string): string => `ObjC.import("AppKit");
// Trap, as in src/watchback.ts: JXA on macOS 27 can give a number as a decimal string, and the string "0" is true in an if.
const yes = (v) => v === true || (typeof v === "number" ? v : typeof v === "string" && /^[0-9]+$/.test(v) ? Number(v) : NaN) > 0;
function run(argv) {
  if (argv.length !== 1 || !/^[1-9][0-9]{0,8}$/.test(argv[0])) return "${word}=usage";
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(argv[0]));
  if (app === undefined || app === null || (typeof app.isNil === "function" && app.isNil()) || yes(app.isTerminated)) return "${word}=gone";
  return "${word}=" + (yes(${ask}) ? "asked" : "refused");
}`;
/** Activate the app of pid argv[0]: activateWithOptions(0), the call of the watcher's give-back (src/watchback.ts). */
export const ACTIVATE_JXA = appAskJxa("activate", "app.activateWithOptions(0)");
/** Hide the app of pid argv[0]: NSRunningApplication's hide (no call of src/watchback.ts). */
export const HIDE_JXA = appAskJxa("hide", "app.hide");

export type FrontCall = "front" | "activate" | "hide";
const FRONT_SCRIPTS: Record<FrontCall, string> = { front: FRONT_JXA, activate: ACTIVATE_JXA, hide: HIDE_JXA };

/** The program and argv of one call: osascript with the call's constant script, or on the twin its stand-in (a Node script: `<call> [pid]`, the same answer lines). */
export function frontCallArgs(call: FrontCall, pid: number | null, standIn: string | null, node: string): [string, string[]] {
  const more = pid === null ? [] : [String(pid)];
  return standIn === null ? [OSASCRIPT, jxaArgs(FRONT_SCRIPTS[call], more)] : [node, [standIn, call, ...more]];
}

// The bounds are assumed, not measured. In the unattended Mac run of 2026-12-08 the test Chrome took the front 0.1 s
// after the watcher's start, which came at once after the attach to its page target.
export const FRONT_TAKE_MS = 5000, FRONT_LEAVE_MS = 3000, FRONT_ASK_MS = 500, FRONT_ASKS = 3, FRONT_POLL_MS = 100, FRONT_CALL_MS = 5000, FRONT_SETTLE_MS = 500;

/**
 * before: "app" when the read before the spawn found an app in front; "none" when it found none or did not work.
 * left: another app (not the test Chrome, not "no app") was in front at the step's end, and again FRONT_SETTLE_MS
 * later; cameBack: it was, but that later read found the test Chrome, no app, or did not work. how: the ways macOS
 * was asked (an activation that found its app gone is none). asks: the asks of both ways; answer: the last ask's.
 */
export type FrontAway = { before: "app" | "none"; tookFront: boolean; left: boolean; cameBack: boolean; how: "activate" | "hide" | "activate+hide" | "none"; asks: number; answer: "asked" | "refused" | "gone" | null; ms: number };
export const FRONT_AWAY_KEYS = ["before", "tookFront", "left", "cameBack", "how", "asks", "answer", "ms"] as const;

export const frontPidOf = (text: string | null): number | null => {
  const m = /^front=([0-9]{1,9})$/m.exec(text?.trim() ?? "");
  return m ? Number(m[1]) : null;
};
export const answerOf = (text: string | null, call: "activate" | "hide"): FrontAway["answer"] => {
  const m = /^(activate|hide)=(asked|refused|gone)$/m.exec(text?.trim() ?? "");
  return m !== null && m[1] === call ? (m[2] as FrontAway["answer"]) : null;
};

export type FrontIo = { call(call: FrontCall, pid: number | null): Promise<string | null>; now(): number; sleep(ms: number): Promise<void>; stopped(): boolean };

/** The step between the attach to the test Chrome's page and the watcher's start. beforePid: the front app before the spawn (0: none; null: no read). */
export async function frontAway(io: FrontIo, beforePid: number | null, chromePid: number): Promise<FrontAway> {
  const start = io.now();
  const out: FrontAway = { before: beforePid ? "app" : "none", tookFront: false, left: false, cameBack: false, how: "none", asks: 0, answer: null, ms: 0 };
  const other = (pid: number | null): boolean => pid !== null && pid !== 0 && pid !== chromePid;
  let front: number | null = null;
  for (const until = start + FRONT_TAKE_MS; !io.stopped();) {
    front = frontPidOf(await io.call("front", null));
    if (front === chromePid) { out.tookFront = true; break; }
    if (io.now() >= until) break;
    await io.sleep(FRONT_POLL_MS);
  }
  if (out.tookFront) {
    // With no app to give the front to (none in front before the spawn, or it quit since), or after FRONT_ASKS
    // activations that did not move the front, hiding the test Chrome lets macOS choose the next app. That a later
    // Page.bringToFront unhides the test Chrome is assumed: a Mac-run point.
    const ways = new Set<"activate" | "hide">();
    let askedAt = 0, hidden = false;
    const ask = async (hide: boolean): Promise<void> => {
      out.asks++;
      askedAt = io.now();
      if (!hide) {
        const a = answerOf(await io.call("activate", beforePid), "activate");
        if (a !== "gone") { ways.add("activate"); out.answer = a; return; }
      }
      hidden = true;
      ways.add("hide");
      out.answer = answerOf(await io.call("hide", chromePid), "hide");
    };
    for (const until = io.now() + FRONT_LEAVE_MS; !io.stopped();) {
      const late = io.now() >= until, due = out.asks === 0 || io.now() - askedAt >= FRONT_ASK_MS;
      if ((due && (out.asks < FRONT_ASKS || !hidden)) || (late && !hidden)) await ask(hidden || !beforePid || out.asks >= FRONT_ASKS || late);
      front = frontPidOf(await io.call("front", null));
      if (other(front) || late) break;
      await io.sleep(FRONT_POLL_MS);
    }
    out.how = ways.size === 2 ? "activate+hide" : ways.has("activate") ? "activate" : ways.has("hide") ? "hide" : "none";
  }
  if (other(front) && !io.stopped()) {
    await io.sleep(FRONT_SETTLE_MS);
    if (!other(frontPidOf(await io.call("front", null)))) out.cameBack = true;
    else out.left = true;
  }
  out.ms = io.now() - start;
  return out;
}

function frontAwayBad(v: unknown): boolean {
  if (v === null) return false;
  if (typeof v !== "object" || Array.isArray(v)) return true;
  const o = v as Record<string, unknown>;
  return JSON.stringify(Object.keys(o)) !== JSON.stringify(FRONT_AWAY_KEYS) || (o.before !== "app" && o.before !== "none")
    || typeof o.tookFront !== "boolean" || typeof o.left !== "boolean" || typeof o.cameBack !== "boolean" || !["activate", "hide", "activate+hide", "none"].includes(o.how as string)
    || !Number.isSafeInteger(o.asks) || !(o.answer === null || ["asked", "refused", "gone"].includes(o.answer as string)) || !Number.isSafeInteger(o.ms);
}

export const WORDS = {
  pid: ["before", "took", "from", "back", "asked", "refused", "gone", "press-pid"],
  pids: ["agents"],
  num: ["press-ms", "press-layer", "cmd-ms", "after-ms", "asks", "n"],
  enum: ["own", "press", "press-edge", "press-policy", "cmd", "input", "win", "sent", "end", "ppid"],
  owner: ["press-owner"],
  bare: ["watch"],
} as const;
const ENUM_RE = /^[a-z+-]{1,20}$/;
/** The watcher writes a window owner's bundle id only when it is Apple's; else app. */
const OWNER_RE = /^(?:app|com\.apple\.[A-Za-z0-9.-]{1,80})$/;

export type Words = Record<string, string | number | boolean>;
export function wordsOf(text: string, chromePid: number): Words {
  const out: Words = {};
  for (const word of text.split(" ")) {
    const i = word.indexOf("=");
    if (i < 0) { if ((WORDS.bare as readonly string[]).includes(word)) out[word] = true; continue; }
    const k = word.slice(0, i), v = word.slice(i + 1);
    if (k in out) continue;
    if ((WORDS.pid as readonly string[]).includes(k) && /^[0-9]{1,9}$/.test(v)) out[k] = Number(v) === chromePid ? "test-chrome" : "app";
    else if ((WORDS.pids as readonly string[]).includes(k) && /^(?:none|[0-9]{1,9}(?:,[0-9]{1,9}){0,63})$/.test(v)) out[k] = v === "none" ? v : v.split(",").map((p) => (Number(p) === chromePid ? "test-chrome" : "app")).join(",");
    else if ((WORDS.num as readonly string[]).includes(k) && /^[0-9]{1,9}$/.test(v)) out[k] = Number(v);
    else if ((WORDS.enum as readonly string[]).includes(k) && ENUM_RE.test(v)) out[k] = v;
    else if ((WORDS.owner as readonly string[]).includes(k) && OWNER_RE.test(v)) out[k] = v;
  }
  return out;
}

export type Take = {
  atMs: number; kind: "timer" | "operator"; fireDelayMs: number | null; own: string | null;
  press: string | null; pressEdge: string | null; pressMs: number | null; pressClass: "test-chrome" | "dock" | "other" | "unknown" | null; pressLayer: number | null;
  pressOwner: string | null; pressPolicy: string | null;
  cmd: string | null; cmdMs: number | null; back: { afterMs: number; asks: number } | null; refused: boolean;
};

function pressClassOf(kv: Record<string, string>, chromePid: number): Take["pressClass"] {
  if (kv.press === undefined) return null;
  if (kv["press-pid"] !== undefined && Number(kv["press-pid"]) === chromePid) return "test-chrome";
  if (kv.press === "dock") return "dock";
  return kv.press === "unknown" ? "unknown" : "other";
}

const int = (v: string | undefined): number | null => (v !== undefined && /^[0-9]{1,9}$/.test(v) ? Number(v) : null);
const word = (v: string | undefined): string | null => (v !== undefined && ENUM_RE.test(v) ? v : null);
const ownerWord = (v: string | undefined): string | null => (v !== undefined && OWNER_RE.test(v) ? v : null);

export type FireRow = { atMs: number; state: "taken" | "already-front" | "none" };

export function pairAll(t0: number, fires: readonly number[], lines: readonly WatchLine[], chromePid: number): { takes: Take[]; fires: FireRow[] } {
  const takes: Take[] = [], claimed = new Set<number>();
  lines.forEach((l, i) => {
    if (l.kv.took === undefined) return;
    const fire = [...fires].reverse().find((f) => f <= l.t && l.t - f < PAIR_MS);
    const mine = fire !== undefined && !claimed.has(fire) ? fire : undefined;
    if (mine !== undefined) claimed.add(mine);
    let back: Take["back"] = null, refused = false;
    for (const n of lines.slice(i + 1)) {
      if (n.kv.took !== undefined) break;
      if (n.kv.back !== undefined && back === null) back = { afterMs: int(n.kv["after-ms"]) ?? -1, asks: int(n.kv.asks) ?? -1 };
      if (n.kv.refused !== undefined) refused = true;
    }
    takes.push({
      atMs: l.t - t0, kind: mine === undefined ? "operator" : "timer", fireDelayMs: mine === undefined ? null : l.t - mine, own: word(l.kv.own),
      press: word(l.kv.press), pressEdge: word(l.kv["press-edge"]), pressMs: int(l.kv["press-ms"]), pressClass: pressClassOf(l.kv, chromePid), pressLayer: int(l.kv["press-layer"]),
      pressOwner: ownerWord(l.kv["press-owner"]), pressPolicy: word(l.kv["press-policy"]),
      cmd: word(l.kv.cmd), cmdMs: int(l.kv["cmd-ms"]), back, refused,
    });
  });
  const rows = fires.map((f): FireRow => {
    if (claimed.has(f)) return { atMs: f - t0, state: "taken" };
    let inFront = false;
    for (const l of lines) {
      if (l.t > f) break;
      if (l.kv.took !== undefined) inFront = true;
      else if (l.kv.back !== undefined || l.kv.before !== undefined) inFront = false;
    }
    return { atMs: f - t0, state: inFront ? "already-front" : "none" };
  });
  return { takes, fires: rows };
}
export const pairTakes = (t0: number, fires: readonly number[], lines: readonly WatchLine[], chromePid: number): Take[] => pairAll(t0, fires, lines, chromePid).takes;

export type Summary = { takes: Take[]; fires: FireRow[]; counts: { timer: number; operator: number; kept: number; givenBack: number; refused: number; fireNoTake: number; fireAlreadyFront: number } };
export function summaryOf(takes: Take[], fires: FireRow[] = []): Summary {
  return { takes, fires, counts: {
    timer: takes.filter((t) => t.kind === "timer").length, operator: takes.filter((t) => t.kind === "operator").length,
    kept: takes.filter((t) => t.own !== null).length, givenBack: takes.filter((t) => t.back !== null).length, refused: takes.filter((t) => t.refused).length,
    fireNoTake: fires.filter((f) => f.state === "none").length, fireAlreadyFront: fires.filter((f) => f.state === "already-front").length,
  } };
}

export const RESULT_KEYS = ["harness", "version", "ok", "reason", "end", "twin", "platform", "minutes", "ms", "frontAway", "ready", "fires", "fireErrors", "log", "summary", "cleanup"] as const;
export type Result = {
  ok: boolean; reason: string | null; end: string; twin: boolean; platform: string; minutes: number; ms: number;
  frontAway: FrontAway | null; ready: { watch: boolean; input: string; hadFront: boolean } | null; fires: number[]; fireErrors: number;
  log: { ms: number; words: Words }[]; summary: Summary | null; cleanup: { chromeLeft: boolean; watcherLeft: boolean; folderRemoved: boolean; profileProcs: number } | null;
};
export function resultOf(r: Result): Record<string, unknown> {
  return { harness: HARNESS, version: VERSION, ok: r.ok, reason: r.reason, end: r.end, twin: r.twin, platform: r.platform, minutes: r.minutes, ms: r.ms, frontAway: r.frontAway, ready: r.ready, fires: r.fires, fireErrors: r.fireErrors, log: r.log, summary: r.summary, cleanup: r.cleanup };
}

export function checkResult(json: unknown, names: readonly string[]): string | null {
  const text = JSON.stringify(json);
  if (/[\/\\@]/.test(text)) return "a path, URL or address in the result";
  if (/https?:|file:|data:/i.test(text)) return "a URL in the result";
  for (const n of names) if (n.length >= 3 && text.includes(n)) return "a name of the box in the result";
  if (json !== null && typeof json === "object" && "frontAway" in json && frontAwayBad((json as { frontAway: unknown }).frontAway)) return "a frontAway field with more than its fixed words and numbers";
  return null;
}

export const xSocket = (display: number): string => `/tmp/.X11-unix/X${display}`;
export const xLock = (display: number): string => `/tmp/.X${display}-lock`;

/** The X files to remove after the harness's own Xvfb: only when the lock holds that Xvfb's pid (the X server writes it right-aligned, then a newline) and the Xvfb has ended. */
export function xFilesToRemove(display: number, ownPid: number, lockText: string | null, ended: boolean): string[] {
  if (!ended || lockText === null) return [];
  const m = /^ *([0-9]{1,10})\n?$/.exec(lockText);
  return m !== null && Number(m[1]) === ownPid ? [xSocket(display), xLock(display)] : [];
}
