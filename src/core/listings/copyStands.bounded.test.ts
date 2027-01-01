import { expect, it } from "vitest";
import { copyStands, sideChange } from "./copyStands";

/**
 * Rule (the approved plan for linked copies: "an item is in step exactly when
 * neither copy differs from its saved state"), over every pair of copies of up
 * to two files with two contents each, saved and now, and each one unread:
 * ten states a side, ten thousand cases.
 */

/** Each file's content in one state, or a dot where the state has no such file; null for a state nobody could read. */
const STATES = ["..", ".a", ".b", "a.", "aa", "ab", "b.", "ba", "bb", null] as const;
type State = (typeof STATES)[number];

const files = (state: State) =>
  state === null
    ? null
    : Object.fromEntries(
        ["panel.tsx", "manifest.json"].flatMap((path, at) =>
          state[at] === "." ? [] : [[path, String(state[at])]],
        ),
      );

it("says in step exactly when neither copy differs from its saved state, and unread when one is unknown", () => {
  const said = new Map<string, number>();
  for (const ownWas of STATES)
    for (const ownNow of STATES)
      for (const sharedWas of STATES)
        for (const sharedNow of STATES) {
          const stands = copyStands(
            sideChange(files(ownWas), files(ownNow)),
            sideChange(files(sharedWas), files(sharedNow)),
          );
          const unknown = [ownWas, ownNow, sharedWas, sharedNow].includes(null);
          const expected = unknown
            ? "unread"
            : ownWas === ownNow
              ? sharedWas === sharedNow
                ? "in-step"
                : "theirs"
              : sharedWas === sharedNow
                ? "yours"
                : "both";
          if (stands !== expected)
            expect.fail(
              `${ownWas} ${ownNow} ${sharedWas} ${sharedNow}: ${stands}, not ${expected}`,
            );
          said.set(stands, (said.get(stands) ?? 0) + 1);
        }
  // Nine readable states a side: 81 pairs, 9 of them the same twice.
  expect(Object.fromEntries(said)).toEqual({
    "in-step": 9 * 9,
    yours: 72 * 9,
    theirs: 9 * 72,
    both: 72 * 72,
    unread: 10_000 - 81 * 81,
  });
});
