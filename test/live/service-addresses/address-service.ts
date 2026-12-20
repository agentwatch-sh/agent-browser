// The service of the addresses' real-Chromium test (test/addresses-chromium.test.ts starts it). It does not run
// src/service/main.ts: it calls startService (src/service/service.ts) itself, with options built as main.ts builds them
// for `agent-browser service --test` (the temp folders, testOwner, the test source of Google Chrome with its pinned
// receiver, the test's displays, the native link next to the control door), with no MCP port, no stored sign-ins and no
// card pay, and with the test-only seams of the repo profiles that no CLI flag sets:
// - the profiles' address proxy's resolver: the test name loop.test (RFC 6761: never a public name) gives 127.0.0.1,
//   the test's local server; every other name has no address, so no request of the run reaches a public site;
// - the profiles' layer 1 address check: loop.test passes (so only the address proxy judges it); every other name goes
//   through the address rule with the test resolver.
// As in --test, the test is the service's "daemon" (its parent), and the folders are the test's temp folders.
// Start it with node --disable-sigusr1. Never run it by hand.
//
//   node --disable-sigusr1 test/live/service-addresses/address-service.ts <run> <state> <tools> <lists> <first display> <last display> <source.json>

import { join } from "node:path";
import { checkHost } from "../../../src/service/fetch/address.ts";
import { linkSocketFor, testChromeSource } from "../../../src/service/main.ts";
import { startService } from "../../../src/service/service.ts";
import { GoogleChromeTools } from "../../../src/service/unit/google-chrome.ts";
import { testOwner } from "../../../src/service/unit/owner.ts";
import { unitPaths } from "../../../src/service/unit/paths.ts";

const [run, stateDir, toolsDir, lists, firstArg, lastArg, sourceFile] = process.argv.slice(2);
if (!run || !/^\d+$/.test(firstArg ?? "") || !/^\d+$/.test(lastArg ?? "") || !sourceFile) {
  process.stderr.write("usage: address-service.ts <run> <state> <tools> <lists> <first display> <last display> <source.json> (the test starts it)\n");
  process.exit(2);
}
const log = (l: string) => process.stderr.write(`${l}\n`);
const NAMES: Record<string, string[]> = { "loop.test": ["127.0.0.1"] };
const resolve = async (host: string): Promise<string[]> => {
  const all = NAMES[host.toLowerCase().replace(/\.+$/, "")];
  if (!all) throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  return all;
};
const paths = unitPaths(stateDir, toolsDir);
const controlDoor = join(run, "control.sock");
const s = await startService({
  agentDoor: join(run, "cdp.sock"), controlDoor, daemonUnit: "agentwatch.service", daemonCommand: join(run, "..", "daemon-command.json"), log,
  mainPid: async () => process.ppid,
  lists: { listsFolder: lists, stateFolder: paths.state },
  unit: {
    paths, owner: testOwner(), tools: new GoogleChromeTools({ tools: paths.tools, source: testChromeSource(sourceFile), log }),
    part: { unit: { displays: { first: Number(firstArg), last: Number(lastArg) } } },
  },
  link: { socket: linkSocketFor(controlDoor) },
  profiles: {
    addressCheck: async (host) => { if (host === "loop.test") return null; const r = await checkHost(host, resolve); return r.ok ? null : r.why; },
    proxy: { resolve },
  },
});
await new Promise<void>((r) => { process.once("SIGTERM", () => r()); process.once("SIGINT", () => r()); });
await s.stop();
process.exit(0);
