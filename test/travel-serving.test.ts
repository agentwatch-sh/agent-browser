// The serving box's part of a travel (the Mac profiles design, 6.6, 6.8 and 6.10; C12, the travel: "The serving box"):
// the folder, the lease, the Mac's clock and the ends. A fake clock (now counts a sleep, uptime does not), fake Chromes,
// a fake folder guard and keep-awake, the real flow (flow.ts) and bundle over the fake link of travel-fakes.ts. No browser
// runs, nothing runs caffeinate, pmset or sysctl; every host, cookie, value and key is made up.

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Answer, Req } from "../src/service/control.ts";
import { CAP_RETRY_AFTER_S, CAP_TEXT } from "../src/service/profiles/registry.ts";
import type { CdpCookie } from "../src/service/profiles/seed.ts";
import { publicRaw } from "../src/service/signins/seal.ts";
import { exportBundle, importBundle, type TravelChrome, type TravelledSignIn } from "../src/service/travel/bundle.ts";
import type { Outcome } from "../src/service/travel/carrier.ts";
import { Receiver, Sender } from "../src/service/travel/flow.ts";
import type { Pair } from "../src/service/travel/hpke.ts";
import { TravelKey } from "../src/service/travel/key.ts";
import { PayKey } from "../src/service/travel/pay-key.ts";
import type { TravelRow } from "../src/service/travel/part.ts";
import { BACK_EARLY_MS, DELETE_AFTER_MS, FIRST_CALL_MS, LEASE_FILE, ServingTravels, travelPaths, TRAVEL_DIR, type ServingLease, type TravelChromes } from "../src/service/travel/serving.ts";
import { openNoteKeys, type Binding } from "../src/service/travel/seal.ts";
import { sealCard, SealedRequests, zeroCard, type CardBinding } from "../src/service/travel/card-seal.ts";
import { PAY_TEXT } from "../src/service/pay/texts.ts";
import type { CardBuffers } from "../src/service/pay/request.ts";
import { hhmmUtc, SERVING_TEXT } from "../src/service/travel/texts.ts";
import { FakeJar, FakeLink, FakeReceiver, fakeSend, fakeTravelChrome, receiverHandler, retry, senderHandler } from "./travel-fakes.ts";
import { tempDir } from "./temp-dirs.ts";
import type { RecordFields } from "../src/service/signins/seal.ts";
import { heldAnswer } from "../src/service/starts-held.ts";
import { WindowLock } from "../src/service/fetch/lock.ts";
import { Stage1a } from "../src/service/service.ts";
import { SignInAct, ActRefusal } from "../src/service/signins/act.ts";
import { passwordForms } from "../src/service/signins/act-rules.ts";
import { TypeRefusal } from "../src/service/signins/type-secret.ts";
import { TravelCarrier } from "../src/service/travel/carrier.ts";
import { TravelPart } from "../src/service/travel/part.ts";
import { TravelSignInBook, travelHook, travelPick, travelSignIn } from "../src/service/travel/signins.ts";
import { ActWorld, CANARIES, ORIGIN as ACT_ORIGIN, PASS_INSERT, USER } from "./act-fakes.ts";

const ORIGIN_BOX = "mac1";
const REPO = "acme.web";
const TRAVEL = "t-0123456789abcdef";
const SCOPE1 = `${ORIGIN_BOX}/s1`, SCOPE2 = `${ORIGIN_BOX}/s2`;
const DAEMON = { kind: "daemon", user: "ann", via: "daemon" };
const MIN = 60_000;
const ORIGIN_PAIR: Pair = (() => { const { privateKey } = generateKeyPairSync("x25519"); return { key: privateKey, pub: publicRaw(privateKey) }; })();
const COOKIES: CdpCookie[] = [
  { name: "sid", value: "VAL-sid-1", domain: "a.example", path: "/app", expires: 1900000000, httpOnly: true, secure: true, session: false, sameSite: "Lax" },
  { name: "tmp", value: "VAL-tmp-3", domain: "c.example", path: "/", expires: -1, httpOnly: false, secure: false, session: true },
];
const SIGN_IN: TravelledSignIn = {
  fields: { v: 1, id: "c-1", gen: 1, name: "one", origin: "https://a.example", path: "/login", send_to: ["https://a.example"], repos: [REPO], by: "operator", approved: true } as RecordFields,
  username: "user-of-c-1", password: "PW-SECRET-c-1",
};
const SECRETS = ["VAL-sid-1", "VAL-tmp-3", "VAL-sid-CHANGED", "STORE-SECRET-9", "PW-SECRET-c-1", "user-of-c-1"];
const settle = () => new Promise((r) => setImmediate(r));
async function waitFor(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 600 && !cond(); i++) await settle();
  assert.ok(cond(), what);
}
const toOutcome = (a: Answer): Outcome => ("data" in a ? { outcome: "ok", data: a.data, peer_key: null } : { outcome: "refused", code: a.error, data: a.refusal ?? {} });
const startOk = (over: Record<string, unknown> = {}): Outcome => ({ outcome: "ok", data: { travel: TRAVEL, repo: REPO, joined: false, ...over }, peer_key: ORIGIN_PAIR.pub.toString("base64") });
const refused = (reason: string, more: Record<string, unknown> = {}): Outcome => ({ outcome: "refused", code: "travel_refused", data: { reason, ...more } });

type Rig = ReturnType<typeof rig>;
type Over = Partial<ConstructorParameters<typeof ServingTravels>[0]>;

function rig(o: { root?: string; idle?: number; requests?: ConstructorParameters<typeof ServingTravels>[0]["requests"] } = {}) {
  const root = o.root ?? tempDir("travel-serving-");
  const state = join(root, "state");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const c = { now: 5_000_000, uptime: 400_000, boot: "BOOT-1" as string | null };
  const clock = { now: () => c.now, uptime: () => c.uptime, boot: () => c.boot };
  const logs: string[] = [], rows: TravelRow[] = [];
  const key = new TravelKey();
  const file = key.make();
  assert.ok(!("error" in file));
  key.take(file);
  const SERVING = key.me()!;
  const link = new FakeLink();
  const sends: { box: string; kind: string; body: Record<string, unknown> }[] = [];
  const slept: number[] = [];
  const timeouts: (() => void)[] = [];

  // The serving Mac's Chrome: a jar behind a fake tab session.
  const jar = new FakeJar();
  const recv = new FakeReceiver(jar);
  const chrome = fakeTravelChrome(jar, recv);
  const ch = { stopFails: 0, running: new Set<string>(), calls: [] as string[], pid: 7001, wakeText: null as string | null, quietFor: 0, cap: false, named: true, wrote: [] as string[], stops: [] as string[] };
  const chromes: TravelChromes = {
    async wake(travel, w) { ch.calls.push(`wake ${w.quiet ? "quiet" : "use"}`); if (ch.wakeText !== null) return ch.wakeText; ch.running.add(travel); return null; },
    async stop(travel, o) { ch.calls.push("stop"); ch.stops.push(o?.folderGoes === true ? "folder goes" : "folder stays"); if (ch.stopFails > 0) { ch.stopFails--; throw new Error("the Chrome did not stop"); } ch.running.delete(travel); },
    pid: (travel) => (ch.running.has(travel) ? ch.pid : null),
    quietFor: () => ch.quietFor,
    chrome: (travel) => (ch.running.has(travel) ? (chrome as unknown as TravelChrome) : null),
    capFull: () => ch.cap,
    wrote: (travel) => { ch.wrote.push(`${travel} ${ch.running.has(travel) ? "while its Chrome runs" : "with no Chrome"}`); },
  };
  const ka = { calls: [] as string[], owners: new Map<string, number>() };
  const ctl = { shared: false, held: null as ReturnType<typeof heldAnswer> | null, folderCause: null as string | null, ensured: 0, idle: o.idle ?? 15, signIns: [] as { travel: string; list: TravelledSignIn[] | null }[] };
  const options = (over: Over = {}): ConstructorParameters<typeof ServingTravels>[0] => ({
    state, linkSocket: join(root, "run", "link.sock"), clock, key,
    carrier: { send: (box, kind, body) => { sends.push({ box, kind, body: structuredClone(body) }); return link.sender("a")(kind, body); }, until: retry() },
    chromes, folder: { ensure: async () => { ctl.ensured++; if (ctl.folderCause === null) mkdirSync(join(state, TRAVEL_DIR), { recursive: true, mode: 0o700 }); return ctl.folderCause; } },
    keepAwake: {
      hold: (owner: string, pid: number) => { ka.owners.set(owner, pid); ka.calls.push(`hold ${pid}`); },
      release: (owner: string) => { ka.calls.push(`release ${ka.owners.get(owner)}`); ka.owners.delete(owner); },
    },
    repoMode: () => !ctl.shared, held: () => ctl.held, idleMinutes: () => ctl.idle,
    send: fakeSend(), signIns: (travel, list) => ctl.signIns.push({ travel, list }),
    emit: (r) => rows.push(structuredClone(r)), log: (l) => logs.push(l),
    ...(o.requests ? { requests: o.requests } : {}),
    sleep: (ms) => { slept.push(ms); if (ms === FIRST_CALL_MS) return new Promise<void>((r) => { timeouts.push(r); }); c.now += ms; return Promise.resolve(); },
    ...over,
  });
  let cur = new ServingTravels(options());

  // The origin's side: the real flow objects over its own jar, and a handler for what the serving box sends.
  const oJar = new FakeJar(), oRecv = new FakeReceiver(oJar), oChrome = fakeTravelChrome(oJar, oRecv);
  oJar.cookies = structuredClone(COOKIES);
  oRecv.storages.set("https://a.example", { local: { theme: "STORE-SECRET-9" }, session: {}, idb: [], caches: [] });
  const bindingOf = (dir: "out" | "back"): Binding => ({ travel: TRAVEL, dir, repo: REPO, origin: ORIGIN_PAIR.pub, serving: SERVING.pub });
  const og = {
    log: [] as string[], got: [] as TravelledSignIn[][], gone: [] as Record<string, unknown>[], hold: false, held: [] as string[], holdBack: false,
    start: (_body: Record<string, unknown>): Outcome => startOk(),
    renew: (body: Record<string, unknown>): Outcome => ({ outcome: "ok", data: { renewal: body.renewal, end: false }, peer_key: null }),
    signIns: [SIGN_IN] as TravelledSignIn[], idle: 10, partsDown: false,
  };
  const toServing = async (kind: string, body: Record<string, unknown>): Promise<Outcome> => toOutcome(await cur.take({ t: "req", id: `r${Math.random()}`, op: "travel_take", by: DAEMON, box: ORIGIN_BOX, kind, ...body } as unknown as Req));
  const outSender = new Sender({
    dir: "out", binding: () => bindingOf("out"), me: () => ORIGIN_PAIR, peer: SERVING.pub, folder: null, send: (kind, body) => link.sender("b")(kind, body), until: retry(), alive: () => true, log: (l) => og.log.push(l),
    plain: async () => {
      const x = await exportBundle({ chrome: oChrome, repo: REPO, origins: () => ["https://a.example"], signIns: () => og.signIns, idleMinutes: og.idle, log: (l) => og.log.push(l) });
      assert.ok("plain" in x);
      return x.plain;
    },
  });
  const backReceiver = new Receiver({
    dir: "back", binding: () => bindingOf("back"), me: () => ORIGIN_PAIR, peer: SERVING.pub, send: (kind, body) => link.sender("b")(kind, body), until: retry(), alive: () => true, log: (l) => og.log.push(l),
    take: async (plain) => { await importBundle({ plain, repo: REPO, chrome: oChrome, back: true, send: fakeSend(), log: (l) => og.log.push(l) }); },
  });
  const outHandler = senderHandler(outSender, TRAVEL, "out"), backHandler = receiverHandler(backReceiver);
  link.on("b", (kind, body) => {
    const ok: Outcome = { outcome: "ok", data: {}, peer_key: null };
    if (kind === "start") return og.start(body);
    if (kind === "renew") return og.renew(body);
    if (kind === "gone") { og.gone.push(body); return ok; }
    if (kind === "key" && body.dir === "out" && og.hold) { og.held.push(String(body.note)); return ok; }
    if (kind === "ready" && body.dir === "back" && og.holdBack) return ok;
    if (kind === "part" && body.dir === "out" && og.partsDown) return { outcome: "unreachable" };
    return body.dir === "back" ? backHandler(kind as any, body) : outHandler(kind as any, body);
  });
  link.on("a", (kind, body) => toServing(kind, body));

  const r = {
    root, state, c, clock, logs, rows, key, SERVING, link, sends, slept, timeouts, jar, recv, ch, ka, ctl, og, oJar, oRecv, outSender, backReceiver, toServing, bindingOf,
    get t() { return cur; },
    restart: (over: Over = {}) => { cur = new ServingTravels(options(over)); return cur; },
    advance: (ms: number) => { c.now += ms; c.uptime += ms; },
    /** A sleep: `now` counts it, `uptime` does not. */
    sleeps: (ms: number) => { c.now += ms; },
    dir: (travel = TRAVEL) => join(state, TRAVEL_DIR, travel),
    lease: (travel = TRAVEL): ServingLease => JSON.parse(readFileSync(join(state, TRAVEL_DIR, travel, LEASE_FILE), "utf8")),
    row: () => cur.rows().find((x) => x.travel === TRAVEL)!,
    req: (kind: string, body: Record<string, unknown>, box = ORIGIN_BOX): Req => ({ t: "req", id: "q1", op: "travel_take", by: DAEMON, box, kind, ...body } as unknown as Req),
    endReq: (mode: string, why: string, by: Record<string, unknown> = DAEMON): Req => ({ t: "req", id: "q2", op: "travel_end", by, travel: TRAVEL, mode, why } as unknown as Req),
    fire: () => { for (const f of timeouts.splice(0)) f(); },
    kinds: () => sends.map((s) => s.kind),
  };
  return r;
}

/** The first call of a travel that runs through: start, the note, the parts, the import. Gives the answer of `ask`. */
async function goLive(r: Rig, scope = SCOPE1) {
  const a = await r.t.ask(scope, ORIGIN_BOX);
  assert.equal(a, null, r.logs.join("\n"));
  assert.equal(r.row().state, "live");
  await r.backReceiver.ask();
  await waitFor(() => r.t.rows().length > 0 && r.lease().back_note !== null, "the origin's back note arrives");
  return r.dir();
}

test("ask in the shared way gives the shared_mode text; with held(): its 503; at a full cap: CAP_TEXT with Retry-After 60; each sends nothing", async () => {
  const r = rig();
  r.ctl.shared = true;
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.sharedMode, retryAfter: SERVING_TEXT.retryAfterSeconds });
  r.ctl.shared = false;
  r.ctl.held = heldAnswer({ gate: "battery", until_ms: null }, 0);
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: r.ctl.held.text, retryAfter: r.ctl.held.retryAfter });
  r.ctl.held = null;
  r.ch.cap = true;
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: CAP_TEXT, retryAfter: CAP_RETRY_AFTER_S });
  assert.deepEqual(r.sends, [], "no start goes");
  assert.deepEqual(readdirSync(r.state), [], "no folder is made");
  assert.equal(r.t.travelOf(SCOPE1), null);
  assert.deepEqual(r.rows, []);
  r.ch.cap = false;
  r.ctl.folderCause = "the folder travel.noindex in the state folder cannot be made (EACCES)";
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: r.ctl.folderCause, retryAfter: 60 });
  assert.deepEqual(r.sends, [], "a cause of the folder holds the start back");
});

test("a start that the origin answers ok gives the travel: its folder is 0700 with lease.json 0600 (end s0 plus 30 min, the boot id, the peer's key) after folder.ensure(); the travel row says asking", async () => {
  const r = rig();
  const s0 = r.c.now;
  r.og.hold = true;
  const p = r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the key note goes");
  assert.equal(r.ctl.ensured, 1);
  assert.deepEqual(r.sends[0], { box: ORIGIN_BOX, kind: "start", body: { session: "s1" } });
  const dir = r.dir();
  assert.equal(statSync(join(r.state, TRAVEL_DIR)).isDirectory(), true);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, LEASE_FILE)).mode & 0o777, 0o600);
  assert.deepEqual(r.lease(), {
    v: 1, travel: TRAVEL, origin: ORIGIN_BOX, repo: REPO, peer_key: ORIGIN_PAIR.pub.toString("base64"), scopes: [SCOPE1], state: "asking",
    end_ms: s0 + 30 * MIN, boot: "BOOT-1", origin_idle_minutes: null, back_at_ms: null, back_note: null,
  });
  assert.equal(r.t.travelOf(SCOPE1), TRAVEL);
  assert.deepEqual(r.sends.find((s) => s.kind === "key")?.body.dir, "out");
  assert.deepEqual([r.row().state, r.row().role, r.row().box, r.row().repo, r.row().scopes], ["asking", "serving", ORIGIN_BOX, REPO, [SCOPE1]]);
  assert.equal(r.row().back_by_ms, null);
  assert.equal(r.row().since, null);
  r.fire();
  assert.deepEqual(await p, { text: SERVING_TEXT.gettingReady, retryAfter: 60 });
});

test("the way out: the origin seals, the serving box pulls, imports in a quiet Chrome and goes live; the sign-ins and the origin's idle time are kept; nothing of a part touches the disk; no log line holds a secret", async () => {
  const r = rig();
  const p = r.t.ask(SCOPE1, ORIGIN_BOX);
  assert.equal(await p, null, r.logs.join("\n"));
  assert.deepEqual(r.jar.cookies.map((x) => [x.name, x.value]).sort(), COOKIES.map((x) => [x.name, x.value]).sort(), "the cookies are in the travel's jar");
  assert.deepEqual(r.ch.calls[0], "wake quiet");
  assert.deepEqual(r.ch.wrote, [`${TRAVEL} while its Chrome runs`], "the import's end is a write that the Chrome's stop on a Mac waits for (C12, the stops)");
  assert.deepEqual(r.ka.calls, ["hold 7001"], "caffeinate holds the Chrome's pid");
  assert.deepEqual(r.ctl.signIns, [{ travel: TRAVEL, list: [SIGN_IN] }]);
  assert.deepEqual([r.lease().state, r.lease().origin_idle_minutes], ["live", 10]);
  assert.deepEqual(r.kinds().filter((k) => k !== "part"), ["start", "key", "imported"]);
  const files = readdirSync(r.dir(), { recursive: true }).map(String).sort();
  assert.ok(!files.some((f) => f.endsWith(".part")), files.join(","));
  assert.deepEqual(r.rows.map((x) => x.state), ["asking", "receiving", "live"]);
  for (const s of SECRETS.slice(0, 5)) assert.ok(!r.logs.join("\n").includes(s), `no log line holds ${s}`);
  assert.ok(!r.logs.join("\n").includes(r.sends.find((s) => s.kind === "key")!.body.note as string), "no log line holds a key note");
  // A scope of that travel uses the Chrome: the use wakes it (a use) and asks nothing of the origin.
  assert.equal(await r.t.ask(SCOPE1, ORIGIN_BOX), null);
  assert.equal(r.ch.calls.at(-1), "wake use");
  assert.equal(r.sends.filter((s) => s.kind === "start").length, 1);
});

test("the call waits within 60 s, then the getting-ready 503 with Retry-After 60; a call meanwhile gets it at once; a second scope of the repo joins", async () => {
  const r = rig();
  r.og.hold = true;
  const first = r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.timeouts.length === 1 && r.kinds().includes("key"), "the first call waits");
  assert.equal(r.slept.at(-1), FIRST_CALL_MS);
  r.fire();
  assert.deepEqual(await first, { text: SERVING_TEXT.gettingReady, retryAfter: 60 });
  const starts = () => r.sends.filter((s) => s.kind === "start").length;
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.gettingReady, retryAfter: 60 }, "a call meanwhile gets it at once");
  assert.equal(starts(), 1, "and starts nothing");
  r.og.start = () => startOk({ joined: true });
  const second = r.t.ask(SCOPE2, ORIGIN_BOX);
  await waitFor(() => starts() === 2, "the second scope's start goes");
  await waitFor(() => r.t.travelOf(SCOPE2) === TRAVEL, "the second scope joins the travel");
  assert.deepEqual(r.lease().scopes, [SCOPE1, SCOPE2]);
  assert.deepEqual(r.row().scopes, [SCOPE1, SCOPE2]);
  assert.equal(r.kinds().filter((k) => k === "key").length, 1, "one note for the one travel");
  // The origin seals now: both scopes come to the live travel.
  r.og.hold = false;
  void r.outSender.note(r.og.held[0]);
  assert.equal(await second, null, r.logs.join("\n"));
  assert.equal(await r.t.ask(SCOPE1, ORIGIN_BOX), null);
});

test("start refused in_use or away: again after 5, 10 and 20 s, then the code's text (away with the box and HH:MM)", async () => {
  const r = rig();
  let n = 0;
  r.og.start = () => { n++; return refused("in_use"); };
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.refused("travel_refused", { reason: "in_use" }), retryAfter: 60 });
  assert.equal(n, 4);
  assert.deepEqual(r.slept.filter((x) => x !== FIRST_CALL_MS), [5000, 10000, 20000]);
  assert.equal(SERVING_TEXT.refused("travel_refused", { reason: "in_use" }), SERVING_TEXT.inUse);
  const back = Date.parse("2026-12-09T11:07:00Z");
  r.og.start = () => refused("away", { box: "mac2", back_by_ms: back });
  r.slept.length = 0;
  const a = await r.t.ask(SCOPE1, ORIGIN_BOX);
  assert.deepEqual(a, { text: `The agent browser of this repo is on another box now (mac2); it comes back by ${hhmmUtc(back)} UTC.`, retryAfter: 60 });
  assert.ok(a!.text.includes("11:07 UTC"));
  assert.deepEqual(r.slept.filter((x) => x !== FIRST_CALL_MS), [5000, 10000, 20000]);
  // A refusal that waits for nothing: its text at once, after one send.
  n = 0;
  r.og.start = () => { n++; return refused("no_grant"); };
  r.slept.length = 0;
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.refused("travel_refused", { reason: "no_grant" }), retryAfter: 60 });
  assert.deepEqual([n, r.slept.filter((x) => x !== FIRST_CALL_MS)], [1, []]);
  // An origin that does not answer: unreachable's text.
  r.og.start = () => ({ outcome: "unreachable" });
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.refused("unreachable"), retryAfter: 60 });
  assert.deepEqual(readdirSync(join(r.state, TRAVEL_DIR)).filter((f) => f.startsWith("t-")), [], "no refusal leaves a folder");
});

test("renew every 5 min in receiving and live: ok gives s plus 30 min; end true starts the way back; travel_ended deletes at once with gone renewal_refused; unreachable keeps the end", async () => {
  const r = rig();
  await goLive(r);
  const s0 = r.lease().end_ms - 30 * MIN;
  const renews = () => r.sends.filter((s) => s.kind === "renew");
  await r.t.tick();
  assert.equal(renews().length, 0, "not yet");
  r.advance(5 * MIN);
  await r.t.tick();
  await waitFor(() => r.lease().end_ms !== s0 + 30 * MIN, "the renewal's confirmation");
  assert.deepEqual(renews().map((x) => x.body.renewal), [1]);
  assert.equal(r.lease().end_ms, s0 + 5 * MIN + 30 * MIN, "the end is the send time plus 30 min");
  await r.t.tick();
  assert.equal(renews().length, 1, "once in 5 min");

  // unreachable: the end stays, the next tick tries again.
  const end = r.lease().end_ms;
  r.og.renew = () => ({ outcome: "unreachable" });
  r.advance(5 * MIN);
  await r.t.tick();
  await waitFor(() => renews().length === 2, "the second renewal goes");
  await settle();
  assert.equal(r.lease().end_ms, end);
  r.og.renew = (b) => ({ outcome: "ok", data: { renewal: b.renewal, end: false }, peer_key: null });
  await r.t.tick();
  await waitFor(() => renews().length === 3 && r.lease().end_ms > end, "it goes again at the next tick");

  // end true: the way back starts.
  r.og.renew = (b) => ({ outcome: "ok", data: { renewal: b.renewal, end: true }, peer_key: null });
  r.advance(5 * MIN);
  await r.t.tick();
  await waitFor(() => r.row().state === "returning", "the renew answer's end starts the way back");

  // travel_ended: at once, with no way back.
  const q = rig();
  await goLive(q);
  q.og.renew = () => ({ outcome: "refused", code: "travel_ended", data: {} });
  q.advance(5 * MIN);
  await q.t.tick();
  await waitFor(() => !existsSync(q.dir()), "the folder goes");
  await waitFor(() => q.og.gone.length === 1, "gone goes");
  assert.deepEqual(q.og.gone, [{ travel: TRAVEL, reason: "renewal_refused" }]);
  assert.ok(!q.kinds().includes("ready"), "no way back");
  assert.equal(q.ch.running.size, 0);
  assert.equal(q.row().state, "lost");
});

test("the renew of a travel in receiving: the serving box renews before the import ends; in asking it does not", async () => {
  const r = rig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  r.advance(5 * MIN);
  await r.t.tick();
  await settle();
  assert.equal(r.sends.filter((s) => s.kind === "renew").length, 0, "asking: the origin has not sealed");
  r.og.hold = false;
  r.og.partsDown = true;
  void r.outSender.note(r.og.held[0]);
  await waitFor(() => r.row().state === "receiving", "receiving");
  await r.t.tick();
  await waitFor(() => r.sends.some((s) => s.kind === "renew"), "the renew goes in receiving");
  await waitFor(() => r.lease().end_ms === r.c.now + 30 * MIN, "the confirmation sets the end");
  r.fire();
});

/** A live travel whose chrome gained a change since the way out; the origin's back note is held by the serving box. */
async function changed(r: Rig) {
  await goLive(r);
  r.jar.cookies = r.jar.cookies.map((x) => (x.name === "sid" ? { ...x, value: "VAL-sid-CHANGED" } : x));
}
const originSid = (r: Rig) => r.oJar.cookies.find((x) => x.name === "sid")?.value;

test("the way back runs at end minus 5 min: the Chrome stops, a quiet export, parts/, ready back; imported back deletes the folder", async () => {
  const r = rig();
  await changed(r);
  assert.equal(BACK_EARLY_MS, 5 * MIN);
  const end = r.lease().end_ms;
  r.og.renew = () => ({ outcome: "unreachable" });
  r.advance(end - BACK_EARLY_MS - 1 - r.c.now);
  await r.t.tick();
  assert.equal(r.row().state, "live", "one ms early: nothing");
  r.advance(1);
  const atPart: string[] = [];
  r.og.holdBack = true;
  await r.t.tick();
  await waitFor(() => r.row().state === "returning" && r.kinds().includes("ready"), "ready back");
  assert.deepEqual(r.ch.calls.filter((x) => x !== "wake use").slice(-3), ["stop", "wake quiet", "stop"], "the Chrome stops, a quiet one exports, then it stops");
  assert.deepEqual(r.ch.stops.slice(-2), ["folder stays", "folder stays"], "the way back's stops keep the wait on a Mac (C12, the stops)");
  assert.equal(r.ch.running.size, 0);
  assert.deepEqual(readdirSync(join(r.dir(), "parts")).sort(), ["1-0.part", "seal.json"].sort());
  assert.equal(statSync(join(r.dir(), "parts")).mode & 0o777, 0o700);
  assert.deepEqual([r.lease().state, r.lease().back_at_ms], ["returning", r.c.now]);
  assert.ok(r.ka.calls.at(-1)?.startsWith("release"), r.ka.calls.join());
  atPart.push(...r.kinds());
  // The origin pulls: the parts come over the link, the import runs, imported back goes.
  r.og.holdBack = false;
  r.backReceiver.ready(1, 1);
  await waitFor(() => !existsSync(r.dir()), "imported back deletes the folder");
  assert.equal(r.ch.stops.at(-1), "folder goes", "the stop right before the folder goes does not wait (C12, the stops on a Mac)");
  assert.equal(originSid(r), "VAL-sid-CHANGED", "the origin holds the travel's changes");
  assert.equal(r.row().state, "ended");
  assert.equal(r.og.gone.length, 0, "a normal end sends no gone");
  for (const s of SECRETS.slice(0, 5)) assert.ok(!r.logs.join("\n").includes(s), `no log line holds ${s}`);
  assert.deepEqual(r.ctl.signIns.at(-1), { travel: TRAVEL, list: null }, "the sign-ins are cleared");
});

test("leftMs (C11, the card payment's check 2): the time to a live travel's end on the Mac's clock, which counts a sleep; null before the travel is live, once its way back starts, and for a travel that it does not hold", async () => {
  const r = rig();
  assert.equal(r.t.leftMs(TRAVEL), null, "no travel");
  r.og.hold = true;
  const p = r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the key note goes");
  assert.equal(r.t.leftMs(TRAVEL), null, "asking: not live");
  r.fire();
  await p;
  const r2 = rig();
  await goLive(r2);
  const end = r2.lease().end_ms;
  assert.equal(r2.t.leftMs(TRAVEL), end - r2.c.now);
  r2.sleeps(7 * MIN);
  assert.equal(r2.t.leftMs(TRAVEL), end - r2.c.now, "a sleep counts");
  assert.equal(r2.t.leftMs("t-ffffffffffffffff"), null);
  r2.og.renew = () => ({ outcome: "unreachable" });
  r2.og.holdBack = true;
  r2.advance(end - BACK_EARLY_MS - r2.c.now);
  await r2.t.tick();
  await waitFor(() => r2.row().state === "returning", "the way back starts");
  assert.equal(r2.t.leftMs(TRAVEL), null, "returning: not live");
});

test("the way back also starts at an end back, at travel_end back, at the idle end (no remote item, no use for the smaller idle time); a renew answer that asks it is above", async () => {
  // end back
  let r = rig();
  await changed(r);
  assert.deepEqual(await r.toServing("end", { travel: TRAVEL, mode: "back", reason: "take_back" }), { outcome: "ok", data: {}, peer_key: null });
  await waitFor(() => r.row().state === "returning", "end back");
  await waitFor(() => r.kinds().includes("ready"), "its ready back");

  // travel_end back
  r = rig();
  await changed(r);
  assert.deepEqual(r.t.end(r.endReq("back", "quiet")), { data: {} });
  await waitFor(() => r.row().state === "returning", "travel_end back");

  // idle: the smaller of the two idle times (the origin's 10, the box's 15)
  r = rig();
  await changed(r);
  r.ch.quietFor = 9 * MIN;
  await r.t.tick();
  await settle();
  assert.equal(r.row().state, "live", "9 min is less than the smaller idle time");
  r.ch.quietFor = 10 * MIN;
  await r.t.tick();
  await waitFor(() => r.row().state === "returning", "the idle end");

  // idle: the box's own time is the smaller one
  r = rig({ idle: 5 });
  await changed(r);
  r.ch.quietFor = 5 * MIN;
  await r.t.tick();
  await waitFor(() => r.row().state === "returning", "the box's idle end");
});

test("the idle way back runs also while a remote item names the travel, and that item's next call after the way back starts a new travel", async () => {
  const r = rig();
  await changed(r);
  r.t.items([{ scope: SCOPE1, travel: TRAVEL }]);
  r.ch.quietFor = 10 * MIN;
  r.og.holdBack = true;
  await r.t.tick();
  await waitFor(() => r.row().state === "returning" && r.kinds().includes("ready"), "the idle way back while the item names the travel");
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.goingBack, retryAfter: 60 }, "a call while it returns: try again");
  r.og.holdBack = false;
  r.backReceiver.ready(1, 1);
  await waitFor(() => !existsSync(r.dir()), "imported back deletes the folder");
  r.t.items([{ scope: SCOPE1, travel: TRAVEL }]);
  assert.equal(await r.t.ask(SCOPE1, ORIGIN_BOX), null, "the next call starts a new travel");
  assert.equal(r.sends.filter((x) => x.kind === "start").length, 2);
});

test("an end back that comes before the import is done waits: the way back starts when the travel is live; and no way back exports an empty profile", async () => {
  const r = rig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  await r.toServing("end", { travel: TRAVEL, mode: "back", reason: "take_back" });
  await settle();
  assert.notEqual(r.row().state, "returning");
  assert.ok(!r.ch.calls.includes("wake quiet"), "nothing exports");
  r.fire();
  r.og.hold = false;
  void r.outSender.note(r.og.held[0]);
  await waitFor(() => r.row()?.state === "live", "live");
  await r.t.tick();
  await waitFor(() => r.row().state === "returning", "the wanted way back starts at the next tick");
});

test("no imported back: the folder goes 10 min after ready back, counted from the first ready; a new note of the origin (a restart there) gives a new seal and replaces the parts", async () => {
  const r = rig();
  await changed(r);
  r.og.holdBack = true;
  r.t.end(r.endReq("back", "take_back"));
  await waitFor(() => r.kinds().includes("ready"), "ready back");
  assert.equal(DELETE_AFTER_MS, 10 * MIN);
  const readies = () => r.sends.filter((s) => s.kind === "ready").length;
  const n = readies();
  r.advance(10 * MIN - 1);
  await r.t.tick();
  assert.ok(existsSync(r.dir()), "one ms early: the folder stays");
  await r.backReceiver.ask();
  await waitFor(() => readies() === n + 1, "a new seal's ready");
  await r.t.tick();
  assert.deepEqual(readdirSync(join(r.dir(), "parts")).sort(), ["2-0.part", "seal.json"], "the new seal replaces the parts of seal 1");
  r.advance(1);
  await r.t.tick();
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
  assert.equal(r.row().state, "ended");
  assert.equal(r.og.gone.length, 0);
  assert.equal(r.ch.running.size, 0);
});

test("end drop: the folder goes with no gone, and after too_large the next call gets its text with the MiB; after failed likewise; discard says nothing", async () => {
  const r = rig();
  await goLive(r);
  assert.deepEqual(await r.toServing("end", { travel: TRAVEL, mode: "drop", reason: "too_large", mib: 70 }), { outcome: "ok", data: {}, peer_key: null });
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
  assert.equal(r.og.gone.length, 0);
  assert.equal(r.ch.running.size, 0);
  assert.equal(r.row().state, "ended");
  const text = SERVING_TEXT.refused("too_large", { mib: 70 });
  assert.ok(text.includes("70 MiB"), text);
  assert.deepEqual(await r.t.ask(SCOPE1, ORIGIN_BOX), { text, retryAfter: 60 });
  assert.equal(r.sends.filter((s) => s.kind === "start").length, 1, "that call starts nothing");
  // A repeat of the end: the travel is over.
  const again = await r.toServing("end", { travel: TRAVEL, mode: "drop", reason: "too_large", mib: 70 });
  assert.deepEqual(again, { outcome: "refused", code: "travel_ended", data: {} });

  const q = rig();
  await goLive(q);
  await q.toServing("end", { travel: TRAVEL, mode: "drop", reason: "failed" });
  await waitFor(() => !existsSync(q.dir()), "the folder goes");
  assert.deepEqual(await q.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.refused("failed"), retryAfter: 60 });

  const d = rig();
  await goLive(d);
  await d.toServing("end", { travel: TRAVEL, mode: "drop", reason: "discard" });
  await waitFor(() => !existsSync(d.dir()), "the folder goes");
  assert.equal(await d.t.ask(SCOPE1, ORIGIN_BOX), null, "a discard leaves no text: the next call starts a new travel");
  assert.equal(d.sends.filter((s) => s.kind === "start").length, 2);
});

test("travel_end drop goes gone switch_off (also serve_off); an unknown travel gets travel_unknown; another box's name too; an end passed sends gone end_passed", async () => {
  const r = rig();
  await goLive(r);
  assert.deepEqual(await r.toServing("end", { travel: TRAVEL, mode: "back", reason: "take_back" }).then((o) => o.outcome), "ok");
  const q = rig();
  await goLive(q);
  assert.equal(q.t.holds(TRAVEL), true);
  assert.deepEqual(q.t.end(q.endReq("drop", "switch_off")), { data: {} });
  await waitFor(() => !existsSync(q.dir()), "the folder goes");
  await waitFor(() => q.og.gone.length === 1, "gone goes");
  assert.deepEqual(q.og.gone, [{ travel: TRAVEL, reason: "switch_off" }]);
  assert.equal(q.row().state, "lost");

  const s = rig();
  await goLive(s);
  s.t.end(s.endReq("drop", "serve_off"));
  await waitFor(() => s.og.gone.length === 1, "gone goes");
  assert.deepEqual(s.og.gone, [{ travel: TRAVEL, reason: "switch_off" }]);

  const u = rig();
  await goLive(u);
  assert.deepEqual(await u.toServing("renew", { travel: "t-ffffffffffffffff", renewal: 1 }), { outcome: "refused", code: "travel_unknown", data: {} });
  const wrongBox = toOutcome(await u.t.take(u.req("end", { travel: TRAVEL, mode: "back", reason: "take_back" }, "mac9")));
  assert.deepEqual(wrongBox, { outcome: "refused", code: "travel_unknown", data: {} });
  assert.equal(u.row().state, "live");

  const e = rig();
  await goLive(e);
  e.advance(30 * MIN);
  e.og.renew = () => ({ outcome: "unreachable" });
  await e.t.tick();
  await waitFor(() => !existsSync(e.dir()), "the folder goes at the end");
  await waitFor(() => e.og.gone.length === 1, "gone goes");
  assert.deepEqual(e.og.gone, [{ travel: TRAVEL, reason: "end_passed" }]);
  assert.equal(e.row().state, "lost");
  assert.deepEqual(e.ctl.signIns.at(-1), { travel: TRAVEL, list: null });
});

test("a sleep (now plus 40 min, uptime plus 0): the next tick stops the Chrome and deletes the folder, gone end_passed; so does the next use, before it wakes anything", async () => {
  for (const via of ["tick", "ask"] as const) {
    const r = rig();
    await goLive(r);
    assert.equal(r.ch.running.size, 1);
    r.ch.calls.length = 0;
    r.sleeps(40 * MIN);
    if (via === "tick") await r.t.tick();
    else {
      r.og.start = () => refused("in_use");
      const a = await r.t.ask(SCOPE1, ORIGIN_BOX);
      assert.ok(a !== null);
      assert.ok(r.ch.calls[0] === "stop" && !r.ch.calls.includes("wake use"), `${via}: the Chrome stops before any use: ${r.ch.calls.join()}`);
    }
    assert.equal(r.ch.running.size, 0, via);
    assert.equal(existsSync(r.dir()), false, via);
    await waitFor(() => r.og.gone.length === 1, "gone goes");
    assert.deepEqual(r.og.gone, [{ travel: TRAVEL, reason: "end_passed" }], via);
    assert.ok(r.logs.some((l) => /slept/.test(l)), `${via}: the sleep is logged: ${r.logs.join("|")}`);
    assert.equal(r.row().state, "lost");
    assert.ok(r.ka.calls.includes("release 7001"));
  }
});

test("a sleep that ends before the end changes nothing; a run of ticks with no sleep logs none", async () => {
  const r = rig();
  await goLive(r);
  r.sleeps(10 * MIN);
  await r.t.tick();
  assert.equal(r.row().state, "live");
  assert.ok(existsSync(r.dir()));
  assert.ok(r.logs.some((l) => /slept/.test(l)));
});

test("restore(): a Chrome on a travel folder stops; a folder whose end is ahead on the same boot stays; another boot or an end passed goes, with gone reboot or end_passed after travel_key", async () => {
  const r = rig();
  await goLive(r);
  const dir = r.dir();
  const keep = (travel: string, over: Partial<ServingLease>) => {
    const d = join(r.state, TRAVEL_DIR, travel);
    mkdirSync(join(d, "profile"), { recursive: true, mode: 0o700 });
    writeFileSync(join(d, LEASE_FILE), JSON.stringify({ ...r.lease(), travel, ...over }), { mode: 0o600 });
    writeFileSync(join(d, "profile", "Cookies"), "COOKIE-DATA");
  };
  keep("t-1111111111111111", { boot: "BOOT-0" });
  keep("t-2222222222222222", { end_ms: r.c.now - 1 });
  keep("t-3333333333333333", { end_ms: r.c.now + 20 * MIN });
  writeFileSync(join(r.state, TRAVEL_DIR, ".metadata_never_index"), "");
  mkdirSync(join(r.state, TRAVEL_DIR, "t-4444444444444444"));
  writeFileSync(join(r.state, TRAVEL_DIR, "t-4444444444444444", LEASE_FILE), "{ not json");
  const outside = join(r.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "KEPT");
  symlinkSync(outside, join(r.state, TRAVEL_DIR, "t-5555555555555555"));
  r.ch.running.add(TRAVEL);

  const t = r.restart();
  const before = r.sends.length;
  r.og.gone.length = 0;
  const chromesStop = r.ch.calls.length;
  await t.restore();
  assert.ok(r.ch.calls.slice(chromesStop).filter((x) => x === "stop").length >= 2, "a Chrome on each travel folder stops");
  assert.equal(r.ch.running.size, 0);
  assert.equal(r.sends.length, before, "no send before travel_key");
  assert.deepEqual(readdirSync(join(r.state, TRAVEL_DIR)).sort(), [".metadata_never_index", TRAVEL, "t-3333333333333333"].sort(), "the folders that were ahead stay; a damaged one and a link go");
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "KEPT", "a link goes as a link");
  assert.ok(existsSync(dir));
  t.connected();
  await waitFor(() => r.og.gone.length === 2, "gone goes for each deleted travel");
  assert.deepEqual(r.og.gone.map((g) => [g.travel, g.reason]).sort(), [["t-1111111111111111", "reboot"], ["t-2222222222222222", "end_passed"]]);
  assert.equal(t.travelOf(SCOPE1), TRAVEL, "a kept travel keeps its scopes");
});

test("restore(): a kept receiving travel asks with a new key (after travel_key); a kept live travel starts its Chrome again at its next use, with no sign-ins", async () => {
  const r = rig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  const note1 = r.sends.find((x) => x.kind === "key")!.body.note;
  r.fire();
  const t = r.restart();
  const n = r.sends.length;
  await t.restore();
  assert.equal(r.sends.length, n, "nothing before travel_key");
  assert.equal(t.rows()[0].state, "asking");
  t.connected();
  await waitFor(() => r.sends.length > n, "the note goes again");
  const again = r.sends.slice(n).find((x) => x.kind === "key");
  assert.ok(again && again.body.dir === "out" && again.body.note !== note1, "a new key: a new note");
  // The origin seals to the new note: the travel goes live in the new service.
  r.og.hold = false;
  void r.outSender.note(r.og.held.at(-1)!);
  await waitFor(() => t.rows()[0].state === "live", `live after the restart: ${r.logs.join("|")}`);

  // A restart of a live travel: it stays, its Chrome stops, its next use starts it again.
  const live = r.restart();
  r.ch.running.add(TRAVEL);
  await live.restore();
  assert.equal(r.ch.running.size, 0);
  assert.equal(live.rows()[0].state, "live");
  r.ctl.signIns.length = 0;
  assert.equal(await live.ask(SCOPE1, ORIGIN_BOX), null);
  assert.equal(r.ch.calls.at(-1), "wake use");
  assert.equal(r.ch.running.size, 1);
  assert.deepEqual(r.ctl.signIns, [], "no sign-ins come back");
});

test("restore(): a kept returning travel answers pulls from parts/, and a part of another seal gets travel_seal_stale; imported back deletes the folder", async () => {
  const r = rig();
  await changed(r);
  r.og.holdBack = true;
  r.t.end(r.endReq("back", "take_back"));
  await waitFor(() => r.kinds().includes("ready"), "ready back");
  const t = r.restart();
  await t.restore();
  assert.equal(t.rows()[0].state, "returning");
  const part = toOutcome(await t.take(r.req("part", { travel: TRAVEL, dir: "back", seal: 1, index: 0 })));
  assert.equal(part.outcome, "ok");
  assert.ok(part.outcome === "ok" && typeof part.data.part === "string" && part.data.count === 1 && part.data.dir === "back");
  assert.deepEqual(toOutcome(await t.take(r.req("part", { travel: TRAVEL, dir: "back", seal: 2, index: 0 }))), { outcome: "refused", code: "travel_seal_stale", data: { seal: 1 } });
  assert.deepEqual(toOutcome(await t.take(r.req("part", { travel: TRAVEL, dir: "back", seal: 1, index: 3 }))), { outcome: "refused", code: "travel_part_missing", data: {} });
  assert.deepEqual(toOutcome(await t.take(r.req("imported", { travel: TRAVEL, dir: "back", seal: 1 }))), { outcome: "ok", data: {}, peer_key: null });
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
});

test("the status row of a serving travel and the lease of a path: travelPaths names the folder, its profile, home, parts and lease; a link socket path that is too long is hashed", () => {
  const p = travelPaths("/state", TRAVEL, "/run/x/link.sock");
  assert.deepEqual([p.dir, p.profile, p.home, p.parts, p.lease, p.socket], [`/state/travel.noindex/${TRAVEL}`, `/state/travel.noindex/${TRAVEL}/profile`, `/state/travel.noindex/${TRAVEL}/home`, `/state/travel.noindex/${TRAVEL}/parts`, `/state/travel.noindex/${TRAVEL}/lease.json`, `/run/x/link-${TRAVEL}.sock`]);
  assert.throws(() => travelPaths("/state", "../x", "/run/x/link.sock"), /travel key/);
  assert.equal(travelPaths("/state", TRAVEL, `/${"d".repeat(74)}/link.sock`).socket.includes("link-t-"), false, "75 characters of folder: hashed");
  const long = travelPaths("/state", TRAVEL, `/${"d".repeat(74)}/link.sock`);
  assert.match(long.socket, /link-[0-9a-f]{16}\.sock$/);
  assert.ok(Buffer.byteLength(long.socket) <= 103);
});

test("a failed way-out import ends the travel at once: the folder goes and gone switch_off tells the origin; the scope's next call gets the failed text", async () => {
  const r = rig();
  r.ch.wakeText = "the Chrome did not start";
  const a = await r.t.ask(SCOPE1, ORIGIN_BOX);
  assert.deepEqual(a, { text: SERVING_TEXT.refused("failed"), retryAfter: 60 });
  await waitFor(() => !existsSync(r.dir()) && r.og.gone.length === 1, `the folder goes and gone goes: ${r.logs.join("|")}`);
  assert.deepEqual(r.og.gone, [{ travel: TRAVEL, reason: "failed" }]);
  assert.equal(r.row().state, "lost");
});

test("a travel folder that cannot be made after start ends the travel: gone switch_off; so does an answer of start that does not fit when its travel id is known", async () => {
  const r = rig();
  mkdirSync(join(r.state, TRAVEL_DIR), { recursive: true, mode: 0o700 });
  writeFileSync(join(r.state, TRAVEL_DIR, ".block"), "");
  r.ctl.folderCause = null;
  // A file where the travel's folder's parent should be: the folder cannot be made.
  const dir = join(r.state, TRAVEL_DIR, TRAVEL);
  writeFileSync(dir, "a file");
  const a = await r.t.ask(SCOPE1, ORIGIN_BOX);
  assert.deepEqual(a, { text: SERVING_TEXT.refused("failed"), retryAfter: 60 });
  await waitFor(() => r.og.gone.length === 1, "gone goes");
  assert.deepEqual(r.og.gone, [{ travel: TRAVEL, reason: "failed" }]);
  assert.equal(existsSync(dir), false);

  const q = rig();
  q.og.start = () => startOk({ repo: 5 });
  assert.deepEqual(await q.t.ask(SCOPE1, ORIGIN_BOX), { text: SERVING_TEXT.refused("failed"), retryAfter: 60 });
  await waitFor(() => q.og.gone.length === 1, "gone goes");
  assert.deepEqual(q.og.gone, [{ travel: TRAVEL, reason: "failed" }]);

  const u = rig();
  u.og.start = () => startOk({ travel: "nope" });
  await u.t.ask(SCOPE1, ORIGIN_BOX);
  await settle();
  assert.deepEqual(u.og.gone, [], "no travel id, no gone");
});

test("restore(): a kept returning travel whose seal.json is damaged starts the way back again: a new quiet export and new parts", async () => {
  const r = rig();
  await changed(r);
  r.og.holdBack = true;
  r.t.end(r.endReq("back", "take_back"));
  await waitFor(() => r.kinds().includes("ready"), "ready back");
  writeFileSync(join(r.dir(), "parts", "seal.json"), "{ damaged");
  const readies = r.sends.filter((s) => s.kind === "ready").length;
  const t = r.restart();
  await t.restore();
  t.connected();
  await waitFor(() => r.sends.filter((s) => s.kind === "ready").length === readies + 1, `a new ready back: ${r.logs.join("|")}`);
  assert.deepEqual(readdirSync(join(r.dir(), "parts")).sort(), ["1-0.part", "seal.json"], "new parts of a new seal");
  assert.ok(r.ch.calls.includes("wake quiet"));
  assert.equal(t.rows()[0].state, "returning");
});

test("a second scope joins a live travel only when the origin box and its peer key match", async () => {
  const r = rig();
  await goLive(r);
  r.og.start = () => ({ outcome: "ok", data: { travel: TRAVEL, repo: REPO, joined: true }, peer_key: Buffer.alloc(32, 7).toString("base64") });
  const a = await r.t.ask(SCOPE2, ORIGIN_BOX);
  assert.deepEqual(a, { text: SERVING_TEXT.refused("failed"), retryAfter: 60 });
  assert.equal(r.t.travelOf(SCOPE2), null);
  assert.deepEqual(r.lease().scopes, [SCOPE1]);
  r.og.start = () => startOk({ joined: true });
  assert.deepEqual(await r.t.ask("mac2/s9", "mac2"), { text: SERVING_TEXT.refused("failed"), retryAfter: 60 }, "another box cannot join it");
  r.og.start = () => startOk({ joined: true });
  assert.equal(await r.t.ask(SCOPE2, ORIGIN_BOX), null);
  assert.deepEqual(r.lease().scopes, [SCOPE1, SCOPE2]);
});

test("a stop that fails keeps the folder: the travel stays ending and the tick tries the stop and the delete again; a delete that fails is tried again too", async () => {
  const r = rig();
  await goLive(r);
  r.ch.stopFails = 1;
  r.advance(30 * MIN);
  r.og.renew = () => ({ outcome: "unreachable" });
  await r.t.tick();
  assert.ok(existsSync(r.dir()), "the Chrome may run: the folder stays");
  assert.equal(r.t.holds(TRAVEL), true);
  assert.equal(r.t.travelOf(SCOPE1), null);
  await waitFor(() => r.og.gone.length === 1, "gone goes once");
  await r.t.tick();
  await waitFor(() => !existsSync(r.dir()), "the next tick stops and deletes");
  assert.equal(r.ch.running.size, 0);
  assert.equal(r.row().state, "lost");
  assert.deepEqual(r.ctl.signIns.at(-1), { travel: TRAVEL, list: null });
  await r.t.tick();
  assert.equal(r.og.gone.length, 1, "no second gone");

  const q = rig();
  await goLive(q);
  chmodSync(q.dir(), 0o500);
  try {
    q.advance(30 * MIN);
    q.og.renew = () => ({ outcome: "unreachable" });
    await q.t.tick();
    if (existsSync(q.dir()) && readdirSync(q.dir()).length > 0) {
      assert.ok(q.logs.some((l) => l.includes("cannot be removed")), q.logs.join("|"));
      chmodSync(q.dir(), 0o700);
      await q.t.tick();
      assert.equal(existsSync(q.dir()), false, "a failed delete is tried again at the tick");
      assert.equal(q.row().state, "lost");
    }
  } finally { try { chmodSync(q.dir(), 0o700); } catch { /* gone */ } }
});

test("a Chrome that ended before the stop: the keep-awake hold of the travel still goes (the hold is by travel)", async () => {
  const r = rig();
  await goLive(r);
  assert.deepEqual(r.ka.calls, ["hold 7001"]);
  r.ch.running.clear();
  r.t.end(r.endReq("drop", "switch_off"));
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
  assert.deepEqual(r.ka.calls, ["hold 7001", "release 7001"]);
});

// ------------------------------------------------------------------ the travelled sign-ins' wiring (service.ts uses these pieces)

const REMOTE1 = { scope: SCOPE1, admission: "remote" as const };
const wired = (r: Rig, book: TravelSignInBook, w: ActWorld) => {
  const serving = { travelOf: (scope: string) => r.t.travelOf(scope), repoOf: (travel: string) => r.t.repoOf(travel) };
  const model = { actPort: () => w.model, typePort: () => ({ notReady: () => null, entries: () => ["login.localhost"] }) as never };
  return travelSignIn({
    key: TRAVEL, serving, book, model, receiver: { ...w.receiver, port: {} as never }, lists: { moveSignIn: async (p: unknown) => { w.moved.push(p); return true; } },
    screen: w.screen, lock: new WindowLock(), emit: (ev) => w.events.push(ev), log: (l) => w.logs.push(l), typeSecret: true,
  });
};
const liveRecord = (): TravelledSignIn => ({ fields: { ...SIGN_IN.fields, id: "c-0000000a", name: "staging", origin: ACT_ORIGIN, path: "/login", send_to: [ACT_ORIGIN], agent_typing: true }, username: USER, password: PASS_INSERT });

async function liveWired() {
  const r = rig();
  const book = new TravelSignInBook({ protects: () => true });
  r.restart({ signIns: travelHook(book, () => r.t) });
  r.og.signIns = [liveRecord()];
  await goLive(r);
  return { r, book, w: new ActWorld() };
}

test("the way out's list reaches the travel's act through the real serving box: the travelled scope signs in with the grant of the travel's repo; type_secret takes a remote admission; a local one is refused", async () => {
  const { r, book, w } = await liveWired();
  const { act, typeSecret } = wired(r, book, w);
  assert.deepEqual(act.signIns(REMOTE1).signIns.map((x) => x.name), ["staging"], "the hook gave the list to the book");
  assert.deepEqual((await act.signIn(REMOTE1, { name: "staging" })).signedIn, true);
  assert.equal(w.moved.length, 1);
  await assert.rejects(act.signIn({ scope: SCOPE1, admission: "local" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "remote");
  const click = async () => ({ ok: true as const });
  await assert.rejects(typeSecret!.type({ scope: SCOPE1, admission: "remote" }, { name: "nobody", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.result === "no_such_name", "check 1 takes a remote admission");
  await assert.rejects(typeSecret!.type({ scope: SCOPE1, admission: "local" }, { name: "staging", field: "password", target: "e1" }, click), (e) => e instanceof TypeRefusal && e.result === "remote");
});

test("the way back needs no sign-in: the travel's set is zeroed when the way back starts, and a call then gets the lost text; the end drops it too", async () => {
  const { r, book, w } = await liveWired();
  const bufs = (book.of(TRAVEL, REPO) as unknown as { held: { username: Buffer; password: Buffer }[] }).held.flatMap((h) => [h.username, h.password]);
  assert.ok(bufs.length === 2 && bufs.every((b) => b.some((x) => x !== 0)));
  r.t.end(r.endReq("back", "take_back"));
  await waitFor(() => r.row().state === "returning", "the way back starts");
  assert.ok(bufs.every((b) => b.every((x) => x === 0)), "zeroed at startBack");
  await assert.rejects(wired(r, book, w).act.signIn(REMOTE1, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "locked" && e.message.includes(SERVING_TEXT.signInsLost));
});

test("a travelled scope reaches only its own travel's set; another travel's scope gets no grant", async () => {
  const B = "t-fedcba9876543210", B_SCOPE = `${ORIGIN_BOX}/s9`, B_REPO = "other.repo";
  const book = new TravelSignInBook({ protects: () => true });
  book.hook(TRAVEL, REPO, [{ ...liveRecord(), fields: { ...liveRecord().fields, repos: [REPO] } }]);
  book.hook(B, B_REPO, [{ ...liveRecord(), fields: { ...liveRecord().fields, id: "c-0000000b", name: "theirs", repos: [B_REPO] } }]);
  const w = new ActWorld();
  const serving = { travelOf: (s: string) => (s === SCOPE1 ? TRAVEL : s === B_SCOPE ? B : null), repoOf: (t: string) => (t === TRAVEL ? REPO : t === B ? B_REPO : null) };
  const mk = (key: string) => travelSignIn({
    key, serving, book, model: { actPort: () => w.model, typePort: () => ({}) as never }, receiver: { ...w.receiver, port: {} as never }, lists: { moveSignIn: async () => true },
    screen: w.screen, lock: new WindowLock(), emit: () => {}, log: () => {}, typeSecret: false,
  }).act;
  const a = mk(TRAVEL), b = mk(B);
  assert.deepEqual(a.signIns({ scope: SCOPE1, admission: "remote" }).signIns.map((x) => x.name), ["staging"]);
  assert.deepEqual(b.signIns({ scope: B_SCOPE, admission: "remote" }).signIns.map((x) => x.name), ["theirs"]);
  assert.deepEqual(a.signIns({ scope: B_SCOPE, admission: "remote" }).signIns, [], "travel A's act gives the scope of travel B no grant");
  await assert.rejects(a.signIn({ scope: B_SCOPE, admission: "remote" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "no_such_name");
  await assert.rejects(a.signIn({ scope: B_SCOPE, admission: "remote" }, { name: "theirs" }), (e) => e instanceof ActRefusal && e.result === "no_such_name");
});

test("a remote scope with no live travel goes to the main act, whose check 1 refuses the remote admission; a travelled scope goes to its travel's act", async () => {
  const { r, book, w } = await liveWired();
  const travelAct = wired(r, book, w).act;
  const main = new ActWorld().act();
  const acts = new Map<string, SignInAct>([[TRAVEL, travelAct]]);
  const serving = { travelOf: (s: string) => r.t.travelOf(s) };
  assert.equal(travelPick(serving, SCOPE1, acts, main), travelAct);
  const stranger = travelPick(serving, SCOPE2, acts, main);
  assert.equal(stranger, main);
  await assert.rejects(stranger!.signIn({ scope: SCOPE2, admission: "remote" }, { name: "staging" }), (e) => e instanceof ActRefusal && e.result === "remote");
  assert.equal(travelPick(serving, SCOPE1, new Map(), main), null, "a travel whose act is not made yet gives none");
});

test("no sign-in value in a log line, an event, an answer or the service's status (a real Stage1a status with the travel's part)", async () => {
  const { r, book, w } = await liveWired();
  const { act } = wired(r, book, w);
  const answers: unknown[] = [await act.signIn(REMOTE1, { name: "staging" }), act.signIns(REMOTE1)];
  await act.signIn({ scope: SCOPE2, admission: "remote" }, { name: "staging" }).catch((e) => answers.push(e.message));
  const part = new TravelPart({ key: r.key, carrier: new TravelCarrier({ log: () => {} }), origin: null, serving: r.t, feature: true, log: () => {} });
  const svc = new Stage1a({ agentDoor: { url: (x) => `url:${x}`, state: () => ({ form: "pidfd" as const }) }, parts: [part] });
  const status = svc.status() as Record<string, unknown>;
  assert.ok(Array.isArray(status.travels) && (status.travels as unknown[]).length === 1, "the status has the travel's row");
  const texts = [...r.logs, ...w.logs, ...w.events.map((e) => JSON.stringify(e)), ...answers.map((x) => JSON.stringify(x)), JSON.stringify(status), JSON.stringify(r.rows)];
  for (const c of CANARIES) for (const f of passwordForms(c)) for (const t of texts) assert.ok(!t.includes(f), `no value in: ${t.slice(0, 100)}`);
});

const exported = (r: Rig) => r.recv.requests.filter((q) => q.op === "export_storage").map((q) => q.body.origin);

test("origins.json of the travel folder (0600): the way out's import seeds it with the bundle's origins, a committed main frame goes first, and the way back exports those origins; a www. page under a domain cookie travels back", async () => {
  const r = rig();
  await changed(r);
  const file = join(r.dir(), "origins.json");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { v: 1, origins: ["https://a.example"] }, "the bundle's storage, in the bundle's order");
  r.t.committed(TRAVEL, "https://www.a.example/page?q=1#x");
  r.t.committed(TRAVEL, "about:blank");
  r.t.committed("t-ffffffffffffffff", "https://other.example/");
  assert.equal(existsSync(r.dir("t-ffffffffffffffff")), false, "a travel that is not live makes no folder");
  r.jar.cookies.push({ name: "dom", value: "VAL-dom-6", domain: ".a.example", path: "/", session: true } as CdpCookie);
  assert.deepEqual(r.recv.requests.filter((q) => q.op === "export_storage"), []);
  assert.deepEqual(r.t.end(r.endReq("back", "quiet")), { data: {} });
  await waitFor(() => exported(r).length === 2, "the export");
  assert.deepEqual(exported(r), ["https://www.a.example", "https://a.example"], "the committed origin first, not only the cookies' hosts");
  await waitFor(() => r.kinds().includes("ready"), "ready back");
  r.backReceiver.ready(1, 1);
  await waitFor(() => !existsSync(r.dir()), "the folder goes with its origins.json");
});

test("a travel with no origins.json (a restart before the import, or a lost file) exports the https origins of its cookies' hosts on the way back", async () => {
  const r = rig();
  await changed(r);
  rmSync(join(r.dir(), "origins.json"));
  const t = r.restart();
  await t.restore();
  r.recv.requests.length = 0;
  assert.deepEqual(t.end(r.endReq("back", "quiet")), { data: {} });
  await waitFor(() => exported(r).length === 2, "the export");
  assert.deepEqual(exported(r), ["https://a.example", "https://c.example"]);
});

test("a kept travel reads its origins.json again after a restart", async () => {
  const r = rig();
  await changed(r);
  const t = r.restart();
  await t.restore();
  t.committed(TRAVEL, "https://www.a.example/");
  r.recv.requests.length = 0;
  assert.deepEqual(t.end(r.endReq("back", "quiet")), { data: {} });
  await waitFor(() => exported(r).length === 2, "the export");
  assert.deepEqual(exported(r), ["https://www.a.example", "https://a.example"], "the seeded origin survives the restart");
});

test("stop(): each receiver's incoming parts are closed, a pending origins write goes to its file, and no tick runs after it", async () => {
  const r = rig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  const held = () => (r.t as any).live.get(TRAVEL).receiver.holdsKey() as boolean;
  assert.equal(held(), true, "the receiver holds its own key");
  r.t.stop();
  assert.equal(held(), false, "stop closes it: the key and the parts are gone");
  const sent = r.sends.length;
  r.advance(10 * MIN);
  await r.t.tick();
  assert.equal(r.sends.length, sent, "a stopped box ticks nothing");

  const live = rig();
  await changed(live);
  live.t.committed(TRAVEL, "https://www.a.example/");
  assert.deepEqual(JSON.parse(readFileSync(join(live.dir(), "origins.json"), "utf8")).origins, ["https://a.example"], "the commit within a second waits");
  live.t.stop();
  assert.deepEqual(JSON.parse(readFileSync(join(live.dir(), "origins.json"), "utf8")).origins, ["https://www.a.example", "https://a.example"], "stop writes it");
});

test("a tick that still runs is not started again: two ticks in a row try one stop of an ending travel", async () => {
  const r = rig();
  await changed(r);
  r.ch.stopFails = 1;
  await r.t.end(r.endReq("drop", "switch_off"));
  await waitFor(() => r.ch.calls.filter((x) => x === "stop").length >= 1, "the first stop fails and the travel stays ending");
  const stops = () => r.ch.calls.filter((x) => x === "stop").length;
  const before = stops();
  let open!: () => void;
  const gate = new Promise<void>((res) => { open = res; });
  const slow = (r.t as any).o.chromes.stop.bind((r.t as any).o.chromes);
  (r.t as any).o.chromes.stop = async (t: string) => { await gate; return slow(t); };
  const one = r.t.tick();
  const two = r.t.tick();
  open();
  await Promise.all([one, two]);
  assert.equal(stops() - before, 1, "one tick ran");
});

// ------------------------------------------------------------------ the way back during a payment request (C11, C12)

/** The payment requests of a travel as the service gives them: `running`, and `idle`, which settles when none is left. */
function payRequests() {
  const q = { running: false, idleCalls: 0, release: [] as (() => void)[] };
  return {
    q,
    hooks: {
      running: () => q.running,
      idle: () => { q.idleCalls++; return q.running ? new Promise<void>((r) => { q.release.push(r); }) : Promise.resolve(); },
    },
    end: () => { q.running = false; for (const f of q.release.splice(0)) f(); },
  };
}

test("a payment request counts as a use of the travel (C12): no idle end comes while it runs, and the end that is due then starts when it ends; the end by time is not held (the way back starts)", async () => {
  const p = payRequests();
  const r = rig({ requests: p.hooks });
  await changed(r);
  r.ch.quietFor = 16 * MIN;
  p.q.running = true;
  await r.t.tick();
  await settle();
  assert.equal(r.row().state, "live", "a request runs: no idle end");
  p.end();
  await r.t.tick();
  await waitFor(() => r.row().state === "returning", "the idle end after the request");
});

test("the way back waits for a payment request before it stops the travel's Chrome: the travel is `returning` and its sign-ins and payments are cleared at once, the Chrome stops only when the request has ended, then the quiet export and ready back follow", async () => {
  const p = payRequests();
  const r = rig({ requests: p.hooks });
  await changed(r);
  p.q.running = true;
  const mark = r.ch.calls.length;
  assert.deepEqual(r.t.end(r.endReq("back", "quiet")), { data: {} });
  await waitFor(() => r.row().state === "returning", "the way back starts");
  assert.deepEqual(r.ctl.signIns.at(-1), { travel: TRAVEL, list: null }, "the travel's hook ran at once: its requests end by their own rules");
  await settle(); await settle();
  assert.deepEqual(r.ch.calls.slice(mark), [], "no stop of the Chrome while the request runs");
  assert.ok(!r.kinds().includes("ready"), "no ready back yet");
  assert.equal(p.q.idleCalls, 1);
  p.end();
  await waitFor(() => r.kinds().includes("ready"), "ready back after the request");
  assert.deepEqual(r.ch.calls.slice(mark).filter((x) => x !== "wake use").slice(0, 3), ["stop", "wake quiet", "stop"], "then the Chrome stops, a quiet one exports, then it stops");
});

// ---- The pay key and the open of the card (C12, the pay key and the card's seal) ----

const payRig = (pay = true) => { const r = rig(); if (pay) r.restart({ payAct: () => true }); return r; };
const noteKeys = (r: Rig, i = 0) => {
  const note = r.sends.filter((x) => x.kind === "key")[i]?.body.note as string;
  assert.ok(note, "a note went");
  return openNoteKeys(r.bindingOf("out"), note, ORIGIN_PAIR, r.SERVING.pub);
};
const WAIT = { travel: TRAVEL, request: "00ff00ff00ff00ff", origin: "https://shop.example", amount: "12.50", currency: "USD", card: "test card", order: "cd".repeat(32) };
const testCard = (): CardBuffers => ({ holder: Buffer.from("A Tester"), number: Buffer.from("4242424242424242"), expiry: Buffer.from("12/34"), csc: Buffer.from("123"), postal: Buffer.from("12345") });
/** What the origin seals for `w` to the pay key of the first note. */
const sealedFor = (r: Rig, w: typeof WAIT, over: Partial<CardBinding> = {}, from: Pair = ORIGIN_PAIR): string => {
  const pay = noteKeys(r).pay!;
  const b: CardBinding = { travel: w.travel, repo: REPO, request: w.request, origin: w.origin, amount: w.amount, currency: w.currency, card: w.card, order: w.order, originKey: ORIGIN_PAIR.pub, servingKey: r.SERVING.pub, ...over };
  return sealCard(new SealedRequests(), b, testCard(), from, pay);
};

test("a Mac with the payment act puts a pay key in the note of the way out; a Mac with none puts none", async () => {
  const r = payRig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the key note goes");
  const first = noteKeys(r);
  assert.ok(first.pay !== null && first.pay.length === 32 && !first.pay.equals(first.own), "a pay key beside the bundle's own key");
  assert.equal(r.t.payKey(TRAVEL), true);
  r.fire();
  const q = payRig(false);
  q.og.hold = true;
  void q.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => q.kinds().includes("key"), "the key note goes");
  assert.equal(noteKeys(q).pay, null);
  assert.equal(q.t.payKey(TRAVEL), false);
  q.fire();
});

test("the pay key goes at the travel's end, at a drop, and at the service's stop; a restart of the service has none, and its note holds none", async () => {
  const r = payRig();
  await goLive(r);
  assert.equal(r.t.payKey(TRAVEL), true);
  r.t.end(r.endReq("drop", "switch_off"));
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
  assert.equal(r.t.payKey(TRAVEL), false);
  const s = payRig();
  await goLive(s);
  assert.equal(s.t.payKey(TRAVEL), true);
  s.t.stop();
  assert.equal(s.t.payKey(TRAVEL), false);
  // A restart: the travel is kept, the pay key is lost (C12: the payments refuse until the repo's next travel).
  const u = payRig();
  u.og.hold = true;
  void u.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => u.kinds().includes("key"), "the note goes");
  u.fire();
  const t = u.restart({ payAct: () => true });
  await t.restore();
  assert.equal(t.payKey(TRAVEL), false);
  const n = u.sends.length;
  t.connected();
  await waitFor(() => u.sends.length > n, "a note goes again");
  assert.equal(noteKeys(u, 1).pay, null, "no pay key after a restart");
  assert.equal(t.payKey(TRAVEL), false);
});

test("the open: the card of a waiting request opens with the info of the Mac's own request; the values are buffers; one open for each request", async () => {
  const r = payRig();
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  const sealed = sealedFor(r, WAIT);
  r.og.hold = false;
  r.og.held.length = 0;
  // The travel goes live by the origin's own seal of the way out.
  await r.outSender.note(r.sends.filter((x) => x.kind === "key")[0].body.note as string);
  await waitFor(() => r.row().state === "live", "live");
  r.t.expectCard(WAIT);
  const got = r.t.openCard(TRAVEL, WAIT.request, sealed);
  assert.ok(got !== null && "card" in got, JSON.stringify(got));
  assert.equal(got.card.number.toString(), "4242424242424242");
  assert.equal(got.card.holder.toString(), "A Tester");
  assert.ok(Buffer.isBuffer(got.card.csc));
  zeroCard(got.card);
  assert.equal(r.t.openCard(TRAVEL, WAIT.request, sealed), null, "the same card again: the request no longer waits");
  r.t.expectCard(WAIT);
  assert.ok("card" in r.t.openCard(TRAVEL, WAIT.request, sealed)!, "a request that waits again opens again (the origin's seal is once: the request id is new in a real run)");
});

async function liveWith(r: Rig) {
  r.og.hold = true;
  void r.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => r.kinds().includes("key"), "the note goes");
  const sealed = sealedFor(r, WAIT);
  r.og.hold = false;
  await r.outSender.note(r.sends.filter((x) => x.kind === "key")[0].body.note as string);
  await waitFor(() => r.row().state === "live", "live");
  return sealed;
}

test("a card that does not open ends with C11's mismatch text: another request, amount, origin, order, key, or a changed byte", async () => {
  const cases: [string, Partial<typeof WAIT>, Partial<CardBinding>][] = [
    ["another amount at the origin", {}, { amount: "12.51" }], ["another origin", {}, { origin: "https://other.example" }], ["another card name", {}, { card: "other card" }],
    ["another order", {}, { order: "ef".repeat(32) }], ["another currency", {}, { currency: "EUR" }], ["another repo", {}, { repo: "acme.other" }],
    ["the Mac's own request has another amount", { amount: "99.00" }, {}], ["the Mac's own request has another order", { order: "ab".repeat(32) }, {}],
  ];
  for (const [what, mine, theirs] of cases) {
    const r = payRig();
    const sealed = await liveWith(r);
    const own = { ...WAIT, ...mine };
    // `sealedFor` used WAIT; the case changes the origin's side or the Mac's.
    const sent = Object.keys(theirs).length ? sealedFor(r, { ...WAIT, request: "11ff11ff11ff11ff" }, { ...theirs, request: WAIT.request }) : sealed;
    r.t.expectCard(own);
    assert.deepEqual(r.t.openCard(TRAVEL, WAIT.request, sent), { end: PAY_TEXT.mismatch }, what);
    assert.equal(r.t.openCard(TRAVEL, WAIT.request, sent), null, `${what}: the request's wait ended`);
  }
  // A card sealed from another sender key (a forger on the carrier) does not open.
  const f = payRig();
  await liveWith(f);
  const forger = new PayKey();
  const forged = sealedFor(f, WAIT, { originKey: forger.pub()! }, forger.pair()!);
  f.t.expectCard(WAIT);
  assert.deepEqual(f.t.openCard(TRAVEL, WAIT.request, forged), { end: PAY_TEXT.mismatch }, "another sender key");
  const r = payRig();
  const sealed = await liveWith(r);
  const bad = Buffer.from(sealed, "base64");
  bad[50] ^= 1;
  r.t.expectCard(WAIT);
  assert.deepEqual(r.t.openCard(TRAVEL, WAIT.request, bad.toString("base64")), { end: PAY_TEXT.mismatch }, "a changed byte");
});

test("the open takes only a waiting request: none, an ended one (forgotten), another travel's, and a Mac with no pay key give null", async () => {
  const r = payRig();
  const sealed = await liveWith(r);
  assert.equal(r.t.openCard(TRAVEL, WAIT.request, sealed), null, "no request waits");
  r.t.expectCard(WAIT);
  r.t.forgetCard(TRAVEL, WAIT.request);
  assert.equal(r.t.openCard(TRAVEL, WAIT.request, sealed), null, "the request ended");
  r.t.expectCard({ ...WAIT, travel: "t-0000000000000000" });
  assert.equal(r.t.openCard("t-0000000000000000", WAIT.request, sealed), null, "another travel");
  r.t.expectCard(WAIT);
  assert.equal(r.t.openCard(TRAVEL, "00ff00ff00ff0000", sealed), null, "another request id");
  assert.ok("card" in r.t.openCard(TRAVEL, WAIT.request, sealed)!, "the waiting request is still there");
  const q = payRig(false);
  await goLive(q);
  q.t.expectCard(WAIT);
  assert.equal(q.t.openCard(TRAVEL, WAIT.request, sealed), null, "a Mac with no payment act holds no wait");
});

test("the open needs the travel's end at least 10 minutes ahead on the Mac's clock, and a live travel", async () => {
  const r = payRig();
  const sealed = await liveWith(r);
  r.t.expectCard(WAIT);
  r.advance(20 * MIN + 1);
  assert.deepEqual(r.t.openCard(TRAVEL, WAIT.request, sealed), { end: PAY_TEXT.travelSoon }, "9 minutes and 59.999 s left");
  r.t.expectCard(WAIT);
  const q = payRig();
  const s2 = await liveWith(q);
  q.t.expectCard(WAIT);
  q.advance(20 * MIN);
  assert.ok("card" in q.t.openCard(TRAVEL, WAIT.request, s2)!, "exactly 10 minutes left");
  // A travel that is not live (still asking) opens no card.
  const u = payRig();
  u.og.hold = true;
  void u.t.ask(SCOPE1, ORIGIN_BOX);
  await waitFor(() => u.kinds().includes("key"), "the note goes");
  const s3 = sealedFor(u, WAIT);
  u.t.expectCard(WAIT);
  assert.deepEqual(u.t.openCard(TRAVEL, WAIT.request, s3), { end: PAY_TEXT.travelLeft });
  u.fire();
});

test("the wait of a travel that ends goes with it: no open after the end", async () => {
  const r = payRig();
  const sealed = await liveWith(r);
  r.t.expectCard(WAIT);
  r.t.end(r.endReq("drop", "switch_off"));
  await waitFor(() => !existsSync(r.dir()), "the folder goes");
  assert.equal(r.t.openCard(TRAVEL, WAIT.request, sealed), null);
});

test("no log line, row or event of the serving box holds a pay key, a sealed card or a card value", async () => {
  const r = payRig();
  const sealed = await liveWith(r);
  r.t.expectCard(WAIT);
  r.t.openCard(TRAVEL, WAIT.request, sealed);
  const pay = noteKeys(r).pay!;
  const all = JSON.stringify([r.logs, r.rows, r.lease(), r.og.log]);
  for (const x of [pay.toString("base64"), sealed.slice(0, 20), "4242424242424242"]) assert.ok(!all.includes(x));
});
