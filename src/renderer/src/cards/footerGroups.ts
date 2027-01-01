import type { CardAction } from "@shared/cards";
import { type CSSProperties, createElement, type ReactNode } from "react";

/**
 * A footer group's own row (design skill ResponseCard footer rule): its
 * buttons stay on one row while the group fits beside the card's edges, and
 * a group wider than that, such as an approval card's five choices at the
 * usual width (INF-14504), wraps its buttons onto more right-aligned rows
 * rather than squeezing their labels onto two lines.
 */
export const FOOTER_GROUP_ROW: CSSProperties = {
  display: "flex",
  gap: "var(--space-2)",
  flexWrap: "wrap",
  justifyContent: "flex-end",
  minWidth: 0,
  maxWidth: "100%",
};

/**
 * The last group's buttons with its closing ones bound together: wherever the
 * row wraps, the default never sits alone on a line, so it shares the last
 * one, at its trailing edge, with Chat, or with the choice before it where no
 * Chat is drawn, as on a past card (design skill ResponseCard footer rule).
 * Where the two are wider than the row, an ordinary default breaks its label
 * between words and keeps its place. `parts` is for a default with a menu
 * (`MenuSplit`), whose pill never shrinks: there Chat takes the line below
 * rather than leave the card.
 */
export function withFooterEnd(
  buttons: readonly ReactNode[],
  chat?: ReactNode,
  parts = false,
): ReactNode[] {
  const kept = chat ? 1 : 2;
  const end = chat ? [...buttons.slice(-kept), chat] : buttons.slice(-kept);
  if (end.length < 2) return end;
  return [
    ...buttons.slice(0, buttons.length - kept),
    createElement(
      "span",
      {
        key: "footer-end",
        "data-card-footer-end": "",
        style: parts
          ? FOOTER_GROUP_ROW
          : { display: "flex", gap: "var(--space-2)", maxWidth: "100%" },
      },
      ...end,
    ),
  ];
}

/**
 * A card footer's two groups, in order: the quiet actions (ghost: explain
 * more) and the choices ending in the default. An empty group is dropped.
 * The default is drawn last whatever order the card lists it in, so a card
 * the app builds itself reads like an agent's (design skill ResponseCard).
 */
export function footerGroups<A extends Pick<CardAction, "variant" | "default">>(
  actions: readonly A[],
) {
  const quiet = actions.filter((action) => action.variant === "ghost");
  const choices = actions.filter((action) => action.variant !== "ghost");
  return [
    { key: "quiet", actions: quiet },
    {
      key: "choices",
      actions: [
        ...choices.filter((action) => !action.default),
        ...choices.filter((action) => action.default),
      ],
    },
  ].filter((group) => group.actions.length > 0);
}

/**
 * The button a footer draws for an action: its own variant, else primary
 * for the default and secondary for the rest, so a card the app builds
 * itself draws its default like an agent's (design skill ResponseCard,
 * FinishSetup, AddAMac's update card).
 */
export function footerVariant(
  action: Pick<CardAction, "variant" | "default">,
): NonNullable<CardAction["variant"]> {
  return action.variant ?? (action.default ? "primary" : "secondary");
}

/**
 * A footer's actions in the order its choice keys press them
 * (docs/keyboard.md): the default first, at ⌘1 wherever it is drawn, then
 * the rest from the right edge leftward, so the recommended step is always
 * the same key. A footer with no default starts at its rightmost button.
 */
export function choiceOrder<A extends Pick<CardAction, "variant" | "default">>(
  actions: readonly A[],
): A[] {
  const leftward = footerGroups(actions)
    .flatMap((group) => group.actions)
    .reverse();
  const recommended = leftward.find((action) => action.default);
  return recommended
    ? [recommended, ...leftward.filter((action) => action !== recommended)]
    : leftward;
}
