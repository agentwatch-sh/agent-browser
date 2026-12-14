// The programs' texts (C12, "Who connects to a program's scope" and "The programs"): the refusals of the check, the
// program's 503s, the operator's sentences, the removal's answers and the status's words.

/** The status's word of a refusal (C12, the status: `last_refusal`), in the order of the checks. */
export const PROGRAM_WORDS = ["busy", "reserved", "not_running", "cannot_read", "not_in_tree", "service", "command_changed", "changed", "no_profiles", "removing", "no_list", "lease", "held", "not_ready", "cap"] as const;
export type ProgramWord = (typeof PROGRAM_WORDS)[number];

export const PROGRAM_TEXT = {
  reservedName: (name: string, id: string) => `The agent door admits no connection to the scope of the program ${name}: its job or unit ${id} is agentwatch's or the agent browser's.`,
  reservedPid: (name: string) => `The agent door admits no connection to the scope of the program ${name}: its process is agentwatch's daemon, the agent browser's service or a process that the service runs under.`,
  rule: (name: string, n: 1 | 2 | 3 | 4, reason: string) => `The agent door admits only the program ${name} and the processes that it starts: rule ${n} failed (${reason}).`,
  cannotRead: (name: string, reason: string) => `The agent door cannot read the program that connects (${reason}), so it admits no connection to the scope of the program ${name}.`,
  noProfiles: "The agent browser serves no program on this box: a program needs per-repo profiles (browser.max_profiles).",
  removing: (name: string) => `The agent browser cannot serve the program ${name} yet: the removal of its old profile is not complete.`,
  busy: (name: string) => `The agent browser is busy with the checks of the program ${name}; try again in a moment.`,
} as const;

/** The reasons of rules 1 to 4 (C12, who connects to a program's scope). */
export const PROGRAM_WHY = {
  notRunning: (name: string) => `the program ${name} does not run now`,
  noPidfd: "the service cannot hold a pidfd of the program's pid",
  noStart: "the service cannot read the start time of the program's pid",
  notInTree: "it is not the program's process or a process that it started",
  service: "it is the service itself or a process that the service started",
  exe: "the program's executable changed since the operator's approval",
  argv: "the program's command line changed since the operator's approval",
  peer: "the peer changed during the check",
  peerRead: "the service cannot read the peer and hold its pidfd",
  pid: "the program's pid changed during the check",
  item: "the program's item changed during the check",
} as const;

/** The operator's sentences (C12, the list; the removal). */
export const PROGRAM_SENTENCE = {
  listFile: (name: string, list: string) => `The program ${name} has no list: the list file ${list}.json has its list name.`,
  listUsed: (name: string, list: string) => `The program ${name} has no list: a session or a remote item uses its list name ${list}.`,
  removing: (key: string, reason: string) => `The profile ${key} of a removed program is not all deleted: ${reason}.`,
} as const;

/** program_remove's answers (C12, the removal). */
export const REMOVE_TEXT = {
  notWritten: (key: string, reason: string) => `The profile ${key} of the program was not removed: ${reason}.`,
  left: (key: string, reason: string) => `The profile ${key} of the program was not all removed: ${reason}; its key stays reserved, and the service tries again at its next start, at the next program_remove and at each set_sessions that names it.`,
} as const;

/** The send to a program's profile (C12, the send to a program's profile): the reasons in `The sign-in for <domain> was not sent: <reason>.` */
export const SEND_WHY = {
  none: (name: string) => `the program ${name} takes no sign-in`,
  site: (name: string) => `the program ${name} does not use that site`,
} as const;
