// The travel's bundle (the Mac profiles design, 6.3; C12, the travel: the export and the import): a repo profile's
// cookies, the storage of its newest origins and, on the way out, its granted sign-ins, as one plain JSON; and that
// JSON back into a Chrome's jar and receiver. Only counts reach the log, never a cookie, a storage value or a sign-in.

import type { RecordFields } from "../signins/seal.ts";
import { granted, type SignInStore } from "../signins/store.ts";
import { AGENT_EXPORT_STORAGE } from "../package/pins.ts";
import { c2Cookie, ownTabCommand, type CdpCookie, type OwnTabChrome } from "../profiles/seed.ts";
import { cookieOrigins, ORIGINS_READ } from "./origins.ts";

/** C4's `max_bytes` of one origin's storage. */
export const STORAGE_MAX = 8_388_608;
/** C4's wait for one `export_storage`. */
export const EXPORT_WAIT_MS = 120_000;
/** The largest plain bundle (C12, the travel). */
export const BUNDLE_MAX = 67_108_864;
const COOKIE_WAIT_MS = 30_000;
const MIB = 1_048_576;

export type TravelledSignIn = { fields: RecordFields; username: string; password: string };
export type Bundle = {
  v: 1; repo: string; cookies: CdpCookie[]; storage: { origin: string; storage: Record<string, unknown> }[]; too_large: string[];
  sign_ins?: TravelledSignIn[]; idle_stop_minutes?: number;
};
/** The port is the receiver's `request` of any op: stage 1c's `importTo` takes it as it takes a ReceiverPort. */
export type TravelChrome = OwnTabChrome & {
  port: { features(): ReadonlySet<string>; request(op: string, body: Record<string, unknown>, ms: number): Promise<any> };
};
type Checked = { state: { v: 1; domain: string; url: string; origin: string; cookies: Record<string, any>[]; storage: Record<string, any> }; dropped: number };
export type TravelSend = {
  check(payload: unknown): Checked | { error: string };
  importTo(port: TravelChrome["port"], checked: Checked): Promise<{ counts: Record<string, unknown>; errors: number } | { error: string }>;
};

const bare = (d: string) => d.replace(/^\./, "").toLowerCase();
const domainUnder = (d: string, root: string) => d === root || d.endsWith(`.${root}`);
const sizeOf = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
const text = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 200);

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
  let skipped = 0;
  for (const origin of origins) {
    const a = await o.chrome.port.request("export_storage", { origin, max_bytes: STORAGE_MAX }, EXPORT_WAIT_MS);
    if (a?.tooLarge) { tooLarge.push(origin); continue; }
    if (!a?.storage || typeof a.storage !== "object" || a.origin !== origin) { skipped++; continue; }
    if (sizeOf(a.storage) > STORAGE_MAX) { tooLarge.push(origin); continue; }
    storage.push({ origin, storage: a.storage });
    if (Array.isArray(a.skipped)) skipped += a.skipped.length;
  }

  let signIns: "none" | "sent" | "locked" = "none";
  const bundle: Bundle = { v: 1, repo: o.repo, cookies, storage, too_large: tooLarge };
  const given = o.signIns?.();
  if (given === "locked") signIns = "locked";
  else if (given && given.length > 0) { bundle.sign_ins = given; signIns = "sent"; }
  if (o.idleMinutes !== undefined) bundle.idle_stop_minutes = o.idleMinutes;

  const sizes = storage.map((s) => sizeOf(s));
  const bare0 = sizeOf({ ...bundle, storage: [] });
  let total = bare0 + sizes.reduce((n, x) => n + x, 0) + Math.max(0, sizes.length - 1);
  while (total > BUNDLE_MAX && storage.length > 0) {
    const i = sizes.indexOf(Math.max(...sizes));
    total -= sizes[i] + (sizes.length > 1 ? 1 : 0);
    tooLarge.push(storage[i].origin);
    storage.splice(i, 1);
    sizes.splice(i, 1);
  }
  if (total > BUNDLE_MAX) return { mib: Math.ceil(total / MIB) };
  const plain = Buffer.from(JSON.stringify(bundle), "utf8");
  if (plain.length > BUNDLE_MAX) return { mib: Math.ceil(plain.length / MIB) };
  o.log(`travel export: ${cookies.length} cookies, storage of ${storage.length} origins, ${tooLarge.length} origins too large, ${skipped} skipped, ${plain.length} bytes`);
  return { plain, tooLarge: [...tooLarge], signIns };
}

const isText = (x: unknown) => typeof x === "string";
const fieldsFit = (f: any): boolean => f !== null && typeof f === "object" && f.v === 1 && [f.id, f.name, f.origin, f.path, f.by].every(isText) && Number.isSafeInteger(f.gen)
  && Array.isArray(f.send_to) && f.send_to.every(isText) && (f.repos === null || (Array.isArray(f.repos) && f.repos.every(isText))) && typeof f.approved === "boolean";

function shape(plain: Buffer): Bundle {
  let b: any;
  try { b = JSON.parse(plain.toString("utf8")); } catch { throw new Error("the bundle is not JSON"); }
  const isObj = (x: unknown) => x !== null && typeof x === "object" && !Array.isArray(x);
  if (!isObj(b) || b.v !== 1 || typeof b.repo !== "string" || !Array.isArray(b.cookies) || !Array.isArray(b.too_large) || !Array.isArray(b.storage)
    || !b.storage.every((s: any) => isObj(s) && typeof s.origin === "string" && isObj(s.storage))) throw new Error("the bundle has the wrong shape");
  if (b.sign_ins !== undefined && !(Array.isArray(b.sign_ins) && b.sign_ins.every((s: any) => isObj(s) && fieldsFit(s.fields) && typeof s.username === "string" && typeof s.password === "string"))) {
    throw new Error("the bundle has the wrong shape");
  }
  return b as Bundle;
}

/**
 * The import: on the way back first `Storage.clearCookies`; then one C4 `import` for each origin with storage (with the
 * cookies under its host), then `Storage.setCookies` of all cookies. Gives the way out's sign-ins; the way back has none.
 */
export async function importBundle(o: { plain: Buffer; chrome: TravelChrome; back: boolean; send: TravelSend; log: (line: string) => void }): Promise<TravelledSignIn[]> {
  const b = shape(o.plain);
  if (o.back) await ownTabCommand(o.chrome, "Storage.clearCookies", {}, () => COOKIE_WAIT_MS);
  for (const { origin, storage } of b.storage) {
    let host: string;
    try { host = new URL(origin).hostname; } catch { throw new Error("an import was refused: its origin"); }
    const mine = b.cookies.filter((c) => typeof c?.domain === "string" && domainUnder(bare(c.domain), host));
    const checked = o.send.check({ v: 1, domain: host, url: `${origin}/`, origin, cookies: mine.map((c) => c2Cookie(c)).filter((c) => c !== null), storage });
    if ("error" in checked) throw new Error(`an import was refused: ${checked.error}`);
    const r = await o.send.importTo(o.chrome.port, checked);
    if ("error" in r) throw new Error(`an import failed: ${r.error}`);
    if (r.errors > 0) throw new Error(`an import failed: ${r.errors} problems`);
  }
  await ownTabCommand(o.chrome, "Storage.setCookies", { cookies: cookieParams(b.cookies) }, () => COOKIE_WAIT_MS);
  o.log(`travel import${o.back ? " (back)" : ""}: ${b.cookies.length} cookies, storage of ${b.storage.length} origins`);
  return o.back ? [] : (b.sign_ins ?? []);
}
