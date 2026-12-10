// The operator's view of an agent's tab (C12, "The operator's view of an agent's tab"; C11, "The operator's view and
// input in an agent's tab"): the ops `tab_view` and `tab_input`, and the events `tab_frame` and `tab_view_end`. The model
// owns the tab's screencast and the input (relay/model.ts, viewPort); this part owns the views, their limits and their
// events. No frame is kept or logged, and no log line holds a key, a text or a coordinate.

import { randomBytes } from "node:crypto";
import { ERR, forFeature, TAB_VIEW_FEATURE, type Answer, type DaemonPeer, type Req, type VIEW_END_REASONS } from "./control.ts";
import { WALL_CLOCK } from "./lease.ts";
import type { ServicePart } from "./part.ts";
import type { Clock } from "./stage1c.ts";
import type { ViewFrame, ViewSink } from "../relay/model.ts";

export const VIEW_ERR = {
  long: "view longer than 10 minutes", notReady: "the agent browser is not ready", notTab: "not a tab of this scope", has: "a view of this tab runs",
  many: "too many views", none: "no view runs", noFrame: "no frame yet", noInput: "the input did not go",
} as const;
export const VIEW_LIMIT_MS = 600_000;
export const VIEWS_MAX = 2;
export const FRAME_MIN_MS = 250;
export const FRAME_MAX_BYTES = 1_048_576;
export const INPUT_WAIT_MS = 5000;

/** The model's side of a view, for one scope's model (relay/model.ts, viewPort). */
export interface ViewPort {
  notReady(): string | null;
  tab(scope: string, targetId: string): number | null;
  start(tabId: number, sink: ViewSink): Promise<void>;
  stop(tabId: number, sink: ViewSink): void;
  input(tabId: number, method: string, params: Record<string, unknown>): Promise<boolean>;
}

export type ViewPartOptions = {
  /** The scope's model's view port, or null when the scope has none (no Chrome link of this service for it). */
  port: (scope: string) => ViewPort | null;
  live: (scope: string) => boolean;
  log: (line: string) => void;
  clock?: Clock;
  /** The view ids: 8 lowercase hex digits (the tests give fixed ones). */
  newId?: () => string;
  inputWaitMs?: number;
};

type Reason = (typeof VIEW_END_REASONS)[number];
type View = {
  id: string; scope: string; tab: string; tabId: number; port: ViewPort; sink: ViewSink; timer: unknown;
  seq: number; w: number; h: number; lastSent: number; frames: number; dropped: number; inputs: number; held: number; ended: boolean;
};

const KEY_CODES: Readonly<Record<string, number>> = {
  Enter: 13, Tab: 9, Backspace: 8, Delete: 46, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34,
};
const BUTTON_BIT: Readonly<Record<string, number>> = { left: 1, right: 2, middle: 4 };
const clamp = (n: number, hi: number) => Math.min(Math.max(Math.round(n), 0), hi - 1);

/** The CDP call of one operator event, in the frame's space `w` by `h` (C12, the forms of `event`). */
export function inputCall(e: Record<string, any>, w: number, h: number, held: number): { method: string; params: Record<string, unknown> } {
  if (e.kind === "mouse") {
    const x = clamp(e.x, w), y = clamp(e.y, h);
    if (e.type === "wheel") return { method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x, y, deltaX: e.dx, deltaY: e.dy, button: "none", buttons: held } };
    if (e.type === "move") return { method: "Input.dispatchMouseEvent", params: { type: "mouseMoved", x, y, button: held ? (held & 1 ? "left" : held & 2 ? "right" : "middle") : "none", buttons: held } };
    const bit = BUTTON_BIT[e.button];
    return { method: "Input.dispatchMouseEvent", params: { type: e.type === "down" ? "mousePressed" : "mouseReleased", x, y, button: e.button, buttons: e.type === "down" ? held | bit : held & ~bit, clickCount: 1 } };
  }
  if (e.type === "text") return { method: "Input.insertText", params: { text: e.text } };
  const named = Object.hasOwn(KEY_CODES, e.key);
  const ch = named ? "" : (e.key as string);
  const code = named ? KEY_CODES[e.key] : /^[a-z]$/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : /^[0-9]$/.test(ch) ? ch.charCodeAt(0) : ch === " " ? 32 : 0;
  const text = e.key === "Enter" ? "\r" : ch;
  if (e.type === "up") return { method: "Input.dispatchKeyEvent", params: { type: "keyUp", key: e.key, windowsVirtualKeyCode: code } };
  return { method: "Input.dispatchKeyEvent", params: { type: text ? "keyDown" : "rawKeyDown", key: e.key, windowsVirtualKeyCode: code, ...(text ? { text } : {}) } };
}

export class ViewPart implements ServicePart {
  readonly ops: ServicePart["ops"] = { tab_view: (req: Req) => this.view(req), tab_input: (req: Req) => this.input(req) };
  private readonly o: ViewPartOptions;
  private readonly clock: Clock;
  private readonly views = new Map<string, View>();
  private readonly daemons = new Set<DaemonPeer>();
  private emit: (ev: Record<string, unknown>) => void = () => {};

  constructor(o: ViewPartOptions) { this.o = o; this.clock = o.clock ?? WALL_CLOCK; }

  features(): readonly string[] { return [TAB_VIEW_FEATURE]; }
  attach(emit: (ev: Record<string, unknown>) => void): void { this.emit = emit; }

  /** The views end with the last control connection whose daemon lists the feature (C12): nobody gets their frames. */
  onHello(_send: (ev: Record<string, unknown>) => void, daemon: DaemonPeer): void {
    if (!daemon.features.includes(TAB_VIEW_FEATURE)) return;
    this.daemons.add(daemon);
    void daemon.closed.then(() => {
      this.daemons.delete(daemon);
      if (this.daemons.size === 0) this.endAll("daemon");
    });
  }

  sessionEnded(scope: string): void { this.endWhere((v) => v.scope === scope, "session_ended"); }

  setSessions(req: Req): void {
    const named = new Set((req.sessions as { scope: string }[]).map((s) => s.scope));
    this.endWhere((v) => !named.has(v.scope), "session_ended");
  }

  stop(): void { this.endAll("service_stop"); }

  private view(req: Req): Answer {
    const scope = req.scope as string, tab = req.tab as string;
    if (!this.o.live(scope)) return { error: ERR.noSession };
    if (req.mode === "stop") {
      const v = [...this.views.values()].find((x) => x.scope === scope && x.tab === tab);
      if (!v) return { error: VIEW_ERR.none };
      this.end(v, "stop");
      return { data: {} };
    }
    const limit = req.limit_ms as number;
    if (limit > VIEW_LIMIT_MS) return { error: VIEW_ERR.long };
    const port = this.o.port(scope);
    if (port === null || port.notReady() !== null) return { error: VIEW_ERR.notReady };
    const tabId = port.tab(scope, tab);
    if (tabId === null) return { error: VIEW_ERR.notTab };
    if ([...this.views.values()].some((x) => x.scope === scope && x.tab === tab)) return { error: VIEW_ERR.has };
    if (this.views.size >= VIEWS_MAX) return { error: VIEW_ERR.many };
    const id = `v-${(this.o.newId ?? newId)()}`;
    const sink: ViewSink = { frame: (f) => this.frame(v, f), end: (reason) => this.end(v, reason) };
    const now = this.clock.now();
    const v: View = { id, scope, tab, tabId, port, sink, timer: null, seq: 0, w: 0, h: 0, lastSent: -Infinity, frames: 0, dropped: 0, inputs: 0, held: 0, ended: false };
    this.views.set(id, v);
    v.timer = this.clock.setTimeout(() => this.end(v, "time"), limit);
    this.o.log(`view: ${id} of the scope ${scope} starts, limit ${limit} ms`);
    port.start(tabId, sink).catch(() => this.end(v, "error"));
    return { data: { view: id, until_ms: now + limit } };
  }

  private async input(req: Req): Promise<Answer> {
    const v = this.views.get(req.view as string);
    if (!v || v.ended) return { error: VIEW_ERR.none };
    if (v.w === 0) return { error: VIEW_ERR.noFrame };
    const e = req.event as Record<string, any>;
    const call = inputCall(e, v.w, v.h, v.held);
    if (e.kind === "mouse" && e.type !== "wheel" && e.type !== "move") v.held = Number(call.params.buttons);
    v.inputs++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), this.o.inputWaitMs ?? INPUT_WAIT_MS); timer.unref(); });
    const ok = await Promise.race([v.port.input(v.tabId, call.method, call.params).catch(() => false), late]).finally(() => clearTimeout(timer));
    return ok ? { data: {} } : { error: VIEW_ERR.noInput };
  }

  /** At most one frame in FRAME_MIN_MS, none above FRAME_MAX_BYTES; a frame in hand is sent or dropped, never kept. */
  private frame(v: View, f: ViewFrame): void {
    if (v.ended) return;
    const now = this.clock.now();
    if (now - v.lastSent < FRAME_MIN_MS || Buffer.byteLength(f.data, "base64") > FRAME_MAX_BYTES) { v.dropped++; return; }
    v.lastSent = now; v.seq++; v.frames++; v.w = f.w; v.h = f.h;
    this.emit(forFeature({ t: "ev", ev: "tab_frame", view: v.id, seq: v.seq, w: f.w, h: f.h, bytes: Buffer.byteLength(f.data, "base64"), jpeg: f.data }, TAB_VIEW_FEATURE));
  }

  private end(v: View, reason: Reason): void {
    if (v.ended) return;
    v.ended = true;
    this.clock.clearTimeout(v.timer);
    this.views.delete(v.id);
    try { v.port.stop(v.tabId, v.sink); } catch { /* the model's own end already dropped it */ }
    this.emit(forFeature({ t: "ev", ev: "tab_view_end", view: v.id, scope: v.scope, tab: v.tab, reason }, TAB_VIEW_FEATURE));
    this.o.log(`view: ${v.id} of the scope ${v.scope} ended (${reason}): ${v.frames} frame(s) sent, ${v.dropped} dropped, ${v.inputs} input(s)`);
  }

  private endWhere(pick: (v: View) => boolean, reason: Reason): void { for (const v of [...this.views.values()]) if (pick(v)) this.end(v, reason); }
  private endAll(reason: Reason): void { this.endWhere(() => true, reason); }
}

const newId = (): string => randomBytes(4).toString("hex");
