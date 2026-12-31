import { z } from "zod";
import type { PanelPreviewTheme } from "./panelPreviewFiles";
import type { PanelHeaderButton } from "./personal/contracts";
import { panelIntegrationsRequestSchema } from "./personal/manifest";
import type { PanelFrameConfig } from "./plugins/frameDocument";
import type { SidePanelSize } from "./plugins/manifest";

/**
 * A shared panel's pictures (docs/listing-share.md, "A panel's pictures"): the panel drawn by the app
 * from made-up answers alone, once in each theme, and saved beside its files. The names, the width and the
 * most bytes are the registry's (scripts/registry/inside.mjs), which refuses any other.
 */

/** The width a panel is drawn at, in CSS pixels; the picture holds two pixels for each. */
export const PANEL_PREVIEW_CSS_WIDTH = 320;
export const PANEL_PREVIEW_SCALE = 2;
/** The tallest drawing kept, in CSS pixels: a taller panel is cut at the bottom. */
export const PANEL_PREVIEW_MAX_CSS_HEIGHT = 1000;
/** The height given to a panel that fills whatever room its rail leaves. */
export const PANEL_PREVIEW_FILL_CSS_HEIGHT = 480;

const SAMPLES_MAX = 200;

/**
 * The made-up answers a crewmate writes for one panel. An entry with no `args` (or `input`) answers every
 * ask of its name that no other entry matches exactly.
 */
export const panelSamplesSchema = z.strictObject({
  reads: z
    .array(
      z.strictObject({
        read: z.string().min(1).max(100),
        args: z.unknown().optional(),
        answer: z.unknown(),
      }),
    )
    .max(SAMPLES_MAX)
    .default([]),
  store: z.record(z.string().min(1), z.unknown()).default({}),
  integrations: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(200),
        action: z.string().min(1).max(200),
        input: z.unknown().optional(),
        answer: z.unknown(),
      }),
    )
    .max(SAMPLES_MAX)
    .default([]),
});
export type PanelSamples = z.infer<typeof panelSamplesSchema>;

/** One drawing, as the hidden page is asked for it: everything the panel may hear is in `samples`. */
export type PanelPreviewJob = {
  id: string;
  title: string;
  theme: PanelPreviewTheme;
  size: SidePanelSize;
  /** The buttons its manifest puts in its header, which the app draws. */
  header: readonly PanelHeaderButton[];
  config: PanelFrameConfig;
  samples: PanelSamples;
};

/** What the drawn page answers: how tall the panel is, whether it stopped, and each ask no sample answered. */
export type PanelPreviewDrawn = {
  height: number;
  stopped?: string;
  unanswered: string[];
};

/** Whether two JSON values are the same, whatever order their keys are written in; an absent value is `{}`. */
function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = (value: Record<string, unknown>) =>
    Object.keys(value).filter((key) => value[key] !== undefined);
  const named = keys(a);
  return (
    named.length === keys(b).length &&
    named.every((key) => Object.hasOwn(b, key) && sameJson(a[key], b[key]))
  );
}

function matching<T extends { answer: unknown }>(
  entries: readonly T[],
  asked: (entry: T) => unknown,
  value: unknown,
): { answer: unknown } | undefined {
  const exact = entries.find(
    (entry) => asked(entry) !== undefined && sameJson(asked(entry), value ?? {}),
  );
  return exact ?? entries.find((entry) => asked(entry) === undefined);
}

/** The sample for one read, or undefined when the samples hold none. */
export function sampleRead(
  samples: PanelSamples,
  read: string,
  args: unknown,
): { answer: unknown } | undefined {
  return matching(
    samples.reads.filter((entry) => entry.read === read),
    (entry) => entry.args,
    args,
  );
}

/** The answer to a panel's ask of its integrations, from the samples alone; `answered` false when they hold none. */
export function sampleIntegration(
  samples: PanelSamples,
  value: unknown,
): { answer: unknown; answered: boolean; ask: string } {
  const request = panelIntegrationsRequestSchema.parse(value);
  const names = [...new Set(samples.integrations.map((entry) => entry.name))];
  if (request.op === "list") {
    return { answer: names.map((name) => ({ name })), answered: true, ask: "list" };
  }
  if (request.op === "show") {
    const actions = samples.integrations.filter((entry) => entry.name === request.name);
    return {
      answer: { name: request.name, actions: actions.map(({ action }) => ({ name: action })) },
      answered: actions.length > 0,
      // i18n-exempt: read by a crewmate, in English
      ask: `show ${request.name}`,
    };
  }
  const found = matching(
    samples.integrations.filter(
      (entry) => entry.name === request.name && entry.action === request.action,
    ),
    (entry) => entry.input,
    request.input,
  );
  return {
    // i18n-exempt: read by the panel's code, as an integration's own refusal is
    answer: found?.answer ?? { text: "no made-up answer for this call", refused: "refused" },
    answered: found !== undefined,
    ask: `call ${request.name} ${request.action} ${JSON.stringify(request.input ?? {})}`,
  };
}
