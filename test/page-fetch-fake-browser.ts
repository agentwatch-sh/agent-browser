// The fake browser of the page-fetch command's tests (test/page-fetch-cli.test.ts) and of page-capture's
// (test/page-capture-cli.test.ts): one CDP connection in this process, as Chrome answers. Every host here is a test value.

import type { Cdp } from "../src/page-fetch-cli.ts";

/**
 * A fake browser on one CDP connection, as Chrome answers page-fetch's commands: a browser context, a target and its
 * flat session, the page's commands, a navigation whose requests pause in Fetch, a child session (a frame) and a popup,
 * and the conversion's answer. `requests` are the page's own requests after its load (each answered continue or fail).
 */
export class FakeBrowser implements Cdp {
  readonly sent: { method: string; params: any; sessionId?: string }[] = [];
  readonly answers = new Map<string, "continue" | "fail">();
  private readonly fns = new Set<(m: any) => void>();
  private readonly waiting = new Map<string, (how: "continue" | "fail") => void>();
  private n = 0;
  hang = new Set<string>();
  /** The main document's status and the title that the check read sees. */
  status = 200;
  title = "A test page";
  failing = new Set<string>();
  requests: { url: string; method?: string; type?: string; session?: "frame" | "popup" | "shared" | "sw" | "socket" | "worklet" }[] = [];
  /** The requests that left before their guard (as Chrome sends them when nothing holds the target). */
  readonly leaked: string[] = [];
  /** The sessions on which the code sent Runtime.runIfWaitingForDebugger, and those that it detached. */
  readonly resumed: string[] = [];
  readonly detached: string[] = [];
  /** The browser's own auto-attach with waitForDebuggerOnStart (Target.setAutoAttach with no session). */
  private autoAttach = false;
  private readonly runs = new Map<string, () => void>();
  closed = 0;
  disposed: string[] = [];
  private readonly closers = new Set<() => void>();
  private readonly hung = new Set<(e: Error) => void>();
  private dead = false;
  listen(fn: (m: any) => void) { this.fns.add(fn); }
  onClose(fn: () => void) { this.closers.add(fn); }
  /** Chrome ends by itself (a signal to the process group, a crash): its pipe closes, and each command fails. */
  crash() { this.dead = true; for (const r of [...this.hung]) r(new Error("Chrome closed its debugging pipe")); for (const f of [...this.closers]) f(); }
  /** A new target of the browser: with the browser's auto-attach it waits for its session's run; else it runs at once. */
  private async start(sessionId: string, info: any, url: string, type: string): Promise<"held" | "continue" | "fail" | "leaked"> {
    if (!this.autoAttach) { this.leaked.push(url); return "leaked"; }
    this.emit("Target.attachedToTarget", { sessionId, targetInfo: info, waitingForDebugger: true });
    const ran = new Promise<void>((r) => this.runs.set(sessionId, r));
    const out = await Promise.race([ran.then(() => "ran" as const), new Promise<"held">((r) => setTimeout(() => r("held"), 400))]);
    if (out === "held") return "held";
    // It runs: its first request pauses only on a session that enabled Fetch before the run.
    if (!this.sent.some((x) => x.method === "Fetch.enable" && x.sessionId === sessionId)) { this.leaked.push(url); return "leaked"; }
    return this.pause(url, sessionId, type);
  }
  private emit(method: string, params: any, sessionId?: string) { setImmediate(() => { for (const f of [...this.fns]) f({ method, params, ...(sessionId ? { sessionId } : {}) }); }); }
  private pause(url: string, sessionId: string, type = "Fetch", method = "GET", frameId = "F1"): Promise<"continue" | "fail"> {
    const id = `req-${++this.n}`;
    const p = new Promise<"continue" | "fail">((r) => this.waiting.set(id, r));
    this.emit("Fetch.requestPaused", { requestId: id, request: { url, method }, resourceType: type, frameId, networkId: id }, sessionId);
    return p.then((how) => { this.answers.set(url, how); return how; });
  }
  async send(method: string, params: any = {}, sessionId?: string): Promise<any> {
    this.sent.push({ method, params, sessionId });
    if (this.dead) throw new Error("Chrome closed its debugging pipe");
    if (this.hang.has(method)) return new Promise((_, reject) => this.hung.add(reject));
    if (this.failing.has(method)) throw new Error(`${method} failed`);
    switch (method) {
      case "Target.createBrowserContext": return { browserContextId: "CTX" };
      case "Target.setAutoAttach":
        if (sessionId === undefined && params.waitForDebuggerOnStart === true) {
          this.autoAttach = true;
          // A page of another context (Chrome's default one): the code lets it run and detaches it.
          this.emit("Target.attachedToTarget", { sessionId: "O1", targetInfo: { type: "page", targetId: "T0", browserContextId: "DEFAULT", url: "about:blank" }, waitingForDebugger: false });
        }
        return {};
      case "Runtime.runIfWaitingForDebugger": this.resumed.push(sessionId!); this.runs.get(sessionId!)?.(); return {};
      case "Target.detachFromTarget": this.detached.push(params.sessionId); return {};
      case "Target.createTarget":
        if (this.autoAttach) this.emit("Target.attachedToTarget", { sessionId: "S1", targetInfo: { type: "page", targetId: "T1", browserContextId: "CTX", url: "about:blank" }, waitingForDebugger: true });
        return { targetId: "T1" };
      case "Target.attachToTarget": return { sessionId: params.targetId === "T1" ? "S1" : "P1" };
      case "Target.disposeBrowserContext": this.disposed.push(params.browserContextId); return {};
      case "Page.getFrameTree": return { frameTree: { frame: { id: sessionId === "S1" ? "F1" : "PF" } } };
      case "Page.createIsolatedWorld": return { executionContextId: ++this.n };
      case "Fetch.continueRequest": case "Fetch.failRequest": {
        const r = this.waiting.get(params.requestId);
        this.waiting.delete(params.requestId);
        r?.(method === "Fetch.continueRequest" ? "continue" : "fail");
        return {};
      }
      case "Runtime.evaluate": {
        const e = String(params.expression);
        if (e.includes("/*aw-fetch:check*/")) return { result: { value: { title: this.title, text: "", frames: [], marks: { click: [], check: [] } } } };
        if (e.includes("/*aw-fetch:convert*/")) return { result: { value: { title: "A test page", url: "https://pages.example.test/docs/a-secret-path?token=test-query-value", content: "# A test page\n\n" + "The text of the test page. ".repeat(20), whole: false, fallback: false, consentLayer: false } } };
        return { result: {} };
      }
      case "Page.navigate": return this.navigate(String(params.url));
      default: return {};
    }
  }
  private async navigate(url: string): Promise<any> {
    // Chrome's request of a URL has no fragment.
    url = url.replace(/#.*$/, "");
    if ((await this.pause(url, "S1", "Document")) === "fail") return { frameId: "F1", errorText: "net::ERR_BLOCKED_BY_CLIENT" };
    void (async () => {
      this.emit("Network.requestWillBeSent", { requestId: "doc", request: { url }, type: "Document", frameId: "F1" }, "S1");
      this.emit("Network.responseReceived", { requestId: "doc", type: "Document", frameId: "F1", response: { url, status: this.status, mimeType: "text/html" } }, "S1");
      this.emit("Page.frameNavigated", { frame: { id: "F1", url } }, "S1");
      this.emit("Network.loadingFinished", { requestId: "doc" }, "S1");
      // The page stays busy while its own requests run.
      this.emit("Network.requestWillBeSent", { requestId: "hold", request: { url: "https://cdn.example.test/hold" } }, "S1");
      this.emit("Page.loadEventFired", { timestamp: 1 }, "S1");
      await new Promise((r) => setTimeout(r, 10));
      for (const q of this.requests) {
        if (q.session === "frame") {
          this.emit("Target.attachedToTarget", { sessionId: "C1", targetInfo: { type: "iframe", url: q.url, targetId: "C1T" }, waitingForDebugger: true }, "S1");
          await new Promise((r) => setTimeout(r, 30));
          await this.pause(q.url, "C1", "Document", q.method ?? "GET", "F2");
        } else if (q.session === "popup") {
          // Chrome's discover event of a new page; with the browser's auto-attach the page also waits for its run.
          this.emit("Target.targetCreated", { targetInfo: { type: "page", targetId: "T2", openerId: "T1", browserContextId: "CTX", url: "" } });
          this.answers.set(q.url, (await this.start("P1", { type: "page", targetId: "T2", openerId: "T1", browserContextId: "CTX", url: "" }, q.url, "Document")) as any);
        } else if (q.session === "shared") {
          this.answers.set(q.url, (await this.start("W1", { type: "shared_worker", targetId: "W1T", browserContextId: "CTX", url: "https://pages.example.test/docs/shared.js" }, q.url, "Fetch")) as any);
        } else if (q.session === "sw") {
          // A service worker: the browser attaches it, and so does the tab's own auto-attach.
          this.emit("Target.attachedToTarget", { sessionId: "SW2", targetInfo: { type: "service_worker", targetId: "SWT", browserContextId: "CTX", url: "https://pages.example.test/docs/sw.js" }, waitingForDebugger: true }, "S1");
          const out = await this.start("SW1", { type: "service_worker", targetId: "SWT", browserContextId: "CTX", url: "https://pages.example.test/docs/sw.js" }, q.url, "Fetch");
          this.answers.set(q.url, (this.resumed.includes("SW2") ? "leaked" : out) as any);
        } else if (q.session === "worklet") {
          // A target of the fetch's context of a type that has no guard.
          this.answers.set(q.url, (await this.start("WL1", { type: "worklet", targetId: "WLT", browserContextId: "CTX", url: "https://pages.example.test/docs/worklet.js" }, q.url, "Fetch")) as any);
        } else if (q.session === "socket") {
          this.emit("Network.webSocketCreated", { requestId: `ws-${++this.n}`, url: q.url }, "S1");
          await new Promise((r) => setTimeout(r, 20));
        } else await this.pause(q.url, "S1", q.type ?? "Script", q.method ?? "GET");
      }
      this.emit("Network.loadingFinished", { requestId: "hold" }, "S1");
    })();
    return { frameId: "F1", loaderId: "L1" };
  }
}
