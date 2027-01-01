import { describe, expect, it } from "vitest";
import { panelSamplesSchema, sampleIntegration, sampleRead } from "./panelPreview";

// The approved plan for a picture of every shared panel: "the panel draws only those" made-up answers.
const samples = panelSamplesSchema.parse({
  reads: [
    { read: "tasks.board", answer: "any" },
    { read: "tasks.board", args: { project: "atlas", status: "open" }, answer: "open" },
    { read: "usage.today", args: {}, answer: null },
  ],
  integrations: [
    { name: "Linear", action: "list_issues", input: { team: "ops" }, answer: { text: "[]" } },
  ],
});

describe("what a preview answers", () => {
  it("gives the exact ask's sample first, then the one for every ask, and nothing otherwise", () => {
    expect(sampleRead(samples, "tasks.board", { status: "open", project: "atlas" })).toMatchObject({
      answer: "open",
    });
    expect(sampleRead(samples, "tasks.board", { project: "other" })).toMatchObject({
      answer: "any",
    });
    expect(sampleRead(samples, "usage.today", undefined)).toMatchObject({ answer: null });
    expect(sampleRead(samples, "usage.today", { day: 1 })).toBeUndefined();
    expect(sampleRead(samples, "projects.list", {})).toBeUndefined();
  });

  it("refuses an integration's call no sample answers", () => {
    const call = (team: string) =>
      sampleIntegration(samples, {
        op: "call",
        name: "Linear",
        action: "list_issues",
        input: { team },
      });
    expect(call("ops")).toMatchObject({ answered: true, answer: { text: "[]" } });
    expect(call("design")).toMatchObject({ answered: false, answer: { refused: "refused" } });
  });
});
