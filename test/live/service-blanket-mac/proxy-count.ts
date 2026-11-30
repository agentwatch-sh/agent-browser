const LISTENS = "blanket: the address proxy listens";
const STOPPED = "blanket: the address proxy stopped";

const countOf = (text: string, line: string) => text.split(line).length - 1;

/** Before the blanket scope's first use: only the set-up's closed proxy may have listened, and it has stopped (board ab-4wh.20). */
export function proxyCountBeforeUse(serviceErr: string, didSetup: boolean): { ok: boolean; detail: string } {
  const listens = countOf(serviceErr, LISTENS);
  const stopped = countOf(serviceErr, STOPPED);
  const want = didSetup ? 1 : 0;
  return { ok: listens === want && stopped === want, detail: `${listens} listens, ${stopped} stopped; expected ${want} and ${want}` };
}
