// The pure parts of the Mac close-wait check (harness.ts): its CLI and the rule of its --state folder, the check's page
// server behind a SOCKS5 stand-in of the profile's address proxy, the line of a missing template, and each case's
// verdict and line. They run on Linux in test/close-wait-mac-harness.test.ts.

import { createServer as createHttp, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join, resolve } from "node:path";

/** The pages' host: every request of the profile's Chrome goes to the stand-in, which serves only this name. */
export const HOST = "close-wait.test";
/** A repo profile's key of the check (C12's list name of a repo). */
export const KEY = "closewait.check";
/** The use before each stop: the decision's 1 to 2 s. */
export const USE_TO_STOP_MS = 1_500;
/** The idle stop's wait ends 31 s after the use; less the 1.5 s before the stop, the stop takes about 29.5 s. */
export const WAIT_MIN_MS = 25_000;
/** An urgent stop: the close (at most 4 s), then SIGTERM (at most 5 s) and SIGKILL (2 s); a wait would add up to 31 s. */
export const URGENT_MAX_MS = 12_000;
/** A page's mark or report must come within this time. */
export const PAGE_MS = 20_000;
/** A start of the profile must be ready within this time. */
export const START_MS = 60_000;
/** The whole run's limit; past it the cleanup runs and the exit is 1. */
export const LIMIT_MS = 300_000;
/** The set-up's limit past the template's own wait (SETUP_WAIT_MS): its open (30 s), its find (15 s), a poll and its stop. */
export const SETUP_EXTRA_MS = 120_000;

export const USAGE = "usage: node test/live/close-wait-mac/harness.ts setup --state <dir> | run --state <dir>";
export const MARK = ".ab-close-wait-mac-check";
export const LOCK = ".ab-close-wait-mac-check.lock";
// As test/live/service-blanket-mac/check.ts, under the home folder.
const FORBIDDEN: readonly (readonly string[])[] = [[".local", "share", "agentwatch-browser"], [".config", "agentwatch"], ["Library", "Application Support"]];
export type Mode = "setup" | "run";

/** `argv`: without node and the script. */
export function parseCli(argv: readonly string[], home: string, cwd: string): { mode: Mode; state: string } | { refusal: string } {
  const [mode, flag, dir] = argv;
  if (argv.length !== 3 || (mode !== "setup" && mode !== "run") || flag !== "--state" || !dir) return { refusal: USAGE };
  return { mode, state: resolve(cwd, dir.replace(/^~(?=\/|$)/, home)) };
}

/** `found`: null when nothing is at `state`; `dir` is lstat's, so a link is refused. */
export function stateRefusal(state: string, home: string, found: { dir: boolean; entries: readonly string[]; mark: boolean } | null): string | null {
  // The Mac's disk ignores case.
  const s = state.toLowerCase();
  for (const f of FORBIDDEN) {
    const forbidden = join(home, ...f);
    const low = forbidden.toLowerCase();
    if (s === low || s.startsWith(`${low}/`)) return `--state may not be in ${forbidden}`;
  }
  if (found && (!found.dir || (!found.mark && found.entries.length > 0))) return "--state must be a new or empty folder, or a folder that this check used before (its mark file)";
  return null;
}

/** `command`: ps's, which joins the arguments with spaces; `arg` must be a whole argument, not the start of one. */
export function holdsArg(command: string, arg: string): boolean {
  for (let i = command.indexOf(arg); i >= 0; i = command.indexOf(arg, i + 1)) {
    const end = i + arg.length;
    if ((i === 0 || command[i - 1] === " ") && (end === command.length || command[end] === " ")) return true;
  }
  return false;
}

/** `load`: checkLoad's (blanket/template.ts). `others`: null when a preference file is unreadable. */
export function templateMissing(load: { ok: true } | { ok: false; why: string; reasons?: readonly number[] }, others: readonly string[] | null, state: string): string {
  const why = load.ok ? "none" : load.why;
  const reasons = !load.ok && load.reasons?.length ? ` (disable reasons ${load.reasons.join(", ")})` : "";
  const other = why !== "other" ? "" : others === null ? ": a preference file is unreadable" : `: other extensions ${others.join("; ") || "none listed"}`;
  return `template-missing: ${why}${reasons}${other}; run 'setup --state ${state}' with the operator at the Mac once`;
}

/** The cases in their order: the stop by idle waits; the operator's stop is urgent and does not. */
export const CASES = [
  { name: "idle", why: "idle", waits: true },
  { name: "stop", why: "stop", waits: false },
] as const;
export type Case = (typeof CASES)[number];

/** What the read page found after the next start: the cookie that the request sent, and the page's localStorage value. */
export type Report = { cookie: string | null; storage: string | null };

export type CaseResult = { c: Case; value: string; stopMs: number; waitedS: number | null; report: Report | null };

const cookieOf = (header: string | undefined, name: string): string | null => {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
};

const CASE_RE = /^[a-z]{1,10}$/, VALUE_RE = /^[0-9a-f]{12}$/;

/** The set page: a persistent cookie by the response, a localStorage value by its script, then its mark. */
export function setPage(c: string, value: string): string {
  return `<!doctype html><title>set</title><script>localStorage.setItem("cw_${c}", "${value}"); fetch("/done?c=${c}").then(() => { document.title = "done"; });</script>`;
}

/** The read page: its localStorage value goes back in a report; the server reads the cookie from the request itself. */
export function readPage(c: string): string {
  return `<!doctype html><title>read</title><script>fetch("/report?c=${c}", { method: "POST", body: JSON.stringify({ storage: localStorage.getItem("cw_${c}") }) }).then(() => { document.title = "done"; });</script>`;
}

/**
 * The page server, reached through `socks`, a SOCKS5 stand-in of the address proxy on 127.0.0.1 (C11: the repo profile's
 * Chrome runs with --proxy-server=socks5://127.0.0.1:<port>): no auth, CONNECT to HOST:80 only, then the stream is piped
 * to the page server's own port. Each page's mark and report is kept by its case.
 */
export function pageServer(o: { log?: (line: string) => void } = {}) {
  const done = new Set<string>();
  const reports = new Map<string, Report>();
  const cookies = new Map<string, string | null>();
  const waiters: (() => void)[] = [];
  const changed = () => { for (const w of waiters.splice(0)) w(); };
  const http = createHttp((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    const c = url.searchParams.get("c") ?? "";
    const reply = (code: number, body = "", headers: Record<string, string> = {}) => {
      res.writeHead(code, { "cache-control": "no-store", ...(body ? { "content-type": "text/html; charset=utf-8" } : {}), ...headers });
      res.end(body);
    };
    if (req.headers.host !== HOST || !CASE_RE.test(c)) return reply(404);
    if (url.pathname === "/set") {
      const v = url.searchParams.get("v") ?? "";
      if (!VALUE_RE.test(v)) return reply(400);
      return reply(200, setPage(c, v), { "set-cookie": `cw_${c}=${v}; Max-Age=86400; Path=/` });
    }
    if (url.pathname === "/done") { done.add(c); changed(); return reply(204); }
    if (url.pathname === "/read") { cookies.set(c, cookieOf(req.headers.cookie, `cw_${c}`)); return reply(200, readPage(c)); }
    if (url.pathname === "/report" && req.method === "POST") {
      let body = "";
      req.setEncoding("utf8");
      req.on("data", (d: string) => { if (body.length < 4096) body += d; });
      req.on("end", () => {
        let storage: string | null = null;
        try { const v = JSON.parse(body)?.storage; storage = typeof v === "string" ? v : null; } catch {}
        reports.set(c, { cookie: cookies.get(c) ?? null, storage });
        changed();
        reply(204);
      });
      return;
    }
    reply(404);
  });
  const sockets = new Set<Socket>();
  let server: Server | null = null, httpPort = 0;
  const track = (s: Socket) => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => s.destroy()); };
  const socks = (s: Socket) => {
    track(s);
    let buf = Buffer.alloc(0), step: "hello" | "request" = "hello";
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (step === "hello") {
        if (buf.length < 2) return;
        if (buf[0] !== 5) { s.destroy(); return; }
        if (buf.length < 2 + buf[1]) return;
        const methods = buf.subarray(2, 2 + buf[1]);
        buf = buf.subarray(2 + buf[1]);
        if (!methods.includes(0)) { s.end(Buffer.from([5, 0xff])); return; }
        s.write(Buffer.from([5, 0]));
        step = "request";
      }
      if (buf.length < 5) return;
      const atyp = buf[3];
      const hostLen = atyp === 3 ? 1 + buf[4] : atyp === 1 ? 4 : atyp === 4 ? 16 : -1;
      if (buf[0] !== 5 || hostLen < 0) { s.destroy(); return; }
      if (buf.length < 4 + hostLen + 2) return;
      const host = atyp === 3 ? buf.subarray(5, 5 + buf[4]).toString("latin1") : null;
      const port = buf.readUInt16BE(4 + hostLen);
      const rest = buf.subarray(4 + hostLen + 2);
      s.off("data", onData);
      if (buf[1] !== 1 || host !== HOST || port !== 80) {
        o.log?.(`the stand-in refused a ${buf[1] === 1 ? "CONNECT" : "request"} that is not to the check's page`);
        s.end(Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const to = connect(httpPort, "127.0.0.1");
      track(to);
      to.once("connect", () => {
        s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        if (rest.length) to.write(rest);
        s.pipe(to);
        to.pipe(s);
      });
      to.once("close", () => s.destroy());
      s.once("close", () => to.destroy());
    };
    s.on("data", onData);
  };
  const until = (f: () => boolean, ms: number) => new Promise<boolean>((resolve) => {
    if (f()) { resolve(true); return; }
    const t = setTimeout(() => { resolve(f()); }, ms);
    const check = () => { if (f()) { clearTimeout(t); resolve(true); } else waiters.push(check); };
    waiters.push(check);
  });
  return {
    /** The address proxy's seam (blanket/proxy.ts, BlanketProxy). */
    proxy: {
      start: async (): Promise<number> => {
        if (!http.listening) {
          await new Promise<void>((resolve, reject) => { http.once("error", reject); http.listen(0, "127.0.0.1", () => resolve()); });
          httpPort = (http.address() as { port: number }).port;
        }
        if (!server) {
          const srv = server = createServer(socks);
          await new Promise<void>((resolve, reject) => { srv.once("error", reject); srv.listen(0, "127.0.0.1", () => resolve()); });
        }
        return (server.address() as { port: number }).port;
      },
      stop: async (): Promise<void> => {
        const srv = server;
        server = null;
        for (const s of sockets) s.destroy();
        if (srv) await new Promise<void>((resolve) => srv.close(() => resolve()));
      },
      listening: (): boolean => server !== null && server.listening,
    },
    done: (c: string, ms = PAGE_MS) => until(() => done.has(c), ms),
    report: async (c: string, ms = PAGE_MS): Promise<Report | null> => ((await until(() => reports.has(c), ms)) ? reports.get(c)! : null),
    close: () => { for (const s of sockets) s.destroy(); http.closeAllConnections(); http.close(); server?.close(); server = null; },
  };
}

/** The seconds of the wait in the service's line (close-all.ts), or null when no line says that the stop waits. */
export function waitedOf(lines: readonly string[], key = KEY): number | null {
  for (const l of lines) {
    const m = l.match(/^profile ([^:]+): the stop waits (\d{1,2}) s before its signal, until 31 s after /);
    if (m && m[1] === key) return Number(m[2]);
  }
  return null;
}

/**
 * The template check's `other` (blanket/template.ts, checkLoad): each extension entry of the preference files that is not
 * the receiver and has none of Chrome's own locations, as `id (location N, name)`, so that a refusal names it.
 */
export function otherExtensions(files: readonly unknown[], receiver: string, own: readonly number[]): string[] {
  const out = new Map<string, { line: string; named: boolean }>();
  for (const f of files) {
    const settings = (f as { extensions?: { settings?: unknown } } | null)?.extensions?.settings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    for (const [id, e] of Object.entries(settings as Record<string, { location?: unknown; manifest?: { name?: unknown } } | null>)) {
      if (id === receiver) continue;
      const loc = e?.location;
      const known = typeof loc === "number" && Number.isSafeInteger(loc);
      if (known && own.includes(loc)) continue;
      const named = typeof e?.manifest?.name === "string";
      if (out.get(id)?.named || (out.has(id) && !named)) continue;
      out.set(id, { line: `${id} (location ${known ? loc : "none"}${named ? `, ${String(e!.manifest!.name).slice(0, 60)}` : ""})`, named });
    }
  }
  return [...out.values()].map((v) => v.line);
}

/**
 * A case's verdict. The idle stop passes when it waited (a stop of WAIT_MIN_MS or more, and the service's line) and the
 * next start read the cookie and the localStorage value back. The urgent stop passes when it did not wait (under
 * URGENT_MAX_MS, no line); its cookie is expected lost (Google Chrome 159 on macOS 27, measured), which the line says.
 */
export function verdict(r: CaseResult): { pass: boolean; line: string } {
  const s = (ms: number) => (ms / 1000).toFixed(1);
  const kept = (v: string | null) => (v === r.value ? "kept" : v === null ? "lost" : "other value");
  const cookie = r.report ? kept(r.report.cookie) : "not read", storage = r.report ? kept(r.report.storage) : "not read";
  if (r.c.waits) {
    const waited = r.stopMs >= WAIT_MIN_MS && r.waitedS !== null;
    const pass = waited && cookie === "kept" && storage === "kept";
    return { pass, line: `case ${r.c.name}: the stop took ${s(r.stopMs)} s (${r.waitedS === null ? "the service logged no wait" : `the service waited ${r.waitedS} s`}); cookie ${cookie}; localStorage ${storage}: ${pass ? "PASS" : "FAIL"}` };
  }
  const pass = r.stopMs < URGENT_MAX_MS && r.waitedS === null;
  const note = cookie === "lost" ? "lost, as expected with no wait" : cookie === "kept" ? "kept (Chrome wrote it within the stop; the control shows no loss this time)" : cookie;
  return { pass, line: `case ${r.c.name} (urgent): the stop took ${s(r.stopMs)} s (${r.waitedS === null ? "no wait" : `it waited ${r.waitedS} s`}); cookie ${note}; localStorage ${storage}: ${pass ? "PASS" : "FAIL"}` };
}
