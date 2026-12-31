import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unitFiles, VITEST_FILE } from "./unit-files.ts";

/**
 * What a held batch's focused request names (docs/testing/first-repair.md), read before the version's packages
 * install, so a refused request runs none of its code. It imports only modules plain Node loads with no package.
 *
 *   node scripts/focused-files.ts --root <checkout> --version <full commit> --files "<file> <file>"
 */

/** More files than this is a sweep, which the batch's own run already is. */
const MOST_FILES = 8;
const JOURNEY = /^(?:tests\/e2e\/)?[^/]+\.spec\.ts$/;

/** The files a request names, or why it is refused: one refused file refuses the whole request. */
export function focusedFiles(named: string, root: string): { files: string[]; refused: string[] } {
  const asked = [...new Set(named.split(/\s+/).filter(Boolean))];
  if (asked.length === 0)
    return {
      files: [],
      refused: ["Name at least one unit test file by its path from the project's root."],
    };
  if (asked.length > MOST_FILES)
    return {
      files: [],
      refused: [
        `A request names at most ${MOST_FILES} unit test files, and this one names ${asked.length}.`,
      ],
    };
  // Vitest reads a name as a filter, so only a path the version's own list holds reaches it.
  const held = new Set(unitFiles(root));
  const refused = asked.flatMap((file) => {
    if (JOURNEY.test(file))
      return [`${JSON.stringify(file)} is a journey: request journeys.yml with it.`];
    return VITEST_FILE.test(file) && held.has(file)
      ? []
      : [`${JSON.stringify(file)} is no unit test file of this version.`];
  });
  return { files: refused.length > 0 ? [] : asked, refused };
}

/** The request a command line names, or undefined once each reason it is refused is written as an error. */
export function readRequest(
  args: readonly string[],
): { root: string; version: string; files: string[] } | undefined {
  const value = (flag: string) => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? "") : "");
  const root = resolve(value("--root"));
  const version = value("--version");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const { files, refused } = focusedFiles(value("--files"), root);
  if (head !== version)
    refused.push(`The checkout holds ${head}, not the requested ${version || "version"}.`);
  if (refused.length === 0) return { root, version, files };
  refuse(refused);
  return undefined;
}

export function refuse(reasons: readonly string[]): void {
  for (const why of reasons) console.log(`::error title=Focused request refused::${why}`);
  process.exitCode = 1;
}

// By its real path: through a linked folder the check would end having checked nothing, and pass.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const request = readRequest(process.argv.slice(2));
  if (request) console.log(`${request.version} holds ${request.files.join(" ")}`);
}
