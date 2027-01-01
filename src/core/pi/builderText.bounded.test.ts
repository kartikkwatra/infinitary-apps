import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { isBuilder } from "../../shared/builder";
import { rigorSchema } from "../../shared/rigor";
import { workKindSchema } from "../../shared/routingPolicy";
import { crewRunbookText, Runbooks } from "../runbooks/runbooks";
import {
  buildCrewmateSystemPrompt,
  type CrewmateBackend,
  type CrewmateProcedureFacts,
} from "./piResources";

// Formal verification (bounded checks), from the captain's words "these changes should be
// consistent across all crewmates not just claude" and the approved plan's part 1: a builder gets
// the short text and every other crewmate keeps today's, how a change ends stays word for word,
// and each shortened runbook keeps its switch and a person's own copy. The protected sentences are
// checked over the same cases in tests/crewmate-fixed-context.test.ts, which owns that list.
// Not reached: whether a model follows the words.

const DELIVERIES = ["direct-pr", "queue-pr", "local-only", "none"] as const;
const RIGORS = [...rigorSchema.options, "none"] as const;
const BACKENDS: (CrewmateBackend | undefined)[] = [undefined, "pi", "claude", "antigravity"];
const EITHER = [false, true] as const;

it("takes a crewmate that changes a project for a builder, and no other", () => {
  const builders: string[] = [];
  let cases = 0;
  for (const kind of [undefined, ...workKindSchema.options])
    for (const place of ["project", "personal", "none"] as const)
      for (const delivery of DELIVERIES)
        for (const sideEffect of EITHER)
          for (const reader of EITHER) {
            cases++;
            if (isBuilder({ kind, place, delivery, sideEffect, reader }))
              builders.push(
                [kind, place, delivery, sideEffect && "acts outside", reader && "reads"]
                  .filter(Boolean)
                  .join(" "),
              );
          }
  expect(builders).toEqual([
    "implement project direct-pr",
    "implement project queue-pr",
    "implement project local-only",
    "fix project direct-pr",
    "fix project queue-pr",
    "fix project local-only",
    "chore project direct-pr",
    "chore project queue-pr",
    "chore project local-only",
  ]);
  // 10 kinds, one of them unrecorded, 3 places, 4 deliveries, and 2 each of outside work and reading.
  expect(cases).toBe(10 * 3 * 4 * 2 * 2);
});

const root = join(__dirname, "../../../resources/runbooks");

/** Runbooks over the real bundle, its switches kept in memory. */
function booksWith(off: readonly string[] = [], personal?: string): Runbooks {
  let states: Record<string, boolean> = {};
  const settings = {
    getRunbookStates: () => states,
    setRunbookStates: (next: Record<string, boolean>) => {
      states = next;
    },
  };
  const books = new Runbooks(root, settings, () => [], personal);
  for (const id of off) books.set(id, false);
  return books;
}

function promptOf(
  backend: CrewmateBackend | undefined,
  procedure: CrewmateProcedureFacts,
  setup: { workBranch?: string; books?: Runbooks },
): string {
  const served = setup.books?.crew({
    kind: "implement",
    place: "project",
    delivery: procedure.delivery,
    care: procedure.rigor,
    backend: backend ?? "",
    project: "meterlab",
    builder: procedure.builder === true,
  });
  return buildCrewmateSystemPrompt(
    backend,
    true,
    true,
    procedure,
    { workers: [] },
    true,
    true,
    served && crewRunbookText(served),
    "use",
    true,
    { name: "English (en)" },
    setup.workBranch,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    true,
  );
}

/** How a change ends, by the first and last words of its passage. */
const ENDING = /ENDING A CHANGE [\s\S]*? only when the change needs them, by [^\n]*story rules\./;

it("ends a builder's change by the same words as every other crewmate's, in every case", () => {
  const bundled = booksWith();
  const differs: string[] = [];
  let cases = 0;
  for (const backend of BACKENDS)
    for (const delivery of DELIVERIES.filter((each) => each !== "none"))
      for (const rigor of RIGORS)
        for (const olderStory of EITHER)
          for (const programPart of EITHER)
            for (const workBranch of [undefined, "dev"])
              for (const books of [undefined, bundled]) {
                cases++;
                const facts: CrewmateProcedureFacts = {
                  delivery,
                  rigor,
                  sectionAsks: [["tide-check"]],
                  ...(olderStory ? { olderStory: true as const } : {}),
                  ...(programPart ? { programPart: true as const } : {}),
                };
                const setup = {
                  ...(workBranch ? { workBranch } : {}),
                  ...(books ? { books } : {}),
                };
                const ending = ENDING.exec(promptOf(backend, facts, setup))?.[0];
                const short = promptOf(backend, { ...facts, builder: true }, setup);
                if (!ending || !short.includes(ending))
                  differs.push(JSON.stringify([backend, facts, workBranch, !!books]));
              }
  expect(differs).toEqual([]);
  // 4 clients, 3 deliveries, 4 care readings, and 2 each of the other four facts.
  expect(cases).toBe(4 * 3 * RIGORS.length * 2 ** 4);
});

/** Words typed from each shortened runbook: its builder's section, and the section of every other crewmate. */
const SECTIONS: Record<string, { builder: string; full: string }> = {
  testing: {
    builder: "Test only what they ask or the defect you fix, with the fewest tests",
    full: "Tests follow six words: intent, fixture, failure, layer, owner and gate.",
  },
  care: {
    builder: "Check the change once, at its final version, in one command",
    full: "Your report carries five headings in this order",
  },
  naming: {
    builder: "Where neither git log nor the project's rules say how to name a commit",
    full: "Name every commit subject and pull request title as type(scope): summary",
  },
};

it("serves a shortened runbook's section to its own reader, and nothing of one switched off or replaced", () => {
  const names = Object.keys(SECTIONS);
  const wrong: string[] = [];
  let cases = 0;
  for (let bits = 0; bits < 2 ** names.length; bits++) {
    const off = names.filter((_, at) => bits & (1 << at));
    const books = booksWith(off);
    // Quick care serves its own section to both readers.
    for (const backend of BACKENDS)
      for (const delivery of DELIVERIES)
        for (const rigor of ["standard", "reviewed"] as const)
          for (const builder of EITHER) {
            cases++;
            const text = promptOf(
              backend,
              { delivery, rigor, ...(builder ? { builder: true as const } : {}) },
              { books },
            );
            for (const [name, words] of Object.entries(SECTIONS)) {
              const own = builder ? words.builder : words.full;
              const others = builder ? words.full : words.builder;
              if (text.includes(own) === off.includes(name) || text.includes(others))
                wrong.push(JSON.stringify([name, off, backend, delivery, rigor, builder]));
            }
          }
  }
  expect(wrong).toEqual([]);
  // 8 switch settings, 4 clients, 4 deliveries, 2 care levels and 2 readers.
  expect(cases).toBe(8 * 4 * 4 * 2 * 2);
});

// A copy made before this change names no builder in its manifest, so a builder reads it whole.
it("serves a builder a person's own copy of a shortened runbook in place of the bundled one", () => {
  for (const [name, words] of Object.entries(SECTIONS)) {
    const personal = join(scratchDir("inf-builder-own-copy-"), "runbooks");
    const dir = join(personal, `my-${name}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "runbook.json"),
      JSON.stringify({
        id: `my-${name}`,
        name: `My ${name}`,
        author: "Ana",
        version: "1.0.0",
        description: "Our own rules.",
        crew: { file: "crew.md", when: { place: ["project"] } },
      }),
    );
    writeFileSync(join(dir, "crew.md"), "Run the tide tests twice before a release.\n");
    const books = booksWith([name], personal);
    books.set(`my-${name}`, true);
    const text = promptOf(
      "claude",
      { delivery: "direct-pr", rigor: "standard", builder: true },
      { books },
    );
    expect(text, name).toContain("Run the tide tests twice before a release.");
    expect(text, name).not.toContain(words.builder);
  }
});
