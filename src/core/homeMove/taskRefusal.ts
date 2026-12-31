import * as m from "@shared/i18n/messages.generated";
import { wordedLine } from "@shared/i18n/said";
import type { MoveDestination, MoveOptions } from "@shared/tasks";
import type { LocalTask } from "./outgoing";
import { HOME_MOVE_WORDS } from "./words";

/** A task's move options as the core reads them, each destination marked `unanswered` when it did not answer. */
export type TaskMoveOptions =
  | Extract<MoveOptions, { ok: false }>
  | (Omit<Extract<MoveOptions, { ok: true }>, "destinations"> & {
      destinations: (MoveDestination & { unanswered?: true })[];
    });

/**
 * Whether a started task moves to `to` with the first mate, as its own move
 * options read it, and otherwise why not: worded from the refusal's saved
 * fact in the language this home speaks now, since the Ready list shows it as
 * read (docs/devices.md, "The Ready list"). A task movable anywhere but `to`
 * stays too, because only `to` takes the first mate.
 */
export function taskMoveRefusal(
  handle: string,
  options: TaskMoveOptions,
  to: string,
): Pick<LocalTask, "movable" | "refusal" | "unanswered"> {
  if (!options.ok) return { movable: false, refusal: wordedLine(options) };
  const destination = options.destinations.find((each) => each.id === to);
  if (destination && !destination.unavailable) return { movable: true };
  return {
    movable: false,
    refusal: m.crewmateMoveCannot({
      task: handle,
      reason: destination?.unavailable
        ? wordedLine({ text: destination.unavailable, said: destination.unavailableSaid })
        : HOME_MOVE_WORDS.cannotTake(),
    }),
    ...(destination?.unanswered ? { unanswered: true as const } : {}),
  };
}
