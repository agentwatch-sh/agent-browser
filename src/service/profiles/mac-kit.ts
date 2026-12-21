// The repo profiles in the Mac's service (C12, the repo profiles on the Mac; the Mac profiles design,
// docs/superpowers/specs/2026-12-08-mac-profiles-and-travel-design.md, sections 5.1 to 5.5): the kit of each profile key
// (its MacProfileChrome, its link with no X pointer, its address proxy on that Chrome's own sockets), and the Mac's folder
// of the profiles with its Spotlight file and its sticky Time Machine exclusion. service.ts's darwin branch needs
// libSystem, so the tests reach the Mac's wiring through this file.

import { chmodSync, closeSync, constants, lstatSync, mkdirSync, openSync } from "node:fs";
import { basename, join } from "node:path";
import type { PeerReader } from "../../relay/peer.ts";
import type { SharedPackageFolder } from "../blanket/package-folder.ts";
import { AddressProxy, type AddressProxyOptions } from "../blanket/proxy.ts";
import { NEVER_INDEX, type TimeMachine } from "../jobs/store.ts";
import { errorKind } from "../lists/files.ts";
import type { TcpLine } from "../mcp/proc.ts";
import { writeHostFiles } from "../link/manifest.ts";
import { offFields, receiverOff } from "../unit/access.ts";
import { appVersion, macVersionStop, type GiveBackSet } from "../unit/mac-chrome.ts";
import { profilesDir } from "../unit/paths.ts";
import type { Procs } from "../unit/procs.ts";
import type { SessionFiles } from "../unit/sessions.ts";
import { isTravelKey } from "../control.ts";
import { travelPaths } from "../travel/serving.ts";
import { REPO_CHROME } from "./chrome.ts";
import { JOBS, listKey, profilePaths, type ProfilePaths } from "./key.ts";
import { MacProfileChrome, type MacProfileChromeDeps } from "./mac-chrome.ts";
import { PROFILE_SESSION_READ_MS_MAC, PROFILE_SESSION_SET_MS_MAC, DISK_KEEP_SHUTDOWN_MS_MAC, profileLink, RECEIVER_TRAVEL_SCOPES, type ProfileKit, type ProfileLink, type ProfileModelView } from "./part.ts";
import type { ProfileSeeds, SeedTarget } from "./seed.ts";

/** A profile's kit on the Mac: `link` is both the part's link and the service's (its port, carrier and transport). */
export type MacKit = ProfileKit & { chrome: MacProfileChrome; link: ProfileLink; paths: ProfilePaths };

export type MacKitOptions = {
  state: string;
  linkSocket: string;
  procs: Procs;
  /** The profile links' peer reader (the relay's Mac reader). */
  reader: PeerReader | { failed: string };
  /** The shim of the host files (link/manifest.ts). */
  shim: { node?: string; bin?: string };
  launch: MacProfileChromeDeps["launch"];
  open: MacProfileChromeDeps["open"];
  guard?: MacProfileChromeDeps["guard"];
  template: MacProfileChromeDeps["template"];
  pkg: Pick<SharedPackageFolder, "beforeStart" | "ended">;
  giveBack: Pick<GiveBackSet, "member">;
  folder: MacProfilesFolder;
  /** The guard of `<state>/travel.noindex` (MacProfilesFolder with `folder`): a travel's start checks it, not `folder`. */
  travelFolder?: MacProfilesFolder;
  /** The unit part's gate (C12's starts_held): its 503 text, or null. MacProfileChrome asks it only for an agent's start. */
  held: () => string | null;
  /** The box's own names: the set_scopes's `exclude`. */
  names: () => readonly string[];
  seeds: Pick<ProfileSeeds, "first" | "read" | "write">;
  seedHostsOf: (key: string) => readonly string[];
  seedTarget: (key: string) => SeedTarget;
  model: (key: string) => ProfileModelView | null;
  /** C12, the session cookies across a stop: the calls of a repo profile's Chrome (session-cookies.ts), with the Mac's bounds; a travel gets none. */
  sessionCookies?: (key: string) => NonNullable<ProfileKit["sessionCookies"]>;
  /** The profile jobs's session files: the sweep at the service's start holds the same one. */
  jobsSessions: SessionFiles;
  /** The box's update state, for C12's `chrome` of a profile. */
  update: () => string | null;
  /** The sockets of the tree of `root` (mac.ts, macTreeTcpReader): the profile's address proxy's peer check. */
  tcp: (root: () => { pid: number; start: number | null } | null) => () => readonly TcpLine[] | null;
  /** The addresses of the repo profile `key` (stage1c.ts, profileAddresses), read at each check of its address proxy. */
  addresses?: (key: string) => readonly string[];
  log: (line: string) => void;
  /** The app's version on disk (mac-chrome.ts, appVersion). */
  disk?: (bundle: string) => string | null;
  proxy?: Partial<Omit<AddressProxyOptions, "log" | "prefix" | "tcp" | "system">>;
  chrome?: Partial<Omit<MacProfileChromeDeps, "key" | "paths">>;
};

export function macProfileKit(o: MacKitOptions): (key: string) => MacKit {
  return (key) => {
    const travel = isTravelKey(key);
    const paths = travel ? travelPaths(o.state, key, o.linkSocket) : profilePaths(o.state, key, o.linkSocket);
    const guard = travel ? o.travelFolder ?? o.folder : o.folder;
    let chrome: MacProfileChrome | null = null;
    let native: ProfileLink["link"] | null = null;
    const id = () => chrome?.chromeId() ?? null;
    const addresses = o.addresses;
    const proxy = new AddressProxy({ log: o.log, prefix: `profile ${key}`, tcp: o.tcp(id), system: "mac",
      ...(addresses && listKey(key) ? { listed: (address: string) => addresses(key).includes(address) } : {}), ...o.proxy });
    const c = chrome = new MacProfileChrome({
      key, paths, procs: o.procs, launch: o.launch, open: o.open, ...(o.guard ? { guard: o.guard } : {}),
      template: o.template, pkg: o.pkg, proxy,
      watcher: o.giveBack.member(`profile ${key}`, () => chrome?.macApp()?.bundle ?? null),
      hostFiles: () => { writeHostFiles({ state: o.state, profile: paths.profile, socket: paths.socket, wrapper: paths.wrapper, ...o.shim }); },
      folderGuard: () => guard.ensure(), held: o.held, log: o.log, closeLink: () => native,
      ...(key === JOBS ? { sessions: o.jobsSessions } : {}),
      ...o.chrome,
    });
    const pl = profileLink({ key, paths, chrome: id, reader: o.reader, cmdline: (pid) => o.procs.cmdline(pid), log: o.log, uid: o.procs.uid, platform: "darwin" });
    native = pl.link;
    const link: MacKit["link"] = { ...pl, start: () => pl.link.start(), stop: () => pl.link.stop(), dropConnection: () => pl.link.dropConnection() };
    // A travel's state comes in its bundle: the seed (the copy of the shared profile's cookies) never runs on its folder.
    const seed: Pick<ProfileKit, "firstStart" | "beforeStart" | "beforeScopes"> = travel ? {} : {
      firstStart: () => o.seeds.first(key),
      beforeStart: (signal) => o.seeds.read(key, o.seedHostsOf(key), signal),
      beforeScopes: (signal) => o.seeds.write(key, o.seedTarget(key), signal),
    };
    return {
      chrome: c, link, paths, port: pl.port, model: () => o.model(key), exclude: o.names,
      ...(travel ? { scopesFeature: RECEIVER_TRAVEL_SCOPES } : {}),
      chromeFacts: () => ({ version: c.version(), update: o.update() }),
      ...seed,
      ...(!travel && key !== JOBS && o.sessionCookies ? { sessionCookies: { ...o.sessionCookies(key), readMs: PROFILE_SESSION_READ_MS_MAC, setMs: PROFILE_SESSION_SET_MS_MAC, shutdownMs: DISK_KEEP_SHUTDOWN_MS_MAC } } : {}),
      offRead: () => {
        const r = receiverOff(join(paths.profile, "Default", "Preferences"));
        if (!("off" in r) || !r.off) return null;
        const f = offFields(r.reasons, null);
        return { reason: f.reason, reasons: f.reasons };
      },
      newerVersion: () => {
        const app = c.macApp(), held = c.chromeId();
        return app && held ? macVersionStop(o.procs, app, held.pid, paths.profile, o.state, REPO_CHROME, o.disk ?? ((b) => appVersion(b))) : null;
      },
    };
  };
}

/** The causes of a folder `name` (the profiles' folder by default; the travel's `travel.noindex`). */
const folderText = (name: string) => ({
  made: (code: string) => `the folder ${name} in the state folder cannot be made (${code})`,
  owner: `the folder ${name} in the state folder is not the service user's with mode 0700`,
  exclusion: (why: string) => `the service cannot add or read the Time Machine exclusion of the folder ${name} in the state folder (${why})`,
  notHeld: `the Time Machine exclusion of the folder ${name} in the state folder does not hold after tmutil addexclusion`,
});

/** C12, the status: the causes of the whole box that the Mac's folder of the profiles adds. */
export const MAC_FOLDER_TEXT = folderText("profiles");

/** How long a cause of the folder holds before cause() reads the folder again. */
export const MAC_FOLDER_RETRY_MS = 60_000;

/**
 * `<state>/profiles/` on the Mac (C12, the repo profiles on the Mac; the lead's answer 4: fail closed): made with mode
 * 0700, with `.metadata_never_index` (mode 0600) and a sticky Time Machine exclusion, as the job store of the triggered
 * jobs (jobs/store.ts). A cause is one of the whole box (wiring.ts, boxCause).
 */
export class MacProfilesFolder {
  /** `folder`: the absolute path that the class guards, in place of `<state>/profiles` (the serving box's `<state>/travel.noindex`). */
  private readonly o: { state: string; uid: number; tm: TimeMachine; log: (line: string) => void; clock?: () => number; retryMs?: number; folder?: string };
  private readonly text: ReturnType<typeof folderText>;
  private causeNow: string | null = null;
  private triedAt = 0;
  private running: Promise<string | null> | null = null;
  /** The folder (`dev:ino`) whose exclusion the service read: tmutil runs again only for a folder made since. */
  private excludedFor: string | null = null;

  constructor(o: MacProfilesFolder["o"]) {
    this.o = o;
    this.text = o.folder === undefined ? MAC_FOLDER_TEXT : folderText(basename(o.folder));
  }

  private now(): number { return (this.o.clock ?? (() => performance.now()))(); }

  /**
   * At the switch to repo profiles, at each wake and before each start of a profile's Chrome: the folder's cause, or
   * null. While a cause holds, the folder is read again at most every MAC_FOLDER_RETRY_MS.
   */
  ensure(): Promise<string | null> {
    if (this.running) return this.running;
    if (this.causeNow !== null && this.now() - this.triedAt < (this.o.retryMs ?? MAC_FOLDER_RETRY_MS)) return Promise.resolve(this.causeNow);
    this.running = this.check().finally(() => { this.running = null; });
    return this.running;
  }

  /** The cause of the last check; while one holds, it can begin the next check (ensure). */
  cause(): string | null {
    if (this.causeNow !== null) void this.ensure();
    return this.causeNow;
  }

  private set(cause: string | null): string | null {
    if (cause !== null && cause !== this.causeNow) this.o.log(`profiles: ${cause}; no ${this.o.folder === undefined ? "profile" : "travel"} starts`);
    else if (cause === null && this.causeNow !== null) this.o.log(`profiles: the folder ${basename(this.o.folder ?? profilesDir(this.o.state))} in the state folder has its Time Machine exclusion again`);
    this.causeNow = cause;
    return cause;
  }

  private async check(): Promise<string | null> {
    this.triedAt = this.now();
    const dir = this.o.folder ?? profilesDir(this.o.state);
    const text = this.text;
    let st;
    try { st = lstatSync(dir); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") return this.set(text.made(errorKind(e)));
      try { mkdirSync(dir, { mode: 0o700 }); chmodSync(dir, 0o700); st = lstatSync(dir); }
      catch (e2) { return this.set(text.made(errorKind(e2))); }
    }
    if (!st.isDirectory()) return this.set(text.made("another file is in its place"));
    if (st.uid !== this.o.uid || (st.mode & 0o777) !== 0o700) return this.set(text.owner);
    const never = join(dir, NEVER_INDEX);
    try {
      let file;
      try { file = lstatSync(never); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      if (file && !file.isFile()) return this.set(text.made(`its ${NEVER_INDEX} is not a file`));
      if (!file) closeSync(openSync(never, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600));
    } catch (e) { return this.set(text.made(errorKind(e))); }
    const folder = `${st.dev}:${st.ino}`;
    if (this.excludedFor !== folder) {
      try {
        let excluded = await this.o.tm.isExcluded(dir);
        if (!excluded) { await this.o.tm.addExclusion(dir); excluded = await this.o.tm.isExcluded(dir); }
        if (!excluded) return this.set(text.notHeld);
      } catch (e) { return this.set(text.exclusion((e as Error).message)); }
      this.excludedFor = folder;
    }
    return this.set(null);
  }
}
