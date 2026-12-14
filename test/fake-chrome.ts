// A fake Chrome for the tests. It speaks the part of the DevTools Protocol this package uses, on
// 127.0.0.1, over a WebSocket at /devtools/browser/<id> as Chrome does. Pages are fixtures: a small
// DOM (elements with boxes, text and click handlers) whose page code runs in a node:vm context, so
// outline, text, click, type, eval and fetch run the library's real page functions. It starts no
// browser, and its page fetch() and downloads reach only http://127.0.0.1 (the test's own fixture
// server). It records every CDP call, so a test can prove which tabs were never touched.
//
// For `record` it also screencasts (real JPEG frames, acknowledged one at a time), emulates a device
// size, and gives page code the DOM calls the recording overlay uses. Like Google Sheets, it refuses
// innerHTML (Trusted Types), a <style> element and an inline style attribute (a strict style-src).
// With `backgroundTabs` on, a tab that agent-browser opens is not in front, as in Chrome: its page is
// hidden and Chrome draws it only in some cases (see FakePage.background). A page in a window of its
// own (Target.createTarget with newWindow) is the front tab of a window that is not active, as on
// Linux with --disable-backgrounding-occluded-windows: its page is visible and draws, and it has no
// focus until a press in it activates its window or an activation does (FakeChrome.focusedWindow).

import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type Server } from "node:http";
import { basename, join } from "node:path";
import vm from "node:vm";
import { crc32, deflateSync } from "node:zlib";
import { WebSocketServer, type WebSocket } from "ws";
import { done, tempDir } from "./temp-dirs.ts";

export type ElementSpec = {
  tag: string;
  id?: string;
  text?: string;
  attrs?: Record<string, string>;
  /** x, y, width, height in CSS pixels. Default: one 30 px row per element, in order. */
  rect?: [number, number, number, number];
  hidden?: boolean;
  value?: string;
  /** position: fixed: the element does not move when the page scrolls (FakeChrome.scrolls). */
  fixed?: boolean;
  onclick?: (page: FakePage, el: FakeElement) => void | Promise<void>;
  onhover?: (page: FakePage, el: FakeElement) => void;
};
export type PageSpec = { title?: string; text?: string; elements?: ElementSpec[]; onload?: (page: FakePage) => void };
/** A fixture site: the page for a URL, or undefined for an empty page. */
export type Site = (url: URL) => PageSpec | undefined;

export type Call = { method: string; params: any; sessionId?: string; targetId?: string; /** When the fake got it (Date.now()). */ t: number };

/** A 1x1 PNG. */
export const PNG_1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A solid mid-grey baseline JPEG of any size: one component, one-symbol Huffman tables, so every 8x8 block is two zero bits. */
export function greyJpeg(width: number, height: number): Buffer {
  const seg = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const bits = Math.ceil(width / 8) * Math.ceil(height / 8) * 2;
  const data = new Array(Math.ceil(bits / 8)).fill(0);
  if (bits % 8) data[data.length - 1] = (1 << (8 - (bits % 8))) - 1; // pad the last byte with 1 bits
  const oneSymbol = (cls: number) => [cls, 1, ...new Array(15).fill(0), 0]; // one code of length 1, symbol 0
  return Buffer.from([
    0xff, 0xd8,
    ...seg(0xdb, [0, ...new Array(64).fill(1)]),
    ...seg(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...seg(0xc4, [...oneSymbol(0x00), ...oneSymbol(0x10)]),
    ...seg(0xda, [1, 1, 0x00, 0, 63, 0]),
    ...data,
    0xff, 0xd9,
  ]);
}

/** A PNG of width x height RGBA pixels, every row with PNG filter `filter` (0-4). */
export function rgbaPng(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number], filter = 0): Buffer {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height), img = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) img.set(pixel(x, y), y * stride + x * 4);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? img[y * stride + i - 4] : 0, b = y ? img[(y - 1) * stride + i] : 0, c = i >= 4 && y ? img[(y - 1) * stride + i - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
      raw[y * (stride + 1) + 1 + i] = (img[y * stride + i] - pred) & 0xff;
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, "latin1");
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** A shot of a background page (FakePage.framesDrawn), 2x2 pixels: its top row is SHOT_COLOUR, and its bottom row too, or white when the frame was not fully drawn. */
export const SHOT_COLOUR: readonly number[] = [0, 128, 255];
const SHOT_FULL = rgbaPng(2, 2, () => [...SHOT_COLOUR, 255] as [number, number, number, number]).toString("base64");
const SHOT_TOP_ONLY = rgbaPng(2, 2, (_x, y) => (y === 0 ? [...SHOT_COLOUR, 255] : [255, 255, 255, 255]) as [number, number, number, number]).toString("base64");

const TRUSTED_HTML = "Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.";

/** A node that page code creates (the recording overlay): DOM calls only, as a strict page allows. */
export class FakeNode {
  readonly page: FakePage;
  readonly tagName: string;
  attrs = new Map<string, string>();
  readonly style: Record<string, unknown> & { setProperty(k: string, v: string, priority?: string): void };
  children: FakeNode[] = [];
  parent: FakeNode | FakeShadowRoot | FakeElement | null = null;
  shadow?: FakeShadowRoot;

  constructor(page: FakePage, tag: string) {
    this.page = page;
    this.tagName = tag.toUpperCase();
    const style: Record<string, unknown> = {};
    Object.defineProperty(style, "setProperty", { value: (k: string, v: string) => { style[k] = v; } });
    this.style = style as FakeNode["style"];
  }
  setAttribute(n: string, v: string) {
    if (n.toLowerCase() === "style") throw new Error("fake CSP: an inline style attribute is refused (style-src)");
    this.attrs.set(n, String(v));
  }
  getAttribute(n: string) { return this.attrs.get(n) ?? null; }
  set innerHTML(_v: string) { throw new TypeError(TRUSTED_HTML); }
  get innerHTML() { return ""; }
  appendChild(c: FakeNode) { return this.insertBefore(c, null); }
  insertBefore(c: FakeNode, ref: FakeNode | null) {
    c.remove();
    c.parent = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
    return c;
  }
  remove() {
    const p = this.parent;
    if (p instanceof FakeElement) this.page.appended.splice(this.page.appended.indexOf(this), 1);
    else if (p) p.children.splice(p.children.indexOf(this), 1);
    this.parent = null;
  }
  get isConnected(): boolean {
    let n: FakeNode = this;
    for (;;) {
      const p = n.parent;
      if (p instanceof FakeShadowRoot) n = p.host;
      else if (p instanceof FakeNode) n = p;
      else return p === this.page.body && this.page.appended.includes(n);
    }
  }
  attachShadow(_opts: { mode: string }) { return (this.shadow = new FakeShadowRoot(this)); }
  animate(_keyframes: unknown[], opts: { duration?: number }) {
    this.page.animations++;
    const a = { onfinish: null as null | (() => void), cancelled: false, cancel() { a.cancelled = true; } };
    this.page.later(opts.duration ?? 0, () => { if (!a.cancelled) a.onfinish?.(); });
    return a;
  }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; }
  getClientRects() { return []; }
}

export class FakeShadowRoot {
  readonly host: FakeNode;
  children: FakeNode[] = [];
  constructor(host: FakeNode) { this.host = host; }
  appendChild(c: FakeNode) { return this.insertBefore(c, null); }
  insertBefore(c: FakeNode, ref: FakeNode | null) { return FakeNode.prototype.insertBefore.call(this as unknown as FakeNode, c, ref); }
}

export class FakeElement {
  readonly page: FakePage;
  tagName: string;
  id: string;
  attrs = new Map<string, string>();
  text: string;
  rect: [number, number, number, number];
  hidden: boolean;
  fixed: boolean;
  private stored: string | undefined;
  /**
   * The caret of a text field or an editable element, as Chromium 156 keeps it (test/live/anti-detect/extra.ts --exp
   * caret): 0 in a field whose text came with the page, at the end after a script set the value; a press puts it
   * where it lands (8 px a character); el.focus() keeps it; Home, End, the arrows and Control+Home/End move it.
   */
  selectionStart = 0;
  selectionEnd = 0;
  files: { name: string }[] = [];
  onclick?: ElementSpec["onclick"];
  onhover?: ElementSpec["onhover"];

  constructor(page: FakePage, spec: ElementSpec, row: number) {
    this.page = page;
    this.tagName = spec.tag.toUpperCase();
    this.id = spec.id ?? "";
    for (const [k, v] of Object.entries(spec.attrs ?? {})) this.attrs.set(k, v);
    this.text = spec.text ?? "";
    this.rect = spec.rect ?? [10, 10 + row * 30, 120, 24];
    this.hidden = !!spec.hidden;
    this.fixed = !!spec.fixed;
    this.stored = spec.value ?? (["INPUT", "TEXTAREA"].includes(this.tagName) ? "" : undefined);
    this.onclick = spec.onclick;
    this.onhover = spec.onhover;
  }
  /** An input's or a textarea's text; a script that sets it puts the caret at its end, as in Chrome. */
  get value(): string | undefined { return this.stored; }
  set value(v: string | undefined) { this.stored = v; const n = (v ?? "").length; this.selectionStart = this.selectionEnd = n; }
  /** The text that the caret moves in: an input's value, else an editable element's text. */
  get caretText(): string { return this.stored ?? this.text; }
  setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; }
  contains(n: unknown) { return n === this; }
  closest(sel: string) { return this.page.select(sel).includes(this) ? this : null; }
  matches(sel: string) { return compile(sel)(this); }
  get parentElement() { return null; }
  /** The selector engine's walk (src/deep.ts): a flat page, the body's children are its elements, and no shadow root. */
  readonly nodeType = 1;
  get children(): FakeElement[] { return this.tagName === "BODY" ? this.page.elements : []; }
  getRootNode() { return { nodeType: 9, querySelector: (s: string) => this.page.select(s)[0] ?? null }; }
  getAttribute(n: string): string | null { return n === "id" ? (this.id || null) : this.attrs.get(n) ?? null; }
  setAttribute(n: string, v: string) { if (n === "id") this.id = String(v); else this.attrs.set(n, String(v)); }
  removeAttribute(n: string) { this.attrs.delete(n); }
  hasAttribute(n: string) { return n === "id" ? !!this.id : this.attrs.has(n); }
  get innerText() { return this.hidden ? "" : this.text; }
  get textContent() { return this.text; }
  set textContent(v: string) { this.text = String(v); }
  get placeholder() { return this.attrs.get("placeholder") ?? ""; }
  get isContentEditable() { return this.attrs.get("contenteditable") === "true"; }
  get type() { return this.attrs.get("type") ?? "text"; }
  getBoundingClientRect() {
    const [x0, y0, width, height] = this.hidden ? [0, 0, 0, 0] : this.rect;
    const x = this.fixed || this.hidden ? x0 : x0 - this.page.scrollX, y = this.fixed || this.hidden ? y0 : y0 - this.page.scrollY;
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
  }
  getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; }
  /** A script's scroll (no wheel, no key): counted, and with FakeChrome.scrolls the page scrolls the element to the middle. */
  scrollIntoView() {
    this.page.scriptScrolls++;
    if (this.page.fake.scrolls && !this.fixed) this.page.scrollTo(this.rect[0] + this.rect[2] / 2 - this.page.width / 2, this.rect[1] + this.rect[3] / 2 - this.page.height / 2);
  }
  /** A script's focus (no press): counted. The caret stays where it was (Chrome restores the cached selection). */
  focus() { this.page.scriptFocus++; this.page.focused = this; }
  click() { void this.page.activate(this); }
  set innerHTML(_v: string) { throw new TypeError(TRUSTED_HTML); }
  get innerHTML() { return ""; }
  /** Only the body takes children: page code appends its own nodes to the document element. */
  appendChild(c: FakeNode) {
    c.remove();
    c.parent = this;
    this.page.appended.push(c);
    return c;
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): FakeElement[] { return this.tagName === "BODY" ? this.page.select(sel) : []; }
}
export class FakeInputElement extends FakeElement {}
export class FakeAnchorElement extends FakeElement {}

/** A compiled selector list: tag, #id, .class, [attr], [attr=value] and combinations; comma-separated. */
function compile(selector: string): (el: FakeElement) => boolean {
  const compound = (s: string) => {
    const tests: ((el: FakeElement) => boolean)[] = [];
    const re = /([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[\s*([\w-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))(\s+i)?)?\s*\]/y;
    for (let i = 0; i < s.length;) {
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m) throw new SyntaxError(`fake DOM: unsupported selector '${selector}'`);
      i = re.lastIndex;
      const [, tag, id, cls, attr, v1, v2, v3, fold] = m;
      const value = v1 ?? v2 ?? v3;
      if (tag) tests.push((el) => el.tagName === tag.toUpperCase());
      else if (id) tests.push((el) => el.id === id);
      else if (cls) tests.push((el) => (el.getAttribute("class") ?? "").split(/\s+/).includes(cls));
      else if (value === undefined) tests.push((el) => el.hasAttribute(attr));
      else if (fold) tests.push((el) => el.getAttribute(attr)?.toLowerCase() === value.toLowerCase());
      else tests.push((el) => el.getAttribute(attr) === value);
    }
    return (el: FakeElement) => tests.every((t) => t(el));
  };
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean).map(compound);
  if (!parts.length) throw new SyntaxError(`fake DOM: empty selector`);
  return (el) => parts.some((p) => p(el));
}

export class FakePage {
  readonly fake: FakeChrome;
  readonly targetId: string;
  windowId: number;
  /** The URL of the main frame's document: location.href, and the frame's url in Page.getFrameTree. */
  url = "about:blank";
  /**
   * The URL that Chrome's target list gives when it is not the document's (Target.getTargets, Target.getTargetInfo):
   * Chrome lists the tab's visible URL, so a navigation that the browser started shows its new URL before it commits,
   * a new tab its first URL over its first empty document, and an error page the URL that failed. Undefined: `url`.
   */
  listedUrl: string | undefined;
  /** Override the document origin for an about:blank inherited from its opener. */
  securityOrigin: string | undefined;
  /** Tests can omit one browser metadata answer or navigate during Page.enable. */
  omitTargetInfo = false;
  onPageEnable?: () => void;
  onWindowOpen?: (url: string) => boolean;
  onEvaluate?: (params: { expression?: string; contextId?: number }) => void;
  openerFrameId?: string;
  suppressFrameNavigated = false;
  title = "";
  text = "";
  elements: FakeElement[] = [];
  focused: FakeElement | undefined;
  hovered: FakeElement | undefined;
  typed = "";
  keys: string[] = [];
  /** Every key event, with its modifiers, its key codes and macOS editing commands. */
  keyEvents: { type: string; key: string; modifiers: number; keyCode?: number; native?: number; text?: string; commands?: string[] }[] = [];
  wheel = 0;
  /** The page's scroll offset (FakeChrome.scrolls: the wheel and scrollIntoView move it). */
  scrollX = 0;
  scrollY = 0;
  /** Scrolls by a script (el.scrollIntoView) and focus by a script (el.focus()): a person makes neither. */
  scriptScrolls = 0;
  scriptFocus = 0;
  /** The file chooser opened by a trusted click on a file input (or its label), while a session intercepts it. */
  fileChoosers = 0;
  /** A test's hook: called when a session asks for the document (DOM.getDocument), before the answer. */
  onDocument?: () => void;
  /** The JavaScript dialog that is open on the page (FakeChrome.openDialog), and the answers of the dialogs so far. */
  dialog: FakeDialog | undefined;
  dialogAnswers: { type: string; accept: boolean; promptText?: string }[] = [];
  /** FakeChrome.closePage with beforeUnload and FakeChrome.closeRunsBeforeUnload: the close opens a beforeunload dialog first. */
  beforeUnload = false;
  /** A test's hook: the input that a click's file chooser names (Page.fileChooserOpened), in place of the clicked one. */
  chooserFor?: (clicked: FakeElement) => FakeElement | null;
  /** Listeners that page code added to the document (an isolated world's too): the fake sends them the real pointer event of an activation. */
  listeners = new Map<string, Set<(e: object) => void>>();
  /** The view size, as innerWidth and innerHeight give it. */
  get width() { return this.override?.width ?? this.stuck?.width ?? 1280; }
  get height() { return this.override?.height ?? this.stuck?.height ?? 800; }
  /** A responsive page's content size at the current view, for screenshot tests. */
  contentSize?: (width: number, height: number) => { width: number; height: number };
  /** A screenshot beyond this height fails as Chrome does at its capture limit. */
  captureLimit?: number;
  /** The page's own height: below its lowest element, at least 2400 px. */
  get scrollHeight() { return Math.max(2400, ...this.elements.map((e) => e.rect[1] + e.rect[3] + 100)); }
  scrollTo(x: number, y: number) {
    this.scrollX = Math.max(0, Math.min(x, 4000));
    this.scrollY = Math.max(0, Math.min(y, this.scrollHeight - this.height));
  }
  /** Dispatch an event to the document's listeners. */
  dispatch(type: string, e: object) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, ...e }); }
  /** What a clipped screenshot shows: a test changes it to change the page's pixels (an add-on's fill). */
  paint = 0;
  /** The cells a grid editor (data-cells) committed with Tab or Enter, in order. */
  cells: string[] = [];
  /** Called with each key a key event presses. */
  onKey?: (key: string) => void;
  /**
   * The view size that a capture set again when it ended after the override was cleared: it found the
   * override, and Chrome's ScreenshotCaptured sets the view to its size; no later clear or shot --size
   * undid it (review-41d on the Linux server, 3 of 3).
   */
  stuck: { width: number; height: number } | undefined;
  /**
   * The device metrics override that a session set and did not clear, and that session (`metricsBy`). Chrome applies
   * it only while that session is attached (`override`): at the session's end Chrome clears it, and the view comes back
   * to its own size (EmulationHandler::Disable; measured on Chromium 156 by shot-tidy, ab-b84.18, in
   * test/live/background-tabs/override.ts: 6 of 6 sessions that
   * ended with the override set and a capture under it in flight). The fake keeps it here after the session's end, so
   * that a test sees an override that agent-browser left set.
   */
  metrics: { width: number; height: number; deviceScaleFactor: number } | undefined;
  metricsBy: string | undefined;
  /** The device metrics override that Chrome applies now: `metrics`, while the session that set it is attached. */
  get override() { return this.metrics && this.metricsBy !== undefined && this.fake.attached(this.metricsBy) ? this.metrics : undefined; }
  /** Nodes page code appended to the document element (the recording overlay), and its animations. */
  appended: FakeNode[] = [];
  animations = 0;
  body!: FakeElement;
  /** The page's dedicated workers (by URL); a session's Target.setAutoAttach attaches them. */
  workers: string[] = [];
  bodies = new Map<string, { body: Buffer; mime: string }>();
  /**
   * The tab is not in front (ab-v16.15): its page reports "hidden", and Chrome draws no frame of it,
   * except while focus emulation is on (which makes the page "visible") or a capture is in flight (a
   * hidden capture: the page stays "hidden"). As measured on Chromium 156: a page that never drew a
   * frame drops each press, release and key (Input.insertText still arrives); a mouse move waits for
   * the next frame, at most 5 s; a capture waits until a later capture ends it (Chrome ends every
   * earlier pending capture with a later one), also while focus emulation makes the page "visible" and
   * draw (ab-b84.17): Chrome ends a capture when the frame that it forces is presented, and a frame of
   * a tab that is not in front is never on screen; it counts only when a later frame replaces it. So a
   * later capture ends the earlier ones only when Chrome drew a frame between them (see `capture`). A
   * capture's picture lacks everything below the first row when it was sent before Chrome drew two
   * frames of the page (see `framesDrawn`).
   */
  background = false;
  /** The page that opened this one (window.open, a target=_blank link: FakeChrome.openFrom), if any. */
  opener?: FakePage;
  /** The tab keeps its UI return tab, but a noopener link has no script opener. */
  noopener = false;
  /** The page drew a frame since its load: false only for a page that loaded in a background tab. */
  drew = true;
  /** The page changes by itself (a caret, an animation): a capture sent while Chrome draws nothing still ends after a frame. */
  drawsByItself = false;
  /** Chrome draws no frame of the page at all (a loaded machine, a frozen renderer): no animation frame runs, and no capture ends. */
  noFrames = false;
  /** Ms from a frame being due to its running; a test makes it long to stop the frames while one is due. */
  frameMs = 16;
  /** Called with the params of each capture of a background page as it arrives, before the fake holds it (a test's hook). */
  onCapture?: (params: Record<string, unknown>) => void;
  /** document.visibilityState after each change, in order. */
  visibilityChanges: string[] = [];
  /** The presses, releases and keys that the page dropped because it never drew a frame. */
  dropped: string[] = [];
  /** The sessions with focus emulation on. */
  readonly focusEmulated = new Set<string>();
  /**
   * Keys reached the page while its window was not the active one: Chrome then gives the page the
   * focus with no window switch, so two pages report the focus (measured on Chromium 156 on Linux:
   * window-keys-inactive of test/live/anti-detect/run.ts). It ends when the page's own window is activated.
   */
  keyFocus = false;
  /** The page's focus and blur events (document.hasFocus() changes), in order. */
  focusEvents: ("focus" | "blur")[] = [];
  private shownFocus = false;
  /**
   * The captures in flight on a background page, by their order: each one ends with a later one.
   * `at` is `frames` when it was sent: the frame that it forces is the next one.
   */
  heldCaptures: { n: number; at: number; found?: boolean; end: () => void }[] = [];
  /** Every frame that Chrome drew of the page, counted from its tab's start. */
  frames = 0;
  /**
   * The frames that Chrome drew of a background page since it last started to draw it (or since its
   * load). A frame drawn just after that start lacks the tiles below the first row (a shot of only the
   * top 256 px, seen once in 30 on Chromium 156); from the second one on, the frame is complete.
   */
  framesDrawn = 0;
  private wasDrawing = true;
  private nextCapture = 1;
  private frameWaiters: (() => void)[] = [];
  private frameDue = false;
  private closed = false;
  private shownAs: "visible" | "hidden" = "visible";
  private context: vm.Context = vm.createContext({});
  private isolatedContexts = new Map<number, vm.Context>();
  private nextContextId = 1000;
  private timers = new Set<NodeJS.Timeout>();
  private nextRequest = 1;

  constructor(fake: FakeChrome, targetId: string, windowId: number) {
    this.fake = fake;
    this.targetId = targetId;
    this.windowId = windowId;
  }

  select(selector: string): FakeElement[] {
    const match = compile(selector);
    return this.elements.filter(match);
  }

  get visibilityState(): "visible" | "hidden" { return !this.background || this.focusEmulated.size > 0 ? "visible" : "hidden"; }
  /** document.hasFocus(): focus emulation, keys into its inactive window (keyFocus), or the front tab of the active window. */
  get hasFocus(): boolean { return this.focusEmulated.size > 0 || this.keyFocus || (!this.background && this.fake.focusedWindow === this.windowId); }
  /** After a change of the active window, the tab in front or focus emulation: log a focus or a blur. */
  updateFocus() {
    const f = this.hasFocus;
    if (f !== this.shownFocus) { this.shownFocus = f; this.focusEvents.push(f ? "focus" : "blur"); }
  }
  /** Chrome draws the page: it is visible, or a capture is in flight. */
  get drawing(): boolean { return this.visibilityState === "visible" || this.heldCaptures.length > 0; }

  /** After a change of focus emulation or of the captures in flight: log a visibility change, and draw the frames that wait. */
  update() {
    const v = this.visibilityState;
    if (v !== this.shownAs) { this.shownAs = v; this.visibilityChanges.push(v); }
    this.updateFocus();
    if (this.drawing !== this.wasDrawing) {
      this.wasDrawing = this.drawing;
      if (this.drawing) this.framesDrawn = 0;
    }
    this.scheduleFrame();
  }

  /** Run `fn` at the page's next frame: 16 ms from now while Chrome draws the page, else when it starts to. */
  atFrame(fn: () => void) {
    this.frameWaiters.push(fn);
    this.scheduleFrame();
  }

  /** One frame at a time, 16 ms apart, while Chrome draws the page. */
  private scheduleFrame() {
    if (this.frameDue || !this.drawing || this.noFrames) return;
    this.frameDue = true;
    this.later(this.frameMs, () => {
      this.frameDue = false;
      if (this.noFrames) return;
      this.drew = true;
      this.framesDrawn++;
      this.frames++;
      for (const fn of this.frameWaiters.splice(0)) fn();
    });
  }

  /**
   * A capture of a background page (see `background`); its result is `data`. Alone it waits, also
   * while the page is "visible" and drawn (focus emulation), unless the page changes by itself. A later
   * capture ends it, and every capture up to that later one, after a frame, but only when Chrome drew a
   * frame after it (the frame that it forced): two captures sent before the next frame share that frame,
   * and nothing replaces it, so both wait (as measured on Chromium 156 by review-41: with no frame
   * between the two captures, 8 of 8 default-mode and 4 of 4 hidden-drive shots failed after 30 s).
   * A capture sent while a device metrics override is set sets that override again when it ends, as
   * Chrome's PageHandler::ScreenshotCaptured restores the emulation that the capture found. But only while the
   * session that sent it (`sessionId`) is attached: Chrome drops a capture's callback with its session, so one that
   * ends after its session ended changes nothing and gets no reply (override.ts on Chromium 156: 6 of 6 such captures,
   * after the session ended with the override set; 3 of 3 after a session that cleared it ended, the page visible).
   */
  capture<T>(data: T, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    this.onCapture?.(params);
    const n = this.nextCapture++, found = this.override;
    const replaces = this.drawsByItself || this.heldCaptures.some((c) => c.at < this.frames);
    return new Promise((resolve) => {
      this.heldCaptures.push({ n, at: this.frames, found: !!found, end: () => {
        if (found && (sessionId === undefined || this.fake.attached(sessionId))) {
          if (!this.override) this.stuck = { width: found.width, height: found.height };
          this.metrics = found;
          this.metricsBy = sessionId;
        }
        resolve(data);
      } });
      this.update();
      if (replaces && !this.noFrames) this.later(16, () => {
        this.drew = true;
        this.frames++;
        this.endHeld((c) => c.n <= n);
      });
    });
  }

  /** End the held captures that `which` names, in their order. */
  private endHeld(which: (c: { n: number; at: number }) => boolean) {
    const ended = this.heldCaptures.filter(which);
    this.heldCaptures = this.heldCaptures.filter((c) => !which(c));
    for (const c of ended) c.end();
    this.update();
  }

  /**
   * The page changes once by itself, now: this frame replaces the frames of the held captures that
   * Chrome drew already, and ends those captures (a capture whose frame is not drawn yet goes on waiting).
   */
  changeOnce() {
    this.frames++;
    this.endHeld((c) => c.at < this.frames - 1);
  }

  /**
   * The page is laid out again (a device metrics override is set or cleared): its next frame changes, and ends the
   * held captures whose frames Chrome drew already. Seen by review-41b on Chromium 156 with the hidden drive:
   * the shot's first capture of a still page ended in `shot --size`'s 0.5 s settle; and by shot-tidy (ab-b84.18): a
   * capture sent under the override ended 33 to 43 ms after the clear, with no later capture (6 of 6, override.ts). Only for a hidden
   * page (the hidden drive, where a capture in flight makes Chrome draw at once): in the default mode
   * Chrome draws a background tab about once a second, and the relayout's frame came after the shot's
   * own capture (review-41c, 4 of 4 live default-mode `shot --size`: the first capture ended with it).
   */
  relayout() {
    if (this.background && this.visibilityState === "hidden") this.atFrame(() => this.endHeld((c) => c.at < this.frames - 1));
  }

  private heldMoves: (() => void)[] = [];
  /**
   * A mouse move on a background page waits for its next frame: at once when Chrome draws the page and
   * it drew one already; else when a frame comes, a press or a key comes (which sends it at once), or
   * after 5 s (Blink's rAF fallback).
   */
  moveWait(fallbackMs: number): Promise<void> {
    if (!this.background || (this.drawing && this.drew)) return Promise.resolve();
    return new Promise((r) => { this.heldMoves.push(r); this.atFrame(r); this.later(fallbackMs, r); });
  }
  flushMoves() { for (const r of this.heldMoves.splice(0)) r(); }

  /** Background tab: a page that never drew a frame drops a press, a release or a key. */
  drops(what: string): boolean {
    if (!this.background || this.drew) return false;
    this.dropped.push(what);
    return true;
  }

  /**
   * The captures that were in flight when the page went to a new document: Chrome never ends them
   * (review-41b, Chromium 156, default mode: a shot whose page navigated during its own capture failed
   * after 30 s, though later captures ended). One that found a size override ends 50 ms later and sets
   * that override again (review-41d: 25 ms to 1.1 s after the shot cleared it).
   */
  lostCaptures: { n: number; at: number; end: () => void }[] = [];

  /** Load a URL: a fixture page for http://127.0.0.1, an empty page for anything else (the fake never leaves this machine). */
  load(url: string) {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.lostCaptures.push(...this.heldCaptures.filter((c) => !c.found));
    const late = this.heldCaptures.filter((c) => c.found);
    this.heldCaptures = [];
    this.frameDue = false;
    this.frameWaiters = []; // a new document never runs the old one's animation frames
    this.flushMoves();
    this.url = url;
    this.securityOrigin = undefined;
    let spec: PageSpec | undefined;
    if (url !== "about:blank") { try { spec = this.fake.site(new URL(url)); } catch { spec = undefined; } }
    this.title = spec?.title ?? "";
    this.text = spec?.text ?? "";
    this.focused = this.hovered = undefined;
    this.appended = [];
    this.scrollX = this.scrollY = 0;
    this.listeners.clear();
    this.elements = (spec?.elements ?? []).map((e, i) => {
      const Cls = e.tag === "input" ? FakeInputElement : e.tag === "a" ? FakeAnchorElement : FakeElement;
      return new Cls(this, e, i);
    });
    this.isolatedContexts.clear(); // a navigation destroys every isolated world
    this.context = this.newContext();
    this.drew = !this.background; // a new page in a background tab has drawn no frame yet
    this.framesDrawn = 0;
    this.shownAs = this.visibilityState; // a new page starts in its tab's state: no visibilitychange
    this.shownFocus = this.hasFocus; // and in its focus: no focus event
    this.update();
    for (const c of late) this.later(50, () => c.end());
    spec?.onload?.(this);
  }

  later(ms: number, fn: () => void): NodeJS.Timeout | undefined {
    if (this.closed) return undefined; // a closed page runs nothing again
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  cancel(t: NodeJS.Timeout | undefined) {
    if (t === undefined) return;
    clearTimeout(t);
    this.timers.delete(t);
  }

  close() { this.closed = true; for (const t of this.timers) clearTimeout(t); this.timers.clear(); }

  /** A new isolated world: its own global scope, the same shared DOM. */
  createIsolatedWorld(): number {
    const id = ++this.nextContextId;
    this.isolatedContexts.set(id, this.newContext());
    return id;
  }

  private newContext(): vm.Context {
    const page = this;
    const body = new FakeElement(this, { tag: "body" }, 0);
    this.body = body;
    Object.defineProperty(body, "innerText", { get: () => [page.text, ...page.elements.map((e) => e.innerText)].filter(Boolean).join("\n") });
    const document = {
      nodeType: 9,
      children: [body],
      body,
      documentElement: body,
      get title() { return page.title; },
      set title(v: string) { page.title = String(v); },
      querySelector: (s: string) => page.select(s)[0] ?? null,
      querySelectorAll: (s: string) => page.select(s),
      get activeElement() { return page.focused ?? body; },
      get visibilityState() { return page.visibilityState; },
      hasFocus: () => page.hasFocus,
      elementFromPoint: (x: number, y: number) => page.hit(x, y) ?? body,
      get scrollingElement() { return body; },
      addEventListener: (type: string, fn: (e: object) => void) => { let set = page.listeners.get(type); if (!set) page.listeners.set(type, (set = new Set())); set.add(fn); },
      removeEventListener: (type: string, fn: (e: object) => void) => { page.listeners.get(type)?.delete(fn); },
      createElement: (tag: string) => {
        if (tag.toLowerCase() === "style") throw new Error("fake CSP: a <style> element is refused (style-src)");
        return new FakeNode(page, tag);
      },
      createElementNS: (_ns: string, tag: string) => new FakeNode(page, tag),
    };
    const sandbox: Record<string, unknown> = {
      document,
      location: { get href() { return page.url; }, get hostname() { try { return new URL(page.url).hostname; } catch { return ""; } } },
      get innerWidth() { return page.width; },
      get innerHeight() { return page.height; },
      // The window on the screen: at 0,0, with 87 px of Chrome's own frame above the page (as on the Linux server's Xvfb).
      screenX: 0, screenY: 0,
      get outerWidth() { return page.width; },
      get outerHeight() { return page.height + 87; },
      devicePixelRatio: 1,
      get scrollX() { return page.scrollX; },
      get scrollY() { return page.scrollY; },
      scrollTo: (x: number, y: number) => page.scrollTo(x, y),
      requestAnimationFrame: (fn: (t: number) => void) => page.atFrame(() => fn(performance.now())),
      performance: { now: () => performance.now() },
      getComputedStyle: (el: FakeElement) => ({ visibility: el.hidden ? "hidden" : "visible", display: el.hidden ? "none" : "block" }),
      HTMLElement: FakeElement,
      HTMLInputElement: FakeInputElement,
      HTMLAnchorElement: FakeAnchorElement,
      fetch: (input: string, init?: { method?: string; body?: string }) => page.fetch(String(input), init),
      btoa, atob, Blob,
      setTimeout: (fn: () => void, ms: number) => page.later(ms, fn),
      // The dialogs: Chrome's own block the page's code until their answer; in the fake page code awaits them (FakeChrome.openDialog).
      alert: (m?: unknown) => page.fake.openDialog(page, "alert", String(m ?? "")).then(() => undefined),
      confirm: (m?: unknown) => page.fake.openDialog(page, "confirm", String(m ?? "")).then((a) => a.accept),
      prompt: (m?: unknown, d?: unknown) => page.fake.openDialog(page, "prompt", String(m ?? ""), String(d ?? "")).then((a) => (a.accept ? a.promptText ?? String(d ?? "") : null)),
      clearTimeout: (t: NodeJS.Timeout | undefined) => page.cancel(t),
      console: { log: (...args: unknown[]) => page.fake.console(page, args) },
      open: (url: string) => {
        if (page.onWindowOpen) return page.onWindowOpen(url ?? "about:blank") ? {} : null;
        page.fake.openFrom(page, url ?? "about:blank");
        return {};
      },
    };
    sandbox.window = sandbox;
    return vm.createContext(sandbox);
  }

  /** Run page code the way Runtime.evaluate does. With a contextId, run it in that isolated world. */
  async evaluate(expression: string, awaitPromise: boolean, contextId?: number): Promise<{ result: object } | { exceptionDetails: object }> {
    const context = contextId === undefined ? this.context : this.isolatedContexts.get(contextId);
    if (!context) throw new Error("Cannot find context with specified id"); // the world was destroyed by a navigation
    try {
      let v = vm.runInContext(expression, context, { timeout: 5_000 });
      if (awaitPromise && v && typeof v.then === "function") v = await v;
      return { result: v === undefined ? { type: "undefined" } : { type: typeof v, value: JSON.parse(JSON.stringify(v)) } };
    } catch (e: any) {
      return { exceptionDetails: { text: "Uncaught", exception: { description: String(e?.stack ?? e) } } };
    }
  }

  /** The page's fetch(): only to this machine, with Network events like Chrome's. */
  async fetch(input: string, init: { method?: string; body?: string } = {}): Promise<Response> {
    const url = new URL(input, this.url);
    if (url.hostname !== "127.0.0.1" && !url.hostname.endsWith(".localhost")) throw new TypeError("Failed to fetch");
    const requestId = `${this.targetId.slice(0, 6)}.${this.nextRequest++}`;
    const method = init.method ?? "GET";
    this.fake.network(this, "Network.requestWillBeSent", { requestId, type: "Fetch", documentURL: this.url, request: { method, url: url.href, postData: init.body }, initiator: { type: "script" } });
    const res = await this.fake.pageFetch(this, url.href, { method, body: init.body });
    const mime = (res.headers.get("content-type") ?? "").split(";")[0];
    this.bodies.set(requestId, { body: res.body, mime });
    this.fake.network(this, "Network.responseReceived", { requestId, type: "Fetch", response: { url: res.url, status: res.status, mimeType: mime } });
    this.fake.network(this, "Network.loadingFinished", { requestId });
    const out = new Response(res.status === 204 || res.status === 304 ? null : new Uint8Array(res.body), { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "" } });
    Object.defineProperties(out, { url: { value: res.url }, redirected: { value: res.redirected } });
    return out;
  }

  /** A trusted click: the element's handler, else a link's navigation or download. */
  async activate(el: FakeElement, button = "left", modifiers = 0) {
    if (el.onclick) return el.onclick(this, el);
    const href = el.getAttribute("href");
    if (el.tagName !== "A" || href === null) return;
    const target = new URL(href, this.url).href;
    // A download finishes after the click returns, as in Chrome.
    if (el.hasAttribute("download")) { void this.fake.download(this, target, el.getAttribute("download") || basename(new URL(target).pathname)); return; }
    // Ctrl-click and middle click request newTab; Shift-click requests newWindow on the opener.
    // Plain target=_blank links and window.open send no frameRequestedNavigation there (Chromium 156).
    const disposition = button === "middle" || (modifiers & 2) ? "newTab" : (modifiers & 8) ? "newWindow" : undefined;
    if (disposition) {
      this.fake.requestNavigation(this, target, disposition);
      this.fake.openFrom(this, target, disposition === "newWindow");
      return;
    }
    if (el.getAttribute("target") === "_blank") {
      const rel = (el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/);
      this.fake.openFrom(this, target).noopener = rel.includes("noopener") || !rel.includes("opener");
      return;
    }
    this.fake.requestNavigation(this, target, "currentTab", "anchorClick");
    this.fake.navigate(this, target);
  }

  /** Text typed into the focused field at its caret: an input's value, an editable element's text, else the page. */
  typeInto(text: string) {
    const f = this.focused;
    if (f && (f.value !== undefined || f.isContentEditable)) {
      const t = f.caretText, a = Math.min(f.selectionStart, t.length), b = Math.min(Math.max(f.selectionEnd, a), t.length);
      const next = t.slice(0, a) + text + t.slice(b);
      if (f.value !== undefined) f.value = next; else f.text = next;
      f.selectionStart = f.selectionEnd = a + text.length;
    } else this.typed += text;
  }

  /** A key that moves the caret of the focused field: Home, End, the arrows; with Control, Home and End go to the start and the end of the whole text. */
  moveCaret(key: string, modifiers: number) {
    const f = this.focused;
    if (!f || (f.value === undefined && !f.isContentEditable)) return;
    const n = f.caretText.length, at = f.selectionEnd, shift = (modifiers & 8) !== 0;
    const to = key === "Home" ? 0 : key === "End" ? n : key === "ArrowLeft" ? Math.max(0, at - 1) : key === "ArrowRight" ? Math.min(n, at + 1) : undefined;
    if (to === undefined) return;
    if (shift) f.selectionEnd = to; else f.selectionStart = f.selectionEnd = to;
  }

  hit(x: number, y: number): FakeElement | undefined {
    return [...this.elements].reverse().find((e) => {
      const r = e.getBoundingClientRect();
      return !e.hidden && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
  }
}

type Cast = { timer: NodeJS.Timeout; maxWidth: number; maxHeight: number; waiting: boolean; sent: number; acked: number };
/** A session on a page, or (with `worker`) on one of its workers, attached through the page's session. */
type Session = { id: string; page: FakePage; client: WebSocket; runtime: boolean; network: boolean; cast?: Cast; worker?: string; /** Page.setInterceptFileChooserDialog is on. */ chooser?: boolean;
  /** Fetch.enable's patterns, until Fetch.disable. */ fetch?: FetchPattern[];
  /** A root auto-attach session of a new tab that waits for its Runtime.runIfWaitingForDebugger. */ waiting?: () => void;
  /** The session sent Page.enable: Chrome sends it the page's dialog events from then on (FakeChrome.openDialog). */ pageEnabled?: boolean };

export type FetchPattern = { urlPattern?: string; resourceType?: string; requestStage?: string };
type PauseAction = { kind: "continue"; interceptResponse?: boolean } | { kind: "fail"; reason: string };
const NET_ERRORS: Record<string, string> = { AccessDenied: "net::ERR_ACCESS_DENIED", Aborted: "net::ERR_ABORTED", BlockedByClient: "net::ERR_BLOCKED_BY_CLIENT", Failed: "net::ERR_FAILED" };

/** CDP's urlPattern: '*' any characters, '?' one, a backslash escapes the next one. */
function globMatch(pattern: string, url: string): boolean {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\" && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    else if (c === "*") re += "[\\s\\S]*";
    else if (c === "?") re += "[\\s\\S]";
    else re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(`^${re}$`).test(url);
}

/**
 * An open JavaScript dialog of a page (FakeChrome.openDialog). `seen`: the sessions that had Page enabled when it opened; only
 * they can answer it. `closed` resolves at its close: the calls that the page's renderer answers wait for it.
 */
export type FakeDialog = { type: string; message: string; defaultPrompt: string; seen: Set<string>; closed: Promise<void>;
  end: (answer: { accept: boolean; promptText?: string }) => void };

/** The page calls that Chrome's browser side answers also while a dialog blocks the page (measured, board ab-exa). */
const DIALOG_FREE = new Set(["Page.handleJavaScriptDialog", "Page.bringToFront", "Page.getNavigationHistory", "Page.navigate", "Page.reload", "Target.detachFromTarget"]);

export class FakeChrome {
  readonly site: Site;
  readonly pages = new Map<string, FakePage>();
  readonly calls: Call[] = [];
  /** Targets that are not pages (a service worker), to prove they are filtered out. */
  readonly otherTargets: { targetId: string; type: string; url: string; title: string }[] = [];
  private sessions = new Map<string, Session>();
  /** The session is attached (Target.detachFromTarget and its client's close end it). */
  attached(sessionId: string): boolean { return this.sessions.has(sessionId); }
  private streams = new Map<string, { data: Buffer; offset: number }>();
  private downloadBehavior: { behavior: string; downloadPath?: string } = { behavior: "default" };
  /** The downloads that have begun and not ended, by guid: `canceled` after Browser.cancelDownload. */
  private activeDownloads = new Map<string, { canceled: boolean }>();
  private wss!: WebSocketServer;
  private clients = new Set<WebSocket>();
  private nextWindow = 1;
  currentWindow = 1;
  /** The active window: its front tab has the focus. A new window from Target.createTarget with background: true does not take it. */
  focusedWindow = 1;
  /**
   * The real (X) pointer, in the page's client coordinates (every window is at the same place, as on the Linux server's Xvfb
   * with no window manager). When a window comes forward under it, its page gets a trusted mousemove there with
   * movement 0, as Chrome on Linux gives it (extra.ts --exp pointer). Undefined: the pointer is outside every window.
   */
  xPointer: { x: number; y: number } | undefined;
  /** The wheel and scrollIntoView scroll the page (FakePage.scrollY). Off (the default for the older tests): they move nothing. */
  scrolls = false;
  /** Each change of the active window, in order, and what made it: "activate" (Target.activateTarget), "bringToFront", "press" (Chrome activates the window of a page that gets a press), "open". */
  readonly windowActivations: { windowId: number; by: string; targetId?: string }[] = [];
  /**
   * Tabs share their window as in Chrome: an activation (Target.activateTarget, Page.bringToFront) puts
   * its tab in front of its window and the window's other tabs behind (background), and a page that a
   * page opens (window.open, a target=_blank link) comes in front of the opener's window, with the
   * focus. Off (the default for the older tests): only `background` says which page is behind.
   */
  tabSwitches = false;
  /**
   * The Mac's window model (ab-v16.27; measured by test/live/anti-detect/mac.ts on 2026-11-05 and 2026-11-06). A press
   * in a page whose window is not the active one gives that page the focus with no activation (keyFocus), and no other page gets a blur, so two pages can both have the focus. With tabSwitches, a
   * page that a page opens as a tab comes in front of the opener's window with no focus; the opener goes hidden and
   * keeps its focus. When that popup tab closes (Target.closeTarget), the opener comes in
   * front of its window again `reshowMs` later (about 1.0 s on the Mac: 1006 to 1012 ms). Page.bringToFront and
   * Target.activateTarget still activate (the Mac design never sends them: a test counts them).
   */
  macWindows = false;
  /** With macWindows: how long after a popup tab closed its opener comes in front of its window again. */
  reshowMs = 0;
  connections = 0;
  /** A method named here fails once with this message (a test of error handling). */
  readonly failOnce = new Map<string, string>();
  onCreateTarget?: (page: FakePage) => void;
  onOpen?: (page: FakePage, url: string) => void;
  /** A navigation through the fake network committed (navigateThrough). */
  onCommit?: (page: FakePage) => void;
  /** A page closed itself (closeItself), after its sessions ended. */
  onSelfClose?: (page: FakePage) => void;
  /** Chrome made the item of a download (chrome.downloads), at its downloadWillBegin: `url` before the redirects, `finalUrl` after them. */
  onDownloadItem?: (url: string, finalUrl: string) => void;
  private discovering = new Set<WebSocket>();
  /** A method named here waits this many ms before Chrome handles it (a slow Chrome); a function gives each call's own wait from its params. */
  readonly delays = new Map<string, number | ((params: any) => number)>();
  /** Pages (by targetId) that Page.bringToFront does not bring in front of their window: they stay hidden. */
  readonly stayBehind = new Set<string>();
  /** Screencast frames sent and acknowledged, over every session. */
  frames = { sent: 0, acked: 0 };
  /**
   * Target.closeTarget runs the page's beforeunload handler (FakePage.beforeUnload), as today's relay's tabs.remove does
   * (C11): a beforeunload dialog opens, an accept closes the tab, a dismiss keeps it. Off: Chrome's own Target.closeTarget,
   * which runs none.
   */
  closeRunsBeforeUnload = false;

  /**
   * Open a JavaScript dialog on the page, as Chromium 156 does (measured on the Linux server, board ab-exa):
   * Page.javascriptDialogOpening goes to each session that has Page enabled now, and only those can answer it
   * (Page.handleJavaScriptDialog; a later session gets "No dialog is showing" and no event, also at its Page.enable).
   * While it is open, the calls that the page's renderer answers (Page.enable, Runtime.evaluate, Page.getFrameTree, ...)
   * wait for its close, an input event is answered at once and dropped, and Chrome's browser-side calls answer (DIALOG_FREE).
   * A navigation of the page and its close end it as a dismissal. Resolves with the answer.
   */
  openDialog(page: FakePage, type: string, message: string, defaultPrompt = ""): Promise<{ accept: boolean; promptText?: string }> {
    if (page.dialog) throw new Error("the fake opens one dialog at a time on a page");
    let end!: FakeDialog["end"], release!: () => void;
    const answer = new Promise<{ accept: boolean; promptText?: string }>((r) => { end = r; });
    const closed = new Promise<void>((r) => { release = r; });
    const seen = new Set([...this.sessions.values()].filter((x) => x.page === page && x.pageEnabled && !x.worker).map((x) => x.id));
    page.dialog = { type, message, defaultPrompt, seen, closed, end: (a) => { page.dialogAnswers.push({ type, ...a }); end(a); release(); } };
    this.toSessions(page, "Page.javascriptDialogOpening", { url: page.url, frameId: `F-${page.targetId}`, message, type, hasBrowserHandler: true, defaultPrompt }, (x) => !!x.pageEnabled && !x.worker);
    return answer;
  }

  /** Close the page's dialog with this answer: Page.javascriptDialogClosed to each session with Page enabled. */
  closeDialog(page: FakePage, accept: boolean, promptText?: string) {
    const d = page.dialog;
    if (!d) return;
    page.dialog = undefined;
    this.toSessions(page, "Page.javascriptDialogClosed", { frameId: `F-${page.targetId}`, result: accept, userInput: accept ? promptText ?? "" : "" }, (x) => !!x.pageEnabled && !x.worker);
    d.end({ accept, ...(accept && promptText !== undefined ? { promptText } : {}) });
  }

  /** Target.createTarget with background: true (and no new window) opens a background tab, as in Chrome (see FakePage.background). Off: every page is in front. */
  backgroundTabs = false;
  /** How long a mouse move on a background page that Chrome does not draw waits at most (Blink's rAF fallback timer). */
  moveFallbackMs = 5000;
  ws = "";
  /**
   * The fake's stand-in for agent mode's endpoint: ws+unix://<socket>:/devtools/browser/fake, on a Unix socket of its
   * own. Each connection there is a client of this fake Chrome, as one on `ws`, with no relay in between: the library's
   * own code meets the fake (agent mode's endpoint is the only way the library connects; board ab-v16.9.3).
   */
  cdpUrl = "";
  private unixHttp?: Server;
  private unixDir?: string;

  private constructor(site: Site) { this.site = site; }

  /** The cdpUrl of another endpoint scope on the same socket (the scope is a part of the URL only: the fake has none). */
  cdpUrlOf(scope: string): string { return this.cdpUrl.replace(/\/devtools\/browser\/[^/]+$/, `/devtools/browser/${scope}`); }

  static async start(site: Site = () => undefined): Promise<FakeChrome> {
    const fake = new FakeChrome(site);
    const path = `/devtools/browser/${randomUUID()}`;
    fake.wss = new WebSocketServer({ host: "127.0.0.1", port: 0, path, perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
    await new Promise<void>((r) => fake.wss.once("listening", () => r()));
    fake.ws = `ws://127.0.0.1:${(fake.wss.address() as { port: number }).port}${path}`;
    // The stand-in for agent mode's endpoint: the same clients, on a Unix socket in a short folder of the fake's own.
    // A folder that no close() removed goes at the process's exit, and also at SIGTERM, SIGINT or SIGHUP (temp-dirs.ts).
    fake.unixDir = tempDir("ab-fc-");
    const sock = join(fake.unixDir, "cdp.sock");
    const unixWss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 512 * 1024 * 1024 });
    fake.unixHttp = createServer((_req, res) => { res.statusCode = 404; res.end(); });
    fake.unixHttp.on("upgrade", (req, socket, head) => {
      if (!/^\/devtools\/browser\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(req.url ?? "")) { socket.destroy(); return; }
      unixWss.handleUpgrade(req, socket, head, (client) => fake.wss.emit("connection", client, req));
    });
    await new Promise<void>((r) => fake.unixHttp!.listen(sock, r));
    fake.cdpUrl = `ws+unix://${sock}:/devtools/browser/fake`;
    fake.wss.on("connection", (client) => {
      fake.connections++;
      fake.clients.add(client);
      client.on("message", (raw) => { void fake.onMessage(client, JSON.parse(String(raw))); });
      client.on("close", () => {
        fake.clients.delete(client);
        fake.discovering.delete(client);
        for (const [id, s] of fake.sessions) if (s.client === client) {
          fake.stopCast(s);
          fake.sessions.delete(id);
          if (s.page.focusEmulated.delete(id)) s.page.update();
        }
      });
    });
    return fake;
  }

  async close() {
    for (const s of this.sessions.values()) this.stopCast(s);
    for (const p of this.pages.values()) p.close();
    for (const c of this.clients) c.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    if (this.unixHttp) { this.unixHttp.closeAllConnections(); await new Promise<void>((r) => this.unixHttp!.close(() => r())); }
    if (this.unixDir) { rmSync(this.unixDir, { recursive: true, force: true }); done(this.unixDir); }
  }

  /** Make `windowId` the active window: the pages there get the focus (their keyFocus ends), the others a blur. */
  focusWindow(windowId: number, by: string, targetId?: string) {
    if (this.focusedWindow === windowId) return;
    this.focusedWindow = windowId;
    this.windowActivations.push({ windowId, by, ...(targetId ? { targetId } : {}) });
    for (const p of this.pages.values()) { if (p.windowId === windowId) p.keyFocus = false; p.updateFocus(); }
    // The window comes forward under the X pointer: its front page gets a real pointer event there (not for a press: the pointer is already in it).
    if (by !== "press" && this.xPointer) for (const p of this.pages.values()) if (p.windowId === windowId && !p.background)
      p.dispatch("mousemove", { isTrusted: true, clientX: this.xPointer.x, clientY: this.xPointer.y, movementX: 0, movementY: 0 });
  }

  /** Target.activateTarget and Page.bringToFront: the tab comes in front of its window (tabSwitches), and its window becomes the active one. */
  activateTab(page: FakePage, by: string) {
    this.selectTab(page);
    this.focusWindow(page.windowId, by, page.targetId);
    page.updateFocus();
  }

  /** chrome.tabs.update({ active: true }): the tab comes in front of its window (tabSwitches: the others go behind); the window keeps or lacks the focus. */
  selectTab(page: FakePage) {
    if (this.tabSwitches) for (const q of this.pages.values()) if (q !== page && q.windowId === page.windowId && !q.background) { q.background = true; q.update(); }
    if (page.background) { page.background = false; page.update(); }
    for (const q of this.pages.values()) if (q.windowId === page.windowId) q.updateFocus();
  }

  /** A tab the test opens "by hand", for example a mail tab no command may touch. */
  addPage(url: string, opts: { newWindow?: boolean } = {}): FakePage {
    const windowId = opts.newWindow ? ++this.nextWindow : this.currentWindow;
    const page = new FakePage(this, randomUUID().replace(/-/g, "").toUpperCase(), windowId);
    this.pages.set(page.targetId, page);
    page.load(url);
    this.discover("Target.targetCreated", { targetInfo: this.info(page) });
    return page;
  }

  /** Calls that named this target, directly or through one of its sessions. */
  callsFor(targetId: string): Call[] { return this.calls.filter((c) => c.targetId === targetId); }

  console(page: FakePage, args: unknown[]) {
    this.toSessions(page, "Runtime.consoleAPICalled", { type: "log", args: args.map((a) => ({ type: typeof a, value: a })) }, (s) => s.runtime);
  }

  network(page: FakePage, method: string, params: object, fromWorker = false) { this.toSessions(page, method, params, (s) => s.network && !!s.worker === fromWorker); }

  /**
   * Traffic a test injects into a page (as if the page had sent it), or with `worker` into its workers'
   * sessions. With `ms` the request stays in flight that long before its response; with `until`, until that promise settles.
   */
  traffic(page: FakePage, r: { method?: string; url: string; postData?: string; status?: number; body?: string; mime?: string }, opts: { worker?: boolean; ms?: number; until?: Promise<unknown> } = {}) {
    const requestId = `inj.${Math.random().toString(36).slice(2)}`;
    const worker = !!opts.worker;
    this.network(page, "Network.requestWillBeSent", { requestId, type: "Fetch", documentURL: page.url, request: { method: r.method ?? "GET", url: r.url, postData: r.postData } }, worker);
    page.bodies.set(requestId, { body: Buffer.from(r.body ?? ""), mime: r.mime ?? "application/json" });
    const finish = () => {
      this.network(page, "Network.responseReceived", { requestId, type: "Fetch", response: { url: r.url, status: r.status ?? 200, mimeType: r.mime ?? "application/json" } }, worker);
      this.network(page, "Network.loadingFinished", { requestId }, worker);
    };
    if (opts.until) void opts.until.then(finish, finish);
    else if (opts.ms) setTimeout(finish, opts.ms); else finish();
  }

  private paused = new Map<string, { session: Session; resolve: (a: PauseAction) => void; body?: Buffer }>();
  private nextPause = 1;
  /** Every Fetch.requestPaused that the fake sent: its session, stage, URL and resource type. */
  readonly pauses: { session: string; stage: "Request" | "Response"; url: string; resourceType: string; status?: number }[] = [];
  /**
   * A page that a page opens starts at about:blank, and its navigation goes through the fake network (navigateThrough)
   * after a hold: a root auto-attach client's Runtime.runIfWaitingForDebugger, or startHeld (the stand-in receiver's
   * bridge.release); else at once. Off (the default for the older tests): the page loads its committed URL at once.
   */
  networkPopups = false;
  /**
   * A new tab whose first navigation through the fake network becomes a download: with undefined, its downloadWillBegin
   * and its close come before the answer to the Fetch.continueRequest that let its response go on (then no answer comes);
   * with a number, that many ms after that answer.
   */
  downloadAfterAnswerMs: number | undefined = undefined;
  /** A window's type in the stand-in receiver's windows.get (chrome.windows: "normal", "popup", "app"); "normal" when none is named. */
  readonly windowTypes = new Map<number, string>();
  /** The sessions that a root auto-attach gave to the pages that existed then. */
  readonly autoSessions: string[] = [];
  private rootAuto = new Map<WebSocket, { waitForDebuggerOnStart: boolean }>();
  private held = new Map<string, () => void>();

  private fetchSession(page: FakePage, stage: "Request" | "Response", resourceType: string, url: string): Session | undefined {
    return [...this.sessions.values()].find((x) => x.page === page && !x.worker && x.fetch?.some((f) =>
      (f.requestStage ?? "Request") === stage && (!f.resourceType || f.resourceType === resourceType) && globMatch(f.urlPattern ?? "*", url)));
  }

  private pause(session: Session, page: FakePage, resourceType: string, request: { url: string; method: string }, response?: { status: number; headers: Headers; body: Buffer }): Promise<PauseAction> {
    const requestId = `interception-job-${this.nextPause++}.0`;
    this.pauses.push({ session: session.id, stage: response ? "Response" : "Request", url: request.url, resourceType, ...(response ? { status: response.status } : {}) });
    return new Promise<PauseAction>((resolve) => {
      this.paused.set(requestId, { session, resolve, body: response?.body });
      session.client.send(JSON.stringify({ method: "Fetch.requestPaused", sessionId: session.id, params: {
        requestId, request: { url: request.url, method: request.method, headers: {} }, frameId: resourceType === "Document" ? page.targetId : `F-${page.targetId}`, resourceType,
        ...(response ? { responseStatusCode: response.status, responseHeaders: [...response.headers].map(([name, value]) => ({ name, value })) } : {}),
      } }));
    });
  }

  /** The fake network's fetch of one hop: a *.localhost name and 127.0.0.1 only, with the URL's own Host; no redirect followed. */
  private hop(url: string, init: { method?: string; body?: string } = {}): Promise<{ status: number; headers: Headers; body: Buffer }> {
    const target = new URL(this.local(url)), host = new URL(url).host;
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: target.hostname, port: target.port, path: target.pathname + target.search, method: init.method ?? "GET", headers: { host } }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (d: Buffer) => parts.push(d));
        res.on("end", () => {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
          resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(parts) });
        });
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(init.body);
    });
  }

  /**
   * A page's fetch() through the fake network: each redirect followed here, each response paused for a session whose
   * Fetch patterns ask for it (Chrome's resource type "Fetch"). A failed request is the page's TypeError.
   */
  async pageFetch(page: FakePage, input: string, init: { method?: string; body?: string } = {}): Promise<{ url: string; redirected: boolean; status: number; headers: Headers; body: Buffer }> {
    let url = input, redirected = false;
    for (let hops = 0; ; hops++) {
      if (hops > 20) throw new TypeError("Failed to fetch");
      let r: { status: number; headers: Headers; body: Buffer };
      try { r = await this.hop(url, hops ? {} : init); } catch { throw new TypeError("Failed to fetch"); }
      const s = this.fetchSession(page, "Response", "Fetch", url);
      if (s && (await this.pause(s, page, "Fetch", { url, method: init.method ?? "GET" }, r)).kind === "fail") throw new TypeError("Failed to fetch");
      const location = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && location) { url = new URL(location, url).href; redirected = true; continue; }
      return { url, redirected, ...r };
    }
  }

  /**
   * A main-frame navigation through the fake network, as Chrome's with a client's Fetch patterns: the request stage and
   * the response stage of each hop (resource type Document), and Fetch.continueRequest's interceptResponse. It commits the
   * last URL, or ends with Chrome's error text.
   */
  async navigateThrough(page: FakePage, url: string): Promise<{ errorText?: string }> {
    let at = url;
    for (let hops = 0; hops <= 20; hops++) {
      // As Chrome's interception job: the stages of a hop come from the patterns at its start; a request-stage pause that
      // goes on with interceptResponse adds the response stage.
      const rs = this.fetchSession(page, "Request", "Document", at);
      let responseStage = this.fetchSession(page, "Response", "Document", at) !== undefined;
      if (rs) {
        const a = await this.pause(rs, page, "Document", { url: at, method: "GET" });
        if (a.kind === "fail") return { errorText: NET_ERRORS[a.reason] ?? "net::ERR_FAILED" };
        if (a.interceptResponse) responseStage = true;
      }
      let r: { status: number; headers: Headers; body: Buffer };
      try { r = await this.hop(at); } catch { return { errorText: "net::ERR_NAME_NOT_RESOLVED" }; }
      const s = responseStage ? this.fetchSession(page, "Response", "Document", at) ?? rs : undefined;
      if (s && !this.pages.has(page.targetId)) return { errorText: "net::ERR_ABORTED" };
      if (s) {
        const a = await this.pause(s, page, "Document", { url: at, method: "GET" }, r);
        if (a.kind === "fail") return { errorText: NET_ERRORS[a.reason] ?? "net::ERR_FAILED" };
      }
      const location = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && location) { at = new URL(location, at).href; continue; }
      const disposition = r.headers.get("content-disposition") ?? "";
      if (/^\s*attachment\b/i.test(disposition)) {
        if (this.downloadAfterAnswerMs !== undefined) await new Promise((resolve) => setTimeout(resolve, this.downloadAfterAnswerMs));
        // Measured on Chromium 156 (the live group popup-url): a new tab whose first navigation becomes a download closes
        // itself after downloadWillBegin.
        const fresh = !!page.opener && page.url === "about:blank";
        const name = /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? (basename(new URL(at).pathname) || "download");
        void this.saveDownload(page, at, name, async () => r.body, { frameId: page.targetId, requested: url });
        if (fresh && this.pages.get(page.targetId) === page) this.closeItself(page);
        return { errorText: "net::ERR_ABORTED" };
      }
      if (this.pages.get(page.targetId) === page) { this.navigate(page, at); this.onCommit?.(page); }
      return {};
    }
    return { errorText: "net::ERR_TOO_MANY_REDIRECTS" };
  }

  startHeld(page: FakePage) {
    const go = this.held.get(page.targetId);
    if (!go) return;
    this.held.delete(page.targetId);
    go();
  }

  navigate(page: FakePage, url: string) {
    // A navigation closes an open dialog as a dismissal (measured: Page.reload of a later session, board ab-exa).
    this.closeDialog(page, false);
    // As Chrome: the navigation starts (Page.frameStartedNavigating), then the new document commits (Page.frameNavigated).
    this.toSessions(page, "Page.frameStartedNavigating", { frameId: `F-${page.targetId}`, url, loaderId: randomUUID(), navigationType: "differentDocument" });
    page.load(url);
    if (!page.suppressFrameNavigated) this.toSessions(page, "Page.frameNavigated", { frame: { id: `F-${page.targetId}`, url, loaderId: randomUUID() }, type: "Navigation" });
    this.discover("Target.targetInfoChanged", { targetInfo: this.info(page) });
    setTimeout(() => this.toSessions(page, "Page.loadEventFired", { timestamp: Date.now() / 1000 }), 5);
  }

  /**
   * A script or same-tab link requests currentTab; Ctrl-click and middle click request newTab, Shift-click newWindow.
   * Plain target=_blank links and window.open do not send this event on the opener. This method does not commit.
   */
  requestNavigation(page: FakePage, url: string, disposition = "currentTab", reason = disposition === "currentTab" ? "scriptInitiated" : "anchorClick") {
    this.toSessions(page, "Page.frameRequestedNavigation", { frameId: `F-${page.targetId}`, reason, url, disposition });
  }

  /** A navigation of the main frame starts (Page.frameStartedNavigating) and does not commit yet: a slow server, say. */
  startNavigation(page: FakePage, url: string) {
    this.toSessions(page, "Page.frameStartedNavigating", { frameId: `F-${page.targetId}`, url, loaderId: randomUUID(), navigationType: "differentDocument" });
  }

  /**
   * The commit event of a failed navigation's error page, as Chrome sends it (measured on the Linux server, Chromium 156):
   * the frame's URL chrome-error://chromewebdata/, the failed URL in unreachableUrl. The page's own state does not change.
   */
  errorPageCommitted(page: FakePage, failedUrl: string) {
    this.toSessions(page, "Page.frameNavigated", { frame: { id: `F-${page.targetId}`, url: "chrome-error://chromewebdata/", unreachableUrl: failedUrl, loaderId: randomUUID() }, type: "Navigation" });
  }

  /** A subframe of the page (an iframe of the same process) starts a navigation to `url` and commits it. */
  subframeNavigates(page: FakePage, frameId: string, url: string) {
    this.toSessions(page, "Page.frameStartedNavigating", { frameId, url, loaderId: randomUUID(), navigationType: "differentDocument" });
    this.toSessions(page, "Page.frameNavigated", { frame: { id: frameId, parentId: `F-${page.targetId}`, url, loaderId: randomUUID() }, type: "Navigation" });
  }

  /**
   * A popup: a tab in the opener's window, or a separate window for Shift-click. With tabSwitches it comes forward.
   * `committed`: the URL that the popup commits, after the redirects of `url`.
   */
  openFrom(opener: FakePage, url: string, newWindow = false, committed = url): FakePage {
    const page = new FakePage(this, randomUUID().replace(/-/g, "").toUpperCase(), newWindow ? ++this.nextWindow : opener.windowId);
    this.pages.set(page.targetId, page);
    page.opener = opener;
    if (this.networkPopups) return this.openThrough(page, url);
    page.load(committed);
    // On the Mac the popup tab comes in front of its window with no focus, and the opener keeps its own (macWindows).
    if (this.tabSwitches && this.macWindows) { this.selectTab(page); page.updateFocus(); }
    else if (this.tabSwitches) this.activateTab(page, "open");
    // As Chromium 156 (a probe of each form of popup): url "" at the target's creation, the committed URL at its first change.
    this.discover("Target.targetCreated", { targetInfo: { ...this.info(page), url: "" } });
    setTimeout(() => { if (this.pages.get(page.targetId) === page) this.discover("Target.targetInfoChanged", { targetInfo: this.info(page) }); }, 10);
    this.onOpen?.(page, url);
    return page;
  }

  private openThrough(page: FakePage, url: string): FakePage {
    page.load("about:blank");
    this.discover("Target.targetCreated", { targetInfo: { ...this.info(page), url: "" } });
    this.held.set(page.targetId, () => void this.navigateThrough(page, url));
    let waiting = false;
    for (const [client, auto] of this.rootAuto) {
      const id = randomUUID().replace(/-/g, "").toUpperCase();
      const session: Session = { id, page, client, runtime: false, network: false };
      if (auto.waitForDebuggerOnStart && !waiting) { waiting = true; session.waiting = () => this.startHeld(page); }
      this.sessions.set(id, session);
      client.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: id, targetInfo: { ...this.info(page), url: "" }, waitingForDebugger: !!session.waiting } }));
    }
    this.onOpen?.(page, url);
    if (!waiting && !this.onOpen) setTimeout(() => this.startHeld(page), 0);
    return page;
  }

  /** The page closes itself, as Chrome closes a new tab whose first navigation became a download: its sessions end (onSelfClose). */
  closeItself(page: FakePage) {
    this.closePage(page);
    this.endSessions(page);
    this.onSelfClose?.(page);
  }

  private endSessions(page: FakePage) {
    for (const s of [...this.sessions.values()]) if (s.page === page) {
      this.stopCast(s);
      this.sessions.delete(s.id);
      this.broadcast("Target.detachedFromTarget", { sessionId: s.id, targetId: page.targetId });
    }
  }

  /** A page's target goes (Target.closeTarget): on the Mac its opener comes in front of its window again reshowMs later (macWindows). */
  closePage(page: FakePage) {
    // Chrome's own Target.closeTarget closes a tab with a dialog open (measured, board ab-exa); the calls that waited end.
    const d = page.dialog;
    if (d) { page.dialog = undefined; d.end({ accept: false }); }
    const wasFront = !page.background;
    page.close();
    this.pages.delete(page.targetId);
    this.discover("Target.targetDestroyed", { targetId: page.targetId });
    const opener = page.opener;
    if (this.macWindows && this.tabSwitches && wasFront && opener && this.pages.has(opener.targetId) && opener.windowId === page.windowId)
      setTimeout(() => { if (this.pages.has(opener.targetId) && ![...this.pages.values()].some((q) => q.windowId === opener.windowId && q !== opener && !q.background)) this.selectTab(opener); }, this.reshowMs);
  }

  /**
   * A download's response, and its URL as Chrome reports it in downloadWillBegin: in Chromium 156 (a probe with a 302
   * from an allowlisted host to another host) that is the URL after every redirect, not the URL that the click requested.
   * Each hop goes to 127.0.0.1 (local()).
   */
  async fetchDownload(url: string): Promise<{ url: string; response: Response }> {
    let final = url, response = await globalThis.fetch(this.local(final), { redirect: "manual" });
    for (let hops = 1; response.status >= 300 && response.status < 400 && response.headers.has("location"); hops++) {
      if (hops > 20) throw new Error("the fake Chrome follows at most 20 redirects");
      final = new URL(response.headers.get("location")!, final).href;
      await response.body?.cancel();
      response = await globalThis.fetch(this.local(final), { redirect: "manual" });
    }
    return { url: final, response };
  }

  /** A new tab whose navigation becomes a download, outside the fake network: it never commits a document, and it closes itself. */
  openDownload(opener: FakePage, url: string, suggestedFilename: string): { popup: FakePage; done: Promise<"completed" | "canceled" | "ignored"> } {
    const popup = this.openFrom(opener, url, false, "about:blank");
    const done = this.download(popup, url, suggestedFilename, { frameId: popup.targetId })
      .finally(() => { if (this.pages.get(popup.targetId) === popup) this.closeItself(popup); });
    return { popup, done };
  }

  /**
   * A download, as in Chrome: downloadWillBegin comes after the response's headers, with the URL after every redirect
   * (fetchDownload). Browser.downloadWillBegin and Browser.downloadProgress go to every client while an allowAndName
   * folder is set; Page.downloadWillBegin and Page.downloadProgress go to each session of the page that enabled Page,
   * the receiver's debugger of the tab too, while the page lives. `beforeBody` (for a test) runs after downloadWillBegin
   * and before the body. As in Chrome, a download that got Browser.cancelDownload writes nothing, and a folder that is
   * gone at the write (ENOENT: a capture removed its staging folder) cancels the download; neither is an error.
   * The result: "completed", "canceled", or "ignored" when no allowAndName folder is set (Chrome's own folder; the fake
   * writes nothing).
   */
  async download(page: FakePage, url: string, suggestedFilename: string, opts: { beforeBody?: (guid: string) => unknown; frameId?: string } = {}): Promise<"completed" | "canceled" | "ignored"> {
    const { url: final, response } = await this.fetchDownload(url);
    return this.saveDownload(page, final, suggestedFilename, async () => Buffer.from(await response.arrayBuffer()), { ...opts, requested: url });
  }

  private downloadFolder(): string | undefined {
    const { behavior, downloadPath } = this.downloadBehavior;
    return behavior === "allowAndName" && downloadPath ? downloadPath : undefined;
  }

  private pageSessions(page: FakePage): Session[] { return [...this.sessions.values()].filter((s) => s.page === page && !!s.pageEnabled && !s.worker); }

  private async saveDownload(page: FakePage, url: string, suggestedFilename: string, body: () => Promise<Buffer>, opts: { beforeBody?: (guid: string) => unknown; frameId?: string; requested?: string }): Promise<"completed" | "canceled" | "ignored"> {
    const folder = this.downloadFolder(), guid = randomUUID();
    const pageEvent = (method: string, params: object) => { for (const s of this.pageSessions(page)) s.client.send(JSON.stringify({ method, params, sessionId: s.id })); };
    const state = { canceled: false };
    this.activeDownloads.set(guid, state);
    try {
      const begin = { frameId: opts.frameId ?? `F-${page.targetId}`, guid, url, suggestedFilename };
      if (folder) this.broadcast("Browser.downloadWillBegin", begin);
      pageEvent("Page.downloadWillBegin", begin);
      this.onDownloadItem?.(opts.requested ?? url, url);
      await opts.beforeBody?.(guid);
      const data = await body();
      if (folder && !state.canceled) {
        try { writeFileSync(join(folder, guid), data); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; state.canceled = true; }
      }
      const done = state.canceled ? "canceled" : "completed";
      const progress = { guid, totalBytes: data.length, receivedBytes: done === "canceled" ? 0 : data.length, state: done };
      setTimeout(() => { if (folder) this.broadcast("Browser.downloadProgress", progress); pageEvent("Page.downloadProgress", progress); }, 50);
      return folder ? done : "ignored";
    } finally { this.activeDownloads.delete(guid); }
  }

  private local(url: string): string {
    const u = new URL(url);
    // A *.localhost name (the fixture's name over agent mode's endpoint) is this machine: it goes to 127.0.0.1, with no lookup.
    if (u.hostname.endsWith(".localhost")) u.hostname = "127.0.0.1";
    if (u.hostname !== "127.0.0.1") throw new Error("the fake Chrome reaches only 127.0.0.1");
    return u.href;
  }

  private toSessions(page: FakePage, method: string, params: object, want: (s: Session) => boolean = (s) => !s.worker) {
    for (const s of this.sessions.values()) if (s.page === page && want(s)) s.client.send(JSON.stringify({ method, params, sessionId: s.id }));
  }

  private broadcast(method: string, params: object) {
    for (const c of this.clients) c.send(JSON.stringify({ method, params }));
  }

  private discover(method: string, params: object) {
    for (const c of this.discovering) c.send(JSON.stringify({ method, params }));
  }

  private info(p: FakePage) {
    const attached = [...this.sessions.values()].some((s) => s.page === p);
    // Chromium 156 names the opener of a noopener popup too (a probe of each form of popup); only canAccessOpener is false.
    return { ...(p.opener ? { ...(this.pages.has(p.opener.targetId) ? { openerId: p.opener.targetId } : {}), openerFrameId: p.openerFrameId ?? `F-${p.opener.targetId}` } : {}),
      canAccessOpener: !!p.opener && !p.noopener, targetId: p.targetId, type: "page", url: p.listedUrl ?? p.url, title: p.title, attached, browserContextId: "default" };
  }

  private async onMessage(client: WebSocket, msg: { id: number; method: string; params?: any; sessionId?: string }) {
    const params = msg.params ?? {};
    const session = msg.sessionId ? this.sessions.get(msg.sessionId) : undefined;
    this.calls.push({ method: msg.method, params, sessionId: msg.sessionId, targetId: session?.page.targetId ?? params.targetId, t: Date.now() });
    const reply = (result: object) => client.send(JSON.stringify({ id: msg.id, result, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) }));
    const fail = (message: string, code = -32000) => client.send(JSON.stringify({ id: msg.id, error: { code, message }, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) }));
    try {
      if (msg.sessionId && !session) return fail(`Session with given id not found.`);
      const failure = this.failOnce.get(msg.method);
      if (failure !== undefined) { this.failOnce.delete(msg.method); return fail(failure); }
      const d = this.delays.get(msg.method), delay = typeof d === "function" ? d(params) : d;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      const result = session ? await this.onSession(session, msg.method, params) : await this.onBrowser(client, msg.method, params);
      if (msg.sessionId && !this.sessions.has(msg.sessionId)) return; // detached meanwhile: Chrome sends no reply
      if (result === undefined) return fail(`'${msg.method}' wasn't found`, -32601);
      reply(result);
    } catch (e) { fail((e as Error).message); }
  }

  private async onBrowser(client: WebSocket, method: string, params: any): Promise<object | undefined> {
    switch (method) {
      case "Browser.getVersion": return { protocolVersion: "1.3", product: "FakeChrome/1.0", userAgent: "FakeChrome" };
      case "Browser.getWindowForTarget": {
        const p = this.pages.get(params.targetId);
        if (!p) throw new Error("No target with given id found");
        return { windowId: p.windowId, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: "normal" } };
      }
      case "Browser.setDownloadBehavior": this.downloadBehavior = { behavior: params.behavior, downloadPath: params.downloadPath }; return {};
      case "Browser.cancelDownload": { const d = this.activeDownloads.get(params.guid); if (d) d.canceled = true; return {}; }
      case "Browser.close": setTimeout(() => void this.close(), 5); return {};
      case "Target.getTargets": return { targetInfos: [...[...this.pages.values()].map((p) => this.info(p)), ...this.otherTargets.map((t) => ({ ...t, attached: false }))] };
      // As Chrome: the targets that exist come before the answer.
      case "Target.setDiscoverTargets":
        if (!params.discover) this.discovering.delete(client);
        else if (!this.discovering.has(client)) {
          this.discovering.add(client);
          for (const p of this.pages.values()) client.send(JSON.stringify({ method: "Target.targetCreated", params: { targetInfo: this.info(p) } }));
        }
        return {};
      case "Target.getTargetInfo": {
        const p = this.pages.get(params.targetId);
        if (!p) throw new Error("No target with given id found");
        return p.omitTargetInfo ? {} : { targetInfo: this.info(p) };
      }
      // As Chrome: each page that exists is attached at once (not waiting); a new page that a page opens waits (networkPopups).
      case "Target.setAutoAttach":
        if (!params.autoAttach) { this.rootAuto.delete(client); return {}; }
        if (!this.rootAuto.has(client)) for (const page of this.pages.values()) {
          const id = randomUUID().replace(/-/g, "").toUpperCase();
          this.sessions.set(id, { id, page, client, runtime: false, network: false });
          this.autoSessions.push(id);
          client.send(JSON.stringify({ method: "Target.attachedToTarget", params: { sessionId: id, targetInfo: { ...this.info(page), attached: true }, waitingForDebugger: false } }));
        }
        this.rootAuto.set(client, { waitForDebuggerOnStart: !!params.waitForDebuggerOnStart });
        return {};
      case "Target.createTarget": {
        const windowId = params.newWindow ? ++this.nextWindow : params.windowId ?? this.currentWindow;
        const page = new FakePage(this, randomUUID().replace(/-/g, "").toUpperCase(), windowId);
        page.background = this.backgroundTabs && !!params.background && !params.newWindow;
        this.pages.set(page.targetId, page);
        page.load(params.url ?? "about:blank");
        this.discover("Target.targetCreated", { targetInfo: this.info(page) });
        this.onCreateTarget?.(page);
        if (params.newWindow && !params.background) this.focusWindow(windowId, "open", page.targetId); // a new window in front takes the focus
        return { targetId: page.targetId };
      }
      case "Target.activateTarget": {
        const page = this.pages.get(params.targetId);
        if (!page) throw new Error("No target with given id found");
        this.activateTab(page, "activate");
        return {};
      }
      case "Target.attachToTarget": {
        const page = this.pages.get(params.targetId);
        if (!page) throw new Error("No target with given id found");
        const id = randomUUID().replace(/-/g, "").toUpperCase();
        this.sessions.set(id, { id, page, client, runtime: false, network: false });
        return { sessionId: id };
      }
      case "Target.detachFromTarget": {
        const s = this.sessions.get(params.sessionId);
        if (!s) throw new Error("No session with given id found");
        this.stopCast(s);
        this.sessions.delete(s.id);
        if (s.page.focusEmulated.delete(s.id)) s.page.update();
        this.broadcast("Target.detachedFromTarget", { sessionId: s.id, targetId: s.page.targetId });
        return {};
      }
      case "Target.closeTarget": {
        const page = this.pages.get(params.targetId);
        if (!page) throw new Error("No target with given id found");
        if (this.closeRunsBeforeUnload && page.beforeUnload && !(await this.openDialog(page, "beforeunload", "")).accept) return { success: false };
        this.closePage(page);
        this.endSessions(page);
        return { success: true };
      }
      case "IO.read": return this.read(params);
      case "IO.close": this.streams.delete(params.handle); return {};
      default: return undefined;
    }
  }

  private read(params: { handle: string; size?: number }) {
    const st = this.streams.get(params.handle);
    if (!st) throw new Error("Invalid stream handle");
    const chunk = st.data.subarray(st.offset, st.offset + (params.size ?? 1 << 20));
    st.offset += chunk.length;
    return { data: chunk.toString("base64"), base64Encoded: true, eof: st.offset >= st.data.length };
  }

  /**
   * Screencast: a frame every 33 ms, the next only after the last was acknowledged, as Chrome does. Like
   * Chrome, the first frame has the window's own size; later ones have the emulated size.
   */
  private startCast(s: Session, params: { maxWidth?: number; maxHeight?: number }) {
    this.stopCast(s);
    const cast: Cast = { maxWidth: params.maxWidth ?? 1e9, maxHeight: params.maxHeight ?? 1e9, waiting: false, sent: 0, acked: 0, timer: setInterval(() => {
      if (cast.waiting || !s.page.drawing) return;
      const m = cast.sent > 0 ? s.page.override : undefined;
      let w = m ? Math.round(m.width * m.deviceScaleFactor) : 1280, h = m ? Math.round(m.height * m.deviceScaleFactor) : 800;
      const k = Math.min(1, cast.maxWidth / w, cast.maxHeight / h);
      w = Math.round(w * k); h = Math.round(h * k);
      cast.waiting = true;
      cast.sent++;
      this.frames.sent++;
      const metadata = { offsetTop: 0, pageScaleFactor: 1, deviceWidth: w, deviceHeight: h, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1000 };
      s.client.send(JSON.stringify({ method: "Page.screencastFrame", params: { data: this.jpeg(w, h), metadata, sessionId: cast.sent }, sessionId: s.id }));
    }, 33) };
    s.cast = cast;
  }

  stopCast(s: Session) {
    if (s.cast) clearInterval(s.cast.timer);
    s.cast = undefined;
  }

  private jpegs = new Map<string, string>();
  private jpeg(w: number, h: number): string {
    const key = `${w}x${h}`;
    if (!this.jpegs.has(key)) this.jpegs.set(key, greyJpeg(w, h).toString("base64"));
    return this.jpegs.get(key)!;
  }

  private async onSession(s: Session, method: string, params: any): Promise<object | undefined> {
    const page = s.page;
    if (method === "Page.enable") s.pageEnabled = true; // Chrome's browser side turns the session's Page events on at once
    // A dialog blocks the page (FakeChrome.openDialog): input is dropped, and the renderer's calls wait for the close.
    while (page.dialog && !DIALOG_FREE.has(method)) {
      if (method.startsWith("Input.")) return {};
      await page.dialog.closed;
      if (!this.sessions.has(s.id)) return {};
    }
    switch (method) {
      case "Page.handleJavaScriptDialog": {
        if (!page.dialog || !page.dialog.seen.has(s.id)) throw new Error("No dialog is showing");
        this.closeDialog(page, !!params.accept, params.promptText);
        return {};
      }
      case "Page.reload": this.navigate(page, page.url); return {};
      case "Emulation.setFocusEmulationEnabled":
        if (params.enabled) page.focusEmulated.add(s.id); else page.focusEmulated.delete(s.id);
        page.update();
        return {};
      case "Page.bringToFront": if (!this.stayBehind.has(page.targetId)) this.activateTab(page, "bringToFront"); return {};
      case "Page.enable": page.onPageEnable?.(); return {};
      case "Fetch.enable": s.fetch = Array.isArray(params.patterns) ? params.patterns : [{ urlPattern: "*" }]; return {};
      case "Fetch.disable":
        s.fetch = undefined;
        for (const [id, x] of [...this.paused]) if (x.session === s) { this.paused.delete(id); x.resolve({ kind: "continue" }); }
        return {};
      case "Fetch.continueRequest": case "Fetch.failRequest": {
        const x = this.paused.get(params.requestId);
        if (!x || x.session.page !== page) throw new Error("Invalid InterceptionId.");
        this.paused.delete(params.requestId);
        x.resolve(method === "Fetch.failRequest" ? { kind: "fail", reason: String(params.errorReason) } : { kind: "continue", interceptResponse: !!params.interceptResponse });
        return {};
      }
      case "Fetch.getResponseBody": case "Fetch.takeResponseBodyAsStream": {
        const x = this.paused.get(params.requestId);
        if (!x || x.session.page !== page) throw new Error("Invalid InterceptionId.");
        if (!x.body) throw new Error("Can only get response body on HeadersReceived pattern matched requests.");
        if (method === "Fetch.getResponseBody") return { body: x.body.toString("base64"), base64Encoded: true };
        const handle = randomUUID();
        this.streams.set(handle, { data: x.body, offset: 0 });
        x.body = undefined;
        return { stream: handle };
      }
      case "Network.disable": return {};
      case "Network.setBypassServiceWorker": return {};
      case "Runtime.runIfWaitingForDebugger": { const go = s.waiting; s.waiting = undefined; go?.(); return {}; }
      case "Target.setAutoAttach":
        // Like Chrome: each of the page's workers is attached through this session, announced on it.
        if (params.autoAttach) for (const url of page.workers) {
          const id = randomUUID().replace(/-/g, "").toUpperCase();
          this.sessions.set(id, { id, page, client: s.client, runtime: false, network: false, worker: url });
          s.client.send(JSON.stringify({ method: "Target.attachedToTarget", sessionId: s.id,
            params: { sessionId: id, waitingForDebugger: false, targetInfo: { targetId: `W-${id.slice(0, 8)}`, type: "worker", url, title: "", attached: true } } }));
        }
        return {};
      case "Target.detachFromTarget": return this.onBrowser(s.client, method, params);
      case "Target.getTargetInfo": return { targetInfo: this.info(page) };
      case "Emulation.setDeviceMetricsOverride":
        page.metrics = { width: params.width, height: params.height, deviceScaleFactor: params.deviceScaleFactor };
        page.metricsBy = s.id;
        page.relayout();
        return {};
      case "Emulation.clearDeviceMetricsOverride": {
        const had = page.override;
        page.metrics = page.metricsBy = undefined;
        if (had) page.relayout();
        return {};
      }
      case "Page.startScreencast": this.startCast(s, params); return {};
      case "Page.stopScreencast": this.stopCast(s); return {};
      case "Page.screencastFrameAck": if (s.cast) { s.cast.waiting = false; s.cast.acked++; this.frames.acked++; } return {};
      case "Runtime.enable": s.runtime = true; return {};
      case "Network.enable": s.network = true; return {};
      case "Page.navigate": {
        const url = String(params.url);
        if (this.fetchSession(page, "Request", "Document", url) || this.fetchSession(page, "Response", "Document", url)) {
          const r = await this.navigateThrough(page, url);
          return { frameId: `F-${page.targetId}`, loaderId: randomUUID(), ...r };
        }
        this.navigate(page, url);
        return { frameId: `F-${page.targetId}`, loaderId: randomUUID() };
      }
      case "Page.createIsolatedWorld": return { executionContextId: page.createIsolatedWorld() };
      case "Runtime.evaluate": page.onEvaluate?.(params); return page.evaluate(String(params.expression), !!params.awaitPromise, params.contextId);
      case "Input.dispatchMouseEvent": {
        if (params.type === "mouseWheel") {
          page.wheel += params.deltaY ?? 0;
          // A pane that scrolls (data-scrolls, like the Sheets grid) redraws under the wheel; elsewhere nothing moves,
          // except the page itself with FakeChrome.scrolls.
          if (page.hit(params.x, params.y)?.hasAttribute("data-scrolls")) page.paint++;
          else if (this.scrolls) page.scrollTo(page.scrollX + (params.deltaX ?? 0), page.scrollY + (params.deltaY ?? 0));
          return {};
        }
        if (params.type === "mouseMoved") await page.moveWait(this.moveFallbackMs);
        else { page.flushMoves(); if (page.drops(params.type)) return {}; }
        const el = page.hit(params.x, params.y);
        if (params.type === "mouseMoved") { page.hovered = el; if (el) el.onhover?.(page, el); }
        // On Linux a press in a page whose window is not the active one makes Chrome activate that window (measured on Chromium 156).
        // On the Mac it gives the page the focus with no activation, and no other page gets a blur (macWindows).
        if (params.type === "mousePressed" && this.macWindows) { if (page.windowId !== this.focusedWindow && !page.keyFocus) { page.keyFocus = true; page.updateFocus(); } }
        else if (params.type === "mousePressed") this.focusWindow(page.windowId, "press", page.targetId);
        if (params.type === "mousePressed" && el && (el.value !== undefined || el.isContentEditable)) { // a press focuses a text field, as in Chrome, with the caret where it lands
          page.focused = el;
          el.selectionStart = el.selectionEnd = Math.max(0, Math.min(el.caretText.length, Math.round((params.x - el.getBoundingClientRect().left - 2) / 8)));
        }
        if (params.type === "mouseReleased" && el) {
          // A file input, or a label for one: with the chooser intercepted, Chrome tells the session and opens no dialog.
          const file = el.type === "file" && el.tagName === "INPUT" ? el : el.tagName === "LABEL" ? page.select(`#${el.getAttribute("for")}`)[0] : undefined;
          if (file?.type === "file") {
            const who = [...this.sessions.values()].find((x) => x.page === page && x.chooser);
            const named = page.chooserFor ? page.chooserFor(file) : file; // a test's hook: another input's chooser (a frame's), or none
            if (who && named) { page.fileChoosers++; who.client.send(JSON.stringify({ method: "Page.fileChooserOpened", params: { frameId: `F-${page.targetId}`, mode: "selectSingle", backendNodeId: page.elements.indexOf(named) + 2 }, sessionId: who.id })); }
            return {};
          }
          await page.activate(el, params.button, params.modifiers);
        }
        return {};
      }
      case "Input.insertText":
        // An app's own editor (data-keys-only, like the Google Sheets cell editor) ignores inserted text.
        if (page.focused?.hasAttribute("data-keys-only")) return {};
        if (page.windowId !== this.focusedWindow && !page.keyFocus) { page.keyFocus = true; page.updateFocus(); }
        page.typeInto(params.text);
        return {};
      case "Input.dispatchKeyEvent":
        page.flushMoves();
        if (page.drops(`${params.type} ${params.key}`)) return {};
        // Keys do not activate the window; they give the page the focus all the same (window-keys-inactive).
        if (page.windowId !== this.focusedWindow && !page.keyFocus) { page.keyFocus = true; page.updateFocus(); }
        page.keyEvents.push({ type: params.type, key: params.key, modifiers: params.modifiers ?? 0, keyCode: params.windowsVirtualKeyCode,
          native: params.nativeVirtualKeyCode, text: params.text, commands: params.commands });
        if (params.type === "keyDown" || params.type === "rawKeyDown") { page.keys.push(params.key); page.onKey?.(params.key); page.moveCaret(params.key, params.modifiers ?? 0); }
        // In a grid editor (data-cells), Tab and Enter commit the cell and leave the editor empty for the next one.
        if ((params.key === "Tab" || params.key === "Enter") && params.type !== "keyUp" && page.focused?.hasAttribute("data-cells")) {
          page.cells.push(page.focused.text);
          page.focused.text = "";
        }
        // A key with text types it, as in Chrome (Enter's "\r" only submits).
        if (params.type === "keyDown" && params.text && params.text !== "\r") page.typeInto(params.text);
        return {};
      case "DOM.getDocument": page.onDocument?.(); return { root: { nodeId: 1, nodeName: "#document", documentURL: page.url } };
      case "DOM.querySelector": {
        const el = page.select(params.selector)[0];
        return { nodeId: el ? page.elements.indexOf(el) + 2 : 0 };
      }
      case "Page.setInterceptFileChooserDialog": s.chooser = !!params.enabled; return {};
      // A node's backend id: the fake numbers both alike (an element's index + 2).
      case "DOM.describeNode": return { node: { nodeId: params.nodeId, backendNodeId: params.nodeId ?? params.backendNodeId, nodeName: "INPUT" } };
      case "DOM.setFileInputFiles": {
        const el = page.elements[(params.nodeId ?? params.backendNodeId) - 2];
        if (!el) throw new Error("Could not find node with given id");
        el.files = (params.files as string[]).map((f) => ({ name: basename(f) }));
        return {};
      }
      case "Page.getLayoutMetrics": return { cssContentSize: { x: 0, y: 0, ...(page.contentSize?.(page.width, page.height) ?? { width: page.width, height: 2400 }) }, cssVisualViewport: { pageX: 0, pageY: 0 } };
      case "Page.captureScreenshot": {
        if (page.captureLimit !== undefined && params.clip?.height > page.captureLimit) throw new Error("Unable to capture screenshot: page exceeds the capture limit");
        let data = PNG_1x1;
        if (params.clip) { // A clip: 8x8 pixels at the device scale, all in a colour that follows page.paint.
          const k = page.override?.deviceScaleFactor ?? 1, v = page.paint % 256;
          data = rgbaPng(Math.max(1, Math.round(8 * k)), Math.max(1, Math.round(8 * k)), () => [v, 255 - v, 128, 255]).toString("base64");
        } else if (page.background) data = page.framesDrawn >= 2 ? SHOT_FULL : SHOT_TOP_ONLY;
        return page.background ? page.capture({ data }, params, s.id) : { data };
      }
      case "Page.getFrameTree": {
        const hash = page.url.indexOf("#");
        return { frameTree: { frame: { id: `F-${page.targetId}`,
          url: hash < 0 ? page.url : page.url.slice(0, hash),
          urlFragment: hash < 0 ? undefined : page.url.slice(hash),
          securityOrigin: page.securityOrigin ?? new URL(page.url).origin,
        } } };
      }
      case "Network.getResponseBody": {
        const b = page.bodies.get(params.requestId);
        if (!b) throw new Error("No resource with given identifier found");
        const text = /^(text\/|application\/json)/.test(b.mime);
        return { body: text ? b.body.toString("utf8") : b.body.toString("base64"), base64Encoded: !text };
      }
      case "Network.loadNetworkResource": {
        let res: Response;
        try { res = await globalThis.fetch(this.local(params.url)); }
        catch { return { resource: { success: false, netErrorName: "net::ERR_FAILED" } }; }
        const handle = randomUUID();
        this.streams.set(handle, { data: Buffer.from(await res.arrayBuffer()), offset: 0 });
        return { resource: { success: res.ok, httpStatusCode: res.status, stream: handle, headers: Object.fromEntries(res.headers) } };
      }
      case "IO.read": return this.read(params);
      case "IO.close": this.streams.delete(params.handle); return {};
      default: return undefined;
    }
  }
}
