const LISTENS = "blanket: the address proxy listens";
const STOPPED = "blanket: the address proxy stopped";

const countOf = (text: string, line: string) => text.split("\n").filter((l) => l.startsWith(line)).length;

export function proxyCountBeforeUse(serviceErr: string, didSetup: boolean): { ok: boolean; detail: string } {
  const listens = countOf(serviceErr, LISTENS);
  const stopped = countOf(serviceErr, STOPPED);
  const want = didSetup ? 1 : 0;
  return { ok: listens === want && stopped === want, detail: `${listens} listens, ${stopped} stopped; expected ${want} and ${want}` };
}
