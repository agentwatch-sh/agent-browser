// The give-back watcher of the Mac (board task ab-v16.27; the operator's answer ab-or9, 2026-11-06: "Give the front
// back at once"). Chrome can make the agent Chrome the front app by itself: a site's popup did on 2026-11-05 (5 to 25 ms
// until the check gave the front back), and so does the start (src/giveback.ts guards the start only). While the agent
// Chrome is the front app, the operator's keys go to it. So for as long as the agent Chrome runs, this watcher records
// the operator's front app and asks macOS to activate it again each time the agent Chrome takes the front, as the
// start's guard does. agent-browser's service runs it for its Mac Chrome (src/service/unit/mac-chrome.ts).
//
// It never fights the operator (the builder note of ab-or9). A take of the front is the operator's own, and the watcher
// leaves the agent Chrome in front until another app comes to the front, when at the take (OWN_MS):
//   click     a mouse press less than 1 s before was on a window of the agent Chrome or of the Dock (its icons and menus,
//             Mission Control, App Expose, the Cmd-Tab switcher): a click activates an app at the press. A press is
//             seen by AppKit's NSEvent.pressedMouseButtons (sampled every 25 ms) or by CoreGraphics' time since the last
//             mouse press of the HID system (a quick tap). Only at a new press and at a release, the owner of the window
//             under the cursor is read from CoreGraphics' window list (owner pid, layer and bounds: no Screen Recording
//             right). A pop-up menu window (layer 101) whose owner has the bundle id com.apple.dock or
//             com.apple.dock.helper (exact) and the activation policy accessory or prohibited counts as the Dock's: the
//             Dock's own menu. A press or release on another window does not count: another app's, any other menu (a
//             regular app's, another accessory app's, a status item's, Control Center's), one of a process with no
//             NSRunningApplication, or one whose owner's bundle id or policy cannot be read. A release counts
//             only when its press began after the last front change of another app (the Dock acts at the release; a
//             drop on its icon). With no window list (win=no) every press counts.
//   command   the take is at most 300 ms (RELEASE_MS) after a release of the Command key, and the key is up: Cmd-Tab
//             activates at the release (NSEvent.modifierFlags, sampled every 25 ms)
//   front     a hold file give-back-hold-front.json in the state folder holds a time in the future
//   approval  a hold file give-back-hold-approval.json in the state folder holds a time in the future
//   start     no app was recorded yet: the agent Chrome was the front app when the watcher started
// Since board ab-v16.9.3 no part of agent-browser writes the two hold files: `front` and the CDP proxy, which wrote
// them, are gone. The script still reads them, unchanged, because the service's Mac watcher runs this same script.
// A click (by the same rule) during a take that the watcher is giving back makes that take the operator's too: it
// asks no more. The Command key does not: the agent Chrome is in front then. A press counts again at its release when
// that is on an agent or Dock window and the press began after the last front change (a drop on the agent's Dock
// icon). A counted press or Command release is spent when another app comes to the front; at the front's return after
// a take in which the watcher asked, a press that began before that take is spent, and so is a later one that a press
// or release on another app's window followed. Keys alone do not count: a person who types in their own app while a
// popup takes the front must get the front back at once, else their next keys go to the agent Chrome (the operator's
// reason). So a switch to the agent Chrome by anything but a click on an agent or Dock window or Cmd-Tab (Spotlight or
// a launcher with Return, a notification banner, Stage Manager) is given back once.
//
// How it runs: osascript (JavaScript for Automation, as the start guard: no compiled helper, no Apple Event, no System
// Events, no input) with watchBackArgs. It ends when its parent process is gone: getppid (only when its first value is
// that process: review-66b F), and an empty line every 250 ms on a pipe that only that process reads (review-66b E: the
// process keeps reading it). The script also looks the agent's pid up again every second.
//
// Log lines go to launches.log in the state folder, "<ISO time> watch-back <what>":
//   watch agent=PID before=PID parent=PID ppid=yes|no input=nsevent+cg|nsevent|cg win=yes|no    it watches (before=0: none yet)
//   took=PID from=PID [own=click|command|front|approval|start] [press=agent|dock|other|unknown press-ms=N
//             press-edge=down|up press-pid=N press-layer=N press-owner=ID|app press-policy=POLICY] [cmd=down|cmd-ms=N]
//             the agent Chrome took the front (own: left in front; press: the last mouse press or release seen less than
//             5 s ago, where it was, its age, and the owner pid, layer, bundle id and activation policy of the window
//             under it: the bundle id only when it begins with com.apple., else app; POLICY regular, accessory,
//             prohibited, none (no NSRunningApplication for the pid) or unknown (another value, or a read that threw:
//             the bundle id is then app); cmd: the Command key is down, or the age of its last release)
//   own=click after-ms=N             the operator clicked during a take that the watcher was giving back: it asks no more
//   asked=PID n=N sent=BOOL          one activation request for the app to give the front back to (3 for one take, 250 ms apart)
//   back=PID after-ms=N asks=N       that app is in front again
//   refused=PID asks=N               the 3 asks are spent: no more until the front leaves the agent Chrome
//   before=PID [after-ms=N]          another app came to the front: the app to give the front back to from then on
//   end=WHY                          the script's end: agent-gone, parent-gone, no-agent, no-input, usage, error

export const OSASCRIPT = "/usr/bin/osascript";
/**
 * A watcher that could not watch an agent Chrome (no input reading in JXA, no osascript, a script error): the service
 * starts no new one for the same Chrome before this time; for another Chrome, or after it, it does.
 */
export const WATCH_RETRY_MS = 10 * 60_000;

/**
 * The watcher (JXA). argv: the agent's app bundle path, the agent Chrome's pid, the pid of its parent process (the service)
 * and the state folder (for the hold files). Once it watches it prints one JSON line on standard output, {"watch": bool,
 * "before": pid, "bundle": id, "agent": pid, "input": "nsevent+cg"|"nsevent"|"cg"|"none"} (watch false: it ends; before 0:
 * no app to give the front back to yet). Then an empty line every 250 ms. It polls the front app every 25 ms, spinning
 * the run loop as the start guard does, and samples the person's input each poll (see the head of this file).
 */
export const WATCH_BACK_SCRIPT = String.raw`ObjC.import("AppKit");

const POLL_S = 0.025, RETRY_MS = 250, MAX_ASKS = 3, BEAT_POLLS = 10, LOOKUP_POLLS = 40, OWN_MS = 1000, RELEASE_MS = 300, MEASURE_MS = 5000, COMMAND = 1048576;
// Trap: kCGPopUpMenuWindowLevel. On macOS 27 the Dock's own menu (a secondary click or a hold on its icon) is a
// window at this layer of another process: com.apple.dock.helper, activation policy accessory (the Mac run of
// 2026-12-03).
const MENU_LAYER = 101, DOCK_MENU_IDS = ["com.apple.dock", "com.apple.dock.helper"];
// NSApplicationActivationPolicy's values, in order from 0.
const POLICIES = ["regular", "accessory", "prohibited"];
const NOWHERE = { who: "unknown", pid: 0, layer: 0, owner: "", policy: "" };
const HOLDS = [["front", "/give-back-hold-front.json"], ["approval", "/give-back-hold-approval.json"]];

// One step of the watcher: from its state, the time, the app in front (null: none for a moment; else its pid, and
// whether it is the agent Chrome), a hold in force at a new take (null, "front" or "approval"), whether the agent
// Chrome has quit and whether the app to give the front back to has quit, the next state and what to do. st.before:
// the app to give the front back to (0: none yet); st.took: when the take in progress began (null: no take); st.own:
// why that take is the operator's (null: the watcher gives it back); st.asks: the asks of that take; st.spent: no more
// asks for it; st.pressAt, st.pressWhere, st.pressPid, st.pressLayer, st.pressOwner, st.pressPolicy: the last mouse
// press or release and the window under it, and whether it was a press (down) or a release (up); st.hitAt: the last
// press or release that counts (on an agent or Dock window, or where unknown); st.clearedAt: the last front change of
// another app; st.cmdDown, st.cmdUpAt: the Command key now, and its last release.
function measure(st, now) {
  return (st.pressAt > 0 && now - st.pressAt <= MEASURE_MS ? " press=" + st.pressWhere + " press-ms=" + (now - st.pressAt) + " press-edge=" + st.pressEdge + (st.pressPid > 0 ? " press-pid=" + st.pressPid + " press-layer=" + st.pressLayer + " press-owner=" + st.pressOwner + " press-policy=" + st.pressPolicy : "") : "")
    + (st.cmdDown ? " cmd=down" : st.cmdUpAt > 0 && now - st.cmdUpAt <= MEASURE_MS ? " cmd-ms=" + (now - st.cmdUpAt) : "");
}

function step(st, now, front, hold, agentGone, beforeGone) {
  if (agentGone) return { st: st, end: "agent-gone" };
  if (front === null) return { st: st };
  if (front.agent) {
    if (st.took === null) {
      const own = st.before === 0 ? "start" : hold !== null ? hold : now - st.hitAt <= OWN_MS ? "click" : !st.cmdDown && now - st.cmdUpAt <= RELEASE_MS ? "command" : null;
      const took = Object.assign({}, st, { took: now, own: own, asks: 0, askedAt: 0, spent: false }), log = "took=" + front.pid + " from=" + st.before;
      if (own !== null) return { st: took, log: log + " own=" + own + measure(st, now) };
      if (beforeGone) return { st: Object.assign(took, { spent: true }), log: log + " gone=" + st.before + measure(st, now) };
      return { st: Object.assign(took, { asks: 1, askedAt: now }), log: log + measure(st, now), ask: true };
    }
    if (st.own !== null || st.spent) return { st: st };
    if (st.hitAt > st.took) return { st: Object.assign({}, st, { own: "click" }), log: "own=click after-ms=" + (now - st.took) };
    if (now - st.askedAt < RETRY_MS) return { st: st };
    if (st.asks >= MAX_ASKS) return { st: Object.assign({}, st, { spent: true }), log: "refused=" + st.before + " asks=" + st.asks };
    return { st: Object.assign({}, st, { asks: st.asks + 1, askedAt: now }), ask: true };
  }
  if (front.pid === st.before) {
    if (st.took === null) return { st: st };
    const gave = st.asks > 0, kept = gave && st.hitAt > st.took && (st.pressAt <= st.hitAt || st.pressWhere !== "other");
    return { st: Object.assign({}, st, { took: null, own: null, spent: false, hitAt: kept ? st.hitAt : 0, cmdUpAt: 0, clearedAt: gave ? st.took : now }), log: "back=" + st.before + " after-ms=" + (now - st.took) + " asks=" + st.asks };
  }
  // Another app is in front, which the operator (or macOS) chose: from now on it is the app to give the front back to.
  return { st: Object.assign({}, st, { before: front.pid, took: null, own: null, spent: false, hitAt: 0, cmdUpAt: 0, clearedAt: now }), log: "before=" + front.pid + (st.took === null ? "" : " after-ms=" + (now - st.took)) };
}

function run(argv) {
  const err = $.NSFileHandle.fileHandleWithStandardError, out = $.NSFileHandle.fileHandleWithStandardOutput;
  const write = (handle, line) => handle.writeData($(line + "\n").dataUsingEncoding($.NSUTF8StringEncoding));
  const log = (text) => write(err, new Date().toISOString() + " watch-back " + text);
  try {
    if (argv.length !== 4 || !/^\/.*[^\/]\.app$/.test(argv[0]) || !/^[1-9][0-9]{0,6}$/.test(argv[1]) || !/^[1-9][0-9]{0,6}$/.test(argv[2]) || !/^\/[^\n]*$/.test(argv[3])) { log("end=usage"); return; }
    const nil = (o) => o === undefined || o === null || (typeof o.isNil === "function" && o.isNil());
    const text = (o) => { if (nil(o)) return null; const v = ObjC.unwrap(o); return typeof v === "string" ? v : null; };
    const pathOf = (url) => (nil(url) ? null : text(url.URLByStandardizingPath.path));
    const pidOf = (app) => { if (nil(app)) return 0; const pid = app.processIdentifier; return typeof pid === "number" && pid > 0 ? pid : 0; };
    const bundle = pathOf($.NSURL.fileURLWithPath(argv[0]));
    const inBundle = (app) => bundle !== null && !nil(app) && pathOf(app.bundleURL) === bundle;
    const agentPid = Number(argv[1]), parentPid = Number(argv[2]), holdDir = argv[3];
    // The agent Chrome's own AppKit object (its isTerminated), and a look-up again every second: on 2026-11-06 the
    // object of a second Google Chrome instance did not say that it quit.
    const lookUp = () => $.NSRunningApplication.runningApplicationWithProcessIdentifier(agentPid);
    const agent = lookUp();
    // The person's input: AppKit's mouse buttons and Command key now (sampled each poll), and CoreGraphics' time since
    // the HID system's last mouse press (left 1, right 3, other 25), where the bridge has them.
    let ns = false, cg = null, cgImported = false;
    // Trap: JXA on macOS 27 gives NSUInteger values as decimal strings ("0"), and the string "0" is true in an if.
    const count = (v) => (typeof v === "number" ? v : typeof v === "string" && /^[0-9]+$/.test(v) ? Number(v) : NaN);
    const real = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
    try { ns = Number.isFinite(count($.NSEvent.pressedMouseButtons)) && Number.isFinite(count($.NSEvent.modifierFlags)); } catch (e) { ns = false; }
    try { ObjC.import("CoreGraphics"); cgImported = true; const since = (type) => $.CGEventSourceSecondsSinceLastEventType(1, type); const v = since(1); if (typeof v === "number" && v >= 0) cg = since; } catch (e) { cg = null; }
    const input = ns && cg ? "nsevent+cg" : ns ? "nsevent" : cg ? "cg" : "none";
    let win = false;
    try { const at = $.NSEvent.mouseLocation; win = ns && cgImported && typeof $.CGWindowListCopyWindowInfo === "function" && Number.isFinite(real(at.x)) && Number.isFinite(real(at.y)); } catch (e) { win = false; }
    const workspace = $.NSWorkspace.sharedWorkspace;
    // The app to give the front back to: its own AppKit object, so an activation goes to that process, never to a pid that another app took over.
    let before = workspace.frontmostApplication;
    let beforePid = pidOf(before);
    if (beforePid === agentPid) { beforePid = 0; before = null; }
    const isAgent = inBundle(agent), watches = isAgent && input !== "none";
    write(out, JSON.stringify({ watch: watches, before: beforePid, bundle: watches && beforePid ? text(before.bundleIdentifier) : null, agent: agentPid, input: input }));
    if (!isAgent) { log("end=no-agent"); return; }
    if (!watches) { log("end=no-input"); return; }
    // Its node process: getppid where JXA can import it (unistd) and its first value is that process; the pipe in any case.
    let ppid = null;
    try { ObjC.import("unistd"); if (typeof $.getppid === "function" && $.getppid() === parentPid) ppid = () => $.getppid(); } catch (e) { ppid = null; }
    log("watch agent=" + agentPid + " before=" + beforePid + " parent=" + parentPid + " ppid=" + (ppid ? "yes" : "no") + " input=" + input + " win=" + (win ? "yes" : "no"));
    const until = (file) => {
      try { const t = text($.NSString.stringWithContentsOfFileEncodingError(holdDir + file, $.NSUTF8StringEncoding, null)); const v = t === null ? null : JSON.parse(t); return v && typeof v.until === "number" ? v.until : 0; } catch (e) { return 0; }
    };
    const holdAt = (now) => { for (let i = 0; i < HOLDS.length; i++) if (now < until(HOLDS[i][1])) return HOLDS[i][0]; return null; };
    const where = () => {
      if (!win) return NOWHERE;
      try {
        const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17, 0)));
        const loc = $.NSEvent.mouseLocation, at = { x: real(loc.x), y: real(loc.y) };
        // Trap: Cocoa's y origin is the bottom of the main display, CoreGraphics' the top. Flip with the live
        // CGDisplayBounds height: NSScreen in an osascript with no NSApplication can stay stale after a display change.
        let height = 0;
        try { height = $.CGDisplayBounds($.CGMainDisplayID()).size.height; } catch (e) { height = 0; }
        if (!(height > 0)) height = $.NSScreen.screens.objectAtIndex(0).frame.size.height;
        if (!Array.isArray(list) || list.length === 0 || !Number.isFinite(at.x) || !Number.isFinite(at.y) || !(height > 0)) return NOWHERE;
        const y = height - at.y;
        let owner = 0, layer = 0;
        for (let i = 0; i < list.length; i++) {
          const b = list[i].kCGWindowBounds;
          if (b && at.x >= b.X && at.x < b.X + b.Width && y >= b.Y && y < b.Y + b.Height) { owner = list[i].kCGWindowOwnerPID; layer = list[i].kCGWindowLayer; break; }
        }
        if (typeof owner !== "number" || owner <= 0) return { who: "other", pid: 0, layer: 0, owner: "", policy: "" };
        if (typeof layer !== "number") layer = 0;
        let id = null, policy = "unknown";
        try {
          const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(owner);
          if (nil(app)) policy = "none";
          else { id = text(app.bundleIdentifier); policy = POLICIES[count(app.activationPolicy)] || "unknown"; }
        } catch (e) { id = null; policy = "unknown"; }
        const info = (who) => ({ who: who, pid: owner, layer: layer, owner: id !== null && /^com\.apple\.[A-Za-z0-9.-]{1,80}$/.test(id) ? id : "app", policy: policy });
        if (owner === agentPid) return info("agent");
        const docks = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.dock"), n = count(docks.count);
        if (!(n > 0)) return NOWHERE;
        for (let i = 0; i < n; i++) if (docks.objectAtIndex(i).processIdentifier === owner) return info("dock");
        return info(layer === MENU_LAYER && DOCK_MENU_IDS.indexOf(id) >= 0 && (policy === "accessory" || policy === "prohibited") ? "dock" : "other");
      } catch (e) { return NOWHERE; }
    };
    let st = { before: beforePid, took: null, own: null, asks: 0, askedAt: 0, spent: false, pressAt: 0, pressWhere: "", pressPid: 0, pressLayer: 0, pressOwner: "", pressPolicy: "", pressEdge: "down", hitAt: 0, clearedAt: 0, cmdDown: false, cmdUpAt: 0 };
    let buttons = false, cgAt = 0, cgReady = false, heldFrom = 0;
    for (let polls = 1; ; polls++) {
      // The run loop delivers AppKit's news of the front app; with no input source it returns at once.
      const spun = Date.now();
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(POLL_S));
      const rest = POLL_S - (Date.now() - spun) / 1000;
      if (rest > 0.002) $.NSThread.sleepForTimeInterval(rest);
      if (polls % BEAT_POLLS === 0) {
        // With no reader (the node process is gone) this write ends the watcher: SIGPIPE, or an error (caught below).
        write(out, "");
        if (ppid && ppid() !== parentPid) { log("end=parent-gone"); return; }
      }
      const now = Date.now();
      let pressAt = null, released = false;
      if (ns) {
        try {
          const b = count($.NSEvent.pressedMouseButtons) > 0, down = (count($.NSEvent.modifierFlags) & COMMAND) !== 0;
          if (b && !buttons) pressAt = now;
          released = !b && buttons;
          buttons = b;
          if (st.cmdDown && !down) st.cmdUpAt = now;
          st.cmdDown = down;
        } catch (e) { /* the next poll */ }
      }
      if (cg) {
        try {
          const s = Math.min(cg(1), cg(3), cg(25));
          if (s >= 0 && s < 86400) { const t = now - Math.round(s * 1000); if (cgReady && t > cgAt + 20) pressAt = t; cgAt = t; }
          cgReady = true;
        } catch (e) { /* the next poll */ }
      }
      const mark = (at, w, edge, counts) => { st.pressAt = at; st.pressEdge = edge; st.pressWhere = w.who; st.pressPid = w.pid; st.pressLayer = w.layer; st.pressOwner = w.owner; st.pressPolicy = w.policy; if (counts && w.who !== "other") st.hitAt = Math.max(st.hitAt, at); };
      if (pressAt !== null) { mark(pressAt, where(), "down", true); heldFrom = buttons ? pressAt : 0; }
      if (released) { mark(now, where(), "up", heldFrom > st.clearedAt); heldFrom = 0; }
      let agentGone = nil(agent) || !!agent.isTerminated;
      if (!agentGone && polls % LOOKUP_POLLS === 0) { const a = lookUp(); agentGone = nil(a) || !!a.isTerminated; }
      const app = workspace.frontmostApplication, pid = pidOf(app), isFront = pid === agentPid;
      const hold = isFront && st.took === null && st.before !== 0 ? holdAt(now) : null;
      const r = step(st, now, pid ? { pid: pid, agent: isFront } : null, hold, agentGone, !nil(before) && !!before.isTerminated);
      if (r.st.before !== st.before) before = app;
      st = r.st;
      if (r.log) log(r.log);
      if (r.ask) { const sent = before.activateWithOptions(0); log("asked=" + st.before + " n=" + st.asks + " sent=" + (sent === true || count(sent) > 0)); }
      if (r.end) { log("end=" + r.end); return; }
    }
  } catch (e) {
    log("end=error " + JSON.stringify(String(e)));
  }
}
`;

/** osascript's argv for the watcher: the constant script, then the bundle, the agent Chrome's pid, its node process's pid and the state folder. */
export function watchBackArgs(bundle: string, agentPid: number, parentPid: number, stateDir: string): string[] {
  if (!/^\/.*[^/]\.app$/.test(bundle) || /[\0\n]/.test(bundle)) throw new Error(`the give-back watcher needs an absolute app bundle path (/X.app): ${JSON.stringify(bundle)}`);
  for (const [what, pid] of [["the agent Chrome's pid", agentPid], ["its node process's pid", parentPid]] as const)
    if (!Number.isSafeInteger(pid) || pid < 1 || pid > 9_999_999) throw new Error(`the give-back watcher needs ${what}: ${pid}`);
  if (!stateDir.startsWith("/") || /[\0\n]/.test(stateDir)) throw new Error(`the give-back watcher needs an absolute state folder: ${JSON.stringify(stateDir)}`);
  return ["-l", "JavaScript", "-e", WATCH_BACK_SCRIPT, bundle, String(agentPid), String(parentPid), stateDir];
}

/** The watcher's ready line, or undefined when it is none. */
export function parseWatchReady(line: string): { watch: boolean; before: number; bundle: string | null; agent: number; input: string } | undefined {
  let v: unknown;
  try { v = JSON.parse(line); } catch { return undefined; }
  const o = v as { watch?: unknown; before?: unknown; bundle?: unknown; agent?: unknown; input?: unknown } | null;
  if (!o || typeof o !== "object" || typeof o.watch !== "boolean" || !Number.isSafeInteger(o.before) || (o.before as number) < 0 || !Number.isSafeInteger(o.agent)) return undefined;
  return { watch: o.watch, before: o.before as number, bundle: typeof o.bundle === "string" ? o.bundle : null, agent: o.agent as number, input: typeof o.input === "string" ? o.input : "none" };
}

/** One line of the watcher's log (launches.log): its time (ms since 1970), its text, and its words as keys ("took=1 from=2": { took: "1", from: "2" }). */
export type WatchLine = { t: number; text: string; kv: Record<string, string> };

/** The watcher's lines in a log ("<ISO time> watch-back <what>"); other lines are left out. */
export function parseWatchLines(text: string): WatchLine[] {
  return text.split("\n").flatMap((line) => {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) watch-back (.+)$/.exec(line);
    const t = m ? Date.parse(m[1]) : Number.NaN;
    if (!m || !Number.isFinite(t)) return [];
    const kv: Record<string, string> = {};
    for (const word of m[2].split(" ")) { const i = word.indexOf("="); if (i > 0) kv[word.slice(0, i)] ??= word.slice(i + 1); else if (word) kv[word] ??= ""; }
    return [{ t, text: m[2], kv }];
  });
}
