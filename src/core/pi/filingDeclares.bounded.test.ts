/**
 * Bounded check of the rule from outside report #3364, whose task was told
 * only in words to post nothing and wrote to its project with no card: the
 * first mate files or starts work only when something typed says what the
 * work delivers. That is the read-only or operation constraint, a change
 * kind, work in the project's own folder, or a fact that settles it
 * elsewhere: a review, an outside action, the first mate's own work or a
 * panel. Words never do, `unclear` is no kind, and an answer kind needs its
 * constraint (#401).
 *
 * Every kind a filing can name times every constraint set below times every
 * such fact each tool takes runs through the two real filing tools.
 */
import { describe, expect, it, vi } from "vitest";
import { type CrewDelegate, createCrewTools } from "./crewTools";
import { createTaskTools, type TaskToolsDelegate } from "./taskTools";
import { piToolsOf } from "./toolSpec";

const KINDS = {
  none: [undefined, "unclear"],
  answer: ["plan", "research", "retrieval", "reproduce"],
  change: ["implement", "fix", "chore"],
};
const TOLD_IN_WORDS = { kind: "free", text: "Post or change nothing without the person's choice." };
const CONSTRAINTS = {
  unmarked: [[], [TOLD_IN_WORDS], [{ kind: "tests-required" }, { kind: "minimal-diff" }]],
  marked: [
    [{ kind: "read-only" }],
    [{ kind: "operation" }],
    [TOLD_IN_WORDS, { kind: "read-only" }],
  ],
};

type Params = Record<string, unknown>;
const TOOLS = {
  spawn_crewmate: {
    facts: { review_of: "INF-7", in_folder: true, personal_ui: true },
    // The shape group holds what personal_ui stands beside.
    file: (base: Params, kind: string | undefined, fact: Params) => {
      const { personal_ui, ...shape } = fact;
      return {
        ...base,
        ...(personal_ui ? { personal_ui } : {}),
        shape: { ...(kind ? { kind } : {}), ...shape },
      };
    },
  },
  create_task: {
    facts: { side_effect: true, doer: "firstmate" },
    file: (base: Params, kind: string | undefined, fact: Params) => ({
      ...base,
      ...(kind ? { kind } : {}),
      ...fact,
    }),
  },
};

/** Files `params` through the real tool; whether the host was asked to start or plan it, and the answer. */
async function filing(name: keyof typeof TOOLS, params: Params) {
  const started = vi.fn(async () => ({ taskId: "ab12cd34", crewmate: "starting" }));
  const planned = vi.fn(() => ({ taskId: "ab12cd34", key: "SCR-3", text: "Planned SCR-3" }));
  const specs =
    name === "spawn_crewmate"
      ? createCrewTools({ commission: started, isCaptainTurn: () => true } as never as CrewDelegate)
      : createTaskTools({ plan: planned } as never as TaskToolsDelegate);
  const tool = piToolsOf(specs).find((one) => one.name === name);
  if (!tool) throw new Error(`${name} is not served`);
  const answer = await (
    tool.execute as unknown as (
      id: string,
      params: Params,
    ) => Promise<{ content: { text: string }[] }>
  )("t1", params);
  return {
    filed: started.mock.calls.length + planned.mock.calls.length === 1,
    text: answer.content[0]?.text ?? "",
  };
}

describe("a filing says in a typed field what its work delivers", () => {
  it.each(Object.keys(TOOLS) as (keyof typeof TOOLS)[])(
    "%s files work with a mark, a change kind or a fact that settles it, and refuses the rest",
    async (name) => {
      const { facts, file } = TOOLS[name];
      const eachFact: Params[] = [{}, ...Object.entries(facts).map(([key, on]) => ({ [key]: on }))];
      let cases = 0;
      for (const [sort, kinds] of Object.entries(KINDS))
        for (const kind of kinds)
          for (const [mark, sets] of Object.entries(CONSTRAINTS))
            for (const constraints of sets)
              for (const fact of eachFact) {
                const base = {
                  title: "Review the meter change",
                  goal: "Review pull request 1. Post or change nothing.",
                  user_words: "look at that change and tell me what you think",
                  ...(constraints.length ? { constraints } : {}),
                };
                const label = JSON.stringify({ name, kind, constraints, fact });
                const { filed, text } = await filing(name, file(base, kind, fact));
                const declared =
                  mark === "marked" ||
                  "in_folder" in fact ||
                  sort === "change" ||
                  (sort === "none" && Object.keys(fact).length > 0);
                expect(filed, `${label} ${text}`).toBe(declared);
                // The refusal names each way that passes.
                if (!declared) {
                  expect(text, label).toContain("read-only constraint");
                  expect(text, label).toContain("implement, fix or chore");
                }
                cases++;
              }
      expect(cases).toBe(9 * 6 * eachFact.length);
    },
  );
});
