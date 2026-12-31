// INF-20745: a crewmate sent its full report and then a one-sentence
// correction in the same turn, and its outcome and reports field held only
// the correction. A task built on that answer started from the correction
// alone and missed the findings.
import { describe, expect, it, vi } from "vitest";
import { fakeClockEachTest, setup, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { JOINED_REPORT_RECEIPT } from "./reportIntake";

fakeClockEachTest();

const FULL = "Found 33 posts; the table of what each needs follows. Row 1 asks for a version.";
const CORRECTION = "Correction: row 1 already names its version.";

describe("two reports in one turn", () => {
  it("keeps both in the order sent in the outcome and the reports field, with the newest call's summary and declarations", async () => {
    const { supervisor, crewSpecs, crewSessions, tasks } = setup({});
    const { taskId } = await supervisor.intake.commission({
      title: "Count the feedback posts",
      intent: { goal: "count the posts", userWords: "count them" },
    });
    await vi.waitFor(() => expect(crewSpecs).toHaveLength(1));
    const key = tasks.get(taskId)?.key ?? "";
    const tools = toolsOf(crewSpecs);
    const answer = async (call: string, input: Record<string, unknown>) =>
      (await tools.get("report")?.execute(call, input))?.content[0]?.text ?? "";

    const first = await answer("call-1", { text: FULL, summary: "Counted the posts." });
    expect(first).not.toContain(JOINED_REPORT_RECEIPT);
    const second = await answer("call-2", {
      text: CORRECTION,
      summary: "Corrected row 1.",
      finished: true,
    });
    expect(second).toContain(JOINED_REPORT_RECEIPT);

    crewSessions[0]?.emit({ type: "turn_end", taskId });
    crewSessions[0]?.settle();
    await vi.waitFor(() => expect(tasks.get(taskId)?.outcome).toBeTruthy());

    const record = tasks.get(taskId);
    expect(record?.outcome).toBe(`${FULL}\n\n${CORRECTION}`);
    expect(record?.outcomeSummary).toBe("Corrected row 1.");
    expect(record?.delivery?.finishedAt).toBeDefined();

    const read = await tools.get("tasks")?.execute("call-3", { key, field: "reports" });
    const page = read?.content[0]?.text ?? "";
    const reports = JSON.parse(page.slice(page.indexOf("\n") + 1));
    expect(reports).toHaveLength(1);
    expect(reports[0].text).toBe(`${FULL}\n\n${CORRECTION}`);
  });
});
