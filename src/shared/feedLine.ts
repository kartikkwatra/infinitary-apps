import { z } from "zod";
import { saidSchema } from "./i18n/said";
import { taskEventKindSchema } from "./taskEventKinds";

/** One line of the activity feed; `./feed` re-exports it beside the mapping that writes one. */
export const feedLineSchema = z.object({
  // The kind supplies the activity line's semantic dot color and accessible label.
  kind: z.enum(["info", "ok", "warn", "danger", "you"]),
  text: z.string(),
  at: z.number(),
  /** The task the line is about, by key; a task-less line has none. */
  taskKey: z.string().optional(),
  /**
   * The timeline event a task line was authored from (`report`,
   * `dispatched`, `landed`, ...); a task-less line has none. A typed fact,
   * so a reader finds a line by what happened, never by its words.
   */
  event: taskEventKindSchema.optional(),
  /**
   * The line is the first mate's computer's own words, so its "this
   * computer" (`HERE`) is that computer: a computer that controls it shows
   * the line naming that computer instead (`hereAs`; docs/view.md, "The
   * first mate's own words"). A line of the captain's or a crewmate's
   * words has none, and neither does one from a home built before it.
   */
  saidHere: z.literal(true).optional(),
  /**
   * The line as a fact, worded where it is shown (docs/i18n.md, "Saved
   * facts"); `text` is its English, for a reader that words nothing itself.
   * A line said as it was written, such as a crewmate's, has none.
   */
  said: saidSchema.optional(),
});
export type FeedLine = z.infer<typeof feedLineSchema>;
