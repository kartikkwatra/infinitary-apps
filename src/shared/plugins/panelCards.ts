import { z } from "zod";
import { type KeyChord, PANEL_COMMAND_ID_MAX, panelCommandId } from "../keyboard";
import type {
  PanelCardDeclaration,
  PanelCardHeight,
  PanelCardWidth,
  PanelCommandDeclaration,
  PanelHeaderButton,
  PanelHeaderIcon,
} from "../personal/contracts";
import {
  panelCardDataSchema,
  panelCardHeightSchema,
  panelCardTitleSchema,
  panelCardWidthSchema,
  panelNameSchema,
} from "./panelCardEmit.ts";

/**
 * The cards a panel puts up on the main card stack, and the header buttons
 * and commands that put them up (FI3-1014 piece 1, built by FI3-1015;
 * docs/ui-plugins.md "A panel's cards"). One shape for every panel,
 * whoever made it: a folder's `manifest.json` names the cards its header
 * buttons and commands put up (`cards`), the buttons (`header`) and the
 * commands (`commands`); its `cards/<view>.tsx` files are the card views;
 * and its code puts up any number of cards with `cards.emit`. Data only
 * here: the schemas both the core and the window read, the bounds, and the
 * one check that every name a manifest uses is one it declares.
 */

/** The width a card takes when its panel names none: the stack's own default. */
export const DEFAULT_PANEL_CARD_WIDTH: PanelCardWidth = "wide";

export const DEFAULT_PANEL_CARD_HEIGHT: PanelCardHeight = "content";

/**
 * The icons a header button may wear: the app draws them, so a panel names
 * one and never brings its own (the design skill's `Panel.prompt.md`).
 */
export const PANEL_HEADER_ICONS = [
  "open",
  "search",
  "add",
  "list",
  "note",
  "filter",
  "clock",
  "chart",
] as const;
export const panelHeaderIconSchema: z.ZodType<PanelHeaderIcon> = z.enum(PANEL_HEADER_ICONS);

/** How many header buttons a panel may have: the header is a rail wide. */
export const PANEL_HEADER_MAX = 3;
export const PANEL_COMMANDS_MAX = 16;
/** How many named cards and how many card views one panel may declare. */
export const PANEL_CARD_VIEWS_MAX = 16;
/**
 * How many of one panel's cards may be open on the stack at once: a guard,
 * so a panel cannot bury the captain's own cards (the plan's assumption).
 */
export const PANEL_OPEN_CARDS_MAX = 50;
/** One card the manifest names, for a header button or a command to put up. */
export const panelCardDeclarationSchema: z.ZodType<PanelCardDeclaration> = z.strictObject({
  view: panelNameSchema,
  title: panelCardTitleSchema,
  width: panelCardWidthSchema.optional(),
  height: panelCardHeightSchema.optional(),
  data: panelCardDataSchema.optional(),
});

/**
 * A header button: it puts up one of the named cards (`emits`, with `data`
 * in place of the card's own), or, naming none, it is pressed into the
 * panel as an ask (`asks.subscribe`).
 */
export const panelHeaderButtonSchema: z.ZodType<PanelHeaderButton> = z.strictObject({
  id: panelNameSchema,
  icon: panelHeaderIconSchema,
  label: z.string().min(1).max(40),
  emits: panelNameSchema.optional(),
  data: panelCardDataSchema.optional(),
});

/** How many other words one command may be found by, and how long each may be. */
export const PANEL_COMMAND_WORDS_MAX = 8;
export const PANEL_COMMAND_WORD_MAX = 24;

/**
 * A command in command search: it puts up one of the named cards (`emits`),
 * presses one of the header buttons (`presses`), or asks the panel itself by
 * a name of its own with no button (`asks`), exactly one of the three; an
 * ask opens the panel and is heard as a header button's press is
 * (`asks.subscribe`).
 * `key` suggests a key as a Mac writes it (`⌘B`, `⇧⌘F`, `⌃⌥N`, `F7`); the
 * app gives it only where no other command already uses it. `words` are
 * other words command search finds it by.
 */
export const panelCommandDeclarationSchema: z.ZodType<PanelCommandDeclaration> = z
  .strictObject({
    id: panelNameSchema,
    label: z.string().min(1).max(60),
    emits: panelNameSchema.optional(),
    presses: panelNameSchema.optional(),
    asks: panelNameSchema.optional(),
    data: panelCardDataSchema.optional(),
    key: z
      .string()
      .min(1)
      .max(12)
      .refine((key) => parseSuggestedKey(key) !== null, "a key as a Mac writes it, such as ⌘B")
      .optional(),
    words: z
      .array(z.string().min(1).max(PANEL_COMMAND_WORD_MAX).regex(/^\S+$/, "one word"))
      .max(PANEL_COMMAND_WORDS_MAX)
      .optional(),
  })
  .refine(
    (command) =>
      [command.emits, command.presses, command.asks].filter((name) => name !== undefined).length ===
      1,
    "a command either emits a card, presses a header button or asks the panel",
  );

export const panelCardsDeclarationSchema = z
  .record(panelNameSchema, panelCardDeclarationSchema)
  .refine(
    (cards) => Object.keys(cards).length <= PANEL_CARD_VIEWS_MAX,
    `at most ${PANEL_CARD_VIEWS_MAX} named cards`,
  );
export const panelHeaderSchema = z.array(panelHeaderButtonSchema).max(PANEL_HEADER_MAX);
export const panelCommandsSchema = z.array(panelCommandDeclarationSchema).max(PANEL_COMMANDS_MAX);

const MODIFIER_GLYPHS: Readonly<Record<string, keyof Omit<KeyChord, "key">>> = {
  "⌃": "ctrl",
  "⌥": "alt",
  "⇧": "shift",
  "⌘": "meta",
};

/**
 * A suggested key as the chord the window matches, or null when it is not
 * one: modifier glyphs in any order, then one character or a function key
 * (`⌘B` is `b` with ⌘, `⇧⌘F` is `f` with ⇧ and ⌘, `F7` is F7 alone).
 * Whether the window can give it is the keymap's call, at install.
 */
export function parseSuggestedKey(text: string): KeyChord | null {
  const chord: KeyChord = { key: "" };
  let rest = text;
  while (rest.length > 0) {
    const modifier = MODIFIER_GLYPHS[rest[0] as string];
    if (!modifier) break;
    if (chord[modifier]) return null;
    chord[modifier] = true;
    rest = rest.slice(1);
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(rest)) return { ...chord, key: rest };
  if ([...rest].length !== 1 || /\s/.test(rest)) return null;
  return { ...chord, key: /^[A-Za-z]$/.test(rest) ? rest.toLowerCase() : rest };
}

/** The view file a card view is compiled from, inside its panel's folder. */
export function panelCardViewSource(view: string): string {
  return `cards/${view}.tsx`;
}

export type PanelCardsDeclared = {
  cards?: Record<string, PanelCardDeclaration>;
  header?: PanelHeaderButton[];
  commands?: PanelCommandDeclaration[];
};

/**
 * The first name a panel's manifest uses that it does not declare, in the
 * words an author reads, or null: a named card whose view has no file, a
 * button or command that puts up a card the manifest does not name, a
 * command that presses a button the header does not have, two buttons or
 * two commands with one id, and a command whose id with its panel's is
 * longer than a saved key may be named by.
 */
export function panelCardsProblem(
  declared: PanelCardsDeclared,
  views: readonly string[],
  panel: string,
): string | null {
  const named = declared.cards ?? {};
  for (const [name, card] of Object.entries(named)) {
    if (!views.includes(card.view)) {
      return `cards.${name} names the view "${card.view}", but there is no ${panelCardViewSource(card.view)}`;
    }
  }
  const buttons = declared.header ?? [];
  const seenButtons = new Set<string>();
  for (const button of buttons) {
    if (seenButtons.has(button.id)) return `header has two buttons with the id "${button.id}"`;
    seenButtons.add(button.id);
    if (button.emits !== undefined && !Object.hasOwn(named, button.emits)) {
      return `header button "${button.id}" puts up "${button.emits}", which cards does not name`;
    }
  }
  const seenCommands = new Set<string>();
  for (const command of declared.commands ?? []) {
    if (seenCommands.has(command.id)) return `commands has two with the id "${command.id}"`;
    seenCommands.add(command.id);
    if (panelCommandId(panel, command.id).length > PANEL_COMMAND_ID_MAX) {
      return `command "${command.id}" makes the id ${panelCommandId(panel, command.id)}, longer than ${PANEL_COMMAND_ID_MAX} characters; shorten the command's id`;
    }
    if (command.emits !== undefined && !Object.hasOwn(named, command.emits)) {
      return `command "${command.id}" puts up "${command.emits}", which cards does not name`;
    }
    if (command.presses !== undefined && !seenButtons.has(command.presses)) {
      return `command "${command.id}" presses "${command.presses}", which header does not have`;
    }
  }
  return null;
}

/** A manifest without its cards, buttons and commands: what a panel keeps when they are refused. */
export function withoutPanelCards<T extends PanelCardsDeclared>(
  manifest: T,
): Omit<T, "cards" | "header" | "commands"> {
  const { cards: _cards, header: _header, commands: _commands, ...rest } = manifest;
  return rest;
}
