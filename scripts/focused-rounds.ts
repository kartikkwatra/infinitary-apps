import { spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readRequest, refuse } from "./focused-files.ts";
import { endHistoryAtHead, linuxCannotProve, REPEATS, runEditedRounds } from "./unit-repeats.ts";

/**
 * A held batch's focused check (docs/testing/first-repair.md): ci.yml's `focused_files` request runs the unit test
 * files a repair names on the exact commit it names. It runs from the request's own scripts on that version's
 * checkout, so the version's own settings and limits apply.
 *
 *   node scripts/focused-rounds.ts --root <checkout> --version <full commit> --files "<file> <file>"
 */

export type FocusedResult = { file: string; passed: boolean };

/**
 * Each file's rounds apart from the others', so one that fails hides no later one and every file has its own answer.
 * A file passes by the rule an edited one passes by (`runEditedRounds`).
 */
export function runFocused(
  files: readonly string[],
  run: Parameters<typeof runEditedRounds>[1],
  report: (lines: string[]) => void,
  root: string,
): FocusedResult[] {
  return files.map((file) => {
    report([`Focused test file: ${file}`]);
    return { file, passed: runEditedRounds([file], run, report, root) === 0 };
  });
}

export function focusedSummary(version: string, results: readonly FocusedResult[]): string[] {
  return [
    `Tested version: ${version}`,
    "",
    ...results.map(({ file, passed }) =>
      passed ? `- \`${file}\`: passed ${REPEATS} of ${REPEATS} rounds` : `- \`${file}\`: did not pass`,
    ),
    "",
    "Diagnostic only: this stands for no check of a batch or of a change.",
  ];
}

function main(): void {
  const request = readRequest(process.argv.slice(2));
  if (!request) return;
  const { root, version, files } = request;
  const elsewhere = files.flatMap((file) => {
    const why = linuxCannotProve(file, root);
    return why ? [`${file} proves nothing here: ${why}.`] : [];
  });
  if (elsewhere.length > 0) return refuse(elsewhere);
  endHistoryAtHead(root);
  const results = runFocused(
    files,
    (command) => spawnSync("pnpm", command, { cwd: root, stdio: "inherit" }).status,
    (lines) => console.log(lines.join("\n")),
    root,
  );
  const summary = focusedSummary(version, results);
  console.log(summary.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Focused test files\n\n${summary.join("\n")}\n`,
    );
  if (results.some(({ passed }) => !passed)) process.exitCode = 1;
}

// By its real path: through a linked folder the check would end having checked nothing, and pass.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
