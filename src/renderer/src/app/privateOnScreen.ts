import { type OnScreenDetail, type OnScreenKind, onScreenDetails } from "@shared/privateDetails";
import { labelEnter, labelLeave } from "../design/core/iconLabel";
import { PRIVATE_WORDS } from "./privateWords";
import "./private.css";

/**
 * Personal details hidden on screen (docs/private-details.md): while the
 * look keeps them hidden, every email, network address and key the window
 * draws sits under a bar, so a screen share, recording or stream shows none.
 * The bars are a CSS Custom Highlight over the words, never a change to the
 * markup, so copying, selecting and assistive technology keep the real
 * words. Each card's page and panel hides its own the same way
 * (`FRAME_PRIVATE_SCRIPT`).
 *
 * Pointing at a bar says what it hides; a click shows those words, and so
 * does Enter on a control that holds them; Esc, while one shown is still
 * drawn here or in a page, hides every one shown again, in the window and
 * every page.
 * A field holding a detail draws dots until it has the focus.
 */

/** The highlight's name, which `private.css` draws as a bar. */
export const PRIVATE_HIGHLIGHT = "inf-private";
/**
 * Never read: code a page runs, and the parts a person types in. Text fields
 * draw dots instead (`FIELDS`); a list box and an editable region draw
 * neither, and the window's own lists draw stand-ins (docs/private-details.md,
 * "What it does not cover").
 */
const SKIP = "script,style,noscript,template,textarea,input,select,[contenteditable]";
/** The fields whose words draw as dots while they hold a detail and have no focus. */
const FIELDS =
  "textarea,input:not([type]),input[type=text],input[type=email],input[type=search],input[type=url]";
const FIELD_MARK = "data-inf-private-field";
/** A figure's text element holding a hidden detail (`private.css`). */
const FIGURE_MARK = "data-inf-private-figure";

type Hidden = OnScreenDetail & { node: Text; range: Range };

/** Each text node holding a detail, and its details in order. */
const found = new Map<Text, Hidden[]>();
/** The words a press showed, wherever they are drawn, until Esc or the switch hides them again. */
const revealed = new Set<string>();
/** The pages (a card's page, a panel) that say they draw a detail a press showed, by document. */
const pagesShowing = new Set<string>();
/** Moves each time Esc hides every shown detail; each page hears it with the theme and hides its own (`FramePrivacy`). */
let hiddenCount = 0;
/** Whether a shown detail is drawn in the window or any page, which each page hears so its Esc can hide them. */
let anyShown = false;
let hiding = true;
/** The figure text elements drawn without their words now, so the next paint can give back the ones it no longer hides. */
let figures = new Set<Element>();
let started = false;
/** The box a label for a bar stands on: words have no element of their own to label. */
let anchor: HTMLElement | null = null;
let pointing: Hidden | null = null;
let pointerQueued = false;
let lastPointer = { x: 0, y: 0 };
/** Who hears each change to what is hidden: a stand-in redraws as its words show or hide (`PrivateText`). */
const listeners = new Set<() => void>();
/** Moves with each change to what is hidden, for `useSyncExternalStore`. */
let version = 0;

function told(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function readNode(node: Text, checked: boolean): void {
  const parent = node.parentElement;
  if (!parent || (!checked && parent.closest(SKIP))) {
    found.delete(node);
    return;
  }
  const details = onScreenDetails(node.data);
  if (details.length === 0) {
    found.delete(node);
    return;
  }
  found.set(
    node,
    details.map((detail) => {
      const range = document.createRange();
      range.setStart(node, detail.start);
      range.setEnd(node, detail.end);
      return { ...detail, node, range };
    }),
  );
}

function readTree(root: Node): void {
  if (root instanceof Text) {
    readNode(root, false);
    return;
  }
  if (!(root instanceof Element) || !root.isConnected) return;
  if (root.closest(SKIP)) {
    markFields(root);
    return;
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node instanceof Element
        ? node.matches(SKIP)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_ACCEPT,
  });
  for (let node = walk.nextNode(); node; node = walk.nextNode()) readNode(node as Text, true);
  markFields(root);
}

function markField(field: HTMLInputElement | HTMLTextAreaElement): void {
  const dotted =
    hiding && field !== document.activeElement && onScreenDetails(field.value).length > 0;
  if (field.hasAttribute(FIELD_MARK) !== dotted) field.toggleAttribute(FIELD_MARK, dotted);
}

function markFields(root: Element): void {
  if (root.matches(FIELDS)) markField(root as HTMLInputElement);
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FIELDS))
    markField(field);
}

/** Draws every hidden detail still on the page as one highlight, or none while details show. */
function paint(): void {
  const highlights = globalThis.CSS?.highlights;
  if (!highlights) return;
  if (!hiding) {
    highlights.delete(PRIVATE_HIGHLIGHT);
    markFigures(new Set());
    noteShown();
    return;
  }
  const bars = new Highlight();
  const lines = new Set<Element>();
  for (const [node, details] of found) {
    if (!node.isConnected) {
      found.delete(node);
      continue;
    }
    for (const detail of details) {
      if (revealed.has(detail.text)) continue;
      bars.add(detail.range);
      const parent = node.parentElement;
      if (parent instanceof SVGElement && parent.closest("text")) lines.add(parent);
    }
  }
  // Above Find's own highlights, whose current match would otherwise draw the words in its color.
  bars.priority = 2;
  highlights.set(PRIVATE_HIGHLIGHT, bars);
  markFigures(lines);
  noteShown();
}

/**
 * A figure's text draws its fill whatever a highlight's color says, so the bar alone leaves its words readable: a
 * figure's text element (a <text> or its <tspan>) holding a hidden detail draws no words while its bar covers the detail.
 */
function markFigures(lines: Set<Element>): void {
  for (const line of figures) if (!lines.has(line)) line.removeAttribute(FIGURE_MARK);
  for (const line of lines) if (!line.hasAttribute(FIGURE_MARK)) line.setAttribute(FIGURE_MARK, "");
  figures = lines;
}

function noteShown(): void {
  const now = hiding && (pagesShowing.size > 0 || shownDrawn());
  if (now === anyShown) return;
  anyShown = now;
  told();
}

/**
 * A change to the page is read in the observer's callback, before the next
 * frame is drawn, so no frame shows a detail that just arrived.
 */
function changed(records: MutationRecord[]): void {
  if (!hiding) return;
  let touched = false;
  for (const record of records) {
    if (record.type === "characterData") {
      if (record.target instanceof Text) readNode(record.target, false);
      touched = true;
    } else if (record.type === "attributes") {
      if (record.target instanceof Element) markFields(record.target);
    } else {
      for (const node of record.addedNodes) readTree(node);
      touched = touched || record.addedNodes.length > 0 || record.removedNodes.length > 0;
    }
  }
  if (touched) paint();
}

function kindOf(details: readonly Hidden[]): OnScreenKind | undefined {
  return details[0]?.kind;
}

/** The hidden detail under the point, if any: its words, not only their line. */
function hiddenAt(x: number, y: number): Hidden | null {
  if (!hiding || found.size === 0) return null;
  let node: Node | null = null;
  let offset = 0;
  const position = document.caretPositionFromPoint?.(x, y);
  if (position) {
    node = position.offsetNode;
    offset = position.offset;
  } else {
    const range = document.caretRangeFromPoint?.(x, y);
    if (range) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (!(node instanceof Text)) return null;
  for (const detail of found.get(node) ?? []) {
    if (revealed.has(detail.text) || offset < detail.start || offset > detail.end) continue;
    for (const box of detail.range.getClientRects())
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return detail;
  }
  return null;
}

function anchorOn(box: DOMRect): HTMLElement {
  if (!anchor?.isConnected) {
    anchor = document.createElement("div");
    anchor.setAttribute("data-inf-private-anchor", "");
    anchor.setAttribute("aria-hidden", "true");
    Object.assign(anchor.style, { position: "fixed", pointerEvents: "none", visibility: "hidden" });
    document.body.append(anchor);
  }
  Object.assign(anchor.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  return anchor;
}

function point(detail: Hidden | null): void {
  if (detail === pointing) return;
  if (anchor) labelLeave(anchor);
  pointing = detail;
  document.documentElement.toggleAttribute("data-inf-private-pointing", detail !== null);
  if (!detail) return;
  const box =
    [...detail.range.getClientRects()].find(
      (each) =>
        lastPointer.x >= each.left &&
        lastPointer.x <= each.right &&
        lastPointer.y >= each.top &&
        lastPointer.y <= each.bottom,
    ) ?? detail.range.getBoundingClientRect();
  labelEnter(anchorOn(box), PRIVATE_WORDS.point(detail.kind));
}

/** Shows `words` wherever they are drawn, until Esc or the switch hides them again. */
export function revealPrivate(words: readonly string[]): void {
  for (const each of words) revealed.add(each);
  point(null);
  paint();
  told();
}

/** Whether `words`, a detail's, are hidden on screen now. */
export function privateHidden(words: string): boolean {
  return hiding && !revealed.has(words);
}

export function subscribePrivate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function privateVersion(): number {
  return version;
}

/** How many times Esc hid every shown detail, for `FramePrivacy.hidden`. */
export function privateHiddenCount(): number {
  return hiddenCount;
}

/** A page says whether it draws a detail a press showed (`FRAME_PRIVATE_SCRIPT`). */
export function pageShowsPrivate(document: string, showing: boolean): void {
  if (showing) pagesShowing.add(document);
  else pagesShowing.delete(document);
  noteShown();
}

/** Whether a shown detail is drawn in the window or any page now, for `FramePrivacy.shown`. */
export function privateAnyShown(): boolean {
  return anyShown;
}

/** Hides every detail a press showed, in the window and, through `privateHiddenCount`, in every page. */
export function hideShownPrivate(): void {
  revealed.clear();
  pagesShowing.clear();
  hiddenCount += 1;
  paint();
  told();
}

function shownDrawn(): boolean {
  for (const [node, details] of found)
    if (node.isConnected) for (const detail of details) if (revealed.has(detail.text)) return true;
  return false;
}

/**
 * The control Enter acts on: the focused element, or the row a composite widget lights while it keeps the focus
 * (aria-activedescendant); none for the page itself or a part a person types in.
 */
function controlOf(element: Element | null): HTMLElement | null {
  if (
    !(element instanceof HTMLElement) ||
    element === document.body ||
    element === document.documentElement ||
    element.matches(SKIP)
  )
    return null;
  const lit = element.getAttribute("aria-activedescendant");
  return lit ? document.getElementById(lit) : element;
}

/** The hidden details inside `element`, in reading order. */
function hiddenIn(element: Element): Hidden[] {
  const inside: Hidden[] = [];
  for (const [node, details] of found)
    if (node.isConnected && element.contains(node))
      for (const detail of details) if (!revealed.has(detail.text)) inside.push(detail);
  return inside;
}

function onPointerMove(event: PointerEvent): void {
  if (event.pointerType !== "mouse") return;
  lastPointer = { x: event.clientX, y: event.clientY };
  if (pointerQueued || (!pointing && found.size === 0)) return;
  pointerQueued = true;
  requestAnimationFrame(() => {
    pointerQueued = false;
    point(hiddenAt(lastPointer.x, lastPointer.y));
  });
}

function onClick(event: MouseEvent): void {
  const detail = hiddenAt(event.clientX, event.clientY);
  if (!detail) return;
  // The press shows the words and does nothing else, as a fact's label takes its Esc.
  event.preventDefault();
  event.stopImmediatePropagation();
  revealPrivate([detail.text]);
}

function onKeyDown(event: KeyboardEvent): void {
  if (!hiding || event.isComposing) return;
  if (event.key === "Escape") {
    // Every Esc hides every shown detail, so a page whose word the window dropped (it did not hold focus) is still
    // hidden; Esc is taken only while a shown detail is still drawn, and otherwise goes on to close the topmost thing
    // (docs/keyboard.md).
    if (pagesShowing.size > 0 || shownDrawn()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    hideShownPrivate();
    return;
  }
  if (event.key !== "Enter" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
    return;
  const control = controlOf(document.activeElement);
  if (!control) return;
  const inside = hiddenIn(control);
  if (inside.length === 0) return;
  // Enter shows the words a control holds before it acts, as a click on them does.
  event.preventDefault();
  event.stopImmediatePropagation();
  labelLeave(control);
  revealPrivate(inside.map((detail) => detail.text));
}

function onFocusIn(event: FocusEvent): void {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    if (target.matches(FIELDS)) markField(target);
    return;
  }
  if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
  const control = controlOf(target);
  if (!control) return;
  const kind = kindOf(hiddenIn(control));
  if (kind) labelEnter(target, PRIVATE_WORDS.focus(kind));
}

function onFocusOut(event: FocusEvent): void {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    // The field loses the focus after this event, so it is read once it has.
    queueMicrotask(() => target.matches(FIELDS) && markField(target));
  }
}

function onInput(event: Event): void {
  const target = event.target;
  if (
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    target.matches(FIELDS)
  )
    markField(target);
}

/**
 * Turns the hiding on or off, as the look says (`privateDetailsShown`).
 * Turning it on again hides every detail a press showed.
 */
export function setPrivateHiding(on: boolean): void {
  if (on === hiding) return;
  hiding = on;
  revealed.clear();
  pagesShowing.clear();
  found.clear();
  if (on) readTree(document.documentElement);
  point(null);
  paint();
  markFields(document.documentElement);
  told();
}

/** Starts the window's pass: once, before the first render, hiding until the look says otherwise. */
export function startPrivateOnScreen(
  isHiding: () => boolean,
  follow: (listener: () => void) => void,
): void {
  if (started) return;
  started = true;
  hiding = isHiding();
  new MutationObserver(changed).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["value"],
  });
  if (hiding) readTree(document.documentElement);
  paint();
  document.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("click", onClick, true);
  window.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("input", onInput, true);
  follow(() => setPrivateHiding(isHiding()));
}
