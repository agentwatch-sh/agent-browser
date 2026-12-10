// C13, "The job's download from the network" (C11, a job's download): the pure rules of the job's response hold. Which
// response Chrome would save, the file's name, and which Chrome download is the echo of a response that the job took.

/** C13: the statuses that Chrome saves (`HandleSuccessfulServerResponse`, components/download/internal/common/download_utils.cc, tag 158.0.8127.108). */
export const SAVED_STATUS: ReadonlySet<number> = new Set([200, 201, 202, 203, 206]);

// The tables of third_party/blink/common/mime_util/mime_util.cc at tag 158.0.8127.108 (`IsSupportedMimeType`).
const IMAGE = new Set(["image/jpeg", "image/pjpeg", "image/jpg", "image/webp", "image/png", "image/apng", "image/gif", "image/bmp", "image/vnd.microsoft.icon",
  "image/x-icon", "image/x-xbitmap", "image/x-png", "image/avif"]);
const JAVASCRIPT = new Set(["application/ecmascript", "application/javascript", "application/x-ecmascript", "application/x-javascript", "text/ecmascript",
  "text/javascript", "text/javascript1.0", "text/javascript1.1", "text/javascript1.2", "text/javascript1.3", "text/javascript1.4", "text/javascript1.5",
  "text/jscript", "text/livescript", "text/x-ecmascript", "text/x-javascript"]);
const UNSUPPORTED_TEXT = new Set(["text/calendar", "text/x-calendar", "text/x-vcalendar", "text/vcalendar", "text/vcard", "text/x-vcard", "text/directory",
  "text/ldif", "text/qif", "text/x-qif", "text/x-csv", "text/x-vcf", "text/rtf", "text/comma-separated-values", "text/csv", "text/tab-separated-values",
  "text/tsv", "text/ofx", "text/vnd.sun.j2me.app-descriptor", "text/x-ms-iqy", "text/x-ms-odc", "text/x-ms-rqy", "text/x-ms-contact"]);
const NON_IMAGE = new Set(["image/svg+xml", "application/xml", "application/atom+xml", "application/rss+xml", "application/xhtml+xml", "application/json",
  "message/rfc822", "multipart/related", "multipart/x-mixed-replace"]);

/** A media type's own part, in lower case, or null (no header, or no type in it). */
export function mediaType(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const t = value.split(";")[0].trim().toLowerCase();
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(t) ? t : null;
}

/** `MustDownload` (content/browser/loader/download_utils_impl.cc, the same tag): the MHTML types over HTTP always download. */
const MHTML = new Set(["multipart/related", "message/rfc822"]);

/**
 * C13: Chrome shows a response of this type in a tab: Blink's `IsSupportedMimeType` except the MHTML types (Chrome
 * saves them over HTTP), `application/pdf` (Chrome's PDF viewer), and each `audio/*` and `video/*` type (the stated
 * limit: Chrome saves a media type that it cannot play).
 */
export function shownType(type: string): boolean {
  if (MHTML.has(type)) return false;
  if (type.startsWith("image/") && IMAGE.has(type)) return true;
  if (NON_IMAGE.has(type) || JAVASCRIPT.has(type)) return true;
  if (type.startsWith("text/")) return !UNSUPPORTED_TEXT.has(type);
  if (type.startsWith("application/") && type.endsWith("+json")) return true;
  if (type === "application/pdf") return true;
  return type.startsWith("audio/") || type.startsWith("video/");
}

export type Header = { name: string; value: string };
const header = (headers: readonly Header[] | undefined, name: string): string | null => {
  const h = (headers ?? []).find((x) => typeof x?.name === "string" && x.name.toLowerCase() === name);
  return h && typeof h.value === "string" ? h.value : null;
};

/** `Content-Disposition`'s type is `attachment` (any case). */
export function isAttachment(value: string | null): boolean {
  return typeof value === "string" && value.split(";")[0].trim().toLowerCase() === "attachment";
}

/**
 * C13: a paused response at the response stage is a download response: a status that Chrome saves, and an attachment,
 * a type that Chrome does not show, or a type of `extra` (the kind's capture, while it runs). A response with no
 * `Content-Type` counts as shown. `anyType`: the main response of a tab that the relay opened for a link with download
 * (C11), which Chrome saves whatever its type.
 */
export function isDownloadResponse(p: { responseStatusCode?: number; responseHeaders?: Header[] }, extra: readonly string[] = [], anyType = false): boolean {
  if (typeof p.responseStatusCode !== "number" || !SAVED_STATUS.has(p.responseStatusCode)) return false;
  if (anyType || isAttachment(header(p.responseHeaders, "content-disposition"))) return true;
  const type = mediaType(header(p.responseHeaders, "content-type"));
  return type !== null && (!shownType(type) || extra.includes(type));
}

/** The response's `Content-Length` when it is a plain count and no content encoding changes the body; else null. */
export function plainLength(headers: readonly Header[] | undefined): number | null {
  const enc = header(headers, "content-encoding");
  if (enc !== null && enc.trim().toLowerCase() !== "identity") return null;
  const v = header(headers, "content-length");
  return v !== null && /^\s*[0-9]{1,15}\s*$/.test(v) ? Number(v) : null;
}

const NAME_LIMIT = 200;
/** C13: the file's name from the response: `filename*` (UTF-8) or `filename`, else the URL's last path segment, else `download`. */
export function fileName(headers: readonly Header[] | undefined, url: string): string {
  const disp = header(headers, "content-disposition") ?? "";
  let raw: string | null = null;
  const star = /(?:^|;)\s*filename\*\s*=\s*([^;]*)/i.exec(disp);
  if (star) {
    const m = /^utf-8'[^']*'(.*)$/i.exec(star[1].trim());
    if (m) { try { raw = decodeURIComponent(m[1]); } catch { raw = null; } }
  }
  if (raw === null) {
    const plain = /(?:^|;)\s*filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]*)/i.exec(disp);
    if (plain) raw = plain[2] !== undefined ? plain[2].replace(/\\(.)/g, "$1") : plain[1].trim();
  }
  if (raw === null || raw === "") {
    try { const segs = new URL(url).pathname.split("/"); raw = decodeURIComponent(segs[segs.length - 1] ?? ""); } catch { raw = ""; }
  }
  return cleanName(raw);
}

/** C13: the part after the last `/` or `\`, no control character and none of `:*?"<>|`, no leading dot or space, at most 200 bytes of UTF-8. */
export function cleanName(raw: string): string {
  let s = raw.split(/[/\\]/).pop() ?? "";
  s = s.replace(/[\u0000-\u001f\u007f-\u009f:*?"<>|]/g, "").replace(/^[. ]+/, "");
  let out = "";
  for (const ch of s) {
    if (Buffer.byteLength(out + ch, "utf8") > NAME_LIMIT) break;
    out += ch;
  }
  return out === "" ? "download" : out;
}

/** C13: a Chrome download of a taken or failed URL within this time of its response is that response's, when Chrome ends it at once. */
export const ECHO_MS = 2_000;
/** C13: that download's `canceled` within this time of its begin. */
export const ECHO_CANCEL_MS = 1_000;

/** The URLs of the responses that the job took or failed at its hold, with their times. */
export class EchoBook {
  private readonly at = new Map<string, number>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) { this.now = now; }
  note(url: string): void {
    const t = this.now();
    this.at.set(url, t);
    for (const [u, when] of this.at) if (t - when > ECHO_MS) this.at.delete(u);
  }
  /** A download of `url` that begins now may be the echo of a response that the job took or failed. */
  may(url: string): boolean {
    const when = this.at.get(url);
    return when !== undefined && this.now() - when <= ECHO_MS;
  }
}
