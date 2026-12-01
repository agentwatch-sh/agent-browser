export const LISTENS = "blanket: the address proxy listens";
export const STOPPED = "blanket: the address proxy stopped";

// serviceMain on darwin stamps each line with its UTC time (src/service/main.ts, stampedLog).
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z /;

const countOf = (text: string, line: string) => text.split("\n").filter((l) => l.replace(STAMP, "").startsWith(line)).length;

export function proxyCountBeforeUse(serviceErr: string, didSetup: boolean): { ok: boolean; detail: string } {
  const listens = countOf(serviceErr, LISTENS);
  const stopped = countOf(serviceErr, STOPPED);
  const want = didSetup ? 1 : 0;
  return { ok: listens === want && stopped === want, detail: `${listens} listens, ${stopped} stopped; expected ${want} and ${want}` };
}
