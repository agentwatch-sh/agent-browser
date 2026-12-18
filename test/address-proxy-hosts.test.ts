// The address proxy's `hosts` option (src/service/blanket/proxy.ts; page-capture's asset setting names the hosts that its
// proxy serves): a real proxy on 127.0.0.1 with a fake resolver, a fake /proc/net/tcp and a connect hook to a local
// upstream. The blanket Chrome's proxy, which has no such option, serves every host that the address rule passes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, createServer, Socket, type AddressInfo } from "node:net";
import { AddressProxy, REPLY } from "../src/service/blanket/proxy.ts";

const UID = 4242;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function rig(hosts?: (host: string, port: number) => boolean) {
  const upstream = createServer((s) => { s.on("error", () => {}); s.end("upstream"); });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const clients = new Set<Socket>();
  const logs: string[] = [], lookups: string[] = [], dials: string[] = [], asked: string[] = [];
  const names: Record<string, string[]> = { "pages.example.test": ["203.0.113.10"], "img.assets.test": ["203.0.113.21"], "ads.example.test": ["203.0.113.13"], "inside.assets.test": ["10.0.0.5"] };
  const proxy: AddressProxy = new AddressProxy({
    log: (l) => logs.push(l), prefix: hosts ? "page-capture" : "blanket", system: "linux", uid: UID, ownAddresses: () => ["127.0.0.1"],
    resolve: async (h) => { lookups.push(h); const a = names[h]; if (!a) throw new Error("ENOTFOUND"); return a; },
    tcp: () => [...clients].filter((c) => !c.destroyed && c.localPort !== undefined).map((c) => ({ local: `127.0.0.1:${c.localPort}`, remote: `127.0.0.1:${proxy.port()}`, uid: UID, inode: 1 })),
    connect: (address, port) => { dials.push(`${address} ${port}`); return connect({ host: "127.0.0.1", port: (upstream.address() as AddressInfo).port }); },
    ...(hosts ? { hosts: (h: string, p: number) => { asked.push(`${h} ${p}`); return hosts(h, p); } } : {}),
  });
  const port = await proxy.start();
  const via = async (host: string, to = 443): Promise<number | null> => {
    const s = new Socket();
    clients.add(s);
    let got = Buffer.alloc(0), closed = false;
    s.on("data", (d: Buffer) => { got = Buffer.concat([got, d]); });
    s.on("error", () => {});
    s.on("close", () => { closed = true; clients.delete(s); });
    await new Promise<void>((res) => s.connect(port, "127.0.0.1", () => res()));
    s.write(Buffer.concat([Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length]), Buffer.from(host, "latin1"), Buffer.from([to >> 8, to & 255])]));
    for (const end = Date.now() + 2_000; got.length < 12 && !closed && Date.now() < end;) await sleep(5);
    s.destroy();
    return got.length >= 4 ? got[3] : null;
  };
  const close = async () => { await proxy.stop(); await new Promise<void>((r) => upstream.close(() => r())); };
  return { proxy, via, logs, lookups, dials, asked, close };
}

test("a proxy with hosts serves only the hosts and ports that it names: another host or port gets 02 before any lookup or connect, and its log line names no host; a named host still gets the address rule", async () => {
  const served = new Set(["pages.example.test", "img.assets.test", "inside.assets.test"]);
  const r = await rig((h, p) => p === 443 && served.has(h));
  try {
    assert.equal(await r.via("pages.example.test"), REPLY.ok);
    assert.equal(await r.via("img.assets.test"), REPLY.ok);
    assert.deepEqual([r.lookups, r.dials], [["pages.example.test", "img.assets.test"], ["203.0.113.10 443", "203.0.113.21 443"]]);
    assert.equal(await r.via("ads.example.test"), REPLY.notAllowed);
    assert.equal(await r.via("img.assets.test", 8443), REPLY.notAllowed);
    assert.equal(await r.via("203.0.113.13"), REPLY.notAllowed);
    assert.deepEqual([r.lookups.length, r.dials.length], [2, 2], "no lookup and no connect for a host that it does not serve");
    assert.equal(await r.via("inside.assets.test"), REPLY.notAllowed, "a served host with a private address");
    assert.deepEqual(r.asked, ["pages.example.test 443", "img.assets.test 443", "ads.example.test 443", "img.assets.test 8443", "203.0.113.13 443", "inside.assets.test 443"]);
    const refusals = r.logs.filter((l) => l.includes("refused"));
    assert.deepEqual(refusals.slice(0, 3), Array(3).fill("page-capture: the address proxy refused a connection: its host is not one that this proxy serves"));
    assert.ok(!r.logs.some((l) => /ads\.example|203\.0\.113\.13|img\.assets/.test(l)), r.logs.join("\n"));
    assert.deepEqual([r.proxy.counts().passed, r.proxy.counts().refused], [2, 4]);
  } finally { await r.close(); }
});

test("the blanket default: a proxy with no hosts serves every host that the address rule passes, on any port", async () => {
  const r = await rig();
  try {
    for (const [h, p] of [["pages.example.test", 443], ["ads.example.test", 443], ["img.assets.test", 8443], ["203.0.113.13", 80]] as const) assert.equal(await r.via(h, p), REPLY.ok, `${h} ${p}`);
    assert.equal(await r.via("inside.assets.test"), REPLY.notAllowed, "the address rule");
    assert.deepEqual(r.asked, []);
    assert.ok(!r.logs.some((l) => l.includes("not one that this proxy serves")));
  } finally { await r.close(); }
});
