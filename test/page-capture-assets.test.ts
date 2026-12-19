// page-capture's asset setting through the command (src/page-capture-assets.ts, src/page-capture-cli.ts), on the fake
// browser of test/page-fetch-fake-browser.ts: the allow file's key, the address proxy's start, its hosts and its stop
// around Chrome, Chrome's flags and the new profile's cookie rules, the output, and page-fetch's reading of the same
// file. The proxy is real (127.0.0.1); its connect goes to a local server. Every host here is a test value.

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, Socket, type AddressInfo } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { AssetNetwork, cookiePrefs } from "../src/page-capture-assets.ts";
import { runPageCaptureCommand, type PageCaptureDeps } from "../src/page-capture-cli.ts";
import { runPageFetchCommand, type Launched } from "../src/page-fetch-cli.ts";
import { parseAllowFileText } from "../src/service/fetch/fetch-list.ts";
import { FakeBrowser } from "./page-fetch-fake-browser.ts";
import { tempDir } from "./temp-dirs.ts";

const URL1 = "https://pages.example.test/docs/a-page?token=test-query-value";
const RESOLVE = async (name: string) => { const h = name.toLowerCase(); return h.endsWith(".example.test") || h.endsWith(".assets.test") ? ["203.0.113.10"] : Promise.reject(new Error("ENOTFOUND")); };
const ALLOW = ["pages.example.test/docs", "cdn.example.test"];
const LINUX = process.platform === "linux" ? false : "the proxy's peer check reads /proc/net/tcp";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function allowFile(body: unknown): string {
  const file = join(tempDir("ab-page-capture-assets-allow-"), "support-fetch.json");
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  chmodSync(file, 0o600);
  return file;
}
const PNG = (() => {
  const chunk = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length, 0); h.write(type, 4, "latin1"); return Buffer.concat([h, body, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1280, 0); ihdr.writeUInt32BE(900, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
})();
/** The fake browser with the page's layout and Chrome's screenshot; `onCapture` runs at the capture (the page's requests have run). */
class CaptureBrowser extends FakeBrowser {
  onCapture: () => Promise<void> | void = () => {};
  async send(method: string, params: any = {}, sessionId?: string): Promise<any> {
    if (method === "Page.captureScreenshot") { this.sent.push({ method, params, sessionId }); await this.onCapture(); return { data: PNG.toString("base64") }; }
    if (method === "Page.getLayoutMetrics") { this.sent.push({ method, params, sessionId }); return { cssContentSize: { height: 900 } }; }
    return super.send(method, params, sessionId);
  }
}

/** One command's world: the fake browser, the launches with the profile's Preferences at the launch, and a local upstream for the proxy's connects. */
async function rig() {
  const browser = new CaptureBrowser();
  const tmp = tempDir("ab-page-capture-assets-tmp-");
  const launches: { args: string[]; prefs: string | null }[] = [];
  const dials: string[] = [];
  const upstream = createServer((s) => { s.on("error", () => {}); s.end("upstream"); });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const deps: PageCaptureDeps = {
    tmp, resolve: RESOLVE, exit: () => {}, platform: "linux",
    limits: { readyMs: 1_500, wholeMs: 4_000, settleMs: 40, quietMs: 10, endMs: 600, receiverMs: 200, goneMs: 150 },
    connect: (address, port) => { dials.push(`${address} ${port}`); return connect({ host: "127.0.0.1", port: (upstream.address() as AddressInfo).port }); },
    launch: async (o): Promise<Launched> => {
      const profile = o.args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length);
      let prefs: string | null = null;
      try { prefs = readFileSync(join(profile, "Default", "Preferences"), "utf8"); } catch {}
      launches.push({ args: o.args, prefs });
      return { cdp: browser, close: async () => {} };
    },
  };
  const out = tempDir("ab-page-capture-assets-out-");
  const close = () => new Promise<void>((r) => upstream.close(() => r()));
  return { browser, deps, tmp, shot: join(out, "page.png"), launches, dials, close };
}
type Rig = Awaited<ReturnType<typeof rig>>;
async function run(r: Rig, file: string, o: { json?: boolean; fetch?: boolean } = {}) {
  const out: string[] = [], err: string[] = [];
  const stdout = new PassThrough(), stderr = new PassThrough();
  stdout.on("data", (d) => out.push(String(d)));
  stderr.on("data", (d) => err.push(String(d)));
  const values: Record<string, string | boolean> = { "allow-file": file, ...(o.fetch ? {} : { shot: r.shot }), ...(o.json ? { json: true } : {}) };
  const code = await (o.fetch ? runPageFetchCommand(values, [URL1], { stdout, stderr }, r.deps) : runPageCaptureCommand(values, [URL1], { stdout, stderr }, r.deps));
  return { code, out: out.join(""), err: err.join("") };
}
const portOf = (args: string[]) => Number(/^--proxy-server=socks5:\/\/127\.0\.0\.1:(\d+)$/.exec(args.find((a) => a.startsWith("--proxy-server=")) ?? "")?.[1]);

/** One SOCKS5 CONNECT to the proxy on `port`: the reply's code, or null when the connection closed with none. */
async function socks(port: number, host: string, to = 443): Promise<number | null> {
  const s = new Socket();
  let got = Buffer.alloc(0), closed = false;
  s.on("data", (d: Buffer) => { got = Buffer.concat([got, d]); });
  s.on("error", () => {});
  s.on("close", () => { closed = true; });
  await new Promise<void>((res, rej) => { s.once("error", rej); s.connect(port, "127.0.0.1", () => res()); });
  s.write(Buffer.concat([Buffer.from([5, 1, 0]), Buffer.from([5, 1, 0, 3, host.length]), Buffer.from(host, "latin1"), Buffer.from([to >> 8, to & 255])]));
  for (const end = Date.now() + 3_000; got.length < 12 && !closed && Date.now() < end;) await sleep(5);
  s.destroy();
  return got.length >= 4 ? got[3] : null;
}
const refused = (port: number) => new Promise<boolean>((res) => { const s = connect({ host: "127.0.0.1", port }); s.once("connect", () => { s.destroy(); res(false); }); s.once("error", () => res(true)); });

test("the allow file's key: absent is off, \"public\" is on; any other value or type is refused, and the reason never echoes it", () => {
  assert.deepEqual(parseAllowFileText(JSON.stringify({ allow: ALLOW })), { entries: ["cdn.example.test", "pages.example.test/docs"], assets: null });
  assert.deepEqual(parseAllowFileText(JSON.stringify({ allow: ALLOW, assets: "public" })), { entries: ["cdn.example.test", "pages.example.test/docs"], assets: "public" });
  for (const v of ["Public", "PUBLIC", " public", "all", "test-secret-value", "", true, false, null, 1, 0, ["public"], { public: true }]) {
    assert.throws(() => parseAllowFileText(JSON.stringify({ allow: ALLOW, assets: v })), (e: Error & { reason?: string }) => {
      assert.equal(e.reason, 'the value of "assets" in the allow file is refused: the only value is "public" (or leave the key out)', JSON.stringify(v));
      return !e.reason!.includes("test-secret-value") && !e.reason!.includes("Public") && !e.reason!.includes("PUBLIC");
    }, JSON.stringify(v));
  }
});

test("page-capture with no key: as before (Chrome's --no-proxy-server and the list's resolver rule, no Preferences file, an off-list image fails), and the JSON says assets off; the text has no Assets line", async () => {
  const r = await rig();
  try {
    r.browser.requests = [{ url: "https://img.assets.test/a.png", type: "Image" }];
    const a = await run(r, allowFile({ allow: ALLOW }), { json: true });
    assert.equal(a.code, 0, a.out + a.err);
    const d = JSON.parse(a.out);
    assert.deepEqual(d.assets, { on: false, hosts: 0, requests: 0 });
    assert.equal(d.blocked, 1);
    assert.equal(r.browser.answers.get("https://img.assets.test/a.png"), "fail");
    const args = r.launches[0].args;
    assert.ok(args.includes("--no-proxy-server") && args.includes("--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE cdn.example.test, EXCLUDE pages.example.test"), args.join(" "));
    assert.ok(!args.some((a) => a.startsWith("--proxy-server")));
    assert.equal(r.launches[0].prefs, null);
    assert.ok(!a.err.includes("address proxy"), "no proxy");
    const t = await rig();
    const b = await run(t, allowFile({ allow: ALLOW }));
    assert.equal(b.code, 0, b.out + b.err);
    assert.ok(!b.out.includes("Assets:"));
    await t.close();
  } finally { await r.close(); }
});

test("page-capture and page-fetch refuse a file with a bad value before Chrome starts (exit 2, usage); page-fetch takes \"public\" and ignores it: no proxy, an off-list image fails, and its JSON has no assets key", async () => {
  for (const fetch of [false, true]) {
    for (const v of ["all", null, true, ["public"]]) {
      const r = await rig();
      const a = await run(r, allowFile({ allow: ALLOW, assets: v }), { json: true, fetch });
      assert.equal(a.code, 2, `${fetch} ${JSON.stringify(v)}: ${a.out}`);
      assert.deepEqual(JSON.parse(a.out), { ok: false, code: "usage", message: '--allow-file: the value of "assets" in the allow file is refused: the only value is "public" (or leave the key out)' });
      assert.equal(r.launches.length, 0);
      assert.deepEqual(readdirSync(r.deps.tmp!), []);
      await r.close();
    }
  }
  const r = await rig();
  try {
    r.browser.requests = [{ url: "https://img.assets.test/a.png", type: "Image" }];
    const a = await run(r, allowFile({ allow: ALLOW, assets: "public" }), { json: true, fetch: true });
    assert.equal(a.code, 0, a.out + a.err);
    const d = JSON.parse(a.out);
    assert.ok(!("assets" in d));
    assert.equal(d.blocked, 1);
    assert.equal(r.browser.answers.get("https://img.assets.test/a.png"), "fail");
    assert.ok(r.launches[0].args.includes("--no-proxy-server"));
    assert.equal(r.launches[0].prefs, null);
  } finally { await r.close(); }
});

test("off Linux the setting is refused with exit 2 before Chrome starts; the same file without the key runs", async () => {
  for (const platform of ["darwin", "win32"] as const) {
    const r = await rig();
    r.deps.platform = platform;
    const a = await run(r, allowFile({ allow: ALLOW, assets: "public" }));
    assert.equal(a.code, 2, a.out + a.err);
    assert.match(a.err, /^agent-browser: --allow-file: the allow file's "assets" setting works only on Linux/);
    assert.equal(r.launches.length, 0);
    assert.deepEqual(readdirSync(r.deps.tmp!), []);
    const b = await run(r, allowFile({ allow: ALLOW }));
    assert.equal(b.code, 0, b.out + b.err);
    await r.close();
  }
});

test("page-capture with \"public\": Chrome gets the proxy's flags and a resolver rule that resolves no host, the profile blocks cookies except for the list's hosts; the assets pass and the rest fails; the proxy serves the list's hosts and the passed ones on 443 only, and it stops with Chrome; JSON and text count the assets", { skip: LINUX }, async () => {
  const r = await rig();
  try {
    r.browser.requests = [
      { url: "https://img.assets.test/a.png", type: "Image" }, { url: "https://css.assets.test/s.css", type: "Stylesheet" }, { url: "https://fonts.assets.test/f.woff2", type: "Font" },
      { url: "https://js.assets.test/a.js", type: "Script" }, { url: "https://img.assets.test/b.png", type: "Image" }, { url: "https://pages.example.test/static/logo.png", type: "Image" },
      { url: "https://ads.example.test/x.json", type: "XHR" }, { url: "https://img.assets.test/c.png", type: "Image", method: "POST" }, { url: "https://inside.example.test/p.png", type: "Image" },
    ];
    r.deps.resolve = async (h) => (h === "inside.example.test" ? ["10.0.0.7"] : RESOLVE(h));
    const replies: Record<string, number | null> = {};
    let port = 0;
    r.browser.onCapture = async () => {
      port = portOf(r.launches[0].args);
      for (const [k, h, p] of [["list", "pages.example.test", 443], ["list2", "cdn.example.test", 443], ["passed", "img.assets.test", 443], ["passedUpper", "IMG.Assets.Test", 443], ["passed8443", "img.assets.test", 8443],
        ["list80", "pages.example.test", 80], ["other", "ads.example.test", 443], ["failed", "inside.example.test", 443], ["literal", "203.0.113.10", 443]] as const) replies[k] = await socks(port, h, p);
    };
    const a = await run(r, allowFile({ allow: ALLOW, assets: "public" }), { json: true });
    assert.equal(a.code, 0, a.out + a.err);
    const d = JSON.parse(a.out);
    assert.deepEqual(d.assets, { on: true, hosts: 4, requests: 6 }, "the list's host off its path counts as a request, not as another host");
    assert.equal(d.blocked, 3);
    assert.deepEqual(Object.keys(d).slice(-3), ["checkPage", "shot", "assets"]);
    const ans = (u: string) => r.browser.answers.get(u);
    assert.deepEqual(["a.png", "b.png"].map((p) => ans(`https://img.assets.test/${p}`)), ["continue", "continue"]);
    assert.deepEqual([ans("https://css.assets.test/s.css"), ans("https://fonts.assets.test/f.woff2"), ans("https://js.assets.test/a.js"), ans("https://pages.example.test/static/logo.png")], ["continue", "continue", "continue", "continue"]);
    assert.deepEqual([ans("https://ads.example.test/x.json"), ans("https://img.assets.test/c.png"), ans("https://inside.example.test/p.png")], ["fail", "fail", "fail"]);
    // Chrome's flags: the proxy's, and no host that Chrome resolves itself.
    const args = r.launches[0].args;
    assert.ok(port > 0, args.join(" "));
    for (const f of [`--proxy-server=socks5://127.0.0.1:${port}`, "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--disable-quic", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]) assert.ok(args.includes(f), f);
    assert.ok(!args.includes("--no-proxy-server"));
    assert.equal(args.filter((x) => x.startsWith("--host-resolver-rules=")).length, 1);
    // The cookie rules were in the profile before Chrome started.
    assert.deepEqual(JSON.parse(r.launches[0].prefs!), cookiePrefs(["cdn.example.test", "pages.example.test"]));
    assert.deepEqual(cookiePrefs(["cdn.example.test", "pages.example.test"]), { profile: { default_content_setting_values: { cookies: 2 }, content_settings: { exceptions: { cookies: { "https://cdn.example.test:443,*": { setting: 1 }, "https://pages.example.test:443,*": { setting: 1 } } } } } });
    // The proxy served the list's hosts and the passed host on 443, and nothing else (02); the address rule still ran.
    assert.deepEqual(replies, { list: 0, list2: 0, passed: 0, passedUpper: 0, passed8443: 2, list80: 2, other: 2, failed: 2, literal: 2 });
    assert.deepEqual(r.dials, ["203.0.113.10 443", "203.0.113.10 443", "203.0.113.10 443", "203.0.113.10 443"]);
    assert.match(a.err, /\npage-capture: the address proxy listens on 127\.0\.0\.1:\d+\n/);
    assert.match(a.err, /\npage-capture: the address proxy refused a connection: its host is not one that this proxy serves\n/);
    assert.match(a.err, /\npage-capture: the address proxy stopped \(4 connection\(s\) passed, 5 refused\)\n/);
    assert.ok(!/ads\.example\.test|inside\.example|img\.assets/.test(a.err.replace(/^page-fetch: scope .*$/m, "")), "the proxy's lines name no host");
    assert.equal(await refused(port), true, "nothing listens after the command");
    assert.deepEqual(readdirSync(r.deps.tmp!), [], "the profile folder is gone");
    const t = await rig();
    t.browser.requests = r.browser.requests;
    t.deps.resolve = r.deps.resolve;
    const b = await run(t, allowFile({ allow: ALLOW, assets: "public" }));
    assert.equal(b.code, 0, b.out + b.err);
    assert.match(b.out, /\nShot: .* \(1280x900 pixels, \d+ bytes\)\nAssets: 6 requests from 4 other hosts\n$/);
    await t.close();
  } finally { await r.close(); }
});

test("page-capture with \"public\": an off-list socket to a host off the list counts as blocked and the capture goes on (exit 0, the PNG); from then on the proxy refuses that host, which served an asset before, and its later asset fails; the list's hosts stay served", { skip: LINUX }, async () => {
  const r = await rig();
  try {
    r.browser.requests = [{ url: "https://img.assets.test/a.png", type: "Image" }, { url: "wss://img.assets.test/live", session: "socket" }, { url: "https://img.assets.test/b.png", type: "Image" }, { url: "https://css.assets.test/s.css", type: "Stylesheet" }];
    const replies: Record<string, number | null> = {};
    r.browser.onCapture = async () => {
      const port = portOf(r.launches[0].args);
      for (const [k, h] of [["denied", "img.assets.test"], ["other", "css.assets.test"], ["list", "pages.example.test"]] as const) replies[k] = await socks(port, h);
    };
    const a = await run(r, allowFile({ allow: ALLOW, assets: "public" }), { json: true });
    assert.equal(a.code, 0, a.out + a.err);
    const d = JSON.parse(a.out);
    assert.equal(d.blocked, 2, "the socket and the later image");
    assert.deepEqual(d.assets, { on: true, hosts: 2, requests: 2 }, "the denied host served an asset before, so it stays counted");
    assert.equal(d.shot.width, 1280);
    const ans = (u: string) => r.browser.answers.get(u);
    assert.deepEqual([ans("https://img.assets.test/a.png"), ans("https://img.assets.test/b.png"), ans("https://css.assets.test/s.css")], ["continue", "fail", "continue"]);
    assert.deepEqual(replies, { denied: 2, other: 0, list: 0 });
    assert.match(a.err, /^page-fetch: scope page-capture, .*, result ok, .*, 1 websockets, 2 blocked by the fetch list$/m);
    assert.equal(await refused(portOf(r.launches[0].args)), true, "the proxy stops");
  } finally { await r.close(); }
});

test("page-capture with \"public\": an off-list socket to a host on the list (here outside its path entry) ends the fetch (exit 1, refused) as before, and the proxy serves no host from then on; the proxy stops", { skip: LINUX }, async () => {
  const r = await rig();
  try {
    r.browser.requests = [{ url: "https://img.assets.test/a.png", type: "Image" }, { url: "wss://pages.example.test/live", session: "socket" }];
    const a = await run(r, allowFile({ allow: ALLOW, assets: "public" }), { json: true });
    assert.equal(a.code, 1, a.out + a.err);
    assert.deepEqual(JSON.parse(a.out), { ok: false, code: "refused", message: "Not fetched (refused): The page opened a connection to an address that is not on the fetch list in support-fetch.json." });
    assert.equal(r.browser.answers.get("https://img.assets.test/a.png"), "continue");
    assert.equal(await refused(portOf(r.launches[0].args)), true);
  } finally { await r.close(); }
});

test("AssetNetwork's proxy rule: a passed host is served until an off-list socket to it denies it, also in another spelling (case, brackets, a final dot); a denied host's asset no longer passes and is not counted; a socket to a list host or with no host ends the run, and then no host is served", () => {
  const n = new AssetNetwork({ entries: ALLOW, name: "x.json", assets: "public" }, () => {});
  assert.deepEqual([n.assets.pass("img.assets.test"), n.assets.pass("[2001:db8::5]"), n.assets.pass("203.0.113.21")], [true, true, true]);
  assert.deepEqual([n.serves("pages.example.test", 443), n.serves("img.assets.test", 443), n.serves("[2001:db8::5]", 443), n.serves("2001:db8::5", 443), n.serves("203.0.113.21", 443), n.serves("ads.example.test", 443)], [true, true, true, true, true, false]);
  assert.deepEqual([n.assets.socket("IMG.Assets.Test."), n.assets.socket("2001:db8::5"), n.assets.socket("203.0.113.21"), n.assets.socket("ads.example.test")], ["blocked", "blocked", "blocked", "blocked"]);
  for (const h of ["img.assets.test", "IMG.assets.test", "img.assets.test.", "[2001:db8::5]", "2001:db8::5", "203.0.113.21", "ads.example.test"]) assert.equal(n.serves(h, 443), false, h);
  assert.deepEqual([n.assets.pass("img.assets.test"), n.assets.pass("img.assets.test."), n.assets.pass("ads.example.test"), n.assets.pass("[2001:db8::5]")], [false, false, false, false]);
  assert.deepEqual([n.serves("pages.example.test", 443), n.serves("cdn.example.test", 443)], [true, true], "the list's hosts stay served");
  assert.equal(n.assets.pass("css.assets.test"), true);
  assert.deepEqual(n.counts(), { on: true, hosts: 4, requests: 4 }, "the three denied hosts that passed before stay counted; the denied passes are not");
  assert.equal(n.assets.socket("PAGES.example.test."), "end");
  assert.deepEqual([n.serves("pages.example.test", 443), n.serves("cdn.example.test", 443), n.serves("css.assets.test", 443)], [false, false, false], "after a list host's socket: no host");
  const m = new AssetNetwork({ entries: ALLOW, name: "x.json", assets: "public" }, () => {});
  assert.equal(m.assets.socket(null), "end");
  assert.equal(m.serves("pages.example.test", 443), false);
});
