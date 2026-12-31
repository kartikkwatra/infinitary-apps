import { z } from "zod";
import type {
  PanelCardEmit,
  PanelCardHeight,
  PanelCardWidth,
  StoreValue,
} from "../personal/contracts.ts";

/** What a panel's code may put on the card stack, apart from what its manifest declares (panelCards.ts), whose commands reach the app's keyboard. */

/** The widths a panel's card may ask for: the stack's own (docs/card-authoring.md). */
export const PANEL_CARD_WIDTHS = ["regular", "wide", "full"] as const;

export const panelCardWidthSchema: z.ZodType<PanelCardWidth> = z.enum(PANEL_CARD_WIDTHS);

/** How tall a panel's card may be: as its view, or the stage's height, its view scrolling itself. */
export const PANEL_CARD_HEIGHTS = ["content", "fill"] as const;

export const panelCardHeightSchema: z.ZodType<PanelCardHeight> = z.enum(PANEL_CARD_HEIGHTS);

/**
 * The most JSON one card's data may take. A card's data rides the frame's
 * one action value (`ACTION_VALUE_MAX_BYTES`, 4 KB) with its title and view,
 * so it is held under that here for a panel in either realm.
 */
export const PANEL_CARD_DATA_MAX_BYTES = 3_072;

/**
 * The most JSON one card may keep (`card.keep`), in UTF-8 bytes: its place
 * rides the frame's one action value on its own, so it takes all of it.
 */
export const PANEL_CARD_KEPT_MAX_BYTES = 4_096;

/** A name inside one panel: a card view, a named card, a button, a command, a card id. */
export const PANEL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const panelNameSchema = z.string().min(1).max(32).regex(PANEL_NAME_PATTERN, "kebab-case");

export const PANEL_CARD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;

export const panelCardIdSchema = z.string().regex(PANEL_CARD_ID_PATTERN, "a plain id");

export const panelCardTitleSchema = z.string().min(1).max(80);

const storeValueSchema: z.ZodType<StoreValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(storeValueSchema),
    z.record(z.string(), storeValueSchema),
  ]),
);

/** A card's data: JSON, bounded so it fits one frame message beside its title. */
export const panelCardDataSchema: z.ZodType<StoreValue> = storeValueSchema.refine(
  (value) => JSON.stringify(value).length <= PANEL_CARD_DATA_MAX_BYTES,
  `a card's data is at most ${PANEL_CARD_DATA_MAX_BYTES} bytes of JSON`,
);

export const panelCardKeptSchema: z.ZodType<StoreValue> = storeValueSchema.refine(
  (value) =>
    new TextEncoder().encode(JSON.stringify(value)).byteLength <= PANEL_CARD_KEPT_MAX_BYTES,
  `a card keeps at most ${PANEL_CARD_KEPT_MAX_BYTES} bytes of JSON`,
);

/** What `cards.emit` takes, checked at the boundary in either realm. */
export const panelCardEmitSchema: z.ZodType<PanelCardEmit> = z.strictObject({
  id: panelCardIdSchema.optional(),
  view: panelNameSchema,
  title: panelCardTitleSchema,
  width: panelCardWidthSchema.optional(),
  height: panelCardHeightSchema.optional(),
  data: panelCardDataSchema.optional(),
});
