// The hiding of a typed value in what the model sends a client (contract C11, type_secret: the value back to the agent).
// The service gives the model one watch for each value that type_secret typed into a tab; the model keeps it until the
// tab closes and applies every watch to each answer and event that goes to any client connection. The relay knows no
// value and no form of one: the watch's own functions (the forms of act-rules.ts' passwordForms) do the work.

/** One typed value's watch: its hiding in a text and in bytes, and its guard's judge of a client's change of a paused request. */
export type SecretWatch = {
  /** The text with each form of the value replaced; the same text when it holds none. */
  hide(text: string): string;
  /** The bytes with each form of the value overwritten in place, or null when they hold none. */
  hideBytes(bytes: Buffer): Buffer | null;
  /**
   * True when `request.url`'s origin is outside the stored sign-in's `send_to` and the request's body (what a client's change
   * adds) holds the value or is not given (the guard fails the change). The URL is only the place: it is never searched.
   */
  stops(request: { url?: unknown; method?: unknown; postData?: unknown; hasPostData?: unknown; postDataEntries?: unknown }): boolean;
};

/** C11, type_secret, the limits (a restart): an entry of the service's file of the watched tabs. */
export type WatchedTab = { tab: number; target: string | null; scope: string; at: string };
/** The service's file of the watched tabs (src/service/signins/watch-file.ts). */
export interface WatchFile {
  /**
   * The entries of an earlier run; null: no file; else why the file cannot be used, and why its removal failed (null:
   * the file went).
   */
  take(): WatchedTab[] | { why: string; removal: string | null } | null;
  /** The whole list, durably; an empty list removes the file. It throws when it cannot. */
  save(tabs: readonly WatchedTab[]): void;
}

/**
 * The protocol's own fields whose strings Chrome makes (ids, sessions, kinds): outside page data the walk leaves them as
 * they are, so a value cannot break the client's protocol state.
 */
export const PROTOCOL_KEYS: ReadonlySet<string> = new Set(["id", "sessionId", "targetId", "frameId", "parentId", "loaderId", "requestId", "networkId",
  "interceptionId", "objectId", "nodeId", "backendNodeId", "parentNodeId", "executionContextId", "contextId", "uniqueContextId", "scriptId",
  "browserContextId", "openerId", "openerFrameId", "workerId", "streamId", "type", "subtype", "method"]);
/**
 * The keys whose subtree is the page's own data (a script's value, a preview of an object, its properties, the headers
 * of a request): in it no key is the protocol's, so the walk hides every string (a header `X-User-Id`, an object `{id}`).
 */
export const PAGE_DATA_KEYS: ReadonlySet<string> = new Set(["value", "preview", "properties", "headers", "args", "attributes", "entries"]);
/** A string that can be base64 data (a body, a post entry, a stream's chunk): the walk base64-decodes it and reads its bytes. */
const BASE64 = /^[A-Za-z0-9+/]{16,}={0,2}$/;

function hideString(s: string, key: string, page: boolean, watches: readonly SecretWatch[]): string {
  if (!page && PROTOCOL_KEYS.has(key)) return s;
  let out = s;
  for (const w of watches) out = w.hide(out);
  if (out === s && s.length % 4 === 0 && BASE64.test(s)) {
    let bytes: Buffer | null = Buffer.from(s, "base64"), changed = false;
    for (const w of watches) { const b: Buffer | null = w.hideBytes(bytes!); if (b) { bytes = b; changed = true; } }
    if (changed) out = bytes!.toString("base64");
  }
  return out;
}

function walk(v: unknown, key: string, page: boolean, watches: readonly SecretWatch[]): unknown {
  if (typeof v === "string") return hideString(v, key, page, watches);
  if (Array.isArray(v)) return v.map((x) => walk(x, key, page, watches));
  if (v === null || typeof v !== "object") return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = walk(x, k, page || PAGE_DATA_KEYS.has(k), watches);
  return out;
}

/**
 * A client message with each watch applied to the strings of its `params`, `result` and `error` (never a key, an id, a
 * method or a session). With no watch it is the message itself.
 */
export function hideIn<T extends object>(msg: T, watches: readonly SecretWatch[]): T {
  if (watches.length === 0) return msg;
  const m = msg as Record<string, unknown>;
  const out: Record<string, unknown> = { ...m };
  for (const k of ["params", "result", "error"]) if (Object.hasOwn(m, k)) out[k] = walk(m[k], k, false, watches);
  return out as T;
}
