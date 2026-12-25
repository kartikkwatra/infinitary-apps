import type { Scenario } from "../mockProvider";

/**
 * A Pi crewmate that reads a review window through its shell (docs/axi-commands.md, "Reading a
 * review window"): a commission whose title carries this phrase reads the last day's tasks and
 * the captain's conversation in one `bash` call, then reports once both answers come back.
 */
export const REVIEW_WINDOW_MARKER = "through the review window reads";
// No apostrophe: the report command quotes it in single quotes for the shell.
export const REVIEW_WINDOW_SUMMARY = "Read the tasks and conversation of the last day.";
export const REVIEW_WINDOW_READS =
  "infinitary-task-axi tasks --since 1; infinitary-task-axi conversation --since 1";

export const crewReviewWindow: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream, hasToolResults, anthropicMessages }) => {
    if (isFirstmate || !wantsStream || anthropicMessages) return undefined;
    if (!body.includes(REVIEW_WINDOW_MARKER)) return undefined;
    if (!hasToolResults)
      return { calls: [{ name: "bash", args: { command: REVIEW_WINDOW_READS } }] };
    if (!body.includes(`--summary '${REVIEW_WINDOW_SUMMARY}'`))
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `infinitary-task-axi report --text '${REVIEW_WINDOW_SUMMARY}' --summary '${REVIEW_WINDOW_SUMMARY}'`,
            },
          },
        ],
      };
    return { text: "done" };
  };
