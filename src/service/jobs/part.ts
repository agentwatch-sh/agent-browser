// C13, "The additions to C12": the ops, the event and the hello's feature come only with `--triggered-jobs`. Without the
// flag a store folder that exists still gets the start rule and the purge (C13, the job store and the purge).

import type { IncomingMessage, ServerResponse } from "node:http";
import { JOBS_OPS, type Answer, type Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import { JobEngine, STORE_CLOSED, type EngineOptions } from "./engine.ts";
import { isJobsPath, serveJobs } from "./http.ts";
import { NOT_FOUND } from "../../relay/endpoint.ts";
import { JobStore, type TimeMachine } from "./store.ts";
import { LIMITS, MESSAGES } from "./vocab.ts";

export const TRIGGERED_JOBS_FEATURE = "triggered_jobs";

export type JobsPartOptions = { stateFolder: string; flag: boolean; timeMachine: TimeMachine | null; log: (line: string) => void } & Omit<EngineOptions, "store" | "flag" | "log">;

export class JobsPart implements ServicePart {
  readonly flag: boolean;
  /** Null until start(), and after it with no flag and no store folder. */
  engine: JobEngine | null = null;
  readonly ops: Readonly<Record<string, (req: Req) => Answer | Promise<Answer>>>;
  private readonly o: JobsPartOptions | null;
  private readonly log: (line: string) => void;
  private emit: (ev: Record<string, unknown>) => void = () => {};
  private config: Record<string, unknown> | null = null;
  private stopped = false;
  private done!: (e: JobEngine | null) => void;
  private readonly started = new Promise<JobEngine | null>((r) => { this.done = r; });

  /** `engine`: a part around an engine that is open already (the fake, tests). */
  constructor(o: JobsPartOptions | { engine: JobEngine; log: (line: string) => void }) {
    this.log = o.log;
    if ("engine" in o) {
      this.o = null;
      this.flag = o.engine.flag;
      this.engine = o.engine;
      this.done(o.engine);
    } else {
      this.o = o;
      this.flag = o.flag;
    }
    const wait = (req: Req) => this.started.then((e) => (e ? e.op(req) : { error: STORE_CLOSED }));
    this.ops = this.flag ? Object.fromEntries(Object.keys(JOBS_OPS).map((op) => [op, (req: Req) => (this.engine ? this.engine.op(req) : wait(req))])) : {};
  }

  /**
   * The store's open, its start rule and its purge write to the store: the service calls this only after its owner
   * check, so a start that does not own the unit never ends the live service's jobs. Ops wait for it.
   */
  async start(): Promise<void> {
    if (!this.o || this.engine || this.stopped) return;
    const { stateFolder, timeMachine, ...rest } = this.o;
    const store = await JobStore.open({ stateFolder, create: this.flag, timeMachine, log: this.log });
    if (store === null || this.stopped) { this.done(null); return; }
    const engine = new JobEngine({ ...rest, store });
    engine.attach(this.emit);
    if (this.config) engine.onConfig(this.config);
    engine.begin();
    this.engine = engine;
    this.done(engine);
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emit = emit; this.engine?.attach(emit); }
  onConfig(keys: Record<string, unknown>): void {
    if (!this.flag) return;
    this.config = keys;
    this.engine?.onConfig(keys);
  }
  features(): readonly string[] { return this.flag ? [TRIGGERED_JOBS_FEATURE] : []; }
  /** C13's `jobs_waiting` again at each connect of the daemon while a reason holds. */
  onHello(send: (ev: Record<string, unknown>) => void): void { if (this.flag) this.engine?.onHello(send); }
  stop(): void { this.stopped = true; this.engine?.stop(); this.done(null); }

  request(req: IncomingMessage, res: ServerResponse): void {
    if (this.engine) { serveJobs(this.engine, req, res, { log: this.log }); return; }
    req.resume();
    if (!this.flag) { res.writeHead(404, { "Content-Length": "0" }).end(); return; }
    const body = Buffer.from(JSON.stringify({ error: { code: "unavailable", message: MESSAGES.errors.unavailable, retry_after_s: LIMITS.retry_after_s.unavailable } }));
    res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Length": String(body.length), "Retry-After": String(LIMITS.retry_after_s.unavailable) }).end(body);
  }
}

/** Null with no flag and no store folder: then nothing makes the folder. */
export async function openJobsPart(o: JobsPartOptions): Promise<JobsPart | null> {
  const part = new JobsPart(o);
  await part.start();
  return part.engine ? part : null;
}

/** C13, check 1: the carrier's /jobs/v1/ gets the 404 with no body without the flag, never the remote MCP path's 404. */
export function carrierRequests(jobs: JobsPart | null, remote: { remoteRequest(req: IncomingMessage, res: ServerResponse): void } | null): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    if (isJobsPath(req.url ?? "")) {
      if (jobs) { jobs.request(req, res); return; }
      req.resume();
      res.writeHead(404, { "Content-Length": "0" }).end();
      return;
    }
    if (remote) { remote.remoteRequest(req, res); return; }
    req.resume();
    res.writeHead(404, { "Content-Type": "text/plain" }).end(NOT_FOUND);
  };
}
