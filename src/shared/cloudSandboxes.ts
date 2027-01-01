import { z } from "zod";

/**
 * The cloud sandbox providers a person connects (docs/integrations.md,
 * "Cloud sandboxes"), and what they allow at each. Only a click in Settings
 * writes a yes, a limit or a key; no file of a project and no agent can.
 */
export const cloudProviderSchema = z.enum(["e2b", "boat", "agent37"]);
export type CloudProvider = z.infer<typeof cloudProviderSchema>;
export const CLOUD_PROVIDERS = cloudProviderSchema.options;

/** The providers' own names. */
// i18n-exempt: product names, the same in every language
export const CLOUD_NAMES: Readonly<Record<CloudProvider, string>> = {
  e2b: "E2B",
  boat: "boat.dev",
  agent37: "Agent37",
};

/** Long enough for a quiet build, and at most the hour E2B's free plan runs a machine for. */
export const LEASE_MINUTES = [15, 30, 60] as const;
export const DEFAULT_LEASE_MINUTES = 30;
export const DEFAULT_LIMIT_USD = 10;

export const cloudLimitsSchema = z.strictObject({
  /** The most a connection's machines, of every project together, may cost in one calendar month, in US dollars. */
  limitUsd: z.number().positive(),
  /** How long a machine runs on after the crewmate last worked in it. */
  leaseMinutes: z.union(LEASE_MINUTES.map((minutes) => z.literal(minutes))),
});
export type CloudLimits = z.infer<typeof cloudLimitsSchema>;

/** A connected account as its row in Settings shows it, and nobody else reads (`IntegrationView.cloud`). */
export const integrationCloudViewSchema = cloudLimitsSchema.extend({
  provider: cloudProviderSchema,
  /** What its machines cost this month, with what the running ones may still cost. */
  usedUsd: z.number().nonnegative(),
  /** The open tasks that work in the account, those whose machine runs now first. */
  tasks: z
    .array(
      z.strictObject({
        task: z.string().max(64),
        title: z.string().max(200),
        running: z.boolean(),
      }),
    )
    .max(200),
  /** The repositories whose code the person said may go there, by id. */
  allowed: z.array(z.string().max(128)),
});
export type IntegrationCloudView = z.infer<typeof integrationCloudViewSchema>;

const idSchema = z.string().min(1).max(48);
const keySchema = z.string().trim().min(1).max(4096);
const repoIdSchema = z.string().min(1).max(128);

/**
 * What the person's own click in Settings asks of the cloud connections
 * (`inf:integrations:cloud`): connect an account, give one whose key was
 * refused another, change its limits, try it before the others, or say that
 * the code of these repositories may go to these connections, which are the
 * ones the form named.
 */
export const integrationCloudRequestSchema = z.discriminatedUnion("ask", [
  z.strictObject({
    ask: z.literal("add"),
    provider: cloudProviderSchema,
    key: keySchema,
    /** A second account of a provider takes one, since a key does not say whose it is. */
    name: z.string().trim().min(1).max(40).optional(),
  }),
  z.strictObject({ ask: z.literal("key"), id: idSchema, key: keySchema }),
  z.strictObject({ ask: z.literal("limits"), id: idSchema, limits: cloudLimitsSchema.partial() }),
  z.strictObject({ ask: z.literal("first"), id: idSchema }),
  z.strictObject({
    ask: z.literal("allow"),
    ids: z.array(idSchema).min(1).max(100),
    repoIds: z.array(repoIdSchema).min(1).max(200),
  }),
]);
export type IntegrationCloudRequest = z.infer<typeof integrationCloudRequestSchema>;
