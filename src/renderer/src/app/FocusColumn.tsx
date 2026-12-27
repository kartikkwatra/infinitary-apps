import { type Card, cardPresentation, isStoryNote, mergeEffectOf } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { TOP_BAR_HEIGHT } from "@shared/macWindowButtons";
import { type KeyboardEvent, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../design";
import { focusWithRing } from "../design/focus";
import { FocusGlyph } from "./FocusModeButton";
import { useFocusMode } from "./focusMode";
import { shownEntry } from "./stack";
import { STAGE_TOP } from "./stage/entryView";
import { useShellStore } from "./store";
import "./focusColumn.css";

/** The column's width, and the air between it and the card or a rail. */
const WIDTH = 248;
const GAP = 16;
/** The folded line's height, and its air from the bar's left part and the pill. */
const LINE_HEIGHT = 30;
const LINE_GAP = 12;

type Place =
  /** Beside the shown card, to its right. */
  | { kind: "column"; left: number; top: number; maxHeight: number }
  /** One line in the top bar, where the window has no room beside the card. */
  | { kind: "line"; left: number; width: number }
  /** No card on the stage: centred on the window, as the first mate and the cards are. */
  | { kind: "stage"; center: number };

/** Where the column goes, in the stage's own coordinates (`stage` is its parent). */
function measure(stage: HTMLElement): Place {
  const origin = stage.getBoundingClientRect();
  // The stage sits inset by the side panels' room, so its own middle is not the window's.
  const empty: Place = { kind: "stage", center: Math.round(window.innerWidth / 2 - origin.left) };
  const slot = stage.querySelector<HTMLElement>("[data-card-layer] [data-card-slot]");
  if (!slot) return empty;
  const card = slot.getBoundingClientRect();
  const docked = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--occupied-rail-right"),
  );
  let edge = window.innerWidth - (Number.isFinite(docked) ? docked : 0);
  // The conversation and the side-by-side list keep their room.
  for (const region of document.querySelectorAll<HTMLElement>(
    '[data-window-region="column"]:not(.fm-focus)',
  )) {
    const box = region.getBoundingClientRect();
    if (box.width > 0 && box.left >= card.right) edge = Math.min(edge, box.left);
  }
  const top = Math.max(card.top, TOP_BAR_HEIGHT + GAP);
  if (edge - card.right >= WIDTH + 2 * GAP) {
    return {
      kind: "column",
      left: Math.round(card.right + GAP - origin.left),
      top: Math.round(top - origin.top),
      maxHeight: Math.round(Math.max(160, window.innerHeight - top - 2 * GAP)),
    };
  }
  return lineRoom() ?? empty;
}

/**
 * The top bar's free room beside the project pill. Above the card there is
 * none to take: a tall or maximized card reaches the bar, and a line laid
 * there would cover its head.
 */
function lineRoom(): Place | null {
  const bar = document.querySelector<HTMLElement>("[data-topbar]");
  const start = bar?.querySelector("[data-topbar-start]")?.getBoundingClientRect();
  const pill = bar
    ?.querySelector("[data-project-focus], [data-focus-mode-alone]")
    ?.getBoundingClientRect();
  if (!bar || !start || !pill) return null;
  // Right to left, the bar's left part stands on the right.
  const mirrored = start.left > pill.left;
  const from = (mirrored ? pill.right : start.right) + LINE_GAP;
  const to = (mirrored ? start.left : pill.left) - LINE_GAP;
  return {
    kind: "line",
    left: Math.round(from - bar.getBoundingClientRect().left),
    width: Math.round(Math.max(0, to - from)),
  };
}

function samePlace(a: Place, b: Place): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Follows the shown card. A card moves with no resize of its own (the lift, a
 * fold, a thread opening), so style changes and finished transitions count too.
 */
function usePlace(element: HTMLElement | null): Place {
  const [place, setPlace] = useState<Place>({ kind: "stage", center: 0 });
  useLayoutEffect(() => {
    const stage = element?.parentElement;
    if (!stage) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const next = measure(stage);
      setPlace((held) => (samePlace(held, next) ? held : next));
    };
    const later = () => {
      frame ||= requestAnimationFrame(read);
    };
    const sizes = new ResizeObserver(later);
    sizes.observe(stage);
    const changes = new MutationObserver(() => {
      const slot = stage.querySelector("[data-card-layer] [data-card-slot]");
      if (slot) sizes.observe(slot);
      later();
    });
    const watched = { subtree: true, childList: true, attributeFilter: ["style", "class"] };
    changes.observe(stage, watched);
    changes.observe(document.documentElement, { attributes: true });
    // The folded line stands between the bar's left part and the pill.
    const bar = document.querySelector("[data-topbar]");
    if (bar) changes.observe(bar, watched);
    for (const part of bar?.querySelectorAll(
      "[data-topbar-start], [data-project-focus], [data-focus-mode-alone]",
    ) ?? [])
      sizes.observe(part);
    window.addEventListener("resize", later);
    document.addEventListener("transitionend", later, true);
    const slot = stage.querySelector("[data-card-layer] [data-card-slot]");
    if (slot) sizes.observe(slot);
    read();
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", later);
      document.removeEventListener("transitionend", later, true);
    };
  }, [element]);
  return place;
}

function kindWords(card: Card): string {
  if (isStoryNote(card)) return m.focusModeMerged();
  if (card.actions.some((action) => mergeEffectOf(action))) return m.noticeReadyToMerge();
  switch (cardPresentation(card)) {
    case "decision":
      return m.uiCardKindDecision();
    case "attention":
      return m.uiCardKindAttention();
    case "note":
      return m.uiCardKindNote();
  }
}

/** One Tab stop; Up and Down move between the rows (docs/keyboard.md). */
function moveRow(event: KeyboardEvent<HTMLUListElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
  const at = rows.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  event.stopPropagation();
  const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  rows[at]?.setAttribute("tabindex", "-1");
  next.setAttribute("tabindex", "0");
  focusWithRing(next);
}

function Rows({
  cards,
  label,
  current,
  onPick,
}: {
  cards: Card[];
  label: string;
  current: string | undefined;
  onPick: (cardId: string) => void;
}) {
  const stop = cards.some((card) => card.id === current) ? current : cards[0]?.id;
  return (
    <ul aria-label={label} className="fm-focus-rows" onKeyDown={moveRow}>
      {cards.map((card) => (
        <li key={card.id}>
          <button
            type="button"
            className="fm-focus-row"
            tabIndex={card.id === stop ? 0 : -1}
            aria-current={card.id === current || undefined}
            data-focus-row={card.id}
            onClick={() => onPick(card.id)}
          >
            <span className="fm-focus-kind">{kindWords(card)}</span>
            <span className="fm-focus-title">{card.title}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * How far the folded line has given way to its room: the newest title shrinks
 * first (CSS), then its kind goes, then one short control stands for the line,
 * then nothing does.
 */
const SHORT = 2;
const GONE = 3;

/** Steps down until what the line holds fits it; a change of room or words starts over. */
function useLineFit(line: HTMLElement | null, key: string): number {
  const [fit, setFit] = useState({ key: "", level: 0 });
  const level = fit.key === key ? fit.level : 0;
  useLayoutEffect(() => {
    if (!line?.isConnected || level >= GONE) return;
    // Its children, not its scroll width, which what hangs under it widens.
    const parts = [...line.children].filter(
      (part): part is HTMLElement =>
        part instanceof HTMLElement && !part.matches("[data-focus-panel], [role=alert]"),
    );
    const gap = Number.parseFloat(getComputedStyle(line).columnGap) || 0;
    const need = parts.reduce((sum, part) => sum + part.offsetWidth + gap, -gap);
    if (need > line.clientWidth) setFit({ key, level: level + 1 });
  });
  return level;
}

/** The held cards offered back once the shown ones are finished, or focus is off. */
function Offer({ cards, why }: { cards: Card[]; why: "finished" | "off" }) {
  const focusCard = useShellStore((s) => s.focusCard);
  const dismiss = useShellStore((s) => s.dismissFocusOffer);
  const pressNote = useShellStore((s) => s.pressNote);
  const merged = cards.filter((card) => isStoryNote(card));
  const rest = cards.filter((card) => !isStoryNote(card));
  const show = (cardId: string) => {
    focusCard(cardId);
    dismiss();
  };
  const first = rest[0] ?? merged[0];
  return (
    <section className="fm-focus-panel" aria-label={m.focusModeOfferTitle()} data-focus-offer={why}>
      <h2 className="fm-focus-head">{m.focusModeOfferTitle()}</h2>
      {rest.length > 0 && (
        <Rows cards={rest} label={m.focusModeOfferTitle()} current={undefined} onPick={show} />
      )}
      {merged.length > 0 && (
        <div className="fm-focus-merged">
          <span>{m.focusModeMergedCount({ count: merged.length })}</span>
          <Button size="sm" variant="ghost" onClick={() => show((merged[0] as Card).id)}>
            {m.focusModeOpen()}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-focus-clear-merged=""
            onClick={() => {
              for (const card of merged) void pressNote(card.id);
            }}
          >
            {m.focusModeClearMerged()}
          </Button>
        </div>
      )}
      <div className="fm-focus-actions">
        {why === "finished" ? (
          <>
            <Button
              size="sm"
              variant="primary"
              data-column-start=""
              onClick={() => first && show(first.id)}
            >
              {m.focusModeShowFirst()}
            </Button>
            <Button size="sm" variant="secondary" onClick={dismiss}>
              {m.focusModeKeep()}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" data-column-start="" onClick={dismiss}>
            {m.focusModeClose()}
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * Focus mode's column (docs/project-focus.md, "Focus mode"): what waits,
 * beside the card being read, with nothing added under it.
 */
export function FocusColumn() {
  const { on, error } = useFocusMode();
  const cards = useShellStore((s) => s.cards);
  const heldIds = useShellStore((s) => s.focusHeldCardIds);
  const askedIds = useShellStore((s) => s.focusAskedCardIds);
  const offer = useShellStore((s) => s.focusOffer);
  const shownId = useShellStore((s) => shownEntry(s)?.id);
  const focusCard = useShellStore((s) => s.focusCard);
  const heldBack = useShellStore((s) => s.heldBackCardIds);
  const setLineHidden = useShellStore((s) => s.setFocusLineHidden);
  const [list, setList] = useState<"held" | "asked" | "all" | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  // A mark left in the stage: the folded line is drawn in the top bar, outside it.
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const place = usePlace(anchor);

  const byId = new Map(cards.map((card) => [card.id, card]));
  const named = (ids: readonly string[]) =>
    ids.map((id) => byId.get(id)).filter((card): card is Card => card !== undefined);
  const held = named(heldIds);
  // The card being read needs no row beside itself.
  const asked = named(askedIds).filter(
    (card) => card.id !== shownId && !heldBack.includes(card.id),
  );
  const offered = offer ? named(offer.ids) : [];
  const line = place.kind === "line";
  const offering = offer !== null && offered.length > 0 && !line;
  const newest = line ? asked.at(-1) : undefined;
  const fit = useLineFit(
    on && line ? root : null,
    line ? `${place.width} ${held.length} ${askedIds.join()} ${newest?.title}` : "",
  );
  const short = on && line && fit === SHORT;
  const gone = on && line && fit >= GONE;
  useLayoutEffect(() => {
    setLineHidden(gone);
    return () => setLineHidden(false);
  }, [gone, setLineHidden]);
  // Folded, the line shows the newest that asks; the rest open from "more".
  const latest = short || gone ? undefined : newest;
  const more = latest ? asked.length - 1 : 0;
  const open =
    list === "held" && !short && held.length > 0
      ? "held"
      : list === "asked" && more > 0
        ? "asked"
        : list === "all" && short && held.length + asked.length > 0
          ? "all"
          : null;
  const bar = line ? document.querySelector<HTMLElement>("[data-topbar]") : null;
  const drawn = (on && !gone) || error !== null || offering;
  const pick = (cardId: string) => {
    focusCard(cardId);
    setList(null);
  };

  const column = (
    <section
      ref={setRoot}
      className="fm-focus"
      aria-label={on ? m.focusModeOn() : offering ? m.focusModeOfferTitle() : undefined}
      data-focus-column={place.kind}
      data-focus-fit={line ? fit : undefined}
      data-window-region={(on && !gone) || offering ? "column" : undefined}
      tabIndex={-1}
      // Esc shuts the open list before the card under it hears the key.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setList(null);
        const opener = open === "asked" ? "[data-focus-more]" : "[data-focus-count]";
        root?.querySelector<HTMLButtonElement>(opener)?.focus();
      }}
      style={
        place.kind === "column"
          ? { left: place.left, top: place.top, width: WIDTH, maxHeight: place.maxHeight }
          : place.kind === "line"
            ? ({
                left: place.left /* physical: measured between two parts of the bar */,
                top: (TOP_BAR_HEIGHT - LINE_HEIGHT) / 2,
                width: place.width,
                height: LINE_HEIGHT,
                WebkitAppRegion: "no-drag",
              } as React.CSSProperties)
            : {
                left: place.center /* physical: centred with translateX(-50%) */,
                top: offered.length > 0 ? STAGE_TOP : 64,
                transform: offered.length > 0 ? "translate(-50%, -50%)" : "translateX(-50%)",
                width: 360,
              }
      }
    >
      {on && !short && !gone && (
        <button
          type="button"
          className="fm-focus-count"
          aria-expanded={held.length > 0 ? open === "held" : undefined}
          aria-disabled={held.length === 0 || undefined}
          data-focus-count={held.length}
          data-column-start=""
          onClick={() => held.length > 0 && setList(open === "held" ? null : "held")}
        >
          <span className="fm-focus-on">{m.focusModeOn()}</span>
          <span>{m.focusModeHeld({ count: held.length })}</span>
        </button>
      )}
      {short && (
        <button
          type="button"
          className="fm-focus-count"
          aria-label={m.focusModeOn()}
          aria-description={[
            m.focusModeHeld({ count: held.length }),
            ...(asked.length > 0 ? [m.focusModeMoreAsked({ count: asked.length })] : []),
          ].join(", ")}
          aria-expanded={held.length + asked.length > 0 ? open === "all" : undefined}
          data-focus-count={held.length}
          data-focus-short=""
          data-column-start=""
          onClick={() => setList(open === "all" ? null : "all")}
        >
          <FocusGlyph on />
          <span>{held.length + asked.length}</span>
        </button>
      )}
      {error !== null && (
        <p role="alert" className="fm-focus-error">
          {error}
        </p>
      )}
      {on && open && (
        <div className="fm-focus-panel" data-focus-panel="">
          {open !== "held" && asked.length > 0 && (
            <Rows cards={asked} label={m.focusModeAskedList()} current={shownId} onPick={pick} />
          )}
          {open !== "asked" && held.length > 0 && (
            <Rows cards={held} label={m.focusModeHeldList()} current={shownId} onPick={pick} />
          )}
        </div>
      )}
      {on && !line && asked.length > 0 && (
        <Rows cards={asked} label={m.focusModeAskedList()} current={undefined} onPick={focusCard} />
      )}
      {on && latest && (
        <button
          type="button"
          className="fm-focus-row fm-focus-latest"
          data-focus-row={latest.id}
          onClick={() => focusCard(latest.id)}
        >
          <span className="fm-focus-kind">{kindWords(latest)}</span>
          <span className="fm-focus-title">{latest.title}</span>
        </button>
      )}
      {on && more > 0 && (
        <button
          type="button"
          className="fm-focus-count fm-focus-more"
          aria-expanded={open === "asked"}
          data-focus-more={more}
          onClick={() => setList(open === "asked" ? null : "asked")}
        >
          {m.focusModeMoreAsked({ count: more })}
        </button>
      )}
      {offering && <Offer cards={offered} why={offer.why} />}
    </section>
  );

  return (
    <>
      <span ref={setAnchor} hidden />
      {drawn && (bar ? createPortal(column, bar) : column)}
    </>
  );
}
