import { type CoreInvokeChannel, PROTOCOL_VERSION, parseInvokeRequest } from "@shared/ipc";
import { expect, it } from "vitest";
import { refusedForOlderHome } from "./olderHomeRefusal";

/**
 * Outside issue #2030 and docs/view.md, "A sign-in that returns to the first
 * mate's computer": a return the browser brings back, at any length up to
 * 16,384 characters, is either sent to a first mate whose version takes it or
 * refused here in words that name the computer to update. None is sent only
 * to be refused there.
 */
const CHANNEL: CoreInvokeChannel = "inf:integrations:sign-in-return";
const LONGEST = 16_384;
/** What a first mate from before the change takes, fixed by the versions already out. */
const LONGEST_BEFORE = 4_096;

it("sends a first mate only a return its version takes, at every length up to 16,384", () => {
  const wrong: string[] = [];
  const longest = `/callback?code=${"c".repeat(LONGEST)}`;
  for (const homeChanges of [[], ["long-sign-in-returns"]])
    for (let length = 1; length <= LONGEST; length++) {
      const args = [{ id: "return-1", address: longest.slice(0, length) }];
      const takes = homeChanges.length > 0 || length <= LONGEST_BEFORE;
      let refusal: string | null = null;
      try {
        refusedForOlderHome(
          CHANNEL,
          args,
          { homeVersion: PROTOCOL_VERSION, homeChanges },
          () => "Mac mini",
        );
        // What this version of the first mate's computer checks as the return arrives.
        parseInvokeRequest(CHANNEL, args);
      } catch (error) {
        refusal = (error as Error).message;
      }
      const right = takes
        ? refusal === null
        : refusal?.includes("on Mac mini. Update Infinitary there, then connect again") === true;
      if (!right) wrong.push(`${length} to ${homeChanges[0] ?? "an older one"}: ${refusal}`);
    }
  expect(wrong.slice(0, 3)).toEqual([]);
});
