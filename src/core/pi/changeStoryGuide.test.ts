import { changePresentationDraftSchema } from "@shared/changePresentation";
import { expect, it } from "vitest";
import {
  buildCrewmateSystemPrompt,
  type CrewmateProcedureFacts,
  changeStoryGuide,
} from "./piResources";

// Intent: INF-15990's approved plan, "One story, one report": the one command a builder ends a
// change with "is written out in its instructions, so it reads no help first". INF-21966's
// approved plan widened it: "the command out for every task with a change, adding a required card
// section or validation rows where this task needs them", Careful included.

const prompt = (procedure?: CrewmateProcedureFacts) =>
  buildCrewmateSystemPrompt("claude", true, true, procedure);

it("writes the command out for all work with a change to merge, and for no other", () => {
  const told = (["direct-pr", "queue-pr", "local-only", "none"] as const).flatMap((delivery) =>
    (["standard", "quick", "none", "reviewed"] as const)
      .filter((rigor) => prompt({ delivery, rigor }).includes("ENDING A CHANGE"))
      .map((rigor) => `${delivery} ${rigor}`),
  );
  expect(told).toEqual([
    "direct-pr standard",
    "direct-pr quick",
    "direct-pr none",
    "direct-pr reviewed",
    "queue-pr standard",
    "queue-pr quick",
    "queue-pr none",
    "queue-pr reviewed",
    "local-only standard",
    "local-only quick",
    "local-only none",
    "local-only reviewed",
  ]);
  expect(prompt()).toContain("ENDING A CHANGE");
});

const ORDINARY = [
  "title",
  "why",
  "whatChanged",
  "before",
  "after",
  "noPicture",
  "checked",
  "verification",
  "risk",
  "unfinished",
];
it.each([
  ["ordinary work", {}, ORDINARY],
  ["Careful work", { rigor: "reviewed" }, [...ORDINARY, "validationRows"]],
  [
    "work whose runbooks ask for a section",
    { rigor: "standard", sectionAsks: [["tide-check", "tide-check-none"]] },
    [...ORDINARY, "sections"],
  ],
  [
    "Careful work whose runbooks ask for a section",
    { rigor: "reviewed", sectionAsks: [["tide-check"]] },
    [...ORDINARY, "validationRows", "sections"],
  ],
] satisfies [string, Partial<CrewmateProcedureFacts>, string[]][])(
  "writes out a story the call takes for %s, with the parts it needs",
  (_, procedure: Partial<CrewmateProcedureFacts>, parts) => {
    const story = /<<'STORY'\n([\s\S]*?)\nSTORY\n/.exec(changeStoryGuide(procedure))?.[1] ?? "";
    // Where any one of several ids answers, the command names them all for its writer to pick from.
    expect(story.includes('"tide-check or tide-check-none"')).toBe(
      procedure.sectionAsks?.[0]?.length === 2,
    );
    const picked = story.replace(" or tide-check-none", "");
    const read = changePresentationDraftSchema.safeParse(JSON.parse(picked));
    expect(read.error).toBeUndefined();
    expect(Object.keys(read.data ?? {}).sort()).toEqual([...parts].sort());
  },
);

// INF-21966's approved plan: "older homes keep working", and so do older computers, whose app
// refuses the written-out story for the fields it leaves out.
it("sends a crewmate on an older computer to that computer's own help, with what its task needs", () => {
  const told = prompt({
    delivery: "queue-pr",
    rigor: "reviewed",
    olderStory: true,
    sectionAsks: [["tide-check", "tide-check-none"]],
  });
  expect(told).toContain("ENDING A CHANGE");
  expect(told).toContain("infinitary-change-axi prepare --help --full");
  expect(told).toContain("Give validationRows one row for each scenario you recorded");
  expect(told).toContain("for tide-check or tide-check-none,");
  expect(told).not.toContain("<<'STORY'");
  expect(told).not.toContain("The app reads the versions");
});
