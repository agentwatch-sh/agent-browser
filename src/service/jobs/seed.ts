// C13, "The fake of triggered jobs": FAKE_JOBS_STATE is the `state` of test/vectors/jobs.json (a test keeps them equal).
// A seeded `running` job has no run in this process: it stays `running` until the engine stops.

import { createHmac } from "node:crypto";
import type { JobEngine } from "./engine.ts";
import { canonicalJson } from "./json.ts";
import { SAMPLE_PDF } from "./kinds.ts";
import type { Approvals, JobRecord } from "./store.ts";
import { OPEN, secondsOf, type JobState, type ResultState } from "./vocab.ts";

export type SeedJob = {
  caller_id: string;
  /** Null: no step repeats the submit. */
  params: Record<string, unknown> | null;
  job: {
    job_id: string; kind: string; client_ref: string; state: JobState; code: string | null;
    created_at: string; expires_at: string; started_at: string | null; ended_at: string | null; purge_at: string | null;
    result: { state: ResultState; bytes: number; sha256: string; [k: string]: unknown } | null;
    [k: string]: unknown;
  };
};
export type SeedState = {
  now: string;
  enabled: boolean;
  hold: boolean;
  callers: { caller_id: string; fingerprint: string; job_kinds: string[]; [k: string]: unknown }[];
  kinds: { job_kind: string; on: boolean; paused: { code: string; at: string } | null }[];
  gates: { quiet_until: string | null; battery: boolean; at: string };
  jobs: SeedJob[];
  newJobIds: string[];
};

/** A ready result's file is the sample PDF. `snapshots: false`: no snapshot of the daemon since the start. */
export function seedJobs(engine: JobEngine, s: SeedState, o: { snapshots?: boolean; starting?: string | null; opening?: string | null; windowWait?: string | null; browserOff?: boolean; controlOff?: boolean } = {}): void {
  const store = engine.storeForSeed;
  if (!store) throw new Error("the job store is closed");
  const pauses: Approvals["pauses"] = {};
  for (const k of s.kinds) if (k.paused) pauses[k.job_kind] = { code: k.paused.code, at: k.paused.at };
  store.setApprovals({
    v: 1, enabled: s.enabled, hold: s.hold, pauses,
    kinds: s.kinds.map((k) => ({ job_kind: k.job_kind, on: k.on })),
    callers: s.callers.map((c) => ({ caller_id: c.caller_id, fingerprint: c.fingerprint, job_kinds: [...c.job_kinds] })),
  });
  for (const { caller_id, params, job } of s.jobs) {
    const rec: JobRecord = {
      v: 1, job_id: job.job_id, kind: job.kind, caller_id, client_ref: job.client_ref, state: job.state, code: job.code,
      created_at: job.created_at, expires_at: job.expires_at, started_at: job.started_at, ended_at: job.ended_at, purge_at: job.purge_at,
      result: job.result === null ? null : { state: job.result.state, bytes: job.result.bytes, sha256: job.result.sha256 },
      params: params !== null && OPEN.has(job.state) ? structuredClone(params) : null,
      digest: params === null ? null : createHmac("sha256", store.key).update(canonicalJson(params)).digest("hex"),
    };
    if (rec.result?.state === "ready") store.putFile(rec.job_id, SAMPLE_PDF);
    store.put(rec);
  }
  engine.seedState({
    gates: { quiet_until: s.gates.quiet_until === null ? null : secondsOf(s.gates.quiet_until), battery: s.gates.battery, at: secondsOf(s.gates.at)! },
    seen: o.snapshots !== false, ...(o.starting !== undefined ? { starting: o.starting } : {}), ...(o.opening !== undefined ? { opening: o.opening } : {}),
    ...(o.windowWait !== undefined ? { windowWait: o.windowWait } : {}), ...(o.browserOff !== undefined ? { browserOff: o.browserOff } : {}),
    ...(o.controlOff !== undefined ? { controlOff: o.controlOff } : {}),
  });
}

export const FAKE_JOBS_STATE: SeedState = {
  now: "2026-12-03T14:05:00Z",
  enabled: true,
  hold: false,
  callers: [
    {"name":"caller-production","caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","fingerprint":"a66fd7774c0cb9c984949f0c18e8d8368a5962fd8dc05ce215323e6daa4c1121","job_kinds":["linkedin.profile-pdf"]},
    {"name":"caller-staging","caller_id":"jc_orsxg5bamnqwy3dfoiqhg5dbm4","fingerprint":"3bc90cbbe3a68cc5810df1072a9c6026ca82295e73d731d57f13a33cadec12bc","job_kinds":["linkedin.profile-pdf","test.sample-pdf"]},
  ],
  kinds: [
    {"job_kind":"linkedin.profile-pdf","on":true,"paused":null},
    {"job_kind":"test.sample-pdf","on":true,"paused":{"code":"captcha","at":"2026-12-03T13:40:06Z"}},
  ],
  gates: {"quiet_until":null,"battery":false,"at":"2026-12-03T14:04:30Z"},
  jobs: [
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":{"url":"https://www.linkedin.com/in/example-person-1a2b3c"},"job":{"job_id":"tj_orsxg5baoawwi33omuxc4lrofy","kind":"linkedin.profile-pdf","client_ref":"read-000123","state":"done","wait_reason":null,"code":null,"message":null,"created_at":"2026-12-03T14:00:02Z","not_before":null,"expires_at":"2026-12-05T14:00:02Z","started_at":"2026-12-03T14:01:10Z","ended_at":"2026-12-03T14:01:19Z","purge_at":"2027-01-02T14:01:19Z","result":{"state":"ready","content_type":"application/pdf","filename":"Profile.pdf","bytes":355,"sha256":"eb37b2b2889337228eb8bd5fd4622c6e98224573d76a18b89294350a8ec9a00c"},"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":{"url":"https://www.linkedin.com/in/example-person-2b3c4d"},"job":{"job_id":"tj_orsxg5baoawxe5lofyxc4lrofy","kind":"linkedin.profile-pdf","client_ref":"read-000124","state":"running","wait_reason":null,"code":null,"message":null,"created_at":"2026-12-03T14:04:40Z","not_before":null,"expires_at":"2026-12-05T14:04:40Z","started_at":"2026-12-03T14:04:50Z","ended_at":null,"purge_at":null,"result":null,"poll_after_s":10}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":{"url":"https://www.linkedin.com/in/example-person-3c4d5e"},"job":{"job_id":"tj_orsxg5baoawxc5lfovswilrofy","kind":"linkedin.profile-pdf","client_ref":"read-000125","state":"queued","wait_reason":"one_at_a_time","code":null,"message":null,"created_at":"2026-12-03T14:04:55Z","not_before":null,"expires_at":"2026-12-05T14:04:55Z","started_at":null,"ended_at":null,"purge_at":null,"result":null,"poll_after_s":60}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":null,"job":{"job_id":"tj_orsxg5baoawwcy3lfyxc4lrofy","kind":"linkedin.profile-pdf","client_ref":"read-000101","state":"done","wait_reason":null,"code":null,"message":null,"created_at":"2026-12-02T09:10:00Z","not_before":null,"expires_at":"2026-12-04T09:10:00Z","started_at":"2026-12-02T09:11:05Z","ended_at":"2026-12-02T09:11:14Z","purge_at":"2027-01-01T09:11:14Z","result":{"state":"acknowledged","content_type":"application/pdf","filename":"Profile.pdf","bytes":355,"sha256":"eb37b2b2889337228eb8bd5fd4622c6e98224573d76a18b89294350a8ec9a00c"},"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":null,"job":{"job_id":"tj_orsxg5baoawwmyljnrswilrofy","kind":"linkedin.profile-pdf","client_ref":"read-000110","state":"failed","wait_reason":null,"code":"not_found","message":"The site showed that the page does not exist.","created_at":"2026-12-02T15:00:00Z","not_before":null,"expires_at":"2026-12-04T15:00:00Z","started_at":"2026-12-02T15:01:00Z","ended_at":"2026-12-02T15:01:06Z","purge_at":"2027-01-01T15:01:06Z","result":null,"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":null,"job":{"job_id":"tj_orsxg5baoawwgylomnswylrofy","kind":"linkedin.profile-pdf","client_ref":"read-000111","state":"cancelled","wait_reason":null,"code":"cancelled_by_caller","message":"The caller cancelled the job before its start.","created_at":"2026-12-02T16:00:00Z","not_before":null,"expires_at":"2026-12-04T16:00:00Z","started_at":null,"ended_at":"2026-12-02T16:00:20Z","purge_at":"2027-01-01T16:00:20Z","result":null,"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":null,"job":{"job_id":"tj_orsxg5baoawwk6dqnfzgkzbofy","kind":"linkedin.profile-pdf","client_ref":"read-000112","state":"expired","wait_reason":null,"code":"expired","message":"The job did not start before its expires_at.","created_at":"2026-11-30T08:00:00Z","not_before":null,"expires_at":"2026-11-30T08:01:00Z","started_at":null,"ended_at":"2026-11-30T08:01:00Z","purge_at":"2026-12-30T08:01:00Z","result":null,"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqha4tpmq","params":null,"job":{"job_id":"tj_orsxg5baoawwizlmmv2gkzbofy","kind":"linkedin.profile-pdf","client_ref":"read-000113","state":"done","wait_reason":null,"code":null,"message":null,"created_at":"2026-12-01T10:00:00Z","not_before":null,"expires_at":"2026-12-03T10:00:00Z","started_at":"2026-12-01T10:01:00Z","ended_at":"2026-12-01T10:01:08Z","purge_at":"2026-12-31T10:01:08Z","result":{"state":"deleted","content_type":"application/pdf","filename":"Profile.pdf","bytes":355,"sha256":"eb37b2b2889337228eb8bd5fd4622c6e98224573d76a18b89294350a8ec9a00c"},"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqhg5dbm4","params":{"url":"https://www.linkedin.com/in/example-person-7a8b9c","fail_with":"captcha"},"job":{"job_id":"tj_orsxg5baomwwmyljnrswilrofy","kind":"test.sample-pdf","client_ref":"staging-0001","state":"failed","wait_reason":null,"code":"captcha","message":"The site showed a CAPTCHA, so the kind is paused until the operator resumes it.","created_at":"2026-12-03T13:39:58Z","not_before":null,"expires_at":"2026-12-05T13:39:58Z","started_at":"2026-12-03T13:40:01Z","ended_at":"2026-12-03T13:40:06Z","purge_at":"2027-01-02T13:40:06Z","result":null,"poll_after_s":null}},
    {"caller_id":"jc_orsxg5bamnqwy3dfoiqhg5dbm4","params":{"url":"https://www.linkedin.com/in/example-person-7a8b9c"},"job":{"job_id":"tj_orsxg5baomwxc5lfovswilrofy","kind":"test.sample-pdf","client_ref":"staging-0002","state":"queued","wait_reason":"kind_paused","code":null,"message":null,"created_at":"2026-12-03T13:45:00Z","not_before":null,"expires_at":"2026-12-05T13:45:00Z","started_at":null,"ended_at":null,"purge_at":null,"result":null,"poll_after_s":60}},
  ],
  newJobIds: ["tj_orsxg5baoaww4zlxfyxc4lrofy","tj_orsxg5baomww4zlxfyxc4lrofy"],
};
