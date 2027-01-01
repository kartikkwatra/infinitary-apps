/**
 * The list of migrations with a file of their own, as text: read, ordered,
 * written, and completed for a run that is about to start the core
 * (docs/testing.md, "The migration order"). `scripts/migration-order.ts` holds
 * the order against main's; this file needs neither git nor TypeScript, since
 * every build and test run loads it.
 */
import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STEPS_FOLDER = "src/core/storage/migration-steps";
export const ORDER_FILE = "src/core/storage/migrationOrder.generated.ts";

export const WRITE_ORDER = "node scripts/migration-order.ts --write";

/** The steps an order file names, in order. */
export function orderIn(text: string): string[] {
  return [...text.matchAll(/^import \{ migration as \w+ \} from "\.\/migration-steps\/([^"]+)";$/gm)].map(
    (match) => match[1] as string,
  );
}

/**
 * The order to write: every step main holds, as main orders them, then the
 * steps `current` names, then the rest by name. `current` is only a hint: a
 * batch that settled a clash holds one side's copy, which can lack a step of
 * the other or be written before main's newest.
 */
export function nextOrder(
  released: readonly string[],
  current: readonly string[],
  steps: readonly string[],
): string[] {
  return [...new Set([...released, ...current.filter((name) => steps.includes(name)), ...[...steps].sort()])];
}

export function orderText(order: readonly string[]): string {
  const alias = (name: string) => `${name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())}Step`;
  return [
    `// Written by \`${WRITE_ORDER}\` from src/core/storage/migration-steps/. Never edit it by hand.`,
    'import type { Migration } from "./migration";',
    ...order.map((name) => `import { migration as ${alias(name)} } from "./migration-steps/${name}";`),
    "",
    order.length === 0
      ? "export const MIGRATION_STEPS: readonly Migration[] = [];"
      : ["export const MIGRATION_STEPS: readonly Migration[] = [", ...order.map((name) => `  ${alias(name)},`), "];"].join("\n"),
    "",
  ].join("\n");
}

/** The steps the folder holds a file for. */
export function stepsIn(root: string): string[] {
  return readdirSync(join(root, STEPS_FOLDER))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => name.slice(0, -".ts".length));
}

/**
 * The order a run reads in place of one that misses a step or names one with
 * no file; undefined when `current` names each step once. It is the order the
 * batch will write wherever main's steps come first in `current`, as they do
 * on a version, whose copy a combine took whole from main or from the batch.
 */
export function completedOrder(current: readonly string[], steps: readonly string[]): string[] | undefined {
  const order = nextOrder([], current, steps);
  return order.length === current.length && order.every((name, at) => name === current[at]) ? undefined : order;
}

/**
 * Names every step in the checkout's order file before a run loads the core.
 * A batch's or practice version can hold a step's file and not its line
 * (docs/testing/stale-generated-files.md, "The migration order"), and the app
 * then starts without the tables that step makes. It writes the file, not an
 * answer for one bundler, because a run's processes load the core several ways
 * (Vite, Playwright's own compiler, bundles a test builds) and refuse a
 * database another of them made with more steps than they know.
 *
 * Never call it from the install or from what `pnpm check` starts: that check
 * refuses a branch that commits a step without its line, and reads this file.
 */
export function completeMigrationOrder(root: string): void {
  const file = join(root, ORDER_FILE);
  const current = orderIn(readFileSync(file, "utf8"));
  const steps = stepsIn(root);
  const order = completedOrder(current, steps);
  if (!order) return;
  // Renamed into place, so a run beside this one never reads half a file.
  const partial = `${file}.${process.pid}.partial`;
  writeFileSync(partial, orderText(order));
  renameSync(partial, file);
  const missed = steps.filter((name) => !current.includes(name));
  console.warn(
    `${ORDER_FILE} missed ${missed.join(", ") || "no step but named one with no file"}, so this run wrote it as the batch will. On a branch built on a batch's or practice version, leave it out of your commit (docs/testing/stale-generated-files.md); on any other, run ${WRITE_ORDER} and commit it.`,
  );
}
