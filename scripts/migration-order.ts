/**
 * The order of the saved database's migrations that have a file of their own
 * (src/core/storage/migration-steps/README.md). A saved database records a
 * step by its place in the list, so a step on main may never move: a new one
 * placed before it would be skipped on every database that ran the old order.
 *
 *   node scripts/migration-order.ts           exits 1 naming each step out of place
 *   node scripts/migration-order.ts --write   writes the generated order
 *
 * Main's order is read at RELEASED_MIGRATIONS_AT, at CHANGE_BASE, or where the
 * branch left main. A merge batch must follow main's newest order, not the one
 * it left, so batch-checks.yml fetches main and names it in
 * RELEASED_MIGRATIONS_AT, and a named commit that cannot be read fails.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { baseRef } from "./check-changed.ts";
import { printErrors } from "./github-errors.ts";
import { nextOrder, ORDER_FILE, orderIn, orderText, STEPS_FOLDER, stepsIn, WRITE_ORDER } from "./migration-list.ts";

export const LIST_FILE = "src/core/storage/migrations.ts";

/** Each hyphenated word starts with a letter, so two file names never give one import name. */
const STEP_NAME = /^[a-z][a-z0-9]*(-[a-z][a-z0-9]*)*$/;

/** The entries of the `MIGRATIONS` list as written, without the comments between them. */
export function listEntries(text: string): string[] {
  const source = ts.createSourceFile(LIST_FILE, text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations)
      if (name.getText(source) === "MIGRATIONS" && initializer && ts.isArrayLiteralExpression(initializer))
        return initializer.elements.map((element) => element.getText(source));
  }
  throw new Error(`${LIST_FILE}: no MIGRATIONS list to read`);
}

const SPREAD = "...MIGRATION_STEPS";

/** Each way the list in migrations.ts would move a number, against main's list. */
export function listProblems(entries: readonly string[], released: readonly string[]): string[] {
  if (entries.indexOf(SPREAD) !== entries.length - 1)
    return [`${LIST_FILE}: ${SPREAD} is the last entry of MIGRATIONS, so every step in ${STEPS_FOLDER}/ comes after the list`];
  // Main's list from before the folder still took entries of its own.
  if (!released.includes(SPREAD)) return [];
  if (entries.length !== released.length)
    return [
      `${LIST_FILE}: MIGRATIONS holds ${entries.length - 1} entries of its own and main's holds ${released.length - 1}; the list takes none and loses none, so put a new migration in a file in ${STEPS_FOLDER}/ (its README.md says how)`,
    ];
  // An entry reworded in place, such as a renamed function, keeps its number.
  const moved = entries.findIndex(
    (entry, at) => entry !== released[at] && (released.includes(entry) || entries.includes(released[at] as string)),
  );
  return moved < 0 ? [] : [`${LIST_FILE}: entry ${moved + 1} of MIGRATIONS is not where main has it; put it back`];
}

/** Each problem with the committed order, against main's and the folder's steps. */
export function orderProblems(
  released: readonly string[],
  current: readonly string[],
  steps: readonly string[],
): string[] {
  const problems: string[] = [];
  for (const name of steps)
    if (!STEP_NAME.test(name))
      problems.push(`${STEPS_FOLDER}/${name}.ts: name a step in lowercase words joined by hyphens, each starting with a letter`);
  for (const name of released)
    if (!steps.includes(name))
      problems.push(`${STEPS_FOLDER}/${name}.ts is on main and gone here; put it back, or bring main in, since databases have run it`);
  if (problems.length) return problems;
  if (released.some((name, at) => current[at] !== name))
    problems.push(`${ORDER_FILE}: main's steps no longer come first in main's order; run ${WRITE_ORDER}`);
  else if (current.length !== steps.length || steps.some((name) => !current.includes(name)))
    problems.push(`${ORDER_FILE}: does not name each file in ${STEPS_FOLDER}/ once; run ${WRITE_ORDER}`);
  return problems;
}

function main(): number {
  const root = process.cwd();
  const named = process.env.RELEASED_MIGRATIONS_AT;
  const base = named || process.env.CHANGE_BASE || baseRef(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // Refuses a commit that is not here, which `ls-tree` below would otherwise report as a missing file.
  git("rev-parse", "--verify", "--quiet", `${base}^{commit}`);
  const at = (path: string) => (git("ls-tree", "--name-only", base, "--", path) ? git("show", `${base}:${path}`) : undefined);
  const here = (path: string) => readFileSync(resolve(root, path), "utf8");

  const released = orderIn(at(ORDER_FILE) ?? "");
  const releasedList = at(LIST_FILE);
  const steps = stepsIn(root);
  const current = existsSync(resolve(root, ORDER_FILE)) ? orderIn(here(ORDER_FILE)) : [];
  const write = process.argv.includes("--write");
  const order = write ? nextOrder(released, current, steps) : current;
  const problems = [
    ...listProblems(listEntries(here(LIST_FILE)), releasedList === undefined ? [] : listEntries(releasedList)),
    ...orderProblems(released, order, steps),
  ];
  if (!write && !problems.length && here(ORDER_FILE) !== orderText(order))
    problems.push(`${ORDER_FILE}: edited by hand; run ${WRITE_ORDER}`);
  if (problems.length) {
    printErrors(problems, { title: "Migration order" });
    return 1;
  }
  if (write) writeFileSync(resolve(root, ORDER_FILE), orderText(order));
  console.log(`migration order: ${order.length} step(s) with a file of their own, ${released.length} of them at ${named ? "main" : "the base"}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
