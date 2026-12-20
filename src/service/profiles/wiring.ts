// The repo profiles in the service (C12 and C11, the repo profiles; the per-repo profiles plan, task 4): the switch by
// `config`'s `max_profiles`, the seed's hosts of `seed_hosts`, each profile's scopes from the last set_sessions, the
// stops of the old way at a switch, the ops `start` and `stop` with repo profiles, `status`'s keys and the profiles'
// events. The registry (registry.ts) holds the parts; service.ts makes each profile's kit and routes the uses.

import { accessSync, constants, lstatSync, readdirSync, renameSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isTravelKey, REPO_PROFILES_FEATURE, type Answer, type By, type Req } from "../control.ts";
import type { JobScopes } from "../jobs/tabs.ts";
import type { ServicePart } from "../part.ts";
import type { ReceiverPort } from "../receiver.ts";
import { JOB_LINK_DOWN, jobListName, jobListTakenText } from "../stage1c.ts";
import type { SignInState } from "../signin/payload.ts";
import { NOT_CONNECTED_TEXT, sendText } from "../signin/send-text.ts";
import { ORIGIN_TEXT } from "../travel/texts.ts";
import { STATE_TEXTS } from "../unit/part.ts";
import { profilesDir } from "../unit/paths.ts";
import { capAfter, seedHostsAfter } from "./config.ts";
import { isProfileKey, isProgramKey, JOBS } from "./key.ts";
import { covers } from "../lists/hosts.ts";
import { SEND_WHY } from "../programs/texts.ts";
import { PROFILE_READY_WAIT_MS, type ProfileEvent, type ProfileScope } from "./part.ts";
import type { Profiles } from "./registry.ts";

/** C12, the stops: `start` with repo profiles. */
export const START_NONE_TEXT = "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.";
/** C11, a scope with no profile: the 503 of a scope of the list `unread-repo` while the repo profiles run. */
export const UNREAD_TEXT = "The agent browser is not ready for a session whose repo cannot be read yet; try again in a minute.";
/** C11, a scope with no profile: the sentence of its PageFetch's tool error (`Not fetched (unavailable): ...`). */
export const UNREAD_FETCH_TEXT = "This session's repo cannot be read yet; try again in a minute.";

/** C12, the send: the reason of a key that is no profile's (in `The sign-in for <domain> was not sent: <reason>.`). */
export const SEND_NO_PROFILE = "the agent browser has no profile of that name";
/** C12, the send: the reason of a send with no `profiles` and no profile with a grant for its domain. */
export const SEND_NO_RECEIVER = "no repo has a stored sign-in for this site; pick the repos that get it";
/** C12, the removal of the shared profile: its refusals. */
export const REMOVE_TEXT = {
  copy: "The shared profile was not removed: a repo's browser copies its first cookies from it now; try again in a minute.",
  runs: "The shared profile was not removed: its Chrome runs now; try again when it has stopped.",
  failed: (reason: string) => `The shared profile was not removed: ${reason}.`,
  left: (reason: string) => `The shared profile's old data was not all deleted: ${reason}; the service deletes it at its next start or the next removal.`,
} as const;

/** C12, the status: the agent's text while a cause of the whole box holds. */
export const BOX_FAILED_TEXT = "The agent browser is not running: it cannot keep the repos' browsers apart now, so it closed for safety.";
/** C12, the status: the operator's text while a cause of the whole box holds; it names the cause. */
export const boxFailedOperator = (cause: string) => `The agent browser closed for safety, and no repo's browser starts: ${cause}. It takes uses again once that is mended.`;

/**
 * C12, a cause of the whole box (one that no start of a profile mends): the folder `<state>/profiles/` cannot be made, or
 * it is not the service user's with mode 0700; or the folder of `link.sock` takes no new socket. Null when none holds. A
 * read only: a folder that is not there is no cause while the state folder takes a new folder (a profile's start makes it).
 */
export function boxCause(state: string, socketFolder: string, uid: number): string | null {
  const dir = profilesDir(state);
  let st;
  try { st = lstatSync(dir); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return `the folder profiles in the state folder cannot be made (${errCode(e)})`;
    try { accessSync(state, constants.W_OK | constants.X_OK); } catch (e2) { return `the folder profiles in the state folder cannot be made (${errCode(e2)})`; }
    st = null;
  }
  if (st && !st.isDirectory()) return "the folder profiles in the state folder cannot be made (another file is in its place)";
  if (st && (st.uid !== uid || (st.mode & 0o777) !== 0o700)) return "the folder profiles in the state folder is not the service user's with mode 0700";
  try {
    if (!statSync(socketFolder).isDirectory()) return "the folder of link.sock takes no new socket (ENOTDIR)";
    accessSync(socketFolder, constants.W_OK | constants.X_OK);
  } catch (e) { return `the folder of link.sock takes no new socket (${errCode(e)})`; }
  return null;
}

type Checked = { state: SignInState; dropped: number };

const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;
/** A folder that a removal of the shared profile `<folder>` left: `<name>.removed-<pid>-<ms>` beside it. */
const removedName = (folder: string, name: string) => name.startsWith(`${basename(folder)}.removed-`) && /^\d+-\d+$/.test(name.slice(basename(folder).length + 9));

/**
 * C12, the removal of the shared profile: its folder goes whole (a rename first, which a start of its Chrome never sees
 * half done), then the renamed folder is deleted, with each folder that an earlier removal left. Null: the folder and
 * each such folder are gone (also with no folder); `failed`: the rename failed, and the folder stays whole; `left`: a
 * delete after the rename failed.
 */
export async function removeSharedFolder(folder: string, log: (line: string) => void): Promise<null | { failed: string } | { left: string }> {
  // A link in the folder's place would move with the rename and leave its target's cookies where they are.
  let st = null;
  try { st = lstatSync(folder); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { failed: errCode(e) }; }
  if (st && !st.isDirectory()) return { failed: st.isSymbolicLink() ? "its folder is a link, not a folder" : "its folder is not a folder" };
  const gone = `${folder}.removed-${process.pid}-${Date.now()}`;
  if (st) {
    try { renameSync(folder, gone); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { failed: errCode(e) }; }
  }
  const r = await deleteRemoved(folder, log);
  return r.failed === null ? null : { left: r.failed };
}

/** The service's start: each folder that a removal of the shared profile `folder` left goes; the count. */
export async function sweepRemovedShared(folder: string, log: (line: string) => void): Promise<number> {
  return (await deleteRemoved(folder, log)).deleted;
}

/** Each real folder of the removal's name form beside `folder` goes; the count, and the cause of the first delete that failed. */
async function deleteRemoved(folder: string, log: (line: string) => void): Promise<{ deleted: number; failed: string | null }> {
  let names: string[] = [];
  try { names = readdirSync(dirname(folder), { withFileTypes: true }).filter((d) => d.isDirectory() && removedName(folder, d.name)).map((d) => d.name); }
  catch (e) { return { deleted: 0, failed: errCode(e) }; }
  let deleted = 0, failed: string | null = null;
  for (const name of names) {
    try { await rm(join(dirname(folder), name), { recursive: true, force: true }); deleted++; log(`profiles: deleted ${name}, which a removal of the shared profile left`); }
    catch (e) {
      failed ??= errCode(e);
      log(`profiles: ${name}, which a removal of the shared profile left, could not be deleted (${errCode(e)}); the service's next start or the next removal deletes it`);
    }
  }
  return { deleted, failed };
}
/** One profile's result of a send (C12, the send: `data`'s `profiles`). */
export type SendItem = { key: string; ok: true; data: Record<string, unknown> } | { key: string; ok: false; error: string };

const JOB_LINE_POLL_MS = 50;

/** A live local scope of the last set_sessions, with its roots and its profile (null: none). */
export type LocalScope = { scope: string; roots: readonly { pid: number; start: number }[]; key: string | null };

export type RepoProfilesOptions = {
  profiles: Profiles;
  /** The hello lists `repo_profiles` (Linux and the Mac, while the pinned receiver has `repo_scopes`): else `config`'s keys are not read. */
  feature: boolean;
  /** The live local scopes with their profiles (stage1c.ts, localScopes). */
  scopes: () => readonly LocalScope[];
  /** The addresses of a live local scope (stage1c.ts, addressesOfScope): its list's, read at each push; none for any other scope. */
  addresses?: (scope: string) => readonly string[];
  /** The serving box's travels (C12, the travel): each travel's key with its remote scopes, which get "*" on that travel's link only. */
  travelScopes?: () => readonly { key: string; scopes: readonly ProfileScope[] }[];
  /** After a switch of the way: the main link's object, the list copies and the prompts follow it (stage1c.ts, modeChanged). */
  modeChanged: () => void;
  /** The switch to repo profiles: each Chrome of the shared way stops with no event (the main Chrome, the blanket Chrome). */
  stopShared: () => Promise<void>;
  /** The ops `start` and `stop` of the shared way (the Chrome unit's). */
  shared: { start(req: Req): Promise<Answer>; stop(req: Req): Promise<Answer> } | null;
  /** The receiver port of a profile that the service made, or null. */
  port: (key: string) => ReceiverPort | null;
  /** The keys of C12's `ready` beside `chrome_pid` and `profile`. */
  readyFacts: (key: string) => { chrome_version: string | null; extension_version: string | null; endpoint: unknown };
  log: (line: string) => void;
  /**
   * The send with repo profiles (C12, the send): stage 1c's payload check, its turn of the imports and its import into a
   * profile's receiver; `shared` is stage 1c's op `import`, which serves the shared profile.
   */
  send?: {
    check(payload: unknown): Checked | { error: string };
    inTurn<T>(f: () => Promise<T>): Promise<T>;
    importTo(port: ReceiverPort, checked: Checked, imported: (domain: string, cookiesSet: number) => void): Promise<{ counts: Record<string, unknown>; errors: number } | { error: string }>;
    shared(req: Req): Answer | Promise<Answer>;
  };
  /** The record of a profile's sent sign-ins (C12, a profile's `cookie_loss`): each import of a send into that profile. */
  imported?: (key: string, domain: string, cookiesSet: number) => void;
  /** C12, the receivers of a send: the profiles with a granted sign-in for the domain (the store's kept set). */
  receivers?: (domain: string) => string[];
  /** Triggered jobs are on: `jobs` is a profile's key (C12, the profile of a scope). */
  jobs?: () => boolean;
  /** C13: why a job's list name gives its scope no list (the scope book's jobListTaken). */
  jobListTaken?: (list: string) => "file" | "session" | null;
  /** C12, the programs: the scope of each program that has a profile now, with its list, under the program's key. */
  programScopes?: () => readonly { key: string; scope: ProfileScope }[];
  /**
   * C12, the send to a program's profile: the item of the last set_sessions with that key, while it has a profile (not
   * while its removal runs or failed), else null.
   */
  program?: (key: string) => { name: string; hosts: readonly string[]; sign_in: string } | null;
  /** Tests only: the bound of a job's wait for the profile jobs, in place of PROFILE_READY_WAIT_MS. */
  jobReadyMs?: number;
  folder?: (key: string) => boolean;
  /** C12, the lease at the origin: the box that holds the profile `key` away (a travel), or null. A send to it is no start. */
  away?: (key: string) => { box: string } | null;
  /**
   * C12, the removal of the shared profile: `busy` gives the refusal while a copy runs or the shared profile's Chrome runs;
   * `remove` (removeSharedFolder) gives null when the folder and each folder that a removal left are gone, else the cause.
   */
  shared_profile?: { busy(): "copy" | "runs" | null; remove(): Promise<null | { failed: string } | { left: string }> };
};

const keyText = (k: unknown) => String(JSON.stringify(k) ?? k).slice(0, 80);

export class RepoProfilesPart implements ServicePart {
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>> = {};
  /** The ops `start` and `stop`, ahead of the Chrome unit's: C12's rules with repo profiles, else the unit's own. */
  readonly front: ServicePart;
  private readonly o: RepoProfilesOptions;
  /** The cap in force, or null while the service runs the shared profile. */
  private cap: number | null = null;
  private seeds = new Map<string, string[]>();
  private config: Record<string, unknown> | null = null;
  private pushed = new Map<string, string[]>();
  private emitFn: (ev: Record<string, unknown>) => void = () => {};
  private switching: Promise<void> = Promise.resolve();
  private readonly jobRows = new Map<string, ProfileScope>();
  /** C13, the jobs profile: the job scopes of the engine's pages (jobs/tabs.ts) in the profile jobs. */
  readonly jobScopes: JobScopes = { jobStarts: (job, scope, hosts) => this.jobStarts(job, scope, hosts), jobEnds: (job) => this.jobEnds(job) };

  constructor(o: RepoProfilesOptions) {
    this.o = o;
    // A travel is no profile of the daemon's rows: its own event, `travel`, tells its state (travel/serving.ts).
    o.profiles.onEvent((ev) => { if (!isTravelKey(ev.profile)) this.emitFn(this.line(ev)); });
    o.profiles.onFailedClosed((state) => this.emitFn({ t: "ev", ev: "failed_closed", state }));
    const shared = o.shared, send = o.send;
    this.front = { ops: {
      ...(shared ? { start: (req: Req) => this.startOp(req, shared), stop: (req: Req) => this.stopOp(req, shared) } : {}),
      ...(send && o.feature ? { import: (req: Req) => (this.on() ? this.sendOp(req, send) : send.shared(req)) } : {}),
    } };
    // Only a service whose hello has the feature has these two ops (C12, the receivers of a send; the removal).
    if (o.feature) {
      this.ops = {
        send_profiles: (req) => ({ data: { profiles: this.on() ? this.receivers(req.domain as string) : null } }),
        shared_profile_remove: () => this.removeShared(),
      };
    }
  }

  private receivers(domain: string): string[] {
    try { return this.o.receivers?.(domain) ?? []; } catch (e) { this.o.log(`profiles: the receivers of a send cannot be read (${(e as Error).message})`); return []; }
  }

  /** A key that a send may name (C12, the send): a repo's list name, no-repo, or jobs while triggered jobs are on. */
  private sendKey(key: string): boolean { return isProfileKey(key) && (key !== JOBS || this.o.jobs?.() === true); }

  /**
   * A key whose profile has no folder yet must be one that the daemon names (C12, the send): the profile of a session of
   * the last set_sessions, a key of the last seed_hosts, or jobs.
   */
  private named(key: string): boolean {
    let folder = false;
    try { folder = this.o.folder?.(key) === true; } catch {}
    return folder || key === JOBS || this.seeds.has(key) || this.o.scopes().some((s) => s.key === key);
  }

  /**
   * C12, the send with repo profiles: one payload check, then each receiving profile in turn (the `profiles` of the
   * request, else send_profiles's), one import at a time; a profile whose Chrome does not run starts with no use for its
   * import and stops again after it. One `error` event before the answer when an item failed or its counts hold errors.
   */
  private async sendOp(req: Req, send: NonNullable<RepoProfilesOptions["send"]>): Promise<Answer> {
    const checked = send.check(req.payload);
    if ("error" in checked) return checked;
    const domain = checked.state.domain;
    const to = Array.isArray(req.profiles) ? [...(req.profiles as string[])] : this.receivers(domain);
    if (to.length === 0) return { error: sendText(domain, SEND_NO_RECEIVER).text };
    return send.inTurn(async () => {
      const items: SendItem[] = [];
      for (const key of to) items.push(await this.sendOne(key, checked, send));
      const errors = items.reduce((n, x) => n + (x.ok ? (Array.isArray(x.data.errors) ? x.data.errors.length : 0) : 1), 0);
      if (errors > 0) this.emitFn({ t: "ev", ev: "error", op: "import", user: (req.by as By).user, domain, counts: { errors } });
      return { data: { profiles: items } };
    });
  }

  private async sendOne(key: string, checked: Checked, send: NonNullable<RepoProfilesOptions["send"]>): Promise<SendItem> {
    const domain = checked.state.domain;
    const no = (why: string): SendItem => ({ key, ok: false, error: sendText(domain, why).text });
    if (isProgramKey(key)) {
      // C12, the send to a program's profile: only with an item of the last set_sessions, never by a folder or seed_hosts alone.
      const x = this.o.program?.(key) ?? null;
      if (x === null) return no(SEND_NO_PROFILE);
      if (x.sign_in !== "seed" && x.sign_in !== "send") return no(SEND_WHY.none(x.name));
      if (!x.hosts.some((h) => covers(h, domain))) return no(SEND_WHY.site(x.name));
    } else if (!this.sendKey(key) || !this.named(key)) return no(SEND_NO_PROFILE);
    if (this.config?.enabled !== true) return no(NOT_CONNECTED_TEXT);
    const away = this.o.away?.(key) ?? null;
    if (away !== null) return no(ORIGIN_TEXT.sendAway(away.box));
    const why = await this.o.profiles.wake(key, { use: false });
    try {
      if (why !== null) return no(why);
      const port = this.o.port(key);
      if (!port) return no(NOT_CONNECTED_TEXT);
      const importTo = () => send.importTo(port, checked, (domain, set) => this.o.imported?.(key, domain, set));
      // C12, the session cookies on disk: the import under the profile's lock, and the write before the send's answer.
      const part = this.o.profiles.has(key);
      const r = part ? await part.sendImport(importTo) : await importTo();
      return "error" in r ? { key, ok: false, error: r.error } : { key, ok: true, data: r.counts };
    } finally {
      await this.o.profiles.release(key).catch((e) => this.o.log(`profile ${key}: its stop after a send failed (${(e as Error).message})`));
    }
  }

  /** C12, the removal of the shared profile (an operator act; the door checks the kind). */
  private async removeShared(): Promise<Answer> {
    const sp = this.o.shared_profile;
    if (!sp) return { data: {} };
    const busy = sp.busy();
    if (busy) return { error: REMOVE_TEXT[busy] };
    const r = await sp.remove();
    if (r !== null) return { error: "failed" in r ? REMOVE_TEXT.failed(r.failed) : REMOVE_TEXT.left(r.left) };
    this.o.log("profiles: the shared profile's folder is removed; later copies copy nothing");
    return { data: {} };
  }

  /** The repo profiles run: the last `config` has a cap. */
  on(): boolean { return this.cap !== null; }

  /** The repo profiles run and the last `config` takes uses (C12, the status: `ready` or `failed closed`, not `off`). */
  takes(): boolean { return this.on() && this.config?.enabled === true && this.config.control !== false; }

  /** C12, the seed's hosts: the entry of `key` in the last config's `seed_hosts`, [] with none. */
  seedHostsOf(key: string): string[] { return [...(this.seeds.get(key) ?? [])]; }

  /** The end of the last switch's stops. */
  settled(): Promise<void> { return this.switching; }

  features(): readonly string[] { return this.o.feature ? [REPO_PROFILES_FEATURE] : []; }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emitFn = emit; }

  /** C12, the event failed_closed. */
  onHello(send: (ev: Record<string, unknown>) => void): void { if (this.o.profiles.failedClosedNow()) send({ t: "ev", ev: "failed_closed", state: "on" }); }

  private line(ev: ProfileEvent): Record<string, unknown> {
    const profile = ev.profile;
    switch (ev.kind) {
      case "ready": {
        const f = this.o.readyFacts(profile);
        return { t: "ev", ev: "ready", chrome_pid: ev.chrome_pid ?? null, chrome_version: f.chrome_version, extension_version: f.extension_version, endpoint: f.endpoint, profile };
      }
      case "stopped": return { t: "ev", ev: "stopped", reason: ev.reason, ...(ev.reason === "stop" && ev.by ? { by: { ...ev.by } } : {}), profile };
      case "chrome": return { t: "ev", ev: "chrome", version: ev.version ?? null, update: ev.update ?? null, profile };
      default: return { t: "ev", ev: "receiver_off", reason: ev.reason, reasons: [...(ev.reasons ?? [])], chrome_pid: ev.chrome_pid ?? null, profile };
    }
  }

  onConfig(keys: Record<string, unknown>): void {
    this.config = keys;
    if (!this.o.feature) return;
    const before = this.cap, after = capAfter(before, keys);
    if (Object.hasOwn(keys, "max_profiles") && keys.max_profiles !== null && after !== keys.max_profiles) {
      this.o.log(`profiles: config's max_profiles ${keyText(keys.max_profiles)} is no whole number from 1 to 64; the way and the cap stay`);
    }
    this.seeds = after === null ? new Map() : seedHostsAfter(keys, (k) => this.o.log(`profiles: config's seed_hosts names no host for the key ${keyText(k)}`));
    if ((before === null) !== (after === null)) {
      this.cap = after;
      this.switchWay(after !== null);
    } else if (after !== null && after !== before) {
      this.cap = after;
      this.o.profiles.setMax(after);
    }
    if (after !== null && keys.enabled === false) void this.o.profiles.stopAll("off");
    this.o.profiles.boxCause();
  }

  /** C12, the switch: each Chrome of the old way stops with no event; the next use starts a Chrome of the new way. */
  private switchWay(toRepo: boolean): void {
    this.o.log(toRepo ? `profiles: the service runs a profile for each repo now (max_profiles ${this.cap})` : "profiles: the service runs the shared profile now");
    if (toRepo) { this.o.profiles.setMax(this.cap); this.o.profiles.checkBox(); }
    this.o.modeChanged();
    this.push();
    const stops = Promise.all([this.o.profiles.stopAll("switch"), toRepo ? this.o.stopShared() : Promise.resolve()]).then(() => {});
    this.switching = stops.catch((e) => this.o.log(`profiles: a stop of the switch failed (${(e as Error).message})`));
  }

  setSessions(): void { this.push(); }

  /** The programs' scopes changed apart from a set_sessions (C12, the programs: a removal's end). */
  programsChanged(): void { this.push(); }

  /** A list changed (C12, the scopes that get addresses): each profile's set_scopes takes its scopes' addresses again. */
  listsChanged(): void { this.push(); }

  /** The answer comes when the profile jobs is ready with the job's scope: its receiver's ok, and the model's line that names it. */
  private async jobStarts(job: string, scope: string, hosts: readonly string[]): Promise<void> {
    const part = this.o.profiles.has(JOBS), port = this.o.port(JOBS);
    if (!this.on() || !part || !port?.isUp()) throw new Error(JOB_LINK_DOWN);
    const list = jobListName(scope);
    const taken = this.o.jobListTaken?.(list) ?? null;
    if (taken !== null) throw new Error(jobListTakenText(list, taken));
    this.jobRows.set(job, { scope, roots: [], list: { name: list, hosts: [...hosts] } });
    this.push();
    const end = performance.now() + (this.o.jobReadyMs ?? PROFILE_READY_WAIT_MS);
    while (this.jobRows.has(job) && port.isUp() && performance.now() < end) {
      if (part.ready()) return;
      await new Promise((r) => { const t = setTimeout(r, JOB_LINE_POLL_MS); t.unref?.(); });
    }
    throw new Error(JOB_LINK_DOWN);
  }

  /** No file of ended scopes: it serves only the shared link, and the service adopts no Chrome of a profile. */
  private jobEnds(job: string): void {
    const row = this.jobRows.get(job);
    if (!row || !this.jobRows.delete(job)) return;
    if ([...this.jobRows.values()].some((r) => r.scope === row.scope)) return;
    try { this.o.port(JOBS)?.endScope(row.scope); } catch (e) { this.o.log(`profile ${JOBS}: end_scope failed (${(e as Error).name})`); }
    this.push();
  }

  /** C12: session_ended closes the scope's tabs in its profile (end_scope on its link), then its set_scopes leaves it out. */
  sessionEnded(scope: string): void {
    for (const [key, scopes] of this.pushed) {
      if (!scopes.includes(scope)) continue;
      try { this.o.port(key)?.endScope(scope); } catch (e) { this.o.log(`profile ${key}: end_scope failed (${(e as Error).name})`); }
    }
    this.push();
  }

  /**
   * Each profile's scopes of now: a scope that moved leaves its old profile's set_scopes, so its tabs there close (C4's
   * sweep). In the shared way no profile names a scope.
   */
  private push(): void {
    const next = new Map<string, ProfileScope[]>();
    if (this.on()) {
      for (const s of this.o.scopes()) {
        if (s.key === null) continue;
        let addresses: readonly string[] = [];
        try { addresses = this.o.addresses?.(s.scope) ?? []; } catch (e) { this.o.log(`profiles: the addresses of a scope cannot be read (${(e as Error).name})`); }
        next.set(s.key, [...(next.get(s.key) ?? []), { scope: s.scope, roots: s.roots, ...(addresses.length ? { addresses } : {}) }]);
      }
      const jobs = [...new Map([...this.jobRows.values()].map((r) => [r.scope, r])).values()];
      if (jobs.length) next.set(JOBS, jobs);
      try { for (const t of this.o.travelScopes?.() ?? []) next.set(t.key, [...t.scopes]); } catch (e) { this.o.log(`profiles: the travels' scopes cannot be read (${(e as Error).message})`); }
      try { for (const p of this.o.programScopes?.() ?? []) next.set(p.key, [p.scope]); } catch (e) { this.o.log(`profiles: the programs' scopes cannot be read (${(e as Error).message})`); }
    }
    for (const key of new Set([...this.pushed.keys(), ...next.keys()])) {
      try { this.o.profiles.of(key).push(next.get(key) ?? []); } catch (e) { this.o.log(`profile ${key}: its scopes could not be set (${(e as Error).message})`); }
    }
    this.pushed = new Map([...next].map(([k, v]) => [k, v.map((s) => s.scope)]));
  }

  private async startOp(req: Req, shared: NonNullable<RepoProfilesOptions["shared"]>): Promise<Answer> {
    if (this.on()) return { error: START_NONE_TEXT };
    return shared.start(req);
  }

  /** The daemon's `stop`: with repo profiles each profile's Chrome stops too (`stopped` with its `by` for each that ran). */
  private async stopOp(req: Req, shared: NonNullable<RepoProfilesOptions["shared"]>): Promise<Answer> {
    const a = await shared.stop(req);
    if (!this.on() || "error" in a) return a;
    await this.o.profiles.stopAll("stop", req.by ? { ...req.by } : null);
    return a;
  }

  status(): Record<string, unknown> {
    if (!this.o.feature) return {};
    if (!this.on()) return { max_profiles: null, profiles: null };
    const takes = this.takes();
    const cause = takes ? this.o.profiles.boxCause() : null;
    const state = !takes ? "off" : cause !== null ? "failed closed" : "ready";
    const texts = cause !== null ? { agent_text: BOX_FAILED_TEXT, operator_text: boxFailedOperator(cause) } : STATE_TEXTS[state as "off" | "ready"];
    return {
      state, ...texts, max_profiles: this.cap, profiles: this.o.profiles.rows(),
      chrome_pid: null, last_stop: null, hold_off_until: null, receiver_off: null, cookie_loss: null, prompts: [],
    };
  }

  notes(): { agent: string[]; operator: string[] } {
    return { agent: [], operator: this.on() ? this.o.profiles.notes() : [] };
  }
}

