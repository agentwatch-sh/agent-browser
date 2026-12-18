// `agent-browser page-capture <url> --allow-file FILE --shot FILE` (the README, "PageCapture without agentwatch"):
// page-fetch's whole run (page-fetch-cli.ts, each of its guards) and one full-page PNG of the page that it fetched, taken
// by the core's step on the open page, after the ready wait and before the window ends (page-fetch.ts, FetchStep). The
// first caller is the support agent, which keeps the image of one public page as evidence. The allow file's asset
// setting is page-capture's alone (page-capture-assets.ts).

import { accessSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { UsageError } from "./errors.ts";
import { ASSETS_OFF, assetNetwork, type AssetDeps, type AssetNetwork } from "./page-capture-assets.ts";
import { answerDoc, runFetchCommand, whole, write, type FetchCommand, type IO, type PageFetchDeps, type Values } from "./page-fetch-cli.ts";
import type { FetchStepOutcome, FetchStepPage } from "./service/fetch/page-fetch.ts";

export const PAGE_CAPTURE_USAGE = "usage: agent-browser page-capture <url> --allow-file FILE --shot FILE [--max-height N] [--mode main|whole] [--offset N] [--max-chars N] [--chrome PATH] [--json]";
export const PAGE_CAPTURE_FLAGS = { shot: { type: "string" }, "max-height": { type: "string" } } as const;
export const MAX_HEIGHT_DEFAULT = 10_000;
export const MAX_HEIGHT_LIMIT = 16_384;
/** chromeArgs' --window-size and the core's window: the page lays out at this width, and the capture has it. */
export const SHOT_WIDTH = 1280;
/**
 * The step's limit. Measured on the Linux server (Chromium 156, headless, a local page, 2026-12-17), Chrome's capture
 * alone: a page of coloured rows 16,384 px tall took 0.8 s (0.58 MB); random pixels, the largest PNG there is, took 1.2 s
 * at 4,096 px (15.8 MB), 2.6 s at 10,000 px (38.5 MB) and 4.4 s at 16,384 px (63 MB).
 */
export const CAPTURE_MS = 30_000;
/** The largest PNG. From the same measurement: random pixels pass it between 8,050 px (30.8 MB) and 10,000 px (38.5 MB). */
export const SHOT_MAX_BYTES = 32 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What the tests give in place of the real parts: page-fetch's, a shorter limit, a smaller cap, the write of the file's bytes, and the asset setting's system and proxy connect. */
export type PageCaptureDeps = PageFetchDeps & { captureMs?: number; maxBytes?: number; put?: Put } & Omit<AssetDeps, "resolve">;
/** One write of the file's bytes from `at`: the count written. */
export type Put = (fd: number, buf: Buffer, at: number, length: number) => number;

export type Shot = { png: Buffer; width: number; height: number; cut: boolean };

/** Only this error's text reaches the answer: any other error of the step gives a fixed sentence (Chrome's texts can hold a URL). */
export class CaptureError extends Error {}

/** The pixel size from the PNG's own header (IHDR), or an error for bytes that are no PNG. */
export function pngSize(png: Buffer): { width: number; height: number } {
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.readUInt32BE(8) !== 13 || png.toString("latin1", 12, 16) !== "IHDR") throw new CaptureError("Chrome's image is no PNG.");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (width < 1 || height < 1) throw new CaptureError("Chrome's image is no PNG.");
  return { width, height };
}

/** The core's step: the page's content height, at most `maxHeight`, at the window's width; null for a PDF. */
export async function capture(page: FetchStepPage, maxHeight: number, maxBytes = SHOT_MAX_BYTES): Promise<Shot | null> {
  if (page.kind !== "html") return null;
  const metrics = await page.send("Page.getLayoutMetrics");
  const full = Math.ceil(Number(metrics?.cssContentSize?.height));
  if (!Number.isSafeInteger(full) || full < 1) throw new CaptureError("The page gave no height.");
  const height = Math.min(full, maxHeight);
  const shot = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: SHOT_WIDTH, height, scale: 1 } });
  const data = shot?.data;
  if (typeof data !== "string" || data.length === 0) throw new CaptureError("Chrome gave no image.");
  const tooLarge = () => new CaptureError(`The image is larger than ${maxBytes / (1024 * 1024)} MiB; a smaller --max-height gives a smaller one.`);
  // The base64 text gives the size before the decode, so a refused image is never decoded.
  if (Math.floor(data.length / 4) * 3 - 2 > maxBytes) throw tooLarge();
  const png = Buffer.from(data, "base64");
  if (png.length > maxBytes) throw tooLarge();
  return { png, ...pngSize(png), cut: full > maxHeight };
}

/**
 * The PNG as one new file: never a file that is there (also a symbolic link), mode 0600 under any umask. After a failure
 * past the open, the file that the open made goes, checked by its device and inode: a file that replaced it stays, and
 * with no device and inode (a failed fstat) nothing goes.
 */
export function writeShot(path: string, png: Buffer, put: Put = (fd, buf, at, length) => writeSync(fd, buf, at, length)): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let made: { dev: number; ino: number } | null = null, closed = false;
  try {
    const st = fstatSync(fd);
    made = { dev: st.dev, ino: st.ino };
    fchmodSync(fd, 0o600);
    for (let at = 0; at < png.length;) {
      const n = put(fd, png, at, png.length - at);
      if (!(n > 0)) throw new Error("the write wrote nothing");
      at += n;
    }
    closed = true;
    closeSync(fd);
  } catch (e) {
    if (!closed) try { closeSync(fd); } catch {}
    try {
      const now = lstatSync(path, { throwIfNoEntry: false });
      if (now && made !== null && now.dev === made.dev && now.ino === made.ino) unlinkSync(path);
    } catch {}
    throw e;
  }
}

type Options = { path: string; maxHeight: number };
const errno = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? "error";

function check(values: Values): Options {
  const shot = typeof values.shot === "string" ? values.shot : "";
  if (!shot) throw new UsageError(`--shot is required: the new file of the PNG; ${PAGE_CAPTURE_USAGE}`);
  const path = resolve(shot);
  // The text form names the path on one line.
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(path)) throw new UsageError("--shot: the path holds a control character");
  const folder = "--shot: its folder does not exist or is not a folder";
  let there;
  try { there = lstatSync(path, { throwIfNoEntry: false }); }
  catch (e) { throw new UsageError(errno(e) === "ENOTDIR" ? folder : `--shot: the path cannot be checked (${errno(e)})`); }
  if (there) throw new UsageError("--shot: something is at that path already (a file, a folder or a symbolic link); page-capture never overwrites");
  let dir;
  try { dir = statSync(dirname(path)); }
  catch (e) { throw new UsageError(errno(e) === "ENOENT" || errno(e) === "ENOTDIR" ? folder : `--shot: its folder cannot be checked (${errno(e)})`); }
  if (!dir.isDirectory()) throw new UsageError(folder);
  try { accessSync(dirname(path), constants.W_OK | constants.X_OK); }
  catch { throw new UsageError("--shot: this user cannot write a file in its folder"); }
  const raw = typeof values["max-height"] === "string" ? values["max-height"] : undefined;
  const maxHeight = raw === undefined ? MAX_HEIGHT_DEFAULT : whole(raw);
  if (maxHeight === null || maxHeight < 1 || maxHeight > MAX_HEIGHT_LIMIT) throw new UsageError(`--max-height must be a whole number from 1 to ${MAX_HEIGHT_LIMIT}`);
  return { path, maxHeight };
}

function failure(s: FetchStepOutcome<Shot | null> | null, ms: number): string {
  if (s === null) return "No fetch window ran the capture.";
  if (s.ok) return "Chrome gave no image.";
  if (s.why === "timeout") return `The capture did not finish within ${ms / 1000} s.`;
  if (s.why === "changed") return "The page went on to another document, or its fetch window ended, while it was captured.";
  return s.error instanceof CaptureError ? s.error.message : "Chrome could not capture the page.";
}

function command(deps: PageCaptureDeps): FetchCommand<Options, Shot | null> {
  const ms = deps.captureMs ?? CAPTURE_MS;
  let net: AssetNetwork | null = null;
  const no = async (o: { json: boolean; io: IO }, code: string, sentence: string, exit: number) => {
    const message = `Not captured (${code}): ${sentence}`;
    await write(o.io.stdout, o.json ? `${JSON.stringify({ ok: false, code, message })}\n` : `${message}\n`);
    return exit;
  };
  return {
    name: "page-capture", usage: PAGE_CAPTURE_USAGE, flags: Object.keys(PAGE_CAPTURE_FLAGS), check,
    network: (list, _p, log) => (net = assetNetwork(list, log, { ...(deps.resolve ? { resolve: deps.resolve } : {}), ...(deps.platform ? { platform: deps.platform } : {}), ...(deps.connect ? { connect: deps.connect } : {}) })),
    step: (p) => ({ ms, run: (page) => capture(page, p.maxHeight, deps.maxBytes) }),
    fetched: async (a, p, o) => {
      if (a.kind === "pdf") return no(o, "pdf", "The URL gives a PDF; page-capture captures only an HTML page (page-fetch reads a PDF's text).", 1);
      const s = a.step;
      if (s === null || !s.ok || s.value === null) return no(o, "capture_failed", failure(s, ms), 3);
      const shot = s.value;
      try { writeShot(p.path, shot.png, deps.put); }
      catch (e) { return no(o, "write_failed", `The PNG could not be written (${errno(e)}).`, 3); }
      const doc = { path: p.path, bytes: shot.png.length, width: shot.width, height: shot.height, cut: shot.cut };
      const assets = net?.counts() ?? ASSETS_OFF;
      const line = `Shot: ${p.path} (${shot.width}x${shot.height} pixels, ${shot.png.length} bytes${shot.cut ? `; the page is taller: cut at --max-height ${p.maxHeight}` : ""})`;
      const more = assets.on ? `Assets: ${assets.requests} requests from ${assets.hosts} other hosts\n` : "";
      await write(o.io.stdout, o.json ? `${JSON.stringify({ ...answerDoc(a), checkPage: a.checkPage, shot: doc, assets })}\n` : `${a.text.endsWith("\n") ? a.text : `${a.text}\n`}${line}\n${more}`);
      return 0;
    },
  };
}

/**
 * Run `page-capture`: the exit status (0 fetched and the PNG written, 1 not fetched or a PDF, 2 usage before Chrome
 * starts, 3 fetched but the capture or the write failed, with no PNG file).
 */
export function runPageCaptureCommand(values: Values, rest: string[], io: IO, deps: PageCaptureDeps = {}): Promise<number> {
  return runFetchCommand(command(deps), values, rest, io, deps);
}
