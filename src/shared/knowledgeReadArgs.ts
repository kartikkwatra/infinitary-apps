import { z } from "zod";

/** What the knowledge reads take, and an entry id's shape, apart from what they answer (knowledge.ts). */

const QUERY_MAX = 200;

export const scopeSchema = z.string().min(1).max(64);

const entryIdSchema = z.string().regex(/^[cf]-[a-z0-9]{6}$/);

export const knowledgeGraphArgsSchema = z.strictObject({
  scope: scopeSchema,
  /** A concept whose neighborhood alone is drawn. */
  focus: entryIdSchema.optional(),
  hops: z.union([z.literal(1), z.literal(2)]).optional(),
  /** Words that narrow the graph to the concepts they find. */
  query: z.string().max(QUERY_MAX).optional(),
});
export type KnowledgeGraphArgs = z.infer<typeof knowledgeGraphArgsSchema>;

export const knowledgeConceptsArgsSchema = z.strictObject({
  scope: scopeSchema,
  query: z.string().max(QUERY_MAX).optional(),
  page: z.number().int().min(0).max(10_000).optional(),
});
export type KnowledgeConceptsArgs = z.infer<typeof knowledgeConceptsArgsSchema>;

/** Which findings the list shows: all, those whose sources changed, or those with differing evidence. */
export const knowledgeFindingFilterSchema = z.enum(["all", "recheck", "differing"]);
export type KnowledgeFindingFilter = z.infer<typeof knowledgeFindingFilterSchema>;

export const knowledgeFindingsArgsSchema = z.strictObject({
  scope: scopeSchema,
  query: z.string().max(QUERY_MAX).optional(),
  filter: knowledgeFindingFilterSchema.optional(),
  page: z.number().int().min(0).max(10_000).optional(),
});
export type KnowledgeFindingsArgs = z.infer<typeof knowledgeFindingsArgsSchema>;

export const knowledgeDirectionsArgsSchema = knowledgeConceptsArgsSchema;
export type KnowledgeDirectionsArgs = z.infer<typeof knowledgeDirectionsArgsSchema>;

export const knowledgeDirectionArgsSchema = z.strictObject({
  id: z.string().min(1).max(64),
  page: z.number().int().min(0).max(10_000).optional(),
});
export type KnowledgeDirectionArgs = z.infer<typeof knowledgeDirectionArgsSchema>;

export const knowledgeEntryArgsSchema = z.strictObject({
  id: entryIdSchema,
  /** An earlier revision to read instead of the current one. */
  revision: z.number().int().positive().optional(),
});
export type KnowledgeEntryArgs = z.infer<typeof knowledgeEntryArgsSchema>;

/**
 * An entry's id as text writes it (docs/knowledge.md, "References in an
 * answer"): `c-` or `f-` and six lowercase letters or digits, a word of its
 * own - `xf-abc123` and `f-abc1234` name nothing. Shape is only a candidate:
 * a card body links an id only once the window has read an entry with
 * exactly that id.
 */
export const KNOWLEDGE_ID_IN_TEXT = "(?<![A-Za-z0-9_-])[cf]-[a-z0-9]{6}(?![A-Za-z0-9_-])";

/** One id alone, as a bridge message carries it. */
export const KNOWLEDGE_ID_EXACT = /^[cf]-[a-z0-9]{6}$/;

/** The ids one body may link; past this, later ids stay text. */
export const KNOWLEDGE_REFS_MAX = 32;

/**
 * A standing direction's id as text writes it (docs/knowledge.md,
 * "Directions a card names"): `d:` and the direction's whole id or a start
 * of it, a word of its own. Shape is only a candidate, as an entry's is.
 */
export const DIRECTION_ID_IN_TEXT =
  "(?<![A-Za-z0-9_-])d:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?![A-Za-z0-9_-])";

/** One direction id alone, as a bridge message and a read carry it. */
export const DIRECTION_ID_EXACT = /^d:[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** On a run of the host's own words in a card's body: the revision of the direction it names that it read. */
export const DIRECTION_REVISION_MARK = "data-inf-direction-revision";

/** A direction id a body writes, at the revision a host line read when its run carries one. */
export const knowledgeDirectionAskSchema = z.strictObject({
  id: z.string().regex(DIRECTION_ID_EXACT),
  revision: z.number().int().positive().optional(),
});
export type KnowledgeDirectionAsk = z.infer<typeof knowledgeDirectionAskSchema>;

export const knowledgeRefsArgsSchema = z
  .strictObject({
    ids: z.array(entryIdSchema).max(KNOWLEDGE_REFS_MAX),
    /** The standing directions the body names (`directionAsksIn`). */
    directions: z.array(knowledgeDirectionAskSchema).max(KNOWLEDGE_REFS_MAX).optional(),
  })
  .refine((args) => args.ids.length > 0 || Boolean(args.directions?.length));
export type KnowledgeRefsArgs = z.infer<typeof knowledgeRefsArgsSchema>;

export const knowledgeUsesArgsSchema = z.strictObject({ task: z.string().min(1).max(64) });
export type KnowledgeUsesArgs = z.infer<typeof knowledgeUsesArgsSchema>;
