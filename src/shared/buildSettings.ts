import { z } from "zod";

/**
 * The settings picked on a ready plan card's Approve button menu
 * (docs/task-graph.md, "Settings picked at approval"), as its press carries
 * them and as start_plan writes them on every build it files. A setting left
 * out stays as an approval with nothing picked leaves it. Plain Node loads
 * this file from `choiceCarried.ts`, so it imports nothing of the app's.
 */
export const BUILD_PRIORITIES = ["urgent", "high", "low"] as const;
export type BuildPriority = (typeof BUILD_PRIORITIES)[number];

/** The record's priority number of each pick; Normal is 2 and is no pick. */
export const BUILD_PRIORITY_NUMBERS = {
  urgent: 0,
  high: 1,
  low: 3,
} as const satisfies Record<BuildPriority, number>;

/** A 24-hour clock time and the time zone of the window it was picked in. */
export const buildStartSchema = z.strictObject({
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().min(1).max(64),
});
export type BuildStart = z.infer<typeof buildStartSchema>;

export const buildSettingsSchema = z
  .strictObject({
    /** A paired computer's id, or `this-mac` for the first mate's own. */
    computer: z.string().min(1).max(256).optional(),
    start: buildStartSchema.optional(),
    /** A placed model by its `provider/id` key. */
    model: z.string().min(1).max(256).optional(),
    priority: z.enum(BUILD_PRIORITIES).optional(),
    /** `own` merges once its checks pass, `asks` keeps every merge for the person's click. */
    merging: z.enum(["own", "asks"]).optional(),
  })
  .refine((settings) => Object.values(settings).some((value) => value !== undefined), {
    // i18n-exempt: a malformed press's parse error, answered to the program that sent it, never shown
    message: "Name at least one setting.",
  });
export type BuildSettings = z.infer<typeof buildSettingsSchema>;
export type BuildSetting = keyof BuildSettings;

/**
 * A card's picks as its unsent draft keeps them for every window
 * (docs/card-authoring.md, "Unsent picks follow you"): the button they are
 * for, what its press sends, and the names the line above the buttons shows.
 */
export const storedBuildSettingsSchema = z.strictObject({
  actionId: z.string().min(1).max(256),
  settings: buildSettingsSchema,
  names: z
    .strictObject({
      computer: z.string().max(256).optional(),
      model: z.string().max(256).optional(),
    })
    .optional(),
});
export type StoredBuildSettings = z.infer<typeof storedBuildSettingsSchema>;

/**
 * What the press kept on the card's record: its picks, with the start time as
 * the one moment the clock next read it when the person pressed.
 */
export const pressedBuildSettingsSchema = z.strictObject({
  computer: z.string().optional(),
  startAt: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
  priority: z.enum(BUILD_PRIORITIES).optional(),
  merging: z.enum(["own", "asks"]).optional(),
});
export type PressedBuildSettings = z.infer<typeof pressedBuildSettingsSchema>;
