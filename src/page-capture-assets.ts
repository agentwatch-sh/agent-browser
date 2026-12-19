// page-capture's asset setting, the allow file's `"assets": "public"` (the README, "PageCapture without agentwatch").
//
// - The cookie rule, measured on Chromium 156 with local servers (2026-12-18): with the content settings of cookiePrefs
//   no request to an off-list host carried a Cookie, also not a cookie that the list's page set with Domain= for its
//   parent domain; with none, a same-site off-list host got its own cookies and that Domain= cookie. Two ways that do
//   not work: Fetch.continueRequest with the Cookie header left out (Chrome adds cookies after the pause), and removing
//   Set-Cookie at the response stage (Fetch's paused response shows no Set-Cookie header).
// - Linux only: on the Mac the proxy's peer check reads the tree of a Chrome that the service holds (mac.ts,
//   macTreeTcpReader); this command holds none, so the proxy would refuse each of its connections.

import { mkdirSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { join } from "node:path";
import { UsageError } from "./errors.ts";
import type { AllowList, FetchNetwork } from "./page-fetch-cli.ts";
import { AddressProxy, proxyFlags } from "./service/blanket/proxy.ts";
import type { Resolve } from "./service/fetch/address.ts";
import { hostsOf } from "./service/fetch/fetch-list.ts";
import type { FetchAssets } from "./service/fetch/page-fetch.ts";

export type AssetCounts = { on: boolean; hosts: number; requests: number };
export const ASSETS_OFF: AssetCounts = { on: false, hosts: 0, requests: 0 };

/** Tests only: a fake resolver and system, and the proxy's connect to a checked address (a local server in place of a public one). */
export type AssetDeps = { resolve?: Resolve; platform?: NodeJS.Platform; connect?: (address: string, port: number) => Socket };

export function cookiePrefs(hosts: readonly string[]): Record<string, unknown> {
  return { profile: { default_content_setting_values: { cookies: 2 }, content_settings: { exceptions: { cookies: Object.fromEntries(hosts.map((h) => [`https://${h}:443,*`, { setting: 1 }])) } } } };
}

export class AssetNetwork implements FetchNetwork {
  private readonly list: ReadonlySet<string>;
  private readonly passed = new Set<string>();
  /** The hosts of this run's off-list sockets, dotless; never a list host. */
  private readonly denied = new Set<string>();
  private requests = 0;
  private closed = false;
  private readonly proxy: AddressProxy;
  readonly assets: FetchAssets;

  constructor(list: AllowList, log: (l: string) => void, deps: AssetDeps = {}) {
    this.list = new Set(hostsOf(list.entries));
    this.proxy = new AddressProxy({ log, prefix: "page-capture", hosts: (h, port) => this.serves(h, port), ...(deps.resolve ? { resolve: deps.resolve } : {}), ...(deps.connect ? { connect: deps.connect } : {}) });
    this.assets = {
      pass: (host) => {
        const h = bare(host);
        if (this.denied.has(dotless(h))) return false;
        this.requests++;
        if (!this.list.has(h)) this.passed.add(h);
        return true;
      },
      // A list host's socket cannot be refused without the page's own host: the fetch ends, and the proxy serves none.
      socket: (host) => {
        const h = host === null ? null : dotless(bare(host));
        if (h === null || this.list.has(h)) { this.closed = true; return "end"; }
        this.denied.add(h);
        return "blocked";
      },
    };
  }

  serves(host: string, port: number): boolean {
    if (this.closed || port !== 443) return false;
    const h = bare(host);
    if (this.denied.has(dotless(h))) return false;
    return this.list.has(h) || this.passed.has(h);
  }

  async start(profile: string): Promise<string[]> {
    mkdirSync(join(profile, "Default"), { mode: 0o700 });
    writeFileSync(join(profile, "Default", "Preferences"), JSON.stringify(cookiePrefs([...this.list])), { mode: 0o600, flag: "wx" });
    return proxyFlags(await this.proxy.start());
  }

  stop(): Promise<void> { return this.proxy.stop(); }

  counts(): AssetCounts { return { on: true, hosts: this.passed.size, requests: this.requests }; }
}

const bare = (host: string) => host.toLowerCase().replace(/^\[(.*)\]$/, "$1");
/** A name with and without its final dot is one host for the denied set (the list's entries have none). */
const dotless = (h: string) => (h.endsWith(".") ? h.slice(0, -1) : h);

export function assetNetwork(list: AllowList, log: (l: string) => void, deps: AssetDeps = {}): AssetNetwork | null {
  if (list.assets !== "public") return null;
  if ((deps.platform ?? process.platform) !== "linux") throw new UsageError(`--allow-file: the allow file's "assets" setting works only on Linux (page-capture's address proxy knows Chrome's connections by /proc/net/tcp); leave the key out on this system`);
  return new AssetNetwork(list, log, deps);
}
