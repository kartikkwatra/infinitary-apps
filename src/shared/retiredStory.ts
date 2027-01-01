import { z } from "zod";
import { RISK_WHY_MAX, type RiskDeclaration } from "./cards";
import {
  type ChangePresentationDraft,
  presentationCheckSchema,
  presentationViewSchema,
} from "./changePresentation";
import { RISK_DIMENSIONS, type RiskDimension } from "./risk";

const words = z.string().trim().min(1).max(4000);

/** `low`, or a raised level with its reason. */
const RISK = /^(?:low|(low|medium|high): *(\S.*))$/s;
const riskSchema = z
  .string()
  .trim()
  .refine(
    (text) => {
      const why = RISK.exec(text)?.[2];
      return RISK.test(text) && (why === undefined || why.length <= RISK_WHY_MAX);
    },
    // i18n-exempt: this schema refusal goes to the agent writing the story.
    `Give low, or medium: or high: and why in at most ${RISK_WHY_MAX} characters.`,
  );

/**
 * The six fields work told of `--short-story` still ends its change with. No
 * prompt, help or schema names this form any more (docs/forge.md, "The change
 * story"): a conversation begun before then holds the old command, so it is
 * read and never served.
 */
export const retiredStorySchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  why: words,
  changed: z.array(words).min(1).max(5),
  checked: z.array(presentationCheckSchema).min(1).max(6),
  risk: z.strictObject(
    Object.fromEntries(RISK_DIMENSIONS.map((dimension) => [dimension, riskSchema])) as Record<
      RiskDimension,
      typeof riskSchema
    >,
  ),
  open: z.array(words).max(20),
  views: z.array(presentationViewSchema).max(30).optional(),
});
export type RetiredStory = z.infer<typeof retiredStorySchema>;

// i18n-exempt: a story line, published where the project lives as its other lines are
const RATED_LOW = "Rated low by the author.";
// i18n-exempt: a story line, published where the project lives as its other lines are
const NO_SCREEN = "No picture: the author names no changed screen.";

/** The same words as a change story. */
export function fromRetiredStory(retired: RetiredStory): ChangePresentationDraft {
  const { title, why, changed, checked, risk, open, views = [] } = retired;
  return {
    title,
    why: [why],
    whatChanged: changed,
    // This form has no Before or After of its own, so neither is drawn (`brief`).
    before: [why],
    after: [changed[0] as string],
    views,
    ...(views.some((view) => view.map === undefined) ? {} : { noPicture: NO_SCREEN }),
    checked,
    verification: [],
    risk: Object.fromEntries(
      RISK_DIMENSIONS.map((dimension) => {
        const [, level = "low", reason = RATED_LOW] = RISK.exec(risk[dimension]) ?? [];
        return [dimension, { level, why: reason }];
      }),
    ) as RiskDeclaration,
    unfinished: open,
  };
}
