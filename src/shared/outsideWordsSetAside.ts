import { z } from "zod";
import { outsideDueSchema } from "./savedOutsideData.ts";

/** The contract change a computer lists once it answers the order. */
export const SET_ASIDE_WORDS_CHANGE = "set-aside-words";

/**
 * The order the home sends a computer that runs work about the words from
 * outside in the task folders a move or join set aside there
 * (`set-aside-words.md`; docs/task-retention.md, "Words from outside"):
 * replace what is due in them by the same rule as a conversation's own
 * (`inf:session:delete-outside`), and answer the tasks whose set-aside
 * copies changed. It names no task: the computer reads every folder it has,
 * since the home's record does not say what went aside there.
 */
export const SET_ASIDE_WORDS_ORDER = "inf:computer:set-aside-words";
export const setAsideWordsOrders = {
  [SET_ASIDE_WORDS_ORDER]: {
    effect: "change",
    request: z.tuple([outsideDueSchema]),
    response: z.object({ tasks: z.array(z.string().min(1).max(128)) }),
  },
} as const;
