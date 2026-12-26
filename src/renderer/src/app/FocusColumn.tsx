import { type Card, cardPresentation, isStoryNote, mergeEffectOf } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import { TOP_BAR_HEIGHT } from "@shared/macWindowButtons";
import { type KeyboardEvent, useLayoutEffect, useState } from "react";
import { Button } from "../design";
import { focusWithRing } from "../design/focus";
import { useFocusMode } from "./focusMode";
import { shownEntry } from "./stack";
import { STAGE_TOP } from "./stage/entryView";
import { useShellStore } from "./store";
import "./focusColumn.css";

/** The column's width, and the air between it and the card or a rail. */
const WIDTH = 248;
const GAP = 16;
/** The folded line's height and air: it clears the pile's edges above the card. */
const LINE_LIFT = 52;

type Place =
  /** Beside the shown card, to its right. */
  | { kind: "column"; left: number; top: number; maxHeight: number }
  /** One line above the card, where the window has no room beside it. */
  | { kind: "line"; top: number }
  /** No card on the stage. */
  | { kind: "stage" };

/** Where the column goes, in the stage's own coordinates (`stage` is its parent). */
function measure(stage: HTMLElement): Place {
  const slot = stage.querySelector<HTMLElement>("[data-card-layer] [data-card-slot]");
  if (!slot) return { kind: "stage" };
  const card = slot.getBoundingClientRect();
  const origin = stage.getBoundingClientRect();
  const docked = Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue("--occupied-rail-right"),
  );
  let edge = window.innerWidth - (Number.isFinite(docked) ? docked : 0);
  // The conversation and the side-by-side list keep their room.
  for (const region of document.querySelectorAll<HTMLElement>('[data-window-region="column"]')) {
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
  return {
    kind: "line",
    top: Math.round(Math.max(TOP_BAR_HEIGHT, card.top - LINE_LIFT) - origin.top),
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
  const [place, setPlace] = useState<Place>({ kind: "stage" });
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
            <Button size="sm" variant="primary" onClick={() => first && show(first.id)}>
              {m.focusModeShowFirst()}
            </Button>
            <Button size="sm" variant="secondary" onClick={dismiss}>
              {m.focusModeKeep()}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" onClick={dismiss}>
            {m.focusModeClose()}
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * Focus mode on the stage (docs/project-focus.md, "Focus mode"): what waits,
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
  const [listOpen, setListOpen] = useState(false);
  const active = on || offer !== null || error !== null;
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const place = usePlace(root);
  if (!active) return null;

  const byId = new Map(cards.map((card) => [card.id, card]));
  const named = (ids: readonly string[]) =>
    ids.map((id) => byId.get(id)).filter((card): card is Card => card !== undefined);
  const held = named(heldIds);
  // The card being read needs no row beside itself.
  const asked = named(askedIds).filter((card) => card.id !== shownId);
  const offered = offer ? named(offer.ids) : [];
  const line = place.kind === "line";
  const open = listOpen && held.length > 0;

  return (
    <section
      ref={setRoot}
      className="fm-focus"
      aria-label={m.focusModeOn()}
      data-focus-column={place.kind}
      // Esc shuts the open list before the card under it hears the key.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setListOpen(false);
        root?.querySelector<HTMLButtonElement>("[data-focus-count]")?.focus();
      }}
      style={
        place.kind === "column"
          ? { left: place.left, top: place.top, width: WIDTH, maxHeight: place.maxHeight }
          : {
              left: "50%" /* physical: centred with translateX(-50%) */,
              top: place.kind === "line" ? place.top : offered.length > 0 ? STAGE_TOP : 64,
              transform:
                place.kind === "stage" && offered.length > 0
                  ? "translate(-50%, -50%)"
                  : "translateX(-50%)",
              width: place.kind === "stage" ? 360 : "max-content",
            }
      }
    >
      {on && (
        <button
          type="button"
          className="fm-focus-count"
          aria-expanded={held.length > 0 ? open : undefined}
          aria-disabled={held.length === 0 || undefined}
          data-focus-count={held.length}
          onClick={() => held.length > 0 && setListOpen(!open)}
        >
          <span className="fm-focus-on">{m.focusModeOn()}</span>
          <span>{m.focusModeHeld({ count: held.length })}</span>
        </button>
      )}
      {error !== null && (
        <p role="alert" className="fm-focus-error">
          {error}
        </p>
      )}
      {on && open && (
        <div className="fm-focus-panel">
          <Rows
            cards={held}
            label={m.focusModeHeldList()}
            current={shownId}
            onPick={(cardId) => {
              focusCard(cardId);
              setListOpen(false);
            }}
          />
        </div>
      )}
      {on && !line && asked.length > 0 && (
        <Rows cards={asked} label={m.focusModeAskedList()} current={undefined} onPick={focusCard} />
      )}
      {on && line && asked.length > 0 && (
        // Folded, the line keeps one press to the newest that asks.
        <button
          type="button"
          className="fm-focus-row fm-focus-latest"
          data-focus-row={(asked.at(-1) as Card).id}
          onClick={() => focusCard((asked.at(-1) as Card).id)}
        >
          <span className="fm-focus-kind">{kindWords(asked.at(-1) as Card)}</span>
          <span className="fm-focus-title">{(asked.at(-1) as Card).title}</span>
        </button>
      )}
      {offer && offered.length > 0 && !line && <Offer cards={offered} why={offer.why} />}
    </section>
  );
}
