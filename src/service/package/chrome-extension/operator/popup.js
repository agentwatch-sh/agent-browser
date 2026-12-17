// The popup. The logic is exported so a Node test can run it; the page wiring
// runs only where there is a document.
import {
  BOX_TEXT, REPOS_UNREAD_TEXT, boxHosts, domainOptions, fetchSendRepos, fetchTargets, isBoxSite, queueSend, readableSites,
  siteOrigins, userChoices, visibleStatus,
} from "./send.js";

export const PICK_TEXT = "Pick a repo or program.";
export const PLACEHOLDER_TEXT = "Pick a repo or program";
export const ACCESS_OFF_TEXT = " (access off)";

// ---- the repo pick (C9) ----

const sameChoice = (a, b) => a.box === b.box && a.user === b.user && a.domain === b.domain;

export function repoRowView(row) {
  return { key: row.key, text: row.label + (row.access ? "" : ACCESS_OFF_TEXT), ticked: row.ticked && row.access };
}

export function repoOptions(rows) {
  const views = rows.map(repoRowView);
  const ticked = rows.filter((_, i) => views[i].ticked);
  const options = views.map((v) => ({ text: v.text, keys: [v.key] }));
  if (ticked.length === 1) return { options, first: views.findIndex((v) => v.ticked) };
  const head = ticked.length === 0
    ? { text: PLACEHOLDER_TEXT, keys: null }
    : { text: `All ${ticked.length}: ${ticked.map((r) => r.label).join(", ")}`, keys: ticked.map((r) => r.key) };
  return { options: [head, ...options], first: 0 };
}

export class RepoPick {
  #read;
  #chosen;
  #render;
  #seq = 0;

  constructor({ read, chosen, render }) {
    this.#read = read;
    this.#chosen = chosen;
    this.#render = render;
    this.state = { kind: "none", box: "", user: "", domain: "" };
  }

  async load() {
    const seq = ++this.#seq;
    const { box, user, domain } = this.#chosen();
    const at = { box, user, domain };
    if (!box || !user || !domain) {
      this.state = { kind: "none", ...at };
      this.#render();
      return;
    }
    this.state = { kind: "reading", ...at };
    this.#render();
    let r;
    try {
      r = await this.#read(box, user, domain);
    } catch {
      r = { kind: "unread", text: REPOS_UNREAD_TEXT };
    }
    // Only the last read counts, and only while its box, user and site are still the chosen ones.
    if (seq !== this.#seq || !sameChoice(this.#chosen(), at)) return;
    if (r.kind === "list") {
      const { options, first } = repoOptions(r.rows);
      this.state = { ...r, ...at, options, choice: first };
    } else {
      this.state = { ...r, ...at };
    }
    this.#render();
  }

  choose(index) {
    const s = this.state;
    if (s.kind !== "list" || !Number.isInteger(index) || index < 0 || index >= s.options.length) return;
    s.choice = index;
    this.#render();
  }

  // The placeholder gives [], which the worker refuses: it never falls back to the default receivers.
  profiles() {
    const s = this.state;
    if (s.kind !== "list" || !sameChoice(s, this.#chosen())) return null;
    return [...(s.options[s.choice].keys ?? [])];
  }
}

// `ready`: the popup's other checks (a tab, a site that is no box, a box and a user).
export function sendControl(ready, repos, chosen) {
  if (repos.kind === "reading" || !sameChoice(repos, chosen)) return { disabled: true, note: "" };
  if (repos.kind === "list") {
    const none = repos.options[repos.choice].keys === null;
    return { disabled: !ready || none, note: none ? PICK_TEXT : "" };
  }
  const out = { disabled: !ready, note: typeof repos.text === "string" ? repos.text : "" };
  if (repos.link) out.link = repos.link;
  return out;
}

// An option's value is its index, never a row key: a key can take any text. A label is only ever text, never markup.
export function renderRepoPick(doc, select, pick) {
  const s = pick.state;
  const options = s.kind === "list" ? s.options : [];
  select.replaceChildren(...options.map((o, i) => {
    const el = doc.createElement("option");
    el.value = String(i);
    el.textContent = o.text;
    el.disabled = o.keys === null;
    el.selected = i === s.choice;
    return el;
  }));
  if (s.kind === "list") select.value = String(s.choice);
  select.onchange = () => pick.choose(Number(select.value));
}

// The Send click. permissions.request is the first statement, before any
// await, so Chrome counts it as the user's gesture. Chrome closes this popup
// when it shows its permission dialog, so in the same task the send goes to
// storage.session, where the worker finds it once Chrome gives the access; a
// closing popup stops nothing. Only a popup that stays open sees a denial and
// reports it.
export async function onSendClick(chrome, ctx) {
  const asked = chrome.permissions.request({ origins: siteOrigins(ctx.domain) });
  const queued = Promise.resolve(queueSend(chrome, ctx)).catch(() => {});
  let granted = false;
  try {
    granted = await asked;
  } catch {
    granted = false;
  }
  await queued;
  if (granted) return;
  await chrome.storage.session.remove("pendingSend");
  await chrome.storage.session.set({
    lastSend: {
      state: "error", text: `Chrome did not give access to ${ctx.domain}.`, domain: ctx.domain, at: Date.now(),
    },
  });
}

function show(el, text, link) {
  el.replaceChildren(document.createTextNode(text));
  if (link) {
    const a = document.createElement("a");
    a.href = link;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = " Open the login page.";
    el.append(a);
  }
}

async function start() {
  const $ = (id) => document.getElementById(id);
  const status = $("status");
  const sendBtn = $("send");
  const domainSel = $("domain");
  const boxSel = $("box");
  const userSel = $("user");
  const userNote = $("user-note");
  const siteNote = $("site-note");
  const reposGroup = $("repos");
  const repoSel = $("repo-pick");
  const reposNote = $("repos-note");
  let tab = null;
  let host = "";
  let boxes = [];

  const isBoxDomain = () => Boolean(tab && domainSel.value && isBoxSite(domainSel.value, host, boxHosts(boxes)));
  // No repo read for a site that is never sent.
  const repoChoice = () => ({
    box: boxSel.value, user: userSel.value, domain: tab && !isBoxDomain() ? domainSel.value : "",
  });
  let shown = null;
  const pick = new RepoPick({
    read: (box, user, domain) => fetchSendRepos(fetch, box, user, domain),
    chosen: repoChoice,
    render: () => {
      if (pick.state !== shown) {
        shown = pick.state;
        renderRepoPick(document, repoSel, pick);
        reposGroup.hidden = shown.kind !== "list";
      }
      refreshSend();
    },
  });
  const loadRepos = () => {
    pick.load().catch(() => {});
  };

  // A domain that reaches a saved box's sign-in is never sent (the worker
  // refuses it too).
  const refreshSend = () => {
    const boxSite = isBoxDomain();
    if (tab) siteNote.textContent = boxSite ? BOX_TEXT : "";
    const ready = !boxSite && Boolean(tab && domainSel.value && boxSel.value && userSel.value);
    const c = sendControl(ready, pick.state, repoChoice());
    sendBtn.disabled = c.disabled;
    show(reposNote, c.note, c.link);
  };
  const fill = (sel, values) => {
    sel.replaceChildren(...values.map((v) => Object.assign(document.createElement("option"), { value: v, textContent: v })));
  };

  let last = null;
  const showLast = () => {
    const v = visibleStatus(last, domainSel.value);
    if (v) show(status, v.text, v.link);
    else status.textContent = "";
  };
  ({ lastSend: last } = await chrome.storage.session.get("lastSend"));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "session" && changes.lastSend) {
      last = changes.lastSend.newValue;
      showLast();
    }
  });

  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const u = new URL(active?.url ?? "");
    if (u.protocol === "https:" || u.protocol === "http:") host = u.hostname;
  } catch {
    host = "";
  }
  const { choices, chosen } = host ? await domainOptions(chrome, active.id, host) : { choices: [], chosen: "" };
  if (choices.length === 0) {
    siteNote.textContent = "Open the site you want to send in this tab first.";
  } else {
    tab = { tabId: active.id, url: active.url };
    fill(domainSel, choices);
    domainSel.value = chosen;
  }
  showLast();

  ({ boxes = [] } = await chrome.storage.local.get("boxes"));
  fill(boxSel, boxes);
  $("no-box").hidden = boxes.length > 0;
  $("add-box").addEventListener("click", () => chrome.runtime.openOptionsPage());

  async function loadUsers() {
    userNote.textContent = "";
    fill(userSel, []);
    loadRepos();
    if (!boxSel.value) return;
    const box = boxSel.value;
    const r = await fetchTargets(fetch, box);
    if (box !== boxSel.value) return;
    if (r.kind !== "ok") {
      show(userNote, r.text, r.link);
      return;
    }
    const choices = userChoices(r.users);
    fill(userSel, choices.map((c) => c.name));
    for (const [i, c] of choices.entries()) {
      if (!c.disabled) continue;
      userSel.options[i].disabled = true;
      userSel.options[i].title = c.reason;
    }
    // The first user that can be chosen is the selected one.
    const first = [...userSel.options].find((o) => !o.disabled);
    userSel.value = first ? first.value : "";
    const reasons = choices.filter((c) => c.disabled).map((c) => c.reason).join(" ");
    if (choices.length < r.users.length) {
      const login = `Log in to ${new URL(box).host} with your password first.`;
      show(userNote, reasons ? `${reasons} ${login}` : login, box + "/login?next=/browser");
    } else if (reasons) {
      userNote.textContent = reasons;
    }
    loadRepos();
  }
  boxSel.addEventListener("change", loadUsers);
  domainSel.addEventListener("change", () => {
    loadRepos();
    showLast();
  });
  userSel.addEventListener("change", loadRepos);
  await loadUsers();

  sendBtn.addEventListener("click", () => {
    sendBtn.disabled = true;
    // null without a shown list: the send then has no profiles.
    const profiles = pick.profiles();
    onSendClick(chrome, {
      ...tab, domain: domainSel.value, box: boxSel.value, user: userSel.value, ...(profiles ? { profiles } : {}),
    }).finally(refreshSend);
  });

  async function renderSites() {
    const list = $("sites");
    const granted = await chrome.permissions.getAll();
    const sites = readableSites(granted.origins ?? [], boxes);
    list.replaceChildren();
    $("no-sites").hidden = sites.length > 0;
    for (const origin of sites) {
      const li = document.createElement("li");
      const span = document.createElement("span");
      span.textContent = origin;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "Remove";
      btn.addEventListener("click", async () => {
        await chrome.permissions.remove({ origins: [origin] });
        await renderSites();
      });
      li.append(span, btn);
      list.append(li);
    }
  }
  await renderSites();
  refreshSend();
}

if (typeof document !== "undefined" && typeof chrome !== "undefined" && document.getElementById("send")) {
  start();
}
