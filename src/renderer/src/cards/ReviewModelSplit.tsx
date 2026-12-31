import type { CardAction } from "@shared/cards";
import * as m from "@shared/i18n/messages.generated";
import type { Slot } from "@shared/modelSlots";
import type { ReviewModels } from "@shared/reviewModels";
import type React from "react";
import { useCallback, useRef, useState } from "react";
import type { StoredReviewModelPick } from "../app/reviewModelPicks";
import { useShellStore } from "../app/store";
import type { CascadeItem } from "../design/core/MenuCascade";
import { slotWords } from "../design/quota/SlotBadge";
import { MenuSplit, type SplitHalf } from "./MenuSplit";
import { modelMenuItems } from "./RecordModelMenu";

/** Where the model's or level's name sits in the button's words, whatever the language's order. */
const NAME_MARK = "\u0000";

/** What the model that did the work the review reads is tagged with. */
const TAG_WORDS = {
  planned: m.cardReviewModelPlanned,
  built: m.cardReviewModelBuilt,
  reviewed: m.cardReviewModelReviewed,
} as const;

/** The words of a picked button: "Critique with GPT-6.2 Sol", the name lit. */
function pickedWords(label: string, pick: StoredReviewModelPick): React.ReactNode {
  const name = "level" in pick.pick ? slotWords(pick.pick.level) : (pick.name ?? pick.pick.model);
  const text =
    "level" in pick.pick
      ? m.cardReviewModelAt({ button: label, level: NAME_MARK })
      : m.cardReviewModelWith({ button: label, model: NAME_MARK });
  const [before = "", after = ""] = text.split(NAME_MARK);
  return (
    <span data-review-model-words="">
      {before}
      <span data-review-model-name="" style={{ color: "var(--accent)" }}>
        {name}
      </span>
      {after}
    </span>
  );
}

/** The name a pick reads by in the chevron's label. */
function pickName(pick: StoredReviewModelPick): string {
  return "level" in pick.pick ? slotWords(pick.pick.level) : (pick.name ?? pick.pick.model);
}

/** What the menu read: the host's answer, or a read that failed with its raw error. */
type MenuRead = ReviewModels | { ok: false; error: string };

/** Why a card's button lists no models now, in the catalog's words. */
const UNREAD_WORDS: Record<Extract<ReviewModels, { ok: false }>["reason"], () => string> = {
  "no-menu": () => m.cardReviewModelNoMenu(),
  "no-routing": () => m.cardReviewModelNoRouting(),
};

/**
 * The menu's items: Auto first, checked while nothing is picked, then the
 * record menu's levels (`modelMenuItems`), the planner's or builder's model
 * tagged in place of its provider and a level's Auto naming a standing
 * direction's pick.
 */
export function reviewModelItems(
  read: MenuRead | null,
  actionId: string,
  pick: StoredReviewModelPick | undefined,
  choose: (next: StoredReviewModelPick | null) => void,
): CascadeItem[] {
  const auto: CascadeItem = {
    id: "auto",
    label: m.recordModelMenuAuto(),
    detail: m.cardReviewModelAutoDetail(),
    chosen: pick === undefined,
    ...(pick === undefined ? {} : { onSelect: () => choose(null) }),
  };
  if (read === null)
    return [
      auto,
      { separator: true },
      { id: "reading", label: m.recordModelMenuReading(), disabled: true },
    ];
  if (!read.ok)
    return [
      auto,
      { separator: true },
      {
        id: "unread",
        label: m.recordModelMenuUnread(),
        detail: "reason" in read ? UNREAD_WORDS[read.reason]() : read.error,
        disabled: true,
      },
    ];
  const level: Slot | undefined = pick
    ? "level" in pick.pick
      ? pick.pick.level
      : pick.level
    : undefined;
  return [
    auto,
    { separator: true },
    ...modelMenuItems(
      read.levels,
      { level, model: pick && "model" in pick.pick ? pick.pick.model : undefined },
      (to, at) =>
        choose(
          "model" in to
            ? { actionId, pick: to, ...(at.name ? { name: at.name } : {}), level: at.level }
            : { actionId, pick: to },
        ),
      {
        tag: (model) => model.tag && { kind: model.tag, words: TAG_WORDS[model.tag]() },
        autoDetail: (each) =>
          each.direction
            ? m.cardReviewModelAutoDirection({ model: each.name })
            : m.recordModelMenuAutoPick({ model: each.name }),
        autoNone: m.cardReviewModelNone(),
      },
    ),
  ];
}

/**
 * A review button with its model menu (`MenuSplit`; docs/delivery-rigor.md,
 * "Choosing the model that reviews"): Critique on a ready plan card, Advise on a
 * Review finding card or Review carefully on a merge card. A pick only sets the model the press will use.
 */
export function ReviewModelSplit({
  cardId,
  action,
  label,
  variant,
  busy,
  children,
}: {
  cardId: string;
  action: CardAction;
  /** The button's own words, which the menu's labels name. */
  label: string;
  variant: NonNullable<CardAction["variant"]>;
  /** The card's press is in flight: the chevron waits with the button. */
  busy: boolean;
  children: SplitHalf;
}) {
  const stored = useShellStore((s) => s.reviewModelPicks[cardId]);
  const pick = stored?.actionId === action.id ? stored : undefined;
  const setPick = useShellStore((s) => s.setReviewModelPick);
  const [read, setRead] = useState<MenuRead | null>(null);
  const asked = useRef(0);

  const ask = useCallback(() => {
    setRead(null);
    const at = ++asked.current;
    const reviewModels = window.infinitary.cards.reviewModels;
    if (!reviewModels) return;
    reviewModels(cardId, action.id)
      .then((answer) => {
        if (asked.current === at) setRead(answer);
      })
      .catch((caught: unknown) => {
        if (asked.current === at)
          setRead({ ok: false, error: caught instanceof Error ? caught.message : String(caught) });
      });
  }, [cardId, action.id]);

  const choose = (next: StoredReviewModelPick | null) => setPick(cardId, next);

  return (
    <MenuSplit
      mark="review-model"
      variant={variant}
      busy={busy}
      words={pick ? pickedWords(label, pick) : label}
      chevronLabel={
        pick
          ? m.cardReviewModelChevronPicked({ button: label, model: pickName(pick) })
          : m.cardReviewModelChevron({ button: label })
      }
      menuLabel={m.cardReviewModelHead({ button: label })}
      items={reviewModelItems(read, action.id, pick, choose)}
      picked={pick !== undefined}
      onClear={() => choose(null)}
      onOpen={ask}
    >
      {children}
    </MenuSplit>
  );
}
