// `agent-browser page-capture` with a real Chromium (/usr/bin/chromium, headless, its own profile) on a local HTTPS page.
// The allow file needs https on the default port, so the test's launch maps the list's host to the local server's port
// (--host-resolver-rules) and trusts the test's own certificate by its key's hash (--ignore-certificate-errors-spki-list,
// as test/live/parity/probe.ts does); the fake resolver gives the host a public test address for the address rule.
// Every other host stays NOTFOUND, so no test opens a public site. The asset setting's tests go through the command's
// address proxy instead: the fake resolver's public test addresses reach the local servers by the proxy's test-only
// connect, and every other host gets no connect.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { createServer } from "node:https";
import { connect as netConnect } from "node:net";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { runPageCaptureCommand } from "../src/page-capture-cli.ts";
import { launchChrome, type Launched } from "../src/page-fetch-cli.ts";
import { pngPixels } from "../src/record.ts";
import { tempDir } from "./temp-dirs.ts";

const CHROMIUM = "/usr/bin/chromium";
const OPENSSL = (() => { try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const HOST = "pages.example.test";

test("page-capture with a real Chromium: a local page on the list gives a PNG of 1280 px by the page's height, mode 0600; the image of another host is blocked; a taller page is cut at --max-height; no Chromium of the run is left", { skip: !existsSync(CHROMIUM) ? `no ${CHROMIUM}` : !OPENSSL ? "no openssl" : false, timeout: 120_000 }, async () => {
  const dir = tempDir("ab-pc-");
  writeFileSync(join(dir, "req.cnf"), `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\n`);
  // The test's own key and certificate, on standard output only (no key file).
  const both = execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", join(dir, "req.cnf"), "-keyout", "-"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  const block = (name: string) => both.slice(both.indexOf(`-----BEGIN ${name}-----`), both.indexOf(`-----END ${name}-----`) + `-----END ${name}-----`.length);
  const cert = block("CERTIFICATE");
  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  const seen: string[] = [];
  const server = createServer({ key: block("PRIVATE KEY"), cert }, (req, res) => {
    seen.push(req.url ?? "");
    const u = new URL(req.url ?? "/", `https://${HOST}`);
    if (u.pathname === "/docs/dot.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64"));
      return;
    }
    const height = u.pathname === "/docs/tall" ? 20_000 : 3_000;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><title>A local test page</title><style>html,body,h1,p{margin:0}#top{height:1000px;background:rgb(200,30,40)}#rest{height:${height - 1000}px;background:rgb(20,90,200)}</style>
<div id=top><h1>A local test page</h1><p>${"The text of the local test page. ".repeat(20)}</p><img src="/docs/dot.png" width=10 height=10><img src="https://ads.example.test/x.png" width=10 height=10></div><div id=rest></div>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const list = join(dir, "allow.json");
  writeFileSync(list, JSON.stringify({ allow: [`${HOST}/docs`] }));
  chmodSync(list, 0o600);
  const launched: Launched[] = [];
  const deps = {
    resolve: async (h: string) => (h === HOST ? ["203.0.113.10"] : Promise.reject(new Error("ENOTFOUND"))),
    launch: async (o: { chrome: string; args: string[]; home: string; log: (l: string) => void }) => {
      const args = o.args.map((a) => (a.startsWith("--host-resolver-rules=") ? `--host-resolver-rules=MAP ${HOST} 127.0.0.1:${port}, MAP * ~NOTFOUND` : a));
      args.splice(args.length - 1, 0, `--ignore-certificate-errors-spki-list=${spki}`);
      const l = await launchChrome({ ...o, args });
      launched.push(l);
      return l;
    },
  };
  const capture = async (path: string, shot: string, more: string[] = []) => {
    const out: string[] = [], err: string[] = [];
    const stdout = new PassThrough(), stderr = new PassThrough();
    stdout.on("data", (d) => out.push(String(d)));
    stderr.on("data", (d) => err.push(String(d)));
    const values: Record<string, string | boolean> = { "allow-file": list, shot, json: true };
    for (let i = 0; i < more.length; i += 2) values[more[i].slice(2)] = more[i + 1];
    const code = await runPageCaptureCommand(values, [`https://${HOST}${path}`], { stdout, stderr }, deps);
    const profile = /^page-fetch: profile (.+)$/m.exec(err.join(""))?.[1];
    return { code, doc: JSON.parse(out.join("")), err: err.join(""), profile };
  };
  try {
    const shot = join(dir, "page.png");
    const a = await capture("/docs/page", shot);
    assert.equal(a.code, 0, JSON.stringify(a.doc) + a.err);
    assert.deepEqual([a.doc.kind, a.doc.status, a.doc.checkPage, a.doc.title], ["html", 200, false, "A local test page"]);
    assert.ok(a.doc.blocked >= 1, "the image of another host is blocked");
    assert.ok(seen.includes("/docs/dot.png"), "the image on the list loads");
    assert.deepEqual(a.doc.shot, { path: shot, bytes: statSync(shot).size, width: 1280, height: 3000, cut: false });
    assert.equal(statSync(shot).mode & 0o777, 0o600);
    const px = pngPixels(readFileSync(shot));
    assert.deepEqual([px.width, px.height], [1280, 3000]);
    const at = (x: number, y: number) => [...px.data.subarray((y * px.width + x) * px.channels, (y * px.width + x) * px.channels + 3)];
    assert.deepEqual([at(1270, 900), at(1279, 2900)], [[200, 30, 40], [20, 90, 200]], "the page at the full width, to its end");
    const tall = join(dir, "tall.png");
    const b = await capture("/docs/tall", tall, ["--max-height", "5000"]);
    assert.equal(b.code, 0, JSON.stringify(b.doc) + b.err);
    assert.deepEqual([b.doc.shot.width, b.doc.shot.height, b.doc.shot.cut], [1280, 5000, true]);
    assert.equal(statSync(tall).mode & 0o777, 0o600);
    for (const p of [a.profile, b.profile]) {
      assert.ok(p && !existsSync(p), `the profile folder ${p} is gone`);
      let left = "";
      try { left = execFileSync("pgrep", ["-f", p], { encoding: "utf8" }); } catch {}
      assert.equal(left, "", "no Chromium of the run is left");
    }
  } finally {
    for (const l of launched) await l.close();
    server.closeAllConnections();
    server.close();
  }
});

test("page-capture with the allow file's asset setting and a real Chromium: page A on the list takes its stylesheet, font, image and script from host B off the list, through the command's address proxy; the PNG shows B's style and script, and B saw those four GETs only, none with a cookie, while A's next request carried A's own and parent-domain cookies; with no setting the page is unstyled and B saw nothing", { skip: !existsSync(CHROMIUM) ? `no ${CHROMIUM}` : !OPENSSL ? "no openssl" : process.platform !== "linux" ? "Linux only" : false, timeout: 180_000 }, async () => {
  const B = "cdn.example.test";
  const dir = tempDir("ab-pc-assets-");
  writeFileSync(join(dir, "req.cnf"), `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST},DNS:${B}\n`);
  const both = execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", join(dir, "req.cnf"), "-keyout", "-"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  const block = (name: string) => both.slice(both.indexOf(`-----BEGIN ${name}-----`), both.indexOf(`-----END ${name}-----`) + `-----END ${name}-----`.length);
  const cert = block("CERTIFICATE"), key = block("PRIVATE KEY");
  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  // Page A sets a cookie of its own and one for the parent domain, and each answer of B sets its own: with no cookie rule
  // A's parent-domain cookie and B's own would reach B.
  const seenA: string[] = [];
  const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const a = createServer({ key, cert }, (req, res) => {
    seenA.push(`${req.method} ${req.url} ${req.headers.cookie ?? "no cookie"}`);
    if (req.url === "/docs/dot.png") { res.writeHead(200, { "content-type": "image/png" }); res.end(DOT); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": ["own=1; Path=/; Secure; SameSite=None", "site=1; Domain=example.test; Path=/; Secure; SameSite=None"] });
    res.end(`<!doctype html><meta charset=utf-8><title>A styled test page</title><link rel=stylesheet href="https://${B}/site.css"><script src="https://${B}/app.js"></script>
<style>html,body,div{margin:0}#top{height:600px}#rest{height:400px}</style><div id=top>A styled test page <img src="https://${B}/logo.png" width=10 height=10><img src="/docs/dot.png" width=10 height=10></div><div id=rest></div>
<script>fetch("https://${B}/api.json").catch(()=>{});navigator.sendBeacon("https://${B}/beacon","x");const x=new XMLHttpRequest();x.open("POST","https://${B}/post");x.send("y");</script>`);
  });
  const seenB: string[] = [];
  const b = createServer({ key, cert }, (req, res) => {
    seenB.push(`${req.method} ${req.url} ${req.headers.cookie ?? "no cookie"}`);
    const cookie = { "set-cookie": `b${(req.url ?? "").replace(/\W/g, "")}=1; Path=/; Secure; SameSite=None`, "access-control-allow-origin": `https://${HOST}` };
    const body: Record<string, [string, string | Buffer]> = {
      "/site.css": ["text/css", `#top{background:rgb(10,160,90);font-family:T}@font-face{font-family:T;src:url(https://${B}/t.woff2)}`],
      "/app.js": ["text/javascript", `document.addEventListener("DOMContentLoaded",()=>{document.getElementById("rest").style.background="rgb(200,100,20)"});`],
      "/logo.png": ["image/png", DOT],
      "/t.woff2": ["font/woff2", Buffer.alloc(16)],
    };
    const hit = body[req.url ?? ""];
    res.writeHead(hit ? 200 : 404, { ...cookie, ...(hit ? { "content-type": hit[0] } : {}) });
    res.end(hit?.[1] ?? "");
  });
  const ports: Record<string, number> = {};
  for (const [n, s] of [["a", a], ["b", b]] as const) { await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); ports[n] = (s.address() as { port: number }).port; }
  const ADDRESSES: Record<string, string> = { [HOST]: "203.0.113.10", [B]: "203.0.113.20" };
  const launched: Launched[] = [];
  const capture = async (assets: boolean) => {
    const list = join(dir, `allow-${assets}.json`);
    writeFileSync(list, JSON.stringify({ allow: [`${HOST}/docs`], ...(assets ? { assets: "public" } : {}) }));
    chmodSync(list, 0o600);
    const deps = {
      resolve: async (h: string) => (ADDRESSES[h] ? [ADDRESSES[h]] : Promise.reject(new Error("ENOTFOUND"))),
      // The proxy's test-only connect: each public test address is a local server.
      connect: (address: string, port: number) => netConnect({ host: "127.0.0.1", port: port === 443 && address === "203.0.113.10" ? ports.a : port === 443 && address === "203.0.113.20" ? ports.b : 9 }),
      launch: async (o: { chrome: string; args: string[]; home: string; log: (l: string) => void }) => {
        const args = assets ? [...o.args] : o.args.map((x) => (x.startsWith("--host-resolver-rules=") ? `--host-resolver-rules=MAP ${HOST} 127.0.0.1:${ports.a}, MAP * ~NOTFOUND` : x));
        args.splice(args.length - 1, 0, `--ignore-certificate-errors-spki-list=${spki}`);
        const l = await launchChrome({ ...o, args });
        launched.push(l);
        return l;
      },
    };
    const out: string[] = [], err: string[] = [];
    const stdout = new PassThrough(), stderr = new PassThrough();
    stdout.on("data", (d) => out.push(String(d)));
    stderr.on("data", (d) => err.push(String(d)));
    const shot = join(dir, `page-${assets}.png`);
    const code = await runPageCaptureCommand({ "allow-file": list, shot, json: true }, [`https://${HOST}/docs/styled`], { stdout, stderr }, deps);
    const profile = /^page-fetch: profile (.+)$/m.exec(err.join(""))?.[1];
    return { code, doc: JSON.parse(out.join("")), err: err.join(""), shot, profile };
  };
  try {
    const on = await capture(true);
    assert.equal(on.code, 0, JSON.stringify(on.doc) + on.err);
    // Chromium 156 pauses the font's request twice in the guard, and B's server sees one GET of it.
    assert.deepEqual([on.doc.assets.on, on.doc.assets.hosts, on.doc.assets.requests >= 4], [true, 1, true], JSON.stringify(on.doc.assets));
    assert.ok(on.doc.blocked >= 3, "the fetch, the beacon and the POST fail");
    assert.deepEqual([...seenB].sort(), ["GET /app.js no cookie", "GET /logo.png no cookie", "GET /site.css no cookie", "GET /t.woff2 no cookie"], seenB.join(" | "));
    // A's own cookies work: Chrome kept both (also the parent-domain one, which B never got), and A's next request carried them.
    assert.equal(seenA[0], "GET /docs/styled no cookie", seenA.join(" | "));
    const dot = seenA.find((l) => l.startsWith("GET /docs/dot.png "));
    assert.deepEqual(dot?.slice("GET /docs/dot.png ".length).split("; ").sort(), ["own=1", "site=1"], seenA.join(" | "));
    const px = pngPixels(readFileSync(on.shot));
    const at = (p: typeof px, x: number, y: number) => [...p.data.subarray((y * p.width + x) * p.channels, (y * p.width + x) * p.channels + 3)];
    assert.deepEqual([at(px, 1270, 300), at(px, 1270, 800)], [[10, 160, 90], [200, 100, 20]], "B's stylesheet and B's script");
    assert.match(on.err, /\npage-capture: the address proxy stopped \(\d+ connection\(s\) passed, \d+ refused\)\n/);
    seenB.length = 0;
    seenA.length = 0;
    const off = await capture(false);
    assert.equal(off.code, 0, JSON.stringify(off.doc) + off.err);
    assert.deepEqual(off.doc.assets, { on: false, hosts: 0, requests: 0 });
    assert.deepEqual(seenB, [], "B saw nothing");
    const plain = pngPixels(readFileSync(off.shot));
    assert.deepEqual([at(plain, 1270, 300), at(plain, 1270, 800)], [[255, 255, 255], [255, 255, 255]], "unstyled");
    for (const p of [on.profile, off.profile]) {
      assert.ok(p && !existsSync(p), `the profile folder ${p} is gone`);
      let left = "";
      try { left = execFileSync("pgrep", ["-f", p], { encoding: "utf8" }); } catch {}
      assert.equal(left, "", "no Chromium of the run is left");
    }
  } finally {
    for (const l of launched) await l.close();
    for (const s of [a, b]) { s.closeAllConnections(); s.close(); }
  }
});

test("page-capture with the asset setting and a real Chromium: a page on the list opens a WebSocket to host C off the list, which no asset named: the capture exits 0 with a PNG, blocked counts the socket, and C saw no connection; a socket to host B, whose image passed, denies B: B's later image fails, and a second socket to B, 400 ms after the first, gets no connection to B", { skip: !existsSync(CHROMIUM) ? `no ${CHROMIUM}` : !OPENSSL ? "no openssl" : process.platform !== "linux" ? "Linux only" : false, timeout: 180_000 }, async () => {
  const B = "cdn.example.test", C = "chat.example.test";
  const dir = tempDir("ab-pc-socket-");
  writeFileSync(join(dir, "req.cnf"), `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST},DNS:${B},DNS:${C}\n`);
  const both = execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-config", join(dir, "req.cnf"), "-keyout", "-"], { stdio: ["ignore", "pipe", "ignore"] }).toString();
  const block = (name: string) => both.slice(both.indexOf(`-----BEGIN ${name}-----`), both.indexOf(`-----END ${name}-----`) + `-----END ${name}-----`.length);
  const cert = block("CERTIFICATE"), key = block("PRIVATE KEY");
  const spki = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  const DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");
  const pages: Record<string, string> = {
    "/docs/chat": `<script>const s=new WebSocket("wss://${C}/live");s.onerror=()=>{};</script>`,
    "/docs/passed": `<img id=logo src="https://${B}/logo.png" width=10 height=10><script>document.getElementById("logo").onload=()=>{new WebSocket("wss://${B}/live1").onerror=()=>{};setTimeout(()=>{new WebSocket("wss://${B}/live2").onerror=()=>{};const i=new Image();i.src="https://${B}/late.png";document.body.append(i);},400);};</script>`,
  };
  const a = createServer({ key, cert }, (req, res) => {
    if (!pages[req.url ?? ""]) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset=utf-8><title>A socket test page</title><style>html,body{margin:0}#top{height:900px;background:rgb(10,160,90)}</style><div id=top>A socket test page</div>${pages[req.url ?? ""]}`);
  });
  const seen: Record<string, string[]> = { b: [], c: [] };
  const upstream = (n: "b" | "c") => {
    const s = createServer({ key, cert }, (req, res) => {
      seen[n].push(`${req.method} ${req.url}`);
      if (req.url === "/logo.png") { res.writeHead(200, { "content-type": "image/png" }); res.end(DOT); return; }
      res.writeHead(404); res.end();
    });
    s.on("connection", () => seen[n].push("connection"));
    s.on("upgrade", (req, socket) => { seen[n].push(`upgrade ${req.url}`); socket.destroy(); });
    return s;
  };
  const b = upstream("b"), c = upstream("c");
  const ports: Record<string, number> = {};
  for (const [n, s] of [["a", a], ["b", b], ["c", c]] as const) { await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); ports[n] = (s.address() as { port: number }).port; }
  const ADDRESSES: Record<string, string> = { [HOST]: "203.0.113.10", [B]: "203.0.113.20", [C]: "203.0.113.30" };
  const LOCAL: Record<string, number> = { "203.0.113.10": ports.a, "203.0.113.20": ports.b, "203.0.113.30": ports.c };
  const list = join(dir, "allow.json");
  writeFileSync(list, JSON.stringify({ allow: [HOST], assets: "public" }));
  chmodSync(list, 0o600);
  const launched: Launched[] = [];
  const dials: string[] = [];
  const deps = {
    resolve: async (h: string) => (ADDRESSES[h] ? [ADDRESSES[h]] : Promise.reject(new Error("ENOTFOUND"))),
    connect: (address: string, port: number) => { dials.push(address); return netConnect({ host: "127.0.0.1", port: port === 443 && LOCAL[address] ? LOCAL[address] : 9 }); },
    launch: async (o: { chrome: string; args: string[]; home: string; log: (l: string) => void }) => {
      const args = [...o.args];
      args.splice(args.length - 1, 0, `--ignore-certificate-errors-spki-list=${spki}`);
      const l = await launchChrome({ ...o, args });
      launched.push(l);
      return l;
    },
  };
  const capture = async (path: string) => {
    const out: string[] = [], err: string[] = [];
    const stdout = new PassThrough(), stderr = new PassThrough();
    stdout.on("data", (d) => out.push(String(d)));
    stderr.on("data", (d) => err.push(String(d)));
    const shot = join(dir, `${path.replace(/\W/g, "-")}.png`);
    const code = await runPageCaptureCommand({ "allow-file": list, shot, json: true }, [`https://${HOST}${path}`], { stdout, stderr }, deps);
    const profile = /^page-fetch: profile (.+)$/m.exec(err.join(""))?.[1];
    return { code, doc: JSON.parse(out.join("")), err: err.join(""), shot, profile };
  };
  try {
    const chat = await capture("/docs/chat");
    assert.equal(chat.code, 0, JSON.stringify(chat.doc) + chat.err);
    assert.equal(chat.doc.blocked, 1, "the socket");
    assert.match(chat.err, /^page-fetch: scope page-capture, .*, result ok, .*, 1 websockets, 1 blocked by the fetch list$/m);
    assert.deepEqual(chat.doc.assets, { on: true, hosts: 0, requests: 0 });
    assert.deepEqual(seen.c, [], "C saw no connection");
    assert.ok(!dials.includes(ADDRESSES[C]), dials.join(" "));
    const px = pngPixels(readFileSync(chat.shot));
    assert.deepEqual([px.width, px.height], [1280, 900]);
    assert.deepEqual([...px.data.subarray((300 * px.width + 1270) * px.channels, (300 * px.width + 1270) * px.channels + 3)], [10, 160, 90]);

    const passed = await capture("/docs/passed");
    assert.equal(passed.code, 0, JSON.stringify(passed.doc) + passed.err);
    assert.equal(passed.doc.blocked, 3, "the two sockets and the late image");
    assert.match(passed.err, /, 2 websockets, 3 blocked by the fetch list$/m);
    assert.deepEqual(passed.doc.assets, { on: true, hosts: 1, requests: 1 }, "B served its image before the socket");
    assert.ok(seen.b.includes("GET /logo.png"), seen.b.join(" | "));
    assert.ok(!seen.b.includes("GET /late.png"), seen.b.join(" | "));
    // Measured on Chromium 156 (2026-12-19): the denial came 10 to 23 ms before the proxy's check of the first socket's
    // connect, but nothing guarantees that order (the README's known gap), so only the second socket is asserted.
    assert.ok(!seen.b.includes("upgrade /live2"), `the proxy refuses B after the first socket: ${seen.b.join(" | ")}`);
    assert.deepEqual(seen.c, []);
    for (const p of [chat.profile, passed.profile]) {
      assert.ok(p && !existsSync(p), `the profile folder ${p} is gone`);
      let left = "";
      try { left = execFileSync("pgrep", ["-f", p], { encoding: "utf8" }); } catch {}
      assert.equal(left, "", "no Chromium of the run is left");
    }
  } finally {
    for (const l of launched) await l.close();
    for (const s of [a, b, c]) { s.closeAllConnections(); s.close(); }
  }
});
