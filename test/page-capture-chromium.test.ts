// `agent-browser page-capture` with a real Chromium (/usr/bin/chromium, headless, its own profile) on a local HTTPS page.
// The allow file needs https on the default port, so the test's launch maps the list's host to the local server's port
// (--host-resolver-rules) and trusts the test's own certificate by its key's hash (--ignore-certificate-errors-spki-list,
// as test/live/parity/probe.ts does); the fake resolver gives the host a public test address for the address rule.
// Every other host stays NOTFOUND, so no test opens a public site.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { createServer } from "node:https";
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
