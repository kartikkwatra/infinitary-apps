import { Type } from "typebox";
import { appTool } from "../axi/appToolWords";
import type { PanelPreviewResult } from "../listings/panelPreview";
import { mountLine } from "../personal/panelMounts";
import type { PanelCaptureResult, PanelPlaceResult } from "../personal/personalExtensions";
import { callWithSignal, crewmateTool } from "../session/tools";

/**
 * The live-build crewmate's three checks (talk-to-personalize Step 4, design
 * section 6 layers 5 and 6; docs/personal-panels.md "Placed on the rail"):
 * `lint_panel` reads the extension's files and answers with the adherence
 * findings and the compiler's verdict; `place_panel` puts the version being
 * built on the captain's own rail and answers with what the window did
 * with it; `capture_panel` screenshots the panel in both themes at rail
 * width and hands the pictures back. All three are handed only to a
 * crewmate on the personal workspace, whichever backend runs it, except
 * `capture_panel`'s made-up side, which on the first mate's own computer a
 * task with no project gets as well: it
 * draws a copied panel from answers the crewmate wrote, for a share
 * (../listings/panelPreview.ts). Each is
 * one entry of the crewmate tool spec (`../session/tools.ts`), so the
 * Claude client's tool server serves the same names and descriptions.
 * None writes anything the crewmate did not: the lint rewrites nothing, the
 * placing commits nothing, the capture changes nothing but a file under
 * the task's own directory, or the two pictures in the copied folder.
 */

export const LINT_PANEL_TOOL_NAME = "lint_panel";
export const PLACE_PANEL_TOOL_NAME = "place_panel";
export const CAPTURE_PANEL_TOOL_NAME = "capture_panel";

/** What each answer asks is the personal-panel skill's "Before you report", which a panel task opens first. */
export const LINT_PANEL_TOOL_DESCRIPTION = [
  "Check a personal panel's files against the design rules and the compiler; it rewrites nothing.",
  'Run it before your report and after fixing; the personal-panel skill\'s "Before you report" says what each finding asks.',
].join(" ");

export const PLACE_PANEL_TOOL_DESCRIPTION = [
  "Put the version of a personal panel you are building on the captain's rail, and read back what the window did.",
  "An id you did not change is only looked at.",
  'Run it before every report; the personal-panel skill\'s "Before you report" says what each answer asks.',
].join(" ");

export const CAPTURE_PANEL_TOOL_DESCRIPTION = [
  "Screenshot a panel, dark and light: by `id` (compiled, presence rule met),",
  "or a copy by `folder` and made-up `samples` (share-item skill).",
].join(" ");

/** Which of the two a call asks for, from its parameters. */
// i18n-exempt: a tool's refusal, read by a crewmate in English
const CAPTURE_ASKS = {
  both: "Give either `id`, or `folder` and `samples`, never both.",
  half: "Give `folder` and `samples` together, each a full path.",
  live: "`id` photographs the captain's own panels, which only a task on those panels may do. Draw a copy with `folder` and `samples` instead.",
  samples: "This task cannot draw a panel from made-up answers. Give `id` instead.",
};

export function renderPreviewText(result: PanelPreviewResult): string {
  const unanswered = result.unanswered?.length
    ? [
        `The panel asked for what the samples do not answer, so it drew that part empty or failed: ${result.unanswered.join("; ")}. Add each read, stored value and integration call to the samples and draw again; no picture reaches the network.`,
      ]
    : [];
  if (!result.ok)
    return [`Nothing was saved: ${result.reason.replace(/\.$/, "")}.`, ...unanswered].join("\n");
  return [
    result.same
      ? "Drew the panel from your made-up answers alone. Both pictures came out as the folder already had them, so nothing was replaced."
      : "Drew the panel from your made-up answers alone and saved both pictures in its folder. Look at each as someone choosing a panel would: it should look in use, and nothing in it may be real.",
    ...(result.cut
      ? [
          "The panel is taller than a picture goes, so each is cut at the bottom; shorter samples show it whole.",
        ]
      : []),
    ...unanswered,
    ...result.images.map(
      ({ theme, width, height, path }) => `${theme}: ${width}x${height} at ${path}`,
    ),
  ].join("\n");
}

export function renderCaptureText(result: PanelCaptureResult): string {
  if (!result.ok) return `Could not capture "${result.id}": ${result.reason}.`;
  const files = result.images.map(
    (image) =>
      `${image.theme}: ${image.width}x${image.height}${image.path ? ` at ${image.path}` : ""}`,
  );
  const which =
    result.photographed === "draft"
      ? `This is your version of "${result.id}", drawn out of sight: the captain's rail does not show it yet. ${appTool("place_panel")} puts it there; capture again then to see it docked.`
      : `This is "${result.id}" docked on the captain's rail, as they see it.`;
  // A drawn panel goes unsaid, unless the captain cannot see its rail now.
  const window =
    result.window && (result.window.state !== "drawn" || result.window.away)
      ? [`The window says it is ${mountLine(result.window)}.`]
      : [];
  return [
    `Captured "${result.id}" in both themes (the token themes, at the panel's docked size). Look at each: a panel that reads well in one and turns to mud in the other is not done.`,
    which,
    ...window,
    ...files,
  ].join("\n");
}

export function renderPlaceText(result: PanelPlaceResult): string {
  if (!result.ok) return `Could not place: ${result.reason}.`;
  const seconds = Math.round(result.waitedMs / 100) / 10;
  return result.panels
    .map((panel) => {
      const what = panel.placed
        ? `"${panel.id}" (${panel.title}): placed, so the captain's rail now takes it from your working files.`
        : `"${panel.id}" (${panel.title}): nothing of it is uncommitted, so nothing was placed; this is the window's word on the version their rail holds.`;
      const answer = panel.mount
        ? `The window says it is ${mountLine(panel.mount)}.`
        : panel.last
          ? `The window did not answer for this version in the ${seconds} seconds ${appTool("place_panel")} waited; its last word on "${panel.id}" was that it is ${mountLine(panel.last)}.`
          : `The window did not answer for it in the ${seconds} seconds ${appTool("place_panel")} waited.`;
      return `${what} ${answer}`;
    })
    .join("\n");
}

export const LINT_PANEL_TOOL = crewmateTool({
  name: LINT_PANEL_TOOL_NAME,
  label: "Lint panel",
  description: LINT_PANEL_TOOL_DESCRIPTION,
  parameters: Type.Object({
    id: Type.Optional(
      Type.String({
        description:
          "The extension's directory name; omit to lint everything you changed this turn",
      }),
    ),
  }),
  bind: ({ onLintPanel }) =>
    onLintPanel &&
    (async (params) => ({ text: await onLintPanel(params.id ? { id: params.id } : {}) })),
});

export function placePanelToolFor() {
  return crewmateTool({
    name: PLACE_PANEL_TOOL_NAME,
    label: "Place panel",
    description: PLACE_PANEL_TOOL_DESCRIPTION,
    parameters: Type.Object({
      id: Type.Optional(
        Type.String({
          description: "The extension's directory name; omit to place everything you changed",
        }),
      ),
    }),
    bind: ({ onPlacePanel }) =>
      onPlacePanel &&
      (async (params) => ({
        text: renderPlaceText(await onPlacePanel(params.id ? { id: params.id } : {})),
      })),
  });
}

/** A capture's images ride beside its text, on either runtime. */
export function capturePanelToolFor() {
  return crewmateTool({
    name: CAPTURE_PANEL_TOOL_NAME,
    label: "Capture panel",
    description: CAPTURE_PANEL_TOOL_DESCRIPTION,
    parameters: Type.Object({
      id: Type.Optional(Type.String({ description: "The extension's directory name" })),
      folder: Type.Optional(
        Type.String({ description: "The full path of a panel's folder that you copied" }),
      ),
      samples: Type.Optional(
        Type.String({ description: "The full path of the JSON file with its made-up answers" }),
      ),
    }),
    bind: ({ onCapturePanel, onPreviewPanel }) =>
      (onCapturePanel || onPreviewPanel) &&
      (async ({ id, folder, samples }, signal) => {
        if (folder === undefined && samples === undefined && id !== undefined) {
          if (!onCapturePanel) throw new Error(CAPTURE_ASKS.live);
          const result = await callWithSignal(onCapturePanel, [{ id }], signal);
          const text = renderCaptureText(result);
          return result.ok ? { text, images: result.images } : { text };
        }
        if (id !== undefined) throw new Error(CAPTURE_ASKS.both);
        if (!folder || !samples) throw new Error(CAPTURE_ASKS.half);
        if (!onPreviewPanel) throw new Error(CAPTURE_ASKS.samples);
        const result = await callWithSignal(onPreviewPanel, [{ folder, samples }], signal);
        const text = renderPreviewText(result);
        return result.ok ? { text, images: result.images } : { text };
      }),
  });
}
