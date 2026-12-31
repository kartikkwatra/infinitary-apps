import { emoteMark } from "../../../src/core/orchestrator/emoteMarks";
import type { Scenario } from "../mockProvider";

/**
 * A first mate that hangs on one question: its first request for that
 * message is held and never answered, and the next one that serves the
 * message is answered with one line (docs/composer.md, "Interrupting your
 * first mate").
 */
export const HANGS_ONCE_WORDS = "What is left on the release branch?";
export const AFTER_HANG_LINE = "The release branch has two commits left.";
/** What the held answer would file, which an interrupted turn never does. */
export const HUNG_TASK_TITLE = "list the release commits";

export const hangsOnce: Scenario = () => {
  let hung = false;
  return ({ isFirstmate, wantsStream, latestUserTail }) => {
    if (!isFirstmate || !wantsStream || !latestUserTail.includes(HANGS_ONCE_WORDS))
      return undefined;
    // The nod answers the message: after words alone the app asks again, and that turn's line replaces this one.
    if (hung) return { text: `${AFTER_HANG_LINE}\n${emoteMark("nod")}` };
    hung = true;
    return {
      threadHeld: [
        {
          name: "create_task",
          args: { title: HUNG_TASK_TITLE, goal: `Complete ${HUNG_TASK_TITLE}` },
        },
      ],
    };
  };
};
