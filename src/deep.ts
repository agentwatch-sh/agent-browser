// The page side of the CLI's selectors, focus and text across open shadow roots: one engine for every page function
// of browser.ts, input.ts, outline.ts and record.ts. Tab.evaluate installs it in agent-browser's isolated world before
// each page function whose source names __abDeep (DEEP_INSTALL). A closed shadow root stays out of reach: a page
// script cannot see it.

/** The engine's API, as a page function reads it (globalThis.__abDeep in agent-browser's isolated world). */
export type Deep = {
  /**
   * The element that a CSS selector names: root.querySelector's when it finds one (today's element, and its error for
   * a selector that it refuses), else the first match inside an open shadow root, in composed order.
   */
  query(selector: string, root?: Document | Element): Element | null;
  /** Every element under root that the selector names, in composed order; with no open shadow root there, root.querySelectorAll's list. */
  queryAll(selector: string, root?: Document | Element): Element[];
  /** The elements under root in composed order: `fn` gets each one with its tree's depth (0: the document), and true stops the walk. */
  each(root: Document | Element, fn: (el: Element, depth: number) => boolean | void): { hosts: number; capped: boolean };
  /** The focused element, inside open shadow roots too. */
  active(): Element | null;
  /** The parent in the composed tree: a slotted element's slot, a shadow root's host for the root's top elements. */
  up(el: Element): Element | null;
  /** `el` is `outer` or inside it in the composed tree (up). */
  inside(outer: Element, el: Element | null): boolean;
  /** The element at a viewport point, inside open shadow roots too. */
  at(x: number, y: number): Element | null;
  /** A text field for `type`: an editable element (isContentEditable, or contenteditable "", "true" or "plaintext-only"). */
  editable(el: Element): boolean;
  /** A reader of an element's text: innerText where no open shadow root is inside it, else the composed tree's text. */
  texter(root?: Document | Element): (el: Element) => string | undefined;
};

declare global {
  var __abDeep: Deep;
}

/** The engine. It is serialised (toString) into the page, so it closes over nothing. */
export function deepEngine(): Deep {
  // The walk's bounds, as the input stage's (src/relay/stage.ts, EACH and DEEP_ACTIVE): a huge page cannot hang a command.
  const MAX = 50000, DEPTH = 16;
  const isRoot = (n: Node | null): n is ShadowRoot => !!n && n.nodeType === 11 && !!(n as ShadowRoot).host;
  // The tree's parent, crossing from a shadow root to its host (Playwright's parentElementOrShadowHost): the combinators'.
  const parent = (e: Element): Element | null => e.parentElement ?? (isRoot(e.parentNode) ? e.parentNode.host : null);
  const up = (e: Element): Element | null => e.assignedSlot ?? parent(e);
  const isSlot = (e: Element, d: number): e is HTMLSlotElement => d > 0 && e.localName === "slot" && typeof (e as HTMLSlotElement).assignedNodes === "function";
  const depthOf = (n: Document | Element): number => {
    let d = 0;
    for (let r = n.getRootNode(); isRoot(r) && d < 64; r = r.host.getRootNode()) d++;
    return d;
  };

  const each = (root: Document | Element, fn: (el: Element, depth: number) => boolean | void) => {
    let n = 0, hosts = 0, capped = false;
    const stack: [Element, number][] = [];
    const add = (list: ArrayLike<Element>, d: number) => { for (let i = list.length - 1; i >= 0; i--) stack.push([list[i], d]); };
    // Pushed in reverse: a host's shadow root comes first, at the host, then the light children that no slot takes; a
    // slot's assigned elements come at the slot, then its own children.
    const open = (e: Element, d: number) => {
      if (e.shadowRoot && d < DEPTH) {
        hosts++;
        add([...e.children].filter((c) => !c.assignedSlot), d);
        add(e.shadowRoot.children, d + 1);
      } else if (isSlot(e, d)) {
        add(e.children, d);
        add(e.assignedElements(), d - 1);
      } else add(e.children, d);
    };
    if (root.nodeType === 9) add((root as Document).children, 0);
    else open(root as Element, depthOf(root));
    while (stack.length) {
      const [e, d] = stack.pop()!;
      if (++n > MAX) { capped = true; break; }
      if (fn(e, d) === true) break;
      open(e, d);
    }
    return { hosts, capped };
  };

  type Complex = { parts: string[]; combs: string[] };
  /** A selector list as compounds and the combinators between them (combs[i]: the one before parts[i]); null when it does not split. */
  const parse = (sel: string): Complex[] | null => {
    const list: Complex[] = [];
    let parts: string[] = [], combs: string[] = [], cur = "", comb = "", nest = 0, quote = "";
    const flush = () => { if (!cur) return; combs.push(parts.length ? comb || " " : ""); parts.push(cur); cur = ""; comb = ""; };
    const end = () => { flush(); if (parts.length) list.push({ parts, combs }); parts = []; combs = []; comb = ""; };
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (ch === "\\") {
        // An escape: up to 6 hex digits and one white space after them, or the next character.
        let j = i + 1;
        if (/[0-9a-f]/i.test(sel[j] ?? "")) {
          while (j < sel.length && j < i + 7 && /[0-9a-f]/i.test(sel[j])) j++;
          if (/[ \t\n\r\f]/.test(sel[j] ?? "")) j++;
        } else j++;
        cur += sel.slice(i, j);
        i = j - 1;
        continue;
      }
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { nest++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { nest--; cur += ch; continue; }
      if (nest > 0) { cur += ch; continue; }
      if (ch === ",") { end(); continue; }
      if (/[ \t\n\r\f]/.test(ch)) { flush(); if (parts.length && !comb) comb = " "; continue; }
      if (ch === ">" || ch === "+" || ch === "~") { flush(); comb = ch; continue; }
      cur += ch;
    }
    if (quote || nest) return null;
    end();
    return list.length ? list : null;
  };

  const is = (e: Element, s: string) => { try { return e.matches(s); } catch { return false; } };
  // Right to left, as Playwright's evaluator: the descendant and child combinators climb to a shadow root's host, the
  // sibling combinators stay in one tree. A failed climb past the nearest match ends the search when the next
  // combinator is the same kind: a farther match has fewer ancestors (or earlier siblings) left.
  const fits = (e: Element, c: Complex, i: number): boolean => {
    if (i === 0) return true;
    const k = c.combs[i], s = c.parts[i - 1], next = c.combs[i - 1];
    if (k === ">") { const p = parent(e); return !!p && is(p, s) && fits(p, c, i - 1); }
    if (k === "+") { const p = e.previousElementSibling; return !!p && is(p, s) && fits(p, c, i - 1); }
    if (k === "~") {
      for (let p = e.previousElementSibling; p; p = p.previousElementSibling)
        if (is(p, s)) { if (fits(p, c, i - 1)) return true; if (next === "~") return false; }
      return false;
    }
    for (let p = parent(e); p; p = parent(p))
      if (is(p, s)) { if (fits(p, c, i - 1)) return true; if (next === " ") return false; }
    return false;
  };
  const matches = (e: Element, list: Complex[]) => list.some((c) => is(e, c.parts[c.parts.length - 1]) && fits(e, c, c.parts.length - 1));

  const query = (sel: string, root: Document | Element = document): Element | null => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    const list = parse(sel);
    if (!list) return null;
    const d0 = root.nodeType === 9 ? 0 : depthOf(root);
    let found: Element | null = null;
    // root.querySelector covered root's own tree.
    each(root, (e, d) => { if (d !== d0 && matches(e, list)) { found = e; return true; } });
    return found;
  };

  const queryAll = (sel: string, root: Document | Element = document): Element[] => {
    const light = [...root.querySelectorAll(sel)], own = new Set(light), list = parse(sel), out: Element[] = [];
    const d0 = root.nodeType === 9 ? 0 : depthOf(root);
    const r = each(root, (e, d) => { if (d === d0 ? own.has(e) : !!list && matches(e, list)) out.push(e); });
    if (!r.hosts && d0 === 0) return light;
    if (r.capped) { const seen = new Set(out); for (const e of light) if (!seen.has(e)) out.push(e); }
    return out;
  };

  const active = (): Element | null => {
    let a = document.activeElement;
    for (let i = 0; a && a.shadowRoot && a.shadowRoot.activeElement && i < DEPTH; i++) a = a.shadowRoot.activeElement;
    return a;
  };

  const inside = (outer: Element, el: Element | null): boolean => {
    for (let p = el, i = 0; p && i < 4096; p = up(p), i++) if (p === outer) return true;
    return false;
  };

  const at = (x: number, y: number): Element | null => {
    let e = document.elementFromPoint(x, y);
    for (let i = 0; e && e.shadowRoot && i < DEPTH; i++) {
      const f = e.shadowRoot.elementFromPoint(x, y);
      if (!f || f === e) break;
      e = f;
    }
    return e;
  };

  const editable = (el: Element): boolean => {
    if ((el as HTMLElement).isContentEditable) return true;
    const v = el.getAttribute("contenteditable");
    return v !== null && /^(|true|plaintext-only)$/i.test(v);
  };

  const texter = (root: Document | Element = document) => {
    // An element whose own tree holds an open shadow root's host or a shadow tree's slot under it: innerText walks
    // the DOM's children (measured, Chromium 156: no shadow root's text, and none of a slot's assigned nodes).
    const dirty = new Set<Element>();
    const mark = (e: Element | null) => { for (; e && !dirty.has(e); e = e.parentElement) dirty.add(e); };
    const check = (e: Element, d: number) => { if ((e.shadowRoot && d < DEPTH) || isSlot(e, d)) mark(e); };
    if (root.nodeType === 1) check(root as Element, depthOf(root));
    each(root, (e, d) => { check(e, d); });
    const styles = new Map<Element, CSSStyleDeclaration>();
    const style = (e: Element) => { let s = styles.get(e); if (!s) styles.set(e, (s = getComputedStyle(e))); return s; };
    const flat = (e: Element, d: number): [Node, number][] => {
      if (e.shadowRoot && d < DEPTH) return [...e.shadowRoot.childNodes].map((k) => [k, d + 1]);
      if (isSlot(e, d)) {
        const a = e.assignedNodes();
        if (a.length) return a.map((k) => [k, d - 1]);
      }
      return [...e.childNodes].map((k) => [k, d]);
    };
    return (el: Element): string | undefined => {
      if (!dirty.has(el) || style(el).display === "none") return (el as HTMLElement).innerText;
      // innerText's steps (HTML, "rendered text collection steps") over the composed tree: a number is a required line
      // break count; `c`: white space that CSS collapses.
      const items: (number | { s: string; c: boolean })[] = [];
      let n = 0;
      const collect = (node: Node, d: number): void => {
        if (++n > MAX) return;
        if (node.nodeType === 3) {
          const p = node.parentElement ?? (isRoot(node.parentNode) ? node.parentNode.host : null);
          if (!p) return;
          const cs = style(p), raw = (node as Text).data;
          if (cs.visibility !== "visible") return;
          if (/^(pre|pre-wrap|break-spaces)$/.test(cs.whiteSpace)) items.push({ s: raw, c: false });
          else if (cs.whiteSpace === "pre-line") items.push({ s: raw.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n"), c: true });
          else items.push({ s: raw.replace(/[ \t\n\r\f]+/g, " "), c: true });
          return;
        }
        if (node.nodeType !== 1) return;
        const e = node as Element, cs = style(e);
        if (cs.display === "none") return;
        if (e.localName === "br") { items.push({ s: "\n", c: false }); return; }
        const lb = e.localName === "p" ? 2 : /^(block|flex|grid|table|list-item|flow-root|table-caption)$/.test(cs.display) ? 1 : 0;
        if (lb) items.push(lb);
        if (!dirty.has(e) && cs.display !== "contents") items.push({ s: (e as HTMLElement).innerText ?? "", c: false });
        else for (const [k, kd] of flat(e, d)) collect(k, kd);
        if (cs.display === "table-cell" && e.nextElementSibling) items.push({ s: "\t", c: false });
        if (cs.display === "table-row" && e.nextElementSibling) items.push({ s: "\n", c: false });
        if (lb) items.push(lb);
      };
      for (const [k, kd] of flat(el, depthOf(el))) collect(k, kd);
      let out = "", brk = 0, trail = 0;
      for (const it of items) {
        if (typeof it === "number") { if (out) brk = Math.max(brk, it); continue; }
        let s = it.s;
        if (it.c && (brk || !out || out.endsWith(" ") || out.endsWith("\n"))) s = s.replace(/^ +/, "");
        if (!s) continue;
        if (brk) { out = out.slice(0, out.length - trail) + "\n".repeat(brk); brk = 0; }
        out += s;
        trail = it.c ? s.length - s.replace(/ +$/, "").length : 0;
      }
      return out.slice(0, out.length - trail);
    };
  };

  return { query, queryAll, each, active, up, inside, at, editable, texter };
}

/** Put before a page function's call (Tab.evaluate): a new engine for each call, so a world never keeps an old one. */
export const DEEP_INSTALL = `globalThis.__abDeep = (${deepEngine.toString()})();\n`;
