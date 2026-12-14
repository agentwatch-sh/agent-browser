// The username fix's lines of test/vectors/control.json (C12, the stored sign-ins: the username fix, the feature
// sign_ins_username): its key `signInsUsername`, the fake's stand-ins of the part in `state.sign_ins`, the feature in the
// fake's hello, and the scan's canary of the new username.
//
//   node test/vectors/gen-sign-ins-username.mjs           writes them into control.json, and keeps each other key as it is
//   node test/vectors/gen-sign-ins-username.mjs --print   prints the file that it would write, and writes nothing
//
// Each pane's seal is the seal that screen-seal.js makes with the vectors' fixed test keys (test/sign-in-seal.ts gives the
// same text; sign-in-seals.mjs makes them again with agentwatch's own screen-seal.js). test/contracts-c12.test.ts checks
// that control.json is this script's output. Every key and every value here is a made-up TEST value.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { sealPayload, testBytes, publicB64 } = await import(new URL("../sign-in-seal.ts", import.meta.url).href);
const FILE = new URL("./control.json", import.meta.url);
const v = JSON.parse(readFileSync(FILE, "utf8"));
const S = v.state.sign_ins;

const NEW_USER = "canary.new.user.at.staging.example.test";
if (!v.signInScan.canaries.includes(NEW_USER)) v.signInScan.canaries.push(NEW_USER);
const [USER, PASS, PASSPHRASE] = v.signInScan.canaries;
const AT = "2026-11-10T20:00:00Z";
const STALE_AT = "2026-11-10T19:57:59Z";
const keysOf = (id) => ({ ephemeral: testBytes(`ephemeral ${id}`), sender: testBytes(`sender ${id}`) });
const ridOf = (id) => Buffer.from(`username fix ${id} rid`).toString("base64url");
const VIEWER_SECRET = testBytes("the card key of the username fix's vectors");
const VIEWER = publicB64(VIEWER_SECRET);
const LOW_ORDER = Buffer.alloc(32).toString("base64");
/** Made-up base64url bytes from a label, in the form of a sealed part's field. */
const standIn = (label, n) => createHash("sha256").update(`test, not a seal: ${label}`).digest().subarray(0, n).toString("base64url");

const by = { daemon: { kind: "daemon", user: "ann", via: "daemon" }, operator: { kind: "operator", user: "ann", via: "web" }, token: { kind: "token", user: "ann", via: "cli" } };
const req = (id, op, kind, fields = {}) => ({ t: "req", id, op, by: by[kind], ...fields });
const ok = (id, data) => ({ t: "res", id, ok: true, data });
const no = (id, error) => ({ t: "res", id, ok: false, error });
const paneSeal = (id, payload, fields, at = AT) => {
  const rid = ridOf(id);
  const s = sealPayload(payload, { purpose: "browser-sign-in", fields: { ...fields, rid, at } }, S.pane_key, keysOf(id));
  return { text: s.sealed, sender: s.senderPublicB64, rid, at };
};
const usernameSeal = (id, credential, username) => paneSeal(id, { username }, { op: "sign_in_username_fix", id: credential, field: "username" });

// The fake's stand-ins (C12, the fake: it opens no seal and seals nothing).
const FIX_EXPIRES = "2099-12-31T00:00:00.000Z";
const FIX_SEALED = { epk: standIn("the fix's epk", 32), iv: standIn("the fix's iv", 12), ct: standIn("the fix's ct", 64), tag: standIn("the fix's tag", 16) };
const SHOWN = { text: `aw1:${standIn("the shown seal", 32)}`, sender: Buffer.from(testBytes("the shown seal's sender")).toString("base64"), rid: Buffer.from("username fix shown rid").toString("base64url"), at: "2026-11-10T20:00:00.000Z" };
/** The fake's fix of a record (C12, the fake): its id from the credential, the gen and the scope, and the stand-ins. */
const fixOf = (credential, gen, scope) => ({ v: 1, id: `u-${createHash("sha256").update(`fake username fix ${credential} ${gen} ${scope}`).digest("hex").slice(0, 16)}`, credential, gen, scope, expires: FIX_EXPIRES, sealed: { ...FIX_SEALED } });

const rec = (id, name, origin) => ({ id, name, origin, path: "/login", send_to: [origin] });
const SITE = rec("c-3c000001", "u-site", "https://a.example"), OFFER = rec("c-3c000002", "u-offer", "https://a.example"), FAR = rec("c-3c000003", "u-far", "https://b.example");
const sealedRecord = (r, o) => ({ v: 1, id: r.id, gen: o.gen, name: r.name, origin: r.origin, path: r.path, send_to: [...r.send_to], repos: null, by: o.by, approved: o.by !== "offer" });
const file = (record, via) => ({ ...record, state: record.approved ? "usable" : "offered", added: { at: AT, by: "ann", via }, changed: null, sealed: { ...S.sealed } });

const site1 = sealedRecord(SITE, { gen: 1, by: "operator" }), offer1 = sealedRecord(OFFER, { gen: 1, by: "offer" }), far1 = sealedRecord(FAR, { gen: 1, by: "operator" });
const site2 = sealedRecord(SITE, { gen: 2, by: "operator" });
const fix1 = fixOf(SITE.id, 1, "web-1"), fix2 = fixOf(SITE.id, 2, "web-1");
const good = usernameSeal("un22", SITE.id, NEW_USER);
const sessions = [
  { scope: "web-1", repo: "owner/repo", roots: [{ pid: 3200, start: 7000 }], cgroup: null, lifetime_id: "lt-un01", mcp_token: null },
  { scope: "web-3", repo: null, roots: [{ pid: 3250, start: 7050 }], cgroup: null, lifetime_id: null, mcp_token: null },
];

/** Each line: its note, its request and its answer; `fix_of` names the line whose answer's fix it sends (with `fix_change`). */
const L = (note, r, res, extra = {}) => ({ note, req: r, res, ...extra });
const requests = [
  L("set_sessions: web-1 of the repo owner/repo (its list owner-repo holds a.example and old.example) and web-3 with no repo", req("un1", "set_sessions", "daemon", { sessions, remote: [], box: { hosts: [], cookie_names: [] } }), ok("un1", {})),
  L("a username fix before the first sign_ins", req("un2", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un2", SITE.id, NEW_USER) }), no("un2", "the stored sign-ins have no snapshot yet")),
  L("sign_ins: no key, no record", req("un3", "sign_ins", "daemon", { key: null, records: [] }), ok("un3", { records: 0 })),
  L("a username fix in the state none", req("un4", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un4", SITE.id, NEW_USER) }), no("un4", "the store is not set up")),
  L("sign_ins_setup by the operator", req("un5", "sign_ins_setup", "operator", { sealed: paneSeal("un5", { passphrase: PASSPHRASE }, { op: "sign_ins_setup" }) }), ok("un5", { key: { ...S.key } })),
  L("sign_ins: the key, no record", req("un6", "sign_ins", "daemon", { key: { ...S.key }, records: [] }), ok("un6", { records: 0 })),
  L("sign_in_seal by the operator: u-site of https://a.example", req("un7", "sign_in_seal", "operator", { record: SITE, offer: false, sealed: paneSeal("un7", { username: USER, password: PASS }, { op: "sign_in_seal", id: SITE.id, name: SITE.name, origin: SITE.origin, path: SITE.path, send_to: SITE.send_to.join(" "), offer: "false" }) }), ok("un7", { record: site1, sealed: { ...S.sealed } })),
  L("an agent's offer: u-offer of https://a.example, which waits", req("un8", "sign_in_seal", "token", { record: OFFER, offer: true, sealed: paneSeal("un8", { username: USER, password: PASS }, { op: "sign_in_seal", id: OFFER.id, name: OFFER.name, origin: OFFER.origin, path: OFFER.path, send_to: OFFER.send_to.join(" "), offer: "true" }) }), ok("un8", { record: offer1, sealed: { ...S.sealed } })),
  L("sign_ins: u-site, the offer, and u-far of https://b.example (off the list of owner-repo; a stand-in sealed part)", req("un9", "sign_ins", "daemon", { key: { ...S.key }, records: [file(site1, "web"), file(offer1, "cli"), file(far1, "web")] }), ok("un9", { records: 3 })),
  L("a username fix by the operator's kind: only an agent's kind", req("un10", "sign_in_username_fix", "operator", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un10", SITE.id, NEW_USER) }), no("un10", "bad request")),
  L("a show by an agent's kind: an operator act", req("un11", "sign_in_username_show", "token", { fix: fix1, viewer: VIEWER }), no("un11", "not the operator")),
  L("an approval by an agent's kind: an operator act", req("un12", "sign_in_username_approve", "token", { fix: fix1 }), no("un12", "not the operator")),
  L("a username fix of a scope that is no session", req("un13", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-9", sealed: usernameSeal("un13", SITE.id, NEW_USER) }), no("un13", "no such session")),
  L("a username fix of an id that the snapshot does not hold", req("un14", "sign_in_username_fix", "token", { credential: "c-3c0000ff", scope: "web-1", sealed: usernameSeal("un14", "c-3c0000ff", NEW_USER) }), no("un14", "there is no stored sign-in with this id")),
  L("a username fix of a record off the session's list: the answer of an unknown id", req("un15", "sign_in_username_fix", "token", { credential: FAR.id, scope: "web-1", sealed: usernameSeal("un15", FAR.id, NEW_USER) }), no("un15", "there is no stored sign-in with this id")),
  L("a username fix of an offer that waits", req("un16", "sign_in_username_fix", "token", { credential: OFFER.id, scope: "web-1", sealed: usernameSeal("un16", OFFER.id, NEW_USER) }), no("un16", "the stored sign-in waits for the operator's approval")),
  L("an empty new username (state.sign_ins.empty_username)", req("un17", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un17", SITE.id, "") }), no("un17", "the new username is empty")),
  L("a new username of 257 code points (state.sign_ins.long_username)", req("un18", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un18", SITE.id, "x".repeat(257)) }), no("un18", "the new username has more than 256 characters")),
  L("a new username with a line feed (state.sign_ins.control_username)", req("un19", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un19", SITE.id, "test\nuser") }), no("un19", "the new username holds a control character")),
  L("a new username with white space at its end (state.sign_ins.space_username)", req("un20", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un20", SITE.id, "test.user ") }), no("un20", "the new username has white space at its start or its end")),
  L("a seal more than 120 s old (state.sign_ins.stale_seal)", req("un21", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: { text: S.stale_seal, sender: Buffer.from(testBytes("sender un21")).toString("base64"), rid: ridOf("un21"), at: STALE_AT } }), no("un21", "the sealed value cannot be opened")),
  L("the username fix of u-site by web-1: a fix that waits for the operator; no record changes", req("un22", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: good }), ok("un22", { fix: fix1 })),
  L("the same seal again: a rid that the service keeps", req("un23", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: { ...good } }), no("un23", "the sealed value cannot be opened")),
  L("the operator's card shows the fix: the new username sealed to the card's key", req("un24", "sign_in_username_show", "operator", { fix: fix1, viewer: VIEWER }), ok("un24", { shown: { ...SHOWN } }), { fix_of: "un22" }),
  L("a card key of low order", req("un25", "sign_in_username_show", "operator", { fix: fix1, viewer: LOW_ORDER }), no("un25", "the viewer key is not valid"), { fix_of: "un22" }),
  L("a fix whose scope a program changed", req("un26", "sign_in_username_show", "operator", { fix: { ...fix1, scope: "web-3" }, viewer: VIEWER }), no("un26", "the username fix cannot be opened"), { fix_of: "un22", fix_change: { scope: "web-3" } }),
  L("a fix with one more key", req("un27", "sign_in_username_approve", "operator", { fix: { ...fix1, x: 1 } }), no("un27", "the username fix cannot be opened"), { fix_of: "un22", fix_change: { x: 1 } }),
  L("the operator's one click: u-site with the new username and its own password and fields, gen 2", req("un28", "sign_in_username_approve", "operator", { fix: fix1 }), ok("un28", { record: site2, sealed: { ...S.sealed } }), { fix_of: "un22" }),
  L("the same fix again: approved at most once", req("un29", "sign_in_username_approve", "operator", { fix: fix1 }), no("un29", "this username fix is gone"), { fix_of: "un22" }),
  L("a show of the approved fix", req("un30", "sign_in_username_show", "operator", { fix: fix1, viewer: VIEWER }), no("un30", "this username fix is gone"), { fix_of: "un22" }),
  L("sign_ins: u-site at gen 2, the offer and u-far", req("un31", "sign_ins", "daemon", { key: { ...S.key }, records: [file(site2, "web"), file(offer1, "cli"), file(far1, "web")] }), ok("un31", { records: 3 })),
  L("another username fix of u-site, at gen 2", req("un32", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un32", SITE.id, NEW_USER) }), ok("un32", { fix: fix2 })),
  L("sign_ins without u-site: its id is a removed id", req("un33", "sign_ins", "daemon", { key: { ...S.key }, records: [file(offer1, "cli"), file(far1, "web")] }), ok("un33", { records: 2 })),
  L("the approval of a fix of a removed record", req("un34", "sign_in_username_approve", "operator", { fix: fix2 }), no("un34", "this username fix is gone"), { fix_of: "un32" }),
  L("a username fix of the removed record", req("un35", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("un35", SITE.id, NEW_USER) }), no("un35", "there is no stored sign-in with this id")),
  L("the operator locks the store", req("un36", "sign_ins_lock", "operator"), ok("un36", {})),
  L("a username fix while the store is locked", req("un37", "sign_in_username_fix", "token", { credential: OFFER.id, scope: "web-1", sealed: usernameSeal("un37", OFFER.id, NEW_USER) }), no("un37", "the store is locked")),
  L("a show while the store is locked", req("un38", "sign_in_username_show", "operator", { fix: fix2, viewer: VIEWER }), no("un38", "the store is locked"), { fix_of: "un32" }),
  L("an approval while the store is locked", req("un39", "sign_in_username_approve", "operator", { fix: fix2 }), no("un39", "the store is locked"), { fix_of: "un32" }),
];
const withoutFeature = [
  L("sign_in_username_fix to a service whose hello has no feature sign_ins_username: unsupported", req("unw1", "sign_in_username_fix", "token", { credential: SITE.id, scope: "web-1", sealed: usernameSeal("unw1", SITE.id, NEW_USER) }), no("unw1", "unsupported")),
  L("sign_in_username_show to a service whose hello has no feature sign_ins_username: unsupported", req("unw2", "sign_in_username_show", "operator", { fix: fix1, viewer: VIEWER }), no("unw2", "unsupported")),
  L("sign_in_username_approve to a service whose hello has no feature sign_ins_username: unsupported", req("unw3", "sign_in_username_approve", "operator", { fix: fix1 }), no("unw3", "unsupported")),
];

const text = (id) => requests.find((x) => x.req.id === id).req.sealed.text;
Object.assign(S, {
  empty_username: text("un17"), long_username: text("un18"), control_username: text("un19"), space_username: text("un20"),
  fix_expires: FIX_EXPIRES, fix_sealed: { ...FIX_SEALED }, shown: { ...SHOWN },
});
v.signInsUsername = {
  note: "The username fix (C12, the stored sign-ins: the feature sign_ins_username). requests: lines that run in their order on a new fake or service whose hello has the feature, after no other line; the fake's lists are the state's (owner-repo of the repo owner/repo holds a.example and old.example). Each pane's seal is a seal of screen-seal.js with the vectors' fixed test keys (gen-sign-ins-username.mjs and sign-in-seals.mjs write them), with the canaries of signInScan. The fake answers its own fix of a record (its id from the credential, the gen and the scope; state.sign_ins.fix_expires and fix_sealed), state.sign_ins.shown and the stand-in sealed parts. The real service makes each fix, shown seal and sealed part from new random bytes: a test sends the service's own fix in each later line whose fix_of names the line of that fix (with fix_change merged in), and the service's own key and sealed parts in the later sign_ins. viewer is the test key of the operator's card. withoutFeature: the three ops to a service whose hello has no sign_ins_username: unsupported.",
  feature: "sign_ins_username",
  viewer: { note: "TEST key only: the private half is SHA-256 of \"test, not a key: the card key of the username fix's vectors\".", secret_hex: Buffer.from(VIEWER_SECRET).toString("hex"), public: VIEWER },
  requests,
  withoutFeature,
};

// The fake has the feature: its hello lists it.
const fakeHello = v.hellos.find((h) => h.line.features.includes("fake"));
if (!fakeHello.line.features.includes("sign_ins_username")) fakeHello.line.features.push("sign_ins_username");
fakeHello.note = "the hello of agent-browser service --fake (agentwatch's hermetic tests): the features fake, mcp_token, remote_scopes, sign_ins, sign_ins_agent, repo_profiles, starts_held, sign_ins_username and programs";

const out = JSON.stringify(v, null, 1) + "\n";
if (process.argv.includes("--print")) process.stdout.write(out);
else writeFileSync(FILE, out);
