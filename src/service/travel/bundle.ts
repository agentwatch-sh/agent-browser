// The travel's bundle (the Mac profiles design, 6.3; C12, the travel: the export and the import): a repo profile's
// cookies, the storage of its newest origins and, on the way out, its granted sign-ins, as one plain JSON; and that
// JSON back into a Chrome's jar and receiver. Only counts reach the log, never a cookie, a storage value or a sign-in.

import type { RecordFields } from "../signins/seal.ts";
import { granted, type SignInStore } from "../signins/store.ts";
import { AGENT_EXPORT_STORAGE } from "../package/pins.ts";
import { c2Cookie, ownTabCommand, type CdpCookie, type OwnTabChrome } from "../profiles/seed.ts";
import type { ReceiverPort } from "../receiver.ts";
import { checkPayload } from "../signin/payload.ts";
import { cookieOrigins, ORIGINS_READ } from "./origins.ts";
import { BUNDLE_MAX } from "./seal.ts";

export const STORAGE_MAX = 8_388_608;
export const EXPORT_WAIT_MS = 120_000;
export const EXPORT_DEADLINE_MS = 600_000;
const COOKIE_WAIT_MS = 30_000;
const MIB = 1_048_576;

export type TravelledSignIn = { fields: RecordFields; username: string; password: string };
export type Bundle = {
  v: 1; repo: string; cookies: CdpCookie[]; storage: { origin: string; storage: Record<string, unknown> }[]; too_large: string[];
  sign_ins?: TravelledSignIn[]; idle_stop_minutes?: number;
};
export type TravelChrome = OwnTabChrome & {
  port: { isUp(): boolean; features(): ReadonlySet<string>; request(op: string, body: Record<string, unknown>, ms: number): Promise<any> };
};
type Checked = ReturnType<typeof checkPayload>;
/** Stage 1c's `checkSend` and `importTo`, with their real types. */
export type TravelSend = {
  check(payload: unknown): Checked | { error: string };
  importTo(port: ReceiverPort, checked: Checked, waitMs?: number, imported?: (domain: string, cookiesSet: number) => void): Promise<{ counts: Record<string, unknown>; errors: number } | { error: string }>;
};

/** The travel's Chrome port as the ReceiverPort that stage 1c's `importTo` takes: it only imports. */
export function receiverPortOf(port: TravelChrome["port"]): ReceiverPort {
  return {
    attach() {}, allowlist() {}, endScope() {},
    isUp: () => port.isUp(),
    request: (op, body, ms) => port.request(op, body, ms),
  };
}

const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
const domainUnder = (d: string, root: string) => d === root || d.endsWith(`.${root}`);
const sizeOf = (x: unknown) => Buffer.byteLength(JSON.stringify(x));

/**
 * The cookies as `Storage.setCookies` takes them. A host-only cookie goes by `url` and has no `domain` (a `domain` would
 * make a domain cookie); a session cookie has no `expires`.
 */
export function cookieParams(cookies: readonly CdpCookie[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const c of cookies) {
    if (!c || typeof c.name !== "string" || typeof c.value !== "string" || typeof c.domain !== "string" || bare(c.domain) === "") continue;
    const path = typeof c.path === "string" && c.path.startsWith("/") ? c.path : "/";
    const p: Record<string, unknown> = { name: c.name, value: c.value };
    if (c.domain.startsWith(".")) p.domain = c.domain;
    else p.url = `${c.secure === true ? "https" : "http"}://${c.domain}${path}`;
    p.path = path;
    p.secure = c.secure === true;
    p.httpOnly = c.httpOnly === true;
    if (typeof c.sameSite === "string") p.sameSite = c.sameSite;
    if (c.session !== true && typeof c.expires === "number" && Number.isFinite(c.expires) && c.expires > 0) p.expires = c.expires;
    if (c.partitionKey !== undefined && c.partitionKey !== null) p.partitionKey = c.partitionKey;
    out.push(p);
  }
  return out;
}

type StoreView = Pick<SignInStore, "usable" | "named" | "openForUse" | "limit">;

/**
 * The stored sign-ins that travel out: records granted to `repo` that the store does not hold stopped, with their values.
 * "locked" when the store is closed and a granted record could not open.
 */
export function travelledSignIns(store: StoreView, repo: string): TravelledSignIn[] | "locked" {
  const out: TravelledSignIn[] = [];
  for (const fields of store.usable()) {
    if (!granted(fields, repo) || store.limit(fields.id) === "stopped") continue;
    const file = store.named(fields.name)?.file;
    if (!file) continue;
    const v = store.openForUse(file);
    if ("refused" in v) {
      if (v.refused === "locked") return "locked";
      continue;
    }
    try { out.push({ fields, username: v.username.toString("utf8"), password: v.password.toString("utf8") }); }
    finally { v.username.fill(0); v.password.fill(0); }
  }
  return out;
}

export type ExportOptions = {
  chrome: TravelChrome; repo: string;
  /** The profile's newest origins (origins.json); none: the cookies' hosts. */
  origins: () => string[];
  /** The way out only: the sign-ins that travel. */
  signIns?: () => TravelledSignIn[] | "locked";
  /** The way out only: the origin's grace time (C12, the travel: it rides in the sealed bundle). */
  idleMinutes?: number;
  /** The clock of the export's deadline (tests). */
  now?: () => number;
  log: (line: string) => void;
};

/**
 * The export: every cookie and the storage of the ORIGINS_READ newest origins. A plain bundle over BUNDLE_MAX drops the
 * largest storage first (its origin goes in `too_large`); cookies alone over it give `{ mib }`.
 */
export async function exportBundle(o: ExportOptions): Promise<{ plain: Buffer; tooLarge: string[]; signIns: "none" | "sent" | "locked" } | { mib: number }> {
  if (!AGENT_EXPORT_STORAGE || !o.chrome.port.features().has("export_storage")) throw new Error("the receiver has no export_storage");
  const read = await ownTabCommand<any>(o.chrome, "Storage.getCookies", {}, () => COOKIE_WAIT_MS);
  if (!Array.isArray(read?.cookies)) throw new Error("Storage.getCookies gave no cookies");
  const cookies = read.cookies as CdpCookie[];
  const listed = o.origins().slice(0, ORIGINS_READ);
  const origins = listed.length > 0 ? listed : cookieOrigins(cookies);

  const storage: Bundle["storage"] = [];
  const tooLarge: string[] = [];
  const now = o.now ?? (() => performance.now());
  const deadline = now() + EXPORT_DEADLINE_MS;
  let running = sizeOf(cookies);
  let skipped = 0;
  for (const origin of origins) {
    // Past the limit the rest cannot travel: asking for their storage would only read it for nothing.
    if (running > BUNDLE_MAX) { tooLarge.push(origin); continue; }
    const left = deadline - now();
    if (left <= 0) throw new Error("the export ran past its deadline");
    const a = await o.chrome.port.request("export_storage", { origin, max_bytes: STORAGE_MAX }, Math.min(EXPORT_WAIT_MS, left));
    if (a?.origin !== origin || (!a.tooLarge && (!a.storage || typeof a.storage !== "object"))) throw new Error("export_storage gave no answer for its origin");
    if (a.tooLarge) { tooLarge.push(origin); continue; }
    const size = sizeOf(a.storage);
    if (size > STORAGE_MAX) { tooLarge.push(origin); continue; }
    running += size;
    storage.push({ origin, storage: a.storage });
    if (Array.isArray(a.skipped)) skipped += a.skipped.length;
  }
  if (now() > deadline) throw new Error("the export ran past its deadline");

  let signIns: "none" | "sent" | "locked" = "none";
  const bundle: Bundle = { v: 1, repo: o.repo, cookies, storage, too_large: tooLarge };
  const given = o.signIns?.();
  if (given === "locked") signIns = "locked";
  else if (given && given.length > 0) { bundle.sign_ins = given; signIns = "sent"; }
  if (o.idleMinutes !== undefined) bundle.idle_stop_minutes = o.idleMinutes;

  const sizes = storage.map((s) => sizeOf(s));
  const drop = (i: number) => { tooLarge.push(storage[i].origin); storage.splice(i, 1); sizes.splice(i, 1); };
  let estimate = sizeOf({ ...bundle, storage: [] }) + sizes.reduce((n, x) => n + x, 0) + Math.max(0, sizes.length - 1);
  while (estimate > BUNDLE_MAX && storage.length > 0) {
    const i = sizes.indexOf(Math.max(...sizes));
    estimate -= sizes[i] + (sizes.length > 1 ? 1 : 0);
    estimate += Buffer.byteLength(storage[i].origin) + 3;
    drop(i);
  }
  let plain = Buffer.from(JSON.stringify(bundle), "utf8");
  // The estimate may be a few bytes short: the real size decides.
  while (plain.length > BUNDLE_MAX && storage.length > 0) {
    drop(sizes.indexOf(Math.max(...sizes)));
    plain = Buffer.from(JSON.stringify(bundle), "utf8");
  }
  if (plain.length > BUNDLE_MAX) return { mib: Math.ceil(plain.length / MIB) };
  o.log(`travel export: ${cookies.length} cookies, storage of ${storage.length} origins, ${tooLarge.length} origins too large, ${skipped} skipped, ${plain.length} bytes`);
  return { plain, tooLarge: [...tooLarge], signIns };
}

const isText = (x: unknown) => typeof x === "string";
const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
/** A stored sign-in's plain fields as C12 keeps them (the seal's check is the store's): approved, and granted to the bundle's repo. */
const fieldsFit = (f: unknown, repo: string): boolean => {
  if (!isObj(f) || f.v !== 1 || ![f.id, f.name, f.origin, f.path].every(isText) || !Number.isSafeInteger(f.gen) || f.approved !== true) return false;
  if (!Array.isArray(f.send_to) || !f.send_to.every(isText) || !Array.isArray(f.repos) || !f.repos.every(isText) || !f.repos.includes(repo)) return false;
  if (f.by === "agent") return isObj(f.agent) && Object.keys(f.agent).length === 2 && (f.agent.repo === null || isText(f.agent.repo)) && isText(f.agent.scope);
  return (f.by === "operator" || f.by === "offer") && !Object.hasOwn(f, "agent");
};

function shape(plain: Buffer, repo: string): Bundle {
  let b: any;
  try { b = JSON.parse(plain.toString("utf8")); } catch { throw new Error("the bundle is not JSON"); }
  if (!isObj(b) || b.v !== 1 || typeof b.repo !== "string" || !Array.isArray(b.cookies) || !Array.isArray(b.too_large) || !Array.isArray(b.storage)
    || !b.storage.every((s: any) => isObj(s) && typeof s.origin === "string" && isObj(s.storage))) throw new Error("the bundle has the wrong shape");
  if (b.repo !== repo) throw new Error("the bundle is for another repo");
  if (b.sign_ins !== undefined && !(Array.isArray(b.sign_ins) && b.sign_ins.every((s: any) => isObj(s) && fieldsFit(s.fields, repo) && isText(s.username) && isText(s.password)))) {
    throw new Error("the bundle has the wrong shape");
  }
  return b as Bundle;
}

const keyOf = (c: Record<string, any>) => JSON.stringify([c.domain, c.name, c.path, c.partitionKey?.topLevelSite ?? null]);

/** The cookies that the check keeps, domain by domain (the check's rule for the box's own cookies); the rest are counted. */
function kept(cookies: readonly CdpCookie[], send: TravelSend): CdpCookie[] {
  const groups = new Map<string, CdpCookie[]>();
  for (const c of cookies) {
    if (typeof c?.domain !== "string") continue;
    const d = bare(c.domain);
    groups.set(d, [...(groups.get(d) ?? []), c]);
  }
  const out: CdpCookie[] = [];
  for (const [domain, list] of groups) {
    const c2 = list.map((c) => c2Cookie(c)).filter((c) => c !== null);
    const r = send.check({ v: 1, domain, url: `https://${domain}/`, origin: `https://${domain}`, cookies: c2, storage: emptyStorage() });
    if ("error" in r) continue;
    const keep = new Set(r.state.cookies.map(keyOf));
    out.push(...list.filter((c) => { const x = c2Cookie(c); return x !== null && keep.has(keyOf(x)); }));
  }
  return out;
}
const emptyStorage = () => ({ local: {}, session: {}, idb: [], caches: [] });

/**
 * The import: every origin and every cookie is checked first; then one C4 `import` for each origin with storage (with the
 * cookies under its host); then, on the way back, `Storage.clearCookies`; then `Storage.setCookies` of the cookies that
 * the check keeps. A failed storage import leaves the cookies of the jar as they are. Gives the way out's sign-ins; the way back has none.
 */
export async function importBundle(o: {
  plain: Buffer; repo: string; chrome: TravelChrome; back: boolean; send: TravelSend;
  /** Each import's domain and its count of cookies set (a profile's `cookie_loss` record). */
  imported?: (domain: string, cookiesSet: number) => void;
  /** The origins of the storage that came in, in the bundle's order (the serving box keeps them for its way back). */
  stored?: (origins: string[]) => void;
  /** The way out's `idle_stop_minutes` (the origin's own): the serving box keeps the smaller of the two. */
  idle?: (minutes: number) => void;
  log: (line: string) => void;
}): Promise<TravelledSignIn[]> {
  const b = shape(o.plain, o.repo);
  if (typeof b.idle_stop_minutes === "number" && Number.isFinite(b.idle_stop_minutes) && b.idle_stop_minutes > 0) o.idle?.(b.idle_stop_minutes);
  const checks: Checked[] = [];
  const stored: string[] = [];
  let skippedOrigins = 0;
  for (const { origin, storage } of b.storage) {
    let host: string;
    try { host = new URL(origin).hostname; } catch { throw new Error("an import was refused: its origin"); }
    const mine = b.cookies.filter((c) => typeof c?.domain === "string" && domainUnder(bare(c.domain), host));
    const checked = o.send.check({ v: 1, domain: host, url: `${origin}/`, origin, cookies: mine.map((c) => c2Cookie(c)).filter((c) => c !== null), storage });
    if ("error" in checked) {
      // The check's refusal of the origin's domain is the box's own host: that state must not travel, and it must not break each travel.
      if (/\(field domain\)$/.test(checked.error)) { skippedOrigins++; continue; }
      throw new Error(`an import was refused: ${checked.error}`);
    }
    checks.push(checked);
    stored.push(origin);
  }
  const cookies = kept(b.cookies, o.send);
  const port = receiverPortOf(o.chrome.port);
  for (const checked of checks) {
    const r = await o.send.importTo(port, checked, undefined, o.imported);
    if ("error" in r) throw new Error(`an import failed: ${r.error}`);
    if (r.errors > 0) throw new Error(`an import failed: ${r.errors} problems`);
  }
  if (o.back) await ownTabCommand(o.chrome, "Storage.clearCookies", {}, () => COOKIE_WAIT_MS);
  await ownTabCommand(o.chrome, "Storage.setCookies", { cookies: cookieParams(cookies) }, () => COOKIE_WAIT_MS);
  o.stored?.(stored);
  o.log(`travel import${o.back ? " (back)" : ""}: ${cookies.length} cookies, ${b.cookies.length - cookies.length} cookies dropped, storage of ${checks.length} origins, ${skippedOrigins} origins skipped`);
  return o.back ? [] : (b.sign_ins ?? []);
}
