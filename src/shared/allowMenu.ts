import { z } from "zod";
import type { CardAction } from "./cards.ts";
import { type Said, said, saidSchema, wordSaid, wordSentence } from "./i18n/said.ts";
import { taskShortTitle } from "./taskTitle.ts";

/**
 * The menu on a host card's Allow button (primitives/cards-and-consent.md,
 * "One Allow button with a menu"): two or more yeses to one ask that differ
 * only in reach draw as one button and a menu of them. Each stays its own
 * card action, with its own id, effect and checks; `CardAction.yes` is what
 * joins them in a drawing.
 */

/** The contract change that shares a menu's pick between windows (`contract-changes/allow-menu.md`). */
export const ALLOW_MENU = "allow-menu";

/**
 * Marks a run of a card's body that says how far a yes reaches, beside the
 * lines of an `inf-asks-buttons` list. A window that draws the menu hides
 * both, since its rows and its line above the footer say the same; an older
 * window and the phone apps, which draw the separate buttons, still show them.
 */
export const ALLOW_LINE = "data-inf-allow-line";

/**
 * With its whole list of yeses hidden, a card for one secret has nothing left
 * to hold the space between Everything that was checked and the fine print,
 * so the fine print takes the list's top margin. A card that lists several
 * asks has a paragraph above its fine print, which spaces it already.
 */
export const ALLOW_LIST_SPACE =
  ".secret-request details + dl.inf-asks-buttons[aria-label] + p { margin-top:var(--space-4); }";

/** The rule a window that draws the menu adds to the body. */
export const ALLOW_LINES_HIDDEN = `dl.inf-asks-buttons[class], [${ALLOW_LINE}] { display:none !important; } ${ALLOW_LIST_SPACE}`;

/** Every kind of yes, narrowest first, which is the menu's order. */
export const ALLOW_KINDS = [
  "once",
  "short",
  "more",
  "task",
  "no-limit",
  "project",
  "place",
  "always",
  "standing",
] as const;
export type AllowKind = (typeof ALLOW_KINDS)[number];
export const allowKindSchema = z.enum(ALLOW_KINDS);

/** The yeses that last until the person ends them, which the menu sets apart. */
const LASTING: ReadonlySet<AllowKind> = new Set(["project", "place", "always", "standing"]);
export function lastsUntilEnded(kind: AllowKind): boolean {
  return LASTING.has(kind);
}

/** A yes the card would offer but for a setting, a policy or the computer it is read on: a dim row. */
const withheldYesSchema = z.object({ kind: allowKindSchema, row: saidSchema, why: saidSchema });
export type WithheldYes = z.infer<typeof withheldYesSchema>;

/**
 * What a yes is and how a menu words it. Only the host sets it: an agent's
 * card that does is refused (core/pi/cardTool.ts).
 */
export const allowYesSchema = z.object({
  kind: allowKindSchema,
  /** The menu row, its line of detail and the button's words while it is picked. */
  row: saidSchema,
  detail: saidSchema,
  button: saidSchema,
  /** The sentences above the footer while it is picked: what the yes covers and when it ends. */
  reach: z.array(saidSchema).min(1).max(4),
  /** The secrets the card's title names, which the phone apps would otherwise repeat above their buttons. */
  named: z.array(z.string()).optional(),
  /** Set on the card's default yes alone. */
  without: z.array(withheldYesSchema).optional(),
});
export type AllowYes = z.infer<typeof allowYesSchema>;

type Yes = CardAction & { yes: AllowYes };

export type AllowMenu = {
  /** The yeses the card offers, narrowest first. */
  offered: Yes[];
  without: WithheldYes[];
  /** The yes the button starts on. */
  usual: Yes;
  /** The yes the button names and its press gives. */
  drawn: Yes;
};

/**
 * The one reading of a card's yeses behind the button's words, the reach line
 * and the press, so they cannot disagree. Undefined where the card's own
 * buttons stand: fewer than two rows, or two yeses of one kind, which a menu
 * could not tell apart. A pick the card does not offer reads as the usual yes.
 */
export function allowMenu(
  actions: readonly CardAction[],
  picked?: AllowKind | null,
): AllowMenu | undefined {
  const offered = actions
    .filter((action): action is Yes => action.yes !== undefined)
    .sort((a, b) => ALLOW_KINDS.indexOf(a.yes.kind) - ALLOW_KINDS.indexOf(b.yes.kind));
  const [narrowest] = offered;
  if (!narrowest) return undefined;
  const kinds = new Set(offered.map(({ yes }) => yes.kind));
  if (kinds.size !== offered.length) return undefined;
  const without = offered
    .flatMap(({ yes }) => yes.without ?? [])
    .filter(({ kind }, at, all) => !kinds.has(kind) && all.findIndex((o) => o.kind === kind) === at)
    .sort((a, b) => ALLOW_KINDS.indexOf(a.kind) - ALLOW_KINDS.indexOf(b.kind));
  if (offered.length + without.length < 2) return undefined;
  const usual = offered.find((action) => action.default) ?? narrowest;
  return {
    offered,
    without,
    usual,
    drawn: offered.find(({ yes }) => yes.kind === picked) ?? usual,
  };
}

/** The words on the button for a yes, its action's own label where this catalog cannot word it. */
export function allowButtonWords(action: Yes): string {
  return wordSaid(action.yes.button) ?? action.label;
}

export function allowReachWords(yes: AllowYes): string | undefined {
  const [first, ...rest] = yes.reach;
  return first && wordSentence([first, ...rest]);
}

/**
 * Why a card asks, decided by the same check that decided to ask, never by a
 * second reading of the record. `first` counts the other tasks in the project
 * the person allowed the same today.
 */
export type AllowWhy =
  | { reason: "first"; others: number }
  | { reason: "once" }
  | { reason: "other-secret" }
  | { reason: "other-place" }
  | { reason: "other-request"; of?: "project" }
  | { reason: "other-computer" }
  | { reason: "replaced"; of?: "project" }
  | { reason: "asks-each" }
  | { reason: "ask-first" }
  | { reason: "only-answers" }
  | { reason: "reviewed" }
  | {
      reason: "ended";
      how?: "rule" | "changed" | "settings" | "project" | "project-settings" | "project-policy";
    };

export function allowWhySaid(why: AllowWhy): Said {
  switch (why.reason) {
    case "first":
      return why.others > 0
        ? said("allowWhyFirstOthers", { count: why.others })
        : said("allowWhyFirst");
    case "once":
      return said("allowWhyOnce");
    case "other-secret":
      return said("allowWhyOtherSecret");
    case "other-place":
      return said("allowWhyOtherPlace");
    case "other-request":
      return said(why.of === "project" ? "allowWhyOtherRequestProject" : "allowWhyOtherRequest");
    case "other-computer":
      return said("allowWhyOtherComputer");
    case "replaced":
      return said(why.of === "project" ? "allowWhyReplacedProject" : "allowWhyReplaced");
    case "asks-each":
      return said("allowWhyAsksEach");
    case "ask-first":
      return said("allowWhyAskFirst");
    case "only-answers":
      return said("allowWhyOnlyAnswers");
    case "reviewed":
      return said("allowWhyReviewed");
    case "ended":
      if (why.how === "rule") return said("allowWhyEndedRule");
      if (why.how === "changed") return said("allowWhyEndedChanged");
      if (why.how === "settings") return said("allowWhyEndedSettings");
      if (why.how === "project") return said("allowWhyEndedProject");
      if (why.how === "project-settings") return said("allowWhyEndedProjectSettings");
      if (why.how === "project-policy") return said("allowWhyEndedProjectPolicy");
      return said("allowWhyEnded");
  }
}

/** The task a card asks for, as its title and first row name it. */
export type AskingTask = { title: string; short: string; key?: string };

export function askingTaskOf(task: {
  title: string;
  shortTitle?: string | null;
  key?: string | null;
}): AskingTask {
  return {
    title: task.title,
    short: taskShortTitle(task),
    ...(task.key ? { key: task.key } : {}),
  };
}

/** The start of the person's own day, from which a reason counts today's yeses. */
export function dayStart(now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}
