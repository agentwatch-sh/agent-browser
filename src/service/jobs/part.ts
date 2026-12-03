// C13, "The additions to C12": the ops, the event and the hello's feature come only with `--triggered-jobs`. Without the
// flag a store folder that exists still gets the start rule and the purge (C13, the job store and the purge).

import type { IncomingMessage, ServerResponse } from "node:http";
import { JOBS_OPS, type Answer, type Req } from "../control.ts";
import type { ServicePart } from "../part.ts";
import { JobEngine, type EngineOptions } from "./engine.ts";
import { isJobsPath, serveJobs } from "./http.ts";
import { NOT_FOUND } from "../../relay/endpoint.ts";
import { JobStore, type TimeMachine } from "./store.ts";

export const TRIGGERED_JOBS_FEATURE = "triggered_jobs";

export class JobsPart implements ServicePart {
  readonly engine: JobEngine;
  readonly ops: Readonly<Record<string, (req: Req) => Answer>>;
  private readonly log: (line: string) => void;

  constructor(engine: JobEngine, log: (line: string) => void) {
    this.engine = engine;
    this.log = log;
    this.ops = engine.flag ? Object.fromEntries(Object.keys(JOBS_OPS).map((op) => [op, (req: Req) => engine.op(req)])) : {};
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.engine.attach(emit); }
  onConfig(keys: Record<string, unknown>): void { if (this.engine.flag) this.engine.onConfig(keys); }
  features(): readonly string[] { return this.engine.flag ? [TRIGGERED_JOBS_FEATURE] : []; }
  stop(): void { this.engine.stop(); }

  request(req: IncomingMessage, res: ServerResponse): void { serveJobs(this.engine, req, res, { log: this.log }); }
}

/** Null with no flag and no store folder: then nothing makes the folder. */
export async function openJobsPart(o: { stateFolder: string; flag: boolean; timeMachine: TimeMachine | null; log: (line: string) => void } & Omit<EngineOptions, "store" | "flag" | "log">): Promise<JobsPart | null> {
  const { stateFolder, timeMachine, ...rest } = o;
  const store = await JobStore.open({ stateFolder, create: o.flag, timeMachine, log: o.log });
  if (store === null) return null;
  const engine = new JobEngine({ ...rest, store });
  engine.begin();
  return new JobsPart(engine, o.log);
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
