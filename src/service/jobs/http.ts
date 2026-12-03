// C13, "The service's jobs path": only the carrier reaches it (part.ts, carrierRequests). The checks run in C13's order.

import type { IncomingMessage, ServerResponse } from "node:http";
import { bearerOf, rawPath, rawValues, tokenDigest } from "../mcp/admission.ts";
import type { JobEngine, Reply } from "./engine.ts";
import { strictJson } from "./json.ts";
import { badRequestText, ERRORS, JOB_ID, JOBS_REALM, KEY, LIMITS, MESSAGES, type ErrorCode } from "./vocab.ts";

export type JobsRequest = { readonly method: string; readonly target: string; readonly rawHeaders: readonly string[]; readonly body: Buffer; readonly tooLarge: boolean };
export type JobsAnswer = { readonly status: number; readonly headers: Readonly<Record<string, string>>; readonly body: Buffer };

export const isJobsPath = (target: string) => rawPath(target).startsWith("/jobs/v1/");

type Route = { readonly name: string; readonly allow: string; readonly id: string | null };
function routeOf(path: string): Route | null {
  if (path === "/jobs/v1/jobs") return { name: "/jobs/v1/jobs", allow: "POST", id: null };
  if (path === "/jobs/v1/kinds") return { name: "/jobs/v1/kinds", allow: "GET", id: null };
  let m = /^\/jobs\/v1\/jobs\/([^/]+)$/.exec(path);
  if (m) return { name: "/jobs/v1/jobs/<id>", allow: "GET, DELETE", id: m[1] };
  m = /^\/jobs\/v1\/jobs\/([^/]+)\/result$/.exec(path);
  if (m) return { name: "/jobs/v1/jobs/<id>/result", allow: "GET, DELETE", id: m[1] };
  return null;
}

const NO_BODY_404: JobsAnswer = { status: 404, headers: { "Content-Length": "0" }, body: Buffer.alloc(0) };

function json(status: number, value: unknown, extra: Record<string, string> = {}): JobsAnswer {
  const body = Buffer.from(JSON.stringify(value));
  return { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": String(body.length), ...extra }, body };
}

function errorAnswer(code: ErrorCode, message?: string, allow?: string): JobsAnswer {
  const e = ERRORS[code];
  const retry = code === "unavailable" ? LIMITS.retry_after_s.unavailable : null;
  const text = message ?? (MESSAGES.errors as Record<string, string>)[code];
  return json(e.status, { error: { code, message: text, retry_after_s: retry } }, {
    ...(retry !== null ? { "Retry-After": String(retry) } : {}),
    ...(e.status === 401 ? { "WWW-Authenticate": JOBS_REALM } : {}),
    ...(allow !== undefined ? { Allow: allow } : {}),
  });
}

function encode(r: Reply): JobsAnswer {
  switch (r.t) {
    case "json": return json(r.status, r.value, r.location !== undefined ? { Location: r.location } : {});
    case "error": return errorAnswer(r.code, r.message);
    case "none": return { status: 204, headers: { "Cache-Control": "no-store" }, body: Buffer.alloc(0) };
    case "file": return {
      status: 200, body: r.bytes,
      headers: { "Content-Type": r.contentType, "Content-Length": String(r.bytes.length), "Content-Disposition": `attachment; filename="${r.filename}"`, "X-Content-SHA256": r.sha256, "Cache-Control": "no-store" },
    };
  }
}

const JSON_TYPE = /^application\/json[ \t]*(;[ \t]*charset[ \t]*=[ \t]*(utf-8|"utf-8")[ \t]*)?$/i;

export function jobsAnswer(engine: JobEngine, r: JobsRequest): JobsAnswer {
  // 1. The switch; 2. the first jobs_kinds; 3. the feature; 4. the other snapshots and the store.
  if (!engine.flag) return NO_BODY_404;
  if (!engine.seen.kinds) return errorAnswer("unavailable");
  if (!engine.enabled) return NO_BODY_404;
  if (!engine.seen.callers || !engine.seen.gates || !engine.storeOpen) return errorAnswer("unavailable");
  // 5. The Host, no cookie and no Origin.
  const raw = r.rawHeaders;
  const host = rawValues(raw, "host");
  if (host.length !== 1 || host[0] !== "localhost" || rawValues(raw, "cookie").length || rawValues(raw, "origin").length) return errorAnswer("forbidden");
  // 6. The route and the method (a HEAD gets the 405, with no body by HTTP).
  const route = routeOf(rawPath(r.target));
  if (!route) return NO_BODY_404;
  if (!route.allow.split(", ").includes(r.method)) return errorAnswer("method_not_allowed", undefined, route.allow);
  // 7. The key, by the SHA-256 of its ASCII bytes.
  const bearer = bearerOf(raw);
  const caller = bearer !== null && KEY.test(bearer) ? engine.callerOf(tokenDigest(bearer)) : null;
  if (caller === null) return errorAnswer("unauthorized");
  // 8. The query and the body.
  if (r.target.includes("?")) return errorAnswer("bad_request", badRequestText("the request has a query string"));
  if (r.method !== "POST" && (r.body.length > 0 || r.tooLarge)) return errorAnswer("bad_request", badRequestText("this method takes no body"));
  if (r.tooLarge) return errorAnswer("too_large");
  // 9. The call.
  const id = route.id;
  const known = id !== null && JOB_ID.test(id);
  switch (route.name) {
    case "/jobs/v1/jobs": {
      const type = rawValues(raw, "content-type");
      if (type.length !== 1 || !JSON_TYPE.test(type[0])) return errorAnswer("bad_request", badRequestText("the Content-Type is not application/json"));
      const value = strictJson(r.body);
      if (value === null) return errorAnswer("bad_request", badRequestText("the body is not a JSON object"));
      return encode(engine.submit(caller, value));
    }
    case "/jobs/v1/kinds": return encode(engine.kindsOf(caller));
    case "/jobs/v1/jobs/<id>":
      if (!known) return errorAnswer("unknown_job");
      return encode(r.method === "GET" ? engine.status(caller, id) : engine.cancel(caller, id));
    default:
      if (!known) return errorAnswer("unknown_job");
      return encode(r.method === "GET" ? engine.result(caller, id) : engine.confirm(caller, id));
  }
}

/** A log line never holds the path: a part of it can hold anything that a caller sends (a link, a key). */
const routeName = (target: string) => routeOf(rawPath(target))?.name ?? "no route";

/**
 * Past `body_bytes` the service reads no more of the body and closes the connection after its answer. `asLocalhost`:
 * the fake's own rule (C13, the fake of triggered jobs), as the gateway's forward sets the Host.
 */
export function serveJobs(engine: JobEngine, req: IncomingMessage, res: ServerResponse, o: { log: (line: string) => void; asLocalhost?: boolean }): void {
  const chunks: Buffer[] = [];
  let size = 0, done = false, tooLarge = false;
  const answer = () => {
    if (done) return;
    done = true;
    let raw: readonly string[] = req.rawHeaders;
    if (o.asLocalhost) {
      const rest: string[] = [];
      for (let i = 0; i + 1 < raw.length; i += 2) if (raw[i].toLowerCase() !== "host") rest.push(raw[i], raw[i + 1]);
      raw = ["Host", "localhost", ...rest];
    }
    let a: JobsAnswer;
    try {
      a = jobsAnswer(engine, { method: req.method ?? "", target: req.url ?? "", rawHeaders: raw, body: Buffer.concat(chunks), tooLarge });
    } catch (e) {
      o.log(`jobs: a ${req.method} of ${routeName(req.url ?? "")} failed (${(e as Error).name})`);
      a = errorAnswer("unavailable");
    }
    if (a.status >= 400) o.log(`jobs: a ${req.method} of ${routeName(req.url ?? "")} got ${a.status}`);
    if (res.headersSent || res.destroyed) return;
    res.writeHead(a.status, tooLarge ? { ...a.headers, Connection: "close" } : a.headers);
    res.end(a.body.length ? a.body : undefined);
    if (tooLarge) res.once("finish", () => req.socket.destroy());
  };
  req.on("data", (c: Buffer) => {
    if (done) return;
    size += c.length;
    if (size > LIMITS.body_bytes) { tooLarge = true; req.pause(); answer(); return; }
    chunks.push(c);
  });
  req.on("end", answer);
  req.on("error", () => {});
}
