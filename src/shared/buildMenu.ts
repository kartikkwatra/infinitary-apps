import { z } from "zod";
import type { CardAction } from "./cards";
import { slotSchema } from "./modelSlots";
import { switchMissSchema } from "./modelSwitch";

/**
 * The settings menu on a ready plan card's approval (docs/task-graph.md,
 * "Settings picked at approval"). A pick starts nothing and holds on that
 * card only; the button's press carries it, and start_plan files every build
 * with it.
 */

/** The contract change that adds the menu (`src/shared/contract-changes/build-menu.md`). */
export const BUILD_MENU = "build-menu";

/** Whether a card action draws the settings menu: only the approval the host marked. */
export function hasBuildMenu(action: Pick<CardAction, "builds">): boolean {
  return action.builds === true;
}

/** A model placed in Settings, once at its strongest level, with why it cannot take the builds now. */
export const buildModelSchema = z.object({
  key: z.string().min(1),
  name: z.string(),
  level: slotSchema,
  miss: switchMissSchema.optional(),
});
export type BuildModel = z.infer<typeof buildModelSchema>;

export const buildComputerSchema = z.object({ id: z.string().min(1), name: z.string() });
export type BuildComputer = z.infer<typeof buildComputerSchema>;

/**
 * What the menu lists (`inf:cards:build-menu`): each computer every build
 * may run on, empty where there is none to choose, each placed model,
 * strongest first, and whether any build ships a change that merges.
 */
export const buildMenuSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    computers: z.array(buildComputerSchema),
    models: z.array(buildModelSchema),
    merging: z.boolean(),
  }),
  z.object({ ok: z.literal(false), reason: z.enum(["no-menu"]) }),
]);
export type BuildMenu = z.infer<typeof buildMenuSchema>;
