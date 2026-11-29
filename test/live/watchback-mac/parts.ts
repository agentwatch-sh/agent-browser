// The pure parts of the Mac give-back watcher check (harness.ts; board ab-v16.79): the arguments, the seams of the Linux
// twin, the test Chrome's flags and page, the pairing of the watcher's took= lines with the harness's own fires, and the
// result (classes, numbers and fixed words only: no pid, app name, window name, URL or path).

import { reservedDisplay } from "../guard.ts";
import type { WatchLine } from "../../../src/watchback.ts";
export { LINUX_CHROMIUM, MAC_CHROME, OSASCRIPT, splitFrames } from "../mac-signin-window-probe/parts.ts";

export const HARNESS = "watchback-mac";
export const VERSION = 1;
/** The Mac Chrome's app bundle, which the watcher compares with its Chrome's pid (src/watchback.ts). */
export const MAC_BUNDLE = "/Applications/Google Chrome.app";
export const DEFAULT_MINUTES = 10, MAX_MINUTES = 15;
/** The time between two fires (a take of the front like a popup's), and how long after a fire a took= line is the fire's. */
export const FIRE_MS = 4000, PAIR_MS = 1000;
/** The time that the watcher has to print its ready line. */
export const READY_MS = 15_000;

/** The Linux twin's seams (Linux only; on the Mac they are not read). */
export const TWIN_ENV = "AB_WATCHBACK_HARNESS_TWIN_DISPLAY", WATCHER_ENV = "AB_WATCHBACK_HARNESS_WATCHER";
export const FIRE_ENV = "AB_WATCHBACK_HARNESS_FIRE_MS", LIMIT_ENV = "AB_WATCHBACK_HARNESS_LIMIT_MS";

export type Args = { minutes: number; out: string };
/** The arguments after the script name: `run [--minutes N] --out <folder>`; a refusal gives its reason. */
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

export type Seams = { twin: number | null; watcher: string | null; fireMs: number; limitMs: number | null };
/** The twin's seams from the environment. Only on Linux; elsewhere none. A bad one gives its refusal. */
export function seamsOf(platform: string, env: Readonly<Record<string, string | undefined>>): Seams | { error: string } {
  const none: Seams = { twin: null, watcher: null, fireMs: FIRE_MS, limitMs: null };
  if (platform !== "linux") return none;
  const names = [TWIN_ENV, WATCHER_ENV, FIRE_ENV, LIMIT_ENV];
  if (names.every((n) => env[n] === undefined)) return none;
  const twin = env[TWIN_ENV];
  if (twin === undefined || !/^[0-9]{1,4}$/.test(twin)) return { error: `${TWIN_ENV} must name a display: the seams need the twin` };
  const reserved = reservedDisplay(Number(twin), TWIN_ENV);
  if (reserved !== null) return { error: reserved };
  const watcher = env[WATCHER_ENV] ?? null;
  if (watcher !== null && !/^\/[^\0\n]+$/.test(watcher)) return { error: `${WATCHER_ENV} must be an absolute path` };
  const num = (name: string, lo: number, hi: number): number | null | "bad" => {
    const v = env[name];
    if (v === undefined) return null;
    return /^[0-9]{3,5}$/.test(v) && Number(v) >= lo && Number(v) <= hi ? Number(v) : "bad";
  };
  const fire = num(FIRE_ENV, 500, 60_000), limit = num(LIMIT_ENV, 1000, 60_000);
  if (fire === "bad" || limit === "bad") return { error: `${FIRE_ENV} and ${LIMIT_ENV} take a whole number of ms` };
  return { twin: Number(twin), watcher, fireMs: fire ?? FIRE_MS, limitMs: limit };
}

/** The test Chrome's flags: a new profile, the CDP pipe, one window with the local page, nothing else. */
export function chromeArgs(profile: string, pageUrl: string): string[] {
  return [`--user-data-dir=${profile}`, "--remote-debugging-pipe", "--use-mock-keychain", "--disable-breakpad", "--no-first-run", "--no-default-browser-check",
    "--window-position=120,120", "--window-size=900,640", pageUrl];
}

/** The operator's steps: what they do, and what the result must be. */
export const STEPS: readonly { id: string; do: string; result: string }[] = [
  { id: "a", do: "With another app in front, click on this test window.", result: "This window stays in front." },
  { id: "b", do: "Click this test Chrome's Dock icon (the second Chrome icon).", result: "This window stays in front." },
  { id: "c", do: "Press Cmd-Tab to this test Chrome.", result: "This window stays in front." },
  { id: "d", do: "Open Mission Control and click this test window.", result: "This window stays in front." },
  { id: "e", do: "Hold this test Chrome's Dock icon and choose its window in the menu.", result: "This window stays in front." },
  { id: "f", do: "Click in a Finder or TextEdit window, then wait for the next take of the front.", result: "The front comes back to that app at once." },
  { id: "g", do: "Type in TextEdit while the takes come.", result: "The typing stays in TextEdit." },
  { id: "h", do: "Press Cmd-S in TextEdit (or another Command key) just before a take of the front.", result: "The front comes back." },
];

/** The lines for the operator, as plain words (the page and the harness's stderr). */
export const stepLines = (): string[] => STEPS.map((s) => `${s.id}. ${s.do} Result: ${s.result}`);

/** The test page: the steps in plain words, no script, no network. */
export function pageHtml(minutes: number): string {
  const items = STEPS.map((s) => `<li><b>${s.do}</b> Result: ${s.result}</li>`).join("\n");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Give-back watcher check</title>
<body style="font: 18px/1.5 sans-serif; margin: 2em; max-width: 46em">
<h1>Give-back watcher check</h1>
<p>This window comes to the front by itself every ${FIRE_MS / 1000} seconds. The watcher must give the front back to your app, unless you did the switch yourself. The run lasts about ${minutes} minutes. Do each step once.</p>
<ol>
${items}
</ol></body></html>
`;
}

export const WORDS = {
  pid: ["agent", "before", "took", "from", "back", "asked", "refused", "gone", "press-pid"],
  num: ["press-ms", "press-layer", "cmd-ms", "after-ms", "asks", "n"],
  enum: ["own", "press", "press-edge", "cmd", "input", "win", "sent", "end", "ppid"],
  bare: ["watch"],
} as const;
const ENUM_RE = /^[a-z+-]{1,20}$/;

export type Words = Record<string, string | number | boolean>;
/** One log line's words, as classes: a pid is "test-chrome" or "app", a number stays, an enum stays; the rest is dropped. */
export function wordsOf(text: string, chromePid: number): Words {
  const out: Words = {};
  for (const word of text.split(" ")) {
    const i = word.indexOf("=");
    if (i < 0) { if ((WORDS.bare as readonly string[]).includes(word)) out[word] = true; continue; }
    const k = word.slice(0, i), v = word.slice(i + 1);
    if (k in out) continue;
    if ((WORDS.pid as readonly string[]).includes(k) && /^[0-9]{1,9}$/.test(v)) out[k] = Number(v) === chromePid ? "test-chrome" : "app";
    else if ((WORDS.num as readonly string[]).includes(k) && /^[0-9]{1,9}$/.test(v)) out[k] = Number(v);
    else if ((WORDS.enum as readonly string[]).includes(k) && ENUM_RE.test(v)) out[k] = v;
  }
  return out;
}

export type Take = {
  atMs: number; kind: "timer" | "operator"; fireDelayMs: number | null; own: string | null;
  press: string | null; pressEdge: string | null; pressMs: number | null; pressClass: "test-chrome" | "dock" | "other" | "unknown" | null; pressLayer: number | null;
  cmd: string | null; cmdMs: number | null; back: { afterMs: number; asks: number } | null; refused: boolean;
};

/** The class of the window under a press: the test Chrome's own pid, the Dock, or another app's. */
function pressClassOf(kv: Record<string, string>, chromePid: number): Take["pressClass"] {
  if (kv.press === undefined) return null;
  if (kv["press-pid"] !== undefined && Number(kv["press-pid"]) === chromePid) return "test-chrome";
  if (kv.press === "dock") return "dock";
  return kv.press === "unknown" ? "unknown" : "other";
}

const int = (v: string | undefined): number | null => (v !== undefined && /^[0-9]{1,9}$/.test(v) ? Number(v) : null);
const word = (v: string | undefined): string | null => (v !== undefined && ENUM_RE.test(v) ? v : null);

/**
 * Each took= line, as the harness's own fire (a fire less than PAIR_MS before it) or the operator's, with what the
 * watcher said of the press and the Command key, and whether the front came back before the next take. Times are ms
 * after `t0`.
 */
export function pairTakes(t0: number, fires: readonly number[], lines: readonly WatchLine[], chromePid: number): Take[] {
  const takes: Take[] = [];
  lines.forEach((l, i) => {
    if (l.kv.took === undefined) return;
    const fire = [...fires].reverse().find((f) => f <= l.t && l.t - f < PAIR_MS);
    let back: Take["back"] = null, refused = false;
    for (const n of lines.slice(i + 1)) {
      if (n.kv.took !== undefined) break;
      if (n.kv.back !== undefined && back === null) back = { afterMs: int(n.kv["after-ms"]) ?? -1, asks: int(n.kv.asks) ?? -1 };
      if (n.kv.refused !== undefined) refused = true;
    }
    takes.push({
      atMs: l.t - t0, kind: fire === undefined ? "operator" : "timer", fireDelayMs: fire === undefined ? null : l.t - fire, own: word(l.kv.own),
      press: word(l.kv.press), pressEdge: word(l.kv["press-edge"]), pressMs: int(l.kv["press-ms"]), pressClass: pressClassOf(l.kv, chromePid), pressLayer: int(l.kv["press-layer"]),
      cmd: word(l.kv.cmd), cmdMs: int(l.kv["cmd-ms"]), back, refused,
    });
  });
  return takes;
}

export type Summary = { takes: Take[]; counts: { timer: number; operator: number; kept: number; givenBack: number; refused: number } };
/** The takes and their counts: kept (the watcher left the test Chrome in front: own=), given back (the front came back). */
export function summaryOf(takes: Take[]): Summary {
  return { takes, counts: {
    timer: takes.filter((t) => t.kind === "timer").length, operator: takes.filter((t) => t.kind === "operator").length,
    kept: takes.filter((t) => t.own !== null).length, givenBack: takes.filter((t) => t.back !== null).length, refused: takes.filter((t) => t.refused).length,
  } };
}

export const RESULT_KEYS = ["harness", "version", "ok", "reason", "end", "twin", "platform", "minutes", "ms", "ready", "fires", "fireErrors", "log", "summary", "cleanup"] as const;
export type Result = {
  ok: boolean; reason: string | null; end: string; twin: boolean; platform: string; minutes: number; ms: number;
  ready: { watch: boolean; input: string; hadFront: boolean } | null; fires: number[]; fireErrors: number;
  log: { ms: number; words: Words }[]; summary: Summary | null; cleanup: { chromeLeft: boolean; watcherLeft: boolean; folderRemoved: boolean } | null;
};
/** The result JSON object, with its keys in order. */
export function resultOf(r: Result): Record<string, unknown> {
  return { harness: HARNESS, version: VERSION, ok: r.ok, reason: r.reason, end: r.end, twin: r.twin, platform: r.platform, minutes: r.minutes, ms: r.ms, ready: r.ready, fires: r.fires, fireErrors: r.fireErrors, log: r.log, summary: r.summary, cleanup: r.cleanup };
}

/** The reason that the result holds a forbidden text (a path, a URL, a word of `names`, a `/` or `@`), or null. */
export function checkResult(json: unknown, names: readonly string[]): string | null {
  const text = JSON.stringify(json);
  if (/[\/\\@]/.test(text)) return "a path, URL or address in the result";
  if (/https?:|file:|data:/i.test(text)) return "a URL in the result";
  for (const n of names) if (n.length >= 3 && text.includes(n)) return "a name of the box in the result";
  return null;
}
