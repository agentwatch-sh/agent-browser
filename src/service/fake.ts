// The fake service, `agent-browser service --fake` (contract C12, "The fake service"; the daemon lead's C10; board
// ab-v16.94.2): the control door with the scripted state of the vectors (the `state` of test/vectors/control.json,
// which FAKE_STATE equals: a test checks it) and no Chrome, for agentwatch's hermetic tests. It has every op of C12,
// and it gives each request vector its answer when the vectors run in their order on one connection.
//
// It admits each connection that reaches its socket (mode 0600 in a folder of mode 0700): it holds no list, no
// sign-in, no Chrome and no data of the user. It refuses the default path of control.sock, so it never takes the place
// of the service. Each line on its standard input that is an event of C12's table, with exactly its fields, goes to
// each connection past the hellos.
//
// Its stored sign-ins (the feature sign_ins; C12, "The stored sign-ins" and the fake's part; board ab-v16.97.1): it opens
// no seal, makes no key and seals nothing. It answers the vectors' fake values, and it follows each rule that needs no
// key: the rules of `record`, the order of the checks, the snapshot, the state, the form and the `rid` of a pane's seal,
// the key's form and its KDF bounds, the names and ids, the fields that the service seals, the generation, the removed
// ids and "Start again". The vectors' scripted seal texts stand for a wrong passphrase, a short one and a stale seal.
// With `unprotected` (`--unprotected`), it answers as a process where that protection does not hold (review-112 B5).
// The connection tokens (C12; stage 1d, board ab-v16.94.5; the token design, board ab-v16.94.10): the fake's hello has the feature mcp_token, it takes
// each session's mcp_token by the door's field rules, keeps it in memory only, and its status says whether each session
// has a fingerprint (never the fingerprint). It serves no MCP.
// The remote items (C12; stage 5 T4, board ab-v16.94.7.5): its hello has the feature remote_scopes, it keeps the remote
// items of each set_sessions (in memory only), and its status gives them in `remote`, as the service's does with that
// feature. It serves no remote MCP path.
// The start and the stop by use (C12; board ab-v16.94.11): its config takes idle_stop_minutes by the service's rule and
// its status gives it; it runs no start and no stop by use (no agent door listens): a test sends `stopped` with the reason
// `idle` on its standard input, which sets its state to off and its last_stop.
// C12's `receiver_off` (board ab-v16.119): it reads no agent profile, so its status gives `receiver_off` null, also after
// a `receiver_off` event on its standard input (which goes to each connection, as each event of C12's table).
// C12's `cookie_loss` (board ab-dbm): it reads no agent profile and imports nothing, so its status gives `cookie_loss` [].
// C12's `hold_off_until`: it runs no fail-closed watch, so its status gives `hold_off_until` null, also in each row.
// The repo profiles (C12, the repo profiles; the fake's part): its hello has the feature repo_profiles. With a cap in its
// config, its status gives the vectors' two made-up profiles (repoProfiles.fake), a row for each profile that a `ready` on
// its standard input started (with its entry of seed_hosts), and a row for each other profile of its sessions; its
// send_profiles answers by the grants of the records that it took as opened; its import answers per profile with all the
// payload's cookies, and its stop stops the ready profiles. While its config has the key max_profiles its seals follow
// the grant, and with a cap its field fix and its agent's seal read the grant and the list "*". Its shared_profile_remove
// removes nothing: it answers {} with a cap or while its state is off, else the refusal of a Chrome that runs.
// The travel (C12, "The fake service"; only with `--travel`): its hello has the feature travel, and its five ops, both roles and
// the test clock are the real part, roles, flow, seal and bundle of src/service/travel/ on a fixed bundle (travel/fake.ts).
// Two ops that only this fake has: fake_clock (the test clock) and fake_call (a call of a remote scope at the serving role).
// The programs (C12, the fake's part of the programs): its hello has the feature programs; it checks the items on its own
// box's kind and keeps them in memory only, runs no check of a connection, and removes no folder.
// Triggered jobs (C13, "The fake of triggered jobs"): only with `--triggered-jobs`. It is the real job engine with the
// vectors' state on their fixed clock, in a temp folder of its own, and its jobs path listens on its agent door.

import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createInterface } from "node:readline";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { covers, SCOPE } from "../relay/scopes.ts";
import { publicHost } from "../host-class.ts";
import { coveredBy, coversOrigins, EntryError, hostOrNull, listNameFor, normalizeHost, normalizeRepo, NO_REPO } from "./lists/hosts.ts";
import { refusedRule } from "./admission.ts";
import { capAfter, grantKey, seedHostsAfter } from "./profiles/config.ts";
import { agentDoorUrl } from "./agent-door.ts";
import { ControlDoor, ERR, eventFits, FAKE_OPS, jobsEventFits, OPS, PROFILE_OPS, PROGRAM_OPS, serviceHello, TRAVEL_FEATURE, type Answer, type By, type DaemonPeer, type Handler, type Req } from "./control.ts";
import { FakeTravel } from "./travel/fake.ts";
import { packageInfo } from "./service.ts";
import { leaseError } from "./lease.ts";
import { createHash } from "node:crypto";
import { atFits, fixFields, fixNeedsOperator, recordFields, usernameBreaks, type SignInSession } from "./signins/store.ts";
import { x25519Takes, type RecordFields as SealedFields } from "./signins/seal.ts";
import { IDLE_STOP_DEFAULT_MINUTES, idleStopMinutes, STATE_TEXTS } from "./unit/part.ts";
import { socketAlive } from "../cdp.ts";
import { JobEngine, newJobId } from "./jobs/engine.ts";
import { isJobsPath, serveJobs } from "./jobs/http.ts";
import { JobsPart, TRIGGERED_JOBS_FEATURE } from "./jobs/part.ts";
import { heldAnswer, STARTS_HELD_FEATURE, startsHeldAfter, type StartsHeld } from "./starts-held.ts";
import { FAKE_JOBS_STATE, seedJobs } from "./jobs/seed.ts";
import { INCOGNITO_STEPS, JOB_WINDOW_TEXTS, type WaitingReason } from "./jobs/vocab.ts";
import { JobStore } from "./jobs/store.ts";
import { programKind, programsBreak, PROGRAMS_FEATURE, REMOVE_STILL_LISTED, type ProgramItem, type ProgramKind, type ProgramRow } from "./programs/item.ts";

/** A prompt's recipient: a session that a block stopped, with the lifetime id of that run (null: the session had none). */
type Recipient = { session: string; lifetime_id: string | null };
type Prompt = { id: string; host: string; list: string; repo: string | null; scopes: string[]; from: string | null; warnings: string[]; recipients: Recipient[] };
type List = { name: string; repo: string | null; allow: string[]; error: string };

/** The vectors' state (test/vectors/control.json, `state`): the fake's state at its start. */
export const FAKE_STATE = {
  prompts: [
    { id: "p1", host: "login.example", list: "owner-repo", repo: "owner/repo", scopes: ["web-1"], from: "app.example", warnings: [], recipients: [{ session: "web-1", lifetime_id: "lt-1a2b" }] },
    { id: "p2", host: "cdn.example", list: "owner-repo", repo: "owner/repo", scopes: ["web-1", "web-2"], from: null, warnings: [], recipients: [{ session: "web-1", lifetime_id: "lt-1a2b" }, { session: "web-2", lifetime_id: null }] },
  ] as Prompt[],
  lists: [{ name: "owner-repo", repo: "owner/repo", allow: ["a.example", "old.example"], error: "" }] as List[],
  old_allow: [] as string[],
  state: "ready",
  texts: {
    ready: { agent_text: "The agent browser is ready.", operator_text: "The agent browser is ready." },
    off: { agent_text: "The agent browser is not running; it gets ready when an agent uses it.", operator_text: "The agent browser is not running. It starts at the next use by an agent." },
  },
  chrome: { kind: "google-chrome", version: "157.0.7000.1-1", pid: 4242 },
  extension_version: "0.3.29",
  update: "current",
  endpoint: { form: "pidfd" },
  mcp: { state: "none", address: null, sessions: {} },
  agent_door: "/run/user/1000/agent-browser/cdp.sock",
  sender: {
    id: "bpfkgknpndlpkcffmaaelkfcbpackiip", version: "0.2.3",
    package: { name: "agentwatch-sender-0.2.3.zip", sha256: "8739c76e681f900923b900c9df0ef75cf421d39cabb54650c4b9ad19b6a76d85", base64: "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==" },
  },
  /**
   * The stored sign-ins' fake values: the pane key's public half (the vectors' test pane key), the key.json of a set-up and
   * of a rekey, the sealed part of each seal, and the seal texts that the fake takes as a wrong passphrase, as a new
   * passphrase of fewer than 16 characters (short_passphrase in a set-up; short_rekey in a rekey, with an old one that does
   * not open the store), and as a seal more than 120 s old. The username fix's stand-ins (C12, the fake): the seal texts
   * of the four rules of a new username, the `expires` and the sealed part of the fake's fixes, and the shown seal.
   */
  sign_ins: {"pane_key":"NVNMwi+i+u1CSlQGjVuVoit8Dj2cx5Cu70dE21bRi18=","key":{"v":1,"public":"zsDsPOTLhtSCCNLmY1PEbVxm_rj8wh-mhuQp5BQ-aWs","kdf":{"name":"scrypt","n":131072,"r":8,"p":1,"salt":"XtlD_scc1BSqO7QI6IJgPg"},"wrapped":{"iv":"B4obup7UgkQF8GYX","ct":"ulzZP3n9NFs_aeFAro4mshfMWABrf5Njd1KtGvO6aeh2JS7OTQD6gk5bYGds0ny6","tag":"jk4pUJmfRHDzXStJGojQwA"}},"rekeyed":{"v":1,"public":"zsDsPOTLhtSCCNLmY1PEbVxm_rj8wh-mhuQp5BQ-aWs","kdf":{"name":"scrypt","n":131072,"r":8,"p":1,"salt":"0_XWx6Xj1oofUDswBrKe5g"},"wrapped":{"iv":"a3IUxpg3ws4tUVUs","ct":"2LYZeNUlZUWi5MsrEsMC7KQr63QKCQtq82XLbYT4EESSr3CwcY7YoLyDHafmH3GU","tag":"hNF_MZqahErAHIr8y361MQ"}},"sealed":{"epk":"ZMBmwnJDjDnRw2eALakV-4ADm5h01d-8QojuKofB3Xk","iv":"Thcyq0pYkHTUDuOs","ct":"eAHvzGeS2_22yzFzA0PmMpcQlsq9IU1E6CSLPk3Qe6UUz9EpEOpfjKrmzIVENjj5-j17MODlH2qJjldhKDVc3OvIzSf8l99iSPZgUumLEMJcpZXqnoNTwQu3kr55fim3","tag":"JMg6-BFlhxw7HHdyxOgcnQ"},"wrong_passphrase":"aw1:C6g5hjOFwp1bbijVem9lEHB1LoLEb1Pu0Z2bqVZWBHI98p2UrXBQ_52rnFG0Gv1iTnczikWDP97nVFtMbJOXhmm5BdXVqRw_16s1-4ti6r5TVD9NS3McB0Z0vBUigyDqJbUsVqB-9VCiJM4eKon_8achAwTAS_m5A-g8BDcYGSA4w441aIQ3M9hJo9Loyhl_tAEFSoQ1QyBEmT6Lfl3gM0UtJMndFW5tJv8PMKEv1u9_d26beGQippwKn6KRTjOac_UrDjWdHOwtboB7FpKFIpqsuvnDk-2pEvWdLlP0PKWCtzUEqhPqSDHjdAieGyj290vISoSDrmxlAosKoVE-zG05F5JVgw8aHnLW6UdB_6a5E4J0acu58u1reALwM7imYcMV0684QGQVGtmFYITjj8brAeJuOCBaweDm6ydlqxBN_zMFVVn-Ic-tq0JNC-ju","short_passphrase":"aw1:UergxM4WIU2ShOnAxGRQUgBEkY4VOaAR-9tQS5cBxgh7shVHu8xjA4tZa7ZyrCgMjZM4Rv0LXpPgc6_YSw2fkid6K1orrAQRpxZKUtTqFU7j8zd7haGhrH1XmiPCTMepeyTKwaGfcpUVARt-8DkSpAAkh9bB-svX3B9Jsbp7FTUaRmG6nnD-Itz9e2_N4hTc6WRMZq23DbTvBVT1jpgq7rqwJj0dObIybsDj60qswLho41Nn3IGwRbfNedlxA-_a-P1S5ya80dkrc3ecWAVUytm-6PC5CPv5okggBXb5k3wg9z0GKbMd6YJSYRBHQmUd3rCtgT9hwBBCv_rE_zs2VKOQYostkU5Zv8aFu-zwW7YGb-GBMRHcyLz0OGalch74OEbS6o1BEbS3Dgv_4r3-0G-M2ZB0ZxBPjOl6wHTeG3OEWl89XcO7tr38d0n2mv58","stale_seal":"aw1:otQWW7UPImaX-FTkb5UmppB5TsPEPVScgTRtL_VtqiZmOZ0wu1gwNVPfQvN00g81UeP--2TSbwTwXoui18L96z3cLpizPcL_9dEfl2gcxupn0rZjjGaDN2z76q3N2oURPy_9el4x7iPY4NkZDgyuOepHS7SaRLNGV0TqH0kkbSSLKacdVm7c5WFljc-vGXer2hdU0GHHhN6Z99LxuuNCMZNMp5vVgbyAXlh88jY-CZmpfoOgRk_jDBQgwPbAyTyLUHf1Vkb6KjZqauYxH1_h4lQi6VEQ0pcTnrQeFRcFElbdTFaez1Gq3kDjYLF499GQ6Fez--fnt9UwC_82BsRYC_8h72Fgnfn_N6EuhCKlupaHHRl7lujtakxM9YMfmNKVu0IvvZsXuUg3SMjee74B0ZSRLePsqJsBtXxpSxu2XOJZPNpjh31mNtiNG9wDMypf","short_rekey":"aw1:duL1W8qVl5Boe0jgmWN6d-mrDhzGhXPTLZUWTfyvTV-mc6dUM8F3CkmxCXQmTKjrxa-g5wHIvCCeCofN-YtGnUWqQGDZdtNG1yTRkzq_C5OvD99vWiOY6-l66W3wMct3BRuPq8CBiI0G2ucsrYOMn8-P0_1Hqx1WJfOmZv4IoBE6j74I_y0SgmwAcnpQZX0kPKldZeWesjjZQnO3BREYs5EemwRcEmGsrMBnJERM4r0K-hj0QVn3JSe_NpAZDjerDB4j_hhPbVdjwWanxnIcM-IMarNFpWC41_cgQb39dcChxEvjua5NJA35M8bMSm_KqZaSebwpTklPTT1JqyiAXgKWuK2iNFFjx7VSv0-3cs-3sgyw9DYkGrYO2LO29hFMs6vUqpsJGHkx9l8KdYFjXq5R8mliq4AXzdJQnq0yLQpiEwIe6nMPBqdTq0wSh5y8","empty_username":"aw1:XGMN64Lx7TQ4xdr-g6x-JjlWh2JxrvznNCv4nEEr_ibfDAli_EPFmixNMIr81Pbsa48B-OWvEE3UsrRA360qA4sM_wCiDrhwCAzQ27gVdhlhfdNCusNykYFkNgAj9im7H7R8zNe0jNscw-2JGkzqpamOHAJnEcj7jfs2MW_d0FUO250Yn7y5aDhSJeM9R-7s8FMtUEAzArcabt3ISLsVbrAy0yaXXprcTY6h-to94TSk-VEOsb7xPjqY39paY4nHdmSQgREgGBl9ggFxKm_tFym9nbf7VFiTns3scMnxqu9BxhLhrqHIJxYYLxzRsSKcL795aAEyfYW3Yf7_qQR9sC_Z9disPrkD_ZobQrKFrJySNmpTeqscXiOkGmIctHNDTzacUXlRcPXJps_XglpYa6e3q4mVDJVHYMSuJp0ufiw8jUqtwsc7JDSotgWAcoXk","long_username":"aw1:UDlJhWLJPthw4UQsmgSlRnZ4lTBtLYwfuwW7Mm5BJX7fJLR9lO-s_nW2x1IXZpBOFrrev-qNiKZjGvVR0E8oJJsJbLFLQL63UBSqU3p52W9Hv4HQDQs-KMrn828SDn5ozUqTgmxupzmHFMQEdwUEz9dUkrFjqoyMLBPbMLqKjcZ45dHj_KIjNLoh_hZq2ElwslzVSv4iyQjX5WY_QbDI2T4vHMwRixcXM2m3BJGmD6lsSZNCXSHnNlnU2nDtGYrrS1LMf4xey0nEwKfMU_BH5omwro7hIgTinDwE3l31z1qM6dRgjKNzWaiKnx0ElVrrpI_Qbtdyxjusfju78hUlJqUMwnDr6ndN8l2kaenoWdQqIteZ3Y0WWokVIW65yxz1zcUOOEn2XrkNZkA6rlAjN3pAneEmeR5lE13SsmHcStlYf2Z3Oy1kSqJHccLOW5R_jc0r7HPAzihoadYcpWM8Faag6HaScl1oluq6ed3vt3_-gMR7RIRAQGceQgC4PRYVs3Wyo4Ba68kngstb4SFlMJAUkNCbkDC65OkFr6CHCk1u3bJrVpjL-xKCI0-MZHWq7kbXHX0UU5jWCdwyMNkiSL5ktuKDRPgXm1sUv5VGv-npkZAlolKPbNXxhSO92Tqk3w-B3ZLkzKiBPcOKRL4ztPobpRqg7npql8TbeVDZiz1xy5DMFpzs2ygnzmb1p4cVboed3nS68rT2v5ZXLV2kK2CPNKD75ETNoVRlzR06P4HMcv660SeK1G5EbahF8IthlPS9zshLTEQrWXpSAQqzyw","control_username":"aw1:IhwaGIY9HMMb69fl6CdV_p_EKk6Amm-W-lCTGEBT4TYdMXPU0ljfXLpdWjtnp9XpZUYuxBl87Jhoi_Dm5p_zAzDJqdC-he5NFMtbAV2GCY8BgYiadNH302KmRJEKSXNl_KLb1dWzBhMkNDMlKuG_aAsveM7lD9OuqSbGSqSxn0bqkDq7SMRVwZdAJLDxWiiL1zz4N2r7gt7KK5JGKf9-1QrEqaBmDdZ5hfVYLb-toTTXDC1H0ekuAVsLv-KgFxVB9u55XJnFAM2AJSymaTd1HQpFANclQWvMt2CjruWoHbLlJhU-0PuU4R-IdtFvqUPV9Dvb0fWPVHRCiow2m2-0-5etthgp26uhIiK7RHUnrQV9yNR4rTq-qU1QricOImOFFNQzWCl2cTvM5ZmOeJoGiQM4ELYeD5snapr0gqgPckbi3rGb_HXlaJHC_idD3xM3","space_username":"aw1:ti4Np1nqCuLIhMIgbEhSX6od4u94DgBQ-0DcHnP0_EMlt2e8iSDVvJNGYCEFLvR6FqqU6gXdNdfEjXcZX9OlcsFgiSkHybl-4VY6im4pDDvGtnGFcTekI-NKRMKNZi-DaUXOnV4LHcVtqqytgU10CBPBJfTXTu_DJpNS8PIsa1BcH0yB0YPLCcU1VBFcF1kxACyUzZNMf77fk_NTN50PgwNBOyKbO_JOUwl6328ZaeqmsYF39gFGW-hskcGnuqopkt-Kv04KjSA3NlZVBfeRcH2UaRSHkcqY2FZZ4K-fnXHxynzQe7IGmOKjXuwExfbtJYwWG2XxcA9CQB37nLWRdt1P8pmz1aqfH_go3eAnoUgVrorXgwI8Vyc2Xd6JBp9MNtmco8HHIbvM351mhyeUcUhtoOKAJHHOU1Z_TzpEs5ktgBqPq53Zn0xhceVaxRqR","fix_expires":"2099-12-31T00:00:00.000Z","fix_sealed":{"epk":"S6bjNY_9iuxHmLdLIyeoh6vu8KvVkXdIwad89b3rCY4","iv":"MtNDQ4ZPfyteg3o7","ct":"mHTuvYZ6Um4FIY5WAinVsFDUiOGYAX9yQ64t3DUttBQ","tag":"9_J-ZgEvslqedRDCD6S9gQ"},"shown":{"text":"aw1:kP6qaH9qKeVFWAJRBQcILW7yQifoDX1QZxgFFBOBvNs","sender":"nIxiouLr1YeW5OnulofdzpkfU4qnbYN2wD935OD/BmY=","rid":"dXNlcm5hbWUgZml4IHNob3duIHJpZA","at":"2026-11-10T20:00:00.000Z"}},
};
/** The fake's features (C12, the hello): the fake, the connection tokens' field (the token design), and the
 * stored sign-ins' ops with the agent's edits (C12). */
export const FAKE_FEATURES = ["fake", "mcp_token", "remote_scopes", "sign_ins", "sign_ins_agent", "repo_profiles", STARTS_HELD_FEATURE, "sign_ins_username", PROGRAMS_FEATURE] as const;

/** A row of status's `profiles` (C12, the repo profiles). */
export type ProfileRow = {
  key: string; repo: string | null; state: "stopped" | "starting" | "ready" | "failed"; agent_text: string; pid: number | null; display: number | null;
  scopes: string[]; last_use: string | null; last_stop: { reason: string; at: string; by: By | null } | null; hold_off_until: null; seed: { state: "none" | "done" | "failed"; hosts: string[] };
  receiver_off: { reason: string; reasons: number[]; chrome_pid: number | null; at: string } | null; cookie_loss: { domain: string; at: string; imported: string }[];
  /** C12, the travel (only with the feature): the key of the travel that holds the profile away, or null. */
  travel?: string | null;
};
/** The vectors' two made-up profiles of the fake (repoProfiles.fake.profiles); each status gives them the scopes of the last set_sessions. */
export const FAKE_PROFILES: readonly ProfileRow[] = [
  { key: "no-repo", repo: null, state: "stopped", agent_text: STATE_TEXTS.off.agent_text, pid: null, display: null, scopes: [], last_use: null, last_stop: { reason: "idle", at: "2026-12-04T09:40:00Z", by: null }, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] },
  { key: "owner.repo", repo: "owner/repo", state: "ready", agent_text: STATE_TEXTS.ready.agent_text, pid: 5101, display: 101, scopes: [], last_use: "2026-12-04T10:15:00Z", last_stop: null, hold_off_until: null, seed: { state: "done", hosts: ["a.example"] }, receiver_off: null, cookie_loss: [] },
];
/** C12's texts of the repo profiles that the fake answers. */
export const PROFILE_TEXTS = {
  startNone: "With per-repo profiles a repo's browser starts at its sessions' use; start starts none.",
  sendNoProfile: (domain: string) => `The sign-in for ${domain} was not sent: the agent browser has no profile of that name.`,
  sendNoReceiver: (domain: string) => `The sign-in for ${domain} was not sent: no repo has a stored sign-in for this site; pick the repos that get it.`,
  removeRuns: "The shared profile was not removed: its Chrome runs now; try again when it has stopped.",
};
export { capAfter, grantKey, seedHostsAfter };
/** C12, the grant: `repos` of a `record` is absent, null, or at most 256 keys of a grant, each once. */
const reposFit = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length <= 256 && v.every(grantKey) && new Set(v).size === v.length);
/** C12, the grant: the keys sorted, and a list with no key (or null) as null. */
const sealedRepos = (v: unknown): string[] | null => (Array.isArray(v) && v.length > 0 ? [...(v as string[])].sort() : null);
/** RFC 6265's domain-match: the host is the domain, or it ends with "." and the domain. */
const domainMatches = (host: string, d: string) => host === d || host.endsWith(`.${d}`);
/** An ISO 8601 time in UTC to the second, the form of `last_stop`'s `at`. */
const isoSecond = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
/** The refused line of `--refuse`: the vectors' line of rule 2. */
export const FAKE_REFUSED = refusedRule(2, "its parent is not the MainPID of agentwatch's unit");
// The service's text (stage1c.ts LAUNCH_HELD_TEXT) with the vectors' example error (r6).
const launchRefusal = (scope: string) => `A session named ${scope} ended a moment ago, and the agent browser could not record it (the file of ended scopes cannot be written: ENOSPC). Choose another name, or wait until the agent browser confirms its lists.`;

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// ---- The stored sign-ins of the fake (C12, "The stored sign-ins") ----
type StoreState = "none" | "locked" | "open";
type SnapRecord = { id: string; gen: unknown; name: unknown; origin: string; by: string; approved: unknown; send_to?: unknown; agent_typing?: unknown; repos?: unknown; agent?: unknown };
/** The calling session of an agent's edit, with the key of its profile (C12, the profile of a scope; null for unread-repo). */
type FakeSession = SignInSession & { key: string | null };
/** The plain fields that a record's seal binds (C12, the record), as one string: the kept set compares them. */
const plainOf = (r: { v: unknown; id: unknown; gen: unknown; name: unknown; origin: unknown; path: unknown; send_to: unknown; repos: unknown; by: unknown; approved: unknown; agent_typing?: unknown; agent?: unknown }) =>
  JSON.stringify([r.v, r.id, r.gen, r.name, r.origin, r.path, r.send_to, r.repos, r.by, r.approved, r.agent_typing === true, r.agent ?? null]);
/** The reasons of a protection of the service's memory that does not hold (C12, the protections), in their order. */
export const UNPROTECTED = ["dumpable", "signal"] as const;
export type Unprotected = (typeof UNPROTECTED)[number];
/** The form of a pane's seal's `rid` (C12, the pane's seal); its `at` is atFits's: the form, and a real time. */
const RID = /^[A-Za-z0-9_-]{22,64}$/;
type RecordFields = { id: string; name: string; origin: string; path: string; send_to: string[]; agent_typing?: unknown; repos?: unknown };
const RID_MS = 120_000;
const loopback = (h: string) => h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1";
/** `origin`: a URL origin as the WHATWG URL parser gives it, `https:`, or `http:` with a loopback host (for tests). */
function originFits(o: string): boolean {
  if (!URL.canParse(o)) return false;
  const u = new URL(o);
  return u.origin === o && (u.protocol === "https:" || (u.protocol === "http:" && loopback(u.hostname)));
}
/** The first field of `record` that breaks its rule (C12's order), or null. */
function recordBreaks(r: RecordFields): string | null {
  if (!/^c-[0-9a-f]{8}$/.test(r.id)) return "id";
  if (!SCOPE.test(r.name)) return "name";
  if (!originFits(r.origin)) return "origin";
  if (!/^\/[\x20-\x7e]*$/.test(r.path) || /[?#]/.test(r.path)) return "path";
  if (!r.send_to.includes(r.origin) || !r.send_to.every(originFits) || new Set(r.send_to).size !== r.send_to.length) return "send_to";
  return null;
}
/**
 * A key.json that the service takes: `v` 1, a string `public`, an object `wrapped` of the strings iv, ct and tag, and the KDF
 * bounds (scrypt, N a power of two from 2^15 to 2^18, r 8, p 1, a salt of 16 bytes).
 */
function keyFits(key: Record<string, any>): boolean {
  const k = key.kdf, w = key.wrapped;
  return key.v === 1 && typeof key.public === "string" && isObj(w) && ["iv", "ct", "tag"].every((x) => typeof w[x] === "string")
    && isObj(k) && k.name === "scrypt" && Number.isSafeInteger(k.n) && k.n >= 2 ** 15 && k.n <= 2 ** 18 && (k.n & (k.n - 1)) === 0 && k.r === 8 && k.p === 1
    && typeof k.salt === "string" && /^[A-Za-z0-9_-]+$/.test(k.salt) && Buffer.from(k.salt, "base64url").length === 16;
}

/** The fake's username fix of a record (C12, the fake): its id from the credential, the gen and the scope, and the stand-ins. */
function fakeFix(credential: string, gen: number, scope: string) {
  const id = `u-${createHash("sha256").update(`fake username fix ${credential} ${gen} ${scope}`).digest("hex").slice(0, 16)}`;
  return { v: 1, id, credential, gen, scope, expires: FAKE_STATE.sign_ins.fix_expires, sealed: copy(FAKE_STATE.sign_ins.fix_sealed) };
}
/** JSON with sorted keys at each level: a fix in any key order is the same fix. */
const canonical = (x: unknown): string => Array.isArray(x) ? `[${x.map(canonical).join(",")}]`
  : x !== null && typeof x === "object" ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(x) ?? "undefined";

/** The fake's store: no key and no seal, only the rules of C12 that need none. */
class FakeStore {
  private snap: { key: Record<string, any> | null; records: SnapRecord[] } | null = null;
  private open = false;
  private openPublic: string | null = null;
  private readonly highest = new Map<string, number>();
  private readonly removed = new Set<string>();
  /**
   * Each `rid` of a pane's seal that the fake took, and the time until which it keeps it (C12): until the seal's `at` is
   * more than 120 s in the past by the fake's clock and at least 120 s after the fake first saw the rid.
   */
  private readonly rids = new Map<string, number>();
  private readonly now: () => Date;
  private readonly unprotected: Unprotected | null;
  /** The calling session of an agent's edit, from the fake's last set_sessions and its lists, with its profile's key (C12, the fake). */
  private readonly session: (scope: string) => FakeSession | null;
  /** The fake's way (C12, the fake): `grants` while its last config has the key max_profiles, `repo` with a cap. */
  private readonly mode: () => { grants: boolean; repo: boolean };
  /**
   * The kept set of send_profiles (C12, the receivers of a send): the plain fields of each record that the fake took as
   * opened, by id. The fake opens no seal: a record opens unless it shuts for its gen or its removed id.
   */
  private readonly kept = new Map<string, string>();
  constructor(now: () => Date, unprotected: Unprotected | null, session: (scope: string) => FakeSession | null, mode: () => { grants: boolean; repo: boolean }) {
    this.now = now; this.unprotected = unprotected; this.session = session; this.mode = mode;
  }

  state(): StoreState { return this.open ? "open" : this.snap && this.snap.key !== null ? "locked" : "none"; }
  /** The record files of the last sign_ins, as the daemon sent them ([] before the first). */
  records(): readonly SnapRecord[] { return this.snap?.records ?? []; }
  /** The records of the last sign_ins that count for send_profiles: of the record's shape, not shut, and in the kept set. */
  opened(): SealedFields[] {
    const out: SealedFields[] = [];
    for (const x of this.records()) {
      const r = isObj(x) ? recordFields(x) : null;
      if (r && !this.shut(x) && this.kept.get(r.id) === plainOf(r)) out.push(r);
    }
    return out;
  }
  /** While the store is open: each record of the last sign_ins that opens goes into the kept set. */
  private keep(): void {
    if (!this.open) return;
    for (const x of this.records()) {
      const r = isObj(x) ? recordFields(x) : null;
      if (r && !this.shut(x)) this.kept.set(r.id, plainOf(r));
    }
  }
  /** C12's status key: the fake runs no act, so no act and no stopped credential. */
  status() { return { state: this.state(), records: this.snap?.records.length ?? 0, acts: 0, pane_key: FAKE_STATE.sign_ins.pane_key, stopped: [] as string[], unprotected: this.unprotected }; }

  /**
   * The pane's seal: the form of `rid` and `at`, an `at` that is a real time, the vectors' stale seal (whose rid the fake
   * does not take, as the service takes no rid of a seal that its time refuses), then a `rid` that the fake keeps.
   */
  private seal(sealed: { text: string; rid: string; at: string }): boolean {
    if (!RID.test(sealed.rid) || !atFits(sealed.at) || sealed.text === FAKE_STATE.sign_ins.stale_seal) return false;
    const t = this.now().getTime();
    for (const [rid, until] of this.rids) if (t > until) this.rids.delete(rid);
    if (this.rids.has(sealed.rid)) return false;
    this.rids.set(sealed.rid, Math.max(t, Date.parse(sealed.at)) + RID_MS);
    return true;
  }

  /** The set-ups, unlocks and rekeys that have not answered, and the one at a time (the service's queue and its bound). */
  private pending = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /**
   * A set-up, an unlock or a rekey, as the service runs them: one at a time, at most two that wait (one more gets the
   * busy text at once), and the vectors' wrong passphrase answers 2 s after the op's turn began.
   */
  keyOp(req: Req): Answer | Promise<Answer> {
    if (this.pending > 2) return { error: "the store is busy; try again" };
    this.pending++;
    const run = this.queue.then(async () => {
      const started = Date.now();
      const a = this.handle(req);
      if ("error" in a && a.error === "the passphrase does not open the store") await new Promise((r) => setTimeout(r, Math.max(0, 2000 - (Date.now() - started))));
      return a;
    });
    const done = () => { this.pending--; };
    run.then(done, done);
    this.queue = run.catch(() => {});
    return run;
  }

  /** The vectors' seal texts that stand for a new passphrase of fewer than 16 characters (a set-up's and a rekey's). */
  private short(text: string): boolean { return text === FAKE_STATE.sign_ins.short_passphrase || text === FAKE_STATE.sign_ins.short_rekey; }

  /** Another approved record of the last snapshot has this name (C12, names and ids). */
  private nameTaken(id: string, name: string): boolean {
    return (this.snap?.records ?? []).some((x) => x.id !== id && x.name === name && x.approved === true);
  }

  /** C12, what the service seals: the vectors hold the fake and the service to the same record. */
  private sealed(r: RecordFields, o: { by: string; approved: boolean; typing: boolean; sendTo: string[]; agent?: unknown; repos?: string[] | null }): Answer {
    const gen = (this.highest.get(r.id) ?? 0) + 1;
    this.highest.set(r.id, gen);
    const record = { v: 1, id: r.id, gen, name: r.name, origin: r.origin, path: r.path, send_to: [...o.sendTo], repos: this.mode().grants ? o.repos ?? null : null, by: o.by, approved: o.approved,
      ...(o.typing ? { agent_typing: true } : {}), ...(o.agent !== undefined ? { agent: copy(o.agent) } : {}) };
    this.kept.set(r.id, plainOf(record));
    return { data: { record, sealed: copy(FAKE_STATE.sign_ins.sealed) } };
  }
  /** The record's own grant (C12, the grant): its file's `repos`, or null. */
  private ownRepos = (x: SnapRecord) => sealedRepos(x.repos);
  private ownBy = (x: SnapRecord) => (x.by === "offer" || x.by === "agent" ? x.by : "operator");

  /** C12, the list of a fix: the scope's list shows the record (with repo profiles, the grant takes the place of the list). */
  private shows(session: FakeSession, x: SnapRecord): boolean {
    if (typeof x.origin !== "string" || !originFits(x.origin) || !Array.isArray(x.send_to) || !x.send_to.every((o) => typeof o === "string" && originFits(o))) return false;
    return this.mode().repo ? session.key !== null && Array.isArray(x.repos) && x.repos.includes(session.key) : coversOrigins(session.entries, [x.origin, ...(x.send_to as string[])]);
  }

  private shut(x: SnapRecord): boolean {
    const gen = x.gen;
    return typeof gen !== "number" || !Number.isSafeInteger(gen) || gen < 1 || gen < (this.highest.get(x.id) ?? 0) || this.removed.has(x.id);
  }

  /** An op of the stored sign-ins after the door's checks (the op, the shape and the kind). */
  handle(req: Req): Answer {
    const err = (error: string): Answer => ({ error });
    // The rules of record, only for the ops that take a record: a side ignores a field that it does not know.
    const record = req.op === "sign_in_seal" || req.op === "sign_in_reseal" || req.op === "sign_in_fix" || req.op === "sign_in_agent_seal" ? req.record as RecordFields : undefined;
    if (record) { const f = recordBreaks(record) ?? (this.mode().grants && !reposFit(record.repos) ? "repos" : null); if (f) return err(`the stored sign-in is not valid (field ${f})`); }
    if (req.op === "sign_ins_lock") { this.open = false; return { data: {} }; }
    if (req.op === "sign_ins") {
      const records = req.records as SnapRecord[];
      const key = req.key as Record<string, any> | null;
      const ids = new Set(records.map((r) => r.id));
      for (const r of this.snap?.records ?? []) if (!ids.has(r.id)) this.removed.add(r.id);
      for (const r of records) if (typeof r.gen === "number" && Number.isSafeInteger(r.gen) && r.gen >= 1 && r.gen > (this.highest.get(r.id) ?? 0)) this.highest.set(r.id, r.gen);
      if (key === null || key.public !== this.openPublic) this.open = false;
      this.snap = { key, records: copy(records) };
      this.keep();
      return { data: { records: records.length } };
    }
    if (!this.snap) return err("the stored sign-ins have no snapshot yet");
    const state = this.state();
    const sealed = req.sealed as { text: string; rid: string; at: string } | undefined;
    const S = FAKE_STATE.sign_ins;
    const unprotected = this.unprotected === null ? null : err(`the service's memory is not protected (${this.unprotected})`);
    switch (req.op) {
      case "sign_ins_setup":
        if (this.snap.key !== null || this.open) return err("the store is set up already");
        if (unprotected) return unprotected;
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        if (this.short(sealed!.text)) return err("the passphrase has fewer than 16 characters");
        this.open = true; this.openPublic = S.key.public;
        this.keep();
        return { data: { key: copy(S.key) } };
      case "sign_ins_unlock":
        if (this.open) return { data: {} };
        if (this.snap.key === null) return err("the store is not set up");
        if (unprotected) return unprotected;
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        if (!keyFits(this.snap.key)) return err("the store's key file is not valid");
        if (sealed!.text === S.wrong_passphrase) return err("the passphrase does not open the store");
        this.open = true; this.openPublic = this.snap.key.public;
        this.keep();
        return { data: {} };
      case "sign_ins_rekey":
        if (state === "none" || this.snap.key === null) return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        // The new passphrase's length comes before the old passphrase (and before the key).
        if (this.short(sealed!.text)) return err("the passphrase has fewer than 16 characters");
        if (!keyFits(this.snap.key)) return err("the store's key file is not valid");
        if (sealed!.text === S.wrong_passphrase) return err("the passphrase does not open the store");
        return { data: { key: copy(S.rekeyed) } };
      case "sign_in_seal": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        const offer = req.offer === true;
        if (this.removed.has(record!.id)) return err("the stored sign-in was removed");
        // An offer gets its own new id, which the fake never saw (in the last sign_ins, or with a gen of a sign_ins or of its
        // own seal); it never changes or replaces a credential (C12, names and ids).
        if (offer && (this.snap.records.some((x) => x.id === record!.id) || this.highest.has(record!.id))) return err("an offer needs a new id");
        if (!offer && this.nameTaken(record!.id, record!.name)) return err("another stored sign-in has this name");
        return offer ? this.sealed(record!, { by: "offer", approved: false, typing: false, sendTo: [record!.origin] })
          : this.sealed(record!, { by: "operator", approved: true, typing: record!.agent_typing === true, sendTo: record!.send_to, repos: sealedRepos(record!.repos) });
      }
      case "sign_in_reseal": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        const old = this.snap.records.find((x) => x.id === record!.id);
        if (!old) return err("there is no stored sign-in with this id");
        if (this.shut(old)) return err("the stored sign-in cannot be opened");
        if (this.nameTaken(record!.id, record!.name)) return err("another stored sign-in has this name");
        return this.sealed(record!, { by: this.ownBy(old), approved: true, typing: record!.agent_typing === true, sendTo: record!.send_to, agent: old.by === "agent" ? old.agent : undefined,
          repos: Object.hasOwn(record!, "repos") ? sealedRepos(record!.repos) : this.ownRepos(old) });
      }
      // The agent's edits (C12, the field fix and an agent's seal; the feature sign_ins_agent).
      case "sign_in_fix": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        const session = this.session(req.scope as string);
        if (!session) return err(ERR.noSession);
        const old = this.snap.records.find((x) => x.id === record!.id);
        if (!old || !this.shows(session, old)) return err("there is no stored sign-in with this id");
        if (old.approved === false) return err("the stored sign-in waits for the operator's approval");
        if (this.shut(old)) return err("the stored sign-in cannot be opened");
        if (this.nameTaken(record!.id, record!.name)) return err("another stored sign-in has this name");
        const own = { ...old, send_to: Array.isArray(old.send_to) ? old.send_to : [], agent_typing: old.agent_typing === true ? true : undefined, agent: old.by === "agent" ? old.agent : undefined } as unknown as SealedFields;
        if (fixNeedsOperator(own, record!, session.repo)) return err("this change needs the operator's approval");
        return this.sealed(record!, { by: this.ownBy(old), approved: true, typing: old.agent_typing === true, sendTo: record!.send_to, agent: own.agent, repos: this.ownRepos(old) });
      }
      case "sign_in_agent_seal": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        const session = this.session(req.scope as string);
        if (!session) return err(ERR.noSession);
        // With repo profiles the list is "*": each host of the public host class, from a scope with a profile (C12, the grant).
        const covers = (origin: string) => {
          const host = new URL(origin).hostname;
          return this.mode().repo ? session.key !== null && publicHost(host) : coveredBy(session.entries, host);
        };
        if (!covers(record!.origin)) return err("the session's list does not cover the stored sign-in's host");
        if (this.removed.has(record!.id)) return err("the stored sign-in was removed");
        const held = this.snap.records.find((x) => x.id === record!.id);
        if (held) {
          if (held.by !== "agent" || !isObj(held.agent) || held.agent.repo !== session.repo) return err("an agent cannot replace this stored sign-in");
          // A stored origin that breaks its rule does not open, as in the service (C12, the fake).
          if (this.shut(held) || typeof held.origin !== "string" || !originFits(held.origin)) return err("the stored sign-in cannot be opened");
          if (!covers(held.origin)) return err("the session's list does not cover the stored sign-in's host");
        } else if (this.highest.has(record!.id)) return err("a new stored sign-in needs a new id");
        if (this.nameTaken(record!.id, record!.name)) return err("another stored sign-in has this name");
        return this.sealed(record!, { by: "agent", approved: true, typing: true, sendTo: [record!.origin], agent: { repo: session.repo, scope: req.scope }, repos: session.key === null ? null : [session.key] });
      }
      // The username fix (C12, the feature sign_ins_username).
      case "sign_in_username_fix": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        if (!this.seal(sealed!)) return err("the sealed value cannot be opened");
        const stood = [[S.empty_username, ""], [S.long_username, "x".repeat(257)], [S.control_username, "\n"], [S.space_username, " "]].find(([text]) => text === sealed!.text);
        if (stood) return err(usernameBreaks(stood[1])!);
        const scope = req.scope as string;
        const session = this.session(scope);
        if (!session) return err(ERR.noSession);
        const old = this.snap.records.find((x) => x.id === req.credential);
        if (!old || !this.shows(session, old)) return err("there is no stored sign-in with this id");
        if (old.approved === false) return err("the stored sign-in waits for the operator's approval");
        if (this.shut(old)) return err("the stored sign-in cannot be opened");
        return { data: { fix: fakeFix(old.id, old.gen as number, scope) } };
      }
      case "sign_in_username_show": case "sign_in_username_approve": {
        if (state === "none") return err("the store is not set up");
        if (state === "locked") return err("the store is locked");
        const f = fixFields(req.fix);
        if (!f || canonical(req.fix) !== canonical(fakeFix(f.credential, f.gen, f.scope))) return err("the username fix cannot be opened");
        const old = this.snap.records.find((x) => x.id === f.credential);
        if (Date.parse(f.expires) <= this.now().getTime() || !old || this.removed.has(f.credential) || old.gen !== f.gen || (this.highest.get(f.credential) ?? 0) !== f.gen) return err("this username fix is gone");
        if (req.op === "sign_in_username_show") return x25519Takes(Buffer.from(req.viewer as string, "base64")) ? { data: { shown: copy(S.shown) } } : err("the viewer key is not valid");
        if (this.shut(old)) return err("the stored sign-in cannot be opened");
        if (old.approved !== true) return err("this username fix is gone");
        const send = Array.isArray(old.send_to) ? old.send_to as string[] : [];
        return this.sealed({ id: old.id, name: old.name as string, origin: old.origin, path: (old as { path?: string }).path ?? "", send_to: send },
          { by: this.ownBy(old), approved: true, typing: old.agent_typing === true, sendTo: send, agent: old.by === "agent" ? old.agent : undefined, repos: this.ownRepos(old) });
      }
      case "sign_in_start_again":
        // The operator's "Start again" (review-112 B4): it needs no state; the fake runs no act, so no credential stops. A
        // removed id is no credential, also when a later sign_ins holds its file again.
        if (!this.snap.records.some((x) => x.id === req.credential) || this.removed.has(req.credential as string)) return err("there is no stored sign-in with this id");
        return { data: {} };
    }
    return err(ERR.unsupported);
  }
}
const isObj = (x: unknown): x is Record<string, any> => x !== null && typeof x === "object" && !Array.isArray(x);
const len = (x: unknown) => (Array.isArray(x) ? x.length : 0);
const keys = (x: unknown) => (isObj(x) ? Object.keys(x).length : 0);

/** C4's import counts of a payload, as the fake would import it (it imports nothing): the box's own sign-in cookies drop. */
function importCounts(payload: Record<string, any>, box: { hosts: string[]; cookie_names: string[] }) {
  const cookies = (Array.isArray(payload.cookies) ? payload.cookies : []).filter((c: any) => !(isObj(c) && box.cookie_names.includes(c.name) && typeof c.domain === "string" && covers(box.hosts, c.domain.replace(/^\./, ""))));
  const storage = isObj(payload.storage) ? payload.storage : {};
  const idb = Array.isArray(storage.idb) ? storage.idb : [];
  const caches = Array.isArray(storage.caches) ? storage.caches : [];
  return {
    cookies_removed: 0, cookies_set: cookies.length, tabs_closed: 0, local: keys(storage.local), session: keys(storage.session),
    idb_databases: idb.length, idb_records: idb.reduce((n: number, db: any) => n + (isObj(db) && Array.isArray(db.stores) ? db.stores.reduce((m: number, s: any) => m + len(isObj(s) ? s.records : null), 0) : 0), 0),
    cache_entries: caches.reduce((n: number, c: any) => n + len(isObj(c) ? c.entries : null), 0), errors: [] as string[],
  };
}

export class FakeService implements Handler {
  readonly hello: Record<string, unknown>;
  private readonly agentDoor: string;
  private readonly now: () => Date;
  private emit: (ev: Record<string, unknown>) => void = () => {};
  private state: "ready" | "off" = FAKE_STATE.state as "ready";
  private prompts: Prompt[] = copy(FAKE_STATE.prompts);
  private readonly lists = new Map<string, List>(copy(FAKE_STATE.lists).map((l) => [l.name, l]));
  /** The sessions of the last set_sessions, each with its fingerprint or null (in memory only; the token design). */
  private sessions: { scope: string; repo: string | null; mcp_token: string | null }[] = [];
  /** The remote items of the last set_sessions (stage 5; the feature remote_scopes), each with its fingerprint (in memory only). */
  private remote: { scope: string; box: string; list: string; mcp_token: string | null; travel?: string | null }[] = [];
  private box = { hosts: [] as string[], cookie_names: [] as string[] };
  private readonly held = new Set<string>();
  private lastStop: { reason: string; at: string; by: By | null } | null = null;
  /** The grace time of the stop by use from the last config (C12; board ab-v16.94.11). */
  private idleStop = IDLE_STOP_DEFAULT_MINUTES;
  private readonly store: FakeStore;
  private readonly jobs: JobsPart | null;
  /** C12, the fake's travel (`--travel`): null without it. */
  readonly travel: FakeTravel | null;
  /** The last config's `control` (the origin's `stopped`). */
  private control = true;
  /** The cap of the repo profiles (C12, the switch); null: the shared profile. */
  private maxProfiles: number | null = null;
  /** The last config has the key max_profiles (a cap or null): the seals follow the grant (C12, the fake). */
  private grants = false;
  /** The entries of the last config's seed_hosts (C12, the seed's hosts). */
  private seedHosts = new Map<string, string[]>();
  /** C12, the starts that a gate holds: as data; the fake starts nothing at a use. */
  private startsHeld: StartsHeld | null = null;
  private readonly profiles: ProfileRow[] = copy(FAKE_PROFILES) as ProfileRow[];
  private readonly programKind: ProgramKind;
  private programs: ProgramItem[] = [];

  constructor(o: { agentDoor?: string; now?: () => Date; unprotected?: Unprotected; jobs?: JobsPart; travel?: boolean; log?: (line: string) => void; platform?: NodeJS.Platform }) {
    if (o.unprotected !== undefined && !UNPROTECTED.includes(o.unprotected)) throw new Error("the fake's unprotected is dumpable or signal");
    this.agentDoor = o.agentDoor ?? FAKE_STATE.agent_door;
    this.now = o.now ?? (() => new Date());
    this.programKind = programKind(o.platform);
    // C12, the fake: the same session and list as the service's (service.ts with Stage1c.entriesOf and profileOfScope).
    this.store = new FakeStore(this.now, o.unprotected ?? null, (scope) => {
      const ss = this.sessions.filter((x) => x.scope === scope);
      if (!ss.length) return null;
      const s = ss[0];
      const repo = normalizeRepo(s.repo);
      if (ss.length > 1) return { repo, entries: [], key: null };
      const list = s.repo === null ? this.lists.get(NO_REPO) : repo === null ? undefined : [...this.lists.values()].find((l) => normalizeRepo(l.repo) === repo);
      return { repo, entries: list ? [...list.allow] : [], key: this.keyOf(s.repo) };
    }, () => ({ grants: this.grants, repo: this.maxProfiles !== null }));
    this.jobs = o.jobs ?? null;
    this.travel = o.travel ? new FakeTravel({
      profileOf: (scope) => { const s = this.sessions.find((x) => x.scope === scope); return s ? this.keyOf(s.repo) : null; },
      control: () => this.control, repoMode: () => this.maxProfiles !== null, idleMinutes: () => this.idleStop,
      boxOf: () => this.box, listed: (scope) => this.remote.some((x) => x.scope === scope), named: (travel) => this.remote.some((x) => x.travel === travel),
      held: (wallMs) => (this.startsHeld === null ? null : heldAnswer(this.startsHeld, wallMs)),
      cap: () => this.maxProfiles, profilesRunning: () => this.rows().filter((r) => r.state === "ready").length, log: o.log ?? (() => {}),
    }) : null;
    this.hello = serviceHello(packageInfo().version, null, [...FAKE_FEATURES, ...(this.jobs ? [TRIGGERED_JOBS_FEATURE] : []), ...(this.travel ? [TRAVEL_FEATURE] : [])]);
  }

  attach(emit: (ev: Record<string, unknown>) => void): void { this.emit = emit; this.jobs?.attach(emit); }
  /** Each op of C12's table; the card payments' ops are not the fake's (C12: the fake's hello never has the feature card_pay). */
  has(op: string): boolean {
    return Object.hasOwn(OPS, op) || Object.hasOwn(PROFILE_OPS, op) || Object.hasOwn(PROGRAM_OPS, op) || (this.jobs !== null && Object.hasOwn(this.jobs.ops, op))
      || (this.travel !== null && (Object.hasOwn(this.travel.part.ops, op) || Object.hasOwn(FAKE_OPS, op)));
  }

  /** C12, the travel: a daemon's hello came; its events go to that connection only (the part's carrier). */
  onHello(send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void { this.travel?.part.onHello(send, daemon); }

  /** The service's stop: the fake's travel ends and its temp folder goes. */
  stop(): void { this.travel?.stop(); }

  /**
   * An event that a test sends on the fake's standard input, before it goes out (C12, the fake): a `stopped` with the
   * reason `idle` is a stop by use, so the state is `off` and `last_stop` carries it, with no `by` (review-120 note 7).
   */
  observe(ev: Record<string, unknown>): void {
    // C13, the fake: a jobs_waiting line sets the job window's fact of its reason (with the step of its sentence), so
    // jobs_get gives that sentence and the queued jobs of a kind with sites wait for it; reason null ends it.
    if (ev.ev === "jobs_waiting") {
      const reason = ev.reason, text = typeof ev.operator_text === "string" ? ev.operator_text : "";
      const step = text.startsWith(`${JOB_WINDOW_TEXTS.incognito_access} `) ? text.slice(JOB_WINDOW_TEXTS.incognito_access.length + 1) : INCOGNITO_STEPS.service;
      this.jobs?.engine?.seedState({ waitingSent: reason as WaitingReason | null,
        window: reason === null ? null : { extension_update: reason === "extension_update", incognito_access: reason === "incognito_access", step, left: null } });
      return;
    }
    if (typeof ev.profile === "string") {
      if (ev.ev === "ready" && !this.profiles.some((x) => x.key === ev.profile) && this.profileKey(ev.profile)) this.firstStart(ev.profile, ev.chrome_pid as number);
      const p = this.profiles.find((x) => x.key === ev.profile);
      if (p && ev.ev === "stopped") Object.assign(p, { state: "stopped", agent_text: STATE_TEXTS.off.agent_text, pid: null, display: null, last_stop: { reason: String(ev.reason), at: isoSecond(this.now()), by: ev.by === undefined ? null : copy(ev.by) } });
      if (p && ev.ev === "ready") Object.assign(p, { state: "ready", agent_text: STATE_TEXTS.ready.agent_text, pid: ev.chrome_pid, display: p.display ?? FAKE_PROFILES.find((x) => x.key === p.key)?.display ?? 100 });
      return;
    }
    if (ev.ev === "stopped" && ev.reason === "idle") {
      this.state = "off";
      this.lastStop = { reason: "idle", at: this.now().toISOString(), by: null };
    }
  }

  /** The state of the last `sign_ins` event: the store starts in `none`, and each change of the state sends one. */
  private told: "none" | "locked" | "open" = "none";
  private tell(): void {
    const state = this.store.state();
    if (state === this.told) return;
    this.told = state;
    this.emit({ t: "ev", ev: "sign_ins", state, pane_key: FAKE_STATE.sign_ins.pane_key });
  }

  private listOf(repo: string | null): string | null {
    for (const l of this.lists.values()) if (repo !== null && l.repo === repo) return l.name;
    return null;
  }

  private listSet(name: string, add: string[], remove: string[]): Answer {
    let l = this.lists.get(name);
    if (!l) this.lists.set(name, (l = { name, repo: null, allow: [], error: "" }));
    const allow = new Set(l.allow);
    const refused: { entry: string; reason: string }[] = [];
    // The service's host rules and their reason texts (stage 1c, lists/hosts.ts).
    for (const e of add) {
      try { allow.add(normalizeHost(e)); } catch (x) { refused.push({ entry: e, reason: (x as EntryError).reason }); }
    }
    for (const e of remove) { allow.delete(e); const n = hostOrNull(e); if (n !== null) allow.delete(n); }
    l.allow = [...allow].sort();
    return { data: { allow: [...l.allow], refused } };
  }

  private close(p: Prompt): void {
    this.prompts = this.prompts.filter((x) => x !== p);
    this.emit({ t: "ev", ev: "prompt", id: p.id, state: "closed", host: p.host, scope: p.scopes[0] ?? null, list: p.list, from: null, warnings: [] });
  }

  /**
   * A profile's first start (C12, the fake): a `ready` of a profile with no row of its own. The row stays from then, with
   * its copy's result by the entry of the last seed_hosts (as if the copy wrote a cookie of each host), or none.
   */
  private firstStart(key: string, pid: number): void {
    const held = new Set(this.profiles.map((p) => p.display));
    let display = 101;
    while (held.has(display)) display++;
    const s = this.sessions.find((x) => this.keyOf(x.repo) === key);
    const hosts = this.seedHosts.get(key);
    this.profiles.push({ key, repo: s ? normalizeRepo(s.repo) : null, state: "ready", agent_text: STATE_TEXTS.ready.agent_text, pid, display, scopes: [], last_use: null, last_stop: null, hold_off_until: null,
      seed: hosts ? { state: "done", hosts: [...hosts] } : { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] });
  }

  /** The key of a session's profile (C12, the profile of a scope); null for a repo that cannot be read yet. */
  private keyOf(repo: string | null): string | null {
    if (repo === null) return NO_REPO;
    const r = normalizeRepo(repo);
    return r === null ? null : listNameFor(r);
  }

  /** A profile's key of a send (C12, the send): a grant's key, or jobs while triggered jobs are on. */
  private profileKey(key: string): boolean { return grantKey(key) || (key === "jobs" && this.jobs !== null); }

  /**
   * The receivers of a send with no `profiles` (C12, the receivers of a send), in the order of the keys: each grant's key
   * of an approved record of the last sign_ins that the fake took as opened, whose origin or send_to has a host that
   * domain-matches the domain.
   */
  private receivers(domain: string): string[] {
    const out = new Set<string>();
    for (const r of this.store.opened()) {
      if (r.approved !== true || r.repos === null) continue;
      if (![r.origin, ...r.send_to].some((o) => domainMatches(new URL(o).hostname, domain))) continue;
      for (const k of r.repos) if (grantKey(k)) out.add(k);
    }
    return [...out].sort();
  }

  /** status's `profiles` (C12, the status): the made-up profiles and each other profile of a session, with the sessions' scopes. */
  private rows(): ProfileRow[] {
    const scopes = new Map<string, string[]>(), repos = new Map<string, string>();
    for (const s of this.sessions) {
      const k = this.keyOf(s.repo);
      if (k === null) continue;
      scopes.set(k, [...(scopes.get(k) ?? []), s.scope]);
      const r = normalizeRepo(s.repo);
      if (r !== null && !repos.has(k)) repos.set(k, r);
    }
    const keys = [...new Set([...this.profiles.map((p) => p.key), ...scopes.keys()])].sort();
    return keys.map((key) => {
      const own = this.profiles.find((p) => p.key === key);
      const row: ProfileRow = own ? copy(own) : { key, repo: repos.get(key) ?? null, state: "stopped", agent_text: STATE_TEXTS.off.agent_text, pid: null, display: null, scopes: [], last_use: null, last_stop: null, hold_off_until: null, seed: { state: "none", hosts: [] }, receiver_off: null, cookie_loss: [] };
      row.scopes = scopes.get(key) ?? [];
      if (this.travel) {
        const travel = this.travel.origin.travelOf(key), text = this.travel.origin.awayText(key);
        row.travel = travel;
        if (travel !== null && text !== null) Object.assign(row, { state: "stopped", agent_text: text, pid: null, display: null });
      }
      return row;
    });
  }

  private status(): Record<string, unknown> {
    const ready = this.state === "ready";
    const c = FAKE_STATE.chrome;
    const repo = this.maxProfiles !== null;
    // C12, the travel: a role's sentences join the operator's text, as the service's do.
    const notes = this.travel ? this.travel.part.notes().operator : [];
    const texts = notes.length === 0 ? FAKE_STATE.texts[this.state] : { ...FAKE_STATE.texts[this.state], operator_text: [FAKE_STATE.texts[this.state].operator_text, ...notes].join(" ") };
    return {
      state: this.state, ...texts,
      chrome_kind: ready ? c.kind : null, chrome_version: ready ? c.version : null, chrome_pid: ready ? c.pid : null,
      extension_version: ready ? FAKE_STATE.extension_version : null, update: FAKE_STATE.update,
      endpoint: copy(FAKE_STATE.endpoint), mcp: copy(FAKE_STATE.mcp),
      sessions: this.sessions.map((s) => ({ scope: s.scope, repo: s.repo, list: this.listOf(s.repo), mcp_token: s.mcp_token !== null })),
      remote: this.remote.map((x) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: x.mcp_token !== null, ...(typeof x.travel === "string" ? { travel: x.travel } : {}) })),
      lists: [...this.lists.keys()], last_stop: this.lastStop === null ? null : copy(this.lastStop), hold_off_until: null, prompts: copy(this.prompts),
      sign_ins: this.store.status(), idle_stop_minutes: this.idleStop,
      // C12's `receiver_off` (board ab-v16.119): null, also after a receiver_off on the standard input (no agent profile).
      receiver_off: null,
      // C12's `cookie_loss` (board ab-dbm): [] (no agent profile, no import).
      cookie_loss: [],
      ...(repo ? { chrome_pid: null, last_stop: null, receiver_off: null, cookie_loss: null } : {}),
      max_profiles: this.maxProfiles,
      profiles: repo ? this.rows() : null,
      programs: this.programs.map((p): ProgramRow => ({ name: p.name, scope: p.scope, key: p.key, runs: null, connections: 0, last_admit: null, last_refusal: null, removing: false })),
      starts_held: this.startsHeld === null ? null : { ...this.startsHeld },
      ...(this.travel ? this.travel.part.status() : {}),
    };
  }

  handle(req: Req, from?: DaemonPeer): Answer | Promise<Answer> {
    const prompt = () => this.prompts.find((p) => p.id === req.prompt);
    if (this.jobs && Object.hasOwn(this.jobs.ops, req.op)) return this.jobs.ops[req.op](req);
    if (this.travel && Object.hasOwn(this.travel.part.ops, req.op)) return this.travel.op(req, from);
    if (this.travel && req.op === "fake_clock") return this.travel.advance(req.advance_ms as number).then(() => ({ data: { at: new Date(this.travel!.wallNow()).toISOString() } }));
    if (this.travel && req.op === "fake_call") return this.travel.call(req.scope as string).then((a) => ({ data: a === null ? { text: null, retry_after: null } : { text: a.text, retry_after: a.retryAfter } }));
    if (programsBreak(req, this.programKind)) return { error: ERR.bad };
    switch (req.op) {
      case "config": {
        // The grace time of the stop by use, by the service's rule (C12); the fake runs no stop by use.
        this.idleStop = idleStopMinutes(req.idle_stop_minutes) ?? IDLE_STOP_DEFAULT_MINUTES;
        if (Object.hasOwn(req, "control")) this.control = req.control !== false;
        const { t, id, op, by, ...keys } = req;
        this.jobs?.onConfig(keys);
        this.maxProfiles = capAfter(this.maxProfiles, keys);
        this.grants = Object.hasOwn(keys, "max_profiles");
        this.seedHosts = seedHostsAfter(keys);
        this.startsHeld = startsHeldAfter(this.startsHeld, keys, () => {});
        return { data: {} };
      }
      case "set_sessions":
        this.sessions = (req.sessions as { scope: string; repo: string | null; mcp_token: string | null }[]).map((s) => ({ scope: s.scope, repo: s.repo, mcp_token: s.mcp_token }));
        this.remote = ((req.remote ?? []) as { scope: string; box: string; list: string; mcp_token: string | null; travel?: string }[]).map((x) => ({ scope: x.scope, box: x.box, list: x.list, mcp_token: x.mcp_token ?? null, ...(this.travel ? { travel: typeof x.travel === "string" ? x.travel : null } : {}) }));
        this.box = { hosts: [...(req.box as any).hosts], cookie_names: [...(req.box as any).cookie_names] };
        this.held.clear();
        this.travel?.items.setSessions?.(req);
        this.programs = copy((req.programs ?? []) as ProgramItem[]);
        return { data: {} };
      case "session_ended":
        this.travel?.items.sessionEnded?.(req.scope as string);
        this.sessions = this.sessions.filter((s) => s.scope !== req.scope);
        this.held.add(req.scope as string);
        return { data: {} };
      case "launch_check": return { data: { refusal: this.held.has(req.scope as string) ? launchRefusal(req.scope as string) : null } };
      case "list_set": return this.listSet(req.list as string, req.add as string[], req.remove as string[]);
      case "prompt_allow": {
        const p = prompt();
        if (!p || p.host !== req.host || p.list !== req.list) return { error: ERR.gone };
        const a = this.listSet(p.list, [p.host], []);
        this.close(p);
        return a;
      }
      case "prompt_dismiss": {
        const p = prompt();
        if (!p) return { error: ERR.gone };
        this.close(p);
        return { data: {} };
      }
      case "import": {
        const payload = req.payload as Record<string, any>;
        if (this.maxProfiles === null) return { data: importCounts(payload, this.box) };
        const domain = String(payload.domain);
        const to = Array.isArray(req.profiles) ? (req.profiles as string[]) : this.receivers(domain);
        if (to.length === 0) return { error: PROFILE_TEXTS.sendNoReceiver(domain) };
        const items = to.map((key) => (this.profileKey(key) ? { key, ok: true, data: importCounts(payload, this.box) } : { key, ok: false, error: PROFILE_TEXTS.sendNoProfile(domain) }));
        const errors = items.reduce((n, x) => n + ("data" in x && x.data ? x.data.errors.length : 1), 0);
        if (errors === 0) return { data: { profiles: items } };
        // As the service's: the error event goes out before the answer line, so the answer comes later (the door's rule).
        return Promise.resolve().then(() => {
          this.emit({ t: "ev", ev: "error", op: "import", user: req.by.user, domain, counts: { errors } });
          return { data: { profiles: items } };
        });
      }
      case "send_profiles": return { data: { profiles: this.maxProfiles === null ? null : this.receivers(req.domain as string) } };
      // The fake has no folder, so it removes nothing; in the shared way its state `ready` stands for the shared profile's Chrome.
      case "shared_profile_remove": return this.maxProfiles === null && this.state === "ready" ? { error: PROFILE_TEXTS.removeRuns } : { data: {} };
      case "program_remove": return this.programs.some((p) => p.key === req.program) ? { error: REMOVE_STILL_LISTED } : { data: {} };
      case "start":
        if (this.maxProfiles !== null) return { error: PROFILE_TEXTS.startNone };
        if (this.state === "off") { this.state = "ready"; this.emit({ t: "ev", ev: "ready", chrome_pid: FAKE_STATE.chrome.pid, chrome_version: FAKE_STATE.chrome.version, extension_version: FAKE_STATE.extension_version, endpoint: copy(FAKE_STATE.endpoint) }); }
        return { data: {} };
      case "stop":
        if (this.maxProfiles !== null) {
          for (const p of this.profiles.filter((x) => x.state === "ready")) {
            Object.assign(p, { state: "stopped", agent_text: STATE_TEXTS.off.agent_text, pid: null, display: null, last_stop: { reason: "stop", at: isoSecond(this.now()), by: copy(req.by) } });
            this.emit({ t: "ev", ev: "stopped", reason: "stop", by: copy(req.by), profile: p.key });
          }
          return { data: {} };
        }
        if (this.state === "ready") {
          this.state = "off";
          this.lastStop = { reason: "stop", at: this.now().toISOString(), by: copy(req.by) };
          this.emit({ t: "ev", ev: "stopped", reason: "stop", by: copy(req.by) });
        }
        return { data: {} };
      case "status": return { data: this.status() };
      case "lists_get":
        return { data: { lists: [...this.lists.values()].map((l) => ({ name: l.name, repo: l.repo, allow: [...l.allow], sessions: this.sessions.filter((s) => s.repo !== null && s.repo === l.repo).map((s) => s.scope), error: l.error })), old_allow: [...FAKE_STATE.old_allow] } };
      case "prompts_get": return { data: { prompts: copy(this.prompts) } };
      case "endpoint":
        if (!this.sessions.some((s) => s.scope === req.scope) && !this.programs.some((p) => p.scope === req.scope)) return { error: ERR.noSession };
        return { data: { url: agentDoorUrl(this.agentDoor, req.scope as string) } };
      case "sender": return { data: copy(FAKE_STATE.sender) };
      // C12, the fake: every op of the requests' table, but no feature recording_lease, so no relay and no lease.
      case "set_lease": {
        if (req.scope === null) return { data: {} };
        const live = (scope: string) => this.sessions.some((s) => s.scope === scope) || this.remote.some((x) => x.scope === scope);
        const error = leaseError(req.scope as string, req.until_ms as number, live, this.now().getTime());
        return error === null ? { data: {} } : { error };
      }
      case "sign_ins_setup": case "sign_ins_unlock": case "sign_ins_rekey": {
        // The service's queue: such an op answers later, and its event goes out after its answer.
        const a = this.store.keyOp(req);
        if (!(a instanceof Promise)) return a;
        return a.finally(() => setImmediate(() => this.tell()));
      }
      case "sign_ins_lock": case "sign_in_seal": case "sign_in_reseal": case "sign_in_start_again": case "sign_ins": case "sign_in_fix": case "sign_in_agent_seal":
      case "sign_in_username_fix": case "sign_in_username_show": case "sign_in_username_approve": {
        const a = this.store.handle(req);
        this.tell();
        return a;
      }
      default: return { error: ERR.unsupported };
    }
  }
}

/**
 * The service's run folders, where the fake never listens (C12, the fake): the folder of the default control.sock,
 * and on Linux also /run/user/<uid>/agent-browser, the default when XDG_RUNTIME_DIR is not set.
 */
export function serviceRunFolders(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform, home = homedir(), uid = process.getuid?.() ?? -1): string[] {
  if (platform === "darwin") return [join(home, ".cache", "agent-browser", "run")];
  const out = [`/run/user/${uid}/agent-browser`];
  const run = env.XDG_RUNTIME_DIR;
  if (run && isAbsolute(run) && !out.includes(join(run, "agent-browser"))) out.push(join(run, "agent-browser"));
  return out;
}

/** The real path of `p` after links: of `p` itself, or of its nearest folder that exists, with the rest of `p`. */
function realOf(p: string): string {
  const rest: string[] = [];
  for (let at = resolve(p); ;) {
    try { return join(realpathSync(at), ...[...rest].reverse()); } catch {}
    const up = dirname(at);
    if (up === at) return resolve(p);
    rest.push(basename(at));
    at = up;
  }
}

/** Never a run folder of the service: compared before the folder is made, and again after (by device and inode). */
function fakeFolder(path: string, flag: string, folders: readonly string[]): void {
  const dir = dirname(resolve(path));
  const refuse = () => { throw new Error(`the fake never takes the place of the service: ${dir} is a run folder of the service; give ${flag} a path in another folder`); };
  if (folders.some((f) => realOf(f) === realOf(dir))) refuse();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = statSync(dir);
  for (const f of folders) {
    const ft = statSync(f, { throwIfNoEntry: false });
    if ((ft && ft.dev === st.dev && ft.ino === st.ino) || realOf(f) === realpathSync(dir)) refuse();
  }
}

async function fakeJobs(agentDoor: string, log: (line: string) => void): Promise<{ part: JobsPart; stop: () => Promise<void> }> {
  const tmp = mkdtempSync(join(tmpdir(), "fake-jobs-"));
  try {
    const store = await JobStore.open({ stateFolder: tmp, create: true, timeMachine: { isExcluded: async () => true, addExclusion: async () => {} }, log });
    if (store === null || "failed" in store) throw new Error(`the fake's job store cannot open${store ? `: ${store.failed}` : ""}`);
    const ids = [...FAKE_JOBS_STATE.newJobIds];
    const now = Date.parse(FAKE_JOBS_STATE.now);
    const engine = new JobEngine({ store, flag: true, log, clock: () => now, autoStart: false, connected: () => true, newJobId: () => ids.shift() ?? newJobId() });
    seedJobs(engine, FAKE_JOBS_STATE);
    if (await socketAlive(agentDoor)) throw new Error(`a service already serves ${agentDoor}`);
    rmSync(agentDoor, { force: true });
    const server: HttpServer = createHttpServer({ requireHostHeader: false }, (req, res) => {
      if (isJobsPath(req.url ?? "")) { serveJobs(engine, req, res, { log, asLocalhost: true }); return; }
      req.resume();
      res.writeHead(404, { "Content-Length": "0" }).end();
    });
    const umask = process.umask(0o077);
    try { await new Promise<void>((done, fail) => { server.once("error", fail); server.listen(agentDoor, done); }); } finally { process.umask(umask); }
    chmodSync(agentDoor, 0o600);
    log(`fake: the jobs path listens on ${agentDoor}`);
    return {
      part: new JobsPart({ engine, log }),
      stop: async () => {
        engine.stop();
        server.closeAllConnections();
        await new Promise<void>((done) => server.close(() => done()));
        rmSync(agentDoor, { force: true });
        rmSync(tmp, { recursive: true, force: true });
      },
    };
  } catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
}

/**
 * Start the fake on `controlDoor`, never in a run folder of the service (`refusedFolders`; the default is
 * serviceRunFolders()). `input`: its standard input, whose event lines go to each connection past the hellos.
 * `refuse`: each connection gets FAKE_REFUSED. `triggeredJobs`: C13's fake, with its jobs path on `agentDoor`.
 */
export async function startFake(o: { controlDoor: string; agentDoor?: string; refuse?: boolean; unprotected?: Unprotected; input?: Readable; log: (line: string) => void; refusedFolders?: string[]; triggeredJobs?: boolean; travel?: boolean }): Promise<{ door: ControlDoor; stop: () => Promise<void> }> {
  const folders = o.refusedFolders ?? serviceRunFolders();
  fakeFolder(o.controlDoor, "--control-door", folders);
  let jobs: { part: JobsPart; stop: () => Promise<void> } | null = null;
  if (o.triggeredJobs) {
    if (!o.agentDoor) throw new Error("the fake's triggered jobs need --agent-door: the socket of their jobs path");
    fakeFolder(o.agentDoor, "--agent-door", folders);
    jobs = await fakeJobs(o.agentDoor, o.log);
  }
  const service = new FakeService({ agentDoor: o.agentDoor, unprotected: o.unprotected, ...(jobs ? { jobs: jobs.part } : {}), travel: o.travel === true, log: o.log });
  let door: ControlDoor;
  try {
    door = await ControlDoor.open({
      path: o.controlDoor, handler: service, log: o.log,
      admit: o.refuse ? async () => ({ ok: false, reason: FAKE_REFUSED }) : async () => ({ ok: true }),
    });
  } catch (e) { service.stop(); await jobs?.stop(); throw e; }
  const lines = o.input ? createInterface({ input: o.input, crlfDelay: Infinity }) : null;
  lines?.on("line", (line) => {
    let ev: unknown;
    try { ev = JSON.parse(line); } catch { ev = null; }
    if (eventFits(ev) || (jobs !== null && jobsEventFits(ev))) { service.observe(ev as Record<string, unknown>); door.emit(ev as Record<string, unknown>); }
    else o.log("fake: dropped a line of its standard input that is not an event of C12");
  });
  o.log(`fake: ready on ${o.controlDoor} (agent-browser service --fake; no Chrome)`);
  return { door, stop: async () => { lines?.close(); await door.stop(); service.stop(); await jobs?.stop(); } };
}
