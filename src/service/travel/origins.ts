// The travel's origins (the Mac profiles design, 6.2; C12, the travel: the export and the import): each repo profile's
// <state>/profiles/<key>/origins.json, the http(s) origins of the main frames that its tabs committed, and the origins
// of a profile's cookies when it has no such record. A travel exports the storage of the ORIGINS_READ newest.

import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { normalizeEntry } from "../../relay/scopes.ts";
import { writeJsonDurable } from "../unit/record.ts";

export const ORIGINS_FILE = "origins.json";
export const ORIGINS_MAX = 512;
export const ORIGINS_READ = 64;
/** The largest file that the read takes: the writer's largest file (ORIGINS_MAX origins of 267 characters) is about 138 KiB. */
export const ORIGINS_FILE_MAX = 256 * 1024;
const WRITE_MS = 1000;

/**
 * The URL's origin as the URL parser writes it, or null. Only `http:` and `https:`, and only a host that normalizeEntry
 * keeps: the receiver's export_storage (C4) refuses any other origin, so each recorded one can be exported.
 */
export function originOf(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return normalizeEntry(u.hostname) === u.hostname ? u.origin : null;
}

/** The `https` origins of the cookies' hosts, each once, in the cookies' order, at most `n`. */
export function cookieOrigins(cookies: readonly { domain: string }[], n = ORIGINS_READ): string[] {
  const out = new Set<string>();
  for (const c of cookies) {
    if (out.size >= n) break;
    const host = typeof c?.domain === "string" ? normalizeEntry(c.domain.replace(/^\./, "")) : null;
    const origin = host === null ? null : originOf(`https://${host}`);
    if (origin !== null) out.add(origin);
  }
  return [...out];
}

/** The origins of one profile: newest first, each once, at most ORIGINS_MAX. */
export class ProfileOrigins {
  private readonly path: string;
  private readonly log: (line: string) => void;
  private readonly clock: () => number;
  private readonly writeMs: number;
  private list: string[];
  private dirty = false;
  private lastWrite: number | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: { dir: string; log: (line: string) => void; clock?: () => number; writeMs?: number }) {
    this.path = join(o.dir, ORIGINS_FILE);
    this.log = o.log;
    this.clock = o.clock ?? (() => performance.now());
    this.writeMs = o.writeMs ?? WRITE_MS;
    this.list = this.read();
  }

  /** A main frame of one of the profile's tabs committed `url`. */
  committed(url: string): void {
    const origin = originOf(url);
    if (origin === null || this.list[0] === origin) return;
    this.list = [origin, ...this.list.filter((x) => x !== origin)].slice(0, ORIGINS_MAX);
    this.dirty = true;
    const wait = this.lastWrite === null ? 0 : this.lastWrite + this.writeMs - this.clock();
    if (wait <= 0) { this.flush(); return; }
    if (this.timer !== null) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush(); }, wait);
    this.timer.unref?.();
  }

  /** The origins of an import's storage, in its order, behind those that the tabs committed so far; written at once. */
  seed(origins: readonly string[]): void {
    const list = [...this.list];
    for (const x of origins) if (originOf(x) === x && !list.includes(x)) list.push(x);
    this.list = list.slice(0, ORIGINS_MAX);
    this.dirty = true;
    this.flush();
  }

  /** The file goes with its folder: no write comes after this. */
  discard(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.dirty = false;
  }

  newest(n = ORIGINS_READ): string[] { return this.list.slice(0, n); }

  /** Write a change now (the profile's stop). */
  flush(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    if (!this.dirty) return;
    this.dirty = false;
    this.lastWrite = this.clock();
    try { writeJsonDurable(this.path, { v: 1, origins: this.list }); }
    catch (e) {
      this.dirty = true;
      this.log(`${ORIGINS_FILE} cannot be written (${(e as NodeJS.ErrnoException).code ?? "error"})`);
    }
  }

  private read(): string[] {
    const text = readTaken(this.path);
    if (text === null) return [];
    let v: any = null;
    try { v = JSON.parse(text); } catch {}
    const list = v?.v === 1 && Array.isArray(v.origins) ? v.origins as unknown[] : null;
    if (list && list.length <= ORIGINS_MAX && list.every((x) => typeof x === "string" && originOf(x) === x) && new Set(list).size === list.length) return list as string[];
    this.log(`${ORIGINS_FILE} is damaged; it reads as empty`);
    return [];
  }
}

/**
 * The file's text, or null when there is no file; "" when the read does not take it: a link (no link is followed), no
 * regular file, more than ORIGINS_FILE_MAX bytes, or an error.
 */
function readTaken(path: string): string | null {
  let fd: number;
  // O_NONBLOCK: the open of a FIFO waits for no writer.
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e) { return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : ""; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > ORIGINS_FILE_MAX) return "";
    const buf = Buffer.alloc(ORIGINS_FILE_MAX + 1);
    let n = 0;
    for (let r = 1; r > 0 && n < buf.length; n += r) r = readSync(fd, buf, n, buf.length - n, null);
    return n > ORIGINS_FILE_MAX ? "" : buf.toString("utf8", 0, n);
  } catch { return ""; }
  finally { closeSync(fd); }
}
