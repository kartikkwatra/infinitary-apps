import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { focusedFiles } from "../scripts/focused-files.ts";
import { focusedSummary, runFocused } from "../scripts/focused-rounds.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

// INF-24281, from the approved plan of batch #3739's incident: a held batch's repair runs "only validated test paths"
// on one exact version and checks "that each named file actually ran". That batch held again on two unit test files an
// earlier report had already named; these are those two (docs/testing/first-repair.md).
const root = resolve(import.meta.dirname, "..");
const refusal = "src/core/orchestrator/firstmateRefusedModel.bounded.test.ts";
const account = "src/core/orchestrator/accountStops.bounded.test.ts";

describe("the test files a focused request names", () => {
  const version = scratchDir("infinitary-focused-files-");
  for (const file of [refusal, account, "src/core/orchestrator/orchestrator.ts"]) {
    mkdirSync(dirname(join(version, file)), { recursive: true });
    writeFileSync(join(version, file), "");
  }
  mkdirSync(join(version, "tests/e2e"), { recursive: true });
  writeFileSync(join(version, "tests/e2e/plan-critique.spec.ts"), "");

  it("takes each named file once, in the order named", () => {
    expect(focusedFiles(` ${account}\n${refusal} ${account} `, version)).toEqual({
      files: [account, refusal],
      refused: [],
    });
  });

  it.each([
    ["nothing", "  ", /at least one/],
    ["a file the version does not hold", "src/core/orchestrator/gone.test.ts", /no unit test file/],
    ["a source file", "src/core/orchestrator/orchestrator.ts", /no unit test file/],
    ["a folder, which would run every file in it", "src/core/orchestrator", /no unit test file/],
    ["part of a name, which Vitest would match", "accountStops.bounded.test.ts", /no unit test/],
    ["another way to write a held path", `src/../${account}`, /no unit test file/],
    ["an option", "--update", /no unit test file/],
    ["shell words", `${account};id`, /no unit test file/],
    ["a journey by its path", "tests/e2e/plan-critique.spec.ts", /journeys\.yml/],
    ["a journey by its name", "plan-critique.spec.ts", /journeys\.yml/],
  ])("refuses %s, and with it the held file named beside it", (_case, named, words) => {
    for (const request of [named, ...(named.trim() ? [`${refusal} ${named}`] : [])]) {
      const { files, refused } = focusedFiles(request, version);
      expect(files, request).toEqual([]);
      expect(refused, request).toHaveLength(1);
      expect(refused[0], request).toMatch(words);
    }
  });

  it("takes eight files and refuses nine as a sweep", () => {
    const names = Array.from({ length: 9 }, (_, index) => `src/shared/part${index}.test.ts`);
    mkdirSync(join(version, "src/shared"), { recursive: true });
    for (const file of names) writeFileSync(join(version, file), "");
    expect(focusedFiles(names.slice(0, 8).join(" "), version).files).toEqual(names.slice(0, 8));
    expect(focusedFiles(names.join(" "), version)).toEqual({
      files: [],
      refused: ["A request names at most 8 unit test files, and this one names 9."],
    });
  });
});

describe("a focused request's rounds", () => {
  // How one round of one file can end, as Vitest's report and exit status tell it.
  const ENDS = ["passed", "failed", "interrupted", "missing", "skipped", "near its limit"] as const;
  type End = (typeof ENDS)[number];
  const sequences = ENDS.flatMap((a) => ENDS.flatMap((b) => ENDS.map((c) => [a, b, c] as End[])));

  /** Runs the files through the real runner, with a stand-in for Vitest that ends each round as told. */
  const focused = (ends: Record<string, End[]>) => {
    const left = Object.fromEntries(Object.entries(ends).map(([file, each]) => [file, [...each]]));
    const ran: string[] = [];
    const results = runFocused(
      Object.keys(ends),
      (args, report) => {
        const file = args.at(-1) ?? "";
        ran.push(file);
        const end = left[file]?.shift();
        if (end === "interrupted") return null;
        const usedMs = end === "near its limit" ? 4_900 : 1_000;
        const assertion = {
          status: end === "failed" || end === "skipped" ? end : "passed",
          fullName: "a case",
          meta: { infinitaryLimitUse: { usedMs, limitMs: 5_000 } },
        };
        const testResults =
          end === "missing" ? [] : [{ name: join(root, file), assertionResults: [assertion] }];
        writeFileSync(report, JSON.stringify({ testResults }));
        return end === "failed" ? 1 : 0;
      },
      () => {},
      root,
    );
    return { results, ran };
  };

  // Written from the rule, not the runner: every round ran the file without a failure, a case of it passed from the
  // first round, and no round came near a time limit.
  const passes = (ends: End[]) =>
    ends[0] === "passed" && ends.every((end) => end === "passed" || end === "skipped");

  // Bounded check: every way three rounds of one file can end, 216 in all.
  it("passes a file only when it ran and passed, whatever ends its rounds", () => {
    expect(sequences).toHaveLength(216);
    for (const ends of sequences)
      expect(focused({ [refusal]: ends }).results, JSON.stringify(ends)).toEqual([
        { file: refusal, passed: passes(ends) },
      ]);
  });

  // Bounded check: every pair of ways two files' first bad round can end, in both orders, 256 in all. Batch #3739's
  // second hold showed one file's failure, and its third the other's.
  it("gives each file its own answer, whatever the file before it did", () => {
    const bad = ENDS.filter((end) => end !== "passed");
    const ways: End[][] = [
      ["passed", "passed", "passed"],
      ...bad.flatMap((end) =>
        [0, 1, 2].map((at) => [0, 1, 2].map((round): End => (round === at ? end : "passed"))),
      ),
    ];
    let cases = 0;
    for (const first of ways)
      for (const second of ways) {
        cases += 1;
        const { results, ran } = focused({ [refusal]: first, [account]: second });
        const at = JSON.stringify({ first, second });
        expect(results, at).toEqual([
          { file: refusal, passed: passes(first) },
          { file: account, passed: passes(second) },
        ]);
        expect(new Set(ran), at).toEqual(new Set([refusal, account]));
      }
    expect(cases).toBe(256);
  });

  it("names the tested version and each file's answer, and claims no check", () => {
    const version = "23eb811f431022407899972b248cb2020e59c0fb";
    const { results } = focused({
      [refusal]: ["failed"],
      [account]: ["passed", "passed", "passed"],
    });
    expect(focusedSummary(version, results)).toEqual([
      `Tested version: ${version}`,
      "",
      `- \`${refusal}\`: did not pass`,
      `- \`${account}\`: passed 3 of 3 rounds`,
      "",
      "Diagnostic only: this stands for no check of a batch or of a change.",
    ]);
  });
});
