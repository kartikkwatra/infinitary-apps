import { z } from "zod";

/** A Settings section by the id it was registered with, built in or a plugin's. */
export const settingsSectionSchema = z.string().trim().min(1).max(64);

/**
 * What a section shows on arrival, as a panel's `point.openSettings` names
 * it: one line of at most 128 characters.
 */
export const settingsItemSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\r\n]*$/);

/**
 * The request that opens Settings in the captain's window, a section and
 * what it shows: one shape for a panel's `point.openSettings` and the first
 * mate's `show-settings`.
 */
export const settingsShowSchema = z.strictObject({
  section: settingsSectionSchema,
  item: settingsItemSchema.optional(),
});
export type SettingsShow = z.infer<typeof settingsShowSchema>;
