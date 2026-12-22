// The Chrome of a repo profile on the Mac (C12, the repo profiles on the Mac; C11's Mac item of the repo profiles; the
// Mac profiles design, docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md, sections 5.1 to 5.5): one
// more `open -n -g` instance of the operator's Chrome app on `<state>/profiles/<key>/profile`, from the blanket
// Chrome's Mac start (../blanket/chrome.ts) and the Linux profile's Chrome (chrome.ts). Its folder stays at each stop,
// its receiver comes from a copy of the agent template (../blanket/template.ts), and it has no Xvfb and no adoption.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { MAC_GUARD_AFTER_MS, WATCH_MS, type BlanketProxy } from "../blanket/chrome.ts";
import { aliveHeld, findMacMain, holdsFlags, mainsOn, stopHeld, type Held, type MacProcReads } from "../blanket/mac-start.ts";
import type { SharedPackageFolder } from "../blanket/package-folder.ts";
import { proxyFlags, proxySwitchRefusal } from "../blanket/proxy.ts";
import { readPrefsFile, TEMPLATE_START, type BlanketTemplate } from "../blanket/template.ts";
import { errorKind } from "../lists/files.ts";
import { receiverLoaded, type LoadedWhy } from "../unit/access.ts";
import { BLANKET_PACKAGE_FOLDER, type GiveBackMember, type MacApp } from "../unit/mac-chrome.ts";
import type { Procs } from "../unit/procs.ts";
import { writeJsonDurable } from "../unit/record.ts";
import { chromeOnProfile, type SessionFiles } from "../unit/sessions.ts";
import { CHROME_SETTLE_MS, historyPrefs, KILL_WAIT_MS, signalGroup, sitePrefs, windowSwitched } from "../unit/unit.ts";
import { FolderError, makeProfileFolders, REPO_CHROME, sessionFiles } from "./chrome.ts";
import { isTravelKey } from "../control.ts";
import { CLOSE_SHUTDOWN_MS_MAC, closeFirst, type CloseLink, type StopWrites } from "../unit/close-all.ts";
import { isProfileKey, JOBS, type ProfilePaths } from "./key.ts";
import { ProfileBoxCause } from "./part.ts";

export const MAC_PROFILE_FLAGS_TEXT = "the repo's Chrome did not get its address proxy's flags";

const POLL_MS = 50;
const NOT_ON_MAC = "the agent browser is not on the Mac";
/** C12, the stops: the receiver's close_all (0.3.33, agent/close-all.js) first opens a window in a Chrome with no normal window of the default context. */
const JOBS_NO_CLOSE = "on a Mac the jobs Chrome has no window but its private job windows, so the close would first open one in the Dock, and a Mac Chrome writes nothing at its last window's close";

type ProcsDeps = MacProcReads & Pick<Procs, "uid" | "allPids" | "mine">;

export type MacProfileLaunch = { app: MacApp; args: string[]; chromeArgs: readonly string[] };

export type MacProfileChromeDeps = {
  key: string;
  paths: ProfilePaths;
  procs: ProcsDeps;
  /** unit.ts, macBlanketLaunch: throws the start's error; null off the Mac. */
  launch(profile: string, extra: readonly string[], o: { quiet: boolean; windowSwitches?: boolean }): MacProfileLaunch | null;
  /** `open -n -g -a <bundle> --args <args>` (the unit's MacStart): its exit code. */
  open(bundle: string, args: string[]): Promise<number | null>;
  guard?(bundle: string): Promise<{ finish(ms: number): Promise<void> }>;
  template: Pick<BlanketTemplate, "profileRefusal" | "copyInto" | "markOff" | "packageFolder" | "generation">;
  pkg: Pick<SharedPackageFolder, "beforeStart" | "ended">;
  /** The profile's member of the service's give-back watcher set (unit/mac-chrome.ts, GiveBackSet). */
  watcher: GiveBackMember;
  proxy: BlanketProxy;
  /** The profile's host manifest and its wrapper (link/manifest.ts, writeHostFiles). */
  hostFiles(): void;
  /** The Mac's folder of the profiles (its Time Machine exclusion and its Spotlight file): a cause of the whole box, or null. */
  folderGuard?(): Promise<string | null>;
  /** C12's starts_held: the 503's text while a gate holds the starts, else null. Read by the gated restarts only. */
  held?(): string | null;
  log: (line: string) => void;
  kill?: (pid: number, sig: NodeJS.Signals) => void;
  clock?: () => number;
  sleep?: (ms: number) => Promise<void>;
  watchMs?: number;
  /** Tests only: the find's wait (mac-start.ts, MAC_FIND_MS). */
  findMs?: number;
  /** The profile jobs must get the service's one, which the sweep holds too. */
  sessions?: SessionFiles;
  closeLink?: () => CloseLink | null;
};

const plain = (e: unknown) => String((e as Error)?.message ?? e).replace(/[.\s]+$/, "");

export class MacProfileChrome {
  readonly key: string;
  readonly paths: ProfilePaths;
  private readonly d: MacProfileChromeDeps;
  private readonly kill: (pid: number, sig: NodeJS.Signals) => void;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly sessions: SessionFiles;
  private child: Held | null = null;
  private app: MacApp | null = null;
  private quiet = false;
  /** C12, the Mac: a Chrome of this profile reached the 15 s note with no receiver, and no receiver has linked since. */
  private windowUntilLink = false;
  /** The template's generation of the re-seat's copy. */
  private copyGen: number | null = null;
  private watcher: ReturnType<typeof setInterval> | null = null;
  private starting = false;

  constructor(d: MacProfileChromeDeps) {
    if (!isProfileKey(d.key) && !isTravelKey(d.key)) throw new Error("not a profile key");
    this.d = d;
    this.key = d.key;
    this.paths = d.paths;
    this.kill = d.kill ?? signalGroup(d.procs as unknown as Procs);
    this.clock = d.clock ?? (() => performance.now());
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.sessions = d.sessions ?? sessionFiles({ key: d.key, paths: d.paths, procs: d.procs, log: d.log });
    this.sessions.hold(() => this.starting || this.alive(this.child));
  }

  private get marker(): string { return `--user-data-dir=${this.paths.profile}`; }
  private get who(): string { return `profile ${this.key}`; }
  private get preferences(): string { return join(this.paths.profile, "Default", "Preferences"); }
  private get downloads(): string { return join(this.paths.home, "Downloads"); }

  private alive(c: Held | null): boolean { return aliveHeld(this.d.procs, c); }

  running(): boolean { return this.alive(this.child); }

  /** Null while the start time is not known: the link's peer check needs both. */
  chromeId(): { pid: number; start: number } | null {
    const c = this.child;
    return c && c.start !== null && this.running() ? { pid: c.pid, start: c.start } : null;
  }

  display(): null { return null; }
  xDisplay(): null { return null; }
  version(): string | null { return this.running() ? this.app?.version ?? null : null; }
  macApp(): { binary: string; bundle: string } | null { return this.running() && this.app ? { binary: this.app.binary, bundle: this.app.bundle } : null; }
  startedQuiet(): boolean { return this.running() && this.quiet; }

  /** C11, the switches on the Mac: the running Chrome's arguments hold a window switch; null with no Chrome or no read. */
  macWindowSwitched(): boolean | null {
    const c = this.running() ? this.child : null;
    if (!c) return null;
    const args = this.d.procs.cmdline(c.pid);
    return args.length ? windowSwitched(args) : null;
  }

  markSessions(): void { this.sessions.write(); }
  close(): void { this.sessions.close(); }

  /** Throws an Error whose message is the reason. The registry asks the gate for an agent's use before it. */
  async start(): Promise<void> {
    if (this.running()) return;
    await this.run(true);
  }

  private async run(askQuiet: boolean): Promise<void> {
    this.starting = true;
    try { await this.startSteps(askQuiet); } finally { this.starting = false; }
  }

  private async startSteps(askQuiet: boolean): Promise<void> {
    this.unwatch();
    // A Chrome that ended by itself before the watch saw it.
    if (this.child) { this.child = null; this.gone(); }
    await this.stopProxy();
    // A Chrome on the profile that this service does not hold would take the start's arguments and exit.
    await this.stopOthers();
    let pre: MacProfileLaunch | null;
    try { pre = this.d.launch(this.paths.profile, [], { quiet: false }); } catch (e) { throw new Error(plain(e)); }
    if (!pre) throw new Error(NOT_ON_MAC);
    const refused = proxySwitchRefusal(pre.chromeArgs, REPO_CHROME);
    if (refused) throw new Error(refused);
    const why = this.d.template.profileRefusal();
    if (why) throw new Error(why);
    const box = this.d.folderGuard ? await this.d.folderGuard() : null;
    if (box) throw new ProfileBoxCause(box);
    try { makeProfileFolders(this.paths, this.d.procs.uid); }
    catch (e) { throw new Error(`the profile's folder could not be made (${e instanceof FolderError ? e.message : errorKind(e)})`); }
    this.firstCopy();
    try { this.writePrefs(); }
    catch (e) { throw new Error(`the profile's Preferences could not be written (${errorKind(e)})`); }
    try { this.d.hostFiles(); }
    catch (e) { throw new Error(`the profile's native host files could not be written (${errorKind(e)})`); }
    try { this.d.pkg.beforeStart(this.who); }
    // A file error's code, else the package's own reason (package/crx.ts: it names no key and no path).
    catch (e) { const c = (e as NodeJS.ErrnoException).code; throw new Error(`the folder ${BLANKET_PACKAGE_FOLDER} could not be written (${typeof c === "string" ? c : (e as Error).message})`); }
    let child: Held | null = null, launch: MacProfileLaunch | null = null, quiet = false, found = false;
    try {
      let port: number;
      try { port = await this.d.proxy.start(); } catch (e) { throw new Error(`the address proxy could not start (${errorKind(e)})`); }
      quiet = askQuiet && this.quietRule();
      // C11, the switches on the Mac: the profile jobs can run a job, so its Chrome has no window switch.
      try { launch = this.d.launch(this.paths.profile, proxyFlags(port), { quiet, windowSwitches: this.key !== JOBS }); } catch (e) { throw new Error(plain(e)); }
      const late = launch ? proxySwitchRefusal(launch.chromeArgs, REPO_CHROME) : null;
      if (!launch || late) throw new Error(late ?? NOT_ON_MAC);
      const bundle = launch.app.bundle;
      const guard = this.d.guard ? await this.d.guard(bundle).catch(() => null) : null;
      try {
        this.sessions.beforeStart(false);
        const code = await this.d.open(bundle, launch.args);
        if (code !== 0) throw new Error(`Chrome could not start: open exited ${code === null ? "with no code" : `with ${code}`}`);
        const main = await findMacMain({ procs: this.d.procs, marker: this.marker, bundle, what: `profile ${this.key}`, chrome: REPO_CHROME, ms: this.d.findMs, clock: this.clock, sleep: this.sleep });
        if ("error" in main) throw new Error(main.error);
        child = main;
        this.child = child;
        if (!holdsFlags(this.d.procs.cmdline(child.pid), proxyFlags(port))) {
          this.d.log(`profile ${this.key}: the repo's Chrome (pid ${child.pid}) did not get its address proxy's flags; it stops`);
          throw new Error(MAC_PROFILE_FLAGS_TEXT);
        }
        const end = this.clock() + CHROME_SETTLE_MS;
        while (this.alive(child) && this.clock() < end) await this.sleep(POLL_MS);
        if (!this.alive(child)) throw new Error("Chrome exited at start");
        found = true;
      } finally {
        void guard?.finish(found ? MAC_GUARD_AFTER_MS : 0);
      }
    } catch (e) {
      // A failed start leaves no Chrome on the profile: the found one and any other (fail closed). A Chrome that comes up
      // after a failed find runs on until the next start's stopOthers, as the blanket Chrome's does.
      const c = this.child;
      this.child = null;
      if (c) await this.stopChild(c);
      await this.stopOthers();
      await this.stopProxy();
      this.d.pkg.ended(this.who);
      throw e;
    }
    if (child.start === null) child.start = this.d.procs.stat(child.pid)?.start ?? null;
    this.app = launch!.app;
    this.quiet = quiet;
    this.sessions.started();
    this.watch(child);
    this.d.watcher.tick({ pid: child.pid, start: child.start });
    this.d.log(`profile ${this.key}: ${this.app.google ? `Google Chrome ${this.app.version}` : this.app.bundle} started through open -n -g${quiet ? " with --no-startup-window" : ""} (pid ${child.pid})`);
  }

  /** The folder stays. True when a Chrome ran. */
  async stop(why: string, w: StopWrites = {}): Promise<boolean> {
    const c = this.child;
    this.child = null;
    this.unwatch();
    let stopped = false;
    // The pid leaves the watcher's set only after the Chrome's exit.
    try {
      if (c && this.alive(c)) {
        let link: CloseLink | null = null;
        try { link = this.d.closeLink?.() ?? null; } catch {}
        // `w.until` is on the part's clock and closeFirst reads it on this.clock: both are performance.now() in the service.
        const exited = await closeFirst({ link, alive: () => this.alive(c), helpers: () => chromeOnProfile(this.d.procs, this.paths.profile),
          who: `profile ${this.key}`, log: this.d.log, clock: this.clock, sleep: this.sleep, ...(why === "shutdown" ? { totalMs: CLOSE_SHUTDOWN_MS_MAC } : {}),
          mac: { why, last: w.last ?? (() => null), cut: w.cut ?? (() => false), ...(w.until ? { until: w.until } : {}) }, ...(this.key === JOBS ? { noClose: JOBS_NO_CLOSE } : {}) });
        stopped = exited || (await this.stopChild(c)) || !this.alive(c);
      }
    } finally { this.d.watcher.stop(); }
    stopped = (await this.stopOthers()) || stopped;
    this.d.pkg.ended(this.who);
    await this.stopProxy();
    if (stopped) this.d.log(`profile ${this.key}: the Chrome stopped (${why})`);
    this.sessions.afterEnd();
    return stopped;
  }

  // ------------------------------------------------------------------ the quiet start and the 15 s note

  /** C12, the Mac: the start may go with no window; else one log line of why not. */
  private quietRule(): boolean {
    const why = this.windowWhy();
    if (why !== null) this.d.log(`profile ${this.key}: the start opens a window: ${why}`);
    return why === null;
  }

  /** A Chrome version change is no case: the 15 s note (windowRestart) covers an update that turns the receiver off. */
  private windowWhy(): string | null {
    if (this.windowUntilLink) return "no receiver linked on an earlier Chrome of the profile with no window, and none has linked since";
    return this.receiverWhy(true);
  }

  /** Why the profile's receiver will not run from the template's folder, or null; `all` also names developer mode off and unreadable files. */
  private receiverWhy(all: boolean): string | null {
    let r: LoadedWhy | null;
    try { r = receiverLoaded(this.preferences, this.d.template.packageFolder, true); } catch { r = "unread"; }
    switch (r) {
      case null: return null;
      case "none": return "the profile holds no loaded receiver";
      case "off": return "Chrome turned the receiver off in the profile";
      case "folder": return `the profile's receiver is not the one loaded unpacked from the folder ${BLANKET_PACKAGE_FOLDER}`;
      case "dev": return all ? "developer mode is off in the profile" : null;
      default: return all ? "the profile's preference files cannot be read" : null;
    }
  }

  /** The watch's 15 s note: the Chrome starts again with its window, unless a gate holds a gated start (it runs on as it is). */
  async windowRestart(o: { gated: boolean }): Promise<void> {
    this.windowUntilLink = true;
    if (!this.running()) return;
    if (o.gated && (this.d.held?.() ?? null) !== null) {
      this.d.log(`profile ${this.key}: a gate holds the starts, so its Chrome with no window does not start again with its window`);
      return;
    }
    await this.stop("it starts again with its window");
    await this.run(false);
  }

  linked(): void { this.windowUntilLink = false; }

  // ------------------------------------------------------------------ the template's copy and the re-seat

  /** The profile's first start (no `Default/Secure Preferences`): the template's two files. Throws the template's reason. */
  private firstCopy(): void {
    const there = (name: string) => {
      try { lstatSync(join(this.paths.profile, "Default", name)); return true; }
      catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
    };
    if (there("Secure Preferences")) return;
    this.d.template.copyInto(this.paths.profile, this.downloads, { replace: there("Preferences"), who: "profile" });
    this.d.log(`profile ${this.key}: the profile starts with a copy of the agent template's preference files`);
  }

  /**
   * After a start with no hello in 30 s: when the receiver's entry is turned off, missing or of another folder, the Chrome
   * stops, the template's two files go into the profile again and it starts once more (true). Throws a start's reason.
   */
  async reseat(o: { gated: boolean }): Promise<boolean> {
    if (o.gated && (this.d.held?.() ?? null) !== null) {
      this.d.log(`profile ${this.key}: a gate holds the starts, so the profile gets no new copy of the agent template now`);
      return false;
    }
    // The read comes after the stop: Chrome writes its files at a clean exit.
    await this.stop("its re-seat");
    const why = this.receiverWhy(false);
    if (why === null) return false;
    this.d.log(`profile ${this.key}: no receiver connected in 30 s, and ${why}; the profile gets the agent template's two preference files again (its cookies, site storage and history stay), and its Chrome starts once more`);
    this.d.template.copyInto(this.paths.profile, this.downloads, { replace: true, who: "profile" });
    this.copyGen = this.d.template.generation();
    await this.run(true);
    return true;
  }

  /** After the re-seat's start with no hello: a copy that is off again makes the template go (C12). */
  afterReseat(): string | null {
    const why = this.receiverWhy(false);
    if (why === null) return null;
    const t = this.d.template;
    if (this.copyGen === null || t.generation() !== this.copyGen) {
      this.d.log(`profile ${this.key}: after the re-seat ${why} again; a set-up of the agent template ran since its copy, so the template stays`);
      return t.profileRefusal();
    }
    this.d.log(`profile ${this.key}: after the re-seat ${why} again`);
    if (t.profileRefusal() === null) t.markOff();
    return TEMPLATE_START.profile;
  }

  /** True when the write turned Chrome's history saving off (the profile `jobs` only). Never an extension key. */
  private writePrefs(): void {
    // A link reads as no file: the write puts a file in its place, and its target keeps its bytes.
    const b = readPrefsFile(this.preferences);
    let prefs: unknown = {};
    if (b instanceof Error) prefs = b.message === "ELOOP" ? {} : null;
    else if (b !== null) { try { prefs = JSON.parse(b.toString("utf8")); } catch { prefs = null; } }
    if (prefs === null || typeof prefs !== "object" || Array.isArray(prefs)) {
      this.d.log(`profile ${this.key}: the Preferences file is not a JSON object; downloads keep Chrome's own folder, and passwords and autofill keep Chrome's own settings`);
      return;
    }
    const o = sitePrefs(prefs as Record<string, any>, this.downloads);
    if (this.key === JOBS) historyPrefs(o, true, null);
    writeJsonDurable(this.preferences, o);
  }

  // ------------------------------------------------------------------ the process

  private async stopChild(c: Held): Promise<boolean> {
    return stopHeld({ procs: this.d.procs, kill: this.kill, c, marker: this.marker, clock: this.clock, sleep: this.sleep });
  }

  private async stopOthers(): Promise<boolean> {
    let stopped = false;
    for (const pid of mainsOn(this.d.procs, this.marker)) {
      if (pid === this.child?.pid) continue;
      if (await this.stopChild({ pid, start: this.d.procs.stat(pid)?.start ?? null })) {
        this.d.log(`profile ${this.key}: stopped a Chrome on the profile that the service did not hold (pid ${pid})`);
        stopped = true;
      }
    }
    return stopped;
  }

  private async stopProxy(): Promise<void> {
    try { await this.d.proxy.stop(); } catch (e) { this.d.log(`profile ${this.key}: the address proxy did not stop cleanly (${errorKind(e)})`); }
  }

  /** The Chrome is gone: its pid leaves the watcher's set, and it loads the package folder no more. */
  private gone(): void {
    this.d.watcher.tick(null);
    this.d.pkg.ended(this.who);
  }

  private watch(child: Held): void {
    this.unwatch();
    const t = setInterval(() => {
      if (this.child !== child) { if (this.watcher === t) this.unwatch(); return; }
      if (this.alive(child)) { this.d.watcher.tick({ pid: child.pid, start: child.start }); return; }
      this.unwatch();
      this.child = null;
      this.gone();
      this.d.log(`profile ${this.key}: the Chrome exited by itself; its address proxy stops`);
      const proxy = this.stopProxy();
      void (async () => {
        await proxy;
        // The helpers of a Chrome that ended by itself can outlive it for a moment.
        for (const end = this.clock() + KILL_WAIT_MS; this.child === null && chromeOnProfile(this.d.procs, this.paths.profile) && this.clock() < end;) await this.sleep(POLL_MS);
        this.sessions.afterEnd();
      })();
    }, this.d.watchMs ?? WATCH_MS);
    t.unref?.();
    this.watcher = t;
  }

  private unwatch(): void {
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
  }
}
