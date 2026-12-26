import { describe, expect, it } from "vitest";
import {
  bindDirections,
  decodeContext,
  fakeClockEachTest,
  setup,
  toolsOf,
} from "../../../tests/helpers/firstmateHarness";

/**
 * INF-14679's review: with the computer question off, or answered by a native
 * decision model, Automatic reads no hours, so a direction about where or
 * when work runs reaches only the first mate ("If you turn it off, the usual
 * rules choose, and directions reach only your first mate", INF-14670's
 * approved plan). Its context says so under the directions, and says nothing
 * while Automatic reads them or no direction stands.
 */
describe("the directions while Automatic reads no hours", () => {
  fakeClockEachTest();

  // INF-16603's plan, part 1: a computer's hours are its device-hours setting, not a pin or a policy.
  const NOTE =
    "Automatic reads no hours in these directions now, so apply one about where work runs yourself with update_task runs_on. A computer's hours are its device-hours setting, which Automatic follows: never a runs_on pin, start_policy or keep for them.";

  async function served(reads: boolean, direction: boolean): Promise<string> {
    const { agent, specs, knowledge } = setup({
      knowledge: true,
      automaticReadsHours: () => reads,
    });
    if (!knowledge) throw new Error("No knowledge.");
    bindDirections(agent, knowledge);
    await agent.converse("hello");
    if (direction)
      await toolsOf(specs)
        .get("app_change")
        ?.execute("c1", {
          action: "direction",
          value: { op: "add", id: "macbook-nights", text: "Use the MacBook only from 2 to 8 AM." },
          evidence: "the captain said so",
        });
    return String(decodeContext(agent.buildContextBlock()).directions);
  }

  it("tells the first mate to apply them itself, only then", async () => {
    const off = await served(false, true);
    expect(off).toContain("Use the MacBook only from 2 to 8 AM.");
    expect(off).toContain(NOTE);
    const on = await served(true, true);
    expect(on).toContain("Use the MacBook only from 2 to 8 AM.");
    expect(on).not.toContain(NOTE);
    expect(await served(false, false)).not.toContain(NOTE);
  });
});
