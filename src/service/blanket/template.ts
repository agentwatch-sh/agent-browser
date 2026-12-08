// The blanket template on the Mac (board ab-4wh.16; the design docs/superpowers/specs/2026-11-26-blanket-profile-mac-design.md,
// section 13.3; C12, the blanket profile on the Mac). Google Chrome on the Mac loads the receiver only through a person's
// "Load unpacked": it ignores --load-extension, it deletes a CDP load at its next start, and it turns off a packed CRX
// from outside the Chrome Web Store. So the operator loads the receiver once into the template, a profile at
// `<state>/blanket-template/profile`, and each blanket folder starts with a copy of two of its files:
// `Default/Preferences` and `Default/Secure Preferences`. Chrome protects the receiver's entry and developer mode with a
// MAC over the machine's id, a key's name and its value, not over the folder's path, so a copy keeps the load (the Mac
// check M2, 2026-11-26: two copies kept it; the entry and developer mode live only in Secure Preferences).
//
// - The set-up (the op `blanket_setup`, the operator's button `Set up agent template`): the blanket Chrome stops (its
//   folder stays), the package folder `<state>/agent-package-blanket` is written, the template folder is made new (mode
//   0700), and the set-up Chrome starts through `open -n` (no -g) with the agent Chrome's flags and an address proxy in
//   its closed mode, which answers each CONNECT 02: no request of a page passes it, so no site data comes into the
//   template (the traffic that bypasses the blanket Chrome's proxy or reaches the box's resolver without it does so here
//   too: C11, the blanket profile, "The limits, stated plainly"). As at a blanket start, a config whose chrome_args hold
//   a proxy switch fails the set-up, and a found set-up Chrome whose arguments lack the closed proxy's exact flags stops
//   (the review's C1). Every 5 s the service reads the template's files (a read that fails reads again 5 s later); when
//   they hold the load, it stops the set-up Chrome (Chrome writes its files at a clean exit) and reads them again:
//   `ready`. With no load in 10 minutes, or a set-up Chrome that closes first: one more read decides, else `failed`, with
//   the reason. A template that holds another extension than the receiver and Chrome's own refuses (the review's I1;
//   COMPONENT_LOCATIONS says why).
// - The copy: the two files, with no link followed and at most 8 MiB each, a JSON object each. Secure Preferences goes as
//   its bytes; the copy's Preferences gets the blanket folder's keys (unit.ts, sitePrefs), none of which Chrome protects,
//   and no extension key.
// - The off read: after a blanket start whose receiver did not say hello, the copy's receiver entry (as the off read of
//   the agent Chrome on the Mac): turned off, or no entry, deletes the template (`none`), also when the copy holds an
//   entry of another extension (board ab-4wh.19), and the operator sets it up again (a Chrome update can do this; the
//   research note of 2026-11-24).
// - The template stays at the daemon's `stop` and at `enabled: false`: it holds no site data. The service's start stops a
//   set-up Chrome that runs (no adoption) and reads the template's files.
// - It is also the Mac's agent template (the Mac profiles design, 5.1): each repo profile's folder starts with the same
//   copy, and a re-seat copies it again with `replace`. The sign-in act and the service's own tab open incognito windows
//   there, so the load also needs the operator's 'Allow in Incognito': the service's write of it does not hold on the Mac.

import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { errorKind } from "../lists/files.ts";
import { RECEIVER_ID } from "../package/pins.ts";
import { LAST_VERSION_MAX } from "../unit/access.ts";
import { BLANKET_PACKAGE_FOLDER, MAC_VERSION_RE } from "../unit/mac-chrome.ts";
import type { Procs } from "../unit/procs.ts";
import { sitePrefs } from "../unit/unit.ts";
import { removeBlanketFolder, type BlanketProxy } from "./chrome.ts";
import { aliveHeld, findMacMain, holdsFlags, mainsOn, stopHeld, type Held } from "./mac-start.ts";
import type { SharedPackageFolder } from "./package-folder.ts";
import { proxyFlags, proxySwitchRefusal } from "./proxy.ts";

export type TemplateState = "none" | "setting_up" | "ready" | "failed";

/** How often the set-up reads the template's files while its Chrome runs. */
export const SETUP_POLL_MS = 5_000;
/** The set-up's limit: the operator's Load unpacked within it. */
export const SETUP_WAIT_MS = 10 * 60_000;
/** After the files hold the load, the set-up Chrome runs this long before its stop (Chrome writes its files some seconds after a change). */
export const SETUP_SETTLE_MS = 2_000;
/** The set-up's name among the loaders of the Mac's one package folder (package-folder.ts). */
export const SETUP_LOADER = "template set-up";
/** The largest preference file that the copy and the reads take. */
export const PREFS_MAX_BYTES = 8 * 1024 * 1024;
/** The location of an unpacked extension in Chrome's extension settings (mojom::ManifestLocation::kUnpacked). */
export const UNPACKED = 4;
/**
 * The locations of Chrome's own extensions (mojom::ManifestLocation: kComponent 5, kExternalComponent 10). An entry of
 * another extension with any other location, or with none, makes the template unusable (fail closed; an extension's proxy
 * permission wins over the command line). An unpacked entry (4) names its folder by an absolute path, which the copy
 * keeps, so each blanket Chrome would load it. A packed entry's files are in the template's Default/Extensions/, which the
 * copy does not take: the rule refuses it, and an entry with no location, as a precaution (board ab-4wh.19).
 */
export const COMPONENT_LOCATIONS: readonly number[] = [5, 10];

/** The operator's sentences (C12, the blanket profile on the Mac). `folder`: the real absolute path of the package folder. */
export const TEMPLATE_TEXT = {
  none: (folder: string) => `The agent template is not set up on this Mac. Click Set up agent template in the Browser pane; in the Chrome window that opens on this Mac's screen, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder ${folder} (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'. Load no other extension there. The service closes that window when the extension is loaded.`,
  offLead: "Chrome turned the agent extension off in a copy of the agent template (a Chrome update can do this). ",
  settingUp: (folder: string) => `The set-up Chrome of the agent template is open on this Mac's screen: in it, open chrome://extensions, turn on Developer mode, click Load unpacked and choose the folder ${folder} (Command-Shift-G in that dialog takes a path), then click Details of the agent extension and turn on 'Allow in Incognito'. Load no other extension there. It closes when the extension is loaded, or after 10 minutes.`,
  failed: (reason: string) => `The set-up of the agent template did not finish: ${reason}. Click Set up agent template in the Browser pane to try again.`,
} as const;

/** The reasons of a failed set-up (C12). */
export const SETUP_REASON = {
  timeout: "the extension was not loaded in 10 minutes",
  folder: `the extension was not loaded from the folder ${BLANKET_PACKAGE_FOLDER}`,
  devOff: "Developer mode is off",
  incognito: "the extension has no access in Incognito",
  off: (reasons: readonly number[]) => `Chrome turned the extension off (disable reason${reasons.length > 1 ? "s" : ""} ${reasons.join(", ")})`,
  unread: "the template's preference files cannot be read",
  closed: "the set-up Chrome closed before the extension was loaded",
  start: (why: string) => `the set-up Chrome could not start (${why.replace(/[.\s]+$/, "")})`,
  /** The found set-up Chrome's arguments lack a flag of the closed proxy, or hold another proxy switch (it stops). */
  flags: "the set-up Chrome did not get its closed proxy's flags",
  /** The template holds an extension that is not the receiver nor one of Chrome's own (board ab-4wh.16, the review's I1). */
  other: `the template holds an extension that is not the agent extension; set it up again and load only the folder ${BLANKET_PACKAGE_FOLDER}`,
  package: (code: string) => `the folder ${BLANKET_PACKAGE_FOLDER} could not be written (${code})`,
} as const;

const NOT_SET_UP = "this Mac's agent template is not set up; the Browser pane gives the steps";

/** The reasons of a start on the Mac that the template refuses (C12). */
export const TEMPLATE_START = {
  none: NOT_SET_UP,
  settingUp: "the agent template's set-up runs",
  /** The copy's own read finds an extension that is not the receiver nor one of Chrome's own (the review's I1). */
  other: "the agent template holds an extension that is not the agent extension; the Browser pane gives the steps to set it up again",
  /** Each refusal of a repo profile's start (C12, the repo profiles on the Mac). */
  profile: NOT_SET_UP,
  /** A copy that the profile's folder does not take; the log line has the detail. */
  copy: "the copy of the agent template failed",
} as const;

/** What a profile's two files say of the receiver's load. */
export type LoadCheck = { ok: true } | { ok: false; why: "unread" | "other" | "none" | "folder" | "dev" | "incognito" | "off"; reasons?: number[] };

const obj = (x: unknown): Record<string, any> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, any> : null);

/** One preference file with no link followed: its bytes, null when it is not there, or an Error (a link, too big, unreadable). */
export function readPrefsFile(path: string): Buffer | null | Error { return readBounded(path, PREFS_MAX_BYTES); }

function readBounded(path: string, max: number): Buffer | null | Error {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : new Error(errorKind(e)); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return new Error("not a file");
    if (st.size > max) return new Error("too big");
    const b = Buffer.alloc(st.size);
    let at = 0;
    while (at < b.length) { const n = readSync(fd, b, at, b.length - at, at); if (n <= 0) break; at += n; }
    return b.subarray(0, at);
  } catch (e) { return new Error(errorKind(e)); }
  finally { closeSync(fd); }
}

/** A preference file as a JSON object: {} when it is not there, null when it cannot be read or is no JSON object. */
function readPrefs(path: string): Record<string, any> | null {
  const b = readPrefsFile(path);
  if (b === null) return {};
  if (b instanceof Error) return null;
  try { return obj(JSON.parse(b.toString("utf8"))); } catch { return null; }
}

/** The disable reasons of an entry: Chrome writes a list (or an old number, a bit set); [] when none. */
export function disableReasons(entry: Record<string, any>): number[] {
  const r = entry.disable_reasons;
  if (Array.isArray(r)) return r.filter((n) => Number.isSafeInteger(n) && n !== 0);
  if (Number.isSafeInteger(r) && r !== 0) return [r as number];
  return [];
}

/** A profile's two preference files as JSON objects (a file that is not there gives {}), or null when either cannot be read. */
function readBoth(profile: string): { secure: Record<string, any>; prefs: Record<string, any> } | null {
  const secure = readPrefs(join(profile, "Default", "Secure Preferences")), prefs = readPrefs(join(profile, "Default", "Preferences"));
  return secure === null || prefs === null ? null : { secure, prefs };
}

/** The receiver's entry: from Secure Preferences when that file holds it, else from Preferences; null when neither does. */
function receiverEntry(f: { secure: Record<string, any>; prefs: Record<string, any> }): Record<string, any> | null {
  const from = (o: Record<string, any>) => obj(obj(obj(o.extensions)?.settings)?.[RECEIVER_ID]);
  return from(f.secure) ?? from(f.prefs);
}

/**
 * The off read of a profile (C12): true when Chrome turned the receiver off there (a disable reason) or the profile holds
 * no receiver entry. Only the receiver's entry decides: an entry of another extension changes nothing here (board
 * ab-4wh.19; checkLoad refuses such an entry before it reads the receiver's). Files that cannot be read give false.
 */
export function receiverOffIn(profile: string): boolean {
  const files = readBoth(profile);
  if (!files) return false;
  const entry = receiverEntry(files);
  return !entry || disableReasons(entry).length > 0;
}

/**
 * The receiver's load in `profile`: its entry from `Default/Secure Preferences` when that file holds it, else from
 * `Default/Preferences` (as C12's access check reads them), and developer mode the same way. The load holds when the
 * entry has no disable reason, its `path` names `packageFolder` (by real path; any case when `foldCase`, the Mac's disk),
 * its `location` is 4 (unpacked), developer mode is true, and the entry's `incognito` is true (the operator's 'Allow in
 * Incognito': the service's write of it does not hold on the Mac; the Mac profiles design, 5.1). Any other extension's
 * entry, in either file, whose `location` is not one of Chrome's own (COMPONENT_LOCATIONS), or that has none, refuses the
 * profile (`other`): Secure Preferences cannot be edited (its MACs). The off read (receiverOffIn) does not use this check.
 */
export function checkLoad(profile: string, packageFolder: string, foldCase = process.platform === "darwin"): LoadCheck {
  const files = readBoth(profile);
  if (!files) return { ok: false, why: "unread" };
  const { secure, prefs } = files;
  for (const o of [secure, prefs]) {
    for (const [id, e] of Object.entries(obj(obj(o.extensions)?.settings) ?? {})) {
      if (id === RECEIVER_ID) continue;
      const loc = obj(e)?.location;
      if (!Number.isSafeInteger(loc) || !COMPONENT_LOCATIONS.includes(loc as number)) return { ok: false, why: "other" };
    }
  }
  const entry = receiverEntry(files);
  if (!entry) return { ok: false, why: "none" };
  const reasons = disableReasons(entry);
  if (reasons.length) return { ok: false, why: "off", reasons };
  const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };
  const a = typeof entry.path === "string" ? real(entry.path) : null, b = real(packageFolder);
  const same = a !== null && b !== null && (a === b || (foldCase && a.toLowerCase() === b.toLowerCase()));
  if (!same || entry.location !== UNPACKED) return { ok: false, why: "folder" };
  const ui = (o: Record<string, any>) => obj(obj(o.extensions)?.ui);
  const dev = ui(secure)?.developer_mode ?? ui(prefs)?.developer_mode;
  if (dev !== true) return { ok: false, why: "dev" };
  return entry.incognito === true ? { ok: true } : { ok: false, why: "incognito" };
}

/** Write `data` as a new file at `path` (mode 0600, no link followed, it must not be there). */
function writeNew(path: string, data: Buffer | string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { const b = typeof data === "string" ? Buffer.from(data) : data; let at = 0; while (at < b.length) at += writeSync(fd, b, at, b.length - at); }
  finally { closeSync(fd); }
}

const COPY_TEMP = /^\.(?:Secure Preferences|Preferences)\.[0-9a-f]{12}\.tmp$/;

/** The two renames are not one step: a rename that fails after the first leaves the new Secure Preferences. */
function writePair(profile: string, files: readonly (readonly [string, Buffer | string])[], o: { replace: boolean; rename: (from: string, to: string) => void }): void {
  const dir = join(profile, "Default");
  for (const p of [profile, dir]) if (!lstatSync(p).isDirectory()) throw new Error(`${p} is a link or not a folder`);
  for (const name of readdirSync(dir)) {
    if (!COPY_TEMP.test(name)) continue;
    try { const st = lstatSync(join(dir, name)); if (st.isFile() || st.isSymbolicLink()) unlinkSync(join(dir, name)); } catch {}
  }
  for (const [name] of files) {
    const path = join(dir, name);
    let st;
    try { st = lstatSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; throw e; }
    if (!o.replace) throw new Error(`${path} is there`);
    if (!st.isFile() && !st.isSymbolicLink()) throw new Error(`${path} is not a file`);
  }
  const temps: string[] = [], renamed: string[] = [];
  try {
    for (const [name, data] of files) {
      const tmp = join(dir, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
      const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      temps.push(tmp);
      try {
        const b = typeof data === "string" ? Buffer.from(data) : data;
        let at = 0;
        while (at < b.length) at += writeSync(fd, b, at, b.length - at);
        fsyncSync(fd);
      } finally { closeSync(fd); }
    }
    files.forEach(([name], i) => { o.rename(temps[i], join(dir, name)); renamed.push(join(dir, name)); });
  } catch (e) {
    for (const p of [...temps.slice(renamed.length), ...(o.replace ? [] : renamed)]) { try { unlinkSync(p); } catch {} }
    throw e;
  }
  try { const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY); try { fsyncSync(fd); } finally { closeSync(fd); } } catch {}
}

export type TemplateDeps = {
  /** The state folder. */
  state: string;
  procs: Pick<Procs, "pids" | "holds" | "cmdline" | "stat" | "exe">;
  /** The set-up Chrome's app and arguments for the template's profile with `extra` (unit.ts, macBlanketLaunch); throws the start's error. */
  launch: (profile: string, extra: readonly string[]) => { app: { bundle: string }; args: string[]; chromeArgs: readonly string[] } | null;
  /** `open -n` (no -g when `front`) of the app (the unit's MacStart). */
  open: (bundle: string, args: string[], o: { front: boolean }) => Promise<number | null>;
  /** The Mac's one folder of the agent package (package-folder.ts): the set-up loads it from its start to its end. */
  pkg: Pick<SharedPackageFolder, "beforeStart" | "ended">;
  /** The address proxy in its closed mode (proxy.ts, `closed`). */
  proxy: BlanketProxy;
  log: (line: string) => void;
  kill: (pid: number, sig: NodeJS.Signals) => void;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Tests only: the limits above, and the rename of the copy's files. */
  pollMs?: number;
  waitMs?: number;
  settleMs?: number;
  foldCase?: boolean;
  rename?: (from: string, to: string) => void;
};

/** The blanket template: its state, its set-up, the copy of its two files and the off read of a copy. */
export class BlanketTemplate {
  readonly root: string;
  readonly profile: string;
  /** `<state>/agent-package-blanket`: the folder of the operator's Load unpacked. */
  readonly packageFolder: string;
  private readonly d: TemplateDeps;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readyNow = false;
  private settingUp: Promise<void> | null = null;
  private failure = "";
  /** The template went at an off read of a copy: the `none` sentence starts with its lead. */
  private offLead = false;
  private child: Held | null = null;
  private closed = false;
  private gen = 0;

  constructor(d: TemplateDeps) {
    this.d = d;
    this.root = join(d.state, "blanket-template");
    this.profile = join(this.root, "profile");
    this.packageFolder = join(d.state, BLANKET_PACKAGE_FOLDER);
    this.clock = d.clock ?? (() => performance.now());
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }));
    this.refresh();
  }

  private get marker(): string { return `--user-data-dir=${this.profile}`; }

  /** Read the template's files again: it is ready when they hold the load. */
  refresh(): boolean {
    this.readyNow = checkLoad(this.profile, this.packageFolder, this.d.foldCase).ok;
    return this.readyNow;
  }

  /** status's `blanket_template`. */
  state(): TemplateState {
    if (this.settingUp) return "setting_up";
    if (this.readyNow) return "ready";
    return this.failure ? "failed" : "none";
  }

  /** The reason of a blanket start that the template refuses now, or null (the template is ready). */
  startRefusal(): string | null {
    if (this.settingUp) return TEMPLATE_START.settingUp;
    return this.readyNow ? null : TEMPLATE_START.none;
  }

  /** The operator's sentences: while it is set up, after a failed set-up, and with no template while a local item has a blanket approval. */
  notes(blanketWanted: boolean): string[] {
    const s = this.state();
    if (s === "setting_up") return [TEMPLATE_TEXT.settingUp(this.packageFolder)];
    if (s === "failed") return [TEMPLATE_TEXT.failed(this.failure)];
    if (s === "none" && blanketWanted) return [`${this.offLead ? TEMPLATE_TEXT.offLead : ""}${TEMPLATE_TEXT.none(this.packageFolder)}`];
    return [];
  }

  // ------------------------------------------------------------------ the copy and the off read

  /** One more at each set-up's begin: a copy's template is gone when the generation changed since the copy. */
  generation(): number { return this.gen; }

  profileRefusal(): string | null {
    return this.settingUp || !this.readyNow ? TEMPLATE_START.profile : null;
  }

  /** The template profile's `Last Version` in the form a.b.c.d, or null: a new copy's version for the quiet start (the Mac profiles design, 5.1). */
  lastVersion(): string | null {
    const b = readBounded(join(this.profile, "Last Version"), LAST_VERSION_MAX);
    if (b === null || b instanceof Error) return null;
    const v = b.toString("utf8").trim();
    return MAC_VERSION_RE.test(v) ? v : null;
  }

  /**
   * Copy the template's two files into `profile/Default` (the new blanket folder's; `Default` is there and empty) and
   * write the blanket folder's keys into the copy's Preferences. Throws an Error whose message is the start's reason.
   */
  copyInto(profile: string, downloads: string, o: { replace?: boolean; who?: "blanket" | "profile" } = {}): void {
    const forProfile = o.who === "profile";
    const why = forProfile ? this.profileRefusal() : this.startRefusal();
    if (why) throw new Error(why);
    // The copy's own read (the review's I1): a template that holds another extension, or no longer holds the load, is
    // copied into no folder.
    const r = checkLoad(this.profile, this.packageFolder, this.d.foldCase);
    if (!r.ok) {
      this.readyNow = false;
      if (r.why === "other") this.fail(SETUP_REASON.other);
      throw new Error(forProfile ? TEMPLATE_START.profile : r.why === "other" ? TEMPLATE_START.other : TEMPLATE_START.none);
    }
    const read = (name: string) => {
      const b = readPrefsFile(join(this.profile, "Default", name));
      let json: Record<string, any> | null = null;
      if (Buffer.isBuffer(b)) { try { json = obj(JSON.parse(b.toString("utf8"))); } catch {} }
      if (!Buffer.isBuffer(b) || !json) {
        const text = `the agent template's ${name} ${b === null ? "cannot be read (ENOENT)" : b instanceof Error ? `cannot be read (${b.message})` : "is not a JSON object"}`;
        this.d.log(`blanket: ${text}`);
        throw new Error(forProfile ? TEMPLATE_START.profile : text);
      }
      return { b, json };
    };
    const secure = read("Secure Preferences"), prefs = read("Preferences");
    try {
      writePair(profile, [["Secure Preferences", secure.b], ["Preferences", `${JSON.stringify(sitePrefs(prefs.json, downloads))}\n`]], { replace: o.replace === true, rename: this.d.rename ?? renameSync });
    } catch (e) {
      this.d.log(`blanket: the copy of the agent template failed (${(e as Error).message ?? errorKind(e)})`);
      throw new Error(TEMPLATE_START.copy);
    }
  }

  /**
   * The off read of a copy (C12): Chrome turned the receiver off there, or the copy holds no entry, also when the copy holds
   * an entry of another extension (board ab-4wh.19). A file that cannot be read gives no off read (false).
   */
  offRead(profile: string): boolean {
    return receiverOffIn(profile);
  }

  /** After an off read: the template goes, and the operator sets it up again. */
  markOff(): void {
    this.d.log("blanket: Chrome turned the agent extension off in a copy of the blanket template; the template is deleted, and the Browser pane gives the steps to set it up again");
    removeBlanketFolder(this.root, this.d.log);
    this.readyNow = false;
    this.failure = "";
    this.offLead = true;
  }

  // ------------------------------------------------------------------ the set-up

  /**
   * The op `blanket_setup`: the set-up runs after the answer. `stopBlanket` stops the blanket Chrome first (its folder
   * stays). While a set-up runs, another changes nothing.
   */
  setup(stopBlanket: () => Promise<void>): void {
    if (this.settingUp || this.closed) return;
    this.gen++;
    this.failure = ""; this.offLead = false;
    const run = this.run(stopBlanket).catch((e) => this.fail(SETUP_REASON.start(String((e as Error).message ?? e))));
    this.settingUp = run.finally(() => { this.settingUp = null; });
  }

  /** The set-up that runs, if any (tests and the service's stop). */
  running(): Promise<void> | null { return this.settingUp; }

  private fail(reason: string): void {
    this.failure = reason;
    this.readyNow = false;
    this.d.log(`blanket: the set-up of the blanket template did not finish: ${reason}`);
  }

  private async run(stopBlanket: () => Promise<void>): Promise<void> {
    this.d.log("blanket: the set-up of the blanket template begins");
    await stopBlanket();
    if (this.closed) return;
    await this.stopOthers();
    try { this.d.pkg.beforeStart(SETUP_LOADER); }
    catch (e) { const c = (e as NodeJS.ErrnoException).code; return this.fail(SETUP_REASON.package(typeof c === "string" ? c : (e as Error).message)); }
    try { await this.inFolder(); } finally { this.d.pkg.ended(SETUP_LOADER); }
  }

  private async inFolder(): Promise<void> {
    // The template folder, new and empty, with the blanket folder's keys and no extension key.
    if (!removeBlanketFolder(this.root, this.d.log)) return this.fail(SETUP_REASON.start("the old template folder could not be deleted"));
    this.readyNow = false;
    const downloads = join(this.root, "Downloads");
    try {
      for (const dir of [this.root, this.profile, join(this.profile, "Default"), downloads]) mkdirSync(dir, { mode: 0o700 });
      writeNew(join(this.profile, "Default", "Preferences"), `${JSON.stringify(sitePrefs({}, downloads))}\n`);
    } catch (e) { return this.fail(SETUP_REASON.start(`the template folder could not be made: ${errorKind(e)}`)); }
    let port: number;
    try { port = await this.d.proxy.start(); }
    catch (e) { await this.stopProxy(); return this.fail(SETUP_REASON.start(`the closed proxy could not start: ${errorKind(e)}`)); }
    try { await this.chrome(port); }
    finally { await this.stopChrome(); await this.stopProxy(); }
  }

  /** The set-up Chrome: its start, the reads of the template's files, and the end. */
  private async chrome(port: number): Promise<void> {
    // The set-up Chrome's arguments are the blanket Chrome's (the review's C1): the config's chrome_args come after the
    // closed proxy's flags, so a proxy switch there would win; the set-up refuses it, before the start and at the late read.
    let launch;
    try { const pre = this.d.launch(this.profile, []); const refused = pre ? proxySwitchRefusal(pre.chromeArgs) : null; if (refused) return this.fail(SETUP_REASON.start(refused)); }
    catch (e) { return this.fail(SETUP_REASON.start((e as Error).message)); }
    const flags = proxyFlags(port);
    try { launch = this.d.launch(this.profile, flags); }
    catch (e) { return this.fail(SETUP_REASON.start((e as Error).message)); }
    if (!launch) return this.fail(SETUP_REASON.start("the agent browser is not on the Mac"));
    const late = proxySwitchRefusal(launch.chromeArgs);
    if (late) return this.fail(SETUP_REASON.start(late));
    const code = await this.d.open(launch.app.bundle, launch.args, { front: true });
    if (code !== 0) return this.fail(SETUP_REASON.start(`open exited ${code === null ? "with no code" : `with ${code}`}`));
    const found = await findMacMain({ procs: this.d.procs, marker: this.marker, bundle: launch.app.bundle, what: "template's profile", clock: this.clock, sleep: this.sleep });
    // A start that found no one Chrome of the app stops each Chrome on the template's profile (fail closed).
    if ("error" in found) { await this.stopOthers(); return this.fail(SETUP_REASON.start(found.error)); }
    this.child = found;
    // The flags check (the review's C1): a set-up Chrome without the closed proxy's exact flags never runs.
    if (!holdsFlags(this.d.procs.cmdline(found.pid), flags)) {
      this.d.log(`blanket: the set-up Chrome (pid ${found.pid}) did not get its closed proxy's flags; it stops`);
      await this.stopChrome();
      await this.stopOthers();
      return this.fail(SETUP_REASON.flags);
    }
    this.d.log(`blanket: the set-up Chrome of the blanket template runs (pid ${found.pid}); its closed proxy refuses each connection`);
    const end = this.clock() + (this.d.waitMs ?? SETUP_WAIT_MS);
    for (;;) {
      if (this.closed) return;
      const r = checkLoad(this.profile, this.packageFolder, this.d.foldCase);
      if (r.ok) {
        await this.sleep(this.d.settleMs ?? SETUP_SETTLE_MS);
        await this.stopChrome();
        return this.finish(true);
      }
      if (!aliveHeld(this.d.procs, this.child)) { this.child = null; return this.finish(false, SETUP_REASON.closed); }
      if (this.clock() >= end) { await this.stopChrome(); return this.finish(false, SETUP_REASON.timeout); }
      await this.sleep(this.d.pollMs ?? SETUP_POLL_MS);
    }
  }

  /** After the set-up Chrome's end: the files decide; `why` is the reason when they hold no entry. */
  private finish(loaded: boolean, why: string = SETUP_REASON.timeout): void {
    const r = checkLoad(this.profile, this.packageFolder, this.d.foldCase);
    if (r.ok) { this.readyNow = true; this.failure = ""; this.d.log("blanket: the blanket template is ready"); return; }
    const reason = r.why === "unread" ? SETUP_REASON.unread : r.why === "other" ? SETUP_REASON.other : r.why === "off" ? SETUP_REASON.off(r.reasons ?? []) : r.why === "folder" ? SETUP_REASON.folder : r.why === "dev" ? SETUP_REASON.devOff : r.why === "incognito" ? SETUP_REASON.incognito : loaded ? SETUP_REASON.unread : why;
    this.fail(reason);
  }

  private async stopChrome(): Promise<void> {
    const c = this.child;
    this.child = null;
    if (c) await stopHeld({ procs: this.d.procs, kill: this.d.kill, c, marker: this.marker, clock: this.clock, sleep: this.sleep });
  }

  private async stopProxy(): Promise<void> {
    try { await this.d.proxy.stop(); } catch (e) { this.d.log(`blanket: the closed proxy did not stop cleanly (${errorKind(e)})`); }
  }

  /** Stop each Chrome on the template's profile that this service does not hold (no adoption). */
  private async stopOthers(): Promise<boolean> {
    let stopped = false;
    for (const pid of mainsOn(this.d.procs, this.marker)) {
      if (pid === this.child?.pid) continue;
      if (await stopHeld({ procs: this.d.procs, kill: this.d.kill, c: { pid, start: this.d.procs.stat(pid)?.start ?? null }, marker: this.marker, clock: this.clock, sleep: this.sleep })) {
        this.d.log(`blanket: stopped a Chrome on the blanket template's profile that the service did not hold (pid ${pid})`);
        stopped = true;
      }
    }
    return stopped;
  }

  /** The service's start: a set-up Chrome of an earlier run stops (no adoption); the template's files are read. The template stays. */
  async sweep(): Promise<void> {
    await this.stopOthers();
    this.refresh();
  }

  /** The service's stop: a set-up that runs ends (its Chrome and its proxy stop). */
  async shutdown(): Promise<void> {
    this.closed = true;
    const run = this.settingUp;
    if (run) await run.catch(() => {});
    await this.stopChrome();
  }
}
