// The agent CRX and Chrome's external extensions file (stage 1b part 2, board ab-v16.94.9; a port of agentwatch's
// daemon/browser/crx.py and ext_id.py; chrome-extension docs/protocol.md, C1). The trust is the pinned SHA-256 and the
// pinned extension ID: the CRX's own signature is Chrome's check, and the signing key is never read. Before each start
// of a Google Chrome copy of the tools folder, the service checks the pinned CRX, stages a copy of it in the tools
// folder (agent-crx/<version>-<sha12>.crx, mode 0600) and writes the external extensions file next to the copy's binary
// (extensions/<receiver ID>.json, mode 0644 in a 0755 folder), so Chrome installs the agent package at its start.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, sep } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";
import type { ChromeCopy } from "../unit/google-chrome.ts";
import { AGENT_CRX, AGENT_CRX_SHA256, RECEIVER_ID } from "./pins.ts";

const MAGIC = Buffer.from("Cr24", "latin1");
const SIGNED_HEADER_DATA = 10000;
const CRX_ID_BYTES = 16;
/** A CRX above this is refused before its hash (agentwatch's _MAX_CRX). */
export const MAX_CRX = 16 << 20;
/** A manifest.json above this is refused. */
export const MAX_MANIFEST = 1 << 20;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;

/** A refusal of the agent package: its text is the start's reason (it names no key and no path of the box). */
export class PackageError extends Error { constructor(m: string) { super(m); this.name = "PackageError"; } }

export type CrxInfo = { path: string; extensionId: string; version: string; sha256: string };

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A Chromium extension ID from its base64 manifest key (C1): SHA-256 of the DER, the first 32 hex digits, 0-f to a-p. */
export function extensionId(keyB64: string): string {
  // Strict base64, as Python's b64decode(validate=True): no other character, and whole groups of four.
  if (typeof keyB64 !== "string" || !keyB64 || keyB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(keyB64)) throw new PackageError("the key is not base64 text");
  const digest = sha256(Buffer.from(keyB64, "base64")).slice(0, 32);
  return [...digest].map((d) => String.fromCharCode(97 + parseInt(d, 16))).join("");
}

/** The ID of an unpacked extension folder from its manifest.json `key`, or null (no file, not an object, no usable key). */
export function folderExtensionId(folder: string): string | null {
  let m: unknown;
  try { m = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")); } catch { return null; }
  if (m === null || typeof m !== "object" || Array.isArray(m)) return null;
  const key = (m as Record<string, unknown>).key;
  if (typeof key !== "string" || !key) return null;
  try { return extensionId(key); } catch { return null; }
}

function varint(data: Buffer, pos: number): [number, number] {
  let value = 0, shift = 0;
  while (pos < data.length && shift < 64) {
    const b = data[pos++];
    value += (b & 0x7f) * 2 ** shift;
    if (!(b & 0x80)) return [value, pos];
    shift += 7;
  }
  throw new Error("bad varint");
}

/** (number, bytes) of each length-delimited field of a protobuf message; other wire types are skipped. */
function* fields(data: Buffer): Generator<[number, Buffer]> {
  let pos = 0;
  while (pos < data.length) {
    let tag: number;
    [tag, pos] = varint(data, pos);
    const wire = tag % 8;
    if (wire === 2) {
      let size: number;
      [size, pos] = varint(data, pos);
      if (pos + size > data.length) throw new Error("short field");
      yield [Math.floor(tag / 8), data.subarray(pos, pos + size)];
      pos += size;
    } else if (wire === 0) [, pos] = varint(data, pos);
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else throw new Error("bad wire type");
  }
}

/** The header and the ZIP bytes of a CRX3 file. */
function split(data: Buffer): [Buffer, Buffer] {
  if (data.length < 12 || !data.subarray(0, 4).equals(MAGIC)) throw new Error("not a CRX file");
  if (data.readUInt32LE(4) !== 3) throw new Error("not a CRX3 file");
  const size = data.readUInt32LE(8);
  if (12 + size > data.length) throw new Error("the CRX header is cut off");
  return [data.subarray(12, 12 + size), data.subarray(12 + size)];
}

/** The extension ID that the CRX3 header names (its signed data's crx_id: 16 bytes, each nibble 0-f as a-p). */
export function crxHeaderId(data: Buffer): string {
  const [header] = split(data);
  const ids: Buffer[] = [];
  for (const [num, payload] of fields(header)) {
    if (num !== SIGNED_HEADER_DATA) continue;
    for (const [inner, value] of fields(payload)) if (inner === 1) ids.push(value);
  }
  if (!ids.length) throw new Error("the CRX header holds no id");
  if (ids.length !== 1) throw new Error("the CRX header holds more than one id");
  if (ids[0].length !== CRX_ID_BYTES) throw new Error("the CRX id is not 16 bytes");
  return [...ids[0]].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join("");
}

type ZipEntry = { name: string; flags: number; method: number; crc: number; csize: number; usize: number; local: number };

/** The entries of a ZIP file's central directory, in order (no ZIP64). */
function* zipEntries(zip: Buffer): Generator<ZipEntry> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("no ZIP end record");
  const count = zip.readUInt16LE(eocd + 10), cdOffset = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("a ZIP64 file");
  let at = cdOffset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw new Error("a bad ZIP directory");
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16);
    const csize = zip.readUInt32LE(at + 20), usize = zip.readUInt32LE(at + 24);
    const n = zip.readUInt16LE(at + 28), e = zip.readUInt16LE(at + 30), c = zip.readUInt16LE(at + 32), local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + n).toString("utf8");
    at += 46 + n + e + c;
    yield { name, flags, method, crc, csize, usize, local };
  }
}

/** The bytes of one entry (stored or deflated, no encryption), at most `max`; `what` names it in an error. */
function zipRead(zip: Buffer, m: ZipEntry, max: number, what: string): Buffer {
  if (m.flags & 1) throw new Error("an encrypted ZIP member");
  if (m.usize > max) throw new Error(`${what} is too large`);
  if (m.local + 30 > zip.length || zip.readUInt32LE(m.local) !== 0x04034b50) throw new Error("a bad ZIP member");
  const start = m.local + 30 + zip.readUInt16LE(m.local + 26) + zip.readUInt16LE(m.local + 28);
  if (start + m.csize > zip.length) throw new Error("a ZIP member is cut off");
  const raw = zip.subarray(start, start + m.csize);
  let out: Buffer;
  if (m.method === 0) out = Buffer.from(raw);
  else if (m.method === 8) out = inflateRawSync(raw, { maxOutputLength: max + 1 });
  else throw new Error(`a ZIP member of method ${m.method}`);
  if (out.length > max) throw new Error(`${what} is too large`);
  if (out.length !== m.usize || crc32(out) !== m.crc) throw new Error("a ZIP member with a bad CRC");
  return out;
}

/** One member of a ZIP file (stored or deflated, no encryption, no ZIP64), read through its central directory entry. */
export function zipMember(zip: Buffer, name: string, max: number): Buffer {
  for (const m of zipEntries(zip)) if (m.name === name) return zipRead(zip, m, max, "the manifest");
  throw new Error(`no ${name} in the ZIP`);
}

/** The manifest.json of the ZIP after the CRX3 header. */
export function crxManifest(data: Buffer): Record<string, unknown> {
  const [, body] = split(data);
  const raw = zipMember(body, "manifest.json", MAX_MANIFEST);
  const m: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  if (m === null || typeof m !== "object" || Array.isArray(m)) throw new Error("the manifest is not an object");
  return m as Record<string, unknown>;
}

function checkVersion(version: string): void {
  if (!VERSION_RE.test(version) || version.includes("..")) throw new PackageError("the version of the agent extension package is not a plain version text");
}

/** Check the CRX at `path` against the pins: its SHA-256, the header's ID and the manifest key's ID, a plain version. */
export function checkCrx(path: string = AGENT_CRX, o: { sha256?: string; extensionId?: string } = {}): CrxInfo {
  const want = o.sha256 ?? AGENT_CRX_SHA256, id = o.extensionId ?? RECEIVER_ID;
  let data: Buffer;
  try { data = readFileSync(path); }
  catch (e) { throw new PackageError(`the agent extension package cannot be read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  if (data.length > MAX_CRX) throw new PackageError("the agent extension package is too large");
  const digest = sha256(data);
  if (digest !== want) throw new PackageError("the agent extension package does not match its pinned SHA-256");
  let headerId: string, manifest: Record<string, unknown>;
  try { headerId = crxHeaderId(data); manifest = crxManifest(data); }
  catch (e) { throw new PackageError(`the agent extension package is not a CRX3 file (${(e as Error).message})`); }
  if (headerId !== id) throw new PackageError("the agent extension package header names another extension ID");
  let keyId: string | null = null;
  try { keyId = typeof manifest.key === "string" && manifest.key ? extensionId(manifest.key) : null; } catch {}
  if (keyId !== id) throw new PackageError("the manifest key of the agent extension package gives another extension ID");
  const version = manifest.version;
  if (typeof version !== "string" || !version) throw new PackageError("the manifest of the agent extension package has no version");
  checkVersion(version);
  return { path, extensionId: id, version, sha256: digest };
}

/** Make `folder` with `mode`; refuse a link (also one that comes between the check and the use). */
function plainDir(folder: string, mode: number): void {
  const name = folder.split(sep).pop();
  const st = lstatSync(folder, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) throw new PackageError(`${name} is a symlink`);
  mkdirSync(folder, { recursive: true, mode });
  const after = lstatSync(folder);
  if (after.isSymbolicLink() || !after.isDirectory()) throw new PackageError(`${name} is not a plain folder`);
  chmodSync(folder, mode);
}

/** Replace `folder/name` with `data` (mode `mode`): a new file with no link followed, its fsync, then a rename. */
function writeAtomic(folder: string, name: string, data: Uint8Array, mode: number): string {
  const target = join(folder, name), tmp = join(folder, `.${name}.${randomBytes(8).toString("hex")}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try {
    try { writeSync(fd, data); } finally { closeSync(fd); }
    chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
  return target;
}

/** Copy the checked CRX to <tools>/agent-crx/<version>-<sha12>.crx (0600; the bytes are hashed again: they must be the checked ones). */
export function stageCrx(info: CrxInfo, tools: string): string {
  checkVersion(info.version);
  const data = readFileSync(info.path);
  const digest = sha256(data);
  if (digest !== info.sha256) throw new PackageError("the agent extension package changed after its check");
  const folder = join(tools, "agent-crx");
  plainDir(folder, 0o700);
  return writeAtomic(folder, `${info.version}-${digest.slice(0, 12)}.crx`, data, 0o600);
}

/** Whether a profile's Extensions folder holds the unpacked receiver `version` (Chrome unpacks an update there and applies it at its next start). */
export function receiverUnpacked(profile: string, version: string, id: string = RECEIVER_ID): boolean {
  const dir = join(profile, "Default", "Extensions", id);
  try {
    return readdirSync(dir).some((n) => n.startsWith(`${version}_`) && existsSync(join(dir, n, "manifest.json")));
  } catch { return false; }
}

/** Where the external extensions file of `copy` goes: extensions/<receiver ID>.json next to the copy's binary (after links). */
export function extensionFile(copy: ChromeCopy, id: string = RECEIVER_ID): string {
  return join(dirname(realpathSync(copy.binary)), "extensions", `${id}.json`);
}

/**
 * The version of the external extensions file of `copy` from an earlier start, when that file is still good for the
 * current pin: it names a staged CRX in <tools>/agent-crx/ whose bytes have the pinned SHA-256; else null (review-110
 * B1: after a pin change the old receiver never starts).
 */
export function pinnedLastFile(copy: ChromeCopy, tools: string, sha: string = AGENT_CRX_SHA256): string | null {
  try {
    const j = JSON.parse(readFileSync(extensionFile(copy), "utf8"));
    // An absolute path only: Chrome reads a relative one against the file's folder (review-110b).
    if (typeof j?.external_crx !== "string" || !isAbsolute(j.external_crx) || typeof j?.external_version !== "string") return null;
    const folder = realpathSync(join(tools, "agent-crx")), crx = realpathSync(j.external_crx);
    if (dirname(crx) !== folder || sha256(readFileSync(crx)) !== sha) return null;
    checkVersion(j.external_version);
    return j.external_version;
  } catch { return null; }
}

/** True when `child` is `root` or under it. */
const under = (child: string, root: string) => child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);

/**
 * Write Chrome's external extensions file next to the binary of `copy`, a copy under `chromes` (the tools folder's
 * google-chrome/, after links): {"external_crx":"<staged CRX>","external_version":"<version>"}. A copy outside it is refused.
 */
export function writeExtensionFile(copy: ChromeCopy, crx: string, info: CrxInfo, chromes: string): string {
  let root: string, copyRoot: string, binary: string;
  try { root = realpathSync(chromes); copyRoot = realpathSync(copy.root); binary = realpathSync(copy.binary); }
  catch { throw new PackageError("the Chrome copy is not inside the tools folder"); }
  if (copyRoot === root || !under(copyRoot, root) || binary === copyRoot || !under(binary, copyRoot)) throw new PackageError("the Chrome copy is not inside the tools folder");
  checkVersion(info.version);
  const folder = join(dirname(binary), "extensions");
  plainDir(folder, 0o755);
  const body = Buffer.from(JSON.stringify({ external_crx: crx, external_version: info.version }), "utf8");
  return writeAtomic(folder, `${info.extensionId}.json`, body, 0o644);
}

/**
 * The agent package for one start of a Google Chrome copy: check the pinned CRX, stage it in the tools folder and write
 * the copy's external extensions file. Returns the staged CRX's version (the receiver that Chrome installs).
 */
export function prepareAgentPackage(copy: ChromeCopy, tools: string, chromes: string, crx: string = AGENT_CRX): string {
  const info = checkCrx(crx);
  writeExtensionFile(copy, stageCrx(info, tools), info, chromes);
  return info.version;
}

// ------------------------------------------------------------------ the Mac's folder for "Load unpacked" (board ab-v16.94.19)

/** The unpacked files of the agent package above this, in all, are refused. */
export const MAX_UNPACKED = 64 << 20;
/** The folder of the agent package in the state folder on the Mac: the operator's "Load unpacked" names it once for each agent profile. */
export const PACKAGE_FOLDER = "agent-package";

/** A member's name that stays in its folder: relative, no empty, `.` or `..` part, no backslash and no NUL. */
function memberName(name: string): string {
  const parts = name.split("/");
  if (!name || parts.some((p) => p === "" || p === "." || p === "..") || /[\\\0]/.test(name)) throw new Error(`a ZIP member named ${JSON.stringify(name.slice(0, 80))}`);
  return name;
}

/**
 * The files of the CRX's ZIP, by name (a folder entry, `lib/`, gives no file): the same files as Chrome installs from the
 * CRX. A name that leaves the folder, a name twice (also in another case: the Mac's disk ignores case), and more than
 * MAX_UNPACKED bytes in all are refused.
 */
export function crxFiles(data: Buffer): Map<string, Buffer> {
  const [, body] = split(data);
  const out = new Map<string, Buffer>(), seen = new Set<string>();
  let total = 0;
  for (const m of zipEntries(body)) {
    if (m.name.endsWith("/")) { memberName(m.name.slice(0, -1)); continue; }
    const name = memberName(m.name);
    if (seen.has(name.toLowerCase())) throw new Error(`a ZIP member named ${JSON.stringify(name.slice(0, 80))} twice`);
    seen.add(name.toLowerCase());
    const b = zipRead(body, m, MAX_UNPACKED - total, "the unpacked package");
    total += b.length;
    out.set(name, b);
  }
  return out;
}

/** True when `folder` is a plain folder (no link) whose files of `files` hold the same bytes, each a plain file in it. */
function holdsFiles(folder: string, files: Map<string, Buffer>): boolean {
  try {
    if (!lstatSync(folder).isDirectory()) return false;
    const real = realpathSync(folder);
    for (const [name, bytes] of files) {
      const p = join(folder, name);
      if (!lstatSync(p).isFile() || realpathSync(p) !== join(real, name) || !readFileSync(p).equals(bytes)) return false;
    }
    return true;
  } catch { return false; }
}

/** The pinned CRX, checked, and its files. */
function pinnedFiles(crx: string, o: { sha256?: string; extensionId?: string }): { info: CrxInfo; files: Map<string, Buffer> } {
  const info = checkCrx(crx, o);
  const data = readFileSync(info.path);
  if (sha256(data) !== info.sha256) throw new PackageError("the agent extension package changed after its check");
  try { return { info, files: crxFiles(data) }; } catch (e) { throw new PackageError(`the agent extension package cannot be unpacked (${(e as Error).message})`); }
}

/**
 * Whether unpackAgentPackage would write `folder` now (a file of the pinned package differs or is missing), with the
 * package's version; it writes nothing (the Mac profiles design, 5.1: the pin's wait while a Chrome loads the folder).
 */
export function agentPackageDiffers(folder: string, crx: string = AGENT_CRX, o: { sha256?: string; extensionId?: string } = {}): { version: string; differs: boolean } {
  const { info, files } = pinnedFiles(crx, o);
  return { version: info.version, differs: !holdsFiles(folder, files) };
}

/** Remove `path` (a folder that a swap left); on a failure add its path and the error's code to `left`. */
function removeLeftover(path: string, left: string[]): void {
  try { rmSync(path, { recursive: true, force: true }); }
  catch (e) { left.push(`${path} (${(e as NodeJS.ErrnoException).code ?? (e as Error).name})`); }
}

/**
 * The Mac (board ab-v16.94.19; the design, section 10): the pinned agent package, unpacked into `folder` for the
 * operator's "Load unpacked" (once for each agent profile). The CRX is checked against the pins first; the folder then
 * holds the CRX's files, the same bytes (its manifest's `key` gives the receiver's ID). When a file differs or is
 * missing (the first start, a new pin), the files go into a new folder next to it, which then takes its name: Chrome
 * loads an unpacked extension from its folder at each start, so the next start runs the new receiver with no new load.
 * Other files in the folder (a `.DS_Store` of the file dialog) are left as they are. The caller writes it only while no
 * agent Chrome runs. Returns the package's version, whether it wrote the folder, and `left`: the folders of a swap
 * (`.<name>.<tag>.tmp` and `.<name>.<tag>.old`) that it could not remove, which the next call tries again; a failed
 * remove never fails the call. Each call first removes such folders that an earlier call or a crash left (review-147
 * note 3, board ab-v16.94.21).
 */
export function unpackAgentPackage(folder: string, crx: string = AGENT_CRX, o: { sha256?: string; extensionId?: string } = {}): { version: string; written: boolean; left?: string[] } {
  const { info, files } = pinnedFiles(crx, o);
  const parent = dirname(folder), name = folder.split(sep).pop()!, left: string[] = [];
  let names: string[] = [];
  try { names = readdirSync(parent); } catch { /* the write below names the error */ }
  for (const n of names) if (n.startsWith(`.${name}.`) && /^[0-9a-f]{16}\.(tmp|old)$/.test(n.slice(name.length + 2))) removeLeftover(join(parent, n), left);
  const done = (written: boolean) => ({ version: info.version, written, ...(left.length ? { left } : {}) });
  if (holdsFiles(folder, files)) return done(false);
  const tag = randomBytes(8).toString("hex");
  const fresh = join(parent, `.${name}.${tag}.tmp`), old = join(parent, `.${name}.${tag}.old`);
  mkdirSync(fresh, { mode: 0o700 });
  let moved = false;
  try {
    for (const [member, bytes] of files) {
      mkdirSync(dirname(join(fresh, member)), { recursive: true, mode: 0o700 });
      writeFileSync(join(fresh, member), bytes, { mode: 0o600, flag: "wx" });
    }
    // The old folder (or whatever has its name) moves aside, the new one takes the name, then the old one goes.
    if (lstatSync(folder, { throwIfNoEntry: false })) { renameSync(folder, old); moved = true; }
    renameSync(fresh, folder);
  } catch (e) {
    // The old folder moves back first, so a remove of the new one that fails cannot leave the folder missing.
    if (moved && !lstatSync(folder, { throwIfNoEntry: false })) { try { renameSync(old, folder); moved = false; } catch {} }
    try { rmSync(fresh, { recursive: true, force: true }); } catch { /* the next call removes it */ }
    throw e;
  }
  // The swap worked: a remove of the old folder that fails is no failure of the start (the next call tries again).
  if (moved) removeLeftover(old, left);
  return done(true);
}
