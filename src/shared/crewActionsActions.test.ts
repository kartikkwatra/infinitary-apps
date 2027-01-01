import { expect, it } from "vitest";
import { crewActionsLines } from "./crewActionsActions";

// INF-23979's finding changed-program-words: the first mate says which hooks
// stop their calls, and never that a hook whose program changed still runs.
it("tells the first mate which turned-on hook stops its calls", () => {
  const row = (state: string, stops: object) => ({
    hook: { source: "user", event: "PreToolUse", matcher: "Bash", command: "~/bin/node guard.js" },
    state,
    ...stops,
  });
  const value = crewActionsLines.hooks.readValue({
    enabled: true,
    rows: [row("on", {}), row("changed", { stopsCalls: true })],
    written: [],
  });
  expect(value.hooks.map(({ state, ...hook }) => [state, "stopsCalls" in hook])).toEqual([
    ["on", false],
    ["changed", true],
  ]);
});
