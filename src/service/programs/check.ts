// The check of a connection to a program's scope (C12, "Who connects to a program's scope"; C11, "A program's scope"):
// the reserved rule and rules 1 to 4, with the reads of the control door's admission (admission.ts): the peer of the
// accept (SO_PEERPIDFD on Linux, LOCAL_PEERTOKEN on the Mac, through the relay's peer reader), the service manager's pid
// of the item's unit or label, a pidfd of that pid on Linux, the start times (and on the Mac the p_uniqueid), the walk
// from the peer through its parents (C11's walk, with the program's process as its only root), and the program's command
// line and executable. It differs from the control door's rules in three points: rule 2 admits any process under the
// program (not only a direct child), rule 3 reads the program's process (not the peer), and rule 4 holds both processes.

import { execFile } from "node:child_process";
import { MAX_HOPS, orderOf, type Peer, type PeerReader, type Proc } from "../../relay/peer.ts";
import { readCmdline, readExe } from "../admission.ts";
import { LABEL_RE, parseLaunchctlPrint } from "../mac.ts";
import { reservedName, type ProgramItem, type ProgramKind } from "./item.ts";
import { PROGRAM_TEXT, PROGRAM_WHY, type ProgramWord } from "./texts.ts";

/** C12: each query of the service manager has 2 s. */
export const PROGRAM_QUERY_MS = 2000;
/** launchctl's exit for a label that launchd does not have (C12: not measured yet). */
export const LAUNCHCTL_NO_JOB = 113;
/** The parents of the service that the reserved rule reads at most (it stops at pid 1). */
const ANCESTORS_MAX = 256;

/** Rule 1's query: the pid that the service manager names now (0: not loaded, or no pid), with the unit's `Id` on Linux; or why it failed. */
export type ProgramQuery = { ok: true; pid: number; id: string | null } | { ok: false; why: string };

/** The query's text when it failed or took more than 2 s (C12: a check that cannot run). */
const queryFailed = (e: { killed?: boolean; signal?: string | null } | null): string =>
  e?.killed || e?.signal === "SIGKILL" ? "the service manager gave no answer in 2 s" : "the service manager's query failed";

/** Linux: `systemctl --user show --property=Id --property=MainPID -- <unit>`, one query; its `Id=` and `MainPID=` lines. */
export function systemdProgramQuery(unit: string, o: { systemctl?: string; timeoutMs?: number } = {}): Promise<ProgramQuery> {
  return new Promise((resolve) => {
    execFile(o.systemctl ?? "/usr/bin/systemctl", ["--user", "show", "--property=Id", "--property=MainPID", "--", unit], { timeout: o.timeoutMs ?? PROGRAM_QUERY_MS, killSignal: "SIGKILL", encoding: "utf8" }, (e, stdout) => {
      if (e) { resolve({ ok: false, why: queryFailed(e) }); return; }
      resolve(parseSystemdShow(String(stdout)));
    });
  });
}

/** The lines `Id=<id>` and `MainPID=<pid>` of systemctl show, each once; else a failed query. */
export function parseSystemdShow(text: string): ProgramQuery {
  let id: string | null = null, pid: number | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("Id=")) { if (id !== null) return { ok: false, why: "the service manager's answer has no shape of its own" }; id = line.slice(3); }
    else if (line.startsWith("MainPID=")) {
      const v = line.slice(8);
      if (pid !== null || !/^[0-9]{1,10}$/.test(v) || !Number.isSafeInteger(Number(v))) return { ok: false, why: "the service manager's answer has no shape of its own" };
      pid = Number(v);
    }
  }
  if (id === null || id === "" || pid === null) return { ok: false, why: "the service manager's answer has no shape of its own" };
  return { ok: true, pid, id };
}

/** The Mac: the top-level `pid` line of `launchctl print gui/<uid>/<label>`; a job with no such line, or status 113, has no pid. */
export function launchdProgramQuery(label: string, o: { uid?: number; launchctl?: string; timeoutMs?: number } = {}): Promise<ProgramQuery> {
  const uid = o.uid ?? process.getuid?.() ?? -1;
  if (!LABEL_RE.test(label) || uid < 0) return Promise.resolve({ ok: false, why: "the label cannot be asked" });
  const target = `gui/${uid}/${label}`;
  return new Promise((resolve) => {
    execFile(o.launchctl ?? "/bin/launchctl", ["print", target], { timeout: o.timeoutMs ?? PROGRAM_QUERY_MS, killSignal: "SIGKILL", encoding: "utf8", maxBuffer: 4 << 20 }, (e, stdout) => {
      if (e && (e as { code?: unknown }).code === LAUNCHCTL_NO_JOB) { resolve({ ok: true, pid: 0, id: null }); return; }
      if (e) { resolve({ ok: false, why: queryFailed(e) }); return; }
      const job = parseLaunchctlPrint(String(stdout), target);
      resolve(job === null ? { ok: false, why: "the service manager's answer has no shape of its own" } : { ok: true, pid: job.pid, id: null });
    });
  });
}

/** The check's answer: admitted, or the refusal's status word, its 403 text and its reason for the log; `runs` is rule 1's read when the check reached the query. */
export type ProgramVerdict = { ok: true; runs: true } | { ok: false; word: ProgramWord; text: string; reason: string; runs?: boolean };

export type ProgramCheckDeps = {
  kind: ProgramKind;
  /** The relay's peer reader from its self-test, or why it failed. */
  reader: PeerReader | { failed: string };
  pidfd: { open: (pid: number) => number } | { failed: string };
  /** Rule 1's query of the item's unit or label. */
  query: (item: ProgramItem) => Promise<ProgramQuery>;
  /** The pids that the service manager names now for --daemon-unit and --service-unit (0 for none); null when a query fails. */
  ownPids: () => Promise<number[] | null>;
  /** The units or labels of --daemon-unit, --service-unit and --gateway-label (the reserved rule by name). */
  ownNames: readonly string[];
  /** The Mac's reads of a process (mac.ts, MacProcs), or why they failed. */
  mac?: { argv(pid: number): Buffer[] | null; exe(pid: number): Buffer | null } | { failed: string };
  /** Linux's reads of a process's command (tests only: in place of /proc). */
  linux?: { argv(pid: number): Buffer[] | null; exe(pid: number): Buffer | null };
  selfPid?: number;
  platform?: NodeJS.Platform;
};

const same = (bytes: Buffer, text: string) => bytes.equals(Buffer.from(text, "utf8"));

/** C12's check of a connection to `item`'s scope from `peer` (the relay's read at the accept). */
export function programCheck(d: ProgramCheckDeps): (item: ProgramItem, peer: Peer) => Promise<ProgramVerdict> {
  const self = d.selfPid ?? process.pid;
  const platform = d.platform ?? process.platform;
  return async (item, peer) => {
    const name = item.name;
    const no = (word: ProgramWord, text: string, reason: string, runs?: boolean): ProgramVerdict => ({ ok: false, word, text, reason, ...(runs !== undefined ? { runs } : {}) });
    const cannot = (why: string, runs?: boolean) => no("cannot_read", PROGRAM_TEXT.cannotRead(name, why), why, runs);
    const rule = (n: 1 | 2 | 3 | 4, word: ProgramWord, why: string, runs = true) => no(word, PROGRAM_TEXT.rule(name, n, why), `rule ${n}: ${why}`, runs);
    const own = (d.kind === "unit" ? item.unit : item.label) ?? "";
    // The reserved rule by name, with the item's own unit or label: before the query, so `runs` stays.
    if (reservedName(d.kind, own, d.ownNames)) return no("reserved", PROGRAM_TEXT.reservedName(name, own), `the reserved rule by name (${own})`);
    if (platform !== "linux" && platform !== "darwin") return cannot(`the check is not built for ${platform}`);
    if ("failed" in d.reader) return cannot(d.reader.failed);
    const reader = d.reader;
    const mac = platform === "darwin";
    if (mac) {
      if (!d.mac || "failed" in d.mac) return cannot(d.mac ? d.mac.failed : "no reader of a process's command line");
      if (reader.form !== "mac") return cannot("the peer reader is not the Mac's");
    } else {
      if ("failed" in d.pidfd) return cannot(d.pidfd.failed);
      if (reader.form !== "pidfd") return cannot("this kernel gives no pidfd of a peer (SO_PEERPIDFD)");
    }
    const reads = mac ? d.mac as { argv(pid: number): Buffer[] | null; exe(pid: number): Buffer | null } : d.linux ?? { argv: readCmdline, exe: readExe };
    // Rule 1's query; then the reserved rule by its Id and by its pid.
    const q = await d.query(item);
    if (!q.ok) return cannot(q.why);
    const runs = q.pid > 0;
    if (q.id !== null && reservedName(d.kind, q.id, d.ownNames)) return no("reserved", PROGRAM_TEXT.reservedName(name, q.id), `the reserved rule by name (${q.id})`, runs);
    const main = q.pid;
    // The reserved rule by pid comes before rules 1 to 4, so its query runs also for a program that does not run.
    const pids = await d.ownPids();
    if (pids === null) return cannot("the service manager's query of the daemon's or the service's own unit failed", runs);
    if (runs && (pids.includes(main) || main === self || ancestors(reader, self).has(main))) return no("reserved", PROGRAM_TEXT.reservedPid(name), "the reserved rule by pid", runs);
    // Rule 1: a pid, and on Linux a pidfd of it; its start time (on the Mac with its p_uniqueid).
    if (!runs) return rule(1, "not_running", PROGRAM_WHY.notRunning(name), false);
    let mainFd = -1;
    try {
      let mainProc: Proc | null;
      if (!mac) {
        mainFd = (d.pidfd as { open: (pid: number) => number }).open(main);
        if (mainFd < 0 || reader.fdinfoPid(mainFd) !== main) return rule(1, "cannot_read", PROGRAM_WHY.noPidfd);
      }
      mainProc = reader.proc(main);
      if (!mainProc || mainProc.state === "Z") return rule(1, "cannot_read", PROGRAM_WHY.noStart);
      // The peer at the accept: its pidfd (Linux), its start time.
      const before = reader.proc(peer.pid);
      const peerAlive = () => (mac ? sameProc(reader, peer.pid, before!.start, before!.ppid) : peer.pidfd !== null && reader.poll(peer.pidfd) === 0 && reader.fdinfoPid(peer.pidfd) === peer.pid);
      if (!before || before.state === "Z" || (mac ? peer.start === null || before.start !== peer.start : peer.pidfd === null) || !peerAlive()) return rule(4, "changed", PROGRAM_WHY.peerRead);
      const mainAlive = () => (mac ? sameProc(reader, main, mainProc!.start, mainProc!.ppid) : reader.poll(mainFd) === 0 && reader.fdinfoPid(mainFd) === main && sameProc(reader, main, mainProc!.start));
      // Rule 2: the walk from the peer reaches the program's process (its pid and start time; on the Mac its p_uniqueid).
      const walk = walkTo(reader, peer.pid, before, main, mainProc, self, mac);
      if (walk === "service") return rule(2, "service", PROGRAM_WHY.service);
      if (walk === "no") return rule(2, "not_in_tree", PROGRAM_WHY.notInTree);
      // Rule 3: the program's process (not the peer) runs the item's command.
      const exe = reads.exe(main), argv = reads.argv(main);
      if (exe === null || argv === null) {
        if (!mainAlive()) return rule(4, "changed", PROGRAM_WHY.pid);
        return rule(3, "command_changed", exe === null ? PROGRAM_WHY.exe : PROGRAM_WHY.argv);
      }
      if (!same(exe, item.exe)) return rule(3, "command_changed", PROGRAM_WHY.exe);
      if (argv.length !== item.argv.length || argv.some((a, i) => !same(a, item.argv[i]))) return rule(3, "command_changed", PROGRAM_WHY.argv);
      // Rule 4: the service manager names the same pid again; the peer and the program's process are the same processes.
      const again = await d.query(item);
      if (!again.ok || again.pid !== main) return rule(4, "changed", PROGRAM_WHY.pid);
      const after = reader.proc(peer.pid);
      if (!after || after.start !== before.start || after.ppid !== before.ppid || after.state === "Z" || !peerAlive()) return rule(4, "changed", PROGRAM_WHY.peer);
      // The Mac: the program's p_uniqueid is not later than the peer's (the control door's rule 4 on the Mac).
      if (mac && !(mainProc.order !== undefined && before.order !== undefined && mainProc.order <= before.order)) return rule(4, "changed", PROGRAM_WHY.peer);
      if (!mainAlive()) return rule(4, "changed", PROGRAM_WHY.pid);
      return { ok: true, runs: true };
    } finally {
      if (mainFd >= 0) reader.close(mainFd);
    }
  };
}

/** The process `pid` is still there with that start time (and that parent), and it is no zombie. */
function sameProc(reader: PeerReader, pid: number, start: number, ppid?: number): boolean {
  const p = reader.proc(pid);
  return p !== null && p.start === start && p.state !== "Z" && (ppid === undefined || p.ppid === ppid);
}

/** The service's own parents, up to pid 1 (the reserved rule by pid). */
function ancestors(reader: PeerReader, self: number): Set<number> {
  const out = new Set<number>();
  let pid = reader.proc(self)?.ppid ?? 0;
  for (let i = 0; i < ANCESTORS_MAX && pid > 0 && !out.has(pid); i++) {
    out.add(pid);
    if (pid === 1) break;
    pid = reader.proc(pid)?.ppid ?? 0;
  }
  return out;
}

/**
 * C11's walk with one root, the program's process: from the peer through its parents, at most MAX_HOPS parents; a parent
 * whose start time is later than its child's (on the Mac whose p_uniqueid is later) is no parent. A walk that starts at
 * the service's own pid, or reaches it, refuses.
 */
function walkTo(reader: PeerReader, from: number, first: Proc, main: number, root: Proc, self: number, mac: boolean): "ok" | "no" | "service" {
  let pid = from, child: Proc | null = null;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (pid === self) return "service";
    const p = hop === 0 ? first : reader.proc(pid);
    if (!p) return "no";
    if (child && orderOf(p) > orderOf(child)) return "no";
    if (pid === main && p.start === root.start && (!mac || p.order === root.order)) return "ok";
    if (pid === 1 || p.ppid === 0) return "no";
    child = p; pid = p.ppid;
  }
  return "no";
}
