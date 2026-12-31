import { z } from "zod";
import type { StoreValue } from "./contracts.ts";

/** What a panel's page may ask its store for, and the ids it asks under, apart from the panel's manifest (manifest.ts). */

/**
 * An extension id is its directory name: kebab-case, like a plugin id, and
 * short enough that its plugin id (`personal-<id>`, PERSONAL_PLUGIN_PREFIX)
 * still fits the manifest's 64.
 */
export const PERSONAL_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const PERSONAL_ID_MAX_LENGTH = 48;

export const personalIdSchema = z
  .string()
  .min(2)
  .max(PERSONAL_ID_MAX_LENGTH)
  .regex(PERSONAL_ID_PATTERN);

/** The plugin id a personal extension registers under in the renderer's host. */
export const PERSONAL_PLUGIN_PREFIX = "personal-";

/** The plugin id an installed plugin registers under; its header reads its manifest's `name`. */
export const INSTALLED_PLUGIN_PREFIX = "installed-";

/** The most one value may take, in bytes of JSON. */
export const PERSONAL_STORE_VALUE_MAX_BYTES = 262_144;

export const PERSONAL_STORE_KEY_MAX_LENGTH = 128;

export const storeValueSchema: z.ZodType<StoreValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(storeValueSchema),
    z.record(z.string(), storeValueSchema),
  ]),
);

const storeKeySchema = z.string().min(1).max(PERSONAL_STORE_KEY_MAX_LENGTH);

/**
 * A request from an extension's draft (docs/personal-panels.md, "Built
 * apart"): it reaches the draft's own store or server, never the panel's.
 */
export const draftFlag = z.literal(true).optional();

/** One channel, four operations, so the API grows by one verb, not four. */
export const personalStoreRequestSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("get"),
    extensionId: personalIdSchema,
    key: storeKeySchema,
    draft: draftFlag,
  }),
  z.object({
    op: z.literal("set"),
    extensionId: personalIdSchema,
    key: storeKeySchema,
    value: storeValueSchema,
    draft: draftFlag,
  }),
  z.object({
    op: z.literal("delete"),
    extensionId: personalIdSchema,
    key: storeKeySchema,
    draft: draftFlag,
  }),
  z.object({
    op: z.literal("list"),
    extensionId: personalIdSchema,
    prefix: z.string().max(PERSONAL_STORE_KEY_MAX_LENGTH).optional(),
    draft: draftFlag,
  }),
]);
export type PersonalStoreRequest = z.infer<typeof personalStoreRequestSchema>;
